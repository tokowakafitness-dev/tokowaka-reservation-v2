// 設計73：過去分の取り込みの読み取り（一覧に無い名前は既定で種目・片手・重さの省略・括弧・前置き・読めない数字・該当なしのまとめ）を、本番の liff/karte.js を jsdom で動かし入口から通して送る body を値で確かめる・2026-11-29
//   実行: node worker/test/liff-karte-import-reader.test.js
//   ★貼る文は架空（共有のプロンプトの出力と同じ書き方）。名前・ID も架空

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

const set = (sid, ex, no, w, r) => ({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null });
const S1 = () => ({ session_id: 'S1', session_date: '2026-11-20', created_at: 100, author_trainer_id: 'T1', rev: 1, sets: [set('S1', 'ベンチプレス', 1, 50, 10)] });
const S2 = () => ({ session_id: 'S2', session_date: '2026-11-18', created_at: 90, author_trainer_id: 'T1', rev: 1, sets: [set('S2', 'スクワット', 1, 60, 8)] });
const S3 = () => ({ session_id: 'S3', session_date: '2026-11-10', created_at: 80, author_trainer_id: 'T1', rev: 1, sets: [set('S3', 'スクワット', 1, 60, 8)] });   // 同点（60×8）の早い日
const S0 = () => ({ session_id: 'S0', session_date: '2026-09-20', created_at: 10, author_trainer_id: 'T1', rev: 1, sets: [set('S0', 'スクワット', 1, 70, 5)] });

