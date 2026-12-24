// 設計84 §30：トレーナーごとの契約率・継続率（決定0313）
//   ★純粋関数（D1・時計・環境を読まない）。入力は calc-inputs.js の ratesInputs だけ
//   ★分母の正本＝予約の表（bookings）の体験の行。結果（来店・入会）の正本＝trial_log。鍵＝bookings.b1_event_id ＝ trial_log.trial_id
//   ★判定できないものは推定で埋めない（決定0214）：結べない・未入力は「結果の未入力」、種別の分からない予定は別に数える
//   ★分母が10未満は率を出さない（データ不足）・3未満は件数も出さない（suppressed＝再特定のおそれ）
import { countable, countType } from './countable.js';

export const RATE_RULES = Object.freeze({ windowDays: 90, rateMin: 10, countMin: 3, churnMonths: 3 });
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
 * 契約率の材料。
 *   bookings：期間の中（呼ぶ側が start_at で絞る）の行 { trainer_id, start_at, kind, book_type, status, b1_event_id }
 *   trials：trial_log の行 { trial_id, trainer_id, start_at, attended, outcome, route }
 *   返り値 Map(trainerKey → { came, joined, noshow, unentered, mismatch, typeUnknown, outside })
 */
/**
 *   cal（任意）：カレンダーの体験（billing の締めの明細＝題名の規則で種別と担当を決めた行・設計84 §30-1b）
 *     { rows: [{ key: B1 の予定 ID, trainer_key: trainer_id か '?', start_at, type: '体験'｜'[RESERVED]体験'｜'HPB体験' }], bookingIds: [予約の表の b1_event_id …] }
 *     ★予約の表にもある予定（b1_event_id が同じ）は数えない（二重に数えない・dedup に数える）。残りを分母の母集団に足す（HPB＝hpb・手入力＝manual に内訳）
 *     ★担当が決まらない（'?'）行は '?' に付ける＝トレーナーの率に混ぜない
 */
