# 113 タスク連携（トレーナー⇄オーナー）段階1 — 設計

> 起草：2026-12-21・CTO／**初版・関門① 前**（実装はまだしない・憲法§8-2）
> 業務の要件：会社リポジトリ `30_projects/personal-training/task-hub/OPS-ONE-PAGER.md`（§3-0・§3 段階1・§5 F1〜F11・§6 T4〜T6）
> オーナーの決定：決定0307（2026-12-21）・構想 `CONCEPT.md` §8
> 前提として読んだもの：`ops/MODEL.md`（§0・§2-3・§3 I-TASK1/2・I-PAY*・I-SS*・§6・§7・§8）・`worker/migrations/0044_pay.sql`・`worker/src/routes/pay.js`・`worker/src/perms.js`・設計75 §3-2・設計17・設計111（Worker からの LINE push）・`worker/wrangler.toml`（cron `*/5`）・`gas/LineBooking.js`（日次点検・`getTrainerLineId`・`_lbPush`）
> 事実の基準：origin/main `cf70ec6`（2026-12-21 14:26）。★この枝を切った時点で `git fetch` は通らなかった（サンドボックス）＝それより新しい main は見ていない

---

## 0. 結論（1枚）

| # | 何をするか |
|---|---|
| 1 | 既存の `shared_tasks`・`shared_task_marks` は**変えない**。新しい表 `hub_tasks`（定義）・`hub_occ`（回＝1件ずつの「やること」・状態の正本）・`hub_events`（追記だけの履歴）・`hub_notify`（通知の台帳）・`hub_reach`（LINE が届くか）を migration 0056 で足す |
| 2 | **回を表に作る**（いまは「当月」から回を計算していた＝月をまたぐと消えた根）。回は閉じる（済・確認済み・取り下げ）まで、月にも日にも関係なく全部の読み出しに出る＝**守る③「完了するまで消えない」を表の形で守る** |
| 3 | 状態は `hub_occ.state` の1か所。変えるたびに同じ batch で `hub_events` に1行を足す（`last_event_id` で競合を断る） |
| 4 | 通知は **Worker から公式 LINE へ個別に push**（設計111 と同じ鍵 `LINE_CHANNEL_ACCESS_TOKEN`・宛先は `trainers.line_user_id`）。即時（新しい依頼・済・差し戻し・取り下げ）＋毎朝1通のまとめ（前日・当日・期限切れ・戻った後回し）。リンクで該当の回へ直行 |
| 5 | 通知が止まったら：Worker の5分ごとの見回りが「最後に走った時刻」と送れなかった数を残し、**GAS の日次点検（別の処理）**が読んで、悪化ならオーナーへ**メール**（LINE が止まっても届く道） |
| 6 | 既存のオーナー→トレーナー毎月のタスクは、スイッチを入れた最初の見回りで**同じ task_id のまま写して生かす**（済の記録も写す）。以後、古い窓口（`p_taskSave`・`p_taskDelete`・`p_taskDone`）は 409 `TASK_MOVED` |
| 7 | 会員の画面・会員向けの窓口は `hub_*` を1本も読まない（検査で固定） |
| 8 | スイッチ `TASK_HUB`（未設定＝off／`owner`／`pilot`／`on`）。出し方は業務の1枚どおり：オーナーだけ2週間→1人→全員。それぞれ単独の PR |

**倒れる向き（§0）**：判定できないときは「見せる・閉じない・延ばさない・送らずに数える」へ倒す。
- 休日か分からない → 期日を**延ばさない**（期限切れに見える＝見える側）。延ばせなかった回数を数える
- 見てよいか分からない → 出さない（403）
- 状態が競合した → 書かない（409）。画面は読み直す
- LINE が届いたか分からない → 同じ再送キーでだけ送り直す（LINE 側が24時間で二重を断つ）・それでも分からなければ `lost` として数え、日次点検へ

---

## 1. 業務の1枚との対応（食い違いの報告を含む）

| 業務の1枚 | この設計 |
|---|---|
| 守る① 通知が飛ぶ | §6 通知 |
| 守る② 管理画面を開くきっかけ | §7 ホームのポップ・会員一覧の並び・会員の詳細 |
| 守る③ 完了するまで消えない | §3 回を表に作る・§4 I-HUB3 |
| 守る④ 完了した記録が残る | §3 `hub_events`（追記だけ）・I-HUB2 |
| §3-0 消せる条件・後回し・差し戻し・取り下げ・担当替え | §5 状態の遷移表 |
| §3-0 見える範囲 | §5-3・I-HUB10 |
| §3-0 お客様には見せない | I-HUB1 |
| 段階1 例外「トレーナー全員」宛ては1人で閉じる／全員が要るを選ぶ・既定は1人 | §3-1 `assignee_kind` = `any`／`each` |
| 段階1 例外 既存のタスクはそのまま生かして移す | §8 写し |
| 段階1 出し方 オーナー2週間→1人→全員 | §9 スイッチ |
| F1 届かない | §6-4 `hub_reach`・`hub_notify` の失敗・毎朝オーナーへ |
| F2 定期処理が止まる | §6-5 最後に走った時刻・GAS の日次点検 |
| F6 後回しの無限くり返し | 後回し3回目でオーナーの朝のまとめに |
| F7 担当なし | オーナーの一覧と朝のまとめに「担当なし」 |
| F8 通知が多すぎる | 1人1日 朝1通にまとめる（即時は新しい依頼・済・差し戻し・取り下げだけ）・夜は朝まで待たせる |
| F10 全員宛てを誰も取らない | 期日の前日の朝に未着手なら、全員とオーナーへ |
| F11 本文に個人情報 | LINE の文に本文・会員名・ID を入れない（§6-2）。本文は画面でだけ |

**食い違い・補いの報告（CEO へ）**

