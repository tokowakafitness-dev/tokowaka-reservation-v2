// 設計82：予約の担当だけを替える（line_reassignTrainer）を、本物の gas/LineBooking.js を node で動かして入口（_lbDispatch）から通す
//   実行: node worker/test/gas-reassign.test.js
//
//   1 成功：台帳は E・F列だけ／新しい担当に1件・元から0件／B1 の題の姓と説明欄／応答に氏名なし／お客様に送らない・2人の担当へ（ロックの外）
//   2 ロックと空き：BUSY／新しい担当が埋まり・シフト外／カレンダーが読めない／1F
//   3 書く順番と巻き戻し：どの段で落ちても「台帳は新しい担当・新しい担当のカレンダーに予定なし」を作らない（I-RA3）
//   4 認可：オーナー・今の担当・他のトレーナー・会員・読み直しで無効化（I-RA4）・スイッチ
//   5 予定の特定（I-RA5）：0件・2件・[消化]・customer_id・タグ・[TEST]・B1 の予備の探し方・B1 の形・レンタル
//   7 行の検査：PAST・ALREADY・CHANGED・SAME_TRAINER・対象外（G…・calendar_sync・manual_link・レンタル）・ロックの中の読み直し・体験90分・振替・hidden
//   8 スイッチの関数と getAllTrainers の reassign
//   9 集合（ソースから機械で）と edgeAfterWrite が写しを作り直すこと
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { writeLockSrc, pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

const BLOCK = (() => { const i = LB.indexOf('REASSIGN_BEGIN'), j = LB.indexOf('// REASSIGN_END'); if (i < 0 || j < 0) throw new Error('REASSIGN の区間が無い'); return LB.slice(LB.lastIndexOf('\n', i), j); })();
const M = 60000;
const NOW = new Date('2026-12-10T10:00:00+09:00').getTime();
const START = new Date('2026-12-15T10:00:00+09:00').getTime();
const RID = 'L20261215100000_T1_abcd0001';
const NAME = 'テスト 太郎';
const TR = [
  { id: 'T1', name: 'トレA 一郎', email: 't1' },
  { id: 'T2', name: 'トレB 二郎', email: 't2' },
  { id: 'T3', name: 'オーナ 三郎', email: 't3', hidden: true },
];
const DESC = '担当：トレA 一郎\nchannel：line\ncustomer_id：C1';

function make(o = {}) {
  let evSeq = 0;
  const log = { push: [], metrics: [], lockHeldAtPush: [], created: [] };
  let lockHeld = false;
  const props = Object.assign({ LB_REASSIGN: o.mode === undefined ? 'on' : o.mode }, o.props || {});
  if (o.mode === null) delete props.LB_REASSIGN;
  class FD extends Date { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
  function ev(cal, title, s, e, desc, tag) {
    const x = { id: 'ev' + (++evSeq), cal, title, s, e, desc, tag, deleted: false,
      getId: () => x.id, getTitle: () => x.title, getDescription: () => x.desc, getStartTime: () => new FD(x.s), getEndTime: () => new FD(x.e),
      getTag: (k) => (k === 'lbResId' ? (x.tag || null) : null),
      setTag: (k, v) => { if (o.failTagSet) throw new Error('tag'); x.tag = v; },
      setTitle: (t) => { if (cal === 'b1' && o.failB1Title) throw new Error('b1'); x.title = t; },
      setDescription: (d) => { x.desc = d; },
      deleteEvent: () => { if (o.failDelete && o.failDelete(x)) throw new Error('del'); x.deleted = true; } };
    cals[cal].push(x);
    return x;
  }
  const cals = { b1: [], t1: [], t2: [], t3: [] };
  const end = START + (o.mins || 60) * M;
  const b1Title = o.b1Title || ('[RESERVED] 通常_トレA_' + NAME + '様_line');
  const b1 = ev('b1', b1Title, START, end, o.b1Desc || DESC, RID);
  for (const c of ['t1', 't2', 't3']) if (!(o.noShift || []).includes(c)) ev(c, '出勤', START - 2 * 60 * M, START + 8 * 60 * M, '', '');
  const t1 = o.noOldEv ? null : ev('t1', (o.tPrefix || '') + '✅ ' + NAME + '様｜セッション_line', START, end, o.tDesc || DESC, o.tTag === undefined ? RID : o.tTag);
  if (o.twoOld) ev('t1', '✅ ' + NAME + '様｜セッション_line', START, end, DESC, '');
  if (o.consumedOld) ev('t1', '[消化] ✅ ' + NAME + '様｜セッション_line', START, end, DESC, '');
  if (o.b1Dup) ev('b1', b1Title, START, end, o.b1Desc || DESC, '');
  if (o.t2Busy) ev('t2', '✅ 別の 会員様｜セッション_line', o.t2Busy[0], o.t2Busy[1], '', '');
  const row = o.row || [new FD(START), NAME, 'C1', 'Ucust', 'T1', 'トレA 一郎', 'confirmed', '', RID, 'line', 'ts', 'S1', o.b1Id === undefined ? b1.id : o.b1Id, '通常', 1];
  const row0 = row.slice();
  const sheet = {
    getLastRow: () => 2, getLastColumn: () => 15,
    getRange: (r, c, nr, nc) => ({
      getValues: () => [row.slice(c - 1, c - 1 + nc)],
      setValues: (v) => { if (o.failSetValues && o.failSetValues(v)) throw new Error('sheet'); for (let k = 0; k < v[0].length; k++) row[c - 1 + k] = v[0][k]; },
    }),
  };
  const actors = (o.actors || [{ trainerId: 'T3', role: 'owner', name: 'オーナ 三郎' }]).slice();
  let actorCall = 0;
  const calendarOf = (id) => (o.nullCal && o.nullCal.includes(id) ? null : {
    getEvents: (s, e) => cals[id].filter((x) => !x.deleted && x.s < e.getTime() && x.e > s.getTime()),
    getEventById: (eid) => cals[id].find((x) => x.id === eid && !x.deleted) || null,
    createEvent: (t, s, e, op) => { if (o.failCreate) throw new Error('create'); const x = ev(id, t, s.getTime(), e.getTime(), op.description, ''); log.created.push(x); return x; },
  });
  const ctx = {
    Date: FD, Math, String, Number, JSON, Array, Object, isNaN, isFinite, RegExp, Error, Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (o.busy) return false; lockHeld = true; if (o.onLock) o.onLock(row); return true; }, releaseLock: () => { lockHeld = false; }, hasLock: () => lockHeld }) },
    SpreadsheetApp: { flush: () => {} },
    CalendarApp: { getCalendarById: (id) => calendarOf(id) },
    CALENDAR_IDS: { CAPACITY_B1: 'b1', TRAINERS: TR },
    SETTINGS: { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60 }, LINE_BOOKING: { RESV_SHEET: 'line_reservations' },
    Utilities: { formatDate: (d) => new Date(d).toISOString().slice(0, 16) },
    _lbSheet: () => sheet,
    getTrainerByLine: () => { const a = actors.length > 1 ? actors.shift() : actors[0]; actorCall++; return a; },
    requireTrainer: () => actors[0],
    _lbParseResvDate: (v) => (v instanceof Date ? v : null),
    _lbFmtResvLabel: () => '12/15(火) 10:00',
    isShiftEvent: (t) => t === '出勤',
    _lbIsBusyTitle: (t) => t !== '出勤',
    _lb1FBlockEnabled: () => !!o.f1,
    _lb1FTrainerBusy: () => o.f1 || { ok: true, trainerBusy: {}, blockAll: [] },
    getTrainerLineId: (id) => 'U-' + id,
    _lbPush: (to, text, purpose) => { log.push.push({ to, text, purpose }); log.lockHeldAtPush.push(lockHeld); return true; },
    _lbLogOutcome: (oc, ch, detail) => { log.metrics.push([oc, ch, detail]); },
    _LB_WRITE_CUST: null,
    _lbResvGate: () => ({ mode: 'ledger' }),   // 設計105 S3：ledger の経路（d1 は gas-resv-s3-reassign.test.js）
  };
  vm.createContext(ctx);
  vm.runInContext(writeLockSrc(LB) + pluckVar(LB, 'LB_WP') + pluckVar(LB, 'LB_WP_CODES') + 'var _LB_WP = null;\n'
    + ['_lbWpStart', '_lbWpMark', '_lbIsOwnerRole', '_lbTrainerById', '_lbCheckTrainerAvailable', '_lbOverlapsBusy', '_lbDispatch', '_lbScreenOpId', 'getAllTrainers'].map((n) => pluckFn(LB, n)).join('\n')
    + BLOCK, ctx);
  const call = (p = {}) => ctx._lbDispatch(Object.assign({ reservationId: RID, newTrainerId: 'T2', expectTrainerId: 'T1' }, p), 'line_reassignTrainer', 'Uactor', { ok: true });
  const live = (c) => cals[c].filter((x) => !x.deleted && x.title !== '出勤' && x.title.indexOf(NAME) >= 0);
  const w = { ctx, call, row, row0, cals, b1, t1, log, props, live, lockHeld: () => lockHeld };
  w.b1Title0 = b1.title; w.t1n0 = live('t1').length;
  return w;
}
//   I-RA3 の表：台帳が新しい担当なら、新しい担当のカレンダーに予約の予定がある
function noDoubleEntrance(w) { return w.row[4] !== 'T2' || w.live('t2').length >= 1; }
function nothingWritten(w) {
  return JSON.stringify(w.row.map(String)) === JSON.stringify(w.row0.map(String)) && w.live('t2').length === 0 && w.live('t1').length === w.t1n0
    && w.b1.title === w.b1Title0 && !w.b1.deleted && w.log.push.length === 0 && !w.lockHeld();
}

