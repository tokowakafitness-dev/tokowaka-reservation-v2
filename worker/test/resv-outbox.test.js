// 設計105 S3 T19・T26・T22（の outbox 系の分）：/resv/outbox・/resv/member-lag・/resv/op-detail・/resv/resolve・/resv/outbox-retry・
//   /resv/ack {needsOwner}・/resv/truth {to:'ledger'}・/resv/status の s3 を index.js の fetch から本物の SQLite で通す
//   実行: node worker/test/resv-outbox.test.js
import { fresh, post, reserve, q, n1, snap, at, NOW, newOp } from './_resv-s3-fixture.mjs';
import { RESV_RULES_VER } from '../src/routes/resv-confirm.js';
import { RESV_RETRY } from '../src/routes/resv-outbox.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const phase = (env, op) => JSON.parse(q(env, 'SELECT result_json FROM booking_ops WHERE op_id = ?', op)[0].result_json).phase;
const commitAll = (env) => env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed') WHERE json_extract(result_json, '$.phase') = 'confirmed'").run();
const expire = (env, op) => env._db.prepare('UPDATE booking_outbox SET lease_until = ? WHERE op_id = ?').run(NOW - 1000, op);

{
  const env = fresh();
  const body = reserve({ startAt: at(5, 10) });
  const r = await post(env, '/resv/confirm', body);
  const rid = r.reservations[0].reservationId;
  ok('O-1 ★同期の経路が持っている（リースの有効な running）は借りない', (await post(env, '/resv/outbox', { token: 'PICK0001' })).jobs.length === 0);
  expire(env, body.opId);
  const o = await post(env, '/resv/outbox', { token: 'PICK0001' });
  ok('O-2 ★リースの切れた running を新しい token で借りる・confirmed の op は決めるリース（10分）・行を添える', o.jobs.length === 3 && o.jobs.every((j) => j.leaseToken === o.jobs[0].leaseToken && /^P[0-9a-f-]{36}$/.test(j.leaseToken) && j.leaseToken !== 'PICK0001' && j.attempts === 1)
     && o.ops[0].phase === 'confirmed' && o.rows[rid] && o.rows[rid].customer_id === 'M001' && o.rows[rid].guest_name === null
     && q(env, 'SELECT lease_until FROM booking_outbox WHERE op_id = ?', body.opId).every((x) => x.lease_until >= NOW + RESV_RETRY.DECIDE_LEASE_MS - 60000), JSON.stringify(o).slice(0, 400));
  ok('O-3 借りている間は他の拾い役は借りない', (await post(env, '/resv/outbox', { token: 'PICK0002' })).jobs.length === 0);
  // 古い token（同期の経路）の ack は何も変えない
  const s0 = snap(env);
  ok('O-4 ★借りられた後に届いた同期の経路の ack は STATE_CONFLICT・何も変えない', (await post(env, '/resv/ack', { opId: body.opId, done: r.jobs.map((j) => ({ jobId: j.jobId, leaseToken: r.leaseToken })), commit: true })).code === 'STATE_CONFLICT'
     && snap(env) === s0 && phase(env, body.opId) === 'confirmed');
  // 拾い役が決められない → needs_owner
  const na = await post(env, '/resv/ack', { opId: body.opId, needsOwner: true });
  ok('O-5 ★ack {needsOwner}：confirmed → needs_owner', na.success && phase(env, body.opId) === 'needs_owner', JSON.stringify(na));
  const s5 = snap(env), jobs5 = q(env, 'SELECT job_id, status, lease_token FROM booking_outbox WHERE op_id = ?', body.opId);
  const ck = await post(env, '/resv/ack', { opId: body.opId, done: jobs5.map((j) => ({ jobId: j.job_id, leaseToken: j.lease_token })), commit: true });
  ok('O-5c ★needs_owner の op への ack {commit, done} は STATE_CONFLICT・job も段も変えない（全部か無か）', ck.code === 'STATE_CONFLICT' && snap(env) === s5
     && phase(env, body.opId) === 'needs_owner' && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND status = 'running'", body.opId) === 3, JSON.stringify(ck));
  ok('O-5d needs_owner の op への2回目の needsOwner は STATE_CONFLICT にならず成功（同じ段）', (await post(env, '/resv/ack', { opId: body.opId, needsOwner: true })).success === true);
  ok('O-5b needs_owner の会員の次の確定は PREVIOUS_PENDING', (await post(env, '/resv/confirm', reserve({ startAt: at(6, 10) }))).code === 'PREVIOUS_PENDING');
  expire(env, body.opId);
  ok('O-6 needs_owner の op の job は借りない', (await post(env, '/resv/outbox', { token: 'PICK0003' })).jobs.length === 0);
  // op-detail
  const d = await post(env, '/resv/op-detail', { opId: body.opId });
  ok('O-7 op-detail：段・行（op が書いた印）・job', d.success && d.op.phase === 'needs_owner' && d.rows.length === 1 && d.rows[0].writtenByOp === true && d.jobs.length === 3, JSON.stringify(d).slice(0, 300));
  ok('O-7b 知らない op は NO_OP', (await post(env, '/resv/op-detail', { opId: newOp() })).code === 'NO_OP');
  // resolve
  const rs = (o2) => Object.assign({ opId: body.opId, to: 'void', startAt: at(5, 10), trainerId: 'B', reason: 'customer_confirmed' }, o2);
  ok('O-8 理由が固定の語でなければ 400', (await post(env, '/resv/resolve', rs({ reason: 'x' })))._status === 400);
  ok('O-8b ★開始・担当が主の行と違えば MISMATCH', (await post(env, '/resv/resolve', rs({ trainerId: 'C' }))).code === 'MISMATCH');
  const v = await post(env, '/resv/resolve', rs());
  const res = JSON.parse(q(env, 'SELECT result_json FROM booking_ops WHERE op_id = ?', body.opId)[0].result_json);
  ok('O-9 ★resolve void：行は cancelled・段は voided・resolved（by owner・理由）・job は done', v.success && q(env, 'SELECT status FROM bookings WHERE reservation_id = ?', rid)[0].status === 'cancelled'
     && res.phase === 'voided' && res.resolved.to === 'void' && res.resolved.reason === 'customer_confirmed'
     && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND status = 'done'", body.opId) === 3, JSON.stringify(v));
  ok('O-10 同じ to の再送は同じ結果・違う to は ALREADY_RESOLVED', (await post(env, '/resv/resolve', rs())).replay === true && (await post(env, '/resv/resolve', rs({ to: 'commit' }))).code === 'ALREADY_RESOLVED');
  // resolve commit
  const b2 = reserve({ startAt: at(7, 10) });
  await post(env, '/resv/confirm', b2);
  await post(env, '/resv/ack', { opId: b2.opId, needsOwner: true });
  const c = await post(env, '/resv/resolve', rs({ opId: b2.opId, to: 'commit', startAt: at(7, 10), reason: 'calendar_fixed' }));
  ok('O-11 ★resolve commit：段だけ committed（job は残る＝拾い役が当てる）', c.success && phase(env, b2.opId) === 'committed'
     && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND status = 'running'", b2.opId) === 3, JSON.stringify(c));
  ok('O-11b committed の op の resolve は NOT_NEEDS_OWNER（resolved が無い＝GAS の commit）', (await post(env, '/resv/resolve', rs({ opId: (await (async () => { const b3 = reserve({ startAt: at(8, 10) }); const r3 = await post(env, '/resv/confirm', b3); await post(env, '/resv/ack', { opId: b3.opId, done: r3.jobs.map((j) => ({ jobId: j.jobId, leaseToken: r3.leaseToken })), commit: true }); return b3.opId; })()) }))).code === 'NOT_NEEDS_OWNER');
  // committed の job：当てるリース（5分）・上限で dead
  expire(env, b2.opId);
  const o2 = await post(env, '/resv/outbox', { token: 'PICK0004' });
  ok('O-12 committed の op の job は当てるリース（5分）', o2.jobs.length === 3 && q(env, 'SELECT lease_until FROM booking_outbox WHERE op_id = ?', b2.opId).every((x) => x.lease_until <= NOW + RESV_RETRY.APPLY_LEASE_MS + 60000), JSON.stringify(o2.jobs));
  env._db.prepare('UPDATE booking_outbox SET attempts = ? WHERE op_id = ?').run(RESV_RETRY.APPLY_MAX, b2.opId);
  expire(env, b2.opId);
  const o3 = await post(env, '/resv/outbox', { token: 'PICK0005' });
  ok('O-13 ★上限に届いた committed の job は借りずに dead', o3.jobs.length === 0 && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND status = 'dead' AND last_code = 'max_attempts'", b2.opId) === 3);
  // member-lag：dead の ledger だけ pending に・数を返す
  const lag = await post(env, '/resv/member-lag', { customerId: 'M001' });
  ok('O-14 ★member-lag：dead の ledger を pending に（cal は触らない）・数を返す', lag.success && lag.pending === 1 && lag.lagging === true
     && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND status = 'dead'", b2.opId) === 2, JSON.stringify(lag));
  ok('O-14b 別の会員は0', (await post(env, '/resv/member-lag', { customerId: 'M002' })).lagging === false);
  const b4 = reserve({ customerId: 'M002', startAt: at(10, 10) });
  await post(env, '/resv/confirm', b4);
  const lag2 = await post(env, '/resv/member-lag', { customerId: 'M002' });
  ok('O-14c ★リースの有効な running には触らない（同期の経路の token のまま）', lag2.running === 1 && lag2.pending === 0
     && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND kind = 'ledger' AND status = 'running' AND lease_token = ?", b4.opId, b4.opId + ':sync') === 1, JSON.stringify(lag2));
  commitAll(env);
  env._db.prepare("UPDATE booking_outbox SET status = 'done' WHERE op_id = ?").run(b4.opId);
  // outbox-retry
  const rt = await post(env, '/resv/outbox-retry', {});
  ok('O-15 ★outbox-retry：dead を全部 pending に・attempts 0・retries 1', rt.success && rt.retried === 2 && rt.longTerm === 0
     && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE op_id = ? AND status = 'pending' AND attempts = 0 AND json_extract(payload_json, '$.retries') = 1", b2.opId) === 2, JSON.stringify(rt));
  ok('O-15b ★2回目の retry は、さっき戻した行を数えない（dead が無ければ0）', (await post(env, '/resv/outbox-retry', {})).retried === 0);
  // status
  const st = await post(env, '/resv/status', {});
  const lt = await post(env, '/resv/status', { light: true });
  ok('S-L1 ★軽い版は truth と版だけ（件数・s3・latest を返さない）', lt.success === true && typeof lt.truth === 'string' && lt.truth === st.truth
     && Object.keys(lt).filter((k) => k !== '_status').sort().join(',') === 'build,success,truth', JSON.stringify(lt));
  ok('O-16 status の s3：outbox の数と op の段の数（件数だけ）', st.s3 && st.s3.outbox.pending === 3 && st.s3.ops.some((x) => x.kind === 'reserve' && x.phase === 'voided' && x.n === 1)
     && !/M001/.test(JSON.stringify(st.s3)), JSON.stringify(st.s3));
  // 戻し：outbox が残っていれば NOT_READY
  ok('O-17 ★戻し（ledger）は outbox が残っていれば NOT_READY', (await post(env, '/resv/truth', { to: 'ledger' })).code === 'NOT_READY');
  env._db.exec("UPDATE booking_outbox SET status = 'done'");
  ok('O-17b 照合が無ければ NOT_READY', (await post(env, '/resv/truth', { to: 'ledger' })).code === 'NOT_READY');
  const addCheck = (id, t) => env._db.prepare(`INSERT INTO booking_checks (check_id, run_id, kind, ok, data_rev, src_seq_start, src_seq_end, src_fp_start, src_fp_end, cal_gen, n_total, counts_json, at)
    VALUES (?, 'x', 'reconcile', 1, 0, 1, 1, 'f', 'f', NULL, 3, '{}', ?)`).run(id, t);
  addCheck('reconcile:old', 2);
  commitAll(env);
  ok('O-17c ★照合が D1 の予約の最後の変更より前なら NOT_READY', (await post(env, '/resv/truth', { to: 'ledger' })).code === 'NOT_READY');
  addCheck('reconcile:x', NOW + 60000);
  env._db.prepare(`INSERT INTO booking_checks (check_id, run_id, kind, ok, data_rev, src_seq_start, src_seq_end, src_fp_start, src_fp_end, cal_gen, n_total, counts_json, at)
    VALUES ('reconcile:bad', 'x', 'reconcile', 0, 0, 1, 1, 'f', 'f', NULL, 3, '{}', ?)`).run(NOW + 60000);
  ok('O-17d ★同じ時刻に ok=0 の照合があれば NOT_READY', (await post(env, '/resv/truth', { to: 'ledger' })).code === 'NOT_READY');
  env._db.exec("DELETE FROM booking_checks WHERE check_id = 'reconcile:bad'");
  env._db.prepare("UPDATE booking_cancel_notes SET cancelled_at = ?").run(NOW + 120000);
  env._db.prepare(`INSERT INTO booking_cancel_notes (res_id, cancelled_at, start_at, trainer_id, customer_id, actor, outcome, transfer, reason_key, trainer_reason, note, note_purged_at, notified, ids_purged_at, origin)
    VALUES ('Wcn', ?, 1, 'B', 'M001', 'customer', 'free', 'false', '', '', NULL, '-', 'none', '', 'worker')`).run(NOW + 120000);
  ok('O-17e ★キャンセルの記録が照合より後に書かれていれば NOT_READY', (await post(env, '/resv/truth', { to: 'ledger' })).code === 'NOT_READY');
  env._db.exec("DELETE FROM booking_cancel_notes WHERE res_id = 'Wcn'");
  commitAll(env);
  const tl = await post(env, '/resv/truth', { to: 'ledger' });
  ok('O-18 ★outbox が空・確認中が無い・照合が最後の変更より後なら ledger に戻る', tl.success && q(env, 'SELECT truth FROM booking_meta')[0].truth === 'ledger', JSON.stringify(tl));
  ok('O-18b 戻した後の確定は NOT_READY', (await post(env, '/resv/confirm', reserve({ startAt: at(9, 10) }))).code === 'NOT_READY');
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 outbox 系の窓口 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
