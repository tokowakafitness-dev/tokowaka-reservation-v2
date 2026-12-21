# 設計112 写しの押し出しがロックで見送られ続けても黙らない（2026-12-21 本番の障害の再発防止）

> 2026-12-21・CTO（CEO玄から受けた）。**改訂2（関門① 第1周 高4・中4・低2、第2周 高2・中2 を反映：回数をやめて時刻1つ・成功は2段が送れた回・印はロックの中で単調に・拾い役の flush・6分の計時と light の全体の長さ）**。GAS だけ（Worker・LIFF は変えない）。版の印 GAS `LB_HEALTH_BUILD`・`LB_EDGE_BUILD` を `2026-12-21k`。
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
- 待つのは `slots`（既に90秒）以外の3種類（all・fullSync は55秒・home は25秒＝§5）。入れ子（作業依頼の中）は取らないので待たない。`OTHER` は対象外。

## 3. 写しが古くなったら黙らない（直すこと2・改訂1＝関門① 第1周の指摘で作り直し）
- **数えるのは「回数」ではなく「役割の写しを最後に送れた時刻」1つ**：Script Property `LB_EDGE_ROLES_AT`（ミリ秒の数だけ）。
  - 書くのは `_pushToEdgeAllImpl` の `trainers` と `customers` の段が**両方とも例外なく終わった回だけ**（Worker へ送れた＝`_edgePost` は HTTP 200 以外で例外）。ロックを取れても送れなかった回・部分の回は書かない（関門① 高2）。light（all）でも fullSync でも同じ印（どちらも同じ2段を送る）。
  - ★**書くのは `_pushToEdgeAllImpl` の最後、ScriptLock を持っている間**（改訂2・関門① 第2周 高1）。写しを書く実行は必ず ScriptLock の持ち主（自分で取った light・fullSync か、ロックを持つ作業依頼の入れ子）なので、「読む→新しいときだけ書く」が持ち主どうしで1つずつになり巻き戻らない。設計100 で途中でロックを失った回（`_EDGE_LCTX.lost`・持っていない）は書かない。値は trainers の段を始めた時刻（送った中身の時点・控えめな側）。**設計47 の「記録はロックの外」の例外**：Script Property の読み1回・書き1回（数十ミリ秒）だけ保持が延びる。単調さのためにこの方を選ぶ。
  - 回数の読み→足し→書きをやめたので、同時の見送りで回数が消える・二重に数える経路が無い（関門① 高1）。
- **すぐ知らせる（既存の経路）**：`pushToEdgeLight` の最後（別の try・15分ごと）で `lbEdgeRolesWatch` が、`now − LB_EDGE_ROLES_AT ≥ 25分` なら既存のオーナー宛メール（`_lbAlertEmail()`＋`GmailApp.sendEmail`＝通数警告と同じ経路）で固定の文を1通。
  - 25分の根拠：Worker の役割の写しの期限は30分（`LIST_TTL_MS`）。15分ごとの写しが1回だけ見送られた回（約15分）では鳴らさず、2回目（約30分＝トレーナー画面が ROLES_STALE になる時刻）で鳴る。
  - 1つの「古い状態」につき1通：`LB_EDGE_ROLES_MAIL`＝`知らせた時点の LB_EDGE_ROLES_AT|日|その日の通数`。同じ ROLES_AT のままなら送らない・1日3通まで。送れたら書く（送れなければ次の回がもう一度試す）。同時に2本の light が同じ判定をすると2通になりうる（15分ごとの1本なので稀・害は重複だけ＝「原則1通」）。
  - `LB_EDGE_ROLES_AT` がまだ無い（反映の直後）ときは知らせない（日次点検が「記録なし」と出す）。
  - 文：最後に送れた時刻・何分たったか・「トレーナーのカルテが『権限がありません』、数値の欄が消える恐れ」・戻し方（GAS エディタで `pushToEdgeFullSync` を1回）・版。氏名・会員番号は持たない。止めるスイッチ `LB_EDGE_STALE_MAIL='0'`（既定は送る）。
  - ロックの見送りだけでなく、送信の失敗（Worker 側の5xx 等）で写しが古くなった場合も同じ線で鳴る。
  - ★light のトリガーそのものが消えたときは鳴らない（watch が走らない）。そこは既存の日次点検 `trigger_missing`（自己修理が作り直す）と保全部隊の `beat_old`（心拍が2時間来ない）に任せる。
