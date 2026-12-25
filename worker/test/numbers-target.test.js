// 設計84 §23（段1.5）：あるべきセッションを入口（index.js）から通す検査（本物の SQLite に schema.sql と全 migration）
//   実行: node worker/test/numbers-target.test.js
//   NUMBERS_TARGET off なら鍵ごと無い／会員ごとの計算（枠−前借り・頭打ち・超過・回数券の理想の頻度・未記入・休会）／
//   判定できない会員を合計に入れない（I-NUM18）／他の担当の金額を返さない・n_store に金額の鍵が無い（I-NUM1・I-NUM19）／
//   担当なしはオーナーにだけ（I-NUM4）／全員タブの店舗の合計／純粋関数 target.js の規則（TARGET_RULES）
//   ★会員・トレーナーの名前・ID は架空の値だけ
import worker from '../src/index.js';
import { setup } from './karte-sqlite-env.mjs';
import { monthKeyJst, addMonths, monthStartMs } from '../src/lib/pay-due.js';
import { memberTarget, sumTargets, unitRewardOf, TARGET_RULES } from '../src/lib/target.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const NOW = Date.now();
const CUR = monthKeyJst(NOW);
const M0 = monthStartMs(CUR), M1 = monthStartMs(addMonths(CUR, 1));
const S = setup();
const { env, d, call } = S;
env.NUMBERS = 'on'; env.NUMBERS_TRAINER = 'on';
env.NUMBERS_CACHE_MS = '0';   // 各段で D1 を直接書き換えて確かめるため作り置かない（作り置きの検査は numbers-cache.test.js）
void worker;

// ---- 契約の写し（架空の見出し・単価と報酬割合・理想の来店頻度の列）----
const H = ['タイムスタンプ', '氏名', '種別', 'コース', '報酬割合(%)', '入会金', 'チケット単価', '備考', '契約終了日', '単価', '開始日', '理想の来店頻度（月あたり回数）'];
d.prepare(`INSERT INTO calc_meta (key, payload, synced_at) VALUES ('contract_cols', ?, 1)`).run(JSON.stringify({ cols: {}, headers: H }));
const row = (type, reward, unit, ticket, freq) => { const r = new Array(H.length).fill(''); r[1] = 'テスト'; r[2] = type; r[4] = reward; r[6] = ticket; r[9] = unit; r[10] = '2020/01/01'; r[11] = freq; return r; };
const CR = d.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms, synced_at) VALUES (?, ?, ?, ?, NULL, NULL, 1)');
CR.run('C1#2', 'C1', 2, JSON.stringify(row('通常', '40', 5000, '', '')));      // 1回 2,000
CR.run('C2#3', 'C2', 3, JSON.stringify(row('通常', '50', 6000, '', '')));      // 1回 3,000（他の担当）
CR.run('C4#4', 'C4', 4, JSON.stringify(row('チケット', '¥3000', 8000, 8000, 4)));   // 回数券・理想 月4・1回 3,000
CR.run('C5#5', 'C5', 5, JSON.stringify(row('チケット', '¥3000', 8000, 8000, '')));  // 回数券・記入なし
CR.run('C8#6', 'C8', 6, JSON.stringify(row('通常', '', 5000, '', '')));        // 報酬割合が空＝単価が決まらない
for (const k of ['calcContracts', 'calcMeta', 'calcReservations', 'opening']) d.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1) ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at').run(k, NOW - 60000);

