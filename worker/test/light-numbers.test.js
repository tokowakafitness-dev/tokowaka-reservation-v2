// 設計92 §7：数値タブ（priceLine）が billing と同じ答えになることの答えの表（billing 側の light-course.test.js と同じ数字）
//   前の月は60分の行の単価・その月の1日からライトの単価。報酬は floor（月3 ¥5,450 → ¥1,907）。最低保証は当たらない。
//   ライトのチケット・月の途中から始まるライトの行（日単位で替わる＝billing と同じ既存の性質）。予約の長さ（session_min）は金額に使わない
//   ★会員は架空の値だけ
import { priceLine } from '../src/lib/numbers-line.js';
import { masterByCustomer } from '../src/lib/contract-pick.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const J = (x) => JSON.stringify(x);

const cols = { type: 1, reward: 2, admission: 3, unitPrice: 4, ticketPrice: 5, start: 6, end: 7 };
const rows = [
  { idx: 0, customer_id: 'CA', row: ['会員A', '通常', 35, 0, 11000, '', '2026/09/01', '2026/11/30'] },
  { idx: 1, customer_id: 'CA', row: ['会員A', '通常', 35, 0, 5450, '', '2026/12/01', ''] },
  { idx: 2, customer_id: 'CA', row: ['会員A', 'チケット', 35, 0, '', 6000, '2026/12/01', '2027/01/31'] },
  { idx: 3, customer_id: 'CB', row: ['会員B', '通常', 35, 0, 9900, '', '2026/09/01', '2026/12/14'] },
  { idx: 4, customer_id: 'CB', row: ['会員B', '通常', 35, 0, 4950, '', '2026/12/15', ''] },
];
const by = masterByCustomer(rows, cols);
const at = (ymd, hm) => new Date(ymd + 'T' + hm + ':00+09:00').getTime();
const b = (cid, ymd, hm, bt, min) => ({ customer_id: cid, start_at: at(ymd, hm), end_at: at(ymd, hm) + min * 60000, session_min: min, kind: 'normal', book_type: bt, status: 'consumed', attendee_count: 1 });
const P = (row, mk) => priceLine(row, by, mk);

const n1 = P(b('CA', '2026-11-20', '10:00', '通常', 60), '2026-11');
ok('N-1 11月は60分の行の単価 ¥11,000・報酬 ¥3,850', n1.sale === 11000 && n1.reward === 3850, J(n1));
const d2 = P(b('CA', '2026-12-03', '10:00', '通常', 30), '2026-12');
ok('N-2 ★12/1 からライトの単価 ¥5,450・報酬 floor(5450×35%)=¥1,907（最低保証なし）', d2.sale === 5450 && d2.reward === 1907, J(d2));
const d4 = P(b('CA', '2026-12-17', '10:00', 'チケット', 30), '2026-12');
ok('N-3 ライトのチケットはチケット単価 ¥6,000・報酬 ¥2,100', d4.sale === 6000 && d4.reward === 2100, J(d4));
const b1 = P(b('CB', '2026-12-10', '11:00', '通常', 60), '2026-12'), b2 = P(b('CB', '2026-12-20', '11:00', '通常', 60), '2026-12');
ok('N-4 月の途中から始まるライトの行：12/14 までは60分の行・12/15 からはライトの行（billing と同じ日単位）', b1.sale === 9900 && b1.reward === 3465 && b2.sale === 4950 && b2.reward === 1732, J([b1, b2]));
const same = P(Object.assign(b('CA', '2026-12-03', '10:00', '通常', 30), { session_min: 60, end_at: at('2026-12-03', '11:00') }), '2026-12');
ok('N-5 予約の長さ（session_min・end_at）は金額に使わない', same.sale === d2.sale && same.reward === d2.reward);

console.log(`${fail ? '❌' : '✅'} 設計92 数値タブの答えの表（billing と同じ）: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
