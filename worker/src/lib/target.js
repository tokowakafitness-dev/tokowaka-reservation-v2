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
  idealFreqTypes: ['チケット', 'レンタル'],   // 頻度を読む契約の種別（レンタルはオーナー 2026-12-25）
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

// ================================================================ 設計84 §31：翌月のあるべき（I-NUM27・関門① 3周目で通過した改訂3）
//   ★純粋関数。入力は今月と翌月の targetInputs の rows（memberTarget の結果）と nextInputs の材料だけ
//   ★合計＝翌月の枠の行が使える（行がある・as_of_month が今の月・世代が会員と同じ・写しが新しい・覆い方が limited・付与が写しの翌月の頻度と同じ）会員の付与（base_freq）。繰越を入れない
//   ★退会・休会の内訳は契約の写し（vhNextOf）から。monthly_quota の coverage では決めない。写しに行が無い・読み方が要確認・契約の空白は確認中
//   ★減る数の元は今月の状態を checking → paused → none → excluded の順に除いた残り（ok）だけ
//   ★回数券のパックが切れても減らさない（今月の理想の来店頻度のまま・ticketEnding に数える）
//   ★返すのは担当ごとの数と人数だけ（会員の ID・名前・金額の鍵を作らない）
export const NEXT_KEYS = Object.freeze(['target', 'booked', 'unbooked', 'members', 'checking', 'freqMissing', 'ticketEnding', 'paused', 'noContract']);
function nextZero() { const o = {}; for (const k of NEXT_KEYS) o[k] = 0; o.down = { withdraw: 0, pause: 0, other: 0 }; return o; }

/** 翌月の枠の行が使える：行がある・作った月が今の月・行の世代が会員の世代と同じ・会員の写しが新しい（§31-2(d)） */
function rowUsable(q, sv, nowKey) { return !!(q && sv && sv.fresh && q.asOf === String(nowKey) && q.bv != null && sv.bv != null && q.bv === sv.bv); }

