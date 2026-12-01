// 設計72 の検査の土台（line-webhook.test.js・gas-line-webhook.test.js が読む）。*.test.js ではない＝run-all は直接走らせない
//   ★D1 は本物の SQLite（schema.sql と全 migration）。LINE と GAS は fetch の身代わり。waitUntil は捕まえて明示的に待つ
//   ★会員・LINE ID・鍵はすべて架空の値
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

export const ownerHash = (cid) => createHash('sha256').update('tokowaka-line-body-only-v1:' + cid).digest('hex');

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');

export function applySchema(db) {
  db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
  for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
  }
}

//   D1 の身代わり。RETURNING の文は results を返す（本物の D1 と同じ）。毎回いったん処理を譲る（応答の前後を区別できるように）
//   env._calls：D1 に触れた回数／env._failRe：当たる文を失敗させる／env._blockRe：当たる文を止める（env._unblock() で流す）
export function makeD1(db, env) {
  const tick = () => new Promise((r) => setImmediate(r));
  const exec = (q, args) => {
    const st = db.prepare(q);
    if (/\bRETURNING\b/i.test(q) || /^\s*(SELECT|WITH)\b/i.test(q)) { const rows = st.all(...args).map((r) => Object.assign({}, r)); return { results: rows, meta: { changes: rows.length } }; }
    const r = st.run(...args);
    return { results: [], meta: { changes: Number(r.changes) } };
  };
  const gate = async (q) => {
    env._calls++;
    await tick();
    if (env._blockRe && env._blockRe.test(q)) { await new Promise((r) => env._blocked.push(r)); }
    if (env._failRe && env._failRe.test(q)) throw new Error('D1_ERROR');
  };
  return {
    prepare(q) {
      return { _q: q, _args: [], bind(...a) { this._args = a; return this; },
        async run() { await gate(q); return exec(q, this._args); },
        async all() { await gate(q); return exec(q, this._args); },
        async first() { await gate(q); const r = db.prepare(q).get(...this._args); return r === undefined ? null : Object.assign({}, r); } };
    },
    async batch(stmts) {
      env._calls++;
      await tick();
      for (const s of stmts) {
        if (env._failRe && env._failRe.test(s._q)) throw new Error('D1_ERROR');
        if (env._blockRe && env._blockRe.test(s._q)) await new Promise((r) => env._blocked.push(r));
      }
      db.exec('BEGIN');
      try { const out = stmts.map((s) => exec(s._q, s._args)); db.exec('COMMIT'); return out; }
      catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
    },
  };
}

export function makeEnv(opt = {}) {
  const db = opt.db || new DatabaseSync(opt.file || ':memory:');
  if (!opt.noSchema) applySchema(db);
  const env = { LINE_CHANNEL_ID: '1234567890', SHARED_SECRET: 'TEST-INGEST', _db: db, _calls: 0, _blocked: [], _kv: {},
    LINE_CHANNEL_SECRET: 'test-channel-secret-0000', LINE_CHANNEL_ACCESS_TOKEN: 'test-access-token-0000',
    GAS_WEBHOOK_URL: 'https://script.google.com/macros/s/AKfyTEST000/exec?type=webhook&whToken=WHTOKEN-MARK-0000',
    LINE_BODY_WORKER: 'on', LINE_BODY_WORKER_ONLY: ownerHash('C1'), ...(opt.vars || {}) };
  env._unblock = () => { const b = env._blocked.splice(0); b.forEach((r) => r()); env._blockRe = null; };
  env.DB = makeD1(db, env);
  env.KV = { async get(k) { return env._kv[k] == null ? null : env._kv[k]; }, async put(k, v) { env._kv[k] = v; } };
  return env;
}