console.log('=== 1 成功 ===');
{
  const w = make();
  const r = w.call();
  ok('1-0 成功', r.success === true && r.customerId === 'C1' && r.trainerId === 'T2', JSON.stringify(r));
  ok('1-1 ★台帳は E・F列だけが変わる（日時・status・予約ID・session_id・種別・人数は同じ）',
     w.row.every((v, i) => (i === 4 ? v === 'T2' : i === 5 ? v === 'トレB 二郎' : String(v) === String(w.row0[i]))), JSON.stringify(w.row));
  const n2 = w.live('t2');
  ok('1-2 ★新しい担当のカレンダーに1件（題・時間は元のまま・説明欄の担当だけ新しい名前・タグを写す）',
     n2.length === 1 && n2[0].title === '✅ ' + NAME + '様｜セッション_line' && n2[0].s === START && n2[0].e === START + 60 * M
     && /^担当：トレB 二郎$/m.test(n2[0].desc) && /customer_id：C1/.test(n2[0].desc) && n2[0].tag === RID, JSON.stringify(n2.map((x) => [x.title, x.desc, x.tag])));
  ok('1-3 元の担当の予約の予定は消える（シフトは残る）', w.live('t1').length === 0 && w.cals.t1.some((x) => x.title === '出勤' && !x.deleted));
  ok('1-4 ★B1 の題の姓と説明欄の担当・監査の1行', w.b1.title === '[RESERVED] 通常_トレB_' + NAME + '様_line' && /^担当：トレB 二郎$/m.test(w.b1.desc)
     && /担当変更：トレA 一郎→トレB 二郎/.test(w.b1.desc) && /customer_id：C1/.test(w.b1.desc) && !w.b1.deleted, w.b1.title + ' / ' + w.b1.desc);
  ok('1-5 応答に顧客の氏名・LINE ID が無い', !JSON.stringify(r).includes(NAME) && !JSON.stringify(r).includes('Ucust'));
  ok('1-6 ★お客様へは送らない・新しい担当と元の担当の2通（Q1）・残数の文なし（I47）',
     w.log.push.length === 2 && w.log.push.every((p) => p.to !== 'Ucust' && !/残/.test(p.text)) && w.log.push.some((p) => p.to === 'U-T2' && p.purpose === 'reassign_new')
     && w.log.push.some((p) => p.to === 'U-T1' && p.purpose === 'reassign_old') && /担当：トレB 二郎（前：トレA 一郎）/.test(w.log.push[0].text), JSON.stringify(w.log.push));
  ok('1-7 ★通知はロックを放した後（I19）・ロックは放してある', w.log.lockHeldAtPush.every((h) => h === false) && !w.lockHeld());
  ok('1-8 記録は REASSIGN_OK・氏名・予約ID・LINE ID を含まない', w.log.metrics.length === 1 && w.log.metrics[0][0] === 'REASSIGN_OK' && w.log.metrics[0][1] === 'reassign'
     && !JSON.stringify(w.log.metrics).match(/テスト|L2026|Uactor|Ucust/), JSON.stringify(w.log.metrics));
  ok('1-9 写しの作り直しに会員IDだけを渡す（_LB_WRITE_CUST）', w.ctx._LB_WRITE_CUST && w.ctx._LB_WRITE_CUST.id === 'C1');
  const w2 = make(); w2.call();
  const r2 = w2.call({ newTrainerId: 'T1', expectTrainerId: 'T2' });
  ok('1-10 同じ操作で元の担当へ戻せる（日時・残数は動いていない）', r2.success === true && w2.row[4] === 'T1' && w2.live('t1').length === 1 && w2.live('t2').length === 0
     && w2.b1.title.indexOf('_トレA_') > 0, JSON.stringify(r2) + w2.b1.title);
}

