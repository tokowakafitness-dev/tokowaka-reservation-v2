// 全部の種目に種目のメモ（設計104・2026-12-13 オーナー決定）。本物の SQLite に全 migration を流し、入口（index.js）から通す。
//   実行: node worker/test/karte-exnote-all.test.js
//   ★守ること（MODEL I102 の改訂）：数字のある種目の note が入り・k_training で返る／migration なしで外部キー・見張り・trShape を通る／
//     会員の remark は I-M12 の決まり（noteOk・MEMBER_SET_NOTE_SINCE）で出る・出ない／k_training に exNoteAll／
//     古い画面（要求に exNoteAll:true が無い）が数字のある種目のメモのある回を直すと 409 EX_NOTE_CLIENT（消さない）
//   ★見本の値だけを使う（会員の氏名・フル ID を書かない）。土台は member-note-confirm.test.js の身代わりを写した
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
const exRows = (sid) => env._db.prepare(`SELECT ord, note FROM karte_tr_ex_notes WHERE session_id = ? ORDER BY ord`).all(sid).map((r) => Object.assign({}, r));

// ---- X1 k_training に exNoteAll（受付と同じ判定） ----
{
  clearRate();
  const r = await call('U_T1', 'k_training', { customerId: 'C1' });
  ok('X1-1 ★exNoteAll: true（KARTE_TRAINING_EXT on）', r.status === 200 && r.exNoteAll === true && r.exNote === true, JSON.stringify(r).slice(0, 200));
  env.KARTE_TRAINING_EXT = 'off';
  clearRate();
  const r2 = await call('U_T1', 'k_training', { customerId: 'C1' });
  ok('X1-2 受付が閉じていれば exNoteAll: false', r2.status === 200 && r2.exNoteAll === false);
  env.KARTE_TRAINING_EXT = 'on';
}

// ---- X2 数字のある種目の note が入り・返る（migration なし・外部キーは ON） ----
let sX;
{
  const items = [
    { exercise: 'スクワット', note: '架空：足幅を広く', noteOk: true, sets: [{ weight: 40, reps: 10, note: 'セットの文', noteOk: true }] },
    { exercise: 'ベンチプレス', note: '架空：未確認の種目の文', noteOk: false, sets: [{ weight: 30, reps: 10 }] },
    { exercise: 'ストレッチ', sets: [], doneOnly: true, note: '実施の文', noteOk: true },
  ];
  const r = await add(dayOffset(-3), items, { noteMember: true });
  sX = r.sessionId;
  ok('X2-1 ★保存は 200（数字のある種目の note を受ける）', r.status === 200, JSON.stringify(r));
  ok('X2-2 ★ex_notes に3行（ord 1・2・3）', JSON.stringify(exRows(sX)) === JSON.stringify([{ ord: 1, note: '架空：足幅を広く' }, { ord: 2, note: '架空：未確認の種目の文' }, { ord: 3, note: '実施の文' }]), JSON.stringify(exRows(sX)));
  const s = await sess(sX);
  ok('X2-3 ★k_training の exercises[].note を全部の種目に', !!s && s.exercises[0].note === '架空：足幅を広く' && s.exercises[1].note === '架空：未確認の種目の文' && s.exercises[2].note === '実施の文', JSON.stringify(s && s.exercises));
  const big = await add(dayOffset(-3), [{ exercise: 'スクワット', note: 'あ'.repeat(201), sets: [{ weight: 40, reps: 10 }] }]);
  ok('X2-4 201字は 400 EX_NOTE', big.status === 400 && /EX_NOTE/.test(JSON.stringify(big)));
}

