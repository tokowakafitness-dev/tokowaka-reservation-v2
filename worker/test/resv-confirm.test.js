// 設計105 S3 T7・T3b・T13・T14・T15・T16（の reserve・reserve_many の分）：/resv/confirm を index.js の fetch から本物の SQLite で通す
//   ★見張りは本物の SQLite の名前つき CHECK で効く（D1 の身代わりは制約を再現しない・MODEL §8）
//   ★会員・トレーナーの ID は架空の値だけ
//   実行: node worker/test/resv-confirm.test.js
import { makeEnv } from './karte-sqlite-env.mjs';
import worker from '../src/index.js';
import { RESV_RULES_VER, rebuildRange, kindOf, checkNewAllocs, normalizeReserve } from '../src/routes/resv-confirm.js';
import { allocExpect } from '../src/lib/booking-guard.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

const COLS = { name: 1, type: 2, course: 5, freq: 8, ticket: 6, start: 10, end: 11, carry: -1, carryCap: 20, phone: 15, method: 16, trainer: 3,
               custId: -1, ticketPrice: 19, packId: -1, normalPrice: 17 };
const jst = (y, m, d, h = 12, mi = 0) => Date.UTC(y, m - 1, d, h - 9, mi);
function crow(o) {
  const r = new Array(23).fill('');
  r[COLS.name] = 'X'; r[COLS.type] = o.type || '通常'; r[COLS.method] = o.method || '月額';
  if (o.freq != null) r[COLS.freq] = o.freq;
  if (o.ticket != null) r[COLS.ticket] = o.ticket;
  return r;
}
const NOW = Date.now();
// 来月（JST）の d 日 h 時
const nm = (() => { const d = new Date(NOW + 9 * 3600000); let y = d.getUTCFullYear(), m = d.getUTCMonth() + 2; if (m > 12) { m = 1; y++; } return { y, m }; })();
const at = (d, h = 12, mi = 0) => jst(nm.y, nm.m, d, h, mi);
const thisMonth = (() => { const d = new Date(NOW + 9 * 3600000); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); })();

function fresh() {
  const env = makeEnv(); env.SHARED_SECRET = 's';
  const db = env._db;
  db.prepare("INSERT INTO calc_meta (key, payload) VALUES ('contract_cols', ?)").run(JSON.stringify({ cols: COLS, headers: [] }));
  const contract = (cid, row) => db.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?,?,?,?,?,?)')
    .run(cid + '#0', cid, 2, JSON.stringify(row), jst(nm.y, nm.m, 1, 0), null);
  contract('M001', crow({ freq: 4 }));                                         // 月額 4回（来月から）
  contract('M002', crow({ freq: 4 }));
  db.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?,?,?,?,?,?)')
    .run('M003#0', 'M003', 2, JSON.stringify(crow({ method: 'チケット', type: 'ペア', ticket: 10 })), jst(nm.y, nm.m, 1, 0), jst(nm.y + 1, nm.m, 1, 0));
  for (const cid of ['M001', 'M002', 'M003']) {
    db.prepare('INSERT INTO member_opening (customer_id, payload, synced_at) VALUES (?, ?, ?)').run(cid, JSON.stringify({ recordsFrom: thisMonth }), NOW);
    db.prepare(`INSERT INTO customer_sync_version (customer_id, source_version, built_version, dirty_seq, built_covers_seq, built_rev)
      VALUES (?, 3, 3, 5, 5, 1)`).run(cid);
  }
  for (const k of ['calcContracts', 'calcReservations', 'opening']) db.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1)').run(k, NOW);
  db.exec("UPDATE booking_meta SET truth = 'd1', changed_at = 1 WHERE id = 1");
  return env;
}
async function post(env, path, body, secret = 's') {
  const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { 'X-Ingest-Secret': secret }, body: JSON.stringify(body) }), env, {});
  const j = await res.json();
  return Object.assign({ _status: res.status }, j);
}
let opSeq = 0;
const newOp = () => 'G0000000-0000-4000-8000-' + String(++opSeq).padStart(12, '0');
function reserve(o = {}) {
  return Object.assign({ op: 'reserve', opId: newOp(), actor: 'customer', customerId: 'M001', rulesVer: RESV_RULES_VER,
    trainerId: 'B', startAt: at(5), sessionMin: 60, bookType: '通常', attendeeCount: 1, channel: 'line' }, o);
}
const q = (env, sql, ...a) => env._db.prepare(sql).all(...a).map((r) => Object.assign({}, r));
const n1 = (env, sql, ...a) => Number(Object.values(env._db.prepare(sql).get(...a))[0]);
const snap = (env) => ['bookings', 'booking_ops', 'booking_outbox', 'reservation_allocations', 'monthly_quota', 'booking_transfer_credits']
  .map((t) => n1(env, `SELECT COUNT(*) FROM ${t}`)).join(',') + '|' + n1(env, 'SELECT IFNULL(SUM(used),0) FROM monthly_quota')
  + '|' + n1(env, 'SELECT rev FROM booking_member_rev WHERE customer_id = ? UNION ALL SELECT -1 LIMIT 1', 'M001');

