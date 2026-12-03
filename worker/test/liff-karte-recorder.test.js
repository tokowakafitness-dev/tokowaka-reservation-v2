// 記録者の名前（2026-12-03 オーナー「指導の履歴やトレーニングログも含め、トレーナーの名前（記録者）を記載して」）：
//   本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open）から通して値で確かめる
//   実行: node worker/test/liff-karte-recorder.test.js
//   ★名前・ID はすべて架空。記録者＝回・枚の author_trainer_id（最初に保存した人）。直した人は出さない
//   ★会員の画面（担当 ◯◯）は liff-member-karte.test.js の 17・Worker の trainerName は member-karte.test.js の 19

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

function boot(responder, opt) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.idToken = 'TOKEN1';
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }, { id: 'T2', name: '二郎' }] };
  if (opt && opt.noRoster) w.state = { trainerId: 'T1', _isOwner: false };   // 本番のカルテ：名簿（_allTrainers）はまだ読まれていない
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken };
  w.fetch = async (url, opt) => { const r = await responder(JSON.parse(opt.body)); return { json: async () => JSON.parse(JSON.stringify(r)) }; };
  w.eval(SRC);
  return w;
}
const R = (w) => w.document.getElementById('karteRoot');
const sess = (id, date, author, extra) => Object.assign({ session_id: id, session_date: date, created_at: 1, author_trainer_id: author, rev: 1,
  exercises: [{ ord: 1, exercise: 'スクワット', doneOnly: false }],
  sets: [{ session_id: id, exercise: 'スクワット', set_no: 1, weight_kg: 40, reps: 10, note: null, ord: 1, assist_reps: null, forced: false, drops: [] }] }, extra || {});
const SUMMARY = (lastNote) => ({ success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員', trainerId: 'T1' }, assigned: true,
  consent: { state: 'none' }, safetyBrief: null, profile: null, lastNote, nextReservation: null });

// ================= R1 トレーニング：日別の記録の畳んだ各日に「記録者 ◯◯」 =================
{
  //   S1＝T2 が記録（会員の担当は T1・後で T1 が直した印があっても出さない）／S2＝T1／S3＝名簿に無い人／S4＝空
  const SS = [sess('S1', '2026-11-20', 'T2', { edited_by: 'T1', edited_at: 5 }), sess('S2', '2026-11-18', 'T1'), sess('S3', '2026-11-10', 'TX'), sess('S4', '2026-11-05', '')];
  const w = boot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 33, aiDraft: false, sessions: SS, best: [], trainingEdit: true };
    if (b.action === 'k_summary') return SUMMARY(null);
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const rows = [...R(w).querySelectorAll('.k-daycard .k-dayrow')];
  const rec = (i) => { const r = rows[i] && rows[i].parentNode.querySelector('.k-recorder'); return r ? r.textContent : null; };
  ok('R1-1 前提：4日分の行が畳んだまま', rows.length === 4 && rows.every((x) => x.getAttribute('aria-expanded') === 'false'), rows.length);
  ok('R1-2 ★畳んだ各日に「記録者 ◯◯」（回の author_trainer_id・会員の担当ではない）', rec(0) === '記録者 二郎' && rec(1) === '記録者 一郎', JSON.stringify([rec(0), rec(1)]));
  ok('R1-3 ★名簿に無ければ「記録者 トレーナー」・空なら「記録者 不明」', rec(2) === '記録者 トレーナー' && rec(3) === '記録者 不明', JSON.stringify([rec(2), rec(3)]));
  ok('R1-4 ★直した人は出さない（edited_by の T1＝一郎 は S1 の行に無い）', rows[0].parentNode.textContent.indexOf('一郎') < 0, rows[0].parentNode.textContent);
  rows[0].click(); await settle();
  const open0 = R(w).querySelector('.k-daycard .k-dayrow[aria-expanded="true"]').parentNode;
  ok('R1-5 開いても記録者は1行だけ（重ねて出さない）', open0.querySelectorAll('.k-recorder').length === 1 && open0.querySelector('.k-recorder').textContent === '記録者 二郎');
}

