// 設計82 改訂2：未登録客の枠（admin_hold・台帳に行が無い）の担当を替える。本物の gas/LineBooking.js を node で動かし、入口（_lbDispatch の line_reassignTrainer＋holdEventId）から通す
//   実行: node worker/test/gas-reassign-hold.test.js
//
//   H1 成功：台帳を書かない／B1 の予定は ID のまま・題の姓と説明欄の担当・監査の1行・channel と作成の行は残る／新しい担当に ✅ 1件・元から0件／通知は2人の担当へ（ロックの外）
//   H2 ロックと空き：BUSY／新しい担当が埋まり・シフト外／カレンダーが読めない
//   H3 対象外：体験・レンタル・ブロック・会員の予約（admin_hold の行なし）・取り込み済み・同時刻同名2件・名前の部分一致・名前なし・✅ が2件・姓の重複
//   H4 認可とスイッチ
//   H5 TOCTOU：題の姓・説明欄の担当が画面の今の担当と違う／ロックの中で消された
//   H6 書く順番と巻き戻し（新しい担当が空いて見える状態を作らない）
//   H7 ★会員登録後の同期（本物の syncExistingReservations・_lbClassifyBooking）が新しい担当で1行だけ取り込み、もう1回走らせても増えない
//   H8 listAdminSlots の trainerId・deleteAdminSlot はロックの中
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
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
    _lbResvGate: () => (o.truthD1 ? { mode: 'd1' } : { mode: 'ledger' }),   // 設計105 S3（deleteAdminSlot が読む）
    _lbResvRefuseUnlessLedger: () => (o.truthD1 ? { success: false, code: 'TRUTH_D1' } : null),   // 未登録客の枠の担当替えは R
  };
  vm.createContext(ctx);
  vm.runInContext(pluckVar(LB, 'MAP_COL') + writeLockSrc(LB) + pluckVar(LB, 'LB_WP') + pluckVar(LB, 'LB_WP_CODES') + 'var _LB_WP = null;\n'
    + ['_lbWpStart', '_lbWpMark', '_lbIsOwnerRole', '_lbTrainerById', '_lbCheckTrainerAvailable', '_lbOverlapsBusy', '_lbDispatch', '_lbScreenOpId', '_lbNormName', '_lbFmtWhenJa',
      'syncExistingReservations', '_lbEnsureResvSchema', 'listAdminSlots', 'deleteAdminSlot', '_lbAdminSlotKind', 'getAllTrainers'].map((n) => pluckFn(LB, n)).join('\n')
    + BR + BLOCK, ctx);
  const call = (p = {}) => ctx._lbDispatch(Object.assign({ holdEventId: b1.id, newTrainerId: 'T2', expectTrainerId: 'T1' }, p), 'line_reassignTrainer', 'Uactor', { ok: true });
  const live = (c) => cals[c].filter((x) => !x.deleted && x.title !== '出勤' && x.title.indexOf(NAME) >= 0);
  const w = { ctx, call, cals, b1, log, props, live, ledger, ledger0, lockHeld: () => lockHeld };
  w.b1Title0 = b1.title; w.b1Desc0 = b1.desc; w.t1n0 = live('t1').length;
  return w;
}
function nothingWritten(w) {
  return JSON.stringify(w.ledger) === w.ledger0 && w.live('t2').length === 0 && w.live('t1').length === w.t1n0
    && w.b1.title === w.b1Title0 && w.b1.desc === w.b1Desc0 && !w.b1.deleted && w.log.push.length === 0 && !w.lockHeld();
}
//   新しい担当が空いて見える状態（B1 の題は新しい担当・新しい担当のカレンダーに ✅ なし）を作らない
function noDoubleEntrance(w) { return w.b1.title.indexOf('_トレB_') < 0 || w.live('t2').length >= 1; }

