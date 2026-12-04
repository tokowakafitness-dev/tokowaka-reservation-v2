// 設計80 種目を足す（全画面のシート・案B・2026-12-03 オーナー）：本番の liff/karte.js を jsdom で動かし、入口から通して値で確かめる
//   実行: node worker/test/liff-karte-addex.test.js
//   ★jsdom は iPhone のキーパッドを再現しない。確かめるのは「押した click の中で同期して重さの欄に focus した」こと（実機の確認は別に要る）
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
    else if (body.action === 'k_saveExercise' && c.saveHold) { r = await new Promise((res) => { w.releaseSaveEx = res; }); }   // 設計80：登録の応答を止めておける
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
const rowOf = (w, i) => (R(w).querySelector('.k-trform.k-pgmode') && R(w).querySelector('.k-expage[data-page="' + i + '"]')) || R(w).querySelector('.k-trform [data-ei="' + i + '"]');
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
async function openWith(w, extra) { seed(w, Object.assign({ items: ITEMS(), openEi: 0 }, extra || {})); await openRecord(w); }
async function saveAndGet(w, sent) { saveBtn(w).click(); await settle(); const a = sent.filter((b) => b.action === 'k_addTraining'); return a.length ? a[a.length - 1] : null; }
async function pickInSheet(w, q, name) {
  const qi = sheet(w).querySelector('input[aria-label="種目を探す"]');
  qi.value = q; qi.dispatchEvent(new w.Event('input')); await settle();
  const row = [...sheet(w).querySelectorAll('button.k-sugrow')].find((b) => (b.querySelector('.k-sugname') || {}).textContent === name || b.textContent.indexOf(name) >= 0);
  return row;
}


const addSheet = (w) => R(w).querySelector('.k-addsheet');
const bigs = (w) => [...addSheet(w).querySelectorAll('button.k-addbig')];
const big = (w, name) => bigs(w).find((b) => b.getAttribute('data-name') === name);
const tabBtn = (w, t) => [...addSheet(w).querySelectorAll('button.k-addtab')].find((b) => b.textContent === t);
const qIn = (w) => addSheet(w).querySelector('input[aria-label="種目を探す"]');
async function openAddSheet(w) { R(w).querySelector('button.k-addopen').click(); await settle(); }
function clickSync(w, b) { b.click(); return w.document.activeElement; }   // ★click の直後（await を挟まない）のフォーカス

// ================= A1 開く・見た目・キーボードを出さない =================
{
  const { w, sent } = boot();
  await openWith(w);
  const act0 = w.document.activeElement;
  await openAddSheet(w);
  const sh = addSheet(w);
  ok('A1 ★［＋ 種目を足す］で全画面のシート（.k-sheetbox.k-full・dialog）', !!sh && !!sh.querySelector('.k-sheetbox.k-full[role="dialog"]') && sh.querySelector('.k-addtitle').textContent === '種目を足す');
  ok('A1 ★開いた直後は何にもフォーカスしない（キーボードを出さない）', w.document.activeElement === act0 && w.document.activeElement !== qIn(w), w.document.activeElement && w.document.activeElement.outerHTML.slice(0, 80));
  const tabs = [...sh.querySelectorAll('button.k-addtab')].map((b) => b.textContent);
  ok('A1 部位のタブ：最近（この方の最近の種目）＋部位（中身のある部位だけ・PART_KEYS の順）', tabs[0] === '最近' && tabs.includes('胸') && tabs.includes('背中') && tabs.includes('脚・尻') && tabs.indexOf('胸') < tabs.indexOf('脚・尻'), tabs.join(','));
  ok('A1 最近のタブ＝この方の最近の種目（2列の大きなボタン）', tabBtn(w, '最近').classList.contains('on') && !!sh.querySelector('.k-addgrid') && !!big(w, 'スクワット') && !!big(w, 'ベンチプレス'), bigs(w).map((b) => b.getAttribute('data-name')).join(','));
  ok('A1 ★下の帯［選んだ種目を足す］・placePick・k-pickpad は無い', !R(w).querySelector('.k-pickbar,.k-picker-go') && !R(w).querySelector('.k-pickpad') && !btn(R(w), '選んだ') && !/k-pickbar|k-pickpad|function placePick/.test(SRC0));
  ok('A1 ★後ろの記録の画面を止める（#karteRoot に k-sheeton・overflow:hidden）', R(w).classList.contains('k-sheeton') && /'#karteRoot\.k-sheeton\{overflow:hidden;\}'/.test(SRC0));
  ok('A1 見出しに［続けて足す］（既定 OFF）・［×］・［完了］は出さない', !!sh.querySelector('input.k-addcont') && sh.querySelector('input.k-addcont').checked === false && !!sh.querySelector('.k-addx') && sh.querySelector('.k-adddone').style.display === 'none');
  tabBtn(w, '胸').click(); await settle();
  ok('A1 部位のタブを押すと、その部位の種目（固定の種目を含む）', tabBtn(w, '胸').classList.contains('on') && bigs(w).length > 0 && bigs(w).every((b) => b.querySelector('small').textContent === '胸'), bigs(w).map((b) => b.textContent).join(','));
  ok('A1 開いただけでは何も送らない', writesSent(sent).length === 0);
}

