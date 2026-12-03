// トレーニングログの更新 段1（D1 捨てる・D2 直した人・D6 長押しで並べ替え・D10 題名を選んだ日に）：本番の liff/karte.js を jsdom で動かし、入口から通して値で確かめる・2026-12-03
//   実行: node worker/test/liff-karte-trlog-step1.test.js
//   ★1枚：line-booking/ops/training-log-update-and-rollout.md（会社リポジトリ）。身代わりは fetch（Worker）・LINE の SDK だけ。名前・ID はすべて架空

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
    else if (body.action === 'k_training') { r = { success: true, karteSchema: c.schema, aiDraft: false, sessions: c.sessions, best: [] }; if (c.edit !== undefined) r.trainingEdit = c.edit; }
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
function setReps(w, label, v) { const i = R(w).querySelector('input[aria-label="' + label + '"]'); i.value = v; i.dispatchEvent(new w.Event('input')); return i; }
const frozen = (w) => !!R(w).querySelector('.k-edfrozen');
const frozenText = (w) => { const f = R(w).querySelector('.k-edfrozen'); return f ? f.textContent : ''; };
function storageEvt(w, oldV, newV) { w.dispatchEvent(new w.StorageEvent('storage', { key: EKEY, oldValue: oldV, newValue: newV })); }


// ================= D2 直した人（日別の記録・トレーナー画面だけ） =================
{
  const s1 = S1(); s1.edited_by = 'T2'; s1.edited_at = Date.parse('2026-11-21T14:05:00+09:00');
  const { w } = boot({ sessions: [s1, S2(), S3()] });
  w.state._allTrainers.push({ id: 'T2', name: '二郎' });
  await openList(w); await openDay(w, 'S1');
  const eb = R(w).querySelector('.k-editedby');
  ok('D2 ★直した回は「担当 ◯◯」の下に「直した人 △△・日時」', !!eb && eb.textContent === '直した人 二郎・11/21 14:05' && eb.previousElementSibling && eb.previousElementSibling.textContent === '担当 一郎', eb && eb.outerHTML);
  await openDay(w, 'S1'); await openDay(w, 'S2');
  ok('D2 ★直していない回は「担当」だけ（直した人の行が無い）', !R(w).querySelector('.k-editedby') && R(w).textContent.includes('担当 一郎'));
}
{
  //   名簿に無い人（辞めたトレーナー等）でも空にしない
  const s1 = S1(); s1.edited_by = 'TX'; s1.edited_at = Date.parse('2026-11-21T09:00:00+09:00');
  const { w } = boot({ sessions: [s1] });
  await openList(w); await openDay(w, 'S1');
  const eb = R(w).querySelector('.k-editedby');
  ok('D2 名簿に無い人は「トレーナー」と出す（空にしない）', !!eb && eb.textContent === '直した人 トレーナー・11/21 09:00', eb && eb.textContent);
}

// ================= D1 記入中の1回分をまるごと捨てる =================
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const st = (w0, r0, done) => ({ w: String(w0), r: String(r0), done: done });
function seed(w, extra) { w.localStorage.setItem(DKEY, JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, reqId: 'kreq1', pending: null, at: Date.now(), openEi: 0,
  items: [{ exercise: 'ベンチプレス', sets: [st(50, 10, true), st(50, 8, false)] }, { exercise: 'スクワット', sets: [st(60, 8, true)] }],
  memo: '見本の社内メモ', member: { message: '見本のお客様への文', todo: ['', '', ''], tags: [] } }, extra || {}))); }
