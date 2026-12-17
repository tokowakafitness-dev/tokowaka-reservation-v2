// 設計105 S3 T18：前日17時の無料取消・振替権の期限・規則の版が、GAS と Worker で1文字も違わないこと（§2-1 A・§4-1「規則の版」）
//   ＋写しの関数が今の GAS の判定（_lbIsFreeCancelWindow・_lbGrantTransferCredit の期限）と同じ答えを出すこと（17時の直前・ちょうど・直後・日付と月と年の境）
//   実行: node worker/test/booking-rules-drift.test.js
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { _lbIsFreeCancelWindowAt, _lbTransferExpiryAt, LB_RESV_RULES_VER } from '../src/booking-rules.js';
import { RESV_RULES_VER } from '../src/routes/resv-confirm.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

const block = (s) => {
  const a = s.indexOf('// ==== 設計105 S3 規則の写し（ここから'), b = s.indexOf('// ==== 設計105 S3 規則の写し（ここまで）====');
  return a >= 0 && b > a ? s.slice(a, b) : null;
};
const g = block(readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8'));
const w = block(readFileSync(join(ROOT, 'worker/src/booking-rules.js'), 'utf8'));
ok('D-1 両方に写しの区間がある', g && w);
ok('D-2 ★区間が1文字も同じ', g === w);
ok('D-3 確定の窓口の規則の版は写しの値', RESV_RULES_VER === LB_RESV_RULES_VER);

// 今の GAS の判定（スクリプトの時間帯＝日本時間）を、時間帯を固定した Date で再現する
function gasFree(startMs, nowMs) {
  const j = new Date(startMs + 9 * 3600000);   // 日本時間の暦
  const deadline = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - 1, 17, 0, 0) - 9 * 3600000;
  return nowMs < deadline;
}
const jst = (y, m, d, h = 0, mi = 0, s = 0) => Date.UTC(y, m - 1, d, h - 9, mi, s);
const cases = [
  [jst(2027, 1, 13, 10), jst(2027, 1, 12, 16, 59, 59), true],
  [jst(2027, 1, 13, 10), jst(2027, 1, 12, 17, 0, 0), false],
  [jst(2027, 1, 13, 10), jst(2027, 1, 12, 17, 0, 1), false],
  [jst(2027, 1, 1, 7), jst(2026, 12, 31, 16, 59), true],      // 年の境
  [jst(2027, 1, 1, 7), jst(2026, 12, 31, 17, 0), false],
  [jst(2027, 3, 1, 0, 30), jst(2027, 2, 28, 16, 59), true],    // 月の境・日本時間の0時台（UTC では前日）
  [jst(2027, 3, 1, 0, 30), jst(2027, 2, 28, 17, 0), false],
];
for (const [s, n, want] of cases) {
  ok(`T18-1 前日17時 ${new Date(s).toISOString()} / ${new Date(n).toISOString()}`, _lbIsFreeCancelWindowAt(s, n) === want && gasFree(s, n) === want);
}
// 振替権の期限：付与した日の6日後の 23:59（日本時間）
ok('T18-3 振替権の期限（日本時間の23時台に付与しても日付は日本時間で数える）', _lbTransferExpiryAt(jst(2027, 1, 12, 23, 30)) === jst(2027, 1, 18, 23, 59)
   && _lbTransferExpiryAt(jst(2027, 1, 13, 0, 10)) === jst(2027, 1, 19, 23, 59) && _lbTransferExpiryAt(jst(2026, 12, 28, 12)) === jst(2027, 1, 3, 23, 59));

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 規則の写し 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