// ================= A2 押すと足して閉じる・足した種目だけ開く・重さの欄に focus（同じ click の中） =================
{
  const { w } = boot();
  await openWith(w, { openEi: 0 });   // ベンチプレスを開いた状態
  await openAddSheet(w);
  tabBtn(w, '胸').click(); await settle();
  const name = bigs(w).map((b) => b.getAttribute('data-name')).find((n) => n !== 'ベンチプレス');
  const act = clickSync(w, big(w, name));
  const d = draft(w);
  ok('A2 ★押すとすぐ足す（最後に・1セット）', d.items.length === 4 && d.items[3].exercise === name, JSON.stringify(names(w)));
  ok('A2 ★続けて足す OFF＝足して閉じる（後ろの止めも外す）', !addSheet(w) && !R(w).classList.contains('k-sheeton'));
  ok('A2 ★足した種目のページを開く（設計81：4/4・見出しに名前）', d.openEi === 3 && !!R(w).querySelector('.k-trform.k-pgmode') && R(w).querySelector('.k-expage .k-pgname').textContent === name && R(w).querySelector('.k-expage .k-pgno').textContent === '4/4');
  ok('A2 ★同じ click の中で、足した種目の1セット目の重さの欄にフォーカス', !!act && act.getAttribute('aria-label') === '1セット目の重量' && rowOf(w, 3).contains(act), act && act.outerHTML.slice(0, 120));
  const ub = undoEl(w);
  ok('A2 ★下に「〇〇を足しました［元に戻す］」（元に戻すと同じ部品）', !!ub && ub.textContent.indexOf(name + 'を足しました') === 0 && !!btn(ub, '元に戻す'), ub && ub.textContent);
  btn(ub, '元に戻す').click(); await settle();
  ok('A2 ★元に戻す＝足した種目だけを消し、一覧へ（設計81：開いていたページの種目が消えた）', JSON.stringify(names(w)) === '["ベンチプレス","スクワット","レッグプレス"]' && draft(w).openEi === -1 && !R(w).querySelector('.k-trform.k-pgmode'), JSON.stringify([names(w), draft(w).openEi]));
}

// ================= A3 続けて足す（✓・閉じない・［完了］で最後に足した種目へ） =================
{
  const { w } = boot();
  await openWith(w);
  await openAddSheet(w);
  const cb = addSheet(w).querySelector('input.k-addcont'); cb.checked = true; cb.dispatchEvent(new w.Event('change')); await settle();
  tabBtn(w, '胸').click(); await settle();
  const ns = bigs(w).map((b) => b.getAttribute('data-name')).filter((n) => n !== 'ベンチプレス').slice(0, 2);
  big(w, ns[0]).click(); await settle();
  ok('A3 ★続けて足す ON＝開いたまま・押した種目に ✓・［完了］が出る', !!addSheet(w) && big(w, ns[0]).classList.contains('on') && addSheet(w).querySelector('.k-adddone').style.display === '' && names(w).length === 4, JSON.stringify(names(w)));
  ok('A3 続けて足すときも「〇〇を足しました」はシートの上（z-index 60）', !!undoEl(w) && undoEl(w).textContent.indexOf(ns[0] + 'を足しました') === 0 && /'#karteRoot\.k-sheeton \.k-undo\{z-index:60;\}'/.test(SRC0));
  big(w, ns[1]).click(); await settle();
  ok('A3 2つ目も足す', names(w).length === 5 && names(w)[4] === ns[1]);
  const act = clickSync(w, addSheet(w).querySelector('.k-adddone'));
  ok('A3 ★［完了］で閉じ、最初に足した種目のページを開いて重さの欄へ（同じ click の中・設計81）', !addSheet(w) && draft(w).openEi === 3 && !!act && act.getAttribute('aria-label') === '1セット目の重量' && rowOf(w, 3).contains(act) && R(w).querySelector('.k-expage .k-pgname').textContent === ns[0], String(draft(w).openEi));
}

