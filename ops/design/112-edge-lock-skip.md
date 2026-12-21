# 設計112 写しの押し出しがロックで見送られ続けても黙らない（2026-12-21 本番の障害の再発防止）

> 2026-12-21・CTO（CEO玄から受けた）。GAS だけ（Worker・LIFF は変えない）。版の印 GAS `LB_HEALTH_BUILD`・`LB_EDGE_BUILD` を `2026-12-21k`。
> 関連：設計47（ロックの競合を数える・I81・I82）、設計100（段ごとに放す・I-CS1・既定 off）、設計105 S3（書き込みの中で `_lbResvGate`）。

## 目的（1行）
写し（light／home／fullSync）がほかの実行の ScriptLock で見送られても、同じ実行の中でもう少し待って取り直し、それでも続けば役割の写しが古くなる前後にオーナーへ知らせ、毎日の点検に見送りと保持の長さを出す。

## 1. 起きたこと（事実・2026-12-21）
- 13:29〜16:20 ごろ、`pushToEdgeLight`（15分ごと）→ `pushToEdgeAll(false)` → `_edgeLocked(…, null, 'all')` が `tryLock(5000)` を取れず見送り続けた（実行ログ 16:22:29「ほかの押し出しが動いているので今回は見送ります（all・5秒待ちました）」・実行は「完了」）。
- Worker の `rolesTooOld`（worker/src/routes/compat.js・`LIST_TTL_MS` customers／trainers＝30分）が k_・n_・p_ を FORBIDDEN ROLES_STALE、m_ を 503 にした。15分ごとの写しが **2回続けて** 見送られると30分を超える。
- 見送りは `_edgeRecordLockSkip`（`LB_EDGE_LOCK_SKIPS`＝累計・最後の時刻）と `_edgeTallySkip`（`LB_EDGE_PUSH_COUNT` の `skip`）で数えるだけで、日次点検（`lbLockCountDailyCheck`）は `skip` を読んでいなかった。保全部隊の心拍（`lbSquadBeat`）は押し出しの成否に関係なく `pushToEdgeLight` の最後で送る＝心拍は新しいまま。**誰も気づけない形**だった。
- 同じ時間帯に ScriptLock を持つ実行：`pushToEdgeSlots` 57秒・`lbCalSyncTick` 39秒（S3 の拾い役 `_lbS3PickupWithLock`＝書き込みのロック）・`doGet` 30秒（予約の書き込み）。S3 で予約の書き込みの中に `_lbResvGate`（Worker の /resv/status を1回読む・0.3〜0.8秒）が入った。**どれがどれだけ握ったかは測っていない（未確認）**＝書き込み側の保持の長さは今は記録が無い。
- 手動の `pushToEdgeFullSync`（16:22・87秒）で戻った。

## 2. 最小の手段の比較（直すこと1）
| 案 | 中身 | トリガー数 | 戻せるか | 危うさ |
|---|---|---|---|---|
| A 同じ実行の中で長く待つ | 5秒で取れなければ、もう1回 `tryLock(55000)`（合計 最大60秒） | 増えない | 定数1つ | 待つ間は実行時間を使う（ロックは持たない）。取れた後は今までどおり握る＝混んでいる時間帯に書き込みが BUSY になる回が増えうる（§5） |
| B 一回きりのトリガーで1〜2分後に取り直す | 見送ったら `ScriptApp.newTrigger().after(90000)` | **+1（ふだん18本→19本）** | 消す処理が要る | ふだん18本・`trigger_near_limit` は19本で鳴る・上限20。毎回鳴らす／自己修理（18本以下）とぶつかる／作り損ねると取り直しも無い |
| C 待ちを最初から60秒に | `tryLock(60000)` 1回 | 増えない | 定数1つ | 「最初の5秒で取れなかった＝昔なら見送っていた回」が数えられない |

**採るのは A。** B はトリガーの上限（§7 天井）に当たる。C は効果は同じだが、取り直しで救えた回（`retryGot`）を数えられず、効いたかを確かめられない。

