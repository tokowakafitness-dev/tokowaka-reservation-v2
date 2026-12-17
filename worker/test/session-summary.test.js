// 今日のまとめを公式 LINE に1通（設計111・2026-12-17 オーナー決定）。本物の SQLite に全 migration を流し、入口（index.js）から k_addTraining を通す。
//   実行: node worker/test/session-summary.test.js
//   ★守ること（MODEL I-SS1〜I-SS7）：送る中身の値／送らない条件／1人1日1通／失敗の記録／出さないもの／写しの門／保存の応答は送る処理に左右されない
//   ★見本の値だけを使う（会員の氏名・フル ID を書かない）

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { _sumDeps, buildSummary, buildFlex, milestoneOf, pickLike, LIKE_ANIMALS, likeText, SUMMARY_ALT, SUMMARY_URI, summaryStatus } from '../src/lib/session-summary.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');
const ORIGIN = 'https://reservation.tokowaka-gym.com';
const CHANNEL = '1234567890';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
  for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
  }
  db.exec('PRAGMA foreign_keys = ON');
  const env = { LINE_CHANNEL_ID: CHANNEL, _db: db, _kv: {}, _hook: null };
  const exec = (q, args0, how) => {
    let args = args0;
    if (env._hook) { const r = env._hook(q, args); if (r) args = r; }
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
        async run() { return exec(q, this._args, 'run'); }, async first() { return exec(q, this._args, 'first'); }, async all() { return exec(q, this._args, 'all'); } };
    },
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => exec(s._q, s._args, 'run')); db.exec('COMMIT'); return out; }
      catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
    },
  };
  return env;
}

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

const NOW = Date.now();
const jstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const jstIso = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 19) + '+09:00';
const TODAY = jstDay(NOW), dayOff = (n) => jstDay(NOW + n * 86400000);

//   LINE への要求を受ける（status の列を順に返す・例外は 'throw'）
let sent = [], codes = [];
_sumDeps.fetch = async (url, init) => {
  sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
  const c = codes.length ? codes.shift() : 200;
  if (c === 'throw') throw new Error('net');
  return { status: c };
};

