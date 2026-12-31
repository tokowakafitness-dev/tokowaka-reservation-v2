// 設計105 S3 §4-1：体験の招待（trialInviteCreate・取り消し・期限切れの掃除・直し）と結果の「来なかった」（trialResultSave）の W の配線を入口から通す
//   GAS は本物のソースを vm で（_trial-harness.mjs の d1 の道）・Worker は本物の SQLite（_resv-bridge.mjs）
//   実行: node worker/test/gas-resv-s3-trial.test.js
//   T1 招待を作る d1：trial_hold を確定 → 2つの予定（lbrid・印）→ ack commit・券に resv_id
//   T2 B1 が埋まっている → void・SLOT_TAKEN・券も予定も無い
//   T3 招待の取り消し（確定の前）d1：trial_release（券ごとに1つの op）→ 予定を消す → commit
//   T4 期限切れの掃除 d1：同じ op で D1 も cancelled・券は expired
//   T5 Worker に届かない取り消し → 予定は消さない・券は open のまま
//   T6 結果の「来なかった」d1：trial_noshow で D1 を cancelled → B1 を消す／D1 に行が無い → 消さずに理由を残す
//   T7 ledger：確定を呼ばない・今どおり
import { startD1 } from './_resv-bridge.mjs';
import { world, counter, TR, MIN, H } from './_trial-harness.mjs';
import { at } from './_resv-s3-fixture.mjs';

const { ok, done } = counter();
const d1 = await startD1();
d1.seedS3();
const NOW = Date.now();
const phase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const row = (rid) => d1.q('SELECT kind, status, b1_event_id, trainer_event_id, customer_id FROM bookings WHERE reservation_id = ?', rid)[0] || {};
function mk(o = {}) { const w = world(Object.assign({ now: NOW, d1 }, o)); w.on('LB_TRIAL_INVITE'); return w; }
const create = (w, day, h, opId) => w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: new Date(at(day, h)).toISOString(), opId });
const live = (w, c) => w.live(c).filter((e) => !/^出勤/.test(e._t));

