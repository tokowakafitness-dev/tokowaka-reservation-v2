// 数値の作り置き（2026-12-18 オーナー「開いてから数字が出るまでが遅い」）を入口（index.js）から通す検査
//   実行: node worker/test/numbers-cache.test.js
//   1. 2回目は重い計算をしない（D1 の文の数・読んだ行の数が減る）・最終の時刻は作った時刻（builtAt）
//   2. 作り置きは担当ごと（I-NUM1：他の担当の会員・金額が混ざらない）
//   3. 隠す条件（I-NUM12・前月の答え合わせ）は返す直前に毎回通す（作り置きのまま出たり隠れたりする）
//   4. 店舗の作り置きは役割に関係なく同じ材料、担当なし（?）・売上の門は返す直前（トレーナーに '?' が出ない）
//   5. 入力の写しの世代が変われば作り直す・期限（NUMBERS_CACHE_MS）を過ぎたら作り直す・0 なら作り置かない
//   ★会員・トレーナーの名前・ID は架空の値だけ（会員A/B）
import { setup } from './karte-sqlite-env.mjs';
import { monthKeyJst, addMonths, monthStartMs } from '../src/lib/pay-due.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const NOW = Date.now();
const CUR = monthKeyJst(NOW);
const M0 = monthStartMs(CUR), M1 = monthStartMs(addMonths(CUR, 1));
const S = setup();
const { env, d, call } = S;
env.NUMBERS = 'on'; env.NUMBERS_TRAINER = 'on'; env.NUMBERS_TARGET = 'on';

// ---- 数える：D1 の文の数・読んだ行の数 ----
const meter = { stmts: 0, rows: 0 };
const prep0 = env.DB.prepare.bind(env.DB);
env.DB.prepare = (q) => {
  meter.stmts++;
  const st = prep0(q);
  const all0 = st.all.bind(st);
  st.all = async () => { const r = await all0(); meter.rows += ((r && r.results) || []).length; return r; };
  const b0 = st.bind.bind(st);
  st.bind = (...a) => { b0(...a); return st; };
  return st;
};
async function measured(as, action) {
  const s0 = meter.stmts, r0 = meter.rows, t0 = performance.now();
  const r = await call(as, action);
  return { r, stmts: meter.stmts - s0, rows: meter.rows - r0, ms: performance.now() - t0 };
}

// ---- 材料（架空・会員を 120人・予約を 600件にして重さを出す）----
const H = ['タイムスタンプ', '氏名', '種別', 'コース', '報酬割合(%)', '入会金', 'チケット単価', '備考', '契約終了日', '単価', '開始日'];
d.prepare(`INSERT INTO calc_meta (key, payload, synced_at) VALUES ('contract_cols', ?, 1)`).run(JSON.stringify({ cols: {}, headers: H }));
for (const k of ['calcContracts', 'calcMeta', 'calcReservations', 'opening']) d.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1) ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at').run(k, NOW - 60000);
const row = (reward, unit) => { const r = new Array(H.length).fill(''); r[1] = '会員'; r[2] = '通常'; r[4] = reward; r[9] = unit; r[10] = '2020/01/01'; return r; };
const CR = d.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms, synced_at) VALUES (?, ?, ?, ?, NULL, NULL, 1)');
const CU = d.prepare(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES (?, ?, NULL, ?, '', 1, 1)`);
const Q = d.prepare(`INSERT INTO monthly_quota (customer_id, month_key, quota, used, updated_at, coverage, lent, as_of_month) VALUES (?, ?, 8, 0, 1, 'limited', 0, ?)`);
const V = d.prepare(`INSERT INTO customer_sync_version (customer_id, source_version, built_version, dirty_seq, built_covers_seq) VALUES (?, 1, 1, 0, 0)`);
const BK = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
  occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, origin, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, 'normal', '通常', 1, 'booked', 1, 1, 1, 'unknown', 1, 'line', '', '', '', NULL, 'ledger', 1, 1)`);
