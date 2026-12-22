// 設計84 段1・設計85 §4：トレーナーの数値を入口（index.js）から通す検査（本物の SQLite に schema.sql と全 migration）
//   実行: node worker/test/numbers.test.js
//   停止スイッチ・許可表・役割の鮮度（I-NUM1 周り）／自分の行だけ（I-NUM1）／鮮度（I-NUM2）／確定は billing の締め（I-NUM3）／
//   担当の当たらない行（I-NUM4）／答え合わせ（I-NUM6・I-NUM12・I-NUM13・売上のまとめ）／退避（I-NUM7）／書き込みの上限（I-NUM14）／
//   統計の失敗（I-NUM16）／受け口の欄の許可（氏名を受けない）／担当会員の増減
//   ★会員・トレーナーの名前・ID は架空の値だけ
import worker from '../src/index.js';
import { setup } from './karte-sqlite-env.mjs';
import { monthKeyJst, addMonths, monthStartMs } from '../src/lib/pay-due.js';
import { statBump, runNumbersCron } from '../src/routes/numbers.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const F = JSON.parse(readFileSync(join(HERE, 'fixtures/numbers-cases.json'), 'utf8'));
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const SECRET = 'test-secret-0000';
const NOW = Date.now();
const CUR = monthKeyJst(NOW), PREV = addMonths(CUR, -1);
const S = setup();
const { env, d, call, q1, qa } = S;
env.SHARED_SECRET = SECRET;
env.NUMBERS_CACHE_MS = '0';   // 各段で D1 を直接書き換えて確かめるため作り置かない（作り置きの検査は numbers-cache.test.js）

// ---- 契約の写し（numbers-cases の見出し・C1＝t1・C2＝t2）----
d.prepare(`INSERT INTO calc_meta (key, payload, synced_at) VALUES ('contract_cols', ?, 1)`).run(JSON.stringify({ cols: {}, headers: F.headers }));
const row = (type, reward, unit, start) => { const r = new Array(F.headers.length).fill(''); r[1] = 'テスト 太郎'; r[2] = type; r[4] = reward; r[9] = unit; r[10] = start; return r; };
const CR = d.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms, synced_at) VALUES (?, ?, ?, ?, NULL, NULL, 1)');
CR.run('C1#2', 'C1', 2, JSON.stringify(row('通常', '40', 5000, '2020/01/01')));
CR.run('C2#3', 'C2', 3, JSON.stringify(row('通常', '50', 6000, '2020/01/01')));
function calcFresh(at) { for (const k of ['calcContracts', 'calcMeta', 'calcReservations', 'opening']) d.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1) ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at').run(k, at); }
calcFresh(NOW - 60000);

