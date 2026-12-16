// 設計84 §23（段1.5 前半）の画面を jsdom で通す検査：最初のページ（renderCustomerList）への合体（モック⑨）・担当会員の画面（モック⑧）・
//   全員タブの店舗の合計・店舗タブの担当ごとの回数・PT の確定配色と大きさ
//   実行: node worker/test/liff-numbers-target.test.js
//   ★本番の liff/index.html からトレーナー画面の描画部分をそのまま取り出し、本番の liff/numbers.js を読み、通信だけ身代わりにする（入口から）
//   ★値は架空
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
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };

const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('<script'));
const A = HTML.indexOf('  function renderTrainerAdmin(res){');
const Z = HTML.indexOf('  function startProxyReservation(');
const REGION = HTML.slice(A, Z);
const SHOW = (HTML.match(/  var SCREENS = \[[^\]]+\];\n[\s\S]*?\n  function show\(id\)\{[\s\S]*?\n  \}\n  \/\/   代行・変更の帯[\s\S]*?\n  function _staffBanner\(id\)\{[\s\S]*?\n  \}\n/) || [])[0] || '';
ok('0 本番の HTML から一覧の描画を取り出せる', A > 0 && Z > A && SHOW.length > 0);

const NOW = Date.UTC(2026, 11, 14, 5, 0);
const CUSTS = [{ customerId: 'C1', name: '会員A' }, { customerId: 'C2', name: '会員B' }, { customerId: 'C3', name: '会員C' }];
const RESV = [{ customerId: 'C1', customerName: '会員A', reservationId: 'R1', dateLabel: '12/20(日) 10:00', startISO: '2026-12-20T01:00:00.000Z' }];
const BASE = { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 32, upcoming: 18, byType: {}, prevSameDay: 29 },
  estimate: { state: 'hidden' }, closed: { state: 'waiting', month: '2026-11' }, members: { state: 'ok', count: 3, plus: 1, minus: 0 } };
const TG = { state: 'ok', month: '2026-12', members: 3, monthly: 2, ticket: 1, paused: 0, freqMissing: 1, checking: 0, noContract: 0,
  target: 12, booked: 7, done: 5, upcoming: 2, unbooked: 5, over: 0, transfer: 0, yen: { target: 24000, booked: 14000, done: 10000, unbooked: 10000 }, yenExcluded: 0,
  rows: [{ customerId: 'C2', kind: 'monthly', state: 'ok', target: 8, booked: 4, done: 3, upcoming: 1, unbooked: 4, over: 0, transfer: 0, unit: 2000 },
    { customerId: 'C1', kind: 'monthly', state: 'ok', target: 4, booked: 3, done: 2, upcoming: 1, unbooked: 1, over: 0, transfer: 0, unit: 2000 },
    { customerId: 'C3', kind: 'ticket', state: 'freq_missing', target: 0, booked: 1, done: 1, upcoming: 0, unbooked: 0, over: 0, transfer: 0, unit: null }] };

function boot(o) {
  const dom = new JSDOM('<!doctype html><html><head></head><body>' + BODY + '</body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' });
  const w = dom.window; const calls = [];
  w.alert = () => {}; w.confirm = () => true;
  w.KarteUI = { openBoard() {}, open() {} };
  w.fetch = (url, opt) => { const b = JSON.parse(opt.body); calls.push(b); return Promise.resolve({ json: () => Promise.resolve(o.reply(b)) }); };
  w.eval(`
    var idToken = 'tok'; var EDGE_URL = 'https://w.example'; var liff = { getIDToken: function(){ return 'tok'; } };
    var state = { trainerId:'T1', trainerName:'一郎', myTrainerId:'T1', _isOwner:${!!o.owner}, _trainerResv:${JSON.stringify(RESV)}, _trainerCustomers:${JSON.stringify(CUSTS)}, proxyMode:false, proxyCustomerName:'', changeMode:false, _fromTrainerAdmin:false };
    var _showGen = 0;
    function api(p){ return Promise.resolve({ success: true }); }
    function dbg(){} function showError(m){ window.lastError = m; }
    function t(k){ return k; }
    function fetchCustomerCard(){} function refreshCustomerHome(id, card){ card.textContent = '今月の残り 5回'; }
    function _buildRecurSection(box){ box.textContent = '固定枠の一覧'; }
    function trainerCancel(){} function startTrainerChange(){} function ownerFreeCancel(){}
    function loadTrainers(){} function loadHome(){} function loadSlots(){}
  ` + SHOW + REGION + `
    window.__t = { renderCustomerList: renderCustomerList };
  `);
  if (o.numbers !== false) w.eval(SRC);
  w.document.body.classList.add('staff');
  return { w, calls, doc: w.document };
}
const listHtml = (doc) => doc.getElementById('tadminList').innerHTML;