console.log('=== 2 ロックと空き ===');
{
  let w = make({ busy: true });
  let r = w.call();
  ok('2-1 ★ロックが取れなければ BUSY・何も書かない（I-RA2・I81）', r.code === 'BUSY' && nothingWritten(w), JSON.stringify(r));
  w = make({ t2Busy: [START + 30 * M, START + 90 * M] });
  r = w.call();
  ok('2-2 新しい担当が埋まっている → SLOT_TAKEN・何も書かない', r.code === 'SLOT_TAKEN' && nothingWritten(w), JSON.stringify(r));
  w = make({ noShift: ['t2'] });
  r = w.call();
  ok('2-3 新しい担当のシフト外 → SLOT_TAKEN', r.code === 'SLOT_TAKEN' && nothingWritten(w), JSON.stringify(r));
  w = make({ nullCal: ['t2'] });
  r = w.call();
  ok('2-4 新しい担当のカレンダーが読めない → SLOT_CHECK_UNAVAILABLE（空いているとは言わない）', r.code === 'SLOT_CHECK_UNAVAILABLE' && nothingWritten(w), JSON.stringify(r));
  w = make({ f1: { ok: false, trainerBusy: {}, blockAll: [] } });
  r = w.call();
  ok('2-5 1F が on で読めない → SLOT_CHECK_UNAVAILABLE', r.code === 'SLOT_CHECK_UNAVAILABLE' && nothingWritten(w), JSON.stringify(r));
  w = make({ f1: { ok: true, trainerBusy: { T2: [{ start: new Date(START), end: new Date(START + 60 * M) }] }, blockAll: [] } });
  r = w.call();
  ok('2-6 1F が on で新しい担当が 1F で埋まり → SLOT_TAKEN', r.code === 'SLOT_TAKEN' && nothingWritten(w), JSON.stringify(r));
}

