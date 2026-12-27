// 設計84 トレーナーの「数値」タブ（段1）・設計85 §1〜13 売上の答え合わせ
//
//   窓口（画面・LINE の ID トークン）：n_mine（trainer）・n_store（trainer）・n_all（owner）
//     入口（index.js）で NUMBERS・NUMBERS_TRAINER・役割の鮮度（rolesTooOld）・許可表を通ってから届く
//   受け口（GAS・合言葉）：/numbers/closed（締めた月の明細）・/numbers/counts（退避用の件数）
//   見回り（scheduled）：担当会員の写し（1日1回）・答え合わせの再点検（1日1回 JST 7時〜）
//   日次点検：/quota/status?numbers=1
//
//   ★I-NUM1 トレーナーに返すのは自分の行と店舗の合計（件数だけ）。n_mine の SQL は trainer_id = ?（who.trainerId）を必ず持つ。
//     担当なしの顧客の数字も返さない（customerScopeSql を使わない）。顧客の表を JOIN しない・氏名を返さない
//   ★I-NUM2 古い・無いときはその欄の数字を返さない（state=stale／none）。最後に更新した時刻は返す
//   ★I-NUM3 見込みと確定を同じ欄に入れない。確定は NUMBERS_CLOSED_SRC=billing の間は billing の締め（source=close）の合計だけ
//   ★I-NUM7 NUMBERS_COUNT_SRC=d1 でも booking_meta.truth が 'd1' でなければ D1 から数えない（billing の件数へ倒し、倒れた回数を数える）
//   ★I-NUM12 取り込めない予定・計上対象の食い違い・鍵の無い行が1件でもある月は、Worker の金額を確定に使わず、トレーナーに見込みの金額を出さない
//   ★I-NUM14 numbers_* の書き込みは1日 10,000 行まで。超えたら書かずに日次点検で知らせる
import { safeEqual } from '../lib/safe-equal.js';
import { calcInputs, targetInputs, ratesInputs, ratesFirstMs, nextInputs } from '../lib/calc-inputs.js';
import { contractCounts, contractView, churnCounts, churnView, rateWindow } from '../lib/trainer-rates.js';
import { sumTargets, nextTarget, NEXT_KEYS } from '../lib/target.js';
import { rewardForMonth } from '../lib/reward.js';
import { salesForMonth } from '../lib/sales.js';
import { countable, reconcileCountable, COUNT_TYPES } from '../lib/countable.js';
import { priceLine } from '../lib/numbers-line.js';
import { masterCols, masterByCustomer } from '../lib/contract-pick.js';
import { monthKeyJst, addMonths, monthStartMs, isMonthKey } from '../lib/pay-due.js';

export const NUMBERS_LIMITS = {
  COUNTS_STALE_MS: 3 * 3600000,   // billing の件数は1時間ごと＝3時間を超えたら古い（設計84 §7）
  STAT_CAP: 2000,                 // numbers_stat の1つの鍵の1日の上限（§19-5）
  WRITE_CAP: 10000,               // numbers_* の1日の書き込みの上限（I-NUM14）
  CLOSED_MAX_ROWS: 5000,
  COUNTS_MAX_ROWS: 2000,
  STAT_FAIL_TTL_S: 35 * 86400,    // KV の失敗の数の保持（§21-5）
  MEMBER_SNAP_KEEP_DAYS: 30,
  RECHECK_HOUR_JST: 7,
};
const JST = 9 * 3600000;
const RECON_LINES_MAX = 200;   // n_recon で返す行の上限
const SUMMARY_KEYS = ['normal', 'monitor', 'rental', 'ticket', 'transfer', 'hpb', 'pair', 'admission', 'total'];
const MEMBER_EXCLUDE = ['退会', '休会', '統合済み'];   // 質問3：休会中は数えない（在籍＝この3つ以外）
const BLOCK_REASONS_IGNORED = ['unit_fallback'];      // 質問17：チケット単価が空のフォールバックは止めない（件数だけ出す）

const dayJst = (ms) => new Date(ms + JST).toISOString().slice(0, 10);
const hourJst = (ms) => new Date(ms + JST).getUTCHours();
const jres = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const sumVals = (o) => Object.values(o || {}).reduce((a, b) => a + Number(b || 0), 0);

// ================================================================ 数え方の記録（§19-5・§20-5・§21-5）
/** n_* の応答の後に1文だけ。失敗は KV の日の鍵に足す（下限）。KV も失敗したら console.error */
export async function statBump(env, key, nowMs) {
  const day = dayJst(nowMs);
  try {
    await env.DB.prepare(`INSERT INTO numbers_stat (day, key, n) VALUES (?, ?, 1)
      ON CONFLICT(day, key) DO UPDATE SET n = n + 1 WHERE numbers_stat.n < ?`).bind(day, key, NUMBERS_LIMITS.STAT_CAP).run();
  } catch (_) {
    try {
      const k = 'numstat_fail:' + day;
      const cur = Number((await env.KV.get(k)) || 0) || 0;
      await env.KV.put(k, String(cur + 1), { expirationTtl: NUMBERS_LIMITS.STAT_FAIL_TTL_S });
    } catch (_2) { console.error('numbers', 'STAT_FAIL_UNCOUNTED'); }
  }
}
function deferStat(ctx, env, key, nowMs) {
  const p = statBump(env, key, nowMs);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p); else return p;
}

/** 書き込みの上限（I-NUM14）：今日の数＋n が上限を超えるなら false（書かない・write_cap を数える） */
async function writeAllowed(env, n, nowMs) {
  const day = dayJst(nowMs);
  const r = await env.DB.prepare(`SELECT n FROM numbers_stat WHERE day = ? AND key = 'writes'`).bind(day).first();
  const cur = r ? Number(r.n) : 0;
  if (cur + n > NUMBERS_LIMITS.WRITE_CAP) {
    try { await env.DB.prepare(`INSERT INTO numbers_stat (day, key, n) VALUES (?, 'write_cap', 1) ON CONFLICT(day, key) DO UPDATE SET n = n + 1`).bind(day).run(); } catch (_) {}
    return false;
  }
  return true;
}
function writesStmt(env, n, nowMs) {
  return env.DB.prepare(`INSERT INTO numbers_stat (day, key, n) VALUES (?, 'writes', ?) ON CONFLICT(day, key) DO UPDATE SET n = n + excluded.n`).bind(dayJst(nowMs), n);
}

// ================================================================ セッション数
/** 月の範囲の行から件数を作る（countable で数える・金額は見ない） */
function countRows(rows, nowMs, cutoffMs) {
  const out = { done: 0, upcoming: 0, byType: {}, unknown: 0, sameDay: 0 };
  for (const b of rows) {
    const v = countable(b);
    if (v.verdict === 'skip') continue;
    if (v.verdict === 'unknown') { out.unknown++; continue; }
    const done = b.status === 'consumed' || Number(b.start_at) <= nowMs;
    if (done) { out.done++; out.byType[v.type] = (out.byType[v.type] || 0) + 1; }
    else out.upcoming++;
    if (done && cutoffMs != null && Number(b.start_at) <= cutoffMs) out.sameDay++;
  }
  return out;
}
/** 前月の「同じ日・時刻」（前月が短ければ月末） */
function prevSameDayCutoff(nowMs) {
  const d = new Date(nowMs + JST);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(d.getUTCDate(), last);
  return Date.UTC(y, m - 1, day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()) - JST;
}

