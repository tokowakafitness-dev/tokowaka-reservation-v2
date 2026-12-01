// 設計75 段A の画面（liff/pay.js）を jsdom で通す検査
//   実行: node worker/test/liff-pay.test.js
//   T8：PAY・PAY_TRAINER が off（503）なら何も出さない／オーナーだけに入口／ポップアップは同じ中身では1日1回・中身が変わればまた出る・
//       localStorage が投げても出る／名前・本文は文字として入る／書き込みに clientReqId／44px／index.html の配線
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = readFileSync(join(ROOT, 'liff/pay.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

function win(opt) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="box"></div></body></html>', { runScripts: 'outside-only', url: 'https://reservation.example/' + (opt.noFlag ? '' : '?pay=1') });
  const w = dom.window;
  const calls = [];
  w.eval(`var idToken = 'tok'; var EDGE_URL = 'https://w.example'; var state = { _isOwner: ${!!opt.owner} }; var liff = { getIDToken: function(){ return 'tok'; } };`);
  w.fetch = (url, o) => { const b = JSON.parse(o.body); calls.push(b); const r = opt.reply(b); return Promise.resolve({ json: () => Promise.resolve(r) }); };
  if (opt.badStorage) Object.defineProperty(w, 'localStorage', { get() { throw new Error('blocked'); } });
  w.eval(SRC);
  return { w, calls, doc: w.document };
}
const OFF = () => ({ success: false, code: 'PAY_OFF' });

// ---- 画面の公開の印が off（既定）なら呼びもしない ----
{
  const { w, doc, calls } = win({ owner: true, noFlag: true, reply: () => ({ success: true, items: [{ monthKey: '2026-11', lineKey: 'k', kind: 'monthly', payAmount: 1 }], tasks: [], header: {}, customers: [] }) });
  w.PayUI.ownerEntry(doc.getElementById('box')); w.PayUI.onCustomerOpen('C1', 'テスト 太郎', doc.getElementById('box')); w.PayUI.flags(() => {});
  await settle();
  ok('画面の公開の印が off なら p_* を1回も呼ばない', calls.length === 0 && !doc.getElementById('paySheet'));
  ok('既定は off', /var PAY_UI_ON = false;/.test(SRC));
}
// ---- off なら何も出さない ----
{
  const { w, doc } = win({ owner: true, reply: OFF });
  w.PayUI.ownerEntry(doc.getElementById('box'));
  w.PayUI.onCustomerOpen('C1', 'テスト 太郎', doc.getElementById('box'));
  await settle();
  ok('PAY off：オーナーの入口も、ポップアップも出ない', !doc.querySelector('[data-pay-entry]') && !doc.getElementById('paySheet') && !doc.querySelector('[data-pay-badge]'));
}
// ---- オーナーの入口 ----
const LIST = { success: true, monthKey: '2026-11', gate: { ok: true }, header: { unpaid: 1, check: 1, paid: 0, waived: 0, dueCustomers: 2, unlinkedRows: 0, holdsPending: 0, safetyNet: 0, methodUnknown: 1 },
  customers: [
    { customerId: 'C1', name: '<b>テスト</b> 太郎', lines: [{ lineKey: 'k1', kind: 'monthly', payAmount: 16500, state: 'unpaid', reasons: [], methodRaw: '振込', markId: null }], orphans: [], tasks: [], history: [] },
    { customerId: 'C3', name: 'テスト 次郎', lines: [{ lineKey: 'k3', kind: 'monthly', payAmount: 16500, state: 'check', reasons: ['method_unknown'], methodRaw: '', markId: null }], orphans: [], tasks: [], history: [] },
  ] };
{
  const t = win({ owner: false, reply: () => LIST });
  t.w.PayUI.ownerEntry(t.doc.getElementById('box')); await settle();
  ok('トレーナーには入口を出さない（呼びもしない）', !t.doc.querySelector('[data-pay-entry]') && t.calls.length === 0);
  const { w, doc, calls } = win({ owner: true, reply: (b) => (b.action === 'p_markOwner' ? { success: true, markId: 'm1' } : LIST) });
  w.PayUI.ownerEntry(doc.getElementById('box')); await settle();
  const e = doc.querySelector('[data-pay-entry]');
  ok('オーナーには入口（未払いの数）', !!e && /未払い 1/.test(e.textContent));
  e.click(); await settle();
  const c1 = doc.querySelector('[data-cid="C1"]'), c3 = doc.querySelector('[data-cid="C3"]');
  ok('名前は文字として入る（<b> が要素にならない）', c1 && c1.querySelector('.pay-name').textContent.includes('<b>') && !c1.querySelector('.pay-name b'));
  ok('確認が要る（支払い方が分からない）行に済のボタンを出さない', c3 && ![...c3.querySelectorAll('button')].some((b) => /済/.test(b.textContent)));
  ok('確認が要るは理由の短い語', c3.textContent.includes('支払い方が分からない'));
  const payBtn = [...c1.querySelectorAll('button')].find((b) => /済/.test(b.textContent));
  payBtn.click(); await settle();
  const sh = doc.querySelector('.pay-sheet');
  ok('済▾ は5つの方法', sh && [...sh.querySelectorAll('button')].filter((b) => b.textContent !== '×').length === 5);
  [...sh.querySelectorAll('button')].find((b) => b.textContent === '振込').click(); await settle();
  const m = calls.find((x) => x.action === 'p_markOwner');
  ok('済を送る（方法・行の鍵・clientReqId）', m && m.method === 'transfer' && m.lineKey === 'k1' && /^p[0-9a-f]{24}$/.test(m.clientReqId), JSON.stringify(m));
  const toast = doc.querySelector('.pay-toast');
  ok('ダイアログなしで［元に戻す］', toast && /元に戻す/.test(toast.textContent));
}
// ---- 再引き落とし待ち（決定0226・オーナーだけ） ----
{
  const RL = { ...LIST, header: { ...LIST.header, unpaid: 0, retry_wait: 1 }, customers: [
    { customerId: 'C5', name: 'テスト 五郎', lines: [{ lineKey: 'k5', kind: 'monthly', payAmount: 16500, state: 'retry_wait', reasons: [], methodRaw: 'クレジット継続', markId: null }], orphans: [], tasks: [], history: [] }] };
  const { w, doc } = win({ owner: true, reply: () => RL });
  w.PayUI.ownerEntry(doc.getElementById('box')); await settle();
  doc.querySelector('[data-pay-entry]').click(); await settle();
  const c5 = doc.querySelector('[data-cid="C5"]');
  const secs = [...doc.querySelectorAll('.pay-sec')].map((x) => x.textContent);
  ok('再引き落とし待ちは自分の見出しに並ぶ（未払いに混ぜない）', secs.includes('再引き落とし待ち（1）') && !secs.some((t) => /^未払い/.test(t)), JSON.stringify(secs));
  ok('再引き落とし待ちの行に状態の語と済のボタン', !!c5 && c5.textContent.includes('再引き落とし待ち') && [...c5.querySelectorAll('button')].some((b) => /済/.test(b.textContent)));
  ok('見出しに再引き落とし待ちの数', /再引き落とし待ち 1/.test(doc.querySelector('.pay-sum').textContent));
}
// ---- 確認待ち（都度・決定0228・オーナーだけ） ----
{
  const RL = { ...LIST, header: { ...LIST.header, unpaid: 0, owner_check: 1 }, customers: [
    { customerId: 'C6', name: 'テスト 六郎', lines: [{ lineKey: 'k6', kind: 'monthly', payAmount: 16500, state: 'owner_check', reasons: [], methodRaw: 'ペイペイ', markId: null }], orphans: [], tasks: [], history: [] }] };
  const { w, doc } = win({ owner: true, reply: () => RL });
  w.PayUI.ownerEntry(doc.getElementById('box')); await settle();
  doc.querySelector('[data-pay-entry]').click(); await settle();
  const c6 = doc.querySelector('[data-cid="C6"]');
  const secs = [...doc.querySelectorAll('.pay-sec')].map((x) => x.textContent);
  ok('確認待ちは自分の見出しに並ぶ（未払いに混ぜない）', secs.includes('確認待ち（1）') && !secs.some((t) => /^未払い/.test(t)), JSON.stringify(secs));
  ok('確認待ちの行に状態の語と済のボタン', !!c6 && c6.textContent.includes('確認待ち') && [...c6.querySelectorAll('button')].some((b) => /済/.test(b.textContent)));
  ok('見出しに確認待ちの数', /確認待ち 1/.test(doc.querySelector('.pay-sum').textContent));
}
// ---- 戻った月・退会（確認が要る・付けた記録が勝つ＝済のボタンを出す・2026-12-01） ----
{
  const RL = { ...LIST, header: { ...LIST.header, unpaid: 0, check: 3 }, customers: [
    { customerId: 'C7', name: 'テスト 七郎', lines: [{ lineKey: 'k7', kind: 'monthly', payAmount: 16500, state: 'check', reasons: ['reverted'], methodRaw: '', markId: null }], orphans: [], tasks: [], history: [] },
    { customerId: 'C8', name: 'テスト 八郎', lines: [{ lineKey: 'k8', kind: 'monthly', payAmount: 16500, state: 'check', reasons: ['withdrawn'], methodRaw: '', markId: null }], orphans: [], tasks: [], history: [] },
    { customerId: 'C9', name: 'テスト 九郎', lines: [{ lineKey: 'k9', kind: 'monthly', payAmount: 16500, state: 'check', reasons: ['withdrawn', 'overlap'], methodRaw: '', markId: null }], orphans: [], tasks: [], history: [] }] };
  const { w, doc } = win({ owner: true, reply: () => RL });
  w.PayUI.ownerEntry(doc.getElementById('box')); await settle();
  doc.querySelector('[data-pay-entry]').click(); await settle();
  const btns = (cid) => [...doc.querySelector('[data-cid="' + cid + '"]').querySelectorAll('button')].map((b) => b.textContent);
  ok('戻った月：理由の名前と［済］', doc.querySelector('[data-cid="C7"]').textContent.includes('前の契約に戻った') && btns('C7').some((t) => /済/.test(t)), JSON.stringify(btns('C7')));
  ok('退会：理由の名前と［済］［免除］', doc.querySelector('[data-cid="C8"]').textContent.includes('退会') && btns('C8').some((t) => /済/.test(t)) && btns('C8').includes('免除'));
  ok('退会＋重なり：［済］を出さない（重なりは確かめてから）', !btns('C9').some((t) => /済/.test(t)));
}
// ---- トレーナーのポップアップ ----
const POP1 = { success: true, items: [{ monthKey: '2026-11', lineKey: 'k1', kind: 'monthly', payAmount: 16500 }], tasks: [] };
{
  let reply = POP1;
  const { w, doc, calls } = win({ owner: false, reply: (b) => (b.action === 'p_markStore' ? { success: true, markId: 'm9' } : reply) });
  const head = doc.getElementById('box');
  w.PayUI.onCustomerOpen('C1', 'テスト 太郎', head); await settle();
  ok('未払いがあれば下からシート', !!doc.getElementById('paySheet') && /16,500/.test(doc.getElementById('paySheet').textContent));
  ok('見出しに印', /要対応 1/.test(head.textContent));
  doc.getElementById('paySheet').remove();
  w.PayUI.onCustomerOpen('C1', 'テスト 太郎', head); await settle();
  ok('同じ中身では同じ日に2回目は自動で出ない', !doc.getElementById('paySheet'));
  head.querySelector('[data-pay-badge]').click(); await settle();
  ok('見出しの印から開き直せる', !!doc.getElementById('paySheet'));
  doc.getElementById('paySheet').remove();
  reply = { ...POP1, tasks: [{ taskId: 't1', todoBody: '<i>見本</i>', rev: 1 }] };
  w.PayUI.onCustomerOpen('C1', 'テスト 太郎', head); await settle();
  const s2 = doc.getElementById('paySheet');
  ok('中身が変わればまた出る', !!s2);
  ok('やることの本文は文字として入る', s2 && s2.textContent.includes('<i>見本</i>') && !s2.querySelector('i'));
  [...s2.querySelectorAll('button')].find((b) => b.textContent === '現金で受け取った').click(); await settle();
  const ms = calls.find((x) => x.action === 'p_markStore');
  ok('受け取ったを送る（cash・clientReqId）', ms && ms.method === 'cash' && !!ms.clientReqId);
  const raw = w.localStorage.getItem('pay_seen_v1') || '';
  ok('端末に保存するのはハッシュと日付だけ', !raw.includes('見本') && !raw.includes('16500') && !raw.includes('テスト'), raw);
}
{
  const { w, doc } = win({ owner: false, badStorage: true, reply: () => POP1 });
  w.PayUI.onCustomerOpen('C1', 'テスト 太郎', doc.getElementById('box')); await settle();
  ok('localStorage が投げても出る（安全側）', !!doc.getElementById('paySheet'));
}
{
  const { w, doc } = win({ owner: false, reply: () => ({ success: true, items: [], tasks: [] }) });
  w.PayUI.onCustomerOpen('C1', 'テスト 太郎', doc.getElementById('box')); await settle();
  ok('出すものが無ければ出さない', !doc.getElementById('paySheet') && !doc.querySelector('[data-pay-badge]'));
}
// ---- 見た目と配線 ----
ok('ボタンは 44px 以上', /\.pay-btn\{min-height:44px;min-width:44px/.test(SRC));
ok('innerHTML を使わない', !/innerHTML/.test(SRC));
{
  //   理由の語はすべて画面の名前を持つ（新しく足した理由が英語のまま出ない・2026-12-01 reverted・withdrawn）
  const { MONTH_REASONS, ROW_REASONS, SOFT_REASONS } = await import('../src/lib/pay-due.js');
  const m = SRC.match(/var REASON = \{([\s\S]*?)\};/);
  const keys = m ? [...m[1].matchAll(/([a-z_]+):\s*'/g)].map((x) => x[1]) : [];
  const miss = [...MONTH_REASONS, ...ROW_REASONS, ...SOFT_REASONS].filter((r) => !keys.includes(r));
  ok('理由の語はすべて画面の名前を持つ', keys.length > 0 && miss.length === 0, JSON.stringify(miss));
  const sm = SRC.match(/var SOFT = (\[[^\]]*\]);/);
  ok('画面の SOFT は Worker の SOFT_REASONS と同じ（済を出す理由の一覧がずれない）', !!sm && JSON.stringify(JSON.parse(sm[1].replace(/'/g, '"'))) === JSON.stringify(SOFT_REASONS), sm && sm[1]);
  const PAYR = readFileSync(join(ROOT, 'worker/src/routes/pay.js'), 'utf8');
  const hm = PAYR.match(/const HARD = new Set\((\[[\s\S]*?\])\)/);
  const hard = hm ? JSON.parse(hm[1].replace(/'/g, '"')) : [];
  ok('サーバーの HARD に SOFT の理由が入っていない', hard.length > 0 && SOFT_REASONS.every((r) => !hard.includes(r)), JSON.stringify(hard));
}
ok('index.html：pay.js を読む', /<script src="pay\.js\?v=2026-12-01c"><\/script>/.test(HTML));
ok('index.html：オーナーだけの欄に入口', /row\(ow, '当日キャンセルを取り消す'[\s\S]{0,200}PayUI\.ownerEntry\(ow\)/.test(HTML));
ok('index.html：顧客の詳細でポップアップ', /staffHead\(box, name \+ ' 様', '顧客一覧 › 顧客の詳細'\);[\s\S]{0,200}PayUI\.onCustomerOpen\(customerId, name/.test(HTML));
ok('index.html：顧客一覧に数の印', /PayUI\.flags\(function\(n\)/.test(HTML));

console.log(`${fail ? '❌' : '✅'} 支払いの画面（設計75） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
