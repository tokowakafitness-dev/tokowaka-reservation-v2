// 設計105 S3 §4-5：画面（LIFF）の op_id・結果の照会・切り替え中などの文
//   実行: node worker/test/liff-resv-op.test.js
//   ★本番の liff/index.html のスクリプトを丸ごと jsdom で走らせる（liff-friend-gate.test.js と同じ作り）。身代わりはサーバーへの通信（api）と LINE の SDK だけ
//   L1 押すたびに UUID v4 の opId／L2 結果が分からない → 同じ opId で照会 → done で完了／L3 not_done → 取れていない・押し直せる
//   L4 決まらない → 確認できない・覚える（settle は13回目から）／L5 次に開いたときも照会・その間は新しい予約を送らない・15分で案内だけ
//   L6 GAS が d1 でない → 今の照合／L7 断りの文は画面の言語／L8 取消の照会／L9 トレーナーの操作も opId／L10 4言語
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
const JWT = (sub) => 'h.' + Buffer.from(JSON.stringify({ sub })).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_') + '.s';
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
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
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => (o.idToken || JWT('Uaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')), getAppLanguage: () => o.lang || 'ja', getLanguage: () => o.lang || 'ja',
    closeWindow() {}, isInClient: () => true, getFriendship: () => { w.fsCalls++; return w.fs(); } };
  if (o.noFriendship) delete w.liff.getFriendship;
  w.eval(SRC + '\n;window.__g = { state: state, I18N: I18N, show: show };');
  return w;
}
const $ = (w, id) => w.document.getElementById(id);
const vis = (w, id) => { const e = $(w, id); return !!e && !e.hidden; };
const sentOf = (w, a) => w.sent.filter((p) => p.action === a);
const click = (w, id) => $(w, id).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));

