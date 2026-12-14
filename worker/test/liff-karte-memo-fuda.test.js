// 設計104（2026-12-13 オーナー決定・見本3）：読み取り・AI の結果を記録の画面に「札」で直接入れる／全部の種目に種目のメモ。
//   本番の liff/karte.js を jsdom で動かし、入口（取り込みの画面）から通して、下書き・送る中身を値で確かめる
//   実行: node worker/test/liff-karte-memo-fuda.test.js
//   ★身代わりは fetch（Worker）・LINE の SDK・elementFromPoint（jsdom に配置が無い）だけ。名前・文はすべて架空（liff-karte-note-confirm.test.js の身代わりを写した）
import { inputOf } from './_expage.mjs';
import { pe, swipeLeft } from './_swipe.mjs';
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
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const NAME = '甲野一郎';   // 架空の会員名（端末に残らないことを確かめる）

//   新しい形の回（k_training の返し方：新しい形の回の全セットに assist_reps:null・forced:false・drops:[] が付く）
const S1 = () => ({ session_id: 'S1', session_date: '2026-11-20', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: '腸腰筋ストレッチ', doneOnly: true, note: '架空の伸ばし方のメモ' }, { ord: 2, exercise: 'フロアアブ', doneOnly: false }, { ord: 3, exercise: 'ヒップリフト', doneOnly: false }, { ord: 4, exercise: 'ヒップリフト', doneOnly: false }],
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
  w.cfg = Object.assign({ sessions: [S1(), S2(), S3()], edit: true, schema: 33, editRes: 'ok', hang: false, exNote: true, ai: false, draft: null, snm: true, nok: true, xall: true }, o);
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
    else if (body.action === 'k_training') { r = { success: true, karteSchema: c.schema, aiDraft: c.ai, aiConsent: 'agreed', sessions: c.sessions, best: [] }; if (c.edit !== undefined) r.trainingEdit = c.edit; }
    else if (body.action === 'k_aiDraft') r = { success: true, draft: c.draft, model: 'x', build: 'x' };
    else if (body.action === 'k_addTraining') r = { success: true, sessionId: 'NA', rev: 1 };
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
    if (body.action === 'k_training' && r && r.success && c.exNote !== undefined) r.exNote = c.exNote;   // 設計67
    if (body.action === 'k_training' && r && r.success) { if (c.snm) r.setNoteMember = true; if (c.nok) r.noteOk = true; if (c.xall) r.exNoteAll = true; }   // 設計78・設計103
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_MEMO_FUDA = o.fuda || 'on';
  if (o.wide) w.matchMedia = (q) => ({ matches: /min-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  if (!o.hv) w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);   // 設計97：hv＝本番の既定（1枚の形）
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


const DKEY2 = DKEY;
const draftOf = (w) => JSON.parse(w.localStorage.getItem(DKEY2) || 'null');
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
function seed(w, items, extra) { w.localStorage.setItem(DKEY2, JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, items, reqId: 'kreq1', pending: null, at: Date.now(), openEi: 0 }, extra || {}))); }
async function openRecord(w) {
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  const b0 = btn(R(w), '記録の入力（途中）を開く') || btn(R(w), '＋ 今日の記録');
  if (b0) { b0.click(); await settle(); }
}
const nav = async () => { await new Promise((r) => setTimeout(r, 40)); await settle(); };
const adds = (sent) => sent.filter((b) => b.action === 'k_addTraining');
const DRAFT = () => ({ v: 2, effort: 'medium', summary: [], exercises: [
  { name: 'スクワット', heard: 'スクワット', note: '', sets: [{ status: 'match', w: 40, r: 10, bw: false, evidence: 'スクワット40キロ10回', unsure: '', note: '' }] },
  { name: 'プランク', heard: 'プランク', note: '架空：体幹を意識', sets: [] }],
  condition: [], caution: [], coaching: [], hearing: [], next_actions: [], member_message: '', member_todo: [], unclear: [] });
async function viaAi(w) {
  R(w).querySelector('.k-start button.k-impgo').click(); await settle();
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]'); ta.value = '架空の文字起こし スクワット プランク'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(w), 'AIで振り分ける').click(); await nav();
  R(w).querySelector('button.k-rvput').click(); await nav();
}
//   設計81：種目のページを開く（もう開いていれば何もしない）
async function openEx(w, n) {
  const pn = R(w).querySelector('.k-trform.k-pgmode .k-expage .k-pgname'); if (pn && pn.textContent === n) return;
  const b = [...R(w).querySelectorAll('button.k-excard')].find((c) => c.querySelector('.k-exname').textContent === n); if (b) { b.click(); await settle(); }
}
const itemOf = (w, n) => (draftOf(w) || { items: [] }).items.find((i) => i.exercise === n);

const NDRAFT = () => ({ v: 2, effort: 'medium', summary: [], exercises: [
  { name: 'スクワット', heard: 'スクワット', note: 'AIの種目の文', sets: [{ status: 'match', w: 40, r: 10, bw: false, evidence: 'スクワット40キロ10回', unsure: '', note: '' }] },
  { name: 'プランク', heard: 'プランク', note: 'AIの実施の文', sets: [] }],
  condition: [], caution: [], coaching: [], hearing: [], next_actions: [], member_message: '', member_todo: [], unclear: [] });