// ================= A4 検索（押したときだけ・ひらがな・新しい名前・… で部位を直す） =================
{
  const { w, sent } = boot();
  await openWith(w);
  await openAddSheet(w);
  qIn(w).focus(); qIn(w).dispatchEvent(new w.Event('focus')); await settle();
  ok('A4 ★検索欄を押すとタブを隠して候補の一覧・［← 部位から選ぶ］', addSheet(w).querySelector('.k-addtabs').style.display === 'none' && !!addSheet(w).querySelector('.k-addlist .k-sugrow') && !!btn(addSheet(w), '← 部位から選ぶ'));
  qIn(w).dispatchEvent(new w.Event('blur')); await settle();
  ok('A4 ★blur では戻さない（押した行が消えない）', addSheet(w).querySelector('.k-addtabs').style.display === 'none');
  qIn(w).value = 'れっぐ'; qIn(w).dispatchEvent(new w.Event('input')); await settle();
  const rows = [...addSheet(w).querySelectorAll('.k-sugline button.k-sugrow')];
  ok('A4 ひらがなで候補（れっぐ→レッグプレス）', rows.some((b) => b.textContent.indexOf('レッグプレス') === 0), rows.map((b) => b.textContent).join(' / '));
  const more = [...addSheet(w).querySelectorAll('button.k-sugmore')].find((b) => b.getAttribute('aria-label') === 'レッグプレスの部位を直す');
  ok('A4 ★候補の行の右に「…」（部位を直す）', !!more);
  more.click(); await settle();
  ok('A4 「…」で部位の欄（保存は押すまで送らない）', !!addSheet(w).querySelector('.k-exeditor') && writesSent(sent).length === 0);
  btn(addSheet(w), 'やめる').click(); await settle();
  qIn(w).value = 'みほんのしゅもく'; qIn(w).dispatchEvent(new w.Event('input')); await settle();
  const nb = addSheet(w).querySelector('button.k-sugnew');
  ok('A4 ★一覧に無い名前は「「X」を新しい種目にする」', !!nb && nb.textContent === '「みほんのしゅもく」を新しい種目にする');
  nb.click(); await settle();
  const core = [...addSheet(w).querySelectorAll('.k-exnew button[data-part]')].find((b) => b.getAttribute('data-part') === 'core');
  ok('A4 押すと部位のボタン（まだ足さない）', !!core && names(w).length === 3);
  const act = clickSync(w, core);
  const reg = sent.filter((b) => b.action === 'k_saveExercise');
  ok('A4 ★部位を押すと足して閉じ、重さの欄へ（登録の結果を待たない）・共有の一覧へ登録を送る', names(w).length === 4 && names(w)[3] === 'みほんのしゅもく' && !addSheet(w) && !!act && act.getAttribute('aria-label') === '1セット目の重量'
     && reg.length === 1 && reg[0].name === 'みほんのしゅもく' && reg[0].part === 'core', JSON.stringify([names(w), reg]));
}

// ================= A5 上限（20種目）で閉じずに理由 =================
{
  const { w } = boot();
  const many = Array.from({ length: 20 }, (_, i) => ({ exercise: '種目' + i, sets: [st(10, 10)] }));
  seed(w, { items: many, openEi: 0 }); await openRecord(w);
  await openAddSheet(w);
  big(w, bigs(w)[0].getAttribute('data-name')).click(); await settle();
  ok('A5 ★20種目で足せない＝閉じずに理由（何も変えない）', !!addSheet(w) && addSheet(w).querySelector('.k-addlimit').textContent.includes('20種目') && names(w).length === 20);
}

