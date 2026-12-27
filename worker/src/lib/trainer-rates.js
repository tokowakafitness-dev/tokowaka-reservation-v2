// 設計84 §30：トレーナーごとの契約率・継続率（決定0313）
//   ★純粋関数（D1・時計・環境を読まない）。入力は calc-inputs.js の ratesInputs だけ
//   ★母集団の正本＝体験の記録（trial_log・2026-12-25 設計84 §30-1c）。担当＝trial_log.trainer_id（紹介者では数えない）。鍵＝trial_log.trial_id ＝ bookings.b1_event_id ＝ 締めの明細の key
//   ★予約の表・締めの明細は「記録に無い体験」（notInLog）を見つけるためだけに使う（件数だけ・分母に入れない）
//   ★判定できないものは推定で埋めない（決定0214）：結果が空は「結果の未入力」、種別の分からない予定は別に数える
//   ★分母が10未満は率を出さない（データ不足）・3未満は件数も出さない（suppressed＝再特定のおそれ）
import { countable, countType } from './countable.js';

//   ★契約率の期間は全期間（2026-12-27 オーナー「直近ではなく、全体で契約率を計算してよい」・設計84 §30-1d）＝体験の記録の最初の行の開始から今まで。継続率は月ごとのまま
export const RATE_RULES = Object.freeze({ window: 'all', rateMin: 10, countMin: 3, churnMonths: 3 });
const DAY = 86400000;
const KEEP_STATUSES_OUT = ['退会', '休会', '統合済み'];
const tkey = (t) => String(t || '') || '?';

/** 率の出し方（分母・分子 → { state, rate?, num?, den? }）。state：ok｜thin（データ不足・件数は出す）｜suppressed（件数も出さない） */
export function rateOf(num, den, rules) {
  const R = rules || RATE_RULES;
  if (!(den >= R.countMin)) return { state: 'suppressed' };
  if (den < R.rateMin) return { state: 'thin', num, den };
  return { state: 'ok', num, den, rate: num / den };
}

/**
 * 契約率の材料（設計84 §30-1c）。
 *   trials：trial_log の行 { trial_id, trainer_id, start_at, attended, outcome, route, kind, repair, scope }（scope='excluded'＝体験報酬なしの対象外・設計120）
 *     ★期間の中の行に加えて、予約の表・明細の鍵に当たる行（期間の外・取り消し・rekeyed も）が入ってよい＝鍵が「在る」かの判定に使う
 *   bookings：予約の表の行 { reservation_id, trainer_id, start_at, kind, book_type, status, b1_event_id, updated_at }（同じ b1_event_id の行は期間の外も）
 *   cal（任意）：締めの明細 { rows: [{ key_kind, key, trainer_key, start_at, type }], bookingIds: [予約の表の b1_event_id …] }
 *   返り値 Map(trainerKey → { came, joined, noshow, unentered, mismatch, typeUnknown, notInLog, unlinkable, dupRows })
 */
