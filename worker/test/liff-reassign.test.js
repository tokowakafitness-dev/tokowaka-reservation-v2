// 設計82：トレーナー画面の［担当を替える］を jsdom で動かす（本番の liff/index.html から描画部分をそのまま取り出す）
//   実行: node worker/test/liff-reassign.test.js
//   1 出す条件：スイッチ（getAllTrainers の reassign）・オーナー／今の担当・担当が空・始まった予約・古い GAS
//   2 押す → 一覧（今の担当を除く・hidden を含む）→ 確認 → line_reassignTrainer を1回だけ（二度押しで2回送らない）
//   3 44px・名前は文字として・「?」で注意を開く
//   4 成功・CHANGED・BUSY・時間切れで一覧を読み直す／集合（EDGE_WRITE_ACTIONS・_NO_RETRY）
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
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 8; i++) await tick(); }

const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('<script'));
const STYLE = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>'));
const A = HTML.indexOf('  function renderTrainerAdmin(res){');
const Z = HTML.indexOf('  function startProxyReservation(');
const RA = HTML.indexOf('  // ── 設計82：予約の担当だけを替える');
const REGION = HTML.slice(A, Z);
ok('0-1 本番の HTML から取り出せる（担当を替える部品を含む）', A > 0 && Z > A && RA > A && RA < Z && REGION.includes('function _doReassign('));

const FUT = new Date(Date.now() + 5 * 86400000).toISOString();
const PAST = new Date(Date.now() - 60000).toISOString();
const TRS = [{ id: 'T1', name: 'トレA 一郎' }, { id: 'T2', name: 'トレB 二郎' }, { id: 'T3', name: 'オーナ <b>三郎</b>' }];
function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head><body>' + BODY + '</body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' });
  const w = dom.window;
  w.sent = []; w.alerts = []; w.reloaded = 0; w.alert = (m) => w.alerts.push(String(m)); w.confirm = () => o.confirm !== false;
  w.__routes = {
    line_getAllTrainers: o.allTrainers || { success: true, isOwner: !!o.owner, myTrainerId: o.me || 'T1', trainers: TRS, reassign: o.mode === undefined ? 'on' : o.mode, reassignHold: o.holdMode === undefined ? 'on' : o.holdMode },
    line_reassignTrainer: o.reassignResp || { success: true, warn: [] },
    line_reassignCheck: o.checkResp || { success: true, ok: true },   // 設計82 改訂3
  };
  if (o.mode === 'none') delete w.__routes.line_getAllTrainers.reassign;
  w.__pending = null;
  w.eval(`
    function _opNew(){ return '0f8fad5b-d9cb-469f-a165-70867728950e'; }   // 設計105：押すたびの op_id（本物は liff-resv-op.test.js）
    function _resvCodeText(res){ return (res && res.code === 'BUSY') ? t('busy_retry') : null; }
    var state = { trainerId:'T1', trainerName:'一郎', myTrainerId:${JSON.stringify(o.me || 'T1')}, _isOwner:${!!o.owner}, _trainerResv:${JSON.stringify(o.resv)}, _trainerCustomers:[{customerId:'C1',name:'テスト 太郎'}] };
    var _showGen = 0;
    function api(p){ window.sent.push(p);
      if (p.action === 'line_reassignTrainer' && ${!!o.hang}) return new Promise(function(res, rej){ window.__pending = { res: res, rej: rej }; });
      if (p.action === 'line_reassignTrainer' && ${!!o.reject}) return Promise.reject('timeout');
      if (p.action === 'line_reassignCheck' && ${!!o.checkReject}) return Promise.reject('timeout');
      return Promise.resolve(window.__routes[p.action] || { success: true }); }
    function show(){} function staffHead(){} function dbg(){} function showError(m){ window.lastError = m; }
    function t(k){ return k; }
    function fetchCustomerCard(){} function refreshCustomerHome(id, card){ card.textContent = 'x'; }
    function _buildRecurSection(){} function trainerCancel(){} function startTrainerChange(){} function ownerFreeCancel(){}
    function _edgeMarkStale(){ window.stale = (window.stale || 0) + 1; }
  ` + REGION + `
    function loadTrainerReservations(){ window.reloaded++; }
    window.__t = { state: state, renderCustomerDetail: renderCustomerDetail };
  `);
  return w;
}
const R0 = { reservationId: 'L20261215100000_T1_abcd0001', customerId: 'C1', customerName: 'テスト 太郎', trainerId: 'T1', dateLabel: '12/15(火) 10:00', startISO: FUT, freeCancel: true };
const rbtn = (w) => [...w.document.querySelectorAll('button[data-reassign]')];
async function open(o) { const w = boot(o); w.__t.renderCustomerDetail('C1', 'テスト 太郎'); await settle(); return w; }

