// トレーニングログの更新 段1（D1 捨てる・D2 記録者・D6 長押しで並べ替え（≡ は外す）・D10 題名を選んだ日に）：本番の liff/karte.js を jsdom で動かし、入口から通して値で確かめる・2026-12-03
//   実行: node worker/test/liff-karte-trlog-step1.test.js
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
const discard = (w) => R(w).querySelector('button.k-trdiscard');
{
  const { w, sent } = boot();
  seed(w);
  await openRecord(w);
  const b = discard(w), form = R(w).querySelector('.k-trform');
  ok('D1 前提：記録の画面に下書き（2種目・社内メモ・お客様へ）が戻っている', R(w).classList.contains('k-entry') && !!R(w).querySelector('textarea.k-memo') && R(w).querySelector('textarea.k-memo').value === '見本の社内メモ');
  ok('D1 ★捨てるボタンは記録の画面の一番下（設計80：下の帯はやめた＝フォームの最後の要素）・保存は見出しの右上（離れている）・44px', !!b && b.parentElement === form && form.lastElementChild === b && !!R(w).querySelector('.k-entryhead .k-hsave') && !b.closest('.k-entryhead') && /min-height:\s*44px/.test(b.style.cssText));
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
  ok('D1 ★結果待ちの下書きは捨てない（送り直しの控えを残す）', !!JSON.parse(w.localStorage.getItem(DKEY) || 'null') && !!JSON.parse(w.localStorage.getItem(DKEY)).pending && w.alerts.some((m) => m.includes('破棄できません')) && writesSent(sent).length === 0, JSON.stringify(w.alerts));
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

// ================= D6 種目の行を長押しすると浮いて指で動かせる =================
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LP_WAIT = 520;   // 本番の LP_MS（450ms）より少し長く
const pev = (w, el0, type, y, x) => { const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientY: y, clientX: x || 20, button: 0 }); Object.defineProperty(ev, 'pointerId', { value: 3 }); el0.dispatchEvent(ev); return ev; };
const ITEMS3 = () => [{ exercise: 'ベンチプレス', sets: [st(50, 10, true)] }, { exercise: 'スクワット', sets: [st(60, 8, true)] }, { exercise: 'レッグプレス', sets: [st(100, 12, true)] }];
const order = (w) => JSON.parse(w.localStorage.getItem(DKEY)).items.map((x) => x.exercise);
function stubRows(w) { [...R(w).querySelectorAll('[data-ei]')].forEach((r) => { const i = Number(r.getAttribute('data-ei')); r.getBoundingClientRect = () => ({ top: i * 60, bottom: i * 60 + 50, height: 50, left: 0, right: 300, width: 300 }); }); }
const rowOf = (w, i) => R(w).querySelector('[data-ei="' + i + '"]');
const nameIn = (w, i) => rowOf(w, i).querySelector('.k-exname');
const lifted = (row) => row.style.zIndex === '5' && /rgba/.test(row.style.boxShadow);
async function openLP(w, extra) { seed(w, Object.assign({ items: ITEMS3(), openEi: 0, memo: '', member: null }, extra || {})); await openRecord(w); stubRows(w); }
{
  //   長押し（動かさない）→ 浮く → 指で下へ → 離すと順が変わる・離した後の click で開閉しない
  const { w } = boot();
  await openLP(w);
  ok('D6 ★記録の画面に ≡ つまみが無い（0）・行に長押しの印（3）', R(w).querySelectorAll('.k-grip').length === 0 && R(w).querySelectorAll('.k-lprow').length === 3);
  ok('D6 ★≡ が無いので「上へ／下へ」も出ていない', !R(w).querySelector('.k-gripud'));
  const nm = nameIn(w, 1), row = rowOf(w, 1);
  pev(w, nm, 'pointerdown', 80);
  await wait(200);
  ok('D6 押して 0.2 秒では浮かない', !lifted(row));
  await wait(LP_WAIT - 200);
  ok('D6 ★動かさずに押し続けると浮く', lifted(row), row.style.cssText);
  const tmv = new w.Event('touchmove', { bubbles: true, cancelable: true }); nm.dispatchEvent(tmv);
  ok('D6 ★浮いている間はページの縦の動き（touchmove）を止める＝指に付いて動く', tmv.defaultPrevented === true);
  pev(w, nm, 'pointermove', 170); pev(w, nm, 'pointerup', 170);
  //   離した直後の click は、指の下にある行（描き直した後の要素）に届く
  nameIn(w, 1).closest('button').click(); await settle();
  ok('D6 ★離すと順が変わる（スクワットを一番下へ）', JSON.stringify(order(w)) === '["ベンチプレス","レッグプレス","スクワット"]', JSON.stringify(order(w)));
  ok('D6 ★離した直後の click で種目のページを開かない（一覧のまま・設計81）', JSON.parse(w.localStorage.getItem(DKEY)).openEi === -1 && !R(w).querySelector('.k-trform.k-pgmode'), String(JSON.parse(w.localStorage.getItem(DKEY)).openEi));
  await wait(400);
  const t2 = new w.Event('touchmove', { bubbles: true, cancelable: true }); R(w).dispatchEvent(t2);
  ok('D6 ★離した後は touchmove を止めない（スクロールを戻す）', t2.defaultPrevented === false);
  nameIn(w, 2).closest('button').click(); await settle();
  ok('D6 離した後の次の軽く押す（開く）は効く', JSON.parse(w.localStorage.getItem(DKEY)).openEi === 2);
}
{
  //   押している間に縦に動いた＝スクロール：浮かない・順も変わらない・touchmove を止めない
  const { w } = boot();
  await openLP(w);
  const nm = nameIn(w, 1), row = rowOf(w, 1);
  const d0 = pev(w, nm, 'pointerdown', 80);
  ok('D6 ★長押しの待ちでは pointerdown を止めない（そのまま縦に動かせばスクロール）', d0.defaultPrevented === false);
  const t0 = new w.Event('touchmove', { bubbles: true, cancelable: true }); nm.dispatchEvent(t0);
  pev(w, nm, 'pointermove', 95);
  await wait(LP_WAIT);
  const lf = lifted(row);
  pev(w, nm, 'pointerup', 95);
  ok('D6 ★押している間に 8px より縦に動いた（スクロール）＝浮かない・順は変わらない・touchmove を止めない', !lf && JSON.stringify(order(w)) === '["ベンチプレス","スクワット","レッグプレス"]' && t0.defaultPrevented === false);
}
{
  //   画面が動いた（慣性のスクロール）＝浮かない
  const { w } = boot();
  await openLP(w);
  const nm = nameIn(w, 1), row = rowOf(w, 1);
  pev(w, nm, 'pointerdown', 80);
  R(w).scrollTop = 40; R(w).dispatchEvent(new w.Event('scroll'));
  await wait(LP_WAIT);
  ok('D6 ★押している間に画面がスクロールしたら浮かない', !lifted(row));
  pev(w, nm, 'pointerup', 80);
}
{
  //   軽く押す（0.45 秒より前に離す）は今までどおり開く
  const { w } = boot();
  await openLP(w);
  const nm = nameIn(w, 2), row = rowOf(w, 2);
  pev(w, nm, 'pointerdown', 140); await wait(100); pev(w, nm, 'pointerup', 140);
  await wait(LP_WAIT);
  const lf2 = lifted(row) || !!R(w).querySelector('[data-ei][style*="z-index"]');
  nm.closest('button').click(); await settle();
  ok('D6 ★軽く押す：浮かない・押した種目が開く（今までどおり）', !lf2 && JSON.parse(w.localStorage.getItem(DKEY)).openEi === 2);
}
{
  //   入力欄・ボタンの上では長押しを始めない（設計81：入力欄・ボタンは種目のページにある＝ページでは並べ替えない）
  const { w } = boot();
  await openLP(w);
  R(w).querySelector('button.k-excard').click(); await settle();
  const blk = R(w).querySelector('.k-expage');
  const inp = blk.querySelector('input[aria-label="1セット目の重量"]');
  const cases = [['重量の入力欄', inp], ['⇄（ボタン）', blk.querySelector('button.k-swbtn')], ['回数の入力欄', blk.querySelector('input[aria-label="1セット目の回数"]')], ['＋ セット', blk.querySelector('button.k-addset')], ['セットの行の番号', blk.querySelector('.k-setno')]];
  for (const [label, t] of cases) {
    const d = pev(w, t, 'pointerdown', 20);
    await wait(LP_WAIT);
    const anyLift = [...R(w).querySelectorAll('[data-ei]')].some(lifted);
    pev(w, t, 'pointerup', 20); await settle();
    ok('D6 ★' + label + 'の上では長押しを始めない', !!t && !anyLift, label);
  }
  ok('D6 入力欄の上の pointerdown は止めない（打てる）', !pev(w, inp, 'pointerdown', 20).defaultPrevented); pev(w, inp, 'pointerup', 20);
  //   設計81：種目のページの見出し（名前）を長押ししても浮かない（並べ替えは一覧だけ）
  const pn = blk.querySelector('.k-pgname');
  pev(w, pn, 'pointerdown', 20, 200); await wait(LP_WAIT);
  ok('D6 ★種目のページの見出しを長押ししても浮かない（並べ替えは一覧だけ）', ![...R(w).querySelectorAll('[data-ei]')].some(lifted) && !R(w).querySelector('.k-expage.k-lprow,.k-expage .k-lprow'));
  pev(w, pn, 'pointerup', 20, 200); await settle();
}
{
  //   iPhone の長押しの文字選択・メニューを止める（入力欄は止めない）
  const { w } = boot();
  await openLP(w);
  const fire = (el0, type) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); el0.dispatchEvent(ev); return ev.defaultPrevented; };
  R(w).querySelector('button.k-excard').click(); await settle();   // 設計81：入力欄は種目のページ
  const inp = R(w).querySelector('.k-expage input[aria-label="1セット目の回数"]');
  ok('D6 ★行の上の contextmenu・selectstart を止める', fire(nameIn(w, 1), 'contextmenu') && fire(nameIn(w, 1), 'selectstart'));
  ok('D6 ★入力欄の上の contextmenu・selectstart は止めない', !fire(inp, 'contextmenu') && !fire(inp, 'selectstart'));
  const rule = (sel) => { const m = SRC.match(new RegExp("'#karteRoot " + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "\\{([^}]*)\\}'")); return m ? m[1] : ''; };
  const r1 = rule('.k-lprow'), r2 = rule('.k-lprow input,#karteRoot .k-lprow textarea,#karteRoot .k-lprow select');
  ok('D6 ★CSS：行は user-select:none・-webkit-touch-callout:none／入力欄は user-select:text', /-webkit-user-select:none/.test(r1) && /(^|;)user-select:none/.test(r1) && /-webkit-touch-callout:none/.test(r1) && /-webkit-user-select:text/.test(r2) && /(^|;)user-select:text/.test(r2), r1 + ' / ' + r2);
  ok('D6 行に touch-action を付けない（スクロールを奪わない）', [...R(w).querySelectorAll('.k-lprow')].every((r) => !/touch-action/.test(r.style.cssText)) && !/k-lprow\{[^}]*touch-action/.test(SRC));
}
{
  //   ドラッグの途中で保存 → 捨てる（つまみと同じ守り）・別の画面へ → 待ちも捨てる
  const { w, sent } = boot();
  await openLP(w);
  const nm = nameIn(w, 1);
  pev(w, nm, 'pointerdown', 80); await wait(LP_WAIT); pev(w, nm, 'pointermove', 170);
  R(w).querySelector('.k-hsave').click(); await settle();
  pev(w, nm, 'pointerup', 170); await settle();
  const add = sent.filter((x) => x.action === 'k_addTraining');
  ok('D6 ★長押しで動かしている途中に保存：送る中身は元の順', add.length === 1 && JSON.stringify(add[0].items.map((x) => x.exercise)) === '["ベンチプレス","スクワット","レッグプレス"]', JSON.stringify(add.map((x) => x.items.map((y) => y.exercise))));
}
{
  const { w } = boot();
  await openLP(w);
  const nm = nameIn(w, 1), row = rowOf(w, 1);
  pev(w, nm, 'pointerdown', 80);
  R(w).querySelector('.k-back').click(); await wait(LP_WAIT + 40); await settle();
  ok('D6 ★長押しの待ちの途中に画面を離れたら浮かせない・順も変わらない', !lifted(row) && JSON.stringify(order(w)) === '["ベンチプレス","スクワット","レッグプレス"]');
}
{
  //   種目が1つ・送った結果待ちは長押しの印が無い
  const { w } = boot();
  seed(w, { items: [ITEMS3()[0]], memo: '', member: null }); await openRecord(w);
  ok('D6 種目が1つなら長押しの印が無い', R(w).querySelectorAll('.k-lprow').length === 0);
}
{
  //   本番（TR_GRIP_HANDLE＝false）：長押しだけで上へも動かせる・離した後に「上へ／下へ」は出ない（つまみが無い＝軽く押す経路が無い）
  ok('D6 前提：本番は ≡ を出さない1行', /^  var TR_GRIP_HANDLE = false;/m.test(SRC));
  const { w } = boot();
  await openLP(w);
  const nm = nameIn(w, 1);
  pev(w, nm, 'pointerdown', 80); await wait(LP_WAIT); pev(w, nm, 'pointermove', 10); pev(w, nm, 'pointerup', 10); await settle();
  ok('D6 ★≡ なしでも長押しで上へ動かせる（スクワットを一番上へ）', JSON.stringify(order(w)) === '["スクワット","ベンチプレス","レッグプレス"]', JSON.stringify(order(w)));
  ok('D6 ★動かした後も「上へ／下へ」は出ない・つまみは0のまま', !R(w).querySelector('.k-gripud') && R(w).querySelectorAll('.k-grip').length === 0);
  //   長押しして動かさずに離す＝順は変わらない・「上へ／下へ」も出ない（軽く押す経路はつまみにしか無かった）
  const nm2 = nameIn(w, 2);
  pev(w, nm2, 'pointerdown', 140); await wait(LP_WAIT); pev(w, nm2, 'pointerup', 140); await wait(400); await settle();
  ok('D6 長押しして動かさずに離す：順は変わらず「上へ／下へ」も出ない', JSON.stringify(order(w)) === '["スクワット","ベンチプレス","レッグプレス"]' && !R(w).querySelector('.k-gripud'));
  //   戻す1行（true）にすると、つまみが3つ出る（戻せることを守る）
  const SRC2 = SRC.replace("  var TR_GRIP_HANDLE = false;", "  var TR_GRIP_HANDLE = true;");
  ok('D6 前提：戻すための1行がある', SRC2 !== SRC);
  const w2 = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true }).window;
  Object.assign(w2, { idToken: w.idToken, EDGE_URL: w.EDGE_URL, state: w.state, alerts: [], alert: () => {}, confirms: [], confirm: () => true, __karteReload: () => {}, liff: w.liff, cfg: w.cfg, fetch: w.fetch });
  w2.__KARTE_TR_LAYOUT = 'pages'; w2.eval(SRC2);
  await openLP(w2);
  ok('D6 ★戻す1行で つまみは3・長押しの印も3', w2.document.querySelectorAll('.k-grip').length === 3 && w2.document.querySelectorAll('.k-lprow').length === 3);
}