const pens = (w) => [...R(w).querySelectorAll('button.k-setpen')];
const exBtn = (w) => R(w).querySelector('button.k-exnotebtn');
const lastAdd = (sent) => adds(sent).pop();
const setOf = (a, ex, i = 0) => a.items.find((x) => x.exercise === ex).sets[i];
const itOf = (a, ex) => a.items.find((x) => x.exercise === ex);



const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MEMO = 'スクワット\n40×10(ゆっくり下ろす)\n60×8 軽く補助\nベンチプレス\n30×10\n腰が少し痛い\nフォームよかった\nほぐし 前もも張ってる';
async function readMemo(w, text) {
  R(w).querySelector('.k-start button.k-impgo, button.k-impgo').click(); await settle();
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]');
  ta.value = text; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(w), 'ルールで振り分ける').click(); await nav();
}
const chips = (w) => [...R(w).querySelectorAll('button.k-fuda')];
const chip = (w, t) => chips(w).find((c) => c.textContent === t);
const bin = (w, k) => R(w).querySelector('.k-fbin[data-bin="' + k + '"]');
const binTexts = (w, k) => { const b = bin(w, k); return b ? [...b.querySelectorAll('button.k-fuda')].map((c) => c.textContent) : null; };
const setZone = (w, ei, si) => R(w).querySelector('.k-setsw.k-fz[data-ei="' + ei + '"][data-si="' + si + '"]');
const exZone = (w, ei) => R(w).querySelector('.k-fzx[data-ei="' + ei + '"]');
//   長押し（0.45秒動かさない）→ 置き場の上へ → 離す。jsdom には配置が無いので elementFromPoint を身代わりにする
async function drag(w, c, target, o = {}) {
  w.document.elementFromPoint = () => target;
  pe(w, c, 'pointerdown', 100, 100);
  if (o.slip) pe(w, c, 'pointermove', 100, 100 + o.slip);
  await wait(o.hold == null ? 450 : o.hold);
  const lifted = R(w).querySelector('.k-trform.k-fudadrag') != null;
  const tm = new w.Event('touchmove', { bubbles: true, cancelable: true }); c.dispatchEvent(tm);
  pe(w, c, 'pointermove', 120, 300);
  const hot = target && target.classList ? target.classList.contains('k-fzhot') : false, okz = target && target.classList ? target.classList.contains('k-fzok') : false;
  pe(w, c, 'pointerup', 120, 300);
  await settle();
  return { lifted, prevented: tm.defaultPrevented, hot, okz };
}
async function editChip(w, c, v) {
  c.click(); await settle(); await wait(5);
  const i = R(w).querySelector('input.k-fuin');
  if (!i) return false;
  i.value = v; i.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await settle();
  return true;
}
const memoAdds = (sent) => sent.filter((b) => b.action === 'k_addNote');

const ADRAFT0 = () => ({ v: 2, effort: 'medium', summary: [], exercises: [{ name: 'スクワット', heard: 'スクワット', note: '', sets: [{ status: 'match', w: 40, r: 10, bw: false, evidence: 'スクワット40キロ10回', unsure: '', note: '' }] }],
  condition: [], caution: [], coaching: ['呼吸を止めない'], hearing: [], next_actions: [], member_message: 'よく頑張りました', member_todo: [], unclear: [] });