/** D1（bookings）から数える。trainerId を渡すと SQL で絞る（I-NUM1） */
async function d1Counts(env, mk, nowMs, trainerId) {
  const opt = trainerId != null ? { trainerId } : {};
  const [cur, prev] = await Promise.all([calcInputs(env, mk, nowMs, opt), calcInputs(env, addMonths(mk, -1), nowMs, opt)]);
  if (cur.bookings.state !== 'ok' || prev.bookings.state !== 'ok') return { state: 'none' };
  const c = countRows(cur.bookings.rows, nowMs, null);
  const p = countRows(prev.bookings.rows, nowMs, prevSameDayCutoff(nowMs));
  return { state: 'ok', src: 'd1', updatedAt: nowMs, done: c.done, upcoming: c.upcoming, byType: c.byType, prevSameDay: p.sameDay, unknown: c.unknown };
}
/** billing の件数（numbers_counts）から。trainerId を渡すと SQL で絞る（I-NUM1）。trainerId=null は全員（'?' を含む） */
async function billingCounts(env, mk, nowMs, trainerId) {
  const meta = await env.DB.prepare('SELECT batch_id, computed_at FROM numbers_counts_meta WHERE id = 1').first();
  if (!meta) return { state: 'none', src: 'billing', updatedAt: null };
  const at = Number(meta.computed_at);
  if (!(nowMs - at <= NUMBERS_LIMITS.COUNTS_STALE_MS) || at > nowMs + 5 * 60000) return { state: 'stale', src: 'billing', updatedAt: at };
  const prevMk = addMonths(mk, -1);
  const q = trainerId != null
    ? env.DB.prepare('SELECT month_key, trainer_key, type, done, upcoming, same_day FROM numbers_counts WHERE batch_id = ? AND month_key IN (?, ?) AND trainer_key = ?').bind(meta.batch_id, mk, prevMk, String(trainerId))
    : env.DB.prepare('SELECT month_key, trainer_key, type, done, upcoming, same_day FROM numbers_counts WHERE batch_id = ? AND month_key IN (?, ?)').bind(meta.batch_id, mk, prevMk);
  const rs = ((await q.all()) || {}).results || [];
  const out = { state: 'ok', src: 'billing', updatedAt: at, done: 0, upcoming: 0, byType: {}, prevSameDay: 0, unknown: 0 };
  for (const r of rs) {
    if (r.month_key === mk) {
      if (r.type === '?') { out.unknown += Number(r.done) + Number(r.upcoming); continue; }
      out.done += Number(r.done); out.upcoming += Number(r.upcoming);
      if (Number(r.done)) out.byType[r.type] = (out.byType[r.type] || 0) + Number(r.done);
    } else if (r.type !== '?') out.prevSameDay += Number(r.same_day);
  }
  return out;
}
/** スイッチ NUMBERS_COUNT_SRC（既定 billing）。d1 でも truth が d1 でなければ billing へ倒す（I-NUM7） */
async function sessionCounts(env, mk, nowMs, trainerId) {
  const want = String((env && env.NUMBERS_COUNT_SRC) || '') === 'd1' ? 'd1' : 'billing';
  let fellBack = false;
  if (want === 'd1') {
    const m = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
    if (m && m.truth === 'd1') {
      const r = await d1Counts(env, mk, nowMs, trainerId);
      if (r.state === 'ok') return { ...r, fellBack: false };
    }
    fellBack = true;
  }
  const b = await billingCounts(env, mk, nowMs, trainerId);
  return { ...b, fellBack };
}
function publicSessions(s, forOwner) {
  if (s.state !== 'ok') return { state: s.state, src: s.src, fellBack: !!s.fellBack, updatedAt: s.updatedAt || null };
  const o = { state: 'ok', src: s.src, fellBack: !!s.fellBack, updatedAt: s.updatedAt, done: s.done, upcoming: s.upcoming, byType: s.byType, prevSameDay: s.prevSameDay };
  if (forOwner) o.unknown = s.unknown || 0;
  return o;
}

// ================================================================ 見込み（reward.js）
/** その担当の前月の答え合わせ（報酬）が ok か（I-NUM12 の代わりの印：今月は取り込めない予定を数える手段がまだ無い） */
async function prevReconcileOk(env, mk, tid) {
  const r = await env.DB.prepare(`SELECT state FROM numbers_reconcile WHERE month_key = ? AND kind = 'reward' AND trainer_key = ?`).bind(addMonths(mk, -1), String(tid)).first();
  return !!(r && r.state === 'ok');
}
//   ★その月の予約の材料（D1 bookings）が1行も無いときは、0円と言わず「無い」に倒す（I-NUM2・2026-12-15 本番で S3 の前に全員「〜¥0」と出ていた）
function noResvInput(I) { return I.bookings.state !== 'ok' || !((I.bookings.rows || []).length); }
function estimateOf(R, I) {
  if (noResvInput(I)) return { state: 'none', updatedAt: null };
  if (I.contracts.state !== 'ok' || R.state !== 'ok') return { state: 'stale', reason: I.contracts.state !== 'ok' ? I.contracts.state : R.state, updatedAt: null };
  const s = R.store;
  return { state: 'ok', amount: s.done.amount + s.upcoming.amount, doneAmount: s.done.amount, unresolved: sumVals(s.unresolved), unitFallback: s.unitFallback, transferProvisional: s.transferProvisional, updatedAt: Date.now() };
}

// ================================================================ 確定（billing の締め）
/** 確定の欄：NUMBERS_CLOSED_SRC は billing だけ（worker は段2＝固定の仕組みの後・I-NUM3・I-NUM9）。前月が届いていなければ締め待ち */
async function closedFor(env, mk, trainerId) {
  const want = addMonths(mk, -1);
  const b = await env.DB.prepare(`SELECT batch_id FROM numbers_closed_batches WHERE month_key = ? AND source = 'close' AND complete = 1 ORDER BY batch_id DESC LIMIT 1`).bind(want).first();
  if (!b) return { state: 'waiting', month: want };
  const q = trainerId != null
    ? env.DB.prepare(`SELECT COALESCE(SUM(reward), 0) AS amt, COUNT(*) AS n FROM numbers_closed_rows WHERE month_key = ? AND batch_id = ? AND row_kind IN ('d','r') AND trainer_key = ?`).bind(want, b.batch_id, String(trainerId))
    : env.DB.prepare(`SELECT trainer_key, COALESCE(SUM(reward), 0) AS amt, COUNT(*) AS n FROM numbers_closed_rows WHERE month_key = ? AND batch_id = ? AND row_kind IN ('d','r') GROUP BY trainer_key`).bind(want, b.batch_id);
  if (trainerId != null) { const r = await q.first(); return { state: 'ok', month: want, amount: Number(r ? r.amt : 0), closedAt: Number(b.batch_id) }; }
  const rs = ((await q.all()) || {}).results || [];
  return { state: 'ok', month: want, closedAt: Number(b.batch_id), byTrainer: Object.fromEntries(rs.map((r) => [r.trainer_key, Number(r.amt)])) };
}

// ================================================================ 担当会員
async function membersFor(env, mk, trainerId) {
  const ex = MEMBER_EXCLUDE.map(() => '?').join(', ');
  const where = trainerId != null ? 'default_trainer_id = ? AND ' : '';
  const args = trainerId != null ? [String(trainerId)] : [];
  const cur = await env.DB.prepare(`SELECT customer_id FROM customers WHERE ${where}COALESCE(contract_status, '') NOT IN (${ex})`).bind(...args, ...MEMBER_EXCLUDE).all();
  const now = new Set((((cur || {}).results) || []).map((r) => r.customer_id));
  //   ★基準＝その月の最初にある写し（1日に見回りが走らなかった月も、その月の最初の写しから数える・基準の日を返す・関門② 中2）
  const base = await env.DB.prepare('SELECT MIN(day) AS d FROM numbers_member_snap WHERE day >= ? AND day < ?').bind(mk + '-01', addMonths(mk, 1) + '-01').first();
  const first = base && base.d ? String(base.d) : null;
  if (!first) return { state: 'partial', count: now.size };   // その月の写しが1つも無い＝増減は「—」
  const sw = trainerId != null ? 'trainer_id = ? AND ' : '';
  const snap = await env.DB.prepare(`SELECT customer_id FROM numbers_member_snap WHERE day = ? AND ${sw}status NOT IN (${ex})`).bind(first, ...args, ...MEMBER_EXCLUDE).all();
  const was = new Set((((snap || {}).results) || []).map((r) => r.customer_id));
  let plus = 0, minus = 0;
  for (const c of now) if (!was.has(c)) plus++;
  for (const c of was) if (!now.has(c)) minus++;
  return { state: 'ok', count: now.size, plus, minus, baseDay: first };
}

// ================================================================ あるべきセッション（設計84 §23・決定0299・スイッチ NUMBERS_TARGET 既定オフ）
//   ★I-NUM18 判定できない会員は合計に入れない（target.js）。★I-NUM19 回数は n_store で全担当分・金額は n_mine（本人）と n_all（オーナー）だけ
function targetOn(env) { return String((env && env.NUMBERS_TARGET) || '') === 'on'; }
//   設計84 §31：翌月のあるべき（NUMBERS_NEXT・既定 off・NUMBERS_TARGET も on のときだけ）
function nextOn(env) { return targetOn(env) && String((env && env.NUMBERS_NEXT) || '') === 'on'; }
/** 翌月の材料（作り置きの中で1回）。T＝今月の targetInputs の結果・contracts＝同じ回の契約の写し（単価の計算と同じものを渡す） */
async function nextCore(env, mk, nowMs, opts, T, contracts) {
  if (!T || T.state !== 'ok') return null;
  const nk = addMonths(mk, 1);
  //   ★関門③ 条件（2026-12-25）：読みの失敗は「出すものが無い」（none）と分けて error で返す＝画面は「確認中（読めませんでした）」
  try {
    const [T2, NI] = await Promise.all([targetInputs(env, nk, nowMs, opts, contracts), nextInputs(env, mk, nowMs, opts)]);
    if (!T2 || T2.state !== 'ok' || !NI || NI.state !== 'ok') return { month: nk, error: true };
    const N = nextTarget(T.rows, T2.rows, NI, mk);
    return { month: nk, total: N.total, by: Object.fromEntries(N.by) };
  } catch (_) { return { month: nk, error: true }; }
}
/** 返す形（専用・関門① 条件5）：数と人数だけ。rows・customerId・name・yen・unit・yenExcluded の鍵を作らない */
function publicNext(month, s) {
  if (!s) return { state: 'none', month };
  const o = { state: 'ok', month };
  for (const k of NEXT_KEYS) o[k] = Number(s[k] || 0);
  o.down = { withdraw: Number(s.down.withdraw || 0), pause: Number(s.down.pause || 0), other: Number(s.down.other || 0) };
  return o;
}
const TARGET_COUNT_KEYS = ['members', 'monthly', 'ticket', 'paused', 'freqMissing', 'checking', 'noContract', 'target', 'booked', 'done', 'upcoming', 'unbooked', 'over', 'transfer'];
/** 担当ごとの合計を、見せる範囲に合わせて組み直す（withYen が偽なら金額の鍵を作らない） */
function publicTarget(month, s, withYen) {
  const o = { state: 'ok', month };
  for (const k of TARGET_COUNT_KEYS) o[k] = s[k];
  if (withYen) { o.yen = { ...s.yen }; o.yenExcluded = s.yenExcluded; }
  return o;
}
function groupTargets(T) {
  const by = new Map();
  for (const r of T.rows) { if (!by.has(r.trainerKey)) by.set(r.trainerKey, []); by.get(r.trainerKey).push(r); }
  return by;
}
/** 本人の担当会員の行（customer_id と数と単価だけ・氏名は返さない＝画面が名簿から引く）。未予約の多い順 */
function memberRows(T, withYen) {
  return T.rows.filter((r) => r.state !== 'excluded')
    .map((r) => {
      const o = { customerId: r.customerId, kind: r.kind, state: r.state, target: r.target, booked: r.booked, done: r.done, upcoming: r.upcoming, unbooked: r.unbooked, over: r.over, transfer: r.transfer };
      //   理由の鍵（2026-12-22：札を押すと会員の一覧）。氏名は返さない＝画面が名簿で置き換える（I-NUM1）
      if (r.why) o.why = r.why;
      if (r.pack) o.pack = { from: r.pack.from, total: r.pack.total };
      if (withYen !== false) { o.unit = r.unit; if (r.unitWhy) o.unitWhy = r.unitWhy; }
      return o;
    })
    .sort((a, b) => (b.unbooked - a.unbooked) || String(a.customerId).localeCompare(String(b.customerId)));
}