1. **COO の「トレーナー個人へ LINE を送る経路が予約 repo に見当たらない」は事実と違う。** GAS は既に公式 LINE からトレーナー個人へ送っている：`getTrainerLineId`（`gas/LineBooking.js:6168`・トレーナー台帳の LINE_USER_ID 列）→ `_lbPush(…, 'booking_trainer' / 'cancel_trainer' / 'change_trainer' / 'reminder_trainer' / 'pace_trainer' / 'shift_trainer')`（同 1524・4731・8056・11051・11649・12575）。D1 にも同じ値の写し `trainers.line_user_id` がある（LIFF のログインの照合に使用中・`auth.js resolveRole`）。＝U6「公式アカウントから送れる状態か」は、予約の通知が届いているトレーナーについては既に「はい」。**全員が届くかは §6-4 の `hub_reach` で機械で数える**（オーナーに聞かなくてよい）
2. 業務の1枚 §3-0「休日」の行はまだ「オーナー確認（Q2）」と書いてあるが、決定0307 で決まった（休日は数えず延ばす・お金契約は延ばさずオーナーにも）。この設計は決定0307 に従う。COO に1枚の直しを返す
3. 補い：§3-0「取り下げは依頼者だけ」に、**依頼者が退職（`trainers.active=0`）したときはオーナーも取り下げられる**を足した。足さないと誰も閉じられない回が残る（守る③に反する）。オーナーの確認は不要と判断（担当替えの決まりと同じ考え）。異論があれば COO→CEO
4. 業務の1枚に無い既定を3つ置いた（オーナーに聞くほどではないと判断。違えば直す）：朝のまとめは **JST 8:00**／**22:00〜7:00 に生まれた即時の通知は 7:00 まで待たせる**／期日は**必須**（無い依頼は宙ぶらりんになるため。画面の既定は3日後）

---

## 2. 手段の比較（選んだものに ◎）

### 2-1 表をどうするか
| 案 | 中身 | オーナー操作 | 戻せるか | 変える面積 | 判定 |
|---|---|---|---|---|---|
| A1 | `shared_tasks` に列を足して広げる | 0 | × | 小に見えて大 | ✕：`customer_id NOT NULL`・`recurrence` の CHECK（weekly が無い）・`audience` の CHECK は SQLite の ALTER で外せない＝本番の表の作り直し（コピー→入れ替え）が要る。生きた表を入れ替えるのは戻せない |
| ◎A2 | 新しい表を足し、既存の行を**同じ ID で写す**。古い窓口は閉じる | 0 | ○（スイッチを戻せば古い窓口・古い表がそのまま生きている） | 中 | 既存の表に触らない。状態の正本は新しい表の1か所 |
| A3 | 新しい表を足し、古い表は読み出しで合わせる（アダプタ） | 0 | ○ | 中 | ✕：正本が2か所（原則4）。前月の未済が消える欠点が古い側に残る |

### 2-2 「回」をどう持つか（★既存の欠点の根）
| 案 | 中身 | 判定 |
|---|---|---|
| C1（いま） | 回を表に持たず、読むたびに「当月」から計算（`trainerTasks(env, monthKeyJst(now))`）。済の印だけ `shared_task_marks(occ_key)` | ✕：読む月を当月に固定した瞬間に前月の未済が消える。**今回の欠点そのもの** |
| ◎C2 | 回を `hub_occ` に1行ずつ作る（見回りが今日＋翌日ぶんまで作る・UNIQUE で二重を断る）。読み出しは「閉じていない回」を日付の条件なしで引く | 閉じていない回が消える経路が、読み出しの SQL に日付の条件を書かない限り無い。検査で SQL を固定できる |

### 2-3 状態をどう持つか
| 案 | 中身 | 判定 |
|---|---|---|
| B1 | 追記の履歴だけを持ち、読むたびに還元（`pay_marks` と同じ） | ✕：「全員の閉じていない回」を引くのに全履歴の還元が要る。索引が効かない |
| ◎B2 | `hub_occ.state` を正本にし、変えるたびに同じ batch で `hub_events` に1行（履歴は消さない・書き換えない）。競合は `last_event_id` で断る | 状態は1か所・履歴は監査用。読み出しは索引1本 |
| B3 | 状態だけ（履歴なし） | ✕：守る④（記録が残る）に反する |

### 2-4 通知の経路
| 案 | 中身 | オーナー操作 | 判定 |
|---|---|---|---|
| ◎N1 | Worker が公式 LINE へ push（設計111 と同じ鍵・宛先は `trainers.line_user_id`）。台帳 `hub_notify` | 0（鍵は既存） | GAS のトリガー・反映が要らない。即時の通知は書き込みの応答の後（waitUntil）。送り直しは5分ごとの見回り |
| N2 | Worker が台帳に積み、GAS（`warmupCache` 10分ごと）が `_lbPush` で送る | GAS 反映1回 | ✕：最大10分の遅れ・2つの仕組みをまたぐ・GAS の天井（§7）に近づく。利点は設計17 の送り直しを使えること＝N1 でも同じ再送キーで足りる |
| N3 | スタッフの LINE グループ（`LINE_GROUP_ID`） | 0 | ✕：オーナーの決定（個別の LINE）に反する |

★前提の確認（未確認・実装の最初に測る）：Worker の `LINE_CHANNEL_ACCESS_TOKEN` と GAS の `LINE_MESSAGING_TOKEN` が**同じ公式アカウント**のものか。根拠は状況証拠（設計72 の公式 LINE の受け口と設計111 の会員への push が Worker の鍵で動いている・`trainers.line_user_id` は LIFF のログインの ID）。確かめ方：`hub_reach` の profile の照会（§6-4）がトレーナー全員で 200 を返せば同じ公式アカウントの友だち。404 が並べば違う＝止めて報告。

### 2-5 止まったことに気づく道
| 案 | 判定 |
|---|---|
| Worker 自身がオーナーへ LINE で知らせる | ✕だけでは足りない：LINE の鍵が切れた・見回りが止まったとき、知らせる道も同時に止まる |
| ◎GAS の日次点検に段「タスク」を足す（`_edgeQuotaStatus('?taskhub=1')` を読む・悪化ならメール） | 別の処理・別の届け道（Gmail）。設計111 の「まとめのLINE」の段と同じ型。GAS の新しいトリガーは作らない（日次点検の中の1段） |
| Cloudflare に別の見張りの Worker を足す | ✕：新しい鍵・新しい反映の道が要る |

---