// ---------- 純粋な部品 ----------
ok('P-1 範囲：記録開始月〜当月+2・先の予約まで広げる・記録開始月が無ければ null',
   JSON.stringify(rebuildRange({ recordsFrom: '2026-09' }, [], jst(2026, 12, 17))) === '{"from":"2026-09","to":"2027-02"}'
   && rebuildRange({ recordsFrom: '2026-09' }, [{ start_at: jst(2027, 6, 1) }], jst(2026, 12, 17)).to === '2027-06'
   && rebuildRange({}, [], NOW) === null);
ok('P-2 種類：体験＞振替＞通常（取り込みと同じ）', kindOf('体験', 'transfer') === 'trial' && kindOf('振替', 'transfer') === 'transfer' && kindOf('通常', 'line') === 'normal');
ok('P-3 引当の無い残数の予約は NO_REMAIN・ペアの食い違いは diff', (() => {
  const rows = [{ alloc_key: 'a', consumes_quota: 1, book_type: '通常', kind: 'normal' }, { alloc_key: 'b', consumes_quota: 1, book_type: 'ペア', kind: 'normal' }];
  const c = checkNewAllocs(rows, { rows: [{ reservationId: 'b', source: 'ticket', packId: 'p', units: 1 }] });
  return c.noRemain.join() === '0' && c.diff.join() === '1' && !c.ok;
})());
ok('P-4 入力の検査：過去・長さ・人数・オンライン', normalizeReserve(reserve({ startAt: NOW - 1 }), NOW).code === 'BAD_START'
   && normalizeReserve(reserve({ sessionMin: 45 }), NOW).code === 'BAD_LENGTH' && normalizeReserve(reserve({ attendeeCount: 3 }), NOW).code === 'BAD_ATTENDEE'
   && normalizeReserve(reserve({ bookType: 'オンライン' }), NOW).code === 'BAD_BOOK_TYPE');
ok('P-5 期待の値：引当が計算できていなければ null（書かない）', allocExpect({ built: { monthly: [], packs: [] }, al: { computed: false, rows: [] } }, { from: 'a', to: 'b' }) === null);