async function viaAi20(w) {
  R(w).querySelector('button.k-impgo').click(); await settle();
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]'); ta.value = '架空の文字起こし'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(w), 'AIで振り分ける').click(); await nav(); await nav();
}
// ---- F1 読み取る：カードを挟まず記録の画面に札（推奨の場所） ----
{
  const { w } = boot({ sessions: [], hv: true });
  await openRecord(w);
  await readMemo(w, MEMO);
  const d = draftOf(w);
  ok('F1-1 ★カードの画面を挟まず記録の画面（題名）', !R(w).querySelector('.k-impcard') && /今日の記録/.test(R(w).textContent));
  ok('F1-2 ★括弧と行の残りはそのセットの札（未確認）', !!d && d.items[0].sets[0].fr[0].t === 'ゆっくり下ろす' && d.items[0].sets[0].fr[0].nq === 1 && d.items[0].sets[1].note === '軽く補助', JSON.stringify(d && d.items));
  ok('F1-3 ★文の行は社内メモの箱・体のことは注意すること・ほぐしの行はコンディショニング＋種目のメモ（設計104 改訂1）', JSON.stringify(binTexts(w, 'memo')) === JSON.stringify(['フォームよかった']) && JSON.stringify(binTexts(w, 'health')) === JSON.stringify(['腰が少し痛い']) && d.items[2].exercise === 'コンディショニング' && d.items[2].note === 'ほぐし 前もも張ってる', JSON.stringify([binTexts(w, 'memo'), binTexts(w, 'health'), d.items[2]]));
  ok('F1-4 ★体のことの文は端末に残らない（I106 ③・設計51）', !w.localStorage.getItem(DKEY).includes('腰が少し痛い'));
  ok('F1-5 セットの札に橙の点（お客様に見えますの間）・社内メモの札には無い', chip(w, 'ゆっくり下ろす').classList.contains('k-nq') && !chip(w, 'フォームよかった').classList.contains('k-nq'));
  ok('F1-6 箱は5つ（お客様に見える2つに印）', ['memo', 'member', 'todo', 'health', 'drop'].every((k) => !!bin(w, k)) && /お客様に見えます/.test(bin(w, 'todo').textContent) && !/お客様に見えます/.test(bin(w, 'memo').textContent));
  ok('F1-7 札は押せる高さ 44px の決まり（min-height:44px）', /\.k-fuda\{[^}]*min-height:44px/.test(SRC));
}
// ---- F2 長押しで別のセットへ・保存の中身が変わる・未確認が外れる ----
{
  const { w, sent } = boot({ sessions: [], hv: true });
  await openRecord(w);
  await readMemo(w, MEMO);
  const r = await drag(w, chip(w, 'ゆっくり下ろす'), setZone(w, 1, 0));
  const d = draftOf(w);
  ok('F2-1 ★持ち上がる・置ける所が光る・持ち上げている間は縦のスクロールを止める', r.lifted && r.okz && r.hot && r.prevented, JSON.stringify(r));
  ok('F2-2 ★ベンチの1セット目へ移り、元のセットから消える・未確認が外れる', !d.items[0].sets[0].note && d.items[1].sets[0].note === 'ゆっくり下ろす' && !d.items[1].sets[0].nq, JSON.stringify(d.items));
  const r2 = await drag(w, chip(w, 'フォームよかった'), exZone(w, 1));
  ok('F2-3 ★社内メモの札を種目のメモへ（数字のある種目）', draftOf(w).items[1].note === 'フォームよかった' && !binTexts(w, 'memo').includes('フォームよかった'), JSON.stringify(draftOf(w).items[1]));
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F2-4 ★保存：ベンチのセットのメモと種目のメモ（noteOk:true）・スクワット1セット目はメモなし・軽く補助は未確認（noteOk:false）', !!a && setOf(a, 'ベンチプレス').note === 'ゆっくり下ろす' && setOf(a, 'ベンチプレス').noteOk === true && itOf(a, 'ベンチプレス').note === 'フォームよかった' && itOf(a, 'ベンチプレス').noteOk === true && !('note' in setOf(a, 'スクワット')) && setOf(a, 'スクワット', 1).noteOk === false, a && JSON.stringify(a.items));
  ok('F2-5 ★注意することの札は保存しないと確認で数える', w.confirms.some((m) => /注意すること」の札 1 枚/.test(m)), JSON.stringify(w.confirms));
  ok('F2-6 ★ほぐしの行はコンディショニング（実施のみ）の種目のメモで送る（設計104 改訂1）・体のことは送らない', !!itOf(a, 'コンディショニング') && itOf(a, 'コンディショニング').note === 'ほぐし 前もも張ってる' && itOf(a, 'コンディショニング').doneOnly === true && !JSON.stringify(a).includes('腰が少し痛い'), a && JSON.stringify(itOf(a, 'コンディショニング')));
}
// ---- F3 指が 8px 動いたら持ち上げない（スクロール優先）・軽くタップは書き換え ----
{
  const { w } = boot({ sessions: [], hv: true });
  await openRecord(w);
  await readMemo(w, MEMO);
  const r = await drag(w, chip(w, 'ゆっくり下ろす'), setZone(w, 1, 0), { slip: 20 });
  ok('F3-1 ★8px を超えて動いたら持ち上がらない・スクロールを止めない・動かない', !r.lifted && !r.prevented && draftOf(w).items[0].sets[0].note === 'ゆっくり下ろす', JSON.stringify(r));
  const e1 = await editChip(w, chip(w, 'ゆっくり下ろす'), 'ゆっくり3秒で下ろす');
  ok('F3-2 ★タップでその場で書き換え（Enter で確定）・未確認が外れる', e1 && draftOf(w).items[0].sets[0].note === 'ゆっくり3秒で下ろす' && !draftOf(w).items[0].sets[0].nq);
  await editChip(w, chip(w, '軽く補助'), '');
  ok('F3-3 ★空で確定すると消える', !('note' in draftOf(w).items[0].sets[1]) && !chip(w, '軽く補助'));
  await editChip(w, chip(w, 'ゆっくり3秒で下ろす'), '膝が痛いと言う');
  ok('F3-4 ★書き換えて体のことの言葉になったら注意することへ移る（セットに残さない）', !draftOf(w).items[0].sets[0].note && binTexts(w, 'health').includes('膝が痛いと言う') && !w.localStorage.getItem(DKEY).includes('膝が痛い'));
}
// ---- F4 関門② 重大1：書き換え中に（blur が来ないまま）保存を押しても、健康の言葉は社内メモ・お客様の箱に残らない ----
for (const k of ['memo', 'member']) {
  const { w, sent } = boot({ sessions: [], hv: true, ai: true, draft: ADRAFT0() });
  await openRecord(w);
  await viaAi20(w);
  const c = k === 'memo' ? chip(w, '呼吸を止めない') : chip(w, 'よく頑張りました');
  c.click(); await settle(); await wait(5);
  const i = R(w).querySelector('input.k-fuin'); i.value = '腰が痛いと話した';   // Enter も blur も来ない
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent), mn = memoAdds(sent).pop();
  ok('F4-' + k + ' ★書き換え中の健康の言葉は保存されない（社内メモ・お客様へ・端末）・注意することへ移り確認で数える（黙って捨てない）', !JSON.stringify(a || {}).includes('腰が痛い') && !(mn && /腰が痛い/.test(mn.body)) && !String(w.localStorage.getItem(DKEY) || '').includes('腰が痛い') && w.confirms.some((m) => /「注意すること」の札 1 枚/.test(m)), JSON.stringify([a && a.member, mn && mn.body, w.confirms]));
}
// ---- F5 健康の札は注意すること・捨てるにしか置けない ----
{
  const { w } = boot({ sessions: [], hv: true });
  await openRecord(w);
  await readMemo(w, MEMO);
  const r = await drag(w, chip(w, '腰が少し痛い'), setZone(w, 0, 0));
  ok('F5-1 ★健康の札はセットに置けない（光らない・動かない）', !r.okz && !draftOf(w).items[0].sets[0].note.includes('腰') && binTexts(w, 'health').includes('腰が少し痛い'), JSON.stringify(r));
  await drag(w, chip(w, '腰が少し痛い'), bin(w, 'memo'));
  ok('F5-2 ★社内メモにも置けない', !binTexts(w, 'memo').includes('腰が少し痛い'));
  await drag(w, chip(w, '腰が少し痛い'), bin(w, 'drop'));
  ok('F5-3 捨てるには置ける', binTexts(w, 'drop').includes('腰が少し痛い') && !binTexts(w, 'health').length);
}
// ---- F7 AI：確認の画面を挟まない・お客様の箱は未確認なら保存しない・確かめたら保存 ----
const ADRAFT = (o = {}) => ({ v: 2, effort: 'medium', summary: ['ストレッチから入った'], exercises: [
  { name: 'スクワット', heard: 'スクワット', note: '膝を外に\n膝が痛い時は浅く', sets: [{ status: 'match', w: 40, r: 10, bw: false, evidence: 'スクワット40キロ10回', unsure: '', note: '最後きつそう' }] },
  { name: 'プランク', heard: 'プランク', note: 'AIの実施の文', sets: [] }],
  condition: [], caution: ['腰に違和感'], coaching: ['呼吸を止めない'], hearing: [], next_actions: [], member_message: 'よく頑張りました', member_todo: ['毎日ストレッチ2分'], unclear: [], ...o });
