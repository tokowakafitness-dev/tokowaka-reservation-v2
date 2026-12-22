# 113 タスク連携（トレーナー⇄オーナー）段階1 — 設計

> 起草：2026-12-21・CTO／**改訂4・関門① 通過（4周目 重0。1周目 重3 中7 軽2・決定0308・2周目 重2 中3 軽1・3周目 重1 中3 軽1・4周目 中2 軽1 を反映）**（実装はまだしない・憲法§8-2）。指摘と対処は §13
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
| 6 | 既存のオーナー→トレーナー毎月のタスクは、スイッチを入れた最初の見回りで**同じ task_id のまま写して生かす**（済の記録も写す）。写しを始めた瞬間に D1 に印（`sync_state.hubMoved`）を置き、古い窓口（`p_taskSave`・`p_taskDelete`・`p_taskDone`）の SQL はこの印が無いときだけ書く（同じ1文の中で確かめる＝原子的）。印の後は 409 `TASK_MOVED`。**印は消さない＝以後の正本は hub の1か所**（戻しても古い表へは戻らない） |
| 7 | 会員の画面・会員向けの窓口は `hub_*` を1本も読まない（検査で固定） |
| 8 | スイッチ `TASK_HUB`（未設定／`owner`／`pilot`／`on`）。出し方は業務の1枚どおり：オーナーだけ2週間→1人→全員。それぞれ単独の PR。**写しの後にスイッチを戻したら「止める」ではなく「保留」（hold）＝読み出しは全員そのまま・通知とトレーナーの書き込みだけ止める**（閉じていない回を誰の画面からも消さない） |
| 9 | 入口（index.js）は t_* に p_* と同じ5つの関門を掛ける：スイッチ（認可より前に 503）・書き込みの Origin・書き込みのトークンの新しさ・役割の写しの鮮度（古ければ 403）・許可表の後の範囲（owner／pilot の名簿）。§7-1 |

**倒れる向き（§0）**：判定できないときは「見せる・閉じない・延ばさない・送らずに数える」へ倒す。
- 休日か分からない → 期日を**延ばさない**（期限切れに見える＝見える側）。延ばせなかった回数を数える。**カレンダーの写しが使えない（`usable:false`）ときの「予定0件」を休日と読まない**
- スイッチの値が分からない → 写しの前なら閉じる（503）、写しの後なら hold（読み出しは出す）
- 見てよいか分からない → 出さない（403）
- 状態が競合した → 書かない（409）。画面は読み直す
- LINE が届いたか分からない → 同じ再送キーでだけ送り直す（LINE 側が24時間で二重を断つ）・3回・6時間で届かなければ failed として数え、日次点検へ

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
| F11 本文に個人情報 | 決定0308 で LINE の文に**依頼の本文を載せる**。手当て：載せるのは本文だけ（会員名・customer_id・trainer_id・状態の内部の語・金額の計算は載せない）・宛先は担当本人と依頼者の個別だけ（グループに送らない）・本文は1件60字で切る（§6-2・I-HUB7）。本文に氏名を書かない運用は業務の1枚どおり育成で |

**食い違い・補いの報告（CEO へ）**

（改訂1 の時点：1・2 は会社側の業務の1枚で直し済み＝U6 は解決・休日の行は決定0307 に）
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
★氏名・LINE ID・電話・カード番号を置かない。会員は `customer_id`、人は `trainer_id`。本文は依頼者が書く業務の文（決定0308 で LINE にも載る＝F11 は §6-2 の手当てと運用で抑える）。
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
| gen_through | TEXT YYYY-MM-DD（NULL＝まだ1つも作っていない） | 回をどの日の分まで作ったか（作る側の印・§5-2）。回の作成と同じ batch で進める |
| req_id | TEXT NOT NULL・UNIQUE(requester_id, req_id) | 再送で2つ作らない |

CHECK（形の見張り）：`(assignee_kind='one') = (assignee_id IS NOT NULL)`／`(recurrence='weekly') = (rec_dow IS NOT NULL)`／`(recurrence='monthly') = (rec_dom IS NOT NULL)`／`(recurrence='once') = (due_date IS NOT NULL)`。

### 3-2 `hub_occ`（回＝状態の正本）
| 列 | 型・制約 | 意味 |
|---|---|---|
| occ_id | TEXT PK | リンクに載る ID（乱数・推測できない・中身を含まない） |
| task_id | TEXT NOT NULL | |
| occ_key | TEXT NOT NULL | once＝'once'／daily・weekly＝その日 YYYY-MM-DD／monthly＝YYYY-MM |
| slot | TEXT NOT NULL | 回の持ち場。**each だけ trainer_id（人ごとの回）。one・any・member_trainer は定数 '-'（1つの回）**。**UNIQUE(task_id, occ_key, slot)**＝見回りが重なっても1つ。★slot は作った後に変えない。担当が変わっても slot は変わらない（改訂1・重3：担当で slot を決めると、担当替えの後に新しい slot の回がもう1つ作られ、古い回が閉じずに残った） |
| assignee_id | TEXT（NULL 可） | 今の担当（変えるのは担当替えの event だけ）。作るとき：one＝定義の assignee_id・each＝slot の人・any＝NULL（取った人が入る）・member_trainer＝その時点の会員の `default_trainer_id`（空なら NULL）。**担当なし**＝NULL（any を除く）または `trainers.active=0`（読むたびに判定・§5-3） |
| customer_id | TEXT（NULL 可） | 定義から写す（並べ替え・会員の詳細の索引用。定義と食い違ったら定義が正＝作った後に変えない列なので食い違わない） |
| needs_confirm | INTEGER | 定義から写す（同上） |
| due_base | TEXT YYYY-MM-DD NOT NULL | 休日で延ばす前の期日 |
| due_eff | TEXT YYYY-MM-DD（NULL＝まだ判定していない＝due_base で読む） | 休日で延ばした後の期日。**見回りが1回だけ決めて書く**（§5-4）。改訂1・中6：読むたびに計算すると、カレンダーの写しの鮮度（7分）で期限切れの印が点いたり消えたりする |
| due_basis | TEXT CHECK IN ('base','holiday','unknown')（NULL＝未判定） | 判定の結果。unknown＝分からなかったので延ばしていない（数える） |
| state | TEXT CHECK IN ('open','doing','snoozed','done','confirmed','withdrawn','merged') | 正本。merged＝新しい回へ束ねた（決定0308 Q1・§5-2） |
| merged_into | TEXT（merged のときだけ必須） | 束ねた先の occ_id（同じ task_id・同じ slot） |
| snooze_until | TEXT YYYY-MM-DD | snoozed のとき必須 |
| snooze_count / return_count | INTEGER ≥0 | F6 と月末の数字 |
| last_event_id | TEXT NOT NULL | 競合の見張り（§3-3） |
| rev / created_at / closed_at | | closed_at は閉じたときだけ |

CHECK：`(state='snoozed') = (snooze_until IS NOT NULL)`／`(state='merged') = (merged_into IS NOT NULL)`／`state <> 'merged' OR needs_confirm = 0`（お金・契約は束ねない）／`(state IN ('confirmed','withdrawn','merged') OR (state='done' AND needs_confirm=0)) = (closed_at IS NOT NULL)`。
索引：`(state, assignee_id)`・`(customer_id, state)`・`(task_id, occ_key)`。

「閉じている」の定義（読み出しは全部この1つの式・`lib/task-hub.js` の `isClosed`）：
`state IN ('withdrawn','confirmed','merged') OR (state='done' AND needs_confirm=0)`
★merged は閉じているが、束ねた先の回が閉じていない限り中身は生きている（束ねた先の回に「未済 n回分」＝`COUNT(*) WHERE merged_into=?`＋1 を出す。数は表に保存せず読むたびに数える＝束ねと人の操作が同時でも数が食い違わない）

### 3-3 `hub_events`（追記だけ）
| 列 | 意味 |
|---|---|
| id PK・occ_id・task_id | |
| kind CHECK IN ('create','claim','doing','done','undo_done','confirm','return','snooze','wake','withdraw','reassign','comment','edit_due','import','extend','merge') | merge＝束ねた（古い回の側に1行） |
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
**再送（同じ req_id）の扱い（改訂1・中4）**：batch の前に `SELECT id FROM hub_events WHERE by_id=? AND req_id=?` を読み、あれば `{ replay: true, eventId }` を返して何も書かない（pay.js:423-424 の taskDone と同じ型）。読んだ後・batch の前に同じ req が割り込んで batch が UNIQUE で落ちたときは、例外を捕まえて同じ読みをもう一度し、あれば replay を返す（無ければ 409 `STALE`）。**UNIQUE の失敗を 500 にしない**（index.js:450-458 の catch に落とさない）。作る窓口（hub_tasks の UNIQUE(requester_id, req_id)）も同じ。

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
| state CHECK IN ('pending','sending','sent','failed','skipped') | |
| reason | no_line_id・inactive・mode・blocked(404)・http_4xx・http_5xx・network・no_token 等（固定の語だけ） |
| http・tries（≤3）・retry_key（LINE の X-Line-Retry-Key・作るときに決めて変えない） | |
| retry_deadline | INTEGER NOT NULL＝created_at＋6時間（改訂1・中8）。送り直しの SQL の条件 `tries < 3 AND ? < retry_deadline`。過ぎたら送らず failed(expired)。6時間は LINE の再送キーが二重を断つ24時間より十分短い |
| created_at・sent_at | |

★文面は保存しない（作るのは送る瞬間・固定の型＋数＋日付＋リンク）。
★180日より古い sent・skipped は見回りが消す（failed は残して日次点検が数える→180日で消す）。

### 3-5 `hub_reach`（LINE が届くか）
`(trainer_id PK, state CHECK IN ('ok','no_line_id','not_friend','unknown'), http, checked_at)`。見回りが1日1回、在籍のトレーナー全員について LINE の profile を照会（設計108 と同じ判定：200＝友だち・404＝友だちでない／ブロック・その他＝unknown）。**友だちでない＝通知が届かない**を、送る前に分かる形にする（F1）。

### 3-6 `hub_stat`
`(day, key) PRIMARY KEY, n, at`。見回りが走った回数と最後の時刻（`cron`）・朝のまとめを作った（`morning`）・休日を判定できず延ばさなかった数（`holiday_unknown`）・写しの件数（`import_tasks`・`import_marks`・`import_skipped`）。設計84 の `numbers_stat` と同じ型（`INSERT … ON CONFLICT DO UPDATE`）。

### 3-7 D1 の書き込みと LINE の通数の天井（改訂1・中10：仮定の件数で上限を出さない）
**手順：W0 で実測 → 式に入れる → 上限を決めて MODEL §7 に書く。** 実測の前に上限の値を決めない。

