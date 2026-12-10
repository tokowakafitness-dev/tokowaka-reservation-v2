// 設計98 録音・AI の同意をトレーナーが口頭で確かめて記録する：本物の SQLite に全 migration を流し、入口（index.js）から通す・2026-12-10
//   実行: node worker/test/consent-verbal.test.js
//
//   ★身代わりは fetch（Anthropic API）だけ。同意の無い会員で呼ばれないことを確かめる
//   ★会員・トレーナーは架空（甲野一郎・乙川二郎 等）。customer_id は C1〜C5

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { isAllowed } from '../src/perms.js';
import { CONSENT_DOCS, CONSENT_VALID_REC } from '../src/lib/consent-docs.js';
import { buildKarteAiHealth } from '../src/lib/karte-ai-health.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');
const ROOT = join(W, '..');
const ORIGIN = 'https://reservation.tokowaka-gym.com';
const CHANNEL = '1234567890';
const HV = CONSENT_DOCS.health.ver, RV = CONSENT_DOCS.rec_ai.ver;

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

// ---------------- D1（実物の SQLite・全 migration）----------------
const db = new DatabaseSync(':memory:');
db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
}
let dbFail = null;   // この文字列を含む SQL で例外
const exec = (q, args, how) => {
  if (dbFail && q.indexOf(dbFail) >= 0) throw new Error('D1 down');
  const st = db.prepare(q);
  if (how === 'first') { const r = st.get(...args); return r === undefined ? null : Object.assign({}, r); }
  if (how === 'all') return { results: st.all(...args).map((r) => Object.assign({}, r)) };
  const r = st.run(...args);
  return { meta: { changes: Number(r.changes) } };
};
const env = { LINE_CHANNEL_ID: CHANNEL, _kv: {} };
env.KV = { async get(k, t) { const v = env._kv[k]; return v == null ? null : (t === 'json' ? JSON.parse(v) : v); }, async put(k, v) { env._kv[k] = v; } };
env.DB = {
  prepare(q) { return { _q: q, _args: [], bind(...a) { this._args = a; return this; }, async run() { return exec(q, this._args, 'run'); }, async first() { return exec(q, this._args, 'first'); }, async all() { return exec(q, this._args, 'all'); } }; },
  async batch(stmts) { db.exec('BEGIN'); try { const o = stmts.map((s) => exec(s._q, s._args, 'run')); db.exec('COMMIT'); return o; } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; } },
};
const q1 = (sql, ...a) => { const r = db.prepare(sql).get(...a); return r ? Object.assign({}, r) : null; };
const qa = (sql, ...a) => db.prepare(sql).all(...a).map((r) => Object.assign({}, r));

// ---------------- トークン ----------------
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
env._kv['jwks:line'] = JSON.stringify({ keys: [{ ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'ES256' }] });
async function token(sub, iatAge = 0) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'k1', typ: 'JWT' }));
  const pl = b64u(JSON.stringify({ iss: 'https://access.line.me', aud: CHANNEL, sub, exp: now + 3600, iat: now - iatAge }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(h + '.' + pl));
  return h + '.' + pl + '.' + b64u(sig);
}

// ---------------- 見本（架空）----------------
db.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('A', '乙川 二郎', 'U_TA', 'owner', 1), ('T2', '丁村 三郎', 'U_T2', 'trainer', 1), ('T9', '戊田 四郎', 'U_T9', 'trainer', 0)`);
const custs = [['C1', 'A'], ['C2', 'T2'], ['C3', 'A'], ['C4', 'A'], ['C5', ''], ['C6', 'A'], ['C7', 'A'], ['C8', 'A']];
for (const [id, t] of custs) db.exec(`INSERT INTO customers (customer_id, name, kana, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('${id}', '甲野 一郎', 'コウノ イチロウ', 'U_${id}', '${t}', 1, 1)`);
const now0 = Date.now();
db.exec(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('customers', ${now0}, 5, 1), ('trainers', ${now0}, 2, 1), ('reservations', ${now0}, 0, 1)`);
const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
for (const [id] of custs) db.prepare(`INSERT INTO member_home (customer_id, payload, computed_at) VALUES (?, ?, ?)`).run(id, JSON.stringify({ currentMonth: today.slice(0, 7), current: { type: null } }), Date.now());

