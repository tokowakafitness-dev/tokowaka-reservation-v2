// 設計102 トレーナーのメモの読み方（2026-12-12 オーナー決定・全トレーナー共通）
//   実行: node worker/test/memo-rules.test.js
//   KARTE_SRC=<古い karte.js> を渡すと、その版で架空のメモを読んだ数だけを出す（前後の比較用・合否は見ない）
//
//   ★語彙表の正本は worker/src/lib/memo-rules.js。ここで次を突き合わせる
//     T1 liff/karte.js の MEMO_VOCAB の写しが正本と同じ値
//     T2 規則（M1〜M15）の1つ1つに、決まった規則で読む検査がある（無い規則は落とす）
//     T3 AI の指示文（AI_SYSTEM_V2）に規則の表の全部の行が在る（表から作る）
//     T4 架空のメモ（実物と同じ書き方の型・数字と言葉は変えた・体の記録は入れない）を記録の画面の読み取る／過去分の取り込みの両方で読み、読めた数を出す
//     T5 入口から：記録の画面 → 音声・メモから取り込む → 貼る → 読み取る → 提案どおりに決める → 記録の画面に入れる → 保存、の本文を値で見る
//   ★名前・メモは架空の値だけ（実在の会員の名前・会話を書かない）

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const COMPARE = !!process.env.KARTE_SRC;
const SRC = readFileSync(COMPARE ? process.env.KARTE_SRC : join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

function bootPure() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' });
  const w = dom.window;
  w.state = { trainerId: 'T1' }; w.alert = () => {}; w.fetch = async () => ({ json: async () => ({ success: true }) });
  w.eval(SRC);
  return w.KarteUI._t;
}
const T = bootPure();
const AUTO = T.EXERCISE_TABLE.map((r) => r[0]);
const run = (text, past) => JSON.parse(JSON.stringify(T.parseMemo(text, '2026-12-12', AUTO, [], past ? { past: true } : undefined)));

//   比べやすい書き方：重さ×回数（自重は 0）・+補助・[セットのメモ]・→ドロップ
const segS = (s) => `${s.w === '' ? '0' : s.w}×${s.r}${s.assist != null ? '+' + s.assist : ''}`;
const setS = (s) => segS(s) + (s.drops || []).map((d) => '→' + segS(d)).join('') + (s.note ? '[' + s.note + ']' : '');
/** 読んだ結果を「種目 → セットの並び」と「提案（種類・文・宛先のセット）」に平らにする。名前の決定待ちの下見も種目として数える（決めれば入る） */
function flat(r) {
  const ex = {}, bySq = {};
  const put = (name, sets) => { ex[name] = (ex[name] || []).concat(sets.map(setS)); sets.forEach((s) => { bySq[s.sq] = setS(s); }); };
  r.items.forEach((it) => put(it.exercise, it.sets));
  r.pending.forEach((p) => { if (p.kind === 'name' && p.note == null && p.parsed) put(p.parsed.exercise, p.parsed.sets || []); });
  const props = r.pending.filter((p) => p.propose).map((p) => ({ k: p.propose, t: p.propose === 'exnote' && p.note != null ? p.note : p.text, at: p.propose === 'setnote' ? bySq[p.setSq] : null }));
  return { ex, props };
}