### 2-1 数字の根拠
- 最初の待ち 5秒は今のまま（書き込みと重なった短い回はこれで足りる）。取り直しは 55秒・合計60秒。
- 12/21 に並んだ実行の最長は 57秒（`pushToEdgeSlots`・実行の長さ＝ロックの外の作り直しも含む上限）。**1本の長い保持を丸ごと待てる長さ**として60秒。
- GAS の6分：light の本体は約45秒（12/21 の `holdMax` の目安）＋待ち60秒＋その後の段（`lbDwPullBehind`・`lbDualWriteDrain`・心拍・体験の写し）。心拍は開始から3分（`LB_SQUAD.LATE_MS`）を過ぎた回は見送る＝写しを優先する既存の規則のまま。home の本体の打ち切りは4分（`EDGE.BUDGET_MS`）＋60秒＝5分で6分に収まる。fullSync（約87秒）＋60秒も収まる。
- 待つのは `slots`（既に90秒）以外の3種類（all・home・fullSync）。入れ子（作業依頼の中）は取らないので待たない。`OTHER` は対象外。

## 3. 見送りが続いたら黙らない（直すこと2）
- 新しい Script Property `LB_EDGE_STREAK`（JSON・数と時刻だけ）：`{ all:{n,first,last,okAt}, home:{…}, fullSync:{…}, mail:{day,n,at} }`。
  - 見送ったとき：その種類の `n`（続けて見送った回数）を+1・`first`（続き始め）・`last`。
  - 自分でロックを取って本体まで走ったとき（ロックを放した後に）：その種類の `n=0`・`okAt=今`。**fullSync が走ったら all の続きも閉じる**（fullSync は名簿・担当も送る）。入れ子の回は書かない（作業依頼のロックの中で書かない＝設計47）。
  - ロックの外で読み→足し→書く（同時に終わった2件の片方が落ちうる＝下限・設計47 と同じ）。`okAt` は大きい方を残す（巻き戻さない）。
- **すぐ知らせる（既存の経路）**：all が **2回続けて** 見送られた（＝役割の写しが30分を超えた／超える）とき、既存のオーナー宛メール（`_lbAlertEmail()`＋`GmailApp.sendEmail`＝通数警告と同じ経路）で固定の文を1通。続き1回につき1通（`mail.at >= all.first` なら送らない）・1日3通まで。文：最後に走れた時刻・続けた回数・「トレーナーのカルテが『権限がありません』になる恐れ」・戻し方（GAS エディタで `pushToEdgeFullSync` を1回）。氏名・会員番号は持たない。止めるスイッチ `LB_EDGE_STALE_MAIL='0'`（既定は送る）。
- **毎日の点検**（`lbLockCountDailyCheck`・段「枠のすぐ押し出し」の「ロックの競合」）に足す：
  - `push_lock_skip`（warn）：昨日 all／home／fullSync を見送った回数（取り直しで救えた回 `retryGot` も添える）。
  - `push_copy_stale`（high）：いま all の続きが2回以上、または最後に走れたのが30分より前。
  - `push_streak_unreadable`（high）：`LB_EDGE_STREAK` が壊れている。
  - `write_lock_hold_long`（warn）：昨日、書き込みが ScriptLock を10秒より長く持った（op ごとの最長）。
  - いずれも key は動的（`add(lc[i].key…)`）＝`LB_TRIAGE` に無い key は B（既存の `push_lock_over10` と同じ扱い）。保全部隊の `SQ_KEYS` は変えない（Worker と Mac の写しを同時に変える必要がある＝今回の範囲外・提案に回す）。

## 4. 保持の長さを測る（直すこと3・測るだけ）
- 押し出し：既存の `LB_EDGE_PUSH_COUNT` の `holdMax`／`holdSum`／`over10Sum`／`waitMax` に、`retry`（取り直した回）・`retryGot`（取り直しで取れた回）を足す（`LB_LC.SUM`）。
- **書き込み（新）**：`_lbTakeWriteLock` が自分で取ったときだけ、呼ぶ側へ渡すロックを薄い包みにし、`releaseLock()` で「取ってから放すまで」を op ごとに `_LB_LOCK_TALLY[op]` の `holdMax`／`holdSum`／`over10Sum` に足す（メモリだけ・I/O なし＝保持を延ばさない）。既存の出口の `_lbWlFlush`（放した後）が書く。**S3 の `_lbResvGate`（ロックの後の /resv/status）も同じ保持に入る**＝op（reserve・cancel・change・pickup…）ごとに分かれて数わる。包みは `hasLock`／`tryLock`／`waitLock`／`releaseLock` をそのまま本物へ渡す。持っていなかった（入れ子）ときは本物をそのまま返す（今と同じ）。
- `lbLockCountText`（作業依頼 `remaining {writePerf:true}`）は記録の全項目を出す作り＝新しい項目も自動で出る。
- **測らないもの（未確認のまま）**：`warmupCache`・`doGet` の書き込み以外の ScriptLock・`_lbDwLocked`・`_sweepWithLease` 等。必要なら次の設計で。

