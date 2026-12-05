// 設計84 §3-2：報酬とセッション数（純粋関数・D1・時計・環境を読まない・I-NUM5）
//   入力は calcInputs（calc-inputs.js）の1か所からだけ組み立てる（I-NUM11）
//   ★billing の決まりと同じ答え（答えの表＝worker/test/fixtures/numbers-cases.json・billing のコードで作った値）
//   ★紹介報酬は入れない（「フォームの回答 1」に紹介者の列があるか未確認・質問13＝確定には billing の締めで入る）
import { masterCols, masterByCustomer } from './contract-pick.js';
import { priceLine } from './numbers-line.js';

export const REWARD_VERSION = 'reward-2026-12-05a';

function slot() { return { count: 0, amount: 0, byType: {} }; }
function bucket() { return { done: slot(), upcoming: slot(), unresolved: {}, unitFallback: 0, transferProvisional: 0 }; }

/**
 * { bookings, contracts: { rows: [{customer_id, idx, row}], headers }, monthKey, nowMs }
 *   → { state, byTrainer: { [tid|'?']: { done, upcoming, unresolved, unitFallback } }, store, lines, version }
 *   state：'ok'｜'schema'（契約の列が決められない＝金額は全部 null・件数だけ）
 *   ★担当の無い行（trainer_id ''）は '?'（トレーナーには出さず店舗の合計に数える・I-NUM4）
 */
export function rewardForMonth(inp) {
  const { bookings, contracts, monthKey, nowMs } = inp || {};
  const mc = masterCols((contracts && contracts.headers) || []);
  const byCust = mc.ok ? masterByCustomer((contracts && contracts.rows) || [], mc.cols) : new Map();
  const byTrainer = {}, store = bucket(), lines = [];
  for (const b of (bookings || [])) {
    const L = priceLine(b, byCust, monthKey);
    if (L.verdict === 'skip') continue;
    const tid = (b.trainer_id && String(b.trainer_id)) || '?';
    const T = byTrainer[tid] || (byTrainer[tid] = bucket());
    if (L.verdict === 'unknown') {
      for (const x of [T, store]) x.unresolved[L.countReason] = (x.unresolved[L.countReason] || 0) + 1;
      lines.push({ b, tid, ...L, reward: null });
      continue;
    }
    if (!mc.ok) { L.reward = null; L.rewardReason = 'schema'; }
    const done = b.status === 'consumed' || Number(b.start_at) <= Number(nowMs);
    for (const x of [T, store]) {
      const s = done ? x.done : x.upcoming;
      s.count++;
      s.byType[L.type] = (s.byType[L.type] || 0) + 1;
      if (L.reward != null) s.amount += L.reward;
      else x.unresolved[L.rewardReason] = (x.unresolved[L.rewardReason] || 0) + 1;
      if (L.unitFallback) x.unitFallback++;
      if (L.provisional) x.transferProvisional++;
    }
    lines.push({ b, tid, done, ...L });
  }
  return { state: mc.ok ? 'ok' : 'schema', byTrainer, store, lines, version: REWARD_VERSION, schemaBad: mc.bad };
}