console.log('=== 1 出す条件 ===');
{
  let w = await open({ resv: [R0] });
  ok('1-1 今の担当（スイッチ on）には出る', rbtn(w).length === 1);
  w = await open({ resv: [Object.assign({}, R0, { trainerId: 'T2' })] });
  ok('1-2 ★他のトレーナーの予約には出ない', rbtn(w).length === 0);
  w = await open({ resv: [Object.assign({}, R0, { trainerId: 'T2' })], owner: true, me: 'T3', mode: 'owner' });
  ok('1-3 オーナーには他人の予約にも出る（スイッチ owner）', rbtn(w).length === 1);
  w = await open({ resv: [R0], mode: 'owner' });
  ok('1-4 スイッチ owner では担当には出ない', rbtn(w).length === 0);
  w = await open({ resv: [R0], mode: 'off' });
  ok('1-5 ★スイッチ off には出ない', rbtn(w).length === 0);
  w = await open({ resv: [R0], mode: 'none' });
  ok('1-6 ★古い GAS（reassign が無い）には出ない', rbtn(w).length === 0);
  w = await open({ resv: [Object.assign({}, R0, { trainerId: '' })], owner: true });
  ok('1-7 担当が分からない行には出ない', rbtn(w).length === 0);
  w = await open({ resv: [Object.assign({}, R0, { startISO: PAST })], owner: true });
  ok('1-8 始まった予約には出ない（Q9）', rbtn(w).length === 0);
  w = await open({ resv: [R0], allTrainers: { success: false, code: 'X' } });
  ok('1-9 一覧を読めなければ出さない', rbtn(w).length === 0);
  w = await open({ resv: [Object.assign({}, R0, { transfer: true })] });
  ok('1-10 振替にも出る（Q3）', rbtn(w).length === 1);
  //   開き直した画面に古い読みの結果を足さない
  w = boot({ resv: [R0] });
  w.__t.renderCustomerDetail('C1', 'テスト 太郎');
  w.__t.renderCustomerDetail('C1', 'テスト 太郎');
  await settle();
  ok('1-11 開き直しても1つだけ', rbtn(w).length === 1, String(rbtn(w).length));
  w = boot({ resv: [R0, Object.assign({}, R0, { reservationId: 'L20261216100000_T1_abcd0002' }), Object.assign({}, R0, { reservationId: 'L20261217100000_T1_abcd0003' })] });
  w.__t.renderCustomerDetail('C1', 'テスト 太郎'); await settle();
  ok('1-12 ★関門②：予約が3件でも一覧の読みは1回・ボタンは3つ', w.sent.filter((p) => p.action === 'line_getAllTrainers').length === 1 && rbtn(w).length === 3, String(w.sent.filter((p) => p.action === 'line_getAllTrainers').length));
}