// ---- 予約（今月：t1 済み2・予約済み1／t2 済み1・前月：t1 2件）----
const BK = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
  occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, origin, created_at, updated_at)
  VALUES (?, NULL, ?, ?, ?, ?, ?, 'normal', ?, 1, ?, 1, 1, 1, 'unknown', 1, 'line', '', '', '', ?, 'ledger', 1, 1)`);
const bk = (rid, cid, tid, at, status = 'booked', bt = '通常') => BK.run(rid, rid, cid, tid, at, at + 3600000, bt, status, 'EV' + rid);
const M0 = monthStartMs(CUR), M1 = monthStartMs(addMonths(CUR, 1)), P0 = monthStartMs(PREV);
bk('R1', 'C1', 't1', M0 + 60000); bk('R2', 'C1', 't1', M0 + 120000, 'consumed'); bk('R3', 'C1', 't1', M1 - 3600000 * 2);
bk('R4', 'C2', 't2', M0 + 180000); bk('R5', 'C1', 't1', M0 + 240000, 'cancelled');
bk('P1', 'C1', 't1', P0 + 86400000); bk('P2', 'C1', 't1', P0 + 86400000 * 2);
const setTruth = (t) => d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run(t);

async function gas(path, body) {
  const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': SECRET }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  let j = {}; try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}
async function status() {
  const res = await worker.fetch(new Request('https://w.example/quota/status?numbers=1', { headers: { 'X-Ingest-Secret': SECRET } }), env, { waitUntil() {} });
  return res.json();
}
const fp = (c) => c.repeat(64);
const countsRows = [
  { mk: CUR, t: 't1', ty: '通常', d: 5, u: 2, sd: 5 }, { mk: CUR, t: 't1', ty: '体験', d: 1, u: 0, sd: 1 },
  { mk: CUR, t: 't2', ty: '通常', d: 3, u: 1, sd: 3 }, { mk: CUR, t: '?', ty: '通常', d: 2, u: 0, sd: 2 },
  { mk: PREV, t: 't1', ty: '通常', d: 9, u: 0, sd: 4 },
];

// ================================================================ 停止スイッチ・許可表
ok('NUMBERS 未設定：オーナーも 503', (await call('U_OWN', 'n_mine')).status === 503);
env.NUMBERS = 'on';
{
  const t = await call('U_t1', 'n_mine');
  ok('NUMBERS_TRAINER 未設定：トレーナーは 503（NUMBERS_TRAINER_OFF）', t.status === 503 && t.code === 'NUMBERS_TRAINER_OFF', JSON.stringify(t));
  ok('NUMBERS_TRAINER 未設定でもオーナーは通る', (await call('U_OWN', 'n_mine')).status === 200);
}
env.NUMBERS_TRAINER = 'on';
for (const a of ['n_mine', 'n_store', 'n_all']) {
  ok('会員は ' + a + ' に届かない（403）', (await call('U_c1', a)).status === 403);
  ok('未登録は ' + a + ' に届かない（403）', (await call('U_guest0000', a)).status === 403);
}
ok('トレーナーは n_all に届かない（403）', (await call('U_t1', 'n_all')).status === 403);
{
  d.prepare(`UPDATE sync_state SET synced_at = ? WHERE key IN ('customers','trainers')`).run(NOW - 3 * 86400000);
  const r = await call('U_t1', 'n_mine');
  ok('役割の写しが古ければ 403 ROLES_STALE（n_ も rolesTooOld に掛かる）', r.status === 403 && r.detail === 'ROLES_STALE', JSON.stringify(r));
  S.fresh();
}

// ================================================================ 件数（billing の件数・既定）
{
  const t0 = await call('U_t1', 'n_mine');
  ok('件数がまだ届いていない：sessions は none（数字なし）', t0.sessions.state === 'none' && t0.sessions.done === undefined, JSON.stringify(t0.sessions));
  const r = await gas('/numbers/counts', { batchId: NOW - 1000, fp: fp('a'), rows: countsRows });
  ok('件数を受ける', r.success === true && r.rows === 5, JSON.stringify(r));
  const t1 = await call('U_t1', 'n_mine');
  ok('自分の件数（billing の件数）', t1.sessions.state === 'ok' && t1.sessions.src === 'billing' && t1.sessions.done === 6 && t1.sessions.upcoming === 2 && t1.sessions.byType['体験'] === 1, JSON.stringify(t1.sessions));
  ok('前月同日（billing の same_day）', t1.sessions.prevSameDay === 4);
  ok('トレーナーの応答に担当の当たらない数を出さない（I-NUM4）', t1.sessions.unknown === undefined);
  const st = await call('U_t1', 'n_store');
  ok('店舗の合計に担当の当たらない行も入る（I-NUM4）', st.sessions.done === 11 && st.sessions.upcoming === 3, JSON.stringify(st.sessions));
  ok('店舗に金額の欄が無い', st.estimate === undefined && st.closed === undefined && !JSON.stringify(st).includes('amount'));
  const al = await call('U_OWN', 'n_all');
  const q = al.trainers.find((x) => x.trainerId === '?');
  ok('オーナーには担当の当たらない行の件数を出す（I-NUM4）', q && q.sessions.done === 2, JSON.stringify(q));
  ok('オーナーの一覧に全員の行', ['t1', 't2', 'OWN', '?'].every((k) => al.trainers.some((x) => x.trainerId === k)));
}
{
  const r1 = await gas('/numbers/counts', { batchId: NOW - 500, fp: fp('a'), rows: countsRows });
  ok('中身が同じなら印だけ進める（行を入れない）', r1.reused === true && Number(q1('SELECT computed_at FROM numbers_counts_meta').computed_at) === NOW - 500);
  const r2 = await gas('/numbers/counts', { batchId: NOW - 900, fp: fp('b'), rows: countsRows });
  ok('古い回は受けない', r2.ignored === 'OLDER_BATCH');
  const r3 = await gas('/numbers/counts', { batchId: NOW - 100, fp: fp('c'), rows: [{ ...countsRows[0], name: 'テスト 太郎' }] });
  ok('許可しない欄（氏名）が付いた行は丸ごと断る', r3.status === 400 && r3.code === 'BAD_ROW');
  const r4 = await gas('/numbers/counts', { batchId: NOW - 100, fp: fp('c'), rows: [{ ...countsRows[0], t: '見本一郎' }] });
  ok('担当の欄は trainer_id の形か ? だけ（名前を受けない）', r4.status === 400);
  const bad = await worker.fetch(new Request('https://w.example/numbers/counts', { method: 'POST', headers: { 'X-Ingest-Secret': 'wrong' }, body: '{}' }), env, {});
  ok('合言葉が違えば 403', bad.status === 403);
}
{
  d.prepare('UPDATE numbers_counts_meta SET computed_at = ?').run(NOW - 4 * 3600000);
  const t = await call('U_t1', 'n_mine');
  ok('件数が3時間より古い：stale・数字なし・最終の時刻は返す（I-NUM2）', t.sessions.state === 'stale' && t.sessions.done === undefined && t.sessions.updatedAt === NOW - 4 * 3600000, JSON.stringify(t.sessions));
  d.prepare('UPDATE numbers_counts_meta SET computed_at = ?').run(NOW - 500);
}

// ================================================================ 退避（I-NUM7）
{
  env.NUMBERS_COUNT_SRC = 'd1';
  const t = await call('U_t1', 'n_mine');
  ok('d1 でも truth が ledger なら billing の件数へ倒す（fellBack）', t.sessions.src === 'billing' && t.sessions.fellBack === true && t.sessions.done === 6, JSON.stringify(t.sessions));
  setTruth('d1');
  const t2 = await call('U_t1', 'n_mine');
  ok('truth が d1 なら D1 から数える（取消は数えない・消化は済み）', t2.sessions.src === 'd1' && t2.sessions.done === 2 && t2.sessions.upcoming === 1, JSON.stringify(t2.sessions));
  ok('D1 の件数も自分の行だけ（t2 の行が入らない）', t2.sessions.done + t2.sessions.upcoming === 3);
  setTruth('ledger');
  delete env.NUMBERS_COUNT_SRC;
}
{
  await new Promise((r) => setTimeout(r, 0));
  const st = qa('SELECT key, n FROM numbers_stat WHERE key LIKE ?', 'n_mine:%');
  ok('倒れた回数を数える（+fb の鍵）', st.some((r) => r.key.includes('+fb') && r.n >= 1), JSON.stringify(st));
  ok('母数（ok の鍵）も数える', st.some((r) => r.key.startsWith('n_mine:ok')), JSON.stringify(st));
}

// ================================================================ 見込み（I-NUM1・I-NUM12）
{
  setTruth('d1');
  const t = await call('U_t1', 'n_mine');
  ok('前月の答え合わせが無い：トレーナーに見込みの金額を出さない（I-NUM12）', t.estimate.state === 'hidden' && t.estimate.amount === undefined, JSON.stringify(t.estimate));
  d.prepare(`INSERT INTO numbers_reconcile (month_key, kind, trainer_key, batch_id, state, match_n, worker_only_n, billing_only_n, amount_diff_n, no_key_n, worker_yen, billing_yen, diff_yen, blocked_json, last_checked_at, check_run)
    VALUES (?, 'reward', 't1', 1, 'ok', 1, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 'x'), (?, 'reward', 't2', 1, 'ok', 1, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 'x')`).run(PREV, PREV);
  const t2 = await call('U_t1', 'n_mine');
  ok('正本が D1・前月 ok：自分の見込み（済み2件×2,000＋予約1件）', t2.estimate.state === 'ok' && t2.estimate.amount === 6000 && t2.estimate.doneAmount === 4000, JSON.stringify(t2.estimate));
  const u = await call('U_t2', 'n_mine');
  ok('他の担当の金額が入らない（I-NUM1：t2 は 6,000×50%＝3,000 だけ）', u.estimate.amount === 3000, JSON.stringify(u.estimate));
  ok('応答に顧客の氏名・ID が無い', !/見本会員|"C1"|"C2"/.test(JSON.stringify(t2)));
  // 確認中（契約の行が無い予約）が1件でもあれば、トレーナーに見込みを出さない（I-NUM12・関門② 高1）
  bk('RX', 'C3', 't1', M0 + 300000);
  const tx = await call('U_t1', 'n_mine');
  ok('確認中（契約の行が無い）があっても出す・確認中の数を付ける（質問5）', tx.estimate.state === 'ok' && tx.estimate.amount === 6000 && tx.estimate.unresolved === 1, JSON.stringify(tx.estimate));
  d.prepare(`DELETE FROM bookings WHERE reservation_id = 'RX'`).run();
  ok('確認中が消えれば 0', (await call('U_t1', 'n_mine')).estimate.unresolved === 0);
  d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status, occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, origin, created_at, updated_at)
    VALUES ('RY', NULL, 'RY', NULL, 't1', ?, ?, 'admin_hold', '', 1, 'booked', 1, 1, 0, 'unknown', 1, 'admin_hold', '', '', '', 'calendar', 1, 1)`).run(M0 + 360000, M0 + 3960000);
  ok('種別の分からない行があれば hidden（I-NUM12）', (await call('U_t1', 'n_mine')).estimate.state === 'hidden');
  d.prepare(`DELETE FROM bookings WHERE reservation_id = 'RY'`).run();
  calcFresh(NOW - 50 * 60000);
  const t3 = await call('U_t1', 'n_mine');
  ok('契約の写しが古い（I53）：見込みは stale・金額なし（I-NUM2）', t3.estimate.state === 'stale' && t3.estimate.amount === undefined, JSON.stringify(t3.estimate));
  calcFresh(NOW - 60000);
  setTruth('ledger');
  const o = await call('U_OWN', 'n_all');
  const o1 = o.trainers.find((x) => x.trainerId === 't1');
  ok('オーナーは正本が台帳の間も見込みを見られる（partial の印）', o1.estimate.state === 'ok' && o1.estimate.amount === 6000 && o1.estimate.partial === true, JSON.stringify(o1.estimate));
  const t4 = await call('U_t1', 'n_mine');
  ok('正本が台帳の間はトレーナーに見込みを出さない', t4.estimate.state === 'hidden');
  // ★予約の材料（bookings）がその月に1行も無いときは 0円と言わず none（I-NUM2・2026-12-15 本番で S3 の前に全員「〜¥0」）
  const savedBk = d.prepare('SELECT * FROM bookings').all();
  d.prepare('DELETE FROM bookings').run();
  const oe = await call('U_OWN', 'n_all');
  const om = await call('U_OWN', 'n_mine');
  ok('予約の材料が無い月：全員タブの見込みは none（0円と言わない）', oe.trainers.every((x) => x.estimate.state === 'none' && x.estimate.amount === undefined), JSON.stringify(oe.trainers.map((x) => x.estimate)));
  ok('予約の材料が無い月：自分の見込みも none', om.estimate.state === 'none' && om.estimate.amount === undefined, JSON.stringify(om.estimate));
  for (const r of savedBk) { const ks = Object.keys(r); d.prepare(`INSERT INTO bookings (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`).run(...ks.map((k) => r[k])); }
  d.prepare(`DELETE FROM numbers_reconcile`).run();
}

