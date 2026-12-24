// 来店の履歴（2026-12-22 オーナー決定・設計117）。トレーナー・オーナーの「お客様の詳細」のいちばん下。
//   ★読むだけ。数え方の決まりはこのファイルの1か所（GAS の写し gas/LineBooking.js の _lbVh* は1文字も違わない形で同じ規則＝visit-history.test.js が突き合わせる）。
//
//   来店      … D1 の写し status 'booked'（台帳 confirmed）で、開始が今より前
//   当日取消  … status 'consumed'（台帳 consumed＝前日17時以降の取消・消化あり）。回数には数えず一覧に「当日取消」で出す
//   出さない  … 'cancelled'（無料の取消）・'changed'（変更前の予約）
//   ★会員本人の「これまでの記録」（compatMyReservations・GAS getMyReservations）と同じ分け方（MODEL §4）
//
//   月は日本時間。回数は今月・先月・先々月の3つ。一覧は「3か月前の同じ日（その月に無ければ月末）の0時」から。
//   当日取消を数えるかの既定（数えない）は VH_COUNT_SAMEDAY の1か所で変える。
//
//   ★設計117 改訂2（2026-12-24 オーナー要望「予約の履歴」）：今月だけ、来店に「今月のこれからの予約」（booked で開始が今以後・今月中〔日本時間〕）を
//     足して数える（目標＝月の契約の回数に届くかが分かるように）。counts[0] に内訳 visit（来店）・upcoming（予約）を付け n＝visit＋upcoming。
//     先月・先々月は来店だけ（内訳の鍵を作らない）。来月の予約・当日取消・無料取消・変更前は足さない。一覧は今のまま（これからの予約は出さない）。
//     ★GAS の写し（_lbVh*）は予約を数えない（Worker が答えないときの代わり）＝内訳の鍵が無い応答は「来店だけ」で、画面は内訳を出さない。

import { _lbRowsToEntitlements, _lbMonthlyCoverage, _lbResolveCarryCap } from '../allocate.js';

export const VH_COUNT_SAMEDAY = false;   // オーナー未回答の既定（CEO の勧め）：当日取消は回数に入れない
export const VH_MAX_ITEMS = 200;          // 3か月で週3回でも約40件。壊れた写しで応答が膨らまない上限
const JST = 9 * 3600 * 1000;

const p2 = (n) => String(n).padStart(2, '0');

/** 今の時刻から、数える3か月の鍵（新しい順）と一覧の下限（epoch ms）を決める。TZ に依らない */
export function vhBounds(nowMs) {
  const d = new Date(nowMs + JST);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  const months = [];
  for (let k = 0; k < 3; k++) {
    const t = new Date(Date.UTC(y, m - k, 1));
    months.push(t.getUTCFullYear() + '-' + p2(t.getUTCMonth() + 1));
  }
  const last = new Date(Date.UTC(y, m - 2, 0)).getUTCDate();   // 3か月前の月の日数
  const fromMs = Date.UTC(y, m - 3, Math.min(day, last)) - JST;
  return { months, fromMs };
}

/** epoch ms → 日本時間の 'YYYY-MM' */
export function vhMonthKey(ms) {
  const d = new Date(ms + JST);
  return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1);
}

/** D1 の status → 'visit' | 'sameday' | null（出さない） */
export function vhKind(status, startMs, nowMs) {
  if (status === 'booked') return startMs < nowMs ? 'visit' : null;
  if (status === 'consumed') return 'sameday';
  return null;
}

/** 今月のこれからの予約か（設計117 改訂2）：booked で開始が今以後、かつ日本時間で今月（curMonth＝'YYYY-MM'） */
export function vhUpcoming(status, startMs, nowMs, curMonth) {
  return status === 'booked' && startMs >= nowMs && vhMonthKey(startMs) === curMonth;
}

/** 名簿の表示名から姓（最初の空白の前）。空白が無ければ全体 */
export function vhSurname(name) {
  const s = String(name || '').replace(/^[\s　]+|[\s　]+$/g, '');
  return s.split(/[\s　]+/)[0] || '';
}

