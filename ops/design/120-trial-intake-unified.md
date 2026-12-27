# 設計120 体験の受付の統合（LP・HPB・紹介・枠を作る・カレンダーへの直接入力を trial_log の1行へ）

> **関門①通過（2026-12-24・5周）**。条件だった「秘密の鍵の異常の key 名を trial_key_secret_bad に統一（trial_key_secret_unreadable は廃止）」は反映済み。
> 2026-12-24 初版（CTO）→ 同日 改訂2（関門① 高4・中4 を反映・§改訂2）→ 同日 改訂3（関門① 2周目と CEO 裁定・§改訂3）→ 同日 改訂4（関門① 3周目と CEO 裁定・§改訂4）→ 同日 改訂5（関門① 4周目と CEO 裁定・§改訂5）。決定0314（会社 repo `00_board/decisions/0314-pt-trial-intake-unified-2026-12-24.md`）とその日の追加指示（HPB の昔の手入力の分も遡る）を受けた設計。**実装はまだしない**。関門①の前。
> 基準：main 0075523（#164 まで）。行番号はこの版の値。会社 repo の行番号は 2026-12-24 の作業ツリー（hpb-mail-to-calendar・billing）。
> 運用の1枚：会社 repo `30_projects/personal-training/ops/trial-intake-unified.md`（COO・G1〜G10・W1〜W8・U1〜U11）。本書はその W1〜W8 の技術の設計。
> 前提の設計：設計90（体験の記録・段1〜3 は実装済み・段4＝HPB はここで設計する）、設計105（予約の正本を D1 へ・S3 の GAS 反映 1/6・切り替え 1/12〜13・S4 は2月）。
> 顧客の氏名・電話・ID は書かない。例の値は架空。

---

## 0. 目的（1行）と倒れる向き
- 目的：**体験は経路を問わず trial_log に入り、体験1回＝有効な行1つ（取り消しの行は別に持つ・時間変更の候補は件数だけ＝改訂3）で、過去の分も自動で入り、結果は人が入れ、お客様への返答の手段は行ごとに持って1か所から出す**。D1 へ移しても行の形と鍵が変わらない。
- 倒れる向き：**判定できない行は書かずに数える**（照合が一意でない・材料が足りない・形が違う）。書いた行の結果は自動で埋めない（遡りの分）。返答は「送った／送らない理由／失敗」のどれかに必ず数える。

## 1. 事実（実物で確かめた・推測はしない）

| # | 事実 | 根拠 |
|---|---|---|
| F1 | trial_log の列に `hpb_id`・`basis` は既にある。経路を表す列は `route`（invite/admin/web/hpb/sweep＝作った処理）だけ。メールアドレス・返答の手段の列は無い | LineBooking.js 14352〜14356 `LB_TRIAL.LOG_HEAD` |
| F2 | 書く入口は `_lbTrialRowPut` だけ。**fields に basis があると書かない**（段1〜3 は常に none） | LineBooking.js 14575〜14593 |
| F3 | 見回り `_lbTrialReconcile` は B1 の過去7日〜先60日だけを読む。題が `HPB体験` を含むものは数えて飛ばす。題の読み `_lbTrialParseTitle` は `[RESERVED]` で始まり種別が `体験`/`カウンセリング` に完全一致する題だけ。`since` より前に始まる予定は作らない | LineBooking.js 15215〜15259 |
| F4 | 予定が見つからない行を cancelled にするのは「体験の前・招待でない・結果が空」だけ | LineBooking.js 15248〜15256 |
| F5 | 結果の一覧は日付の下限なし・オーナーは全員の行。担当の行は担当だけ | LineBooking.js 15408・15414〜15429 |
| F6 | 「来なかった」を入れると、その月が OPEN なら B1 の予定を消す。d1 の間は消す前に Worker で release（route admin）か trial_noshow | LineBooking.js 15487〜15505 |
| F7 | 結果の知らせ r1 は開始が過去7日以内の行だけ。作業の宛先は行の trainer_id（空でも作業を置く） | LineBooking.js 15287〜15290・15318〜15322 |
| F8 | LP の B1 の予定の説明欄は `担当：…\nTEL：…\nEmail：…`（d1 では予約 ID の印も）。台帳（Reservation シート `reservations`）は15列（予約日時・お客様名・メール・電話・担当・トレーナーID・備考・utm 3つ・記録日時・広告CR・診断ID・gclid・参照元）で、**予定 ID の列は無い** | コード.js 752〜753・861〜903 |
| F9 | LP の前日メール `sendReminderMails`（毎日9時）は **Reservation シートだけ**を読む。取り消し（予定が消えた）を知らない＝取り消した方にも送る。宛先の氏名とメールを Logger に出す。送れなかった回を記録しない（全体が1つの try） | コード.js 1099〜1190・1264 |
| F10 | 予約の GAS の権限は calendar・gmail.send・spreadsheets・external_request・scriptapp。**Gmail を読む権限は無い**。Web アプリは ANYONE_ANONYMOUS | gas/appsscript.json |
| F11 | Gmail を読む GAS は会社 repo の `hpb-mail-to-calendar` だけ（gmail.readonly・calendar.events・script.scriptapp）。CalendarApp を使わず Calendar の拡張サービスで calendar.events に絞っている。書く先は B1＋トレーナー3名の固定の ID | hpb-mail-to-calendar/gas/appsscript.json・sync.js 1〜8・43〜55 |
| F12 | HPB の同期は `newer_than:14d`・50スレッドまで。同じ予約番号は受け取りが新しいものだけを最終状態にする。過去の予約は作らない（`HPB_SKIP_PAST_CREATE`）。取り消しは同じ予約番号の予定を全部消す（`[消化]` の予定だけ残す） | sync.js 32〜40・95〜158・270〜291 |
| F13 | HPB の予定：B1 の題 `[RESERVED] <HPB体験|通常>_<担当姓|未定>_<氏名>様`・説明欄の1行目 `予約番号: <番号>`・`クーポン:`・`HPB予約メール連携` の印・拡張プロパティ `hpbReservationId`（private と shared） | sync.js 541〜597 |
| F14 | メールの解析 `parseHpbMail` は純粋関数（Gmail・カレンダーに触れない）。返す欄は kind・予約番号・氏名・かな・開始・所要・終わり・指名・クーポン・金額。**電話の欄は無い**（メールの形の表にも無い） | parser.js 1〜80・hpb-mail-to-calendar/memory.md 78〜95 |
| F15 | billing の `_parseEventTitle` は `[消化]`・`【振替】` の印と `[RESERVED]`（無ければ `[MIGRATED]`）を外し、`_` で3つ以上に分けて先頭を種別にする。`HPB体験` は印や `[RESERVED]` の有無に関係なく種別 `HPB体験`（店舗売上 ¥3,300・体験報酬）。`体験` は `[RESERVED]` か消化なら `[RESERVED]体験` | billing.gs 174〜198・27・578〜582 |
| F16 | HPB の自動同期の本番 ON は 2026-09-12。9/12〜16 は旧形式 `[HPB予約] …`（移行済み・`findLegacyHpbEvents` で残骸0を確かめる関数あり）。**それより前は人が手でカレンダーに入れ、取り消しは手で消していた**（オーナー・12/24） | hpb-mail-to-calendar/memory.md 184〜・sync.js 619〜633・コーディネーター経由のオーナーの説明 |
| F17 | D1 `trial_log`（0049）は route・basis・attended・outcome・outcome_by・link_state に CHECK。氏名・電話・LINE ID・hpb_id の列を持たない。列の形は `trialSchemaOk` が受け口・数値タブ・日次点検で突き合わせる | worker/migrations/0049_trial_log.sql・worker/src/lib/trial-schema.js |
| F18 | D1 `bookings.kind` は normal/trial/transfer/admin_hold/block/external。`b1_event_id` の列と索引（0059）がある。LP の体験は S3 後 kind=trial、枠を作るは kind=admin_hold、HPB とカレンダーに直接書いた予定は入らない | 0041_booking_truth.sql 31・40・設計105 §3-3・改訂5 V-2・COO の1枚の U11 の回答 |
| F19 | トリガーは普段18本・上限20本（19本で日次点検が鳴る） | 設計118「比べた手段」 |
| F20 | 日次点検は毎日7時、前日メールは9時、lbNudgeDaily は10時 | LineBooking.js 5867・コード.js 1264・Nudge.js 1618 |

## 2. 比べた手段（最小で足りるか）

### 2-1. 経路の列をどう持つか
| 案 | 中身 | 判断 |
|---|---|---|
| A | `route` に lp・referral などの値を足して兼ねる | ×：route は「どの処理が作ったか」で、見回りや遡りが作った行の経路（HPB か LP か）を表せない。D1 の CHECK を作り直す必要もある |
| **B（採る）** | **新しい列 `channel`（お客様がどこから来たか）を足し、route は今のまま** | ○：D1 は `ALTER TABLE … ADD COLUMN` で足りる（表を作り直さない）。route の CHECK を変えない |
| C | source（utm）から都度読み替える | ×：見回りの行は source=unknown（I-TRI6）。読み替えは集計のたびに推測になる |

### 2-2. 遡った行の印
- `route` に `backfill` を足すと D1 の CHECK（0049）を作り直すことになる。**遡りで作る行は route=`sweep`（作る処理を通らず後から見つけた＝今の意味のまま）とし、印の列 `backfill_run`（取り込みの回の ID）で見分ける**。メールから作る HPB の行だけ route=`hpb`。

### 2-3. HPB の受け取りの履歴（決定0256）とメールからの組み立て直しの置き場所（★権限）
材料のメールを読めるのは `hpb-mail-to-calendar` だけ（F10・F11）。予約の GAS に gmail.readonly を足す案は、匿名で叩ける Web アプリの GAS にメールを読む力を足すことになるので採らない。残りは「hpb-mail-to-calendar が読んだ結果を、予約の GAS が読める場所に、名前を除いて置く」の置き場所の比較：

| 案 | hpb-mail-to-calendar に足す権限 | オーナーの操作 | 戻せるか | 気になる点 |
|---|---|---|---|---|
| P1 受け取りの履歴を**専用のカレンダー**に置く（1件＝0分の予定・題は `rcpt`・説明欄に鍵と値・拡張プロパティに鍵） | **HPB の GAS の OAuth の範囲は増えない**（calendar.events のまま。書く先の固定の ID に1つ足すだけ）。予約の GAS 側はそのカレンダーを**閲覧のみ**で共有される | 専用カレンダーを1つ作る・予約の GAS のアカウントに閲覧のみで共有（1回） | ○（カレンダーを消すだけ） | カレンダーを表として使う＝1件ずつ読む。件数は月数十件の見込み（未確認）なので足りる。空き枠・billing・salonboard-sync が読むカレンダーの一覧に入れない（固定の ID なので入らないが、検査で確かめる） |
| P2 受け取りの履歴のシートに**コンテナ紐付き**で置き、`spreadsheets.currentonly` | currentonly（紐付いた1枚だけ） | 新しいスクリプトの作り直し・トリガーの張り直し・再承認 | △ | 今のスクリプトを移す手間と、移す間の HPB の同期の止まり |
| P3 単独のスプレッドシート＋`spreadsheets`（決定0256 で承認済みの形） | spreadsheets（アカウントの全部のシート） | 再承認1回・シートを作る1回 | ○ | 権限が最も広い。メールを読める GAS が全部のシートを書ける |

- **CEO 裁定（改訂2）：P1 を採る**。言えるのは「HPB の GAS の OAuth の範囲を増やさない。予約の GAS への共有は閲覧のみ」まで（予約の GAS は今も calendar の全権を持つので、予約の GAS 側の力は変わらない）。共有の設定（ACL）が閲覧のみかの確かめ方は §14 U-9。§10 の敵対的レビューは CEO が改訂2 を見て行う。CTO は hpb-mail-to-calendar を実装しない。
- **変更の範囲（どの案でも同じ部分）**：`hpb-mail-to-calendar/gas/sync.js` の `applyToCalendar`（236〜）の各予約の先頭で履歴を1件書く（鍵＝予約番号｜create/cancel・同じ鍵は書かない）・`HPB_SYNC_VERSION` を上げる・遡りの読み取りの関数を1つ足す（§5-4）。parser.js は変えない（流用するだけ）。
- **P1 のときの追加**：書く先の一覧に専用カレンダーの ID を1つ（定数1つ）。appsscript.json は変えない＝再承認なし。書く関数は固定の ID の予定だけを insert（消さない・更新しない）。
- **P3 のときの追加**：appsscript.json の oauthScopes に `https://www.googleapis.com/auth/spreadsheets` を1行・シートの ID を定数1つ。再承認1回。
- 履歴に書く欄（どの案でも）：予約番号・種類（create/cancel）・種別（HPB体験/通常）・basis（coupon/amount_only/none）・開始・終わり・担当姓（指名なしは空）・受け取った時刻・同期の版・取り込みの回（遡りのときだけ）（改訂3 で cust_tag は削った）。**氏名・かな・金額は書かない**。

### 2-4. 遡りをどこで走らせるか
| 案 | 判断 |
|---|---|
| 新しい時間のトリガー | ×：普段18本・上限20本（F19）。1本足すと日次点検が鳴る |
| 作業依頼で人が何十回も押す | ×：オーナーを運び役にする |
| **既存の見回り `lbTrialSweepTick`（warmupCache の末尾）に相乗り（採る）** | ○：遡りが「走っている」状態のときだけ、1回あたり45秒の予算で続きをやる。前の段が長引いた回は入らない（`SWEEP_ENTER_MS` と同じ考え方）。終われば何もしない |

## 3. 表の形（trial_log の列の追加・hpb_receipts）

### 3-1. trial_log に足す列（末尾だけ・`LOG_LATE` に足す＝今のシートは最初に書くときに見出しを足す仕組みのまま）
| 列 | 値 | D1 へ | 書くのは |
|---|---|---|---|
| `channel` | `lp`／`hpb`／`referral`／`manual`／`calendar`／`unknown` | 送る | 作る処理（固定の対応）・見回り・遡り（§4-2 の規則） |
| `reply_via` | `mail`／`line`／`hpb`／`none` | 送る | 作る処理（§7 の既定の表）・人は変えない |
| `email` | LP のメールアドレス（LP だけ） | **送らない** | Web の作る処理・遡り（LP の説明欄か台帳の一意の照合） |
| `backfill_run` | 遡りの回の ID（`BF` + 日時）。遡り以外の行は空 | 送る | 遡り |
| `bf_state` | 空（遡りでない）／`owner`（オーナーが先に見る）／`trainer`（担当へ回した）／`unknown`（担当も分からない）／`done`（入れた） | 送る | 遡り・結果の入力 |
| `bf_flag` | 遡りで気づいた点の短い記号（`moved`・`mail_only`・`cancel_mail_event_left`・`hpb_manual`）。複数はカンマ区切り | **送らない** | 遡り |
| `src_ref` | 台帳（Reservation シート）の行の ID（`予約ID` 列の値）。LP の行だけ | **送らない** | Web の作る処理・遡り（改訂2 高1） |
| `cancel_kind` | 空／`cancel`（取り消し）／`maybe_changed`（取り消し・変更の可能性あり＝同じ担当・同じ種別の新しい予約が30分以内に来た。**結び付けはしない**） | 送る | HPB の取り込み・遡り（改訂3 R3-2） |

- D1：migration（次の空き番号・0059 の次）で `ALTER TABLE trial_log ADD COLUMN` を5つ（channel・reply_via・backfill_run・bf_state・cancel_kind。cancel_kind は `IN ('', 'cancel','maybe_changed')`）。CHECK は `channel IN ('', 'lp','hpb','referral','manual','calendar','unknown')`・`reply_via IN ('', 'mail','line','hpb','none')`・`bf_state IN ('', 'owner','trainer','unknown','done')`。既定値は ''。**ADD COLUMN に CHECK を付けて D1 で通るかは未確認**（本物の SQLite で migration を流す検査で確かめる。通らなければ CHECK を外し、受け口の許可リストで同じことを守る）。
- `trialSchemaOk`・`TRIAL_D1_COLS`（Worker）と `LB_TRIAL.D1_COLS`（GAS）に同じ4列を足す。**反映の順は migration → Worker → GAS**（Worker が先に新しい形を待つと 503 で写しが止まる・GAS が先だと余分な欄で 400＝I-TRI7。どちらも害は無いが止まる。設計105 改訂5 中2 と同じ順の約束）。

