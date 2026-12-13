// 設計93（2026-12-08 オーナー決定）：記録の画面の自前の数字キーパッド・休憩タイマー（キーパッドの上の帯）・前回の列・今日の合計の帯・メモは ✎ の中
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open → 記録の画面 → カード → 種目のページ → 欄 → キー）から通して値で確かめる
//   実行: node worker/test/liff-karte-keypad.test.js
//   名前・ID はすべて架空

// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { swipeLeft, setRow } from './_swipe.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail !== undefined ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = () => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const st = (sid, ex, no, w, r, ord, o = {}) => Object.assign({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null, ord }, o);
//   11/10：ベンチプレスが2つ（ord 1 と 3）／11/24：ベンチプレス 60×10・60×10・60×8、スクワットは自重×15
const S_OLD = () => ({ session_id: 'S0', session_date: '2026-11-10', created_at: 50, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'スクワット', doneOnly: false }, { ord: 3, exercise: 'ベンチプレス', doneOnly: false }],
  sets: [st('S0', 'ベンチプレス', 1, 55, 10, 1), st('S0', 'ベンチプレス', 2, 55, 8, 1), st('S0', 'スクワット', 3, 70, 8, 2), st('S0', 'ベンチプレス', 4, 40, 12, 3)] });
const S_PREV = () => ({ session_id: 'S1', session_date: '2026-11-24', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'スクワット', doneOnly: false }],
  sets: [st('S1', 'ベンチプレス', 1, 60, 10, 1), st('S1', 'ベンチプレス', 2, 60, 10, 1), st('S1', 'ベンチプレス', 3, 60, 8, 1), st('S1', 'スクワット', 4, 0, 15, 2)] });
const sx = (w0, r0, o = {}) => Object.assign({ w: String(w0), r: String(r0) }, o);
const ITEMS = () => [
  { exercise: 'ベンチプレス', sets: [sx('62.5', 10), sx('', ''), sx(60, 8), sx('', '')] },
  { exercise: 'スクワット', sets: [sx(100, 5, { forced: true }), sx('', 15)] },
  { exercise: 'ベンチプレス', sets: [sx(40, 12, { drops: [{ w: '20', r: '10' }], note: '架空：ゆっくり下ろす' })] }];

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  if (o.restUi === false) w.__KARTE_REST_UI = false;
  w.idToken = jwt(); w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.matchMedia = (q) => ({ matches: /min-width:768px/.test(q) ? !!o.wide : false, media: q, addEventListener() {}, removeEventListener() {} });
  const sent = [];
  const sessions = o.sessions || [S_PREV(), S_OLD()];
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r;
    if (body.action === 'k_training' && body.sessionId) { const x = sessions.find((s) => s.session_id === body.sessionId); r = { success: true, karteSchema: 33, aiDraft: false, trace: 'live', extra: x, trainingEdit: true }; }
    else if (body.action === 'k_training' && body.before) r = { success: true, karteSchema: 33, aiDraft: false, sessions: sessions.filter((s) => s.session_date < body.before), best: [], more: false, nextCursor: null };
    else if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: false, sessions, best: [], exNote: true, trainingEdit: true, setNoteMember: o.snm === true };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: '甲野一郎', trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  if (o.kp) w.localStorage.setItem('karte_kp', o.kp);
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  if (o.items !== null) w.localStorage.setItem(DKEY, JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, reqId: 'kreq1', pending: null, at: Date.now(), openEi: -1, items: o.items || ITEMS(), memo: '', member: null }));
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const draft = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
async function openRec(w) {
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const b = [...R(w).querySelectorAll('button')].find((x) => /^(記録の入力（途中）を開く|＋ 今日の記録)/.test(x.textContent));
  if (b && !R(w).querySelector('.k-trform')) { b.click(); await settle(); }
}
async function openPage(w, i) { R(w).querySelectorAll('.k-trform button.k-excard')[i].click(); await settle(); }
const inp = (w, label) => R(w).querySelector('.k-expage input[aria-label="' + label + '"]');
const key = (w, k) => R(w).querySelector('.k-kpdock .k-kp [data-k="' + k + '"]');
async function press(w, ...ks) { for (const k of ks) { key(w, k).click(); await tick(); } }
const padOpen = (w) => R(w).classList.contains('k-kp') && w.getComputedStyle(R(w).querySelector('.k-kpdock .k-kp')).display !== 'none';
const shown = (w, e) => !!e && w.getComputedStyle(e).display !== 'none';
const restBar = (w) => R(w).querySelector('.k-kpdock .k-restbar');