console.log('=== 3 書く順番と巻き戻し（I-RA3）===');
{
  let w = make({ failCreate: true });
  let r = w.call();
  ok('3-1 新しい予定を作れない → SERVER_ERROR・何も変わらない', r.code === 'SERVER_ERROR' && nothingWritten(w), JSON.stringify(r));
  w = make({ failSetValues: () => true });
  r = w.call();
  ok('3-2 台帳を書けない → 新しい予定を消して SERVER_ERROR・台帳は元', r.code === 'SERVER_ERROR' && w.row[4] === 'T1' && w.live('t2').length === 0 && w.live('t1').length === 1 && noDoubleEntrance(w), JSON.stringify(r));
  w = make({ failSetValues: () => true, failDelete: (x) => x.cal === 't2' });
  r = w.call();
  ok('3-3 台帳も巻き戻しの削除もできない → orphan_new（新しい担当が余分に埋まるだけ）', r.code === 'SERVER_ERROR' && r.warn.includes('orphan_new') && w.row[4] === 'T1' && noDoubleEntrance(w), JSON.stringify(r));
  w = make({ failB1Title: true });
  r = w.call();
  ok('3-4 ★B1 の題を書けない → 台帳を戻し、新しい予定を消す（成功と言わない）', r.success === false && r.code === 'SERVER_ERROR' && w.row[4] === 'T1' && w.row[5] === 'トレA 一郎'
     && w.live('t2').length === 0 && w.live('t1').length === 1 && w.log.push.length === 0 && noDoubleEntrance(w), JSON.stringify(r));
  w = make({ failB1Title: true, failSetValues: (v) => v[0][0] === 'T1' });
  r = w.call();
  ok('3-5 ★B1 も台帳の戻しもできない → 新しい予定は残す（台帳は新しい担当のまま・二重予約の入口を作らない）', r.success === false && r.warn.includes('ledger_revert_failed')
     && w.row[4] === 'T2' && w.live('t2').length === 1 && noDoubleEntrance(w), JSON.stringify(r));
  w = make({ failDelete: (x) => x.cal === 't1' });
  r = w.call();
  ok('3-6 元の予定を消せない → success＋old_event_left（元の担当が余分に埋まる＝安全側）', r.success === true && r.warn.includes('old_event_left') && w.live('t1').length === 1 && w.live('t2').length === 1
     && /warn=old_event_left/.test(w.log.metrics[0][2]), JSON.stringify(r));
  w = make({ failTagSet: true });
  r = w.call();
  ok('3-7 タグを写せない → 進む（warn tag_not_copied・タグなし＝owncopy では埋まりのまま）', r.success === true && r.warn.includes('tag_not_copied'), JSON.stringify(r));
}