### 3-2. 鍵（trial_id）
| 行の出所 | trial_id | 理由 |
|---|---|---|
| B1 の予定がある（全経路・今まで通り） | B1 の予定 ID | I-TRI1 のまま |
| HPB：予定が一度もできない・消えた（メールの予約と取り消しの組・§5-4） | `H` + HMAC-SHA256(秘密の鍵, 予約番号) の先頭40桁（改訂2 高3） | 予約番号を D1 へ出さない（F17・設計90 (c)）。同じ予約番号から毎回同じ鍵。**探すときは先に hpb_id（シートの列）で探す**＝鍵が変わっても二重にならない |
| LP：予定が消えた（台帳の行だけ・§5-3） | `S` + HMAC-SHA256(秘密の鍵, 台帳の行の ID) の先頭40桁（改訂2 高1・高3） | 台帳の行の ID は Reservation シートに新しく足す列 `予約ID`（16列目）。既存の行には遡りの最初に1回だけ乱数の ID を書き込む（§改訂2 R-1）。電話・日時を鍵に使わない。**探すときは先に `src_ref`（シートの列＝台帳の行の ID）で探す** |

- 予定 ID は英数と `@google.com` 等の形で、`H`/`S` + 40桁の16進とは重ならない（検査で予定 ID の形と鍵の形を分けて確かめる）。
- 秘密の鍵は Script Property `LB_TRIAL_KEY_SECRET`（GAS の中だけ・D1・Worker・ログ・作業依頼の結果に出さない）。作るのはオーナーの操作（エディタで `lbTrialKeySecretInit()` を1回＝無いときだけ乱数で作る・値を表示しない）。無ければ遡りは書かずに `no_secret` で止まる。**変えない**（変えると鍵が変わる。二重にならないのは hpb_id・src_ref で先に探すため）。

### 3-3. hpb_receipts（受け取りの履歴・§2-3 の置き場所に置く）
- 鍵＝`予約番号|create` か `予約番号|cancel`。同じ鍵は書かない（2回目は数える）。**カレンダーに書く前に書く**（設計90 §3-3 案1 のとおり。予約と取り消しが同じ15分に来て予定が一度も作られない場合を拾うため）。
- 予約の GAS は読むだけ。読みの関数は1つ（`_lbHpbReceiptsRead(fromMs, toMs)`）で、P1 と P3 で中身だけ替える。

## 4. 経路ごとの作り（前向き＝これから入る体験）

### 4-1. 対応の表（作る処理 → route・channel・reply_via の既定）
| 経路 | 作る処理 | route | channel | reply_via の既定 |
|---|---|---|---|---|
| LP（モニター含む） | `_lbTrialOnWeb`（14622） | web | lp | `LB_TRIAL_REPLY_LP`（既定 `mail`）。line のときは line_user_id が無ければ mail、メールも無ければ none（§7-2） |
| 紹介（招待） | `trialInviteConfirm` | invite | referral | line（友だちでなければ今の `confirmNoLine` のまま・reply_via は line のまま、送れなかったことは trial_notices の dead で見える） |
| 枠を作る | `_lbTrialOnAdmin`（14604） | admin | manual | none（連絡先を持たない＝担当が直接） |
| HPB | 見回り（§4-3） | hpb | hpb | hpb（自社から送らない） |
| カレンダーへの直接入力 | 見回り | sweep | §4-2 の規則（読めなければ calendar） | none |

- **channel は作る処理の固定の対応で決め、utm から推測しない**。招待で `tr_` の LP（Web で紹介 URL から来た）は channel=lp・referrer_id あり（紹介の数は referrer_id で数える＝I-TRI5 のまま）。ここは COO に確かめる（§14 Q-C1）。

### 4-2. 見回り・遡りが予定から channel を決める規則（1つの関数 `_lbTrialChannelOf(title, desc, tags)`）
上から順に、最初に当たったもの。
1. 説明欄に `HPB予約メール連携` か `予約番号: ` の行があり、題の種別が `HPB体験` → `hpb`（自動同期の予定）
2. 題の種別が `HPB体験`（billing の読みで、F15）で 1 に当たらない → `hpb`・bf_flag `hpb_manual`（9/12 より前の手入力・§5-2）
3. 説明欄に `channel：trial_invite`／`channel：invite_hold` → `referral`
4. 説明欄に `channel：admin_hold` か、題の末尾が `_line` → `manual`
5. 説明欄に `TEL：` と `Email：` の両方の行 → `lp`（F8 の形）
6. 題が体験の形で上のどれでもない → `calendar`
7. 読めない → `unknown`（数える）

### 4-3. HPB を trial_log へ（設計90 段4 の延長・W1・W2）
- **見分け方**：B1 の予定の題の種別が `HPB体験`、説明欄に `HPB予約メール連携` と `予約番号: <番号>` の行。**予約番号は説明欄の1行目から読む**（拡張プロパティ `hpbReservationId` は書いた直後に読めないことがある＝sync.js 562〜565。説明欄は書いた時点で読める）。説明欄の行が人の手直しで消えていたら拡張プロパティ（`getTag`）で読む。どちらも無ければ「番号待ち」として数え、60分を過ぎたら hpb_id 空のまま channel=hpb・bf_flag なしで行を作る（設計90 の tag 待ちを短くした形）。
- **予約番号で一意**：行を作る前に `_lbTrialFind(t, 'hpb_id', 番号)`。在れば作らず `hpbDup` を数える（同じ番号の予定が2つ＝同期が既に「[重複]」で失敗にしている形・sync.js 307〜312）。
- **basis**：説明欄の `クーポン:` の行が `LB_TRIAL_HPB_COUPONS`（既定 `['カウンセリング']`＝sync.js `HPB_COUPON_TYPE_RULES` の写し・2つが同じかの検査を置く）に当たれば coupon、当たらなければ amount_only。**basis を書けるのは新しい入口 `_lbTrialRowPutHpb(t, fields, basis)` だけ**（`_lbTrialRowPut` は今のまま basis を断る＝I-TRI21 を「HPB の入口だけ例外」に改める）。題が `通常` の HPB は行を作らない（数える：`hpbNormal`）。
- **取り消し**：hpb_receipts に `cancel` がある予約番号の行は、予定の有無と時刻に関係なく attended=cancelled（結果の入力が済んでいる行は変えず `hpbCancelAfterResult` を数える）。行が無ければ `H`+指紋の鍵で cancelled の行を作る（予定が一度もできなかった分）。`[消化]` の印の予定が残っている取り消しは cancelled にせず bf_flag `cancel_mail_event_left` を付けて数える（人が確かめる）。
- **指名なし**：題の担当が `未定` → trainer_id 空。**結果の依頼はオーナーへ**（決定0314-4）：
  - 結果の一覧：trainer_id 空の行はオーナーにだけ出る（`_lbTrialMayResult` の今の判定のまま・F5）。
  - 知らせ：`lbTrialNoticeStage` で trainer_id が空の作業はオーナーへ送る（今は空のまま作業を置く＝F7。宛先を解決する箇所で空ならオーナー）。
  - 後で担当が決まり、人が題の担当を書き換えたら、見回りの「直す」（15250〜15251）が trainer_id を入れる＝今のまま。
- **来なかった**：HPB の行は B1 の予定を消さない・D1 の取り消しを呼ばない（設計90 §3-3 のとおり。billing が HPB体験 を売上に数えるため）。`noshow_kept` に `HPB|月` を書き、今の「調整が要る」の数に入れる。
- **見回りの除外を外す**：15239 の `HPB体験` を数えて飛ばす行を、スイッチ `LB_TRIAL_HPB`（既定 off）が on のときだけ HPB の入口へ回す。off の間は今のまま。
- **D1（S3 の後）**：HPB の予定は bookings に入らない（F18）。trial_log は bookings と b1_event_id で結べない行として残る（kind の対応表 §8 で「対応なし」と書く）。

### 4-4. カレンダーへの直接入力の題を広げる（W6）
- `_lbTrialParseTitle` を billing の `_parseEventTitle` と同じ読み（F15：`[消化]`・`【振替】`・`[RESERVED]`・`[MIGRATED]` を外し `_` で3つ以上）にした `_lbTrialParseTitleWide` を足し、種別が `体験`・`[RESERVED]体験`・`HPB体験`・`カウンセリング` の予定を拾う。**今の見回りの窓（過去7日〜先60日）では、`LB_TRIAL_WIDE`（既定 off）が on のときだけ広い読みを使う**。遡りは常に広い読み。
- billing の読みとの一致は `billing-compat` と同じ形の検査（billing.gs の実物の関数を読み込んで同じ題を両方に通す）で固定する。

## 5. 遡りの統合（自動・W5）

### 5-1. 範囲と順番
- **範囲（改訂3 R3-5・改訂5 R5-3）**：材料に残る最も古い分 〜 予定の開始が **`LB_TRIAL_BF_UNTIL` の時刻より前（厳密に・日に丸めない）かつ 今 − 7日より前**。設定が空なら遡りは止まる。以下は旧い文：〜「今 − 7日」（見回りの窓の手前）。窓の中は今の見回りが作るので重ならず、**遡った行で結果の知らせ（r1＝過去7日だけ・F7）が鳴ることも無い**。
- **最も古い日**：§5-6 の読み取りで確かめてから `LB_TRIAL_BF_FROM`（月）に入れる。推測で決めない（決定0314-1「取れる限り全部」）。
- **3つの段を順に**（同じ回の中で前の段が終わってから次へ）：
  1. `cal`：B1 の予定を月ごとに読む（§5-2）
  2. `sheet`：Reservation シートの行を読む（§5-3）
  3. `mail`：hpb_receipts（遡りの分を含む）を読む（§5-4）
- 書くのは全部 `_lbTrialRowPut`／`_lbTrialRowPutHpb` を通す（I-TRI1・I-TRI11）。**ロックは20行ごとに取り直す**（予約と同じロック＝長く持つと予約が BUSY になる）。カレンダー・シートの読みはロックの外。

### 5-2. 段 cal：B1 の予定から
- 月ごとに `getEvents(月初, 翌月初)`。`[TEST]` の題は飛ばす。題を `_lbTrialParseTitleWide` で読み、体験の種別だけ。
- 予定 ID の行が既に在れば**空の欄だけ埋める**（channel・email・source が unknown のときの source/medium/campaign）。attended・outcome・trainer_id など人や今の処理が書く欄は触らない。
- 無ければ行を作る：route=sweep・channel（§4-2）・trainer_id（題の担当姓、`未定` は空）・backfill_run・bf_state=`owner`。
- HPB の予定は §4-3 と同じ（予約番号・basis・一意）。
- **9/12 より前の手入力の HPB（オーナーの追加指示）**：題の種別が `HPB体験`（billing の読みで HPB体験 と判定されていた題）で、説明欄に印が無いもの → channel=hpb・bf_flag `hpb_manual`。basis は none（クーポンが読めない）とし、説明欄に `予約番号` の文字があれば番号を hpb_id に入れる（手で貼っていた場合）。**手入力の題の実物の形は未確認**（§5-6 で形と件数だけ出してから規則を確定する）。`体験_…` のように HPB と書かれていない手入力の HPB は見分けられない＝channel=calendar のまま（メールの段で予約番号と組めたら hpb に直す・§5-4）。

### 5-3. 段 sheet：Reservation シートから（LP）
- 1行ずつ：予約日時（シートが日付型で返す＝`instanceof Date` で読む・文字なら分まで解析）・電話（正規化）・メール・担当 ID・utm・記録日時。
- **予定との照合は一意に当たるときだけ**：
  1. 同じ開始（分まで）の B1 の体験の予定のうち、説明欄の `TEL：` の正規化した電話が同じもの → ちょうど1件なら、その行に source/medium/campaign・email を足し、channel=lp（行が無ければ段 cal で作った後なので在る）
  2. 1 が0件 → 同じ電話の B1 の体験の予定を前後14日で探し、ちょうど1件なら同じ扱い＋bf_flag `moved`（日時を変えた分）
  3. 2件以上はどちらも**書かずに数える**（`sheetAmbiguous`）。氏名では組まない（化け・敬称・表記ゆれ）
  4. 0件（予定が消えた）→ **LP の分だけ行を作る**（決定0314-2）：鍵 `S`+HMAC(台帳の行の ID)・src_ref に行の ID・route=sweep・channel=lp・attended 空・bf_state=`owner`・bf_flag なし。取り消しか来なかったかは分からない（12/7 までは来なかった予定も消していた・COO の1枚 U8）＝オーナーが入れる
- シートの行に電話が無い・日時が読めない → 書かずに数える（`sheetBad`）。

### 5-4. 段 mail：HPB のメールから組み立て直す（オーナーの追加指示・決定0314-2 の例外）
- **CEO の判断として扱う例外**：決定0314-2 は「消えた予定は LP の分だけ」。HPB はメール（予約と取り消しの両方・予約番号つき）という材料が残っているので、HPB の消えた分もメールから入れる。オーナーへは後で報告（§13）。
- **読むのは hpb-mail-to-calendar**（§2-3）。関数 `backfillHpbReceipts()` を足す：
  - 検索は今の `HPB_SEARCH_QUERY`（差出人と件名の絞り込み）に `after:YYYY/MM/DD before:YYYY/MM/DD` の月の窓を付ける（`newer_than` は使わない）。1回に50スレッド × ページ送り。進んだ場所（月・ページ）と所要時間をスクリプトのプロパティに残し、4分を過ぎたら止めて次の回で続きから（手で実行し直す／hpb の15分のトリガーの最後に相乗り＝トリガーを足さない）。
  - 解析は **`parseHpbMail`（parser.js）をそのまま流用**できる（純粋関数・Gmail に触れない・F14）。種別と basis は `resolveContentType`（sync.js 161）を流用。
  - 書くのは hpb_receipts だけ（create/cancel ごとに1件・取り込みの回を付ける）。**カレンダーには書かない**（`applyToCalendar` を呼ばない）。
- **予約の GAS 側（段 mail）**：hpb_receipts を予約番号でまとめ、HPB体験 だけを次の表で扱う。

| メール | カレンダー（予約番号で引く→無ければ手入力の予定を引く） | 書くもの |
|---|---|---|
| 予約＋取り消し | 予定なし | `H`+指紋 の行・attended=cancelled・channel=hpb（**来店の分母に入れない**＝数値は cancelled を母数から外す今のまま） |
| 予約＋取り消し | 予定が残っている（手入力を消し忘れ・`[消化]`） | 予定 ID の行に hpb_id を足し、attended は変えず bf_flag `cancel_mail_event_left`（人が確かめる） |
| 予約だけ | 予定あり（自動同期＝予約番号で一致／手入力＝下の組み方で一意） | 予定 ID の行に hpb_id・basis を足す（行が無ければ段 cal と同じに作る） |
| 予約だけ | 予定なし・同じ日に同じ担当の手入力の HPB の予定も無い | `H`+指紋 の行・attended 空・bf_state=`owner`・bf_flag `mail_only`（予約したまま予定に入っていない＝来たか来なかったかはオーナーが入れる） |
| 予約だけ | 予定なし・同じ日に同じ担当の手入力の HPB の予定が別の時刻に在る | 書かずに数える（`mailAmbiguous`・時刻を手で動かした可能性） |
| 取り消しだけ（予約のメールが無い） | — | 書かずに数える（`mailCancelOnly`） |

- **手入力の予定との重複の除き方**（予約番号の無い予定）：開始（分まで）が同じ・担当姓が同じ（指名なしは `未定` か空）・題の種別が HPB体験、の3つで**ちょうど1件**のときだけ同じ予約とみなし、その行に hpb_id を足す（channel を hpb に・bf_flag `hpb_manual` は残す）。2件以上は書かずに数える。氏名では組まない（メールの氏名は予約の GAS へ渡さない＝履歴に書かない）。
- **時間の変更**は「取り消し＋新しい予約」で届く（HANDOFF.md 4 章）。改訂3（CEO 裁定）で自動の結び付けはしない。取り消しは予約番号が同じ行だけに当て、時間変更の候補は cancel_kind=maybe_changed として件数だけ出す。規則は §改訂3 R3-2。

### 5-5. 何度走らせても1予定1行（冪等）・続きから再開
- 鍵は §3-2 のとおり決まった値。作る前に trial_id と hpb_id の両方で探す。在れば空の欄を埋めるだけ。
- 書く順・続きの印・ほかの作る処理との重なりは §改訂2 R-5、S3 との順序の門は §改訂2 R-6。
- 進んだ場所と所要は Script Property `LB_TRIAL_BACKFILL`（JSON・数と時刻だけ）：`{ run, state: running|done|stopped, phase, month, row, startedAt, lastAt, elapsedMs:{cal,sheet,mail}, ticks, written, filled, skipped:{理由:数}, dry }`。1回の予算45秒・前の段が長い回は入らない。`state=done` か `LB_TRIAL_BACKFILL_ON` が off なら何もしない。
- **試し（dry）**：最初の1回は書かずに数えるだけ（書く予定の数・理由ごとの数・段ごとの所要）。結果を見てから本番を走らせる。