// ================= K1 欄を押すとキーパッド・欄は inputmode=none・回数では「.」を押せない =================
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  const wi = inp(w, '1セット目の重量');
  ok('K1-0 前提：重さの欄は自前のキーパッドの欄（type=text・inputmode=none・data-kp=kg）', !!wi && wi.type === 'text' && wi.getAttribute('inputmode') === 'none' && wi.getAttribute('data-kp') === 'kg', wi && wi.outerHTML);
  ok('K1-1 押す前はキーパッドを出さない', !padOpen(w));
  wi.focus(); await settle();
  ok('K1-2 ★重さの欄を押すとキーパッドが出る（4段×4列・本物の button）', padOpen(w) && R(w).querySelectorAll('.k-kpdock .k-kp button.k-kpkey').length === 16);
  ok('K1-3 重さの欄：±の小さい字は 2.5kg・読み上げは「プラス 2.5キロ」・「.」は押せる', key(w, 'plus').textContent === '＋2.5kg' && key(w, 'plus').getAttribute('aria-label') === 'プラス 2.5キロ' && !key(w, '.').disabled, key(w, 'plus').textContent);
  inp(w, '1セット目の回数').focus(); await settle();
  ok('K1-4 ★回数の欄：「.」は押せない・±は1回', key(w, '.').disabled && key(w, 'minus').textContent === '−1回' && padOpen(w));
  ok('K1-5 キーは欄のフォーカスを奪わない（pointerdown/mousedown を止める）', (() => { const e = new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }); key(w, '5').dispatchEvent(e); return e.defaultPrevented; })());
}

// ================= K2 数字・置き換え・⌫・「.」は1回・小数第2位まで・整数3桁・下書きに入る =================
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  const wi = inp(w, '1セット目の重量');
  wi.focus(); await settle();
  await press(w, '7');
  ok('K2-1 ★押した直後の最初の数字は置き換え（62.5 → 7）', wi.value === '7', wi.value);
  await press(w, '0', '.', '5', '5', '5');
  ok('K2-2 ★小数第2位まで（3つ目の小数は入らない）', wi.value === '70.55', wi.value);
  await press(w, '.');
  ok('K2-3 ★「.」は1回だけ', wi.value === '70.55', wi.value);
  { wi.blur(); await settle(); wi.focus(); await settle(); await press(w, '7', '.', '.', '5'); ok('K2-3b ★「.」を続けて押しても1つ（7..5 にしない）', wi.value === '7.5', wi.value); await press(w, 'bs', 'bs', 'bs'); await press(w, '7', '0', '.', '5', '5'); }
  await press(w, 'bs');
  ok('K2-4 ⌫ は1字', wi.value === '70.5' && draft(w).items[0].sets[0].w === '70.5', wi.value + ' / ' + draft(w).items[0].sets[0].w);
  const w3 = inp(w, '3セット目の重量'); w3.focus(); await settle();
  await press(w, '1', '2', '3', '4');
  ok('K2-5 整数部は3桁まで', w3.value === '123', w3.value);
  await press(w, 'bs'); w3.blur(); await settle(); w3.focus(); await settle(); await press(w, 'bs');
  ok('K2-6 押した直後の ⌫ は空に', w3.value === '' && draft(w).items[0].sets[2].w === '', w3.value);
  const w2 = inp(w, '2セット目の重量'); w2.focus(); await settle();
  await press(w, '.', '5');
  ok('K2-7 空で「.」＝「0.」から', w2.value === '0.5', w2.value);
  const r2 = inp(w, '2セット目の回数'); r2.focus(); await settle();
  await press(w, '.', '1', '5', '0');
  ok('K2-8 ★回数は「.」が入らず・100まで', r2.value === '100', r2.value);
}