- **毎日の点検**（`lbLockCountDailyCheck`・段「枠のすぐ押し出し」の「ロックの競合」）に足す：
  - `push_lock_skip`（warn）：昨日 all／home／fullSync を見送った回数（取り直しで救えた `retryGot`・取り直した `retry` も添える）。
  - `push_roles_stale`（high）：点検の時点で `LB_EDGE_ROLES_AT` が30分より前。`push_roles_never`（warn）：記録が無い。
  - `write_lock_hold_long`（warn）：昨日、書き込みが ScriptLock を10秒より長く持った（op ごとの最長）。
  - key は動的（`add(lc[i].key…)`）＝`LB_TRIAGE` に無い key は B。既存の `push_lock_over10`・`write_lock_busy` と同じ扱いで、`LB_TRIAGE`↔`SQ_KEYS` の一致（`gas-squad.test.js` I-SQ5-1）・`self-heal-triage.test.js` の対象に入らない（どちらも `LB_TRIAGE` の key の集合を見る）。★保全部隊へは名前ではなく `?` として届く（Worker の `sqRebuild` が `SQ_KEYS` に無い key を `?` に置き換える・worker/src/lib/squad-schema.js）＝既存のロックの key と同じ劣化。名前で出すには `LB_TRIAGE`・`booking-health-triage.md`・Worker の `SQ_KEYS`・Mac の写しを同時に変える必要がある＝今回の範囲外（提案）。

## 4. 保持の長さを測る（直すこと3・測るだけ）
- 押し出し：既存の `LB_EDGE_PUSH_COUNT` の `holdMax`／`holdSum`／`over10Sum`／`waitMax` に、`retry`（取り直した回）・`retryGot`（取り直しで取れた回）を足す（`LB_LC.SUM`）。`waitMax` は2回の待ちの合計。
- **書き込み（新）**：`_lbTakeWriteLock` が自分で取ったときだけ、呼ぶ側へ渡すロックを薄い包みにし、`releaseLock()` で「取ってから放すまで」を op ごとに `_LB_LOCK_TALLY[op]` の `holdMax`／`holdSum`／`over10Sum` に足す（メモリだけ・I/O なし＝保持を延ばさない）。**S3 の `_lbResvGate`（ロックの後の /resv/status）もその op の保持に入る**。包みは `hasLock`／`tryLock`／`waitLock`／`releaseLock` を本物へ渡す。2回目の `releaseLock` は数えない。入れ子（変更から呼ばれる予約の芯）は本物をそのまま返す＝保持は外側の op（change）に入る（どの処理が握ったかは外側で数える）。
  - 書くのは既存の出口の `_lbWlFlush`（放した後）。★トリガーから走る拾い役（op `pickup`・`lbCalSyncTick`）には出口の flush が無い（関門① 高3）＝包みが `pickup` を放した直後に `_lbWlFlush()` を呼ぶ（顧客の応答に乗らない経路だけ）。ほかの出口の無い経路は下限（未確認として MODEL に書く）。
  - 14か所の呼び出しは `var lock = _wl.lock` の後、`if (_wl.owned) lock.releaseLock()`（芯は `_lbOwnedLock`）にしか使っていない（関門① で確認）。
