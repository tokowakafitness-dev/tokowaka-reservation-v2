// トレーニングログの更新 段2（設計78：セットのメモに「お客様に見えます」・noteMember・✓ をやめた保存）：本番の liff/karte.js を jsdom で動かし、入口から通して値で確かめる・2026-12-03
//   実行: node worker/test/liff-karte-trlog-step2.test.js
//   ★1枚：line-booking/ops/training-log-update-and-rollout.md（会社リポジトリ）。身代わりは fetch（Worker）・LINE の SDK だけ。名前・ID はすべて架空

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
    else if (body.action === 'k_training') { r = { success: true, karteSchema: c.schema, aiDraft: false, sessions: c.sessions, best: [], exNote: c.schema >= 33 }; if (c.edit !== undefined) r.trainingEdit = c.edit; if (c.snm !== undefined) r.setNoteMember = c.snm; }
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
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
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


// ================= N1 お客様に見えるとき：「お客様に見えます」＋?・保存に noteMember =================
async function openHip(w) {
  const b = [...R(w).querySelectorAll('button.k-excard')].find((c) => c.querySelector('.k-exname').textContent === 'ヒップリフト');   // 設計81：1つ目のヒップリフトのページ
  if (b) { b.click(); await settle(); }
}
for (const snm of [true, false, undefined]) {
  const { w, sent } = boot({ snm });
  await startEdit(w, 'S1');
  await openHip(w);
  //   設計93：セットのメモは ✎ の中（書いてあれば点）。「お客様に見えます」の印も ✎ の中＝閉じている間は出さない
  ok('N1-0 ★設計93：✎ を押すまでメモの欄・「お客様に見えます」は出さない（' + snm + '）', !R(w).querySelector('input[aria-label="1セット目のメモ（200字まで）"]') && !R(w).querySelector('.k-expage .k-notevis'));
  { const p0 = R(w).querySelector('.k-expage button[aria-label^="1セット目のメモ"]'); if (p0) { p0.click(); await settle(); } }
  const vis = [...R(w).querySelectorAll('.k-notevis')];
  const memo = R(w).querySelector('input[aria-label="1セット目のメモ（200字まで）"]');
  const box = memo && memo.parentNode;
  if (snm === true) {
    ok('N1-1 ★setNoteMember が真：セットのメモの欄の下に「お客様に見えます」', !!box && !!box.querySelector('.k-notevis') && box.querySelector('.k-notevis').textContent === 'お客様に見えます', box && box.textContent.slice(0, 200));
    const q = box && box.querySelector('.k-notehelp button.k-q');
    if (q) q.click();
    const help = box && box.querySelector('.k-notehelp .k-qbody');
    ok('N1-2 ★案内は「?」の中：社内メモへ・痛み・診断・服薬は「注意すること」へ（欄の下に説明文を並べない）', !!help && help.textContent.includes('社内メモ') && help.textContent.includes('注意すること') && help.textContent.includes('お客様に見えます')
       && !box.textContent.replace(help.textContent, '').includes('痛み'), box && box.textContent);
  } else {
    //   2026-12-04d 案A：健康の1行は欄の下でなく placeholder に（I55）
    ok('N1-3 ★setNoteMember が偽・無い（' + snm + '）：「お客様に見えます」を出さない・健康の注意は placeholder', vis.length === 0 && !!box && !box.textContent.includes('痛み') && memo.getAttribute('placeholder') === 'メモ（痛み・服薬は「注意すること」へ）', box && box.textContent);
  }
  //   直して保存
  const wi = R(w).querySelector('input[aria-label="1セット目の重量"]');
  wi.value = '33'; wi.dispatchEvent(new w.Event('input')); await settle();
  saveBtn(w).click(); await settle();
  const e = editsSent(sent).pop();
  ok('N1-4 ★noteMember は「お客様に見えます」を出していたときだけ送る（' + snm + '）', !!e && (snm === true ? e.noteMember === true : !('noteMember' in e)), JSON.stringify(e).slice(0, 200));
}

// ================= N2 今日の記録（k_addTraining）：noteMember・空の行・重さの空 =================
async function newEntry(w) {
  await openList(w);
  const go = btn(R(w), '今日の記録を入れる') || btn(R(w), '記録を入れる') || R(w).querySelector('.k-trnew');
  return go;
}
{
  //   buildPayload を直接見る：画面の下書きを作って保存し、送った中身で確かめる
  for (const snm of [true, false]) {
    const { w, sent } = boot({ snm, sessions: [] });
    w.localStorage.setItem(DKEY, JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', pending: null, at: Date.now(), sessionDate: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10),
      items: [
        { exercise: 'ディップス', sets: [{ w: '', r: '10' }, { w: '', r: '', note: '' }] },           // 重さの空＝自重で保存・何も無い行は送らない
        { exercise: 'プランク', sets: [{ w: '', r: '', note: '60秒' }, { w: '', r: '', note: '60秒' }] },   // 回数の無い種目＝実施・メモはつなぐ（同じ文は1回）
        { exercise: 'スクワット', sets: [{ w: '60', r: '10', note: 'しゃがみ深く' }, { w: '70', r: '' }] },   // 回数が空で重さだけ＝送らず数える
        { exercise: '', sets: [{ w: '10', r: '10' }] }],                                                  // 種目名が空＝送らない
      memo: '', member: null, reqId: 'r-1' }));
    w.KarteUI.open('C1', NAME, 'training'); await settle();
    const sb = saveBtn(w);
    if (sb) { sb.click(); await settle(); }
    const a = sent.filter((b) => b.action === 'k_addTraining').pop();
    if (snm) {
      ok('N2-1 ★種目名のある3種目を送る（名前の空は送らない）', !!a && a.items.length === 3 && a.items.map((x) => x.exercise).join(',') === 'ディップス,プランク,スクワット', JSON.stringify(a && a.items));
      ok('N2-2 ★重さの空のセットは自重 0 で保存・何も入っていない行は送らない', !!a && JSON.stringify(a.items[0].sets) === JSON.stringify([{ weight: 0, reps: 10 }]), JSON.stringify(a && a.items[0]));
      ok('N2-3 ★回数の無い種目は実施（doneOnly）・メモは同じ文を1回', !!a && a.items[1].doneOnly === true && a.items[1].sets.length === 0 && a.items[1].note === '60秒', JSON.stringify(a && a.items[1]));
      ok('N2-4 ★回数の空のセットは送らない・送るセットのメモは付く', !!a && JSON.stringify(a.items[2].sets) === JSON.stringify([{ weight: 60, reps: 10, note: 'しゃがみ深く' }]), JSON.stringify(a && a.items[2]));
      ok('N2-5 ★回数の空で重さのあるセットは「記録されない入力が 1 件」と確かめる', w.confirms.some((m) => m.includes('記録されない入力が 1 件')), JSON.stringify(w.confirms));
    }
    ok('N2-6 ★k_addTraining の noteMember は真のときだけ（' + snm + '）', !!a && (snm ? a.noteMember === true : !('noteMember' in a)), JSON.stringify(a).slice(0, 160));
  }
}

console.log(`liff-karte-trlog-step2: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