## 3. データ（migration `0056_task_hub.sql`・追加だけ）

★`CREATE TABLE IF NOT EXISTS` と `CREATE INDEX IF NOT EXISTS` だけ。既存の表に ALTER しない（0044 と同じ作法）。
★氏名・LINE ID・電話・カード番号を置かない。会員は `customer_id`、人は `trainer_id`。本文は依頼者が書く業務の文（F11 は運用と画面で抑える）。
★番号 0056 は origin/main `cf70ec6` での次。他の枝が先に 0056 を取ったら付け替える（関門②で確かめる）。

### 3-1 `hub_tasks`（依頼の定義）
| 列 | 型・制約 | 意味 |
|---|---|---|
| task_id | TEXT PK | 新規は乱数。写した行は `shared_tasks.task_id` と同じ |
| requester_id | TEXT NOT NULL | 依頼者の trainer_id（オーナーも trainers の行） |
| requester_role | TEXT CHECK IN ('owner','trainer','auto') | auto は段階2・3用（今回は書かない） |
| assignee_kind | TEXT CHECK IN ('one','any','each','member_trainer') | one＝1人／any＝トレーナー全員・誰か1人の済で閉じる／each＝全員がそれぞれ済／member_trainer＝回を作るときの会員の担当（写した既存のタスクの意味） |
| assignee_id | TEXT | one のときだけ必須（CHECK で形を見張る） |
| customer_id | TEXT（NULL 可） | 会員は任意 |
| body | TEXT CHECK 1〜200字・前後の空白なし | 既存と同じ |
| needs_confirm | INTEGER CHECK IN (0,1) | 1＝お金・契約（依頼者の確認まで閉じない・期日を延ばさない・オーナーにも出す） |
| recurrence | TEXT CHECK IN ('once','daily','weekly','monthly') | |
| rec_dow | INTEGER 0〜6（weekly だけ） | 曜日（0＝日） |
| rec_dom | INTEGER 1〜31（monthly だけ） | ◯日。その月に無い日は末日（31→2月は28/29） |
| due_date | TEXT YYYY-MM-DD（once だけ必須） | |
| valid_from / valid_to | TEXT YYYY-MM-DD | くり返しの期間。valid_to NULL＝終わりなし |
| legacy_ref | TEXT | 写した元（`shared_tasks.task_id`）。新規は NULL |
| rev / created_at / updated_at | | 楽観ロック |
| ended_at / ended_by / end_reason | | 定義の取り下げ（以後の回を作らない。既にある回は個別に閉じる） |
| req_id | TEXT NOT NULL・UNIQUE(requester_id, req_id) | 再送で2つ作らない |

CHECK（形の見張り）：`(assignee_kind='one') = (assignee_id IS NOT NULL)`／`(recurrence='weekly') = (rec_dow IS NOT NULL)`／`(recurrence='monthly') = (rec_dom IS NOT NULL)`／`(recurrence='once') = (due_date IS NOT NULL)`。

### 3-2 `hub_occ`（回＝状態の正本）
| 列 | 型・制約 | 意味 |
|---|---|---|
| occ_id | TEXT PK | リンクに載る ID（乱数・推測できない・中身を含まない） |
| task_id | TEXT NOT NULL | |
| occ_key | TEXT NOT NULL | once＝'once'／daily・weekly＝その日 YYYY-MM-DD／monthly＝YYYY-MM |
| slot | TEXT NOT NULL | 回の持ち場。one・each・member_trainer＝trainer_id／any＝'*'。**UNIQUE(task_id, occ_key, slot)**＝見回りと読み出しが同時に作っても1つ |
| assignee_id | TEXT（NULL 可） | 今の担当。any は取った人（対応中・済にした人）。member_trainer で会員の担当が空なら NULL＝担当なし |
| customer_id | TEXT（NULL 可） | 定義から写す（並べ替え・会員の詳細の索引用。定義と食い違ったら定義が正＝作った後に変えない列なので食い違わない） |
| needs_confirm | INTEGER | 定義から写す（同上） |
| due_base | TEXT YYYY-MM-DD NOT NULL | 休日で延ばす前の期日。**延ばした期日は表に書かない**（カレンダーが変わるため。読むたびに計算・§5-4） |
| state | TEXT CHECK IN ('open','doing','snoozed','done','confirmed','withdrawn') | 正本 |
| snooze_until | TEXT YYYY-MM-DD | snoozed のとき必須 |
| snooze_count / return_count | INTEGER ≥0 | F6 と月末の数字 |
| last_event_id | TEXT NOT NULL | 競合の見張り（§3-3） |
| rev / created_at / closed_at | | closed_at は閉じたときだけ |

CHECK：`(state='snoozed') = (snooze_until IS NOT NULL)`／`(state IN ('confirmed','withdrawn') OR (state='done' AND needs_confirm=0)) = (closed_at IS NOT NULL)`。
索引：`(state, assignee_id)`・`(customer_id, state)`・`(task_id, occ_key)`。

「閉じている」の定義（読み出しは全部この1つの式・`lib/task-hub.js` の `isClosed`）：
`state='withdrawn' OR state='confirmed' OR (state='done' AND needs_confirm=0)`

### 3-3 `hub_events`（追記だけ）
| 列 | 意味 |
|---|---|
| id PK・occ_id・task_id | |
| kind CHECK IN ('create','claim','doing','done','undo_done','confirm','return','snooze','wake','withdraw','reassign','comment','edit_due','import') | |
| from_state / to_state | comment は同じ値 |
| by_role CHECK IN ('owner','trainer','auto')・by_id | auto＝見回り（wake・import） |
| reason | 1〜200字。return・withdraw は必須（CHECK） |
| snooze_until・new_assignee・new_due | 該当の種類だけ |
| at・req_id・UNIQUE(by_id, req_id) | 再送で2つ書かない |