function fresh(extra = {}) {
  const env = makeEnv();
  env._kv['jwks:line'] = JSON.stringify({ keys: [pubJwk] });
  Object.assign(env, { MEMBER_KARTE: 'on', MEMBER_KARTE_TRAINING: 'on', KARTE_SESSION_SUMMARY: 'on', KARTE_TRAINING_EXT: 'on', KARTE_TRAINING_EDIT: 'on', KARTE_ZERO_REP: 'on',
    MEMBER_KARTE_NOTES: 'on', MEMBER_SET_NOTE_SINCE: jstIso(NOW - 3600000), LINE_CHANNEL_ACCESS_TOKEN: 'tok-test' }, extra);
  const d = env._db;
  d.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('T1', '一郎', 'U_T1', 'trainer', 1), ('T2', '二郎', 'U_T2', 'trainer', 1)`);
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES
    ('C1', '見本一', 'U_C1', 'T1', '在籍', 1, 1), ('C2', '見本二', '', 'T1', '在籍', 1, 1), ('C3', '見本三', 'U_C3', 'T1', '退会', 1, 1), ('C4', '見本四', 'U_C4', 'T1', '統合済み', 1, 1)`);
  d.exec(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('customers', ${NOW}, 1, 1), ('trainers', ${NOW}, 2, 1), ('reservations', ${NOW}, 0, 1)
    ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`);
  d.prepare(`INSERT INTO karte_notes (note_id, customer_id, session_date, body, author_trainer_id, created_at) VALUES ('N1', 'C1', ?, '社内秘メモ本文', 'T1', 1)`).run(dayOff(-1));
  return env;
}

let seq = 0;
const crid = () => 'ssreq-' + (++seq).toString().padStart(6, '0');
async function call(env, as, action, body = {}) {
  const pend = [];
  const res = await worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ action, idToken: await token(as), ...body }) }), env, { waitUntil(p) { pend.push(p); } });
  await Promise.all(pend);
  let j = {}; try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}
const add = (env, cid, date, items, extra = {}) => { env._db.exec('DELETE FROM karte_rate'); return call(env, 'U_T1', 'k_addTraining', { customerId: cid, sessionDate: date, items, clientReqId: crid(), ...extra }); };
const ledger = (env) => env._db.prepare(`SELECT customer_id, session_date, state, reason, http FROM karte_summary_sends ORDER BY customer_id, session_date`).all().map((r) => Object.assign({}, r));
const allText = (m) => JSON.stringify(m);

// ================= S1 純関数：たとえ・カンマ =================
{
  ok('S1-1 たとえ：総挙上量以下で一番重い（3,450kg → カバ 1,500kg が最後の≦ではなくサイ 2,300）', pickLike(LIKE_ANIMALS, 3450).name === 'サイ');
  ok('S1-2 たとえ：5,000kg ちょうど → アフリカゾウ・1.15 未満は「を持ち上げました！」', likeText({ ...pickLike(LIKE_ANIMALS, 5000), unit: '頭' }, '頭') === '今日は アフリカゾウ を持ち上げました！');
  ok('S1-3 たとえ：12,000kg → ミンククジラ 約1.5頭分', likeText({ ...pickLike(LIKE_ANIMALS, 12000), unit: '頭' }, '頭') === '今日は ミンククジラ 約1.5頭分を持ち上げました！');
  ok('S1-4 たとえ：一番軽いもの（30kg）より軽い → 無い', pickLike(LIKE_ANIMALS, 20) === null);
  const s = buildSummary({ date: TODAY, exercises: ['A'], sets: [{ ex: 'A', w: 100, r: 10 }, { ex: 'A', w: 100, r: 30 }], bestPrev: {}, lastPrev: {}, total: 1, member: null, next: null, like: 'thing' });
  const f = allText(buildFlex(s));
  ok('S1-5 総挙上量は千の位にカンマ（4,000）・物のたとえ（ワゴン車 約1.6台分を動かしました）', f.includes('"4,000"') && f.includes('ワゴン車 約1.6台分を動かしました！'), f.slice(0, 300));
}

// ================= S2 入口から：送る中身の値 =================
{
  const env = fresh();
  //   前の回（2回・前々回に自己ベストの材料）
  await add(env, 'C1', dayOff(-14), [{ exercise: 'ベンチプレス', sets: [{ weight: 57.5, reps: 8 }] }, { exercise: 'スクワット', sets: [{ weight: 70, reps: 10 }] }, { exercise: 'ラットプルダウン', sets: [{ weight: 45, reps: 10 }] }, { exercise: 'デッドリフト', sets: [{ weight: 100, reps: 5 }] }], { notifyMember: true });
  await add(env, 'C1', dayOff(-7), [{ exercise: 'ベンチプレス', sets: [{ weight: 55, reps: 8 }] }, { exercise: 'スクワット', sets: [{ weight: 60, reps: 10 }] }, { exercise: 'ラットプルダウン', sets: [{ weight: 40, reps: 10 }] }, { exercise: 'デッドリフト', sets: [{ weight: 100, reps: 5 }] }, { exercise: 'レッグプレス', sets: [{ weight: 80, reps: 12 }] }], { notifyMember: true });
  ok('S2-0 過去の日の保存は送らない（not_today）', sent.length === 0 && ledger(env).every((r) => r.state === 'skipped' && r.reason === 'not_today'), JSON.stringify(ledger(env)));
  env._db.prepare(`INSERT INTO reservations (reservation_id, customer_id, trainer_id, start_at, end_at, kind, status, created_at) VALUES ('R1', 'C1', 'T1', ?, ?, 'normal', 'booked', 1), ('R0', 'C1', 'T1', ?, ?, 'normal', 'cancelled', 1)`)
    .run(NOW + 7 * 86400000, NOW + 7 * 86400000 + 3600000, NOW + 2 * 86400000, NOW + 2 * 86400000 + 3600000);
  sent = []; codes = [];
  const r = await add(env, 'C1', TODAY, [
    { exercise: 'ベンチプレス', sets: [{ weight: 60, reps: 8 }, { weight: 60, reps: 6, forced: true }, { weight: 62.5, reps: 0 }] },
    { exercise: 'スクワット', sets: [{ weight: 65, reps: 10 }] },
    { exercise: 'ラットプルダウン', sets: [{ weight: 40, reps: 12 }] },
    { exercise: 'デッドリフト', sets: [{ weight: 90, reps: 5 }] },
    { exercise: 'レッグプレス', sets: [{ weight: 80, reps: 10, note: 'セットの秘密メモ' }] },
    { exercise: 'ストレッチ', sets: [], doneOnly: true },
  ], { notifyMember: true, noteMember: true, zeroRep: true, member: { message: '今日はフォームが安定していました。', todo: ['股関節ストレッチ 2分'] } });
  ok('S2-1 保存は 200・summary queued', r.status === 200 && r.summary === 'queued', JSON.stringify(r));
  ok('S2-2 ★LINE へ1回だけ push・宛先は会員の LINE ID・Retry-Key あり', sent.length === 1 && sent[0].body.to === 'U_C1' && /^[0-9a-f-]{36}$/.test(sent[0].headers['X-Line-Retry-Key']) && sent[0].url === 'https://api.line.me/v2/bot/message/push', JSON.stringify(sent.map((x) => x.body.to)));
  const m = sent[0] && sent[0].body.messages[0];
  const t = allText(m);
  ok('S2-3 Flex・代替テキストは中身を含まない固定の文', m.type === 'flex' && m.altText === SUMMARY_ALT);
  ok('S2-4 ★自己ベスト：ベンチ 60kg × 8回（これまで 57.5kg × 8回）', t.includes('自己ベスト更新：ベンチプレス 60kg × 8回') && t.includes('これまでの最高 57.5kg × 8回'), t);
  //   総挙上量：60*8 + 65*10 + 40*12 + 90*5 + 80*10 = 480+650+480+450+800 = 2,860（無理やり・回数0 は入らない）
  ok('S2-5 ★総挙上量 2,860kg（無理やり・回数0 を足さない）・たとえ＝サイ（2,300kg）', t.includes('"2,860"') && t.includes('今日は サイ 約1.2頭分を持ち上げました！'), t.match(/"[\d,]+"/g) + '');
  ok('S2-6 種目6・セット6（回数0 は数えない・無理やりは本セット）', t.includes('{"type":"text","text":"6","wrap":true,"size":"lg"') && (t.match(/"text":"6"/g) || []).length === 2, t);
  ok('S2-7 ★伸び：スクワット 60→65kg ＋5kg・ラット 40kg×10→×12 ＋2回', t.includes('60kg × 10 → 65kg × 10') && t.includes('＋5kg') && t.includes('40kg × 10 → 40kg × 12') && t.includes('＋2回'), t);
  ok('S2-8 ★下がった数字は出さない（デッド 100→90・レッグ 12→10・ベンチは自己ベストの側）', !t.includes('デッドリフト') && !t.includes('レッグプレス'), t);
  ok('S2-9 ★通算3回（節目でない）は回数の欄ごと出さない・今月の回数と点も出さない（I-SS7）', !t.includes('通算') && !t.includes('今月') && !t.includes('続けている') && !t.includes('●') && !t.includes('回目'), t);
  ok('S2-10 トレーナーから・次回までに', t.includes('今日はフォームが安定していました。') && t.includes('次回までに：股関節ストレッチ 2分'), t);
  ok('S2-11 ★次回は booked だけ（取消は出さない）・担当の名前', t.includes('担当 一郎') && (t.match(/〜/g) || []).length === 1, t);
  ok('S2-12 カルテのトレーニングのタブへのボタン', t.includes(SUMMARY_URI) && SUMMARY_URI.endsWith('?tab=training') && t.includes('カルテで今日の記録を見る'));
  ok('S2-13 ★出さない：回数0・社内メモ・セットのメモ・体の注意', !t.includes('62.5') && !t.includes('社内秘') && !t.includes('セットの秘密メモ') && !t.includes('挙がらず'), t);
  ok('S2-16 ★Flex に空の contents・margin "none" が無い（LINE に弾かれる形を作らない）', !/"contents":\[\]/.test(t) && !/"margin":"none"/.test(t));
  ok('S2-17 Flex の大きさは LINE の上限（30KB）より十分小さい', Buffer.byteLength(t) < 20000, String(Buffer.byteLength(t)));
  ok('S2-14 台帳：sent 200', JSON.stringify(ledger(env).filter((x) => x.session_date === TODAY)) === JSON.stringify([{ customer_id: 'C1', session_date: TODAY, state: 'sent', reason: null, http: 200 }]), JSON.stringify(ledger(env)));
  ok('S2-15 ★台帳に LINE ID・文面の列が無い', !Object.keys(env._db.prepare('SELECT * FROM karte_summary_sends LIMIT 1').get()).some((k) => /line|message|text|body/.test(k)));

  // ---- S3 1人1日1通 ----
  sent = [];
  const r2 = await add(env, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 70, reps: 8 }] }], { notifyMember: true });
  ok('S3-1 ★同じ日の2回目の保存は送らない（保存は通る）', r2.status === 200 && sent.length === 0 && ledger(env).filter((x) => x.session_date === TODAY).length === 1, JSON.stringify(r2));
  //   同じ送信番号の送り直し（replay）
  env._db.exec('DELETE FROM karte_summary_sends'); env._db.exec('DELETE FROM karte_rate');
  const id = crid();
  const body = { customerId: 'C1', sessionDate: TODAY, items: [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 5 }] }], clientReqId: id, notifyMember: true };
  await call(env, 'U_T1', 'k_addTraining', body);
  sent = []; env._db.exec('DELETE FROM karte_summary_sends'); env._db.exec('DELETE FROM karte_rate');
  const rp = await call(env, 'U_T1', 'k_addTraining', body);
  ok('S3-2 ★送り直し（replay）は送らない・台帳にも書かない', rp.replayed === true && sent.length === 0 && ledger(env).length === 0, JSON.stringify(rp));
  //   直す画面は送らない
  env._db.exec('DELETE FROM karte_rate');
  const one = await call(env, 'U_T1', 'k_training', { customerId: 'C1' });
  const s0 = (one.sessions || [])[0];
  env._db.exec('DELETE FROM karte_rate');
  const ed = await call(env, 'U_T1', 'k_editTraining', { sessionId: s0.session_id, rev: s0.rev, sessionDate: TODAY, items: [{ exercise: 'ベンチプレス', sets: [{ weight: 52, reps: 5 }] }], clientReqId: crid(), notifyMember: true });
  ok('S3-3 ★直す画面（k_editTraining）は送らない', ed.status === 200 && sent.length === 0 && ledger(env).length === 0, JSON.stringify(ed).slice(0, 200));
  ok('S3-4 k_training の頭に sessionSummary: true', one.sessionSummary === true);
}

// ================= S4 送らない条件 =================
{
  const cases = [
    ['S4-1 KARTE_SESSION_SUMMARY が off', { KARTE_SESSION_SUMMARY: '' }, 'C1', { notifyMember: true }, null],
    ['S4-2 MEMBER_KARTE_TRAINING が off', { MEMBER_KARTE_TRAINING: 'off' }, 'C1', { notifyMember: true }, null],
    ['S4-3 切り替え off', {}, 'C1', { notifyMember: false }, 'trainer_off'],
    ['S4-4 古い画面（鍵なし）', {}, 'C1', {}, 'old_client'],
    ['S4-5 LINE ID なし', {}, 'C2', { notifyMember: true }, 'no_line'],
    ['S4-6 退会', {}, 'C3', { notifyMember: true }, 'status'],
    ['S4-7 統合済み', {}, 'C4', { notifyMember: true }, 'status'],
    ['S4-8 鍵なし', { LINE_CHANNEL_ACCESS_TOKEN: '' }, 'C1', { notifyMember: true }, 'no_token'],
  ];
  for (const [name, ex, cid, extra, reason] of cases) {
    const env = fresh(ex);
    sent = [];
    const r = await add(env, cid, TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 5 }] }], extra);
    const L = ledger(env);
    const good = r.status === 200 && sent.length === 0 && (reason === null ? L.length === 0 : (L.length === 1 && L[0].state === 'skipped' && L[0].reason === reason));
    ok(name + (reason ? '（' + reason + '）' : '（台帳にも書かない）'), good, JSON.stringify({ st: r.status, L, n: sent.length }));
    if (name.startsWith('S4-1') || name.startsWith('S4-2')) {
      env._db.exec('DELETE FROM karte_rate');
      const k = await call(env, 'U_T1', 'k_training', { customerId: 'C1' });
      ok(name + '：k_training の sessionSummary は偽', k.sessionSummary === false);
    }
  }
  //   数字の無い種目だけ
  const env2 = fresh(); sent = [];
  await add(env2, 'C1', TODAY, [{ exercise: 'ストレッチ', sets: [], doneOnly: true }], { notifyMember: true });
  ok('S4-10 数字の無い種目だけは送らない（empty）', sent.length === 0 && ledger(env2)[0].reason === 'empty', JSON.stringify(ledger(env2)));
}

// ================= S5 失敗の記録 =================
{
  const run = async (cs) => { const env = fresh(); sent = []; codes = cs.slice(); const r = await add(env, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 5 }] }], { notifyMember: true }); return { env, r, L: ledger(env)[0] }; };
  let x = await run([500, 200]);
  ok('S5-1 ★5xx は同じ鍵で1回だけ送り直す→sent', sent.length === 2 && sent[0].headers['X-Line-Retry-Key'] === sent[1].headers['X-Line-Retry-Key'] && x.L.state === 'sent', JSON.stringify(x.L));
  x = await run([500, 409]);
  ok('S5-2 送り直しが 409（同じ鍵を受け付け済み）→sent 409', sent.length === 2 && x.L.state === 'sent' && x.L.http === 409, JSON.stringify(x.L));
  x = await run([500, 500]);
  ok('S5-3 ★2回とも 5xx→failed（3回目は送らない）', sent.length === 2 && x.L.state === 'failed' && x.L.http === 500, JSON.stringify(x.L));
  x = await run(['throw', 'throw']);
  ok('S5-4 通信の例外→failed http 0', sent.length === 2 && x.L.state === 'failed' && x.L.http === 0, JSON.stringify(x.L));
  x = await run([400]);
  ok('S5-5 ★400 は送り直さない→failed 400', sent.length === 1 && x.L.state === 'failed' && x.L.http === 400, JSON.stringify(x.L));
  x = await run([429]);
  ok('S5-6 429（月の上限など）は送り直さない→failed 429', sent.length === 1 && x.L.state === 'failed' && x.L.http === 429, JSON.stringify(x.L));
  //   保存の応答は送る処理の失敗に左右されない
  ok('S5-7 ★送る処理が失敗しても保存は 200', x.r.status === 200 && !!x.r.sessionId);
  //   材料の読みが壊れた
  const env = fresh(); sent = [];
  env._hook = (q) => { if (/FROM karte_tr_exercises WHERE session_id/.test(q)) throw new Error('boom'); return null; };
  const r = await add(env, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 5 }] }], { notifyMember: true });
  env._hook = null;
  ok('S5-8 ★材料の読みが失敗→failed read・送らない・保存は 200', r.status === 200 && sent.length === 0 && ledger(env)[0].state === 'failed' && ledger(env)[0].reason === 'read', JSON.stringify(ledger(env)));
  //   sending のまま10分超 → 読む口が lost に
  env._db.prepare(`INSERT INTO karte_summary_sends (customer_id, session_date, session_id, state, created_at, updated_at) VALUES ('C2', ?, 'sx', 'sending', ?, ?)`).run(TODAY, NOW - 20 * 60000, NOW - 20 * 60000);
  const st = await summaryStatus(env, NOW);
  ok('S5-9 ★10分超の sending は lost（stale）として数える・状態の口は数だけ', st.ok && st.days[TODAY]['lost:stale'] === 1 && st.days[TODAY]['failed:read'] === 1 && !JSON.stringify(st).includes('C2'), JSON.stringify(st));
}

{
  //   読んだ後・送る前に宛先が変わった（統合・付け替え・退会）→ 送らない
  const env = fresh(); sent = [];
  let n = 0;
  env._hook = (q) => { if (/SELECT COALESCE\(line_user_id, ''\) AS u, contract_status AS cs FROM customers/.test(q) && ++n === 2) env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'C1'`); return null; };
  await add(env, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 5 }] }], { notifyMember: true });
  env._hook = null;
  ok('S5-10 ★送る直前に宛先・契約の状態が変わっていたら送らない（changed）', sent.length === 0 && ledger(env)[0].reason === 'changed', JSON.stringify(ledger(env)));
}
// ================= S6 お客様への文の切り替え・写しの門 =================
{
  const items = [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 5 }] }];
  const mem = { message: '見本のひとこと', todo: ['見本の宿題'] };
  for (const [name, ex] of [['S6-1 MEMBER_KARTE_NOTES が off', { MEMBER_KARTE_NOTES: '' }], ['S6-2 MEMBER_SET_NOTE_SINCE が未設定', { MEMBER_SET_NOTE_SINCE: '' }], ['S6-3 SINCE が未来', { MEMBER_SET_NOTE_SINCE: jstIso(NOW + 3600000) }]]) {
    const env = fresh(ex); sent = [];
    await add(env, 'C1', TODAY, items, { notifyMember: true, member: mem });
    const t = allText(sent[0] && sent[0].body);
    ok(name + '：★トレーナーから・次回までにを出さない（他は送る）', sent.length === 1 && !t.includes('見本のひとこと') && !t.includes('見本の宿題'), t.slice(0, 200));
  }
  //   設計111 改訂4：k_training の頭の summaryNote＝まとめに「お客様へ」が載るときだけ真（画面はこれが真のときだけ保存の前に一言を問う）
  for (const [name, ex, want] of [['S6-5 全部 on', {}, true], ['S6-6 MEMBER_KARTE_NOTES が off', { MEMBER_KARTE_NOTES: '' }, false], ['S6-7 SINCE が未設定', { MEMBER_SET_NOTE_SINCE: '' }, false], ['S6-8 SINCE が未来', { MEMBER_SET_NOTE_SINCE: jstIso(NOW + 3600000) }, false], ['S6-9 KARTE_SESSION_SUMMARY が off', { KARTE_SESSION_SUMMARY: '' }, false]]) {
    const e = fresh(ex);
    const k = await call(e, 'U_T1', 'k_training', { customerId: 'C1' });
    ok(name + '：★k_training の summaryNote は ' + want, k.success === true && k.summaryNote === want, JSON.stringify({ s: k.success, n: k.summaryNote }));
  }
  const env = fresh(); sent = [];
  env._db.prepare(`INSERT INTO reservations (reservation_id, customer_id, trainer_id, start_at, end_at, kind, status, created_at) VALUES ('R1', 'C1', 'T1', ?, ?, 'normal', 'booked', 1)`).run(NOW + 86400000, NOW + 86400000 + 3600000);
  env._db.exec(`INSERT INTO customer_sync_version (customer_id, dirty_seq, resv_covers_seq) VALUES ('C1', 5, 3)`);
  await add(env, 'C1', TODAY, items, { notifyMember: true });
  ok('S6-4 ★写しが書き込みの印を含まない（I79）なら次回を出さない', sent.length === 1 && !allText(sent[0].body).includes('担当 一郎'), allText(sent[0] && sent[0].body).slice(0, 300));
}

