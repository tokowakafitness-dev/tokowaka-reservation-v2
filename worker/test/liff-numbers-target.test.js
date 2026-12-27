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
    window.__t = { renderCustomerList: renderCustomerList, renderCustomerDetail: renderCustomerDetail };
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
  off.w.NumbersUI.sync(); n503.w.NumbersUI.sync(); await settle();
  ok('off（target が無い）・503：下のタブを出さない', !(off.doc.getElementById('numTabs') && !off.doc.getElementById('numTabs').hidden) && !n503.doc.getElementById('numTabs') && !off.doc.body.classList.contains('num-tabs-on'));
}

const navTabs = (doc) => [...doc.querySelectorAll('#numTabs [data-num-tab]')];
const navOn = (doc) => { const n = doc.getElementById('numTabs'); return !!n && !n.hidden; };
const cur = (doc) => { const b = doc.querySelector('#numTabs .mk-tab.on'); return b && b.getAttribute('data-num-tab'); };
const cardsOf = (doc) => [...doc.querySelector('#numRoot .num-wrap').children].map((x) => x.getAttribute('data-num')).filter(Boolean);

// ================================================================ on：お客様（最初のページ）・下のタブ
{
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? { ...BASE, target: TG } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  const box = on.doc.getElementById('tadminList');
  const card = box.querySelector('[data-num="month"]');
  ok('一番上に「12月の未予約（担当会員）」の1枚', card && box.firstChild === card && card.querySelector('.num-h').textContent === '12月の未予約（担当会員）');
  ok('未予約の帯（注意の色・5回）と「予約済み ／ あるべき 7 ／ 12」', card.querySelector('[data-num="unbooked-band"]').classList.contains('ub') && card.querySelector('[data-num="unbooked"]').textContent === '5回' && card.querySelector('[data-num="month-ratio"]').textContent.replace(/\s+/g, '') === '予約済み／あるべき7／12');
  ok('最初のページに棒・実施済み／予約の行・報酬が無い', !card.querySelector('.num-bar') && !card.querySelector('[data-num="done"]') && !card.querySelector('[data-num="upcoming"]') && !/報酬|¥/.test(card.textContent));
  ok('「数字 ›」（44px）', card.querySelector('[data-num-more]').textContent === '数字 ›' && /\.num-more\{[^}]*min-height:44px/.test(SRC));
  const names = [...box.querySelectorAll('.slist .srow .nm')].map((x) => x.textContent);
  ok('担当のお客様は未予約の多い順（C2 → C1 → C3）', names.slice(0, 3).join('|') === '会員B 様|会員A 様|会員C 様', names.join('|'));
  ok('下のタブ（トレーナー）：お客様｜自分｜店舗｜体験・経営は無い', navOn(on.doc) && navTabs(on.doc).map((x) => x.getAttribute('data-num-tab') + ':' + x.textContent).join(',') === 'cust:お客様,mine:自分,store:店舗,trial:体験', navTabs(on.doc).map((x) => x.textContent).join(','));
  ok('下のタブは会員カルテと同じ部品（.mk-tabs／.mk-tab・線のアイコン 24px・56px）', on.doc.getElementById('numTabs').classList.contains('mk-tabs') && navTabs(on.doc).every((x) => x.classList.contains('mk-tab') && x.querySelector('svg[width="24"]') && x.querySelector('.mk-tab-l')) && /\.mk-tab \{ min-height:56px;/.test(HTML));
  ok('一覧ではお客様が選ばれている', cur(on.doc) === 'cust');
  const hl = on.w.history.length;
  on.doc.querySelector('#numTabs [data-num-tab="mine"]').click(); await settle();
  ok('自分を押すと数字の画面・見出し「12月の数字」・上のタブ（.num-tabs）は無い', !!on.doc.getElementById('numRoot') && on.doc.querySelector('.num-head b').textContent === '12月の数字' && !on.doc.querySelector('.num-tabs') && cur(on.doc) === 'mine' && navOn(on.doc));
  on.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  on.doc.querySelector('#numTabs [data-num-tab="cust"]').click(); await settle();
  ok('お客様を押すと一覧に戻る・切り替えは履歴に積まない', !on.doc.getElementById('numRoot') && cur(on.doc) === 'cust' && navOn(on.doc) && on.w.history.length === hl);
  [...box.querySelectorAll('.slist .srow')][0].click(); await settle();
  ok('お客様の詳細に入ると下のタブを隠す', /会員B 様/.test(on.doc.getElementById('tadminList').textContent) && !navOn(on.doc) && !on.doc.body.classList.contains('num-tabs-on'));
  on.w.__t.renderCustomerList(); await settle();
  ok('一覧に戻ると下のタブを出す', navOn(on.doc));
  const kr = on.doc.createElement('div'); kr.id = 'karteRoot'; on.doc.body.appendChild(kr); await settle();
  ok('カルテを開くと隠す', !navOn(on.doc));
  kr.remove(); await settle();
  ok('カルテを閉じると出す', navOn(on.doc));
}

// ================================================================ 自分のタブ：自分の数字の全部（担当会員ごとの今月を統合）
{
  const R = { ...BASE, target: TG, closed: { state: 'ok', month: '2026-11', amount: 380000, closedAt: Date.UTC(2026, 11, 3, 1, 0) } };
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? R : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('[data-num-more]').click(); await settle();
  const root = on.doc.getElementById('numRoot');
  ok('並び：担当会員の契約の枠 → 担当会員ごとの今月 → 報酬 → 担当したセッション', cardsOf(on.doc).join(',') === 'target,members-list,reward,sessions', cardsOf(on.doc).join(','));
  const tc = root.querySelector('[data-num="target"]');
  ok('担当会員の契約の枠（12月）：総数 18px → 棒 → 予約済み（実施済み・これから）→ 未予約の帯 → 札', tc.querySelector('.num-h').textContent === '担当会員の契約の枠（12月）' && tc.querySelector('[data-num="target-total"]').classList.contains('top') && !!tc.querySelector('.num-bar') && !!tc.querySelector('[data-num="unbooked-band"]') && /頻度の未記入 1人/.test(tc.textContent));
  const ml = root.querySelector('[data-num="members-list"]');
  const rows = [...ml.querySelectorAll('[data-num-cust]')];
  ok('担当会員ごとの今月（3人）：未予約の多い順・あるべき・済・これから・次回', ml.querySelector('.num-h').textContent === '担当会員ごとの今月（3人）' && rows.map((x) => x.getAttribute('data-num-cust')).join(',') === 'C2,C1,C3'
    && /未予約 1 ・ あるべき 4 ・ 済 2 ・ これから 1/.test(rows[1].textContent) && /次回 12\/20\(日\) 10:00/.test(rows[1].textContent), rows.map((x) => x.textContent).join(' / '));
  ok('会員の行は押せる（44px）', rows.every((x) => x.tagName === 'BUTTON') && /button\.num-mrow\{[^}]*min-height:44px/.test(SRC));
  ok('担当会員の別の画面は無い（タブにも無い）', !/id: 'members'/.test(SRC) && !/show\('members'\)/.test(SRC) && !root.querySelector('[data-num="members-go"]'));
  const rw = root.querySelector('[data-num="reward"]');
  ok('報酬（12月）：報酬の見込み 18px・実施済み・予約・未予約の分・11月の報酬（確定）', rw.querySelector('.num-h').textContent === '報酬（12月）' && rw.querySelector('[data-num="reward-est"]').classList.contains('top')
    && rw.textContent.replace(/\s+/g, '') === '報酬（12月）報酬の見込み¥14,000実施済みの報酬¥10,000予約（これから）の報酬¥4,000未予約の分の報酬¥10,00011月の報酬（確定）✓¥380,000', rw.textContent);
  ok('¥ の数字には必ず「報酬」か「売上」（同じ行に）', [...root.querySelectorAll('.num-kv, .num-amt, .num-row > span, .num-sub')].filter((x) => /¥/.test(x.textContent)).every((x) => /報酬|売上/.test(x.textContent)));
  ok('自分のタブに売上が無い', !/売上/.test(root.textContent));
  rows[0].click(); await settle();
  ok('会員を押すと今と同じお客様の詳細（数字の画面を閉じ、下のタブを隠す）', !on.doc.getElementById('numRoot') && /会員B 様/.test(on.doc.getElementById('tadminList').textContent) && on.doc.getElementById('s-tadmin').classList.contains('sub') && !navOn(on.doc));
}

// ================================================================ 関門③ 高：見込みを隠す条件（金額の鍵が無い応答）では報酬の欄ごと出さない
{
  const TN = { ...TG, yen: undefined, yenExcluded: undefined, rows: TG.rows.map((m) => { const o = { ...m }; delete o.unit; return o; }) };
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? { ...BASE, target: TN, closed: { state: 'ok', month: '2026-11', amount: 380000, closedAt: Date.UTC(2026, 11, 3, 1, 0) } } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('[data-num-more]').click(); await settle();
  const root = on.doc.getElementById('numRoot');
  ok('金額の鍵が無い応答：あるべき・未予約の報酬の欄・平均単価・報酬／回を出さない（「—」も出さない）', !root.querySelector('[data-num="reward"]') && !/あるべき報酬|未予約の分の報酬|平均単価|\/回|報酬の見込み/.test(root.textContent), root.textContent.slice(0, 300));
  ok('回数は出す（担当会員の契約の枠・担当会員ごと）', !!root.querySelector('[data-num="target"]') && !!root.querySelector('[data-num="members-list"]') && root.querySelector('[data-num="unbooked"]').textContent === '5回');
  ok('確定の報酬（billing の締め）は今どおり', /報酬 ¥380,000/.test(root.querySelector('[data-num="closed"]').textContent));
}

// ================================================================ 店舗タブ（トレーナー全員）：回数と売上（金額は売上の店舗の合計だけ）
const TRS = [{ trainerId: 't1', name: '<b>甲</b>', ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, members: 3, unbooked: 5 },
  { trainerId: 't2', name: '乙', ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, target: 4, booked: 4, done: 3, upcoming: 1, unbooked: 0, members: 1, freqMissing: 0 },
  { trainerId: 't3', name: '丙', ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, target: 20, booked: 10, done: 6, upcoming: 4, unbooked: 10, members: 5 },
  { trainerId: '?', name: '?', ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, target: 30, unbooked: 30, members: 6 }];
const SALES = { state: 'ok', total: 1200000, monthly: 1000000, ticket: 150000, other: 50000, unresolved: 3 };
const STORE = { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 90, upcoming: 40, byType: { '通常': 80, '招待': 2 }, unknown: 24, prevSameDay: 85 }, members: { state: 'ok', count: 60, plus: 0, minus: 0 },
  sales: SALES, target: { ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, target: 36, booked: 21, unbooked: 15, trainers: TRS } };
{
  const on = boot({ reply: (b) => (b.action === 'n_store' ? STORE : { ...BASE, target: TG }) });
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  const root = on.doc.getElementById('numRoot');
  ok('並び：店舗の契約の枠 → 担当ごとの未予約 → 店舗の売上 → 店舗のセッション → 店舗の会員', cardsOf(on.doc).join(',') === 'store-total,trainer-unbooked,store-sales,sessions,members', cardsOf(on.doc).join(','));
  ok('店舗の契約の枠（12月）：総数 36・未予約 15', root.querySelector('[data-num="store-total"] .num-h').textContent === '店舗の契約の枠（12月）' && root.querySelector('[data-num="target-total"] .v').textContent === '36回' && root.querySelector('[data-num="unbooked"]').textContent === '15回');
  const rows = [...root.querySelectorAll('[data-num="trainer-unbooked"] .num-trow')];
  ok('担当ごとの未予約（回数だけ）：多い順・担当なしの会員の行は出さない・名前は文字として', rows.map((x) => x.getAttribute('data-tid')).join(',') === 't3,t1,t2' && rows[1].textContent.includes('<b>') && !rows[1].querySelector('b'));
  ok('未予約 0 は紺の「取り切り」・行は押せない', rows[2].querySelector('.n').classList.contains('zero') && rows.every((x) => x.tagName !== 'BUTTON'));
  const sa = root.querySelector('[data-num="store-sales"]');
  ok('店舗の売上（12月）：店舗の合計と月額／回数券／その他・確認中 N件', sa.querySelector('.num-h').textContent === '店舗の売上（12月）' && sa.querySelector('[data-num="sales"]').textContent.replace(/\s+/g, '') === '売上の見込み（店舗）¥1,200,000月額の売上¥1,000,000回数券の売上¥150,000その他の売上¥50,000' && /確認中 3件は売上に含まない/.test(sa.textContent));
  ok('店舗タブの金額は売上の店舗の合計だけ（報酬・個人の金額が無い）', !/報酬/.test(root.textContent) && [...root.querySelectorAll('*')].filter((x) => !x.children.length && /¥/.test(x.textContent)).every((x) => !!x.closest('[data-num="store-sales"]')));
  const unk = root.querySelector('[data-num="ss-unknown"]');
  ok('種別の分からない予定 24件（注意の色）', unk && unk.querySelector('.v').classList.contains('num-ub') && /店舗のセッション（全種別）/.test(root.querySelector('[data-num="sessions"]').textContent));
  const h = boot({ reply: (b) => (b.action === 'n_store' ? { ...STORE, sales: { state: 'hidden' } } : { ...BASE, target: TG }) });
  h.w.__t.renderCustomerList(); await settle();
  h.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  ok('売上を隠す回（門）は店舗の売上のカードを出さない', !h.doc.querySelector('[data-num="store-sales"]'));
}