// ================= K3 ±（重さ 2.5・回数 1・空の欄は前回の同じセット→直前のセット） =================
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  const wi = inp(w, '1セット目の重量'); wi.focus(); await settle();
  await press(w, 'plus');
  ok('K3-1 ★重さ＋＝2.5kg（62.5 → 65）', wi.value === '65', wi.value);
  await press(w, 'minus', 'minus');
  ok('K3-2 重さ−×2（65 → 60）', wi.value === '60' && draft(w).items[0].sets[0].w === '60', wi.value);
  const ri = inp(w, '1セット目の回数'); ri.focus(); await settle();
  await press(w, 'plus');
  ok('K3-3 回数＋＝1回（10 → 11）', ri.value === '11', ri.value);
  const w2 = inp(w, '2セット目の重量'); w2.focus(); await settle();
  await press(w, 'plus');
  ok('K3-4 ★空の欄の＋は前回の同じセット（11/24 の2セット目 60kg）から＝62.5', w2.value === '62.5', w2.value);
  const r2 = inp(w, '2セット目の回数'); r2.focus(); await settle();
  await press(w, 'minus');
  ok('K3-5 ★空の欄の−も前回の同じセット（10回）から＝9', r2.value === '9', r2.value);
  const w4 = inp(w, '4セット目の重量'); w4.focus(); await settle();
  await press(w, 'plus');
  ok('K3-6 ★前回に4セット目が無い＝直前のセット（3セット目 60kg）から＝62.5', w4.value === '62.5', w4.value);
  w4.blur(); await settle(); w4.focus(); await settle();
  await press(w, 'bs', '2', '.', '5', 'minus');
  ok('K3-7 重さ−で0以下は空（自重）', w4.value === '', w4.value);
  const r4 = inp(w, '4セット目の回数'); r4.focus(); await settle();
  await press(w, '1', 'minus');
  ok('K3-8 回数は1より下げない', r4.value === '1', r4.value);
  await press(w, 'bs', '1', '0', '0', 'plus');
  ok('K3-9 回数は100より上げない', r4.value === '100', r4.value);
}

// ================= K4 次へ・閉じる =================
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の重量').focus(); await settle();
  await press(w, 'next'); await settle();
  ok('K4-1 ★次へ＝同じセットの回数へ・キーパッドは出たまま（閉じて開かない）', w.document.activeElement === inp(w, '1セット目の回数') && padOpen(w));
  await press(w, 'next'); await settle();
  ok('K4-2 次へ＝次のセットの重さへ', w.document.activeElement === inp(w, '2セット目の重量'));
  inp(w, '4セット目の回数').focus(); await settle();
  await press(w, 'next'); await settle();
  ok('K4-3 ★最後の欄で次へ＝閉じる', !padOpen(w) && w.document.activeElement !== inp(w, '4セット目の回数'));
  inp(w, '1セット目の重量').focus(); await settle();
  await press(w, 'close'); await settle();
  ok('K4-4 閉じる＝キーパッドが消える', !padOpen(w));
}