console.log('=== H1 成功 ===');
{
  const w = make();
  const r = w.call();
  ok('H1-0 成功・応答に会員ID も氏名も無い', r.success === true && r.trainerId === 'T2' && r.holdEventId === w.b1.id && !('customerId' in r) && !JSON.stringify(r).includes(NAME), JSON.stringify(r));
  ok('H1-1 ★台帳を書かない（I-RA11）', JSON.stringify(w.ledger) === w.ledger0 && w.log.sheetWrites === 0);
  ok('H1-2 ★B1 の予定は作り直さない（同じ ID・消していない）・題の姓が新しい担当', !w.b1.deleted && w.cals.b1.filter((x) => !x.deleted).length === 1
     && w.b1.title === '[RESERVED] 通常_トレB_' + NAME + '様_line', w.b1.title);
  ok('H1-3 B1 の説明欄：担当の行だけ新しい名前・channel と作成の行は残る・監査の1行',
     /^担当：トレB 二郎$/m.test(w.b1.desc) && /^channel：admin_hold$/m.test(w.b1.desc) && /^作成：トレA 一郎\(T1\)$/m.test(w.b1.desc)
     && /担当変更：トレA 一郎→トレB 二郎/.test(w.b1.desc) && (w.b1.desc.match(/^担当：/gm) || []).length === 1, w.b1.desc);
  const n2 = w.live('t2');
  ok('H1-4 新しい担当に ✅ 1件（題・時間は元のまま・説明欄の担当だけ新しい・admin_hold の行は残る）・元の担当から消える',
     n2.length === 1 && n2[0].title === '✅ ' + NAME + '様｜セッション_line' && n2[0].s === START && n2[0].e === START + 60 * M
     && /^担当：トレB 二郎$/m.test(n2[0].desc) && /^channel：admin_hold$/m.test(n2[0].desc) && w.live('t1').length === 0, JSON.stringify(n2.map((x) => [x.title, x.desc])));
  ok('H1-5 通知：新しい担当と元の担当へ1通ずつ・ロックの外・お客様の宛先なし', w.log.push.length === 2 && w.log.push.every((p) => /^U-T[12]$/.test(p.to))
     && w.log.lockHeldAtPush.every((h) => h === false) && /担当：トレB 二郎（前：トレA 一郎）/.test(w.log.push[0].text) && /未登録の枠/.test(w.log.push[0].text), JSON.stringify(w.log.push));
  ok('H1-6 記録は REASSIGN_OK に kind=hold・氏名なし', w.log.metrics.length === 1 && w.log.metrics[0][0] === 'REASSIGN_OK' && /kind=hold/.test(w.log.metrics[0][2])
     && !JSON.stringify(w.log.metrics).includes('仮名'), JSON.stringify(w.log.metrics));
  ok('H1-7 写しの会員ID を置かない（会員が居ない＝edgeAfterWrite は空き枠の同期だけ）', !w.ctx._LB_WRITE_CUST);
  const r2 = w.call({ newTrainerId: 'T1', expectTrainerId: 'T2' });
  ok('H1-8 同じ操作で元の担当へ戻せる', r2.success === true && w.b1.title.indexOf('_トレA_') > 0 && w.live('t1').length === 1 && w.live('t2').length === 0
     && (w.b1.desc.match(/^担当：/gm) || []).length === 1, JSON.stringify(r2));
  const wm = make({ kind: 'モニター' });
  ok('H1-9 モニターも替えられる', wm.call().success === true && wm.b1.title.indexOf('モニター_トレB_') > 0);
  const wt = make({ testPfx: true });
  const rt = wt.call();
  ok('H1-10 staging の [TEST] 接頭辞でも特定でき、接頭辞は残る', rt.success === true && wt.b1.title === '[TEST] [RESERVED] 通常_トレB_' + NAME + '様_line'
     && wt.live('t2')[0].title === '[TEST] ✅ ' + NAME + '様｜セッション_line', JSON.stringify(rt) + wt.b1.title);
  const wr = make();
  ok('H1-11 予約ID と holdEventId の両方は BAD_REQUEST', wr.call({ reservationId: 'L20261215100000_T1_abcd0001' }).code === 'BAD_REQUEST' && nothingWritten(wr));
}

console.log('=== H2 ロックと空き ===');
{
  let w = make({ busy: true });
  ok('H2-1 ★ロックが取れなければ BUSY・何も書かない', w.call().code === 'BUSY' && nothingWritten(w));
  w = make({ t2Busy: [START + 30 * M, START + 90 * M] });
  ok('H2-2 新しい担当が埋まり → SLOT_TAKEN', w.call().code === 'SLOT_TAKEN' && nothingWritten(w));
  w = make({ noShift: ['t2'] });
  ok('H2-3 シフト外 → SLOT_TAKEN', w.call().code === 'SLOT_TAKEN' && nothingWritten(w));
  w = make({ nullCal: ['t2'] });
  ok('H2-4 新しい担当のカレンダーが読めない → SLOT_CHECK_UNAVAILABLE', w.call().code === 'SLOT_CHECK_UNAVAILABLE' && nothingWritten(w));
  w = make({ nullCal: ['b1'] });
  ok('H2-5 B1 が読めない → B1_EVENT_UNCLEAR', w.call().code === 'B1_EVENT_UNCLEAR' && w.live('t2').length === 0 && !w.lockHeld());
}