// ---- X3 会員：確かめた種目の文は remark・未確認は出ない・noteAt に ord:0 ----
{
  const k = await mine();
  const se = (k.training.sessions || []).find((x) => x.date === dayOffset(-3));
  const sq = se && se.items.find((i) => i.exercise === 'スクワット'), bp = se && se.items.find((i) => i.exercise === 'ベンチプレス');
  ok('X3-1 ★数字のある種目の確かめた文は種目の remark', !!sq && sq.remark === '架空：足幅を広く' && sq.sets[0].remark === 'セットの文', JSON.stringify(sq));
  ok('X3-2 ★未確認（noteOk:false）の種目の文は出ない', !!bp && !('remark' in bp) && !JSON.stringify(k).includes('未確認の種目の文'), JSON.stringify(bp));
  ok('X3-3 お客様の見え方も同じ', JSON.stringify(shown(await preview())) === JSON.stringify(shown(k)));
  const o = await one(sX);
  ok('X3-4 ★直す画面の noteAt に 1:0（数字のある種目の種目の文）・2:0 は無い', o.status === 200 && o.extra.noteAt.includes('1:0') && !o.extra.noteAt.includes('2:0') && o.extra.noteAt.includes('3:0'), JSON.stringify(o.extra.noteAt));
  const keep = env.MEMBER_SET_NOTE_SINCE; delete env.MEMBER_SET_NOTE_SINCE;
  ok('X3-5 切り替えが無効なら出ない', !shown(await mine()).includes('架空：足幅を広く'));
  env.MEMBER_SET_NOTE_SINCE = keep;
}

// ---- X4 直す（新しい画面＝exNoteAll:true）：時刻を文で引き継ぐ・未確認を開いたら出る ----
let sY;
{
  const items = [
    { exercise: 'スクワット', note: '架空：足幅を広く', noteOk: true, sets: [{ weight: 42, reps: 10, note: 'セットの文', noteOk: true }] },
    { exercise: 'ベンチプレス', note: '架空：未確認の種目の文', noteOk: true, sets: [{ weight: 30, reps: 10 }] },
  ];
  const e = await edit(sX, dayOffset(-3), items, { noteMember: true, exNoteAll: true });
  sY = e.sessionId;
  const sh = shown(await mine());
  ok('X4-1 ★直す：確かめた種目の文が出る・引き継いだ文も出る', e.status === 200 && sh.includes('架空：未確認の種目の文') && sh.includes('架空：足幅を広く'), JSON.stringify([e, sh]));
  ok('X4-2 新しい回の ex_notes に2行', exRows(sY).length === 2);
}

// ---- X5 ★古い画面（exNoteAll なし）は数字のある種目のメモのある回を直せない（消さない） ----
{
  const before = exRows(sY);
  const e = await edit(sY, dayOffset(-3), [{ exercise: 'スクワット', sets: [{ weight: 43, reps: 10 }] }], { noteMember: true });
  ok('X5-1 ★409 EX_NOTE_CLIENT・何も書かない', e.status === 409 && e.code === 'EX_NOTE_CLIENT' && JSON.stringify(exRows(sY)) === JSON.stringify(before) && !!(await sess(sY)), JSON.stringify(e));
  //   数字の無い種目のメモだけの回は今どおり直せる（古い画面も戻せる＝設計67）
  const r = await add(dayOffset(-5), [{ exercise: 'ストレッチ', sets: [], doneOnly: true, note: '実施の文だけ' }]);
  const e2 = await edit(r.sessionId, dayOffset(-5), [{ exercise: 'ストレッチ', sets: [], doneOnly: true, note: '実施の文だけ' }]);
  ok('X5-2 数字の無い種目のメモだけなら exNoteAll なしでも直せる', e2.status === 200, JSON.stringify(e2));
  const r3 = await add(dayOffset(-6), [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10 }] }]);
  const e3 = await edit(r3.sessionId, dayOffset(-6), [{ exercise: 'スクワット', sets: [{ weight: 41, reps: 10 }] }]);
  ok('X5-3 メモの無い回は exNoteAll なしでも直せる', e3.status === 200);
}

// ---- X6 過去分の取り込みは時刻を作らない（数字のある種目の文も出ない） ----
{
  clearRate();
  const im = await call('U_T1', 'k_importDay', { customerId: 'C1', sessionDate: dayOffset(-40), items: [{ exercise: 'スクワット', note: '取り込みの種目の文', sets: [{ weight: 30, reps: 10 }] }], clientReqId: crid() });
  ok('X6-1 取り込みは入るが時刻なし・会員に出ない', im.status === 200 && rowsOf(im.sessionId) === 0 && !shown(await mine()).includes('取り込みの種目の文'), JSON.stringify(im));
}

console.log(`karte-exnote-all: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