/** 会員1人の翌月。返り値 { state: 'ok'|'checking'|'freq_missing'|'paused'|'none'|'excluded', target, booked, withdraw, pause, other, ticketEnding } */
export function memberNext(c1, c2, q, sv, ct, contractsOk, nowKey) {
  const o = { state: 'none', target: 0, booked: 0, withdraw: 0, pause: 0, other: 0, ticketEnding: false };
  const s1 = c1 ? c1.state : 'none';
  //   今月の状態の順（固定）：checking → paused → none → excluded → それ以外
  if (s1 === 'excluded') { o.state = 'excluded'; return o; }
  if (s1 === 'checking') { o.state = 'checking'; return o; }
  if (s1 === 'paused') { o.state = 'paused'; return o; }
  const curOk = s1 === 'ok';
  const C = contractsOk ? (ct || { state: 'missing' }) : { state: 'bad' };
  const hasMonthlySign = (c1 && c1.kind === 'monthly') || (c2 && c2.kind === 'monthly') || !!q;
  if (C.state !== 'ok') {
    //   写しにその会員の行が無い・要確認：月額の手がかりがあれば確認中（減らさない）。手がかりが無ければ回数券の道へ
    if (hasMonthlySign) { o.state = 'checking'; return o; }
  }
  //   今月の枠は月額で ok なのに写しは今月を覆わない＝写しと枠が食い違う＝確認中
  if (curOk && c1.kind === 'monthly' && C.state === 'ok' && !Number.isInteger(C.cur)) { o.state = 'checking'; return o; }
  const curBase = curOk ? (c1.kind === 'monthly' ? (C.state === 'ok' && Number.isInteger(C.cur) ? C.cur : null) : c1.target) : null;
  if (C.state === 'ok' && C.next != null) {
    //   翌月を覆う月額の行がある
    if (C.next === 0) {   // 休会（頻度0の行）
      //   ★関門② 高：翌月の枠の行が使える（limited・付与0）ときだけ減らす。行が無い・古い・世代が違う＝確認中
      if (!rowUsable(q, sv, nowKey) || q.coverage !== 'limited' || q.baseFreq !== 0) { o.state = 'checking'; return o; }
      o.state = 'ok'; o.target = 0;
      if (curOk && c1.kind === 'monthly' && curBase > 0) o.pause = curBase;
      return o;
    }
    const usable = rowUsable(q, sv, nowKey) && q.coverage === 'limited' && Number.isInteger(q.baseFreq) && q.baseFreq === C.next;
    if (!usable) { o.state = 'checking'; return o; }
    o.state = 'ok'; o.target = q.baseFreq; o.booked = Math.min(Math.max(0, q.used), q.baseFreq);
    if (curOk && curBase != null) o.other = o.target - curBase;
    else if (s1 === 'none') o.other = o.target;   // 翌月から月額が始まる
    return o;
  }
  if (C.state === 'ok' && C.cur != null) {
    //   今月は月額・翌月を覆う月額の行が無い
    if (C.later) { o.state = 'checking'; return o; }   // 契約の空白（翌月より後に始まる行がある）＝退会と言わない
    //   ★関門② 高：翌月の枠の行が使える（uncovered＝枠の計算も翌月を覆わないと言っている）ときだけ退会で減らす。行が無い・古い・世代が違う＝確認中
    if (!rowUsable(q, sv, nowKey) || q.coverage !== 'uncovered') { o.state = 'checking'; return o; }
    if (curOk && c1.kind === 'monthly' && curBase > 0) o.withdraw = curBase;
    o.state = 'ok'; o.target = 0;
    //   翌月に回数券があればその分を足す（月額は終わる）
    if (c2 && c2.kind === 'ticket') {
      if (c2.state === 'ok') { o.target = c2.target; o.booked = c2.booked; }
      else if (c2.state === 'freq_missing') o.state = 'freq_missing';
      else if (c2.state === 'checking') o.state = 'checking';
    }
    return o;
  }
  //   今月も翌月も月額の行が無い：回数券の道
  if (c2 && c2.kind === 'ticket') {
    if (c2.state === 'checking') { o.state = 'checking'; return o; }
    if (c2.state === 'freq_missing') { o.state = 'freq_missing'; return o; }
    if (c2.state === 'ok') { o.state = 'ok'; o.target = c2.target; o.booked = c2.booked; if (curOk && curBase != null) o.other = o.target - curBase; else if (s1 === 'none') o.other = o.target; return o; }
  }
  if (c1 && c1.kind === 'ticket') {
    //   今月は回数券・翌月に有効なパックが無い＝減らさない（今月の理想の来店頻度のまま）
    if (s1 === 'freq_missing') { o.state = 'freq_missing'; return o; }
    if (curOk) { o.state = 'ok'; o.target = c1.target; o.booked = c2 ? Number(c2.booked || 0) : 0; o.ticketEnding = true; return o; }
  }
  return o;   // 契約なし
}

/** 担当ごとに足す。curRows／nextRows＝targetInputs の rows（会員ごと）・NI＝nextInputs。返り値 Map(trainerKey → 数) と店舗の合計 */
export function nextTarget(curRows, nextRows, NI, nowKey) {
  const cur = new Map((curRows || []).map((r) => [r.customerId, r]));
  const by = new Map(), total = nextZero();
  const add = (s, r) => {
    if (r.state === 'excluded') return;
    s.members++;
    if (r.state === 'paused') { s.paused++; return; }
    if (r.state === 'checking') { s.checking++; return; }
    if (r.state === 'freq_missing') { s.freqMissing++; return; }
    if (r.state === 'none') { s.noContract++; return; }
    s.target += r.target; s.booked += Math.min(r.booked, r.target); s.unbooked += Math.max(0, r.target - r.booked);
    if (r.ticketEnding) s.ticketEnding++;
    s.down.withdraw += r.withdraw; s.down.pause += r.pause; s.down.other += r.other;
  };
  for (const c2 of (nextRows || [])) {
    const cid = c2.customerId;
    const r = memberNext(cur.get(cid) || null, c2, NI.quota.get(cid) || null, NI.sv.get(cid) || null, NI.contract.get(cid) || null, NI.contractsOk, nowKey);
    const k = c2.trainerKey || '?';
    if (!by.has(k)) by.set(k, nextZero());
    add(by.get(k), r); add(total, r);
  }
  return { by, total };
}
