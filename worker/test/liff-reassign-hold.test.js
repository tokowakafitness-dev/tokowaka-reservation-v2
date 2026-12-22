// 設計82 改訂2：「作成した枠・ブロック」の未登録客の枠の［担当を替える］を jsdom で動かす（本番の liff/index.html から描画部分をそのまま取り出す）
//   実行: node worker/test/liff-reassign-hold.test.js
//   1 出す条件：未登録客の枠で trainerId があるときだけ・スイッチ・オーナー／今の担当・ブロックには出さない・始まった枠
//   2 押す → 一覧 → 確認 → line_reassignTrainer に holdEventId（予約ID は送らない）を1回だけ → 枠の一覧を読み直す
//   3 CHANGED・ALREADY_LINKED・時間切れは枠の一覧を読み直す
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
async function settle() { for (let i = 0; i < 10; i++) await tick(); }

const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('<script'));
const A = HTML.indexOf('  function renderTrainerAdmin(res){');
const Z = HTML.indexOf('  function startProxyReservation(');
const REGION = HTML.slice(A, Z);
ok('0-1 本番の HTML から取り出せる（枠の一覧と担当を替える部品を含む）', A > 0 && Z > A && REGION.includes('function renderAdminSlots(') && REGION.includes('function _doReassign('));

const FUT = new Date(Date.now() + 5 * 86400000).toISOString();
const PAST = new Date(Date.now() - 60000).toISOString();
const TRS = [{ id: 'T1', name: 'トレA 一郎' }, { id: 'T2', name: 'トレB 二郎' }, { id: 'T3', name: 'オーナ 三郎' }];
const HOLD = { id: 'b1-ev1', kind: 'hold', title: '[RESERVED] 通常_トレA_甲野 花子' + '様_line', when: '12/15(火) 10:00', startISO: FUT, trainerId: 'T1' };
const BLOCK = { id: 'b1-ev2', kind: 'block', title: 'ブロック_仮押さえ', when: '12/16(水) 10:00', startISO: FUT };

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body>' + BODY + '</body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' });
  const w = dom.window;
  w.sent = []; w.alerts = []; w.listed = 0; w.alert = (m) => w.alerts.push(String(m)); w.confirm = (m) => { w.confirmed = String(m); return o.confirm !== false; };
  const slots = o.slots || [HOLD, BLOCK];
  w.__routes = {
    line_getAllTrainers: o.allTrainers || { success: true, isOwner: !!o.owner, myTrainerId: o.me || 'T1', trainers: TRS, reassign: o.mode === undefined ? 'on' : o.mode, reassignHold: o.hold === undefined ? (o.mode === undefined ? 'on' : o.mode) : o.hold },
    line_reassignTrainer: o.reassignResp || { success: true, warn: [] },
    line_listAdminSlots: { success: true, isOwner: !!o.owner, slots },
  };
  w.eval(`
    var state = { trainerId:'T1', trainerName:'一郎', myTrainerId:${JSON.stringify(o.me || 'T1')}, _isOwner:${!!o.owner}, _trainerResv:[], _trainerCustomers:[] };
    var _showGen = 0;
    function api(p){ window.sent.push(p);
      if (p.action === 'line_listAdminSlots') window.listed++;
      if (p.action === 'line_reassignTrainer' && ${!!o.reject}) return Promise.reject('timeout');
      return Promise.resolve(window.__routes[p.action] || { success: true }); }
    function show(){} function dbg(){} function showError(m){ window.lastError = m; }
    function t(k){ return k; }
    function _edgeMarkStale(){ window.stale = (window.stale || 0) + 1; }
    function _opNew(){ return '0f8fad5b-d9cb-469f-a165-70867728950e'; }   // 設計105：押すたびの op_id（本物は liff-resv-op.test.js）
    function _resvCodeText(res){ return (res && res.code === 'BUSY') ? t('busy_retry') : null; }
  ` + REGION + `
    function loadTrainerReservations(){ window.reloadedResv = (window.reloadedResv || 0) + 1; }
    window.__t = { state: state, loadAdminSlots: loadAdminSlots };
  `);
  return w;
}
const rbtn = (w) => [...w.document.querySelectorAll('#tadminList button[data-reassign]')];
async function open(o) { const w = boot(o); w.__t.loadAdminSlots(); await settle(); return w; }

