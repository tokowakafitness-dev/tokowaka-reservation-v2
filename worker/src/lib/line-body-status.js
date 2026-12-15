// 公式 LINE の体重（設計72 段C）を受け付ける会員の契約の状態・2026-12-15 オーナー決定
//   会員登録が済んでいれば（customers.line_user_id は verified の行だけに付く）、契約中・休会・契約終了（expired）・空でも受け付ける。
//   ★「退会」と「統合済み」だけは受け付けない（CEO の判断・個人情報の扱い）。その語を含む値も受け付けない（判定できない＝受け付けない側へ）
//   ★この1か所が正本：解決（line-webhook.js）・書く瞬間の見張り（body.js）・統合の付け替えの見張り（body-reassign.js）が同じ判定を使う
export const LINE_BODY_REFUSED = ['退会', '統合済み'];

export function lineBodyStatusOk(cs) {
  const s = cs == null ? '' : String(cs);
  return LINE_BODY_REFUSED.every((w) => s.indexOf(w) < 0);
}

//   SQL の同じ判定（col は列の式。値は SQL に直接書く＝bind の数を変えない）
export function lineBodyStatusSql(col) {
  return '(' + LINE_BODY_REFUSED.map((w) => `instr(COALESCE(${col}, ''), '${w}') = 0`).join(' AND ') + ')';
}
