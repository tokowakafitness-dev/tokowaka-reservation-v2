// 設計93 不具合（2026-12-08 オーナーの実機）：キーパッドの［次へ］で次の欄へ移らない。入口（KarteUI.open → 記録の画面 → 種目のページ → 欄 → キー）から通して値で確かめる
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open → 記録の画面 → カード → 種目のページ → 欄 → キー）から通して値で確かめる
//   実行: node worker/test/liff-karte-kp-next.test.js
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

const act = (w) => w.document.activeElement;
const lab = (w) => { const a = act(w); return a && a.getAttribute ? (a.getAttribute('aria-label') || a.tagName) : String(a); };
//   本物の端末のタップに近い順（pointerdown → mousedown → mouseup → click）。mousedown を止めていなければボタンへフォーカスが移る
async function tap(w, k) {
  const b = key(w, k);
  b.dispatchEvent(new w.Event('pointerdown', { bubbles: true, cancelable: true }));
  const md = new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }); b.dispatchEvent(md);
  if (!md.defaultPrevented) b.focus();
  b.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
  b.click(); await settle();
}
//   本物の端末と同じく、隠れている欄・外れた欄へは focus しない（jsdom は素通りする）
function realFocus(w) {
  const orig = w.HTMLElement.prototype.focus;
  w.HTMLElement.prototype.focus = function () {
    if (!this.isConnected) return;
    for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (w.getComputedStyle(n).display === 'none') return;
    if (w.__noProgFocus && this.hasAttribute && this.hasAttribute('data-kp')) return;   // 筋②：WebView がプログラムの focus を効かせない
    return orig.apply(this, arguments);
  };
  //   筋②：focusin／focusout が届かない端末（root の受け口より先に止める）
  w.document.addEventListener('focusin', (e) => { if (w.__noFocusIn) e.stopImmediatePropagation(); }, true);
  w.document.addEventListener('focusout', (e) => { if (w.__noFocusOut) e.stopImmediatePropagation(); }, true);
}
const cls = (w, label) => { const x = inp(w, label); return x ? x.classList.contains('k-kpcur') : false; };

