// 設計105 S3 §3-2：日次の取り込み（syncExistingReservations・op cal_session）の W の配線を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-sync.test.js
//   S1 d1：予定1件ずつ Worker で確定 → 台帳に Worker の ID・session・記録日時で足す → ack commit
//   S2 次の日の再実行：台帳にある予定は読み飛ばす（Worker を呼ばない）
//   S3 Worker が断る（重なり）→ 台帳に足さず line_unlinked に理由つき
//   S4 台帳が書けない → D1 は確定済み・ledger の job は拾い役へ（commit しない）
//   S5 ledger：確定を呼ばない・今どおり（'G'… の ID）
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, B1, LB, BR } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');
const { pluckFnFrom, pluckVarFrom } = await import('./_gas-lock-src.js');
import vm from 'node:vm';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const SAMA = '様';
const LUID1 = 'U' + '1'.repeat(32), LUID2 = 'U' + '2'.repeat(32);
function world(o = {}) {
  const sheets = {};
  const w = makeWorld(Object.assign({ d1, fns: ['syncExistingReservations'], extra: {
    _lbBookingHorizonEnd: () => new Date(Date.now() + 120 * 86400000), _lbFmtWhenJaPad: () => '',
    _lbSs: () => ({ getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = { rows: [], clearContents() { this.rows = []; }, getRange: (r, c, nr, nc) => ({ setValues: (v) => { sheets[n].rows.push(...v); } }) }) }),
  } }, o));
  vm.runInContext(pluckFnFrom(BR, '_lbClassifyBooking') + pluckFnFrom(BR, '_lbNormTok') + pluckVarFrom(LB, 'MAP_COL'), w.ctx);
  const map = [['h'], [LUID1, 'M001', 'テスト 太郎', '', '', '', 'active', 'verified'], [LUID2, 'M002', 'テスト 次郎', '', '', '', 'active', 'verified']];
  const mapSheet = { getLastRow: () => map.length, getRange: (r, c, nr, nc) => ({ getValues: () => map.slice(r - 1, r - 1 + nr).map((x) => { const y = x.slice(c - 1, c - 1 + nc); while (y.length < nc) y.push(''); return y; }) }) };
  const orig = w.out._lbSheet;
  w.out._lbSheet = (n) => (n === 'customer_line_map' ? mapSheet : orig(n));
  w.out.LINE_BOOKING = { RESV_SHEET: 'line_reservations', MAP_SHEET: 'customer_line_map' };
  w.unlinked = () => ((sheets.line_unlinked || {}).rows || []).slice(1);
  return w;
}
const sess = (w, day, h, name) => w.st.addEvent(B1, '[RESERVED] 通常_テスト_' + name + SAMA + '_line', at(day, h), at(day, h + 1));

// S1・S2
{
  const w = world();
  const ev = sess(w, 3, 10, 'テスト 太郎');
  const r = w.ctx.syncExistingReservations(false);
  const L = w.st.ledger[0] || [];
  const row = d1.q("SELECT reservation_id, session_id, channel, b1_event_id, customer_id, recorded_at_raw, write_token FROM bookings WHERE b1_event_id = ?", ev.id)[0] || {};
  ok('S1-1 ★取り込んだ：台帳は Worker の ID・session・予定 ID', r.success === true && r.synced === 1 && L[8] === row.reservation_id && /^W/.test(L[8]) && L[11] === row.session_id
     && L[12] === ev.id && L[2] === 'M001' && row.channel === 'calendar_sync', JSON.stringify([r, L, row]));
  ok('S1-2 ★記録日時は D1 と同じ・op は committed', L[10] === new Date(Number(row.recorded_at_raw) + 9 * 3600000).toISOString().slice(0, 16).replace(/-/g, '/').replace('T', ' ')
     && d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", row.write_token)[0].p === 'committed', JSON.stringify([L[10], row]));
  const n = w.st.fetched.filter((f) => f.path === '/resv/confirm').length;
  const r2 = w.ctx.syncExistingReservations(false);
  ok('S2-1 ★再実行：台帳にある予定は読み飛ばす（Worker を呼ばない・行は増えない）', r2.synced === 0 && w.st.ledger.length === 1 && w.st.fetched.filter((f) => f.path === '/resv/confirm').length === n, JSON.stringify(r2));
}
// S3
{
  const w = world();
  shift(w.st, 'tcalB', at(4, 7), at(4, 23));
  const rr = w.ctx._lbReserveCoreImpl({ customerId: 'M001', customerName: 'テスト 太郎', contractType: '通常', lineUserId: LUID1 }, { trainerId: 'B', startISO: new Date(at(4, 10)).toISOString() }, 'line');
  const ev = sess(w, 4, 10, 'テスト 次郎');
  const before = w.st.ledger.length;
  const r = w.ctx.syncExistingReservations(false);
  const u = w.unlinked();
  ok('S3-1 ★Worker が断る（重なり）→ 台帳に足さない・line_unlinked に理由', rr.success === true && r.success === true && w.st.ledger.length === before
     && u.some((x) => x[4] === ev.id && /^D1:SLOT_TAKEN$/.test(x[6])), JSON.stringify([r, u]));
}
// S4
{
  const w = world();
  const ev = sess(w, 5, 10, 'テスト 次郎');
  w.out._lbSheet = ((orig) => (n) => { const s = orig(n); if (n !== 'line_reservations') return s; return Object.assign({}, s, { getRange: (r, c, nr, nc) => (nc === 16 ? { setValues: () => { throw new Error('ledger'); } } : s.getRange(r, c, nr, nc)) }); })(w.out._lbSheet);
  let threw = false;
  try { w.ctx.syncExistingReservations(false); } catch (e) { threw = true; }
  const row = d1.q('SELECT write_token FROM bookings WHERE b1_event_id = ?', ev.id)[0] || {};
  const jobs = d1.q('SELECT status FROM booking_outbox WHERE op_id = ?', row.write_token);
  ok('S4-1 ★台帳が書けない → D1 は確定済み・ledger の job は pending・段は confirmed', threw && w.st.ledger.length === 0 && jobs.length === 1 && jobs[0].status === 'pending'
     && d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", row.write_token)[0].p === 'confirmed', JSON.stringify([threw, jobs]));
}
// S5
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = world({ props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  sess(w, 6, 10, 'テスト 太郎');
  const r = w.ctx.syncExistingReservations(false);
  ok('S5-1 ★ledger：確定を呼ばずに今どおり', r.synced === 1 && /^G/.test(w.st.ledger[0][8]) && !w.st.fetched.some((f) => f.path === '/resv/confirm'), JSON.stringify([r, w.st.ledger[0]]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 日次の取り込みの W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
