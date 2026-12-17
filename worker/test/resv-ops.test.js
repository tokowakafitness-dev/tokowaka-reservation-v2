// 設計105 S3 T7・T15・T18・T22・T32（の op の残りの分）：/resv/confirm の change・undo_sdc・reassign・admin_hold／block／trial_hold／trial・
//   release／trial_release／trial_noshow・link・cal_session・move_customer と、その void を index.js の fetch から本物の SQLite で通す
//   実行: node worker/test/resv-ops.test.js
import { fresh, post, reserve, q, n1, snap, at, nm, NOW, newOp } from './_resv-s3-fixture.mjs';
import { RESV_RULES_VER } from '../src/routes/resv-confirm.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const mk = `${nm.y}-${String(nm.m).padStart(2, '0')}`;
const V = RESV_RULES_VER;
const phase = (env, op) => JSON.parse(q(env, 'SELECT result_json FROM booking_ops WHERE op_id = ?', op)[0].result_json).phase;
const commitAll = (env) => env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed') WHERE json_extract(result_json, '$.phase') = 'confirmed'").run();
const row = (env, rid) => q(env, 'SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
const used = (env, cid) => n1(env, 'SELECT IFNULL(SUM(used),0) FROM monthly_quota WHERE customer_id = ?', cid);
const kindsOf = (env, op) => q(env, 'SELECT reservation_id, kind FROM booking_outbox WHERE op_id = ? ORDER BY n', op).map((x) => x.kind).join();
const P = (o) => Object.assign({ opId: newOp(), rulesVer: V }, o);

// ---- change -------------------------------------------------------------------------
{
  const env = fresh();
  const r = await post(env, '/resv/confirm', reserve({ startAt: at(5, 10) }));
  const rid = r.reservations[0].reservationId;
  commitAll(env);
  const u0 = used(env, 'M001');
  const ch = (o) => P(Object.assign({ op: 'change', actor: 'customer', customerId: 'M001', reservationId: rid, expectStart: at(5, 10), outcome: 'free',
    item: { startAt: at(6, 10), sessionMin: 60, bookType: '通常' } }, o));
  ok('C-0 当日でないのにオーナーの無料と送ると OUTCOME_CHANGED（free）', (await post(env, '/resv/confirm', ch({ actor: 'owner', outcome: 'owner_free' }))).outcome === 'free');
  ok('C-0b 期待の開始が違えば STATE_CONFLICT', (await post(env, '/resv/confirm', ch({ expectStart: at(5, 11) }))).code === 'STATE_CONFLICT');
  ok('C-0c 過去の新しい開始は 400', (await post(env, '/resv/confirm', ch({ item: { startAt: NOW - 1000, sessionMin: 60, bookType: '通常' } })))._status === 400);
  const body = ch();
  const c = await post(env, '/resv/confirm', body);
  const nrid = c.reservation && c.reservation.reservationId;
  const o = row(env, rid), nw = nrid && row(env, nrid);
  ok('C-1 ★旧は changed・備考 |→新|無料変更・changed_to＝新・write_token＝op', c.success && o.status === 'changed' && o.note_suffix === '|→' + nrid + '|無料変更'
     && o.changed_to === nrid && o.write_token === body.opId, JSON.stringify(c));
  ok('C-2 ★新は booked・同じ担当・channel change・60分・引当が新へ移り used は同じ', nw && nw.status === 'booked' && nw.trainer_id === o.trainer_id && nw.channel === 'change'
     && nw.end_at - nw.start_at === 3600000 && used(env, 'M001') === u0
     && n1(env, 'SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = ?', nw.session_id) === 1
     && n1(env, 'SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = ?', o.session_id) === 0);
  ok('C-3 job は旧と新でそれぞれ cal_b1・cal_trainer・ledger（job_id に予約ID）', kindsOf(env, body.opId) === 'cal_b1,cal_trainer,ledger,cal_b1,cal_trainer,ledger'
     && n1(env, 'SELECT COUNT(DISTINCT job_id) FROM booking_outbox WHERE op_id = ?', body.opId) === 6);
  const s1 = snap(env);
  ok('C-4 同じ op の再送は元の結果・何も書かない', (await post(env, '/resv/confirm', body)).replay === true && snap(env) === s1);
  ok('C-5 確認中の op がある会員の次の変更は PREVIOUS_PENDING', (await post(env, '/resv/confirm', ch({ reservationId: nrid, expectStart: at(6, 10), item: { startAt: at(7, 10), sessionMin: 60, bookType: '通常' } }))).code === 'PREVIOUS_PENDING');
  // void で元へ
  const v = await post(env, '/resv/void', { opId: body.opId });
  const o2 = row(env, rid), n2 = row(env, nrid);
  ok('C-6 ★change の void：新は cancelled・旧は booked（備考・changed_to を元へ）・引当は旧へ戻る', v.code === 'VOIDED' && n2.status === 'cancelled' && o2.status === 'booked'
     && o2.note_suffix === '' && o2.changed_to === null && used(env, 'M001') === u0
     && n1(env, 'SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = ?', o2.session_id) === 1, JSON.stringify(v));
  // 新しい時刻が他の会員と重なる → SLOT_TAKEN
  const r2 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: at(9, 10) }));
  commitAll(env);
  const s2 = snap(env);
  ok('C-7 新しい時刻が同じ担当の別の予約と重なれば SLOT_TAKEN・何も書かない', r2.success && (await post(env, '/resv/confirm', ch({ item: { startAt: at(9, 10), sessionMin: 60, bookType: '通常' } }))).code === 'SLOT_TAKEN' && snap(env) === s2);
  // 旧の時刻の近く（重なる）への変更は通る（旧は changed で数えない）
  const c3 = await post(env, '/resv/confirm', ch({ item: { startAt: at(5, 10) + 30 * 60000, sessionMin: 60, bookType: '通常' } }));
  ok('C-8 旧の枠と重なる時刻への変更は通る', c3.success === true, JSON.stringify(c3));
  commitAll(env);
  // 振替の予約は変更できない
  ok('C-9 引数の形：オーナー以外のオーナーの無料は 400', (await post(env, '/resv/confirm', ch({ outcome: 'owner_free' })))._status === 400);
}

