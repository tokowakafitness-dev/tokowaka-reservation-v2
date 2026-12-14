// 設計38 メモから取り込む・補助/無理やり/ドロップ/実施：本番の liff/karte.js を jsdom で動かして入口から通す（§12-3 M1〜M23）
// 設計104：この検査は札を使わない今の形（MEMO_FUDA='off'）を守る（札の形は liff-karte-memo-fuda.test.js）
//   実行: node worker/test/liff-karte-import.test.js
//
//   ★部品ではなく入口から：カルテを開く → 今日の記録 → メモから取り込む → 貼る → 読み取る → ✓ → 保存、をボタンの click で通す。
//     身代わりは fetch（Worker）・LINE の SDK・読み直しだけ。Worker の応答は worker/src の本物の形（sessions[].exercises・sets[].ord/assist_reps/forced/drops）
//   ★名前・メモは架空の値だけ（実在の会員の名前・会話を書かない）

// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
import { openEx, inputOf } from './_expage.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { addByName } from './_addex.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
//   設計62：トレーニングのタブを開くと全期間の集計 k_trainingAll を読む。鍵は customerId だけ（メモの文は乗らない）＝読みとして許す
const allOnly = (x) => x.action === 'k_trainingAll' && Object.keys(x).every((k) => ['action', 'idToken', 'customerId'].includes(k));
function eq(name, got, want) { ok(name, JSON.stringify(got) === JSON.stringify(want), 'got : ' + JSON.stringify(got) + '\n   want: ' + JSON.stringify(want)); }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 12; i++) await tick(); }
async function nav() { await new Promise((r) => setTimeout(r, 40)); await settle(); }   // history.back → popstate → 読み直し

const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';

//   設計38 §1 の例のメモ（架空の記録）
const P1 = '9/18\n\n腸腰筋ストレッチ\nアーチスクワット\nフロアアブ\n0×10 10×10+0×10 10×10+0×10\nヒップリフト\n30×10 50×10+5  80×5(できない)60×10+5 60×10+5\nラットプルダウン\n10×10 15×10 20×10\nドンキーキック\n60×10 80×10\nルーマニアン片足\n9×10 14×10';
const SHARED = ['腸腰筋ストレッチ', 'アーチスクワット', 'フロアアブ', 'ヒップリフト', 'ドンキーキック', 'ルーマニアン片足'].map((n) => ({ name: n, part: 'legs' }));
const S_OLD = { session_id: 'SO', session_date: '2026-10-20', created_at: 100, author_trainer_id: 'T1', rev: 1, sets: [
  { exercise: 'スクワット', set_no: 1, weight_kg: 80, reps: 5, e1rm: 93.3, note: null }] };
//   新しい回（Worker の k_training の形）：同じ名前の2つの種目・無理やり・補助・ドロップ
const S_NEW = { session_id: 'SN', session_date: '2026-11-03', created_at: 300, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'スクワット', doneOnly: false }, { ord: 2, exercise: 'ベンチプレス', doneOnly: false }, { ord: 3, exercise: 'スクワット', doneOnly: false }, { ord: 4, exercise: 'プランク', doneOnly: true }],
  sets: [
    { exercise: 'スクワット', set_no: 1, weight_kg: 60, reps: 10, e1rm: 80, note: null, ord: 1, assist_reps: null, forced: false, drops: [] },
    { exercise: 'スクワット', set_no: 2, weight_kg: 100, reps: 3, e1rm: 110, note: null, ord: 1, assist_reps: null, forced: true, drops: [] },
    { exercise: 'ベンチプレス', set_no: 1, weight_kg: 40, reps: 10, e1rm: 53.3, note: null, ord: 2, assist_reps: 2, forced: false, drops: [] },
    { exercise: 'スクワット', set_no: 1, weight_kg: 50, reps: 8, e1rm: 63.3, note: null, ord: 3, assist_reps: null, forced: false, drops: [{ weight_kg: 30, reps: 10, assist_reps: null, forced: false }] }] };

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true }); dom.window.__KARTE_REST_UI = true;   // 休憩タイマーは画面では一旦出さない（2026-11-25）。検査では動きを守り続ける
  const w = dom.window;
  const sent = [];
  for (const [k, v] of Object.entries(o.ls || {})) w.localStorage.setItem(k, v);
  for (const [k, v] of Object.entries(o.ss || {})) w.sessionStorage.setItem(k, v);
  w.idToken = o.token || jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirms = 0; w.confirm = () => { w.confirms++; return true; };
  w.reloaded = 0; w.__karteReload = () => { w.reloaded++; };
  w.logs = [];
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = (...a) => w.logs.push(a.map(String).join(' ')); });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.cfg = Object.assign({ schema: 33, sessions: [S_OLD], shared: SHARED, add: null }, o.cfg || {});
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body);
    const c = w.cfg;
    let r;
    if (body.action === 'k_training') r = { success: true, karteSchema: c.schema, sessions: c.sessions, best: [] };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: c.schema, exercises: c.shared, truncated: false };
    else if (body.action === 'k_saveExercise') r = { success: true, name: body.name, part: body.part };
    else if (body.action === 'k_addTraining') r = c.add ? c.add(body) : { success: true, sessionId: 'N1', rev: 1 };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_MEMO_FUDA = w.__KARTE_MEMO_FUDA || 'off'; w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
const btns = (root, t) => [...root.querySelectorAll('button')].filter((x) => x.textContent.indexOf(t) === 0);
const pill = (root, t) => [...root.querySelectorAll('button.k-pill')].find((x) => x.textContent === t);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const draftOf = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
const storeText = (s) => { let o = ''; for (let i = 0; i < s.length; i++) o += s.key(i) + '=' + s.getItem(s.key(i)) + '\n'; return o; };
const adds = (sent) => sent.filter((x) => x.action === 'k_addTraining');
const draftLS = (items, extra) => ({ [DKEY]: JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: '2026-11-05', items, reqId: 'kfixedreq0001', pending: null, at: Date.now() }, extra || {})) });

async function openForm(w) {
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const b = btn(R(w), '＋ 今日の記録') || btn(R(w), '記録の入力（途中）を開く');
  if (b && !R(w).classList.contains('k-entry')) { b.click(); await settle(); }
  const c0 = R(w).querySelector('button.k-excard'); if (c0) { c0.click(); await settle(); }   // 設計81：下書きに種目があれば1つ目の種目のページを開いて確かめる（開き直すと一覧から）
}
async function openImport(w) {
  await openForm(w);
  R(w).querySelector('button.k-impgo').click(); await settle();
}
function paste(w, text) { const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]'); ta.value = text; ta.dispatchEvent(new w.Event('input', { bubbles: true })); return ta; }
const card = (w, kind, i = 0) => [...R(w).querySelectorAll('.k-impcard')].filter((c) => c.dataset.kind === kind)[i];