// ---- 会員（C1 t1 月額／C2 t2 月額・超過／C3 担当なし 月額／C4 t1 回数券／C5 t1 回数券・未記入／C6 t1 月額・新しくない／C7 t1 休会／C8 t1 月額・単価なし）----
d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES
  ('C4', '見本会員四', NULL, 't1', '', 1, 1), ('C5', '見本会員五', NULL, 't1', '', 1, 1), ('C6', '見本会員六', NULL, 't1', '', 1, 1),
  ('C7', '見本会員七', NULL, 't1', '休会', 1, 1), ('C8', '見本会員八', NULL, 't1', '', 1, 1), ('C10', '見本会員十', NULL, 't1', '退会', 1, 1)`);
const Q = d.prepare(`INSERT INTO monthly_quota (customer_id, month_key, quota, used, updated_at, coverage, lent, as_of_month) VALUES (?, ?, ?, 0, 1, 'limited', ?, ?)`);
Q.run('C1', CUR, 8, 1, CUR); Q.run('C2', CUR, 4, 0, CUR); Q.run('C3', CUR, 4, 0, CUR); Q.run('C6', CUR, 4, 0, CUR); Q.run('C7', CUR, 4, 0, CUR); Q.run('C8', CUR, 2, 0, CUR); Q.run('C10', CUR, 4, 0, CUR);
const V = d.prepare(`INSERT INTO customer_sync_version (customer_id, source_version, built_version, dirty_seq, built_covers_seq) VALUES (?, ?, 1, 0, 0)`);
for (const c of ['C1', 'C2', 'C3', 'C4', 'C5', 'C7', 'C8', 'C10']) V.run(c, 1);
V.run('C6', 2);   // 入力が書かれた後に作り直していない＝新しくない（FRESH_SQL）
const P = d.prepare(`INSERT INTO ticket_packs (pack_id, customer_id, kind, total, used, valid_from, valid_to, updated_at) VALUES (?, ?, 'normal', 8, 0, ?, ?, 1)`);
P.run('PK4', 'C4', M0 - 86400000, M1 + 86400000 * 60); P.run('PK5', 'C5', M0 - 86400000, M1 + 86400000 * 60);
const BK = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
  occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, origin, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, 'normal', '通常', 1, 'booked', 1, 1, 1, 'unknown', 1, 'line', '', '', '', NULL, 'ledger', 1, 1)`);
const A = d.prepare(`INSERT INTO reservation_allocations (reservation_id, customer_id, source, month_key, pack_id, units, resv_month, decided_at) VALUES (?, ?, ?, ?, ?, 1, ?, 1)`);
function alloc(sid, cid, src, at) {
  BK.run('R' + sid, sid, sid, cid, 't1', at, at + 3600000);
  A.run(sid, cid, src, src === 'monthly' ? CUR : null, src === 'ticket' ? (cid === 'C4' ? 'PK4' : 'PK5') : null, CUR);
}
const past = Math.max(M0 + 60000, NOW - 86400000 * 3) - 1, past2 = past - 1000, fut = M1 - 3600000 * 3;
alloc('S11', 'C1', 'monthly', past); alloc('S12', 'C1', 'monthly', past2); alloc('S13', 'C1', 'monthly', fut);
for (let i = 0; i < 5; i++) alloc('S2' + i, 'C2', 'monthly', fut - i * 60000);   // 枠4に5件＝超過1
alloc('S31', 'C3', 'monthly', fut);
alloc('S41', 'C4', 'ticket', past);
alloc('S51', 'C5', 'ticket', fut);
alloc('S81', 'C8', 'monthly', past);
alloc('S91', 'C1', 'transfer', past - 5000);

// ================================================================ スイッチ off
for (const a of ['n_mine', 'n_store']) {
  const r = await call('U_t1', a);
  ok('NUMBERS_TARGET off：' + a + ' に target の鍵が無い（今と同じ応答）', r.status === 200 && !('target' in r), JSON.stringify(Object.keys(r)));
}
{
  const r = await call('U_OWN', 'n_all');
  ok('NUMBERS_TARGET off：n_all にも target・店舗の見込み／確定の鍵が無い', r.status === 200 && !('target' in r.store) && !('estimate' in r.store) && (r.trainers || []).every((t) => !('target' in t)));
}

// ================================================================ on
env.NUMBERS_TARGET = 'on';
// ---- 関門③ 高：見込みの報酬をトレーナーに隠す条件（I-NUM12）では target にも金額の鍵を作らない ----
const RECON = d.prepare(`INSERT OR REPLACE INTO numbers_reconcile (month_key, kind, trainer_key, batch_id, state, match_n, worker_only_n, billing_only_n, amount_diff_n, no_key_n, worker_yen, billing_yen, diff_yen, blocked_json, last_checked_at, check_run)
  VALUES (?, 'reward', ?, 1, ?, 1, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 'x')`);