| 測るもの（W0・作業依頼・件数だけ） | 使う式 |
|---|---|
| 在籍のトレーナー数 T（`trainers` active=1・role 別） | each の1回の行数＝T |
| 生きた `shared_tasks` の件数 S と生きた done の件数（audience 別） | 写しの行数＝S×（valid_from から今月までの月数）＋done |
| 直近30日の D1 の1日の書き込み行数（★Worker の中にこれを数える既存の口があるかは未確認。無ければ Cloudflare の D1 の画面の値をオーナーに1回読んでもらう＝オーナー操作に数える） | 余力＝100,000−最大の日 |
| 直近の公式 LINE の月の通数（GAS の `【LINE送信内訳】` の月のメール・LineBooking.js:1821 の集計） | 余力＝月の枠−既存 |

- 書き込みの式：見回り 288（`hub_stat.cron`）＋回の作成（毎日の定義 D×T_each＋…）×（1＋索引3）＋状態の変更 1操作 約8行×1日の操作数。**1日の上限 `HUB_LIMITS.WRITES_PER_DAY` を余力の10%以下で置き、超えそうなら回の作成を次の見回りへ回し（失わない）、日次点検に `hub_write_cap`**（設計84 の `numbers_write_cap` と同じ型）
- 通数の式：朝のまとめ ≤ (T＋1)×30＋即時（1日の操作数×割合）。**枠を2段で持つ（改訂4・中2）**：月の枠 `HUB_LIMITS.LINE_PER_MONTH`（＝C・余力の半分以下）の中を「即時に使ってよい分」`LINE_IMMEDIATE_SHARE`（既定 C の70%）と「朝のまとめ用に残す分」（残り30%）に分ける。数えるのは今月（JST）の `hub_notify` の sent の数（即時と朝で別に数える）
  - 即時の sent が C×70% に達したら即時を止める（skipped(quota)・日次点検 `hub_line_cap` を warn）。朝のまとめは送り続ける
  - 朝のまとめを含めた全体の sent が C に達したら朝のまとめも止める（skipped(quota)・日次点検 `hub_line_cap_full` を warn・GAS からメール＝LINE が止まっても届く道）。そのときもオーナー宛ての朝のまとめだけは止めない（1日1通・止まったことを本人が知る道）
  - ★上限の後もオーナー宛ての朝のまとめだけは1日1通送る（止まったことを本人が知る1通・改訂4 の意図・関門② 中4 で数を明記）＝月の通数の天井は **C＋31 通**（C＝TASK_HUB_LINE_PER_MONTH・31＝月の日数の最大×オーナー1人）
  - 30% が朝のまとめに足りるかは W0 の実数で確かめる：(T＋1)×その月の日数 ≤ C×30% でなければ、割合を変えるか C を見直す（設計に数を書き足す）
- each の最大：1つの定義で作る回は T 人まで（T を超える指定は来ない）。1つの見回りで作る回は最大500行（超えたら続きは次の見回り）

---

## 4. 不変条件（MODEL.md §3 に足す予定・守る検査）

★MODEL.md へは**実装と同じコミットで**足す（`model-doc.test.js` は紐付けた検査ファイルの実在を見る＝検査より先に書くと落ちる）。下の検査名は予定。

| 番号 | 不変条件 | 守る検査（予定） |
|---|---|---|
| I-HUB1 | **会員の画面・会員向けの窓口（customer・guest の全 action、`c_myKarte`・`m_*`・`c_boot` の会員分・`member-karte.js`・`compat.js` の会員分・`session-summary.js`）は `hub_` の表を1本も読まない。t_* は許可表で customer・guest に載せない。REDACT の customer・guest に `taskBody`・`taskNote` を足す（二重の守り）** | `task-hub.test.js` H1（全 action を customer・guest で叩いて 403／会員向けのファイルに `hub_` の SQL が無いことを字でなく SQL の表名の抜き出しで見る＝自分のコメントに当たらない形・rulebook「検査は語でなく値で」） |
| I-HUB2 | **`hub_events` は追記だけ（コードに `UPDATE hub_events`・`DELETE FROM hub_events` が無い）。`hub_occ.state` を変える書き込みは全部 §3-3 の3文の batch を通る（1つの関数 `transition()` だけが `UPDATE hub_occ SET state` を持つ）。同じ回に同時に2つの操作が来たら1つだけ通り、履歴の数＝状態の変わった数** | H2（SQL の抜き出しで UPDATE の場所が1つ）・H2b（本物の SQLite に migration を流し、同じ rev で2つの遷移を batch で投げて片方0行・events が1行） |
| I-HUB3 | **閉じていない回は、日付・月の条件なしで全部の読み出し（t_list・t_home・t_flags・t_member・オーナーの一覧・朝のまとめ）に出る。閉じたかは `isClosed` の1つの式だけで決める。スイッチが hold（写しの後に戻した）でも読み出しは出る。回の作成は失わない（決定0308 に従う：束ねる定義〔毎日・毎週・お金契約でない〕は止まっていた日を1つの回にまとめて作り「止まっていた n回分」として残す／束ねない定義〔お金・契約・毎月〕は `gen_through` から1つずつ全部作る・1回の上限を超えた分は次の見回り）。束ねた回（merged）は閉じるが履歴に残り、束ねた先の回に「未済 n回分」として数が出る＝消えない** | H3（2か月前の open・前月の doing・去年の snoozed を作り、各読み出しに出る。`isClosed` を1行壊すと落ちる）・H3b（hold で読み出しに出る・書き込みは 503）・H3c（見回りを40日止めた後：束ねる毎日の定義は今日の回が1つで「止まっていた 40回分」が出る／お金・契約の毎日の定義は40日分が全部できる〔数回の見回りに分けて〕／毎月の定義は抜けた月が全部できる） |
| I-HUB4 | **お金・契約（needs_confirm=1）は担当の「済」で閉じない（依頼者の confirm でだけ閉じる）。期日を休日で延ばさない。期限切れはオーナーにも出す** | H4 |
| I-HUB5 | **遷移の表（§5-1）にない遷移は 409。取り下げは依頼者（依頼者が退職ならオーナーも）だけで理由が必須。差し戻しは依頼者だけで理由が必須。後回しは再表示の日が明日以後で必須。担当は取り下げられない** | H5（遷移表の全組み合わせ×役割の総当たり） |
| I-HUB6 | **期日を延ばすのは、担当が trainer（オーナーでない）・在籍・`calendar_id` あり・needs_confirm=0・`readCalendar` が `usable:true` を返し、期日の日に担当の出勤（effect=shift）が無く、同じく usable な範囲で14日以内に次の出勤があるときだけ。判定は見回りが1回だけ行い `due_eff`・`due_basis` に書く（以後読み直さない）。usable:false（stale・horizon・rule・flag・missing・calendars）・calendar_id なし・次の出勤なしは延ばさず `unknown`（数える）。usable:false の予定0件を休日と読まない** | H6（usable:false の各理由で延びない・地平の外で延びない・次の出勤なしで延びない・オーナー・お金で延びない／出勤の無い日だけ延びる／一度決めた due_eff はカレンダーが変わっても動かない） |
| I-HUB7 | **（決定0308）LINE の文は `hubText(kind, recipientId, items, opts)` だけが作る。items は `itemsFor(recipientId, occs)` が選んだ「recipient が担当か依頼者である回」だけ（オーナーの集計の段は件数だけ）。各 item から文に使う鍵は `body`（60字で切る）・`due` だけ（許可した鍵の一覧で取り出し、他の鍵は捨てる）＝会員名・customer_id・trainer_id・内部の ID・状態の語・金額は入らない。1通は個別の1人宛て（宛先は1つ）・1,000字を超えたら件数だけ。宛先はスイッチの範囲の中・在籍・LINE ID ありの人だけ。送れなかったものは台帳に state と理由が残る。送り直しは同じ再送キーで、5xx・通信の失敗・sending のまま10分超だけ、`tries < 3 AND now < retry_deadline` の間。409 は送れた（LINE が同じ再送キーの2回目を断った）と読む。400・401・403・404・429 は送り直さない。期限を過ぎたら failed(expired)** | H7（値で見る：①items に customerName・customerId・trainerId・state・amount・他人の occ を混ぜて渡し、出た文にそれらの値が1つも無い・他人宛ての本文が無い ②61字の本文が60字＋…で出る ③6件目が「ほか」になる ④1,000字超で件数だけ ⑤代替テキストに本文が無い ⑥送る経路の応答ごとの扱い・期限の境目 ⑦担当替え・取り下げ・claim の後、旧担当への pending が skipped(changed) になり、送信権を取る1文が旧担当の行で0行になる〔条件の EXISTS を1行壊すと落ちる〕。`itemsFor` の条件を1行壊すと①が落ちる） |
| I-HUB8 | **見回りは毎回 `hub_stat.cron` を進める。`/quota/status?taskhub=1` は最後に走った時刻・今の `hubMode`・hold／importing に入った時刻・前日の failed（理由別）・届かない人の数・`gen_lag`・`holiday_unknown`・`name_in_body`・担当なし・後回し3回以上・お金契約の期限切れの数だけを返す（本文・名前なし）。GAS の日次点検の段「タスク」は、最後に走ってから30分超・**hubMode が hold（日数つき）**・**importing が30分超**・failed>0・届かない人>0・gen_lag>1・**`hub_line_cap`（月の通数の上限で即時を止めた＝skipped(quota) が1件以上）・`hub_line_cap_full`（枠を使い切り朝のまとめも止めた）・`hub_write_cap`（1日の書き込みの上限で回の作成を次へ回した）** を warn にする。status は skipped の数を理由別（mode・quota・changed・no_line_id・inactive）に返す** | `task-hub-status.test.js`・`gas-taskhub-check.test.js`（時刻を止めて warn が出る／直すと消える・hold と importing と line_cap と write_cap で warn） |
| I-HUB9 | **写しを始める前に `sync_state.hubMoved` を置き、古い書く窓口の5つの SQL（taskSave の INSERT・UPDATE、taskDelete の UPDATE、taskDone の done・undo の INSERT）は同じ1文の中で `NOT EXISTS (hubMoved)` を確かめる＝印の後には1行も書けない（0行なら 409 `TASK_MOVED`）。写しは印の後に走り、印より前に入った全部の生きた行（audience trainer・both）と生きた done を同じ task_id で写す（何度流しても同じ・途中で止まっても次の見回りが最初からやり直す）。全部写したら `sync_state.hubImportDone` を置く。**`p_popup`・`p_flags`・`p_ownerList` は hubImportDone が無い間は今どおり古い表のタスクを返し（読むだけ）、hubImportDone の後だけタスクを返さない**（未払いの行は今どおり）。印は2つとも消さない** | `task-hub-import.test.js`（2回流して同じ・行の数の一致・member の行は写さず数える・印の後の古い窓口の5文が0行で 409・印と古い窓口の書き込みを交互に流しても写し漏れ0・**写しの途中で止めても古い読み出しにタスクが出続け t_* は 503・再開して Done の後は t_* に出て古い読み出しから消える**） |
| I-HUB10 | **回を見てよいか（`canSeeTask`）と会員の名前を出してよいか（`canSeeCustomerName`＝既存の canSeeCustomer）を分ける。canSeeTask：owner は全部／trainer は「担当が自分・依頼者が自分・any で担当が決まる前で自分が範囲の中・会員に紐づき canSeeCustomer が真」のどれか。応答の `customerName` は canSeeCustomerName が真のときだけ（偽なら鍵ごと無い）。書く窓口は全部、回を読み直して canSeeTask と §5-1 の「誰が」を確かめる。会員に紐づく依頼を作るとき、担当（one）がその会員を canSeeCustomer で見られなければ 400 `ASSIGNEE_CANT_SEE`** | H10（担当替えの後の元の担当：自分が担当の回は見える・customerName の鍵が無い） |
| I-HUB11 | **スイッチの読み方は `hubMode(env, moved, importDone)` の1つだけ。印 hubMoved が無い＝closed（値が owner／pilot／on なら、最初の見回りが印を置く）。印があり hubImportDone が無い＝**importing**（t_* は全部 503 `TASK_HUB_IMPORTING`＝写しきっていない hub で「無い」と答えない・古い窓口は読むだけ出る）。両方ある＝値が厳密に owner／pilot／on ならその値、それ以外（未設定・off・綴りの違い）は **hold**。closed＝t_* は全部 503・見回りは hub_reach と印を置くことだけ。hold＝t_* の読み出しは owner と全 trainer・書き込みは owner だけ・回の作成と朝のまとめは止める・**通知の台帳には skipped(mode) で書き pending を作らない・既にある pending も送る瞬間に skipped(mode)**（再開後に古い通知を出さない）。owner＝呼べるのも担当もオーナーだけ／pilot＝オーナー＋`TASK_HUB_PILOT` の trainer_id だけ／on＝全員。範囲の外の人への通知は skipped(mode)** | H11（値ごと×印2つの有無の表で固定・hold 中のオーナーの書き込みで pending が0・hold から戻しても古い通知が出ない） |
| I-HUB12 | **入口：t_* は (1) 認可・D1 より前に `hubMode` が closed なら 503 `TASK_HUB_OFF`（hold の書き込みも 503 `TASK_HUB_HOLD`・owner を除く）(2) 書き込み（`isTaskWrite`＝t_save・t_act）は Origin の完全一致 (3) 同じく ID トークンの発行から10分以内 (4) `rolesTooOld` なら 403 `ROLES_STALE`（正規表現 `^(c_\|k_\|m_\|p_\|n_\|t_)`） (5) 許可表の後に範囲（owner／pilot の名簿）の外なら 503 `TASK_HUB_SCOPE`。失敗のログは action と INTERNAL だけ（本文を出さない）** | H12（入口から：各関門を1つずつ外した要求が止まる・index.js の正規表現から t_ を消すと落ちる） |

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
| 閉じていない全部 | 担当替え | 依頼者・オーナー（each の回は人ごとの回なので、担当替えでなく取り下げ〔理由「対象外」〕か、その人の後任への担当替え） | 同じ回のまま（**slot は変えず assignee_id だけ**・event reassign） | | 新しい担当へ「新しい依頼」 |
| 全部 | コメント | 見える人 | 同じ | 本文 1〜200 | なし（画面の履歴にだけ） |
| 閉じていない全部 | 期日を変える | 依頼者・オーナー | 同じ（due_base が変わる） | | なし |

