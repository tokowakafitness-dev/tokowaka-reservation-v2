// 設計90 段2〜3 の画面（liff/trial.js・numbers.js の体験のタブ）を jsdom で入口から通す検査
//   実行: node worker/test/liff-trial.test.js
//   招待の1画面（?inv=・liff.state に包まれた ?inv=）：名前と電話を入れて送る値の鍵＝検証の鍵（憲法 §8-3）・使えない券・会員／
//   トレーナーの行（off なら出さない）・結果の入力は最大3タップ・検討中のチップは30日を超えない・押す場所 44px・index.html の配線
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
const SRC = readFileSync(join(ROOT, 'liff/trial.js'), 'utf8');
const NUM = readFileSync(join(ROOT, 'liff/numbers.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const GAS = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const INV = 'Abcdefghijklmnopqrstuvwxyz0123456789_-AbCd';
function win(opt = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="box"><button id="first">x</button></div></body></html>', { runScripts: 'outside-only', url: opt.url || 'https://reservation.example/liff/' });
  const w = dom.window; const calls = [];
  w.eval(`var state = { trainerId: 'A' }; var liff = { getFriendship: function(){ return Promise.resolve({ friendFlag: ${opt.friend === false ? 'false' : 'true'} }); }, isApiAvailable: function(){ return false; } };
          function _adminBuildISO(d, t){ return d && t ? d + 'T' + t + ':00+09:00' : ''; }`);
  w.api = (p) => { calls.push(p); return Promise.resolve(opt.reply ? opt.reply(p) : { success: false, code: 'NOT_OPEN' }); };
  w.alert = () => {};
  w.eval(SRC);
  return { w, calls, doc: w.document };
}

console.log('=== 招待の1画面（お客様） ===');
{
  const { w } = win({ url: 'https://reservation.example/liff/?inv=' + INV });
  ok('I1 ?inv= を読む', w.TrialUI.invParam() === INV);
  const { w: w2 } = win({ url: 'https://reservation.example/liff/?liff.state=' + encodeURIComponent('?inv=' + INV) });
  ok('I2 liff.state に包まれた ?inv= も読む', w2.TrialUI.invParam() === INV);
  const { w: w3 } = win({ url: 'https://reservation.example/liff/?inv=short' });
  ok('I3 形の違う inv は読まない', w3.TrialUI.invParam() === '');
}
{
  const { w, doc, calls } = win({ friend: false, reply: (p) => (p.action === 'line_trialInviteOpen' ? { success: true, state: 'open', startLabel: '12/9（水）14:00〜15:00', trainerName: 'テスト 一郎', place: 'テストジム' } : (p.action === 'line_trialInviteConfirm' ? { success: true } : {})) });
  w.TrialUI.openInvite(INV); await settle();
  ok('F1 日時・担当・入力欄・ボタン', /12\/9（水）14:00〜15:00/.test(doc.body.textContent) && doc.getElementById('triLast') && doc.getElementById('triFirst') && doc.getElementById('triPhone') && doc.querySelector('[data-tri="confirm"]'));
  ok('F2 友だちでなければ友だち追加を出す', /友だち追加/.test(doc.querySelector('[data-tri="friend"]').textContent));
  ok('F3 金額を書かない', !/円|無料|[0-9０-９]+\s*(円|yen)/.test(doc.body.textContent));
  // 2026-12-16 オーナー決定：［この日時で予約する］の近くに料金は担当へ確認の1行（金額は書かない）
  const fee = doc.querySelector('[data-tri="fee"]');
  ok('FE1 ★料金は担当へ確認の1行が在る（文はオーナー決定のとおり）', fee && fee.textContent === '体験の料金は、担当トレーナーにご確認ください。', fee && fee.textContent);
  ok('FE2 ★その1行は［この日時で予約する］の近く（プライバシーの1行の直前＝ボタンの2つ上）', fee && fee.nextElementSibling === doc.querySelector('[data-tri="privacy"]') && fee.nextElementSibling.nextElementSibling === doc.querySelector('[data-tri="confirm"]'));
  // 決定0258/0259：確定のボタンのすぐ上に1行とリンク（同意のチェックは付けない）
  const pp = doc.querySelector('[data-tri="privacy"]');
  ok('PP1 ★プライバシーポリシーの1行が［この日時で予約する］のすぐ上にある', pp && pp.nextElementSibling === doc.querySelector('[data-tri="confirm"]'), pp ? String(pp.nextElementSibling && pp.nextElementSibling.outerHTML).slice(0, 80) : '1行が無い');
  ok('PP2 文はオーナー承認のとおり', pp && pp.textContent === 'ご入力いただいた情報は、プライバシーポリシーに従って取り扱います。', pp && pp.textContent);
  const pa = pp && pp.querySelector('a');
  ok('PP3 ★リンク先は本番のポリシー・新しいタブ', pa && pa.textContent === 'プライバシーポリシー' && pa.getAttribute('href') === 'https://tokowaka-gym.com/privacy-policy.html' && pa.getAttribute('target') === '_blank' && /noopener/.test(pa.getAttribute('rel') || ''), pa && pa.outerHTML);
  ok('PP4 同意のチェックを足していない', !doc.querySelector('input[type="checkbox"]'));
  ok('PP5 リンクの押す場所は 44px 以上', /\.tri-note a\{[^}]*min-height:44px/.test(SRC));
  doc.querySelector('[data-tri="confirm"]').click(); await settle();
  ok('F4 空のまま押すと「姓をご入力ください」・送らない', /姓をご入力ください/.test(doc.querySelector('[data-tri="err"]').textContent) && !calls.some((c) => c.action === 'line_trialInviteConfirm'));
  doc.getElementById('triLast').value = '甲野'; doc.getElementById('triFirst').value = '太郎'; doc.getElementById('triPhone').value = '090-0000-0000';
  doc.querySelector('[data-tri="confirm"]').click(); await settle();
  const c = calls.find((x) => x.action === 'line_trialInviteConfirm');
  ok('F5 ★全部入れると送る・送る値の鍵は GAS が読む鍵（lastName・firstName・phone・inv）', c && c.lastName === '甲野' && c.firstName === '太郎' && c.phone === '090-0000-0000' && c.inv === INV, JSON.stringify(c));
  ok('F6 完了の1枚', doc.querySelector('[data-tri="done"]') && /承りました/.test(doc.querySelector('[data-tri="done"]').textContent));
  const LBsrc = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
  ok('F7 ★GAS の入口が同じ鍵を読む（params.lastName・firstName・phone・inv）', /trialInviteConfirm\(lineUserId, \{ inv: params\.inv, lastName: params\.lastName, firstName: params\.firstName, phone: params\.phone \}\)/.test(LBsrc));
  ok('F8 検証：電話が短い・名が空', w.TrialUI._check({ lastName: 'a', firstName: '', phone: '09000000000' }) === '名をご入力ください' && w.TrialUI._check({ lastName: 'a', firstName: 'b', phone: '0900' }) === '電話番号をご確認ください' && w.TrialUI._check({ lastName: 'a', firstName: 'b', phone: '090-0000-0000' }) === '');
}
{
  const { w, doc } = win({ reply: () => ({ success: true, state: 'invalid' }) });
  w.TrialUI.openInvite(INV); await settle();
  ok('V1 使えない券は1文と［公式 LINE で問い合わせる］', /この招待は使えません/.test(doc.body.textContent) && /公式 LINE で問い合わせる/.test(doc.body.textContent) && !doc.getElementById('triLast'));
  const { w: w2, doc: d2 } = win({ reply: () => ({ success: true, state: 'member' }) });
  w2.TrialUI.openInvite(INV); await settle();
  ok('V2 会員は通常のご予約へ', /会員の方は通常のご予約/.test(d2.body.textContent) && !d2.getElementById('triLast'));
}

{
  // LINE の中では外のブラウザで開く（LIFF の中で開くと戻れなくなる）
  const { w, doc } = win({ reply: (p) => (p.action === 'line_trialInviteOpen' ? { success: true, state: 'open', startLabel: '12/9（水）14:00〜15:00' } : {}) });
  w.eval('liff.isInClient = function(){ return true; }; liff.openWindow = function(o){ window.__opened = o; };');
  w.TrialUI.openInvite(INV); await settle();
  const a = doc.querySelector('[data-tri="privacy"] a');
  const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true });
  a.dispatchEvent(ev);
  ok('PP6 LINE の中では liff.openWindow（external）で開く', w.__opened && w.__opened.url === 'https://tokowaka-gym.com/privacy-policy.html' && w.__opened.external === true && ev.defaultPrevented, JSON.stringify(w.__opened));
  const { w: w2, doc: d2 } = win({ reply: (p) => (p.action === 'line_trialInviteOpen' ? { success: true, state: 'open', startLabel: 'x' } : {}) });
  w2.eval('liff.isInClient = function(){ return false; }; liff.openWindow = function(o){ window.__opened = o; };');
  w2.TrialUI.openInvite(INV); await settle();
  const ev2 = new w2.MouseEvent('click', { bubbles: true, cancelable: true });
  d2.querySelector('[data-tri="privacy"] a').dispatchEvent(ev2);
  ok('PP7 LINE の外（Web）ではふつうのリンクのまま', !w2.__opened && !ev2.defaultPrevented);
}