// ================= K5 休憩：キーパッドで回数を変えて離れたら始まる・帯はキーパッドの上・±15秒・スキップ =================
{
  const { w } = boot();
  try { w.localStorage.removeItem('karte_rest_ex'); } catch (e) {}
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の回数').focus(); await settle();
  await press(w, '8');
  ok('K5-0 前提：打っている間は休憩を数えない', !restBar(w) || restBar(w).style.display === 'none');
  await press(w, 'next'); await settle();
  const b = restBar(w);
  ok('K5-1 ★離れたら（次へ）休憩が始まる（change）・帯は下の箱でキーパッドより上', !!b && shown(w, b) && /休憩 1:00|休憩 0:59/.test(b.textContent) && b.closest('.k-kpdock').firstElementChild.contains(b) && padOpen(w), b && b.textContent);
  ok('K5-2 どのセットの休憩か（ベンチプレスの1セット目）', b.getAttribute('data-rest-ei') === '0' && b.getAttribute('data-rest-si') === '0');
  b.querySelector('.k-restplus').click(); await settle();
  ok('K5-3 ★＋15秒＝終了予定だけ動く（1:15 前後）', /休憩 1:1[45]/.test(b.textContent), b.textContent);
  ok('K5-4 覚えた秒数は変えない（表示は 60秒・端末の種目ごとの秒数は書かない）', b.textContent.includes('休憩 60秒') && !w.localStorage.getItem('karte_rest_ex'));
  b.querySelector('.k-restminus').click(); b.querySelector('.k-restminus').click(); await settle();
  ok('K5-5 −15秒×2（0:45 前後）', /休憩 0:4[45]/.test(b.textContent), b.textContent);
  ok('K5-6 帯のボタンも欄のフォーカスを奪わない', (() => { const e = new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }); b.querySelector('.k-restplus').dispatchEvent(e); return e.defaultPrevented; })());
  ok('K5-7 帯のボタンは押せる高さ（44px）', /min-height:44px/.test(SRC.match(/'#karteRoot \.k-restbar \.k-restbtn\{[^']*'/)[0]));
  b.querySelector('.k-restskip').click(); await settle();
  ok('K5-8 ★スキップで帯が消える', b.style.display === 'none' && !b.textContent);
  //   キーパッドを閉じても帯は画面の下に残る
  inp(w, '2セット目の回数').focus(); await settle(); await press(w, '6', 'close'); await settle();
  ok('K5-9 ★キーパッドを閉じても帯は残る', !padOpen(w) && shown(w, restBar(w)) && /休憩 \d:\d\d/.test(restBar(w).textContent));
  //   値を変えずに離れたら数え直さない
  restBar(w).querySelector('.k-restskip').click(); await settle();
  inp(w, '2セット目の回数').focus(); await settle(); await press(w, 'close'); await settle();
  ok('K5-10 値を変えずに離れたら始めない', restBar(w).style.display === 'none');
}
{
  //   関門② 中1：打っている途中に描き直し（＋ セット）＝離れたのと同じに確定して休憩を始め、同じ欄へ戻す
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  inp(w, '3セット目の回数').focus(); await settle();
  await press(w, '9');
  [...R(w).querySelectorAll('.k-expage button')].find((x) => x.textContent === '＋ セット').click(); await settle();
  ok('K5-12 ★描き直しで欄が作り直されても change を1回（3セット目の休憩が始まる）', shown(w, restBar(w)) && restBar(w).getAttribute('data-rest-si') === '2' && draft(w).items[0].sets[2].r === '9' && draft(w).items[0].sets.length === 5, restBar(w) && restBar(w).getAttribute('data-rest-si'));
  ok('K5-13 ★描いた後も同じ欄（3セット目の回数）にいてキーパッドは出たまま', w.document.activeElement === inp(w, '3セット目の回数') && padOpen(w));
  inp(w, '1セット目の重量').focus(); await settle(); await press(w, '5');
  R(w).querySelector('.k-expage .k-pgnextbtn').click(); await settle();
  ok('K5-14 ★次の種目のページへ移ったら、同じ名前の欄（スクワットの1セット目の重量）へ飛ばない・キーパッドは閉じる', R(w).querySelector('.k-expage .k-pgname').textContent === 'スクワット' && w.document.activeElement !== inp(w, '1セット目の重量') && !padOpen(w) && draft(w).items[0].sets[0].w === '5');
}
{
  const { w } = boot({ restUi: false });
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の回数').focus(); await settle(); await press(w, '8', 'next'); await settle();
  ok('K5-11 REST_UI を偽に戻せば数えない・切り替えの行は端末のキーボードだけ', (!restBar(w) || restBar(w).style.display === 'none') && !R(w).querySelector('.k-rtg:not(.k-kptg):not(.k-haptg)') && !!R(w).querySelector('.k-kptg'));   // 設計97：震えの切り替え（.k-haptg）は休憩とは別
}

// ================= K6 前回の列 =================
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  const head = R(w).querySelector('.k-expage .k-sethead');
  ok('K6-1 見出しは「# ｜前回 11/24｜重量｜回数｜メモ」の5列（設計94：前回の日付は列の見出し）', !!head && head.children.length === 5 && head.children[1].textContent === '前回 11/24', head && head.children[1].textContent);
  const cells = [...R(w).querySelectorAll('.k-expage .k-setrow:not(.k-sethead):not(.k-droprow) .k-prevc')].map((x) => x.textContent);
  ok('K6-2 ★前回の同じセット番号（11/24 のベンチプレス）・無ければ —', JSON.stringify(cells) === JSON.stringify(['60×10', '60×10', '60×8', '—']), JSON.stringify(cells));
  R(w).querySelector('.k-expage .k-pgnextbtn').click(); await settle();
  const sq = [...R(w).querySelectorAll('.k-expage .k-setrow:not(.k-sethead) .k-prevc')].map((x) => x.textContent);
  ok('K6-3 自重は「自重×15」', JSON.stringify(sq) === JSON.stringify(['自重×15', '—']), JSON.stringify(sq));
}
{
  //   前の回にベンチプレスが2つ（ord 1・3）：今の回の2つ目のベンチプレスは前の回の2つ目（40×12）
  const { w } = boot({ sessions: [S_OLD()] });
  await openRec(w); await openPage(w, 2);
  const c3 = [...R(w).querySelectorAll('.k-expage .k-setrow:not(.k-sethead):not(.k-droprow) .k-prevc')].map((x) => x.textContent);
  ok('K6-4 ★同じ名前の2つ目の種目は前の回の2つ目の段（40×12）', JSON.stringify(c3) === JSON.stringify(['40×12']), JSON.stringify(c3));
  await openPage2(w, 0);
  const c1 = [...R(w).querySelectorAll('.k-expage .k-setrow:not(.k-sethead):not(.k-droprow) .k-prevc')].map((x) => x.textContent);
  ok('K6-5 1つ目は1つ目の段（55×10・55×8）', JSON.stringify(c1) === JSON.stringify(['55×10', '55×8', '—', '—']), JSON.stringify(c1));
}
async function openPage2(w, i) { const bk = R(w).querySelector('.k-expage .k-pgback'); if (bk) { bk.click(); await new Promise((r) => setTimeout(r, 30)); await settle(); } await openPage(w, i); }

