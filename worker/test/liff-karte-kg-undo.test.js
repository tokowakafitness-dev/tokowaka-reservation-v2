// 設計96（2026-12-09 オーナーの実機フィードバック）：総挙上量は kg だけ（千の位にカンマ・t は使わない）・元に戻すは消したときだけ・
//   帯は一番下（キーパッドの上）に細く・種目のページの合計は見出しの下の白いカード
//   本番の liff/karte.js と liff/index.html（会員カルテの _mkEhT）を、入口（KarteUI.open → 記録の画面 → カード → 種目のページ）から通して値で確かめる
//   実行: node worker/test/liff-karte-kg-undo.test.js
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
const LIFF = process.env.LIFF_SRC ? readFileSync(process.env.LIFF_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const px = (v) => parseFloat(v || '0') || 0;
const cs = (w, e) => w.getComputedStyle(e);
const before = (a, b) => !!a && !!b && !!(a.compareDocumentPosition(b) & 4);
const undoEl = (w) => R(w).querySelector('.k-undo');

// ================= G1 書式（本番の関数を取り出す・トレーナー ehT と会員 _mkEhT は同じ答え） =================
{
  const mT = SRC.match(/function ehT\(kg\) \{[^\n]*\}/), mM = LIFF.match(/function _mkEhT\(kg\)\{[^\n]*\}/);
  ok('G1-0 ehT・_mkEhT が本番のファイルにある', !!mT && !!mM);
  const ehT = new Function(mT[0] + '; return ehT;')(), mk = new Function(mM[0] + '; return _mkEhT;')();
  const C = [[5400, '5,400kg'], [484, '484kg'], [1200, '1,200kg'], [999.4, '999kg'], [999.6, '1,000kg'], [15400, '15,400kg'], [123456.7, '123,457kg'], [0.4, '<1kg'], [0, '0kg'], [310, '310kg']];
  C.forEach(([v, want]) => ok('G1 ★' + v + ' → ' + want + '（トレーナー・会員）', ehT(v) === want && mk(v) === want, ehT(v) + ' / ' + mk(v)));
  ok('G1 ★t を使わない（どちらも kg で終わる）', [1000, 5840, 99999].every((v) => /kg$/.test(ehT(v)) && /kg$/.test(mk(v))));
  ok('G1 説明の文から「以上は t」を外した（トレーナー・会員4言語）', !/以上は t|t from 1,000|以t显示|以t顯示/.test(SRC.replace(/var KARTE_BUILD = '[^\n]*/, '')) && !/以上は t|t from 1,000|以t显示|以t顯示/.test(LIFF.replace(/var LIFF_BUILD = '[^\n]*/, '')));
}

// ================= G2 点の上の数字の置き場所（5桁＋kg でも描く幅の中・隣と重ならない・新しい日を残す） =================
{
  const pick = (src, re, name) => { const i = src.search(re); let d = 0, j = src.indexOf('{', i); for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (d === 0) return new Function(src.slice(i, k + 1) + '; return ' + name + ';')(); } } return null; };
  const fT = pick(SRC, /function ehLabPlace\(/, 'ehLabPlace'), fM = pick(LIFF, /function _mkEhLabPlace\(/, '_mkEhLabPlace');
  ok('G2-0 置き場所の関数が本番にある（トレーナー・会員）', !!fT && !!fM);
  const W = (t) => [...t].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 10 : 6.2), 0);
  for (const [nm, f] of [['トレーナー', fT], ['会員', fM]]) {
    const PW = 200, X = (t) => 8 + (PW - 24) * t;   // 0..1
    const pts = [0, 0.15, 0.3, 0.6, 1].map((t, i) => ({ d: 'd' + i, t, lab: (12345 + i).toLocaleString('en-US') + 'kg' }));
    const lab = pts.map((p) => p.d);
    const out = f(pts, lab, X, PW), ks = Object.keys(out).sort();
    ok('G2 ★' + nm + '：印字は描く幅の中（左右とも切れない）', ks.every((d) => { const p = pts.find((q) => q.d === d), w0 = W(p.lab); return out[d] - w0 / 2 >= 0 && out[d] + w0 / 2 <= PW; }), JSON.stringify(out));
    ok('G2 ★' + nm + '：隣どうし重ならない', ks.every((d, i) => i === 0 || (out[ks[i - 1]] + W(pts.find((q) => q.d === ks[i - 1]).lab) / 2) <= out[d] - W(pts.find((q) => q.d === d).lab) / 2), JSON.stringify(out));
    ok('G2 ' + nm + '：一番新しい日は必ず印字・重なる古い日だけ落とす（2つ以上は残る）', out.d4 != null && out.d3 != null && ks.length >= 2 && ks.length < 5, JSON.stringify(out));
    const out2 = f(pts, ['d1', 'd4'], X, PW);
    ok('G2 ' + nm + '：印字する日（lab）に無い日は出さない', Object.keys(out2).sort().join() === 'd1,d4');
  }
}