// ================= S7 通算の節目だけ祝う（I-SS7・2026-12-17 オーナー決定） =================
{
  const want = { 1: null, 9: null, 10: 10, 11: null, 24: null, 25: 25, 49: null, 50: 50, 75: null, 99: null, 100: 100, 125: null, 150: 150, 175: null, 200: 200, 1000: 1000 };
  ok('S7-1 節目の判定（10・25・50・100、以後50ごと）', Object.entries(want).every(([n, m]) => milestoneOf(Number(n)) === m) && milestoneOf(0) === null && milestoneOf(NaN) === null && milestoneOf(10.5) === null,
    JSON.stringify(Object.keys(want).map((n) => [n, milestoneOf(Number(n))])));
  const base = { date: TODAY, exercises: ['A'], sets: [{ ex: 'A', w: 50, r: 5 }], bestPrev: {}, lastPrev: {}, member: null, next: null, like: 'animal' };
  const t50 = allText(buildFlex(buildSummary({ ...base, total: 50 })));
  const t51 = allText(buildFlex(buildSummary({ ...base, total: 51 })));
  ok('S7-2 ★節目（50）は「通算 50 回目です！」', t50.includes('通算 50 回目です！') && !t50.includes('今月'), t50.slice(0, 400));
  ok('S7-3 ★節目でない（51）は欄ごと出さない', !t51.includes('通算') && !t51.includes('回目') && !t51.includes('🎉'), t51.slice(0, 400));
  ok('S7-4 要約に今月の回数・通算の数そのものを持たない（節目だけ）', !('month' in buildSummary({ ...base, total: 51 })) && !('total' in buildSummary({ ...base, total: 51 })));
  //   入口から：過去9日＋今日＝通算10 → 祝う／過去10日＋今日＝通算11 → 出さない
  for (const [past, show] of [[9, true], [10, false]]) {
    const env = fresh(); sent = [];
    for (let i = past; i >= 1; i--) await add(env, 'C1', dayOff(-i), [{ exercise: 'ベンチプレス', sets: [{ weight: 40, reps: 5 }] }], { notifyMember: true });
    sent = [];
    await add(env, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 40, reps: 5 }] }], { notifyMember: true });
    const t = allText(sent[0] && sent[0].body);
    ok('S7-' + (past + 1) + ' ★入口から：通算' + (past + 1) + '回目は' + (show ? '「通算 10 回目です！」を出す' : '欄を出さない'),
      sent.length === 1 && (show ? t.includes('通算 10 回目です！') : !t.includes('通算')) && !t.includes('今月') && !t.includes('●'), t.slice(0, 400));
  }
}

console.log(`${fail ? '❌' : '✅'} 今日のまとめの LINE（設計111） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