// ================= 架空のメモ（実物の型：数字と言葉を変えた。食事の数値など体の記録は入れない） =================
const DAY1 = `ほぐし　前もも、お尻
股関節モビリティ
クラムシェル(アブダクション)赤チューブ×15(手で荷重)+15 ・膝が開きにくい
ヒップスラスト 赤チューブ 30×20 骨盤の後傾を見る
70×10+4軽く補助 最大収縮
75×10+4→40×10 ・効いている
ルーマニアンバーベル 20×10 ポーズ1秒
35×8
35×10 ベルトあり
▽ ・まずは記録から ・大会の話`;
const DAY2 = `ポールでアップ
胸椎モビリティ
ワイドスクワット
スミススクワット →30×10 ベルト
50×10 しゃがみきれない
60×10軽めの補助4回くらい 深さ良い
ラットプルダウン マグ中 下制意識25×20
35×15
40×10+4少し雑になる
シーテッドロウ vグリップ 25×20 30×20 ・とにかく引き切る
フェイスプル12×20 3セット30s
▽ ・外食は弁当で`;
const DAY3 = `コンディショニング ・胸椎ストレッチ
エクスターナルローテーション ・両手×15
ベンチプレス 20×10→40×3→60×2 ・スピード意識
67.5×2 ・脚を使う
67.5×1+2 ・崩れても押す
足上げベンチ 55×7
55×4+3 ・胸を張る
ディップス ×15 ・軽い
+15×10 ・もう少し下ろせる
+15×6+4 ・ストレッチ
インクラインプレス ・スミス30℃ 25×20 ・軽めの補助
35×7+3
ダンベルフライ 10×7+3
10×6+3→5×5+5 ・肘を外に`;
//   期待する読み方（オーナーの規則どおり）。E＝種目ごとのセット、N＝提案（setnote は宛先のセットまで）
const EXPECT = [
  { day: DAY1, E: {
    'クラムシェル(アブダクション)': ['0×15→0×15[15回徒手負荷、15回ハーフレンジ]'],
    'ヒップスラスト': ['30×20', '70×10+4', '75×10+4→40×10'],
    'ルーマニアンバーベル': ['20×10', '35×8', '35×10'] },
    N: [['exnote', '赤チューブ'], ['setnote', '膝が開きにくい', '0×15→0×15[15回徒手負荷、15回ハーフレンジ]'], ['setnote', '骨盤の後傾を見る', '30×20'],
      ['setnote', '軽く補助 最大収縮', '70×10+4'], ['setnote', '効いている', '75×10+4→40×10'], ['setnote', 'ポーズ1秒', '20×10'], ['setnote', 'ベルトあり', '35×10'],
      ['memo', 'まずは記録から'], ['memo', '大会の話']] },
  { day: DAY2, E: {
    'スミススクワット': ['30×10', '50×10', '60×10+4'],
    'ラットプルダウン': ['25×20', '35×15', '40×10+4'],
    'シーテッドロウ': ['25×20', '30×20'],
    'フェイスプル': ['12×20', '12×20', '12×20'] },
    N: [['setnote', 'ベルト', '30×10'], ['setnote', 'しゃがみきれない', '50×10'], ['setnote', '軽めの補助4回くらい 深さ良い', '60×10+4'], ['exnote', 'マグ中 下制意識'],
      ['setnote', '少し雑になる', '40×10+4'], ['exnote', 'vグリップ'], ['setnote', 'とにかく引き切る', '30×20'], ['memo', 'フェイスプル：休憩30s'], ['memo', '外食は弁当で']] },
  { day: DAY3, E: {
    'エクスターナルローテーション': ['0×15'],
    'ベンチプレス': ['20×10', '40×3', '60×2', '67.5×2', '67.5×1+2'],
    '足上げベンチ': ['55×7', '55×4+3'],
    'ディップス': ['0×15', '15×10[加重15kg]', '15×6+4[加重15kg]'],
    'インクラインプレス': ['25×20', '35×7+3'],
    'ダンベルフライ': ['10×7+3', '10×6+3→5×5+5'] },
    N: [['exnote', '胸椎ストレッチ'], ['exnote', '両手'], ['setnote', 'スピード意識', '60×2'], ['setnote', '脚を使う', '67.5×2'], ['setnote', '崩れても押す', '67.5×1+2'],
      ['setnote', '胸を張る', '55×4+3'], ['setnote', '軽い', '0×15'], ['setnote', 'もう少し下ろせる', '15×10[加重15kg]'], ['setnote', 'ストレッチ', '15×6+4[加重15kg]'],
      ['exnote', 'スミス30°'], ['setnote', '軽めの補助', '25×20'], ['setnote', '肘を外に', '10×6+3→5×5+5']] },
];
function score(past) {
  let got = 0, all = 0; const miss = [];
  EXPECT.forEach((x, d) => {
    const f = flat(run(x.day, past));
    Object.entries(x.E).forEach(([name, sets]) => sets.forEach((st, i) => { all++; if ((f.ex[name] || [])[i] === st) got++; else miss.push(`日${d + 1} ${name}[${i}] 期待 ${st} 実際 ${(f.ex[name] || [])[i]}`); }));
    x.N.forEach(([k, t, at]) => { all++; if (f.props.some((p) => p.k === k && p.t === t && (at == null || p.at === at))) got++; else miss.push(`日${d + 1} 提案 ${k}「${t}」${at ? '→' + at : ''}`); });
  });
  return { got, all, miss };
}
const S1 = score(false), S2 = score(true);
console.log(`   T4 架空のメモ（3日分）：記録の画面の読み取る ${S1.got}/${S1.all}・過去分の取り込み ${S2.got}/${S2.all}`);
if (!COMPARE) ok('T4-1 ★記録の画面の読み取る：期待どおりに全部読める', S1.got === S1.all, S1.miss.join('\n   '));
if (!COMPARE) ok('T4-2 ★過去分の取り込み（opts.past）：期待どおりに全部読める', S2.got === S2.all, S2.miss.join('\n   '));

