// 設計84 §3-2・I-NUM5・I-NUM8：報酬とセッション数（reward.js）を答えの表（fixtures/numbers-cases.json）で通す
//   実行: node worker/test/reward.test.js
//   ★答えの表の期待の値は billing のコードで作った値と同じ（会社 repo billing/test/numbers-answer.test.js が突き合わせる）
//   ★値は架空
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rewardForMonth } from '../src/lib/reward.js';
import { priceLine } from '../src/lib/numbers-line.js';
import { masterCols, masterByCustomer } from '../src/lib/contract-pick.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const F = JSON.parse(readFileSync(join(HERE, 'fixtures/numbers-cases.json'), 'utf8'));
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const contracts = { headers: F.headers, rows: F.contracts };
const byCust = masterByCustomer(F.contracts, masterCols(F.headers).cols);

// ---- 1件ずつ（答えの表）----
for (const c of F.cases) {
  const L = priceLine(c.booking, byCust, F.monthKey);
  if (c.expect.reason === 'skip') { ok('1件：' + c.name, L.verdict === 'skip', JSON.stringify(L)); continue; }
  if (c.expect.reason === 'type_unknown') { ok('1件：' + c.name, L.verdict === 'unknown' && L.countReason === 'type_unknown', JSON.stringify(L)); continue; }
  const rr = c.expect.reward === null ? (L.rewardReason === c.expect.reason) : (L.rewardReason === '');
  ok('1件の報酬：' + c.name, L.reward === c.expect.reward && rr, JSON.stringify(L));
  ok('1件の unit_fallback：' + c.name, L.unitFallback === c.expect.unitFallback);
}
// ---- 体験の報酬の月の境（2026-08 から 1,500）----
{
  const t = F.trialJuly;
  ok('体験の報酬：2026-07 は 1,000', priceLine(t.booking, byCust, t.monthKey).reward === t.expect.reward);
  ok('体験の報酬：2026-08 は 1,500', priceLine(t.booking, byCust, '2026-08').reward === 1500);
}
// ---- 月の合計（担当ごと）----
const R = rewardForMonth({ bookings: F.cases.map((c) => c.booking), contracts, monthKey: F.monthKey, nowMs: F.nowMs });
ok('state ok', R.state === 'ok');
for (const [tid, e] of Object.entries(F.expectTrainers)) {
  const g = R.byTrainer[tid] || {};
  ok(tid + ' 済みの件数と金額', g.done && g.done.count === e.done.count && g.done.amount === e.done.amount, JSON.stringify(g.done));
  ok(tid + ' 予約済みの件数と金額', g.upcoming && g.upcoming.count === e.upcoming.count && g.upcoming.amount === e.upcoming.amount, JSON.stringify(g.upcoming));
  ok(tid + ' 確認中の理由と数（I-NUM8）', JSON.stringify(Object.entries(g.unresolved || {}).sort()) === JSON.stringify(Object.entries(e.unresolved).sort()), JSON.stringify(g.unresolved));
  ok(tid + ' unit_fallback の数', g.unitFallback === e.unitFallback);
  ok(tid + ' 暫定の振替の数（関門② 中3）', g.transferProvisional === e.transferProvisional, String(g.transferProvisional));
}
ok('店舗の合計＝担当の和（済み）', R.store.done.count === 19 && R.store.done.amount === 11670 + 11020, JSON.stringify(R.store.done));
ok('種類別の件数（ペアは1回）', R.byTrainer.t2.done.byType['ペア'] === 1 && R.byTrainer.t1.done.byType['通常'] === 5, JSON.stringify(R.byTrainer.t1.done.byType));
// ---- ペアの人数が決まらない（1）行は金額を決めない（関門② 中4）----
{
  const b = { ...F.cases.find((c) => c.booking.book_type === 'ペア').booking, reservation_id: 'BP1', attendee_count: 1 };
  const L = priceLine(b, byCust, F.monthKey);
  ok('ペアで人数が1：金額を決めず pair_attendees_unknown（件数は数える）', L.verdict === 'count' && L.reward === null && L.sale === null && L.rewardReason === 'pair_attendees_unknown', JSON.stringify(L));
  const r = rewardForMonth({ bookings: [b], contracts, monthKey: F.monthKey, nowMs: F.nowMs });
  ok('ペアの人数が決まらない行は確認中に数える', r.store.done.count === 1 && r.store.unresolved.pair_attendees_unknown === 1);
}
// ---- 担当の無い行は '?'（I-NUM4）----
{
  const b = { ...F.cases[0].booking, reservation_id: 'BX', trainer_id: '' };
  const r = rewardForMonth({ bookings: [b], contracts, monthKey: F.monthKey, nowMs: F.nowMs });
  ok('担当の無い行は ? に数える', r.byTrainer['?'] && r.byTrainer['?'].done.count === 1 && !r.byTrainer[''], JSON.stringify(Object.keys(r.byTrainer)));
}
// ---- 列が決められない（単価の見出しが2つ）→ 件数は数え、金額は出さない ----
{
  const h = [...F.headers]; h[13] = '単価';
  const r = rewardForMonth({ bookings: [F.cases[0].booking], contracts: { headers: h, rows: F.contracts }, monthKey: F.monthKey, nowMs: F.nowMs });
  ok('見出しが決められなければ state=schema・件数は数え金額は0件ぶん', r.state === 'schema' && r.store.done.count === 1 && r.store.done.amount === 0 && r.store.unresolved.schema === 1, JSON.stringify(r.store));
}
console.log(`reward: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