console.log('=== 4 認可とスイッチ（I-RA4）===');
{
  const OWN = { trainerId: 'T3', role: 'owner', name: 'オーナ 三郎' }, A = { trainerId: 'T1', role: 'trainer', name: 'トレA 一郎' }, B = { trainerId: 'T2', role: 'trainer', name: 'トレB 二郎' };
  ok('4-1 オーナーは他人の予約を替えられる', make({ actors: [OWN] }).call().success === true);
  ok('4-2 今の担当は自分の予約を渡せる', make({ actors: [A] }).call().success === true);
  let w = make({ actors: [B] });
  let r = w.call({ newTrainerId: 'T3' });
  ok('4-3 ★他のトレーナー（予約の担当でない）→ FORBIDDEN・何も書かない', r.code === 'FORBIDDEN' && nothingWritten(w), JSON.stringify(r));
  w = make({ actors: [null] });
  r = w.call();
  ok('4-4 会員（トレーナーでない）→ FORBIDDEN', r.code === 'FORBIDDEN' && nothingWritten(w), JSON.stringify(r));
  w = make({ actors: [A, null] });
  r = w.call();
  ok('4-5 ★認可の直前の読み直しで無効化されていれば FORBIDDEN', r.code === 'FORBIDDEN' && nothingWritten(w), JSON.stringify(r));
  w = make({ actors: [A], mode: 'owner' });
  r = w.call();
  ok('4-6 スイッチ owner：担当は NOT_LIVE・オーナーは通る', r.code === 'NOT_LIVE' && nothingWritten(w) && make({ actors: [OWN], mode: 'owner' }).call().success === true, JSON.stringify(r));
  w = make({ mode: null });
  r = w.call();
  ok('4-7 ★スイッチ未設定（既定）→ NOT_LIVE・何も書かない', r.code === 'NOT_LIVE' && nothingWritten(w), JSON.stringify(r));
  ok('4-8 知らない値もオフ', make({ mode: 'yes' }).call().code === 'NOT_LIVE');
}

