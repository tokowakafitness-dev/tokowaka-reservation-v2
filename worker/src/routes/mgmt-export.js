// 経営ダッシュボードの集計の口（会社の設計 mgmt-dashboard/DESIGN.md §3-2・決定0291・2026-12-11）
//
//   返すのは件数だけ。氏名・customer_id・体験の campaign・tr_ の slug は返さない（I-MX5・I-MX6）。
//   道は2つ・中身は同じこの関数：
//     RPC  … src/main.js の MgmtExport.exportCounts（同じアカウントの Service Binding）
//     HTTP … GET /mgmt/export?from=YYYY-MM&to=YYYY-MM・鍵はヘッダ X-Mgmt-Key（index.js の POST 判定より前・完全一致）
//   判定の順：スイッチ（MGMT_EXPORT が厳密に "on"）→ 鍵（MGMT_EXPORT_KEY・safeEqual）→ 範囲 → D1
//     ★鍵が通る前は D1 に触らない（記録も書かない＝外から D1 の書き込みを増やさせない）。理由は console にだけ出す
//   失敗の形は {ok:false, reason}。reason は off／unavailable／denied／bad_range／not_ready／too_large／internal の7語だけ
//   集計を返す条件：契約の同期（sync_state contracts）が行あり・ok=1・26時間以内 かつ 体験の心拍（KV trial:hb）が45分以内・表の形が合う
//   D1 の文：W（1本）＋ S1〜S6（1回の batch）＝集計7本。ほかに表の形の確かめ2本（trialSchemaOk）・記録2本（書く・180日より古い行を消す＝1回の batch）
//   ★SQL は設計書 §3-2-5 の完成文と一字一句同じ（worker/test/fixtures/mgmt-export-sql・X25）。媒体の規則は下の表2つだけに書く
//   ★規則・語を変えたら MX_VERSIONS.spec を上げる（mgmt 側が全月を取り直す）。コードだけの変更は code を上げる
import { safeEqual } from '../lib/safe-equal.js';
import { trialSchemaOk } from '../lib/trial-schema.js';
import { TRIAL_LIMITS } from './trial.js';
import { CAMPAIGN_RE } from './pagehits.js';

export const MX_VERSIONS = { code: 'mx-code-1', spec: 'mx1' };
export const MX_LIMITS = { MAX_ROWS: 2000, MAX_BYTES: 256 * 1024, LOG_KEEP_MS: 180 * 86400000, MAX_MONTHS: 3, CONTRACTS_STALE_MS: 26 * 3600000, HB_STALE_MS: TRIAL_LIMITS.STALE_MS };
export const MX_REASONS = ['off', 'unavailable', 'denied', 'bad_range', 'not_ready', 'too_large', 'internal'];

/** 返す媒体の14語 */
export const CHANNELS = ['meta_ads', 'instagram_organic', 'instagram_unknown', 'facebook', 'google_ads', 'google_organic', 'google_unknown',
  'line_ads', 'line_official', 'referral', 'mail', 'hpb', 'direct', 'unknown'];
const JOIN_UNK = ['unk:no_link', 'unk:multi', 'unk:bad_value'];

