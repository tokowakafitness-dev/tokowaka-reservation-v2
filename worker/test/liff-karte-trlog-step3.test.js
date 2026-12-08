// トレーニングログの更新 段3（設計79：種目の切り替え ⇄・左へ滑らせて消す・元に戻すを画面の下に5秒）：本番の liff/karte.js を jsdom で動かし、入口から通して値で確かめる・2026-12-03
//   実行: node worker/test/liff-karte-trlog-step3.test.js
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。名前・ID はすべて架空。jsdom は本物の指（ブラウザのスクロールの決め方）を再現しない＝実機の確認は別に要る

import { inputOf } from './_expage.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC0 = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');
const UNDO_RE = /^  var UNDO_MS = 5000;/m;
const SRC = SRC0.replace(UNDO_RE, '  var UNDO_MS = 300;');   // 5秒を待たずに「消える」を見る（本番の値は U0 で確かめる）

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const NAME = '甲野一郎';   // 架空の会員名（端末に残らないことを確かめる）

//   新しい形の回（k_training の返し方：新しい形の回の全セットに assist_reps:null・forced:false・drops:[] が付く）
const S1 = () => ({ session_id: 'S1', session_date: '2026-11-20', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: '腸腰筋ストレッチ', doneOnly: true }, { ord: 2, exercise: 'フロアアブ', doneOnly: false }, { ord: 3, exercise: 'ヒップリフト', doneOnly: false }, { ord: 4, exercise: 'ヒップリフト', doneOnly: false }],
  sets: [
    { session_id: 'S1', exercise: 'フロアアブ', set_no: 1, weight_kg: 0, reps: 10, note: null, ord: 2, assist_reps: null, forced: false, drops: [] },
    { session_id: 'S1', exercise: 'フロアアブ', set_no: 2, weight_kg: 10, reps: 10, note: null, ord: 2, assist_reps: null, forced: false, drops: [{ weight_kg: 0, reps: 10, assist_reps: null, forced: false }, { weight_kg: 5, reps: 8, assist_reps: 2, forced: false }] },
    { session_id: 'S1', exercise: 'ヒップリフト', set_no: 1, weight_kg: 30, reps: 10, note: '見本のメモ', ord: 3, assist_reps: null, forced: false, drops: [] },
    { session_id: 'S1', exercise: 'ヒップリフト', set_no: 2, weight_kg: 50, reps: 10, note: null, ord: 3, assist_reps: 5, forced: false, drops: [] },
    { session_id: 'S1', exercise: 'ヒップリフト', set_no: 3, weight_kg: 80, reps: 5, note: null, ord: 3, assist_reps: null, forced: true, drops: [] },
    { session_id: 'S1', exercise: 'ヒップリフト', set_no: 1, weight_kg: 40, reps: 12, note: null, ord: 4, assist_reps: null, forced: false, drops: [] }] });
//   S1 を送る中身にしたもの（buildPayload の形）
const P1 = [
  { exercise: '腸腰筋ストレッチ', sets: [], doneOnly: true },
  { exercise: 'フロアアブ', sets: [{ weight: 0, reps: 10 }, { weight: 10, reps: 10, drops: [{ weight: 0, reps: 10 }, { weight: 5, reps: 8, assist: 2 }] }] },
  { exercise: 'ヒップリフト', sets: [{ weight: 30, reps: 10, note: '見本のメモ' }, { weight: 50, reps: 10, assist: 5 }, { weight: 80, reps: 5, forced: true }] },
  { exercise: 'ヒップリフト', sets: [{ weight: 40, reps: 12 }] }];
//   新しい形だが新しい鍵を値で使っていない回
const S2 = () => ({ session_id: 'S2', session_date: '2026-11-18', created_at: 90, author_trainer_id: 'T1', rev: 3,
  exercises: [{ ord: 1, exercise: 'スクワット', doneOnly: false }],
  sets: [{ session_id: 'S2', exercise: 'スクワット', set_no: 1, weight_kg: 60, reps: 8, note: null, ord: 1, assist_reps: null, forced: false, drops: [] }] });
//   古い回（exercises が無い）
const S3 = () => ({ session_id: 'S3', session_date: '2026-11-10', created_at: 80, author_trainer_id: 'T1', rev: 1,
  sets: [{ session_id: 'S3', exercise: 'ベンチプレス', set_no: 1, weight_kg: 30, reps: 10, note: null }, { session_id: 'S3', exercise: 'スクワット', set_no: 1, weight_kg: 40, reps: 10, note: null }] });

