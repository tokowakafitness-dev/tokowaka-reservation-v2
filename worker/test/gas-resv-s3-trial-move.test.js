// 設計105 改訂6：招待の体験の日時を変える（trialInviteMove）の d1 の経路と Worker の op trial_move を入口から通す
//   GAS は本物のソースを vm で（_trial-harness.mjs の d1 の道・拾い役も本物）・Worker は本物の SQLite（_resv-bridge.mjs）
//   実行: node worker/test/gas-resv-s3-trial-move.test.js
//   X1 S3 の招待（券に resv_id）：確定 → 動かす → commit・D1 の行・予定・券が新しい時刻（同じ予定 ID）
//   X1b 確定済み（used）：お客様へ変更の LINE が1通
//   X2 取り込んだ招待（券に resv_id なし・b1EventId で指す）
//   X3・X4 D1 だけにある施設・同じ担当の埋まり → Worker が SLOT_TAKEN・何も動かない
//   X5 B1 に D1 の知らない埋まり → void・SLOT_TAKEN・D1 は元の時刻
//   X6 動かした後の2回目の読みで埋まり → 予定を元へ・void
//   X7 setTime が黙って動かない → 元へ・void・BUSY
//   X8 Worker に届かない → OUTCOME_PENDING・何も動かない
//   X9 commit の ack が届かない → 成功・op は confirmed → 拾い役が券で commit
//   X10 GAS が途中で止まった（予定は新しい・券は元）→ 拾い役が予定を元へ → void
//   X11 void：元の時刻が D1 で埋まっていれば SLOT_TAKEN・行は新しい時刻のまま
//   X12 担当が期待と違う・LP の体験（channel trial）・開始を過ぎた → STATE_CONFLICT
//   X13 ledger：Worker を呼ばない
//   ★値は架空
import { startD1 } from './_resv-bridge.mjs';
import { world, counter, TR, MIN, USER, NAME } from './_trial-harness.mjs';
import { at } from './_resv-s3-fixture.mjs';