console.log('=== 5 予定の特定（I-RA5）===');
{
  const cases = [
    ['5-1 元の担当の予定が0件 → TRAINER_EVENT_UNCLEAR', { noOldEv: true }, 'TRAINER_EVENT_UNCLEAR'],
    ['5-2 同じ形が2件 → TRAINER_EVENT_UNCLEAR（推測で消さない）', { twoOld: true }, 'TRAINER_EVENT_UNCLEAR'],
    ['5-3 説明欄の customer_id が違う（同じ名前の別の人）→ TRAINER_EVENT_UNCLEAR', { tDesc: '担当：トレA 一郎\ncustomer_id：C9' }, 'TRAINER_EVENT_UNCLEAR'],
    ['5-4 タグが別の予約ID → TRAINER_EVENT_UNCLEAR', { tTag: 'L20261215100000_T1_other999' }, 'TRAINER_EVENT_UNCLEAR'],
    ['5-5 B1 が見つからない（ID も同じ開始の予定も合わない）→ B1_EVENT_UNCLEAR', { b1Title: '[RESERVED] 通常_トレZ_' + NAME + '様_line' }, 'B1_EVENT_UNCLEAR'],
    ['5-6 B1 の説明欄の customer_id が違う → B1_EVENT_UNCLEAR', { b1Desc: '担当：トレA 一郎\ncustomer_id：C9' }, 'B1_EVENT_UNCLEAR'],
    ['5-7 ★B1 の題の種別がレンタル → NOT_SUPPORTED（Q4）', { b1Title: '[RESERVED] レンタル_トレA_' + NAME + '様_line' }, 'NOT_SUPPORTED'],
  ];
  for (const [nm, op, code] of cases) { const w = make(op); const r = w.call(); ok(nm, r.code === code && nothingWritten(w), JSON.stringify(r)); }
  let w = make({ consumedOld: true });
  ok('5-8 [消化] の予定は数えない（1件に決まる）', w.call().success === true && w.cals.t1.some((x) => /^\[消化\]/.test(x.title) && !x.deleted));
  w = make({ tPrefix: '[TEST] ', b1Title: '[TEST] [RESERVED] 通常_トレA_' + NAME + '様_line' });
  let r = w.call();
  ok('5-9 staging の [TEST] 接頭辞でも特定できる・接頭辞は残る', r.success === true && w.b1.title === '[TEST] [RESERVED] 通常_トレB_' + NAME + '様_line' && w.live('t2')[0].title.indexOf('[TEST] ✅') === 0, JSON.stringify(r) + w.b1.title);
  w = make({ b1Id: '' });
  r = w.call();
  ok('5-10 列13 が空でも、同じ開始・同じ形の B1 がちょうど1件なら使う', r.success === true && w.b1.title.indexOf('_トレB_') > 0, JSON.stringify(r));
  w = make({ b1Dup: true });
  r = w.call();
  ok('5-12 ★関門②：列13 の ID があっても、同じ形の B1 が2件なら B1_EVENT_UNCLEAR', r.code === 'B1_EVENT_UNCLEAR' && nothingWritten(w), JSON.stringify(r));
  w = make({ b1Id: 'ev999' });
  r = w.call();
  ok('5-13 列13 の ID と、ただ1件の候補の ID が違えば B1_EVENT_UNCLEAR', r.code === 'B1_EVENT_UNCLEAR' && nothingWritten(w), JSON.stringify(r));
  w = make({ tTag: '' });
  ok('5-11 タグの無い予定（付け直し前）も customer_id が合えば使える', w.call().success === true);
}