function boot(o = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true }); dom.window.__KARTE_REST_UI = true;   // 休憩タイマーは画面では一旦出さない（2026-11-25）。検査では動きを守り続ける
  const w = dom.window;
  const sent = [];
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirms = []; w.confirm = (m) => { w.confirms.push(String(m)); return true; };
  w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.cfg = Object.assign({ sessions: [S1(), S2(), S3()], edit: true, schema: 33, editRes: 'ok', hang: false }, o);
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body);
    const c = w.cfg;
    let r;
    //   設計62：1件の読み直し（sessionId）・前回の読み足し（before）は Worker と同じ答え方（c.oneRes で上書きできる）
    if (body.action === 'k_training' && body.sessionId) {
      const x = c.sessions.find((s) => s.session_id === body.sessionId);
      r = c.oneRes ? c.oneRes(body) : (x ? { success: true, karteSchema: c.schema, aiDraft: false, trace: 'live', extra: x } : { success: true, karteSchema: c.schema, aiDraft: false, trace: 'deleted', extra: null });
      if (r && r.success && c.edit !== undefined) r.trainingEdit = c.edit;
    }
    else if (body.action === 'k_training' && body.before) { r = { success: true, karteSchema: c.schema, aiDraft: false, sessions: c.sessions.filter((s) => s.session_date < body.before), best: [], more: false, nextCursor: null }; }
    else if (body.action === 'k_training') { r = { success: true, karteSchema: c.schema, aiDraft: false, sessions: c.sessions, best: [] }; r.exNote = true; if (c.edit !== undefined) r.trainingEdit = c.edit; }
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: c.schema, exercises: [], truncated: false };
    else if (body.action === 'k_summary') r = { success: true, karteSchema: c.schema, customer: { name: NAME, trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else if (body.action === 'k_editTraining') {
      if (c.hang) await new Promise((res) => { w.release = res; });
      const m = c.editRes;
      if (m === 'unknown') return { json: async () => { throw new Error('x'); } };
      r = m === 'ok' ? { success: true, sessionId: 'N' + sent.length, rev: 1, replaced: body.sessionId }
        : m === 'bad' ? { success: false, code: 'BAD_REQUEST', detail: 'SET_VALUE' }
        : { success: false, code: m };
    }
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.eval(SRC);
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
const EKEY = 'karte_tr_edit_v1:T1:C1', DKEY = 'karte_tr_draft_v1:T1:C1';
const ed = (w) => JSON.parse(w.localStorage.getItem(EKEY) || 'null');
const sortKeys = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, kk) => { o[kk] = x[kk]; return o; }, {}) : x));
const editsSent = (sent) => sent.filter((b) => b.action === 'k_editTraining');
const writesSent = (sent) => sent.filter((b) => /^k_(add|save|delete|edit)/.test(b.action));
async function openList(w) {
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  //   今日の下書きに種目があると今日の記録の画面が自動で開く（今のまま）＝見出しの ← で一覧へ戻る
  const back = R(w).querySelector('.k-entryhead .k-back');
  if (back) { back.click(); for (let i = 0; i < 40 && R(w).querySelector('.k-entryhead'); i++) await new Promise((r) => setTimeout(r, 5)); await settle(); }
}
async function openDay(w, sid) {
  const rows = [...R(w).querySelectorAll('.k-dayrow')];
  const days = { S1: '11/20', S2: '11/18', S3: '11/10' };
  const row = rows.find((r) => r.textContent.indexOf(days[sid]) === 0);
  row.click(); await settle();
}
const editBtn = (w) => R(w).querySelector('button.k-dayedit');
async function startEdit(w, sid) { await openList(w); await openDay(w, sid || 'S1'); editBtn(w).click(); await settle(); }
const saveBtn = (w) => R(w).querySelector('.k-hsave') || btn(R(w), '保存する');
function setReps(w, label, v) { const i = inputOf(w, label);   // 設計81：欄が無ければ最後の種目のページを開く
  i.value = v; i.dispatchEvent(new w.Event('input')); return i; }
const frozen = (w) => !!R(w).querySelector('.k-edfrozen');
const frozenText = (w) => { const f = R(w).querySelector('.k-edfrozen'); return f ? f.textContent : ''; };
function storageEvt(w, oldV, newV) { w.dispatchEvent(new w.StorageEvent('storage', { key: EKEY, oldValue: oldV, newValue: newV })); }


