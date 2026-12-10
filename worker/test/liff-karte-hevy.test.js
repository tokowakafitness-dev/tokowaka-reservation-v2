// 設計97（2026-12-10 オーナー決定）：記録の画面を Hevy の寸法と並びに（全部の種目を1枚に縦に並べる・TR_LAYOUT で今の形に戻せる）
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open → 記録の画面）から通して値で確かめる
//   実行: node worker/test/liff-karte-hevy.test.js
//   名前・ID・文はすべて架空

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { pe, swipeLeft } from './_swipe.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail !== undefined ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = () => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const st = (sid, ex, no, w, r, ord) => ({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null, ord });
const S_PREV = () => ({ session_id: 'S1', session_date: '2026-11-24', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }],
  sets: [st('S1', 'ベンチプレス', 1, 60, 10, 1), st('S1', 'ベンチプレス', 2, 60, 8, 1)] });
const ITEMS = () => [{ exercise: 'ベンチプレス', sets: [{ w: '60', r: '10' }, { w: '60', r: '8' }] }, { exercise: 'スクワット', sets: [{ w: '80', r: '5' }] }];

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.idToken = jwt(); w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = o.confirm || (() => true); w.__karteReload = () => {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = () => {}; });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.matchMedia = (q) => ({ matches: /min-width:768px/.test(q) ? !!o.wide : false, media: q, addEventListener() {}, removeEventListener() {} });
  if (o.layout) w.__KARTE_TR_LAYOUT = o.layout;
  const vib = [];
  if (o.noVibrate !== true) Object.defineProperty(w.navigator, 'vibrate', { configurable: true, value: (n) => { vib.push(n); return true; } });
  const sent = [];
  const sessions = [S_PREV()];
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r;
    if (body.action === 'k_training' && body.sessionId) r = { success: true, karteSchema: 33, aiDraft: false, trace: 'live', extra: sessions.find((s) => s.session_id === body.sessionId), trainingEdit: true };
    else if (body.action === 'k_training' && body.before) r = { success: true, karteSchema: 33, aiDraft: false, sessions: [], best: [], more: false, nextCursor: null };
    else if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: false, sessions, best: [], exNote: true, trainingEdit: true };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: '甲野一郎', trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else if (body.action === 'k_addTraining') r = { success: true, sessionId: 'S9', rev: 1, mnoteId: body.member ? 'M9' : undefined };
    else if (body.action === 'k_editTraining') r = { success: true, sessionId: body.sessionId, rev: 2 };
    else if (body.action === 'k_addNote') r = { success: true, noteId: 'N9', rev: 1 };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.eval(SRC);
  if (o.items !== null) w.localStorage.setItem(DKEY, JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: o.date || TODAY, reqId: 'kreq1', memoReqId: 'kmemo1', mReqId: 'kmem1', pending: null, at: Date.now(), openEi: o.openEi != null ? o.openEi : -1, items: o.items || ITEMS(), memo: '', member: null }));
  return { w, sent, vib };
}
const R = (w) => w.document.getElementById('karteRoot');
const F = (w) => R(w).querySelector('.k-trform');
async function openRec(w) {
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const b = [...R(w).querySelectorAll('button')].find((x) => /^(記録の入力（途中）を開く|＋ 今日の記録)/.test(x.textContent));
  if (b && !R(w).querySelector('.k-trform')) { b.click(); await settle(); }
}
const btnT = (w, re) => [...R(w).querySelectorAll('button')].find((b) => re.test(b.textContent));
const before = (a, b) => !!a && !!b && !!(a.compareDocumentPosition(b) & 4);
const px = (v) => parseFloat(v || '0') || 0;
const cs = (w, e) => w.getComputedStyle(e);
const typeIn = (w, e, v) => { e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
//   jsdom は var(--…) を解かない＝入れ物（#karteRoot）の変数から引いて rgb に直す
function col(w, e, prop) {
  let v = String(cs(w, e)[prop] || '').trim();
  const m = /^var\((--[\w-]+)\)$/.exec(v); if (m) v = cs(w, R(w)).getPropertyValue(m[1]).trim();
  const h = /^#([0-9a-f]{6})$/i.exec(v); if (h) { const n = parseInt(h[1], 16); v = 'rgb(' + (n >> 16) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ')'; }
  return v;
}
const surfBg = (w, e) => /var\(--hv-surf\)/.test(cs(w, e).backgroundImage) && cs(w, R(w)).getPropertyValue('--hv-surf').trim() === '#f2f3f5';
const blocks = (w) => [...F(w).querySelectorAll('.k-hvsw[data-ei]')];

// ================= H1 1枚の並び =================
{
  const { w } = boot();
  await openRec(w);
  const f = F(w);
  ok('H1-0 前提：記録の画面・1枚の印', !!f && f.classList.contains('k-hvform') && R(w).classList.contains('k-hv'));
  ok('H1-1 カード（.k-excard）・ページ（.k-pghead）は無い', !f.querySelector('.k-excard') && !R(w).querySelector('.k-pghead'));
  const bs = blocks(w);
  ok('H1-2 種目ごとの包みが2つ（並びは下書きどおり）', bs.length === 2 && bs[0].querySelector('.k-hvname').textContent === 'ベンチプレス' && bs[1].querySelector('.k-hvname').textContent === 'スクワット');
  const sb = f.querySelector('.k-sumbar'), add = f.querySelector('.k-addopen'), foot = f.querySelector('.k-hvfoot'), memo = f.querySelector('.k-memocard');
  const b0 = bs[0], nm = b0.querySelector('.k-hvname'), chips = b0.querySelector('.k-hvchips'), hd = b0.querySelector('.k-hvhd'), r1 = b0.querySelector('.k-hvrow'), addSet = b0.querySelector('.k-hvadd');
  ok('H1-3 ★並び：合計 → 種目名 → チップ → 表の見出し → セット → ＋セット追加 → 次の種目 → ＋種目を足す → ⚙｜入力を破棄 → メモ',
    before(sb, nm) && before(nm, chips) && before(chips, hd) && before(hd, r1) && before(r1, addSet) && before(addSet, bs[1]) && before(bs[1], add) && before(add, foot) && before(foot, memo),
    [sb, nm, chips, hd, r1, addSet, add, foot, memo].map((x) => x ? x.className : 'null').join(' / '));
  ok('H1-4 ⚙ と［入力を破棄］が同じ行（下の行）・⚙ は上の行に無い', !!foot && /⚙ 設定/.test(foot.textContent) && /入力を破棄/.test(foot.textContent) && !f.querySelector('.k-noterow .k-setgear'));
  const { w: w2 } = boot({ openEi: 0 });
  await openRec(w2);
  ok('H1-5 ★下書きの openEi が 0 でも1枚（.k-pgmode が付かない・ページが空）', !F(w2).classList.contains('k-pgmode') && !F(w2).querySelector('.k-expage').children.length && blocks(w2).length === 2);
  ok('H1-6 種目名の右に ⋮（押せる 44px）', !!b0.querySelector('button.k-hvmore') && px(cs(w, b0.querySelector('button.k-hvmore')).minHeight) >= 44 && px(cs(w, b0.querySelector('button.k-hvmore')).minWidth) >= 44);
}

// ================= H2 TR_LAYOUT='pages' で今の形に戻る =================
{
  const { w } = boot({ layout: 'pages' });
  await openRec(w);
  const f = F(w);
  ok('H2-1 ★pages：カードの一覧・1枚の印が無い', f.querySelectorAll('button.k-excard').length === 2 && !f.classList.contains('k-hvform') && !R(w).classList.contains('k-hv') && !f.querySelector('.k-hvsw'));
  f.querySelector('button.k-excard').click(); await settle();
  ok('H2-2 pages：カードを押すと種目のページ（見出し ← 一覧）', !!R(w).querySelector('.k-pghead') && f.classList.contains('k-pgmode'));
  ok('H2-3 pages：上の帯は紺のまま（k-hvhead が付かない）', !R(w).querySelector('.k-entryhead.k-hvhead'));
  ok('H2-4 切り替えは1つの値（既定は single）', /var TR_LAYOUT = 'single';/.test(SRC));
}

// ================= H3 寸法 =================
{
  const { w } = boot();
  await openRec(w);
  const f = F(w), b0 = blocks(w)[0];
  const nm = b0.querySelector('.k-hvname');
  ok('H3-1 種目名 19px・太字・紺の文字', px(cs(w, nm).fontSize) === 19 && cs(w, nm).fontWeight === '700' && col(w, nm, 'color') === 'rgb(55, 82, 126)', cs(w, nm).fontSize + ' ' + cs(w, nm).color);
  const chip = b0.querySelector('.k-hvchip');
  ok('H3-2 チップ：押せる 44・角丸 12・文字 15・灰の面', !!chip && px(cs(w, chip).height) === 44 && px(cs(w, chip).borderRadius) === 12 && px(cs(w, chip).fontSize) === 15 && /'#karteRoot \.k-hvchip\{[^}]*background-image:linear-gradient\(transparent 1\.5px,var\(--hv-surf\)/.test(SRC), chip && cs(w, chip).backgroundImage);
  ok('H3-3 チップ：休憩（⏱ 休憩：60秒）とメモ（✎ メモ）', !!b0.querySelector('select.k-hvrest') && /⏱ 休憩：60秒/.test(b0.querySelector('select.k-hvrest').selectedOptions[0].textContent) && /✎ メモ/.test(b0.querySelector('.k-hvmemo').textContent));
  const hd = b0.querySelector('.k-hvhd');
  ok('H3-4 表の見出し 13 灰：セット・前回 11/24・kg・回数', px(cs(w, hd).fontSize) === 13 && [...hd.children].map((x) => x.textContent).join('|') === 'セット|前回 11/24|kg|回数|', [...hd.children].map((x) => x.textContent).join('|'));
  const row = b0.querySelector('.k-hvrow'), no = row.querySelector('.k-hvno'), pv = row.querySelector('.k-hvprev');
  ok('H3-5 行の間隔 54・列 41/1fr/75/75/44', px(cs(w, row).minHeight) === 54 && /41px .* 75px 75px 44px/.test(cs(w, row).gridTemplateColumns), cs(w, row).gridTemplateColumns);
  ok('H3-6 セット番号 41 の灰の面・17 太字', px(cs(w, no).height) === 41 && col(w, no, 'backgroundColor') === 'rgb(242, 243, 245)' && px(cs(w, no).fontSize) === 17 && cs(w, no).fontWeight === '700');
  ok('H3-7 ★前回は 15 灰「60kg × 10」', pv.textContent === '60kg × 10' && px(cs(w, pv).fontSize) === 15, pv.textContent);
  const ins = row.querySelectorAll('input');
  ok('H3-8 重さ・回数の欄：幅 75・中央 17・押せる高さ 44・見た目は内側の枠（41）', ins.length === 2 && [...ins].every((i) => px(cs(w, i).width) === 75 && cs(w, i).textAlign === 'center' && px(cs(w, i).fontSize) === 17 && px(cs(w, i).height) === 44 && cs(w, i).outlineOffset === '-1.5px'));
  const pen = row.querySelector('button.k-hvpen');
  ok('H3-9 行の右端は ✎（押せる 44・✓ は無い）', !!pen && pen.textContent === '✎' && px(cs(w, pen).height) >= 44 && !/✓/.test(row.textContent));
  const add = b0.querySelector('.k-hvadd');
  ok('H3-10 ＋ セット追加：幅いっぱい・46・灰の面・16', add.textContent === '＋ セット追加' && px(cs(w, add).height) === 46 && col(w, add, 'backgroundColor') === 'rgb(242, 243, 245)' && px(cs(w, add).fontSize) === 16 && cs(w, add).width === '100%');
  const ae = f.querySelector('.k-addopen');
  ok('H3-11 ＋ 種目を足す：46・紺の塗り・白字', px(cs(w, ae).height) === 46 && col(w, ae, 'backgroundColor') === 'rgb(27, 42, 71)' && col(w, ae, 'color') === 'rgb(255, 255, 255)', cs(w, ae).backgroundColor);
  const hh = R(w).querySelector('.k-entryhead');
  ok('H3-12 上の帯は白地・細線・［保存する］だけ紺の塗り', hh.classList.contains('k-hvhead') && col(w, hh, 'backgroundColor') === 'rgb(255, 255, 255)' && /1px/.test(cs(w, hh).borderBottomWidth) && col(w, hh.querySelector('.k-hsave'), 'backgroundColor') === 'rgb(27, 42, 71)');
  const sb = f.querySelector('.k-sumbar');
  ok('H3-13 合計は2列（ボリューム・セット）・ラベル 12・値 16・白地', cs(w, sb).display === 'grid' && col(w, sb, 'backgroundColor') === 'rgb(255, 255, 255)' && [...sb.querySelectorAll('span')].map((x) => x.textContent).join('|') === 'ボリューム|セット' && px(cs(w, sb.querySelector('span')).fontSize) === 12 && px(cs(w, sb.querySelector('b')).fontSize) === 16 && sb.querySelector('b').textContent === '1,480kg', sb.textContent);
  const ft = [...f.querySelectorAll('.k-hvfoot>button')];
  ok('H3-14 ⚙ 設定｜入力を破棄：半分ずつ・46・灰の面・破棄は赤い文字', ft.length === 2 && ft.every((b) => px(cs(w, b).height) === 46 && col(w, b, 'backgroundColor') === 'rgb(242, 243, 245)') && col(w, ft[1], 'color') === 'rgb(200, 70, 58)', ft.map((b) => cs(w, b).backgroundColor + ' ' + cs(w, b).color).join(' / '));
  //   キーパッド
  row.querySelector('input').focus(); await settle();
  const kpk = R(w).querySelector('.k-kp [data-k="1"]'), nx = R(w).querySelector('.k-kp [data-k="next"]'), plus = R(w).querySelector('.k-kp [data-k="plus"]');
  ok('H3-15 キーパッド：4列・キー 52 角丸 12・数字 22・右の列は濃い灰・［次へ］は紺の ✓', R(w).querySelectorAll('.k-kp .k-kpkey').length === 16 && px(cs(w, kpk).minHeight) === 52 && px(cs(w, kpk).borderRadius) === 12 && px(cs(w, kpk).fontSize) === 22 && col(w, plus, 'backgroundColor') === 'rgb(227, 229, 232)' && nx.firstChild.textContent === '✓' && col(w, nx, 'backgroundColor') === 'rgb(27, 42, 71)' && nx.getAttribute('aria-label') === '次の欄へ', nx.firstChild.textContent);
}

// ================= H4 ⋮ のメニュー・滑らせて消す =================
{
  const { w } = boot();
  await openRec(w);
  blocks(w)[0].querySelector('.k-hvmore').click(); await settle();
  const menu = R(w).querySelector('.k-hvmenu');
  ok('H4-1 ⋮：下から出る白い面に 並べ替え・種目を替える・消す（消すは赤）', !!menu && [...menu.children].map((b) => b.textContent).join('|') === '並べ替え|種目を替える|消す' && col(w, menu.querySelector('.k-hvdel'), 'color') === 'rgb(200, 70, 58)' && px(cs(w, menu.children[0]).minHeight) === 64);
  menu.children[0].click(); await settle();
  ok('H4-2 並べ替え：上へ／下へが出る・面は閉じる', !!F(w).querySelector('.k-gripud') && !R(w).querySelector('.k-hvmenu'));
  F(w).querySelector('.k-gripdown').click(); await settle();
  ok('H4-3 下へ：ベンチプレスが2番目に', blocks(w)[1].querySelector('.k-hvname').textContent === 'ベンチプレス');
  blocks(w)[0].querySelector('.k-hvmore').click(); await settle();
  R(w).querySelector('.k-hvmenu').children[1].click(); await settle();
  ok('H4-4 種目を替える：切り替えの面が開く', !!R(w).querySelector('.k-sheetbox[aria-label="種目を切り替える"]'));
  R(w).querySelector('.k-sheetbox[aria-label="種目を切り替える"] .k-sheetx').click(); await settle();
  blocks(w)[0].querySelector('.k-hvmore').click(); await settle();
  R(w).querySelector('.k-hvmenu .k-hvdel').click(); await settle();
  ok('H4-5 消す：種目が1つ減る・元に戻すの帯', blocks(w).length === 1 && !!R(w).querySelector('.k-undo'));
  R(w).querySelector('.k-undogo').click(); await settle();
  ok('H4-6 元に戻す：戻る（同じ位置）', blocks(w).length === 2 && blocks(w)[0].querySelector('.k-hvname').textContent === 'スクワット');
  //   滑らせて消す：セットの行＝セット・＋セット追加の上から＝何もしない・名前から＝種目ごと
  const b1 = blocks(w)[1];
  await swipeLeft(w, b1.querySelector('.k-setsw[data-si="1"] .k-hvno'), settle);
  ok('H4-7 セットの行を左へ：そのセットだけ消える', blocks(w)[1].querySelectorAll('.k-hvrow').length === 1 && blocks(w).length === 2);
  await swipeLeft(w, blocks(w)[1].querySelector('.k-hvadd'), settle);
  ok('H4-8 ★＋セット追加の上から滑らせても種目は消えない（関門①重3）', blocks(w).length === 2);
  await swipeLeft(w, blocks(w)[1].querySelector('.k-hvchip'), settle);
  ok('H4-9 ★チップの上から滑らせても種目は消えない', blocks(w).length === 2);
  await swipeLeft(w, blocks(w)[1].querySelector('.k-hvname'), settle);
  ok('H4-10 種目名から左へ：種目ごと消える', blocks(w).length === 1 && blocks(w)[0].querySelector('.k-hvname').textContent === 'スクワット');
}

// ================= H5 押したときの手応え =================
{
  const { w, vib } = boot();
  await openRec(w);
  const row = blocks(w)[0].querySelector('.k-hvrow');
  row.querySelectorAll('input')[0].focus(); await settle();
  const k5 = R(w).querySelector('.k-kp [data-k="5"]');
  pe(w, k5, 'pointerdown', 10, 10);
  ok('H5-1 押した瞬間に色（k-press）', k5.classList.contains('k-press'));
  k5.click();
  ok('H5-2 ★キーを押すと vibrate(10)', vib.length === 1 && vib[0] === 10, JSON.stringify(vib));
  await wait(160);
  ok('H5-3 色は一瞬（120ms で戻る）', !k5.classList.contains('k-press'));
  R(w).querySelector('.k-kp [data-k="next"]').click();
  ok('H5-4 ✓ でも震える', vib.length === 2);
  R(w).querySelector('.k-kp [data-k="close"]').click(); await settle();
  ok('H5-4b 閉じるでも震える', vib.length === 3);
  blocks(w)[0].querySelector('.k-hvadd').click(); await settle();
  ok('H5-5 ＋ セット追加でも震え・セットが足される', vib.length === 4 && blocks(w)[0].querySelectorAll('.k-hvrow').length === 3);
  F(w).querySelector('.k-setgear').click(); await settle();
  const ht = R(w).querySelector('.k-haptg');
  ok('H5-6 ⚙ に「震え：あり」（既定）', !!ht && ht.textContent === '震え：あり');
  ht.click();
  ok('H5-7 押すと「震え：なし」・端末に覚える', ht.textContent === '震え：なし' && w.localStorage.getItem('karte_haptic') === 'off');
  blocks(w)[0].querySelector('.k-hvadd').click(); await settle();
  ok('H5-8 ★なしのときは震えない（色は出す）', vib.length === 4);
  const { w: w2 } = boot({ noVibrate: true });
  await openRec(w2);
  let threw = null;
  try { blocks(w2)[0].querySelector('.k-hvadd').click(); } catch (e) { threw = e; }
  ok('H5-9 vibrate が無い端末でも投げない', threw === null && blocks(w2)[0].querySelectorAll('.k-hvrow').length === 3);
}

// ================= H6 ★保存の中身は pages（2026-12-09b）と同じ =================
//   liff-karte-quiet Q6 と同じ操作・同じ値（2026-12-08f から変わっていない）
const EXPECT = '[{"action":"k_addTraining","customerId":"C1","sessionDate":"TODAY","items":[{"exercise":"ベンチプレス","sets":[{"weight":60,"reps":10},{"weight":60,"reps":8}]},{"exercise":"スクワット","sets":[{"weight":80,"reps":5}]}],"member":{"message":"架空のお客様へ","todo":["架空の宿題"],"tags":["脚"]}},{"action":"k_addNote","customerId":"C1","sessionDate":"TODAY","tag":"meal","condition":"","body":"架空の社内メモ","nextPlan":""}]';
for (const layout of ['single', 'pages']) {
  const { w, sent } = boot({ layout });
  await openRec(w);
  typeIn(w, R(w).querySelector('textarea[aria-label="社内メモ"]'), '架空の社内メモ');
  btnT(w, /^食事$/).click(); await settle();
  R(w).querySelector('.k-memocard .k-mtab[data-tab="mem"]').click();
  typeIn(w, R(w).querySelector('textarea[aria-label="お客様へ"]'), '架空のお客様へ');
  typeIn(w, R(w).querySelector('input.k-todoin'), '架空の宿題');
  R(w).querySelector('button.k-daytog').click();
  [...R(w).querySelectorAll('.k-daytags button')].find((b) => b.textContent === '脚').click(); await settle();
  btnT(w, /^保存する/).click(); await settle(); await settle();
  const strip = (b) => { const x = JSON.parse(JSON.stringify(b)); delete x.idToken; delete x.reqId; delete x.requestId; delete x.clientReqId; return x; };
  const got = JSON.stringify(sent.filter((b) => b.action === 'k_addTraining' || b.action === 'k_addNote').map(strip)).split(TODAY).join('TODAY');
  ok('H6 ★保存で送る中身が同じ（' + layout + '）', got === EXPECT, got);
}
//   1枚の形で数字を打って保存しても、欄の値がそのまま送られる
{
  const { w, sent } = boot();
  await openRec(w);
  const r2 = blocks(w)[1].querySelector('.k-hvrow');
  typeIn(w, r2.querySelectorAll('input')[0], '82.5'); typeIn(w, r2.querySelectorAll('input')[1], '6');
  btnT(w, /^保存する/).click(); await settle(); await settle();
  const t = sent.find((b) => b.action === 'k_addTraining');
  ok('H6-2 1枚の形で打った値が送られる（スクワット 82.5×6）', !!t && JSON.stringify(t.items[1].sets) === '[{"weight":82.5,"reps":6}]', t && JSON.stringify(t.items));
}

// ================= H7 直す画面 =================
{
  const { w, sent } = boot({ items: null });
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  [...R(w).querySelectorAll('.k-dayrow')].find((r) => r.textContent.indexOf('11/24') === 0).click(); await settle();
  R(w).querySelector('button.k-dayedit').click(); await settle();
  const f = F(w);
  ok('H7-0 前提：直す画面', R(w).textContent.includes('の記録を直す'));
  ok('H7-1 ★直す画面も1枚の並び（包み・⋮・＋セット追加）', !!f && f.classList.contains('k-hvform') && blocks(w).length === 1 && !!blocks(w)[0].querySelector('.k-hvmore') && !!blocks(w)[0].querySelector('.k-hvadd') && !f.querySelector('.k-excard'));
  ok('H7-2 ［入力を破棄］・メモは出さない・⚙ はある', !f.querySelector('.k-trdiscard') && !R(w).querySelector('.k-memocard') && !!f.querySelector('.k-hvfoot .k-setgear'));
  const ins = blocks(w)[0].querySelectorAll('.k-hvrow input');
  typeIn(w, ins[1], '12');
  btnT(w, /^保存する/).click(); await settle(); await settle();
  const e = sent.find((b) => b.action === 'k_editTraining');
  ok('H7-3 保存は k_editTraining（打った値）', !!e && e.items[0].sets[0].reps === 12, e && JSON.stringify(e.items));
}

// ================= H8 次へ：最後のセットの次は次の種目の1セット目 =================
{
  const { w } = boot();
  await openRec(w);
  const last = blocks(w)[0].querySelectorAll('.k-hvrow')[1].querySelectorAll('input')[1];
  last.focus(); await settle();
  R(w).querySelector('.k-kp [data-k="next"]').click(); await settle();
  const a = w.document.activeElement;
  ok('H8 ★ベンチプレスの2セット目の回数 → スクワットの1セット目の重量', !!a && a.getAttribute('aria-label') === '1セット目の重量' && blocks(w)[1].contains(a), a && a.getAttribute('aria-label'));
}

// ================= H9 文言（入力を破棄）・確認 =================
for (const layout of ['single', 'pages']) {
  let asked = '';
  const { w } = boot({ layout, confirm: (m) => { asked = m; return false; } });
  await openRec(w);
  const d = F(w).querySelector('.k-trdiscard');
  ok('H9-1 ［入力を破棄］（' + layout + '）', !!d && d.textContent === '入力を破棄');
  d.click(); await settle();
  ok('H9-2 確認の文も「破棄」（' + layout + '）', /破棄しますか/.test(asked) && !/捨て/.test(asked), asked);
}

// ================= H10 足したらその種目の重さへ（ページを開かない） =================
{
  const { w } = boot();
  await openRec(w);
  F(w).querySelector('.k-addopen').click(); await settle();
  const big = [...R(w).querySelectorAll('.k-addsheet button.k-addbig')].find((b) => /デッドリフト/.test(b.textContent)) || R(w).querySelector('.k-addsheet button.k-addbig');
  const name = big.firstChild.textContent;
  big.click(); await settle();
  const a = w.document.activeElement, bs = blocks(w);
  ok('H10 ★足した種目（3番目）の1セット目の重量に focus・ページは開かない', bs.length === 3 && bs[2].querySelector('.k-hvname').textContent === name && bs[2].contains(a) && a.getAttribute('aria-label') === '1セット目の重量' && !F(w).classList.contains('k-pgmode'), a && a.outerHTML.slice(0, 80));
}

// ================= H12 iPad（768px 以上）：左に参照の欄・右の列が1枚の形 =================
{
  const { w } = boot({ wide: true });
  await openRec(w);
  const f = F(w), box = f && f.parentElement;
  const kids = box ? [...box.children].map((x) => x.className.split(' ')[0]) : [];
  ok('H12 ★iPad：.k-2col の中が 参照の欄 → 入力（1枚の形）', !!box && box.classList.contains('k-2col') && kids[0] === 'k-side' && kids[1] === 'k-trform' && f.classList.contains('k-hvform') && blocks(w).length === 2, JSON.stringify(kids));
}

// ================= H11 版の印 =================
{
  const LIFF = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
  ok('H11 版の印 2026-12-10a（KARTE_BUILD・LIFF_BUILD・karte.js?v=）', /var KARTE_BUILD = '2026-12-10a /.test(SRC) && /var LIFF_BUILD = '2026-12-10a /.test(LIFF) && LIFF.includes('karte.js?v=2026-12-10a'));
}

console.log(`${fail ? '❌' : '✅'} 記録の画面を Hevy の寸法と並びに（設計97・liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