export function contractCounts(bookings, trials, fromMs, toMs, cal) {
  const by = new Map();
  const get = (k) => { if (!by.has(k)) by.set(k, { came: 0, joined: 0, noshow: 0, unentered: 0, mismatch: 0, typeUnknown: 0, outside: 0, hpb: 0, manual: 0, dedup: 0, unlinkable: 0, dupRows: 0 }); return by.get(k); };
  const tl = new Map((trials || []).map((t) => [String(t.trial_id || ''), t]));
  const linked = new Set();
  //   ★関門② 中3：同じ b1_event_id の行が予約の表に2行以上ある（migration 0041 に一意の制約が無い）とき、1つの予定として1行だけ数える。
  //     採る行＝updated_at が最も新しい行（同じなら reservation_id の大きい方）＝その予定のいまの状態。採らなかった行は dupRows に数える
  const pick = new Map();
  for (const b of bookings || []) {
    const ev = String(b.b1_event_id || '');
    if (!ev) continue;
    const c = pick.get(ev);
    const newer = !c || Number(b.updated_at || 0) > Number(c.updated_at || 0) || (Number(b.updated_at || 0) === Number(c.updated_at || 0) && String(b.reservation_id || '') > String(c.reservation_id || ''));
    if (newer) pick.set(ev, b);
  }
  for (const b of bookings || []) {
    const at = Number(b.start_at);
    if (!(at >= fromMs && at < toMs)) continue;
    const evp = String(b.b1_event_id || '');
    if (evp && pick.get(evp) !== b) { get(tkey(b.trainer_id)).dupRows++; continue; }
    const v = countable(b);
    const ev0 = String(b.b1_event_id || '');
    if (ev0 && tl.has(ev0)) linked.add(ev0);   // 取消の行も鍵としては結ぶ（予約の表に在る体験）
    if (v.verdict === 'skip') {
      //   取消・変更なのに結果は「来た」＝食い違い（分母に入れない・数える）
      const t0 = ev0 ? tl.get(ev0) : null;
      if (t0 && t0.attended === 'yes' && countType(b) === '体験') get(tkey(b.trainer_id)).mismatch++;
      continue;
    }
    const o = get(tkey(b.trainer_id));
    if (v.verdict === 'unknown') { o.typeUnknown++; continue; }
    if (v.type !== '体験') continue;
    const ev = String(b.b1_event_id || '');
    const t = ev ? tl.get(ev) : null;
    if (t) linked.add(ev);
    if (!t || !t.attended) { o.unentered++; continue; }
    if (t.attended === 'cancelled') { o.mismatch++; continue; }   // 予約の表では生きているのに結果は取り消し（食い違い）
    if (t.attended === 'no') { o.noshow++; continue; }
    if (t.attended === 'yes') { o.came++; if (t.outcome === 'joined') o.joined++; continue; }
    o.unentered++;
  }
  //   カレンダーの体験（予約の表に無いもの＝HPB・手入力・LP）を母集団に足す。結果は trial_log（鍵＝B1 の予定 ID）
  const bIds = new Set(((cal && cal.bookingIds) || []).map((x) => String(x || '')).filter(Boolean));
  for (const r of (cal && cal.rows) || []) {
    const at = Number(r.start_at), key = String(r.key || '');
    if (!(at >= fromMs && at < toMs)) continue;
    const typ = String(r.type || '');
    const isHpb = /HPB/.test(typ);
    if (!isHpb && typ.replace(/^\[RESERVED\]\s*/, '') !== '体験') continue;
    const o = get(String(r.trainer_key || '') === '?' ? '?' : tkey(r.trainer_key));
    //   ★関門② 高2：結べない明細（鍵が予定 ID でない＝key_kind が ev でない・空・getId() の形でない）は母集団に足さず、黙って消さずに数える（unlinkable）。
    //     形の根拠：billing の logKeys は ev.getId()、bookings.b1_event_id も getId() のまま（台帳 col12・S3 の ack）。
    //     calendar_events の event_id のような「#開始ms」つき・空白を含む値は getId() ではない＝二重に数えるおそれがあるので足さない
    if (!keyLooksLikeEventId(r.key_kind, key)) { o.unlinkable++; continue; }
    if (bIds.has(key)) { o.dedup++; continue; }   // 予約の表にもある＝二重に数えない
    if (isHpb) o.hpb++; else o.manual++;
    const t = tl.get(key);
    if (t) linked.add(key);
    if (!t || !t.attended) { o.unentered++; continue; }
    if (t.attended === 'cancelled') { o.mismatch++; continue; }
    if (t.attended === 'no') { o.noshow++; continue; }
    if (t.attended === 'yes') { o.came++; if (t.outcome === 'joined') o.joined++; continue; }
    o.unentered++;
  }
  //   予約の表にもカレンダーの明細にも無い体験：期間の中・過去・取り消しでない trial_log の行で、どちらとも結べないもの（締めていない月の手入力など）。HPB は trial_log に入らない
  for (const t of trials || []) {
    const at = Number(t.start_at);
    if (!(at >= fromMs && at < toMs) || t.attended === 'cancelled' || t.route === 'hpb') continue;
    if (!linked.has(String(t.trial_id || ''))) get(tkey(t.trainer_id)).outside++;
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
  const out = { ...r, unentered: c.unentered, mismatch: c.mismatch, typeUnknown: c.typeUnknown, outside: c.outside, hpb: c.hpb || 0, manual: c.manual || 0, unlinkable: c.unlinkable || 0, dupRows: c.dupRows || 0 };
  if (r.state === 'suppressed') return { state: 'suppressed', typeUnknown: c.typeUnknown, outside: c.outside, hpb: c.hpb || 0, manual: c.manual || 0, unlinkable: c.unlinkable || 0, dupRows: c.dupRows || 0, unentered: c.unentered > 0 && c.unentered >= (rules || RATE_RULES).countMin ? c.unentered : null };
  out.noshow = c.noshow;
  return out;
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

/** 期間（直近 windowDays 日・JST の日の境ではなく今からの時間） */
export function rateWindow(nowMs, rules) { const R = rules || RATE_RULES; return { from: nowMs - R.windowDays * DAY, to: nowMs, days: R.windowDays }; }
