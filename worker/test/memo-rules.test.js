// 設計102 トレーナーのメモの読み方（2026-12-12 オーナー決定・全トレーナー共通）
// 設計104：この検査は札を使わない今の形（MEMO_FUDA='off'）を守る（札の形は liff-karte-memo-fuda.test.js）
//   実行: node worker/test/memo-rules.test.js
//   KARTE_SRC=<古い karte.js> を渡すと、その版で架空のメモを読んだ数だけを出す（前後の比較用・合否は見ない）
//
//   ★語彙表の正本は worker/src/lib/memo-rules.js。ここで次を突き合わせる
//     T1 liff/karte.js の MEMO_VOCAB の写しが正本と同じ値
//     T2 規則（M1〜M15）の1つ1つに、決まった規則で読む検査がある（無い規則は落とす）
//     T3 AI の指示文（AI_SYSTEM_V2）に規則の表の全部の行が在る（表から作る）
//     T4 架空のメモ（実物と同じ書き方の型・数字と言葉は変えた・体の記録は入れない）を記録の画面の読み取る／過去分の取り込みの両方で読み、読めた数を出す（T4b＝第2弾 N1〜N11）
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
  w.__KARTE_MEMO_FUDA = w.__KARTE_MEMO_FUDA || 'off'; w.eval(SRC);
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
  r.pending.filter((p) => p.caution).forEach((p) => props.push({ k: 'caution', t: p.text, at: null }));   // 第2弾 N4：注意することへ（提案しない）
  const names = r.items.map((it) => it.exercise).concat(r.pending.filter((p) => p.kind === 'name' && p.note == null && p.parsed).map((p) => p.parsed.exercise));
  return { ex, props, names };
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
// ================= 第2弾（N1〜N11）の架空のメモ（日付・言葉・数字を変えた同じ型。氏名は「見本様」「テスト様」の架空・体の数値は入れない） =================
const DAY4 = `12/7(月)2回目
温泉入る 買い物 美容院行く
見本様
ヒップスラスト30
スミスベンチ7.5
ブルガリ4
ルーマニアンデッドリフト20グリップあり
ダンベルベントロウ1個10×15
2個10×10
前鋸筋
ブックオープニング 胸が伸びる
要望:上半身を自分でできる種目
情報:腰痛あり`;
const DAY5 = `11/30(月)8:00〜
テスト様
クランチ 肋骨締める意識
ランジ 股関節を折り曲げる
ブルガリアンスクワット5 壁付き
スクワット壁付き 40×10
ベント 10×10
ローイング 12×10
要望：脚の種目を増やしたい
情報:仕事が忙しい`;
const DAY6 = `12/5(土)19:30〜 ジムを移る話 夜は軽めの食事がいい
ヒップスラスト 壁付け 40×10
スミスベンチ7.5
プランク30秒`;
//   X＝数字の無い種目（種目か名前の決定待ちとして出ること）
const EXPECT2 = [
  { day: DAY4, E: { 'ヒップスラスト': ['30×10'], 'スミスマシンベンチプレス': ['7.5×10'], 'ブルガリアンスクワット': ['4×10'], 'ルーマニアンデッドリフト': ['20×10'], 'ダンベルベントロウ': ['10×15', '10×10'] },
    X: ['コンディショニング', 'ブックオープニング'],
    N: [['memo', '2回目'], ['memo', '温泉入る 買い物 美容院行く'], ['setnote', 'グリップあり', '20×10'], ['exnote', '片手'], ['exnote', '両手'], ['exnote', '前鋸筋'], ['exnote', '胸が伸びる'],
      ['memo', '要望:上半身を自分でできる種目'], ['caution', '情報:腰痛あり']] },
  { day: DAY5, E: { 'ブルガリアンスクワット': ['5×10'], 'スクワット': ['40×10'], 'ベント': ['10×10'], 'ローイング': ['12×10'] },
    X: ['クランチ', 'ランジ'],
    N: [['memo', '8:00〜'], ['exnote', '肋骨締める意識'], ['exnote', '股関節を折り曲げる'], ['setnote', '壁付き', '5×10'], ['exnote', '壁付き'], ['memo', '要望：脚の種目を増やしたい'], ['memo', '情報:仕事が忙しい']] },
  { day: DAY6, E: { 'ヒップスラスト': ['40×10'], 'スミスマシンベンチプレス': ['7.5×10'] }, X: [],
    N: [['memo', '19:30〜'], ['memo', 'ジムを移る話 夜は軽めの食事がいい'], ['exnote', '壁付け']] },
];
function score(past, list) {
  let got = 0, all = 0; const miss = [];
  list.forEach((x, d) => {
    const f = flat(run(x.day, past));
    Object.entries(x.E).forEach(([name, sets]) => sets.forEach((st, i) => { all++; if ((f.ex[name] || [])[i] === st) got++; else miss.push(`日${d + 1} ${name}[${i}] 期待 ${st} 実際 ${(f.ex[name] || [])[i]}`); }));
    (x.X || []).forEach((name) => { all++; if (f.names.includes(name)) got++; else miss.push(`日${d + 1} 種目 ${name}`); });
    x.N.forEach(([k, t, at]) => { all++; if (f.props.some((p) => p.k === k && p.t === t && (at == null || p.at === at))) got++; else miss.push(`日${d + 1} 提案 ${k}「${t}」${at ? '→' + at : ''}`); });
  });
  return { got, all, miss };
}
const S1 = score(false, EXPECT), S2 = score(true, EXPECT);
console.log(`   T4 架空のメモ（3日分）：記録の画面の読み取る ${S1.got}/${S1.all}・過去分の取り込み ${S2.got}/${S2.all}`);
if (!COMPARE) ok('T4-1 ★記録の画面の読み取る：期待どおりに全部読める', S1.got === S1.all, S1.miss.join('\n   '));
if (!COMPARE) ok('T4-2 ★過去分の取り込み（opts.past）：期待どおりに全部読める', S2.got === S2.all, S2.miss.join('\n   '));
const S3 = score(false, EXPECT2), S4 = score(true, EXPECT2);
console.log(`   T4b 第2弾の架空のメモ（3日分）：記録の画面の読み取る ${S3.got}/${S3.all}・過去分の取り込み ${S4.got}/${S4.all}`);
if (!COMPARE) ok('T4-3 ★第2弾 記録の画面の読み取る：期待どおりに全部読める', S3.got === S3.all, S3.miss.join('\n   '));
if (!COMPARE) ok('T4-4 ★第2弾 過去分の取り込み：期待どおりに全部読める', S4.got === S4.all, S4.miss.join('\n   '));
//   N5：架空の氏名がどこにも出ない（読み取りの結果の全部の値・両方の読み方）
const NAME_RE = /見本|テスト様/;
if (!COMPARE) [DAY4, DAY5].forEach((d, i) => [false, true].forEach((past) => ok(`T4-N5 ★日${i + 1} 氏名の行が結果のどこにも無い（past=${past}）`, !NAME_RE.test(JSON.stringify(run(d, past))))));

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
  //   設計104 改訂1：数字の無い行の cond の言葉＝コンディショニング・元の言葉は種目のメモの提案。一覧の種目名を含む行（シットアップ）・健康の言葉は当てない
  M15: () => { const a = flat(run('股関節モビリティ', false)), b = flat(run('ポールでアップ', false)), c = run('シットアップ', false), d = flat(run('ストレッチ 膝が痛い', false));
    return a.names.includes('コンディショニング') && a.props.some((p) => p.k === 'exnote' && p.t === '股関節モビリティ') && b.props.some((p) => p.k === 'exnote' && p.t === 'ポールでアップ')
      && c.items[0].exercise === 'シットアップ' && !d.props.some((p) => p.k === 'exnote' && /膝/.test(p.t)); },
  N1: () => { const a = run('12/7(月)2回目\nスクワット\n50×10', false), b = flat(run('11/30(月)8:00〜\nスクワット\n50×10', false));
    return a.date === '2026-12-07' && flat(a).props.some((p) => p.k === 'memo' && p.t === '2回目') && flat(a).ex['スクワット'][0] === '50×10' && b.props.some((p) => p.k === 'memo' && p.t === '8:00〜'); },
  N2: () => { const a = flat(run('12/5(土)19:30〜 ジムを移る話\nスクワット\n50×10', false)), b = flat(run('12/5(土)\n温泉入る 買い物\nスクワット\n50×10', false)), c = flat(run('スクワット\n50×10\n温泉入る 買い物', false));
    return a.props.some((p) => p.k === 'memo' && p.t === 'ジムを移る話') && b.props.some((p) => p.k === 'memo' && p.t === '温泉入る 買い物') && b.ex['スクワット'][0] === '50×10' && !c.props.some((p) => p.k === 'memo'); },
  N3: () => one('スクワット\n50×10\n要望:脚の種目を増やしたい').props.some((p) => p.k === 'memo' && p.t === '要望:脚の種目を増やしたい'),
  N4: () => { const a = run('情報:腰痛あり', false), b = one('情報:仕事が忙しい'); return a.pending.length === 1 && a.pending[0].caution === true && !a.pending[0].propose && b.props.some((p) => p.k === 'memo' && p.t === '情報:仕事が忙しい'); },
  N5: () => { const a = run('12/7(月)\n見本様\nスクワット\n50×10', false); return !NAME_RE.test(JSON.stringify(a)) && flat(a).ex['スクワット'][0] === '50×10'; },
  N6: () => { const a = one('ヒップスラスト30'), b = one('ルーマニアンデッドリフト20グリップあり'), c = one('スミスベンチ7.5');
    return a.ex['ヒップスラスト'][0] === '30×10' && b.ex['ルーマニアンデッドリフト'][0] === '20×10' && b.props.some((p) => p.k === 'setnote' && p.t === 'グリップあり' && p.at === '20×10') && c.ex['スミスマシンベンチプレス'][0] === '7.5×10'; },
  N7: () => { const a = one('ダンベルベントロウ1個10×15\n2個10×10'), b = one('スクワット\n2個20×10');
    return a.ex['ダンベルベントロウ'].join(' ') === '10×15 10×10' && a.props.some((p) => p.k === 'exnote' && p.t === '片手') && a.props.some((p) => p.k === 'exnote' && p.t === '両手')
      && b.ex['スクワット'][0] === '20×10' && b.props.some((p) => p.k === 'exnote' && p.t === '両手') && !b.props.some((p) => p.k === 'setnote'); },
  N8: () => { const a = one('スクワット壁付き 40×10'), b = one('ヒップスラスト 壁付け 40×10');
    return a.ex['スクワット'][0] === '40×10' && a.props.some((p) => p.k === 'exnote' && p.t === '壁付き') && b.ex['ヒップスラスト'][0] === '40×10' && b.props.some((p) => p.k === 'exnote' && p.t === '壁付け'); },
  N9: () => { const a = one('ブルガリ4'), b = one('ブルガリ 20×10'), c = run('ベント 10×10', false), d = run('ローイング 12×10', false);
    return a.ex['ブルガリアンスクワット'][0] === '4×10' && b.ex['ブルガリアンスクワット'][0] === '20×10' && c.items.length === 0 && c.pending[0].parsed.exercise === 'ベント' && d.items.length === 0 && d.pending[0].parsed.exercise === 'ローイング'; },
  N10: () => { const a = flat(run('前鋸筋', false)), b = run('腹筋', false); return a.names.includes('コンディショニング') && a.props.some((p) => p.k === 'exnote' && p.t === '前鋸筋') && !flat(b).names.includes('コンディショニング'); },
  N11: () => { const a = flat(run('ブックオープニング 胸が伸びる', false)), b = one('ランジ 股関節を折り曲げる');
    return a.names.includes('ブックオープニング') && a.props.some((p) => p.k === 'exnote' && p.t === '胸が伸びる') && b.props.some((p) => p.k === 'exnote' && p.t === '股関節を折り曲げる'); },
  //   設計105：×0＝挙がらず（回数0）。+1 は補助・→ の前後の ×0 はドロップにしない・×0 にドロップ（+重さ×回数）は読まない
  M16: () => { const a = one('ベンチプレス\n100×0'), b = one('ベンチプレス\n100×0+1'), c = one('ベンチプレス\n100×1→105×0\n100×5→80×0\n100×0→90×1'), d = run('ベンチプレス\n100×0+90×1', false);
    return a.ex['ベンチプレス'][0] === '100×0' && b.ex['ベンチプレス'][0] === '100×0+1' && c.ex['ベンチプレス'].join(' ') === '100×1 105×0 100×5 80×0 100×0 90×1'
      && !(d.items[0] && d.items[0].sets.length); },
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
//   第2弾：N5 の取りこぼし・N6 の取り違え（関門② の見る所）
{
  const all = (t) => [false, true].map((past) => JSON.stringify(run(t, past))).join('');
  ok('T2-N5b ★2つ目の日付の後ろの氏名の行も残さない', !NAME_RE.test(all('12/7(月)\nスクワット\n50×10\n12/8(火)\n見本様\nスクワット\n60×10')));
  ok('T2-N5c ★▽ の下の「・見本様」も残さない', !NAME_RE.test(all('スクワット\n50×10\n▽ ・見本様 ・外食は弁当で')) && one('スクワット\n50×10\n▽ ・見本様 ・外食は弁当で').props.some((p) => p.t === '外食は弁当で'));
  ok('T2-N5g ★「さま」・句点つきも残さない（関門②）', !NAME_RE.test(all('見本さま\nスクワット\n50×10').replace(/テスト/g, '')) && !/見本/.test(all('見本様。\nスクワット\n50×10')) && !/見本/.test(all('見本さま\nスクワット\n50×10')));
  const SAMA = '様';   // ★あいさつの語を「漢字＋様」と続けて書かない（no-real-names の検出に当てない）
  ok('T2-N5h ★あいさつ・ひらがなの語は捨てない（お疲れ・おつかれさま・ご馳走・ありがとさま）', ['お疲れ' + SAMA, 'おつかれさま', 'ご馳走' + SAMA, 'ありがとさま'].every((t) => run('スクワット\n50×10\n' + t, false).pending.some((p) => p.text === t)));
  ok('T2-N5d ★姓と名の間に空白・全角の様も残さない', !NAME_RE.test(all('見本　花子様\nスクワット\n50×10')) && !NAME_RE.test(all('見本 様\nスクワット\n50×10')));
  ok('T2-N5e 氏名の行の直後の数値は前の種目に足さない（sealed）', one('スクワット\n50×10\n見本様\n60×10').ex['スクワット'].join(' ') === '50×10');
  ok('T2-N5f 「〇〇様」で始まる文（様＋続き）は今どおり（捨てる提案・名前の部分は〇〇）', (() => { const r = run('見本様1回目', false); return r.pending[0].propose === 'drop' && r.pending[0].masked === '〇〇様1回目'; })());
  const noSet = (t) => { const f = one(t); return !Object.values(f.ex).some((v) => v.length); };
  ok('T2-N6b ★× の無い数字を重さにしない：30秒・3セット・30回・30キロ・30°・30個', ['プランク30秒', 'レッグプレス3セット', 'ヒップスラスト30回', 'ヒップスラスト30キロ', 'スクワットスミス30°', 'ヒップスラスト3個'].every(noSet));
  ok('T2-N6c ★一覧に無い名前＋数字は重さにしない（レベル3・トレ前2時間）', ['レベル3', 'ステップ2', 'トレ前2時間前に食事'].every(noSet));
  ok('T2-N6d ★空白を挟んだ数字・後ろにさらに数字・健康の言葉は今どおり', ['ヒップスラスト 30', 'ヒップスラスト30 3セット', 'ヒップスラスト30 膝が痛い'].every(noSet));
  ok('T2-N6e ★日付の見出しの後ろの数字は重さにしない（12/7(月) 50×10 は見出しにしない）', run('12/7(月) 50×10', false).date === null);
  ok('T2-N7b 2個の後ろに数字が無ければ読まない（ダンベル2個）', !one('ダンベル2個').props.some((p) => p.t === '両手'));
  const tbl = Object.fromEntries(T.EXERCISE_TABLE.flatMap((r) => r[2].map((a) => [a, r[0]])));
  ok('T1b ★略し方（MEMO_VOCAB.abbr）は共有の種目一覧の別名と同じ行き先', Object.entries(RULES.MEMO_VOCAB.abbr).every(([a, to]) => tbl[a] === to));
}