**状態を変える書き込みは必ずこの3文を1つの batch で**（D1 の batch は全部か無か）：
```
1) INSERT INTO hub_events (...) SELECT ... WHERE EXISTS (SELECT 1 FROM hub_occ WHERE occ_id=? AND rev=? AND state=?)
2) UPDATE hub_occ SET state=?, ..., rev=rev+1, last_event_id=<1 の id> WHERE occ_id=? AND rev=? AND state=?
3) INSERT INTO hub_notify (...) SELECT ... WHERE (SELECT last_event_id FROM hub_occ WHERE occ_id=?) = <1 の id>
```
★2) が0行なら 1) も0行（同じ条件・batch の中は直列）。3) は `last_event_id` が自分の id のときだけ＝「rev が偶然1つ進んだ」で他人の変更に乗らない（rev の比較だけで書くと、別の書き手が r→r+1 にした直後に自分の通知が誤って入る）。応答は 2) の changes が0なら 409 `STALE`（画面は読み直す）。

### 3-4 `hub_notify`（通知の台帳）
| 列 | 意味 |
|---|---|
| id PK | |
| to_id | 宛先の trainer_id（LINE ID は送る瞬間に `trainers` から引く・ここに置かない） |
| kind CHECK IN ('new','done','returned','withdrawn','morning','pool_unclaimed') | |
| ref | 回の occ_id（即時）／日 YYYY-MM-DD（朝） |
| UNIQUE(to_id, kind, ref, event_id) | 同じ出来事で2通作らない。朝は event_id='' で1人1日1通 |
| event_id | 即時は元の hub_events.id |
| not_before | 送ってよい時刻（夜は翌 7:00） |
| state CHECK IN ('pending','sending','sent','failed','lost','skipped') | |
| reason | no_line_id・inactive・mode・blocked(404)・http_4xx・http_5xx・network・no_token 等（固定の語だけ） |
| http・tries（≤3）・retry_key（LINE の X-Line-Retry-Key・作るときに決めて変えない） | |
| created_at・sent_at | |

★文面は保存しない（作るのは送る瞬間・固定の型＋数＋日付＋リンク）。
★180日より古い sent・skipped は見回りが消す（failed・lost は残して日次点検が数える→180日で消す）。

### 3-5 `hub_reach`（LINE が届くか）
`(trainer_id PK, state CHECK IN ('ok','no_line_id','not_friend','unknown'), http, checked_at)`。見回りが1日1回、在籍のトレーナー全員について LINE の profile を照会（設計108 と同じ判定：200＝友だち・404＝友だちでない／ブロック・その他＝unknown）。**友だちでない＝通知が届かない**を、送る前に分かる形にする（F1）。

### 3-6 `hub_stat`
`(day, key) PRIMARY KEY, n, at`。見回りが走った回数と最後の時刻（`cron`）・朝のまとめを作った（`morning`）・休日を判定できず延ばさなかった数（`holiday_unknown`）・写しの件数（`import_tasks`・`import_marks`・`import_skipped`）。設計84 の `numbers_stat` と同じ型（`INSERT … ON CONFLICT DO UPDATE`）。

### 3-7 D1 の書き込みの見積もり（§7 天井 1日10万行）
- 見回り：`hub_stat` の `cron` 1行の更新×288回／日＝288（索引なし）
- 回の作成：毎日のタスク k 本×人数ぶん。例：毎日の依頼 10本×6人＝60行／日（＋索引3）≒240
- 状態の変更：1回 3文（events＋occ＋notify・索引込み 約8行）。1日100操作で 約800
- 合計 1日 2,000行未満の見込み（いまの使用量に対して1〜2%）。★人数・本数は未確認（トレーナーの在籍数は `trainers` で数える）

---

## 4. 不変条件（MODEL.md §3 に足す予定・守る検査）

★MODEL.md へは**実装と同じコミットで**足す（`model-doc.test.js` は紐付けた検査ファイルの実在を見る＝検査より先に書くと落ちる）。下の検査名は予定。