### 5-6. 確かめる読み取り（件数と形だけ・氏名を出さない）
| 確かめること | 読み取り | 出すもの |
|---|---|---|
| B1 に残る最古の体験の予定・手入力の HPB の題の形（オーナーの追加指示） | 予約の GAS に `lbTrialShapeProbe(fromYm, toYm)`（読むだけ・作業依頼から） | 月 × 形の件数。形＝題の印（`[RESERVED]`／`[消化]`／`【振替】`／無し）・`_` の数・種別の語（許可リストに完全一致するものだけそのまま、ほかは `?`）・担当姓がトレーナー一覧に当たるか（`T`/`未定`/`?`）・説明欄に HPB の印・`予約番号` の文字・`TEL：`・`Email：` があるか（はい/いいえ）・拡張プロパティの有無。**氏名・担当姓・説明欄の中身は出さない** |
| Reservation シートの最初の行の日付と行数 | 同じ読み取りに月ごとの行数を足す | 月 × 行数・日時が読めない行の数 |
| Gmail に HPB のメールがいつまで残っているか | hpb-mail-to-calendar の `backfillHpbReceipts` を dry で（月ごとの件数だけ・書かない）。コードを足さずに済ませるなら、オーナーが Gmail で同じ検索をして最古の日付を見る（1回） | 月 × 予約/取り消しの件数・最古の受け取り日 |
| billing の月の明細との突き合わせ | 遡りの後、月ごとに「trial_log の体験（cancelled 以外）」と billing の `YYYY_MM_ログ` の体験の件数（体験・[RESERVED]体験・HPB体験）を並べる（日次点検ではなく遡りの結果に1回） | 月 × 2つの数と差。差に理由（消えた予定・来なかった予定を消した等）を付けるのは人 |

## 6. 遡った分の結果（手で入れる・決定0314-3）

| 項目 | 決めたこと | 触る関数 |
|---|---|---|
| 誰が先に見るか | 遡りの行は bf_state=`owner` で作る＝**オーナーにだけ出る**。オーナーは分かるものを入れ、分からない行は［担当へ回す］で bf_state=`trainer`（担当が空の行は回せない＝オーナーのまま） | `_lbTrialMayResult` に「bf_state が owner の行はオーナーだけ」を足す |
| 担当も分からない | ［分からない］で bf_state=`unknown`。未入力の件数から外して「分からない n」に数える（確率で埋めない）。オーナーは後から入れられる | `trialResultSave` に bf の操作を足す |
| 画面の分け方 | 今の結果の入力の画面で「最近」「遡り分」の2つのタブ（遡り分＝backfill_run のある行）。ホームの件数も2つ（`results`・`bfResults`）。遡り分は月ごとにまとめて古い順 | `trialResultList`（返す欄に bf を足す）・`trialHome`・`liff/trial.js` |
| 選べる結果 | 遡り分は［来た→入会／見送り］［来なかった］［取り消し］［分からない］。**検討中は出さない**（30日の自動の見送りがすぐ効く＝意味が無い）。見送りの理由は今と同じ（複数・その他のひとこと） | 同上 |
| 「来なかった」 | **遡り分は B1 の予定を消さない・D1 の release／trial_noshow を呼ばない・noshow_kept を付けない**（締めた月の報酬の調整を毎日鳴らさない）。来なかった数は数値タブの遡り分に出す | `trialResultSave` の 15487 の分岐の前で backfill_run を見る |
| 「取り消し」 | 遡り分だけ attended=cancelled を人が入れられる（今の画面は yes/no だけ）。cancelled は母数から外れる | 同上 |
| 自動 | 遡り分には 30日の自動の見送り・契約との照合（auto_contract）を当てない（決定0314「結果は手で」）。知らせも出ない（範囲が7日より前＝F7） | `_lbTrialExpire30`・`lbTrialDaily` の照合 |
| 未入力の件数 | 数値タブの体験の表に「未入力（最近）」「未入力（遡り分・オーナー）」「未入力（遡り分・担当）」「分からない」。日次点検は遡り分の未入力を**週1回（月曜）だけ** info で出す | `worker/src/lib/trial-numbers.js`・`lbTrialDailyCheck` |

- 結果の欄（attended・outcome・decline_reason 等）は今と同じ列に入る＝D1 の CHECK を変えない。`outcome_by` は人が入れたら今と同じ `trainer`（オーナーでも同じ＝今の意味のまま）。

## 7. お客様への返答の部品（W3）

### 7-1. 形
- 新しいファイル `gas/TrialReply.js`：入口は1つ `_lbTrialReply(row, kind)`（kind＝`confirm`／`remind`／`cancel`）。**入口の最初の条件：backfill_run のある行・`H`／`S` の鍵の行は常に skipped（`backfill`）で何も送らない**（改訂2 中7）。そのうえで行の `reply_via` で出し分ける：
  - `mail`：今の文面（`sendCustomerMail` 1033〜・`sendReminderMails` 1099〜 の本文とモニターの差し替え）を**1文字も変えずに**関数へ移し、宛先は行の `email`
  - `line`：今の `LB_TRIAL_TEXT`（confirmCustomer・remindCustomer・cancelCustomer）・宛先は行の `line_user_id`
  - `hpb`・`none`：送らない（理由を数える）
- **送った記録は trial_notices に1件ずつ**（鍵＝`trial_id|m_<kind>|日`・`l_<kind>` は今の確定の知らせ c_* と分ける）。同じ鍵は送らない＝二重に送らない。状態の流れ（取る→送る→残す・重なったとき・送った後の例外）は §改訂2 R-4。本文・宛先は記録に持たない。
- 招待の今の LINE（確定・前日・取り消し）は既に trial_notices で1回を守っている（I-TRI23）＝**段C では招待の経路は動かさない**。部品に寄せるのは LP のメールだけ。招待は段E（LINE への切り替え）で同じ入口に寄せる。

### 7-2. LINE への切り替えは設定1つ
- Script Property `LB_TRIAL_REPLY_LP`（`mail`／`line`）。作る時点で行の reply_via を決める（その後に設定を変えても、既にできた行の返答の手段は変わらない＝前日の知らせが途中で手段を変えない）。
- `line` のとき、行に line_user_id が無ければ mail、メールも無ければ none（どれに倒れたかを数える：`replyFallback`）。LP が LINE の経路に変わる日（決定0262）に line_user_id が付く。

### 7-3. 前日メールの読み元を trial_log へ移す（黙って止まらない保証）
- 切り替えは Script Property `LB_TRIAL_REMIND_SRC`＝`sheet`（今・既定）→ `shadow` → `log`。関数名とトリガー（`sendReminderMails`・9時）はそのまま（トリガーを張り直さない）。
- `shadow`：今まで通りシートから送り、**同じ回に trial_log から「送るはずの宛先」を作って比べる**（メールアドレスのハッシュ＋開始の分）。結果を `LB_TRIAL_SWEEP.remind` に `{at, day, sheetN, logN, both, sheetOnly:{理由}, logOnly}`。理由は「取り消し（予定が消えた）」「trial_log に行が無い」「メールが無い」。**取り消しの差は今のシート側の不具合（F9：取り消した方にも送っている）で、log 側が正しい**＝差として数えるが別に出す。
- `log` に変える条件：`shadow` で7日続けて「理由の無い差」が0（数値で見る）。変えたら trial_log から送り、シートは読まない。
- **止まったら誰がいつ気づくか**：
  | 起き方 | 気づく仕組み | いつ |
  |---|---|---|
  | 送る途中で例外・送れない | 1件ごとに failed を記録し、回の最後に failed が1件でもあればオーナーへメール（`_lbAlertEmail`） | 同じ9時台 |
  | トリガーが走らない・関数が途中で落ちた | `lbNudgeDaily`（10時）が `remind.at` が今日でなければオーナーへメール。日次点検（翌7時）にも `trial_remind_stale` | 同じ日の10時台（体験の前日なので、当日の朝までに手で送れる） |
  | trial_log に行が無くて送られない（作る処理の落ち） | `log` の間も、明日の B1 の LP の体験の予定（§4-2 の lp の形）の数と、送る候補の数を比べ、足りなければ `trial_remind_gap`（warn・オーナー） | 同じ9時台に数え、10時の見張りでメール |
  | 送った数の内訳 | `候補 = sent + skipped(理由) + failed` が成り立たなければ `trial_remind_count` warn | 同上 |
- 新しい前日メールは Logger に氏名・メールを出さない（今の F9 の Logger は `log` に変えた時点で消える）。

### 7-4. 確定のメール（makeReservation の中）
- 今は makeReservation の中で直接送る（コード.js 780）。**部品へ寄せるのは S4（LP の予約を Worker へ寄せる段）で一緒に**（makeReservation を S3 の直後にもう一度触らない）。段C では前日メールだけ。

## 8. D1 への移し方（W8・S4 で）
- trial_log の鍵は B1 の予定 ID のまま。D1 の bookings とは `trial_log.trial_id = bookings.b1_event_id` で結ぶ（0059 の索引あり）。S4 で予定を GAS が作らなくなる経路は、作る処理が予約 ID と予定 ID の両方を返す（設計105 の ack が予定 ID を入れる＝§4-3 /resv/ack）ので、**trial_id は予定 ID のまま変えない**。予定が無い行（`H`/`S` の鍵）は bookings に対応が無い。
- 対応の表（S4 の設計に渡す）：

| channel／route | bookings の kind | 結び方 |
|---|---|---|
| lp／web（S3 後） | trial | b1_event_id |
| lp／web（S3 前・取り込まない＝F18） | 無し | S4 の開始の条件「切り替え前の LP の体験の未来の予定が0か、trial_log から D1 に入れた」（設計105 改訂5 V-2）。遡りで trial_log に行がある＝入れる材料はそろう |
| referral／invite | trial | b1_event_id（券の hold_b1_id と同じ） |
| manual／admin | admin_hold | b1_event_id（bookings には体験の印が無い＝trial_log が体験かを持つ） |
| hpb・calendar | 無し（calendar_events の埋まり） | 結ばない |
| `H`/`S` の鍵 | 無し | 結ばない |

- S4 で正本を D1 へ移すとき：GAS のシートの列をそのまま D1 の表へ（電話・氏名・LINE ID・メール・hpb_id・bf_flag は D1 に持たないまま＝I-TRI7。必要なら別の表で権限を分ける＝S4 の関門①で決める）。D1 に足す列は `reservation_id`（bookings の予約 ID・空を許す）1つだけを予定する。

## 9. 段階と順序（予約DBの移行とぶつからない順・スイッチは全部既定 off）

| 段 | 中身 | いつ | スイッチ（既定 off） | ぶつからない理由 |
|---|---|---|---|---|
| A | 設計→関門①→検査を先に書く→実装（ブランチ）。CEO が §2-3 の置き場所を決め §10 の敵対的レビュー | 12/24〜1/6 | — | 反映しない。S3 の GAS（1/6）に混ぜない |
| B | **HPB を前向きに取り込む**：hpb-mail-to-calendar（受け取りの履歴）・予約の GAS（列の追加・channel・HPB の入口・指名なしはオーナー・題の広い読み・読み取り §5-6）・Worker（migration・列の許可） | **1/13 の切り替えの後**、S3 の初日の照合が ok になってから（1/14〜） | `HPB_RECEIPTS_ON`（hpb 側）・`LB_TRIAL_HPB`・`LB_TRIAL_WIDE` | trial_log は S3 の照合の対象外（COO の1枚 §6）。予約を確定する経路（makeReservation・招待・枠を作る）は channel を足す1行だけ。**GAS の反映は B と C の分を1回にまとめる**（スイッチで分ける） |
| C | **遡りの統合と結果の画面の分け方**：dry → 本番 → オーナーが遡り分を入れる | 1月中旬〜下旬（B の on の数日後） | `LB_TRIAL_BACKFILL_ON`・`LB_TRIAL_BF_UI` | 書くのは trial_log だけ。ロックは20行ごと＝予約の BUSY を増やさない（§5-1）。S3 の14日の照合の期間中でも照合に入らない |
| D | **返答の部品・前日メールの読み元**（`shadow` を7日→`log`） | S3 が落ち着いた後・S4 の設計と同時（2月） | `LB_TRIAL_REMIND_SRC`・`LB_TRIAL_REPLY_LP` | 前日メールの関数だけ。確定のメールは S4 で makeReservation と一緒 |
| E | trial_log の D1 化（§8） | S4（2月） | S4 の設計に従う | S4 の開始の条件を遡りの行で満たす |
| F | LINE への切り替え | オーナーが日を決める | `LB_TRIAL_REPLY_LP=line` | 設定1つ |

**段A の線（2026-12-24・着手の前）**：段A で作る＝予約 repo の GAS・Worker・migration の、段B の予約 GAS 側（列・channel・HPB の入口・指名なしはオーナー・広い題の読み）と段C（遡り・結果の画面の分け方）と土台（秘密の鍵・遡りの上限・作る処理の失敗の数え・新しい日次点検の key）。作らない＝hpb-mail-to-calendar（会社 repo・CEO の領分）・受け取りの履歴を読む中身（P1 のカレンダーができてから・読みの口だけ）・段D（返答の部品）・段E・F。区切り：A-1＝土台（どこからも呼ばない関数と、作る処理の失敗の数えと日次点検）／A-2＝trial_log の列と D1 の migration・Worker／A-3＝段B の入口／A-4＝段C の遡りと画面。

- 出し方（決定0314・設計90 と同じ）：B・C は**オーナーの行（担当 A）で先に1週間** → 全員。遡り分はもともとオーナーにだけ出る。
- 戻し方：どの段もスイッチを off に戻せば今の動きに戻る。遡りで作った行は消さない（backfill_run で見分けて数値から外せる）。前日メールは `sheet` に戻せば今のまま。

## 10. 不変条件の追加案（MODEL.md §3 の形）

