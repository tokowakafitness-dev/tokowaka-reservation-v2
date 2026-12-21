// 設計105 改訂4：後始末の拾い役（_lbS3Pickup・lbCalSyncTick の最後）を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-pickup.test.js
//   K1 予約の commit が届かない（confirmed・予定はある）→ 拾い役が commit・job は done・/resv/op は done・知らせの数
//   K2 予定が無い（作る前に止まった・人が消した）→ void・台帳があれば cancelled
//   K3 B1 だけある → 消して void
//   K4 予定はあるが他の埋まりが重なる → 消して void
//   K5 committed で台帳が書けなかった（release）→ 拾い役が台帳を足す（Worker の ID・記録日時）／K12 2回目は増えない（冪等）
//   K6 取消の confirmed（予定を消す前に止まった）→ commit・予定が消え台帳が cancelled
//   K7 変更の confirmed で新の予定が無い → void → 台帳の旧が confirmed に戻る（#23）
//   K8 担当替えの committed で元の担当の予定が残った → 拾い役が消す
//   K9 LP の体験（trial）の confirmed で予定がある → 消して void（commit しない）／K14 trial_hold も同じ
//   K10 読めないまま上限 → needs_owner・メール1通（氏名なし）
//   K11 モードが ledger → /resv/outbox を呼ばない
//   K0 配線（lbCalSyncTick の最後）
//   K15 取消で自分の予定が時刻をずらされている → 当てない（job は済みにしない・予定は残す）
//   K16 振替権のシートの古い used_at・note を D1 に合わせる（NULL＝空も）
//   K17 画面の照会（lbResvOpState・line_resvOp）：状態だけ・d1 でなければ d1:false・opId が無ければ断る
//   K13 reserve_many 7件（job 21）の confirmed → 1回目は20件を借りて op 全体を判定・commit → 2回目で残りの job
import vm from 'node:vm';
import { startD1 } from './_resv-bridge.mjs';
import { makeWorld, shift, B1, TR, LB } from './_gas-s3-world.mjs';
// GAS は本番でスクリプトの時刻帯（Asia/Tokyo）で日時を読む（_lbParseResvDate）。検査の機械の時刻帯（CI は UTC）に左右されないよう固定する
//   2026-12-21：CI（UTC）で K8（担当替え）だけが TRAINER_EVENT_UNCLEAR で落ちた（手元の JST では通る）
process.env.TZ = 'Asia/Tokyo';
import { at } from './_resv-s3-fixture.mjs';
import { pluckVarFrom } from './_gas-lock-src.js';
import { RESV_RULES_VER } from '../src/routes/resv-confirm.js';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const SAMA = '様';
const CUST = { M001: 'テスト 太郎', M002: 'テスト 花子', M003: 'テスト 三郎' };
const cust = (id, ct) => ({ customerId: id, customerName: CUST[id], contractType: ct || '通常', lineUserId: 'U' + '0'.repeat(32) });
const iso = (ms) => new Date(ms).toISOString();
const phase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const jobs = (opId) => d1.q('SELECT kind, status FROM booking_outbox WHERE op_id = ? ORDER BY n', opId);
//   リースを切らす（拾い役が借りられる時刻にする）。他の op は動かさない
const expire = (opId) => d1.run("UPDATE booking_outbox SET lease_until = 0, next_at = 0 WHERE op_id = ? AND status IN ('running','pending')", opId);
const ackFail = (p, b) => (p === '/resv/ack' && b.commit === true ? { getResponseCode: () => 500, getContentText: () => '' } : null);
function world(day, o = {}) {
  const mails = [], cn = [];
  const w = makeWorld(Object.assign({ d1, fns: ['_lbRaSetTanto', '_lbS3PickupWithLock'].concat(o.fns || []), extra: Object.assign({
    _lbHealMail: (s, b) => { mails.push({ s, b }); return true; },
    _lbCnReady: () => ({ ok: true, sheet: { getLastRow: () => cn.length + 1, getRange: (r, c, nr) => ({ getValues: () => cn.slice(r - 2, r - 2 + nr).map((x) => [x[c - 1]]) }), appendRow: (row) => { cn.push(row.slice()); } } }),
  }, o.extra || {}) }, o.w || {}));
  vm.runInContext(pluckVarFrom(LB, 'MAP_COL'), w.ctx);
  const map = [['h']].concat(Object.keys(CUST).map((id) => ['U' + '0'.repeat(32), id, CUST[id], '', '', '', 'active', 'verified']));
  const mapSheet = { getLastRow: () => map.length, getRange: (r, c, nr, nc) => ({ getValues: () => map.slice(r - 1, r - 1 + nr).map((x) => { const y = x.slice(c - 1, c - 1 + nc); while (y.length < nc) y.push(''); return y; }) }) };
  const orig = w.out._lbSheet;
  w.out._lbSheet = (n) => (n === 'customer_line_map' ? mapSheet : orig(n));
  w.out.LINE_BOOKING = { RESV_SHEET: 'line_reservations', MAP_SHEET: 'customer_line_map' };
  const tcs = w.out._lbSheet('transfer_credits');
  w.out._lbTcreditSheet = () => tcs;
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  shift(w.st, 'tcalA', at(day, 7), at(day, 23));
  w.mails = mails; w.cn = cn;
  w.fetchOff = false;
  w.pick = () => { w.st.fetched.length = 0; return w.ctx._lbS3Pickup(Date.now()); };
  return w;
}
const mine = (w, cal) => w.st.live(cal).filter((e) => e.title !== '出勤');
//   予約を同期の経路で入れる（hook で失敗を注入）。返す opId
function reserve(w, id, day, h, opId, hook) {
  w.hook = hook || null;
  return w.ctx._lbReserveCoreImpl(cust(id), { trainerId: 'B', startISO: iso(at(day, h)), opId }, 'line');
}
function hookWorld(day, o = {}) {
  const box = { hook: null };
  const w = world(day, Object.assign({}, o, { w: Object.assign({ fetchHook: (p, b, st) => (box.hook ? box.hook(p, b, st) : null) }, o.w || {}) }));
  w.box = box;
  return w;
}
const rsv = (w, id, day, h, opId, hook) => { w.box.hook = hook || null; const r = w.ctx._lbReserveCoreImpl(cust(id), { trainerId: 'B', startISO: iso(at(day, h)), opId }, 'line'); w.box.hook = null; return r; };

