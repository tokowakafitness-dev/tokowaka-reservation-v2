// 設計55 カルテの画面の使いやすさ（片手で迷わず速く）：本番の liff/karte.js を jsdom で動かし、入口から描いて値で確かめる・2026-11-24
//   実行: node worker/test/liff-karte-ui-polish.test.js
//
//   U1 種目が空のときの案内が、実在するボタンの名前だけを言う
//   U2 セットの × は ✎ の中へ（全部の幅で4列＝設計78 で ✓ の列をやめた）
//   U3 外す・セットを消すの直後に「〇〇を外しました［元に戻す］」（確認のダイアログは増やさない・休憩の帯と下書きも戻す）
//   U4 前回の行 14px ネイビー・番号 15px・見出し 12px
//   U5 終了音は上部に1つ・種目ごとは秒数だけを「＋ セット」の行へ
//   U6 取り込みの画面：AI が使えるときは「AIで振り分ける」が塗り・「読み取る」が枠・入力欄6行（使えないときは今までどおり）
//   U7 下のタブ：上にアイコン（インライン SVG）・下にラベル1行（11px）
//   U8 記録の画面：保存は見出しの右上・下の帯は出さない（設計80：種目を足すは全画面のシート）
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。名前はすべて架空

// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { swipeLeft, exRow, setRow } from './_swipe.mjs';
import { findBig } from './_addex.mjs';
// 2026-11-25：部位は開閉式の見出し（押すと中の種目）。見えていなければ部位を順に開いて探す
const kPill = (root, t) => { const f = () => [...root.querySelectorAll('button.k-pill')].find((x) => x.textContent === t); let b = f(); if (b) return b; for (const g of [...root.querySelectorAll('button.k-partgroup')]) { const cur = [...root.querySelectorAll('button.k-partgroup')].find((x) => x.getAttribute('data-part') === g.getAttribute('data-part')); if (cur && cur.getAttribute('aria-expanded') !== 'true') cur.click(); b = f(); if (b) return b; } return undefined; };

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 12; i++) await tick(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';

const HIST = [{ session_id: 'P1', session_date: '2026-10-25', created_at: 100, author_trainer_id: 'T1', rev: 1, sets: [
  { exercise: 'スクワット', set_no: 1, weight_kg: 50, reps: 10 }, { exercise: 'スクワット', set_no: 2, weight_kg: 50, reps: 8 }] }];

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true }); dom.window.__KARTE_REST_UI = true;   // 休憩タイマーは画面では一旦出さない（2026-11-25）。検査では動きを守り続ける
  const w = dom.window;
  const sent = [];
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirms = 0; w.confirm = () => { w.confirms++; return true; };
  w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  if (o.vv) w.visualViewport = Object.assign({ addEventListener() {}, removeEventListener() {}, width: 390 }, o.vv);
  w.cfg = Object.assign({ sessions: [], aiDraft: true, aiConsent: 'agreed', hangSave: false }, o);
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body);
    const c = w.cfg;
    let r;
    if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: c.aiDraft, aiConsent: c.aiConsent, sessions: c.sessions, best: [] };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [{ name: 'ベンチプレス', part: 'chest' }], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: '会員', trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else if (body.action === 'k_addTraining') {
      if (c.hangSave) await new Promise((res) => { w.releaseSave = res; });
      r = { success: true, sessionId: 'N1', rev: 1 };
    }
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
const btns = (root, t) => [...root.querySelectorAll('button')].filter((x) => x.textContent.indexOf(t) === 0);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const draftOf = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
const names = (w) => (draftOf(w) || { items: [] }).items.map((x) => x.exercise);
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const set = (w0, r0, done, extra) => Object.assign({ w: String(w0), r: String(r0), done: done }, extra || {});
function seed(w, items, extra) { w.localStorage.setItem(DKEY, JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, items, reqId: 'kreq1', pending: null, at: Date.now(), openEi: 0 }, extra || {}))); }
async function openRecord(w) { w.KarteUI.open('C1', '会員', 'training'); await settle(); const b0 = btn(R(w), '記録の入力（途中）を開く') || btn(R(w), '＋ 今日の記録'); if (b0) { b0.click(); await settle(); } }
const ITEMS = () => [
  { exercise: 'ベンチプレス', sets: [set(50, 10, true, { note: 'メモA' }), set(50, 8, false)] },
  { exercise: 'スクワット', sets: [set(60, 8, true)] },
  { exercise: 'レッグプレス', sets: [set(100, 12, false)] }];