/** 表A：trial_log → 媒体（上から順に当てる。条件の各行は SQL の断片・2行目以降は AND で続く） */
export const CHANNEL_RULES_TRIAL = [
  [["route = 'hpb'"], 'hpb'],
  [["lower(trim(source)) GLOB 'tr_[a-z][a-z]*'", "AND NOT lower(trim(source)) GLOB 'tr_*[^a-z]*'", 'AND length(trim(source)) BETWEEN 5 AND 15'], 'referral'],
  [["lower(trim(source)) = 'instagram'", "AND (lower(trim(medium)) = 'paid_social' OR lower(trim(campaign)) GLOB 'meta*')"], 'meta_ads'],
  [["lower(trim(source)) = 'instagram'", "AND lower(trim(medium)) IN ('organic_social','organic')"], 'instagram_organic'],
  [["lower(trim(source)) = 'instagram'"], 'instagram_unknown'],
  [["lower(trim(source)) = 'facebook'"], 'facebook'],
  [["lower(trim(source)) = 'google'", "AND (lower(trim(medium)) IN ('paid_search','cpc') OR lower(trim(campaign)) GLOB 'google*')"], 'google_ads'],
  [["lower(trim(source)) = 'google' AND lower(trim(medium)) = 'organic'"], 'google_organic'],
  [["lower(trim(source)) = 'google'"], 'google_unknown'],
  [["lower(trim(source)) = 'line_ads'"], 'line_ads'],
  [["lower(trim(source)) = 'line' AND lower(trim(medium)) = 'paid_social'"], 'line_ads'],
  [["lower(trim(source)) = 'line'"], 'line_official'],
  [["lower(trim(source)) = 'mail'"], 'mail'],
  [["lower(trim(source)) IN ('direct','none','')"], 'direct'],
];
/** 表B：page_hits → 媒体（source は書く時点で SOURCE_RE に直してある・medium の列は無い） */
export const CHANNEL_RULES_PAGE = [
  [["source GLOB 'tr_*'"], 'referral'],
  [["source = 'instagram' AND campaign GLOB 'meta*'"], 'meta_ads'],
  [["source = 'instagram'", "AND content IN ('profile','bio','ig_bio','ig_story','ig_post','story','post','highlight')"], 'instagram_organic'],
  [["source = 'instagram'"], 'instagram_unknown'],
  [["source = 'facebook'"], 'facebook'],
  [["source = 'google' AND campaign GLOB 'google*'"], 'google_ads'],
  [["source = 'google'"], 'google_unknown'],
  [["source = 'line_ads'"], 'line_ads'],
  [["source = 'line'"], 'line_official'],
  [["source = 'mail'"], 'mail'],
  [["source IN ('direct','none')"], 'direct'],
];
/** 規則の表から CASE 式を組み立てる（当たらなければ unknown） */
export function buildChannelCase(rules) {
  for (const [, ch] of rules) if (!CHANNELS.includes(ch)) throw new Error('BAD_RULE');
  return '  CASE\n' + rules.map(([w, ch]) => `    WHEN ${w.join('\n     ')} THEN '${ch}'`).join('\n') + "\n    ELSE 'unknown' END";
}
const CH_TRIAL = buildChannelCase(CHANNEL_RULES_TRIAL);
const CH_PAGE = buildChannelCase(CHANNEL_RULES_PAGE);

// ---- 完成文（値の番号：?1 as_of／?2 最初の月の1日／?3 最後の月の末日／?4 as_of の日の終わり JST の ms／?5 最初の月の1日 00:00 JST の ms）----
const SQL_W = `SELECT (SELECT synced_at FROM sync_state WHERE key = 'contracts') AS contracts_synced_at,
       (SELECT ok        FROM sync_state WHERE key = 'contracts') AS contracts_ok,
       (SELECT MAX(received_at) FROM trial_log)                   AS trial_max_received_at,
       (SELECT MAX(hour_key) FROM page_hits)                      AS page_hits_max_hour_key`;