★非お金の done は**閉じる**（担当の済で閉じる＝決定）。差し戻しは閉じた後でも依頼者が開き直せる（閉じたまま見えなくなるのではなく、依頼者の「済になった」履歴から開ける）。
★each（全員がそれぞれ）は人ごとの回なので、人ごとに上の表どおり。any（誰か1人）は最初に対応中・済にした人が担当になり、他の人の一覧から消える（閉じたのではなく「担当が決まった」）。

**担当が変わる・いなくなるとき（改訂1・重3）**
| 出来事 | 既にある閉じていない回 | 次からの回 |
|---|---|---|
| 依頼の担当替え（one） | 依頼者・オーナーが回ごとに担当替え（reassign）。定義の assignee_id も直せば、まだ作っていない回は新しい人で作る | 新しい人 |
| 会員の担当替え（member_trainer） | **自動で移さない**（業務の1枚 §3-0：引き継ぎの会話を飛ばさない）。オーナーの一覧に「会員の担当と違う」の印（assignee_id ≠ 会員の今の default_trainer_id）。オーナーが回ごとに担当替え | 回を作る時点の会員の担当（slot は '-' のまま＝同じ回が二重にできない） |
| 退職（`trainers.active=0`） | その人が担当の回は読むたびに「担当なし」（オーナーの一覧の先頭・朝のまとめ）。オーナーが担当替えか取り下げ（依頼者が退職の回もオーナーが取り下げられる） | one：定義の担当が退職なら回を作るが担当なし／each：在籍の人にだけ作る |
| each の対象に人が入る | 既にある回は作らない | 次の回から |
| each の対象の人が退職 | 上の「退職」と同じ（担当なしとしてオーナーへ）。オーナーは「対象外」の理由で取り下げ | 作らない |

### 5-2 回を作る（見回り・5分ごとの `scheduled` の中・新しいトリガーなし）
- 対象：`hubMode` が owner・pilot・on（hold・closed では作らない＝作らなかった日は gen_through が進まず、開いた後に続きから作る）で、ended_at が無く、期間の中の定義
- 作る範囲：各定義の `gen_through` の翌日から**翌日**まで（翌日ぶんは「前日の通知」のため）。`INSERT OR IGNORE`（UNIQUE で二重なし）と `gen_through` の更新を同じ batch で
- once：作った瞬間に回を1つ（窓口の中で・見回りを待たない）
- **hold 中の t_save（改訂3・中3／改訂4・中1 で範囲を固定）**：hold で t_save を呼べるのはオーナーだけ（I-HUB11）。操作ごとに：
  | t_save の操作 | 回 | 通知 | gen_through |
  |---|---|---|---|
  | 新しい依頼を作る（単発・くり返し） | **最初の回を1つ作る**（消えないことを優先） | 「新しい依頼」は `skipped(mode)` で書く（pending を作らない） | 最初の回の日まで進める（単発は回の日・くり返しは最初の回の日） |
  | 既存の定義を直す（本文・期日の決まり・期間の終わり・定義の担当） | 作らない（既にある回は変えない＝§5-2 と同じ。直した定義は次に作る回から効く） | 作らない | 変えない |
  | 定義を終える（ended_at） | 作らない（既にある閉じていない回は残る・個別に閉じる） | 作らない | 変えない |
  - 2回目以後の回は hold が解けてから見回りが作る（束ねない定義は抜けた分も全部・束ねる定義は1つにまとめて＝上の決まりのまま）
  - 回への操作（担当替え・取り下げ・済 等）は t_act。hold では owner だけ書け、通知は全部 `skipped(mode)`（I-HUB11）
- **通知（改訂2・重2）**：人が依頼を作る `t_save` の batch は、どの種類でも最初の回を作り、同じ batch で「新しい依頼」の pending を作る（hold 中は上のとおり skipped(mode)）（くり返しの依頼でも作った瞬間の1通だけ。文に「毎日／毎週◯曜／毎月◯日」を添える）。**見回りが自動で作る2回目以後の回には即時の通知を作らない**＝朝のまとめ（今日・明日が期日）で知らせる。比べた案：自動の作成ごとに即時＝毎日の依頼で毎朝1通ずつ増え（F8）、朝のまとめと二重。翌日の回は前日に作るので、どの回も期日の前日か当日の朝のまとめに必ず入る（入らないのは hold と朝のまとめの欠け＝どちらも日次点検で warn）
- each：その回を作る時点の範囲の中の在籍のトレーナー全員に1つずつ（後から入った人には次の回から）
- member_trainer：その回を作る時点の会員の `default_trainer_id`。空なら assignee_id NULL＝担当なし（F7・オーナーの一覧へ）
- 写した毎月のタスク（§8）：rec_dom＝31（末日）・回は YYYY-MM
- **束ねる（決定0308 Q1）**：毎日・毎週（recurrence daily・weekly）で needs_confirm=0 の定義は、新しい回を作る batch の中で、同じ task_id・同じ slot の閉じていない古い回のうち state が open・doing のものを `merged`（merged_into＝新しい回・closed_at＝今・event merge）にする。各古い回の UPDATE は `WHERE occ_id=? AND rev=? AND state IN ('open','doing')`（人の操作が先に入った回は束ねない＝0行で終わる）。snoozed は束ねず、再表示の日に open に戻った時点で、より新しい閉じていない回があればそこへ束ねる。done（確認待ち）は束ねない。**お金・契約（needs_confirm=1）と毎月・単発は束ねない**（1件ずつ残す）
  - 束ねた先の回には「未済 n回分」を出し、済で全部が済む（束ねた古い回は既に閉じている）。古い回は履歴に「束ねた」として残る（消えない）
- ★見回りが止まって作られなかった日があっても失わない（改訂1・中5）：
  - **束ねる定義（daily・weekly・needs_confirm=0）**：止まっていた日の回を1つずつは作らず、今日（weekly は直近の曜日）の回を1つ作り、作らなかった日の数を event create の `reason` に「止まっていた n回分」として残す（束ねた後の姿と同じ＝作ってすぐ束ねるのと結果が同じ。書き込みを n 倍にしない）。gen_through は今日へ
  - **束ねない定義（お金・契約・毎月）**：止まっていた日の分も1つずつ全部作る。1回の見回りで1定義31回・全体で500行まで、残りは `gen_through` から次の見回りが続ける
  - 追いつくまでの間は `gen_lag`（今日−最も遅れた gen_through の日数）を数えて日次点検へ
- 再表示の日の来た snoozed を open に戻す（wake）も同じ見回り

### 5-3 見える範囲（I-HUB10）
- 関数を2つに分ける（改訂1・軽12）：`canSeeTask(who, occ, task)`＝回を見てよいか／`canSeeCustomerName(who, customerId)`＝既存の canSeeCustomer そのまま（名前・会員の詳細へのリンクを出してよいか）
- canSeeTask の trainer：`assignee_id=自分` OR `requester_id=自分` OR（assignee_kind='any' かつ assignee_id が NULL かつ 自分が範囲の中）OR（`customer_id` があり canSeeCustomer(自分) が真）
  - ★canSeeCustomer は「担当の会員」と「担当の空いた会員」を真にする（既存の規則・perms.js 216〜227）。担当の空いた会員のタスクは全トレーナーに見える。これは既存の会員の見え方と同じなので変えない
  - 担当替えで会員を見られなくなった元の担当にも、自分が担当・依頼者の回は見える（会員の名前は出さない＝canSeeCustomer が偽なら `customerName` を返さない）
- owner：全部

