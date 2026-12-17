// トレーナー画面の「戻る」＝一つ前の画面（2026-12-18 オーナー「戻るボタン・戻るスワイプで最初の画面まで一気に戻る」）
//   実行: node worker/test/liff-staff-back.test.js
//   ★入口から：本番の liff/index.html の画面の HTML・画面の切り替え・「戻る」の見張り（pushState／popstate）・トレーナー画面の描画・
//     代行と変更の入口・戻るボタンの動き（toHome・backToTrainer・goHome・_staffBackToDetail）と本番の liff/numbers.js を jsdom で動かし、
//     端末の戻る（history.back → popstate）を起こしてどの画面に移ったかを見る
//     1. お客様の詳細 → 一覧
//     2. 代行：トレーナー選び → お客様の詳細／週の表 → トレーナー選び（顧客一覧まで一気に戻らない）
//     3. 変更：週の表 → お客様の詳細
//     4. 数字の画面（自分・店舗・経営）→ 一覧・経営の担当ごと → 経営・下のタブの切り替えは履歴に積まない
//   ★値は架空（会員A/B）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const SRC = readFileSync(join(ROOT, 'liff/numbers.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms || 30));

const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('<script'));
const pick = (re) => (HTML.match(re) || [])[0] || '';
const SHOW = pick(/  var SCREENS = \[[^\]]+\];\n[\s\S]*?\n  function show\(id\)\{[\s\S]*?\n  \}\n/);
const ON = pick(/  function on\(id, fn\)\{[^\n]*\n/);
const NAV = HTML.slice(HTML.indexOf('  function _confirmInFlight()'), HTML.indexOf('  // ---------------------------------------------------------------- 戻る ここまで'));
const STAFF = HTML.slice(HTML.indexOf('  function renderTrainerAdmin(res){'), HTML.indexOf('  // 残数(home)のHTML'));
const HOME = pick(/  \/\/   トレーナーの代行・変更から一つ前[\s\S]*?\n  function goHome\(\)\{[\s\S]*?\n  \}\n/);
const TOHOME = pick(/  on\('toHome'[^\n]*\n/);
const BACKTR = pick(/  on\('backToTrainer', function\(\)\{[\s\S]*?\n  \}\);\n/);
ok('0 本番の HTML から画面の切り替え・戻る・トレーナー画面・戻るボタンの動きを取り出せる', [SHOW, ON, NAV, STAFF, HOME, TOHOME, BACKTR].every((x) => x.length > 0) && NAV.includes("addEventListener('popstate'"));

const NOW = Date.UTC(2026, 11, 14, 5, 0);
const CUSTS = [{ customerId: 'C1', name: '会員A' }, { customerId: 'C2', name: '会員B' }];
const RESV = [{ customerId: 'C2', customerName: '会員B', reservationId: 'R1', trainerId: 'T1', dateLabel: '12/20(日) 10:00', startISO: '2026-12-20T01:00:00.000Z', freeCancel: true }];
const TG = { state: 'ok', month: '2026-12', members: 2, monthly: 2, ticket: 0, paused: 0, freqMissing: 0, checking: 0, noContract: 0, target: 8, booked: 3, done: 2, upcoming: 1, unbooked: 5, over: 0, transfer: 0,
  yen: { target: 16000, booked: 6000, done: 4000, unbooked: 10000 }, yenExcluded: 0,
  rows: [{ customerId: 'C2', kind: 'monthly', state: 'ok', target: 4, booked: 1, done: 1, upcoming: 0, unbooked: 3, over: 0, transfer: 0, unit: 2000 }] };
const MINE = { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 3, upcoming: 1, byType: {} }, estimate: { state: 'hidden' }, closed: { state: 'waiting', month: '2026-11' }, members: { state: 'ok', count: 2, plus: 0, minus: 0 }, target: TG };
const ALL = { success: true, month: '2026-12', now: NOW, reconcile: [], trainers: [{ trainerId: 't1', name: '甲', sessions: { state: 'ok', done: 1, upcoming: 0 }, target: TG, estimate: { state: 'ok', amount: 1000, unresolved: 0 } }],
  store: { sessions: { state: 'ok', done: 1, upcoming: 0 }, members: { state: 'ok', count: 2 }, estimate: { state: 'ok', amount: 1000, unresolved: 0 }, closed: { state: 'waiting', month: '2026-11' }, target: { ...TG, rows: undefined } } };

async function boot(owner) {
  const dom = new JSDOM('<!doctype html><html><head></head><body>' + BODY + '</body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' });
  const w = dom.window;
  w.Element.prototype.getClientRects = function () { for (let n = this; n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return []; } return [{}]; };
  w.alert = () => {}; w.confirm = () => true;
  w.KarteUI = { openBoard() {}, open() {} };
  w.fetch = (url, opt) => { const b = JSON.parse(opt.body); return Promise.resolve({ json: () => Promise.resolve(b.action === 'n_all' ? ALL : b.action === 'n_mine' ? MINE : { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 1, upcoming: 0, byType: {} }, members: { state: 'ok', count: 2 } }) }); };
  w.eval(`
    var idToken = 'tok'; var EDGE_URL = 'https://w.example'; var liff = { getIDToken: function(){ return 'tok'; } };
    var state = { trainerId:'T1', trainerName:'一郎', myTrainerId:'T1', _adminTrainerId:'T1', _adminTrainerName:'一郎', _isOwner:${!!owner}, _trainerResv:${JSON.stringify(RESV)}, _trainerCustomers:${JSON.stringify(CUSTS)}, proxyMode:false, proxyCustomerName:'', changeMode:false, _fromTrainerAdmin:false };
    var _showGen = 0; var _busyEl = null; var LANG = 'ja';
    function api(p){ return Promise.resolve({ success: true }); }
    function dbg(){} function showError(m){ window.lastError = m; }
    function t(k){ return k; }
    function fetchCustomerCard(){} function refreshCustomerHome(id, card){ card.textContent = '今月の残り 5回'; }
    function _buildRecurSection(box){ box.textContent = '固定枠の一覧'; }
    function loadHome(){ show('s-home'); }
    function _ensureAdminTrainers(fn){ fn(); }
  ` + SHOW + ON + NAV + STAFF + HOME + `
    function loadTrainers(){ show('s-trainer'); }
    function loadSlots(){ show('s-week'); }
    loadTrainerReservations = function(){ renderCustomerList(); };
  ` + TOHOME + BACKTR + `
    window.__t = { state: state, show: show, renderCustomerList: renderCustomerList };
  `);
  w.eval(SRC);
  w.document.body.classList.add('staff');
  w.__t.renderCustomerList(); await wait();
  return w;
}
const cur = (w) => [...w.document.querySelectorAll('.screen')].find((s) => !s.hidden)?.id;
const box = (w) => w.document.getElementById('tadminList');
const isList = (w) => cur(w) === 's-tadmin' && !w.document.getElementById('s-tadmin').classList.contains('sub') && !!box(w).querySelector('.slist');
const isDetail = (w, nm) => cur(w) === 's-tadmin' && w.document.getElementById('s-tadmin').classList.contains('sub') && box(w).textContent.includes(nm + ' 様');
const btnT = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
const tap = (w) => { const ev = new w.Event('touchend', { bubbles: true }); ev.changedTouches = [{ clientX: 5, clientY: 5 }]; w.document.body.dispatchEvent(ev); };
async function back(w) { tap(w); w.history.back(); await wait(60); }
const rowOf = (w, nm) => [...box(w).querySelectorAll('.slist .srow')].find((x) => x.textContent.includes(nm));