## 5. 顧客への影響（関門③で問うこと）
- 取り直しで取れた回は、今まで見送っていた時間帯に約45秒ロックを握る＝その間の書き込み（10秒待ち）は BUSY を返しうる（「混み合っています・何も変更されていません」）。**今までと同じ握り方の回が増えるだけ**で、新しい種類の失敗は無い。BUSY の回数は既存の `write_lock_busy` で翌日に見える。
- 役割の写しが古くなってカルテ・数値・会員画面が止まる（数時間）より、混んだ時間帯の BUSY（数十秒）を選ぶ。設計100（`LB_PUSH_YIELD`）をオンにすれば保持は段ごとに短くなる（別の判断）。
- メールはオーナーだけ・固定の文・1続きに1通・1日3通まで。

## 6. 不変条件（MODEL.md §3 に足す）
- **I-EL1 写しの押し出し（all・home・fullSync）は、5秒で取れなければ同じ実行の中でもう1回だけ最大55秒待つ（合計60秒）。トリガーは作らない。入れ子は取らない・待たない。slots は今の90秒のまま。**
- **I-EL2 写しが古くなったら必ず誰かが気づく：all の見送りが2回続いたら、オーナーへ既存のメールで1通（続き1回につき1通・1日3通まで・`LB_EDGE_STALE_MAIL='0'` で止める）。日次点検は昨日の見送り（`push_lock_skip`）と、いまの続き（`push_copy_stale`）を出す。続きの記録 `LB_EDGE_STREAK` はロックの外で書く。**
- **I-EL3 書き込みが ScriptLock を持った長さは op ごとに数える（`_lbTakeWriteLock` が自分で取ったときだけ・放したときにメモリへ・書くのは放した後）。S3 の `_lbResvGate` はその op の保持に入る。**

## 7. 検査（入口から通す）
`worker/test/gas-edge-lock-retry.test.js`：
- R1 5秒の間に空かなかったが55秒の間に空いた → 本体が走る・`retry=1`・`retryGot=1`・`skip` は増えない・`LB_EDGE_LOCK_SKIPS` は増えない。
- R2 60秒たっても空かない → 見送り・`skip=1`・`retry=1`・`retryGot=0`・`LB_EDGE_STREAK.all.n=1`。
- R3 2回続けて見送り → メール1通（宛先・件名・本文に固定の文・最後に走れた時刻）・3回目は送らない・走れたら `n=0`・次の続きでまた1通。1日3通まで。`LB_EDGE_STALE_MAIL='0'` なら送らない。
- R4 入れ子（作業依頼のロックの中）→ 取り直さない・待たない・streak を書かない・外側のロックは持ったまま。
- R5 slots は取り直さない（今の90秒のまま・`LOCK_SKIP`）。
- R6 fullSync が走ったら all の続きも閉じる。
- R7 日次点検：昨日の skip／retryGot → `push_lock_skip`、続き2回 → `push_copy_stale`（high）、壊れた streak → `push_streak_unreadable`、書き込みの holdMax>10秒 → `write_lock_hold_long`。
- R8 書き込みの保持：`_lbTakeWriteLock` で取って放すまでの時間が op に入る・入れ子は包まない・放した後に書く・包みの `hasLock` が本物と同じ。
- 壊して落ちる：取り直しを消す／メールの条件を消す／保持の記録を消す → それぞれ落ちることを確かめる。

## 8. 触る関数
gas/PushToEdge.js：`_edgeLocked`・`_edgeTallySkip`（取り直しの数）・新 `_edgeStreakNote`・新 `_edgeStaleMail`・定数 `LB_EDGE_RETRY_MS`・`LB_EDGE_STREAK_PROP`・`LB_EDGE_BUILD`。
gas/LineBooking.js：`LB_LC.SUM`（retry・retryGot）・`_lbTakeWriteLock`・新 `_lbWlHoldWrap`・`lbLockCountDailyCheck`・`LB_HEALTH_BUILD`。