console.log('=== H3 対象外（何も書かずに断る・I-RA12）===');
{
  const cases = [
    ['H3-1 ★体験（体験の記録の担当が残る）→ NOT_SUPPORTED', { kind: '体験', mins: 90 }, 'NOT_SUPPORTED'],
    ['H3-2 レンタル → NOT_SUPPORTED', { kind: 'レンタル' }, 'NOT_SUPPORTED'],
    ['H3-3 ブロック（channel：admin_hold が無い）→ NOT_SUPPORTED', { b1Title: 'ブロック_仮押さえ', b1Desc: '担当：トレA 一郎\nblock：枠確保（施設/担当）\n作成：トレA 一郎(T1)' }, 'NOT_SUPPORTED'],
    ['H3-4 会員の予約（説明欄が channel：line）→ NOT_SUPPORTED', { b1Desc: '担当：トレA 一郎\nchannel：line\ncustomer_id：C1' }, 'NOT_SUPPORTED'],
    ['H3-5 admin_hold が行ではなく文の中だけ（channel：admin_hold_x）→ NOT_SUPPORTED', { b1Desc: '担当：甲野 一郎\nchannel：admin_hold_x' }, 'NOT_SUPPORTED'],
    ['H3-6 招待の仮押さえ（invite_hold）→ NOT_SUPPORTED', { b1Desc: '担当：トレA 一郎\nchannel：invite_hold' }, 'NOT_SUPPORTED'],
    ['H3-7 ★同じ時刻に同じ名前の B1 の予定がもう1件 → B1_EVENT_UNCLEAR', { b1Same: '[RESERVED] 通常_トレD_' + NAME + '様_line' }, 'B1_EVENT_UNCLEAR'],
    ['H3-8 ★同じ時刻に名前を含む別の名前（部分一致）の予定 → 断る側（B1_EVENT_UNCLEAR）', { b1Same: '[RESERVED] 通常_トレD_' + NAME + '子' + '様_line' }, 'B1_EVENT_UNCLEAR'],
    ['H3-9 ★名前が空の枠 → B1_EVENT_UNCLEAR', { b1Title: '[RESERVED] 通常_トレA_様_line' }, 'B1_EVENT_UNCLEAR'],
    ['H3-10 題の形が違う → B1_EVENT_UNCLEAR', { b1Title: '[RESERVED] 通常_トレA_' + NAME + '様' }, 'B1_EVENT_UNCLEAR'],
    ['H3-11 ★元の担当の ✅ が2件 → TRAINER_EVENT_UNCLEAR', { twoOld: true }, 'TRAINER_EVENT_UNCLEAR'],
    ['H3-12 元の担当の ✅ が無い → TRAINER_EVENT_UNCLEAR', { noOldEv: true }, 'TRAINER_EVENT_UNCLEAR'],
    ['H3-13 元の ✅ の題が完全一致でない（別の名前を含む）→ TRAINER_EVENT_UNCLEAR', { tTitle: '✅ ' + NAME + '子' + '様｜セッション_line' }, 'TRAINER_EVENT_UNCLEAR'],
    ['H3-14 元の ✅ に admin_hold の行が無い → TRAINER_EVENT_UNCLEAR', { tDesc: '担当：トレA 一郎\nchannel：line' }, 'TRAINER_EVENT_UNCLEAR'],
    ['H3-15 元の ✅ の終わりが B1 と違う → TRAINER_EVENT_UNCLEAR', { tEnd: START + 90 * M }, 'TRAINER_EVENT_UNCLEAR'],
    ['H3-16 ★取り込み済み（台帳の列13 がこの予定）→ ALREADY_LINKED', { ledger: [['2026/12/15 10:00', NAME, 'C1', 'U1', 'T1', 'トレA 一郎', 'confirmed', '', 'G1', 'calendar_sync', '', 'S1', 'b1-ev1', '通常', 1, '']] }, 'ALREADY_LINKED'],
    ['H3-17 ★同じ開始・同じ名前の台帳の行（列13 が別）→ ALREADY_LINKED（断る側）', { ledger: [['2026/12/15 10:00', NAME.replace(' ', ''), 'C1', 'U1', 'T4', 'トレD 四郎', 'confirmed', '', 'L1', 'line', '', 'S1', 'x', '通常', 1, '']] }, 'ALREADY_LINKED'],
    ['H3-18 ★新しい担当の姓が名簿で2人 → NOT_SUPPORTED（同期が別の人に紐付ける）', { trainers: TR.concat([{ id: 'T5', name: 'トレB 五郎', email: 't4' }]) }, 'NOT_SUPPORTED'],
    ['H3-19 台帳が読めない → NO_SHEET', { noSheet: true }, 'NO_SHEET'],
  ];
  for (const [nm, op, code] of cases) { const w = make(op); const r = w.call(); ok(nm, r.code === code && nothingWritten(w), JSON.stringify(r)); }
  const w = make({ ledger: [['2026/12/15 10:00', NAME, 'C1', 'U1', 'T1', 'トレA 一郎', 'cancelled', '', 'G1', 'calendar_sync', '', 'S1', 'b1-ev1', '通常', 1, '']] });
  ok('H3-20 取消済みの台帳の行は取り込み済みと数えない', w.call().success === true);
  const w2 = make();
  ok('H3-21 知らない予定 ID → NOT_FOUND', w2.call({ holdEventId: 'nope' }).code === 'NOT_FOUND' && nothingWritten(w2));
  const w3 = make({ b1Title: '[RESERVED] 通常_トレA_' + NAME + '様_line', mins: 60 });
  w3.b1.s = NOW - M; w3.cals.t1.forEach((x) => { if (x.title.indexOf('✅') === 0) x.s = NOW - M; });
  ok('H3-22 始まった枠 → PAST', w3.call().code === 'PAST');
}