/**
 * rows: [{ start_at, status, trainer_id }]（その会員の行だけ）
 * nameOf: trainer_id → 表示名
 * label: (ms) => 'M月d日(曜) HH:mm'
 * 返す形：{ counts: [{ month, n, visit, upcoming }（今月・n＝visit＋upcoming）, { month, n }, { month, n }], items: [{ dateLabel, trainerName, kind }]（新しい順）, more }
 *   ★顧客の氏名・予約 ID・会員 ID を返さない
 */
export function buildVisitHistory(rows, nameOf, nowMs, label) {
  const { months, fromMs } = vhBounds(nowMs);
  const n = {};
  months.forEach((k) => { n[k] = 0; });
  const all = [];
  let upcoming = 0;
  for (const r of rows || []) {
    const s = Number(r.start_at);
    if (!Number.isFinite(s) || s < fromMs) continue;
    const st = String(r.status || '');
    if (vhUpcoming(st, s, nowMs, months[0])) { upcoming++; continue; }   // 今月のこれからの予約：回数だけ（一覧には出さない）
    const kind = vhKind(st, s, nowMs);
    if (!kind) continue;
    if (kind === 'visit' || VH_COUNT_SAMEDAY) {
      const k = vhMonthKey(s);
      if (k in n) n[k]++;
    }
    all.push({ s, kind, tid: String(r.trainer_id || '') });
  }
  all.sort((a, b) => b.s - a.s);
  const items = all.slice(0, VH_MAX_ITEMS).map((x) => ({
    dateLabel: label(x.s),
    trainerName: vhSurname(nameOf[x.tid] || ''),
    kind: x.kind,
  }));
  const counts = months.map((k, i) => (i === 0 ? { month: k, n: n[k] + upcoming, visit: n[k], upcoming } : { month: k, n: n[k] }));
  return { counts, items, more: all.length > VH_MAX_ITEMS };
}

// ---------------------------------------------------------------- 分母（2026-12-24 オーナー要望「何回中何回」・設計117 改訂1）
//   ★分母＝その月の月額の契約の回数。残数の画面の「月{q}回」と同じ数（GAS _lbBuildHome の quota＝sp.freq＝_lbMonthlyCoverage）。
//     繰越・回数券は入れない。分子（来店の回数）は今のまま（回数券・振替で来ても1回）。
//   ★選び方は割当器と同じ：その月を覆う月額の行のうち開始の月がいちばん新しい行（初月だけ別の行がある月はその行）。
//     ペアの契約も支払いが月額なら月額の行（割当器と同じ）。
//   ★判定できないときは分母を出さない（その月は「n回」のまま・0 と言わない）：
//     契約の行に計算が要確認を返す理由がある（_lbRowsToEntitlements の issues・割当器が断る月額の行の形）／
//     同じ開始の月で回数か繰越の上限が割れている行が今の月までにある（割当器の REVIEW_REQUIRED＝その会員の残数が全部要確認）／回数が1以上の整数でない（0回の月も出さない）／
//     その月を覆う月額の行が無い（回数券だけ・契約の無い月）
const VH_CARRY_RATE = 1 / 3;   // splitRemaining の既定と同じ（割当器の検査と同じ形で行を確かめるためだけに使う）
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const isNonNegInt = (x) => isNum(x) && x >= 0 && Math.floor(x) === x;
function vhOrd(ms) { const d = new Date(ms + JST); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }
function vhKeyOrd(k) { const [y, m] = String(k).split('-').map(Number); return y * 12 + (m - 1); }

/**
 * rows：assembleCalcInput の rows（その会員の契約の写しの行）。months：['YYYY-MM']
 * 返り値 { 'YYYY-MM': 回数（1以上の整数）| null }
 */
/**
 * 契約の写しの行 → 割当器が受ける月額の行（monthlyRows）。割当器が要確認にする形が1つでもあれば null（設計117 改訂1・設計84 §31 で共通にした）
 *   nowKey＝今の月（同じ開始の月で頻度・繰越の上限が割れている行の組を今の月まで見る）
 */
