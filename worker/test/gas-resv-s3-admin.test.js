// 設計105 S3 §4-1：仮押さえ（makeAdminBooking）・ブロック（makeBlock）・枠の削除（deleteAdminSlot）の W の配線を入口から通す
//   実行: node worker/test/gas-resv-s3-admin.test.js
//   H1 仮押さえ d1：Worker で確定（customer NULL・guest_name）→ B1 の重なり → 予定（lbrid・印）→ ack commit（予定 ID）
//   H2 B1 が埋まっている（確定の後に読む）→ void・SLOT_TAKEN・予定なし
//   H3 作った後の2回目の読みで B1 に別の予定 → 自分の予定を消して void・SLOT_TAKEN
//   H4 ブロック d1
//   H5 枠の削除 d1：Worker で cancelled → B1・担当の予定を消す → ack commit
//   H6 D1 に行の無い枠（予定だけ）→ 断る・予定は消さない
//   H7 ledger：確定を呼ばない・今どおり／H8 freeze：RESV_FROZEN・何も書かない
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, B1, LB } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');
import vm from 'node:vm';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const OWNER = { trainerId: 'O', role: 'owner', name: 'オーナ' };
const GUEST = 'ゲスト 花子';
const iso = (ms) => new Date(ms).toISOString();
const phase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const FNS = ['makeAdminBooking', 'makeBlock', 'deleteAdminSlot', '_lbAdminSlotGuard', '_lbAdminB1Busy', '_lbAdminSanitize', '_lbAdminSlotKind'];
function world(o = {}) {
  const w = makeWorld(Object.assign({ d1, fns: FNS, extra: { requireTrainer: () => OWNER } }, o));
  vm.runInContext(['LB_ADMIN_KINDS', 'LB_ADMIN_TAKEN'].map((n) => LB.match(new RegExp('^var ' + n + ' = .*;', 'm'))[0]).join('\n'), w.ctx);
  return w;
}
const hold = (w, day, h, opId) => w.ctx.makeAdminBooking(OWNER, { trainerId: 'B', startISO: iso(at(day, h)), customerName: GUEST, kind: '通常', opId });
const mine = (w, id) => w.st.live(id).filter((e) => e.title !== '出勤');