| # | 不変条件 | 守る検査（案） |
|---|---|---|
| I-TRU25 | **route（作った処理）と channel（お客様がどこから来たか）は別の列**。channel は作る処理の固定の対応（§4-1）か、予定からの規則 `_lbTrialChannelOf`（§4-2）だけで決め、utm から推測しない。決められなければ unknown（数える） | `gas-trial-channel.test.js`（作る5経路＋規則7段を表で・規則の1段を外すと落ちる） |
| I-TRU26 | **HPB の予約番号（hpb_id）1つに trial_log は1行**。作る前に trial_id と hpb_id の両方で探す。2行目は作らず数える | `gas-trial-hpb.test.js`（同じ番号の予定2つ・予定とメールの両方・2回走らせる） |
| I-TRU27 | **hpb_receipts は予約番号｜種類で1件・カレンダーに書く前に書く・氏名かな金額を持たない** | hpb-mail-to-calendar `test/receipts.test.js`（予約と取り消しが同じ回に来ても2件・2回走って増えない・名前の欄が無い） |
| I-TRU28 | **担当が分からない HPB の行（trainer_id 空）は結果の一覧も知らせもオーナーへ** | `gas-trial-hpb.test.js`（指名なし→一覧はオーナーだけ・知らせの宛先がオーナー） |
| I-TRU29 | **遡りは何度走らせても1予定（1予約番号・1台帳行）に1行**。鍵は予定 ID か §3-2 の決まった指紋。既にある行は空の欄だけ埋め、結果の欄・担当・時刻を変えない。遡った行は backfill_run を持つ | `gas-trial-backfill.test.js`（2回走らせて行数と各行の rev が変わらない・結果の入った行を上書きしない） |
| I-TRU30 | **台帳・手入力の予定との照合は一意のときだけ**（台帳＝開始の分と電話・動いた分は前後14日の電話・HPB の手入力＝開始の分と担当姓と種別）。0件・2件以上は書かず理由ごとに数える。氏名で組まない | 同上（同じ時刻の2人・電話の同じ2件・別の時刻の同じ担当） |
| I-TRU31 | **遡りは1回45秒・前の段が長い回は入らない・ロックは20行ごと。進んだ場所と段ごとの所要を LB_TRIAL_BACKFILL に残し、途中で切れても続きから同じ結果になる** | 同上（予算を1件に絞って何回かに分けた結果が1回で走った結果と同じ） |
| I-TRU32 | **遡りの行はオーナーが先に見る（bf_state=owner はオーナーだけ）。「来なかった」で予定を消さない・D1 を取り消さない・noshow_kept を付けない。自動の見送り・契約の照合・知らせを当てない** | `gas-trial-result.test.js` に BF1〜BF6（壊す：backfill_run の分岐を外すと予定を消して落ちる） |
| I-TRU33 | **メールの組み立て直し：予約＋取り消し＝cancelled の行（母数に入らない）・予約だけで予定も同じ日の手入力も無い＝オーナーの行（mail_only）・それ以外は書かず数える** | `gas-trial-backfill.test.js`（§5-4 の表の6行を1つずつ） |
| I-TRU34 | **お客様への返答は `_lbTrialReply` の1か所から。行の reply_via で出し分け、送った記録は trial_notices に1件（同じ鍵は送らない）。候補＝送った＋送らない理由＋失敗** | `gas-trial-reply.test.js`（今の文面と1文字も違わない・reply_via を変えると手段が変わる・数の式） |
| I-TRU35 | **前日メールの読み元の切り替えは sheet→shadow→log。log の間は「明日の LP の予定の数」と「候補の数」を比べ、走らない日は10時に気づく** | 同上（トリガーが走らない日・行の無い予定・送れない1件で、それぞれオーナーへの知らせが出る） |
| I-TRU36 | **D1 へ送る列に email・bf_flag・hpb_id・src_ref を入れない**（I-TRI7 の許可リストに5列を足す） | `trial-rows.test.js`（email を付けた要求は 400・新しい5列の形を trialSchemaOk が見る） |
| I-TRU37 | **指紋の鍵（H・S）は秘密の鍵の HMAC。秘密を作るのはオーナーが実行する初期化の関数だけ（ほかの処理は作らない）。初期化は今ある鍵を決して上書きせず、作った時刻の印 `LB_TRIAL_KEY_SECRET_AT` が在れば SECRET_LOST／ALREADY で断る。鍵が在り印が無い＝KEY_WITHOUT_MARK、鍵が存在しない、読めない（例外）のどれも H・S の行を書かずに止まり、日次点検 warn とオーナーへの知らせ。印の付け直しはオーナーの判断の後に専用の関数だけ。H・S の行は必ず hpb_id／src_ref を持ち、探すのは hpb_id／src_ref が先＝作り直しても行は二重にならない**（改訂4 R4-2・改訂5 R5-2） | `gas-trial-backfill.test.js`（R4-2 の ①〜⑥・R5-2 の ⑦⑧） |
| I-TRU38 | **台帳の行の ID は全行の写し（全列）で、全列が一致する行が写しの中で1行だけのときに限り書く。写しから書くまでに行数か全行のハッシュが変わったら何も書かない。書いた後の読み直しで、行の中身が写しと違う・ID の欄が自分の書いた値でない行が1つでもあれば、その回は競合で失敗・オーナーへ知らせて止まる（自分の値以外を消さない・自動で再開しない・オーナーの確認の後に関数で再開）。付けられなかった行は書かずに数え、行番号の一覧をオーナーへ**（改訂4 R4-1） | 同上（R4-1 の検査） |
| I-TRU39 | **HPB の取り消しは予約番号が同じ行だけに当てる。時間変更の候補（同じ担当・同じ種別・取り消しと新規の受け取りが30分以内）は取り消しの行に cancel_kind=maybe_changed を付けて件数だけ出し、行どうしを結ばない。取り消しは来店の分母に入らない**（改訂3 R3-2） | `gas-trial-hpb.test.js`（別の予約番号の取り消しは当たらない・30分以内と31分・別の担当） |
| I-TRU40 | **前日の知らせは、ロックの中で鍵を sending で取ってから送る。鍵が既にあれば送らない。sent＝Gmail が受け付けた（届いたことではない）。送る関数の例外・記録できなかった＝stuck（自動で送り直さない）。stuck は同じ回にオーナーへメール・翌朝9時台に一覧・オーナーが［送った扱い］［送り直す］［期限切れ］を選ぶ。送り直しは JST の日付で体験の日の前日（00:00:00〜23:59:59）だけ、解く操作の時と送る直前の両方で判定し、外れれば EXPIRED。3日を過ぎた stuck は日次点検 warn**（改訂4 R4-3） | `gas-trial-reply.test.js`（重なり・送信の後の例外・送信の例外・前日 23:59:59 は通る・当日 00:00:00 は EXPIRED・解いた後に日付をまたいで送る直前に EXPIRED・4日目の warn） |
| I-TRU41 | **遡りは書いてから印を進める（同じロックの中）。作る前にロックの中で読み直したシートで trial_id・hpb_id・src_ref を探す。空の欄だけ埋める** | `gas-trial-backfill.test.js`（印を進める前に落とす→次の回で同じ行数・遡りの途中で Web が同じ予定の行を作る） |
| I-TRU42 | **遡りは予定の開始 < `LB_TRIAL_BF_UNTIL`（時刻で厳密に）かつ < 今−7日の予定だけに触り、漏れの検査は開始 ≥ `LB_TRIAL_BF_UNTIL` かつ < 今−7日の予定を数える（同じ予定が両方に入らず、どちらにも入らない予定も無い）。`LB_TRIAL_BF_UNTIL` が空・日付でない・0 以下・今より後なら遡りは止まり日次点検 warn（丸めない）。値はオーナーかレビュー済みの関数が1回だけ入れる**（改訂4 R4-5・改訂5 R5-3） | `gas-trial-backfill.test.js`（空・'abc'・0・-1・明日で止まり warn・境の時刻ちょうどの予定は漏れの検査に入り遡りに入らない・境の1ミリ秒前は遡りに入る・JST の日に丸める形に壊すと落ちる） |
| I-TRU43 | **体験の記録の作る処理（LP・枠を作る）の失敗は握りつぶさない：呼び出し元の catch・作る関数の中の失敗・ロックの取り損ね・予定が無い・記録が off を、理由の鍵ごとに数え（`LB_TRIAL_SWEEP.route`）、日次点検 `trial_route_fail`（warn）に出す**（改訂4 R4-6） | `gas-trial-log.test.js`（作る関数を例外にする→数が1増え warn・壊す：数える行を外すと落ちる） |
| I-TRU44 | **切り替えの後の漏れは、予定の ID の集合の差（B1 の体験の予定 − trial_log）に加え、予定ごと消えた分を材料ごとの差で数える：LP＝Reservation シートの予約ID − trial_log の src_ref、招待＝使った券 − trial_log、枠を作る＝D1 の bookings（admin_hold・book_type 体験・origin worker）の b1_event_id − trial_log、HPB＝受け取りの履歴の予約番号 − trial_log の hpb_id。カレンダーへの直接入力で予定ごと消えたものは拾えない（既知の限界）** | `gas-trial-sweep.test.js`（G1〜G6・R5-4 の M1〜M5） |
| I-TRU45 | **remind_log／trial_notices の sending は、10分を過ぎて後続（sent・failed・stuck）が無ければ、次の送信の回か日次点検が鍵ごとに1回だけ stuck を追記する。stuck の後は R4-3 の解き方** | `gas-trial-reply.test.js`（R5-1 の S1〜S4） |

- 改める既存：I-TRI1（「段1〜3 は HPB に行を作らない」→「HPB は LB_TRIAL_HPB が on のとき §4-3 の入口で」）・I-TRI21（basis を書けるのは `_lbTrialRowPutHpb` だけ）・I-TRI6（channel=unknown も数に入れず別に出す）。
- 語彙（MODEL §4 に足す）：`channel` lp ⇄ 「LP」・referral ⇄ 「紹介」・manual ⇄ 「枠を作る」・calendar ⇄ 「カレンダーへの直接入力」／`route` sweep ⇄ 「見回り・遡り」。

## 11. 検査の計画（入口から通す・1行壊して落ちるのを確かめる）
- 入口：`_lbTrialReconcile`（HPB・広い読み）・`lbTrialBackfillStep`（遡りの1回）・`trialResultList`／`trialResultSave`（遡り分）・`sendReminderMails`（shadow／log）・hpb-mail の `syncHpbReservations` と `backfillHpbReceipts`。
- 材料は架空の予定・台帳・メール（parser.test.js の架空のメールの形を使う）。
- billing の読みとの一致：billing.gs の `_parseEventTitle` を読み込んで同じ題を両方に通す（hpb-mail の `billing-compat.test.js` と同じ方法）。
- D1：本物の SQLite に 0049＋新しい migration を流し、ADD COLUMN の CHECK が効くか・trialSchemaOk が新しい形を ok と見るか（未確認の確かめ）。
- 壊し方の例：一意の照合を「最初の1件」に変える／遡りの分岐を外して予定を消す／予算の続きを先頭から始める／reply_via の分岐を固定にする／10時の見張りを外す。

## 12. 個人情報（どこに出て誰が読めるか）
- 新しく持つのはメールアドレス（trial_log のシートだけ・LP の行だけ）。D1・Logger・応答・作業依頼の結果に出さない。
- hpb_receipts（カレンダーかシート）は氏名・かな・金額を持たない。予約番号は持つ（HPB 側の識別子）。P1 なら専用カレンダーの共有先はオーナーと予約の GAS のアカウントだけ。
- 読み取り §5-6・遡りの記録・日次点検は数と形だけ。
- 遡りで台帳の電話を読むのは照合のためだけ（鍵には指紋だけ）。
- 結果の一覧の遡り分に氏名が出るのは今と同じ範囲（オーナーと担当）。

## 13. CEO が判断すること
| # | 中身 | 推奨 |
|---|---|---|
| C1 | hpb_receipts の置き場所 → **改訂2 で P1 に決定（CEO）**。§10 の敵対的レビューは CEO が改訂2 で行う | （決定済み） |
| C2 | HPB の消えた分をメールから入れる（決定0314-2 の例外・§5-4） | **了承済み（CEO・記録済み）** |
| C3 | 遡りの「来なかった」で、締めた月の報酬の調整を出さない（§6） | **了承済み** |
| C4 | 段B と段C の GAS の反映を1回にまとめる | **了承済み** |

**オーナーにしかできない操作（まとめて）**
1. 予約の GAS の反映（段B・C の分を1回・1/14 以降）
2. Worker の反映（migration と一緒・段B の GAS の前）
3. hpb-mail-to-calendar の反映（段B）。専用カレンダーを作り、予約の GAS のアカウントに**閲覧のみ**で共有（1回・P1）
4. 秘密の鍵を作る：予約の GAS のエディタで `lbTrialKeySecretInit()` を1回（**段B の前**＝HPB の取り消しだけの行に H の鍵が要る・改訂3）。HPB の GAS の秘密は改訂3 で削った
4-2. 切り替えの開始の時刻を `LB_TRIAL_BF_UNTIL` に入れる（S3 の切り替えの後・段C の前・作業依頼か Script Property）
5. スイッチを on にする（作業依頼か Script Property）：段B・C・D の順に
6.（任意）Gmail の最古の HPB のメールの日付を見る（コードの読み取りで代えられる）

## 14. 確かめていないこと・COO に確かめたい点
| # | 未確認 | 確かめ方 |
|---|---|---|
| U-1 | 9/12 より前の手入力の HPB の題の実物の形（`HPB体験_…`・`[消化]` の有無・説明欄に予約番号を貼っていたか） | §5-6 の形の読み取り（件数と形だけ） |
| U-2 | Gmail に HPB の予約・取り消しのメールがいつまで残っているか・HPB の受付の開始日 | `backfillHpbReceipts` の dry（月ごとの件数）かオーナーの Gmail 検索 |
| U-3 | hpb-mail-to-calendar が動くアカウントと予約の GAS のアカウントが同じか（P1 の共有・P3 のシートの持ち主に効く） | 両方のスクリプトの持ち主を CEO が見る |
| U-4 | D1 の ALTER TABLE ADD COLUMN に CHECK を付けて通るか | 本物の SQLite の検査 |
| U-5 | B1 に残る最古の体験の予定・Reservation シートの最初の行（COO の U4・U5） | §5-6 |
| U-6 | 本番の LB_TRIAL_LOG・RESULT・INVITE の値（COO の U2） | 日次点検の trial_ok |
| U-7 | LP の説明欄の `TEL：`／`Email：` がいつから入っているか（古い予定の照合に効く） | §5-6 の形の読み取り |
| U-8 | HPB の件数（月あたり）＝P1 のカレンダーの件数の見込み | §5-6 の dry |
| U-9 | 専用カレンダーの共有が予約の GAS のアカウントに閲覧のみで、ほかに共有が無いか | オーナーが共有の画面で一覧を見る（1回・確実）。予約の GAS から読むだけで確かめる方法（`isOwnedByMe()` 等で閲覧のみと言い切れるか）は未確認 |
| U-10 | 人が Reservation シートの行を並べ替え・消すことがあるか（行の ID の書き込みの前提・R-1） | COO |
| U-11 | Reservation シートに取り消しの印があるか → **無い**（改訂2 で確かめた・§改訂2 R-9）。人が取り消しの行を消しているかは未確認 | COO |
| Q-C1（未決・CEO が COO に回す） | 紹介 URL（`tr_`）から LP で申し込んだ方の channel を lp とし、紹介は referrer_id で数える、でよいか | COO |
| Q-C2（未決） | HPB の時間の変更が「取り消し＋新しい予約」で届くため、HPB の取り消しの件数が実際より多く見える。数値の出し方 | COO |
| Q-C3（未決） | 過去の来なかった体験に付いた体験報酬（billing は消えていない予定を数える）の扱い | COO・オーナー |

---

## 改訂2（2026-12-24・関門①〔Codex・read-only〕高4・中4 と CEO の裁定）

### 指摘ごとの対処
| # | 指摘（要旨） | コードで確かめたこと | 判定 | 対処 |
|---|---|---|---|---|
| 高1 | LP の S 鍵（日時｜電話｜記録日時）は安定しない | `_lbNormPhone`（LineBooking.js 1077）は数字以外を除き先頭の0を外すだけ（`+81` 等の国番号の表記ゆれは吸収しない）。Reservation シートは15列で行の ID が無い（コード.js 866〜870）。記録日時は追記の時刻（同 897）で、人が直せば変わる | 当たる | R-1：台帳に `予約ID` 列（16列目）を足し、新しい行は recordReservation が乱数の ID を書く。既存の行は遡りの最初に1回だけ書き込む。鍵は行の ID の HMAC。探すのは `src_ref` が先。電話は照合（予定の説明欄と台帳＝同じ入力から書いた文字）にだけ使い、鍵に使わない |
| 高2 | HPB の時間変更で2行になり「1回1行」と矛盾 | HANDOFF.md 4章「変更連絡は無い・キャンセル＋新規で届く」。parser.js の欄に電話は無い（F14） | 当たる | CEO 裁定の (a)＋(b)。R-2。目的の表現を「体験1回＝有効な行1つ（取り消し・変更の行は別に持つ）」に改めた（§0） |
| 高3 | 指紋に塩が無い（14444 は塩なしの SHA-256）。電話は総当たりで戻せる | `_lbTrialSha`（14441〜14445）は `computeDigest(SHA_256)` だけ | 当たる | R-3：H・S の鍵は秘密の鍵の HMAC（`Utilities.computeHmacSha256Signature`）。秘密は Script Property `LB_TRIAL_KEY_SECRET`（GAS の中だけ）。作るのはオーナー（§13 の4）。S 鍵の材料は電話でなく行の ID になった（高1）ので電話は鍵に入らない |
| 高4 | 前日メールの二重送信を防ぐ手順が無い | `sendReminderMails`（コード.js 1099〜1194）にロック・送った印が無い。手で実行すれば同じ日に同じ方へもう1通 | 当たる | R-4（状態の流れ） |
| 中5 | 再開の印と書き込みの順序が決まっていない | `_lbTrialRowPut`（14575〜）はシートに一意の制約が無く、`_lbTrialFind` で探してから追記するだけ。守っているのは全部の書き手が同じロック（I-TRI11）の中で読み直すこと | 当たる | R-5 |
| 中6 | S3 との順序 | S3 は d1 の間、B1 の予定を Worker の確定の後に作り、2回目の読みが違えば自分の予定を消して void、残りは拾い役（outbox）が当てる（設計105 §4-1・§4-4・コード.js 763〜768）。モードは `_lbResvMode`（16160 付近）が ledger／freeze／d1 | 当たる | R-6（門） |
| 中7 | 遡った分を顧客に送らない保証を入口に | 結果の知らせの作業を作る箇所（15315〜15323）は backfill_run を見ない（今は列が無い）。範囲は `_lbTrialNoticeTarget` の r1 の過去7日（15290）だけが守っている＝遡りの範囲の決め方を変えると漏れる | 当たる | R-7：`_lbTrialReply` の入口と、結果の知らせの作業を作る所・送る直前の読み直し（`_lbTrialNoticeTarget`）の3か所で backfill_run のある行と H／S の鍵の行を skipped に |
| 中8 | P1 の「権限を広げない」は HPB の GAS の OAuth のことだけ | 予約の GAS は calendar の全権（gas/appsscript.json）。HPB の GAS は calendar.events（F11） | 当たる | CEO 裁定で P1。§2-3 の表現を「HPB の GAS の OAuth の範囲を増やさない。予約の GAS への共有は閲覧のみ」に限った。共有の確かめ方は §14 U-9 |

