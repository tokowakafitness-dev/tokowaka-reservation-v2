# 設計121 見回りが作り直した招待の予定に、体験の記録の鍵をそろえる（2026-12-24）

> 2026-12-24・CTO。体験の招待の持ち主の会話（【PT】紹介体験URL発行機能）の了承と希望「作り直したとき trial_id と hold_b1_id を新しい B1 の ID にそろえ、記録には古い ID も1行残す」に沿う。設計119 §11 で見つけた既存の穴。
> 不変条件：MODEL.md I-TRI1・I-TRI12・I-TRI25 と、新しく足す I-TRI28

## 0. 目的（1行）
確定済みの招待の予定が外から消えて見回り（`_lbTrialRepairOne`）が作り直したとき、記録の鍵 `trial_id`（＝B1 の予定 ID）が古いまま残り、①数値で1回の体験が2か所に出る ②「来なかった」が予定を見つけられない ③見回りが2行目を足す、を無くす。

## 1. 鍵 trial_id の読み手・書き手（grep で数えた）
| 場所 | 何で引くか | 古い鍵のままだと |
|---|---|---|
| 券 `entry_tickets.trial_id`／`hold_b1_id` | 券の ID | hold だけ新しく、trial_id は古い（今の穴） |
| `trial_log`（シート）・`_lbTrialRowPut`・`_lbTrialFind` | trial_id | — |
| D1 `trial_log`（`/trial/rows`・trial_id で UPSERT・rev が大きいときだけ） | trial_id | 鍵を変えると古い行が D1 に残る（消す窓口が無い） |
| `n_trial`（routes/trial.js）・`trialNumbers` | 行を数える | 古い行が生きていれば二重 |
| 経営の書き出し `SQL_S4`（mgmt-export.js） | 行を数える（取り消しも booked に入る） | 同上・取り消しの行も1件に数える |
| 契約率の材料（calc-inputs.js）→ `contractCounts`（trainer-rates.js） | `bookings.b1_event_id`・billing の明細の `key` ＝ trial_id | 新しい予定は「結果の未入力」、記録は「記録の外」 |
| `trialResultSave`（来なかった） | `getEventById(row.trial_id)`・D1 は `b1EventId: row.trial_id` | 予定が見つからず noshow_kept |
| `_lbTrialReconcile` | B1 の予定 ID → 行 | 新しい予定に route=sweep の2行目 |
| `trial_notices` の鍵 `trial_id｜種類｜日`・列 trial_id | 列で行を引く（`lbTrialConfirmRetry`・結果の知らせ） | 鍵の文字列は作業の同一性だけ。送り直しは列 trial_id で行を引く |
| 結果の取り消しの控え（Cache `trundo_`）・来なかったの op（`'TN'+sha(trial_id)`） | trial_id | 開始の後にしか作らない |
| billing（会社 repo）・S2 の取り込み | カレンダーの予定 ID | 予定そのものを読む（trial_log は読まない） |

## 2. 比べた手段
| 案 | 中身 | 数値 | 来なかった | 見回り | 半端になる所 | 採否 |
|---|---|---|---|---|---|---|
| 甲（希望） | 作り直したら鍵を新しい B1 の ID にそろえる。古い行は消さず attended=cancelled・repair=rekeyed で1行残し、数える側（n_trial と契約率の材料の2か所の SQL）で rekeyed を外す | 1件（新しい予定と記録が同じ鍵で結べる） | 鍵の予定が在る | 鍵で行が見つかる | 3つの書き込み（新しい行・古い行の印・券）。全部ロックの中で、順と冪等で次の回に収まる（§3） | **採る** |
| 乙 | 鍵は変えない。予定を引く側は券の hold_b1_id を使い、数える側で同じ体験を1件にまとめる | 契約率で結ぶには D1 に今の B1 の ID が要る＝D1 の表に列を足す（migration・trialSchemaOk・GAS と Worker の列の許可リスト）＝面積が大きい | 券を引けば見つかる | 券の印で外せる | 少ない | 採らない（数える側に今の予定 ID が無い） |
| 丙 | 消えた予定を元の ID で戻す（Calendar API の取り消しの取り消し） | — | — | — | — | 採らない（高度なサービス＝OAuth の範囲を広げる・CEO の領分） |

★古い行を attended=cancelled だけで残すと、数える側（n_trial の取り消し・SQL_S4 の booked）が1件増える。そこで repair=rekeyed の印を付け、n_trial と契約率の材料の SQL で外す（SQL_S4 は §7）。Worker の反映が GAS より遅れても、母数（取り消しを除く）は二重にならない（取り消しの数だけが1件多い）。

