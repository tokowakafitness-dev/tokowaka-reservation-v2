// 設計101（2026-12-12 オーナー要望）：記入中（自前のキーパッドの間）もセットの行を左へ滑らせて消せる
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open → 記録の画面 → 欄 → キー → 行を滑らせる）から通して値で確かめる
//   1枚の形（TR_LAYOUT='single'・設計97）と一覧⇄種目のページ（'pages'・設計81）の両方・直す画面も
//   実行: node worker/test/liff-karte-set-typing.test.js
//   名前・ID はすべて架空
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { swipeLeft, setRow, exRow } from './_swipe.mjs';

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
const st = (sid, ex, no, w, r, ord) => ({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null, ord });
const S_PREV = () => ({ session_id: 'S1', session_date: '2026-11-24', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'スクワット', doneOnly: false }],
  sets: [st('S1', 'ベンチプレス', 1, 60, 10, 1), st('S1', 'ベンチプレス', 2, 60, 10, 1), st('S1', 'ベンチプレス', 3, 60, 8, 1), st('S1', 'スクワット', 4, 0, 15, 2)] });
const sx = (w0, r0, o = {}) => Object.assign({ w: String(w0), r: String(r0) }, o);
const ITEMS = () => [
  { exercise: 'ベンチプレス', sets: [sx('62.5', 10), sx('', ''), sx(60, 8), sx('', '')] },
  { exercise: 'スクワット', sets: [sx(100, 5), sx('', 15)] },
  { exercise: 'デッドリフト', sets: [sx(80, 5)] }];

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
    else if (body.action === 'k_addTraining') r = { success: true, sessionId: 'S9', rev: 1 };
    else if (body.action === 'k_editTraining') r = { success: true, sessionId: body.sessionId, rev: 2 };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_TR_LAYOUT = o.layout;
  w.eval(SRC);
  if (o.items !== null) w.localStorage.setItem(DKEY, JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, reqId: 'kreq1', memoReqId: 'kmemo1', mReqId: 'kmem1', pending: null, at: Date.now(), openEi: -1, items: o.items || ITEMS(), memo: '', member: null }));
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const draft = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
async function openRec(w) {
  w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
  const b = [...R(w).querySelectorAll('button')].find((x) => /^(記録の入力（途中）を開く|＋ 今日の記録)/.test(x.textContent));
  if (b && !R(w).querySelector('.k-trform')) { b.click(); await settle(); }
}
//   種目 ei を見える所に（pages＝その種目のページを開く／single＝1枚に全部ある）
async function show(w, layout, ei) { if (layout === 'pages' && !R(w).querySelector('.k-expage .k-setsw[data-ei="' + ei + '"]')) { R(w).querySelectorAll('.k-trform button.k-excard')[ei].click(); await settle(); } }
const scope = (w, layout, ei) => layout === 'pages' ? R(w).querySelector('.k-expage') : exRow(R(w), ei);
const inp = (w, layout, ei, label) => scope(w, layout, ei).querySelector('input[aria-label="' + label + '"]');
const key = (w, k) => R(w).querySelector('.k-kpdock .k-kp [data-k="' + k + '"]');
async function press(w, ...ks) { for (const k of ks) { key(w, k).click(); await tick(); } }
const padOpen = (w) => R(w).classList.contains('k-kp');
const restShown = (w) => { const b = R(w).querySelector('.k-kpdock .k-restbar'); return !!b && b.style.display !== 'none'; };
const undoEl = (w) => R(w).querySelector('.k-undo');
const part = (w, layout, ei, si, cls) => setRow(R(w), ei, si).querySelector(cls);   // 行の中の部品（番号 .k-setno・前回 .k-prevc・✎ .k-setpen）
const btnT = (w, re) => [...R(w).querySelectorAll('button')].find((b) => re.test(b.textContent));