却下した指摘：無し。

### R-1. 台帳の行の ID（高1）
- `recordReservation`（コード.js 861〜）：`RES_HEADERS` の末尾に `予約ID`。追記する行に `'R' + Utilities.getUuid()`（ハイフンを除く）。同じ値を `_lbTrialOnWeb` に渡して trial_log の `src_ref` に入れる（makeReservation の中の同じロック＝ScriptLock〔コード.js 679〜680〕）。**Reservation シートの見た目と既存の15列の位置は変えない**（右端に1列）。
- 既存の行（遡りの段 sheet の最初）：`_lbTrialWithLock` の中で、シートを読み直し、`予約ID` が空の行だけ、読んだときの「予約日時・電話・記録日時」が今もその行の値と同じときにだけ ID を書く（20行ごとにロックを取り直す）。違えば書かずに `stampMoved` を数え、次の回にやり直す。makeReservation の追記も同じ ScriptLock なので、書いている間に行は増えない。人が行を並べ替え・消すかは未確認（§14 U-10）。
- 電話の正規化：照合は「予定の説明欄の `TEL：`」と「台帳の電話」を比べる。どちらも同じ申込の `params.customerPhone` から書いた文字（コード.js 752・886）なので、同じ `_lbNormPhone` で同じ値になる。国番号の表記ゆれは同じ申込の中では起きない。違う申込どうしを電話で同じ人と見なす（person_key）のは今のまま（I-TRI10）。

### R-2. HPB の変更を結ぶ（高2・CEO 裁定 (a)(b)）
> ★**改訂3 で R-2 は廃止**（自動で「変更」として結ばない・cust_tag と HPB_CUST_TAG_SECRET を削った）。下は記録として残す。
- **同じ客の印**：HPB の GAS の受け取りの履歴に `cust_tag` を足す＝HMAC-SHA256(HPB の GAS の秘密 `HPB_CUST_TAG_SECRET`, 正規化したかな)。秘密は HPB の GAS の Script Property だけ（オーナーが `hpbCustTagSecretInit()` を1回）。かな・氏名そのものは履歴に書かない（I-TRU27 のまま）。
- **(a) 結ぶ条件（全部・ちょうど1組）**：取り消し A と新しい予約 B が、①cust_tag が同じ ②担当姓が同じ（指名なしは両方とも空） ③種別（HPB体験）と basis が同じ ④受け取りの時刻の差が30分以内 ⑤A に対して B の候補が1つ・B に対して A の候補が1つ。結べたら A の行は attended=cancelled・cancel_kind=`changed`・replaced_by=B の trial_id。B は普通の行（有効な行）。
- **(b) 結べないもの**：取り消しの30分以内に同じ担当の新しい予約があるが①か⑤を満たさない → A は cancel_kind=`maybe_changed`。それ以外の取り消しは `cancel`。
- 数値：来店の分母は有効な行だけ（cancelled はどれも入らない＝今のまま）。取り消しの件数は `cancel` だけを数え、`maybe_changed` は「取り消し（変更の可能性あり）」として別に出す。`changed` は取り消しに数えない。
- 遡りの HPB（9/12 より前・メールから）も同じ規則（受け取りの履歴に cust_tag があるので同じに組める）。履歴に cust_tag が無い古い分は作らない（遡りもこの版の hpb の GAS が書く）。

### R-3. 秘密の鍵の HMAC（高3）
- `_lbTrialKeyOf(prefix, material)` = prefix + 16進(HMAC-SHA256(LB_TRIAL_KEY_SECRET, material)) の先頭40桁。秘密が無い・空なら null を返し、遡りは `no_secret` で止まる（書かない）。
- `lbTrialKeySecretInit()`：プロパティが無いときだけ `Utilities.getUuid()` を2つつないだ値を保存する。値を Logger・戻り値に出さない（「作った／既にある」だけ）。秘密を変える関数は作らない。
- person_key（I-TRI10）は今のまま乱数（指紋ではない）。

### R-4. 前日の知らせの状態の流れ（高4）
1. 9時（または手での実行）：ロックの外で明日の候補を作る（trial_log・reply_via=mail・cancelled でない・backfill でない）。
2. 1件ずつ：`_lbTrialWithLock` の中で trial_notices を読み直し、鍵 `trial_id|m_remind|体験の日` が**無ければ** status=`sending`・sending_at を書いてロックを放す。**在れば（どの状態でも）送らない**（`dup` を数える）。ロックが取れなければその1件を飛ばして `busy` を数える（回の最後にもう1回だけ試す）。
3. ロックの外で送る（`GmailApp.sendEmail`）。
4. 送る関数が戻った → ロックの中で `sent`・sent_at。
5. 送る関数が例外 → **`stuck`**（送れたか分からない＝送り直さない）。宛先の形が明らかに違う（メールの形でない）ものは送る前に `skipped(bad_email)`。
6. 4 の記録が書けなかった（ロックが取れない・例外）→ 行は `sending` のまま。10分を過ぎたら次の見回りが `stuck` にする（I-TRI20 と同じ）。送り直さない。
7. 回の最後：`stuck`・`busy` が1件でもあればオーナーへメール（固定の文・件数だけ）。`LB_TRIAL_SWEEP.remind` に `{at, day, cand, sent, skipped:{理由}, stuck, busy, dup}`。
- **手で実行と9時のトリガーが重なったとき**：2 の鍵の取り合いはロックの中＝先に取った方だけが送る。後の方は `dup`。
- **送った後に例外**：4 が書けなくても 6 で stuck になり、2回目は出ない。届いていない可能性は stuck の件数でオーナーに見える（手の送り直しは `<元>|resend` の1回だけ＝I-TRI20）。
- 今のシートの経路（`sheet`・`shadow` の間）も、R-9 の小さい PR で同じ日の二重送信だけは止める。

### R-5. 遡りの書く順と続きの印（中5）
1. ロックの外：カレンダー・台帳・受け取りの履歴を読み、候補（鍵・hpb_id・src_ref・埋めたい欄）を最大20件作る。
2. `_lbTrialWithLock` の中：`_lbTrialLogT()` でシートを**読み直す**。候補ごとに trial_id → hpb_id → src_ref の順で探す。
   - 在れば空の欄だけ埋める（人・今の処理が書く欄＝trainer_id・start_at・end_at・attended・outcome とその周り・person_key は触らない）。空かどうかはこの読み直しで決める（ロックの外の読みで上書きしない）。
   - 無ければ作る。
3. 同じロックの中で、行を書き終えた**後に** `LB_TRIAL_BACKFILL` の印（段・月・行）を進める。
4. 2 と 3 の間で落ちた（時間切れ・例外）→ 印は前のまま＝次の回に同じ20件をやり直す。2 で全部見つかるので行は増えない（I-TRU41）。
- 途中で招待・枠を作る・Web・見回りが同じ予定の行を作った場合：それらも同じロックの中で `_lbTrialFind` してから書く（I-TRI11）。先に書いた方の行が残り、後の方は「在る」として空の欄だけ埋める。
- 一意の制約がシートに無いことの見張り：日次点検に `trial_dup_key`（同じ trial_id・同じ hpb_id・同じ src_ref の行が2つ以上）を足す（warn・件数だけ）。

### R-6. S3 との順序の門（中6）
- 遡りの1回の入口で次を全部満たすときだけ入る。満たさなければ入らず理由を数える（`gate:<理由>`）：
  1. `_lbResvMode()` が `ledger` か `d1`（`freeze`＝切り替えの途中・記録と合わない、は入らない）
  2. d1 のとき：拾い役（outbox）の残りが0。読み方は S3 の拾い役が持つ数の記録を使う（**どの Property／窓口で読めるかは未確認**。実装の前に設計105 の拾い役のコードで確かめ、読めなければ遡りは d1 の間は止める＝倒れる向き）
  3. 遡りが読む予定は「今 − 7日」より前に始まるものだけ（§5-1）。S3 が作る・消す・置き換える予定は今と未来の予約で、7日より前の予定に拾い役が当たるのは job が7日以上残った場合だけ＝2 の門で止まる
- 遡りは予定を作らない・消さない・書き換えない（読むだけ）。S3 の予定の印（lbrid）のある予定も、題が体験なら他と同じく行を作る（trial_id は予定 ID）。

### R-7. 遡った分を送らない（中7）
- 塞ぐ所は3つ：①`_lbTrialReply` の入口 ②結果の知らせの作業を作る所（`lbTrialNoticeStage` の行の繰り返し・15315〜15323） ③送る直前の読み直し（`_lbTrialNoticeTarget`・15287〜）。どこも `backfill_run` が空でない行・trial_id が `H`／`S` で始まる行は対象にしない（`skipped(backfill)` を数える）。
- 検査：遡りの行の開始を「今日」にして（7日の範囲の守りを外した状態で）も知らせ・返答が出ないこと（I-TRU32 の検査に足す）。

### R-8. P1 の表現（中8）
- §2-3 に反映した。§10 の敵対的レビューは CEO が改訂2 を見て行う。

### R-9. 既存の不具合（事実）と別の小さい PR の案
**事実（main 0075523）**
- 前日メール `sendReminderMails`（コード.js 1099〜1194）が送る相手を選ぶ条件は「メールが空でない」（1123）と「予約日時が明日」（1132）の2つだけ。
- Reservation シートの列は15列（コード.js 866〜870）で、**取り消しの印の列は無い**。このシートを書くコードは `recordReservation` の追記（885）だけで、取り消しで行を直す・消すコードは無い（`'reservations'` を開くのはコード.js 864・872・1102 だけ）。
- LP の体験の取り消しは、B1 の予定を消すこと（人の手・結果の入力の「来なかった」＝F6）で起きる。シートは知らない。**よって、取り消した方にも前日メールが届く**（人が手でシートの行を消していれば届かないが、その運用があるかは未確認＝§14 U-11）。
- 送るたびに `Logger.log('リマインド送信: ' + 氏名 + ' / ' + メール)`（1189）。実行ログはスクリプトの編集者が読める。
- ロック・送った印が無い（高4）。

**案（段D を待たず・別の小さい PR・顧客に届くので関門①②③）**
| 案 | 中身 | 変える面積 |
|---|---|---|
| X1（推奨） | 送る前に、その行の開始時刻の B1 の予定（題が体験・説明欄の `TEL：` が同じ電話）が在るかを見て、無ければ送らない（`skipped(no_event)` を数える）。Logger は件数だけにする。同じ日に2回走ったら2回目は送らない（Script Property に送った日を `sending` で先に置く＝R-4 の簡易版） | sendReminderMails だけ |
| X2 | 取り消しの印の列をシートに足し、取り消す人が付ける | 人の手順が増える・付け忘れで同じことが起きる |
- X1 は予定が見つからないとき「送らない」に倒れる。予定の題を人が書き換えた・電話が説明欄に無い古い予定は送られなくなる＝**その件数を毎回数えてオーナーに出す**（倒れた回数と母数）。

### 改訂2 で足した未確認
- 拾い役の残りを GAS から読む方法（R-6 の2）
- 専用カレンダーの共有の確かめ方（§14 U-9）
- 人が Reservation シートの行を並べ替え・消すか（§14 U-10・U-11）

## 改訂3（2026-12-24・関門① 2周目〔Codex・read-only〕と CEO の裁定）
2周目の判定：中5・中7・中8 は塞がった。高1〜4・中6 は残り、改訂2 で新しい穴が入った。以下はコードで確かめてから直したもの。却下した指摘は無し。

### 指摘ごとの対処
| # | 指摘 | 確かめたこと | 対処 |
|---|---|---|---|
| 1 重大 | 既存の行に予約ID を後から付けるとき、3つの値の一致だけだと並べ替え・削除・同じ値の行で誤った行に付ける | 当たる。Reservation シートは人が画面で直せ、ScriptLock は人の編集を止めない（ロックは GAS の実行どうしだけ）。3つの値が同じ2行は区別できない | R3-1（全行の写し・全列で1行だけ・写しの後に変わったら丸ごと止める・書いた後の読み直し・付けられない行はオーナーへ） |
| 2 重大 | cust_tag（かなの HMAC）＋30分で別人を「変更」として結ぶ経路が残る | 当たる。かなは同姓同名・表記の揺れで一致も不一致も起きる | R3-2（自動の結び付けをやめる・cust_tag と HPB_CUST_TAG_SECRET を削る・取り消しは予約番号が同じ行だけ・候補は件数だけ） |
| 3 重大 | LB_TRIAL_KEY_SECRET が無い・失われたとき | 当たる。改訂2 は「止まる」だけで、気づく仕組みと作り直しの手順が無かった | R3-3 |
| 4 重大 | sent と届いたことは一致しない・stuck の解き方が無い | 当たる。`GmailApp.sendEmail` は受け付けて戻るだけで、届いたかは返さない（コード.js 1180〜1186 も戻り値を見ていない）。さらに、翌朝に送り直すと前日の知らせが体験の当日に「明日は…」で届く | R3-4 |
| 5 中 | S3 の門で「残り0」を読む口が無い | 当たる。Worker `outboxRoute`（worker/src/routes/resv-outbox.js 55〜）は pending か期限切れの running を選ぶと、その場で `status='running'`・lease_token を書く（同 59・72〜74）＝読むと借りてしまうので確認に使えない | R3-5（門をやめて範囲で分ける） |
| 6 | changed と replaced_by の書く順の原子性 | 2 の裁定で自動の結び付けをやめたので不要 | R3-6 |

### R3-1. 既存の行に予約ID を付ける（R-1 の「既存の行」を置き換える）
1. `_lbTrialWithLock`（ScriptLock＝makeReservation の追記も止まる）の中で、Reservation シートの**全行・全列**を1回読む（写し）。行数 n と、全行の値をつないだ SHA-256（行の内容の照合だけに使い、記録には残さない）を持つ。
2. 写しの中で `予約ID` が空の行ごとに、ID 以外の全列の値の組を作る。**同じ組が写しの中に1行だけ**のときに候補にする。2行以上ある組は付けない（`stampDup` を数え、行番号を一覧に入れる）。
3. 書く直前に、同じロックの中で行数と全行のハッシュを読み直す。**どちらかが写しと違えば、その回は何も書かずに止める**（`stampChanged`。人が画面で直している最中など）。次の回に最初からやり直す。
4. 同じなら、候補の行の `予約ID` のセルにだけ書く（1行ずつ・その行の ID 以外の列は触らない）。
5. ★改訂4 R4-1 で置き換え：書いた後に読み直し、1行でも違えば競合としてその回を丸ごと失敗にし、オーナーへ知らせて止まる（自分の値以外は消さない・自動で再開しない）。
6. 付けられなかった行（2の重複・5の取り消し）は trial_log に行を作らない。遡りの結果に「付けられなかった行 n（行番号の一覧）」を出し、**オーナーが先に見る一覧**（遡り分の画面の上の「台帳で確かめる行」）へ回す。オーナーがシートを直すと、次の回に付く。
- 行番号は個人情報ではない。一覧に氏名・電話を出さない。
- 人の編集を止める手段は無い（シートの保護は今の運用を変えるので使わない）。3の読み直しと5の確かめで、誤った行に付いた ID を残さない。

### R3-2. HPB の取り消し（R-2 を廃止して置き換える）
- 受け取りの履歴から `cust_tag` を削る。HPB の GAS の秘密 `HPB_CUST_TAG_SECRET` と `hpbCustTagSecretInit()` も削る（秘密は予約の GAS の `LB_TRIAL_KEY_SECRET` の1つだけ）。
- 取り消し：hpb_receipts の `cancel` は、**同じ予約番号の行（hpb_id が同じ）だけ**を attended=cancelled にする（行が無ければ `H` の鍵の cancelled の行を作る）。別の予約番号の行には何もしない。
- 時間変更の候補：取り消し C に対して、同じ担当姓（指名なしは両方とも空）・同じ種別・受け取りの時刻の差が30分以内の新しい予約が1件以上あれば、C の行に `cancel_kind=maybe_changed`。それ以外は `cancel`。**行どうしは結ばない**（replaced_by の列は作らない）。
- 数値：来店の分母は有効な行だけ（cancelled は入らない＝今のまま）。取り消しの件数は `cancel` と `maybe_changed`（「取り消し（変更の可能性あり）」）を分けて出す。契約率・来店率は崩れない（取り消しは分母の外）。

