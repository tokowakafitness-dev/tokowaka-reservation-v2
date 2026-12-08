// 設計91 会員カルテの種目ごとの推移（Worker）を、本物の SQLite に全 migration を流し、入口（index.js）から通す
//   実行: node worker/test/member-exercise-history.test.js
//   off で何も読まない・返さない／on で出る／規則（本セット・無理やりを除く・ドロップ・補助・13回以上・自重・消した回）／
//   メモ・別の会員の種目が出ない／トレーナーの k_trainingAll と同じ（I-M13）／倒れる向き

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { buildMemberKarte, MEMBER_LIMITS } from '../src/lib/member-karte.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');
const ROOT = join(W, '..');
const ORIGIN = 'https://reservation.tokowaka-gym.com';
const CHANNEL = '1234567890';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

// ---------------- D1 の身代わり（実物の SQLite・全 migration）----------------
//   env._log：実行した SQL を記録する／env._hook(q, args)：検査のために失敗させる・値を差し替える
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
  for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) {
      if (!/duplicate column/.test(e.message)) throw e;
    }
  }
  db.exec('PRAGMA foreign_keys = ON');   // 0001 が切るので戻す（D1 は既定で有効）
  const env = { LINE_CHANNEL_ID: CHANNEL, MEMBER_KARTE_TRAINING: 'on', MEMBER_KARTE_NOTES: 'on', _db: db, _kv: {}, _log: [], _hook: null };
  const exec = (q, args0, how) => {
    let args = args0;
    if (env._hook) { const r = env._hook(q, args); if (r) args = r; }
    env._log.push(q);
    const st = db.prepare(q);
    if (how === 'first') { const r = st.get(...args); return r === undefined ? null : Object.assign({}, r); }
    if (how === 'all') return { results: st.all(...args).map((r) => Object.assign({}, r)) };
    const r = st.run(...args);
    return { meta: { changes: Number(r.changes) } };
  };
  env.KV = { async get(k, t) { const v = env._kv[k]; return v == null ? null : (t === 'json' ? JSON.parse(v) : v); }, async put(k, v) { env._kv[k] = v; } };
  env.DB = {
    prepare(q) {
      return { _q: q, _args: [], bind(...a) { this._args = a; return this; },
               async run() { return exec(q, this._args, 'run'); }, async first() { return exec(q, this._args, 'first'); },
               async all() { return exec(q, this._args, 'all'); } };
    },
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => exec(s._q, s._args, 'run')); db.exec('COMMIT'); return out; }
      catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
    },
  };
  return env;
}
const q1 = (env, sql, ...a) => { const r = env._db.prepare(sql).get(...a); return r ? Object.assign({}, r) : null; };
const qn = (env, sql, ...a) => q1(env, sql, ...a).n;

// ---------------- トークン（ES256）----------------
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pubJwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'ES256' };
async function token(sub) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'k1', typ: 'JWT' }));
  const pl = b64u(JSON.stringify({ iss: 'https://access.line.me', aud: CHANNEL, sub, exp: now + 3600, iat: now }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(h + '.' + pl));
  return h + '.' + pl + '.' + b64u(sig);
}

// ---------------- 見本 ----------------
const env = makeEnv();
env._kv['jwks:line'] = JSON.stringify({ keys: [pubJwk] });
const NOW = Date.now();
const d = env._db;
const jstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const today = jstDay(NOW);
const dayOffset = (n) => jstDay(NOW + n * 86400000);
d.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES
  ('T1', '一郎', 'U_T1', 'trainer', 1), ('T2', '二郎', 'U_T2', 'trainer', 1), ('OWN', '店主', 'U_OWN', 'owner', 1)`);
d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES
  ('C1', '見本一', 'U_C1', 'T1', 1, 1), ('C2', '見本二', 'U_C2', 'T2', 1, 1), ('C3', '見本三', NULL, NULL, 1, 1)`);
const fresh = () => d.exec(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('customers', ${Date.now()}, 3, 1), ('trainers', ${Date.now()}, 3, 1)
  ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`);
fresh();
const calcFresh = (at) => {
  for (const k of ['calcContracts', 'calcMeta', 'calcReservations', 'opening']) {
    d.prepare(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1) ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`).run(k, at);
  }
};
calcFresh(NOW - 60000);

let reqSeq = 0;
const crid = () => 'mreq-' + (++reqSeq).toString().padStart(6, '0');
async function call(as, action, body = {}) {
  const payload = JSON.stringify({ action, idToken: await token(as), ...body });
  const res = await worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: payload }), env, { waitUntil() {} });
  let j = {};
  try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}

