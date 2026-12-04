// 設計75 P1：作業依頼 remaining {payP1} の読むだけの口
//   実行: node worker/test/gas-pay-p1.test.js
//   入口（_ejRun('remaining', {payP1:true})）から通す。返すのは支払い方の値ごとの件数と決済ログの見出し・最新の日付・行数だけ
//   ★氏名・メール・電話・長い自由文・金額の明細が返らないこと
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EJ = readFileSync(join(process.env.GAS_DIR || join(ROOT, 'gas'), 'EdgeJob.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

const NAMES = ['テスト 太郎', 'テスト花子'];
const H = ['タイムスタンプ', 'お客様名', '単価', 'お支払い方法', 'メールアドレス'];
const V = [
  ['2026/11/01', 'テスト 太郎', 16500, 'カード継続', 'x@example.com'],
  ['2026/11/02', 'テスト花子', 22000, 'カード継続', ''],
  ['2026/11/03', '見本 三郎', 16500, '振込', ''],
  ['2026/11/04', '見本 四郎', 16500, 'テスト花子の家族が振込', ''],     // 名前を含む値 → 伏せる
  ['2026/11/05', '見本 五郎', 16500, 'pay@example.com', ''],          // メールらしい → 伏せる
  ['2026/11/06', '見本 六郎', 16500, '090-0000-0000', ''],             // 電話らしい → 伏せる
  ['2026/11/07', '見本 七郎', 16500, 'あ'.repeat(30), ''],             // 長い自由文 → 伏せる
  ['2026/11/08', '見本 八郎', 16500, '', ''],                          // 空
  ['', '', '', '', ''],                                                 // 空の行は数えない
];
const LH = ['受信日時', '顧客名', '金額', '結果'];
const LV = [[new Date('2026-11-20T10:00:00+09:00'), 'TESUTO TARO', 16500, '成功'], [new Date('2026-11-28T10:00:00+09:00'), 'TESUTO HANAKO', 22000, '成功'], ['', '', '', '']];
function sheet(h, v) {
  return { getLastColumn: () => h.length, getLastRow: () => v.length + 1,
    getRange: (r, c, nr, nc) => ({ getValues: () => (r === 1 ? [h.slice(c - 1, c - 1 + nc)] : v.slice(r - 2, r - 2 + nr).map((x) => x.slice(c - 1, c - 1 + nc))) }) };
}
function world(opt = {}) {
  const ctx = {
    LINE_BOOKING: { CONTRACT_SS_ID: 'ss' }, SETTINGS: { TIMEZONE: 'Asia/Tokyo' }, _lbProp: () => '',
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => (n === 'フォームの回答 1' ? sheet(opt.h || H, opt.v || V) : n === '決済ログ' && !opt.noLog ? sheet(LH, LV) : null) }) },
    Utilities: { formatDate: (d) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10) },
    _ejNameList: () => NAMES, Date, JSON,
  };
  vm.createContext(ctx);
  vm.runInContext([pluckVar(EJ, 'LB_JOB_BUILD'), pluckVar(EJ, 'LB_PAYP1_MAX_LEN'), pluckVar(EJ, 'LB_PAYP1_MAX_VALUES'),
    pluckFn(EJ, '_ejScrub'), pluckFn(EJ, '_lbPayP1Mask'), pluckFn(EJ, 'lbPayP1Text'), pluckFn(EJ, '_ejRun'), pluckFn(EJ, '_ejRunInner')].join('\n'), ctx);
  return ctx;
}
const ctx = world();
const raw = ctx._ejRun('remaining', { payP1: true });
const body = JSON.parse(raw.slice(raw.indexOf('\n') + 1));
const col = body.method.columns[0];
ok('入口（remaining {payP1}）から版の印つきで返る', /^\[job [^\]]*2026-12-01a remaining \{payP1\}/.test(raw));
ok('「支払」を含む見出しの列が1つ', body.method.columnCount === 1 && col.header === 'お支払い方法', JSON.stringify(body.method));
ok('値ごとの件数', JSON.stringify(col.counts) === JSON.stringify([{ v: 'カード継続', n: 2 }, { v: '振込', n: 1 }]), JSON.stringify(col.counts));
ok('名前らしい・メール・電話・長い自由文は伏せて数だけ', col.masked.name === 1 && col.masked.mail === 1 && col.masked.number === 1 && col.masked.long === 1, JSON.stringify(col.masked));
ok('空は数だけ・空の行は数えない', col.blank === 1 && col.rows === 8);
for (const bad of ['テスト', '太郎', '花子', 'example.com', '090', '見本', '16500', '22000', 'TESUTO', 'あああああ'])
  ok('返す文に含まない：' + bad, !raw.includes(bad), raw);
ok('決済ログ：見出しの行・行数・最新の日付', JSON.stringify(body.log.headers) === JSON.stringify(LH) && body.log.rows === 2 && body.log.latest === '2026-11-28', JSON.stringify(body.log));
ok('決済ログが無ければ NO_SHEET', JSON.parse(world({ noLog: true }).lbPayP1Text()).log.error === 'NO_SHEET');
{
  const many = Array.from({ length: 50 }, (_, i) => ['', '見本', 1, '値' + String(i).padStart(2, '0'), '']);
  const c2 = JSON.parse(world({ v: many }).lbPayP1Text()).method.columns[0];
  ok('値の種類が多すぎれば残りはまとめる', c2.counts.length === 40 && c2.other === 10);
}
{
  const h2 = ['お客様名', 'テスト 太郎の支払方法', 'お支払い方法'];
  const c3 = JSON.parse(world({ h: h2, v: [['見本', 'x', '振込']] }).lbPayP1Text()).method;
  ok('名前を含む見出しは伏せる', c3.columnCount === 2 && c3.columns[0].header === '（伏せた見出し）' && !JSON.stringify(c3).includes('太郎'));
}
{
  const h4 = ['お客様名', '支払金額', '支払者ID', '支払日', 'お支払い方法'];
  const r4 = world({ h: h4, v: [['見本', 16500, 12345, '2026/11/01', '振込'], ['見本', 22000, 23456, '2026/11/02', '1回目 16500円']] }).lbPayP1Text();
  const c4 = JSON.parse(r4).method;
  ok('支払金額・支払者ID・支払日の列は読まない', c4.columnCount === 1 && c4.columns[0].header === 'お支払い方法', JSON.stringify(c4));
  const r5 = world({ h: ['お客様名', '支払方式ＩＤ', '支払方法Id', 'お支払い方法'], v: [['見本', 'A1', 'B2', '１６５００円']] }).lbPayP1Text();
  ok('ID の表記揺れの見出しは読まない・全角の金額は伏せる', JSON.parse(r5).method.columnCount === 1 && !r5.includes('１６５００') && JSON.parse(r5).method.columns[0].masked.number === 1, r5);
  ok('金額・番号を含む値は伏せる（16500・12345 が返らない）', !r4.includes('16500') && !r4.includes('12345') && !r4.includes('22000') && c4.columns[0].masked.number === 1, r4);
}

console.log(`${fail ? '❌' : '✅'} 作業依頼 payP1（設計75 P1） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
