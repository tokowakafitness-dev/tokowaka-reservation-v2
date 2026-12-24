# 予約システム 点検項目の振り分け（保全部隊の手当表の元）
最終更新：2026-11-25（第4版：設計57 の翌月の空き枠の見張り4つを足した。第3版 2026-11-23：P1 の実装で足した見張り3つ・このリポジトリへ写した。第2版：A を 15→2 に絞った・P1 設計 関門①2回目。初版は`gas/LineBooking.js` の `dailyHealthCheck` の `add()` 76個を機械で抜き出して振り分け）

> ★**この表が正本**（会社側の同名の文書は案内だけ・CEO 裁定 2026-11-23）。`gas/LineBooking.js` の `LB_TRIAGE` と1対1（`worker/test/self-heal-triage.test.js` が機械で突き合わせる・I-H10）。
> 　どちらかを変えたら両方を同じ変更で直す。表に無い key は B として扱う（段は add した時の段）。
> 　P1 では A→B も B と同じく直さない（「1回だけ点検をやり直す」は P1 の範囲外）。

> 構想＝`booking-self-healing.md`・`90_ops/operations/maintenance-squad.md`。個人情報の線＝決定0198。
> **区分**　A＝GAS が AI なしで直す／A→B＝まず1回やり直し、続けば CEO／B＝CEO（部隊）が判断／C＝オーナー／記録＝案件にしない（info）
> **名前**　●＝いまの詳細に氏名が入る（確認済み）／○＝入る見込み（未確認）／空欄＝入らない
> ★A の条件：何度やっても同じ結果・顧客に何も届かない・元に戻せる。**「仕組みを元の状態に戻す」は A、「取りこぼした分を送る・消す」は B か C。**

## A　GAS が自分で直す（2）
P1 設計（`design-self-heal-P1.md` 第5版・関門①4回目で条件付き実装可）で、本当に安全なものだけに絞った（2026-11-23）。
| key | 手当て | 備考 |
|---|---|---|
| trigger_missing | 足りない処理名のトリガーを**1本だけ足す**専用関数（消さない・足した後18本以下） | 既存の setup* は消してから作る＝途中で落ちると悪化するので使わない |
| cancel_notes_unready | `setupCancelNotesSheet`（冪等・空のシートなら見出しを書き直す・データ行があれば触らず mismatch） | 回復は `_lbCnHealth().ready` で判定 |

## B へ移したもの（第1版では A だった13）
| key | 理由 |
|---|---|
| trigger_dup | どれを残すかの判断と、一回限りの正常な重複の見分けが要る |
| sync_stale / sync_never | `dailySync` は予約の行を書く（顧客の状態に触る）。トリガーが消えた場合は trigger_missing で戻る |
| gen_behind_stuck / gen_write_behind / gen_behind_no_time / gen_write_behind_no_time | `lbDwEnsureQueued` に渡す会員番号の出どころが無い |
| reminder_stale・notify_retry_stalled・pace_fail・shadow_sweep_stale / shadow_sweep_expired / shadow_sweep_short | 手当ての関数の副作用が未確認。確かめて A に上げるのは P1 の後 |

## A→B　点検そのものが失敗した（16）
1回だけ点検をやり直す。続けて失敗したらコードの不具合として B。
datahealth_fail・orphan_fail・metrics_fail・notify_retry_read_fail・consec_read_fail・shadow_sweep_read_fail・trigger_check_fail・pending_payment_check_fail・dualwrite_check_fail・calslots_check_fail・karte_ai_check_fail・contract_input_check_fail・cancel_notes_check_fail・d1_allow_unreadable・ws_check_fail・next_month_check_fail