const noYen = (t) => !/"yen"|"yenExcluded"|"unit"/.test(JSON.stringify(t));
{
  const h = await call('U_t1', 'n_mine');
  ok('正本が台帳（truth≠d1）：トレーナーの target に金額の鍵が無い（回数は出る）・見込みも hidden', h.estimate.state !== 'ok' && noYen(h.target) && h.target.state === 'ok' && h.target.target === 13 && h.target.rows.length === 6, JSON.stringify(h.target).slice(0, 200));
  const o = await call('U_OWN', 'n_mine');
  ok('オーナーは条件が揃わなくても金額の鍵がある', o.target.state === 'ok' && 'yen' in o.target);
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('d1');
  const h2 = await call('U_t1', 'n_mine');
  ok('正本が D1 でも前月の答え合わせが無ければ金額の鍵が無い', noYen(h2.target), JSON.stringify(h2.target).slice(0, 200));
  RECON.run(addMonths(CUR, -1), 't1', 'blocked');
  ok('前月の答え合わせが blocked なら金額の鍵が無い', noYen((await call('U_t1', 'n_mine')).target));
  RECON.run(addMonths(CUR, -1), 't1', 'ok'); RECON.run(addMonths(CUR, -1), 't2', 'ok');
  const h3 = await call('U_t1', 'n_mine');
  ok('条件が揃えば金額の鍵が出る', 'yen' in h3.target && h3.target.rows.some((x) => 'unit' in x));
}
{
  const r = await call('U_t1', 'n_mine');
  const t = r.target || {};
  ok('n_mine：本人の担当会員の合計（あるべき 7＋4＋2・予約済み 3＋1＋1・未予約 4＋3＋1）', t.state === 'ok' && t.target === 13 && t.booked === 5 && t.unbooked === 8 && t.done === 4 && t.upcoming === 1, JSON.stringify(t));
  ok('人数の内訳（休会1・頻度の未記入1・確認中1・月額3・回数券2・退会は数えない）', t.members === 6 && t.paused === 1 && t.freqMissing === 1 && t.checking === 1 && t.monthly === 3 && t.ticket === 2, JSON.stringify(t));
  ok('判定できない会員（新しくない枠）は合計に入れない（I-NUM18）', t.target === 13 && !(t.rows || []).some((x) => x.customerId === 'C6' && x.state === 'ok'));
  ok('金額：単価の決まった会員だけ（7×2,000＋4×3,000）・決まらない会員は回数に入れ金額だけ外す', t.yen && t.yen.target === 26000 && t.yen.unbooked === 17000 && t.yen.booked === 9000 && t.yenExcluded === 1, JSON.stringify(t.yen) + ' ' + t.yenExcluded);
  ok('振替は件数だけ（あるべきに入れない）', t.transfer === 1);
  const rows = t.rows || [];
  ok('会員ごとの行は未予約の多い順', rows.length === 6 && rows[0].customerId === 'C1' && rows[0].unbooked === 4 && rows[1].customerId === 'C4', JSON.stringify(rows.map((x) => x.customerId + ':' + x.unbooked)));
  ok('会員ごとの行：月額は枠−前借り・済み／予定・単価', rows[0].kind === 'monthly' && rows[0].target === 7 && rows[0].done === 2 && rows[0].upcoming === 1 && rows[0].unit === 2000, JSON.stringify(rows[0]));
  const s = JSON.stringify(r);
  ok('I-NUM1：他の担当の会員・金額が応答に無い（C2・3,000 円の単価）', !rows.some((x) => x.customerId === 'C2' || x.customerId === 'C3') && !/"unit":3000\b[^}]*"customerId":"C2"/.test(s) && rows.every((x) => ['C1', 'C4', 'C5', 'C6', 'C7', 'C8'].includes(x.customerId)));
  ok('顧客の氏名を返さない', !/見本会員/.test(s));
  const r2 = await call('U_t2', 'n_mine');
  ok('担当2：超過は頭打ち（あるべき4・予約済み4・超過1・未予約0）', r2.target.target === 4 && r2.target.booked === 4 && r2.target.over === 1 && r2.target.unbooked === 0, JSON.stringify(r2.target));
  ok('担当2 の応答に担当1 の金額（26,000）が無い', r2.target.yen.target === 12000 && !/26000/.test(JSON.stringify(r2)), JSON.stringify(r2.target.yen));
}
{
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('ledger');
  const r = await call('U_t1', 'n_store');
  const s = JSON.stringify(r.target || {});
  ok('n_store：担当ごとの回数（全員分）', r.target && r.target.state === 'ok' && (r.target.trainers || []).length === 2 && r.target.trainers.find((x) => x.trainerId === 't2').target === 4, s);
  ok('n_store：金額の鍵を作らない（yen・unit・rows が無い・I-NUM19）', !/"yen"|"yenExcluded"|"unit"|"rows"/.test(s), s);
  ok('n_store：担当なし（?）はトレーナーに出さない（I-NUM4）', !r.target.trainers.some((x) => x.trainerId === '?'));
  const o = await call('U_OWN', 'n_store');
  ok('n_store：オーナーには担当なしの行', o.target.trainers.some((x) => x.trainerId === '?' && x.target === 4), JSON.stringify(o.target.trainers));
}
{
  const r = await call('U_OWN', 'n_all');
  const st = r.store || {};
  ok('n_all：店舗の合計にあるべき（全員・担当なしを含む＝13＋4＋4）', st.target && st.target.target === 21 && st.target.yen.target === 26000 + 12000, JSON.stringify(st.target));
  ok('n_all：店舗の合計に見込みと確定の欄', st.estimate && typeof st.estimate.state === 'string' && st.closed && typeof st.closed.state === 'string');
  ok('n_all：担当ごとの行にあるべきと金額', r.trainers.find((t) => t.trainerId === 't1').target.yen.unbooked === 17000);
}