// ================= T3 AI の指示文 =================
{
  const { AI_SYSTEM_V2 } = await import('../src/routes/karte-ai-v2.js');
  const l8 = AI_SYSTEM_V2.split('\n').find((l) => l.startsWith('8. ')) || '';
  ok('T3-1 ★指示文の 8. に規則の表の全部の行（書き方と読み方）が在る', RULES.MEMO_RULES.every((x) => l8.includes(`「${x.write}」＝${x.ai}`)), l8.slice(0, 200));
  ok('T3-2 ★▽ から下はお客様の欄（member_message・member_todo）に書かない', /▽.*member_message・member_todo には書かない/.test(l8));
  const { AI_BUILD } = await import('../src/routes/karte-ai.js');
  ok('T3-3 版の印 AI_BUILD が 2026-12-15a 設計105（M16）', AI_BUILD.startsWith('2026-12-15a 設計105'));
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
  w.__KARTE_MEMO_FUDA = w.__KARTE_MEMO_FUDA || 'off'; w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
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
  btn(R(), 'ルールで振り分ける').click(); await settle();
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

// ================= T6 第2弾を入口から（貼る → 読み取る → 提案どおりに決める → 注意することは捨てる → 記録の画面に入れる → 保存） =================
{
  const b64u = (x) => Buffer.from(x).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const jwt = b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window, sent = [], logs = [];
  w.idToken = jwt; w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = (...a) => { logs.push(a.map(String).join(' ')); }; });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r = { success: true };
    if (body.action === 'k_training') r = { success: true, karteSchema: 33, sessions: [], best: [] };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_addTraining') r = { success: true, sessionId: 'N1', rev: 1 };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_MEMO_FUDA = w.__KARTE_MEMO_FUDA || 'off'; w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
  const R = () => w.document.getElementById('karteRoot');
  const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const b0 = btn(R(), '＋ 今日の記録'); if (b0) { b0.click(); await settle(); }
  R().querySelector('button.k-impgo').click(); await settle();
  const MEMO = `12/7(月)2回目
見本様
ヒップスラスト30
ブルガリ4
ルーマニアンデッドリフト20グリップあり
要望:上半身を自分でできる種目
情報:腰痛あり`;
  const ta = R().querySelector('textarea[aria-label="メモを貼る"]'); ta.value = MEMO; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(), 'ルールで振り分ける').click(); await settle();
  const cards = [...R().querySelectorAll('.k-impcard')];
  ok('T6-1 ★N5：読み取った後の画面（カード）に氏名が出ない', cards.length > 0 && !cards.some((c) => /見本/.test(c.textContent)), cards.map((c) => c.textContent).join(' | '));
  const cc = cards.find((c) => c.textContent.includes('情報:腰痛あり'));
  ok('T6-2 ★N4：健康の言葉の「情報:」は「注意すること」へ・ボタンは捨てるだけ', !!cc && cc.textContent.includes('体のことは「注意すること」へ') && [...cc.querySelectorAll('button')].map((b) => b.textContent).join('|') === '捨てる', cc && cc.textContent);
  const pb = btn(R(), '提案どおりに決める');
  ok('T6-3 提案どおりに決める（3件：何回目・セットのメモ・要望）', !!pb && pb.textContent === '提案どおりに決める（3件）', pb && pb.textContent);
  if (pb) { pb.click(); await settle(); const box = R().querySelector('.k-impplanbox'); ok('T6-4 ★計画に健康の言葉・氏名が出ない', !!box && !/腰痛|見本/.test(box.textContent)); const go = box && btn(box, 'この内容で決める'); if (go) { go.click(); await settle(); } }
  const cc2 = [...R().querySelectorAll('.k-impcard')].find((c) => c.textContent.includes('情報:腰痛あり'));
  if (cc2) { btn(cc2, '捨てる').click(); await settle(); }
  const into = btn(R(), '記録の画面に入れる');
  ok('T6-5 全部決まり、記録の画面に入れる が押せる', !!into && !into.disabled);
  if (into) { into.click(); await new Promise((r) => setTimeout(r, 40)); await settle(); }
  const d = JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1') || 'null');
  ok('T6-6 ★社内メモに何回目と要望が入り、健康の言葉・氏名は入らない', !!d && /2回目/.test(d.memo || '') && /要望:上半身を自分でできる種目/.test(d.memo || '') && !/腰痛|見本/.test(JSON.stringify(d)), d && d.memo);
  const sv = btn(R(), '保存する'); if (sv) { sv.click(); await settle(); }
  const add = sent.filter((x) => x.action === 'k_addTraining');
  const got = add.length === 1 ? add[0].items.map((it) => it.exercise + ':' + it.sets.map((st) => st.weight + '×' + st.reps + (st.note ? '[' + st.note + ']' : '')).join(' ')).join(' / ') : 'no save';
  ok('T6-7 ★保存の本文：数字1つ＝重さ×10回・ブルガリ＝ブルガリアンスクワット・グリップありはセットのメモ', got === 'ヒップスラスト:30×10 / ブルガリアンスクワット:4×10 / ルーマニアンデッドリフト:20×10[グリップあり]', got);
  ok('T6-8 ★N5：送った全部・端末の保存・console に氏名が無い', !/見本/.test(JSON.stringify(sent)) && !/見本/.test(JSON.stringify(Object.fromEntries(Object.keys(w.localStorage).map((k) => [k, w.localStorage.getItem(k)])))) && !logs.some((l) => /見本/.test(l)));
}