## B　部隊が判断する・名前は要らない（26）
| key | 何を見るか |
|---|---|
| booking_error | 予約の内部失敗の理由別件数 |
| notify_fail | LINE 未達の理由別（HTTP の番号） |
| notify_retry_pending / notify_queue_write_fail | 送り直しが詰まっていないか |
| nudge_lock_miss / nudge_open_miss | 声かけの取りこぼし |
| consec_display_miss | 連続ルールの表示の食い違い |
| register_fail | 会員登録の失敗の理由別（理由だけ・名前なし） |
| cancel_notes_save_fail / cancel_notes_purge_late / cancel_notes_purge_backlog | 保存の失敗／古い記録の削除の遅れ（削除は戻せない＝A にしない） |
| vacancy_stale | 空き枠のお知らせ（設計37 改訂5）が走っていない・記録が読めない/書けない（送る側を止める判断はオーナー・CEO。戻すのは lbVacancySetOff） |
| both_fail / both_fail_broken / both_fail_overflow | 写しも予約一覧も送れなかった（会員番号で見る） |
| d1_read_none / dualwrite_too_large / dup_pack_prefix / edge_push_off | D1 の配線・容量（edge_push_off は意図して止めている場合がある） |
| gen_behind_capacity / shadow_diff / shadow_idle / shadow_incomplete / shadow_sweep_state_broken | D1 と写しの照合 |
| trigger_near_limit / trigger_create_fail / job_lock_miss | トリガーの上限・作成失敗・ロック待ち（trigger_near_limit は 19本以上で鳴る＝普段の18本では鳴らない・自己修理が足すのは18本まで・2026-12-07 CEO 判断） |

## B　部隊が判断する・いまは名前が入っている（8）→ GAS で「違いの種類」と会員番号に替えてから渡す
| key | 名前 | 替え方 |
|---|---|---|
| member_broken | ● | 会員番号＋「契約データのどこが不備か」（期限・種別・残数の欄） |
| resv_dup_ev / resv_dup_slot | ● | 会員番号＋行番号＋日時 |
| resv_unlinked | ● | 名前の「違いの種類」（旧字体・空白・かな/漢字・名が違う・契約に無い） |
| cal_missing / cal_orphan / cal_missing_tr / cal_orphan_tr | ○ | 予定の ID＋日時＋担当。予定名（顧客名が入る）は渡さない |

予定を作る・消す・予約の行を直すは顧客の残数と枠に直結＝**修理は B のまま**。実績を積んでも A に上げるのは関門③を通してから。

## C　オーナー（6）
| key | 届け方 | 理由 |
|---|---|---|
| quota_exhausted | **即時** | 通知が全部止まる。プラン変更＝お金 |
| notify_alert_unsent | **即時**（メール以外の経路で） | オーナーへの警告が届いていない |
| pending_payment_overage_urgent | **即時** | 支払い待ちの期限が3日以内 |
| pending_payment_overage / pending_payment_unknown | 1日1回 | 請求・入金 |
| quota_near | 1日1回 | 先にプランを考える時間がある |

## 記録だけ（info・案件にしない）（8）
cal_manual・cancel_notify_slow・consec_counts・d1_read_served・gen_behind・member_nocontract（●）・resv_future・transfer_seen