// ================================================================ 店舗の売上の見込み（店舗の合計だけ・決定0256／0299 追記）
{
  const o = await call('U_OWN', 'n_store');
  const sa = o.sales || {};
  ok('n_store（オーナー）：店舗の売上の見込み（合計＝月額＋回数券＋その他・確認中の件数・partial）', sa.state === 'ok' && sa.total > 0 && sa.total === sa.monthly + sa.ticket + sa.other && sa.unresolved > 0 && sa.partial === true, JSON.stringify(sa));
  const t = await call('U_t1', 'n_store');
  ok('n_store（トレーナー）：正本が台帳の間は売上を出さない（hidden）', t.sales && t.sales.state === 'hidden' && !('total' in t.sales), JSON.stringify(t.sales));
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('d1');
  d.prepare(`INSERT INTO numbers_reconcile (month_key, kind, trainer_key, batch_id, state, match_n, worker_only_n, billing_only_n, amount_diff_n, no_key_n, worker_yen, billing_yen, diff_yen, blocked_json, last_checked_at, check_run)
    VALUES (?, 'sales', '*', 1, 'ok', 1, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 'x')`).run(addMonths(CUR, -1));
  const t2 = await call('U_t1', 'n_store');
  ok('n_store（トレーナー）：門を通れば店舗の合計だけ（鍵は state・total・unresolved・monthly・ticket・other）', t2.sales && t2.sales.state === 'ok' && Object.keys(t2.sales).sort().join(',') === 'monthly,other,state,ticket,total,unresolved', JSON.stringify(t2.sales));
  ok('n_store：担当ごとの行に売上・報酬の鍵が無い（I-NUM19）', !/"yen"|"unit"|"rows"|"sales"|"total"/.test(JSON.stringify(t2.target.trainers)), JSON.stringify(t2.target.trainers));
  ok('n_store：種別の分からない予定の件数（店舗）', 'unknown' in (t2.sessions || {}) || t2.sessions.state !== 'ok', JSON.stringify(t2.sessions));
  const a = await call('U_OWN', 'n_all');
  ok('n_all：店舗の売上の見込み・担当ごとの会員の行（オーナーだけ）', a.store.sales && a.store.sales.state === 'ok' && Array.isArray(a.trainers.find((x) => x.trainerId === 't2').target.rows) && a.trainers.find((x) => x.trainerId === 't2').target.rows[0].customerId === 'C2');
  ok('n_all：担当なし（?）の行（オーナーだけ）', a.trainers.some((x) => x.trainerId === '?' && x.target && x.target.target === 4));
  const m = await call('U_t1', 'n_mine');
  ok('n_mine：自分タブに売上を返さない（報酬だけ）', !('sales' in m) && !/"sales"/.test(JSON.stringify(m)));
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('ledger');
}