const P = `WITH RECURSIVE
months(m_start) AS (
  SELECT ?2
  UNION ALL
  SELECT date(m_start, '+1 month') FROM months WHERE date(m_start, '+1 month') <= ?3),
mm AS (
  SELECT m_start, date(m_start, '+1 month', '-1 day') AS m_end FROM months),
v AS (
  SELECT customer_id, contract_id, start_date, end_date, course, rental,
         CASE WHEN mode IN ('monthly','ticket') THEN mode ELSE 'unknown' END AS mode
  FROM contracts
  WHERE status IN ('active','ended') AND customer_id <> '' AND start_date <= ?1),
fut AS (
  SELECT customer_id, contract_id, start_date
  FROM contracts
  WHERE status IN ('active','ended') AND customer_id <> '' AND start_date > ?1),
o AS (
  SELECT v.*,
         MAX(end_date) OVER (PARTITION BY customer_id ORDER BY start_date, end_date, contract_id
                             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_end
  FROM v),
h AS (
  SELECT o.*,
         CASE WHEN prev_end IS NULL OR start_date > date(prev_end, '+60 day') THEN 1 ELSE 0 END AS head
  FROM o),
g AS (
  SELECT h.*,
         SUM(head) OVER (PARTITION BY customer_id ORDER BY start_date, end_date, contract_id
                         ROWS UNBOUNDED PRECEDING) AS run_no
  FROM h),
runs AS (
  SELECT customer_id, run_no, MIN(start_date) AS run_start, MAX(end_date) AS run_end
  FROM g GROUP BY customer_id, run_no),
heads AS (
  SELECT customer_id, run_no,
         CASE WHEN rental = 1 OR course = 'レンタル' THEN 'rental'
              WHEN course = 'モニター' THEN 'monitor'
              WHEN course IN ('通常','フルサポート') THEN 'normal'
              ELSE 'unknown_class' END AS cls
  FROM g WHERE head = 1),
lastrun AS (
  SELECT customer_id, MAX(run_no) AS last_run_no FROM runs GROUP BY customer_id),
r AS (
  SELECT runs.customer_id, runs.run_no, runs.run_start, runs.run_end, heads.cls,
         lastrun.last_run_no,
         (SELECT MIN(f.start_date) FROM fut f
           WHERE f.customer_id = runs.customer_id
             AND f.start_date <= date(runs.run_end, '+60 day')) AS fut_next
  FROM runs
  JOIN heads   ON heads.customer_id = runs.customer_id AND heads.run_no = runs.run_no
  JOIN lastrun ON lastrun.customer_id = runs.customer_id),
re AS (
  SELECT r.*,
         CASE WHEN r.run_end <= ?1
               AND NOT (r.run_no = r.last_run_no AND r.fut_next IS NOT NULL) THEN 1 ELSE 0 END AS ended,
         CASE WHEN r.run_no < r.last_run_no OR date(r.run_end, '+60 day') <= ?1 THEN 1 ELSE 0 END AS decided
  FROM r)`;

const SQL_S1 = `${P}
SELECT mm.m_start AS month,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'normal'        AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_normal,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'rental'        AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_rental,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'monitor'       AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_monitor,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'unknown_class' AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_unknown_class,
  SUM(CASE WHEN re.run_no > 1                              AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS rejoin,
  SUM(CASE WHEN re.ended = 1 AND re.decided = 1 AND re.run_end BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS ended_final,
  SUM(CASE WHEN re.ended = 1 AND re.decided = 0 AND re.run_end BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS ended_provisional,
  COUNT(DISTINCT CASE WHEN re.run_start <= date(mm.m_start, '-1 day') AND re.run_end >= date(mm.m_start, '-1 day')
                      THEN re.customer_id END) AS roster_prev_end,
  COUNT(DISTINCT CASE WHEN mm.m_end <= ?1 AND re.run_start <= mm.m_end AND re.run_end >= mm.m_end
                      THEN re.customer_id END) AS roster_end,
  COUNT(DISTINCT CASE WHEN re.run_start <= ?1 AND re.run_end >= ?1 THEN re.customer_id END) AS roster_as_of
FROM mm CROSS JOIN re
GROUP BY mm.m_start
ORDER BY mm.m_start
LIMIT 2001`;

