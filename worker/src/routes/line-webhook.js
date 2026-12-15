// 公式 LINE の webhook（受け口）を Worker で受ける（設計72・2026-11-29）
//
//   POST /line/webhook … LINE から。署名（X-Line-Signature）で確かめる
//   POST /line/testers … GAS から（合言葉）。体重を Worker が処理するテスターの customer_id を丸ごと入れ替える
//   runLineCron        … 5分ごとの見回り（止まった受付の数え・掃除・心拍・オーナーへの警報）
//   lineWhStatus       … 状態の口（/quota/status?linewh=1・数と真偽値と分単位の時刻だけ）
//
//   ★オーナー以外に反映しない（2026-11-29 オーナー指示「絶対オーナー以外に反映されないように」）
//     ・Worker が自分で処理するのは「要求の全イベントが、テスター名簿 かつ LINE_BODY_WORKER_ONLY（customer_id のハッシュ1つ）に
//       一致する人の体重のイベント」のときだけ。どちらかが読めない・空・形が不正なら全員を GAS へ
//     ・それ以外の要求は、受け取った本文のバイト列をそのまま・応答の前に GAS へ転送し、GAS の結果で応答する
//       （GAS が success:true → 200／それ以外 → 500＝LINE の再送に任せる。今の LINE→GAS 直結と同じ意味）。
//       Worker は返信も push もしない・本文を D1 に置かない
//   ★署名が通るまで D1 に触れない（I-LW1）。鍵・トークン・GAS の URL・LINE ID・本文・体重の値を console・応答・D1 の新しい表に出さない（I-LW8）

import { bodyWrite, bodyLive } from './body.js';
import { requireSecret } from './quota.js';
import { CUSTOMER_ID_RE } from '../lib/write-covers.js';
import * as LB from '../lib/line-body.js';
import { readTargetWeight } from '../lib/member-karte.js';
import { lineMac } from '../lib/line-mac.js';
import { lineBodyStatusOk } from '../lib/line-body-status.js';
import { runReassignCron } from './body-reassign.js';

export const LINE_WH_BUILD = '2026-12-15c 体重を会員登録済みの全員へ（退会・統合済みだけ断る）／2026-12-02b 体脂肪率のカード・問いの間の数字を体重にしない（askfat で待ち f・体重の記録の後は待ち a）／2026-12-01a 設計72 段C 会員全員（LINE_BODY_WORKER_SCOPE=members・書く瞬間の見張り・待ちの規則・edge=members・処理落ちの知らせ・統合の付け替え）／2026-11-29b 段A オーナーだけ';

const MAX_BYTES = 1024 * 1024;
const LINE_API = 'https://api.line.me/v2/bot/message';
const FWD_TIMEOUT_MS = 12000;      // 転送1回の打ち切り
const RETRY_GAP_MS = 2000;
const LOST_MS = 2 * 60 * 1000;     // open／processing のまま2分＝止まった（waitUntil は30秒で終わる）
const ALERT_LEASE_MS = 60000;
const ALERT_GAP_MS = 6 * 3600 * 1000;
const ALERT_DAY_MAX = 4;
const AWAIT_SEC = 300;
const ONCE_W_SEC = 90, ONCE_ASKFAT_SEC = 20;
const MAX_RESOLVE = 50;
const TESTERS_MAX = 50;
const DAY_MS = 24 * 3600 * 1000;
const EV_TTL_MS = DAY_MS;              // 処理落ちの知らせの印（ev:）は24時間（§29）
const EV_SENDING_STALE_MS = 10 * 60 * 1000;
const EV_TRY_MAX = 3;
const LOST_NOTIFY_MAX = 20;
export const LOST_NOTIFY_TEXT = '体重の記録ができませんでした。お手数ですが、もう一度送ってください。';
export const ONLY_SALT = 'tokowaka-line-body-only-v1:';
//   時刻の鍵（n に ms を入れ、大きい方を残す）
const TIME_KEYS = new Set(['last_recv_at', 'cron_last_at']);

//   検査が時計と待ちを差し替えるための口（本番では使わない）
export const _deps = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

const S = (sql, ...args) => ({ sql, args });
const enc = (s) => new TextEncoder().encode(s);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rowsOf = (r) => (r && Array.isArray(r.results) ? r.results : []);
const changesOf = (r) => Number((r && r.meta && r.meta.changes) || 0);
const isNewRow = (r) => (r && Array.isArray(r.results) ? r.results.length > 0 : changesOf(r) > 0);
async function batch(env, stmts) { return stmts.length ? env.DB.batch(stmts.map((x) => env.DB.prepare(x.sql).bind(...x.args))) : []; }
function warn(word) { try { console.warn('line_wh ' + word); } catch (_) {} }
function err(word) { try { console.error('line_wh ' + word); } catch (_) {} }

export function bodyWorkerOn(env) { return String((env && env.LINE_BODY_WORKER) || '') === 'on'; }
//   設計72 段C：会員全員（customers の LINE ID が1行に当たり contract_status が「退会」「統合済み」でない・2026-12-15）。★厳密に "members" のときだけ。それ以外は段A（オーナーだけ）
export function scopeMembers(env) { return String((env && env.LINE_BODY_WORKER_SCOPE) || '') === 'members'; }
function hasToken(env) { return !!(env && env.LINE_CHANNEL_ACCESS_TOKEN); }
//   ★Worker が処理してよい1人（オーナー）：SHA-256(ONLY_SALT + customer_id) の小文字16進64桁。形が違えば ''（＝誰も処理しない）
export function onlyHash(env) {
  const v = String((env && env.LINE_BODY_WORKER_ONLY) || '');
  return /^[0-9a-f]{64}$/.test(v) ? v : '';
}
export async function cidHash(cid) { return hex(await crypto.subtle.digest('SHA-256', enc(ONLY_SALT + String(cid)))); }

