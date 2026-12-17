// 今日のまとめを公式 LINE に1通（設計111・2026-12-17 オーナー決定・Hevy 案4）
//
//   入口は k_addTraining の新しい書き込みだけ（karte.js の addTraining が応答の後に waitUntil で呼ぶ）。
//   ★1人1日1通：台帳 karte_summary_sends の主キー (customer_id, session_date)。行を取った1回だけが push する（I-SS2）
//   ★スイッチ：KARTE_SESSION_SUMMARY と MEMBER_KARTE_TRAINING が厳密に "on" のときだけ。off なら台帳にも LINE にも何もしない（I-SS3）
//   ★中身：本セットだけ（回数0・ドロップ・無理やり・重さ0 を使わない）・下がった数字・体の注意・社内メモ・セット／種目のメモを入れない（I-SS4）
//   ★回数：今月の回数・点・契約の残りのような減る数字は出さない。通算は節目の日だけ祝う一言（I-SS7・2026-12-17 オーナー決定）
//   ★失敗は必ず台帳に state と理由（静かに落とさない・I-SS6）。ログは固定の語だけ（文面・LINE ID・顧客ID を出さない）
import { memberTrainingOn, memberNotesOn } from './member-karte.js';
import { setNoteMemberNow } from './member-set-remark.js';
import { lineBodyStatusOk } from './line-body-status.js';
import { oneClosed } from './write-covers.js';

export const SUMMARY_BUILD = '2026-12-17b 設計111 改訂3 続けている回数をやめ、通算の節目（10・25・50・100、以後50ごと）だけ祝う一言（今月の回数・点を出さない）／2026-12-17a 今日のまとめ（自己ベスト・総挙上量とたとえ・前回からの伸び・続けている回数・お客様へ・次回・カルテへ）';
export const SUMMARY_URI = 'https://liff.line.me/2010827953-QgBQFzh9?tab=training';
export const SUMMARY_ALT = '今日のトレーニングのまとめが届きました';
const PUSH_URL = 'https://api.line.me/v2/bot/message/push';
export const SUMMARY_LIMITS = { PR_MAX: 3, UP_MAX: 3, TODO_MAX: 3, STALE_MS: 10 * 60 * 1000, KEEP_DAYS: 180, PUSH_TIMEOUT_MS: 10000 };

//   たとえの表（見本 session-summary-mock.html の ANIMALS・THINGS と同じ：[名前, 絵, 目安の重さ kg]）
export const LIKE_ANIMALS = [['ゴールデンレトリバー', '🐕', 30], ['ジャイアントパンダ', '🐼', 100], ['ライオン', '🦁', 190], ['ホッキョクグマ', '🐻‍❄️', 450], ['ウマ', '🐎', 500], ['ウシ', '🐄', 700], ['キリン', '🦒', 1000], ['カバ', '🦛', 1500], ['サイ', '🦏', 2300], ['シャチ', '🐋', 4500], ['アフリカゾウ', '🐘', 5000], ['ミンククジラ', '🐋', 8000], ['ザトウクジラ', '🐳', 30000]];
export const LIKE_THINGS = [['冷蔵庫', '🧊', 100], ['グランドピアノ', '🎹', 350], ['軽自動車', '🚙', 850], ['乗用車', '🚗', 1500], ['ワゴン車', '🚐', 2500], ['路線バス', '🚌', 10000]];

//   会員ページの配色（line-body.js の MA_C と同じネイビー）＋見本の金・緑
const C = { navy: '#243b66', pale: '#edf2fb', border: '#dde3ea', line: '#e7ebf0', ink: '#1c2321', sub: '#5b6661',
  gold: '#f6efe0', up: '#2e7d4f', upPale: '#e7f6ec', white: '#FFFFFF' };

