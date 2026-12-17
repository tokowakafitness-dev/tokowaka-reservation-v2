// セットのメモ・種目のメモを会員に出す（設計78・2026-12-03 オーナー回答 Q1）を、本物の SQLite に全 migration を流し、入口（index.js）から通す。
//   実行: node worker/test/member-set-remark.test.js
//   ★守ること（MODEL I-M12）：切り替えの日時（MEMBER_SET_NOTE_SINCE）より後に「お客様に見えます」の画面で書いた／直した文だけを出す。
//     未設定・形が不正＝1件も出さない（SQL も出さない）／切り替え前の文・取り込み・古い画面から送った文は出さない／
//     数字を直しただけでは切り替え前の文を出さない／社内メモは出さない／本人と見え方が同じ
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

// ---- S1 切り替えの日時の形 ----
{
  const at = (v) => memberSetNoteSince({ MEMBER_SET_NOTE_SINCE: v });
  ok('S1-1 未設定は null', memberSetNoteSince({}) === null && at('') === null);
  ok('S1-2 日本時間の明示（+09:00）だけ受ける', at('2026-12-10T00:00+09:00') === Date.UTC(2026, 11, 9, 15, 0, 0) && at('2026-12-10T09:30:15+09:00') === Date.UTC(2026, 11, 10, 0, 30, 15));
  ok('S1-3 日付だけ・Z・ほかの時差・空白入り・実在しない日は null',
     [at('2026-12-10'), at('2026-12-10T00:00:00Z'), at('2026-12-10T00:00+00:00'), at('2026-02-30T00:00+09:00'), at('2026-12-10T24:00+09:00'), at('x2026-12-10T00:00+09:00')].every((v) => v === null));
  ok('S1-4 setNoteMemberNow は切り替え以後だけ真', setNoteMemberNow({ MEMBER_SET_NOTE_SINCE: jstIso(NOW - 60000) }, NOW) === true
     && setNoteMemberNow({ MEMBER_SET_NOTE_SINCE: jstIso(NOW + 3600000) }, NOW) === false && setNoteMemberNow({}, NOW) === false);
}

// ---- S2 未設定なら1件も出さない（SQL も出さない）・時刻の行も作らない ----
let sPre;
{
  delete env.MEMBER_SET_NOTE_SINCE;
  const r = await add(dayOffset(-5), ITEMS('切替前のセットの文', '切替前の種目の文'), { noteMember: true });
  sPre = r.sessionId;
  ok('S2-1 保存は 200', r.status === 200, JSON.stringify(r));
  ok('S2-2 ★未設定なら時刻の行を作らない', noteRows() === 0);
  env._log = [];
  const k = await mine();
  ok('S2-3 ★未設定なら会員に1件も出ない', k.status === 200 && k.training && shown(k).length === 0, JSON.stringify(k.training).slice(0, 300));
  ok('S2-4 ★未設定ならメモの SQL を出さない', !env._log.some((q) => /karte_tr_note_at/.test(q)));
  const s = await sess(sPre);
  ok('S2-5 トレーナーの k_training の setNoteMember は偽', s && (await (async () => { clearRate(); return (await call('U_T1', 'k_training', { customerId: 'C1' })).setNoteMember; })()) === false);
}

// ---- S3 切り替え以後・お客様に見えますの画面から書いた文だけ出る ----
let sNew;
{
  env.MEMBER_SET_NOTE_SINCE = jstIso(NOW - 3600000);
  clearRate();
  ok('S3-0 k_training の setNoteMember が真', (await call('U_T1', 'k_training', { customerId: 'C1' })).setNoteMember === true);
  const r = await add(dayOffset(-3), ITEMS('見える文', '見える種目の文'), { noteMember: true });
  sNew = r.sessionId;
  ok('S3-1 時刻の行がセットと種目に1つずつ', r.status === 200 && qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at WHERE session_id = ?`, sNew) === 2);
  const k = await mine(), pv = await preview();
  const sh = shown(k);
  ok('S3-2 ★会員に新しい文が出る（セット・種目）', sh.includes('見える文') && sh.includes('見える種目の文'), JSON.stringify(sh));
  ok('S3-3 ★切り替え前に書いた文は出ない（同じ時刻の画面でも）', !sh.includes('切替前のセットの文') && !sh.includes('切替前の種目の文'));
  ok('S3-4 ★社内メモは出ない', !JSON.stringify(k).includes('社内秘メモ本文') && !JSON.stringify(pv).includes('社内秘メモ本文'));
  ok('S3-5 ★お客様の見え方も同じ文（I-M7）', JSON.stringify(shown(pv)) === JSON.stringify(sh), JSON.stringify(shown(pv)));
  const it = k.training.sessions.filter((s) => s.date === dayOffset(-3))[0].items;
  ok('S3-6 文の付き先：1セット目に付き、2セット目には鍵が無い', it[0].sets[0].remark === '見える文' && !('remark' in it[0].sets[1]) && it[1].remark === '見える種目の文', JSON.stringify(it));
}

// ---- S4 古い画面（noteMember を送らない）から書いた文は出ない ----
{
  const r = await add(dayOffset(-2), ITEMS('古い画面の文', null));
  ok('S4-1 保存は 200・時刻の行は作らない', r.status === 200 && qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at WHERE session_id = ?`, r.sessionId) === 0);
  ok('S4-2 ★会員に出ない', !shown(await mine()).includes('古い画面の文'));
}