| 番号 | 不変条件 | 守る検査（予定） |
|---|---|---|
| I-HUB1 | **会員の画面・会員向けの窓口（customer・guest の全 action、`c_myKarte`・`m_*`・`c_boot` の会員分・`member-karte.js`・`compat.js` の会員分・`session-summary.js`）は `hub_` の表を1本も読まない。t_* は許可表で customer・guest に載せない。REDACT の customer・guest に `taskBody`・`taskNote` を足す（二重の守り）** | `task-hub.test.js` H1（全 action を customer・guest で叩いて 403／会員向けのファイルに `hub_` の SQL が無いことを字でなく SQL の表名の抜き出しで見る＝自分のコメントに当たらない形・rulebook「検査は語でなく値で」） |
| I-HUB2 | **`hub_events` は追記だけ（コードに `UPDATE hub_events`・`DELETE FROM hub_events` が無い）。`hub_occ.state` を変える書き込みは全部 §3-3 の3文の batch を通る（1つの関数 `transition()` だけが `UPDATE hub_occ SET state` を持つ）。同じ回に同時に2つの操作が来たら1つだけ通り、履歴の数＝状態の変わった数** | H2（SQL の抜き出しで UPDATE の場所が1つ）・H2b（本物の SQLite に migration を流し、同じ rev で2つの遷移を batch で投げて片方0行・events が1行） |
| I-HUB3 | **閉じていない回は、日付・月の条件なしで全部の読み出し（t_list・t_home・t_flags・t_member・オーナーの一覧・朝のまとめ）に出る。閉じたかは `isClosed` の1つの式だけで決める** | H3（2か月前の open・前月の doing・去年の snoozed を作り、各読み出しに出る。`isClosed` を1行壊すと落ちる） |
| I-HUB4 | **お金・契約（needs_confirm=1）は担当の「済」で閉じない（依頼者の confirm でだけ閉じる）。期日を休日で延ばさない。期限切れはオーナーにも出す** | H4 |
| I-HUB5 | **遷移の表（§5-1）にない遷移は 409。取り下げは依頼者（依頼者が退職ならオーナーも）だけで理由が必須。差し戻しは依頼者だけで理由が必須。後回しは再表示の日が明日以後で必須。担当は取り下げられない** | H5（遷移表の全組み合わせ×役割の総当たり） |
| I-HUB6 | **期日を延ばすのは、担当が trainer（オーナーでない）・needs_confirm=0・カレンダーの写しが新しく範囲内・期日の日に担当の出勤が無く、14日以内に次の出勤があるときだけ。どれかが分からなければ延ばさず `holiday_unknown` を数える** | H6（写しが古い・範囲外・次の出勤が無い・オーナー・お金で延びない／出勤の無い日だけ延びる） |
| I-HUB7 | **LINE の文に本文・会員名・customer_id・trainer_id を入れない（固定の型・数・日付・リンクだけ）。宛先はスイッチの範囲の中・在籍・LINE ID ありの人だけ。送れなかったものは台帳に state と理由が残る。5xx・通信の失敗だけ同じ再送キーで最大3回（1時間以内）、400・401・403・404・429 は送り直さない、sending のまま10分超は lost** | H7（文の組み立てに body・名前を入れて流すと落ちる＝組み立ての関数の引数に本文を渡さない形・送る経路の応答ごとの扱い） |
| I-HUB8 | **見回りは毎回 `hub_stat.cron` を進める。`/quota/status?taskhub=1` は最後に走った時刻・前日の failed／lost・届かない人の数・担当なし・後回し3回以上・お金契約の期限切れの数だけを返す（本文・名前なし）。GAS の日次点検の段「タスク」は、最後に走ってから30分超・failed／lost>0・届かない人>0 を warn にする** | `task-hub-status.test.js`・`gas-taskhub-check.test.js`（時刻を止めて warn が出る／直すと消える） |
| I-HUB9 | **TASK_HUB が off でない間：既存の `shared_tasks` の生きた行（audience trainer・both）と生きた done は全部 hub に写っている（同じ task_id・写しは何度流しても同じ）。古い書く窓口 `p_taskSave`・`p_taskDelete`・`p_taskDone` は 409 `TASK_MOVED`。`p_popup`・`p_flags` はタスクを返さない（未払いの行は今どおり）** | `task-hub-import.test.js`（2回流して同じ・行の数の一致・member の行は写さず数える・古い窓口の 409） |
| I-HUB10 | **見える範囲：trainer は「担当が自分・依頼者が自分・any／each で自分が対象・会員に紐づき canSeeCustomer が真」の回だけ。owner は全部。書く窓口は全部、回を読み直して確かめる。会員に紐づく依頼を作るとき、担当（one）がその会員を見られなければ 400 `ASSIGNEE_CANT_SEE`** | H10 |
| I-HUB11 | **スイッチ `TASK_HUB` は厳密に 'owner'／'pilot'／'on' のときだけ開く（それ以外の値は off）。'owner'＝オーナーだけ呼べて担当もオーナーだけ／'pilot'＝オーナー＋`TASK_HUB_PILOT` の trainer_id だけ／'on'＝全員。範囲の外の人への通知は送らず skipped(mode)** | H11 |

§0 の例外の台帳には**足さない**（この設計に「わざと答える側」へ倒すものは無い）。

---

## 5. 振る舞い

### 5-1 状態の遷移表（これに無いものは 409）
| 今 | 操作 | 誰が | 次 | 必須 | 通知 |
|---|---|---|---|---|---|
| open | 対応中 | 担当（any は誰でも＝その人が担当になる） | doing | | なし |
| open・doing | 済 | 担当 | done | | 依頼者へ即時（依頼者＝自分なら無し） |
| open・doing | 後回し | 担当 | snoozed | 再表示の日（明日以後） | なし。3回目はオーナーの朝のまとめに |
| snoozed | （見回り）再表示の日の朝 | auto | open（wake） | | 朝のまとめに入る |
| snoozed | 対応中・済 | 担当 | doing・done | | 済は依頼者へ |
| done（needs_confirm=1） | 確認済み | 依頼者 | confirmed（閉じる） | | なし |
| done | 差し戻し | 依頼者 | open（return_count+1） | 理由 | 担当へ即時 |
| done（needs_confirm=1・確認の前） | 済の取り消し | 担当 | 元の状態（open／doing） | | なし |
| done（needs_confirm=0） | 済の取り消し | 担当（10分以内・既存の店頭の取り消しと同じ幅） | 元の状態 | | なし |
| 閉じていない全部 | 取り下げ | 依頼者（退職ならオーナーも） | withdrawn（閉じる） | 理由 | 担当へ即時 |
| 閉じていない全部 | 担当替え | 依頼者・オーナー | 同じ（assignee_id が変わる） | | 新しい担当へ「新しい依頼」 |
| 全部 | コメント | 見える人 | 同じ | 本文 1〜200 | なし（画面の履歴にだけ） |
| 閉じていない全部 | 期日を変える | 依頼者・オーナー | 同じ（due_base が変わる） | | なし |

★非お金の done は**閉じる**（担当の済で閉じる＝決定）。差し戻しは閉じた後でも依頼者が開き直せる（閉じたまま見えなくなるのではなく、依頼者の「済になった」履歴から開ける）。
★each（全員がそれぞれ）は人ごとの回なので、人ごとに上の表どおり。any（誰か1人）は最初に対応中・済にした人が担当になり、他の人の一覧から消える（閉じたのではなく「担当が決まった」）。

### 5-2 回を作る（見回り・5分ごとの `scheduled` の中・新しいトリガーなし）
- 対象：TASK_HUB が開いていて、ended_at が無く、期間の中の定義
- 作る範囲：**今日と翌日**の回（翌日ぶんは「前日の通知」のため）。`INSERT OR IGNORE`（UNIQUE で二重なし）
- once：作った瞬間に回を1つ（窓口の中で・見回りを待たない）
- each：その回を作る時点の範囲の中の在籍のトレーナー全員に1つずつ（後から入った人には次の回から）
- member_trainer：その回を作る時点の会員の `default_trainer_id`。空なら assignee_id NULL＝担当なし（F7・オーナーの一覧へ）
- 写した毎月のタスク（§8）：rec_dom＝31（末日）・回は YYYY-MM
- ★見回りが止まって作られなかった日があっても、再開した見回りが**止まっていた日のぶんも**作る（最後に作った日から今日まで・最大31日・超えたら作らず `gen_gap` を数えて日次点検へ）。daily が抜けたまま消えるのを防ぐ
- 再表示の日の来た snoozed を open に戻す（wake）も同じ見回り

