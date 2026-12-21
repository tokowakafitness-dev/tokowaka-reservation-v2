// 設計105 S3 §4-1：予約（_lbReserveCoreImpl）の W の配線を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-reserve.test.js
//   R1 d1 で通る：Worker で確定 → 予定（lbrid・印）→ 台帳（Worker の ID・記録日時）→ ack commit（job は done・段は committed）
//   R2 カレンダーの判定が NG → 同じ op を void（D1 は取り消し・予定も台帳も無い）
//   R3 作った後の2回目の読みで他の予定と重なる → 自分の予定を消して void・SLOT_TAKEN
//   R4 void が届かない → OUTCOME_PENDING（D1 は confirmed のまま）
//   R5 台帳が書けない → 予約は成功・ledger の job は拾い役へ（pending）・予定は消さない
//   R6 GAS の残数が NG → Worker の確定は呼ばない・member-lag を聞く／追いついていなければ LEDGER_CATCHING_UP
//   R7 GAS が OK・Worker が残数で断る → NO_REMAINING・何も書かない・remain_diff を数える
//   R10 commit の ack が届かない → OUTCOME_PENDING
//   R8 ledger のまま：今どおり（確定を呼ばない・台帳の ID は 'L'…）／freeze：RESV_FROZEN・何も書かない
import { startD1 } from './_resv-bridge.mjs';
import { makeWorld, shift, statOf, B1 } from './_gas-s3-world.mjs';
import { at } from './_resv-s3-fixture.mjs';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const cust = { customerId: 'M001', customerName: 'テスト 太郎', contractType: '通常', lineUserId: 'U' + '0'.repeat(32) };
const iso = (ms) => new Date(ms).toISOString();
const opRow = (opId) => d1.q('SELECT json_extract(result_json, \'$.phase\') AS phase FROM booking_ops WHERE op_id = ?', opId)[0];
const bk = (rid) => d1.q('SELECT status, customer_id, b1_event_id, trainer_event_id FROM bookings WHERE reservation_id = ?', rid)[0];
function prep(day, h, o = {}) {
  const w = makeWorld(Object.assign({ d1 }, o));
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  return w;
}
const reserve = (w, day, h, extra) => w.ctx._lbReserveCoreImpl(cust, Object.assign({ trainerId: 'B', startISO: iso(at(day, h)) }, extra || {}), 'line');

