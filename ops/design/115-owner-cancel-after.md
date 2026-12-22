# 設計115：開始を過ぎた予約も、オーナーだけが無料で取り消せる

2026-12-22 ／ オーナー決定（CEO玄から受けた）。CTO。**改訂1（関門① の高・中を反映：請求が読む予定を B1 と 1F の両方で1件に決める・消した後の読み直し・判定の順と境界・JST）**。版の印 GAS `LB_HEALTH_BUILD`・LIFF `LIFF_BUILD`・Worker `WORKER_BUILD` を `2026-12-22w`。
関連：設計26（オーナーの当日無料取消）・設計24（当日取消の訂正 undoSameDayCancel）・設計36（cancel_notes）・設計47／112（書き込みのロック）・設計105 S3（予約の正本が D1 の間の書き方）。

## 目的（1行）
開始時刻を過ぎた予約（来なかった・実施しなかった）を、オーナーだけが画面から無料で取り消し、回数を戻し・売上に乗せず・照合と同期で二重にしない。

## 0. 倒れる向き
- 判定できない（行が1つに決まらない・日時が読めない・締めの記録が読めない・B1 の予定が消えたか確かめられない・Worker が断る）ときは**何も書かない**。
- スイッチ `LB_OWNER_CANCEL_AFTER`（Script Property・`'1'` だけが on・既定 off）。off の間は一覧が空・取消は `NOT_ENABLED`。

## 1. 事実（実物のコードで読んだもの）
- 取消 `cancelReservationLine`（gas/LineBooking.js）：`start < now` は `PAST`「過ぎた予約は取消できません」。オーナーの無料（設計26・`opts.ownerFree`）は開始前だけ。
  - 無料＝`_lbDeleteReservationEvents`（B1 とトレーナーの予定を顧客名・開始〜長さで消す。`[消化]` と B1 の `✅` は触らない）→ 台帳 G=`cancelled`・I=`resId|無料取消（オーナー権限 yyyy/MM/dd HH:mm）` → cancel_notes に1行（actor owner・outcome owner_free）→ ロックの外で通知（`_lbCxlAfter`：その枠のトレーナー「（無料取消・オーナー権限）」・お客様 `push_cancel_owner_free`）。振替権は付けない。
  - 正本が D1（`_lbResvGate().mode==='d1'`）のときは `_lbS3Cancel`：Worker `/resv/confirm {op:'cancel', outcome:'owner_free'}` → 予定 → 台帳 → cancel_notes → ack commit。Worker の `buildCancelPlan` は `start_at <= now` を `STATE_CONFLICT(past)` で断る。
- 当日取消の訂正 `undoSameDayCancel`（設計24）：オーナーだけ・**先月以前（PAST_MONTH）と締めた月（CLOSED_MONTH＝`_lbFindClosedManifest`）は直さない**（精算と食い違うため）。B1 の `[消化]` を消す。
- 残数：台帳の `confirmed`・`consumed` を数え、`cancelled` は戻す（GAS）。D1 は `EDGE_AFTER_WRITE` の操作の後に `edgeAfterWrite` がその会員の計算の材料を送り直す（引当が消え、トリガーが `used` を戻す・MODEL §2-4）。
- 請求（billing.gs `importCalendarLog`）は **B1 の予定の題**を読む：`[RESERVED] 種別_担当_顧客`・`[消化] …`・題だけの予定を計上し、`✅` と `[TEST]` を除く。予定を消せば計上されない。`LB_CUTOVER_MONTH` 以降の月は締めの記録（CLOSED）を読む。
- 同期 `syncExistingReservations`：今月の頭〜予約の地平の B1・1F を読み、台帳に**同じ予定 ID（13列目）の行が状態を問わず在れば**取り込まない。ID が空の行は「日時｜顧客｜担当」が `confirmed`／`consumed` のときだけ重複とみなす＝**取消の行は重複を止めない**。
- 照合（I29）：台帳の `confirmed` だけが予定を救う。`cancelled` の行に予定が残れば残骸として出る。
- トレーナーの一覧（`getTrainerReservations`・Worker `compatTrainerReservations`）は**開始前の `confirmed` だけ**＝開始後の予約は画面に出ない。