// ================= D2 記録者（日別の記録・トレーナー画面だけ・2026-12-03 オーナー：「直した人」ではなく記録を実際に行った人） =================
{
  //   S1 は T2 が記録（会員の担当は T1）。古い Worker が edited_by を送ってきても出さない
  const s1 = S1(); s1.author_trainer_id = 'T2'; s1.edited_by = 'T1'; s1.edited_at = Date.parse('2026-11-21T14:05:00+09:00');
  const { w } = boot({ sessions: [s1, S2(), S3()] });
  w.state._allTrainers.push({ id: 'T2', name: '二郎' });
  await openList(w); await openDay(w, 'S1');
  const rc = R(w).querySelector('.k-recorder');
  const day = rc && rc.parentNode;
  ok('D2 ★開いた回に「記録者 ◯◯」（回の author_trainer_id＝T2。会員の担当 T1 ではない）', !!rc && rc.textContent === '記録者 二郎', rc && rc.outerHTML);
  ok('D2 ★日別の記録に「担当」の語を出さない・直した人の行も無い', !!day && !day.textContent.includes('担当') && !R(w).querySelector('.k-editedby') && !day.textContent.includes('直した人'), day && day.textContent.slice(0, 200));
  await openDay(w, 'S1'); await openDay(w, 'S2');
  const rc2 = (() => { const b = R(w).querySelector('.k-dayrow[aria-expanded="true"]'); return b && b.parentNode.querySelector('.k-recorder'); })();   // 2026-12-03：畳んだ行にも出る＝開いた回の行の中で見る
  ok('D2 ★別の回は、その回の記録者（T1＝一郎）', !!rc2 && rc2.textContent === '記録者 一郎', rc2 && rc2.textContent);
}
{
  //   名簿に無い人（辞めたトレーナー等）でも空にしない
  const s1 = S1(); s1.author_trainer_id = 'TX';
  const { w } = boot({ sessions: [s1] });
  await openList(w); await openDay(w, 'S1');
  const rc = R(w).querySelector('.k-recorder');
  ok('D2 名簿に無い記録者は「記録者 トレーナー」（空にしない）', !!rc && rc.textContent === '記録者 トレーナー', rc && rc.textContent);
}

// ================= D1 記入中の1回分をまるごと捨てる =================
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const st = (w0, r0, done) => ({ w: String(w0), r: String(r0), done: done });
function seed(w, extra) { w.localStorage.setItem(DKEY, JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, reqId: 'kreq1', pending: null, at: Date.now(), openEi: 0,
  items: [{ exercise: 'ベンチプレス', sets: [st(50, 10, true), st(50, 8, false)] }, { exercise: 'スクワット', sets: [st(60, 8, true)] }],
  memo: '見本の社内メモ', member: { message: '見本のお客様への文', todo: ['', '', ''], tags: [] } }, extra || {}))); }
async function openRecord(w) { w.KarteUI.open('C1', NAME, 'training'); await settle(); const b0 = btn(R(w), '記録の入力（途中）を開く') || btn(R(w), '＋ 今日の記録'); if (b0 && !R(w).classList.contains('k-entry')) { b0.click(); await settle(); } }

// ---------------------------------------------------------------- 小道具
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const draft = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
const names = (w) => draft(w).items.map((x) => x.exercise);
//   設計81：種目 i のページが開いていればページ、無ければ一覧のカードの包み
const pageOf = (w, i) => (R(w).querySelector('.k-trform.k-pgmode') && R(w).querySelector('.k-expage[data-page="' + i + '"]')) || null;
const rowOf = (w, i) => pageOf(w, i) || R(w).querySelector('.k-trform [data-ei="' + i + '"]');
const listRow = (w, i) => R(w).querySelector('.k-trform > div > .k-sw[data-ei="' + i + '"]');
const setW = (w, ei, si) => rowOf(w, ei).querySelector('.k-setsw[data-si="' + si + '"]');
const undoEl = (w) => R(w).querySelector('.k-undo');
const sheet = (w) => R(w).querySelector('.k-sheet');
//   指の動き（pointer）。x は画面の左からの位置（端 20px を避けるため既定は 300）
function pe(w, el0, type, x, y) { const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }); Object.defineProperty(ev, 'pointerId', { value: 7 }); el0.dispatchEvent(ev); return ev; }
async function swipe(w, el0, o) {
  o = Object.assign({ x0: 300, y0: 100, dx: -200, dy: 0, pre: null }, o || {});
  pe(w, el0, 'pointerdown', o.x0, o.y0);
  if (o.pre) { pe(w, el0, 'pointermove', o.x0 + o.pre[0], o.y0 + o.pre[1]); }
  pe(w, el0, 'pointermove', o.x0 + o.dx / 2, o.y0 + o.dy / 2);
  const tm = new w.Event('touchmove', { bubbles: true, cancelable: true }); el0.dispatchEvent(tm);
  pe(w, el0, 'pointermove', o.x0 + o.dx, o.y0 + o.dy);
  pe(w, el0, 'pointerup', o.x0 + o.dx, o.y0 + o.dy);
  await wait(400); await settle();   // 消すまで 0.17 秒・離した直後の click を捨てる窓 0.35 秒の後
  return tm.defaultPrevented;
}
const ITEMS = () => [
  { exercise: 'ベンチプレス', sets: [Object.assign(st(50, 10), { note: 'メモA', assist: '2' }), st(50, 8)] },
  { exercise: 'スクワット', sets: [st(60, 8)] },
  { exercise: 'レッグプレス', sets: [st(100, 12), st(100, 10)] }];