const { ok, done } = counter();
const d1 = await startD1();
d1.seedS3();
const NOW = Date.now();
const ISO = (ms) => new Date(ms).toISOString();
const phase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const row = (rid) => d1.q('SELECT start_at, end_at, status, b1_event_id, trainer_event_id, write_token FROM bookings WHERE reservation_id = ?', rid)[0] || {};
const lastMoveOp = () => (d1.q("SELECT op_id FROM booking_ops WHERE op_kind = 'trial_move' ORDER BY created_at DESC, rowid DESC LIMIT 1")[0] || {}).op_id;
const moveOps = () => d1.q("SELECT COUNT(*) AS n FROM booking_ops WHERE op_kind = 'trial_move'")[0].n;
const live = (w, c) => w.live(c).filter((e) => !/^出勤/.test(e._t));
function mk(o = {}) { const w = world(Object.assign({ now: NOW, d1 }, o)); w.on('LB_TRIAL_INVITE'); w.on('LB_TRIAL_MOVE', 'on'); return w; }
const create = (w, day, h) => w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: ISO(at(day, h)) });
const move = (w, tk, ms) => w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(ms) });
const D90 = 90 * MIN;
function seedRow(rid, tr, s, e, o = {}) {
  d1.run(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, guest_name, trainer_id, start_at, end_at, session_min, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, changed_to, recorded_at_raw, b1_event_id, trainer_event_id,
    source_calendar_id, external_event_id, origin, import_run, created_at, updated_at, write_token)
    VALUES (?, NULL, ?, NULL, NULL, ?, ?, ?, 90, ?, ?, 1, 'booked', ?, ?, 0, 'unknown', 1, ?, '', '', NULL, '', ?, ?, NULL, NULL, ?, NULL, ?, ?, 'seed')`,
    rid, rid, tr, s, e, o.kind || 'trial', o.bookType == null ? '体験' : o.bookType, o.fac == null ? 1 : o.fac, o.trn == null ? 1 : o.trn, o.channel || 'trial_hold',
    o.b1 || null, o.tr || null, o.origin || 'calendar', NOW, NOW);
}
//   S3 の招待を1つ作る（d1 の trial_hold）
function invite(day, h, o = {}) {
  const w = mk(o.world);
  const r = create(w, day, h);
  if (!r.success) throw new Error('作れない ' + JSON.stringify(r));
  return { w, tk: w.tickets()[0] };
}

// X1
{
  const { w, tk } = invite(2, 14);
  const b1 = live(w, 'B1')[0], ta = live(w, 'calA')[0];
  const NS = at(2, 17);
  const r = move(w, tk, NS);
  const op = lastMoveOp(), x = row(tk.resv_id), t2 = w.tickets()[0];
  ok('X1-1 ★成功・D1 の行が新しい時刻・op は committed', r.success === true && x.start_at === NS && x.end_at === NS + D90 && x.status === 'booked' && phase(op) === 'committed', JSON.stringify([r, x, phase(op)]));
  ok('X1-2 ★同じ予定 ID のまま新しい時刻・券も新しい時刻', live(w, 'B1').length === 1 && live(w, 'B1')[0] === b1 && b1._s === NS && ta._s === NS && t2.start_at === NS && t2.hold_b1_id === b1._id
     && x.b1_event_id === b1._id && x.trainer_event_id === ta._id);
  ok('X1-3 outbox の job は done・ロックは放した', d1.q("SELECT COUNT(*) AS n FROM booking_outbox WHERE op_id = ? AND status <> 'done'", op)[0].n === 0 && w.held === false);
}
// X1b 確定済み
{
  //   確定：URL の鍵は作った応答から取り直す
  const w2 = mk();
  const cr = create(w2, 3, 16);
  const inv = String(cr.url).split('?inv=')[1];
  const c = w2.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  const tk2 = w2.tickets()[0];
  w2.fetches.length = 0;
  const r = move(w2, tk2, at(3, 19));
  ok('X1b-1 ★確定済みも動かせる・D1 は新しい時刻・お客様へ LINE 1通', c.success === true && r.success === true && r.status === 'used' && row(tk2.resv_id).start_at === at(3, 19)
     && w2.fetches.filter((f) => f.to === USER).length === 1 && r.notice === 'sent', JSON.stringify([c, r]));
}
// X2 取り込んだ招待（券に resv_id なし・D1 の行は 'C'…・b1_event_id で指す）
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = mk({ resvMode: 'ledger' });
  create(w, 4, 14);
  const tk = w.tickets()[0];
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
  w.props.set('LB_RESV_MODE', 'd1'); w.props.set('LB_RESV_CUTOVER', JSON.stringify({ dir: 'd1', step: 'done' })); w.run('_LB_RESV_TRUTH_SEEN = null;');
  seedRow('Cx2import0000000001', 'A', Number(tk.start_at), Number(tk.end_at), { b1: tk.hold_b1_id, tr: tk.hold_tr_id });
  const NS = at(4, 17);
  const r = move(w, tk, NS);
  ok('X2-1 ★取り込んだ招待も b1EventId で動かせる・D1 の行が新しい時刻・committed', r.success === true && !tk.resv_id && row('Cx2import0000000001').start_at === NS && phase(lastMoveOp()) === 'committed'
     && live(w, 'B1')[0]._s === NS, JSON.stringify([r, row('Cx2import0000000001')]));
}
// X3 D1 だけにある施設の埋まり（別の担当）
{
  const { w, tk } = invite(5, 14);
  const NS = at(5, 17), n0 = moveOps();
  seedRow('Cx3other00000000001', 'B', NS, NS + 60 * MIN, { kind: 'admin_hold', bookType: '', channel: 'admin_hold' });
  const r = move(w, tk, NS);
  ok('X3-1 ★施設の重なり → SLOT_TAKEN・D1・予定・券は元のまま・op は残らない', r.success === false && r.code === 'SLOT_TAKEN' && row(tk.resv_id).start_at === at(5, 14) && live(w, 'B1')[0]._s === at(5, 14)
     && w.tickets()[0].start_at === at(5, 14) && moveOps() === n0, JSON.stringify(r));
}
// X4 同じ担当の埋まり（施設は使わない行）
{
  const { w, tk } = invite(6, 14);
  const NS = at(6, 17);
  seedRow('Cx4sametr0000000001', 'A', NS, NS + 60 * MIN, { kind: 'block', bookType: '', channel: 'block', fac: 0 });
  const r = move(w, tk, NS);
  ok('X4-1 ★同じ担当の重なり → SLOT_TAKEN・動かない', r.success === false && r.code === 'SLOT_TAKEN' && row(tk.resv_id).start_at === at(6, 14) && live(w, 'calA')[0]._s === at(6, 14), JSON.stringify(r));
}
// X5 B1 に D1 の知らない埋まり
{
  const { w, tk } = invite(7, 14);
  const NS = at(7, 17);
  w.cals.B1._make('[RESERVED] 通常_テスト_他の人_line', NS, NS + 60 * MIN, '');
  const r = move(w, tk, NS);
  const op = lastMoveOp();
  ok('X5-1 ★B1 の埋まり → void・SLOT_TAKEN・D1 は元の時刻・予定も元', r.success === false && r.code === 'SLOT_TAKEN' && phase(op) === 'voided' && row(tk.resv_id).start_at === at(7, 14)
     && live(w, 'B1').find((e) => e._id === tk.hold_b1_id)._s === at(7, 14), JSON.stringify([r, phase(op), row(tk.resv_id)]));
}
// X6 動かした後に B1 に埋まりが入る（2回目の読み）
{
  const { w, tk } = invite(8, 14);
  const NS = at(8, 17);
  let once = false;
  w.fail.setTime = (id) => { if (id === 'B1' && !once) { once = true; w.cals.B1._make('[RESERVED] 通常_テスト_後から_line', NS, NS + 60 * MIN, ''); } return false; };
  const r = move(w, tk, NS);
  w.fail.setTime = null;
  const op = lastMoveOp();
  ok('X6-1 ★2回目の読みで埋まり → 予定を元へ・void・SLOT_TAKEN・券は元', r.success === false && r.code === 'SLOT_TAKEN' && phase(op) === 'voided' && row(tk.resv_id).start_at === at(8, 14)
     && w.tickets()[0].start_at === at(8, 14) && live(w, 'calA')[0]._s === at(8, 14) && live(w, 'B1').find((e) => e._id === tk.hold_b1_id)._s === at(8, 14), JSON.stringify([r, phase(op)]));
}
// X7 setTime が黙って動かない
{
  const { w, tk } = invite(9, 14);
  w.fail.setTime = (id) => (id === 'calA' ? 'noop' : false);
  const r = move(w, tk, at(9, 17));
  w.fail.setTime = null;
  const op = lastMoveOp();
  ok('X7-1 ★動かない → 元へ・void・BUSY', r.success === false && r.code === 'BUSY' && phase(op) === 'voided' && row(tk.resv_id).start_at === at(9, 14) && live(w, 'B1')[0]._s === at(9, 14), JSON.stringify([r, phase(op)]));
}
// X8 Worker に届かない
{
  const { w, tk } = invite(10, 14);
  w.fail.resv = (url) => /\/resv\/confirm$/.test(url);
  const r = move(w, tk, at(10, 17));
  w.fail.resv = null;
  ok('X8-1 ★届かない → OUTCOME_PENDING・予定も券も動かない', r.success === false && r.code === 'OUTCOME_PENDING' && live(w, 'B1')[0]._s === at(10, 14) && w.tickets()[0].start_at === at(10, 14), JSON.stringify(r));
}
// X9 commit の ack が届かない → 成功・拾い役が券で commit
{
  const { w, tk } = invite(11, 14);
  const NS = at(11, 17);
  w.fail.resv = (url) => /\/resv\/ack$/.test(url);
  const r = move(w, tk, NS);
  w.fail.resv = null;
  const op = lastMoveOp();
  ok('X9-1 ★ack が届かない → 成功を返す・op は confirmed・予定と券は新しい時刻', r.success === true && phase(op) === 'confirmed' && w.tickets()[0].start_at === NS && live(w, 'B1')[0]._s === NS, JSON.stringify([r, phase(op)]));
  d1.run("UPDATE booking_outbox SET lease_until = 0, next_at = 0 WHERE op_id = ? AND status IN ('running','pending')", op);
  w.ctx._lbS3Pickup(Date.now());
  ok('X9-2 ★拾い役：券が新しい時刻・予定も新しい → commit・D1 は新しい時刻のまま', phase(op) === 'committed' && row(tk.resv_id).start_at === NS
     && d1.q("SELECT COUNT(*) AS n FROM booking_outbox WHERE op_id = ? AND status <> 'done'", op)[0].n === 0, JSON.stringify([phase(op), row(tk.resv_id)]));
}
// X9b 確定済みで commit の ack が届かない → お客様へはその場で送らない（unknown）→ 拾い役が commit してから1通だけ
{
  const w = mk();
  const cr = create(w, 16, 14);
  const c = w.ctx.trialInviteConfirm(USER, { inv: String(cr.url).split('?inv=')[1], ...NAME });
  const tk = w.tickets()[0], NS = at(16, 17);
  w.fetches.length = 0;
  w.fail.resv = (url) => /\/resv\/ack$/.test(url);
  const r = move(w, tk, NS);
  w.fail.resv = null;
  const op = lastMoveOp();
  ok('X9b-1 ★commit が分からない → 成功・notice は unknown・お客様へはまだ送らない', c.success === true && r.success === true && r.notice === 'unknown' && phase(op) === 'confirmed'
     && w.fetches.filter((f) => f.to === USER).length === 0, JSON.stringify([r, phase(op)]));
  d1.run("UPDATE booking_outbox SET lease_until = 0, next_at = 0 WHERE op_id = ? AND status IN ('running','pending')", op);
  const f0 = w.ctx.UrlFetchApp.fetch, heldAt = [];
  w.ctx.UrlFetchApp.fetch = (url, opt) => { if (!/\/resv\//.test(String(url))) heldAt.push(w.held); return f0(url, opt); };
  w.ctx._lbS3Pickup(Date.now());
  w.ctx._lbS3Pickup(Date.now());
  w.ctx.UrlFetchApp.fetch = f0;
  ok('X9b-3 ★拾い役の知らせはロックの外で送る', heldAt.length >= 1 && heldAt.every((h) => h === false), JSON.stringify(heldAt));
  ok('X9b-2 ★拾い役が commit してから、お客様へ新しい日時の LINE を1通だけ', phase(op) === 'committed' && w.fetches.filter((f) => f.to === USER).length === 1
     && /体験のご予約の日時を変更しました/.test(w.fetches.filter((f) => f.to === USER)[0].text), JSON.stringify(w.fetches.map((f) => f.to)));
}
// X10 GAS が途中で止まった（Worker の確定と予定の移動の後・券を書く前）＝予定は新しい・券は元・D1 は confirmed
{
  const { w, tk } = invite(12, 14);
  const NS = at(12, 17);
  const cf = w.run(`(function () { var tt = _lbTrialTicketT(), tk = _lbTrialFind(tt, 'ticket_id', '${tk.ticket_id}'); return _lbS3TrialMoveConfirm({ trainerId: 'A', role: 'trainer' }, tk, ${NS}, ${NS + D90}); })()`);
  live(w, 'B1')[0]._s = NS; live(w, 'B1')[0]._e = NS + D90; live(w, 'calA')[0]._s = NS; live(w, 'calA')[0]._e = NS + D90;
  const op = cf.opId;
  ok('X10-1 前提：D1 は confirmed・予定は新しい時刻・券は元の時刻', cf.ok === true && phase(op) === 'confirmed' && Number(w.tickets()[0].start_at) === at(12, 14), JSON.stringify(cf));
  d1.run("UPDATE booking_outbox SET lease_until = 0, next_at = 0 WHERE op_id = ? AND status IN ('running','pending')", op);
  w.ctx._lbS3Pickup(Date.now());
  ok('X10-2 ★拾い役：券が元の時刻 → 予定を元へ戻して void・D1 も元の時刻', phase(op) === 'voided' && row(tk.resv_id).start_at === at(12, 14) && live(w, 'B1')[0]._s === at(12, 14) && live(w, 'calA')[0]._s === at(12, 14),
     JSON.stringify([phase(op), row(tk.resv_id)]));
}
// X11 void：元の時刻が D1 で埋まっていれば戻さない
{
  const { w, tk } = invite(13, 14);
  const NS = at(13, 17);
  w.fail.resv = (url) => /\/resv\/ack$/.test(url);
  move(w, tk, NS);
  w.fail.resv = null;
  const op = lastMoveOp();
  seedRow('Cx11taken000000001', 'B', at(13, 14), at(13, 15), { kind: 'admin_hold', bookType: '', channel: 'admin_hold' });
  const v = d1.urlFetchApp().fetch('https://edge.example/resv/void', { method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': 'test-secret' }, payload: JSON.stringify({ opId: op }), muteHttpExceptions: true });
  const vb = JSON.parse(v.getContentText());
  ok('X11-1 ★元の時刻が埋まっている → void は SLOT_TAKEN・行は新しい時刻・op は confirmed', vb.success === false && vb.code === 'SLOT_TAKEN' && row(tk.resv_id).start_at === NS && phase(op) === 'confirmed', JSON.stringify(vb));
  d1.run("UPDATE bookings SET status = 'cancelled' WHERE reservation_id = 'Cx11taken000000001'");
}
// X12 Worker の断り（直に送る）
{
  const send = (b) => JSON.parse(d1.urlFetchApp().fetch('https://edge.example/resv/confirm', { method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': 'test-secret' },
    payload: JSON.stringify(Object.assign({ op: 'trial_move', actor: 'owner', rulesVer: Number(w0.ctx.LB_RESV_RULES_VER), ticketId: 'T20261201000000abcdef' }, b)), muteHttpExceptions: true }).getContentText());
  const w0 = mk();
  const S = at(14, 14);
  seedRow('Cx12tr000000000001', 'A', S, S + D90, { b1: 'evx12a' });
  seedRow('Cx12lp000000000001', 'A', at(14, 18), at(14, 18) + D90, { channel: 'trial', b1: 'evx12b' });
  const base = { expectStart: S, expectEnd: S + D90, startAt: at(14, 16), endAt: at(14, 16) + D90 };
  const a = send(Object.assign({ opId: 'Gtest-x12-000000001', reservationId: 'Cx12tr000000000001', expectTrainerId: 'B' }, base));
  const b = send({ opId: 'Gtest-x12-000000002', reservationId: 'Cx12lp000000000001', expectTrainerId: 'A', expectStart: at(14, 18), expectEnd: at(14, 18) + D90, startAt: at(14, 20), endAt: at(14, 20) + D90 });
  const c = send(Object.assign({ opId: 'Gtest-x12-000000003', b1EventId: 'evx12a', expectTrainerId: 'A' }, base, { expectStart: S + MIN }));
  ok('X12-1 ★担当が違う・LP の体験・開始が違う → STATE_CONFLICT（何も書かない）', a.code === 'STATE_CONFLICT' && b.code === 'STATE_CONFLICT' && c.code === 'STATE_CONFLICT'
     && row('Cx12tr000000000001').start_at === S && row('Cx12lp000000000001').start_at === at(14, 18), JSON.stringify([a, b, c]));
  const p = send({ opId: 'Gtest-x12-000000004', b1EventId: 'evx12a', expectTrainerId: 'A', expectStart: S, expectEnd: S + D90, startAt: S, endAt: S + D90 });
  ok('X12-2 新旧が同じ → BAD_START', p.code === 'BAD_START', JSON.stringify(p));
  const ok3 = send(Object.assign({ opId: 'Gtest-x12-000000005', b1EventId: 'evx12a', expectTrainerId: 'A' }, base));
  ok('X12-3 b1EventId で当たる・控えは trialMoved（元の時刻）', ok3.success === true && row('Cx12tr000000000001').start_at === at(14, 16)
     && JSON.parse(d1.q("SELECT result_json FROM booking_ops WHERE op_id = 'Gtest-x12-000000005'")[0].result_json).prev.trialMoved.start_at === S, JSON.stringify(ok3));
}
// X13 ledger
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = mk({ resvMode: 'ledger' });
  create(w, 15, 14);
  const tk = w.tickets()[0], n0 = moveOps();
  w.resv.length = 0;
  const r = move(w, tk, at(15, 17));
  ok('X13-1 ★ledger：Worker の確定を呼ばずに今どおり動かす', r.success === true && !w.resv.some((p) => p === '/resv/confirm') && moveOps() === n0 && live(w, 'B1')[0]._s === at(15, 17), JSON.stringify([r, w.resv]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}
await d1.close();
done('設計105 改訂6 体験の日時を動かす（trial_move）検証');
