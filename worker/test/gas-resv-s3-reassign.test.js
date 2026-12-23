// 設計105 S3 §4-1：担当替え（_lbReassignCore）の W の配線を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-reassign.test.js
//   A1 d1 で通る：Worker で担当を替える → 新しい担当の空き → 新しい担当に予定（lbrid・印）→ B1 の題の姓と説明（lbrid を残す）→ 台帳 E・F → 元の予定を消す → ack commit
//   A2 新しい担当がシフト外（確定の後に読む）→ void・SLOT_TAKEN・何も書かない（D1 の担当は元に戻る）
//   A3 作った後の2回目の読みで新しい担当に別の埋まり → 自分の予定を消して void・SLOT_TAKEN
//   A4 Worker に届かない → OUTCOME_PENDING・何も書かない
//   A5 commit の ack が届かない → OUTCOME_PENDING（段は confirmed）
//   A6 ledger のまま：確定を呼ばない・今どおり
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, B1, TR } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');
const { LB } = await import('./_gas-s3-world.mjs');
import vm from 'node:vm';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

TR.A.name = 'テスタ 一郎';   // 姓を変える（B1 の題の担当の姓が替わることを見る）
const d1 = await startD1();
d1.seedS3();
const cust = { customerId: 'M001', customerName: 'テスト 太郎', contractType: '通常', lineUserId: 'U' + '0'.repeat(32) };
const OWNER = { trainerId: 'O', role: 'owner', name: 'オーナ' };
const iso = (ms) => new Date(ms).toISOString();
const phase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const bk = (rid) => d1.q('SELECT trainer_id, trainer_event_id, status FROM bookings WHERE reservation_id = ?', rid)[0];
const FNS = ['reassignReservationTrainer', '_lbReassignCore', '_lbReassignMode', '_lbRaTitle', '_lbRaDesc', '_lbRaHasCid', '_lbRaStartMs', '_lbRaTag',
  '_lbRaIsTrainerEv', '_lbRaB1Kind', '_lbRaSetTanto', '_lbRaNg', '_lbRaRestoreTitle'];
function prep(day, o = {}) {
  const w = makeWorld(Object.assign({ d1, fns: FNS, actorTrainer: OWNER, props: Object.assign({ LB_REASSIGN: 'on' }, o.props || {}) }, o.w || {}));
  vm.runInContext(LB.match(/^var LB_REASSIGN = .*;/m)[0], w.ctx);
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  if (!o.noShiftA) shift(w.st, 'tcalA', at(day, 7), at(day, 23));
  const r = w.ctx._lbReserveCoreImpl(day >= 7 ? Object.assign({}, cust, { customerId: 'M002' }) : cust, { trainerId: 'B', startISO: iso(at(day, 10)) }, 'line');
  if (!r.success) throw new Error('予約の準備に失敗: ' + JSON.stringify(r));
  w.rid = r.reservationId;
  w.snap = () => JSON.stringify(w.st.ledger) + JSON.stringify(w.st.live(B1).map((e) => [e.title, e.desc])) + JSON.stringify(w.st.live('tcalA')) + JSON.stringify(w.st.live('tcalB'));
  return w;
}
const resv = (w) => w.st.live('tcalA').filter((e) => e.title !== '出勤');
const resvB = (w) => w.st.live('tcalB').filter((e) => e.title !== '出勤');