### 5-4 期日と休日（決定0307・I-HUB6）
- 実効の期日＝`due_eff`（未判定なら `due_base`）。休日の正本はトレーナーのカレンダーの出勤の予定（OPS-RULES A11）。D1 の写しを `readCalendar`（`worker/src/lib/calread.js`）の門を通して読む
- **いつ決めるか**：見回りが、due_base の**前日の JST 6:00** を過ぎてから最初に回を見たとき（due_basis が NULL の回だけ。前日の朝のまとめの「明日が期日」より先に決めるため。朝のまとめは due_basis が NULL の回を due_base で数える）。決めたら `due_eff`・`due_basis` を書き、event `extend` を足す。**以後は読み直さない**（期限切れの印がカレンダーの写しの鮮度で点いたり消えたりしない）。usable:false で決められなかったときは書かずに次の見回りで再び試し、due_base の日の JST 9:00 を過ぎても決められなければ `unknown`（延ばさない）と書く
- **先に延ばさないと決まる場合**（カレンダーを読まない）：needs_confirm=1／担当なし／担当が owner（A06：オーナーは出勤枠を終日空けている）／担当の `calendar_id` が空（slots.js:229-233 と同じ理由：必要なカレンダーの検査が空になる）→ `base`（お金・オーナー）または `unknown`（担当なし・カレンダーなし）
- **readCalendar の渡し方**（slots.js:235-250・write-shadow.js:102-108 と同じ形）：`ruleVersion: ruleVersionOf(env)`・`flag1f: flag1fOf(env)`・`requiredCalendars: [{ calendarId: trainers.calendar_id, role: CAL_ROLE.TRAINER, trainerId }]`（B1 は要らない＝部屋の埋まりを見ないため入れない。入れると B1 の欠けで判定できなくなるだけ）・`nowMs`
  1. `fromMs`＝due_base の JST 0:00・`toMs`＝その24時間後。`usable:false` → 決めない（上の再試行）。usable:true で effect='shift' が1件以上 → `base`
  2. 出勤0件 → `fromMs`＝翌日 0:00・`toMs`＝14日後の 0:00 で読む。`usable:false` かつ reason が `horizon` → 返った `horizonEnd` が fromMs より後なら toMs＝horizonEnd で1回だけ読み直す。それ以外の usable:false → 決めない（再試行）。usable:true で最初の shift の日 → `holiday`（due_eff＝その日）。shift 0件 → `unknown`（14日以内に出勤が見えない＝翌月のシフト未提出など。延ばさない）
  - ★`usable:false` のとき events は返らない（calread.js:136-138 の約束）。**「予定0件」を休日と読むのは usable:true のときだけ**
- 延ばさなかった数を `holiday_unknown`（理由別）に
- 画面は延びた回に「休み明け」と小さく出す（説明文にしない・app-ui E1）
- 休日＝シフトのカレンダーに出勤の予定が無い日（**決定0308 Q2 でオーナーが確定**）。読めない・地平の外・鮮度切れは延ばさない（上の分岐）

### 5-5 期限切れ
- 実効の期日 < 今日（JST）かつ閉じていない・snoozed でない（snoozed は再表示の日まで静かに待つ。ただし needs_confirm=1 は snoozed でもオーナーの朝のまとめに出す）
- 毎朝のまとめに担当と依頼者の両方。needs_confirm=1 はオーナーにも

---

## 6. 通知

### 6-1 いつ・誰へ
| 出来事 | 宛先 | 時 |
|---|---|---|
| 新しい依頼（人が作った・担当替え。見回りが作る2回目以後の回は除く＝朝のまとめ） | 担当（any・each は範囲の中の在籍全員へ個別に） | 即時（夜は 7:00 まで待つ） |
| 済 | 依頼者 | 即時 |
| 差し戻し | 担当 | 即時 |
| 取り下げ | 担当 | 即時 |
| 朝のまとめ（JST 8:00 以後の最初の見回り・1人1日1通） | 担当・依頼者として何かある人全員 | 期限切れ・今日が期日・明日が期日・今日再表示された後回し・確認待ち（依頼者として）の件数。オーナーには加えて：担当なし・後回し3回以上・お金契約の期限切れ・前日に届かなかった通知・届かない人 |
| any の回が期日の前日の朝に未着手 | 範囲の中の在籍全員＋オーナー | 朝のまとめに入れる（F10） |

★自分が自分に出した出来事は送らない（依頼者＝担当の済など）。
★何も無い人には朝のまとめを送らない（0件の通知は送らない＝通数を食わない・F8）。

### 6-2 文面（I-HUB7・決定0308 Q3：本文を載せる）
- **載せるもの**：固定の型・件数・期日（M/D）・リンク・**依頼の本文**（その宛先が担当か依頼者である回の本文だけ）
- **載せないもの**：会員名・customer_id・trainer_id・occ_id 以外の内部の ID（リンクの中の occ_id は推測できない乱数で中身を含まない）・状態の内部の語（open 等）・金額の計算・他人宛ての回の本文
- **長さの上限**：本文は1件 `HUB_TEXT.BODY_MAX`＝60字で切る（超えたら60字＋「…」・続きはリンクの先）。朝のまとめは本文を載せるのは `HUB_TEXT.ITEMS_MAX`＝5件まで（残りは「ほか n件」）。1通 `HUB_TEXT.MSG_MAX`＝1,000字（LINE の上限 5,000字より十分短い）を超えたら件数だけの文に落とす
- **宛先（本文が載る通知）**：担当本人と依頼者の個別だけ。グループ・複数人宛ての1通にはしない。any（トレーナー全員・誰か1人）の新しい依頼は、範囲の中の各人へ**個別に1通ずつ**（各人が担当の候補＝担当本人に当たる。オーナーの決定「トレーナー全員宛ては1人で閉じる」の通知として要る）。each は人ごとの回なので各人へ自分の回だけ
- **オーナーの朝のまとめ**：オーナーが担当・依頼者である回は本文つき。それ以外（担当なし・後回し3回以上・お金契約の期限切れ・届かなかった通知・届かない人）は**件数だけ**（他人宛ての本文を載せない・中身は画面で）
  - 例：「新しい依頼があります（期日 12/24）\n来月のプラン変更をアルファノートに反映」→［開く］
  - 例：「おはようございます。期限切れ 2件・今日 1件・明日 3件\n・12/20 ○○○…\n・12/21 ○○○…」→［一覧を開く］
- リンク：`https://liff.line.me/2010827953-QgBQFzh9?task=<occ_id>`（1件）／`?tasks=1`（一覧）。LIFF は同じアプリ＝会員が開いても t_* は許可表で 403、画面は何も出さない
- Flex でなく文字＋ボタン1つ（設計111 の Flex の部品は使わない・代替テキストは固定の文で本文を含めない＝通知のプレビューに出る範囲を狭める）
- ★残るリスク（決定0308 の受け止め）：本文に書かれた会員の事情が各人の LINE の履歴と、退職者の端末に残る。手当ては上の3つ（本文だけ・個別だけ・60字）と、本文に氏名を書かない運用。関門③で「本文に氏名が入っている依頼の割合」をオーナーの画面で1回数える（推定でなく実物を見る）

### 6-3 送る仕組み
1. 状態を変える batch の3文目で `hub_notify` に pending を1行（§3-3）
2. 応答の後（`ctx.waitUntil`）にその行を取りに行く：送信権を取る1文の UPDATE の changes=1 のときだけ送る（同時に2つが送らない）。**宛先の確かめはこの1文の条件の中で行う（改訂3・重1）**：
   ```
   UPDATE hub_notify SET state='sending', ... WHERE id=? AND state='pending' AND not_before<=? AND tries<3 AND ?<retry_deadline
     AND ( kind IN ('morning','pool_unclaimed')
        OR EXISTS (SELECT 1 FROM hub_occ o JOIN hub_tasks t ON t.task_id=o.task_id
                    WHERE o.occ_id = hub_notify.ref AND (
                      (hub_notify.kind IN ('new','returned') AND NOT <isClosed(o)>
                         AND (o.assignee_id = hub_notify.to_id OR (t.assignee_kind='any' AND o.assignee_id IS NULL)))
                   OR (hub_notify.kind = 'withdrawn' AND o.state='withdrawn' AND o.assignee_id = hub_notify.to_id)
                   OR (hub_notify.kind = 'done' AND t.requester_id = hub_notify.to_id))))
   ```
   0行なら行を読み直し、pending のままで条件だけが偽なら `skipped(changed)` にする（送らない）
   - **書く側でも消す（改訂3・重1）**：担当替え・取り下げ・any の回を誰かが取った（claim）の batch は、同じ batch で「その回の、もう宛先でなくなった人への pending の通知」を `skipped(changed)` にする（`UPDATE hub_notify SET state='skipped', reason='changed' WHERE ref=? AND state='pending' AND kind IN ('new','returned') AND to_id <> <新しい担当>`。取り下げは新しい担当なし＝その回の new・returned の pending 全部。同じ batch で足す「取り下げ」の通知はこの UPDATE より後の文で入れるので消えない）
   - **残る窓の定義**：送信権を取った（sending にした）後から LINE へ push し終わるまでの間（数百ミリ秒）に担当替え・取り下げが入った場合は、**担当替えの前に送られた通知と同じ扱い**とする。担当替えの batch は sending の行を変えない（送っている最中を取り消す手段は LINE に無い）。その通知は旧担当に届くが、担当替えの直前に届いたものと区別できず、業務の上でも同じ（元の担当は依頼を一度受けた人）。送り直し（sending 10分超→pending）は上の1文の条件をもう一度通るので、担当替えの後に旧担当へ再送されることは無い
3. 宛先の LINE ID を送る瞬間に `trainers`（active=1）から引く。無い→skipped(no_line_id)・在籍でない→skipped(inactive)・範囲の外・hold→skipped(mode)。**即時の通知は送る瞬間に、宛先が今もその回の担当（新しい依頼・差し戻し・取り下げ）か依頼者（済）かを確かめ、違えば skipped(changed)**（担当替えの後に元の担当へ本文を送らない）
   - **文は送る瞬間の最新で作る（改訂2・軽6）**：1回目と送り直しで本文が違ってもよいと決める。理由：送り直しは同じ再送キー＝1回目が届いていれば LINE が 409 で断り、人が受け取るのはどちらか1通だけ。最新で作れば直した本文・担当替えを反映できる。文を台帳に保存すると本文の写しが1つ増える（状態は1か所に）