## 2. 比べた手段
| 案 | 中身 | 変える面積 | 危うさ |
|---|---|---|---|
| A 今の取消の関数に「開始後」の入口を足す | `cancelReservationLine` に `opts.ownerFreeAfter`。認可・台帳・cancel_notes・通知・S3 の配線はそのまま使い、期間の判定と B1 の確かめだけ足す | 小（GAS 1関数＋読み1つ・Worker の cancel に1項目・画面1区画） | 既存の取消の行を触る＝既存の検査で守る |
| B 別の関数を作る | 取消を丸ごと写す | 大（写しが2つ＝ずれる） | 通知・S3・cancel_notes の直しが二重に要る |
| C 画面を作らず、エディタの関数でオーナーが取り消す | 予約 ID を入れて実行 | 最小 | オーナーが ID を探す運び役になる（原則1に反する） |

**A を採る。**

## 3. 何をどの順で書くか（★回数が戻る・売上に乗らない・照合と同期が二重にしない）
### 3-1 台帳が正本（ledger）のとき（ロックの中）
1. `_lbResvGate`（S3）→ 台帳を読む（16列）。予約 ID の完全一致が2つ以上 → `AMBIGUOUS_RESERVATION_ID`。
2. 認可：オーナー（`_lbIsOwnerRole`）かつ認可の正本（`_lbTrainerMaySeeCustomer`・名簿に無い顧客は止める＝設計24・26 と同じ）。
3. 状態が `confirmed` でなければ `ALREADY`（当日消化 `consumed`・取消・変更は全部ここ＝既存の取消と同じ）。
4. 期間の判定 `_lbOcaVerdict(開始, 今, 締めの判定)`：
   - 開始前 → `NOT_STARTED`（開始前は今の［無料で取り消す（オーナー）］を使う）
   - 開始から7日を超えた → `TOO_OLD`
   - 開始の月（JST）が今月より前 → `PAST_MONTH`（設計24 と同じ）
   - 開始の月が締めてある → `CLOSED_MONTH`（設計24 と同じ）
5. **請求が読む予定を確かめる（書かない）`_lbOcaCalCheck`**（改訂1）：
   - B1：開始が**同じ**で題に顧客名を含む予定（`✅` は請求が読まないので見ない）。題の顧客名（`種別_姓_顧客名[様][_line]` の3つ目以降）が**完全一致**で `[消化]` でない予定が0か1件。部分一致（「山田」と「山田太郎」）・`[消化]`・2件以上・台帳13列目の ID と違う → `CAL_UNCLEAR`（何も書かない）。
   - 1F：請求が読む形（`[RESERVED]`・`体験`・`_line`・`✅` 以外）で顧客名を含む予定が同じ開始にあれば `CAL_1F`（消してよいか決められない＝何も書かない）。
   - 読めない・例外 → `CAL_UNCLEAR`。
   - **正本が D1 のときも Worker へ送る前に同じ確かめをする。**
6. **B1 のその1件を消す**（今の `_lbDeleteReservationEvents` は使わない＝部分一致で別の予約を巻き込み、失敗を返さないため）。トレーナーの予定は開始が同じで `顧客名様` を含むもの（`[消化]` 以外）を消す（請求・同期は読まない＝消せなくても止めない）。**B1・1F を読み直し、B1 に残っていれば・読めなければ `CAL_FAILED`・台帳は書かない**（`_lbOcaDeleteEvents`）。
   - ★B1 を台帳より先にする理由：台帳だけ `cancelled` で B1 が残ると、**回数は戻るのに請求には乗る**。さらに台帳の13列目が空の行なら、同期が同じ予定を**新しい confirmed として取り込み直す**（取消の行は内容の重複を止めない）＝二重。
   - 逆の失敗（B1 を消した後に台帳の書き込みが例外）は、回数は消化・請求には乗らない。オーナーがもう一度押すと、行は `confirmed` のまま・B1 は0件＝確かめが通り、台帳を書いて揃う（押し直しで収束）。トレーナーの予定だけ消えた `CAL_FAILED` も同じ（トレーナーのカレンダーは請求・同期が読まない）。
7. 台帳 G=`cancelled`・I=`resId|無料取消（オーナー権限 yyyy/MM/dd HH:mm）`（設計26 と1文字も同じ＝Worker の `NOTE_SUFFIX_RE` に合う）。振替権は付けない。
8. cancel_notes に1行（actor `owner`・outcome `owner_free`・cancelled_at・start_at）。**cancelled_at が start_at より後＝開始後の取消**と読める（新しい値を足さない＝D1 の CHECK・取り込みの集合を変えない）。
9. ロックの外：通知（今のオーナーの無料取消と同じ文・同じ宛先）・`booking_metrics` に `CXL_OWNER_AFTER`（詳細 `by=<操作したオーナーの trainerId> after_min=<開始から何分後>`）＝**誰がいつ**の記録。
10. 応答の `customerId` で `edgeAfterWrite` が D1 を作り直す（`EDGE_AFTER_WRITE`・`EDGE_CALSYNC_AFTER` に入れる）。画面は `EDGE_WRITE_ACTIONS` で35分 GAS に聞く。

