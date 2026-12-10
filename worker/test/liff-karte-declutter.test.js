// 設計94（2026-12-08 オーナー決定）：記録の画面の整理
//   ①一覧：取り込みはメモの見出しの右の小さなボタン（0件は上の始め方）・3つの切り替えは ⚙ 設定に畳む（描き直しでも保つ）・途中を戻した案内は1行
//   ②種目のページ：上のカードの前回の行をやめ、日付は表の列の見出し・補助は列の値・タグと自己ベストは1行
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open → 記録の画面 → カード → 種目のページ）から通して値で確かめる
//   実行: node worker/test/liff-karte-declutter.test.js
//   名前・ID はすべて架空

// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail !== undefined ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = () => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const st = (sid, ex, no, w, r, ord, o = {}) => Object.assign({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null, ord }, o);
//   11/10：ベンチプレスが2つ（ord 1 と 3）／11/24：ベンチプレス 60×10・60×10・60×8、スクワットは自重×15
const S_OLD = () => ({ session_id: 'S0', session_date: '2026-11-10', created_at: 50, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'スクワット', doneOnly: false }, { ord: 3, exercise: 'ベンチプレス', doneOnly: false }],
  sets: [st('S0', 'ベンチプレス', 1, 55, 10, 1), st('S0', 'ベンチプレス', 2, 55, 8, 1), st('S0', 'スクワット', 3, 70, 8, 2), st('S0', 'ベンチプレス', 4, 40, 12, 3)] });
const S_PREV = () => ({ session_id: 'S1', session_date: '2026-11-24', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'スクワット', doneOnly: false }],
  sets: [st('S1', 'ベンチプレス', 1, 60, 10, 1), st('S1', 'ベンチプレス', 2, 60, 10, 1), st('S1', 'ベンチプレス', 3, 60, 8, 1, { assist_reps: 5 }), st('S1', 'スクワット', 4, 0, 15, 2)] });
const sx = (w0, r0, o = {}) => Object.assign({ w: String(w0), r: String(r0) }, o);
const ITEMS = () => [
  { exercise: 'ベンチプレス', sets: [sx('62.5', 10), sx('', ''), sx(60, 8), sx('', '')] },
  { exercise: 'スクワット', sets: [sx(100, 5, { forced: true }), sx('', 15)] },
  { exercise: 'ベンチプレス', sets: [sx(40, 12, { drops: [{ w: '20', r: '10' }], note: '架空：ゆっくり下ろす' })] }];

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  if (o.restUi === false) w.__KARTE_REST_UI = false;
  w.idToken = jwt(); w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.matchMedia = (q) => ({ matches: /min-width:768px/.test(q) ? !!o.wide : false, media: q, addEventListener() {}, removeEventListener() {} });
  const sent = [];
  const sessions = o.sessions || [S_PREV(), S_OLD()];
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r;
    if (body.action === 'k_training' && body.sessionId) { const x = sessions.find((s) => s.session_id === body.sessionId); r = { success: true, karteSchema: 33, aiDraft: false, trace: 'live', extra: x, trainingEdit: true }; }
    else if (body.action === 'k_training' && body.before) r = { success: true, karteSchema: 33, aiDraft: false, sessions: sessions.filter((s) => s.session_date < body.before), best: [], more: false, nextCursor: null };
    else if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: false, sessions, best: [], exNote: true, trainingEdit: true, setNoteMember: o.snm === true };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: '甲野一郎', trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  if (o.kp) w.localStorage.setItem('karte_kp', o.kp);
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  if (o.items !== null) w.localStorage.setItem(DKEY, JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, reqId: 'kreq1', pending: null, at: Date.now(), openEi: -1, items: o.items || ITEMS(), memo: '', member: null }));
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const draft = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
async function openRec(w) {
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const b = [...R(w).querySelectorAll('button')].find((x) => /^(記録の入力（途中）を開く|＋ 今日の記録)/.test(x.textContent));
  if (b && !R(w).querySelector('.k-trform')) { b.click(); await settle(); }
}
async function openPage(w, i) { R(w).querySelectorAll('.k-trform button.k-excard')[i].click(); await settle(); }
const inp = (w, label) => R(w).querySelector('.k-expage input[aria-label="' + label + '"]');
const key = (w, k) => R(w).querySelector('.k-kpdock .k-kp [data-k="' + k + '"]');
async function press(w, ...ks) { for (const k of ks) { key(w, k).click(); await tick(); } }
const padOpen = (w) => R(w).classList.contains('k-kp') && w.getComputedStyle(R(w).querySelector('.k-kpdock .k-kp')).display !== 'none';
const shown = (w, e) => !!e && w.getComputedStyle(e).display !== 'none';
const restBar = (w) => R(w).querySelector('.k-kpdock .k-restbar');