// ================================================================ 署名
export async function verifyLineSignature(secret, buf, sigB64) {
  if (!secret || !sigB64 || typeof sigB64 !== 'string') return false;
  let sig;
  try { sig = Uint8Array.from(atob(sigB64.trim()), (c) => c.charCodeAt(0)); } catch (_) { return false; }
  if (sig.length !== 32) return false;
  const key = await crypto.subtle.importKey('raw', enc(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  //   subtle.verify は定数時間で比べる
  return crypto.subtle.verify('HMAC', key, sig, buf);
}

//   二度押しの鍵の HMAC の鍵 K（§6-3）：LINE_CHANNEL_SECRET から HKDF-SHA256（salt＝空・info＝line-body-once-v1・32バイト）
async function onceKey(env) {
  const base = await crypto.subtle.importKey('raw', enc(String(env.LINE_CHANNEL_SECRET)), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc('line-body-once-v1') }, base, 256);
  return crypto.subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
export async function onceStateKey(env, cid, gasKey) {
  const mac = await crypto.subtle.sign('HMAC', await onceKey(env), enc(String(gasKey)));
  return 'once:' + cid + ':' + hex(mac).slice(0, 32);
}

// ================================================================ GAS の URL と転送（本文のバイト列をそのまま）
export function gasUrl(env) {
  const u = String((env && env.GAS_WEBHOOK_URL) || '');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec\?/.test(u)) return '';
  if (!/[?&]type=webhook(&|$)/.test(u) || !/[?&]whToken=[^&]+/.test(u)) return '';
  return u;
}

async function postGas(url, buf, headers, timeoutMs) {
  try {
    const res = await fetch(url, { method: 'POST', redirect: 'follow', headers, body: buf, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200) return { ok: false, key: 'fwd_http' };
    let j = null;
    try { j = JSON.parse(await res.text()); } catch (_) { return { ok: false, key: 'fwd_http' }; }
    return j && j.success === true ? { ok: true, key: 'fwd_ok' } : { ok: false, key: 'fwd_gas_false' };
  } catch (e) {
    const n = e && e.name;
    return { ok: false, key: n === 'TimeoutError' || n === 'AbortError' ? 'fwd_timeout' : 'fwd_http' };
  }
}

//   受け取った本文（ArrayBuffer）を1バイトも変えずに GAS へ。Content-Type と X-Line-Signature も LINE から来たまま付ける
//   1回12秒・打ち切り以外の失敗で、経過が12秒未満なら2秒あけて1回だけ送り直す（GAS の処理はどれも二度届いて害が無い・関門② 再審）
export async function forwardRaw(env, buf, inHeaders, opts) {
  const base = gasUrl(env);
  //   ★段C：会員全員のときは、すべての転送に edge=members を付ける＝GAS はその要求の meal-ai（体重）を呼ばない（I-LW12）
  const url = base && opts && opts.edge ? base + '&edge=members' : base;
  if (!url) return { ok: false, key: 'fwd_unconfigured', tries: 0 };
  //   ★ヘッダも LINE から来たものだけを付ける（無いものを補わない・関門② 中1）
  const headers = {};
  const ct = inHeaders.get('Content-Type');
  if (ct) headers['Content-Type'] = ct;
  const sig = inHeaders.get('X-Line-Signature');
  if (sig) headers['X-Line-Signature'] = sig;
  const t0 = _deps.now();
  const r = await postGas(url, buf, headers, FWD_TIMEOUT_MS);
  if (r.ok || r.key === 'fwd_timeout' || _deps.now() - t0 >= FWD_TIMEOUT_MS) return { ...r, tries: 1 };
  await _deps.sleep(RETRY_GAP_MS);
  return { ...(await postGas(url, buf, headers, FWD_TIMEOUT_MS)), tries: 2 };
}

// ================================================================ LINE の API（reply・push）
async function lineApi(env, path, payload) {
  try {
    const res = await fetch(LINE_API + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
    return res.status;
  } catch (_) { return 0; }
}
//   5xx・通信の失敗だけ同じ token で1回送り直す（400 は token の失効＝送り直さない・§6-6）
async function replyLine(env, replyToken, messages) {
  if (!replyToken || !hasToken(env)) return false;
  let s = await lineApi(env, '/reply', { replyToken, messages });
  if (s === 200) return true;
  if (s === 0 || s >= 500) s = await lineApi(env, '/reply', { replyToken, messages });
  return s === 200;
}

// ================================================================ 数え（1回の要求の分を足して1つの batch）
class Stats {
  constructor(now) { this.day = LB.jstToday(now); this.m = new Map(); }
  add(k, n = 1) { if (n) this.m.set(k, (this.m.get(k) || 0) + n); }
  max(k, v) { this.m.set(k, Math.max(this.m.get(k) || 0, v)); }
  async flush(env) {
    const stmts = [];
    for (const [k, n] of this.m) {
      stmts.push(TIME_KEYS.has(k)
        ? S(`INSERT INTO line_wh_stat (day, key, n) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET n = MAX(line_wh_stat.n, excluded.n)`, this.day, k, n)
        : S(`INSERT INTO line_wh_stat (day, key, n) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET n = line_wh_stat.n + excluded.n`, this.day, k, n));
    }
    try { await batch(env, stmts); } catch (_) { err('stat_fail'); }
  }
}

// ================================================================ 計測（GAS の maPerfStart_／maMark_／maPerfEnd_ と同じ印）
class Perf {
  constructor(tag, ev) {
    this.t0 = _deps.now(); this.tag = tag; this.marks = [tag];
    const ts = ev && ev.timestamp ? Number(ev.timestamp) : 0;
    this.start = ts > 0 ? this.t0 - ts : null;
    if (ts > 0) this.marks.push('起動まで:' + this.start);
  }
  mark(label) { this.marks.push(label + ':' + (_deps.now() - this.t0)); }
  async save(env, replyOk) {
    const total = _deps.now() - this.t0;
    const marks = this.marks.join('  ') + '  [コード内 合計:' + total + ']';
    try {
      await env.DB.prepare(`INSERT INTO line_perf_log (at, tag, start_ms, marks, total_ms, reply_ok, build) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(_deps.now(), this.tag, this.start, marks, total, replyOk == null ? null : (replyOk ? 1 : 0), LINE_WH_BUILD).run();
    } catch (_) {}
  }
}

// ================================================================ 振り分け（§4）
//   返り値：'worker'｜'fwd'。follow・vac=* はいつも 'fwd'（本文そのまま同期転送）
//   小数か kg・キロ付きの数字だけ「待ちなしでも体重」（「30」は取らない・決定0230・§23-2）
export function looksIntentional(text) {
  const t = String(text || '').replace(/[０-９．，]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/,/g, '.').replace(/\s/g, '');
  return /\.\d/.test(t) || /(kg|ｷﾛ|キロ)$/i.test(t);
}
//   段C の振り分け（§23-2 の表）。返り値 { route, writes }（writes＝bodyWrite を呼ぶ経路＝処理落ちの知らせの印を置く）
export function classifyMember(ev, w) {
  const t = ev && ev.type;
  if (!w) return { route: 'fwd', writes: false };
  if (t === 'postback') {
    const d = String((ev.postback && ev.postback.data) || '');
    if (d.indexOf('ma=') !== 0) return { route: 'fwd', writes: false };
    return { route: 'worker', writes: /(^|&)ma=(w|f)(&|$)/.test(d) };
  }
  if (t === 'message' && ev.message && ev.message.type === 'text') {
    const text = String(ev.message.text || '').trim();
    if (LB.MA_TRIGGER.test(text)) return { route: 'worker', writes: false };
    if (w.aw === 'w') return LB.maParseWeight_(text) !== null ? { route: 'worker', writes: true } : { route: 'fwd', writes: false };
    if (w.aw === 'f') return LB.maParsePercent_(text) !== null ? { route: 'worker', writes: true } : { route: 'fwd', writes: false };
    //   待ち a（体重を記録し「体脂肪率も記録しますか？」を出した後）：体脂肪率にも読める数字は体重にしない（判定できない＝書かない・2026-12-02）
    if (w.aw === 'a' && LB.maParsePercent_(text) !== null) return { route: 'fwd', writes: false };
    if (LB.maParseWeight_(text) !== null && looksIntentional(text)) return { route: 'worker', writes: true };
  }
  return { route: 'fwd', writes: false };
}
export function classify(ev, ctx) {
  const t = ev && ev.type;
  const uid = ev && ev.source && ev.source.userId;
  if (!ctx.on) return 'fwd';
  if (ctx.members) return classifyMember(ev, ctx.who(uid)).route;
  if (t === 'postback') {
    const d = String((ev.postback && ev.postback.data) || '');
    if (d.indexOf('ma=') === 0 && ctx.who(uid)) return 'worker';
    return 'fwd';
  }
  if (t === 'message' && ev.message && ev.message.type === 'text') {
    const w = ctx.who(uid);
    if (w) {
      const text = String(ev.message.text || '').trim();
      if (LB.MA_TRIGGER.test(text) || w.aw || LB.maParseWeight_(text) !== null) return 'worker';
    }
  }
  return 'fwd';
}
function needsResolve(ev) {
  const uid = ev && ev.source && ev.source.userId;
  if (!uid || typeof uid !== 'string') return false;
  if (ev.type === 'message') return !!(ev.message && ev.message.type === 'text');
  if (ev.type === 'postback') return String((ev.postback && ev.postback.data) || '').indexOf('ma=') === 0;
  return false;
}

//   段C：会員全員の解決（§23-1）。LINE ID がちょうど1行に当たり、contract_status が「退会」「統合済み」でない（2026-12-15 オーナー決定・ONLY のオーナーは問わない）
async function resolveMembers(env, events, now, only) {
  const map = new Map();
  if (!only) return map;
  const uids = [...new Set(events.filter(needsResolve).map((e) => e.source.userId))].slice(0, MAX_RESOLVE);
  if (!uids.length) return map;
  const r = await env.DB.prepare(`SELECT c.line_user_id AS u, c.customer_id AS cid, c.contract_status AS cs, s.v AS aw
      FROM customers c
      LEFT JOIN line_body_state s ON s.k = 'await:' || c.customer_id AND s.expires_at > ?
      WHERE c.line_user_id IN (${uids.map(() => '?').join(', ')})`).bind(now, ...uids).all();
  const rows = rowsOf(r);
  const n = new Map();
  for (const x of rows) n.set(x.u, (n.get(x.u) || 0) + 1);
  for (const x of rows) {
    if (n.get(x.u) !== 1 || !CUSTOMER_ID_RE.test(String(x.cid))) continue;
    const owner = (await cidHash(x.cid)) === only;
    if (!lineBodyStatusOk(x.cs) && !owner) continue;
    map.set(x.u, { cid: String(x.cid), aw: x.aw || null, owner });
  }
  return map;
}

//   テスターと会員の解決（§5）：1回の SELECT。★テスター名簿 かつ ONLY のハッシュに一致した1人だけを返す（二重の絞り）
async function resolveOwner(env, events, now, only) {
  const map = new Map();
  if (!only) return map;
  const uids = [...new Set(events.filter(needsResolve).map((e) => e.source.userId))].slice(0, MAX_RESOLVE);
  if (!uids.length) return map;
  const r = await env.DB.prepare(`SELECT c.line_user_id AS u, c.customer_id AS cid, s.v AS aw
      FROM customers c JOIN line_body_testers t ON t.customer_id = c.customer_id
      LEFT JOIN line_body_state s ON s.k = 'await:' || c.customer_id AND s.expires_at > ?
      WHERE c.line_user_id IN (${uids.map(() => '?').join(', ')})`).bind(now, ...uids).all();
  const rows = rowsOf(r);
  const n = new Map();
  for (const x of rows) n.set(x.u, (n.get(x.u) || 0) + 1);
  for (const x of rows) {
    if (n.get(x.u) !== 1 || !CUSTOMER_ID_RE.test(String(x.cid))) continue;
    if ((await cidHash(x.cid)) !== only) continue;
    map.set(x.u, { cid: String(x.cid), aw: x.aw || null });
  }
  return map;
}

// ================================================================ /line/webhook
export async function handleLineWebhook(request, env, ctx) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BYTES) return new Response(null, { status: 413 });
  if (!env.LINE_CHANNEL_SECRET) { warn('no_secret'); return new Response(null, { status: 503 }); }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) return new Response(null, { status: 413 });
  //   ★署名が通るまで D1 に一切触れない（数えもしない・I-LW1）
  if (!(await verifyLineSignature(env.LINE_CHANNEL_SECRET, buf, request.headers.get('X-Line-Signature')))) {
    warn('sig_bad');
    return new Response(null, { status: 401 });
  }
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(buf)); } catch (_) { return new Response(null, { status: 400 }); }
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.events)) return new Response(null, { status: 400 });
  const events = payload.events;
  //   空の events（LINE Developers の「検証」）は D1 に触れずに 200
  if (!events.length) return new Response(null, { status: 200 });

  const now = _deps.now();
  const only = onlyHash(env);
  const on = bodyWorkerOn(env) && hasToken(env) && !!only;
  const members = on && scopeMembers(env);
  let who = new Map();
  if (on) {
    try { who = await (members ? resolveMembers : resolveOwner)(env, events, now, only); } catch (_) { who = new Map(); err('resolve_fail'); }
  }
  if (members) return handleMembers(env, ctx, request, buf, events, who, now);
  const items = events.map((ev) => {
    const id = ev && typeof ev.webhookEventId === 'string' && ev.webhookEventId ? ev.webhookEventId.slice(0, 128) : '';
    //   ★webhookEventId が無いイベントは受付の記録に入れられない＝Worker では処理しない
    const route = id ? classify(ev, { on, who: (u) => (u ? who.get(u) : null) }) : 'fwd';
    const w = route === 'worker' ? who.get(ev.source.userId) : null;
    return { ev, id, route, cid: w ? w.cid : '', nonce: id ? crypto.randomUUID() : '', isNew: false };
  });

  //   ★1つでも Worker の担当でないイベントがあれば、要求をまるごと本文そのまま GAS へ（Worker は何も処理しない）
  if (!items.every((x) => x.route === 'worker')) return passThrough(env, ctx, request, buf, events.length, now, 'pass');

  //   ここから先はオーナーの体重のイベントだけの要求。受付の記録（応答の前・1つの batch）
  const stmts = items.map((x) => S(`INSERT INTO line_wh_seen (event_id, nonce, route, state, at) VALUES (?, ?, 'worker', 'open', ?)
                                    ON CONFLICT DO NOTHING RETURNING event_id`, x.id, x.nonce, now));
  let res;
  try { res = await batch(env, stmts); } catch (_) {
    //   ★D1 が使えない：Worker は何も処理せず、本文そのまま同期で GAS へ（GAS の結果で応答）
    err('d1_down');
    return passThrough(env, ctx, request, buf, events.length, now, 'd1_down');
  }
  items.forEach((x, k) => { x.isNew = isNewRow(res[k]); });
  const work = processOwner(env, items, now);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work); else await work;
  return new Response(null, { status: 200 });
}

// ================================================================ 段C：会員全員（§23〜§37）
//   ①振り分けは応答の前（§23-2）②待ち中に読めない文は fwd・待ちは転送の前に消す（§24）
//   ③Worker の担当は受付（line_wh_seen）と処理落ちの知らせの印（ev:）を1つの batch で確定してから waitUntil で処理
//   ④1つでも fwd があれば、本文を丸ごと edge=members 付きで同期転送し GAS の結果で応答（混ざった要求も・§23-3）
async function handleMembers(env, ctx, request, buf, events, who, now) {
  const items = events.map((ev) => {
    const id = ev && typeof ev.webhookEventId === 'string' && ev.webhookEventId ? ev.webhookEventId.slice(0, 128) : '';
    const uid = ev && ev.source && typeof ev.source.userId === 'string' ? ev.source.userId : '';
    const w = uid ? who.get(uid) : null;
    const c = id ? classifyMember(ev, w) : { route: 'fwd', writes: false };
    return { ev, id, uid, mem: true, route: c.route, writes: c.writes, cid: w ? w.cid : '', owner: !!(w && w.owner), aw: w ? w.aw : null,
             nonce: id ? crypto.randomUUID() : '', isNew: false };
  });
  const work = items.filter((x) => x.route === 'worker');
  //   この要求で会員ごとに最初の Worker のイベントだけ、振り分けで読んだ待ちと処理のときの待ちを比べる（後のイベントは同じ要求の前のイベントが順に待ちを変える）
  const seenCid = new Set();
  for (const x of work) { x.chk = !!x.cid && !seenCid.has(x.cid); if (x.cid) seenCid.add(x.cid); }
  const fwdN = items.length - work.length;
  //   待ち中に体重に読めない文（fwd になった会員の text）：待ちを転送の前に消す（失敗しても転送は続ける＝5分で切れる）
  //   ★待ち f・a の間に書かなかった数字（体重か体脂肪率に読める文）は待ちを消さない＝転送が失敗して LINE が再送しても、待ちなしの小数（体重）に落ちない（関門② 2026-12-02）
  const isNumHold = (x) => {
    if (x.route !== 'fwd' || (x.aw !== 'a' && x.aw !== 'f') || !x.cid || x.ev.type !== 'message' || !x.ev.message || x.ev.message.type !== 'text') return false;
    const t = String(x.ev.message.text || '').trim();
    return LB.maParsePercent_(t) !== null || LB.maParseWeight_(t) !== null;
  };
  const clear = [...new Set(items.filter((x) => x.route === 'fwd' && x.aw && x.cid && x.ev.type === 'message' && !isNumHold(x)).map((x) => x.cid))];
  //   書かなかった回数（倒れた回数を数える・母数は recv）
  const askSkip = items.filter(isNumHold).length;
  if (clear.length || askSkip) {
    const st = clear.map((c) => S(`DELETE FROM line_body_state WHERE k = ?`, 'await:' + c));
    if (askSkip) st.push(S(`INSERT INTO line_wh_stat (day, key, n) VALUES (?, 'num_hold', ?) ON CONFLICT(day, key) DO UPDATE SET n = line_wh_stat.n + excluded.n`, LB.jstToday(now), askSkip));
    try { await batch(env, st); } catch (_) { err('await_clear_fail'); }
  }
  if (!work.length) return passThrough(env, ctx, request, buf, events.length, now, 'pass', { edge: true });
  const stmts = [];
  for (const x of work) {
    stmts.push(S(`INSERT INTO line_wh_seen (event_id, nonce, route, state, at) VALUES (?, ?, 'worker', 'open', ?)
                  ON CONFLICT DO NOTHING RETURNING event_id`, x.id, x.nonce, now));
  }
  const evs = [];
  for (const x of work) {
    if (!x.writes) continue;
    x.evKey = 'ev:' + x.id.replace(/[^A-Za-z0-9_-]/g, '');
    const u = await lineMac(env, x.uid);
    //   ★この要求が受付を入れたとき（nonce が一致）だけ置く＝再送の重複で知らせの印を置き直さない
    stmts.push(S(`INSERT INTO line_body_state (k, v, expires_at)
                  SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM line_wh_seen WHERE event_id = ? AND nonce = ?)
                  ON CONFLICT(k) DO NOTHING`,
      x.evKey, JSON.stringify({ c: x.cid, u, s: 'open', t: '', n: 0, at: now }), now + EV_TTL_MS, x.id, x.nonce));
    evs.push(x);
  }
  let res;
  try { res = await batch(env, stmts); } catch (_) {
    err('d1_down');
    return passThrough(env, ctx, request, buf, events.length, now, 'd1_down', { edge: true });
  }
  work.forEach((x, k) => { x.isNew = isNewRow(res[k]); });
  const job = processOwner(env, work, now);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else await job;
  if (fwdN > 0) return passThrough(env, ctx, request, buf, fwdN, now, 'mixed', { edge: true });
  return new Response(null, { status: 200 });
}

//   本文そのまま・応答の前に GAS へ。GAS が success:true なら 200、それ以外は 500（LINE の再送に任せる）
async function passThrough(env, ctx, request, buf, n, now, why, opts) {
  const perf = new Perf('転送', null);
  const r = await forwardRaw(env, buf, request.headers, opts);
  perf.mark('転送');
  //   数えるのは応答の後（数えに失敗しても応答は変えない）
  const rec = (async () => {
    const st = new Stats(now);
    st.add('recv', n); st.max('last_recv_at', now);
    st.add('pass', 1);
    if (why === 'd1_down') st.add('d1_down');
    if (why === 'mixed') st.add('mixed');
    st.add(r.key);
    if (r.tries === 2) st.add('fwd_retry');
    if (!r.ok) st.add('fwd_500');
    try { await perf.save(env, null); } catch (_) {}
    await st.flush(env);
  })();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(rec.catch(() => {})); else await rec.catch(() => {});
  return new Response(null, { status: r.ok ? 200 : 500 });
}

async function processOwner(env, items, recvAt) {
  const st = new Stats(recvAt);
  st.add('recv', items.length);
  st.max('last_recv_at', recvAt);
  for (const x of items) if (!x.isNew) st.add('dup');
  try { await runWorkerEvents(env, items.filter((x) => x.isNew), st); } catch (_) { err('process_fail'); }
  await st.flush(env);
}

//   ★処理の開始は実行権の取得（§7-4）：open → processing を条件つきで。1行返ったイベントだけ副作用へ
async function claimProcessing(env, x) {
  const r = await env.DB.prepare(`UPDATE line_wh_seen SET state = 'processing' WHERE event_id = ? AND nonce = ? AND state = 'open' RETURNING route`)
    .bind(x.id, x.nonce).all();
  return rowsOf(r).length === 1;
}
async function finishSeen(env, x, state, reason, st) {
  try {
    const r = await env.DB.prepare(`UPDATE line_wh_seen SET state = ?, reason = ?, done_at = ? WHERE event_id = ? AND nonce = ? AND state = 'processing'`)
      .bind(state, reason, _deps.now(), x.id, x.nonce).run();
    if (changesOf(r) === 0) st.add('late_done');
  } catch (_) { err('finish_fail'); }
}

// ================================================================ 体重の処理（§6）
//   ★Worker が処理するのはオーナー1人だけ（ONLY）＝受けた順に1件ずつ（待ち・二度押しの順序を保つ）
async function runWorkerEvents(env, list, st) { return runWorkerSeq(env, list, st); }
async function runWorkerSeq(env, list, st) {
  for (const x of list) {
    let got = false;
    try { got = await claimProcessing(env, x); } catch (_) { got = false; err('claim_fail'); }
    if (!got) { st.add('late_start'); continue; }
    const isTap = x.ev.type === 'postback';
    const perf = new Perf(isTap ? 'タップ' : 'メッセージ', x.ev);
    const o = { write: false, reply: null };
    try {
      if (isTap) await onPostback(env, x.ev, x.cid, perf, o, x.mem ? x : null);
      else await onMessage(env, x.ev, x.cid, perf, o, x.mem ? x : null);
    } catch (_) { o.write = true; err('worker_fail'); }
    //   段C：処理が終わったら知らせの印を消す（書けたときは書き込みの batch で既に消えている）
    if (x.mem && x.evKey) { try { await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ? AND k LIKE 'ev:%'`).bind(x.evKey).run(); } catch (_) { err('ev_clear_fail'); } }
    st.add(isTap ? 'handled_tap' : 'handled_msg');
    if (o.write) st.add('write_fail');
    if (o.reply === false) st.add('reply_fail');
    await perf.save(env, o.reply);
    await finishSeen(env, x, (o.write || o.reply === false) ? 'failed' : 'done', o.write ? 'write_fail' : (o.reply === false ? 'reply_fail' : null), st);
  }
}

async function send(env, ev, messages, perf, o) {
  const ok = await replyLine(env, ev.replyToken, messages);
  perf.mark('返信');
  o.reply = o.reply === false ? false : ok;
}
const txt = (t) => [LB.textMsg(t)];

//   段C：書く瞬間の見張り（lineGuard）と知らせの印の削除（evKey）を bodyWrite へ渡す
function memberExtra(m) { return m ? { lineGuard: { u: m.uid, any: m.owner === true }, evKey: m.evKey || undefined } : {}; }
async function logWeight(env, cid, kg, eventId, today, perf, m) {
  const before = await bodyLive(env, cid, 60);
  const wasToday = !!(before && (before.rows || []).some((r) => r.d === today && r.w));
  //   ★GAS と同じく JSON を通した値で書く（NaN は null になる＝/body/write と同じ答え）
  const payload = JSON.parse(JSON.stringify({ op: 'addWeight', channel: 'line', customerId: String(cid), date: today, weightKg: kg,
    clientReqId: String(eventId ? eventId + ':w' : ('w:' + cid + ':' + today + ':' + kg)).slice(0, 128) }));
  const w = await bodyWrite(env, { ...payload, ...memberExtra(m) });
  if (!w.body || !w.body.ok) throw new Error('BODY_WRITE_FAILED');
  perf.mark('保存');
  const res = LB.maWeightReplyFromLive_(before, today, kg, wasToday);
  //   前回比の色だけに使う目標体重（会員カルテと同じ選び方）。読めなければ中立の色＝返事は止めない
  res.target = null;
  if (res.last) { try { res.target = await readTargetWeight(env.DB, String(cid)); } catch (_) { err('target_read_fail'); } }
  return res;
}

async function logFat(env, cid, pct, eventId, today, perf, m) {
  const live = await bodyLive(env, cid, 60);
  const rows = (live && live.rows) || [];
  const todayRow = rows.filter((r) => r.d === today)[0] || null;
  //   §6-4：その日の体重は D1 の今日の行だけ（シートの写しは見ない）
  const known = (todayRow && todayRow.w) || null;
  const prevLeanRow = rows.filter((r) => r.d !== today && r.lean).sort((a, b) => (a.d < b.d ? 1 : -1))[0] || null;
  const payload = JSON.parse(JSON.stringify({ op: 'addFat', channel: 'line', customerId: String(cid), date: today, fatPct: pct, knownWeightKg: known,
    clientReqId: String(eventId ? eventId + ':f' : ('f:' + cid + ':' + today + ':' + pct)).slice(0, 128) }));
  const w = await bodyWrite(env, { ...payload, ...memberExtra(m) });
  perf.mark('保存');
  if (!w.body.ok && w.body.code === 'NEED_WEIGHT_FIRST') return LB.textMsg(LB.TXT.needWeight);
  if (!w.body.ok) throw new Error('BODY_WRITE_FAILED');
  const kg = Number(w.body.result && w.body.result.weightKg) || known, lean = Number(w.body.result && w.body.result.leanKg);
  return LB.fatReplyMsg(pct, kg, lean, prevLeanRow);
}

//   二度押し（§6-3）：1文の条件つき UPSERT。changes === 1 のときだけ処理する
async function claimOnce(env, cid, gasKey, sec) {
  const k = await onceStateKey(env, cid, gasKey);
  const now = _deps.now();
  const r = await env.DB.prepare(`INSERT INTO line_body_state (k, v, expires_at) VALUES (?, '1', ?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at WHERE line_body_state.expires_at <= ?`)
    .bind(k, now + sec * 1000, now).run();
  return changesOf(r) === 1;
}
async function releaseOnce(env, cid, gasKey) {
  try { await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ?`).bind(await onceStateKey(env, cid, gasKey)).run(); } catch (_) {}
}
async function setAwait(env, cid, kind) {
  await env.DB.prepare(`INSERT INTO line_body_state (k, v, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at`).bind('await:' + cid, kind, _deps.now() + AWAIT_SEC * 1000).run();
}
//   記録の後の待ち a：失敗しても記録の返事は止めない（立たなければ今までと同じ扱い）
async function setAwaitSoft(env, cid, kind) {
  try { await setAwait(env, cid, kind); return true; } catch (_) { err('await_set_fail'); return false; }
}
//   段C：問いの待ち a を立てられたときだけ「体脂肪率も記録しますか？」を出す（立たないまま問いを出すと、次の数字が体重に落ちる・関門② 2026-12-02）
async function weightReplyWithAsk(env, cid, kg, res, m) {
  const out = [LB.weightReplyMsg(kg, res, res.target)];
  if (!m || (await setAwaitSoft(env, cid, 'a'))) out.push(LB.askFatMsg());
  return out;
}
async function clearAwait(env, cid) {
  try { await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ?`).bind('await:' + cid).run(); } catch (_) { err('await_clear_fail'); }
}
//   読んだら消す（maClearAwait_ と同じ）。期限切れは無いものとして扱う
async function takeAwait(env, cid) {
  const r = await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ? RETURNING v, expires_at`).bind('await:' + cid).all();
  const row = rowsOf(r)[0];
  return row && Number(row.expires_at) > _deps.now() ? String(row.v) : null;
}

async function onMessage(env, ev, cid, perf, o, m) {
  const text = String(ev.message.text || '').trim();
  const today = LB.jstToday(_deps.now());
  const eid = ev.webhookEventId || '';
  try {
    if (LB.MA_TRIGGER.test(text)) {
      perf.mark('会員照合');
      //   段C：「体重」で待ち w を立てる（この後5分の数字だけは体重・決定0230）
      if (m) await setAwait(env, cid, 'w');
      const prev = LB.lastOf(await bodyLive(env, cid, 0), 'w');
      perf.mark('前回値');
      return send(env, ev, [LB.weightCard(prev)], perf, o);
    }
    const awaiting = await takeAwait(env, cid);
    //   ★段C：振り分け（応答の前）で読んだ待ちと、いま取った待ちが違う＝別の要求が間に入った。どちらとも判定できない＝書かない（関門② 2026-12-02）
    //     取った待ちは戻す（体脂肪率のカードが出ているのに待ちが消えると、次の数字が体重に落ちる）。失敗の文で送り直してもらう
    //     同じ要求の後のイベントは、振り分けで待ちがあったのに前のイベントが消した（数字の2件目・done／f の後の数字）ときだけ書かない
    if (m && (m.chk ? (m.aw || null) !== awaiting : (!!m.aw && !awaiting))) {
      if (awaiting) await setAwaitSoft(env, cid, awaiting);
      o.write = true;
      return send(env, ev, txt(LB.TXT.msgError), perf, o);
    }
    if (awaiting === 'f') {
      const pct = LB.maParsePercent_(text);
      if (pct === null) return m ? undefined : send(env, ev, txt(LB.TXT.badF), perf, o);   // 段C：読めない文は返事をしない（振り分けで fwd になる）
      return send(env, ev, [await logFat(env, cid, pct, eid, today, perf, m)], perf, o);
    }
    if (awaiting === 'w') {
      const kgm = LB.maParseWeight_(text);
      if (kgm === null) return m ? undefined : send(env, ev, txt(LB.TXT.badW), perf, o);
      const rm = await logWeight(env, cid, kgm, eid, today, perf, m);
      return send(env, ev, await weightReplyWithAsk(env, cid, kgm, rm, m), perf, o);   // 「体脂肪率も記録しますか？」＝待ち a（2026-12-02）
    }
    //   待ち a の間の体脂肪率にも読める数字は書かない（振り分けで fwd になる・二重の守り）
    if (awaiting === 'a' && LB.maParsePercent_(text) !== null) return;
    const kg = LB.maParseWeight_(text);
    if (kg === null) return;                          // 体重に見えない（待ちが切れた等）＝返信しない（GAS も false を返す）
    if (m && !looksIntentional(text)) return;         // 段C：待ちなしの「30」は取らない（振り分けで fwd になる・二重の守り）
    const res = await logWeight(env, cid, kg, eid, today, perf, m);
    return send(env, ev, [LB.weightReplyMsg(kg, res, res.target)], perf, o);
  } catch (_) {
    o.write = true;
    return send(env, ev, txt(LB.TXT.msgError), perf, o);
  }
}

async function onPostback(env, ev, cid, perf, o, m) {
  const today = LB.jstToday(_deps.now());
  const eid = ev.webhookEventId || '';
  try {
    const data = String((ev.postback && ev.postback.data) || '');
    const q = {};
    data.split('&').forEach((kv) => { const p = kv.split('='); q[p[0]] = decodeURIComponent(p[1] || ''); });
    if (q.ma === 'w') {
      const kg = parseFloat(q.v);
      if (!(await claimOnce(env, cid, 'w' + today + kg, ONCE_W_SEC))) return;
      let res;
      try { res = await logWeight(env, cid, kg, eid, today, perf, m); } catch (e) { await releaseOnce(env, cid, 'w' + today + kg); throw e; }
      //   段C：カードで記録したら待ち w を消し、問いの待ち a に替える（§23-4・2026-12-02）
      return send(env, ev, await weightReplyWithAsk(env, cid, kg, res, m), perf, o);
    }
    if (q.ma === 'askfat') {
      //   ★段C：体脂肪率のカードを出す＝待ち f（この後5分の数字は体脂肪率・体重にしない・2026-12-02 本番の不具合）。二度押しの印より先に立てる
      //     段A（オーナーだけ）は GAS と同じ文面の突き合わせ（W4）を保つため今のまま（段A は ma=f・done で待ちを消さない）
      if (m) await setAwait(env, cid, 'f');
      if (!(await claimOnce(env, cid, 'askfat' + today, ONCE_ASKFAT_SEC))) return;
      const prevFat = LB.lastOf(await bodyLive(env, cid, 0), 'pbf');
      return send(env, ev, [LB.fatCard(prevFat)], perf, o);
    }
    if (q.ma === 'f') {
      const pct = parseFloat(q.v);
      if (!(await claimOnce(env, cid, 'f' + today + pct, ONCE_W_SEC))) return;
      let fr;
      try { fr = await logFat(env, cid, pct, eid, today, perf, m); } catch (e) { await releaseOnce(env, cid, 'f' + today + pct); throw e; }
      if (m) await clearAwait(env, cid);
      return send(env, ev, [fr], perf, o);
    }
    if (q.ma === 'done') { if (m) await clearAwait(env, cid); return send(env, ev, txt(LB.TXT.done), perf, o); }
    if (q.ma === 'manual') {
      const kind = q.kind === 'f' ? 'f' : 'w';
      await setAwait(env, cid, kind);
      return send(env, ev, txt(kind === 'f' ? LB.TXT.manualF : LB.TXT.manualW), perf, o);
    }
    return;                                            // 未知の ma＝返信なし（GAS と同じ）
  } catch (_) {
    o.write = true;
    return send(env, ev, txt(LB.TXT.tapError), perf, o);
  }
}

// ================================================================ /line/testers（GAS から・合言葉）
export async function handleLineTesters(request, env) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const deny = requireSecret(request, env);
  if (deny) return deny;
  const out = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (Number(request.headers.get('Content-Length') || 0) > 16384) return out({ ok: false, code: 'TOO_LARGE' }, 413);
  let b;
  try { const buf = await request.arrayBuffer(); if (buf.byteLength > 16384) return out({ ok: false, code: 'TOO_LARGE' }, 413); b = JSON.parse(new TextDecoder().decode(buf)); }
  catch (_) { return out({ ok: false, code: 'BAD_JSON' }, 400); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return out({ ok: false, code: 'BAD_JSON' }, 400);
  let ids;
  if (b.clear === true) ids = [];
  else {
    if (!Array.isArray(b.customerIds) || b.customerIds.length > TESTERS_MAX) return out({ ok: false, code: 'BAD_IDS' }, 400);
    if (!b.customerIds.every((c) => typeof c === 'string' && CUSTOMER_ID_RE.test(c))) return out({ ok: false, code: 'BAD_IDS' }, 400);
    ids = [...new Set(b.customerIds)];
  }
  const now = _deps.now();
  try {
    //   ★1つの batch で全部消して入れ直す（全部か無か）
    await batch(env, [S(`DELETE FROM line_body_testers`), ...ids.map((c) => S(`INSERT INTO line_body_testers (customer_id, updated_at) VALUES (?, ?)`, c, now))]);
  } catch (_) { return out({ ok: false, code: 'DB_UNAVAILABLE' }, 503); }
  return out({ ok: true, n: ids.length });
}

// ================================================================ 見回り（Cron・5分ごと・§7-4）
const pushText = (kind, c) => (kind === 'hello1' ? '【予約システム】LINE の受け口の準備ができました（警報の試験）。'
  : kind === 'hello2' ? `【予約システム】LINE の受け口が動き始めました（受信 ${c.recv}・転送成功 ${c.ok}・失敗 ${c.fail}）。`
    : `【予約システム】LINE の受け口で失敗があります（転送 ${c.fwd}件・返信 ${c.reply}件・記録 ${c.write}件）。CEO に伝えてください。`);

//   ★警報の宛先はオーナー1人だけ（固定）：customers のうち SHA-256(ONLY_SALT + customer_id) が LINE_BODY_WORKER_ONLY に一致する1行の LINE ID。
//     0行・2行以上・ONLY が無い・形が違う → 誰にも送らない（alert_fail）
export async function ownerTarget(env) {
  const only = onlyHash(env);
  if (!only) return null;
  const rows = rowsOf(await env.DB.prepare(`SELECT customer_id AS cid, line_user_id AS u FROM customers WHERE line_user_id IS NOT NULL AND line_user_id <> ''`).all());
  const hit = [];
  for (const x of rows) if ((await cidHash(x.cid)) === only) hit.push(String(x.u));
  return hit.length === 1 ? hit[0] : null;
}

//   送信権を取り、送れたら送信済みにする。送れなかったら間引きを消費しない（§7-5）
async function sendAlert(env, kind, text, now, st) {
  const day = LB.jstToday(now);
  const hello = kind === 'hello1' || kind === 'hello2';
  const claim = hello
    ? S(`INSERT INTO line_wh_alert (kind, lease_until, last_sent_at, day, n_day) VALUES (?, ?, NULL, ?, 0)
         ON CONFLICT(kind) DO UPDATE SET lease_until = excluded.lease_until
         WHERE line_wh_alert.last_sent_at IS NULL AND (line_wh_alert.lease_until IS NULL OR line_wh_alert.lease_until < ?)
         RETURNING kind`, kind, now + ALERT_LEASE_MS, day, now)
    : S(`INSERT INTO line_wh_alert (kind, lease_until, last_sent_at, day, n_day) VALUES (?, ?, NULL, ?, 0)
         ON CONFLICT(kind) DO UPDATE SET lease_until = excluded.lease_until,
           n_day = CASE WHEN line_wh_alert.day <> excluded.day THEN 0 ELSE line_wh_alert.n_day END, day = excluded.day
         WHERE (line_wh_alert.lease_until IS NULL OR line_wh_alert.lease_until < ?)
           AND (line_wh_alert.last_sent_at IS NULL OR line_wh_alert.last_sent_at < ?)
           AND (line_wh_alert.day <> excluded.day OR line_wh_alert.n_day < ?)
         RETURNING kind`, kind, now + ALERT_LEASE_MS, day, now, now - ALERT_GAP_MS, ALERT_DAY_MAX);
  const got = rowsOf(await env.DB.prepare(claim.sql).bind(...claim.args).all()).length === 1;
  if (!got) return false;
  let ok = false;
  const to = hasToken(env) ? await ownerTarget(env) : null;
  if (to) {
    const s = await lineApi(env, '/push', { to, messages: [{ type: 'text', text }] });
    ok = s === 200;
  }
  if (ok) {
    await env.DB.prepare(`UPDATE line_wh_alert SET last_sent_at = ?, n_day = n_day + 1, lease_until = NULL WHERE kind = ?`).bind(now, kind).run();
    st.add('alert_sent');
    return true;
  }
  st.add('alert_fail');
  await env.DB.prepare(`UPDATE line_wh_alert SET lease_until = NULL WHERE kind = ?`).bind(kind).run();
  return false;
}

const FWD_FAIL_KEYS = ['fwd_http', 'fwd_gas_false', 'fwd_timeout', 'fwd_unconfigured'];

export async function runLineCron(env, nowArg) {
  const now = nowArg == null ? _deps.now() : nowArg;
  const st = new Stats(now);
  const step = async (name, fn) => { try { await fn(); } catch (_) { err('cron_' + name); } };

  // 1. 止まった受付を数える（Worker の担当＝オーナーの体重だけ）
  await step('lost', async () => {
    const r = await env.DB.prepare(`UPDATE line_wh_seen SET state = 'lost', reason = 'lost', done_at = ?
        WHERE state IN ('open', 'processing') AND at < ? RETURNING route`).bind(now, now - LOST_MS).all();
    st.add('worker_lost', rowsOf(r).length);
  });

  // 1b. 段C：処理が落ちたイベントの本人へ1回だけ知らせる（ev: を正本にした独立の段・§28〜§30）
  await step('lost_notify', async () => { await notifyLost(env, now, st); });

  // 1c. 段C：統合のときの体の記録の付け替え（キューを条件つきで処理・§25〜§37）
  await step('reassign', async () => {
    const r = await runReassignCron(env, now);
    st.add('reassign_moved', r.moved);
    st.add('reassign_stuck', r.stuck);
  });

  // 2. 掃除（1回につき各100行まで）
  await step('clean', async () => {
    await batch(env, [
      S(`DELETE FROM line_wh_seen WHERE event_id IN (SELECT event_id FROM line_wh_seen WHERE at < ? LIMIT 100)`, now - 3 * DAY_MS),
      S(`DELETE FROM line_body_state WHERE k IN (SELECT k FROM line_body_state WHERE expires_at <= ? LIMIT 100)`, now),
      S(`DELETE FROM line_wh_stat WHERE rowid IN (SELECT rowid FROM line_wh_stat WHERE day < ? LIMIT 100)`, LB.jstToday(now - 30 * DAY_MS)),
      S(`DELETE FROM line_perf_log WHERE id IN (SELECT id FROM line_perf_log WHERE at < ? LIMIT 100)`, now - 30 * DAY_MS),
    ]);
  });

  // 3. 心拍
  st.max('cron_last_at', now);
  await st.flush(env);
  const st2 = new Stats(now);

  // 4. 警報と開通の知らせ（宛先はオーナー1人だけ）
  await step('alert', async () => {
    const day = LB.jstToday(now);
    const m = {};
    for (const x of rowsOf(await env.DB.prepare(`SELECT key, n FROM line_wh_stat WHERE day = ?`).bind(day).all())) m[x.key] = Number(x.n) || 0;
    const g = (k) => m[k] || 0;
    const fwdN = FWD_FAIL_KEYS.reduce((a, k) => a + g(k), 0);
    const c = { fwd: fwdN, reply: g('reply_fail'), write: g('write_fail') + g('worker_lost') + g('reassign_stuck') + g('lost_notify_fail') + g('lost_notify_skip') };
    if (fwdN > 0) await sendAlert(env, 'fwd', pushText('fwd', c), now, st2);
    if (c.reply + c.write > 0) await sendAlert(env, 'worker', pushText('worker', c), now, st2);
    if (hasToken(env)) await sendAlert(env, 'hello1', pushText('hello1'), now, st2);
    const tot = {};
    for (const x of rowsOf(await env.DB.prepare(`SELECT key, SUM(n) AS n FROM line_wh_stat GROUP BY key`).all())) tot[x.key] = Number(x.n) || 0;
    const T = (k) => tot[k] || 0;
    if (T('recv') > 0 && hasToken(env)) {
      await sendAlert(env, 'hello2', pushText('hello2', { recv: T('recv'), ok: T('fwd_ok') + T('handled_msg') + T('handled_tap') - T('write_fail') - T('reply_fail'),
        fail: FWD_FAIL_KEYS.reduce((a, k) => a + T(k), 0) + T('reply_fail') + T('write_fail') + T('worker_lost') }), now, st2);
    }
  });
  await st2.flush(env);
}

//   処理落ちの知らせ：ev:<event_id> が残り、受付が lost のもの。条件つきで取ってから push・送れたら消す
//   ★送る直前に、その customer_id のいまの LINE ID の印が受けたときの印と同じか確かめる（違えば送らない・§29）。退会・統合済みになっていても送らない
async function notifyLost(env, now, st) {
  if (!hasToken(env)) return;
  const rows = rowsOf(await env.DB.prepare(`SELECT b.k AS k, b.v AS v FROM line_body_state b JOIN line_wh_seen s ON s.event_id = substr(b.k, 4)
      WHERE b.k LIKE 'ev:%' AND b.expires_at > ? AND s.state = 'lost' LIMIT ${LOST_NOTIFY_MAX}`).bind(now).all());
  for (const row of rows) {
    let v;
    try { v = JSON.parse(String(row.v)); } catch (_) { v = null; }
    if (!v || typeof v !== 'object') { await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ?`).bind(row.k).run(); continue; }
    if (v.s === 'sending' && now - Number(v.ts || 0) < EV_SENDING_STALE_MS) continue;
    const token = crypto.randomUUID();
    const nv = JSON.stringify({ ...v, s: 'sending', t: token, ts: now });
    const got = changesOf(await env.DB.prepare(`UPDATE line_body_state SET v = ? WHERE k = ? AND v = ?`).bind(nv, row.k, String(row.v)).run()) === 1;
    if (!got) continue;
    const cust = await env.DB.prepare(`SELECT COALESCE(line_user_id, '') AS u, contract_status AS cs FROM customers WHERE customer_id = ?`).bind(String(v.c || '')).first();
    const to = cust ? String(cust.u || '') : '';
    //   ★その間に退会・統合済みになった会員へは送らない（受け付けない会員と同じ判定・2026-12-15 関門② Codex。ONLY のオーナーは問わない）
    const refused = !!cust && !lineBodyStatusOk(cust.cs) && (await cidHash(String(v.c || ''))) !== onlyHash(env);
    if (!to || !v.u || refused || (await lineMac(env, to)) !== String(v.u)) {
      await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ? AND v = ?`).bind(row.k, nv).run();
      st.add('lost_notify_skip');
      continue;
    }
    const code = await lineApi(env, '/push', { to, messages: [{ type: 'text', text: LOST_NOTIFY_TEXT }] });
    if (code === 200) {
      await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ? AND v = ?`).bind(row.k, nv).run();
      st.add('lost_notify_sent');
      continue;
    }
    const n = Number(v.n || 0) + 1;
    if (n >= EV_TRY_MAX) {
      await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ? AND v = ?`).bind(row.k, nv).run();
      st.add('lost_notify_fail');
    } else {
      await env.DB.prepare(`UPDATE line_body_state SET v = ? WHERE k = ? AND v = ?`).bind(JSON.stringify({ ...v, s: 'open', t: '', n }), row.k, nv).run();
    }
  }
}

// ================================================================ 状態の口（/quota/status?linewh=1）
export async function lineWhStatus(env, now) {
  const days = [0, 1, 2].map((k) => LB.jstToday(now - k * DAY_MS));
  const stat = {};
  for (const x of rowsOf(await env.DB.prepare(`SELECT day, key, n FROM line_wh_stat WHERE day >= ?`).bind(days[2]).all())) {
    if (TIME_KEYS.has(x.key)) continue;
    (stat[x.day] = stat[x.day] || {})[x.key] = Number(x.n) || 0;
  }
  const tmax = async (k) => { const r = await env.DB.prepare(`SELECT MAX(n) AS n FROM line_wh_stat WHERE key = ?`).bind(k).first(); return r && r.n != null ? Number(r.n) : null; };
  const minAgo = (t) => (t == null ? null : Math.floor((now - t) / 60000));
  const testers = await env.DB.prepare(`SELECT COUNT(*) AS n FROM line_body_testers`).first();
  const med = (a) => { const b = a.filter((v) => v != null).map(Number).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; };
  const perfW = rowsOf(await env.DB.prepare(`SELECT start_ms, total_ms FROM line_perf_log WHERE tag IN ('メッセージ', 'タップ') ORDER BY id DESC LIMIT 30`).all());
  const perfF = rowsOf(await env.DB.prepare(`SELECT total_ms FROM line_perf_log WHERE tag = '転送' ORDER BY id DESC LIMIT 30`).all());
  const recvToday = (stat[days[0]] && stat[days[0]].recv) || 0;
  return {
    ok: true, build: LINE_WH_BUILD,
    switch: bodyWorkerOn(env),
    scope_members: scopeMembers(env),
    keys: { secret: !!env.LINE_CHANNEL_SECRET, token: hasToken(env), gasUrl: !!gasUrl(env), only: !!onlyHash(env) },
    owner_resolved: !!(await ownerTarget(env)),
    tester_n: Number(testers && testers.n) || 0,
    stat,
    last_recv_min: minAgo(await tmax('last_recv_at')),
    cron_last_min: minAgo(await tmax('cron_last_at')),
    perf: { n: perfW.length, start_med: med(perfW.map((p) => p.start_ms)), code_med: med(perfW.map((p) => p.total_ms)) },
    fwd_perf: { n: perfF.length, med: med(perfF.map((p) => p.total_ms)) },
    est_writes_today: recvToday * 3 + 300,
  };
}