// ---------------- Anthropic の身代わり ----------------
const calls = [];
globalThis.fetch = async (url, opt) => {
  calls.push(String(url));
  return { status: 200, json: async () => ({ stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify({ exercises: [], coaching: [], hearing: [], caution: [], member_message: '', member_todo: [] }) }] }) };
};
// ---------------- console ----------------
const logs = [];
const origErr = console.error;
console.error = (...a) => logs.push(a.map(String).join(' '));

async function call(sub, action, body = {}, o = {}) {
  const tok = await token(sub, o.iatAge || 0);
  const headers = { 'Content-Type': 'application/json' };
  if (o.origin !== null) headers.Origin = o.origin || ORIGIN;
  const path = action === 'k_aiDraft' ? '/karte/ai-draft' : '/';
  const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers, body: JSON.stringify({ action, idToken: tok, ...body }) }), env, { waitUntil() {} });
  const raw = await res.text();
  let j = {}; try { j = JSON.parse(raw); } catch (_) {}
  return { status: res.status, raw, ...j };
}
const setMode = (m, list) => { env.MEMBER_CONSENT = m; env.MEMBER_CONSENT_TRAINERS = list || ''; };
const save = (sub, answers, vers, o) => call(sub, 'm_saveConsent', { answers, vers: vers || Object.fromEntries(Object.keys(answers).map((k) => [k, CONSENT_DOCS[k].ver])) }, o);
const counts = () => ({ c: q1('SELECT COUNT(*) n FROM karte_consent').n, r: q1('SELECT COUNT(*) n FROM karte_consent_rec').n,
                        l: q1('SELECT COUNT(*) n FROM karte_consent_log').n, a: q1('SELECT COUNT(*) n FROM karte_consent_answers').n });

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
void createHash; void isAllowed; void CONSENT_VALID_REC; void buildKarteAiHealth; void HV; void qa;

// ================= 設計98 =================
let n = 0; const rid = () => 'req-verbal-' + String(++n).padStart(4, '0');
const verbal = (sub, cid, o = {}) => call(sub, 'k_saveConsent', Object.assign({ customerId: cid, kind: 'rec_ai', state: 'agreed', method: 'staff_verbal', docVer: RV, readAloud: true, clientReqId: o.crid || rid() }, o.body || {}), o);
const recRow = (cid) => q1('SELECT state, method, recorded_by, doc_ver, changed_at FROM karte_consent_rec WHERE customer_id = ?', cid);
const staffN = () => q1('SELECT COUNT(*) n FROM karte_consent_staff').n;
Object.assign(env, { KARTE_AI_DRAFT: 'on', ANTHROPIC_API_KEY: 'TEST-KEY-NOT-REAL' });
setMode('off');
const send = (cid) => call('U_T2', 'k_aiDraft', { customerId: cid, text: '20キロで10回', known: [] });

// V1 スイッチ off
{
  delete env.KARTE_CONSENT_VERBAL;
  const c0 = counts(), s0 = staffN();
  const r = await verbal('U_TA', 'C1');
  env.KARTE_CONSENT_VERBAL = 'ON';   // 厳密一致でない
  const r2 = await verbal('U_TA', 'C1');
  const sm = await call('U_TA', 'k_summary', { customerId: 'C1' });
  delete env.KARTE_CONSENT_VERBAL;
  const sm0 = await call('U_TA', 'k_summary', { customerId: 'C1' });
  ok('V1 ★スイッチ off（未設定・"ON"）：口頭の同意は今どおり 400 method・何も書かない・k_summary に recVerbal なし', r.status === 400 && r.detail === 'method' && r2.status === 400 && r2.detail === 'method'
     && same(counts(), c0) && staffN() === s0 && sm.recVerbal === undefined && sm0.recVerbal === undefined && sm0.status === 200, JSON.stringify([r.raw, r2.raw]));
  const old = await call('U_TA', 'k_saveConsent', { customerId: 'C1', kind: 'rec_ai', state: 'agreed', clientReqId: rid() });
  ok('V1b off：method なしの rec_ai agreed は今どおり 400 rec_ai', old.status === 400 && old.detail === 'rec_ai');
}