## 3. 書く順（_lbTrialRepairOne の中・見回りのロックの中）
```
今のまま：B1・担当の予定を置き直す（hold_b1_id が新しい ID）→ 読み直して印・券・担当・時刻が合う
新：_lbTrialRekey（hold_b1_id ≠ trial_id のときだけ）
  ① 古い行に attended=cancelled・repair=rekeyed（rev+1＝D1 の写しも上書きされる）★先に書く
  ② 新しい鍵の行が無ければ、古い行の中身（お客様・紹介者・person_key・作った時刻）を写して作る（attended・repair は空・_lbTrialRowPut＝鍵で upsert）
  ③ 確定の知らせの作業（c_*・送った分も）の列 trial_id を新しい鍵へ（鍵の文字列は変えない）。確定の知らせを置く処理は、同じ体験・種類・宛先の行が在れば置かない
  ④ 券の trial_id を新しい鍵に（保存は今の _lbTrialRepairOne の最後の1回）
  どこかで書けなければ 'fail' → 券は直し中のまま（次の回の見回りが同じ予定を読み直し、①②は鍵で引くので冪等）
券を used に → 確定の知らせ（まだなら）は新しい鍵で
```
- **①を先に書く理由**：写しの押し出し（lbTrialPushRows）はロックの外でシートを読む。①②の間に読まれても、落ちて②が次の回になっても、「古い行も新しい行も数える」時を作らない（その間は0件＝答えない側。次の見回り〔10分〕で収まる）
- **呼び手と同じ表の写しで書く**（別に読み直すと、呼び手の古い写しが後で古い行を上書きして印を消す）
- **そろえない**：開始を過ぎた体験（結果・結果の知らせ・来なかったの op が古い鍵に付く）と、予約の正本が D1 の間（bookings の b1_event_id を直す手段が GAS に無い）。数だけ `LB_TRIAL_SWEEP.rekey.skipPast／skipD1`。このとき「来なかった」は券の hold_b1_id の予定を印・券・担当・時刻で確かめて使う（`_lbTrialInviteB1Of`）
- **見回り**：作り直した招待の予定（券の hold_b1_id）には下の共通の入口が行を作らない（足した数にも入れない）。鍵をそろえる前の窓・そろえない場合の両方で2行目を作らない。説明欄の印だけでは除かない（券が無い・壊れた予定まで漏らさないため・関門② 2回目 中4）
- **予定から拾う行の共通の入口**：`_lbTrialRowPut` は route=sweep の新しい行を、作り直した招待の予定（券の hold_b1_id で、券の trial_id が別）には作らない（`_lbTrialHeldByInvite`・1回の実行の中だけ覚え、券を書いたら捨てる・券が読めなければ作らない側・数える guard.inviteOwned）。設計120 の遡り（`lbTrialBackfillTick`）もこの入口を通るので、鍵をそろえなかった招待に遡りの2行目を作らない。★遡りの数え（tally・created）は1件多く出る＝案：遡りの `lbTrialBackfillTick` で `_lbTrialRowPut` が null のときは created と tally に足さず skip に数える（数値の会話の関数なので入れていない）

- **来なかった（D1 の間）**：券の予定を使ったときは、D1 の trial_noshow も同じ予定を指す（券に D1 の予約 ID があれば reservationId・無ければ hold_b1_id）

## 4. 判定できないとき
- 古い行が無い（あるはずの行が無い）→ 'fail'（直し中のまま・`rekey.noRow`）。行を推し量って作らない
- 券の表が読めない → 今の直しの例外と同じ（直し中のまま）

## 5. 本番で既に起きた行の確かめ方（読むだけ・案。直す処理は作らない）
作業依頼（読むだけ）で次の数を出す：
1. `entry_tickets` で status=used か repair_required、trial_id が空でなく hold_b1_id ≠ trial_id の券の数（券の下4桁だけ）
2. その券の trial_id の行が trial_log に在るか・hold_b1_id の行が在るか（在る／無いの数だけ）
3. trial_log の route=sweep の行のうち、行の trial_id の B1 の予定の説明欄に `channel：trial_invite` と `券：` がある行の数（見回りが足した2行目）
0件なら何もしない。1件以上ならオーナーに数だけ上げ、直し方は別に決める（今の _lbTrialRekey を1件ずつ手で呼ぶ案・sweep の行を cancelled にする案）。

## 6. 検査
`worker/test/gas-trial-repair-id.test.js`（GAS の見回りから入り、写しを本物の Worker の /trial/rows に入れて n_trial を呼ぶ）：①数値 1件（n_trial・契約率の材料の SQL と contractCounts・SQL_S4）②来なかったで作り直した予定が消える ③見回りが行を足さない／途中の失敗（新しい行・古い行の印）で直し中のまま→次の回に収まる・2回走っても同じ・pending の知らせが新しい鍵へ・開始の後と D1 の間はそろえない。`gas-trial-sweep.test.js` G2 を新しい形に。
壊して確かめた（関門② の直しの分も）：①と②の順を逆にする（X1・X1b）・置き直しの同じ宛先の除外を外す（Q2）・D1 の trial_noshow を古い鍵に戻す（P5）・そろえる呼び出しを外す（K1）・見回りの印の除外を外す（X3）・2か所の SQL の rekeyed の除外をそれぞれ外す（D1・D2）・来なかったの券の予定の引き直しを外す（P3）・呼び手と別の表の写しで書く（K3）