console.log('=== H4 認可とスイッチ ===');
{
  const OWN = { trainerId: 'T3', role: 'owner', name: 'オーナ 三郎' }, A = { trainerId: 'T1', role: 'trainer', name: 'トレA 一郎' }, B = { trainerId: 'T2', role: 'trainer', name: 'トレB 二郎' };
  ok('H4-1 オーナーは替えられる', make({ actors: [OWN] }).call().success === true);
  ok('H4-2 今の担当は自分の枠を渡せる', make({ actors: [A] }).call().success === true);
  let w = make({ actors: [B] });
  ok('H4-3 ★他のトレーナーが今の担当を名乗っても FORBIDDEN', w.call({ newTrainerId: 'T4' }).code === 'FORBIDDEN' && nothingWritten(w));
  w = make({ actors: [B] });
  ok('H4-4 ★他のトレーナーが自分を今の担当と偽る（expect=自分）→ 題の姓と違う＝CHANGED', w.call({ expectTrainerId: 'T2', newTrainerId: 'T4' }).code === 'CHANGED' && nothingWritten(w));
  w = make({ actors: [null] });
  ok('H4-5 トレーナーでない → FORBIDDEN', w.call().code === 'FORBIDDEN' && nothingWritten(w));
  w = make({ actors: [A, null] });
  ok('H4-6 認可の直前の読み直しで無効化 → FORBIDDEN', w.call().code === 'FORBIDDEN' && nothingWritten(w));
  w = make({ actors: [A], mode: 'owner' });
  ok('H4-7 スイッチ owner：担当は NOT_LIVE', w.call().code === 'NOT_LIVE' && nothingWritten(w) && make({ actors: [OWN], mode: 'owner' }).call().success === true);
  w = make({ mode: null });
  ok('H4-8 ★スイッチ未設定 → NOT_LIVE', w.call().code === 'NOT_LIVE' && nothingWritten(w));
  w = make({ hold: null });
  ok('H4-12 ★LB_REASSIGN が on でも LB_REASSIGN_HOLD が未設定なら NOT_LIVE（反映しても既定 off）', w.call().code === 'NOT_LIVE' && nothingWritten(w));
  w = make({ actors: [A], hold: 'owner' });
  ok('H4-13 LB_REASSIGN_HOLD=owner：担当は NOT_LIVE・オーナーは通る', w.call().code === 'NOT_LIVE' && nothingWritten(w) && make({ actors: [OWN], hold: 'owner' }).call().success === true);
  w = make({ actors: [A], mode: 'owner', hold: 'on' });
  ok('H4-14 弱いほう：LB_REASSIGN=owner なら HOLD=on でも担当は NOT_LIVE', w.call().code === 'NOT_LIVE');
  w = make({ hold: null });
  ok('H4-15 スイッチの関数：off → owner → on → off（値を消す）・getAllTrainers の reassignHold', /off → owner/.test(w.ctx.lbReassignHoldSetOwner()) && w.ctx.getAllTrainers('U').reassignHold === 'owner'
     && /owner → on/.test(w.ctx.lbReassignHoldSetOn()) && w.ctx.getAllTrainers('U').reassignHold === 'on' && /on → off/.test(w.ctx.lbReassignHoldSetOff()) && !('LB_REASSIGN_HOLD' in w.props)
     && w.ctx.getAllTrainers('U').reassign === 'on');
  ok('H4-9 同じ担当 → SAME_TRAINER', make().call({ newTrainerId: 'T1' }).code === 'SAME_TRAINER');
  ok('H4-10 知らないトレーナー → BAD_REQUEST', make().call({ newTrainerId: 'T9' }).code === 'BAD_REQUEST');
  ok('H4-11 hidden のトレーナーへも替えられる（Q6）', make().call({ newTrainerId: 'T3' }).success === true);
}

