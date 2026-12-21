// 設計105 S3 §4-8：会員の統合（MemberMerge.js mergeMembers・op move_customer）の W の配線を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-merge.test.js
//   M1 d1：台帳を書く前に Worker で付け替え（2人の行・振替権）→ 台帳の顧客ID・振替権のシート → ack commit
//   M2 台帳と D1 の行の数が違う → 断る・台帳も名簿も書き換えない
//   M3 下見は Worker を呼ばない
//   M4 ledger：確定を呼ばない・今どおり（振替権のシートは触らない）
process.env.TZ = 'Asia/Tokyo';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, LB } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');
const { pluckFnFrom, pluckVarFrom } = await import('./_gas-lock-src.js');
import vm from 'node:vm';

const MM = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../gas/MemberMerge.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const NAME = 'テスト 太郎';
function world(o = {}) {
  const w = makeWorld(Object.assign({ d1, extra: { _edgeBodyReassign: () => ({ ok: true, skip: true }), _mmPayMerge: () => ({ ok: false, payOff: true }) } }, o));
  vm.runInContext(pluckFnFrom(MM, 'mergeMembers') + pluckVarFrom(LB, 'MAP_COL'), w.ctx);
  const map = [['h'], ['U' + '1'.repeat(32), 'M001', NAME, '', '', '', 'active', 'verified', '', '', '', '', ''], ['', 'M002', NAME, '', '', '', 'active', 'verified', '', '', '', '', '']];
  const mapSheet = { getLastRow: () => map.length, getLastColumn: () => 13,
    getRange: (r, c, nr, nc) => ({ getValues: () => map.slice(r - 1, r - 1 + (nr || 1)).map((x) => { const y = x.slice(c - 1, c - 1 + (nc || 1)); while (y.length < (nc || 1)) y.push(''); return y; }), setValue: (v) => { map[r - 1][c - 1] = v; } }) };
  const orig = w.out._lbSheet;
  w.out._lbSheet = (n) => (n === 'customer_line_map' ? mapSheet : orig(n));
  w.out.LINE_BOOKING = { RESV_SHEET: 'line_reservations', MAP_SHEET: 'customer_line_map' };
  w.map = map;
  return w;
}
function book(w, cid, day) {
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  const r = w.ctx._lbReserveCoreImpl({ customerId: cid, customerName: NAME, contractType: '通常', lineUserId: '' }, { trainerId: 'B', startISO: new Date(at(day, 10)).toISOString() }, 'line');
  if (!r.success) throw new Error('準備に失敗: ' + JSON.stringify(r));
  return r.reservationId;
}

// M3・M1
{
  const w = world();
  const r1 = book(w, 'M002', 3), r2 = book(w, 'M002', 4);
  w.st.tc.push(['M002', '2026/12/01 10:00', '2026/12/07 23:59', '', 'Wsrc']);
  const n0 = w.st.fetched.filter((f) => f.path === '/resv/confirm').length;
  w.ctx.mergeMembers('M001', 'M002');
  ok('M3-1 ★下見は Worker を呼ばない・何も書き換えない', w.st.fetched.filter((f) => f.path === '/resv/confirm').length === n0 && w.st.ledger.every((x) => x[2] === 'M002'));
  w.ctx.mergeMembers('M001', 'M002', true);
  const rows = d1.q('SELECT customer_id FROM bookings WHERE reservation_id IN (?, ?)', r1, r2);
  const op = d1.q("SELECT op_id, json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_kind = 'move_customer'")[0] || {};
  ok('M1-1 ★D1 も台帳も M001 へ・名簿の M002 は統合済み・振替権のシートも M001', rows.length === 2 && rows.every((x) => x.customer_id === 'M001') && w.st.ledger.every((x) => x[2] === 'M001')
     && w.map[2][7] === 'merged' && w.st.tc[0][0] === 'M001', JSON.stringify([rows, w.st.ledger.map((x) => x[2]), w.map[2], w.st.tc]));
  ok('M1-2 ★op は committed・job は done', op.p === 'committed' && d1.q('SELECT status FROM booking_outbox WHERE op_id = ?', op.op_id).every((j) => j.status === 'done'), JSON.stringify(op));
}
// M2（M1 で M001 に寄せた2行を、台帳だけ3行にして M002 へ寄せようとする）
{
  const w = world();
  w.map[1][1] = 'M002'; w.map[2][1] = 'M001';
  for (let i = 0; i < 3; i++) w.st.ledger.push(['2027/01/0' + (i + 1) + ' 10:00', NAME, 'M001', '', 'B', 'x', 'confirmed', '', 'Lm2_' + i]);
  w.ctx.mergeMembers('M002', 'M001', true);
  ok('M2-1 ★台帳と D1 の行の数が違う → 断る・台帳も名簿も書き換えない', w.st.ledger.every((x) => x[2] === 'M001') && w.map[2][7] === 'verified'
     && d1.q("SELECT COUNT(*) AS c FROM bookings WHERE customer_id = 'M001'")[0].c === 2, JSON.stringify(w.st.ledger.map((x) => x[2])));
}
// M4
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = world({ props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  w.st.ledger.push(['2027/01/01 10:00', NAME, 'M002', '', 'B', 'x', 'confirmed', '', 'Lx']);
  w.st.tc.push(['M002', '', '', '', 'Lsrc']);
  w.ctx.mergeMembers('M001', 'M002', true);
  ok('M4-1 ★ledger：確定を呼ばずに今どおり（振替権のシートは触らない）', w.st.ledger[0][2] === 'M001' && w.st.tc[0][0] === 'M002' && !w.st.fetched.some((f) => f.path === '/resv/confirm'), JSON.stringify(w.st.ledger[0]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 会員の統合の W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
