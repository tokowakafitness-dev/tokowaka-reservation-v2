// 読んで確かめた文だけをお客様に（設計103・2026-12-12 オーナー決定）。本物の SQLite に全 migration を流し、入口（index.js）から通す。
//   実行: node worker/test/member-note-confirm.test.js
//   ★守ること（MODEL I-M12 の追記）：noteOk:false の文（読み取り・取り込み・AI で入り ✎ を開いていない）は時刻を作らない＝出ない／
//     noteOk:true は時刻の無い古い文（過去分の取り込み・切り替え前）でも出す／鍵なし（古い画面）は今どおり／
//     直す画面の読み直しは noteAt（いま出ている文の位置）を返す／形の違う noteOk は 400／重さは小数第2位まで（設計103 (a)）
//   ★見本の値だけを使う（会員の氏名・フル ID を書かない）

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
const add = (date, items, extra = {}) => { clearRate(); return call('U_T1', 'k_addTraining', { customerId: 'C1', sessionDate: date, items, clientReqId: crid(), ...extra }); };
const sess = async (sid) => { clearRate(); const r = await call('U_T1', 'k_training', { customerId: 'C1' }); return (r.sessions || []).filter((s) => s.session_id === sid)[0] || null; };
const edit = async (sid, date, items, extra = {}) => { const s = await sess(sid); clearRate(); return call('U_T1', 'k_editTraining', { sessionId: sid, rev: s.rev, sessionDate: date, items, clientReqId: crid(), ...extra }); };
const mine = async () => { clearRate(); return call('U_C1', 'c_myKarte', {}); };
const preview = async () => { clearRate(); return call('U_T1', 'k_memberPreview', { customerId: 'C1' }); };
//   会員に出た文（全部の回・全部のセットと種目）
const shown = (k) => {
  const out = [];
  for (const s of ((k.training && k.training.sessions) || [])) for (const it of (s.items || [])) {
    if (typeof it.remark === 'string') out.push(it.remark);
    for (const x of (it.sets || [])) if (typeof x.remark === 'string') out.push(x.remark);
  }
  return out;
};
const noteRows = () => qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at`);
const ITEMS = (setNote, exNote, w = 40) => [
  { exercise: 'スクワット', sets: [{ weight: w, reps: 10, note: setNote }, { weight: w, reps: 8 }] },
  { exercise: 'ストレッチ', sets: [], doneOnly: true, ...(exNote ? { note: exNote } : {}) },
];

const one = async (sid) => { clearRate(); return call('U_T1', 'k_training', { customerId: 'C1', sessionId: sid }); };
const rowsOf = (sid) => qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at WHERE session_id = ?`, sid);
env.MEMBER_SET_NOTE_SINCE = jstIso(NOW - 3600000);

// ---- C1 k_training が受ける印を返す ----
{
  clearRate();
  const r = await call('U_T1', 'k_training', { customerId: 'C1' });
  ok('C1-1 k_training に noteOk: true', r.status === 200 && r.noteOk === true && r.setNoteMember === true, JSON.stringify(r).slice(0, 200));
}

// ---- C2 未確認（noteOk:false）の文は出ない・確かめた文と手で打った文は出る（同じ回で混ぜる） ----
let sMix;
{
  const items = [
    { exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: 'AIが入れた文', noteOk: false }, { weight: 40, reps: 8, note: '開いて確かめた文', noteOk: true }, { weight: 40, reps: 6, note: '手で打った文' }] },
    { exercise: 'ストレッチ', sets: [], doneOnly: true, note: '読み取りの種目の文', noteOk: false },
  ];
  const r = await add(dayOffset(-2), items, { noteMember: true });
  sMix = r.sessionId;
  ok('C2-1 保存は 200', r.status === 200, JSON.stringify(r));
  ok('C2-2 ★時刻の行は確かめた文と手で打った文の2つだけ', rowsOf(sMix) === 2, String(rowsOf(sMix)));
  const sh = shown(await mine()), pv = shown(await preview());
  ok('C2-3 ★未確認の文（セット・種目）は会員に出ない', !sh.includes('AIが入れた文') && !sh.includes('読み取りの種目の文'), JSON.stringify(sh));
  ok('C2-4 ★確かめた文・手で打った文は出る', sh.includes('開いて確かめた文') && sh.includes('手で打った文'), JSON.stringify(sh));
  ok('C2-5 お客様の見え方も同じ（I-M7）', JSON.stringify(pv) === JSON.stringify(sh));
  const o = await one(sMix);
  ok('C2-6 ★直す画面の読み直しは noteAt にいま出ている文の位置だけ', o.status === 200 && JSON.stringify(o.extra.noteAt) === JSON.stringify(['1:2', '1:3']), JSON.stringify(o.extra && o.extra.noteAt));
  //   一覧の読み（1件でない）には付けない（重い読みを足さない）
  clearRate();
  const lst = await call('U_T1', 'k_training', { customerId: 'C1' });
  ok('C2-7 一覧の読みには noteAt を付けない', (lst.sessions || []).every((s) => !('noteAt' in s)));
}