// ================= 見本：C1 の回（新しい形）と C2 の回 =================
let sid = 0;
function sess(cid, day, opts) {
  const id = 'S' + (++sid);
  d.prepare(`INSERT INTO karte_tr_sessions (session_id, customer_id, session_date, author_trainer_id, created_at, deleted_at) VALUES (?, ?, ?, 'T1', ?, ?)`)
    .run(id, cid, day, NOW + sid, opts && opts.deleted ? NOW : null);
  return id;
}
function ex(id, ord, name, doneOnly) { d.prepare(`INSERT INTO karte_tr_exercises (session_id, ord, exercise, done_only) VALUES (?, ?, ?, ?)`).run(id, ord, name, doneOnly ? 1 : null); }
function set(id, ord, name, no, w, r, o) {
  const x = d.prepare(`INSERT INTO karte_tr_sets (session_id, exercise, set_no, weight_kg, reps, note) VALUES (?, ?, ?, ?, ?, ?)`).run(id, name, no, w, r, (o && o.memo) || null);
  const setId = Number(x.lastInsertRowid);
  d.prepare(`INSERT INTO karte_tr_set_ext (set_id, session_id, ord, assist_reps, forced) VALUES (?, ?, ?, ?, ?)`).run(setId, id, ord, (o && o.assist) || null, o && o.forced ? 1 : null);
  if (o && o.drop) d.prepare(`INSERT INTO karte_tr_drops (set_id, drop_seq, weight_kg, reps) VALUES (?, 1, ?, ?)`).run(setId, o.drop[0], o.drop[1]);
  return setId;
}
const D1 = dayOffset(-20), D2 = dayOffset(-10), D3 = dayOffset(-3), D0 = dayOffset(-30);
{ const s = sess('C1', D1);
  ex(s, 1, 'スクワット'); set(s, 1, 'スクワット', 1, 60, 8); set(s, 1, 'スクワット', 2, 60, 8); set(s, 1, 'スクワット', 3, 60, 8);   // 同じ重さ×回数の3セット＝vol 1440
  set(s, 1, 'スクワット', 4, 100, 3, { forced: true });                                                                              // 無理やり＝入らない
  ex(s, 2, 'ベンチプレス'); set(s, 2, 'ベンチプレス', 1, 40, 10, { assist: 5, drop: [20, 10], memo: 'セット秘メモ' });                 // 補助は足さない・ドロップは入らない・メモは出ない
  ex(s, 3, 'プランク', true);
  ex(s, 4, '腕立て伏せ'); set(s, 4, '腕立て伏せ', 1, 0, 15); set(s, 4, '腕立て伏せ', 2, 0, 12); }                                 // 自重
{ const s = sess('C1', D2);
  ex(s, 1, 'スクワット'); set(s, 1, 'スクワット', 1, 70, 5); set(s, 1, 'スクワット', 2, 50, 15);                                  // w=70 r=5・13回以上は e1rm に入らない
  ex(s, 2, 'レッグカール'); set(s, 2, 'レッグカール', 1, 30, 15); }                                                                 // 13回以上だけ＝e1rm null でも点は出る
{ const s = sess('C1', D3, { deleted: true }); ex(s, 1, 'スクワット'); set(s, 1, 'スクワット', 1, 200, 1); }                      // 消した回＝出ない
{ const s = sess('C2', D3); ex(s, 1, 'C2専用'); set(s, 1, 'C2専用', 1, 88.8, 5); }                                               // 別の会員
{ const s = sess('C1', D0); ex(s, 1, '謎の種目'); set(s, 1, '謎の種目', 1, 10, 10); }
d.exec(`INSERT INTO karte_tr_ex_notes (session_id, ord, note) VALUES ('S1', 3, '種目秘メモ')`);
d.exec(`INSERT INTO karte_exercises (name, part, created_by, created_at) VALUES ('謎の種目', 'arm', 'T1', 1), ('C2専用', 'back', 'T1', 1), ('スクワット', 'legs', 'T1', 1), ('消した種目', 'core', 'T1', 1)`);
d.exec(`UPDATE karte_exercises SET deleted_at = 1 WHERE name = '消した種目'`);

