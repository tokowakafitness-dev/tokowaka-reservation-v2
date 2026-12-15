// 設計105（2026-12-15 オーナー要望）：回数0（挙がらなかったセット・「100×0」）を本物の SQLite に全 migration を流し、入口（index.js）から通す
//   実行: node worker/test/karte-zero-rep.test.js
//   Z1 migration 0053 は CREATE IF NOT EXISTS だけ・2回流しても同じ・回数0は karte_tr_sets に入らない（CHECK のまま）
//   Z2 スイッチ（KARTE_ZERO_REP）：off は 400・on は受ける・k_training の zeroRep・0 に無理やり／ドロップは 400（I-Z2）
//   Z3 保存の中身：回数0は karte_tr_fails にだけ（I-Z1）・set_no は本セットと合わせて連続（I-Z3）・k_training に reps 0 で同じ並び
//   Z4 数字：自己ベスト（bestAll・会員の best）・推移（seriesAll・会員の history）に 100 が入らない・会員の見え方に reps 0 が出る
//   Z5 直す（k_editTraining）で往復しても値が変わらない・取り込み（k_importDay）も同じ表へ
//   Z6 形の見張り（trShape）の新しい条件が実際に当たる（n_fails・fail_ex・set_no_seq）
//   Z7 回数0のセットのメモも本セットと同じ決まりで会員に出る（remark）
//   ★値は架空だけ（会員の氏名・フル ID を書かない）。土台は karte-exnote-all.test.js の身代わりを写した
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';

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

import { memberSetNoteSince, setNoteMemberNow } from '../src/lib/member-set-remark.js';