// ---- C3 直す：未確認のまま直しても出ない／✎ を開いた（noteOk:true）ら出る ----
{
  const same = (ok1, ok2) => [
    { exercise: 'スクワット', sets: [{ weight: 42, reps: 10, note: 'AIが入れた文', noteOk: ok1 }, { weight: 40, reps: 8, note: '開いて確かめた文', noteOk: true }, { weight: 40, reps: 6, note: '手で打った文', noteOk: true }] },
    { exercise: 'ストレッチ', sets: [], doneOnly: true, note: '読み取りの種目の文', noteOk: ok2 },
  ];
  const e1 = await edit(sMix, dayOffset(-2), same(false, false), { noteMember: true });
  ok('C3-1 ★未確認のまま数字を直しても出ない・確かめた文は時刻を引き継ぐ', e1.status === 200 && rowsOf(e1.sessionId) === 2 && !shown(await mine()).includes('AIが入れた文'), JSON.stringify(e1));
  const e2 = await edit(e1.sessionId, dayOffset(-2), same(true, true), { noteMember: true });
  const sh = shown(await mine());
  ok('C3-2 ★✎ を開いた（noteOk:true）ら出る（セット・種目）', e2.status === 200 && sh.includes('AIが入れた文') && sh.includes('読み取りの種目の文'), JSON.stringify(sh));
  const o = await one(e2.sessionId);
  ok('C3-3 noteAt に4つとも', JSON.stringify(o.extra.noteAt) === JSON.stringify(['1:1', '1:2', '1:3', '2:0']), JSON.stringify(o.extra.noteAt));
  //   noteMember なし（お客様に見えますを出していない画面）は noteOk:true でも新しい時刻を作らない
  const e3 = await edit(e2.sessionId, dayOffset(-2), [{ exercise: 'スクワット', sets: [{ weight: 42, reps: 10, note: '見えない画面の文', noteOk: true }] }]);
  ok('C3-4 ★noteMember なしなら noteOk:true でも出さない', e3.status === 200 && !shown(await mine()).includes('見えない画面の文'));
}

// ---- C4 過去分の取り込みの文：直す画面で開いたら出る／開かなければ出ない ----
{
  clearRate();
  const im = await call('U_T1', 'k_importDay', { customerId: 'C1', sessionDate: dayOffset(-30), items: [{ exercise: 'ベンチプレス', sets: [{ weight: 30, reps: 10, note: '取り込みの文' }, { weight: 30, reps: 8, note: '取り込みの別の文' }] }], clientReqId: crid() });
  ok('C4-1 取り込みは時刻を作らない', im.status === 200 && rowsOf(im.sessionId) === 0);
  const o = await one(im.sessionId);
  ok('C4-2 ★noteAt は空（どれも出ていない）', Array.isArray(o.extra.noteAt) && o.extra.noteAt.length === 0, JSON.stringify(o.extra.noteAt));
  const e = await edit(im.sessionId, dayOffset(-30), [{ exercise: 'ベンチプレス', sets: [{ weight: 30, reps: 10, note: '取り込みの文', noteOk: true }, { weight: 30, reps: 8, note: '取り込みの別の文', noteOk: false }] }], { noteMember: true });
  const sh = shown(await mine());
  ok('C4-3 ★開いた文だけ出る・開かなかった文は出ない', e.status === 200 && sh.includes('取り込みの文') && !sh.includes('取り込みの別の文'), JSON.stringify(sh));
  //   鍵なし（古い画面）は今どおり：時刻の無い古い文は出さない
  const e2 = await edit(e.sessionId, dayOffset(-30), [{ exercise: 'ベンチプレス', sets: [{ weight: 31, reps: 10, note: '取り込みの文' }, { weight: 30, reps: 8, note: '取り込みの別の文' }] }], { noteMember: true });
  const sh2 = shown(await mine());
  ok('C4-4 ★鍵なしは今どおり（出ていた文は引き継ぐ・時刻の無い文は出さない）', e2.status === 200 && sh2.includes('取り込みの文') && !sh2.includes('取り込みの別の文'), JSON.stringify(sh2));
}