console.log('=== 7 行の検査 ===');
{
  const base = () => [new Date(START), NAME, 'C1', 'Ucust', 'T1', 'トレA 一郎', 'confirmed', '', RID, 'line', 'ts', 'S1', '', '通常', 1];
  const R = (f) => { const x = base(); f(x); return x; };
  const cases = [
    ['7-1 過ぎた予約 → PAST', R((x) => { x[0] = new Date(NOW - M); }), {}, 'PAST'],
    ['7-1b ★始まった予約（開始＝今）→ PAST（Q9＝開始前だけ）', R((x) => { x[0] = new Date(NOW); }), {}, 'PAST'],
    ['7-2 取消済み → ALREADY', R((x) => { x[6] = 'cancelled'; }), {}, 'ALREADY'],
    ['7-3 画面が見ていた担当と違う → CHANGED', base(), { expectTrainerId: 'T2', newTrainerId: 'T3' }, 'CHANGED'],
    ['7-4 同じ担当 → SAME_TRAINER', base(), { newTrainerId: 'T1' }, 'SAME_TRAINER'],
    ['7-5 知らないトレーナー → BAD_REQUEST', base(), { newTrainerId: 'T9' }, 'BAD_REQUEST'],
    ['7-6 ★カレンダーの取り込みの振替（ID が G…・channel transfer）→ NOT_SUPPORTED（Q5）', R((x) => { x[8] = 'G20261215100000_T1'; x[9] = 'transfer'; }), { reservationId: 'G20261215100000_T1' }, 'NOT_SUPPORTED'],
    ['7-7 channel calendar_sync → NOT_SUPPORTED', R((x) => { x[9] = 'calendar_sync'; }), {}, 'NOT_SUPPORTED'],
    ['7-8 channel manual_link → NOT_SUPPORTED', R((x) => { x[9] = 'manual_link'; }), {}, 'NOT_SUPPORTED'],
    ['7-9 種別（列14）レンタル → NOT_SUPPORTED（Q4）', R((x) => { x[13] = 'レンタル'; }), {}, 'NOT_SUPPORTED'],
    ['7-10 顧客ID の無い行 → NOT_SUPPORTED', R((x) => { x[2] = ''; }), {}, 'NOT_SUPPORTED'],
    ['7-11 入力が空 → BAD_REQUEST', base(), { expectTrainerId: '' }, 'BAD_REQUEST'],
  ];
  for (const [nm, row, p, code] of cases) { const w = make({ row }); const r = w.call(p); ok(nm, r.code === code && nothingWritten(w), JSON.stringify(r)); }
  let w = make({ onLock: (row) => { row[6] = 'cancelled'; } });
  let r = w.call();
  ok('7-12 ★ロックの中で読み直す（ロックを待つ間に取消された）→ ALREADY・何も書かない', r.code === 'ALREADY' && w.live('t2').length === 0 && w.row[4] === 'T1', JSON.stringify(r));
  w = make({ onLock: (row) => { row[4] = 'T3'; } });
  r = w.call();
  ok('7-13 ロックを待つ間に別の端末が担当を替えた → CHANGED', r.code === 'CHANGED' && w.live('t2').length === 0, JSON.stringify(r));
  w = make({ mins: 90, t2Busy: [START + 70 * M, START + 120 * M] });
  r = w.call();
  ok('7-14 ★体験（90分）は元の予定の終わりまでで空きを見る（70分後の別の予約で SLOT_TAKEN）', r.code === 'SLOT_TAKEN' && nothingWritten(w), JSON.stringify(r));
  w = make({ mins: 90 });
  r = w.call();
  ok('7-15 体験は替えられる・新しい予定も90分（Q4）', r.success === true && w.live('t2')[0].e === START + 90 * M, JSON.stringify(r));
  w = make({ row: R((x) => { x[9] = 'transfer'; x[13] = '振替'; }), b1Title: '[RESERVED] 振替_トレA_' + NAME + '様_line' });
  r = w.call();
  ok('7-16 システムが作った振替（L…）は替えられる（Q3）', r.success === true && w.b1.title === '[RESERVED] 振替_トレB_' + NAME + '様_line', JSON.stringify(r));
  w = make();
  r = w.call({ newTrainerId: 'T3' });
  ok('7-17 hidden のトレーナーも選べる（Q6）', r.success === true && w.row[4] === 'T3', JSON.stringify(r));
  ok('7-18 失敗も記録する（REASSIGN_<コード>）', (() => { const x = make({ mode: null }); x.call(); return x.log.metrics[0] && x.log.metrics[0][0] === 'REASSIGN_NOT_LIVE'; })());
}

console.log('=== 8 スイッチの関数と getAllTrainers ===');
{
  const w = make({ mode: null });
  ok('8-1 lbReassignSetOwner → owner', /off → owner/.test(w.ctx.lbReassignSetOwner()) && w.props.LB_REASSIGN === 'owner');
  ok('8-2 lbReassignSetOn → on', /owner → on/.test(w.ctx.lbReassignSetOn()) && w.props.LB_REASSIGN === 'on');
  ok('8-3 ★lbReassignSetOff は値を消す（"0" を置かない）', /on → off/.test(w.ctx.lbReassignSetOff()) && !('LB_REASSIGN' in w.props));
  const g = w.ctx.getAllTrainers('Uactor');
  ok('8-4 getAllTrainers は reassign（off）と hidden を含む全員を返す', g.reassign === 'off' && g.trainers.length === 3 && g.trainers.some((t) => t.id === 'T3'), JSON.stringify(g));
  w.ctx.lbReassignSetOwner();
  ok('8-5 getAllTrainers の reassign はスイッチの値', w.ctx.getAllTrainers('Uactor').reassign === 'owner');
}

