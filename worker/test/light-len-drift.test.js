// 設計92：予約の長さの答えの表が GAS と Worker で1文字も違わないことの検査（allocate-drift と同じ考え方）
//
//   gas/BookingRules.js の区切り「設計92 ライトの長さ 始まり〜終わり」と worker/src/light-len.js（書き出しの前まで）を比べる。
//   許される差は「コメント行・空行・インデント」と Worker の末尾の export だけ。
//   片方だけ直すと、会員の画面（Worker）と確定（GAS）で30分か60分かの答えが割れる。
//
//   実行: node worker/test/light-len-drift.test.js
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const norm = (txt) => txt.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));

const BR = readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8');
const W = readFileSync(join(ROOT, 'worker/src/light-len.js'), 'utf8');
const a = BR.indexOf('// ==== 設計92 ライトの長さ 始まり ===='), b = BR.indexOf('// ==== 設計92 ライトの長さ 終わり ====');
ok('D-1 GAS の区切りが1組ある', a >= 0 && b > a && BR.indexOf('// ==== 設計92 ライトの長さ 始まり ====', a + 1) < 0);
const g = norm(BR.slice(a, b));
const wEnd = W.indexOf('export {');
ok('D-2 Worker の末尾に export がある', wEnd > 0);
const w = norm(W.slice(0, wEnd));
let firstDiff = -1;
for (let i = 0; i < Math.max(g.length, w.length); i++) if (g[i] !== w[i]) { firstDiff = i; break; }
ok('D-3 ★本体が1文字も違わない（コメント・空行・インデントを除く）', firstDiff < 0 && g.length === w.length,
   firstDiff >= 0 ? `${firstDiff}行目\n   gas   : ${g[firstDiff]}\n   worker: ${w[firstDiff]}` : '');
ok('D-4 中身がある（関数4つ以上）', (g.join('\n').match(/^function /gm) || []).length >= 4);
//   GAS の module.exports にも同じ名前が出ている（Node の検査が require で読むため）
for (const n of ['_lbLightLenDecide', '_lbResvLenOf', '_lbLightDayYmd', '_lbLightSwitchFor', '_lbLightSwitchAny', '_lbLightCourseClass']) {
  ok('D-5 GAS の module.exports と Worker の export に ' + n, new RegExp(n + ': ' + n).test(BR) && new RegExp('\\b' + n + '\\b').test(W.slice(wEnd)));
}

console.log(`${fail ? '❌' : '✅'} 設計92 長さの答えの表の写し: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
