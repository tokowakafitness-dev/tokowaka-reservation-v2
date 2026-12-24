// 設計111（2026-12-17 オーナー決定）：記録の画面の［お客様に送る］。本番の liff/karte.js を jsdom で動かし、入口（記録の画面 → 保存）から送る中身を値で見る
//   実行: node worker/test/liff-karte-session-summary.test.js
//   SS1 Worker が sessionSummary を返すときだけ出る・既定 on・保存に notifyMember:true・完了の画面に1行
//   SS2 押すと off → notifyMember:false　SS3 鍵が無い（古い Worker）なら出さず鍵も送らない　SS4 日付が今日でなければ出さない・送らない
//   SS5 直す画面には出さない　SS6 端末に覚えない（開き直すと on）　SS7 版の印
//   SS8 改訂4：まとめが送られる保存で「お客様へ」が空なら、送る前に1回だけ「お客様への一言を書きますか？」（［書く］／［書かずに保存］）
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。名前・文は架空（liff-karte-zero-rep.test.js の身代わりを写した）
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
    else if (body.action === 'k_addTraining') r = Object.assign({ success: true, sessionId: 'NA', rev: 1 }, c.sum && body.notifyMember === true ? { summary: 'queued' } : {});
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
    if (body.action === 'k_training' && r && r.success) { if (c.snm) r.setNoteMember = true; if (c.nok) r.noteOk = true; if (c.xall) r.exNoteAll = true; if (c.zero) r.zeroRep = true; if (c.sum) r.sessionSummary = true; if (c.note) r.summaryNote = true; }   // 設計78・設計103
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_MEMO_FUDA = o.fuda || 'on';
  if (o.wide) w.matchMedia = (q) => ({ matches: /min-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  if (!o.hv) w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);   // 設計97：hv＝本番の既定（1枚の形）
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
function seed(w, date, member) { w.localStorage.setItem(DKEY, JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: date || TODAY, items: [{ exercise: 'ベンチプレス', sets: [{ w: '50', r: '8' }] }], reqId: 'kreq1', pending: null, at: Date.now(), openEi: 0 }, member ? { member } : {}))); }
async function openRecord(w) {
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  const b0 = btn(R(w), '記録の入力（途中）を開く') || btn(R(w), '＋ 今日の記録');
  if (b0) { b0.click(); await settle(); }
}
const sumBtn = (w) => R(w).querySelector('.k-entryhead .k-sumsend');
const saveB = (w) => R(w).querySelector('.k-hsave');
const lastAdd = (sent) => sent.filter((b) => b.action === 'k_addTraining').pop();

// ---- SS1 ----
{
  const { w, sent } = boot({ sessions: [], sum: true, hv: true });
  seed(w); await openRecord(w);
  const s = sumBtn(w);
  ok('SS1-1 ★保存の左に［お客様に送る］・既定 on（aria-pressed）', !!s && !s.hidden && s.getAttribute('aria-pressed') === 'true' && s.textContent === '✓ お客様に送る' && s.nextElementSibling === saveB(w), s ? s.outerHTML : 'none');
  saveB(w).click(); await settle();
  const a = lastAdd(sent);
  ok('SS1-2 ★保存の要求に notifyMember:true', !!a && a.notifyMember === true, JSON.stringify(a));
  ok('SS1-3 完了の画面に1行「お客様に今日のまとめを送ります」', !!R(w).querySelector('.k-sumdone') && /お客様に今日のまとめを送ります/.test(R(w).textContent));
}
// ---- SS2 ----
{
  const { w, sent } = boot({ sessions: [], sum: true, hv: true });
  seed(w); await openRecord(w);
  sumBtn(w).click();
  ok('SS2-1 押すと off（✓ が消える）', sumBtn(w).getAttribute('aria-pressed') === 'false' && sumBtn(w).textContent === 'お客様に送る');
  saveB(w).click(); await settle();
  const a = lastAdd(sent);
  ok('SS2-2 ★off の保存は notifyMember:false・完了の画面に送る行が無い', !!a && a.notifyMember === false && !R(w).querySelector('.k-sumdone'), JSON.stringify(a));
  // SS6 端末に覚えない
  const b = boot({ sessions: [], sum: true, hv: true });
  seed(b.w); await openRecord(b.w);
  sumBtn(b.w).click();
  ok('SS6-1 ★端末（localStorage）に切り替えを書かない', !Object.keys(b.w.localStorage).some((k) => /sum/i.test(k)) && !/notify|sumOn/.test(b.w.localStorage.getItem(DKEY) || ''));
  b.w.KarteUI.open('C1', NAME, 'training'); await settle();
  const b0 = btn(R(b.w), '記録の入力（途中）を開く') || btn(R(b.w), '＋ 今日の記録'); if (b0) { b0.click(); await settle(); }
  ok('SS6-2 開き直すと on に戻る', !!sumBtn(b.w) && sumBtn(b.w).getAttribute('aria-pressed') === 'true');
}
// ---- SS3 ----
{
  const { w, sent } = boot({ sessions: [], hv: true });
  seed(w); await openRecord(w);
  ok('SS3-1 ★Worker が sessionSummary を返さない＝出さない', !sumBtn(w));
  saveB(w).click(); await settle();
  const a = lastAdd(sent);
  ok('SS3-2 ★鍵を送らない（古い形のまま）', !!a && !('notifyMember' in a), JSON.stringify(a));
}
// ---- SS4 ----
{
  const { w, sent } = boot({ sessions: [], sum: true, hv: true });
  const y = new Date(Date.now() + 9 * 3600000 - 86400000).toISOString().slice(0, 10);
  seed(w, y); await openRecord(w);
  ok('SS4-1 ★日付が今日でないときは出さない', !!sumBtn(w) && sumBtn(w).hidden === true);
  saveB(w).click(); await settle();
  const a = lastAdd(sent);
  ok('SS4-2 ★今日でない日の保存は notifyMember:false', !!a && a.notifyMember === false, JSON.stringify(a));
}
// ---- SS5 直す画面 ----
{
  const S1 = { session_id: 'S1', session_date: TODAY, created_at: 100, author_trainer_id: 'T1', rev: 1, exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }],
    sets: [{ session_id: 'S1', exercise: 'ベンチプレス', set_no: 1, weight_kg: 50, reps: 8, note: null, ord: 1, assist_reps: null, forced: false, drops: [] }] };
  const { w } = boot({ sessions: [S1], sum: true, hv: true, edit: true });
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  const back = R(w).querySelector('.k-entryhead .k-back'); if (back) { back.click(); await new Promise((r) => setTimeout(r, 40)); await settle(); }
  const row = [...R(w).querySelectorAll('.k-dayrow')][0]; if (row) { row.click(); await settle(); }
  const eb = R(w).querySelector('button.k-dayedit'); if (eb) { eb.click(); await settle(); }
  ok('SS5-1 ★直す画面には出さない', !!R(w).querySelector('.k-entryhead') && !!eb && !sumBtn(w), R(w).querySelector('.k-entryhead') ? R(w).querySelector('.k-entryhead').textContent : 'no head');
}

