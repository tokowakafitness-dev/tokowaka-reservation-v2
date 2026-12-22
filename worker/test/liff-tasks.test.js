// 設計113 タスク連携の画面（liff/tasks.js）を jsdom で通す検査
//   実行: node worker/test/liff-tasks.test.js
//   ・TASK_HUB が閉じている（503）なら何も出さない・タブも出さない／ホームのシートは同じ中身なら1日1回・中身が変われば再び・localStorage が投げても出る
//   ・名前・本文は文字として入る／お客様の一覧：タスクのある方を上に・件数の印／依頼を作る：本文に選んだ会員の名前があれば［送る］の1回目は送らず塗る
//   ・書き込みに clientReqId／index.html と numbers.js の配線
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
const SRC = readFileSync(join(ROOT, 'liff/tasks.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const NUM = readFileSync(join(ROOT, 'liff/numbers.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

function win(opt) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="box"></div></body></html>', { runScripts: 'outside-only', url: 'https://reservation.example/' + (opt.q || '') });
  const w = dom.window;
  const calls = [];
  w.eval(`var idToken = 'tok'; var EDGE_URL = 'https://w.example'; var state = { _isOwner: ${!!opt.owner} }; var liff = { getIDToken: function(){ return 'tok'; } };`);
  w.fetch = (url, o) => { const b = JSON.parse(o.body); calls.push(b); const r = opt.reply(b); return Promise.resolve({ json: () => Promise.resolve(r) }); };
  if (opt.badStorage) Object.defineProperty(w, 'localStorage', { get() { throw new Error('blocked'); } });
  w.eval(SRC);
  return { w, calls, doc: w.document };
}
const OFF = () => ({ success: false, code: 'TASK_HUB_OFF' });
const item = (o) => ({ occId: 'o1', taskId: 'k1', rev: 1, state: 'open', taskBody: '<b>見本の依頼</b>', due: '2026-12-20', overdue: true, n: 1, money: false, holiday: false, returnCount: 0, section: 'overdue', ...o });
const HOME = { success: true, today: '2026-12-21', me: 't1', items: [item()], people: [{ trainerId: 'OWN', name: '見本店主', owner: true }, { trainerId: 't1', name: '見本一郎' }] };

// ---- 閉じていれば何も出さない
{
  const { w, doc, calls } = win({ reply: OFF });
  await w.TasksUI.home(); await settle();
  ok('閉じている：シートも出ず、有効にならない（タブを出さない）', !doc.getElementById('tkSheet') && w.TasksUI.enabled() === false && calls.length === 1);
  w.TasksUI.flags([], doc.getElementById('box')); w.TasksUI.member('C1', 'テスト 太郎', doc.getElementById('box')); await settle();
  ok('閉じている：一覧の印・詳細の欄は呼びもしない', calls.length === 1);
}
// ---- シートは1日1回・中身が変われば再び
{
  let reply = HOME;
  const { w, doc } = win({ reply: () => reply });
  await w.TasksUI.home(); await settle();
  const sh = doc.getElementById('tkSheet');
  ok('シートが出る・有効になる', !!sh && w.TasksUI.enabled() === true);
  ok('本文は文字として入る（HTML にしない）', sh && sh.textContent.includes('<b>見本の依頼</b>') && !sh.querySelector('b'));
  ok('期限切れの見出し', sh && /期限切れ/.test(sh.textContent));
  sh.parentNode.removeChild(sh);
  await w.TasksUI.home(); await settle();
  ok('同じ中身なら同じ日に2回目は出ない', !doc.getElementById('tkSheet'));
  reply = { ...HOME, items: [item(), item({ occId: 'o2', section: 'returned', state: 'open', returnCount: 1, overdue: false })] };
  await w.TasksUI.home(); await settle();
  ok('中身が変われば再び出る', !!doc.getElementById('tkSheet'));
  ok('差し戻しの見出し', /差し戻し/.test(doc.getElementById('tkSheet').textContent));
}
{
  const { w, doc } = win({ reply: () => HOME, badStorage: true });
  await w.TasksUI.home(); await settle();
  ok('localStorage が投げても出る', !!doc.getElementById('tkSheet'));
}
// ---- お客様の一覧：タスクのある方を上に・印は数だけ
{
  const { w, doc } = win({ reply: (b) => (b.action === 't_flags' ? { success: true, counts: { C3: 2, C2: 1 }, overdue: { C3: true } } : HOME) });
  await w.TasksUI.home(); await settle();
  const list = doc.getElementById('box');
  const cards = ['C1', 'C2', 'C3', 'C4'].map((cid) => { const b = doc.createElement('button'); b.className = 'srow'; const n = doc.createElement('span'); n.className = 'nm'; n.textContent = cid; b.appendChild(n); list.appendChild(b); return { cid, el: b }; });
  w.TasksUI.flags(cards, list); await settle();
  const order = Array.from(list.children).map((e) => e.querySelector('.nm').firstChild.textContent);
  ok('タスクのある方が上（中の順は今のまま）', order.join() === 'C2,C3,C1,C4', order.join());
  ok('期限切れの方の印はコーラル', /tk-cnt o/.test(cards[2].el.querySelector('[data-tk-badge]').className) && cards[2].el.textContent.includes('タスク 2'));
}
// ---- 依頼を作る：本文に選んだ会員の名前
{
  const { w, doc, calls } = win({ reply: (b) => (b.action === 't_save' ? { success: true, taskId: 'k9', occIds: ['o9'] } : b.action === 't_list' ? { success: true, items: [] } : HOME) });
  await w.TasksUI.home(); await settle();
  w.TasksUI.openCreate({ customerId: 'C1', customerName: '甲野 一郎' }); await settle();
  const root = doc.getElementById('tkRoot');
  const pill = Array.from(root.querySelectorAll('.tk-pill')).find((b) => b.textContent === '見本店主'); pill.click();
  root.querySelector('textarea').value = '甲野一郎様の休会の件';
  const send = root.querySelector('.tk-head .tk-btn.pri');
  send.click(); await settle();
  ok('名前があれば［送る］の1回目は送らない', !calls.some((c) => c.action === 't_save'));
  ok('名前の部分を塗る・ボタンが［このまま送る］', send.textContent === 'このまま送る' && root.querySelector('.tk-mark') && root.querySelector('.tk-mark').textContent === '甲野一郎');
  ok('説明の文を出さない（塗った本文と同じ文字だけ）', root.querySelector('.tk-marked').textContent === '甲野一郎様の休会の件');
  send.click(); await settle();
  const sv = calls.find((c) => c.action === 't_save');
  ok('2回目で送る・clientReqId つき・担当と会員', sv && /^t[0-9a-f]{24}$/.test(sv.clientReqId) && sv.assigneeId === 'OWN' && sv.customerId === 'C1' && sv.recurrence === 'once', JSON.stringify(sv));
}
// ---- 直し1（2026-12-22）：宛先の候補・お金・契約のスイッチ・「?」・失敗の知らせ・打つ間のタブ
const PEOPLE3 = [{ trainerId: 't1', name: '見本一郎' }, { trainerId: 'OWN', name: '見本店主', owner: true }, { trainerId: 't2', name: '見本二郎' }];
{
  const OWNHOME = { ...HOME, me: 'OWN', items: [], people: PEOPLE3 };
  let saveReply = { success: false, code: 'BAD_REQUEST' };
  const { w, doc, calls } = win({ owner: true, reply: (b) => (b.action === 't_save' ? saveReply : b.action === 't_list' ? { success: true, items: [] } : OWNHOME) });
  await w.TasksUI.home(); await settle();
  w.TasksUI.openCreate({}); await settle();
  const root = doc.getElementById('tkRoot');
  const whoPills = () => Array.from(root.querySelectorAll('.tk-fld')[0].querySelectorAll('.tk-pill')).map((b) => b.textContent);
  ok('★直し1 オーナー：宛先に在籍のトレーナー1人ずつ＋トレーナー全員（自分は出さない）', whoPills().join() === '見本一郎,見本二郎,トレーナー全員', whoPills().join());
  ok('直し1 オーナー：既定は誰も選ばない', root.querySelectorAll('.tk-fld')[0].querySelectorAll('.tk-pill.on').length === 0);
  const subShown = () => /誰か1人/.test(root.textContent);
  ok('直し1［誰か1人］［全員それぞれ］はトレーナー全員を選ぶまで出ない', !subShown());
  Array.from(root.querySelectorAll('.tk-pill')).find((b) => b.textContent === 'トレーナー全員').click(); await settle();
  ok('直し1 トレーナー全員を選ぶと出る', subShown());
  Array.from(root.querySelectorAll('.tk-pill')).find((b) => b.textContent === '見本二郎').click(); await settle();
  ok('直し1 1人を選ぶと消える', !subShown());
  //   宛先なしで［送る］：送らず、宛先の題を注意の色に（文は出さない）
  w.TasksUI.openCreate({}); await settle();
  const r2 = doc.getElementById('tkRoot');
  r2.querySelector('textarea').value = '見本の本文';
  const before = r2.textContent;
  r2.querySelector('.tk-head .tk-btn.pri').click(); await settle();
  ok('★直し1 宛先なしの［送る］は送らず、宛先の題を注意の色に（説明の文は足さない）', !calls.some((c) => c.action === 't_save') && r2.querySelector('.tk-need') && r2.textContent === before);
  //   お金・契約：スイッチ・「?」は題の中（すぐ右）
  const tg = r2.querySelector('.tk-tg');
  ok('★直し1 お金・契約はスイッチ（role=switch・オン／オフの字を出さない）', tg && tg.getAttribute('role') === 'switch' && tg.getAttribute('aria-checked') === 'false' && !/オフ|オン/.test(r2.textContent));
  ok('★直し1「?」は題「お金・契約」の要素の中（すぐ右）', !!r2.querySelector('.tk-sw .tk-k .tk-help'));
  tg.click();
  ok('直し1 スイッチを押すとオン', tg.getAttribute('aria-checked') === 'true' && /\bon\b/.test(tg.className));
  Array.from(r2.querySelectorAll('.tk-pill')).find((b) => b.textContent === '見本一郎').click(); await settle();
  r2.querySelector('.tk-head .tk-btn.pri').click(); await settle();
  const sv = calls.find((c) => c.action === 't_save');
  ok('★直し1 範囲の外のトレーナー宛てでも送る（needsConfirm・assigneeId）', sv && sv.assigneeId === 't1' && sv.needsConfirm === true && sv.assigneeKind === 'one', JSON.stringify(sv));
  await new Promise((r) => setTimeout(r, 3200));
  const tt = doc.getElementById('tkToast');
  ok('★直し1 失敗の知らせは消えない（3秒たっても残る）・押すと消える', tt && /送れませんでした/.test(tt.textContent) && (tt.click(), !doc.getElementById('tkToast')));
  //   打つ間は下のタブを隠す
  const ta = r2.querySelector('textarea');
  ta.dispatchEvent(new w.FocusEvent('focusin', { bubbles: true }));
  ok('★直し1 文字の欄に入ると body.tk-kb（下のタブを隠す）', doc.body.classList.contains('tk-kb'));
  ta.dispatchEvent(new w.FocusEvent('focusout', { bubbles: true }));
  ok('直し1 欄を出ると戻す', !doc.body.classList.contains('tk-kb'));
  ok('直し1 CSS：tk-kb で #numTabs を隠し、画面の下を 0 に', /body\.tk-kb #numTabs\{display:none!important\}body\.tk-kb \.tk-root\{bottom:0!important\}/.test(SRC));
}
{
  //   トレーナー：既定はオーナー（モック）・オーナーが先頭
  const { w, doc } = win({ reply: () => ({ ...HOME, people: PEOPLE3 }) });
  await w.TasksUI.home(); await settle();
  w.TasksUI.openCreate({}); await settle();
  const root = doc.getElementById('tkRoot');
  const ps = Array.from(root.querySelectorAll('.tk-fld')[0].querySelectorAll('.tk-pill'));
  ok('★直し1 トレーナー：オーナーが先頭で既定で選ばれる・自分は出ない', ps.map((b) => b.textContent).join() === '見本店主,見本二郎,トレーナー全員' && /\bon\b/.test(ps[0].className), ps.map((b) => b.textContent + ':' + b.className).join());
}
ok('★直し1 ボタンの列は縮めて字をはみ出させない（min-width:0 をやめ折り返す）', /\.tk-btns \.tk-btn\{flex:1 0 auto\}/.test(SRC) && !/\.tk-btns \.tk-btn\{[^}]*min-width:0/.test(SRC));
ok('★関門② 「?」の押せる範囲が題名に重ならない（負の余白は上下だけ・題名との間 0・丸は左に 6px）', /\.tk-help\{width:44px;height:44px;margin:-12px 0;[^}]*padding:0 0 0 6px/.test(SRC) && /\.tk-sw \.tk-k\{[^}]*gap:0/.test(SRC) && !/\.tk-help\{[^}]*margin:-12px;/.test(SRC));
ok('直し1 10秒で［もう一度］（一覧と1件）', (SRC.match(/loading\(w, function/g) || []).length === 2 && /btn\('もう一度', 'tk-btn', again\)/.test(SRC));
// ---- 名前の判定は Worker と同じ（表は task-hub-name.test.js）・配線
ok('nameInBody：名だけでは塗らない', (() => { const { w } = win({ reply: OFF }); return w.TasksUI.nameInBody('太郎さんへ', 'テスト 太郎') === false; })());
ok('押せる大きさ 44px（ボタン・タブ・ピル・スイッチ・「?」）', /\.tk-btn\{min-height:44px/.test(SRC) && /\.tk-tabs button\{flex:1;min-height:44px/.test(SRC) && /\.tk-pill\{min-height:44px/.test(SRC) && /\.tk-tg\{[^}]*height:44px/.test(SRC) && /\.tk-help\{width:44px;height:44px/.test(SRC));
ok('入力の文字 16px', /\.tk-inp\{[^}]*font-size:16px/.test(SRC));
ok('index.html：tasks.js を読む・ホーム・詳細・戻る・一覧の印の配線', /<script src="tasks\.js\?v=/.test(HTML) && /TasksUI\.home\(\)/.test(HTML) && /TasksUI\.member\(customerId, name, box\)/.test(HTML)
  && /TasksUI\.back && TasksUI\.back\(\)/.test(HTML) && /TasksUI\.flags\(_cards, custList\)/.test(HTML));
ok('numbers.js：下のタブにタスク（t_home が通ったときだけ）', /\{ id: 'task', label: 'タスク', ext: true \}/.test(NUM) && /t\.ext && !\(window\.TasksUI && TasksUI\.enabled/.test(NUM));
ok('画面に内部の記号を出さない（状態の語は日本語の表から）', !/textContent = .*\b(open|doing|snoozed)\b/.test(SRC));

console.log(`\n${fail ? '❌' : '✅'} タスク連携の画面（liff/tasks.js） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