console.log('=== H5 今の担当の確かめ（TOCTOU）===');
{
  let w = make({ b1Title: '[RESERVED] 通常_トレD_' + NAME + '様_line' });
  ok('H5-1 ★題の姓が画面の今の担当と違う → CHANGED', w.call().code === 'CHANGED' && nothingWritten(w));
  w = make({ b1Desc: HDESC('トレD 四郎') });
  ok('H5-2 説明欄の担当が違う → CHANGED', w.call().code === 'CHANGED' && nothingWritten(w));
  w = make({ b1Desc: HDESC('トレA 一郎') + '\n担当：トレD 四郎' });
  ok('H5-3 担当の行が2行 → CHANGED（どちらを書き換えるか決めない）', w.call().code === 'CHANGED' && nothingWritten(w));
  w = make();
  w.call();
  const again = w.call();
  ok('H5-4 二度目の同じ操作（画面は古い担当のまま）→ CHANGED', again.code === 'CHANGED' && w.live('t2').length === 1, JSON.stringify(again));
  w = make({ onGetById: (c) => { c.b1.forEach((x) => { x.deleted = true; }); } });
  ok('H5-5 ロックの中で枠が消されていた → NOT_FOUND・何も作らない', w.call().code === 'NOT_FOUND' && w.live('t2').length === 0);
}

console.log('=== H6 書く順番と巻き戻し ===');
{
  let w = make({ failCreate: true });
  let r = w.call();
  ok('H6-1 新しい予定を作れない → SERVER_ERROR・何も変わらない', r.code === 'SERVER_ERROR' && nothingWritten(w), JSON.stringify(r));
  w = make({ failB1Desc: () => true });
  r = w.call();
  ok('H6-2 B1 の説明欄を書けない → 新しい予定を消して SERVER_ERROR', r.code === 'SERVER_ERROR' && nothingWritten(w), JSON.stringify(r));
  w = make({ failB1Title: true });
  r = w.call();
  ok('H6-3 ★B1 の題を書けない → 説明欄を戻し新しい予定を消す（成功と言わない）', r.success === false && r.code === 'SERVER_ERROR' && nothingWritten(w) && noDoubleEntrance(w), JSON.stringify(r) + w.b1.desc);
  w = make({ failB1Title: true, failDelete: (x) => x.cal === 't2' });
  r = w.call();
  ok('H6-4 題も巻き戻しの削除もできない → orphan_new（新しい担当が余分に埋まるだけ・題は元）', r.code === 'SERVER_ERROR' && r.warn.includes('orphan_new') && w.b1.title === w.b1Title0 && noDoubleEntrance(w), JSON.stringify(r));
  w = make({ failDelete: (x) => x.cal === 't1' });
  r = w.call();
  ok('H6-5 元の予定を消せない → success＋old_event_left（元の担当が余分に埋まる＝安全側）', r.success === true && r.warn.includes('old_event_left') && w.live('t1').length === 1 && w.live('t2').length === 1 && noDoubleEntrance(w), JSON.stringify(r));
}