// ================= R2 指導の履歴：各項目に「記録者 ◯◯」 =================
{
  const NOTES = [
    { note_id: 'n1', session_date: '2026-11-20', body: '見本のメモ一', author_trainer_id: 'T2', rev: 1, edited_at: 9 },
    { note_id: 'n2', session_date: '2026-11-18', body: '見本のメモ二', author_trainer_id: 'T1', rev: 1 },
    { note_id: 'n3', session_date: '2026-11-10', body: '見本のメモ三', author_trainer_id: 'TX', rev: 1 },
    { note_id: 'n4', session_date: '2026-11-05', body: '見本のメモ四', author_trainer_id: null, rev: 1 }];
  const w = boot(async (b) => {
    if (b.action === 'k_notes') return { success: true, karteSchema: 32, notes: NOTES };
    if (b.action === 'k_summary') return SUMMARY(null);
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'notes'); await settle();
  const items = [...R(w).querySelectorAll('.k-tl-item')];
  const head = (i) => { const h = items[i] && items[i].querySelector('.k-recorder'); return h ? h.textContent : null; };
  ok('R2-1 前提：4件', items.length === 4, items.length);
  ok('R2-2 ★各項目に「日付・記録者 ◯◯」（編集済みの印は今のまま）', head(0) === '11/20・記録者 二郎（編集済み）' && head(1) === '11/18・記録者 一郎', JSON.stringify([head(0), head(1)]));
  ok('R2-3 ★名簿に無ければ「記録者 トレーナー」・空なら「記録者 不明」（空欄にしない）', head(2) === '11/10・記録者 トレーナー' && head(3) === '11/5・記録者 不明', JSON.stringify([head(2), head(3)]));
}

// ================= R3 概要の「直近の指導」・記録の画面の参照の欄 =================
{
  const LN = { note_id: 'n1', session_date: '2026-11-20', condition: 'good', body: '見本の直近のメモ', next_plan: '', author_trainer_id: 'T2' };
  const w = boot(async (b) => {
    if (b.action === 'k_summary') return SUMMARY(LN);
    if (b.action === 'k_body') return { success: true, ready: true, rows: [], raw: [] };
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  const card = [...R(w).querySelectorAll('.k-card')].find((c) => c.textContent.indexOf('直近の指導（11/20）') === 0);
  const r = card && card.querySelector('.k-recorder');
  ok('R3-1 ★概要の直近の指導に「記録者 二郎」', !!r && r.textContent === '記録者 二郎', card && card.textContent);
  const w2 = boot(async (b) => (b.action === 'k_summary' ? SUMMARY(Object.assign({}, LN, { author_trainer_id: '' })) : b.action === 'k_body' ? { success: true, ready: true, rows: [], raw: [] } : { success: true }));
  w2.KarteUI.open('C1', '会員', 'summary'); await settle();
  const c2 = [...R(w2).querySelectorAll('.k-card')].find((c) => c.textContent.indexOf('直近の指導') === 0);
  ok('R3-2 空なら「記録者 不明」', !!c2 && !!c2.querySelector('.k-recorder') && c2.querySelector('.k-recorder').textContent === '記録者 不明', c2 && c2.textContent);
}

// ================= R5 ★名簿をまだ読んでいない状態でも名前が出る（2026-12-04 本番の不具合：全員「記録者 トレーナー」） =================
//   本番ではカルテを開いた時点で state._allTrainers が無い（読むのは未登録客の予約枠の画面だけ）。名前はサーバーの author_name で出す
{
  const SS = [sess('S1', '2026-11-20', 'T2', { author_name: '二郎' }), sess('S2', '2026-11-18', 'T1', { author_name: '一郎' }),
              sess('S3', '2026-11-10', 'TX', { author_name: null }), sess('S4', '2026-11-05', '', { author_name: null })];
  const NOTES = [{ note_id: 'n1', session_date: '2026-11-20', body: '見本のメモ一', author_trainer_id: 'T2', author_name: '二郎', rev: 1 },
                 { note_id: 'n2', session_date: '2026-11-10', body: '見本のメモ二', author_trainer_id: 'TX', author_name: null, rev: 1 }];
  const LN = { note_id: 'n1', session_date: '2026-11-20', condition: 'good', body: '見本の直近のメモ', next_plan: '', author_trainer_id: 'T2', author_name: '二郎' };
  const resp = async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 33, aiDraft: false, sessions: SS, best: [], trainingEdit: true };
    if (b.action === 'k_notes') return { success: true, karteSchema: 32, notes: NOTES };
    if (b.action === 'k_summary') return SUMMARY(LN);
    if (b.action === 'k_body') return { success: true, ready: true, rows: [], raw: [] };
    return { success: true };
  };
  const w = boot(resp, { noRoster: true });
  ok('R5-0 前提：名簿は読まれていない', !w.state._allTrainers);
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const recs = [...R(w).querySelectorAll('.k-daycard .k-dayrow')].map((r) => { const x = r.parentNode.querySelector('.k-recorder'); return x ? x.textContent : null; });
  ok('R5-1 ★日別の記録：名簿なしでもサーバーの表示名で「記録者 二郎／一郎」', recs[0] === '記録者 二郎' && recs[1] === '記録者 一郎', JSON.stringify(recs));
  ok('R5-2 名簿に無い（author_name が null）は「トレーナー」・空は「不明」のまま', recs[2] === '記録者 トレーナー' && recs[3] === '記録者 不明', JSON.stringify(recs));
  const w2 = boot(resp, { noRoster: true });
  w2.KarteUI.open('C1', '会員', 'notes'); await settle();
  const heads = [...R(w2).querySelectorAll('.k-tl-item .k-recorder')].map((x) => x.textContent);
  ok('R5-3 ★指導の履歴：名簿なしでも「記録者 二郎」・null は「トレーナー」', heads[0] === '11/20・記録者 二郎' && heads[1] === '11/10・記録者 トレーナー', JSON.stringify(heads));
  const w3 = boot(resp, { noRoster: true });
  w3.KarteUI.open('C1', '会員', 'summary'); await settle();
  const card = [...R(w3).querySelectorAll('.k-card')].find((c) => c.textContent.indexOf('直近の指導（11/20）') === 0);
  ok('R5-4 ★概要の直近の指導：名簿なしでも「記録者 二郎」', !!card && card.querySelector('.k-recorder').textContent === '記録者 二郎', card && card.textContent);
  //   名簿もあるときはサーバーの名前が先（名簿の id の形が違っても揺れない）
  const w4 = boot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 33, aiDraft: false, sessions: [sess('S1', '2026-11-20', 'T2', { author_name: 'サーバーの名' })], best: [], trainingEdit: true } : b.action === 'k_summary' ? SUMMARY(null) : { success: true }));
  w4.KarteUI.open('C1', '会員', 'training'); await settle();
  const r4 = R(w4).querySelector('.k-daycard .k-recorder');
  ok('R5-5 名簿があってもサーバーの表示名を先に使う', !!r4 && r4.textContent === '記録者 サーバーの名', r4 && r4.textContent);
  //   古い Worker（author_name を返さない）でも今までどおり名簿 → トレーナー（反映の順に依らない）
}

