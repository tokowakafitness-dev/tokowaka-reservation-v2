// 今日のまとめを公式 LINE に1通（設計111・2026-12-17 オーナー決定）。本物の SQLite に全 migration を流し、入口（index.js）から k_addTraining を通す。
//   実行: node worker/test/session-summary.test.js
//   ★守ること（MODEL I-SS1〜I-SS7）：送る中身の値／送らない条件／1人1日1通／失敗の記録／出さないもの／写しの門／保存の応答は送る処理に左右されない
//   ★見本の値だけを使う（会員の氏名・フル ID を書かない）

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { _sumDeps, buildSummary, buildFlex, milestoneOf, LIKE_TIERS, tierIndex, tierOf, nextTier, reachedTier, likeEq, SUMMARY_ALT, SUMMARY_URI, summaryStatus, sendSessionSummary } from '../src/lib/session-summary.js';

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

//   ★検査の「今」は JST の今日 12:00 から実時間で進める（2026-12-25 0:01 に S5-9 が落ちた：20分前の行が前の日の欄に入る）
{
  const REAL_NOW = Date.now, T0 = REAL_NOW(), DAY = 86400000, J = 9 * 3600000;
  const noon = Math.floor((T0 + J) / DAY) * DAY - J + 12 * 3600000;
  Date.now = () => noon + (REAL_NOW() - T0);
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

// ================= S1 純関数：たとえの段（設計111 改訂5）・カンマ =================
//   ★表の中身（名前・重さ）は見ない。段の選び方・あと何 kg・到達の判定を、表から取った値で確かめる（オーナーが表を直しても通る）
const noMonthCount = (t) => !/今月\s*の?\s*\d+\s*回/.test(t) && !t.includes('今月の回数');
{
  const TT = LIKE_TIERS, w = (k) => TT[k][2], L = TT.length;
  ok('S1-0 表は軽い順・重さ>0・名前・絵・数え方がある（下の検査は表から値を取る＝8段以上を前提）', TT.length >= 8 && TT.every((r, k) => r.length === 4 && r[0] && r[1] && r[3] && r[2] > 0 && (k === 0 || r[2] > TT[k - 1][2])));
  ok('S1-1 段の選び方：ちょうど段の重さ＝その段・1kg 足りない＝1つ下・一番軽い段より軽い／0 は -1',
    tierIndex(w(1)) === 1 && tierIndex(w(1) - 1) === 0 && tierIndex(w(0) - 1) === -1 && tierIndex(0) === -1 && tierIndex(w(L - 1) * 3) === L - 1);
  const mid = Math.round((w(2) + w(3)) / 2);
  ok('S1-2 あと何 kg：次の段の重さ − 今の合計', nextTier(mid).name === TT[3][0] && nextTier(mid).rest === w(3) - mid && nextTier(w(0) - 100).name === TT[0][0] && nextTier(w(0) - 100).rest === 100);
  ok('S1-3 ★一番重い段を超えたら次は無い', nextTier(w(L - 1)) === null && nextTier(w(L - 1) * 5) === null);
  ok('S1-4 ★到達の判定：前回までの今月の合計では届かず今日で届いた日だけ（同じ段の中・下がる向きは偽）',
    reachedTier(w(2) - 1, w(2)) === true && reachedTier(w(2), w(2) + 10) === false && reachedTier(0, w(0)) === true && reachedTier(w(0) - 2, w(0) - 1) === false && reachedTier(w(1) - 1, w(3)) === true && reachedTier(w(3), w(2)) === false);
  const v5 = Math.round((w(4) + w(5)) / 2), x = tierOf(v5), r5 = Math.round(v5 / w(4) * 10) / 10;
  ok('S1-5 何つ分は表の数え方で・小数1桁（.0 は付けない）', x.name === TT[4][0] && likeEq(x) === TT[4][1] + ' ' + TT[4][0] + ' 約' + String(r5) + TT[4][3] + '分' && likeEq(tierOf(w(4))) === TT[4][1] + ' ' + TT[4][0] + ' 約1' + TT[4][3] + '分', likeEq(x));
  ok('S1-6 ★一番重い段を超えた合計は一番重い段の n つ分', tierOf(w(L - 1) * 3).name === TT[L - 1][0] && likeEq(tierOf(w(L - 1) * 3)).endsWith('約3' + TT[L - 1][3] + '分'));
  const base = { date: TODAY, exercises: ['A'], bestPrev: {}, lastPrev: {}, total: 1, member: null, next: null };
  const f = allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 100, r: 10 }, { ex: 'A', w: 100, r: 30 }], monthPrevKg: 0 })));
  ok('S1-7 今日の合計は千の位にカンマ（4,000）', f.includes('"4,000"'), f.slice(0, 300));
  //   段の途中（到達でない）：「今月の合計 M kg ＝ …」＋「次の … まで あと X kg」
  const prev = w(5) + 10, today = 10 * 10;   // 今日 100kg・段5の中のまま
  const f2 = allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 10, r: 10 }], monthPrevKg: prev })));
  const M = prev + today;
  ok('S1-8 ★段の途中：今月の合計 M kg ＝ 段のたとえ・次の段まであと X kg', f2.includes('今月の合計 ' + M.toLocaleString('en-US') + 'kg ＝ ' + likeEq(tierOf(M))) && f2.includes('次の ' + TT[6][0] + ' まで あと ' + (w(6) - M).toLocaleString('en-US') + 'kg') && !f2.includes('到達'), f2.slice(0, 600));
  //   今日で段に上がった：「絵＋名前に到達！」
  const f3 = allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 10, r: 10 }], monthPrevKg: w(6) - 50 })));
  ok('S1-9 ★今日で段に上がったら「○○に到達！」（＝の行は出さない）', f3.includes(TT[6][0] + 'に到達！') && f3.includes(TT[6][1]) && !f3.includes('＝') && f3.includes('次の ' + TT[7][0] + ' まで あと ' + (w(7) - (w(6) + 50)).toLocaleString('en-US') + 'kg'), f3.slice(0, 600));
  //   一番軽い段の前：「次の … まで あと X kg」だけ
  const f4 = allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 10, r: 10 }], monthPrevKg: 0 })));
  ok('S1-10 ★一番軽い段の前は「次の 一番軽い段 まで あと X kg」だけ', f4.includes('次の ' + TT[0][0] + ' まで あと ' + (w(0) - 100).toLocaleString('en-US') + 'kg') && !f4.includes('今月の合計') && !f4.includes('到達'), f4.slice(0, 600));
  //   一番重い段を超えた：次の行なし
  const f5 = allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 10, r: 10 }], monthPrevKg: w(L - 1) + 1 })));
  ok('S1-11 ★一番重い段を超えたら「次の」行を出さない', !f5.includes('次の ') && f5.includes(likeEq(tierOf(w(L - 1) + 101))), f5.slice(0, 600));
  ok('S1-12 ★先月との比較・減った数字・今月の回数を出さない', [f2, f3, f4, f5].every((t) => !t.includes('先月') && !t.includes('減') && !t.includes('−') && noMonthCount(t)));
  //   関門② 中：小数の重さは丸める前に足す（0.4kg×1 が今日 0kg・今月 1kg に化けない／今月 = round(前 + 今日)）
  const f6 = allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 2.5, r: 1 }, { ex: 'A', w: 2.5, r: 1 }, { ex: 'A', w: 0.3, r: 1 }], monthPrevKg: w(1) + 0.4 })));
  ok('S1-14 ★小数の重さ：今月の合計は丸める前の和を丸める（前 +0.4・今日 5.3 → +5.7 → +6）', f6.includes('今月の合計 ' + (w(1) + 6).toLocaleString('en-US') + 'kg'), f6.slice(0, 600));
  //   関門② 軽：段の表が空でも空の枠を作らない
  ok('S1-15 段が無い（表が空）の形でも空の contents・空の text を作らない', (() => { const sv = LIKE_TIERS.splice(0); try { const z = allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 10, r: 10 }], monthPrevKg: 0 }))); return !/"contents":\[\]/.test(z) && !/"text":""/.test(z); } finally { LIKE_TIERS.push(...sv); } })());
  ok('S1-13 今日の重さが0（数字の無い種目だけ等）は今月の段を出さない', !allText(buildFlex(buildSummary({ ...base, sets: [{ ex: 'A', w: 0, r: 10 }], monthPrevKg: 9999 }))).includes('今月'));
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
  const mk = 57.5 * 8 + 70 * 10 + 45 * 10 + 100 * 5 + 55 * 8 + 60 * 10 + 40 * 10 + 100 * 5 + 80 * 12;   // 前の2回（同じ月なら今月に入る）
  const inMonth = dayOff(-14).slice(0, 7) === TODAY.slice(0, 7), mExp = (inMonth ? (dayOff(-7).slice(0, 7) === TODAY.slice(0, 7) ? mk : 80 * 12 + 55 * 8 + 60 * 10 + 40 * 10 + 100 * 5) : (dayOff(-7).slice(0, 7) === TODAY.slice(0, 7) ? 55 * 8 + 60 * 10 + 40 * 10 + 100 * 5 + 80 * 12 : 0)) + 2860;
  ok('S2-5 ★総挙上量 2,860kg（無理やり・回数0 を足さない）・今月の合計＝その日までの今月の回の和（同じ数え方）', t.includes('"2,860"') && t.includes(tierOf(mExp) && !reachedTier(mExp - 2860, mExp) ? '今月の合計 ' + mExp.toLocaleString('en-US') + 'kg ＝ ' + likeEq(tierOf(mExp)) : (tierOf(mExp) ? tierOf(mExp).name + 'に到達！' : '次の ')), String(mExp) + ' ' + t.slice(0, 900));
  ok('S2-6 種目6・セット6（回数0 は数えない・無理やりは本セット）', t.includes('{"type":"text","text":"6","wrap":true,"size":"lg"') && (t.match(/"text":"6"/g) || []).length === 2, t);
  ok('S2-7 ★伸び：スクワット 60→65kg ＋5kg・ラット 40kg×10→×12 ＋2回', t.includes('60kg × 10 → 65kg × 10') && t.includes('＋5kg') && t.includes('40kg × 10 → 40kg × 12') && t.includes('＋2回'), t);
  ok('S2-8 ★下がった数字は出さない（デッド 100→90・レッグ 12→10・ベンチは自己ベストの側）', !t.includes('デッドリフト') && !t.includes('レッグプレス'), t);
  ok('S2-9 ★通算3回（節目でない）は回数の欄ごと出さない・今月の回数と点も出さない（I-SS7）', !t.includes('通算') && noMonthCount(t) && !t.includes('続けている') && !t.includes('●') && !t.includes('回目'), t);
  ok('S2-10 トレーナーから・次回までに', t.includes('今日はフォームが安定していました。') && t.includes('次回までに：股関節ストレッチ 2分'), t);
  ok('S2-11 ★次回は booked だけ（取消は出さない）・担当の名前', t.includes('担当 一郎') && (t.match(/〜/g) || []).length === 1, t);
  ok('S2-12 カルテのトレーニングのタブへのボタン', t.includes(SUMMARY_URI) && SUMMARY_URI.endsWith('?tab=training') && t.includes('カルテで今日の記録を見る'));
  ok('S2-13 ★出さない：回数0・社内メモ・セットのメモ・体の注意', !t.includes('62.5') && !t.includes('社内秘') && !t.includes('セットの秘密メモ') && !t.includes('挙がらず'), t);
  ok('S2-16 ★Flex に空の contents・margin "none"・空の text が無い（LINE に弾かれる形を作らない）', !/"contents":\[\]/.test(t) && !/"margin":"none"/.test(t) && !/"text":""/.test(t));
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
  const base = { date: TODAY, exercises: ['A'], sets: [{ ex: 'A', w: 50, r: 5 }], bestPrev: {}, lastPrev: {}, member: null, next: null, monthPrevKg: 0, lifePrevKg: 0 };
  const t50 = allText(buildFlex(buildSummary({ ...base, total: 50 })));
  const t51 = allText(buildFlex(buildSummary({ ...base, total: 51 })));
  ok('S7-2 ★節目（50）は「通算 50 回目です！」', t50.includes('通算 50 回目です！') && noMonthCount(t50), t50.slice(0, 400));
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
      sent.length === 1 && (show ? t.includes('通算 10 回目です！') : !t.includes('通算')) && noMonthCount(t) && !t.includes('●'), t.slice(0, 400));
  }
}