4. push（`X-Line-Retry-Key`＝台帳の retry_key・作ったときに決めて変えない）。**200 と 409 → sent**（409＝同じ再送キーの2回目を LINE が断った＝先の1回が届いている・session-summary.js:394-395 と同じ読み）／5xx・通信の失敗 → pending に戻し tries+1／400・401・403・404・429 → failed（404 は `hub_reach` を not_friend に）
5. 見回り：`state='pending' AND not_before <= now AND tries < 3 AND now < retry_deadline` を送る（1回の見回りで最大30通・開始から20秒で打ち切り）／**`state='sending'` で10分超 → pending に戻し tries+1**（同じ再送キーなので、先の1回が届いていれば LINE が 409 で断り sent になる＝二重にならない）／`tries >= 3` か `now >= retry_deadline` で pending・sending のもの → failed（`tries_out`・`expired`）
- 方針の固定（改訂1・中7）：**設計111 と同じ「同じ再送キーでだけ送り直す・409 は送れた」に揃える**。設計111 は「すぐの1回」だけで sending の10分超は lost にしたが、ここでは見回りで3回まで・6時間以内に広げる（タスクの通知は遅れても届く方が良い・まとめの LINE は当日でないと意味が薄い）。`lost` は使わない（台帳の CHECK からも外す）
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
| 回の作成が遅れている | `gen_lag`（今日−最も遅れた gen_through）>1 → 日次点検（作られなかった回は失われず、追いつけば全部できる） |
| 月の通数の上限で即時の通知を止めた（skipped(quota)）・1日の書き込みの上限で回の作成を次へ回した | 日次点検の段「タスク」で `hub_line_cap`・`hub_write_cap` を warn（改訂3・中2）。即時の上限（枠の70%）では朝のまとめは送り続ける。枠の全部を使い切ったら朝のまとめも止め（オーナー宛てだけ残す）`hub_line_cap_full` を warn・メール（改訂4・中2・§3-7） |
| hold（スイッチを外した）・importing のまま | 日次点検の段「タスク」で warn（hold は日数つき・importing は30分超）。hold の間は通知・回の作成・朝のまとめが止まっているので、毎日の点検で「止めている」を出し続ける（改訂2・中3） |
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

**本文に会員の名前が入っているとき（改訂2・中5・決定0308 の手当ての1つ）**
- 止めない・説明文を出さない（app-ui E1・§4）。**［送る］を押したとき1回だけ**、本文の中の名前の部分を注意の色（コーラル・app-ui §2-2）で塗り、ボタンを［このまま送る］に変える（もう1回押せば送る・本文を直せば元のボタンに戻る）。確認のダイアログは出さない
- **規則は1つ（改訂3・軽5）**：`nameInBody(body, name)` → 真偽。
  順番（改訂4・軽3：空白を先に全部除くと姓の境目が消えるので、姓を切り出してから除く）
  1. 名前を NFKC でそろえる（全角の空白は半角の空白になる）。前後の空白を落とす
  2. 姓を切り出す：最初の空白（半角・タブ・改行）より前。空白が無ければ姓は無し（氏名全体だけで照らす）
  3. 氏名全体と姓のそれぞれから空白を全部除く。本文も NFKC でそろえてから空白を全部除く
  4. 照らす語：氏名全体と姓。**どちらも2字以上のときだけ**照らす。名（空白の後ろ）だけでは照らさない（短い名は普通の語と重なりやすい）。どちらかが本文に含まれれば真
  5. **読み（かな）は照らさない**：画面が会員の読みを持っているか未確認で、持たない画面と Worker で粒度が食い違う。かなの短い一致は普通の語を広く塗る（3周目 指摘5）
- 画面（`liff/tasks.js`）と Worker（`worker/src/lib/name-in-body.js`）は同じ規則。画面は選んだ会員の表示名（名簿の値と同じ）で、Worker は `customers.name` で判定する。会員を選んでいない依頼は両方とも判定しない（名簿全体と照らさない＝画面に名簿を持たせない）
- 検査 H13：1つの表（氏名全体が一致・**姓だけが一致〔名は本文に無い＝真〕**・名だけが一致〔＝偽〕・1字の姓〔姓では照らさず氏名全体だけ〕・名前に空白なし・全角空白で区切った名前〔姓を切り出せる〕・本文の中で姓と名の間に空白〔＝真〕・NFKC で揃う字・かなの読みが本文にある〔＝偽〕・会員なし）を、Worker の関数と、画面のソースから取り出した関数（calclass.test.js が GAS のソースから関数を取り出すのと同じ型）の両方に流し、答えが全部同じで期待どおり
- Worker は保存の時に**数えるだけ**（`hub_stat.name_in_body`・拒否しない・本文も名前もログに出さない）。関門③と月末に「名前入りで送られた依頼の数／会員つきの依頼の数」を読む
- 金額は判定しない（お金・契約の依頼では「継続額を◯円に」のように額を書くのが業務の中身。決定0308 で載せないとしたのは「システムが計算した金額」）

**窓口（perms.js に足す）**
| action | 役割 | 書くか |
|---|---|---|
| t_home・t_flags・t_member・t_list・t_get | trainer（owner は継承） | 読む |
| t_save（作る・定義を直す・定義を終える） | trainer | 書く |
| t_act（§5-1 の操作） | trainer | 書く |
| t_reach（届かない人の名前） | owner | 読む |

### 7-1 入口（index.js・改訂1・重1・I-HUB12）
いまの入口は p_* だけを停止判定（index.js:326-333）・鮮度の正規表現に t_ が無い（395）・許可表の後は PAY_TRAINER だけ（407-410）。t_* を同じ並びに足す：

| 順 | 場所（いまの index.js） | 足すもの |
|---|---|---|
| 1 | 326-333 の p_ の停止の直後（認可・D1 より前） | `const isTask = /^t_/.test(action)`。`hubMode` が closed → 503 `TASK_HUB_OFF`。★hubMode は印 `hubMoved` を読むので D1 を1回読む（印の有無だけ・PK の1行）。読めなければ closed として 503（写しの後に読めないときも 503 になるが、それは D1 が読めない＝どの道も答えられない） |
| 2 | 同じ所 | `isTask && isTaskWrite(action) && !ALLOWED_ORIGINS.includes(origin)` → 403 ORIGIN |
| 3 | 365 の iat の判定 | 条件に `(isTask && isTaskWrite(action))` を足す |
| 4 | 395 の鮮度 | 正規表現を `^(c_\|k_\|m_\|p_\|n_\|t_)` に・403 の側に `isTask` を足す |
| 5 | 407 の PAY_TRAINER の直後 | 範囲：owner モードで owner 以外・pilot モードで owner でも名簿の人でもない → 503 `TASK_HUB_SCOPE`。hold で書き込み（owner 以外）→ 503 `TASK_HUB_HOLD` |
| 6 | 450-458 の catch | `/^(p_\|n_\|t_)/` に t_ を足す（message を出さない） |
- 検査は入口から（H12）：各関門を1つずつ外した要求が止まる。index.js の正規表現から t_ を消すと落ちる
- 応答は役割ごとに組み立てる（DB の行をそのまま返さない）。本文は `taskBody`・コメントは `taskNote`
- ログ・エラーに本文・名前を出さない（action とコードだけ・I-PAY8 と同じ）

---

## 8. 既存のタスクの写し（I-HUB9）

- **切り替えを原子的にする（改訂1・中9）**：
  1. `hubMode` が owner・pilot・on になった最初の見回りが、`INSERT OR IGNORE INTO sync_state (key, …) VALUES ('hubMoved', now)` を1文で置く
  2. 古い書く窓口の5つの SQL（pay.js の taskSave の INSERT〔406〕・UPDATE〔388〕、taskDelete の UPDATE〔415〕、taskDone の done の INSERT〔438-444〕・undo の INSERT〔450-452〕）に `AND NOT EXISTS (SELECT 1 FROM sync_state WHERE key='hubMoved')` を足す（INSERT は `INSERT … SELECT … WHERE` の形にする）。0行なら印を読み直し、あれば 409 `TASK_MOVED`
  3. 写しは印の**後**に走る。D1 は書き込みを1本ずつ順に通すので、印より前に入った古い書き込みは写しから全部見え、印より後の古い書き込みは1行も入らない＝取りこぼしが無い
  4. 写しは `INSERT OR IGNORE`（同じ task_id・同じ event id）＝何度流しても同じ。終わったら `sync_state.hubImportDone` に件数。見回りは Done があれば写しを走らせない
  5. **印と Done の間（importing）に止まっても消えない（改訂2・重1）**：古い窓口の読み出し（p_popup・p_flags・p_ownerList）は Done が無い間は古い表のタスクを今どおり返す（書けないだけ）。t_* は 503（写しきっていない hub で「無い」と答えない＝§0）。次の見回りが写しを最初からやり直し（INSERT OR IGNORE なので途中まで入った分は重ならない）、Done を置いた瞬間から読み出しが hub に移る。importing が30分を超えたら日次点検で warn
  - 比べた案：A＝印と写しを1つの batch（写す行数が W0 まで分からない・batch の大きさと30秒の上限で壊れ方が件数に依る）／B＝写しが終わるまで t_* の読み出しに古い表も合わせて出す（全部の読み出しに2つ目の正本の合成が入る＝原則4 に反する）／◎C＝importing の間は古い窓口に読ませ、t_* は答えない（どの瞬間も、見えている正本は1つ）
  - ★2. は既存の窓口の SQL を変える＝このための変更は TASK_HUB が未設定の間（印が無い間）は今と同じ動き（検査で固定）
- 何を：`shared_tasks` の `deleted_at IS NULL AND audience IN ('trainer','both')` → `hub_tasks`（同じ task_id・requester＝author_id・assignee_kind='member_trainer'・recurrence='monthly'・rec_dom=31・valid_from/to はそのまま・legacy_ref=task_id）
- 回：valid_from の月〜今月の各月に `hub_occ`（occ_key=YYYY-MM・slot='-'・assignee_id＝今の会員の担当〔空なら NULL＝担当なし〕・due_base＝その月の末日）。定義の `gen_through`＝今月の末日。その月に**生きた done**（undo されていない）があれば state=done（needs_confirm=0＝閉じる）・event は 'import' で元の by_id・at を写す。無ければ open ＝**前月に済にしなかった回がここで再び見える**（今回の欠点を直す本体）
- 写さないもの：audience='member' の行（数えて `import_skipped`・あれば日次点検に info）
- 古い窓口：印の後は `p_taskSave`・`p_taskDelete`・`p_taskDone` は 409 `TASK_MOVED`、`p_popup`・`p_flags`・`p_ownerList` のタスクの部分は **hubImportDone の後から**空（未払いの部分は今どおり）。pay.js の画面のタスクの欄は空になる（オーナーの端末の ?pay=1 だけが見ている）
- **戻すとき（改訂1・重2）**：印は消さない＝古い表へは戻らない（戻すと、hub で付けた済・新しく作った依頼が古い表に無く、前月の未済が再び見えなくなる＝守る③に反する）。スイッチを外すと **hold**：読み出しは全員そのまま・オーナーは書ける・トレーナーの書き込みと通知と回の作成は止まる。問題を直して owner／pilot／on に戻すと、止まっていた日の回も `gen_through` から作る。★本当に古い表へ戻す必要が出たら、それは別の設計（hub→shared_tasks の写し戻し）として起こす。この設計の戻し方は hold だけ
- ★本番の `shared_tasks` の件数は**未確認**（PAY_TRAINER が off＝トレーナーは使えず、オーナーが ?pay=1 で作った分だけ）。実装の前に作業依頼で件数だけ数える