// ================= T7 関門②：AI へ送る文にも「〇〇様」だけの行を入れない（AIで振り分ける・同意あり） =================
{
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window, sent = [];
  const b64u = (x) => Buffer.from(x).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  w.idToken = b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true; w.__karteReload = () => {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = () => {}; });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); sent.push(body);
    let r = { success: true };
    if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: true, aiConsent: 'agreed', sessions: [], best: [] };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else if (body.action === 'k_aiDraft') r = { success: false, code: 'AI_OFF' };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.__KARTE_MEMO_FUDA = w.__KARTE_MEMO_FUDA || 'off'; w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
  const R = () => w.document.getElementById('karteRoot');
  const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const b0 = btn(R(), '＋ 今日の記録'); if (b0) { b0.click(); await settle(); }
  R().querySelector('button.k-impgo').click(); await settle();
  const ta = R().querySelector('textarea[aria-label="メモを貼る"]');
  ta.value = '12/7(月)\n見本さま\nヒップスラスト30\n見本 花子様。'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  const ab = R().querySelector('button.k-impai'); if (ab) { ab.click(); await new Promise((r) => setTimeout(r, 30)); await settle(); }
  const ai = sent.filter((x) => x.action === 'k_aiDraft');
  ok('T7-1 ★N5：AI へ送る文に氏名だけの行が無い（ほかの行は送る）', ai.length === 1 && !/見本/.test(ai[0].text) && ai[0].text === '12/7(月)\nヒップスラスト30', JSON.stringify(ai.map((x) => x.text)));
}

console.log(`memo-rules: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