// ================================================================ 店舗の売上の見込み（設計84 §23-5・決定0256・0299 追記 2026-12-17）
//   ★店舗の合計だけ（担当ごと・個人の売上は返さない・I-NUM19 の例外）。sales.js の決まりのまま（月額も1回ごとの単価で数える＝billing と同じ）
//   ★判定できない行は合計に入れず「確認中 N件」。材料が無い・契約の写しが古いときは数字を返さない（I-NUM2）
//   ★トレーナーに出すのは、正本が D1・今月に種別の分からない行が無い・前月の店舗の売上の答え合わせが ok のときだけ（見込みの報酬と同じ門・I-NUM12）。オーナーは partial の印つき
const SALES_GROUP = { monthly: ['normal', 'monitor', 'pair'], ticket: ['ticket'], other: ['rental', 'transfer', 'hpb', 'admission'] };
/** 作り置く側（役割に関係ない店舗の合計の材料）。門は salesGate で返す直前に */
function salesCore(mk, I) {
  if (noResvInput(I)) return { state: 'none' };
  if (I.contracts.state !== 'ok') return { state: 'stale', reason: I.contracts.state };
  const S = salesForMonth({ bookings: I.bookings.rows, contracts: I.contracts, monthKey: mk });
  if (S.state !== 'ok') return { state: 'stale', reason: S.state };
  const out = { state: 'ok', total: S.summary.total, unresolved: sumVals(S.unresolved), typeUnknown: Number((S.unresolved || {}).type_unknown || 0), truth: I.truth };
  for (const g of Object.keys(SALES_GROUP)) out[g] = SALES_GROUP[g].reduce((a, k) => a + Number(S.summary[k] || 0), 0);
  return out;
}
/** 返す直前の門：トレーナーには正本が D1・種別の分からない行なし・前月の店舗の売上の答え合わせ ok のときだけ。鍵は店舗の合計だけに組み直す */
async function salesGate(env, mk, core, forOwner) {
  if (!core || core.state !== 'ok') return core ? { state: core.state, ...(core.reason ? { reason: core.reason } : {}) } : { state: 'none' };
  if (!forOwner) {
    const pr = await env.DB.prepare(`SELECT state FROM numbers_reconcile WHERE month_key = ? AND kind = 'sales' AND trainer_key = '*'`).bind(addMonths(mk, -1)).first();
    if (!(core.truth === 'd1' && core.typeUnknown === 0 && pr && pr.state === 'ok')) return { state: 'hidden' };
  }
  const out = { state: 'ok', total: core.total, unresolved: core.unresolved, monthly: core.monthly, ticket: core.ticket, other: core.other };
  if (forOwner) out.partial = core.truth !== 'd1';
  return out;
}

// ================================================================ 窓口
// ================================================================ 作り置き（2026-12-18 オーナー「開いてから数字が出るまでが遅い」）
//   ★重い計算（calcInputs・reward・target・sales）の結果を、担当ごと・窓口ごとの鍵で短い間（既定 5分・NUMBERS_CACHE_MS）作り置く。
//     入力の写しの世代（sync_state の写し・件数・正本の印・取り込み・S3 の操作・締め・会員の写し）が変われば作り直す
//   ★作り置くのは隠す前の材料だけ。隠す条件（I-NUM12・trainerMay・前月の答え合わせ）と役割での絞り（I-NUM1・I-NUM4・I-NUM19）は返す直前に毎回通す
//   ★鍵に担当（trainer_id）を必ず入れる＝他の担当の材料が混ざらない。作り置きは env ごと（isolate の中だけ・D1 にも KV にも書かない）
const NUM_CACHE = new WeakMap();
const NUM_CACHE_MAX = 64;
function cacheMs(env) {
  const v = env && env.NUMBERS_CACHE_MS;
  if (v == null || v === '') return 5 * 60000;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 5 * 60000;
}
export async function numbersGen(env) {
  try {
    const r = await env.DB.prepare(`SELECT
      (SELECT GROUP_CONCAT(k) FROM (SELECT key || ':' || synced_at AS k FROM sync_state WHERE key IN ('customers', 'trainers', 'calcContracts', 'calcMeta', 'calcReservations', 'opening') ORDER BY key)) AS s,
      (SELECT computed_at FROM numbers_counts_meta WHERE id = 1) AS c,
      (SELECT truth FROM booking_meta WHERE id = 1) AS t,
      (SELECT MAX(finished_at) FROM booking_import_runs) AS i,
      (SELECT MAX(rowid) FROM booking_ops) AS o,
      (SELECT MAX(batch_id) FROM numbers_closed_batches) AS b,
      (SELECT MAX(day) FROM numbers_member_snap) AS m,
      (SELECT MAX(received_at) FROM trial_log) AS tl,
      -- ★関門②（2026-12-22）：既存の行の書き換え（予約の取消・void・担当の付け替え・枠と引当・会員の作り直し）でも世代が変わるように
      (SELECT MAX(updated_at) FROM bookings) AS bu,
      (SELECT COUNT(*) || ':' || IFNULL(MAX(decided_at), 0) FROM reservation_allocations) AS ra,
      (SELECT COUNT(*) || ':' || TOTAL(used) || ':' || TOTAL(quota) FROM monthly_quota) AS mq,
      (SELECT COUNT(*) || ':' || TOTAL(used) FROM ticket_packs) AS tp,
      -- ★設計84 §31（関門① 条件4）：付与・覆い方・前借り・作った月・世代・回数券の期間と枚数・契約の写しの会員ごとの変化
      (SELECT TOTAL(base_freq) || ':' || SUM(base_freq IS NULL) || ':' || SUM(coverage = 'limited') || ':' || SUM(coverage = 'uncovered') || ':' || SUM(coverage = 'unlimited') || ':' || SUM(coverage IS NULL)
          || ':' || TOTAL(lent) || ':' || SUM(lent IS NULL) || ':' || IFNULL(MIN(as_of_month), '') || ':' || IFNULL(MAX(as_of_month), '') || ':' || SUM(as_of_month IS NULL) || ':' || TOTAL(CAST(REPLACE(IFNULL(as_of_month, '0'), '-', '') AS INTEGER))
          || ':' || IFNULL(MAX(updated_at), 0) || ':' || SUM(built_version IS NULL) || ':' || TOTAL(built_version) FROM monthly_quota) AS mq2,
      (SELECT TOTAL(valid_from) || ':' || TOTAL(valid_to) || ':' || TOTAL(total) || ':' || IFNULL(MAX(updated_at), 0) FROM ticket_packs) AS tp2,
      (SELECT COUNT(*) || ':' || IFNULL(MAX(synced_at), 0) || ':' || TOTAL(end_ms) || ':' || TOTAL(start_ms) FROM calc_contract_rows) AS cc,
      (SELECT IFNULL(MAX(updated_at), 0) || ':' || TOTAL(source_version) || ':' || TOTAL(built_version) FROM customer_sync_version) AS cv`).first();
    return r ? JSON.stringify(r) : null;
  } catch (_) { return null; }   // 世代が読めない＝作り置かない（毎回計算する側へ倒す）
}
async function cached(env, key, nowMs, build) {
  const ttl = cacheMs(env);
  if (!(ttl > 0)) return { val: await build(), at: nowMs, hit: false };
  const gen = await numbersGen(env);
  let m = NUM_CACHE.get(env);
  if (!m) { m = new Map(); NUM_CACHE.set(env, m); }
  const e = m.get(key);
  if (gen != null && e && e.gen === gen && nowMs >= e.at && nowMs - e.at < ttl) return { val: e.val, at: e.at, hit: true };
  const val = await build();
  if (gen != null) { m.delete(key); m.set(key, { gen, at: nowMs, val }); while (m.size > NUM_CACHE_MAX) m.delete(m.keys().next().value); }
  return { val, at: nowMs, hit: false };
}

