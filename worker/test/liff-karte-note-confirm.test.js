// 読んで確かめた文だけをお客様に（設計103・2026-12-12 オーナー決定）：本番の liff/karte.js を jsdom で動かし、入口から通して値で確かめる
//   実行: node worker/test/liff-karte-note-confirm.test.js
//   ★守ること：読み取る・AI で入った文は「未確認」＝✎ に印（お客様に見えますの間だけ）・保存で noteOk:false／✎ を開いたら印が消え noteOk:true／
//     手で打った文は noteOk:true／古い Worker（noteOk の印なし）に未確認の文を送るときは noteMember を落とす／
//     直す画面は noteAt に無い文に印・✎ を開くだけで送る（変更なしで閉じない）
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。名前・ID はすべて架空（liff-karte-doneonly-note.test.js の身代わりを写した）
// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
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
  w.cfg = Object.assign({ sessions: [S1(), S2(), S3()], edit: true, schema: 33, editRes: 'ok', hang: false, exNote: true, ai: false, draft: null, snm: true, nok: true }, o);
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
    if (body.action === 'k_training' && r && r.success) { if (c.snm) r.setNoteMember = true; if (c.nok) r.noteOk = true; }   // 設計78・設計103
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_MEMO_FUDA = o.fuda || 'off';   // 設計104：この検査は札を使わない形の設計103 を守る（札の形は liff-karte-memo-fuda.test.js）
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