env.MEMBER_KARTE = 'on';
// ================= 1. off：何も読まない・返さない =================
for (const v of [undefined, '', 'off', 'ON']) {
  if (v === undefined) delete env.MEMBER_KARTE_TRAINING; else env.MEMBER_KARTE_TRAINING = v;
  env._log = [];
  const me = await call('U_C1', 'c_myKarte', {});
  const trQ = env._log.filter((q) => /karte_tr_(sets|sessions|exercises|set_ext)/.test(q) && !/FROM karte_member_notes/.test(q));
  const exQ = env._log.filter((q) => /karte_exercises/.test(q));
  ok(`EH1-1 ★MEMBER_KARTE_TRAINING=${JSON.stringify(v)}：training は null・推移の材料の SQL（karte_tr_*）も種目の一覧（karte_exercises）も出さない`,
     me.status === 200 && me.training === null && trQ.length === 0 && exQ.length === 0, JSON.stringify({ t: me.training, trQ, exQ }));
  ok(`EH1-2 応答に history・種目名・推移の値が無い（${JSON.stringify(v)}）`, !/history|"vol"|"e1rm"|"exercise"|スクワット|プランク/.test(JSON.stringify(me)), JSON.stringify(me).slice(0, 200));
  const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
  ok(`EH1-3 お客様の見え方も training は null（${JSON.stringify(v)}）`, pv.status === 200 && pv.training === null);
}

// ================= 2. on：出る・規則 =================
env.MEMBER_KARTE_TRAINING = 'on';
const me = await call('U_C1', 'c_myKarte', {});
const h = me.training && me.training.history;
ok('EH2-1 on で history が載る（series・from・state・done・parts）', !!h && Array.isArray(h.series) && h.state === 'ok' && h.from === D0 && Array.isArray(h.done) && h.parts && typeof h.parts === 'object', JSON.stringify(h).slice(0, 300));
const P = (day, name) => h.series.find((p) => p.d === day && p.exercise === name);
const sq1 = P(D1, 'スクワット');
ok('EH2-2 ★同じ重さ×回数の3セットを潰さない（vol 1440）・無理やり（100kg）は入らない（w=60 r=8）', sq1 && sq1.vol === 1440 && sq1.w === 60 && sq1.r === 8 && sq1.e1rm === 76, JSON.stringify(sq1));
const bp = P(D1, 'ベンチプレス');
ok('EH2-3 ★補助の回数は足さない・ドロップの段（20kg）は入らない（vol 400）', bp && bp.vol === 400 && bp.w === 40 && bp.r === 10, JSON.stringify(bp));
const sq2 = P(D2, 'スクワット');
ok('EH2-4 w・r は重さ最大のセット・vol は全セットの和・e1rm は13回以上を除いた最大', sq2 && sq2.w === 70 && sq2.r === 5 && sq2.vol === 1100 && sq2.e1rm === 81.7, JSON.stringify(sq2));
const lc = P(D2, 'レッグカール');
ok('EH2-5 13回以上だけの日も点は出る（e1rm は null）', lc && lc.e1rm === null && lc.w === 30 && lc.vol === 450, JSON.stringify(lc));
const pu = P(D1, '腕立て伏せ');
ok('EH2-6 自重は w=0・r は最大回数', pu && pu.w === 0 && pu.r === 15 && pu.vol === 0, JSON.stringify(pu));
ok('EH2-7 ★消した回（200kg）は出ない', !h.series.some((p) => p.w === 200));
ok('EH2-8 実施のみの日（プランク）', JSON.stringify(h.done) === JSON.stringify([{ d: D1, exercise: 'プランク' }]), JSON.stringify(h.done));
ok('EH2-9 ★parts はこの会員の種目名だけ（別の会員の種目名・消した行・持っていない名前は返さない）', JSON.stringify(h.parts) === JSON.stringify({ 'スクワット': 'legs', '謎の種目': 'arm' }), JSON.stringify(h.parts));
const js = JSON.stringify(me);
ok('EH2-10 ★応答のどこにもメモの文・別の会員の種目・無理やりの印が無い', !/セット秘メモ|種目秘メモ|C2専用|88\.8|forced/.test(js), js.slice(0, 300));
ok('EH2-11 自己ベストは bestAllQuery（無理やりを除く）・bestState ok', me.training.bestState === 'ok' && me.training.best.find((b) => b.exercise === 'スクワット').weight === 70);

// ================= 3. トレーナーの推移と同じ（I-M13） =================
const all = await call('U_T1', 'k_trainingAll', { customerId: 'C1' });
ok('EH3-1 ★会員の series・done・from はトレーナーの seriesAll・doneAll・seriesFrom と完全に同じ', all.status === 200 && JSON.stringify(all.seriesAll) === JSON.stringify(h.series) && JSON.stringify(all.doneAll) === JSON.stringify(h.done) && all.seriesFrom === h.from, JSON.stringify({ a: all.seriesAll, m: h.series }).slice(0, 400));
const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
ok('EH3-2 お客様の見え方の history も同じ（I-M7）', JSON.stringify(pv.training.history) === JSON.stringify(h));