// ---- SS8 改訂4：保存の前の一言 ----
const askSheet = (w) => R(w).querySelector('.k-sumasksheet');
const adds = (sent) => sent.filter((b) => b.action === 'k_addTraining');
{
  //   SS8-1〜3 空のまま保存 → 問う → ［書かずに保存］
  const { w, sent } = boot({ sessions: [], sum: true, note: true, hv: true });
  seed(w); await openRecord(w);
  saveB(w).click(); await settle();
  const sh = askSheet(w);
  ok('SS8-1 ★「お客様へ」が空なら保存の前に問う（まだ送らない）', !!sh && /お客様への一言を書きますか？/.test(sh.textContent) && adds(sent).length === 0, sh ? sh.textContent : 'no sheet');
  ok('SS8-2 ボタンは［書く］［書かずに保存］の2つ（説明の文を足さない）', !!sh && [...sh.querySelectorAll('button')].map((b) => b.textContent).join('|') === '書く|書かずに保存' && sh.querySelectorAll('.k-sheetbox > div').length === 1, sh ? sh.innerHTML.slice(0, 300) : '');
  btn(sh, '書かずに保存').click(); await settle();
  const a = adds(sent);
  ok('SS8-3 ★［書かずに保存］はそのまま送る（notifyMember:true・お客様への欄なし）・面は閉じる', a.length === 1 && a[0].notifyMember === true && !a[0].member && !askSheet(w), JSON.stringify(a));
}
{
  //   SS8-4〜6 ［書く］→ お客様へのタブの欄へ → 書いて保存＝問わずに送る
  const { w, sent } = boot({ sessions: [], sum: true, note: true, hv: true });
  seed(w); await openRecord(w);
  saveB(w).click(); await settle();
  btn(askSheet(w), '書く').click(); await settle();
  const mTab = R(w).querySelector('.k-mtab.mem');
  const ta = R(w).querySelector('textarea[aria-label="お客様へ"]');
  ok('SS8-4 ★［書く］は送らない・面を閉じる・お客様へのタブを開き欄に focus', adds(sent).length === 0 && !askSheet(w) && mTab.getAttribute('aria-selected') === 'true' && w.document.activeElement === ta, String(w.document.activeElement && w.document.activeElement.getAttribute('aria-label')));
  ta.value = '見本のひとこと'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  saveB(w).click(); await settle();
  const a = adds(sent);
  ok('SS8-5 ★書いた後の保存は問わずに送り、お客様へが載る', !askSheet(w) && a.length === 1 && a[0].notifyMember === true && a[0].member && a[0].member.message === '見本のひとこと', JSON.stringify(a));
}
{
  //   SS8-6 ［書く］の後、書かずにもう一度保存＝2回目は問わない（1つの画面で1回）
  const { w, sent } = boot({ sessions: [], sum: true, note: true, hv: true });
  seed(w); await openRecord(w);
  saveB(w).click(); await settle();
  btn(askSheet(w), '書く').click(); await settle();
  saveB(w).click(); await settle();
  ok('SS8-6 ［書く］の後に書かずに保存したら2回目は問わずに送る', !askSheet(w) && adds(sent).length === 1);
}
{
  //   SS8-7 外を押す＝やめる（送らない）・次の保存でまた問う
  const { w, sent } = boot({ sessions: [], sum: true, note: true, hv: true });
  seed(w); await openRecord(w);
  saveB(w).click(); await settle();
  const sh = askSheet(w); sh.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await settle();
  const gone = !askSheet(w) && adds(sent).length === 0;
  saveB(w).click(); await settle();
  ok('SS8-7 外を押すと送らずに閉じ、次の保存でまた問う', gone && !!askSheet(w) && adds(sent).length === 0);
}
{
  //   SS8-7b 関門②：外を押す以外の経路（種目のメニューを開く＝closeSheet）で面が閉じても、次の保存でまた問う
  const { w, sent } = boot({ sessions: [], sum: true, note: true, hv: true });
  seed(w); await openRecord(w);
  saveB(w).click(); await settle();
  const mb = R(w).querySelector('button.k-hvmore'); if (mb) { mb.click(); await settle(); }
  const closed = !askSheet(w);
  const ms = R(w).querySelector('.k-hvmenusheet'); if (ms) ms.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  saveB(w).click(); await settle();
  ok('SS8-7b ★ほかの経路で面が閉じても次の保存でまた問う（送らない）', !!mb && closed && !!askSheet(w) && adds(sent).length === 0);
}
{
  //   SS8-8〜11 問わない条件
  const cases = [
    ['SS8-8 ★「お客様へ」が書いてある', { sum: true, note: true }, (w) => seed(w, null, { message: '見本の文', todo: ['', '', ''], tags: [] }), null],
    ['SS8-9 ★［お客様に送る］が off', { sum: true, note: true }, (w) => seed(w), (w) => sumBtn(w).click()],
    ['SS8-10 ★Worker の summaryNote が無い（お客様へがまとめに載らない・古い Worker）', { sum: true }, (w) => seed(w), null],
    ['SS8-11 ★日付が今日でない', { sum: true, note: true }, (w) => seed(w, new Date(Date.now() + 9 * 3600000 - 86400000).toISOString().slice(0, 10)), null],
    ['SS8-12 ★Worker が sessionSummary を返さない（切り替えが無い）', { note: true }, (w) => seed(w), null],
  ];
  for (const [name, o, pre, act] of cases) {
    const { w, sent } = boot(Object.assign({ sessions: [], hv: true }, o));
    pre(w); await openRecord(w);
    if (act) act(w);
    saveB(w).click(); await settle();
    ok(name + '：問わずに送る', !askSheet(w) && adds(sent).length === 1, JSON.stringify(adds(sent)).slice(0, 200));
  }
}
{
  //   SS8-13 ページの形（TR_LAYOUT=pages・iPad で種目のページを開いたまま保存）でも［書く］で一覧へ戻りお客様へのタブの欄へ
  const { w, sent } = boot({ sessions: [], sum: true, note: true, wide: true });
  seed(w); await openRecord(w);
  const cd = R(w).querySelector('.k-trform button.k-excard'); if (cd) { cd.click(); await settle(); }
  const onPg = !!R(w).querySelector('.k-trform.k-pgmode');
  saveB(w).click(); await settle();
  const sh = askSheet(w);
  if (sh) { btn(sh, '書く').click(); await new Promise((r) => setTimeout(r, 40)); await settle(); }
  const ta = R(w).querySelector('textarea[aria-label="お客様へ"]');
  ok('SS8-13 ページの形でも問い、［書く］で一覧へ戻りお客様へのタブの欄へ', onPg && !R(w).querySelector('.k-trform.k-pgmode') && !!sh && adds(sent).length === 0 && R(w).querySelector('.k-mtab.mem').getAttribute('aria-selected') === 'true' && w.document.activeElement === ta);
}
// ---- SS7 ----
{
  const v = (readFileSync(join(ROOT, 'liff/index.html'), 'utf8').match(/karte\.js\?v=([^"]+)"/) || [])[1];
  ok('SS7-1 版の印：KARTE_BUILD 2026-12-18a（設計111 改訂4）が履歴に残る・index.html の ?v= は KARTE_BUILD の先頭（2026-12-24t で除脂肪体重に進めた）', /var KARTE_BUILD = '[^']*2026-12-18a [^']*設計111 改訂4/.test(SRC) && v === (SRC.match(/var KARTE_BUILD = '([^ ]+)/) || [])[1], v);
}
console.log(`${fail ? '❌' : '✅'} 記録の画面の［お客様に送る］（設計111・liff） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