for (const hv of [false, true]) {
  const L = hv ? '［1枚］' : '［ページ］';
  // ---- N1 AI で入った文：未確認の印・保存で noteOk:false・noteMember は送る ----
  {
    const { w, sent } = boot({ sessions: [], ai: true, draft: NDRAFT(), hv });
    await openRecord(w);
    await viaAi(w);
    const sq = itemOf(w, 'スクワット'), pl = itemOf(w, 'プランク');
    ok(`N1-1${L} ★AI の文は下書きで未確認（セット・種目）`, sq.sets[0].note === 'AIの種目の文' && sq.sets[0].nq === 1 && pl.note === 'AIの実施の文' && pl.nq === 1, JSON.stringify([sq, pl]));
    await openEx(w, 'スクワット');
    const pen = pens(w)[0];
    ok(`N1-2${L} ★セットの ✎ に印（k-nq）・aria-label に未確認・説明の文は無い`, !!pen && pen.classList.contains('k-nq') && /未確認/.test(pen.getAttribute('aria-label')) && !/未確認/.test(R(w).textContent));
    await openEx(w, 'プランク');
    ok(`N1-3${L} ★未確認の種目のメモは欄を自動で開かない・✎ に印`, !R(w).querySelector('input.k-exnote') && exBtn(w) && exBtn(w).classList.contains('k-nq'));
    btn(R(w), '保存する').click(); await nav();
    const a = lastAdd(sent);
    ok(`N1-4${L} ★保存：セット・種目とも noteOk:false・noteMember:true`, !!a && setOf(a, 'スクワット').noteOk === false && itOf(a, 'プランク').noteOk === false && a.noteMember === true, a && JSON.stringify(a));
  }
  // ---- N2 ✎ を開いたら印が消え noteOk:true ----
  {
    const { w, sent } = boot({ sessions: [], ai: true, draft: NDRAFT(), hv });
    await openRecord(w);
    await viaAi(w);
    await openEx(w, 'スクワット');
    pens(w)[0].click(); await settle();
    ok(`N2-1${L} ★セットの ✎ を開くと印が消え、欄に文が出る`, !pens(w)[0].classList.contains('k-nq') && !itemOf(w, 'スクワット').sets[0].nq && R(w).querySelector('input[data-memo="0:0"]').value === 'AIの種目の文');
    await openEx(w, 'プランク');
    exBtn(w).click(); await settle();
    ok(`N2-2${L} ★種目の ✎ を押すと欄が開き印が消える`, !!R(w).querySelector('input.k-exnote') && R(w).querySelector('input.k-exnote').value === 'AIの実施の文' && !itemOf(w, 'プランク').nq && !exBtn(w).classList.contains('k-nq'));
    btn(R(w), '保存する').click(); await nav();
    const a = lastAdd(sent);
    ok(`N2-3${L} ★保存：noteOk:true`, !!a && setOf(a, 'スクワット').noteOk === true && itOf(a, 'プランク').noteOk === true, a && JSON.stringify(a.items));
  }
}
// ---- N3 手で打った文は noteOk:true（印は出ない） ----
{
  const { w, sent } = boot({ sessions: [] });
  seed(w, [{ exercise: 'スクワット', sets: [{ w: '40', r: '10' }] }]);
  await openRecord(w);
  await openEx(w, 'スクワット');
  pens(w)[0].click(); await settle();
  const mi = R(w).querySelector('input[data-memo="0:0"]'); mi.value = '手で打った文'; mi.dispatchEvent(new w.Event('input'));
  ok('N3-1 印は無い', !pens(w)[0].classList.contains('k-nq'));
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('N3-2 ★手で打った文は noteOk:true・noteMember:true', !!a && setOf(a, 'スクワット').noteOk === true && a.noteMember === true, a && JSON.stringify(a));
}
// ---- N4 古い Worker（noteOk の印なし）：未確認の文があれば noteMember を落とし、noteOk も送らない ----
{
  const { w, sent } = boot({ sessions: [], ai: true, draft: NDRAFT(), nok: false });
  await openRecord(w);
  await viaAi(w);
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('N4-1 ★古い Worker：noteMember なし・noteOk の鍵なし（Worker は時刻を作らない＝出ない側）', !!a && !('noteMember' in a) && !('noteOk' in setOf(a, 'スクワット')) && !('noteOk' in itOf(a, 'プランク')), a && JSON.stringify(a));
  const { w: w2, sent: s2 } = boot({ sessions: [], nok: false });
  seed(w2, [{ exercise: 'スクワット', sets: [{ w: '40', r: '10', note: '手で打った文' }] }]);
  await openRecord(w2);
  btn(R(w2), '保存する').click(); await nav();
  const a2 = lastAdd(s2);
  ok('N4-2 古い Worker でも未確認の文が無ければ今どおり noteMember を送る', !!a2 && a2.noteMember === true && !('noteOk' in setOf(a2, 'スクワット')));
}
// ---- N5 お客様に見えますを出していない（setNoteMember 偽）：印は出さない・未確認は noteOk:false のまま ----
{
  const { w, sent } = boot({ sessions: [], ai: true, draft: NDRAFT(), snm: false });
  await openRecord(w);
  await viaAi(w);
  await openEx(w, 'スクワット');
  ok('N5-1 印は出さない', !R(w).querySelector('.k-nq'));
  await openEx(w, 'プランク');
  ok('N5-2 種目のメモの欄は今どおり開いている（設計67）', !!R(w).querySelector('input.k-exnote'));
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('N5-3 noteOk:false・noteMember なし', !!a && setOf(a, 'スクワット').noteOk === false && !('noteMember' in a));
}
// ---- N6 読み取る（決まった規則）で入った文も未確認 ----
{
  const { w, sent } = boot({ sessions: [] });
  await openRecord(w);
  R(w).querySelector('.k-start button.k-impgo').click(); await settle();
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]'); ta.value = 'スクワット\n40×10(ゆっくり下ろす)'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(w), 'ルールで振り分ける').click(); await settle();
  const pc = [...R(w).querySelectorAll('.k-impcard')].find((c) => c.dataset.kind === 'paren');
  if (pc) { btn(pc, '括弧の中をセットのメモに入れてセットにする').click(); await settle(); }
  { const g = btn(R(w), '記録の画面に入れる'); if (g) { g.click(); await nav(); } }
  const sq = itemOf(w, 'スクワット');
  ok('N6-1 ★読み取った文は未確認', !!sq && sq.sets.some((x) => x.note && x.nq === 1), JSON.stringify(draftOf(w)));
  btn(R(w), '保存する').click(); await nav();
  const a = lastAdd(sent);
  ok('N6-2 ★保存で noteOk:false', !!a && setOf(a, 'スクワット').noteOk === false, a && JSON.stringify(a.items));
}
// ---- N7 直す画面：noteAt に無い文に印・✎ を開くだけで送る（noteOk:true）／noteAt にある文は印なし ----
{
  const S9 = () => ({ session_id: 'S1', session_date: '2026-11-20', created_at: 100, author_trainer_id: 'T1', rev: 1,
    exercises: [{ ord: 1, exercise: '腸腰筋ストレッチ', doneOnly: true, note: '取り込みの種目の文' }, { ord: 2, exercise: 'ヒップリフト', doneOnly: false }],
    sets: [
      { session_id: 'S1', exercise: 'ヒップリフト', set_no: 1, weight_kg: 30, reps: 10, note: '取り込みの文', ord: 2, assist_reps: null, forced: false, drops: [] },
      { session_id: 'S1', exercise: 'ヒップリフト', set_no: 2, weight_kg: 30, reps: 8, note: '出ている文', ord: 2, assist_reps: null, forced: false, drops: [] }] });
  const oneRes = (body) => { const x = S9(); x.noteAt = ['2:2']; return { success: true, karteSchema: 33, aiDraft: false, trace: 'live', extra: x, setNoteMember: true, noteOk: true }; };
  const { w, sent } = boot({ sessions: [S9()], oneRes });
  await startEdit(w, 'S1');
  await openEx(w, 'ヒップリフト');
  const p = pens(w);
  ok('N7-1 ★noteAt に無い文の ✎ に印・ある文には無い', p.length === 2 && p[0].classList.contains('k-nq') && !p[1].classList.contains('k-nq'));
  saveBtn(w).click(); await nav();
  ok('N7-2 何も開かずに保存＝変更なし（送らない）', editsSent(sent).length === 0);
  const { w: w2, sent: s2 } = boot({ sessions: [S9()], oneRes });
  await startEdit(w2, 'S1');
  await openEx(w2, 'ヒップリフト');
  pens(w2)[0].click(); await settle();
  saveBtn(w2).click(); await nav();
  const e = editsSent(s2).pop();
  const hs = e && e.items.find((x) => x.exercise === 'ヒップリフト'), st = e && e.items.find((x) => x.exercise === '腸腰筋ストレッチ');
  ok('N7-3 ★✎ を開くだけで送る：開いた文 true・出ている文 true・開いていない種目の文 false', !!e && hs.sets[0].noteOk === true && hs.sets[1].noteOk === true && st.noteOk === false && e.noteMember === true, e && JSON.stringify(e.items));
}

console.log(`liff-karte-note-confirm: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
