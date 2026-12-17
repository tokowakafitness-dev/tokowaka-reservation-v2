// 設計105 S3 T8・T16（の一部）：操作ID の段・照会・墓標（本物の SQLite・/resv/op の入口から）
//   ★墓標が先に入れば、後から来た確定の booking_ops の INSERT は主キーで当たり batch ごと戻る（I-BK17）
//   実行: node worker/test/resv-op.test.js
import { startD1 } from './_resv-bridge.mjs';
import { phaseOf, opStateOf, entryVerdict, settleStatement } from '../src/lib/resv-op.js';
import { confirmOpsInsert } from '../src/lib/booking-guard.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

// ---------- 純粋な判定 ----------
ok('P-1 段を読む', phaseOf('{"phase":"committed"}') === 'committed' && phaseOf('{"phase":"x"}') === null && phaseOf('壊れ') === null);
ok('P-2 committed だけ done', opStateOf({ result_json: '{"phase":"committed"}' }) === 'done');
ok('P-3 confirmed・needs_owner は pending', opStateOf({ result_json: '{"phase":"confirmed"}' }) === 'pending' && opStateOf({ result_json: '{"phase":"needs_owner"}' }) === 'pending');
ok('P-4 voided・settled は not_done', opStateOf({ result_json: '{"phase":"voided"}' }) === 'not_done' && opStateOf({ result_json: '{"phase":"settled"}' }) === 'not_done');
ok('P-5 行が無い＝none・段が読めない＝unknown（done と言わない）', opStateOf(null) === 'none' && opStateOf({ result_json: '{}' }) === 'unknown');
ok('P-6 入口：同じ中身は same・違えば reused・無ければ none', entryVerdict(null, 'h') === 'none'
   && entryVerdict({ request_hash: 'h' }, 'h') === 'same' && entryVerdict({ request_hash: 'settle' }, 'h') === 'reused');

const d1 = await startD1();
try {
  const OP = 'u0000000-0000-4000-8000-000000000001';
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");   // 墓標は truth=d1 の間だけ（T8-10）
  ok('T8-前提 truth=d1', d1.q('SELECT truth FROM booking_meta WHERE id = 1')[0].truth === 'd1');
  // ---------- 照会と墓標（入口から）----------
  ok('T8-0 形の違う op_id は 400', d1.post('/resv/op', { opId: 'bad id' }).code === 'BAD_OP_ID');
  ok('T8-1 行が無ければ none（墓標は置かない）', d1.post('/resv/op', { opId: OP }).state === 'none' && d1.q('SELECT COUNT(*) AS n FROM booking_ops')[0].n === 0);
  ok('T8-2 settle で墓標を置く → not_done', d1.post('/resv/op', { opId: OP, settle: true }).state === 'not_done');
  ok('T8-2b 墓標は settle の形', (() => { const r = d1.q('SELECT * FROM booking_ops WHERE op_id = ?', OP)[0]; return r && r.op_kind === 'settle' && r.request_hash === 'settle' && r.primary_rid === '' && r.customer_id === null; })());
  // 後から確定が来る：booking_ops の INSERT（同じ batch の最後の砦）が主キーで当たる
  d1.exec(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, origin, created_at, updated_at, write_token)
    VALUES ('W20270115100000_B_aaaa0001', 'S1', 'S1', 'C0001', 'B', 1, 2, 'normal', '', 1, 'booked', 1, 1, 1, 'paid', 0, 'line', '', '', '', 'worker', 1, 1, '${OP}')`);
  const [q, a] = confirmOpsInsert({ op: OP, kind: 'reserve', actor: 'customer', cid: 'C0001', primaryRid: 'W20270115100000_B_aaaa0001', hash: 'h1',
    result: JSON.stringify({ phase: 'confirmed' }), now: 3 });
  let threw = false;
  try { d1.run(q, ...a); } catch (_) { threw = true; }
  ok('T8-3 ★墓標の後に来た確定の booking_ops は主キーで当たる（batch ごと戻る）', threw);
  ok('T8-3b 照会は not_done のまま（確定の行に置き換わらない）', d1.post('/resv/op', { opId: OP }).state === 'not_done');
  // 確定が先：settle は何もしない
  const OP2 = 'u0000000-0000-4000-8000-000000000002';
  const [q2, a2] = confirmOpsInsert({ op: OP2, kind: 'reserve', actor: 'customer', cid: 'C0001', primaryRid: 'NOPE', hash: 'h2',
    result: JSON.stringify({ phase: 'confirmed' }), now: 4 });
  let threw2 = false;
  try { d1.run(q2, ...a2); } catch (_) { threw2 = true; }
  ok('T8-4 最後の砦：この op が書いた行でなければ primary_rid が NULL で戻る', threw2);
  d1.exec(`UPDATE bookings SET write_token = '${OP2}'`);
  const [q3, a3] = confirmOpsInsert({ op: OP2, kind: 'reserve', actor: 'customer', cid: 'C0001', primaryRid: 'W20270115100000_B_aaaa0001', hash: 'h2',
    result: JSON.stringify({ phase: 'confirmed' }), now: 4 });
  d1.run(q3, ...a3);
  ok('T8-5 確定が先なら pending', d1.post('/resv/op', { opId: OP2 }).state === 'pending');
  ok('T8-6 ★確定が先なら settle は何もしない（墓標で上書きしない）', d1.post('/resv/op', { opId: OP2, settle: true }).state === 'pending'
     && d1.q('SELECT request_hash FROM booking_ops WHERE op_id = ?', OP2)[0].request_hash === 'h2');
  d1.exec(`UPDATE booking_ops SET result_json = '{"phase":"committed"}' WHERE op_id = '${OP2}'`);
  ok('T8-7 committed なら done', d1.post('/resv/op', { opId: OP2 }).state === 'done');
  const resp = JSON.stringify(d1.post('/resv/op', { opId: OP2 }));
  ok('T14-1 ★照会の応答に予約ID・顧客IDを出さない', resp.indexOf('W2027') < 0 && resp.indexOf('C0001') < 0, resp);
  ok('T8-8 合言葉が違えば 403', d1.post('/resv/op', { opId: OP2 }, { 'X-Ingest-Secret': 'nope' })._status === 403);
  // ★truth が d1 でなければ settle しない（Worker を先に main へ出す条件：ledger の間は何も書かない）
  const OP3 = 'u0000000-0000-4000-8000-000000000003';
  const truth0 = d1.q('SELECT truth FROM booking_meta WHERE id = 1')[0].truth;
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const n0 = d1.q('SELECT COUNT(*) AS n FROM booking_ops')[0].n;
  ok('T8-10 ★truth=ledger なら settle しても墓標を置かない（none・行は増えない）', d1.post('/resv/op', { opId: OP3, settle: true }).state === 'none'
     && d1.q('SELECT COUNT(*) AS n FROM booking_ops')[0].n === n0);
  d1.exec(`UPDATE booking_meta SET truth = '${truth0}' WHERE id = 1`);
  ok('T8-10b 前提：truth=d1 に戻せば同じ op_id で墓標が入る', truth0 === 'd1' && d1.post('/resv/op', { opId: OP3, settle: true }).state === 'not_done');
  ok('T8-9 墓標の文は INSERT OR IGNORE（置き換えない）', /^INSERT OR IGNORE INTO booking_ops/.test(settleStatement('x', 1)[0]));
} finally {
  await d1.close();
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 操作ID の段・照会・墓標 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