// ================= T1 語彙表の写し =================
const RULES = await import('../src/lib/memo-rules.js');
if (!COMPARE) ok('T1 ★liff/karte.js の MEMO_VOCAB が正本（memo-rules.js）と同じ値', JSON.stringify(JSON.parse(JSON.stringify(T.MEMO_VOCAB))) === JSON.stringify(RULES.MEMO_VOCAB), JSON.stringify(T.MEMO_VOCAB));

// ================= T2 規則ごとの決まった規則の読み方 =================
const one = (t) => flat(run(t, false));
const CHECKS = {
  M1: () => one('ベンチプレス\n80×10').ex['ベンチプレス'][0] === '80×10',
  M2: () => one('ディップス\n×20').ex['ディップス'][0] === '0×20',
  M3: () => one('ベンチプレス\n80×10+5').ex['ベンチプレス'][0] === '80×10+5',
  M4: () => { const f = one('ディップス\n+20×10\n+20×6+4'); return f.ex['ディップス'].join(' ') === '20×10[加重20kg] 20×6+4[加重20kg]'; },
  M5: () => { const a = one('ベンチプレス\n85×10+5→45×10\n20×10→50×3→70×2'); return a.ex['ベンチプレス'].join(' ') === '85×10+5→45×10 20×10 50×3 70×2'; },
  M6: () => { const r = run('スミスマシンスクワット →40×10', false); return r.items[0] && r.items[0].exercise === 'スミスマシンスクワット' && r.items[0].sets.map(setS).join(' ') === '40×10'; },
  M7: () => { const f = one('フェイスプル\n15×20 3セット30s'); return f.ex['フェイスプル'].join(' ') === '15×20 15×20 15×20' && f.props.some((p) => p.k === 'memo' && p.t === 'フェイスプル：休憩30s'); },
  M8: () => { const f = one('スクワット\n70×10軽めの補助5回くらい'); return f.ex['スクワット'][0] === '70×10+5' && f.props.some((p) => p.k === 'setnote' && p.t === '軽めの補助5回くらい'); },
  M9: () => { const a = one('ヒップスラスト 赤チューブ 30×20'), b = one('ラットプルマグ中 下制意識30×20'); return a.ex['ヒップスラスト'][0] === '30×20' && a.props.some((p) => p.k === 'exnote' && p.t === '赤チューブ') && !!b.ex['ラットプル'] && b.props.some((p) => p.k === 'exnote' && p.t === 'マグ中 下制意識'); },
  M10: () => one('クラムシェル青赤チューブ×20(手で荷重)+20').ex['クラムシェル'][0] === '0×20→0×20[20回徒手負荷、20回ハーフレンジ]',
  M11: () => { const f = one('ベンチプレス 85×10 ・効いている\nダンベルフライ ・足を載せる 12×7'); return f.props.some((p) => p.k === 'setnote' && p.t === '効いている' && p.at === '85×10') && f.props.some((p) => p.k === 'exnote' && p.t === '足を載せる') && f.ex['ダンベルフライ'][0] === '12×7'; },
  M12: () => one('デッドリフト\n40×10 ベルトあり').props.some((p) => p.k === 'setnote' && p.t === 'ベルトあり' && p.at === '40×10'),
  M13: () => { const r = run('スクワット\n50×10\n▽ ・外食は弁当で\n80×10', false); return r.items[0].sets.length === 1 && r.pending.filter((p) => p.propose === 'memo').map((p) => p.text).join('|') === '外食は弁当で|80×10'; },
  M14: () => one('シーテッドロウ\n30×20 35×20').ex['シーテッドロウ'].join(' ') === '30×20 35×20',
  M15: () => { const r = run('股関節モビリティ', false); return r.items.length === 0 && r.pending.length === 1 && r.pending[0].kind === 'name' && r.pending[0].parsed.sets.length === 0; },
};
const t2ok = [];
RULES.MEMO_RULES.forEach((x) => {
  ok(`T2 ${x.id} に決まった規則の検査がある`, typeof CHECKS[x.id] === 'function');
  let v = false, e = '';
  try { v = CHECKS[x.id] ? CHECKS[x.id]() : false; } catch (err) { e = String(err); }
  if (v === true) t2ok.push(x.id);
  if (!COMPARE) ok(`T2 ${x.id}「${x.write}」＝${x.read}`, v === true, e);
});
console.log(`   T2 規則ごとに読める：${t2ok.length}/${RULES.MEMO_RULES.length}（${t2ok.join('・')}）`);
if (COMPARE) process.exit(0);
//   補助の +N と取り違えない（M10 の判定）：重さのあるセット・括弧の無い自重の +N は今どおり補助
ok('T2-M10b 重さのあるセットの（やり方）+5 は今どおり（ハーフレンジにしない）', !(one('ベンチプレス\n80×10(軽く)+5').ex['ベンチプレス'] || []).some((s) => s.includes('ハーフレンジ')));
ok('T2-M10c 括弧の無い ×20+5 は今どおり補助5回', one('ディップス\n×20+5').ex['ディップス'][0] === '0×20+5');
ok('T2-M10d 括弧の中に健康の言葉ならハーフレンジにしない（決めること）', !(one('ディップス\n×20(痛い)+5').ex['ディップス'] || []).some((s) => s.includes('ハーフレンジ')));
ok('T2-M4b 行頭の +5 だけ（重さ×回数が続かない）はセットにしない', (one('ディップス\n+5').ex['ディップス'] || []).length === 0);
ok('T2-M5b 重さの無い段（自重）を挟む → は別のセット', one('ディップス\n×15→×10').ex['ディップス'].join(' ') === '0×15 0×10');
ok('T2-M7b ★「3セット目」は3セットにしない（関門② 重大）', one('スクワット\n80×10 3セット目').ex['スクワット'].join(' ') === '80×10');
ok('T2-M8b ★別の文の「補助5回」は補助の回数にしない（関門② 重大）', one('スクワット\n80×10 フォーム確認。補助5回').ex['スクワット'][0] === '80×10');
ok('T2-M8c セットの直後に空白を挟んだ「補助5回」は補助', one('スクワット\n80×10 補助5回').ex['スクワット'][0] === '80×10+5');
ok('T2-M13b ▽ の下でも健康の言葉の行は社内メモを提案しない（I55）', !run('スクワット\n50×10\n▽ ・膝が痛い', false).pending.some((p) => p.propose));