export function summaryOn(env) { return String((env && env.KARTE_SESSION_SUMMARY) || '') === 'on'; }
/** 画面に切り替えを出してよいか（k_training の頭の sessionSummary） */
export function summaryReady(env) { return summaryOn(env) && memberTrainingOn(env); }
/** たとえの種類（設定はここ1か所：wrangler.toml の KARTE_SUMMARY_LIKE。animal／thing／both・ほかは animal） */
export function likeKind(env) {
  const v = String((env && env.KARTE_SUMMARY_LIKE) || '');
  return v === 'thing' || v === 'both' ? v : 'animal';
}
/** お客様への文（お客様へ・次回までに）を出してよいか：MEMBER_KARTE_NOTES が on かつ MEMBER_SET_NOTE_SINCE が有効で以後（設計111 改訂1） */
export function memberTextOk(env, nowMs) { return memberNotesOn(env) && setNoteMemberNow(env, nowMs); }

export function jstDay(ms) { return new Date(ms + 9 * 3600000).toISOString().slice(0, 10); }
export function fmtKg(v) {
  const n = Number(v);
  const r = Math.round(n * 100) / 100;
  return r.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
const WD = ['日', '月', '火', '水', '木', '金', '土'];
export function mdw(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd));
  if (!m) return String(ymd);
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return Number(m[2]) + '月' + Number(m[3]) + '日（' + WD[dt.getUTCDay()] + '）';
}
function hhmm(ms) { const d = new Date(ms + 9 * 3600000); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); }

/** 通算の節目（10・25・50・100、以後 50 ごと）なら その数、節目でなければ null（I-SS7） */
export function milestoneOf(total) {
  const n = Number(total);
  if (!Number.isInteger(n) || n < 10) return null;
  if (n === 10 || n === 25 || n === 50 || n === 100) return n;
  return n > 100 && n % 50 === 0 ? n : null;
}

/** 総挙上量以下で一番重いもの。無ければ null。{name, em, w, n} */
export function pickLike(list, vol) {
  let c = null;
  for (const x of list) if (x[2] <= vol) c = x;
  return c ? { name: c[0], em: c[1], w: c[2], n: vol / c[2] } : null;
}
export function likeText(x, unit) {
  const verb = unit === '頭' ? '持ち上げました！' : '動かしました！';
  if (x.n < 1.15) return '今日は ' + x.name + ' を' + verb;
  const r = Math.round(x.n * 10) / 10;
  return '今日は ' + x.name + ' 約' + (r % 1 === 0 ? r.toFixed(0) : String(r)) + unit + '分を' + verb;
}

/** 1つの種目のセットの最高（重さ→回数）。重さ0・無理やりは入れない。無ければ null */
export function topSet(sets) {
  let b = null;
  for (const s of sets) {
    const w = Number(s.w), r = Number(s.r);
    if (s.forced || !(w > 0) || !(r >= 1)) continue;
    if (!b || w > b.w || (w === b.w && r > b.r)) b = { w, r };
  }
  return b;
}
function better(a, b) { return a.w > b.w || (a.w === b.w && a.r > b.r); }

/**
 * 中身を組む（純関数）。in = {
 *   date, exercises:[名前（ord 順）], sets:[{ex, w, r, forced}]（この回の本セット）,
 *   bestPrev: {種目: {w, r}}（他の生きた回の最高・重さ>0・forced 除く）, lastPrev: {種目: {w, r}}（直前の回の最高）,
 *   total（記録の通算・節目の判定だけに使う）, member:{message, todo[]}|null, next:{startAt, trainer}|null, like:'animal'|'thing'|'both' }
 */