export function contractCounts(bookings, trials, fromMs, toMs, cal) {
  const by = new Map();
  const get = (k) => { if (!by.has(k)) by.set(k, { came: 0, joined: 0, noshow: 0, unentered: 0, mismatch: 0, typeUnknown: 0, notInLog: 0, unlinkable: 0, dupRows: 0, excluded: 0 }); return by.get(k); };
  const isEx = (t) => !!t && String(t.scope || '') === 'excluded';   // 設計120：体験報酬なし＝母集団・未入力・記録に無い体験・食い違いのどれにも入れない
  const inWin = (x) => { const at = Number(x); return at >= fromMs && at < toMs; };
  const tl = new Map();
  for (const t of trials || []) { const id = String(t.trial_id || ''); if (id) tl.set(id, t); }
  //   1. 母集団＝trial_log：期間の中・取り消しでない・rekeyed でない・種別が体験（カウンセリングは入れない・読めない種別は判定できない予定）
  for (const t of tl.values()) {
    if (!inWin(t.start_at) || String(t.repair || '') === 'rekeyed' || t.attended === 'cancelled') continue;
    const kind = String(t.kind == null ? '' : t.kind);
    if (kind === 'カウンセリング') continue;
    const o = get(tkey(t.trainer_id));
    if (isEx(t)) { o.excluded++; continue; }
    if (kind !== '体験') { o.typeUnknown++; continue; }
    if (t.attended === 'yes') { o.came++; if (t.outcome === 'joined') o.joined++; continue; }
    if (t.attended === 'no') { o.noshow++; continue; }
    o.unentered++;   // 結果が空（遡った行も同じ）
  }
  //   2. 予約の表：同じ b1_event_id の行は updated_at の新しい1行（同じなら reservation_id の大きい方）だけ（関門② 中3）。採らなかった行は dupRows
  const pick = new Map();
  for (const b of bookings || []) {
    const ev = String(b.b1_event_id || '');
    if (!ev) continue;
    const c = pick.get(ev);
    const newer = !c || Number(b.updated_at || 0) > Number(c.updated_at || 0) || (Number(b.updated_at || 0) === Number(c.updated_at || 0) && String(b.reservation_id || '') > String(c.reservation_id || ''));
    if (newer) pick.set(ev, b);
  }
  const missing = new Set();   // 記録に無い体験の鍵（予約の表と明細の両方にあっても1件）
  for (const b of bookings || []) {
    if (!inWin(b.start_at)) continue;
    const ev = String(b.b1_event_id || '');
    if (ev && pick.get(ev) !== b) { get(tkey(b.trainer_id)).dupRows++; continue; }
    const t = ev ? tl.get(ev) : null;
    if (t && (String(t.repair || '') === 'rekeyed' || isEx(t))) continue;   // 対象外の記録も同じ（設計120）   // 設計121：鍵をそろえた古い行＝予約の表の鍵が古いまま残ることがある（新しい鍵の行が母集団で数わる）。食い違いにも記録に無いにも数えない
    const v = countable(b);
    if (v.verdict === 'skip') {
      //   予約は取消・変更なのに記録は来店＝食い違い（記録を正として母集団に入れたまま・件数を並べる・2026-12-25 CEO 裁定）
      if (t && t.attended === 'yes' && countType(b) === '体験') get(tkey(t.trainer_id)).mismatch++;
      continue;
    }
    if (v.verdict === 'unknown') { if (!t) get(tkey(b.trainer_id)).typeUnknown++; continue; }   // 記録に在れば記録が決める
    if (v.type !== '体験') continue;
    if (!t) { if (ev) { if (!missing.has(ev)) { missing.add(ev); get(tkey(b.trainer_id)).notInLog++; } } else get(tkey(b.trainer_id)).notInLog++; continue; }
    if (t.attended === 'cancelled') get(tkey(t.trainer_id)).mismatch++;   // 予約の表では生きているのに記録は取り消し（分母に入らない）
  }
  //   3. 締めの明細（締めた月だけ）：記録にも予約の表にも無い体験の予定を「記録に無い体験」に。担当は明細の trainer_key（'?' は '?'）
  const bIds = new Set(((cal && cal.bookingIds) || []).map((x) => String(x || '')).filter(Boolean));
  for (const r of (cal && cal.rows) || []) {
    if (!inWin(r.start_at)) continue;
    const typ = String(r.type || ''), key = String(r.key || '');
    if (!/HPB/.test(typ) && typ.replace(/^\[RESERVED\]\s*/, '') !== '体験') continue;
    const o = get(String(r.trainer_key || '') === '?' ? '?' : tkey(r.trainer_key));
    //   ★関門② 高2：鍵が予定 ID の形でない明細は結べない＝黙って消さずに数える（unlinkable）
    if (!keyLooksLikeEventId(r.key_kind, key)) { o.unlinkable++; continue; }
    if (tl.has(key) || bIds.has(key) || missing.has(key)) continue;   // 記録に在る／予約の表の側で決めた／もう数えた
    missing.add(key); o.notInLog++;
  }
  return by;
}