// ---- C4b 関門②の指摘の裏取り：noteMember なしの新しい回に noteOk:true でも時刻を作らない（fresh を見ている） ----
{
  const r = await add(dayOffset(-1), [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: 'noteMemberなしの文', noteOk: true }] }]);
  ok('C4b-1 ★新しい回・noteMember なし・noteOk:true＝時刻を作らない・出ない', r.status === 200 && rowsOf(r.sessionId) === 0 && !shown(await mine()).includes('noteMemberなしの文'));
}

// ---- C5 切り替えが無効なら noteAt は空・noteOk:true でも時刻を作らない ----
{
  const keep = env.MEMBER_SET_NOTE_SINCE;
  delete env.MEMBER_SET_NOTE_SINCE;
  const r = await add(dayOffset(-1), [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: '切替前の確かめた文', noteOk: true }] }], { noteMember: true });
  ok('C5-1 ★切り替え前は noteOk:true でも時刻を作らない', r.status === 200 && rowsOf(r.sessionId) === 0);
  const o = await one(sMix);
  ok('C5-2 切り替えが無効なら noteAt は空', Array.isArray(o.extra.noteAt) && o.extra.noteAt.length === 0);
  env.MEMBER_SET_NOTE_SINCE = keep;
}

// ---- C6 形：noteOk は真偽値だけ・ハッシュに入る ----
{
  for (const bad of [1, 'true', null, 0]) {
    const r = await add(dayOffset(-1), [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: 'x', noteOk: bad }] }], { noteMember: true });
    ok(`C6-1 ★セットの noteOk=${JSON.stringify(bad)} は 400`, r.status === 400, JSON.stringify(r));
  }
  const r2 = await add(dayOffset(-1), [{ exercise: 'ストレッチ', sets: [], doneOnly: true, note: 'x', noteOk: 'no' }], { noteMember: true });
  ok('C6-2 種目の noteOk が真偽値でなければ 400', r2.status === 400);
  //   同じ clientReqId で noteOk だけ変えた再送は同じ要求と見なさない（ハッシュに入る）
  clearRate();
  const id = crid();
  const body = (v) => ({ customerId: 'C1', sessionDate: dayOffset(-1), items: [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: '再送の文', noteOk: v }] }], clientReqId: id, noteMember: true });
  const a = await call('U_T1', 'k_addTraining', body(false));
  clearRate();
  const b = await call('U_T1', 'k_addTraining', body(true));
  ok('C6-3 ★noteOk を変えた再送は 409（ハッシュに入る）', a.status === 200 && b.status === 409, JSON.stringify([a.status, b.status, b.code]));
}

// ---- C7 重さは小数第2位まで（設計103 (a)） ----
{
  const r = await add(dayOffset(-1), [{ exercise: 'ダンベルカール', sets: [{ weight: 1.25, reps: 10, assist: 2 }] }]);
  ok('C7-1 ★新しい鍵つきで 1.25 は 200・1.25 のまま', r.status === 200 && q1(env, `SELECT weight_kg w FROM karte_tr_sets WHERE session_id = ?`, r.sessionId).w === 1.25, JSON.stringify(r));
  const r2 = await add(dayOffset(-1), [{ exercise: 'ダンベルカール', sets: [{ weight: 41.25, reps: 10 }] }]);
  ok('C7-2 ★古い形でも 41.25 を 41.3 に丸めない', r2.status === 200 && q1(env, `SELECT weight_kg w FROM karte_tr_sets WHERE session_id = ?`, r2.sessionId).w === 41.25);
  const r3 = await add(dayOffset(-1), [{ exercise: 'ダンベルカール', sets: [{ weight: 1.255, reps: 10, assist: 2 }] }]);
  ok('C7-3 第3位は丸めずに 400', r3.status === 400);
  const k = await mine();
  const all = JSON.stringify(k.training || {});
  ok('C7-4 会員カルテにも 41.25 のまま', /41\.25/.test(all));
}

console.log(`member-note-confirm: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