// ================================================================ 経営タブ（オーナーだけ）：お金と管理
{
  const t1 = { trainerId: 't1', name: '甲', sessions: { state: 'ok', done: 1, upcoming: 2 }, members: { state: 'ok', count: 3, plus: 1, minus: 0 },
    target: { ...TG }, estimate: { state: 'ok', amount: 1000, unresolved: 0 }, closed: { state: 'ok', month: '2026-11', amount: 900 } };
  const t2 = { trainerId: 't2', name: '乙', sessions: { state: 'ok', done: 1, upcoming: 0 }, target: { ...TG, rows: [], yen: { ...TG.yen, unbooked: 3000 } }, estimate: { state: 'ok', amount: 5000, unresolved: 3 } };
  const q = { trainerId: '?', name: '?', sessions: { state: 'ok', done: 2, upcoming: 0 }, target: { ...TG, target: 4, unbooked: 4, rows: [] } };
  const ALL = { success: true, month: '2026-12', now: NOW, trainers: [t1, t2, q], reconcile: [{ month_key: '2026-11', kind: 'reward', trainer_key: 't1', state: 'blocked', diff_yen: -500, amount_diff_n: 1, worker_only_n: 0, billing_only_n: 0, no_key_n: 0 }],
    store: { sessions: { state: 'ok', done: 90, upcoming: 40 }, members: { state: 'ok', count: 60 }, estimate: { state: 'ok', amount: 900000, unresolved: 2 }, closed: { state: 'ok', month: '2026-11', amount: 800000 }, sales: { ...SALES, partial: true }, target: { ...TG, rows: undefined, yenExcluded: 2 } } };
  const o = boot({ owner: true, reply: (b) => (b.action === 'n_all' ? ALL : { ...BASE, target: TG }) });
  o.w.__t.renderCustomerList(); await settle();
  ok('下のタブ（オーナー）：お客様｜自分｜店舗｜体験｜経営（経営は右端）', navTabs(o.doc).map((x) => x.textContent).join(',') === 'お客様,自分,店舗,体験,経営');
  o.doc.querySelector('#numTabs [data-num-tab="all"]').click(); await settle();
  const root = o.doc.getElementById('numRoot');
  ok('並び：店舗の報酬の合計 → 担当ごとの報酬 → 管理（→ 答え合わせの差）', cardsOf(o.doc).join(',') === 'store-reward,all,admin,reconcile', cardsOf(o.doc).join(','));
  const sr = root.querySelector('[data-num="store-reward"]');
  ok('店舗の報酬の合計（12月・支払い）：報酬の見込み 18px・確認中・あるべき報酬・未予約の分の報酬・11月の報酬（確定）', sr.querySelector('.num-h').textContent === '店舗の報酬の合計（12月・支払い）' && sr.querySelector('[data-num="store-reward-est"]').classList.contains('top')
    && sr.textContent.replace(/\s+/g, '') === '店舗の報酬の合計（12月・支払い）報酬の見込み¥900,000確認中2件は含まないあるべき報酬¥24,000未予約の分の報酬¥10,00011月の報酬（確定）✓¥800,000', sr.textContent);
  ok('店舗タブと同じ回数の数字を出さない（契約の枠・担当ごとの未予約・セッション）', !root.querySelector('[data-num="store-total"]') && !root.querySelector('[data-num="trainer-unbooked"]') && !root.querySelector('[data-num="sessions"]'));
  const tr = [...root.querySelectorAll('[data-num="all"] .num-trow')];
  ok('担当ごとの報酬：金額の多い順（乙 5,000 → 甲 1,000）・担当なしは出さない・各行に未予約の分・確認中・確定', tr.map((x) => x.getAttribute('data-tid')).join(',') === 't2,t1' && /未予約の分の報酬 ¥3,000/.test(tr[0].textContent) && /確認中 3件は含まず/.test(tr[0].textContent) && /確定の報酬 ✓¥900/.test(tr[1].textContent));
  const ad = root.querySelector('[data-num="admin"]');
  ok('管理：担当なしの会員（未予約 4回・注意の色）・金額の確認中 2人・頻度の未記入 1人・答え合わせの差 1件・売上の見込み（途中の値）', ad.textContent.replace(/\s+/g, '') === '管理担当なしの会員（未予約）4回金額の確認中の会員2人›確認中の会員0人頻度の未記入1人›休会0人答え合わせの差1件売上の見込み（途中の値）¥1,200,000' && ad.querySelector('[data-num="admin-unassigned"] .v').classList.contains('num-ub'), ad.textContent);
  tr[1].click(); await settle();
  ok('担当を押すとその人の自分タブと同じ中身（経営のタブのまま）', cardsOf(o.doc).join(',') === 'target,members-list,reward,sessions' && /甲/.test(o.doc.querySelector('[data-num="target"] .num-h').textContent) && cur(o.doc) === 'all');
  o.doc.querySelector('.num-back').click(); await settle();
  ok('戻ると経営タブ', cardsOf(o.doc)[0] === 'store-reward');
  const t = boot({ reply: (b) => (b.action === 'n_all' ? ALL : { ...BASE, target: TG }) });
  t.w.__t.renderCustomerList(); await settle();
  t.w.NumbersUI.go('all'); await settle();
  ok('トレーナーには経営が出ない（下のタブにも無く、開こうとしても描かない）', !t.doc.querySelector('#numTabs [data-num-tab="all"]') && !t.calls.some((c) => c.action === 'n_all'));
}