// ---- undo_sdc・reassign（当日の取消を作る：契約を今月から・開始は2〜5時間後）----------------------------------
{
  const env = fresh();
  env._db.prepare("UPDATE calc_contract_rows SET start_ms = ? WHERE customer_id = 'M002'").run(NOW - 40 * 86400000);
  const st = Math.ceil((NOW + 2 * 3600000) / 600000) * 600000;
  const r = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: st }));
  const rid = r.reservations[0].reservationId;
  commitAll(env);
  const c = await post(env, '/resv/confirm', P({ op: 'cancel', actor: 'customer', customerId: 'M002', reservationId: rid, expectStart: st, outcome: 'consumed',
    cancelNote: { reasonKey: '', trainerReason: '', note: '', notified: 'none' } }));
  commitAll(env);
  const uC = used(env, 'M002');
  const un = (o) => P(Object.assign({ op: 'undo_sdc', actor: 'owner', customerId: 'M002', reservationId: rid, expectStart: st }, o));
  ok('U-0 オーナー以外は 400', (await post(env, '/resv/confirm', un({ actor: 'trainer' })))._status === 400);
  ok('U-0b 当日取消でない行（booked）は STATE_CONFLICT', (await post(env, '/resv/confirm', un({ reservationId: 'Wnone' }))).code === 'STATE_CONFLICT');
  // 使われた振替権 → TRANSFER_USED
  env._db.prepare('UPDATE booking_transfer_credits SET used_at = ? WHERE source_reservation_id = ?').run(NOW, rid);
  const s0 = snap(env);
  ok('U-1 ★振替権が使われていれば TRANSFER_USED・何も書かない', c.success && (await post(env, '/resv/confirm', un())).code === 'TRANSFER_USED' && snap(env) === s0);
  env._db.prepare('UPDATE booking_transfer_credits SET used_at = NULL WHERE source_reservation_id = ?').run(rid);
  const body = un();
  const u = await post(env, '/resv/confirm', body);
  const b = row(env, rid), tc = q(env, 'SELECT * FROM booking_transfer_credits WHERE source_reservation_id = ?', rid)[0];
  ok('U-2 ★consumed → cancelled・備考 |当日消化取消→無料取消（オーナー訂正 …）・used が1減る', u.success && b.status === 'cancelled'
     && /^\|当日消化取消→無料取消（オーナー訂正 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}）$/.test(b.note_suffix) && used(env, 'M002') === uC - 1, JSON.stringify(u));
  ok('U-3 ★振替権は期限を過ぎた値に・note に無効化の履歴（行は消さない）', tc && tc.expires_at < NOW + 1000 && tc.expires_at >= tc.granted_at && /^無効化 .+（オーナー訂正・元の期限 .+）$/.test(tc.note), JSON.stringify(tc));
  ok('U-4 job は cal_b1・ledger・transfer_credit', kindsOf(env, body.opId) === 'cal_b1,ledger,transfer_credit');
  ok('U-5 undo_sdc の void は NOT_VOIDABLE', (await post(env, '/resv/void', { opId: body.opId })).code === 'NOT_VOIDABLE');
  commitAll(env);
  ok('U-6 2回目（別の op）は STATE_CONFLICT', (await post(env, '/resv/confirm', un())).code === 'STATE_CONFLICT');

  // reassign
  const r2 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: st + 3600000 }));
  const rid2 = r2.reservations[0].reservationId;
  commitAll(env);
  const ra = (o) => P(Object.assign({ op: 'reassign', actor: 'owner', customerId: 'M002', reservationId: rid2, expectStart: st + 3600000,
    expectTrainerId: 'B', newTrainerId: 'C', oldTrainerEventId: 'evOld' }, o));
  ok('R-0 今の担当が期待と違えば STATE_CONFLICT', (await post(env, '/resv/confirm', ra({ expectTrainerId: 'Z' }))).code === 'STATE_CONFLICT');
  // 新しい担当が重なる → SLOT_TAKEN
  //   担当 C だけを塞ぐ行（施設は塞がない＝取り込みのオンラインの過去の行と同じ形）を直接置く
  env._db.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, guest_name, trainer_id, start_at, end_at, session_min, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, changed_to, recorded_at_raw, origin, created_at, updated_at)
    VALUES ('Xblk', NULL, 'Xblk', NULL, NULL, 'C', ?, ?, NULL, 'block', '', 1, 'booked', 0, 1, 0, 'unpaid', 0, 'block', '', '', NULL, '', 'worker', 1, 1)`).run(st + 3600000 + 30 * 60000, st + 3 * 3600000);
  const r3 = { success: true };
  const s3 = snap(env);
  const rr1 = await post(env, '/resv/confirm', ra());
  ok('R-1 新しい担当の重なりは SLOT_TAKEN・何も書かない', r3.success && rr1.code === 'SLOT_TAKEN' && snap(env) === s3, JSON.stringify([r3.code, rr1]));
  const body2 = ra({ newTrainerId: 'D' });
  const u0 = used(env, 'M002'), al0 = q(env, "SELECT reservation_id, source FROM reservation_allocations WHERE customer_id = 'M002' ORDER BY reservation_id").map((x) => x.reservation_id + x.source).join();
  const a = await post(env, '/resv/confirm', body2);
  const b2 = row(env, rid2);
  const prev = JSON.parse(q(env, 'SELECT result_json FROM booking_ops WHERE op_id = ?', body2.opId)[0].result_json).prev.reassigned;
  ok('R-2 ★担当だけ替わる・引当と used は変わらない・控えに元の担当と元の予定ID', a.success && b2.trainer_id === 'D' && b2.write_token === body2.opId && used(env, 'M002') === u0
     && q(env, "SELECT reservation_id, source FROM reservation_allocations WHERE customer_id = 'M002' ORDER BY reservation_id").map((x) => x.reservation_id + x.source).join() === al0
     && prev.trainer_id === 'B' && prev.oldTrainerEventId === 'evOld' && kindsOf(env, body2.opId) === 'cal_trainer,cal_b1,ledger', JSON.stringify(a));
  const v = await post(env, '/resv/void', { opId: body2.opId });
  ok('R-3 ★reassign の void：担当を元へ', v.code === 'VOIDED' && row(env, rid2).trainer_id === 'B', JSON.stringify(v));
  // 開始を過ぎた行は STATE
  env._db.prepare('UPDATE bookings SET start_at = ?, end_at = ? WHERE reservation_id = ?').run(NOW - 3600000, NOW, rid2);
  ok('R-4 ★開始を過ぎた行の担当替えは STATE_CONFLICT（past）', (await post(env, '/resv/confirm', ra({ newTrainerId: 'D', expectStart: NOW - 3600000 }))).why === 'past');
}

// ---- holds・release・link・cal_session --------------------------------------------------
{
  const env = fresh();
  const h = (o) => P(Object.assign({ op: 'admin_hold', actor: 'trainer', trainerId: 'B', startAt: at(7, 10), endAt: at(7, 11), bookType: '体験', guestName: 'テスト 太郎' }, o));
  ok('H-0 guestName は admin_hold だけ', (await post(env, '/resv/confirm', h({ op: 'block' })))._status === 400);
  const body = h();
  const r = await post(env, '/resv/confirm', body);
  const b = r.reservationId && row(env, r.reservationId);
  ok('H-1 ★admin_hold：customer NULL・guest_name・unpaid・consumes 0・占有2軸・job cal_b1／cal_trainer', r.success && b.customer_id === null && b.guest_name === 'テスト 太郎'
     && b.payment_status === 'unpaid' && b.consumes_quota === 0 && b.kind === 'admin_hold' && b.session_min === 60 && kindsOf(env, body.opId) === 'cal_b1,cal_trainer', JSON.stringify(r));
  ok('H-2 ★応答に表示名が出ない', !/テスト/.test(JSON.stringify(r)));
  commitAll(env);
  const s = snap(env);
  ok('H-3 仮押さえと同じ担当・時刻の会員の予約は SLOT_TAKEN', (await post(env, '/resv/confirm', reserve({ startAt: at(7, 10) }))).code === 'SLOT_TAKEN' && snap(env) === s);
  const tb = P({ op: 'trial_hold', actor: 'trainer', trainerId: 'C', startAt: at(7, 13), endAt: at(7, 14, 30), bookType: '体験' });
  const t = await post(env, '/resv/confirm', tb);
  ok('H-4 trial_hold：kind trial・90分は session_min 90', t.success && row(env, t.reservationId).kind === 'trial' && row(env, t.reservationId).session_min === 90);
  const v = await post(env, '/resv/void', { opId: tb.opId });
  ok('H-5 ★customer NULL の op の void：行を cancelled', v.code === 'VOIDED' && row(env, t.reservationId).status === 'cancelled', JSON.stringify(v));
  // release：予定ID で（ack で入れた ID）
  await post(env, '/resv/ack', { opId: body.opId, events: [{ reservationId: r.reservationId, b1EventId: 'evH1' }] });
  const rl = P({ op: 'release', actor: 'trainer', b1EventId: 'evH1', expectStart: at(7, 10) });
  const x = await post(env, '/resv/confirm', rl);
  ok('H-6 ★release（予定ID で）：cancelled・job cal_b1／cal_trainer', x.success && row(env, r.reservationId).status === 'cancelled' && kindsOf(env, rl.opId) === 'cal_b1,cal_trainer', JSON.stringify(x));
  ok('H-7 release の void は NOT_VOIDABLE', (await post(env, '/resv/void', { opId: rl.opId })).code === 'NOT_VOIDABLE');
  commitAll(env);
  // 会員の予約は release できない
  const m = await post(env, '/resv/confirm', reserve({ startAt: at(8, 10) }));
  commitAll(env);
  ok('H-8 ★会員の予約を release しようとすると STATE_CONFLICT', (await post(env, '/resv/confirm', P({ op: 'release', actor: 'owner', reservationId: m.reservations[0].reservationId, expectStart: at(8, 10) }))).code === 'STATE_CONFLICT');
  // trial_noshow：開始の後だけ
  const t2 = await post(env, '/resv/confirm', P({ op: 'trial', actor: 'system', trainerId: 'C', startAt: at(9, 13), endAt: at(9, 14, 30), bookType: '体験', channel: 'lp' }));
  commitAll(env);
  const ns = (o) => P(Object.assign({ op: 'trial_noshow', actor: 'trainer', reservationId: t2.reservationId, expectStart: at(9, 13) }, o));
  ok('H-9 trial_noshow は開始の前なら STATE_CONFLICT', (await post(env, '/resv/confirm', ns())).why === 'future');
  env._db.prepare('UPDATE bookings SET start_at = ?, end_at = ? WHERE reservation_id = ?').run(NOW - 7200000, NOW - 1800000, t2.reservationId);
  ok('H-10 trial_noshow は開始の後なら cancelled', (await post(env, '/resv/confirm', ns({ expectStart: NOW - 7200000 }))).success && row(env, t2.reservationId).status === 'cancelled');
  commitAll(env);

  // cal_session
  const cs = (o) => P(Object.assign({ op: 'cal_session', actor: 'system', customerId: 'M001',
    item: { trainerId: 'B', startAt: at(12, 10), endAt: at(12, 11), sessionMin: null, bookType: '通常', attendeeCount: 1, channel: 'calendar_sync', b1EventId: 'evS1' } }, o));
  const u0 = used(env, 'M001');
  const csb = cs();
  const c1 = await post(env, '/resv/confirm', csb);
  const cb = c1.reservation && row(env, c1.reservation.reservationId);
  ok('S-1 ★cal_session：会員の予約1行・b1_event_id・session_min は空・used が1増える・job は ledger だけ', c1.success && cb.customer_id === 'M001' && cb.b1_event_id === 'evS1'
     && cb.session_min === null && cb.channel === 'calendar_sync' && used(env, 'M001') === u0 + 1 && kindsOf(env, csb.opId) === 'ledger', JSON.stringify(c1));
  const s5 = snap(env);
  ok('S-2 同じ op の再送（毎日の再実行）は元の結果・何も書かない', (await post(env, '/resv/confirm', csb)).replay === true && snap(env) === s5);
  commitAll(env);
  ok('S-3 ★同じ予定ID の会員の予約が既にあれば ALREADY_LINKED', (await post(env, '/resv/confirm', cs())).code === 'ALREADY_LINKED' && snap(env) === s5);
  ok('S-4 長さが合わない sessionMin は 400', (await post(env, '/resv/confirm', cs({ item: { trainerId: 'B', startAt: at(13, 10), endAt: at(13, 11), sessionMin: 30, bookType: '通常', attendeeCount: 1, channel: 'calendar_sync', b1EventId: 'evS2' } })))._status === 400);
  // link：仮押さえがあればそれを cancelled にして会員の予約
  const hh = await post(env, '/resv/confirm', h({ startAt: at(14, 10), endAt: at(14, 11) }));
  env._db.prepare("UPDATE bookings SET b1_event_id = 'evL1' WHERE reservation_id = ?").run(hh.reservationId);
  commitAll(env);
  const lb = P({ op: 'link', actor: 'trainer', customerId: 'M001',
    item: { trainerId: 'B', startAt: at(14, 10), endAt: at(14, 11), sessionMin: 60, bookType: '通常', attendeeCount: 1, channel: 'manual_link', b1EventId: 'evL1' } });
  const l = await post(env, '/resv/confirm', lb);
  ok('L-1 ★link：仮押さえは cancelled・会員の予約が入る（重ならない）・job cal_b1／ledger', l.success && row(env, hh.reservationId).status === 'cancelled'
     && row(env, l.reservation.reservationId).customer_id === 'M001' && l.releasedHold === hh.reservationId && kindsOf(env, lb.opId) === 'cal_b1,ledger', JSON.stringify(l));
  commitAll(env);
}

// ---- move_customer ------------------------------------------------------------------
{
  const env = fresh();
  const a = await post(env, '/resv/confirm', reserve({ startAt: at(5, 10) }));
  commitAll(env);
  const b = await post(env, '/resv/confirm', reserve({ startAt: at(6, 10) }));
  commitAll(env);
  const uFrom = used(env, 'M001'), uTo = used(env, 'M002');
  const mv = (o) => P(Object.assign({ op: 'move_customer', actor: 'owner', fromCustomerId: 'M001', toCustomerId: 'M002', expectCount: 2 }, o));
  ok('M-0 行の数が台帳と違えば STATE_CONFLICT', (await post(env, '/resv/confirm', mv({ expectCount: 3 }))).code === 'STATE_CONFLICT');
  ok('M-0b オーナー以外は 400', (await post(env, '/resv/confirm', mv({ actor: 'trainer' })))._status === 400);
  const body = mv();
  const m = await post(env, '/resv/confirm', body);
  ok('M-1 ★2人の行を移し、引当も移る（元は used 0・先は +2）・job は行ごとの ledger', m.success && n1(env, "SELECT COUNT(*) FROM bookings WHERE customer_id = 'M001'") === 0
     && n1(env, "SELECT COUNT(*) FROM bookings WHERE customer_id = 'M002'") === 2 && used(env, 'M001') === 0 && used(env, 'M002') === uTo + uFrom
     && n1(env, "SELECT COUNT(*) FROM reservation_allocations WHERE customer_id = 'M001'") === 0 && kindsOf(env, body.opId) === 'ledger,ledger', JSON.stringify(m));
  ok('M-2 ★確認中の間は移す元・先のどちらの確定も PREVIOUS_PENDING', (await post(env, '/resv/confirm', reserve({ customerId: 'M001', startAt: at(9, 10) }))).code === 'PREVIOUS_PENDING'
     && (await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: at(9, 10) }))).code === 'PREVIOUS_PENDING');
  ok('M-3 move_customer の void は NOT_VOIDABLE', (await post(env, '/resv/void', { opId: body.opId })).code === 'NOT_VOIDABLE');
  void a; void b;
}
{
  // T15：引当を作り直す op は全部 confirmAllocGuards・confirmQuotaGuards を通る（op と見張りの有無を表で固定）
  const src = (await import('node:fs')).readFileSync(new URL('../src/routes/resv-ops.js', import.meta.url), 'utf8');
  const fnBody = (name) => { const i = src.indexOf('async function ' + name + '('); const j = src.indexOf('\nasync function ', i + 10); return src.slice(i, j < 0 ? undefined : j); };
  const table = { buildChange: true, buildUndoSdc: true, buildLink: true, buildMove: true, buildReassign: false, buildHold: false, buildRelease: false };
  const bad = Object.entries(table).filter(([f, want]) => /quotaStatements\(/.test(fnBody(f)) !== want).map(([f]) => f);
  ok('T15-ops 引当を作り直す op は quotaStatements を通る・作り直さない op は通らない', bad.length === 0, bad.join());
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 /resv/confirm（op の残り）検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