const SQL_S2 = `${P},
tn AS (
  SELECT customer_id, start_at,
${CH_TRIAL} AS ch
  FROM trial_log
  WHERE link_state = 'linked' AND customer_id <> '' AND start_at <= ?4),
j AS (
  SELECT customer_id, run_start
  FROM re
  WHERE run_no = 1 AND cls = 'normal' AND run_start BETWEEN ?2 AND ?3),
jc AS (
  SELECT j.customer_id, j.run_start,
         COUNT(tn.ch) AS n_rows,
         COUNT(DISTINCT tn.ch) AS n_ch,
         SUM(CASE WHEN tn.ch = 'unknown' THEN 1 ELSE 0 END) AS n_bad,
         MIN(tn.ch) AS ch1
  FROM j
  LEFT JOIN tn
    ON tn.customer_id = j.customer_id
   AND tn.start_at < (CAST(strftime('%s', j.run_start, '+1 day') AS INTEGER) - 32400) * 1000
  GROUP BY j.customer_id, j.run_start)
SELECT substr(run_start, 1, 7) AS month,
       CASE WHEN n_rows = 0 THEN 'unk:no_link'
            WHEN n_bad > 0  THEN 'unk:bad_value'
            WHEN n_ch > 1   THEN 'unk:multi'
            ELSE ch1 END AS channel,
       COUNT(*) AS n
FROM jc
GROUP BY month, channel
ORDER BY month, channel
LIMIT 2001`;

const SQL_S3 = `${P},
c AS (
  SELECT g.customer_id, g.contract_id, g.end_date, g.mode
  FROM g
  JOIN runs ON runs.customer_id = g.customer_id AND runs.run_no = g.run_no
  WHERE g.end_date BETWEEN ?2 AND ?3
    AND g.end_date <= ?1
    AND NOT (g.mode = 'ticket' AND substr(g.start_date, 1, 7) = substr(runs.run_start, 1, 7))),
cl AS (
  SELECT customer_id, contract_id, end_date, mode
  FROM (SELECT c.*, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY end_date DESC, contract_id DESC) AS rn FROM c)
  WHERE rn = 1),
allc AS (
  SELECT customer_id, contract_id, start_date
  FROM contracts
  WHERE status IN ('active','ended') AND customer_id <> ''),
nx AS (
  SELECT cl.customer_id, cl.mode, cl.end_date,
         (SELECT a.contract_id FROM allc a
           WHERE a.customer_id = cl.customer_id
             AND a.start_date > cl.end_date
             AND a.start_date <= date(cl.end_date, '+60 day')
           ORDER BY a.start_date, a.contract_id
           LIMIT 1) AS next_id
  FROM cl)
SELECT mode,
       COUNT(*) AS due,
       SUM(CASE WHEN next_id IS NOT NULL THEN 1 ELSE 0 END) AS renewed,
       SUM(CASE WHEN next_id IS NULL AND date(end_date, '+60 day') > ?1 THEN 1 ELSE 0 END) AS undecided
FROM nx
GROUP BY mode
ORDER BY mode
LIMIT 2001`;

const SQL_S4 = `SELECT strftime('%Y-%m', start_at / 1000 + 32400, 'unixepoch') AS month,
${CH_TRIAL} AS channel,
       COUNT(*) AS booked,
       SUM(CASE WHEN attended = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN attended = 'yes' THEN 1 ELSE 0 END) AS visited,
       SUM(CASE WHEN attended = 'no' THEN 1 ELSE 0 END) AS no_show,
       SUM(CASE WHEN attended = '' THEN 1 ELSE 0 END) AS att_undecided,
       SUM(CASE WHEN attended = 'yes' AND outcome IN ('','considering') THEN 1 ELSE 0 END) AS outcome_undecided
FROM trial_log
WHERE start_at >= ?5 AND start_at <= ?4
GROUP BY month, channel
ORDER BY month, channel
LIMIT 2001`;

const SQL_S5 = `SELECT substr(hour_key, 1, 10) AS day,
${CH_PAGE} AS channel,
       SUM(hits) AS hits
FROM page_hits
WHERE page = 'lp' AND substr(hour_key, 1, 10) BETWEEN ?2 AND min(?1, ?3)
GROUP BY day, channel
ORDER BY day, channel
LIMIT 2001`;

const SQL_S6 = `SELECT substr(hour_key, 1, 7) AS month,
${CH_PAGE} AS channel,
       campaign,
       SUM(hits) AS hits
FROM page_hits
WHERE page = 'lp' AND substr(hour_key, 1, 10) BETWEEN ?2 AND min(?1, ?3)
GROUP BY month, channel, campaign
ORDER BY month, channel, campaign
LIMIT 2001`;