// H1
let h1rid = null, h1w = null;
{
  const w = world();
  const r = hold(w, 3, 10, 'Gtest-h1-0000000001');
  const b = mine(w, B1), t = mine(w, 'tcalB');
  const row = d1.q("SELECT reservation_id, customer_id, guest_name, kind, b1_event_id, trainer_event_id, status FROM bookings WHERE write_token = 'Gtest-h1-0000000001'")[0] || {};
  ok('H1-1 成功・予定は B1・担当に1つずつ（lbrid・印）', r.success === true && b.length === 1 && t.length === 1 && b[0].tags.lbResId === row.reservation_id
     && t[0].tags.lbResId === row.reservation_id && b[0].desc.split('\n').pop() === 'lbrid：' + row.reservation_id && /^\[RESERVED\] 通常_テスト_/.test(b[0].title), JSON.stringify([r, b, t]));
  ok('H1-2 ★D1 は customer NULL の admin_hold・guest_name・予定 ID・committed', row.customer_id === null && row.kind === 'admin_hold' && row.guest_name === GUEST
     && row.b1_event_id === b[0].id && row.trainer_event_id === t[0].id && row.status === 'booked' && phase('Gtest-h1-0000000001') === 'committed', JSON.stringify(row));
  ok('H1-3 応答に予約ID・予定 ID を出さない（今の形）・ロックは放してある', r.reservationId === undefined && w.st.owner === null);
  h1rid = row.reservation_id; h1w = w;
}
// H2
{
  const w = world();
  w.st.addEvent(B1, '[RESERVED] 通常_テスト_他の人_line', at(4, 10), at(4, 11));
  const r = hold(w, 4, 10, 'Gtest-h2-0000000001');
  ok('H2-1 ★B1 が埋まり → SLOT_TAKEN・void・予定は増えない', r.success === false && r.code === 'SLOT_TAKEN' && phase('Gtest-h2-0000000001') === 'voided'
     && mine(w, B1).length === 1 && mine(w, 'tcalB').length === 0 && w.st.cals[B1].length === 1, JSON.stringify(r));   // 作ってから消すのではなく、作らない（確定の後の1回目の読み）
}
// H3
{
  const w = world({ onCreate: (id, ev, st) => { if (id === B1) st.addEvent(B1, '手で入れた予定', ev.s, ev.e); } });
  const r = hold(w, 5, 10, 'Gtest-h3-0000000001');
  ok('H3-1 ★2回目の読みで重なり → 自分の予定を消して void・SLOT_TAKEN', r.success === false && r.code === 'SLOT_TAKEN' && phase('Gtest-h3-0000000001') === 'voided'
     && mine(w, B1).every((e) => !e.tags.lbResId) && mine(w, 'tcalB').length === 0, JSON.stringify(r));
}
// H4
{
  const w = world();
  const r = w.ctx.makeBlock(OWNER, { trainerId: 'B', startISO: iso(at(6, 10)), label: '研修', opId: 'Gtest-h4-0000000001' });
  const row = d1.q("SELECT kind, guest_name, customer_id FROM bookings WHERE write_token = 'Gtest-h4-0000000001'")[0] || {};
  ok('H4-1 ★ブロック：D1 は block・B1 と担当に同じ題・committed', r.success === true && row.kind === 'block' && row.guest_name === null && row.customer_id === null
     && mine(w, B1).length === 1 && mine(w, B1)[0].title === 'ブロック_研修' && mine(w, 'tcalB')[0].title === 'ブロック_研修' && phase('Gtest-h4-0000000001') === 'committed', JSON.stringify([r, row]));
}
// H5
{
  const w = h1w;
  const ev = mine(w, B1)[0];
  const r = w.ctx.deleteAdminSlot('Uact', ev.id, { opId: 'Gtest-h5-0000000001' });
  const st = d1.q('SELECT status FROM bookings WHERE reservation_id = ?', h1rid)[0];
  ok('H5-1 ★枠の削除：D1 は cancelled・B1 と担当の予定は消えた・committed・job は done', r.success === true && st.status === 'cancelled' && mine(w, B1).length === 0
     && mine(w, 'tcalB').length === 0 && phase('Gtest-h5-0000000001') === 'committed'
     && d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gtest-h5-0000000001'").every((j) => j.status === 'done'), JSON.stringify([r, st]));
}
// H6
{
  const w = world();
  const ev = w.st.addEvent(B1, '[RESERVED] 通常_テスト_古い枠_line', at(7, 10), at(7, 11), { desc: '担当：テスト 二郎\nchannel：admin_hold\n作成：オーナ(O)' });
  const r = w.ctx.deleteAdminSlot('Uact', ev.id, { opId: 'Gtest-h6-0000000001' });
  ok('H6-1 ★D1 に行が無い枠 → 断る・予定は消さない', r.success === false && r.code === 'STATE_CONFLICT' && mine(w, B1).length === 1, JSON.stringify(r));
}
// H8
{
  const w = world({ props: { LB_RESV_MODE: 'freeze' } });
  const r = hold(w, 8, 10);
  ok('H8-1 ★freeze → RESV_FROZEN・予定なし', r.success === false && r.code === 'RESV_FROZEN' && mine(w, B1).length === 0 && w.st.owner === null, JSON.stringify(r));
}
// H7
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = world({ props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  const r = hold(w, 9, 10);
  const b = mine(w, B1);
  ok('H7-1 ★ledger：確定を呼ばずに今どおり（lbrid なし）', r.success === true && !w.st.fetched.some((f) => f.path === '/resv/confirm') && b.length === 1
     && b[0].desc.indexOf('lbrid') < 0 && mine(w, 'tcalB').length === 1, JSON.stringify([r, w.st.fetched.map((f) => f.path)]));
  const r2 = w.ctx.deleteAdminSlot('Uact', b[0].id);
  ok('H7-2 ★ledger：枠の削除も確定を呼ばずに消す', r2.success === true && !w.st.fetched.some((f) => f.path === '/resv/confirm') && mine(w, B1).length === 0 && mine(w, 'tcalB').length === 0, JSON.stringify(r2));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 仮押さえ・ブロック・枠の削除の W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