---

## 9. 出し方（業務の1枚 段階1 の出し方どおり・それぞれ単独の PR）

| 段 | `TASK_HUB` | 何が起きるか | 進む条件 |
|---|---|---|---|
| 0 | 未設定（印なし＝closed） | 表だけある・誰にも出ない・見回りは何もしない（書かない・照会しない） | migration が本番に入った（`/quota/status?taskhub=1` が tables:ok）・W0 の実測 |
| 1 | owner | オーナーだけ。担当もオーナーだけ。オーナーが自分宛てに作り、即時・朝のまとめ・リンクが届くか2週間見る。既存のタスクの写しもここで走る | 2週間で failed 0、朝のまとめが毎日、写しの件数が一致 |
| 2 | pilot（`TASK_HUB_PILOT`＝1人の trainer_id） | オーナーと1人の間で双方向 | 1週間・オーナーの判断 |
| 3 | on | 全員 | 関門③の後 |
| 戻す | 行を消す（＝hold） | 読み出しは残る・通知と書き込みを止める | §8「戻すとき」 |

- ~~段1 の前に `hub_reach` だけを先に回す~~ → **関門② 中2 で取りやめ**：未設定（closed）では既存の動きを一切変えない＝見回りは何もしない。届くかの照会は段1（owner）から1日1回。W0 の「届く人数」は段1 の翌朝の `/quota/status?taskhub=1` の reach で読む
- 公式 LINE の月の通数：1人1日最大1通の朝のまとめ＋即時。6人×30日＝180＋即時（未計測・1日10件なら300）＝月 約500通の見込み。設計17 の記録では月の枠 5,000通のうち200通台（2026-10）。★いまの月の通数と枠は未確認（関門③で確かめる）

---

## 10. 作業の分解（依存つき）

| # | 作業 | 依存 | 完了条件 |
|---|---|---|---|
| W0 | 作業依頼で数える（§3-7 の表）：在籍トレーナー数（role 別）・LINE ID と calendar_id の空の数・`shared_tasks` の件数（audience 別・生きた done）・直近の LINE の月の通数・D1 の1日の書き込み。数から `HUB_LIMITS`（1日の書き込み・月の通数・1回の見回りの作成数）を決めて設計に書き足す | ― | 数が出る（本文・名前は出さない）・上限の値が式から決まる |
| W1 | 関門①（この設計＋MODEL.md）→ 直し | ― | 重0 |
| W2 | モック（ホームのシート・一覧・1件・作る・会員の詳細）をオーナーへ（app-ui H2） | W1 | オーナーの OK |
| W3 | 検査を先に書く（I-HUB1〜12・入口から通す・本物の SQLite に migration を流す） | W0・W1 | 実装が無いので落ちる |
| W4 | migration 0056・`lib/task-hub.js`（isClosed・transition・due の計算・文面）・`routes/task-hub.js`・perms.js・index.js の入口・見回り（scheduled に1行）・`/quota/status?taskhub=1` | W3 | 検査が通る・1行壊して落ちる |
| W5 | 写し（§8）と古い窓口の5つの SQL に印の確かめを足す（pay.js） | W4 | I-HUB9・印が無い間は今と同じ（pay.test.js の T-TASK 節が全部通る） |
| W6 | `liff/tasks.js`・index.html の差し込み（ホーム・一覧・詳細） | W2・W4 | 画面の検査（入口から） |
| W7 | GAS 日次点検の段「タスク」（`lbTaskHubDailyCheck`・版の印を上げる） | W4 | `gas-taskhub-check.test.js` |
| W8 | 関門② → 直し | W4〜W7 | 重0 |
| W9 | 反映：Worker（migration＋コード・TASK_HUB 未設定）／GAS（W7・**他の GAS の変更とまとめて1回**） | W8 | 版の印・tables:ok・hub_reach の人数 |
| W10 | 段1（owner）の PR → 2週間 → 関門③ → 段2・段3 | W9 | §9 |
| W11 | 記録：MODEL.md（§2-3 表の地図・§3 I-HUB・§6 呼ばれ方・§7 天井）・ROADMAP・memory.md・決定 | W4〜 | |

**オーナーにしか出来ない操作（まとめて）**：GAS の反映1回（W9・他とまとめる）／スイッチの PR のマージ3回（段1・2・3）／W2 のモックの OK。Worker の反映と migration は既存の GitHub Actions の流れ（PR のマージ）。

**効果の確かめ（CEO の backlog「確かめる」へ）**：段1 開始の2週間後と月末に、業務の1枚 §1 の測り方の5つの数字（期日を過ぎて済・後回し3回以上・担当なし・届かなかった通知・朝のまとめの欠け）をオーナーの一覧から読む。

---

## 11. オーナーの答え（決定0308・2026-12-21）

| # | 問い | 答え | 設計に入れた場所 |
|---|---|---|---|
| Q1 | 毎日・毎週の未済の回 | 次の回が来たら前の未済とまとめて1件。**お金・契約は束ねず1件ずつ** | §3-2 merged・§5-2 束ねる・止まっていた日の扱い |
| Q2 | 休日の判定 | シフトのカレンダーに出勤の予定が無い日。読めないときは延ばさない | §5-4・I-HUB6 |
| Q3 | LINE の文に本文を載せるか | **載せる**（CTO の推奨「載せない」と逆）。手当て：本文だけ・個別だけ・長さの上限 | §6-2・I-HUB7・F11 |

いまオーナーに聞くことは無い。

## 12. Codex 関門① で見てほしい点

**4周目に特に見てほしい点（改訂3 で足した仕組み）**
- N. 送信権を取る1文（§6-3 の2）の EXISTS：通知の種類ごとの条件（new・returned＝今の担当か any の未取得／withdrawn＝取り下げた回の担当／done＝依頼者）に漏れ・誤りが無いか。morning・pool_unclaimed を条件の外にしたこと（中身を送る瞬間に宛先で選ぶ＝itemsFor）でよいか
- O. 書く側で pending を skipped(changed) にする UPDATE と、同じ batch で足す新しい通知の順番
- P. 残る窓（sending の後〜push）を「担当替えの前に送られた通知と同じ扱い」と定義したことが十分か
- Q. hold 中のオーナーの t_save：最初の回だけ作り、2回目以後は hold が解けてから、で回が失われないか

**3周目に特に見てほしい点（改訂2 で足した仕組み）**
- I. importing（§8 の5・I-HUB11）：印と Done の間、古い読み出しは古い表・t_* は 503。どの瞬間も読める正本が1つで、どちらからもタスクが消えないか。Done を置く書き込みと古い読み出しの判定の順
- J. 自動で作る回に即時の通知を作らない（§5-2）：どの回も前日か当日の朝のまとめに必ず入るか（朝のまとめの対象と、作る範囲「翌日まで」の組み合わせ）
- K. hold 中の通知（I-HUB11）：skipped(mode) で書く・既にある pending を送る瞬間に skipped にする、で再開後に古い通知が出ないか
- L. 送る瞬間に宛先が今も担当・依頼者かを確かめる（§6-3 の3）：担当替え・取り下げの直後の送り直しで、他人宛ての本文が出ないか
- M. 本文の名前の判定（§7）：画面の判定と Worker の数えが同じ規則か・読み（かな）の照合で誤って塗る語が多すぎないか

**2周目に特に見てほしい点（改訂1 で足した仕組み）**
- A. §8 の印 `hubMoved` と古い窓口の5つの SQL の `NOT EXISTS`：D1 の書き込みが1本ずつ順に通ることに依って「取りこぼし0」と言っている。印の前後で古い窓口の batch（taskDone は確かめと INSERT を1文にしている）と写しの間に穴が無いか
- B. hold（§8 戻すとき・I-HUB11）：読み出しは出して通知・作成を止める。hold の間の期日超過・朝のまとめが無いことが「静かに止まる」にならないか（日次点検は hold を warn にするか）
- C. slot の固定（§3-2・§5-1 の表）：one・any・member_trainer を '-' 1つにしたことで、担当替え・退職・会員の担当替えのどの順でも回が1つのままか。each の退職者の回の閉じ方
- D. due_eff を1回だけ決める（§5-4）：前日 6:00〜当日 9:00 の再試行と、決める前の朝のまとめ（due_base で数える）の食い違い
- E. 送り直し（§6-3）：sending の10分超を pending に戻して同じ再送キーで送る。LINE の 409 を送れたと読むこと。retry_deadline 6時間
- F. 入口（§7-1）：hubMode が D1 の印を読むことで、入口の停止判定が D1 に依る（D1 が読めないと 503）。これでよいか
- G. 束ねる（§5-2・決定0308 Q1）：新しい回を作る batch で古い回を merged にする条件（rev と state の条件つき）と、人の操作（済・後回し）が同時に来たときに、束ねた数・状態・履歴が食い違わないか。止まっていた日を1つの回にまとめる作り方が「作ってすぐ束ねる」と同じ結果か
- H. 本文を載せる（§6-2・決定0308 Q3）：`itemsFor` と `hubText` の2段で、他人宛ての本文・会員名・内部の値が LINE に出る経路が他に無いか（any の個別送信・オーナーの集計・代替テキスト・送り直しの文面の作り直し）

**1周目に挙げた点**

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

### 関門① 1周目（2026-12-21・重3 中7 軽2・結論「重3件があり進めない」）
裏取りは origin/main `cf70ec6` のコードで行った。12件とも事実どおりで、却下は0。