env.KARTE_CONSENT_VERBAL = 'on';
// V2 誰が記録できるか
{
  const cust = await verbal('U_C1', 'C1');
  ok('V2 会員本人（customer）は 403・何も書かない', cust.status === 403 && staffN() === 0);
  const ghost = await verbal('U_TA', 'C999');
  ok('V2b 会員でない customerId は 404', ghost.status === 404 && staffN() === 0);
  const noOrigin = await verbal('U_TA', 'C1', { origin: null });
  ok('V2c Origin が無い書き込みは 403', noOrigin.status === 403 && staffN() === 0);
  const gone = await verbal('U_T9', 'C1');
  const stranger = await verbal('U_X9', 'C1');
  ok('V2d ★辞めたトレーナー（active 0）・知らない LINE は記録できない（4xx・何も書かない）', gone.status >= 400 && gone.status < 500 && stranger.status >= 400 && stranger.status < 500 && staffN() === 0 && !recRow('C1'), JSON.stringify([gone.status, stranger.status]));
}

// V3 記録（担当でないトレーナー T2 が C1〔担当 A〕を）・AI が通る
{
  const n0 = calls.length;
  const before = await send('C1');
  ok('V3a ★記録の前：AI は 403 NO_CONSENT・Anthropic を呼ばない', before.status === 403 && before.code === 'NO_CONSENT' && calls.length === n0);
  logs.length = 0;
  const r = await verbal('U_T2', 'C1');
  const row = recRow('C1');
  const st = q1(`SELECT customer_id, kind, how, confirm, doc_ver, trainer_id, at FROM karte_consent_staff WHERE customer_id = 'C1'`);
  const lg = q1(`SELECT state, method, recorded_by, at FROM karte_consent_log WHERE customer_id = 'C1' AND kind = 'rec_ai'`);
  ok('V3 ★担当でないトレーナーも記録できる：rec（agreed・method NULL・recorded_by T2・現行の版）', r.status === 200 && row && row.state === 'agreed' && row.method === null && row.recorded_by === 'T2' && row.doc_ver === RV, r.raw);
  ok('V3b ★証拠：staff（rec_ai・staff_verbal・read_aloud・版・T2・時刻＝rec と同じ）・log（method staff_verbal）', st && st.kind === 'rec_ai' && st.how === 'staff_verbal' && st.confirm === 'read_aloud' && st.doc_ver === RV && st.trainer_id === 'T2' && st.at === row.changed_at
     && lg && lg.state === 'agreed' && lg.method === 'staff_verbal' && lg.recorded_by === 'T2' && lg.at === row.changed_at, JSON.stringify([st, lg]));
  ok('V3c karte_consent_answers には書かない（会員の回答の意味を変えない）', counts().a === 0);
  ok('V3d console に customer_id・trainer_id が出ない', !/C1|T2/.test(logs.join('\n')), logs.join(' | '));
  const after = await send('C1');
  ok('V3e ★記録の後：AI は通る（取り方に依らない）', after.status === 200 && calls.length === n0 + 1, after.raw.slice(0, 200));
  const sm = await call('U_TA', 'k_summary', { customerId: 'C1' });
  ok('V3f k_summary：recConsent.how=staff_verbal・byMember 偽・current 真・版は recConsent に無い', sm.recConsent.how === 'staff_verbal' && sm.recConsent.byMember === false && sm.recConsent.current === true && !('docVer' in sm.recConsent) && !('doc_ver' in sm.recConsent));
  const D = CONSENT_DOCS.rec_ai;
  ok('V3g recVerbal は会員画面と同じ文面・同じ版', sm.recVerbal && sm.recVerbal.ver === D.ver && sm.recVerbal.title === D.title && same(sm.recVerbal.paragraphs, D.paragraphs) && sm.recVerbal.check === D.check);
}

