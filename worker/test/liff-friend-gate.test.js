// 設計108 友だちの関門（画面・2026-12-15）
//   実行: node worker/test/liff-friend-gate.test.js
//   ★本番の liff/index.html のスクリプトを丸ごと jsdom で走らせる（liff-busy.test.js と同じ作り）。
//     身代わりはサーバーへの通信（api・fetchBoot）と LINE の SDK（getFriendship）だけ。ボタンは click で押す
//   1 既定 off：getFriendship を呼ばず今どおり
//   2 ?fg=1 起動：友だち→ホーム／友だちでない→追加の画面（ホームを出さない）→［追加しました］・画面に戻る（visibilitychange）でホーム
//   3 起動で確かめられない：3回まで聞き直し、3回目で通す
//   4 未登録（登録の画面）も同じ・トレーナーは対象外
//   5 確定の前：友だちでない→送らずに追加の画面→友だちになったら確定の画面へ戻る（自動で送らない）／確かめられない→送る
//   6 サーバーの NOT_FRIEND：確定・登録・まとめて予約で追加の画面へ（照合に流さない・入力を残す）
//   7 代行は対象外
//   8 4言語に文言がある
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const HTML = readFileSync(process.env.LIFF_HTML || join(ROOT, 'liff/index.html'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 20; i++) await tick(); }

const STYLE = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>'));
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.indexOf('<script'));
const S0 = HTML.indexOf('<script>\n') + 9;
const S1 = HTML.indexOf('</script>', S0);
let SRC = HTML.slice(S0, S1);
const API_HEAD = '  function api(params){\n';
const BOOT_HEAD = '  function fetchBoot(){\n';
ok('0-1 本番のスクリプトから api と fetchBoot の入口が1つずつ見つかる', SRC.split(API_HEAD).length === 2 && SRC.split(BOOT_HEAD).length === 2);
SRC = SRC.replace(API_HEAD, '  function api(params){ return window.__api(params); }\n  function __realApi(params){\n')
         .replace(BOOT_HEAD, '  function fetchBoot(){ return window.__boot(); }\n  function __realBoot(){\n');

const HOME = { success: true, verified: true, name: '会員 見本', defaultTrainerId: 'T1', isPair: false, hasNormalRoute: true, home: { type: null } };
const UNREG = { success: true, verified: false };
const TRAINER = { success: true, role: 'trainer', trainerId: 'T1', trainerName: '一郎', isOwner: false };
const NF = { success: false, code: 'NOT_FRIEND', message: '公式LINEの友だち追加（ブロック中の方はブロック解除）をしてから、もう一度お試しください。' };

function boot(opts) {
  const o = opts || {};
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: o.url || 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.sent = []; w.alerts = []; w.fsCalls = 0;
  w.Element.prototype.getClientRects = function () { for (let n = this; n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return []; } return [{}]; };
  w.confirm = () => true;
  w.alert = (m) => { w.alerts.push(String(m)); };
  const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
  try { w.localStorage.setItem('tkw_lang', o.lang || 'ja'); } catch (e) {}
  w.fs = o.fs || (() => Promise.resolve({ friendFlag: true }));   // 差し替えられる getFriendship
  const H = Object.assign({ line_getTrainerReservations: { success: true, reservations: [] } }, o.handlers || {});
  w.__api = (p) => {
    w.sent.push(JSON.parse(JSON.stringify(p)));
    const h = H[p.action];
    if (h === undefined) return Promise.resolve({ success: true });
    return Promise.resolve(JSON.parse(JSON.stringify(typeof h === 'function' ? h(p) : h)));
  };
  w.__boot = () => Promise.resolve(JSON.parse(JSON.stringify(o.bootRes || HOME)));
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'a'.repeat(40), getAppLanguage: () => o.lang || 'ja', getLanguage: () => o.lang || 'ja',
    closeWindow() {}, isInClient: () => true, getFriendship: () => { w.fsCalls++; return w.fs(); } };
  if (o.noFriendship) delete w.liff.getFriendship;
  w.eval(SRC + '\n;window.__g = { state: state, I18N: I18N, show: show };');
  return w;
}
const $ = (w, id) => w.document.getElementById(id);
const vis = (w, id) => { const e = $(w, id); return !!e && !e.hidden; };
const sentOf = (w, a) => w.sent.filter((p) => p.action === a);
const click = (w, id) => $(w, id).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const FG = 'https://reservation.tokowaka-gym.com/liff/?fg=1';
const NOT = () => Promise.resolve({ friendFlag: false });
const YES = () => Promise.resolve({ friendFlag: true });
const REJ = () => Promise.reject(new Error('There is no login bot linked to this channel.'));