// ---------- 入口から ----------
{
  const env = fresh();
  env._db.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const s0 = snap(env);
  const r = await post(env, '/resv/confirm', reserve());
  ok('T7-1 truth=ledger なら NOT_READY・何も書かない', r.code === 'NOT_READY' && snap(env) === s0, JSON.stringify(r));
  env._db.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
  ok('T7-1b 合言葉が違えば 403', (await post(env, '/resv/confirm', reserve(), 'x'))._status === 403);
  ok('T21-6 規則の版が違えば RULES_MISMATCH・何も書かない', (await post(env, '/resv/confirm', reserve({ rulesVer: 99 }))).code === 'RULES_MISMATCH' && snap(env) === s0);

  const body = reserve();
  const r1 = await post(env, '/resv/confirm', body);
  ok('T7-2 予約が通る（OK・confirmed）', r1.success && r1.code === 'OK' && r1.phase === 'confirmed' && r1.reservations.length === 1, JSON.stringify(r1));
  const rid = r1.reservations && r1.reservations[0].reservationId;
  const b = q(env, 'SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
  ok('T7-3 予約の行：worker・booked・paid・write_token＝op・alloc_key＝session・60分', b && b.origin === 'worker' && b.status === 'booked' && b.payment_status === 'paid'
     && b.write_token === body.opId && b.alloc_key === b.session_id && b.end_at - b.start_at === 3600000 && b.session_min === 60 && b.consumes_quota === 1
     && /^W\d{14}_B_[0-9a-f]{8}$/.test(rid), JSON.stringify(b));
  ok('T3b-1 ★引当が割当器の答え（月額・その月）・トリガーの used が1', q(env, 'SELECT source, month_key, units FROM reservation_allocations WHERE reservation_id = ?', b.session_id)
     .map((a) => a.source + a.month_key + a.units).join() === 'monthly' + `${nm.y}-${String(nm.m).padStart(2, '0')}` + '1'
     && n1(env, 'SELECT used FROM monthly_quota WHERE customer_id = ? AND month_key = ?', 'M001', `${nm.y}-${String(nm.m).padStart(2, '0')}`) === 1);
  const sv = q(env, 'SELECT * FROM customer_sync_version WHERE customer_id = ?', 'M001')[0];
  ok('T7-4 ★世代：source は進めない・built は同じ世代のまま・行数を書く・covers は変えない', sv.source_version === 3 && sv.built_version === 3
     && sv.built_quota_rows === n1(env, 'SELECT COUNT(*) FROM monthly_quota WHERE customer_id = ? AND built_version = 3', 'M001') && sv.built_covers_seq === 5 && sv.built_rev === 2, JSON.stringify(sv));
  const op = q(env, 'SELECT * FROM booking_ops WHERE op_id = ?', body.opId)[0];
  ok('T7-5 booking_ops：phase confirmed・primary_rid・控え', op && JSON.parse(op.result_json).phase === 'confirmed' && op.primary_rid === rid
     && JSON.parse(op.result_json).prev.created[0] === rid && op.customer_id === 'M001');
  const jobs = q(env, 'SELECT * FROM booking_outbox WHERE op_id = ? ORDER BY n', body.opId);
  ok('T7-6 outbox：3つ・running・token＝op:sync・job_id＝op:rid:kind・payload は ID だけ', jobs.length === 3 && jobs.every((j) => j.status === 'running'
     && j.lease_token === body.opId + ':sync' && j.job_id === body.opId + ':' + rid + ':' + j.kind && !/M001/.test(j.payload_json))
     && jobs.map((j) => j.kind).join() === 'cal_b1,cal_trainer,ledger');
  ok('T7-6b 版が1つ進む', n1(env, 'SELECT rev FROM booking_member_rev WHERE customer_id = ?', 'M001') === 1);
  ok('T14-2 ★応答に顧客ID・氏名が無い', !/M001/.test(JSON.stringify(r1)));

  const s1 = snap(env);
  const r2 = await post(env, '/resv/confirm', body);
  ok('T16-1 ★同じ op・同じ中身の再送は元の結果（同じ予約ID）・何も書かない', r2.success && r2.replay === true && r2.reservations[0].reservationId === rid && snap(env) === s1, JSON.stringify(r2));
  const r3 = await post(env, '/resv/confirm', Object.assign({}, body, { startAt: at(6) }));
  ok('T16-2 ★同じ op・違う中身は OP_REUSED・何も書かない', r3.code === 'OP_REUSED' && snap(env) === s1);

  const r4 = await post(env, '/resv/confirm', reserve({ startAt: at(7) }));
  ok('T25-1 ★確認中（confirmed）の op がある会員の次の確定は PREVIOUS_PENDING・何も書かない', r4.code === 'PREVIOUS_PENDING' && snap(env) === s1, JSON.stringify(r4));
  const r4b = await post(env, '/resv/confirm', reserve({ startAt: at(7), actor: 'trainer', channel: 'proxy' }));
  ok('T25-1b 代行（別の actor）でも PREVIOUS_PENDING', r4b.code === 'PREVIOUS_PENDING');
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'needs_owner') WHERE op_id = ?").run(body.opId);
  ok('T26-1 needs_owner の間も PREVIOUS_PENDING', (await post(env, '/resv/confirm', reserve({ startAt: at(7) }))).code === 'PREVIOUS_PENDING');
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed') WHERE op_id = ?").run(body.opId);
  const r5 = await post(env, '/resv/confirm', reserve({ startAt: at(7) }));
  ok('T25-2 committed になれば次の確定が通る', r5.success === true, JSON.stringify(r5));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();

  // 残数：月4回（来月）。ここまで2回
  const r6 = await post(env, '/resv/confirm', reserve({ startAt: at(9) }));
  const r7 = await post(env, '/resv/confirm', (() => { env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run(); return reserve({ startAt: at(11) }); })());
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  const s2 = snap(env);
  const r8 = await post(env, '/resv/confirm', reserve({ startAt: at(13) }));
  ok('T7-7 ★5回目は NO_REMAIN・何も書かない', r6.success && r7.success && r8.code === 'NO_REMAIN' && snap(env) === s2, JSON.stringify([r6.code, r7.code, r8]));

  // 重なり：別の会員が同じ時刻
  const r9 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: at(5, 12, 30) }));
  ok('T7-8 ★施設の重なりは SLOT_TAKEN（FACILITY）・何も書かない', r9.code === 'SLOT_TAKEN' && r9.guard === 'FACILITY' && snap(env) === s2, JSON.stringify(r9));
  // ライト（30分）：12:00〜12:30 の後の 12:30 は重ならない
  const r10 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: at(20), sessionMin: 30 }));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  const r11 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: at(20, 12, 30), sessionMin: 30 }));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  const r12 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: at(20, 12, 15), sessionMin: 30, trainerId: 'C' }));
  ok('T13-1 ★ライト30分：end_at が30分・直後の30分は通る・途中に重なる30分は SLOT_TAKEN', r10.success && r11.success && r12.code === 'SLOT_TAKEN'
     && n1(env, 'SELECT end_at - start_at FROM bookings WHERE reservation_id = ?', r10.reservations[0].reservationId) === 1800000, JSON.stringify([r10.code, r11.code, r12.code]));
  const r13 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: at(20, 13, 0), sessionMin: 60, trainerId: 'B' }));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  ok('T13-2 隣り合う枠は通る', r13.success === true, JSON.stringify(r13));
}
{
  // 鮮度・計算できない・範囲
  const env = fresh();
  env._db.exec("UPDATE customer_sync_version SET dirty_seq = 9 WHERE customer_id = 'M001'");
  const s0 = snap(env);
  const r = await post(env, '/resv/confirm', reserve());
  ok('T7-9 ★写しの印が覆われていなければ NOT_FRESH（FRESH の見張り）・何も書かない', r.code === 'NOT_FRESH' && r.guard === 'FRESH' && snap(env) === s0, JSON.stringify(r));
  env._db.exec("UPDATE customer_sync_version SET dirty_seq = 5, built_version = 0 WHERE customer_id = 'M001'");
  ok('T7-9b 作り直しが済んでいなければ NOT_FRESH', (await post(env, '/resv/confirm', reserve())).code === 'NOT_FRESH' && snap(env) === s0);
  env._db.exec("UPDATE customer_sync_version SET built_version = 3 WHERE customer_id = 'M001'");
  env._db.exec("UPDATE member_opening SET payload = '{}' WHERE customer_id = 'M001'");
  ok('T7-10 記録開始月が無ければ NOT_READY（範囲が決まらない）', (await post(env, '/resv/confirm', reserve())).code === 'NOT_READY' && snap(env) === s0);
  env._db.prepare("UPDATE member_opening SET payload = ? WHERE customer_id = 'M001'").run(JSON.stringify({ recordsFrom: thisMonth }));
  env._db.prepare("UPDATE sync_state SET synced_at = ? WHERE key = 'calcContracts'").run(NOW - 3 * 3600000);
  ok('T7-10b 契約の入力が古ければ NOT_READY', (await post(env, '/resv/confirm', reserve())).code === 'NOT_READY' && snap(env) === s0);
  env._db.prepare("UPDATE sync_state SET synced_at = ? WHERE key = 'calcContracts'").run(NOW);

  // 版：batch の最初の文の直前に、別の要求が版を進める（1回だけ）→ 読み直して1回だけやり直す
  let bumps = 1;
  env._hook = (sql, args) => {
    if (bumps > 0 && /INSERT INTO booking_guard \(truth\)/.test(sql)) { bumps--; return [['UPDATE booking_member_rev SET rev = rev + 1 WHERE customer_id = ?', ['M001']], [sql, args]]; }
    return null;
  };
  env._db.exec("INSERT INTO booking_member_rev (customer_id, rev, updated_at) VALUES ('M001', 0, 1)");
  const r2 = await post(env, '/resv/confirm', reserve());
  //   ★割り込んだ +1 は戻った batch と一緒に消える（身代わりの割り込みは同じトランザクションの中）＝やり直しの後の版は 1
  ok('T7-11 ★版が動いたら読み直して1回だけやり直す（通る）', r2.success === true && n1(env, "SELECT rev FROM booking_member_rev WHERE customer_id = 'M001'") === 1, JSON.stringify(r2));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  bumps = 99;
  const s1 = snap(env);
  const r3 = await post(env, '/resv/confirm', reserve({ startAt: at(8) }));
  ok('T7-11b ★毎回動けば REV_CONFLICT・何も書かない', r3.code === 'REV_CONFLICT' && n1(env, 'SELECT COUNT(*) FROM bookings') === 1, JSON.stringify(r3));
  env._hook = null;
  void s1;

  // 引当の見張り：used がずれている（トリガー以外で書かれた）→ 期待と違う → INTERNAL_MISMATCH
  const mk = `${nm.y}-${String(nm.m).padStart(2, '0')}`;
  env._db.prepare('UPDATE monthly_quota SET used = used + 1 WHERE customer_id = ? AND month_key = ?').run('M001', mk);
  const s2 = snap(env);
  const r4 = await post(env, '/resv/confirm', reserve({ startAt: at(8) }));
  ok('T15-1 ★used が期待と違えば QUOTA の見張りで INTERNAL_MISMATCH・何も書かない', r4.code === 'INTERNAL_MISMATCH' && r4.guard === 'QUOTA' && snap(env) === s2, JSON.stringify(r4));
  env._db.prepare('UPDATE monthly_quota SET used = used - 1 WHERE customer_id = ? AND month_key = ?').run('M001', mk);
  // 前の回の引当が残らない：予約の無い引当（範囲の中）は全部の入れ替えで消え、used もトリガーで戻る
  env._db.prepare("INSERT INTO reservation_allocations (reservation_id, customer_id, source, month_key, pack_id, units, resv_month, decided_at) VALUES ('ghost', 'M001', 'monthly', ?, NULL, 1, ?, 1)")
    .run(mk, mk);
  const r5 = await post(env, '/resv/confirm', reserve({ startAt: at(8) }));
  ok('T3b-2 ★前の引当（相手の無い行）が残らない・used は引当の数と同じ', r5.success === true && n1(env, "SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = 'ghost'") === 0
     && n1(env, 'SELECT used FROM monthly_quota WHERE customer_id = ? AND month_key = ?', 'M001', mk) === n1(env, "SELECT COUNT(*) FROM reservation_allocations WHERE customer_id = 'M001' AND month_key = ?", mk), JSON.stringify(r5));
}
{
  // 世代の使い回し：前の回に同じ世代で作った行（今回の範囲に無い月）の印は外れる＝行数の検査と合う
  const env = fresh();
  env._db.prepare("INSERT INTO monthly_quota (customer_id, month_key, quota, used, updated_at, built_version) VALUES ('M001', '2025-01', 4, 0, 1, 3)").run();
  const r = await post(env, '/resv/confirm', reserve());
  const sv = q(env, "SELECT built_quota_rows FROM customer_sync_version WHERE customer_id = 'M001'")[0];
  ok('T7-16 ★同じ世代を使い直しても、範囲の外の古い行の印は外れ、世代の行数＝書いた行数', r.success === true
     && q(env, "SELECT built_version FROM monthly_quota WHERE customer_id = 'M001' AND month_key = '2025-01'")[0].built_version === null
     && sv.built_quota_rows === n1(env, "SELECT COUNT(*) FROM monthly_quota WHERE customer_id = 'M001' AND built_version = 3"), JSON.stringify([r.code, sv]));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  // 引当の INSERT が1つ落ちた（書けなかった）→ 引当の集合の見張り（ALLOC）が先に戻す
  env._hook = (sql) => (/^\s*INSERT INTO reservation_allocations/.test(sql) ? [] : null);
  const s0 = snap(env);
  const r2 = await post(env, '/resv/confirm', reserve({ startAt: at(9) }));
  env._hook = null;
  ok('T3b-3 ★引当が割当器の答えと違えば ALLOC の見張りで INTERNAL_MISMATCH・何も書かない', r2.code === 'INTERNAL_MISMATCH' && r2.guard === 'ALLOC' && snap(env) === s0, JSON.stringify(r2));
  // truth：読んだ後・batch の前に戻された → 頭の見張り TRUTH で戻る
  env._hook = (sql, args) => (/INSERT INTO booking_guard \(truth\)/.test(sql) ? [["UPDATE booking_meta SET truth = 'ledger' WHERE id = 1", []], [sql, args]] : null);
  const r2b = await post(env, '/resv/confirm', reserve({ startAt: at(9) }));
  env._hook = null;
  ok('T7-1c ★読んだ後に truth が ledger に戻れば TRUTH の見張りで NOT_READY・何も書かない', r2b.code === 'NOT_READY' && r2b.guard === 'TRUTH' && snap(env) === s0, JSON.stringify(r2b));
  // 振替権：読んだ後・batch の前に別の操作が使った → 上書きせず STATE で戻す
  env._db.prepare("INSERT INTO booking_transfer_credits (credit_id, customer_id, granted_at, expires_at, used_at, used_by_rid, source_reservation_id, note, origin, import_run) VALUES ('TC9', 'M001', ?, ?, NULL, NULL, 'Lz', '', 'sheet', NULL)")
    .run(NOW - 86400000, NOW + 3 * 86400000);
  env._hook = (sql, args) => (/INSERT INTO booking_guard \(truth\)/.test(sql)
    ? [["UPDATE booking_transfer_credits SET used_at = 1, used_by_rid = 'other' WHERE credit_id = 'TC9'", []], [sql, args]] : null);
  const r3 = await post(env, '/resv/confirm', reserve({ startAt: at(10), channel: 'transfer', bookType: '振替' }));
  env._hook = null;
  ok('T18-2 ★振替権が先に使われていれば上書きせず STATE_CONFLICT・何も書かない', r3.code === 'STATE_CONFLICT' && r3.guard === 'STATE'
     && n1(env, "SELECT COUNT(*) FROM bookings WHERE kind = 'transfer'") === 0, JSON.stringify(r3));
}
{
  // 墓標が先：確定は OP_REUSED・何も書かない（T8 の入口から）
  const env = fresh();
  const body = reserve();
  await post(env, '/resv/op', { opId: body.opId, settle: true });
  const s0 = snap(env);
  const r = await post(env, '/resv/confirm', body);
  ok('T16-3 ★墓標の後の確定は OP_REUSED・何も書かない', r.code === 'OP_REUSED' && snap(env) === s0, JSON.stringify(r));
  // 確定の batch の途中で墓標が入る（入口の読みの後）→ 主キーで戻り、読み直して OP_REUSED
  const body2 = reserve({ startAt: at(6) });
  env._hook = (sql, args) => {
    if (/INSERT INTO booking_guard \(truth\)/.test(sql)) {
      return [["INSERT OR IGNORE INTO booking_ops (op_id, op_kind, actor, customer_id, primary_rid, request_hash, result_json, created_at) VALUES (?, 'settle', 'customer', NULL, '', 'settle', '{\"phase\":\"settled\"}', 1)", [body2.opId]], [sql, args]];
    }
    return null;
  };
  const r2 = await post(env, '/resv/confirm', body2);
  env._hook = null;
  ok('T16-4 ★確定の batch の途中で墓標が入れば、主キーで戻り OP_REUSED・予約は書かない', r2.code === 'OP_REUSED'
     && n1(env, 'SELECT COUNT(*) FROM bookings') === 0 && n1(env, 'SELECT COUNT(*) FROM booking_outbox') === 0, JSON.stringify(r2));
}
{
  // 振替・まとめて・ペア
  const env = fresh();
  const s0 = snap(env);
  const r = await post(env, '/resv/confirm', reserve({ channel: 'transfer', bookType: '振替' }));
  ok('T7-12 振替権が D1 に無ければ NO_TRANSFER_CREDIT・何も書かない', r.code === 'NO_TRANSFER_CREDIT' && snap(env) === s0, JSON.stringify(r));
  env._db.prepare("INSERT INTO booking_transfer_credits (credit_id, customer_id, granted_at, expires_at, used_at, used_by_rid, source_reservation_id, note, origin, import_run) VALUES ('TC1', 'M001', ?, ?, NULL, NULL, 'Lx', '', 'sheet', NULL)")
    .run(NOW - 86400000, NOW + 3 * 86400000);
  env._db.prepare("INSERT INTO booking_transfer_credits (credit_id, customer_id, granted_at, expires_at, used_at, used_by_rid, source_reservation_id, note, origin, import_run) VALUES ('TC0', 'M001', ?, ?, NULL, NULL, 'Ly', '', 'sheet', NULL)")
    .run(NOW - 9 * 86400000, NOW - 86400000);   // 失効
  const r2 = await post(env, '/resv/confirm', reserve({ channel: 'transfer', bookType: '振替' }));
  const rid = r2.reservations && r2.reservations[0].reservationId;
  const b = rid && q(env, 'SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
  ok('T7-13 ★振替：最短失効の有効な権利を同じ batch で used・kind transfer・残数を使わない・引当は transfer', r2.success && b.kind === 'transfer' && b.consumes_quota === 0
     && b.payment_flag === '振替5500(手動請求)' && q(env, "SELECT used_by_rid FROM booking_transfer_credits WHERE credit_id = 'TC1'")[0].used_by_rid === rid
     && q(env, "SELECT used_at FROM booking_transfer_credits WHERE credit_id = 'TC0'")[0].used_at === null
     && q(env, 'SELECT source FROM reservation_allocations WHERE reservation_id = ?', b.session_id)[0].source === 'transfer'
     && n1(env, 'SELECT COUNT(*) FROM booking_outbox WHERE kind = ?', 'transfer_credit') === 1, JSON.stringify(r2));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();

  const many = { op: 'reserve_many', opId: 'A' + nm.y + String(nm.m).padStart(2, '0') + 'M001xx', actor: 'system', customerId: 'M001', rulesVer: RESV_RULES_VER,
    items: [6, 13, 20].map((d) => ({ trainerId: 'B', startAt: at(d, 10), sessionMin: 60, bookType: '通常', attendeeCount: 1, channel: 'recurring' })) };
  const r3 = await post(env, '/resv/confirm', many);
  const ops = q(env, 'SELECT * FROM booking_ops WHERE op_id = ?', many.opId);
  ok('T7-14 ★reserve_many：1つの op・3行は同じ write_token・job は行ごとに3つ・引当は3つ', r3.success && r3.reservations.length === 3 && ops.length === 1
     && n1(env, 'SELECT COUNT(*) FROM bookings WHERE write_token = ?', many.opId) === 3 && n1(env, 'SELECT COUNT(*) FROM booking_outbox WHERE op_id = ?', many.opId) === 9
     && n1(env, "SELECT COUNT(*) FROM reservation_allocations WHERE customer_id = 'M001' AND source = 'monthly'") === 3, JSON.stringify(r3));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  const s1 = snap(env);
  const many2 = Object.assign({}, many, { opId: 'A' + nm.y + 'M001yy', items: [27, 28].map((d) => ({ trainerId: 'B', startAt: at(d, 10), sessionMin: 60, bookType: '通常', attendeeCount: 1, channel: 'recurring' })) });
  const r4 = await post(env, '/resv/confirm', many2);
  ok('T7-15 ★reserve_many で1件でも残数が無ければ全部書かない・どれかを返す（4回のうち3回使用＝2件目が NO_REMAIN）', r4.code === 'NO_REMAIN' && JSON.stringify(r4.items) === '[1]' && snap(env) === s1, JSON.stringify(r4));

  const r5 = await post(env, '/resv/confirm', reserve({ customerId: 'M003', bookType: 'ペア', attendeeCount: 2, startAt: at(15) }));
  const a5 = r5.reservations && q(env, 'SELECT source, units, pack_id FROM reservation_allocations WHERE reservation_id = ?', r5.reservations[0].sessionId)[0];
  ok('T29-1 ペア：book_type ペア・2名 → 引当は pair・2枚・パックの used が2', r5.success && a5 && a5.source === 'pair' && a5.units === 2
     && n1(env, 'SELECT used FROM ticket_packs WHERE pack_id = ?', a5.pack_id) === 2, JSON.stringify(r5));
  env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed')").run();
  const r6 = await post(env, '/resv/confirm', reserve({ customerId: 'M003', bookType: '通常', attendeeCount: 1, startAt: at(16) }));
  //   割当器はペアかを book_type の「ペア」で決める＝通常の1名はペアのパックを使わず NO_REMAIN（食い違いの形は P-3 で固定）
  ok('T29-2 ペアのパックしか無い会員の通常の1名は NO_REMAIN（ペアのパックへ化けない）', r6.code === 'NO_REMAIN', JSON.stringify(r6));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 /resv/confirm（reserve・reserve_many）検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