// ================= T3 AI の指示文 =================
{
  const { AI_SYSTEM_V2 } = await import('../src/routes/karte-ai-v2.js');
  const l8 = AI_SYSTEM_V2.split('\n').find((l) => l.startsWith('8. ')) || '';
  ok('T3-1 ★指示文の 8. に規則の表の全部の行（書き方と読み方）が在る', RULES.MEMO_RULES.every((x) => l8.includes(`「${x.write}」＝${x.ai}`)), l8.slice(0, 200));
  ok('T3-2 ★▽ から下はお客様の欄（member_message・member_todo）に書かない', /▽.*member_message・member_todo には書かない/.test(l8));
  const { AI_BUILD } = await import('../src/routes/karte-ai.js');
  ok('T3-3 版の印 AI_BUILD が 2026-12-12a 設計102', AI_BUILD.startsWith('2026-12-12a 設計102'));
}

// ================= T5 入口から通す（記録の画面 → 音声・メモから取り込む → 保存） =================
{
  const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const jwt = b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window, sent = [];
  w.idToken = jwt; w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = () => {}; });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r = { success: true };
    if (body.action === 'k_training') r = { success: true, karteSchema: 33, sessions: [], best: [] };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_addTraining') r = { success: true, sessionId: 'N1', rev: 1 };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
  const R = () => w.document.getElementById('karteRoot');
  const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const b0 = btn(R(), '＋ 今日の記録'); if (b0) { b0.click(); await settle(); }
  R().querySelector('button.k-impgo').click(); await settle();
  const MEMO = `ディップス ×15 ・軽い
+15×10 ・もう少し下ろせる
ベンチプレス 20×10→40×3→60×2
ダンベルフライ 10×6+3→5×5+5 ・肘を外に
ヒップスラスト 赤チューブ 30×20 骨盤を見る
60×10軽めの補助4回くらい
フェイスプル12×20 3セット30s
▽ ・外食は弁当で`;
  const ta = R().querySelector('textarea[aria-label="メモを貼る"]'); ta.value = MEMO; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(), '読み取る').click(); await settle();
  const pb = btn(R(), '提案どおりに決める');
  ok('T5-1 提案どおりに決めるが出る（メモ・器具・社内メモの提案 8件）', !!pb && pb.textContent === '提案どおりに決める（8件）', pb && pb.textContent);
  if (pb) { pb.click(); await settle(); const go = btn(R().querySelector('.k-impplanbox'), 'この内容で決める'); if (go) { go.click(); await settle(); } }
  const into = btn(R(), '記録の画面に入れる');
  ok('T5-2 全部決まり、記録の画面に入れる が押せる', !!into && !into.disabled);
  if (into) { into.click(); await new Promise((r) => setTimeout(r, 40)); await settle(); }
  const d = JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1') || 'null');
  ok('T5-3 ★社内メモに休憩と ▽ の下の文が入る', !!d && /フェイスプル：休憩30s/.test(d.memo || '') && /外食は弁当で/.test(d.memo || ''), d && d.memo);
  const sv = btn(R(), '保存する'); if (sv) { sv.click(); await settle(); }
  const add = sent.filter((x) => x.action === 'k_addTraining');
  const want = [
    { exercise: 'ディップス', sets: [{ weight: 0, reps: 15, note: '軽い' }, { weight: 15, reps: 10, note: '加重15kg・もう少し下ろせる' }] },
    { exercise: 'ベンチプレス', sets: [{ weight: 20, reps: 10 }, { weight: 40, reps: 3 }, { weight: 60, reps: 2 }] },
    { exercise: 'ダンベルフライ', sets: [{ weight: 10, reps: 6, note: '肘を外に', assist: 3, drops: [{ weight: 5, reps: 5, assist: 5 }] }] },
    { exercise: 'ヒップスラスト', sets: [{ weight: 30, reps: 20, note: '骨盤を見る・赤チューブ' }, { weight: 60, reps: 10, note: '軽めの補助4回くらい', assist: 4 }] },
    { exercise: 'フェイスプル', sets: [{ weight: 12, reps: 20 }, { weight: 12, reps: 20 }, { weight: 12, reps: 20 }] }];
  const norm = (items) => (items || []).map((it) => ({ exercise: it.exercise, sets: it.sets.map((s) => { const o = {}; Object.keys(s).sort().forEach((k) => { o[k] = s[k]; }); return o; }) }));
  ok('T5-4 ★保存の本文：加重のメモ・→のドロップとアップ・文の補助・器具のメモ・3セット', add.length === 1 && JSON.stringify(norm(add[0].items)) === JSON.stringify(norm(want)), add.length ? JSON.stringify(add[0].items) : 'no save');
  ok('T5-5 ★原文（メモの行）は送信に残らない（I63）', !JSON.stringify(sent).includes('3セット30s') && !JSON.stringify(sent).includes('▽'));
}

console.log(`memo-rules: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