// ================= M1（I63）例のメモを入口から通す・原文がどこにも残らない・操作数 =================
{
  const { w, sent } = boot();
  let ops = 0;
  await openForm(w);
  R(w).querySelector('button.k-impgo').click(); ops++; await settle();
  ok('M1-0 取り込みの画面（専用の画面・履歴は trimport）', R(w).querySelector('.k-entrytitle').textContent === '音声・メモから取り込む' && w.history.state.sub === 'trimport');
  paste(w, P1); ops++;
  btn(R(w), 'ルールで振り分ける').click(); ops++; await nav();
  //   設計56（CEO 判断）：日付の文だけでは確認画面で止めない＝記録の画面に戻った直後の上の1行で知らせる
  //   設計65：空の下書きの日付をメモの日付にしたときは、短い通知に日付を添えるだけ（食い違いの1行 k-impdate は出さない）
  ok('M1-0b ★空の下書き×日付のあるメモ：記録の画面の上の短い通知「9/18 に 7種目を入れました」・k-impdate なし', (R(w).querySelector('.k-trform .k-toast') || {}).textContent === '9/18 に 7種目を入れました' && !R(w).querySelector('.k-trform .k-impdate'), (R(w).querySelector('.k-toast') || {}).textContent);
  ok('M1-1 決定待ちが無ければそのまま記録の画面へ戻る・7種目・題名はメモの日付（D10）', R(w).querySelector('.k-entrytitle').textContent === '9/18 の記録' && draftOf(w).items.length === 7, R(w).textContent.slice(0, 200));
  {
    //   取り込んだ直後（保存して下書きが消える前）の保存領域にも原文が無い
    const st0 = storeText(w.localStorage) + storeText(w.sessionStorage);
    ok('M1-1b ★取り込んだ直後の下書き・退避に原文（行・全体）が無い（I63）', ['30×10 50×10+5', '0×10 10×10+0×10', '80×5(できない)', 'ルーマニアン片足\n9×10'].every((x) => !st0.includes(x)) && /karte_tr_draft_v1/.test(st0));
  }
  ok('M1-2 ★設計65：上は短い通知だけ（✓・保存の説明は出さない）・日付はメモの日付', !R(w).textContent.includes('保存されません') && !R(w).textContent.includes('✓を付けて保存') && R(w).querySelectorAll('.k-toast').length === 1 && draftOf(w).sessionDate === '2026-09-18');
  //   設計78：✓ はやめた（全部✓・実施した のボタンは無い）＝取り込んだものはそのまま保存の対象
  ok('M1-3 ★全部✓・実施した のボタンが無い（設計78）', !R(w).querySelector('button.k-allchk') && !R(w).querySelector('button.k-donechk'));
  btn(R(w), '保存する').click(); ops++; await settle();
  const tr = adds(sent);
  ok('M1-4 ★§5-5 の例：4操作（設計78 で ✓ の7操作が無くなった）・確かめのダイアログなし', ops === 4 && w.confirms === 0, `ops=${ops} confirms=${w.confirms}`);
  eq('M1-5 ★送られた本文が §3-3 の形で P1 の構造（印の無い鍵は送らない）', tr.length === 1 ? { d: tr[0].sessionDate, items: tr[0].items } : null, { d: '2026-09-18', items: [
    { exercise: '腸腰筋ストレッチ', sets: [], doneOnly: true }, { exercise: 'アーチスクワット', sets: [], doneOnly: true },
    { exercise: 'フロアアブ', sets: [{ weight: 0, reps: 10 }, { weight: 10, reps: 10, drops: [{ weight: 0, reps: 10 }] }, { weight: 10, reps: 10, drops: [{ weight: 0, reps: 10 }] }] },
    { exercise: 'ヒップリフト', sets: [{ weight: 30, reps: 10 }, { weight: 50, reps: 10, assist: 5 }, { weight: 80, reps: 5, forced: true }, { weight: 60, reps: 10, assist: 5 }, { weight: 60, reps: 10, assist: 5 }] },
    { exercise: 'ラットプルダウン', sets: [{ weight: 10, reps: 10 }, { weight: 15, reps: 10 }, { weight: 20, reps: 10 }] },
    { exercise: 'ドンキーキック', sets: [{ weight: 60, reps: 10 }, { weight: 80, reps: 10 }] },
    { exercise: 'ルーマニアン片足', sets: [{ weight: 9, reps: 10 }, { weight: 14, reps: 10 }] }] });
  const raw = ['30×10 50×10+5', '0×10 10×10+0×10', '80×5(できない)', P1];
  const sentText = JSON.stringify(sent), lsT = storeText(w.localStorage), ssT = storeText(w.sessionStorage), logT = w.logs.join('\n');
  ok('M1-6 ★原文（行・全体）が送信・localStorage・sessionStorage・console のどこにも無い（I63）', raw.every((x) => !sentText.includes(x) && !lsT.includes(x) && !ssT.includes(x) && !logT.includes(x)));
  ok('M1-7 取り込みの画面からは何も送っていない（読む k_training・k_exercises と保存の1回だけ）', sent.every((x) => ['k_training', 'k_exercises', 'k_addTraining'].includes(x.action) || allOnly(x)));
}
{
  //   M1b 読み取った直後（記録の画面へ戻る前）も、下書きに原文が無い
  const { w } = boot();
  await openImport(w);
  paste(w, 'ヒップリフト\n30×10 50×10+5\n架空の謎の行だけ');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const lsT = storeText(w.localStorage) + storeText(w.sessionStorage);
  ok('M1b ★決定待ちを出している間も、原文・決定待ちの文字は保存領域に無い', !lsT.includes('架空の謎の行だけ') && !lsT.includes('30×10 50×10+5') && w.logs.length === 0);
}