// ================================================================ トレーナーごとの契約率・継続率（設計84 §30・決定0313・スイッチ NUMBERS_RATES 既定オフ）
//   ★数だけ（分子・分母・期間・未入力・食い違い・判定できない・記録に無い体験・HPB）。会員の名前・個別の行は返さない。分母が3未満は件数も返さない（suppressed）
function ratesOn(env) { return String((env && env.NUMBERS_RATES) || '') === 'on'; }
async function ratesCore(env, nowMs, opts) {
  //   ★全期間（設計84 §30-1d・2026-12-27 オーナー）：体験の記録の最初の行の開始から今まで
  const win = rateWindow(nowMs, await ratesFirstMs(env));
  const I = await ratesInputs(env, nowMs, win, opts);
  const contract = I.bookings && I.trials ? Object.fromEntries(contractCounts(I.bookings, I.trials, win.from, win.to, I.cal)) : null;
  const churn = Object.fromEntries(churnCounts(I.firsts, I.current, monthKeyJst(nowMs)));
  return { win, contract, contractState: !I.bookings ? 'none' : (I.trialState !== 'ok' ? I.trialState : 'ok'), churn, hpb: I.hpb, calMonths: I.cal ? I.calMonths : [], uncovered: I.uncovered,
    //   締めの明細：ok＝締めた月がある／none＝締めた月がまだ無い／error＝明細を読めなかった（関門③ 条件2・画面は「確認中」）
    closedState: I.calError || !I.cal ? 'error' : (I.calMonths.length ? 'ok' : 'none') };
}
function publicRates(core, mk, keys, names) {
  if (!core) return { state: 'none' };
  const trainers = keys.map((k) => {
    const c = core.contract ? core.contract[k] : null;
    return { trainerId: k, name: k === '?' ? '?' : String(names[k] || ''),
      contract: core.contractState !== 'ok' ? { state: core.contractState } : contractView(c || { came: 0, joined: 0, noshow: 0, unentered: 0, mismatch: 0, typeUnknown: 0, notInLog: 0 }),
      churn: churnView(core.churn[k] || [], mk),
      hpb: core.hpb ? (core.hpb[k] || 0) : null };
  });
  //   担当不明（'?'）の体験（母集団＝記録の行で担当が空・設計84 §30-1c）は率に混ぜず、件数だけを全員に（会員・予定は出さない）
  const q = core.contract && core.contract['?'];
  const unassigned = q ? (q.came || 0) + (q.noshow || 0) + (q.unentered || 0) : 0;
  return { state: 'ok', window: { from: core.win.from, to: core.win.to, all: true, days: core.win.days }, hpbKnown: !!core.hpb, closedState: core.closedState || 'error', calMonths: core.calMonths || [], uncovered: core.uncovered || [], unassigned, trainers };
}

async function nMine({ env, ctx, who }) {
  const nowMs = Date.now(), mk = monthKeyJst(nowMs);
  const tid = String(who.trainerId || '');
  if (!tid) return { _error: 'NO_TRAINER', _status: 403 };
  const isOwner = who.role === 'owner';
  const tOn = targetOn(env);
  //   ★作り置きの鍵は担当ごと（I-NUM1）。中身は隠す前の材料
  const nOn = nextOn(env);
  const C = await cached(env, 'mine:' + mk + ':' + tid + ':' + (tOn ? 't' : '-') + (ratesOn(env) ? 'r' : '-') + (nOn ? ':n' : ''), nowMs, async () => {
    const [sessions, I, closed, members] = await Promise.all([
      sessionCounts(env, mk, nowMs, tid),
      calcInputs(env, mk, nowMs, { trainerId: tid }),
      closedFor(env, mk, tid),
      membersFor(env, mk, tid),
    ]);
    const R = rewardForMonth({ bookings: I.bookings.rows, contracts: I.contracts, monthKey: mk, nowMs });
    const T = tOn ? await targetInputs(env, mk, nowMs, { trainerId: tid }, I.contracts) : null;
    const rates = ratesOn(env) ? await ratesCore(env, nowMs, { trainerId: tid }) : null;
    const N = nOn ? await nextCore(env, mk, nowMs, { trainerId: tid }, T, I.contracts) : null;
    return { rates, sessions, closed, members, truth: I.truth, typeUnknown: Number(R.store.unresolved.type_unknown || 0), estimate: estimateOf(R, I), T, N };
  });
  const V = C.val;
  let estimate = V.estimate.state === 'ok' ? { ...V.estimate, updatedAt: C.at } : V.estimate;
  //   ★トレーナーに見込みの金額を出すのは、正本が D1 で・種別の分からない行が無く・前月の答え合わせが ok のときだけ（I-NUM12・§6・§13-1）。返す直前に毎回見る
  //   ★種別の分からない行があれば出さない（I-NUM12）。ほかの確認中（契約が無い 等）は質問5 のとおり出し、画面が金額の横に「確認中 N件は含まず」を出す（関門② 高1）
  const trainerMay = V.truth === 'd1' && !(V.typeUnknown > 0) && await prevReconcileOk(env, mk, tid);
  if (estimate.state === 'ok' && !trainerMay) estimate = isOwner ? { ...estimate, ownerOnly: true, partial: V.truth !== 'd1' } : { state: 'hidden' };
  const res = { month: mk, now: nowMs, builtAt: C.at, sessions: publicSessions(V.sessions, isOwner), estimate, closed: V.closed, members: V.members };
  if (tOn) {
    //   ★関門③ 高（2026-12-18）：見込みの報酬をトレーナーに隠す条件では、あるべきの金額（yen・yenExcluded・会員ごとの unit）も作らない＝回数だけ。オーナーは今のまま
    const withYen = isOwner || trainerMay;
    const T = V.T;
    res.target = T && T.state === 'ok' ? { ...publicTarget(mk, sumTargets(T.rows), withYen), rows: memberRows(T, withYen) } : { state: 'none', month: mk };
  }
  if (ratesOn(env)) res.rates = publicRates(V.rates, mk, [tid], { [tid]: who.name || '' });
  //   ★翌月は本人の担当の数だけ（他の担当の数を返さない）・金額なし
  if (nOn && tOn) res.next = !V.N ? { state: 'none', month: addMonths(mk, 1) } : V.N.error ? { state: 'error', month: V.N.month } : publicNext(V.N.month, V.N.by[tid] || null);
  deferStat(ctx, env, 'n_mine:' + V.sessions.state + (V.sessions.fellBack ? '+fb' : '') + ':est_' + estimate.state, nowMs);
  deferStat(ctx, env, 'cache:' + (C.hit ? 'hit' : 'miss'), nowMs);
  return res;
}