//   設計81：開き直したら一覧から。下書きの openEi（既定 0）は「その種目のページを開いてから確かめる」に読み替える（-1 は一覧のまま）
async function openWith(w, extra) {
  const d = Object.assign({ items: ITEMS(), openEi: 0 }, extra || {});
  seed(w, d); await openRecord(w);
  if (d.openEi >= 0 && R(w).querySelectorAll('button.k-excard')[d.openEi]) { R(w).querySelectorAll('button.k-excard')[d.openEi].click(); await settle(); }
}
async function saveAndGet(w, sent) { saveBtn(w).click(); await settle(); const a = sent.filter((b) => b.action === 'k_addTraining'); return a.length ? a[a.length - 1] : null; }
async function pickInSheet(w, q, name) {
  const qi = sheet(w).querySelector('input[aria-label="種目を探す"]');
  qi.value = q; qi.dispatchEvent(new w.Event('input')); await settle();
  const row = [...sheet(w).querySelectorAll('button.k-sugrow')].find((b) => (b.querySelector('.k-sugname') || {}).textContent === name || b.textContent.indexOf(name) >= 0);
  return row;
}

// ================= U0 定数（本番の値） =================
ok('U0 本番の元に戻すは5秒（UNDO_MS=5000）・検査はそれを短くして通す', UNDO_RE.test(SRC0) && SRC !== SRC0);
ok('U0 スワイプの閾値（横12px・1.5倍・端20px・半分）', /var SW_START_PX = 12, SW_RATIO = 1\.5, SW_EDGE_PX = 20, SW_DONE = 0\.5;/.test(SRC0));

