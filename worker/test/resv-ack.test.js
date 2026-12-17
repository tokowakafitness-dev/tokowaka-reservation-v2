// 設計105 S3 T21・T24・T25（の ack の分）：/resv/ack を index.js の fetch から本物の SQLite で通す
//   ★全部か無か：token が1つでも違えば job の状態も段も1つも変えない／void の後の古い ack は何も変えない
//   実行: node worker/test/resv-ack.test.js
import { fresh, post, reserve, q, n1, snap, at } from './_resv-s3-fixture.mjs';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const phase = (env, op) => JSON.parse(q(env, 'SELECT result_json FROM booking_ops WHERE op_id = ?', op)[0].result_json).phase;
const st = (env, op) => q(env, 'SELECT status FROM booking_outbox WHERE op_id = ? ORDER BY n', op).map((x) => x.status).join();

{
  const env = fresh();
  const body = reserve();
  const r = await post(env, '/resv/confirm', body);
  const jobs = r.jobs.map((j) => ({ jobId: j.jobId, leaseToken: r.leaseToken }));
  const s0 = snap(env) + st(env, body.opId);
  const bad = await post(env, '/resv/ack', { opId: body.opId, commit: true, done: [jobs[0], { jobId: jobs[1].jobId, leaseToken: 'old-token-x' }, jobs[2]] });
  ok('T25-4 ★token が1つでも違えば job も段も1つも変えない', bad.code === 'STATE_CONFLICT' && snap(env) + st(env, body.opId) === s0 && phase(env, body.opId) === 'confirmed', JSON.stringify(bad));
  const a1 = await post(env, '/resv/ack', { opId: body.opId, commit: true, done: jobs,
    events: [{ reservationId: r.reservations[0].reservationId, b1EventId: 'ev-b1-0001@google.com', trainerEventId: 'ev-tr-0001@google.com' }] });
  const b = q(env, 'SELECT b1_event_id, trainer_event_id FROM bookings WHERE reservation_id = ?', r.reservations[0].reservationId)[0];
  ok('T21-3 ack：全部 done・段は committed・予定の ID はその op の行に入る', a1.success && st(env, body.opId) === 'done,done,done' && phase(env, body.opId) === 'committed'
     && b.b1_event_id === 'ev-b1-0001@google.com' && b.trainer_event_id === 'ev-tr-0001@google.com', JSON.stringify(a1));
  ok('T21-3b ack の再送は同じ結果（冪等）', (await post(env, '/resv/ack', { opId: body.opId, commit: true, done: jobs })).success === true);
  ok('T23-2 committed の op は照会で done', (await post(env, '/resv/op', { opId: body.opId })).state === 'done');
  // 別の op の job を混ぜた ack は通らない
  const body2 = reserve({ startAt: at(8) });
  const r2 = await post(env, '/resv/confirm', body2);
  const s1 = st(env, body2.opId);
  ok('T21-4 別の op の job を混ぜれば何も変えない', (await post(env, '/resv/ack', { opId: body.opId, done: [{ jobId: r2.jobs[0].jobId, leaseToken: r2.leaseToken }] })).code === 'STATE_CONFLICT'
     && st(env, body2.opId) === s1);
  // release：書けなかった job を pending に戻す（token が合うときだけ）
  const rel = await post(env, '/resv/ack', { opId: body2.opId, done: [{ jobId: r2.jobs[0].jobId, leaseToken: r2.leaseToken }],
    release: [{ jobId: r2.jobs[1].jobId, leaseToken: r2.leaseToken }, { jobId: r2.jobs[2].jobId, leaseToken: 'other-token-y' }] });
  ok('T21-5 release：token の合う job だけ pending（次の拾い役へ）・合わないものは running のまま', rel.success && st(env, body2.opId) === 'done,pending,running', JSON.stringify(rel));
  ok('T21-5b 段は confirmed のまま（commit を付けていない）', phase(env, body2.opId) === 'confirmed');
}
{
  // void の後に古い ack（commit:true）が来ても done にも committed にもならない
  const env = fresh();
  const body = reserve();
  const r = await post(env, '/resv/confirm', body);
  await post(env, '/resv/void', { opId: body.opId });
  const s0 = snap(env) + st(env, body.opId);
  const late = await post(env, '/resv/ack', { opId: body.opId, commit: true, done: r.jobs.map((j) => ({ jobId: j.jobId, leaseToken: r.leaseToken })) });
  ok('T24-3 ★void の後の古い ack（commit）は何も変えない・段は voided のまま', late.code === 'STATE_CONFLICT' && phase(env, body.opId) === 'voided'
     && snap(env) + st(env, body.opId) === s0, JSON.stringify(late));
  const late2 = await post(env, '/resv/ack', { opId: body.opId, done: r.jobs.map((j) => ({ jobId: j.jobId, leaseToken: r.leaseToken })) });
  ok('T24-3b ★void の後の古い ack（done だけ）も通らない（voided の job を ok にしない）', late2.code === 'STATE_CONFLICT'
     && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND last_code = 'voided'", body.opId) === 3, JSON.stringify(late2));
  ok('T24-3c ★void の後の commit だけの ack も STATE_CONFLICT（段を committed にしない）', (await post(env, '/resv/ack', { opId: body.opId, commit: true })).code === 'STATE_CONFLICT'
     && phase(env, body.opId) === 'voided');
  // 拾い役が新しい token で借り直した後の古い token の ack
  const body2 = reserve({ startAt: at(9) });
  const r2 = await post(env, '/resv/confirm', body2);
  env._db.prepare("UPDATE booking_outbox SET lease_token = 'pick-0001' WHERE op_id = ?").run(body2.opId);
  const old = await post(env, '/resv/ack', { opId: body2.opId, commit: true, done: r2.jobs.map((j) => ({ jobId: j.jobId, leaseToken: r2.leaseToken })) });
  ok('T21-6 ★拾い役が借り直した後の古い token の ack は何も変えない', old.code === 'STATE_CONFLICT' && phase(env, body2.opId) === 'confirmed' && st(env, body2.opId) === 'running,running,running');
  const pick = await post(env, '/resv/ack', { opId: body2.opId, commit: true, done: r2.jobs.map((j) => ({ jobId: j.jobId, leaseToken: 'pick-0001' })) });
  ok('T23-1 拾い役の token なら commit と done が通る', pick.success && phase(env, body2.opId) === 'committed');
  ok('T21-7 空の ack・形の違う job は 400', (await post(env, '/resv/ack', { opId: body2.opId }))._status === 400
     && (await post(env, '/resv/ack', { opId: body2.opId, done: [{ jobId: 'x' }] }))._status === 400);
  // events は op の書いた行にだけ
  const other = q(env, 'SELECT reservation_id FROM bookings WHERE write_token = ?', body.opId)[0].reservation_id;
  await post(env, '/resv/ack', { opId: body2.opId, events: [{ reservationId: other, b1EventId: 'ev-x@google.com' }] });
  ok('T21-8 ★予定の ID は別の op の行に書かない', q(env, 'SELECT b1_event_id FROM bookings WHERE reservation_id = ?', other)[0].b1_event_id === null);
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 /resv/ack 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