console.log('=== 1 出す条件 ===');
{
  let w = await open({});
  ok('1-1 ★今の担当（スイッチ on）には未登録客の枠にだけ出る（ブロックには出ない）', rbtn(w).length === 1);
  w = await open({ slots: [Object.assign({}, HOLD, { trainerId: 'T2' })] });
  ok('1-2 他のトレーナーが担当の枠には出ない', rbtn(w).length === 0);
  w = await open({ slots: [Object.assign({}, HOLD, { trainerId: 'T2' })], owner: true, me: 'T3', mode: 'owner' });
  ok('1-3 オーナーには出る（スイッチ owner）', rbtn(w).length === 1);
  w = await open({ mode: 'owner' });
  ok('1-4 スイッチ owner では担当には出ない', rbtn(w).length === 0);
  w = await open({ mode: 'off' });
  ok('1-5 ★スイッチ off には出ない', rbtn(w).length === 0);
  w = await open({ slots: [Object.assign({}, HOLD, { trainerId: '' })], owner: true });
  ok('1-6 ★trainerId が空（体験・姓が決まらない・古い GAS）には出ない', rbtn(w).length === 0);
  w = await open({ slots: [Object.assign({}, HOLD, { startISO: PAST })], owner: true });
  ok('1-7 始まった枠には出ない', rbtn(w).length === 0);
  w = await open({ hold: 'off' });
  ok('1-9 ★LB_REASSIGN が on でも reassignHold が off なら出ない', rbtn(w).length === 0);
  w = await open({ hold: null });
  ok('1-10 古い GAS（reassignHold が無い）には出ない', rbtn(w).length === 0);
  ok('1-8 削除のボタンは今どおり（枠ごとに1つ）', [...w.document.querySelectorAll('#tadminList button')].filter((b) => b.textContent === '削除する').length === 2);
}

console.log('=== 2 押す → 選ぶ → 確認 → 送る ===');
{
  let w = await open({});
  rbtn(w)[0].click();
  const to = [...w.document.querySelectorAll('button[data-reassign-to]')];
  ok('2-1 一覧は今の担当を除く全員', to.map((b) => b.getAttribute('data-reassign-to')).join(',') === 'T2,T3');
  to[0].click(); to[0].click();
  await settle();
  const sent = w.sent.filter((p) => p.action === 'line_reassignTrainer');
  ok('2-2 ★送るのは1回だけ・holdEventId（B1 の予定 ID）・新しい担当・今の担当・予約ID は送らない',
     sent.length === 1 && sent[0].holdEventId === 'b1-ev1' && sent[0].newTrainerId === 'T2' && sent[0].expectTrainerId === 'T1' && !('reservationId' in sent[0]), JSON.stringify(sent));
  ok('2-3 確認の文は「この枠（日時）の担当を 元 から 新 に」', /^この枠（12\/15\(火\) 10:00）の担当を トレA 一郎 から トレB 二郎 に替えます/.test(w.confirmed || ''), w.confirmed);
  ok('2-4 ★成功で枠の一覧を読み直す（予約の一覧ではない）', w.alerts.some((a) => a.indexOf('担当を替えました') === 0) && w.listed === 2 && !w.reloadedResv, w.listed + ' ' + w.reloadedResv);
  ok('2-4b ★関門②：成功の後、読み直しまでパネルの古いボタンは押せないまま（2回目を送らない）', to.every((b) => b.disabled === true) && !w.__t.state._reassignBusy);
  w = await open({ confirm: false });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('2-5 確認でやめたら送らない', w.sent.filter((p) => p.action === 'line_reassignTrainer').length === 0);
}

console.log('=== 3 失敗の扱い ===');
{
  for (const code of ['CHANGED', 'ALREADY_LINKED', 'NOT_FOUND']) {
    const w = await open({ reassignResp: { success: false, code, message: code === 'ALREADY_LINKED' ? 'この枠は既にお客様のご予約として登録されています。' : '' } });
    rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
    ok('3-' + code + ' → 枠の一覧を読み直す', w.listed === 2 && !w.reloadedResv && w.alerts.length === 1, JSON.stringify(w.alerts));
  }
  let w = await open({ reassignResp: { success: false, code: 'SLOT_TAKEN', message: 'トレB 二郎さんはこの時間に入れません（シフト外か別の予約）。' } });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('3-4 SLOT_TAKEN はサーバーの文・読み直さない', /入れません/.test(w.lastError || '') && w.listed === 1);
  w = await open({ reject: true });
  rbtn(w)[0].click(); w.document.querySelector('button[data-reassign-to="T2"]').click(); await settle();
  ok('3-5 ★時間切れは成功と言わず枠の一覧を読み直す', w.listed === 2 && !w.alerts.some((a) => /担当を替えました/.test(a)) && /通信に失敗/.test(w.lastError || ''));
}

console.log(`\n${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