| # | 重さ | 指摘（要旨） | 裏取り | 対処 |
|---|---|---|---|---|
| 1 | 重 | 入口で t_* がスイッチ・pilot の範囲・役割の鮮度を通らない | index.js:326-333 は `/^p_/` だけ停止判定・395 の鮮度の正規表現に t_ が無い・402-410 は許可表と PAY_TRAINER だけ。設計は「入口で…」と1行で書き、どこに何を足すか決めていなかった＝**事実** | §7-1 に足す場所と順を表で固定（停止→Origin→iat→鮮度→許可表→範囲→catch）。I-HUB12 と入口からの検査 H12 |
| 2 | 重 | on→off で閉じていない hub_occ が全員から消える | 旧窓口は `shared_tasks` しか読まない（pay.js:350-367）。設計は「off に戻せば古い窓口が動く」＝hub の回が見えなくなる＝**事実**。守る③と矛盾 | 印 `hubMoved` を消さない・以後の正本は hub。スイッチを外したら hold（読み出しは全員・オーナーは書ける・通知と作成は止める）。§0・§8・§9・I-HUB11 |
| 3 | 重 | 担当替え・退職・each の出入りで同じ回が二重化・担当なしにならない | 設計の slot＝作る時点の担当の trainer_id・UNIQUE(task_id, occ_key, slot)＝担当が変わると次の見回りが別 slot で同じ回をもう1つ作れる＝**事実**。each の退職者の扱いも無かった | slot を each だけ trainer_id・他は定数 '-' にし、作った後に変えない。担当は assignee_id を reassign の event でだけ変える。退職は読むたびに担当なし→オーナー。§3-2・§5-1 の表「担当が変わる・いなくなるとき」 |
| 4 | 中 | 同じ req_id の再送で UNIQUE 衝突→500 | index.js:450-458 は例外を全部 500。pay.js:423-424 は先に重複を読んで replay＝設計に書いていなかった＝**事実** | §3-3 に「先に読む→replay／batch の UNIQUE 失敗は捕まえて読み直す」を明記。500 にしない |
| 5 | 中 | 31日超止まると過去の回が作られず失われる | 設計の「最大31日・超えたら作らず gen_gap」＝作られない回が永久に残る＝**事実** | 定義ごとの `gen_through` から続きを作る（1回の上限を超えた分は次の見回り）＝失わない。遅れは `gen_lag` で日次点検。束ねるかは表示の話として Q1（作る数は変えない）。**決定0308 Q1 に揃えた**：束ねる定義（毎日・毎週・お金契約でない）は止まっていた日を1つの回にまとめて作り（「止まっていた n回分」）、束ねない定義（お金・契約・毎月）だけ1つずつ全部作る |
| 6 | 中 | readCalendar の必須引数・地平外・鮮度切れの分岐が未定義 | calread.js:143-165 で ruleVersion・flag1f・requiredCalendars・範囲が無ければ throw、172-213 で stale・horizon 等は usable:false（events なし）＝**事実** | §5-4 に渡し方（slots.js と同じ形・B1 は入れない）と2段の読み・horizonEnd での読み直し・usable:false は決めずに再試行→当日9時で unknown を明記。延長は1回だけ決めて `due_eff` に書く（読むたびの計算だと鮮度7分で期限切れの印が揺れる） |
| 7 | 中 | sending 10分超を lost にして再送しない方針と、設計111 の「同じ鍵で1回・409 は成功」が食い違う | session-summary.js:394-395 を確認＝**事実** | 設計111 の読み（同じ再送キー・409＝送れた）に揃え、sending 10分超は pending に戻して再送。lost の状態をやめた。§6-3・I-HUB7 |
| 8 | 中 | 「1時間以内に最大3回」が台帳・SQL に無い | 設計の表に列が無かった＝**事実** | `retry_deadline`（作成＋6時間）の列と送り直しの SQL の条件を固定。§3-4・§6-3 |
| 9 | 中 | 写しと旧窓口の書き込みの切り替えが原子的でない | 設計は「スイッチを入れたら旧窓口が 409」＝環境変数の切り替えの瞬間と写しの走査の間に旧窓口の書き込みが入りうる（pay.js:388-418・438-450）＝**事実** | 印を D1 に置き、旧窓口の5つの SQL が同じ文の中で印の無いことを確かめる。写しは印の後。§8 |
| 10 | 中 | D1・LINE の天井が仮定の件数 | 設計の6人・10本・1日100操作は仮定＝**事実** | §3-7 を「W0 で実測→式→上限の値」の手順に。上限を超えたら作成は次の見回りへ（失わない）・即時の通知は止めて朝だけ、どちらも日次点検 |
| 11 | 軽 | 文面関数に本文・会員名・ID を渡さないことを検査で固定 | LineBooking.js:1516-1522（既存の予約の通知は会員名入り）を確認＝**事実** | `hubText` は許可した鍵だけで組み立てる。検査は本文・名前・ID を入れた物を渡して、出た文に値が無いことを見る（I-HUB7・H7）。**決定0308 Q3（本文を載せる）で形を変えた**：渡さないものを「会員名・customer_id・内部の値・他人宛ての本文」に固定し、本文は宛先が担当か依頼者の回だけ・60字で切る（`itemsFor`＋`hubText`・I-HUB7 H7①〜⑤） |
| 12 | 軽 | canSeeCustomer をそのまま回の認可に使うと「元担当には回を見せ名前は出さない」と食い違う | perms.js:216-227 は会員の担当でなければ偽＝回そのものが見えなくなる＝**事実** | `canSeeTask` と `canSeeCustomerName` に分けた。§5-3・I-HUB10 |

### オーナーの答え（決定0308・2026-12-21）による改訂
- Q1：§3-2 に state `merged`・`merged_into`、§5-2 に束ね方。お金・契約と毎月・単発は束ねない（CHECK でも見張る）
- Q2：§5-4 の仮定を確定に直した（分岐は改訂1 のまま）
- Q3：§6-2 を「本文を載せる・本文だけ・個別だけ・60字」に書き直し、I-HUB7・F11・指摘11 の検査を合わせた。CTO の推奨（載せない）と逆の判断で、残るリスクは §6-2 の末尾に書いた

### 関門① 2周目（2026-12-21・重2 中3 軽1・結論「重2が残るので実装に進めない」）
裏取りは設計書の該当行で行った（2周目の指摘は全部この設計の書き漏れで、コードの事実の誤りではない）。6件とも事実どおり。5 だけ一部却下（金額の判定は入れない）。

| # | 重さ | 指摘（要旨） | 裏取り | 対処 |
|---|---|---|---|---|
| 1 | 重 | 印を置いた後・写しの前に止まると、古い窓口は空・t_* は hub だけ＝既存のタスクが消える | §8 の手順は「印→写し」、I-HUB11 の hubMode は印の有無だけ、§8「古い窓口：印の後は空」＝**事実** | 状態 **importing**（印あり・Done なし）を足した。importing の間、古い読み出しは古い表のタスクを返し（書けない）、t_* は 503。写しは次の見回りがやり直す。3案（同じ batch／合成して読む／importing）を比べ importing。§8 の5・I-HUB9・I-HUB11・日次点検 |
| 2 | 重 | 見回りが自動で作る回に「新しい依頼」の通知が作られない | 通知の台帳に足すのは「状態を変える batch の3文目」だけで、§5-2 の回の作成に無い＝**事実** | 人が作る `t_save` の batch で最初の回と「新しい依頼」の1通を作る。自動で作る2回目以後は即時を作らず朝のまとめ（今日・明日）に入れる（毎日の依頼で毎朝即時が来るのは F8 に反する）。§5-2・§6-1 |
| 3 | 中 | hold で通知・作成・朝のまとめが止まるのに日次点検の warn に無い＝静かに止まる | I-HUB8 の warn の条件と §6-5 の表に hold が無い＝**事実** | hold（日数つき）と importing 30分超を warn に。status に hubMode と入った時刻。I-HUB8・§6-5 |
| 4 | 中 | hold 中のオーナーの書き込みで作る通知の扱いが未定義＝再開後に古い通知が出る | I-HUB11 は「通知は送らない」だけで台帳の状態を決めていない＝**事実** | hold 中は台帳に skipped(mode) で書き pending を作らない。hold の前からある pending も送る瞬間に skipped(mode)。I-HUB11・§6-3 の3 |
| 5 | 中 | 本文に会員名・金額が書かれても機械的に止まらない | §6-2 は運用と関門③の数えだけ＝**事実** | 止めずに見せる：会員つきの依頼で、本文に選んだ会員の氏名・姓（・読み）が入っていれば、［送る］の1回目で名前を注意の色で塗り［このまま送る］に変える（説明文・ダイアログなし）。Worker は数えるだけ（name_in_body）。**一部却下：金額の判定は入れない**（お金・契約の依頼では額を書くのが業務の中身。決定0308 が載せないとしたのはシステムが計算した金額）。§7 |
| 6 | 軽 | 送り直しで文を作り直すので1回目と中身が変わり得る | §6-3 は送る瞬間に文を作り、台帳は文を持たない＝**事実** | 「変わってもよい」と明記（同じ再送キー＝届くのは1通だけ・最新の本文と担当替えを反映できる・文の写しを増やさない）。あわせて送る瞬間に宛先が今も担当・依頼者かを確かめ、違えば skipped(changed)。§6-3 の3 |

### 関門① 3周目（2026-12-21・重1 中3 軽1・結論「重1が残るので実装に進めない」・2周目の重2は対処済みと確認）
裏取りは設計書の該当行で行った。5件とも事実どおり、却下は0。

| # | 重さ | 指摘（要旨） | 裏取り | 対処 |
|---|---|---|---|---|
| 1 | 重 | 宛先の確かめと担当替えの間に競合の窓＝確かめた直後の担当替え・取り下げで旧担当へ本文が届く | §6-3 の3 は「確かめて違えば skipped」（読んでから送る2段）で、担当替えは別の書き込み＝**事実** | 提案の (a)(b) を両方採用。(a) 送信権を取る1文の UPDATE の条件に「宛先が今の担当・依頼者」を EXISTS で入れる（確かめと送信権の取得が1文）(b) 担当替え・取り下げ・claim の batch で、もう宛先でない人への pending を同じ batch で skipped(changed)。残る窓（送信権の取得〜push）は「担当替えの前に送られた通知と同じ扱い」と定義して明記（LINE に送信中を取り消す手段は無い・業務の上でも区別できない）。送り直しは同じ1文を通るので担当替えの後に旧担当へ再送されない。§6-3・I-HUB7 ⑦。別案（担当替えの batch で sending も止める）は、送信中の push を止められないので効かず不採用 |
| 2 | 中 | 通数の上限で即時を skipped(quota) にしても日次点検と停止の一覧に無い | I-HUB8 の warn・§6-5 に hub_line_cap が無い（§3-7 にだけ名前があった）＝**事実** | hub_line_cap・hub_write_cap を warn に。status に skipped の理由別の数。§6-5 に行を足した |
| 3 | 中 | hold 中の t_save が矛盾（作成・通知は止める／t_save は必ず回と pending を作る） | I-HUB11 と §5-2 の通知の決まりが両立しない＝**事実** | hold でもオーナーの依頼の最初の回は作る（消えないことを優先）・通知は skipped(mode)・2回目以後は hold が解けてから。§5-2 |
| 4 | 中 | 止まった日の毎日・毎週を1つに束ねる動きと、I-HUB3 の「40日分が全部できる」が食い違う | I-HUB3 の検査 H3c の文が決定0308 の前のまま＝**事実** | 動きは変えず（決定0308 が正）、I-HUB3 と H3c を「束ねる定義は今日の1回に『止まっていた n回分』・お金契約と毎月は全部作る」に直した |
| 5 | 軽 | 名前の判定の粒度が画面と Worker で揃っていない・かなの短い一致で広く塗れる | §7 は画面が「読みを持っていれば」、Worker は `kana` を使う＝粒度が違う＝**事実** | 規則を1つに固定（NFKC・空白をすべて除く・氏名全体と姓だけ・どちらも2字以上・名だけは照らさない・**読み（かな）は照らさない**）。画面と Worker を同じ表 H13 で検査（画面はソースから関数を取り出して流す）。提案の「かなは3字以上」ではなく、かなをやめた（画面が読みを持つか未確認で、持たないと粒度が揃わないため） |