async function nStore({ env, ctx, who }) {
  const nowMs = Date.now(), mk = monthKeyJst(nowMs);
  const isOwner = who.role === 'owner';
  const tOn = targetOn(env);
  //   ★店舗の材料は役割に関係なく同じ（店舗の合計・担当ごとの回数）。役割での絞り（'?'・unknown・売上の門）は返す直前
  const rOn = ratesOn(env);
  const nOn = nextOn(env);
  const C = await cached(env, 'store:' + mk + ':' + (tOn ? 't' : '-') + (rOn ? 'r' : '-') + (nOn ? ':n' : ''), nowMs, async () => {
    const [sessions, members] = await Promise.all([sessionCounts(env, mk, nowMs, null), membersFor(env, mk, null)]);
    const rates = rOn ? await ratesCore(env, nowMs, {}) : null;
    const trs0 = rOn ? (((await env.DB.prepare('SELECT trainer_id, name FROM trainers WHERE active = 1 ORDER BY trainer_id').all()) || {}).results || []) : null;
    if (!tOn) return { sessions, members, rates, trs: trs0 };
    const I = await calcInputs(env, mk, nowMs, {});
    const sales = salesCore(mk, I);
    //   ★回数だけ（契約の写しを渡さない＝単価を計算しない・I-NUM19）
    const T = await targetInputs(env, mk, nowMs, {}, null);
    const trs = ((await env.DB.prepare('SELECT trainer_id, name FROM trainers WHERE active = 1 ORDER BY trainer_id').all()) || {}).results || [];
    //   翌月：今月の店舗の T と同じ材料の渡し方（契約の写しを渡さない＝単価を計算しない）
    const N = nOn ? await nextCore(env, mk, nowMs, {}, T, null) : null;
    return { sessions, members, sales, T, trs, rates, N };
  });
  const V = C.val;
  //   ★店舗は件数だけ（金額の欄は無い）。担当の当たらない行も合計に入る（I-NUM4）
  const res = { month: mk, now: nowMs, builtAt: C.at, sessions: publicSessions(V.sessions, isOwner), members: V.members };
  if (tOn) {
    //   ★種別の分からない予定の件数は店舗の合計の件数として全員に（担当・顧客は出さない）
    if (V.sessions.state === 'ok') res.sessions.unknown = V.sessions.unknown || 0;
    res.sales = await salesGate(env, mk, V.sales, isOwner);
    //   ★回数だけ（金額の鍵を作らない・I-NUM19）。担当なし（'?'）はオーナーにだけ（I-NUM4）
    const T = V.T;
    if (!T || T.state !== 'ok') res.target = { state: 'none', month: mk };
    else {
      const by = groupTargets(T);
      const keys = [...V.trs.map((t) => t.trainer_id), ...(isOwner ? ['?'] : [])];
      const rows = keys.filter((k) => by.has(k)).map((k) => ({ trainerId: k, name: k === '?' ? '?' : String((V.trs.find((t) => t.trainer_id === k) || {}).name || ''), ...publicTarget(mk, sumTargets(by.get(k)), false) }));
      res.target = { ...publicTarget(mk, sumTargets(T.rows), false), trainers: rows };
    }
    if (nOn) {
      //   ★翌月：店舗の合計（担当なしの会員も入る）と担当ごと（担当なし '?' はオーナーにだけ・I-NUM4）。名前は target.trainers の側にある
      const N = V.N;
      const nk = addMonths(mk, 1);
      if (!N) { res.next = { state: 'none', month: nk }; res.nextTrainers = []; }
      else if (N.error) { res.next = { state: 'error', month: nk }; res.nextTrainers = []; }
      else {
        res.next = publicNext(nk, N.total);
        const keys = [...(V.trs || []).map((t) => t.trainer_id), ...(isOwner ? ['?'] : [])];
        res.nextTrainers = keys.filter((k) => N.by[k]).map((k) => ({ trainerId: k, next: publicNext(nk, N.by[k]) }));
      }
    }
  }
  if (rOn) {
    //   ★担当ごとの率の材料（数だけ）。担当なし（'?'）はオーナーにだけ（I-NUM4）
    const trs = V.trs || [];
    const names = Object.fromEntries(trs.map((t) => [t.trainer_id, t.name]));
    res.rates = publicRates(V.rates, mk, [...trs.map((t) => t.trainer_id), ...(isOwner ? ['?'] : [])], names);
  }
  deferStat(ctx, env, 'n_store:' + V.sessions.state + (V.sessions.fellBack ? '+fb' : ''), nowMs);
  deferStat(ctx, env, 'cache:' + (C.hit ? 'hit' : 'miss'), nowMs);
  return res;
}

async function nAll({ env, ctx, who }) {
  const nowMs = Date.now(), mk = monthKeyJst(nowMs);
  if (!who || who.role !== 'owner') return { _error: 'FORBIDDEN', _status: 403 };   // 許可表でも owner だけ（作り置きはオーナーの鍵だけ）
  const tOn = targetOn(env);
  const C = await cached(env, 'all:' + mk + ':' + (tOn ? 't' : '-'), nowMs, async () => {
    const trs = ((await env.DB.prepare('SELECT trainer_id, name FROM trainers WHERE active = 1 ORDER BY trainer_id').all()) || {}).results || [];
    const I = await calcInputs(env, mk, nowMs, {});
    const R = rewardForMonth({ bookings: I.bookings.rows, contracts: I.contracts, monthKey: mk, nowMs });
    const closed = await closedFor(env, mk, null);
    const keys = [...trs.map((t) => t.trainer_id), '?'];
    const rows = [];
    for (const k of keys) {
      const [s, m] = await Promise.all([sessionCounts(env, mk, nowMs, k), k === '?' ? Promise.resolve(null) : membersFor(env, mk, k)]);
      const T = R.byTrainer[k];
      const est = noResvInput(I) ? { state: 'none' } : (I.bookings.state === 'ok' && I.contracts.state === 'ok' && R.state === 'ok' && T)
        ? { state: 'ok', amount: T.done.amount + T.upcoming.amount, doneAmount: T.done.amount, unresolved: sumVals(T.unresolved), unresolvedBy: T.unresolved, unitFallback: T.unitFallback, transferProvisional: T.transferProvisional, partial: I.truth !== 'd1' }
        : (I.contracts.state !== 'ok' ? { state: 'stale' } : (T ? { state: 'none' } : { state: 'ok', amount: 0, doneAmount: 0, unresolved: 0, unitFallback: 0, partial: I.truth !== 'd1' }));
      const name = k === '?' ? '?' : String((trs.find((t) => t.trainer_id === k) || {}).name || '');
      rows.push({ trainerId: k, name, sessions: publicSessions(s, true), estimate: est,
        closed: closed.state === 'ok' ? { state: 'ok', month: closed.month, amount: Number((closed.byTrainer || {})[k] || 0), closedAt: closed.closedAt } : closed, members: m });
    }
    const out = { truth: I.truth, trainers: rows,
      store: { sessions: publicSessions(await sessionCounts(env, mk, nowMs, null), true), members: await membersFor(env, mk, null) } };
    if (tOn) {
      //   ★全員タブの一番上の店舗の合計（設計84 §23-3・オーナーだけ）：見込み・確定（'?' を含む）・あるべき
      out.store.estimate = { ...estimateOf(R, I), partial: I.truth !== 'd1' };
      out.store.closed = closed.state === 'ok' ? { state: 'ok', month: closed.month, closedAt: closed.closedAt, amount: Object.values(closed.byTrainer || {}).reduce((a, b) => a + Number(b || 0), 0) } : closed;
      const T = await targetInputs(env, mk, nowMs, {}, I.contracts);
      if (T.state !== 'ok') out.store.target = { state: 'none', month: mk };
      else {
        const by = groupTargets(T);
        out.store.target = publicTarget(mk, sumTargets(T.rows), true);
        //   ★オーナーだけ：担当ごとの会員の行（customer_id と数・単価）＝「担当ごとの未予約」を押してその担当の会員ごとを見る
        for (const r of out.trainers) r.target = by.has(r.trainerId) ? { ...publicTarget(mk, sumTargets(by.get(r.trainerId)), true), rows: memberRows({ rows: by.get(r.trainerId) }) } : publicTarget(mk, sumTargets([]), true);
        out.store.salesCore = salesCore(mk, I);
      }
    }
    return out;
  });
  const V = C.val;
  //   答え合わせは毎回読む（軽い・オーナーが直した後すぐ見たい）
  const recon = ((await env.DB.prepare(`SELECT month_key, kind, trainer_key, state, match_n, worker_only_n, billing_only_n, amount_diff_n, no_key_n, worker_yen, billing_yen, diff_yen, blocked_json, first_blocked_at, resolved_at, last_checked_at
    FROM numbers_reconcile WHERE month_key >= ? ORDER BY month_key DESC, kind, trainer_key`).bind(addMonths(mk, -3)).all()) || {}).results || [];
  const store = { ...V.store };
  if (store.estimate && store.estimate.state === 'ok') store.estimate = { ...store.estimate, updatedAt: C.at };
  if (store.salesCore) { store.sales = await salesGate(env, mk, store.salesCore, true); delete store.salesCore; }
  const res = { month: mk, now: nowMs, builtAt: C.at, truth: V.truth, trainers: V.trainers, store,
    reconcile: recon.map((r) => { const o = { ...r, blocked: safeJson(r.blocked_json) }; delete o.blocked_json; return o; }) };
  deferStat(ctx, env, 'n_all', nowMs);
  deferStat(ctx, env, 'cache:' + (C.hit ? 'hit' : 'miss'), nowMs);
  return res;
}
function safeJson(s) { try { return JSON.parse(s); } catch (_) { return null; } }

/** n_recon（オーナーだけ）：答え合わせの差の行ごとの明細（開始日時・種別・予約システムの金額・billing の金額・どちらにあるか・理由）。氏名・顧客は返さない */
async function nRecon({ env, body, who }) {
  if (!who || who.role !== 'owner') return { _error: 'FORBIDDEN', _status: 403 };
  const nowMs = Date.now(), cur = monthKeyJst(nowMs);
  const mk = String((body && body.month) || ''), kind = String((body && body.kind) || ''), key = String((body && body.trainer) || '');
  if (!isMonthKey(mk) || mk > cur || mk < addMonths(cur, -3) || !['reward', 'sales'].includes(kind) || !/^(\*|\?|[A-Za-z0-9_-]{1,40})$/.test(key) || (kind === 'sales' && key !== '*')) return { _error: 'BAD_REQUEST', _status: 400 };
  const r = await reconcileMonth(env, mk, nowMs, 'view', { lines: { kind, key } });
  if (!r || !r.ok) return { month: mk, kind, trainerKey: key, state: 'none', code: (r && r.code) || 'NONE' };
  return { month: mk, kind, trainerKey: key, state: 'ok', total: r.total, truncated: r.truncated, lines: r.lines };
}

export const NUMBERS_HANDLERS = { n_mine: nMine, n_store: nStore, n_all: nAll, n_recon: nRecon };