for (const layout of ['single', 'pages']) {
  const tag = '（' + layout + '）';
  // ================= T1 別のセットを消す：キーパッドは開いたまま・打っていた欄のまま =================
  {
    const { w } = boot({ layout });
    await openRec(w); await show(w, layout, 0);
    const a = inp(w, layout, 0, '1セット目の重量');
    a.focus(); await settle(); await press(w, '7');
    ok('T1-0 前提：キーパッドが出ている・打った値' + tag, padOpen(w) && draft(w).items[0].sets[0].w === '7');
    await swipeLeft(w, part(w, layout, 0, 2, '.k-setno'), settle);
    ok('T1-1 ★キーパッドの間でもセットの行（番号の上から）を左へ滑らせて消せる' + tag, draft(w).items[0].sets.length === 3 && draft(w).items[0].sets[2].r === '' && draft(w).items[0].sets[1].r === '', JSON.stringify(draft(w).items[0].sets));
    ok('T1-2 ★キーパッドは開いたまま・打っていた欄（同じセットの重さ）のまま' + tag, padOpen(w) && w.document.activeElement === inp(w, layout, 0, '1セット目の重量'), w.document.activeElement && w.document.activeElement.getAttribute('aria-label'));
    ok('T1-3 元に戻すが出る（消したとき）' + tag, !!undoEl(w) && /3セット目を消しました/.test(undoEl(w).textContent));
    await press(w, '8');
    ok('T1-4 ★続けて打つと同じセットに入る（別のセットを書き換えない）' + tag, draft(w).items[0].sets[0].w === '8' && draft(w).items[0].sets[1].w === '', JSON.stringify(draft(w).items[0].sets));
    // ================= T2 ［元に戻す］はキーパッドを閉じない =================
    const go = undoEl(w).querySelector('.k-undogo');
    const md = new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }); go.dispatchEvent(md);
    const pd = new w.MouseEvent('pointerdown', { bubbles: true, cancelable: true }); go.dispatchEvent(pd);
    ok('T2-1 ★［元に戻す］は欄のフォーカスを奪わない（mousedown・pointerdown を止める）' + tag, md.defaultPrevented && pd.defaultPrevented);
    go.click(); await settle();
    ok('T2-2 ★戻る（同じセットが同じ位置）・キーパッドは開いたまま・打っていた欄のまま' + tag, draft(w).items[0].sets.length === 4 && draft(w).items[0].sets[2].w === '60' && draft(w).items[0].sets[2].r === '8' && padOpen(w) && w.document.activeElement === inp(w, layout, 0, '1セット目の重量'), JSON.stringify(draft(w).items[0].sets));
  }
  // ================= T3 打っている欄のセットを消す：キーパッドを閉じる・休憩を数えない・打った値ごと戻せる =================
  {
    const { w } = boot({ layout });
    await openRec(w); await show(w, layout, 0);
    inp(w, layout, 0, '2セット目の回数').focus(); await settle(); await press(w, '9');
    ok('T3-0 前提：2セット目の回数に 9・休憩はまだ' + tag, draft(w).items[0].sets[1].r === '9' && padOpen(w) && !restShown(w));
    await swipeLeft(w, part(w, layout, 0, 1, '.k-prevc'), settle);
    ok('T3-1 ★打っている欄のセットも消せる（前回の列の上から）' + tag, draft(w).items[0].sets.length === 3 && draft(w).items[0].sets[1].w === '60', JSON.stringify(draft(w).items[0].sets));
    ok('T3-2 ★キーパッドは閉じる（打つ先が別のセットへ移らない）' + tag, !padOpen(w));
    ok('T3-3 ★消したセットで休憩を数え始めない' + tag, !restShown(w) && !(R(w).querySelector('.k-restbar') && R(w).querySelector('.k-restbar').style.display !== 'none'));
    undoEl(w).querySelector('.k-undogo').click(); await settle();
    ok('T3-4 ★元に戻すと打った値（9）ごと戻る' + tag, draft(w).items[0].sets.length === 4 && draft(w).items[0].sets[1].r === '9', JSON.stringify(draft(w).items[0].sets));
  }
  // ================= T3b 前のセットの休憩が数えている間に、打っている欄のセットを消しても休憩は続く =================
  {
    const { w } = boot({ layout });
    await openRec(w); await show(w, layout, 0);
    inp(w, layout, 0, '1セット目の回数').focus(); await settle(); await press(w, '1', '2', 'next'); await settle();
    const rb = () => R(w).querySelector('.k-kpdock .k-restbar');
    ok('T3b-0 前提：1セット目の休憩を数えている' + tag, restShown(w) && rb().getAttribute('data-rest-si') === '0', rb() && rb().outerHTML.slice(0, 200));
    inp(w, layout, 0, '2セット目の回数').focus(); await settle(); await press(w, '9');
    await swipeLeft(w, part(w, layout, 0, 1, '.k-setno'), settle);
    ok('T3b-1 ★消したセットの欄で change を出さない＝1セット目の休憩はそのまま続く' + tag, draft(w).items[0].sets.length === 3 && restShown(w) && rb().getAttribute('data-rest-si') === '0', rb() && rb().getAttribute('data-rest-si'));
  }
  // ================= T3c 打っている欄より前のセットを消す：休憩は打っていたセット（詰めた後の位置）に付く（関門② 中） =================
  {
    const { w } = boot({ layout });
    await openRec(w); await show(w, layout, 0);
    inp(w, layout, 0, '3セット目の回数').focus(); await settle(); await press(w, '7');
    await swipeLeft(w, part(w, layout, 0, 0, '.k-setno'), settle);
    const rb = R(w).querySelector('.k-kpdock .k-restbar');
    ok('T3c-1 ★前のセットを消すと、打っていた 60×7 は2セット目に詰まり、休憩の位置も2セット目（si=1）' + tag, draft(w).items[0].sets.length === 3 && draft(w).items[0].sets[1].r === '7' && restShown(w) && rb.getAttribute('data-rest-si') === '1', rb && rb.getAttribute('data-rest-si') + ' ' + JSON.stringify(draft(w).items[0].sets));
    ok('T3c-2 キーパッドは開いたまま・打っていた欄（詰めた後の2セット目の回数）' + tag, padOpen(w) && w.document.activeElement === inp(w, layout, 0, '2セット目の回数'));
  }
  // ================= T4 入力欄の上から始めた指・種目の行では消えない（キーパッドの間） =================
  {
    const { w } = boot({ layout });
    await openRec(w); await show(w, layout, 0);
    inp(w, layout, 0, '1セット目の重量').focus(); await settle();
    await swipeLeft(w, inp(w, layout, 0, '3セット目の重量'), settle);
    ok('T4-1 ★入力欄の上から始めた指では消えない・キーパッドは開いたまま' + tag, draft(w).items[0].sets.length === 4 && padOpen(w));
    await swipeLeft(w, exRow(R(w), 1), settle);
    ok('T4-2 ★種目（行・見出し）はキーパッドの間は消えない' + tag, draft(w).items.length === 3 && padOpen(w));
    await press(w, 'close'); await settle();
    await swipeLeft(w, inp(w, layout, 0, '3セット目の重量'), settle);
    ok('T4-3 閉じれば入力欄の上からでも今どおり消せる（I-TRL2 ①の見本どおり）' + tag, draft(w).items[0].sets.length === 3);
  }
  // ================= T5 最後の1セットは種目ごと・閉じる =================
  {
    const { w } = boot({ layout });
    await openRec(w); await show(w, layout, 2);
    inp(w, layout, 2, '1セット目の重量').focus(); await settle(); await press(w, '9', '0');
    await swipeLeft(w, part(w, layout, 2, 0, '.k-setno'), settle);
    ok('T5-1 ★最後の1セット＝種目ごと消える・キーパッドは閉じる' + tag, draft(w).items.length === 2 && !padOpen(w), JSON.stringify(draft(w).items.map((x) => x.exercise)));
    undoEl(w).querySelector('.k-undogo').click(); await settle();
    ok('T5-2 元に戻すと種目ごと戻る（打った 90 ごと）' + tag, draft(w).items.length === 3 && draft(w).items[2].sets[0].w === '90');
  }
  // ================= T6 保存の中身：消したセットは送らない・打った値は送る =================
  {
    const { w, sent } = boot({ layout });
    await openRec(w); await show(w, layout, 0);
    inp(w, layout, 0, '1セット目の重量').focus(); await settle(); await press(w, '7', '0');
    await swipeLeft(w, part(w, layout, 0, 2, '.k-setno'), settle);
    await press(w, 'close'); await settle();
    btnT(w, /^保存する/).click(); await settle(); await settle();
    const t = sent.find((b) => b.action === 'k_addTraining');
    ok('T6-1 ★保存：ベンチプレスは 70×10 だけ（消した 60×8 は送らない）' + tag, !!t && JSON.stringify(t.items[0].sets) === '[{"weight":70,"reps":10}]', t && JSON.stringify(t.items));
  }
  // ================= T7 直す画面も同じ =================
  {
    const { w } = boot({ layout, items: null });
    w.KarteUI.open('C1', '甲野一郎', 'training'); await settle();
    [...R(w).querySelectorAll('.k-dayrow')].find((r) => r.textContent.indexOf('11/24') === 0).click(); await settle();
    R(w).querySelector('button.k-dayedit').click(); await settle();
    ok('T7-0 前提：直す画面' + tag, R(w).textContent.includes('の記録を直す'));
    await show(w, layout, 0);
    const n0 = scope(w, layout, 0).querySelectorAll('.k-setsw').length;
    inp(w, layout, 0, '1セット目の回数').focus(); await settle();
    await swipeLeft(w, part(w, layout, 0, 2, '.k-setno'), settle);
    ok('T7-1 ★直す画面でもキーパッドの間にセットを消せる・開いたまま' + tag, n0 === 3 && scope(w, layout, 0).querySelectorAll('.k-setsw').length === 2 && padOpen(w) && w.document.activeElement === inp(w, layout, 0, '1セット目の回数'), n0);
  }
}

// ================= V 版の印 =================
{
  const LIFF = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
  ok('V1 版の印 2026-12-12a（KARTE_BUILD・LIFF_BUILD・karte.js?v=）', /var KARTE_BUILD = '2026-12-12a /.test(SRC) && /var LIFF_BUILD = '[^']*?2026-12-12a カルテ/.test(LIFF) && LIFF.includes('karte.js?v=2026-12-12a'));
}

console.log(`\n${fail === 0 ? '✅' : '❌'} liff-karte-set-typing: ${pass} 通過 / ${fail} 失敗`);
if (fail) process.exit(1);