// ================================================================ 速さ：開いたら 自分・店舗（オーナーは経営も）を先に読む・切り替えたらすぐ描く
{
  const STORE0 = { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 9, upcoming: 1, byType: {} }, members: { state: 'ok', count: 2 } };
  const ALL0 = { success: true, month: '2026-12', now: NOW, trainers: [], reconcile: [], store: { sessions: { state: 'ok', done: 9, upcoming: 1 }, members: { state: 'ok', count: 2 } } };
  for (const owner of [false, true]) {
    const b = boot({ owner, reply: (x) => (x.action === 'n_store' ? STORE0 : x.action === 'n_all' ? ALL0 : { ...BASE, target: TG }) });
    b.w.__t.renderCustomerList(); await settle();
    b.doc.querySelector('[data-num-more]').click(); await settle();
    const acts = b.calls.map((c) => c.action);
    ok((owner ? 'オーナー' : 'トレーナー') + '：開いたら店舗' + (owner ? 'と経営' : '') + 'を先に読む（自分は入口で読んだものを使う）', acts.filter((a) => a === 'n_mine').length === 1 && acts.includes('n_store') && acts.includes('n_all') === owner, acts.join(','));
    const n0 = b.calls.length;
    b.doc.querySelector('#numTabs [data-num-tab="store"]').click();
    ok((owner ? 'オーナー' : 'トレーナー') + '：店舗に切り替えたら読み直さずその場で描く', b.calls.length === n0 && !!b.doc.querySelector('#numRoot [data-num="sessions"]'));
  }
}