// ================= K7 今日の合計の帯 =================
{
  const { w } = boot();
  await openRec(w);
  const sb = R(w).querySelector('.k-trform > .k-sumbar');
  //   62.5×10＋60×8＋40×12＝1585kg（無理やり 100×5・ドロップ 20×10・自重×15 は足さない）・セットは回数のある本セット 5
  ok('K7-1 ★総挙上量は無理やり・ドロップ・自重を足さない（1585kg → 1,585kg・設計96）・セット数は保存される本セット（5）', !!sb && sb.querySelector('.k-sumvol').textContent === '1,585kg' && sb.querySelector('.k-sumn').textContent === '5', sb && sb.textContent);
  ok('K7-2 帯は「総挙上量」「セット」の2つ（経過時間は出さない）', sb.children.length === 2 && sb.textContent.includes('総挙上量') && sb.textContent.includes('セット') && !sb.textContent.includes('開始'));
  await openPage(w, 0);
  const pgs = R(w).querySelector('.k-expage .k-pginfo .k-pgsum');
  ok('K7-3 ★設計96：種目のページでは紺の帯は隠し、合計は見出しの下の白いカード（.k-pginfo）の中に同じ値', !shown(w, R(w).querySelector('.k-trform > .k-sumbar')) && !!pgs && shown(w, pgs) && pgs.querySelector('.k-pgsumvol').textContent === '1,585kg' && pgs.querySelector('.k-pgsumn').textContent === '5', pgs && pgs.textContent);
  const r2 = inp(w, '2セット目の回数'); r2.focus(); await settle();
  ok('K7-4 ★キーパッドの間は隠す', !shown(w, R(w).querySelector('.k-trform > .k-sumbar')) && !shown(w, R(w).querySelector('.k-expage .k-pginfo')));   // 合計の入ったカードごと畳む
  await press(w, '1', '0');   // 2セット目：重さ空（自重）×10 → セット 6・総挙上量は変わらない
  const w2 = inp(w, '2セット目の重量'); w2.focus(); await settle(); await press(w, '5', '0');   // 50×10 を足す → 2085kg
  await press(w, 'close'); await settle();
  ok('K7-5 ★打つたびに数え直す（2,085kg・6セット・ページのカードの中も）', sb.querySelector('.k-sumvol').textContent === '2,085kg' && sb.querySelector('.k-sumn').textContent === '6' && R(w).querySelector('.k-expage .k-pgsumvol').textContent === '2,085kg' && R(w).querySelector('.k-expage .k-pgsumn').textContent === '6' && shown(w, R(w).querySelector('.k-expage .k-pgsum')), sb.textContent);
}
{
  const { w } = boot({ items: [{ exercise: 'ベンチプレス', sets: [sx(31, 10)] }] });
  await openRec(w);
  ok('K7-6 1,000kg 未満は kg の整数（310kg）', R(w).querySelector('.k-sumvol').textContent === '310kg' && R(w).querySelector('.k-sumn').textContent === '1');
}

