// 設計81 記録の画面を「一覧 ⇄ 種目のページ」にする＋ちょい見せ：本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open）から通して値で確かめる・2026-12-04
//   実行: node worker/test/liff-karte-expage.test.js
//   ★身代わりは fetch（Worker）・LINE の SDK・matchMedia だけ。名前・ID はすべて架空。jsdom は本物の指・動き・CSS の :has を再現しない＝実機の確認は別に要る
//   ★本番の初期状態から通す：名簿（state._allTrainers）を置かない起動も通す（2026-12-04 名簿の未読で「トレーナー」になった落とし穴と同じ形を避ける）

// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { swipeLeft, setRow, exRow } from './_swipe.mjs';
import { openAdd, setCont, addByName, done as addDone, addSheet } from './_addex.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC0 = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');
//   ちょい見せの待ち（1秒）と動き（0.35/0.30/0.35秒）を短くして通す（本番の値は H0 で確かめる）
const HINT_RE = /^  var HINT_MAX = 3, HINT_DELAY_MS = 1000, HINT_DIST = 1 \/ 3, HINT_SP = \[350, 300, 350\];/m;
const SRC = SRC0.replace(HINT_RE, '  var HINT_MAX = 3, HINT_DELAY_MS = 150, HINT_DIST = 1 / 3, HINT_SP = [40, 40, 40];').replace(/^  var UNDO_MS = 5000;/m, '  var UNDO_MS = 300;');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const NAME = '甲野一郎';   // 架空
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

const S1 = () => ({ session_id: 'S1', session_date: '2026-11-20', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'スクワット', doneOnly: false }],
  sets: [
    { session_id: 'S1', exercise: 'ベンチプレス', set_no: 1, weight_kg: 55, reps: 10, note: null, ord: 1, assist_reps: null, forced: false, drops: [] },
    { session_id: 'S1', exercise: 'ベンチプレス', set_no: 2, weight_kg: 65, reps: 6, note: null, ord: 1, assist_reps: null, forced: false, drops: [] },
    { session_id: 'S1', exercise: 'スクワット', set_no: 1, weight_kg: 60, reps: 8, note: null, ord: 2, assist_reps: null, forced: false, drops: [] },
    { session_id: 'S1', exercise: 'スクワット', set_no: 2, weight_kg: 60, reps: 6, note: null, ord: 2, assist_reps: null, forced: false, drops: [] }] });

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.__KARTE_REST_UI = true;
  const sent = [];
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = o.roster === false ? { trainerId: 'T1', _isOwner: false } : { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirms = []; w.confirm = (m) => { w.confirms.push(String(m)); return true; };
  w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  const mq = { wide: !!o.wide, reduce: !!o.reduce };
  w.matchMedia = (q) => ({ matches: /min-width:768px/.test(q) ? mq.wide : (/reduce/.test(q) ? mq.reduce : false), media: q, addEventListener() {}, removeEventListener() {} });
  w.cfg = { sessions: [S1()] };
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body);
    let r;
    if (body.action === 'k_training' && body.sessionId) { const x = w.cfg.sessions.find((s) => s.session_id === body.sessionId); r = { success: true, karteSchema: 33, trace: x ? 'live' : 'deleted', extra: x || null, trainingEdit: true }; }
    else if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: false, sessions: w.cfg.sessions, best: [], exNote: true, trainingEdit: true };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: NAME, trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else if (body.action === 'k_editTraining') r = { success: true, sessionId: 'N' + sent.length, rev: 2, replaced: body.sessionId };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  return { w, sent, mq };
}
const R = (w) => w.document.getElementById('karteRoot');
const DKEY = 'karte_tr_draft_v1:T1:C1', EKEY = 'karte_tr_edit_v1:T1:C1';
const draft = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
const st = (w0, r0) => ({ w: String(w0), r: String(r0) });
const ITEMS = () => [
  { exercise: 'ベンチプレス', sets: [st(60, 10), st(60, 10), st(62.5, 8)] },
  { exercise: 'スクワット', sets: [st(80, 10)] },
  { exercise: 'ラットプルダウン', sets: [st(45, 12), st(45, 10)] }];
