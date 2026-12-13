// 設計92 ライトコース（30分）：Worker 側の会員の枠の選び分けと倒れた回数の記録
//
//   ★答えの表は light-len.js（gas/BookingRules.js の区切り「設計92 ライトの長さ」と同じ写し）。ここは「読む」と「数える」だけ。
//   ★判定できない（写しが古い・読めない・コースが割れる・月の途中のライトの行・チケットのつなぎ）ときは答えない
//     （呼び手 compat が _fallback ＝ GAS がその場で作る）。0件・60分の組で代わりに答えない（I-LIGHT1・I-LIGHT2）
//   ★記録は数と固定の鍵だけ（氏名・顧客ID を入れない）

import { _lbLightLenDecide, _lbLightDayYmd, _lbLightSwitchFor, _lbLightSwitchAny } from '../light-len.js';
import { readCalcInputStatus } from './remain-read-on.js';

export const LIGHT_LIMITS = { STAT_CAP: 2000, KEEP_DAYS: 30 };
const STAT_KEY_RE = /^w:[a-z0-9_]{1,40}$/;

/** スイッチ（wrangler.toml の [vars] LIGHT_COURSE）がその会員に効くか。未設定＝off */
export function lightOnFor(env, customerId) {
  return _lbLightSwitchFor(env && env.LIGHT_COURSE, customerId);
}

/** 写しの契約行（calc_contract_rows）＋見出し（calc_meta.contract_cols）→ 答えの表の入力 */
export function lightRowsFromCalc(cols, contractRows) {
  const out = [];
  for (const r of contractRows || []) {
    let v;
    try { v = JSON.parse(r.row_json); } catch (_) { return null; }
    if (!Array.isArray(v)) return null;
    const cell = (i) => (i != null && i >= 0 && v[i] != null ? String(v[i]) : '');
    const rawStart = cols.start != null && cols.start >= 0 ? v[cols.start] : '';
    const hasStart = !(rawStart === '' || rawStart == null);
    out.push({
      type: cell(cols.type), method: cell(cols.method), course: cell(cols.course),
      start: r.start_ms == null ? '' : _lbLightDayYmd(Number(r.start_ms)),
      end: r.end_ms == null ? '' : _lbLightDayYmd(Number(r.end_ms)),
      startBad: hasStart && r.start_ms == null,
    });
  }
  return out;
}

/**
 * 会員の日ごとの長さ（§5 の Worker 版）。
 *   返り値 { ok: true, lenByDay: { 'YYYY-MM-DD': 30|60 }, any30 } ／ { ok: false, why }
 *   why：contract_stale（写しが古い・読めない・見出しが決められない）／light_mid_month／light_ticket_bridge／course_split／course_mixed
 */
export async function lightLenByDay(env, customerId, days, nowMs) {
  const st = await readCalcInputStatus(env, nowMs);
  if (st !== 'ok') return { ok: false, why: 'contract_stale' };
  let meta, rows;
  try {
    [meta, rows] = await Promise.all([
      env.DB.prepare("SELECT payload FROM calc_meta WHERE key = 'contract_cols'").first(),
      env.DB.prepare('SELECT idx, row_json, start_ms, end_ms FROM calc_contract_rows WHERE customer_id = ? ORDER BY idx').bind(String(customerId)).all(),
    ]);
  } catch (_) { return { ok: false, why: 'contract_stale' }; }
  if (!meta) return { ok: false, why: 'contract_stale' };
  let cols;
  try { cols = JSON.parse(meta.payload).cols; } catch (_) { return { ok: false, why: 'contract_stale' }; }
  if (!cols || !(typeof cols.course === 'number' && cols.course >= 0)) return { ok: false, why: 'contract_stale' };
  const lr = lightRowsFromCalc(cols, (rows && rows.results) || []);
  if (!lr) return { ok: false, why: 'contract_stale' };
  const lenByDay = {};
  let any30 = false, noRow = false;
  for (const d of days) {
    const dec = _lbLightLenDecide(lr, d);
    if (dec.min === null) return { ok: false, why: dec.why };
    if (dec.why === 'no_row') noRow = true;
    lenByDay[d] = dec.min === 30 ? 30 : 60;   // 体験（90）は枠の上では60の組（体験は trialOk で見る＝今と同じ）
    if (dec.min === 30) any30 = true;
  }
  return { ok: true, lenByDay, any30, noRow };
}