### 3-2 正本が D1（d1）のとき
1〜5 は同じ（締めの月は GAS が判定＝undo_sdc と同じ分担・カレンダーの確かめも Worker へ送る前）。
5. Worker `/resv/confirm {op:'cancel', outcome:'owner_free', actor:'owner', afterStart:true}`。Worker は `afterStart` のときだけ：actor owner・outcome owner_free・`start_at <= now`・`now − start_at <= 7日`・開始と今の月（JST）が同じ、を確かめ、違えば `STATE_CONFLICT`（何も書かない）。bookings を `cancelled`・引当を消す（quota は同じ batch）・cancel_notes。`afterStart` は要求の指紋（hash）に入れる（真のときだけ＝今の取消の指紋は変えない）。
6. 予定（`_lbS3CancelEvents`：自分の予定を消して確かめる）→ 台帳 → cancel_notes → ack commit。予定を消せなければ job を拾い役へ（既存の取消と同じ・拾い役は D1 の行に合わせて予定を消す）。

### 3-3 二重に押したとき
- ledger：1回目で備考が `R1|無料取消（…）` になるので、2回目は予約 ID の完全一致の行が無い＝`NOT_FOUND`（今の取消と同じ）。d1：同じ opId は再送の扱い・別の opId は `STATE_CONFLICT`→`ALREADY`。どちらも何も書かない。画面は「すでに取り消されています」を出して一覧を読み直す。

## 3-4 判定の順と境界（改訂1）
- 順は固定：`NOT_STARTED`（開始 ≥ 今）→ `TOO_OLD`（今 − 開始 > 7日・**ちょうど7日は通す**）→ `PAST_MONTH`（開始の月 < 今の月）→ `CLOSED_MONTH`。Worker も同じ順（not_started → too_old → past_month・締めは GAS）。
- 月は JST（GAS は `Utilities.formatDate(…, SETTINGS.TIMEZONE)`＝Asia/Tokyo、Worker は +9 時間の UTC）。台帳の日時の読み（`_lbParseResvDate`）と締めの記録の月（`_lbFindClosedManifest` はシートの TZ）は設計24 と同じ前提（GAS プロジェクトとシートが Asia/Tokyo）。

## 4. N＝7日の根拠
- オーナーは週に1回、前の週の予約を見直せば足りる（週の定例のまわり）。7日あれば必ず1回の見直しが入る。
- 振替権の有効（6日）と同じ桁＝「直前の1週間」を直す範囲として業務の言葉が揃う。
- それより長く開けると、締めの前の精算（月をまたぐ）とぶつかる。月をまたいだ分は設計24 と同じく断る（PAST_MONTH）＝実効の範囲は「今月のうち・7日以内」。
- 定数 `LB_OCA.DAYS` 1つ（Worker は `OWNER_AFTER_DAYS`・検査で両方が同じことを確かめる）。

## 5. 画面（liff/index.html）
- 一覧が返すのは予約 ID・日時の表示・氏名・種別の印だけ（会員 ID・LINE ID は返さない・改訂1）。認可はオーナーかつ認可の正本（名簿に無い会員は FORBIDDEN）。
- オーナーの「顧客の詳細」の「今後のご予約」の下に、`line_listOwnerCancelAfter`（読むだけ・オーナーだけ・スイッチ off は `enabled:false` で空）が返した予約があるときだけ、見出し「過ぎたご予約」とカードを出す。カードは日時と種別の印・［無料で取り消す（オーナー）］。**説明文は書かない。**
- 確認は既存の［無料で取り消す（オーナー）］と同じ `window.confirm` の1段。
- 送るのは `line_ownerFreeCancelAfter`（opId つき・再試行しない一覧 `_NO_RETRY` に入れる）。成功・`ALREADY`・失敗の扱いは既存の `ownerFreeCancel` と同じ形（`_alreadyGone`・`_resvCodeText`）。それ以外の断りはサーバーの文（`message`）を出す。
- 詳細を開き直したら古い読みの結果は捨てる（`state._detailGen`）。
- 一覧に出す条件は取消の判定と同じ関数（`_lbOcaVerdict`・締めの判定だけは書くときに見る）。