// V4 形・版
{
  const c0 = counts(), s0 = staffN();
  const dv = await verbal('U_TA', 'C3', { body: { docVer: 'rec_ai-2026-11-12' } });
  const ra = await verbal('U_TA', 'C3', { body: { readAloud: 'yes' } });
  const nd = await verbal('U_TA', 'C3', { body: { docVer: null } });
  ok('V4 ★版が違えば 409 DOC_CHANGED／読み上げの確かめ（readAloud:true）・版が無ければ 400・何も書かない', dv.status === 409 && dv.code === 'DOC_CHANGED' && ra.status === 400 && nd.status === 400 && same(counts(), c0) && staffN() === s0, JSON.stringify([dv.raw, ra.raw, nd.raw]));
  const m2 = await call('U_TA', 'k_saveConsent', { customerId: 'C3', kind: 'rec_ai', state: 'agreed', method: 'paper', clientReqId: rid() });
  ok('V4b rec_ai の agreed は staff_verbal 以外の取り方では 400', m2.status === 400 && same(counts(), c0));
}

// V5 有効な同意があれば上書きしない・replay
{
  db.exec(`INSERT OR REPLACE INTO karte_consent_rec (customer_id, state, changed_at, method, recorded_by, doc_ver) VALUES ('C4', 'agreed', 5, 'line', '@member', '${RV}')`);
  const c0 = counts(), s0 = staffN();
  const r = await verbal('U_TA', 'C4');
  ok('V5 ★会員本人の有効な同意があれば 409 CONFLICT・上書きしない', r.status === 409 && r.code === 'CONFLICT' && recRow('C4').recorded_by === '@member' && same(counts(), c0) && staffN() === s0);
  const again = await verbal('U_TA', 'C1');
  ok('V5b 口頭の同意を重ねても CONFLICT（二重に作らない）', again.status === 409 && staffN() === 1);
  const crid = rid();
  const a1 = await verbal('U_TA', 'C6', { crid });
  delete env.KARTE_CONSENT_VERBAL;
  const a2 = await verbal('U_TA', 'C6', { crid });
  env.KARTE_CONSENT_VERBAL = 'on';
  ok('V5c ★同じ clientReqId の再送は、スイッチを off にした後でも replay（保存済みを返す）', a1.status === 200 && a2.status === 200 && a2.replayed === true && q1(`SELECT COUNT(*) n FROM karte_consent_staff WHERE customer_id = 'C6'`).n === 1, JSON.stringify([a1.raw, a2.raw]));
}

// V6 撤回済み・古い版からは記録できる（古い版の会員の同意は口頭で現行の版へ）
{
  db.exec(`INSERT OR REPLACE INTO karte_consent_rec (customer_id, state, changed_at, method, recorded_by, doc_ver) VALUES ('C7', 'revoked', 5, 'line', '@member', '${RV}')`);
  db.exec(`INSERT OR REPLACE INTO karte_consent_rec (customer_id, state, changed_at, method, recorded_by, doc_ver) VALUES ('C8', 'agreed', 5, 'line', '@member', 'rec_ai-2026-11-12')`);
  const a = await verbal('U_TA', 'C7'); const b = await verbal('U_TA', 'C8');
  ok('V6 撤回済み・古い版の同意からは口頭で現行の版を記録できる', a.status === 200 && b.status === 200 && recRow('C7').state === 'agreed' && recRow('C8').doc_ver === RV && recRow('C8').recorded_by === 'A');
}

