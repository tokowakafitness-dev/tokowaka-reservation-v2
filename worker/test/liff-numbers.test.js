// 設計84 段1 の画面（liff/numbers.js）を jsdom で通す検査
//   実行: node worker/test/liff-numbers.test.js
//   NUMBERS off（503）なら入口も画面も出さない／見込みと確定は別の部品（枠・札・記号・I-NUM3）／古い欄は「—」（I-NUM2）／
//   トレーナーに「全員」のタブを出さない／名前は文字として入る／押す場所 44px／index.html の配線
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
const SRC = readFileSync(join(ROOT, 'liff/numbers.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
function win(opt) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="box"><p id="first">x</p></div></body></html>', { runScripts: 'outside-only', url: 'https://reservation.example/' });
  const w = dom.window; const calls = [];
  w.eval(`var idToken = 'tok'; var EDGE_URL = 'https://w.example'; var state = { _isOwner: ${!!opt.owner} }; var liff = { getIDToken: function(){ return 'tok'; } };`);
  w.fetch = (url, o) => { const b = JSON.parse(o.body); calls.push(b); return Promise.resolve({ json: () => Promise.resolve(opt.reply(b)) }); };
  w.eval(SRC);
  return { w, calls, doc: w.document };
}
const NOW = Date.UTC(2026, 11, 14, 5, 0);
const MINE = { success: true, month: '2026-12', now: NOW,
  sessions: { state: 'ok', src: 'billing', updatedAt: NOW, done: 32, upcoming: 18, byType: { '通常': 20, 'モニター': 4, '体験': 3, 'HPB体験': 1, '振替': 2, 'ペア': 2 }, prevSameDay: 29 },
  estimate: { state: 'ok', amount: 412000, doneAmount: 250000, unresolved: 2, unitFallback: 0, transferProvisional: 1 },
  closed: { state: 'ok', month: '2026-11', amount: 380000, closedAt: Date.UTC(2026, 11, 3, 1, 0) },
  members: { state: 'ok', count: 18, plus: 2, minus: 1 } };

// ---- off なら何も出さない ----
{
  const { w, doc } = win({ reply: () => ({ success: false, code: 'NUMBERS_OFF' }) });
  w.NumbersUI.entry(doc.getElementById('box')); await settle();
  ok('NUMBERS off：入口を出さない', !doc.querySelector('[data-num-entry]') && !doc.getElementById('numRoot'));
}
// ---- 入口と自分のタブ ----
{
  const { w, doc, calls } = win({ reply: (b) => (b.action === 'n_mine' ? MINE : { success: true, month: '2026-12', now: NOW, sessions: { state: 'ok', done: 90, upcoming: 40, byType: {} }, members: { state: 'partial', count: 60 } }) });
  w.NumbersUI.entry(doc.getElementById('box')); await settle();
  const e = doc.querySelector('[data-num-entry]');
  ok('入口は一覧の最上段に1行（済・予約）', e && doc.getElementById('box').firstChild === e && /済\s*32/.test(e.textContent.replace(/\s+/g, ' ')) && /予約\s*18/.test(e.textContent), e && e.textContent);
  e.click(); await settle();
  const root = doc.getElementById('numRoot');
  ok('押すと数値の画面（自分）', !!root && calls.filter((c) => c.action === 'n_mine').length === 1, String(calls.length));
  const est = root.querySelector('[data-num="estimate"]'), fix = root.querySelector('[data-num="closed"]');
  ok('見込みは点線の部品・「見込み」の札・「〜」', est && est.classList.contains('num-est') && !est.classList.contains('num-fix') && /見込み/.test(est.textContent) && /〜¥412,000/.test(est.textContent), est && est.className);
  ok('確定は実線の部品・「確定 ✓」の札・締めた日', fix && fix.classList.contains('num-fix') && !fix.classList.contains('num-est') && /確定 ✓/.test(fix.textContent) && /12\/03 締め/.test(fix.textContent) && /¥380,000/.test(fix.textContent), fix && fix.textContent);
  ok('見込みが確定より上（位置で分ける）', est.compareDocumentPosition(fix) & w.Node.DOCUMENT_POSITION_FOLLOWING);
  ok('種類別（通常＝通常＋モニター・体験＝体験＋HPB 体験・ペアは1回）を1行に1つ', /通常24回体験4回振替2回ペア2回/.test(root.querySelector('[data-num="sessions"]').textContent.replace(/\s+/g, '')), root.querySelector('[data-num="sessions"]').textContent);
  ok('前月の同じ日まで（実施）との差', /前月の同じ日まで（実施）29回（\+3）/.test(root.querySelector('[data-num="ss-prev"]').textContent));
  const amt = est.querySelector('[data-num="amount"]');
  ok('確認中があるときは金額と同じ行に「確認中 2件は含まず」', amt && /〜¥412,000/.test(amt.textContent) && /確認中 2件は含まず/.test(amt.textContent), amt && amt.textContent);
  ok('暫定の振替の数を見込みの金額の行に（関門② 2周目 4）', /暫定の振替 1件/.test(amt.textContent));
  ok('確認中があるときは見込みの札が確認中の色（num-chk・淡い紺＝注意の色は使わない）', est.classList.contains('num-chk') && /\.num-est\.num-chk \.num-tag\{background:#fff;color:#243b66/.test(SRC));
  ok('トレーナーには「経営」のタブを出さない（下のタブ）', !doc.querySelector('#numTabs [data-num-tab="all"]') && !!doc.querySelector('#numTabs [data-num-tab="store"]'));
  doc.querySelector('#numTabs [data-num-tab="store"]').click(); await settle();
  ok('店舗のタブ：件数と会員だけ（金額の部品なし）', !doc.querySelector('[data-num="estimate"]') && !doc.querySelector('[data-num="closed"]') && /90/.test(doc.getElementById('numRoot').textContent));
  ok('店舗のタブ：1日の写しが無ければ増減は「—」', /今月 —/.test(doc.querySelector('[data-num="members"]').textContent));
}
// ---- 確認中が0なら「含まず」も確認中の色も出さない ----
{
  const zero = { ...MINE, estimate: { ...MINE.estimate, unresolved: 0 } };
  const { w, doc } = win({ reply: () => zero });
  w.NumbersUI.open('mine', zero); await settle();
  const est = doc.querySelector('[data-num="estimate"]');
  ok('確認中0：「含まず」を出さない・ふつうの見込みの色', !/含まず/.test(est.textContent) && !est.classList.contains('num-chk'));
}
// ---- 古い・隠す ----
{
  const stale = { ...MINE, sessions: { state: 'stale', updatedAt: NOW - 5 * 3600000 }, estimate: { state: 'hidden' }, closed: { state: 'waiting', month: '2026-11' } };
  const { w, doc } = win({ reply: () => stale });
  w.NumbersUI.open('mine', stale); await settle();
  const root = doc.getElementById('numRoot');
  ok('件数が古いときは「—」と最終の時刻（数字を描かない）', /—/.test(root.querySelector('[data-num="sessions"]').textContent) && !/32/.test(root.textContent) && /最終 12\/14 09:00/.test(root.textContent), root.textContent);
  ok('見込みを出さない（hidden）', !root.querySelector('[data-num="estimate"]'));
  ok('締め待ち', /締め待ち/.test(root.querySelector('[data-num="closed"]').textContent));
}
// ---- オーナー：全員のタブ ----
{
  const ALL = { success: true, month: '2026-12', now: NOW, trainers: [{ trainerId: 't1', name: '<b>テスト</b>甲', sessions: { state: 'ok', done: 1, upcoming: 2 }, estimate: { state: 'ok', amount: 1000, unresolved: 0 }, closed: { state: 'ok', amount: 900 }, members: { count: 3 } },
    { trainerId: 't2', name: 'テスト乙', sessions: { state: 'ok', done: 1, upcoming: 0 }, estimate: { state: 'ok', amount: 500, unresolved: 3 } },
    { trainerId: '?', name: '?', sessions: { state: 'ok', done: 2, upcoming: 0 } }], reconcile: [{ month_key: '2026-11', kind: 'reward', trainer_key: 't1', state: 'blocked', diff_yen: -500, amount_diff_n: 1, worker_only_n: 0, billing_only_n: 0, no_key_n: 0 }] };
  const { w, doc } = win({ owner: true, reply: (b) => (b.action === 'n_all' ? ALL : MINE) });
  w.NumbersUI.open('mine', MINE); await settle();
  doc.querySelector('[data-num-tab="all"]').click(); await settle();
  const r1 = doc.querySelector('[data-tid="t1"]');
  ok('オーナーには経営のタブ・名前は文字として入る', r1 && r1.textContent.includes('<b>') && !r1.querySelector('b'));
  ok('担当なし（?）は担当ごとの報酬に出さない（管理へ）', !doc.querySelector('[data-num="all"] [data-tid="?"]'));
  const er = doc.querySelector('[data-tid="t2"]');
  ok('担当ごとの報酬：確認中があれば同じ行に「確認中 N件は含まず」（淡い紺の札・関門② 2周目 3）', er && [...er.querySelectorAll('.num-chip')].some((x) => x.textContent === '確認中 3件は含まず') && /報酬 ¥500/.test(er.querySelector('[data-num="est-row"]').textContent), er && er.outerHTML);
  const e1 = doc.querySelector('[data-tid="t1"]');
  ok('担当ごとの報酬：確認中0なら札も文言も無し', e1 && !e1.querySelector('.num-chip') && !/含まず/.test(e1.textContent));
  ok('答え合わせの差（オーナーだけ）', /差 報酬 ¥-500/.test(doc.querySelector('[data-num="reconcile"]').textContent));
}
// ---- 44px・配線 ----
ok('押す場所は 44px 以上（入口・戻る・タブ・?）', /\.num-entry\{[^}]*min-height:48px/.test(SRC) && /\.num-back\{[^}]*min-height:44px/.test(SRC) && /\.num-tab\{[^}]*min-height:44px/.test(SRC) && /\.num-q\{[^}]*min-height:44px/.test(SRC));
ok('index.html：numbers.js を読み、一覧で入口を呼ぶ', /<script src="numbers\.js\?v=[^"]+"><\/script>/.test(HTML) && /(if \(window\.NumbersUI\) NumbersUI\.entry\(box\);|var _numP = window\.NumbersUI \? NumbersUI\.entry\(box\) : null;)/.test(HTML));
ok('名前を innerHTML で入れない', !/innerHTML\s*=\s*[^'"]/.test(SRC.replace(/innerHTML = ''/g, '')));
console.log(`liff-numbers: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