// ================================================================ スイッチ off（target が無い）なら一覧は今のまま
{
  const off = boot({ reply: () => BASE });
  off.w.__t.renderCustomerList(); await settle();
  const none = boot({ numbers: false, reply: () => BASE });
  none.w.__t.renderCustomerList(); await settle();
  const e = off.doc.querySelector('[data-num-entry]');
  ok('off：入口は今の1行（済・予約）', e && e.classList.contains('num-entry') && /済\s*32/.test(e.textContent) && !off.doc.querySelector('[data-num="month"]'));
  e.parentNode.removeChild(e);
  ok('off：今の入口の1行を除けば、一覧は数値の部品が無いときと1文字も違わない（並び・行の中身）', listHtml(off.doc) === listHtml(none.doc), listHtml(off.doc).slice(0, 300) + '\n   ' + listHtml(none.doc).slice(0, 300));
  const n503 = boot({ reply: () => ({ success: false, code: 'NUMBERS_OFF' }) });
  n503.w.__t.renderCustomerList(); await settle();
  ok('NUMBERS off（503）：一覧は数値の部品が無いときと同じ', listHtml(n503.doc) === listHtml(none.doc));
}

// ================================================================ on：最初のページに合体（モック⑨）
{
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? { ...BASE, target: TG } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  const box = on.doc.getElementById('tadminList');
  const card = box.querySelector('[data-num="month"]');
  ok('on：一番上に「12月のセッション」のカード', card && box.firstChild === card && /12月のセッション/.test(card.textContent));
  const ub = card.querySelector('[data-num="unbooked"]');
  ok('未予約 N回は注意の色（num-ub）', ub && ub.textContent === '5' && ub.classList.contains('num-ub'));
  ok('あるべき・予約済み（済・予定）', /あるべき 12 ・ 予約済み 7（済 5 ・ 予定 2）/.test(card.textContent), card.textContent);
  ok('頻度の未記入の人数（ゴールドの札）', /頻度の未記入 1人/.test(card.querySelector('.num-gold').textContent));
  ok('「数値を詳しく ›」が数値の画面を開く（44px）', !!card.querySelector('[data-num-more]') && /\.num-more\{[^}]*min-height:44px/.test(SRC));
  const names = [...box.querySelectorAll('.slist .srow .nm')].map((x) => x.textContent);
  ok('担当のお客様は未予約の多い順（C2 → C1 → C3）', names.slice(0, 3).join('|') === '会員B 様|会員A 様|会員C 様', names.join('|'));
  const info2 = box.querySelector('[data-num-member="C2"]'), info1 = box.querySelector('[data-num-member="C1"]');
  ok('行に未予約・次回・契約・済・予約', info1 && /未予約 1 ・ 次回 12\/20\(日\) 10:00 ・ 月額 ・ 済 2 ・ 予約 1/.test(info1.textContent), info1 && info1.textContent);
  ok('次回の予約が無い会員は「次回なし」を注意の色', info2 && [...info2.querySelectorAll('.num-ub')].some((x) => x.textContent === '次回なし'));
  ok('検索は今どおり効く（並べ替えた行も）', (() => { const s = box.querySelector('input'); s.value = 'B'; s.oninput.call(s); const vis = [...box.querySelector('.slist').querySelectorAll('.srow')].filter((x) => x.style.display !== 'none'); return vis.length === 1 && /会員B/.test(vis[0].textContent); })());
  [...box.querySelectorAll('.slist .srow')][0].click();
  ok('押すと今と同じ顧客の詳細', /会員B 様/.test(on.doc.getElementById('tadminList').textContent) && !on.doc.querySelector('[data-num="month"]'));
  ok('一覧の描画は数値を待たない（n_mine を1回だけ読む）', on.calls.filter((c) => c.action === 'n_mine').length === 1);
}