const env = makeEnv();
env._kv['jwks:line'] = JSON.stringify({ keys: [pubJwk] });
env.MEMBER_KARTE = 'on';
env.KARTE_TRAINING_EXT = 'on';
env.KARTE_TRAINING_EDIT = 'on';
env.KARTE_HEALTH_IMPORT = 'off';
const NOW = Date.now();
const d = env._db;
const jstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const dayOffset = (n) => jstDay(NOW + n * 86400000);
//   ミリ秒 → 'YYYY-MM-DDTHH:MM:SS+09:00'
const jstIso = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 19) + '+09:00';
d.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('T1', '一郎', 'U_T1', 'trainer', 1), ('OWN', '店主', 'U_OWN', 'owner', 1)`);
d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('C1', '見本一', 'U_C1', 'T1', 1, 1)`);
d.exec(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('customers', ${Date.now()}, 1, 1), ('trainers', ${Date.now()}, 2, 1), ('reservations', ${Date.now()}, 0, 1)
  ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`);
d.prepare(`INSERT INTO karte_notes (note_id, customer_id, session_date, body, author_trainer_id, created_at) VALUES ('N1', 'C1', ?, '社内秘メモ本文', 'T1', 1)`).run(dayOffset(-1));

let reqSeq = 0;
const crid = () => 'sreq-' + (++reqSeq).toString().padStart(6, '0');
async function call(as, action, body = {}) {
  const payload = JSON.stringify({ action, idToken: await token(as), ...body });
  const res = await worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: payload }), env, { waitUntil() {} });
  let j = {};
  try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}
const clearRate = () => d.exec('DELETE FROM karte_rate');

import { TR_SHAPE_CONDS } from '../src/routes/karte.js';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const add = (date, items, extra = {}) => { clearRate(); return call('U_T1', 'k_addTraining', { customerId: 'C1', sessionDate: date, items, clientReqId: crid(), zeroRep: true, ...extra }); };
const trn = async (old) => { clearRate(); return call('U_T1', 'k_training', old ? { customerId: 'C1' } : { customerId: 'C1', zeroRep: true }); };
const sessOf = (r, sid) => (r.sessions || []).filter((s) => s.session_id === sid)[0] || null;
const preview = async () => { clearRate(); return call('U_T1', 'k_memberPreview', { customerId: 'C1' }); };
const mine = async () => { clearRate(); return call('U_C1', 'c_myKarte', {}); };
const all = async () => { clearRate(); return call('U_T1', 'k_trainingAll', { customerId: 'C1' }); };
const BENCH = [{ exercise: 'ベンチプレス', sets: [{ weight: 90, reps: 3 }, { weight: 100, reps: 0, note: '架空の試技' }, { weight: 95, reps: 1 }, { weight: 105, reps: 0, assist: 1 }] }];

// ---- Z1 migration ----
{
  const sql = readFileSync(join(W, 'migrations/0053_karte_tr_fails.sql'), 'utf8'), code = sql.replace(/--.*$/gm, '');
  let err = '';
  try { d.exec(sql); d.exec(sql); } catch (e) { err = e.message; }
  ok('Z1-1 0053 は2回流しても通る・ALTER／DROP が無い', err === '' && !/\bALTER\b|\bDROP\b/i.test(code), err);
  let chk = false; try { d.prepare(`INSERT INTO karte_tr_sets (session_id, exercise, set_no, weight_kg, reps) VALUES ('X', 'x', 1, 1, 0)`).run(); } catch (e) { chk = /CHECK|FOREIGN/.test(e.message); }
  ok('Z1-2 karte_tr_sets は回数0を受けない（CHECK は変えていない）', chk);
}

// ---- Z2 スイッチ・形 ----
{
  const r0 = await trn();
  ok('Z2-1 スイッチ未設定：k_training の zeroRep は false', r0.status === 200 && r0.zeroRep === false, JSON.stringify(r0).slice(0, 200));
  const a0 = await add(dayOffset(-3), BENCH);
  ok('Z2-2 ★スイッチ未設定：回数0は 400 SET_VALUE（行を作らない）', a0.status === 400 && a0.detail === 'SET_VALUE' && qn(env, `SELECT COUNT(*) n FROM karte_tr_sessions`) === 0, JSON.stringify(a0));
  env.KARTE_ZERO_REP = 'on';
  const r1 = await trn();
  ok('Z2-3 on：k_training の zeroRep は true', r1.zeroRep === true);
  const f = await add(dayOffset(-3), [{ exercise: 'ベンチプレス', sets: [{ weight: 100, reps: 0, forced: true }] }]);
  const g = await add(dayOffset(-3), [{ exercise: 'ベンチプレス', sets: [{ weight: 100, reps: 0, drops: [{ weight: 80, reps: 1 }] }] }]);
  const h = await add(dayOffset(-3), [{ exercise: 'ベンチプレス', sets: [{ weight: 100, reps: 1, drops: [{ weight: 80, reps: 0 }] }] }]);
  ok('Z2-4 ★I-Z2：回数0に無理やり・ドロップ／ドロップの段の回数0は 400', [f, g, h].every((x) => x.status === 400 && x.detail === 'SET_VALUE'), JSON.stringify([f, g, h]));
}

// ---- Z3 保存の中身 ----
let sid1;
{
  const a = await add(dayOffset(-3), BENCH);
  sid1 = a.sessionId;
  const sets = d.prepare(`SELECT t.set_no, t.weight_kg, t.reps FROM karte_tr_sets t WHERE t.session_id = ? ORDER BY t.set_no`).all(sid1).map((x) => Object.assign({}, x));
  const fl = d.prepare(`SELECT ord, set_no, exercise, weight_kg, assist_reps, note FROM karte_tr_fails WHERE session_id = ? ORDER BY set_no`).all(sid1).map((x) => Object.assign({}, x));
  ok('Z3-1 ★I-Z1：回数0は karte_tr_fails にだけ（本セットは2つ・回数0は2つ）', a.status === 200 && same(sets, [{ set_no: 1, weight_kg: 90, reps: 3 }, { set_no: 3, weight_kg: 95, reps: 1 }])
     && same(fl, [{ ord: 1, set_no: 2, exercise: 'ベンチプレス', weight_kg: 100, assist_reps: null, note: '架空の試技' }, { ord: 1, set_no: 4, exercise: 'ベンチプレス', weight_kg: 105, assist_reps: 1, note: null }]), JSON.stringify([a, sets, fl]));
  ok('Z3-2 回数0のセットに付加（set_ext）・ドロップの行を作らない', qn(env, `SELECT COUNT(*) n FROM karte_tr_set_ext WHERE session_id = ?`, sid1) === 2);
  const s = sessOf(await trn(), sid1);
  const got = s && s.sets.map((x) => [x.set_no, x.weight_kg, x.reps, x.e1rm, x.assist_reps, x.forced, x.drops.length, x.note]);
  ok('Z3-3 ★k_training：回数0も同じ並び（set_no の順）に reps 0・e1rm null', same(got, [[1, 90, 3, 99, null, false, 0, null], [2, 100, 0, null, null, false, 0, '架空の試技'], [3, 95, 1, 95, null, false, 0, null], [4, 105, 0, null, 1, false, 0, null]]), JSON.stringify(got));
}

// ---- Z4 数字（自己ベスト・推移）と会員の見え方 ----
{
  const A = await all();
  const b = (A.bestAll || []).find((x) => x.exercise === 'ベンチプレス');
  const ser = (A.seriesAll || []).filter((x) => x.exercise === 'ベンチプレス');
  ok('Z4-1 ★トレーナーの自己ベストは 95kg×1（100・105 の回数0は入らない）', !!b && b.w === 95 && b.r === 1, JSON.stringify(A.bestAll));
  ok('Z4-2 ★推移：最大重量 95・推定1RM 99・総挙上量 365（回数0を足さない）', ser.length === 1 && ser[0].w === 95 && ser[0].e1rm === 99 && ser[0].vol === 365, JSON.stringify(ser));
  for (const [lab, k] of [['お客様の見え方', await preview()], ['会員', await mine()]]) {
    const tr = k.training || {};
    const it = ((tr.sessions || [])[0] || { items: [] }).items.find((x) => x.exercise === 'ベンチプレス');
    const st = it ? it.sets.map((x) => [x.setNo, x.weight, x.reps, x.assist == null ? null : x.assist]) : null;
    ok(`Z4-3 ★${lab}：日別に回数0のセットが番号の順に出る（補助も）`, same(st, [[1, 90, 3, null], [2, 100, 0, null], [3, 95, 1, null], [4, 105, 0, 1]]), JSON.stringify(k).slice(0, 400));
    const mb = (tr.best || []).find((x) => x.exercise === 'ベンチプレス');
    const hs = ((tr.history && tr.history.series) || []).filter((x) => x.exercise === 'ベンチプレス');
    ok(`Z4-4 ★${lab}：自己ベスト 95×1・推移の最大重量 95・総挙上量 365`, !!mb && mb.weight === 95 && mb.reps === 1 && hs.length === 1 && hs[0].w === 95 && hs[0].vol === 365, JSON.stringify([tr.best, hs]));
  }
}

// ---- Z5 直す・取り込み ----
{
  const s = sessOf(await trn(), sid1);
  clearRate();
  const e = await call('U_T1', 'k_editTraining', { sessionId: sid1, rev: s.rev, sessionDate: dayOffset(-3), items: BENCH, clientReqId: crid(), exNoteAll: true, zeroRep: true });
  const s2 = sessOf(await trn(), e.sessionId);
  const pick = (x) => x && x.sets.map((y) => [y.set_no, y.weight_kg, y.reps, y.assist_reps, y.note]);
  ok('Z5-1 ★直すで往復：回数0のセットが同じ値・同じ並びで残る（古い回は読まれない）', e.status === 200 && same(pick(s2), pick(s)) && !sessOf(await trn(), sid1), JSON.stringify(e));
  sid1 = e.sessionId;
  clearRate();
  const im = await call('U_T1', 'k_importDay', { customerId: 'C1', sessionDate: dayOffset(-20), items: [{ exercise: 'スクワット', sets: [{ weight: 120, reps: 0 }] }], clientReqId: crid(), zeroRep: true });
  ok('Z5-2 取り込み（k_importDay）の回数0も karte_tr_fails へ', im.status === 200 && qn(env, `SELECT COUNT(*) n FROM karte_tr_fails WHERE exercise = 'スクワット' AND weight_kg = 120`) === 1
     && qn(env, `SELECT COUNT(*) n FROM karte_tr_sets WHERE exercise = 'スクワット'`) === 0, JSON.stringify(im));
  const onlyFail = await add(dayOffset(-2), [{ exercise: 'デッドリフト', sets: [{ weight: 200, reps: 0 }] }]);
  ok('Z5-3 回数0だけの種目も保存できる（数字の無い種目ではない）', onlyFail.status === 200 && same(sessOf(await trn(), onlyFail.sessionId).sets.map((x) => x.reps), [0]), JSON.stringify(onlyFail));
}

// ---- Z6 形の見張り ----
{
  const fired = new Set();
  const probe = (q, args) => {
    if (!/INSERT INTO karte_guard \(state\) SELECT 1 FROM p/.test(q)) return;
    for (const [key, cond] of TR_SHAPE_CONDS) if (d.prepare(`WITH p AS (SELECT ? AS sid, ? AS n_sets, ? AS n_drops, ? AS n_ex, ? AS n_notes, ? AS n_fails) SELECT (${cond}) AS v FROM p`).get(...args).v) fired.add(key);
  };
  const isF = /^INSERT INTO karte_tr_fails/;
  const counts = () => [qn(env, `SELECT COUNT(*) n FROM karte_tr_sessions`), qn(env, `SELECT COUNT(*) n FROM karte_tr_fails`), qn(env, `SELECT COUNT(*) n FROM karte_tr_sets`)];
  let nth = 0;
  const first = (fn) => (q, a) => { probe(q, a); return isF.test(q) && ++nth === 1 ? fn(a) : null; };
  const BRK = [
    ['回数0の1行を別の回（生きた古い回）へ付ける＝この回の数が合わない（n_fails）', first((a) => [sid1, a[1], 9, a[3], a[4], a[5], a[6]])],
    ['回数0の行の種目名を変える（fail_ex）', first((a) => [a[0], a[1], a[2], '別の種目', a[4], a[5], a[6]])],
    ['回数0の set_no を本セットと重ねる（set_no_seq）', first((a) => [a[0], a[1], 1, a[3], a[4], a[5], a[6]])],
  ];
  for (const [lab, h] of BRK) {
    const before = counts();
    nth = 0; env._hook = h;
    let r;
    try { r = await add(dayOffset(-1), BENCH); } catch (e) { r = { status: 0, code: String(e) }; }
    env._hook = null;
    ok(`Z6 ★trShape：${lab} → 409 BAD_STATE で全部戻る`, r.status === 409 && r.code === 'BAD_STATE' && same(counts(), before), JSON.stringify([r, counts(), before]));
  }
  ok('Z6-x 新しい条件 n_fails・fail_ex・set_no_seq が実際に当たった', ['n_fails', 'fail_ex', 'set_no_seq'].every((k) => fired.has(k)), [...fired].join(','));
}

// ---- Z7 回数0のセットのメモ（会員の remark） ----
{
  env.MEMBER_SET_NOTE_SINCE = jstIso(NOW - 3600000);
  const a = await add(dayOffset(0), [{ exercise: 'ベンチプレス', sets: [{ weight: 110, reps: 0, note: '架空の試技のメモ', noteOk: true }] }], { noteMember: true });
  const k = await preview();
  const s = (k.training.sessions || []).find((x) => x.date === dayOffset(0));
  const st = s && s.items[0].sets[0];
  ok('Z7-1 回数0のセットのメモも確かめた文なら remark で会員に出る（本セットと同じ決まり）', a.status === 200 && !!st && st.reps === 0 && st.remark === '架空の試技のメモ', JSON.stringify([a, s]));
}

// ---- Z9 古い画面（要求に zeroRep が無い）：作れない・見えない・直しで消せない（関門② 重大1・2） ----
{
  const a = await add(dayOffset(-4), [{ exercise: 'ベンチプレス', sets: [{ weight: 100, reps: 0 }] }], { zeroRep: undefined });
  ok('Z9-1 ★スイッチ on でも zeroRep の無い要求の回数0は 400（古い画面は作れない）', a.status === 400 && a.detail === 'SET_VALUE', JSON.stringify(a));
  const o = sessOf(await trn(true), sid1), n = sessOf(await trn(), sid1);
  ok('Z9-2 ★zeroRep の無い k_training には回数0のセットを載せない（古い画面の自己ベストに入らない）', !!o && o.sets.every((x) => x.reps >= 1) && o.sets.length === 2 && n.sets.length === 4, JSON.stringify(o && o.sets));
  clearRate();
  const e = await call('U_T1', 'k_editTraining', { sessionId: sid1, rev: n.rev, sessionDate: dayOffset(-3), items: [{ exercise: 'ベンチプレス', sets: [{ weight: 90, reps: 3 }] }], clientReqId: crid(), exNoteAll: true });
  ok('Z9-3 ★古い画面の直しは、元の回に回数0があれば 409 ZERO_CLIENT（消さない）', e.status === 409 && e.code === 'ZERO_CLIENT' && !!sessOf(await trn(), sid1), JSON.stringify(e));
}

// ---- Z8 AI の回数0（根拠に「0」があるときだけ match） ----
{
  const { verifySet } = await import('../src/routes/karte-ai.js');
  const ev = 'ベンチプレス100キロ0回';
  const v = verifySet({ weight_kg: 100, reps: 0, evidence: ev }, ev), n = verifySet({ weight_kg: 100, reps: 0, evidence: 'ベンチプレス100キロ' }, 'ベンチプレス100キロ');
  ok('Z8-1 AI：100キロ0回は回数0で通る・根拠に0が無ければ通らない', !!v && v.r === 0 && v.w === 100 && n === null, JSON.stringify([v, n]));
}

console.log(`karte-zero-rep: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