// ================================================================ 確定（I-NUM3）と答え合わせ
const closedRow = (n, o) => ({ n, rk: 'd', kk: 'ev', k: '', sa: null, t: 't1', ty: '通常', a: 1, s: 5000, rw: 2000, ...o });
const closedBody = (rows, o = {}) => ({ monthKey: PREV, batchId: NOW - 5000, source: 'close', billingVersion: 'test-v', cutover: '', apply: 0, closeId: '', rows, ...o });
const sumRows = (o = {}) => ['normal', 'monitor', 'rental', 'ticket', 'transfer', 'hpb', 'pair', 'admission', 'total'].map((k, i) => ({ n: 100 + i, rk: 's', kk: '', k: '', sa: null, t: '?', ty: k, a: 1, s: (o[k] != null ? o[k] : (k === 'normal' || k === 'total' ? 10000 : 0)), rw: 0 }));
{
  const t0 = await call('U_t1', 'n_mine');
  ok('前月の締めが届いていない：確定は「締め待ち」', t0.closed.state === 'waiting' && t0.closed.month === PREV && t0.closed.amount === undefined, JSON.stringify(t0.closed));
  const rows = [closedRow(1, { k: 'EVP1', sa: P0 + 86400000 }), closedRow(2, { k: 'EVP2', sa: P0 + 86400000 * 2 }), { n: 3, rk: 'r', kk: '', k: '', sa: null, t: 't1', ty: '紹介報酬', a: 1, s: 0, rw: 777 }, ...sumRows()];
  const bad = await gas('/numbers/closed', closedBody([{ ...rows[0], name: 'テスト 太郎' }]));
  ok('締めの明細：許可しない欄（氏名）は丸ごと断る', bad.status === 400 && bad.code === 'BAD_ROW');
  const r = await gas('/numbers/closed', closedBody(rows));
  ok('締めの明細を受ける', r.success === true && r.rows === rows.length, JSON.stringify(r));
  const again = await gas('/numbers/closed', closedBody(rows));
  ok('同じ回の送り直しは何もしない', again.ignored === 'SAME_BATCH');
  const t1 = await call('U_t1', 'n_mine');
  ok('確定＝billing の締めの合計（明細＋紹介報酬・I-NUM3）', t1.closed.state === 'ok' && t1.closed.amount === 4777, JSON.stringify(t1.closed));
  env.NUMBERS_CLOSED_SRC = 'worker';
  ok('NUMBERS_CLOSED_SRC=worker でも確定は billing の締め（段2まで）', (await call('U_t1', 'n_mine')).closed.amount === 4777);
  delete env.NUMBERS_CLOSED_SRC;
  ok('t2 の確定に t1 の金額が入らない', (await call('U_t2', 'n_mine')).closed.amount === 0);
  const ex = await gas('/numbers/closed', closedBody([closedRow(1, { k: 'EVP1', rw: 99999 }), ...sumRows()], { batchId: NOW - 4000, source: 'export' }));
  ok('書き出し（export）の回は確定に使わない', ex.success === true && (await call('U_t1', 'n_mine')).closed.amount === 4777);

  // 答え合わせ（export が最新の回＝金額が違う・正本が台帳）
  let rec = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV);
  ok('答え合わせ：金額の違いを数え blocked（I-NUM6）', rec && rec.state === 'blocked' && rec.amount_diff_n === 1 && rec.billing_only_n === 0, JSON.stringify(rec));
  ok('答え合わせ：正本が台帳の間は not_truth で blocked（I-NUM12）', JSON.parse(rec.blocked_json).reasons.not_truth === 1, rec.blocked_json);
  ok('答え合わせ：worker_only は P2（明細に無い）', rec.worker_only_n === 1);
  ok('答え合わせ：差の円が残る', rec.diff_yen === 4000 - 99999, String(rec.diff_yen));
  const firstBlocked = rec.first_blocked_at;
  // 答え合わせの差の行ごとの明細（n_recon・オーナーだけ・2026-12-18）
  {
    const v = await call('U_OWN', 'n_recon', { month: PREV, kind: 'reward', trainer: 't1' });
    const amt = (v.lines || []).find((x) => x.why === 'amount_diff'), lo = (v.lines || []).find((x) => x.why === 'ledger_only');
    ok('n_recon：金額が違う行（両方にある・予約システムと billing の金額）と予約システムにだけある行', v.status === 200 && v.state === 'ok' && amt && amt.where === 'both' && amt.billing === 99999 && amt.worker === 2000 && amt.at === P0 + 86400000 && amt.type === '通常'
      && lo && lo.where === 'worker' && lo.billing === null && lo.at === P0 + 86400000 * 2, JSON.stringify(v));
    ok('n_recon：氏名・顧客・予約の ID を返さない', !/見本|"C1"|customer|reservation|"EV/.test(JSON.stringify(v)));
    ok('n_recon：答え合わせの表を書き換えない', JSON.stringify(q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV)) === JSON.stringify(rec));
    const v2 = await call('U_OWN', 'n_recon', { month: PREV, kind: 'reward', trainer: 't2' });
    ok('n_recon：担当ごとに分ける（t2 の明細に t1 の行が無い）', v2.state === 'ok' && v2.total === 0 && v2.lines.length === 0, JSON.stringify(v2));
    ok('n_recon：トレーナーは 403', (await call('U_t1', 'n_recon', { month: PREV, kind: 'reward', trainer: 't1' })).status === 403);
    ok('n_recon：月・種類・担当の形が違えば 400', (await call('U_OWN', 'n_recon', { month: '2020-01', kind: 'reward', trainer: 't1' })).status === 400 && (await call('U_OWN', 'n_recon', { month: PREV, kind: 'sales', trainer: 't1' })).status === 400 && (await call('U_OWN', 'n_recon', { month: PREV, kind: 'reward', trainer: "t1' OR 1" })).status === 400);
    const sv = await call('U_OWN', 'n_recon', { month: PREV, kind: 'sales', trainer: '*' });
    ok('n_recon：売上（店舗）の明細', sv.state === 'ok' && sv.lines.some((x) => x.why === 'ledger_only'), JSON.stringify(sv));
  }

  // 正本が D1・明細が全部一致する回 → ok・解けた時刻（§19-1）
  setTruth('d1');
  const okRows = [closedRow(1, { k: 'EVP1' }), closedRow(2, { k: 'EVP2' }), ...sumRows({ normal: 10000, total: 10000 })];
  const r2 = await gas('/numbers/closed', closedBody(okRows, { batchId: NOW - 3000 }));
  rec = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV);
  ok('答え合わせ：全部一致なら ok・resolved_at が付く', r2.success && rec.state === 'ok' && rec.match_n === 2 && rec.resolved_at > 0 && rec.diff_yen === 0, JSON.stringify(rec));
  const srec = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'sales' AND trainer_key = '*'`, PREV);
  ok('売上：明細とまとめが一致なら ok', srec && srec.state === 'ok' && srec.worker_yen === 10000, JSON.stringify(srec));

  // 人数の決まらないペア：billing の明細の人数を当てて比べる（関門② 2周目 1）
  BK.run('PP', 'PP', 'C1', 't1', P0 + 86400000 * 3, P0 + 86400000 * 3 + 3600000, 'ペア', 'booked', 'EVPP');
  const pairRows = (a) => [okRows[0], okRows[1], closedRow(3, { k: 'EVPP', ty: 'ペア', a, s: 10000, rw: 4000 }), ...sumRows({ normal: 10000, pair: 10000, total: 20000 })];
  await gas('/numbers/closed', closedBody(pairRows(2), { batchId: NOW - 2900 }));
  let pr = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV);
  let ps = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'sales' AND trainer_key = '*'`, PREV);
  ok('人数の決まらないペア：billing の人数（2）を当てて一致なら ok・使った数を残す', pr.state === 'ok' && JSON.parse(pr.blocked_json).pair_from_billing === 1 && pr.worker_yen === 8000 && ps.state === 'ok', pr.blocked_json + ' / ' + ps.blocked_json);
  await gas('/numbers/closed', closedBody(pairRows(3), { batchId: NOW - 2800 }));
  pr = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV);
  ps = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'sales' AND trainer_key = '*'`, PREV);
  ok('明細の人数が1・2でなければ partial（止めない）', pr.state === 'ok' && JSON.parse(pr.blocked_json).pair_partial === 1 && ps.state === 'ok', pr.blocked_json + ' / ' + ps.blocked_json);
  // partial でも担当の照合は続ける：担当が違えば金額とは別の理由で blocked（関門② 3周目）
  const pairRowsT2 = [okRows[0], okRows[1], closedRow(3, { k: 'EVPP', ty: 'ペア', a: 3, s: 10000, rw: 4000, t: 't2' }), ...sumRows({ normal: 10000, pair: 10000, total: 20000 })];
  await gas('/numbers/closed', closedBody(pairRowsT2, { batchId: NOW - 2700 }));
  const pt = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't2'`, PREV);
  ok('人数が決まらないペアで担当が違えば blocked（trainer_diff）', pt && pt.state === 'blocked' && JSON.parse(pt.blocked_json).reasons.trainer_diff === 1, pt && pt.blocked_json);
  d.prepare(`DELETE FROM bookings WHERE reservation_id = 'PP'`).run();

  // 入会金のまとめが違う → 売上が blocked（設計85 §4）
  await gas('/numbers/closed', closedBody([...okRows.slice(0, 2), ...sumRows({ normal: 10000, admission: 11000, total: 21000 })], { batchId: NOW - 2500 }));
  const s2 = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'sales' AND trainer_key = '*'`, PREV);
  ok('売上：入会金のまとめの違いで blocked', s2.state === 'blocked' && JSON.parse(s2.blocked_json).reasons['summary:admission'] === 1, s2.blocked_json);
  ok('報酬は入会金に関係なく ok のまま', q1(`SELECT state FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV).state === 'ok');

  // 鍵で結ぶ（I-NUM13）：同じ担当・明細の鍵が D1 に無い → 取り込めない＋台帳だけ（時刻・担当では結ばない）
  await gas('/numbers/closed', closedBody([closedRow(1, { k: 'EVP1' }), closedRow(2, { k: 'EVZZ', sa: P0 + 86400000 * 2 }), ...sumRows()], { batchId: NOW - 2000 }));
  rec = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV);
  const rs = JSON.parse(rec.blocked_json).reasons;
  ok('鍵の違う行は結ばない（not_imported と ledger_only・I-NUM13）', rec.match_n === 1 && rs.not_imported === 1 && rs.ledger_only === 1, rec.blocked_json);
  ok('blocked に戻ると first_blocked_at は新しい時刻・resolved_at は消える', rec.state === 'blocked' && rec.resolved_at === null && rec.first_blocked_at >= firstBlocked);
  // 鍵の無い行は no_key
  await gas('/numbers/closed', closedBody([closedRow(1, { k: 'EVP1' }), closedRow(2, { kk: '', k: '' }), ...sumRows()], { batchId: NOW - 1500 }));
  rec = q1(`SELECT * FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV);
  ok('鍵の無い行は no_key（blocked）', rec.no_key_n === 1 && JSON.parse(rec.blocked_json).reasons.no_key === 1, rec.blocked_json);

  // 再点検（§19-1）：blocked の月を1日1回計算し直す
  d.prepare(`UPDATE bookings SET b1_event_id = NULL WHERE reservation_id = 'P2'`).run();
  d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status, occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, origin, created_at, updated_at)
    VALUES ('PX', NULL, 'PX', NULL, 't1', ?, ?, 'block', '', 1, 'booked', 1, 1, 0, 'unknown', 1, 'block', '', '', '', 'calendar', 1, 1)`).run(P0 + 3600000, P0 + 7200000);
  const at7 = Date.UTC(2030, 0, 1, 22, 0);   // JST 7時（翌日）
  d.prepare(`DELETE FROM numbers_stat WHERE key = 'recheck'`).run();
  await runNumbersCron(env, at7);
  const rec2 = q1(`SELECT check_run FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = 't1'`, PREV);
  ok('再点検は JST 7時以降に1日1回（recheck の印）', !!q1(`SELECT 1 AS x FROM numbers_stat WHERE key = 'recheck'`) && typeof rec2.check_run === 'string', JSON.stringify(rec2));
  setTruth('ledger');
}