console.log('=== トレーナーの行 ===');
{
  const { w, doc } = win({ reply: () => ({ success: false, code: 'NOT_OPEN' }) });
  w.TrialUI.entry(doc.getElementById('box')); await settle();
  ok('E1 ★off（NOT_OPEN）なら何も出さない', !doc.querySelector('[data-tri-row]') && !doc.querySelector('[data-tri-entry]'));
  const { w: w2, doc: d2 } = win({ reply: () => ({ success: true, invite: true, result: true, inviting: 2, results: 1 }) });
  w2.TrialUI.entry(d2.getElementById('box')); await settle();
  ok('E2 招待中 n・体験の結果 n の行', /招待中\s*2/.test(d2.querySelector('[data-tri-row="invite"]').textContent) && /体験の結果\s*1/.test(d2.querySelector('[data-tri-row="result"]').textContent));
}

console.log('=== 招待URLを作る（枠を作るの画面） ===');
{
  const { w, doc, calls } = win({ reply: (p) => (p.action === 'line_trialHome' ? { success: true, invite: true, result: false, inviting: 0, results: 0 } : { success: true, url: 'https://liff.line.me/x?inv=' + INV, expiresLabel: '12/8（火）17:00', startLabel: '12/9（水）14:00〜15:00' }) });
  w.TrialUI.entry(doc.getElementById('box')); await settle();
  doc.body.insertAdjacentHTML('beforeend', '<div id="card"><div id="ahKindSeg"><button data-kind="体験">体験</button><button data-kind="通常">通常</button></div><select id="ahKind"><option value="体験">体験</option><option value="通常">通常</option></select><input id="ahDate" value="2026-12-09"><input id="ahTime" value="14:00"><select id="ahTrainer"><option value="A">A</option></select></div><div id="bar"></div>');
  w.TrialUI.holdAddon(doc.getElementById('card'), doc.getElementById('bar'));
  const b = doc.querySelector('[data-tri="invite-make"]');
  ok('H1 種別が体験のとき［招待URLを作る］が出る', b && b.style.display !== 'none');
  doc.getElementById('ahKind').value = '通常'; doc.querySelector('[data-kind="通常"]').click(); await settle();
  ok('H2 種別が体験でなければ隠す', b.style.display === 'none');
  doc.getElementById('ahKind').value = '体験'; doc.querySelector('[data-kind="体験"]').click(); await settle();
  b.click(); await settle();
  const c = calls.find((x) => x.action === 'line_trialInviteCreate');
  ok('H3 作る：担当と日時を送る（名前は送らない）', c && c.trainerId === 'A' && c.startISO === '2026-12-09T14:00:00+09:00' && !('customerName' in c));
  ok('H4 URL と期限を出す・［コピー］', /12\/8（火）17:00 まで/.test(doc.body.textContent) && /inv=/.test(doc.querySelector('[data-tri="url"]').textContent) && /コピー/.test(doc.body.textContent));
}