### 5-3 見える範囲（I-HUB10）
- trainer：`assignee_id=自分` OR `requester_id=自分` OR（`slot='*'` かつ 自分が範囲の中・まだ担当が決まっていない）OR（`customer_id` があり `canSeeCustomer(自分)` が真）
  - ★canSeeCustomer は「担当の会員」と「担当の空いた会員」を真にする（既存の規則・perms.js 216〜227）。担当の空いた会員のタスクは全トレーナーに見える。これは既存の会員の見え方と同じなので変えない
  - 担当替えで会員を見られなくなった元の担当にも、自分が担当・依頼者の回は見える（会員の名前は出さない＝canSeeCustomer が偽なら `customerName` を返さない）
- owner：全部

### 5-4 期日と休日（決定0307・I-HUB6）
- 実効の期日＝`due_base`。ただし「担当が trainer・needs_confirm=0・担当が決まっている」ときだけ、due_base の日に**担当の出勤（`calendar_events` の effect='shift'・その trainer_id）が無ければ**、次に出勤のある日まで延ばす（最大14日）
- 休日の正本はトレーナーのカレンダーの出勤の予定（OPS-RULES A11：トレーナーがカレンダーに書くのは出勤・ブロック・休憩）。D1 の写しを `calread` の門（写しの鮮度・範囲）を通して読む
- 延ばさない（＝due_base のまま）：写しが古い・範囲の外・14日以内に出勤が無い（翌月のシフト未提出のときに起きる）・担当がオーナー（A06：オーナーは出勤枠を終日空けている）・any で担当が決まっていない。延ばさなかった数を `holiday_unknown` に
- 画面は延びた回に「休み明け」と小さく出す（説明文にしない・app-ui E1）
- ★U4（休日・退職・担当替えの正本）は業務の1枚で未確認。**この設計はカレンダーの出勤を正本と仮定**している。関門①と同時に COO→オーナーで確かめる（§11 Q2）

### 5-5 期限切れ
- 実効の期日 < 今日（JST）かつ閉じていない・snoozed でない（snoozed は再表示の日まで静かに待つ。ただし needs_confirm=1 は snoozed でもオーナーの朝のまとめに出す）
- 毎朝のまとめに担当と依頼者の両方。needs_confirm=1 はオーナーにも

---

## 6. 通知

### 6-1 いつ・誰へ
| 出来事 | 宛先 | 時 |
|---|---|---|
| 新しい依頼（作った・担当替え） | 担当（any・each は範囲の中の在籍全員） | 即時（夜は 7:00 まで待つ） |
| 済 | 依頼者 | 即時 |
| 差し戻し | 担当 | 即時 |
| 取り下げ | 担当 | 即時 |
| 朝のまとめ（JST 8:00 以後の最初の見回り・1人1日1通） | 担当・依頼者として何かある人全員 | 期限切れ・今日が期日・明日が期日・今日再表示された後回し・確認待ち（依頼者として）の件数。オーナーには加えて：担当なし・後回し3回以上・お金契約の期限切れ・前日に届かなかった通知・届かない人 |
| any の回が期日の前日の朝に未着手 | 範囲の中の在籍全員＋オーナー | 朝のまとめに入れる（F10） |

★自分が自分に出した出来事は送らない（依頼者＝担当の済など）。
★何も無い人には朝のまとめを送らない（0件の通知は送らない＝通数を食わない・F8）。

### 6-2 文面（I-HUB7）
- 固定の型＋件数＋日付＋リンクだけ。**本文・会員名・ID は入れない**（LINE のトーク履歴は端末に残り、画面のログインの守りの外になるため・I-PAY8 と同じ考え）
  - 例：「新しい依頼が1件あります（期日 12/24）」→［開く］
  - 例：「おはようございます。期限切れ 2件・今日 1件・明日 3件」→［一覧を開く］
- リンク：`https://liff.line.me/2010827953-QgBQFzh9?task=<occ_id>`（1件）／`?tasks=1`（一覧）。LIFF は同じアプリ＝会員が開いても t_* は許可表で 403、画面は何も出さない
- Flex でなく文字＋ボタン1つ（設計111 の Flex の部品は使わない・代替テキストは固定の文）

### 6-3 送る仕組み
1. 状態を変える batch の3文目で `hub_notify` に pending を1行（§3-3）
2. 応答の後（`ctx.waitUntil`）にその行を取りに行く：`UPDATE … SET state='sending' WHERE id=? AND state='pending' AND not_before<=now` の changes=1 のときだけ送る（同時に2つが送らない）
3. 宛先の LINE ID を送る瞬間に `trainers`（active=1）から引く。無い→skipped(no_line_id)・在籍でない→skipped(inactive)・範囲の外→skipped(mode)
4. push（`X-Line-Retry-Key`＝台帳の retry_key）。200→sent／5xx・通信の失敗→pending に戻し tries+1（3回まで・1時間以内・同じ再送キー）／400・401・403・404・429→failed（404 は `hub_reach` を not_friend に）
5. 見回り：pending で not_before を過ぎたもの・tries<3 を送る（1回の見回りで最大30通・開始から20秒で打ち切り）／sending のまま10分超→lost（送らない）
- 鍵が無い（`LINE_CHANNEL_ACCESS_TOKEN` が未設定）→ failed(no_token) を数える（静かに見送らない・設計17 §3 と同じ）

### 6-4 届くかを先に知る（F1）
- 見回りが1日1回（JST 6:00 以後の最初）、在籍のトレーナー全員を `hub_reach` に：LINE ID が無い→no_line_id／profile 200→ok／404→not_friend／その他→unknown
- オーナーの一覧と朝のまとめに「通知が届かない n人」（名前はオーナーの画面でだけ）
- ★最初の確かめ（実装の第1歩）：この照会で全員の状態を数え、CEO に「届く／届かない」の人数を返す＝業務の1枚 T5 の完了条件

