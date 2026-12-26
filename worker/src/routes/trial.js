// 設計90 段1〜3：体験の記録の写し（受け口）・数値タブの体験（n_trial）・日次点検（/quota/status?trial=1）
//
//   受け口（GAS・合言葉）：POST /trial/rows { rows:[…] }（0行＝心拍）
//     ★行の欄は許可した列だけ（TRIAL_D1_COLS と完全一致）。氏名・電話・LINE ID の欄が付いた要求は丸ごと 400（I-TRI7）
//     ★rev が今より大きい行だけ UPSERT（同じか古い rev は何もしない）
//     ★basis が3つのどれでもない行は書かずに数える
//     ★表の形が決めた形と違えば何も書かず 503（trialSchemaOk・改訂7）
//   窓口（画面・LINE の ID トークン）：n_trial（trainer＝担当か紹介者の行だけ／owner＝全部）。入口で NUMBERS・NUMBERS_TRAINER・役割の鮮度を通ってから届く
//     ★判定できないときは数を出さない：表の形が違う＝checking／一度も届いていない＝none／心拍が45分より古い＝stale（送った時刻だけ）
import { safeEqual } from '../lib/safe-equal.js';
import { trialSchemaOk, TRIAL_D1_COLS, TRIAL_D1_COLS_LEGACY, TRIAL_D1_COLS_NO_TAG, TRIAL_SCOPE_TRANSITION } from '../lib/trial-schema.js';
import { trialNumbers, monthOf } from '../lib/trial-numbers.js';

export const TRIAL_LIMITS = { MAX_ROWS: 50, MAX_BYTES: 256 * 1024, STALE_MS: 45 * 60000, HB_KEY: 'trial:hb', HB_TTL_S: 7 * 86400 };
const jres = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const COLS_SORTED = [...TRIAL_D1_COLS].sort().join(',');
const COLS_SORTED_LEGACY = [...TRIAL_D1_COLS_LEGACY].sort().join(',');
const COLS_SORTED_NO_TAG = [...TRIAL_D1_COLS_NO_TAG].sort().join(',');   // 設計120（12-26）：tag・channel の無い行（#177 の GAS）   // 設計120：移り変わりの間だけ（scope の無い行）
const INT_COLS = new Set(['start_at', 'end_at', 'result_at', 'nudged_at', 'nudged2_at', 'recheck_nudged_at', 'rev', 'created_at']);
const NULLABLE = new Set(['end_at', 'result_at', 'nudged_at', 'nudged2_at', 'recheck_nudged_at', 'created_at']);
const ENUM = {
  route: ['invite', 'admin', 'web', 'hpb', 'sweep'], basis: ['coupon', 'amount_only', 'none'], attended: ['', 'yes', 'no', 'cancelled'],
  outcome: ['', 'joined', 'considering', 'declined'], outcome_by: ['', 'trainer', 'auto_30d', 'auto_contract'], link_state: ['', 'linked', 'ambiguous', 'none'],
  scope: ['', 'excluded'],
  tag: ['', 'lp', 'hpb', 'other', 'referral', 'invite', 'counseling', 'not_trial'], channel: ['', 'lp', 'hpb', 'referral', 'manual', 'calendar', 'unknown'],
};

function rowShapeOk(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const ks = Object.keys(r).sort().join(',');
  //   ★設計120 の移り変わり：scope の無い行（古い GAS）は scope='' として受ける。余分な欄の付いた行は今まで通り丸ごと断る（I-TRI7）
  if (ks !== COLS_SORTED) {
    if (TRIAL_SCOPE_TRANSITION && ks === COLS_SORTED_NO_TAG) { r.tag = ''; r.channel = ''; }
    else if (TRIAL_SCOPE_TRANSITION && ks === COLS_SORTED_LEGACY) { r.scope = ''; r.tag = ''; r.channel = ''; }
    else return false;
  }
  for (const c of TRIAL_D1_COLS) {
    const v = r[c];
    if (INT_COLS.has(c)) { if (!(Number.isSafeInteger(v) || (v === null && NULLABLE.has(c)))) return false; }
    else if (typeof v !== 'string' || v.length > 200) return false;
  }
  if (!r.trial_id || r.trial_id.length > 200) return false;
  for (const k of Object.keys(ENUM)) if (k !== 'basis' && !ENUM[k].includes(r[k])) return false;
  return true;
}