// ================================================================ 答え合わせの差の内訳・明細（経営・オーナーだけ）
{
  const REC = [{ month_key: '2026-11', kind: 'reward', trainer_key: 'C', state: 'blocked', match_n: 10, worker_only_n: 0, billing_only_n: 9, amount_diff_n: 4, no_key_n: 0, diff_yen: -12498,
    blocked: { reasons: { calendar_only: 9, amount_diff: 4, not_truth: 1 } } }, { month_key: '2026-11', kind: 'reward', trainer_key: '?', state: 'blocked', match_n: 0, worker_only_n: 1, billing_only_n: 0, amount_diff_n: 0, no_key_n: 0, diff_yen: 2000, blocked: { reasons: { ledger_only: 1 } } }];
  const ALL = { success: true, month: '2026-12', now: NOW, reconcile: REC, trainers: [{ trainerId: 'C', name: '丙', sessions: { state: 'ok', done: 1, upcoming: 0 }, estimate: { state: 'ok', amount: 1000, unresolved: 0 } }],
    store: { sessions: { state: 'ok', done: 1, upcoming: 0 }, members: { state: 'ok', count: 2 }, estimate: { state: 'ok', amount: 1000, unresolved: 0 }, closed: { state: 'waiting', month: '2026-11' }, target: { ...TG, rows: undefined } } };
  const LINES = { success: true, month: '2026-11', kind: 'reward', trainerKey: 'C', state: 'ok', total: 2, truncated: false, lines: [
    { at: Date.UTC(2026, 10, 3, 1, 0), type: '通常', worker: 2000, billing: 2500, where: 'both', why: 'amount_diff' }, { at: Date.UTC(2026, 10, 4, 2, 30), type: '体験', worker: null, billing: 1500, where: 'billing', why: 'calendar_only' }] };
  const o = boot({ owner: true, reply: (x) => (x.action === 'n_all' ? ALL : x.action === 'n_recon' ? LINES : { ...BASE, target: TG }) });
  o.w.__t.renderCustomerList(); await settle();
  o.doc.querySelector('#numTabs [data-num-tab="all"]').click(); await settle();
  const rows = [...o.doc.querySelectorAll('[data-num="reconcile"] [data-recon]')];
  ok('担当のキーは名前に（C→丙・?→担当不明）・差の向き（予約システム − billing）', rows.length === 2 && /11月 報酬 丙/.test(rows[0].textContent) && /11月 報酬 担当不明/.test(rows[1].textContent) && /差 報酬 ¥-12,498/.test(rows[0].textContent) && /差は 予約システム − billing/.test(rows[0].textContent), rows.map((x) => x.textContent).join(' / '));
  ok('行の内訳を項目名つきで（billing にだけ 9行・金額が違う 4行・0 は出さない）', rows[0].querySelector('[data-num="recon-kinds"]').textContent.replace(/\s+/g, '') === 'billingにだけ9行金額が違う4行');
  ok('理由を項目名で（billing にだけ（カレンダー）・金額が違う・正本がまだ台帳）', [...rows[0].querySelectorAll('[data-num="recon-why"] .num-chip')].map((x) => x.textContent).join('|') === 'billing にだけ（カレンダー） 9件|金額が違う 4件|正本がまだ台帳 1件');
  rows[0].click(); await settle();
  const q = o.calls.filter((c) => c.action === 'n_recon');
  const ls = [...o.doc.querySelectorAll('[data-recon-line]')].map((x) => x.textContent);
  ok('押すとその月・担当の明細を読む（n_recon・月・種類・担当のキー）', q.length === 1 && q[0].month === '2026-11' && q[0].kind === 'reward' && q[0].trainer === 'C');
  ok('明細：開始日時・種別・予約システムの金額・billing の金額・どちらにあるか（氏名なし）', ls.length === 2 && ls[0] === '11/03 10:00 ・ 通常 ・ 予約システム 報酬 ¥2,000 ・ billing 報酬 ¥2,500 ・ 両方（金額が違う）' && ls[1] === '11/04 11:30 ・ 体験 ・ 予約システム 報酬 — ・ billing 報酬 ¥1,500 ・ billing にだけ（billing にだけ（カレンダー））', ls.join(' / '));
  rows[0].click(); await settle();
  ok('もう一度押すと畳む', !o.doc.querySelector('[data-recon-line]'));
}