// ================= W 種目の切り替え（⇄） =================
{
  const { w, sent } = boot();
  await openWith(w);
  const blk = rowOf(w, 0);
  const head = blk.querySelector('.k-pgname'), sb = blk.querySelector('.k-pghead button.k-swbtn');
  ok('W1 ★⇄ は種目のページの見出しで種目名のすぐ右・別のボタン（入れ子にしない）', !!head && !!sb && head.nextElementSibling === sb && !head.contains(sb) && /⇄/.test(sb.textContent));
  ok('W1 ★⇄ の押せる範囲は 44px・見た目は小さな印（26px）', /k-swbtn\{[^}]*min-width:44px;min-height:44px/.test(SRC0) && /k-swmark\{[^}]*width:26px;height:26px/.test(SRC0) && !!sb.querySelector('.k-swmark'));
  sb.click(); await settle();
  ok('W2 ★⇄ を押すと検索が開く・ページは開いたまま', !!sheet(w) && draft(w).openEi === 0 && !!pageOf(w, 0));
  ok('W2 検索の1枚は［選んだ種目を足す］と「部位を直す」を出さない', ![...sheet(w).querySelectorAll('button')].some((b) => /^選んだ|部位を直す/.test(b.textContent) && b.style.display !== 'none'));
  const r1 = await pickInSheet(w, 'すく', 'スクワット');
  ok('W3 ★ひらがなでも候補・同じ回の別の種目に「この回にあり」', !!r1 && !!r1.querySelector('.k-sugin') && r1.querySelector('.k-sugin').textContent === 'この回にあり');
  const before = JSON.parse(JSON.stringify(draft(w).items));
  const r2 = await pickInSheet(w, 'ひっぷ', 'ヒップリフト');
  r2.click(); await settle();
  const after = draft(w).items;
  ok('W4 ★選ぶと名前だけ替わる（重さ・回数・メモ・補助は残る）・検索は閉じる', !sheet(w) && after[0].exercise === 'ヒップリフト' && JSON.stringify(after[0].sets) === JSON.stringify(before[0].sets), JSON.stringify(after[0]));
  ok('W4 ★他の種目は1文字も変わらない', JSON.stringify(after.slice(1)) === JSON.stringify(before.slice(1)));
  ok('W4 手の切り替えは srcRenamed を付けない', !JSON.stringify(after).includes('srcRenamed'));
  ok('W5 ★前回は新しい種目のもの（ヒップリフト 11/20・設計94：表の列の見出し）', rowOf(w, 0).querySelector('.k-prevh').textContent === '前回 11/20', rowOf(w, 0).querySelector('.k-prevh').textContent);
  ok('W6 ★画面の下に「「ベンチプレス」→「ヒップリフト」に切り替えました［元に戻す］」', !!undoEl(w) && undoEl(w).textContent.indexOf('「ベンチプレス」→「ヒップリフト」に切り替えました') === 0 && undoEl(w).parentElement === R(w) && undoEl(w).getAttribute('role') === 'status');
  btn(undoEl(w), '元に戻す').click(); await settle();
  ok('W7 ★元に戻すと名前が戻る（セットはそのまま）', JSON.stringify(draft(w).items) === JSON.stringify(before), JSON.stringify(draft(w).items[0]));
  //   もう一度切り替えて保存＝保存の中身に新しい名前・セットは同じ
  rowOf(w, 0).querySelector('button.k-swbtn').click(); await settle();
  (await pickInSheet(w, 'ひっぷ', 'ヒップリフト')).click(); await settle();
  const p = await saveAndGet(w, sent);
  ok('W8 ★保存の中身：1番目はヒップリフト（50×10 メモA 補助2・50×8）・他は同じ', !!p && p.items[0].exercise === 'ヒップリフト' && JSON.stringify(p.items[0].sets.map((x) => [x.weight, x.reps, x.note || null])) === '[[50,10,"メモA"],[50,8,null]]' && p.items[1].exercise === 'スクワット' && p.items[2].exercise === 'レッグプレス', p && JSON.stringify(p.items));
}
{
  //   設計81：種目のページの見出しの名前を押しても何も起きない（切り替えは ⇄ だけ）・［← 一覧］で一覧へ
  const { w } = boot();
  await openWith(w);
  R(w).querySelector('.k-expage .k-pgname').click(); await settle();
  ok('W9 ★見出しの種目名を押しても検索は開かない・ページのまま', draft(w).openEi === 0 && !sheet(w) && !!pageOf(w, 0));
  R(w).querySelector('.k-expage .k-pgback').click(); await settle();
  ok('W9 ［← 一覧］で一覧へ', draft(w).openEi === -1 && !sheet(w) && !pageOf(w, 0));
}
{
  //   同じ回にある種目へ（まとめずに2つ並ぶ）・一覧に無い名前（登録して選ぶ）・閉じる
  const { w, sent } = boot();
  await openWith(w);
  rowOf(w, 0).querySelector('button.k-swbtn').click(); await settle();
  sheet(w).querySelector('button.k-sheetx').click(); await settle();
  ok('W10 × で閉じると何も変わらない', !sheet(w) && JSON.stringify(names(w)) === '["ベンチプレス","スクワット","レッグプレス"]' && !undoEl(w));
  rowOf(w, 0).querySelector('button.k-swbtn').click(); await settle();
  (await pickInSheet(w, 'スクワット', 'スクワット')).click(); await settle();
  ok('W11 ★同じ回にある種目へ切り替えても、まとめずに2つ並ぶ（セットはそれぞれ）', JSON.stringify(names(w)) === '["スクワット","スクワット","レッグプレス"]' && draft(w).items[0].sets.length === 2 && draft(w).items[1].sets.length === 1);
  rowOf(w, 0).querySelector('button.k-swbtn').click(); await settle();
  const qi = sheet(w).querySelector('input[aria-label="種目を探す"]'); qi.value = '架空の新しい種目'; qi.dispatchEvent(new w.Event('input')); await settle();
  const nb = sheet(w).querySelector('button.k-sugnew'); nb.click(); await settle();
  ok('W12 ★一覧に無い名前：登録（k_saveExercise）してから切り替え', sent.some((b) => b.action === 'k_saveExercise' && b.name === '架空の新しい種目') && names(w)[0] === '架空の新しい種目' && !sheet(w), JSON.stringify(names(w)));
  const reg = sent.filter((b) => b.action === 'k_saveExercise').pop();
  ok('W12 ★取り直しの退避に「足す」の欄（ex）を載せない', !JSON.stringify(reg).includes('"ex"'), JSON.stringify(reg).slice(0, 300));
}
{
  //   数字の無い種目（実施のみ）とそのメモも切り替えられる・regPart は外れ、元に戻すで戻る
  const { w, sent } = boot();
  await openWith(w, { items: [{ exercise: '架空ストレッチ', sets: [], note: '左右30秒', regPart: 'core' }, { exercise: 'スクワット', sets: [st(60, 8)] }], openEi: 0 });
  rowOf(w, 0).querySelector('button.k-swbtn').click(); await settle();
  (await pickInSheet(w, 'ぷらんく', 'プランク')).click(); await settle();
  ok('W13 ★実施のみの種目も名前だけ替わる・メモは残る・古い名前の登録の印（regPart）は外れる', draft(w).items[0].exercise === 'プランク' && draft(w).items[0].note === '左右30秒' && draft(w).items[0].regPart === undefined, JSON.stringify(draft(w).items[0]));
  btn(undoEl(w), '元に戻す').click(); await settle();
  ok('W13 元に戻すと名前と登録の印も戻る', draft(w).items[0].exercise === '架空ストレッチ' && draft(w).items[0].regPart === 'core');
  rowOf(w, 0).querySelector('button.k-swbtn').click(); await settle();
  (await pickInSheet(w, 'ぷらんく', 'プランク')).click(); await settle();
  const p = await saveAndGet(w, sent);
  ok('W13 保存の中身：プランク（実施）＋メモ', !!p && p.items[0].exercise === 'プランク' && p.items[0].doneOnly === true && p.items[0].note === '左右30秒', p && JSON.stringify(p.items[0]));
}