{
  // 3時間を切って招待を作れないときの案内は、実物のボタン名を指す
  const alerts = [];
  const { w, doc } = win({ reply: (p) => (p.action === 'line_trialHome' ? { success: true, invite: true, result: false, inviting: 0, results: 0 } : { success: false, code: 'TOO_LATE' }) });
  w.alert = (m) => alerts.push(m);
  w.TrialUI.entry(doc.getElementById('box')); await settle();
  doc.body.insertAdjacentHTML('beforeend', '<div id="card"><select id="ahKind"><option value="体験">体験</option></select><input id="ahDate" value="2026-12-09"><input id="ahTime" value="14:00"><select id="ahTrainer"><option value="A">A</option></select></div><div id="bar"></div>');
  w.TrialUI.holdAddon(doc.getElementById('card'), doc.getElementById('bar'));
  doc.querySelector('[data-tri="invite-make"]').click(); await settle();
  const label = (HTML.match(/submit\.className='btn'; submit\.textContent='([^']+)'/) || [])[1];
  ok('H5 ★作れないとき（TOO_LATE）の案内が、枠を作るの実物のボタン名を指す', label === 'この内容で予約枠を作る' && alerts.length === 1 && alerts[0].includes('［' + label + '］'), JSON.stringify({ label, alerts }));
  ok('H6 無いボタン名［お名前で押さえる］を出さない', !/お名前で押さえる/.test(SRC));
}