function seed(w, extra) { w.localStorage.setItem(DKEY, JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, reqId: 'kreq1', pending: null, at: Date.now(), openEi: 0, items: ITEMS(), memo: '', member: null }, extra || {}))); }
async function openRecord(w) { w.KarteUI.open('C1', NAME, 'training'); await settle(); const b = [...R(w).querySelectorAll('button')].find((x) => /^(記録の入力（途中）を開く|＋ 今日の記録)/.test(x.textContent)); if (b && !R(w).classList.contains('k-entry')) { b.click(); await settle(); } }
const cards = (w) => [...R(w).querySelectorAll('.k-trform button.k-excard')];
const onPage = (w) => !!R(w).querySelector('.k-trform.k-pgmode .k-expage .k-pghead');
const pgName = (w) => (R(w).querySelector('.k-expage .k-pgname') || {}).textContent;
const pgNo = (w) => (R(w).querySelector('.k-expage .k-pgno') || {}).textContent;
const pageEl = (w) => R(w).querySelector('.k-expage');
const reads = (sent) => sent.filter((b) => b.action === 'k_training' && !b.sessionId && !b.before).length;
const undoEl = (w) => R(w).querySelector('.k-undo');
function pe(w, el0, type, x, y) { const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }); Object.defineProperty(ev, 'pointerId', { value: 9 }); el0.dispatchEvent(ev); return ev; }
const POP = 30;   // history.back の popstate が届くまで

// ================= H0 本番の値 =================
ok('H0 本番の値：ちょい見せ 3回・1秒・幅の1/3・0.35/0.30/0.35秒（検査は短くして通す）', HINT_RE.test(SRC0) && SRC !== SRC0);
ok('H0 本番の値：鍵は別（trSwipeHint.v1・trSetSwipeHint.v1）・ページの出入り 250ms・端から 1/3', /var HINT_KEYS = \{ row: 'trSwipeHint\.v1', set: 'trSetSwipeHint\.v1' \};/.test(SRC0) && /var PG_NAV_MS = 250, PG_NAV_EASE = 'cubic-bezier\(\.2,\.8,\.2,1\)', PG_EDGE_BACK = 1 \/ 3,/.test(SRC0));

// ================= P1・P2・P3 一覧 → 種目のページ（名簿なし＝本番の初期状態からも） =================
for (const roster of [true, false]) {
  const tag = roster ? '' : '（名簿なし）';
  const { w, sent } = boot({ roster });
  seed(w);
  await openRecord(w);
  ok('P1 ★開き直したら一覧（下書きの openEi が 0 でも）・アコーディオンは無い' + tag, !onPage(w) && cards(w).length === 3 && !R(w).querySelector('.k-excol,.k-exhead,.k-exrest') && !R(w).querySelector('.k-trform input[aria-label$="重量"]'));
  ok('P1 ★カードの文：「3セット 60kg × 10・10・62.5kg × 8」・部位・›' + tag, cards(w)[0].querySelector('.k-setline').textContent === '3セット60kg × 10・10・62.5kg × 8' && cards(w)[0].querySelector('.k-setcnt').textContent === '3セット' && !!cards(w)[0].querySelector('.k-tag') && cards(w)[0].textContent.includes('›'), cards(w)[0].textContent);
  const h0 = w.history.length, r0 = reads(sent);
  cards(w)[1].click();
  ok('P2 ★カードを押すと種目のページ（同じ click の中で描く）：← 一覧・名前・2/3' + tag, onPage(w) && pgName(w) === 'スクワット' && pgNo(w) === '2/3' && R(w).querySelector('.k-expage .k-pgback').textContent === '← 一覧' && draft(w).openEi === 1);
  ok('P2 ★前回・自己ベスト（直近の回の中）・セット（重さ・回数・✎）・＋ セット' + tag, !R(w).querySelector('.k-expage .k-pgprev') && R(w).querySelector('.k-expage .k-prevh').textContent === '前回 11/20' && R(w).querySelector('.k-expage .k-pgbest').textContent === '自己ベスト 60kg × 8（11/20・直近1回の中）' && !!R(w).querySelector('.k-expage input[aria-label="1セット目の重量"]') && !!R(w).querySelector('.k-expage button[aria-label^="1セット目のメモ"]') && !!R(w).querySelector('.k-expage button.k-addset'), R(w).querySelector('.k-expage .k-pgbest') && R(w).querySelector('.k-expage .k-pgbest').textContent);
  ok('P2 前後のボタン：‹ 前の種目（ベンチプレス）・次の種目 ›（ラットプルダウン）' + tag, R(w).querySelector('.k-pgprevbtn').textContent === '‹ 前の種目ベンチプレス' && !R(w).querySelector('.k-pgprevbtn').disabled && R(w).querySelector('.k-pgnextbtn').textContent === '次の種目 ›ラットプルダウン');
  ok('P3 ★開くと履歴を1つ積む（state に ex・同じ記録の画面）・読み直さない' + tag, w.history.length === h0 + 1 && w.history.state.ex === 1 && w.history.state.sub === 'trform' && reads(sent) === r0);
  R(w).scrollTop = 90;
  R(w).querySelector('.k-pgprevbtn').click();
  ok('P5 ★‹ › で移ったページも先頭から（前のページのスクロール位置を持ち越さない）' + tag, R(w).scrollTop === 0, String(R(w).scrollTop));
  ok('P2 ★‹ 前の種目：1/3・1番目は ‹ を押せない' + tag, pgName(w) === 'ベンチプレス' && pgNo(w) === '1/3' && R(w).querySelector('.k-pgprevbtn').disabled === true);
  ok('P3 ★前後の移動は replaceState（履歴は増えない・ex が替わる）' + tag, w.history.length === h0 + 1 && w.history.state.ex === 0);
  R(w).querySelector('.k-pgnextbtn').click(); R(w).querySelector('.k-pgnextbtn').click();
  ok('P2 ★最後の種目は［一覧に戻る］（次の種目は無い）' + tag, pgNo(w) === '3/3' && !R(w).querySelector('.k-pgnextbtn') && R(w).querySelector('.k-pgend').textContent.indexOf('一覧に戻る') === 0);
  R(w).querySelector('.k-pgend').click(); await wait(POP); await settle();
  ok('P4 ★［一覧に戻る］で一覧・履歴も1つ戻る（ex が無い）・確認を出さない・読み直さない' + tag, !onPage(w) && draft(w).openEi === -1 && w.history.state && w.history.state.ex == null && w.history.state.sub === 'trform' && w.confirms.length === 0 && reads(sent) === r0);
}