// V7 撤回（会員画面・店頭）は口頭の同意にも効く・AI は止まる
{
  setMode('off');   // 勧誘を止めていても撤回はできる（I-CS5）
  const my = await call('U_C1', 'm_myConsent');
  ok('V7 ★MEMBER_CONSENT off でも口頭で同意した会員は revoke_only で状態が見え、ask に出ない', my.status === 200 && my.mode === 'revoke_only' && my.state.rec_ai.state === 'agreed' && my.state.rec_ai.current === true && (my.ask || []).length === 0, (my.raw || '').slice(0, 300));
  const flag = await call('U_C1', 'c_memberStatus');
  const rv = await save('U_C1', { rec_ai: 'revoked' });
  const n0 = calls.length;
  const ai = await send('C1');
  ok('V7b ★会員画面の撤回が効く・その後 AI は 403（呼ばない）', rv.status === 200 && recRow('C1').state === 'revoked' && ai.status === 403 && ai.code === 'NO_CONSENT' && calls.length === n0, JSON.stringify([rv.raw, ai.raw]));
  const shop = await call('U_TA', 'k_saveConsent', { customerId: 'C7', kind: 'rec_ai', state: 'revoked', clientReqId: rid() });
  const ai2 = await send('C7');
  ok('V7c 店頭の撤回も効く・AI は 403', shop.status === 200 && recRow('C7').state === 'revoked' && ai2.status === 403);
  const sm = await call('U_TA', 'k_summary', { customerId: 'C1' });
  ok('V7d 撤回の後の k_summary：revoked・how なし・recVerbal はある（もう一度口頭で記録できる）', sm.recConsent.state === 'revoked' && sm.recConsent.how === undefined && !!sm.recVerbal);
  void flag;
}

// V8 取り方を推測しない
{
  db.exec(`INSERT OR REPLACE INTO karte_consent_rec (customer_id, state, changed_at, method, recorded_by, doc_ver) VALUES ('C5', 'agreed', 77, NULL, 'A', '${RV}')`);
  const sm = await call('U_TA', 'k_summary', { customerId: 'C5' });
  ok('V8 ★証拠の行が無い trainer_id の agreed は how を付けない（recorded_by から推測しない）', sm.status === 200 && sm.recConsent.state === 'agreed' && sm.recConsent.how === undefined);
  db.exec(`UPDATE karte_consent_rec SET recorded_by = '@member', method = 'line' WHERE customer_id = 'C5'`);
  const sm2 = await call('U_TA', 'k_summary', { customerId: 'C5' });
  ok('V8b 会員画面の同意は how=self', sm2.recConsent.how === 'self');
}

// V9 migration
{
  const MIG = readFileSync(join(W, 'migrations/0050_consent_staff.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('V9 0050 は CREATE … IF NOT EXISTS だけ（ALTER しない）', !/ALTER\s+TABLE/i.test(MIG) && (MIG.match(/CREATE (TABLE|INDEX)/g) || []).length === (MIG.match(/CREATE (TABLE|INDEX) IF NOT EXISTS/g) || []).length);
  let twice = true; try { db.exec(readFileSync(join(W, 'migrations/0050_consent_staff.sql'), 'utf8')); } catch (_) { twice = false; }
  ok('V9b 0050 を2回流してもエラーにならない', twice);
  let bad = 0;
  for (const [k, h, cf] of [['health', 'staff_verbal', 'read_aloud'], ['rec_ai', 'self', 'read_aloud'], ['rec_ai', 'staff_verbal', 'none']]) {
    try { db.prepare(`INSERT INTO karte_consent_staff (customer_id, kind, how, confirm, doc_ver, trainer_id, at) VALUES ('C1', ?, ?, ?, 'v', 'A', 1)`).run(k, h, cf); } catch (_) { bad++; }
  }
  ok('V9c ★CHECK：kind・how・confirm の外の値は入らない', bad === 3);
}

console.error = origErr;
console.log(`consent-verbal: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