// ================= G3 合計の帯の値（kg・カンマ）・種目のページは見出しの下の白いカード =================
{
  const { w } = boot({ items: [{ exercise: 'ベンチプレス', sets: [sx(100, 10), sx(100, 10), sx(110, 8)] }, { exercise: 'スクワット', sets: [sx(140, 10)] }] });
  await openRec(w);
  const sb = R(w).querySelector('.k-trform > .k-sumbar');
  ok('G3-1 ★一覧の合計：100×10＋100×10＋110×8＋140×10＝4,280kg・4セット（t でない）', sb.querySelector('.k-sumvol').textContent === '4,280kg' && sb.querySelector('.k-sumn').textContent === '4', sb.textContent);
  await openPage(w, 0);
  const pg = R(w).querySelector('.k-expage'), hd = pg.querySelector('.k-pghead'), info = pg.querySelector('.k-pginfo'), sum = info && info.querySelector('.k-pgsum');
  ok('G3-2 ★紺の塗りの帯（.k-trform > .k-sumbar）は種目のページで見えない', cs(w, sb).display === 'none');
  ok('G3-3 ★一番上は種目名の紺の見出し・合計はその下（白いカード .k-card.k-pginfo の中）', !!sum && before(hd, sum) && info.classList.contains('k-card') && !pg.querySelector('.k-pghead .k-pgsum'));
  ok('G3-4 ★合計は紺の塗りでない（カードは白・文字は濃い色）', cs(w, info).backgroundColor === 'rgb(255, 255, 255)' && cs(w, sum).backgroundColor !== 'rgb(36, 59, 102)' && !/rgb\(255, 255, 255\)/.test(cs(w, sum).color), cs(w, info).backgroundColor + ' ' + cs(w, sum).backgroundColor + ' ' + cs(w, sum).color);
  ok('G3-5 ★中身は一覧と同じ（4,280kg 総挙上量・4 セット）・同じ文字の大きさ（13px／11px）', sum.querySelector('.k-pgsumvol').textContent === '4,280kg' && sum.querySelector('.k-pgsumn').textContent === '4' && sum.textContent === '4,280kg総挙上量4セット' && px(cs(w, sum.querySelector('b')).fontSize) === 13 && px(cs(w, sum.querySelector('span')).fontSize) === 11, sum.textContent);
  const kc = cs(w, R(w).querySelector('.k-pginfo')), ex = (() => { R(w).querySelector('.k-pgback').click(); return null; })();
  await settle();
  const card = R(w).querySelector('.k-trform button.k-excard');
  ok('G3-6 白いカードは一覧の種目のカードと同じ白（同じ枠の色）', cs(w, card).backgroundColor === kc.backgroundColor && cs(w, card).borderTopColor === kc.borderTopColor, cs(w, card).borderTopColor + ' ' + kc.borderTopColor);
}