// ================= P4 戻る（← 一覧・Android の戻る＝popstate・進む・端のスワイプ）・P5 一覧のスクロール =================
{
  const { w, sent } = boot();
  seed(w, { items: ITEMS().concat([{ exercise: 'レッグプレス', sets: [st(100, 10)] }]) });
  await openRecord(w);
  const r0 = reads(sent);
  R(w).scrollTop = 140;
  cards(w)[2].click();
  ok('P5 ページは先頭から（scrollTop 0）', R(w).scrollTop === 0, String(R(w).scrollTop));
  R(w).querySelector('.k-expage .k-pgback').click();
  ok('P5 ★一覧に戻すと、開く前のスクロール位置に戻る', !onPage(w) && R(w).scrollTop === 140, String(R(w).scrollTop));
  await wait(POP); await settle();
  ok('P4 ★［← 一覧］：履歴のページを1つ戻す（ex が無い）・確認なし・読み直さない', w.history.state.ex == null && w.confirms.length === 0 && reads(sent) === r0);
  cards(w)[1].click();
  w.history.back(); await wait(POP); await settle();
  ok('P4 ★端末の戻る（popstate）で一覧・確認を出さない・作り直さない（同じフォーム・読み直さない）', !onPage(w) && draft(w).openEi === -1 && w.confirms.length === 0 && reads(sent) === r0);
  w.history.forward(); await wait(POP); await settle();
  ok('P4 ★進む（popstate）で同じ種目のページ（積まない）', onPage(w) && pgName(w) === 'スクワット' && reads(sent) === r0);
  //   端のスワイプ：左の端 20px から右へ。幅の 1/3（jsdom は幅0＝innerWidth 1024 → 341px）を越えて離すと戻る
  const pg = pageEl(w);
  pe(w, pg, 'pointerdown', 6, 300); pe(w, pg, 'pointermove', 26, 302); pe(w, pg, 'pointermove', 206, 304);
  ok('P4 端から右へ：ページが指に付いて動く', /translateX\(200px\)/.test(pageEl(w).style.transform), pageEl(w).style.transform);
  const tm = new w.Event('touchmove', { bubbles: true, cancelable: true }); pg.dispatchEvent(tm);
  ok('P4 端から追っている間は縦の動き（touchmove）を止める', tm.defaultPrevented === true);
  pe(w, pg, 'pointerup', 206, 304); await settle();
  ok('P4 ★幅の 1/3 の手前で離す＝戻らない（ページは元の位置）', onPage(w) && pageEl(w).style.transform === '');
  pe(w, pg, 'pointerdown', 6, 300); pe(w, pg, 'pointermove', 30, 300); pe(w, pg, 'pointermove', 420, 300); pe(w, pg, 'pointerup', 420, 300);
  await wait(POP); await settle();
  ok('P4 ★幅の 1/3 を越えて離す＝一覧・履歴も戻る', !onPage(w) && w.history.state.ex == null && reads(sent) === r0);
  await wait(400);   // 端から戻した直後 0.35 秒の click は捨てる（離した指の click で開かない）
  cards(w)[0].click();
  pe(w, pageEl(w), 'pointerdown', 40, 300); pe(w, pageEl(w), 'pointermove', 60, 300); pe(w, pageEl(w), 'pointermove', 500, 300); pe(w, pageEl(w), 'pointerup', 500, 300); await settle();
  ok('P4 端（20px）より内側から始めた指では戻らない', onPage(w));
  pe(w, pageEl(w), 'pointerdown', 6, 300); pe(w, pageEl(w), 'pointermove', 8, 340); pe(w, pageEl(w), 'pointermove', 400, 345); pe(w, pageEl(w), 'pointerup', 400, 345); await settle();
  ok('P4 先に縦に動いた指（スクロール）では戻らない', onPage(w));
}

