// 公式 LINE の webhook（受け口）を Worker で受ける（設計72・2026-11-28）
//
//   POST /line/webhook … LINE から。署名（X-Line-Signature）で確かめる。体重のイベントだけ Worker が処理し、残りは GAS へ転送する
//   POST /line/testers … GAS から（合言葉）。体重を Worker が処理するテスターの customer_id を丸ごと入れ替える
//   runLineCron        … 5分ごとの見回り（outbox の再送・止まった受付の数え・掃除・心拍・オーナーへの警報）
//   lineWhStatus       … 状態の口（/quota/status?linewh=1・数と真偽値と分単位の時刻だけ）
//
//   ★署名が通るまで D1 に触れない（I-LW1）。200 を返すのは受付の記録が D1 に確定した後だけ（I-LW2）
//   ★1つのイベントは Worker か GAS のどちらか一方だけが処理する（I-LW3）
//   ★鍵・トークン・GAS の URL（whToken を含む）・LINE ID・本文・体重の値を console・応答・D1 の新しい表に出さない（I-LW8）

import { bodyWrite, bodyLive } from './body.js';
import { requireSecret } from './quota.js';
import { CUSTOMER_ID_RE } from '../lib/write-covers.js';
import * as LB from '../lib/line-body.js';

export const LINE_WH_BUILD = '2026-11-29a 設計72 段A';

const MAX_BYTES = 1024 * 1024;
const LINE_API = 'https://api.line.me/v2/bot/message';
const FWD_TIMEOUT_MS = 12000;      // 転送1回の打ち切り（§7-1）
const SYNC_TIMEOUT_MS = 10000;     // D1 が使えないときの同期の転送（§3-6）
const RETRY_GAP_MS = 2000;
const LOST_MS = 2 * 60 * 1000;     // open／processing のまま2分＝止まった（waitUntil は30秒で終わる）
const OUTBOX_LEASE_MS = 40000;
const OUTBOX_BACKOFF_MIN = [5, 10, 20, 40, 80];
const OUTBOX_MAX_ATTEMPTS = 6;
const UNCONF_KEEP_MS = 24 * 3600 * 1000;
const ALERT_LEASE_MS = 60000;
const ALERT_GAP_MS = 6 * 3600 * 1000;
const ALERT_DAY_MAX = 4;
const AWAIT_SEC = 300;
const ONCE_W_SEC = 90, ONCE_ASKFAT_SEC = 20;
const MAX_RESOLVE = 50;
const TESTERS_MAX = 50;
const DAY_MS = 24 * 3600 * 1000;
//   時刻の鍵（n に ms を入れ、大きい方を残す）
const TIME_KEYS = new Set(['last_recv_at', 'cron_last_at']);

//   検査が時計と待ちを差し替えるための口（本番では使わない）
export const _deps = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

const S = (sql, ...args) => ({ sql, args });
const enc = (s) => new TextEncoder().encode(s);
const rowsOf = (r) => (r && Array.isArray(r.results) ? r.results : []);
const changesOf = (r) => Number((r && r.meta && r.meta.changes) || 0);
const isNewRow = (r) => (r && Array.isArray(r.results) ? r.results.length > 0 : changesOf(r) > 0);
async function batch(env, stmts) { return stmts.length ? env.DB.batch(stmts.map((x) => env.DB.prepare(x.sql).bind(...x.args))) : []; }
function warn(word) { try { console.warn('line_wh ' + word); } catch (_) {} }
function err(word) { try { console.error('line_wh ' + word); } catch (_) {} }

export function bodyWorkerOn(env) { return String((env && env.LINE_BODY_WORKER) || '') === 'on'; }
function hasToken(env) { return !!(env && env.LINE_CHANNEL_ACCESS_TOKEN); }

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
  return 'once:' + cid + ':' + [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// ================================================================ GAS の URL と転送
export function gasUrl(env) {
  const u = String((env && env.GAS_WEBHOOK_URL) || '');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec\?/.test(u)) return '';
  if (!/[?&]type=webhook(&|$)/.test(u) || !/[?&]whToken=[^&]+/.test(u)) return '';
  return u;
}