- `lbLockCountText`（作業依頼 `remaining {writePerf:true}`）は記録の全項目を出す作り＝新しい項目も自動で出る。
- **測らないもの（未確認のまま）**：`warmupCache`・`_lbDwLocked`・`_sweepWithLease`・`_lbBothFail*` 等の書き込み以外の ScriptLock。

## 5. 6分の上限（関門① 高4・中）
- 設計100 の打ち切り（`RUN_STOP_MS`＝4分半）は `ctx.runT0` から数える。**`runT0` を「待ち始め」に変える**＝取り直しで待った分だけ本体の持ち時間が減る（オンのときの上限は今と同じ4分半＋後段）。オフのときは今までどおり（本体の長さはふだん約45秒）。
- home の取り直しは **25秒**（合計30秒）に抑える：本体の打ち切り `EDGE.BUDGET_MS`（4分）は本体の開始から数えるため、待ちの分だけ後ろへずれる。4分＋30秒＋shadow の掃除で6分に余裕を残す。all・fullSync は55秒（合計60秒）。
- 2回目の `tryLock` が例外を投げたら取れなかったことにして見送り（数える）。1回目の例外は今のまま投げる（設計47 と同じ）。
- ★light の全体の長さを測る（改訂2・関門① 第2周 高2）：後段（`lbDwPullBehind`・`lbDualWriteDrain`・体験の写し）はそれぞれ回数・時間の上限を持つが、合計の上限は今は測っていない。light の最後に全体の長さを `LB_EDGE_PUSH_COUNT` の `lightRun.runMax` に書き、日次点検 `light_run_long`（warn）で5分を超えた日を出す（6分の手前で気づく）。取り直しの待ち（最大60秒）を足した後の実測で後段に予算を入れるかを決める。
- 心拍（`lbSquadBeat`）は開始から3分を過ぎた回は見送る＝写しを優先する既存の規則のまま（1時間に1回の間引き。取り直しが続く日は `skipped_late` が増える＝既存の数で見える）。

## 6. 顧客への影響（関門③で問うこと）
- 取り直しで取れた回は、今まで見送っていた時間帯に約45秒ロックを握る＝その間の書き込み（10秒待ち）は BUSY を返しうる（「混み合っています・何も変更されていません」）。**今までと同じ握り方の回が増えるだけ**で、新しい種類の失敗は無い。BUSY の回数は既存の `write_lock_busy` で翌日に見える。
- 役割の写しが古くなってカルテ・数値・会員画面が止まる（数時間）より、混んだ時間帯の BUSY（数十秒）を選ぶ。設計100（`LB_PUSH_YIELD`）をオンにすれば保持は段ごとに短くなる（別の判断）。
- メールはオーナーだけ・固定の文・1つの古い状態に1通・1日3通まで。

## 7. 不変条件（MODEL.md §3 に足す）
- **I-EL1 写しの押し出し（all・fullSync は55秒・home は25秒）は、5秒で取れなければ同じ実行の中でもう1回だけ待つ。トリガーは作らない。入れ子は取らない・待たない。slots は今の90秒のまま。設計100 の打ち切りは待ち始めから数える。**
- **I-EL2 写しが古くなったら必ず誰かが気づく：役割の写し（trainers と customers の段が両方送れた時刻 `LB_EDGE_ROLES_AT`・写しを書く実行が ScriptLock を持つ間に新しいときだけ書く）が25分より古ければ、15分ごとの light の最後でオーナーへ既存のメールで1通（1つの古い状態に1通・1日3通まで・`LB_EDGE_STALE_MAIL='0'` で止める）。日次点検は昨日の見送り（`push_lock_skip`）と、いまの古さ（`push_roles_stale`）を出す。light のトリガーが消えたときは trigger_missing と beat_old に任せる。**
- **I-EL3 書き込みが ScriptLock を持った長さは op ごとに数える（`_lbTakeWriteLock` が自分で取ったときだけ・放したときにメモリへ・書くのは放した後）。S3 の `_lbResvGate` はその op の保持に入る。拾い役は放した直後に書く。**