{
  let w = make({ titleNoStick: true });
  let r = w.call();
  ok('H6-6 ★題を書いたのに読み直すと元のまま（§14 の読み直し）→ 説明欄を戻し新しい予定を消して SERVER_ERROR', r.code === 'SERVER_ERROR' && nothingWritten(w) && noDoubleEntrance(w), JSON.stringify(r));
  w = make({ titleGarble: true });
  r = w.call();
  ok('H6-11 ★関門②（合わせた差分）：題を書いたが読み直しが違う → 題も元へ戻し、説明欄を戻し、新しい予定を消す', r.code === 'SERVER_ERROR' && nothingWritten(w) && noDoubleEntrance(w), JSON.stringify(r) + w.b1.title);
  w = make({ titleGarble: true, titleRestoreFail: true });
  r = w.call();
  ok('H6-12 ★題を元へ戻せない → 新しい担当の ✅ と説明欄は残す（題が新しい担当なのに予定が無い、を作らない）・warn', r.code === 'SERVER_ERROR' && r.warn.includes('b1_title_revert_failed')
     && w.live('t2').length === 1 && /^担当：トレB 二郎$/m.test(w.b1.desc) && /_トレB_/.test(w.b1.title) && noDoubleEntrance(w), JSON.stringify(r) + w.b1.title);
  w = make({ descNoStick: true });
  r = w.call();
  ok('H6-10 ★関門②：説明欄を書いたのに読み直すと新しい担当の行が無い → 題を書かずに新しい予定を消して SERVER_ERROR', r.code === 'SERVER_ERROR' && nothingWritten(w) && noDoubleEntrance(w), JSON.stringify(r) + w.b1.title);
  w = make({ pushFail: (to) => to === 'U-T2' });
  r = w.call();
  ok('H6-7 ★新しい担当へ送れない → success＋notify_new_failed（§14 と同じ・宛先ごとに見る）', r.success === true && r.warn.includes('notify_new_failed') && !r.warn.includes('notify_old_failed'), JSON.stringify(r));
  w = make({ props: {} });
  w.ctx.getTrainerLineId = (id) => (id === 'T1' ? '' : 'U-' + id);
  r = w.call();
  ok('H6-8 元の担当の LINE ID が空 → notify_old_failed・NOTIFY_FAIL_NO_LINE_ID の形で残す', r.success === true && r.warn.includes('notify_old_failed') && (w.log.nf || []).includes('NO_LINE_ID:reassign_old'), JSON.stringify(r) + JSON.stringify(w.log.nf));
  w = make({ failDelete: (x) => x.cal === 't1' });
  w.call();
  ok('H6-9 元の予定を消せなくても直し直しの記録（LB_REASSIGN_FIX）には積まない（台帳の予約ID で照合できない）', !('LB_REASSIGN_FIX' in w.props));
}

console.log('=== H7 ★会員登録後の同期（本物の syncExistingReservations）===');
{
  const members = [['Unew', 'C77', NAME, '', 'T1', '', '', 'verified', '', '', '', '', '']];
  const w = make({ members });
  ok('H7-0 付け替え', w.call().success === true);
  const s1 = w.ctx.syncExistingReservations(false);
  const rows = w.ledger.slice(1);
  ok('H7-1 ★新しい担当（T2）で1行だけ取り込む・残数の対象（confirmed・通常）・列13 は同じ B1 の予定 ID',
     s1.success === true && s1.synced === 1 && rows.length === 1 && rows[0][2] === 'C77' && rows[0][4] === 'T2' && rows[0][5] === 'トレB 二郎'
     && rows[0][6] === 'confirmed' && rows[0][12] === w.b1.id && rows[0][13] === '通常', JSON.stringify(s1) + JSON.stringify(rows));
  const s2 = w.ctx.syncExistingReservations(false);
  ok('H7-2 ★もう1回走らせても増えない（二重に数えない）', s2.success === true && s2.synced === 0 && w.ledger.length === 2, JSON.stringify(s2));
  ok('H7-3 取り込んだ後は ALREADY_LINKED で替えない（calendar_sync＝Q5）', w.call({ newTrainerId: 'T4', expectTrainerId: 'T2' }).code === 'ALREADY_LINKED');
  //   壊しの対照：題を書き換えなければ同期は元の担当で取り込む（＝題の書き換えが同期の担当を決めている）
  const w0 = make({ members });
  w0.ctx.syncExistingReservations(false);
  ok('H7-4 対照：付け替えなしなら元の担当（T1）で取り込む', w0.ledger[1] && w0.ledger[1][4] === 'T1');
}