//   設計81：種目 ei の中身は種目のページ。開いていなければカードを押して開く（本番の入口）
const exBlock = (w, ei) => {
  const pg = () => R(w).querySelector('.k-trform.k-pgmode') && R(w).querySelector('.k-expage[data-page="' + ei + '"]');
  if (!pg()) { const c = R(w).querySelectorAll('button.k-excard')[ei]; if (c) c.click(); }
  return pg() || null;
};
const undoBar = (w) => R(w).querySelector('.k-undo');
//   設計81：ページの中で、✓のセットの下にある＝そのページの種目。ページ／一覧の先頭（置き場所が無い）＝'top'
//   設計93：帯は画面の下の箱（.k-kpdock）。どの種目の休憩か（rest.pos）は data-rest-ei で見る
const restHost = (w) => { const b = R(w).querySelector('.k-restbar'); if (!b || !b.children.length || b.style.display === 'none') return null; if (b.closest('.k-kpdock')) return b.getAttribute('data-rest-ei') || 'top'; const pg = b.closest('.k-expage[data-page]'); if (pg) return b.parentNode.firstElementChild === b ? 'top' : pg.getAttribute('data-page'); const h = b.closest('[data-ei]'); return h ? h.getAttribute('data-ei') : 'top'; };
const shown = (w, e) => !!e && w.getComputedStyle(e).display !== 'none';
//   ✎ を押すとセットに memoOpen（画面の開閉の印）が付く＝中身の比べ合わせからは外す
const itemsOf = (w) => JSON.stringify((draftOf(w) || { items: [] }).items, (k, v) => (k === 'memoOpen' ? undefined : v));

// ================= U1 種目が空のときの案内（設計56 で「どう始めますか？」の3つのボタンに置き換え） =================
for (const [label, sessions] of [['過去の記録なし', []], ['過去の記録あり', HIST]]) {
  const { w } = boot({ sessions });
  await openRecord(w);
  ok('U1 ★' + label + '：空のときは「どう始めますか？」と始め方のボタン（案内の文で存在しないボタンを指さない）', R(w).querySelector('.k-start').textContent.includes('どう始めますか？') && !![...R(w).querySelectorAll('.k-start button')].find((b) => b.textContent === '手動で入れる'));
  ok('U1 ' + label + '：「前回の内容で始める」（存在しないボタン）を言わない', !R(w).textContent.includes('前回の内容で始める'));
}

