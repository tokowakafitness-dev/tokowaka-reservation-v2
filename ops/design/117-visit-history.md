# 設計117：お客様の詳細に「来店の履歴」

2026-12-22 ／ オーナー決定（CEO玄から受けた）。CTO。版の印 Worker `WORKER_BUILD`・LIFF `LIFF_BUILD`・GAS `LB_HEALTH_BUILD` を `2026-12-22v`。
見本：claude.ai の見本 2（来店の履歴の見本）。

## 目的（1行）
トレーナー・オーナーが、お客様の詳細のいちばん下で「最近どれだけ来ているか」を回数と一覧で一目で見る。読むだけ。

## 0. 倒れる向き
- Worker が判定できない（予約の写しが20分より古い・その会員の書き込みを写しがまだ含まない＝I79・会員の指定が無い）→ 答えない（FALLBACK）→ 画面は GAS へ（遅いが正しい）。
- GAS で台帳が読めない → `NO_SHEET`（0回と言わない）。名簿に無い会員 → `FORBIDDEN`（誰にも出さない）。
- 画面は読めない・形が違う・古い GAS（`UNKNOWN_ACTION`）のとき欄を出さない（0回と見せない）。

## 1. 事実（実物のコードで読んだもの）
- 台帳の状態（G列）：`confirmed`（有効）・`consumed`（前日17時以降の取消＝消化あり）・`cancelled`（無料の取消）・`changed`（変更前）。開始が過ぎた `confirmed` は「実施済み」のまま残る（来店の印の列は無い）。
- 会員本人の「これまでの記録」（GAS `getMyReservations`・Worker `compatMyReservations`）が既に同じ分け方：過去の `confirmed`＝実施済み／`consumed`＝当日キャンセル／`cancelled`・`changed` は出さない。→ 同じ語彙を使う。
- D1 の写し `reservations` は GAS `_edgeReservations` が台帳の730日前〜180日先を状態つきで送る（confirmed→booked・他は同じ語）。会員ごとの索引 `idx_resv_cust(customer_id, start_at)`。
- 見られる範囲：Worker `canSeeCustomer`（残数と同じ）・GAS `_lbTrainerMaySeeCustomer`＋`_lbCustOwnerOf`。

## 2. どこから読むか
Worker の D1 の写し（`c_visitHistory`）。答えられないときは GAS（`line_getVisitHistory`）。画面の窓口表 `EDGE_MAP` に載せ、書き込みの直後の35分は端末が GAS に聞く（`EDGE_HOME_ACTIONS`）。まとめ取得の受け皿を捨てない（`BATCH_READ_ONLY`）。

## 3. 数え方（1か所：`worker/src/lib/visit-history.js`・GAS の `_lbVh*` は同じ規則）
- 回数：今月・先月・先々月（JST の月）の来店だけ。当日取消は数えない（`VH_COUNT_SAMEDAY`／`LB_VH_COUNT_SAMEDAY`＝false。オーナー未回答の既定）。
- 一覧：3か月前の同じ日の0時（JST・その月に無ければ月末）から。新しい順。来店と当日取消。当日取消は開始が先でも出す（会員の記録と同じ）。200件で切る。
- 返す形：`{ counts:[{month:'YYYY-MM', n}]×3, items:[{dateLabel, trainerName(姓), kind:'visit'|'sameday'}], more }`。顧客の氏名・予約 ID・会員 ID は返さない。

## 4. 画面
いちばん下（固定枠の自動予約の後）。見出し「来店の履歴」→ 回数のカード（3列）→ 一覧のカード（日時は紺の太字・担当の姓・右に札＝`.schip` 来店／`.schip.warn` 当日取消）。最初は5件、［もっと見る］で残り全部。説明文は書かない。

## 5. 検査
`worker/test/visit-history.test.js`（B 境目・G GAS 本物・W 本物の押し出し→本物の SQLite・GAS と Worker の突き合わせ・P 許可表・S 本番の画面を jsdom で入口から）・`entry-perms.test.js` に1行。

## 6. 反映
Worker・LIFF は push で出る。GAS は Worker が答えられないときの代わり（反映するまでその間は欄が出ない）＝次の GAS の反映にまとめる。

## 7. 関門（Codex・read-only）
- ①②（2026-12-22・設計と差分をまとめて）：高なし。
  - 中1 Worker はオーナーなら名簿に無い会員 ID でも空の履歴を返す（GAS は FORBIDDEN）→ **直した**：compatVisitHistory で customers に行が無ければ `_forbidden`（W2-6）。
  - 中2 画面が `counts:[{},{},{}]` を0回として出し得る → **直した**：`_vhShapeOk`（月の形・n は0以上の整数・札は visit/sameday・日時は空でない文字）で外れたら欄を出さない（S3）。
  - 低 担当の姓の出所が GAS（台帳の担当名）と Worker（名簿 trainers）で違う → **残した**：trainers の鮮度は入口の rolesTooOld（c_ 全部）で確かめ済み。食い違うのはトレーナーの改名の後だけで、回数・札・日時は変わらない。台帳の担当名は D1 に写していない（写すと押し出しの形を変える）。
- ②の再審（直しを見せた）：中1・中2 は直ったと確認。新たな「高：Worker の正常な応答に success が無く画面が落とす」は**却下**：入口 `worker/src/index.js` の ⑤ が全部の窓口の結果を `json({ success: true, ...safe })` で包む（compatTrainerReservations・compatMyReservations も success を自分で付けず同じ形で画面に届いている）。Codex に渡した写しに index.js の該当行が無かったための読み違い。