// ================================================================ 担当会員の画面（モック⑧）
{
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? { ...BASE, target: TG } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('[data-num-more]').click(); await settle();
  const root = on.doc.getElementById('numRoot');
  const tc = root.querySelector('[data-num="target"]');
  ok('自分のタブの一番上に「担当会員の枠」（押せる）', tc && tc.tagName === 'BUTTON' && root.querySelector('.num-wrap').children[2] === tc);
  ok('本人には金額（あるべき・予約済み・未予約）', /あるべき ¥24,000 ・ 予約済み ¥14,000 ・ 未予約 ¥10,000/.test(tc.textContent));
  tc.click(); await settle();
  const sum = on.doc.querySelector('[data-num="members-summary"]'), st = on.doc.querySelector('[data-num="members-stats"]');
  ok('概要：人数・入会・退会・休会・月額／回数券・頻度の未記入', sum && /3人/.test(sum.textContent) && /入会 \+1 ・ 退会 −0 ・ 休会 0/.test(sum.textContent) && /月額 2 ・ 回数券 1 ・ 頻度の未記入 1/.test(sum.textContent), sum && sum.textContent);
  ok('概要：消化率（予約済み÷あるべき）・平均単価・1人あたりの実施', st && st.textContent === '消化率 58% ・ 平均単価 ¥2,000 ・ 1人あたりの実施 2.5回', st && st.textContent);
  const list = [...on.doc.querySelectorAll('[data-num="members-list"] .num-mrow')];
  ok('会員ごとの今月は未予約の多い順・名前は一覧の名簿から', list.length === 3 && /会員B 様/.test(list[0].textContent) && /月額 ・ ¥2,000\/回 ・ あるべき 8 ・ 済 3 ・ 予約 1/.test(list[0].textContent), list.map((x) => x.textContent).join(' / '));
  ok('推移の段は出さない（後半）', !/推移/.test(on.doc.getElementById('numRoot').textContent));
  on.doc.querySelector('.num-back').click(); await settle();
  ok('戻るは自分のタブへ', !!on.doc.querySelector('[data-num="target"]') && !on.doc.querySelector('[data-num="members-list"]'));
}

