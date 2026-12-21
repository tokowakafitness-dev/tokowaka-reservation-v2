// 設計105 S3 §4-1：変更（changeReservationLine → _lbReserveCoreImpl の channel 'change'）の W の配線を入口から通す
//   実行: node worker/test/gas-resv-s3-change.test.js
//   H1 d1 で通る：Worker の op change（旧→changed・新→booked を1つの batch）→ 新の予定（lbrid）→ 新の台帳の行 → commit → 旧の予定を消す・旧の備考は Worker の値 → 旧の job も done
//   H2 新の枠がカレンダーで埋まり → void（D1 の旧は booked に戻る・新は cancelled）・台帳の旧は confirmed に戻す・旧の予定は残す
//   H3 D1 で旧が既に取り消し → ALREADY・台帳は confirmed に戻す
//   H4 ledger のまま：確定を呼ばない・今どおり
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, B1 } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }
const d1 = await startD1();
d1.seedS3();
const LUID = 'U' + '0'.repeat(32);
const cust = { customerId: 'M001', customerName: 'テスト 太郎', contractType: '通常', lineUserId: LUID };
const SAMA = '\u69d8';   // 題の「様」（実名の検査が名前と読まないよう分ける）
const iso = (ms) => new Date(ms).toISOString();
const opPhase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const st = (rid) => (d1.q('SELECT status, note_suffix, changed_to FROM bookings WHERE reservation_id = ?', rid)[0] || {});
function booked(w, day, h) {
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  const r = w.ctx._lbReserveCoreImpl(cust, { trainerId: 'B', startISO: iso(at(day, h)) }, 'line');
  if (!r.success) throw new Error('予約の準備に失敗: ' + JSON.stringify(r));
  return r.reservationId;
}
const live = (w, id) => w.st.live(id).filter((e) => e.title !== '出勤');