export function buildSummary(inp) {
  const byEx = new Map();
  for (const s of inp.sets) { if (!byEx.has(s.ex)) byEx.set(s.ex, []); byEx.get(s.ex).push(s); }
  const order = [];
  for (const e of inp.exercises) if (!order.includes(e)) order.push(e);
  for (const e of byEx.keys()) if (!order.includes(e)) order.push(e);
  const prs = [], ups = [];
  for (const ex of order) {
    const t = topSet(byEx.get(ex) || []);
    if (!t) continue;
    const pb = inp.bestPrev[ex];
    if (pb && better(t, pb)) { if (prs.length < SUMMARY_LIMITS.PR_MAX) prs.push({ ex, w: t.w, r: t.r, pw: pb.w, pr: pb.r }); continue; }
    const lp = inp.lastPrev[ex];
    if (lp && better(t, lp) && ups.length < SUMMARY_LIMITS.UP_MAX) ups.push({ ex, w: t.w, r: t.r, pw: lp.w, pr: lp.r });
  }
  let vol = 0;
  for (const s of inp.sets) { const w = Number(s.w), r = Number(s.r); if (!s.forced && w > 0 && r >= 1) vol += w * r; }
  vol = Math.round(vol);
  const likes = [];
  if (vol > 0) {
    if (inp.like !== 'thing') { const x = pickLike(LIKE_ANIMALS, vol); if (x) likes.push({ ...x, unit: '頭' }); }
    if (inp.like === 'thing' || inp.like === 'both') { const x = pickLike(LIKE_THINGS, vol); if (x) likes.push({ ...x, unit: '台' }); }
  }
  return {
    date: inp.date, prs, ups, vol, likes,
    nEx: order.length, nSets: inp.sets.length,
    milestone: milestoneOf(inp.total),
    member: inp.member, next: inp.next,
  };
}

/** 伸びの1行の右側（下がった数字を書かない） */
export function upText(u) {
  if (u.w > u.pw) {
    const d = '＋' + fmtKg(u.w - u.pw) + 'kg';
    return u.r >= u.pr
      ? { from: fmtKg(u.pw) + 'kg × ' + u.pr, to: fmtKg(u.w) + 'kg × ' + u.r, d }
      : { from: fmtKg(u.pw) + 'kg', to: fmtKg(u.w) + 'kg', d };
  }
  return { from: fmtKg(u.pw) + 'kg × ' + u.pr, to: fmtKg(u.w) + 'kg × ' + u.r, d: '＋' + (u.r - u.pr) + '回' };
}

const T = (text, o) => ({ type: 'text', text: String(text), wrap: true, ...(o || {}) });
const box = (layout, contents, o) => ({ type: 'box', layout, contents, ...(o || {}) });
const lab = (t) => T(t, { size: 'xxs', color: C.sub });
const sep = () => ({ type: 'separator', color: C.line });

