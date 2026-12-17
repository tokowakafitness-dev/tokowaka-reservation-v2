// 会員カルテのトレーニングを公開する前の点検（2026-12-12・MEMBER_KARTE_TRAINING を on にする前）
//   実行: node worker/test/member-training-ready.test.js
//   ★Worker の入口（k_addTraining・k_editTraining・c_myKarte）→ 本番の liff/index.html＋liff/karte.js（jsdom）まで1本で通す
//     ＝トレーナーが書いた記録が、お客様の画面に何として出るか（文字そのもの）を見る
//   ★守ること：kg の表記（小数・自重・補助・ドロップ）／無理やりのセットを出さない／社内メモ・他のお客様の記録を出さない／
//     切り替えより前の文・取り込みの文を出さない／直した記録の見え方／トレーナー側の TR_LAYOUT（single・pages）で会員の画面が変わらない
//   ★見本の値だけを使う（会員の氏名・フル ID を書かない）

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import worker from '../src/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');
const ROOT = join(W, '..');
const ORIGIN = 'https://reservation.tokowaka-gym.com';
const CHANNEL = '1234567890';
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

// ---------------- D1 の身代わり（実物の SQLite・全 migration）----------------
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
  for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
  }
  db.exec('PRAGMA foreign_keys = ON');
  const env = { LINE_CHANNEL_ID: CHANNEL, _db: db, _kv: {} };
  const exec = (q, args, how) => {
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

const env = makeEnv();
env._kv['jwks:line'] = JSON.stringify({ keys: [pubJwk] });
env.MEMBER_KARTE = 'on';
env.KARTE_TRAINING_EXT = 'on';
env.KARTE_TRAINING_EDIT = 'on';
env.MEMBER_KARTE_TRAINING = 'on';
const NOW = Date.now();
const d = env._db;
const jstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const dayOffset = (n) => jstDay(NOW + n * 86400000);
const jstIso = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 19) + '+09:00';
d.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('T1', '一郎', 'U_T1', 'trainer', 1), ('T2', '二郎', 'U_T2', 'trainer', 1), ('OWN', '店主', 'U_OWN', 'owner', 1)`);
d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('C1', '見本一', 'U_C1', 'T1', 1, 1), ('C2', '見本二', 'U_C2', 'T2', 1, 1)`);
d.exec(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('customers', ${NOW}, 2, 1), ('trainers', ${NOW}, 3, 1), ('reservations', ${NOW}, 0, 1)
  ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`);
d.prepare(`INSERT INTO karte_notes (note_id, customer_id, session_date, body, author_trainer_id, created_at) VALUES ('N1', 'C1', ?, '社内秘メモ本文', 'T1', 1)`).run(dayOffset(-1));

let reqSeq = 0;
const crid = () => 'mtr-' + (++reqSeq).toString().padStart(6, '0');
async function call(as, action, body = {}) {
  d.exec('DELETE FROM karte_rate');
  const payload = JSON.stringify({ action, idToken: await token(as), ...body });
  const res = await worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: payload }), env, { waitUntil() {} });
  let j = {};
  try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}
const add = (who, cid, date, items, extra = {}) => call(who, 'k_addTraining', { customerId: cid, sessionDate: date, items, clientReqId: crid(), ...extra });

// ---------------- 1. 切り替えの前に書いた文（出してはいけない） ----------------
//   MEMBER_SET_NOTE_SINCE が未設定の間に書いたメモ（＝社内のつもりで書いた文）
const D1 = dayOffset(-6), D2 = dayOffset(-3), D3 = dayOffset(-1);
const r1 = await add('U_T1', 'C1', D1, [{ exercise: 'ベンチプレス', sets: [{ weight: 40, reps: 10, note: '切替前の社内の文' }, { weight: 40, reps: 8 }] }]);
ok('0-1 切り替え前の回を保存', r1.status === 200 && r1.success, JSON.stringify(r1).slice(0, 200));

// ---------------- 2. 切り替えの後（お客様に見えます）に書いた回 ----------------
env.MEMBER_SET_NOTE_SINCE = jstIso(NOW - 3600000);
const r2 = await add('U_T1', 'C1', D2, [
  { exercise: 'スクワット', sets: [{ weight: 22.5, reps: 10 }, { weight: 22.5, reps: 8, note: '膝を外へ' }] },
  { exercise: '懸垂', sets: [{ weight: 0, reps: 6, assist: 3 }, { weight: 0, reps: 5 }] },
  { exercise: 'レッグプレス', sets: [{ weight: 100, reps: 10, drops: [{ weight: 60, reps: 8 }, { weight: 0, reps: 5 }] }] },
  { exercise: 'ダンベルカール', sets: [{ weight: 12.5, reps: 10 }, { weight: 30, reps: 2, forced: true }] },
  { exercise: 'ストレッチ', sets: [], doneOnly: true, note: '股関節を中心に' },
], { noteMember: true });
ok('0-2 切り替え後の回を保存', r2.status === 200 && r2.success, JSON.stringify(r2).slice(0, 200));
//   別のお客様・別のトレーナー
const r3 = await add('U_T2', 'C2', D3, [{ exercise: '他人だけの種目', sets: [{ weight: 99, reps: 9, note: '他人の文' }] }], { noteMember: true });
ok('0-3 別のお客様の回を保存', r3.status === 200 && r3.success, JSON.stringify(r3).slice(0, 200));

// ---------------- 3. 切り替え前の回を、切り替え後に数字だけ直す ----------------
const s1 = (await call('U_T1', 'k_training', { customerId: 'C1' })).sessions.filter((s) => s.session_id === r1.sessionId)[0];
const r4 = await call('U_T1', 'k_editTraining', { sessionId: r1.sessionId, rev: s1.rev, sessionDate: D1,
  items: [{ exercise: 'ベンチプレス', sets: [{ weight: 42.5, reps: 10, note: '切替前の社内の文' }, { weight: 40, reps: 8 }] }], clientReqId: crid(), noteMember: true });
ok('0-4 切り替え前の回を直す', r4.status === 200 && r4.success, JSON.stringify(r4).slice(0, 200));

// ---------------- 4. お客様の応答（Worker） ----------------
const mk = await call('U_C1', 'c_myKarte', {});
const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
const J = JSON.stringify(mk);
ok('1-1 c_myKarte が答える・training がある', mk.status === 200 && mk.training && Array.isArray(mk.training.sessions), J.slice(0, 200));
ok('1-2 ★社内メモ・切り替え前の文・他のお客様の記録と文・他のトレーナーの名前が応答に無い',
   !J.includes('社内秘') && !J.includes('切替前') && !J.includes('他人') && !J.includes('二郎') && !J.includes('C2'), J.slice(0, 400));
ok('1-3 ★無理やりのセット（30kg×2）が日別・自己ベスト・推移のどこにも無い',
   !mk.training.sessions.some((s) => s.items.some((it) => it.sets.some((x) => x.weight === 30))) &&
   !mk.training.best.some((b) => b.weight === 30) && !mk.training.history.series.some((p) => p.w === 30), J.slice(0, 400));
ok('1-4 ★鍵の名前に note・id・trainerId が無い（remark だけ）', !/"(note|notes_?\w*|sessionId|session_id|trainerId|author\w*)":/.test(JSON.stringify(mk.training)), JSON.stringify(mk.training).slice(0, 300));
ok('1-5 直した回は1つだけ（古い版を出さない）・直した値 42.5', mk.training.sessions.filter((s) => s.date === D1).length === 1 &&
   mk.training.sessions.filter((s) => s.date === D1)[0].items[0].sets[0].weight === 42.5);
const strip = (x) => { const y = JSON.parse(JSON.stringify(x)); delete y.status; delete y.success; return y; };
ok('1-6 ★お客様の見え方（k_memberPreview）のトレーニングが本人と同じ', JSON.stringify(strip(pv).training) === JSON.stringify(strip(mk).training),
   JSON.stringify(pv.training).slice(0, 200));

// ---------------- 5. お客様の画面（本番の LIFF＋karte.js） ----------------
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const KSRC = readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');
const STYLE = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>'));
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.indexOf('<script'));
const S0 = HTML.indexOf('<script>\n') + 9;
let SRC = HTML.slice(S0, HTML.indexOf('</script>', S0));
const API_HEAD = '  function api(params){\n', BOOT_HEAD = '  function fetchBoot(){\n';
ok('2-0 本番のスクリプトから api と fetchBoot の入口が1つずつ見つかる', SRC.split(API_HEAD).length === 2 && SRC.split(BOOT_HEAD).length === 2);
SRC = SRC.replace(API_HEAD, '  function api(params){ return window.__api(params); }\n  function __realApi(params){\n')
         .replace(BOOT_HEAD, '  function fetchBoot(){ return window.__boot(); }\n  function __realBoot(){\n');
const HOME = { success: true, verified: true, name: '会員', defaultTrainerId: 'T1', memberKarte: true, home: { type: 'monthly', quota: 8, carryover: 0, thisMonth: 3, monthlyRemaining: 5 }, transferCredits: { available: 1, nextExpireLabel: '11/30' } };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }
async function openTraining(layout, lang) {
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.Element.prototype.getClientRects = function () { for (let n = this; n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return []; } return [{}]; };
  w.confirm = () => true; w.alert = () => {};
  const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
  try { w.localStorage.setItem('tkw_lang', lang || 'ja'); } catch (e) {}
  const H = { line_getMyReservations: { success: true, reservations: [], history: [] }, line_setLang: { success: true }, line_getMemberStatus: HOME };
  w.__api = (p) => Promise.resolve(JSON.parse(JSON.stringify(H[p.action] || { success: true })));
  w.__boot = () => Promise.resolve(JSON.parse(JSON.stringify(HOME)));
  w.fetch = async () => ({ json: async () => JSON.parse(J) });
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'tok', getAppLanguage: () => lang || 'ja', getLanguage: () => lang || 'ja', closeWindow() {}, isInClient: () => true };
  w.eval(SRC);
  if (layout) { w.__KARTE_TR_LAYOUT = layout; w.eval(KSRC); }
  await settle();
  w.document.querySelector('#mkTabs [data-mk="training"]').click(); await settle();
  //   日別の記録は1日ずつ開く（開けるのは1日だけ）。最後の日（いちばん古い＝直した回）を開いておく
  const days = [...w.document.querySelectorAll('#mkBody .mk-day')];
  if (days.length) { days[days.length - 1].click(); await settle(); }
  return w;
}
const wS = await openTraining('single'), wP = await openTraining('pages'), wN = await openTraining(null);
const body = (w) => w.document.getElementById('mkBody');
const T = body(wS).textContent;
const rows = (w) => [...body(w).querySelectorAll('.mk-exrow')].map((r) => r.firstChild.textContent + '｜' + r.lastChild.textContent);
const R = rows(wS);
const has = (s) => R.includes(s);
ok('2-1 ★TR_LAYOUT が single でも pages でも会員の画面は同じ（DOM が一致）', body(wS).innerHTML === body(wP).innerHTML);
ok('2-2 karte.js が無くても日別の記録・前回は同じ（部位の判定だけが karte.js に頼る）', JSON.stringify(rows(wN)) === JSON.stringify(R), JSON.stringify(rows(wN)));
ok('2-3 ★小数の重さ：「22.5kg × 10・8」', has('スクワット｜22.5kg × 10・8'), JSON.stringify(R));
ok('2-4 ★小数：「12.5kg × 10」（無理やりの 30kg×2 は出ない）', has('ダンベルカール｜12.5kg × 10'), JSON.stringify(R));
ok('2-5 ★自重＋補助：「自重×6 +補助3回・自重×5」', has('懸垂｜自重×6 +補助3回・自重×5'), JSON.stringify(R));
ok('2-6 ★ドロップ（0kg は自重）：「100kg×10 → 60kg×8 → 自重×5」とチップ', has('レッグプレスドロップ｜100kg×10 → 60kg×8 → 自重×5'), JSON.stringify(R));
ok('2-7 数字の無い種目は「実施」', has('ストレッチ｜実施'), JSON.stringify(R));
ok('2-8 ★直した回は直した値（42.5kg×10・40kg×8）', has('ベンチプレス｜42.5kg×10・40kg×8'), JSON.stringify(R));
const RM = [...body(wS).querySelectorAll('.mk-remark')].map((e) => e.textContent);
ok('2-9 ★切り替え後に書いた文だけ（2セット目：膝を外へ・股関節を中心に）。切り替え前の文は数字を直しても出ない',
   RM.includes('2セット目：膝を外へ') && RM.includes('股関節を中心に') && !T.includes('切替前'), JSON.stringify(RM));
ok('2-10 ★社内メモ・他のお客様・他のトレーナーの名前が画面に無い・0kg と出ない・NaN／undefined／null と出ない',
   !T.includes('社内秘') && !T.includes('他人') && !T.includes('二郎') && !/(^|[^0-9.])0kg/.test(T) && !/NaN|undefined|null/.test(T), T.slice(0, 300));
ok('2-11 各日に「担当 一郎」', [...body(wS).querySelectorAll('.mk-dayby')].every((e) => e.textContent === '担当 一郎') && body(wS).querySelectorAll('.mk-dayby').length === 2);
ok('2-12 前回の見出しは新しい日の回（' + D2 + '）・5種目・6セット（ドロップ・無理やりは数えない）',
   T.includes('前回（' + (+D2.slice(5, 7)) + '/' + (+D2.slice(8)) + '）') && T.includes('5種目・6セット'), T.slice(0, 120));

// ---------------- 5b. 無理やりのセットを外した後の番号・無理やりだけの回（関門③ Codex 中） ----------------
{
  const D0 = dayOffset(0), DM = dayOffset(-10);
  const ra = await add('U_T1', 'C1', D0, [{ exercise: 'ラットプルダウン', sets: [{ weight: 50, reps: 3, forced: true }, { weight: 40, reps: 10, note: '肘から引く' }, { weight: 40, reps: 9 }] }], { noteMember: true });
  const rb = await add('U_T1', 'C1', DM, [{ exercise: 'デッドリフト', sets: [{ weight: 80, reps: 2, forced: true }] }], { noteMember: true });
  ok('4-0 2回を保存', ra.success && rb.success, JSON.stringify([ra, rb]).slice(0, 200));
  const k = await call('U_C1', 'c_myKarte', {});
  const J2 = JSON.stringify(k);
  const wv = await (async () => {
    const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
    const w = dom.window;
    w.Element.prototype.getClientRects = function () { return [{}]; };
    const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
    try { w.localStorage.setItem('tkw_lang', 'ja'); } catch (e) {}
    const H = { line_getMyReservations: { success: true, reservations: [], history: [] }, line_setLang: { success: true }, line_getMemberStatus: HOME };
    w.__api = (p) => Promise.resolve(JSON.parse(JSON.stringify(H[p.action] || { success: true })));
    w.__boot = () => Promise.resolve(JSON.parse(JSON.stringify(HOME)));
    w.fetch = async () => ({ json: async () => JSON.parse(J2) });
    w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'tok', getAppLanguage: () => 'ja', getLanguage: () => 'ja', closeWindow() {}, isInClient: () => true };
    w.confirm = () => true; w.alert = () => {};
    w.eval(SRC); w.eval(KSRC); await settle();
    w.document.querySelector('#mkTabs [data-mk="training"]').click(); await settle();
    return w;
  })();
  const B = body(wv), TB = B.textContent;
  const rmk = [...B.querySelectorAll('.mk-remark')].map((e) => e.textContent);
  ok('4-1 ★無理やりの1セット目を外した後の文は「1セット目：肘から引く」（記録上の2ではなく見えている順）', rmk.includes('1セット目：肘から引く') && !rmk.some((x) => x.startsWith('2セット目：肘')), JSON.stringify(rmk));
  ok('4-2 前回はラットプルダウン「40kg × 10・9」', TB.includes('前回（' + (+D0.slice(5, 7)) + '/' + (+D0.slice(8)) + '）') && TB.includes('40kg × 10・9'), TB.slice(0, 160));
  const dayLabels = [...B.querySelectorAll('.mk-day')].map((b) => b.textContent);
  ok('4-3 ★無理やりだけの回（' + DM + '）は日別の記録に出ない（0種目の日を出さない）・他の日は出る', !dayLabels.some((x) => x.includes('0種目')) && dayLabels.length === 3, JSON.stringify(dayLabels));
  ok('4-4 Worker はその回を返している（画面で外す＝応答の形は変えない）', k.training.sessions.some((s) => s.date === DM && s.items.length === 0));
}

// ---------------- 5c. 12/12 の後に入った変更の再点検（2026-12-16・設計102〜105） ----------------
//   設計103：未確認の文（noteOk:false＝読み取り・AI で入り ✎ を開いていない）は出さない
//   設計104：数字のある種目にも種目のメモ（会員には set_no 0 の remark）
//   設計105：回数0（karte_tr_fails）は「挙がらず」で出し、自己ベスト・推移に入らない
//   取り込み（k_importDay）の文・体の注意（karte_health_notes）・社内メモ・他のお客様の記録は出さない
async function openKarte(json, dayText) {
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.Element.prototype.getClientRects = function () { return [{}]; };
  const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
  try { w.localStorage.setItem('tkw_lang', 'ja'); } catch (e) {}
  const H = { line_getMyReservations: { success: true, reservations: [], history: [] }, line_setLang: { success: true }, line_getMemberStatus: HOME };
  w.__api = (p) => Promise.resolve(JSON.parse(JSON.stringify(H[p.action] || { success: true })));
  w.__boot = () => Promise.resolve(JSON.parse(JSON.stringify(HOME)));
  w.fetch = async () => ({ json: async () => JSON.parse(json) });
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'tok', getAppLanguage: () => 'ja', getLanguage: () => 'ja', closeWindow() {}, isInClient: () => true };
  w.confirm = () => true; w.alert = () => {};
  w.eval(SRC); w.eval(KSRC); await settle();
  w.document.querySelector('#mkTabs [data-mk="training"]').click(); await settle();
  if (dayText) { const b = [...w.document.querySelectorAll('#mkBody .mk-day')].filter((x) => x.textContent.includes(dayText))[0]; if (b) { b.click(); await settle(); } }
  return w;
}
{
  env.KARTE_ZERO_REP = 'on';
  const D4 = dayOffset(-4), D4L = (+D4.slice(5, 7)) + '/' + (+D4.slice(8));
  const rz = await add('U_T1', 'C1', D4, [
    { exercise: 'ベンチプレス', note: '肩甲骨を寄せる', noteOk: true, sets: [
      { weight: 50, reps: 8, note: '確かめた文', noteOk: true },
      { weight: 52.5, reps: 0, note: '最後は挙がらず', noteOk: true },
      { weight: 50, reps: 6, note: 'AIの未確認のセットの文', noteOk: false }] },
    { exercise: 'ショルダープレス', note: 'AIの未確認の種目の文', noteOk: false, sets: [{ weight: 20, reps: 10 }] },
    { exercise: 'チェストプレス', sets: [{ weight: 200, reps: 0 }] },
    { exercise: 'モビリティ', sets: [], doneOnly: true, note: 'AIの未確認の数字の無い種目の文', noteOk: false },
  ], { noteMember: true, zeroRep: true });
  ok('5-0 回数0・種目のメモ・未確認の文を含む回を保存', rz.status === 200 && rz.success, JSON.stringify(rz).slice(0, 200));
  //   過去分の取り込み（文に時刻を作らない）
  const ri = await call('U_T1', 'k_importDay', { customerId: 'C1', sessionDate: dayOffset(-20), clientReqId: crid(),
    items: [{ exercise: '取り込みの種目', note: '取り込みの種目の文', sets: [{ weight: 30, reps: 10, note: '取り込みのセットの文' }] }], note: { body: '取り込みの社内メモ' } });
  ok('5-0b 過去分の取り込みを保存', ri.status === 200 && ri.success, JSON.stringify(ri).slice(0, 200));
  //   体の注意（取り込みでしか入らない表）・別のお客様の回数0と確かめた文
  d.prepare(`INSERT INTO karte_health_notes (hnote_id, customer_id, note_date, body, origin, created_by, created_at) VALUES ('H1', 'C1', ?, '腰椎ヘルニアの既往', 'import', 'T1', 1)`).run(dayOffset(-2));
  const rc2 = await add('U_T2', 'C2', dayOffset(-4), [{ exercise: '他人の種目B', note: '他人の確かめた文', noteOk: true, sets: [{ weight: 77, reps: 0, note: '他人の挙がらず', noteOk: true }] }], { noteMember: true, zeroRep: true });
  ok('5-0c 別のお客様の回を保存', rc2.status === 200 && rc2.success, JSON.stringify(rc2).slice(0, 200));

  const k = await call('U_C1', 'c_myKarte', {});
  const JK = JSON.stringify(k);
  const s4 = k.training.sessions.filter((s) => s.date === D4)[0] || { items: [] };
  const bp = s4.items.filter((it) => it.exercise === 'ベンチプレス')[0] || { sets: [] };
  ok('5-1 ★数字のある種目の種目のメモ（確かめた文）が種目の remark に載る', bp.remark === '肩甲骨を寄せる', JSON.stringify(bp).slice(0, 300));
  ok('5-2 ★回数0のセットは日別に reps 0 で入り、確かめた文が付く', bp.sets.length === 3 && bp.sets[1].reps === 0 && bp.sets[1].weight === 52.5 && bp.sets[1].remark === '最後は挙がらず', JSON.stringify(bp.sets));
  ok('5-3 ★未確認の文（noteOk:false・セット／数字のある種目／数字の無い種目）は応答に無い', !JK.includes('AIの未確認'), JK.slice(0, 200));
  ok('5-4 ★取り込みの文・取り込みの社内メモは応答に無い（取り込んだ数字は出てよい）', !JK.includes('取り込みの種目の文') && !JK.includes('取り込みのセットの文') && !JK.includes('取り込みの社内メモ'), '');
  ok('5-5 ★体の注意・他のお客様の回数0と文は応答に無い', !JK.includes('ヘルニア') && !JK.includes('他人') && !JK.includes('77'), '');
  ok('5-6 ★回数0は自己ベストに入らない（ベンチは 50・チェストプレスの 200 は無い）',
     !k.training.best.some((b) => b.weight === 200 || b.weight === 52.5) && (k.training.best.filter((b) => b.exercise === 'ベンチプレス')[0] || {}).weight === 50,
     JSON.stringify(k.training.best));
  const ser = JSON.stringify(k.training.history);
  ok('5-7 ★回数0は種目ごとの推移に入らない（200・52.5 が無い）', !/"w":(200|52\.5)\b/.test(ser) && !ser.includes('チェストプレス'), ser.slice(0, 300));
  ok('5-8 鍵の名前に noteOk・nq・note が無い', !/"(noteOk|nq|note)":/.test(JSON.stringify(k.training)), '');

  //   画面：その日を閉じている間（前回・推移・自己ベスト）に 200kg も「挙がらず」も無い／開くと日別に出る
  const wc = await openKarte(JK, null);
  const TC = body(wc).textContent;
  ok('5-9 ★日を閉じた画面（前回・推移・自己ベスト）に 200 と「挙がらず」が無い', !/200/.test(TC) && !TC.includes('挙がらず'), TC.slice(0, 300));
  const wo = await openKarte(JK, D4L);
  const BO = body(wo), TO = BO.textContent;
  const RO = [...BO.querySelectorAll('.mk-exrow')].map((r) => r.firstChild.textContent + '｜' + r.lastChild.textContent);
  ok('5-10 ★日別：「ベンチプレス｜50kg×8・52.5kg×0（挙がらず）・50kg×6」', RO.includes('ベンチプレス｜50kg×8・52.5kg×0（挙がらず）・50kg×6'), JSON.stringify(RO));
  ok('5-11 ★回数0だけの種目：「チェストプレス｜200kg×0（挙がらず）」', RO.includes('チェストプレス｜200kg×0（挙がらず）'), JSON.stringify(RO));
  const RMO = [...BO.querySelectorAll('.mk-remark')].map((e) => e.textContent);
  ok('5-12 ★文は確かめたものだけ：種目のメモ・1セット目・2セット目（挙がらず）', RMO.includes('肩甲骨を寄せる') && RMO.includes('1セット目：確かめた文') && RMO.includes('2セット目：最後は挙がらず'), JSON.stringify(RMO));
  ok('5-13 ★画面に未確認の文・取り込みの文・体の注意・他人が無い・NaN／undefined／null と出ない',
     !TO.includes('AIの未確認') && !TO.includes('取り込みの種目の文') && !TO.includes('取り込みのセットの文') && !TO.includes('ヘルニア') && !TO.includes('他人') && !/NaN|undefined|null/.test(TO), TO.slice(0, 300));
  ok('5-14 数字の無い未確認の種目は「実施」だけ', RO.includes('モビリティ｜実施'), JSON.stringify(RO));

  //   直す：未確認のまま（noteOk:false）直しても出ない／✎ を開いて確かめた（noteOk:true）ら出る（設計103 の決まり）
  const cur = (await call('U_T1', 'k_training', { customerId: 'C1', zeroRep: true })).sessions.filter((s) => s.session_id === rz.sessionId)[0];
  const editItems = (ok3) => [
    { exercise: 'ベンチプレス', note: '肩甲骨を寄せる', noteOk: true, sets: [
      { weight: 50, reps: 8, note: '確かめた文', noteOk: true },
      { weight: 52.5, reps: 0, note: '最後は挙がらず', noteOk: true },
      { weight: 50, reps: 7, note: 'AIの未確認のセットの文', noteOk: ok3 }] },
    { exercise: 'ショルダープレス', note: 'AIの未確認の種目の文', noteOk: false, sets: [{ weight: 20, reps: 10 }] },
    { exercise: 'チェストプレス', sets: [{ weight: 200, reps: 0 }] },
    { exercise: 'モビリティ', sets: [], doneOnly: true, note: 'AIの未確認の数字の無い種目の文', noteOk: false }];
  const re1 = await call('U_T1', 'k_editTraining', { sessionId: rz.sessionId, rev: cur && cur.rev, sessionDate: D4, items: editItems(false), clientReqId: crid(), noteMember: true, zeroRep: true, exNoteAll: true });
  ok('5-15 直す（未確認のまま）', re1.status === 200 && re1.success, JSON.stringify(re1).slice(0, 200));
  const k2 = JSON.stringify(await call('U_C1', 'c_myKarte', {}));
  ok('5-16 ★未確認のまま数字だけ直しても文は出ない・確かめた文は残る', !k2.includes('AIの未確認') && k2.includes('肩甲骨を寄せる') && k2.includes('最後は挙がらず'), '');
  const cur2 = (await call('U_T1', 'k_training', { customerId: 'C1', zeroRep: true })).sessions.filter((s) => s.session_id === re1.sessionId)[0];
  const re2 = await call('U_T1', 'k_editTraining', { sessionId: re1.sessionId, rev: cur2 && cur2.rev, sessionDate: D4, items: editItems(true), clientReqId: crid(), noteMember: true, zeroRep: true, exNoteAll: true });
  const k3 = JSON.stringify(await call('U_C1', 'c_myKarte', {}));
  ok('5-17 （決まりの確認）✎ を開いて確かめた文は出る・ほかの未確認は出ない', re2.success && k3.includes('AIの未確認のセットの文') && !k3.includes('AIの未確認の種目の文'), '');
}

// ---------------- 6. 切り替えの日時が未設定に戻ったら文は1つも出ない ----------------
delete env.MEMBER_SET_NOTE_SINCE;
const mk2 = await call('U_C1', 'c_myKarte', {});
ok('3-1 ★MEMBER_SET_NOTE_SINCE 未設定：remark が1つも無い', !JSON.stringify(mk2).includes('"remark"'));
env.MEMBER_KARTE_TRAINING = 'off';
const mk3 = await call('U_C1', 'c_myKarte', {});
ok('3-2 ★MEMBER_KARTE_TRAINING が on でなければ training は null（戻し方）', mk3.status === 200 && mk3.training === null);

console.log(`\n${fail ? '❌' : '✅'} 会員カルテのトレーニング公開前の点検（入口から画面まで） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