/** 文と、その文に渡す値の数（SQLite は最大の番号の数だけ値を求める） */
export const MX_STMTS = [
  { name: 'W', sql: SQL_W, n: 0 }, { name: 'S1', sql: SQL_S1, n: 3 }, { name: 'S2', sql: SQL_S2, n: 4 }, { name: 'S3', sql: SQL_S3, n: 3 },
  { name: 'S4', sql: SQL_S4, n: 5 }, { name: 'S5', sql: SQL_S5, n: 3 }, { name: 'S6', sql: SQL_S6, n: 3 },
];

// ---- 日付（JST）----
const DAY = 86400000, JST = 9 * 3600000;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const jstDay = (ms) => isoDay(ms + JST);
const dayBefore = (d) => isoDay(Date.parse(d + 'T00:00:00Z') - DAY);
const lastDayOf = (y, m) => isoDay(Date.UTC(y, m, 0));
const endOfDayJstMs = (d) => Date.parse(d + 'T00:00:00Z') + DAY - 1 - JST;
const firstDayJstMs = (y, m) => Date.UTC(y, m - 1, 1) - JST;

/** 範囲は暦の月だけ：YYYY-MM・from<=to・最大3か月・to は JST の今月まで。外れたら null */
export function parseRange(from, to, nowMs) {
  if (typeof from !== 'string' || typeof to !== 'string') return null;
  const a = MONTH_RE.exec(from), b = MONTH_RE.exec(to);
  if (!a || !b) return null;
  const fy = +a[1], fm = +a[2], ty = +b[1], tm = +b[2];
  const fi = fy * 12 + fm, ti = ty * 12 + tm;
  const now = new Date(nowMs + JST), ni = now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;
  if (fi > ti || ti - fi + 1 > MX_LIMITS.MAX_MONTHS || ti > ni) return null;
  return { from, to, fy, fm, ty, tm };
}

const fail = (reason) => ({ ok: false, reason });
const num = (v) => (v == null ? 0 : Number(v));

//   記録を1行書き、同じ batch で保持期間（180日）より古い行を消す（週1の呼び出しで半年約26行・原因調査に半年あれば足りる）
async function writeLog(env, via, reason, rows, d1Ms, t0) {
  try {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO mgmt_export_log (at, via, reason, rows, d1_ms, elapsed_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(now, via, reason, rows, d1Ms, now - t0),
      env.DB.prepare('DELETE FROM mgmt_export_log WHERE at < ?').bind(now - MX_LIMITS.LOG_KEEP_MS),
    ]);
  } catch (_) { console.error('mgmt_export', 'LOG_FAILED'); }
}

/**
 * 集計の口の本体。想定内の失敗も想定外の例外も {ok:false, reason} で返す（投げない）。
 * @param {object} env  Worker の env（DB・KV・MGMT_EXPORT・MGMT_EXPORT_KEY）
 * @param {{key?:string, from?:string, to?:string}} args
 * @param {{via?:'rpc'|'http'}} opts
 */