// ================= S8 今月の合計のたとえ・通い始めてからの合計（設計111 改訂5・入口から） =================
{
  const w = (k) => LIKE_TIERS[k][2];
  const mStart = TODAY.slice(0, 8) + '01';
  const prevMonthDay = jstDay(Date.parse(mStart + 'T00:00:00+09:00') - 86400000);
  //   先月の回・今月の回（同じ数え方の外：無理やり・削除した回）を置いてから今日を保存
  const env = fresh(); sent = [];
  await add(env, 'C1', prevMonthDay, [{ exercise: 'デッドリフト', sets: [{ weight: 200, reps: 50 }] }], { notifyMember: true });   // 先月 10,000kg＝入らない
  const early = TODAY === mStart ? null : mStart;
  if (early) {
    await add(env, 'C1', early, [{ exercise: 'スクワット', sets: [{ weight: 100, reps: 3 }, { weight: 120, reps: 5, forced: true }] }], { notifyMember: true });   // 今月 300kg（無理やり 600 は入らない）
    await add(env, 'C1', early, [{ exercise: 'スクワット', sets: [{ weight: 100, reps: 40 }] }], { notifyMember: true });   // 今月 4,000kg → 消す
    const s2 = env._db.prepare(`SELECT s.session_id FROM karte_tr_sessions s JOIN karte_tr_sets t ON t.session_id = s.session_id WHERE s.customer_id = 'C1' AND s.session_date = ? AND t.reps = 40 LIMIT 1`).get(early);   // 4,000kg の回（作った時刻が同じでも取り違えない）
    env._db.prepare(`UPDATE karte_tr_sessions SET deleted_at = 1 WHERE session_id = ?`).run(s2.session_id);
  }
  sent = [];
  await add(env, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 4 }] }], { notifyMember: true });   // 今日 200kg
  const t = allText(sent[0] && sent[0].body);
  const M = (early ? 300 : 0) + 200;
  ok('S8-1 ★今月の合計＝今月のその日までの生きた回（先月・削除した回・無理やりを除く・今日を足す）', sent.length === 1 && t.includes('次の ' + nextTier(M).name + ' まで あと ' + nextTier(M).rest.toLocaleString('en-US') + 'kg') && !t.includes('今月の合計 10,') && !t.includes('4,500'), M + ' ' + t.slice(0, 700));
  //   今日で段に上がる：前回までの今月 w(0)-100・今日 200kg
  const env2 = fresh(); sent = [];
  if (early) {
    await add(env2, 'C1', early, [{ exercise: 'スクワット', sets: [{ weight: (w(0) - 100) / 10, reps: 10 }] }], { notifyMember: true });
    sent = [];
    await add(env2, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 4 }] }], { notifyMember: true });
    const t2 = allText(sent[0] && sent[0].body);
    ok('S8-2 ★今日の回で段に上がったら「○○に到達！」', t2.includes(LIKE_TIERS[0][0] + 'に到達！') && t2.includes('今月の合計 ' + (w(0) + 100).toLocaleString('en-US') + 'kg'), t2.slice(0, 700));
    //   同じ月の次の日（段の中のまま）は到達でない＝「＝」の行
  } else ok('S8-2（月初の日は前の今月の回を置けない＝省く）', true);
  //   節目の日：通い始めてからの合計（先月を含む・削除した回を除く）
  const env3 = fresh(); sent = [];
  for (let i = 9; i >= 1; i--) await add(env3, 'C1', dayOff(-i - 40), [{ exercise: 'デッドリフト', sets: [{ weight: 100, reps: 10 }] }], { notifyMember: true });   // 9回×1,000kg
  sent = [];
  await add(env3, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 4 }] }], { notifyMember: true });
  const t3 = allText(sent[0] && sent[0].body);
  const Y = 9000 + 200;
  ok('S8-3 ★節目の日だけ「通い始めてからの合計 Y kg ＝ たとえ」', t3.includes('通算 10 回目です！') && t3.includes('通い始めてからの合計 ' + Y.toLocaleString('en-US') + 'kg ＝ ' + likeEq(tierOf(Y))), t3.slice(0, 900));
  const env4 = fresh(); sent = [];
  for (let i = 10; i >= 1; i--) await add(env4, 'C1', dayOff(-i - 40), [{ exercise: 'デッドリフト', sets: [{ weight: 100, reps: 10 }] }], { notifyMember: true });
  sent = [];
  await add(env4, 'C1', TODAY, [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 4 }] }], { notifyMember: true });
  ok('S8-4 ★節目でない日は通い始めてからの合計を出さない', !allText(sent[0] && sent[0].body).includes('通い始めてから'));
  ok('S8-5 KARTE_SUMMARY_LIKE の切り替えは無い（表は1本）', !/env\s*&&\s*env\.KARTE_SUMMARY_LIKE|env\.KARTE_SUMMARY_LIKE/.test(readFileSync(join(W, 'src/lib/session-summary.js'), 'utf8')) && !/^KARTE_SUMMARY_LIKE\s*=/m.test(readFileSync(join(W, 'wrangler.toml'), 'utf8')));
}