// ================================================================ 店舗タブ（回数だけ）・全員タブの店舗の合計
{
  const STORE = { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 90, upcoming: 40, byType: {} }, members: { state: 'ok', count: 60, plus: 0, minus: 0 },
    target: { state: 'ok', target: 40, booked: 30, unbooked: 10, trainers: [{ trainerId: 't1', name: '<b>甲</b>', target: 12, booked: 7, unbooked: 5, freqMissing: 1, checking: 0 }] } };
  const { w, doc } = boot({ reply: (b) => (b.action === 'n_store' ? STORE : { ...BASE, target: TG }) });
  w.NumbersUI.open('store'); await settle();
  const c = doc.querySelector('[data-num="store-target"]');
  ok('店舗タブ：担当ごとの未予約・予約済み／あるべき・未記入（名前は文字として）', c && /未予約 5/.test(c.textContent) && /予約済み 7／あるべき 12/.test(c.textContent) && /未記入 1/.test(c.textContent) && c.textContent.includes('<b>') && !c.querySelector('b'));
  ok('店舗タブに金額を描かない', !/¥/.test(doc.getElementById('numRoot').textContent));
  const ALL = { success: true, month: '2026-12', now: NOW, trainers: [{ trainerId: 't1', name: '甲', sessions: { state: 'ok', done: 1, upcoming: 2 }, target: { state: 'ok', target: 12, unbooked: 5, yen: { unbooked: 10000 } } }], reconcile: [],
    store: { sessions: { state: 'ok', done: 90, upcoming: 40 }, members: { state: 'ok', count: 60 }, estimate: { state: 'ok', amount: 900000, unresolved: 2 }, closed: { state: 'ok', month: '2026-11', amount: 800000 }, target: { ...TG, rows: undefined } } };
  const o = boot({ owner: true, reply: (b) => (b.action === 'n_all' ? ALL : { ...BASE, target: TG }) });
  o.w.NumbersUI.open('all'); await settle();
  const st = o.doc.querySelector('[data-num="store-total"]');
  ok('全員タブの一番上に店舗の合計（件数・見込み・確定・会員・あるべき）', st && o.doc.querySelector('[data-num="all"]') && (st.compareDocumentPosition(o.doc.querySelector('[data-num="all"]')) & o.w.Node.DOCUMENT_POSITION_FOLLOWING)
    && /見込み 〜¥900,000（確認中 2件は含まず） ・ 11月 確定 ✓¥800,000 ・ 会員 60/.test(st.textContent) && /あるべき 12/.test(st.textContent), st && st.textContent);
  ok('全員の行に未予約／あるべき・未予約の金額', /未予約 5／あるべき 12 ¥10,000/.test(o.doc.querySelector('[data-num="tr-target"]').textContent));
  const ALL0 = { ...ALL, store: { sessions: ALL.store.sessions, members: ALL.store.members } };
  const o0 = boot({ owner: true, reply: (b) => (b.action === 'n_all' ? ALL0 : BASE) });
  o0.w.NumbersUI.open('all'); await settle();
  ok('target が無い（off）なら店舗の合計のカードを出さない', !o0.doc.querySelector('[data-num="store-total"]'));
}

// ================================================================ PT の確定配色と大きさ
{
  const css = (SRC.match(/var css = \[([\s\S]*?)\]\.join/) || [])[1] || '';
  ok('黄色系（#d9a400・#fff1cc・#fffaf0・#6b4e00）を使わない', !/#d9a400|#fff1cc|#fffaf0|#6b4e00/i.test(SRC));
  const sizes = [...css.matchAll(/font-size:(\d+)px/g)].map((m) => Number(m[1]));
  ok('字の大きさは 12・14・16・17・24 だけ（40px・28px をやめた）', sizes.length > 0 && sizes.every((n) => [12, 14, 16, 17, 24].includes(n)), sizes.join(','));
  ok('主の数字は 24px の太字', /\.num-big\{font-size:24px;font-weight:700/.test(css) && /\.num-amt\{font-size:24px;font-weight:700/.test(css));
  const bold = [...css.matchAll(/([^'{}]+)\{[^}]*font-weight:700/g)].map((m) => m[1].trim());
  ok('太字は主の数字と名前だけ', bold.every((s) => /num-big|num-amt|\.nm/.test(s)), bold.join(' | '));
  const colors = [...new Set([...css.matchAll(/#[0-9a-f]{3,6}\b/gi)].map((m) => m[0].toLowerCase()))];
  const PT = ['#fafbfc', '#fff', '#dde3ea', '#e7ebf0', '#1c2321', '#5b6661', '#243b66', '#3f5b8f', '#edf2fb', '#f3ecdc', '#6b5427', '#fff0ea', '#bb4630', '#8692a6'];
  ok('色は PT の確定の値だけ', colors.every((c) => PT.includes(c)), colors.filter((c) => !PT.includes(c)).join(','));
  ok('押す場所は 44px 以上（入口・戻る・タブ・詳しく・?）', /\.num-entry\{[^}]*min-height:48px/.test(css) && /\.num-back\{[^}]*min-height:44px/.test(css) && /\.num-tab\{[^}]*min-height:44px/.test(css) && /\.num-q\{[^}]*min-height:44px/.test(css));
}
ok('index.html：一覧の後に NumbersUI.rows を呼ぶ・numbers.js の版を上げた', /if \(window\.NumbersUI && NumbersUI\.rows\) NumbersUI\.rows\(_cards, custList,/.test(HTML) && /numbers\.js\?v=2026-12-17a/.test(HTML) && /NUMBERS_BUILD = '2026-12-17a'/.test(SRC));
console.log(`liff-numbers-target: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