### R3-3. 秘密の鍵が無い・失われたとき
- 鍵を作る処理（HPB の取り消しだけの行＝段B・遡り＝段C）は、`LB_TRIAL_KEY_SECRET` が無い・空・読めないとき、H・S の行を書かずに止まり `no_secret` を数える（予定 ID の行は今どおり作る＝鍵が要らない）。
- 日次点検に `trial_key_secret_missing`（warn）：H・S の鍵を作る処理が有効（`LB_TRIAL_HPB` か `LB_TRIAL_BACKFILL_ON` が on）なのに秘密が無いとき。同じ日にオーナーへ知らせ（既存の `_lbAlertEmail`・1日1回・固定の文）。
- 作り直し：`lbTrialKeySecretInit()` は、秘密が無く**かつ trial_log に H・S の行が1つも無い**ときだけ作る（初回）。H・S の行が在る（＝前に秘密があった）のに無いときは作らずに断る（`SECRET_LOST`）。オーナーが判断した後に、別の関数 `lbTrialKeySecretRecreateAfterOwnerDecision()`（エディタから・値を出さない）で作る。
- 作り直しても二重にならない理由：H・S の行は必ず hpb_id／src_ref を持ち（持たない行は作らない）、全部の書き手が先に hpb_id／src_ref で探す。見つかれば既存の行（旧い鍵の trial_id のまま）を使い、鍵を作り直して付け替えることはしない。新しい鍵は、新しく作る行にだけ使う。
- 検査（`gas-trial-backfill.test.js`）：①秘密が無い → H・S の行が0・`no_secret`・日次点検の warn ②H・S の行が在る状態で秘密を消す → Init が `SECRET_LOST` で断る ③秘密を作り直して遡りと HPB の取り込みをもう一度走らせる → 行数が変わらず、既存の行の trial_id も変わらない ④壊す：先に hpb_id／src_ref で探す行を外す → ③で行が増えて落ちる。

### R3-4. 前日の知らせの「送った」と stuck の解き方
- **定義**：sent＝Gmail が受け付けた（`sendEmail` が例外なく戻った）。届いたこと（相手の受信箱に入ったこと）は分からないし、記録しない。画面・日次点検の言葉も「送った（受け付け）」にする。
- stuck の解き方：
  1. 同じ回（9時台）：stuck が出たらすぐオーナーへメール（件数と、体験の日時・担当だけ。氏名・宛先は出さない）。この時点なら体験は明日＝手で連絡が間に合う。
  2. 翌朝9時台の回の最初に、残っている stuck の一覧をオーナーへ（同じ形）。
  3. オーナーが選ぶ関数 `lbTrialRemindStuckResolve(noticeKey, choice)`（作業依頼かエディタ）：`sent`（送った扱い＝もう送らない）／`resend`（`<鍵>|resend` の1件だけ作って送る。**体験の日の前日のうちだけ**。当日以降は断る＝「明日は…」の文が当日に届くのを防ぐ）／`expire`（送らないで閉じる）。選んだ時刻と選んだ人を記録の列（今の resend_at・resend_by・closed_by・closed_at）に残す。
  4. 見張り：stuck のまま3日を過ぎたものは日次点検 `trial_remind_stuck_old`（warn・件数だけ）。
- **既存の不具合の小さい直し（R-9 の X1・別の PR・段D を待たない）でも同じ状態を使う**：まだ trial_log の行が無い経路なので、鍵は `rsv|<体験の日>|<シートの行番号>|<記録日時の文字>`（個人情報を含まない）。状態は Script Property `LB_REMIND_STATE_<yyyymmdd>`（7日で消す）に `{鍵: {s: sending|sent|stuck|skipped|expired, at}}`。流れ・stuck の扱い・オーナーの選ぶ関数は上と同じ（関数は X1 の PR に入れる）。

### R3-5. S3 との順序：門をやめて範囲で分ける（R-6 を置き換える）
- 遡りが触る予定の上限＝**min(今 − 7日, `LB_TRIAL_BF_UNTIL`)**。`LB_TRIAL_BF_UNTIL` は S3 の切り替えの開始の時刻（ミリ秒・Script Property 1つ）。**空・数でないときは遡りは止まる**（`gate:no_until` を数える）。台帳（Reservation シート）の行も、予約日時がこの上限より前の行だけを扱う。メールの段も同じ上限（予約の開始の時刻で）。
- 切り替えの後の体験が今の経路で入るか（該当行で確かめた）：
| 経路 | d1 の後の作り | trial_log に入るか | 根拠 |
|---|---|---|---|
| LP | d1 の分岐（コード.js 763〜768）でも ledger の分岐でも、その後に `_lbTrialOnWeb(..., _b1Ev)`（785） | ○（LB_TRIAL_LOG が on のとき） | コード.js 762〜785 |
| 枠を作る | d1 の分岐（LineBooking.js 8799〜8803）でも else でも、その後に `_lbTrialOnAdmin`（8809） | ○（体験かつ LB_TRIAL_LOG が on のとき・8796） | LineBooking.js 8796〜8809 |
| 招待 | 確定で `_lbTrialRowPut`（route invite）を LB_TRIAL_LOG に関係なく書く | ○ | LineBooking.js 14824〜14828 |
| 見回り | 過去7日〜先60日の `[RESERVED] 体験|カウンセリング_…` の予定 | ○（LB_TRIAL_LOG が on・since より後） | 15225〜15247 |
| HPB | 段B（`LB_TRIAL_HPB`）の見回り | 段B を on にした日の7日前から | §4-3 |
| カレンダーへの直接入力で `[RESERVED]` の無い題 | 段B の `LB_TRIAL_WIDE` | 同上 | §4-4 |
- **前提が成り立たない場合**：①LB_TRIAL_LOG が off の期間（本番の値は未確認＝U-6）がある → LP・枠を作る・見回りの行ができない ②段B を切り替えから7日より後に on にした → その間の HPB と `[RESERVED]` の無い直接入力が見回りの窓から外れる。どちらも遡りの範囲の外なので、**日次点検に `trial_post_cutover_gap`（warn）**：切り替えの開始〜今−7日の B1 の体験の予定（広い読み）のうち trial_log に行が無いものの件数。対処（切り替えの後の分にも遡りを広げるか）は CEO が件数を見て決める。
- 手順に入れること：S3 の切り替えの前に U-6（LB_TRIAL_LOG・RESULT が on）を確かめる。段B は切り替えから7日以内に on にする。
- これで、遡りは S3 が作る・消す・置き換える予定（切り替えの後に Worker の確定で作る予定・拾い役が当てる予定）に触らない。

### R3-6. changed と replaced_by の原子性が不要になった理由
- 2周目の指摘（旧い行に changed を書くのと新しい行の replaced_by の順序）は、R-2 の自動の結び付けがあるときだけの問題。R3-2 で結び付けをやめ、`replaced_by` の列も作らない。maybe_changed は1つの行に付ける印で、ほかの行を書き換えない＝1行の書き込みで終わる（I-TRI11 の同じロックの中）。だから順序の問題は起きない。

### 改訂3 で変わる未確認・オーナーの操作
- 未確認：U-6（本番の LB_TRIAL_LOG・RESULT の値）は「切り替えの前に確かめる」に格上げ。S3 の切り替えの開始の時刻をどこから取るか（LB_RESV_CUTOVER の記録に時刻が在るかは未確認）＝在れば写す・無ければオーナーかその担当が入れる。
- オーナーの操作：HPB の GAS の秘密は無くなった。`LB_TRIAL_BF_UNTIL` を入れる1回が増えた（§13）。

## 改訂4（2026-12-24・関門① 3周目〔未通過〕と CEO の裁定）
3周目で設計として残った穴6つ。全部コードか改訂3 の文で確かめて当たっていた。却下は無し（「実装はまだ」は数えない＝コーディネーター）。

### 指摘ごとの対処
| # | 指摘 | 確かめたこと | 対処 |
|---|---|---|---|
| 1 | 予約ID の後付けで、人が ID の欄を別の値に変えると「自分の ID だけ消す」では残る | 当たる。R3-1 の5は「自分の値のときだけ消す」＝人が書き換えた値と、誤った行に付いたまま気づかない組み合わせが残る | R4-1 |
| 2 | 「H／S の行が無い＝初回」は行が消える・壊れると初回と取り違える | 当たる。R3-3 の Init の判定は trial_log の中身に頼っていた。シートは人が消せる | R4-2 |
| 3 | 送り直しの期限があいまい | 当たる。R3-4 は「前日のうち」とだけ書き、時刻の基準・判定の時点が無かった。GAS の Date は UTC の時刻で、日付の比較は JST の文字に直す必要がある（今の `_lbTrialYmd` を使う） | R4-3 |
| 4 | X1 の状態を Script Property に置くと容量の上限・数が多い／鍵に行番号を入れると並べ替えで別の予約に当たる | 当たる。Script Property は1つの値に上限がある（9KB）。行番号は並べ替えで変わる（R3-1 の前提と同じ）。プロパティの画面が読み取り専用になっていることは CEO の情報（私の手元では確かめられない） | R4-4 |
| 5 | LB_TRIAL_BF_UNTIL のおかしな値 | 当たる。R3-5 は「空・数でない」だけで、0・負・未来を min() が黙って通す | R4-5 |
| 6 | 切り替えの後の経路の漏れ | 当たる。LP は `try { … _lbTrialOnWeb(…) } catch (eTrial) {}`（コード.js 785）、枠を作るは `try { _lbTrialOnAdmin(…) } catch (eTr) {}`（LineBooking.js 8809）で、外側の catch が空。中の関数は例外とロックの取り損ねを `_lbTrialStatAdd('route','fail'|'busy')` で数える（14616・14618・14637・14639）が、その数は日次点検 `lbTrialDailyCheck` に出ていない（出しているのは recon の added だけ・15705）。記録が off・予定が無い（`!b1Event`）は数えずに false を返す（14606・14624）。見回りの起点 `since` は `lbTrialLogSetOn` が最初に on にした時刻（14421）で、off にしても記録が残らない（`lbTrialLogSetOff` 14424 は消すだけ） | R4-6 |

### R4-1. 予約ID の後付けの競合（R3-1 の5を置き換える）
- 書いた後に、同じロックの中で全行を読み直す。次のどれか1つでもあれば**競合としてその回を丸ごと失敗**にする：①ID を書いた行の ID 以外の列が写しと違う ②ID を書いた行の ID の欄が自分の書いた値でない ③行数が写しと違う。
- 失敗のとき：**どの値も消さない**（自分の書いた値も残す＝人が直した可能性があり、消すと人の直しを壊す）。`LB_TRIAL_BACKFILL.state='conflict'`・競合の行番号の一覧（行番号だけ）を残し、オーナーへ知らせて止まる（`_lbAlertEmail`・固定の文と件数）。
- 自動では再開しない（遡りの見回りは state=conflict の間は入らない）。オーナーがシートを確かめた後に `lbTrialBackfillResumeAfterOwnerCheck()`（エディタか作業依頼）で再開する。再開は写しを取り直すところから。
- 検査：①写しの後に1行足す → 何も書かない ②書いた直後に人が ID を別の値に変えた状態を作る → conflict・その値も自分の値も消えていない・state=conflict・知らせ1通 ③conflict の後に見回りが来ても入らない ④Resume の後に最初からやり直して付く ⑤壊す：②の判定を外すと conflict にならず落ちる。

### R4-2. 秘密の鍵の作り方と止まり方（R3-3 を置き換える）
- 鍵を作るのは**オーナーが明示的に実行する初期化の関数 `lbTrialKeySecretInit()` だけ**。遡り・HPB の取り込み・ほかのどの処理も鍵を作らない。
- 初期化：①`LB_TRIAL_KEY_SECRET_AT`（作った時刻の印・別のプロパティ）が在れば、鍵が在っても無くても作らない（鍵が無ければ `SECRET_LOST`・在れば `ALREADY`）②印も鍵も無ければ、鍵を乱数で作り、印に作った時刻を書く。値は Logger・戻り値に出さない。プロパティが読めない（例外）ときは何もしない（`UNREADABLE`）。
- 作り直し：オーナーが判断した後だけ、`lbTrialKeySecretRecreateAfterOwnerDecision()` で作る。印には作り直した時刻と回数を残す（`{at, n}`）。H・S の行は hpb_id／src_ref で先に探すので、作り直しても二重にならず、既存の行の trial_id は変えない（新しい鍵は新しい行にだけ）。
- 使う側（鍵が要る処理）：読み取りを `存在しない（null・空）` と `読めない（例外）` に分け、どちらも H・S の行を書かずに止まる（数える鍵は `no_secret`・`secret_unreadable`）。予定 ID の行は今どおり作る（鍵が要らない）。
- 日次点検：`trial_key_secret_missing`（鍵が要る処理が on で、鍵も印も無い＝NONE）・`trial_key_secret_bad`（印だけ在る＝SECRET_LOST・読めない＝UNREADABLE・改訂5 で KEY_WITHOUT_MARK も）を warn。★`trial_key_secret_unreadable` は廃止（trial_key_secret_bad に統一・改訂5 の後の関門①5周目の条件）。同じ日にオーナーへ知らせ（1日1回）。
- 検査：①鍵も印も無い → 遡りは書かず no_secret・warn ②Init で作る → 印が付く ③鍵だけ消す（印は在る）→ Init が SECRET_LOST・遡りは止まる ④H・S の行を全部消し、鍵と印も消した状態で Init → 作れる（印が無い＝本当の初回と区別できないが、この状態は人が鍵と印を両方消した時だけ。そのとき行は hpb_id／src_ref で探すので二重にならない）⑤プロパティの読み取りを例外にする → secret_unreadable で止まる・Init も UNREADABLE ⑥作り直して遡りと HPB の取り込みを再実行 → 行数と既存の trial_id が変わらない。壊す：⑥で hpb_id／src_ref の探しを外すと行が増えて落ちる。

### R4-3. 送り直しの期限（R3-4 の3を詳しくする）
- 体験の日 D＝体験の開始の JST の日付（`_lbTrialYmd(start_at)`・yyyy-MM-dd）。送り直しを受け付けるのは、JST の今日（`_lbTrialYmd(now)`）が **D の前日（`_lbTrialAddDays(D, -1)`）と同じ日のときだけ**＝前日の 00:00:00〜23:59:59（JST）。
- 判定は2回：①オーナーが `lbTrialRemindStuckResolve(key, 'resend')` を実行した時（外れれば EXPIRED で断り、何も作らない）②`<鍵>|resend` の作業を送る直前（ロックの中で sending に取る時）。日付をまたいでいたら EXPIRED（status=expired・送らない）。
- 検査（時計を差し替える）：①前日 23:59:59 JST に解く → 受け付け・送る ②当日 00:00:00 JST に解く → EXPIRED ③前日 23:59:59 に解き、送る直前が当日 00:00:00 → EXPIRED・送らない ④2日前に解く → EXPIRED（前日ではない）。UTC の日付で比べる形に壊すと①か②で落ちる。

### R4-4. X1 の状態の置き場所と鍵（R3-4 の X1 の段を置き換える）
- 状態は同じスプレッドシート（`SETTINGS.SPREADSHEET_ID`・Reservation シートと同じブック）の新しいシート `remind_log` に**追記だけ**で置く。予約の GAS は既に spreadsheets の権限でこのブックを書いている（コード.js 863〜885）＝権限は増えない。
- 列：`key`・`state`（sending／sent／stuck／skipped／expired／dup）・`at`・`why`（理由の鍵）・`by`（自動／オーナー）。氏名・メール・電話は書かない。今の状態＝同じ key の最後の行。
- 鍵＝`<予約日時 yyyy-MM-dd HH:mm>|<記録日時 yyyy-MM-dd HH:mm>`（シートが日付型で返すときは JST の文字に直す）。**行番号は使わない**。個人情報を含まない。
- 同じ鍵の Reservation の行が2つ以上あれば、どちらにも送らず `dup` を1行追記し、オーナーへ知らせる（件数と鍵の日時だけ）。
- 流れは R-4 と同じ（ロックの中で、その鍵の最後の行が無いときだけ sending を追記→ロックの外で送る→sent／stuck を追記）。7日より古い行は消さず、読むときに `at` が直近の範囲（9日）の行だけを読む（シートの最後から逆に読み、範囲を出たら止める）。
- 行が増え続ける：1日数件の見込み（LP の体験の数）。年に数千行で、逆に読んで範囲で止めるので読みの時間は伸びない。消さないので記録として残る。