// ================================================================ 1. お客様の詳細 → 一覧
{
  const w = await boot(false);
  rowOf(w, '会員B').click(); await wait();
  ok('1-0 一覧から会員B の詳細へ', isDetail(w, '会員B'));
  await back(w);
  ok('1-1 詳細で戻る → 一覧（一つ前）', isList(w), cur(w));
}

// ================================================================ 2. 代行：トレーナー選び → お客様の詳細／週の表 → トレーナー選び
{
  const w = await boot(false);
  rowOf(w, '会員B').click(); await wait();
  btnT(box(w), '＋ 予約を代行').click(); await wait();
  ok('2-0 代行を押すとトレーナー選び', cur(w) === 's-trainer');
  await back(w);
  ok('2-1 トレーナー選びで戻る → 会員B の詳細（顧客一覧まで一気に戻らない）', isDetail(w, '会員B') && !w.__t.state.proxyMode, cur(w) + ' ' + box(w).textContent.slice(0, 60));
  btnT(box(w), '＋ 予約を代行').click(); await wait();
  w.__t.state._weekFrom = 'list'; w.__t.show('s-week'); await wait();   // トレーナーを選んだ（本番：_weekFrom='list' で loadSlots）
  await back(w);
  ok('2-2 週の表で戻る → トレーナー選び（代行は続いたまま）', cur(w) === 's-trainer' && w.__t.state.proxyMode === true, cur(w));
  await back(w);
  ok('2-3 もう一度戻る → 会員B の詳細', isDetail(w, '会員B'));
  await back(w);
  ok('2-4 もう一度戻る → 一覧', isList(w));
}

// ================================================================ 3. 変更：週の表 → お客様の詳細
{
  const w = await boot(false);
  rowOf(w, '会員B').click(); await wait();
  btnT(box(w), '時間を変更').click(); await wait();
  ok('3-0 時間を変更 → 週の表', cur(w) === 's-week' && w.__t.state.changeMode === true);
  await back(w);
  ok('3-1 週の表で戻る → 会員B の詳細（顧客一覧まで一気に戻らない）', isDetail(w, '会員B') && !w.__t.state.changeMode && !w.__t.state._fromTrainerAdmin, cur(w));
}

// ================================================================ 4. 数字の画面・下のタブ
{
  const w = await boot(true);
  tap(w); await wait();   // 見張りの1段（今と同じ：触ると1段だけ積む）
  const hl = w.history.length;
  w.document.querySelector('#numTabs [data-num-tab="mine"]').click(); await wait();
  w.document.querySelector('#numTabs [data-num-tab="store"]').click(); await wait();
  w.document.querySelector('#numTabs [data-num-tab="all"]').click(); await wait();
  ok('4-0 下のタブの切り替えは履歴に積まない', w.history.length === hl && !!w.document.getElementById('numRoot'));
  w.document.querySelector('[data-num="all"] .num-trow').click(); await wait();
  ok('4-1 経営 → 担当ごと（その人の自分タブと同じ中身）', !!w.document.querySelector('#numRoot [data-num="members-list"]'));
  await back(w);
  ok('4-2 担当ごとで戻る → 経営', !!w.document.querySelector('#numRoot [data-num="store-reward"]'));
  await back(w);
  ok('4-3 経営で戻る → 一覧（タブを行き来しても一つ前の画面＝一覧）', !w.document.getElementById('numRoot') && isList(w));
  w.document.querySelector('#numTabs [data-num-tab="mine"]').click(); await wait();
  await back(w);
  ok('4-4 自分で戻る → 一覧', !w.document.getElementById('numRoot') && isList(w));
  await back(w);
  ok('4-5 一覧で戻る → 一覧のまま（今と同じ：最初の画面は留まる）', isList(w));
}
console.log(`liff-staff-back: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