console.log('=== 2 押す → 選ぶ → 確認 → 送る ===');
{
  let w = await open({ resv: [R0] });
  rbtn(w)[0].click();
  const to = [...w.document.querySelectorAll('button[data-reassign-to]')];
  ok('2-1 一覧は今の担当を除く全員（hidden を含む・Q6）', to.map((b) => b.getAttribute('data-reassign-to')).join(',') === 'T2,T3', to.map((b) => b.textContent).join(','));
  ok('2-2 名前は文字として入れる', !w.document.querySelector('.sreassign b b') && to[1].textContent === 'オーナ <b>三郎</b>');
  to[0].click(); to[0].click();
  await settle();
  const sent = w.sent.filter((p) => p.action === 'line_reassignTrainer');
  ok('2-3 ★送るのは1回だけ・予約ID・新しい担当・画面が見ていた担当つき', sent.length === 1 && sent[0].reservationId === R0.reservationId && sent[0].newTrainerId === 'T2' && sent[0].expectTrainerId === 'T1', JSON.stringify(sent));
  ok('2-4 成功で「担当を替えました」・一覧を読み直す', w.alerts.some((a) => a.indexOf('担当を替えました') === 0) && w.reloaded === 1, JSON.stringify(w.alerts));
  w = await open({ resv: [R0], hang: true });
  rbtn(w)[0].click();
  const b2 = w.document.querySelector('button[data-reassign-to="T2"]'), b3 = w.document.querySelector('button[data-reassign-to="T3"]');
  b2.click(); b3.click(); await settle();
  ok('2-5 ★返事を待つ間は別の名前を押しても送らない（ボタンも押せない）', w.sent.filter((p) => p.action === 'line_reassignTrainer').length === 1 && b3.disabled === true);
  w.__pending.res({ success: true, warn: ['old_event_left'] }); await settle();
  ok('2-6 前の担当の予定が残ったら知らせる', w.alerts.some((a) => /前の担当のカレンダーに予定が残りました/.test(a)));
  w = await open({ resv: [R0], confirm: false });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('2-7 確認でやめたら送らない', w.sent.filter((p) => p.action === 'line_reassignTrainer').length === 0);
  w = await open({ resv: [R0] });
  rbtn(w)[0].click(); rbtn(w)[0].click();
  ok('2-8 もう一度押すと閉じる・［やめる］でも閉じる', !w.document.querySelector('.sreassign'));
}

console.log('=== 3 寸法・「?」 ===');
{
  const w = await open({ resv: [R0] });
  rbtn(w)[0].click();
  const p = w.document.querySelector('.sreassign');
  const btns = [...p.querySelectorAll('button')];
  ok('3-1 一覧・やめる・? は高さ44px 以上の指定', btns.every((b) => /min-height:\s*44px/.test(b.getAttribute('style') || '')), btns.map((b) => b.getAttribute('style')).join(' | '));
  const help = p.querySelector('p.muted');
  ok('3-2 注意は「?」を押すまで出さない', help && help.style.display === 'none');
  [...p.querySelectorAll('button')].find((b) => b.textContent === '?').click();
  ok('3-3 「?」で開く（お客様に通知しない）', help.style.display === '' && /お客様には通知しません/.test(help.textContent));
}

console.log('=== 4 失敗の扱い・集合 ===');
{
  let w = await open({ resv: [R0], reassignResp: { success: false, code: 'CHANGED' } });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('4-1 CHANGED → 読み直す', w.reloaded === 1 && w.alerts.some((a) => /一覧を読み直しました/.test(a)));
  w = await open({ resv: [R0], reassignResp: { success: false, code: 'SLOT_TAKEN', message: 'トレB 二郎さんはこの時間に入れません（シフト外か別の予約）。' } });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('4-2 SLOT_TAKEN はサーバーの文を出す・押し直せる', /入れません/.test(w.lastError || '') && w.reloaded === 0 && !w.document.querySelector('button[data-reassign-to="T3"]').disabled);
  w = await open({ resv: [R0], reassignResp: { success: false, code: 'BUSY' } });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('4-3 BUSY は既存の文', w.lastError === 'busy_retry');
  w = await open({ resv: [R0], reject: true });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('4-4 ★時間切れは成功と言わず一覧を読み直す', w.reloaded === 1 && !w.alerts.some((a) => /担当を替えました/.test(a)) && /通信に失敗/.test(w.lastError || ''));
  const ewa = (HTML.match(/var EDGE_WRITE_ACTIONS = (\/.*\/);/) || [])[1] || '';
  ok('4-5 ★EDGE_WRITE_ACTIONS に reassignTrainer（書き込みの後は GAS に聞く・処理中の帯）', new RegExp(ewa.slice(1, -1)).test('reassignTrainer'));
  ok('4-6 ★_NO_RETRY に reassignTrainer（送り直さない）', /var _NO_RETRY = \[[\s\S]*?'reassignTrainer'[\s\S]*?\];/.test(HTML));
}