### R4-5. LB_TRIAL_BF_UNTIL の検め（R3-5 の値の扱いを置き換える）
- 形：ISO 8601（`2027-01-12T22:00:00+09:00` の形）の文字。読むときに `new Date()` で解析し、次のどれかなら**遡りは止まる**（`gate:bf_until_bad`）・日次点検 `trial_bf_until_bad`（warn）：空・解析できない・0 以下・今より後。**min() で丸めない**（おかしな値のまま範囲を決めない）。
- 入れ方：`lbTrialBfUntilSet(iso)`（レビュー済みの関数・作業依頼かエディタ）だけが入れる。既に値があれば断る（`ALREADY`）。値が切り替えの記録 `LB_RESV_CUTOVER` に時刻として在るかは未確認（在れば、関数は入れる前にその時刻との差が1時間以内かを見て、外れれば断る）。直すときはオーナーが `lbTrialBfUntilClearAfterOwnerDecision()` の後にもう一度入れる。

### R4-6. 切り替えの後の経路の漏れ（R3-5 の「前提が成り立たない場合」を詳しくする）
**① 握りつぶしをやめる**
- コード.js 785 と LineBooking.js 8809 の空の catch を、`_lbTrialStatAdd('route', 'outer_web')`／`'outer_admin'` に替える（予約の結果は今どおり変えない）。
- 作る関数の中（14604〜・14622〜）で数えていない2つも数える：記録が off（`off_web`／`off_admin`）・予定が無い（`no_ev_web`／`no_ev_admin`）。今の `fail`・`busy` も経路ごとに分ける（`fail_web` 等）。
- 日次点検 `trial_route_fail`（warn）：前日の `outer_*`・`fail_*`・`busy_*`・`no_ev_*` の合計が1以上。`off_*` は LB_TRIAL_LOG が off の日の数として info（下の③）。

**② trial_post_cutover_gap の数え方**
- 範囲（★改訂5 R5-3 で改めた）：予定の開始が `LB_TRIAL_BF_UNTIL` の時刻**以後**で、今 − 7日より前（時刻で比べる・日に丸めない）。集計の表示だけ JST の日ごとに分ける。日次点検は直近35日だけを毎日、全部の範囲は月曜だけ（日次点検の4分の予算＝I-H36）。
- 日 d ごとに：E(d)＝B1 の d の予定のうち、題を広い読み（§4-4）で読んで体験の種別（体験・[RESERVED]体験・HPB体験・カウンセリング）のもの（`[TEST]`・`ブロック_` は除く）の**予定 ID の集合**。L＝trial_log の trial_id の集合。**gap(d)＝E(d) から L に無い ID の数**（件数の引き算ではない＝消えた予定の行や cancelled の行が数を打ち消さない）。HPB（題が HPB体験）と、それ以外に分ける。
- 出すもの：`trial_post_cutover_gap`（warn・gap の合計・HPB とそれ以外の内訳・日の数）。日ごとの内訳は日付と件数だけ（ID・題は出さない）。反対向き（trial_log の行で予定が無く cancelled でもない）は `trial_row_without_event`（info）。
- 検査（`gas-trial-sweep.test.js`）：G1 予定に行が無い → gap 1 ／ G2 予定が消えて行が cancelled → 打ち消さず gap 0・反対向き 0 ／ G3 別の日の行は数えない ／ G4 `[TEST]`・`ブロック_招待の仮押さえ` は数えない ／ G5 HPB は内訳を分ける ／ G6 範囲の外（今−7日より後）は数えない。壊す：集合の差を件数の引き算に替えると G2 で落ちる。

**③ LB_TRIAL_LOG が off だった期間**
- 今の作り：off にしても記録が残らず、`since` は最初に on にした時刻のまま（14421・14424）。見回りは on に戻った後に過去7日しか見ない＝off の間の予定は、7日より前なら行が無いまま。
- 足すもの：`lbTrialLogSetOn`／`lbTrialLogSetOff` が、on／off の時刻を `LB_TRIAL_LOG_HIST`（直近20件・時刻と on/off だけ）に足す。プロパティの画面から直接変えた場合は残らない＝日次点検が毎回 LB_TRIAL_LOG の値を見て、前回と違えば `HIST` に「点検が見た変化」として足す（1日の粒度）。
- 扱い：off の日の gap は②の数に入れ、内訳に「off の日の分」を出す。切り替えの後の off の期間を埋めるかどうか（遡りの上限をその期間だけ広げる）は CEO が件数を見て決める。広げる場合は範囲を引数で受ける別の実行（`lbTrialBackfillRange(fromIso, toIso)`・オーナーが実行・S3 の予定の印 lbrid の在る予定は行を作るだけで、予定には触らない）にする。今は作らない（案として残す）。

### 改訂4 の後に残る未確認
- `LB_RESV_CUTOVER` の記録に切り替えの開始の時刻が在るか（R4-5）
- Script Property の数と画面の状態（CEO の情報・私の手元で確かめていない）
- 改訂4 で足した日次点検の key（trial_key_secret_missing・trial_key_secret_bad〔旧 trial_key_secret_unreadable は廃止〕・trial_bf_until_bad・trial_route_fail・trial_post_cutover_gap・trial_row_without_event・trial_remind_stuck_old）は、振り分け表 `ops/booking-health-triage.md` と `LB_TRIAGE`（LineBooking.js 3863 付近）に同じ実装で足す（足さないと B に落ちる＝I-H10）。

## 改訂5（2026-12-24・関門① 4周目と CEO の裁定）
3周目の6件は塞がった。4周目で出た5件はどれも当たっていた（却下なし）。

### 指摘ごとの対処
| # | 指摘 | 確かめたこと | 対処 |
|---|---|---|---|
| 1 重大 | remind_log の sending が、落ちたまま永久に残る | 当たる。R4-4 は「流れは R-4 と同じ」とだけ書き、R-4 の6（10分で stuck）を remind_log で誰がするかが無かった。追記だけの表なので、後続の行が来なければ最後の行は sending のまま | R5-1 |
| 2 重大 | 鍵があり印だけが無い状態 | 当たる。R4-2 の初期化は「印が在れば断る・印も鍵も無ければ作る」で、鍵だけ在るときを決めていなかった（作れば上書きになる） | R5-2 |
| 3 高 | 切り替えの境が JST の日に広がっている（改訂4 R4-6 ② の範囲） | 当たる。「LB_TRIAL_BF_UNTIL の JST の日 〜」は、切り替えの日の切り替えより前の予定を漏れの検査に入れ、遡りの「時刻より前」とも重なる | R5-3。§5-1・R4-6 ②・I-TRU42 を時刻の厳密な比較に改めた |
| 4 高 | 予定ごと消えて trial_log にも無い体験は漏れとして見えない | 当たる。R4-6 ② の集合は「今ある B1 の予定」から作るので、消えた予定は集合に入らない | R5-4（材料ごとの限界と差の検査） |
| 5 中 | 新しい日次点検の鍵の振り分けが無い | 当たる。改訂4 は「足す」とだけ書いた。振り分け表の区分は A／A→B／B／C／info（`ops/booking-health-triage.md` 冒頭） | R5-5（表と文言） |

### R5-1. sending が残ったとき（remind_log・trial_notices の両方）
- 見つける場所：①送信の回（9時台の前日の知らせ・X1 と段D の両方）の最初 ②日次点検（7時）。
- 判定：鍵ごとに最後の行を見て、`state=sending` で `at` が10分より前、かつその後に `sent`・`failed`・`stuck` が無い → ロックの中で読み直し、まだ同じなら `stuck`（why=`sending_timeout`・by=自動）を1行追記する。
- 同じ鍵を二度 stuck にしない：追記の前に、ロックの中でその鍵の最後の行が今も sending かを見る。stuck が既にあれば何もしない（2つの見つける場所が重なっても1行）。
- stuck の後は R4-3 の解き方（同じ回にオーナーへメール・翌朝の一覧・［送った扱い］［送り直す（前日のうちだけ）］［期限切れ］・3日で warn）。
- trial_notices（段D）は今の I-TRI20（sending のまま10分で stuck）と同じ扱い。日次点検でも見るように足す（今は lbTrialNoticeStage の中だけ＝15312〜15313）。
- 検査：S1 sending から11分・後続なし → stuck が1行 ／ S2 9分 → 何もしない ／ S3 送信の回と日次点検が同じ鍵を見る → stuck は1行だけ ／ S4 sending の後に sent がある → 何もしない。壊す：最後の行でなく最初の行を見る形にすると S4 で落ちる。

### R5-2. 鍵はあるのに印が無い（KEY_WITHOUT_MARK）
- 状態の表（使う側も初期化も同じ判定の関数 `_lbTrialSecretState()`）：
| 鍵 | 印 | 状態 | 使う側 | 初期化 `lbTrialKeySecretInit()` |
|---|---|---|---|---|
| 在る | 在る | OK | 使う | ALREADY（何もしない） |
| 無い | 無い | NONE | 止まる（no_secret） | 作る（鍵と印） |
| 無い | 在る | SECRET_LOST | 止まる | 断る |
| **在る** | **無い** | **KEY_WITHOUT_MARK** | **止まる**（H・S の行を書かない） | **断る（今ある鍵を決して上書きしない）** |
| 読めない | — | UNREADABLE | 止まる | 何もしない |
- KEY_WITHOUT_MARK・SECRET_LOST・UNREADABLE は日次点検で warn（`trial_key_secret_bad`・状態の名前だけ）、同じ日にオーナーへ知らせる（1日1回）。
- 印を付け直すのはオーナーの判断の後に専用の関数 `lbTrialKeyMarkRestoreAfterOwnerDecision()` だけ（鍵には触らず、印に「付け直した時刻」を書く）。
- 検査：⑦鍵だけ在る → 遡りは書かず止まる・warn・Init は断って鍵の値が変わらない ⑧Restore の後に OK になり、既存の行の鍵で同じ行が見つかる。壊す：Init が KEY_WITHOUT_MARK で作り直す形にすると⑦で落ちる。

### R5-3. 切り替えの境は時刻で厳密に
- T＝`LB_TRIAL_BF_UNTIL` を解析したミリ秒。予定の開始 s について：**s < T かつ s < 今−7日 → 遡り**／**T ≤ s かつ s < 今−7日 → 漏れの検査**／s ≥ 今−7日 → どちらでもない（今の見回りの窓）。同じ予定が両方に入ることも、どちらにも入らないことも無い。
- 台帳（Reservation シート）の行は予約日時、HPB のメールは予約の開始の時刻で同じように分ける。
- 日次点検の表示だけ JST の日ごとに分けて出す（境の日は「前」と「後」の両方に分かれて出ることがある）。
- 検査：①開始＝T ちょうど → 漏れの検査に入り遡りに入らない ②開始＝T−1ミリ秒 → 遡りに入り漏れの検査に入らない ③T と同じ JST の日の T より前の予定 → 遡り。壊す：T を JST の日の0時に丸めると③で落ちる。

### R5-4. 予定ごと消えた体験を材料ごとに拾う（既知の限界を含む）
| 経路 | 消えた予定を拾う材料 | 差の数え方（範囲は R5-3 の漏れの検査と同じ・時刻で） | 拾えるか |
|---|---|---|---|
| HPB | 受け取りの履歴（P1・create） | 履歴の予約番号（HPB体験）− trial_log の hpb_id | ○（段B の後。履歴は消えない） |
| LP | Reservation シート（R-1 の `予約ID`）・remind_log・D1 の bookings（kind=trial・channel 'trial'＝`_lbS3LpTrial` LineBooking.js 16893） | シートの予約ID − trial_log の src_ref。補助に D1 の trial（channel trial）の b1_event_id − trial_log | ○（シートの行は消さない＝コード.js に消す処理が無い・R-9） |
| 招待 | 券（entry_tickets・status used・trial_id） | 使った券の trial_id − trial_log | ○（券が正本） |
| 枠を作る | D1 の bookings（kind admin_hold・取り消しでも行は残る） | **切り替えの後に Worker が作った行**（origin worker）で book_type='体験' のもの（`makeAdminBooking` が `bookType: kind` を渡す＝LineBooking.js 8800・resv-ops.js holdRow の book_type）の b1_event_id − trial_log | ○（切り替えの後だけ）。切り替えの前に取り込んだ行（origin calendar）は book_type が空（booking-import.js 168）＝体験か分からない＝拾えない（遡りの範囲なので漏れの検査の外） |
| カレンダーへの直接入力 | 予定だけ | — | **×：予定ごと消えたら拾えない（既知の限界）** |
- 日次点検 `trial_post_cutover_gap` の内訳に、上の4つの差を足す（件数だけ）。
- 検査：M1 HPB の履歴に在って行が無い → 1 ／ M2 シートの予約ID に在って行が無い（予定は消えた）→ 1 ／ M3 使った券に行が無い → 1 ／ M4 admin_hold（体験・origin worker・cancelled）に行が無い → 1 ／ M5 admin_hold（origin calendar・book_type 空）は数えない。
- §14 に「既知の限界」として足す（下）。

### R5-5. 新しい日次点検の鍵の振り分け
担当は全部 CEO（区分 B・保全部隊の点検役が拾う）。届け先は今の日次点検のオーナーへのメール。★の付いたもの（顧客に届きうる）は、見つけた同じ回にもオーナーへメールする。
| key | 重さ | 区分 | 届け先 | ★同じ回のメール | 振り分け表に足す文言 |
|---|---|---|---|---|---|
| trial_key_secret_missing | warn | B | 日次点検のメール | ★ | 体験の記録の秘密の鍵が無い（H・S の行を書けず遡り・HPB の取り消しだけの行が止まっている）。作るのはオーナーの初期化の関数だけ |
| trial_key_secret_bad | warn | B | 同 | ★ | 秘密の鍵の状態が KEY_WITHOUT_MARK・SECRET_LOST・UNREADABLE（止まっている）。直すのはオーナーの判断の後の専用の関数 |
| trial_bf_until_bad | warn | B | 同 | | 遡りの上限（切り替えの開始の時刻）が空・日付でない・0 以下・未来＝遡りが止まっている |
| trial_route_fail | warn | B | 同 | | 体験の記録を作る処理（LP・枠を作る）が前日に失敗・ロックの取り損ね・予定なし |
| trial_post_cutover_gap | warn | B | 同 | | 切り替えの後の体験で trial_log に行が無いもの（予定の差・材料ごとの差の内訳） |
| trial_row_without_event | info | 記録 | — | | trial_log の行で予定が無く取り消しでもないもの |
| trial_remind_stuck_old | warn | B | 同 | ★（stuck になった回） | 前日の知らせが送ったか分からない（stuck）まま3日を過ぎた |
| trial_remind_dup | warn | B | 同 | ★ | 前日の知らせの鍵（予約日時｜記録日時）が同じ予約が2つ以上＝どちらにも送っていない |
| trial_backfill_conflict | warn | B | 同 | ★ | 台帳の予約ID の後付けで人の編集と競合し、遡りが止まっている（オーナーの確認の後に再開） |
| trial_dup_key | warn | B | 同 | | trial_log に同じ trial_id・hpb_id・src_ref の行が2つ以上 |
- `LB_TRIAGE`（LineBooking.js 3863 付近）に足す行の形：`trial_key_secret_missing: ['B', '体験の記録'], trial_key_secret_bad: ['B', '体験の記録'], trial_bf_until_bad: ['B', '体験の記録'], trial_route_fail: ['B', '体験の記録'], trial_post_cutover_gap: ['B', '体験の記録'], trial_row_without_event: ['info', '体験の記録'], trial_remind_stuck_old: ['B', '体験の記録'], trial_remind_dup: ['B', '体験の記録'], trial_backfill_conflict: ['B', '体験の記録'], trial_dup_key: ['B', '体験の記録']`。
- 振り分け表（`ops/booking-health-triage.md` の体験の記録の行の並び・105〜 付近）に `| key | 区分 | 上の文言 |` の形で同じ10行を足し、冒頭の数を直す。`self-heal-triage.test.js`（I-H10）が両方の一致を見る。実装は後（段B・C の実装と同じ変更）。

### §14 に足す既知の限界
- **カレンダーへ直接入力した体験で、予定ごと消えたもの**は、どの材料にも残らないので拾えない（遡りでも漏れの検査でも見えない）。
- 切り替えの前に作った「枠を作る」の体験は、D1 の行に体験の印（book_type）が無く、予定ごと消えたものは拾えない。