// ================= A6 0件の［手動で入れる］も同じシート・閉じると始め方に戻る =================
{
  const { w } = boot();
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  btn(R(w), '＋ 今日の記録').click(); await settle();
  btn(R(w), '手動で入れる').click(); await settle();
  ok('A6 ★0件の［手動で入れる］も全画面のシート・フォーカスしない', !!addSheet(w) && w.document.activeElement !== qIn(w) && !R(w).querySelector('.k-startback'));
  addSheet(w).querySelector('.k-addx').click(); await settle();
  ok('A6 ［×］で閉じると始め方の3つのまま', !addSheet(w) && !!btn(R(w), '手動で入れる') && !R(w).classList.contains('k-sheeton'));
}

// ================= A7 直す画面も同じシート =================
{
  const { w } = boot();
  await startEdit(w, 'S2');
  R(w).querySelector('button.k-addopen').click(); await settle();
  ok('A7 ★直す画面の［＋ 種目を足す］も全画面のシート', !!addSheet(w));
  const act = clickSync(w, bigs(w)[0]);
  ok('A7 直す画面でも押すと足して重さの欄へ（直す下書きに入る）', !addSheet(w) && !!act && act.getAttribute('aria-label') === '1セット目の重量' && ed(w) && ed(w).items.length === 2, JSON.stringify(ed(w) && ed(w).items.map((x) => x.exercise)));
}

// ================= A8 続けて足すの途中で元に戻す＝✓ と［完了］の数からも外す（関門②） =================
{
  const { w } = boot();
  await openWith(w);
  await openAddSheet(w);
  const cb = addSheet(w).querySelector('input.k-addcont'); cb.checked = true; cb.dispatchEvent(new w.Event('change')); await settle();
  tabBtn(w, '胸').click(); await settle();
  const nm = bigs(w).map((b) => b.getAttribute('data-name')).find((n) => n !== 'ベンチプレス');
  big(w, nm).click(); await settle();
  ok('A8 前提：✓ と［完了］', big(w, nm).classList.contains('on') && addSheet(w).querySelector('.k-adddone').style.display === '');
  btn(undoEl(w), '元に戻す').click(); await settle();
  ok('A8 ★元に戻すと ✓ が外れ、［完了］も消える（足した種目は無い）', !big(w, nm).classList.contains('on') && addSheet(w).querySelector('.k-adddone').style.display === 'none' && names(w).length === 3, JSON.stringify(names(w)));
  big(w, nm).click(); await settle();
  ok('A8 もう一度押せばまた足す（✓）', names(w).length === 4 && big(w, nm).classList.contains('on'));
}

// ================= A9 登録の応答を待っている間に画面を離れ、開き直して入力した＝古い応答で下書きを上書きしない（関門②） =================
{
  const { w, sent } = boot({ saveHold: true });
  await openWith(w);
  await openAddSheet(w);
  qIn(w).dispatchEvent(new w.Event('focus')); qIn(w).value = 'みほんのしん'; qIn(w).dispatchEvent(new w.Event('input')); await settle();
  addSheet(w).querySelector('button.k-sugnew').click(); await settle();
  addSheet(w).querySelector('.k-exnew button[data-part="core"]').click(); await settle();
  ok('A9 前提：登録を送って待っている（行に regPend）', sent.filter((b) => b.action === 'k_saveExercise').length === 1 && draft(w).items[3].regPend === 'core');
  w.KarteUI.open('C1', NAME, 'notes'); await settle();
  await openRecord(w);
  await openAddSheet(w);
  big(w, 'スクワット').click(); await settle();   // 開き直した画面で別の種目を足す
  const after = JSON.stringify(draft(w).items.map((x) => x.exercise));
  w.releaseSaveEx({ success: true, name: 'みほんのしん', part: 'core' }); await settle();
  ok('A9 ★古いフォームの応答は今の下書きを上書きしない（開き直して足した種目が残る）', JSON.stringify(draft(w).items.map((x) => x.exercise)) === after && names(w).includes('スクワット') && names(w).length === 5, JSON.stringify([after, names(w)]));
}