const A = d.prepare(`INSERT INTO reservation_allocations (reservation_id, customer_id, source, month_key, pack_id, units, resv_month, decided_at) VALUES (?, ?, 'monthly', ?, NULL, 1, ?, 1)`);
CR.run('C1#1', 'C1', 1, JSON.stringify(row('40', 5000)));   // t1 の会員：1回 2,000
CR.run('C2#2', 'C2', 2, JSON.stringify(row('50', 6000)));   // t2 の会員：1回 3,000
Q.run('C1', CUR, CUR); Q.run('C2', CUR, CUR); V.run('C1'); V.run('C2');
for (let i = 0; i < 120; i++) {
  const cid = 'X' + i, tid = i % 2 ? 't1' : 't2';
  CU.run(cid, '会員X' + i, tid); CR.run(cid + '#', cid, 10 + i, JSON.stringify(row('40', 5000))); Q.run(cid, CUR, CUR); V.run(cid);
  for (let j = 0; j < 5; j++) { const sid = cid + 's' + j, at = M0 + 3600000 * (i + 1) + j * 60000; BK.run('R' + sid, sid, sid, cid, tid, at, at + 3600000); if (j < 3) A.run(sid, cid, CUR, CUR); }
}
let n = 0;
for (const [cid, tid] of [['C1', 't1'], ['C2', 't2']]) for (let j = 0; j < 2; j++) { const sid = cid + 'z' + (n++), at = Math.min(NOW - 60000, M1 - 7200000); BK.run('R' + sid, sid, sid, cid, tid, at, at + 3600000); A.run(sid, cid, CUR, CUR); }
d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('d1');
const RECON = d.prepare(`INSERT OR REPLACE INTO numbers_reconcile (month_key, kind, trainer_key, batch_id, state, match_n, worker_only_n, billing_only_n, amount_diff_n, no_key_n, worker_yen, billing_yen, diff_yen, blocked_json, last_checked_at, check_run)
  VALUES (?, ?, ?, 1, ?, 1, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 'x')`);
const PREV = addMonths(CUR, -1);
RECON.run(PREV, 'reward', 't1', 'ok');

// ================================================================ 0. 作り置かない（直す前と同じ動き）で測る
env.NUMBERS_CACHE_MS = '0';
const off1 = await measured('U_t1', 'n_mine'), off2 = await measured('U_t1', 'n_mine');
ok('0-1 作り置かない（0）：毎回同じだけ読む', off1.r.status === 200 && off2.stmts === off1.stmts && off2.rows === off1.rows, `${off1.stmts}/${off2.stmts}`);

// ================================================================ 1. 2回目は重い計算をしない
env.NUMBERS_CACHE_MS = '300000';
const a1 = await measured('U_t1', 'n_mine'), a2 = await measured('U_t1', 'n_mine');
ok('1-1 1回目は作る（読む行は作り置かないときと同じだけ）', a1.r.status === 200 && a1.rows >= off1.rows, `${a1.rows} vs ${off1.rows}`);
ok('1-2 2回目は D1 の文の数・読んだ行が大きく減る', a2.stmts <= 8 && a2.rows <= 2 && a2.stmts < a1.stmts && a2.rows < a1.rows / 20, `文 ${a1.stmts}→${a2.stmts}・行 ${a1.rows}→${a2.rows}`);
const strip = (r) => { const o = JSON.parse(JSON.stringify(r)); delete o.now; return o; };
ok('1-3 2回目の中身は1回目と同じ（最終の時刻＝作った時刻 builtAt も同じ）', JSON.stringify(strip(a1.r)) === JSON.stringify(strip(a2.r)) && a1.r.builtAt === a2.r.builtAt && a1.r.estimate.updatedAt === a1.r.builtAt, JSON.stringify(a2.r.estimate));
ok('1-4 作り置かないときと同じ中身（時刻を除く）', JSON.stringify(strip({ ...off1.r, builtAt: 0, estimate: { ...off1.r.estimate, updatedAt: 0 } })) === JSON.stringify(strip({ ...a1.r, builtAt: 0, estimate: { ...a1.r.estimate, updatedAt: 0 } })));
const b1 = await measured('U_t2', 'n_mine');
console.log(`計測（n_mine・会員122人・予約604件・本物の SQLite）：作り置かない ${off1.stmts}文・${off1.rows}行・${off1.ms.toFixed(1)}ms ／ 作り置きの2回目 ${a2.stmts}文・${a2.rows}行・${a2.ms.toFixed(1)}ms`);

for (const act of ['n_store', 'n_all']) {
  env.NUMBERS_CACHE_MS = '0';
  const c0 = await measured('U_OWN', act);
  env.NUMBERS_CACHE_MS = '300000';
  await measured('U_OWN', act);
  const c2 = await measured('U_OWN', act);
  ok('1-5 ' + act + '：2回目は読む行が大きく減る', c0.r.status === 200 && c2.rows < c0.rows / 5, `${c0.rows}→${c2.rows}`);
  console.log(`計測（${act}・オーナー）：作り置かない ${c0.stmts}文・${c0.rows}行・${c0.ms.toFixed(1)}ms ／ 作り置きの2回目 ${c2.stmts}文・${c2.rows}行・${c2.ms.toFixed(1)}ms`);
}

// ================================================================ 2. 担当ごと（I-NUM1）
ok('2-1 担当2 は担当1 の作り置きを使わない（自分の会員だけ・自分の単価）', b1.rows > a2.rows && b1.r.target.rows.every((x) => !/^C1$/.test(x.customerId)) && b1.r.target.rows.some((x) => x.customerId === 'C2'));
ok('2-2 担当1 の応答に担当2 の会員が無い', a2.r.target.rows.every((x) => x.customerId !== 'C2') && a2.r.target.rows.some((x) => x.customerId === 'C1'));
ok('2-3 担当2 は前月の答え合わせが無い＝金額を隠す（担当1 の作り置きの門を引き継がない）', !('yen' in b1.r.target) && b1.r.estimate.state === 'hidden', JSON.stringify(b1.r.target).slice(0, 120));