## 追記（2026-12-24・X1 の関門②）既知の限界
- X1（前日メール）は、送る前と送る直前（sending を取った後）の2回、B1 の予定（JST の分＋電話）を確かめる。LP の体験の予定を開始の前に消すのは人のカレンダーの画面だけで（予約 repo の gas/ で B1 の予定を消す関数は、会員の予約・枠を作る・招待・担当替え・S3 の拾い役・結果の入力〔体験の後〕で、Web の体験の取り消しは無い＝claude/remind-fix 18ba537 で確かめた）、ScriptLock の外。だから**直前の確かめから Gmail の受け付けまでの間（1秒ほど）に消された分は送ってしまう**。ロックを持っても防げない。実装は予約 repo の claude/remind-fix（I-RM1）。

## 追記（2026-12-24・X1 の関門② 4周目）段D の案：remind_log の古い行を別のシートへ移す
- X1 は remind_log の末尾3000行を読み、すべて9日以内なら送らずに止まる（log_overflow・I-RM2 の限界2）。今の店では起きない（1日333行以上が要る）が、起きたら毎朝のメールに「止まり続けている（n 日連続）」が出る。
- 案：日次（lbNudgeDaily の末尾など既存のトリガーに相乗り）で、30日より古い行を `remind_log_archive` へ移す（写してから元を消す・ロックの中・移した行数を数える）。移すと行番号が詰まるので、X1 の回と重ならない時刻にする（X1 は9時台・移すのは深夜）。段D で trial_notices に移るときに要否を決める。


## 追記（2026-12-24・CEO 裁定）段C を切り替えの前に本番で走らせる（B1 の予定だけ）
**中身**：B1 の予定を最古の月から読み、体験の題（billing と同じ読み）の予定に trial_log の行を作る。遡りが直接書くのはシートの trial_log だけ（予定を作らない・消さない）。D1 へは今の写しの経路（lbTrialPushRows）で許可した列（D1_COLS）だけが届く（契約率が D1 の trial_log を読むため＝意図どおり。氏名・電話・HPB の予約番号は出ない）。予約の正本のモードが ledger のときだけ（`_lbResvMode`・S3 の担当の指示）。上限は `LB_TRIAL_BF_UNTIL`（時刻で厳密に・今−7日の境は使わない）。代わりに守り3つ（①知らせを作らない・送らない ②来なかったで予定を消さない・D1 を取り消さない・noshow_kept を付けない ③30日の自動の見送りを当てない）。遡った行はオーナーが先に見る（トレーナーの一覧に出さない）。入会の自動（auto_contract）は当てる（来店は人が入れ、入会は契約が根拠＝決定0314 と矛盾しない）。電話はシートの trial_log だけ（D1 へ送らない＝I-TRI7）。実装：予約 repo claude/trial-intake-a（MODEL I-TRU29・I-TRU31・I-TRU32・I-TRU41・I-TRU42）。

**後に回したもの（理由）**：予定ごと消えた LP の体験（S の鍵・決定0314-2 の「消えた LP は予約シートから入れる」）・Reservation シートの予約ID の列と読み（R-1・R3-1・R4-1）・HPB のメールからの組み立て直し（§5-4）・HPB の取り消しだけの行（H の鍵）。どれも契約率（入会÷来店）に効かない（消えた予定は取り消しか来なかったで、来店の母数に入らない）。秘密の鍵も使わない（指紋の鍵を作らない）。来店率を正しくする区切りで足す。

**走らせない時間（手順）**：1/7・1/8 の夜（本番での訓練）と 1/12 の夜（切り替え）の 23:30〜0:30 は、遡りも作業依頼も走らせない。手順＝その日の 23:00 までに `lbTrialBackfillSetOff()`（遡りのスイッチを off）にし、切り替えの記録が済んだ翌日に必要なら on に戻す（ふつうは 1/5 までに遡りは終わっている）。**コードで時間帯は止めない**：遡りは毎回の入口と、ロックを取るたびの中で `_lbResvMode() === 'ledger'` を確かめ、d1・freeze（読めない・切り替えの途中）なら書かない（検査 B20〜B22・B25）。訓練と切り替えはモードを ledger 以外にしてから始まる（設計105 §5-2・§5-4）ので、モードの判定で足りる。時間帯の判定を足すと、その時刻を2か所（設計105 と遡り）で持つことになり、日が動いたときに古い方が残る。遡りが直接書くのはシートの trial_log だけで、S3 の書き手の棚卸し（gas-resv-inventory.test.js）に入らない。

**関門②（2026-12-24）**：高1「遡った行が lbTrialPushRows で D1 に送られる」は却下（CEO）。理由＝契約率は D1 の trial_log を読むので、遡った行は D1 に届く必要がある＝意図どおり。送る列は D1_COLS の許可リストだけで、氏名・電話・HPB の予約番号は出ない。中1「LP の予約の応答が trial_log の記録の分だけ遅れうる」は受け入れ（前からある形・今回足したのは数えだけ）。気づき「makeAdminBooking が氏名を含む予定の題を実行ログに出す（8814）」は直した（固定の文と種別だけ・検査 L1）。

**遡りの日の手順の注意**：遡った行は写しで D1 へ送られるので、その日の日次点検で trial_push_many（1日500行超）が1回鳴ることがある。遡りの分なら問題ない。


## 追記（2026-12-25・オーナー決定・CEO 裁定）対象外（体験報酬なし）
**決定**：契約率に数えるのは、体験報酬を払う体験だけ。紹介の体験などは何月かまで題を「体験_担当_名前」で書いていたので、題からは見分けられない＝オーナーが1件ずつ見て直す。
**作り**（予約 repo claude/trial-excluded・MODEL I-TRU46〜I-TRU48）：
- 新しい列 `scope`（''／'excluded'）。D1 は migration 0060 の `ALTER TABLE … ADD COLUMN … CHECK (scope IN ('','excluded'))`（表の末尾）・trialSchemaOk・D1_COLS。シートは scope・scope_by（owner／auto_kind／auto_title）・scope_at（scope だけ D1 へ）。既存の列は使わない：outcome・attended・outcome_by には CHECK があり新しい値が入らない、kind に入れると元の種別が消え「判定できない予定」に入る、repair は招待の見回りが空に戻す列、cancelled は予定の取り消し・D1 の release につながる。
- 押せるのはオーナーだけ（結果のカードの［対象外（体験報酬なし）］・押すと一覧から消え5秒の［元に戻す］・下に畳んだ「対象外 n件」から［対象に戻す］）。結果の欄は変えない。
- 契約率は対象外を母集団・未入力・記録に無い体験・食い違いから外し、注記に「対象外（体験報酬なし） n件」。
- 自動（遡った行だけ）：カウンセリング＝auto_kind（billing の CONTENT_TYPES に無い＝体験報酬なし・新しい体験のカウンセリングの扱いは変えない）・予定の今の題が billing の報酬の種別（体験・[RESERVED]体験・HPB体験）でない＝auto_title（`lbTrialScopeAutoRun`・オーナーがエディタで1回）。オーナーの手が勝つ。「紹介」の字で自動にするのは作らない（題が「体験_…」なら billing は報酬を付けている＝題だけでは決められない）。
- 反映の順：migration と Worker（worker-deploy.yml が main への push で migration も流す）→ GAS・LIFF。移り変わりの間、受け口は scope の無い行も受ける。GAS の反映を確かめたら `TRIAL_SCOPE_TRANSITION` を false にする小さな変更を出す。

**関門②（2026-12-25）**：高「反映の順を逆にすると止まる」は手順で守る（受け入れ）。直した4点＝対象外の行は入会の自動（lbTrialDaily）でも結果の入力（trialResultSave＝SCOPE_EXCLUDED）でも結果を変えない／締めの明細の鍵で引く trial_log の読み（calc-inputs）も scope を読む／体験タブ（n_trial）の数字から対象外を外し件数だけ／前日のリマインド（lbTrialRemindTomorrow）を送らない。あわせて、自動の対象外はエディタから引数なしで lbTrialScopeAutoDry（数えるだけ）／lbTrialScopeAutoWrite（書く）を使い、lbTrialScopeAutoRun は引数が厳密に false のときだけ書く。


## 追記（2026-12-26・オーナー決定・CEO 裁定）体験の種別のタグ（［対象外］の二択を置き換え）
**タグ（オーナーが決めた7つ）**：LPの体験・HPB体験・その他の体験（体験報酬あり）／紹介の体験・招待・カウンセリング（なし）／体験ではない（数えない）。報酬なしは契約率に数えない。
**持ち方**：シートの trial_log に tag・tag_by（auto／owner）・tag_at。タグが正本で、scope（#177）はタグから作る値として残す（併用しない）。書く関数は `_lbTrialTagPut` の1つ（値を作るのは `_lbTrialTagFields`・`_lbTrialRowPut` は印の無い呼び手の tag・scope を断る）。D1 へ tag と channel（migration 0061・段A-3 で後に回した channel をここで送る）。流入元別の契約率は作らない（データが揃うところまで）。
**最初の値**：新しい行は推定（カウンセリング→カウンセリング〔新しい行にも＝12/25 の「新しい行は変えない」より優先・オーナーは選び直せる〕・招待→招待・HPB→HPB体験・LP（tr_ の紹介 URL も）→LPの体験・ほか→その他の体験・遡った行は今の題が招待なら招待・報酬の種別でなければ体験ではない）。今ある行は `lbTrialTagAutoDry`／`lbTrialTagAutoWrite`（引数なし）。オーナーが選んだ行は自動で変えない。#177 でオーナーが［対象外］を押した行は推測せず「タグ未選択」。
**数字への効き方（設計に残す）**：カウンセリング・招待・紹介の体験のタグの行は、契約率と**体験タブの数字からも外れ**「対象外（体験報酬なし） n件」に入る（12/25 の「数えるのは体験報酬を払う体験だけ」）。招待の体験（route invite）は推定が「招待」なので、体験タブの紹介者ごとの数・契約率から外れる＝オーナーが報酬ありとするなら「その他の体験」に選び直す。体験ではないは「体験ではない n件」に別に数える。
**CTO の判断（12-26・CEO の確認待ち）**：#177 の「対象外の行は一覧・知らせ・前日のリマインド・入会の自動・結果の入力から外す」をタグの報酬なしにそのまま当てると、招待の体験（推定が招待）の**お客様への前日のリマインドが止まり**、トレーナーの結果の入力も一覧から消える。だから外すのは「体験ではない」と「タグ未選択の対象外」だけにした（`_lbTrialHidden`）。報酬なしのタグは契約率と体験タブから外すだけ。
**画面**：結果のカードの名前の下に、オーナーにだけ今のタグの印（ゴールド・タグ未選択はコーラル）。押すと下から出る選択（報酬あり3つ／報酬なし・数えない4つの2段・各 44px 以上）→ 選ぶとすぐ保存。体験ではないで一覧から消えるときだけ5秒の［元に戻す］。対象外の畳み（体験ではない・タグ未選択）からも同じ印で選び直し、報酬ありを選ぶと畳みから消える。#177 の［対象外（体験報酬なし）］のボタンは外した。
**遡った LP の37行の流入元**：`lbTrialUtmFillDry`／`lbTrialUtmFillWrite`（引数なし）。Reservation シートを読むだけ（書かない・予約ID の列は作らない）。遡った LP の行で source が unknown のものに、シートの「予約日時（JST の分）＋正規化した電話」がちょうど1行のときだけ utm_source・utm_medium・utm_campaign を入れる。0件・2件以上は数えるだけ。既に値のある行は上書きしない。

**関門②（2026-12-26）と CEO 裁定**：
- お客様への知らせ（確定・前日のリマインド・取り消し）は、タグ・scope・_lbTrialHidden で止めない。止める根拠は取り消し（attended=cancelled）と開始時刻だけ（タグは店の内側の分類で、お客様が予約していることは変わらない。体験ではないを選んでもお客様は来る）。#177 の「対象外の行には前日のリマインドを送らない」は戻した。_lbTrialHidden で外すのは店の内側（トレーナーの結果の一覧・トレーナーへの結果の知らせ・入会の自動・30日の自動の見送り・結果の入力）だけ。Codex 高1「確定の知らせが not_trial でも送られる」はこの方針どおりなので却下。MODEL I-TRU51。
- Codex 高2「lbTrialUtmFill が、家族で電話を共有しているときに別人の行へ utm を入れる」は却下。理由：遡った LP の行は、その LP の申込が書いた B1 の予定（説明欄の TEL：）から作っている。同じ分・同じ電話で Reservation シートの行が1行だけなら、それはその申込そのもの。家族が同じ分に別々に申し込めばシートに2行になり、書かずに数える。
- 中：反映の順は Worker → GAS（手順で守る）。契約率の注記の「対象外」には体験ではないも含む（scope=excluded に合算）と書き直した。

**2026-12-27 移り変わりを閉じた**：オーナーが lbTrialTagAutoWrite（自動14行・オーナーが選んだ行60）と lbTrialUtmFillWrite（31行）を実行した後、/trial/rows の受け口の移り変わり（scope・tag・channel の無い行も受ける）を閉じた。根拠＝本番の GAS（a3c7bce）は _lbTrialD1Row が D1_COLS の全部の欄を毎回作って送る。閉じた後は足りない欄の行も 400（MODEL I-TRU52）。

## 追記（2026-12-27・オーナー指示・CEO 裁定）結果のカードは全部選んでから保存1回（I-TRU53）
- 症状：［来た］［来なかった］を押すと、そのたびに GAS へ送り（約2〜3秒）、その間カードに印が無く、保存後は半透明になって他を押せないように見えた。速く続けて押すと古い rev で OUTCOME_CHANGED になった（コードを読んでの原因・実機では未確認）。
- 直し方（案A）：カードは手元で選ぶだけにし、最後の［保存］1回で `trialResultSave` に結果とタグを一緒に送る（1回・1つのロック・1回の rev 照合）。送る間はそのカードだけ「保存中」。元に戻す5秒は残す。
- 体験ではないを選ぶと結果の入力を隠し、タグだけを保存する（結果は変えない）。
- 古い GAS に当たったとき（返事に tagSaved が無い）は画面が `trialTagSave` で2回目を送る。だから LIFF と GAS の反映はどちらが先でもよい。
- 今回直すのは体験の結果のカードだけ。他の画面で押すたびに保存しているものは一覧にとどめる（CEO 裁定）。対象外の箱（excludedBox）のタグのチップは今まで通りその場で保存する。
- 関門②（2026-12-27）の直し：
  - 重大1：タグと結果を `_lbTrialRowPut` で2回に分けて書いていた（rev が2つ進み、2回目が落ちるとタグだけ残る）→ 同じ f にまとめて1回（S12・S13）。
  - 高2：タグ未選択の対象外の行に、どのタグでも結果を入れられた → 報酬ありのタグと一緒のときだけ（S14・S15）。
  - 高3：古い GAS で2回目のタグが落ちると「保存できませんでした」と出た（結果は保存済み）→ 分けて見せ、タグだけ選び直す・結果の［元に戻す］は効く（R13）。
  - 中4：5秒の間に別のカードを保存すると前の［元に戻す］が消える → 判断：手引き B7 の範囲として受け入れ、画面に文は足さない。理由：前のカードは保存した値を見せたまま開いていて、選び直して［保存］すれば直せる（R14）。体験ではないで隠れたカードは、開き直すと対象外の箱に出てタグを選び直せる。［元に戻す］を2つ並べると、どれがどのカードか片手で迷う。
  - 対象外の箱のタグのチップは B20 の例外にしない（選ぶ1つで入力がそろう）。送る間はそのチップだけ「保存中」（EX1〜EX3）。
- 関門② 2周目（高）：まとめた書き込みの戻り値（null＝書けなかった）を見ずに success・tagSaved を返し、控えも作っていた → `_lbTrialRowPut` の断る理由を `_lbTrialRowPutOk` に分け（_lbTrialRowPut もこれを呼ぶ）、trialResultSave は f を作った直後（予定を消す・D1 の取り消しの前）に同じ確かめを通す。断られたら BUSY で副作用なし・控えなし。書き込みの後の null も BUSY（控えなし）。書き込みは副作用の結果（noshow_kept）を含む1回なので「副作用を書き込みの後に」はできない。代わりに、書き込みが null になる理由を全部、副作用の前に確かめる（_lbTrialSave は null を返さない。シートの失敗は例外で、これは今まで通り＝既知の限界）（S16・S17）。