// K1
{
  const w = hookWorld(3);
  const r = rsv(w, 'M001', 3, 10, 'Gpick-k1-000000001', ackFail);
  ok('K1-0 準備：commit が届かず OUTCOME_PENDING・op は confirmed', r.code === 'OUTCOME_PENDING' && phase('Gpick-k1-000000001') === 'confirmed', JSON.stringify(r));
  const rid = d1.q("SELECT reservation_id FROM bookings WHERE write_token = 'Gpick-k1-000000001'")[0].reservation_id;
  expire('Gpick-k1-000000001');
  const p = w.pick();
  ok('K1-1 ★拾い役が commit・job は全部 done', phase('Gpick-k1-000000001') === 'committed' && jobs('Gpick-k1-000000001').every((j) => j.status === 'done'), JSON.stringify([p, jobs('Gpick-k1-000000001')]));
  ok('K1-2 ★台帳1行（Worker の ID）・予定は B1・担当に1つずつのまま', w.st.ledger.length === 1 && w.st.ledger[0][8] === rid && mine(w, B1).length === 1 && mine(w, 'tcalB').length === 1, JSON.stringify(w.st.ledger));
  const q = d1.post('/resv/op', { opId: 'Gpick-k1-000000001' });
  ok('K1-3 /resv/op は done', q.state === 'done' || q.status === 'done' || q.result === 'done', JSON.stringify(q));
  ok('K1-4 ★知らせ：同期の経路で書けなかった確定1件（メール1通・氏名なし）', p.maybeLost === 1 && w.mails.length === 1 && w.mails[0].b.indexOf('テスト') < 0 && w.mails[0].b.indexOf('M001') < 0, JSON.stringify(w.mails));
  ok('K1-5 ロックは放した', w.st.owner === null);
}
//   準備：予約を同期の経路で入れて commit だけ落とす（confirmed・予定はある）
function pending(day, opId, cid) {
  const w = hookWorld(day);
  const r = rsv(w, cid || 'M001', day, 10, opId, ackFail);
  if (r.code !== 'OUTCOME_PENDING' || phase(opId) !== 'confirmed') throw new Error('準備に失敗: ' + JSON.stringify(r));
  w.rid = d1.q('SELECT reservation_id FROM bookings WHERE write_token = ?', opId)[0].reservation_id;
  expire(opId);
  return w;
}
const bkStatus = (rid) => (d1.q('SELECT status FROM bookings WHERE reservation_id = ?', rid)[0] || {}).status;
// K2
{
  const w = pending(4, 'Gpick-k2-000000001');
  for (const c of [B1, 'tcalB']) for (const e of mine(w, c)) e.deleted = true;   // 予定を作る前に止まったのと同じ形
  const p = w.pick();
  ok('K2-1 ★予定なし → void・行は cancelled・（同期の経路が台帳まで書いていれば）台帳は cancelled', phase('Gpick-k2-000000001') === 'voided' && bkStatus(w.rid) === 'cancelled' && w.st.ledger.length === 1 && w.st.ledger[0][6] === 'cancelled' && p.voided === 1, JSON.stringify(p));
  ok('K2-2 void の前に予定を消しに行かない・知らせなし', w.mails.length === 0 && p.maybeLost === 0);
}
// K3
{
  const w = pending(5, 'Gpick-k3-000000001');
  for (const e of mine(w, 'tcalB')) e.deleted = true;
  const p = w.pick();
  ok('K3-1 ★B1 だけ → B1 の予定を消して void', phase('Gpick-k3-000000001') === 'voided' && mine(w, B1).length === 0 && p.voided === 1, JSON.stringify([p, mine(w, B1)]));
}
// K4
{
  const w = pending(6, 'Gpick-k4-000000001');
  w.st.addEvent(B1, '手で入れた予定', at(6, 10), at(6, 11));
  const p = w.pick();
  ok('K4-1 ★他の埋まりが重なる → 自分の予定を消して void（手の予定は残る）', phase('Gpick-k4-000000001') === 'voided' && mine(w, B1).length === 1 && mine(w, B1)[0].title === '手で入れた予定'
     && mine(w, 'tcalB').length === 0 && w.st.ledger[0][6] === 'cancelled', JSON.stringify([p, mine(w, B1)]));
}
// K5・K12
{
  const w = hookWorld(7);
  const r = rsv(w, 'M001', 7, 10, 'Gpick-k5-000000001');
  ok('K5-0 準備：予約は committed', r.success === true && phase('Gpick-k5-000000001') === 'committed', JSON.stringify(r));
  const L0 = w.st.ledger[0].slice();
  w.st.ledger.length = 0;   // 台帳が書けなかったのと同じ形（ledger の job を拾い役へ）
  const back = () => d1.run("UPDATE booking_outbox SET status = 'pending', next_at = 0, lease_token = NULL, lease_until = NULL, attempts = 0 WHERE op_id = 'Gpick-k5-000000001' AND kind = 'ledger'");
  back();
  const p = w.pick();
  ok('K5-1 ★拾い役が台帳を足す（同期の経路と同じ値）・job は done', w.st.ledger.length === 1 && JSON.stringify(w.st.ledger[0]) === JSON.stringify(L0)
     && jobs('Gpick-k5-000000001').every((j) => j.status === 'done') && p.applied === 1, JSON.stringify([p, w.st.ledger[0], L0]));
  back();
  w.pick();
  ok('K12-1 ★2回目も台帳は1行（冪等）', w.st.ledger.length === 1 && JSON.stringify(w.st.ledger[0]) === JSON.stringify(L0), JSON.stringify(w.st.ledger));
}
// K6
{
  const w = hookWorld(8);
  const r = rsv(w, 'M001', 8, 10, 'Gpick-k6-000000001');
  const rid = r.reservationId;
  const c = d1.post('/resv/confirm', { op: 'cancel', opId: 'Gpick-k6-000000002', actor: 'customer', customerId: 'M001', rulesVer: RESV_RULES_VER, reservationId: rid,
    expectStart: at(8, 10), outcome: 'free', cancelNote: { reasonKey: '', trainerReason: '', note: '', notified: 'slot' } });
  ok('K6-0 準備：取消は Worker で確定（GAS はその後に止まった）', c.success === true && phase('Gpick-k6-000000002') === 'confirmed', JSON.stringify(c));
  expire('Gpick-k6-000000002');
  const p = w.pick();
  ok('K6-1 ★判定の無い op は commit して当てる：予定が消え・台帳は cancelled・job は done', phase('Gpick-k6-000000002') === 'committed' && mine(w, B1).length === 0 && mine(w, 'tcalB').length === 0
     && w.st.ledger[0][6] === 'cancelled' && jobs('Gpick-k6-000000002').every((j) => j.status === 'done'), JSON.stringify([p, jobs('Gpick-k6-000000002'), w.st.ledger[0]]));
}
// K7
{
  const w = hookWorld(9);
  const r = rsv(w, 'M001', 9, 10, 'Gpick-k7-000000001');
  const c = d1.post('/resv/confirm', { op: 'change', opId: 'Gpick-k7-000000002', actor: 'customer', customerId: 'M001', rulesVer: RESV_RULES_VER, reservationId: r.reservationId,
    expectStart: at(9, 10), outcome: 'free', item: { startAt: at(9, 14), sessionMin: 60, bookType: '通常' } });
  ok('K7-0 準備：変更は Worker で確定・新の予定は無い', c.success === true && phase('Gpick-k7-000000002') === 'confirmed', JSON.stringify(c));
  w.st.ledger[0][6] = 'changed';   // 同期の経路が旧を changed のまま返した形（_s3Pending）
  expire('Gpick-k7-000000002');
  const p = w.pick();
  ok('K7-1 ★void → D1 の旧は booked・台帳の旧は confirmed に戻る（#23）', phase('Gpick-k7-000000002') === 'voided' && bkStatus(r.reservationId) === 'booked'
     && w.st.ledger[0][6] === 'confirmed' && w.st.ledger[0][8] === r.reservationId, JSON.stringify([p, w.st.ledger[0]]));
  ok('K7-2 旧の予定はそのまま', mine(w, B1).length === 1 && mine(w, B1)[0].tags.lbResId === r.reservationId);
}
// K8
{
  const FNS = ['reassignReservationTrainer', '_lbReassignCore', '_lbReassignMode', '_lbRaTitle', '_lbRaDesc', '_lbRaHasCid', '_lbRaStartMs', '_lbRaTag',
    '_lbRaIsTrainerEv', '_lbRaB1Kind', '_lbRaNg'];
  const w = hookWorld(10, { fns: FNS, w: { actorTrainer: { trainerId: 'O', role: 'owner', name: 'オーナ' }, props: { LB_RESV_MODE: 'd1', LB_RESV_CUTOVER: JSON.stringify({ dir: 'd1', step: 'done' }), LB_REASSIGN: 'on' } } });
  vm.runInContext(LB.match(/^var LB_REASSIGN = .*;/m)[0], w.ctx);
  const r = rsv(w, 'M002', 10, 10, 'Gpick-k8-000000001');
  const oldEv = mine(w, 'tcalB')[0];
  const a = w.ctx.reassignReservationTrainer('Uact', r.reservationId, 'A', 'B', { opId: 'Gpick-k8-000000002' });
  ok('K8-0 準備：担当替えは成功（元の予定は消えた）', a.success === true && phase('Gpick-k8-000000002') === 'committed' && mine(w, 'tcalB').length === 0, JSON.stringify(a));
  w.st.cals.tcalB.find((e) => e.id === oldEv.id).deleted = false;   // 元の予定が消せなかった形
  d1.run("UPDATE booking_outbox SET status = 'pending', next_at = 0, lease_token = NULL, lease_until = NULL WHERE op_id = 'Gpick-k8-000000002' AND kind = 'cal_trainer'");
  const p = w.pick();
  ok('K8-1 ★拾い役が元の担当の予定を消す・新しい担当の予定は残る・job は done', mine(w, 'tcalB').length === 0 && mine(w, 'tcalA').length === 1
     && jobs('Gpick-k8-000000002').every((j) => j.status === 'done'), JSON.stringify([p, jobs('Gpick-k8-000000002')]));
}
// K9・K14
{
  const w = hookWorld(11);
  w.box.hook = ackFail;
  const lp = w.ctx._lbS3LpTrial({ trainer: TR.B, start: new Date(at(11, 10)), end: new Date(at(11, 11)), b1Title: '[RESERVED] 体験_テスト_X' + SAMA, b1Desc: 'd', trTitle: '✅ X', trDesc: 'd', opId: 'Gpick-k9-000000001' });
  w.box.hook = null;
  ok('K9-0 準備：LP の体験は commit が届かず confirmed・予定はある', lp.ok === false && phase('Gpick-k9-000000001') === 'confirmed' && mine(w, B1).length === 1, JSON.stringify(lp));
  expire('Gpick-k9-000000001');
  const p = w.pick();
  ok('K9-1 ★trial は commit しない：予定を消して void', phase('Gpick-k9-000000001') === 'voided' && mine(w, B1).length === 0 && mine(w, 'tcalB').length === 0 && p.commit === 0, JSON.stringify(p));
  const w2 = hookWorld(12, { extra: { _lbAdminB1Busy: () => false } });
  w2.box.hook = ackFail;
  const calB1 = w2.out.CalendarApp.getCalendarById(B1);
  const h = w2.ctx._lbS3Hold({ op: 'trial_hold', opId: 'Gpick-k14-00000001', trainer: { trainerId: 'O', role: 'owner' }, g: { start: new Date(at(12, 10)), end: new Date(at(12, 11)), tr: TR.B, calB1 },
    b1Title: '体験の仮押さえ', trTitle: '体験の仮押さえ', desc: 'd', bookType: '体験', guest: '', channel: 'trial_hold', needTrainer: true });
  w2.box.hook = null;
  ok('K14-0 準備：招待の仮押さえは confirmed・予定はある', h.ok === false && phase('Gpick-k14-00000001') === 'confirmed' && mine(w2, B1).length === 1, JSON.stringify(h));
  expire('Gpick-k14-00000001');
  w2.pick();
  ok('K14-1 ★trial_hold も commit しない：予定を消して void', phase('Gpick-k14-00000001') === 'voided' && mine(w2, B1).length === 0 && mine(w2, 'tcalB').length === 0);
}
// K10
{
  const w = pending(13, 'Gpick-k10-00000001');
  d1.run("UPDATE booking_outbox SET attempts = 6 WHERE op_id = 'Gpick-k10-00000001'");
  const real = w.out.CalendarApp.getCalendarById;
  w.out.CalendarApp = { getCalendarById: (id) => { const c = real(id); return c ? Object.assign({}, c, { getEvents: () => { throw new Error('read'); } }) : c; } };
  const p = w.pick();
  ok('K10-1 ★読めないまま上限 → needs_owner', phase('Gpick-k10-00000001') === 'needs_owner' && p.owner.length === 1, JSON.stringify(p));
  ok('K10-2 ★メール1通・日時と担当と op だけ（氏名・顧客ID なし）', w.mails.length === 1 && w.mails[0].b.indexOf('Gpick-k10-00000001') >= 0 && w.mails[0].b.indexOf('テスト 二郎') >= 0
     && w.mails[0].b.indexOf('太郎') < 0 && w.mails[0].b.indexOf('M001') < 0, JSON.stringify(w.mails));
}
// K11
{
  const w = world(14, { w: { props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: null } } });
  const p = w.pick();
  ok('K11-1 ★ledger の間は何もしない（/resv/outbox を呼ばない・ロックも取らない）', p.skip === 'mode' && w.st.fetched.length === 0 && w.st.owner === null, JSON.stringify(p));
}
// K13
{
  const w = world(15);
  const bt = w.ctx._lbBookTypePrefix('line', 'pair', 'ペア', 'ticket', '', null).replace(/_$/, '');
  const items = [];
  for (let k = 0; k < 7; k++) items.push({ trainerId: 'B', startAt: at(15 + k, 10), sessionMin: 60, bookType: bt, attendeeCount: 1, channel: 'line' });
  const c = d1.post('/resv/confirm', { op: 'reserve_many', opId: 'Gpick-k13-00000001', actor: 'customer', customerId: 'M003', rulesVer: RESV_RULES_VER, items });
  ok('K13-0 準備：reserve_many 7件は Worker で確定（job 21）', c.success === true && jobs('Gpick-k13-00000001').length === 21, JSON.stringify(c).slice(0, 300));
  const rows = d1.q("SELECT reservation_id, start_at, end_at FROM bookings WHERE write_token = 'Gpick-k13-00000001' ORDER BY start_at");
  for (const r of rows) for (const cal of [B1, 'tcalB']) {   // 同期の経路が予定を作り終えて commit の前に止まった形
    shift(w.st, 'tcalB', Number(r.start_at) - 3 * 3600000, Number(r.start_at) + 13 * 3600000);
    w.st.addEvent(cal, cal === B1 ? '[RESERVED] チケット_テスト_' + CUST.M003 + SAMA + '_line' : '✅ ' + CUST.M003 + SAMA + '｜セッション_line', Number(r.start_at), Number(r.end_at),
      { desc: 'lbrid：' + r.reservation_id, tags: { lbResId: r.reservation_id } });
  }
  expire('Gpick-k13-00000001');
  const p1 = w.pick();
  const st1 = jobs('Gpick-k13-00000001');
  ok('K13-1 ★1回目：op 全体（7行）を判定して commit・借りた20件は done', phase('Gpick-k13-00000001') === 'committed' && st1.filter((j) => j.status === 'done').length === 20, JSON.stringify([p1, st1]));
  const p2 = w.pick();
  ok('K13-2 ★2回目：残りの job を当てる・台帳7行', jobs('Gpick-k13-00000001').every((j) => j.status === 'done') && w.st.ledger.length === 7, JSON.stringify([p2, w.st.ledger.length]));
}