/** 締めの明細の鍵が予定 ID（ev.getId()）の形か：key_kind が 'ev'・空でない・'#' と空白を含まない・1024字まで */
export function keyLooksLikeEventId(kind, key) {
  const k = String(key == null ? '' : key);
  return (kind == null || kind === 'ev') && k.length > 0 && k.length <= 1024 && !/[#\s]/.test(k);
}

/** 契約率を出せる形に（分母＝来店）。分母が3未満なら件数を全部落とす */
export function contractView(c, rules) {
  const r = rateOf(c.joined, c.came, rules);
  const side = { typeUnknown: c.typeUnknown || 0, notInLog: c.notInLog || 0, unlinkable: c.unlinkable || 0, dupRows: c.dupRows || 0, excluded: c.excluded || 0 };
  if (r.state === 'suppressed') return { state: 'suppressed', ...side, unentered: c.unentered > 0 && c.unentered >= (rules || RATE_RULES).countMin ? c.unentered : null };
  return { ...r, unentered: c.unentered, mismatch: c.mismatch, noshow: c.noshow, ...side };
}

/**
 * 月ごとの退会率。
 *   firsts：各月の最初の写し { month: 'YYYY-MM', day: 'YYYY-MM-DD', rows: [{ customer_id, trainer_id, status }] }（古い順）
 *   current：今の名簿 [{ customer_id, trainer_id, status }]・curMonth：今月
 *   返り値 Map(trainerKey → [{ month, baseDay, partial, base, left, gone }])
 */
export function nextMonthKey(mk) {
  const [y, m] = String(mk).split('-').map(Number);
  return m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0');
}
export function churnCounts(firsts, current, curMonth) {
  const by = new Map();
  const list = (firsts || []).slice().sort((a, b) => a.month.localeCompare(b.month));
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    if (f.month > curMonth) continue;
    //   ★関門② 高1：次の写しはちょうど次の月のときだけ使う（12月の次が2月だけなら12月は「—」。2月の名簿で12月の退会を数えない）
    const next = list[i + 1] && list[i + 1].month === nextMonthKey(f.month) ? list[i + 1] : null;
    const endRows = f.month === curMonth ? current : (next ? next.rows : null);
    if (!endRows) continue;   // 次の月の写しが無い（取りこぼし）＝その月は「—」
    const end = new Map(endRows.map((r) => [r.customer_id, String(r.status || '')]));
    for (const r of f.rows || []) {
      if (KEEP_STATUSES_OUT.includes(String(r.status || ''))) continue;
      const k = tkey(r.trainer_id);
      if (!by.has(k)) by.set(k, new Map());
      const m = by.get(k);
      if (!m.has(f.month)) m.set(f.month, { month: f.month, baseDay: f.day, partial: f.month === curMonth || Number(String(f.day).slice(8, 10)) > 1, base: 0, left: 0, gone: 0 });
      const o = m.get(f.month);
      o.base++;
      if (!end.has(r.customer_id)) o.gone++;
      else if (end.get(r.customer_id) === '退会') o.left++;
    }
  }
  const out = new Map();
  for (const [k, m] of by) out.set(k, [...m.values()].sort((a, b) => a.month.localeCompare(b.month)));
  return out;
}

/** 退会率を出せる形に：月ごと（新しい順）と3か月の平均（今月を除き、分母が10以上の月だけ） */
export function churnView(months, curMonth, rules) {
  const R = rules || RATE_RULES;
  const ms = (months || []).slice().sort((a, b) => b.month.localeCompare(a.month)).slice(0, R.churnMonths + 1);
  const view = ms.map((m) => ({ month: m.month, baseDay: m.baseDay, partial: !!m.partial, ...rateOf(m.left, m.base, R), ...(m.base >= R.countMin ? { gone: m.gone } : {}) }));
  const done = view.filter((v) => v.month < curMonth && v.state === 'ok').slice(0, R.churnMonths);
  const avg = done.length ? { state: 'ok', rate: done.reduce((a, v) => a + v.rate, 0) / done.length, months: done.length } : { state: 'none' };
  return { months: view, avg };
}

/** 期間（全期間）：from＝体験の記録（trial_log）の最初の行の開始（取り消し・rekeyed の行も含めた MIN(start_at)）・to＝今（今より先は入れない）。
 *   記録が無い・読めない（firstMs が数でない）・最初の行が今より先 → from＝to（何も数えない＝答えない側） */
export function rateWindow(nowMs, firstMs) {
  const f = Number(firstMs);
  const from = firstMs != null && Number.isFinite(f) && f < nowMs ? f : nowMs;
  //   ★移り変わり（2026-12-27 司令塔）：古い画面（端末に残る・window.days で「直近N日」と出す）が undefined を出さないよう、全期間の日数（切り上げ）も返す。消すかは設計84 §30-1d の未決
  return { from, to: nowMs, all: true, days: Math.ceil((nowMs - from) / DAY) };
}