console.log('=== H8 一覧の trainerId・削除のロック ===');
{
  const w = make();
  const l = w.ctx.listAdminSlots('Uactor');
  ok('H8-1 listAdminSlots は未登録客の枠に今の担当（題の姓が1人に決まる）', l.success === true && l.slots.length === 1 && l.slots[0].trainerId === 'T1' && l.slots[0].id === w.b1.id, JSON.stringify(l));
  w.call();
  ok('H8-2 付け替えの後は新しい担当', w.ctx.listAdminSlots('Uactor').slots[0].trainerId === 'T2');
  ok('H8-3 体験の枠は trainerId なし（ボタンを出さない）', make({ kind: '体験', mins: 90 }).ctx.listAdminSlots('Uactor').slots[0].trainerId === '');
  ok('H8-4 姓が2人のトレーナーは trainerId なし', make({ trainers: TR.concat([{ id: 'T5', name: 'トレA 五郎', email: 't4' }]) }).ctx.listAdminSlots('Uactor').slots[0].trainerId === '');
  const wd = make({ busy: true });
  const d = wd.ctx.deleteAdminSlot('Uactor', wd.b1.id);
  ok('H8-5 ★deleteAdminSlot はロックが取れなければ BUSY・何も消さない', d.code === 'BUSY' && !wd.b1.deleted && wd.live('t1').length === 1, JSON.stringify(d));
  const wd2 = make();
  wd2.call();
  const d2 = wd2.ctx.deleteAdminSlot('Uactor', wd2.b1.id);
  ok('H8-6 付け替えた枠も削除できる（新しい担当の ✅ も消える）・ロックを放す', d2.success === true && wd2.b1.deleted && wd2.live('t2').length === 0 && !wd2.lockHeld(), JSON.stringify(d2));
}

console.log('=== H9 設計105 S3・設計112 ===');
{
  const w = make({ truthD1: true });
  const r = w.call();
  ok('H9-1 ★予約の正本が D1 の間は断る（admin_hold には D1 の op が無い＝R）・何も書かない', r.code === 'TRUTH_D1' && nothingWritten(w), JSON.stringify(r));
  const ws = make({ actors: [{ trainerId: 'T1', role: 'trainer', name: 'トレA 一郎' }] });
  ws.ctx.LockService.getScriptLock = () => ({ tryLock: () => { ws.props.LB_REASSIGN_HOLD = 'owner'; return true; }, releaseLock: () => {}, hasLock: () => false });
  const rs = ws.call();
  ok('H9-4 関門②（軽）：ロックを待つ間にスイッチが owner になった → 担当は NOT_LIVE・何も書かない', rs.code === 'NOT_LIVE' && ws.live('t2').length === 0 && ws.b1.title === ws.b1Title0, JSON.stringify(rs));
  const wf = make({ flipD1OnLock: true });
  const rf = wf.call();
  ok('H9-1b ★ロックを待つ間に切り替えが始まった → ロックの中で読み直して TRUTH_D1・何も書かない・ロックを放す', rf.code === 'TRUTH_D1' && nothingWritten(wf), JSON.stringify(rf));
  const w2 = make();
  w2.call();
  const t = w2.ctx._LB_LOCK_TALLY && w2.ctx._LB_LOCK_TALLY.reassign;
  ok('H9-2 ★ロックの保持の長さを op reassign で数える（設計112 の _lbWlHoldWrap に乗る）', !!t && t.n === 1 && typeof t.holdSum === 'number' && typeof t.holdMax === 'number', JSON.stringify(w2.ctx._LB_LOCK_TALLY));
  const w3 = make({ busy: true });
  w3.call();
  const t3 = w3.ctx._LB_LOCK_TALLY && w3.ctx._LB_LOCK_TALLY.reassign;
  ok('H9-3 ロックが取れないときは保持を数えない（busy を数える）', !!t3 && t3.busy === 1 && t3.holdSum === undefined, JSON.stringify(w3.ctx._LB_LOCK_TALLY));
}

console.log(`\n${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
