// 設計47：書き込みのロックの部品（_lbTakeWriteLock 等）を GAS のソースから取り出して返す（検査の vm に一緒に読ませる）
//   ★本物のソースから取り出す（写しを持たない）。関数を足したらここにも足す
export function pluckFnFrom(src, name) {
  const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
export function pluckVarFrom(src, name) {
  const m = src.match(new RegExp('\\nvar ' + name + ' = [\\s\\S]*?;\\n'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
export const WRITE_LOCK_FNS = ['_lbUtf8Bytes', '_lbLcDay', '_lbLcMerge', '_lbTakeWriteLock', '_lbWlHoldWrap', '_lbWlHold', '_lbWlTally', '_lbWlTallyErr', '_lbWlBusy', '_lbWlFlush'];
export function writeLockSrc(LB) {
  return pluckVarFrom(LB, 'LB_LC') + 'var _LB_LOCK_TALLY = null;\n' + WRITE_LOCK_FNS.map((n) => pluckFnFrom(LB, n)).join('\n') + '\n';
}
// 設計105 S3：予約の芯（_lbReserveCoreImpl）から切り出した部品。芯を走らせる検査の vm にも一緒に読ませる
export const RESERVE_PARTS = ['_lbRsvJudgeCal', '_lbRsvTypePrefix', '_lbRsvTitles', '_lbRsvDesc'];
//   芯の本文を「読む順」で1つの文字列にする（カレンダーの判定を呼ぶ所にその本文を差し込み、残りの部品を後ろに足す）。
//   pluck は src から関数を取り出す関数（検査ごとに取り出し方が違うため受け取る）
export function reserveCoreText(src, pluck) {
  const p = pluck || pluckFnFrom;
  const core = p(src, '_lbReserveCoreImpl'), jc = p(src, '_lbRsvJudgeCal');
  const i = core.indexOf('_lbRsvJudgeCal(');
  if (i < 0) throw new Error('芯がカレンダーの判定を呼んでいない');
  return core.slice(0, i) + jc + core.slice(i) + RESERVE_PARTS.slice(1).map((n) => p(src, n)).join('\n');
}