// ================================================================ 受け口（GAS・合言葉）
async function gasBody(request, env, maxBytes) {
  if (request.method !== 'POST') return { res: jres({ success: false, code: 'METHOD_NOT_ALLOWED' }, 405) };
  if (!env.SHARED_SECRET) return { res: jres({ success: false, code: 'SECRET_NOT_SET' }, 503) };
  if (!safeEqual(request.headers.get('X-Ingest-Secret') || '', env.SHARED_SECRET)) return { res: jres({ success: false, code: 'FORBIDDEN' }, 403) };
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) return { res: jres({ success: false, code: 'TOO_LARGE' }, 413) };
  try { const b = JSON.parse(new TextDecoder().decode(buf)); if (!b || typeof b !== 'object' || Array.isArray(b)) throw 0; return { body: b }; }
  catch (_) { return { res: jres({ success: false, code: 'BAD_JSON' }, 400) }; }
}
const isInt = (v) => Number.isSafeInteger(v);
const isStr = (v, max) => typeof v === 'string' && v.length <= max;
const TRAINER_KEY_RE = /^(\?|[A-Za-z0-9_-]{1,64})$/;
const ALLOWED_TYPES = new Set([...COUNT_TYPES, '[RESERVED]体験', '?']);
const CLOSED_ROW_KEYS = 'a,k,kk,n,rk,rw,s,sa,t,ty';

