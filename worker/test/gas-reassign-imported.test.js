// 設計82 改訂3：会員登録の後に毎日の同期で台帳に取り込まれた「もとが未登録客の枠（admin_hold）」の予約の担当を替える。
//   本物の gas/LineBooking.js（REASSIGN の区間・syncExistingReservations・_lbClassifyBooking）を node で動かし、入口（_lbDispatch の line_reassignTrainer・line_reassignCheck）から通す
//   実行: node worker/test/gas-reassign-imported.test.js
//
//   I1 成功：台帳は E・F列だけ（予約ID・session_id・列13 は同じ）／B1 は同じ ID のまま題の姓と説明欄／新しい担当に ✅・元から消える／通知2通（ロックの外）／もう1回同期しても増えない
//   I2 対象外：HPB など（B1 に admin_hold の行が無い）・列13 の予定が無い・B1 が同じ開始・同じ名前で2件・✅ が無い／2件・題の姓や名前が台帳と違う・ID の形・姓の重複・レンタル
//   I3 スイッチ：LB_REASSIGN_HOLD off／owner（オーナーだけ）・LB_REASSIGN off・ロックの中の読み直し
//   I4 画面の事前の確かめ（line_reassignCheck）：読むだけ（ロックを取らない・書かない・記録しない）
//   I5 書く順番と巻き戻し・直し直し（h）を日次の照合が直す
//   I6 S3：正本が D1 の間は _lbS3Reassign に渡す（D1 に行が無ければ断る）・ロックの保持を op reassign で数える
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as compat from '../src/routes/compat.js';
import { writeLockSrc, pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const BR = readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

const BLOCK = (() => { const i = LB.indexOf('REASSIGN_BEGIN'), j = LB.indexOf('// REASSIGN_END'); if (i < 0 || j < 0) throw new Error('REASSIGN の区間が無い'); return LB.slice(LB.lastIndexOf('\n', i), j); })();
const M = 60000;
const NOW = new Date('2026-12-10T10:00:00+09:00').getTime();
const START = new Date('2026-12-15T10:00:00+09:00').getTime();
const NAME = '甲野 花子';
const TR = [
  { id: 'T1', name: 'トレA 一郎', email: 't1' },
  { id: 'T2', name: 'トレB 二郎', email: 't2' },
  { id: 'T3', name: 'オーナ 三郎', email: 't3', hidden: true },
  { id: 'T4', name: 'トレD 四郎', email: 't4' },
];
const HDESC = (tanto) => '担当：' + tanto + '\nchannel：admin_hold\n未登録客の枠確保（会員登録後に同期で残数計上）\n作成：トレA 一郎(T1)';
const MEMBERS = [['Unew', 'C77', NAME, '', 'T1', '', '', 'verified', '', '', '', '', '']];
const OWNER = [{ trainerId: 'T3', role: 'owner', name: 'オーナ 三郎' }];
const TRAINER1 = [{ trainerId: 'T1', role: 'trainer', name: 'トレA 一郎' }];

function make(o = {}) {
  let evSeq = 0;
  const log = { push: [], metrics: [], lockHeldAtPush: [], sheetWrites: 0 };
  let lockHeld = false;
  const props = Object.assign({ LB_REASSIGN: o.mode === undefined ? 'on' : o.mode, LB_REASSIGN_HOLD: o.hold === undefined ? 'on' : o.hold }, o.props || {});
  if (o.hold === null) delete props.LB_REASSIGN_HOLD;
  if (o.mode === null) delete props.LB_REASSIGN;
  class FD extends Date { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
  const cals = { b1: [], f1: [], t1: [], t2: [], t3: [], t4: [] };
  function ev(cal, title, s, e, desc) {
    const x = { id: cal + '-ev' + (++evSeq), cal, title, s, e, desc, deleted: false,
      getId: () => x.id, getTitle: () => x.title, getDescription: () => x.desc, getStartTime: () => new FD(x.s), getEndTime: () => new FD(x.e),
      getTag: () => null, setTag: () => {},
      setTitle: (t) => { if (cal === 'b1' && o.failB1Title) throw new Error('b1'); if (cal === 'b1' && o.titleGarble) { if (/_トレB_/.test(t)) { x.title = t + '#'; return; } if (o.titleRestoreFail) throw new Error('restore'); } x.title = (cal === 'b1' && o.titleNoStick) ? x.title : t; },
      setDescription: (d) => { if (cal === 'b1' && o.failB1Desc && o.failB1Desc(d)) throw new Error('b1d'); if (cal === 'b1' && o.descNoStick && /担当：トレB/.test(d)) return; x.desc = d; },
      deleteEvent: () => { if (o.failDelete && o.failDelete(x)) throw new Error('del'); x.deleted = true; } };
    cals[cal].push(x);
    return x;
  }
  const end = START + (o.mins || 60) * M;
  const kind = o.kind || '通常';
  const pfx = o.testPfx ? '[TEST] ' : '';
  const b1 = ev('b1', o.b1Title || (pfx + '[RESERVED] ' + kind + '_トレA_' + NAME + '様_line'), START, end, o.b1Desc || HDESC('トレA 一郎'));
  for (const c of ['t1', 't2', 't3', 't4']) if (!(o.noShift || []).includes(c)) ev(c, '出勤', START - 2 * 60 * M, START + 8 * 60 * M, '');
  if (!o.noOldEv) ev('t1', o.tTitle || (pfx + '✅ ' + NAME + '様｜セッション_line'), START, o.tEnd || end, o.tDesc || HDESC('トレA 一郎'));
  if (o.twoOld) ev('t1', '✅ ' + NAME + '様｜セッション_line', START, end, HDESC('トレA 一郎'));
  if (o.b1Same) ev('b1', o.b1Same, START, end, HDESC('トレA 一郎'));
  if (o.t2Busy) ev('t2', '✅ 別の 会員様｜セッション_line', o.t2Busy[0], o.t2Busy[1], '');
  //   台帳：ヘッダ＋行（16列）
  const ledger = [['予約日時', '顧客名', 'customer_id', 'line_user_id', 'trainer_id', 'トレーナー名', 'status', 'payment_flag', '備考', 'channel', '記録日時', 'session_id', 'calendar_event_id', 'book_type', 'attendee_count', 'session_min']]
    .concat((o.ledger || []).map((r) => r.slice()));
  const ledger0 = JSON.stringify(ledger);
  const map = [['line_user_id', 'customer_id', '名前', '', '', '', '', 'auth', '', '', '', '', '']].concat(o.members || []);
  function sheetOf(arr, w) {
    return {
      getLastRow: () => arr.length, getLastColumn: () => arr[0].length, clearContents: () => { arr.length = 0; arr.push([]); },
      getRange: (r, c, nr, nc) => {
        nr = nr || 1; nc = nc || 1;
        return {
          getValues: () => { const out = []; for (let i = 0; i < nr; i++) { const row = arr[r - 1 + i] || []; out.push(Array.from({ length: nc }, (_, k) => (row[c - 1 + k] === undefined ? '' : row[c - 1 + k]))); } return out; },
          getValue: () => (arr[r - 1] || [])[c - 1] || '',
          setValues: (v) => { if (w) log.sheetWrites++; for (let i = 0; i < v.length; i++) { arr[r - 1 + i] = arr[r - 1 + i] || []; for (let k = 0; k < v[i].length; k++) arr[r - 1 + i][c - 1 + k] = v[i][k]; } },
          setValue: (x) => { if (w) log.sheetWrites++; arr[r - 1] = arr[r - 1] || []; arr[r - 1][c - 1] = x; },
        };
      },
    };
  }
  const resvSh = sheetOf(ledger, true), mapSh = sheetOf(map, false);
  const otherSheets = {};
  const actors = (o.actors || [{ trainerId: 'T3', role: 'owner', name: 'オーナ 三郎' }]).slice();
  const calendarOf = (id) => (o.nullCal && o.nullCal.includes(id) ? null : {
    getEvents: (s, e) => cals[id].filter((x) => !x.deleted && x.s < e.getTime() && x.e > s.getTime()),
    getEventById: (eid) => { if (o.onGetById) o.onGetById(cals); return cals[id].find((x) => x.id === eid && !x.deleted) || null; },
    createEvent: (t, s, e, op) => { if (o.failCreate) throw new Error('create'); return ev(id, t, s.getTime(), e.getTime(), op.description); },
  });
  const ctx = {
    Date: FD, Math, String, Number, JSON, Array, Object, isNaN, isFinite, RegExp, Error, Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (o.busy) return false; lockHeld = true; if (o.flipD1OnLock) o.truthD1 = true; return true; }, releaseLock: () => { lockHeld = false; }, hasLock: () => lockHeld }) },
    SpreadsheetApp: { flush: () => {} },
    CalendarApp: { getCalendarById: (id) => calendarOf(id) },
    CALENDAR_IDS: { CAPACITY_B1: 'b1', CAPACITY_1F: 'f1', TRAINERS: o.trainers || TR },
    SETTINGS: { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60 }, LINE_BOOKING: { RESV_SHEET: 'line_reservations', MAP_SHEET: 'customer_line_map' }, MAP_COL: null,
    Utilities: { formatDate: (d, tz, f) => { const x = new Date(new Date(d).getTime() + 9 * 3600000); const p = (n) => String(n).padStart(2, '0');
      return (f || 'yyyy/MM/dd HH:mm').replace('yyyy', x.getUTCFullYear()).replace('MM', p(x.getUTCMonth() + 1)).replace('dd', p(x.getUTCDate())).replace('HH', p(x.getUTCHours())).replace('mm', p(x.getUTCMinutes())).replace('ss', p(x.getUTCSeconds())).replace('M/d', (x.getUTCMonth() + 1) + '/' + x.getUTCDate()); },
      getUuid: () => 'uuid-0000-0000' },
    _lbSheet: (n) => (o.noSheet ? null : n === 'line_reservations' ? resvSh : n === 'customer_line_map' ? mapSh : null),
    _lbSs: () => ({ getSheetByName: (n) => (n === 'line_reservations' ? resvSh : otherSheets[n] || null), insertSheet: (n) => (otherSheets[n] = sheetOf([[]], false)) }),
    getTrainerByLine: () => { const a = actors.length > 1 ? actors.shift() : actors[0]; return a; },
    requireTrainer: () => actors[0],
    _lbParseResvDate: (v) => { if (v instanceof Date) return v; const m = String(v || '').match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})$/); return m ? new FD(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+09:00`) : null; },
    isShiftEvent: (t) => t === '出勤',
    _lbIsBusyTitle: (t) => t !== '出勤',
    _lb1FBlockEnabled: () => false,
    _lb1FTrainerBusy: () => ({ ok: true, trainerBusy: {}, blockAll: [] }),
    _lbBookingHorizonEnd: () => new FD(START + 30 * 86400000),
    lbDwEnqueue: () => 1, _lbDwMarkDirty: () => {},
    getTrainerLineId: (id) => 'U-' + id,
    _lbPush: (to, text, purpose) => { log.push.push({ to, text, purpose }); log.lockHeldAtPush.push(lockHeld); return !(o.pushFail && o.pushFail(to)); },
    _lbLogNotifyFail: (reason, purpose) => { log.nf = (log.nf || []).concat([reason + ':' + purpose]); },
    _lbLogOutcome: (oc, ch, detail) => { log.metrics.push([oc, ch, detail]); },
    _LB_WRITE_CUST: null,
    _lbResvGate: () => (o.truthD1 ? { mode: 'd1' } : { mode: 'ledger' }),
    _lbFmtResvLabel: () => '12/15(火) 10:00',
    _lbS3Reassign: (x) => { log.s3 = x; return o.s3Resp || { ok: false, res: { success: false, code: 'CHANGED', message: 'x' } }; },   // 設計105 S3（deleteAdminSlot が読む）
    _lbResvRefuseUnlessLedger: () => (o.truthD1 ? { success: false, code: 'TRUTH_D1' } : null),   // 未登録客の枠の担当替えは R
  };
  vm.createContext(ctx);
  vm.runInContext(pluckVar(LB, 'MAP_COL') + writeLockSrc(LB) + pluckVar(LB, 'LB_WP') + pluckVar(LB, 'LB_WP_CODES') + 'var _LB_WP = null;\n'
    + ['_lbWpStart', '_lbWpMark', '_lbIsOwnerRole', '_lbTrainerById', '_lbCheckTrainerAvailable', '_lbOverlapsBusy', '_lbDispatch', '_lbScreenOpId', '_lbNormName', '_lbFmtWhenJa',
      'syncExistingReservations', '_lbEnsureResvSchema', 'listAdminSlots', 'deleteAdminSlot', '_lbAdminSlotKind', 'getAllTrainers'].map((n) => pluckFn(LB, n)).join('\n')
    + BR + BLOCK, ctx);
  const call = (p = {}) => ctx._lbDispatch(Object.assign({ reservationId: ledger[1] && ledger[1][8], newTrainerId: 'T2', expectTrainerId: 'T1' }, p), 'line_reassignTrainer', 'Uactor', { ok: true });
  const check = (p = {}) => ctx._lbDispatch(Object.assign({ reservationId: ledger[1] && ledger[1][8], expectTrainerId: 'T1' }, p), 'line_reassignCheck', 'Uactor', { ok: true });
  const live = (c) => cals[c].filter((x) => !x.deleted && x.title !== '出勤' && x.title.indexOf(NAME) >= 0);
  const w = { ctx, call, check, cals, b1, log, props, live, ledger, lockHeld: () => lockHeld, ev, o };
  //   ★会員登録の後の同期（本物の syncExistingReservations）で台帳に取り込む（o.noSync なら取り込まない）
  if (!o.noSync) { const s = ctx.syncExistingReservations(false); if (!s.success || s.synced !== 1) throw new Error('取り込めない: ' + JSON.stringify(s)); }
  if (o.afterSync) o.afterSync(w);
  w.ledger0 = JSON.stringify(ledger);
  w.b1Title0 = b1.title; w.b1Desc0 = b1.desc; w.t1n0 = live('t1').length;
  return w;
}

function mk(o = {}) { return make(Object.assign({ members: MEMBERS }, o)); }
//   何も書いていない（台帳・3つのカレンダー・通知・ロック）
function nothingWritten(w) {
  return JSON.stringify(w.ledger) === w.ledger0 && w.live('t2').length === 0 && w.live('t1').length === w.t1n0
    && w.b1.title === w.b1Title0 && w.b1.desc === w.b1Desc0 && !w.b1.deleted && w.log.push.length === 0 && !w.lockHeld();
}
//   台帳は新しい担当なのに新しい担当のカレンダーに ✅ が無い（二重予約の入口）を作らない
function noDoubleEntrance(w) { return (w.ledger[1][4] !== 'T2' && w.b1.title.indexOf('_トレB_') < 0) || w.live('t2').length >= 1; }

console.log('=== I0 取り込み（前提）===');
{
  const w = mk();
  const r = w.ledger[1];
  ok('I0-1 同期が取り込んだ行：channel calendar_sync・ID は G<14桁>_・列13 は B1 の予定 ID・担当 T1', r[9] === 'calendar_sync' && /^G\d{14}_T1$/.test(r[8]) && r[12] === w.b1.id && r[4] === 'T1' && /^S/.test(r[11]), JSON.stringify(r));
}

console.log('=== I1 成功 ===');
{
  const w = mk();
  const row0 = w.ledger[1].slice();
  const r = w.call();
  const row = w.ledger[1];
  ok('I1-0 成功・応答は会員ID（写しの作り直し）つき・氏名なし', r.success === true && r.trainerId === 'T2' && r.customerId === 'C77' && r.reservationId === row0[8] && !JSON.stringify(r).includes(NAME), JSON.stringify(r));
  ok('I1-1 ★台帳は E・F列だけ（予約ID・session_id・列13・channel・日時・status は同じ＝I-RA1）', row[4] === 'T2' && row[5] === 'トレB 二郎'
     && row.every((v, k) => k === 4 || k === 5 || String(v) === String(row0[k])), JSON.stringify([row0, row]));
  ok('I1-2 ★B1 は同じ ID のまま題の姓が新しい担当（請求・同期が読む）', !w.b1.deleted && w.cals.b1.filter((x) => !x.deleted).length === 1 && w.b1.title === '[RESERVED] 通常_トレB_' + NAME + '様_line', w.b1.title);
  ok('I1-3 B1 の説明欄：担当の行だけ新しい・channel：admin_hold と作成の行は残る・監査の1行', /^担当：トレB 二郎$/m.test(w.b1.desc) && /^channel：admin_hold$/m.test(w.b1.desc)
     && /^作成：トレA 一郎\(T1\)$/m.test(w.b1.desc) && /担当変更：トレA 一郎→トレB 二郎/.test(w.b1.desc) && (w.b1.desc.match(/^担当：/gm) || []).length === 1, w.b1.desc);
  const n2 = w.live('t2');
  ok('I1-4 新しい担当に ✅ 1件（題・時間は元のまま）・元の担当から消える', n2.length === 1 && n2[0].title === '✅ ' + NAME + '様｜セッション_line' && n2[0].s === START && n2[0].e === START + 60 * M
     && /^担当：トレB 二郎$/m.test(n2[0].desc) && w.live('t1').length === 0, JSON.stringify(n2.map((x) => [x.title, x.desc])));
  ok('I1-5 通知：2人の担当へ1通ずつ・ロックの外・「様様」にならない', w.log.push.length === 2 && w.log.push.every((p) => /^U-T[12]$/.test(p.to)) && w.log.lockHeldAtPush.every((h) => h === false)
     && /担当：トレB 二郎（前：トレA 一郎）/.test(w.log.push[0].text) && !/様様/.test(w.log.push[0].text), JSON.stringify(w.log.push));
  ok('I1-6 記録は REASSIGN_OK（kind=hold を付けない＝台帳の行）・氏名なし', w.log.metrics.length === 1 && w.log.metrics[0][0] === 'REASSIGN_OK' && !/kind=hold/.test(w.log.metrics[0][2])
     && !JSON.stringify(w.log.metrics).includes(NAME), JSON.stringify(w.log.metrics));
  ok('I1-7 写しの会員ID（edgeAfterWrite が会員の予約の写しを作り直す）', w.ctx._LB_WRITE_CUST && w.ctx._LB_WRITE_CUST.id === 'C77');
  const s2 = w.ctx.syncExistingReservations(false);
  ok('I1-8 ★もう1回同期しても増えない・担当は新しいまま（列13 の ID で重複を除く）', s2.success === true && s2.synced === 0 && w.ledger.length === 2 && w.ledger[1][4] === 'T2', JSON.stringify(s2));
  const r2 = w.call({ newTrainerId: 'T1', expectTrainerId: 'T2' });
  ok('I1-9 同じ操作で元へ戻せる', r2.success === true && w.ledger[1][4] === 'T1' && w.b1.title.indexOf('_トレA_') > 0 && w.live('t1').length === 1 && w.live('t2').length === 0
     && (w.b1.desc.match(/^担当：/gm) || []).length === 1, JSON.stringify(r2));
  const wm = mk({ kind: 'モニター' });
  ok('I1-10 モニターも替えられる', wm.call().success === true && wm.b1.title.indexOf('モニター_トレB_') > 0 && wm.ledger[1][4] === 'T2');
  const wt = mk({ actors: TRAINER1 });
  ok('I1-11 今の担当（オーナーでない）も替えられる（スイッチ on）', wt.call().success === true && wt.ledger[1][4] === 'T2');
}

console.log('=== I2 対象外（何も書かずに断る）===');
{
  let w = mk({ b1Desc: '担当：トレA 一郎\n予約元：外部', tDesc: '担当：トレA 一郎\n予約元：外部' });
  let r = w.call();
  ok('I2-1 ★HPB など外から入った予定（B1 に channel：admin_hold の行が無い）→ NOT_SUPPORTED（今まで通り）', r.code === 'NOT_SUPPORTED' && nothingWritten(w), JSON.stringify(r));
  w = mk({ b1Desc: '担当：トレA 一郎\nchannel：admin_hold_x', tDesc: HDESC('トレA 一郎') });
  ok('I2-2 admin_hold が行の完全一致でない → NOT_SUPPORTED', w.call().code === 'NOT_SUPPORTED' && nothingWritten(w));
  w = mk({ afterSync: (x) => { x.b1.deleted = true; } });
  r = w.call();
  ok('I2-3 列13 の B1 の予定が無い → B1_EVENT_UNCLEAR', r.code === 'B1_EVENT_UNCLEAR' && w.live('t2').length === 0 && w.ledger[1][4] === 'T1' && w.log.push.length === 0, JSON.stringify(r));
  w = mk({ afterSync: (x) => { x.ev('b1', '[RESERVED] 通常_トレD_' + NAME + '様_line', START, START + 60 * M, HDESC('トレD 四郎')); } });
  r = w.call();
  ok('I2-4 ★B1 に同じ開始・同じ名前の予定が2件 → B1_EVENT_UNCLEAR', r.code === 'B1_EVENT_UNCLEAR' && w.live('t2').length === 0 && w.ledger[1][4] === 'T1', JSON.stringify(r));
  w = mk({ afterSync: (x) => { x.ev('b1', '[RESERVED] 通常_トレD_' + NAME + '子' + '様_line', START, START + 60 * M, HDESC('トレD 四郎')); } });
  ok('I2-5 同じ開始に名前を含む別の名前（部分一致）→ 断る側（B1_EVENT_UNCLEAR）', w.call().code === 'B1_EVENT_UNCLEAR' && w.ledger[1][4] === 'T1');
  w = mk({ afterSync: (x) => { x.cals.t1.filter((e) => e.title.indexOf(NAME) >= 0).forEach((e) => { e.deleted = true; }); } });
  ok('I2-6 元の担当の ✅ が無い → TRAINER_EVENT_UNCLEAR', w.call().code === 'TRAINER_EVENT_UNCLEAR' && w.ledger[1][4] === 'T1' && w.live('t2').length === 0);
  w = mk({ twoOld: true });
  ok('I2-7 元の担当の ✅ が2件 → TRAINER_EVENT_UNCLEAR', w.call().code === 'TRAINER_EVENT_UNCLEAR' && w.ledger[1][4] === 'T1' && w.live('t2').length === 0);
  w = mk({ tDesc: '担当：トレA 一郎\nchannel：line\ncustomer_id：C77' });
  ok('I2-8 ✅ の説明欄に admin_hold の行が無い → TRAINER_EVENT_UNCLEAR', w.call().code === 'TRAINER_EVENT_UNCLEAR' && w.ledger[1][4] === 'T1');
  w = mk({ tEnd: START + 90 * M });
  ok('I2-9 ✅ の終わりが B1 と違う → TRAINER_EVENT_UNCLEAR', w.call().code === 'TRAINER_EVENT_UNCLEAR' && w.ledger[1][4] === 'T1');
  w = mk({ afterSync: (x) => { x.b1.title = '[RESERVED] 通常_トレD_' + NAME + '様_line'; } });
  ok('I2-10 B1 の題の姓が台帳の担当と違う → B1_EVENT_UNCLEAR', w.call().code === 'B1_EVENT_UNCLEAR' && w.ledger[1][4] === 'T1' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][1] = '乙川 花子様'; } });
  ok('I2-11 台帳の名前が B1 の題と違う → B1_EVENT_UNCLEAR', w.call().code === 'B1_EVENT_UNCLEAR' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.b1.desc = '担当：トレD 四郎\nchannel：admin_hold'; } });
  ok('I2-12 B1 の説明欄の担当が台帳の担当と違う → B1_EVENT_UNCLEAR', w.call().code === 'B1_EVENT_UNCLEAR' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][8] = 'S' + 'uuid-0000-0000'; } });
  ok('I2-13 ID が G/W の形でない → NOT_SUPPORTED', w.call({ reservationId: 'S' + 'uuid-0000-0000' }).code === 'NOT_SUPPORTED' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][8] = 'L20261215100000_T1_abcd0001'; } });
  ok('I2-14 calendar_sync なのに L の形 → NOT_SUPPORTED（取り込みは L を付けない）', w.call({ reservationId: 'L20261215100000_T1_abcd0001' }).code === 'NOT_SUPPORTED' && w.live('t2').length === 0);
  w = mk({ trainers: TR.concat([{ id: 'T5', name: 'トレB 五郎', email: 't4' }]) });
  ok('I2-15 新しい担当の姓が名簿で2人 → NOT_SUPPORTED（同期・請求が別の人に紐付ける）', w.call().code === 'NOT_SUPPORTED' && w.live('t2').length === 0 && w.ledger[1][4] === 'T1');
  w = mk({ afterSync: (x) => { x.ledger[1][9] = 'manual_link'; } });
  ok('I2-16 手の紐付け（manual_link）は今まで通り NOT_SUPPORTED', w.call().code === 'NOT_SUPPORTED' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][2] = ''; } });
  ok('I2-17 customer_id が空の行 → NOT_SUPPORTED', w.call().code === 'NOT_SUPPORTED' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][1] = ''; } });
  ok('I2-18 名前が空の行 → NOT_SUPPORTED', w.call().code === 'NOT_SUPPORTED' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][13] = 'レンタル'; } });
  ok('I2-19 レンタル → NOT_SUPPORTED', w.call().code === 'NOT_SUPPORTED' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][12] = ''; } });
  ok('I2-20 列13 が空 → B1_EVENT_UNCLEAR', w.call().code === 'B1_EVENT_UNCLEAR' && w.live('t2').length === 0);
  w = mk({ afterSync: (x) => { x.ledger[1][9] = 'transfer'; } });
  ok('I2-21 取り込んだ振替（channel transfer・ID G）は今まで通り NOT_SUPPORTED', w.call().code === 'NOT_SUPPORTED' && w.live('t2').length === 0);
}

console.log('=== I3 スイッチ ===');
{
  let w = mk({ hold: null });
  let r = w.call();
  ok('I3-1 ★LB_REASSIGN_HOLD 無し（off）→ 今まで通り NOT_SUPPORTED・何も書かない', r.code === 'NOT_SUPPORTED' && nothingWritten(w), JSON.stringify(r));
  w = mk({ hold: 'owner', actors: TRAINER1 });
  r = w.call();
  ok('I3-2 ★owner：担当（オーナーでない）→ NOT_SUPPORTED', r.code === 'NOT_SUPPORTED' && nothingWritten(w), JSON.stringify(r));
  w = mk({ hold: 'owner' });
  ok('I3-3 ★owner：オーナー → 替えられる', w.call().success === true && w.ledger[1][4] === 'T2');
  w = mk({ mode: 'owner', hold: 'on', actors: TRAINER1 });
  ok('I3-4 LB_REASSIGN が owner なら弱いほう（担当は NOT_LIVE）', w.call().code === 'NOT_LIVE' && nothingWritten(w));
  w = mk({ mode: null });
  ok('I3-5 LB_REASSIGN 無し（off）→ NOT_LIVE', w.call().code === 'NOT_LIVE' && nothingWritten(w));
  w = mk({ actors: [{ trainerId: 'T4', role: 'trainer', name: 'トレD 四郎' }] });
  ok('I3-6 他のトレーナー → FORBIDDEN', w.call().code === 'FORBIDDEN' && nothingWritten(w));
  w = mk({ actors: TRAINER1 });
  w.ctx.LockService.getScriptLock = () => ({ tryLock: () => { w.props.LB_REASSIGN_HOLD = 'owner'; return true; }, releaseLock: () => {}, hasLock: () => false });
  r = w.call();
  ok('I3-7 ★ロックを待つ間にスイッチが owner → 担当は断る・何も書かない', r.code === 'NOT_SUPPORTED' && w.live('t2').length === 0 && w.ledger[1][4] === 'T1', JSON.stringify(r));
  w = mk();
  w.ctx.LockService.getScriptLock = () => ({ tryLock: () => { w.b1.desc = '担当：トレA 一郎\n予約元：外部'; return true; }, releaseLock: () => {}, hasLock: () => false });
  r = w.call();
  ok('I3-8 ★ロックを待つ間に B1 の admin_hold の行が消えた → ロックの中で読み直して断る', r.code === 'NOT_SUPPORTED' && w.live('t2').length === 0 && w.ledger[1][4] === 'T1', JSON.stringify(r));
  w = mk({ afterSync: (x) => { x.o.busy = true; } });
  ok('I3-9 ロックが取れなければ BUSY・何も書かない', w.call().code === 'BUSY' && nothingWritten(w));
}

console.log('=== I4 画面の事前の確かめ（line_reassignCheck）===');
{
  let w = mk();
  let lockTried = 0;
  const real = w.ctx.LockService.getScriptLock;
  w.ctx.LockService.getScriptLock = () => { lockTried++; return real(); };
  let r = w.check();
  ok('I4-1 ★取り込んだ枠は ok・ロックを取らない・何も書かない・記録しない', r.success === true && r.ok === true && lockTried === 0 && nothingWritten(w) && w.log.metrics.length === 0 && !('_by' in r), JSON.stringify(r));
  w = mk({ b1Desc: '担当：トレA 一郎\n予約元：外部', tDesc: '担当：トレA 一郎\n予約元：外部' });
  r = w.check();
  ok('I4-2 ★HPB など → NOT_SUPPORTED（画面はボタンを出さない）', r.success === false && r.code === 'NOT_SUPPORTED' && nothingWritten(w), JSON.stringify(r));
  ok('I4-3 owner で担当 → NOT_SUPPORTED', mk({ hold: 'owner', actors: TRAINER1 }).check().code === 'NOT_SUPPORTED');
  ok('I4-4 off → NOT_SUPPORTED', mk({ hold: null }).check().code === 'NOT_SUPPORTED');
  ok('I4-5 他のトレーナー → FORBIDDEN', mk({ actors: [{ trainerId: 'T4', role: 'trainer', name: 'トレD 四郎' }] }).check().code === 'FORBIDDEN');
  ok('I4-6 今の担当が画面と違う → CHANGED', mk().check({ expectTrainerId: 'T4' }).code === 'CHANGED');
  ok('I4-7 予約ID が無い → BAD_REQUEST', mk().check({ reservationId: '' }).code === 'BAD_REQUEST');
  ok('I4-8 ✅ が2件 → TRAINER_EVENT_UNCLEAR', mk({ twoOld: true }).check().code === 'TRAINER_EVENT_UNCLEAR');
  //   入口の配線：本物の _lbDispatch に line_reassignCheck が在る
  ok('I4-9 入口の配線（_lbDispatch → reassignCheckReservation）', /case 'line_reassignCheck':\s*return reassignCheckReservation\(lineUserId, params\.reservationId, params\.expectTrainerId\)/.test(LB));
}

console.log('=== I5 書く順番と巻き戻し・直し直し ===');
{
  let w = mk({ failCreate: true });
  let r = w.call();
  ok('I5-1 新しい予定を作れない → SERVER_ERROR・何も変わらない', r.code === 'SERVER_ERROR' && nothingWritten(w) && w.log.push.length === 0, JSON.stringify(r));
  w = mk({ failB1Title: true });
  r = w.call();
  ok('I5-2 ★B1 の題を書けない → 台帳を戻し新しい予定を消す（I-RA3）', r.code === 'SERVER_ERROR' && w.ledger[1][4] === 'T1' && w.live('t2').length === 0 && w.b1.title === w.b1Title0 && noDoubleEntrance(w), JSON.stringify(r));
  w = mk({ titleGarble: true, titleRestoreFail: true });
  r = w.call();
  ok('I5-3 ★題を元へ戻せない → 台帳・新しい予定は新しい担当のまま揃える（二重予約の入口を作らない）', r.code === 'SERVER_ERROR' && r.warn.includes('b1_title_revert_failed') && w.ledger[1][4] === 'T2' && w.live('t2').length === 1 && noDoubleEntrance(w), JSON.stringify(r));
  //   元の予定を消せない → 直し直しに h:1 で積み、日次の照合が admin_hold の形で消す
  const o = { failDelete: (x) => x.cal === 't1' };
  w = mk(o);
  r = w.call();
  const fix = JSON.parse(w.props.LB_REASSIGN_FIX || '[]');
  ok('I5-4 ★元の予定を消せない → success＋old_event_left・直し直しに h:1（氏名・顧客ID なし）', r.success === true && r.warn.includes('old_event_left') && fix.length === 1 && fix[0].k === 'old' && fix[0].h === 1
     && fix[0].rid === w.ledger[1][8] && !JSON.stringify(fix).includes(NAME) && !JSON.stringify(fix).includes('C77'), JSON.stringify(fix));
  w.o.failDelete = null;
  const d = w.ctx.lbReassignDailyCheck(NOW, true, null);
  ok('I5-5 ★日次の照合が取り込んだ枠の形で元の ✅ を消す（customer_id の行が無くても）・記録が空に', d.fixed === 1 && d.owner === 0 && w.live('t1').length === 0 && w.live('t2').length === 1 && !('LB_REASSIGN_FIX' in w.props), JSON.stringify(d));
  //   壊しの対照：h が無い記録（customer_id の行で探す）では取り込んだ枠の ✅ を見つけられず「もう直っていた」と数える＝h が要る
  const o2 = { failDelete: (x) => x.cal === 't1' };
  const w2 = mk(o2);
  w2.call();
  const f2 = JSON.parse(w2.props.LB_REASSIGN_FIX); delete f2[0].h; w2.props.LB_REASSIGN_FIX = JSON.stringify(f2);
  w2.o.failDelete = null;
  w2.ctx.lbReassignDailyCheck(NOW, true, null);
  ok('I5-6 対照：h が無いと元の ✅ は残る（h が日次の照合を決めている）', w2.live('t1').length === 1);
  const o3 = { descNoStick: true };
  const w3 = mk(o3);
  r = w3.call();
  const f3 = JSON.parse(w3.props.LB_REASSIGN_FIX || '[]');
  ok('I5-7 B1 の説明欄だけ書けない → success＋b1_desc_not_updated・直し直し b1d に h:1', r.success === true && r.warn.includes('b1_desc_not_updated') && f3.length === 1 && f3[0].k === 'b1d' && f3[0].h === 1, JSON.stringify([r, f3]));
  w3.o.descNoStick = false;
  const d3 = w3.ctx.lbReassignDailyCheck(NOW, true, null);
  ok('I5-8 ★日次の照合が B1 の説明欄を新しい担当に直す', d3.fixed === 1 && /^担当：トレB 二郎$/m.test(w3.b1.desc) && /^channel：admin_hold$/m.test(w3.b1.desc), JSON.stringify(d3) + w3.b1.desc);
  w = mk({ pushFail: (to) => to === 'U-T1' });
  r = w.call();
  ok('I5-9 元の担当へ送れない → success＋notify_old_failed', r.success === true && r.warn.includes('notify_old_failed') && !r.warn.includes('notify_new_failed'), JSON.stringify(r));
}

console.log('=== I6 S3・設計112 ===');
{
  let w = mk({ afterSync: (x) => { x.o.truthD1 = true; } });
  let r = w.call();
  ok('I6-1 ★正本が D1 の間は _lbS3Reassign に渡す（B1 と ✅ は取り込んだ枠の形で決めたもの・D1 に行が無ければ Worker が断る＝CHANGED）・台帳もカレンダーも書かない',
     r.code === 'CHANGED' && w.log.s3 && w.log.s3.b1 === w.b1 && w.log.s3.b1Kind === '通常' && w.log.s3.oldEv && w.log.s3.oldEv.cal === 't1' && w.log.s3.cid === 'C77' && w.log.s3.rid === w.ledger[1][8]
     && w.ledger[1][4] === 'T1' && w.live('t2').length === 0 && w.b1.title === w.b1Title0, JSON.stringify(r));
  w = mk();
  w.call();
  const t = w.ctx._LB_LOCK_TALLY && w.ctx._LB_LOCK_TALLY.reassign;
  ok('I6-2 ロックの保持の長さを op reassign で数える（設計112）', !!t && t.n === 1 && typeof t.holdSum === 'number', JSON.stringify(w.ctx._LB_LOCK_TALLY));
  w = mk({ b1Desc: '担当：トレA 一郎\n予約元：外部', tDesc: '担当：トレA 一郎\n予約元：外部' });
  w.call();
  const t2 = w.ctx._LB_LOCK_TALLY && w.ctx._LB_LOCK_TALLY.reassign;
  ok('I6-3 HPB 由来はロックの前に断る（ロックを取らない）', !t2 || !t2.n, JSON.stringify(w.ctx._LB_LOCK_TALLY));
}

console.log('=== I7 一覧が channel を返す（画面が取り込んだ行を見分ける・Worker と GAS で同じ鍵）===');
{
  const now = Date.now();
  const env = { DB: { prepare(q) { return { bind() { return this; },
    async first() { return /sync_state/.test(q) ? { synced_at: now - 60000 } : null; },
    async all() { return /FROM reservations/.test(q) ? { results: [
      { reservation_id: 'G20261215100000_T1', customer_id: 'C77', customer_name: 'x', start_at: now + 86400000, channel: 'calendar_sync', trainer_id: 'T1' },
      { reservation_id: 'L20261215110000_T1_abcd0001', customer_id: 'C77', customer_name: 'x', start_at: now + 90000000, channel: 'line', trainer_id: 'T1' },
      { reservation_id: 'L20261215120000_T1_abcd0002', customer_id: 'C77', customer_name: 'x', start_at: now + 95000000, channel: null, trainer_id: 'T1' }] } : { results: [] }; } }; } } };
  const r = await compat.compatTrainerReservations({ env, who: { role: 'owner', trainerId: 'T3' }, body: {} });
  ok('I7-1 ★Worker の一覧に channel（calendar_sync・line・空は空文字）', !r._fallback && r.reservations.map((x) => x.channel).join(',') === 'calendar_sync,line,', JSON.stringify(r));
  const body = (LB.match(/function getTrainerReservations\([\s\S]*?\n\}/) || [])[0] || '';
  ok('I7-2 ★GAS の一覧（落ちたときの経路）にも同じ鍵 channel（台帳の channel 列）', /channel: String\(r\[9\] \|\| ''\)/.test(body));
}

console.log(`\n${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