// ================= R6 ★見出しの「担当 ◯◯」・取り込んだ体の注意の書いた人も、名簿なしでサーバーの名前（2026-12-04b） =================
{
  const sm = (cust) => Object.assign(SUMMARY(null), { consent: { state: 'agreed' }, customer: Object.assign({ customerId: 'C1', name: '会員', trainerId: 'T2' }, cust) });
  const resp = (cust) => async (b) => {
    if (b.action === 'k_summary') return sm(cust);
    if (b.action === 'k_body') return { success: true, ready: true, rows: [], raw: [] };
    if (b.action === 'k_safety') return { success: true, karteSchema: 33, consent: 'agreed', safety: null, healthImport: false,
      healthNotes: [{ id: 'H1', date: '2025-09-20', body: '見本の体の注意', by: 'T2', byName: '二郎', at: 1 }, { id: 'H2', date: '2025-09-01', body: '見本の二', by: 'TX', byName: null, at: 1 }] };
    return { success: true };
  };
  const meta = (w) => { const m = R(w).querySelector('.k-head .k-sub, .k-headmeta'); return m ? m.textContent : R(w).textContent; };
  const w = boot(resp({ trainerName: '二郎' }), { noRoster: true });
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  ok('R6-1 ★名簿なしでも見出しに「担当 二郎」（サーバーの customer.trainerName）', R(w).textContent.includes('担当 二郎') && !R(w).textContent.includes('担当 トレーナー'), meta(w).slice(0, 200));
  const w2 = boot(resp({ trainerName: null }), { noRoster: true });
  w2.KarteUI.open('C1', '会員', 'summary'); await settle();
  ok('R6-2 サーバーの名前が無く名簿も無ければ「担当 トレーナー」（今のまま）', R(w2).textContent.includes('担当 トレーナー'), meta(w2).slice(0, 200));
  const w3 = boot(resp({ trainerName: '二郎' }), { noRoster: true });
  w3.KarteUI.open('C1', '会員', 'summary', { kind: 'sub', sub: 'safety' }); await settle();
  let c = R(w3).querySelector('.k-hnotes');
  if (!c) { const b2 = [...R(w3).querySelectorAll('button')].find((x) => /注意すること|安全/.test(x.textContent)); if (b2) { b2.click(); await settle(); } c = R(w3).querySelector('.k-hnotes'); }
  const hs = c ? [...c.querySelectorAll('.k-hnote .k-sub')].map((x) => x.textContent) : [];
  ok('R6-3 ★取り込んだ体の注意：名簿なしでも書いた人「二郎」・null は「トレーナー」', hs.length === 2 && /・二郎$/.test(hs[0]) && /・トレーナー$/.test(hs[1]), JSON.stringify(hs));
}

console.log(`\n${fail ? '❌' : '✅'} 記録者の名前（liff） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