/** 日ごとに slots／slots30 から採って1本にする（純粋）。返り値 { slots } ／ { missing: true } */
export function pickByDay(slots60, slots30, lenByDay) {
  const dayOf = (s) => _lbLightDayYmd(Number(s && s.startMs));
  let need30 = false;
  for (const d of Object.keys(lenByDay || {})) if (lenByDay[d] === 30) need30 = true;
  if (need30 && !Array.isArray(slots30)) return { missing: true };
  const out = [];
  for (const s of slots60 || []) if (lenByDay[dayOf(s)] !== 30) out.push(s);
  for (const s of slots30 || []) if (lenByDay[dayOf(s)] === 30) out.push(s);
  out.sort((a, b) => Number(a.startMs) - Number(b.startMs));
  return { slots: out };
}

/** スイッチが誰かに効くか（'on' か名簿が空でない 'list:'）。未設定・'off'・知らない値は偽＝何も読まない（GAS の _lbLightAny と同じ） */
export function lightAny(env) {
  return _lbLightSwitchAny(env && env.LIGHT_COURSE);
}

/** 問い合わせの期間（fromMs〜toMs）の日の一覧（JST）。★枠の有無に依らない＝60分の枠が0件の日・slots30 が無い日も長さを判定する */
export function rangeDays(fromMs, toMs) {
  const out = [];
  if (!(isFinite(fromMs) && isFinite(toMs)) || toMs < fromMs) return out;
  for (let t = fromMs, n = 0; t <= toMs && n < 100; t += 86400000, n++) out.push(_lbLightDayYmd(t));
  const last = _lbLightDayYmd(toMs);
  if (out[out.length - 1] !== last) out.push(last);
  return [...new Set(out)];
}

/** 枠の日の一覧（JST） */
export function slotDays(...lists) {
  const set = new Set();
  for (const l of lists) for (const s of l || []) { const ms = Number(s && s.startMs); if (isFinite(ms)) set.add(_lbLightDayYmd(ms)); }
  return [...set].sort();
}

/** 倒れた回数・母数を1つ足す（UPSERT 1文・1日1鍵 2,000 で止まる・応答を待たせない） */
export function lightStat(env, ctx, key, nowMs) {
  if (!STAT_KEY_RE.test(String(key))) return;
  const day = _lbLightDayYmd(typeof nowMs === 'number' ? nowMs : Date.now());
  const p = (async () => {
    try {
      await env.DB.prepare(`INSERT INTO light_stat (day, key, n) VALUES (?, ?, 1)
        ON CONFLICT(day, key) DO UPDATE SET n = n + 1 WHERE light_stat.n < ?`).bind(day, key, LIGHT_LIMITS.STAT_CAP).run();
    } catch (_) { /* 記録の失敗で答えを変えない */ }
  })();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
  return p;
}

/** 日次点検が読む（/quota/status?light=1）。直近の日ごとの鍵と数。30日より古い行はここで消す */
export async function readLightStat(env, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const cut = _lbLightDayYmd(now - LIGHT_LIMITS.KEEP_DAYS * 86400000);
  try { await env.DB.prepare('DELETE FROM light_stat WHERE day < ?').bind(cut).run(); } catch (_) {}
  const from = _lbLightDayYmd(now - 2 * 86400000);
  const r = await env.DB.prepare('SELECT day, key, n FROM light_stat WHERE day >= ? ORDER BY day, key').bind(from).all();
  const out = {};
  for (const x of (r && r.results) || []) { (out[x.day] = out[x.day] || {})[x.key] = Number(x.n); }
  return out;
}