/** Flex の1通（bubble 1つ）。altText は中身を入れない固定の文 */
export function buildFlex(s) {
  const body = [];
  if (s.prs.length) {
    body.push(box('vertical', s.prs.map((p) => box('horizontal', [
      T('🏆', { flex: 0, size: 'xl' }),
      box('vertical', [
        T('自己ベスト更新：' + p.ex + ' ' + fmtKg(p.w) + 'kg × ' + p.r + '回', { size: 'sm', weight: 'bold', color: C.ink }),
        T('これまでの最高 ' + fmtKg(p.pw) + 'kg × ' + p.pr + '回', { size: 'xs', color: C.sub }),
      ], { flex: 1, margin: 'md' }),
    ], { margin: 'sm' })), { paddingAll: '14px', backgroundColor: C.gold }));
  }
  const vb = [];
  if (s.vol > 0) {
    vb.push(lab('今日、持ち上げた重さの合計'));
    vb.push(box('baseline', [T(fmtKg(s.vol), { flex: 0, size: '3xl', weight: 'bold', color: C.ink }), T('kg', { flex: 0, size: 'sm', color: C.sub, margin: 'sm' })]));
    for (const x of s.likes) {
      vb.push(box('horizontal', [
        T(x.em, { flex: 0, size: '3xl' }),
        box('vertical', [T(likeText(x, x.unit), { size: 'sm', weight: 'bold', color: C.ink }), T(x.name + 'は約' + fmtKg(x.w) + 'kg', { size: 'xxs', color: C.sub })], { flex: 1, margin: 'md', justifyContent: 'center' }),
      ], { margin: 'md', paddingAll: '10px', backgroundColor: C.pale, cornerRadius: '12px' }));
    }
  }
  vb.push(box('horizontal', [
    box('vertical', [T(String(s.nEx), { size: 'lg', weight: 'bold', align: 'center', color: C.ink }), T('種目', { size: 'xxs', align: 'center', color: C.sub })]),
    box('vertical', [T(String(s.nSets), { size: 'lg', weight: 'bold', align: 'center', color: C.ink }), T('セット', { size: 'xxs', align: 'center', color: C.sub })]),
  ], { margin: 'md' }));
  body.push(box('vertical', vb, { paddingAll: '14px' }));
  if (s.ups.length) {
    body.push(sep());
    body.push(box('vertical', [lab('前回からの伸び')].concat(s.ups.map((u) => {
      const t = upText(u);
      return box('vertical', [
        T(u.ex, { size: 'sm', color: C.ink }),
        box('horizontal', [T(t.from + ' → ' + t.to, { size: 'sm', color: C.ink, flex: 1 }), T(t.d, { flex: 0, size: 'xs', weight: 'bold', color: C.up })]),
      ], { margin: 'sm' });
    })), { paddingAll: '14px' }));
  }
  //   通算の節目の日だけ祝う一言（今月の回数・点・節目でない日の回数は出さない・I-SS7）
  if (s.milestone) {
    body.push(sep());
    body.push(box('horizontal', [
      T('🎉', { flex: 0, size: 'xl' }),
      T('通算 ' + s.milestone + ' 回目です！', { flex: 1, size: 'md', weight: 'bold', color: C.ink, margin: 'md', gravity: 'center' }),
    ], { paddingAll: '14px' }));
  }
  if (s.member && s.member.message) {
    body.push(sep());
    body.push(box('vertical', [lab('トレーナーから'), box('vertical', [T(s.member.message, { size: 'sm', color: C.ink })], { margin: 'sm', paddingAll: '10px', backgroundColor: C.pale, cornerRadius: '10px' })], { paddingAll: '14px' }));
  }
  const todo = (s.member && s.member.todo) || [];
  if (s.next || todo.length) {
    const nb = [lab('次回')];
    if (s.next) nb.push(T(mdw(jstDay(s.next.startAt)) + ' ' + hhmm(s.next.startAt) + '〜' + (s.next.trainer ? '　担当 ' + s.next.trainer : ''), { size: 'sm', color: C.ink }));
    if (todo.length) nb.push(T('次回までに：' + todo.join('／'), { size: 'sm', color: C.ink, margin: 'sm' }));
    body.push(sep());
    body.push(box('vertical', nb, { paddingAll: '14px' }));
  }
  return {
    type: 'flex', altText: SUMMARY_ALT,
    contents: {
      type: 'bubble', size: 'mega',
      header: box('vertical', [T(mdw(s.date) + 'のトレーニング', { size: 'xs', color: '#FFFFFFCC' }), T('今日もおつかれさまでした！', { size: 'lg', weight: 'bold', color: C.white })], { backgroundColor: C.navy, paddingAll: '14px' }),
      body: box('vertical', body, { paddingAll: '0px' }),
      footer: box('vertical', [{ type: 'button', style: 'primary', color: C.navy, height: 'md', action: { type: 'uri', label: 'カルテで今日の記録を見る', uri: SUMMARY_URI } }], { paddingAll: '12px' }),
    },
  };
}

// ================================================================ D1 から材料を読む
const rows = (r) => (r && Array.isArray(r.results) ? r.results : []);