// A1
{
  const w = prep(3);
  const r = w.ctx.reassignReservationTrainer('Uact', w.rid, 'A', 'B', { opId: 'Gtest-a1-0000000001' });
  ok('A1-1 成功', r.success === true && r.trainerId === 'A', JSON.stringify(r));
  const a = resv(w);
  ok('A1-2 ★新しい担当に1つ（印・lbrid・説明欄の担当）・元の担当の予約の予定は消えた', a.length === 1 && a[0].tags.lbResId === w.rid && a[0].desc.split('\n').pop() === 'lbrid：' + w.rid
     && /^担当：テスタ 一郎$/m.test(a[0].desc) && /customer_id：M00[12]/.test(a[0].desc) && a[0].s === at(3, 10) && resvB(w).length === 0, JSON.stringify([a, resvB(w)]));
  const b = w.st.live(B1)[0];
  ok('A1-3 ★B1 の題の担当の姓・説明欄の担当と変更の1行・lbrid は最後に1つ', /^\[RESERVED\] 通常_テスタ_/.test(b.title) && /^担当：テスタ 一郎$/m.test(b.desc)
     && /担当変更：テスト 二郎→テスタ 一郎/.test(b.desc) && b.desc.split('\n').pop() === 'lbrid：' + w.rid && b.desc.split('lbrid：').length === 2 && b.tags.lbResId === w.rid, JSON.stringify(b));
  ok('A1-4 ★台帳は E・F列', w.st.ledger[0][4] === 'A' && w.st.ledger[0][5] === 'テスタ 一郎' && w.st.ledger[0][8] === w.rid, JSON.stringify(w.st.ledger[0]));
  ok('A1-5 ★D1 の担当は A・新しい予定の ID・op は committed・job は全部 done', bk(w.rid).trainer_id === 'A' && bk(w.rid).trainer_event_id === a[0].id
     && phase('Gtest-a1-0000000001') === 'committed' && d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gtest-a1-0000000001'").every((j) => j.status === 'done'), JSON.stringify(bk(w.rid)));
  ok('A1-6 ロックは放してある', w.st.owner === null);
}
// A2
{
  const w = prep(4, { noShiftA: true });
  const before = w.snap();
  const r = w.ctx.reassignReservationTrainer('Uact', w.rid, 'A', 'B', { opId: 'Gtest-a2-0000000001' });
  ok('A2-1 ★新しい担当がシフト外 → SLOT_TAKEN・void・何も書かない', r.success === false && r.code === 'SLOT_TAKEN' && phase('Gtest-a2-0000000001') === 'voided'
     && bk(w.rid).trainer_id === 'B' && w.snap() === before, JSON.stringify([r, bk(w.rid)]));
}
// A3
{
  const w = prep(5, { w: { onCreate: (id, ev, st) => { if (id === 'tcalA') st.addEvent('tcalA', '✅ 他の 会員様｜セッション_line', ev.s, ev.e); } } });
  const r = w.ctx.reassignReservationTrainer('Uact', w.rid, 'A', 'B', { opId: 'Gtest-a3-0000000001' });
  ok('A3-1 ★2回目の読みで重なり → 自分の予定を消して void・SLOT_TAKEN・台帳と B1 は元のまま', r.success === false && r.code === 'SLOT_TAKEN' && phase('Gtest-a3-0000000001') === 'voided'
     && resv(w).every((e) => e.tags.lbResId !== w.rid) && w.st.ledger[0][4] === 'B' && /^\[RESERVED\] 通常_テスト_/.test(w.st.live(B1)[0].title) && resvB(w).length === 1, JSON.stringify(r));
}
// A4
{
  const w = prep(6);
  const before = w.snap();
  const real = w.out.UrlFetchApp;
  w.out.UrlFetchApp = { fetch: (url, opt) => { if (/\/resv\/confirm$/.test(url)) throw new Error('net'); return real.fetch(url, opt); } };
  const r = w.ctx.reassignReservationTrainer('Uact', w.rid, 'A', 'B', { opId: 'Gtest-a4-0000000001' });
  ok('A4-1 ★Worker に届かない → OUTCOME_PENDING・何も書かない', r.success === false && r.code === 'OUTCOME_PENDING' && w.snap() === before, JSON.stringify(r));
}
// A7 設計105 改訂5 V-4 ①：B1 の題を書いても読み直すと違う（書けていない）→ 題を元のまま確かめ・自分の新しい予定を消して void（何も変えていない）
{
  const w = prep(9);
  const e = w.st.live(B1)[0], t0 = e.title;
  Object.defineProperty(e, 'title', { get: () => t0, set: () => {}, configurable: true });
  const r = w.ctx.reassignReservationTrainer('Uact', w.rid, 'A', 'B', { opId: 'Gtest-a7-0000000001' });
  ok('A7-1 ★題が読み直しで違う → SERVER_ERROR・void・D1 の担当は B のまま・新しい担当に予定は無い・元の予定は残る',
     r.success === false && r.code === 'SERVER_ERROR' && phase('Gtest-a7-0000000001') === 'voided' && bk(w.rid).trainer_id === 'B' && resv(w).length === 0 && resvB(w).length === 1
     && w.st.ledger[0][4] === 'B', JSON.stringify([r, phase('Gtest-a7-0000000001'), bk(w.rid), resv(w).length]));
}
// A5
{
  const w = prep(7);
  const real = w.out.UrlFetchApp;
  w.out.UrlFetchApp = { fetch: (url, opt) => { if (/\/resv\/ack$/.test(url) && JSON.parse(opt.payload).commit === true) throw new Error('net'); return real.fetch(url, opt); } };
  const r = w.ctx.reassignReservationTrainer('Uact', w.rid, 'A', 'B', { opId: 'Gtest-a5-0000000001' });
  ok('A5-1 ★commit が届かない → OUTCOME_PENDING・段は confirmed', r.success === false && r.code === 'OUTCOME_PENDING' && phase('Gtest-a5-0000000001') === 'confirmed', JSON.stringify(r));
}
// A6
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = prep(8, { props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  const r = w.ctx.reassignReservationTrainer('Uact', w.rid, 'A', 'B');
  ok('A6-1 ★ledger：確定を呼ばずに今どおり（台帳・新しい担当の予定・B1 の題）', r.success === true && !w.st.fetched.some((f) => f.path === '/resv/confirm')
     && w.st.ledger[0][4] === 'A' && resv(w).length === 1 && resvB(w).length === 0 && /^\[RESERVED\] 通常_テスタ_/.test(w.st.live(B1)[0].title), JSON.stringify([r, w.st.fetched.map((f) => f.path)]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 担当替えの W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