// ================= K8 キーパッドの間は入力欄の上から始めた指では消えない・入力欄の外からは消せる（I-TRL2 ①・設計101 で改める。詳しくは liff-karte-set-typing.test.js） =================
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の重量').focus(); await settle();
  await swipeLeft(w, inp(w, '2セット目の重量'), settle);
  ok('K8-1 ★キーパッドが出ている間は入力欄の上から始めた指では消さない', draft(w).items[0].sets.length === 4 && padOpen(w));
  await swipeLeft(w, setRow(R(w), 0, 1).querySelector('.k-setno'), settle);
  ok('K8-2 ★設計101：入力欄の外（番号）から始めればキーパッドの間でも消せる・開いたまま', draft(w).items[0].sets.length === 3 && padOpen(w));
}

// ================= K9 セットのメモは ✎ の中・点・お客様に見えますも中・入力中は前回のカードが1行・元に戻すは上 =================
for (const snm of [false, true]) {
  const { w } = boot({ snm });
  await openRec(w); await openPage(w, 2);
  const pen = R(w).querySelector('.k-expage button[aria-label^="1セット目のメモ"]');
  ok('K9-1 ★書いてあっても閉じたまま・✎ に点・読み上げに「メモあり」（' + snm + '）', !!pen && pen.classList.contains('k-hasnote') && pen.getAttribute('aria-label') === '1セット目のメモ（メモあり）' && !R(w).querySelector('.k-expage .k-setnote') && !R(w).querySelector('.k-expage .k-notevis'));
  pen.click(); await settle();
  const note = R(w).querySelector('.k-expage .k-setnote');
  ok('K9-2 ✎ で開く・メモの値・「お客様に見えます」は ✎ の中だけ（' + snm + '）', !!note && note.querySelector('input').value === '架空：ゆっくり下ろす' && (snm ? !!note.querySelector('.k-notevis') : !R(w).querySelector('.k-notevis')));
  R(w).querySelector('.k-expage button[aria-label^="1セット目のメモ"]').click(); await settle();
  ok('K9-3 もう一度で閉じる（メモは消えない）', !R(w).querySelector('.k-expage .k-setnote') && draft(w).items[2].sets[0].note === '架空：ゆっくり下ろす');
}
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  const info = R(w).querySelector('.k-expage .k-pginfo'), mini = R(w).querySelector('.k-expage .k-pgmini');
  ok('K9-4 前提：入力していない間は元のカード（1行は出さない）', shown(w, info) && !shown(w, mini));
  inp(w, '1セット目の重量').focus(); await settle();
  ok('K9-5 ★入力中は1行（部位 ｜ 自己ベスト …・設計94：前回は表の列）・元のカードは隠す', shown(w, mini) && !shown(w, info) && mini.textContent.startsWith('胸 ｜ 自己ベスト') && !mini.textContent.includes('前回'), mini.textContent);
  mini.click(); await settle();
  ok('K9-6 1行を押すと元のカードを開く・フォーカスはそのまま', shown(w, info) && w.document.activeElement === inp(w, '1セット目の重量') && padOpen(w));
  //   設計96：元に戻すはキーパッドの箱のすぐ上（紺の見出しの下には出さない）。jsdom は大きさを測らないので、箱の位置だけ与える
  await press(w, 'close'); await settle();
  await swipeLeft(w, setRow(R(w), 0, 3), settle);
  const gbr0 = w.HTMLElement.prototype.getBoundingClientRect, IH = w.innerHeight;
  w.HTMLElement.prototype.getBoundingClientRect = function () { return this.classList && this.classList.contains('k-kpdock') ? { top: IH - 300, bottom: IH, height: 300, left: 0, right: 400, width: 400 } : gbr0.call(this); };
  inp(w, '1セット目の重量').focus(); await settle();
  const u = R(w).querySelector('.k-undo');
  ok('K9-7 ★キーパッドの間は「元に戻す」を箱のすぐ上（bottom＝箱の高さ＋4px・top は auto・見出しの下の k-undotop は無い）', !!u && !u.classList.contains('k-undotop') && u.style.bottom === '304px' && u.style.top === 'auto', u && u.getAttribute('style'));
  w.HTMLElement.prototype.getBoundingClientRect = gbr0;
  await press(w, 'close'); await settle();
  ok('K9-8 閉じたら一番下（safe-area の上 8px）', !!R(w).querySelector('.k-undo') && /^calc\(8px \+ env\(safe-area-inset-bottom\)\)$/.test(R(w).querySelector('.k-undo').style.bottom) && R(w).querySelector('.k-undo').style.top === 'auto', R(w).querySelector('.k-undo') && R(w).querySelector('.k-undo').getAttribute('style'));
}