## 6. スイッチ
- `LB_OWNER_CANCEL_AFTER`：`'1'` だけ on。GAS エディタで `lbOwnerCancelAfterSetOn()`／`lbOwnerCancelAfterSetOff()`（off は値を消す）。
- off の間：一覧は `{success:true, enabled:false, items:[]}`・取消は `NOT_ENABLED`（何も書かない）。

## 7. 個人情報
- 一覧はオーナーにだけ返す（会員名・日時）。既存の予約一覧と同じ範囲。
- 記録（booking_metrics）は trainerId と分だけ。氏名・会員 ID・予約 ID を書かない。

## 8. 不変条件（MODEL.md §3 に足す）
- **I-OCA1** 開始後の無料取消はオーナーだけ・スイッチ `LB_OWNER_CANCEL_AFTER='1'` のときだけ・開始から7日以内・今月・締めていない月・`confirmed` の行だけ。どれかが崩れたら何も書かない。
- **I-OCA2** 書く前に請求が読む予定（B1・1F）を開始の一致・題の顧客名の完全一致で1件以下に決める（決まらなければ何も書かない・D1 のときも Worker の前に）。台帳が正本のとき、B1 の1件を消して読み直し、残っていないことを確かめてから台帳を `cancelled` にする。
- **I-OCA3** Worker の取消は `afterStart` のときだけ開始後を受け、actor owner・outcome owner_free・7日・同じ月を確かめる。`afterStart` は真のときだけ指紋に入る。

## 9. 検査
`worker/test/owner-cancel-after.test.js`（GAS の本物の関数を身代わりの台帳・カレンダーで通す）・`worker/test/resv-cancel.test.js`（Worker を本物の SQLite で通す）に足す。
- 開始後に無料取消 → 台帳 cancelled・備考・B1 とトレーナーの予定が消える・振替権なし・cancel_notes（owner・owner_free）・通知・会員 ID を返す
- 二重に押す → 2回目 NOT_FOUND（画面は「すでに取り消されています」）・何も書かない
- トレーナー・お客様 → FORBIDDEN・何も書かない／スイッチ off → NOT_ENABLED
- 開始前 → NOT_STARTED／7日超 → TOO_OLD／先月 → PAST_MONTH／締めた月 → CLOSED_MONTH／consumed → ALREADY
- B1 が消えない・読み直すと残る → CAL_FAILED・台帳を書かない／部分一致・2件・1F → CAL_UNCLEAR・CAL_1F
- d1：Worker へ afterStart:true・owner_free・owner を送る
- Worker：開始後＋afterStart → cancelled・引当が消え used が戻る／afterStart なしの開始後は今どおり断る／7日超・オーナー以外は断る／指紋に afterStart
- 配線：入口・EDGE_AFTER_WRITE・EDGE_CALSYNC_AFTER・画面のボタンと送り先・再試行しない
- 壊して落ちることを確かめる

## 10. 反映
- GAS（オーナーの反映が要る）・LIFF・Worker（main で自動）。
- LIFF が GAS より先に出ても、古い GAS は `line_listOwnerCancelAfter` を知らない＝一覧が出ない（押せるボタンが出ない）＝安全。
- Worker が GAS より先でも、`afterStart` を送るのは新しい GAS だけ＝影響なし。新しい GAS が古い Worker に当たると `STATE_CONFLICT`→`ALREADY`（何も書かない）。
- 既定 off。オーナーが `lbOwnerCancelAfterSetOn()` を押してから出る。

## 11. 未確認・問い（COO／CEO）
- 「既に消化の記録」はカルテのトレーニングの記録（実施した印）を含めるか。今は台帳の状態（consumed 等）だけで断り、カルテは見ない（実施した日でもオーナーの判断で取り消せる）。
- 取消の後のお客様への LINE は今のオーナーの無料取消と同じ文（「ご予約を取り消しました…今回は無料」）。過ぎた日時の取消の知らせを送るかは業務の判断（今は送る）。送り損ねたときの送り直し（I17）は開始前だけ＝開始後の取消の知らせは送り直さない。