// K15
{
  const w = hookWorld(23);
  const r = rsv(w, "M002", 23, 10, "Gpick-k15-00000001"); if (!r.success) console.log("K15 準備", JSON.stringify(r));
  d1.post('/resv/confirm', { op: 'cancel', opId: 'Gpick-k15-00000002', actor: 'customer', customerId: 'M002', rulesVer: RESV_RULES_VER, reservationId: r.reservationId,
    expectStart: at(23, 10), outcome: "free", cancelNote: { reasonKey: '', trainerReason: '', note: '', notified: 'slot' } });
  const b = mine(w, B1)[0]; b.s += 2 * 3600000; b.e += 2 * 3600000;   // 人が B1 の予定を2時間ずらした
  expire('Gpick-k15-00000002');
  w.pick();
  const j = jobs('Gpick-k15-00000002');
  ok('K15-1 ★ずれた自分の予定は消さず、cal_b1 の job は済みにしない（他の job は済み）', mine(w, B1).length === 1 && j.find((x) => x.kind === 'cal_b1').status !== 'done'
     && j.find((x) => x.kind === 'ledger').status === 'done', JSON.stringify(j));
}
// K16
{
  const w = world(24);
  w.st.tc.push(['M001', '2026/01/01 10:00', '2026/01/07 23:59', '2026/01/03 10:00', 'Wsrc_k16', '古い備考']);
  const okc = w.ctx._lbS3CreditConverge({ credit_id: 'C1', customer_id: 'M001', granted_at: Date.UTC(2026, 0, 1, 1), expires_at: Date.UTC(2026, 0, 7, 14, 59), used_at: null, source_reservation_id: 'Wsrc_k16', note: null });
  ok('K16-1 ★D1 が使っていない・備考なし → シートの used_at・備考を空に', okc === true && w.st.tc[0][3] === '' && w.st.tc[0][5] === '' && w.st.tc[0][2] === '2026/01/07 23:59', JSON.stringify(w.st.tc[0]));
}

