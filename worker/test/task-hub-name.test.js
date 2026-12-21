// 設計113 H13：本文に会員の名前が入っているかの判定を、Worker（lib/task-hub.js）と画面（liff/tasks.js）で同じ表に流して同じ答えか
//   規則：名前を NFKC→姓を切り出す（最初の空白の前）→各々から空白を除く→本文も NFKC＋空白を除く→氏名全体か姓（どちらも2字以上）が含まれれば真。名だけ・読み（かな）は照らさない
//   画面の関数はソースから取り出して流す（calclass.test.js と同じ型）
//   実行: node worker/test/task-hub-name.test.js
//   ★名前は架空
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nameInBody as worker } from '../src/lib/task-hub.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '../../liff/tasks.js'), 'utf8');
const m = /function nameInBody\(body, name\) \{[\s\S]*?\n  \}\n/.exec(SRC);
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
ok('画面のソースから nameInBody を取り出せる', !!m);
const screen = new Function(m[0] + '\nreturn nameInBody;')();

const TABLE = [
  ['氏名全体が一致', '甲野一郎様の件', '甲野 一郎', true],
  ['★姓だけが一致（名は本文に無い）', 'テストさんの休会', 'テスト 太郎', true],
  ['名だけが一致＝偽', '太郎さんへ連絡', 'テスト 太郎', false],
  ['1字の姓は姓では照らさない（氏名全体だけ）', '林さんの件', '林 一郎', false],
  ['1字の姓でも氏名全体なら真', '林一郎さんの件', '林 一郎', true],
  ['名前に空白なし＝氏名全体だけ', 'みほんさんの件', 'みほんはなこ', false],
  ['名前に空白なし・全体が一致', 'みほんはなこ様', 'みほんはなこ', true],
  ['全角空白で区切った名前（姓を切り出せる）', '見本さんの請求', '見本　花子', true],
  ['本文で姓と名の間に空白＝真', '見本 花子様の請求', '見本 花子', true],
  ['NFKC で揃う字（全角英字）', 'ＡＢＣさんの件', 'ABC 次郎', true],
  ['かなの読みが本文にあるだけ＝偽', 'てすとたろう様', 'テスト 太郎', false],
  ['会員なし（名前が空）＝偽', 'テストの件', '', false],
  ['空の本文＝偽', '', 'テスト 太郎', false],
];
for (const [label, body, name, want] of TABLE) {
  const a = worker(body, name), b = screen(body, name);
  ok(`${label}：Worker=${a} 画面=${b} 期待=${want}`, a === want && b === want);
}
console.log(`\n${fail ? '❌' : '✅'} 名前の判定（設計113 H13） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
