// 設計85 §2：売上（純粋関数・D1・時計・環境を読まない）
//   billing.gs importCalendarLog 635〜688（店舗売上サマリー）と同じ決まり。入力は calcInputs の1か所から（I-NUM11）
//   ★金額を決められない行は合計に入れず unresolved に数える（billing は単価0で計上して締めを止める＝どちらも隠さない）
//   ★チケット単価が空なら単価の列で計上し unit_fallback に数える（質問17 確定）
//   ★増減（compareMonthsD1）と見込み（forecastMonthD1）は2月（質問13 確定）
import { masterCols, masterByCustomer, RENTAL_FEE } from './contract-pick.js';
import { priceLine } from './numbers-line.js';

export const SALES_VERSION = 'sales-2026-12-05a';
const SUM_KEY = { '通常': 'normal', 'モニター': 'monitor', 'チケット': 'ticket', '振替': 'transfer', 'HPB体験': 'hpb', 'ペア': 'pair' };
const REFERRAL_TYPES = ['通常', 'モニター', 'チケット', 'ペア'];

/**
 * { bookings, contracts: { rows, headers }, monthKey }
 *   → { state, rows: [{ rid, start_at, type, unit_price, attendees, amount, customer_id, why }],
 *       summary: { normal, monitor, rental, ticket, transfer, hpb, pair, admission, total }, byCustomer, unresolved, unitFallback, lines, version }
 */
export function salesForMonth(inp) {
  const { bookings, contracts, monthKey } = inp || {};
  const mc = masterCols((contracts && contracts.headers) || []);
  const byCust = mc.ok ? masterByCustomer((contracts && contracts.rows) || [], mc.cols) : new Map();
  const summary = { normal: 0, monitor: 0, rental: 0, ticket: 0, transfer: 0, hpb: 0, pair: 0, admission: 0, total: 0 };
  const unresolved = {}, byCustomer = {}, rows = [], lines = [];
  let unitFallback = 0, rentalN = 0, transferProvisional = 0;
  const bump = (k) => { unresolved[k] = (unresolved[k] || 0) + 1; };
  for (const b of (bookings || [])) {
    const L = priceLine(b, byCust, monthKey);
    if (L.verdict === 'skip') continue;
    if (L.verdict === 'unknown') { bump(L.countReason); lines.push({ b, ...L, sale: null }); continue; }
    if (!mc.ok) { L.sale = null; L.saleReason = 'schema'; }
    if (L.unitFallback) unitFallback++;
    if (L.provisional) transferProvisional++;
    if (L.type === 'レンタル') rentalN++;
    if (L.sale == null) bump(L.saleReason);
    else {
      const k = SUM_KEY[L.type];
      if (k) summary[k] += L.sale;
      if (REFERRAL_TYPES.includes(L.type) && L.sale > 0 && b.customer_id) byCustomer[b.customer_id] = (byCustomer[b.customer_id] || 0) + L.sale;
    }
    rows.push({ rid: b.reservation_id, start_at: b.start_at, type: L.type, unit_price: L.sale, attendees: L.att, amount: L.sale, customer_id: b.customer_id || null, why: L.saleReason || '' });
    lines.push({ b, ...L });
  }
  summary.rental = rentalN * RENTAL_FEE;
  // 入会金：契約行の入会金を開始日の月に（同じシートの行を2回数えない）
  if (mc.ok) {
    const ym = String(monthKey).replace('-', '/');
    const seen = new Set();
    for (const list of byCust.values()) for (const m of list) {
      if (seen.has(m.idx)) continue; seen.add(m.idx);
      if (m.admission && m.startDate.substring(0, 7) === ym) summary.admission += m.admission;
    }
  }
  summary.total = summary.normal + summary.monitor + summary.rental + summary.ticket + summary.transfer + summary.hpb + summary.pair + summary.admission;
  return { state: mc.ok ? 'ok' : 'schema', rows, summary, byCustomer, unresolved, unitFallback, transferProvisional, lines, version: SALES_VERSION };
}