// ================================================================ 下のタブが最後の行を隠さない
{
  const on = boot({ reply: () => ({ ...BASE, target: TG }) });
  on.w.HTMLElement.prototype.getBoundingClientRect = function () { return { height: this.id === 'numTabs' ? 93 : 0, width: 0, top: 0, left: 0, right: 0, bottom: 0 }; };
  on.w.__t.renderCustomerList(); await settle();
  ok('下のタブの実際の高さを余白に（--num-tabs-h）', on.doc.body.style.getPropertyValue('--num-tabs-h') === '93px' && on.doc.body.classList.contains('num-tabs-on'));
  const css = (SRC.match(/var css = \[([\s\S]*?)\]\.join/) || [])[1] || '';
  ok('一覧（#app）と数字の画面の下に、下のタブの高さ＋余白（読めないときは 76px＋safe-area）', /body\.num-tabs-on #app\{padding-bottom:calc\(var\(--num-tabs-h, calc\(76px \+ env\(safe-area-inset-bottom\)\)\) \+ 16px\)\}/.test(css) && /\.num-root \.num-wrap\{padding-bottom:calc\(var\(--num-tabs-h, calc\(76px \+ env\(safe-area-inset-bottom\)\)\) \+ 16px\)\}/.test(css));
}

// ================================================================ 札を押すと会員の一覧（2026-12-22）：名前は手元の名簿・理由は鍵から
{
  const PF = Date.UTC(2026, 11, 1, 3, 0);
  const TGX = { ...TG, checking: 1, freqMissing: 1, paused: 1, over: 1, yenExcluded: 1, rows: [
    { customerId: 'C2', kind: 'monthly', state: 'ok', target: 4, booked: 4, done: 3, upcoming: 1, unbooked: 0, over: 1, transfer: 0, unit: null, unitWhy: 'no_contract' },
    { customerId: 'C1', kind: 'monthly', state: 'checking', why: 'lent_missing', target: 0, booked: 0, done: 0, upcoming: 0, unbooked: 0, over: 0, transfer: 0, unit: null },
    { customerId: 'C3', kind: 'ticket', state: 'freq_missing', why: 'freq_missing', pack: { from: PF, total: 8 }, target: 0, booked: 1, done: 1, upcoming: 0, unbooked: 0, over: 0, transfer: 0, unit: null },
    { customerId: 'C9', kind: null, state: 'paused', why: 'paused', target: 0, booked: 0, done: 0, upcoming: 0, unbooked: 0, over: 0, transfer: 0, unit: null }] };
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? { ...BASE, target: TGX } : b.action === 'n_store' ? { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 1, upcoming: 0, byType: {} }, members: { state: 'ok', count: 2 }, target: { ...TGX, rows: undefined, yen: undefined, trainers: [] } } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('[data-num-more]').click(); await settle();
  const root = on.doc.getElementById('numRoot');
  const chip = (k) => root.querySelector('[data-num-chip="' + k + '"]');
  const listOf = (k) => [...root.querySelectorAll('[data-num="member-list-' + k + '"] [data-num-who]')].map((x) => x.textContent);
  ok('自分タブの札は押せる（確認中・頻度の未記入・休会・超過・報酬の確認中・44px）', ['checking', 'freq_missing', 'paused', 'over', 'yen'].every((k) => chip(k) && chip(k).tagName === 'BUTTON') && /\.num-chipbtn\{[^}]*min-height:44px/.test(SRC));
  chip('checking').click();
  ok('確認中 → 会員の名前と何が判定できないか', JSON.stringify(listOf('checking')) === JSON.stringify(['会員A 様前借りの数が無い（作り直し待ち）']), JSON.stringify(listOf('checking')));
  chip('checking').click();
  ok('もう一度押すと畳む', listOf('checking').length === 0);
  chip('freq_missing').click();
  ok('頻度の未記入 → どの回数券の契約か（パックの開始日・回数）', JSON.stringify(listOf('freq_missing')) === JSON.stringify(['会員C 様回数券（12/01 から・8回）']), JSON.stringify(listOf('freq_missing')));
  chip('paused').click();
  const pw = root.querySelector('[data-num="member-list-paused"] [data-num-who="C9"]');
  ok('名簿に無い会員は「名簿に無い会員」・押せない', pw && pw.textContent === '名簿に無い会員休会' && pw.tagName !== 'BUTTON');
  chip('over').click();
  ok('超過 → 会員と超えた回数', JSON.stringify(listOf('over')) === JSON.stringify(['会員B 様枠を 1回超えて予約']));
  chip('yen').click();
  ok('報酬の確認中 → 会員と報酬を決められない理由', JSON.stringify(listOf('yen')) === JSON.stringify(['会員B 様契約の行が見つからない']), JSON.stringify(listOf('yen')));
  root.querySelector('[data-num="member-list-yen"] [data-num-who="C2"]').click(); await settle();
  ok('行を押すと今と同じお客様の詳細', !on.doc.getElementById('numRoot') && /会員B 様/.test(on.doc.getElementById('tadminList').textContent) && on.doc.getElementById('s-tadmin').classList.contains('sub'));
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  const sr = on.doc.getElementById('numRoot');
  ok('店舗タブの札は押せない（他の担当の会員の名前を出さない）', !!sr.querySelector('.num-chip') && !sr.querySelector('[data-num-chip]') && !sr.querySelector('button.num-chip'));
}
{
  const t1 = { trainerId: 't1', name: '甲', sessions: { state: 'ok', done: 1, upcoming: 0 }, target: { ...TG, rows: [{ customerId: 'C1', kind: 'monthly', state: 'ok', target: 4, booked: 1, done: 1, upcoming: 0, unbooked: 3, over: 0, transfer: 0, unit: null, unitWhy: 'no_reward_rate' }] }, estimate: { state: 'ok', amount: 1, unresolved: 0 } };
  const t2 = { trainerId: 't2', name: '乙', sessions: { state: 'ok', done: 1, upcoming: 0 }, target: { ...TG, rows: [{ customerId: 'C2', kind: 'monthly', state: 'ok', target: 4, booked: 1, done: 1, upcoming: 0, unbooked: 3, over: 0, transfer: 0, unit: null, unitWhy: 'contracts_stale' }] }, estimate: { state: 'ok', amount: 2, unresolved: 0 } };
  const ALL = { success: true, month: '2026-12', now: NOW, reconcile: [], trainers: [t1, t2], store: { sessions: { state: 'ok', done: 1, upcoming: 0 }, members: { state: 'ok', count: 2 }, estimate: { state: 'ok', amount: 3, unresolved: 0 }, closed: { state: 'waiting', month: '2026-11' }, target: { ...TG, rows: undefined, yenExcluded: 2 } } };
  const o = boot({ owner: true, reply: (b) => (b.action === 'n_all' ? ALL : { ...BASE, target: TG }) });
  o.w.__t.renderCustomerList(); await settle();
  o.doc.querySelector('#numTabs [data-num-tab="all"]').click(); await settle();
  o.doc.querySelector('[data-num="admin-yen-checking"]').click(); await settle();
  const ls = [...o.doc.querySelectorAll('[data-num="member-list-yen"] [data-num-who]')].map((x) => x.textContent);
  ok('経営（オーナー）：金額の確認中の会員を押すと全員分（担当をまたいで）・理由つき', JSON.stringify(ls) === JSON.stringify(['会員A 様報酬割合が空', '会員B 様契約の写しが古い']), JSON.stringify(ls));
}