// ================= P6 足したらその種目のページ（同じ click の中で重さに focus）・続けて足したら最初の種目 =================
{
  const { w } = boot();
  seed(w);
  await openRecord(w);
  await openAdd(R(w), settle);
  const sh = addSheet(R(w));
  const big = [...sh.querySelectorAll('button.k-addbig')].find((b) => !['ベンチプレス', 'スクワット', 'ラットプルダウン'].includes(b.getAttribute('data-name')))
    || (sh.querySelector('button.k-addtab[data-tab="chest"]').click(), [...sh.querySelectorAll('button.k-addbig')].find((b) => b.getAttribute('data-name') !== 'ベンチプレス'));
  const nm = big.getAttribute('data-name');
  big.click();
  const act = w.document.activeElement;
  ok('P6 ★足すと、その種目のページ（4/4）', onPage(w) && pgName(w) === nm && pgNo(w) === '4/4' && draft(w).openEi === 3);
  ok('P6 ★同じ click の中で、ページの1セット目の重さに focus', !!act && act.getAttribute('aria-label') === '1セット目の重量' && pageEl(w).contains(act), act && act.outerHTML.slice(0, 80));
  ok('P6 足したら履歴を1つ積む（戻ると一覧）', w.history.state.ex === 3);
  ok('P10 ★足して開いたときはセットのちょい見せを出さない（数えない）', (await wait(400), w.localStorage.getItem('trSetSwipeHint.v1')) === null && !R(w).querySelector('.k-hinting'));
}
{
  const { w } = boot();
  seed(w, { items: [ITEMS()[0]] });
  await openRecord(w);
  await openAdd(R(w), settle);
  await setCont(w, R(w), true, settle);
  await addByName(w, R(w), 'スクワット', settle);
  await addByName(w, R(w), 'ラットプルダウン', settle);
  ok('P6 前提：続けて足す間はシートが開いたまま・一覧の後ろ', !!addSheet(R(w)) && !onPage(w));
  await addDone(R(w), settle);
  ok('P6 ★続けて足したら［完了］で最初に足した種目（スクワット）のページ', onPage(w) && pgName(w) === 'スクワット' && pgNo(w) === '2/3' && w.document.activeElement.getAttribute('aria-label') === '1セット目の重量');
}