## 12. 関門①（Codex・2026-12-22）の指摘と対処
| 重さ | 指摘 | 対処 |
|---|---|---|
| 高 | 請求は B1 と 1F を読む（1F も `[RESERVED]`・体験・`_line` 以外は計上）。B1 だけの確かめでは請求に乗りうる | 1F に請求が読む形の予定があれば `CAL_1F` で何も書かない（§3-1 の5）。消すかは決めない（1F の予定の意味が予約と1対1と言い切れない） |
| 高 | 顧客名の部分一致で別の予約を消す | 開始の完全一致＋題の顧客名の完全一致・部分一致が1つでもあれば止める・13列目の ID と照合 |
| 高 | `_lbDeleteReservationEvents` は失敗を返さない | 開始後の経路では使わない。専用の `_lbOcaDeleteEvents`（消す例外・読み直しの残り・読めない＝CAL_FAILED） |
| 高 | `ownerFreeAfter` だけで PAST を外すと認可を迂回 | `ownerFreeAfter` は `_ownerFreeReq` を真にする＝オーナーでなければ FORBIDDEN。付けるのは専用の入口だけ（検査 ⑦-3 で数を固定） |
| 高 | 開始前の今の挙動を変えない | `_freeWin`・`_ownerApplied`・`_cxExpect` の計算は開始後の経路でだけ変える（`_freeWin=false`）。今の取消の検査（owner-same-day-free 等）がそのまま通る・開始後の今の入口は PAST（⑤） |
| 高 | Worker の normalize・hash・過去の拒否 | `afterStart` は真偽値だけ・owner と owner_free 以外は BAD_AFTER_START・期間は `ownerAfterRefusal`・指紋は真のときだけ（今の指紋と1文字も同じことを手で作った値と比べる A-7） |
| 高 | 締めの月の TZ | 設計24 と同じ前提（§3-4）。GAS の月は SETTINGS.TIMEZONE で明示。検査は TZ=UTC と JST の両方で全部を通す |
| 中 | 7日の境界・判定の順 | §3-4 で固定（ちょうど7日は通す）。GAS と Worker で同じ順。検査 ②-8・②-13・A-8 |
| 中 | 過去の予約の引当・quota | Worker を本物の SQLite で：時計を進めて開始後の予約を取り消し、引当が消え used が1戻る（A-4） |
| 中 | 一覧の会員 ID | 返さない（⑥-1） |
| 中 | 古い GAS のとき | 画面は `success && enabled` のときだけ出す・知らない操作でもエラーを出さない（⑦-11）。書き込みは専用の入口＝古い GAS は UNKNOWN_ACTION で何も書かない |
| 高（却下） | `compatTrainerReservations` の実物が無い | 一覧は Worker を通らず GAS の `listOwnerCancelAfter` だけが返す（compat は今のまま開始前だけ）。渡した束に入れていなかっただけで、今回は変えない |
| 中（一部） | Worker の status の写像 | 今の取消と同じ `booked` だけを受ける（`buildCancelPlan` の最初の確かめは変えていない） |

## 13. 関門②（Codex・2026-12-22）の指摘と対処
| 重さ | 指摘 | 対処 |
|---|---|---|
| 高 | トレーナーのカレンダーは同じ開始・`顧客名様` を含む予定を全部消す（別の予約を巻き込みうる・【消化】／［消化］を除いていない） | ちょうど1件のときだけ消す・2件以上は消さずに記録だけ・3つの消化の印を除く（検査 ③-10・壊して落ちることを確認）。トレーナーのカレンダーは請求・同期が読まない＝消さなくても取消は成立 |
| 高（却下） | 渡したフォルダでは検査が動かない | 写しの束に部品（_gas-lock-src.js 等）を入れていなかっただけ。作業ツリーで `RUN_ALL_JOBS=3 bash worker/test/run-all.sh` を TZ=UTC・Asia/Tokyo の両方で全部通した |
| 中 | `_line` の前後の空白で題が読めない | `\s*_line\s*$` で外す（`_lbNormName` が空白・様を落とす）。[TEST]・様・空白の組み合わせを検査 ③-11 |
| 中（設計どおり） | B1 を消した後に失敗すると台帳は confirmed のまま | §3-1 の6 のとおり：請求には乗らず回数は消化のまま＝顧客に多く請求しない側。押し直すと B1 が0件で確かめが通り台帳が揃う（検査 ③-7） |
| 中（却下） | D1 の経路を GAS から Worker まで通していない | GAS と Worker は別の実行環境。GAS は送る中身（④-1・④-4）、Worker は本物の SQLite で開始後の取消・引当・used（A-4）・指紋の互換（A-7）を確かめた。両者の境目の形（afterStart・owner_free・owner）は両方の検査で同じ値 |