// H1
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 3, 10);
  const r = w.ctx.changeReservationLine(LUID, rid, iso(at(3, 14)), { opId: 'Gtest-h1-0000000001' });
  const nid = r.newReservationId;
  ok('H1-1 成功・新の予約ID は Worker の W…', r.success === true && /^W/.test(nid) && nid !== rid, JSON.stringify(r));
  ok('H1-2 ★D1：旧は changed（changed_to＝新）・新は booked・op は committed・job は全部 done', st(rid).status === 'changed' && st(rid).changed_to === nid && st(nid).status === 'booked'
     && opPhase('Gtest-h1-0000000001') === 'committed' && d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gtest-h1-0000000001'").every((j) => j.status === 'done'),
     JSON.stringify([st(rid), st(nid), d1.q("SELECT kind, reservation_id, status FROM booking_outbox WHERE op_id = 'Gtest-h1-0000000001'")]));
  const b = live(w, B1), t = live(w, 'tcalB');
  ok('H1-3 ★予定は新の1つずつ（旧は消した・新は lbrid と印が新の予約）', b.length === 1 && t.length === 1 && b[0].tags.lbResId === nid && t[0].tags.lbResId === nid
     && b[0].s === at(3, 14), JSON.stringify(b.concat(t)));
  ok('H1-4 ★台帳：旧は changed・備考は Worker の値（|→新|無料変更）・新の行は channel change', w.st.ledger.length === 2 && w.st.ledger[0][6] === 'changed'
     && w.st.ledger[0][8] === rid + st(rid).note_suffix && st(rid).note_suffix === '|→' + nid + '|無料変更' && w.st.ledger[1][8] === nid && w.st.ledger[1][9] === 'change', JSON.stringify(w.st.ledger));
  ok('H1-5 ロックは放してある', w.st.owner === null);
}
// H2
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 4, 10);
  w.st.addEvent(B1, '[RESERVED] 通常_テスト_他の人_line', at(4, 14), at(4, 15));
  const r = w.ctx.changeReservationLine(LUID, rid, iso(at(4, 14)), { opId: 'Gtest-h2-0000000001' });
  ok('H2-1 ★新の枠が埋まり → SLOT_TAKEN', r.success === false && r.code === 'SLOT_TAKEN', JSON.stringify(r));
  ok('H2-2 ★void：D1 の旧は booked に戻り・新は cancelled・op は voided', st(rid).status === 'booked' && opPhase('Gtest-h2-0000000001') === 'voided'
     && d1.q("SELECT status FROM bookings WHERE write_token = 'Gtest-h2-0000000001' AND reservation_id <> ?", rid).every((x) => x.status === 'cancelled'),
     JSON.stringify([st(rid), opPhase('Gtest-h2-0000000001'), d1.q("SELECT reservation_id, status FROM bookings WHERE write_token = 'Gtest-h2-0000000001'"), w.st.fetched.map((f) => f.path)]));
  ok('H2-3 台帳の旧は confirmed・旧の予定は残る', w.st.ledger[0][6] === 'confirmed' && w.st.ledger.length === 1 && live(w, B1).filter((e) => e.tags.lbResId === rid).length === 1);
}
// H3
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 5, 10);
  d1.run("UPDATE bookings SET status = 'cancelled' WHERE reservation_id = ?", rid);
  const r = w.ctx.changeReservationLine(LUID, rid, iso(at(5, 14)));
  ok('H3-1 ★D1 で旧が既に取消 → ALREADY・台帳は confirmed に戻す・予定は変えない', r.code === 'ALREADY' && w.st.ledger[0][6] === 'confirmed' && w.st.ledger.length === 1
     && live(w, B1).length === 1, JSON.stringify(r));
}
// H5 旧の予定が決められない（印の無い同じ名前の予定が2つ）→ 変更は成立・旧の cal の job は拾い役へ（新の job は done）
{
  const w = makeWorld({ d1 });
  const c2 = { customerId: 'M002', customerName: 'テスト 花子', contractType: '通常', lineUserId: LUID };
  shift(w.st, 'tcalB', at(7, 7), at(7, 23));
  const rid = w.ctx._lbReserveCoreImpl(c2, { trainerId: 'B', startISO: iso(at(7, 10)) }, 'line').reservationId;
  for (const id of [B1, 'tcalB']) for (const e of live(w, id)) { e.tags = {}; e.desc = e.desc.replace(/\nlbrid：.*$/, ''); }
  w.st.addEvent(B1, '[RESERVED] 通常_テスト_テスト 花子' + SAMA + '_line', at(7, 10), at(7, 11));
  const r = w.ctx.changeReservationLine(LUID, rid, iso(at(7, 14)), { opId: 'Gtest-h5-0000000001' });
  const jobs = d1.q("SELECT reservation_id, kind, status FROM booking_outbox WHERE op_id = 'Gtest-h5-0000000001'");
  ok('H5-1 ★変更は成立・旧の cal の job は pending・旧の ledger と新の job は done', r.success === true
     && jobs.filter((j) => j.reservation_id === rid && /^cal_/.test(j.kind)).every((j) => j.status === 'pending')
     && jobs.filter((j) => !(j.reservation_id === rid && /^cal_/.test(j.kind))).every((j) => j.status === 'done'), JSON.stringify([r, jobs]));
}
// H6 確定の後に commit が届かない → OUTCOME_PENDING・台帳の旧は changed のまま（D1 の旧も changed）・新の行は残る
{
  const w = makeWorld({ d1 });
  const c3 = { customerId: 'M003', customerName: 'テスト 次郎', contractType: 'ペア', lineUserId: LUID };
  const w0 = makeWorld({ d1, remain: { ok: true, packKind: 'pair', consumeType: 'ticket' } });
  shift(w0.st, 'tcalB', at(8, 7), at(8, 23));
  const rid = w0.ctx._lbReserveCoreImpl(c3, { trainerId: 'B', startISO: iso(at(8, 10)) }, 'line').reservationId;
  const w2 = makeWorld({ d1, remain: { ok: true, packKind: 'pair', consumeType: 'ticket' }, fetchHook: (p, b) => (p === '/resv/ack' && b.commit === true ? { throw: true } : null) });
  w2.st.ledger = w0.st.ledger; w2.st.cals = w0.st.cals; w2.st.live = w0.st.live;
  const r = w2.ctx.changeReservationLine(LUID, rid, iso(at(8, 14)), { opId: 'Gtest-h6-0000000001' });
  ok('H6-1 ★OUTCOME_PENDING・台帳の旧は changed のまま・D1 の旧も changed・op は confirmed', r.code === 'OUTCOME_PENDING' && w0.st.ledger[0][6] === 'changed'
     && st(rid).status === 'changed' && opPhase('Gtest-h6-0000000001') === 'confirmed' && r._s3Pending === undefined, JSON.stringify([r, w0.st.ledger.map((x) => x[6])]));
  void w; void c3;
}
// H7 同じ op の再送で前の実行が confirmed のまま → OUTCOME_PENDING・台帳の旧は changed のまま
{
  const w = makeWorld({ d1, remain: { ok: true, packKind: 'pair', consumeType: 'ticket' } });
  const c3 = { customerId: 'M003', customerName: 'テスト 次郎', contractType: 'ペア', lineUserId: LUID };
  //   H6 の op（confirmed のまま）を同じ op_id で送り直す：H6 の変更後の台帳を作り直して使う
  shift(w.st, 'tcalB', at(8, 7), at(8, 23));
  const rid = d1.q("SELECT primary_rid AS p FROM booking_ops WHERE op_id = 'Gtest-h6-0000000001'")[0];
  const old = d1.q("SELECT reservation_id FROM bookings WHERE changed_to IS NOT NULL AND customer_id = 'M003'")[0].reservation_id;
  w.st.ledger.push([new Date(at(8, 10)), 'テスト 次郎', 'M003', LUID, 'B', 'テスト 二郎', 'confirmed', '', old, 'line', '', 'S1', '', 'ペア', 1, 60]);
  const r = w.ctx.changeReservationLine(LUID, old, iso(at(8, 14)), { opId: 'Gtest-h6-0000000001' });
  ok('H7-1 ★再送で前の実行が途中 → OUTCOME_PENDING・台帳の旧は changed のまま', r.code === 'OUTCOME_PENDING' && w.st.ledger[0][6] === 'changed', JSON.stringify([r, w.st.ledger[0][6], rid]));
  void c3;
}
// H4
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = makeWorld({ d1, props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  const rid = booked(w, 6, 10);
  const r = w.ctx.changeReservationLine(LUID, rid, iso(at(6, 14)));
  ok('H4-1 ★ledger：確定を呼ばずに今どおり', r.success === true && !w.st.fetched.some((f) => f.path === '/resv/confirm') && w.st.ledger[0][6] === 'changed'
     && /^L/.test(r.newReservationId) && w.st.ledger[0][8] === rid + '|→' + r.newReservationId + '|無料変更', JSON.stringify([r, w.st.ledger]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}
await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 変更の W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