console.log('=== 9 集合と写し ===');
{
  const setOf = (src, name) => { const m = src.match(new RegExp('var ' + name + ' = \\{([\\s\\S]*?)\\};')); return m ? m[1] : ''; };
  ok('9-1 EDGE_AFTER_WRITE に line_reassignTrainer', /\bline_reassignTrainer: 1/.test(setOf(PE, 'EDGE_AFTER_WRITE')));
  ok('9-2 EDGE_CALSYNC_AFTER に line_reassignTrainer', /\bline_reassignTrainer: 1/.test(setOf(PE, 'EDGE_CALSYNC_AFTER')));
  ok('9-3 ★EDGE_SLOTS_ONLY_LAG には載せない（写しは応答の前に送る）', !/reassign/.test(setOf(PE, 'EDGE_SLOTS_ONLY_LAG')));
  ok('9-4 LB_LC.WRITE_OPS・LB_WP_CODES（LB_WP.OPS には入れない＝EDGE_SLOTS_ONLY_LAG と同じ9つ）', !/line_reassignTrainer: 1/.test(pluckVar(LB, 'LB_WP')) && /reassign: 1/.test(pluckVar(LB, 'LB_LC'))
     && ['SAME_TRAINER', 'CHANGED', 'NOT_SUPPORTED', 'TRAINER_EVENT_UNCLEAR', 'B1_EVENT_UNCLEAR'].every((c) => new RegExp('\\b' + c + ': 1').test(pluckVar(LB, 'LB_WP_CODES'))));
  ok('9-5 getBookingMetrics は REASSIGN_ を予約の成否から分ける', /indexOf\('REASSIGN_'\) === 0\) \{ reassign\[oc\]/.test(pluckFn(LB, 'getBookingMetrics')));
  const hl = pluckFn(LB, 'handleLineGet');
  ok('9-6 入口 handleLineGet は _lbDispatch の後に edgeAfterWrite を呼ぶ', hl.indexOf('_lbDispatch(') > 0 && hl.indexOf('edgeAfterWrite(') > hl.indexOf('_lbDispatch('));
  //   edgeAfterWrite を本物で動かす：成功なら空き枠の同期を積み、応答の customerId の会員の予約の写しを送る（後ろ回しにしない）
  const log = [];
  const ctx = { String, Number, JSON, Math, Object, Date, Logger: { log: () => {} },
    _edgeEnabled: () => true, _lbScheduleCalSync: () => { log.push('cal'); return true; }, lbDwEnqueue: () => 7, _lbEdgeDeferOn: () => true,
    getCustomerByLine: () => { log.push('map'); return null; }, MAP_COL: { CUSTOMER_ID: 2, NAME: 3 },
    _edgeNameByCustomerId: () => '', _edgeSendAfterWrite: (cid, nm, seq) => { log.push('send:' + cid + ':' + seq); return { home: true, reservations: true }; },
    _lbWpMark: () => {}, _LB_WRITE_CUST: { id: 'C1' }, _lbEdgePendingAdd: () => true, _edgeSendMark: () => true, _lbEdgeDeferCount: () => {} };
  vm.createContext(ctx);
  vm.runInContext(pluckVar(PE, 'EDGE_AFTER_WRITE') + pluckVar(PE, 'EDGE_CALSYNC_AFTER') + pluckVar(PE, 'EDGE_SLOTS_ONLY_LAG') + pluckFn(PE, 'edgeAfterWrite'), ctx);
  const res = { success: true, customerId: 'C1' };
  ctx.edgeAfterWrite('line_reassignTrainer', {}, res, 'Uactor');
  ok('9-7 ★成功の後：空き枠の同期を積み・C1 の写しを応答の前に送る・操作者の LINE ID から会員を探さない', log.join(',') === 'cal,send:C1:7' && res.edgeSynced === false, log.join(',') + ' ' + JSON.stringify(res));
  log.length = 0;
  ctx.edgeAfterWrite('line_reassignTrainer', {}, { success: false, code: 'SLOT_TAKEN' }, 'Uactor');
  ok('9-8 失敗では何もしない', log.length === 0);
}

console.log(`\n${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