// 1 既定 off
{
  const w = boot({ fs: NOT }); await settle();
  ok('1-1 既定 off：getFriendship を呼ばずにホーム', w.fsCalls === 0 && vis(w, 's-home') && !vis(w, 's-friend'));
}
// 2 起動
{
  const w = boot({ url: FG, fs: YES }); await settle();
  ok('2-1 ?fg=1・友だち → ホーム', w.fsCalls === 1 && vis(w, 's-home') && !vis(w, 's-friend'));
}
{
  const w = boot({ url: FG, fs: NOT }); await settle();
  ok('2-2 ?fg=1・友だちでない → 追加の画面（ホームは出さない）', vis(w, 's-friend') && !vis(w, 's-home') && $(w, 'fgUnknown').hidden);
  ok('2-3 追加のボタンは公式LINE（lin.ee）', $(w, 'fgAddBtn').getAttribute('href') === 'https://lin.ee/U8oLJPT');
  click(w, 'fgRecheckBtn'); await settle();
  ok('2-4 まだ友だちでない →［追加しました］でも追加の画面のまま', vis(w, 's-friend') && !vis(w, 's-home'));
  w.fs = YES; click(w, 'fgRecheckBtn'); await settle();
  ok('2-5 友だちになった →［追加しました］でホーム', vis(w, 's-home') && !vis(w, 's-friend'));
}
{
  const w = boot({ url: FG, fs: NOT }); await settle();
  w.fs = YES;
  Object.defineProperty(w.document, 'visibilityState', { configurable: true, get: () => 'visible' });
  w.document.dispatchEvent(new w.Event('visibilitychange')); await settle();
  ok('2-6 公式LINEから戻る（visibilitychange）だけで確かめ直してホーム', vis(w, 's-home') && !vis(w, 's-friend'));
}
{
  const w = boot({ url: FG, fs: NOT }); await settle();
  const w2 = boot({ url: 'https://reservation.tokowaka-gym.com/liff/?fg=0', fs: NOT }); await settle();
  ok('2-7 ?fg=0 は外す', w2.fsCalls === 0 && vis(w2, 's-home'));
  ok('2-8 （対照）?fg=1 は止める', vis(w, 's-friend'));
}
// 3 確かめられない
{
  const w = boot({ url: FG, fs: REJ }); await settle();
  ok('3-1 確かめられない1回目 → 追加の画面に「確かめられませんでした」と［もう一度確かめる］', vis(w, 's-friend') && !$(w, 'fgUnknown').hidden && $(w, 'fgRecheckBtn').textContent === 'もう一度確かめる');
  click(w, 'fgRecheckBtn'); await settle();
  ok('3-2 2回目もまだ止める', vis(w, 's-friend') && !vis(w, 's-home'));
  click(w, 'fgRecheckBtn'); await settle();
  ok('3-3 3回目で通す（顧客を永久に止めない）', vis(w, 's-home') && !vis(w, 's-friend'));
}
{
  const w = boot({ url: FG, noFriendship: true }); await settle();
  ok('3-4 getFriendship が無い＝確かめられない側（黙って通さない）', vis(w, 's-friend') && !$(w, 'fgUnknown').hidden);
}
{
  const w = boot({ url: FG, fs: REJ }); await settle();
  w.fs = NOT; click(w, 'fgRecheckBtn'); await settle(); click(w, 'fgRecheckBtn'); await settle(); click(w, 'fgRecheckBtn'); await settle();
  ok('3-5 友だちでない（確かめられた）は何回でも通さない', vis(w, 's-friend') && !vis(w, 's-home') && $(w, 'fgUnknown').hidden);
}
// 4 未登録・トレーナー
{
  const w = boot({ url: FG, fs: NOT, bootRes: UNREG }); await settle();
  ok('4-1 未登録・友だちでない → 追加の画面（登録の画面を出さない）', vis(w, 's-friend') && !vis(w, 's-register'));
  w.fs = YES; click(w, 'fgRecheckBtn'); await settle();
  ok('4-2 友だちになったら登録の画面', vis(w, 's-register'));
}
{
  const w = boot({ url: FG, fs: NOT, bootRes: TRAINER }); await settle();
  ok('4-3 トレーナーは対象外（管理の画面へ）', !vis(w, 's-friend') && sentOf(w, 'line_getTrainerReservations').length === 1);
}
// 5 確定の前
function toConfirm(w) {
  const s = w.__g.state;
  s.optReady = true; s.optError = false; s.confirmBusy = false; s.proxyMode = false; s.changeMode = false; s.transferMode = false; s.useTransfer = false;
  s.trainerId = 'T1'; s.trainerName = '一郎'; s.attendeeCount = 1;
  s.selected = { startISO: '2026-12-20T01:00:00.000Z', date: '12/20(日)', startTime: '10:00', endTime: '11:00' };
  w.__g.show('s-confirm');
}
{
  const w = boot({ url: FG, fs: YES }); await settle();
  toConfirm(w); w.fs = NOT; click(w, 'confirmBtn'); await settle();
  ok('5-1 確定の前に友だちでない → 送らずに追加の画面', sentOf(w, 'line_makeReservationLine').length === 0 && vis(w, 's-friend'));
  w.fs = YES; click(w, 'fgRecheckBtn'); await settle();
  ok('5-2 友だちになったら確定の画面へ戻る（自動で送らない）', vis(w, 's-confirm') && sentOf(w, 'line_makeReservationLine').length === 0);
  click(w, 'confirmBtn'); await settle();
  ok('5-3 押し直すと送る', sentOf(w, 'line_makeReservationLine').length === 1);
}
{
  const w = boot({ url: FG, fs: YES }); await settle();
  toConfirm(w); w.fs = REJ; click(w, 'confirmBtn'); await settle();
  ok('5-4 確定の前に確かめられない → 送る（サーバーの関門に任せる）', sentOf(w, 'line_makeReservationLine').length === 1);
}
{
  let resolve; const w = boot({ url: FG, fs: YES }); await settle();
  toConfirm(w); w.fs = () => new Promise((r) => { resolve = r; });
  click(w, 'confirmBtn'); click(w, 'confirmBtn'); resolve({ friendFlag: true }); await settle();
  ok('5-5 確かめている間の押し直しで二重に送らない', sentOf(w, 'line_makeReservationLine').length === 1, String(sentOf(w, 'line_makeReservationLine').length));
}
{
  const w = boot({ url: FG, fs: YES }); await settle();
  toConfirm(w); w.fs = () => new Promise(() => {});   // 答えが返らない
  click(w, 'confirmBtn'); await settle(); await settle();
  ok('5-6 getFriendship が答えないままでも、時間切れで先へ進む（押せないままにしない）', sentOf(w, 'line_makeReservationLine').length === 1);
}
{
  const w = boot({ url: FG, fs: YES }); await settle();
  toConfirm(w); let painted = 0; w.__g.state._repaint = function () { painted++; };
  w.fs = NOT; click(w, 'confirmBtn'); await settle();
  w.fs = YES; click(w, 'fgRecheckBtn'); await settle();
  ok('5-7 確定の画面へ戻ると、言語切替の描き直しも元の画面のものに戻る', vis(w, 's-confirm') && (w.__g.state._repaint && (w.__g.state._repaint(), painted === 1)));
}
// 6 サーバーの NOT_FRIEND
{
  const w = boot({ url: FG, fs: YES, handlers: { line_makeReservationLine: NF } }); await settle();
  toConfirm(w); const _n0 = w.sent.length; click(w, 'confirmBtn'); await settle();
  const _after = w.sent.slice(_n0).map((p) => p.action);
  ok('6-1 確定でサーバーが NOT_FRIEND → 追加の画面（照合しない・エラー文を出さない）', vis(w, 's-friend') && JSON.stringify(_after) === '["line_makeReservationLine"]' && $(w, 'confirmErr').hidden, JSON.stringify(_after));
  click(w, 'fgRecheckBtn'); await settle();
  ok('6-3 友だちを確かめたら確定の画面へ戻り、ボタンは押せる', vis(w, 's-confirm') && !$(w, 'confirmBtn').disabled);
}
{
  const w = boot({ url: FG, fs: YES, bootRes: UNREG, handlers: { line_selfRegister: NF } }); await settle();
  $(w, 'regName').value = 'テスト 太郎'; $(w, 'regPhone').value = '09000000000'; $(w, 'regEmail').value = 'test@example.com'; $(w, 'regBirthday').value = '1990/01/01'; $(w, 'regGoal').value = 'テスト';
  click(w, 'registerBtn'); await settle();
  ok('6-4 登録でサーバーが NOT_FRIEND → 追加の画面', vis(w, 's-friend') && sentOf(w, 'line_selfRegister').length === 1);
  click(w, 'fgRecheckBtn'); await settle();
  ok('6-5 友だちを確かめたら登録の画面へ・入力は残る', vis(w, 's-register') && $(w, 'regName').value === 'テスト 太郎' && !$(w, 'registerBtn').disabled);
}
{
  const w = boot({ url: FG, fs: YES, bootRes: UNREG }); await settle();
  w.fs = NOT; click(w, 'registerBtn'); await settle();
  ok('6-6 登録の前に友だちでない → 送らない', sentOf(w, 'line_selfRegister').length === 0 && vis(w, 's-friend'));
}
{
  const w = boot({ url: FG, fs: YES, handlers: { line_makeBatchReservation: NF } }); await settle();
  const s = w.__g.state; s.batchMode = true; s.batchSel = { '2026-12-20T01:00:00.000Z': { trainerId: 'T1', startISO: '2026-12-20T01:00:00.000Z' } };
  w.__g.show('s-week'); click(w, 'batchGo'); await settle();
  ok('6-7 まとめて予約でサーバーが NOT_FRIEND → 追加の画面・選んだ枠は残る', vis(w, 's-friend') && Object.keys(s.batchSel).length === 1);
}
// 7 代行
{
  const w = boot({ url: FG, fs: YES }); await settle();
  toConfirm(w); const s = w.__g.state; s.proxyMode = true; s.proxyCustomerId = 'C1'; s.proxyCustomerName = '会員 見本';
  w.fs = NOT; click(w, 'confirmBtn'); await settle();
  ok('7-1 代行は友だちを確かめず送る', sentOf(w, 'line_makeReservationLineProxy').length === 1 && !vis(w, 's-friend'));
}
// 8 4言語
{
  const w = boot(); await settle();
  const keys = ['fg_title', 'fg_body', 'fg_unknown', 'fg_add', 'fg_done', 'fg_retry', 'fg_checking'];
  const miss = [];
  for (const L of ['ja', 'en', 'zh', 'zh-Hant']) for (const k of keys) if (!w.__g.I18N[L][k]) miss.push(L + ':' + k);
  ok('8-1 4言語に文言がある', miss.length === 0, miss.join(','));
  const we = boot({ url: FG, fs: NOT, lang: 'en' }); await settle();
  ok('8-2 英語の画面は英語の見出し', /official LINE/.test($(we, 's-friend').textContent));
}

console.log(`liff-friend-gate: ${pass} 通過 / ${fail} 失敗`);
if (fail) process.exit(1);