// ================= P7 ページでセットを左へ滑らせて消す・元に戻す・最後のセットで一覧へ =================
{
  const { w, sent } = boot();
  seed(w);
  await openRecord(w);
  cards(w)[0].click();
  await swipeLeft(w, setRow(R(w), 0, 0), settle);
  ok('P7 ★ページのセットを左へ＝そのセットが消える・ページのまま', draft(w).items[0].sets.length === 2 && onPage(w) && pgName(w) === 'ベンチプレス' && undoEl(w).textContent.indexOf('ベンチプレスの1セット目を消しました') === 0);
  undoEl(w).querySelector('.k-undogo').click(); await settle();
  ok('P7 元に戻すとページの中に戻る', draft(w).items[0].sets.length === 3 && onPage(w));
  R(w).querySelector('.k-pgnextbtn').click();
  ok('P7 前提：スクワット（1セット）のページ', pgName(w) === 'スクワット');
  await swipeLeft(w, setRow(R(w), 1, 0), settle); await wait(POP); await settle();
  ok('P7 ★最後の1セットを消すと種目ごと消え、一覧へ（履歴のページも戻す）', !onPage(w) && JSON.stringify(draft(w).items.map((x) => x.exercise)) === '["ベンチプレス","ラットプルダウン"]' && w.history.state.ex == null && draft(w).openEi === -1);
  undoEl(w).querySelector('.k-undogo').click(); await settle();
  ok('P7 ★元に戻すと種目ごと戻る・一覧のまま', !onPage(w) && draft(w).items.length === 3 && draft(w).items[1].exercise === 'スクワット');
  //   P8 一覧のカードを左へ＝種目を消す・元に戻す
  await swipeLeft(w, exRow(R(w), 2), settle);
  ok('P8 ★一覧のカードを左へ＝種目が消える', draft(w).items.length === 2 && undoEl(w).textContent.indexOf('ラットプルダウンを外しました') === 0);
  undoEl(w).querySelector('.k-undogo').click(); await settle();
  ok('P8 元に戻す', draft(w).items.length === 3);
  ok('P8 一覧のカードは長押しで並べ替えられる（.k-lprow）・ページの行は並べ替えない', [...R(w).querySelectorAll('.k-trform > div > .k-sw[data-ei]')].every((r) => r.classList.contains('k-lprow')) && (cards(w)[0].click(), !pageEl(w).querySelector('.k-lprow')));
}

// ================= P9 ページの中では画面全体の右→左で進まない =================
{
  const { w } = boot();
  seed(w);
  await openRecord(w);
  let fw = 0, bk = 0; const f0 = w.history.forward.bind(w.history), b0 = w.history.back.bind(w.history);
  w.history.forward = () => { fw++; f0(); }; w.history.back = () => { bk++; b0(); };
  function tswipe(target, x0, dx) {
    const s = new w.Event('touchstart', { bubbles: true }); s.touches = [{ clientX: x0, clientY: 200 }]; target.dispatchEvent(s);
    const e = new w.Event('touchend', { bubbles: true }); e.changedTouches = [{ clientX: x0 + dx, clientY: 200 }]; target.dispatchEvent(e);
  }
  tswipe(R(w).querySelector('.k-trform'), 300, -150);
  ok('P9 一覧では今までどおり右→左＝進む（検査が飾りでない）', fw === 1);
  cards(w)[0].click();
  tswipe(R(w).querySelector('.k-expage .k-pginfo'), 300, -150);
  ok('P9 ★種目のページの中では右→左で進まない・種目も移らない', fw === 1 && pgName(w) === 'ベンチプレス');
  tswipe(R(w).querySelector('.k-expage .k-pginfo'), 300, 150); await wait(POP); await settle();
  ok('P9 ページの中の左→右は戻る＝一覧', bk === 1 && !onPage(w));
}

