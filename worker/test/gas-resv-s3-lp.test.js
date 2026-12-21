// 設計105 S3 §4-1：LP の体験予約（コード.js makeReservation）の W の配線を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-lp.test.js
//   P1 d1：担当を決める → Worker で trial を確定（customer NULL）→ B1・担当に予定（lbrid・印）・1F は今どおり → ack commit
//   P2 作った後の2回目の読みで B1 に別の予定 → 自分の予定を消して void・今の「埋まりました」の文
//   P3 Worker に届かない → 「店舗の LINE へ」の文・予定なし
//   P4 freeze → 切り替え中の文・予定なし／P5 ledger：確定を呼ばない・今どおり
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, B1, CODE } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');
const { pluckFnFrom } = await import('./_gas-lock-src.js');
import vm from 'node:vm';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const phase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const iso = (ms) => new Date(ms).toISOString();
function world(day, o = {}) {
  const w = makeWorld(Object.assign({ d1, fns: ['_lbScreenOpId'], extra: { verifyRecaptcha: () => ({ ok: true }), validateAndRateLimit: () => ({ ok: true }) } }, o));
  vm.runInContext(pluckFnFrom(CODE, 'makeReservation'), w.ctx);
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  return w;
}
const lp = (w, day, h, opId) => w.ctx.makeReservation({ startISO: iso(at(day, h)), trainerId: 'B', customerName: 'ゲスト 花子', customerPhone: '000', customerEmail: 'x@example.invalid', opId });
const mine = (w, id) => w.st.live(id).filter((e) => e.title !== '出勤');

// P1
{
  const w = world(3);
  const r = lp(w, 3, 10, '0f8fad5b-d9cb-469f-a165-708677289501');
  const row = d1.q("SELECT reservation_id, kind, customer_id, b1_event_id, trainer_event_id, end_at - start_at AS len FROM bookings WHERE write_token = '0f8fad5b-d9cb-469f-a165-708677289501'")[0] || {};
  const b = mine(w, B1), t = mine(w, 'tcalB'), f = mine(w, '1fcal');
  ok('P1-1 成功・担当 B', r.success === true && r.trainerId === 'B', JSON.stringify(r));
  ok('P1-2 ★D1 は kind trial・customer NULL・90分・予定 ID・committed', row.kind === 'trial' && row.customer_id === null && row.len === 90 * 60000
     && row.b1_event_id === (b[0] || {}).id && row.trainer_event_id === (t[0] || {}).id && phase('0f8fad5b-d9cb-469f-a165-708677289501') === 'committed', JSON.stringify(row));
  ok('P1-3 ★B1・担当に印と lbrid・1F にも1つ', b.length === 1 && t.length === 1 && f.length === 1 && b[0].tags.lbResId === row.reservation_id && t[0].tags.lbResId === row.reservation_id
     && b[0].desc.split('\n').pop() === 'lbrid：' + row.reservation_id && /^\[RESERVED\] 体験_テスト_/.test(b[0].title), JSON.stringify([b, t, f]));
}
// P2
{
  const w = world(4, { onCreate: (id, ev, st) => { if (id === B1) st.addEvent(B1, '手で入れた予定', ev.s, ev.e); } });
  const r = lp(w, 4, 10, '0f8fad5b-d9cb-469f-a165-708677289502');
  ok('P2-1 ★2回目の読みで重なり → 自分の予定を消して void・埋まりの文・1F は作らない', r.success === false && /すでに予約が入りました/.test(r.message) && phase('0f8fad5b-d9cb-469f-a165-708677289502') === 'voided'
     && mine(w, B1).every((e) => !e.tags.lbResId) && mine(w, 'tcalB').length === 0 && mine(w, '1fcal').length === 0, JSON.stringify(r));
}
// P3
{
  const w = world(5);
  w.out.UrlFetchApp = { fetch: (url) => { throw new Error('net'); } };
  const r = lp(w, 5, 10);
  ok('P3-1 ★Worker に届かない → 店舗の LINE への文（結果が分からない）・予定なし', r.success === false && /店舗の LINE/.test(r.message) && mine(w, B1).length === 0, JSON.stringify(r));
}
// P4
{
  const w = world(6, { props: { LB_RESV_MODE: 'freeze' } });
  const r = lp(w, 6, 10);
  ok('P4-1 ★freeze → 切り替え中の文・予定なし', r.success === false && /切り替え/.test(r.message) && mine(w, B1).length === 0, JSON.stringify(r));
}
// P5
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = world(7, { props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  const r = lp(w, 7, 10);
  ok('P5-1 ★ledger：確定を呼ばずに今どおり（lbrid なし・1F あり）', r.success === true && !w.st.fetched.some((f) => f.path === '/resv/confirm') && mine(w, B1).length === 1
     && mine(w, B1)[0].desc.indexOf('lbrid') < 0 && mine(w, '1fcal').length === 1 && mine(w, 'tcalB').length === 1, JSON.stringify([r, w.st.fetched.map((f) => f.path)]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 LP の体験予約の W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