console.log('=== 招待URLの［コピー］の反応（2026-12-15 オーナー指示） ===');
async function urlScreen() {
  const URL1 = 'https://liff.line.me/x?inv=' + INV;
  const { w, doc } = win({ reply: (p) => (p.action === 'line_trialHome' ? { success: true, invite: true, result: false, inviting: 0, results: 0 } : { success: true, url: URL1, expiresLabel: '12/9（水）11:00', startLabel: '12/9（水）14:00〜15:15' }) });
  w.TrialUI.entry(doc.getElementById('box')); await settle();
  doc.body.insertAdjacentHTML('beforeend', '<div id="card"><select id="ahKind"><option value="体験">体験</option></select><input id="ahDate" value="2026-12-09"><input id="ahTime" value="14:00"><select id="ahTrainer"><option value="A">A</option></select></div><div id="bar"></div>');
  w.TrialUI.holdAddon(doc.getElementById('card'), doc.getElementById('bar'));
  doc.querySelector('[data-tri="invite-make"]').click(); await settle();
  // 画面の中の setTimeout を手で進める（2秒を待たない）
  const timers = []; w.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; }; w.clearTimeout = () => {};
  return { w, doc, URL1, timers, copy: () => doc.querySelector('[data-tri="copy"]') };
}
function setClipboard(w, impl) { Object.defineProperty(w.navigator, 'clipboard', { value: impl, configurable: true }); }
{
  const { w, doc, URL1, timers, copy } = await urlScreen();
  const wrote = []; setClipboard(w, { writeText: (t) => { wrote.push(t); return Promise.resolve(); } });
  ok('C0 ［コピー］がある・押す前は「コピー」', copy() && copy().textContent === 'コピー');
  copy().click(); await settle();
  ok('C1 ★押すと URL を書き込み、文字が「✓ コピーしました」・色が変わる', wrote[0] === URL1 && copy().textContent === '✓ コピーしました' && copy().classList.contains('tri-copied'), JSON.stringify({ wrote, t: copy().textContent, c: copy().className }));
  const t = doc.getElementById('triToast');
  ok('C2 ★画面の下に知らせ「URLをコピーしました」', t && t.textContent === 'URLをコピーしました' && /\.tri-toast\{position:fixed;[^}]*bottom:16px/.test(SRC));
  ok('C3 色は CSS に在る（緑の地・白い字）', /button\.tri-copied\{background:#1f7a4d/.test(SRC));
  const back = timers.filter((x) => x.ms === 2000);
  ok('C4 戻すのは2秒後', back.length === 2, JSON.stringify(timers.map((x) => x.ms)));
  back.forEach((x) => x.fn());
  ok('C5 ★2秒で「コピー」に戻り・色も戻り・知らせも消える', copy().textContent === 'コピー' && !copy().classList.contains('tri-copied') && !doc.getElementById('triToast'));
  ok('C6 成功では長押しの案内を出さない', !doc.querySelector('[data-tri="copy-fail"]'));
}
{
  // clipboard が断られた → execCommand('copy') で成功
  const { w, doc, copy } = await urlScreen();
  setClipboard(w, { writeText: () => Promise.reject(new Error('NotAllowed')) });
  const ex = []; doc.execCommand = (c) => { ex.push(c); return true; };
  copy().click(); await settle();
  ok('C7 ★clipboard が断られたら execCommand で写して成功の反応', ex[0] === 'copy' && copy().textContent === '✓ コピーしました' && !doc.querySelector('textarea'), JSON.stringify(ex));
}
{
  // clipboard が無い・execCommand も失敗 → URL を全部選んで「長押しでコピーしてください」
  const { w, doc, URL1, copy } = await urlScreen();
  setClipboard(w, undefined);
  doc.execCommand = () => false;
  copy().click(); await settle();
  const f = doc.querySelector('[data-tri="copy-fail"]');
  ok('C8 ★コピーできないときは「長押しでコピーしてください」', f && f.textContent === '長押しでコピーしてください');
  ok('C9 ★URL の文字が全部選ばれている', String(w.getSelection()) === URL1, String(w.getSelection()));
  ok('C10 失敗で「✓ コピーしました」を出さない・知らせも出さない', copy().textContent === 'コピー' && !doc.getElementById('triToast'));
  copy().click(); await settle();
  ok('C11 続けて押しても案内は1つ', doc.querySelectorAll('[data-tri="copy-fail"]').length === 1);
  setClipboard(w, { writeText: () => Promise.resolve() });
  copy().click(); await settle();
  ok('C12 後で写せたら案内を消して成功の反応', !doc.querySelector('[data-tri="copy-fail"]') && copy().textContent === '✓ コピーしました');
  ok('C13 URL は長押しで全部選べる（user-select:all）', /\.tri-url\{[^}]*user-select:all/.test(SRC));
}

console.log('=== 結果の入力（手元で選び、最後の［保存］1回で送る・手引き B20） ===');
function resWin(items, saveReply) {
  const saves = [];
  const r = win({ reply: (p) => {
    if (p.action === 'line_trialResultList') return { success: true, items, reasons: [{ key: 'price', label: '料金' }, { key: 'other', label: 'その他' }] };
    if (p.action === 'line_trialResultSave') { saves.push(p); return saveReply ? saveReply(p) : { success: true, rev: (p.rev || 1) + 1, undoable: true }; }
    return { success: true };
  } });
  return Object.assign(r, { saves });
}
{
  const items = [{ trialId: 'EV1', name: '甲野 花子', startLabel: '12/7（月）10:00', attended: '', outcome: '', rev: 1, choices: [{ days: 3, day: '2026-12-10' }, { days: 7, day: '2026-12-14' }] }];
  const { w, doc, saves } = resWin(items);
  w.TrialUI.openResults(); await settle();
  const card = doc.querySelector('[data-tri-item="EV1"]');
  const btns = (sel) => Array.from(card.querySelectorAll(sel + ' button'));
  const saveBtn = () => card.querySelector('[data-tri="save"]');
  const note = () => card.querySelector('[data-tri="note"]');
  ok('R1 1件＝1枚・［来た］［来なかった］・［保存］は1つで、何も選ばない間は押せない', card && btns('[data-tri="attend"]').map((b) => b.textContent).join('|') === '来た|来なかった' && card.querySelectorAll('[data-tri="save"]').length === 1 && saveBtn().disabled === true);
  btns('[data-tri="attend"]')[1].click(); await settle();
  ok('R2 ★［来なかった］を押しても送らない（手元で選ぶだけ）・［保存］が押せる', saves.length === 0 && saveBtn().disabled === false);
  btns('[data-tri="attend"]')[0].click();
  ok('R3 ［来た］に選び直すと、入会／検討中／見送りを選ぶまで［保存］は押せない', saveBtn().disabled === true && card.querySelector('[data-tri="outcome"]').style.display === '');
  btns('[data-tri="outcome"]')[1].click(); await settle();
  const chips = btns('[data-tri="recheck"]');
  ok('R4 ★検討中を押しても送らない・チップは渡された選択肢だけ（30日を超える2週間後は出ない）・1週間後が選ばれた状態', saves.length === 0 && chips.map((b) => b.textContent).join('|') === '3日後|1週間後' && chips[1].className === 'on' && saveBtn().disabled === false);
  chips[0].click(); await settle();
  ok('R5 チップを選んでも送らない', saves.length === 0 && chips[0].className === 'on');
  btns('[data-tri="outcome"]')[2].click();
  ok('RM1 ★見送り：理由を選ぶ前は［保存］を押せない・ひとことの欄は出ない・チップは隠れる', saveBtn().disabled === true && note().style.display === 'none' && card.querySelector('[data-tri="recheck"]').style.display === 'none');
  saveBtn().click(); await settle();
  ok('RM2 0個で押しても送らない', saves.length === 0);
  card.querySelector('[data-reason="price"]').click();
  ok('RM3 理由を押しただけでは保存しない・［保存］が押せる', saves.length === 0 && saveBtn().disabled === false && card.querySelector('[data-reason="price"]').className === 'on');
  card.querySelector('[data-reason="other"]').click();
  ok('RM4 ★［その他］を選んだときだけひとことの欄（最大100字）', note().style.display === '' && note().maxLength === 100);
  card.querySelector('[data-reason="other"]').click();
  ok('RM5 もう一度押すと外れる・ひとことの欄も消える', card.querySelector('[data-reason="other"]').className === '' && note().style.display === 'none');
  card.querySelector('[data-reason="other"]').click();
  note().value = '架空のひとこと';
  saveBtn().click();
  ok('R6 ★送っている間はそのカードだけ「保存中」・［保存］を押せない', card.getAttribute('data-saving') === '1' && card.querySelector('[data-tri="status"]').textContent === '保存中' && saveBtn().disabled === true);
  await settle();
  ok('R7 ★［保存］の1回で全部をまとめて送る（来た・見送り・理由・ひとこと・rev）・送る鍵は GAS が読む鍵', saves.length === 1 && saves[0].attended === 'yes' && saves[0].outcome === 'declined' && saves[0].reasons === 'price,other' && saves[0].reasonNote === '架空のひとこと' && saves[0].reason === 'price' && saves[0].rev === 1 && !('tag' in saves[0]), JSON.stringify(saves));
  ok('R8 保存後に5秒の［元に戻す］・「保存中」は消える', /元に戻す/.test(doc.getElementById('triUndo').textContent) && card.getAttribute('data-saving') === null);
}
{
  //   保存中にほかのカードは止めない
  const items = [{ trialId: 'A1', name: '', startLabel: 'x', attended: '', outcome: '', rev: 1, choices: [] }, { trialId: 'A2', name: '', startLabel: 'y', attended: '', outcome: '', rev: 1, choices: [] }];
  let release; const hold = new Promise((r) => { release = r; });
  const saves = [];
  const { w, doc } = win({ reply: (p) => {
    if (p.action === 'line_trialResultList') return { success: true, items, reasons: [] };
    if (p.action === 'line_trialResultSave') { saves.push(p); return p.trialId === 'A1' ? hold.then(() => ({ success: true, rev: 2, undoable: true })) : { success: true, rev: 2, undoable: true }; }
    return { success: true };
  } });
  w.TrialUI.openResults(); await settle();
  const c1 = doc.querySelector('[data-tri-item="A1"]'), c2 = doc.querySelector('[data-tri-item="A2"]');
  c1.querySelectorAll('[data-tri="attend"] button')[1].click(); c1.querySelector('[data-tri="save"]').click(); await settle();
  c2.querySelectorAll('[data-tri="attend"] button')[1].click(); c2.querySelector('[data-tri="save"]').click(); await settle();
  ok('R9 ★1枚目が保存中でも2枚目は選べて保存できる', c1.getAttribute('data-saving') === '1' && saves.length === 2 && saves[1].trialId === 'A2' && c2.getAttribute('data-saving') === null);
  release(); await settle();
  ok('R10 1枚目の返事が来たら「保存中」が消える', c1.getAttribute('data-saving') === null);
}
{
  //   ［その他］を外したらひとことは送らない・字数で断られたら案内してまた押せる
  const items = [{ trialId: 'EV2', name: '', startLabel: 'x', attended: 'yes', outcome: '', rev: 1, choices: [] }];
  const { w, doc, saves } = resWin(items, () => ({ success: false, code: 'NOTE_TOO_LONG' }));
  const alerts = []; w.alert = (m) => alerts.push(m);
  w.TrialUI.openResults(); await settle();
  const card = doc.querySelector('[data-tri-item="EV2"]');
  card.querySelectorAll('[data-tri="outcome"] button')[2].click();
  card.querySelector('[data-reason="other"]').click();
  card.querySelector('[data-tri="note"]').value = '残っている文';
  card.querySelector('[data-reason="other"]').click();
  card.querySelector('[data-reason="price"]').click();
  card.querySelector('[data-tri="save"]').click(); await settle();
  ok('RM6 ［その他］を外したらひとことは送らない', saves.length === 1 && saves[0].reasons === 'price' && saves[0].reasonNote === '', JSON.stringify(saves));
  //   ★反映の順の両立：古い GAS（main 7380f50 の trialResultSave の受け方の身代わり＝reason だけを読み、許す鍵1つでなければ BAD_REQUEST）
  const OLD_KEYS = ['price', 'access', 'schedule', 'effect', 'other_gym', 'family', 'other'];
  const oldGas = (p) => { const reason = String(p.reason || ''); if (p.outcome === 'declined' && !OLD_KEYS.includes(reason)) return { success: false, code: 'BAD_REQUEST' }; return { success: true, saved: reason }; };
  ok('RM8 ★古い GAS でも見送りを断られず、選んだうちの1つ目が保存される', oldGas(saves[0]).success === true && oldGas(saves[0]).saved === 'price', JSON.stringify(saves[0]));
  ok('RM7 上限を超えたと断られたら字数を案内し、［保存］をまた押せる', alerts.length === 1 && /100字まで/.test(alerts[0]) && card.querySelector('[data-tri="save"]').disabled === false, JSON.stringify(alerts));
}
{
  //   ★古い GAS（tag を読まない）に当たったら、結果を書いた後に trialTagSave で2回目を送る
  const items = [{ trialId: 'EV3', name: '', startLabel: 'x', attended: '', outcome: '', rev: 4, choices: [], tag: 'lp' }];
  const calls = [];
  const { w, doc } = win({ reply: (p) => {
    calls.push(p);
    if (p.action === 'line_trialResultList') return { success: true, items, reasons: [], owner: true, tags: [{ key: 'lp', label: 'LPの体験', reward: true }, { key: 'referral', label: '紹介の体験', reward: false }, { key: 'not_trial', label: '体験ではない', reward: false }] };
    if (p.action === 'line_trialResultSave') return { success: true, rev: 5, undoable: true };   // tagSaved が無い＝古い GAS
    if (p.action === 'line_trialTagSave') return { success: true, rev: 6, hidden: false };
    return { success: true };
  } });
  w.TrialUI.openResults(); await settle();
  const card = doc.querySelector('[data-tri-item="EV3"]');
  card.querySelector('[data-tri="tag"]').click(); doc.querySelector('[data-tri="tag-pick"] [data-tag="referral"]').click();
  card.querySelectorAll('[data-tri="attend"] button')[1].click();
  card.querySelector('[data-tri="save"]').click(); await settle();
  const rs = calls.filter((c) => c.action === 'line_trialResultSave'), ts = calls.filter((c) => c.action === 'line_trialTagSave');
  ok('R11 ★結果とタグは trialResultSave の1回（tag も送る）', rs.length === 1 && rs[0].tag === 'referral' && rs[0].attended === 'no');
  ok('R12 ★古い GAS（tagSaved なし）なら trialTagSave で2回目（新しい rev）', ts.length === 1 && ts[0].tag === 'referral' && ts[0].rev === 5);
}
{
  //   ★関門② 高3：古い GAS で結果は書けたがタグの2回目が落ちた＝「結果は保存しました。タグは…」・タグは前の値で選び直せる・結果の［元に戻す］は1回目の rev で効く
  const items = [{ trialId: 'EV4', name: '', startLabel: 'x', attended: '', outcome: '', rev: 4, choices: [], tag: 'lp' }];
  const calls = []; const alerts = [];
  const TAGS = [{ key: 'lp', label: 'LPの体験', reward: true }, { key: 'referral', label: '紹介の体験', reward: false }];
  const { w, doc } = win({ reply: (p) => {
    calls.push(p);
    if (p.action === 'line_trialResultList') return { success: true, items, reasons: [], owner: true, tags: TAGS };
    if (p.action === 'line_trialResultSave') return { success: true, rev: 5, undoable: true };   // 古い GAS（tagSaved なし）
    if (p.action === 'line_trialTagSave') return { success: false, code: 'BUSY' };
    if (p.action === 'line_trialResultUndo') return { success: true, rev: 6 };
    return { success: true };
  } });
  w.alert = (m) => alerts.push(m);
  w.TrialUI.openResults(); await settle();
  const card = doc.querySelector('[data-tri-item="EV4"]');
  card.querySelector('[data-tri="tag"]').click(); doc.querySelector('[data-tri="tag-pick"] [data-tag="referral"]').click();
  card.querySelectorAll('[data-tri="attend"] button')[1].click();
  card.querySelector('[data-tri="save"]').click(); await settle();
  const stx = card.querySelector('[data-tri="status"]').textContent;
  ok('R13 ★2回目のタグが落ちても「保存できませんでした」と出さない・結果は保存した・タグは選び直す', alerts.length === 0 && stx === '結果は保存しました。タグは保存できませんでした（もう一度選んでください）' && card.getAttribute('data-saved') === 'no' && card.getAttribute('data-tag-failed') === '1', JSON.stringify({ alerts, stx }));
  ok('R13b タグのチップは前の値（LPの体験）に戻り、もう一度選べる', card.querySelector('[data-tri="tag"]').textContent === 'LPの体験' && card.querySelector('[data-tri="tag"]').disabled !== true);
  const ub = [...doc.querySelectorAll('#triUndo button')].find((b) => b.textContent === '元に戻す');
  ok('R13c ★結果の［元に戻す］が出て、1回目の rev（5）で送る', !!ub);
  if (ub) { ub.click(); await settle(); }
  const un = calls.filter((c) => c.action === 'line_trialResultUndo');
  ok('R13d 元に戻すは trialResultUndo（rev 5）', un.length === 1 && un[0].rev === 5 && un[0].trialId === 'EV4', JSON.stringify(un));
}
{
  //   関門② 中4（判断：最小＝手引き B7 の範囲として受け入れる）：5秒の間に別のカードを保存すると［元に戻す］は最後の保存の分だけ。
  //     前のカードは保存した値を見せたまま開いていて、選び直して［保存］すれば直せる（画面に新しい文は足さない）
  const items = [{ trialId: 'U1', name: '', startLabel: 'x', attended: '', outcome: '', rev: 1, choices: [] }, { trialId: 'U2', name: '', startLabel: 'y', attended: '', outcome: '', rev: 1, choices: [] }];
  const { w, doc, saves } = resWin(items);
  const undos = []; const api0 = w.api; w.api = (p) => { if (p.action === 'line_trialResultUndo') undos.push(p); return api0(p); };
  w.TrialUI.openResults(); await settle();
  const c1 = doc.querySelector('[data-tri-item="U1"]'), c2 = doc.querySelector('[data-tri-item="U2"]');
  c1.querySelectorAll('[data-tri="attend"] button')[1].click(); c1.querySelector('[data-tri="save"]').click(); await settle();
  c2.querySelectorAll('[data-tri="attend"] button')[1].click(); c2.querySelector('[data-tri="save"]').click(); await settle();
  ok('R14 ［元に戻す］は1つだけ（最後に保存したカードの分）', doc.querySelectorAll('#triUndo').length === 1);
  [...doc.querySelectorAll('#triUndo button')].find((b) => b.textContent === '元に戻す').click(); await settle();
  ok('R14b 押すと2枚目を戻す', undos.length === 1 && undos[0].trialId === 'U2');
  c1.querySelectorAll('[data-tri="attend"] button')[0].click();
  c1.querySelectorAll('[data-tri="outcome"] button')[0].click();
  ok('R14d ★前のカードで選び直すと［保存］が押せ、新しい rev で送る', c1.querySelector('[data-tri="save"]').disabled === false && (c1.querySelector('[data-tri="save"]').click(), true));
  await settle();
  ok('R14e 選び直しは1回目の返事の rev（2）で送る', saves.length === 3 && saves[2].trialId === 'U1' && saves[2].rev === 2 && saves[2].outcome === 'joined', JSON.stringify(saves[2]));
}
{
  //   対象外の箱のタグのチップ：その場で保存（B20 の例外にしない）・送る間はそのチップだけ「保存中」
  let release; const hold = new Promise((r) => { release = r; });
  const TAGS = [{ key: 'lp', label: 'LPの体験', reward: true }, { key: 'not_trial', label: '体験ではない', reward: false }];
  const { w, doc, calls } = win({ reply: (p) => {
    if (p.action === 'line_trialResultList') return { success: true, items: [], reasons: [], owner: true, tags: TAGS, excluded: [{ trialId: 'X1', startLabel: 'x', tag: 'not_trial', rev: 3 }] };
    if (p.action === 'line_trialTagSave') return hold.then(() => ({ success: true, rev: 4, hidden: false }));
    return { success: true };
  } });
  w.TrialUI.openResults(); await settle();
  const ch = doc.querySelector('[data-tri-excl="X1"] [data-tri="tag"]');
  ch.click(); doc.querySelector('[data-tri="tag-pick"] [data-tag="lp"]').click(); await settle();
  ok('EX1 ★送る間はそのチップが「保存中」・押せない', ch.textContent === '保存中' && ch.disabled === true && ch.getAttribute('data-saving') === '1');
  ch.click(); await settle();
  ok('EX2 保存中に押しても2回目を送らない', calls.filter((c) => c.action === 'line_trialTagSave').length === 1 && !doc.querySelector('[data-tri="tag-pick"]'));
  release(); await settle();
  ok('EX3 返事が来たら外れる（報酬ありになった行は箱から消える）', !doc.querySelector('[data-tri-excl="X1"]'));
}

console.log('=== 招待の一覧の［取り消す］：確定済みだけ押す前に確かめる（2026-12-16 オーナー決定） ===');
async function inviteList(answer) {
  const asks = [];
  const { w, doc, calls } = win({ reply: (p) => (p.action === 'line_trialInviteList' ? { success: true, invites: [
    { ticketId: 'T-open', status: 'open', startLabel: '12/17（木）10:00〜11:30', expiresLabel: '12/16（水）17:00', trainerName: 'テスト 一郎' },
    { ticketId: 'T-used', status: 'used', startLabel: '12/16（水）16:45〜18:15', name: '甲野 太郎', trainerName: 'テスト 一郎' }] } : (p.action === 'line_trialInviteRevoke' ? { success: true, status: 'cancelled' } : {})) });
  w.confirm = (m) => { asks.push(m); return answer; };
  w.TrialUI.openInviteList(); await settle();
  const del = (id) => [...doc.querySelector('[data-tri-ticket="' + id + '"]').querySelectorAll('button')].find((b) => b.textContent === '取り消す');
  return { w, doc, calls, asks, del };
}
{
  const { doc, calls, asks, del } = await inviteList(false);
  del('T-used').click(); await settle();
  ok('RV1 ★確定済みは押す前に確かめる（名前・開始の日時・LINE が届く）', asks.length === 1 && asks[0] === '甲野 太郎様 12/16（水）16:45 の体験を取り消します。お客様に取り消しの LINE が届きます。', JSON.stringify(asks));
  ok('RV2 ★確かめでやめたら何も送らない・カードは残る', !calls.some((c) => c.action === 'line_trialInviteRevoke') && !!doc.querySelector('[data-tri-ticket="T-used"]') && del('T-used').disabled === false);
  del('T-open').click(); await settle();
  ok('RV3 ★確定前の招待は今どおり確かめない（そのまま取り消す）', asks.length === 1 && calls.filter((c) => c.action === 'line_trialInviteRevoke').length === 1 && calls.find((c) => c.action === 'line_trialInviteRevoke').ticketId === 'T-open');
}
{
  const { calls, asks, del } = await inviteList(true);
  del('T-used').click(); await settle();
  ok('RV4 確かめで［OK］なら取り消しを送る', asks.length === 1 && calls.filter((c) => c.action === 'line_trialInviteRevoke').length === 1 && calls.find((c) => c.action === 'line_trialInviteRevoke').ticketId === 'T-used');
}

console.log('=== 招待の一覧の［日時を変える］（設計119） ===');
const START_USED = Date.UTC(2026, 11, 16, 16 - 9, 45), START_OPEN = Date.UTC(2026, 11, 17, 10 - 9, 0);
async function moveList(o = {}) {
  const { w, doc, calls } = win({ reply: (p) => {
    if (p.action === 'line_trialInviteList') return { success: true, move: o.move !== false, invites: [
      { ticketId: 'T-open', status: 'open', startLabel: '12/17（木）10:00〜11:15', startAt: START_OPEN, expiresLabel: '12/16（水）17:00', trainerName: 'テスト 一郎' },
      { ticketId: 'T-used', status: 'used', startLabel: '12/16（水）16:45〜18:00', startAt: START_USED, name: '甲野 太郎', trainerName: 'テスト 一郎' },
      { ticketId: 'T-rep', status: 'repair_required', startLabel: '12/18（金）10:00〜11:15', startAt: START_OPEN + 86400000, name: '甲野 花子', trainerName: 'テスト 一郎' }] };
    if (p.action === 'line_trialInviteMove') return o.moveReply ? o.moveReply(p) : { success: true, status: 'used', startLabel: '12/18（金）15:00〜16:15', notice: 'sent' };
    return {};
  } });
  w.TrialUI.openInviteList(); await settle();
  const card = (id) => doc.querySelector('[data-tri-ticket="' + id + '"]');
  const q = (id, k) => card(id).querySelector('[data-tri="' + k + '"]');
  const set = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('input')); };
  return { w, doc, calls, card, q, set };
}
{
  const { calls, card, q, set, doc } = await moveList();
  ok('MV1 ★［日時を変える］は招待中と確定だけ（直し中には出さない）', !!q('T-open', 'move') && !!q('T-used', 'move') && !q('T-rep', 'move'));
  q('T-used', 'move').click(); await settle();
  ok('MV2 日付と時刻は今の開始で埋まる（日本時間）・読み上げは午前／午後と24時間の両方', q('T-used', 'move-date').value === '2026-12-16' && q('T-used', 'move-time').value === '16:45'
     && q('T-used', 'move-say').textContent === '→ 12月16日(水) 午後4:45　［16:45］', q('T-used', 'move-say').textContent);
  set(q('T-used', 'move-date'), '2026-12-18'); set(q('T-used', 'move-time'), '15:00');
  ok('MV3 入れ直すと読み上げも変わる', q('T-used', 'move-say').textContent === '→ 12月18日(金) 午後3:00　［15:00］');
  ok('MV3b 押す前は何も送らない', !calls.some((c) => c.action === 'line_trialInviteMove'));
  q('T-used', 'move-next').click(); await settle();
  ok('MV4 ★確認の1段：変更前 → 変更後の1行と［変えてお客様に知らせる］（説明文は書かない）', q('T-used', 'move-ask').textContent === '12/16（水）16:45 → 12/18（金）15:00' && q('T-used', 'move-go').textContent === '変えてお客様に知らせる'
     && !calls.some((c) => c.action === 'line_trialInviteMove'));
  q('T-used', 'move-go').click(); await settle();
  const mv = calls.filter((c) => c.action === 'line_trialInviteMove');
  ok('MV5 ★送る中身：券と日本時間の ISO だけ', mv.length === 1 && mv[0].ticketId === 'T-used' && mv[0].startISO === '2026-12-18T15:00:00+09:00' && Object.keys(mv[0]).sort().join() === 'action,startISO,ticketId', JSON.stringify(mv));
  ok('MV6 成功：カードの日時が新しくなり、入力の段は閉じる・取り消すは残る', card('T-used').querySelector('.tri-when').textContent === '12/18（金）15:00〜16:15' && q('T-used', 'move-panel').style.display === 'none'
     && [...card('T-used').querySelectorAll('button')].some((b) => b.textContent === '取り消す') && /変えました/.test(doc.body.textContent));
  q('T-open', 'move').click(); await settle(); q('T-open', 'move-next').click(); await settle();
  ok('MV7 招待中のボタンは［変える］', q('T-open', 'move-go').textContent === '変える');
  [...card('T-open').querySelectorAll('button')].find((b) => b.textContent === 'やめる').click(); await settle();
  ok('MV7b ［やめる］で閉じ、送らない', q('T-open', 'move-panel').style.display === 'none' && calls.filter((c) => c.action === 'line_trialInviteMove').length === 1);
}
{
  const { q, card } = await moveList({ moveReply: () => ({ success: true, status: 'used', startLabel: '12/18（金）15:00〜16:15', notice: 'failed' }) });
  q('T-used', 'move').click(); await settle(); q('T-used', 'move-next').click(); await settle(); q('T-used', 'move-go').click(); await settle();
  const n = card('T-used').querySelector('[data-tri="move-notice"]');
  ok('MV8 ★お客様に届かなければカードに赤の1行が残る（日時は新しい）', n && n.textContent === 'お客様に届いていません' && card('T-used').querySelector('.tri-when').textContent === '12/18（金）15:00〜16:15');
}
{
  const { q, card } = await moveList({ moveReply: () => ({ success: false, code: 'SLOT_TAKEN' }) });
  q('T-used', 'move').click(); await settle(); q('T-used', 'move-next').click(); await settle(); q('T-used', 'move-go').click(); await settle();
  ok('MV9 ★断られたら入力の段へ戻り、理由の1行（コード名を出さない）・日時は元のまま', q('T-used', 'move-err').textContent === 'この時間は予定が入っています' && card('T-used').querySelector('.tri-when').textContent === '12/16（水）16:45〜18:00');
}
{
  const { q } = await moveList({ move: false });
  ok('MV10 ★GAS が move を返さない（スイッチ off・古い GAS）ならボタンを出さない', !q('T-open', 'move') && !q('T-used', 'move'));
}