export async function mgmtExport(env, args, opts = {}) {
  const via = opts.via === 'http' ? 'http' : 'rpc';
  const t0 = Date.now();
  const a = args && typeof args === 'object' ? args : {};
  //   ① スイッチ ② 鍵（ここまで D1 に触らない）
  if (!env || env.MGMT_EXPORT !== 'on') { console.warn('mgmt_export', via, 'off'); return fail('off'); }
  if (!env.MGMT_EXPORT_KEY) { console.warn('mgmt_export', via, 'unavailable'); return fail('unavailable'); }
  if (typeof a.key !== 'string' || !safeEqual(a.key, env.MGMT_EXPORT_KEY)) { console.warn('mgmt_export', via, 'denied'); return fail('denied'); }
  let d1Ms = 0, rows = 0;
  try {
    //   ③ 範囲
    const nowMs = Date.now();
    const rg = parseRange(a.from, a.to, nowMs);
    if (!rg) { await writeLog(env, via, 'bad_range', 0, 0, t0); return fail('bad_range'); }
    //   ④ 前の確かめ（W）と心拍・表の形
    const w = await env.DB.prepare(SQL_W).all();
    d1Ms += num(w && w.meta && w.meta.duration);
    const wr = (w && w.results && w.results[0]) || {};
    let hb = 0; try { hb = Number((await env.KV.get(TRIAL_LIMITS.HB_KEY)) || 0) || 0; } catch (_) { hb = 0; }
    const syncedAt = wr.contracts_synced_at == null ? null : Number(wr.contracts_synced_at);
    const contractsOk = syncedAt != null && Number(wr.contracts_ok) === 1 && nowMs - syncedAt <= MX_LIMITS.CONTRACTS_STALE_MS;
    const trialOk = hb > 0 && nowMs - hb <= MX_LIMITS.HB_STALE_MS && (await trialSchemaOk(env)).ok;
    if (!contractsOk || !trialOk) { await writeLog(env, via, 'not_ready', 0, d1Ms, t0); return fail('not_ready'); }
    const lastTo = lastDayOf(rg.ty, rg.tm);
    const asOf = [dayBefore(jstDay(syncedAt)), dayBefore(jstDay(hb)), lastTo].sort()[0];
    const P = [asOf, `${rg.from}-01`, lastTo, endOfDayJstMs(asOf), firstDayJstMs(rg.fy, rg.fm)];
    //   ⑤ 集計（S1〜S6 を1回の batch）
    const sts = MX_STMTS.slice(1).map((s) => env.DB.prepare(s.sql).bind(...P.slice(0, s.n)));
    const res = await env.DB.batch(sts);
    const out = {};
    MX_STMTS.slice(1).forEach((s, i) => {
      const r = res[i] || {};
      d1Ms += num(r.meta && r.meta.duration);
      out[s.name] = r.results || [];
    });
    //   ⑥ 上限：1つの文が2,001行、または合計が2,000行を超えたら JSON を作らずに止める
    rows = Object.values(out).reduce((n, x) => n + x.length, 0);
    if (Object.values(out).some((x) => x.length > MX_LIMITS.MAX_ROWS) || rows > MX_LIMITS.MAX_ROWS) {
      await writeLog(env, via, 'too_large', rows, d1Ms, t0);
      return fail('too_large');
    }
    const body = shape(out, rg, asOf, { syncedAt, ok: Number(wr.contracts_ok), maxRecv: wr.trial_max_received_at, hb, maxHour: wr.page_hits_max_hour_key });
    body.limits = { rows, bytes: 0, d1_ms: d1Ms, elapsed_ms: Date.now() - t0 };
    body.limits.bytes = new TextEncoder().encode(JSON.stringify(body)).length;
    body.limits.bytes = new TextEncoder().encode(JSON.stringify(body)).length;
    //   ★大きさの上限（256KB）。超えたら JSON を返さない
    if (body.limits.bytes > MX_LIMITS.MAX_BYTES) { await writeLog(env, via, 'too_large', rows, d1Ms, t0); return fail('too_large'); }
    await writeLog(env, via, 'ok', rows, d1Ms, t0);
    return body;
  } catch (e) {
    console.error('mgmt_export', via, 'internal');
    await writeLog(env, via, 'internal', rows, d1Ms, t0);
    return fail('internal');
  }
}