// ================= A10 登録の応答を待っている間に、その種目を切り替えた＝応答を新しい名前の行に当てない（関門②） =================
{
  const { w } = boot({ saveHold: true });
  await openWith(w);
  await openAddSheet(w);
  qIn(w).dispatchEvent(new w.Event('focus')); qIn(w).value = 'みほんのしん'; qIn(w).dispatchEvent(new w.Event('input')); await settle();
  addSheet(w).querySelector('button.k-sugnew').click(); await settle();
  addSheet(w).querySelector('.k-exnew button[data-part="core"]').click(); await settle();
  rowOf(w, 3).querySelector('button.k-swbtn').click(); await settle();
  const row = await pickInSheet(w, 'スクワット', 'スクワット'); row.click(); await settle();
  ok('A10 前提：切り替えた（送る途中の印も消える）', names(w)[3] === 'スクワット' && !('regPend' in draft(w).items[3]));
  const n0 = w.alerts.length;
  w.releaseSaveEx({ success: false, code: 'FORBIDDEN' }); await settle();
  ok('A10 ★失敗の応答を切り替えた行に当てない（登録の欄・知らせを出さない）', !R(w).querySelector('.k-exunreg') && w.alerts.length === n0 && !('regPart' in draft(w).items[3]), JSON.stringify(draft(w).items[3]));
}

// ================= A10b 送る途中に切り替え → 元に戻す＝送る途中の印も戻り、応答が当たる（関門② 再審） =================
{
  const { w } = boot({ saveHold: true });
  await openWith(w);
  await openAddSheet(w);
  qIn(w).dispatchEvent(new w.Event('focus')); qIn(w).value = 'みほんのしん'; qIn(w).dispatchEvent(new w.Event('input')); await settle();
  addSheet(w).querySelector('button.k-sugnew').click(); await settle();
  addSheet(w).querySelector('.k-exnew button[data-part="core"]').click(); await settle();
  const rq = draft(w).items[3].regReq;
  rowOf(w, 3).querySelector('button.k-swbtn').click(); await settle();
  (await pickInSheet(w, 'スクワット', 'スクワット')).click(); await settle();
  btn(undoEl(w), '元に戻す').click(); await settle();
  ok('A10b ★元に戻すと名前・送信番号・送る途中の印（regPend）が戻る', names(w)[3] === 'みほんのしん' && draft(w).items[3].regPend === 'core' && draft(w).items[3].regReq === rq, JSON.stringify(draft(w).items[3]));
  w.releaseSaveEx({ success: false, code: 'BAD_RESPONSE' }); await settle();
  ok('A10b ★その後の応答（結果が分からない）は戻した行に当たり、登録の欄（同じ送信番号）', !!R(w).querySelector('.k-exunreg[data-name="みほんのしん"]') && draft(w).items[3].regReq === rq && draft(w).items[3].regPart === 'core');
}

// ================= A11 新しい名前の登録に失敗・結果が分からない＝その行の登録の欄（同じ送信番号） =================
for (const [label, resp, keep] of [['失敗', { success: false, code: 'FORBIDDEN' }, false], ['結果が分からない', { success: false, code: 'BAD_RESPONSE' }, true]]) {
  const { w, sent } = boot({ saveHold: true });
  await openWith(w);
  await openAddSheet(w);
  qIn(w).dispatchEvent(new w.Event('focus')); qIn(w).value = 'みほんのしん'; qIn(w).dispatchEvent(new w.Event('input')); await settle();
  addSheet(w).querySelector('button.k-sugnew').click(); await settle();
  addSheet(w).querySelector('.k-exnew button[data-part="core"]').click(); await settle();
  const rq = draft(w).items[3].regReq;
  w.releaseSaveEx(resp); await settle();
  const card = R(w).querySelector('.k-exunreg[data-name="みほんのしん"]');
  ok('A11 ' + label + '：その行に登録の欄（選んだ部位）・知らせ', !!card && card.querySelector('button[data-part="core"]').getAttribute('aria-checked') === 'true' && w.alerts.length === 1 && draft(w).items[3].regPart === 'core' && !('regPend' in draft(w).items[3]));
  ok('A11 ' + label + '：送信番号は' + (keep ? '残す（送り直しても二重にならない）' : '捨てる'), keep ? draft(w).items[3].regReq === rq : !('regReq' in draft(w).items[3]));
}

console.log(`\n${fail ? '❌' : '✅'} 種目を足す（設計80・liff） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