/** この回の材料を読む。回が消えていれば null */
export async function collectSummary(env, cid, sid, nowMs) {
  const db = env.DB;
  const ses = await db.prepare(`SELECT session_id, session_date, created_at FROM karte_tr_sessions WHERE session_id = ? AND customer_id = ? AND deleted_at IS NULL`).bind(sid, cid).first();
  if (!ses) return null;
  const date = String(ses.session_date), created = Number(ses.created_at);
  const exs = rows(await db.prepare(`SELECT exercise FROM karte_tr_exercises WHERE session_id = ? ORDER BY ord`).bind(sid).all()).map((x) => String(x.exercise));
  const sets = rows(await db.prepare(
    `SELECT t.exercise AS ex, t.weight_kg AS w, t.reps AS r, e.forced AS forced FROM karte_tr_sets t LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
      WHERE t.session_id = ? ORDER BY t.set_id`).bind(sid).all()).map((x) => ({ ex: String(x.ex), w: Number(x.w), r: Number(x.r), forced: x.forced === 1 }));
  const names = [...new Set(sets.map((s) => s.ex))];
  const bestPrev = {}, lastPrev = {};
  if (names.length) {
    const ph = names.map(() => '?').join(',');
    //   他の生きた回の最高（重さ>0・無理やりを除く・この回を除く・この回より後の日付を除く）
    const prior = `s.customer_id = ? AND s.deleted_at IS NULL AND s.session_id <> ? AND (s.session_date < ? OR (s.session_date = ? AND (s.created_at < ? OR (s.created_at = ? AND s.session_id < ?))))`;
    const pb = rows(await db.prepare(
      `SELECT t.exercise AS ex, t.weight_kg AS w, t.reps AS r FROM karte_tr_sets t JOIN karte_tr_sessions s ON s.session_id = t.session_id
         LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
        WHERE ${prior} AND e.forced IS NULL AND t.weight_kg > 0 AND t.exercise IN (${ph})`).bind(cid, sid, date, date, created, created, sid, ...names).all());
    for (const x of pb) { const c = { w: Number(x.w), r: Number(x.r) }; const o = bestPrev[x.ex]; if (!o || better(c, o)) bestPrev[x.ex] = c; }
    //   直前の回（その種目の重さ>0 の本セットがある回のうち、日付→作った時刻→ID が一番新しい回）の最高
    const lp = rows(await db.prepare(
      `SELECT t.exercise AS ex, t.weight_kg AS w, t.reps AS r, s.session_date AS d, s.created_at AS c, s.session_id AS sid FROM karte_tr_sets t JOIN karte_tr_sessions s ON s.session_id = t.session_id
         LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
        WHERE ${prior} AND e.forced IS NULL AND t.weight_kg > 0 AND t.exercise IN (${ph})`).bind(cid, sid, date, date, created, created, sid, ...names).all());
    const latest = {};
    for (const x of lp) {
      const k = [String(x.d), String(x.c).padStart(16, '0'), String(x.sid)].join('|');
      if (!latest[x.ex] || k > latest[x.ex]) latest[x.ex] = k;
    }
    for (const x of lp) {
      const k = [String(x.d), String(x.c).padStart(16, '0'), String(x.sid)].join('|');
      if (k !== latest[x.ex]) continue;
      const c = { w: Number(x.w), r: Number(x.r) }; const o = lastPrev[x.ex]; if (!o || better(c, o)) lastPrev[x.ex] = c;
    }
  }
  //   通算（記録の生きた回の日の数・その日まで）。節目の判定だけに使う（I-SS7）
  const cnt = await db.prepare(
    `SELECT COUNT(DISTINCT session_date) AS total FROM karte_tr_sessions WHERE customer_id = ? AND deleted_at IS NULL AND session_date <= ?`).bind(cid, date).first();
  let member = null;
  if (memberTextOk(env, nowMs)) {
    const mn = await db.prepare(`SELECT message, todo_json FROM karte_member_notes WHERE session_id = ? AND customer_id = ? AND deleted_at IS NULL`).bind(sid, cid).first();
    if (mn) {
      let todo = [];
      try { const t = mn.todo_json ? JSON.parse(mn.todo_json) : []; if (Array.isArray(t)) todo = t.filter((x) => typeof x === 'string' && x.trim()).slice(0, SUMMARY_LIMITS.TODO_MAX); } catch (_) { todo = []; }
      const message = typeof mn.message === 'string' && mn.message.trim() ? mn.message.trim() : null;
      if (message || todo.length) member = { message, todo };
    }
  }
  //   次回：会員ホームと同じ読み・★写しが書き込みの印を含まなければ出さない（I79・I-SS5）。読めなければ出さない
  let next = null;
  try {
    const nr = await db.prepare(
      `SELECT r.start_at AS s, (SELECT name FROM trainers WHERE trainer_id = r.trainer_id) AS tn FROM reservations r
        WHERE r.customer_id = ? AND r.start_at >= ? AND r.status = 'booked' ORDER BY r.start_at LIMIT 1`).bind(cid, nowMs).first();
    if (nr && Number(nr.s) > 0 && !(await oneClosed(env, cid, 'resv'))) next = { startAt: Number(nr.s), trainer: nr.tn ? String(nr.tn) : '' };
  } catch (_) { next = null; }
  return {
    date, sessionCreated: created,
    input: { date, exercises: exs, sets, bestPrev, lastPrev, total: Number((cnt && cnt.total) || 0), member, next, like: likeKind(env) },
  };
}