// ---- S5 直す：数字だけ直しても切り替え前の文は出ない・文を変えたら出る ----
{
  const e1 = await edit(sPre, dayOffset(-5), ITEMS('切替前のセットの文', '切替前の種目の文', 45), { noteMember: true });
  ok('S5-1 数字だけ直す：200', e1.status === 200, JSON.stringify(e1));
  ok('S5-2 ★数字だけ直しても切り替え前の文は出ない（時刻を引き継がない）', qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at WHERE session_id = ?`, e1.sessionId) === 0
     && !shown(await mine()).some((t) => /切替前/.test(t)));
  //   同じ文を別のセットに移しても出ない（文で対応させる）
  const moved = [{ exercise: 'スクワット', sets: [{ weight: 45, reps: 10 }, { weight: 45, reps: 8, note: '切替前のセットの文' }] }, { exercise: 'ストレッチ', sets: [], doneOnly: true, note: '切替前の種目の文' }];
  const e2 = await edit(e1.sessionId, dayOffset(-5), moved, { noteMember: true });
  ok('S5-3 ★同じ文を別のセットへ移しても出ない', e2.status === 200 && !shown(await mine()).some((t) => /切替前/.test(t)));
  const e3 = await edit(e2.sessionId, dayOffset(-5), ITEMS('直した新しい文', '切替前の種目の文', 45), { noteMember: true });
  const sh = shown(await mine());
  ok('S5-4 ★文を変えたら出る・変えていない種目の文は出ない', e3.status === 200 && sh.includes('直した新しい文') && !sh.includes('切替前の種目の文'), JSON.stringify(sh));
  //   見える文を直すときに数字だけ直すと、時刻を引き継いで出たまま
  const before = q1(env, `SELECT written_at w FROM karte_tr_note_at WHERE session_id = ? AND set_no = 1`, sNew).w;
  const e4 = await edit(sNew, dayOffset(-3), ITEMS('見える文', '見える種目の文', 50), { noteMember: true });
  const after = q1(env, `SELECT written_at w FROM karte_tr_note_at WHERE session_id = ? AND set_no = 1`, e4.sessionId);
  ok('S5-5 見える文は数字を直しても時刻を引き継ぐ', e4.status === 200 && after && after.w === before && shown(await mine()).includes('見える文'));
  //   古い画面から直す（noteMember なし）：新しい文は出ない
  const e5 = await edit(e4.sessionId, dayOffset(-3), ITEMS('古い画面で直した文', '見える種目の文', 50));
  const sh5 = shown(await mine());
  ok('S5-6 ★古い画面で直した新しい文は出ない・引き継いだ文は出る', e5.status === 200 && !sh5.includes('古い画面で直した文') && sh5.includes('見える種目の文'), JSON.stringify(sh5));
  //   同じ文が古い版に2つ（1つは時刻なし）→ 出さない側
  const mixed = await add(dayOffset(-4), ITEMS('重ねた文', null));   // 古い画面＝時刻なし
  const e6 = await edit(mixed.sessionId, dayOffset(-4), [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: '重ねた文' }, { weight: 40, reps: 8, note: '重ねた文' }] }], { noteMember: true });
  ok('S5-7 ★時刻なしの同じ文があれば、新しく増やした同じ文も出さない', e6.status === 200 && !shown(await mine()).includes('重ねた文'));
  //   古い版で同じ文の片方だけに時刻がある（切り替え前の文と後の文が同じ文）→ 出さない側
  const two = await add(dayOffset(-6), [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: '二度の文' }, { weight: 40, reps: 8, note: '二度の文' }] }], { noteMember: true });
  d.prepare(`DELETE FROM karte_tr_note_at WHERE session_id = ? AND set_no = 2`).run(two.sessionId);
  ok('S5-8a 見本：片方だけ時刻がある', qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at WHERE session_id = ?`, two.sessionId) === 1);
  const e8 = await edit(two.sessionId, dayOffset(-6), [{ exercise: 'スクワット', sets: [{ weight: 42, reps: 10, note: '二度の文' }, { weight: 42, reps: 8, note: '二度の文' }] }], { noteMember: true });
  ok('S5-8 ★同じ文の1つでも時刻が無ければ、直した版では両方とも出さない', e8.status === 200 && qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at WHERE session_id = ?`, e8.sessionId) === 0
     && !shown(await mine()).includes('二度の文'));
}

// ---- S6 切り替えの日時を後ろへ動かすと、それより前の文は出ない ----
{
  env.MEMBER_SET_NOTE_SINCE = jstIso(Date.now() + 3600000);
  ok('S6-1 ★切り替えの日時より前の時刻の文は出ない', shown(await mine()).length === 0);
  env.MEMBER_SET_NOTE_SINCE = '2026-12-10';   // 形が不正
  env._log = [];
  ok('S6-2 ★形が不正なら1件も出ない・SQL も出さない', shown(await mine()).length === 0 && !env._log.some((q) => /karte_tr_note_at/.test(q)));
  env.MEMBER_SET_NOTE_SINCE = jstIso(NOW - 3600000);
}

// ---- S7 過去分の取り込みの文は出ない ----
{
  clearRate();
  const r = await call('U_T1', 'k_importDay', { customerId: 'C1', sessionDate: dayOffset(-30), items: ITEMS('取り込みの文', '取り込みの種目の文'), clientReqId: crid() });
  ok('S7-1 取り込みは 200・時刻の行を作らない', r.status === 200 && qn(env, `SELECT COUNT(*) n FROM karte_tr_note_at WHERE session_id = ?`, r.sessionId) === 0, JSON.stringify(r));
  const sh = shown(await mine());
  ok('S7-2 ★取り込みの文は会員に出ない', !sh.includes('取り込みの文') && !sh.includes('取り込みの種目の文'));
}

// ---- S8 MEMBER_KARTE_TRAINING が off なら training ごと出ない ----
{
  env.MEMBER_KARTE_TRAINING = 'off';
  env._log = [];
  const k = await mine();
  ok('S8-1 off なら training は null・メモの SQL も出さない', k.training === null && !env._log.some((q) => /karte_tr_note_at/.test(q)));
  env.MEMBER_KARTE_TRAINING = 'on';
}

// ---- S9 ソース：メモは時刻の表を通してだけ読む ----
{
  const SRC = readFileSync(join(W, 'src/lib/member-set-remark.js'), 'utf8');
  const sql = SRC.slice(SRC.indexOf('db.prepare('), SRC.indexOf('.bind(...ids'));
  const parts = sql.split('UNION ALL');
  ok('S9-1 ★メモを読む SQL は3つとも（本セット・回数0のセット〔設計105〕・種目）karte_tr_note_at から INNER JOIN・written_at >= ?', parts.length === 3
     && parts.every((p) => /FROM karte_tr_note_at a/.test(p) && /a\.written_at >= \?/.test(p) && !/LEFT JOIN/.test(p)));
  const MK = readFileSync(join(W, 'src/lib/member-karte.js'), 'utf8');
  ok('S9-2 member-karte.js 本体はメモの列を読まない', !/\bnote\b/.test(MK) && !/karte_tr_note_at|karte_tr_ex_notes/.test(MK));
  const KA = readFileSync(join(W, 'src/routes/karte.js'), 'utf8');
  ok('S9-3 ★取り込みは trainingRows に時刻を渡さない', /trainingRows\(sid, tr, null\)/.test(KA.slice(KA.indexOf('async function importDay'), KA.indexOf('async function deleteHealthNote'))));
}

console.log(`member-set-remark: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