function toConfirm(w) {
  const s = w.__g.state;
  s.optReady = true; s.optError = false; s.confirmBusy = false; s.proxyMode = false; s.changeMode = false; s.transferMode = false; s.useTransfer = false;
  s.trainerId = 'T1'; s.trainerName = '一郎'; s.attendeeCount = 1;
  s.selected = { startISO: '2026-12-20T01:00:00.000Z', date: '12/20(日)', startTime: '10:00', endTime: '11:00' };
  w.__g.show('s-confirm');
}
async function settleLong() { for (let i = 0; i < 400; i++) await tick(); }
const PEND = { success: false, code: 'OUTCOME_PENDING', message: 'x' };
const J = (w) => w.__g.I18N.ja;
// L1
{
  const w = boot({ handlers: { line_makeReservationLine: { success: false, code: 'SLOT_TAKEN', message: 'x' } } }); await settle();
  toConfirm(w); click(w, 'confirmBtn'); await settle();
  const a = sentOf(w, 'line_makeReservationLine');
  w.__g.state.slotTakenKey = ''; toConfirm(w); $(w, 'confirmBtn').disabled = false; click(w, 'confirmBtn'); await settle();
  const b = sentOf(w, 'line_makeReservationLine');
  ok('L1-1 ★押すたびに UUID v4 の opId を1つ（押し直しは別の値）', a.length === 1 && UUID4.test(a[0].opId) && b.length === 2 && UUID4.test(b[1].opId) && b[0].opId !== b[1].opId, JSON.stringify(b));
}
// L2
{
  const w = boot({ handlers: { line_makeReservationLine: PEND, line_resvOp: (p) => ({ success: true, d1: true, state: w.n++ < 2 ? 'pending' : 'done' }) } }); w.n = 0; await settle();
  toConfirm(w); click(w, 'confirmBtn'); await settleLong();
  const sent = sentOf(w, 'line_makeReservationLine')[0], q = sentOf(w, 'line_resvOp');
  ok('L2-1 ★結果が分からない → 同じ opId で照会 → done で完了の画面', q.length === 3 && q.every((x) => x.opId === sent.opId) && vis(w, 's-done') && sentOf(w, 'line_makeReservationLine').length === 1, JSON.stringify(q));
}
// L3
{
  const w = boot({ handlers: { line_makeReservationLine: PEND, line_resvOp: { success: true, d1: true, state: 'not_done' } } }); await settle();
  toConfirm(w); click(w, 'confirmBtn'); await settleLong();
  ok('L3-1 ★not_done → 取れていない文・押し直せる', $(w, 'confirmErr').textContent === J(w).op_not_done && !$(w, 'confirmBtn').disabled && !vis(w, 's-done'), $(w, 'confirmErr').textContent);
}
// L4・L5
{
  const w = boot({ handlers: { line_makeReservationLine: PEND, line_resvOp: { success: true, d1: true, state: 'pending' } } }); await settle();
  toConfirm(w); click(w, 'confirmBtn'); await settleLong();
  const q = sentOf(w, 'line_resvOp');
  ok('L4-1 ★18回で決まらない → 確認できない文・押せないまま', q.length === 18 && $(w, 'confirmErr').textContent === J(w).op_unknown && $(w, 'confirmBtn').disabled, String(q.length));
  ok('L4-2 ★12回目までは settle なし・13回目から settle', q.slice(0, 12).every((x) => x.settle === '') && q.slice(12).every((x) => x.settle === '1'));
  const kept = JSON.parse(w.localStorage.getItem('tkw_op_pending') || 'null');
  ok('L4-3 ★op_id・時刻・会員の印（指紋）だけを覚える（予約の日時・LINE の ID を置かない）', kept && kept.opId === q[0].opId && /^[0-9a-f]{8}$/.test(kept.who)
     && JSON.stringify(Object.keys(kept).sort()) === '["at","opId","who"]' && w.localStorage.getItem('tkw_op_pending').indexOf('Uaaaa') < 0, JSON.stringify(kept));
  //   次に開いた（同じ端末）：ホームに「前回のご予約を確認しています」・新しい予約は押させない → done で「取れていました」
  const w2 = boot({ handlers: { line_resvOp: (p) => ({ success: true, d1: true, state: w2.st }) } }); w2.st = 'pending';
  w2.localStorage.setItem('tkw_op_pending', JSON.stringify(kept));
  await settle(); await settleLong();
  ok('L5-1 ★次に開いたときも同じ opId で照会・帯を出す', sentOf(w2, 'line_resvOp').length >= 1 && sentOf(w2, 'line_resvOp').every((x) => x.opId === kept.opId && x.settle === '1') && !$(w2, 'opPrevBar').hidden
     && $(w2, 'opPrevBar').textContent === J(w2).op_prev_checking, $(w2, 'opPrevBar').textContent);
  toConfirm(w2); click(w2, 'confirmBtn'); await settle();
  ok('L5-2 ★決まるまで新しい予約を送らない', sentOf(w2, 'line_makeReservationLine').length === 0 && $(w2, 'confirmErr').textContent === J(w2).op_prev_checking);
  w2.st = 'done'; w2.__g.show('s-home'); await settleLong();
  ok('L5-3 ★done → 「取れていました」・覚えを消す・押せる', $(w2, 'opPrevBar').textContent === J(w2).op_prev_done
     && w2.localStorage.getItem('tkw_op_pending') === null && w2.__g.state.opPrevBlocked === false, $(w2, 'opPrevBar').textContent);
  const w3 = boot({}); w3.localStorage.setItem('tkw_op_pending', JSON.stringify(Object.assign({}, kept, { at: Date.now() - 16 * 60000 }))); await settle();
  w3.__g.show('s-home'); await settle();
  ok('L5-4 15分を過ぎた → 店舗の LINE への案内だけ残して覚えを消す', $(w3, 'opPrevBar').textContent === J(w3).op_prev_contact && w3.localStorage.getItem('tkw_op_pending') === null);
  const w4 = boot({ idToken: JWT('Ubbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') }); w4.localStorage.setItem('tkw_op_pending', JSON.stringify(kept)); await settle();
  w4.__g.show('s-home'); await settle();
  ok('L5-5 ★同じ端末の別のアカウント → 照会も止めもしない（覚えを捨てる）', sentOf(w4, 'line_resvOp').length === 0 && $(w4, 'opPrevBar').hidden && !w4.__g.state.opPrevBlocked && w4.localStorage.getItem('tkw_op_pending') === null);
}
// L11 照会の間に別の画面へ移った → 完了の画面へ勝手に移さない
{
  const w = boot({ handlers: { line_makeReservationLine: PEND, line_resvOp: (p) => { if (w.n++ === 1) w.__g.show('s-home'); return { success: true, d1: true, state: w.n > 2 ? 'done' : 'pending' }; } } }); w.n = 0; await settle();
  toConfirm(w); click(w, 'confirmBtn'); await settleLong();
  ok('L11-1 ★別の画面へ移った後の done → 画面は移さず知らせるだけ', !vis(w, 's-done') && w.alerts.indexOf(J(w).op_prev_done) >= 0, JSON.stringify(w.alerts));
}
// L12 代行は覚えない
{
  const w = boot({ handlers: { line_makeReservationLineProxy: PEND, line_resvOp: { success: true, d1: true, state: 'pending' } } }); await settle();
  toConfirm(w); w.__g.state.proxyMode = true; w.__g.state.proxyCustomerId = 'C1'; click(w, 'confirmBtn'); await settleLong();
  ok('L12-1 ★代行（トレーナーの端末）は決まらなくても覚えない', $(w, 'confirmErr').textContent === J(w).op_unknown && w.localStorage.getItem('tkw_op_pending') === null);
}
// L13 言語を切り替えても照会中・確認できないの文は今の言語
{
  const w = boot({ handlers: { line_makeReservationLine: PEND, line_resvOp: { success: true, d1: true, state: 'pending' } } }); await settle();
  toConfirm(w); w.eval("state._repaint = function(){ _paintConfirm(state.selected); };"); click(w, 'confirmBtn'); await settleLong();
  w.eval("setLang('en')"); await settle();
  ok('L13-1 ★確認できないの文が英語に・押せないまま', $(w, 'confirmErr').textContent === w.__g.I18N.en.op_unknown && $(w, 'confirmBtn').disabled, $(w, 'confirmErr').textContent);
}
// L14 取消の通信の失敗 → 同じ op_id で照会
{
  const w = boot({ handlers: { line_resvOp: { success: true, d1: true, state: 'not_done' }, line_getMyReservations: { success: true, reservations: [] } } }); await settle();
  w.__api0 = w.__api; w.__api = (p) => (p.action === 'line_cancelReservation' ? (w.sent.push(p), Promise.reject(new Error('net'))) : w.__api0(p));
  w.__g.state.cxlInflight = {}; w.__g.state.cxlDone = {};
  w.eval("window.__cx = []; _cxlErr = function(m){ window.__cx.push(m); };");   // 取消の文の出口（画面の欄は取消の画面を描いたときだけある）
  w.eval("_cxlSend({ reservationId: 'R2', startISO: '2026-12-20T01:00:00.000Z', freeCancel: true }, { key: '', note: '' });"); await settleLong();
  const c = sentOf(w, 'line_cancelReservation')[0], q = sentOf(w, 'line_resvOp');
  ok('L14-1 ★取消の通信の失敗 → 同じ opId で照会 → not_done で「キャンセルはされていません」', q.length === 1 && q[0].opId === c.opId && w.__cx[w.__cx.length - 1] === J(w).op_cxl_not_done, JSON.stringify([q.length, w.__cx]));
}
// L6
{
  const w = boot({ handlers: { line_makeReservationLine: () => { throw new Error('net'); }, line_resvOp: { success: true, d1: false },
    line_getMyReservations: { success: true, reservations: [{ startISO: '2026-12-20T01:00:00.000Z' }] } } }); await settle();
  w.__api0 = w.__api; w.__api = (p) => (p.action === 'line_makeReservationLine' ? (w.sent.push(p), Promise.reject(new Error('net'))) : w.__api0(p));
  toConfirm(w); click(w, 'confirmBtn'); await settleLong();
  ok('L6-1 ★通信の失敗・GAS が d1 でない → 今の照合（予約の一覧）で完了', sentOf(w, 'line_resvOp').length === 1 && sentOf(w, 'line_getMyReservations').length >= 1 && vis(w, 's-done'));
}
// L7
{
  const msgs = {};
  for (const code of ['RESV_FROZEN', 'PREVIOUS_PENDING', 'LEDGER_CATCHING_UP', 'NOT_FRESH']) {
    const w = boot({ handlers: { line_makeReservationLine: { success: false, code, message: 'GASの文' } } }); await settle();
    toConfirm(w); click(w, 'confirmBtn'); await settle();
    msgs[code] = $(w, 'confirmErr').textContent;
  }
  const w = boot({}); await settle();
  ok('L7-1 ★切り替え中・前回の確認中・記録の更新中・契約の更新中は画面の言語の文', msgs.RESV_FROZEN === J(w).resv_frozen && msgs.PREVIOUS_PENDING === J(w).resv_prev
     && msgs.LEDGER_CATCHING_UP === J(w).resv_catching && msgs.NOT_FRESH === J(w).resv_not_fresh, JSON.stringify(msgs));
}
// L8
{
  const w = boot({ handlers: { line_cancelReservation: PEND, line_resvOp: { success: true, d1: true, state: 'done' }, line_getMyReservations: { success: true, reservations: [] } } }); await settle();
  w.__g.state.cxlInflight = {}; w.__g.state.cxlDone = {};
  w.eval("_cxlSend({ reservationId: 'R1', startISO: '2026-12-20T01:00:00.000Z', freeCancel: true }, { key: '', note: '' });"); await settleLong();
  const c = sentOf(w, 'line_cancelReservation')[0], q = sentOf(w, 'line_resvOp');
  ok('L8-1 ★取消：opId つき・結果が分からない → 照会 → done で「キャンセルしました」', c && UUID4.test(c.opId) && q.length === 1 && q[0].opId === c.opId && w.alerts.indexOf(J(w).op_cxl_done) >= 0, JSON.stringify([c, w.alerts]));
}
// L9
{
  const n = (HTML.match(/opId: _opNew\(\)/g) || []).length;
  //   設計82 改訂2：担当替えは予約の行と未登録客の枠（holdEventId）の2つの送り方＝9／設計115：開始後の無料取消＝10
  ok('L9-1 トレーナーの書く操作（当日取消の訂正・予約枠・ブロック・枠の削除・担当替え2つ（予約・未登録客の枠）・無料取消・開始後の無料取消・まとめて予約2つ）も opId を送る', n === 10, String(n));
  const TRI = readFileSync(join(ROOT, 'liff/trial.js'), 'utf8');
  ok('L9-2 体験の招待（trial.js）も opId を送る', /line_trialInviteCreate'[^\n]*opId: \(typeof _opNew === 'function' \? _opNew\(\) : undefined\)/.test(TRI));
}
// L10
{
  const w = boot({}); await settle();
  const keys = Object.keys(w.__g.I18N.ja).filter((k) => /^(op_|resv_)/.test(k));
  const miss = [];
  for (const lg of ['en', 'zh', 'zh-Hant']) for (const k of keys) if (!w.__g.I18N[lg][k]) miss.push(lg + ':' + k);
  ok('L10-1 新しい文は4言語にある', keys.length === 16 && miss.length === 0, miss.join(','));
}
// L15 まとめて予約（本人）の分からない件 → 返った op（UUID#n）を覚えてホームの帯で照会・前回が決まるまでまとめて予約も送らない
{
  const w = boot({ handlers: { line_makeBatchReservation: (p) => ({ success: true, code: 'OUTCOME_PENDING', createdCount: 1, opId: p.opId + '#2', pending: [{}], pendingCount: 1 }),
    line_resvOp: { success: true, d1: true, state: 'pending' } } }); await settle();
  w.__g.state.batchSel = { '2026-12-21T01:00:00.000Z': { trainerId: 'T1' }, '2026-12-22T01:00:00.000Z': { trainerId: 'T1' } };
  w.eval('_batchSend();'); await settleLong();
  const b = sentOf(w, 'line_makeBatchReservation')[0], kept = JSON.parse(w.localStorage.getItem('tkw_op_pending') || 'null');
  ok('L15-1 ★まとめて予約の分からない op（UUID#2）を覚える・ホームの帯で同じ op を照会', b && UUID4.test(b.opId) && kept && kept.opId === b.opId + '#2'
     && sentOf(w, 'line_resvOp').length >= 1 && sentOf(w, 'line_resvOp').every((x) => x.opId === b.opId + '#2'), JSON.stringify([b && b.opId, kept, sentOf(w, 'line_resvOp').length]));
  w.__g.state.batchSel = { '2026-12-23T01:00:00.000Z': { trainerId: 'T1' } };
  w.eval('_batchSend();'); await settle();
  ok('L15-2 ★前回が決まるまで次のまとめて予約は送らない', sentOf(w, 'line_makeBatchReservation').length === 1 && w.alerts.indexOf(J(w).op_prev_checking) >= 0);
}
console.log(`\n${fail ? '❌' : '✅'} 設計105 §4-5 画面の op_id と照会 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
