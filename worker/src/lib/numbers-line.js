// 設計84・85：予約1件の報酬と売上（reward.js と sales.js が同じ1か所を呼ぶ＝報酬と売上で契約行の選び方がずれない）
//   billing.gs importCalendarLog 576〜608 の分岐と同じ（行番号は 2026-12-05 時点）
//   ★金額を決められない行は null と理由を返す（0 にしない・I-NUM8）。理由は合計の「確認中 N」になる
//   ★純粋関数（D1・時計・環境を読まない）
import { countable } from './countable.js';
import {
  RENTAL_FEE, HPB_TRIAL_PRICE, TRANSFER_STORE_PRICE, TRANSFER_STORE_REWARD, TRANSFER_RENTAL_PRICE,
  trialFeeFor, pickContract, unitPriceFor, rewardSpec, rewardAmount, dateStrJst, transferMasterType,
} from './contract-pick.js';

/**
 * b：bookings の行／byCust：masterByCustomer の Map／monthKey：'YYYY-MM'
 * 返り値 { verdict, type, att, sale, reward, saleReason, rewardReason, unitFallback, countReason }
 *   verdict が 'count' 以外は計上しない（'unknown' は countReason に理由）
 *   sale はその行の明細の単価（レンタルは0・まとめで件数×2,000）
 */
export function priceLine(b, byCust, monthKey, opts) {
  const cv = countable(b);
  const out = { verdict: cv.verdict, type: cv.type, att: 1, sale: null, reward: null, saleReason: '', rewardReason: '', unitFallback: false, provisional: false, countReason: cv.reason };
  if (cv.verdict !== 'count') return out;
  const type = cv.type;
  //   opts.pairAttendees（1|2）：答え合わせで billing の明細の人数を当てるときだけ（見込みでは渡さない＝人数を決めない）
  const forced = opts && (opts.pairAttendees === 1 || opts.pairAttendees === 2) ? opts.pairAttendees : null;
  out.att = (type === 'ペア' && (forced || Number(b.attendee_count)) === 2) ? 2 : 1;
  //   ★ペアで人数が1（台帳の人数の欄が空でも1になる）の行は、billing が説明欄・連名から人数を推定する。
  //     D1 には説明欄も連名（氏名）も無い＝同じ推定ができない → 金額を決めない（見込みと確定から外す・関門② 中4）
  if (type === 'ペア' && out.att !== 2 && !forced) { out.saleReason = out.rewardReason = 'pair_attendees_unknown'; return out; }
  const trial = trialFeeFor(monthKey);
  if (type === 'レンタル') { out.sale = 0; out.reward = -RENTAL_FEE; return out; }
  if (type === 'HPB体験') { out.sale = HPB_TRIAL_PRICE; out.reward = trial; return out; }
  if (type === '体験') { out.sale = 0; out.reward = trial; return out; }
  if (type === '招待') { out.sale = 0; out.reward = 0; return out; }
  const rows = b.customer_id ? (byCust.get(b.customer_id) || []) : null;
  if (type === '振替') {
    const mt = transferMasterType(rows);
    //   ★顧客の契約が分からない振替は、billing と同じ暫定の額（店舗 5,500・報酬 1,000）で計上し、provisional に数える（関門② 中3）
    if (mt == null) { out.sale = TRANSFER_STORE_PRICE; out.reward = TRANSFER_STORE_REWARD; out.provisional = true; return out; }
    if (mt.indexOf('レンタル') >= 0) { out.sale = TRANSFER_RENTAL_PRICE; out.reward = 0; }
    else { out.sale = TRANSFER_STORE_PRICE; out.reward = TRANSFER_STORE_REWARD; }
    return out;
  }
  // 通常・モニター・チケット・ペア＝契約行で照合
  if (!b.customer_id) { out.saleReason = out.rewardReason = 'no_customer'; return out; }
  const m = pickContract(rows, type, dateStrJst(b.start_at));
  if (!m) { out.saleReason = out.rewardReason = 'no_contract'; return out; }
  const u = unitPriceFor(m, type);
  out.unitFallback = u.fallback;
  const unit = u.price * out.att;
  const spec = rewardSpec(m.rewardRaw);
  if (unit > 0) out.sale = unit; else out.saleReason = 'no_price';
  if (spec.kind === 'none') out.rewardReason = 'no_reward_rate';
  else if (spec.kind === 'rate' && unit <= 0) out.rewardReason = 'no_price';
  else out.reward = rewardAmount(spec, unit, out.att);
  return out;
}