### 関門① 4周目（2026-12-21・重0＝通過・中2 軽1・3周目の重1は対処済みと確認）
5周目は回さず、CEO が差分を読んで確かめる。3件とも事実どおり、却下は0。

| # | 重さ | 指摘（要旨） | 裏取り | 対処 |
|---|---|---|---|---|
| 1 | 中 | hold 中の t_save の範囲が未定義（新しい依頼を作る／既存を直すの区別なし） | §5-2 の hold の決まりは「依頼を作れる」だけで、定義を直す・終える操作の回・通知・gen_through を決めていない＝**事実** | 操作ごとの表に固定：新しい依頼＝最初の回を1つ作る・通知は skipped(mode)・gen_through は最初の回の日まで／定義を直す・終える＝回を作らない・通知なし・gen_through を変えない。回への操作は t_act（owner だけ・通知は skipped(mode)） |
| 2 | 中 | 月の上限の後も朝のまとめを送り続けると、朝のまとめで月の枠そのものを超えうる | §3-7 は上限で即時だけを止め、朝のまとめに上限が無い＝**事実** | 枠を2段に：即時は枠の70%まで（超えたら即時を止め `hub_line_cap`）・残り30%は朝のまとめ用。全体が枠に達したら朝のまとめも止める（オーナー宛ての1通だけ残す）`hub_line_cap_full` を warn・メール。30% で足りるかは W0 の実数で確かめる。§3-7・§6-5・I-HUB8 |
| 3 | 軽 | 先に空白を全部除くと姓の境目が消える | §7 の手順1 が空白を全部除いてから手順2 で「最初の空白より前」を取っていた＝姓が取れない＝**事実**（2周目からの書き違い） | 順番を「名前を NFKC→姓を切り出す→各々から空白を除く→本文も同じく」に直した。H13 の表に「姓だけ一致」「全角空白で区切った名前」「本文で姓と名の間に空白」を足した |

### 実装（2026-12-21・枝 claude/task-hub-s1）で設計から補った・変えたこと
- 通知の種類 `pool_unclaimed` は作らず、「全員宛ての未着手（期日の前日）」は朝のまとめの件数（各人と オーナー）に入れた（F10。通知の行を1種類減らす・1人1日1通の決まりに収まる）
- 上限は `wrangler.toml` の [vars] で入れる：`TASK_HUB_LINE_PER_MONTH`（既定 1000）・`TASK_HUB_GEN_PER_DAY`（既定 2000）。W0 は `/quota/status?taskhub=1&w0=1`（在籍トレーナー数〔role・LINE ID・calendar_id の有無別〕・shared_tasks の件数・生きた済・LINE の今月の通数と枠）。D1 の1日の書き込みは Worker の中から数えられないので Cloudflare の画面で読む
- 回を作る範囲（horizon）：毎日＝翌日まで・毎週＝7日後まで・毎月＝翌日の月の末日まで（月の回はその月の初めから見える＝写した既存の毎月のタスクと同じ見え方）
- 束ねは「期日が今日以前の open・doing の回」だけを対象にした（翌日の回を前もって作っても、今日の回が束ねられない）
- 依頼を作る画面の宛先の一覧は t_home の `people`（範囲の中の在籍の人の表示名）・お客様の検索は一覧が既に持っている見られる会員だけ（端末に保存しない）
- 下のタブは数字の画面（numbers.js）のタブの並びに「タスク」を足した。数字のタブが出ない端末（n_mine が通らない）ではタブは出ず、ホームのシートの［一覧を開く］・お客様の詳細から入る

### 関門② 1周目（2026-12-21・重1 中3・結論「重1があるので push 不可」）
裏取りは routes/task-hub.js の該当行で行った。

| # | 重さ | 指摘（要旨） | 裏取り | 対処 |
|---|---|---|---|---|
| 1 | 重 | transition() が先に履歴を INSERT し、後の UPDATE が競合で0行でも履歴だけが残る | 履歴の INSERT は既に `INSERT … SELECT … WHERE EXISTS (… rev = ? AND state = ?)` で UPDATE と同じ条件＝D1 の batch は1つのトランザクションで直列なので、条件が偽なら履歴も0行＝**指摘の「履歴だけが残る」は当たらない**（一部却下）。ただし裏取りの途中で**本物の穴**を見つけた：続く文（他の宛先の pending の消し込み＝extra）が条件なしで、負けた遷移でも消し込みだけ効いていた | extra の全部に `AND (SELECT last_event_id …) = <自分の event>` を足し、応答も「履歴1行かつ UPDATE 1行」のときだけ ok。検査：同じ rev から2つの遷移を流す（1つ目だけ効く・履歴は+1・負けた側の消し込みと通知は残らない）。履歴の条件を外す・extra の条件を外すの両方で落ちることを確かめた |
| 2 | 中 | TASK_HUB 未設定でも見回りが LINE の照会と hub_reach・hub_stat の書き込みを始める | runTaskHubCron は closed の判定より前に心拍と照会を走らせていた＝**事実**。設計 §9 の「段1 の前に照会だけ」とも食い違っていた（方針は「未設定では一切変えない」） | closed は何もしない（値が開いていれば印を置くだけ）。照会は owner・pilot・on で1日1回。検査：未設定の見回りで hub_reach・hub_stat が0・LINE への呼び出し0 |
| 3 | 中 | オーナーの朝のまとめに担当なしの全員宛ての本文が載る | 今のコードでは pool の回は `!isOwner` のときだけ picked に入るので、オーナーに他人の全員宛ては入らない＝**今は起きない**。ただし最後の concat が picked の全員宛てを宛先を見ずに足していて、1行の変更で漏れる形だった | 全員宛ての本文はトレーナーの担当の候補にだけ（`poolMine`＝オーナーは空・自分の依頼は itemsFor 側）。検査：朝のまとめの中身（morningDigest）でオーナーの本文の候補に全員宛てが無く件数だけ・t2 には載る。2つの条件を外すと落ちる |
| 4 | 中 | 全体の枠に達しても morning:owner だけ送る | 改訂4 の意図（止まったことを本人が知る1通）＝**却下**（動きは変えない） | 設計 §3-7・MODEL §3 I-HUB7・§7 に「上限の後もオーナー宛て1日1通・天井は C＋31 通」と数で明記 |

### 直し1（2026-12-22・枝 claude/task-hub-fix1・オーナーの実機〔Android・LIFF〕の指摘2点）
**指摘1：宛先で特定のトレーナーを1人選べない（本番 TASK_HUB=owner）。** 原因：t_home の `people` を `inScope` で絞っていた → owner モードではオーナーだけ → 画面が自分を除くと空 → ［トレーナー全員］だけ。t_save も owner モードではオーナー宛て以外を 400 ASSIGNEE_MODE で断っていた。
CEO の決定（2026-12-22）と実装：
- 宛先の候補（t_home・t_get の people）は**範囲で絞らず在籍の全員**（`peopleOf`）。画面は自分を除き、オーナーを先頭に。トレーナーの既定はオーナー（モック）・オーナーの既定は誰も選ばない（宛先なしの［送る］は送らず宛先の題を注意の色に・文は足さない）
- t_save（one・any・each）・担当替え・定義の担当の直しは在籍なら通す（ASSIGNEE_MODE を外した・`scopeTrainers` → `activeTrainers`・くり返しの回の each も同じ）。**依頼は作って残す**
- 範囲の外の人への LINE は送る瞬間に `sendOne` が `skipped(scope)`（理由を mode から分けた）。CLAIM_SQL・文の組み立て（hubText／itemsFor）より前で止まる＝本文は LINE に出ない。skipped は最終（範囲が広がっても送り直さない）。朝のまとめは今どおり範囲の中の人だけ
- 範囲が広がる（pilot・on）と、canSeeTask（担当・全員宛ての候補）で本人の画面に出る
- 状態の口は前日の state×reason に `skipped/scope` が出る。GAS の日次点検の段「タスク」に「範囲の外の人宛てで送らなかった n件」を足した（**GAS の反映が要る**・LB_HEALTH_BUILD 2026-12-22a。反映までは状態の口だけで見える）
- 範囲の外の人を選んだときの断り書きは出さない（app-ui E1）
- 検査：task-hub.test.js H11b（owner で t1 宛て・全員宛て・全員それぞれを作れる／通知5行が skipped(scope)／送信0通／状態の口の数／pilot で本人の一覧に出る／名簿の外への担当替え）・gas-taskhub-check.test.js G2-11・liff-tasks.test.js（直し1）。people の絞りを戻す・ASSIGNEE_MODE を戻す・全員宛ての宛先を範囲で絞る・理由を mode に戻す、のそれぞれで落ちることを確かめた

**指摘2：部品の寸法・見た目（手引き app-ui §2-2・§3 とモック）。** 直したもの：お金・契約を［オフ］の丸ボタン → モックのスイッチ（見た目 50×30・押せる 44）／「?」を題のすぐ右の 20px の丸（押せる 44・負の余白で間を 6px）／ボタンの列が4つ並ぶと字がはみ出す（min-width:0）→ 収まらなければ折り返す（C2）／失敗の知らせが3秒で消えていた → 消さず押すと消える（F3）／10秒の「時間がかかっています」に［もう一度］（F2）／文字を打つ間は下のタブを隠す（B3）。
画面右の浮いた丸（灰色の D の形）は**この画面の部品ではない**：LIFF の全ファイル（index.html・tasks.js・numbers.js・karte.js・pay.js・trial.js）に右寄せの浮いた要素は無く、タスクの画面（z-index 58）より上に重なる自前の要素も無い。枠が画面の右端で切れている形は Android の他のアプリの浮いたボタン（画面の上に重ねて表示）と見られる（実機で他のアプリの上にも出るかで確かめる・未確認）

### 直し1 の関門②（2026-12-22・重0 中1 軽1・範囲の外の本文が LINE に出る経路なし・XSS なし・既存の処理の変更なしと確認）
| # | 重さ | 指摘（要旨） | 対処 |
|---|---|---|---|
| 1 | 中 | 回の作成（generate）の上限 budget を回の数で数えていて、each の実際の行数（回×在籍のトレーナー数）が GEN_PER_DAY・GEN_PER_RUN を超えうる（直し1 で each が範囲でなく在籍の全員になり人数が増えた） | 1回分の行数（slots の数）で割って、残りの予算に入る回の数だけ作る。1回分も入らなければ作らずに止め、write_cap に数えて次の見回りへ（日次点検の上限の warn に乗る）。検査：在籍42人の毎日の全員それぞれで、残り30行では作らない・write_cap が増える・予算が戻れば次の見回りで作る。割る式を回の数に戻すと落ちる |
| 2 | 軽 | 「?」の負の余白（-12px）で押せる範囲が題名に食い込む | 題名との間を 0 にし、押せる 44px は題名の直後から右へ（負の余白は上下だけ）・丸は左に 6px 空けて置く（tasks.js 2026-12-22b） |
