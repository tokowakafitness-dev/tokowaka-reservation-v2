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

// ================================================================ on：最初のページに合体（モック⑨・⑩の並び）
{
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? { ...BASE, target: TG } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  const box = on.doc.getElementById('tadminList');
  const card = box.querySelector('[data-num="month"]');
  ok('最初のページのカードは見出し1つ（「担当会員の契約の枠」を重ねない・2026-12-18）', !!card && !card.querySelector('.num-h2') && card.querySelectorAll('.num-h').length === 1);
  ok('on：一番上に「12月の合計（担当会員）」のカード', card && box.firstChild === card && /12月の合計（担当会員）/.test(card.textContent));
  ok('見出しは「〇月の合計（担当会員）」1つ・セッションの総数（契約の枠）', /の合計（担当会員）/.test(card.textContent) && !/担当会員の契約の枠/.test(card.textContent) && card.querySelector('[data-num="target-total"] .v').textContent === '12回');
  const seq = ['target-total', 'booked', 'done', 'upcoming', 'unbooked-band'].map((k) => card.querySelector('[data-num="' + k + '"]'));
  ok('並び：総数 → 予約済み → 実施済み・予約（これから）（字下げ）→ 未予約の帯', seq.every(Boolean) && seq.every((x, i) => i === 0 || (seq[i - 1].compareDocumentPosition(x) & on.w.Node.DOCUMENT_POSITION_FOLLOWING))
    && card.querySelector('[data-num="done"]').classList.contains('ind') && card.querySelector('[data-num="upcoming"]').classList.contains('ind'));
  const band = card.querySelector('[data-num="unbooked-band"]');
  ok('未予約は注意の色の帯・5回', band.classList.contains('ub') && band.querySelector('[data-num="unbooked"]').textContent === '5回');
  ok('最初のページに報酬（¥）を出さない', !/¥/.test(card.textContent));
  ok('頻度の未記入の人数（ゴールドの札）', /頻度の未記入 1人/.test(card.querySelector('.num-gold').textContent));
  ok('「数値を詳しく ›」（44px）', !!card.querySelector('[data-num-more]') && /\.num-more\{[^}]*min-height:44px/.test(SRC));
  const names = [...box.querySelectorAll('.slist .srow .nm')].map((x) => x.textContent);
  ok('担当のお客様は未予約の多い順（C2 → C1 → C3）', names.slice(0, 3).join('|') === '会員B 様|会員A 様|会員C 様', names.join('|'));
  const info1 = box.querySelector('[data-num-member="C1"]'), nx1 = box.querySelector('[data-num-next="C1"]'), nx2 = box.querySelector('[data-num-next="C2"]');
  ok('行は2行：未予約・契約・済・これから／次回', info1 && info1.textContent === '未予約 1 ・ 月額 ・ 済 2 ・ これから 1' && nx1 && nx1.textContent === '次回 12/20(日) 10:00' && info1.classList.contains('num-rowinfo') && nx1.classList.contains('num-rowinfo'), info1 && info1.textContent);
  ok('次回の予約が無い会員は「次回 なし」（注意の色は未予約だけ）', nx2 && nx2.textContent === '次回 なし' && !nx2.querySelector('.num-ub') && !nx2.classList.contains('num-ub'));
  ok('検索は今どおり効く（並べ替えた行も）', (() => { const s = box.querySelector('input'); s.value = 'B'; s.oninput.call(s); const vis = [...box.querySelector('.slist').querySelectorAll('.srow')].filter((x) => x.style.display !== 'none'); return vis.length === 1 && /会員B/.test(vis[0].textContent); })());
  [...box.querySelectorAll('.slist .srow')][0].click();
  ok('押すと今と同じ顧客の詳細', /会員B 様/.test(on.doc.getElementById('tadminList').textContent) && !on.doc.querySelector('[data-num="month"]'));
  ok('一覧の描画は数値を待たない（n_mine を1回だけ読む）', on.calls.filter((c) => c.action === 'n_mine').length === 1);
  const z = boot({ reply: () => ({ ...BASE, target: { ...TG, unbooked: 0 } }) });
  z.w.__t.renderCustomerList(); await settle();
  const zb = z.doc.querySelector('[data-num="unbooked-band"]');
  ok('未予約 0 は注意の色をやめて紺の帯「0回 取り切り」', zb && zb.classList.contains('zero') && !zb.classList.contains('ub') && zb.textContent.replace(/\s+/g, '') === '未予約0回取り切り');
  ok('未予約 0 の帯は淡い紺の地に紺の字（塗りの紺にしない・2026-12-18）', /\.num-band\.zero\{background:#edf2fb;color:#243b66\}/.test(SRC));
}

// ================================================================ 自分のタブ（モック⑩）・担当会員の画面（モック⑧）
{
  const on = boot({ reply: (b) => (b.action === 'n_mine' ? { ...BASE, target: TG, estimate: { state: 'ok', amount: 50000, doneAmount: 30000, unresolved: 0 }, closed: { state: 'ok', month: '2026-11', amount: 380000, closedAt: Date.UTC(2026, 11, 3, 1, 0) } } : { success: false }) });
  on.w.__t.renderCustomerList(); await settle();
  on.doc.querySelector('[data-num-more]').click(); await settle();
  const root = on.doc.getElementById('numRoot');
  const cards = [...root.querySelector('.num-wrap').children].map((x) => x.getAttribute('data-num')).filter(Boolean);
  ok('並び：今月の合計（担当会員）→ 11月の報酬（確定）→ 担当したセッション（全種別）→ 担当会員 ›', cards.join(',') === 'target,closed,sessions,members-go', cards.join(','));
  const tc = root.querySelector('[data-num="target"]');
  const yb = tc.querySelector('[data-num="target-yen"]');
  ok('報酬：報酬の見込み（実施済み＋予約）・実施済み・予約・未予約の分の報酬・あるべき報酬', yb && yb.textContent.replace(/\s+/g, '') === '報酬の見込み（実施済み＋予約）¥14,000実施済みの報酬¥10,000予約（これから）の報酬¥4,000未予約の分の報酬¥10,000あるべき報酬¥24,000', yb && yb.textContent);
  ok('自分のタブに売上を出さない', !/売上/.test(root.textContent));
  ok('「見込み」単独の表記が無い（報酬の見込み・売上の見込みだけ）', !/(^|[^のる報酬売上])見込み/.test(root.textContent.replace(/報酬の見込み|売上の見込み/g, '')), root.textContent);
  ok('¥ の数字には必ず「報酬」か「売上」（同じ行に）', [...root.querySelectorAll('.num-kv, .num-amt, .num-row > span')].filter((x) => /¥/.test(x.textContent)).every((x) => /報酬|売上/.test(x.textContent)));
  ok('報酬（確定）の欄', /11月の報酬/.test(root.querySelector('[data-num="closed"]').textContent) && /報酬 ¥380,000/.test(root.querySelector('[data-num="closed"]').textContent));
  ok('担当したセッション（全種別）：実施済み・これから・前月の同じ日まで（実施）', /担当したセッション（全種別）/.test(root.querySelector('[data-num="sessions"]').textContent) && root.querySelector('[data-num="ss-done"] .v').textContent === '32回' && root.querySelector('[data-num="ss-prev"] .v').textContent === '29回（+3）');
  root.querySelector('[data-num="members-go"]').click(); await settle();
  const sum = on.doc.querySelector('[data-num="members-summary"]'), st = on.doc.querySelector('[data-num="members-stats"]');
  ok('担当会員の概要：会員・入会・退会・休会・月額・回数券（1行に1つ）・頻度の未記入', sum && sum.querySelectorAll('.num-kv').length >= 6 && /会員3人/.test(sum.textContent.replace(/\s+/g, '')) && /頻度の未記入 1人/.test(sum.textContent), sum && sum.textContent);
  ok('消化率・平均単価（1回あたりの報酬）・1人あたりの実施', st && st.textContent.replace(/\s+/g, '') === '消化率（予約済み÷あるべき）58%平均単価（1回あたりの報酬）¥2,0001人あたりの実施2.5回', st && st.textContent);
  const list = [...on.doc.querySelectorAll('[data-num="members-list"] .num-mrow')];
  ok('会員ごとの今月は未予約の多い順・名前は名簿から・契約と報酬の単価', list.length === 3 && /会員B 様/.test(list[0].textContent) && /契約月額 ・ 報酬 ¥2,000\/回/.test(list[0].textContent.replace(/\s+(?=月額)/, '')), list.map((x) => x.textContent).join(' / '));
  ok('推移の段は出さない（後半）', !/推移/.test(on.doc.getElementById('numRoot').textContent));
  on.doc.querySelector('.num-back').click(); await settle();
  ok('戻るは自分のタブへ', !!on.doc.querySelector('[data-num="target"]') && !on.doc.querySelector('[data-num="members-list"]'));
}

// ================================================================ 店舗タブ（トレーナー全員・モック⑫）・全員タブ（オーナー・モック⑪）
const TRS = [{ trainerId: 't1', name: '<b>甲</b>', ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, members: 3, unbooked: 5 },
  { trainerId: 't2', name: '乙', ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, target: 4, booked: 4, done: 3, upcoming: 1, unbooked: 0, members: 1, freqMissing: 0 },
  { trainerId: 't3', name: '丙', ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, target: 20, booked: 10, done: 6, upcoming: 4, unbooked: 10, members: 5 }];
const SALES = { state: 'ok', total: 1200000, monthly: 1000000, ticket: 150000, other: 50000, unresolved: 3 };
{
  const STORE = { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 90, upcoming: 40, byType: { '通常': 80, '招待': 2 }, unknown: 24, prevSameDay: 85 }, members: { state: 'ok', count: 60, plus: 0, minus: 0 },
    sales: SALES, target: { ...TG, rows: undefined, yen: undefined, yenExcluded: undefined, target: 36, booked: 21, unbooked: 15, trainers: TRS } };
  const { w, doc } = boot({ reply: (b) => (b.action === 'n_store' ? STORE : { ...BASE, target: TG }) });
  w.NumbersUI.open('store'); await settle();
  const root = doc.getElementById('numRoot');
  const tot = doc.querySelector('[data-num="store-total"]');
  ok('店舗タブ：一番上に「12月の合計（店舗）」（総数・予約済み・未予約）', tot && /12月の合計（店舗）/.test(tot.textContent) && tot.querySelector('[data-num="target-total"] .v').textContent === '36回' && tot.querySelector('[data-num="unbooked"]').textContent === '15回');
  const sa = tot.querySelector('[data-num="sales"]');
  ok('店舗の売上の見込み（月額／回数券／その他）・確認中 N件は淡い紺の札', sa && sa.textContent.replace(/\s+/g, '') === '売上の見込み（店舗）¥1,200,000月額の売上¥1,000,000回数券の売上¥150,000その他の売上¥50,000' && [...tot.querySelectorAll('.num-chip')].some((x) => x.textContent === '確認中 3件は売上に含まない'), sa && sa.textContent);
  ok('店舗タブに報酬の行・担当ごとの金額を出さない', !/報酬/.test(root.textContent) && !/¥/.test(doc.querySelector('[data-num="trainer-unbooked"]').textContent));
  const rows = [...doc.querySelectorAll('[data-num="trainer-unbooked"] .num-trow')];
  ok('担当ごとの未予約は多い順（丙 10 → 甲 5 → 乙 0）・名前は文字として', rows.map((x) => x.getAttribute('data-tid')).join(',') === 't3,t1,t2' && rows[1].textContent.includes('<b>') && !rows[1].querySelector('b'));
  ok('未予約は 24px・注意の色、0 は紺で「取り切り」', rows[0].querySelector('.n').textContent === '未予約 10' && !rows[0].querySelector('.n').classList.contains('zero') && rows[2].querySelector('.n').classList.contains('zero') && /取り切り/.test(rows[2].querySelector('.n').textContent)
    && /\.num-trow \.n\{[^}]*font-size:24px[^}]*color:#bb4630/.test(SRC) && /\.num-trow \.n\.zero\{color:#243b66/.test(SRC));
  ok('各行に棒と「あるべき・実施済み・予約・会員 N人」', !!rows[0].querySelector('.num-bar') && rows[0].querySelector('.meta').textContent === 'あるべき 20実施済み 6予約 4会員 5人頻度の未記入 1', rows[0].querySelector('.meta').textContent);
  ok('トレーナーの店舗タブの担当の行は押せない', rows.every((x) => x.tagName !== 'BUTTON'));
  const unk = doc.querySelector('[data-num="ss-unknown"]');
  ok('種別の分からない予定 N（注意の色）・招待はその他', unk && unk.textContent.replace(/\s+/g, '') === '種別の分からない予定24件' && unk.querySelector('.v').classList.contains('num-ub') && /その他2回/.test(doc.querySelector('[data-num="sessions"]').textContent.replace(/\s+/g, '')));
  const H = { ...STORE, sales: { state: 'hidden' } };
  const h = boot({ reply: (b) => (b.action === 'n_store' ? H : BASE) });
  h.w.NumbersUI.open('store'); await settle();
  ok('売上を隠す回（hidden）は売上の行を出さない', !h.doc.querySelector('[data-num="sales"]'));
  const S2 = { ...STORE, sales: { state: 'stale' } };
  const s2 = boot({ reply: (b) => (b.action === 'n_store' ? S2 : BASE) });
  s2.w.NumbersUI.open('store'); await settle();
  ok('売上が出せないときは「—」（I-NUM2）', s2.doc.querySelector('[data-num="sales"]').textContent.replace(/\s+/g, '') === '売上の見込み（店舗）—');
}
{
  const t1 = { trainerId: 't1', name: '甲', sessions: { state: 'ok', done: 1, upcoming: 2 }, members: { state: 'ok', count: 3, plus: 1, minus: 0 },
    target: { ...TG }, estimate: { state: 'ok', amount: 1000, unresolved: 0 } };
  const q = { trainerId: '?', name: '?', sessions: { state: 'ok', done: 2, upcoming: 0 }, target: { ...TG, target: 4, unbooked: 4, rows: [] } };
  const ALL = { success: true, month: '2026-12', now: NOW, trainers: [t1, q], reconcile: [],
    store: { sessions: { state: 'ok', done: 90, upcoming: 40 }, members: { state: 'ok', count: 60 }, estimate: { state: 'ok', amount: 900000, unresolved: 2 }, closed: { state: 'ok', month: '2026-11', amount: 800000 }, sales: SALES, target: { ...TG, rows: undefined } } };
  const o = boot({ owner: true, reply: (b) => (b.action === 'n_all' ? ALL : { ...BASE, target: TG }) });
  o.w.__t.renderCustomerList(); await settle();
  o.w.NumbersUI.open('all'); await settle();
  const root = o.doc.getElementById('numRoot');
  const cards = [...root.querySelector('.num-wrap').children].map((x) => x.getAttribute('data-num')).filter(Boolean);
  ok('全員タブの並び：今月の合計（店舗）→ 担当ごとの未予約 → 担当ごとの報酬', cards.join(',') === 'store-total,trainer-unbooked,all', cards.join(','));
  const st = root.querySelector('[data-num="store-total"]');
  const parts = ['target-total', 'booked', 'unbooked-band', 'sales', 'store-reward'].map((k) => st.querySelector('[data-num="' + k + '"]'));
  ok('並び：総数 → 予約済み → 未予約 → 売上の見込み（店舗）→ 報酬', parts.every(Boolean) && parts.every((x, i) => i === 0 || (parts[i - 1].compareDocumentPosition(x) & o.w.Node.DOCUMENT_POSITION_FOLLOWING)));
  ok('報酬：報酬の見込み（支払い）・未予約の分の報酬・11月の報酬（確定）・確認中 N件は含まない', st.querySelector('[data-num="store-reward"]').textContent.replace(/\s+/g, '') === '報酬の見込み（支払い）¥900,000未予約の分の報酬¥10,00011月の報酬（確定）✓¥800,000' && /確認中 2件は含まない/.test(st.textContent), st.querySelector('[data-num="store-reward"]').textContent);
  ok('全員タブ：¥ の数字には必ず「報酬」か「売上」（同じ行に）', [...root.querySelectorAll('.num-kv, .num-amt, .num-row > span')].filter((x) => /¥/.test(x.textContent)).every((x) => /報酬|売上/.test(x.textContent)), [...root.querySelectorAll('.num-kv, .num-amt, .num-row > span')].filter((x) => /¥/.test(x.textContent) && !/報酬|売上/.test(x.textContent)).map((x) => x.textContent).join(' / '));
  const tr = [...root.querySelectorAll('[data-num="trainer-unbooked"] .num-trow')];
  ok('担当なしの行（オーナーだけ）・多い順', tr.map((x) => x.getAttribute('data-tid')).join(',') === 't1,?' && /担当なし/.test(tr[1].textContent));
  tr[0].click(); await settle();
  const ml = [...o.doc.querySelectorAll('[data-num="members-list"] .num-mrow')];
  ok('担当の行を押すとその担当の会員ごと（名前は名簿から）', ml.length === 3 && /会員B 様/.test(ml[0].textContent) && /甲/.test(o.doc.querySelector('[data-num="members-summary"]').textContent));
  o.doc.querySelector('.num-back').click(); await settle();
  ok('戻るは全員タブへ', !!o.doc.querySelector('[data-num="store-total"]') && !o.doc.querySelector('[data-num="members-list"]'));
  const ALL0 = { ...ALL, store: { sessions: ALL.store.sessions, members: ALL.store.members } };
  const o0 = boot({ owner: true, reply: (b) => (b.action === 'n_all' ? ALL0 : BASE) });
  o0.w.NumbersUI.open('all'); await settle();
  ok('target が無い（off）なら店舗の合計・担当ごとの未予約を出さない', !o0.doc.querySelector('[data-num="store-total"]') && !o0.doc.querySelector('[data-num="trainer-unbooked"]'));
}

// ================================================================ PT の確定配色と大きさ・改行
{
  const css = (SRC.match(/var css = \[([\s\S]*?)\]\.join/) || [])[1] || '';
  ok('黄色系（#d9a400・#fff1cc・#fffaf0・#6b4e00）を使わない', !/#d9a400|#fff1cc|#fffaf0|#6b4e00/i.test(SRC));
  const sizes = [...css.matchAll(/font-size:(\d+)px/g)].map((m) => Number(m[1]));
  ok('字の大きさは 12・14・16・17・24 だけ', sizes.length > 0 && sizes.every((n) => [12, 14, 16, 17, 24].includes(n)), sizes.join(','));
  const bold = [...css.matchAll(/([^'{}]+)\{[^}]*font-weight:700/g)].map((m) => m[1].trim());
  ok('太字は見出し・名前・主の数字だけ', bold.every((s) => /num-big|num-amt|\.nm|num-h\b|num-h2|num-head b|\.top \.v|num-band \.v|num-trow \.n|num-go/.test(s)), bold.join(' | '));
  const colors = [...new Set([...css.matchAll(/#[0-9a-f]{3,6}\b/gi)].map((m) => m[0].toLowerCase()))];
  const PT = ['#fafbfc', '#fff', '#dde3ea', '#e7ebf0', '#1c2321', '#5b6661', '#243b66', '#3f5b8f', '#edf2fb', '#f3ecdc', '#6b5427', '#fff0ea', '#bb4630', '#8692a6'];
  ok('色は PT の確定の値だけ', colors.every((c) => PT.includes(c)), colors.filter((c) => !PT.includes(c)).join(','));
  const coral = [...css.matchAll(/([^'{}]+)\{[^}]*(?:color|background):#(?:bb4630|fff0ea)/g)].map((m) => m[1].trim());
  ok('注意の色は未予約と種別の分からない予定だけ（num-ub・未予約の帯・担当ごとの未予約・num-warn＝読めない）', coral.every((s) => /num-ub|num-band\.ub|num-trow \.n|num-warn/.test(s)), coral.join(' | '));
  ok('「項目名 … 数字」の行は折り返さない（言葉は nowrap・名前の側だけ縮む）', /\.num-kv \.k\{[^}]*white-space:nowrap[^}]*text-overflow:ellipsis/.test(css) && /\.num-kv \.v\{[^}]*white-space:nowrap/.test(css) && /\.num-band \.k\{[^}]*white-space:nowrap/.test(css));
  ok('押す場所は 44px 以上（入口・戻る・タブ・詳しく・担当の行・担当会員 ›・?）', /\.num-entry\{[^}]*min-height:48px/.test(css) && /\.num-back\{[^}]*min-height:44px/.test(css) && /\.num-tab\{[^}]*min-height:44px/.test(css) && /\.num-trow\{[^}]*min-height:44px/.test(css) && /\.num-go\{[^}]*min-height:44px/.test(css) && /\.num-q\{[^}]*min-height:44px/.test(css));
}
ok('index.html：一覧の後に NumbersUI.rows を呼ぶ・numbers.js の版を上げた', /if \(window\.NumbersUI && NumbersUI\.rows\) NumbersUI\.rows\(_cards, custList,/.test(HTML) && /numbers\.js\?v=2026-12-18b/.test(HTML) && /NUMBERS_BUILD = '2026-12-18b'/.test(SRC));
console.log(`liff-numbers-target: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
