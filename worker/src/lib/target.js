// 設計84 §23（段1.5）：あるべきセッション（決定0299）。会員ごとに計算し、担当で足す
//   ★純粋関数（D1・時計・環境を読まない・I-NUM5）。入力は calc-inputs.js の targetInputs だけ（I-NUM11）
//   ★判定できない会員は合計に入れない（「確認中 N人」・I-NUM18）。0 で埋めない・推測しない
//   ★オーナーの答え（設計84 §23-12 Q1〜Q13）は TARGET_RULES の1か所。答えが変わったらここだけを直す
import { monthlyRemainOf, rowAsOfOk } from './remain-from-d1.js';
import { pickContract, unitPriceFor, rewardSpec, rewardAmount } from './contract-pick.js';

/** オーナーの答え（2026-12-17 はすべて推奨どおり）。値を変えると計算が変わる（検査 target.test.js が各値を通す） */
export const TARGET_RULES = Object.freeze({
  proRate: false,            // Q1 月の途中で始まる・終わる：枠（monthly_quota.quota）のまま。日割りしない（false 以外は未実装＝作らない）
  pausedZero: true,          // Q2 休会：あるべき 0・「休会 N人」
  //   Q3 体験・振替・HPB はあるべきにも未予約の引き算にも入れない＝枠を使った予約（月額の used・チケットの引当）だけで数える。振替は件数だけ
  idealFreqHeaders: ['理想の来店頻度'],   // Q4 契約の写しの列（接頭辞一致：「理想の来店頻度（月あたり回数）」も当たる）
  idealFreqMax: 31,
  monthlyOverTicket: true,   // Q8 月額と回数券の両方：月額の枠だけ
  subtractLent: true,        // Q9 あるべき＝枠 − 前借りされた回数
  uncoveredCounts: false,    // Q11 契約が切れ繰越だけ残る月はあるべきに入れない
  clampPerMember: true,      // Q12 予約済みはあるべきで頭打ち・超えた分は超過
  pausedStatuses: ['休会'],
  excludedStatuses: ['退会', '統合済み'],
});

/**
 * 会員1人のあるべき。
 *   m = { customerId, status, quota: {quota, used, lent, coverage, as_of_month}|null, fresh: bool, hasTicket: bool,
 *         ticketUsed, monthlyDone, ticketDone, transfer, idealFreq: number|null, unit: number|null, unitReason }
 *   nowKey＝今の月（'YYYY-MM'）。返り値 { kind, state, target, booked, done, upcoming, unbooked, over, transfer, unit }
 *     state：'ok'｜'checking'（判定できない）｜'freq_missing'（回数券で記入なし）｜'paused'（休会）｜'none'（その月の契約なし）
 */