async function viaAi2(w) {
  R(w).querySelector('button.k-impgo').click(); await settle();
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]'); ta.value = '架空の文字起こし'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(w), 'AIで振り分ける').click(); await nav(); await nav();
}
{
  const { w, sent } = boot({ sessions: [], hv: true, ai: true, draft: ADRAFT() });
  await openRecord(w);
  await viaAi2(w);
  const d = draftOf(w);
  ok('F7-1 ★確認の画面を挟まない（記録の画面）', !R(w).querySelector('.k-rvput') && !!d && d.items.length === 2, d && JSON.stringify(d.items));
  ok('F7-2 ★種目のメモ（数字のある種目）・nセット目はそのセット・実施の種目のメモ', d.items[0].note === '膝を外に' && d.items[0].sets[0].note === '最後きつそう' && d.items[1].note === 'AIの実施の文', JSON.stringify(d.items));
  ok('F7-3 ★健康の行・体のことは注意すること（端末に残さない）', binTexts(w, 'health').includes('膝が痛い時は浅く') && binTexts(w, 'health').includes('腰に違和感') && !/膝が痛い|違和感/.test(w.localStorage.getItem(DKEY)));
  ok('F7-4 お客様へ・次回までには未確認の札（橙の点）', binTexts(w, 'member')[0] === 'よく頑張りました' && chip(w, '毎日ストレッチ2分').classList.contains('k-nq'));
  ok('F7-5 今日の流れ・指導は社内メモの札', binTexts(w, 'memo').includes('今日の流れ：ストレッチから入った') && binTexts(w, 'memo').includes('呼吸を止めない'), JSON.stringify(binTexts(w, 'memo')));
  await editChip(w, chip(w, '毎日ストレッチ2分'), '毎日ストレッチ2分');   // 触って確かめる（同じ文のまま Enter）
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F7-6 ★確かめた次回までには保存・未確認のお客様へは保存しない（確認で数える）', !!a && a.member && JSON.stringify(a.member.todo) === JSON.stringify(['毎日ストレッチ2分']) && !a.member.message && w.confirms.some((m) => /確かめていない札 1 枚/.test(m)), a && JSON.stringify([a.member, w.confirms]));
  ok('F7-7 ★未確認の種目のメモ・セットのメモは noteOk:false', setOf(a, 'スクワット').noteOk === false && itOf(a, 'スクワット').noteOk === false && itOf(a, 'スクワット').note === '膝を外に');
}
{
  //   確認で「いいえ」＝何も変えない
  const { w, sent } = boot({ sessions: [], hv: true, ai: true, draft: ADRAFT() });
  w.confirm = (m) => { w.confirms.push(String(m)); return false; };
  await openRecord(w);
  await viaAi2(w);
  btn(R(w), '保存する').click(); await nav();
  ok('F7-8 ★確認でやめたら送らない・箱は残る', !lastAdd(sent) && binTexts(w, 'member').length === 1 && (draftOf(w).bins.memo || []).length > 0);
}
{
  //   触らずに保存：お客様へ・次回までにの未確認の札は1つも送らない（I106 ②）
  const { w, sent } = boot({ sessions: [], hv: true, ai: true, draft: ADRAFT() });
  await openRecord(w);
  await viaAi2(w);
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F7-9 ★触らなければお客様へ・次回までには送らない（member なし）・確認で2枚と数える', !!a && !('member' in a) && w.confirms.some((m) => /確かめていない札 2 枚/.test(m)), a && JSON.stringify([a.member, w.confirms]));
}
// ---- F10 設計104 改訂1：AI も確認の画面を出さない（推測・根拠なし・一覧に無い名前＝確かめていない種目・体のことの種目名＝注意すること） ----
for (const [label, dr, chk] of [
  ['推測の数字', ADRAFT({ exercises: [{ name: 'スクワット', heard: 'スクワット', note: '', sets: [{ status: 'inferred', w: 40, r: 10, bw: false, evidence: 'たぶん40', unsure: '', note: '' }] }] }), (d) => d.items[0].exercise === 'スクワット' && d.items[0].nn === 1 && d.items[0].sets[0].w === '40'],
  ['根拠なしの数字', ADRAFT({ exercises: [{ name: 'スクワット', heard: 'スクワット', note: '', sets: [{ status: 'nobasis', w: 40, r: 10, bw: false, evidence: '', unsure: '', note: '' }] }] }), (d) => d.items[0].nn === 1],
  ['一覧に無い名前', ADRAFT({ exercises: [{ name: 'カエルスクワット', heard: 'カエル', note: '', sets: [{ status: 'match', w: 0, r: 10, bw: true, evidence: 'カエル10回', unsure: '', note: '' }] }] }), (d) => d.items[0].exercise === 'カエルスクワット' && d.items[0].nn === 1 && !d.items[0].regPart],
  ['種目名に体のこと', ADRAFT({ exercises: [{ name: '腰痛体操', heard: '腰痛体操', note: '', sets: [] }] }), (d, w) => !d.items.length && binTexts(w, 'health').includes('腰痛体操')],
  ['関門②：捨てるの札だけ（名前の無い種目）', ADRAFT({ summary: [], coaching: [], caution: [], member_message: '', member_todo: [], exercises: [{ name: '', heard: '', note: '聞き取れない部分', sets: [] }] }), (d, w) => !d.items.length && binTexts(w, 'drop').includes('聞き取れない部分')],
  ['モビリティ（数字なし）', ADRAFT({ exercises: [{ name: '胸椎モビリティ', heard: '胸椎モビリティ', note: '', sets: [] }] }), (d) => d.items[0].exercise === 'コンディショニング' && !d.items[0].nn && d.items[0].note === '胸椎モビリティ'],
]) {
  const { w } = boot({ sessions: [], hv: true, ai: true, draft: dr });
  await openRecord(w);
  await viaAi2(w);
  const d = draftOf(w) || { items: [] };
  ok('F10 ★' + label + '：確認の画面を出さず記録の画面へ', !R(w).querySelector('.k-rvput') && !R(w).querySelector('.k-impcard') && chk(d, w), JSON.stringify(d.items));
}
// ---- F11 設計104 改訂1：オーナーのメモと同じ型（架空）＝カードを1枚も出さない ----
const OWNER_MEMO = '12/13(土)\n胸椎モビリティ\nベアクロール\n15×2\nワイドスクワット\n40×10\nペアでスクワット練習\n膝が痛いと話した\nフォームよかった';
{
  const { w, sent } = boot({ sessions: [], hv: true });
  await openRecord(w);
  await readMemo(w, OWNER_MEMO);
  const d = draftOf(w) || { items: [] };
  const names = d.items.map((i) => i.exercise);
  ok('F11-1 ★カードを1枚も出さず記録の画面に入る', !R(w).querySelector('.k-impcard') && /記録/.test(R(w).textContent) && d.items.length >= 4, JSON.stringify(names));
  ok('F11-2 ★モビリティの行＝コンディショニング・元の言葉は種目のメモ（未確認の札）', d.items[0].exercise === 'コンディショニング' && d.items[0].fr[0].t === '胸椎モビリティ' && d.items[0].fr[0].nq === 1 && !d.items[0].nn, JSON.stringify(d.items[0]));
  const tf = d.items.find((i) => i.exercise === 'ベアクロール');
  ok('F11-3 ★一覧に無い名前＝新しい種目・下の数字はそのセット・確かめていない（nn）', !!tf && tf.nn === 1 && tf.sets.length === 1 && tf.sets[0].w === '15' && tf.sets[0].r === '2', JSON.stringify(tf));
  const ws = d.items.find((i) => i.exercise === 'ワイドスクワット');
  ok('F11-4 ★ワイドスクワットは一覧の種目（確かめ不要・部位は脚・尻）', !!ws && !ws.nn && ws.sets[0].w === '40' && w.KarteUI.exPartKey('ワイドスクワット', {}) === 'legs', JSON.stringify(ws));
  const sq = d.items.find((i) => i.exercise === 'スクワット');
  ok('F11-5 ★行の途中の一覧の種目名（r3）＝種目「スクワット」＋元の文を種目のメモ', !!sq && sq.fr && sq.fr[0].t === 'ペアでスクワット練習' && !sq.nn, JSON.stringify(sq));
  ok('F11-6 文の行は社内メモ・体のことは注意すること', binTexts(w, 'memo').includes('フォームよかった') && binTexts(w, 'health').includes('膝が痛いと話した'), JSON.stringify([binTexts(w, 'memo'), binTexts(w, 'health')]));
  const dots = [...R(w).querySelectorAll('.k-hvex')].filter((b) => b.querySelector('.k-nndot')).map((b) => b.querySelector('.k-hvname').textContent);
  ok('F11-7 ★橙の点は確かめていない種目だけ', JSON.stringify(dots) === JSON.stringify(['ベアクロール']), JSON.stringify(dots));
  //   ⋮ に「共有の一覧に登録」（一覧に無い名前だけ）・押すと登録の欄（部位は名前から推定）
  const blk = (n) => [...R(w).querySelectorAll('.k-hvex')].find((b) => b.querySelector('.k-hvname').textContent === n);
  blk('ワイドスクワット').querySelector('.k-hvmore').click(); await settle();
  ok('F11-8 一覧の種目の ⋮ には登録が無い', !R(w).querySelector('.k-hvmenu .k-hvreg'));
  R(w).querySelector('.k-sheetx').click(); await settle();
  blk('ベアクロール').querySelector('.k-hvmore').click(); await settle();
  R(w).querySelector('.k-hvmenu .k-hvreg').click(); await settle();
  const rc = blk('ベアクロール').querySelector('.k-exunreg');
  ok('F11-9 ★⋮ から登録の欄（推定の部位が選ばれている・押すまで送らない）', !!rc && !!rc.querySelector('.k-pill.on[data-part="' + w.KarteUI.exPartKey('ベアクロール', {}) + '"]') && !sent.some((b) => b.action === 'k_saveExercise'), rc && rc.outerHTML.slice(0, 200));
}
// ---- F16 名前をタップで書き換え（候補を押す・Enter）・滑らせて消す・保存の確認と中身 ----
{
  const { w, sent } = boot({ sessions: [], hv: true });
  await openRecord(w);
  await readMemo(w, OWNER_MEMO);
  const blk = (n) => [...R(w).querySelectorAll('.k-hvex')].find((b) => b.querySelector('.k-hvname, .k-nmin') && ((b.querySelector('.k-hvname') || {}).textContent === n));
  blk('ベアクロール').querySelector('button.k-nmtap').click(); await settle();
  const inp = R(w).querySelector('input.k-nmin');
  ok('F16-1 ★タップでその場の入力欄（今の名前・focus）', !!inp && inp.value === 'ベアクロール' && w.document.activeElement === inp);
  inp.value = 'くらん'; inp.dispatchEvent(new w.Event('input'));
  const cands = [...R(w).querySelectorAll('.k-nmcands button.k-nmcand')].map((b) => b.textContent);
  ok('F16-2 ★候補は入力の下に縦1列（ひらがなでも一覧の名前）', cands.includes('クランチ'), JSON.stringify(cands));
  [...R(w).querySelectorAll('button.k-nmcand')].find((b) => b.textContent === 'クランチ').click(); await settle();
  const fp = itemOf(w, 'クランチ');
  ok('F16-3 ★候補を押すと名前が替わり、確かめていない印が外れる（セットは残る）', !!fp && !fp.nn && fp.sets[0].r === '2' && !itemOf(w, 'ベアクロール') && !R(w).querySelector('.k-nndot'), JSON.stringify(fp));
  blk('ワイドスクワット').querySelector('button.k-nmtap').click(); await settle();
  const i2 = R(w).querySelector('input.k-nmin'); i2.value = 'ワイドスタンススクワット'; i2.dispatchEvent(new w.Event('input'));
  i2.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await settle();
  ok('F16-4 ★打って Enter で確定（一覧に無い新しい名前でもよい）', !!itemOf(w, 'ワイドスタンススクワット') && !itemOf(w, 'ワイドスクワット'));
  blk('ワイドスタンススクワット').querySelector('button.k-nmtap').click(); await settle();
  const i3 = R(w).querySelector('input.k-nmin'); i3.value = '膝痛対策'; i3.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await settle();
  ok('F16-5 ★体のことの言葉は種目名にしない（知らせて元のまま）', !itemOf(w, '膝痛対策') && w.alerts.some((m) => /体のこと/.test(m)));
  i3.value = '見本様'; i3.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await settle();
  ok('F16-5b ★関門②：名前らしい印は種目名にしない（知らせて元のまま）', !itemOf(w, '見本様') && w.alerts.some((m) => /名前らしい/.test(m)));
  i3.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
  const n0 = draftOf(w).items.length;
  await swipeLeft(w, blk('スクワット').querySelector('.k-hvname'), settle);
  ok('F16-6 ★要らない種目は左へ滑らせて消す（設計79）', draftOf(w).items.length === n0 - 1 && !itemOf(w, 'スクワット'));
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F16-7 ★保存の中身：直した名前・セット・コンディショニングの種目のメモ・確かめていない印は送らない', !!a && setOf(a, 'クランチ').reps === 2 && itOf(a, 'コンディショニング').note === '胸椎モビリティ' && !JSON.stringify(a).includes('"nn"') && !JSON.stringify(a).includes('膝が痛い'), a && JSON.stringify(a.items));
  ok('F16-8 確かめた後は「確かめていない種目」の確認を出さない', !w.confirms.some((m) => /確かめていない種目/.test(m)), JSON.stringify(w.confirms));
}
{
  //   確かめていない種目が残ったまま保存＝1回だけ確認・いいえなら送らない・はいなら送って印を外す
  const { w, sent } = boot({ sessions: [], hv: true });
  w.confirm = (m) => { w.confirms.push(String(m)); return !/確かめていない種目/.test(m); };
  await openRecord(w);
  await readMemo(w, OWNER_MEMO);
  btn(R(w), '保存する').click(); await nav();
  ok('F16-9 ★確かめていない種目の確認（名前を出す）・いいえなら送らない・印は残る', !lastAdd(sent) && w.confirms.some((m) => /確かめていない種目が 1 件あります（ベアクロール）/.test(m)) && itemOf(w, 'ベアクロール').nn === 1, JSON.stringify(w.confirms));
  w.confirm = (m) => { w.confirms.push(String(m)); return true; };
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F16-10 はいなら送る（その名前のまま）', !!a && !!itOf(a, 'ベアクロール'));
}
{
  //   ページの形でも橙の点（一覧のカード）・名前のタップは1枚の形だけ（ページは ⇄ で替える）
  const { w } = boot({ sessions: [], hv: false });
  await openRecord(w);
  await readMemo(w, OWNER_MEMO);
  const card = [...R(w).querySelectorAll('button.k-excard')].find((c) => c.querySelector('.k-exname').textContent === 'ベアクロール');
  ok('F16-11 ページの形：カードを出さず入る・一覧のカードに橙の点', !R(w).querySelector('.k-impcard') && !!card && !!card.querySelector('.k-nndot'));
}
// ---- F12 名前らしい印は伏せた文（I106 ④） ----
{
  const { w } = boot({ sessions: [], hv: true });
  await openRecord(w);
  await readMemo(w, 'スクワット\n40×10\n見本様 本日も来店');
  const all = R(w).textContent + (w.localStorage.getItem(DKEY) || '');
  ok('F12-1 ★氏名は札にも下書きにも出ない', !/見本様/.test(all), binTexts(w, 'drop') && binTexts(w, 'drop').join('|'));
}
// ---- F8 直す画面：数字のある種目の種目のメモ（noteAt に 1:0 が無ければ未確認）・exNoteAll:true を送る ----
{
  const S9 = () => ({ session_id: 'S1', session_date: '2026-11-20', created_at: 100, author_trainer_id: 'T1', rev: 1,
    exercises: [{ ord: 1, exercise: 'ヒップリフト', doneOnly: false, note: '取り込みの種目の文' }],
    sets: [{ session_id: 'S1', exercise: 'ヒップリフト', set_no: 1, weight_kg: 30, reps: 10, note: null, ord: 1, assist_reps: null, forced: false, drops: [] }] });
  const oneRes = () => { const x = S9(); x.noteAt = []; return { success: true, karteSchema: 33, aiDraft: false, trace: 'live', extra: x, setNoteMember: true, noteOk: true, exNote: true, exNoteAll: true }; };
  const { w, sent } = boot({ sessions: [S9()], oneRes, hv: true });
  await startEdit(w, 'S1');
  const mb = R(w).querySelector('button.k-hvmemo');
  ok('F8-1 ★✎ メモは種目のメモ・未確認の点', !!mb && mb.classList.contains('k-nq') && /ヒップリフトのメモ（未確認）/.test(mb.getAttribute('aria-label')), mb && mb.outerHTML);
  mb.click(); await settle();
  ok('F8-2 ✎ で種目のメモの欄が開く', R(w).querySelector('input.k-exnote').value === '取り込みの種目の文');
  saveBtn(w).click(); await nav();
  const e = editsSent(sent).pop();
  ok('F8-3 ★直す要求に exNoteAll:true・種目のメモ noteOk:true', !!e && e.exNoteAll === true && e.items[0].note === '取り込みの種目の文' && e.items[0].noteOk === true, e && JSON.stringify(e));
}
// ---- F9 種目のメモ（手で）：Worker が受けるとき／受けないとき ----
{
  const { w, sent } = boot({ sessions: [], hv: true });
  seed(w, [{ exercise: 'スクワット', sets: [{ w: '40', r: '10' }] }]);
  await openRecord(w);
  R(w).querySelector('button.k-hvmemo').click(); await settle();
  const i = R(w).querySelector('input.k-exnote'); i.value = '手で打った種目の文'; i.dispatchEvent(new w.Event('input'));
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F9-1 ★数字のある種目の種目のメモを送る（noteOk:true）・1セット目には入れない', !!a && itOf(a, 'スクワット').note === '手で打った種目の文' && itOf(a, 'スクワット').noteOk === true && !('note' in setOf(a, 'スクワット')), a && JSON.stringify(a.items));
  const { w: w2, sent: s2 } = boot({ sessions: [], hv: true, xall: false });
  seed(w2, [{ exercise: 'スクワット', sets: [{ w: '40', r: '10' }] }]);
  await openRecord(w2);
  R(w2).querySelector('button.k-hvmemo').click(); await settle();
  ok('F9-2 ★古い Worker（exNoteAll なし）は今どおり1セット目のメモ', !!R(w2).querySelector('input[data-memo="0:0"]') && !R(w2).querySelector('input.k-exnote'));
  const { w: w3 } = boot({ sessions: [], hv: true, xall: false });
  await openRecord(w3);
  await readMemo(w3, 'スクワット ゆっくり\n40×10');
  const d3 = draftOf(w3);
  ok('F9-3 古い Worker：読み取りの種目の文は1セット目（設計66 のまま）', !!d3 && !d3.items[0].note, JSON.stringify(d3 && d3.items));
}
// ---- F13 ページの形・iPad の2列でも壊れない ----
for (const [label, o] of [['ページ', { hv: false }], ['iPad 1枚', { hv: true, wide: true }], ['iPad ページ', { hv: false, wide: true }]]) {
  const { w, sent } = boot({ sessions: [], ...o });
  const errs = []; w.addEventListener('error', (e) => errs.push(String(e.message)));
  await openRecord(w);
  await readMemo(w, MEMO);
  if (!o.hv) await openEx(w, 'スクワット');
  const c = chip(w, 'ゆっくり下ろす');
  ok('F13-1 ' + label + '：札が出る', !!c);
  const tgt = setZone(w, 0, 1) || R(w).querySelector('.k-setsw.k-fz[data-si="1"]');
  await drag(w, c, tgt);
  const d = draftOf(w);
  ok('F13-2 ★' + label + '：同じ種目の別のセットへ動かせる', d.items[0].sets[1].note === '軽く補助・ゆっくり下ろす', JSON.stringify(d.items[0].sets));
  if (!o.hv) { w.history.back(); await nav(); }
  btn(R(w), '保存する').click(); await nav();
  ok('F13-3 ' + label + '：保存できる・例外なし', !!lastAdd(sent) && !errs.length, errs.join('|'));
}
// ---- F15 関門② 中2：設計103 の決まりを札の形（本番の既定）でも ----
{
  //   ✎ を開くと札が文の欄に戻り、確かめた（noteOk:true）・開かない札は noteOk:false
  const { w, sent } = boot({ sessions: [], hv: true, ai: true, draft: ADRAFT() });
  await openRecord(w);
  await viaAi2(w);
  const pen = R(w).querySelector('button.k-setpen');
  ok('F15-1 セットの ✎ に未確認の点', !!pen && pen.classList.contains('k-nq'));
  pen.click(); await settle();
  ok('F15-2 ★✎ を開くと札が文の欄に戻り未確認が外れる', R(w).querySelector('input[data-memo="0:0"]').value === '最後きつそう' && !draftOf(w).items[0].sets[0].fr && !draftOf(w).items[0].sets[0].nq);
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F15-3 ★開いたセットは noteOk:true・開いていない種目の札は noteOk:false・noteMember:true', !!a && setOf(a, 'スクワット').noteOk === true && itOf(a, 'スクワット').noteOk === false && a.noteMember === true, a && JSON.stringify(a));
}
{
  //   古い Worker（noteOk の印なし）：未確認の札があれば noteMember を落とす
  const { w, sent } = boot({ sessions: [], hv: true, ai: true, draft: ADRAFT(), nok: false });
  await openRecord(w);
  await viaAi2(w);
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('F15-4 ★古い Worker：未確認の札があれば noteMember なし・noteOk の鍵なし', !!a && !('noteMember' in a) && !('noteOk' in setOf(a, 'スクワット')), a && JSON.stringify(a));
}
{
  //   お客様に見えますを出していない（setNoteMember 偽）：セット・種目の札に点を出さない
  const { w } = boot({ sessions: [], hv: true, ai: true, draft: ADRAFT(), snm: false });
  await openRecord(w);
  await viaAi2(w);
  ok('F15-5 setNoteMember 偽ならセット・種目の札に点なし（お客様の箱は点あり）', !chip(w, '最後きつそう').classList.contains('k-nq') && chip(w, '毎日ストレッチ2分').classList.contains('k-nq'));
}
// ---- F14 MEMO_FUDA=off は今のカード（戻し方の1行） ----
{
  const { w } = boot({ sessions: [], hv: true, fuda: 'off' });
  await openRecord(w);
  await readMemo(w, MEMO);
  ok('F14-1 ★off では今のカードの画面・札は無い', !!R(w).querySelector('.k-impcard') && !chips(w).length);
}

console.log(`liff-karte-memo-fuda: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