### 6-5 止まったら（F2・設計17 と同じ考え）
| 止まり方 | 誰がいつ気づくか |
|---|---|
| Worker の見回りが止まった | GAS の日次点検の段「タスク」：`hub_stat.cron` の最後が30分超前 → warn → 悪化ならメール（既存の `【要対処】システム点検で…` の型） |
| LINE の鍵が切れた・全部 401 | 同上：前日の failed>0（reason 別の数）→ warn → メール（LINE でなくメール＝同じ道で止まらない） |
| 友だちでない・ブロック | 朝のまとめ（オーナー）と日次点検の `not_friend` |
| 回が作られていない日がある | `gen_gap` → 日次点検 |
| 日次点検そのものが止まった | 既存の見張り（自己修理 P1 の trigger_missing・決定0201）の範囲。この設計では足さない |
| 朝のまとめが作られなかった | `hub_stat.morning` の今日の行が 9:00 を過ぎて無い → 日次点検（翌日分）＋オーナーの画面の上に「今朝のまとめ：未送信」 |

---

## 7. 画面（トレーナー LIFF・`liff/tasks.js` を新しく・`liff/index.html` から読む）

★画面の形は**実装の前にモックでオーナーに見せる**（app-ui H2）。下は役割と入口の決まりだけ。点検表 app-ui §5 を出す前に当てる。
★説明文を書かない（E1）・ボタン 44px 以上・確認のダイアログを出さず［元に戻す］5秒（取り下げ・差し戻しは理由の入力があるのでその場で）・名前と本文は textContent。

| 場所 | 出すもの | 窓口 |
|---|---|---|
| ホームを開いた瞬間 | 自分の「期限切れ・今日・新しい依頼・差し戻された・確認待ち（依頼者として）」があれば下からのシート。同じ中身は1日1回（端末にはハッシュと日付だけ・pay.js と同じ）。閉じた後は見出しの印から開き直せる | `t_home` |
| 会員の一覧 | 閉じていない回のある会員を上に（安定した並び替え・中は今の順）・件数の印 | `t_flags`（数だけ） |
| 会員の詳細 | 「タスク」欄（閉じていない回）と「履歴」（閉じた回・直近3か月・それより前は［もっと見る］＝E6） | `t_member` |
| タスクの一覧 | ［自分宛て］［依頼した］（オーナーは［全員］も：担当なし・期限切れ・後回し3回以上・届かない人を上に） | `t_list` |
| 1件 | 本文・会員（見られるときだけ名前）・期日（休み明けの印）・状態・履歴・操作のボタン（§5-1 のその人に許されたものだけ） | `t_get`・`t_act` |
| 作る | 宛先（人／トレーナー全員〔1人で／全員が〕）・会員（任意・かな検索 C11）・期日（既定3日後）・くり返し（単発／毎日／毎週◯曜／毎月◯日）・お金・契約・本文 | `t_save` |

**窓口（perms.js に足す）**
| action | 役割 | 書くか |
|---|---|---|
| t_home・t_flags・t_member・t_list・t_get | trainer（owner は継承） | 読む |
| t_save（作る・定義を直す・定義を終える） | trainer | 書く |
| t_act（§5-1 の操作） | trainer | 書く |
| t_reach（届かない人の名前） | owner | 読む |

- 入口（index.js）で `TASK_HUB` の範囲・役割の写しの鮮度・書き込みの Origin とトークンの新しさ（`isPayWrite` と同じ守りを `isTaskWrite` で）
- 応答は役割ごとに組み立てる（DB の行をそのまま返さない）。本文は `taskBody`・コメントは `taskNote`
- ログ・エラーに本文・名前を出さない（action とコードだけ・I-PAY8 と同じ）

---

## 8. 既存のタスクの写し（I-HUB9）

- いつ：TASK_HUB が off でなくなった後の見回りごと（`sync_state` の `hubImport` に最後に写した `shared_tasks` の最大 updated_at と件数。変わっていなければ何もしない＝書き込みゼロ）
- 何を：`shared_tasks` の `deleted_at IS NULL AND audience IN ('trainer','both')` → `hub_tasks`（同じ task_id・requester＝author_id・assignee_kind='member_trainer'・recurrence='monthly'・rec_dom=31・valid_from/to はそのまま・legacy_ref=task_id）
- 回：valid_from の月〜今月の各月に `hub_occ`（occ_key=YYYY-MM・slot＝その時点の会員の担当〔空なら '-'〕）。その月に**生きた done**（undo されていない）があれば state=done（needs_confirm=0＝閉じる）・event は 'import' で元の by_id・at を写す。無ければ open ＝**前月に済にしなかった回がここで再び見える**（今回の欠点を直す本体）
- 写さないもの：audience='member' の行（数えて `import_skipped`・あれば日次点検に info）
- 古い窓口：TASK_HUB が off でない間、`p_taskSave`・`p_taskDelete`・`p_taskDone` は 409 `TASK_MOVED`、`p_popup`・`p_flags`・`p_ownerList` のタスクの部分は空（未払いの部分は今どおり）。pay.js の画面のタスクの欄は空になる（オーナーの端末の ?pay=1 だけが見ている）
- 戻すとき：TASK_HUB を off に戻すと古い窓口がそのまま動く。hub 側で付けた済は古い表へ戻らない（戻し方として許す・関門③で明記）
- ★本番の `shared_tasks` の件数は**未確認**（PAY_TRAINER が off＝トレーナーは使えず、オーナーが ?pay=1 で作った分だけ）。実装の前に作業依頼で件数だけ数える

---

## 9. 出し方（業務の1枚 段階1 の出し方どおり・それぞれ単独の PR）

| 段 | `TASK_HUB` | 何が起きるか | 進む条件 |
|---|---|---|---|
| 0 | 未設定 | 表だけある・誰にも出ない・見回りは何もしない | migration が本番に入った（`/quota/status?taskhub=1` が tables:ok） |
| 1 | owner | オーナーだけ。担当もオーナーだけ。オーナーが自分宛てに作り、即時・朝のまとめ・リンクが届くか2週間見る。既存のタスクの写しもここで走る | 2週間で failed・lost 0、朝のまとめが毎日、写しの件数が一致 |
| 2 | pilot（`TASK_HUB_PILOT`＝1人の trainer_id） | オーナーと1人の間で双方向 | 1週間・オーナーの判断 |
| 3 | on | 全員 | 関門③の後 |