// ================================================================ 台帳と送る
async function mark(env, cid, date, state, reason, http, now) {
  try {
    await env.DB.prepare(`UPDATE karte_summary_sends SET state = ?, reason = ?, http = ?, updated_at = ? WHERE customer_id = ? AND session_date = ? AND state = 'sending'`)
      .bind(state, reason, http, now, cid, date).run();
  } catch (_) { try { console.error('summary MARK_FAIL'); } catch (__) {} }
}
async function claim(env, a, state, reason, now) {
  const r = await env.DB.prepare(
    `INSERT INTO karte_summary_sends (customer_id, session_date, session_id, trainer_id, state, reason, http, retry_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?) ON CONFLICT(customer_id, session_date) DO NOTHING`)
    .bind(a.cid, a.date, a.sid, a.tid || null, state, reason, state === 'sending' ? crypto.randomUUID() : null, now, now).run();
  return Number((r && r.meta && r.meta.changes) || 0) === 1;
}

//   検査が fetch と時計を差し替える口
export const _sumDeps = { fetch: (...a) => fetch(...a), now: () => Date.now() };

async function pushOnce(env, to, msg, key) {
  try {
    const res = await _sumDeps.fetch(PUSH_URL, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN, 'X-Line-Retry-Key': key },
      body: JSON.stringify({ to, messages: [msg] }), signal: AbortSignal.timeout(SUMMARY_LIMITS.PUSH_TIMEOUT_MS) });
    return res.status;
  } catch (_) { return 0; }
}

/**
 * 送る（k_addTraining の応答の後・waitUntil）。a = { cid, sid, tid, date, notify }（notify: true／false／undefined＝古い画面）
 *   返り値は検査のための結果の語（本番では使わない）
 */