/** 締めた月の明細。★行の欄は許可した10個だけ（氏名・顧客の欄を受けない） */
export async function handleNumbersClosed(request, env) {
  const g = await gasBody(request, env, 2 * 1024 * 1024); if (g.res) return g.res;
  const b = g.body, nowMs = Date.now();
  if (!isMonthKey(b.monthKey) || !isInt(b.batchId) || b.batchId <= 0) return jres({ success: false, code: 'BAD_HEAD' }, 400);
  if (!['close', 'export'].includes(b.source) || !isStr(b.billingVersion, 120) || !isStr(b.cutover, 16) || !isStr(b.closeId, 120) || !(b.apply === 0 || b.apply === 1)) return jres({ success: false, code: 'BAD_HEAD' }, 400);
  const rows = Array.isArray(b.rows) ? b.rows : null;
  if (!rows || rows.length > NUMBERS_LIMITS.CLOSED_MAX_ROWS) return jres({ success: false, code: 'BAD_ROWS' }, 400);
  for (const r of rows) {
    if (!r || typeof r !== 'object' || Object.keys(r).sort().join(',') !== CLOSED_ROW_KEYS) return jres({ success: false, code: 'BAD_ROW' }, 400);
    const okKind = ['d', 's', 'r'].includes(r.rk) && ['ev', 'sid', ''].includes(r.kk) && isStr(r.k, 256) && (r.kk === '' ? r.k === '' : r.k.length > 0);
    const okType = r.rk === 's' ? SUMMARY_KEYS.includes(r.ty) : (r.rk === 'r' ? r.ty === '紹介報酬' : ALLOWED_TYPES.has(r.ty));
    if (!okKind || !okType || !isInt(r.n) || !(r.sa === null || isInt(r.sa)) || !TRAINER_KEY_RE.test(String(r.t)) || !isInt(r.a) || !isInt(r.s) || !isInt(r.rw)) return jres({ success: false, code: 'BAD_ROW' }, 400);
  }
  const dup = await env.DB.prepare('SELECT complete FROM numbers_closed_batches WHERE month_key = ? AND batch_id = ?').bind(b.monthKey, b.batchId).first();
  if (dup && Number(dup.complete) === 1) return jres({ success: true, ignored: 'SAME_BATCH' });
  if (!(await writeAllowed(env, rows.length + 1, nowMs))) return jres({ success: false, code: 'WRITE_CAP' }, 429);
  const sts = [
    env.DB.prepare('DELETE FROM numbers_closed_rows WHERE month_key = ? AND batch_id = ?').bind(b.monthKey, b.batchId),
    env.DB.prepare(`INSERT OR REPLACE INTO numbers_closed_batches (month_key, batch_id, source, billing_version, cutover, switch_apply, close_id, expect_rows, complete, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`).bind(b.monthKey, b.batchId, b.source, b.billingVersion, b.cutover, b.apply, b.closeId, rows.length, nowMs),
  ];
  const PER = 8;   // D1 の1文の値は100個まで（12列×8行＝96）
  for (let i = 0; i < rows.length; i += PER) {
    const part = rows.slice(i, i + PER);
    const args = [];
    for (const r of part) args.push(b.monthKey, b.batchId, r.n, r.rk, r.kk, r.k, r.sa, String(r.t), r.ty, r.a, r.s, r.rw);
    sts.push(env.DB.prepare(`INSERT INTO numbers_closed_rows (month_key, batch_id, n, row_kind, key_kind, key, start_at, trainer_key, type, attendees, sale, reward) VALUES `
      + part.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')).bind(...args));
  }
  sts.push(env.DB.prepare('UPDATE numbers_closed_batches SET complete = 1 WHERE month_key = ? AND batch_id = ? AND (SELECT COUNT(*) FROM numbers_closed_rows WHERE month_key = ? AND batch_id = ?) = ?')
    .bind(b.monthKey, b.batchId, b.monthKey, b.batchId, rows.length));
  sts.push(writesStmt(env, rows.length + 1, nowMs));
  try { await env.DB.batch(sts); } catch (_) { return jres({ success: false, code: 'DB_FAILED' }, 503); }
  let rec = null;
  try { rec = await reconcileMonth(env, b.monthKey, nowMs, 'ingest:' + b.batchId); } catch (_) { rec = { ok: false, code: 'RECONCILE_FAILED' }; }
  return jres({ success: true, month: b.monthKey, rows: rows.length, reconcile: rec });
}

/** 退避用の件数。中身の指紋が今と同じなら行を入れず印だけ進める（設計75 §16 の型） */
export async function handleNumbersCounts(request, env) {
  const g = await gasBody(request, env, 512 * 1024); if (g.res) return g.res;
  const b = g.body, nowMs = Date.now();
  if (!isInt(b.batchId) || b.batchId <= 0 || !(typeof b.fp === 'string' && /^[0-9a-f]{64}$/.test(b.fp))) return jres({ success: false, code: 'BAD_HEAD' }, 400);
  const rows = Array.isArray(b.rows) ? b.rows : null;
  if (!rows || rows.length > NUMBERS_LIMITS.COUNTS_MAX_ROWS) return jres({ success: false, code: 'BAD_ROWS' }, 400);
  for (const r of rows) {
    if (!r || typeof r !== 'object' || Object.keys(r).sort().join(',') !== 'd,mk,sd,t,ty,u') return jres({ success: false, code: 'BAD_ROW' }, 400);
    if (!isMonthKey(r.mk) || !TRAINER_KEY_RE.test(String(r.t)) || !ALLOWED_TYPES.has(r.ty) || ![r.d, r.u, r.sd].every((v) => isInt(v) && v >= 0)) return jres({ success: false, code: 'BAD_ROW' }, 400);
  }
  const meta = await env.DB.prepare('SELECT batch_id, fp, computed_at FROM numbers_counts_meta WHERE id = 1').first();
  if (meta && b.batchId <= Number(meta.computed_at)) return jres({ success: true, ignored: 'OLDER_BATCH' });
  if (meta && meta.fp === b.fp) {
    if (!(await writeAllowed(env, 1, nowMs))) return jres({ success: false, code: 'WRITE_CAP' }, 429);
    await env.DB.batch([env.DB.prepare('UPDATE numbers_counts_meta SET computed_at = ?, received_at = ? WHERE id = 1 AND computed_at < ?').bind(b.batchId, nowMs, b.batchId), writesStmt(env, 1, nowMs)]);
    return jres({ success: true, reused: true });
  }
  if (!(await writeAllowed(env, rows.length + 1, nowMs))) return jres({ success: false, code: 'WRITE_CAP' }, 429);
  const sts = [env.DB.prepare('DELETE FROM numbers_counts WHERE batch_id = ?').bind(b.batchId)];
  const PER = 14;   // 7列×14行＝98
  for (let i = 0; i < rows.length; i += PER) {
    const part = rows.slice(i, i + PER); const args = [];
    for (const r of part) args.push(b.batchId, r.mk, String(r.t), r.ty, r.d, r.u, r.sd);
    sts.push(env.DB.prepare('INSERT OR REPLACE INTO numbers_counts (batch_id, month_key, trainer_key, type, done, upcoming, same_day) VALUES ' + part.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')).bind(...args));
  }
  sts.push(env.DB.prepare(`INSERT INTO numbers_counts_meta (id, batch_id, fp, computed_at, received_at, rows) VALUES (1, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET batch_id = excluded.batch_id, fp = excluded.fp, computed_at = excluded.computed_at, received_at = excluded.received_at, rows = excluded.rows
    WHERE numbers_counts_meta.computed_at < excluded.computed_at`).bind(b.batchId, b.fp, b.batchId, nowMs, rows.length));
  sts.push(env.DB.prepare('DELETE FROM numbers_counts WHERE batch_id <> (SELECT batch_id FROM numbers_counts_meta WHERE id = 1)'));
  sts.push(writesStmt(env, rows.length + 1, nowMs));
  try { await env.DB.batch(sts); } catch (_) { return jres({ success: false, code: 'DB_FAILED' }, 503); }
  return jres({ success: true, rows: rows.length });
}

// ================================================================ 答え合わせ（設計84 §3-3・§18・§19-1・設計85 §4）
/**
 * 締めた月の最新の回（close／export のどちらでも）と reward.js／sales.js を行ごとに突き合わせ、numbers_reconcile に残す。
 *   鍵は予定 ID か session_id だけ（I-NUM13）。止める理由が全部0のときだけ ok（I-NUM12・§19-1）
 */
export async function reconcileMonth(env, mk, nowMs, runId, opts) {
  //   opts.lines＝{ kind, key }：書かずに、その月・種類・担当の行ごとの違い（時刻・種別・金額・どちらにあるか・理由。氏名なし）を返す（n_recon・オーナーだけ）
  const bt = await env.DB.prepare('SELECT batch_id, source FROM numbers_closed_batches WHERE month_key = ? AND complete = 1 ORDER BY batch_id DESC LIMIT 1').bind(mk).first();
  if (!bt) return { ok: false, code: 'NO_BATCH' };
  const cr = ((await env.DB.prepare('SELECT n, row_kind, key_kind, key, start_at, trainer_key, type, attendees, sale, reward FROM numbers_closed_rows WHERE month_key = ? AND batch_id = ? ORDER BY n').bind(mk, bt.batch_id).all()) || {}).results || [];
  const I = await calcInputs(env, mk, nowMs, {});
  const R = rewardForMonth({ bookings: I.bookings.rows, contracts: I.contracts, monthKey: mk, nowMs });
  const S = salesForMonth({ bookings: I.bookings.rows, contracts: I.contracts, monthKey: mk });
  const detail = cr.filter((r) => r.row_kind === 'd').map((r) => ({ id: r.n, ...r }));
  const rc = reconcileCountable(detail, I.bookings.rows);
  const rLine = new Map(R.lines.map((l) => [l.b.reservation_id, l]));
  const sLine = new Map(S.lines.map((l) => [l.b.reservation_id, l]));
  const global = [];
  if (I.truth !== 'd1') global.push('not_truth');
  if (I.contracts.state !== 'ok') global.push('contracts_' + I.contracts.state);
  if (I.bookings.state !== 'ok') global.push('bookings_none');
  if (R.state !== 'ok') global.push('schema');

  const acc = { reward: new Map(), sales: new Map() };
  const A = (kind, k) => { const m = acc[kind]; if (!m.has(k)) m.set(k, { match_n: 0, worker_only_n: 0, billing_only_n: 0, amount_diff_n: 0, no_key_n: 0, worker_yen: 0, billing_yen: 0, reasons: {} }); return m.get(k); };
  const reason = (o, k, n = 1) => { o.reasons[k] = (o.reasons[k] || 0) + n; };
  const lines = [];
  const L = (kind, key, at, type, worker, billing, where, why) => { lines.push({ kind, key, at: at == null ? null : Number(at), type: String(type || ''), worker: worker == null ? null : Number(worker), billing: billing == null ? null : Number(billing), where, why }); };
  const both = (fn) => { fn('reward'); fn('sales'); };
  for (const c of detail) { A('reward', c.trainer_key).billing_yen += Number(c.reward); A('sales', '*').billing_yen += Number(c.sale); }
  //   ★人数の決まらないペア（pair_attendees_unknown）は、鍵で結べた billing の明細の人数を当てて計算し直して比べる（関門② 2周目 1・billing の人数を使った数を残す）。
  //     明細の人数が1・2でなければ partial（止めない・比べない）
  const byCust = masterCols(I.contracts.headers || []).ok ? masterByCustomer(I.contracts.rows || [], masterCols(I.contracts.headers).cols) : new Map();
  const pairFix = new Map(), pairPartial = new Set();
  let pairFromBilling = 0, partialSale = 0, fixedSale = 0;
  for (const [c, b] of rc.match) {
    const rl0 = rLine.get(b.reservation_id);
    if (!rl0 || rl0.rewardReason !== 'pair_attendees_unknown') continue;
    const a = Number(c.attendees);
    if (a === 1 || a === 2) {
      const L2 = priceLine(b, byCust, mk, { pairAttendees: a });
      pairFix.set(b.reservation_id, L2); pairFromBilling++;
      if (L2.sale != null) fixedSale += L2.sale;
    } else { pairPartial.add(b.reservation_id); partialSale += Number(c.sale) || 0; }
  }
  for (const [c, b] of rc.match) {
    const fx = pairFix.get(b.reservation_id);
    const rl = fx || rLine.get(b.reservation_id), sl = fx || sLine.get(b.reservation_id);
    const rt = A('reward', c.trainer_key), st = A('sales', '*');
    rt.match_n++; st.match_n++;
    //   ★担当の照合は金額と別に必ず見る（人数の決まらないペアの partial でも飛ばさない・関門② 3周目）
    if ((b.trainer_id || '?') !== c.trainer_key) { rt.amount_diff_n++; reason(rt, 'trainer_diff'); L('reward', c.trainer_key, b.start_at, c.type, rl ? rl.reward : null, c.reward, 'both', 'trainer_diff'); }
    //   partial（明細の人数が読めないペア）は金額の比較だけを保留する
    if (pairPartial.has(b.reservation_id)) continue;
    if (!rl || rl.reward == null || rl.reward !== Number(c.reward)) { rt.amount_diff_n++; reason(rt, 'amount_diff'); L('reward', c.trainer_key, b.start_at, c.type, rl ? rl.reward : null, c.reward, 'both', 'amount_diff'); }
    if (!sl || sl.sale == null || sl.sale !== Number(c.sale)) { st.amount_diff_n++; reason(st, 'amount_diff'); L('sales', '*', b.start_at, c.type, sl ? sl.sale : null, c.sale, 'both', 'amount_diff'); }
  }
  for (const c of rc.calendar_only) both((k) => { const o = A(k, k === 'reward' ? c.trainer_key : '*'); o.billing_only_n++; reason(o, 'calendar_only'); L(k, k === 'reward' ? c.trainer_key : '*', c.start_at, c.type, null, k === 'reward' ? c.reward : c.sale, 'billing', 'calendar_only'); });
  for (const c of rc.not_imported) both((k) => { const o = A(k, k === 'reward' ? c.trainer_key : '*'); o.billing_only_n++; reason(o, 'not_imported'); L(k, k === 'reward' ? c.trainer_key : '*', c.start_at, c.type, null, k === 'reward' ? c.reward : c.sale, 'billing', 'not_imported'); });
  for (const c of rc.no_key) both((k) => { const o = A(k, k === 'reward' ? c.trainer_key : '*'); o.no_key_n++; reason(o, 'no_key'); L(k, k === 'reward' ? c.trainer_key : '*', c.start_at, c.type, null, k === 'reward' ? c.reward : c.sale, 'billing', 'no_key'); });
  for (const c of rc.unknown) both((k) => { const o = A(k, k === 'reward' ? c.trainer_key : '*'); o.billing_only_n++; reason(o, 'unknown'); L(k, k === 'reward' ? c.trainer_key : '*', c.start_at, c.type, null, k === 'reward' ? c.reward : c.sale, 'billing', 'unknown'); });
  for (const b of rc.ledger_only) both((k) => { const o = A(k, k === 'reward' ? (b.trainer_id || '?') : '*'); o.worker_only_n++; reason(o, 'ledger_only'); const wl = (k === 'reward' ? rLine : sLine).get(b.reservation_id); L(k, k === 'reward' ? (b.trainer_id || '?') : '*', b.start_at, (wl && wl.type) || b.book_type, wl ? (k === 'reward' ? wl.reward : wl.sale) : null, null, 'worker', 'ledger_only'); });
  // Worker の側の金額と「確認中」（フォールバックは止めない・質問17）
  for (const l0 of R.lines) {
    if (pairPartial.has(l0.b.reservation_id)) continue;
    const l = pairFix.has(l0.b.reservation_id) ? { ...l0, ...pairFix.get(l0.b.reservation_id) } : l0;
    const o = A('reward', l.tid);
    if (l.reward != null) o.worker_yen += l.reward;
    else if (!BLOCK_REASONS_IGNORED.includes(l.rewardReason || l.countReason)) reason(o, 'unresolved:' + (l.rewardReason || l.countReason));
  }
  for (const l0 of S.lines) {
    if (pairPartial.has(l0.b.reservation_id)) continue;
    const l = pairFix.has(l0.b.reservation_id) ? { ...l0, ...pairFix.get(l0.b.reservation_id) } : l0;
    const o = A('sales', '*');
    if (l.sale != null) o.worker_yen += l.sale;
    else if (!BLOCK_REASONS_IGNORED.includes(l.saleReason || l.countReason)) reason(o, 'unresolved:' + (l.saleReason || l.countReason));
  }
  // 店舗のまとめ（入会金・レンタルは明細に無い＝まとめで突き合わせる・設計85 §4）
  const sumRows = new Map(cr.filter((r) => r.row_kind === 's').map((r) => [r.type, Number(r.sale)]));
  const so = A('sales', '*');
  if (!sumRows.size) reason(so, 'summary_missing');
  const adj = (k) => (k === 'pair' || k === 'total' ? 1 : 0);
  for (const k of SUMMARY_KEYS) if (sumRows.size && (sumRows.get(k) - adj(k) * partialSale) !== (S.summary[k] + adj(k) * fixedSale)) reason(so, 'summary:' + k);
  so.worker_yen = S.summary.total + fixedSale; so.billing_yen = sumRows.has('total') ? sumRows.get('total') : so.billing_yen;
  // 紹介報酬は見込みに入れない（質問13）＝止めないが額を残す
  for (const r of cr.filter((x) => x.row_kind === 'r')) { const o = A('reward', r.trainer_key); o.referral_yen = (o.referral_yen || 0) + Number(r.reward); }

  if (opts && opts.lines) {
    const want = lines.filter((x) => x.kind === opts.lines.kind && x.key === opts.lines.key).sort((a, b) => (a.at || 0) - (b.at || 0));
    return { ok: true, total: want.length, truncated: want.length > RECON_LINES_MAX, lines: want.slice(0, RECON_LINES_MAX).map(({ kind, key, ...x }) => x) };
  }
  const sts = [];
  let blocked = 0;
  for (const kind of ['reward', 'sales']) {
    for (const [k, o] of acc[kind]) {
      for (const gr of global) reason(o, gr);
      const isBlocked = Object.keys(o.reasons).length > 0;
      if (isBlocked) blocked++;
      const bj = JSON.stringify({ reasons: o.reasons, referral_yen: o.referral_yen || 0, unit_fallback: kind === 'reward' ? ((R.byTrainer[k] || {}).unitFallback || 0) : S.unitFallback, transfer_provisional: kind === 'reward' ? ((R.byTrainer[k] || {}).transferProvisional || 0) : S.transferProvisional, source: bt.source, pair_from_billing: pairFromBilling, pair_partial: pairPartial.size });
      sts.push(env.DB.prepare(`INSERT INTO numbers_reconcile (month_key, kind, trainer_key, batch_id, state, match_n, worker_only_n, billing_only_n, amount_diff_n, no_key_n, worker_yen, billing_yen, diff_yen, blocked_json, first_blocked_at, last_checked_at, resolved_at, check_run)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
        ON CONFLICT(month_key, kind, trainer_key) DO UPDATE SET batch_id = excluded.batch_id, state = excluded.state, match_n = excluded.match_n, worker_only_n = excluded.worker_only_n,
          billing_only_n = excluded.billing_only_n, amount_diff_n = excluded.amount_diff_n, no_key_n = excluded.no_key_n, worker_yen = excluded.worker_yen, billing_yen = excluded.billing_yen,
          diff_yen = excluded.diff_yen, blocked_json = excluded.blocked_json, last_checked_at = excluded.last_checked_at, check_run = excluded.check_run,
          first_blocked_at = CASE WHEN excluded.state = 'blocked' AND numbers_reconcile.state = 'blocked' THEN numbers_reconcile.first_blocked_at WHEN excluded.state = 'blocked' THEN excluded.last_checked_at ELSE numbers_reconcile.first_blocked_at END,
          resolved_at = CASE WHEN excluded.state = 'ok' AND numbers_reconcile.state = 'blocked' THEN excluded.last_checked_at WHEN excluded.state = 'blocked' THEN NULL ELSE numbers_reconcile.resolved_at END`)
        .bind(mk, kind, k, bt.batch_id, isBlocked ? 'blocked' : 'ok', o.match_n, o.worker_only_n, o.billing_only_n, o.amount_diff_n, o.no_key_n, o.worker_yen, o.billing_yen, o.worker_yen - o.billing_yen, bj,
          isBlocked ? nowMs : null, nowMs, runId));
    }
  }
  sts.push(env.DB.prepare('DELETE FROM numbers_reconcile WHERE month_key = ? AND check_run <> ?').bind(mk, runId));
  if (!(await writeAllowed(env, sts.length, nowMs))) return { ok: false, code: 'WRITE_CAP' };
  sts.push(writesStmt(env, sts.length, nowMs));
  await env.DB.batch(sts);
  return { ok: true, rows: sts.length - 2, blocked };
}

// ================================================================ 見回り（scheduled・5分ごと）
/** 担当会員の写し（1日1回・名簿が26時間以内に届いているときだけ）と答え合わせの再点検（1日1回 JST 7時〜・直近2か月の blocked） */
export async function runNumbersCron(env, nowMs) {
  const day = dayJst(nowMs);
  try {
    const has = await env.DB.prepare('SELECT 1 AS x FROM numbers_member_snap WHERE day = ? LIMIT 1').bind(day).first();
    if (!has) {
      const cs = await env.DB.prepare(`SELECT synced_at FROM sync_state WHERE key = 'customers'`).first();
      const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM customers').first();
      if (cs && nowMs - Number(cs.synced_at) <= 26 * 3600000 && n && Number(n.n) > 0 && await writeAllowed(env, Number(n.n), nowMs)) {
        const old = dayJst(nowMs - NUMBERS_LIMITS.MEMBER_SNAP_KEEP_DAYS * 86400000);
        await env.DB.batch([
          env.DB.prepare(`INSERT OR IGNORE INTO numbers_member_snap (day, customer_id, trainer_id, status) SELECT ?, customer_id, COALESCE(default_trainer_id, ''), COALESCE(contract_status, '') FROM customers`).bind(day),
          //   ★各月の最初の写し（増減の基準）は残す
          env.DB.prepare(`DELETE FROM numbers_member_snap WHERE day < ? AND day <> (SELECT MIN(s2.day) FROM numbers_member_snap s2 WHERE substr(s2.day, 1, 7) = substr(numbers_member_snap.day, 1, 7))`).bind(old),
          writesStmt(env, Number(n.n), nowMs),
        ]);
      }
    }
  } catch (_) { console.error('numbers', 'MEMBER_SNAP_FAILED'); }
  try {
    if (hourJst(nowMs) >= NUMBERS_LIMITS.RECHECK_HOUR_JST) {
      const r = await env.DB.prepare(`INSERT INTO numbers_stat (day, key, n) VALUES (?, 'recheck', 1) ON CONFLICT(day, key) DO NOTHING RETURNING n`).bind(day).first();
      if (r) {
        const mk = monthKeyJst(nowMs);
        const ms = ((await env.DB.prepare(`SELECT DISTINCT month_key FROM numbers_reconcile WHERE state = 'blocked' AND month_key >= ?`).bind(addMonths(mk, -2)).all()) || {}).results || [];
        for (const m of ms) await reconcileMonth(env, m.month_key, nowMs, 'recheck:' + day);
      }
    }
  } catch (_) { console.error('numbers', 'RECHECK_FAILED'); }
}

// ================================================================ 日次点検（/quota/status?numbers=1）・数と時刻だけ
export async function numbersStatus(env, nowMs) {
  const y = dayJst(nowMs - 86400000);
  const st = ((await env.DB.prepare('SELECT key, n FROM numbers_stat WHERE day = ?').bind(y).all()) || {}).results || [];
  const stat = Object.fromEntries(st.map((r) => [r.key, Number(r.n)]));
  let statFail = 0;
  try { statFail = Number((await env.KV.get('numstat_fail:' + y)) || 0) || 0; } catch (_) { statFail = -1; }
  const meta = await env.DB.prepare('SELECT computed_at, received_at FROM numbers_counts_meta WHERE id = 1').first();
  const mk = monthKeyJst(nowMs), prev = addMonths(mk, -1);
  const closed = await env.DB.prepare(`SELECT MAX(batch_id) AS b FROM numbers_closed_batches WHERE month_key = ? AND source = 'close' AND complete = 1`).bind(prev).first();
  const rec = ((await env.DB.prepare(`SELECT month_key, kind, COUNT(*) AS n, SUM(CASE WHEN state = 'blocked' THEN 1 ELSE 0 END) AS blocked, SUM(ABS(diff_yen)) AS yen,
    SUM(amount_diff_n + worker_only_n + billing_only_n + no_key_n) AS rows FROM numbers_reconcile WHERE month_key >= ? GROUP BY month_key, kind ORDER BY month_key DESC, kind`).bind(addMonths(mk, -2)).all()) || {}).results || [];
  // 件数の差（billing の件数 × D1）：truth が d1 のときだけ比べる（設計84 §6 numbers_count_diff）
  let countDiff = null;
  const tm = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
  if (tm && tm.truth === 'd1') {
    const [a, b] = await Promise.all([billingCounts(env, mk, nowMs, null), d1Counts(env, mk, nowMs, null)]);
    if (a.state === 'ok' && b.state === 'ok') countDiff = { done: b.done - a.done, upcoming: b.upcoming - a.upcoming };
  }
  return {
    ok: true, day: y, stat, capped: Object.keys(stat).filter((k) => stat[k] >= NUMBERS_LIMITS.STAT_CAP && k !== 'writes'),
    statFailAtLeast: statFail, writeCapHit: stat.write_cap || 0, writes: stat.writes || 0,
    counts: meta ? { computedAt: Number(meta.computed_at), ageMin: Math.floor((nowMs - Number(meta.computed_at)) / 60000) } : null,
    closed: { month: prev, received: !!(closed && closed.b) },
    reconcile: rec.map((r) => ({ month: r.month_key, kind: r.kind, n: Number(r.n), blocked: Number(r.blocked), yen: Number(r.yen || 0), rows: Number(r.rows || 0) })),
    countDiff,
  };
}