// ================= S9 "owner"：オーナー本人の会員だけ（設計111 改訂6・試し） =================
{
  function ownerEnv(extra = {}, owner = { role: 'owner', active: 1, line: 'U_OWN' }) {
    const env = fresh({ KARTE_SESSION_SUMMARY: 'owner', ...extra });
    env._db.prepare(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('T9', '見本オーナー', ?, ?, ?)`).run(owner.line, owner.role, owner.active);
    env._db.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES ('C9', '見本九', 'U_OWN', 'T1', '在籍', 1, 1)`);
    return env;
  }
  const items = [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 5 }] }];
  const head = async (env, cid) => { env._db.exec('DELETE FROM karte_rate'); return call(env, 'U_T1', 'k_training', { customerId: cid }); };
  {
    const env = ownerEnv(); sent = [];
    const h = await head(env, 'C9');
    const r = await add(env, 'C9', TODAY, items, { notifyMember: true });
    ok('S9-1 ★owner：オーナー本人の会員には送る（［お客様に送る］を出す・queued・台帳 sent）', h.sessionSummary === true && r.summary === 'queued' && sent.length === 1 && sent[0].body.to === 'U_OWN' && ledger(env).some((x) => x.customer_id === 'C9' && x.state === 'sent'), JSON.stringify({ h: h.sessionSummary, r: r.summary, n: sent.length, L: ledger(env) }));
    sent = [];
    await add(env, 'C9', TODAY, items, { notifyMember: true });
    ok('S9-2 ★owner でも1人1日1通（同じ日の2回目は送らない）', sent.length === 0);
    const h1 = await head(env, 'C1');
    sent = [];
    const r1 = await add(env, 'C1', TODAY, items, { notifyMember: true });
    ok('S9-3 ★owner：他のお客様には送らない・台帳にも書かない・［お客様に送る］を出さない・queued を返さない', h1.sessionSummary === false && h1.summaryNote === false && sent.length === 0 && !ledger(env).some((x) => x.customer_id === 'C1') && r1.status === 200 && !('summary' in r1), JSON.stringify({ h: h1.sessionSummary, r: r1, L: ledger(env) }));
  }
  for (const [name, owner] of [['S9-4 オーナーが在籍でない（active=0）', { role: 'owner', active: 0, line: 'U_OWN' }], ['S9-5 一致する人が owner でない（trainer）', { role: 'trainer', active: 1, line: 'U_OWN' }], ['S9-6 オーナーに LINE が無い', { role: 'owner', active: 1, line: null }]]) {
    const env = ownerEnv({}, owner); sent = [];
    const h = await head(env, 'C9');
    await add(env, 'C9', TODAY, items, { notifyMember: true });
    ok(name + '：★送らない・台帳に書かない・ボタンを出さない', h.sessionSummary === false && sent.length === 0 && ledger(env).length === 0, JSON.stringify({ h: h.sessionSummary, L: ledger(env) }));
  }
  {
    //   判定の読みが失敗＝送らない側
    const env = ownerEnv(); sent = [];
    env._hook = (q) => { if (/t\.role = 'owner'/.test(q)) throw new Error('db'); return null; };
    const h = await head(env, 'C9');
    const r = await add(env, 'C9', TODAY, items, { notifyMember: true });
    env._hook = null;
    ok('S9-7 ★判定が読めないときは送らない・ボタンを出さない（保存は通る）', h.success === true && h.sessionSummary === false && r.status === 200 && sent.length === 0 && ledger(env).length === 0, JSON.stringify({ h: h.sessionSummary, r: r.status, L: ledger(env) }));
  }
  {
    //   関門② 重：判定の後・送る直前までにオーナーが在籍でなくなったら送らない（changed）
    const env = ownerEnv(); sent = [];
    env._hook = (q) => { if (/FROM karte_tr_sessions WHERE session_id = \? AND deleted_at IS NULL/.test(q)) env._db.exec(`UPDATE trainers SET active = 0 WHERE trainer_id = 'T9'`); return null; };
    await add(env, 'C9', TODAY, items, { notifyMember: true });
    env._hook = null;
    ok('S9-12 ★送る直前にオーナーが在籍でなくなったら送らない（skipped changed）', sent.length === 0 && ledger(env).some((x) => x.customer_id === 'C9' && x.state === 'skipped' && x.reason === 'changed'), JSON.stringify(ledger(env)));
  }
  {
    //   軽：会員の LINE が空・オーナーが2人（どちらかと一致すれば本人の会員）
    const env = ownerEnv(); sent = [];
    env._db.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('T7', '見本空', '', 'owner', 1)`);   // C2 の LINE は ''
    const h = await head(env, 'C2');
    ok('S9-13 ★会員の LINE が空なら（オーナーの欄も空で一致しても）本人の会員としない', h.sessionSummary === false);
    const env2 = ownerEnv(); sent = [];
    env2._db.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('T8', '見本オーナー二', 'U_OWN2', 'owner', 1)`);
    env2._db.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES ('C8', '見本八', 'U_OWN2', 'T1', '在籍', 1, 1)`);
    const a = await head(env2, 'C9'), b2 = await head(env2, 'C8'), c3 = await head(env2, 'C1');
    ok('S9-14 オーナーが2人なら、それぞれの本人の会員だけ（他のお客様は出さない）', a.sessionSummary === true && b2.sessionSummary === true && c3.sessionSummary === false);
  }
  {
    const env = ownerEnv({ KARTE_SESSION_SUMMARY: 'Owner' }); sent = [];
    const h = await head(env, 'C9');
    await add(env, 'C9', TODAY, items, { notifyMember: true });
    ok('S9-8 値は厳密に "owner"（"Owner" は off）', h.sessionSummary === false && sent.length === 0 && ledger(env).length === 0);
  }
  {
    const env = ownerEnv();
    const st = await summaryStatus(env, NOW);
    sent = [];
    const rr = await sendSessionSummary(env, { cid: 'C1', sid: 'X', tid: 'T1', date: TODAY, notify: true });
    ok('S9-11 ★送る関数そのものも本人の会員でなければ何もしない（入口の門の二重の守り）', rr === 'not_owner' && sent.length === 0 && ledger(env).length === 0, String(rr));
    ok('S9-9 status に mode（owner）', st.mode === 'owner' && st.on === true, JSON.stringify(st));
    {
      const TOML = readFileSync(join(W, 'wrangler.toml'), 'utf8');
      const vars = TOML.slice(TOML.indexOf('[vars]'), TOML.indexOf('[[d1_databases]]'));
      ok('S9-15 ★wrangler.toml の [vars] は KARTE_SESSION_SUMMARY = "on"（2026-12-18 オーナー決定：全トレーナーの会員で試験）', /^KARTE_SESSION_SUMMARY = "on"$/m.test(vars) && !/^KARTE_SESSION_SUMMARY = "owner"$/m.test(vars));
    }
    ok('S9-10 ★ID を wrangler.toml・コードに書かない（userId の形 U＋32桁の16進が無い）', !/U[0-9a-f]{32}/.test(readFileSync(join(W, 'wrangler.toml'), 'utf8')) && !/U[0-9a-f]{32}/.test(readFileSync(join(W, 'src/lib/session-summary.js'), 'utf8')));
  }
}

console.log(`${fail ? '❌' : '✅'} 今日のまとめの LINE（設計111） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