/** 決まったキーだけの形に詰める。語が決まりの外なら例外（＝internal・答えない側） */
function shape(o, rg, asOf, wm) {
  const chk = (ch, extra = []) => { if (!CHANNELS.includes(ch) && !extra.includes(ch)) throw new Error('BAD_CHANNEL'); return ch; };
  //   月の行は SQL が契約の行の無い月を返さない（契約が1行も無いと CROSS JOIN が空）＝範囲の全月を 0 で埋める
  const byMonth = new Map(o.S1.map((r) => [String(r.month).slice(0, 7), r]));
  const members = [];
  for (let i = rg.fy * 12 + rg.fm - 1; i <= rg.ty * 12 + rg.tm - 1; i++) {
    const m = `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, r = byMonth.get(m) || {};
    members.push({ month: m, join_normal: num(r.join_normal), join_rental: num(r.join_rental), join_monitor: num(r.join_monitor),
      join_unknown_class: num(r.join_unknown_class), rejoin: num(r.rejoin), ended_final: num(r.ended_final), ended_provisional: num(r.ended_provisional),
      roster_prev_end: num(r.roster_prev_end), roster_end: num(r.roster_end), roster_as_of: num(r.roster_as_of) });
  }
  const joins = o.S2.map((r) => ({ month: String(r.month), channel: chk(String(r.channel), JOIN_UNK), n: num(r.n) }));
  const renewal = o.S3.map((r) => {
    const mode = String(r.mode); if (!['monthly', 'ticket', 'unknown'].includes(mode)) throw new Error('BAD_MODE');
    return { mode, due: num(r.due), renewed: num(r.renewed), undecided: num(r.undecided) };
  });
  const funnel = o.S4.map((r) => ({ month: String(r.month), channel: chk(String(r.channel)), booked: num(r.booked), cancelled: num(r.cancelled),
    visited: num(r.visited), no_show: num(r.no_show), att_undecided: num(r.att_undecided), outcome_undecided: num(r.outcome_undecided) }));
  const lp_daily = o.S5.map((r) => ({ day: String(r.day), channel: chk(String(r.channel)), hits: num(r.hits) }));
  //   LP の campaign は書く時点で CAMPAIGN_RE に直してある。直っていない値（古い行・手で入れた行）は other にまとめる
  const camp = new Map();
  for (const r of o.S6) {
    const c0 = String(r.campaign == null ? '' : r.campaign);
    //   ★tr で始まる campaign（tr_<トレーナー> など）は CAMPAIGN_RE を通るが slug を含む＝頭の 'tr' だけにする（I-MX5）
    const c = c0 === 'other' ? c0 : !CAMPAIGN_RE.test(c0) ? 'other' : /^tr/.test(c0) ? 'tr' : c0;
    const k = `${r.month}\u0000${r.channel}\u0000${c}`;
    const cur = camp.get(k);
    if (cur) cur.hits += num(r.hits); else camp.set(k, { month: String(r.month), channel: chk(String(r.channel)), campaign: c, hits: num(r.hits) });
  }
  return {
    ok: true,
    versions: { code: MX_VERSIONS.code, spec: MX_VERSIONS.spec },
    watermarks: { as_of: asOf, contracts: { synced_at: wm.syncedAt, ok: wm.ok }, trial: { max_received_at: wm.maxRecv == null ? null : Number(wm.maxRecv), hb_at: wm.hb },
      page_hits: { max_hour_key: wm.maxHour == null ? null : String(wm.maxHour) } },
    range: { from: rg.from, to: rg.to },
    members, joins, renewal, funnel, lp_daily, lp_campaign: [...camp.values()],
  };
}

const HTTP_STATUS = { bad_range: 400, not_ready: 200, too_large: 200, internal: 500 };
/** HTTP の包み：GET /mgmt/export。鍵が通る前の失敗（off・unavailable・denied）は 403 の denied 一語（設定の状態を外に教えない） */
export async function handleMgmtExportHttp(request, env) {
  if (request.method !== 'GET') return new Response(null, { status: 405 });
  const u = new URL(request.url);
  const r = await mgmtExport(env, { key: request.headers.get('X-Mgmt-Key') || '', from: u.searchParams.get('from'), to: u.searchParams.get('to') }, { via: 'http' });
  let status = 200, body = r;
  if (!r.ok) {
    if (r.reason === 'off' || r.reason === 'unavailable' || r.reason === 'denied') { status = 403; body = fail('denied'); }
    else status = HTTP_STATUS[r.reason] || 500;
  }
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