## 7. 反映
- GAS（見回り・来なかった）と Worker（2か所の SQL）。Worker は main に入ると出る。GAS の反映は1回
- 戻し方：GAS を前の版に（そろえた行はそのまま正しい）。Worker の SQL は rekeyed の行が無ければ何も変えない

- ★**経営の書き出し（mgmt-export の SQL_S4）は変えていない**：SQL は会社側の設計書（mgmt-dashboard/DESIGN.md §3-2-5）と一字一句同じ契約（`mgmt-export.test.js` X25・fixtures/mgmt-export-sql/S4.sql・MX_VERSIONS.spec）。鍵をそろえた古い行はそこで「予約1・取り消し1」に出る（体験の数は取り消しを除けば1件のまま）。外すなら会社側の設計書・写し・spec の版を同じ変更で直す（提案）

- **d1 の間（設計105 改訂6・移行の版 e101300 はまだ main に無い）**：鍵はそろえない。「来なかった」は B1 を鍵の予定→無ければ券の予定（印で確かめる）で消し、D1 の trial_noshow は券の予約 ID か古い鍵（D1 の b1_event_id は作り直しで変わらない）を指す。作り直した予定が消せずに残れば、D1 を取り消せても noshow_kept=B1_LEFT を残し B1 の job を拾い役へ（cal_b1:false）＝黙って「済み」にしない（X-9 の1）。e101300 の trial_move の commit は events に hold_b1_id を送り D1 の b1_event_id を新しくするので、その後の trial_noshow（予約 ID が無い券）は古い鍵では STATE_CONFLICT＝D1_STATE_CONFLICT を残して消さない（見える・黙らない）

## 8. 関門②（Codex・2026-12-24）
| # | 重 | 指摘 | 対処 |
|---|---|---|---|
| 1 | 高 | 来なかった（D1 の間）で券の予定を消すのに、D1 の trial_noshow は古い鍵を指す | 券の予約 ID か hold_b1_id を指す（§3）。検査 P5 |
| 2 | 高 | 新しい行→古い行の印の順だと、その間（押し出しはロックの外で読む）・途中で落ちたときに両方数える | 順を逆に（古い行の印が先＝その間は0件）。検査 X1・X1b（途中の写しで n_trial＝0） |
| 3 | 中 | 知らせの鍵の文字列を変えないので、置き直しで同じ宛先の作業が2つになりうる | 送った分も列 trial_id を新しい鍵へ・確定の知らせを置く処理は同じ体験・種類・宛先の行が在れば置かない。検査 Q1・Q2 |
| 4 | 中 | 純粋関数（trialNumbers・contractCounts）は rekeyed を外さない | 直さない：D1 から読む入口は3か所の SQL だけで、そこで外す（I-TRI28 に書いた）。純粋関数に repair の列は渡っていない |

### 関門②（3回目・b380112＝設計120 の遡り入りの上）
| # | 重 | 指摘 | 対処 |
|---|---|---|---|
| 1 | 高 | D1 を取り消したが予定を消しておらず ack も失敗すると、理由を残さず済み | noshow_kept=D1_OUTCOME_PENDING を残す。検査 P8 |
| 2 | 高 | e101300 の trial_move の後、予約 ID の無い券は古い鍵で trial_noshow → STATE_CONFLICT | 古い鍵で STATE_CONFLICT なら hold_b1_id でもう一度（別の op）。検査 P7 |
| 3 | 中 | 遡りの件数が1件多い | 数値の会話の関数＝案だけ（上） |
| 4 | 中 | 見回りの除外が説明欄の印だけ＝券が無い予定まで漏らす | 説明欄の除外をやめ、券表で確かめる共通の入口（_lbTrialHeldByInvite）だけにした。検査 X3・P2・P2b・BF1 |
- 確かめの周：高1・高2・中4 は閉じた。hold_b1_id でのもう一度は、Worker の release が b1EventId で booked・customer NULL・kind trial・開始が expectStart と同じ行がちょうど1つのときだけ取り消す（routes/resv-ops.js buildRelease）＝別の体験を取り消さない。中3（遡りの件数が1件多い）は数値の会話の関数（lbTrialBackfillTick）の変更が要る＝指示どおり案だけ（行は作らないので数値は二重にならない）。これを残して関門②通過とした（CEO の判断に返す）