// ================= M2（I64）決定待ち：カード・押せない・1つずつ選ぶ・選んだ先にだけ入る =================
{
  const { w, sent } = boot();
  await openImport(w);
  paste(w, '50×10\nヒップリフト\n30×10 80×5(片足)\n45度レッグプレス\n50×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const go = () => btn(R(w), '記録の画面に入れる');
  ok('M2-1 カードが3枚（種目の無い数値・括弧書き・名前）・「記録の画面に入れる」は押せない・ダイアログなし', R(w).querySelectorAll('.k-impcard').length === 3 && go() && go().disabled === true && w.confirms === 0 && w.alerts.length === 0);
  ok('M2-2 読めた分の要約（日付の行なし・1種目）', R(w).querySelector('.k-impsum').textContent.includes('1種目') && R(w).querySelector('.k-impsum').textContent.includes('確かめが必要 3件'));
  btn(card(w, 'no_exercise'), '社内メモに足す').click(); await settle();
  ok('M2-3 1つ選んでもまだ押せない', go().disabled === true);
  btn(card(w, 'paren'), '括弧を除いてセットにする').click(); await settle();
  btn(card(w, 'name'), '種目にする').click(); await settle();
  ok('M2-4 「種目にする」で部位の欄が開く（まだ決まっていない）', card(w, 'name').querySelectorAll('button[data-part]').length === 7 && go().disabled === true);
  card(w, 'name').querySelector('button[data-part="legs"]').click(); await settle();
  ok('M2-5 全部選ぶと押せる', go().disabled === false);
  go().click(); await nav();
  const d = draftOf(w);
  eq('M2-6 ★選んだ先にだけ入る：種目の並びはメモの行の順・括弧を除いたセット・名前の下の数値・社内メモ', d && { items: d.items.map((x) => [x.exercise, x.sets.map((s) => [s.w, s.r, s.note || '']), x.regPart || '']), memo: d.memo },
    { items: [['ヒップリフト', [['30', '10', ''], ['80', '5', '']], ''], ['45度レッグプレス', [['50', '10', '']], 'legs']], memo: '50×10' });
  ok('M2-7 取り込みの画面からは何も送らない', !sent.some((x) => !['k_training', 'k_exercises'].includes(x.action) && !allOnly(x)));
}

// ================= M3 2つ目の日付：1日分だけ・案内・貼った欄は残る =================
{
  const { w } = boot();
  await openImport(w);
  const ta = paste(w, '9/18\nスクワット\n50×10\n9/20\nベンチプレス\n40×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const c = card(w, 'second_date');
  ok('M3-1 2つ目の日付から後ろは1枚のカード・「1日分だけ」「保存した後にもう一度」・選べるのは捨てるだけ', !!c && c.textContent.includes('1回に1日分') && c.textContent.includes('保存した後にもう一度') && !btn(c, '社内メモに足す') && !!btn(c, '捨てる'));
  ok('M3-2 貼った欄の文字は消さない', ta.value.includes('9/20'));
  btn(c, '捨てる').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d = draftOf(w);
  ok('M3-3 9/18 の1種目だけ入る', d.sessionDate === '2026-09-18' && d.items.length === 1 && d.items[0].exercise === 'スクワット', JSON.stringify(d.items));
}

// ================= M4 下書きと日付が違う（設計56：中身があれば日付は変えず、違うことだけ出す）／日付の行が無い→2択→後ろに足す =================
{
  const { w } = boot({ ls: draftLS([{ exercise: 'ベンチプレス', sets: [{ w: '40', r: '10', done: false }] }], { sessionDate: '2026-11-01' }) });
  await openImport(w);
  paste(w, '9/18\nスクワット\n50×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const dn = R(w).querySelector('.k-impdate');
  ok('M4-1 ★中身のある下書き：確認画面に「メモの日付（9/18）と記録の日付（11/1）が違います」だけ（止めない・日付は変えない）', !!dn && dn.textContent === 'メモの日付（9/18）と記録の日付（11/1）が違います' && !R(w).textContent.includes('いまの記録を保存してから') && draftOf(w).sessionDate === '2026-11-01', dn && dn.textContent);
  const go1 = btn(R(w), '記録の画面に入れる'); if (go1 && !go1.disabled) { go1.click(); await settle(); }
  const add1 = btn(R(w), 'いまの入力の後ろに足す'); if (add1) { add1.click(); await nav(); }
  const d1 = draftOf(w);
  ok('M4-1b ★後ろに足しても記録の日付は 11/1 のまま', d1.items.length === 2 && d1.items[1].exercise === 'スクワット' && d1.sessionDate === '2026-11-01', JSON.stringify(d1));
}
{
  const { w } = boot({ ls: draftLS([{ exercise: 'ベンチプレス', sets: [{ w: '40', r: '10', done: false }] }], { sessionDate: '2026-11-01' }) });
  await openImport(w);
  paste(w, 'スクワット\n60×8');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  ok('M4-2 日付の行が無い→画面の中で2択（後ろに足す／やめる）・ダイアログなし', !!btn(R(w), 'いまの入力の後ろに足す') && !!btn(R(w), 'やめる') && w.confirms === 0 && draftOf(w).items.length === 1);
  btn(R(w), 'いまの入力の後ろに足す').click(); await nav();
  const d = draftOf(w);
  ok('M4-3 後ろに足す（置き換えない・日付はそのまま）', d.items.length === 2 && d.items[0].exercise === 'ベンチプレス' && d.items[1].exercise === 'スクワット' && d.sessionDate === '2026-11-01', JSON.stringify(d));
}
// ---- M4-4 種目は無いが社内メモがある下書き：日付は変えない（設計56 CEO 判断） ----
{
  const { w } = boot({ ls: draftLS([], { sessionDate: '2026-11-01', memo: '既存のメモ' }) });
  await openImport(w);
  paste(w, '9/18\nスクワット\n50×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const dn = R(w).querySelector('.k-impdate');
  ok('M4-4 ★社内メモだけある下書き：記録の画面の上に「違います」の1行（日付を変えたとは言わない）', !!dn && !!dn.closest('.k-trform') && dn.textContent === 'メモの日付（9/18）と記録の日付（11/1）が違います', dn && dn.textContent);
  const go = btn(R(w), '記録の画面に入れる'); if (go && !go.disabled) { go.click(); await nav(); }
  const d = draftOf(w);
  ok('M4-4 ★入れても記録の日付は 11/1 のまま・社内メモも残る', d.sessionDate === '2026-11-01' && d.memo.indexOf('既存のメモ') === 0 && d.items.some((x) => x.exercise === 'スクワット'), JSON.stringify(d));
}
// ---- M4-5 お客様へだけある下書きも同じ ----
{
  const { w } = boot({ ls: draftLS([], { sessionDate: '2026-11-01', member: { message: '既存のお客様へ', todo: ['', '', ''], tags: [] } }) });
  await openImport(w);
  paste(w, '9/18\nスクワット\n50×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const go = btn(R(w), '記録の画面に入れる'); if (go && !go.disabled) { go.click(); await nav(); }
  ok('M4-5 ★お客様へだけある下書き：記録の日付は 11/1 のまま', draftOf(w).sessionDate === '2026-11-01');
}
// ---- M4-6 完全に空の下書き：記録の日付をメモの日付にする（確認画面で明示） ----
{
  const { w } = boot({ ls: draftLS([], { sessionDate: '2026-11-01' }) });
  await openImport(w);
  paste(w, '9/18\nスクワット\n50×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const dn = R(w).querySelector('.k-toast');
  ok('M4-6 ★完全に空の下書き：確認画面で止めず、記録の画面の上の短い通知「9/18 に 1種目を入れました」', !!dn && !!dn.closest('.k-trform') && dn.textContent === '9/18 に 1種目を入れました' && !R(w).querySelector('.k-impdate'), dn && dn.textContent);
  const go = btn(R(w), '記録の画面に入れる'); if (go && !go.disabled) { go.click(); await nav(); }
  ok('M4-6 ★入れると記録の日付が 9/18 になる', draftOf(w).sessionDate === '2026-09-18', draftOf(w).sessionDate);
  btn(R(w), '休憩タイマー').click(); await settle();
  R(w).querySelector('.k-entryhead .k-back').click(); await nav();
  const b2 = btn(R(w), '記録の入力（途中）を開く'); if (b2) { b2.click(); await settle(); }
  ok('M4-6 通知は取り込みの直後だけ（開き直したら出さない）', !R(w).querySelector('.k-trform .k-toast') && !R(w).querySelector('.k-trform .k-impdate'));
}

// ================= M5（設計78）取り込んだセットに done の鍵は無い・そのまま保存→送られる =================
{
  const { w, sent } = boot();
  await openImport(w);
  paste(w, P1);
  btn(R(w), 'ルールで振り分ける').click(); await nav();
  const d = draftOf(w);
  ok('M5-1 ★取り込んだセットに done の鍵は無い・数字の無い種目の印も立てない・「メモから」の印', d.items.every((it) => it.sets.every((s) => !('done' in s)) && it.doneOnly !== true && it.fromMemo === true) && R(w).querySelectorAll('.k-frommemo').length === 7);
  btn(R(w), '保存する').click(); await settle();
  const tr5 = adds(sent);
  ok('M5-2 ★設計78：そのまま保存すると送る（7種目・回数の無い種目は数字の無い種目）・確かめのダイアログなし', tr5.length === 1 && tr5[0].items.length === 7 && tr5[0].items.filter((x) => x.doneOnly === true).length === 2 && w.confirms === 0, JSON.stringify([tr5[0] && tr5[0].items, w.alerts]));
}

// ================= M6（設計78）ドロップは本セットと一緒に送る・回数の無い種目は数字の無い種目として送る =================
{
  const { w, sent } = boot();
  await openImport(w);
  paste(w, 'フロアアブ\n10×10+0×10 20×10+5×10\n腸腰筋ストレッチ');
  btn(R(w), 'ルールで振り分ける').click(); await nav();
  ok('M6-a 取り込んだら一覧（設計81）・種目のカードが2つ（フロアアブ・腸腰筋ストレッチ）', !R(w).querySelector('.k-trform.k-pgmode') && [...R(w).querySelectorAll('button.k-excard .k-exname')].map((x) => x.textContent).join(',') === 'フロアアブ,腸腰筋ストレッチ');
  openEx(w, 'フロアアブ');
  ok('M6-0 印はセットの行の真下（✎ を閉じていても見える）', [...R(w).querySelectorAll('.k-marks')].map((x) => x.textContent).join('|') === 'ドロップ 自重 × 10|ドロップ 5kg × 10');
  btn(R(w), '保存する').click(); await settle();
  const tr = adds(sent);
  eq('M6-1 ★設計78：本セットは全部（ドロップも）送る・回数の無い種目は数字の無い種目として送る', tr.length === 1 && tr[0].items, [{ exercise: 'フロアアブ', sets: [{ weight: 10, reps: 10, drops: [{ weight: 0, reps: 10 }] }, { weight: 20, reps: 10, drops: [{ weight: 5, reps: 10 }] }] }, { exercise: '腸腰筋ストレッチ', sets: [], doneOnly: true }]);
}

// ================= M7 pending の間は取り込めない =================
{
  const pend = { payload: { customerId: 'C1', sessionDate: '2026-11-05', items: [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10 }] }] }, reqId: 'kpend0001' };
  const { w } = boot({ ls: draftLS([], { pending: pend }) });
  await openForm(w);
  ok('M7-1 ★送った結果待ち（pending）の画面に「メモから取り込む」は出ない', R(w).textContent.includes('前回の保存の結果を確かめられませんでした') && !R(w).querySelector('button.k-impgo'));
  w.KarteUI.open('C1', '会員', 'training', { kind: 'sub', sub: 'trimport' }); await settle();
  ok('M7-2 取り込みの画面を直接開いても取り込めない（案内だけ）', R(w).textContent.includes('前回の保存の結果を確かめるまで取り込めません') && !R(w).querySelector('textarea[aria-label="メモを貼る"]'));
}

// ================= M8 「種目にする」で部位→記録の画面の登録の欄に初期値・取り込みの画面からは送らない =================
{
  const { w, sent } = boot();
  await openImport(w);
  paste(w, 'ピストルスクワット\n20×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  btn(card(w, 'name'), '種目にする').click(); await settle();
  card(w, 'name').querySelector('button[data-part="legs"]').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  openEx(w, 'ピストルスクワット');   // 設計81：登録の欄は種目のページ
  const reg = R(w).querySelector('.k-exunreg[data-name="ピストルスクワット"]');
  ok('M8-1 ★記録の画面の種目カードに「共有の一覧にありません」・選んだ部位（脚・尻）が初期値', !!reg && reg.querySelector('button[data-part="legs"]').getAttribute('aria-checked') === 'true' && reg.textContent.includes('痛み・診断・服薬'));
  ok('M8-2 ★取り込みの画面からは k_saveExercise を送っていない', !sent.some((x) => x.action === 'k_saveExercise'));
  btn(reg, '脚・尻で登録する').click(); await settle();
  const sv = sent.filter((x) => x.action === 'k_saveExercise');
  ok('M8-3 登録するかは記録の画面でトレーナーが選ぶ（押せば名前と部位を送る・欄が消える）', sv.length === 1 && sv[0].name === 'ピストルスクワット' && sv[0].part === 'legs' && !R(w).querySelector('.k-exunreg'));
}

// ================= M9 手入力：✎ → 補助・無理やり・ドロップ → 印 → 送られる鍵 =================
{
  const { w, sent } = boot();
  await openForm(w);
  await addByName(w, R(w), 'スクワット', settle);   // 設計80：押したら足す
  R(w).querySelector('button[aria-label^="1セット目のメモ"]').click(); await settle();
  const chips = [...R(w).querySelectorAll('.k-memochips button')].map((x) => x.textContent);
  ok('M9-0 定型のメモのボタンは出さない（2026-12-04d 案A）', chips.length === 0, chips.join(','));
  const ai = R(w).querySelector('input[aria-label="1セット目の補助の回数"]'); ai.value = '3'; ai.oninput(); ai.onchange(); await settle();
  R(w).querySelector('button[aria-label="1セット目を無理やりにする"]').click(); await settle();
  btn(R(w), 'ドロップ＋').click(); await settle();
  const dw = R(w).querySelector('input[aria-label="1セット目のドロップ1段目の重量"]'); dw.value = '20'; dw.oninput(); dw.onchange(); await settle();
  const dr = R(w).querySelector('input[aria-label="1セット目のドロップ1段目の回数"]'); dr.value = '8'; dr.oninput(); dr.onchange(); await settle();
  ok('M9-1 印：＋補助3　ドロップ 20kg × 8　無理（ダイアログなし）', R(w).querySelector('.k-marks').textContent === '＋補助3　ドロップ 20kg × 8　無理' && w.confirms === 0, R(w).querySelector('.k-marks') && R(w).querySelector('.k-marks').textContent);
  ok('M9-2 無理やりは切り替え（aria-pressed）', R(w).querySelector('button[aria-label="1セット目を無理やりにする"]').getAttribute('aria-pressed') === 'true');
  btn(R(w), '保存する').click(); await settle();
  const tr = adds(sent);
  eq('M9-3 ★送られる鍵：assist・forced・drops（印の無い鍵は送らない）', tr.length === 1 && tr[0].items, [{ exercise: 'スクワット', sets: [{ weight: 80, reps: 5, assist: 3, forced: true, drops: [{ weight: 20, reps: 8 }] }] }]);
}

// ================= M10〜M12（I66）自己ベスト・前回の印と ord ごと・1セット目 =================
{
  const { w } = boot({ cfg: { sessions: [S_OLD, S_NEW] } });
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const t0 = R(w).textContent;
  ok('M10-1 ★自己ベストに無理やり（100kg×3）を入れない（種目名ごと・全 ord）', t0.includes('自己ベスト 80×5（10/20・直近2回の中）') && !t0.includes('自己ベスト 100') && !t0.includes('100×3'), t0.slice(0, 500));
  ok('M10-2 ★前回のカード：新しい回は ord ごと（スクワットが2行）・数字の無い種目は「実施のみ」・印は1セットずつ', t0.includes('前回（11/3）') && t0.includes('4種目・4セット') && t0.includes('60kg × 10・100kg × 3（無理）') && t0.includes('40kg × 10+補助2') && t0.includes('50kg × 8（ドロップ 30kg × 10）') && t0.includes('実施のみ'));
  const T = w.KarteUI._t;
  const st = T.exerciseStats([S_OLD, S_NEW], 'スクワット');
  ok('M10-3 exerciseStats：無理やりを除く（セット数・推定の最大）', st.sets === 3 && st.maxE === 93.3 && st.best.w === 80, JSON.stringify(st));
  ok('M10-4 古い回は今までどおり（名前でまとめる・まとめ書き）', T.setLineOf(S_OLD.sets) === '80kg × 5' && T.exOrder(S_OLD).groups.length === 1);
  btn(R(w), '＋ 今日の記録').click(); await settle();
  await addByName(w, R(w), 'スクワット', settle);   // 設計80：押したら足す
  ok('M11-1 ★前回の列（設計94）：見出し「前回 11/3」・1つ目のスクワットは1つ目の ord の1セット目（60×10）', R(w).querySelector('.k-expage .k-prevh').textContent === '前回 11/3' && R(w).querySelector('.k-expage .k-setrow:not(.k-sethead) .k-prevc').textContent === '60×10', R(w).querySelector('.k-expage .k-sethead') && R(w).querySelector('.k-expage .k-sethead').textContent);
  const wIn = R(w).querySelector('input[aria-label="1セット目の重量"]'), rIn = R(w).querySelector('input[aria-label="1セット目の回数"]');
  ok('M12-1 ★1セット目は前回の全 ord の本セットのうち無理やりでない最大（60×10・100×3 ではない）', wIn.value === '60' && rIn.value === '10', wIn.value + '×' + rIn.value);
}

// ================= M13〜M19（I68）karteSchema 32 のとき新しい鍵を送らない（send の入口1か所） =================
const S32 = { schema: 32 };
{
  const { w } = boot({ cfg: S32 });
  await openForm(w);
  ok('M13 ★32 なら「メモから取り込む」を出さない・補助などの欄も出さない', !R(w).querySelector('button.k-impgo') && !R(w).textContent.includes('メモ・補助'));
}
{
  const { w, sent } = boot({ cfg: S32, ls: draftLS([{ exercise: 'スクワット', sets: [{ w: '40', r: '10', done: true, assist: '3' }] }]) });
  await openForm(w);
  ok('M14-0 32 でも印が入っていれば見える・外せる（✎ の欄に補助）', R(w).querySelector('.k-marks').textContent === '＋補助3');
  btn(R(w), '保存する').click(); await settle();
  ok('M14 ★補助つきの通常の保存は送らない・下書きに残る', adds(sent).length === 0 && w.alerts.some((a) => a.includes('いまは使えません')) && draftOf(w).items[0].sets[0].assist === '3' && !draftOf(w).pending);
}
{
  const { w, sent } = boot({ cfg: S32, ls: draftLS([{ exercise: 'スクワット', sets: [{ w: '40', r: '10', done: true }] }]) });
  await openForm(w);
  btn(R(w), '保存する').click(); await settle();
  ok('M15 ★補助なしの保存は 32 で送る（全体を止めない）', adds(sent).length === 1 && JSON.stringify(adds(sent)[0].items) === JSON.stringify([{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10 }] }]));
}
const pendOf = (items) => ({ pending: { payload: { customerId: 'C1', sessionDate: '2026-11-05', items }, reqId: 'kpend0002' } });
{
  const items = [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, assist: 3 }] }];
  const { w, sent } = boot({ cfg: S32, ls: draftLS([], pendOf(items)) });
  await openForm(w);
  btn(R(w), '同じ内容で送り直す').click(); await settle();
  ok('M16-1 ★pending の固定 payload（新しい鍵つき）の送り直しは 32 で送らない（固定した中身を毎回判定）', adds(sent).length === 0 && w.alerts.some((a) => a.includes('いまは使えません')) && !!draftOf(w).pending);
  const e = boot({ ls: draftLS([], pendOf(items)) });
  await openForm(e.w);
  btn(R(e.w), '同じ内容で送り直す').click(); await settle();
  ok('M16-2 33 なら同じ送信番号で送り直せる（経路は send を通っている）', adds(e.sent).length === 1 && adds(e.sent)[0].clientReqId === 'kpend0002');
}
{
  //   M17：下書きの復元（読み直しの後に戻す）後の保存
  const ls = draftLS([{ exercise: 'スクワット', sets: [{ w: '40', r: '10', done: true, forced: true }] }]);
  const ss = { karte_draft_v1: JSON.stringify({ customerId: 'C1', name: '', tab: 'training', draft: { kind: 'training' }, at: Date.now() }), karte_reauth: String(Date.now()) };
  const { w, sent } = boot({ cfg: S32, ls, ss });
  await new Promise((r) => setTimeout(r, 30)); await settle();
  btn(R(w), '保存する').click(); await settle();
  ok('M17-1 ★読み直して戻した後の保存も 32 では送らない', adds(sent).length === 0 && w.alerts.some((a) => a.includes('いまは使えません')) && draftOf(w).items[0].sets[0].forced === true);
  //   取り込みの画面はトークンが古くても取り直しを起こさない（何も送らない＝原文が退避に乗らない）
  const e = boot({ token: jwt(61 * 60) });
  await openImport(e.w);
  paste(e.w, 'ヒップリフト\n30×10\n架空の謎の行');
  btn(R(e.w), 'ルールで振り分ける').click(); await settle();
  btn(card(e.w, 'name'), '捨てる').click(); await settle();
  btn(R(e.w), '記録の画面に入れる').click(); await nav();
  ok('M17-2 ★取り込みの画面ではトークンの取り直しが起きない・退避（sessionStorage）に何も乗らない', e.w.reloaded === 0 && !e.w.sessionStorage.getItem('karte_draft_v1') && !e.sent.some((x) => !allOnly(x) && !['k_training', 'k_exercises'].includes(x.action)));
}
{
  const { w, sent } = boot({ cfg: S32, ls: draftLS([{ exercise: 'プランク', sets: [], doneOnly: true }]) });
  await openForm(w);
  btn(R(w), '保存する').click(); await settle();
  const e = boot({ cfg: S32, ls: draftLS([{ exercise: 'スクワット', sets: [{ w: '40', r: '10', done: true, drops: [{ w: '20', r: '8' }] }] }]) });
  await openForm(e.w);
  btn(R(e.w), '保存する').click(); await settle();
  //   設計78：32 では回数の無い種目は送る中身に入らない（buildPayload が extOk を見る）＝送らずに止まる（文言は「種目を入れるか…」）
  ok('M18 ★doneOnly だけ・drops だけの payload も 32 では送らない', adds(sent).length === 0 && adds(e.sent).length === 0 && w.alerts.length > 0 && e.w.alerts.some((a) => a.includes('いまは使えません')), JSON.stringify([w.alerts, e.w.alerts]));
}
{
  const items = [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, drops: [{ weight: 20, reps: 8, assist: 2 }] }] }];
  const { w, sent } = boot({ cfg: S32, ls: draftLS([], pendOf(items)) });
  await openForm(w);
  btn(R(w), '同じ内容で送り直す').click(); await settle();
  const T = w.KarteUI._t;
  ok('M19 ★ドロップの中の assist／forced だけの payload も 32 では送らない・判定は鍵があるか（値ではない）', adds(sent).length === 0
     && T.usesExt({ items: [{ exercise: 'a', sets: [{ weight: 1, reps: 1, drops: [{ weight: 1, reps: 1, forced: true }] }] }] })
     && T.usesExt({ items: [{ exercise: 'a', sets: [{ weight: 1, reps: 1, drops: [] }] }] })
     && T.usesExt({ items: [{ exercise: 'a', sets: [], doneOnly: true }] })
     && !T.usesExt({ items: [{ exercise: 'a', sets: [{ weight: 1, reps: 1, note: 'x' }] }] }) && T.NEED_SCHEMA === 32 && T.NEED_SCHEMA_EXT === 33);
}