// ================= S 左へ滑らせて消す =================
{
  const { w, sent } = boot();
  await openWith(w);
  const inp = setW(w, 0, 0).querySelector('input[aria-label="1セット目の重量"]');
  const tmStopped = await swipe(w, inp);
  ok('S1 ★セットの行を数字の欄の上から左へ半分超＝そのセットが消える', JSON.stringify(draft(w).items[0].sets.map((x) => x.w + 'x' + x.r)) === '["50x8"]', JSON.stringify(draft(w).items[0].sets));
  ok('S1 ★滑らせている間はページの縦の動き（touchmove）を止める', tmStopped === true);
  ok('S1 ★画面の下に「ベンチプレスの1セット目を消しました［元に戻す］」', !!undoEl(w) && undoEl(w).textContent.indexOf('ベンチプレスの1セット目を消しました') === 0);
  const t2 = new w.Event('touchmove', { bubbles: true, cancelable: true }); rowOf(w, 0).dispatchEvent(t2);
  ok('S1 離した後は touchmove を止めない', t2.defaultPrevented === false);
  btn(R(w), 'スクワット').click(); await settle();
  ok('S2 ★種目を開く（描き直し）だけでは元に戻すは消えない', !!undoEl(w));
  btn(undoEl(w), '元に戻す').click(); await settle();
  ok('S2 ★元に戻すと同じ位置にメモ・補助ごと戻る', JSON.stringify(draft(w).items[0].sets) === JSON.stringify(ITEMS()[0].sets), JSON.stringify(draft(w).items[0].sets));
  const p = await saveAndGet(w, sent);
  ok('S2 戻した後の保存：消したセットも入る', !!p && p.items[0].sets.length === 2);
}
{
  const { w, sent } = boot();
  await openWith(w);
  await swipe(w, setW(w, 0, 1), { dx: -100 });
  ok('S3 ★半分を越えずに離す＝何も変わらない・元に戻すも出ない', draft(w).items[0].sets.length === 2 && !undoEl(w) && !setW(w, 0, 1).classList.contains('k-swiping'));
  await swipe(w, setW(w, 0, 1), { pre: [0, 20] });
  ok('S4 ★先に縦に動いた（スクロール）指は消さない', draft(w).items[0].sets.length === 2);
  await swipe(w, setW(w, 0, 1), { x0: 10, dx: -5 });
  await swipe(w, setW(w, 0, 1), { x0: 15 });
  ok('S5 ★画面の左の端 20px から始めた指は使わない', draft(w).items[0].sets.length === 2);
  await swipe(w, setW(w, 0, 1), { dx: 200 });
  ok('S6 右へは消さない', draft(w).items[0].sets.length === 2);
  await swipe(w, setW(w, 0, 1), { dx: -200, dy: -150 });
  ok('S7 ★横が縦の1.5倍を超えない斜めの動きは消さない', draft(w).items[0].sets.length === 2);
  //   畳んだ種目の行
  await swipe(w, rowOf(w, 1));
  ok('S8 ★畳んだ種目の行を左へ＝種目ごと消える・画面の下に「スクワットを外しました」', JSON.stringify(names(w)) === '["ベンチプレス","レッグプレス"]' && undoEl(w).textContent.indexOf('スクワットを外しました') === 0);
  btn(undoEl(w), '元に戻す').click(); await settle();
  ok('S8 元に戻すと同じ位置に戻る', JSON.stringify(names(w)) === '["ベンチプレス","スクワット","レッグプレス"]');
  //   開いた枠：メモの欄の上から始めた指は種目を消さない／見出しの上からなら消える
  rowOf(w, 0).querySelector('button[aria-label^="1セット目のメモ"]');
  await swipe(w, rowOf(w, 0).querySelector('button.k-swbtn'));
  ok('S9 ★⇄ の上から左へ滑らせても種目を消さない（関門②）', draft(w).items.length === 3 && !sheet(w));
  { const p0 = rowOf(w, 0).querySelector('button[aria-label^="1セット目のメモ"]'); if (p0 && p0.getAttribute('aria-expanded') !== 'true') { p0.click(); await settle(); } }   // 設計93：メモは ✎ を押して開く
  const memo = rowOf(w, 0).querySelector('input[data-memo="0:0"]');
  if (memo) await swipe(w, memo);
  ok('S9 ★開いた枠のメモの欄から始めた指は種目もセットも消さない', !!memo && draft(w).items.length === 3 && draft(w).items[0].sets.length === 2);
  await swipe(w, rowOf(w, 0).querySelector('.k-pginfo'));
  ok('S10a ★種目のページの上のカード（設計94：前回の行はやめた）から左へ滑らせても種目は消えない（ページで消せるのはセットだけ・設計81）', draft(w).items.length === 3 && !!pageOf(w, 0));
  R(w).querySelector('.k-expage .k-pgback').click(); await settle(); await wait(30);
  await swipe(w, listRow(w, 0));
  ok('S10 ★一覧のカードを左へ＝その種目が消える', JSON.stringify(names(w)) === '["スクワット","レッグプレス"]');
  const p = await saveAndGet(w, sent);
  ok('S11 ★消した種目は保存の中身に入らない', !!p && JSON.stringify(p.items.map((x) => x.exercise)) === '["スクワット","レッグプレス"]', p && JSON.stringify(p.items.map((x) => x.exercise)));
}
{
  //   最後の1セットを消すと種目ごと・＋セットで形が変わると元に戻すは消える・5秒（検査は短く）で消える
  const { w } = boot();
  await openWith(w, { openEi: 1 });
  await swipe(w, setW(w, 1, 0));
  ok('S12 ★最後の1セットを消すと種目ごと消える', JSON.stringify(names(w)) === '["ベンチプレス","レッグプレス"]' && undoEl(w).textContent.indexOf('スクワットの1セット目を消しました') === 0);
  btn(R(w), 'ベンチプレス').click(); await settle();
  btn(rowOf(w, 0), '＋ セット').click(); await settle();
  ok('S13 ★形が変わったら（＋ セット）元に戻すは消える＝古い位置に差し戻さない', !undoEl(w));
  await swipe(w, setW(w, 0, 0));
  ok('S14 前提：元に戻すが出ている', !!undoEl(w));
  await wait(400);
  ok('S14 ★時間が来たら消える（本番は5秒）', !undoEl(w));
}
{
  //   長押しで浮いている間・キーパッドが出ている間は消さない
  const { w } = boot();
  await openWith(w, { openEi: -1 });
  const row = rowOf(w, 1);
  pe(w, row.querySelector('.k-exname'), 'pointerdown', 300, 100); await wait(520);
  pe(w, row, 'pointermove', 200, 100); pe(w, row, 'pointermove', 60, 100); pe(w, row, 'pointerup', 60, 100); await wait(220); await settle();
  ok('S15 ★長押しで浮いた後に横へ動かしても消さない（並べ替えのまま）', draft(w).items.length === 3);
  //   キーパッド：見える範囲の高さが 120px 以上縮んだ＝出ている（fitNow）
  const h0 = w.innerHeight;
  Object.defineProperty(w, 'innerHeight', { value: h0 - 300, configurable: true }); w.dispatchEvent(new w.Event('resize')); await wait(40);
  ok('S16 前提：キーパッドが出ている', R(w).classList.contains('k-kb'));
  await swipe(w, rowOf(w, 1));
  ok('S16 ★キーパッドが出ている間は消さない', draft(w).items.length === 3);
  Object.defineProperty(w, 'innerHeight', { value: h0, configurable: true }); w.dispatchEvent(new w.Event('resize')); await wait(40);
  await swipe(w, rowOf(w, 1));
  ok('S16 キーパッドを閉じれば消せる（検査が飾りでない）', draft(w).items.length === 2);
}