const btnT = (w, re) => [...R(w).querySelectorAll('button')].find((b) => re.test(b.textContent));
const memoCard = (w) => R(w).querySelector('.k-memocard');
const mic = (w) => memoCard(w) && memoCard(w).querySelector('button.k-voicelog');
const gear = (w) => R(w).querySelector('button.k-setgear');
const tgRow = (w) => R(w).querySelector('.k-setrowtg');
const vis = (w, e) => { for (let x = e; x && x !== R(w); x = x.parentElement) { if (x.hidden || w.getComputedStyle(x).display === 'none') return false; } return !!e; };
const head = (w) => R(w).querySelector('.k-expage .k-sethead');
const cells = (w) => [...R(w).querySelectorAll('.k-expage .k-setrow:not(.k-sethead) .k-prevc')].map((x) => x.textContent);

// ================= D1 種目1件以上：取り込みはメモの見出しの右（小さく・44px 以上） =================
{
  const { w } = boot();
  await openRec(w);
  ok('D1-1 ★一覧の上（種目の前）に大きな取り込みのボタンが無い', !R(w).querySelector('.k-start button') && ![...R(w).querySelectorAll('button')].some((b) => /音声・メモから取り込む/.test(b.textContent) && !memoCard(w).contains(b)));
  const m = mic(w);
  ok('D1-2 ★メモのカードの見出しの行に「🎤 音声・メモから取り込む」が1つ', !!m && m.textContent === '🎤 音声・メモから取り込む' && R(w).querySelectorAll('button.k-voicelog').length === 1 && m.closest('.k-qrow') === memoCard(w).querySelector('.k-qrow'), m && m.outerHTML);
  ok('D1-3 押せる高さは44px 以上・見えている', !!m && parseInt(m.style.minHeight, 10) >= 44 && vis(w, m));
  if (m) m.click(); await settle();
  ok('D1-4 ★押すと取り込みの画面（押した後の動きは今のまま）', R(w).querySelector('.k-entrytitle') && R(w).querySelector('.k-entrytitle').textContent === '音声・メモから取り込む');
}
// ================= D2 種目0件：上の始め方に取り込み・メモの見出しには出さない・足すと出る =================
{
  const { w } = boot({ items: [] });
  await openRec(w);
  const st = R(w).querySelector('.k-start button.k-impgo');
  ok('D2-1 ★0件：上の「どう始めますか？」に「音声・メモから取り込む」', !!st && st.textContent === '音声・メモから取り込む' && vis(w, st));
  ok('D2-2 0件のときメモの見出しには出さない（同じ入口を2つ並べない）', !mic(w));
  st.click(); await settle();
  ok('D2-3 ★始め方の取り込みも押すと取り込みの画面', R(w).querySelector('.k-entrytitle').textContent === '音声・メモから取り込む');
}
{
  const { w } = boot({ items: [] });
  await openRec(w);
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();   // 下書きに1件入れて開き直す＝0件→1件
  w.localStorage.setItem(DKEY, JSON.stringify(Object.assign(draft(w) || {}, { v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, items: [{ exercise: 'スクワット', sets: [sx('', '')] }] })));
  await openRec(w);
  ok('D2-4 ★1件以上になったらメモの見出しに出る（どちらの状態でも取り込みに辿り着ける）', !!mic(w) && !R(w).querySelector('.k-start button.k-impgo'));
}
// ================= D3 ⚙ 設定：既定は畳む・押すと3つ・描き直しでも保つ =================
{
  const { w } = boot();
  await openRec(w);
  const g = gear(w);
  ok('D3-1 ⚙ 設定のボタンが1つ（44px 以上・aria-expanded=false）', !!g && g.textContent === '⚙ 設定' && g.getAttribute('aria-expanded') === 'false' && parseInt(g.style.minHeight, 10) >= 44, g && g.outerHTML);
  ok('D3-2 ★既定は畳む：休憩タイマー・終了音・端末のキーボードが見えない', !vis(w, btnT(w, /^休憩タイマー/)) && !vis(w, btnT(w, /^終了音/)) && !vis(w, btnT(w, /^端末のキーボード/)));
  g.click(); await settle();
  ok('D3-3 ★押すと3つが出る', vis(w, btnT(w, /^休憩タイマー：/)) && vis(w, btnT(w, /^終了音：/)) && vis(w, btnT(w, /^端末のキーボード：/)) && gear(w).getAttribute('aria-expanded') === 'true');
  btnT(w, /^休憩タイマー：/).click(); await settle();   // 切り替え＝draw() の描き直し
  ok('D3-4 ★切り替えを押して描き直しても開いたまま', vis(w, btnT(w, /^休憩タイマー：/)) && vis(w, btnT(w, /^端末のキーボード：/)));
  await openPage(w, 0); R(w).querySelector('.k-pgback').click(); await settle();
  ok('D3-5 種目のページから一覧へ戻っても開いたまま', vis(w, btnT(w, /^端末のキーボード：/)));
  ok('D3-5b ★描き直しを重ねても取り込みのボタンは1つ（増えない）', R(w).querySelectorAll('button.k-voicelog').length === 1, String(R(w).querySelectorAll('button.k-voicelog').length));
  await openRec(w); w.KarteUI.open('C1', '甲野一郎', 'training'); await settle(); await openRec(w);
  ok('D3-6 ★開き直しても開いたまま（メモリに覚える）', vis(w, btnT(w, /^端末のキーボード：/)) && gear(w).getAttribute('aria-expanded') === 'true');
  gear(w).click(); await settle();
  ok('D3-7 もう一度押すと畳む', !vis(w, btnT(w, /^端末のキーボード：/)) && gear(w).getAttribute('aria-expanded') === 'false');
}
// ================= D4 直す画面：⚙ の中は端末のキーボードだけ・取り込みとメモは出さない =================
{
  const { w } = boot({ items: null });
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const row = [...R(w).querySelectorAll('.k-dayrow')].find((r) => r.textContent.indexOf('11/24') === 0);
  row.click(); await settle();
  R(w).querySelector('button.k-dayedit').click(); await settle();
  ok('D4-0 前提：直す画面', R(w).textContent.includes('の記録を直す'));
  ok('D4-1 ★取り込み・メモのカードは出さない（今どおり）', !R(w).querySelector('button.k-voicelog') && !R(w).querySelector('.k-impgo') && !memoCard(w));
  const g = gear(w);
  if (g && g.getAttribute('aria-expanded') === 'false') { g.click(); await settle(); }
  ok('D4-2 ★⚙ の中は端末のキーボードだけ（休憩・終了音は出さない）', !!gear(w) && vis(w, btnT(w, /^端末のキーボード：/)) && !btnT(w, /^休憩タイマー/) && !btnT(w, /^終了音/));
}
// ================= D5 途中を戻した案内は1行 =================
{
  const { w } = boot();
  await openRec(w);
  ok('D5 ★「途中を戻しました（日時）」1行・最大24時間の文は画面に出さない', /途中を戻しました（\d+\/\d+ \d\d:\d\d）/.test(R(w).textContent) && !R(w).textContent.includes('最大24時間') && !R(w).textContent.includes('入力の途中を戻しました'), R(w).textContent.slice(0, 300));
}
// ================= D6 種目のページ：前回の行が無い・列の見出しに日付・補助は列の値 =================
for (const wide of [false, true]) {
  const tag = wide ? '（iPad 2列）' : '';
  const { w } = boot({ wide });
  await openRec(w); await openPage(w, 0);
  const info = R(w).querySelector('.k-expage .k-pginfo');
  ok('D6-1 ★上のカードに前回の行が無い' + tag, !!info && !info.querySelector('.k-pgprev') && !/前回/.test(info.textContent), info && info.textContent);
  ok('D6-2 ★部位のタグと自己ベストは1行に残す' + tag, !!info.querySelector('.k-tag') && !!info.querySelector('.k-pgbest') && info.querySelector('.k-tag').parentElement === info.querySelector('.k-pgbest').parentElement && /^自己ベスト /.test(info.querySelector('.k-pgbest').textContent), info.innerHTML);
  ok('D6-3 ★列の見出し「前回 11/24」' + tag, !!head(w) && head(w).children[1].textContent === '前回 11/24', head(w) && head(w).children[1].textContent);
  ok('D6-4 ★補助は前回の列の値へ（60×8+5）' + tag, JSON.stringify(cells(w)) === JSON.stringify(['60×10', '60×10', '60×8+5', '—']), JSON.stringify(cells(w)));
  inp(w, '1セット目の重量').focus(); await settle();
  const mini = R(w).querySelector('.k-expage .k-pgmini');
  ok('D6-5 キーパッドの間の1行は「部位 ｜ 自己ベスト」（前回は列で見える）' + tag, !!mini && !/前回/.test(mini.textContent) && mini.textContent.includes('自己ベスト'), mini && mini.textContent);
}
{
  //   前回が無い種目：見出しは「前回」だけ・セルは —
  const { w } = boot({ items: [{ exercise: 'ラットプルダウン', sets: [sx('', '')] }] });
  await openRec(w); await openPage(w, 0);
  ok('D6-6 ★前回が無い：見出しは「前回」・セルは —（日付を作らない）', head(w).children[1].textContent === '前回' && JSON.stringify(cells(w)) === '["—"]', head(w).children[1].textContent + ' ' + JSON.stringify(cells(w)));
}
{
  //   §0：前回を読めないときは見出しに日付を出さない・セルは ?（無いと言わない）
  const { w } = boot({ items: [{ exercise: 'ベンチプレス', sets: [sx('', '')] }] });
  const f0 = w.fetch;
  w.fetch = async (url, opt) => { const b = JSON.parse(opt.body); if (b.action === 'k_training' && b.before) throw new Error('net'); return f0(url, opt); };
  const d0 = draft(w); d0.sessionDate = '2026-11-01'; w.localStorage.setItem(DKEY, JSON.stringify(d0));   // 読んだ回（11/24・11/10）より前の日＝読み足す
  await openRec(w); await openPage(w, 0);
  ok('D6-7 ★読めない：見出しは「前回」・セルは ?', head(w).children[1].textContent === '前回' && JSON.stringify(cells(w)) === '["?"]', head(w).children[1].textContent + ' ' + JSON.stringify(cells(w)));
}

console.log(`${fail ? '❌' : '✅'} 記録の画面の整理（設計94・liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