// ================================================================ 会員の一覧（札を押す・2026-12-22）：customer_id と理由の鍵だけ（氏名なし）
{
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('d1');
  const m = await call('U_t1', 'n_mine');
  const by = Object.fromEntries(m.target.rows.map((x) => [x.customerId, x]));
  ok('理由の鍵：確認中＝何が判定できないか（not_fresh）・休会・頻度の未記入＝回数券のパックの開始と回数', by.C6.state === 'checking' && by.C6.why === 'not_fresh' && by.C7.why === 'paused'
    && by.C5.why === 'freq_missing' && by.C5.pack && by.C5.pack.from === M0 - 86400000 && by.C5.pack.total === 8, JSON.stringify([by.C5, by.C6, by.C7]));
  ok('理由の鍵：報酬を決められない理由（報酬割合が空＝no_reward_rate）', by.C8.unit === null && by.C8.unitWhy === 'no_reward_rate', JSON.stringify(by.C8));
  ok('会員の行に名前の鍵が無い（氏名を返さない）', !/"name"|会員[A-Z一-龥]|見本会員/.test(JSON.stringify(m.target.rows)), JSON.stringify(m.target.rows).slice(0, 200));
  ok('トレーナーの応答に他の担当の会員の行が無い', m.target.rows.every((x) => ['C1', 'C4', 'C5', 'C6', 'C7', 'C8'].includes(x.customerId)));
  const st = await call('U_t1', 'n_store');
  ok('店舗の応答に会員ごとの行・理由の鍵が無い（店舗タブの札は押せない）', !/"rows"|"why"|"pack"|"unitWhy"|customerId/.test(JSON.stringify(st.target)));
  const a = await call('U_OWN', 'n_all');
  const allRows = a.trainers.flatMap((t) => (t.target && t.target.rows) || []);
  ok('オーナー（経営）は全員分の会員の行と理由（担当2 の超過・担当なしの会員も）', allRows.some((x) => x.customerId === 'C2' && x.over === 1) && allRows.some((x) => x.customerId === 'C3') && allRows.some((x) => x.customerId === 'C6' && x.why === 'not_fresh'));
  d.prepare('UPDATE booking_meta SET truth = ? WHERE id = 1').run('ledger');
  const h = await call('U_t1', 'n_mine');
  ok('金額を隠す条件では報酬の理由（unitWhy）も返さない', h.target.rows.every((x) => !('unitWhy' in x) && !('unit' in x)) && h.target.rows.some((x) => x.why === 'not_fresh'));
}

// ================================================================ 純粋関数（TARGET_RULES の答えを1か所で変えられる）
{
  const base = { status: '', quota: { quota: 8, used: 3, lent: 1, coverage: 'limited', as_of_month: CUR }, fresh: true, hasTicket: false, monthlyDone: 2, unit: 1000 };
  ok('Q9：前借りを引く／引かない', memberTarget(base, CUR).target === 7 && memberTarget(base, CUR, { ...TARGET_RULES, subtractLent: false }).target === 8);
  ok('as_of_month が今の月でなければ確認中', memberTarget({ ...base, quota: { ...base.quota, as_of_month: '2020-01' } }, CUR).state === 'checking');
  ok('lent が NULL（作り直していない）なら確認中', memberTarget({ ...base, quota: { ...base.quota, lent: null } }, CUR).state === 'checking');
  ok('coverage が unlimited なら確認中', memberTarget({ ...base, quota: { ...base.quota, coverage: 'unlimited' } }, CUR).state === 'checking');
  ok('Q11：契約が切れた月（uncovered）は数えない', memberTarget({ ...base, quota: { ...base.quota, coverage: 'uncovered' } }, CUR).state === 'none');
  ok('Q8：月額と回数券の両方は月額', memberTarget({ ...base, hasTicket: true, idealFreq: 2 }, CUR).kind === 'monthly');
  ok('Q2：休会は 0・paused', memberTarget({ ...base, status: '休会' }, CUR).state === 'paused');
  ok('回数券の理想の頻度が整数でなければ未記入（推測しない）', memberTarget({ status: '', quota: null, fresh: true, hasTicket: true, idealFreq: 2.5, ticketUsed: 0 }, CUR).state === 'freq_missing');
  const s = sumTargets([memberTarget({ ...base, quota: { ...base.quota, quota: 3, lent: 0, used: 6 } }, CUR), memberTarget({ ...base, quota: { ...base.quota, quota: 5, lent: 0, used: 0 } }, CUR)]);
  ok('Q12：未予約は会員ごとに頭打ちしてから足す（取りすぎで他の未予約が消えない）', s.unbooked === 5 && s.over === 3 && s.booked === 3, JSON.stringify(s));
  ok('単価：固定額（¥）と割合（%）', unitRewardOf([{ contentType: '通常', rewardRaw: '40', unitPrice: 5000, startDate: '', endDate: '' }], 'monthly', ['2026/12/01']).unit === 2000
    && unitRewardOf([{ contentType: 'チケット', rewardRaw: '¥3000', unitPrice: 8000, ticketPrice: 8000, startDate: '', endDate: '' }], 'ticket', ['2026/12/01']).unit === 3000);
}