// K17
{
  const w = world(25);
  const r1 = w.ctx.lbResvOpState('Gpick-k1-000000001', false);
  const r2 = w.ctx.lbResvOpState('Gpick-k2-000000001', false);
  ok('K17-1 ★d1：committed は done・voided は not_done・中身は状態だけ', r1.success === true && r1.d1 === true && r1.state === 'done' && r2.state === 'not_done'
     && Object.keys(r1).sort().join(',') === 'd1,state,success', JSON.stringify([r1, r2]));
  const r3 = w.ctx.lbResvOpState('0f8fad5b-d9cb-469f-a165-70867728950f', true);
  ok('K17-2 ★無い op に settle → not_done（墓標）', r3.state === 'not_done' && phase('0f8fad5b-d9cb-469f-a165-70867728950f') === 'settled', JSON.stringify(r3));
  ok('K17-3 opId が無い → BAD_OP_ID（Worker を呼ばない）', w.ctx.lbResvOpState(undefined, false).code === 'BAD_OP_ID');
  const wl = world(25, { w: { props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: null } } });
  const r4 = wl.ctx.lbResvOpState('0f8fad5b-d9cb-469f-a165-70867728950e', true);
  ok('K17-4 ★ledger → d1:false（Worker を呼ばない＝画面は今の照合へ）', r4.success === true && r4.d1 === false && wl.st.fetched.length === 0, JSON.stringify(r4));
  const LBs = (await import('node:fs')).readFileSync(new URL('../../gas/LineBooking.js', import.meta.url), 'utf8');
  ok('K17-5 ★入口の case は opId を _lbScreenOpRef に通す（UUID v4＋まとめて予約の #n・sk だけ）', /case 'line_resvOp':\s*return lbResvOpState\(_lbScreenOpRef\(params\.opId\), params\.settle === '1'\);/.test(LBs));
  const ref = new Function(LBs.match(/function _lbScreenOpRef\(v\) \{[\s\S]*?\n\}/)[0] + '; return _lbScreenOpRef;')();
  const U = '0f8fad5b-d9cb-469f-a165-70867728950e';
  ok('K17-6 ★照会の形：UUID・UUID#2・UUID#2s1 は通す・短い値・別の形は通さない', ref(U) === U && ref(U + '#2') === U + '#2' && ref(U + '#2s1') === U + '#2s1'
     && ref('Gpick-k1-000000001') === undefined && ref(U + '#x') === undefined && ref(U + '#123') === undefined);
}

// K0 配線：lbCalSyncTick の最後（体験の知らせの後・return の前）で呼ぶ・例外を外へ出さない
{
  const PTE = (await import('node:fs')).readFileSync(new URL('../../gas/PushToEdge.js', import.meta.url), 'utf8');
  const body = PTE.slice(PTE.indexOf('function lbCalSyncTick('), PTE.indexOf('function _lbCalSyncCore('));
  ok('K0-1 ★lbCalSyncTick の最後に try の中で _lbS3Pickup(_wsT0)', /lbTrialNoticeStage\(_wsT0\);[^\n]*\n(\s*\/\/[^\n]*\n)*\s*try \{ if \(typeof _lbS3Pickup === 'function'\) _lbS3Pickup\(_wsT0\); \} catch \(eS3\) \{\}\n\s*return r;/.test(body), body.slice(-400));
}

await d1.close();
console.log(`\n${fail ? '❌' : '✅'} 設計105 改訂4 拾い役 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