## P1 で足した key（5）＋設計54 S1a で足した key（8）＋設計57 で足した key（3）＋保全部隊で足した key（2）
| key | 区分 | 何を見るか |
|---|---|---|
| health_skipped | B | 点検・修理が重なって見送られた（借りる印・design-self-heal-P1 §2-1）。オーナーへのメールにも載る |
| selfheal_stale | B | lbSelfHeal が26時間以上完走していない（モード off 以外）。オーナーへのメールにも載る |
| selfheal_practice_long | 記録 | 練習モードが14日を超えた |
| heal_save_fail | B | 前回までの点検が要約・台帳・完走の印を保存できなかった（LB_HEALTH_SAVE_LAST・newer 以外。2026-11-24 空の incidents タブで初回から黙っていたため）。従来の悪化メールに「自己修理の台帳に保存できませんでした（理由: …）」で載る |
| selfheal_watch_fail | B | 「自己修理の見張り」の段そのものが例外で落ちた（見送り・保存の失敗・修理の心拍を確かめられていない。2026-11-24 関門②）。例外の文は出さない |
| ws_danger | B | 設計54：危険側の食い違い（GAS が断り Worker が D1 で通した）が前日1件でも。件数だけ |
| ws_not_running | B | 設計54：LB_WS_ON が on で比べる対象（booking_metrics の6列目つきの行）があるのに Worker の記録が0件 |
| ws_partial | B | 設計54：op×時間帯で比べる対象と Worker の記録が合わない（95%未満） |
| ws_backlog | 記録 | 設計54：期限（2時間）で顧客IDだけ消した行・送る側のロックの取りこぼしが続いた |
| ws_erase_stuck | B | 設計54：顧客IDを消す照合が同じ行で3回続けて失敗し、その行を飛ばした（保護の下では起きない＝保護の崩れか不具合の印）。行番号と回数だけ。飛ばした行は毎回やり直す |
| metrics_unprotected | B | 設計54：booking_metrics の保護が無い・崩れた・行が動いた（送る側は止まる） |
| metrics_protect_blocked | B | 設計54：書き手が同じアカウントか確かめられず保護を置かなかった |
| metrics_write_fail | B | 設計54：booking_metrics に書けなかった（失敗の記録 LB_METRICS_WRITE_FAIL か、台帳の前日の確定と outcome の比較）。**日次点検の段の中で印つきの保護を外して元に戻す**（「元に戻す」なので A の条件に当たるが、lbSelfHeal の修理ではなく点検の段で行うため区分は B。LB_HEAL_KEYS・I-H12 は変えない） |
| next_month_slots_none | B | 設計57：25日以降、日次点検の中で枠の計算（buildAvailableSlots・書き込みなし）を翌月だけで呼び、顧客向け（非表示でない）トレーナーの空き枠のある日が0日。出勤のある日数（トレーナーの記号ごと）を並べる。facts は no_shift（出勤も0日＝入れ忘れの見込み）／not_covered（出勤はあるのに枠が0＝予定名か予約・ブロックで埋まっている）。手当ては出勤の入力の確認（トレーナーへの連絡）＝顧客の枠に直結するので B |
| next_month_slots_unknown | B | 設計57：顧客向けトレーナーのカレンダーが1本でも読めない（読んだ記録が無いも同じ）・日次点検の時間が足りない＝判定できない（0日とは言わない）。facts は cal_unreadable／no_time |
| next_month_open | 記録 | 設計57：25日以降、翌月の顧客向けの枠のある日数（件数＝日数）と出勤のある日数。案件にしない |
| squad_quiet | C | 保全部隊（会社の決定0208）：部隊（Mac の定時点検）が26時間以上 `/squad/status` を読んでいない（Mac が眠っている・電源・launchd の停止）。日次点検が `/quota/status?squad=1` で1日1回見る＝検知は線を越えてから最大約24時間遅れる。鍵の欄が空・SQUAD_READ=off（read_on=false）と、一度も読まれていない（設置前）は数えない。顧客に直接の害は無い＝C（オーナーが Mac を起こす） |
| squad_check_fail | AB | 保全部隊：上の点検そのものが失敗した（Worker が読めない・応答の形が違う＝古い Worker）。facts は exception だけ。段は checked に付けない＝squad_quiet を閉じない |
| pay_snap_quiet | B | 支払いの写し（設計75 §16）：昨日 PAY off でないのに、送った（切り替え）も印だけ（同じ中身）も0回。15分ごとの押し出しの段が止まっている・GAS が古い。顧客に直接の害は無い（オーナーの支払いの画面が check になる） |
| pay_snap_fail | B | 支払いの写し：昨日、送信の失敗か「切り替えなし」があった（数は失敗＋切り替えなし） |
| pay_snap_stat_broken | B | 支払いの写しの記録（LB_PAY_SNAP_STAT）が壊れている |
| pay_snap_check_fail | AB | 支払いの写し：上の点検そのものが失敗した。facts は exception だけ |
| pay_snap_ok | info | 支払いの写し：昨日の数（送った・印だけ・PAY off・切り替えなし・失敗）。何も出ない＝動いていない、と区別するための1行 |
| numbers_ok | info | トレーナーの数値（設計84）：昨日 n_* を開いた数・件数が古い/無い数・billing の件数へ倒れた数（倒れた回数と母数） |
| numbers_stale | B | 数値：送り元（NUMBERS_SRC_SS_ID）を登録しているのに、billing の件数が3時間より古い・一度も届いていない（billing の numbersTick が止まった・予約 GAS の中継が止まった）。トレーナーの件数は「—」になる |
| numbers_reconcile_diff | B | 数値：締めた月の答え合わせ（billing の締め × D1 の計算）に差が残る（月×報酬/売上ごと・区分の数・円・行）。確定は billing のままなので顧客・トレーナーに誤った数字は出ない |
| numbers_count_diff | B | 数値：正本が D1 の間、billing の件数と D1 の件数が違う（S3 の後の切り替えの判断の材料） |
| numbers_write_cap | B | 数値：numbers_* の書き込みが1日の上限（10,000行）に当たって書かなかった |
| numbers_stat_fail | B | 数値：統計の書き込みの失敗（少なくとも N 回）＝その日の数は不完全 |
| numbers_stat_capped | info | 数値：統計の数が上限（2,000）に達した鍵がある＝不完全 |
| numbers_fwd_fail | B | 数値：予約 GAS の中継（_lbNumbersForward_）の送信の失敗（件数・締め） |
| numbers_check_fail | AB | 数値：上の点検そのものが失敗した（Worker が読めない・古い Worker）。facts は exception だけ |
| trial_ok | info | 体験の記録（設計90）：3つのスイッチの状態（記録・結果・招待） |
| trial_sweep_stale | B | 招待の掃除（warmupCache の末尾・スイッチに関係なく動く）が30分より長く走っていない。券が1枚でもあるときだけ見る |
| trial_ticket_overdue | B | 期限を30分以上過ぎても外れていない仮押さえ（枠が塞がったまま） |
| trial_repair | B | 直し中の券・消せなかった押さえ（B1 と担当の cal の片方だけ変わった） |
| trial_notice_stuck | B | 結果の知らせが sending のまま10分を過ぎた（stuck＝送ったか分からない）・3回失敗した（dead） |
| trial_notice_late | B | 予定の終わりから30分たっても1回目の結果の知らせが送れていない体験 |
| trial_late_noshow | C | 締めた月（か締めたか分からない月）の来なかった体験＝予定を残した＝報酬の調整が要る（月ごとの件数） |
| trial_recon_added | info | 見回りが足した行（作る処理が落とした数＝倒れた回数） |
| trial_key_secret_missing | B | 体験の記録の秘密の鍵が無い（H・S の行を書けず遡り・HPB の取り消しだけの行が止まっている）。作るのはオーナーの初期化の関数だけ（設計120） |
| trial_key_secret_bad | B | 秘密の鍵の状態が KEY_WITHOUT_MARK・SECRET_LOST・UNREADABLE（止まっている）。直すのはオーナーの判断の後の専用の関数（設計120） |
| trial_bf_until_bad | B | 遡りの上限（切り替えの開始の時刻 LB_TRIAL_BF_UNTIL）が空・日付でない・0 以下・未来＝遡りが止まっている（設計120） |
| trial_route_fail | B | 体験の記録を作る処理（LP・枠を作る）が昨日か今日に失敗・ロックの取り損ね・予定なし（設計120 I-TRU43） |
| trial_push_many | B | 体験の記録の写しが1日500行を超えた（毎回全部を送る誤りの疑い） |
| trial_schema_bad | B | D1 の trial_log の形が決めた形と違う（受け口は 503 で止まっている） |
| trial_check_fail | AB | 体験の記録：上の点検そのものが失敗した。facts は exception だけ |
| light_input_bad | B | ライト（設計92）：ライトの行の入力の誤り（月の途中の開始・チケットのつなぎ・コースの食い違い）・台帳の長さが読めない・枠の30分の組を落とした等の数（GAS の LB_LIGHT_STAT・Worker の light_stat）。倒れた向きは60分＝顧客に誤った数字は出ない。数と鍵だけ |
| light_check_fail | AB | ライト：上の点検そのものが失敗した。facts は exception だけ |
| summary_send_fail | B | まとめのLINE（設計111）：前日に今日のまとめの LINE を送れなかった（failed）・届いたか分からない（lost）の数と理由（Worker の karte_summary_sends）。お客様に届かないだけ＝数字の誤りは出ない。429 は月の通数の上限の疑い。数と理由だけ |
| summary_check_fail | AB | まとめのLINE：上の点検そのものが失敗した（Worker の口が読めない）。facts は exception だけ |
| taskhub_warn | B | タスク（設計113）：タスク連携の見回りが30分超止まった・保留（hold）のまま・写しの途中が30分超・前日に LINE を送れなかった・LINE が届かない人・回の作成の遅れ・通数／書き込みの上限（Worker の ?taskhub=1）。社内の知らせ＝お客様に誤った数字は出ない。数と理由だけ |
| taskhub_check_fail | AB | タスク：上の点検そのものが失敗した（Worker の口が読めない）。facts は exception だけ |
| reassign_ok | info | 担当替え（設計82 §14）：昨日の担当替えの回数・知らせが届かなかった宛先の数・直し直しの数（直した・残り・オーナーへ・期限切れ・記録できなかった）。数だけ |
| reassign_fix_left | B | 担当替えの後に残った元の担当の予定（枠が塞がる）・B1 の説明欄の直し直しが残っている（カレンダーが読めない・ロックが混んだ＝翌日もう一度） |
| reassign_fix_owner | C | 担当替えの直し直しで照合（予約ID・担当・時刻・印）が合わず消さなかった・直せないまま開始を過ぎた・記録できなかった・記録が壊れている。オーナーがカレンダーを見て直し lbReassignFixClear |
| reassign_check_fail | AB | 担当替え：上の点検そのものが失敗した。facts は exception だけ |