export async function handleTrialRows(request, env) {
  if (request.method !== 'POST') return jres({ success: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  if (!env.SHARED_SECRET) return jres({ success: false, code: 'SECRET_NOT_SET' }, 503);
  if (!safeEqual(request.headers.get('X-Ingest-Secret') || '', env.SHARED_SECRET)) return jres({ success: false, code: 'FORBIDDEN' }, 403);
  const buf = await request.arrayBuffer();
  if (buf.byteLength > TRIAL_LIMITS.MAX_BYTES) return jres({ success: false, code: 'TOO_LARGE' }, 413);
  let b; try { b = JSON.parse(new TextDecoder().decode(buf)); } catch (_) { return jres({ success: false, code: 'BAD_JSON' }, 400); }
  const rows = b && Array.isArray(b.rows) ? b.rows : null;
  if (!rows || rows.length > TRIAL_LIMITS.MAX_ROWS) return jres({ success: false, code: 'BAD_ROWS' }, 400);
  for (const r of rows) if (!rowShapeOk(r)) return jres({ success: false, code: 'BAD_ROW' }, 400);
  //   ★表の形を先に確かめる（不完全な同名の表に書かない）
  const sc = await trialSchemaOk(env);
  if (!sc.ok) return jres({ success: false, code: 'SCHEMA_BAD' }, 503);
  const nowMs = Date.now();
  const good = rows.filter((r) => ENUM.basis.includes(r.basis));
  const badBasis = rows.length - good.length;
  const cols = [...TRIAL_D1_COLS, 'received_at'];
  const upd = TRIAL_D1_COLS.filter((c) => c !== 'trial_id').map((c) => `${c} = excluded.${c}`).concat(['received_at = excluded.received_at']).join(', ');
  const sql = `INSERT INTO trial_log (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
    ON CONFLICT(trial_id) DO UPDATE SET ${upd} WHERE excluded.rev > trial_log.rev`;
  const sts = good.map((r) => env.DB.prepare(sql).bind(...TRIAL_D1_COLS.map((c) => r[c]), nowMs));
  try { if (sts.length) await env.DB.batch(sts); } catch (_) { return jres({ success: false, code: 'DB_FAILED' }, 503); }
  const accepted = [];
  if (good.length) {
    const ids = good.map((r) => r.trial_id);
    const got = ((await env.DB.prepare(`SELECT trial_id, rev FROM trial_log WHERE trial_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()) || {}).results || [];
    const byId = new Map(got.map((x) => [x.trial_id, Number(x.rev)]));
    for (const r of good) if (byId.has(r.trial_id) && byId.get(r.trial_id) >= r.rev) accepted.push({ id: r.trial_id, rev: byId.get(r.trial_id) });
  }
  try { await env.KV.put(TRIAL_LIMITS.HB_KEY, String(nowMs), { expirationTtl: TRIAL_LIMITS.HB_TTL_S }); } catch (_) {}
  return jres({ success: true, accepted, badBasis });
}

async function heartbeat(env) { try { return Number((await env.KV.get(TRIAL_LIMITS.HB_KEY)) || 0) || 0; } catch (_) { return 0; } }

/** n_trial：今月と前月。担当か紹介者の行だけ（オーナーは全部）。数と固定の語だけ（氏名・電話は D1 に無い） */
async function nTrial({ env, who }) {
  const nowMs = Date.now();
  const sc = await trialSchemaOk(env);
  if (!sc.ok) return { state: 'checking' };
  const hb = await heartbeat(env);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM trial_log').first();
  if (!hb && !(cnt && Number(cnt.n) > 0)) return { state: 'none' };
  if (!hb || nowMs - hb > TRIAL_LIMITS.STALE_MS) return { state: 'stale', sentAt: hb || null };
  const cur = monthOf(nowMs), d = new Date(nowMs + 9 * 3600000); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  const prev = d.toISOString().slice(0, 7);
  const from = Date.parse(prev + '-01T00:00:00+09:00');
  const isOwner = who.role === 'owner', tid = String(who.trainerId || '');
  if (!isOwner && !tid) return { _error: 'NO_TRAINER', _status: 403 };
  const sel = 'SELECT trial_id, route, basis, start_at, trainer_id, referrer_id, source, attended, outcome, decline_reason, link_state, person_key, scope, tag FROM trial_log WHERE start_at >= ? AND repair <> \'rekeyed\'';   // 設計120：scope（対象外は数えず件数だけ）   // 設計121：鍵をそろえた古い行は数えない
  const res = isOwner ? await env.DB.prepare(sel).bind(from).all() : await env.DB.prepare(sel + ' AND (trainer_id = ? OR referrer_id = ?)').bind(from, tid, tid).all();
  const rows = (res && res.results) || [];
  return { state: 'ok', sentAt: hb, now: nowMs, scope: isOwner ? 'all' : 'mine', months: [trialNumbers(rows, cur, nowMs), trialNumbers(rows, prev, nowMs)] };
}
export const TRIAL_HANDLERS = { n_trial: nTrial };

/** 日次点検（/quota/status?trial=1）：表の形・心拍・行の数だけ */
export async function trialStatus(env, nowMs) {
  const sc = await trialSchemaOk(env);
  const hb = await heartbeat(env);
  let n = null;
  if (sc.ok) { const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM trial_log').first(); n = c ? Number(c.n) : 0; }
  return { ok: true, schemaOk: sc.ok, why: sc.ok ? '' : sc.why, rows: n, hbAgeMin: hb ? Math.floor((nowMs - hb) / 60000) : null };
}