// ================= U2 セットの × は ✎ の中へ =================
{
  const { w } = boot();
  seed(w, ITEMS());
  await openRecord(w);
  const rows = [...exBlock(w, 0).querySelectorAll('.k-setrow')].filter((r) => r.querySelector('input'));
  ok('U2 ★セットの行に × のボタンが無い（✎ の右に消すボタンを置かない）', rows.length === 2 && rows.every((r) => !r.querySelector('.k-setdel') && ![...r.querySelectorAll('button')].some((b) => /消す/.test(b.getAttribute('aria-label') || ''))));
  ok('U2 セットの行は5列（番号・前回・重量・回数・✎＝設計78 で ✓ をやめた・設計93 で前回の列）', rows.every((r) => r.children.length === 5 && r.children[1].classList.contains('k-prevc')) && rows.every((r) => !r.querySelector('button[aria-label$="実施済みにする"]')), rows.map((r) => r.children.length).join(','));
  ok('U2 ★5列の幅の指定（22px 58px 1fr 1fr 44px）が既定（設計93）', /#karteRoot \.k-setrow\{display:grid;grid-template-columns:22px 58px minmax\(0,1fr\) minmax\(0,1fr\) 44px;/.test(SRC));
  ok('U2 行のボタンは44px以上', rows.every((r) => [...r.querySelectorAll('button')].every((b) => /min-width:\s*44px/.test(b.style.cssText) && /min-height:\s*44px/.test(b.style.cssText))));
  exBlock(w, 0).querySelector('button[aria-label^="2セット目のメモ"]').click(); await settle();
  //   2026-12-03 オーナー：✎ の中にも消すボタンは置かない（消すのは左へ滑らせる操作だけ・設計79）
  ok('U2 ★✎ を開いても「このセットを消す」は無い', !btn(exBlock(w, 0), 'このセットを消す') && !R(w).querySelector('.k-setdel2') && ![...R(w).querySelectorAll('button')].some((b) => /セット目を消す$/.test(b.getAttribute('aria-label') || '')) && !!R(w).querySelector('input[aria-label^="2セット目のメモ"]'));
}

// ================= U3 消す（左へ滑らせる・2026-12-03 に［外す］は外した）→ 元に戻す（種目） =================
{
  const { w } = boot();
  seed(w, ITEMS(), { openEi: 1 });
  await openRecord(w);
  //   レッグプレスの回数を確定（設計78：✓ の代わり）→ 休憩の帯はレッグプレス（2番）に付く。ただし開いている種目しかセットが出ないので、開いてから押す
  btn(R(w), 'レッグプレス').click(); await settle();
  exBlock(w, 2).querySelector('input[aria-label=\"1セット目の回数\"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：回数の欄の確定で休憩を数える
  ok('U3 前提：休憩の帯はレッグプレス（2番）', restHost(w) === '2', restHost(w));
  btn(R(w), 'スクワット').click(); await settle();   // スクワットを開く
  const before = JSON.stringify(draftOf(w).items);
  const openBefore = draftOf(w).openEi;
  await swipeLeft(w, exRow(R(w), 1), settle);
  ok('U3 外すとすぐ消える（確認のダイアログを出さない）', JSON.stringify(names(w)) === '["ベンチプレス","レッグプレス"]' && w.confirms === 0 && w.alerts.length === 0, JSON.stringify(names(w)));
  exBlock(w, 1);   // 設計81：帯はページの中＝レッグプレスのページで見る
  ok('U3 休憩の帯は外した後も同じ種目（レッグプレス＝1番）', restHost(w) === '1', restHost(w));
  R(w).querySelector('.k-expage .k-pgback').click(); await settle(); await new Promise((r) => setTimeout(r, 30));
  const ub = undoBar(w);
  const ubtn = ub && btn(ub, '元に戻す');
  ok('U3 ★直後に「スクワットを外しました［元に戻す］」・44px 以上・読み上げ', !!ub && ub.textContent.indexOf('スクワットを外しました') === 0 && !!ubtn && /min-height:\s*44px/.test(ubtn.style.cssText) && ub.getAttribute('role') === 'status');
  ubtn.click(); await settle();
  ok('U3 ★元に戻すと、同じ位置に・セット・メモごと戻る（下書きも）', JSON.stringify(draftOf(w).items) === before, JSON.stringify(draftOf(w).items));
  ok('U3 開いていたページの種目を消したら一覧へ・元に戻しても一覧のまま（設計81）', openBefore === 1 && draftOf(w).openEi === -1, String(draftOf(w).openEi));
  ok('U3 元に戻した後は案内が消える', !undoBar(w));
  btn(R(w), 'レッグプレス').click(); await settle();   // 帯は開いている種目の中にだけ出る
  ok('U3 ★休憩の帯も元の種目（レッグプレス＝2番）に戻る', restHost(w) === '2', restHost(w));
}
// ---- 休憩の帯を持っていた種目を外す → 止まる → 元に戻すと続きから ----
{
  const { w } = boot();
  seed(w, ITEMS(), { openEi: 2 });
  await openRecord(w);
  exBlock(w, 2).querySelector('input[aria-label=\"1セット目の回数\"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：回数の欄の確定で休憩を数える
  ok('U3b 前提：休憩を数えている', restHost(w) === '2' && /休憩 \d:\d\d/.test(R(w).querySelector('.k-restbar').textContent));
  await swipeLeft(w, exRow(R(w), 2), settle);
  ok('U3b 帯を持つ種目を外すと休憩は止まる（今までどおり）', restHost(w) === null);
  btn(undoBar(w), '元に戻す').click(); await settle();
  exBlock(w, 2);   // 設計81
  ok('U3b ★元に戻すと休憩の帯が戻り、数え続ける', restHost(w) === '2' && /休憩 \d:\d\d/.test(R(w).querySelector('.k-restbar').textContent), restHost(w));
}
// ---- セットを消す → 元に戻す・次の操作で案内は消える ----
{
  const { w } = boot();
  seed(w, ITEMS());
  await openRecord(w);
  const before = itemsOf(w);
  exBlock(w, 0).querySelector('button[aria-label^="1セット目のメモ"]').click(); await settle();
  await swipeLeft(w, setRow(R(w), 0, 0), settle);
  ok('U3c セットを消すとすぐ消える', draftOf(w).items[0].sets.length === 1 && w.confirms === 0);
  ok('U3c ★「ベンチプレスの1セット目を消しました［元に戻す］」', !!undoBar(w) && undoBar(w).textContent.indexOf('ベンチプレスの1セット目を消しました') === 0, undoBar(w) && undoBar(w).textContent);
  btn(undoBar(w), '元に戻す').click(); await settle();
  ok('U3c ★元に戻すと同じ位置に・メモごと戻る', itemsOf(w) === before, itemsOf(w));
  exBlock(w, 0).querySelector('button[aria-label^="1セット目のメモ"]');   // 開いたまま
  await swipeLeft(w, setRow(R(w), 0, 0), settle);
  btn(exBlock(w, 0), '＋ セット').click(); await settle();
  ok('U3c ★次の操作（＋ セット）をしたら案内は消える＝古い「元に戻す」を後から押せない', !undoBar(w));
}
// ---- セットが1つの種目でセットを消す＝種目が消える → 元に戻す ----
{
  const { w } = boot();
  seed(w, ITEMS(), { openEi: 1 });
  await openRecord(w);
  const before = itemsOf(w);
  exBlock(w, 1).querySelector('button[aria-label^="1セット目のメモ"]').click(); await settle();
  await swipeLeft(w, setRow(R(w), 1, 0), settle);
  ok('U3d 最後のセットを消すと種目ごと消える（今までどおり）', JSON.stringify(names(w)) === '["ベンチプレス","レッグプレス"]');
  btn(undoBar(w), '元に戻す').click(); await settle();
  ok('U3d ★元に戻すと種目ごと戻る', itemsOf(w) === before, itemsOf(w));
}

// ---- 関門② 軽：消した後に残ったセットを直してから元に戻す → 両方残る／元に戻した後に見出しの保存 ----
{
  const { w, sent } = boot();
  seed(w, ITEMS());
  await openRecord(w);
  exBlock(w, 0).querySelector('button[aria-label^="1セット目のメモ"]').click(); await settle();
  await swipeLeft(w, setRow(R(w), 0, 0), settle);   // 50×10（✓・メモA）を消す → 残りは 50×8
  const wIn = exBlock(w, 0).querySelector('input[aria-label="1セット目の重量"]'), rIn = exBlock(w, 0).querySelector('input[aria-label="1セット目の回数"]');
  wIn.value = '55'; wIn.dispatchEvent(new w.Event('input', { bubbles: true }));
  rIn.value = '9'; rIn.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok('U3e 前提：数字を直しても描き直さない＝元に戻すの案内は残っている', !!undoBar(w));
  btn(undoBar(w), '元に戻す').click(); await settle();
  const s0 = draftOf(w).items[0].sets;
  ok('U3e ★消したセット（50×10・メモ）が元の位置に戻り、消した後に直した数字（55×9）も残る', s0.length === 2 && s0[0].w === '50' && s0[0].r === '10' && s0[0].note === 'メモA' && s0[1].w === '55' && s0[1].r === '9', JSON.stringify(s0));
  R(w).querySelector('.k-entryhead button.k-hsave').click(); await settle();   // 設計78：✓ を押さなくても回数のあるセットは送る
  const add = sent.filter((x) => x.action === 'k_addTraining');
  const bp = add.length ? add[0].items.find((x) => x.exercise === 'ベンチプレス') : null;
  ok('U3e ★元に戻した後に見出しの保存：送る中身に消す前のセットと消した後の直しが両方入る', !!bp && JSON.stringify(bp.sets.map((x) => [x.weight, x.reps])) === '[[50,10],[55,9]]', JSON.stringify(add.map((x) => x.items)));
}
// ---- 関門② 軽：休憩中のセットを消す → 止まる → 元に戻すとそのセットの下で続きから ----
{
  const { w } = boot();
  seed(w, ITEMS());
  await openRecord(w);
  exBlock(w, 0).querySelector('input[aria-label=\"2セット目の回数\"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：回数の欄の確定で休憩を数える
  //   設計93：帯は画面の下の箱。どのセットの休憩か（rest.pos）は data-rest-ei／data-rest-si で見る
  const at = () => { const b = R(w).querySelector('.k-restbar'); return b && b.children.length && b.style.display !== 'none' ? b.getAttribute('data-rest-ei') + ':' + b.getAttribute('data-rest-si') : null; };
  ok('U3f 前提：休憩はベンチプレスの2セット目', at() === '0:1', String(at()));
  await swipeLeft(w, setRow(R(w), 0, 1), settle);   // 2026-12-03：消すのは左へ滑らせる操作だけ
  ok('U3f 休憩中のセットを消すと休憩は止まる（今までどおり）', restHost(w) === null, String(restHost(w)) + ' ' + (R(w).querySelector('.k-restbar') || {}).textContent);
  btn(undoBar(w), '元に戻す').click(); await settle();
  const bar = R(w).querySelector('.k-restbar');
  ok('U3f ★元に戻すと休憩が同じセット（ベンチプレスの2セット目）に戻り、数え続ける（帯は下の箱）', !!bar && /休憩 \d:\d\d/.test(bar.textContent) && !!bar.closest('.k-kpdock') && at() === '0:1', String(at()));
}

// ================= U4 文字の大きさ =================
{
  const { w } = boot({ sessions: HIST });
  seed(w, [{ exercise: 'スクワット', sets: [set(50, 10, false)] }]);
  await openRecord(w);
  exBlock(w, 0);   // 設計81：種目のページ
  const pv = R(w).querySelector('.k-prevh');
  ok('U4 ★前回は上の行でなく表の列の見出し（設計94：上のカードの前回の行はやめた）', !R(w).querySelector('.k-pgprev') && !!pv && pv.textContent === '前回 10/25', pv && pv.textContent);
  const no = R(w).querySelector('.k-setno');
  ok('U4 セットの番号は15px', !!no && no.textContent === '1' && /font-size:\s*15px/.test(no.style.cssText));
  const hd = R(w).querySelector('.k-sethead');
  ok('U4 セットの見出しは12px', !!hd && /font-size:\s*12px/.test(hd.style.cssText) && hd.textContent.includes('重量 kg'));
}

// ================= U5 終了音は上部に1つ・秒数は「＋ セット」の行 =================
{
  const { w } = boot();
  seed(w, ITEMS());
  await openRecord(w);
  const snd = btns(R(w), '終了音');
  ok('U5 ★終了音の切り替えは画面に1つ・種目の中に無い', snd.length === 1 && !snd[0].closest('[data-ei]'), String(snd.length));
  const add = btn(exBlock(w, 0), '＋ セット');
  const sel = R(w).querySelector('select[aria-label="ベンチプレスの休憩の秒数"]');
  ok('U5 ★種目ごとの秒数は「＋ セット」と同じ行', !!sel && !!add && sel.parentNode === add.parentNode && /min-height:\s*44px/.test(sel.style.cssText));
  ok('U5 種目の中に終了音・説明の行が無い', !exBlock(w, 0).textContent.includes('終了音') && !exBlock(w, 0).querySelector('.k-restrow'));
  snd[0].click(); await settle();
  ok('U5 終了音を切り替えると端末に覚える', w.localStorage.getItem('karte_rest_sound') === 'off' && btn(R(w), '終了音').textContent === '終了音：なし' && btn(R(w), '終了音').getAttribute('aria-pressed') === 'false');
  btn(R(w), '休憩タイマー').click(); await settle();
  ok('U5 休憩タイマーなしなら終了音も秒数も出さない', !btn(R(w), '終了音') && !R(w).querySelector('select[aria-label$="休憩の秒数"]'));
}

// ================= U6 取り込みの画面のボタンの強弱 =================
async function openImport(w) { await openRecord(w); R(w).querySelector('button.k-impgo').click(); await settle(); }
{
  const { w } = boot({ aiDraft: true, aiConsent: 'agreed' });
  await openImport(w);
  const ai = btn(R(w), 'AIで振り分ける'), rd = btn(R(w), 'ルールで振り分ける');
  ok('U6 ★AI が使えて同意あり：「AIで振り分ける」は塗り・［ルールで振り分ける］は白地に紺の枠のボタンで外部へ送る1行の下（2026-12-14）', !!ai && !!rd && !ai.classList.contains('out') && ai.classList.contains('k-btn') && rd.classList.contains('k-btn') && rd.classList.contains('out') && !rd.classList.contains('k-link') && rd.textContent === 'ルールで振り分ける' && R(w).querySelectorAll('.k-savebar .k-btn').length === 2 && !!(R(w).querySelector('.k-aiexplain').compareDocumentPosition(rd) & 4), (ai && ai.className) + ' / ' + (rd && rd.className));
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]');
  ok('U6 ★入力欄は6行', !!ta && ta.getAttribute('rows') === '6');
}
for (const [label, o] of [['同意なし', { aiDraft: true, aiConsent: 'none' }], ['同意を確かめられない', { aiDraft: true, aiConsent: 'unknown' }], ['AI 無効', { aiDraft: false, aiConsent: 'agreed' }]]) {
  const { w } = boot(o);
  await openImport(w);
  const rd = btn(R(w), 'ルールで振り分ける');
  ok('U6 ★' + label + '：AI のボタンは出ない・「ルールで振り分ける」は塗り（今までどおり）', !btn(R(w), 'AIで振り分ける') && !!rd && !rd.classList.contains('out'), rd && rd.className);
}

// ================= U7 下のタブ：アイコン＋ラベル1行 =================
{
  const { w } = boot();
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  const tabs = [...R(w).querySelectorAll('.k-tab')];
  const LABELS = ['概要', '体組成', 'トレーニング', '指導の履歴', '契約・会員'];
  ok('U7 ★タブは5つ・ラベルは今の文言のまま', tabs.length === 5 && JSON.stringify(tabs.map((t) => t.textContent)) === JSON.stringify(LABELS), JSON.stringify(tabs.map((t) => t.textContent)));
  ok('U7 ★各タブに SVG のアイコン（24px・線＝currentColor・外部読み込みなし）とラベル', tabs.every((t) => { const s = t.querySelector('svg'); const l = t.querySelector('.k-tab-l'); return !!s && s.namespaceURI === 'http://www.w3.org/2000/svg' && s.getAttribute('width') === '24' && s.getAttribute('stroke') === 'currentColor' && s.getAttribute('fill') === 'none' && s.getAttribute('aria-hidden') === 'true' && s.children.length >= 2 && !s.querySelector('image,use') && !!l; }));
  ok('U7 ラベルは11px・折り返さない・タブは56px以上', /#karteRoot \.k-tab\{min-height:56px;[^}]*font-size:11px;[^}]*white-space:nowrap;/.test(SRC) && !/@media \(min-width:400px\)\{#karteRoot \.k-tab\{/.test(SRC));
  //   390px 幅の5等分＝78px。左右の余白（タブの帯 4px・タブ 2px）を除いて 11px×文字数が収まるか（全角を1字 11px とする）
  const col = (390 - 8) / 5 - 4;
  ok('U7 ★390px 幅で一番長いラベル（トレーニング）も1行に収まる計算', LABELS.every((s) => s.length * 11 <= col), String(col));
  ok('U7 選んだタブだけ on・aria-selected', tabs[0].classList.contains('on') && tabs[0].getAttribute('aria-selected') === 'true' && tabs.slice(1).every((t) => !t.classList.contains('on') && t.getAttribute('aria-selected') === 'false'));
  tabs[3].click(); await settle();
  const on = R(w).querySelector('.k-tab.on');
  ok('U7 ★押すと切り替わる（指導の履歴）', !!on && on.textContent === '指導の履歴' && on.getAttribute('aria-selected') === 'true');
}

// ================= U8 記録の画面：保存は見出し・下の帯は種目の欄だけ =================
{
  const { w, sent } = boot({ sessions: HIST });
  seed(w, ITEMS());
  await openRecord(w);
  const head = R(w).querySelector('.k-entryhead');
  const hs = head && head.querySelector('button.k-hsave');
  ok('U8 ★保存は見出しの右上（44px 以上）', !!hs && hs.textContent === '保存する' && head.lastElementChild === hs && /#karteRoot \.k-hsave\{[^}]*min-height:44px;/.test(SRC));
  const bars = () => [...R(w).querySelectorAll('.k-trform .k-savebar')];
  ok('U8 ★何も開いていないときは下の帯を出さない・帯に保存のボタンが無い', bars().every((b) => !shown(w, b)) && !bars().some((b) => btn(b, '保存する')));
  ok('U8 決まった説明文（まとめて保存し…）を出さない', !R(w).textContent.includes('まとめて保存し'));
  //   見出しの日付：透明な日付の入力欄は日付の文字の部分だけ（保存・タイトルを覆わない）
  const ov = head.querySelector('.k-dateover');
  ok('U8 ★日付の入力欄は日付の文字の部分の中だけ（保存のボタン・タイトルを覆わない）', !!ov && !!ov.closest('.k-datehit') && !ov.closest('.k-datehit').contains(hs) && !ov.closest('.k-datehit').contains(head.querySelector('.k-entrytitle')) && /\d+\/\d+\(.\) ▾/.test(ov.closest('.k-datehit').textContent));
  ok('U8 見出しの名前と日付は今までどおり', / 様 ／ \d+\/\d+\(.\)/.test(head.querySelector('.k-entrydate').textContent));
  //   設計80：［選んだ種目を足す］の帯はやめた＝種目を足すは全画面のシート（押したら足す）
  R(w).querySelector('button.k-addopen').click(); await settle();
  ok('U8 ★種目を足すを開いても下の帯（k-pickbar）・フォームの余白（k-pickpad）は出さない・全画面のシート', !R(w).querySelector('.k-pickbar') && !R(w).querySelector('.k-trform.k-pickpad') && !!R(w).querySelector('.k-addsheet .k-sheetbox.k-full'));
  ok('U8 「＋ 種目を足す」は開いていることを読み上げる', R(w).querySelector('button.k-addopen').getAttribute('aria-expanded') === 'true');
    const bb = await findBig(R(w), 'ベンチプレス', settle); bb.click(); await settle();
  ok('U8 ★押すと足してシートが閉じる', !R(w).querySelector('.k-addsheet') && names(w).length === 4 && R(w).querySelector('button.k-addopen').getAttribute('aria-expanded') === 'false');
  //   見出しの保存 → 今までの保存の経路（buildPayload の中身・記録しない入力の確認）
  const expect = JSON.stringify(w.KarteUI._t.buildPayload(draftOf(w).items));
  w.cfg.hangSave = true;
  R(w).querySelector('.k-entryhead button.k-hsave').click(); await settle();
  const add = sent.filter((x) => x.action === 'k_addTraining');
  ok('U8 ★見出しの保存で今までの経路が動く（記録しない入力が無い＝確認を出さない・送る items は buildPayload のまま・設計78）', w.confirms === 0 && add.length === 1 && JSON.stringify(add[0].items) === expect, JSON.stringify(add.map((x) => x.items)));
  const hs2 = R(w).querySelector('.k-entryhead button.k-hsave');
  ok('U8 ★送信中は見出しの保存も押せない（送信中…）', !!hs2 && hs2.disabled === true && hs2.textContent === '送信中…');
  hs2.disabled = false; hs2.click(); await settle();   // 押せたとしても二重には送らない
  ok('U8 ★送信中にもう一度押しても二重に送らない', sent.filter((x) => x.action === 'k_addTraining').length === 1);
  w.releaseSave(); await settle();
  ok('U8 保存後の画面（記録しました）では見出しの保存を出さない', R(w).textContent.includes('記録しました') && !R(w).querySelector('.k-entryhead button.k-hsave'));
}

// ---- 設計80：シートを開いたまま画面を離れる → シートと後ろの止め（k-sheeton）・位置合わせを残さない ----
{
  const { w } = boot();
  seed(w, ITEMS());
  await openRecord(w);
  R(w).querySelector('button.k-addopen').click(); await settle();
  ok('U8t 前提：シートを開くと位置合わせ・後ろの止めがある', typeof w.KarteUI._sheetPlace() === 'function' && R(w).classList.contains('k-sheeton'));
  w.KarteUI.open('C1', '会員', 'notes'); await settle();
  ok('U8t ★タブを移るとシート・後ろの止め・位置合わせを外す', w.KarteUI._sheetPlace() === null && !R(w).classList.contains('k-sheeton') && !R(w).querySelector('.k-sheet'));
  await openRecord(w);
  R(w).querySelector('button.k-addopen').click(); await settle();
  R(w).querySelector('.k-entryhead button.k-back').click(); await new Promise((r) => setTimeout(r, 40)); await settle();   // 戻る（端末の戻ると同じ経路）
  ok('U8t ★記録の画面から戻るとシート・後ろの止め・位置合わせを外す', !R(w).classList.contains('k-entry') && w.KarteUI._sheetPlace() === null && !R(w).classList.contains('k-sheeton') && !R(w).querySelector('.k-sheet'));
}
// ---- 設計80：キーパッドで見える範囲が縮んでいる（visualViewport）＝シートの高さをその範囲に合わせる ----
{
  const { w } = boot({ vv: { height: 400, offsetTop: 0 } });
  w.innerHeight = 768;
  seed(w, ITEMS());
  await openRecord(w);
  R(w).querySelector('button.k-addopen').click(); await settle();
  const sh = R(w).querySelector('.k-addsheet');
  ok('U8v ★シートの高さは見える範囲（400px）・上は offsetTop', sh.style.height === '400px' && sh.style.top === '0px', sh.style.height + ' ' + sh.style.top);
  ok('U8v ★スクロールするのは候補の一覧（.k-addlist）だけ', /'#karteRoot \.k-addlist\{flex:1;min-height:0;overflow:auto;/.test(SRC) && /'#karteRoot \.k-sheetbox\.k-full\{[^']*overflow:hidden;/.test(SRC));
}

console.log(`liff-karte-ui-polish: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