// ================= P10 ちょい見せ =================
const RK = 'trSwipeHint.v1', SK = 'trSetSwipeHint.v1';
const cnt = (w, k) => w.localStorage.getItem(k);
{
  const { w } = boot();
  seed(w);
  for (let i = 1; i <= 4; i++) {
    await openRecord(w);
    await wait(190);
    const wr = R(w).querySelector('.k-trform > div > .k-sw[data-ei="0"]');
    const fg = wr && wr.querySelector('.k-swfg');
    if (i <= 3) ok('P10 ★一覧の1つ目のカードを幅の 1/3 だけ左へ（' + i + '回目）', !!wr && wr.classList.contains('k-hinting') && /translateX\(-100px\)/.test(fg.style.transform), wr && (wr.className + ' ' + fg.style.transform));
    await wait(160);
    if (i <= 3) ok('P10 動いた後は元に戻る・数える（' + i + '）', !wr.classList.contains('k-hinting') && fg.style.transform === '' && cnt(w, RK) === String(i));
    else ok('P10 ★4回目は出さない（端末ごとに3回まで）', !R(w).querySelector('.k-hinting') && cnt(w, RK) === '3');
    w.KarteUI.close && w.KarteUI.close();
  }
  ok('P10 一覧のちょい見せはセットの数を数えない（鍵が別）', cnt(w, SK) === null);
  await openRecord(w);
  cards(w)[1].click();
  await wait(190);
  const sw = R(w).querySelector('.k-expage .k-setsw');
  ok('P10 ★カードを押して開いたページの1セット目（別の鍵で数える）', !!sw && sw.classList.contains('k-hinting'));
  await wait(160);
  ok('P10 セットのちょい見せは1回分だけ数える', cnt(w, SK) === '1' && cnt(w, RK) === '3');
  R(w).querySelector('.k-pgprevbtn').click(); await wait(400);
  ok('P10 ★同じフォームで2回目に開いたとき（‹ ›）は出さない', cnt(w, SK) === '1');
}
{
  //   1秒以内に操作が始まった＝見せない・数えない
  const { w } = boot();
  seed(w);
  await openRecord(w);
  pe(w, R(w).querySelector('.k-trform'), 'pointerdown', 200, 400); pe(w, R(w).querySelector('.k-trform'), 'pointerup', 200, 400);
  await wait(400);
  ok('P10 ★待っている間に触れたら見せない・数えない', !R(w).querySelector('.k-hinting') && cnt(w, RK) === null);
}
{
  const { w } = boot();
  seed(w);
  await openRecord(w);
  await wait(100);
  R(w).dispatchEvent(new w.Event('scroll'));
  await wait(400);
  ok('P10 待っている間にスクロールしたら見せない', cnt(w, RK) === null);
}
{
  const { w } = boot({ reduce: true });
  seed(w);
  await openRecord(w); await wait(400);
  cards(w)[0].click(); await wait(400);
  ok('P10 ★動きを減らす設定では出さない（行もセットも）', cnt(w, RK) === null && cnt(w, SK) === null && !R(w).querySelector('.k-hinting'));
}
{
  const { w } = boot();
  seed(w);
  const gi = w.Storage.prototype.getItem;
  w.Storage.prototype.getItem = function (k) { if (/^tr(Set)?SwipeHint/.test(k)) throw new Error('blocked'); return gi.call(this, k); };
  await openRecord(w); await wait(400);
  ok('P10 ★localStorage が読めない端末では出さない', !R(w).querySelector('.k-hinting') && !R(w).querySelector('.k-sw[style*="translateX(-"]'));
  w.Storage.prototype.getItem = gi;
  ok('P10 （読めないときは書きもしない）', cnt(w, RK) === null);
}
{
  //   キーパッドが出ている（見える範囲が 120px 以上縮んだ）＝出さない
  const { w } = boot();
  seed(w);
  await openRecord(w);
  const h0 = w.innerHeight;
  Object.defineProperty(w, 'innerHeight', { value: h0 - 300, configurable: true }); w.dispatchEvent(new w.Event('resize')); await wait(30);
  ok('P10 前提：キーパッドが出ている', R(w).classList.contains('k-kb'));
  await wait(400);
  ok('P10 ★キーパッドが出ている間は出さない・数えない', cnt(w, RK) === null && !R(w).querySelector('.k-hinting'));
}
{
  //   動かしている途中に描き直す（休憩タイマーの切り替え＝draw）→ その場で止めて戻す
  const { w } = boot();
  seed(w);
  await openRecord(w);
  await wait(190);
  const wr = R(w).querySelector('.k-hinting');
  ok('P10 前提：動かしている途中', !!wr);
  R(w).querySelector('button.k-rtg').click();
  ok('P10 ★draw の頭で止める（動かしていた行は元に戻る・行は作り直される）', !R(w).querySelector('.k-hinting') && !wr.classList.contains('k-hinting') && wr.querySelector('.k-swfg').style.transform === '');
}