// R1
{
  const w = prep(3, 10);
  const r = reserve(w, 3, 10, { opId: 'Gtest-r1-0000000001' });
  ok('R1-1 成功・予約ID は Worker の W…', r.success === true && /^W/.test(r.reservationId), JSON.stringify(r));
  const rid = r.reservationId;
  ok('R1-2 ★op は committed', opRow('Gtest-r1-0000000001') && opRow('Gtest-r1-0000000001').phase === 'committed', JSON.stringify(opRow('Gtest-r1-0000000001')));
  const jobs = d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gtest-r1-0000000001'");
  ok('R1-3 ★同期の経路の job は全部 done', jobs.length === 3 && jobs.every((j) => j.status === 'done'), JSON.stringify(jobs));
  const b = w.st.live(B1), t = w.st.live('tcalB').filter((e) => e.title !== '出勤');
  ok('R1-4 ★予定は B1・担当に1つずつ・説明欄の最後に lbrid・印 lbResId', b.length === 1 && t.length === 1
     && b[0].desc.split('\n').pop() === 'lbrid：' + rid && t[0].desc.split('\n').pop() === 'lbrid：' + rid
     && b[0].tags.lbResId === rid && t[0].tags.lbResId === rid && /^\[RESERVED\] 通常_テスト_テスト 太郎\u69d8_line$/.test(b[0].title), JSON.stringify(b.concat(t)));
  ok('R1-5 ★台帳は Worker の ID（9列目）・session（12列目）・B1 の予定ID（13列目）', w.st.ledger.length === 1 && w.st.ledger[0][8] === rid
     && /^S/.test(w.st.ledger[0][11]) && w.st.ledger[0][12] === b[0].id && w.st.ledger[0][13] === '通常', JSON.stringify(w.st.ledger));
  const sid = d1.q('SELECT session_id, recorded_at_raw FROM bookings WHERE reservation_id = ?', rid)[0];
  ok('R1-6 ★台帳の session と記録日時が D1 と同じ', sid.session_id === w.st.ledger[0][11]
     && w.st.ledger[0][10] === new Date(Number(sid.recorded_at_raw) + 9 * 3600000).toISOString().slice(0, 16).replace(/-/g, '/').replace('T', ' '), JSON.stringify([sid, w.st.ledger[0][10]]));
  ok('R1-7 ★予定の ID を ack で D1 に入れる', bk(rid).b1_event_id === b[0].id && bk(rid).trainer_event_id === t[0].id, JSON.stringify(bk(rid)));
  ok('R1-8 通知は1回・ロックは放してある', w.st.notified === 1 && w.st.owner === null);
  const r2 = reserve(w, 3, 10, { opId: 'Gtest-r1-0000000001' });
  ok('R1-9 ★同じ op の送り直し：Worker は同じ結果・予定も台帳も増えない', r2.success === true && r2.reservationId === rid && w.st.live(B1).length === 1 && w.st.ledger.length === 1, JSON.stringify(r2));
}
// R2
{
  const w = prep(4, 10);
  w.st.addEvent(B1, '[RESERVED] 通常_テスト_他の人_line', at(4, 10), at(4, 11));
  const r = reserve(w, 4, 10, { opId: 'Gtest-r2-0000000001' });
  ok('R2-1 ★カレンダーで埋まり → SLOT_TAKEN', r.success === false && r.code === 'SLOT_TAKEN', JSON.stringify(r));
  ok('R2-2 ★同じ op を void（段 voided・行は cancelled）', opRow('Gtest-r2-0000000001').phase === 'voided'
     && d1.q("SELECT status FROM bookings WHERE write_token = 'Gtest-r2-0000000001'").every((x) => x.status === 'cancelled'));
  ok('R2-3 予定も台帳も作らない', w.st.live(B1).length === 1 && w.st.ledger.length === 0);
  ok('R2-4 confirm の後に void を送った（確定はカレンダーを読む前）', w.st.fetched.map((f) => f.path).join(',').indexOf('/resv/confirm,/resv/void') >= 0, w.st.fetched.map((f) => f.path).join(','));
}
// R3
{
  let added = false;
  const w = prep(5, 10, { onCreate: (id, ev, st) => { if (id === B1 && !added) { added = true; st.addEvent(B1, '手で入れた予定', at(5, 10), at(5, 11)); } } });
  const r = reserve(w, 5, 10, { opId: 'Gtest-r3-0000000001' });
  ok('R3-1 ★2回目の読みで重なり → SLOT_TAKEN', r.success === false && r.code === 'SLOT_TAKEN', JSON.stringify(r));
  ok('R3-2 ★自分の予定は消した（手の予定は残る）・void', w.st.live(B1).length === 1 && w.st.live(B1)[0].title === '手で入れた予定'
     && w.st.live('tcalB').filter((e) => e.title !== '出勤').length === 0 && opRow('Gtest-r3-0000000001').phase === 'voided');
  ok('R3-3 台帳は書かない・数える', w.st.ledger.length === 0 && statOf(w.props).recheck_conflict === 1);
}
// R5
{
  const w = prep(7, 10, { ledgerThrows: true, remain: { ok: true, packKind: 'pair', consumeType: 'ticket' } });
  const r = w.ctx._lbReserveCoreImpl(Object.assign({}, cust, { customerId: 'M003', contractType: 'ペア' }), { trainerId: 'B', startISO: iso(at(7, 10)), opId: 'Gtest-r5-0000000001' }, 'line');
  ok('R5-1 ★台帳が書けなくても予約は成功（D1 で確定済み）', r.success === true, JSON.stringify(r));
  const jobs = d1.q("SELECT kind, status FROM booking_outbox WHERE op_id = 'Gtest-r5-0000000001' ORDER BY kind");
  ok('R5-2 ★ledger の job は pending（拾い役へ）・他は done・段は committed', JSON.stringify(jobs) === JSON.stringify([{ kind: 'cal_b1', status: 'done' }, { kind: 'cal_trainer', status: 'done' }, { kind: 'ledger', status: 'pending' }])
     && opRow('Gtest-r5-0000000001').phase === 'committed', JSON.stringify(jobs));
  ok('R5-3 予定は消さない', w.st.live(B1).length === 1);
}
// R6
{
  const w = prep(8, 10, { remain: { ok: false, code: 'NO_REMAINING', message: '予約可能な残数がありません。' } });
  const r = reserve(w, 8, 10);
  ok('R6-1 GAS の残数 NG → NO_REMAINING・確定を呼ばない・member-lag を聞く', r.code === 'NO_REMAINING' && !w.st.fetched.some((f) => f.path === '/resv/confirm')
     && w.st.fetched.some((f) => f.path === '/resv/member-lag' && f.body.customerId === 'M001'), JSON.stringify([r, w.st.fetched.map((f) => f.path)]));
  //   R5 で ledger の job が pending に残っている（M003）＝この会員は追いついていない
  const w2 = makeWorld({ d1, remain: { ok: false, code: 'NO_REMAINING' } });
  const r2 = w2.ctx._lbReserveCoreImpl(Object.assign({}, cust, { customerId: 'M003' }), { trainerId: 'B', startISO: iso(at(8, 12)) }, 'line');
  ok('R6-2 ★台帳の job が残る会員は LEDGER_CATCHING_UP（誤った残数なしを出さない）', r2.code === 'LEDGER_CATCHING_UP', JSON.stringify(r2));
}
// R7（M002：月4回。4つ取った後の5つ目は Worker が残数で断る）
{
  const c2 = Object.assign({}, cust, { customerId: 'M002' });
  const w = makeWorld({ d1 });
  for (const d of [10, 11, 12, 13, 14]) shift(w.st, 'tcalB', at(d, 7), at(d, 23));
  let okN = 0;
  for (const d of [10, 11, 12, 13]) if (w.ctx._lbReserveCoreImpl(c2, { trainerId: 'B', startISO: iso(at(d, 10)) }, 'line').success) okN++;
  const before = w.st.live(B1).length + '/' + w.st.ledger.length;
  const r = w.ctx._lbReserveCoreImpl(c2, { trainerId: 'B', startISO: iso(at(14, 10)) }, 'line');
  ok('R7-1 ★4回までは通り、5回目は Worker が NO_REMAIN → NO_REMAINING', okN === 4 && r.code === 'NO_REMAINING', JSON.stringify([okN, r]));
  ok('R7-2 何も書かない・remain_diff を数える', w.st.live(B1).length + '/' + w.st.ledger.length === before && statOf(w.props).remain_diff === 1);
}
// R8
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = prep(15, 10, { props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  const r = reserve(w, 15, 10);
  ok('R8-1 ★ledger：確定を呼ばずに今どおり書く（台帳の ID は L…）', r.success === true && /^L/.test(r.reservationId) && !w.st.fetched.some((f) => f.path === '/resv/confirm')
     && w.st.ledger.length === 1 && w.st.live(B1).length === 1 && !/lbrid/.test(w.st.live(B1)[0].desc), JSON.stringify([r, w.st.fetched.map((f) => f.path)]));
  const w2 = prep(15, 12, { props: { LB_RESV_MODE: 'freeze' } });
  const r2 = reserve(w2, 15, 12);
  ok('R8-2 freeze：RESV_FROZEN・何も書かない', r2.code === 'RESV_FROZEN' && w2.st.ledger.length === 0 && w2.st.live(B1).length === 0, JSON.stringify(r2));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}
// R4
{
  const w = prep(6, 10, { fetchHook: (p) => (p === '/resv/void' ? { throw: true } : null) });
  w.st.addEvent(B1, '[RESERVED] 通常_テスト_他の人_line', at(6, 10), at(6, 11));
  const r = reserve(w, 6, 10, { opId: 'Gtest-r4-0000000001' });
  ok('R4-1 ★void が届かない → OUTCOME_PENDING', r.success === false && r.code === 'OUTCOME_PENDING', JSON.stringify(r));
  ok('R4-2 D1 は confirmed のまま（拾い役が決める）', opRow('Gtest-r4-0000000001').phase === 'confirmed' && statOf(w.props).void_pending === 1);
}
// R10 commit の ack が届かない → 取れたと出さない（OUTCOME_PENDING・通知しない・D1 は confirmed のまま）
{
  const w = prep(16, 10, { remain: { ok: true, packKind: 'pair', consumeType: 'ticket' }, fetchHook: (p, b) => (p === '/resv/ack' && b.commit === true ? { throw: true } : null) });
  const r = w.ctx._lbReserveCoreImpl(Object.assign({}, cust, { customerId: 'M003', contractType: 'ペア' }), { trainerId: 'B', startISO: iso(at(16, 10)), opId: 'Gtest-r10-000000001' }, 'line');
  ok('R10-1 ★commit が届かない → OUTCOME_PENDING・通知しない', r.success === false && r.code === 'OUTCOME_PENDING' && w.st.notified === 0, JSON.stringify(r));
  ok('R10-2 commit の ack は送り直した（1＋SYNC_RESEND 回）・D1 は confirmed', w.st.fetched.filter((f) => f.path === '/resv/ack' && f.body.commit === true).length === 3
     && opRow('Gtest-r10-000000001').phase === 'confirmed');
}
// R9 説明欄の lbrid の行は1つ（他の行は変えない）
{
  const w = makeWorld({ d1 });
  const f = w.ctx._lbDescWithRid;
  ok('R9-1 lbrid の行は1つ・他の行は残す', f('担当：X\nlbrid：Wold\nchannel：line', 'Wnew') === '担当：X\nchannel：line\nlbrid：Wnew' && f('a\n', '') === 'a');
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 予約の W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