console.log('=== 5 設計82 改訂3：取り込んだ行（calendar_sync）・手の紐付け（manual_link）===');
{
  const RI = Object.assign({}, R0, { reservationId: 'G20261215100000_T1', channel: 'calendar_sync' });
  const nCheck = (w) => w.sent.filter((p) => p.action === 'line_reassignCheck');
  let w = await open({ resv: [RI] });
  ok('5-1 ★取り込んだ行：GAS が許す（ok）ときだけ出す・確かめは予約ID と今の担当つきで1回', rbtn(w).length === 1 && nCheck(w).length === 1
     && nCheck(w)[0].reservationId === RI.reservationId && nCheck(w)[0].expectTrainerId === 'T1', JSON.stringify(w.sent));
  w = await open({ resv: [RI], checkResp: { success: false, code: 'NOT_SUPPORTED', message: 'この予約は担当を替えられません。' } });
  ok('5-2 ★HPB など（GAS が NOT_SUPPORTED）には出さない・エラーも出さない', rbtn(w).length === 0 && !w.lastError);
  w = await open({ resv: [RI], checkResp: { success: true } });
  ok('5-3 ok が無い返事（古い GAS の知らない操作など）には出さない', rbtn(w).length === 0);
  w = await open({ resv: [RI], checkReject: true });
  ok('5-4 確かめが失敗したら出さない', rbtn(w).length === 0);
  w = await open({ resv: [RI], holdMode: 'off' });
  ok('5-5 ★LB_REASSIGN_HOLD が off なら確かめもせず出さない', rbtn(w).length === 0 && nCheck(w).length === 0);
  w = await open({ resv: [RI], holdMode: 'owner' });
  ok('5-6 ★owner では担当には出さない（確かめもしない）', rbtn(w).length === 0 && nCheck(w).length === 0);
  w = await open({ resv: [Object.assign({}, RI, { trainerId: 'T2' })], owner: true, me: 'T3', holdMode: 'owner' });
  ok('5-7 owner ではオーナーには出る', rbtn(w).length === 1);
  w = await open({ resv: [RI], allTrainers: { success: true, isOwner: false, myTrainerId: 'T1', trainers: TRS, reassign: 'on' } });
  ok('5-8 古い GAS（reassignHold が無い）では出さない', rbtn(w).length === 0 && nCheck(w).length === 0);
  w = await open({ resv: [Object.assign({}, R0, { channel: 'manual_link' })] });
  ok('5-9 ★手の紐付けの行には出さない（確かめもしない）', rbtn(w).length === 0 && nCheck(w).length === 0);
  w = await open({ resv: [Object.assign({}, R0, { channel: 'line' })] });
  ok('5-10 システムの行（channel line）は今まで通り確かめずに出す', rbtn(w).length === 1 && nCheck(w).length === 0);
  w = await open({ resv: [R0] });
  ok('5-11 channel の無い行（古い Worker）は今まで通り', rbtn(w).length === 1 && nCheck(w).length === 0);
  w = await open({ resv: [RI] });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  const sent = w.sent.filter((p) => p.action === 'line_reassignTrainer');
  ok('5-12 押すと予約ID で line_reassignTrainer（holdEventId は送らない）', sent.length === 1 && sent[0].reservationId === RI.reservationId && !('holdEventId' in sent[0]), JSON.stringify(sent));
  ok('5-13 確かめは読むだけ：BATCH_READ_ONLY に reassignCheck・EDGE_WRITE_ACTIONS に無い', /reassignCheck:1/.test(HTML.slice(HTML.indexOf('var BATCH_READ_ONLY'), HTML.indexOf('var BATCH_READ_ONLY') + 800))
     && !new RegExp(((HTML.match(/var EDGE_WRITE_ACTIONS = (\/.*\/);/) || [])[1] || '//').slice(1, -1)).test('reassignCheck'));
  //   開き直した画面に古い確かめの結果を足さない
  w = boot({ resv: [RI] });
  w.__t.renderCustomerDetail('C1', 'テスト 太郎');
  w.__t.renderCustomerDetail('C1', 'テスト 太郎');
  await settle();
  ok('5-14 開き直しても1つだけ', rbtn(w).length === 1, String(rbtn(w).length));
}

console.log(`\n${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
