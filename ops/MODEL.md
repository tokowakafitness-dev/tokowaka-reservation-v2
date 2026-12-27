# データの地図と不変条件（★設計を始める前に必ずここを読む）

> 2026-10-09・CEO玄
> **なぜこれを作ったか**：この日1日で、設計の差し戻し8回・実装の差し戻し7周・
> 指摘約50件（却下0）を出した。原因を分類すると**6割が「既にコードにある事実を
> 知らずに設計した」**ことだった。「不変条件」という言葉は12のファイルのコメントに
> 散在していて、1枚になっていなかった。だから毎回コードを読み直して発見していた。
>
> **この文書の役目は「設計を始める前に読むべき事実を1枚にすること」。**
> Codex にレビューを頼むときも、まずこれを渡す。

---

## 0. いちばん大事な1行

```
判定できないとき・確かめられないときは、**必ず「答えない」側へ倒す。**
答えないと、顧客の画面は写し（member_home）へ落ちる。遅いが正しい。
```
★これに反する実装は、どんなに他が正しくても通してはいけない。
　2026-10-09 に2回踏んだ（「印の無い行は読まれない＝安全」は成立せず、
　0行を「契約なし」と答えて**月額会員の残数が画面から消える**形だった）。

### §0 の例外の台帳（★わざと「答える」側に倒しているもの。理由と範囲を書く）
| 番号 | 何を | どう倒すか | 理由 | 範囲・見える印 |
|---|---|---|---|---|
| E-LIGHT1 | 台帳 `line_reservations` の16列目 `session_min`（設計92・実装済み・スイッチ既定 off） | カレンダーから取り込む行（`syncExistingReservations`）と未紐付けの結び付け（`linkUnlinkedReservation`）で、予定の長さが 30／60 でないときは16列目を**空欄**にし、空欄は今と同じ60分（体験は90分）として読む | 列を足す前の全部の行が空欄＝60分で、今の動きと同じ。判定できないとして写し・取消の後始末を止めると、既にある予約の後始末と写しが止まる（顧客の予約が画面から消える向き）。60と書かずに空欄にするのは、事実でない長さを事実として書かないため | この2経路だけ。予約の確定（`recordReservationLine`）は必ず 30／60／90 を書く。空欄にした回数は `LB_LIGHT_STAT` の `sync:len_other`（日次点検の段「ライト」） |
| E-FRIEND1 | 友だちの関門（設計108・画面 `FRIEND_GATE_ON`・GAS `LB_FRIEND_GATE`・どちらも既定 off） | 公式LINEの友だちかを確かめられない（`getFriendship` の reject・profile が 200/404 以外・通信の例外・トークンなし）ときは**通す**。画面は起動で3回まで聞き直してから通す・確定の前は通す。友だちでないと**確定**したとき（friendFlag=false・profile 404）だけ止める | 止める向きに倒すと、LINE 側の障害やチャネルの設定漏れで全員の登録・予約が止まる（予約という本業を壊す）。友だちであることは通知を届けるための条件で、予約の正しさの条件ではない | 対象は会員本人の登録・新しい予約の6操作だけ（`LB_FRIEND_OPS`）。取消・変更・代行は対象外。通した数は `LB_FRIEND_STAT` の unknown（日ごと・`lbFriendGateReport`） |

---

## 1. 真実はどこにあるか（いまの段階）

```
契約・予約の真実        Google側（スプレッドシートとカレンダー）
D1                      その写し ＋ D1で作った枠・引当
顧客に出る残数          ★全員 D1 から計算した値（2026-11-10〜・決定0149）
                          wrangler.toml：LB_D1_REMAIN_MODE="on" ＋ LB_D1_REMAIN_ALL="1"
                        ただし D1 が答えられないときは写し（member_home）へ落ちる
                          （I8 世代の不一致・I53 材料4つの回の不一致/45分以上・書き込み直後 ほか）
                        上書きするのは D1_OVERRIDE_FIELDS だけ（I36）。
                          振替権（transferCredits）など写しにしか無い値は写しのまま（§5）
```
- ★設計69 S2（2026-11-27・claude/plan46-s2）：D1 に予約の正本の形の表（`bookings` ほか）と取り込み・照合の窓口（`/resv/*`）を置いた。**`booking_meta.truth` は 'ledger'＝正本は台帳のまま**。表を読む画面・判定は無い（I-BK1・I-BK7）。truth を 'd1' に変えるのは S3 の切り替えの手順の中だけ（I-BK10）。
- 段階3-b（読み取りをD1へ）の段階2まで済み。**正本はまだ Google 側**（D1 は Google の表から作った写しと、そこから計算した枠・引当）。
  正本の移行（段階3-c）は未着手（ROADMAP）。
- 切り替え後の様子（写しに落ちた回数・食い違い・both_fail）は **2026-11-11 の日次点検で確かめる予定＝この文書の更新時点で未確認**。
- 戻し方：`LB_D1_REMAIN_ALL` の行を消して push＝許可表の会員だけ D1／全員を写しへは mode を `shadow` に（決定0149）。
- **方針（未移行）**：契約の正本は D1 へ寄せる（決定0158・2026-11-11）。順序は予約の正本移行（段階3-c）の後。
  入力は画面→D1、シートは D1 から書き出す閲覧用にする想定。設計時に関門①。**いまの契約の正本はスプレッドシートのまま。**

---

## 2. 表の地図（誰が書くか・誰が読むか）

### 2-1. Googleからの写し（GASが押し出す・Workerは読むだけ）
| 表 | 主キー | 書くのは | 読むのは | 消える条件 |
|---|---|---|---|---|
| `customers` | customer_id | GAS（押し出し） | boot / compat（★`kana`＝読みは名簿 customer_line_map の見出し `kana` の列（R 以降）から・設計71。compatTrainerReservations は検索の照合用に返す＝画面に出さない。k_aiDraft の伏せる処理も読む。boot の並び `ORDER BY c.kana` も効き始める） | 完全同期で含まれなければ消える |
| `contracts` | contract_id | GAS | 承認待ちの数 | 同 |
| `reservations` | reservation_id | GAS（★`scope:'customer'` で会員ぶん入れ替え） | boot / compat / **当月の件数** | 同・会員ぶんは世代で入れ替え |
| `recurring_patterns` | pattern_id | GAS | compat | 同（`allowEmpty` を名乗れる唯一の表） |
| `trainers` | trainer_id | GAS | boot（★`kana`＝読みは k_aiDraft の伏せる処理と日次点検の数だけが読む・画面へ返さない・migration 0031） | 同 |
| `slots_cache` | trainer_id | GAS（10分ごと＋カレンダー同期が変更を見つけた直後・I74） | 空き枠（設計92：ライトのスイッチが効くときだけ payload に別の鍵 `slots30`） | `keepStale`＝消さない |
| `body_records` | record_id | GAS | 体組成 | `keepStale` |
| `member_home` | customer_id | GAS（計算した残数の写し） | ★`readHome`（4経路） | `keepStale` |

### 2-2. 残数の計算の入力（GASが押し出す／Workerが計算に使う）
| 表 | 主キー | 読むのは | ★世代を進めるか |
|---|---|---|---|
| `calc_contract_rows` | row_key | `loadCalcInput` | ✅ その会員 |
| `calc_reservation_rows` | row_key | 同 | ✅ その会員 |
| `member_opening` | customer_id | 同 | ✅ その会員 |
| `calc_meta` | key | 同（契約表の列の並び） | ✅ **全員** |
★この4つ以外の表が変わっても世代は進めない（進めすぎるとD1から答えられない）。

### 2-3. D1で作るもの（★Workerが書く）
| 表 | 主キー | 書くのは | 読むのは | 親子 |
|---|---|---|---|---|
| `monthly_quota` | (customer_id, month_key) | `quotaBuild`（UPSERT・lent／as_of_month も＝設計22）／**`used` はトリガーだけ** | 残数・照合 | 引当の親 |
| `ticket_packs` | pack_id | 同 | 同 | 引当の親 |
| `reservation_allocations` | reservation_id | `quotaBuild`（**消してから入れる**） | 超過の件数 | ↑2つを外部キーで参照 |
| `customer_sync_version` | customer_id | ingest（source・dirty・★`home_covers_seq`／`resv_covers_seq`＝写しが含む通し番号と `*_blocked_since`・設計45 migration 0034）／quotaBuild（built） | 鮮度の判定・★I79 の門 | — |
| `remain_shadow_slot` / `remain_shadow` / `remain_shadow_sample` | 設計12 | shadow | 心拍 | — |
| `squad_digest` / `squad_reads` / `squad_report`（保全部隊が読む口・migration 0040・設計68） | kind（digest／beat）／day（JST）／id=1 | `/squad/digest`（GAS・合言葉・許可リストで組み直した本文だけ・snap_at の新しい側だけ・1種類1行）／`/squad/status` の加算（★部隊の鍵が合った後だけ・1日200回を1つの条件付き UPSERT で）／`/squad/report`（部隊の鍵・★SQUAD_REPORT=on のときだけ・1日6件）・心拍の応答で渡す（handed_at・hand_n：ack が無いまま2時間で渡し直し3回まで）・`/squad/report/ack`（GAS） | `/squad/status`（部隊）・`/quota/status?squad=1`（日次点検 squad_quiet） | 履歴を持たない（上書き）。★氏名・会員番号・自由文の列が無い（I-SQ1）。squad_reads は1日1行ずつ増える（消さない・年に365行） |
| `write_shadow_log` / `write_shadow_stat` / `calendar_arrival_log` / `fresh_delay_log`（設計54 S1a・migration 0036） | n（GAS が作る8桁の乱数）／(day,key)／id | `/writeshadow`（GAS の送る段から・判定して記録）／calsync の差分（M2）／`/quota/rebuild`（M3）。★WRITE_SHADOW が厳密に "on" のときだけ書く | `/writeshadow/status`（日次点検・作業依頼）| 14日／30日で消す（status の呼び出しで1回50行まで）。★顧客ID・予約ID・予定ID・氏名の列が無い（I84） |
| `line_wh_seen` / `line_wh_alert` / `line_body_testers` / `line_body_state` / `line_wh_stat` / `line_perf_log`（公式 LINE の受け口・migration 0043・設計72） | event_id（nonce UNIQUE）／kind／customer_id／k／(day,key)／id | `/line/webhook`（★署名が通った後・**オーナーの体重のイベントだけ**受付を応答の前に1つの batch。それ以外は何も置かず本文そのまま GAS へ）・体重の処理（`bodyWrite` を通る）・見回り（`scheduled`・5分ごと）・`/line/testers`（GAS・合言葉・丸ごと入れ替え） | `/line/webhook`（名簿×ONLY の解決・待ち）・見回り・`/quota/status?linewh=1` | seen 3日・stat／perf 30日・state は期限（最長300秒）。★LINE ID を置かない・customer_id は `line_body_*` だけ（I-LW8） |
| `pay_marks` / `pay_groups` / `shared_tasks` / `shared_task_marks` / `pay_snapshot_*` / `pay_merge_holds`（支払いの記録・共通のタスク・migration 0044・設計75 段A／改訂16。★`pay_snapshot_batches.fp`＝中身の指紋・migration 0047・`sync_state` の `paySnapshotData`＝行が入っているデータの回・設計75 §16） | id（Worker）／group_id／task_id／id／(batch_id, …)／req_id | p_*（オーナー・トレーナー・入口で PAY・PAY_TRAINER）・`/pay/snapshot`（GAS・合言葉・回ごとに丸ごと切り替え）・`/pay/merge`（GAS・prepare→commit） | p_ownerList・p_popup・p_flags（★払われるはずは calc_contract_rows から毎回計算・I-PAY3。tasks は宛先 trainer・both だけ読む＝会員向けの窓口は読まない・I-TASK1） | 記録は消さない（追記だけ）。スナップショットは今の回と1つ前だけ残す。★氏名・LINE ID を置かない |
| `bookings` ほか予約の正本の形の表（設計69 S2・migration 0041：`bookings`・`booking_ops`・`booking_member_rev`・`booking_guard`・`booking_outbox`・`booking_meta`・`booking_import_runs`・`booking_import_rows`・`booking_checks`・`booking_transfer_credits`・`booking_cancel_notes`） | reservation_id ほか | ★S2 では**取り込み `/resv/import` だけ**（origin ledger／calendar・作業依頼 quotaBuild {resv:'export'} の GAS から）と検査の保存 `/resv/check`・切り替え `/resv/truth`（S3 の手順の中でだけ呼ぶ）。`booking_ops`・`booking_member_rev`・`booking_outbox` は S3 の確定の batch が書く（S2 は誰も書かない） | ★**会員・トレーナーの経路は読まない**（S2）。読むのは `/resv/rows`（照合の GAS）・`/resv/compare-calc`・`/resv/owncopy-status`・`/resv/status` だけ | 既存の `reservations` に ALTER しない（別の表）。`op_log`（0009）は使わない。★会員の氏名・LINE ID の列が無い（未登録客の表示名 guest_name だけ・カレンダーから取り込んだ行は NULL）。手書きの備考は写さない（'?other'） |
| `numbers_closed_batches` / `numbers_closed_rows` / `numbers_counts_meta` / `numbers_counts` / `numbers_reconcile` / `numbers_member_snap` / `numbers_stat`（トレーナーの数値・設計84 段1・設計85 §4・migration 0048） | (month_key, batch_id[, n])／id=1／(batch_id, month_key, trainer_key, type)／(month_key, kind, trainer_key)／(day, customer_id)／(day, key) | `/numbers/closed`（予約 GAS の warmupCache から・合言葉・billing の numbers_closed のシートの中継・1回の POST が1つの回）・`/numbers/counts`（同・中身の指紋が同じなら印だけ）・答え合わせ（明細が届いたとき＋見回りの JST 7時の再点検）・見回り（担当会員の写し 1日1回）・`n_*` の応答の後の `numbers_stat` の加算（waitUntil・1文・2,000で止まる） | `n_mine`・`n_store`（トレーナー・NUMBERS と NUMBERS_TRAINER）・`n_all`（オーナー）・`/quota/status?numbers=1`（日次点検「数値」） | ★**顧客の氏名・LINE ID の列が無い**（受け口は許可した欄だけ受ける・I-NUM15）。customer_id は numbers_member_snap だけ（画面に返さない）。member_snap は月初以外30日で消す。numbers_* の書き込みは1日10,000行まで（I-NUM14）。★報酬・売上の計算は保存しない（読むたびに reward.js／sales.js・入力は calcInputs の1か所＝I-NUM11） |
| `calendar_events.src_rid`（設計69 ⑥・migration 0042・schema.sql にも同じ列） | — | calsync（GAS の `LB_CALSYNC_TAG` が on のときだけ srcRid が来る・既定 off＝NULL） | `readCalendar` が `srcRid` として返す。外すかは `own-copy.js` の `ownCopyVerdict` だけ（I-BK7）。S2 で外して使うのは `/resv/owncopy-status` だけ | NULL＝印なし＝埋まりのまま |
| `bookings.session_min`・`light_stat`（設計92・migration 0052） | — | session_min＝取り込み（`/resv/import` の ledgerToBooking・台帳の16列目）／light_stat＝compat の会員の枠の選び分け（UPSERT 1文・1日1鍵 2,000） | session_min＝逆変換（照合・作り直しの入力）／light_stat＝`/quota/status?light=1`（日次点検の段「ライト」・30日より古い行はそこで消す） | — |

### 2-3b. 顧客カルテ（設計28・★Worker だけが書く・D1 が唯一の正本）
| 表 | 主キー | 書くのは | 読むのは | 備考 |
|---|---|---|---|---|
| `karte_profile` / `karte_safety` | customer_id | `k_saveProfile` / `k_saveSafety`（rev） | `k_summary` / `k_safety` | 安全面は同意の JOIN でだけ読む |
| `karte_consent` / `karte_consent_log` | (customer_id, kind) / id | `k_saveConsent`（撤回で safety を同じ batch で消す）・`m_saveConsent`（会員の health agreed・recorded_by '@member'） | 同意の判定（I48） | log は全ての状態の変化（rec_ai も・追記だけ）。kind の CHECK は 'health' だけ＝録音・AI は別の表 |
| `karte_consent_rec`（設計44） | customer_id | `m_saveConsent`（会員の agreed／revoked）・`k_saveConsent` kind:'rec_ai'（トレーナーは revoked。★設計98：KARTE_CONSENT_VERBAL='on' のとき口頭の agreed＝method NULL・recorded_by trainer_id・doc_ver 現行） | `k_aiDraft` の同意の関門（I76-8）・`k_summary`・`k_training` の aiConsent・起動の印 | 録音・AI の同意のいまの状態。state は agreed/revoked だけ・doc_ver＝同意した文面の版 |
| `karte_consent_staff`（設計98・0050） | id | `k_saveConsent` rec_ai agreed staff_verbal（追記だけ・rec・log と同じ batch） | `k_summary` の recConsent.how（rec の行と時刻・版・記録者が一致するときだけ staff_verbal） | 口頭の同意の証拠：誰が（trainer_id）・いつ（at）・どの版（doc_ver）・取り方（how='staff_verbal'）・確かめ（confirm='read_aloud'）。CHECK は kind・how・confirm。氏名・文面なし。応答に出さない |
| `karte_consent_answers`（設計44） | id | `m_saveConsent`（追記だけ） | `m_myConsent`（ask・健康情報の会員の版） | 会員が会員画面で答えた内容と版（agreed／declined／revoked）。declined はここにだけ。応答に出さない |
| `karte_consent_guard`（設計44） | （行は入らない） | 同意の状態の見張り | — | 制約 KARTE_GUARD_CSTATE → CONFLICT 409 |
| `karte_notes` / `karte_tr_sessions` / `karte_tr_sets` | TEXT の ID（Worker が作る） | `k_add*` / `k_edit*` / `k_delete*`（deleted_at）。★`k_editTraining`（設計58）は**置き換え**：1つの batch で新しい session を作り（顧客・作者・作成時刻は古い行から）、古い session を論理削除する＝前の版は論理削除した行として子の表ごと残る | `k_notes` / `k_training` | 1行1セット。論理削除された session は「削除」か「直す前の版」（karte_revisions の reason='edit'・before_json.replaced_by で見分ける） |
| `karte_member_notes` | mnote_id（Worker が作る） | `k_addTraining`（member・トレーニングと同じ batch）／`k_saveMemberNote`（3つの形・rev）／`k_deleteMemberNote`・`k_deleteTraining`（同じ session の枚を同じ batch で deleted_at）／`k_editTraining`（設計58：生きた枚を新しい session に付け替え・日付も合わせる・rev+1・updated_by＝直した人。中身は変えない） | `buildMemberKarte`（`c_myKarte`・`k_memberPreview`） | ★会員に見せる文だけ（社内メモと別の表・設計35）。session に1枚（部分 UNIQUE・生きた行）／session なしは NULL。顧客・日付は参照先の session と一致（見張り）。req_id 列は持たない |
| `karte_exercises` | name（前後の空白を落とした1〜50字） | `k_saveExercise`（追加・部位の変更・消した行の復活＝名前と部位だけ・後勝ち・rev なし・控えは karte_revisions の before_json に **part と deleted_at**（名前は row_id）） | `k_exercises`（★**表の生きた行だけ**・500件まで・入りきらなければ truncated。karte_tr_sets は読まない） | ★**全トレーナー・全顧客で共有**（顧客に結び付かない）。part は CHECK（chest/legs/back/shoulder/arm/core/other）・NOT NULL。karte_tr_sets.exercise（自由文）は変えない・読まない（既存の名前はその顧客の「最近の種目」にだけ出る）。生きた行は500まで（新しい名前・消した行の復活は EX_LIMIT 409） |
| `karte_tr_exercises` / `karte_tr_set_ext` / `karte_tr_drops` | (session_id, ord) / set_id（**INT NOT NULL PRIMARY KEY**＝rowid の別名にしない）/ (set_id, drop_seq) | `k_addTraining` と `k_editTraining`（設計58・同じ `trainingRows` で組む）だけ（本セットの INSERT の直後に `SELECT MAX(set_id) … WHERE session_id=?` で親を指す・同じ batch・最後に `G.trShape`） | `k_training`・`buildMemberKarte`（**生きた session の id を通してだけ**） | 設計38。種目の並び・数字の無い種目（done_only）・補助・無理やり・ドロップ。**既存の表に ALTER しない**（0029 は CREATE IF NOT EXISTS だけ）。ドロップは karte_tr_sets に置かない（古い読み手が本セットと数えない）。古い回は行が無い＝今までどおりの読み方。受付は `KARTE_TRAINING_EXT`（off／allow／on） |
| `karte_tr_fails`（設計105・0053） | (session_id, ord, set_no) | `trainingRows`（回数0のセットだけ・k_addTraining／k_editTraining／k_importDay） | `loadSessions`（k_training）・`buildMemberKarte`・`attachMemberSetNotes`（生きた session の id を通してだけ） | 挙がらなかったセット（回数0）。karte_tr_sets に置かない＝数字の集計に入らない（I-Z1〜I-Z3） |
| `karte_summary_sends`（設計111・0054） | (customer_id, session_date) | `sendSessionSummary`（`lib/session-summary.js`・k_addTraining の新しい書き込みの後に waitUntil で・行を取った1回だけが LINE に push）／`summaryStatus`（`/quota/status?summary=1`：10分超の sending を lost・180日より古い行を消す） | 日次点検の段「まとめのLINE」（GAS `lbSummaryDailyCheck`） | 今日のまとめの LINE の送った印（1人1日1行・I-SS2）。state＝sending/sent/failed/skipped/lost・reason・http・retry_key（LINE の X-Line-Retry-Key）。★LINE ID・氏名・文面を入れない |
| `hub_tasks` / `hub_occ` / `hub_events` / `hub_notify` / `hub_reach` / `hub_stat`（タスク連携・設計113・0056） | task_id／occ_id（UNIQUE(task_id, occ_key, slot)・slot は each だけ trainer_id・他は '-'・作った後に変えない）／id（UNIQUE(by_id, req_id)）／id（UNIQUE(to_id, kind, ref, event_id)）／trainer_id／(day, key) | t_save・t_act（`routes/task-hub.js`・状態を変えるのは `transition()` の1か所＝events＋occ＋通知を1つの batch・`last_event_id` で競合を断る）・見回り（`runTaskHubCron`・5分ごと：回の作成〔gen_through から・束ね〕・後回しの戻し・束ね・期日の判定〔due_eff を1回だけ〕・朝のまとめ・送り直し・照会・既存の shared_tasks の写し） | t_home・t_flags・t_member・t_list・t_get・t_reach（トレーナー・オーナー）・見回り・`/quota/status?taskhub=1`（数だけ・&w0=1 で上限を決める数）。**会員向けの窓口は読まない（I-HUB1）** | 状態の正本は `hub_occ.state`。閉じたかは `isClosed`／`CLOSED_SQL` の1式（withdrawn・confirmed・merged・お金契約でない done）。hub_events は追記だけ。hub_notify は文面を持たない（送る瞬間に作る）・180日で消す。スイッチ TASK_HUB と D1 の印2つ（`sync_state` の hubMoved・hubImportDone）で `hubMode`（closed／importing／owner／pilot／on／hold）。★氏名・LINE ID を置かない（本文は依頼者の業務の文・決定0308 で LINE にも載る） |
| `karte_tr_ex_notes`（設計67・0039） | (session_id, ord)＝karte_tr_exercises の行（複合の外部キー・D1 で効くかは未確認） | `trainingRows`（k_addTraining・k_editTraining・k_importDay の共有）だけ。その種目が done_only = 1 のときだけ入る文＋入らなければ戻す見張り＋trShape の n_notes・note_without_done_only | k_training の一覧（生きた session の id を通して・`exercises[].note`）。**会員のカルテは読まない**（I-M3）・集計（推移・自己ベスト・月ごとの1行）は読まない | 数字の無い種目（実施のみ）のメモ。1〜200字・前後の空白なし。直す＝新しい session に付け直す（古い session の行は前の版として残る） |
| `karte_tr_note_at`（設計78・0046） | (session_id, ord, set_no)。set_no 0＝種目のメモ・1〜10＝セットのメモ（新しい形の回の位置） | `trainingRows` の `noteAtStmt` だけ（k_addTraining・k_editTraining。**k_importDay は書かない**）。I-M12 の条件のときだけ行を作る（`noteOk:false` の文は作らない・設計103） | `member-set-remark.js`（会員カルテ・お客様の見え方）だけ | メモを書いた・直した時刻。行が無い文は会員に出さない。直す＝新しい session に文で引き継ぐ（古い session の行は前の版として残る） |
| `karte_ai_usage` / `karte_ai_log` | day / id | `k_aiDraft`（設計39：usage は API の前に1文で数える・log は1回ごとに best effort） | 運用（1日の上限・倒れた回数と母数） | ★中身（文字起こし・AI の出力）・customer_id を入れる列を持たない（I76）。migration 0030 は CREATE IF NOT EXISTS だけ。`n_sets`（確かめたセット数・0032・以前の行は NULL）。★設計49：karte_ai_log の列は変えない（12列の INSERT のまま）。v2 の計測は別表 `karte_ai_log_v2`（0035・CREATE IF NOT EXISTS だけ＝既存の表に ALTER しない）。前日の結果別件数は `/quota/status?karteai=1` → GAS 日次点検「カルテのAI」 |
| `karte_history_digest`（設計62 段2・0037） | digest_id（Worker が作る） | `k_saveHistory`（作る rev 0→1・直す・消す・戻す＝rev+1・控え） | `k_notes` の初回（history・pendingMonths）だけ | ★表示の層（原本を置き換えない）。会員に出さない・健康の記述を入れない（I96） |
| `karte_health_notes`（設計62 改訂8・0038） | hnote_id（Worker が作る） | `k_importDay` の health だけ（KARTE_HEALTH_IMPORT=on・同意の見張りと書く文）／消す＝`k_deleteHealthNote`・撤回の同じ batch | `k_safety` の同意の JOIN の中だけ | ★健康情報（I48・I99）。deleted_at・rev なし＝消したら中身は残らない。会員に出さない |
| `karte_revisions` | id | 編集・削除の前の中身（★`k_editTraining` は中身を入れず `{replaced_by, session_date}` だけ・reason='edit'＝中身は論理削除した古い行に残る） | 監査 | 安全面の中身は入れない |
| `karte_requests` / `body_requests` | (trainer,action,req) / (channel,req) | 書き込みと同じ batch | 二重送信の再送 | 成功だけ残る |
| `karte_rate` | (trainer_id, window_start) | 先行 batch | 回数制限 | 10分の区切りごと60回 |
| `karte_access_log` | id | best effort | 監査 | 中身を書かない・7種類の結果 |
| `karte_membership_events` | id | `k_recordMembership`（追記だけ・cancel は最後の1行） | 退会後3年の起算日 | 在籍の判定には使わない |
| `karte_guard` | （行は入らない） | 見張りの INSERT | — | 名前つき CHECK で batch 全体を巻き戻す |
| `body_measurements` / `body_goals` | id | `k_addMeasurement` / `/body/write`（d1）／`/body/freeze`（sheet・凍結から一度だけ）／`/jobs/<id>/run` の bodyImport（d1・entered_by='import'・設計77） | `k_body` / `k_board` / `/body/series` | sheet の行は書き換えない |
| `body_freeze` | freeze_id | `/body/freeze`（frozen→copying→copied→verified／failed） | 読むのは verified だけ | — |
★`body_records`（2-1）は使わない（列が足りない・設計28で `body_measurements` に置き換え）。

### 2-3c. GAS のシート：キャンセルの記録（設計36・★D1 へは押し出さない）
| 表 | 主キー | 書くのは | 読むのは | 消える条件 |
|---|---|---|---|---|
| `cancel_notes` | res_id（1予約に1行） | `cancelReservationLine`（ロックの中で appendRow 1回・**すべての取消**＝会員・トレーナー・オーナー）／`_lbCnMaintain`（ロックの外・ひとことと識別子を空にする・notified を直す）／作るのは `setupCancelNotesSheet` だけ | オーナー（シート）／作業依頼 `remaining` の `cancelNotes`（件数だけ・COUNT_COLS）／日次点検（cancelled_at と note_purged_at だけ） | 行は消さない。ひとこと（note）は1年で空・res_id・customer_id・trainer_id は2年で空 |
| `notify_retry`（既存・設計17） | id | `_lbNqOnFail`／`_lbNqDefer`（キャンセルの時間予算を超えた残り・設計36／★設計45b の引き渡し＝id `'D'+待ちのid`・30分超は pending・期限切れの取り分けは alert） | `lbNotifyRetryTick` | ★設計36 から：終わった行（sent・stale・closed）の本文 text を30日で空にする（取り分けのロックと同じ1回の書き込み・1回50行まで）。行は消さない |

| Script Property `LB_NOTIFY_PENDING`（設計45b・既定オフ `LB_NOTIFY_DEFER`） | 項目の id（`q`+UUID） | `_lbNotifyHoldPersist`（要求の中・edgeAfterWrite の前・ScriptLock 3秒） | `_lbNotifyDeferRun`（一回限りトリガー `_lbCalSyncAfterWrite`・5分ごと `lbCalSyncTick` 90秒超・10分ごと `warmupCache` 5分超・日次点検は30分超の引き渡しだけ）／`_lbNotifyDeferFlushRes`（取消・変更の後に同じ予約の `booking_*` を捨てる） | ★**個人情報（LINE ID・氏名を含む本文・ひとこと）を持つ**。送る試みで消す／30分超は `notify_retry` へ引き渡して消す（日次点検も行う＝最長およそ1日）／壊れた値は書き換えず24時間後に日次点検が中身を出さずに消す。16件・8,000バイト（UTF-8）まで。ログ・点検・作業依頼には数だけ |
| Script Property `LB_WRITE_LOCK_COUNT`／`LB_EDGE_PUSH_COUNT`／`LB_LOCK_COUNT_BAD`（設計47） | 日（JST `yyyy-MM-dd`）→ op／kind | `_lbWlFlush`（要求の出口・ロックの外）／`_edgePushFlush`（押し出しのロックを放した後・作業依頼は `_ejPushFlush`）／`_lbLcMerge`（壊れた・大きすぎたら BAD に鍵・理由・時刻だけ） | 日次点検 `lbLockCountDailyCheck`・作業依頼 `remaining {writePerf:true}`（`lbLockCountText`） | 直近3日・UTF-8 8,000バイトを超えたら古い日から落とす。★数と固定の名前だけ（個人情報なし）・下限 |
| Script Property `LB_EDGE_ROLES_AT`／`LB_EDGE_ROLES_MAIL`／`LB_EDGE_STALE_MAIL`（設計112） | 役割の写しを送れた時刻（ミリ秒）／知らせた時点の時刻・日・通数／止めるスイッチ | `_edgeRolesNote`（`_pushToEdgeAllImpl` の最後・ScriptLock を持つ間・新しいときだけ）／`lbEdgeRolesWatch`（送れたときだけ） | `lbEdgeRolesWatch`（light の押し出しの直後）・日次点検 `lbLockCountDailyCheck` | 数と時刻だけ（個人情報なし）。★Worker の写しの期限（`LIST_TTL_MS` customers／trainers 30分）と線を揃える |

| シート `booking_metrics` の6列目（設計54 S1a） | 行 | `_lbLogOutcome`（`_lbReserveCore` の1回ごとの appendRow に相乗り・`'ws1'`＋JSON・許可した鍵だけ・1,000文字以内）／送る側 `_lbWsRun`（顧客IDを消して `sent:1` か `stale:1` に書き換え・前後で1〜5列目と n を照合） | `_lbWsRun`（一回限りトリガー・5分ごとの同期の最後）・日次点検（母数と独立の検知） | 行は消さない。★顧客IDは送れたら・2時間で消す（スイッチ・保護に関係なく）。予約ID・予定ID・トレーナーID・時刻は残る（台帳と D1 に既にある識別子） |
| Script Property `LB_WS_ON`／`LB_WS_CURSOR`（送信カーソル）／`LB_WS_ERASE_CURSOR`（消去カーソル）／`LB_WS_STAT`／`LB_METRICS_WRITE_FAIL`（設計54 S1a） | — | 人（切替関数 `lbWriteShadowSetOn/Off`）／送る側（UserLock の中。カーソルは {row, k＝1列目の epoch ミリ秒}）／`_lbMetricsWriteFailNote`（booking_metrics に書けなかったときだけ・ロックなし） | 送る側・日次点検・作業依頼 `remaining {wsPrecheck}`・`{writeShadow}` | STAT は日の数を3日だけ。FAIL は日次点検が見た分を引く |
| シート `vacancy_notice`（設計37 改訂5） | res_id（1キャンセル1行・追記と上書きだけ） | `lbVacancyTick`（無ければ見出しを書いて作る） | 作業依頼 `remaining {vacancy:日数}`（件数・理由・下4桁だけ） | 消さない。氏名・LINE ID なし（res_id と時刻から台帳で本人は分かる＝今の編集者の範囲） |
| シート `vacancy_optout`（設計37 改訂5） | customer_id | `_lbVacPostback`（お知らせの「今後受け取らない」ボタン＝webhook の postback `vac=off`・無ければ作る） | `lbVacancyTick`（選ぶ時とロックの中） | 消さない。戻すのは行を消す（オーナー） |
| Script Property `LB_VACANCY_MODE`／`LB_VACANCY_LAST`／`LB_VACANCY_OWNER`（設計88・オーナーへの知らせの数）／`LB_VACANCY_LEASE`／`LB_NUDGE_DAILY_DONE`／`LB_SLOTS_READ_START`（設計37 改訂5） | — | 人（`lbVacancySetList/On/Off`・作業依頼は list/off）／tick（{at,result,n}）／tick（期限2分）／`lbNudgeDaily`（一覧OK・中止の code なしのときの今日の日付）／`buildAndCacheSlots`（カレンダーを読み始めた ms） | tick・日次点検 vacancy_stale・作業依頼 | 数と固定の語だけ（個人情報なし） |
| `booking_metrics` のシートの保護（説明 `lb-write-shadow-v1`・設計54） | — | `setupMetricsProtection()`（作業依頼 `{wsProtect:'setup'}`・確かめられる範囲が通ったときだけ・冪等）／`_lbWsUnprotect()`（日次点検が書けなかった事実を見たとき・印つきだけ外す） | 送る側（保護が無ければ送らない）・日次点検 | — |
| シート `incidents`（自己修理 P1・案件台帳） | id＝`key@check_id` | `_lbIncReflect`（点検の最後・借りる印を持った1本だけ。★完全に空のタブなら `_lbIncRepairEmpty` が見出しを書いて使う＝I-H32）／`_lbSelfHealRun`（attempts・would_attempts・last_action・status）／`_lbHealNotify`（notify_*） | `lbSelfHeal`・CEO（部隊） | 消さない（fixed で閉じる） |
| Script Property `LB_HEALTH_LEASE`／`LB_HEALTH_SKIP`（自己修理 P1 §2-1） | — | `_lbLeaseAcquire`／`_lbLeaseCheck`／`_lbLeaseRelease`（ScriptLock 300ms の中だけ）／`_lbHealthSkipNote` | 点検・修理・lbNudgeDaily（壊れた印のメール） | 放す・期限35分 |
| Script Property `LB_HEALTH_STATUS`／`LB_HEALTH_SINCE`／`LB_HEALTH_DONE`（自己修理 P1 §4） | — | `_lbHealthSave`（点検の最後に1回） | `lbSelfHeal`（`check_id === DONE` のときだけ）・Nudge・監査 | 次の点検が上書き（古い check_id では上書きしない） |
| Script Property `LB_HEALTH_SAVE_LAST`（2026-11-24・I-H33） | — | `_lbHealthSaveNote`（dailyHealthCheck の最後・newer と印を失った回は書かない） | 次の点検（`_lbHealthSaveFailRead` → heal_save_fail）・作業依頼 `remaining {healStatus}`（I-H34） | 次の点検が上書き。★DONE ≥ check_id なら古い失敗とみなして鳴らさない |
| Script Property `SELF_HEAL_MODE`／`LB_SELFHEAL_LAST`／`LB_SELFHEAL_DONE` ほか | — | 人（モード・既定 practice）／`lbSelfHeal`（lbNudgeDaily の最後から） | 点検（selfheal_stale） | — |
| CacheService `lb_squad_beat`／`lb_squad_fail`（保全部隊・設計68） | — | `lbSquadBeat`（心拍を送れたら55分）／`_lbSquadCount`（送れなかった理由ごとの数・6時間で消える） | 心拍の間引き・次の要約の `send_fail` | ★Script Property を増やさない。消えても困らない（止まったかの正は Worker の受け取り時刻） |

| シート `trial_log`（設計90・体験の記録の正本） | trial_id＝B1 の予定 ID（1回の体験＝1行） | `_lbTrialRowPut` だけ（作る：`_lbTrialOnAdmin`〔makeAdminBooking の体験・LB_TRIAL_LOG〕／`_lbTrialOnWeb`〔コード.js makeReservation〕／`trialInviteConfirm`〔招待・LB_TRIAL_LOG が off でも〕／`_lbTrialReconcile`〔lbCalSyncTick の最後・route=sweep〕・直す：結果の入力・知らせの写し・日次・`trialInviteMove`〔設計119・時刻だけ〕）。全部 `_lbTrialWithLock` の中 | トレーナー画面（結果の入力・招待の一覧＝担当と紹介者の分だけ氏名）・`lbTrialPushRows`（D1 へ・許可した列だけ） | 消さない（入会しなかった方も＝決定0253）。★設計120：scope（対象外＝体験報酬なし）・scope_by・scope_at を末尾に後から足した（scope だけ D1 へ）。氏名・電話・LINE ID・見送りのひとこと（reason_note・末尾に後から足した列＝I-TRI22）はここだけ |
| シート `entry_tickets`（設計90・入口の券） | ticket_id | `trialInviteCreate`／`trialInviteConfirm`／`trialInviteRevoke`／`trialInviteWeb`／`trialInviteMove`（設計119・start_at／end_at／open の expires_at だけ）／`lbTrialSweepTick`（warmupCache の末尾・スイッチに関係なく） | 同じ処理・日次点検（数だけ） | 消さない。鍵は持たない（SHA-256 だけ）・D1 へ写さない |
| シート `trial_notices`（設計90・結果の知らせと招待の確定の知らせの正本） | notice_key＝`trial_id｜r1/r2/recheck｜対象の日`（結果）・`trial_id｜c_cust／c_staff.<trainer_id>／c_group｜体験の日`（確定・設計90 §25）。同じ鍵は1行 | 結果：`lbTrialNoticeStage`（lbCalSyncTick のいちばん最後・LB_TRIAL_RESULT・kind c_* は触らない）／確定：`_lbTrialSendConfirm`（確定の直後・直しの後）・`lbTrialConfirmRetry`（lbTrialSweepTick の末尾・スイッチに関係なく）／`lbTrialNoticeClose`／`lbTrialNoticeResendStuck`（手で） | 同じ処理・日次点検（結果＝trial_notice_stuck・確定＝trial_confirm_stuck） | 消さない。本文・氏名・電話・LINE ID を持たない（鍵は体験 ID と宛先のトレーナー ID だけ） |
| D1 `trial_log`（設計90・写し・migration 0049） | trial_id | `/trial/rows`（GAS・合言葉・rev が大きい行だけ UPSERT・表の形が違えば 503） | `n_trial`（数値タブの体験）・`/quota/status?trial=1` | 消さない。氏名・電話・LINE ID・HPB の予約番号の列は無い |
| Script Property `LB_TRIAL_LOG`／`LB_TRIAL_RESULT`／`LB_TRIAL_INVITE`（設計90・既定オフ） | — | 人（`lbTrialLogSetOn/Off`・`lbTrialResultSetOn/Off`・`lbTrialInviteSetList('C')`／`SetOn`／`SetOff`） | 各段 | — |
| Script Property `LB_TRIAL_SWEEP`（設計90・数と時刻だけ） | 節（sweep・recon・notice・push・since・route・guard ほか） | `_lbTrialStat`／`_lbTrialStatAdd` | 日次点検の段「体験の記録」（`lbTrialDailyCheck`） | — |
| Script Property `LB_TRIAL_KEY_SECRET`／`LB_TRIAL_KEY_SECRET_AT`（設計120・指紋の秘密と作った時刻の印） | — | オーナーの `lbTrialKeySecretInit`（無いときだけ）・判断の後の `lbTrialKeySecretRecreateAfterOwnerDecision`／`lbTrialKeyMarkRestoreAfterOwnerDecision` だけ | `_lbTrialKeyOf`（段A-3・A-4 から）・日次点検（状態の名前だけ） | 値を出さない・回さない |
| Script Property `LB_TRIAL_BF_UNTIL`（設計120・遡りの上限＝S3 の切り替えの開始の時刻） | — | `lbTrialBfUntilSet`（1回だけ）・判断の後の `lbTrialBfUntilClearAfterOwnerDecision` | 遡り（段A-4）・日次点検 | — |
| Script Property `LB_TRIAL_HPB`／`LB_TRIAL_BACKFILL_ON`（設計120・既定オフ） | — | 人（段A-3・A-4 で関数を足す） | 日次点検（段A-1）・段B・C の処理 | — |
| KV `trial:hb`（設計90） | — | `/trial/rows`（0行の心拍も・LB_TRIAL_LOG が off でも15分ごとに心拍＝`gas-trial-sweep.test.js` M1） | `n_trial`（45分より古ければ stale） | 7日で消える |
| シート `remind_log`（設計119 R-9 X1・前日メールの送った記録・Reservation シートと同じブック） | key＝`予約日時｜記録日時`（JST の yyyy-MM-dd HH:mm・行番号は使わない）。今の状態＝同じ key の最後の行 | `sendReminderMailsFixed_` だけ（追記だけ・sending→sent／stuck／failed・dup・skipped。ロックの中） | 同じ処理（直近9日・末尾から3000行） | 消さない。氏名・メール・電話を持たない |
| Script Property `LB_REMIND_FIX`（設計119 R-9 X1・既定オフ） | — | 人（`remindFixSetOn`／`remindFixSetOff`） | `sendReminderMails` の入口（読めなければ off＝今の経路） | — |

- ★`cancel_notes.note_purged_at` は「ひとことが残っていない」印を兼ねる（ひとことが無い行は書いた時点で `-`）。だから点検と作業依頼は **note 列を一度も読まずに**「残っている行」を数えられる（I-C6）。
- ★**キャンセルした時刻は cancel_notes の `cancelled_at` にしか無い**（台帳にキャンセルの時刻の列は無い。当日消化のときだけ transfer_credits の付与時刻が実質の時刻）。設計37 の計測の土台。
- 見出し（14列・完全一致）：res_id, cancelled_at, start_at, trainer_id, customer_id, actor（customer／trainer／owner）, outcome（free／consumed／owner_free）, transfer, reason_key（work／family／condition／other／空）, trainer_reason（第2段・trainer_convenience／customer_proxy／空）, note, note_purged_at, notified（slot／slot+owner_trainer／none）, ids_purged_at

### 2-4. トリガー（★4本だけ。ここだけが `used` を動かす）
```
trg_alloc_consume_monthly   引当 INSERT → monthly_quota.used + units
trg_alloc_consume_pack      引当 INSERT → ticket_packs.used + units（ticket と pair の両方）
trg_alloc_return_monthly    引当 DELETE → used − units（used >= units のときだけ）
trg_alloc_return_pack       同
```
★`UPDATE monthly_quota SET built_version = …` はトリガーを引かない（INSERT/DELETE だけ）。

---

## 3. 不変条件の台帳（★守っている検査を必ず紐付ける）

| | 不変条件 | 守っている検査 |
|---|---|---|
| I1 | **`used` を動かすのはトリガーだけ。** アプリのSQLが `used` を書かない | `quota-route.test.js` ⑤／`quota-build.test.js` ④ |
| I2 | 枠・パックの UPSERT は `used` を更新しない（大きさだけ） | `quota-build.test.js` ④ |
| I3 | 枠と引当は**同じ batch**。片方だけ通る状態を作らない | `quota-route.test.js` ⑨ |
| I4 | 引当は「対象期間を全部消して入れ直す」。`OR IGNORE` にしない | `alloc-build` の検査 |
| I5 | 問題が1件でもあればその会員は**何も書かない** | `quota-route.test.js` |
| I6 | 行の世代印を外すのは batch の冒頭（同じ世代で作り直すと行が溜まる） | `quota-route.test.js` ⑨ |
| I7 | `dry=0` で書くなら `alloc=1` も必須（枠だけ作ると `used` が古い） | `quota-route.test.js` ⑨／`sync-version.test.js` ⑨ |
| I8 | 顧客に答えるのは `source_version === built_version && built_version > 0` のときだけ | `sync-version.test.js` |
| I9 | **読めた行数が記録と一致しないときは答えない** | `remain-from-d1.test.js` ⑫-c |
| I10 | 写しの形（鍵）はGASの `_lbBuildHome` と1対1。**ソースから機械で取り出して突き合わせる** | `remain-from-d1.test.js` ①／`remain-shadow.test.js` ① |
| I11 | shadow は顧客に返す値を変えない。例外を外に出さない | `remain-shadow.test.js` ⑫ |
| I12 | `member_home` の鮮度は**その行の計算時刻だけ**で見る（全体の同期時刻と混ぜない） | `boot.js` の★コメント／`ingest` の検査 |
| I13 | 全体の同期時刻（`sync_state`）を押すのは `scope:'all'` のときだけ | `ingest` の検査 |
| I14 | 0件で `final` を受けても消さない（`allowEmpty` は固定枠だけ） | `ingest` の検査 |
| I15 | 機密（合言葉）はGASだけが持つ。Workerの窓口は合言葉で守る | — |
| I16 | **世代の仕組みを既存データへ後付けするときは、最初の作り直しより前に基準世代（source>0 / built=0）を入れる。** 既存の 0/0 を取り残さず、すでに進んだ世代は上書きしない | `seed-sync-version.test.js` |
| I17 | **LINE通知の送り直しは、その予約IDの行が期待の状態（確定＝confirmed／変更＝新confirmed・旧changed／取消＝cancelled・consumed かつ取り直し無し）で、開始時刻前のときだけ。** 判定できなければ送らずオーナーへ（設計17） | `notify-retry.test.js` 2-6〜2-12 |
| I18 | 送り直しの失敗は再び積まない（tick は `_lbPushOnce` だけを使う）。通信例外・400番台・まとめ通知は送り直さない | `notify-retry.test.js` 1-5〜1-8・2-16 |
| I19 | LINEへ送っているあいだ ScriptLock を持たない（予約・取消・変更が同じロックを10秒待つ） | `notify-retry.test.js` 2-3 |
| I20 | 届かなかった通知が記録できないときは Script Properties に残し、送り直しが止まれば点検が high を出す | `notify-retry.test.js` 1-15・2-20・4-10 |
| I21 | **連続ルールの判定の正本は `_lbConsecVerdict`（BookingRules.js）の1つ。** 画面の枠（`_lbApplyConsecToSlots`）と確定（`_lbConsecCheckAt`）は同じ関数を呼ぶ（設計18） | `consec-rule.test.js`・`consec-slots.test.js`・`consec-gas-entry.test.js` 2 |
| I22 | `LB_CONSEC_RULE` が off/dry のとき、枠は**変更前のコードと順番まで同じ**（`consecOk` を1つも付けない） | `consec-slots.test.js` 1-1（ランダム500通り） |
| I23 | 顧客にだけ絞る。トレーナー・オーナーには全部の枠。写しへ送る処理は絞らない `_lbTrainerSlotsAll` だけを使う | `consec-gas-entry.test.js` 1・`consec-worker.test.js` 1-3, 3-8 |
| I24 | 写しのモードは「作った枠」と「いまのスイッチ」の表で決める。on なのに印の無い枠は顧客に出さない（Worker は _fallback、GAS は作り直し→だめなら失敗で答える） | `consec-worker.test.js` 1-5〜1-8, 3 |
| I25 | 連続ルールは顧客が自分で取る予約だけ（`consecRule`）。代行・自動予約・トレーナーが他人の予約を変える、には効かない | `consec-gas-entry.test.js` 3 |
| I26 | **shadow の配線の確認に使う入口は、LIFF から実際に届く入口と完全に一致する**（`CUSTOMER_ENTRIES`）。表の CHECK との照合は `ALL_CUSTOMER_SIDE_ENTRIES` で別に持つ。GAS は一覧を複製せず Worker の wiring の鍵を使う | `shadow-entry-check.test.js` 7a〜7d |
| I27 | 二重書きの溢れの「確かめ済み」を進めるのは、照合が `_edgeQuotaAllGood`（表示の全員一致と同じ関数）のときだけ。累計は照合の前に読む。dry では書かない | `gas-1017.test.js` ② |
| I28 | 作業依頼の結果と例外文は、報告の直前に必ず `_ejScrub` を通す（氏名＋様／名簿・台帳・契約の氏名／電話・メール・LINE ID） | `gas-1017.test.js` ① |
| I29 | カレンダーと台帳の突合は、進行中の予定を台帳の **confirmed** で救う（changed・cancelled・consumed は救わない＝残骸として出す）。カレンダー側で「開始済みを飛ばす」をしない | `gas-1017.test.js` ④ |
| I30 | 後追い処理は1名につき `/quota/rebuild` を1回。入力の入れ替え・作り直し・記録は1つの batch（設計20） | `rebuild-one.test.js` 2・4 |
| I31 | **新しいと名乗るのは `source===built && built>0 && built_covers_seq>=dirty_seq` のときだけ。定義は `worker/src/lib/fresh.js` の1か所**（読み取り・状態・修復の巡回・shadow が全部これを使う） | `rebuild-one.test.js` 3・6、`quota-behind-run.test.js` ③、`quota-verify.test.js` ①-c |
| I32 | 書き込みの通し番号（LB_DW_SEQ）は台帳を読む**前**に読み、取り置いたときの番号を rebuild に送る | GAS 側の検査（設計20 実装の後半） |
| I33 | `built_covers_seq` を上げるのは `/quota/rebuild` だけ。source の比較に通ったときだけ MAX で進める。通常の作り直しは変えない | `rebuild-one.test.js` 3-8・7 |
| I34 | 写しの送信の印（dirty_seq）は写しと同じ batch・MAX 更新。home・partial 以外では断る | `rebuild-one.test.js` 5 |
| I35 | D1 で上書きするのは mode 'on'・選ばれた会員（許可表が読めた）・写しがある・reviewRequired でない・D1 が ok・月が一致、の全部のときだけ（設計21） | `read-on.test.js` ①・②-4 |
| I36 | 上書きするのは D1_OVERRIDE_FIELDS（= COMPARE_FIELDS）だけ。写しの他の鍵（transferCredits 等）は残る。`_src`・`_packOverUse` は出ない | `read-on.test.js` ③、`home-fields.test.js` ③-b |
| I37 | mode が 'on' でない・選ばれていない会員の応答は変更前と1文字も同じ（remainSource も付けない） | `read-on.test.js` ② |
| I38 | 会員の選び方に ID を公開の場所へ書かない（許可表は D1・作業依頼は下4桁・検証用は完全一致） | `read-on.test.js` ⑦・①-13、`gas-1022.test.js` ④ |
| I39 | 出どころは選ばれた会員だけ数え、日×入口の**合計**で500まで（_dropped は日×入口で1回）。6つの入口は名前で数える | `read-on.test.js` ④ |
| I40 | 許可表の窓口は入力を厳しく検査し、実在の会員だけ足す。remove は判定と削除を1文で。応答・ログは下4桁だけ | `read-on.test.js` ⑤ |
| I41 | 書き込みの直後は写しと予約一覧の**両方**に通し番号を載せる（予約0件でも送る）。両方失敗した会員は記録して点検に出す | `read-on.test.js` ⑥、`gas-1022.test.js` ①〜③ |
| I42 | **月額の残り＝quota − used − lent**（lent＝翌月以降に前借りされた回数＝計算の carryForward）。used は引当トリガーだけが動かすので前借りが入らない。lent が NULL の limited 行からは答えない（0で埋めない） | `remain-from-d1.test.js` ⑳、`quota-build.test.js` 設計22、`quota-verify.test.js` ② |
| I43 | **D1 の月額行は「作った時点の月」（as_of_month）が今の月と同じときだけ答える**（計算は今の月で消化順と前借りが変わる）。翌月の行も同じ厳しさ。今の月でない会員は `/quota/behind` が返し巡回が作り直す | `remain-from-d1.test.js` ⑳、`quota-behind-run.test.js` ⑨ |
| I44 | **支払い待ちの正本は世代の行の `built_overage_json`（設計27）。** 作った範囲の全月を0も含めて書き、競合で世代を倒すと NULL。読む側は欠け・壊れ・月違い・範囲外・枠の行の overage との割れを全部「答えない」。二度読みで `built_rev`（作り直しのたびに+1）と JSON・範囲の生の値も比べる（同じ世代でも計算には今の時刻が入るため）。★この asOf の検査が**チケットだけの会員の月替わりの守りも兼ねる**（枠の行が無いと I43 が素通り）＝JSON を外すと穴が戻る | `remain-from-d1.test.js` ⑳-12b・㉑、`overage-in-sync-version.test.js` ①〜③ |
| I45 | 未割当を支払い待ちに数える規則は GAS `_lbOverageOf` と Worker `countsAsOverage` で同じ（理由が空か LB_OVERAGE_REASONS） | `overage-reasons.test.js` ③-b |
| I46 | **カルテ（k_）は trainer/owner だけ**（許可表）。入口で役割の鮮度（古ければ403）・停止スイッチ KARTE・書き込みの Origin 完全一致・トークンの iat 1時間（2026-11-06 決定0142 で10分→1時間＝当座。画面は59分で取り直す＝I62）・本文16KB（JSON を読む前）| `karte.test.js` 1-1〜1-11 |
| I47 | **閲覧の範囲は2つ**：共有（メモ・トレーニング・目標・安全面・体の記録）＝トレーナー全員／担当（契約・残数・一覧）＝担当＋担当なし・オーナー全員 | `karte.test.js` 1-3・2-10・3-4・4-1〜4-4・5-6 |
| I48 | **健康情報は同意の記録があるときだけ**書ける・読める（見張りと書く文の両方に条件・読みは JOIN）。撤回は同じ batch で中身を消す。履歴に中身を残さない。★文面は「写真も消す」と約束している＝写真の表・R2 を足したら撤回（会員・トレーナー両方）と掃除で消す（いまは写真の保存なし・2026-11-19 関門③）。★設計62 改訂8：`karte_health_notes`（取り込んだ体の注意）も同じ扱い（書く＝見張りと書く文・読む＝JOIN・撤回で同じ batch に消す・I99） | `karte.test.js` 3-1〜3-10、`consent-photo-guard.test.js` |
| I49 | **書き込みは全部か無か**：回数は先行 batch（失敗の要求も数える）／本体は見張りの表の CHECK 違反で巻き戻す／二重送信は requests 表（成功だけ・同じ鍵の再送は保存した応答） | `karte.test.js` 2-2・2-3・8-1〜8-4、`body-d1.test.js` 2-3・2-7 |
| I50 | **体の記録の合成は GAS の maReadBody_／maReadGoal_ と同じ答え**（元のコードを vm で動かしてランダムに突き合わせる）。d1 の行はシートの行より後 | `body-d1.test.js` 1-1〜1-3 |
| I51 | **体の記録の新しい書き込みは凍結（body_freeze）の後だけ**。sheet の行は書き換えない（体脂肪率は d1 の行だけ・無ければ known_weight で作る）。読むのは verified の凍結＋d1 | `karte.test.js` 5-1〜5-6、`body-d1.test.js` 2-1・2-4〜2-6・3-1〜3-12 |
| I52 | 退会の起算日は追記だけの表。交互（withdrawn↔rejoined）・最後の行以降・cancel は最後の1行だけ・オーナーだけ・実在する今日以前の日付 | `karte.test.js` 7-1〜7-12 |
| I53 | **D1 から残数を答えるのは、計算の材料4つ（calcContracts・calcMeta・calcReservations・opening）の sync_state が同じ batchId で、45分未満のときだけ**。欠け・数でない・未来5分超・回の不一致・45分以上は写し（copy:calc_input_*）。会員ごとの作り直し（/quota/rebuild）は全体の印を押さない（設計30） | `read-on.test.js` ⑧-1〜⑧-6・⑧-e1〜⑧-e6 |
| I54 | **カルテの保存は、要求に鍵がある列だけを置き換える**（hearing・painMap・diagnosis と既存の列。null・空は消す、鍵が無ければそのまま）＝古い画面からの保存で新しい項目を消さない（設計31） | `karte.test.js` 10-3・10-9・10-20 |
| I55 | **健康情報は karte_safety にだけ置く**：変化の理由（REASONS）に健康の選択肢を入れない・知らない鍵は400。一覧の「注意あり」は同意の JOIN の中で SQL が決め、部位や強さは返さない。改訂の控えにヒアリングの自由文を入れない。**自由文（メモ・セットのメモ・ヒアリング）は健康情報を書く場所ではない＝書く前の欄に「痛み・診断・服薬は『注意すること』へ」が見えるようにする。★記録の画面の社内メモ・お客様へ・取り込みの貼る欄・指導メモを書く（社内メモ・次回やること）・セットのメモ（✎）は欄の中（placeholder）＋見出しの ? に置き、欄の下の帯は置かない（2026-12-04d オーナー決定 案A：セットのメモ／2026-12-04e 設計83 案B：残りの4画面。placeholder は書き始めると消える＝帯より弱いことを受け入れた・サーバーで意味を判定しないのは今も同じ。★ただしお客様に見える欄（お客様へのタブ）だけは、欄の真下に「痛み・診断・社内のことは書かない」を常に見える1行で残す＝設計83 関門③・2026-12-04 オーナー決定。社内のタブには出さない）。それ以外（ヒアリング・過去のまとめ等）は今どおり入力欄の真下**（サーバーで意味は判定しない・設計31 確定事項2）（設計31）。★例外（設計62 改訂8）：過去分の取り込みの【体の注意】は `karte_health_notes` に置いてよい（同意あり・スイッチ on・自由文には入れないまま・I99） | `liff-karte.test.js` 14-8・14-10、`liff-karte-memo-planb.test.js` B7-1〜B7-4・B8-1〜B8-3、`liff-karte-less-text.test.js` L1-6・L6-1、`liff-karte-attach.test.js` T1-1、`liff-karte-expage-fit.test.js` F2-2・F2-3、`karte.test.js` 10-6・10-7・10-12・10-14・10-15・10-18、`liff-karte.test.js` 8-5・8-7 |
| I56 | **画面の固定表（目的・部位・痛み・タグ・理由）の鍵と表示名は Worker（lib/karte-hearing.js）と同じ** | `liff-karte.test.js` 7-1 |
| I57 | **★設計78（2026-12-03 オーナー回答 Q2）で改めた：✓ はやめた。種目名のある種目は保存する**。回数のあるセットは全部送る（重量の空は自重＝0・I61）。どのセットにも回数が無い種目（セット0個を含む）は数字の無い種目（doneOnly）で送り、セットのメモと種目のメモを「・」でつなぐ（同じ文は1回・200字を超えたら送らない）。回数のある種目の中の回数が空のセット・回数の無い種目で打った重さ・送れないメモは送らず「記録されない入力 n件」に数えて保存の前に確かめる（黙って落とさない）。何も入っていないセット・種目名の空は送らず数えない。受付の版が 33 でない端末は回数の無い種目を送らない（数える）。合計60セットまで（画面と Worker の TOTAL_SETS）。前回の値を写したセット（＋セット・種目を足したときの1セット目・前回から写す）は消さなければ保存される（✓ が守っていたもの＝トレーナーが消す・設計78 §5）。休憩タイマー（REST_UI）は回数の欄の確定で数え始める。AI・取り込みのセットに done の鍵は無い。以前の版の経緯（設計33・38・49・53・58）は設計書 | `liff-karte.test.js` 10-1・10-1b・10-5〜10-9、`liff-karte-trlog-step2.test.js` N2-1〜N2-5、`liff-karte-doneonly-note.test.js` D5、`liff-karte-exercises.test.js` B1・T1・T2、`liff-karte-import.test.js` M5・M6、`liff-karte-reorder.test.js` S2・S3、`karte-training-ext.test.js` S5 |
| I58 | **トレーニングの下書きは localStorage（トレーナー×顧客）が正本**。氏名を入れない・24時間で実際に消す・中身の顧客が違えば戻さない。送ったが結果が分からないときは中身と clientReqId を固定し、同じ組でだけ送り直す。トークン切れの退避（sessionStorage）に中身を入れない（設計33） | `liff-karte.test.js` 10-7・10-8・10-10〜10-12・10-14〜10-17 |
| I59 | **「前回」は入力中の日付より前の、session_id 単位の直近1回**（同じ日の2回を混ぜない・読んだ回の中だけ）（設計33）。★**設計62 段1（2026-11-26）**：入力中の日付 D が、つながって読んだ回の最も古い日以前なら、`k_training` の `before: D`（`session_date < D`＝D 当日を1件も含まない・ページ送りのカーソルは使わない）で D より前の20回を読み足し、その中の直近1回（＝「D より前の20回の中だけ」）。全部読んだと分かっている（直近3か月を読み切り、3か月より前が無いか読み切った）ときは読み足さない。読み込み中は「前回：読み込み中…」・失敗は「前回：読み込めていません」（「前回なし」と言わない）。読み足した回はその画面の中だけ（一覧の配列に混ぜない） | `liff-karte.test.js` 10-2・10-3、`karte-past-paging.test.js` P9、`liff-karte-past-paging.test.js` L6 |
| I60 | **種目の一覧（karte_exercises）は全員で共有し、書くのは `k_saveExercise` だけ**（名前と部位だけ・知らない鍵は400・名前は前後の空白を落とした1〜50字＝画面と同じ正規化・isKarteWrite に当たる＝I46/I49 の守り）。**読みは表の生きた行だけ**（記録の自由文 karte_tr_sets は読まない＝走査の負荷と、自由文の個人・健康の情報を顧客と切り離して全員に並べないため・CEO 決定）。500件まで・切れたら truncated（画面は「一部だけ表示・見つからなければ名前を入力」）。**生きた行は500まで**：事前の検査も batch の見張りも「同名の生きた行が無い、かつ生きた行が500以上」で止める（消した行の復活も数える）。**部位の鍵は画面（PART_KEYS）＝ Worker（lib/karte-exercises.js の EXERCISE_PARTS）＝ 表の CHECK**。画面の部位は「一覧の部位 → 無ければ名前からの推定」。その顧客の「最近の種目」から選んだ名前が一覧に無ければ、その場で部位を選んで登録できる（任意・ダイアログなし）。種目名は健康の言葉を書く場所ではない（I55・注記） | `karte-exercises.test.js` E1-1〜E1-5・E2-1〜E2-3・E3-1〜E3-4・E4-1〜E4-9・E5-1〜E5-6・E6-1〜E6-4、`liff-karte-exercises.test.js` P0-1・P1-1〜P8-2 |
| I61 | **自重は重量0で保存する**：画面は重量が空の✓を 0 で送る（回数が空は送らない・「記録されない入力」に重量の空を数えない）。表示は 0 を「自重」（トレーナーの記録・見る側・写す画面・会員の画面 4言語）。写す・前回の値では 0 を空に戻す。D1 の weight_kg は作り直さない（0 は CHECK を通る） | `karte-exercises.test.js` E7-1〜E7-4、`liff-karte-exercises.test.js` B1-1〜B3-2、`liff-member-karte.test.js` 9-1・9-2 |
| I62 | **カルテの書き込みは送る前にトークンの発行時刻を見る**：59分（TOKEN_REFRESH_S=3540・決定0142）を超えていたら送らずに、入力を端末に退避 → 読み直し（`liff.logout()` は LINE アプリの外＝isInClient()===false のときだけ。アプリの中で logout すると最初のページに戻った）。401 が返った経路も同じ。**入力のあるフォームは全部、読み直し後に同じ画面・同じカードで戻す**（トレーニング・お客様の欄・指導メモは下書き、ヒアリング・測定・メモ・振り返り・目標線・退会の発効日・お客様の見え方の編集・種目の登録/部位を直す途中は sessionStorage の退避。戻すのは退避の顧客＝開く顧客のときだけ・**氏名を残さない**・30分を過ぎた退避は次の起動で捨てる・読んだら消す。安全面（健康情報）は退避しない＝I48）。読み直しの印（sessionStorage `karte_reauth`・時刻）は 0≦経過<10分のときだけ効き、未来の時刻は消す。**新しいトークンで書けたときに消す**。印が効く間は画面で判定せず送り、また 401 なら読み直さず「LINE から開き直して」（無限に読み直さない）。Worker の上限は1時間（I46・決定0142） | `liff-karte-exercises.test.js` S1-1〜S12-1、`liff-member-karte.test.js` 8b-1〜8b-6、`liff-karte.test.js` 4-1〜4-5 |
| I63 | **メモの原文と決定待ちは端末のメモリの中だけ**：localStorage／sessionStorage に入れない・console に出さない。★**設計51（2026-11-23・CEO 裁定）で一部を改めた**：AI の振り分けの確認（設計50 の rv）の途中だけは、記録の下書きに入る種類の情報（種目名・1行・AI の判定の状態と数字・欄の文章〔trial は範囲内だけ〕・お客様の欄）に限り、`karte_ai_review_v1:<トレーナー>:<お客様>` に当日中かつ24時間以内だけ一時保存してよい。体のことの言葉を含む行と種目（名前・1行に当たれば種目ごと）・健康由来のセットの状態・根拠・迷い・聞こえた言葉・体のこと・分からなかった点・原文は保存しない。原文の代わりに、200字以上のときだけトレーナーとお客様を前置きにした SHA-256 のしるしを保存し、完全一致なら送らずに保存から出す。壊れた・版や持ち主や範囲が違う保存は使わずに消して1行で知らせる。物理削除は起動・トレーニングを開く・保存の時。記録の画面に入れたら消す。「読み取る」は何も送らない（設計38）。★設計39（2026-11-12）：**送るのは I76 の条件を全部満たした「AIで振り分ける」の1回だけ**（k_aiDraft・切替が開いたトレーナーにだけボタンが出る）。再認証・時間切れ・画面の移動でも原文を保存領域へ退避しない（トークンが古ければ送らず読み直さない）。★設計48（2026-11-20）：**文字起こしのファイルの添付も端末の中だけ**（FileReader で読んで貼り付け欄に入れる・fetch しない・中身もファイル名も保存領域・console に出さない・読んでいる途中に選び直した／画面を離れた／別の顧客なら捨てる）。音声・.docx 等は読まない。3万字（`AI_TEXT_MAX`）・1MB を超えたら切らずに入れない。★設計49 段階0（2026-11-20）：「読み取る」の結果が文字起こしらしい（3,000字以上・種目とセットになった行が1割未満・決定待ち40件超の全部）ときは、1件ずつのカードの前に案内と AI のボタンが出ない理由を出す。**止めない**（「それでも1件ずつ確認する」で今のカード）。添付の見出しの行は許可リスト `ATT_HEADER_LINES`（実物を確かめるまで空）の完全一致・先頭3行だけ落とす | `liff-memo-parse.test.js` P0、`liff-karte-transcript-guide.test.js` G1〜G4、`liff-karte-import.test.js` M1・M17、`liff-karte-ai.test.js` L2-1・L2-14・L3-3・L3-9、`liff-karte-attach.test.js` T2-5・T2-6・T5・T6・T9・T10、`liff-karte-ai-resume.test.js` U1〜U13・P1〜P2 |
| I64 | **読み取れない行を黙って捨てない・黙って数値にしない**：文法に合わない・2つ目の日付以降・実在しない/未来の日付・種目の無い数値・上限超え・行の残り・0.1 刻みでない小数・×の無い形・`50×10×3`・`20回`・`60秒` は決定待ちにし、トレーナーが選ぶまで記録の画面に入れない（設計38）。★設計40（2026-11-09）：数値の直後のかな・漢字は区切り（20×10トップで…）だが、**単位・構造の語（キロ・秒・分・セット・回・目・ずつ 等）で始まるならセット全体を読まない**。重さ無しの ×N は直後が空白・行末・＋・括弧・区切りのときだけ（×8クリアは読まない）。**箇条書き・名前の行の後は sealed**＝続く数値行を直前の種目に足さず item の無い line にする（次の種目か名前の決定待ちで解ける）。★設計41（2026-11-10）：**新しく数値にする規則（R2 チューブ・R4 括弧・R5 自重・R7 ×Nずつ M種類・R8 左右同じ・R10 話した数値）は items に直接入れず、下見つきの決定待ち（propose 'addset'／'parenset'）にして計画の一覧を通す**。セットは読んだ順の通し番号 sq で持ち、組み立て（assemble）で sq の順に並べ直す。セットのメモの宛先も sq（setSq）。足すと上限（1種目10・合計60）を超えるものは計画に入れず、カードでも決めない。決めた後に入らないものがあれば取り込み全体を止める（黙って落とさない）。R10 は1行に1組だけ・後ろは決まった言い方だけ・漢数字は読まない。R9（次・次回）は R10 より先にメモの提案 | `liff-memo-parse.test.js` P1〜P63・P64〜P89・P90〜P111、`liff-karte-import.test.js` M2・M25・M26 |
| I65 | **migration 0029 は新しい表を作るだけ**（CREATE … IF NOT EXISTS・既存の表に ALTER しない）＝途中で失敗しても、記録が残らなくても、次の実行で同じファイルがそのまま通る（設計38） | `karte-training-ext.test.js` T1・T1b・T1c |
| I65b | **トレーニングの1回の形**：種目は ord 1〜20 の連続（数字の無い種目＝done_only=1・本セット0）／本セットは ord ごとに set_no 1〜10 の連続／ドロップは drop_seq 1〜3 の連続（別の表）／合計60（ドロップを数える）／補助は1〜100で回数に足さない／知らない鍵は400（古い形の要求にも）／doneOnly とセットの両方は400。自己矛盾は trShape（Worker が数えた数との照合を含む）で batch ごと戻す（設計38） | `karte-training-ext.test.js` T2〜T20・T16c |
| I66 | **自己ベスト・種目別推移・推定1RM は本セットかつ無理やりでない行だけ（種目名ごと）**。回数は自分の回数。日別・写す・前回は ord ごと。トレーナーの前回の値には無理やりも印つきで出す（設計38）。★**設計62 段1（2026-11-26）**：**自己ベストの同点（重さ・回数が同じ）は早い日（初めて出した日）**。トレーナーの画面（画面の計算と k_training の `bestAll`）と会員の画面は同じ規則で、サーバーでは同じ関数 `bestAllQuery`（`lib/member-karte.js`）を使う（以前はトレーナーの画面だけ新しい日だった） | `karte-training-ext.test.js` T21〜T24、`liff-karte-import.test.js` M10〜M12・M20、`member-karte.test.js` 38-14-1〜38-14-3b、`karte-past-paging.test.js` P4、`liff-karte-past-paging.test.js` L1 |
| I67 | **会員の応答に無理やりのセットを出さない**（オーナー確定 2026-11-06）。SELECT 句に forced を書かない（WHERE・JOIN の条件にだけ）。無理やりの本セットの下のドロップ・全部が無理やりの種目も出さない。補助・ドロップ・数字の無い種目は出す（設計38） | `member-karte.test.js` 38-14-4〜38-14-7 |
| I68 | **新しい鍵（doneOnly・assist・forced・drops）を使う保存は、すべての送信経路で毎回 karteSchema>=33 を確かめる**（payload の中身＝鍵があるかで判定）。使わない保存は32以上で送れる。印の無い鍵は送らない（null・空配列で送らない）（設計38） | `liff-karte-import.test.js` M13〜M19 |
| I69 | **旧ハッシュで一致させるのは、新しい鍵を使わず、同じ種目名が2つ以上の種目に無い要求だけ**。それ以外の不一致は 409（設計38） | `karte-training-ext.test.js` T25〜T27b |
| I70 | **3つの表は生きた session の id を通してだけ読む**。k_exercises は karte_tr_exercises を読まない（I60）（設計38） | `karte-training-ext.test.js` T28・T29、`karte-exercises.test.js` E5-7 |
| I71 | **取り込みは健康の言葉を自動でどこにも入れない**（I55）：自動で種目にするのは autoKnown（固定の EXERCISES ＋ 共有の種目の生きた行）と完全一致した名前だけ。この方の最近の種目は候補として押させるだけ（押しても名前の欄に仮に入るだけ）。括弧書きで構造にするのは無理やりの確定語だけ。それ以外はトレーナーが選ぶまで保存しない（設計38）。★種目の下の自由文は「直前の種目の1セット目のメモにする」を選べる（2026-11-08）：宛先は直前の種目か、直前の名前の決定待ちを「種目にした」ときはその種目。前が決まらない・選び直したら宛先を出さない／外す（別の種目へ入れない）。セットが無い・200字を超えるなら種目名を付けて社内メモへ（切らない）。set note は会員に出さない。★設計40（2026-11-09）：自由文に**提案**（そのセットのメモ／種目のメモ／捨てる）を付け、「提案どおりに決める（N件）」→ 全件の原文と行き先を画面内に並べる →「この内容で決める」を押したときだけ決める（開いただけでは dec を変えない・計画は dec の写しで作る）。**健康の言葉（MEMO_HEALTH）・名前らしい印（敬称・回目・初回・体験）を含む文には提案を付けない**（1件ずつ）。行頭の漢字・カタカナ＋敬称の行は提案「捨てる」で、計画には名前の部分を〇〇にして出す。下に数値が続く名前には提案しない。一覧で拾えない健康の文・文中の氏名は、計画に原文で出る（トレーナーが閉じて選び直せる）＝1件ずつ選ぶのと同じ判断として受け入れた（関門①）。★設計41：**新しい規則（R2〜R10）は、行全体に健康の言葉・名前らしい印があれば当てない**（数字も読まない）。既存の G 規則は、同じ行の重さと回数は読み、健康の文だけ提案なしの1件ずつ（設計40 の振る舞いを維持＝新旧で扱いが違う・設計41 改訂3 J）。R3（行の途中の種目名）は一括の計画に入れず、カードで選ぶ。★設計39：AI の下書きも同じ＝autoKnown と完全一致した種目だけ items、セットは全部 addset の決定待ち（根拠の抜き出しを計画とカードに出す）。一致しない名前は sets を持たない name＋その後ろの rule（名前を種目にしたときだけ足せる）。**お客様へ・次回までに・体の状態・確かめられない数字は計画に入れない**（お客様へ・次回までには1件ずつ・体の状態は捨てるだけ）。AI の決定待ちに許す決定は表で決め、表に無い組み合わせは取り込み全体を止める。★**設計49 v2（2026-11-20）**：v2 の応答（draft.v===2）は1件ずつのカードではなく1画面の確認（`aiReview`）で決める。状態は純粋なデータ（セットの `sourceStatus` は応答から1回だけ作り以後変えない・トレーナーの操作は `resolution`＝unresolved／confirmed／edited／excluded）。下書きへ入れるのは**最後のボタン（画面に並んだ採用中の全項目を一括で承認する明示の操作・直上に区分ごとの採用件数）の1回だけ**（既存の commit()）。含めてよいのは match（confirmed・edited）／inferred・nobasis（confirmed・edited）／healthHidden（edited だけ）で、種目名が決まった種目だけ。種目名を選び直したら配下は match も含めて unresolved。**移してよい範囲は画面の定数 `AI_V2_SAVE_SCOPE`（既定 'trial'・不正値も trial）と `scopeAllows` の1か所で決め、表示と reviewBuild が同じ関数を見る**。trial（D8 が決まるまで）は v1 と同じ範囲（match のセット・種目・種目とセットの備考・指導・ヒアリング・お客様の欄）だけで、要約・状態・次回やること・要確認の点・inferred／nobasis／healthHidden の数字は見るだけ（初期値で include を立てない・立てて渡すと投げる）。健康語の行・体の状態は入れる操作が無い。名前の印の行は初期値で外す（押せば入る）。人名・〔人〕では止めない（オーナー判断）。根拠（evidence）は表示だけで下書きに入れない。社内メモ4,000字（設計63・2026-11-26 に 2,000 から）を超えるなら入れない（切らない）。同じ行は重ねない（I100）。★**設計50（2026-11-23・上の v2 の確認の画面を置き換えた）**：1件ずつの入れる／入れない・セットごとの確定（resolution）をやめ、**種目は1種目＝1枚の1行の文字**（「読み取る」の memoSets で読む・`?` を含むかたまりは入れない・読めない書き方があれば押せない）、**ほかは欄ごとの文章**（今日の流れ・状態・次回やること＝full だけ・指導・ヒアリング・種目のメモ＝1行1項目・社内メモへ・空の欄は入れない）。最後のボタン（画面に見えている1行と欄の全部を一括で承認する明示の操作）の1回だけ下書きに書く（commit()・reviewBuild の出力の形は設計49 と同じ）。**推測・根拠なしの数字も1行に入っていれば入る**（設計49 D2 を改めた・CEO 裁定 2026-11-23）＝押す前に下の帯へ「推測 N・根拠なし N を含む」、記録の画面では✓が外れたまま推／！の印。色（出所）は値の並びを LCS で照合し、**どの最長の対応にも入る1組だけ**元の状態を引き継ぐ（それ以外は「直した」で、その種目の最も強い警告〔根拠なし＞推測＞健康〕を src に残す・一致に昇格させない）。種目名を元から変えた種目は全セットを「直した（種目名を変更）」＝`srcRenamed`。一覧に無い種目名は部位を選ぶまで押せない（名前を変えたら選び直し）。「入れない」にするのは純粋な `?` の形（`?`・`N×?`・`×?`・`?×N`・`?×?`）だけで、`?` と一緒に文字を書いた塊は読めない（押せない）。セットの行も健康語を見る。**お客様に見える欄は既定オフのチェック**（reviewBuild も `member.on === true` を見直す）。体のこと（caution）・AI が分からなかった点（unclear）は読むだけ。名前・欄・種目のメモ・（オンのとき）お客様の欄に健康語の行があれば押せない。名前の印の行を初期値で外す扱いはやめた（CEO 裁定）。`AI_SCOPE.full` に next を足した（trial には足さない）。★**設計52（2026-11-23）**：一覧に無い種目名でも止めない（部位は推定を既定・タップで直せる・その他でも止める理由にしない）。記録の画面への regPart は推定か選んだ部位で、名前らしい印（MEMO_PII_WEAK）の名前には付けず、記録の画面でも登録の欄を出さない（共有の一覧への登録は今どおり任意＝I60）。AI の名前が固定の表の**別名に完全一致**したときだけ正式名へ置き換え、元の種目名も正式名にする（S-H5 の明示の例外。別名は「その種目だけを指す語」だけ・広い語は EX_HINTS＝もしかしての候補止まり）。もしかしての置き換えは種目名の変更＝srcRenamed。固定の表（EXERCISE_TABLE・85種目）が autoKnown に入るので「読み取る」で自動で種目になる名前も増える（規則は完全一致のまま） | `liff-karte-ai-review.test.js` T1〜T12・R0・R2・R10・R16、`liff-memo-parse.test.js` P52〜P61・P78〜P89・P98〜P102・P111、`liff-karte-import.test.js` M21・M24・M25・M26、`member-karte.test.js` 6-6、`liff-karte-ai.test.js` L2-3〜L2-9・L3-7・L3-8、`liff-karte-exercise-names.test.js` N1〜N11 |
| I72 | **新しい鍵の受付はサーバーの切替 KARTE_TRAINING_EXT で決める**：厳密に 'on'、または 'allow' で KARTE_TRAINING_EXT_TRAINERS に trainer_id が完全一致のときだけ受け付けて karteSchema 33。それ以外は新しい鍵を含む k_addTraining を何も書かずに 409 TRAINING_EXT_OFF・karteSchema 32。旧形は切替に関わらず保存。replay は切替の判定より先。一覧に氏名を書かない。止める手段に古い Worker への巻き戻しを使わない（設計38） | `karte-training-ext.test.js` T30〜T35、`liff-karte-import.test.js` M23 |
| I73 | **公開リポジトリに実在の人の氏名・電話番号を書かない。** 「〇〇様」は許可リスト（ダミー・架空・トレーナーの姓・一般語）に無ければ落とす。実例は「会員A」、テストは架空の名前（甲野一郎 等）。日付＋時刻＋人で特定できる書き方をしない（決定0164） | `no-real-names.test.js` 1-1・1-2 |
| I74 | **カレンダー同期が patched / published を返したときだけ、同じ実行の後ろで空き枠を押し出す（設計42）**：unchanged・知らない mode・失敗では押し出さない。新しいトリガーを作らない（上限20本）。予約直後は 同期→二重書き→掃除→押し出し の順（速い道を待たせない）。送り終えた実測の当日合計（JST）が30分（目標予算・厳密な上限ではない）に達したら呼ばない。予約直後の実行から5分ごとのトリガーが見えなければ（別のユーザー）止める。記録は固定のコード・時刻・ミリ秒だけ。止まったら日次点検（配線の印・昨日の件数・記録の異常）が鳴る | `calslots-onchange.test.js` ①〜⑥ |
| I75 | **push で外に出る履歴に、個人情報・鍵の形を入れない。** push するコミット1つずつの「足した行」と説明文を、作業ツリーの検査と同じ検出器（`worker/test/pii-detect.mjs`・許可リスト方式）で見て、見つけたら止める。値は出さない。判定できないときも止める。pre-push（`ops/cloud-setup.sh` がつなぐ）が先、PR の検査（`ops/workflows/pii-scan.yml`・検出器は base の版）が後ろの網（決定0167） | `prepush-scan.test.js` 1〜9・`no-real-names.test.js` 0-7〜0-11・1-3〜1-5 |
| I76 | **録音の文字起こしの AI 下書き（設計39・k_aiDraft）**：①明示の操作でだけ送り、送り先は Worker と Anthropic だけ。Origin・ID トークン・iat・役割の鮮度・許可表・共有の範囲・切替 `KARTE_AI_DRAFT`（厳密に on／allow＋`KARTE_AI_DRAFT_TRAINERS`・既定 off）・鍵 `ANTHROPIC_API_KEY`・1日の回数（`karte_ai_usage` を API の前に1文で数え changes===1 だけ成功）が全部通ったときだけ外へ送る。切替・鍵が無ければ 503 AI_NOT_CONFIGURED で送らず数えない。本文は `/karte/ai-draft` だけ128KB・パスと action の組は両方向 （★設計51：⑥の「保存しない」は記録〔D1〕への保存のこと。確認の途中の端末への一時保存は I63 の設計51 の段落の範囲で行い、記録ではない）②（★設計50：「お客様」「お客さん」〔「お」が前に付く形だけ〕は第三者名の式で伏せない。ほかの伏せ方は変えない）送る前に会員の氏名（漢字・かな・カナ）・トレーナーの氏名（漢字・英字）・敬称つきの名前（漢字・カナ・ひらがな）・電話・メールを伏せる（known も）。★トレーナーの読み（かな）は `trainers.kana`（GAS の名簿 trainer_master の1行目の見出しが kana の列・G 以降だけ・かな/長音/中黒/空白で1〜40字だけ＝GAS `_edgeTrainerKana` と Worker `isKanaName` が同じ判定）があるときだけ伏せる。列が無い・空・かな以外のトレーナー（日次点検に未登録の数が出る・切替が開いていれば warn）・敬称なしの第三者名・聞き違えた名前・漢数字の電話は残り得る＝画面の案内に明記し、同意の文面に含める。短い読みは同じ並びを全部伏せる（伏せすぎる向き・数字は消えない）（設計39 関門② 2周目・続き 2026-11-12） ③**文字起こし・伏せた文・Anthropic の生の応答を D1・KV・console・エラー文・応答に残さない**。返すのは検証・再マスクした draft だけ（no-store）。ハンドラは全例外を固定コードに変え、index.js も k_aiDraft の message を出さない。記録（`karte_ai_log`）は回数・時間・文字数・トークン・モデル・結果・版の印だけ（失敗も）。runWrite を通らない＝karte_requests に入らない ④セットは根拠の抜き出しが伏せた文字起こしに在り、重さ（0.1刻み・丸めない）と回数がその中の数値のトークンと完全一致するものだけ（自重は明示語のときだけ）。それ以外は unverified ⑤健康語（画面の MEMO_HEALTH と同じ式）の文は元の場所から消して caution へ（根拠の抜き出しに健康語があるセットは確かめたセットにしない）・移した後20件を超えたら AI_BAD_OUTPUT。画面も ai・aiunv・rule の健康語の文は捨てるだけ ⑥**AI の出力は保存しない**＝取り込みの確認フローでトレーナーが決めたものだけが下書きに入る（I71） ⑦**お客様の同意（録音・AI・国外の事業者・全文を残さない）と Anthropic の契約条件の確認が decisions に記録されるまで allow/on にしない** ⑧**会員ごとの同意（設計44）**：共有の範囲の後・1日の回数の前に `karte_consent_rec` を読み、agreed かつ doc_ver が `CONSENT_VALID_REC` にあるときだけ送る。無い・撤回・古い版は 403 NO_CONSENT、読めなければ 503 AI_UNAVAILABLE（CONSENT）＝どちらも送らない・数えない。この2つは karte_ai_log の CHECK に無い＝access_log（no_consent／error）にだけ残し、日次点検は access_log から noConsent を数える。画面の aiConsent は補助で、関門はサーバーだけ。★**設計49 v2（2026-11-20）**：(1) 使う形式は `KARTE_AI_FORMAT` が厳密に 'v2' **かつ**要求の `client_ai_format` が数値の 2 のときだけ v2（旧画面は v1 を受け取る）。設定は未設定・空＝v1／'v1'・'v2' の厳密一致／それ以外は閉じる（503 FORMAT・送らない・数えない・起動の印 aiDraft も偽）。考える量は `KARTE_AI_EFFORT`（'low'／'medium' の厳密一致・それ以外は low・v2 だけ） (2) v2 は Anthropic からストリーミングで受け、message_stop の後に1回だけ parse・検証（累積512KB・20,000件・1イベント64KB・UTF-8 は stream:true で fatal・イベントの順序の外れ・stop の後のデータは AI_BAD_OUTPUT・error は許可リストの語だけ）。Worker の締切 90秒。SSE のイベント・差分・考えの差分を D1・KV・console・応答に残さない (3) ④を改める（★設計50 2026-11-23 で分類を正した：nobasis は**根拠が見つからないときだけ**・根拠が在れば数字が欠けても inferred で、inferred が返す数字は**見つかった根拠の中に数字として在るもの**だけ〔例外：根拠に繰り返しの言葉があり同じ種目の直前のセットと同じ値〕・根拠は空白と句読点の違いだけ無視して探し、詰めて6字以上・見つかった位置の前後の文〔±40字・。！？改行で止める〕に健康語があれば healthHidden〔同じ根拠が何か所にもあれば全部の位置で見る・健康語の当たり位置と区切りは1回の要求につき1回だけ数え、位置は indexOf で順にたどり二分探索で見る＝3万字×60セットでも CPU の上限に届かない・打ち切って安全側を外さない〕・自重は形の `bodyweight` で返し応答に `bw`＝w が null で bw が偽は重さ不明・inferred の bw は根拠に自重の言葉〔BODYWEIGHT〕があるか繰り返し＋直前のセットが自重のときだけ・unclear の根拠は文字起こしに見つかったときだけ返す〔関門② 2026-11-23〕）：セットは Worker が4つに分ける＝match（今の verifySet が通り basis が said・unsure が空）／inferred（根拠は伏せた文字起こしに在るが数字が根拠に無い等・数字は返す）／nobasis（根拠が無い・数字は範囲内なら返す）／healthHidden（根拠か unsure に健康語・**w/r は null・evidence/unsure は空**） (4) ⑤の対象を全自由文（要約・状態・次回・指導・ヒアリング・要確認の点の文と根拠・種目とセットの備考・unsure・お客様の欄）に広げる。caution は AI 直接20件・移した後30件まで（超えたら AI_BAD_OUTPUT・切らない）。人名で採用は止めない（オーナー判断 2026-11-20）＝伏せるのは②のとおり (5) 記録は**終了処理まで届いた呼び出し**だけ（強制終了は残らない）。基本の記録 karte_ai_log は v1・v2 とも1回1行・12列のまま（v1 の応答の draft にも v を付けない＝未設定なら v1 の応答とログは今と同じ）。v2 のときだけ別表 karte_ai_log_v2 に effort・client_req_id（形が合うときだけ）・状態ごとの数・イベント数・バイト数を1行（best effort・失敗は固定の文だけ・中身なし）。届かなかった数は日次点検の lost＝その日の usage − karte_ai_log の回数を数えた後の結果の行数（**基本の記録だけで数え、2つの表を足さない**）。形式別の内訳は v2＝別表の ok・v1＝基本の ok − v2 | `karte-ai-v2.test.js` V2-1〜V2-32、`karte-ai.test.js` A〜G・M・E3-1〜E3-9・E4-1〜E4-3・E5・C1〜C3・F1〜F6、`liff-karte-ai.test.js` L1〜L3、`karte-ai-kana-health.test.js` K1〜K3（読み）・H（点検の窓口・名前を出さない・読めなければ0件と言わない）・G（日次点検の判定）・M1（反映の順序）、`member-consent.test.js` G1〜G9（⑧）、`liff-karte-ai.test.js` L1-4（画面の補助） |
| I77 | **書き込み（予約・取消・変更）の段ごとの所要時間（設計43 A）は、数と固定の文字だけを Script Properties `LB_WRITE_PERF` の直近60件・8,000バイトのリングに残す**：操作名（固定の9つ）・成否・コード（許可リスト `LB_WP_CODES` に完全一致・外は OTHER・例外は THROW）・版・最後の印・段の ms。氏名・電話・LINE ID・予約ID・例外の文・応答の message を持たない。記録の失敗で予約の結果を変えない。認証と振り分けの例外は記録してから同じ例外を投げ直す（edgeAfterWrite の中の例外は今までどおり握りつぶす）。ロックを取らない＝標本（全数は booking_metrics）。読むのは作業依頼 `remaining {writePerf:true}`（op を足さない）。★段は後ろに足すだけ（古い行の位置を変えない）：2026-11-18 に変更の `preTrainer`（トレーナー名簿）・`preLedger`（台帳）・`preType`（契約種別）・`remainText`（トレーナー宛の文。芯の `_lbBuildHome` は `remain`）を足して19個。反映の前の並び（15・13・11個）も行の長さで読む | `write-perf.test.js` ①〜⑥、`gas-1118.test.js` ②・⑤ |
| I78 | **書き込みの後、Worker が空き枠を答えてよいのは、`slots_cache` の payload の `readStartAt`（その写しがカレンダーを読み始めた時刻・GAS の時計・数値型の整数だけ）≧ 画面が送った `slotsAfter`（GAS の `edgeAfterWrite` 入口の時刻）＋2秒 のときだけ（設計43 B）**。答えたら `slotsAfterOk` に同じ値を返し、画面は一致を確かめてから使う。`readStartAt` は作りたての枠を送る回（`pushToEdgeSlots` が自分で作り直せた回）だけ載る。①（カレンダーから計算）・写しが古い・連続ルールで答えない回も答えない。答えた／答えない理由は `remain_source_daily` の entry `slots_after` に数え、日次点検は残数の出どころと混ぜない。画面が残数・予約一覧を Worker に戻すのは、`edgeSyncedExceptSlots`（`EDGE_SLOTS_ONLY_LAG` の操作で、写しと予約一覧を送れて通し番号を積めた）と正しい `edgeWriteAt` が来て、ほかの書き込みが途中でないときだけ。スイッチ `WL_DEFAULT_ON`（既定 false・`?wl=1`） | `write-latency.test.js` ①〜④・`liff-write-latency.test.js` 1〜3 |
| I79 | **写しが書き込みの印を含んでいなければ Worker は答えない（設計45）**：会員が「閉じている」＝ `dirty_seq > 0` かつ（covers が NULL か `dirty_seq > covers`）。★NULL は閉じる（migration 0034 は初期化しない＝番号つきの押し出しが成功した会員から開く）。home の covers で閉じた会員の残数（D1 から作った値も写しも・振替権も）を `readHome` が null にする（写しを読む前と、値を全部読んだ後の2回。読めなければ閉じる）。resv の covers で閉じた会員の予約から作った値（会員の予約一覧・会員の boot・顧客詳細）は FALLBACK、トレーナー／オーナーの一覧と boot の今後の件数は**誰か1人でも**閉じていれば FALLBACK、カルテの概要は `nextUnknownOk` の要求にだけ `nextReservationUnknown`（印の無い古い画面は概要ごと 503 RESV_SYNCING）、一覧の `noNextBooking` は `'unknown'`。covers は写しの行と**同じ batch** で**置き換える（MAX にしない）**・dirty の文の後ろに積む。番号は写しを作るために台帳を読む**前**に読んだ全体の通し番号（GAS `_edgeCoversSeqNow`）。予約一覧は一部の送信が customerId、全体の送信が coveredCustomers（final の batch・行1件以上・2,000件まで）。印だけの送信（`rows:[]`＋`dirtySeq`）は covers を触らない。`remain-from-d1.js` の件数は I31 が先に守るので門を足さない。答えなかった回は `remain_source_daily` の entry `covers`、閉じている数と最長は `/quota/status` の `writeCovers`（会員IDなし・退会を除く）→ 日次点検（10分 warn・60分 high・移行の残り warn）。★GAS は写しの送信を応答の後ろへ回せる（スイッチ `LB_EDGE_DEFER`・既定オフ・既にある一回限りトリガー `_lbCalSyncAfterWrite` の先頭と5分ごとの `lbCalSyncTick`・新しいトリガー0本・どれか1つでもできなければ今の経路） | `write-covers.test.js` ①〜⑥、`ingest-mark-only.test.js` ①〜④（印だけの送信は表の全行を読まない・印は立つ・covers を触らない）、`gas-edge-defer.test.js` ①〜⑧、`karte.test.js` 11-1〜11-6、`liff-karte.test.js` 11-9・11-10、`read-on.test.js` ①-3〜①-3c |
| I80 | **後ろへ回した LINE 通知は、二重に送らず黙って落とさない（設計45b）**：スイッチ `LB_NOTIFY_DEFER`（既定オフ・`LB_EDGE_DEFER` とは別）。対象は `handleLineGet` の予約・代行予約・振替予約（`booking_customer`・`booking_trainer`）と取消・オーナーの無料取消（会員宛・契約上の担当宛の `cancel_*`）。その枠のトレーナー・変更・まとめて予約・トリガーからの通知は今のまま（★設計100：その枠のトレーナー宛はスイッチ `LB_CXL_SLOT_DEFER`（既定オフ・オーナーの判断）がオンで保留できるときだけ保留、保留できなければ今どおり直接）。文面は今と同じ場所・順序で応答の前に作る（残数は `_lbTrainerRemainText`＝書き込みの時点で固定）＝送る側は待ちの `text` をそのまま `_lbPush` へ。待ち `LB_NOTIFY_PENDING` へは edgeAfterWrite（一回限りトリガー）の**前**に入れ、トリガーを作れなければ自分の項目（取り分けられていないもの）だけ待ちから取り出して今の `_lbPush`（取り出せなければ待ちに残り受け皿が送る）、入れられなければメモリの保留を今の `_lbPush`、振り分けの例外でも投げ直す前に送る。項目は取り分け（ScriptLock の中で `li`/`lu`・5分）をした1つの実行だけが送り、試みたら1通ごとに消す（失敗は `_lbPush` → `_lbNqOnFail` が `notify_retry` に1回）。送る直前に「送る試みの印」`a=1` を立て（立てられなければその回は送らない）、期限切れの取り分けは印があれば送らず `notify_retry` の alert（送ったか分からない）・印が無ければ普通の項目に戻す（送っていないと確定）、30分超は pending（I17 が送る前に台帳を確かめる）。引き渡しの行 id は `'D'+待ちのid`・末尾200行に同じ id があれば追記しない。取消・変更が成立した後（ロックの外）、その予約の `booking_*` は待ちから捨てる（I17 と同じ）。取り分け中だけはロックを持たずに最大2秒（受付12秒の予算の内）待ち、消えなければ `flushTimeout`。数は `LB_NOTIFY_DEFER_COUNT`（held・inline_*・sent*・sendFail・leaseLost・handover・staleDropped・flushTimeout・maxAgeMs・sendMs・lockMsMax）→ 日次点検（壊れた待ち high・10分超の待ち warn はスイッチに関係なく）・作業依頼 `remaining {writePerf:true}`。段 `notifyCalc`・`notifyQ` | `gas-notify-defer.test.js` ①〜⑦、`gas-cancel-reason.test.js`、`write-perf.test.js` ④-10〜④-12、`gas-cancel-fast.test.js` S1〜S4 |
| I81 | **書き込みのロック待ちの時間切れは BUSY で返し、何も書かない（設計47）**：対象10関数（`verifyMembership`・`selfRegister`・`mergeMemberLink`・`_lbReserveCoreImpl`・`addOfflineMember`・`cancelReservationLine`・`undoSameDayCancel`・`changeReservationLine`・`_lbAddRecurPattern`・`deleteRecurringPattern`）は ScriptLock を共通関数 `_lbTakeWriteLock(op)` で取る（既に持っていれば取り直さない＝変更から呼ばれる予約の芯・自分で取ったときだけ放す）。**自分で取ったときだけ放す（10関数とも `if (_wl.owned)`／芯は `_lbOwnedLock`）**。`tryLock(10000)` の例外は BUSY にせず投げ直す（数は `err`）。`tryLock(10000)` が偽のときだけ `{success:false, code:'BUSY', message:'ただいま混み合っています…（まだ何も変更されていません）'}`（保守関数はその関数の形）。ロックの前に台帳・名簿へ書かない。**ロックを取った後の例外は BUSY にしない**（今のまま投げ直す）。ScriptLock の `waitLock` は許可リスト（`closeAllocationMonth`・web 体験予約 `makeReservation`）だけ＝増えたら構文の検査が落ちる。数は `LB_WRITE_LOCK_COUNT`（日ごと・op の許可リスト・n／busy／waitMax・直近3日・UTF-8 8,000バイト以下）に、要求のすべての出口（`handleLineGet` の末尾と例外の catch・`doPost`・`liffApi` の finally・保守関数の finally）で**ロックを持たずに1回だけ**書く（下限）。記録の関数の引数は固定の文字と数・真偽値だけ（構文の検査）。記録の失敗で結果を変えない。画面は `busy_retry`（4言語）を、会員の取消（新旧の経路）・トレーナーの取消・オーナーの無料取消・当日取消の戻し・固定枠の追加/削除で出す（確定と自己登録は `res.message`）。日次点検「対象10操作のロック競合」。★固定枠の自動予約（`autoBookRecurringPatterns`・外側でロックを持たない）は BUSY なら3秒・6秒・10秒の間隔で最大3回取り直し（sleep はロックの外・走り始めから4分を過ぎたら取り直さず残りの会員を保留）、それでも BUSY の会員は**保留**＝冪等マーク（LAST_MONTH）を付けない・お知らせを送らない（BUSY を skipped に載せない）・件数（`LB_AUTOBOOK_RESULT_*`）に足さない・新しく取れた分は写しへ積む。保留の人数を `LB_AUTOBOOK_HELD`（対象月ごと `{n, at}`・会員IDなし）に書き、保留0で終わったらその対象月の値を消す。日次点検は**記録の対象月**で warn（月をまたいでも消えない）。取り直しは人が GAS エディタで再実行し、本人の予約の見分け（mine）で取れていた枠を二重に取らない。トリガーは作らない。強制終了・開始失敗・手動との重なりの取りこぼしは既存の問題で範囲外（設計47 §7-4） | `gas-write-lock.test.js` ①②③⑤⑨⑫・D-1〜D-8、`gas-lock-syntax.test.js` ④⑪⑩、`liff-busy.test.js` 1〜5、`write-perf.test.js` ⑤-1〜⑤-5、`gas-autobook-busy.test.js` ①〜⑥、`gas-write-lock.test.js` ⑬⑭、`gas-lock-syntax.test.js` ④-5 |
| I81-2 | **固定枠の自動予約は25日0時台（月次トリガー1本）・予備は25日6〜7時台の refreshPaceBoard の回（冪等の印 LAST_MONTH の無い会員だけ）・同時に2本走らない（LB_AUTOBOOK_RUNNING・7分）。お知らせは8時より前に送らない**：冪等の印を付けた会員の分を Script Property `LB_ABNQ_<yyyyMM>_<顧客ID>`（顧客ID・対象月・開始時刻・理由の符号・時刻・回数だけ。氏名・LINE の ID・文面を持たない）にため、8時台の checkLineQuota の回（と8時より後の再実行の最後）が取り出してから送る。時間切れは残す・例外は残して翌日（3回で dead に数える）・ためられなければ送らずに数える。日次点検が12時間より古いもの・fail・dead を warn（設計118） | `gas-autobook-midnight.test.js` ①〜⑧、`trigger-safety.test.js` ③ |
| I81-3 | **固定枠の自動予約は同じ月に何回走っても、会員への文・集計・結果（LB_AUTOBOOK_RESULT）は1回分**（設計122・2026-12-25 本番で0時／6時／7時の3回全員をやり直し、会員の文に同じ日時が3回並んだ）：冪等の印 last_booked_month は Date でも文字でも同じ月なら一致（`_lbRecurMonthKeyOf`）・書くときは書式を文字 `@` にしてから。予備は refreshPaceBoard が**トリガーのイベント（triggerUid）で呼ばれたときだけ**（7時の日次点検は引数なしで呼ぶ＝走らない）。ためるお知らせは会員×月で日時ごとに1つ（ためる時と送る時の両方）。結果は会員の有効な固定枠を全部処理した回なら置き換え・一部なら足す（ラベル p は曜日×時刻で重ねない）。結果の鍵は前の月と対象月だけ残す | `gas-autobook-midnight.test.js` ⑨、`gas-autobook-cleanup.test.js` ③ |
| I82 | **押し出し（`_edgeLocked`）は ScriptLock を所有権方式で持ち、書き込みと同じロックで排他する（設計47）**：共通の ScriptLock は押し出し同士の後着の巻き戻しだけでなく「書きかけの名簿・固定枠を写さない」守りでもある（`verifyMembership` は名簿の同じ行を複数セルに分けて書き、押し出しは同じロックの中で customers を読む）＝**押し出しのロックを書き込みと別にしない**（リース・UserLock へ移さない・関門① 設計47 第1周）。呼び出し元が既に持っていれば（作業依頼 `pushAll`）取り直さず放さない。自分で取ったときだけ放す（GAS のロックの入れ子の数え方に頼らない）。握った時間は内側の finally でメモリに確定 → 放す → **放した後に** `LB_EDGE_PUSH_COUNT`（kind＝slots／all／home／fullSync／OTHER・n／thrown／skip／holdMax／holdSum／over10Sum／waitMax）へ best-effort → 元の戻り値／元の例外。入れ子の回は溜めて、作業依頼は `edgeJobPoll` がロックを放した直後に `jobHold` と一緒に1回だけ書く（`job_`＝作業依頼の実行中の印 `_EJ_IN_RUN`・解除は専用の外側の finally／印の無い入れ子は `nested_`）。残数の押し出しは label `home`。日次点検：10秒超の窓の秒数・例外・6分に近い・想定外の入れ子・昨日の記録が無い | `gas-push-count.test.js` ⑦⑧⑨⑫⑭⑮、`gas-lock-syntax.test.js` ⑪、`shadow-sweep.test.js` 2-20 |
| I-CS1 | **押し出しの「読み→送り」は必ず1回の途切れない ScriptLock の保持の中で閉じる（設計100・I82 の精密化）**：スイッチ `LB_PUSH_YIELD`（既定オフ）がオンで `_edgeLocked` が自分で取ったときだけ、段と段の間（`_edgeYield`・1.5秒）と残数の計算（`_edgeUnlockedRun`）の間で放す。入れ子（作業依頼 `pushAll`）・オフは今と同じ。取り直せなければ残りの段・残数の送信をしない（放さない・`yieldLost`）。名簿は放した後、使う段の保持の中で読み直す。計算入力と支払いの写しは同じ保持。残数は①保持の中で `_cv`→世代 `EDGE_HOME_GEN`→4枚（台帳・名簿・振替権・棚卸し）をキャッシュへ＋契約を `_LB_CONTRACT_PRELOAD` へ ②保持の外で計算（キャッシュに無い読み・本物への素通しは `_edgeLockedRead` でその読みの間だけロック）③取り直して `EDGE_HOME_SENT_GEN > 世代` なら送らない・4枚を読み直して会員ごとに比べ、変わった会員の行は送らない（I79 の印に頼らない）・契約を読み直して1行でも変わればこの回は送らない（契約が読めなければ計算もしない）・送ったら `EDGE_HOME_SENT_GEN`。世代はオフでも進む。記録 `LB_EDGE_PUSH_COUNT` の holdMax は途切れない保持の最長・runMax・yields・yieldLost・homeMiss・homeStale・homeRaced・homeContract・`step_<段>`。ロックを失った後は次の段を走らせない。本体の開始から4分半（`RUN_STOP_MS`）を過ぎたら放さずに止める（`runStop`）・取り直しの待ちもそこまで | `gas-push-yield.test.js` Y1〜Y13 |
| I-EL1 | **写しの押し出し（all・fullSync は55秒・home は25秒）は、5秒で取れなければ同じ実行の中でもう1回だけ待つ（設計112）**。トリガーは作らない（ふだん18本・19本で警報・上限20）。入れ子（作業依頼の中）は取らない・待たない。slots は今の90秒のまま。2回目の tryLock の例外は見送りに数える（1回目は今のまま投げる）。取り直しは `LB_EDGE_PUSH_COUNT` の `retry`・`retryGot`。設計100 の打ち切り（`RUN_STOP_MS`）は待ち始めから数える | `gas-edge-lock-retry.test.js` R1・R2・R5・R6 |
| I-EL2 | **写しが古くなったら必ず誰かが気づく（設計112・2026-12-21 の障害）**：役割の写し（trainers と customers の段が両方とも例外なく送れた時刻）を `LB_EDGE_ROLES_AT` に、写しを書く実行が ScriptLock を持っている間に新しいときだけ書く（設計47「記録はロックの外」の例外＝単調さのため・設計100 でロックを失った回は書かない）。15分ごとの light の押し出しの直後に `lbEdgeRolesWatch` が、25分より古ければオーナーへ既存のメール（`_lbAlertEmail`＋`GmailApp`）で固定の文を1通（1つの古い状態に1通＝`LB_EDGE_ROLES_MAIL`・1日3通まで・`LB_EDGE_STALE_MAIL='0'` で止める・記録が無ければ送らない）。日次点検は `push_lock_skip`（昨日の見送り）・`push_roles_stale`（30分超・high）・`push_roles_never`・`light_run_long`（light の全体が5分超）。★light のトリガーそのものが消えたときは鳴らない＝`trigger_missing` と保全部隊の `beat_old` に任せる。★新しい key は `LB_TRIAGE` に無い＝B・保全部隊には `?` で届く | `gas-edge-lock-retry.test.js` R3・R4・R7・E |
| I-EL3 | **書き込みが ScriptLock を持った長さは op ごとに数える（設計112）**：`_lbTakeWriteLock` が自分で取ったときだけロックを包み（`_lbWlHoldWrap`）、`releaseLock` で取ってから放すまでを `_LB_LOCK_TALLY[op]` の holdMax／holdSum／over10Sum にメモリで足す（I/O なし）。S3 の `_lbResvGate` はその op の保持に入る。入れ子（変更から呼ばれる芯）は包まない＝外側の op。書くのは要求の出口の `_lbWlFlush`（放した後）・拾い役（pickup）だけ放した直後に書く。ほかの出口の無い経路は下限（未確認）。日次点検 `write_lock_hold_long`（10秒超） | `gas-edge-lock-retry.test.js` R8・R7-8、`gas-write-lock.test.js` ②-4・⑫-3 |
| I-EL4 | **計算入力の段は短い保持3つに分け、契約は1回だけ読む（設計116・12/22 step_calc の最長125秒の再発防止）**：計算入力は「予約（calcReservations）」「棚卸し（opening）」「契約（calcContracts・calcMeta）＋支払いの写し」の3つの段。各段の読み→送りは1回の途切れない保持（I-CS1）で、`LB_PUSH_YIELD` がオンのとき段の間で放す（オフは今と同じ1回の保持）。契約は契約の段の頭で `_lbContractPreloadRead` を1回（`_edgeWithContractPreload` が `_LB_CONTRACT_PRELOAD` を立て、出たら元の値に戻す）・読めなければ今の経路（会員ごと）。★送りはロックの外へ出さない：`/quota/rebuild`（会員ごとの作り直し）が同じ表をロックの中で書き、ingest の STALE_BATCH は final の後しか効かない＝ロックの外で送ると古い読みが新しい入力を上書きしうる。★古い読みを後から送らない＝各段は自分の保持の中で読んだものだけを送る（段をまたいで読みを持ち越さない・名簿は段の保持の中で読み直す）。支払いの写しは3つの段がすべて送れた回だけ（契約の段と同じ保持・同じ batchId）。段ごとの最長は `step_calc_resv`・`step_calc_open`・`step_calc` | `gas-calc-split.test.js` S1〜S6、`gas-push-yield.test.js` Y2・Y8・Y10 |
| I-ES1 | **空き枠の写しの結果は種類ごとに数える（設計112b・2026-12-21 夜 18:13〜20:55 の障害）**：`pushToEdgeSlots` の結果を `LB_EDGE_PUSH_COUNT[日].slotsOut` に、送れた `sent`・新しい世代を既に送った `sStale`・いつの枠か分からない `sUnknown`・記録できない `sRecFail`・失敗 `sErr`（本体の例外を含む）・作り直しの例外 `buildFail`・10分の回 `tick`・終わらなかった10分の回 `unfinished`・最長 `buildMax`/`runMax`（ロック見送りは既存の `slots.skip`）。10分の回＝第1引数が `triggerUid` を持つイベント（pushToEdgeSlots を呼ぶトリガーは10分の1本だけ＝別のトリガーから呼ぶ日には意味が変わる）。強制終了は `LB_SLOTS_TICK_OPEN`（自分の開始時刻・自分の値のときだけ消す）が次の回に残っていることで数える。最後の結果は `LB_SLOTS_LAST_OUT`（固定の名前と数）。書くのは ScriptLock を持っていないときだけ（持っていれば外側が書く）。日次点検 `slots_push_fail`（3回以上 warn）・`slots_tick_low`（前の日の記録があるとき120回未満）・`slots_push_stale`（25分超・high・元栓が開いているとき）。`slotsOut` は保持の集計に入れない | `gas-edge-slots-watch.test.js` S1〜S4・S6 |
| I-ES2 | **空き枠の写しが古くなったら必ず誰かが気づく（設計112b）**：`LB_SLOTS_PUSHED_AT`（送れた回だけ）が25分（画面の線 `CACHE_STALE_MS` 20分＋1回の見送り＝2回続けて届かない）より古ければ、15分ごとの light の `lbEdgeRolesWatch` の直後に `lbEdgeSlotsWatch` がオーナーへ既存のメールで固定の文を1通（1つの古い状態に1通＝`LB_EDGE_SLOTS_MAIL`・1日3通・**役割の写しとは別の通数**・共通のスイッチ `LB_EDGE_STALE_MAIL='0'`・元栓が閉じていれば送らない・記録が無ければ送らない・失敗は次の回に）。light が重なると2通になりうる（原則1通） | `gas-edge-slots-watch.test.js` S5・E |
| I83 | **write-shadow（設計54 S1a）は GAS の答えと副作用を変えない**：6列目の有無で `_lbReserveCore` の返り値・カレンダー・台帳・通知の呼び出しが同じ。6列目が作れなければ今と同じ5列の行。**顧客の要求の中で新しいロック・Script Property の読み書きをしない**（材料は既にある outcome の appendRow に相乗り）。`_lbLogOutcome` の appendRow が落ちたら失敗の数だけ別の try で残し、元の例外をそのまま投げ直す。送る段は一回限りトリガー・5分ごとの同期の最後で、経過4分／3分以上なら何もしない。新しいトリガーを作らない。送る段の排他は UserLock、**ScriptLock は LB_WS_STAT とカーソルの「読み直し→合成→書き込み」の数ミリ秒だけ（tryLock 500ms・取れなければ差分を捨てて LB_WS_STAT_MISS に数える）**＝顧客の書き込みのロック（I81 の10秒待ち）を待たせるのはその数ミリ秒だけ。合成は 数は足す・時刻は大きい方・掃き出しは立てるを優先・カーソルは前進のみ | `gas-write-shadow.test.js` ①④⑥⑦・④-l・④-s |
| I84 | **比べた記録（D1 の4つの表）に顧客ID・予約ID・予定ID・氏名・予定名を残さない**（列が無い・status と作業依頼は件数と分布だけ）。`booking_metrics` の6列目は許可した鍵だけ・氏名・LINE の ID・予定名なし・1,000文字以内。顧客IDは送れたら・2時間を超えたら消す（`stale:1` の印を残してからカーソルを進める・前後の照合で確かめられなければ進めない） | `write-shadow.test.js` ④⑧・`gas-write-shadow.test.js` ③④-d④-k |
| I85 | **Worker の判定は既存の単一ソース（`allocate.js` の `_lbBookability`・`calread.js` の `readCalendar`＝FRESH_MS 7分・`fresh.js`／`sync-version.js` の `isFresh`・`readCalcInputStatus`）を呼ぶだけ**で書き写さない。自分の予約は予約ID・予定IDで外す（同じ時刻の1件を外す推定はしない）。判定できない（u_*）・範囲外（x_*）・新しくない（w_stale）は一致にも食い違いにも数えない。GAS の段の語（`LB_WS.AT`）と Worker の語（`WS_GAS_AT`）は同じ集合 | `write-shadow.test.js` ①②③⑥⑨ |
| I86 | **翌月の空き枠の見張り（設計57）は25日以降だけ、顧客へ出す枠と同じ計算で数え、判定できないときは0日と言わない**：①24日まで（`_lbBookingHorizonEnd` が今月末）はカレンダーを読まない ②日次点検の中で `buildAvailableSlots`（書き込みなし）を翌月だけ（いま＝翌月1日の3時間前）で呼び、顧客向け（`hidden` でない）トレーナーの枠のある日が0日なら `next_month_slots_none`（出勤の日数は同じ呼び出しの読み `LB_SLOTS_READ_LOCAL` から記号ごとに）③1日でもあれば出さない（`next_month_open` は記録だけ）④顧客向けトレーナーのカレンダーが1本でも読めない（読んだ記録が無いも同じ）・日次点検の経過が3分以上（カレンダーの読みは途中で止められない＝6分まで3分の余裕を残す）→ `next_month_slots_unknown`。かかった秒数を詳細に残す ⑤点検が落ちたら `next_month_check_fail`・段に印を付けない ⑥出すのは日数とトレーナーの記号だけ ⑦★公開シートを読まない（書き直しの途中が見えるため・関門② 再審）。新しいトリガー・op・Property を足さない | `next-month-open.test.js` ①〜⑦ |
| I87 | **k_editTraining（設計58）は置き換え**：1つの batch で「新しい session を作る（顧客・作者・作成時刻は古い行から写す＝要求から取らない）＋子の行（k_addTraining と同じ `trainingRows`・最後に trShape）＋古い session を論理削除＋生きた「お客様へ」の枚を新しい session に付け替える（日付も合わせる）」。customerId・member は受け取らない（400 SHAPE）。見張り：生きている・作者本人かオーナー・rev・文6の直後（新しい session が無ければ戻す）・文9の直後（古い session が消えていなければ戻す）・枚が生きた session（同じ顧客・同じ日付）を指すか。前の版は論理削除した行として子の表ごと残し、karte_revisions には中身を入れない（`{replaced_by, session_date}`・reason='edit'） | `karte-training-edit.test.js` E4〜E7・E10〜E16・E21・E32 |
| I88 | **直す画面は今日の下書き（karte_tr_draft_v1）を読まない・書かない・消さない**：直す下書きは別の鍵 `karte_tr_edit_v1:<tid>:<cid>`（24時間・purgeTrDrafts が消す）。送るのは k_editTraining だけ（中身は sessionId・rev・sessionDate・items）。写す・取り込み・AI・社内メモ・お客様に見える欄・休憩タイマーは出さない。ログインの取り直し・種目の登録の退避は `kind:'trainingEdit'`＋sid（直す画面に戻る）。2つの画面：持ち主 formId＋世代 ver・送り直しの画面は持ち主を取らない・書くのは edStore だけ（同じ document へも通知）・結果の処理は保存中の pending.reqId で決める・ほかの画面では成功と言い切らない・購読は dispose で外す | `liff-karte-training-edit.test.js` L20・L24・L25・L27〜L31 |
| I89 | **直す画面は記録済みのセットをそのまま開く（設計78 で ✓ はやめた）**。送るものが0なら送らない（［削除］の案内）・変更が無ければ送らない（2026-11-25：送らずに直す下書きだけ消して「更新しました（変更はありませんでした）」で閉じる。送り直し待ちがあれば閉じずに止める）。写しで値を落とさない（セットのメモ・補助・無理やり・ドロップ・実施のみ・同名の2種目・自重）・印の無い鍵（null・false・[]）は作らない | `liff-karte-training-edit.test.js` L20〜L23 |
| I90 | **k_editTraining は isKarteWrite に当たる名前（edit）**＝Origin・iat の守り。切替 `KARTE_TRAINING_EDIT`（既定 off・厳密に on／allow＋`KARTE_TRAINING_EDIT_TRAINERS`）が偽なら replay の後・回数の前に何も書かずに 409 TRAINING_EDIT_OFF（runWrite の editGate）。画面は k_training の `trainingEdit` が真のときだけ［編集］を出す（作者本人かオーナー・新しい鍵を値で使う回は 33 のときだけ） | `karte-training-edit.test.js` E1・E2・E17、`liff-karte-training-edit.test.js` L26 |
| I91 | **会員の素の予約は、担当がいてトレーナー一覧に居れば担当の週の表へ直行（トレーナー選びを出さない・設計59）**。担当なし・一覧に居ない会員は今までどおり全員。代行・トレーナーの変更（`proxyMode`・`_fromTrainerAdmin`）は直行しない。比較は `String()` どうし。週の表への入口ごとに `state._weekFrom`（lock/list/change/transfer/admin）を書き、会員の戻るは list→トレーナー選び・change→手元の予約の一覧（再通信しない）・それ以外→ホーム（`s-trainer` を描かずに出さない）。公式LINEの案内文（`lock_note`・4言語）と［公式LINEで相談する］（LINE の中は `liff.closeWindow()`・外や閉じられないときは `https://lin.ee/U8oLJPT`）は会員の素の予約（lock/list）にいつも、会員の変更・振替には表示中の週に押せる枠が0のときだけ。枠が0の週は表の上に枠つきで「この週はご予約いただける枠がありません。」と出す（担当の休職・空きなし・古い担当で詰ませない）。代行・トレーナーの変更には出さない。★画面だけの段：会員が API を直接叩けば担当以外も取れる（サーバーの強制は次の段） | `liff-trainer-lock.test.js` 1-1〜11-9、`liff-member.test.js` 2-1〜2-3 |
| I92 | **代行のトレーナー選びの「担当」は、代行する顧客の担当だけ（設計60）**：Worker `compatTrainerReservations` の顧客に `defaultTrainerId`（customers.default_trainer_id＝E列の写し）を、顧客の写しが新しいときだけ載せる（古い・記録なし＝鍵ごと無し）。画面は代行専用の `state.proxyDefaultTrainerId` に入れ、`state.defaultTrainerId`（会員本人・I91 の直行）を触らない・前の顧客の値を引き継がない。鍵が無い・空・一覧に居ない → 印なし。予約の trainerId から推定しない | `liff-proxy-trainer.test.js` 1-1〜4-3、`proxy-default-trainer.test.js` 1-1〜2-2 |
| I93 | **トレーナーの記録（`k_training`）と指導の履歴（`k_notes`）の詳しい一覧は直近3か月（設計62 段1）**：境界＝JST の暦月で今月を含む3か月の最初の日（`windowStart`・11/26 なら 9/1）。**Worker の時計だけで、要求の冒頭で1回だけ**求め、その要求の行・`older`・応答の `boundary`・カーソルの発行と検証に同じ値を使う（画面は応答の値だけ・端末の時計を使わない）。要求の形は窓口ごとの形の鍵の集合で決める：k_training＝{cursor, older, before, sessionId}／k_notes＝{cursor, older, before}（★段2：k_notes に `month`＝境界の月より前の1か月・M の系列のカーソル `M|<月>|<日付>|<作成時刻>|<id>`＝境界を持たず月の上下限を全ページで守る・月替わりの 409 の対象外）。2つ以上・集合の外・`older` が `true` 以外・型違いは 400、空文字は「無い」。初回（形の鍵なし）は境界以後（上限100）＋`boundary`・`older`（境界より前に生きた行があるか・読めなければ null）。`older:true` は境界より前の20件。カーソルは R（`R|境界|日付|作成時刻|id`・境界以後だけ・境界より前へ進まない）と O（`O|…`・境界より前だけ）。並びは日付・作成時刻・id の降順で全部一意（同じ日・同じ作成時刻がページの境にまたがっても飛ばない）。カーソルの境界が今の境界と違えば 409 BOUNDARY_MOVED（画面は初回から読み直す）。3要素の古い形・形の違いは 400。`before` は前回の読み足し専用（`nextCursor` を返さない） | `karte-past-paging.test.js` P1・P2・P3・P10・P16a・P16b・B7〜B10、`liff-karte-past-paging.test.js` L4a〜L4d・L7 |
| I94 | **全期間の自己ベスト・推移・日付は別の窓口 `k_trainingAll`（形の鍵を受けない・共有の範囲）でサーバーが生きた記録から作る（設計62 段1・関門② で k_training の初回から分けた＝集計が重くて要求ごと打ち切られても一覧は巻き込まれない。画面は一覧を描いた後に呼ぶ）**：`bestAll`（`bestAllQuery`・上限200＋1 で truncated）・`seriesAll`（session を新しい順に LIMIT 1001 で選び、打ち切りは日の境＝1000件目と同じ日がその外にもあればその日を丸ごと外す・`seriesFrom`・★設計90（2026-12-07）：セットは DISTINCT を付けずに読む＝同じ重さ×回数のセットを潰さない。各点は `{d, exercise, e1rm, w, r, vol}`＝e1rm はその日の最大（13回以上は null・null の日も点を返す）・w/r は重さ最大→回数最大のセット・vol は Σ重さ×回数）・`doneAll`（数字の無い種目の日 `[{d, exercise}]`・範囲は seriesFrom 以後・`agg.done`）・`allDates`（`[{d, n}]`・LIMIT 2001）。**集計ごとに `agg` の状態（ok／truncated／unavailable）を返し、失敗した値は null（空配列にしない）**・集計の要求が失敗しても、先に読んだ詳しい一覧は残る（別の要求）。画面は使えない（鍵なし・null・unavailable）ときだけ読んだ回の中で計算し「直近◯回の中」と書く（全期間と言わない）。truncated は「〇月〇日から」 | `karte-past-paging.test.js` P4・P5・P11・P12・P13・P17・P18、`liff-karte-past-paging.test.js` L1〜L3 |
| I95 | **［編集］を押すたび・直す画面の復元のたびに、その1件を `k_training` の `sessionId` で読み直してから開く（設計62 段1）**：応答は `extra`・`trace` だけ（一覧・集計は返さない）。置き換わっていれば `karte_revisions`（table_name='karte_tr_sessions'・row_id・reason='edit'）の `replaced_by` を5段までたどり、各段で同じ会員・中間は論理削除済み・id の形を確かめ、最後の1つだけが生きている。最初の id がその会員の session でない・edit の控えが無いまま消えている＝`deleted`／他の会員を指す・循環・自分を指す・6段・形の違い＝`broken`（`extra:null`・他の会員の中身を返さない）。画面は extra（置き換わっていれば「ほかで直された新しい版を開きました」・直しかけは捨てる。送り直し待ちがあれば古い id のまま今の流れ）→ deleted「もうありません」→ broken「新しい版を確かめられませんでした」→ それ以外（失敗・鍵なし）「読めませんでした」の順だけで出し分ける | `karte-past-paging.test.js` P14・P16a、`liff-karte-past-paging.test.js` L5、`liff-karte-training-edit.test.js` |
| I96 | **過去のまとめは `karte_history_digest`（設計62 段2・migration 0037・CREATE IF NOT EXISTS だけ）＝期間のブロック（会員に複数・期間の重なりは止めない）。表示の層で原本（日ごとの記録・社内メモ）を置き換えない**：書くのは `k_saveHistory` だけ（isKarteWrite・runWrite＝clientReqId 必須・同じ番号で違う中身は 409）。作るのは digestId なし・rev 0 だけ→表は rev 1／直す・消す（本文が空）・戻すは digestId の行がその会員のもので今の rev と一致するときだけ rev+1（消した行を消し直すのは 404）。期間は実在の月・from ≤ to・to は今月（JST）以前・本文1〜4,000字（表の CHECK と二重）。控えは karte_revisions（row_id＝digest_id・直前の期間・本文・origin・deleted_at・rev）。読むのは `k_notes` の初回だけ：`history`（生きた行・period_to の新しい順・60＋truncated）と `pendingMonths`（境界の月より前で生きた指導メモがあり生きたブロックに覆われない月・36＋truncated）。集計ごとに `agg.history`／`agg.pending`、失敗は null（空配列にしない）。会員の応答・k_summary に出さない。月ごとの1行 `monthsAll`（k_trainingAll・境界より前の月・保存しない・36＋truncated・回数／主な種目＝出た回の数→名前の3つ／最高＝本セットで無理やりでない行の重さ→回数→早い日→session_id・失敗は null） | `karte-history.test.js` H1〜H6・M1〜M3、`liff-karte-history.test.js` HU1〜HU4、`karte-past-paging.test.js` P2/B12 |
| I97 | **`k_importDay`（設計62 段3）＝1日分（トレーニング・その日の社内メモ・体の注意）を1つの batch で入れる（全部か無か・I49）**：受ける鍵は customerId・sessionDate・items・note（{body} 4,000字＝`KARTE_LIMITS.NOTE_CHARS`・設計63）・health（{body} 2,000字）・clientReqId だけ（member など外の鍵は 400）・日付は実在の今日以前・3つとも無ければ 400。トレーニングは k_addTraining と同じ `normalizeTraining`・`trainingRows`・`trShape`、社内メモはタグ training・作者は取り込んだトレーナー。名前が `k_import*`＝isKarteWrite に import を足した（Origin・iat）。回数は通常の枠（10分60回）の中・429 に Worker の時計の `retryAt`（その区切りの終わり）。応答・karte_requests.result_json は id だけ（本文を入れない）。番号は画面が送る中身（正規化の後）の安定 JSON の SHA-256 から＝同じ文を貼り直しても二重にならない（Worker は今の payload_hash のまま） | `karte-import.test.js` J1〜J5、`liff-karte-import-past.test.js` J3・S6・S11（4,000字・1日分が16KB を超えるなら押す前に理由）、`karte-memo-limit.test.js` L1・L2（画面と Worker の上限が1つ・最大の社内メモが本文16KB に入る） |
| I98 | **取り込みの画面（設計62 段3・改訂8）は貼った文を端末で読むだけ**：`=====` と年/月/日の日付の行で切る・前置きは黙って捨てず出す・年の無い／実在しない／未来の日は「日付を直す」で parseMemo に渡さない（年を推測しない）・見出しで振り分け（【体の注意】は社内メモに入れない）・社内メモの候補の全部の行に MEMO_HEALTH を当て、当たる行は［書き直す］／［入れない］（同意あり・スイッチ on なら［体の注意へ移す］）を選ぶまでその日を送らない・★決定待ちは**名前ごと（同じ行の文ごと）に1回決め、取り込む全部の日に効く**（改訂9）：［種目にする］（セットが無くても＝数字の無い種目・健康の言葉／名前らしい印／記号で始まる名前は出さない・一覧に無い名前は部位を推定で見せる）・一覧の名前の候補（読み取りの候補→もしかして→名前の中に一覧の名前を含む・最大2件・選ぶまで入れない）／［メモに残す］（【読めなかった行】の下・健康の言葉なら出さない）／［入れない］／R2〜R10 で読める行は［セットにする］。前の名前の続きの行（parseMemo の `follow`）は前の名前の決め方に従う（種目→読める行は［セットにする］・読めない行は「名前：行」で社内メモ／メモ→前の文に含まれる行は二重に書かない／入れない→続きの行は黙って捨てず自分で決める）。共有プロンプトの【確認が必要な点】の塊は日にもまとめにも入れず一覧の上にそのまま出す（「なし」は出さない）・［この日の文を直す］・送るセットは✓済み（I57 の例外）・同じ日に記録がある日と allDates が ok でないときは既定で入れない・まとめは体の注意の節を入れない・上限 10万字／400日／1日200行・10日ずつ読み50日ずつ描く・1日ずつ送り止まったら［続きから］（済の日は送り直さない）・送る前に毎回トークンの鮮度を見て古ければ止める（自動で読み直さない・［ログインし直す］で貼った文を消してから）。貼った文・日の塊は localStorage・sessionStorage・console・履歴の state に入れない（I63）。★設計73（2026-11-29 オーナー決定）：一覧に無い名前は**既定で［種目にする］**（決めることに出さず「新しい種目 N件：名前…」に全部並べ、開けば変えられる）。既定にするのは canDefaultEx（canEx ∧ 提案（文・R3 の文・名前らしい行）なし ∧ 名前に続く文なし ∧ 健康の言葉・名前らしい印なし ∧ 下にセットがあるかカタカナ・英字を含む）を**全部の日（入れない日も）の同じ名前**が満たすときだけ。満たさなくなったら既定を外し、送る前の build でも当て直す。読み方は parseMemo の opts.past（取り込みだけ）：左右同じ A+A×R は片手の重さ＋メモ「片手Akgずつ」（左右が違えば決めること）・×R は同じ種目の直前のセットの重さ（最初のセットは自重＝プロンプトの約束）・括弧はセットのメモ（健康の言葉・名前らしい印なら括弧の決めること）・フォースドは forced・+N が2つ以上は補助の合計＋内訳のメモ・決まった前置き語（両足・片足 等）はメモ・種目に付いた「？」のある数字は社内メモの【読めなかった行】へ「種目名:…」・【これまでのまとめ（該当なし）】は数えない。記録の画面の読み取る（opts なし）は変えない | `liff-karte-import-past.test.js` S1〜S8・S10・HN6・HN8／`liff-karte-import-names.test.js` N1〜N3／`liff-karte-import-reader.test.js` P1〜P8 |
| I99 | **体の注意の取り込み（設計62 改訂8・`karte_health_notes`・migration 0038）**：書くのは k_importDay の health だけ・`KARTE_HEALTH_IMPORT` が厳密に 'on' のときだけ（既定は止まる＝replay の後・回数の前に 409 HEALTH_IMPORT_OFF・何も書かない）・同意は `karte_consent` の state だけ（版は関門にしない）で、見張り `G.consent` と書く文の `WHERE EXISTS` の両方（I48）・撤回（k_saveConsent・m_saveConsent）の同じ batch で行ごと消す（再同意しても戻らない）・読むのは k_safety の同意の JOIN の中だけ（100件＋truncated・失敗は null）・消すのは k_deleteHealthNote（取り込んだ本人かオーナー・行ごと・控えに写さない）・本文は karte_requests・karte_access_log・karte_revisions に残らない・会員の応答・k_summary に出さない | `karte-import.test.js` HN1〜HN5・HN7、`liff-karte-import-past.test.js` HN6・HN（注意することの画面） |
| I100 | **同じ文を2回書かない（設計64・2026-11-26 オーナー指示「細かい情報が残ることを前提に、同じ情報が重複して記載される状況は改善」）**：消さない・削らない・1回だけ残す。同じとみなすのは**行（社内メモ・お客様の欄）か本文（取り込み）の完全一致**だけ（NFKC・空白の詰め・前後の空白の違いは同じ。意味の近さ・行の一部では判定しない）。①画面の `commit()`：社内メモへ足す行のうち、いまの社内メモにある行・同じ下書きで前に出た行は足さない（`memoMerge`・既存の行は変えない（末尾の空白・空行だけは今までどおり詰めてからつなぐ））。お客様へは足す文の全部の行が既にあれば足さない（1行でも新しければ文ごと末尾へ）。次回までには同じ項目を足さない。重ねなかった数は入れた後の1行で言う〔設計65 で「n種目を入れました」の短い通知に改め、言わなくなった＝重ねなかった行は社内メモに既にある〕。上限の判定（`rvMemoOver`）も同じ `memoMerge` で数える。②`k_importDay`：その日に同じ本文（前後の空白の違いだけ）の生きた社内メモがあれば社内メモを書かず `noteSame:true`（記録・体の注意は今どおり・payload の note は元のまま＝再送の照合を変えない・読めなければ今どおり入れる。同じ条件を書く文そのもの〔INSERT … WHERE NOT EXISTS〕にも置き、同時に届いた2つ目・読みの失敗でも2件にしない）。③AI の指示文（v2）の 7.：同じ事実は1つの欄にだけ（種目中の指導＝その種目の note・flow＝記録に残らないことだけ〔設計66 で「順番だけ」から改めた〕・coaching＝全体の指導だけ）。member_message には触れない。★種目とセットは重ねない判定をしない（同じ重さを2回は正当にある・「後ろに足す」をトレーナーが選ぶ） | `liff-karte-memo-dedup.test.js` D1〜D6・D3b・D3c、`karte-import.test.js` J6、`liff-karte-import-past.test.js` S12、`karte-ai-v2.test.js` V2-34 |
| I101 | **AI の下書きは社内では重ねず、表示される場所に入れる（設計66・2026-11-26 オーナー「社内は MECE に重複なし・表示されるべき場所へ・お客様の欄は重なってよい」）**：①種目のメモ（AI の exercises.note）はその種目の**1セット目のメモ**、「nセット目：」の行（AI の sets.note）は**元の n 番目と対応が続いているセット**のメモへ（`reviewBuild`・対応は `rvTokens` の `oi`＝確認画面で直しても数字が元と同じなら続く・種目名の変更でも続く）。読み取るの経路（種目の下のメモ→1セット目）と同じ規則。**入らないもの**（対応が切れた・セットのメモ 200字を超える）は今どおり `種目名：…` で社内メモへ＝黙って捨てない（I64）。**セットが無い種目（数字の無い種目）は種目のメモ（`karte_tr_ex_notes`・I102）へ**〔設計67・`exNote` が偽のときと 200字を超えるときだけ社内メモ〕。②今日の流れ（summary.flow）は記録に残らないことだけ：指示文で種目・重さ・回数・備考を並べさせない＋確認画面に出す前（`reviewFromDraft`）に、その下書きの種目名・数字・単位・つなぎの言葉を除くと何も残らない行だけを外す（`flowOnlyLog`・見るものと入るものを同じに・迷ったら残す）。③社内の欄の役割を指示文 1.・2.・4.・7. に1つずつ（condition＝caution でない今日の調子・coaching＝種目に結びつかない全体の指導・hearing＝お客様から聞いた生活の事実・next_actions＝次回トレーナーがやること）。④お客様の欄（member_message・member_todo）は社内の欄と重なってよい（触らない）。★セットのメモは会員に返さない（I-M3）＝お客様には出ない。★既に社内メモにある「種目名：」の行は移さない（書き換えない） | `liff-karte-ai-mece.test.js` M1〜M3、`karte-ai-v2.test.js` V2-34・V2-35、`liff-karte-ai-review.test.js` T7、`liff-karte-voice-target.test.js`、`liff-karte-memo-dedup.test.js` D1・D2 |
| I102 | **種目のメモはその種目に付ける（設計67・2026-11-26／★設計104・2026-12-13 オーナー決定で数字のある種目にも広げた：`doneOnly` の条件を外し・付き先の見張りは `note_without_ex`・k_training に `exNoteAll`・画面は exNoteAll が真のときだけ数字のある種目の種目のメモを送る〔偽なら今どおり1セット目〕・会員は set_no 0 の remark〔I-M12 の決まり〕・**k_editTraining は要求に `exNoteAll:true` が無く、直す元に数字のある種目のメモがあれば 409 EX_NOTE_CLIENT**＝古い画面の置き換えで消さない。以下の「doneOnly の種目だけ」「400 EX_NOTE」は設計67 当時の記述）**：要求の種目に `note`（文字列・前後の空白を落とす・空なら鍵が無いのと同じ＝新しい鍵と数えない・200字まで）。**`doneOnly: true` の種目だけ**（数字のある種目は 400 `EX_NOTE`＝設計66 どおりセットのメモ）。値があれば新しい鍵（受付の版 33＝`trainingExtOn` が偽なら 409）。ハッシュの元には値があるときだけ載せる（無い要求の照合は今までと同じ）。書くのは `trainingRows`（3経路共有）：その種目が done_only = 1 のときだけ入る文＋入らなければ戻す見張り＋trShape（n_notes・note_without_done_only）。読むのは k_training の一覧だけ（会員・集計は読まない）。k_training の応答 `exNote`＝`trainingExtOn` と同じ判定（トレーナーごと）。画面は `exNote` が真のときだけ欄を出し・送る（偽なら今どおり社内メモ `種目名：…`）。数字の無い種目にセットを足したらメモは1セット目のメモへ移す。「実施した」を付けていない／セットのある種目のメモは送られない＝保存前の確認（`uncheckedCount`）で数える。★`exNote` が偽の間は、種目のメモのある記録を直す画面で保存しない（置き換えで現行版からメモが消えるため・関門②）。前回から写すではメモを写さない（セットのメモと同じ）。★**戻すとき**：Worker を戻すと読めなくなり、戻した Worker の［編集］は新しい版にメモを付けない（古い版の行には残る）＝戻すなら KARTE_TRAINING_EDIT を閉じてから | `karte-doneonly-note.test.js` N1〜N5、`karte-training-ext.test.js` T16（設計67）・T16c、`liff-karte-doneonly-note.test.js` D1〜D9、`karte-exnote-all.test.js` X1〜X6、`liff-karte-memo-fuda.test.js` F2・F8・F9 |
| I103 | **会員の読み（kana）は照合にだけ使い、かな以外は送らない（設計71・2026-11-28 オーナー「ひらがなで検索したときに推測表示」）**：①正本は名簿 customer_line_map の1行目の見出しが `kana` の列（**R 以降だけ**・A〜Q の見出しが kana でも読まない）。列が無い・空・かな以外（数字・英字・漢字）＝空文字＝今と同じ（名前だけで探す）。値の規則は `_edgeTrainerKana`（トレーナーの読みと1つ）②GAS（`_lbTrainerCustomers`・`_lbAllVerifiedCustomers`）と Worker（`compatTrainerReservations`）は同じ会員に**同じ name・kana**を返し、kana の鍵は必ず文字列③画面（`_custSearchKey`）は NFKC・小文字・空白と中黒を詰める・ひらがな→カタカナで名前と読みの両方に部分一致。**読みを画面に表示しない** | `cust-search-kana.test.js` G1〜G2・W1・S1〜S2 |
| I104 | **トレーナーのカルテの種目ごとの推移（設計90・2026-12-07 オーナー承認）は、点・合計・自己ベストを本セットかつ無理やりでない行だけで作る（I66）。補助は自分の回数・ドロップは入れない。自重（全ての点が 0kg）と数字の無い種目は合計に入れない。値の無い日は補間しない（—）。左の自己ベストは値の切り替えに関係なく最大重量の規則（bestAll・同点は早い日）。bestAll に載っていない種目で truncated・集計が使えない・点に w の無い古い Worker のときは読んだ回で作り「直近N回の中」と書く（全期間と言わない）。「すべて」の直近の回は期間の最後の日の全 session の和集合**。部位は画面の partOf（Worker に写さない）。値の選択だけ端末（`karte_exhist_mode_v1`・try/catch・知らない値は最大重量）。会員の画面には出さない | `karte-past-paging.test.js` P18、`liff-karte-exercise-history.test.js` E1〜E18 |
| I105 | **トレーナーのメモの読み方は1つの表（設計102・2026-12-12 オーナー決定・全トレーナー共通）**：正本は `worker/src/lib/memo-rules.js`（MEMO_RULES・MEMO_VOCAB）。AI の指示文（AI_SYSTEM_V2 の 8.）はそこから作り、`liff/karte.js` の MEMO_VOCAB は写し（同じ値）。parseMemo は同じ規則で読み、文（器具・指導・▽ の下）は提案にするだけで自動で入れない（I64・I71）・健康の言葉は提案しない（I55）。AI の出力の形は変えない（補助・ドロップ・加重は note の言葉） | `memo-rules.test.js` T1〜T5 |
| I106 | **読み取り・AI の文は「札」（設計104・2026-12-13 オーナー決定・切り替え `MEMO_FUDA`）**：①札の正本はセット・種目の `fr`（`{t, nq?, h?}` の配列）と下書きの `D.bins`（社内メモ・お客様へ・次回までに）。`note`・`nq` は `frSync` だけが書く（送る形・buildPayload・anyNq・uncheckedCount は note と nq を見たまま）②お客様に見える箱（お客様へ・次回までに）の札は**未確認（nq）なら保存しない**：保存の最初（fudaFlush）に確かめた札だけを D.member へ移し、未確認と注意することの札は確認で数える（いいえ＝何も変えない）。取り込み（commit）では D.member に入れない③健康の言葉の札は注意すること・捨てるにしか置けない（置き場の判定 fudaAllowed・書き換えで健康の言葉になったら注意することへ移す）。注意すること・捨てるは端末に残さない（フォームの外のメモリ fudaMem・設計51）④札の文を決める所は1つ（pendText＝名前らしい印は伏せた文）。pii の文は社内メモに入れない⑤★設計104 改訂1（2026-12-13 オーナー決定）：**確かめのカード・AI の確認の画面は出さない**（rvDirectOk はやめた）。一覧に無い名前・推測／根拠なしの数字の種目は記録の画面に `it.nn`（橙の点＝確かめていない）で入れ、**保存の最初に名前を出して1回だけ確認**（いいえ＝送らない・印は残る）。nn は送る形に入らない（buildPayload は列を選ぶ）。外れるのは名前のタップで確定・⇄ で替える・⋮ の登録・保存の確認の「はい」だけ。体のことの種目名は注意すること・名前らしい印は捨てる・長すぎる名前と宛先の無い数値は社内メモ・読めない書き方は捨てるの札（黙って捨てない）。名前の書き換えで体のことの言葉は種目名にしない。数字の無い行の cond の言葉（モビリティ・ほぐし・ストレッチ・アップ・コンディショニング）は種目「コンディショニング」＋元の言葉を種目のメモ（過去分の取り込みは変えない）⑥長押し 400ms・8px 動いたら取りやめ・持ち上げている間だけ touchmove を止める（受け口は触れる前から非 passive）・札と置き場は左へ滑らせて消す／並べ替えを始めない・落とすときは始めた札が元の配列にあり置き先が下書きに今もあるときだけ | `liff-karte-memo-fuda.test.js` F1〜F16（改訂1＝F10・F11・F16）・`memo-rules.test.js` M15 |
| I-M1 | **会員のカルテ（c_myKarte）の本人は who.customerId だけで決める。body を一切読まない**（customerId・noteId・sessionId 等で他人を指させない）。customer 以外・who.customerId が無ければ 403（設計35） | `member-karte.test.js` 1-7〜1-15・2-17・5-7 |
| I-M2 | **応答は専用の allowlist で組み立てる**（k_ の応答を流用して落とす形にしない）。SQL の段階で列を選ぶ（全部の列を取らない）。値が無いものは null／空配列（推測で埋めない）。体の記録は I51 のまま（verified の凍結＋d1） | `member-karte.test.js` 2-3〜2-16・5-3 |
| I-M3 | **社内メモ（karte_notes の本文・次回の計画・確かめること・理由）・健康情報（karte_safety・同意）・セットのメモ・種目のメモ（karte_tr_ex_notes・設計67）〔★例外は I-M12：member-set-remark.js が時刻の表を通して読む文だけ。member-karte.js 本体は読まない〕・ヒアリングの自由文・契約の金額と報酬を読まない・返さない**。契約は I53 を満たすときだけ・期間の列が無ければ null・担当は名簿の表示名（当たらなければ null）・種別とコースに値段に見える文字（円・¥・万・3桁区切り・4桁以上の数字）があれば null（決定0230・3-5）。includeContract=false なら契約の SQL を1本も出さない。★設計62：`karte_history_digest`（I96）と `karte_health_notes`（I99）も読まない・返さない | `member-karte.test.js` 2-2・3-1〜3-5・4-1〜4-3・5-1〜5-5・6-6 |
| I-M4 | **会員に見せる文は karte_member_notes にだけ書く**。トレーニングと一緒の枚は同じ batch（全部か無か・ハッシュに正規化した member を含める）。session のある枚は参照先の生きた session と顧客・日付が一致（見張りで batch ごと戻す）・読むときも生きた session と JOIN。トレーニングを消すと同じ batch で枚も消える。編集・削除は本人か owner（owner の上書きは section=member_note_owner_override） | `member-karte.test.js` 7-1〜7-9・8-0〜8-12・9-1〜9-2・10-1〜10-10・11-1〜11-10 |
| I-M5 | **MEMBER_KARTE が厳密に 'on' でなければ c_myKarte はサーバーで必ず 503**（入口で認証より前に止め、窓口の中でももう一度確かめる）。k_memberPreview・k_saveMemberNote は止めない（KARTE の守りだけ）。起動の印 memberKarte は env だけで決める真偽値 | `member-karte.test.js` 1-1〜1-6・12-1〜12-4・13-1 |
| I-M6 | **verified でない会員の行は LINE の ID を送らない**（押し出し側。D1 で customer にならない＝c_myKarte に届かない）。Worker 側の確認は「LINE の ID が無い行は guest」 | `member-karte.test.js` 1-15（GAS 側の検査は gas/ の担当が足す） |
| I-M7 | **会員本人と「お客様の見え方」は同じ組み立て関数（buildMemberKarte）を通る**。見え方は共有の範囲（canSeeKarteShared）で開け、契約は担当の範囲（canSeeCustomer）のときだけ。ID（mnoteId・rev・sessionId・authorIsMe）は見え方にだけ付く | `member-karte.test.js` 5-6・6-1〜6-8 |
| I-M8 | **access_log に中身を書かない**。会員本人の閲覧は trainer_id=NULL・role='customer'・section='member_karte'・action='c_myKarte'・req_id=NULL。失敗の console に ID を出さない | `member-karte.test.js` 2-18・6-8・8-10・10-5 |
| I-M9 | **会員カルテにトレーニングの記録を載せるのは `MEMBER_KARTE_TRAINING` が厳密に 'on' のときだけ**（2026-12-01 オーナー決定「会員には見せない」）。それ以外は training=null・トレーニングの表に SQL を出さない（「お客様へ」が生きた回かを確かめる JOIN だけ）。会員の画面・お客様の見え方はトレーニングのタブを出し、training が載らないときは「現在準備中です」の1行だけ（2026-12-01 オーナー決定）。wrangler.toml に有効な行として書かない | `member-karte.test.js` 13-1b・16-1〜16-5、`member-exercise-history.test.js` EH1-1〜EH1-3、`liff-member-karte.test.js` 15-1〜15-9、`liff-member-exercise-history.test.js` 1-1 |
| I-M10 | **会員カルテに「お客様へ」（指導の履歴）を載せるのは `MEMBER_KARTE_NOTES` が厳密に 'on' のときだけ**（2026-12-01 オーナー決定「準備中」→ 2026-12-17 オーナー決定で on）。★**出すのは書いた時刻（`created_at`）が `MEMBER_SET_NOTE_SINCE` 以後の枚だけ**（2026-12-17 オーナー了承「載るのは 12/17 以後に書いた文だけ」）。SINCE が未設定・形が違う・実在しない日時＝1枚も返さない（本文を読む SQL も出さない）。直した時刻（updated_at）では開かない＝前に書いた枚を後から直しても出ない。会員本人と k_memberPreview は同じ `readMemberNotes` を通る（I-M7）。それ以外は notes=null・「お客様へ」の本文を読む SQL を出さない。会員の画面・お客様の見え方は指導の履歴のタブを「現在準備中です」の1行・概要の「直近の指導」は出さない。wrangler.toml に有効な行として書かない | `member-karte.test.js` 13-1c・17-1〜17-4・17b-0〜17b-4、`liff-member-karte.test.js` 17-1〜17-4 |
| I-M11 | **会員カルテの体重は「店舗で測定」と「ご自身で記録」に分けて見せる**（2026-12-01 オーナー決定・線を2本に）。出所の振り分けは `body-series.js` の `sourceTag` だけ（測定元に 'inbody' を含めば店舗＝'trainer:inbody'・'inbody'・シートの inbody を含む文字／それ以外＝'self'・空・その他はご自身。大文字の 'InBody' はご自身に倒れる＝トレーナーのカルテと同じ）。series の各点に weightStore・weightSelf（出所ごとに同じ合成＝後勝ち）と weightSource（混ぜた weight の出所＝合成の s.w）。weight（混ぜた値）は互換のため残す。recent は日×出所の行（同じ日は店舗が先）で source。測定元の文字そのものは返さない。★**店舗の行（測定元に 'inbody' を含む d1 行）は `/body/write` の addFat で絶対に書き換えない**（2026-12-01 CEO 判断で塞いだ。以前は同じ日の最新の d1 行を出所を見ずに UPDATE していた）。addFat はその日の source_raw='self' の d1 行の最後を更新し、無ければ自己の行を1つ作る（店舗の行がある日は体脂肪率だけ＝店舗の体重を写さない・返信の体重と除脂肪は店舗の体重で補う／無い日は known_weight_kg つき・どちらも無く体重も不明なら今までどおり「先に体重を」）。会員ホームの並びは 予約する→次回のご予約→予約の確認・変更→同意→ご利用状況 だけ（会員カルテの欄は出さない・目標と進み具合はリング・いま・目標・期日・あと何日を体組成のタブの1枚にまとめる・2026-12-01 オーナー決定。ホームを開いたら c_myKarte は先に取りにいく）。お客様の見え方の概要は注記の1行だけ。★推移（設計89）：○●（店舗／ご自身）は体重の行で、その点の weightSource が store／self のときだけ。体脂肪率・骨格筋量は series に出所が無い（ご自身も公式 LINE で体脂肪率を記録できる）＝印を付けず、印字の「店舗の日」にも数えない（weightStore の日だけ） | `member-karte.test.js` 18-1〜18-12、`liff-member-karte.test.js` 16b-1〜16b-15（16b-4・16b-5b・16b-11b）・16c-1〜16c-2、`liff-member.test.js` 1-3、`body-d1.test.js` 2-10〜2-17（2-16b・2-16c を含む） |
| I-M12 | **セットのメモ・種目のメモを会員に出すのは、`MEMBER_KARTE_TRAINING`=on かつ `MEMBER_SET_NOTE_SINCE`（`YYYY-MM-DDTHH:MM[:SS]+09:00` の形だけ）が有効なときの、`karte_tr_note_at.written_at` ≥ その日時の文だけ**（設計78・2026-12-03 オーナー回答 Q1）。未設定・形が不正＝1件も出さない・メモの SQL も出さない。時刻の行を作るのは trainingRows だけ：k_addTraining は要求に `noteMember: true`（画面が「お客様に見えます」を出していた）かつ Worker でも切り替え以後のときだけ now／k_editTraining は**文で対応**（古い版に同じ文があれば、時刻の無いものが1つでもあれば作らない・全部あれば最小を引き継ぐ・無い文は上と同じ条件で now）／k_importDay は作らない。読むのは `member-set-remark.js` だけ（時刻の表から INNER JOIN・`written_at >= ?`）。応答の鍵は `remark`（会員の応答は perms.js の redact が `note` を落とす＝その守りは残す）。値があるときだけ鍵を付ける。本人と見え方は同じ（I-M7）。トレーナー画面は k_training の `setNoteMember` が真のときだけ欄の下に「お客様に見えます」＋?（見せたくないことは社内メモへ・痛み・診断・服薬は「注意すること」へ） 。★設計103（2026-12-12）：文ごとの `noteOk`（真偽値だけ・ハッシュに入る）。**偽＝時刻を作らない**（読み取る・AI で入り ✎ を開いていない文＝画面の下書きの `nq`）／真＝古い版の同じ文が全部時刻ありなら引き継ぎ・そうでなければ上と同じ条件で now（時刻の無い古い文でも ✎ を開いたら出す）／鍵なし＝上のとおり。画面は Worker の `noteOk: true` があるときだけ送り、無いのに未確認の文があれば `noteMember` を落とす。直す画面の読み直し（k_training の1件）は `noteAt`（いま出ている文の位置 "ord:set_no"）を返し、無い文に印を戻す | `member-set-remark.test.js` S1〜S9、`member-note-confirm.test.js` C1〜C6、`liff-karte-note-confirm.test.js` N1〜N7、`liff-karte-trlog-step2.test.js` N1、`liff-member-karte.test.js` 16-1〜16-6、`member-karte.test.js` 5-2 |
| I-M13 | **会員の種目ごとの推移はトレーナーの推移と同じ関数から作る**（設計91）：`member-karte.js` の `exerciseSeries`（点 {d, exercise, w, r, vol, e1rm}・本セット・無理やりを除く・DISTINCT なし・回の上限 1000 で日の境の打ち切り）・`exerciseDoneDays`（実施のみの日）・`bestAllQuery`（自己ベスト・上限 200＋bestState）。トレーナーの `k_trainingAll`（trainingAggregates）も同じ2つを呼ぶ＝同じ会員なら series・done・from が完全に一致。推定1RM の式 `e1rm` も member-karte.js の1か所。会員の応答 `training.history` は `MEMBER_KARTE_TRAINING`=on のときだけ（readTraining の中だけで読む）・メモの表と無理やりの印は SELECT しない・`parts` は karte_exercises（名前と部位だけ・上限 500）のうち**その会員の点・実施のみに出る名前だけ**。会員だけ点の上限 4000（超えたら古い日から日ごと外して state:'truncated'・from を残した最古の日）。倒れる向き：series 失敗＝history:null／done 失敗＝done:null／parts 失敗＝{} | `member-exercise-history.test.js` EH1-1〜EH5-1、`karte-past-paging.test.js`（trainingAggregates の結果が変わらない） |
| I-M14 | **会員の画面の種目ごとの推移は training.history だけから描く**（読んだ20回で補わない・設計91）。history を一体で見て（点ごとの厳密な日付・空でない種目名・有限の w≥0・r≥1・vol≥0・e1rm は null か有限／state は ok・truncated だけ／from は日付か null／done は配列か null／parts はオブジェクト）1か所でも崩れていれば描かず「いまは表示できません」。★推定1RM は点線・単位「kg・推定」・値の前に「約」（点の上・帯・なぞった値）・★を付けない・重さ×回数を点と帯に出さない。左の自己ベストはどの値でも training.best（載っていない種目は出さない）。部位は共有の一覧→karte.js の固定の表と名前の推定（`KarteUI.exPartKey`＝トレーナーの partKeyOf と同じ順）。お客様の見え方も同じ部品（I-M7） | `liff-member-exercise-history.test.js` 1-1〜9-3、`liff-member-karte.test.js` 2-6b・9-2・14-6・14-7 |
| I-M15 | **除脂肪体重（lbm・2026-12-24 オーナー要望）は `body-series.js` の `lbmOf`（体重×(1−体脂肪率/100)・小数第1位）を `synthesizeBody` の中で通した値だけ**。**同じ日・同じ出所**（`sourceTag` の店舗 'i'／ご自身 's'・出所ごとに同じ後勝ち）の体重と体脂肪率が両方あるときだけ作る。出所をまたぐ組み合わせ・片方だけ・体脂肪率が % の数の範囲（3〜60・D1 の CHECK と同じ）の外（0〜1 の割合の形を含む）は作らない（推測で埋めない）。両方の出所で出せる日は店舗（s.lbm='i'）。保存済みの lean_kg（I50 の GAS と同じ合成の `lean`）とは別の鍵。トレーナーの k_body は常に rows に lbm、会員のカルテ（会員本人とお客様の見え方・I-M7）は `MEMBER_KARTE_LBM` が厳密に 'on' のときだけ body に lbm・lbmSource（それ以外は鍵ごと無い）。画面は値を計算しない（トレーナーは lbm の値のある日が無ければ行を出さない・会員は鍵が無ければ行も欄も出さない） | `member-karte.test.js` 20-1〜20-12、`liff-karte-body-history.test.js` L1〜L7、`liff-member-karte.test.js` 16L-1〜16L-6 |
| I-CS1 | **会員の同意（設計44）の本人は who.customerId だけ**。m_myConsent・m_saveConsent は customer だけ（許可表）・body の customerId は入口で403・窓口は body から顧客を指す値を読まない | `member-consent.test.js` A1・A2・A8・D9 |
| I-CS2 | **m_ は FALLBACK を返さない**（GAS に対応が無い）：役割の写しが古ければ 503 ROLES_STALE・EDGE_READS を掛けない。m_saveConsent は Origin の完全一致と iat 1時間。共通の catch で m_ の message を出さない | `member-consent.test.js` A3〜A7・A9 |
| I-CS3 | **正本は分ける・二重にしない**：健康情報のいまの同意＝karte_consent（I48）、録音・AI＝karte_consent_rec、回答と版＝karte_consent_answers、状態の変化＝karte_consent_log。migration は CREATE IF NOT EXISTS だけ（ALTER しない） | `member-consent.test.js` D1・D14・J3・J4 |
| I-CS4 | **declined はいまの状態を変えない**（回答の表にだけ）。★紙で同意済みの人の declined も撤回しない・健康情報を消さない（CEO 裁定 2026-11-16）＝k_summary の consent.memberDeclined でトレーナーに見せる。**会員画面からの健康情報の撤回は受ける**（オーナー決定 2026-11-16・agreed の見張りつき・I48 のとおり同じ batch で karte_safety を消す・メモ・トレーニングは消さない・画面は2段の確かめ）。再送（同じ状態・同じ版）は状態・log・回答に何も書かない（access_log だけ）。録音・AI の撤回は agreed の見張りつき（無ければ CONFLICT） | `member-consent.test.js` D3〜D7・D3b・D11・D12・D13・D13b（回数の守りは書き込みと同じ batch の見張り KARTE_GUARD_CRATE）・D2-1〜D2-3（健康情報の会員の版は専用の SQL で引く）・K1〜K10・K9b（オーナーの答え・読めなければ memberDeclined を付けない）、`liff-member-consent.test.js` 6-9〜6-12、`liff-karte-ai.test.js` L9-4・L9-5 |
| I-CS5 | **切替 MEMBER_CONSENT（厳密に on／allow＋担当・既定 off）は勧誘と新しい同意にだけ効く**。閉じていても録音・AI に同意済みの本人と、健康情報に**会員画面で**同意済みの本人は revoke_only で状態を読み撤回できる（紙の同意だけの人には出さない＝既定 off の約束）。紙で同意済みの会員にも会員画面で健康情報を聞く（オーナー決定 2026-11-16）。起動の印は true／false／'unknown'（読めなければ unknown・偽に潰さない・起動は落とさない）。画面は true／'unknown' のときだけ聞き、起動ごとに1回 | `member-consent.test.js` B1〜B5・E1〜E4・F1〜F5、`liff-member-consent.test.js` 1-1・4-1・5-1・6-1〜6-8（撤回は版に関係なく出す）・6-13・6-14、`member-consent.test.js` C3・K11〜K13 |
| I-CS6 | **文面は Worker（consent-docs.js）が正本で、版と SHA-256 を検査で固定**（文を変えて版を上げ忘れると落ちる）。画面は返された文を textContent で描く（** だけ太字）。版が現行と違う送信は 409 DOC_CHANGED | `member-consent.test.js` I1〜I4・D8、`liff-member-consent.test.js` 2-3 |
| I-CS7 | **トレーナーは録音・AI の同意を、KARTE_CONSENT_VERBAL が厳密に 'on' のときだけ口頭の経路（設計98・I-CS8）で記録できる。それ以外は記録できない（撤回だけ）**。健康情報の agreed に agreed は CONFLICT（会員の版つきの記録を紙で置き換えない・replay が先）。k_summary は state・日付・byMember・how だけ（版を返さない） | `member-consent.test.js` H1〜H7、`liff-karte-ai.test.js` L9-1〜L9-3、`consent-verbal.test.js` V1・V1b |
| I-CS8 | **口頭の同意（設計98）**：(1) 記録できるのは canSeeKarteShared（trainer／owner）だけ・会員本人は403 (2) スイッチ・形（method 'staff_verbal'・readAloud===true）・版（docVer＝CONSENT_DOCS.rec_ai.ver・違えば 409 DOC_CHANGED）は runWrite の **replay の後・回数の前**（preGate）で見る＝保存済みの再送はスイッチを止めた後でも replay (3) 同じ batch：有効な同意（agreed かつ CONSENT_VALID_REC）が既にあれば CONFLICT（会員本人の記録を上書きしない）・rec（method NULL・recorded_by trainer_id・doc_ver 現行）・log（method 'staff_verbal'）・karte_consent_staff（how・confirm・版・trainer_id・at）。**karte_consent_answers には書かない** (4) AI の関門 recConsentValid は取り方を見ない（変えない） (5) 撤回は今の経路（会員画面＝MEMBER_CONSENT が off でも revoke_only・店頭）が取り方に依らず効く (6) 取り方（how）は recorded_by から推測しない＝staff の行が rec と一致するときだけ staff_verbal (7) 画面は Worker が返した recVerbal（会員画面と同じ文面・同じ版）を textContent で出し、読み上げのチェック1つで送る（window.confirm を足さない）。記録の後は概要の控えを捨てて開き直す | `consent-verbal.test.js` V2〜V9c、`liff-consent-verbal.test.js` C1〜C5 |
| I-C1 | **台帳の備考（9列目）は予約の鍵。理由・ひとことを一切入れない**（書く値は設計36の前と1文字も同じ）。備考を鍵として読む4か所（`cancelReservationLine` の完全一致・`undoSameDayCancel` の前方一致・`_lbNqFindResv`・`_lbNudgeResId`）が今どおり（設計36） | `gas-cancel-reason.test.js` 1-1〜1-4・10-1〜10-5 |
| I-C2 | **理由・ひとことのせいでキャンセルを失敗させない**：知らない鍵・101字以上・文字列でない値・数式（sanitizeCell）・保存の失敗・見出しの不一致は、キャンセルを成立させて印（noteDropped・booking_metrics の CXL_）だけ残す。長すぎるひとことは切り詰めず丸ごと捨てる | `gas-cancel-reason.test.js` 2-1〜2-12・8-1〜8-6 |
| I-C3 | **cancel_notes からカルテ（karte_*）へ何も写さない**。ひとことは健康情報を書く場所ではない＝入力欄の真下に注意書き・選択肢「体調・コンディション」は区分だけ | `gas-cancel-reason.test.js` 11-7、`liff-cancel-reason.test.js` 1-5・1-6 |
| I-C4 | **ひとことの本文をログ・booking_metrics・作業依頼の結果・会員宛の LINE に出さない**（トレーナー宛と送り直しの列・オーナーへのメールには載る＝オーナー決定）。会員に「お伝えします」と言うのは空でないひとことを保存できたとき（messageAccepted）だけ | `gas-cancel-reason.test.js` 5-3・5-4・7-6・9-17・11-3・11-4、`liff-cancel-reason.test.js` 6-1〜6-7 |
| I-C5 | **キャンセルの判定は変えない**（`_lbIsFreeCancelWindow`・振替権の付与）。無料にできるのはオーナーの専用の入口 `line_ownerFreeCancel` だけ。トレーナーの画面は見え方（「キャンセル（当日消化）」と確認の文）だけ変え、`r.freeCancel` が真偽値でなければ「消化されるかもしれない」側の文 | `gas-cancel-reason.test.js` 11-8・3-8・11-5、`liff-cancel-reason.test.js` 7-1〜7-9 |
| I-C6 | **作業依頼・日次点検は note 列を読まない**（ひとことが残っているかは note_purged_at の空で見る）。作業依頼は COUNT_COLS の列だけを読み、鍵ごと・状態ごとの件数だけを固定の一覧で返す（セルの文字を出さない） | `gas-cancel-reason.test.js` 9-13〜9-22 |
| I-C7 | **ロックの中は「判定・台帳・振替権・cancel_notes の1行」だけ**。LINE の送信・担当や LINE ID や言語の検索・文の組み立て・掃除・booking_metrics はロックの後（I19 の精神）。trainer_master・名簿（オーナー無料取消の認可）もロックの前に1回だけ読み、ロックの中は手元の値を引く（2026-11-06 関門②） | `gas-cancel-reason.test.js` 4-1〜4-5・13-1〜13-2b・13-8 |
| I-C8 | **判定が画面で同意した結果（cxlExpect）と違えば何も書かずに OUTCOME_CHANGED**。無い・空は比べない（古い画面）・free／consumed 以外は何も書かずに BAD_EXPECTATION（理由・ひとことと違い、同意の内容なので壊れていれば止める） | `gas-cancel-reason.test.js` 3-1〜3-8、`liff-cancel-reason.test.js` 5-5〜5-8 |
| I-C9 | **cancel_notes の見出しが完全一致（14列・順番）しなければ行を書かない**（キャンセルは成立・header_mismatch・CXL_NOTE_HEADER）。キャンセルの経路ではシートを作らない。appendRow はそれだけを内側で囲む | `gas-cancel-reason.test.js` 8-1〜8-9 |
| I-C10 | **trainer_reason（第2段の鍵）は判定・消化・振替権に使わない**（使い道は設計37 の対象判定だけ）。会員から来たら捨てる | `gas-cancel-reason.test.js` 10-6・10-7 |
| I-C11 | **台帳を書いた後の処理は「成立後の付け足し」**：その枠のトレーナー／契約上の担当／会員／掃除／記録の5つを独立に囲み、どれが落ちても success:true（例外のログは単位の名前と種類だけ）。その枠のトレーナーには時間予算を見ずに直接（noInlineRetry）、担当と会員は受付から12秒・通知開始から4秒を超えたら `_lbNqDefer` で積む。各通知は一度だけ attempted か deferred に進む（_lbPush を呼んだ通知は外から積まない）。**messageAccepted と会員宛の「お伝えしました」は、保存できて、かつその枠か担当へ送ったか積んだときだけ**。cancel_notes の notified の訂正は時間予算を見ずに毎回（掃除と別の単位） | `gas-cancel-reason.test.js` 6-1〜6-9・7-1〜7-6・13-3〜13-7c |
| I-V1 | **空き枠のお知らせ（設計37 改訂5）は既定で何もしない。** `LB_VACANCY_MODE` が厳密に `'list'`（送らずに記録）か `'on'`（送る）のときだけ動く。off は何も読まず何も書かない。on はオーナーがエディタで押す（作業依頼は list と off だけ） | `gas-vacancy.test.js` V-1・V-21 |
| I-V2 | **新しいトリガーを作らない**（`warmupCache` の末尾・送り直しの後に相乗り。例外を warmupCache の外へ出さない） | `gas-vacancy.test.js` V-17・V-19 |
| I-V3 | **枠と予約の可否は入口の部品で決める**：会員に見える枠＝`getTrainerSlots({trainerId}, '')`・残数＝`getBookingOptions`（選ぶ時と送る直前）・締め切り＝`_lbBookingDeadlineMs(S, _lbBookingCfg(SETTINGS))`・予約停止＝`_lbBookingGate`（ロックの中でも）・空き＝予約確定と同じ4段（B1・トレーナー・1F・連続ルール〔体験の契約は当てない〕）。予約確定の経路は変えない | `gas-vacancy.test.js` V-6・V-8・V-12・V-22 |
| I-V4 | **送る権利の正本は nudge_log**：ロックの中で nudge_log と vacancy_optout を読み直し、上限を確かめてから 'sending' を書き、ロックを放してから送る（I19）。通信の例外は sending のまま（送った扱い）・429 は failed（同じ枠では送り直さない）。結果は種別・顧客ID・鍵で探して書く。同時に1本（LB_VACANCY_LEASE） | `gas-vacancy.test.js` V-11・V-12 |
| I-V5 | **判定できないものは送らない**（cancel_notes・台帳・名簿・nudge_log・受け取らないが読めない・枠が判定できない・枠の読み始めがキャンセルより前）。理由は vacancy_notice の why・skip_json と LB_VACANCY_LAST の result に数え、日次点検 vacancy_stale が止まり・読み書きの失敗を出す | `gas-vacancy.test.js` V-6・V-7・V-11・V-20 |
| I-V6 | **文面に他の会員の行動・名前を出さない**（「空きました」は書く・キャンセル・誰が・何人・理由は書かない）。ログ・記録・作業依頼には顧客IDの下4桁だけ（res_id・フル ID・LINE ID・氏名を出さない） | `gas-vacancy.test.js` V-15・V-18 |
| I-V7 | **対象は会員本人の取消**（actor=customer、または customer_proxy の明示）で、**3日前の0時 ≦ キャンセル < 当日の0時（JST）かつ締め切り−2時間より前**。送る瞬間にも締め切り−2時間と 9〜20時を確かめる | `gas-vacancy.test.js` V-2・V-4・V-9 |
| I-V8 | **上限**：その日に nudge_ の何かを受けた人には送らない（声かけと合わせて1日1通・声かけ側も `LB_NUDGE_DAILY_CAP_KINDS` で数える）・お知らせは直近7日で2通・同じ人×同じ枠は1回（failed も）・1枠3名。声かけが有効な日は完了の印（LB_NUDGE_DAILY_DONE）まで送らない | `gas-vacancy.test.js` V-9・V-10・V-11 |
| I-V9 | **送った回はオーナーへ1通（設計88）**：on で送信を1回以上試みた処理（届いた・届かなかった・不明のどれか）の直後に、固定の文（枠の日時・担当の trainer_id・この回の届いた／届かなかった／不明の人数・この枠の合計・版）を owner かつ active へ `_lbPushOnce`（`_lbPush` を使わない）。LINE が1通も届かなければ `_lbHealMail`。list・送信を試みない回は送らない。数はこの回の返り値だけ（累積で二度知らせない）。氏名・LINE ID・顧客ID（下4桁も）を書かない。`LB_VACANCY_OWNER` {n,line,mail,fail} に数える | `gas-vacancy.test.js` V-23 |
| I-H1 | **自己修理 P1 の要約（LB_HEALTH_STATUS）・台帳（incidents）・LINE・メール「オーナーにしかできないこと」に、氏名・顧客が書いた文・例外の文・LINE の ID・メール・電話・予定名を入れない**。要約は `add()` の6番目 `safe` だけから作り detail を読まない。文面は固定の文 `LB_OWNER_MSG`（差し込むのは列挙の値・件数・会員番号の末尾4桁だけ）。既存の health_status と悪化メールの detail は今どおり（オーナーだけの場所） | `self-heal-check.test.js` I-H1 |
| I-H2 | **fixed は「完走した点検で、その key の段が checked にあり、key が無い」ときだけ**。段が checked に無ければ unknown（閉じない）。修理の直後は fixing（閉じるのは次の点検） | `self-heal-check.test.js` I-H2 |
| I-H3 | **修理（lbSelfHeal）は既存の setup* を呼ばない・トリガーを消さない**（既存の設定関数は「全部消してから作り直す」＝途中で落ちると悪化する） | `self-heal-repair.test.js` I-H3 |
| I-H4 | **足すのは 0 本の処理名だけ。作る直前と直後に数える。直後に 2 本以上なら消さずに escalated** | `self-heal-repair.test.js` I-H4 |
| I-H5 | **足した後のトリガーの総数は 18 本以下**（普段の本数を超えない＝元に戻すだけ・CEO 裁定 2026-11-23）。超えるなら足さずに escalated。**作った後に数えて18本を超えていれば（作っている間に別の処理が作った）消さずに escalated（over_limit_after）** | `self-heal-repair.test.js` I-H5 |
| I-H6 | **修理の途中で落ちても、修理前にあったトリガーは残る**（消さないので悪化しない） | `self-heal-repair.test.js` I-H6 |
| I-H7 | **SELF_HEAL_MODE が未設定・不正値・トリガーのイベント引数 → practice**（直さず would_attempts を数えるだけ）。`lbSelfHeal(nudgeStartMs)` の引数は**予算の計算にだけ**使い（I-H31）、mode には一切効かない（専用のトリガーは無く、lbNudgeDaily の最後から呼ぶ） | `self-heal-repair.test.js` I-H7 |
| I-H8 | **`要約.check_id === LB_HEALTH_DONE`・`completed === true`・26時間以内でなければ修理しない**（要約だけ書いて落ちた点検の結果を使わない） | `self-heal-repair.test.js` I-H8 |
| I-H9 | **同じ案件の修理は3回まで。attempts は呼ぶ前に +1**（途中で落ちても数える）。練習は attempts を使わず would_attempts（これも3回まで） | `self-heal-repair.test.js` I-H9 |
| I-H10 | **振り分け表 `ops/booking-health-triage.md` と `LB_TRIAGE` が一致（97 key・2026-11-27 保全部隊の2つ squad_quiet・squad_check_fail を足した。2026-12-17 設計82 §14 の4つ reassign_ok・reassign_fix_left・reassign_fix_owner・reassign_check_fail を足して表の数えは128・段「担当替え」）・表に無い key は B**。LB_TRIAGE の段は add している段と一致 | `self-heal-triage.test.js` I-H10 |
| I-H11 | **古い点検（check_id が小さい）は新しい要約・台帳を上書きしない／DONE は小さい値で戻らない** | `self-heal-check.test.js` I-H11 |
| I-H12 | **予約の行・残数の材料・顧客に届くものを書く処理（dailySync・syncExistingReservations・lbDwEnsureQueued・_lbPush 等）を修理から呼ばない**。P1 の A は trigger_missing と cancel_notes_unready の2つだけ | `self-heal-repair.test.js` I-H12 |
| I-H13 | **facts・ids・last_action・notify_code・notify_state・status は列挙だけ**（facts は key ごとの一覧 `LB_FACT_ENUM`・ids は `^C\d{14}$` で member_broken だけ）。一覧に無い値は捨てて `facts_rejected` に数える | `self-heal-check.test.js` I-H13 |
| I-H14 | **即時（LINE）の宛先は trainer_master の role=owner・active が真（_lbTruthy）・LINE ID あり（同じ ID は1回・admin に送らない）。0人・表が読めないならメール。quota_exhausted は LINE を試さない** | `self-heal-notify.test.js` I-H14 |
| I-H15 | **通知は送る前に sending と時刻を書き（tries +1）、届いたら delivered。届いた後は送らない。sending のまま残っていたら LINE で送り直さずメール**。1日1回・最大3日 | `self-heal-notify.test.js` I-H15 |
| I-H16 | **lbSelfHeal（lbNudgeDaily 10時の最後）の完走（LB_SELFHEAL_DONE）を翌日の点検が（selfheal_stale・26時間・反映直後は猶予）、点検の完走（LB_HEALTH_DONE）を lbNudgeDaily が確かめる** | `self-heal-lease.test.js` I-H16 |
| I-H17 | **cancel_notes の回復は `_lbCnHealth().ready` でだけ判定**。データ行があって見出しが違えば setupCancelNotesSheet は触らない（mismatch）→ escalated・閉じない | `self-heal-repair.test.js` I-H17 |
| I-H18 | **`LB_HEAL_SCHEDULE` は既存の setup*（setupLineTriggers・setupNudgeTrigger・setupEdgeTrigger・setupEdgeJobTrigger）と同じ組み立て**（身代わりの ScriptApp で setup* を実際に動かして突き合わせる） | `self-heal-repair.test.js` I-H18 |
| I-H19 | **オーナーへの通知は `_lbPushOnce` を直接使い、失敗を `_lbNqOnFail` に積まない**（`_lbPush` は未知の用途を alert として積む＝警告の未達が警告を呼ぶループになる） | `self-heal-notify.test.js` I-H19 |
| I-H20 | **点検（dry-run を含む）と修理は同時に1本だけ（借りる印 LB_HEALTH_LEASE）。印の期限は35分・段ごとに延長（2026-11-28 に10分へ短くする案は関門②で差し戻し：実行の上限が未確認で、延長の直後の外部送信が10分以内に終わる保証が無い。時間切れで印が残る回は I-H36 の打ち切りで減らす）。ScriptLock は印を取る・延ばす・放す瞬間だけ（tryLock 300ms）。★日次点検だけは印を取るとき ScriptLock が混んでいれば2秒おきに6回まで試す（`LB_HEAL.ACQ_TRIES`・11/27 は1回で lock_busy になりその日の点検が消えた）。修理は今どおり1回** | `self-heal-lease.test.js` I-H20・`health-time-budget.test.js` T4・T5 |
| I-H21 | **副作用（トリガーを足す・シートを作る・LINE・メール・attempts・sending・台帳・要約・SINCE・DONE・見送りの数、点検の health_status 追記・LB_HEALTH_PREV・悪化メール・lbNotifyDeferDailyMaint）の直前に印を確かめ、失っていれば止まる。点検は印を失った時点で以降の副作用をせずに終える（他人の印は放さない）**。dry-run も同じ | `self-heal-lease.test.js` I-H21 |
| I-H22 | **壊れた印（JSON 不正・owner/until が無い・数でない・2時間以上未来）は期限切れとみなさず見送り、lease_broken を記録**（lbNudgeDaily が固定の文でメール） | `self-heal-lease.test.js` I-H22 |
| I-H23 | **checked は段の処理が例外なく終わった後（_done）にだけ付く**。*_fail を出した段・例外を黙って握りつぶした段・読めなかった段は付かない | `self-heal-check.test.js` I-H23 |
| I-H24 | **check_id と LB_HEALTH_LAST は同じ数／Nudge は DONE が未設定の間「途中で落ちた」を出さない**（LAST > DONE かつ2時間超で知らせる） | `self-heal-check.test.js` I-H24・`self-heal-lease.test.js` I-H24 |
| I-H25 | **見送りは LB_HEALTH_SKIP に連続回数を数え、完走した点検が health_skipped を要約・台帳に出して保存できた後に、読んだ分だけ引く**（走っている間に増えた分は残す・保存に失敗したら引かない） | `self-heal-check.test.js` I-H25 |
| I-H26 | **印の owner は実行ごとの乱数（Utilities.getUuid）で check_id と別**。同じ時刻に2本起動しても互いの印を消さない | `self-heal-lease.test.js` I-H26 |
| I-H27 | **期限切れの印を持つ実行は、owner が一致しても副作用をしない（点検はその時点で終える）。副作用（点検の lbNotifyDeferDailyMaint・health_status・LB_HEALTH_PREV・悪化メール・_lbHealthSave の各書き込み・DONE、修理の各書き込み、通知の LINE とメールの1通ごと）の直前は、延長できたときだけ通す（`_lbLeaseOk`）**。DONE の後の見送りの引き算・起こすはずだった回数は、DONE の直前の延長から35分の中なので確かめない。完走した点検の後の通知は、延長できなければ送らずに次回へ（notify_code 相当の `deferred_lease`・LB_HEALTH_SKIP に数えない） | `self-heal-lease.test.js` I-H27・I-H21 |
| I-H28 | **手動・dry-run の点検（runHealthCheckDryRun・作業依頼 health）も同じ印で排他する**（dry-run も refreshPaceBoard でシートを書く）。見送ったら「問題なし」と言わない | `self-heal-check.test.js` I-H28 |
| I-H29 | **lbSelfHeal は専用のトリガーを持たず、lbNudgeDaily の最後（finally・うながしのロックを放した後）に `_lbNudgeThenSelfHeal` から1回呼ぶ**。うながしの戻り値・送信を変えない・自己修理の例外をうながし側に漏らさない・うながしの例外は今までどおり外へ出す（CEO 裁定 2026-11-23） | `self-heal-nudge.test.js` I-H29 |
| I-H30 | **印の確認は ok／busy（ScriptLock が取れない＝予約などが持っている）／lost（他人の印・期限切れ）の3つに分ける**。副作用の直前は busy なら tryLock(300ms) を3回まで試し、延長できなければその副作用をしない（点検は終える・修理は次回へ・完走の印を書かない）。**延長しないまま続けてよいのは点検の段の進行だけ**で（★印が守る範囲＝**この設計で足した書き込み**：要約・SINCE・台帳・DONE・通知・修理・WATCH_FROM・selfheal の DONE。**点検が元から行っていた書き込み**＝進行の記録 LB_HEALTH_STEP と `refreshPaceBoard` のシート書き込みは印の外で、今までどおり（設計 §2-1）。修理の入口の心拍 LB_SELFHEAL_LAST と練習の開始印は「起きた」ことを残すため印を取る前に書く）、手元で覚えている期限の残りが5分以上のとき（切ったら延長を試し、だめなら終える）。busy で終えた・見送った回は LB_HEALTH_SKIP に why=lock_busy。印を放すときはロックを3回まで試す | `self-heal-lease.test.js` I-H30 |
| I-H31 | **修理の時間の予算＝min(4分, 5分 − lbNudgeDaily にかかった時間)**（lbNudgeDaily が開始時刻を渡す）。60秒未満なら始めず LB_HEALTH_SKIP に why=no_time（entry=heal）・完走の印を書かない。予算を超えたら残りの案件は次回へ | `self-heal-repair.test.js` I-H31・`self-heal-nudge.test.js` I-H29 |
| I-H32 | **台帳 `incidents` が完全に空（getLastRow<1 かつ getLastColumn<1＝見出しの行も無い）のときだけ、印を確かめて（`_lbLeaseOk`）から見出しを書いて使い、`header_repaired` を返して LB_HEALTH_SAVE_LAST の repairs に数える**。1行でも中身がある・見出しが違うなら書かない（今どおり header_mismatch＝行の意味を変えない）。印を確かめられなければ書かない（2026-11-24 本番で空のタブのまま初回から黙っていた） | `self-heal-ledger.test.js` I-H32 |
| I-H33 | **点検の保存（`_lbHealthSave`）の結果を LB_HEALTH_SAVE_LAST に残し（newer と印を失った回は書かない。★DONE を書いていない回は印の確認を noSkip にしない＝延長できなければ LB_HEALTH_SKIP に数え翌日 health_skipped が鳴る）、次の点検が「saved=false で、DONE が信じられない（未設定・数でない・0以下・いま＋5分より先＝broken・要約の check_id ≠ DONE・completed でない）か DONE < その check_id」なら `heal_save_fail`（B・理由は列挙 `LB_SAVE_WHY`＋other／壊れた記録は broken）を出す**＝従来の悪化メールに「自己修理の台帳に保存できませんでした（理由: …）」が載る。悪化したときだけ知らせる既存の規則に従う（続いても1回）。★知らせるのは失敗した翌日の点検 | `self-heal-ledger.test.js` I-H33 |
| I-H34 | **作業依頼 `remaining {healStatus}`（`heal_status` も可・新しい op を足さない）は読むだけで、列挙・数・日時だけを返す**：LB_HEALTH_STATUS の要約（会員番号は件数だけ）・LB_HEALTH_DONE・LB_SELFHEAL_DONE・保存の結果・見送り・台帳の行（key・cls・stage・status・attempts・would_attempts・last_action・日時）。列挙に無い値は `?`。印の owner・氏名・自由文は返さない | `self-heal-ledger.test.js` I-H34 |
| I-H35 | **点検の段「自己修理の見張り」そのものが例外で落ちたら、固定の key `selfheal_watch_fail`（B・warn・facts は exception だけ）を add する**。例外の文は出さない（I-H1）。段は checked に付けない（今どおり＝その段の key を閉じない）。印を失った例外（lbLeaseLost）は add せず外へ投げる（I-H21） | `self-heal-ledger.test.js` I-H35 |
| I-H36 | **日次点検は関数の入口から `LB_HEAL.CHECK_SOFT_MS`（4分）を過ぎたら次の段に入らない（打ち切り・2026-11-28）**。打ち切った回は `health_partial`（warn・段の名前と秒数だけ）を足し、記録（health_status）と悪化のメールだけする。**要約・SINCE・台帳・DONE・部隊への要約は書かない**＝DONE の意味（最後まで来た）は変えない・自己修理は動かない・翌日 Nudge の「途中で」が鳴る（本文に LB_HEALTH_STEP・先頭「打ち切り@」で落ちたのと見分ける）。打ち切った回の LB_HEALTH_PREV は前回の数を引き継ぐ（見ていない段の key を消さない）。LB_HEALTH_STEP は先頭に `[check_id]`（＝LAST）を付けた**全部の段**の「段=開始からの経過ミリ秒」（直近6段ではない）。Nudge と作業依頼 `remaining {triggers}` は `[check_id]` が LAST と同じときだけ「この点検の記録」として扱う（前の点検の「打ち切り@」で今回の落ちたのを取り違えない）。試し実行は STEP を書かず、返り値 `steps`・`partial` を作業依頼 `health` が出す。`health_partial` は要約に載らない＝LB_TRIAGE・振り分け表・部隊の SQ_KEYS には足さない | `health-time-budget.test.js` T1〜T3・T6〜T8 |
| I-H37 | **日次点検の重い段はシートを会員ごとに読み直さない（2026-11-29）**。「会員データ」の段（`refreshPaceBoard` → `_lbCollectPace`）の全会員の走査は `_edgeWithSheetCache`＋`_edgeWithResvCache` で包む（残数の押し出し `_edgeHomeRows` と同じ包み・走査は読み取りだけ・包みが無ければ今のまま）＝顧客マスタ・予約台帳・棚卸しは1枚1回。「予約データ」の段は `debugDataHealth({ skipMembers: true })`＝②（全会員の残数）を飛ばす。点検は②の値（broken / noContract / checked）を使っておらず、`member_broken` / `member_nocontract` は会員データの段（LB_PACE_META）から読む＝判定は変わらない。飛ばすのは `opts.skipMembers === true` のときだけ（手で回す診断は今のまま全会員）。カレンダーの段は予定の題・開始を1件1回だけ取る。実測：11/29 07:52 会員データ 124.5 秒・予約データ 124.6 秒で4分の打ち切り（カレンダーは始まってもいない）。身代わり（会員70・台帳840・予定846）で シートの読み込み 会員データ 473→5・予約データ 474→1、_lbBuildHome 140→70、getStartTime 1542→846 | `health-fast.test.js` F1〜F3 |

| I-SQ1 | **保全部隊の口（/squad/*）が受け・保存し・返すのは許可リスト（`worker/src/lib/squad-schema.js`）で組み直した欄だけ。氏名・会員番号（末尾4桁も）・電話・LINE ID・予約ID・自由文を出さない。台帳の時刻は時間単位に切り下げる**。未知の key は `?`（unknown_keys に数える）・許されない facts は捨てる（facts_rejected）・重複キー・末尾のデータ・型の違う必須欄・65,536 バイト超・圧縮は丸ごと拒否して前の行を残す。Mac の台本の再構築器も同じ定義（写し）で strict に組み直す | `squad-read.test.js` I-SQ1・`gas-squad.test.js` G1-4/G1-5（会社の台本側は 90_ops/maintenance-squad/test/test-squad.sh） |
| I-SQ2 | **部隊の鍵（X-Squad-Read-Key）では予約・残数・顧客の窓口に書けない（全部 401/403）。GAS の合言葉（X-Ingest-Secret）では /squad/status を読めない**。部隊の鍵で書けるのは squad_reads の加算と、★SQUAD_REPORT="on" のときの squad_report（列挙と件数だけ・1日6件）だけ | `squad-read.test.js` I-SQ2・I-SQ9 |
| I-SQ3 | **古い（要約26時間・心拍2時間）・一度も受けていない・未完走は中身を出さない（state=stale／none）。未完走は snap_at の新しい側の印で判定（同時刻は要約）**。snap_at は received_at−2時間〜＋5分だけ受け、同じ kind で戻る値・同値で本文違いは 409（rejected に数える・理由は分けない）、同値・同本文は received_at を動かさない、壊れた未来値の行は次の正常な要求で置き換わる | `squad-read.test.js` I-SQ3（到着順の全順列を含む） |
| I-SQ4 | **SQUAD_READ="off"・鍵の欄が空・形の違う鍵・違う鍵では D1 に1回も触れない（読み書きとも）。鍵が合った読み取りの1日200回は1つの条件付き UPSERT で原子的（RETURNING が無ければ 429・例外は 503）** | `squad-read.test.js` I-SQ4 |
| I-SQ5 | **要約の組み立ては GAS の1か所（`_lbHealStatusRead`＋`_lbHs*` の検査。作業依頼の文字 `lbHealStatusText` と部隊への `lbHealStatusObject` が同じ読み取りから作る）。GAS と Worker の列挙（LB_TRIAGE の key・段・LB_ACTION_ENUM・facts・status・保存の理由・見送り・送信の失敗・報告の文）が揃う** | `gas-squad.test.js` I-SQ5 |
| I-SQ6 | **部隊のためにトリガーと Script Property を増やさない**。送るのは dailyHealthCheck（完走の印の後・開始から5分30秒以内）・lbSelfHeal（完走の印の後）・pushToEdgeLight（最後・1時間に1回・開始3分超は見送り）の中だけ。間引きと失敗の数は CacheService | `gas-squad.test.js` I-SQ6・G1/G2 |
| I-SQ7 | **要約の check_id は前進のみ**（snap_at が新しくても check_id が小さい要約は置き換えない） | `squad-read.test.js` I-SQ7 |
| I-SQ8 | **部隊の鍵は AI に見せない**：Mac の台本は鍵を `IFS= read -r` で1行だけ読み（source しない・600／親700）、ヘッダを secrets/ の下の 600 の一時ファイルで curl に渡してすぐ消し、コマンドライン・出力・記録・inbox・claude の環境（env -i）に出さない。Worker には SHA-256 だけ（入れ替え用に _NEXT） | 会社リポジトリ 90_ops/maintenance-squad/test/test-squad.sh（I-SQ8）・`squad-read.test.js` I-SQ4-4/5 |
| I-SQ9 | **部隊の報告（④）は列挙と件数だけ。GAS は心拍の応答で受け取り（ack が無いまま2時間たてば Worker が渡し直す・3回まで。GAS は同じ番号を二度送らない＝CacheService で番号を覚える）、もう一度列挙で確かめてから固定の文でオーナー（owner かつ active）へ `_lbPushOnce`（失敗はメール）で送り、結果を ack する**。SQUAD_REPORT が "on" でなければ受けない・渡さない。squad_quiet（部隊が26時間読まない・C）は read_on のときだけ・一度も読まれていなければ出さない | `squad-read.test.js` I-SQ9・`gas-squad.test.js` G3/G4 |
| I-BK1 | **`bookings`（ほか設計69 の表）を書くのは S2 では取り込み（origin ledger／calendar）と検査の保存だけ。`booking_meta.truth = 'd1'` の後は取り込みは何も書かない**（start・part・final・reset の batch の頭に見張り `BOOKING_GUARD_LEDGER`） | `bookings-import.test.js` T7-3・T7-3b、`bookings-guard.test.js` T5b-11b |
| I-BK2 | **取り込みは origin='worker' の行・origin の違う同じ ID を上書きしない**（読むだけの段で見つけたら part を丸ごと書かない `ORIGIN_COLLISION`＋UPSERT の条件 `bookings.origin = excluded.origin`） | `bookings-import.test.js` T7-2・T7-2b、`bookings-guard.test.js` T7-6・T7-7 |
| I-BK3 | **確定の batch（S3）は「印・版・状態の変更と確認・予約・引当・見張り（引当・残数・施設・トレーナー）・操作ID」を全部か無か。版の見張りは UPDATE の前に「今の版＝読んだ版」を見る。重なりの見張りは変えた行が関わる重なりだけ。最後の砦（booking_ops.primary_rid の NOT NULL）はこの batch で書いた行（write_token = op_id）だけを指す**（S2 は形 `booking-guard.js` の confirm* と本物の SQLite の検査だけ） | `bookings-guard.test.js` T3-1〜T3-4・T3c-1〜T4-2・T5-1・T5-2 |
| I-BK3b | **残数を使う paid の予約は引当なしで booked にならない。used・lent・overage・opening_used・行数が割当器の期待と違えば書かない**（見張り alloc・quota・S3 の契約） | `bookings-guard.test.js` T3b-0〜T3b-7 |
| I-BK4 | **`bookings.trainer_id` は NOT NULL。'' は occupies_trainer=0 の行だけ**（CHECK）。取り込みで担当が空の行は、過去なら '' で記録・今以降なら `no_trainer_future` で書かない（決定0218 Q-B） | `bookings-guard.test.js` T2、`bookings-import.test.js` T6-7 |
| I-BK5 | **payment_status・consumes_quota・占有2軸はサーバーが決める**。取り込んだ行は payment_status='unknown'・legacy_derived=1（CHECK で origin='worker' には許さない）。未来のオンラインは `unknown_occupancy` で書かない | `bookings-guard.test.js` T2、`bookings-import.test.js` T6-3・T6-8・T6-8b・T6-15 |
| I-BK6 | **照合は逆変換（`resv-input.js` の bookings→台帳の形）で台帳の生のセルと比べる**（順変換 `booking-import.js` を使い回さない）。書かなかった行は `skipped:<理由>`、D1 だけの行は `d1_only` | `bookings-import.test.js` T8-1〜T8-4 |
| I-BK7 | **自分が書いた予定を外すのは `ownCopyVerdict` だけ。印があるだけで外さない**（行が無い・予定ID・時刻・トレーナーが違う・値が壊れている→埋まりのまま。取消でも一致しなければ外さない）。bookings が読めなければ usable:false。★S2 は顧客・トレーナーの経路から呼ばない | `bookings-owncopy.test.js` T10-1〜T10-17 |
| I-BK8 | **取り込み・照合・比較・owncopy の応答と作業依頼の結果は件数・理由のコード・台帳の行番号だけ**（予約ID・顧客ID・氏名を返さない。例外は照合の GAS にだけ渡す `/resv/rows`）。ログに行の中身を出さない。会員の氏名・LINE ID・トレーナー名を GAS から送らない | `bookings-import.test.js` T6-19・T6-20・T12-1〜T12-5・T8-1f、`bookings-compare.test.js` T9-1b |
| I-BK9 | **作り直しの予約の入力の出どころは `RESV_CALC_SOURCE` で決め、値が無い・知らない値は ledger**（S2 ではどの経路も d1 を渡さない＝比べる窓口だけ） | `bookings-compare.test.js` T9-7 |
| I-BK10 | **truth を d1 に変えるのは `/resv/truth` だけ。最新の完了した取り込みの回の照合・比較・owncopy が全部 ok（data_rev・指紋＝final の src_fp・通し番号・カレンダーの世代が今と同じ・60分以内・取り込みの印が空）のときだけ**（見張り ready）。戻す（ledger）は S3 まで作らない | `bookings-guard.test.js` T5b-11〜T5b-20 |
| I-BK11 | **取り込みは同時に1回だけ（借りる印 booking_meta.active_run・15分）。part の中・D1 と重なる12/1 以降の booked は全部書かない（overlap_future・形を数える）。同じ回の中の同じ ID は両方書かない（送り直しの同じ行番号は重複にしない）。batch が落ちたら part を丸ごと書かない** | `bookings-import.test.js` T6-6・T6-10・T7-4・T7-5、`bookings-guard.test.js` T5b-1〜T5b-6・T5b-21 |
| I-BK12 | **④の比較：材料（calc の3入力）が45分より古い・取り込みが途中なら not_compared。差は2回続けて同じときだけ mismatch（1回だけは moved）。どちらも ok にしない** | `bookings-compare.test.js` T9-1〜T9-6 |
| I-BK13 | **カレンダー同期の印 src_rid：GAS は `LB_CALSYNC_TAG` が on のときだけ埋まりの予定のタグを読む（off なら getTag を呼ばない）。形の違う印は GAS が送らず、Worker も `BAD_SRC_RID` で世代を公開しない。差分の比較 EV_CMP と GAS の中身の印は同じ項目。★規則の版は上げない**（上げると Worker の CAL_RULE_VERSION と食い違い全員の空き枠が GAS へ落ちる） | `bookings-owncopy.test.js` T11-1〜T11-10 |
| I-BK15 | **予約の枠・台帳・振替権・キャンセルの記録を書く GAS の関数は、設計105 §3 の表（W＝Worker の確定を先に呼ぶ／R＝D1 が正本の間は断る／H＝W からだけ呼ぶ部品／—＝枠を変えない）に全部載っている**。表に無い関数が書き始めたら落ちる。W・R の配線は実装が入った関数から確かめ、S3 の切り替えの前に全部が配線済みであること（設計105・S3 実装中・I-BK14／16〜20 は検査と一緒に足す） | `gas-resv-inventory.test.js` T1-1〜T1-6 |
| I-BK23 | **GAS のモード（LB_RESV_MODE）は書き込みのロックの後に読み、知らない値・読めない・切り替えの記録（LB_RESV_CUTOVER）と合わないときは freeze（新しく枠を変える操作を全部断る）**。ledger になれるのは記録が無いか戻しが完了したときだけ、d1 は記録が dir=d1 のときだけ。ledger で書く前に Worker の truth を1回の実行で1回読み（/resv/status {light:true}）、d1 なら書かずに freeze に倒してメール、読めなければ書かない（BUSY・数える ledger_truth_unknown）。R の関数は頭（ロックの後）で断りを返す。確定の窓口への送り直しは断り（4xx の success:false＋code）では送らず、分からない（5xx・通信の失敗）だけ同じ要求で送り直し、尽きたら OUTCOME_PENDING。回数は LB_RESV_RETRY＝Worker の RESV_RETRY と同じ値。gas/ の大域の名前は重ならない（設計105 §2-2・§4-1） | `gas-resv-s3-base.test.js` M1〜M8・`gas-resv-inventory.test.js` T1-6 |
| I-BK24 | **まとめて予約と25日の自動予約は、d1 のとき会員1人の件を「回」ごとに1つの op（reserve_many）で確定する。回には同じ JST の日を1件・20件まで。回は判定→確定→予定→2回目の読み→台帳→commit を最後まで済ませてから次の回へ。判定は芯の判定だけ（custInfo._s3Judge・Worker も書き込みも呼ばない）で、同じ回で先に通した件を仮の予約（_LB_S3_PEND）として _lbResvSessions に足す（判定の間だけ）。確定・予定・台帳は判定の値だけから作る。Worker が items つきで断った件は外して残りを判定からやり直し同じ op_id、OP_REUSED・VOIDED は '#'+n、items の無い SLOT_TAKEN は1件ずつの芯へ。2回目の読みは op 単位（1件でも重なれば全部の予定を消して void）。結果が分からないときは自動予約は保留（冪等の印・お知らせなし）・まとめて予約は OUTCOME_PENDING。ledger は今の1件ずつのまま**（設計105 改訂3） | `gas-resv-s3-many.test.js` M1〜M9・A1〜A2、`gas-lock-syntax.test.js` ④-2 |
| I-BK25 | **後始末の拾い役（_lbS3Pickup）は lbCalSyncTick の最後で、モードが d1 のときだけ・書き込みのロックの中で /resv/outbox を借りる（新しいトリガーを作らない・予算60秒）。committed の op の job は外（台帳・予定・振替権・キャンセルの記録）を D1 の今の行に合わせ、当てられた job だけ ack done（台帳に足すのは Worker が作った 'W'… の会員の予約だけ・消された予定は作り直さない・人がずらした自分の予定は済みにしない）。confirmed の op は、判定の無い op は commit して当てる。判定のある op は op の全部の行で期待のカレンダーに開始終了が同じ自分の予定がちょうど1つ・他の埋まりと重ならないときだけ commit（trial・trial_hold は commit しない）、自分の予定が無ければ void、それ以外は自分の予定を消して確かめてから void。判定のやり直しはしない。決まらないまま decideMax に届けば ack needsOwner・オーナーへメール（日時・担当・op ID だけ）**（設計105 改訂4） | `gas-resv-s3-pickup.test.js` K0〜K16 |
| I-BK26 | **画面の書く操作は押すたびに UUID v4 の opId を1つ送る。GAS は画面から届く opId を _lbScreenOpId（UUID v4 だけ）に通してから書く関数へ渡す（_lbDispatch の15の case・doPost・liffApi・LP の doGet）。照会（line_resvOp）は状態だけを返し、d1 でなければ {d1:false}。画面は OUTCOME_PENDING・通信の失敗のとき同じ opId で照会し（5秒ごと・12回目から settle・18回で確認できない）、決まらない本人の押下は {opId, at, who（sub の指紋）} だけを15分覚えて次に開いたときも照会し、その間は本人の新しい予約を送らない。代行は覚えない。d1 の答えを一度も受けなければ今の照合へ**（設計105 §4-5・#41・#43〜#48） | `liff-resv-op.test.js` L1〜L15、`gas-resv-inventory.test.js` T1-8〜T1-11、`gas-resv-s3-pickup.test.js` K17 |
| I-BK27 | **切り替えの取り込み（_lbResvCalendarOnly → calendarToBooking）は未来の招待の予定を kind=trial・origin=calendar で入れる（S3 の trial_hold と同じ形・book_type 体験・channel trial_hold）。B1 と担当の予定は券 ID で1組（時刻で組まない）。券 ID が無い＝trial_no_ticket・B1 が無い＝trial_no_b1・担当の時刻が違う＝no_trainer_future で書かずに数える。照合の ok を妨げない鍵（NEUTRAL）に trial_skipped を足さない。照合は Worker と同じ条件（_lbResvCalSkipCode）で書かない予定を cal_skip:<理由> に数え、書く予定は予約 ID で D1 と1件ずつ突き合わせる（_lbResvCalCompare：cal_missing・cal_d1_only は ok を妨げる・関門③ 中1）。LP の体験は入れない（S4 の前の条件）**（設計105 改訂5 V-2） | `gas-resv-s3-trial-import.test.js` I1〜I7、`gas-trial-contract.test.js` R1〜R5 |
| I-BK28 | **cal_session と link は同じ B1 の予定の customer NULL の仮押さえ（admin_hold・trial・booked）を同じ batch で閉じる（2つ以上は STATE_CONFLICT）。閉じた行は op の控え released に残し /resv/outbox・op-detail に添える。新しい行は担当が同じなら閉じた行の trainer_event_id を引き継ぎ、印の付け替えの job（cal_b1・担当が同じで予定 ID があるときだけ cal_trainer）を持つ。GAS はその場で予定 ID で引いた予定の印（tag・lbrid）を新しい予約 ID に替え、種類ごとに done／release。拾い役は released.rid の印だけ付け替える**（設計105 改訂5 V-4 ②③） | `gas-resv-s3-sync.test.js` S6・S7、`gas-resv-s3-link.test.js` K2 |
| I-BK29 | **招待の体験の日時を変える op trial_move は kind=trial・customer NULL・channel trial_hold の行の開始・終了だけを動かす（担当は変えない・期待の開始・終了・担当のままでなければ STATE・開始を過ぎた行も STATE）。新しい時刻は見張り FACILITY・TRAINER（SLOT_TAKEN）。控えは prev.trialMoved（prev.moved は move_customer）。void は元の時刻へ戻し、同じ重なりの見張りを通す（埋まっていれば戻さず confirmed のまま）。GAS は確定 → B1 の重なり → setTime → 2回目の読み（自分の B1 は予定 ID で除く）→ 券 → commit の順。拾い役は券で決める（券が新しい時刻で予定も合う→commit／券が元の時刻→予定を元へ戻して void／それ以外は決めない）**（設計105 改訂6） | `gas-resv-s3-trial-move.test.js` X1〜X13 |
| I-BK30 | **予約の正本を d1 にするのは切り替えのコマンド（作業依頼 quotaBuild {resv:'cutover'}）の truth の段だけ（lbResvJob の truth の case は断る）。コマンドは先に記録 LB_RESV_CUTOVER→モード freeze を書いて読み直し、③の同期だけを同じ実行の印 _LB_CUTOVER_PASS と記録の段 sync の両方が合うときに ledger として通す。止まったらモードは freeze のまま。記録は書く前に読み直し、別の実行の印なら進めない。戻し（to:'ledger'）は truth が ledger なら取りやめ、d1 なら後始末0・truth=d1 のまま照合を取り直して ok のときだけ /resv/truth {to:'ledger'}。作業依頼の中で呼ぶ syncExistingReservations・_lbDwLocked はロックを既に持っていれば取らず放さない（設計105 改訂7）** | `gas-resv-cutover.test.js` CT-1〜CT-6・CT-L・CT-W |
| I-BK31 | **照合は Worker が作った行も比べる：台帳の行は D1 の origin=ledger か worker（worker の記録日時は JST の分までの文字で比べる・支払いの状態の確かめは ledger の行だけ）。d1_only は ledger の行と worker の normal・transfer。振替権・キャンセルの記録の d1_only に worker も数える。カレンダーだけの予定は 'C'… の行か、Worker の admin_hold・block・trial の行に予定 ID（B1 か担当）と開始・終了で当てる（1行に1つ）。当たらない Worker の admin_hold・block・招待の体験（channel trial_hold）の未来の booked は cal_d1_only（LP の体験は数えない）。受付を止めたまま frozenAt から90分を超えたら pushToEdgeLight がオーナーへメール（戻さない・開けない）（設計105 改訂8）** | `gas-resv-reconcile-worker.test.js` RW1〜RW6・`gas-resv-cutover.test.js` CT-8 |
| I-BK17 | **操作ID（booking_ops）の段は confirmed→committed／voided／needs_owner だけ。画面の照会は committed だけを done と答える。墓標（settle）は行が無いときだけ置き（INSERT OR IGNORE）、後から来た確定は booking_ops の主キーで batch ごと戻る（OP_REUSED）。墓標は truth=d1 のときだけ（同じ1文の WHERE で見る・ledger の間は何も書かない＝resv-op.test.js T8-10）**。照会の応答は状態だけ（予約ID・顧客IDを返さない）。★void は confirmed のときだけ・全部か無か（op の全部の行が write_token=op のまま booked）・FRESH を見ない。void の後の同じ op の確定の再送は VOIDED。ack は全部か無か（done の全部の job が running かつ token 一致・commit は confirmed のときだけ）＝void の後・借り直しの後の古い ack は何も変えない。void を受けるのは reserve 系・change（新を cancelled・旧を元の状態へ）・reassign（担当を元へ）・customer NULL の新1行の op だけ（他は NOT_VOIDABLE・控え prev から戻す＝voidPlanOf）。拾い役が決められない op は ack {needsOwner} で confirmed → needs_owner、オーナーの /resv/resolve だけが needs_owner → committed／voided（void は確定と同じ契約の batch・開始と担当が主の行と違えば MISMATCH）（設計105 §2-3・§4-1・S3 実装中：/resv/op はいま合言葉だけ） | `resv-ops.test.js` C-6・R-3・H-5・U-5・H-7・M-3、`resv-outbox.test.js` O-5・O-8〜O-11b、`resv-op.test.js` P-1〜P-6・T8-0〜T8-9・T14-1、`resv-void.test.js` T21-2・T22-1〜T22-5・T23-3〜T23-5・T24-1・T24-2、`resv-ack.test.js` T21-3〜T21-8・T23-1・T23-2・T24-3・T24-3b・T24-3c・T25-4、`resv-confirm.test.js` T16-1〜T16-4 |
| I-BK19 | **確定（/resv/confirm）と void は、引当と枠を今の作り直しと同じ組み立て（clearGenerationStatements→quotaUpsertStatements(gen=読んだ source_version)→引当の全部の入れ替え→markBuiltStatement）で同じ batch に書き、source_version を進めない。期待の値（引当の集合の指紋・枠ごとの used／lent／overage・パックの used／opening_used・行数）は同じ build の結果から1か所の allocExpect で作り、見張り ALLOC・QUOTA が最後の状態と比べる**。範囲は GAS の作り直しと同じ規則（記録開始月〜当月+2 と全部の予約の最も先の月・rebuildRange）。★設計105 §2-4 の「差分だけ入れ替える」は未実装（いまは全部の入れ替え・正しさは見張りが守る・書き込みの量は §6）。引当を作り直す op は reserve 系・cancel・change・undo_sdc・link・cal_session・move_customer（2人・移す元が先）、作り直さないのは reassign・customer NULL の op。★truth=d1 の /quota/rebuild は予約の入力を bookings から作り（本文の予約は写しの入れ替えだけ）・会員の版を確定と同じ3文で進めて見張り（REV_CONFLICT）・読んだ truth を見張る（TRUTH_CHANGED）。truth=d1 に GAS のモードが d1 でない押し出しは RESV_MODE_MISMATCH（何も書かない・設計105 §2-2 ③）。計算の入力の出どころは truth に従い（loadCalcInput の既定・読めなければ答えない）、truth=d1 の間 /quota/build は書かない（TRUTH_IS_D1） | `resv-rebuild-d1.test.js` RB-1〜RB-9、`resv-ops.test.js` T15-ops・C-2・U-2・S-1・M-1、`resv-confirm.test.js` P-1・P-5・T3b-1〜T3b-3・T7-4・T7-16・T15-1、`resv-void.test.js` T22-1 |
| I-BK21 | **確認中の会員は次の確定を受けない**：同じ会員の別の op が confirmed／needs_owner のまま残っていれば、確定の batch の見張り PENDING（0055_booking_s3）で戻す（PREVIOUS_PENDING・何も書かない）。void・ack・拾い役の commit はこの見張りを通らない。残数を使う新しい予約に月額・チケット・ペアの引当が無ければ NO_REMAIN（書かない）・振替は D1 の有効な振替権を同じ batch で使い、先に使われていれば STATE で戻す。取消は前日17時を Worker も GAS と同じ写し（BookingRules.js と booking-rules.js の区間が1文字も同じ・規則の版 LB_RESV_RULES_VER）で判定し、GAS の値と違えば OUTCOME_CHANGED（何も書かない）。当日の取消（振替でない）は振替権 'TC'+予約ID を同じ batch で付与・キャンセルの記録は batch の後（設計105 §4-1）。move_customer は移す元と先の2人とも見る（op の行の customer_id は先・元は控え $.prev.moved.from） | `resv-ops.test.js` C-5・M-2、`resv-confirm.test.js` T25-1・T25-1b・T25-2・T26-1・T7-7・T7-12・T7-13・T7-15・T18-2、`resv-cancel.test.js` T18-1・T7-20〜T7-29・T25-3、`booking-rules-drift.test.js` D-1〜D-3・T18-1・T18-3 |
| I-BK22 | **outbox の job は1つの条件つきの文で借りる（pending で next_at が来た／running でリースが切れた）。借りると新しい lease_token・attempts+1、op が confirmed なら決めるリース（10分）・committed なら当てるリース（5分）。committed の job で attempts が上限（3）に届いたものは借りずに dead。needs_owner・voided の op の job は借りない。member-lag は会員の ledger の job の dead とリースの切れた running だけを pending に戻す（リースの有効な running は触らない）。outbox-retry は dead を全部 pending に（payload の retries を+1・7以上は長期化）。戻し（truth→ledger）は outbox に pending／running／dead が無く・確認中の op が無く・最新の照合が ok で D1 の予約の最後の変更と切り替えの後のときだけ**（回数は RESV_RETRY だけが正・設計105 §4-1「回数の表」・§4-3・§5-3） | `resv-outbox.test.js` O-1〜O-4・O-6・O-12〜O-18b |

| I-LW1 | **公式 LINE の受け口（/line/webhook・設計72）は署名（X-Line-Signature・生のバイト列の HMAC-SHA256・定数時間）が通るまで処理も転送もせず、D1 に触れない**。鍵 `LINE_CHANNEL_SECRET` が無ければ 503。空の events（検証）も D1 に触れない | `line-webhook.test.js` W1 |
| I-LW2 | **Worker が自分で処理するのは、要求の全イベントが「テスター名簿（line_body_testers）かつ `LINE_BODY_WORKER_ONLY`（SHA-256(塩＋customer_id) の1つ）に一致する1人（オーナー）の体重のイベント」のときだけ**（2026-11-29 オーナー指示「絶対オーナー以外に反映されないように」）。スイッチ・トークン・ONLY のどれかが無い／形が違う・解決の失敗・webhookEventId なし・他人のイベントが1つでも混ざる → 全員を GAS へ | `line-webhook.test.js` W3・W8 |
| I-LW3 | **オーナーの体重以外の要求は、受け取った本文のバイト列を1バイトも変えず（Content-Type・X-Line-Signature も LINE のまま）応答の前に GAS へ転送し、GAS が success:true なら 200・それ以外は 500（LINE の再送に任せる）**。Worker はそのとき reply も push もせず、D1 に受付も本文も置かない（D1 が全部使えなくても届く）。1回12秒・打ち切り以外の失敗は1回だけ送り直す | `line-webhook.test.js` W3・W5・W2b |
| I-LW4 | **オーナーの体重のイベントは、受付（line_wh_seen）を D1 に確定してから 200**。同じ webhookEventId は1回だけ処理。処理の開始は open→processing の条件つき UPDATE・完了は state='processing' を条件に（lost の後は late_done）。D1 が使えなければ本文そのまま GAS へ | `line-webhook.test.js` W2・W2b・W2c |
| I-LW5 | **返信の値は GAS の d1 経路と同じ**（gas/MealAi.js の元のコードを vm で動かして突き合わせる）：送る文の数・文・タップの postback（data・label・displayText）・入力カードの見出しと前回（日付は M/D に直して）。記録の返事は Worker ではカードで、**altText が GAS の文と一字一句同じ**。カードの中の数字は altText と同じ値。**見た目（色・形・M/D・記録のカード・前回比の色・カルテへのボタン）は Worker だけの新しい版**（2026-12-02 オーナー決定。GAS の meal-ai は SCOPE=members 以降は会員に返事をしない＝GAS は変えない・反映不要。SCOPE が members でない間は、オーナー以外は GAS の今の見た目のまま）。前回比の色は会員カルテと同じ判定（目標体重＝ヒアリング→目標線。読めなければ中立・返事は止めない）。Flex は LINE の形と上限の内（知らない項目なし・altText 400字以内・bubble 10KB 以内・uri は https）。その他の違いは前回値の出所（D1 の今の答え）・二度押しの判定（1文の UPSERT）・待ちの鍵（customer_id）だけ | `line-webhook.test.js` W4・W4b・W4c・W4e・W4f・W4g |
| I-LW6 | **体の書き込みは `/body/write` と同じ `bodyWrite` を通る**（I49・I51・body_requests の冪等）。失敗・REQ_REUSED を成功と返さない・二度押しの印を外す | `line-webhook.test.js` W4・W4d、`body-d1.test.js` |
| I-LW7 | **転送の結果は必ず数える（成功も・往復の ms を perf の 転送 に）** | `line-webhook.test.js` W5 |
| I-LW8 | **新しい表・console・状態の口・警報の文に LINE ID・氏名・メッセージの本文・体重の値・customer_id（`line_body_*` を除く）・ONLY の値・whToken・鍵を出さない**。テスターは GAS が customer_id だけを送る | `line-webhook.test.js` W7、`gas-line-testers.test.js` G1 |
| I-LW9 | **警報・開通の知らせの宛先は ONLY に一致する1人（オーナー）の LINE だけ**（0人・2人以上・ONLY なし → 送らない・alert_fail）。種類ごとに6時間に1通・1日4通・送れなければ間引きを消費しない・同時の見回りでも1通。★見回りそのものの停止を GAS の日次点検が見る（`line_webhook`）のは後続（未実装） | `line-webhook.test.js` W9 |
| I-LW10 | **段C：`LINE_BODY_WORKER_SCOPE` が厳密に "members" のとき、Worker が処理するのは customers の LINE ID がちょうど1行に当たり（＝会員登録が済み・verified の行だけに LINE ID が付く）、contract_status に「退会」「統合済み」を含まない会員（ONLY のオーナーは状態を問わない）の体重のイベント**（2026-12-15 オーナー決定：休会・契約終了 expired・空も記録する）。判定は `lib/line-body-status.js` の1か所。退会・統合済みは対象外＝GAS へ転送（GAS も体重は処理しない＝スタッフが読む）。それ以外の値・未設定は I-LW2（オーナーだけ） | `line-members.test.js` M1・M6・M8 |
| I-CS1 | **契約状況（customer_line_map G列）は pushToEdgeLight（15分ごと）の先頭で「上げるだけ」の同期を受ける（設計88）**：verified・顧客IDの verified 行が1つ・値が空欄か expired の行だけを、3時の syncContractStatus と同じ判定（`_lbContractWantStat`）で active にする。下げない・suspended／統合済みは触らない・移行ギャップと契約シートが読めないときは書かない・書く直前に読み直す・上げる前に lb_contract_all を捨てる。同じ実行の customers 段で D1 へ（体重 I-LW10 が通常15分以内に使える）。`LB_CSTAT_UP_LAST` に数える | `contract-status-upgrade.test.js` ①〜⑦ |
| I-LW11 | **段C の LINE の書き込みは、書く瞬間に「その LINE ID がこの customer_id で受け付ける状態（退会・統合済みを含まない・`lineBodyStatusSql`。オーナーは問わない）か」を同じ batch の見張り（line_guard）で確かめる**。違えば巻き戻し失敗の文（古い customer_id に書かない）。処理落ちの知らせの印（ev:）は書き込みと同じ batch で消す | `line-members.test.js` M4（M4-3〜M4-5）・M5-3・M5-4b〜d |
| I-LW12 | **段C の転送にはすべて `edge=members` を付け、GAS の handleLineWebhook はその要求で meal-ai を呼ばない**（体重は Worker だけ・二重に返信しない）。follow・vac は今どおり | `line-members.test.js` M1-3・M3・M6-1、`gas-line-members.test.js` G1 |
| I-LW13 | **段C の待ち（決定0230）**：「体重」で待ち w（5分）。待ちの間の数字だけ（20〜250）は体重。待ちの間の体重に読めない文は fwd（Worker は返事をしない・待ちは転送の前に消す）。記録・タップの記録・完了で待ちを消す。待ちなしは小数か kg 付きだけ。処理が落ちたら本人へ1回だけ push（送る直前に LINE の印が受けたときと同じときだけ） | `line-members.test.js` M2・M5 |
| I-LW15 | **段C の待ちは3つ（2026-12-02 本番で体重を上書きした不具合の後）**：w＝「体重」の後（I-LW13）／**f＝体脂肪率のカード（［記録する］ma=askfat で立てる）＝その間に打った数字（3〜60）は体脂肪率・範囲外は書かずに GAS へ**／**a＝問いの待ち（体重を記録して「体脂肪率も記録しますか？」を出した後）＝体脂肪率にも読める数字（3〜60）は書かずに GAS へ（判定できない＝書かない）・kg 付きと体脂肪率に読めない数字は体重の打ち直し**。a を立てられなければ問いを出さない。f・a の間に書かなかった数字では待ちを消さない（転送の失敗→LINE の再送でも体重に落ちない）。その数を line_wh_stat の `num_hold` で数える。振り分け（応答の前）の待ちと処理のときの待ちが違えば書かない（取った待ちは戻す・失敗の文）。5分で切れた後は待ちなしの規則（決定0230）。段A（オーナーだけ）は今のまま | `line-members.test.js` M8 |
| I-LW14 | **統合のときの体の記録の付け替えはキュー（body_reassign_queue）に積み、見回りが同じ batch の見張りで確かめてから移す**：積むのは統合の関数だけ（書き換えの前・積めなければ統合を止める）・D1 の from の LINE とシートの完全一致（違えば D1_LAG）・同じ from を別の行き先へは拒む・種類の違う依頼は合流しない・移すのは origin='d1' だけ・from に有効な LINE が無い（有効＝LINE ID があり、I-LW10 と同じ判定で受け付ける状態＝2026-12-15 から契約終了・休会も含む）・証拠（link＝to の LINE の印／members＝from が統合済み）・終わりまで辿る（輪・枝分かれは stuck）・取った見回りだけが移す | `body-reassign.test.js` R1〜R4（R3-5〜R3-7）、`gas-line-members.test.js` G2・G3 |
| I-PAY1 | **支払い（設計75）：額を決められない行・支払い方を決められない行は `unpaid`（未払い）にしない（`check`）。締めは先払い（決定0226）：月額の M月分は前の月の17日（自動・18〜27日は再引き落とし待ち retry_wait＝オーナーだけ・28日 0:00 から unpaid）／25日（振込とその他・26日 0:00〜末日は確認待ち owner_check＝オーナーだけ・翌月1日 0:00 から unpaid）。チケット・入会金は開始日の月の締め。支払い方の許可の一覧は前後の空白を落とし NFKC でそろえた完全一致だけ（途中の空白は別の値）。2026-12-01 から 17日＝クレジット継続・口座振替／25日＝クレジット単発・クレジット単発（次回）・ペイペイ・現金・振込。「支払い済み」「初回支払い済」・空欄は check** | `pay-due.test.js`（T1・T1b・締めの日の境目・本番の一覧の値ごと・表記ゆれ・配線）・`pay.test.js`（入口から：許可の一覧が空なら unpaid 0） |
| I-PAY2 | **calcContracts・calcMeta・paySnapshot が同じ batchId で揃い45分以内でない月・列の地図が無い月・スナップショットの月の数が無い月は、未払いを1件も言わない。スナップショットに無い契約行（完全同期まで残る古い idx の行）は数えない・行数が合わない会員は check** | `pay-due.test.js`（門・順1）・`pay.test.js`（T3・T3b・T3c） |
| I-PAY3 | **`pay_marks` は追記だけ（取り消しは undo を足す・undo の undo はしない・2つ目の undo は表で断る）。払われるはずの額は表に保存せず契約の写しから毎回出す** | `pay.test.js`（T4・T7 CHECK と UNIQUE）・`pay-due.test.js`（還元の規則） |
| I-PAY4 | **付けた記録は同じ指紋・同じ額のときだけ効く。resolve・carry は系列の根まで有効なときだけ効く。効かなくなった記録はオーナーが resolve か dismiss で解くまで仮の行（check）として出し、その間の同じ種類の新しい行は unpaid にしない。会員の統合（prepare→シート→commit・取り消しなし）で済は外れず、保留の間は両方の会員が check** | `pay-due.test.js`（T4 還元）・`pay.test.js`（契約を直した後・一括・統合・安全網）・`gas-pay.test.js` G6 |
| I-PAY5 | **トレーナーが付けられるのは店頭（現金・PayPay）で、unpaid か open の行・見られる会員だけ。トレーナーに返すのは unpaid の行（額つき）とやることだけ（check・open・済・他の会員・合計は返さない）。トレーナー向けは PAY_TRAINER が 'on' のときだけ** | `pay.test.js`（ポップアップ・p_flags・p_markStore）・`liff-pay.test.js` |
| I-PAY6 | **customer・guest から p_* に届く道が無い（許可表に載せない）。応答は役割ごとに組み立て、customer・guest の REDACT にも payAmount・payTotal・todoBody・methodRaw を足す。停止スイッチ PAY は 'on' 以外で 503（/pay/snapshot・/pay/merge も）。2026-12-01 から本番は PAY だけ on・PAY_TRAINER は書かない・画面の PAY_UI_ON は false（?pay=1 のオーナーの端末だけ）** | `pay.test.js`（T5・停止スイッチ・本番の設定の固定） |
| I-PAY7 | **`calc_meta` に支払いの鍵を足さない。支払いの写しは /pay/snapshot（ingest の種類でない）で、世代を進めない。GAS では独立の段で、計算入力の4つが送れた回だけ同じ batchId で送る・失敗しても既存の入力を止めない** | `gas-pay.test.js` G2・G3・G5・`pay.test.js`（T3c） |
| I-PAY8 | **ログ・点検・端末の保存に氏名・やることの本文を出さない（p_ の失敗は action と INTERNAL だけ・端末にはハッシュと日付だけ）。GAS が送るのは customer_id・行の鍵・月ごとの数だけ** | `pay.test.js`（T9）・`liff-pay.test.js`・`gas-pay.test.js` G1 |
| I-PAY9 | **スナップショットは回ごとに丸ごと切り替え、期待の件数が全部そろった回だけを読む（途中のかたまり・件数の違い・古い回の遅れた final では切り替えない）** | `pay.test.js`（T3c）・`gas-pay.test.js` G2 |
| I-PAY10 | **（設計75 §16）中身の指紋が今のデータの回（`sync_state.paySnapshotData`）と同じで、その回の件数が期待どおり揃っているときだけ、行を入れずに `paySnapshot` の印だけを新しい回へ進める（条件付きの1文・データの回が入れ替わっていれば0行で今までどおり入れる）。読む側は門（3つが同じ回・45分以内）を今のまま通し、行はデータの回から引く。final は印もデータの回も「今より新しいときだけ」進め、掃除はその回がデータの回になったときだけ・1つ前のデータの回を残す。GAS は送った・印だけ・PAY off・切り替えなし・失敗を `LB_PAY_SNAP_STAT` に数え、日次点検に1行（PAY off でない日に0回なら warn）** | `pay.test.js`（T3d）・`gas-pay.test.js` G7 |
| I-TASK1 | **（設計113 の写しの印 hubMoved の後は古い窓口が書かず、hubImportDone の後は読み出しもタスクを返さない＝I-HUB9）共通のタスク（設計75 改訂16）：宛先 member の項目は会員の画面・会員向けの窓口・トレーナーへの読み出しのどこにも出ない（今回）。全部の書く窓口（p_taskSave・p_taskDelete・p_taskDone）が task を読み直し、audience=trainer・recurrence=monthly・author=owner・生きている・見られる会員でなければ断る。作った後に customer_id・audience・recurrence・valid_from は変えない** | `pay.test.js` の T-TASK 節（member の行の全窓口拒否・popup／ownerList／flags の除外・会員向けの窓口のコードに shared_tasks の SQL が無い） |
| I-TASK2 | **shared_task_marks は追記だけ。1つの回に生きた done は最大1つ（二重の done は 409・2つ目の undo は表の部分 UNIQUE で断る）。期間の外・消した task には書けない。回は JST の当月** | `pay.test.js` の T-TASK 節・T7（CHECK） |
| I-HUB1 | **タスク連携（設計113）：会員の画面・会員向けの窓口は hub_* を1本も読まない。t_* は許可表で customer・guest に載せない（全 action が 403）。REDACT の customer・guest に taskBody・taskNote（二重の守り）。hub_ の表を SQL で触るのは `routes/task-hub.js` だけ** | `task-hub.test.js`（H1：会員で t_* 全部 403・src の SQL の表名を抜き出して task-hub.js だけ） |
| I-HUB2 | **hub_events は追記だけ（コードに UPDATE・DELETE が無い）。hub_occ.state を変えるのは `transition()` の1か所（events＋occ＋通知を1つの batch・条件は rev と state・通知は `last_event_id` が自分の event のときだけ）。同じ rev の2つ目は 409 STALE・履歴の数＝状態の変わった数。続く文（他の宛先の消し込み・通知）も全部 last_event_id が自分の event のときだけ効く（負けた遷移は何も残さない・関門② 重1）。同じ clientReqId の再送は先に読んで replay・batch の UNIQUE 失敗も読み直して replay（500 にしない）** | `task-hub.test.js`（H2：UPDATE hub_occ SET が1か所・古い rev の transition は何も書かない・再送は replay） |
| I-HUB3 | **閉じていない回は、日付・月の条件なしで全部の読み出し（t_home・t_flags・t_member・t_list・オーナーの一覧・朝のまとめ）に出る。閉じたかは isClosed／CLOSED_SQL の1式だけ。hold でも読み出しは出る。回の作成は失わない（決定0308：束ねる定義〔毎日・毎週でお金契約でない〕は止まっていた日を今日の1回に「止まっていた n回分」として作り・前の未済は merged で束ねた先に数が出る／束ねない定義〔お金・契約・毎月〕は gen_through から1つずつ全部・1回の上限を超えた分は次の見回り）** | `task-hub.test.js`（H3：70日前の未済が全部の読み出しに出る・束ね：40日止まった後の今日の回と n・お金契約は全部作る）・`task-hub-import.test.js`（前月の未済が open で戻る） |
| I-HUB4 | **お金・契約（needs_confirm=1）は担当の済で閉じない（依頼者の確認済みでだけ閉じる・束ねない・期日を延ばさない・期限切れはオーナーの朝のまとめにも）** | `task-hub.test.js`（H4） |
| I-HUB5 | **遷移の表（`lib/task-hub.js` checkOp）に無い操作は 409 TASK_TRANSITION・出来ない人は 403 TASK_WHO。取り下げは依頼者（依頼者または担当が退職ならオーナーも）で理由必須。差し戻しは依頼者で理由必須。後回しは明日以後の日付が必須。担当は取り下げられない** | `task-hub.test.js`（H5） |
| I-HUB6 | **期日を延ばすのは、担当が在籍の trainer（オーナーでない）・calendar_id あり・お金契約でない・readCalendar が usable:true で期日の日に出勤（effect=shift）が無く、14日以内（地平が短ければ地平の終わりまで読み直す）に次の出勤があるときだけ。見回りが期日の前日 6:00 以後に1回だけ決めて due_eff・due_basis に書く（以後読み直さない）。usable:false は決めずに再試行し、期日の 9:00 を過ぎたら unknown（延ばさない・holiday_unknown を理由別に数える）。usable:false の予定0件を休日と読まない** | `task-hub.test.js`（H6） |
| I-HUB7 | **LINE の文は `hubText` だけが作り、各件から読む鍵は body（60字で切る）と due だけ（会員名・ID・状態の語・金額が入らない・代わりの文に本文を入れない・5件まで・1,000字を超えたら件数だけ）。中身は `itemsFor` が選んだ「宛先が担当か依頼者の回」だけ（オーナーの全体は件数だけ）。送信権は1文の UPDATE で、宛先が今もその回の宛先であることを同じ文の条件で確かめる（担当替え・取り下げ・引き受けの batch は旧宛先への pending を skipped(changed) に）。送り直しは同じ再送キーで 5xx・通信の失敗・sending 10分超だけ・tries<3 かつ retry_deadline（作成＋6時間）の前。200 と 409 は sent・400／401／403／404／429 は failed。月の枠は即時が70%まで・全体で枠に達したら朝のまとめもオーナー宛て以外止める（skipped(quota)）。上限の後もオーナー宛ての朝のまとめは1日1通送る＝天井は C＋31 通** | `task-hub.test.js`（H7①〜⑦・朝のまとめ） |
| I-HUB8 | **見回りは毎回 hub_stat の cron を進める。/quota/status?taskhub=1 はモードと入った時刻・最後の見回り・前日の通知の state×reason・届かない人・回の作成の遅れ・上限・担当なし等の数だけ（名前・本文なし）。GAS の日次点検の段「タスク」が、見回り30分超・hold・importing 30分超・前日の failed・前日の skipped(scope)（範囲の外の人宛てで送らなかった数・2026-12-22）・届かない人・遅れ・上限を warn（taskhub_warn・読めなければ taskhub_check_fail）** | `gas-taskhub-check.test.js`（G2-11 skipped(scope)）・`task-hub.test.js`（状態の口・H11b） |
| I-HUB9 | **写しの印 hubMoved の後は、古い窓口（pay.js の taskSave の INSERT・UPDATE・taskDelete・taskDone の done・undo）の SQL が同じ1文の中で印の無いことを確かめて1行も書かない（409 TASK_MOVED）。写しは印の後に走り、同じ task_id・何度流しても同じ・途中で止まっても次の見回りがやり直す。写し終えたら hubImportDone。古い読み出し（trainerTasks＝p_popup・p_flags・p_ownerList）は hubImportDone の後だけタスクを返さない（importing の間は今どおり出る）。印は2つとも消さない** | `task-hub-import.test.js`・`task-hub.test.js`（H9）・`pay.test.js`（T-TASK：印が無い間は今と同じ） |
| I-HUB10 | **回を見てよいか（canSeeTask：オーナーは全部／トレーナーは担当・依頼者・まだ誰も取っていない全員宛ての範囲の中・会員に紐づき canSeeCustomer が真）と、会員の名前を出してよいか（canSeeCustomer）を分ける。会員に紐づく依頼で担当（one）がその会員を見られなければ 400 ASSIGNEE_CANT_SEE** | `task-hub.test.js`（H10） |
| I-HUB11 | **スイッチの読み方は hubMode の1つだけ：印なし＝closed（値が owner／pilot／on なら最初の見回りが印を置く）／印あり・Done なし＝importing（t_* は 503）／両方あり＝値が厳密に owner／pilot／on ならその値・それ以外は hold。closed の見回りは何もしない（値が開いていれば印を置くだけ・照会は owner 以上で1日1回）（読み出しは全員・書き込みはオーナーだけ・回の作成と朝のまとめは止める・通知は skipped(mode)・既にある pending も送る瞬間に skipped(mode)）。owner は画面を使えるのがオーナーだけ・pilot はオーナー＋TASK_HUB_PILOT。**★宛先（作る・担当替え・定義の担当・全員宛て・全員それぞれ・くり返しの回）は範囲で絞らず在籍の全員（2026-12-22 直し1）：範囲の外の人宛ても作って残し、その人への LINE は sendOne が skipped(scope)（本文は出ない・送り直さない）・範囲が広がれば本人の画面に出る。朝のまとめは範囲の中の人だけ** | `task-hub.test.js`（H11・H11b：owner で t1 宛て・全員宛て・全員それぞれを作れる・通知5行が skipped(scope)・送信0通・状態の口に数・pilot に広げると本人の一覧に出る・名簿の外への担当替えも skipped(scope)） |
| I-HUB12 | **入口：t_* は認可・D1 より前に closed・importing を 503（印が読めなければ 503）・書き込み（t_save・t_act）は Origin の完全一致と ID トークンの発行から1時間以内・役割の写しが古ければ 403 ROLES_STALE（正規表現に t_）・許可表の後に範囲の外は 503 TASK_HUB_SCOPE・hold の書き込みはオーナー以外 503 TASK_HUB_HOLD・例外のログは action と INTERNAL だけ** | `task-hub.test.js`（H11・H12） |
| I-HUB13 | **本文に会員の名前が入っているかの判定は1つの規則（名前を NFKC→姓を最初の空白の前で切り出す→各々と本文から空白を除く→氏名全体か姓〔どちらも2字以上〕が含まれれば真・名だけ・読み〔かな〕は照らさない）。画面（liff/tasks.js）は［送る］の1回目で名前を塗り［このまま送る］に（止めない・説明文なし）、Worker は数えるだけ（name_in_body）** | `task-hub-name.test.js`（同じ表を Worker と画面のソースから取り出した関数に流す）・`liff-tasks.test.js` |
| I-BI1 | **過去の体重の取り込み（設計77・作業依頼 bodyImport）は、会員ID＋体重の表を公開リポジトリ・job.json の args に載せない**。job.json には表のファイルのバイト列の SHA-256（args.dh）と読み取りの鍵のハッシュだけ。表は CEO が `POST /jobs/<id>/run` で直接送り、Worker は鍵の SHA-256＝_rk かつ本文の SHA-256＝dh のときだけ動く（鍵の形は D1 より前・比較は safeEqual）。本文の外側は {v,salt,rows}・塩は16進32桁以上（短い塩は公開のハッシュから総当たりで戻せる）。書く（?commit=1）のは args.write===true の依頼だけ・既定は dry-run（write の無い依頼は dry-run で閉じる）。本文は上限つきで読む（Content-Length が無い・偽りでも64KB超で読むのをやめる）。手元の道具は作業フォルダが git の作業ツリーの中なら止める | `body-import.test.js` 1-1〜1-18・2-1〜2-6・5c-1〜5c-3 |
| I-BI2 | **取り込みの commit は D1 の batch 1つ＝全部か無か（I49）**：誤りが1件でもあれば1行も書かない（422）。batch の中で「依頼をまだ自分が持っている（running・claimed_at が自分）」「いちばん新しい verified の凍結が判定と同じ」「全会員が在り統合済みでない」「入れる日に生きている行が無い」を見張り、どれかが崩れたら全部巻き戻して依頼を pending に戻す。verified の凍結が無ければ取り込まない | `body-import.test.js` 3-6・4-1〜4-7 |
| I-BI3 | **取り込みは既存の日を書き換えない**：その日に生きている行（いちばん新しい verified の凍結の sheet 行＋d1 の行＝読み手 `bodyRows` と同じ範囲）が1つでもあれば飛ばす（同じ値は DUP・違う値は SAME_DAY）。同じ表・別の依頼で何度流しても増えない。入れる行は origin='d1'・source_raw='import:self'/'import:inbody'・entered_by='import'・client_req_id='imp:<依頼>:<行>'。body_requests は使わない（channel の CHECK を変えない） | `body-import.test.js` 3-2・3-5・3-8〜3-13 |
| I-BI4 | **取り消し（bodyImportUndo）は entered_by='import' かつ client_req_id が 'imp:<その依頼>:' で始まる生きている d1 の行だけを deleted_at で消す**（LIKE を使わない＝_ が当たらない）。GAS の claim は bodyImport・bodyImportUndo を受け取らない | `body-import.test.js` 5-1〜5-6・1-10・1-11 |
| I-BI5 | **取り込みの結果に氏名・フルの会員ID・体重の値・日付を出さない**（件数・理由・行番号・会員の下4桁だけ・4字以下の ID は * だけ）。例外の文も固定の語だけ | `body-import.test.js` 3-7・5b-1 |
| I-TRL1 | **記録者（トレーニングログの更新 D2・2026-12-03 オーナー）＝回の `karte_tr_sessions.author_trainer_id`**。書くのは Worker の3経路だけで、どれも要求の中身からではなく本人確認の `c.who.trainerId`（trainers の行＝trainer/owner だけ・canSeeKarteShared）：`k_addTraining`（手入力。AI の振り分けの下書きを確かめて保存するのも同じ入口）・`k_importDay`（過去分の取り込み）＝保存したトレーナー（オーナーが代わりに保存すればオーナー）。`k_editTraining` は古い行から写す＝**直しても記録者は元の人のまま**（直した人は控え karte_revisions の changed_by にだけ残り、画面には出さない）。画面はトレーナーの日別の記録（**畳んだ各日**）・指導の履歴の各項目（枚の author_trainer_id）・概要と記録の画面の「直近の指導」に「記録者 ◯◯」（`recorderText` 1つ・2026-12-03 オーナー「記録者の名前を載せて」）。**表示名はサーバーが返す `author_name`（k_training の各回と1件の読み直し・k_notes の各枚・k_summary の lastNote＝trainers の表示名を相関副問い合わせで・名簿に無ければ NULL）を先に使い、無いときだけ画面の名簿 `state._allTrainers` → 「トレーナー」・空は「不明」**（★2026-12-04 本番の不具合：名簿はカルテでは読まれず＝読むのは未登録客の予約枠の画面だけ、全員「トレーナー」に落ちていた）。**見出しの「担当 ◯◯」（k_summary の `customer.trainerName`）と取り込んだ体の注意の書いた人（k_safety の `healthNotes[].byName`）も同じ順で落とす（2026-12-04b）**。**会員のカルテ（buildMemberKarte）は回の一覧の同じ1本の文で trainers を LEFT JOIN し、表示名だけを `training.sessions[].trainerName` で返す**（ID は返さない・名簿に無ければ null＝会員の画面は出さない）。会員の画面とお客様の見え方は同じ部品で畳んだ各日に「担当 ◯◯」（辞書 mk_by）。それ以外の「担当」は会員の担当（customers.default_trainer_id）の語 | `karte-training-edit.test.js` E40・E6／`liff-karte-trlog-step1.test.js` D2／`liff-karte-recorder.test.js` R1〜R3・R5（名簿なし）／`karte-recorder-name.test.js` N1〜N5／`liff-karte-recorder.test.js` R6（担当・体の注意）／`member-karte.test.js` 19／`liff-member-karte.test.js` 17 |
| I-TRL2 | **記録の画面（今日の記録・直す画面＝同じ部品）の指の操作（設計79・2026-12-03 オーナー）**：①種目の行・セットの行は左へ滑らせて幅の半分を越えて離したときだけ消す（横 12px 超かつ横が縦の1.5倍超で初めて「滑らせた」・それまでに縦／右へ8px 動いた・画面が動いた・端 20px・端末のキーボードが出ている・長押しで浮いている・送信中／結果待ち＝何もしない）。開いた枠のメモの欄・入力欄（セットの行の外）から始めた指は種目を消さない。**自前のキーパッドが出ている間（設計101・2026-12-12 オーナー）は、セットの行だけ・入力欄の外（番号・前回・✎）から始めた指だけ受ける**（種目ごとは消さない・滑らせ始めに欄のフォーカスを外さない・キーパッドは開いたまま打っていた同じセットの同じ欄へ戻る）。**消したセットが打っている欄のセットならキーパッドを閉じる**（打った値は消したセットに残り元に戻すで戻る・その欄の change は出さない＝休憩を数え始めない／止めない）。［元に戻す］は pointerdown/mousedown を止める＝押してもキーパッドを閉じない。②**画面全体の左右スワイプ（戻る・進む）は種目とセットの行（.k-sw）・切り替えの検索・休憩の帯・元に戻すの上では起きない**（行の削除と同じ指を取り合わない）。③touchmove を止める受け口は一覧を作った時から非 passive で置き、止めるのは滑らせている間だけ。行の前の要素は touch-action:pan-y（縦のスクロールは残す）。★消す手段はこの左へ滑らせる操作だけ（2026-12-03 オーナー：［外す］・✎ の中の「このセットを消す」は置かない＝`liff-karte-suggest.test.js` G6・`liff-karte-training-edit.test.js` L33・`liff-karte-ui-polish.test.js` U2・`liff-karte.test.js` 14-13）。④元に戻すは画面の下に5秒（UNDO_MS）。**消したとき（種目・セットを左へ滑らせて消す）だけ出す。足す・切り替え（⇄）では出さない。位置は見える範囲の一番下（キーパッドの間はその箱のすぐ上）に細く（見た目 32px・押せる高さ 44px）・紺の見出しや打っている欄に重ねない（設計96・2026-12-09）**。形（種目名とセット数の並び）が変わったら捨て、戻すのは消した同じオブジェクトだけ（二重・別の種目に入れない）。⑤種目の切り替え（⇄＝種目名の横の小さな印・押せる範囲 44px。名前を押すと今までどおり閉じる）は選んだ1つの種目の名前だけを替える（セット・メモ・印はそのまま・srcRenamed を付けない・古い名前の regPart を外す）。同じ回の種目へもまとめずに並べる。ログインの取り直しの退避に「足す」の欄を載せない | `liff-karte-trlog-step3.test.js` U0・W1〜W13・S1〜S16・N1・E1〜E3／`liff-karte-ui-polish.test.js` U3／`liff-karte-kg-undo.test.js` G4／`liff-karte-set-typing.test.js` T1〜T7（設計101） |
| I-TRL3 | **種目を足す（設計80・2026-12-03 オーナー・案B）**：記録の画面と直す画面の［＋ 種目を足す］／0件の［手動で入れる］は全画面のシート（.k-addsheet）。①開いた直後は何にもフォーカスしない（検索欄を押したときだけ候補・blur では戻さない）②押したら click の中で同期して足す（addExercises が足したオブジェクトを返す）③続けて足す OFF＝閉じて足した種目だけ開き、**同じ click の中で1セット目の重さの欄に focus**（iPhone の数字のキーパッドの条件）・ON＝✓ で開いたまま、［完了］／［×］で最後に足した種目に同じこと ④上限は閉じずに理由 ⑤新しい名前は部位を押すと足して、足した行で登録（regPend・結果を待たない・失敗と読み直しは行の登録の欄 regPart）⑥足したら元に戻す5秒（kind:'add'＝同じオブジェクトだけ消す）⑦開いている間は #karteRoot.k-sheeton（後ろを動かさない）・高さは visualViewport（placeSheet）・画面を離れたら dropSheets ⑧下の帯［選んだ種目を足す］・placePick・k-pickpad は無い | `liff-karte-addex.test.js` A1〜A7／`liff-karte-suggest.test.js` G1〜G9b／`liff-karte-exercises.test.js` S11-7〜S11-10・P0〜P8／`liff-karte-ui-polish.test.js` U8・U8t・U8v／`liff-karte-training-edit.test.js` L31c |
| I-TRL4 | **記録の画面の自前の数字キーパッド（設計93・2026-12-08 オーナー決定・今日の記録と直す画面＝同じ部品）**：①`numInput` の欄は既定で type=text・inputmode=none・data-kp（端末に `karte_kp`=device を覚えたら今までの type=number と「前へ／次へ／完了」）②打った値はキーパッドも実キーも `kpNorm` を通す（重さ＝数字と「.」1つ・整数3桁・小数第2位まで／回数・補助＝数字だけ・100まで）③±は重さ 2.5kg・回数 1回、空の欄は前回の同じセット→直前のセットから、重さ0以下は空（自重）・回数は1〜100（設計105：Worker が zeroRep を返すときは0まで） ④キーパッドで値を変えた欄は離れる時に change を1回（休憩の開始＝設計78）⑤キーパッドが出ている間は `kbUp()` が真＝I-TRL2 ① の指の操作を止める（画面全体の戻る進む・ちょい見せ・ページの端・種目の行。セットの行は設計101 で入力欄の外から始めた指だけ受ける＝`kb.on` だけで止める） ⑥休憩の帯は画面の下の箱（.k-kpdock・キーパッドの上）・±15秒は終了予定だけ・直す画面は置かない（I88）⑦今日の合計の帯は buildPayload の本セットだけ（無理やり・ドロップ・自重を足さない＝設計90 の vol）⑧前回の列は prevOfExercise（session_date < 記録の日付）の同じ名前の j 番目の段の k 番目・読み込み中「…」・読めない「?」・無い「—」⑨セットのメモは ✎ を押したときだけ開く（書いてあれば点・「メモあり」） | `liff-karte-keypad.test.js` K1〜K12 |
| I-Z1 | **回数0（挙がらなかったセット・「100×0」・設計105・2026-12-15 オーナー要望）は `karte_tr_fails` にだけ置き、`karte_tr_sets`・`karte_tr_drops` に置かない**＝自己ベスト（bestAllQuery）・推移（exerciseSeries）・推定1RM・総挙上量・月の1行は `karte_tr_sets` だけを読む＝入らない。画面の自己ベスト（exerciseStats）・今日の合計の総挙上量も回数1以上だけ。受けるのは `KARTE_ZERO_REP`='on' かつ要求に `zeroRep: true` のときだけ（k_training の頭の `zeroRep`・古い画面は作れない）・トレーナーの k_training が返すのも要求に `zeroRep: true` のときだけ（古い画面の自己ベストに入らない）・zeroRep の無い直しは元の回に回数0があれば 409 ZERO_CLIENT・会員の buildMemberKarte は常に返す（同じ ord に set_no の順で reps 0）。戻すのはスイッチ off（Worker のコードを戻すと直しで消える）。今日の合計のセット数・会員の「Nセット」には数える（オーナーの決定待ち・既定） | `karte-zero-rep.test.js` Z1〜Z5・Z8・Z9／`liff-karte-zero-rep.test.js` LZ2・LZ4・LZ7 |
| I-Z2 | **回数0のセットに無理やり・ドロップは付かない**（Worker 400 SET_VALUE・画面は送らずに知らせる＝zeroIssue）。読み取り（M16）は ×0 にドロップ（`100×0+90×1`）を読まず、→ の前後の ×0 はドロップにしない（別のセット）・無理やりの語は付けない | `karte-zero-rep.test.js` Z2-4／`liff-karte-zero-rep.test.js` LZ1・LZ5 |
| I-Z3 | **set_no は同じ (session_id, ord) の本セットと回数0のセットを合わせて1からの連続**（trShape の set_no_seq・n_fails・fail_ex） | `karte-zero-rep.test.js` Z3-1・Z6 |
| I-SS1 | **今日のまとめの LINE（設計111）は保存の batch（runWrite）に文を足さず、応答の後（waitUntil）に送る**。送る処理の失敗は保存の応答を変えない | `session-summary.test.js` S5-7・S5-8 |
| I-SS2 | **送るのは k_addTraining の新しい書き込み（replay でない・sessionId が今回作った回）だけ・1人1日1行（`karte_summary_sends` の主キー）・行を取った1回だけが push する**。直す画面（k_editTraining）・同じ日の2回目・送り直しは送らない | `session-summary.test.js` S3-1〜S3-3 |
| I-SS3 | **`KARTE_SESSION_SUMMARY`（厳密に "on"＝全員／"owner"＝オーナー本人の会員だけ：会員の LINE の userId がトレーナー台帳の role=owner・active=1 の人と一致・読めなければ偽・改訂6）と `MEMBER_KARTE_TRAINING`（"on"）がそろわなければ台帳にも LINE にも何もしない・k_training の `sessionSummary` は偽**（画面は切り替えを出さず鍵も送らない） | `session-summary.test.js` S4-1・S4-2／`liff-karte-session-summary.test.js` SS3・`session-summary.test.js` S9-1〜S9-14（送る直前にも判定し直す） |
| I-SS4 | **中身は本セットだけ（回数0・ドロップ・無理やり・重さ0 を自己ベスト・伸び・総挙上量に使わない）・下がった数字・社内メモ・体の注意・セット／種目のメモを入れない**。「トレーナーから」「次回までに」は MEMBER_KARTE_NOTES が on かつ MEMBER_SET_NOTE_SINCE が有効で以後のときだけ。代替テキストは中身を含まない固定の文 | `session-summary.test.js` S2-3〜S2-13・S6-1〜S6-3 |
| I-SS5 | **次回の予約は写しの門（I79 `oneClosed(…,'resv')`）が閉じていれば出さない**（読めなければ出さない） | `session-summary.test.js` S6-4 |
| I-SS6 | **送れなかったものは台帳に state と理由が残る（skipped／failed／lost）。5xx・通信の失敗だけ同じ X-Line-Retry-Key で1回だけ送り直す（400・429 は送り直さない）。sending のまま10分超は lost（送り直さない）**。日次点検の段「まとめのLINE」が前日の failed・lost を warn | `session-summary.test.js` S5-1〜S5-9／`gas-summary-check.test.js` |
| I-SS7 | **今日のまとめに今月の回数・点（ドット）・契約の残り回数のような減る数字を出さない。通算（カルテの生きた回の日の数・その日まで）は節目（10・25・50・100、以後 50 ごと）の日だけ「通算 n 回目です！」、節目でない日は欄ごと出さない**（2026-12-17 オーナー決定・設計111 改訂3）。要約は節目の数だけを持つ | `session-summary.test.js` S2-9・S7-1〜S7-11 |
| I-SS8 | **まとめは保存の瞬間に1回だけ送る＝後から書いた「お客様へ」は載らない。だから記録の画面は、まとめが送られる保存（［お客様に送る］が on・日付が今日・直す画面でない・Worker の k_training の `summaryNote` が真＝KARTE_SESSION_SUMMARY・MEMBER_KARTE_TRAINING・MEMBER_KARTE_NOTES が on かつ MEMBER_SET_NOTE_SINCE 以後）で「お客様へ」（message）が空のときだけ、送る前に1回「お客様への一言を書きますか？」を出す（［書く］＝送らずにお客様へのタブの欄へ・［書かずに保存］＝そのまま送る・外を押す／ほかの操作で面が閉じた＝やめて次の保存でまた問う・答えた後はその画面で2回目を問わない）。鍵が無い（古い Worker）・偽＝問わない**（2026-12-17 オーナー決定・設計111 改訂4） | `liff-karte-session-summary.test.js` SS8-1〜SS8-13・SS8-7b／`session-summary.test.js` S6-5〜S6-9 |
| I-SS9 | **今日のまとめのたとえは今月（JST の暦月）の合計で選ぶ（設計111 改訂5）**：今月の合計＝この回より前の今月の生きた回＋今日（本セット・重さ>0・回数≥1・無理やり除く＝今日の合計と同じ数え方）。段の表は `lib/session-summary.js` の `LIKE_TIERS` の1か所だけ（切り替えの設定は無い）。到達＝この回より前の今月の合計の段 < 今月の合計の段。一番重い段の後は「次の」を出さない。先月との比較・減った数字は出さない。通い始めてからの合計は節目の日だけ読み・出す | `session-summary.test.js` S1-0〜S1-13・S2-5・S8-1〜S8-5 |
| I-Z4 | **表示は「100kg × 0（挙がらず）」（会員は4言語の mk_fail）で、同じ重さのまとめ書きに混ぜない**（トレーナーの setPieces・会員の _mkSetLine） | `liff-karte-zero-rep.test.js` LZ3・LZ6 |
| I-SHOWN1 | **見せる終了＝押さえる終了 − 5分（設計86・2026-12-06 オーナー決定・13:00〜13:55）**。表示だけ：GAS `_lbShownEndMs`（予約確定の通知・予約変更の通知・前日リマインドの3か所）と LIFF `shownEnd`（開始時刻の選択・確認・完了・照合で入っていた完了の4か所）。**押さえる時間（SESSION_MINUTES 60・TRIAL 90）・カレンダーの予定・台帳・重なり判定・送る中身・枠の endTime には流さない**。**体験は開始＋75分（設計92・2026-12-08 オーナー決定「75分を目安」・`SETTINGS.TRIAL_SHOWN_MINUTES`＝1か所）**：体験の契約の会員の確定・変更・リマインド（`_lbShownEndMs` の第3引数＝開始。開始か分数が読めなければ押さえる終了のまま）・スタッフグループの体験予約の通知（`trialShownMinutes_`・読めなければ押さえる終了）・体験の招待の知らせ `_lbTrialWhenRange`（読めなければ60分）・体験の Web 予約ページ（`shownEnd(d)`＝開始＋`TRIAL_SHOWN_MIN`・所要時間の文言75分）・体験のメールの「所要時間：75分」。判定は確定＝押さえる時間を決めた _sessMins・変更＝_chType・リマインド＝_lbContractTypeOf で、読めなければ体験でない側（−5分）。**★モニター（/monitor/・utm_medium=monitor）は60分のまま**（予約完了・前日のメールの時間割「当日の60分」が60分＝変えるには時間割の中身の決定が要る。生成器 `tools/build-monitor-page.py` が `TRIAL_SHOWN_MIN` を60に差し替え・スタッフ通知も60分）。LIFF は契約の種別を使っていない＝体験の契約の会員も −5分（設計86 の既知の食い違い）。台帳（recordReservation の endShown＝60分）・押さえる90分・枠の endTime は変えない ★**設計92 ライトコース（`92-light-course-30min.md`）で置き換えた**：確定の体験の判定は `_lbSessionMinutesFor` の kind から作る `_isTrial`、変更は `_lbReserveCore` の返り値 `made.isTrial`・`made.sessionMin`（`_chType` から長さ・体験を出さない）、リマインドの終了は台帳の16列目の長さ（30分だけが今と違う）・体験の判定は今のまま（_lbContractTypeOf）。I-LIGHT4。 | `booking-shown-end.test.js` ①〜⑦・`trial-shown-75.test.js` ①〜④ |
| I-LIGHT1 | **（設計92）60分の会員に30分の枠を出さない**：30分の組は `slots_cache.payload` の別の鍵 `slots30` にだけ置き、`.slots` に混ぜない。会員に返す枠は compat（`compatTrainerSlotsInner`）が会員本人（または代行の `forCustomerId`）の予約日ごとの長さで `slots`／`slots30` から選ぶ。30分の日に `slots30` が無い・壊れているときは答えない（`_fallback`）。スイッチ off（`LIGHT_COURSE` 未設定・`LB_LIGHT_COURSE` 無し）では今と同じ答え | `light-slots.test.js` A-1〜A-7（60分の組は1件も変わらない・30分は slots30 だけ）・B-1〜B-5（payload）・C-1〜C-5（GAS の選び分け）・D-1〜D-18（会員の入口・答えない） |
| I-LIGHT2 | **（設計92）新しく取る予約の長さはサーバーが予約の開始日の契約行から決める**（画面から受け取らない）：`_lbSessionMinutesFor`（GAS・Worker 同じ答えの表）。判定できない（契約を読めない・コースが割れる・食い違う・月の途中から始まるライトの月額の行・月額の無い日のライトのチケット）ときは Worker は答えず GAS は60分に倒し、why ごとの数を `LB_LIGHT_STAT`／`light_stat` に残す。60分の会員を30分にする向きには倒さない | `light-course-len.test.js` ①（`fixtures/light-len.json` の T1〜T14 を GAS と Worker の両方に）・②（GAS の入口・倒れた回数）・③（Worker の lightLenByDay）／`light-len-drift.test.js`（写しの一致） |
| I-LIGHT3 | **（設計92）既にある予約の長さは台帳の16列目 `session_min` が唯一の出所で、スイッチに依らない**：取消・当日消化・振替の訂正・変更の古い側・前日リマインド・空き枠のお知らせ・写し（`_edgeReservations`）・取り込み（`booking-import`）は契約から長さを決め直さない。空欄は今と同じ（体験90・他60・E-LIGHT1）、30／60／90 以外は判定できない（写しは送らず数える・取り込みは bad_duration・取消は開始の完全一致だけ） | `light-ledger-len.test.js` ①〜⑧（W1〜W6・写し・取り込み・逆変換・照合・取消の範囲・固定枠・お知らせ・記録・チケット補充）／`light-course-len.test.js` ④（_lbResvLenOf の表） |
| I-LIGHT4 | **（設計92）体験かどうかは種別から決めた kind で持ち、長さから推し量らない**：`_sessMins !== SESSION_MINUTES`・`_chMins !== SESSION_MINUTES` の形を使わない。変更の通知の終了時刻・体験の判定は `_lbReserveCore` の返り値 `made.sessionMin`・`made.isTrial` から作る（I-SHOWN1 の「変更＝_chType」を置き換える） | `booking-shown-end.test.js` ②-6（_isTrial＝kind・長さから推し量る形が無い）・③-6〜③-8（変更の通知は made から） |

| I-NUM1 | **トレーナーの数値（設計84）：トレーナーに返すのは自分の行と店舗の合計（件数だけ）。`n_mine` の SQL は担当で絞る（bookings は `calcInputs(…, {trainerId})` の `trainer_id = ?`・件数は `trainer_key = ?`・確定は `trainer_key = ?`・会員は `default_trainer_id = ?`）。担当なしの顧客の数字も返さない（`customerScopeSql` を使わない）。顧客の表を JOIN しない・氏名を返さない。n_ も役割の鮮度（rolesTooOld）に掛かる（古ければ 403）** | `numbers.test.js`（他の担当の金額が入らない・D1 の件数も自分の行だけ・ROLES_STALE・許可表）・壊して確かめた：SQL の担当の条件を外すと落ちる |
| I-NUM2 | **件数の出どころ（billing の件数は3時間超で stale・一度も無ければ none）・契約の写し（I53）が古い・無いときは、その欄の数字を返さない（state だけ）。最後に更新した時刻は返す** | `numbers.test.js`（件数が古い・契約が古い）・`liff-numbers.test.js`（古い欄は「—」） |
| I-NUM3 | **見込みと確定を同じ欄に入れない。確定は billing の締め（numbers_closed の source=close の最新の回）の合計（明細＋紹介報酬）だけ。NUMBERS_CLOSED_SRC が何でも billing（worker は段2の固定 I-NUM9 の後）。書き出し（source=export・今のマスタで計算し直したもの）は確定に使わない。前月が届いていなければ「締め待ち」** | `numbers.test.js`（確定＝billing・export を使わない・worker を書いても billing）・`liff-numbers.test.js`（点線と実線の別の部品） |
| I-NUM4 | **担当が当たらない行（billing の担当名が完全一致しない・D1 の trainer_id が ''）は '?' に数え、トレーナーには出さず店舗の合計に入れ、オーナーにだけ件数を出す。担当名 → trainer_id は予約 GAS の完全一致だけ（同じ名前が2人なら当てない）** | `gas-numbers-forward.test.js` F1・F2・F3・`numbers.test.js`（店舗の合計・オーナーの ? の行）・`reward.test.js` |
| I-NUM5 | **`reward.js`・`sales.js`・`numbers-line.js`・`contract-pick.js`・`countable.js` は純粋関数（D1・時計・環境を読まない）。billing の決まりと同じ答えを返す（答えの表 `worker/test/fixtures/numbers-cases.json` を会社 repo の billing のコードで計算し直して突き合わせる）。報酬と売上は同じ `priceLine` → 同じ `pickContract` を呼ぶ** | `reward.test.js`・`sales.test.js`・`contract-pick.test.js`・`calc-inputs.test.js`・会社 repo `billing/test/numbers-answer.test.js`（予約 repo が無い環境では「同期は未確認」） |
| I-NUM6 | **答え合わせの差は行の数と円で残す（氏名なし）。鍵で結んだ行の金額の違い・Worker だけ（ledger_only）・billing だけ（calendar_only・not_imported）・鍵なし・判定できない行、売上は店舗のまとめ（入会金・レンタルを含む）も比べる。オーナーにだけ見せ（n_all）、日次点検に出す（numbers_reconcile_diff）** | `numbers.test.js`（金額の違い・入会金のまとめ・差の円）・`gas-numbers-forward.test.js` F5 |
| I-NUM7 | **NUMBERS_COUNT_SRC=d1 でも booking_meta.truth が 'd1' でなければ D1 から数えない（billing の件数へ倒し fellBack を返し、倒れた回数を numbers_stat の '+fb' の鍵で数える）** | `numbers.test.js`（退避）・壊して確かめた：truth の判定を外すと落ちる |
| I-NUM8 | **顧客が紐付かない・契約の行が無い・単価が空・報酬割合が空・ペアで人数が1（D1 には billing の推定の材料が無い）の予定は、金額を推定しない（null と理由・合計に入れず「確認中 N」）。振替の顧客が分からないときだけは billing と同じ暫定の額（5,500・1,000）で計上し transferProvisional に数える（関門② 中3）。チケット単価が空は単価の列で計上し unit_fallback に数える（質問17）＝止める理由にしない** | `reward.test.js`・`sales.test.js`・`numbers.test.js` |
| I-NUM11 | **報酬と売上の入力は `calcInputs(env, monthKey, nowMs, opts)` の1か所からだけ（bookings・calc_contract_rows・calc_meta・booking_meta）。契約の移行（段3）はここだけを差し替える** | `calc-inputs.test.js`（純粋関数のソースに env・DB・時計が無い・月の範囲は JST） |
| I-NUM12 | **その月に「取り込めない予定（not_imported）」「計上対象の食い違い（calendar_only・ledger_only）」「鍵の無い行」「判定できない行」「金額の違い」「確認中（フォールバック以外）」「正本が台帳（not_truth）」「契約の写しが古い」が1件でもあれば numbers_reconcile は blocked。トレーナーに見込みの金額を出すのは、正本が D1・今月に種別の分からない行が無い・その担当の前月の答え合わせ（報酬）が ok のときだけ。ほかの確認中があっても出す（オーナーの質問5 を守る）が、画面は金額の同じ行に「確認中 N件は含まず」を出し、枠と札を確認中の色にして見た目で区別する（関門② 高1・`liff-numbers.test.js`）（他は hidden。オーナーは partial の印つきで見られる）。blocked は JST 7時の見回りが直近2か月を計算し直し、全部0になったら ok・resolved_at** | `numbers.test.js`（hidden・確認中1件でも出して数を付ける・種別不明で hidden・not_truth・ok に戻ると resolved_at・blocked に戻ると first_blocked_at を新しく・再点検の印） |
| I-NUM13 | **照合は予定 ID（bookings.b1_event_id・external_event_id）か session_id でだけ結ぶ（時刻・担当では結ばない）** | `countable.test.js`（fixture の reconcile の場合）・`numbers.test.js`（鍵の違う行は not_imported と ledger_only） |
| I-NUM14 | **numbers_* の書き込みは1日 10,000 行まで（numbers_stat の writes で数える）。超える回は書かず 429 WRITE_CAP・write_cap を数え、日次点検に出す** | `numbers.test.js`（上限）・`gas-numbers-forward.test.js` F5 |
| I-NUM15 | **公開の予約 repo の fixture・検査には架空の値と公開してよい仕様だけを置く。受け口（/numbers/*）は許可した欄だけ受け（余分な欄＝氏名が付いた行は丸ごと 400）、担当の欄は trainer_id の形か '?' だけ。billing のシート（numbers_closed・numbers_counts）にも氏名・先方名の列を作らない** | `countable.test.js`（I-NUM15）・`numbers.test.js`（BAD_ROW）・`gas-numbers-forward.test.js`・会社 repo `billing/test/numbers-export.test.js` ①・`ops/prepush-scan.mjs` |
| I-NUM16 | **統計（numbers_stat）の加算は n_* の応答の後に waitUntil で1文の条件付き UPSERT（1つの鍵 1日2,000まで）。失敗は KV の `numstat_fail:<日>`（TTL 35日・読む→足す→書く＝下限）に足し、日次点検が「少なくとも N 回」と出す。KV も失敗したら console.error** | `numbers.test.js`（失敗を KV に・2,000で止まる・日次点検の capped）・`gas-numbers-forward.test.js` F5 |
| I-NUM17 | **計上対象の仕様の表（`worker/test/fixtures/countable-cases.json`）は会社 repo の billing に写しがあり、中身のハッシュ（`.sha256`・billing の `expected.sha256`）が4つとも同じ。billing の検査は予約 repo が無い環境で「同期は未確認」と出し、run-all の最後の行を成功の印にしない** | `countable.test.js`（ハッシュ）・会社 repo `billing/test/countable.test.js`・`billing/test/countable-sync.test.js`・`billing/test/run-all.sh` |
| I-NUM18 | **あるべきセッション（設計84 §23・決定0299・NUMBERS_TARGET が on のときだけ）は会員ごとに計算し、判定できない会員を合計に入れない**：月額は `customer_sync_version` の `FRESH_SQL`・`monthlyRemainOf` の ok・`rowAsOfOk`（今の月で作った行）を全部満たす会員だけ（`coverage='unlimited'` も答えない）。満たさない会員は「確認中 N人」で回数も金額も合計に入れない。単価（`unitRewardOf`＝priceLine と同じ契約の選び方）が決まらない会員は回数に入れ金額だけ外す（yenExcluded）。回数券は契約の写しの「理想の来店頻度」の列が1〜31の整数の会員だけ、無ければ「頻度の未記入 N人」。頻度は種別がチケット・レンタルの行のうち、その月までに始まった、記入のあるいちばん新しい開始の行（契約の終わりは見ない＝一度書いたら書き直すまで使う・オーナー 2026-12-25。読めない記入は前へ戻らず未記入）。未予約は会員ごとに `max(0, あるべき−枠を使った予約)` で頭打ちしてから足す（超過は別に数える）。あるべき＝`quota − lent`。★限界（2026-12-24・設計84 §31-2(d) で書き出した）：作り直しが入力の変わらないまま issue で止まり続けた会員は、前の世代の行と built_version がそのまま残り（routes/quota.js 185〜188 で書かずに飛ばす）、FRESH_SQL も通るので前の行が使われる。翌月の見込み（§31）も同じ限界のまま（翌月だけを厳しくしない）。オーナーの答え（設計84 §23-12）は `lib/target.js` の `TARGET_RULES` の1か所。`monthly_quota`・`reservation_allocations`・`ticket_packs` は読むだけ | `numbers-target.test.js`（入口から・純粋関数）・壊して確かめた：新しさの判定を外す→落ちる／頭打ちを外す→落ちる |
| I-NUM19 | **あるべき・予約済み・未予約の回数は `n_store` で全担当分を返してよい（決定0299 の5）。金額（yen・会員ごとの単価 unit・会員ごとの行 rows）は `n_mine`（SQL を本人の `default_trainer_id = ?` で絞る）と `n_all`（オーナー）だけ。`n_store` の応答に金額の鍵を作らない。担当なし（'?'）の行はオーナーにだけ。会員ごとの行は customer_id と数だけ（氏名は返さない＝画面が名簿から引く）。n_all は担当ごとの会員の行もオーナーにだけ返す。★例外は店舗の売上の見込み（`sales`・決定0256／0299 追記）：店舗の合計（total・月額／回数券／その他・確認中の件数）だけを n_store と n_all に返し、担当ごと・個人の売上は返さない。トレーナーに返すのは正本が D1・種別の分からない行が無い・前月の店舗の売上の答え合わせが ok のときだけ（他は hidden）。材料が無い・契約の写しが古いときは数字を返さない（I-NUM2）。n_mine は売上を返さない** | `numbers-target.test.js`（n_store の鍵・他の担当の金額が無い）・`liff-numbers-target.test.js`（店舗タブに ¥ を描かない）・壊して確かめた：n_mine の担当の絞りを外す→落ちる／n_store に金額を足す→落ちる |
| I-NUM23 | **数値の作り置き（2026-12-18）：n_mine／n_store／n_all の重い計算（calcInputs・reward・target・sales）の結果は isolate の中（env ごとの WeakMap）に、窓口と月と担当（n_mine は trainer_id）を鍵に既定5分（NUMBERS_CACHE_MS・0＝作り置かない）作り置き、入力の写しの世代（sync_state の写し・件数の計算の時刻・正本の印・取り込み・booking_ops・締め・会員の写し）が変われば作り直す。作り置くのは隠す前の材料だけ：隠す条件（I-NUM12・前月の答え合わせ・売上の門）と役割での絞り（'?'・unknown・金額の鍵）は返す直前に毎回通す。最終の時刻は作った時刻（builtAt・見込みの updatedAt）。D1 にも KV にも書かない。作り置きの当たり外れは numbers_stat の cache:hit／cache:miss** | `numbers-cache.test.js`・壊して確かめた：鍵から担当を外す→落ちる／隠す条件を作り置きの中に入れる→落ちる／'?' の絞りを外す→落ちる／世代を見ない→落ちる |
| I-NUM24 | **答え合わせの差の行ごとの明細（n_recon・オーナーだけ・許可表と窓口の両方で owner）：その月（今月〜3か月前）・種類（reward／sales）・担当（sales は '*'）の違いの行だけを、開始日時・種別・予約システムの金額・billing の金額・どちらにあるか・理由で返す（200行まで）。氏名・顧客・予約の ID は返さない。答え合わせの表は書き換えない（reconcileMonth の opts.lines）** | `numbers.test.js`（n_recon）・壊して確かめた：担当で分けない→落ちる |
| I-NUM25 | **札を押すと出る会員の一覧（2026-12-22）：会員ごとの行（n_mine は本人の担当会員だけ・n_all はオーナーだけ全員分）に理由の鍵だけを足す＝why（not_fresh・lent_missing・coverage_missing・as_of_stale・unlimited・bad_numbers・freq_missing・paused）・pack（回数券の有効なパックの開始と回数）・unitWhy（no_contract・no_reward_rate・no_price・contracts_stale・schema。金額を隠す条件では unit と一緒に返さない）。氏名は返さない＝画面が手元の名簿で置き換え、名簿に無い会員は「名簿に無い会員」。n_store は会員ごとの行を返さない＝店舗タブの札は押せない** | `numbers-target.test.js`（会員の一覧）・`liff-numbers-target.test.js`（札を押すと会員の一覧）・壊して確かめた：行に名前の鍵→落ちる／隠す条件で unitWhy を返す→落ちる／店舗タブに行を渡す→落ちる |
| I-NUM26 | **トレーナーごとの契約率・継続率（設計84 §30・決定0313・NUMBERS_RATES が on のときだけ）：契約率の母集団は D1 の trial_log（2026-12-25 設計84 §30-1c で予約の表から移した）：開始が全期間（2026-12-27 設計84 §30-1d：trial_log の最初の行〔取り消し・rekeyed の行も含む MIN(start_at)・索引 idx_trial_log_start〕の開始から今まで・今より先は入れない・記録が無い／読めない／最初の行が今より先なら何も数えない。rates.window は { from, to, all: true, days }・days は古い画面のための移り変わり＝全期間の日数の切り上げ〔消すかは設計84 §30-1d の未決〕）・attended が cancelled でない・repair が rekeyed でない・kind が「体験」の行（カウンセリングは入れない・空やほかの kind は判定できない予定）。遡った行（route=sweep）も同じに数える。担当＝trial_log の trainer_id（紹介者 referrer_id では数えない・空は「?」＝率に混ぜず件数だけ unassigned・行はオーナーにだけ）。分母＝attended yes・分子＝そのうち outcome joined・no は分母に入れない・attended が空は結果の未入力。予約と結果の食い違い（mismatch）は件数を並べて出す：予約の表で生きているのに記録は取り消し（分母に入らない）／予約の表は取消・変更なのに記録は来店（記録を正として分母に入れる）。記録に無い体験（notInLog・件数だけ・分母に入れない）＝予約の表の体験（countable が count・種別が体験・同じ b1_event_id は updated_at の新しい1行〔同じなら reservation_id の大きい方〕・残りは dupRows）と billing の締めの明細（numbers_closed_rows・source=close の最新の回・key_kind=ev・type が 体験／[RESERVED]体験／HPB体験）を鍵（予定 ID＝b1_event_id＝key＝trial_id）で1つにまとめ、trial_log に同じ鍵の行が1つも無いもの（取り消し・rekeyed の行も在るに数える）。担当は元の行のもの。鍵が予定 ID の形でない明細は unlinkable。予約の表は担当・期間で絞らずに読み（期間の中の行 UNION その b1_event_id の行・索引 idx_bk_b1_event＝migration 0059）、trial_log は期間の中の行 UNION 予約の表・明細の鍵に当たる行（主キー）。締めていない月の HPB は billing の件数で別に出し（参考・記録に入った分は率に含む）、D1 で HPB を見分ける channel は設計120 段A-3 に後回し。calendar_events は使わない。退会率は月ごと：分母＝各月の最初の名簿の写しで在籍（退会・休会・統合済み以外）の会員（担当＝その写しの担当）、分子＝そのうち次の月の最初の写し（ちょうど次の月のときだけ・抜けていればその月は答えない。今月は今の名簿）で退会。分母が10未満は率を返さず（thin）、3未満は件数も返さない（suppressed）。数だけを返し、会員の名前・ID・予定の ID を返さない。担当なし（'?'）はオーナーにだけ。作り置きの世代に trial_log の MAX(received_at)。★締めの明細を読めなかったとき（関門③ 条件2・2026-12-24）は「まだ締めた月が無い」と同じにしない：rates の `closedState`＝ok（締めた月がある）／none（まだ無い）／error（読めなかった＝明細の分の記録に無い体験を数えず〔予約の表の分は出す〕、窓の月を全部 uncovered にして HPB を件数で別に出す）。画面は error のときだけ「確認中（明細を読めませんでした）」。★率のカードの先頭に「暫定の集計です（評価の確定値ではありません）」を常に出し、集計の決まり（全期間・体験は記録から〔12/8 より前は遡った分〕・記録に無い体験は件数だけ・10件と3件・月初の写しと今月は途中）は題の隣の「?」に畳む（関門③ 条件1）** | `numbers-rates.test.js`（37〜40：索引と読みの計画・23〜28：記録に無い体験・予約と明細の重複・担当不明・41〜45：closedState none／ok／error・1〜6・46〜49：記録が母集団〔予約の表に無い記録・遡った行・カウンセリングと rekeyed を外す・担当は記録の trainer_id・紹介者で数えない・取消の予約に来店の記録は分母・期間の外の記録と予約・明細の鍵〕）・`gas-trial-repair-id.test.js` D2〜D3・`gas-trial-move.test.js` D1・壊して確かめた（2026-12-25）：取り消しの記録を母集団に／紹介者で数える／記録に無い体験を分母に／rekeyed を食い違いに／カウンセリングを入れる／明細の鍵・予約の鍵で記録を引かない／担当不明を出さない／画面の注記を外す→それぞれ落ちる・`liff-numbers-target.test.js`（契約率・継続率・条件1 の注記と「?」・条件2 の出し分け）・壊して確かめた：error を none に倒す→43 が落ちる／読めなかった月を uncovered にしない→44 が落ちる／注記を足さない・既定で開く・出し分けを外す→落ちる／壊して確かめた：来なかった体験を分母に→落ちる／分母の境（10・3）→落ちる／担当を混ぜる→落ちる／月初でなく今の担当で数える→落ちる／休会を分母に→落ちる／'?' をトレーナーに→落ちる／世代から trial_log を外す→落ちる・全期間（§30-1d）：`numbers-rates.test.js` 9・50〜53・51b（53＝古い画面の表記に新しい答えで undefined を出さない・始まり＝最初の行〔取り消しの行〕・それより前の予約は照らさない・今より先は入れない・rateWindow の境・MIN の索引）・`liff-numbers-target.test.js`（「契約率（全期間）」・「?」の1行目・始まりの年・古い Worker の「直近N日」）・壊して確かめた：直近90日に戻す／0から／今より先を入れる／取り消しの行を始まりから外す／all を返さない／days を返さない・切り上げでない／画面の表記・1行目・年を戻す→それぞれ落ちる |
| I-NUM27 | **翌月のあるべき（設計84 §31・NUMBERS_NEXT が on かつ NUMBERS_TARGET が on のときだけ・回数と人数だけ）：合計は、翌月の `monthly_quota` の行が使える（行がある・覆い方 limited・as_of_month が今の月・行の built_version が会員の customer_sync_version.built_version と同じ・会員の写しが FRESH_SQL・base_freq が契約の写しの翌月の頻度と同じ）会員の `base_freq`（繰越を入れない）と、回数券の理想の来店頻度。退会・休会で減る内訳は monthly_quota の coverage でなく契約の写し（calc_contract_rows）から会員ごとに `vhNextOf`（割当器と同じ読み方・来店の履歴の分母と共通）で決める：今月を覆う月額の行があり翌月を覆う月額の行が無く翌月より後に始まる行も無い＝退会（今月の頻度）・翌月を覆う月額の行の頻度0＝休会（今月の頻度）。★退会・休会も翌月の枠の行が使える（行がある・作った月が今の月・世代が同じ・写しが新しい・退会は uncovered・休会は limited で付与0）ときだけ減らし、使えなければ確認中（関門②）。写しにその会員の行が無い（月額の手がかりがあるとき）・要確認・写し全体が古い（I53）・契約の空白・今月の枠と写しの食い違い・月の初め（作った月が前の月）は確認中＝合計にも減る数にも入れず件数で出す（担当ごと隠さない）。今月の状態は checking → paused → none → excluded の順に除き、残った ok だけを減る数の元にする。回数券のパックが今月で切れても減らさない（今月の理想の来店頻度のまま・ticketEnding）。記録の書き方がこの2つと違う会員は減らさない（確認中か付与のまま）。月だけの終了日は GAS が「その月の1日」の Date にする＝月で見るのでその月の末まで覆う。翌月の読みの失敗は state error（出すものが無い none と分け、画面は「確認中（読めませんでした）」の1行・関門③）。返す形は専用（rows・customerId・name・yen・unit・yenExcluded の鍵を作らない）・担当なし（'?'）はオーナーにだけ・n_all には出さない。作り置きの世代に付与・覆い方・前借り・作った月・世代・回数券の期間と枚数・契約の写しの会員ごとの変化。限界は I-NUM18 と同じ（作り直しが入力の変わらないまま止まり続けた会員は前の世代の行）** | `numbers-next.test.js`（N1〜N26：付与だけ・退会〔月だけの終了日／日付〕・休会・空白・写しの欠け・月の初め・世代違い・食い違い・今月の状態の順・回数券・形・店舗と担当ごと・オーナーだけの担当なし・写しが古い・世代の10項目・作り置きの中の作り直し・N27〜N30：休会・退会の枠の行が無い／古い／世代違い／写しが新しくない・N31：off の作り置きの鍵・N32〜N35：読みの失敗は error・none と分ける・N36：wrangler.toml の on）・`liff-numbers-target.test.js`（翌月 1〜12）・壊して確かめた：繰越を入れる／空白を退会にする／写しの欠けを ok にする／状態の順から checking を外す／使えない行を合計に入れる／世代から付与等を外す／金額の鍵を足す／画面の1行を外す／決まりを既定で開く→それぞれ落ちる |
| I-TRI1 | **体験の予定1つに trial_log は1行（鍵＝B1 の予定 ID）。作る処理が落としても見回りが route=sweep で足す（1回20件まで・記録を始める前に始まる予定は作らない）。2行目は作らない。段1〜3 は HPB の予定（題に HPB体験）に行を作らず数えもしない（見回りの除外と題の判定の完全一致の2重）。予定が見つからない行を cancelled にするのは体験の前・招待でない行だけ（招待の行は券が持ち主）。前の段が3分を超えた回は入らない** | `gas-trial-log.test.js`（4経路・B5）・`gas-trial-sweep.test.js`（Y1〜Y10・Y2b・Y7b・Y8b） |
| I-TRI2 | **招待の鍵は表に持たない（SHA-256 だけ）。確定は1回だけ：同じロックの中で status=open・期限内（now ≤ expires_at）・押さえの2つの予定が在り印・券・担当・時刻が合う、の全部のときだけ。確定した本人の二度押しは already。LB_TRIAL_INVITE が作った人に開いていなければ、既にある URL も開く・確定とも NOT_OPEN（掃除は off でも動く）** | `gas-trial-invite.test.js`（C3・F12〜F15・X1〜X3・M1〜M2・Q1〜Q3） |
| I-TRI3 | **押さえは「ブロック_招待の仮押さえ」の題で B1 と担当の cal に置き、確定で同じ予定を書き換える（消して作り直さない）。押さえの題は billing（_ が3未満）と countable（block）で数えない** | `gas-trial-invite.test.js`（C4〜C6・F2）・`gas-trial-contract.test.js`（K2・V1） |
| I-TRI4 | **期限を過ぎた押さえは、スイッチが off でも見回り（warmupCache の末尾）が外す。外したら作ったトレーナーへ1回だけ** | `gas-trial-sweep.test.js`（W1〜W3） |
| I-TRI5 | **紹介したトレーナー（referrer_id）と担当（trainer_id）は別の列。自動で付けるのは作った人（招待・枠を作る）と utm の tr_（Web）だけ。tr_<slug> の対応 LB_TRIAL.SLUGS は紹介 URL の唯一の定義（utm-referral.test.js）と同じ** | `gas-trial-log.test.js`（A3・B2〜B4・S1）・`gas-trial-invite.test.js`（R2） |
| I-TRI6 | **判定できないときは数に入れない：未入力は「未入力」、来たけれど結果が空は「結果の未入力」、結べない契約は「未結合」、見回りの行は source=unknown。数値タブは表の形が違えば checking・写しが無ければ none・心拍が45分より古ければ stale で数を出さない** | `trial-numbers.test.js`（N1〜N10・W1〜W3）・`trial-rows.test.js`（G2） |
| I-TRI7 | **D1 の trial_log・ログ・作業依頼・LIFF への応答に電話・LINE ID を出さない。D1 の列は許可リスト（GAS の LB_TRIAL.D1_COLS＝Worker の TRIAL_D1_COLS）で、余分な欄の付いた要求は丸ごと 400。氏名は担当と紹介者のトレーナー画面にだけ** | `trial-rows.test.js`（T1・T2・U7〜U9）・`gas-trial-invite.test.js`（C2・O1・F10） |
| I-TRI8 | **自動で結果を変えるのは2つだけ：検討中が最初の体験の日（JST）の30日後の 0:00 で見送り（auto_30d）、契約（名簿の active・verified）と電話か LINE ID で1件に結べたら入会（auto_contract）。どちらも前の値を prev_outcome に。候補が2つ以上は結ばない（ambiguous）。日次の自動（lbTrialDaily）は LB_TRIAL_LOG と LB_TRIAL_RESULT の両方が on のときだけ** | `gas-trial-result.test.js`（A1〜A5・O1）・`gas-trial-sweep.test.js`（K6） |
| I-TRI9 | **来なかった体験の予定（B1）を消すのは、その月を billing がまだ締めていない（OPEN）ときだけ。CLOSED・UNKNOWN は残し、記録の noshow_kept に「状態｜月」・日次点検 trial_late_noshow（オーナー）** | `gas-trial-result.test.js`（N1〜N4・B1） |
| I-TRI10 | **person_key は乱数（Utilities.getUuid）で作り、電話・そのハッシュから作らない。同じ正規化した電話か LINE ID の行の値を使い回し、契約と結べて同じ customer_id になった行はいちばん古い行の値にそろえる。D1 には person_key だけ** | `gas-trial-log.test.js`（P1〜P4）・`trial-rows.test.js`（T1） |
| I-TRI11 | **作る・確定・取り消し・掃除・突き合わせ・結果の入力・知らせの印は、全部 `_lbTrialWithLock`（`_lbTakeWriteLock('trial')`＝予約と同じロック）を通る。取れなければ BUSY で何も書かない・見回りはその回を飛ばして数える** | `gas-trial-invite.test.js`（L1〜L2）・`gas-trial-sweep.test.js`（W7）・`gas-lock-syntax.test.js`（④-2） |
| I-TRI12 | **B1 と担当の cal は2つで1組。作るとき片方が置けなければもう片方を消す。確定で担当の cal が失敗したら B1 を戻し BUSY。戻すのも失敗したら券 repair_required・行 repair=cal_pair・オーナーと担当へ。見回りが券を正として直し（置き直したら読み直す）、直せたら確定の LINE を送る。確定済みで予定が外から消えた（片方・両方）、または両方在っても印・券・担当・時刻が券と合わない（_lbTrialEvMatches）ときも掃除が直し中にして直す（時刻は動かし戻さず期限でオーナーへ）。両方無いときは B1 の競合を見て置き直す（重なりがあれば置かずにオーナーへ1回・予定は消さない）** | `gas-trial-invite.test.js`（P1〜P5）・`gas-trial-sweep.test.js`（G1〜G6）・`gas-trial-contract.test.js`（Z0） |
| I-TRI13 | **説明欄の印：仮押さえ＝channel：invite_hold・確定済み＝channel：trial_invite（どちらも admin_hold を入れない）。管理枠の一覧・削除（deleteAdminSlot）は消せない。確定済みを消すのは招待の取り消しだけ** | `gas-trial-invite.test.js`（C7・F4）・`gas-trial-contract.test.js`（K4〜K6） |
| I-TRI14 | **招待の処理が返す値は許可リスト（_lbTrialPick）。Logger は券の下4桁だけ。応答・Logger に架空の名前と電話が出ない。読むだけの処理（掃除・日次点検・一覧・リマインド）は本番のブックにシートを作らない（最初に書くときに作る）** | `gas-trial-invite.test.js`（C2・C8・O1・F10）・`gas-trial-sweep.test.js`（Z1） |
| I-TRI15 | **1回目の結果の知らせは予定の終わりの時刻（end_at）を過ぎ・未入力のときだけ。送る前にロックの中で読み直す。遅れは最大で見回りの間隔（5分）＋前の段の長さ** | `gas-trial-sweep.test.js`（N1〜N4・N8〜N9） |
| I-TRI16 | **招待の予定を消すのは券に保存した ID の2件だけ（getEventById）。説明欄の印・券 ID・担当・開始と終わりが全部合うときだけ消し、1つでも合わなければ何も消さず repair_required。時刻で走査しない** | `gas-trial-invite.test.js`（D1〜D3・B2） |
| I-TRI17 | **/resv の取り込み（_lbResvCalendarOnly）は招待の予定（invite_hold・trial_invite・直し中）を kind=trial・origin=calendar として入れる（券 ID で B1 と担当の予定を1組・設計105 改訂5 で改めた）。Worker の calendarToBooking は kind 'trial' だけを受け、trial_invite 等の別の名前は cal_bad。calsync の埋まりからは除外しない** | `gas-trial-contract.test.js`（R1〜R5・K1）、`gas-resv-s3-trial-import.test.js` |
| I-TRI18 | **締めの状態（_lbTrialMonthState）は OPEN／CLOSED／UNKNOWN。billing の numbers_closed の1行目（最新の1回）だけを読み、開けない・形が違う・書き出し（export）しか無いときは今の月以外 UNKNOWN。予定を消すのは OPEN だけ** | `gas-trial-result.test.js`（M1〜M9） |
| I-TRI19 | **知らせは1つの体験に結果の知らせ2回（終わりの時刻・翌朝 9:00）まで＋確かめ直しの日ごとに1回。1回目が送れていなければ2回目も送らない。知らせの段は tick の開始から3分30秒を過ぎたら入らず、独自の予算30秒・1回20件、続きは作業の状態で決める** | `gas-trial-sweep.test.js`（N5〜N7・N14・K1〜K5・Q1〜Q4） |
| I-TRI20 | **知らせの正本は trial_notices（同じ鍵は1行）。sending のまま10分を過ぎたら stuck（自動でも手でも pending に戻さない）。failed は3回で dead。30日の期限の判定は知らせを作る前に同じロックの中。手で送り直すのは鍵 <元>\|resend の1件だけ** | `gas-trial-sweep.test.js`（N10〜N13・T1〜T10・K6） |
| I-TRI23 | **招待の確定の知らせ（本人・担当と紹介者・スタッフのグループ）は、同じ確定について宛先ごとに最大1回。送る前にロックの中で宛先ごとの作業（trial_notices・kind c_cust／c_staff／c_group）を sending で置き、鍵が在る宛先は送らない＝送った直後に落ちても2通目は出ない。作業を置けなければ送らない（見回りが、確定から30分以内・体験の前・notified_at が空の券だけ置いて送る）。結果：届いた sent／400番台（429 を除く）は dead（送り直さない・本人なら行に line_ng・担当への同じ1通に「届いていない」を添える）／例外・応答が読めない＝届いたか分からないは stuck／ほかは failed で見回りが送り直し3回で dead。sending のまま10分で stuck。stuck・dead は日次点検 trial_confirm_stuck（招待が開いているとき・結果の trial_notice_stuck には混ぜない）。手の送り直しは <元>\|resend の1回だけ。体験の開始を過ぎた・取り消した分は送らず skipped。結果の知らせの段（lbTrialNoticeStage）は kind c_* を選ばない。★担当宛て（c_staff）が dead／stuck になったら、その時点で行に alerted_at（trial_notices の末尾に後から足した列）を書いてオーナーへ1回だけ知らせる（_lbTrialOwnerPush＝届かなければ通知の待ち行列。文に宛先のトレーナー名と日時だけ・お客様の名前を出さない）。alerted_at が在る行は知らせない** | `gas-trial-confirm-once.test.js`（A1〜A4・B1〜B8・R1〜R2・F1〜F12・X1〜X10・V1〜V4・S1） |
| I-TRI24 | **お客様の招待の画面は［この日時で予約する］の近く（プライバシーの1行の直前）に「体験の料金は、担当トレーナーにご確認ください。」の1行だけを出し、金額は書かない（確定の LINE には足さない）。トレーナーの招待の一覧の［取り消す］は、確定済み（status=used）のときだけ押す前に「〇〇様 日時 の体験を取り消します。お客様に取り消しの LINE が届きます。」を確かめ、やめたら何も送らない。確定前の招待は確かめない。名前を出すのはトレーナーの画面だけ（2026-12-16 オーナー決定）** | `liff-trial.test.js`（F3・FE1〜FE2・RV1〜RV4） |
| I-TRI21 | **D1 の trial_log の形は trialSchemaOk（列の名前・型・NOT NULL・既定値・主キー・CHECK）で、受け口・数値タブ・日次点検の3か所が同じように確かめる。合わなければ受け口 503（何も書かない）・数値タブ checking・日次点検 warn。basis は NOT NULL・3つの CHECK・受け口も3つ以外の行を書かずに数える。GAS の _lbTrialRowPut は段1〜3 で basis を引数に取らず常に none** | `trial-rows.test.js`（T3〜T6・U10・G1〜G5）・`gas-trial-log.test.js`（Q1〜Q3） |
| I-TRI22 | **見送りの理由は複数で、`decline_reason` に許す鍵（LB_TRIAL.REASONS）だけを REASONS の順のカンマ区切りで持つ（1つの古い行もそのまま読める）。許さない鍵が1つでも混じる・見送りで0個は保存しない。［その他］のときだけのひとこと `reason_note`（100字まで・空白だけは空・式にしない）はシートの trial_log だけに置き、D1・Logger・応答・一覧に出さない。数値は1件が2つ選べば各理由に1ずつ（母数＝見送りの件数を並べる）** | `gas-trial-result.test.js`（MR1〜MR18・H0〜H5）・`liff-trial.test.js`（RM1〜RM7・R2・P0・N2）・`trial-numbers.test.js`（N4b） |
| I-TRI25 | **招待の日時を変える（設計119・trialInviteMove）は、今ある2つの予定をその場で動かすことだけ（setTime）。予定 ID（＝trial_id・billing の明細の key・bookings.b1_event_id）・題・説明欄・券 ID・trial_id・紹介者・お客様（氏名・電話・LINE ID・person_key）は変えない。動かした後に券に保存した ID で2つを読み直し、新しい時刻を入れた券の写しで印・券・担当・時刻が両方合うときだけ券と記録の時刻を直す（記録は rev+1・1行のまま）。合わなければ両方を元の時刻へ戻し BUSY、戻せない・券を書き直せないときは repair_required（券が正）・記録 repair=cal_pair・オーナーと担当へ** | `gas-trial-move.test.js`（M1〜M13・X1〜X5・B1〜B2・D1） |
| I-TRI26 | **日時を変えられるのは open（期限内）と used（開始前）だけ（revoked・cancelled・expired・web は ALREADY・直し中は REPAIR_REQUIRED）。権限は取り消しと同じ（_lbTrialMayTouch）＋招待を作るときと同じ日時の規則（_lbAdminSlotGuard・noCal）。空きは B1 の重なりで、この券の B1 の予定を ID で除く（[消化] は席を空ける）。同じ時刻は重なりより前に SAME。open は今の時刻で新しい開始の3時間前を過ぎたら TOO_LATE（ちょうどは通す）・期限は _lbTrialInviteExpiry(作った時刻, 新しい開始)＝作った時刻から24時間を超えない。freeze は頭で断る。予約の正本が D1 の間は Worker の trial_move を先に通す（W・設計105 改訂6・I-BK29）** | `gas-trial-move.test.js`（S1〜S21）・`gas-resv-inventory.test.js`（T1-5）・`gas-resv-s3-trial-move.test.js` |
| I-TRI27 | **お客様への変更の LINE は used のときだけ・ロックの外で1回（同じ時刻は SAME で送らない・送る直前に券の開始が自分の書いた時刻でなければ送らない）。トレーナーへは担当と紹介者で、押した本人（requireTrainer の結果）を除く。届かない（400番台・宛先なし）は担当への2通目と notice=failed・分からない（例外）は notice=unknown。スイッチ LB_TRIAL_MOVE（未設定＝off／owner＝オーナーだけ／on）が開いていなければ一覧の move も処理も閉じる** | `gas-trial-move.test.js`（N1〜N8・S17〜S20）・`liff-trial.test.js`（MV1〜MV10） |
| I-TRU25a | **（設計120 段A-1・まだどこからも呼ばない）予定の題は billing の `_parseEventTitle` と同じ読み（`_lbTrialParseTitleWide`：[消化]・【振替】・[RESERVED]／[MIGRATED] を外し _ で3つ以上・振替と [TEST] は読まない）で、体験の種別（体験・[RESERVED]体験・HPB体験・カウンセリング）だけを返す。channel は `_lbTrialChannelOf` の7段（HPB の印 → hpb／HPB体験で印なし → hpb・hpb_manual／招待の印 → referral／admin_hold か _line → manual／TEL：と Email： → lp／ほか → calendar／体験でない → unknown）だけで決め、utm から推測しない** | `gas-trial-120a.test.js`（W1〜W8・W0〔会社 repo があるとき billing.gs の実物と写しの一致〕・C1〜C8） |
| I-TRU37 | **（段A-1 で鍵の部分）指紋の鍵は秘密 `LB_TRIAL_KEY_SECRET` の HMAC-SHA256（`_lbTrialKeyOf`・先頭40桁）。秘密を作るのはオーナーの `lbTrialKeySecretInit` だけで、鍵も印 `LB_TRIAL_KEY_SECRET_AT` も無いときだけ作り、今ある鍵を決して上書きしない。状態は OK／NONE／SECRET_LOST（印だけ）／KEY_WITHOUT_MARK（鍵だけ）／UNREADABLE（読めない）の5つで、OK 以外は指紋を作らない。作り直しは SECRET_LOST のときオーナーの判断の後の `lbTrialKeySecretRecreateAfterOwnerDecision` だけ・印の付け直しは KEY_WITHOUT_MARK のとき `lbTrialKeyMarkRestoreAfterOwnerDecision` だけ。値を実行ログ・戻り値に出さない。日次点検は LB_TRIAL_HPB が on のときだけ（切り替えの前の遡りは指紋の鍵を使わない） trial_key_secret_missing（NONE）・trial_key_secret_bad（ほか）。★hpb_id／src_ref で先に探す部分は段A-3・A-4 で足す** | `gas-trial-120a.test.js`（K1〜K12・D1〜D4・D7） |
| I-TRU42a | **（段A-1 で上限の検めの部分）遡りの上限 `LB_TRIAL_BF_UNTIL` は `YYYY-MM-DDTHH:MM(:SS)+09:00` の形だけを受け、空・形が違う・1970 より前・今より後なら ok にしない（丸めない）。入れるのは `lbTrialBfUntilSet` の1回だけ（既に値があれば ALREADY・おかしな値は入れない）。日次点検は LB_TRIAL_BACKFILL_ON が on で ok でなければ trial_bf_until_bad。★時刻で厳密に分ける部分は段A-4 で足す** | `gas-trial-120a.test.js`（U1〜U7・D5・D6） |
| I-TRU43 | **体験の記録を作る処理（LP＝`_lbTrialOnWeb`・枠を作る＝`_lbTrialOnAdmin`）が行を作らなかった理由を握りつぶさない：記録が off（off_*）・予定が無い（no_ev_*）・ロックの取り損ね（busy_*）・例外（fail_*）・呼び出し元の catch（outer_*＝コード.js makeReservation・LineBooking.js makeAdminBooking）を、経路ごと・日ごと（直近3日）に `LB_TRIAL_SWEEP.routeDay` へ数える（今までの合計 route.busy・route.fail も残す）。日次点検 trial_route_fail（warn）は昨日と今日の no_ev・busy・fail・outer の合計（off は入れない）** | `gas-trial-120a.test.js`（R1〜R9） |
| I-TRU29 | **（設計120 段C・切り替えの前の遡り＝B1 の予定だけ）遡りは何度走らせても1予定に1行（鍵＝予定 ID）。作る前にロックの中で読み直したシートで trial_id を探し、在れば空の欄（channel・電話・hpb_id）だけ埋めて結果・担当・時刻を変えず遡りの印も付けない。作る行は route=sweep・backfill_run（回の ID）・bf_state=owner・channel（_lbTrialChannelOf）・LP は説明欄の電話・HPB は説明欄の予約番号。遡りが直接書くのはシートの trial_log だけ（予定を作らない・消さない）。D1 へは今の写しの経路（lbTrialPushRows）で許可した列（D1_COLS）だけが届く（契約率が D1 の trial_log を読むため＝意図どおり。氏名・電話・HPB の予約番号は出ない）** | `gas-trial-120c.test.js`（B6〜B13・B33・L1） |
| I-TRU26a | **（段C の遡りで）HPB の予約番号（hpb_id）1つに行は1つ。同じ予約番号の予定が別に在れば2行目を作らず hpbDup に数える** | `gas-trial-120c.test.js`（B14） |
| I-TRU31 | **遡りは warmupCache の末尾で1回45秒（tick の開始から3分を過ぎたら入らない）・ロックは20行ごと。進んだ場所（月）と回数・所要を LB_TRIAL_BACKFILL に残し、月を最後まで見終えた後にだけ印を進める（途中で切れた月は次の回に頭から＝在る行は飛ばす）。最初は数えるだけの回（dry）で、書かない。結果は数と状態だけ（lbTrialBackfillReport・氏名・電話を出さない）** | `gas-trial-120c.test.js`（B1〜B5・B30〜B32） |
| I-TRU32 | **遡った行（backfill_run あり）には ①結果の知らせを作らない・送らない（作る所と送る直前の読み直しの2か所・知らせの遅れにも数えない） ②「来なかった」で B1 の予定を消さない・D1 を取り消さない・noshow_kept を付けない（締めた月でも＝毎日の trial_late_noshow を鳴らさない） ③30日の自動の見送りを当てない。入会の自動（auto_contract）は当てる。bf_state=owner の行はオーナーにだけ出し（トレーナーは見えず入れられない）、一覧は今の行の後に遡った行を新しい順・ホームに bfResults** | `gas-trial-120c.test.js`（G1〜G9・O1〜O5） |
| I-TRU41 | **遡りは予約の正本のモードが ledger のときだけ（`_lbResvMode`・Script Property を自分で読まない）。入口とロックを取るたびの中で確かめ、d1・freeze・関数が無いときは書かない。上限 LB_TRIAL_BF_UNTIL が途中で変わったら止める** | `gas-trial-120c.test.js`（B20〜B26・W2） |
| I-TRU42 | **遡りが触る予定は開始 < LB_TRIAL_BF_UNTIL（時刻で厳密に・日に丸めない・今−7日の境は使わない）。上限ちょうどの予定は入れず、1ミリ秒前は入れる。始めるのは上限が正しいときだけ** | `gas-trial-120c.test.js`（B0・B9）・`gas-trial-120a.test.js`（U1〜U7） |
| I-TRU46 | **（設計120・2026-12-25 オーナー決定）体験報酬を払わない体験は scope='excluded'（D1 trial_log の列・migration 0060・CHECK (scope IN ('','excluded'))・trialSchemaOk の TRIAL_SCHEMA の末尾と TRIAL_CHECKS）。押せるのはオーナーだけ（trialScopeSave・_lbIsOwnerRole・トレーナーは FORBIDDEN）。結果の欄（attended・outcome）は変えず、元に戻すと前の結果のまま。cancelled は使わない。対象外の行は結果の一覧・ホームの件数・結果の知らせ・前日のリマインド・30日の自動の見送り・入会の自動（auto_contract）・知らせの遅れから外し、結果の入力（trialResultSave）は SCOPE_EXCLUDED で断る（対象に戻せば今まで通り）。オーナーには一覧と別に返す（画面は畳んだ「対象外 n件」から［対象に戻す］）。scope は D1 へ（D1_COLS）・scope_by（owner／auto_kind／auto_title）・scope_at はシートだけ** | `gas-trial-120x.test.js`（S1〜S14・R1〜R5・R12〜R13・L1〜L6） |
| I-TRU47 | **契約率（trainer-rates.js contractCounts）は scope='excluded' の記録を母集団（来店・入会・来なかった・未入力）・判定できない予定・記録に無い体験・食い違いのどれにも入れず、excluded に数えて注記に出す。calc-inputs.js は trial_log の scope を読む（期間の読みと、締めの明細の鍵で引く読みの両方）。体験タブ（n_trial・trial-numbers.js）も対象外を数えず excluded の件数だけ返す（画面は「対象外（体験報酬なし） n件」）。D1 の受け口の移り変わり（scope の無い行も受ける）は 2026-12-27 に閉じた（I-TRU52）** | `gas-trial-120x.test.js`（W1〜W8・R6〜R11）・`trial-rows.test.js`（T3） |
| I-TRU48 | **（12-26 に I-TRU49 で置き換えた）自動の対象外は遡った行のカウンセリング（auto_kind）と、今の題が billing の報酬の種別でない遡った行（auto_title）。オーナーの手が勝つ。書くのは引数が厳密に false のときだけ** | `gas-trial-120t.test.js`（G1〜G14） |
| I-TRU49 | **（設計120・2026-12-26 オーナー決定）体験の種別のタグ（tag：lp／hpb／other＝体験報酬あり・referral／invite／counseling＝なし・not_trial＝体験ではない）が正本。scope はタグから作る値（報酬なし＝excluded）で、別に持たない。タグ・scope の値を作るのは `_lbTrialTagFields` だけ、書くのは `_lbTrialTagPut`（と、新しい行を作るときの `_lbTrialRowPut` の推定）で、`_lbTrialRowPut` は印（LB_TRIAL_TAG.TOKEN）の無い呼び手からの tag・scope の欄を断る（guard.badTag）。鍵のそろえ直し（設計121）は印つきで古い行のタグを写す。タグで分かる流入元（lp・hpb・referral・invite→referral）は channel も同じ書き込みで決める** | `gas-trial-120t.test.js`（T1〜T6・O13） |
| I-TRU50 | **推定（tag_by=auto）は新しい行を作るとき（カウンセリング→counseling〔新しい行にも・12-26 裁定〕・route invite か channel referral→invite・遡った行の今の題が招待→invite／報酬の種別でない→not_trial・hpb→hpb・Web→lp・ほか→other）と、オーナーの `lbTrialTagAutoDry`／`lbTrialTagAutoWrite`（引数なし）。オーナーが選んだ行（tag_by=owner）は自動で変えない（判定と読み直しの2か所）。#177 でオーナーが［対象外］を押した行（タグなし・scope=excluded・scope_by=owner）は推測せず「タグ未選択」。タグを選べるのはオーナーだけ（trialTagSave）・#177 の trialScopeSave は USE_TAG。報酬なしのタグは契約率・体験タブから外すだけで、結果の一覧・結果の入力・入会の自動は今まで通り。店の内側（トレーナーの結果の一覧・トレーナーへの結果の知らせ・入会の自動・30日の自動の見送り・結果の入力＝SCOPE_EXCLUDED）から外すのは体験ではない（not_trial）とタグ未選択の対象外だけ（`_lbTrialHidden`）。D1 は tag・channel（migration 0061・CHECK・trialSchemaOk）・受け口の移り変わり（tag・channel・scope の無い行）は 2026-12-27 に閉じた（I-TRU52）。体験タブは体験ではないを notTrial に別に数える。遡った LP の行の流入元は `lbTrialUtmFillDry`／`Write`（Reservation シートを読むだけ・開始の分＋電話が一意のときだけ・上書きしない）** | `gas-trial-120t.test.js`（G1〜G14・O1〜O12・D1〜D6・U1〜U4・L1〜L10） |
| I-TRU51 | **（設計120・2026-12-26 CEO 裁定）お客様への知らせ（招待の確定の知らせ `_lbTrialSendConfirm`・`lbTrialConfirmRetry`・前日のリマインド `lbTrialRemindTomorrow`・取り消しの知らせ）はタグ・scope・`_lbTrialHidden`・`_lbTrialExcluded` に依らない。止める根拠は取り消し（attended=cancelled）と開始時刻だけ（タグは店の内側の分類で、お客様が予約していることは変わらない）。契約率の注記の「対象外」には体験ではないも含む** | `gas-trial-120t.test.js`（C1〜C4・O10） |
| I-TRU52 | **（2026-12-27）/trial/rows の受け口の移り変わり（scope・tag・channel の無い行も受ける・#177〜#179）は閉じた。列が TRIAL_D1_COLS と完全に一致する行だけを受け、足りない・余分な欄の行は丸ごと 400（書かない）。根拠＝本番の GAS（a3c7bce）は `_lbTrialD1Row` が `LB_TRIAL.D1_COLS`（scope・tag・channel を含む）の全部の欄を毎回作って送る（送るのは `lbTrialPushRows` の1か所と心拍の空の rows だけ）** | `gas-trial-120x.test.js`（W3〜W5）・`gas-trial-120t.test.js`（D4・D4b・D5）・`trial-rows.test.js` |
| I-TRU53 | **（設計120・2026-12-27 オーナー指示・手引き B20）体験の結果のカードは、押すたびに送らない。来た／来なかった・入会／検討中／見送り・理由とメモ・タグ（オーナーだけ）は手元で選ぶだけで、最後の［保存］1回で送る。送る間は そのカードだけ「保存中」（他のカード・他の画面は止めない）。送るのは `trialResultSave` の1回（結果とタグを1つのロック・1回の rev 照合で書く・タグを送れるのはオーナーだけ＝トレーナーは FORBIDDEN）。体験ではない（not_trial）を選ぶと結果の入力を隠し、タグだけを書く（来た・入会などの結果は変えない）。元に戻す（5秒）は結果もタグも前の値へ。古い GAS（返事に tagSaved が無い・タグだけで BAD_REQUEST）に当たったら画面が `trialTagSave` で2回目を送る（反映の順に依らない）。結果とタグは同じ書き込み（`_lbTrialRowPut` の1回・タグの値は `_lbTrialTagFields`）で、rev は1つだけ進み、片方だけ残らない。書けない行（`_lbTrialRowPutOk` が断る＝`_lbTrialRowPut` が null を返す理由のすべて）なら、来なかったの予定を消す・D1 の取り消し・元に戻すの控えの前に BUSY を返す（結果だけの経路も同じ）。体験ではない・タグ未選択の対象外（`_lbTrialHidden`）の行は、報酬ありのタグ（lp・hpb・other）を一緒に送るときだけ結果を受ける（報酬なしのタグや、タグなしで結果を送れば SCOPE_EXCLUDED。タグだけなら選び直せる）。古い GAS で2回目のタグが落ちたら「結果は保存しました。タグは保存できませんでした」と分けて見せ、タグは前の値に戻して選び直せ、結果の［元に戻す］は1回目の rev で効く。対象外の箱のタグのチップは選ぶ1つでそろう操作なのでその場で保存し、送る間はそのチップだけ「保存中」** | `liff-trial.test.js`（R1〜R14・RM1〜RM8・EX1〜EX3）・`gas-trial-120t.test.js`（L4〜L6・S1〜S17） |
| I-TRI28 | **見回りが確定済みの招待の B1 の予定を作り直したら（hold_b1_id ≠ trial_id）、開始の前で予約の正本が ledger のときだけ、記録の鍵 trial_id と券の trial_id を新しい B1 の予定 ID にそろえる（設計121・_lbTrialRekey）。新しい鍵の行は古い行の中身を写し、古い行は消さずに attended=cancelled・repair=rekeyed で残す。数える側（n_trial・契約率の材料）は repair=rekeyed の行を数えない（経営の書き出し SQL_S4 は会社側の設計書と同じ文の契約で今回は変えない＝予約1・取り消し1に出る）。そろえきれなければ券は直し中のまま次の回へ（鍵で引くので冪等）。そろえない場合は「来なかった」が券の hold_b1_id の予定を印で確かめて使う。見回りは招待の印のある B1 の予定に行を足さない** | `gas-trial-repair-id.test.js`（K1〜K6・D0〜D4・N1〜N2・Q1・P1〜P4・X1〜X6）・`gas-trial-sweep.test.js`（G2） |
| I-RM1 | **前日メール（LB_REMIND_FIX が on）は、明日＝JST を明示して作った 00:00:00.000〜23:59:59.999（`remindTomorrowJst_`・スクリプトのタイムゾーンに頼らない）の候補について、同じ開始の分（JST の yyyy-MM-dd HH:mm・'Asia/Tokyo' を明示＝シートのタイムゾーンや秒の端数に頼らない）で同じ電話（説明欄の `TEL：` と台帳の電話を `_lbNormPhone` で比べる）の B1 の予定があるときだけ送る。送る直前（sending を取った後）にもう一度その分の予定を確かめ、無ければ skipped(gone_before_send)、カレンダーが読めなければ skipped(calendar_recheck_error)（分けて数え、オーナーへも分けて出す）。無い・電話が無い・カレンダーが読めないときは送らずに数える。★既知の限界：B1 の予定は人がカレンダーの画面で消す（ロックの外）＝直前の確かめから Gmail の受け付けまでの間（1秒ほど）に消された分は送ってしまう** | `gas-remind-fix.test.js`（R1-1〜R1-6・R6-1・R8-1・G1-1〜G1-5・G2-1〜G2-3・G7-1〜G7-3・G8-1〜G8-3） |
| I-RM2 | **remind_log は回の最初に1回だけ読む（末尾から3000行・直近9日）。読んだ範囲のいちばん古い行が9日より新しく、その前にも行があれば、その回は送らずに止める（log_overflow・オーナーへ）。そのときの最後の行の番号と、この回で自分が足した行の数を持つ。ロックの中で「今の最後の行 − 覚えた番号 − 自分の追記の数」（ほかの実行の追記）が200を超えたら、その1件から後は送らずにその回を止める（log_overflow・記録の押し出しで止めた n）。超えなければ、この回に増えた行を全部（200行＋自分の分まで）末尾から読み（行番号に頼らない＝途中の行が消されて詰まっても、その後の追記を見落とさない・自分の追記で押し出されない）、その鍵の最後の行（無ければ回の最初の読み）が sending・sent・stuck・failed・dup なら送らない。無ければ sending を追記してから送る。skipped は止めない。log_overflow が何日続いているかを `LB_REMIND_OVERFLOW`（JST の日付と日数）で数え、毎朝のオーナーへのメールに「止まり続けている（n 日連続）」を出す（止まらずに終えた日に消す）。★限界1：同じ回の中で、途中の行の削除と200行を超える追記が重なると、差が小さく見えて気づけない。行を消すのは人の手だけ（GAS は remind_log を消さない）で、追記は1日数行の見込み＝1回の実行（数秒）の間に重なることは実質ない。★限界2：末尾3000行がすべて9日以内だと毎回止まり続ける。3000行を9日でためるには1日333行以上が要る（LP の体験は1日数件）＝今の店では起きない。起きたら日数のメールで分かる。直し方（古い行を別のシートへ移す）は設計119 段D の案** | `gas-remind-fix.test.js`（R2-1〜R2-4・R8-2・G3-1〜G3-3・G4-1〜G4-3・G6-1〜G6-2・G9-1〜G9-4・G10-1〜G10-4・G11-1〜G11-6） |
| I-RM3 | **sent＝Gmail が受け付けた。送る関数の例外は stuck（送り直さない）。sent／stuck を記録できなければ sending のまま。10分を過ぎて後続の無い sending は、次の回の最初にロックの中で鍵ごとに1回だけ stuck を追記する** | `gas-remind-fix.test.js`（R3-1〜R3-7・R8-3） |
| I-RM4 | **同じ鍵の Reservation の行が2つ以上なら、どちらにも送らず dup を1行追記してオーナーへ** | `gas-remind-fix.test.js`（R4-1・R4-2・R8-5） |
| I-RM5 | **前日メールの実行ログ・remind_log・オーナーへのメールに氏名・メールアドレス・電話・例外の文（e.message）を出さない（理由の鍵＝例外の名前だけ。off の今の経路も）。毎回オーナーへ件数（送った・送らない〔理由別〕・stuck・dup・止まった理由・版の印 LB_REMIND_BUILD）を今のメールで出す。スイッチが読めなければ off（今の経路）** | `gas-remind-fix.test.js`（R5-1〜R5-3・R6-5・R7-1〜R7-4・R8-4・G5-1〜G5-3）・`trigger-safety.test.js`（⑤ 版の印） |
| I-RA1 | **担当の付け替え（設計82・line_reassignTrainer）は台帳の E・F列、2人の担当のカレンダー、B1 の題の担当の姓と説明欄だけを変える。日時・status・予約ID・session_id・種別・来店人数・残数・名簿の契約上の担当は変えない** | `gas-reassign.test.js` 1-1・1-2・1-4 |
| I-RA2 | **新しい担当の空き（シフト内かつ埋まりなし・1F が on なら 1F も・時間は元の予定の開始〜終了＝体験は90分）は書き込みのロック（reassign）の中で確かめ、同じロックの中で作る。ロックが取れなければ BUSY・読めなければ SLOT_CHECK_UNAVAILABLE で何も書かない** | `gas-reassign.test.js` 2-1〜2-6・7-14 |
| I-RA3 | **書く順番は 新しい担当に作る → 台帳 → B1 の題 → 元の担当から消す。B1 を書けなければ台帳を戻し、戻せたときだけ新しい予定を消す＝「台帳は新しい担当・新しい担当のカレンダーに予定なし」をどの途中でも作らない** | `gas-reassign.test.js` 3-1〜3-7 |
| I-RA4 | **認可は名簿を読み直した直後に、台帳の行の担当（r[4]）とオーナー役だけで決める。スイッチ LB_REASSIGN（無し＝off／owner／on）が許さなければ NOT_LIVE** | `gas-reassign.test.js` 4-1〜4-8、`liff-reassign.test.js` 1-1〜1-6 |
| I-RA5 | **消す・書き換える予定は、ロックの中で「開始が一致・形（✅／[RESERVED] 種別_元の担当の姓_）・顧客名・_line・説明欄の customer_id・タグがあれば予約ID」でちょうど1件に決まったものだけ。決まらなければ TRAINER_EVENT_UNCLEAR／B1_EVENT_UNCLEAR で何も書かない。システムが作っていない行（ID が L で始まらない・calendar_sync・manual_link）とレンタルは NOT_SUPPORTED** | `gas-reassign.test.js` 5-1〜5-11・7-6〜7-10 |
| I-RA6 | **お客様へは何も送らない。新しい担当と元の担当へ1通ずつ（残数の文なし＝I47）・ロックを放した後（I19）。結果は booking_metrics に REASSIGN_<コード>（氏名・予約ID・LINE ID なし）で、予約の成否とは別勘定** | `gas-reassign.test.js` 1-6〜1-8・7-18・9-5 |
| I-RA7 | **担当替えの知らせ（設計82 §14）は宛先ごとに1回だけ送り、送れたかを見る。LINE ID が空・名簿が引けない・送れない・例外は「送れなかった」として warn（notify_new_failed／notify_old_failed）と NOTIFY_FAIL_<理由>（用途 reassign_new／reassign_old）に残す＝日次点検の notify_fail と段「担当替え」の reassign_ok に数が出る（母数は REASSIGN_OK×2）** | `gas-reassign.test.js` 10-1〜10-6 |
| I-RA8 | **元の担当の予定を消せなかったとき（old_event_left）は、ロックの中で直し直しの記録 `LB_REASSIGN_FIX`（予約ID・担当2人の ID・開始・予定 ID・印。氏名・顧客ID なし・30件／8,000バイトまで）に積み、日次点検の段「担当替え」が書き込みのロック（reassign）の中で台帳（予約ID がちょうど1行・confirmed・担当＝新しい担当・開始が同じ）と予定（同じ開始・✅の形・顧客名・customer_id・予定 ID・印）が全部合うときだけ消す。合わなければ消さずに reassign_fix_owner（C）。積めなければ fix_not_recorded・REASSIGN_FIX_UNRECORDED。開始から1日過ぎた記録は期限切れとして数えて落とす。試し実行では消さない。オーナーの消す関数 lbReassignFixClear も同じロックの中で読んで消す（取れなければ BUSY）** | `gas-reassign.test.js` 11-1〜11-22・13-4・13-5、`gas-lock-syntax.test.js` ④-2 |
| I-RA9 | **B1 は題と説明欄を書いた後に読み直して確かめる。題が違えば今どおり台帳を戻す（請求は題を読む＝題は必須）。説明欄だけ違えば success＋b1_desc_not_updated で直し直しに積み、日次が B1 の予定 ID・題が新しい担当の形・台帳の照合が合うときだけ説明欄を直す** | `gas-reassign.test.js` 12-1〜12-7 |
| I-RA10 | **担当替えはロックの中でも開始前を確かめる（Q9）。台帳と B1 の題は書き込みのロック（ScriptLock）を持ったまま書く＝予約 GAS の締め（closeAllocationMonth・同じ ScriptLock を待つ）は途中を読まない。billing の請求の締め（runMonthlyProcess）は既定で前月（getTargetPeriod）＝開始前の予約しか替えない担当替えと交わらない（billing.gs は会社リポジトリ・変えていない）** | `gas-reassign.test.js` 13-1〜13-3 |
| I-RA11 | **未登録客の枠（admin_hold・台帳に行が無い）の付け替え（設計82 改訂2・line_reassignTrainer の holdEventId）は台帳を書かない。B1 の予定は ID で引き作り直さない（会員登録後の同期の重複の除外＝列13 が同じ ID）。変えるのは B1 の題の担当の姓・説明欄の担当の行と監査の1行・2人の担当のカレンダーだけ。書く順番は 新しい担当に作る → B1 の説明欄 → B1 の題 → 元の担当から消す（題を書けなければ説明欄を戻し新しい予定を消す）** | `gas-reassign-hold.test.js` H1-*・H6-*・H7-1〜H7-2（本物の同期で新しい担当に1行・2回目で増えない） |
| I-RA12 | **対象は説明欄に「channel：admin_hold」の行・種別が通常／モニター・台帳に取り込まれていない（列13 が同じ ID、または同じ開始・同じ名前の confirmed／consumed が無い）枠だけ。ロックの中で、題の姓と説明欄の担当の行（1行）が画面の今の担当と同じ・同じ開始に名前を含む B1 の予定がこの1件だけ・元の担当の ✅ が名前を含むもの1件で題が完全一致・admin_hold・終わりが同じ・新旧の担当の姓が名簿で1人。どれかが崩れたら何も書かずに断る（体験・レンタルは NOT_SUPPORTED）。枠の削除（deleteAdminSlot）も同じ書き込みのロックの中。スイッチは LB_REASSIGN と LB_REASSIGN_HOLD（既定 off）の弱いほう。設計105 S3 の R＝予約の正本が D1 の間は TRUTH_D1 で断る（admin_hold には D1 の op が無い）** | `gas-reassign-hold.test.js` H3-*・H4-*（H4-12〜15＝スイッチ）・H5-*・H8-5・H9-1、`liff-reassign-hold.test.js` 1-*
| I-RA13 | **会員登録の後に同期で取り込まれた行（channel calendar_sync・予約 ID G/W の形）の担当替え（設計82 改訂3）は、列13 の B1 の予定が admin_hold の枠（admin_hold の行・種別が通常／モニター・題の姓と名前と説明欄の担当が台帳と同じ・同じ開始に同じ名前の B1 の予定がこの1件・元の担当の ✅ が1件で題の完全一致・admin_hold・終わりが同じ・新旧の姓が名簿で1人）とロックの前と中の両方で確かめられた行だけ。スイッチは LB_REASSIGN_HOLD（off・owner でオーナー以外は NOT_SUPPORTED）。HPB など admin_hold の行が無い calendar_sync・manual_link・取り込んだ振替・レンタルは今まで通り NOT_SUPPORTED。書く順番・巻き戻し・知らせ・S3（_lbS3Reassign）は I-RA1〜I-RA10 と同じ・直し直しの記録は h:1（日次の照合は admin_hold の形で予定を決める）。画面は line_reassignCheck（読むだけ・ロックなし・書かない）が ok の行にだけ［担当を替える］を出す（一覧の channel は Worker・GAS の両方）** | `gas-reassign-imported.test.js` I1-*〜I7-*、`liff-reassign.test.js` 5-* |
| I-MX1 | **経営ダッシュボードの集計の口（会社の設計 mgmt-dashboard §3-2・2026-12-11）は、スイッチ MGMT_EXPORT が厳密に "on"・鍵 MGMT_EXPORT_KEY が登録済みで一致、の両方を通るまで D1 に触らない（記録も書かない）。HTTP は鍵の前の失敗を 403 の `denied` 一語にまとめ、RPC は off／unavailable／denied を返す。失敗の形は `{ok:false, reason}`（7語）で、想定外の例外も中で捕まえて internal（メッセージ・SQL を返さない）** | `mgmt-export.test.js`（X1・X3） |
| I-FG1 | **友だちの関門（設計108）は会員本人の登録・新しい予約の6操作（`LB_FRIEND_OPS`＝selfRegister・verifyMembership・makeReservationLine・makeRecurringReservation・makeBatchReservation・makeTransferReservation）だけを、書き込みに届く3つの入口すべて（`_lbDispatch` の先頭・`liffApi`・`doPost`）でロックの前に確かめる。取消・変更・代行・トレーナーの操作は止めない。`LB_FRIEND_GATE` が厳密に 'on' で profile が 404 のときだけ `NOT_FRIEND` を返し何も書かない／'log' は数えるだけ／それ以外は LINE へ問い合わせない。確かめられないときは通す（E-FRIEND1）。控えるのは友だちである答えだけ（1時間）。数（`LB_FRIEND_STAT`）に LINE ID を書かない** | `gas-friend-gate.test.js` F1〜F6・W1〜W4 |
| I-FG2 | **画面の友だちの関門（設計108）は会員と未登録だけ（トレーナー・代行は対象外）。起動は fetchBoot と getFriendship の両方がそろってから1回だけ描く。友だちでない（false）は何回でも通さない・確かめられないは起動で3回目に通す・確定の前は通す。サーバーの NOT_FRIEND は確定・登録・まとめて予約で専用に分岐し、照合（`_verifyBooked`）へ流さず追加の画面へ。友だちになったら元の画面へ戻るだけで自動で送らない** | `liff-friend-gate.test.js` 1〜8 |
| I-MX2 | **HTTP の道は `/mgmt/export` の完全一致・GET だけ（他は本文なしの 405）で、index.js の POST 判定より前。CORS を返さない。RPC の道は src/main.js の MgmtExport.exportCounts（wrangler の main は src/main.js・default は index.js の fetch・scheduled そのもの）** | `mgmt-export.test.js`（X2・X3） |
| I-MX3 | **返すのは件数だけ。キーは許可リストと完全一致。媒体は14語（入会の媒体だけ unk:no_link／unk:multi／unk:bad_value を足す）。customer_id・体験の campaign・tr_ の slug を返さない（LP の campaign で tr で始まるものは `tr` に、CAMPAIGN_RE を通らないものは `other` にまとめる）** | `mgmt-export.test.js`（X4〜X6・X13〜X15） |
| I-MX4 | **契約は status が active・ended で customer_id のある行だけ。60日以内の次の契約は同じ続き（終了にも更新の外にもしない）・61日目からは復帰。終了は60日を過ぎるまで暫定。区分は続きの最初の行で normal（通常・フルサポート）／rental／monitor／unknown_class。mode は monthly・ticket 以外を unknown。入会月のチケット行は更新に数えない。customers.contract_status は使わない** | `mgmt-export.test.js`（X7〜X12・X16・X22・X23） |
| I-MX5 | **集計を返すのは、契約の同期（sync_state contracts）が行あり・ok=1・26時間以内、かつ体験の心拍（KV trial:hb）が45分以内で trial_log の形が合う（trialSchemaOk）ときだけ。それ以外は not_ready で何も返さない。as_of＝min(契約の同期の JST の前日, 心拍の JST の前日, to の月の末日)。as_of より後に始まる契約は終了・更新の判定にだけ使い、as_of より後の体験は数えない** | `mgmt-export.test.js`（X18・X21・X24） |
| I-MX6 | **範囲は暦の月だけ（YYYY-MM・from≦to・最大3か月・to は JST の今月まで）。外れたら bad_range** | `mgmt-export.test.js`（X17） |
| I-MX7 | **D1 の集計の文は W 1本＋S1〜S6 の batch 1回＝7本（ほかに表の形の確かめ2本・記録2本＝書く・180日より古い行を消すを1回の batch で）。1つの文が2,001行、または合計が2,000行を超えたら JSON を作らずに too_large。応答が 256KB を超えても返さずに too_large。鍵が通った後の結果は mgmt_export_log（0051・時刻・道・理由・行数・時間だけ・保持180日）に残す** | `mgmt-export.test.js`（X19・X3・X26） |
| I-MX8 | **SQL は会社の設計書 §3-2-5 の完成文と一字一句同じ（写しは worker/test/fixtures/mgmt-export-sql）。媒体の規則は routes/mgmt-export.js の CHANNEL_RULES_TRIAL・CHANNEL_RULES_PAGE の2つだけに書き、そこから CASE 式を組み立てる。規則・語を変えたら MX_VERSIONS.spec を上げる** | `mgmt-export.test.js`（X25・X20） |
| I-OCA1 | **開始後の無料取消（設計115）はオーナーだけ・スイッチ `LB_OWNER_CANCEL_AFTER='1'` のときだけ・開始から7日以内（ちょうど7日は通す）・開始の月が今月（JST）・締めていない月・`confirmed` の行だけ。判定の順は NOT_STARTED→TOO_OLD→PAST_MONTH→CLOSED_MONTH（Worker も同じ順・締めは GAS）。どれかが崩れたら何も書かない。入口は line_ownerFreeCancelAfter だけ（今の取消・オーナーの無料取消は開始後は今どおり PAST）** | `owner-cancel-after.test.js` ①・②・⑤・⑦-1〜3、`resv-cancel.test.js` A-1〜A-3・A-8 |
| I-OCA2 | **書く前に請求が読む予定（B1・1F）を、開始の一致と題の顧客名の完全一致で1件以下に決める（部分一致・[消化]・2件以上・13列目の ID と違う＝CAL_UNCLEAR・1F に請求が読む形の予定＝CAL_1F・何も書かない・D1 のときも Worker の前に）。台帳が正本のときは B1 の1件を消して読み直し、残れば（読めなければ）CAL_FAILED で台帳を書かない** | `owner-cancel-after.test.js` ③・④-3 |
| I-OCA3 | **Worker の cancel は `afterStart:true` のときだけ開始後を受け、actor owner・outcome owner_free・7日・同じ月を確かめる。`afterStart` は真のときだけ指紋に入る（今の取消の指紋は1文字も変えない）** | `resv-cancel.test.js` A-1〜A-8、`owner-cancel-after.test.js` ④-1・④-4 |
| I-VH1 | **来店の履歴（設計117）は読むだけ。来店＝台帳 `confirmed`（D1 `booked`）で開始が今より前、当日取消＝`consumed`（回数に入れず一覧に「当日取消」）、`cancelled`・`changed` は出さない（会員の「これまでの記録」と同じ分け方）。回数は今月・先月・先々月（JST の月）、一覧は3か月前の同じ日の0時（JST・無ければ月末）から。GAS（`getVisitHistoryForTrainer`）と Worker（`lib/visit-history.js`）は同じ台帳から同じ答え。当日取消を数えるかは `VH_COUNT_SAMEDAY`／`LB_VH_COUNT_SAMEDAY` の1か所（既定 false）** | `visit-history.test.js` B・G1・W1（W1-4 が GAS と Worker の突き合わせ） |
| I-VH2 | **見られる範囲は残数と同じ（Worker `canSeeCustomer`・GAS `_lbTrainerMaySeeCustomer`：トレーナーは担当と担当なし・オーナーは全員・名簿に無い会員は誰にも出さない）。会員の端末からは届かない（許可表 trainer だけ）。返すのは日時の文字・担当の姓・札だけ（顧客の氏名・予約 ID・会員 ID を返さない）** | `visit-history.test.js` G2・W2・W1-5・P1、`entry-perms.test.js`（visitHistory） |
| I-VH3 | **写しが古い（予約 20分）・その会員の書き込みを写しが含まない（I79）ときは Worker は答えず GAS へ。台帳が読めないときは 0回と言わない（NO_SHEET）。画面は読めない・形が違う・古い GAS（UNKNOWN_ACTION）のとき欄を出さない。書き込みの直後は端末が GAS に聞く（EDGE_HOME_ACTIONS）** | `visit-history.test.js` W3・G2-6・S3・P3 |
| I-VH4 | **回数の分母（設計117 改訂1・2026-12-24）＝その月の月額の契約の回数（残数の画面の「月{q}回」＝GAS `_lbBuildHome` の quota＝`_lbMonthlyCoverage` と同じ数）。繰越・回数券は入れない（分子の来店は回数券・振替でも1回）。選び方は割当器と同じ（その月を覆う月額の行のうち開始の月がいちばん新しい行＝初月だけ別の行の月はその行・ペアも支払いが月額なら月額の行）。判定できない月は `of` の鍵を作らず画面は今の「n回」（0 と言わない）：契約の写しが I53 で古い・列の地図が壊れている・残数の計算が要確認を返す形（`_lbRowsToEntitlements` の issues・割当器が断る月額の行・今の月までに同じ開始の月で回数か繰越の上限が割れている）・その月を覆う月額の行が無い（回数券だけ・契約なし・切れた月）・0回の月。Worker だけが付ける（GAS の `line_getVisitHistory` は分母を返さない＝落ちたときは回数だけ）。返すのは数字だけ（契約の行の中身・氏名・ID を返さない）** | `visit-history.test.js` C1〜C6（C6＝`_lbComputeRemaining` の freq と全部の組で一致）・S5・S6 |
| I-VH5 | **今月の回数＝来店＋今月のこれからの予約（設計117 改訂2・2026-12-24 オーナー要望・見出しは「予約の履歴」）。予約＝D1 `booked` で開始が今以後かつ JST で今月中（来月の予約・当日取消・無料取消・変更前は入れない）。`counts[0]` に内訳 `visit`（来店）・`upcoming`（予約）を付け `n＝visit＋upcoming`。先月・先々月は来店だけ（内訳の鍵を作らない）。一覧は今のまま過去の予約だけ（これからの予約は画面の上の「今後のご予約」と重なるので出さない）。**Worker だけ**が予約を数える（GAS の `line_getVisitHistory` は来店だけ・内訳の鍵なし＝画面は内訳を出さない＝区別できる）。画面は内訳を今月だけ・両方0以上の整数・合計が n のときだけ受け、外れたら欄ごと出さない** | `visit-history.test.js` V1〜V8・W1-1・W1-4（GAS の n＝Worker の visit）・C1-2・S1-9・S7・S8 |

★**新しい不変条件を足したら、この表に「守っている検査」を必ず書く。**
　空欄のまま残すと、2026-10-09 のように**検査が飾りになっていても気づけない**。

---

## 4. 語彙表（★同じものの別名。ここを間違えると静かに壊れる）

| 意味 | 台帳（GAS） | D1の写し | 変換している場所 |
|---|---|---|---|
| 予約が有効 | `confirmed` | **`booked`** | `gas/PushToEdge.js`（`_edgeReservations`） |
| 当日消化 | `consumed` | `consumed` | 同 |
| 取消 | `cancelled` | `cancelled` | 同 |
| 変更 | `changed` | `changed` | 同 |
| 会員に見せるセット・種目の文（設計78） | — | 表は `karte_tr_sets.note`・`karte_tr_ex_notes.note`／**会員の応答は `remark`** | `worker/src/lib/member-set-remark.js`（`attachMemberSetNotes`） |
| （設計69）予約の正本の形 `bookings.status` | 上と同じ4語 | 同じ D1 の語彙（booked…） | 順変換 `worker/src/lib/booking-import.js` STATUS_TO_D1／逆変換 `worker/src/lib/resv-input.js` D1_TO_LEDGER（照合が両方の一致を見る＝I-BK6） |
| （設計92）予約の長さ（押さえた分） | 台帳の16列目 `session_min`（30/60/90・空欄＝体験90・他60） | `bookings.session_min`（NULL＝台帳が空欄）・`end_at`＝開始＋長さ | 順変換 `booking-import.js` ledgerToBooking（`_lbResvLenOf`・30/60/90 以外は bad_duration）／逆変換 `resv-input.js` ledgerRowFromBooking（16要素）／GAS の写し `_edgeReservations`（読めない行は送らない） |
| （設計92）ライトのコース | 契約表の既存の「コース」列に「ライト」 | 写し `calc_contract_rows.row_json` のコース列（`calc_meta.contract_cols.course`） | 答えの表 `_lbLightLenDecide`（gas/BookingRules.js の区切りと worker/src/light-len.js は1文字も違わない＝`light-len-drift.test.js`） |
| （設計92）月3の繰越の上限＝1（`LB_CARRY_CAP_TABLE` の `3: 1`） | ★ライトのスイッチと独立（off の60分の月3の会員にも反映した時点で効く・会社の決定0289） | 同じ表（gas/Allocate.js・worker/src/allocate.js・billing の写し） | `carry-cap-3.test.js`・`allocate-drift.test.js` |
| （設計92）30分の枠の組 | `buildAvailableSlots` の返り値の別の項目 `slots30`（JSON にすると落ちる） | `slots_cache.payload.slots30`（大きすぎれば落として `slots30Omitted`） | 送る `_edgeSlotRows`／読む `slots.js readCache`（内部の呼び手 compat にだけ渡す） |
| （設計117）予約の履歴（旧 来店の履歴）の札 | 来店＝`confirmed` かつ開始が過去／当日取消＝`consumed` | 来店＝`booked` かつ `start_at` が過去／当日取消＝`consumed` | GAS `_lbVhKind`（gas/LineBooking.js）／Worker `vhKind`（worker/src/lib/visit-history.js）。写しの変換は上の `_edgeReservations` |
★2026-10-09、台帳の語彙で数えたため**通常の予約を1件も数えていなかった**。

### カルテの種目の部位・重量（★2026-11-06）
| 意味 | 画面（表示） | D1・Worker の鍵 | 変換している場所 |
|---|---|---|---|
| 部位 | 胸／脚・尻／背中／肩／腕／体幹／その他 | chest／legs／back／shoulder／arm／core／other | `liff/karte.js` の `PART_KEYS`（鍵の正本は `worker/src/lib/karte-exercises.js`） |
| 部位がまだ無い（共有の一覧に無い名前） | 名前からの推定（`PART_RULES`）・当たらなければ「その他」 | 表に行が無い（`k_exercises` に出ない） | `liff/karte.js` の `partKeyOf` |
| 自重 | 重量の欄が空／表示は「自重」（会員の画面は `mk_bw`） | weight_kg **0** | 画面の `buildPayload`（空→0）・`wLabel`／index.html の `_mkW` |
★「一覧に無い」と「その他（other）」は別の事実（無い＝誰も分類していない・other＝分類した結果その他）。

### トレーニングの記録の印（★2026-11-07・設計38）
| 意味 | メモ | 画面（表示） | D1・Worker |
|---|---|---|---|
| 補助 | `50×10+5` | `+補助5`（会員 `mk_assist`） | `karte_tr_set_ext.assist_reps` 5（reps は10のまま）。ドロップの段は `karte_tr_drops.assist_reps` |
| ドロップ | `10×10+0×10` | `10kg×10→自重×10` | `karte_tr_drops`（親の set_id・drop_seq 1）。**karte_tr_sets には無い** |
| 無理やり | `80×5(できない)` | `（無理）`（**会員には出さない**） | `forced` 1（印なし＝NULL）。要求では `forced: true` のときだけ鍵を付ける |
| 挙がらず（設計105） | `100×0` | `100kg × 0（挙がらず）`（会員 `mk_fail`・**会員にも出す**） | 要求は `reps: 0`・D1 は `karte_tr_fails`（karte_tr_sets に無い）・応答は `reps: 0`・`e1rm: null` |
| 数字の無い種目 | autoKnown と一致する名前だけの行 | `実施のみ`（会員 `mk_done`） | `karte_tr_exercises.done_only` 1・本セット0行。要求では `doneOnly: true`・`sets: []` |
| 種目の並び | 行の順 | 新しい回は入力の順 | `ord`（古い回は karte_tr_exercises が無い＝名前順／会員は set_id の順） |
| 種目（構造の単位） | — | ord ごとのかたまり | (session_id, ord)。自己ベスト・推移だけ exercise の名前 |
| 受付の版 | — | 取り込みのボタン・補助の欄は33のときだけ | `karteSchemaFor(env, who)`＝切替が開けば33・閉じれば32（定数 KARTE_SCHEMA=33 は最大値） |
★新しい鍵は「値ではなく鍵があるか」で判定する（`drops: []` も新しい鍵・`assist: null` は400）。

### AI の下書き（v2）の欄 → 入る場所（★2026-11-26・設計66）
| AI の欄 | 確認画面 | 入る場所 |
|---|---|---|
| exercises.note（種目中の指導） | 種目のメモ | その種目の **1セット目のメモ**／数字の無い種目は**種目のメモ**（karte_tr_ex_notes・設計67）（入らなければ社内メモ `種目名：…`） |
| exercises.sets[n].note（セットの備考） | 種目のメモの `nセット目：…` の行 | 元の n 番目と対応するセットのメモ（対応が切れたら社内メモ `種目名：nセット目：…`） |
| summary.flow | 今日の流れ | 社内メモ `今日の流れ：…`（種目名・数字だけの行は確認画面に出す前に外す） |
| condition／coaching／hearing／next_actions | 各欄 | 社内メモ `状態：`／（接頭辞なし）／`ヒアリング：`／`次回やること：` |
| caution・unclear | 見るだけ | どこにも入れない（注意することへ） |
| member_message／member_todo | お客様に見える欄（既定オフ） | お客様へ／次回までに（社内と重なってよい） |

### 録音・AI の同意の取り方（設計98）の語彙（★2026-12-10）

| 取り方 | karte_consent_rec | karte_consent_log.method | 証拠 | k_summary の recConsent.how |
|---|---|---|---|---|
| self（会員本人が会員画面で） | recorded_by '@member'・method 'line' | 'line' | karte_consent_answers（agreed・版） | 'self' |
| staff_verbal（トレーナーが文面を読み上げ口頭で） | recorded_by＝trainer_id・method NULL（CHECK が paper/line だけ） | 'staff_verbal' | karte_consent_staff（how・confirm・版・trainer_id・at） | 'staff_verbal'（staff の行と時刻・版・記録者が一致するときだけ。一致しなければ how を付けない） |

### 体験の記録（設計90）の語彙（★2026-12-07）

| 体験の記録 | 意味 | 別の場所での呼び名 |
|---|---|---|
| trial_id | B1 の予定 ID | billing の明細の ev:・bookings.b1_event_id と同じ種類の値 |
| route | invite（招待）／admin（枠を作る）／web（Web の体験予約）／sweep（見回りが見つけた）／hpb（段4 から） | — |
| trainer_id／referrer_id | 担当（枠の持ち主）／紹介したトレーナー。★混ぜない（流入元の表と同じ考え方） | reservations の5・6列目／utm_source の tr_<slug> |
| attended | 空＝未入力／yes／no／cancelled（体験の前に予定が消えた・取り消した） | — |
| outcome | 空／joined（入会）／considering（検討中）／declined（見送り） | — |
| decline_reason | 見送りの理由の鍵。複数は REASONS の順のカンマ区切り（`price,other`）。空は自動の見送り（auto_30d）など（数値では `?`） | 画面の［料金］…［その他］＝LB_TRIAL.REASONS |
| 仮押さえ／確定済み／直し中 | 説明欄の channel：invite_hold／channel：trial_invite／券が repair_required | 未登録客の枠は channel：admin_hold（別のもの） |
| 締めの状態 | OPEN／CLOSED／UNKNOWN（billing の numbers_closed の1行目から） | 設計84 の source=close |

### 契約率の体験の母集団（設計84 §30・★2026-12-24）の語彙

| 意味 | 予約の表（bookings） | billing の締めの明細（numbers_closed_rows） | calendar_events | trial_log |
|---|---|---|---|---|
| 予定の鍵（B1 の予定 ID） | `b1_event_id`（getId() のまま） | `key`（key_kind='ev'・getId() のまま） | `event_id`＝getId()＋'#'＋開始ms（★形が違う・繰り返しの回ごとに一意にした値） | `trial_id` |
| 体験の種別 | `countType`（book_type に「体験」・kind=trial・HPB の文字で HPB体験） | `type`＝billing の `_parseEventTitle` の種別（`体験`／`[RESERVED]体験`／`HPB体験`） | **無い**（effect・reason だけ・題名を残さない） | kind |
| 担当 | `trainer_id` | `trainer_key`＝題名の担当名を予約 GAS が完全一致で trainer_id に（当たらない＝'?'） | B1 の行は **無い**（role=trainer のときだけ） | `trainer_id` |
| 結果 | 知らない（booked は予約どおり・consumed は当日キャンセルの消化） | 知らない | 知らない | `attended`・`outcome`（★正本） |

### 流入元（`utm_source`）の値の意味（★2026-11-05 に確定）

| 値 | 意味 |
|---|---|
| `tr_nakano` / `tr_suzuki` / `tr_oki` | **トレーナーの紹介**。どのトレーナーの口・名刺・SNSから来たか |
| `instagram` / `google` / `line` / `facebook` | 広告・公式アカウント |
| `mail` | モニターの選考通過メールの中継（`tokowaka-gym.com/r/`） |
| `direct` | UTMが付いていない。**紹介から来て途中で別ページへ出た人もここに落ちる** |

★**`utm_source`（誰経由）と「担当トレーナー」（誰の枠を取ったか）は別の列。**
　`reservations` の8列目が流入元、5・6列目が担当。
　「鈴木の紹介で沖の枠を取った」を区別して残すために分けている。混ぜてはならない。

紹介URLの形（唯一の定義は `worker/test/utm-referral.test.js`）：

```
https://reservation.tokowaka-gym.com/?utm_source=tr_<slug>&utm_medium=referral_trainer&utm_campaign=trial_referral[&utm_content=<貼り先>]
```

- **`utm_campaign` に月を入れない。** 名刺・QRを刷り直さずに使い続けるため。いつ来たかは台帳の日時で分かる
- **`traffic_type=internal` を付けない。** 付けるとGA4の自社トラフィック除外に当たり、紹介が1件も計測されない
  （`traffic_type=internal` は `utm_source=staff`＝スタッフ確認用だけに付く形）
- `tr_` の形は `worker/src/routes/pagehits.js` の `SOURCE_RE` に合わせる。合わないとLP側の到達が `none` に落ちる

### `pack_id` の作られ方（★2026-10-09 に実態を確定した）

```
Script Property  LB_STRICT_ID_MODE === 'on'  → 契約表の 'pack_id' 列を読む（不変のID）
                 それ以外（★既定は off）     → 読まない。**必ず合成する**
合成の形         'CT' + 開始日のms + '_' + 終了日のms + '_' + シートの行の番号
```
★**いま本番は合成IDを使っている**（`_lbStrictIdMode` の既定が off・`gas/LineBooking.js:3518`）。
　シートに `pack_id` 列があっても、strict が off なら読まない。

### 何が起きるか
```
契約表に行を1行挿入する  → 以降の行の番号がずれる → pack_id が変わる
開始日・終了日を直す     → pack_id が変わる
```

### なぜ「読まない」方式で救われるか（2026-10-09・設計13）
```
古い pack の行     世代の印が外れる → **読まれない**
新しい pack の行   作られる（used は 0 から）
引当               毎回「消して入れ直す」ので、新しい pack_id を指す
used               トリガーが新しい行に積み直す
```
＝**IDが変わっても、読む値は整合する。**

### 棚卸し（`opening_used`）との紐付け
`opening_used`（移行前に使った枚数）は `pack_id` で紐付いている。照合の順序は：
```
① 完全一致を探す
② 無ければ「末尾の '_行番号' を除いた値の完全一致」を探す（_lbPackPrefix）
   ★「前方一致（startsWith）」ではない。末尾を落とした値どうしの一致
③ 一致しない／候補が複数 → OPENING_PACK_UNRESOLVED
```
`OPENING_PACK_UNRESOLVED` が出ると、**その会員のD1の作り直しは止まる**（I5）。

★だから**「開始日を直すとチケットが復活する」は誤り**（2026-10-09・Codexの指摘で訂正）。
　止まるので、古い行がそのまま残る。顧客に出るのは写しのまま。

### それでも残る危険（★正確な形）
```
誤った完全一致   行を移動したあとのIDが、別の既存packの旧IDと**偶然一致する**
                 → 止まらずに、間違ったpackへ棚卸しを割り当てる
                 ★同じ開始日・終了日のpackが複数ある会員では、
                   行番号のずれを常に安全に吸収できるとは言えない
```
→ 切り替えの合格条件（§4-2）に「同じ `CT<開始>_<終了>` のpackが複数ない」を入れる。

### 本筋は `LB_STRICT_ID_MODE` を on にすること
ただし**順序が重い**（strict は顧客ID列も同時に有効化する）。
```
1. 顧客ID列を全対象行へ書き戻す
2. pack_id を全チケット行へ採番する
3. 新規登録時の顧客IDの書き戻しを有効にする
4. チケット追加時の pack_id の採番を有効にする
5. ★migration_balance.packs_json の鍵を、旧い合成IDから新しい固定IDへ変換する
   （変換しないと、明示IDは合成IDと結び付かない＝全会員で棚卸しが解決しない）
6. dry-run で全部の棚卸しが解決することを確かめる
7. LB_STRICT_ID_MODE = on
8. ★入力を押し直して source_version を進める
9. withAlloc=1 で全会員を作り直す
10. 照合と shadow が通ってから使い始める
```
★8を飛ばすと危ない。空欄の行があれば作り直しは止まるが、
　**古いD1の行は残る**。世代を進めていなければ、読む側はそれを読み続ける。
　進めれば `behind` になって答えない＝安全側に倒れる。

---

## 4-2. ★段階3-b の切り替えの合格条件（「採番済み」の代わり）

合成IDのままでも切り替えは成立する（古い行は読まれず、引当を入れ直すので
`used` が新しい行に積み直される）。ただし次を**全部**満たしてから。

```
□ 全会員の作り直しが withAlloc=1 で完了（blocked 0・skipped 0・issues 0）
□ 世代：stale 0・ahead 0／いまの世代の行数と記録した行数が一致
□ 照合（quota-verify）が pageOk=true。主キーの集合も一致（keyChecked > 0）
□ shadow が十分な母数で食い違い0
□ ★棚卸しの鍵（openingPacks）が**全部**、完全一致か「一意な末尾除去一致」で解決する
    OPENING_PACK_UNRESOLVED = 0 ／ OPENING_OVER_TOTAL = 0
□ ★同じ会員の中に、同じ 'CT<開始>_<終了>' のpackが**複数ない**
□ D1の used が、作り直した引当の合計とpackごとに一致
□ D1が答えないとき、写しへ確実に落ちることを実データで確認
□ 切り替えの作業中は、契約表の行の挿入・移動・日付の修正を凍結する
```
★**「棚卸しの解決そのもの」を検査対象にするのが、固定IDの採番に代わる本質的な条件。**

### 月のキー
```
'YYYY-MM'（JST）。UTCで作ると日本の深夜に前月になる
```

---

## 5. 読み取りの契約（★いつ `null` を返すか）

### `readHome`（写しを読む・`worker/src/routes/boot.js`）
`null` を返す6つ：`no_customer` / `no_row` / `bad_json` / `month_missing` / `bad_shape` / `no_computed_at`
★設計45（I79）：その前後に門。写しが書き込みの印を含まない会員（`dirty_seq > home_covers_seq`・NULL）・門が読めないときも `null`（`readHomeDiag` を呼ぶ前と、値を全部読んだ後）
★返り値には**写しに無いものが後から足される**：`month` / `computedAt` / `stale` / `ageMs`
　→ shadow で比べるときは**この4つを除く**（でないと毎回必ず食い違う）

### ★写しにしか無い値（D1からは作れない）
```
transferCredits   振替権（ホームの「振替 N回」＋予約画面の①通常/②振替の分岐）
                  振替権は transfer_credits シートにしかない。D1に無い
                  ★写しのトップレベルに入れている（月ごとに分かれない）
                  ★手順4（顧客に出す）のときは**写しから補う**。
                    補わないと顧客の画面から振替が消える
```
★2026-10-09 まで、これが**写しに入っていなかった**。
　GASは memberStatus の `home` の**外**に置き、Workerは `home` の**中**を読んでいた
　＝Worker経由では常に `{ available: 0 }`。**振替権を持つ会員が振替で予約できなかった。**
　shadow のために「顧客に返す値の一覧」を作ろうとして初めて気づいた。
→ 再発防止：`worker/test/home-fields.test.js` が
　「Worker が `home.XXX` として読む鍵が全部そろっているか」を機械で確かめる。

### `readRemainDiag`（D1から作る・`worker/src/lib/remain-from-d1.js`）
答えない理由：`no_customer` / `out_of_range` / `no_version_row` / `not_built` / `behind` / `behind_write`（書き込みの通し番号より前の台帳で作り直している・設計20） /
`read_failed` / `version_changed` / `row_count_missing` / `row_count_mismatch` /
`coverage_missing` / `base_freq_missing` / `overage_missing` / `overage_bad_shape` / `overage_out_of_range` / `overage_mismatch` / `as_of_stale`（設計27：支払い待ち）
★`{ type: null }`（契約が無い会員）は**正常な答え**。`null`（答えない）とは別物。

### 範囲のずれ（★2026-10-09 に踏んだ）
```
書く側   fromMonth..toMonth（呼び出しごとに違う。全員ぶんは当月〜翌月、
         二重書きは recordsFrom〜当月+2か月または最も先の予約月）
読む側   表示は当月と翌月だけ。ただし**件数の照合のために全部の月を読む**
照合     ★作り直しが保存した範囲（built_from_month / built_to_month）を使う。
         URLで渡さない（渡すと推測になり、正しい行を「欠けている」と誤判定する）
```

---

## 6. 呼ばれ方の事実（★設計の前に確かめる）

| 経路 | いつ呼ばれるか | shadow の対象 |
|---|---|---|
| `routeBoot`（入口 boot） | ★**どの画面からも呼ばれない**（2026-10-17 に確定。LIFF の EDGE_MAP に `boot` が無い） | ✅（だが0回） |
| `compatMemberStatus`（入口 compat_member） | 会員が起動したとき1回（LIFF `line_boot` → `c_boot` → `compatBoot` → ここ）＋`getMemberStatus` | ✅ |
| `compatCustomerHome` | トレーナーが顧客カードを開くたび | ✅ |
| `compatBookingOptions` / `routeBookingOptions` | ★**候補を選び直すたび** | ❌ 確定を遅くしない |
| `customerDetail` | 上から連鎖 | ❌ |
| `m_myConsent`（会員の同意・設計44） | 起動の印 memberConsent が true／'unknown' のときだけ、**起動ごとに最大1回**（言語の切り替え・ホームの描き直しで聞き直さない）。印のために compatMemberStatus は切替が on でないとき karte_consent_rec を PK で1行、顧客・残数と並べて読む | — |
| `c_myKarte`（会員のカルテ・設計35） | 会員がホームを開いたときと、タブを開いたとき＝**起動ごとに最大1回**（画面側で持つ）。MEMBER_KARTE が 'on' のときだけ。GAS へ送り直さない（EDGE_MAP に載せない）。★設計91：MEMBER_KARTE_TRAINING が on のときは、その1回で会員1人の全セット（回の上限 1000）と karte_exercises（上限 501 行）も読む＝トレーナーの k_trainingAll と同じ重さ（点は上限 4000） | ❌ |

| `k_training`／`k_trainingAll`（トレーナーの記録・設計62 段1） | トレーニングのタブで一覧を描くたび各1回（直す画面の復元から入ったときは k_training だけ。k_training＝直近3か月の読み＋older の1つ／k_trainingAll＝全期間の集計の読み3つ〔自己ベスト・推移・日付〕・会員1人の全セットを読む＝開店からの期間では数千行の見込み・本番は未計測）。［編集］を押すたびに `sessionId` の1回（集計なし）。過去の日付の記録の画面で `before` の1回（集計なし）。「3か月より前」「続き」は押したときだけ | ❌ |
| `mgmtExport`（経営ダッシュボードの集計の口・RPC MgmtExport.exportCounts／GET /mgmt/export・2026-12-11） | **予定：mgmt Worker の週1の定時処理から1回（失敗したら同じ週に最大3回）・過去分の取り込みは3か月ずつ4回**。MGMT_EXPORT が "on" でない間は0回（既定オフ）。1回で D1 の文11本（集計7・表の形2・記録2〔書く・180日より古い行を消す〕）。本番の D1 での所要時間は未測（ローカルの SQLite では 2,000行で応答 約155KB） | — |
| `t_home`／`t_flags`（タスク連携・設計113） | トレーナーの一覧（ホーム）を描くたびに各1回（t_flags は t_home が通ったときだけ）。t_home は閉じていない回のうち自分の担当・依頼・全員宛てを最大300行＋回ごとに束ねた数の再帰の1文。t_flags は会員に紐づく閉じていない回を全部読む（本番の行数は未計測・段1 で見る）。`t_member` はお客様の詳細を開くたび1回。TASK_HUB が閉じている間は入口で 503（D1 は印の1文だけ） | — |
| `c_visitHistory`／`line_getVisitHistory`（来店の履歴・設計117） | お客様の詳細を開くたび1回（トレーナー・オーナー）。D1 は会員の3か月の予約（索引 idx_resv_cust）と trainers 全件の2文＋門（鮮度1・I79 の前後2）。分母（改訂1）に計算の材料の鮮度1・calc_meta 1・その会員の calc_contract_rows 1 を足す（I53 で古ければ鮮度の1文だけ）。GAS へ落ちたときは台帳を7列×全行1回 | — |
| `runTaskHubCron`（設計113・scheduled の5分ごと） | 毎回：印の読み1・hub_stat の cron 1行。closed は1日1回の照会（在籍のトレーナー数ぶん LINE の profile）だけ。開いていれば回の作成（1回500行まで・1日 TASK_HUB_GEN_PER_DAY まで）・後回しの戻し（200まで）・束ね・期日の判定（50まで・readCalendar 最大3回／回）・朝のまとめ（1日1回）・送信（30通・20秒まで） | — |

★`ctx`（`waitUntil`）は**すべての handler に一律で渡る**。
　「`ctx` があるから比べる」にしてはいけない。入口の意思は別に渡す。

★書き込みの直後35分は、画面がWorkerではなくGASへ直接聞く。
　＝**予約・取消の直後はWorkerに来ない**（shadow で見たい場面がいちばん観測しにくい）。
　★設計43（2026-11-13・スイッチ WL_DEFAULT_ON=false・`?wl=1` の端末だけ）：予約・取消・変更の後は、残数・予約一覧は Worker へ戻し、
　　空き枠だけ「書き込みの後に読み始めた写し」と Worker が比べられるまで GAS（I78）。枠の写しが追いつくのは
　　設計42 のすぐ押し出し（約30秒）か10分ごとの押し出し。それまで枠は GAS（上限は今と同じ35分）。
　★設計45（スイッチ LB_EDGE_DEFER・既定オフ）：オンのとき予約・取消・変更の写しは応答の後ろ（一回限りトリガー）で送る。
　　その間、**別の端末・トレーナーの画面**も、その会員の残数・予約一覧は Worker が答えず GAS（I79）。
　　オーナー・トレーナーの一覧は誰か1人の書き込みで GAS に落ちる（写しが届くまで）。書き込みをした端末は今と同じ35分 GAS
　★設計45b（スイッチ LB_NOTIFY_DEFER・既定オフ）：オンのとき予約の会員宛・トレーナー宛、取消の会員宛・担当宛の LINE は応答の後ろ
　　（一回限りトリガーの起動の遅れ＝本番の分布は未計測・最悪は TICK で約6分半・WARM で約15分）。その枠のトレーナーへの取消は今どおり応答の前

---

## 7. 天井（構造的な上限）

| | 上限 | いまの状況 | 当たったら |
|---|---|---|---|
| GASのトリガー | 20本 | コード上21ハンドラ分。既存に相乗りで回避（設計45 の写しの後ろ回しも既存の一回限りトリガーと5分ごとの同期に相乗り・`gas-edge-defer.test.js` ⑦ が集合を固定。設計45b の LINE 通知の後ろ回しも同じ2つと `warmupCache` に相乗り・`gas-notify-defer.test.js` ⑥。★設計90 の体験の記録・招待も新しいトリガーを作らない：掃除＝warmupCache の末尾・突き合わせと結果の知らせ＝lbCalSyncTick の最後・写し＝pushToEdgeLight の最後・日次＝lbNudgeDaily・リマインド＝sendLineReminders の末尾＝`gas-trial-log.test.js` R1〜R6） | 新しい定期処理を作れない |
| Script Property の数 | 画面から追加できるのは50個まで（2026-11-17 に超えた） | ★設計47 でコードが書く記録を3つ足した（`LB_WRITE_LOCK_COUNT`・`LB_EDGE_PUSH_COUNT`・`LB_LOCK_COUNT_BAD`）。スイッチは画面で足さず、エディタで押す関数で切り替える（`lbEdgeDeferSetOn/Off`・`lbNotifyDeferSetOn/Off`・`lbConsecSetOn` 等）。★エディタでコードを一時的に書き換えて実行しない（11/17 に HEAD を古い版で上書きした）。Off は値を消す（`'0'` を置かない） | 画面から新しいスイッチを足せない |
| 設計54 S1a | **トリガーを作らない**（一回限りトリガーと5分ごとの同期の最後に相乗り）。booking_metrics の6列目はセル1つ（既定の26列なら増えない＝グリッドの増分は 最大行数×max(0, 6−最大列数)）。送る段の1回は最大500行の読み・50件の送信 | 実装前に作業依頼 `remaining {wsPrecheck}` でグリッドと行数を数える | 超えたら次の回に続きから（カーソル） |
| 自己修理 P1 | **専用のトリガーは作らない**（lbNudgeDaily に相乗り）。修理で足すのは足した後 18本以下まで（普段の本数を超えない） | 本番は 2026-10-09 時点で18本（設計15）。★日次点検の見張り `trigger_near_limit` は **19本以上**で鳴る（＝この上限＋1・普段の18本では鳴らない・2026-12-07 CEO 判断 案(b)・`self-heal-triage.test.js` NL-1〜NL-5） | `skip_near_limit`（escalated） |
| Script Property 1つの値 | 9KB | 通知の待ち `LB_NOTIFY_PENDING` は 16件・8,000バイト（UTF-8）まで | 超えたら今の経路（応答の前に送る） |
| 設計92 ライトの記録 `LB_LIGHT_STAT` | コードが書く Property 1つ（画面から足さない）・直近3日・8,000バイト（UTF-8） | 要求の出口（`_lbWlFlush`・`_edgeLocked` の後・自動予約とリマインドの終わり・warmupCache の末尾）でまとめて1回 | 古い日から落とす・今日だけで超えたら書かない |
| 設計92 `slots_cache` の1行（1トレーナーぶん） | D1 の1行・1つの値は 2,000,000 バイト（公式・2026-12-11 に確認）。`LB_LIGHT.SLOTS30_MAX_BYTES`＝512KB（その半分以下） | 今の payload の実寸は**未確認**（作業依頼で測る） | 超えたら slots30 だけ落とす（slots は切り詰めない・slots:omitted／slots:too_big_base を数える） |
| 設計92 `/resv/import` の本文 `MAX_BODY` | 1,600,000（500行×16列×1セル平均200バイトの見積もり） | 今の最大の本文の実寸は**未確認** | 413（切り詰めない） |
| LINE通知の送り直し | 1回8件・90秒 | `warmupCache`（10分ごと）の末尾に相乗り。開始3分超なら見送り | 次の10分へ回る |
| 空き枠のお知らせ（設計37 改訂5） | 1回45秒・枠3つ・1枠3名 | `warmupCache` の末尾（送り直しの後）に相乗り。開始3分30秒超なら見送り | 次の10分へ回る（sent_partial・wait） |
| GASのバージョン | 200・削除不可（上限は「本数」＝`clasp versions` の件数。GASエディタの「番号」ではない） | 2026-10-06 の確認で 109本（以前ここにあった「188」は番号を本数と読み違えた値）。いまの本数は**未確認**（唯一の出所は GitHub Actions「GASを反映する」のログ）。床だけは分かる：反映ワークフローは残り5本以下で止まる＝直前の反映が成功していれば残り6本以上 | プロジェクト作り直し＝**LIFFのURLが変わる** |
| 保全部隊の口（設計68） | 本文 65,536 バイト（受ける・返す・inbox）・項目100・台帳60・読み取り1日200回・報告1日6件 | 最大構造で 約59KB（`squad-read.test.js` I-SQ1-14）。D1 の書き込みは1日 約30行＋読み取りの加算（鍵が合ったときだけ） | 超えたら 413／429（切り詰めない） |
| GASの実行時間 | 6分（★ただし 2026-10-10 に手で回した点検が557秒走った記録がある＝この環境の上限は未確認。決定0201） | 押し出しは打ち切り方式。★日次点検も開始4分で次の段に入らない（I-H36・2026-11-28） | 途中から再開する作りが必須 |
| D1の書き込み | 1日10万行（★索引の書き込みも数える） | 差分同期で抑えている。★例外 2026-12-01〜12-04：支払いの写し（/pay/snapshot）が15分ごとに名簿と契約行を全部入れ直し、推定6〜9万行/日（12/4 Cloudflare から無料枠の83%の通知が複数回）。12/4 に PAY を off で止め、設計75 §16（中身が同じなら印だけ進める）で1日 約0.1〜0.3万行に。★入れ直し方式の写しは「行数×(1＋索引)×回数×2（入れて消す）」で見積もる | 書き込みが止まる（予約の正本は Google 側なので予約は止まらないが、カルテ・支払いの印・体重の保存が失敗し、写しが古くなって GAS へ落ちる） |
| D1の読み取り | 1日500万行 | 余裕 | — |
| トレーニングの1回（`k_addTraining`・設計38。`k_editTraining`（設計58）は固定の文が9つ多い） | 種目20（数字の無い種目を含む）・本セット10/ord・ドロップ3/セット・合計60（ドロップを数える）・本文16KB | 1回の保存の文の数は最大でおよそ150（本セットごとに付加の文が1つ増える・以前はおよそ63）。D1 の公式の上限（2026-11-07 確認）：**batch() は文の数に関わらず1回の呼び出しで1クエリと数える**（呼び出しあたり Paid 1000／Free 50）。文ごとの上限＝引数100・文の長さ100KB。**30秒は batch 全体にかかる** | 30秒を超えれば保存全体が失敗（全部か無か）。関門③で最大に近い記録を1件保存して時間を確かめる |
| 社内メモ（`karte_notes.body`・設計63） | 4,000字（`KARTE_LIMITS.NOTE_CHARS`＝画面 `NOTE_MAX`）。決めたのは**本文16KB（`BODY_BYTES`）**：日本語1字3バイトで4,000字＝12KB＋次回やること500字＋ID トークン約1.3KB＋鍵＝約15KB。表に字数の CHECK は無い（体の注意 `karte_health_notes` は 2,000字の CHECK・過去のまとめは 4,000字の CHECK） | 2026-11-26 に 2,000→4,000。10,000字は本文16KB を超える＝上げるなら `BODY_BYTES` と一緒（全 action の入口の縛りが変わる） | 超える文は画面で押せない（切らない）。過去分の取り込みは1日分（メモ＋体の注意＋種目）の UTF-8 が16KB−2KB を超えると押す前に理由。それでも超えたら Worker は 413 TOO_LARGE（「入力が長すぎます。」） |
| 種目の一覧（`k_exercises`） | 表の生きた行500件・返すのも500件 | 2026-11-06 に作成 | 新しい名前・消した行の復活は EX_LIMIT。読みは表の主キー順に最大501行だけ（記録のセットは走査しない） |
| トレーナーの数値（設計84） | 予約 GAS のトリガーを増やさない（warmupCache の末尾・開始3分超は見送り）。billing は 0→1本（numbersTick・1時間ごと・オーナーがエディタのトリガー画面で置く＝ScriptApp を使わない。止まれば日次点検 numbers_stale（2時間超））。D1 の書き込みは numbers_* 合わせて1日 10,000 行まで（普段は件数の印だけ＋会員の写し 数百＋統計 約100） | 未反映 | 書かずに 429・日次点検 numbers_write_cap |
| タスク連携（設計113） | TASK_HUB 未設定（closed）の見回りは何もしない（書かない・LINE に照会しない）。新しいトリガーを作らない（Worker の5分ごとの scheduled に相乗り・GAS は日次点検の1段だけ）。LINE の通数：TASK_HUB_LINE_PER_MONTH（既定 1000）のうち即時は70%まで・残りは朝のまとめ用（W0＝`/quota/status?taskhub=1&w0=1` の line.used と quota から置き直す）。回の作成：1日 TASK_HUB_GEN_PER_DAY（既定 2000）行・1回500行。D1 の1日の書き込みは Worker の中から数えられない（Cloudflare の D1 の画面で読む） | 未反映（TASK_HUB 未設定） | 即時を止めて朝のまとめだけ（skipped(quota)・taskhub_warn）・枠を使い切ったら朝のまとめもオーナー宛て以外止める（オーナー宛ては1日1通送り続ける＝天井は C＋31 通）／作成は次の見回りへ（失わない・write_cap） |
★だから**反映はまとめて1回**。小分けに頼むと天井に当たる。

---

## 8. 変更の型（★これを始める前に読む）

### ★GASのコードを変えたとき
```
□ そのファイルの**版の印を上げる**（LB_EDGE_BUILD / LB_AUDIT_BUILD / LB_JOB_BUILD 等）
   ★上げ忘れると「反映済みの変更を未反映だと誤認」する（2026-10-09 に踏んだ）
□ 反映は**まとめて1回**（バージョン上限200・削除不可）
□ 反映後、出力の版の印が上がっているかを必ず確かめる
```

### 表に列を足すとき
```
□ 既定値を入れない（既定で埋めると「まだ作り直していない」が「正常」に化ける）
□ その列を読む側は、NULL のとき**答えない**か（§0）
□ 書く側と読む側の**範囲**がそろっているか（§5）
□ 照合（quota-verify）も同じ条件で見るか
□ 不変条件を足したら §3 に検査を紐付ける
```

### 読む経路を増やすとき
```
□ その経路は**何回呼ばれるか**（§6）。重い処理を足してよい経路か
□ 入口の意思をどう渡すか（`ctx` の有無で判断しない）
□ 新しい検査は**実際に走るか**。走った回数を出すか
□ 合否の式（`allGood` 等）にその結果が入っているか
   ★2026-10-09、入っていなかったため「不一致があっても全員一致」と出た
```

### 値を別の場所から作り直すとき
```
□ 両側の**語彙表**を作る（§4）。変換している場所を grep で見つける
□ 「行が無い」の意味が両側で同じか
□ 形の鍵を**ソースから機械で取り出して**突き合わせる（目で見ると漏れる）
□ 実データで突き合わせる段（shadow）を必ず挟む
```

### 画面に指の操作（スワイプ・長押し・ドラッグ）を足すとき（★2026-12-03・設計79）
```
□ 画面全体の左右スワイプ（liff/karte.js onTouchStart＝戻る・進む）と同じ指を取り合わないか。
   足した操作の行・部品を onTouchStart の除外（closest の一覧）に入れる。入れないと「行を左へ＝削除」と「右→左＝進む」が同時に起きる
□ 長押し（lpBind 8px/450ms）・縦のスクロール・入力欄・キーパッド（kb.on）・端 20px（端末の戻る）との順番を表にする
□ touchmove を止める受け口は指が触れる前から非 passive で置き、止めるのは操作の間だけ（触れた後に足すと止められない）
□ 描き直し（draw）で行が作り直されても、操作の結果は「始めた時と同じオブジェクトか」を確かめてから当てる
```

### 検査を足すとき
```
□ 実装を1行壊して、**落ちることを確かめる**
□ 条件（if）ごと見ているか。SQLやコードの字面だけを見ていないか
□ 走った回数を出す（0件が「一致」なのか「走っていない」のか区別できるように）
```

---

## 8-2. ★作業依頼（job）の出し方と、結果の読み方

**結果はCEOが自分で読める。オーナーに貼ってもらう必要はない。**
★2026-10-16 から**読み取りの鍵が必須**。このリポジトリは**一般公開**で、ops/job.json の requestId は誰でも見える。
　日次点検の結果に顧客の氏名が入る回があった＝IDだけを鍵にすると外から読めた。

```
0. 読み取りの鍵を手元で作る（乱数24バイトの16進。公開しない）。そのSHA-256を _rk にする
1. ops/job.json を書き換えて push
     {"op":"quotaBuild","requestId":"job-<時刻>-<乱数>","args":{…, "_rk":"<鍵のSHA-256>"}}
     ★公開するのはハッシュ（_rk）だけ。Worker が別の列に移し、GAS に渡す args からは外す
     ★_rk が無い・形が違う依頼は登録で断る（400 NO_READ_KEY・Actions が赤くなる）
     ★requestId は 24〜64文字の [A-Za-z0-9_-]
     ★op は許可一覧にあるものだけ（.github/workflows/edge-job.yml の case 行）
2. GitHub Actions が Worker へ登録する（★登録するだけ。結果は読まない）
3. GAS の edgeJobPoll が**1分ごと**に拾って実行し、結果を Worker へ返す
4. 読む： curl -sS -H "X-Job-Read-Key: <KEY>" "<EDGE_URL>/jobs/<requestId>"
     ★鍵が無い・違う・鍵の無い（古い）依頼は、状態だけ返して結果は返さない（withheld）
     ★EDGE_URL は liff/index.html に平文＝顧客のブラウザが叩く公開情報
     ★15秒ごとに最大10分ポーリングする（foreground の sleep は禁止なので背景で）
```
★**10分報告が無い作業（2026-12-15）**：読み取りの作業は pending に戻り、もう一度走る。**書き込みの作業（pushAll・quotaBuild・bodyImport 系）は戻さず `failed`・error `CLAIM_TIMEOUT` で閉じる**（二重に走らせない・2回目の結果で1回目の結果を上書きしない＝12/14 の quotaBuild {resv:export} で起きた）。遅れて届いた1回目の報告は1回だけ受ける。やり直すかは人が決める（同じ依頼を出し直す）。守る検査＝`jobs.test.js` 5b
★取り込み（設計69）が途中で止まったら：`quotaBuild {resv:"status"}` の `latest.runId` と `latest.received`（種類ごとに Worker が受けた行の数）から続きを作る。part は ledger→calendar→tcredit→cnote の順に400行ずつ。fromPart＝済んだ種類の part の数の合計＋最後の種類の floor(行数/400)（送り直しは冪等なので控えめに）。`{resv:"export", runId, fromPart}`

### ★作り直しの順序
```
① 入力を押す           {"op":"pushAll"}
② 作り直す             {"op":"quotaBuild","args":{"write":true,"alloc":true,"from":…,"to":…}}
③ 照合                 {"op":"quotaBuild","args":{"verify":true}}
```

### ★①で `source_version` が進むとは限らない（2026-10-09 に踏んだ）
```
pushAll は**差分同期**。内容が変わっていない行は書かない（same() で省く）
→ 実際にD1へ書いた会員だけ source_version が進む
→ 実測：契約88件中0件を書込（88件は変更なし）＝**1人も進まなかった**
★pushAll は削除差分を消さない。削除まで確定するのは**日次の完全同期**

★完全同期でも、中身が変わっていなければ `source_version` は進まない（2026-10-11・設計16）
  完全同期は全行を**書く**（synced_at が古い行を消す判断に要る）が、
  **世代を進めるのは中身が変わった会員だけ**。この2つは別の判断である。
  以前は同じ条件で判定していたため、毎晩4時に全員の世代が進み、
  **追いついている会員が 40名 → 3名 に落ちた**（顧客には写しが出るので害は無いが移行が進まない）
★`calcMeta`（契約表の列の並び）は全員を進める入力。
  進めるかどうかは `changedInput` で判断する（書いた文の数では判断しない）
```
`markBuiltStatement` は「いまの source ＝ 自分が読んだ世代」のときだけ印を進めるので、
source が 0 なら built も 0 ＝ 照合は `VERSION_NOT_BUILT` で全員を飛ばす。
**止まるのは正しい動き**（答えない側に倒れた）。「一致」と出るほうが危険だった。

### ★世代表を既存の入力へ後付けするとき（bootstrap）
```
□ **最初の作り直しより前に**基準世代を入れる（migration で）
□ 対象は作り直しと同じ集合（calc_contract_rows に載っている customer_id）
□ 基準は source=1 / built=0
□ ★既存の 0/0 の行も 1/0 に直す
   （作り直しは行が無ければ 0/0 を読み、その値をそのまま INSERT するため、
     一度でも作り直しが走っていれば 0/0 の行が既に在る。
     DO NOTHING では何も起きない＝2026-10-09 に作りかけた）
□ source>0 または built>0 の行は上書きしない
□ seed の直後は必ず not_built ＝ 顧客には答えない
□ seed のあと withAlloc=1 で全員を作り直し、そのあとに照合する
□ 基準にする入力は、できれば**完全同期のあと**の状態を採る
   （差分同期のあとでも、照合で「D1にだけ残った行 0」なら取り残しは無い）
```

### 書き込みを伴う依頼
```
quotaBuild で書くなら {"write":true,"alloc":true} の**両方**が必須
  （alloc なしは 400 で弾かれる。枠だけ作ると used が古いまま）
範囲は {"from":"2026-09","to":"2026-12"}
  ★狭いと枠が0行になる（2026-01〜08 を指定すると枠0行・引当1件）
```

### ★過去の体重の取り込み（設計77・Worker が自分で実行する作業）
```
bodyImport / bodyImportUndo は GAS に渡らない。登録（Actions）の後、CEO が自分で実行する：
  node tools/body-import.mjs prepare <表.tsv> <リポジトリの外の作業フォルダ> --write   → ops/job.json（dh と _rk だけ）
  オーナーが PR をマージ → Actions が登録
  node tools/body-import.mjs run <作業フォルダ>            … dry-run（入れずに結果だけ）
  node tools/body-import.mjs run <作業フォルダ> --commit   … 書く（全部か無か）
  取り消し：node tools/body-import.mjs undo <取り込みの requestId> <作業フォルダ> --write → マージ → run --commit
★dry-run から commit までは登録から24時間以内（片付けで jobs の行が消える）
★同じ作業の待機（pending）は2つまで。write の無い依頼は dry-run で閉じる。write つきで commit しなかった依頼は24時間で片付く
★作業フォルダ（表と鍵）は使い終わったら消す
```

### 合言葉が要る窓口（CEOは叩けない）
```
POST /jobs（登録・受け取り・報告）／ /quota/status ／ /quota/build ／
/quota/verify ／ /ingest
→ これらは GAS か GitHub Actions が叩く。CEOは作業依頼を経由する
```

---

## 9. この文書の使い方

```
設計を書く前        §0〜§7 を読む
Codex に頼む前      この文書を渡す（同じ指摘を繰り返させない）
不変条件を足した    §3 に検査を紐付けて書く
事実が変わった      その場で直す（古い地図は無いより悪い）
```

★**未確認のものは「未確認」と書く。** 推測を事実として書くと、この文書が嘘の源になる。
　いまの未確認：`pack_id` 列の本番の状態（§4）。