// ================================================================ 書き込みの上限（I-NUM14）
{
  const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const prevW = q1(`SELECT n FROM numbers_stat WHERE day = ? AND key = 'writes'`, day);
  d.prepare(`INSERT INTO numbers_stat (day, key, n) VALUES (?, 'writes', 9999) ON CONFLICT(day, key) DO UPDATE SET n = 9999`).run(day);
  const r = await gas('/numbers/counts', { batchId: NOW + 1, fp: fp('d'), rows: countsRows });
  ok('1日の書き込みの上限を超える回は書かない（429 WRITE_CAP）', r.status === 429 && r.code === 'WRITE_CAP');
  ok('上限に当たった回数を数える（write_cap）', Number(q1(`SELECT n FROM numbers_stat WHERE day = ? AND key = 'write_cap'`, day).n) >= 1);
  ok('書かなかった（行が変わらない）', q1('SELECT fp FROM numbers_counts_meta').fp !== fp('d'));
  d.prepare(`UPDATE numbers_stat SET n = ? WHERE day = ? AND key = 'writes'`).run(prevW ? prevW.n : 0, day);
}

// ================================================================ 統計の失敗（I-NUM16）・日次点検
{
  const y = NOW - 86400000;
  env._failRe = /INSERT INTO numbers_stat \(day, key, n\) VALUES \(\?, \?, 1\)/;
  await statBump(env, 'n_mine:ok', y);
  await statBump(env, 'n_mine:ok', y);
  env._failRe = null;
  const yd = new Date(y + 9 * 3600000).toISOString().slice(0, 10);
  ok('UPSERT が失敗したら KV の失敗の数に足す（下限）', env._kv['numstat_fail:' + yd] === '2', JSON.stringify(env._kv['numstat_fail:' + yd]));
  const st = await status();
  ok('日次点検に統計の失敗の数（少なくとも）', st.ok === true && st.statFailAtLeast === 2, JSON.stringify(st));
  ok('日次点検に件数の鮮度と前月の締め', st.counts && typeof st.counts.ageMin === 'number' && st.closed.month === PREV && st.closed.received === true, JSON.stringify(st.closed));
  ok('日次点検に答え合わせの差（月×種類）', Array.isArray(st.reconcile) && st.reconcile.some((r) => r.month === PREV && r.kind === 'reward'));
  ok('日次点検に名前・顧客 ID が無い', !/見本|"C\d"/.test(JSON.stringify(st)));
  // 上限（2,000）で加算をやめる
  d.prepare(`INSERT INTO numbers_stat (day, key, n) VALUES (?, 'n_store:ok', 2000)`).run(yd);
  await statBump(env, 'n_store:ok', y);
  ok('統計は 2,000 で加算をやめる', Number(q1(`SELECT n FROM numbers_stat WHERE day = ? AND key = 'n_store:ok'`, yd).n) === 2000);
  ok('日次点検は上限の鍵を capped に出す', (await status()).capped.includes('n_store:ok'));
}