## 8. 検査（入口から通す）
`worker/test/gas-edge-lock-retry.test.js`：
- R1 5秒の間に空かなかったが取り直しの間に空いた → 本体が走る・`retry=1`・`retryGot=1`・`skip` と `LB_EDGE_LOCK_SKIPS` は増えない。home の取り直しは25秒・all は55秒。
- R2 取り直しでも空かない → 見送り・`skip=1`・`retry=1`・`retryGot=0`。2回目の tryLock の例外も見送りで数える。
- R3 trainers と customers が送れた回だけ `LB_EDGE_ROLES_AT` を書く・片方が失敗した回は書かない・ロックを持っている間に書く・古い値で上書きしない・ロックを失った回（lost）は書かない・作業依頼の入れ子でも書く・fullSync でも書く。
- R4 `lbEdgeRolesWatch`：24分は送らない・25分で1通（宛先・件名・本文の固定の文）・同じ古い状態の2回目は送らない・送れたら（ROLES_AT が進んだら）次の古い状態でまた1通・1日3通まで・`LB_EDGE_STALE_MAIL='0'` で送らない・記録が無ければ送らない・メールが失敗したら次の回にもう一度。
- R5 入れ子（作業依頼のロックの中）→ 取り直さない・外側のロックは持ったまま。slots は取り直さない（`LOCK_SKIP`）。
- R6 設計100 の文脈の runT0 は待ち始め。
- R7 日次点検：light の全体が5分超 → `light_run_long`、昨日の skip／retryGot → `push_lock_skip`、ROLES_AT が31分前 → `push_roles_stale`（high）、無い → `push_roles_never`、書き込みの holdMax>10秒 → `write_lock_hold_long`。
- R8 書き込みの保持：取って放すまでの時間が op に入る・入れ子は包まない・2回放しても1回分・包みの `hasLock` が本物と同じ・pickup は放した直後に書く。
- 壊して落ちる：取り直しを消す／ROLES_AT を段の成否で絞るのを外す／メールの条件を消す／保持の記録を消す → それぞれ落ちることを確かめる。

## 9. 触る関数
gas/PushToEdge.js：`_edgeLocked`・`_pushToEdgeAllImpl` の `step`（2段の成否だけ）・`pushToEdgeLight`（最後に1行）・新 `_edgeTallyRetry`・新 `_edgeRolesNote`・新 `lbEdgeRolesWatch`・定数 `LB_EDGE_RETRY_MS`・`LB_EDGE_ROLES`・`LB_EDGE_BUILD`。
gas/LineBooking.js：`LB_LC.SUM`（retry・retryGot）・`_lbTakeWriteLock`・新 `_lbWlHoldWrap`・`lbLockCountDailyCheck`・`LB_HEALTH_BUILD`。

## 10. 関門の記録
- 関門① 第1周（条件付き差し戻し）：streak のロック外の読み→足し→書き（高）・fullSync の成功の定義（高）・拾い役の flush 漏れ（高）・6分の計時（高）・2回目の tryLock の例外（中）・SQ_KEYS（中）ほか → 改訂1：回数をやめて時刻1つ・2段が送れた回だけ・pickup は放した直後に flush・runT0 を待ち始めに・2回目の例外は見送り。
- 関門① 第2周（条件付き）：時刻の印の競合（高）→ 印は ScriptLock を持つ間に書く（持ち主どうしで1つずつ）。後段を含む6分（高）→ light の全体の長さを測り `light_run_long`。SQ_KEYS → `?` で届く劣化を明記（範囲外）。メールの二重（低）→「原則1通」と明記。
- 関門② 第1周：高・中なし。低2：通数の記録が壊れていると `capped` で黙る → 壊れていたら0として送る（R4-13）／送れた後に記録を書けないと次の回にもう1通 → 黙るより重複を選ぶ（コメントで明記・直さない）。