// ================= K10 直す画面も同じ部品（前回の列・帯・キーパッド）・休憩は出ない・自分の回を前回にしない =================
{
  const { w } = boot({ items: null });
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const row = [...R(w).querySelectorAll('.k-dayrow')].find((r) => r.textContent.indexOf('11/24') === 0);
  row.click(); await settle();
  R(w).querySelector('button.k-dayedit').click(); await settle();
  ok('K10-0 前提：直す画面', R(w).textContent.includes('の記録を直す'));
  ok('K10-1 合計の帯（60×10＋60×10＋60×8＝1680kg → 1,680kg・4セット）', !!R(w).querySelector('.k-sumbar') && R(w).querySelector('.k-sumvol').textContent === '1,680kg' && R(w).querySelector('.k-sumn').textContent === '4', R(w).querySelector('.k-sumbar') && R(w).querySelector('.k-sumbar').textContent);
  await openPage(w, 0);
  const cells = [...R(w).querySelectorAll('.k-expage .k-setrow:not(.k-sethead) .k-prevc')].map((x) => x.textContent);
  ok('K10-2 ★前回は直している回（11/24）より前（11/10 の1つ目＝55×10・55×8）', JSON.stringify(cells) === JSON.stringify(['55×10', '55×8', '—']), JSON.stringify(cells));
  inp(w, '1セット目の回数').focus(); await settle();
  ok('K10-3 キーパッドが出る', padOpen(w));
  await press(w, '9', 'next'); await settle();
  ok('K10-4 ★直す画面は休憩を数えない・帯を置かない（I88）', !restBar(w));
}