// ================================================================ 担当会員の増減
{
  const today = new Date(NOW + 9 * 3600000).toISOString().slice(0, 10);
  const t0 = await call('U_t1', 'n_mine');
  ok('1日の写しが無い月：会員数は出し、増減は出さない（partial）', t0.members.state === 'partial' && t0.members.count === 1 && t0.members.plus === undefined, JSON.stringify(t0.members));
  await runNumbersCron(env, NOW);
  ok('見回りが今日の写しを作る（1日1回）', qa('SELECT customer_id FROM numbers_member_snap WHERE day = ?', today).length === 3);
  // 1日に見回りが走らなかった月：その月の最初の写しを基準にする（関門② 中2）
  d.prepare(`DELETE FROM numbers_member_snap`).run();
  d.prepare(`INSERT INTO numbers_member_snap (day, customer_id, trainer_id, status) VALUES (?, 'C1', 't1', '')`).run(CUR + '-03');
  const tb = await call('U_t1', 'n_mine');
  ok('1日の写しが無くても、その月の最初の写し（3日）を基準に増減を出す・基準の日を返す', tb.members.state === 'ok' && tb.members.baseDay === CUR + '-03' && tb.members.plus === 0 && tb.members.minus === 0, JSON.stringify(tb.members));
  d.prepare(`INSERT INTO numbers_member_snap (day, customer_id, trainer_id, status) SELECT ?, customer_id, COALESCE(default_trainer_id, ''), COALESCE(contract_status, '') FROM customers`).run(CUR + '-01');
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES ('C9', '見本会員九', NULL, 't1', 'active', 1, 1), ('C8', '見本会員八', NULL, 't1', '休会', 1, 1)`);
  const t1 = await call('U_t1', 'n_mine');
  ok('今月の増減（＋1・休会は数えない）', t1.members.state === 'ok' && t1.members.count === 2 && t1.members.plus === 1 && t1.members.minus === 0, JSON.stringify(t1.members));
  const st = await call('U_t1', 'n_store');
  ok('店舗の会員数は全員（担当なしも）', st.members.count === 4, JSON.stringify(st.members));
  // 写しの片付け：30日より古い日は消すが、各月の最初の写し（基準）は残す
  d.prepare(`INSERT INTO numbers_member_snap (day, customer_id, trainer_id, status) VALUES ('2020-01-05', 'C1', 't1', ''), ('2020-01-09', 'C1', 't1', '')`).run();
  const far = Date.UTC(2030, 5, 10, 3, 0);
  d.prepare(`UPDATE sync_state SET synced_at = ? WHERE key = 'customers'`).run(far - 60000);
  await runNumbersCron(env, far);
  ok('片付け：各月の最初の写しは残し、ほかの古い日は消す', !!q1(`SELECT 1 AS x FROM numbers_member_snap WHERE day = '2020-01-05'`) && !q1(`SELECT 1 AS x FROM numbers_member_snap WHERE day = '2020-01-09'`));
  S.fresh();
}

// ================================================================ 本番の設定（既定オフ）
{
  const toml = readFileSync(join(HERE, '../wrangler.toml'), 'utf8');
  const live = (re) => toml.split('\n').filter((l) => re.test(l));
  //   ★2026-12-09 NUMBERS だけ on（オーナーだけに公開）。トレーナーに広げる NUMBERS_TRAINER は関門③の後の単独の PR まで書かない
  ok('wrangler.toml：NUMBERS は書くなら "on" の1行だけ（オーナーだけ）', live(/^\s*NUMBERS\s*=/).every((l) => /^\s*NUMBERS\s*=\s*"on"\s*$/.test(l)) && live(/^\s*NUMBERS\s*=/).length <= 1);
  ok('wrangler.toml：NUMBERS_COUNT_SRC・NUMBERS_CLOSED_SRC は書かない（件数は billing・確定は billing）', live(/^\s*NUMBERS_(COUNT_SRC|CLOSED_SRC)\s*=/).length === 0);
  ok('wrangler.toml：NUMBERS_TRAINER は書くなら "on" の1行だけ（2026-12-18 トレーナー全員へ公開）', live(/^\s*NUMBERS_TRAINER\s*=/).length <= 1 && live(/^\s*NUMBERS_TRAINER\s*=/).every((l) => /^\s*NUMBERS_TRAINER\s*=\s*"on"\s*$/.test(l)));
}
console.log(`numbers: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