export function memberTarget(m, nowKey, rules) {
  const R = rules || TARGET_RULES;
  const st = String(m.status || '');
  const out = { kind: null, state: 'none', target: 0, booked: 0, done: 0, upcoming: 0, unbooked: 0, over: 0, transfer: Number(m.transfer || 0), unit: null };
  if (R.excludedStatuses.includes(st)) { out.state = 'excluded'; return out; }
  if (R.pausedZero && R.pausedStatuses.includes(st)) { out.state = 'paused'; out.why = 'paused'; return out; }
  const q = m.quota;
  let target = null, used = 0, done = 0;
  if (q && (q.coverage !== 'uncovered' || R.uncoveredCounts) && (R.monthlyOverTicket || !m.hasTicket)) {
    out.kind = 'monthly';
    const rem = monthlyRemainOf(q);
    //   why＝何が判定できないか（2026-12-22 オーナー：確認中の会員の一覧に理由）
    if (!m.fresh || !rem.ok || q.coverage === 'unlimited' || !rowAsOfOk(q, nowKey)) { out.state = 'checking'; out.why = !m.fresh ? 'not_fresh' : q.coverage === 'unlimited' ? 'unlimited' : !rem.ok ? (rem.why || 'coverage_missing') : 'as_of_stale'; return out; }
    if (q.coverage === 'uncovered') target = 0;   // uncoveredCounts のときだけ来る（繰越の分は新しく予約できない＝0）
    else target = Number(q.quota) - (R.subtractLent ? Number(q.lent) : 0);
    used = Number(q.used); done = Number(m.monthlyDone || 0);
  } else if (m.hasTicket) {
    out.kind = 'ticket';
    if (!m.fresh) { out.state = 'checking'; out.why = 'not_fresh'; return out; }
    const f = m.idealFreq;
    if (!(Number.isInteger(f) && f > 0 && f <= R.idealFreqMax)) { out.state = 'freq_missing'; out.why = 'freq_missing'; out.booked = Number(m.ticketUsed || 0); out.done = Number(m.ticketDone || 0); out.upcoming = Math.max(0, out.booked - out.done); return out; }
    target = f; used = Number(m.ticketUsed || 0); done = Number(m.ticketDone || 0);
  } else {
    return out;   // その月に有効な契約が無い（月額の行も回数券も無い・契約が切れた月）
  }
  if (!Number.isFinite(target) || target < 0 || !Number.isFinite(used) || used < 0) { out.state = 'checking'; out.why = 'bad_numbers'; return out; }
  out.state = 'ok';
  out.target = target;
  out.booked = R.clampPerMember ? Math.min(used, target) : used;
  out.over = Math.max(0, used - target);
  out.done = Math.min(Math.max(0, done), out.booked);
  out.upcoming = out.booked - out.done;
  out.unbooked = Math.max(0, target - used);
  out.unit = (typeof m.unit === 'number' && Number.isFinite(m.unit)) ? m.unit : null;
  return out;
}

/** 会員の結果を担当ごとに足す。金額は単価の決まった会員だけ（決まらない会員は回数に入れ yenExcluded に数える） */
export function sumTargets(list) {
  const s = { members: 0, monthly: 0, ticket: 0, paused: 0, freqMissing: 0, checking: 0, noContract: 0,
    target: 0, booked: 0, done: 0, upcoming: 0, unbooked: 0, over: 0, transfer: 0,
    yen: { target: 0, booked: 0, done: 0, unbooked: 0 }, yenExcluded: 0 };
  for (const r of list) {
    if (r.state === 'excluded') continue;
    s.members++;
    s.transfer += r.transfer || 0;
    if (r.state === 'paused') { s.paused++; continue; }
    if (r.state === 'none') { s.noContract++; continue; }
    if (r.kind === 'monthly') s.monthly++; else if (r.kind === 'ticket') s.ticket++;
    if (r.state === 'checking') { s.checking++; continue; }
    if (r.state === 'freq_missing') { s.freqMissing++; continue; }
    s.target += r.target; s.booked += r.booked; s.done += r.done; s.upcoming += r.upcoming; s.unbooked += r.unbooked; s.over += r.over;
    if (r.unit == null) { s.yenExcluded++; continue; }
    s.yen.target += r.target * r.unit; s.yen.booked += r.booked * r.unit; s.yen.done += r.done * r.unit; s.yen.unbooked += r.unbooked * r.unit;
  }
  return s;
}

/**
 * 会員1人の1回あたりの報酬（単価×報酬割合）。priceLine と同じ部品（pickContract → unitPriceFor → rewardSpec → rewardAmount）
 *   dates：契約を探す日（'yyyy/MM/dd'）の候補。前から順に当たった契約を使う
 *   返り値 { unit: number|null, reason }
 */
export function unitRewardOf(masterRows, kind, dates) {
  if (!masterRows || !masterRows.length) return { unit: null, reason: 'no_contract' };
  const type = kind === 'ticket' ? 'チケット' : '通常';
  let m = null;
  for (const d of dates) { m = pickContract(masterRows, type, d); if (m) break; }
  if (!m) return { unit: null, reason: 'no_contract' };
  const u = unitPriceFor(m, type);
  const spec = rewardSpec(m.rewardRaw);
  if (spec.kind === 'none') return { unit: null, reason: 'no_reward_rate' };
  if (spec.kind === 'rate' && !(u.price > 0)) return { unit: null, reason: 'no_price' };
  return { unit: rewardAmount(spec, u.price, 1), reason: '' };
}