// ================= 4. 倒れる向き =================
const warns = []; const cw = console.warn; console.warn = (...x) => warns.push(x.join(' '));
{
  env._hook = (q) => { if (/FROM karte_exercises/.test(q)) throw new Error('x'); return null; };
  const r = await call('U_C1', 'c_myKarte', {});
  ok('EH4-1 種目の一覧が読めなくても parts:{}（推移は出る）', r.training.history && JSON.stringify(r.training.history.parts) === '{}' && r.training.history.series.length === h.series.length);
  env._hook = (q) => { if (/x\.done_only = 1/.test(q)) throw new Error('x'); return null; };
  const r2 = await call('U_C1', 'c_myKarte', {});
  ok('EH4-2 実施のみが読めなければ done:null（推移は出る）', r2.training.history && r2.training.history.done === null && r2.training.history.series.length === h.series.length);
  env._hook = (q) => { if (/SELECT s\.session_date, t\.exercise, t\.weight_kg/.test(q)) throw new Error('x'); return null; };
  const r3 = await call('U_C1', 'c_myKarte', {});
  ok('EH4-3 推移が読めなければ history:null（日別の回は出る）', r3.status === 200 && r3.training.history === null && r3.training.sessions.length >= 2);
  env._hook = null;
  //   SQL 以外の思わぬ失敗（try の外）：上限の値を読むと投げるようにする
  const desc = Object.getOwnPropertyDescriptor(MEMBER_LIMITS, 'SERIES_POINTS');
  Object.defineProperty(MEMBER_LIMITS, 'SERIES_POINTS', { configurable: true, get() { throw new TypeError('x'); } });
  let r3b; try { r3b = await call('U_C1', 'c_myKarte', {}); } finally { Object.defineProperty(MEMBER_LIMITS, 'SERIES_POINTS', desc); }
  ok('EH4-3b ★推移の組み立てが思わぬ所で投げても history:null・日別の回は出る（Promise.all を巻き込まない）', r3b.status === 200 && r3b.training && r3b.training.history === null && r3b.training.sessions.length >= 2, JSON.stringify(r3b).slice(0, 200));
  env._hook = null;
  const keep = MEMBER_LIMITS.SERIES_POINTS;
  MEMBER_LIMITS.SERIES_POINTS = 4;
  let r4; try { r4 = await call('U_C1', 'c_myKarte', {}); } finally { MEMBER_LIMITS.SERIES_POINTS = keep; }
  const h4 = r4.training.history;
  ok('EH4-4 ★点が上限を超えたら古い日から日ごと外して truncated・from を残した最古の日に', h4.state === 'truncated' && h4.from === D2 && h4.series.every((p) => p.d >= D2) && h4.series.length === 2 && h4.done.length === 0, JSON.stringify(h4));
  const keepB = MEMBER_LIMITS.BEST;
  MEMBER_LIMITS.BEST = 2;
  let r5; try { r5 = await call('U_C1', 'c_myKarte', {}); } finally { MEMBER_LIMITS.BEST = keepB; }
  ok('EH4-5 自己ベストが上限を超えたら bestState:truncated', r5.training.bestState === 'truncated' && r5.training.best.length === 2);
}
ok('EH4-6 ★倒れたら段の名前だけをログに（series・done・parts・build）・会員の ID や種目名は書かない', ['series', 'done', 'parts', 'build'].every((k) => warns.some((x) => x === '[member-karte] history fallback ' + k)) && !warns.some((x) => /C1|U_C1|スクワット/.test(x)), JSON.stringify(warns));
console.warn = cw;
// ================= 5. 回が無い会員 =================
{
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('C9', '見本九', 'U_C9', 'T1', 1, 1)`);
  fresh();
  env._log = [];
  const r = await call('U_C9', 'c_myKarte', {});
  ok('EH5-1 回が無ければ history は空・種目の一覧は読まない', r.training && r.training.sessions.length === 0 && r.training.history && r.training.history.series.length === 0 && !env._log.some((q) => /karte_exercises/.test(q)), JSON.stringify(r.training));
}

console.log(`${fail ? '❌' : '✅'} 会員の種目ごとの推移（設計91・入口から） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