// ================= N 画面全体の左右スワイプ（戻る・進む）と取り合わない =================
{
  const { w } = boot();
  await openWith(w);
  let navs = 0; w.history.back = () => { navs++; }; w.history.forward = () => { navs++; };
  function tswipe(target, x0, dx) {
    const s = new w.Event('touchstart', { bubbles: true }); s.touches = [{ clientX: x0, clientY: 200 }]; target.dispatchEvent(s);
    const e = new w.Event('touchend', { bubbles: true }); e.changedTouches = [{ clientX: x0 + dx, clientY: 200 }]; target.dispatchEvent(e);
  }
  tswipe(rowOf(w, 1).querySelector('.k-exname'), 300, -150);
  tswipe(rowOf(w, 0).querySelector('.k-pginfo'), 300, -150);
  tswipe(setW(w, 0, 0).querySelector('.k-setno'), 300, 150);
  ok('N1 ★種目の行・開いた枠・セットの行の上では画面の戻る／進むが起きない', navs === 0, String(navs));
  tswipe(R(w).querySelector('.k-trform'), 300, -150);
  ok('N1 ★種目のページの中では、行の外でも右→左で進まない（設計81：種目も移らない）', navs === 0, String(navs));
  tswipe(R(w).querySelector('.k-trform'), 300, 150);
  ok('N1 行の外の左→右は今までどおり戻る（検査が飾りでない）', navs === 1, String(navs));
}