// ================= P11 直す画面（同じ部品）：同じ作り・戻るで凍らない・ちょい見せは同じ数 =================
{
  const { w, sent } = boot();
  w.localStorage.setItem(RK, '2');
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  [...R(w).querySelectorAll('.k-dayrow')].find((r) => r.textContent.indexOf('11/20') === 0).click(); await settle();
  R(w).querySelector('button.k-dayedit').click(); await settle();
  ok('P11 ★直す画面も一覧から（カード2つ）', !onPage(w) && cards(w).length === 2 && R(w).textContent.includes('の記録を直す'));
  await wait(400);
  ok('P11 ★直す画面でも一覧のちょい見せ・記録の画面と同じ数を共有（2→3）', cnt(w, RK) === '3');
  cards(w)[0].click();
  ok('P11 直す画面のページ・履歴は tredit のまま ex', onPage(w) && w.history.state.sub === 'tredit' && w.history.state.ex === 0);
  w.history.back(); await wait(POP); await settle();
  ok('P11 ★戻るで一覧・凍らない（直す画面の購読を外さない）', !onPage(w) && !R(w).querySelector('.k-edfrozen'));
  cards(w)[0].click();
  const ri = R(w).querySelector('.k-expage input[aria-label="1セット目の回数"]'); ri.value = '12'; ri.dispatchEvent(new w.Event('input'));
  const v1 = JSON.parse(w.localStorage.getItem(EKEY)).ver;
  w.dispatchEvent(new w.StorageEvent('storage', { key: EKEY, oldValue: null, newValue: JSON.stringify(Object.assign(JSON.parse(w.localStorage.getItem(EKEY)), { owner: 'X' })) })); await settle();
  ok('P11 ★購読は生きている（ほかのタブが持ち主を取ったら凍結＝外れていない証拠）', !!R(w).querySelector('.k-edfrozen') && v1 > 0 && !R(w).querySelector('.k-trform.k-pgmode'));
}
{
  const { w, sent } = boot();
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  [...R(w).querySelectorAll('.k-dayrow')].find((r) => r.textContent.indexOf('11/20') === 0).click(); await settle();
  R(w).querySelector('button.k-dayedit').click(); await settle();
  cards(w)[1].click(); R(w).querySelector('.k-expage .k-pgback').click(); await wait(POP); await settle();
  cards(w)[1].click();
  const ri = R(w).querySelector('.k-expage input[aria-label="1セット目の回数"]'); ri.value = '9'; ri.dispatchEvent(new w.Event('input'));
  (R(w).querySelector('.k-hsave')).click(); await settle();
  const e = sent.filter((b) => b.action === 'k_editTraining').pop();
  ok('P11 ★ページを行き来した後も直した保存が届く（スクワット 1セット目 9回）', !!e && e.items[1].exercise === 'スクワット' && e.items[1].sets[0].reps === 9, e && JSON.stringify(e.items));
}

// ================= P12 iPad（768px 以上）・スマホの見出し =================
{
  const { w } = boot({ wide: true });
  seed(w);
  await openRecord(w);
  await settle();
  ok('P12 前提：広い画面＝参照の欄（.k-side）と記録のフォーム', !!R(w).querySelector('.k-wrap.k-wide') && !!R(w).querySelector('.k-side') && !!R(w).querySelector('.k-trform'));
  cards(w)[0].click();
  ok('P12 ★ページは右の列（.k-trform）の中・左の参照の欄は残る・上の見出し（保存）も残る', onPage(w) && !!R(w).querySelector('.k-trform > .k-expage') && !!R(w).querySelector('.k-side') && !!R(w).querySelector('.k-wrap.k-wide > .k-entryhead .k-hsave'));
  ok('P12 iPad のページの見出しは sticky にしない（CSS）', /'#karteRoot \.k-wide \.k-pghead\{position:static;/.test(SRC0));
  ok('P12 ★スマホはページの間だけ上の見出しを隠す（CSS・iPad は除く）', SRC0.includes("'#karteRoot:has(.k-trform.k-pgmode) .k-wrap:not(.k-wide)>.k-entryhead{display:none;}'"));
  ok('P12 ページの間はフォームのほかの子を隠す・ページはページの間だけ（CSS）', SRC0.includes("'#karteRoot .k-trform.k-pgmode>:not(.k-expage){display:none !important;}'") && SRC0.includes("'#karteRoot .k-trform:not(.k-pgmode)>.k-expage{display:none;}'"));
}
{
  //   保存の後（完了の画面）はページの印を外す＝完了の文を隠さない
  const { w } = boot({ wide: true });
  seed(w);
  await openRecord(w);
  cards(w)[0].click();
  R(w).querySelector('.k-hsave').click(); await settle();
  ok('P12 ★ページから保存しても完了の画面はページの印（k-pgmode）を持たない', !R(w).querySelector('.k-trform.k-pgmode') && R(w).querySelector('.k-trform').textContent.includes('記録しました'));
  w.history.back(); await wait(POP); await settle();
  ok('P12 保存の後に戻る＝今までどおりの処理（古いフォームの受け口は外れている・例外を出さない）', !!R(w));
}

console.log(`${fail ? '❌' : '✅'} 記録の画面 一覧⇄種目のページ（設計81・liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
