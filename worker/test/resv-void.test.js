// 設計105 S3 T21・T22・T23・T24（の void の分）：/resv/void を index.js の fetch から本物の SQLite で通す
//   ★void は確定と同じ契約（TRUTH・REV・STATE・ALLOC・QUOTA）・FRESH は見ない・全部か無か・confirmed のときだけ
//   実行: node worker/test/resv-void.test.js
import { fresh, post, reserve, q, n1, snap, at, nm, NOW } from './_resv-s3-fixture.mjs';
import { RESV_RULES_VER } from '../src/routes/resv-confirm.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const mk = `${nm.y}-${String(nm.m).padStart(2, '0')}`;
const phase = (env, op) => JSON.parse(q(env, 'SELECT result_json FROM booking_ops WHERE op_id = ?', op)[0].result_json).phase;
const commitAll = (env) => env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed') WHERE json_extract(result_json, '$.phase') = 'confirmed'").run();

{
  const env = fresh();
  ok('T22-0 知らない op は NO_OP', (await post(env, '/resv/void', { opId: 'G0000000-0000-4000-8000-00000000ffff' })).code === 'NO_OP');
  ok('T22-0b 形の違う op_id は 400', (await post(env, '/resv/void', { opId: 'x' }))._status === 400);
  const before = snap(env);
  const body = reserve();
  const r1 = await post(env, '/resv/confirm', body);
  const rid = r1.reservations[0].reservationId;
  // ★鮮度が古くなっても void は通る（FRESH を見ない）
  env._db.exec("UPDATE customer_sync_version SET dirty_seq = 9 WHERE customer_id = 'M001'");
  const v1 = await post(env, '/resv/void', { opId: body.opId });
  ok('T22-1 ★confirmed の op を void：行は cancelled・引当は消え used は0・job は done（voided）・段は voided', v1.success && v1.code === 'VOIDED'
     && q(env, 'SELECT status FROM bookings WHERE reservation_id = ?', rid)[0].status === 'cancelled'
     && n1(env, "SELECT COUNT(*) FROM reservation_allocations WHERE customer_id = 'M001'") === 0
     && n1(env, 'SELECT used FROM monthly_quota WHERE customer_id = ? AND month_key = ?', 'M001', mk) === 0
     && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND status = 'done' AND last_code = 'voided'", body.opId) === 3
     && phase(env, body.opId) === 'voided', JSON.stringify(v1));
  ok('T22-1b 元の控え（作った行）は残る・request_hash は変えない', JSON.parse(q(env, 'SELECT result_json FROM booking_ops WHERE op_id = ?', body.opId)[0].result_json).prev.created[0] === rid
     && q(env, 'SELECT request_hash FROM booking_ops WHERE op_id = ?', body.opId)[0].request_hash.length === 64);
  void before;
  const s1 = snap(env);
  const v2 = await post(env, '/resv/void', { opId: body.opId });
  ok('T22-2 void の再送は VOIDED（冪等）・何も書かない', v2.success && v2.code === 'VOIDED' && v2.replay === true && snap(env) === s1);
  const r2 = await post(env, '/resv/confirm', body);
  ok('T21-2 ★void の後に同じ op の確定が再送されても VOIDED・何も書かない', r2.code === 'VOIDED' && snap(env) === s1, JSON.stringify(r2));
  env._db.exec("UPDATE customer_sync_version SET dirty_seq = 5 WHERE customer_id = 'M001'");
  // 次の確定は通る（voided は PENDING に数えない）
  const r3 = await post(env, '/resv/confirm', reserve({ startAt: at(5) }));
  ok('T22-3 void の後は同じ枠をまた取れる（PENDING に数えない・重なりは cancelled を見ない）', r3.success === true, JSON.stringify(r3));
  commitAll(env);
  const s2 = snap(env);
  const v3 = await post(env, '/resv/void', { opId: r3.opId });
  ok('T23-3 ★committed の後の void は STATE_CONFLICT・何も書かない', v3.code === 'STATE_CONFLICT' && snap(env) === s2, JSON.stringify(v3));
  await post(env, '/resv/op', { opId: 'G0000000-0000-4000-8000-00000000eeee', settle: true });
  ok('T23-4 墓標の void は STATE_CONFLICT', (await post(env, '/resv/void', { opId: 'G0000000-0000-4000-8000-00000000eeee' })).code === 'STATE_CONFLICT');
}
{
  // reserve_many の void：全部の行が戻る／1行でも op の書いたままでなければ全部戻さない
  const env = fresh();
  const many = { op: 'reserve_many', opId: 'A' + nm.y + 'M001vv01', actor: 'system', customerId: 'M001', rulesVer: RESV_RULES_VER,
    items: [6, 13].map((d) => ({ trainerId: 'B', startAt: at(d, 10), sessionMin: 60, bookType: '通常', attendeeCount: 1, channel: 'recurring' })) };
  const r = await post(env, '/resv/confirm', many);
  const rids = r.reservations.map((x) => x.reservationId);
  env._db.prepare("UPDATE bookings SET write_token = 'other' WHERE reservation_id = ?").run(rids[1]);
  const s0 = snap(env);
  const v = await post(env, '/resv/void', { opId: many.opId });
  ok('T24-2 ★1行だけ op の書いたままでなければ全部戻さない（STATE_CONFLICT）', v.code === 'STATE_CONFLICT' && v.guard === 'STATE' && snap(env) === s0
     && n1(env, "SELECT COUNT(*) FROM bookings WHERE status = 'booked'") === 2, JSON.stringify(v));
  env._db.prepare('UPDATE bookings SET write_token = ? WHERE reservation_id = ?').run(many.opId, rids[1]);
  const v2 = await post(env, '/resv/void', { opId: many.opId });
  ok('T23-5 ★reserve_many の void で全部の行が戻る', v2.success && n1(env, "SELECT COUNT(*) FROM bookings WHERE status = 'cancelled'") === 2
     && n1(env, "SELECT COUNT(*) FROM reservation_allocations WHERE customer_id = 'M001'") === 0, JSON.stringify(v2));
}
{
  // 振替権の使用が戻る・版の割り込み
  const env = fresh();
  env._db.prepare("INSERT INTO booking_transfer_credits (credit_id, customer_id, granted_at, expires_at, used_at, used_by_rid, source_reservation_id, note, origin, import_run) VALUES ('TC1', 'M001', ?, ?, NULL, NULL, 'Lx', '', 'sheet', NULL)")
    .run(NOW - 86400000, NOW + 3 * 86400000);
  const body = reserve({ channel: 'transfer', bookType: '振替' });
  await post(env, '/resv/confirm', body);
  let bumps = 1;
  env._hook = (sql, args) => {
    if (bumps > 0 && /INSERT INTO booking_guard \(truth\)/.test(sql)) { bumps--; return [['UPDATE booking_member_rev SET rev = rev + 1 WHERE customer_id = ?', ['M001']], [sql, args]]; }
    return null;
  };
  const v = await post(env, '/resv/void', { opId: body.opId });
  env._hook = null;
  ok('T22-4 ★版が動いても読み直して1回だけやり直す・振替権の使用が戻る', v.success === true
     && q(env, "SELECT used_at, used_by_rid FROM booking_transfer_credits WHERE credit_id = 'TC1'").map((x) => String(x.used_at) + x.used_by_rid).join() === 'nullnull', JSON.stringify(v));
  // truth が戻されていれば void もしない
  const body2 = reserve({ startAt: at(8) });
  await post(env, '/resv/confirm', body2);
  env._db.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const s0 = snap(env);
  ok('T22-5 truth が ledger なら void も NOT_READY・何も書かない', (await post(env, '/resv/void', { opId: body2.opId })).code === 'NOT_READY' && snap(env) === s0);
  env._db.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
  // void の batch の途中で段が committed に変わる（拾い役の commit が先に通った）→ STATE で戻る
  env._hook = (sql, args) => (/INSERT INTO booking_guard \(truth\)/.test(sql)
    ? [["UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed') WHERE op_id = ?", [body2.opId]], [sql, args]] : null);
  const v3 = await post(env, '/resv/void', { opId: body2.opId });
  env._hook = null;
  ok('T24-1 ★void の途中で先に commit されたら STATE_CONFLICT・予約は生きたまま', v3.code === 'STATE_CONFLICT'
     && n1(env, "SELECT COUNT(*) FROM bookings WHERE write_token = ? AND status = 'booked'", body2.opId) === 1, JSON.stringify(v3));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 /resv/void 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
