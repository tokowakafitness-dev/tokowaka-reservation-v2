// 設計105（2026-12-15 オーナー要望）：「100×0」（挙がらなかったセット）を記録の画面で読む・見せる・送る。
//   本番の liff/karte.js を jsdom で動かし、入口（記録の画面 → 音声・メモから取り込む → ルールで振り分ける → 保存）から通して送る中身を値で見る
//   実行: node worker/test/liff-karte-zero-rep.test.js
//   LZ1 読み方（M16）　LZ2 入口から保存の中身　LZ3 表示「× 0（挙がらず）」・まとめ書きに混ぜない　LZ4 今日の合計（総挙上量に入れない・セットに数える）
//   LZ5 送れないとき（古い Worker・0 に無理やり）は送らずに知らせる　LZ6 会員の画面の _mkSetLine　LZ7 自己ベストから外す
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。名前・文は架空（liff-karte-memo-fuda.test.js の身代わりを写した）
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
    if (body.action === 'k_training' && r && r.success) { if (c.snm) r.setNoteMember = true; if (c.nok) r.noteOk = true; if (c.xall) r.exNoteAll = true; if (c.zero) r.zeroRep = true; }   // 設計78・設計103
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


const T = (w) => w.KarteUI._t;
const AUTO = (w) => T(w).EXERCISE_TABLE.map((r) => r[0]);
const segS = (s) => `${s.w === '' ? '0' : s.w}×${s.r}${s.assist != null ? '+' + s.assist : ''}${s.forced ? '!' : ''}` + (s.drops || []).map((x) => '→' + x.w + '×' + x.r).join('') + (s.note ? '[' + s.note + ']' : '');
const readSets = (w, text) => { const r = T(w).parseMemo(text, TODAY, AUTO(w), []); const it = r.items[0]; return it ? it.sets.map(segS).join(' ') : '(なし:' + r.pending.length + ')'; };

// ---- LZ1 読み方 ----
{
  const { w } = boot();
  const t = (x) => readSets(w, 'ベンチプレス\n' + x);
  ok('LZ1-1 100×0＝重さ100・回数0', t('100×0') === '100×0', t('100×0'));
  ok('LZ1-2 ×0＝自重・回数0', t('×0') === '0×0', t('×0'));
  ok('LZ1-3 100×0+1＝補助1回', t('100×0+1') === '100×0+1', t('100×0+1'));
  ok('LZ1-4 +20×0＝加重20kg・0回', t('+20×0') === '20×0[加重20kg]', t('+20×0'));
  ok('LZ1-5 100×0 3セット＝3つ', t('100×0 3セット') === '100×0 100×0 100×0', t('100×0 3セット'));
  ok('LZ1-6 ★→ の前後の ×0 はドロップにしない（別のセット）', t('100×5→80×0') === '100×5 80×0' && t('100×0→90×1') === '100×0 90×1' && t('100×1→105×0') === '100×1 105×0', [t('100×5→80×0'), t('100×0→90×1')].join(' / '));
  ok('LZ1-7 ★100×0+90×1（×0 にドロップ）・100×5+90×0 は読まない', !/100×0→|90×0/.test(t('100×0+90×1') + t('100×5+90×0')), t('100×0+90×1') + ' / ' + t('100×5+90×0'));
  ok('LZ1-8 100×0(できない) は 0回として読み、無理やりの印は付けない', t('100×0(できない)') === '100×0', t('100×0(できない)'));
  ok('LZ1-9 今までの読み方は変わらない（80×10+5・85×10+5→45×10）', t('80×10+5') === '80×10+5' && t('85×10+5→45×10') === '85×10+5→45×10');
  ok('LZ1-10 N6（名前＋数字1つ）は 0 を読まない', readSets(w, 'ヒップスラスト0') !== '0×10');
}

// ---- LZ2 入口から保存の中身・LZ4 今日の合計 ----
{
  const { w, sent } = boot({ sessions: [], zero: true });
  await openRecord(w);
  await readMemo(w, 'ベンチプレス\n100×1→105×0\n100×0+1');
  const vol = R(w).querySelector('.k-sumvol'), n = R(w).querySelector('.k-sumn');
  ok('LZ4-1 ★今日の合計：総挙上量は 100（回数0を足さない）・セットは 3（回数0も1セット）', !!vol && vol.textContent.replace(/[^0-9]/g, '') === '100' && n.textContent === '3', vol && (vol.textContent + ' / ' + n.textContent));
  saveBtn(w).click(); await settle();
  const a = lastAdd(sent);
  const got = a ? JSON.stringify(a.items) : 'no save';
  ok('LZ2-1 ★保存の中身：100×1・105×0・100×0+補助1（社内メモにしない）', !!a && JSON.stringify(a.items[0].sets.map((x) => [x.weight, x.reps, x.assist == null ? null : x.assist, !!x.forced, !!x.drops])) === JSON.stringify([[100, 1, null, false, false], [105, 0, null, false, false], [100, 0, 1, false, false]]), got + ' / ' + w.alerts.join('|'));
  ok('LZ2-3 ★k_training・回数0のある k_addTraining の要求に zeroRep:true（Worker は鍵のある画面にだけ回数0を返す・受ける）', !!a && a.zeroRep === true && sent.filter((b) => b.action === 'k_training').every((b) => b.zeroRep === true));
  ok('LZ2-2 社内メモに ×0 を入れない', !!a && !/×0/.test(JSON.stringify(sent.filter((b) => b.action === 'k_addNote')) + (a.memo || '')));
}