// ================= N1 種目のページ：重さ→回数→次のセットの重さ…最後は閉じる（値を変えない／変える） =================
for (const changed of [false, true]) {
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の重量').focus(); await settle();
  const want = ['1セット目の回数', '2セット目の重量', '2セット目の回数', '3セット目の重量', '3セット目の回数', '4セット目の重量', '4セット目の回数'];
  const got = [];
  for (let i = 0; i < want.length; i++) { if (changed) await tap(w, '7'); await tap(w, 'next'); got.push(lab(w)); }
  ok(`N1-${changed ? 'b' : 'a'} ★次へで重さ→回数→次のセットの重さ…（値を${changed ? '変えた' : '変えない'}）・キーパッドは出たまま`, JSON.stringify(got) === JSON.stringify(want) && padOpen(w), JSON.stringify(got));
  if (changed) ok('N1-b2 打った値は各欄に入る（下書き）', draft(w).items[0].sets.every((s) => s.w === '7' || s.w === '62.5') && draft(w).items[0].sets[3].r === '', JSON.stringify(draft(w).items[0].sets));
  if (changed) await tap(w, '7');
  await tap(w, 'next');
  ok(`N1-${changed ? 'b' : 'a'}3 ★最後の欄で次へ＝閉じる`, !padOpen(w) && act(w) !== inp(w, '4セット目の回数'));
}
// ================= N2 別の種目のページ（スクワット・2つ目のベンチプレスのドロップの段）・休憩なし =================
{
  const { w } = boot({ restUi: false }); realFocus(w);
  await openRec(w); await openPage(w, 1);
  inp(w, '1セット目の重量').focus(); await settle();
  await tap(w, '8'); await tap(w, 'next');
  ok('N2-1 ★スクワットのページ：重さで次へ＝同じセットの回数（休憩なし）', act(w) === inp(w, '1セット目の回数') && padOpen(w), lab(w));
  await tap(w, '6'); await tap(w, 'next');
  ok('N2-2 ★回数で次へ＝次のセットの重さ', act(w) === inp(w, '2セット目の重量') && padOpen(w), lab(w));
}
{
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 2);
  R(w).querySelector('.k-expage .k-setpen').click(); await settle();   // ✎ を開く＝ドロップの段が出る
  const dw = inp(w, '1セット目のドロップ1段目の重量');
  ok('N2-3 前提：ドロップの段の欄がある', !!dw);
  inp(w, '1セット目の回数').focus(); await settle(); await tap(w, '9'); await tap(w, 'next');
  ok('N2-4 ★回数（値を変えた・休憩が始まる）で次へ＝ドロップの段の重さ', act(w) === inp(w, '1セット目のドロップ1段目の重量') && padOpen(w), lab(w));
  await tap(w, '1'); await tap(w, '5'); await tap(w, 'next');
  ok('N2-5 ★描き直す欄（ドロップの重さ・change で描き直し）で次へ＝作り直した同じ段の回数', act(w) === inp(w, '1セット目のドロップ1段目の回数') && act(w).isConnected && padOpen(w) && draft(w).items[2].sets[0].drops[0].w === '15', lab(w));
  await tap(w, '8'); await tap(w, 'next');
  ok('N2-6 ★続けて次へ＝ドロップの段の補助', act(w) === inp(w, '1セット目のドロップ1段目の補助') && padOpen(w) && draft(w).items[2].sets[0].drops[0].r === '8', lab(w));
}
// ================= N3 筋②：WebView がプログラムの focus を効かせない＝同じ印で次の欄へ移る（打つ・次へ・閉じるが次の欄に効く） =================
{
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の重量').focus(); await settle();
  w.__noProgFocus = true;
  await tap(w, '7'); await tap(w, 'next');
  ok('N3-1 ★focus が効かなくても次の欄（1セット目の回数）が打つ先になる・印が付く・キーパッドは出たまま', cls(w, '1セット目の回数') && padOpen(w) && draft(w).items[0].sets[0].w === '7', lab(w));
  await tap(w, '9');
  ok('N3-2 ★打った数字は次の欄（回数）に入る・重さはそのまま', inp(w, '1セット目の回数').value === '9' && inp(w, '1セット目の重量').value === '7' && draft(w).items[0].sets[0].r === '9', inp(w, '1セット目の回数').value + '/' + inp(w, '1セット目の重量').value);
  await tap(w, 'next');
  ok('N3-3 ★もう一度次へ＝2セット目の重さ・回数の確定で休憩が始まる（change）', cls(w, '2セット目の重量') && !cls(w, '1セット目の回数') && shown(w, restBar(w)) && restBar(w).getAttribute('data-rest-si') === '0', lab(w));
  await tap(w, '5'); await tap(w, 'close');
  ok('N3-4 ★閉じる＝キーパッドが消え・印も消える・値は入る', !padOpen(w) && !R(w).querySelector('.k-kpcur') && draft(w).items[0].sets[1].w === '5');
}
{
  //   focus が効かないまま別の場所を押した（アンカーの欄が離れた）＝打つ先の欄を確定して閉じる
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の重量').focus(); await settle();
  w.__noProgFocus = true;
  await tap(w, 'next');
  await tap(w, '4');
  w.__noProgFocus = false;
  act(w).blur(); await settle();
  ok('N3-5 ★印の欄（回数）で打った後に外を押す＝確定（休憩が始まる）して閉じる・印は消える・値は下書きに', !padOpen(w) && !R(w).querySelector('.k-kpcur') && draft(w).items[0].sets[0].r === '4' && shown(w, restBar(w)) && restBar(w).getAttribute('data-rest-si') === '0', draft(w).items[0].sets[0].r);
  inp(w, '3セット目の重量').focus(); await settle();
  ok('N3-6 別の欄を押せば今どおり（印なし・キーパッドが出る）', act(w) === inp(w, '3セット目の重量') && padOpen(w) && !R(w).querySelector('.k-kpcur'));
}
{
  //   最後の欄で focus が効かない（blur も来ない端末）＝それでも閉じる
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 0);
  inp(w, '4セット目の重量').focus(); await settle();
  w.__noProgFocus = true;
  await tap(w, 'next'); await tap(w, '3');
  w.__noFocusOut = true;
  await tap(w, 'next');
  ok('N3-7 ★最後の欄（印の欄）で次へ＝閉じる・値は入る', !padOpen(w) && !R(w).querySelector('.k-kpcur') && draft(w).items[0].sets[3].r === '3');
}
// ================= N4 筋②：focusin／focusout が届かない＝次へで打つ先がずれない =================
{
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の重量').focus(); await settle();
  w.__noFocusIn = true; w.__noFocusOut = true;
  await tap(w, '7'); await tap(w, 'next');
  ok('N4-1 ★focusin が来なくても打つ先は次の欄（1セット目の回数）', act(w) === inp(w, '1セット目の回数') && padOpen(w), lab(w));
  await tap(w, '9');
  ok('N4-2 ★打った数字は回数に入る（重さを書き換えない）', inp(w, '1セット目の回数').value === '9' && inp(w, '1セット目の重量').value === '7');
  await tap(w, 'next');
  ok('N4-3 ★次へ＝2セット目の重さ・回数の確定で休憩（focusout が来なくても change）', act(w) === inp(w, '2セット目の重量') && shown(w, restBar(w)), lab(w));
}
{
  //   欄を押したのに focusin が来ない＝打つ先は押した欄（古い欄を書き換えない）
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 0);
  inp(w, '1セット目の重量').focus(); await settle();
  w.__noFocusIn = true; w.__noFocusOut = true;
  inp(w, '3セット目の回数').focus(); await settle();
  await tap(w, '7');
  ok('N4-4 ★focusin が来なくても、打った数字は押した欄（3セット目の回数）に入る・1セット目の重さはそのまま', inp(w, '3セット目の回数').value === '7' && inp(w, '1セット目の重量').value === '62.5', inp(w, '3セット目の回数').value + '/' + inp(w, '1セット目の重量').value);
}
// ================= N5 筋③：一覧に戻った後も残った欄で次へ＝閉じる（別の画面の欄へ飛ばない） =================
{
  const { w } = boot(); realFocus(w);
  await openRec(w); await openPage(w, 0);
  inp(w, '2セット目の重量').focus(); await settle();
  await tap(w, 'next');
  ok('N5-1 前提：同じページの次の欄へ', act(w) === inp(w, '2セット目の回数'));
}

console.log(`${fail ? '❌' : '✅'} 記録の画面のキーパッドの［次へ］（設計93 不具合 2026-12-08）検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);   // 休憩の時計（setInterval）で node が残らないように
