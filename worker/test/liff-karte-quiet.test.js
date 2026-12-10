// 設計95（2026-12-09 オーナーの実機フィードバック）：記録の画面の一覧を静かに
//   並び＝日付の帯 → 途中を戻した・⚙ → 合計の帯（1行・淡い）→ 種目のカード → ＋ 種目を足す → メモ（下げて控えめ）
//   押せる大きさ 44px は保つ・保存の中身は 2026-12-08f と同じ
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open → 記録の画面）から通して値で確かめる
//   実行: node worker/test/liff-karte-quiet.test.js
//   名前・ID・文はすべて架空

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
const PAST = '2026-11-30';
const DKEY = 'karte_tr_draft_v1:T1:C1';
const st = (sid, ex, no, w, r, ord) => ({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null, ord });
const S_PREV = () => ({ session_id: 'S1', session_date: '2026-11-24', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }],
  sets: [st('S1', 'ベンチプレス', 1, 60, 10, 1), st('S1', 'ベンチプレス', 2, 60, 8, 1)] });
const ITEMS = () => [{ exercise: 'ベンチプレス', sets: [{ w: '60', r: '10' }, { w: '60', r: '8' }] }, { exercise: 'スクワット', sets: [{ w: '80', r: '5' }] }];

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.idToken = jwt(); w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = () => {}; });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.matchMedia = (q) => ({ matches: /min-width:768px/.test(q) ? !!o.wide : false, media: q, addEventListener() {}, removeEventListener() {} });
  const sent = [];
  const sessions = [S_PREV()];
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r;
    if (body.action === 'k_training' && body.sessionId) r = { success: true, karteSchema: 33, aiDraft: false, trace: 'live', extra: sessions.find((s) => s.session_id === body.sessionId), trainingEdit: true };
    else if (body.action === 'k_training' && body.before) r = { success: true, karteSchema: 33, aiDraft: false, sessions: [], best: [], more: false, nextCursor: null };
    else if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: false, sessions, best: [], exNote: true, trainingEdit: true };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: '甲野一郎', trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else if (body.action === 'k_addTraining') r = { success: true, sessionId: 'S9', rev: 1, mnoteId: body.member ? 'M9' : undefined };
    else if (body.action === 'k_addNote') r = { success: true, noteId: 'N9', rev: 1 };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  if (o.items !== null) w.localStorage.setItem(DKEY, JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: o.date || PAST, reqId: 'kreq1', memoReqId: 'kmemo1', mReqId: 'kmem1', pending: null, at: Date.now(), openEi: -1, items: o.items || ITEMS(), memo: '', member: null }));
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const F = (w) => R(w).querySelector('.k-trform');
async function openRec(w) {
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const b = [...R(w).querySelectorAll('button')].find((x) => /^(記録の入力（途中）を開く|＋ 今日の記録)/.test(x.textContent));
  if (b && !R(w).querySelector('.k-trform')) { b.click(); await settle(); }
}
const vis = (w, e) => { for (let x = e; x && x !== R(w); x = x.parentElement) { if (x.hidden || w.getComputedStyle(x).display === 'none') return false; } return !!e; };
const btnT = (w, re) => [...R(w).querySelectorAll('button')].find((b) => re.test(b.textContent));
const before = (a, b) => !!a && !!b && !!(a.compareDocumentPosition(b) & 4);   // a が b より前
const px = (v) => parseFloat(v || '0') || 0;
const cs = (w, e) => w.getComputedStyle(e);
const typeIn = (w, e, v) => { e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };

// ================= Q1 並び =================
{
  const { w } = boot();
  await openRec(w);
  const f = F(w);
  const dw = f.querySelector('.k-datewarn'), nr = f.querySelector('.k-noterow'), sb = f.querySelector('.k-sumbar'), card = f.querySelector('button.k-excard'), add = f.querySelector('.k-addopen'), memo = f.querySelector('.k-memocard');
  ok('Q1-0 前提：日付の帯・途中を戻した1行・合計・カード・＋種目・メモがある', vis(w, dw) && !!nr && /途中を戻しました/.test(nr.textContent) && vis(w, sb) && vis(w, card) && vis(w, add) && vis(w, memo));
  const firstVis = [...f.children].find((x) => vis(w, x) && x.textContent.trim());
  ok('Q1-1 ★見出しのすぐ下（フォームの一番上）は日付の帯', firstVis === dw, firstVis && firstVis.className);
  ok('Q1-2 ★日付の帯 → 途中を戻した・⚙ → 合計の帯 → 種目のカード → ＋ 種目を足す → メモ', before(dw, nr) && before(nr, sb) && before(sb, card) && before(card, add) && before(add, memo));
  const between = [...f.children].filter((x) => before(sb, x) && before(x, card) && !x.contains(card) && vis(w, x) && x.textContent.trim());
  ok('Q1-3 ★合計の帯と種目のカードの間に見えるものが無い（種目のすぐ上）', between.length === 0, between.map((x) => x.className).join(','));
  const restRow = f.querySelector('.k-setrowtg');
  ok('Q1-4 3つの切り替えは途中を戻した1行の直後（合計の帯より上）', before(nr, restRow) && before(restRow, sb));
}
// ================= Q2 合計の帯：一覧は1行で淡い・種目のページは元の紺 =================
{
  const { w } = boot();
  await openRec(w);
  const sb = F(w).querySelector('.k-sumbar');
  ok('Q2-1 ★一覧の合計の帯は1行（flex）・淡い灰の塗り（紺でない）', cs(w, sb).display === 'flex' && cs(w, sb).backgroundColor === 'rgb(240, 243, 247)', cs(w, sb).display + ' ' + cs(w, sb).backgroundColor);
  ok('Q2-2 中身は「540kg 総挙上量・3 セット」の形（値は今のまま）', /^\d[\d,]*kg$/.test(sb.querySelector('.k-sumvol').textContent), sb.textContent);
  ok('Q2-3 数字の文字は小さく（16px 未満）', px(cs(w, sb.querySelector('b')).fontSize) < 16, cs(w, sb.querySelector('b')).fontSize);
  R(w).querySelectorAll('.k-trform button.k-excard')[0].click(); await settle();
  //   設計96：種目のページでは紺の帯をやめ、合計は見出しの下の白いカードの中の1行（一覧と同じ形）
  const pgs = F(w).querySelector('.k-expage .k-pginfo .k-pgsum');
  ok('Q2-4 ★種目のページでは紺の帯は隠れ、合計は白いカード（.k-pginfo）の中の1行（flex・値 13px＝一覧と同じ）', F(w).classList.contains('k-pgmode') && cs(w, sb).display === 'none' && !!pgs && cs(w, pgs).display === 'flex' && px(cs(w, pgs.querySelector('b')).fontSize) === 13 && px(cs(w, pgs.querySelector('span')).fontSize) === 11 && pgs.querySelector('.k-pgsumvol').textContent === sb.querySelector('.k-sumvol').textContent, cs(w, sb).display + ' ' + (pgs && pgs.textContent));
}
// ================= Q3 日付の帯 =================
{
  const { w } = boot();
  await openRec(w);
  const dw = F(w).querySelector('.k-datewarn'), tb = dw.querySelector('button.k-datetoday');
  ok('Q3-1 ★帯の文字は 12px 以下', px(dw.querySelector('span').style.fontSize) <= 12, dw.querySelector('span').style.fontSize);
  ok('Q3-2 ★帯は細い（高さ 34px 以下）', px(dw.style.minHeight) <= 34 && px(dw.style.minHeight) > 0, dw.style.cssText);
  ok('Q3-3 ★［今日にする］は文字 12px 以下・押せる高さ 44px 以上', !!tb && px(tb.style.fontSize) <= 12 && px(tb.style.minHeight) >= 44, tb && tb.style.cssText);
  tb.click(); await settle();
  ok('Q3-4 押すと今日になり帯が消える（動きは今のまま）', !vis(w, F(w).querySelector('.k-datewarn')) && JSON.parse(w.localStorage.getItem(DKEY)).sessionDate === TODAY);
}
// ================= Q4 ⚙ と途中を戻した1行 =================
{
  const { w } = boot();
  await openRec(w);
  const nr = F(w).querySelector('.k-noterow'), g = nr.querySelector('button.k-setgear');
  ok('Q4-1 ★⚙ は途中を戻した1行と同じ行', !!g && /途中を戻しました/.test(nr.textContent));
  ok('Q4-2 ★⚙ は文字 12px 以下・枠なし・押せる高さ 44px 以上', px(g.style.fontSize) <= 12 && /border:\s*(0|none)/.test(g.getAttribute('style')) && px(g.style.minHeight) >= 44, g.getAttribute('style'));
  ok('Q4-3 途中を戻した1行の文字は 12px 以下', px(cs(w, nr.firstElementChild).fontSize) <= 12, cs(w, nr.firstElementChild).fontSize);
}
// ================= Q5 メモ：下げる・控えめ・44px・お客様へは紺 =================
{
  const { w } = boot();
  await openRec(w);
  const m = F(w).querySelector('.k-memocard');
  ok('Q5-1 ★メモのカードは控えめの印（k-quiet）・上に 24px 以上空ける', m.classList.contains('k-quiet') && px(cs(w, m).marginTop) >= 24, cs(w, m).marginTop);
  const mic = m.querySelector('button.k-voicelog'), tabs = [...m.querySelectorAll('.k-mtab')], pills = [...m.querySelectorAll('.k-internal .k-pill')];
  ok('Q5-2 前提：取り込み・タブ2つ・トレーニング／食事／生活', !!mic && tabs.length === 2 && pills.map((p) => p.textContent).join('|') === 'トレーニング|食事|生活', pills.map((p) => p.textContent).join('|'));
  const all = [mic, ...tabs, ...pills, m.querySelector('.k-daytog')];
  const small = all.every((b) => px(cs(w, b).fontSize) <= 12), tall = all.every((b) => px(cs(w, b).minHeight) >= 44);
  ok('Q5-3 ★取り込み・タブ・タグの文字は 12px 以下', small, all.map((b) => b.textContent + ':' + cs(w, b).fontSize).join(' '));
  ok('Q5-4 ★押せる高さは 44px 以上のまま', tall, all.map((b) => b.textContent + ':' + cs(w, b).minHeight).join(' '));
  const on = pills.find((p) => p.classList.contains('on'));
  ok('Q5-5 選んだタグは紺の塗りをやめる（ボタンの背景は透明・文字は紺）', !!on && /rgba\(0, 0, 0, 0\)|transparent/.test(cs(w, on).backgroundColor), on && cs(w, on).backgroundColor);
  ok('Q5-6 ★取り込みのボタンは枠なし（見た目のチップは疑似要素）', /border:\s*(0|none)/.test(mic.getAttribute('style')), mic.getAttribute('style'));
  ok('Q5-6b ★選んでいないお客様へのタブは社内のタブと違う色（紺の文字・関門②）', cs(w, tabs[1]).color !== cs(w, tabs[0]).color && cs(w, tabs[1]).color === cs(w, on).color && cs(w, tabs[1]).color !== cs(w, mic).color && !tabs[1].classList.contains('on'), cs(w, tabs[0]).color + ' / ' + cs(w, tabs[1]).color);
  tabs[1].click();
  ok('Q5-7 ★お客様へのタブを選ぶと紺の塗り（社内＝灰／お客様＝紺の取り違えの守りは残す）', tabs[1].classList.contains('on') && /\.k-quiet \.k-mtab\.mem\.on::before\{[^}]*background:var\(--k-acc\)/.test(SRC) && cs(w, tabs[1]).color === 'rgb(255, 255, 255)', cs(w, tabs[1]).color);
}
// ================= Q6 ★保存の中身は 2026-12-08f と同じ =================
//   2026-12-08f（main 83c605f）の liff/karte.js で同じ操作をして採った値（日付だけ TODAY に置き換え）
const EXPECT = '[{"action":"k_addTraining","customerId":"C1","sessionDate":"TODAY","items":[{"exercise":"ベンチプレス","sets":[{"weight":60,"reps":10},{"weight":60,"reps":8}]},{"exercise":"スクワット","sets":[{"weight":80,"reps":5}]}],"member":{"message":"架空のお客様へ","todo":["架空の宿題"],"tags":["脚"]}},{"action":"k_addNote","customerId":"C1","sessionDate":"TODAY","tag":"meal","condition":"","body":"架空の社内メモ","nextPlan":""}]';
{
  const { w, sent } = boot({ date: TODAY });
  await openRec(w);
  typeIn(w, R(w).querySelector('textarea[aria-label="社内メモ"]'), '架空の社内メモ');
  btnT(w, /^食事$/).click(); await settle();
  R(w).querySelector('.k-memocard .k-mtab[data-tab="mem"]').click();
  typeIn(w, R(w).querySelector('textarea[aria-label="お客様へ"]'), '架空のお客様へ');
  typeIn(w, R(w).querySelector('input.k-todoin'), '架空の宿題');
  R(w).querySelector('button.k-daytog').click();
  [...R(w).querySelectorAll('.k-daytags button')].find((b) => b.textContent === '脚').click(); await settle();
  btnT(w, /^保存する/).click(); await settle(); await settle();
  const strip = (b) => { const x = JSON.parse(JSON.stringify(b)); delete x.idToken; delete x.reqId; delete x.requestId; delete x.clientReqId; return x; };
  const got = JSON.stringify(sent.filter((b) => b.action === 'k_addTraining' || b.action === 'k_addNote').map(strip)).split(TODAY).join('TODAY');
  ok('Q6 ★保存で送る中身（k_addTraining・k_addNote）が 2026-12-08f と同じ', got === EXPECT, got);
}
// ================= Q7 直す画面 =================
{
  const { w } = boot({ items: null });
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  [...R(w).querySelectorAll('.k-dayrow')].find((r) => r.textContent.indexOf('11/24') === 0).click(); await settle();
  R(w).querySelector('button.k-dayedit').click(); await settle();
  ok('Q7-0 前提：直す画面', R(w).textContent.includes('の記録を直す'));
  ok('Q7-1 ★［今日にする］・取り込み・メモは出さないまま', !R(w).querySelector('.k-datetoday') && !R(w).querySelector('.k-voicelog') && !R(w).querySelector('.k-memocard'));
  const f = F(w), g = f.querySelector('button.k-setgear'), sb = f.querySelector('.k-sumbar'), card = f.querySelector('button.k-excard');
  ok('Q7-2 ⚙ は合計の帯より上・合計の帯は種目のカードのすぐ上', !!g && before(g, sb) && before(sb, card));
  const btw = [...f.children].filter((x) => before(sb, x) && before(x, card) && !x.contains(card) && vis(w, x) && x.textContent.trim());
  ok('Q7-3 ★直す画面の注意の1行も合計の帯より上（合計と種目のカードの間に見えるものが無い）', btw.length === 0 && before(f.querySelector('.k-edhint'), sb), btw.map((x) => x.className).join(','));
}

console.log(`${fail ? '❌' : '✅'} 記録の画面の一覧を静かに（設計95・liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