// ================= K11 端末のキーボードに戻す切り替え =================
{
  const { w } = boot();
  await openRec(w);
  const tg = R(w).querySelector('.k-kptg');
  ok('K11-1 切り替えは記録の画面の上の行に1つ・既定は使わない', !!tg && tg.getAttribute('aria-pressed') === 'false' && tg.textContent === '端末のキーボード：使わない');
  tg.click(); await settle();
  ok('K11-2 押すと端末に覚える', w.localStorage.getItem('karte_kp') === 'device' && tg.getAttribute('aria-pressed') === 'true');
  await openPage(w, 0);
  const wi = inp(w, '1セット目の重量');
  ok('K11-3 ★端末のキーボード＝type=number・inputmode=decimal（data-kp なし）', wi.type === 'number' && wi.inputMode === 'decimal' && !wi.hasAttribute('data-kp'), wi.outerHTML);
  wi.focus(); await settle();
  ok('K11-4 ★キーパッドは出ない', !padOpen(w));
}
{
  const { w } = boot({ kp: 'device' });
  await openRec(w); await openPage(w, 0);
  ok('K11-5 覚えた端末は開き直しても端末のキーボード', inp(w, '1セット目の回数').type === 'number' && inp(w, '1セット目の回数').inputMode === 'numeric');
}

// ================= K12 実キー（iPad の外付けキーボード） =================
{
  //   関門② 中3：スマホでは keydown でキーパッドを隠さない（inputmode=none でも keydown を出す WebView がある）
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  const wi = inp(w, '1セット目の重量'); wi.focus(); await settle();
  wi.dispatchEvent(new w.KeyboardEvent('keydown', { key: '7', bubbles: true, cancelable: true })); await settle();
  ok('K12-6 ★スマホ（768px 未満）は keydown でも隠さない', padOpen(w));
}
{
  const { w } = boot({ wide: true });
  await openRec(w); await openPage(w, 0);
  const wi = inp(w, '1セット目の重量'); wi.focus(); await settle();
  ok('K12-0 前提：キーパッドが出ている', padOpen(w));
  wi.dispatchEvent(new w.KeyboardEvent('keydown', { key: '7', bubbles: true, cancelable: true }));
  wi.value = '7,5x'; wi.dispatchEvent(new w.Event('input', { bubbles: true })); await settle();
  ok('K12-1 ★実キーが来たらキーパッドを隠す', !padOpen(w));
  ok('K12-2 ★打った「,」は「.」・数字以外は落とす', wi.value === '7.5' && draft(w).items[0].sets[0].w === '7.5', wi.value);
  wi.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await settle();
  ok('K12-3 Enter は今どおり次の欄へ', w.document.activeElement === inp(w, '1セット目の回数'));
  ok('K12-4 次の欄へ移っても（同じ入力の続き）実キーの間は出さない', !padOpen(w));
  w.document.activeElement.blur(); await settle(); inp(w, '2セット目の重量').focus(); await settle();
  ok('K12-5 欄から離れてもう一度押したら出す（実キーの印を外す）', padOpen(w));
}

console.log(`${fail ? '❌' : '✅'} 記録の画面の自前のキーパッド・休憩・前回の列・合計の帯（設計93・liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