// ================================================================ トレーナーごとの契約率・継続率（設計84 §30）
{
  const W = { from: Date.UTC(2025, 0, 5, 3, 0), to: Date.UTC(2026, 11, 14, 3, 0), all: true, days: 709 };   // 全期間（設計84 §30-1d）：始まりは記録の最初の行・days は古い画面のための移り変わり（新しい画面は all を見る）
  const RATES = { state: 'ok', window: W, hpbKnown: true, calMonths: ['2026-11'], uncovered: ['2026-12'], unassigned: 1, trainers: [
    { trainerId: 't1', name: '甲', hpb: 5, contract: { state: 'thin', num: 2, den: 4, noshow: 1, unentered: 2, mismatch: 1, typeUnknown: 1, notInLog: 2, unlinkable: 2, dupRows: 1 },
      churn: { months: [{ month: '2026-12', baseDay: '2026-12-05', partial: true, state: 'thin', num: 1, den: 9 }, { month: '2026-11', baseDay: '2026-11-01', partial: false, state: 'ok', num: 2, den: 11, rate: 2 / 11 }], avg: { state: 'ok', rate: 2 / 11, months: 1 } } },
    { trainerId: 't2', name: '乙', hpb: 0, contract: { state: 'ok', num: 3, den: 10, rate: 0.3, noshow: 0, unentered: 0, mismatch: 0, typeUnknown: 0, notInLog: 0 }, churn: { months: [], avg: { state: 'none' } } },
    { trainerId: 't3', name: '丙', hpb: 0, contract: { state: 'suppressed', typeUnknown: 0, notInLog: 0, unentered: null }, churn: { months: [{ month: '2026-11', baseDay: '2026-11-01', partial: false, state: 'suppressed' }], avg: { state: 'none' } } }] };
  const STORE = { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 1, upcoming: 0, byType: {} }, members: { state: 'ok', count: 2 }, rates: RATES, target: { ...TG, rows: undefined, yen: undefined, trainers: [] } };
  const on = boot({ reply: (b) => (b.action === 'n_store' ? STORE : b.action === 'n_mine' ? { ...BASE, target: TG, rates: { ...RATES, trainers: [RATES.trainers[0]] } } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  const card = on.doc.querySelector('[data-num="rates-store"]');
  const row = (k) => card.querySelector('[data-rate-tid="' + k + '"]');
  const txt = (e) => e.textContent.replace(/\s+/g, '');
  ok('店舗タブに「トレーナーごとの契約率・継続率」（名前つき）', card && /トレーナーごとの契約率・継続率/.test(card.textContent) && /甲/.test(row('t1').textContent));
  ok('データ不足：率は出さず「入会 2／来店 4・期間」と件数・表記は「契約率（全期間）」・期間は始まりの年つき（年が違う）', /契約率（全期間）データ不足/.test(txt(row('t1'))) && /入会2／来店4・2025\/1\/05〜12\/14/.test(txt(row('t1'))) && !/直近/.test(card.textContent), txt(row('t1')));
  ok('未入力・来なかった・食い違い・判定できない予定・記録に無い体験・締めていない月の HPB（参考）を件数で（設計84 §30-1c）', row('t1').querySelector('[data-num="rate-notes"]').textContent === '結果の未入力 2件 ・ 来なかった 1件 ・ 予約と結果の食い違い 1件 ・ 判定できない予定 1件あり ・ 記録に無い体験 2件（率に入れていない） ・ 締めていない月の HPB の予約 5件（参考・記録に入った分は率に含む） ・ 結べない明細 2件（率に入れていない） ・ 予約の表の重なった行 1行（1つとして数えた）');
  ok('記録に無い体験を照らした締めの月と担当不明の体験（率に入れていない）', card.querySelector('[data-num="rate-cal"]').textContent === '記録に無い体験の照合：11月の締めの明細と予約の表 ・ 担当不明の体験 1件（率に入れていない）');
  ok('分母10以上：率と件数（30%・入会 3／来店 10）', /契約率（全期間）30%/.test(txt(row('t2'))) && /入会3／来店10/.test(txt(row('t2'))));
  ok('分母3未満：件数を出さず「件数が少ない」', /契約率（全期間）件数が少ない/.test(txt(row('t3'))) && !/来店/.test(row('t3').textContent) && /退会率11月件数が少ない/.test(txt(row('t3'))) && !/在籍/.test(row('t3').textContent));
  ok('退会率は月ごと（12月は5日から・途中）・分子／分母・3か月の平均', /退会率12月（5日から・途中）データ不足/.test(txt(row('t1'))) && /退会1／在籍9・12月/.test(txt(row('t1'))) && /退会率11月18.2%/.test(txt(row('t1'))) && /退会2／在籍11・11月/.test(txt(row('t1'))) && /退会率（3か月の平均）18.2%（1か月）/.test(txt(row('t1'))), txt(row('t1')));
  ok('月の写しが無い担当は「—」', /退会率—/.test(txt(row('t2'))) && /退会率（3か月の平均）—/.test(txt(row('t2'))));
  ok('率は中立の色（注意の色・札を使わない）', !card.querySelector('.num-ub, .num-warn, .num-band, .num-chip, .num-gold'));
  on.doc.querySelector('#numTabs [data-num-tab="mine"]').click(); await settle();
  const mc = on.doc.querySelector('[data-num="rates-mine"]');
  ok('自分タブに自分の分だけ', mc && mc.querySelectorAll('[data-rate-tid]').length === 1 && !!mc.querySelector('[data-rate-tid="t1"]') && !mc.querySelector('.nm'));
  // ---- 関門③ 条件1：カードの先頭に「暫定の集計」を常に・集計の決まりは「?」に畳む（店舗・自分の両方）
  for (const [nm, cd] of [['店舗', card], ['自分', mc]]) {
    const cv = cd.querySelector('[data-num="rate-caveat"]');
    ok('条件1 ' + nm + '：題のすぐ下に「暫定の集計です（評価の確定値ではありません）」', cv && cv.textContent === '暫定の集計です（評価の確定値ではありません）' && cv.previousElementSibling && cv.previousElementSibling.classList.contains('num-h') && cv.previousElementSibling === cd.firstElementChild);
    const q = cd.querySelector('.num-h [data-num="rate-rules-q"]'), box = cd.querySelector('[data-num="rate-rules"]');
    ok('条件1 ' + nm + '：決まりは既定で畳む・「?」は題の隣（44px の部品）', q && q.tagName === 'BUTTON' && q.textContent === '?' && q.classList.contains('num-q') && box && box.hidden === true && q.getAttribute('aria-expanded') === 'false');
    q.click();
    const lines = [...box.querySelectorAll('.num-sub')].map((e) => e.textContent);
    ok('条件1 ' + nm + '：「?」を押すと決まりの5行（全期間・体験の記録から〔12/8 より前は遡った分〕・記録に無い体験は件数だけ・10件と3件・月初の写しと今月は途中）', box.hidden === false && q.getAttribute('aria-expanded') === 'true' && lines.length === 5
      && lines[0] === '契約率は全期間（体験の記録の最初の体験から今まで）・来店した体験が分母' && !lines.some((l) => /直近|90日/.test(l)) && /体験の記録から数えます/.test(lines[1]) && /12\/8 より前は遡って入れた分/.test(lines[1]) && /結果の未入力/.test(lines[1]) && /体験の記録に無い体験は、件数だけ/.test(lines[2]) && /10件未満はデータ不足/.test(lines[3]) && /3件未満は件数も出しません/.test(lines[3]) && /月初の名簿の写し/.test(lines[4]) && /今月は途中/.test(lines[4]), JSON.stringify(lines));
    q.click();
    ok('条件1 ' + nm + '：もう一度押すと畳む', box.hidden === true && q.getAttribute('aria-expanded') === 'false');
  }
}
// ---- 設計84 §30-1d：古い Worker（window.days・all なし）の間は「直近N日」のまま（反映の順で嘘の表記を出さない）・同じ年なら年を付けない
{
  const W = { from: Date.UTC(2026, 8, 15, 3, 0), to: Date.UTC(2026, 11, 14, 3, 0), days: 90 };
  const tr = [{ trainerId: 't2', name: '乙', hpb: 0, contract: { state: 'ok', num: 3, den: 10, rate: 0.3 }, churn: { months: [], avg: { state: 'none' } } }];
  const b = boot({ reply: (x) => (x.action === 'n_store' ? { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 1, upcoming: 0, byType: {} }, members: { state: 'ok', count: 2 }, rates: { state: 'ok', window: W, closedState: 'none', calMonths: [], uncovered: [], unassigned: 0, trainers: tr }, target: { ...TG, rows: undefined, yen: undefined, trainers: [] } } : { ...BASE, target: TG }) });
  b.w.__t.renderCustomerList(); await settle();
  b.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  const cd = b.doc.querySelector('[data-num="rates-store"]');
  const t2 = cd.querySelector('[data-rate-tid="t2"]').textContent.replace(/\s+/g, '');
  ok('全期間 互換：古い Worker の window（days 90）は「契約率（直近90日）」・同じ年は年を付けない（9/15〜12/14）', /契約率（直近90日）30%/.test(t2) && /入会3／来店10・9\/15〜12\/14/.test(t2), t2);
}
// ---- 関門③ 条件2：締めの明細を読めなかった（closedState error）と、締めた月がまだ無い（none）を分ける・率が出ないときも注記は出す
{
  const W = { from: Date.UTC(2026, 8, 15, 3, 0), to: Date.UTC(2026, 11, 14, 3, 0), days: 90 };
  const tr = [{ trainerId: 't2', name: '乙', hpb: 0, contract: { state: 'ok', num: 3, den: 10, rate: 0.3 }, churn: { months: [], avg: { state: 'none' } } }];
  const view = async (rates) => {
    const b = boot({ reply: (x) => (x.action === 'n_store' ? { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 1, upcoming: 0, byType: {} }, members: { state: 'ok', count: 2 }, rates, target: { ...TG, rows: undefined, yen: undefined, trainers: [] } } : { ...BASE, target: TG }) });
    b.w.__t.renderCustomerList(); await settle();
    b.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
    return b.doc.querySelector('[data-num="rates-store"]');
  };
  const er = await view({ state: 'ok', window: W, closedState: 'error', calMonths: [], uncovered: ['2026-09', '2026-10', '2026-11', '2026-12'], unassigned: 0, trainers: tr });
  ok('条件2 読めなかった：「確認中（明細を読めませんでした）」・「まだ締めた月が無い」と言わない', er.querySelector('[data-num="rate-cal"]').textContent === '記録に無い体験の照合：確認中（明細を読めませんでした）', er.querySelector('[data-num="rate-cal"]').textContent);
  const nn = await view({ state: 'ok', window: W, closedState: 'none', calMonths: [], uncovered: ['2026-12'], unassigned: 0, trainers: tr });
  ok('条件2 締めた月が無い：「予約の表だけ（まだ締めた月が無い）」', nn.querySelector('[data-num="rate-cal"]').textContent === '記録に無い体験の照合：予約の表だけ（まだ締めた月が無い）', nn.querySelector('[data-num="rate-cal"]').textContent);
  const bad = await view({ state: 'none' });
  ok('率が出ないとき（state none）も先頭の注記と「?」は出す', bad && bad.querySelector('[data-num="rate-caveat"]') && bad.querySelector('[data-num="rate-rules-q"]') && /—/.test(bad.textContent));
}

