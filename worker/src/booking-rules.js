// 設計105 S3：GAS の規則の写し（前日17時の無料取消・振替権の期限・規則の版）。★中身は gas/BookingRules.js の同じ区間と1文字も同じ
//   違えば worker/test/booking-rules-drift.test.js が落ちる。末尾の export だけが ESM の作法

// ==== 設計105 S3 規則の写し（ここから・gas/BookingRules.js と worker/src/booking-rules.js で1文字も同じ・booking-rules-drift.test.js）====
//   ★規則を変えたら LB_RESV_RULES_VER を上げる（片方だけ反映された間は Worker が RULES_MISMATCH で書かない側に倒れる）
var LB_RESV_RULES_VER = 1;
var LB_TRANSFER_GRACE_DAYS_RULE = 6;
// 前日17時（日本時間）より前なら無料取消（_lbIsFreeCancelWindow と同じ答え・時刻は呼び手が渡す）
function _lbIsFreeCancelWindowAt(startMs, nowMs) {
  var j = new Date(Number(startMs) + 9 * 3600000);
  var deadline = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - 1, 17, 0, 0) - 9 * 3600000;
  return Number(nowMs) < deadline;
}
// 振替権の期限：付与した日（日本時間）の6日後の 23:59（シートに分で書く値と同じ・_lbGrantTransferCredit と同じ日）
function _lbTransferExpiryAt(nowMs) {
  var j = new Date(Number(nowMs) + 9 * 3600000);
  return Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() + LB_TRANSFER_GRACE_DAYS_RULE, 23, 59, 0) - 9 * 3600000;
}
// ==== 設計105 S3 規則の写し（ここまで）====

export { LB_RESV_RULES_VER, LB_TRANSFER_GRACE_DAYS_RULE, _lbIsFreeCancelWindowAt, _lbTransferExpiryAt };