{
  //   関門②：touchmove を止める受け口は、指が触れる前から行に passive:false で置いてある（触れた後に足すと iPhone がスクロールを先に決める）
  const { w } = boot();
  const reg = [];
  const a0 = w.Element.prototype.addEventListener;
  w.Element.prototype.addEventListener = function (t, f, o) { if (t === 'touchmove') reg.push({ el: this, passive: o && o.passive }); return a0.call(this, t, f, o); };
  await openLP(w);
  const rows = [...R(w).querySelectorAll('.k-lprow')];
  ok('D6 ★関門②：長押しの行には、押す前から touchmove の受け口が passive:false で付いている', rows.length === 3 && rows.every((r) => reg.some((x) => x.el === r && x.passive === false)), String(reg.length));
  const nm = nameIn(w, 1), row = rowOf(w, 1);
  const t0 = new w.Event('touchmove', { bubbles: false, cancelable: true }); row.dispatchEvent(t0);
  pev(w, nm, 'pointerdown', 80); await wait(LP_WAIT);
  const t1 = new w.Event('touchmove', { bubbles: false, cancelable: true }); row.dispatchEvent(t1);
  ok('D6 ★行の受け口：浮く前は止めない・浮いたら止める（document まで届かなくても）', t0.defaultPrevented === false && t1.defaultPrevented === true);
  //   取り消し（pointercancel）でも document のポインタの受け口を残さない
  const keys = new Map(); const ad = w.document.addEventListener.bind(w.document), rd = w.document.removeEventListener.bind(w.document);
  void keys; void ad; void rd;
  pev(w, nm, 'pointercancel', 80); await settle();
  ok('D6 取り消しで浮きが戻る・順は変わらない', !lifted(row) && JSON.stringify(order(w)) === '["ベンチプレス","スクワット","レッグプレス"]');
}
{
  //   関門②：取り消しの後に document のポインタ・クリックの受け口が残らない（数える）
  const { w } = boot();
  const live = new Map(); let seq = 0;
  const a0 = w.document.addEventListener.bind(w.document), r0 = w.document.removeEventListener.bind(w.document);
  w.document.addEventListener = (t, f, o) => { if (/^(pointer|click|touch)/.test(t)) live.set(++seq, [t, f, !!(o === true || (o && o.capture))]); return a0(t, f, o); };
  w.document.removeEventListener = (t, f, o) => { const c = !!(o === true || (o && o.capture)); for (const [k, v] of live) if (v[0] === t && v[1] === f && v[2] === c) { live.delete(k); break; } return r0(t, f, o); };
  await openLP(w);
  const nm = nameIn(w, 1);
  pev(w, nm, 'pointerdown', 80); await wait(LP_WAIT);
  ok('D6 前提：浮いている間は受け口がある', live.size > 0);
  pev(w, nm, 'pointercancel', 80); await settle();
  ok('D6 ★関門②：取り消し（pointercancel）の後に document の受け口が1つも残らない', live.size === 0, JSON.stringify([...live.values()].map((v) => v[0] + (v[2] ? '(capture)' : ''))));
  pev(w, nm, 'pointerdown', 80); await wait(LP_WAIT); pev(w, nm, 'pointerup', 80); await wait(400);
  ok('D6 ★指を離した後（クリックの捨て待ち 350ms の後）も受け口が残らない', live.size === 0, JSON.stringify([...live.values()].map((v) => v[0] + (v[2] ? '(capture)' : ''))));
}

console.log(`${fail ? '❌' : '✅'} トレーニングログの更新 段1（liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