// ================================================================ 設計84 §31：翌月のあるべき（今月のカードに1行・補足1行・「?」）
{
  const NX = { state: 'ok', month: '2027-01', target: 15, booked: 2, unbooked: 13, members: 16, checking: 6, freqMissing: 0, ticketEnding: 1, paused: 1, noContract: 1, down: { withdraw: 8, pause: 4, other: 2 } };
  const NX0 = { ...NX, checking: 0, ticketEnding: 0, down: { withdraw: 0, pause: 0, other: 0 } };
  const STORE = (next, nextTrainers) => ({ success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 1, upcoming: 0, byType: {} }, members: { state: 'ok', count: 2 },
    target: { ...TG, rows: undefined, yen: undefined, trainers: [{ ...TG, rows: undefined, yen: undefined, trainerId: 't1', name: '甲' }, { ...TG, rows: undefined, yen: undefined, trainerId: 't2', name: '乙' }] }, ...(next ? { next, nextTrainers } : {}) });
  const view = async (mineNext, storeRes) => {
    const b = boot({ reply: (x) => (x.action === 'n_store' ? storeRes : x.action === 'n_mine' ? { ...BASE, target: TG, ...(mineNext ? { next: mineNext } : {}) } : { success: false }) });
    b.w.__t.renderCustomerList(); await settle();
    b.doc.querySelector('#numTabs [data-num-tab="mine"]').click(); await settle();
    return b;
  };
  const b = await view(NX, STORE(NX, [{ trainerId: 't1', next: { ...NX, target: 10 } }, { trainerId: 't2', next: NX0 }]));
  const card = b.doc.querySelector('[data-num="target"]');
  const row = card.querySelector('[data-num="next"]');
  ok('翌月 1：自分タブの枠のカードのいちばん下に「翌月（1月）のあるべき … 15回」', row && row.querySelector('.k').textContent === '翌月（1月）のあるべき' && row.querySelector('.v').textContent === '15回' && card.contains(row), row && row.textContent);
  ok('翌月 2：補足1行に予約済み・退会・休会・その他・確認中・回数券が切れる（0 の項目は出さない）', card.querySelector('[data-num="next-sub"]').textContent === '予約済み 2 ・ 退会で −8 ・ 休会で −4 ・ その他 +2 ・ 確認中 6人 ・ 回数券が今月で切れる 1人', card.querySelector('[data-num="next-sub"]').textContent);
  const q = row.querySelector('[data-num="next-q"]'), box = card.querySelector('[data-num="next-rules"]');
  ok('翌月 3：数え方は「?」に畳む（既定は閉じる）', q && q.tagName === 'BUTTON' && q.classList.contains('num-q') && box.hidden === true);
  q.click();
  const lines = [...box.querySelectorAll('.num-sub')].map((e) => e.textContent);
  ok('翌月 4：「?」で「繰越は含みません」「確認できない会員は合計・減る数に入れていません」ほか4行・もう一度で畳む', box.hidden === false && lines.length === 4 && /繰越は含みません/.test(lines[0]) && /予約は入ってから/.test(lines[1]) && /減らしません/.test(lines[2]) && lines[3] === '確認できない会員は合計・減る数に入れていません' && (q.click(), box.hidden === true), JSON.stringify(lines));
  ok('翌月 5：注意の色・札を使わない', !row.querySelector('.num-ub, .num-warn, .num-chip') && !card.querySelector('[data-num="next-sub"].num-warn'));
  b.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  const st = b.doc.querySelector('[data-num="store-total"]');
  ok('翌月 6：店舗の枠のカードにも同じ1行', st.querySelector('[data-num="next"] .v').textContent === '15回');
  const t1 = b.doc.querySelector('[data-num="trainer-unbooked"] [data-tid="t1"]'), t2 = b.doc.querySelector('[data-num="trainer-unbooked"] [data-tid="t2"]');
  ok('翌月 7：担当ごとの行に「翌月 N回」と減る数（0 は出さない）', /翌月 10回/.test(t1.textContent) && /退会 −8/.test(t1.textContent) && /休会 −4/.test(t1.textContent) && /翌月 15回/.test(t2.textContent) && !/退会|休会/.test(t2.textContent), t1.textContent + ' | ' + t2.textContent);
  const z = await view(NX0, STORE(null));
  const zs = z.doc.querySelector('[data-num="target"] [data-num="next-sub"]');
  ok('翌月 8：減る数・確認中が 0 なら補足は「予約済み」だけ', zs && zs.textContent === '予約済み 2', zs && zs.textContent);
  const offB = await view(null, STORE(null));
  const offN = await view({ state: 'none', month: '2027-01' }, STORE(null));
  ok('翌月 9：next が無い・state が none なら1行ごと出さない（off なら今と1文字も違わない）', !offB.doc.querySelector('[data-num="next"]') && !offN.doc.querySelector('[data-num="next"]')
    && offB.doc.querySelector('[data-num="target"]').innerHTML === offN.doc.querySelector('[data-num="target"]').innerHTML);
  const er = await view({ state: 'error', month: '2027-01' }, STORE({ state: 'error', month: '2027-01' }, []));
  const erRow = er.doc.querySelector('[data-num="target"] [data-num="next"]');
  ok('翌月 11：読めなかった（error）は消さずに「翌月（1月）のあるべき … 確認中（読めませんでした）」の1行・補足と「?」は出さない', erRow && erRow.querySelector('.k').textContent === '翌月（1月）のあるべき' && erRow.querySelector('.v').textContent === '確認中（読めませんでした）'
    && !er.doc.querySelector('[data-num="target"] [data-num="next-sub"]') && !er.doc.querySelector('[data-num="target"] [data-num="next-q"]'), erRow && erRow.textContent);
  er.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  ok('翌月 12：店舗の枠のカードも同じ1行・担当ごとの行には「翌月」を出さない', /確認中（読めませんでした）/.test(er.doc.querySelector('[data-num="store-total"] [data-num="next"]').textContent) && !/翌月/.test(er.doc.querySelector('[data-num="trainer-unbooked"]').textContent));
  offB.doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  ok('翌月 10：店舗も next が無ければ担当ごとの行に「翌月」を出さない', !/翌月/.test(offB.doc.querySelector('[data-num="trainer-unbooked"]').textContent));
}