console.log('=== 押す場所・配線 ===');
{
  ok('P0 画面の上限・［その他］の鍵が GAS と同じ', (SRC.match(/NOTE_MAX = (\d+)/) || [])[1] === (GAS.match(/NOTE_MAX: (\d+)/) || [])[1] && (SRC.match(/REASON_OTHER = '(\w+)'/) || [])[1] === (GAS.match(/REASON_OTHER: '(\w+)'/) || [])[1]);
  ok('P1 押す場所は 44px 以上', /\.tri-main\{[^}]*min-height:52px/.test(SRC) && /\.tri-seg button\{[^}]*min-height:48px/.test(SRC) && /\.tri-chips button\{[^}]*min-height:44px/.test(SRC) && /\.tri-back\{[^}]*min-height:44px/.test(SRC));
  ok('P2 名前は textContent で入れる（innerHTML に値を入れない）', !/innerHTML\s*=\s*[^'"]/.test(SRC.replace(/innerHTML = ''/g, '')));
  ok('P3 index.html：trial.js を読む', /<script src="trial\.js\?v=[^"]+"><\/script>/.test(HTML));
  ok('P3b index.html の trial.js?v= が trial.js の版の印と同じ（古いものが端末に残らない）', (HTML.match(/trial\.js\?v=([^"]+)"/) || [])[1] === (SRC.match(/TRIAL_UI_BUILD = '([^']+)'/) || [])[1]);
  ok('P4 index.html：起動で ?inv= を先に見る（会員・トレーナーの起動より前）', /if \(window\.TrialUI && TrialUI\.invParam\(\)\) \{ TrialUI\.openInvite\(TrialUI\.invParam\(\)\); return; \}[\s\S]{0,1500}return fetchBoot\(\);/.test(HTML));
  ok('P5 index.html：一覧に行・枠を作るに［招待URLを作る］', /if \(window\.TrialUI\) TrialUI\.entry\(box\);/.test(HTML) && /if \(window\.TrialUI\) TrialUI\.holdAddon\(d, holdBar\);/.test(HTML));
}

console.log('=== 数値の「体験」のタブ（numbers.js） ===');
{
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="box"></div></body></html>', { runScripts: 'outside-only', url: 'https://reservation.example/' });
  const w = dom.window;
  const reply = { n_mine: { success: true, month: '2026-12', now: 1, sessions: { state: 'none' }, estimate: { state: 'hidden' }, closed: null, members: null } };
  w.eval(`var idToken = 'tok'; var EDGE_URL = 'https://w.example'; var state = { _isOwner: false }; var liff = { getIDToken: function(){ return 'tok'; } };`);
  w.fetch = (url, o) => { const b = JSON.parse(o.body); return Promise.resolve({ json: () => Promise.resolve(reply[b.action] || { success: false }) }); };
  w.eval(NUM);
  reply.n_trial = { success: true, state: 'checking' };
  w.NumbersUI.open('trial'); await settle();
  ok('N1 ★表の形が違う（checking）は「確認中」・数を出さない', /確認中/.test(w.document.querySelector('[data-num="trial-state"]').textContent));
  const t = { trials: 4, came: 3, noshow: 1, unentered: 0, upcoming: 0, cancelled: 0, joined: 1, considering: 1, declined: 1, outcomeUnentered: 0, unlinked: 1, persons: 4, reasons: { price: 1 }, basis: { none: 4 } };
  reply.n_trial = { success: true, state: 'ok', now: 1, months: [{ month: '2026-12', total: t, by: { source: { tr_nakano: t }, trainer: {}, referrer: {} } }] };
  w.NumbersUI.close(); w.NumbersUI.open('trial'); await settle();
  const card = w.document.querySelector('[data-num="trial"]');
  ok('N2 体験・来店・入会と内訳・HPB は含まないの注記', card && /12月の体験（HPB は含まない）/.test(card.textContent) && /4体験3来店1入会/.test(card.textContent.replace(/\s+/g, '')) && /見送りの理由（見送り 1 件・重ねて数える） 料金 1/.test(card.textContent) && /未結合 1/.test(card.textContent) && /流入元 tr_nakano/.test(card.textContent), card && card.textContent);
}

console.log(`${fail ? '❌' : '✅'} 設計90 画面: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