// ================= M20（高5）copyInto：新しい回は ord ごと・古い回は今までどおり名前で足す =================
{
  const { w } = boot({ cfg: { sessions: [S_NEW] } });   // 2026-11-25：前回から写すは種目0件のときだけ＝空の下書きから
  await openForm(w);
  R(w).querySelector('button.k-pickgo').click(); await settle();
  btn(R(w), '重量・回数ごと写す').click(); await nav();
  const d = draftOf(w);
  eq('M20-1 ★新しい回：同じ名前の2つの ord は2つの種目（下書きの同じ名前にも混ぜない）・ドロップの形は写す・補助/無理やりは写さない・数字の無い種目はそのまま', d.items.map((x) => [x.exercise, x.sets.map((s) => [String(s.w), String(s.r), 'done' in s, s.assist || null, s.forced || null, (s.drops || []).map((q) => q.w + 'x' + q.r).join()]), x.doneOnly === undefined ? null : x.doneOnly]),
    [['スクワット', [['60', '10', false, null, null, ''], ['100', '3', false, null, null, '']], null], ['ベンチプレス', [['40', '10', false, null, null, '']], null], ['スクワット', [['50', '8', false, null, null, '30x10']], null], ['プランク', [], false]]);
  //   M20-2（古い回を下書きの同じ名前に足す）は入口を外した（2026-11-25：1件以上のときは前回から写すを出さない）
}