// ================================================================ 理想の来店頻度は一度書いたら書き直すまで使う（オーナー 2026-12-25）＝入口から
{
  const DEL = d.prepare("DELETE FROM calc_contract_rows WHERE customer_id = 'C5'");
  const put = (list) => { DEL.run(); list.forEach((x, i) => { const r = row(x[0], '¥3000', 8000, 8000, x[3]); r[10] = x[1]; r[8] = x[2]; CR.run('C5#' + (50 + i), 'C5', 50 + i, JSON.stringify(r)); }); };
  const c5 = async () => ((await call('U_t1', 'n_mine')).target.rows || []).find((x) => x.customerId === 'C5') || {};
  const next = addMonths(CUR, 1).replace('-', '/') + '/01', cur = CUR.replace('-', '/') + '/01';
  put([['チケット', '2020/01/01', '2020/06/30', 3], ['チケット', cur, '2099/12/31', '']]);
  let r = await c5();
  ok('前の行の期限が切れ、新しい行が空欄 → 前の記入を使う', r.state === 'ok' && r.target === 3, JSON.stringify(r));
  put([['チケット', '2020/01/01', '2020/06/30', 3], ['チケット', cur, '2099/12/31', 6]]);
  r = await c5(); ok('新しい行に書き直した → 新しい記入', r.target === 6, JSON.stringify(r));
  put([['チケット', cur, '2099/12/31', 6], ['チケット', '2020/01/01', '2020/06/30', 3]]);
  r = await c5(); ok('行の並びでなく開始日で選ぶ', r.target === 6, JSON.stringify(r));
  put([['チケット', '2020/01/01', '2020/06/30', 3], ['チケット', next, '2099/12/31', 6]]);
  r = await c5(); ok('翌月に始まる行の記入は今月に使わない', r.target === 3, JSON.stringify(r));
  put([['レンタル', '2020/01/01', '2020/06/30', 2], ['レンタル', cur, '2099/12/31', '']]);
  r = await c5(); ok('レンタルの行の記入も使う', r.state === 'ok' && r.target === 2, JSON.stringify(r));
  put([['通常', '2020/01/01', '2020/06/30', 5], ['チケット', cur, '2099/12/31', '']]);
  r = await c5(); ok('月額の行の記入は使わない＝未記入', r.state === 'freq_missing', JSON.stringify(r));
  put([['チケット', '2020/01/01', '2020/06/30', 3], ['チケット', cur, '2099/12/31', '4回']]);
  r = await c5(); ok('読めない記入は前へ戻らず未記入に出す', r.state === 'freq_missing', JSON.stringify(r));
  put([['チケット', '2020/01/01', '2099/12/31', '']]);
  r = await c5(); ok('一度も書いていない → 未記入のまま', r.state === 'freq_missing', JSON.stringify(r));
}

// ================================================================ 本番の設定（既定オフ）
{
  const toml = readFileSync(join(HERE, '../wrangler.toml'), 'utf8');
  //   ★2026-12-17 NUMBERS_TARGET だけ on（オーナーだけ＝NUMBERS_TRAINER は書かないまま）
  ok('wrangler.toml：NUMBERS_TARGET は書くなら "on" の1行だけ', toml.split('\n').filter((l) => /^\s*NUMBERS_TARGET\s*=/.test(l)).every((l) => /^\s*NUMBERS_TARGET\s*=\s*"on"\s*$/.test(l)) && toml.split('\n').filter((l) => /^\s*NUMBERS_TARGET\s*=/.test(l)).length <= 1);
  const tl = toml.split('\n').filter((l) => /^\s*NUMBERS_TRAINER\s*=/.test(l));
  ok('wrangler.toml：NUMBERS_TRAINER は書くなら "on" の1行だけ（2026-12-18 トレーナー全員へ公開）', tl.length <= 1 && tl.every((l) => /^\s*NUMBERS_TRAINER\s*=\s*"on"\s*$/.test(l)));
}
console.log(`numbers-target: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
