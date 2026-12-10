// 2026-12-04d 種目のページの紺の見出しがカードの列からはみ出す（Android・Galaxy Fold の実機）／セットの ✎ を案A（必要な印だけ）に：
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open → 記録の画面 → カード → ✎）から通して値で確かめる
//   実行: node worker/test/liff-karte-expage-fit.test.js
//   ★jsdom は配置を計算しない＝幅そのものは測れない。測れる形で守る：見出しの左右の margin が負でない（負なら上の .k-trform.k-pgmode の
//     overflow-x:clip がフォームの幅で切り、帯の左右の余白が消えて右端の「1/3」が切れる）・box-sizing:border-box・右の余白が残る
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
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = () => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const st = (w0, r0) => ({ w: String(w0), r: String(r0) });

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.idToken = jwt(); w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.matchMedia = (q) => ({ matches: /min-width:768px/.test(q) ? !!o.wide : false, media: q, addEventListener() {}, removeEventListener() {} });
  const sent = [];
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r;
    if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: false, sessions: [], best: [], exNote: true, trainingEdit: true, setNoteMember: o.snm === true };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: '甲野一郎', trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  w.localStorage.setItem(DKEY, JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, reqId: 'kreq1', pending: null, at: Date.now(), openEi: -1,
    items: [{ exercise: 'ベンチプレス', sets: [st(60, 10), st(60, 8)] }, { exercise: 'スクワット', sets: [st(80, 10)] }, { exercise: 'ラットプルダウン', sets: [st(45, 12)] }], memo: '', member: null }));
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
async function openPage(w, i) {
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const b = [...R(w).querySelectorAll('button')].find((x) => /^(記録の入力（途中）を開く|＋ 今日の記録)/.test(x.textContent));
  if (b && !R(w).classList.contains('k-entry')) { b.click(); await settle(); }
  const cs = [...R(w).querySelectorAll('.k-trform button.k-excard')];
  cs[i].click(); await settle();
}
const px = (v) => parseFloat(v || '0') || 0;

// ================= F1 種目のページの紺の見出しはカードの列の中に収まる（スマホ・iPad） =================
for (const wide of [false, true]) {
  const tag = wide ? '（768px 以上）' : '（スマホ）';
  const { w } = boot({ wide });
  await openPage(w, 0);
  const head = R(w).querySelector('.k-trform.k-pgmode > .k-expage > .k-pghead');
  ok('F1-0 前提：ページの見出し（← 一覧・種目名・⇄・1/3）が出る' + tag, !!head && head.lastElementChild.classList.contains('k-pgno') && head.lastElementChild.textContent === '1/3');
  const cs = w.getComputedStyle(head), form = w.getComputedStyle(R(w).querySelector('.k-trform.k-pgmode'));
  ok('F1-1 前提：ページの間のフォームは横を切る（overflow-x:clip＝はみ出した分は見えない）' + tag, form.overflowX === 'clip', form.overflowX);
  ok('F1-2 ★見出しの左右の margin が負でない（フォームの外へ広げない＝切られて右端の「1/3」が欠けない）' + tag, px(cs.marginLeft) >= 0 && px(cs.marginRight) >= 0, cs.marginLeft + ' / ' + cs.marginRight);
  ok('F1-3 ★見出しは box-sizing:border-box（余白を幅に足して右へ出さない・index.html の * に頼らない）' + tag, cs.boxSizing === 'border-box', cs.boxSizing);
  ok('F1-4 ★右の余白が残る（「1/3」が帯の端に貼りつかない）' + tag, px(cs.paddingRight) >= 10 && px(cs.paddingLeft) >= 10, cs.paddingLeft + ' / ' + cs.paddingRight);
  ok('F1-5 見出しの中身は幅を固定しない（種目名が縮む・番号は折れない）' + tag, w.getComputedStyle(head.querySelector('.k-pgtitle')).minWidth === '0px' && w.getComputedStyle(head.querySelector('.k-pgno')).flexShrink === '0');
}

// ================= F2 セットの ✎ は案A：入力1行＋［補助 ＿回］［無理やり］［ドロップ＋］の1行だけ =================
for (const snm of [false, true]) {
  const tag = snm ? '（お客様に見える）' : '';
  const { w } = boot({ snm });
  await openPage(w, 0);
  R(w).querySelector('.k-expage button[aria-label^="1セット目のメモ"]').click(); await settle();
  const note = R(w).querySelector('.k-expage .k-setnote');
  const kids = note ? [...note.children] : [];
  const mi = note && note.querySelector('input[aria-label="1セット目のメモ（200字まで）"]');
  const panel = note && note.querySelector(':scope > .k-extpanel');
  const rows = panel ? [...panel.children] : [];
  ok('F2-1 ★✎ の中身は入力・補助/無理やり/ドロップ＋の行だけ' + tag + '（' + kids.map((k) => k.className || k.tagName).join(',') + '）',
    kids[0] === mi && kids[kids.length - 1] === panel && kids.length === (snm ? 3 : 2) && rows.length === 1);
  ok('F2-2 ★注意は placeholder（I55）・欄の下に注意書きの行が無い' + tag, !!mi && mi.getAttribute('placeholder') === 'メモ（痛み・服薬は「注意すること」へ）' && !note.textContent.includes('痛み') && !note.textContent.includes('診断'), note && note.textContent);
  ok('F2-3 ★定型のボタン・「数え方」の行は無い' + tag, !note.querySelector('.k-memochips') && !note.querySelector('.k-exthelp') && !note.textContent.includes('数え方'));
  const row = rows[0];
  const parts = row ? [...row.querySelectorAll('input,button')].map((x) => x.getAttribute('aria-label')) : [];
  ok('F2-4 ★1行に［補助 ＿回］［無理やり］［ドロップ＋］' + tag, parts.join('|') === '1セット目の補助の回数|1セット目を無理やりにする|1セット目にドロップを足す' && row.querySelector('.k-dropadd').textContent === 'ドロップ＋', parts.join('|'));
  if (snm) ok('F2-5 お客様に見えるときは「お客様に見えます」の印を残す（誰が読むか）', !!note.querySelector('.k-notevis'));
  row.querySelector('.k-dropadd').click(); await settle();
  const p2 = R(w).querySelector('.k-expage .k-setnote > .k-extpanel');
  ok('F2-6 ドロップ＋で段は行の下に足す（入力は今のまま）・ドロップ＋は同じ行に残る' + tag, !!p2 && p2.children.length === 2 && p2.children[1].classList.contains('k-droprow') && !!p2.children[0].querySelector('.k-dropadd')
    && !!p2.querySelector('input[aria-label="1セット目のドロップ1段目の重量"]'));
}

console.log(`${fail ? '❌' : '✅'} 種目のページの見出しの幅・✎ の案A（2026-12-04d・liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