// ================================================================ 3. 隠す条件は返す直前
{
  ok('3-0 前月の答え合わせ ok の担当1 には金額が出る', 'yen' in a2.r.target && a2.r.estimate.state === 'ok');
  RECON.run(PREV, 'reward', 't1', 'blocked');
  const h = await measured('U_t1', 'n_mine');
  ok('3-1 作り置きのまま（重い計算なし）でも、答え合わせが blocked になったら金額を隠す', h.rows <= 2 && h.r.builtAt === a1.r.builtAt && !('yen' in h.r.target) && h.r.estimate.state === 'hidden' && h.r.target.rows.every((x) => !('unit' in x)), `${h.rows} ${JSON.stringify(h.r.estimate)}`);
  RECON.run(PREV, 'reward', 't2', 'ok');
  const t2 = await measured('U_t2', 'n_mine');
  ok('3-2 担当2 も答え合わせが ok になればその場で出る（作り置きのまま）', t2.rows <= 2 && 'yen' in t2.r.target && t2.r.target.yen.target > 0 && t2.r.target.rows.find((x) => x.customerId === 'C2').unit === 3000);
  RECON.run(PREV, 'reward', 't1', 'ok');
}

// ================================================================ 4. 店舗：材料は同じ・絞りは返す直前
{
  const o = await call('U_OWN', 'n_store');
  const t = await measured('U_t1', 'n_store');
  ok('4-1 オーナーが先に作った店舗の作り置きをトレーナーが使っても、担当なし（?）は出ない・売上は門の後', t.rows <= 3 && !t.r.target.trainers.some((x) => x.trainerId === '?') && t.r.sales.state === 'hidden' && o.sales.state === 'ok', `${t.rows} ${JSON.stringify(t.r.sales)}`);
  ok('4-2 店舗の応答に個人の金額の鍵が無い', !/"yen"|"unit"|"rows"/.test(JSON.stringify(t.r.target)));
}

// ================================================================ 5. 作り直す
{
  d.prepare(`UPDATE sync_state SET synced_at = ? WHERE key = 'calcContracts'`).run(NOW - 1000);
  const g = await measured('U_t1', 'n_mine');
  ok('5-1 入力の写しの世代が変われば作り直す（重い計算をする・builtAt が新しい）', g.rows > 100 && g.r.builtAt > a1.r.builtAt, `${g.rows}`);
  env.NUMBERS_CACHE_MS = '1';
  await new Promise((r) => setTimeout(r, 5));
  const e = await measured('U_t1', 'n_mine');
  ok('5-2 期限を過ぎたら作り直す', e.rows > 100);
  env.NUMBERS_CACHE_MS = '300000';
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('ledger');
  const tr = await measured('U_t1', 'n_mine');
  ok('5-3 正本の印が変われば作り直し、隠す条件もその場で効く（見込みの金額を出さない・あるべきの金額の鍵が無い）', tr.rows > 100 && tr.r.estimate.state !== 'ok' && !('yen' in tr.r.target), JSON.stringify(tr.r.estimate));
  // ★関門②（2026-12-22）：既存の行の書き換えでも作り直す（予約の取消・void は bookings.updated_at・枠と会員の版）
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('d1');
  await measured('U_t1', 'n_mine');
  d.prepare('UPDATE bookings SET updated_at = updated_at + 1 WHERE rowid = (SELECT MIN(rowid) FROM bookings)').run();
  const bu = await measured('U_t1', 'n_mine');
  ok('5-4 予約の行の書き換え（取消・void）で作り直す', bu.rows > 100, `${bu.rows}`);
  d.prepare('UPDATE monthly_quota SET used = used + 1 WHERE rowid = (SELECT MIN(rowid) FROM monthly_quota)').run();
  const mq = await measured('U_t1', 'n_mine');
  ok('5-5 枠の書き換えで作り直す', mq.rows > 100, `${mq.rows}`);
  d.prepare("INSERT OR REPLACE INTO customer_sync_version (customer_id, source_version, built_version, updated_at) VALUES ('CX-gen', 1, 1, ?)").run(NOW);
  const cv = await measured('U_t1', 'n_mine');
  ok('5-6 会員の版の書き換えで作り直す', cv.rows > 100, `${cv.rows}`);
  const again = await measured('U_t1', 'n_mine');
  ok('5-7 何も変わらなければ作り置きを使う', again.rows < 100, `${again.rows}`);
}
console.log(`numbers-cache: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