// ================================================================ PT の確定配色と大きさ・改行
{
  const css = (SRC.match(/var css = \[([\s\S]*?)\]\.join/) || [])[1] || '';
  ok('黄色系（#d9a400・#fff1cc・#fffaf0・#6b4e00）を使わない', !/#d9a400|#fff1cc|#fffaf0|#6b4e00/i.test(SRC));
  const sizes = [...css.matchAll(/font-size:(\d+)px/g)].map((m) => Number(m[1]));
  ok('字の大きさは 12・14・16・17・18 だけ（主の数字は 18px・2026-12-18 オーナー）', sizes.length > 0 && sizes.every((n) => [12, 14, 16, 17, 18].includes(n)), sizes.join(','));
  const bold = [...css.matchAll(/([^'{}]+)\{[^}]*font-weight:700/g)].map((m) => m[1].trim());
  ok('太字は見出し・名前・主の数字だけ', bold.every((s) => /num-big|num-amt|\.nm|num-h\b|num-h2|num-head b|\.top \.v|num-band \.v|num-trow \.n|num-go/.test(s)), bold.join(' | '));
  const colors = [...new Set([...css.matchAll(/#[0-9a-f]{3,6}\b/gi)].map((m) => m[0].toLowerCase()))];
  const PT = ['#fafbfc', '#fff', '#dde3ea', '#e7ebf0', '#1c2321', '#5b6661', '#243b66', '#3f5b8f', '#edf2fb', '#f3ecdc', '#6b5427', '#fff0ea', '#bb4630', '#8692a6'];
  ok('色は PT の確定の値だけ', colors.every((c) => PT.includes(c)), colors.filter((c) => !PT.includes(c)).join(','));
  const coral = [...css.matchAll(/([^'{}]+)\{[^}]*(?:color|background):#(?:bb4630|fff0ea)/g)].map((m) => m[1].trim());
  ok('注意の色は未予約と種別の分からない予定だけ', coral.every((s) => /num-ub|num-band\.ub|num-trow \.n|num-warn/.test(s)), coral.join(' | '));
  ok('「項目名 … 数字」の行は折り返さない', /\.num-kv \.k\{[^}]*white-space:nowrap[^}]*text-overflow:ellipsis/.test(css) && /\.num-kv \.v\{[^}]*white-space:nowrap/.test(css));
  ok('押す場所は 44px 以上（戻る・詳しく・担当の行・会員の行・?）', /\.num-back\{[^}]*min-height:44px/.test(css) && /\.num-trow\{[^}]*min-height:44px/.test(css) && /button\.num-mrow\{[^}]*min-height:44px/.test(css) && /\.num-q\{[^}]*min-height:44px/.test(css));
  ok('下のタブは数字の画面より上（z-index）・一覧の下に余白', /#numTabs\{z-index:65\}/.test(css) && /body\.num-tabs-on #app\{padding-bottom:/.test(css));
  ok('下のタブの切り替えに pushState を使わない', !/\.pushState\(|history\.(push|replace|back|go)/.test(SRC));
}
ok('大きい数字は 18px を超えない（主の数字 5か所とも 18px・2026-12-18 オーナー）', !/font-size:(19|[2-9][0-9])px/.test(SRC) && (SRC.match(/font-size:18px;font-weight:700/g) || []).length === 5);
ok('index.html：一覧の後に NumbersUI.rows（お客様の詳細を開く口つき）・numbers.js の版（設計113 で 2026-12-21a・LIFF_BUILD は main の 2026-12-18e が履歴に残る・設計105 S3 の合流で 18g に進めた・main の 18f も履歴に残る）', /NumbersUI\.rows\(_cards, custList, \{[^\n]*open: function\(id, nm\)\{ renderCustomerDetail\(id, nm\); \}/.test(HTML) && /numbers\.js\?v=2026-12-27b/.test(HTML) && /NUMBERS_BUILD = '2026-12-27b'/.test(SRC) && /var LIFF_BUILD = '2026-12-(18[e-z]|19[a-z]|[23]\d[a-z]) /.test(HTML) && /var LIFF_BUILD = '[^']*2026-12-18e 戻る/.test(HTML) && /var LIFF_BUILD = '[^']*2026-12-18f 記録の画面の保存の前に/.test(HTML));
console.log(`liff-numbers-target: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