async function postGas(url, bodyStr, timeoutMs) {
  try {
    const res = await fetch(url, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'application/json' },
      body: bodyStr, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200) return { ok: false, key: 'fwd_http' };
    let j = null;
    try { j = JSON.parse(await res.text()); } catch (_) { return { ok: false, key: 'fwd_http' }; }
    return j && j.success === true ? { ok: true, key: 'fwd_ok' } : { ok: false, key: 'fwd_gas_false' };
  } catch (e) {
    const n = e && e.name;
    return { ok: false, key: n === 'TimeoutError' || n === 'AbortError' ? 'fwd_timeout' : 'fwd_http' };
  }
}

//   1回12秒・打ち切り以外の失敗で、経過が12秒未満なら2秒あけて1回だけ送り直す（最悪 12＋2＋12＝26秒）
export async function forwardToGas(env, events, destination) {
  const url = gasUrl(env);
  if (!url) return { ok: false, key: 'fwd_unconfigured' };
  const bodyStr = JSON.stringify({ destination: destination == null ? '' : destination, events });
  const t0 = _deps.now();
  const r = await postGas(url, bodyStr, FWD_TIMEOUT_MS);
  if (r.ok || r.key === 'fwd_timeout') return r;
  if (_deps.now() - t0 >= FWD_TIMEOUT_MS) return r;
  await _deps.sleep(RETRY_GAP_MS);
  return postGas(url, bodyStr, FWD_TIMEOUT_MS);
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
//   返り値：'worker'｜'fwd'｜'outbox'
export function classify(ev, ctx) {
  const t = ev && ev.type;
  const uid = ev && ev.source && ev.source.userId;
  if (t === 'follow') return uid ? 'outbox' : 'fwd';
  if (t === 'postback') {
    const d = String((ev.postback && ev.postback.data) || '');
    if (d === 'vac=off') return uid ? 'outbox' : 'fwd';
    if (d === 'vac=test') return 'fwd';
    if (ctx.on && d.indexOf('ma=') === 0 && ctx.who(uid)) return 'worker';
    return 'fwd';
  }
  if (t === 'message' && ev.message && ev.message.type === 'text' && ctx.on) {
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

//   テスターと会員の解決（§5）：1回の SELECT。直接入力の待ちも同じ文で見る
async function resolveTesters(env, events, now) {
  const uids = [...new Set(events.filter(needsResolve).map((e) => e.source.userId))].slice(0, MAX_RESOLVE);
  const map = new Map();
  if (!uids.length) return map;
  const r = await env.DB.prepare(`SELECT c.line_user_id AS u, c.customer_id AS cid, s.v AS aw
      FROM customers c JOIN line_body_testers t ON t.customer_id = c.customer_id
      LEFT JOIN line_body_state s ON s.k = 'await:' || c.customer_id AND s.expires_at > ?
      WHERE c.line_user_id IN (${uids.map(() => '?').join(', ')})`).bind(now, ...uids).all();
  const seen = new Map();
  for (const x of rowsOf(r)) seen.set(x.u, (seen.get(x.u) || 0) + 1);
  for (const x of rowsOf(r)) if (seen.get(x.u) === 1 && CUSTOMER_ID_RE.test(String(x.cid))) map.set(x.u, { cid: String(x.cid), aw: x.aw || null });
  return map;
}

function outboxForm(ev) {
  const o = { type: ev.type, source: { type: 'user', userId: ev.source.userId }, timestamp: ev.timestamp, webhookEventId: ev.webhookEventId };
  if (ev.type === 'postback') o.postback = { data: String(ev.postback.data) };
  return o;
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
  const on = bodyWorkerOn(env) && hasToken(env);
  let who = new Map();
  if (on) {
    try { who = await resolveTesters(env, events, now); } catch (_) { who = new Map(); err('resolve_fail'); }
  }
  const items = events.map((ev, i) => {
    const id = ev && typeof ev.webhookEventId === 'string' && ev.webhookEventId ? ev.webhookEventId.slice(0, 128) : '';
    //   ★webhookEventId が無いイベントは受付の記録に入れられない＝Worker では処理せず必ず転送（§3-7）
    const route = id ? classify(ev, { on, who: (u) => (u ? who.get(u) : null) }) : 'fwd';
    const w = route === 'worker' ? who.get(ev.source.userId) : null;
    return { i, ev, id, route, cid: w ? w.cid : '', nonce: id ? crypto.randomUUID() : '', isNew: !id };
  });

  //   受付の記録（応答の前・1つの batch・§3-6）。イベント i の文を batch の i 番目に置く
  const withId = items.filter((x) => x.id);
  const stmts = withId.map((x) => S(`INSERT INTO line_wh_seen (event_id, nonce, route, state, at) VALUES (?, ?, ?, 'open', ?)
                                      ON CONFLICT DO NOTHING RETURNING event_id`, x.id, x.nonce, x.route, now));
  for (const x of withId) {
    if (x.route !== 'outbox') continue;
    stmts.push(S(`INSERT INTO line_wh_outbox (event_id, kind, ev_json, attempts, next_at, lease_until, created_at)
                  SELECT ?, ?, ?, 0, ?, NULL, ? WHERE EXISTS (SELECT 1 FROM line_wh_seen WHERE event_id = ? AND nonce = ?)
                  ON CONFLICT(event_id) DO NOTHING`,
      x.id, x.ev.type === 'follow' ? 'follow' : 'vac_off', JSON.stringify(outboxForm(x.ev)), now, now, x.id, x.nonce));
  }
  let res;
  try { res = await batch(env, stmts); } catch (_) {
    //   ★D1 が使えない：Worker は何も処理せず、元の本文をそのまま GAS へ同期で転送し、GAS の結果で応答（§3-6）
    err('d1_down');
    const url = gasUrl(env);
    if (!url) return new Response(null, { status: 500 });
    const r = await postGas(url, new TextDecoder().decode(buf), SYNC_TIMEOUT_MS);
    return new Response(null, { status: r.ok ? 200 : 500 });
  }
  withId.forEach((x, k) => { x.isNew = isNewRow(res[k]); });

  const work = processAll(env, items, String(payload.destination || ''), now);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work); else await work;
  return new Response(null, { status: 200 });
}

async function processAll(env, items, destination, recvAt) {
  const st = new Stats(recvAt);
  st.add('recv', items.length);
  st.max('last_recv_at', recvAt);
  for (const x of items) {
    if (!x.id) st.add('no_event_id');
    else if (!x.isNew) st.add('dup');
  }
  try {
    await Promise.all([runWorkerEvents(env, items.filter((x) => x.id && x.isNew && x.route === 'worker'), st),
      runForward(env, items.filter((x) => x.isNew && x.route !== 'worker'), destination, st)]);
  } catch (_) { err('process_fail'); }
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

//   送信権（§7-3）：即時の転送も見回りも同じ関数を通す
export async function claimOutbox(env, eventId, now) {
  const r = await env.DB.prepare(`UPDATE line_wh_outbox SET lease_until = ?, attempts = attempts + 1
      WHERE event_id = ? AND (lease_until IS NULL OR lease_until < ?) RETURNING event_id, attempts, ev_json, created_at`)
    .bind(now + OUTBOX_LEASE_MS, eventId, now).all();
  const row = rowsOf(r)[0];
  return row ? { id: String(row.event_id), attempts: Number(row.attempts), evJson: String(row.ev_json), createdAt: Number(row.created_at) } : null;
}
function outboxDone(id, now) {
  return [S(`DELETE FROM line_wh_outbox WHERE event_id = ?`, id),
    S(`UPDATE line_wh_seen SET state = 'done', done_at = ? WHERE event_id = ? AND route = 'outbox' AND state = 'open'`, now, id)];
}
function outboxGiveUp(id, now, reason) {
  return [S(`DELETE FROM line_wh_outbox WHERE event_id = ?`, id),
    S(`UPDATE line_wh_seen SET state = 'failed', reason = ?, done_at = ? WHERE event_id = ? AND route = 'outbox' AND state = 'open'`, reason, now, id)];
}
function outboxRelease(id, nextAt) {
  return [S(`UPDATE line_wh_outbox SET next_at = ?, lease_until = NULL WHERE event_id = ?`, nextAt, id)];
}

async function runForward(env, list, destination, st) {
  if (!list.length) return;
  const sendable = [];
  for (const x of list) {
    try {
      if (!x.id) sendable.push({ x, kind: 'noid' });
      else if (x.route === 'fwd') { if (await claimProcessing(env, x)) sendable.push({ x, kind: 'fwd' }); else st.add('late_start'); }
      else if (x.route === 'outbox') {
        //   claim は送信権としてだけ使い、束には受けたときの元のイベント（replyToken つき）を入れる
        const c = await claimOutbox(env, x.id, _deps.now());
        if (c) sendable.push({ x, kind: 'outbox', c });
      }
    } catch (_) { err('claim_fail'); }
  }
  if (!sendable.length) return;
  const perf = new Perf('転送', null);
  const r = await forwardToGas(env, sendable.map((s) => s.x.ev), destination);
  perf.mark('転送');
  await perf.save(env, null);
  const now = _deps.now();
  st.add(r.key);
  const stmts = [];
  if (r.ok) {
    for (const s of sendable) {
      if (s.kind === 'outbox') stmts.push(...outboxDone(s.x.id, now));
    }
  } else {
    let lost = 0;
    for (const s of sendable) {
      if (s.kind === 'outbox') stmts.push(...outboxRelease(s.x.id, now + OUTBOX_BACKOFF_MIN[0] * 60000));
      else if (r.key !== 'fwd_timeout') lost++;
    }
    st.add('fwd_lost_msg', lost);
  }
  try { await batch(env, stmts); } catch (_) { err('fwd_record_fail'); }
  for (const s of sendable) if (s.kind === 'fwd') await finishSeen(env, s.x, r.ok ? 'done' : 'failed', r.ok ? null : r.key, st);
}

// ================================================================ 体重の処理（§6）
//   ★会員ごとに並べて、会員どうしは並行に処理する（1人の返信の遅れで他の会員が waitUntil の30秒を超えないように・関門② 中3）。
//     同じ会員の中は受けた順（待ち・二度押しの順序を保つ）
async function runWorkerEvents(env, list, st) {
  const byCid = new Map();
  for (const x of list) { if (!byCid.has(x.cid)) byCid.set(x.cid, []); byCid.get(x.cid).push(x); }
  await Promise.all([...byCid.values()].map((xs) => runWorkerSeq(env, xs, st)));
}
async function runWorkerSeq(env, list, st) {
  for (const x of list) {
    let got = false;
    try { got = await claimProcessing(env, x); } catch (_) { got = false; err('claim_fail'); }
    if (!got) { st.add('late_start'); continue; }
    const isTap = x.ev.type === 'postback';
    const perf = new Perf(isTap ? 'タップ' : 'メッセージ', x.ev);
    const o = { write: false, reply: null };
    try {
      if (isTap) await onPostback(env, x.ev, x.cid, perf, o);
      else await onMessage(env, x.ev, x.cid, perf, o);
    } catch (_) { o.write = true; err('worker_fail'); }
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

async function logWeight(env, cid, kg, eventId, today, perf) {
  const before = await bodyLive(env, cid, 60);
  const wasToday = !!(before && (before.rows || []).some((r) => r.d === today && r.w));
  //   ★GAS と同じく JSON を通した値で書く（NaN は null になる＝/body/write と同じ答え）
  const payload = JSON.parse(JSON.stringify({ op: 'addWeight', channel: 'line', customerId: String(cid), date: today, weightKg: kg,
    clientReqId: String(eventId ? eventId + ':w' : ('w:' + cid + ':' + today + ':' + kg)).slice(0, 128) }));
  const w = await bodyWrite(env, payload);
  if (!w.body || !w.body.ok) throw new Error('BODY_WRITE_FAILED');
  perf.mark('保存');
  return LB.maWeightReplyFromLive_(before, today, kg, wasToday);
}

async function logFat(env, cid, pct, eventId, today, perf) {
  const live = await bodyLive(env, cid, 60);
  const rows = (live && live.rows) || [];
  const todayRow = rows.filter((r) => r.d === today)[0] || null;
  //   §6-4：その日の体重は D1 の今日の行だけ（シートの写しは見ない）
  const known = (todayRow && todayRow.w) || null;
  const prevLeanRow = rows.filter((r) => r.d !== today && r.lean).sort((a, b) => (a.d < b.d ? 1 : -1))[0] || null;
  const payload = JSON.parse(JSON.stringify({ op: 'addFat', channel: 'line', customerId: String(cid), date: today, fatPct: pct, knownWeightKg: known,
    clientReqId: String(eventId ? eventId + ':f' : ('f:' + cid + ':' + today + ':' + pct)).slice(0, 128) }));
  const w = await bodyWrite(env, payload);
  perf.mark('保存');
  if (!w.body.ok && w.body.code === 'NEED_WEIGHT_FIRST') return LB.TXT.needWeight;
  if (!w.body.ok) throw new Error('BODY_WRITE_FAILED');
  const kg = Number(w.body.result && w.body.result.weightKg) || known, lean = Number(w.body.result && w.body.result.leanKg);
  return LB.fatReplyText(pct, kg, lean, prevLeanRow);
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
//   読んだら消す（maClearAwait_ と同じ）。期限切れは無いものとして扱う
async function takeAwait(env, cid) {
  const r = await env.DB.prepare(`DELETE FROM line_body_state WHERE k = ? RETURNING v, expires_at`).bind('await:' + cid).all();
  const row = rowsOf(r)[0];
  return row && Number(row.expires_at) > _deps.now() ? String(row.v) : null;
}

async function onMessage(env, ev, cid, perf, o) {
  const text = String(ev.message.text || '').trim();
  const today = LB.jstToday(_deps.now());
  const eid = ev.webhookEventId || '';
  try {
    if (LB.MA_TRIGGER.test(text)) {
      perf.mark('会員照合');
      const prev = LB.lastOf(await bodyLive(env, cid, 0), 'w');
      perf.mark('前回値');
      return send(env, ev, [LB.weightCard(prev)], perf, o);
    }
    const awaiting = await takeAwait(env, cid);
    if (awaiting === 'f') {
      const pct = LB.maParsePercent_(text);
      if (pct === null) return send(env, ev, txt(LB.TXT.badF), perf, o);
      return send(env, ev, txt(await logFat(env, cid, pct, eid, today, perf)), perf, o);
    }
    if (awaiting === 'w') {
      const kgm = LB.maParseWeight_(text);
      if (kgm === null) return send(env, ev, txt(LB.TXT.badW), perf, o);
      const rm = await logWeight(env, cid, kgm, eid, today, perf);
      return send(env, ev, [LB.textMsg(LB.maBuildWeightReply_(kgm, rm)), LB.askFatMsg()], perf, o);
    }
    const kg = LB.maParseWeight_(text);
    if (kg === null) return;                          // 体重に見えない（待ちが切れた等）＝返信しない（GAS も false を返す）
    const res = await logWeight(env, cid, kg, eid, today, perf);
    return send(env, ev, txt(LB.maBuildWeightReply_(kg, res)), perf, o);
  } catch (_) {
    o.write = true;
    return send(env, ev, txt(LB.TXT.msgError), perf, o);
  }
}

async function onPostback(env, ev, cid, perf, o) {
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
      try { res = await logWeight(env, cid, kg, eid, today, perf); } catch (e) { await releaseOnce(env, cid, 'w' + today + kg); throw e; }
      return send(env, ev, [LB.textMsg(LB.maBuildWeightReply_(kg, res)), LB.askFatMsg()], perf, o);
    }
    if (q.ma === 'askfat') {
      if (!(await claimOnce(env, cid, 'askfat' + today, ONCE_ASKFAT_SEC))) return;
      const prevFat = LB.lastOf(await bodyLive(env, cid, 0), 'pbf');
      return send(env, ev, [LB.fatCard(prevFat)], perf, o);
    }
    if (q.ma === 'f') {
      const pct = parseFloat(q.v);
      if (!(await claimOnce(env, cid, 'f' + today + pct, ONCE_W_SEC))) return;
      let fr;
      try { fr = await logFat(env, cid, pct, eid, today, perf); } catch (e) { await releaseOnce(env, cid, 'f' + today + pct); throw e; }
      return send(env, ev, txt(fr), perf, o);
    }
    if (q.ma === 'done') return send(env, ev, txt(LB.TXT.done), perf, o);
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

async function ownerTargets(env) {
  const r = await env.DB.prepare(`SELECT DISTINCT line_user_id AS u FROM trainers
      WHERE role = 'owner' AND active = 1 AND line_user_id IS NOT NULL AND line_user_id <> '' ORDER BY line_user_id LIMIT 3`).all();
  return rowsOf(r).map((x) => String(x.u));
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
  let ok = 0;
  if (hasToken(env)) {
    const to = await ownerTargets(env);
    for (const u of to) {
      const s = await lineApi(env, '/push', { to: u, messages: [{ type: 'text', text }] });
      if (s === 200) ok++; else st.add('alert_fail');
    }
    if (!to.length) st.add('alert_fail');
  } else st.add('alert_fail');
  if (ok > 0) {
    await env.DB.prepare(`UPDATE line_wh_alert SET last_sent_at = ?, n_day = n_day + 1, lease_until = NULL WHERE kind = ?`).bind(now, kind).run();
    st.add('alert_sent');
    return true;
  }
  await env.DB.prepare(`UPDATE line_wh_alert SET lease_until = NULL WHERE kind = ?`).bind(kind).run();
  return false;
}

export async function runLineCron(env, nowArg) {
  const now = nowArg == null ? _deps.now() : nowArg;
  const st = new Stats(now);
  const step = async (name, fn) => { try { await fn(); } catch (_) { err('cron_' + name); } };

  // 1. outbox の期限の来た行を5件まで送り直す（replyToken なしの最小の形）
  await step('outbox', async () => {
    const due = rowsOf(await env.DB.prepare(`SELECT event_id FROM line_wh_outbox WHERE next_at <= ? AND (lease_until IS NULL OR lease_until < ?)
        ORDER BY next_at LIMIT 5`).bind(now, now).all());
    for (const d of due) {
      const c = await claimOutbox(env, String(d.event_id), now);
      if (!c) continue;
      let ev = null;
      try { ev = JSON.parse(c.evJson); } catch (_) { ev = null; }
      const r = ev ? await forwardToGas(env, [ev], '') : { ok: false, key: 'fwd_http' };
      const t = _deps.now();
      if (r.ok) { st.add('fwd_retry_ok'); await batch(env, outboxDone(c.id, t)); continue; }
      st.add(r.key);
      const unconfKeep = r.key === 'fwd_unconfigured' && t - c.createdAt < UNCONF_KEEP_MS;
      if (!unconfKeep && (c.attempts >= OUTBOX_MAX_ATTEMPTS || r.key === 'fwd_unconfigured')) {
        st.add('fwd_gave_up'); await batch(env, outboxGiveUp(c.id, t, r.key)); continue;
      }
      const gapMin = unconfKeep ? 5 : OUTBOX_BACKOFF_MIN[Math.min(c.attempts, OUTBOX_BACKOFF_MIN.length) - 1];
      await batch(env, outboxRelease(c.id, t + gapMin * 60000));
    }
  });

  // 2. 止まった受付を数える（route＝outbox は outbox の持ち主が動かす＝ここでは数えない）
  await step('lost', async () => {
    const r = await env.DB.prepare(`UPDATE line_wh_seen SET state = 'lost', reason = 'lost', done_at = ?
        WHERE route IN ('worker', 'fwd') AND state IN ('open', 'processing') AND at < ? RETURNING route`).bind(now, now - LOST_MS).all();
    for (const x of rowsOf(r)) st.add(x.route === 'worker' ? 'worker_lost' : 'fwd_lost_msg');
  });

  // 3. 掃除（1回につき各100行まで）
  await step('clean', async () => {
    await batch(env, [
      S(`DELETE FROM line_wh_seen WHERE event_id IN (SELECT event_id FROM line_wh_seen WHERE at < ? LIMIT 100)`, now - 3 * DAY_MS),
      S(`DELETE FROM line_body_state WHERE k IN (SELECT k FROM line_body_state WHERE expires_at <= ? LIMIT 100)`, now),
      S(`DELETE FROM line_wh_stat WHERE rowid IN (SELECT rowid FROM line_wh_stat WHERE day < ? LIMIT 100)`, LB.jstToday(now - 30 * DAY_MS)),
      S(`DELETE FROM line_perf_log WHERE id IN (SELECT id FROM line_perf_log WHERE at < ? LIMIT 100)`, now - 30 * DAY_MS),
    ]);
  });

  // 4. 心拍
  st.max('cron_last_at', now);
  await st.flush(env);
  const st2 = new Stats(now);

  // 5. 警報と開通の知らせ
  await step('alert', async () => {
    const day = LB.jstToday(now);
    const m = {};
    for (const x of rowsOf(await env.DB.prepare(`SELECT key, n FROM line_wh_stat WHERE day = ?`).bind(day).all())) m[x.key] = Number(x.n) || 0;
    const ob = await env.DB.prepare(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM line_wh_outbox`).first();
    const stale = ob && Number(ob.n) > 0 && ob.oldest != null && now - Number(ob.oldest) > 30 * 60000 ? Number(ob.n) : 0;
    const g = (k) => m[k] || 0;
    const c = { fwd: g('fwd_lost_msg') + g('fwd_gave_up') + g('fwd_unconfigured') + g('fwd_timeout') + stale,
      reply: g('reply_fail'), write: g('write_fail') + g('worker_lost') };
    if (g('fwd_gave_up') + g('fwd_unconfigured') + stale > 0) await sendAlert(env, 'fwd', pushText('fwd', c), now, st2);
    if (g('reply_fail') + g('write_fail') + g('worker_lost') + g('fwd_lost_msg') + g('fwd_timeout') > 0) await sendAlert(env, 'worker', pushText('worker', c), now, st2);
    if (hasToken(env)) await sendAlert(env, 'hello1', pushText('hello1'), now, st2);
    const tot = {};
    for (const x of rowsOf(await env.DB.prepare(`SELECT key, SUM(n) AS n FROM line_wh_stat GROUP BY key`).all())) tot[x.key] = Number(x.n) || 0;
    const T = (k) => tot[k] || 0;
    if (T('recv') > 0 && hasToken(env)) {
      await sendAlert(env, 'hello2', pushText('hello2', { recv: T('recv'), ok: T('fwd_ok') + T('fwd_retry_ok'),
        fail: T('fwd_http') + T('fwd_gas_false') + T('fwd_timeout') + T('fwd_unconfigured') + T('fwd_lost_msg') + T('fwd_gave_up') + T('reply_fail') + T('write_fail') + T('worker_lost') }), now, st2);
    }
  });
  await st2.flush(env);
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
  const ob = await env.DB.prepare(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM line_wh_outbox`).first();
  const perf = rowsOf(await env.DB.prepare(`SELECT start_ms, total_ms FROM line_perf_log WHERE tag IN ('メッセージ', 'タップ') ORDER BY id DESC LIMIT 30`).all());
  const med = (a) => { const b = a.filter((v) => v != null).map(Number).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; };
  const recvToday = (stat[days[0]] && stat[days[0]].recv) || 0;
  return {
    ok: true, build: LINE_WH_BUILD,
    switch: bodyWorkerOn(env),
    keys: { secret: !!env.LINE_CHANNEL_SECRET, token: hasToken(env), gasUrl: !!gasUrl(env) },
    tester_n: Number(testers && testers.n) || 0,
    stat,
    last_recv_min: minAgo(await tmax('last_recv_at')),
    cron_last_min: minAgo(await tmax('cron_last_at')),
    outbox: { n: Number(ob && ob.n) || 0, oldest_min: ob && ob.oldest != null ? minAgo(Number(ob.oldest)) : null },
    perf: { n: perf.length, start_med: med(perf.map((p) => p.start_ms)), code_med: med(perf.map((p) => p.total_ms)) },
    est_writes_today: recvToday * 6 + 300,
  };
}
