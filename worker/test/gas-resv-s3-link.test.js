// 設計105 S3 §3-4：手の紐付け（linkUnlinkedReservation・op link）の W の配線を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-link.test.js
//   K1 d1：Worker で確定 → B1 の説明欄に lbrid・印 → 台帳（Worker の ID・session・記録日時）→ 未紐付けの行を消す → ack commit
//   K2 同じ予定の仮押さえ（customer NULL）は同じ batch で cancelled
//   K3 Worker が断る（既に別の会員の予約）→ 台帳も未紐付けの行も変えない
//   K4 ledger：確定を呼ばない・今どおり
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, B1, LB } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');
const { pluckVarFrom } = await import('./_gas-lock-src.js');
import vm from 'node:vm';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const SAMA = '様';
const LUID1 = 'U' + '1'.repeat(32);
const TRAINER = { trainerId: 'B', name: 'テスト 二郎', role: 'trainer' };
const INS = `INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, guest_name, trainer_id, start_at, end_at, session_min, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, changed_to, recorded_at_raw, b1_event_id, trainer_event_id,
    source_calendar_id, external_event_id, origin, import_run, created_at, updated_at, write_token)
    VALUES (?, NULL, ?, ?, NULL, 'B', ?, ?, 60, ?, '通常', 1, 'booked', 1, 1, 0, 'unpaid', 0, 'admin_hold', '', '', NULL, '0', ?, NULL, NULL, NULL, 'worker', NULL, 0, 0, 'seed')`;
function world(day, o = {}) {
  const sheets = {};
  const w = makeWorld(Object.assign({ d1, fns: ['linkUnlinkedReservation', '_lbLenCellFromEvent'], actorTrainer: TRAINER, extra: {
    _lbSs: () => ({ getSheetByName: (n) => sheets[n] || null }) } }, o));
  vm.runInContext(pluckVarFrom(LB, 'MAP_COL'), w.ctx);
  const map = [['h'], [LUID1, 'M001', 'テスト 太郎', '', '', '', 'active', 'verified']];
  const mapSheet = { getLastRow: () => map.length, getRange: (r, c, nr, nc) => ({ getValues: () => map.slice(r - 1, r - 1 + nr).map((x) => { const y = x.slice(c - 1, c - 1 + nc); while (y.length < nc) y.push(''); return y; }) }) };
  const orig = w.out._lbSheet;
  w.out._lbSheet = (n) => (n === 'customer_line_map' ? mapSheet : orig(n));
  w.out.LINE_BOOKING = { RESV_SHEET: 'line_reservations', MAP_SHEET: 'customer_line_map' };
  const ev = w.st.addEvent(B1, '[RESERVED] 通常_テスト_テスト 太郎' + SAMA + '_line', at(day, 10), at(day, 11), { desc: '担当：テスト 二郎' });
  const un = [['h'], [new Date(at(day, 10)).toISOString().slice(0, 16), 'テスト 太郎', 'テスト', '通常', ev.id, '', '契約/登録なし']];
  sheets.line_unlinked = { getLastRow: () => un.length, getRange: (r, c, nr, nc) => ({ getValues: () => un.slice(r - 1, r - 1 + nr).map((x) => x.slice(c - 1, c - 1 + nc)) }), deleteRow: (r) => { un.splice(r - 1, 1); } };
  w.un = un; w.ev = ev;
  w.out._lbParseResvDate = (v) => new Date(String(v) + 'Z');
  return w;
}
const link = (w) => w.ctx.linkUnlinkedReservation('Utr', w.ev.id, 'M001');

// K1・K2
{
  const w = world(3);
  d1.run(INS, 'Whold_k2', 'Whold_k2', null, at(3, 10), at(3, 11), 'admin_hold', w.ev.id);
  const r = link(w);
  const L = w.st.ledger[0] || [];
  const row = d1.q("SELECT reservation_id, session_id, channel, customer_id, recorded_at_raw, write_token FROM bookings WHERE b1_event_id = ? AND customer_id IS NOT NULL", w.ev.id)[0] || {};
  ok('K1-1 ★成功：台帳は Worker の ID・session・予定 ID・未紐付けの行は消えた', r.success === true && L[8] === row.reservation_id && /^W/.test(L[8]) && L[11] === row.session_id
     && L[12] === w.ev.id && row.channel === 'manual_link' && w.un.length === 1, JSON.stringify([r, L, row]));
  ok('K1-2 ★B1 の説明欄に lbrid・印・op は committed・記録日時は D1 と同じ', w.ev.desc.split('\n').pop() === 'lbrid：' + row.reservation_id && w.ev.tags.lbResId === row.reservation_id
     && d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", row.write_token)[0].p === 'committed'
     && L[10] === new Date(Number(row.recorded_at_raw) + 9 * 3600000).toISOString().slice(0, 16).replace(/-/g, '/').replace('T', ' '), JSON.stringify([w.ev, L[10]]));
  ok('K2-1 ★同じ予定の仮押さえは cancelled', d1.q("SELECT status FROM bookings WHERE reservation_id = 'Whold_k2'")[0].status === 'cancelled');
}
// K3
{
  const w = world(4);
  d1.run(INS, 'Wother_k3', 'Wother_k3', 'M002', at(4, 10), at(4, 11), 'normal', w.ev.id);
  const r = link(w);
  ok('K3-1 ★既に別の会員の予約 → 断る・台帳も未紐付けの行も変えない', r.success === false && r.code === 'ALREADY_LINKED' && w.st.ledger.length === 0 && w.un.length === 2, JSON.stringify(r));
}
// K5 1F の予定（取り込みは 1F も走査する）も紐付けられる（関門② 中2）
{
  const w = world(6);
  w.ev.deleted = true;
  const ev1 = w.st.addEvent('1fcal', '[RESERVED] 通常_テスト_テスト 太郎' + SAMA + '_line', at(6, 10), at(6, 11));
  w.un[1][4] = ev1.id; w.ev = ev1;
  const r = link(w);
  ok('K5-1 ★1F の予定も紐付ける（lbrid・印）', r.success === true && w.st.ledger.length === 1 && ev1.tags.lbResId === w.st.ledger[0][8], JSON.stringify(r));
}
// K4
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = world(5, { props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  const r = link(w);
  ok('K4-1 ★ledger：確定を呼ばずに今どおり', r.success === true && w.st.ledger.length === 1 && w.st.ledger[0][8] === w.ev.id && !w.st.fetched.some((f) => f.path === '/resv/confirm')
     && w.ev.desc.indexOf('lbrid') < 0, JSON.stringify([r, w.st.ledger[0]]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 手の紐付けの W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