// T1
let t1w = null;
{
  const w = mk();
  const r = create(w, 3, 14, 'Gtest-t1-0000000001');
  const tk = w.tickets()[0] || {};
  const b = live(w, 'B1'), t = live(w, 'calA');
  ok('T1-1 成功・券に resv_id・予定は2つ（印と lbrid）', r.success === true && /^W/.test(String(tk.resv_id)) && b.length === 1 && t.length === 1
     && b[0]._tags.lbResId === tk.resv_id && t[0]._tags.lbResId === tk.resv_id && b[0]._d.split('\n').pop() === 'lbrid：' + tk.resv_id && /券：/.test(b[0]._d), JSON.stringify([r, tk]));
  const x = row(tk.resv_id);
  ok('T1-2 ★D1 は kind trial・customer NULL・予定 ID・committed', x.kind === 'trial' && x.customer_id === null && x.status === 'booked' && x.b1_event_id === tk.hold_b1_id
     && x.trainer_event_id === tk.hold_tr_id && phase('Gtest-t1-0000000001') === 'committed', JSON.stringify(x));
  ok('T1-3 ロックは放してある', w.held === false);
  t1w = w;
}
// T2
{
  const w = mk();
  w.cals.B1._make('[RESERVED] 通常_テスト_他の人_line', at(4, 14), at(4, 15), '');
  const r = create(w, 4, 14, 'Gtest-t2-0000000001');
  ok('T2-1 ★B1 が埋まり → SLOT_TAKEN・void・券も予定も無い', r.success === false && r.code === 'SLOT_TAKEN' && phase('Gtest-t2-0000000001') === 'voided'
     && w.tickets().length === 0 && w.cals.B1.evs.length === 1 && live(w, 'calA').length === 0, JSON.stringify(r));
}
// T3
{
  const w = t1w, tk = w.tickets()[0];
  const r = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  const tk2 = w.tickets()[0];
  ok('T3-1 ★取り消し：D1 は cancelled・2つの予定は消えた・券は revoked・op は committed', r.success === true && tk2.status === 'revoked' && row(tk.resv_id).status === 'cancelled'
     && live(w, 'B1').length === 0 && live(w, 'calA').length === 0 && phase('TR' + tk.ticket_id) === 'committed', JSON.stringify([r, tk2.status, row(tk.resv_id)]));
}
// T5
{
  const w = mk();
  create(w, 6, 14, 'Gtest-t5-0000000001');
  const tk = w.tickets()[0];
  w.fail.resv = (url) => /\/resv\/confirm$/.test(url);
  const r = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  ok('T5-1 ★Worker に届かない → 予定は消さない・券は open のまま・D1 は booked', r.success === false && r.code === 'OUTCOME_PENDING' && w.tickets()[0].status === 'open'
     && live(w, 'B1').length === 1 && live(w, 'calA').length === 1 && row(tk.resv_id).status === 'booked', JSON.stringify(r));
  w.fail.resv = null;
  const r2 = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  ok('T5-2 ★やり直すと同じ op で取り消せる', r2.success === true && row(tk.resv_id).status === 'cancelled' && live(w, 'B1').length === 0, JSON.stringify(r2));
}
// T8 D1 で取り消した後に予定が消せない → 券は閉じる（open のまま残さない）・cal の job は拾い役へ（関門② 中2）
{
  const w = mk();
  create(w, 8, 14, 'Gtest-t8-0000000001');
  const tk = w.tickets()[0];
  w.fail.del = (id) => id === 'B1';
  const r = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  const jobs = d1.q("SELECT kind, status FROM booking_outbox WHERE op_id = ?", 'TR' + tk.ticket_id);
  ok('T8-1 ★券は revoked・D1 は cancelled・cal_b1 の job は pending', r.success === true && w.tickets()[0].status === 'revoked' && row(tk.resv_id).status === 'cancelled'
     && jobs.some((j) => j.kind === 'cal_b1' && j.status === 'pending'), JSON.stringify([r, w.tickets()[0].status, jobs]));
}
// T4
{
  const w = mk();
  create(w, 5, 14, 'Gtest-t4-0000000001');
  const tk = w.tickets()[0];
  w.now = Number(tk.expires_at) + MIN;
  w.ctx.lbTrialSweepTick(w.now);
  ok('T4-1 ★期限切れの掃除：D1 は cancelled・券は expired・予定は消えた', w.tickets()[0].status === 'expired' && row(tk.resv_id).status === 'cancelled'
     && live(w, 'B1').length === 0 && phase('TR' + tk.ticket_id) === 'committed', JSON.stringify([w.tickets()[0].status, row(tk.resv_id)]));
}
// T6
{
  const pm = (() => { const d = new Date(NOW + 9 * H); d.setUTCDate(0); return d.toISOString().slice(0, 7);   /* 前の月の末日。月を1引くだけだと31日に同じ月へ戻る（2026-12-31 に落ちた） */ })();
  const w = mk({ closed: ['numbers_closed', pm, 1765000000000, 'billing-v1', '', 0, 'close-1', 0, 'close'] });   // 先月まで締め済み＝今月は OPEN
  w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
  const start = NOW - 5 * MIN;
  const seed = (route, name) => {
    const ev = w.cals.B1._make('[RESERVED] 体験_テスト_' + name, start, start + 90 * MIN, '担当：x');
    w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: ev._id, route, kind: '体験', start_at: start, end_at: start + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'instagram', medium: '', campaign: '', name, phone: '', line_user_id: '', attended: '', outcome: '' });
    return ev;
  };
  const ev = seed('web', '甲野');
  const rid = 'W' + String(start) + '_A_t6';
  d1.run(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, guest_name, trainer_id, start_at, end_at, session_min, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, changed_to, recorded_at_raw, b1_event_id, trainer_event_id,
    source_calendar_id, external_event_id, origin, import_run, created_at, updated_at, write_token)
    VALUES (?, NULL, ?, NULL, NULL, 'A', ?, ?, 90, 'trial', '体験', 1, 'booked', 1, 1, 0, 'unpaid', 0, 'trial', '', '', NULL, '0', ?, NULL, NULL, NULL, 'worker', NULL, ?, ?, 'seed')`,
    rid, rid, start, start + 90 * MIN, ev._id, NOW, NOW);
  const r = w.ctx.trialResultSave(TR.A, { trialId: ev._id, attended: 'no' });
  ok('T6-1 ★来なかった d1：D1 は cancelled・B1 の予定は消えた', r.success === true && row(rid).status === 'cancelled' && ev._deleted === true && !w.log()[0].noshow_kept, JSON.stringify([r, row(rid), w.log()[0].noshow_kept]));
  const ev2 = seed('web', '乙野');
  const r2 = w.ctx.trialResultSave(TR.A, { trialId: ev2._id, attended: 'no' });
  const lg = w.log().find((x) => x.trial_id === ev2._id);
  const ev3 = seed('web', '丙野');
  const rid3 = 'W' + String(start) + '_A_t63';
  d1.run(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, guest_name, trainer_id, start_at, end_at, session_min, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, changed_to, recorded_at_raw, b1_event_id, trainer_event_id,
    source_calendar_id, external_event_id, origin, import_run, created_at, updated_at, write_token)
    VALUES (?, NULL, ?, NULL, NULL, 'B', ?, ?, 90, 'trial', '体験', 1, 'booked', 1, 1, 0, 'unpaid', 0, 'trial', '', '', NULL, '0', ?, NULL, NULL, NULL, 'worker', NULL, ?, ?, 'seed')`,
    rid3, rid3, start, start + 90 * MIN, ev3._id, NOW, NOW);
  ev3._deleted = true;   // 予定が外から消えた
  const r3 = w.ctx.trialResultSave(TR.A, { trialId: ev3._id, attended: 'no' });
  ok('T6-3 ★予定が外から消えていても D1 は取り消す・元に戻せない・残したと言わない（関門②）', r3.success === true && row(rid3).status === 'cancelled' && r3.undoable === false && r3.kept === false, JSON.stringify([r3, row(rid3)]));
  ok('T6-2 ★D1 に行が無い → 予定は消さない・理由を残す', r2.success === true && ev2._deleted === false && /^D1_STATE_CONFLICT\|/.test(String(lg.noshow_kept)), JSON.stringify([r2, lg.noshow_kept]));
}
// T7
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = mk({ resvMode: 'ledger' });
  const r = create(w, 7, 14);
  const tk = w.tickets()[0] || {};
  ok('T7-1 ★ledger：確定を呼ばずに今どおり（resv_id なし・lbrid なし）', r.success === true && !w.resv.some((p) => p === '/resv/confirm') && !tk.resv_id
     && live(w, 'B1').length === 1 && live(w, 'B1')[0]._d.indexOf('lbrid') < 0, JSON.stringify([r, w.resv]));
  const r2 = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  ok('T7-2 ★ledger：取り消しも確定を呼ばずに消す', r2.success === true && !w.resv.some((p) => p === '/resv/confirm') && live(w, 'B1').length === 0, JSON.stringify(r2));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}
await d1.close();
done('設計105 S3 体験の招待・結果の W 検証');