//   見本の会員・オーナー（架空）。C1 がテスター
export function seed(db, opt = {}) {
  db.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES
    ('OWN', '見本店主', 'U_OWNER_0001', 'owner', 1), ('t1', '見本一郎', 'U_T1_0001', 'trainer', 1)`);
  db.exec(`INSERT INTO customers (customer_id, name, line_user_id, created_at, updated_at) VALUES
    ('C1', '見本会員一', 'U_TESTER_0001', 1, 1), ('C2', '見本会員二', 'U_MEMBER_0002', 1, 1)`);
  //   体の記録は切り替え済み（凍結が verified）の前提（設計28・GUARD_READY）
  db.exec(`INSERT INTO body_freeze (freeze_id, state, counts_json, hashes_json, copied_json, started_at) VALUES ('fz-test-01', 'verified', '{}', '{}', '{}', 1)`);
  if (opt.testers !== false) db.exec(`INSERT INTO line_body_testers (customer_id, updated_at) VALUES ('C1', 1)`);
}

export async function sign(secret, bodyStr) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(bodyStr));
  return Buffer.from(mac).toString('base64');
}

//   fetch の身代わり。LINE の reply/push と GAS を捕まえる。gas(bodyObj, n) → { status, body, delayMs, throwName } を返す関数で振る舞いを決める
export function makeNet(clock) {
  const net = { reply: [], push: [], gas: [], gasRaw: [], gasBytes: [], gasHeaders: [], gasUrls: [], other: [],
    replyStatus: () => 200, pushStatus: () => 200, gasFn: () => ({ status: 200, body: '{"success":true}' }), hang: null };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://api.line.me/v2/bot/message/reply') { const p = JSON.parse(init.body); net.reply.push(p); return new Response('{}', { status: net.replyStatus(p, net.reply.length) }); }
    if (u === 'https://api.line.me/v2/bot/message/push') { const p = JSON.parse(init.body); net.push.push(p); return new Response('{}', { status: net.pushStatus(p, net.push.length) }); }
    if (u.startsWith('https://script.google.com/')) {
      const bytes = typeof init.body === 'string' ? Buffer.from(init.body, 'utf8') : Buffer.from(init.body instanceof ArrayBuffer ? new Uint8Array(init.body) : init.body);
      net.gasUrls.push(u);
      net.gasRaw.push(bytes.toString('utf8')); net.gasBytes.push(bytes); net.gasHeaders.push({ ...(init.headers || {}) });
      let b = null; try { b = JSON.parse(bytes.toString('utf8')); } catch (_) {}
      net.gas.push(b);
      if (net.hang) await net.hang;
      const r = net.gasFn(b, net.gas.length) || {};
      if (r.delayMs && clock) clock.t += r.delayMs;
      if (r.throwName) { const e = new Error('x'); e.name = r.throwName; throw e; }
      return new Response(r.body == null ? '' : r.body, { status: r.status || 200 });
    }
    net.other.push(u);
    return new Response('', { status: 404 });
  };
  return net;
}

//   入口から webhook を送る。返り値 { status, done }（done＝waitUntil の約束）
export async function postWebhook(worker, env, payload, opt = {}) {
  const bodyStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const headers = opt.noCT ? {} : { 'Content-Type': 'application/json; charset=utf-8' };
  if (opt.sig !== null) headers['X-Line-Signature'] = opt.sig || await sign(opt.secret || env.LINE_CHANNEL_SECRET || 'x', bodyStr);
  const waits = [];
  const res = await worker.fetch(new Request('https://w.example/line/webhook', { method: opt.method || 'POST', headers, body: opt.method === 'GET' ? undefined : bodyStr }), env,
    { waitUntil(p) { waits.push(p); } });
  return { status: res.status, res, done: Promise.all(waits) };
}

let seq = 0;
export function evId() { return '01TESTEVENT' + String(++seq).padStart(15, '0'); }
export const msg = (uid, text, o = {}) => ({ type: 'message', mode: 'active', timestamp: o.ts || 0, source: { type: 'user', userId: uid },
  webhookEventId: o.id === undefined ? evId() : o.id, replyToken: 'rt-' + (++seq), message: { type: 'text', id: 'm' + seq, text } });
export const tap = (uid, data, o = {}) => ({ type: 'postback', mode: 'active', timestamp: o.ts || 0, source: { type: 'user', userId: uid },
  webhookEventId: o.id === undefined ? evId() : o.id, replyToken: 'rt-' + (++seq), postback: { data } });
export const follow = (uid, o = {}) => ({ type: 'follow', mode: 'active', timestamp: o.ts || 0, source: { type: 'user', userId: uid },
  webhookEventId: o.id === undefined ? evId() : o.id, replyToken: 'rt-' + (++seq) });
export const jstMs = (ymd, hh = 9) => Date.parse(ymd + 'T00:00:00Z') - 9 * 3600000 + hh * 3600000;
