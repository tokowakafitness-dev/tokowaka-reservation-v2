// 設計85 §2-2・§8：契約行の選び方・単価・報酬の決まり（contract-pick.js）は報酬と売上で共通
//   実行: node worker/test/contract-pick.test.js
//   ★reward.js と sales.js が同じ priceLine（numbers-line.js）→ 同じ pickContract を呼ぶことをソースで固定する
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findHeader, masterCols, cellDate, cellNum, cellTicketPrice, typeMatch, pickContract, unitPriceFor, rewardSpec, rewardAmount, trialFeeFor, dateStrJst } from '../src/lib/contract-pick.js';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const src = (f) => readFileSync(join(HERE, '../src/lib', f), 'utf8');

ok('見出し：完全一致が接頭辞より先', findHeader(['旧チケット単価', 'チケット単価（1回）', 'チケット単価'], ['チケット単価']) === 2);
ok('見出し：接頭辞一致', findHeader(['チケット単価（1回）'], ['チケット単価']) === 0);
ok('見出し：2つ当たれば -2', findHeader(['単価', '単価'], ['単価']) === -2);
ok('列：単価が無ければ計算しない', masterCols(['種別', '開始日']).ok === false);
ok('日付：月だけの開始日は1日・終了日は末日', cellDate('2026/02', false) === '2026/02/01' && cellDate('2026-02', true) === '2026/02/28');
ok('日付：ISO（UTC）は日本時間の日', cellDate('2026-10-31T15:00:00.000Z', false) === '2026/11/01');
ok('数：空・読めないは0', cellNum('') === 0 && cellNum('16,500') === 0 && cellNum(5500) === 5500);
ok('チケット単価：日付の値は採らない', cellTicketPrice('2026-01-01T00:00:00.000Z') === 0 && cellTicketPrice(-1) === 0 && cellTicketPrice('6000') === 6000);
ok('種別：通常↔モニター・ペアは月額・チケットは月額と照合しない', typeMatch('通常', 'モニター') && typeMatch('ペア', '通常') && !typeMatch('チケット', '通常') && !typeMatch('通常', 'チケット'));
{
  const rows = [{ contentType: '通常', startDate: '2026/10/01', endDate: '', unitPrice: 1, idx: 1 }, { contentType: 'モニター', startDate: '2026/11/16', endDate: '', unitPrice: 2, idx: 2 }];
  ok('契約行：期間内で開始日が最も新しい行', pickContract(rows, '通常', '2026/11/20 10:00').unitPrice === 2 && pickContract(rows, '通常', '2026/11/10 10:00').unitPrice === 1);
  ok('契約行：期間外は無し', pickContract(rows, '通常', '2026/09/30 10:00') === null);
}
ok('単価：チケットはチケット単価・空なら単価の列（fallback）', unitPriceFor({ ticketPrice: 0, unitPrice: 7 }, 'チケット').fallback === true && unitPriceFor({ ticketPrice: 6, unitPrice: 7 }, 'チケット').price === 6);
ok('報酬：¥・円・100超は固定額', rewardSpec('¥5,000').kind === 'fixed' && rewardSpec('3000円').value === 3000 && rewardSpec(5000).kind === 'fixed' && rewardSpec('40').kind === 'rate');
ok('報酬：固定額は人数を掛け・%は切り捨て', rewardAmount({ kind: 'fixed', value: 1000 }, 0, 2) === 2000 && rewardAmount({ kind: 'rate', value: 33 }, 1000, 1) === 330);
ok('体験の報酬の月の境', trialFeeFor('2026-07') === 1000 && trialFeeFor('2026-08') === 1500);
ok('日時の文字は日本時間', dateStrJst(Date.UTC(2026, 10, 30, 15, 30)) === '2026/12/01 00:30');
// 共通であること（報酬と売上が同じ1か所を呼ぶ）
ok('reward.js と sales.js が同じ priceLine を呼ぶ', /from '\.\/numbers-line\.js'/.test(src('reward.js')) && /from '\.\/numbers-line\.js'/.test(src('sales.js')));
ok('priceLine が pickContract を呼ぶ（reward.js・sales.js は契約行を自分で選ばない）', /pickContract\(/.test(src('numbers-line.js')) && !/pickContract\(/.test(src('reward.js')) && !/pickContract\(/.test(src('sales.js')));
console.log(`contract-pick: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
