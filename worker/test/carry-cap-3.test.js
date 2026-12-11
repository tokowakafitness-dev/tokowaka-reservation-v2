// 設計92 §6-6：月3の繰越の上限＝1回（オーナー確定 2026-12-11）
//   繰越の上限の表 LB_CARRY_CAP_TABLE に 3: 1。GAS（gas/Allocate.js）と Worker（worker/src/allocate.js）の2か所は
//   allocate-drift が1文字の差も落とす。会社リポジトリの billing の写し（gas-deploy/billing/Allocate.js）はこの repo の外＝差分ファイルで渡す
//   既定の繰越率（1/3）の行は今と同じ答え（floor(3×1/3)=1）。違いが出るのは「繰越率」列に 2/3 以上を入れた月3の行だけ
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { _lbResolveCarryCap, LB_CARRY_CAP_TABLE } from '../src/allocate.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const G = createRequire(import.meta.url)(join(ROOT, 'gas/Allocate.js'));
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

for (const [impl, f, T] of [['Worker', _lbResolveCarryCap, LB_CARRY_CAP_TABLE], ['GAS', G._lbResolveCarryCap, G.LB_CARRY_CAP_TABLE]]) {
  ok(`${impl} 表に 3: 1`, T[3] === 1, JSON.stringify(T));
  ok(`${impl} 月3・繰越率の列が空（既定 1/3）＝1（今と同じ答え）`, f(3, null, 1 / 3) === 1);
  ok(`${impl} ★月3・繰越率 2/3＝1（今は2だった）`, f(3, null, 2 / 3) === 1);
  ok(`${impl} 月3・繰越率 1＝1`, f(3, null, 1) === 1);
  ok(`${impl} 月3・顧客ごとの上書き（繰越上限 2）は表より強い`, f(3, 2, 1 / 3) === 2);
  ok(`${impl} 月3・上書き 0＝0`, f(3, 0, 1 / 3) === 0);
  ok(`${impl} 他の月は変えていない（2→1・4→1・6→2・8→2・12→3）`, f(2, null, 1) === 1 && f(4, null, 1) === 1 && f(6, null, 1) === 2 && f(8, null, 1) === 2 && f(12, null, 1) === 3);
  ok(`${impl} 表に無い月（5）は今どおり率（floor(5×1/3)=1）`, f(5, null, 1 / 3) === 1);
}
const src = readFileSync(join(ROOT, 'gas/Allocate.js'), 'utf8');
ok('表の行が1つだけ（写しの中で2回定義しない）', (src.match(/^var LB_CARRY_CAP_TABLE = /gm) || []).length === 1);

console.log(`${fail ? '❌' : '✅'} 設計92 月3の繰越の上限: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