function boot(handle) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true }); dom.window.__KARTE_REST_UI = true;
  const w = dom.window;
  try { if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: globalThis.crypto, configurable: true }); } catch (e) {}
  if (!w.TextEncoder) w.TextEncoder = TextEncoder;
  const sent = [];
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirms = []; w.confirm = (m) => { w.confirms.push(String(m)); return true; };
  w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.handle = handle;
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body);
    let r = w.handle(body);
    if (r === undefined) {
      if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
      else if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: NAME, trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
      else r = { success: true };
    }
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.eval(SRC);
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const txt = (w) => (R(w) ? R(w).textContent : '');
const btn = (w, t) => [...R(w).querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
//   初回の一覧（k_training）と、別の窓口の全期間の集計（k_trainingAll）。extra.agg が無ければ集計の窓口は無い（古い Worker）として 400
const AGG_KEYS = ['agg', 'bestAll', 'seriesAll', 'seriesFrom', 'allDates'];
const first = (extra) => (b) => {
  const e = extra || {};
  if (b.action === 'k_trainingAll') return e.agg ? Object.assign({ success: true }, ...AGG_KEYS.filter((k) => k in e).map((k) => ({ [k]: e[k] }))) : { success: false, code: 'BAD_REQUEST' };
  if (b.action === 'k_training' && !b.cursor && !b.before && !b.sessionId && !b.older) {
    const base = { success: true, karteSchema: 33, aiDraft: false, trainingEdit: true, sessions: [S1(), S2(), S3()], best: [] };
    Object.keys(e).forEach((k) => { if (AGG_KEYS.indexOf(k) < 0) base[k] = e[k]; });
    return base;
  }
  return undefined;
};
async function openTab(w) { w.KarteUI.open('C1', NAME, 'training'); await settle(); }
const dayRows = (w) => [...R(w).querySelectorAll('.k-daycard .k-dayrow')].map((r) => r.textContent.split('(')[0]);
const oldRows = (w) => [...R(w).querySelectorAll('.k-oldcard .k-dayrow:not(.k-oldtoggle)')].map((r) => r.textContent.split('(')[0]);
const oldToggle = (w) => R(w).querySelector('.k-oldcard .k-oldtoggle');
async function pick(w, ex) { const b = [...R(w).querySelectorAll('.k-pill')].find((x) => x.textContent === ex); if (b) { b.click(); await settle(); } return !!b; }
const bestText = (w) => { const b = R(w).querySelector('.k-trbest'); return b ? b.textContent : ''; };



const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
//   Worker の答え：allDates と同意（既定は同じ日の記録なし・同意あり・体の注意は止まっている）
function wk(o) {
  const c = Object.assign({ dates: [], datesState: 'ok', consent: 'agreed', healthImport: false, write: null }, o || {});
  return (b) => {
    if (b.action === 'k_training' && !b.cursor && !b.older && !b.before && !b.sessionId) return { success: true, karteSchema: 33, aiDraft: false, trainingEdit: true, sessions: [], best: [], boundary: '2026-09-01', more: false, older: false };
    if (b.action === 'k_trainingAll') return c.datesState === 'fail' ? { success: false, code: 'UNAVAILABLE' } : { success: true, agg: { best: 'ok', series: 'ok', dates: c.datesState, months: 'ok' }, bestAll: [], seriesAll: [], seriesFrom: null, allDates: c.datesState === 'unavailable' ? null : c.dates, monthsAll: [] };
    if (b.action === 'k_safety') return c.consent === 'fail' ? { success: false, code: 'UNAVAILABLE' } : { success: true, karteSchema: 33, consent: c.consent, safety: null, healthNotes: [], healthImport: c.healthImport };
    if (b.action === 'k_importDay' || b.action === 'k_saveHistory') return c.write ? c.write(b) : { success: true, sessionId: 'S', noteId: 'N', hnoteId: null };
    return undefined;
  };
}
async function openImport(w) {
  w.KarteUI.open('C1', NAME, 'training'); await settle();
  R(w).querySelector('.k-pimp-open').click(); await settle();
}
async function paste(w, text) { const t = R(w).querySelector('.k-pimp-ta'); t.value = text; t.oninput(); R(w).querySelector('.k-pimp-read').click(); for (let i = 0; i < 60; i++) await tick(); await settle(); }
const days = (w) => [...R(w).querySelectorAll('.k-pimp-day')];
const dayOf = (w, label) => days(w).find((x) => x.querySelector('.k-pimp-row').textContent.indexOf(label) === 0);
async function openDay(w, label) { const d = dayOf(w, label); d.querySelector('.k-pimp-row').click(); await settle(); return dayOf(w, label); }
const sendBtn = (w) => R(w).querySelector('.k-pimp-send');
async function sendAll(w) { sendBtn(w).click(); for (let i = 0; i < 80; i++) await tick(); await settle(); }
const sentOf = (sent, a) => sent.filter((b) => b.action === a);
const band = (w) => (R(w).querySelector('.k-pimp-band') || {}).textContent || '';
const segS = (s) => `${s.weight}×${s.reps}${s.assist != null ? '+' + s.assist : ''}${s.forced ? '!' : ''}`;
const setS = (s) => segS(s) + (s.drops || []).map((d) => '→' + segS(d)).join('') + (s.note ? '[' + s.note + ']' : '');
const itemS = (it) => `${it.exercise}${it.doneOnly ? '(実施)' : ''}:${(it.sets || []).map(setS).join(' ')}`;
const itemsOf = (d) => (d.items || []).map(itemS);
const groupsTop = (w) => [...R(w).querySelectorAll('.k-pimp-groups .k-pimp-group')];
const gcount = (w) => (R(w).querySelector('.k-pimp-gcount') || {}).textContent || '';
const autos = (w) => (R(w).querySelector('.k-pimp-autos') || {}).textContent || '';

//   実物と同じ書き方の架空の文（2日＋該当なしのまとめ）
const PAST = [
  '=====',
  '2026/9/12',
  '股関節ストレッチ',
  'フロアアブ',
  '0×10、10×10、10×7+5×7+0×6',
  'ヒップリフト',
  '30×10、50×10+5、80×5(できない)、60×10+5',
  'ルーマニアンデッドリフト',
  '16+16×12、×7',
  'ワンレッグルーマニアンデット',
  '16+16×10',
  'サイドレイズ',
  '1×10、2×10、4×？',
  '=====',
  '2026/9/18',
  'インクラインプレス',
  '0×10、5×7、×7、7.5×5',
  'スクワット',
  '20×10、50×5(補助)、45×7(ギリ)',
  'ヒップスラスト',
  '40×10、70×7+3+5',
  'サイドレイズ',
  '3×10+5、フォースド3×10',
  'ルーマニアンデッドリフト',
  '両足18+18×7、片足16+16×6、12+12×12',
  'ショルダープレス',
  '2+2×10、2+2×10',
  'ドンキーキック',
  '60×10(2秒)、60×？',
  '【その日の内容】',
  '全身',
  '【体の注意】',
  '前ももの張り',
  '=====',
  '【これまでのまとめ（該当なし）】',
  '3か月より前のメモはありません。',
].join('\n');

// ================= P1 実物と同じ書き方：決めることは0・2日とも入る・まとめは数えない =================
{
  const { w, sent } = boot(wk());
  await openImport(w);
  await paste(w, PAST);
  ok('P1 ★決めることは出ない（体の注意以外）・2日とも入れる', groupsTop(w).length === 0 && band(w).includes('記録に入れる 2日') && band(w).includes('決めることがある日 0日'), band(w) + ' / ' + groupsTop(w).map((g) => g.textContent).join(' | '));
  ok('P7 ★該当なしのまとめは数えない（まとめ 0件・期間を選ぶ帯なし・まとめの行なし）', band(w).includes('まとめ 0件') && !band(w).includes('期間を選ぶ') && R(w).querySelectorAll('.k-pimp-digest').length === 0 && !R(w).querySelector('.k-pimp-pre'), band(w));
  ok('P6 ★既定で種目にした名前は帯の下に全部並べる（数と名前）', /新しい種目 5件/.test(autos(w)) && ['股関節ストレッチ', 'フロアアブ', 'ワンレッグルーマニアンデット', 'インクラインプレス', 'ドンキーキック'].every((n) => autos(w).includes(n)), autos(w));
  ok('P1 体の注意は今どおり（止めている＝入れない）', band(w).includes('体の注意 1日（いまは止めています・入れません）'), band(w));
  await sendAll(w);
  const im = sentOf(sent, 'k_importDay');
  ok('P1 ★2日送る', im.length === 2 && im[0].sessionDate === '2026-09-12' && im[1].sessionDate === '2026-09-18', JSON.stringify(im.map((x) => x.sessionDate)));
  const a = itemsOf(im[0] || {}), b = itemsOf(im[1] || {});
  const want1 = [
    '股関節ストレッチ(実施):',
    'フロアアブ:0×10 10×10 10×7→5×7→0×6',
    'ヒップリフト:30×10 50×10+5 80×5! 60×10+5',
    'ルーマニアンデッドリフト:16×12[片手16kgずつ] 16×7[片手16kgずつ]',
    'ワンレッグルーマニアンデット:16×10[片手16kgずつ]',
    'サイドレイズ:1×10 2×10'];
  ok('P2・P3 ★1日目：片手の重さ（16+16→16）・×7 は直前の重さ（片手も引き継ぐ）・ドロップ・できない回・補助', JSON.stringify(a) === JSON.stringify(want1), JSON.stringify(a));
  const want2 = [
    'インクラインプレス:0×10 5×7 5×7 7.5×5',
    'スクワット:20×10 50×5[補助] 45×7[ギリ]',
    'ヒップスラスト:40×10 70×7+8[補助3+5回]',
    'サイドレイズ:3×10+5 3×10!',
    'ルーマニアンデッドリフト:18×7[両足・片手18kgずつ] 16×6[片足・片手16kgずつ] 12×12[片手12kgずつ]',
    'ショルダープレス:2×10[片手2kgずつ] 2×10[片手2kgずつ]',
    'ドンキーキック:60×10[2秒]'];
  ok('P3・P4 ★2日目：×7 は直前の重さ・括弧はセットのメモ・+3+5 は補助の合計＋内訳・フォースド・前置き', JSON.stringify(b) === JSON.stringify(want2), JSON.stringify(b));
  const n1 = (im[0] && im[0].note && im[0].note.body) || '', n2 = (im[1] && im[1].note && im[1].note.body) || '';
  ok('P5 ★回数の読めないセットは数を作らず社内メモの【読めなかった行】へ「種目名:…」（送る本文は NFKC）', n1 === '【読めなかった行】\nサイドレイズ:4×?' && n2.includes('【その日の内容】\n全身') && n2.includes('【読めなかった行】\nドンキーキック:60×?') && !n2.includes('前もも'), JSON.stringify([n1, n2]));
  ok('P1 まとめは送らない', sentOf(sent, 'k_saveHistory').length === 0);
}

// ================= P2・P3・P4 読まない形は今どおり決めること =================
{
  const T = ['=====', '2026/9/20',
    'ショルダープレス', '16+18×10',                 // 左右が違う
    'スクワット', '×20、×20、20×10、×7',            // 最初の ×20 は自重・20×10 の後の ×7 は 20
    'ヒップリフト', '50×10(膝痛)',                  // 括弧に健康の言葉
    'サイドレイズ', '2×10', 'ベンチ20×10',          // 決まった語でない前置き＝前の種目のセットにしない
  ].join('\n');
  const { w, sent } = boot(wk());
  await openImport(w);
  await paste(w, T);
  const gs = groupsTop(w).map((g) => g.textContent);
  ok('P2 ★左右が違う（16+18）は決めること', gs.some((t) => t.includes('16+18×10')), gs.join(' | '));
  ok('P4 ★括弧に健康の言葉は決めること（数字だけ先に入れない）', gs.some((t) => t.includes('50×10(膝痛)')), gs.join(' | '));
  ok('P4 ★決まった語でない前置き（ベンチ20×10）はサイドレイズのセットにしない＝新しい名前「ベンチ」', autos(w).includes('ベンチ'), autos(w) + ' / ' + gs.join(' | '));
  //   決めることを入れないにして送る
  groupsTop(w).forEach((g) => g.querySelector('.k-pimp-drop').click()); await settle();
  await sendAll(w);
  const d = sentOf(sent, 'k_importDay')[0] || {};
  const it = itemsOf(d);
  ok('P3 ★最初の ×20 は自重・20×10 の後の ×7 は 20kg', it.includes('スクワット:0×20 0×20 20×10 20×7'), JSON.stringify(it));
  ok('P4 サイドレイズに 20kg を足さない・ベンチは自分の種目', it.includes('サイドレイズ:2×10') && it.includes('ベンチ:20×10'), JSON.stringify(it));
  ok('P4 ★膝痛の数字も文も送らない', !JSON.stringify(d).includes('膝'), JSON.stringify(d));
}

// ================= P6 既定にしない名前（健康の言葉・名前らしい印・漢字だけ・記号・文）と同じ名前の別の日 =================
{
  const T = ['=====', '2026/9/21',
    '山田太郎',            // 漢字だけ・セットなし
    '体験メニュー',        // 名前らしい印
    '膝の違和感',          // 健康の言葉
    '・肘を上げる',        // 記号で始まる
    'キープしない',        // この日は先頭（提案なし）
    '=====', '2026/9/22',
    'ベンチプレス', '50×10',
    'キープしない',        // 種目の下の文＝種目のメモの提案（この日は記録あり＝入れない日）
  ].join('\n');
  const { w } = boot(wk({ dates: [{ d: '2026-09-22', n: 1 }] }));
  await openImport(w);
  await paste(w, T);
  const gs = groupsTop(w).map((g) => g.textContent);
  ok('P6 ★漢字だけ・名前らしい印・健康の言葉・記号は既定にしない（決めること）', ['山田太郎', '体験メニュー', '膝の違和感', '肘を上げる'].every((n) => gs.some((t) => t.includes(n))) && !/山田|体験|膝|肘/.test(autos(w)), gs.join(' | ') + ' / ' + autos(w));
  ok('P6 ★同じ名前が別の日（入れない日でも）で文として出たら、どの日も既定にしない', gs.some((t) => t.includes('キープしない')) && !autos(w).includes('キープしない'), gs.join(' | ') + ' / ' + autos(w));
  ok('P6 新しい種目は0件＝帯の下の行を出さない', autos(w) === '', autos(w));
}

// ================= P6b 既定は開いて変えられる（入れないにすると送らない） =================
{
  const { w, sent } = boot(wk());
  await openImport(w);
  await paste(w, ['=====', '2026/9/23', '股関節ストレッチ', 'ベンチプレス', '50×10'].join('\n'));
  const tg = R(w).querySelector('.k-pimp-autos button');
  ok('P6b 新しい種目の行は押せる（44px）', !!tg && /44px/.test(tg.getAttribute('style') || ''));
  tg.click(); await settle();
  const g = [...R(w).querySelectorAll('.k-pimp-autos .k-pimp-group')].find((x) => x.textContent.includes('股関節ストレッチ'));
  ok('P6b 開くと［種目にする］が押された状態のカード', !!g && g.querySelector('.k-pimp-ex').getAttribute('aria-pressed') === 'true');
  g.querySelector('.k-pimp-drop').click(); await settle();
  ok('P6b 入れないに変えると新しい種目から外れる', !autos(w).includes('1件'), autos(w));
  await sendAll(w);
  const it = itemsOf(sentOf(sent, 'k_importDay')[0] || {});
  ok('P6b ★入れないにした名前は送らない', JSON.stringify(it) === JSON.stringify(['ベンチプレス:50×10']), JSON.stringify(it));
}

// ================= P6d 箇条書きの行（先頭・提案なし）も既定にしない =================
{
  const { w } = boot(wk());
  await openImport(w);
  await paste(w, ['=====', '2026/9/25', '・カーフ意識', 'ベンチプレス', '50×10'].join('\n'));
  ok('P6d ★箇条書きの行は既定で種目にしない（決めること）', !autos(w).includes('カーフ') && groupsTop(w).some((g) => g.textContent.includes('カーフ意識')), autos(w) + ' / ' + groupsTop(w).map((g) => g.textContent).join(' | '));
}

// ================= P6e 漢字だけの名前は下にセットがあっても既定にしない／名前らしい行の後の ×R は引き継がない =================
{
  const { w, sent } = boot(wk());
  await openImport(w);
  await paste(w, ['=====', '2026/9/26', '山田太郎', '50×10', 'スクワット', '50×10', '田中様', '×10'].join('\n'));
  const gs = groupsTop(w).map((g) => g.textContent);
  ok('P6e ★漢字だけの名前（下にセットあり）は既定にしない（決めること）', !autos(w).includes('山田') && gs.some((t) => t.indexOf('山田太郎') === 0), autos(w) + ' / ' + gs.join(' | '));
  ok('P6e ★名前らしい行の後の ×10 はスクワットの重さを引き継がない（決めること）', gs.some((t) => t.indexOf('×10') === 0), gs.join(' | '));
  groupsTop(w).forEach((g) => g.querySelector('.k-pimp-drop').click()); await settle();
  await sendAll(w);
  const d = sentOf(sent, 'k_importDay')[0] || {};
  ok('P6e 送るのはスクワットの 50×10 だけ（名前も引き継いだ重さも送らない）', JSON.stringify(itemsOf(d)) === JSON.stringify(['スクワット:50×10']) && !/山田|田中/.test(JSON.stringify(d)), JSON.stringify(d));
}

// ================= P6c 既定にできなくなったら既定を外す（この日の文を直して読み直した） =================
{
  const { w, sent } = boot(wk());
  await openImport(w);
  await paste(w, ['=====', '2026/9/24', 'キープしない', 'ベンチプレス', '50×10'].join('\n'));
  ok('P6c 先頭の「キープしない」は既定で種目', autos(w).includes('キープしない'), autos(w));
  const d = await openDay(w, '9/24');
  d.querySelector('.k-pimp-edit').click(); await settle();
  const ta = dayOf(w, '9/24').querySelector('.k-pimp-tedit'); ta.value = 'ベンチプレス\n50×10\nキープしない';
  dayOf(w, '9/24').querySelector('.k-pimp-reparse').click(); await settle();
  ok('P6c ★種目の下の文になったら既定を外して決めることへ（黙って種目にしない）', !autos(w) && groupsTop(w).some((g) => g.textContent.includes('キープしない')) && band(w).includes('記録に入れる 0日'), autos(w) + ' / ' + band(w));
  await sendAll(w).catch(() => {});
  ok('P6c 何も送らない', sentOf(sent, 'k_importDay').length === 0);
}

// ================= P8 記録の画面の読み取る（opts なし）は今どおり =================
{
  const { w } = boot(wk());
  const pm = (t) => JSON.parse(JSON.stringify(w.KarteUI._t.parseMemo(t, '2026-11-06', ['ルーマニアンデッドリフト', 'スクワット', 'サイドレイズ', 'ヒップスラスト'], [])));
  const r1 = pm('ルーマニアンデッドリフト\n16+16×10');
  ok('P8 ★16+16×10 は今どおり下見つきの決めること（items に入れない）', r1.items[0].sets.length === 0 && r1.pending.some((p) => p.kind === 'rule'), JSON.stringify(r1));
  const r2 = pm('スクワット\n50×5(補助)');
  ok('P8 ★(補助) は今どおり括弧の決めること', r2.items[0].sets.length === 0 && r2.pending.some((p) => p.kind === 'paren'), JSON.stringify(r2));
  const r3 = pm('スクワット\n60×10、×10');
  ok('P8 ★60×10、×10 の2つ目は今どおり自重', r3.items[0].sets.length === 2 && r3.items[0].sets[1].w === '', JSON.stringify(r3.items));
  const r4 = pm('ヒップスラスト\n70×7+3+5');
  ok('P8 ★+3+5 は今どおり読まない', r4.items[0].sets.length === 0 && r4.pending.length > 0, JSON.stringify(r4));
  const r5 = pm('サイドレイズ\n3×10、フォースド3×10\n両足18+18×7');
  ok('P8 ★フォースド・前置きは今どおり読まない', r5.items[0].sets.length === 1 && r5.pending.length >= 2, JSON.stringify(r5));
}

console.log(`liff-karte-import-reader: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