// ================= G4 元に戻すは消したときだけ・細い帯・押せる高さ44px =================
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  await swipeLeft(w, setRow(R(w), 0, 2), settle);
  const u = undoEl(w);
  ok('G4-1 ★セットを左へ滑らせて消す → 元に戻すが出る', !!u && /セット目を消しました/.test(u.textContent) && draft(w).items[0].sets.length === 3, u && u.textContent);
  ok('G4-2 ★帯は細い（見た目 32px・文字 12px）・［元に戻す］の押せる高さは 44px', px(cs(w, u).height) === 32 && px(cs(w, u.querySelector('.k-undotext')).fontSize) === 12 && px(cs(w, u.querySelector('.k-undogo')).minHeight) >= 44, cs(w, u).height + ' ' + cs(w, u.querySelector('.k-undogo')).minHeight);
  ok('G4-3 ★一番下（top は auto・bottom は下端から）・見出しの下の印（k-undotop）は無い', u.style.top === 'auto' && /safe-area-inset-bottom|px$/.test(u.style.bottom) && !u.classList.contains('k-undotop'), u.getAttribute('style'));
  ok('G4-4 出ている間は下に帯の分の余白（最後の欄も帯の上へ送れる）', R(w).classList.contains('k-undoon') && (px(cs(w, R(w).querySelector('.k-trform')).paddingBottom) >= 40 || /\+ 40px\)$/.test(cs(w, R(w).querySelector('.k-trform')).paddingBottom)), cs(w, R(w).querySelector('.k-trform')).paddingBottom);
  u.querySelector('.k-undogo').click(); await settle();
  ok('G4-5 ★押すと戻る・帯は消え余白も戻る', draft(w).items[0].sets.length === 4 && !undoEl(w) && !R(w).classList.contains('k-undoon'));
}
//   打っている欄が帯に隠れたら、その分だけ画面を送る（jsdom は大きさを測らないので位置だけ与える）
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  await swipeLeft(w, setRow(R(w), 0, 3), settle);
  const IH = w.innerHeight, gbr0 = w.HTMLElement.prototype.getBoundingClientRect, root = R(w);
  let sc = 0; Object.defineProperty(root, 'scrollTop', { get: () => sc, set: (v) => { sc = v; }, configurable: true });
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList && this.classList.contains('k-kpdock')) return { top: IH - 300, bottom: IH, height: 300, left: 0, right: 400, width: 400 };
    if (this.classList && this.classList.contains('k-undo')) { const b = parseFloat(this.style.bottom) || 0; return { top: IH - b - 32, bottom: IH - b, height: 32, left: 0, right: 400, width: 400 }; }
    if (this.getAttribute && this.getAttribute('aria-label') === '1セット目の重量') return { top: IH - 340 - sc, bottom: IH - 300 - sc, height: 40, left: 0, right: 100, width: 100 };
    return gbr0.call(this);
  };
  inp(w, '1セット目の重量').focus(); await settle();
  const u = undoEl(w);
  ok('G4-7 ★キーパッドの間は箱のすぐ上（bottom＝300＋4px）', !!u && u.style.bottom === '304px' && u.style.top === 'auto', u && u.getAttribute('style'));
  ok('G4-8 ★打っている欄が帯に隠れる位置なら、その分だけ画面を送る（入力欄に重ねない）', sc > 0 && (IH - 300 - sc) <= (IH - 304 - 32), String(sc));
  w.HTMLElement.prototype.getBoundingClientRect = gbr0;
}
{
  //   足す（シート）・切り替え（⇄）では出さない
  const { w } = boot();
  await openRec(w);
  R(w).querySelector('button.k-addopen').click(); await settle();
  const big = R(w).querySelector('.k-addsheet button.k-addbig');
  big.click(); await settle();
  ok('G4-9 ★種目を足しても元に戻すの帯は出ない', draft(w).items.length === 4 && !undoEl(w), String(draft(w).items.length));
}
{
  const { w } = boot();
  await openRec(w); await openPage(w, 0);
  R(w).querySelector('.k-expage button.k-swbtn').click(); await settle();
  const sh = R(w).querySelector('.k-sheet'), q = sh.querySelector('input[aria-label="種目を探す"]');
  q.value = 'スクワット'; q.dispatchEvent(new w.Event('input')); await settle();
  const row = [...sh.querySelectorAll('button.k-sugrow')].find((b) => b.textContent.indexOf('スクワット') === 0);
  row.click(); await settle();
  ok('G4-10 ★⇄ で切り替えても元に戻すの帯は出ない', draft(w).items[0].exercise === 'スクワット' && !undoEl(w), draft(w).items[0].exercise);
}
{
  //   種目を左へ滑らせて消す（一覧）→ 出る
  const { w } = boot();
  await openRec(w);
  const { exRow } = await import('./_swipe.mjs');
  await swipeLeft(w, exRow(R(w), 1), settle);
  ok('G4-11 ★種目を左へ滑らせて消す → 元に戻すが出る・押すと戻る', !!undoEl(w) && /外しました|消しました/.test(undoEl(w).textContent) && draft(w).items.length === 2);
  undoEl(w).querySelector('.k-undogo').click(); await settle();
  ok('G4-11 戻る', draft(w).items.length === 3 && draft(w).items[1].exercise === 'スクワット');
}

// ================= G5 版の印 =================
ok('G5 版の印 2026-12-09b が履歴に残る（KARTE_BUILD・LIFF_BUILD。設計97 で 2026-12-10a に進めた）', /var KARTE_BUILD = '[^']*2026-12-09b /.test(SRC) && /var LIFF_BUILD = '[^']*2026-12-09b /.test(LIFF));

console.log(`${fail ? '❌' : '✅'} 総挙上量は kg・元に戻すは消したときだけ・種目のページの合計（設計96・liff） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
