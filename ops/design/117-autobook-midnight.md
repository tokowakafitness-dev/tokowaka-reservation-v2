# 設計117 固定枠の自動予約を25日0時台に・お知らせは8時にまとめて（2026-12-24 オーナー決定）

## 目的（1行）
固定枠の会員の翌月分を、他の会員より先に（25日0時台に）取り、会員への LINE は朝8時台にまとめて送る。

## 決まったこと（オーナー）
- 予約は25日0時台。今の6時の回は予備として残す（冪等の印 LAST_MONTH の無い会員＝0時に混雑等で保留になった会員だけを拾う。回数切れ・担当なし等で取れなかった日は今までどおり印が付き、お知らせで案内する）
- お知らせ（_lbNotifyAutoBook）は0時・6時の回ではすぐ送らない。ためて8時台にまとめて送る（7時台より前には送らない）
- 8時に送れなかったもの（失敗・時間切れ）は黙って消さない。数を残し、次の回で送り直すか日次点検に出す

## 比べた手段（トリガーの本数で決めた）
トリガーは普段18本・上限20本（日次点検 trigger_near_limit は19本以上で鳴る・一回限りのトリガーの余地が要る）。
| 手段 | 本数 | 採否 |
|---|---|---|
| A 0時・6時・8時に専用のトリガーを3本 | +2＝20本（一回限りのトリガーが作れなくなる） | 不採用 |
| B 0時を足し、6時は今のまま・8時は相乗り | +1＝19本（毎日 warn・余地1本） | 不採用 |
| **C 今の月次トリガーを0時へ動かし、6時の予備は refreshPaceBoard（毎日6時）・8時の送りは checkLineQuota（毎日8時）に相乗り** | **±0** | **採用** |

## 形
- `setupRecurringTriggers`：autoBookRecurringPatterns を `onMonthDay(25).atHour(0)` に（今までどおり同じ名前の古いものを全部消してから1本作る＝重複しない）。結果の本数を Logger に出す
- `autoBookRecurringPatterns`：冪等の印を付けた会員のお知らせを `_lbAbNoticeEnqueue` でためる。最後に `lbAutoBookNoticeFlush` を呼ぶ（8時より前は何もしない＝人が8時より後に再実行したときだけその場で送る）。同時に2本走らせない（`LB_AUTOBOOK_RUNNING`・7分より古い印は無視）
- `refreshPaceBoard` の先頭：`_lbAutoBookBackupRun`（25日の6時台・7時台だけ autoBookRecurringPatterns を呼ぶ。10時の自己修理が refreshPaceBoard を呼んでも走らない）
- `checkLineQuota` の先頭：`lbAutoBookNoticeFlush`（ためたものを取り出してから送る・3分で止める）
- 日次点検（7時）：`lbAutoBookNoticeDailyCheck`（12時間より古いもの＝autobook_notice_stale・ためられなかった＝autobook_notice_enqueue_fail・3回失敗でやめた＝autobook_notice_dropped・後の2つは直近7日）

## どこに何が残るか（個人情報）
- Script Property `LB_ABNQ_<yyyyMM>_<顧客ID>` = `{c:顧客ID, m:対象月, b:[[開始ms, 既にあった1/0]], s:[[開始ms, 理由の符号]], at, t}`。**氏名・LINE の ID・文面は残さない**（送る直前に今と同じく `_lbNotifyAutoBook` が顧客IDから読む）。送ったら消す
- Script Property `LB_ABNQ_STAT` = 数と時刻だけ（`last`・`fail`・`dead`）
- LINE の送信の失敗は今どおり `_lbPush` が通知の再送キュー（alert）に積む（そこに宛先と文面が残るのは今までと同じ）

## 設計105（S3・d1）との関係
予約を取る段（ledger の `_lbReserveCore`／d1 の `_lbS3ManyWithLock`・reserve_many）は変えていない。変えたのは「冪等の印を付けた後のお知らせ」と「いつ走るか」だけ＝ d1 の間も同じ形で動く。