## 数え（132）
A 2 ＋ B へ移した 13 ＋ A→B 14 ＋ B 25 ＋ B（名前）8 ＋ C 6 ＋ 記録 8 ＝ **76**（抜き出した74 key ＋ `_ppKey` の2種）。
＋ P1 で足した 5（2026-11-24 に heal_save_fail・selfheal_watch_fail を足した）＝ 81。
＋ 設計54 S1a で足した 9（表の8・A→B の ws_check_fail）＝ 90（2026-11-24・ws_erase_stuck は関門② 再審3回目）。
＋ 設計57 で足した 4（表の3・A→B の next_month_check_fail）＝ 94（2026-11-25）。
＋ 設計37 改訂5 で足した 1（vacancy_stale）＝ 95（2026-11-26）。
＋ 保全部隊で足した 2（squad_quiet・squad_check_fail）＝ 97（2026-11-27）。
＋ 設計75 §16 で足した 5（pay_snap_quiet・pay_snap_fail・pay_snap_stat_broken・pay_snap_check_fail・pay_snap_ok）＝ 102（2026-12-04）。
＋ 設計84 で足した 9（numbers_ok・numbers_stale・numbers_reconcile_diff・numbers_count_diff・numbers_write_cap・numbers_stat_fail・numbers_stat_capped・numbers_fwd_fail・numbers_check_fail）＝ 111（2026-12-05）。
＋ 設計90 で足した 11（trial_ok・trial_sweep_stale・trial_ticket_overdue・trial_repair・trial_notice_stuck・trial_notice_late・trial_late_noshow・trial_recon_added・trial_push_many・trial_schema_bad・trial_check_fail）＝ 122（2026-12-07）。
＋ 設計92 で足した 2（light_input_bad・light_check_fail）＝ 124（2026-12-11）。
＋ 設計111 で足した 2（summary_send_fail・summary_check_fail）＝ 126（2026-12-17）。
＋ 設計113 で足した 2（taskhub_warn・taskhub_check_fail）＝ 128（2026-12-21）。
＋ 設計82 §14 で足した 4（reassign_ok・reassign_fix_left・reassign_fix_owner・reassign_check_fail）＝ 132（2026-12-17・main の設計113 と合流 2026-12-21）。
＋ 設計120 段A-1 で足した 4（trial_key_secret_missing・trial_key_secret_bad・trial_bf_until_bad・trial_route_fail）＝ **136**（2026-12-24）。
部隊だけが出す key（GAS は出さない＝この表の数えに入れない）：`squad_gas_quiet`（心拍・要約が届かない）・`squad_read_fail`（部隊が読めない）・`squad_not_completed`（未完走が続く）。Mac の台本が作り、報告（④）でオーナーへ届く。
子の点検（calslots・karte_ai・contract_input）が出す細かい項目は未分類＝P1 で足す。

## 未確認
- カレンダー系の詳細に顧客名が入るか（○）。予定名に顧客名が入るので入る見込み
- 各 A の手当て関数を「顧客に何も届かない」ことの検査で固定する（P1 の検査）