- **段1 の前に `hub_reach` だけを先に回す**（TASK_HUB が off でも1日1回の照会だけは走らせる＝届く人数を先に知る）。★これは照会で LINE を送らない（profile は通数に数えない）
- 公式 LINE の月の通数：1人1日最大1通の朝のまとめ＋即時。6人×30日＝180＋即時（未計測・1日10件なら300）＝月 約500通の見込み。設計17 の記録では月の枠 5,000通のうち200通台（2026-10）。★いまの月の通数と枠は未確認（関門③で確かめる）

---

## 10. 作業の分解（依存つき）

| # | 作業 | 依存 | 完了条件 |
|---|---|---|---|
| W0 | 作業依頼で数える：`shared_tasks` の件数（audience 別・生きた done）・在籍トレーナー数・LINE ID の空の数 | ― | 数が出る（本文・名前は出さない） |
| W1 | 関門①（この設計＋MODEL.md）→ 直し | ― | 重0 |
| W2 | モック（ホームのシート・一覧・1件・作る・会員の詳細）をオーナーへ（app-ui H2） | W1 | オーナーの OK |
| W3 | 検査を先に書く（I-HUB1〜11・入口から通す・本物の SQLite に migration を流す） | W1 | 実装が無いので落ちる |
| W4 | migration 0056・`lib/task-hub.js`（isClosed・transition・due の計算・文面）・`routes/task-hub.js`・perms.js・index.js の入口・見回り（scheduled に1行）・`/quota/status?taskhub=1` | W3 | 検査が通る・1行壊して落ちる |
| W5 | 写し（§8）と古い窓口の 409 | W4 | I-HUB9 |
| W6 | `liff/tasks.js`・index.html の差し込み（ホーム・一覧・詳細） | W2・W4 | 画面の検査（入口から） |
| W7 | GAS 日次点検の段「タスク」（`lbTaskHubDailyCheck`・版の印を上げる） | W4 | `gas-taskhub-check.test.js` |
| W8 | 関門② → 直し | W4〜W7 | 重0 |
| W9 | 反映：Worker（migration＋コード・TASK_HUB 未設定）／GAS（W7・**他の GAS の変更とまとめて1回**） | W8 | 版の印・tables:ok・hub_reach の人数 |
| W10 | 段1（owner）の PR → 2週間 → 関門③ → 段2・段3 | W9 | §9 |
| W11 | 記録：MODEL.md（§2-3 表の地図・§3 I-HUB・§6 呼ばれ方・§7 天井）・ROADMAP・memory.md・決定 | W4〜 | |

**オーナーにしか出来ない操作（まとめて）**：GAS の反映1回（W9・他とまとめる）／スイッチの PR のマージ3回（段1・2・3）／W2 のモックの OK。Worker の反映と migration は既存の GitHub Actions の流れ（PR のマージ）。

**効果の確かめ（CEO の backlog「確かめる」へ）**：段1 開始の2週間後と月末に、業務の1枚 §1 の測り方の5つの数字（期日を過ぎて済・後回し3回以上・担当なし・届かなかった通知・朝のまとめの欠け）をオーナーの一覧から読む。

---

## 11. オーナーに確かめること（3つ）

| # | 問い | 選択肢 | 推奨 |
|---|---|---|---|
| Q1 | 毎日・毎週のタスクを済にしなかった日、その日の回を**1日ずつ残す**か、**次の回が来たら前の未済をまとめて1件**にするか | A：1日ずつ残す（全部の未済が見える・一覧が長くなる）／B：まとめて1件（「未済 3日分」と出し、済で全部閉じる） | B（デイリーレポートのように日ごとに意味が独立しないものは束ねる方が宙ぶらりんを読める。お金・契約は束ねない＝A のまま） |
| Q2 | トレーナーの休日は「カレンダーに出勤の予定が無い日」と読んでよいか（業務の1枚 U4） | A：はい／B：別の正本がある（どこか） | A（予約の空き枠と同じ正本・新しい入力が要らない） |
| Q3 | LINE の通知の文に依頼の**本文を載せるか** | A：載せない（件数と期日だけ・開いて読む）／B：載せる（開かずに分かる・トーク履歴に残る） | A（本文に会員の事情が書かれうる＝F11。リンク1つで開ける） |

## 12. Codex 関門① で見てほしい点

1. §3-3 の3文の batch：`last_event_id` の条件で、同時の2つの遷移・同じ req の再送・見回りの wake と人の操作の衝突で、状態・履歴・通知が食い違う経路が無いか（D1 の batch が直列で全部か無かであることに依っている）
2. §3-2 UNIQUE(task_id, occ_key, slot) と §5-2：見回りの再開（止まっていた日の分）・each の人の出入り・member_trainer の担当替えの途中で、回が二重にできる／できないまま消える経路
3. I-HUB3：閉じていない回が読み出しから消える経路が他に無いか（`isClosed` の1式・TASK_HUB の範囲・canSeeCustomer の担当替え）
4. §5-4 休日の延長：`calread` の門をどう通すか（`calendar_events` の世代・範囲・鮮度の読み方の該当行）・延ばしてはいけない場合の漏れ
5. §6-3 送る仕組み：`sending` の取り合い・再送キーで3回まで送り直すこと（設計111 は送り直さず lost にした。LINE の再送キーの24時間の二重防止に頼ってよいか）・夜の待たせ方
6. §8 写し：スイッチを入れた瞬間の古い窓口への書き込みとの競合・何度流しても同じか・戻したときに失うもの
7. I-HUB1：会員向けの窓口が `hub_` を読まないことを、字面でなく SQL の表名で確かめる検査の作り方
8. perms.js・index.js の入口：t_* を customer・guest に届かせない・TASK_HUB の範囲の外の trainer を 503 にする位置（`PAY_TRAINER_ACTIONS` と同じ型でよいか）
9. 天井（§3-7・§9）：D1 の書き込み・見回りの時間（scheduled の中で LINE を最大30通・20秒）・公式 LINE の月の通数
10. MODEL §0 の向き：§0 の「延ばさない・見せる・送らずに数える」が全部の分岐で守られているか

---

## 13. 差し戻しの記録（関門①・②の結果をここに追記する）

（未）