// ================= E 直す画面（同じ部品） =================
{
  const { w, sent } = boot();
  await startEdit(w, 'S1');
  const blk = R(w).querySelector('.k-trform [data-ei]');
  const fa = [...R(w).querySelectorAll('.k-trform button.k-excard')].find((b) => b.querySelector('.k-exname').textContent === 'フロアアブ'); if (fa) { fa.click(); await settle(); }   // 設計81：種目のページを開く
  ok('E1 直す画面にも ⇄ と滑らせて消す行がある', !!blk && !!R(w).querySelector('.k-expage .k-swbtn') && !!R(w).querySelector('.k-expage .k-setsw'));
  const ei = 1;   // フロアアブ（2セット）
  const nm0 = ed(w).items[ei].exercise, n0 = ed(w).items[ei].sets.length;
  await swipe(w, setW(w, ei, 0));
  ok('E2 ★直す画面でもセットを左へ滑らせて消せる', nm0 === 'フロアアブ' && n0 === 2 && ed(w).items[ei].sets.length === 1, JSON.stringify(ed(w).items.map((x) => x.sets.length)));
  btn(undoEl(w), '元に戻す').click(); await settle();
  ok('E2 元に戻せる', ed(w).items[ei].sets.length === n0);
  rowOf(w, ei).querySelector('button.k-swbtn').click(); await settle();
  (await pickInSheet(w, 'すくわ', 'スクワット')).click(); await settle();
  ok('E3 ★直す画面でも切り替えられる（名前だけ）', ed(w).items[ei].exercise === 'スクワット' && ed(w).items[ei].sets.length === n0, nm0 + '→' + ed(w).items[ei].exercise);
  saveBtn(w).click(); await settle();
  const e = editsSent(sent).pop();
  ok('E3 ★直した保存の中身に新しい名前', !!e && e.items[ei].exercise === 'スクワット', e && JSON.stringify(e.items.map((x) => x.exercise)));
}

console.log(`${fail ? '❌' : '✅'} トレーニングログの更新 段3（liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