export function vhMonthlyRows(rows, nowKey) {
  let ent;
  try { ent = _lbRowsToEntitlements(rows || [], VH_CARRY_RATE); } catch (_) { return null; }
  if (!ent || (ent.issues && ent.issues.length)) return null;
  const mrs = (ent.entitlements && ent.entitlements.monthlyRows) || [];
  for (const r of mrs) {   // 割当器（_lbAllocateSessions）が断る行が1つでもあれば残数も要確認＝分母も出さない
    const rate = r.carryRate == null ? VH_CARRY_RATE : r.carryRate;
    if (!isNonNegInt(r.frequency) || !(isNum(rate) && rate >= 0 && rate <= 1)) return null;
    if ((r.serviceFrom != null && !isNum(r.serviceFrom)) || (r.serviceTo != null && !isNum(r.serviceTo))) return null;
    if (isNum(r.serviceFrom) && isNum(r.serviceTo) && r.serviceFrom > r.serviceTo) return null;
    if (r.carryCap != null && !isNonNegInt(r.carryCap)) return null;
  }
  //   同じ開始の月で回数か繰越の上限が割れている行の組が今の月までにあれば、割当器はその会員の計算全体を要確認にする＝全部の月で出さない
  const nowOrd = vhKeyOrd(nowKey);
  const cap = (r) => _lbResolveCarryCap(r.frequency, r.carryCap, r.carryRate == null ? VH_CARRY_RATE : r.carryRate);
  for (const a of mrs) {
    if (vhFromOrd(a) > nowOrd) continue;
    if (mrs.some((b) => vhFromOrd(b) === vhFromOrd(a) && (b.frequency !== a.frequency || cap(b) !== cap(a)))) return null;
  }
  return mrs;
}
function vhFromOrd(r) { return r.serviceFrom != null ? vhOrd(r.serviceFrom) : -1e9; }

/**
 * 設計84 §31（翌月のあるべき）：その会員の契約の写しの、今月と翌月の月額の頻度。
 *   返り値 { state: 'missing' }（写しに行が1行も無い）｜{ state: 'bad' }（割当器が要確認にする形）｜
 *          { state: 'ok', cur: 頻度|null, next: 頻度|null, later: 翌月より後に始まる月額の行があるか }
 *   ★月の境は割当器と同じ（serviceFrom／serviceTo の日本時間の月）。月だけの終了日は GAS の _lbParseResvDate が「その月の1日」の Date にする＝月で見るのでその月の末まで覆う
 */
export function vhNextOf(rows, curKey, nextKey) {
  if (!rows || !rows.length) return { state: 'missing' };
  const mrs = vhMonthlyRows(rows, curKey);
  if (!mrs) return { state: 'bad' };
  const nOrd = vhKeyOrd(nextKey);
  return { state: 'ok', cur: _lbMonthlyCoverage(mrs, curKey), next: _lbMonthlyCoverage(mrs, nextKey), later: mrs.some((r) => vhFromOrd(r) > nOrd) };
}

export function vhMonthlyOf(rows, months) {
  const out = {};
  for (const k of months) out[k] = null;
  const mrs = vhMonthlyRows(rows, months[0]);
  if (!mrs) return out;
  for (const k of months) {
    const f = _lbMonthlyCoverage(mrs, k);
    if (Number.isInteger(f) && f >= 1) out[k] = f;
  }
  return out;
}

/** 回数の各月に分母（of）を足す。分からない月は鍵を作らない */
export function vhWithOf(result, ofMap) {
  if (!result || !Array.isArray(result.counts) || !ofMap) return result;
  result.counts = result.counts.map((c) => (Number.isInteger(ofMap[c.month]) && ofMap[c.month] >= 1 ? Object.assign({}, c, { of: ofMap[c.month] }) : c));   // 内訳（visit・upcoming）は残す
  return result;
}