// ---- LZ5 送れないとき ----
{
  const { w, sent } = boot({ sessions: [] });
  seed(w, [{ exercise: 'ベンチプレス', sets: [{ w: '100', r: '0' }] }]);
  await openRecord(w);
  saveBtn(w).click(); await settle();
  ok('LZ5-1 ★古い Worker（zeroRep なし）：送らずに知らせる', adds(sent).length === 0 && w.alerts.some((m) => /回数0（挙がらず）/.test(m)), w.alerts.join('|'));
  const b = boot({ sessions: [], zero: true });
  seed(b.w, [{ exercise: 'ベンチプレス', sets: [{ w: '100', r: '0', forced: true }] }]);
  await openRecord(b.w);
  saveBtn(b.w).click(); await settle();
  ok('LZ5-2 ★0 回に無理やり：送らずに知らせる（I-Z2）', adds(b.sent).length === 0 && b.w.alerts.some((m) => /無理やり・ドロップ/.test(m)), b.w.alerts.join('|'));
  ok('LZ5-3 zeroIssue：0 が無ければ空・受けるなら空', T(b.w).zeroIssue([{ exercise: 'x', sets: [{ weight: 1, reps: 1 }] }]) === '' && T(b.w).zeroIssue([{ exercise: 'x', sets: [{ weight: 1, reps: 0 }] }]) === '');
}

// ---- LZ3 表示・LZ7 自己ベスト ----
{
  const { w } = boot();
  const S = (r, extra) => Object.assign({ exercise: 'ベンチプレス', weight_kg: 100, reps: r, assist_reps: null, forced: false, drops: [] }, extra || {});
  const line = T(w).setLineOf([S(5), S(5), S(0), S(0, { weight_kg: 105 })]);
  ok('LZ3-1 ★「100kg × 0（挙がらず）」・同じ重さのまとめ書きに 0 を混ぜない', line === '100kg × 5・5・100kg × 0（挙がらず）・105kg × 0（挙がらず）', line);
  ok('LZ3-2 自重の 0 も「自重 × 0（挙がらず）」', T(w).setLineOf([S(0, { weight_kg: 0 })]) === '自重 × 0（挙がらず）');
  const st = T(w).exerciseStats([{ session_date: '2026-12-01', sets: [S(3, { weight_kg: 90 }), S(0, { weight_kg: 120 })] }], 'ベンチプレス');
  ok('LZ7-1 ★自己ベストは 90×3（120×0 は入らない）', st && st.best.w === 90 && st.best.r === 3, JSON.stringify(st && st.best));
  ok('LZ7-2 回数0だけなら自己ベストは無い（null）', T(w).exerciseStats([{ session_date: '2026-12-01', sets: [S(0)] }], 'ベンチプレス') === null);
}

// ---- LZ6 会員の画面（liff/index.html の _mkSetLine を本番の文字から取り出して走らせる） ----
{
  const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
  const grab = (name) => { const i = HTML.indexOf('  function ' + name + '('); if (i < 0) throw new Error(name); let j = HTML.indexOf('\n  }\n', i); return HTML.slice(i, j + 4); };
  const one = (name) => { const i = HTML.indexOf('  function ' + name + '('); return HTML.slice(i, HTML.indexOf('\n', i)); };
  const dict = {}; for (const m of HTML.matchAll(/mk_(fail|assist|done):'([^']*)'/g)) if (!(m[1] in dict)) dict[m[1]] = m[2];
  const code = one('_mkArr') + '\n' + one('_mkNum') + '\nfunction _mkW(w){ return w === 0 ? "自重" : w + "kg"; }\n' + grab('_mkSetLine') + '\nreturn _mkSetLine;';
  const f = new Function('t', code)((k, o) => (dict[k.replace(/^mk_/, '')] || k).replace('{n}', o && o.n));
  const a = f([{ setNo: 1, weight: 100, reps: 5 }, { setNo: 2, weight: 100, reps: 0 }]);
  const b = f([{ setNo: 1, weight: 100, reps: 5 }, { setNo: 2, weight: 100, reps: 5 }]);
  ok('LZ6-1 ★会員：「100kg×0（挙がらず）」・まとめ書きに混ぜない', a === '100kg×5・100kg×0（挙がらず）', a);
  ok('LZ6-2 会員：0 が無ければ今どおりのまとめ書き', b === '100kg × 5・5', b);
  ok('LZ6-3 4言語に mk_fail がある', (HTML.match(/mk_fail:'/g) || []).length === 4);
}

console.log(`liff-karte-zero-rep: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