// ================= M21（I71）健康の文・括弧書き・最近の種目の候補 =================
{
  const HEALTH = { session_id: 'SH', session_date: '2026-10-01', created_at: 50, author_trainer_id: 'T1', rev: 1, sets: [{ exercise: '腰が痛い', set_no: 1, weight_kg: 0, reps: 10, e1rm: 0 }] };
  const { w, sent } = boot({ cfg: { sessions: [HEALTH] } });
  await openImport(w);
  paste(w, '腰が痛い\nヒップリフト\n50×10(右膝痛)\nｽｸﾜｯﾄ\n40×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const go = () => btn(R(w), '記録の画面に入れる');
  const cH = () => [...R(w).querySelectorAll('.k-impcard[data-kind="name"]')].find((c) => c.querySelector('.k-imptext').textContent === '腰が痛い');
  const cS = () => [...R(w).querySelectorAll('.k-impcard[data-kind="name"]')].find((c) => c.querySelector('.k-imptext').textContent.startsWith('ｽｸﾜｯﾄ'));
  //   設計65：健康の注記はカードごとに繰り返さず、カードの一覧の上に1回だけ
  ok('M21-1 ★最近の種目に同じ健康の文があっても決定待ち・候補（もしかして）に出るだけ・健康の注記は一覧の上に1つ', !!cH() && cH().querySelector('button.k-impcand[data-source="suggest"]') && !cH().textContent.includes('痛み・診断・服薬') && R(w).querySelectorAll('.k-imphealth').length === 1 && R(w).querySelector('.k-imphealth').textContent.includes('痛み・診断・服薬') && R(w).querySelector('.k-imphealth').compareDocumentPosition(cH()) === 4 && go().disabled);
  cH().querySelector('button.k-impcand[data-source="suggest"]').click(); await settle();
  ok('M21-2 ★suggest の候補を押すと名前の欄に入るだけ（決まらない・押せない・下書きに入らない）', !!cH().querySelector('input[aria-label="種目名"]') && cH().querySelector('input[aria-label="種目名"]').value === '腰が痛い' && go().disabled && !cH().querySelector('.k-impdone') && !storeText(w.localStorage).includes('腰が痛い'));
  btn(cH(), '種目にする').click(); await settle();
  ok('M21-3 ★「種目にする」を押しても部位を選ぶまで押せない', go().disabled && cH().querySelectorAll('button[data-part]').length === 7);
  btn(cH(), '捨てる').click(); await settle();
  cS().querySelector('button.k-impcand[data-source="auto"]').click(); await settle();
  ok('M21-4 autoKnown の候補（ｽｸﾜｯﾄ→スクワット）は一押しで種目になる', cS().textContent.includes('種目「スクワット」にする'));
  const cP = card(w, 'paren');
  ok('M21-5 括弧書き：カードには注記を繰り返さない（一覧の上の1行だけ）・選ぶまで押せない', !cP.textContent.includes('痛み・診断・服薬') && R(w).querySelectorAll('.k-imphealth').length === 1 && go().disabled);
  btn(cP, '括弧の中をセットのメモに入れてセットにする').click(); await settle();
  go().click(); await nav();
  const d = draftOf(w);
  eq('M21-6 ★選んだ先にだけ入る（健康の文は捨てた・括弧の中は選んだのでメモに）', d.items.map((x) => [x.exercise, x.sets.map((s) => s.w + 'x' + s.r + (s.note ? ':' + s.note : ''))]), [['ヒップリフト', ['50x10:右膝痛']], ['スクワット', ['40x10']]]);
  ok('M21-7 健康の文は下書き・送信のどこにも無い', !storeText(w.localStorage).includes('腰が痛い') && !JSON.stringify(sent).includes('腰が痛い'));
}

// ================= M22 使いやすさ =================
{
  const { w } = boot();
  await openImport(w);
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]');
  ok('M22-1 貼る欄：16px・6行（設計55）・自動補完/大文字/綴りの確認を切る・クリップボードの API を使わない', /k-memo\{[^}]*font-size:16px/.test(SRC) && ta.getAttribute('rows') === '6' && ta.getAttribute('autocomplete') === 'off' && ta.getAttribute('autocapitalize') === 'off' && ta.getAttribute('spellcheck') === 'false' && !/navigator\.clipboard/.test(SRC));
  ok('M22-2 ★新しいボタンは44px以上（設計78：全部✓・実施した のボタンは作らない）', !/class: 'k-allchk'/.test(SRC) && !/class: 'k-donechk'/.test(SRC) && /\.k-dropadd\{[^}]*min-height:44px/.test(SRC) && /\.k-btn\{[^}]*min-height:44px/.test(SRC) && /\.k-rtg\{min-height:44px/.test(SRC));
  ok('M22-3 「読み取る」は下に固定・決定待ちのボタンは縦に並べ間を8px', btn(R(w), 'ルールで振り分ける').parentNode.classList.contains('k-savebar') && /\.k-impbtns\{display:flex;flex-direction:column;gap:8px;\}/.test(SRC));
  ok('M22-4 設計78：「全部✓」「✓ 実施した」の文字は画面に出さない', !/text: '全部✓'/.test(SRC) && !/text: '✓ 実施した'/.test(SRC));
}

// ================= M23（I72）サーバーの切替が off：409 TRAINING_EXT_OFF =================
{
  let first = true;
  const { w, sent } = boot({ cfg: { add: () => ({ success: false, code: 'TRAINING_EXT_OFF' }) }, ls: draftLS([{ exercise: 'スクワット', sets: [{ w: '40', r: '10', done: true, assist: '3' }] }]) });
  await openForm(w);
  btn(R(w), '保存する').click(); await settle();
  const d = draftOf(w);
  ok('M23-1 ★409 は黙らずに知らせる（この形の保存はまだ使えません・印を外せば保存できます）', w.alerts.some((a) => a.includes('この形の保存はまだ使えません') && a.includes('印を外せば')), JSON.stringify(w.alerts));
  ok('M23-2 ★pending を解く・下書き（種目・セット・補助の印）を残す・次は新しい送信番号', d && !d.pending && d.items.length === 1 && d.items[0].sets[0].assist === '3' && d.reqId !== 'kfixedreq0001');
  w.cfg.schema = 32;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const noImp = !R(w).querySelector('button.k-impgo');
  openEx(w, 0);   // 設計81：印は種目のページ
  ok('M23-3 その後 karteSchema 32 で読み直すと取り込みのボタンが消える', noImp && !!R(w).querySelector('.k-marks'));
  w.cfg.schema = 33; w.cfg.add = null;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  btn(R(w), '保存する').click(); await settle();
  const tr = adds(sent);
  ok('M23-4 次の保存は新しい送信番号で送る', tr.length === 2 && tr[0].clientReqId === 'kfixedreq0001' && tr[1].clientReqId !== tr[0].clientReqId && first);
}

// ================= M24 種目の下に書いたメモを、その種目のメモにする（2026-11-08 オーナー指摘：社内メモか種目かしか選べなかった） =================
{
  const { w, sent } = boot();
  await openImport(w);
  paste(w, 'ベンチプレス\n肘を上げる意識\n40×10 50×10\n胸を張る\nプランク\n体幹を意識\nヒップリフト\n30×10\n50キロ10回やろう');   // 設計41：「50キロ10回」は R10 で読むので、読めない形（相談の言い方）にした
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const names = [...R(w).querySelectorAll('.k-impcard')];
  ok('M24-1 種目の直下の名前の決定待ち：直前の種目「ベンチプレス」のメモにする が出る（設計67：文言）・プランクの下はプランク', !!btn(card(w, 'name', 0), '直前の種目「ベンチプレス」のメモにする') && !!btn(card(w, 'name', 2), '直前の種目「プランク」'), names.map((c) => c.textContent).join(' | '));
  ok('M24-1b ★直前が決まっていない名前の決定待ちの下には出さない（どの種目か決まらない）', !btn(card(w, 'name', 1), '直前の種目'));
  ok('M24-2 種目の下の読めない数値の行：直前の種目「ヒップリフト」が出る', !!btn(card(w, 'line', 0), '直前の種目「ヒップリフト」'));
  btn(card(w, 'name', 0), '直前の種目').click(); await settle();
  ok('M24-2b 前を「種目のメモ」にすると、続く名前にも同じ宛先が出る', !!btn(card(w, 'name', 1), '直前の種目「ベンチプレス」'));
  for (const c of [card(w, 'name', 1), card(w, 'name', 2), card(w, 'line', 0)]) { btn(c, '直前の種目').click(); await settle(); }
  ok('M24-3 選んだ後の表示：1セット目のメモ・お客様には見えない・下の数値もその種目のセットにする', card(w, 'name', 0).textContent.includes('「ベンチプレス」のメモにする（お客様には見えません）') && card(w, 'name', 0).textContent.includes('下の数値も「ベンチプレス」のセットにする'));
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d = draftOf(w);
  eq('M24-4 ★1セット目のメモに入る・名前の下の数値はその種目のセット・セットの無い種目は種目名を付けて社内メモへ（黙って捨てない）', d && { items: d.items.map((x) => [x.exercise, x.sets.map((s) => [s.w, s.r, s.note || '']), x.doneOnly]), memo: d.memo },
    { items: [['ベンチプレス', [['40', '10', '肘を上げる意識・胸を張る'], ['50', '10', '']], undefined], ['プランク', [], false], ['ヒップリフト', [['30', '10', '50キロ10回やろう']], undefined]], memo: 'プランク：体幹を意識' });
  ok('M24-5 ★設計65：入れた後は短い通知だけ（行き先の件数は出さない）', !R(w).textContent.includes('種目のメモ 3件') && /^\d+種目を入れました$|^\d+\/\d+ に \d+種目を入れました$/.test((R(w).querySelector('.k-toast') || {}).textContent || ''), (R(w).querySelector('.k-toast') || {}).textContent);
  openEx(w, 'ベンチプレス');   // 設計81
  { const p0 = R(w).querySelector('.k-expage button[aria-label="1セット目のメモ（メモあり）"]'); if (p0) { p0.click(); await settle(); } }   // 設計93：メモは ✎ の中
  ok('M24-6 記録の画面（種目のページ）で1セット目のメモが開いて見える', [...R(w).querySelectorAll('input,textarea')].some((x) => x.value === '肘を上げる意識・胸を張る'));
  for (let i = 0; i < 3; i++) { const b = R(w).querySelector('button.k-allchk'); if (!b) break; b.click(); await settle(); }
  for (let i = 0; i < 2; i++) { const b = R(w).querySelector('button.k-donechk[aria-pressed="false"]'); if (!b) break; b.click(); await settle(); }
  btn(R(w), '保存する').click(); await settle();
  const tr = adds(sent);
  eq('M24-7 ★保存の本文：メモはセットの note で送る（新しい鍵は使わない）', tr.length === 1 ? tr[0].items : null, [
    { exercise: 'ベンチプレス', sets: [{ weight: 40, reps: 10, note: '肘を上げる意識・胸を張る' }, { weight: 50, reps: 10 }] },
    { exercise: 'プランク', sets: [], doneOnly: true },
    { exercise: 'ヒップリフト', sets: [{ weight: 30, reps: 10, note: '50キロ10回やろう' }] }]);
}
{
  //   直前に種目が無い名前・数値と同じ行の名前には出さない（どの種目のメモか分からない）
  const { w } = boot();
  await openImport(w);
  paste(w, '謎の行\nベンチプレス\n40×10\n架空の種目 50×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  ok('M24-8 先頭の名前・「名前 数値」の行には「〜のメモにする」を出さない', !btn(card(w, 'name', 0), '直前の種目') && !btn(card(w, 'name', 1), '直前の種目'), [...R(w).querySelectorAll('.k-impcard')].map((c) => c.textContent).join(' | '));
}
{
  //   200字を超えるなら1セット目に入れず、種目名を付けて社内メモへ
  const { w } = boot();
  await openImport(w);
  const long = 'あ'.repeat(199);
  paste(w, 'ベンチプレス\n40×10\n' + long + '\n' + 'い'.repeat(5));
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  for (let i = 0; i < 2; i++) { const c = card(w, 'name', i); if (c) { btn(c, '直前の種目').click(); await settle(); } }
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d = draftOf(w);
  ok('M24-9 ★200字を超える分は社内メモへ（切らない）', d && d.items[0].sets[0].note === long && d.memo === 'ベンチプレス：' + 'い'.repeat(5), JSON.stringify(d && { n: d.items[0].sets[0].note.length, m: d.memo }));
}

{
  //   ★Codex 関門② 高：知らない名前を「種目にする」と、その下のメモはその種目へ（一つ前の種目へ入れない）・選び直すと外れる
  const { w } = boot();
  await openImport(w);
  paste(w, 'ベンチプレス\n架空の新種目\n肘を上げる意識\n40×10');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  ok('M24-10 前の名前が決まるまで、下のメモには宛先を出さない', !btn(card(w, 'name', 1), '直前の種目'));
  btn(card(w, 'name', 0), '種目にする').click(); await settle();
  card(w, 'name', 0).querySelector('button[data-part="chest"]').click(); await settle();
  ok('M24-11 ★前を種目にしたら、宛先はその種目（ベンチプレスではない）', !!btn(card(w, 'name', 1), '直前の種目「架空の新種目」') && !btn(card(w, 'name', 1), '直前の種目「ベンチプレス」'));
  btn(card(w, 'name', 1), '直前の種目').click(); await settle();
  btn(card(w, 'name', 0), '選び直す').click(); await settle();
  ok('M24-12 ★前を選び直すと、それを宛先にしていたメモの決定も外れる（押せない）', !card(w, 'name', 1).querySelector('.k-impdone') && btn(R(w), '記録の画面に入れる').disabled === true);
  btn(card(w, 'name', 0), '種目にする').click(); await settle();
  card(w, 'name', 0).querySelector('button[data-part="chest"]').click(); await settle();
  btn(card(w, 'name', 1), '直前の種目').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d = draftOf(w);
  eq('M24-13 ★メモと下の数値は「架空の新種目」へ・ベンチプレスは触らない', d && d.items.map((x) => [x.exercise, x.sets.map((s) => [s.w, s.r, s.note || '']), x.regPart || '']),
    [['ベンチプレス', [], ''], ['架空の新種目', [['40', '10', '肘を上げる意識']], 'chest']]);
}

// ================= M25 設計40 普段の書き方・提案どおりに決める（入口から保存まで） =================
const M25 = '11/3(火)12:30～\n山田様1回目\nベンチプレス　パワーフォームで\n65×3 足も背中も使えてる\n65×3 余力あり\n・次は67.5\nスクワット\n50×10\nたなかさんでした\n腰が痛いと言っていた';   // ★どちらも文の終わり（た）＝判定を外すと計画に入る形
{
  const { w, sent } = boot();
  await openImport(w);
  paste(w, M25);
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const pb = btn(R(w), '提案どおりに決める');
  //   設計102 N1：見出しの開始時刻（12:30～）が社内メモの提案に足された＝+1件
  ok('M25-1 「提案どおりに決める（6件）」が出る（名前・tail×3・箇条書き・開始時刻。健康の言葉・たなかさんは入らない）', !!pb && pb.textContent === '提案どおりに決める（6件）', pb && pb.textContent);
  ok('M25-2 カードに「提案：」が出る（セットのメモ）', R(w).textContent.includes('提案：「ベンチプレス」のメモ（お客様には見えません）'));
  pb.click(); await settle();
  const box = R(w).querySelector('.k-impplanbox');
  ok('M25-3 ★開いただけでは決まらない（記録の画面に入れる は押せないまま・のこり7件）', !!box && btn(R(w), '記録の画面に入れる').disabled && R(w).textContent.includes('8件のこり'));
  ok('M25-4 ★名前の行は〇〇にして出す・「山田」は計画に出ない', box.textContent.includes('〇〇様1回目') && box.textContent.includes('→ 捨てる') && !box.textContent.includes('山田'));
  ok('M25-5 原文は切り詰めない・行き先は同じ行', [...box.querySelectorAll('.k-impplanrow')].some((r) => r.textContent.includes('足も背中も使えてる') && r.textContent.includes('→ 「ベンチプレス」の 65kg × 3 のセットのメモ')));
  ok('M25-6 確認のボタンは一覧の末尾（行の後ろ）', (() => { const go = btn(box, 'この内容で決める'); const rows = box.querySelectorAll('.k-impplanrow'); return !!go && !!(rows[rows.length - 1].compareDocumentPosition(go) & w.Node.DOCUMENT_POSITION_FOLLOWING); })());
  ok('M25-7 ★健康の言葉・名前らしい行は計画に入らない', !box.textContent.includes('腰が痛い') && !box.textContent.includes('たなかさん'));
  ok('M25-8 ★I63：計画を開いても原文は保存領域に無い', !/パワーフォーム|山田|余力/.test(storeText(w.localStorage) + storeText(w.sessionStorage)));
  btn(box, 'この内容で決める').click(); await settle();
  ok('M25-9 計画の6件だけ決まる（のこり2件）', !R(w).querySelector('.k-impplanbox') && R(w).textContent.includes('2件のこり'));
  btn(card(w, 'name', 2), '捨てる').click(); await settle();
  btn(card(w, 'name', 3), '捨てる').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d = draftOf(w);
  eq('M25-10 ★下書き：セットのメモ・種目のメモ（箇条書きの記号なし）・自動の種目と数値', d && d.items.map((x) => [x.exercise, x.sets.map((s) => [s.w, s.r, s.note || ''])]),
    [['ベンチプレス', [['65', '3', '足も背中も使えてる・パワーフォームで・次は67.5'], ['65', '3', '余力あり']]], ['スクワット', [['50', '10', '']]]]);
  ok('M25-11 ★名前・健康の言葉は下書きに入らない（社内メモは開始時刻だけ・N1）', !/山田|たなか|腰が痛い/.test(JSON.stringify(d)) && String(d.memo || '').trim() === '12:30~', d && d.memo);
  ok('M25-12 日付はメモの 11/3', /-11-03$/.test(d.sessionDate));
  ok('M25-13 ★設計65：行き先の件数の説明は出さない（短い通知だけ）', !R(w).textContent.includes('種目のメモ 2件') && !R(w).textContent.includes('セットのメモ 2件') && !!R(w).querySelector('.k-toast'));
  for (let i = 0; i < 3; i++) { const b = R(w).querySelector('button.k-allchk'); if (!b) break; b.click(); await settle(); }
  btn(R(w), '保存する').click(); await settle();
  const tr = adds(sent);
  eq('M25-14 ★保存の本文：メモはセットの note', tr.length === 1 ? tr[0].items : null, [
    { exercise: 'ベンチプレス', sets: [{ weight: 65, reps: 3, note: '足も背中も使えてる・パワーフォームで・次は67.5' }, { weight: 65, reps: 3, note: '余力あり' }] },
    { exercise: 'スクワット', sets: [{ weight: 50, reps: 10 }] }]);
}
{
  //   決めたものは計画に入らない（上書きしない）・計画を開いた後に別のカードを決めたら閉じて作り直す
  const { w } = boot();
  await openImport(w);
  paste(w, M25);
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  btn(card(w, 'tail', 1), '社内メモに足す').click(); await settle();
  ok('M25-15 決めたものは計画に入らない（5件）', btn(R(w), '提案どおりに決める')?.textContent === '提案どおりに決める（5件）');
  btn(R(w), '提案どおりに決める').click(); await settle();
  btn(card(w, 'name', 2), '捨てる').click(); await settle();
  ok('M25-16 計画を開いた後に別のカードを決めたら閉じる', !R(w).querySelector('.k-impplanbox') && !!btn(R(w), '提案どおりに決める'));
  btn(R(w), '提案どおりに決める').click(); await settle();
  btn(R(w).querySelector('.k-impplanbox'), 'この内容で決める').click(); await settle();
  ok('M25-17 社内メモに決めたものはそのまま', card(w, 'tail', 1).textContent.includes('→ 社内メモに足す'));
}
{
  //   計画の順序：前の決定で後ろの宛先が解ける（種目の下の箇条書きが2つ続く）。件数と実際に決まる数が同じ
  const { w } = boot();
  await openImport(w);
  paste(w, 'スクワット\n50×10\n・ひざを前に\n・かかと重心');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  ok('M25-18 ★2つ目の箇条書きも計画に入る（2件）', btn(R(w), '提案どおりに決める')?.textContent === '提案どおりに決める（2件）');
  btn(R(w), '提案どおりに決める').click(); await settle();
  btn(R(w).querySelector('.k-impplanbox'), 'この内容で決める').click(); await settle();
  ok('M25-19 2件とも決まり、記録の画面に入れる が押せる', !btn(R(w), '記録の画面に入れる').disabled);
}

// ================= M26 設計41：新しく読む数字は確認の一覧を通す・セットの順番と宛先は通し番号・上限は計画で数える（入口から保存まで） =================
const setsOf = (d) => d && d.items.map((x) => [x.exercise, x.sets.map((s) => s.w + '×' + s.r + (s.assist ? '+' + s.assist : '') + (s.note ? '[' + s.note + ']' : ''))]);
{
  //   話した数値（R10）は予告：計画で確かめてから入る。前後の普通のセットと順番がそろう。後ろの文の宛先も正しいセット
  const { w } = boot();
  await openImport(w);
  paste(w, 'ベンチプレス\n50×10\n55キロで5回いきます\n60×3 足を使えた');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  ok('M26-1 ★R10 は読み取っただけでは記録に入らない（確認の一覧に出る）', !!card(w, 'rule', 0) && R(w).querySelector('.k-impsum').textContent.includes('本セット2'));
  btn(R(w), '提案どおりに決める').click(); await settle();
  const box = R(w).querySelector('.k-impplanbox');
  ok('M26-2 計画に原文と行き先（「ベンチプレス」に 55kg×5 を足す）', !!box && [...box.querySelectorAll('.k-impplanrow')].some((r) => r.textContent.includes('55キロで5回いきます') && r.textContent.includes('「ベンチプレス」に 55kg × 5 を足す')), box && box.textContent);
  btn(box, 'この内容で決める').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  eq('M26-3 ★順番はメモの行の順（50×10 → 55×5 → 60×3）・「足を使えた」は 60×3 のメモ', setsOf(draftOf(w)), [['ベンチプレス', ['50×10', '55×5', '60×3[足を使えた]']]]);
}
{
  //   話した数値を「捨てる」と、そのセットは入らない。後ろの普通のセットのメモはずれない
  const { w } = boot();
  await openImport(w);
  paste(w, 'ベンチプレス\n55キロで5回いきます\n60×3 足を使えた');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  btn(card(w, 'rule', 0), '捨てる').click(); await settle();
  btn(R(w), '提案どおりに決める').click(); await settle();
  btn(R(w).querySelector('.k-impplanbox'), 'この内容で決める').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  eq('M26-4 ★捨てた数値は入らない・メモは 60×3 のまま（添字ずれなし）', setsOf(draftOf(w)), [['ベンチプレス', ['60×3[足を使えた]']]]);
}
{
  //   既存の不具合：括弧のセットを数値にすると下のセットより後ろに並んでいた → 通し番号で並べ直す
  const { w } = boot();
  await openImport(w);
  paste(w, 'スクワット\n55×10(+3更新)\n57.5×8');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  btn(R(w), '提案どおりに決める').click(); await settle();
  btn(R(w).querySelector('.k-impplanbox'), 'この内容で決める').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  eq('M26-5 ★括弧のセットも行の順（55×10 → 57.5×8）・括弧の中はそのセットのメモ', setsOf(draftOf(w)), [['スクワット', ['55×10[+3更新]', '57.5×8']]]);
}
{
  //   上限：自動9セット＋R7 の2セット → 計画に入らない。カードで選んでも決まらず理由が出る
  const { w } = boot();
  await openImport(w);
  paste(w, 'スクワット\n' + Array.from({ length: 9 }, (_, i) => (40 + i) + '×10').join('\n') + '\n×10ずつ 2種類');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  ok('M26-6 ★上限を超える addset は計画に入らない（提案どおりに決める が出ない）', !btn(R(w), '提案どおりに決める'), R(w).textContent.slice(0, 200));
  ok('M26-6b カードのボタンに足す数値（重さなし×10 を2セット）', !!btn(card(w, 'rule', 0), '「スクワット」に 自重 × 10・10 を足す'), card(w, 'rule', 0).textContent);
  btn(card(w, 'rule', 0), '「スクワット」に').click(); await settle();
  ok('M26-7 ★カードで選んでも決まらず理由が出る', card(w, 'rule', 0).textContent.includes('上限') && btn(R(w), '記録の画面に入れる').disabled);
}
{
  //   選び直し：規則のセットを捨てに変えると、それを宛先にしたセットのメモの決定も外れる
  const { w } = boot({ cfg: { shared: SHARED.concat([{ name: 'ディップス', part: 'chest' }]) } });
  await openImport(w);
  paste(w, 'ディップス\n×5+5自重　フォームうまい');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  btn(R(w), '提案どおりに決める').click(); await settle();
  btn(R(w).querySelector('.k-impplanbox'), 'この内容で決める').click(); await settle();
  ok('M26-8 計画で2件とも決まる（R5 と、その後ろの文）', btn(R(w), '記録の画面に入れる') && !btn(R(w), '記録の画面に入れる').disabled);
  btn(card(w, 'rule', 0), '選び直す').click(); await settle();
  ok('M26-9 ★規則のセットを選び直すと、そのセットのメモの決定も外れる', R(w).textContent.includes('2件のこり'));
  btn(card(w, 'rule', 0), '捨てる').click(); await settle();
  btn(card(w, 'tail', 0), '社内メモに足す').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d = draftOf(w);
  ok('M26-10 ★捨てたセットは入らない・文は社内メモに（黙って消えない）', d && d.items[0].sets.length === 0 && String(d.memo || '').includes('フォームうまい'), JSON.stringify(d && { s: d.items, m: d.memo }));
}
{
  //   宛先のセットを捨てたのに「セットのメモ」を決めたまま入れた場合：種目名を付けて社内メモへ（どの種目の所感か分かる）
  const { w } = boot({ cfg: { shared: SHARED.concat([{ name: 'ディップス', part: 'chest' }]) } });
  await openImport(w);
  paste(w, 'ディップス\n×5+5自重　フォームうまい');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  btn(card(w, 'rule', 0), '捨てる').click(); await settle();
  btn(card(w, 'tail', 0), '社内メモに足す').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d2 = draftOf(w);
  ok('M26-10b 社内メモに選び直した文はそのまま社内メモ', d2 && String(d2.memo || '').includes('フォームうまい'), JSON.stringify(d2 && d2.memo));
}
{
  //   R3：行の途中の種目名。計画には入らず、カードで選ぶ。原文の全体がその種目のメモ（セットが無いので種目名を付けて社内メモ）
  const { w } = boot();
  await openImport(w);
  paste(w, 'ベンチプレス\n50×10\n背中を台に押しつけてスクワット');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  ok('M26-11 ★R3 の行は計画に入らない', !btn(R(w), '提案どおりに決める'));
  btn(card(w, 'name', 0), '「スクワット」を種目にして').click(); await settle();
  btn(R(w), '記録の画面に入れる').click(); await nav();
  const d = draftOf(w);
  ok('M26-12 R3 で種目「スクワット」が入り、原文の全体が残る（つながない）', d && d.items.some((x) => x.exercise === 'スクワット') && String(d.memo || '').includes('スクワット：背中を台に押しつけてスクワット'), JSON.stringify(d && { i: d.items.map((x) => x.exercise), m: d.memo }));
}
{
  //   I63：規則の行を読んで計画を開いても、原文は保存領域に無い
  const { w } = boot();
  await openImport(w);
  paste(w, 'ベンチプレス\n55キロで5回いきます');
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  btn(R(w), '提案どおりに決める').click(); await settle();
  ok('M26-13 ★I63：原文は保存領域に無い', !/55キロ/.test(storeText(w.localStorage) + storeText(w.sessionStorage)));
}

console.log(`\n${fail ? '❌' : '✅'} 設計38 メモから取り込む（画面） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