async function openRecord(w) { w.KarteUI.open('C1', NAME, 'training'); await settle(); const b0 = btn(R(w), '記録の入力（途中）を開く') || btn(R(w), '＋ 今日の記録'); if (b0 && !R(w).classList.contains('k-entry')) { b0.click(); await settle(); } }
const discard = (w) => R(w).querySelector('button.k-trdiscard');
{
  const { w, sent } = boot();
  seed(w);
  await openRecord(w);
  const b = discard(w), form = R(w).querySelector('.k-trform');
  ok('D1 前提：記録の画面に下書き（2種目・社内メモ・お客様へ）が戻っている', R(w).classList.contains('k-entry') && !!R(w).querySelector('textarea.k-memo') && R(w).querySelector('textarea.k-memo').value === '見本の社内メモ');
  ok('D1 ★捨てるボタンは記録の画面の一番下（種目の欄の帯の直前）・保存は見出しの右上（離れている）・44px', !!b && b.parentElement === form && b.nextElementSibling && b.nextElementSibling.classList.contains('k-pickbar') && !!R(w).querySelector('.k-entryhead .k-hsave') && !b.closest('.k-entryhead') && /min-height:\s*44px/.test(b.style.cssText));
  const n0 = sent.length;
  b.click(); await settle();
  ok('D1 ★確認は1回・文に「保存済みの記録は消えません」', w.confirms.length === 1 && w.confirms[0].includes('保存済みの記録は消えません'), JSON.stringify(w.confirms));
  ok('D1 ★端末の下書きが消える', w.localStorage.getItem(DKEY) === null, w.localStorage.getItem(DKEY));
  ok('D1 ★サーバーへの書き込み（削除・保存）を1件も送らない', writesSent(sent.slice(n0)).length === 0, JSON.stringify(sent.slice(n0).map((x) => x.action)));
  ok('D1 ★トレーニングの画面に戻り「＋ 今日の記録」・保存済みの日別の記録はそのまま（3回）', !R(w).classList.contains('k-entry') && !!btn(R(w), '＋ 今日の記録') && R(w).querySelectorAll('.k-dayrow').length === 3);
  btn(R(w), '＋ 今日の記録').click(); await settle();
  ok('D1 ★開き直すと空（種目0・社内メモ空・お客様へ空）', R(w).querySelectorAll('[data-ei]').length === 0 && R(w).querySelector('textarea.k-memo').value === '' && R(w).querySelector('textarea[aria-label="お客様へ"]').value === '');
}
{
  //   確認でやめる → 何も消えない
  const { w, sent } = boot();
  seed(w);
  await openRecord(w);
  w.confirm = (m) => { w.confirms.push(String(m)); return false; };
  const before = w.localStorage.getItem(DKEY);
  discard(w).click(); await settle();
  ok('D1 ★確認でやめると下書きも画面もそのまま', w.localStorage.getItem(DKEY) === before && R(w).classList.contains('k-entry') && R(w).querySelectorAll('[data-ei]').length === 2 && writesSent(sent).length === 0);
}
{
  //   ほかの画面で保存を押して結果待ち（pending）になった下書きは捨てない
  const { w, sent } = boot();
  seed(w);
  await openRecord(w);
  const D = JSON.parse(w.localStorage.getItem(DKEY)); D.pending = { payload: { customerId: 'C1', sessionDate: TODAY, items: [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 10 }] }] }, reqId: 'kreq1' };
  w.localStorage.setItem(DKEY, JSON.stringify(D));
  discard(w).click(); await settle();
  ok('D1 ★結果待ちの下書きは捨てない（送り直しの控えを残す）', !!JSON.parse(w.localStorage.getItem(DKEY) || 'null') && !!JSON.parse(w.localStorage.getItem(DKEY)).pending && w.alerts.some((m) => m.includes('捨てられません')) && writesSent(sent).length === 0, JSON.stringify(w.alerts));
}
{
  //   結果待ちの画面・直す画面には出さない
  const { w } = boot();
  seed(w, { pending: { payload: { customerId: 'C1', sessionDate: TODAY, items: [{ exercise: 'ベンチプレス', sets: [{ weight: 50, reps: 10 }] }] }, reqId: 'kreq1' } });
  await openRecord(w);
  ok('D1 結果待ちの画面に捨てるボタンは無い（今の「破棄して入れ直す」のまま）', !discard(w) && R(w).textContent.includes('前回の保存の結果を確かめられませんでした'));
  const { w: w2 } = boot();
  await startEdit(w2, 'S1');
  ok('D1 ★直す画面（保存済みの記録を直す）には捨てるボタンを出さない', R(w2).querySelector('.k-entrytitle').textContent.includes('の記録を直す') && !discard(w2));
}

// ================= D10 記録の画面の題名を選んだ日に合わせる =================
{
  const title = (w) => (R(w).querySelector('.k-entrytitle') || {}).textContent;
  const { w } = boot();
  seed(w);
  await openRecord(w);
  ok('D10 ★今日の下書き：題名は「今日の記録」', title(w) === '今日の記録', title(w));
  const di = R(w).querySelector('input.k-dateover');
  di.value = '2026-12-01'; di.dispatchEvent(new w.Event('change')); await settle();
  ok('D10 ★見出しの日付で 12/1 を選ぶと「12/1 の記録」・下書きの日付も 12/1', title(w) === '12/1 の記録' && JSON.parse(w.localStorage.getItem(DKEY)).sessionDate === '2026-12-01', title(w));
  btn(R(w), '今日にする').click(); await settle();
  ok('D10 ★「今日にする」で「今日の記録」に戻る', title(w) === '今日の記録', title(w));
  const { w: w2 } = boot();
  seed(w2, { sessionDate: '2026-11-03' });
  await openRecord(w2);
  ok('D10 ★前の日の下書きを開き直すと、その日の題名（11/3 の記録）', title(w2) === '11/3 の記録', title(w2));
  const { w: w3 } = boot();
  await startEdit(w3, 'S1');
  ok('D10 直す画面の題名は今のまま（11/20(金) の記録を直す）', title(w3) === '11/20(金) の記録を直す', title(w3));
}

console.log(`${fail ? '❌' : '✅'} トレーニングログの更新 段1（liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