## 判定できないとき
- ためられない → 送らない（0時に会員を起こさない側）＋数えて日次点検
- 送ろうとして例外 → 残して翌日8時に送り直す・3回で dead に数える
- 時間切れ → 残す（回数に数えない）

## 戻し方
`setupRecurringTriggers` の `atHour(0)` を `atHour(6)` に戻して反映し、もう一度実行する。お知らせをためる側は残っていても8時に送られるだけ。

## 切り替えの瞬間
GAS を反映しただけで `setupRecurringTriggers` を実行していないと、古い6時のトリガーと refreshPaceBoard の予備が6時台に重なる → `LB_AUTOBOOK_RUNNING` で後から来た方が見送る（検査 ⑦-1）。0時の回は付け直すまで走らない（6時のまま動く）。

## 検査
`worker/test/gas-autobook-midnight.test.js`（入口＝autoBookRecurringPatterns・refreshPaceBoard・checkLineQuota・setupRecurringTriggers）

## 関門の記録（Codex・read-only・毎回新しいスレッド）
### ①（設計）
- 中「6時が拾うのは保留（BUSY 等）の会員だけ。NO_REMAINING・NO_TRAINER_ON_SHIFT 等で取れなかった日は印が付き拾わない」→ 事実（LAST_MONTH の continue・held の分岐）。オーナーの決定（冪等の印で0時に取れなかった会員だけを拾う）どおり＝変えない。設計の言葉を「保留の会員」に合わせた
- 高「印の取得がロックに失敗しても続行」→ 直した（3回試して取れなければ走らない・数えて日次点検 autobook_claim_busy）
- 高「9KB／500KB の制御が無い」→ 1会員の値は固定枠が毎日でも約0.6KB（31日×約18字）・100名で約60KB。上限に当たれば setProperty の例外＝送らずに fail を数えて日次点検に出る（黙って消えない）。事前のサイズ計算は足さない
- 中「顧客IDも個人に紐づく」→ 表現を「氏名・LINE の ID・文面を残さない」に揃えている。顧客ID はオーナーの指定（顧客ID と件数・日時だけ）
- 中「6時に予備が4分使うとペース表が6分の上限に当たりうる」→ 0時に保留が多いときだけ。ペース表は翌日に作り直される（画面は前日の値を読む）。受け入れる
- 低「WATCH_HANDLERS に相乗り先が無い」→ あれは書き込みの比較の保護の確かめ（autoBookRecurringPatterns のトリガーが在るか）で、今回の入口の見張りではない。変えない
### ②（差分）
- 高「取り出しの間に足すと消える」→ ためる側も同じ ScriptLock の中で読む→足す→書く（取れなければロックなしで書く）
- 高「送信中の強制終了で取り出した1件が消える」→ 送りは3分で止める（実行の上限6分）。消えうるのは送信中の1件だけ。受け入れる（at-most-once＝2通届くより届かない側）
- 中「集計の段の例外で会員に2通」→ 集計を _lbNotifyAutoBookStaff に切り出し、例外を中で握る（検査 ⑦-6）
- 中「例外で印が7分残る」→ 受け入れる（7分で無視・その間の再実行は busy で見送るだけ）
- 低「Logger が setupLineTriggers の管理分も見る」→ 相乗り先が無いと6時・8時が動かないので見る。文言に「この2つは setupLineTriggers が作る」を足した
### ③（明日の0時・6時・8時に会員に害が出る経路）
- 0時であることで6時と答えが変わる行：なし（timeZone Asia/Tokyo・翌月の候補・自動予約に受付の門は効かない）
- trainerId を落としても文面は同じ：なし／深夜・二重の LINE：なし／10時の Nudge の流れ：変わらない
- 高「6時の予備が印のロックで見送られると取りこぼす」→ 黙らせない（autobook_claim_busy を7時の日次点検に・再実行の案内）
- 高「ためられないと届かない」→ fail を数えて日次点検（オーナーの決定の「数を残して日次点検に出す」）
- 中「取り出し後の強制終了」→ ②と同じ判断