export async function sendSessionSummary(env, a) {
  if (!summaryOn(env) || !memberTrainingOn(env)) return 'off';   // I-SS3：何もしない
  const now = _sumDeps.now();
  const skip0 = a.notify === undefined ? 'old_client' : a.notify !== true ? 'trainer_off' : a.date !== jstDay(now) ? 'not_today' : null;
  let got;
  try { got = await claim(env, a, skip0 ? 'skipped' : 'sending', skip0, now); }
  catch (_) { try { console.error('summary CLAIM_FAIL'); } catch (__) {} return 'claim_fail'; }
  if (!got) return 'dup';
  if (skip0) return skip0;
  const fin = async (state, reason, http) => { await mark(env, a.cid, a.date, state, reason, http, _sumDeps.now()); return reason || state; };
  try {
    const cust = await env.DB.prepare(`SELECT COALESCE(line_user_id, '') AS u, contract_status AS cs FROM customers WHERE customer_id = ?`).bind(a.cid).first();
    const to = cust ? String(cust.u || '') : '';
    if (!to) return fin('skipped', 'no_line', null);
    if (!lineBodyStatusOk(cust.cs)) return fin('skipped', 'status', null);
    //   ★customers.line_user_id は UNIQUE（schema）＝同じ LINE ID の会員は1行だけ（統合の途中で2人に届くことはない）
    if (!env.LINE_CHANNEL_ACCESS_TOKEN) return fin('skipped', 'no_token', null);
    let col;
    try { col = await collectSummary(env, a.cid, a.sid, now); } catch (_) { return fin('failed', 'read', null); }
    if (!col) return fin('skipped', 'gone', null);
    if (!col.input.sets.length) return fin('skipped', 'empty', null);
    const msg = buildFlex(buildSummary(col.input));
    //   ★送る直前にもう一度、回が生きているか（直す画面の置き換え・削除の後に古い数字を送らない）・宛先と契約の状態が変わっていないか（統合・退会・付け替え・関門② 重2）
    const live = await env.DB.prepare(`SELECT 1 AS x FROM karte_tr_sessions WHERE session_id = ? AND deleted_at IS NULL`).bind(a.sid).first();
    if (!live) return fin('skipped', 'gone', null);
    const c2 = await env.DB.prepare(`SELECT COALESCE(line_user_id, '') AS u, contract_status AS cs FROM customers WHERE customer_id = ?`).bind(a.cid).first();
    if (!c2 || String(c2.u || '') !== to || !lineBodyStatusOk(c2.cs)) return fin('skipped', 'changed', null);
    const kr = await env.DB.prepare(`SELECT retry_key AS k FROM karte_summary_sends WHERE customer_id = ? AND session_date = ?`).bind(a.cid, a.date).first();
    const key = String((kr && kr.k) || '');
    let code = await pushOnce(env, to, msg, key);
    if (code === 0 || code >= 500) code = await pushOnce(env, to, msg, key);   // 同じ鍵で1回だけ（LINE が2回目を 409 で断る）
    if (code === 200 || code === 409) return fin('sent', null, code);
    return fin('failed', 'http', code);
  } catch (_) {
    try { console.error('summary SEND_ERROR'); } catch (__) {}
    return fin('failed', 'error', null);
  }
}

/** 日次点検の口（/quota/status?summary=1）：直近3日の state×reason の数。読むときに 10分超の sending を lost・180日より古い行を消す */
export async function summaryStatus(env, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  try {
    await env.DB.prepare(`UPDATE karte_summary_sends SET state = 'lost', reason = 'stale', updated_at = ? WHERE state = 'sending' AND updated_at < ?`).bind(now, now - SUMMARY_LIMITS.STALE_MS).run();
    await env.DB.prepare(`DELETE FROM karte_summary_sends WHERE created_at < ?`).bind(now - SUMMARY_LIMITS.KEEP_DAYS * 86400000).run();
  } catch (_) {}
  const from = jstDay(now - 2 * 86400000);
  const r = rows(await env.DB.prepare(
    `SELECT strftime('%Y-%m-%d', (created_at + 32400000) / 1000, 'unixepoch') AS day, state, COALESCE(reason, '') AS reason, COUNT(*) AS n
       FROM karte_summary_sends GROUP BY day, state, reason HAVING day >= ? ORDER BY day, state, reason`).bind(from).all());
  const days = {};
  for (const x of r) { const k = x.state + (x.reason ? ':' + x.reason : ''); (days[x.day] = days[x.day] || {})[k] = Number(x.n); }
  return { ok: true, on: summaryOn(env), ready: summaryReady(env), days };
}
