// 設計85 §2・§8：売上（sales.js）を答えの表（fixtures/numbers-cases.json）で通す
//   実行: node worker/test/sales.test.js
//   ★答えの表の期待の値は billing のコードで作った値と同じ（会社 repo billing/test/numbers-answer.test.js が突き合わせる）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { salesForMonth } from '../src/lib/sales.js';
import { priceLine } from '../src/lib/numbers-line.js';
import { masterCols, masterByCustomer } from '../src/lib/contract-pick.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const F = JSON.parse(readFileSync(join(HERE, 'fixtures/numbers-cases.json'), 'utf8'));
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const contracts = { headers: F.headers, rows: F.contracts };
const byCust = masterByCustomer(F.contracts, masterCols(F.headers).cols);

for (const c of F.cases) {
  if (c.expect.reason === 'skip' || c.expect.reason === 'type_unknown') continue;
  const L = priceLine(c.booking, byCust, F.monthKey);
  const why = c.expect.sale === null ? L.saleReason === c.expect.reason : L.saleReason === '';
  ok('1件の売上：' + c.name, L.sale === c.expect.sale && why, JSON.stringify(L));
}
const S = salesForMonth({ bookings: F.cases.map((c) => c.booking), contracts, monthKey: F.monthKey });
for (const [k, v] of Object.entries(F.expectSummary)) ok('店舗のまとめ ' + k, S.summary[k] === v, `${S.summary[k]} ≠ ${v}`);
ok('レンタルは件数×2,000（明細の単価は0）', S.summary.rental === 2000 && S.rows.find((r) => r.rid === 'B09').unit_price === 0);
ok('入会金は開始日の月だけ（10月開始の 22,000 は入らない）', S.summary.admission === 11000);
ok('入会金は11月開始の行（ISO の日付でも日本時間の11/1）', salesForMonth({ bookings: [], contracts, monthKey: '2026-10' }).summary.admission === 22000);
ok('確認中の理由と数（no_price・no_customer・no_contract・type_unknown）', S.unresolved.no_price === 1 && S.unresolved.no_customer === 1 && S.unresolved.no_contract === 1 && S.unresolved.type_unknown === 1 && Object.keys(S.unresolved).length === 4, JSON.stringify(S.unresolved));
ok('unit_fallback の件数を出す（質問17）', S.unitFallback === 1);
ok('暫定の振替の件数を出す（関門② 中3）', S.transferProvisional === 1 && S.rows.find((r) => r.rid === 'B23').unit_price === 5500);
ok('顧客ごとの売上（紹介報酬の元・通常/モニター/チケット/ペア）', S.byCustomer.C1 === 5500 * 3 + 6000 && S.byCustomer.C8 === 3300 && S.byCustomer.C7 === 8000 && !S.byCustomer.C4, JSON.stringify(S.byCustomer));
ok('出力に氏名が無い（customer_id だけ）', !JSON.stringify(S.rows).includes('テスト'));
console.log(`sales: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
