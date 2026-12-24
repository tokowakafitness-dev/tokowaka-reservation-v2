// 設計117：予約の履歴（旧 来店の履歴・2026-12-22 オーナー決定・改訂2 2026-12-24 で見出しと今月の数え方）。お客様の詳細のいちばん下。
//   実行: node worker/test/visit-history.test.js（TZ=UTC と TZ=Asia/Tokyo の両方で通す）
//
//   B 境目：3か月の鍵と一覧の下限（日本時間の月・月末の詰め）
//   G GAS：getVisitHistoryForTrainer を本物のまま（台帳を身代わり）。来店だけ数える・当日取消は一覧だけ・無料取消と変更前は出さない・担当外は FORBIDDEN
//   W Worker：台帳の行を本物の押し出し（_edgeReservations）で D1 の語彙に変え、本物の SQLite（全 migration）に入れて c_visitHistory を呼ぶ
//     ★GAS と Worker が同じ台帳から同じ答えを返す（数え方の写しの食い違いを捕まえる）
//   V 今月のこれからの予約（設計117 改訂2）：今月だけ来店＋予約（booked で開始が今以後・日本時間で今月中）・内訳 visit／upcoming・先月は来店だけ・来月の予約は入れない
//   C 分母（設計117 改訂1）：その月の月額の契約の回数を契約の写し（calc_contract_rows）から。本物の SQLite に入れて c_visitHistory を入口から
//   P 入口の許可表：会員の端末から届かない
//   S 画面：本番の liff/index.html を jsdom で起動 → 顧客一覧 → お客様の詳細を開く（入口から）。いちばん下・回数・札・5件→［もっと見る］
//   ★名前は架空（甲野・乙川・丙田）。実在の会員・トレーナーを書かない

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import * as compat from '../src/routes/compat.js';
import { resvLabel } from '../src/routes/compat.js';
import { vhBounds, buildVisitHistory, VH_COUNT_SAMEDAY, vhMonthlyOf } from '../src/lib/visit-history.js';
import { assembleCalcInput } from '../src/calc.js';
import { _lbComputeRemaining } from '../src/allocate.js';
import { isAllowed } from '../src/perms.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');
const ROOT = join(W, '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
function pluckFn(src, name) {
  const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
const jst = (y, m, d, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h - 9, mi);
const NOW = jst(2026, 12, 22, 15, 0);

// ================= B 境目 =================
{
  const b = vhBounds(NOW);
  ok('B1 今月・先月・先々月の鍵（日本時間）', b.months.join(',') === '2026-12,2026-11,2026-10', b.months.join(','));
  ok('B2 一覧の下限＝3か月前の同じ日の0時（日本時間）', b.fromMs === jst(2026, 9, 22), new Date(b.fromMs).toISOString());
  const e = vhBounds(jst(2026, 5, 31, 12));
  ok('B3 月末：3か月前の月に同じ日が無ければその月の末日', e.fromMs === jst(2026, 2, 28) && e.months.join(',') === '2026-05,2026-04,2026-03');
  const j = vhBounds(jst(2027, 1, 1, 0, 30));
  ok('B4 ★年をまたぐ・日本時間の元日0時半（UTC ではまだ12月31日）＝今月は1月', j.months.join(',') === '2027-01,2026-12,2026-11' && j.fromMs === jst(2026, 10, 1), j.months.join(','));
  const k = vhBounds(jst(2026, 12, 1, 8, 59));
  ok('B5 ★日本時間の12月1日 8:59（UTC は11月30日）＝今月は12月', k.months[0] === '2026-12');
}

// ================= 台帳の身代わり =================
//   [日時, 氏名, 会員ID, LINE, 担当ID, 担当名, 状態, , 備考(resId), 経路, , session_id, 予定ID, 種別, 人数, 長さ]
const TRN = { T1: '甲野 一郎', T2: '乙川　二郎', T3: '丙田' };
let seq = 0;
function lrow(ms, cid, tid, st, ch) {
  seq++;
  return [new Date(ms), '架空 会員', cid, 'U' + cid, tid, TRN[tid] || '', st, '', 'R' + seq + '|', ch || 'line', '', 'S' + seq, 'EV' + seq, '通常', 1, ''];
}
const LEDGER = [
  lrow(jst(2026, 12, 22, 18), 'C1', 'T1', 'confirmed'),   // 今日の夜（まだ来ていない）＝出さない
  lrow(jst(2026, 12, 23, 10), 'C1', 'T1', 'consumed'),    // 明日の当日取消（前日17時以降）＝一覧に「当日取消」
  lrow(jst(2026, 12, 22, 10), 'C1', 'T1', 'confirmed'),   // 今日の朝＝来店
  lrow(jst(2026, 12, 19, 19), 'C1', 'T1', 'confirmed'),
  lrow(jst(2026, 12, 12, 19), 'C1', 'T2', 'confirmed', 'transfer'),   // 振替でも来店
  lrow(jst(2026, 12, 9, 20), 'C1', 'T1', 'consumed'),      // 当日取消＝数えない
  lrow(jst(2026, 12, 5, 19), 'C1', 'T3', 'confirmed'),
  lrow(jst(2026, 12, 4, 19), 'C1', 'T1', 'changed'),       // 変更前＝出さない
  lrow(jst(2026, 12, 3, 19), 'C1', 'T1', 'cancelled'),     // 無料取消＝出さない
  lrow(jst(2026, 12, 1, 0, 0), 'C1', 'T1', 'confirmed'),   // ★日本時間の12月1日0時（UTC は11月30日）＝12月
  lrow(jst(2026, 11, 30, 23, 59), 'C1', 'T1', 'confirmed'),// ★日本時間の11月30日23:59＝11月
  lrow(jst(2026, 11, 15, 10), 'C1', 'T1', 'confirmed'),
  lrow(jst(2026, 11, 2, 10), 'C1', 'T1', 'consumed'),
  lrow(jst(2026, 10, 31, 23, 30), 'C1', 'T1', 'confirmed'),
  lrow(jst(2026, 10, 1, 0, 0), 'C1', 'T1', 'confirmed'),
  lrow(jst(2026, 9, 30, 23, 59), 'C1', 'T1', 'confirmed'),  // 先々月より前＝回数に入らないが一覧には出る
  lrow(jst(2026, 9, 22, 0, 0), 'C1', 'T1', 'confirmed'),    // 一覧の下限ちょうど＝出る
  lrow(jst(2026, 9, 21, 23, 59), 'C1', 'T1', 'confirmed'),  // 下限の1分前＝出ない
  lrow(jst(2026, 12, 20, 10), 'C2', 'T2', 'confirmed'),     // 別の会員（T2 の担当）
  lrow(jst(2026, 12, 18, 10), 'C3', 'T2', 'confirmed'),     // 担当の決まっていない会員
  //   設計117 改訂2：今月のこれからの予約（Worker は今月の回数に足す・一覧には出さない・GAS は数えない）
  lrow(jst(2026, 12, 31, 23, 59), 'C1', 'T1', 'confirmed'), // ★日本時間の12月31日23:59（今月の最後）＝予約に数える
  lrow(jst(2027, 1, 1, 0, 0), 'C1', 'T1', 'confirmed'),     // ★日本時間の1月1日0時（UTC はまだ12月31日）＝来月＝数えない
  lrow(jst(2026, 12, 28, 10), 'C1', 'T1', 'cancelled'),     // 今月の先の無料取消＝数えない
  lrow(jst(2026, 12, 27, 10), 'C1', 'T1', 'changed'),       // 今月の先の変更前＝数えない
];
const WANT = {
  counts: [{ month: '2026-12', n: 5 }, { month: '2026-11', n: 2 }, { month: '2026-10', n: 2 }],
  //   Worker（改訂2）：今月＝来店5＋予約2（今日の夜18時・12月31日23:59）。先月・先々月は来店だけ（内訳の鍵なし）
  countsW: [{ month: '2026-12', n: 7, visit: 5, upcoming: 2 }, { month: '2026-11', n: 2 }, { month: '2026-10', n: 2 }],
  kinds: 'sameday,visit,visit,visit,sameday,visit,visit,visit,visit,sameday,visit,visit,visit,visit',
  names: '甲野,甲野,甲野,乙川,甲野,丙田,甲野,甲野,甲野,甲野,甲野,甲野,甲野,甲野',
};
const OWNER_OF = { C1: 'T1', C2: 'T2', C3: '' };

// ================= G GAS（本物のまま）=================
class FakeDate extends Date { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
function gas(actor, ledger) {
  const sheet = ledger === null ? null : {
    getLastRow: () => ledger.length + 1, getLastColumn: () => 16,
    getRange: (r, c, nr, nc) => ({ getValues: () => ledger.slice(r - 2, r - 2 + nr).map((row) => row.slice(c - 1, c - 1 + nc)) }),
  };
  const ctx = {
    Date: FakeDate, Math, String, Number, isNaN, JSON, Array, Object, RegExp,
    LINE_BOOKING: { RESV_SHEET: 'line_reservations' },
    getTrainerByLine: () => actor,
    _lbIsOwnerRole: (t) => !!(t && t.role === 'owner'),
    _lbCustOwnerOf: (cid) => (cid in OWNER_OF ? OWNER_OF[cid] : null),
    _lbSheet: () => sheet,
    _lbFmtResvLabel: (v) => resvLabel(new Date(v).getTime(), 'ja'),   // 表示の文字は既存の関数（今回の変更の外）。Worker と同じ文字で比べる
  };
  vm.createContext(ctx);
  const vars = (LB.match(/\nvar LB_VH_COUNT_SAMEDAY = [^\n]*\nvar LB_VH_MAX_ITEMS = [^\n]*/) || [])[0];
  if (!vars) throw new Error('LB_VH_ の定数が見つからない');
  vm.runInContext([vars, ...['_lbVhP2', '_lbVhBounds', '_lbVhMonthKey', '_lbVhKind', '_lbVhSurname', '_lbTrainerMaySeeCustomer',
    '_lbParseResvDate', 'getVisitHistoryForTrainer'].map((n) => pluckFn(LB, n))].join('\n'), ctx);
  return ctx;
}
const T1 = { trainerId: 'T1', role: 'trainer' }, T2 = { trainerId: 'T2', role: 'trainer' }, OWN = { trainerId: 'T0', role: 'owner' };
const shape = (r) => ({ counts: r.counts, kinds: (r.items || []).map((x) => x.kind).join(','), names: (r.items || []).map((x) => x.trainerName).join(',') });
let gasC1;
{
  const r = gas(T1, LEDGER).getVisitHistoryForTrainer('Ut1', 'C1');
  gasC1 = r;
  ok('G1-0 担当のトレーナーが読める', r.success === true, JSON.stringify(r).slice(0, 200));
  ok('G1-1 ★回数は来店だけ（当日取消は数えない）・月の境目は日本時間', JSON.stringify(r.counts) === JSON.stringify(WANT.counts), JSON.stringify(r.counts));
  ok('G1-2 ★一覧は新しい順・当日取消は「当日取消」で出る・無料取消／変更前／まだ来ていない予約／下限より前は出ない', shape(r).kinds === WANT.kinds, shape(r).kinds);
  ok('G1-3 担当は姓だけ（半角・全角の空白・空白なし）', shape(r).names === WANT.names, shape(r).names);
  ok('G1-4 ★顧客の氏名・予約 ID・会員 ID を返さない（鍵は dateLabel・trainerName・kind だけ）',
    r.items.every((x) => Object.keys(x).sort().join(',') === 'dateLabel,kind,trainerName') && !JSON.stringify(r).includes('架空') && !/R\d|C1|S\d|EV\d/.test(JSON.stringify(r.items)));
  ok('G1-5 一覧の最初は明日の当日取消、2番目は今日の朝の来店', r.items[0].dateLabel === '12月23日(水) 10:00' && r.items[1].dateLabel === '12月22日(火) 10:00', r.items.slice(0, 2).map((x) => x.dateLabel).join('|'));
  ok('G1-6 当日取消を数えない既定（1か所）', VH_COUNT_SAMEDAY === false && /\nvar LB_VH_COUNT_SAMEDAY = false;/.test(LB));
  ok('G2-1 ★トレーナーは担当外の会員を見られない（FORBIDDEN・中身なし）', (() => { const x = gas(T1, LEDGER).getVisitHistoryForTrainer('Ut1', 'C2'); return x.code === 'FORBIDDEN' && !x.items && !x.counts; })());
  ok('G2-2 担当の決まっていない会員は見られる', gas(T1, LEDGER).getVisitHistoryForTrainer('Ut1', 'C3').success === true);
  ok('G2-3 オーナーは全員', gas(OWN, LEDGER).getVisitHistoryForTrainer('Uo', 'C2').success === true);
  ok('G2-4 名簿に無い会員（判定できない）は誰にも出さない', gas(OWN, LEDGER).getVisitHistoryForTrainer('Uo', 'C9').code === 'FORBIDDEN');
  ok('G2-5 トレーナーでない人は FORBIDDEN', gas(null, LEDGER).getVisitHistoryForTrainer('Uc', 'C1').code === 'FORBIDDEN');
  ok('G2-6 ★台帳が読めない＝0回と言わない（NO_SHEET）', gas(T1, null).getVisitHistoryForTrainer('Ut1', 'C1').code === 'NO_SHEET');
  const empty = gas(T1, []).getVisitHistoryForTrainer('Ut1', 'C1');
  ok('G2-7 行が無い＝0回が3つ・一覧は空', empty.success && empty.counts.every((x) => x.n === 0) && empty.items.length === 0);
  ok('G3 入口：line_getVisitHistory → getVisitHistoryForTrainer', /case 'line_getVisitHistory':\s+return getVisitHistoryForTrainer\(lineUserId, params\.customerId\);/.test(LB));
}

// ================= W Worker（本物の押し出し → 本物の SQLite）=================
const db = new DatabaseSync(':memory:');
db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
}
const exec = (q, args, how) => {
  const st = db.prepare(q);
  if (how === 'first') { const r = st.get(...args); return r === undefined ? null : Object.assign({}, r); }
  if (how === 'all') return { results: st.all(...args).map((r) => Object.assign({}, r)) };
  const r = st.run(...args);
  return { meta: { changes: Number(r.changes) } };
};
const env = { _kv: {} };
env.KV = { async get() { return null; }, async put() {} };
env.DB = {
  prepare(q) { return { _q: q, _args: [], bind(...a) { this._args = a; return this; }, async run() { return exec(q, this._args, 'run'); }, async first() { return exec(q, this._args, 'first'); }, async all() { return exec(q, this._args, 'all'); } }; },
  async batch(stmts) { return stmts.map((s) => exec(s._q, s._args, 'run')); },
};
//   本物の押し出しで台帳の語彙（confirmed…）を D1 の語彙（booked…）に変える（MODEL §4）
function pushRows(ledger) {
  const ctx = { Date: FakeDate, Math, String, Number, isNaN, JSON, Array, Object, RegExp,
    LINE_BOOKING: { RESV_SHEET: 'r' }, SETTINGS: { SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90 },
    _edgeIdOrNull: (v) => (v ? String(v) : null),
    _lbSheet: () => ({ getLastRow: () => ledger.length + 1, getLastColumn: () => 16,
      getRange: (r, c, nr, nc) => ({ getValues: () => ledger.slice(r - 2, r - 2 + nr).map((row) => row.slice(c - 1, c - 1 + nc)) }) }) };
  vm.createContext(ctx);
  vm.runInContext(pluckFn(LB, '_lbParseResvDate') + '\n' + pluckFn(PE, '_edgeReservations'), ctx);
  return ctx._edgeReservations();
}
const pushed = pushRows(LEDGER);
ok('W0 押し出しが全部の行を D1 の語彙で返す', pushed.length === LEDGER.length && pushed.filter((r) => r.status === 'booked').length === 17 && pushed.filter((r) => r.status === 'consumed').length === 3, JSON.stringify(pushed.map((r) => r.status)));
for (const r of pushed) {
  db.prepare(`INSERT INTO reservations (reservation_id, customer_id, customer_name, trainer_id, start_at, end_at, kind, book_type, attendee_count, status, channel, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(r.reservation_id, r.customer_id, r.customer_name, r.trainer_id, r.start_at, r.end_at, r.kind, r.book_type, r.attendee_count, r.status, r.channel, r.created_at);
}
for (const [cid, tid] of Object.entries(OWNER_OF)) db.prepare('INSERT INTO customers (customer_id, name, default_trainer_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run(cid, '架空 会員', tid || null);
for (const [tid, nm] of Object.entries(TRN)) db.prepare('INSERT INTO trainers (trainer_id, name) VALUES (?, ?)').run(tid, nm);
const fresh = (at) => db.exec(`INSERT OR REPLACE INTO sync_state (key, synced_at, rows, ok) VALUES ('reservations', ${at}, 1, 1), ('customers', ${at}, 1, 1), ('trainers', ${at}, 1, 1)`);
let wC1, wC1of;
const realNow = Date.now;
Date.now = () => NOW;
try {
  fresh(NOW);
  const call = (who, cid) => compat.compatVisitHistory({ env, who, body: { customerId: cid }, ctx: { waitUntil() {} } });
  const w = await call(T1, 'C1');
  ok('W1-0 D1 から答えた', w && !w._fallback && !w._forbidden && Array.isArray(w.items), JSON.stringify(w).slice(0, 200));
  ok('W1-1 ★今月は来店5＋今月のこれからの予約2（内訳つき）・先月・先々月は来店だけ・月の境目は日本時間（12月31日23:59 は入る・1月1日0時は入らない）', JSON.stringify(w.counts) === JSON.stringify(WANT.countsW), JSON.stringify(w.counts));
  wC1 = w;
  ok('W1-2 ★一覧の並びと札', shape(w).kinds === WANT.kinds, shape(w).kinds);
  ok('W1-3 担当は姓だけ', shape(w).names === WANT.names, shape(w).names);
  //   改訂2：GAS は予約を数えない＝Worker の来店（visit）と GAS の n が同じ・一覧は日時の文字まで同じ
  const visitOnly = w.counts.map((c) => ({ month: c.month, n: c.visit !== undefined ? c.visit : c.n }));
  ok('W1-4 ★GAS と Worker が同じ台帳から同じ答え（来店の回数・一覧の日時の文字まで）', JSON.stringify({ counts: visitOnly, items: w.items, more: w.more }) === JSON.stringify({ counts: gasC1.counts, items: gasC1.items, more: gasC1.more }),
    JSON.stringify(w.items.slice(0, 3)) + '\n   ' + JSON.stringify(gasC1.items.slice(0, 3)));
  ok('W1-5 ★顧客の氏名・予約 ID・会員 ID を返さない', Object.keys(w).sort().join(',') === 'counts,items,more' && w.items.every((x) => Object.keys(x).sort().join(',') === 'dateLabel,kind,trainerName') && !JSON.stringify(w).includes('架空'));
  const f = await call(T1, 'C2');
  ok('W2-1 ★トレーナーは担当外の会員を見られない（_forbidden・中身なし）', f._forbidden === true && !f.items && !f.counts);
  ok('W2-2 担当の決まっていない会員は見られる', !(await call(T1, 'C3'))._forbidden);
  ok('W2-3 オーナーは全員', (await call(OWN, 'C2')).counts[0].n === 1);
  ok('W2-4 名簿に無い会員は出さない', (await call(T2, 'C9'))._forbidden === true);
  ok('W2-5 会員の指定が無い＝答えない', (await call(T1, ''))._fallback === true);
  ok('W2-6 ★名簿に無い会員はオーナーにも出さない（GAS と同じ）', (await call(OWN, 'C9'))._forbidden === true);
  //   写しが古い・書き込みの印を含まない（I79）＝答えない（画面は GAS へ）
  fresh(NOW - 21 * 60 * 1000);
  ok('W3-1 ★予約の写しが20分より古い＝答えない', (await call(T1, 'C1'))._fallback === true);
  fresh(NOW);
  db.prepare('INSERT OR REPLACE INTO customer_sync_version (customer_id, dirty_seq, resv_covers_seq) VALUES (?, ?, ?)').run('C1', 5, 4);
  ok('W3-2 ★その会員の書き込みを写しがまだ含まない（I79）＝答えない', (await call(T1, 'C1'))._fallback === true);
  db.prepare('UPDATE customer_sync_version SET resv_covers_seq = 5 WHERE customer_id = ?').run('C1');
  ok('W3-3 含んだら答える', !(await call(T1, 'C1'))._fallback);
  //   5件より多い会員の上限（壊れた写しで膨らまない）
  const many = []; for (let i = 0; i < 205; i++) many.push({ start_at: jst(2026, 12, 21, 10) - i * 600000, status: 'booked', trainer_id: 'T1' });
  const big = buildVisitHistory(many, TRN, NOW, (ms) => resvLabel(ms, 'ja'));
  ok('W4 一覧は200件で切り、more で知らせる', big.items.length === 200 && big.more === true && big.counts[0].n === 205);

  // ================= V 今月のこれからの予約（設計117 改訂2・2026-12-24 オーナー要望）=================
  const L = (ms) => resvLabel(ms, 'ja');
  const B = (st, ms) => ({ start_at: ms, status: st, trainer_id: 'T1' });
  const c0 = (r) => r.counts[0];
  {
    const r = buildVisitHistory([B('booked', jst(2026, 12, 21, 10)), B('booked', jst(2026, 12, 25, 10)), B('booked', jst(2026, 12, 31, 23, 59)), B('booked', jst(2027, 1, 1, 0, 0)), B('booked', jst(2027, 1, 5, 10))], TRN, NOW, L);
    ok('V1 ★今月＝来店1＋予約2（12月31日23:59 まで）・来月の予約は入れない（日本時間の1月1日0時も）', c0(r).n === 3 && c0(r).visit === 1 && c0(r).upcoming === 2, JSON.stringify(c0(r)));
    ok('V2 ★これからの予約は一覧に出さない（一覧は今のまま過去の予約）', r.items.length === 1 && r.items[0].kind === 'visit');
    ok('V3 先月・先々月に内訳の鍵を作らない', r.counts.slice(1).every((c) => Object.keys(c).sort().join(',') === 'month,n'));
  }
  {
    const r = buildVisitHistory([B('consumed', jst(2026, 12, 26, 10)), B('cancelled', jst(2026, 12, 27, 10)), B('changed', jst(2026, 12, 28, 10))], TRN, NOW, L);
    ok('V4 ★今月の先の当日取消・無料取消・変更前は数えない（当日取消は一覧にだけ）', c0(r).n === 0 && c0(r).upcoming === 0 && c0(r).visit === 0 && r.items.length === 1 && r.items[0].kind === 'sameday', JSON.stringify(r));
  }
  {
    const r = buildVisitHistory([B('booked', NOW), B('booked', NOW - 1)], TRN, NOW, L);
    ok('V5 開始がちょうど今＝予約・1ミリ秒前＝来店（二重に数えない）', c0(r).visit === 1 && c0(r).upcoming === 1 && c0(r).n === 2 && r.items.length === 1, JSON.stringify(c0(r)));
  }
  {
    //   ★日本時間の1月1日0時半（UTC はまだ12月31日）：12月31日23時の回は先月の来店・1月1日10時は今月の予約
    const now = jst(2027, 1, 1, 0, 30);
    const r = buildVisitHistory([B('booked', jst(2026, 12, 31, 23)), B('booked', jst(2027, 1, 1, 10)), B('booked', jst(2027, 2, 1, 0, 0))], TRN, now, L);
    ok('V6 ★年をまたぐ・日本時間の元日0時半：今月（1月）は予約1・先月（12月）は来店1・2月の予約は入れない',
      c0(r).month === '2027-01' && c0(r).n === 1 && c0(r).upcoming === 1 && c0(r).visit === 0 && r.counts[1].month === '2026-12' && r.counts[1].n === 1 && !('upcoming' in r.counts[1]), JSON.stringify(r.counts));
  }
  {
    //   月の最後の時間：日本時間の12月31日23時（UTC は14時）に、23:30 は今月の予約・翌0時は来月
    const now = jst(2026, 12, 31, 23, 0);
    const r = buildVisitHistory([B('booked', jst(2026, 12, 31, 23, 30)), B('booked', jst(2027, 1, 1, 0, 0))], TRN, now, L);
    ok('V7 ★月末の夜：今月中の未来だけ（翌0時は入れない）', c0(r).upcoming === 1 && c0(r).n === 1, JSON.stringify(c0(r)));
  }
  {
    const r = buildVisitHistory([], TRN, NOW, L);
    ok('V8 行が無い＝今月は 0（来店0・予約0）', JSON.stringify(c0(r)) === JSON.stringify({ month: '2026-12', n: 0, visit: 0, upcoming: 0 }));
  }

  // ================= C 分母（設計117 改訂1・2026-12-24 オーナー要望「何回中何回」）=================
  //   契約の写しの列（GAS の contract_cols と同じ形）。行は [_, 氏名, 種別, 担当, _, コース, 回数券の枚数, _, 月の回数, _, 開始, 終了, …, 支払い方法(16)]
  const COLS = { name: 1, type: 2, course: 5, ticket: 6, freq: 8, start: 10, end: 11, method: 16 };
  const crow = (type, method, freq, ticket) => { const r = new Array(17).fill(''); r[1] = '架空 会員'; r[2] = type; r[16] = method; r[8] = freq; r[6] = ticket; return r; };
  let cseq = 0;
  const putC = (cid, row, startMs, endMs) => { cseq++; db.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?)').run(cid + '#' + cseq, cid, cseq, JSON.stringify(row), startMs, endMs); };
  const calcFresh = (at) => db.exec(`INSERT OR REPLACE INTO sync_state (key, synced_at, rows, ok) VALUES ('calcContracts', ${at}, 1, 1), ('calcMeta', ${at}, 1, 1), ('calcReservations', ${at}, 1, 1), ('opening', ${at}, 1, 1)`);
  db.prepare(`INSERT OR REPLACE INTO calc_meta (key, payload) VALUES ('contract_cols', ?)`).run(JSON.stringify({ cols: COLS }));
  calcFresh(NOW - 60000);
  //   C1：初月だけ別の行（10/15〜10/31 は月2回）・11/1 から月4回（終わりなし）
  putC('C1', crow('通常', '月額', 2, ''), jst(2026, 10, 15), jst(2026, 10, 31));
  putC('C1', crow('通常', '月額', 4, ''), jst(2026, 11, 1), null);
  //   C2：★日本時間の12月1日0時（UTC は11月30日）に始まる月4回＋回数券（月額の月は月額の回数だけ）
  putC('C2', crow('通常', '月額', 4, ''), jst(2026, 12, 1, 0, 0), null);
  putC('C2', crow('チケット', 'チケット', '', 10), jst(2026, 10, 1), jst(2027, 3, 31));
  //   C3：回数券だけ
  putC('C3', crow('チケット', 'チケット', '', 8), jst(2026, 9, 1), jst(2027, 2, 28));
  //   C4：契約の行が無い（名簿にはいる）
  db.prepare('INSERT INTO customers (customer_id, name, default_trainer_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run('C4', '架空 会員', 'T1');
  const ofs = (r) => r.counts.map((c) => (c.of === undefined ? '-' : c.of)).join(',');
  const c1 = await call(T1, 'C1');
  ok('C1-1 ★月額4回の月は分母4・初月の別の行の月はその行（10月は2）', ofs(c1) === '4,4,2', ofs(c1));
  ok('C1-2 回数（分子）は今のまま・鍵は month／n／of（今月だけ内訳 visit／upcoming も残る）', JSON.stringify(c1.counts.map((c) => c.n)) === JSON.stringify(WANT.countsW.map((c) => c.n))
    && Object.keys(c1.counts[0]).sort().join(',') === 'month,n,of,upcoming,visit' && c1.counts[0].visit === 5 && c1.counts[0].upcoming === 2
    && c1.counts.slice(1).every((c) => Object.keys(c).sort().join(',') === 'month,n,of'), JSON.stringify(c1.counts));
  wC1of = c1;
  ok('C1-3 ★返す値は今と同じ（氏名・ID を返さない）', Object.keys(c1).sort().join(',') === 'counts,items,more' && !JSON.stringify(c1).includes('架空') && !/C1|月額|通常/.test(JSON.stringify(c1)));
  const c2 = await call(OWN, 'C2');
  ok('C2-1 ★月の境目は日本時間（12月1日0時に始まる契約は12月だけ・11月と10月は回数券だけ＝分母なし）', ofs(c2) === '4,-,-', ofs(c2));
  ok('C2-2 ★分母が無い月は of の鍵を作らない（0 と言わない）', !('of' in c2.counts[1]) && !('of' in c2.counts[2]));
  const c3 = await call(T1, 'C3');
  ok('C3-1 ★回数券だけの会員は分母なし', ofs(c3) === '-,-,-' && Array.isArray(c3.items), ofs(c3));
  const c4 = await call(T1, 'C4');
  ok('C3-2 ★契約の行が無い会員は分母なし（回数は返す）', ofs(c4) === '-,-,-' && c4.counts.every((c) => c.n === 0), ofs(c4));
  ok('C3-3 担当外の会員は今どおり出さない（分母の有無に関わらず）', (await call(T1, 'C2'))._forbidden === true);
  //   判定できない＝分母を出さない（回数は今どおり返す）
  calcFresh(NOW - 46 * 60000);
  const st = await call(T1, 'C1');
  ok('C4-1 ★契約の写しが45分以上古い（I53）＝分母なし・回数は返す', ofs(st) === '-,-,-' && st.counts[0].n === 7 && st.counts[0].visit === 5, ofs(st));
  db.exec(`UPDATE sync_state SET synced_at = ${NOW - 60000} WHERE key IN ('calcContracts', 'calcMeta', 'calcReservations')`);
  ok('C4-2 ★材料の回がそろっていない（opening だけ古い回）＝分母なし', ofs(await call(T1, 'C1')) === '-,-,-');
  calcFresh(NOW - 60000);
  db.prepare(`UPDATE calc_meta SET payload = ? WHERE key = 'contract_cols'`).run('{"x":1}');
  ok('C4-3 ★列の地図が壊れている＝分母なし', ofs(await call(T1, 'C1')) === '-,-,-');
  db.prepare(`UPDATE calc_meta SET payload = ? WHERE key = 'contract_cols'`).run(JSON.stringify({ cols: COLS }));
  ok('C4-4 戻すと分母が出る', ofs(await call(T1, 'C1')) === '4,4,2');
  //   純粋関数：割当器と同じ選び方・要確認の形
  const mk = (list) => assembleCalcInput('X', COLS, list.map(([row, s, e], i) => ({ idx: i + 1, row_json: JSON.stringify(row), start_ms: s, end_ms: e })), [], null).rows;
  const M3 = ['2026-12', '2026-11', '2026-10'];
  const CONFIGS = [];
  const P = (list) => { CONFIGS.push(list); const o = vhMonthlyOf(mk(list), M3); return M3.map((k) => (o[k] == null ? '-' : o[k])).join(','); };
  ok('C5-1 開始の月がいちばん新しい行（12月だけ月6回の行）', P([[crow('通常', '月額', 4, ''), jst(2026, 10, 1), null], [crow('通常', '月額', 6, ''), jst(2026, 12, 1), jst(2026, 12, 31)]]) === '6,4,4');
  ok('C5-2 ★同じ開始の月で回数が割れている（割当器はその会員の残数を全部要確認）＝全部の月で分母なし', P([[crow('通常', '月額', 4, ''), jst(2026, 10, 1), null], [crow('通常', '月額', 6, ''), jst(2026, 12, 1), null], [crow('通常', '月額', 8, ''), jst(2026, 12, 10), null]]) === '-,-,-');
  ok('C5-2b 割れている組が来月から（今の月より後）なら今の月までは出す', P([[crow('通常', '月額', 4, ''), jst(2026, 10, 1), null], [crow('通常', '月額', 6, ''), jst(2027, 1, 1), null], [crow('通常', '月額', 8, ''), jst(2027, 1, 10), null]]) === '4,4,4');
  ok('C5-3 ★月0回の月は分母なし（0 と言わない）', P([[crow('通常', '月額', 4, ''), jst(2026, 10, 1), jst(2026, 11, 30)], [crow('通常', '月額', 0, ''), jst(2026, 12, 1), null]]) === '-,4,4');
  ok('C5-4 ★月の回数が数でない行がある＝全部の月で分母なし', P([[crow('通常', '月額', 4, ''), jst(2026, 10, 1), null], [crow('通常', '月額', '週1', ''), jst(2026, 12, 1), null]]) === '-,-,-');
  ok('C5-5 ★期限の無い回数券（残数が要確認）＝分母なし', P([[crow('通常', '月額', 4, ''), jst(2026, 10, 1), null], [crow('チケット', 'チケット', '', 4), jst(2026, 10, 1), null]]) === '-,-,-');
  ok('C5-6 ペアの契約も支払いが月額なら月額の回数', P([[crow('ペア', '月額', 4, ''), jst(2026, 10, 1), null]]) === '4,4,4');
  ok('C5-7 ペアの回数券だけ＝分母なし', P([[crow('ペア', 'チケット', '', 8), jst(2026, 10, 1), jst(2027, 3, 31)]]) === '-,-,-');
  ok('C5-8 契約が切れた月は分母なし（10月で終わり）', P([[crow('通常', '月額', 4, ''), jst(2026, 9, 1), jst(2026, 10, 31)]]) === '-,-,4');
  //   ★残数の計算そのもの（_lbComputeRemaining・その月の15日を対象に）と突き合わせる：答えられる（ok）なら頻度（月{q}回）、要確認・0回・月額の行なしは分母なし
  P([[crow('通常', '月額', 4, ''), jst(2026, 10, 15), jst(2026, 10, 31)], [crow('通常', '月額', 2, ''), jst(2026, 11, 1), null], [crow('チケット', 'チケット', '', 4), jst(2026, 10, 1), jst(2027, 1, 31)]]);
  let agree = 0, total = 0; const diff = [];
  for (const list of CONFIGS) {
    const rows = mk(list), o = vhMonthlyOf(rows, M3);
    for (const k of M3) {
      const [y, m] = k.split('-').map(Number);
      const a = _lbComputeRemaining('X', rows, [], '2026-12', jst(y, m, 15, 12), 1 / 3, null);
      const want = a.ok && a.hasMonthly && Number.isInteger(a.freq) && a.freq >= 1 ? a.freq : null;
      total++; if ((o[k] == null ? null : o[k]) === want) agree++; else diff.push(k + ':' + o[k] + '≠' + want);
    }
  }
  ok('C6 ★分母は残数の計算の「月{q}回」と全部の組で一致（' + total + '組）', agree === total && total >= 30, diff.join(' '));
} finally { Date.now = realNow; }

// ================= P 入口の許可表 =================
ok('P1 ★会員・未登録の端末から届かない', !isAllowed('c_visitHistory', 'customer') && !isAllowed('c_visitHistory', 'guest'));
ok('P2 トレーナーとオーナーは届く', isAllowed('c_visitHistory', 'trainer') && isAllowed('c_visitHistory', 'owner'));
ok('P3 画面の窓口表：getVisitHistory → c_visitHistory・書き込みの直後は GAS・受け皿を捨てない',
  /getVisitHistory:\s+'c_visitHistory'/.test(HTML) && /EDGE_HOME_ACTIONS = \{[\s\S]*?getVisitHistory:1 \};/.test(HTML) && /BATCH_READ_ONLY = \{[\s\S]*?getVisitHistory:1[^}]*\};/.test(HTML));

// ================= S 画面（入口から）=================
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const STYLE = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>'));
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.indexOf('<script'));
const S0 = HTML.indexOf('<script>\n') + 9;
let SRC = HTML.slice(S0, HTML.indexOf('</script>', S0));
const API_HEAD = '  function api(params){\n';
const BOOT_HEAD = '  function fetchBoot(){\n';
ok('S0 本番のスクリプトから api と fetchBoot の入口が1つずつ見つかる', SRC.split(API_HEAD).length === 2 && SRC.split(BOOT_HEAD).length === 2);
SRC = SRC.replace(API_HEAD, '  function api(params){ return window.__api(params); }\n  function __realApi(params){\n')
         .replace(BOOT_HEAD, '  function fetchBoot(){ return window.__boot(); }\n  function __realBoot(){\n');
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 20; i++) await tick(); }
function boot(vh) {
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.confirm = () => true; w.alert = () => {};
  const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
  try { w.localStorage.setItem('tkw_lang', 'ja'); } catch (e) {}
  const sent = [];
  const H = { line_getTrainerReservations: { success: true, reservations: [], customers: [{ customerId: 'C1', name: '架空 会員', kana: '' }] },
    line_getTrainers: { success: true, trainers: [] }, line_getVisitHistory: vh };
  w.__api = (p) => { sent.push(p); return Promise.resolve(structuredClone(H[p.action] || { success: true })); };   // 無限（Infinity）も渡す（関門② 中）
  w.__boot = () => Promise.resolve({ success: true, role: 'trainer', trainerId: 'T1', trainerName: '甲野 一郎', isOwner: false });
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'tok', getAppLanguage: () => 'ja', getLanguage: () => 'ja', closeWindow() {}, isInClient: () => true };
  w.eval(SRC);
  return { w, sent };
}
async function openDetail(vh) {
  const b = boot(vh); await settle();
  const row = [...b.w.document.querySelectorAll('#tadminList .slist .srow')].find((x) => x.querySelector('.nm'));
  if (row) row.click();
  await settle();
  return b;
}
const heads = (w) => [...w.document.querySelectorAll('#tadminList .sect-h')].map((h) => h.textContent);
{
  const b = await openDetail(gasC1);
  const d = b.w.document;
  const hs = heads(b.w);
  ok('S1-0 お客様の詳細が開き、line_getVisitHistory を会員 ID で1回呼ぶ', b.sent.filter((p) => p.action === 'line_getVisitHistory' && p.customerId === 'C1').length === 1, hs.join('|') + ' / ' + b.sent.map((p) => p.action).join(','));
  ok('S1-1 ★見出しは「予約の履歴」（「来店の履歴」ではない）・いちばん下（固定枠の自動予約の後）', hs[hs.length - 1] === '予約の履歴' && !hs.includes('来店の履歴') && hs.indexOf('固定枠の自動予約') >= 0 && hs.indexOf('固定枠の自動予約') < hs.indexOf('予約の履歴'), hs.join('|'));
  const cols = [...d.querySelectorAll('#tadminList .svisit3 > div')];
  ok('S1-2 ★回数の3列：今月（12月）5回・先月（11月）2回・先々月（10月）2回', cols.map((c) => c.textContent).join('|') === '今月（12月）5回|先月（11月）2回|先々月（10月）2回', cols.map((c) => c.textContent).join('|'));
  const rows = [...d.querySelectorAll('#tadminList .svisit-row')];
  const vis = () => rows.filter((r) => r.style.display !== 'none');
  ok('S1-3 ★最初は5件', vis().length === 5 && rows.length === 14, vis().length + '/' + rows.length);
  ok('S1-4 札：来店と当日取消（当日取消は注意の色）', vis()[0].querySelector('.schip').textContent === '当日取消' && vis()[0].querySelector('.schip').className === 'schip warn'
    && vis()[1].querySelector('.schip').textContent === '来店' && vis()[1].querySelector('.schip').className === 'schip');
  ok('S1-5 日時は紺の太字・担当の姓は日時の横', vis()[1].querySelector('b').textContent === '12月22日(火) 10:00甲野' && vis()[1].querySelector('.svisit-who').textContent === '甲野');
  const more = d.querySelector('#tadminList [data-vh-more]');
  ok('S1-6 ［もっと見る］がある', !!more && more.textContent === 'もっと見る');
  more.click();
  ok('S1-7 ★［もっと見る］で3か月前まで全部・ボタンは消える', vis().length === 14 && !d.querySelector('#tadminList [data-vh-more]'));
  const txt = [...d.querySelectorAll('#tadminList .sect-h')].pop().parentNode.textContent;
  ok('S1-9 ★GAS の答え（内訳の鍵なし）は内訳を出さない＝来店だけの「5回」', !d.querySelector('#tadminList [data-vh-sub]') && cols[0].textContent === '今月（12月）5回');
  ok('S1-8 説明文の段落を足さない', ![...d.querySelectorAll('#tadminList .sect-h')].pop().parentNode.querySelector('p') && !/月ごと|数えます|含みません/.test(txt));
}
{
  const few = { success: true, counts: [{ month: '2026-12', n: 1 }, { month: '2026-11', n: 0 }, { month: '2026-10', n: 0 }], items: [{ dateLabel: '12月1日(火) 10:00', trainerName: '甲野', kind: 'visit' }], more: false };
  const b = await openDetail(few);
  ok('S2-1 5件以下なら［もっと見る］を出さない', !b.w.document.querySelector('#tadminList [data-vh-more]') && b.w.document.querySelectorAll('#tadminList .svisit-row').length === 1);
  const zero = await openDetail({ success: true, counts: few.counts.map((x) => ({ month: x.month, n: 0 })), items: [], more: false });
  ok('S2-2 来店が無い＝回数の0は出し、一覧のカードは出さない', heads(zero.w).includes('予約の履歴') && zero.w.document.querySelectorAll('#tadminList .svisit-row').length === 0);
  for (const [nm, res] of [['古い GAS（知らない操作）', { success: false, code: 'UNKNOWN_ACTION' }], ['担当外', { success: false, code: 'FORBIDDEN' }], ['形が違う', { success: true, counts: [], items: [] }], ['回数の中身が無い', { success: true, counts: [{}, {}, {}], items: [] }], ['回数が文字', { success: true, counts: [{ month: '2026-12', n: '3' }, { month: '2026-11', n: 0 }, { month: '2026-10', n: 0 }], items: [] }], ['札が知らない語', { success: true, counts: [{ month: '2026-12', n: 1 }, { month: '2026-11', n: 0 }, { month: '2026-10', n: 0 }], items: [{ dateLabel: 'x', trainerName: '', kind: 'cancel' }] }]]) {
    const x = await openDetail(res);
    ok('S3 ★' + nm + '＝何も出さない（0回と見せない）', !heads(x.w).includes('予約の履歴') && !x.w.document.querySelector('#tadminList .svisit3'));
  }
  const withOf = { success: true, counts: [{ month: '2026-12', n: 2, of: 4 }, { month: '2026-11', n: 3 }, { month: '2026-10', n: 0, of: 2 }], items: [], more: false };
  const o = await openDetail(withOf);
  const ocols = [...o.w.document.querySelectorAll('#tadminList .svisit3 > div')].map((c) => c.textContent).join('|');
  ok('S5-1 ★分母がある月は「2／4回」・無い月は今の「3回」', ocols === '今月（12月）2／4回|先月（11月）3回|先々月（10月）0／2回', ocols);
  ok('S5-2 数字（分子）は太字・「／4回」は小さい字', o.w.document.querySelector('#tadminList .svisit3 > div b').textContent === '2' && o.w.document.querySelector('#tadminList .svisit3 > div span').textContent === '／4回');
  ok('S5-3 GAS の答え（of なし）は今の「n回」のまま', (await openDetail(gasC1)).w.document.querySelector('#tadminList .svisit3 > div').textContent === '今月（12月）5回');
  for (const [nm, bad] of [['分母が0', 0], ['分母が文字', '4'], ['分母が null', null], ['分母が小数', 2.5]]) {
    const x = await openDetail({ success: true, counts: [{ month: '2026-12', n: 2, of: bad }, { month: '2026-11', n: 0 }, { month: '2026-10', n: 0 }], items: [], more: false });
    ok('S6 ★' + nm + '＝何も出さない', !heads(x.w).includes('予約の履歴'));
  }
  //   設計117 改訂2：今月の内訳（Worker が答えたとき）
  const r2 = { success: true, counts: [{ month: '2026-12', n: 3, visit: 2, upcoming: 1, of: 4 }, { month: '2026-11', n: 4, of: 4 }, { month: '2026-10', n: 2 }], items: [], more: false };
  const o2 = await openDetail(r2);
  const c2s = [...o2.w.document.querySelectorAll('#tadminList .svisit3 > div')];
  ok('S7-1 ★今月は「3／4回」・その下に小さく「来店2・予約1」・先月・先々月は内訳なし', c2s.map((c) => c.textContent).join('|') === '今月（12月）3／4回来店2・予約1|先月（11月）4／4回|先々月（10月）2回', c2s.map((c) => c.textContent).join('|'));
  const sub = c2s[0].querySelector('[data-vh-sub]');
  ok('S7-2 内訳は数字の下の小さい字（small・svisit-sub）・数字（太字）は合計の3', !!sub && sub.tagName === 'SMALL' && sub.className === 'svisit-sub' && c2s[0].querySelector('b').textContent === '3' && c2s[0].lastChild === sub
    && o2.w.document.querySelectorAll('#tadminList [data-vh-sub]').length === 1);
  const fs = o2.w.getComputedStyle(sub).fontSize, fl = o2.w.getComputedStyle(c2s[0].querySelector('small')).fontSize;
  ok('S7-3 内訳の字は月の名前より小さい（11px）', fs === '11px' && fl === '12px', fs + '/' + fl);
  //   Worker の本物の答え（本物の SQLite から・入口の包み success:true と同じ形）を画面へ
  const wo = await openDetail(Object.assign({ success: true }, JSON.parse(JSON.stringify(wC1of))));
  const wcol = wo.w.document.querySelector('#tadminList .svisit3 > div');
  ok('S7-4 ★Worker の本物の答え（入口から）＝「今月（12月）7／4回」＋「来店5・予約2」・一覧は過去の予約だけ（14件）', wcol.textContent === '今月（12月）7／4回来店5・予約2' && wo.w.document.querySelectorAll('#tadminList .svisit-row').length === 14, wcol.textContent);
  for (const [nm, c0x] of [['内訳の合計が回数と違う', { month: '2026-12', n: 3, visit: 2, upcoming: 2 }], ['来店だけ', { month: '2026-12', n: 3, visit: 3 }], ['予約だけ', { month: '2026-12', n: 3, upcoming: 3 }],
    ['予約が文字', { month: '2026-12', n: 3, visit: 2, upcoming: '1' }], ['来店が負', { month: '2026-12', n: 1, visit: -1, upcoming: 2 }], ['予約が小数', { month: '2026-12', n: 3, visit: 1.5, upcoming: 1.5 }],
    ['来店が無限（関門② 中）', { month: '2026-12', n: Infinity, visit: Infinity, upcoming: 0 }], ['予約が無限', { month: '2026-12', n: Infinity, visit: 0, upcoming: Infinity }], ['分母が無限', { month: '2026-12', n: 1, of: Infinity }]]) {
    const x = await openDetail({ success: true, counts: [c0x, { month: '2026-11', n: 0 }, { month: '2026-10', n: 0 }], items: [], more: false });
    ok('S8 ★' + nm + '＝何も出さない', !heads(x.w).includes('予約の履歴'));
  }
  const prevSub = await openDetail({ success: true, counts: [{ month: '2026-12', n: 0 }, { month: '2026-11', n: 3, visit: 2, upcoming: 1 }, { month: '2026-10', n: 0 }], items: [], more: false });
  ok('S8 ★先月に内訳がある（Worker は今月だけ付ける）＝何も出さない', !heads(prevSub.w).includes('予約の履歴'));
  const evil = await openDetail({ success: true, counts: few.counts, items: [{ dateLabel: '<img src=x onerror=alert(1)>', trainerName: '<b>x</b>', kind: 'visit' }] });
  ok('S4 ★文字は HTML にしない', !evil.w.document.querySelector('#tadminList .svisit-row img') && evil.w.document.querySelector('#tadminList .svisit-row').textContent.includes('<img'));
}

console.log(`${fail ? '❌' : '✅'} visit-history: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
