# 設計105 S3 予約の正本を D1 へ切り替える（GAS の書き込みが Worker の確定を先に呼ぶ）

> 2026-12-14・CTO（CEO玄から受けた）。**設計だけ。コードは書いていない。** 関門①（Codex・read-only）19回で通過（高の指摘が18・19回目と続けて0・中は全部直した）。記録は末尾。
> 基準：origin/main **d125b15**（2026-12-14・ライトコース 設計92 を含む）。行番号はすべて d125b15 のもの。
> 段取り：計画書 `46-write-path-to-d1-plan.md` の §4 **S3 行**・§2-2 B1〜B10・§2-3 ①・§4-2・§7。S2 の契約は `69-booking-truth-tables.md` §10。日程は会社の決定0295（切り替え 2027-01-13 前後・14日照合に 1/25 の固定枠の自動予約を含める）。
> 読んだもの：MODEL.md（§0・§1・§2・§3 I1〜I9・I30・I31・I53・I79〜I85・I-BK1〜I-BK13・I-CS1・E-LIGHT1・§6・§7・§8）、設計04 §5・§6・§8・§11、設計46、設計54、設計69、設計82 §12-2、設計84（I-NUM7）、設計90（体験の招待）、設計92、設計100。

---

## 0. 要約（オーナー向け）

- **何をするか**：1/13 前後の夜に数十分だけ予約・キャンセル・変更を止め、その間に「予約の正本」を Google の台帳から D1 へ切り替える。切り替えの後は、**予約を変える操作はすべて先に D1（Worker）で確定し、そのあと今までどおり GAS がカレンダー・台帳・LINE を書く**。会員・トレーナーの画面の見た目と速さはほぼ同じ（速くなるのは次の S4）。
- **なぜ要るか**：次の S4（会員の操作が1秒台）で GAS を通らずに予約を確定するには、D1 が全部の予約を漏れなく持っている必要がある。S3 はその「漏れなく持つ」を14日間、毎日の照合で証明する段。
- **棚卸しの結果**：予約の枠・台帳・振替権・キャンセルの記録を書く GAS の関数と入口を機械で全部拾い、**43 の経路**を「Worker の確定を先に呼ぶ（26）」「D1 が正本の間は断る（13）」「枠を変えない（4）」に振り分けた（ほかに走査で拾ったが関係しないもの9・§3）。計画書の一覧から **体験の招待（設計90）の7つと、LP の体験予約（`コード.js` の makeReservation）が漏れていた**ので足した。担当替えは off にせず Worker を通す。
- **1/13 に間に合うか**：**間に合う見込み。ただし余裕はほぼ無い（約0.5日）**。実装は約16.5日（12/15〜12/31）。1/2〜1/4 を予備に使えば訓練 1/7〜1/8 は守れる。条件は ①S2 の本番の取り込み・照合が 12/26 までに全部 ok ②GAS の反映（オーナー）を 1/6 までに1回 ③本番での訓練を 1/7〜1/8 の夜に1回。①が遅れたら、その日数だけ後ろへずれる（§11）。
- **見える変化（正直に）**：S3 の GAS を反映した日（1/6 の予定）から、予約・キャンセル・変更の前に Worker へ1回問い合わせる。1回 0.3〜0.8秒遅くなり、Cloudflare が止まっている間は予約が止まる（今は止まらない）。切り替えの後も同じ。
- **オーナーに選んでほしいこと（3つ）**：切り替えと訓練で受付を止める時間帯／止めることを会員に事前に知らせるか／S3 の後は台帳のシートを手で直さない運用にしてよいか（§12）。

---

## 1. いまの事実（d125b15・コードで確かめた）

| # | 事実 | 根拠 |
|---|---|---|
| F1 | 予約直後にカレンダー同期をやり直す操作の一覧 `EDGE_CALSYNC_AFTER` は **17**（計画書の16＋担当替え `line_reassignTrainer`・設計82） | gas/PushToEdge.js:2815〜2823 |
| F2 | 画面の入口はすべて `_lbDispatch` の case から関数を呼ぶ | gas/LineBooking.js:690〜780（例 :703 予約・:714 取消・:720 担当替え・:733 仮押さえ・:737 ブロック・:742 枠の削除・:769〜776 体験の招待） |
| F3 | **体験の招待（設計90）は予定を直接書き、`EDGE_CALSYNC_AFTER` にも計画書の一覧にも無い**：作る（B1 とトレーナーに仮押さえ 13300〜13302）・確定（題と説明を書き換え 13387）・LINE 外から開いて消す（13455）・取り消す（13497・13504）・掃除（期限切れを消す 13535・lbTrialSweepTick 13520・warmupCache から コード.js:281）・直し（確定の前なら消す 13580／確定の後なら作り直す 13593〜13598）・結果の「来なかった」で B1 を消す（13879）。同期は各関数が `_lbScheduleCalSync()` を自分で呼ぶ | gas/LineBooking.js:13284〜13892 |
| F4 | **LP の体験予約 `makeReservation`（公開の窓口・reCAPTCHA）は B1・1F・トレーナーに予定を直接作り、台帳に行を作らない** | gas/コード.js:658〜793（createEvent 753・754・759）、doGet の `action=makeReservation`（コード.js:69） |
| F5 | 予約の中身 `_lbReserveCoreImpl` は「関門→ロック→残数→B1 の重なり→トレーナーの空き→1F→連続ルール→B1 に作る→トレーナーに作る→台帳→通知」の順。台帳で失敗したら作った予定を消す | gas/LineBooking.js:8035〜8241（ロック 8072・残数 8096・B1 8122・トレーナー 8134・作る 8195／8200・台帳 8205・巻き戻し 8231） |
| F6 | 取消は予定を **名前・担当・時刻で探して**消す／[消化] にする。予定ID では探さない | `_lbDeleteReservationEvents`（10566）・`_lbConsumeReservationEvents`（10600）、呼び出し 10706・10707 |
| F7 | 振替権のシートを書くのは付与（取消・10715→8313）・使う（8340）・戻す（8356）・当日取消の取り消し（11270・11279） | gas/LineBooking.js |
| F8 | `syncExistingReservations`（日次）は、カレンダーにある会員のセッションで台帳に無いものを台帳に足す。**既に取り込んだ予定（予定ID が台帳にある）は読み飛ばす＝カレンダーで担当を直しても台帳の担当は直らない**（設計69 §11-1 Q-B の未確認はこれで決着） | gas/LineBooking.js:8694〜8834（読み飛ばし 8746・書く 8792） |
| F9 | 受付を止めるスイッチ `LB_BOOKING_FROZEN` は**予約の関門 `_lbBookingGate` にだけ**効く（取消・変更・仮押さえ・体験には効かない） | gas/LineBooking.js:6518〜6526 |
| F10 | S2 の Worker：`/resv/import・rows・compare-calc・owncopy-status・check・truth・status`。`/resv/truth` は `to:'d1'` だけ（戻しは S3 で作る）。確定の batch の部品（`confirmHead`〜`confirmOpsInsert`・`GUARD_TO_CODE`）は形と検査だけで、呼ぶ経路は無い | worker/src/routes/resv.js:67〜73、worker/src/lib/booking-guard.js:82〜176 |
| F11 | 作り直しの予約の入力の出どころは環境変数 `RESV_CALC_SOURCE`（`'d1'` のときだけ bookings）。**wrangler.toml に行が無い＝今は ledger**。値を変えるには main へのマージ（反映）が要る | worker/src/lib/resv-input.js:76、worker/wrangler.toml |
| F12 | **truth を見て答えを変える読み手が S2 の外に1つある**：トレーナーの数値（設計84）。truth≠d1 の間は答え合わせが `not_truth` で止まり、`NUMBERS_COUNT_SRC=d1` でも D1 から数えない。`NUMBERS_TRAINER` は未設定（トレーナーには出ない） | worker/src/routes/numbers.js:139〜140・219〜220・372・511、wrangler.toml:46〜52 |
| F13 | 計画書の S1b（受付の関門・締め切り・前日17時・振替の可否を Worker でも同じ答えに）は**未着手**。S1a（設計54）の判定は重なり・出勤・残数・鮮度だけ | ROADMAP 65〜77 行、worker/src/lib/write-shadow.js |
| F14 | 引当の入れ替えは「その会員の期間の引当を全部消して入れ直す」。1行ごとに表＋主キーの索引＋索引3つ、消す・入れるで used のトリガーが枠の行を1回ずつ更新する | worker/src/lib/alloc-build.js:161〜、migrations/0009_booking_allocations.sql:53〜127 |
| F15 | 書き込みのたびに GAS は応答の後で `/quota/rebuild`（その会員の入力の入れ替え＋引当の全部の入れ替え）を呼んでいる（I30）＝**この量は今の D1 の使用量に既に入っている** | MODEL I30・gas/PushToEdge.js（edgeAfterWrite） |
| F16 | 台帳を読む照合 `lbResvReconcile` は予約・取込で書かなかった行・振替権・キャンセルの記録の4つを比べる | gas/PushToEdge.js:6853〜（6868） |

---

## 2. 比べた手段（決めたこと）

### 2-1. GAS と Worker の順番
| 案 | 中身 | 判定 |
|---|---|---|
| **A（採る）** | GAS がロックの中で、カレンダーを読まない判定→Worker の確定→カレンダーを読む判定（NG なら同じ op を void）→カレンダー・台帳を書く（§4-1・関門① 5回目で並びを決めた） | 今の判定（カレンダーを直接読む）が残る＝**S3 で新しく枠を取りこぼす道が無い**。Worker は D1 の不変条件（版・重なり・残数・鮮度・状態）だけを守る。どちらか一方でも NG なら外には何も書かない（D1 は void で戻す） |
| B | Worker だけで判定（GAS は書くだけ） | S1b（F13）が要る・カレンダー同期の5分の遅れ（計画書 Q1）が S3 から効く。S4 の仕事 |
| C | カレンダーを先に書き、Worker が NG なら消す | 消し損ねが残る。計画書の「カレンダーを書く前に確定」に反する |

**A の帰結**：S3 の Worker は、締め切り・予約できる最終日・受付の関門・トレーナーの出勤・連続ルールを**判定しない**（GAS が判定し、通ったものだけを送る）。ただし **D1 に書く値を決める判定は Worker も同じ答えを出し、違えば書かない**（関門① 2回目 指摘2）：
  - 取消の free／consumed：前日17時の判定 `_lbIsFreeCancelWindow`（LineBooking.js:10554）を**中身を変えずに** `BookingRules.js` へ移し（今の呼び出し 10695 は同じ名前で呼ぶ＝答えは変わらない。時刻は呼び手が渡す `nowMs` にし、GAS は今と同じ `new Date()`・JST の境界は今の実装のまま）、今の `gas-cancel-reason.test.js` の判定の検査を残す。17時の直前・ちょうど・直後と日付またぎを GAS と Worker の両方で同じ固定の時刻で確かめる（関門① 3回目 指摘・中1）。Worker に同じ写し（`worker/src/booking-rules.js`・drift 検査は allocate-drift・light-len-drift と同じ形）。GAS の値と違えば `OUTCOME_CHANGED`（何も書かない・今の I-C8 と同じコード）。オーナーの無料（owner_free）は actor=owner のときだけ。
  - 振替権の付与：consumed かつ予約の channel が transfer でない（10715 と同じ）を Worker が bookings の行で確かめる。
  - 振替の予約：D1 の `booking_transfer_credits` に、使っていない・期限内の権利があることを `_lbTransferCreditState`（BookingRules.js:54・単一ソース）で確かめ、同じ batch で used にする。
  - 状態の遷移：取消・変更は booked からだけ、当日取消の取り消しは consumed かつ機械の印が当日取消のものからだけ（設計69 §3-4 (2) の見張り STATE）。
  - **S1b（締め切り・受付の関門の移植）は S4 の前提で、S3 の前提ではない**。

### 2-2. 切り替えのスイッチ
- **GAS 側：Script Property `LB_RESV_MODE`**（`ledger`＝今と同じ／`freeze`＝**新しく枠を変える操作**（§3 の W と R の入口）を全部断る。確定済みの後始末の拾い役（§4-4）と切り替えのコマンド自身の段（§5-2）は通す／`d1`＝Worker の確定を先に呼ぶ）。**無い・読めない・知らない値の扱い（関門① 1回目 指摘4・2回目 指摘3・4）**：切り替えの記録 `LB_RESV_CUTOVER`（`{dir:'d1'|'ledger', step, runId, at}`・コマンドだけが書く）が**無い**か、**`dir=ledger` かつ `step=done`（戻しが完了）**のときだけ ledger。それ以外は **freeze**。値 `ledger` が書かれていても同じ条件を満たさなければ freeze として扱う（＝ledger で書けるのは「一度も切り替えていない」か「戻しを完了した」ときだけ）。**読むのは書き込みのロックを取った後**（ロックを待っている間に切り替わっても古いモードで書かない）。画面から足さず、関数 `lbResvModeSet(mode)` で切り替える（MODEL §7 の50個の天井）。
- **Worker 側：`booking_meta.truth`**（S2 の印）。確定の batch の頭の見張り `BOOKING_GUARD_TRUTH` が truth≠d1 を全部戻す。
- **作り直しの予約の入力の出どころは truth に従わせる**（F11 の `RESV_CALC_SOURCE` を S3 で「truth が d1 なら d1」に変える。**環境変数で ledger に戻す非常口は置かない**＝truth=d1 で ledger の入力から作り直すと計画書 B2 が起きる。戻すのは §5-3 の手順だけ・関門① 1回目 指摘10）。理由：計画書 B2 は「確定と作り直しの入力を同時に切り替える」ことを求め、環境変数だと反映（マージ）が1回挟まり、1コマンドの切り替えと戻しにならない。
- 4つの組み合わせ：

| GAS ＼ Worker | truth=ledger | truth=d1 |
|---|---|---|
| ledger | 今と同じ | **危ない**（GAS が D1 を通らずに書く）。防ぐ順：①上の条件＝GAS が ledger で書けるのは切り替えの記録が無いか戻しが完了したときだけ。truth を d1 にするのはコマンドだけで、コマンドは先に GAS を freeze にし、同じ実行で記録を `dir=d1` にする＝この組み合わせは**2つの Script Property を人が手で書き換えない限り**起きない ②`lbResvModeSet('ledger')` は Worker の truth が ledger のときだけ通す ③**すぐ気づく**：ledger の書き込みは応答の後に必ず Worker へ押し出す（I30 の /quota/rebuild・予約の写し）。Worker は truth=d1 のときに台帳の形の押し出しを受けたら `RESV_MODE_MISMATCH` を返して記録し、GAS はそれを受けたら `LB_RESV_MODE` を freeze にしてオーナーへ知らせる（次の書き込みから止まる）④日次点検 `resv_mode_mismatch`。★さらに（関門① 3回目 指摘3）：⑤ Worker の `/resv/truth {to:'d1'}` は、§5-2 の①でコマンドが D1 に登録した切り替えの回（`booking_meta` の切り替えの印・S3 で1列）と同じ回の要求だけを受ける＝**GAS を freeze にしたコマンドの実行以外から truth を d1 にできない**。⑥ **S3 の GAS を反映した後は、ledger で書く前にも必ず Worker の truth を1回読む**（`/resv/status` の軽い版・1回の実行で1回）。d1 なら書かずに freeze に倒して知らせる。読めなければ書かない（busy_retry・数える `ledger_truth_unknown`）。Script Property が消えた・壊れたときに「切り替えの前」と取り違えない（関門① 4回目 指摘3）。代わりに、S3 の GAS の反映から切り替えまでの約1週間、今の予約も1往復（約0.3〜0.8秒）遅くなり、Worker が止まると予約が止まる（切り替えの後は同じ依存になる）。以前の版の「最初の切り替えの前は読まない」案は撤回：今（ledger）の予約が Worker に依存し（Worker が止まると今は止まらない予約が止まる）1往復遅くなる。①で手で2つを書き換えたときだけ起きる形に絞り、③で次の書き込みから止める（残る危険：手で書き換えた後の最初の1件。日次の照合で ledger_only として出る） |
| freeze | 全部断る（何も書かない） | 全部断る |
| d1 | Worker が `NOT_READY` で戻す＝何も書かない（「少し時間をおいて」） | S3 の正常 |

### 2-3. 結果が分からないとき（計画書 §4-2・B10）
- GAS の中：Worker が時間切れ・通信の失敗なら、**同じ op_id・同じ中身で送り直す**（最大2回・合計の予算 20秒）。確定は op_id で冪等（同じ中身なら元の結果、違えば `OP_REUSED`）なので、送り直しは「照会」を兼ねる。それでも分からなければ **カレンダー・台帳を書かずに `OUTCOME_PENDING`** を返す（BUSY と別のコード）。
- 画面から照会：**画面が Worker へ直接** `POST /resv/op`（LINE の ID トークン・既存の auth.js）。返すのは状態だけ（`done`＝committed／`not_done`＝無い・voided・墓標／`pending`＝confirmed）と開始時刻（下の「op の段」）。行が無く、押してから60秒を過ぎていれば、画面は `settle:true` を付けて照会する＝Worker は **その op_id の「墓標」の行**（`request_hash='settle'`・`primary_rid=''`・`result_json={code:'SETTLED'}`）を INSERT OR IGNORE で置く。後から GAS の確定が届いても中身が違うので `OP_REUSED`＝何も書かない。これで「取れていない」が確定する。
  - 権限：op_id は端末が作る UUID v4（122ビット）＝知っている人だけが照会・墓標を置ける（能力の鍵）。応答に氏名・顧客ID・予約IDを入れない。回数の上限（LINE の ID ごと1分20回）。
  - なぜ GAS 経由にしないか：結果が分からなくなる原因の多くは GAS か GAS→Worker の通信。照会まで GAS を通すと同じ所で止まる。S4 はこの窓口をそのまま使う。
- GAS が `OP_REUSED` を受けたら「墓標が先に置かれた」＝何も書かずに `NOT_DONE` 相当で返す。
- **墓標と確定がすれ違わないこと（関門① 1回目 指摘6・7）**：`/resv/confirm` の入口で booking_ops を op_id で読み、あれば（中身の指紋が同じなら元の結果・違えば＝墓標を含む `OP_REUSED`）batch を作らない。読んだ時点で行が無くても、確定の batch の最後の `INSERT INTO booking_ops`（設計69 §3-4 (8)）が**同じ batch の中**にあるので、その間に墓標が入れば主キーの衝突で batch 全体が戻る→ Worker は読み直して `OP_REUSED` を返す（設計69 §3-3「主キーで衝突したら読み直す」）。墓標は `op_kind='settle'`・`request_hash='settle'`・`primary_rid=''`。したがって60秒の閾値は**正しさの条件ではない**（遅れて届いた確定は必ず何も書かない）。閾値は「GAS がまだ送っている最中に取れていないと出す」回数を減らすためだけの値で、GAS の Worker への予算（ロックの後の20秒＋送り直し）より長く置く
- 確定は済んだが GAS がカレンダー・台帳を書けなかった（例外・6分切れ）：D1 は巻き戻さない（計画書 §7「後始末の失敗で予約を取り消さない」）。残った後始末は outbox に pending で残り、§4-4 の拾い役が書く。

### 2-4. 引当の書き方（D1 の書き込みの量・§6）
| 案 | 1回の確定の書き込み（概算・その会員の引当 A 行） | 判定 |
|---|---|---|
| 全部消して入れ直す（今の /quota/rebuild と同じ） | 約 12A＋150（A=40 で約630） | 25日の自動予約だけで1日の無料枠に届きうる（§6） |
| **差分だけ入れ替える（採る）** | 変わった行 k（普通は1〜3）×12＋約150 | 見張り (5)(b)（引当の集合の指紋＝割当器の答え）が**最後の集合**を確かめるので、差分の取り違え・割り込みは batch ごと戻る。版の見張りが同じ会員の同時の書き込みを止める |
- 差分は「batch の前に読んだ今の引当」と「割当器の答え」の比較で作る。読んでから書くまでに別の書き込みが入れば版の見張り（REV）で戻る。トリガー（I1）は差分の行にだけ効き、used は (6) の見張りが期待と比べる。**/quota/rebuild の書き方は S3 では変えない**（今の使用量の中・F15）。

### 2-5. 固定枠の自動予約（25日）
1件ずつ確定を呼ぶと、同じ会員の引当を何度も入れ替える。**会員ごとに1回の確定（`reserve_many`）**にまとめる：GAS が今どおり1件ずつ判定し、通ったものだけを1つの batch で確定する（op_id は `'A' + 対象月 + 会員` で決める＝再実行で二重にならない）。まとめて予約（`_lbBatchReserve`）も同じ op を使う。

---

## 3. 経路の棚卸し（★S3 の契約。1つでも漏れたら S3 に入らない）

数え方：GAS の全関数を機械で走査し、①台帳（`RESV_SHEET`）への書き込み ②カレンダーへの書き込み（createEvent・deleteEvent・setTime・setTitle・setDescription）③振替権・キャンセルの記録のシートへの書き込み のどれかがある関数を拾い、呼び出し元を入口（`_lbDispatch` の case・トリガー・エディタの関数）までたどった。表の行＝**W 26・R 13・— 4**（直しは W として数えた）（3-1〜3-4）＋対象外9（3-5）。同じ走査を検査 `gas-resv-inventory.test.js` に固定し、**表に無い関数が書いたら落ちる**（§9 T1）。

振り分けの記号：**W**＝ロックの後・書く前に Worker の確定（`/resv/confirm`）を呼ぶ／**R**＝`LB_RESV_MODE` が ledger でなければ関数の頭（ロックを取る関数はロックの後）で `TRUTH_D1` を返して何もしない／**—**＝枠・台帳の予約・振替権・キャンセルの記録を変えない（理由）。

### 3-1. 画面の入口（`EDGE_CALSYNC_AFTER` の17）
| 入口（case 行） | 関数（行） | 振り分け | Worker の op | 備考 |
|---|---|---|---|---|
| line_makeReservationLine（703） | makeReservationLine（8242）→ `_lbReserveCoreImpl`（8035） | W | reserve | 判定（8037〜8174）と書く（8175〜8227）の間で呼ぶ。台帳の失敗で予定を消す巻き戻し（8231）は、確定の後は**しない**（outbox に残す） |
| line_makeReservationLineProxy（729） | makeReservationLineProxy（8418）→ 同上 | W | reserve（actor=trainer） | |
| line_makeRecurringReservation（704） | makeRecurringReservationLine（8264）→ 同上 | W | reserve | 画面からは非公開（743 の注記）でも経路は残る |
| line_makeBatchReservation（705） | makeBatchReservationLine（12355）→ `_lbBatchReserve`（12328） | W | reserve_many | §2-5 |
| line_makeBatchReservationProxy（706） | makeBatchReservationLineProxy（12370）→ 同上 | W | reserve_many | |
| line_makeTransferReservation（710） | makeTransferReservationLine（8379）→ `_lbReserveCore`＋`_lbUseTransferCredit`（8340）・`_lbRevertTransferCredit`（8356） | W | reserve（kind=transfer・振替権を同じ batch で used） | 使った振替権を D1 の `booking_transfer_credits.used_at／used_by_rid` に同じ batch で書く |
| line_cancelReservation（714） | cancelReservationLine（10636） | W | cancel | free／consumed は GAS の判定（10700 前後）を引数で渡す。当日（consumed）の振替権は同じ batch で付与（10715 と同じ条件）。キャンセルの記録は batch の後に別の文（計画書 B4b） |
| line_ownerFreeCancel（718） | 同上（ownerFree） | W | cancel（outcome=owner_free） | |
| line_changeReservation（717） | changeReservationLine（11312）→ `_lbReserveCore`＋旧の後始末 | W | change（旧→changed と新→booked を1つの batch） | 新の判定は `_lbReserveCoreImpl` の判定部分を使い回す |
| line_ownerFreeChange（719） | 同上（ownerFree） | W | change | |
| line_undoSameDayCancel（716） | undoSameDayCancel（11224） | W | undo_sdc（consumed→cancelled・振替権の無効化を同じ batch） | |
| line_reassignTrainer（720） | reassignReservationTrainer（11505）→ `_lbReassignCore`（11517） | W | reassign（trainer_id・trainer_event_id だけ。引当は変わらない＝割当器は担当の列を読まない） | **off にして逃げない**（設計82 §12-2）。トレーナーの重なりの見張りを通す |
| line_makeAdminBooking（733） | makeAdminBooking（8549） | W | admin_hold（customer NULL・payment_status=unpaid・consumes_quota=0） | 未登録客の表示名は guest_name（設計69 §3-1 の CHECK） |
| line_makeBlock（737） | makeBlock（8670） | W | block（B1 とトレーナーの両方に書いている＝占有2軸とも1） | |
| line_deleteAdminSlot（742） | deleteAdminSlot（8612） | W | release（admin_hold／block の行を予定IDで探して cancelled） | 本予約は今どおり対象外 |
| line_addRecurringPatternByTrainer（744） | addRecurringPatternByTrainer（11921）→ `_lbAddRecurPattern`（11846） | — | — | 固定枠の**設定のシート**だけ（予約は作らない。予約は25日の自動予約） |
| line_deleteRecurringPattern（743） | deleteRecurringPattern（11937） | — | — | 同上（11950 は設定の行の削除） |

### 3-2. 画面以外の書き手（トリガー・日次）
| 関数（行） | 呼ばれ方 | 振り分け | op | 備考 |
|---|---|---|---|---|
| autoBookRecurringPatterns（11982） | 毎月25日6時のトリガー | W | reserve_many（会員ごと） | 設計47 §7 の BUSY→取り直し→保留は今のまま。`OUTCOME_PENDING` は保留と同じ扱い（次の再実行で同じ op_id＝冪等） |
| syncExistingReservations（8694） | dailySync（5719）・移行の関数 | W | cal_session（予定1件ずつ・op_id は `'G'`＋予定IDの指紋＝毎日の再実行で冪等）。★S2 の取り込み `/resv/import`（I-BK1 で truth=d1 の後は断る）とは別の窓口。確定の見張り TRUTH（truth=d1 でなければ戻す）を通る＝I-BK1 と逆向きで矛盾しない（関門① 1回目 指摘1 の却下理由）。R にすると、カレンダーに直接入った会員のセッションが台帳にも D1 にも入らず残数を数えなくなる | Worker が `SLOT_TAKEN`・`NO_REMAIN` 等を返したら台帳に足さず `line_unlinked` に理由つきで載せる（計画書 §2-1「取込が衝突したら取込の側を要対応に」） |
| lbTrialSweepTick（13520） | warmupCache（コード.js:281） | W | trial_release | 期限切れの仮押さえを消す前に D1 を cancelled |

### 3-3. 体験（設計90 の招待・LP の体験予約）
| 関数（行） | 振り分け | op | 備考 |
|---|---|---|---|
| trialInviteCreate（13284） | W | trial_hold（kind=trial・customer NULL・consumes_quota=0・占有2軸） | 券に D1 の reservation_id を保存（券の表に1列） |
| trialInviteConfirm（13360） | — | — | 仮押さえ→確定は**枠を変えない**（題と説明だけ）。D1 は trial_hold の行のまま。説明の書き換えで予定の印（lbResId）を消さないことを検査に入れる |
| trialInviteWeb（13450）・trialInviteRevoke（13488） | W | trial_release | |
| _lbTrialRepairOne（13572） | W（確定の前の後始末＝消す 13580）／—（確定の後の作り直し 13593〜13598） | trial_release／— | 作り直す予定に lbResId を付ける（D1 の行は在る） |
| trialResultSave（13849） | W | trial_noshow（過去の行を cancelled） | B1 を消す前（13879） |
| trialResultUndo（13893） | — | — | 予定を戻さない（記録の列だけ）＝枠を変えない |
| trialInviteMove（設計119・2026-12-24） | W | trial_move（改訂6） | 2つの予定を setTime でその場で動かす。d1 は Worker の trial_move（開始・終了・同じ担当と B1 の重なりの見張り・void で元へ）を先に通す（改訂6 X-4） |
| makeReservation（コード.js:658） | W | trial（LP の体験予約・customer NULL） | 公開の窓口。Worker が `SLOT_TAKEN` なら今の「この時間帯はすでに予約が入りました」と同じ文で返す。1F への書き込み（754）は今どおり（1F は判定に使わない・計画書 Q5） |

★今ある未来の体験の予定（S2 の取り込みが `trial_skipped` で外したもの）は、**切り替えの取り込みで kind=trial・origin=calendar として入れる**（§5 手順③）。入れないと S4 で D1 が知らない埋まりになる。

### 3-4. 保守の関数（エディタ・作業依頼から人が実行する）
| 関数（行） | 何をするか | 振り分け | 理由 |
|---|---|---|---|
| mergeMembers（MemberMerge.js:133） | 二重登録の会員の予約の顧客IDを付け替え（台帳 3列目） | W（op=move_customer：2人の版を進め、2人の引当を同じ batch で作り直す） | 二重登録は残数を超える予約の入口（MemberMerge.js:7〜9）。S3 の間も止められない手順 |
| mergeMemberLink（5268） | 同上（LINE の紐付けの寄せ） | R | 引数が関数に埋め込みの1回きり（runMergeMemberLink 5261）。必要なら mergeMembers を使う |
| runMergeDuplicates（9220） | 同上（承認つき） | R | 同上 |
| runDedupeReservations（5369） | 生きた予約を changed に（5389） | R | 1回きりの是正。必要になったら画面の取消で |
| runSetCustomerTrainer（5395） | 予約の担当を付け替え（5420） | R | 担当替え（設計82）が画面にある |
| linkUnlinkedReservation（10130・画面 line_linkUnlinked 727） | 未紐付けの予定を会員の予約にする（台帳に行・説明の書き換え 10203） | W（op=link：D1 に admin_hold の行があればそれを会員の予約に変える・無ければ新しく入れる） | 画面の入口だが `EDGE_CALSYNC_AFTER` に無い（席の埋まりは変えないため）。D1 の予約は変わる |
| repairReservationLineIds（2337）・backfillCalendarEventIds（8893）・backfillSessionIds（9850） | 台帳の ID の列（8・12・11列目）を埋める | R | D1 と照らし合わせる鍵そのものを書き換える |
| convertRecurringBookingsToSingles（9532）・deleteFutureRecurringOccurrences（9601） | 繰り返しの予定を単発に・未来の回を消す | R | 枠を変える1回きりの移行 |
| renameSurnameTitlesToFullName（9628）・fixDoubleSamaTitles（12734） | 予定の題の直し | R | 題は billing が読む（計画書 B7）。S3 の間に題の形を変えない |
| seedShadowTest（9093）・migrateParkfitReservations（コード.js:1189） | 検証用の行・旧システムの移行 | R | 本番で使わない |
| lbReassignDailyCheck → `_lbRaFixOne`（設計82 §14・**枝 claude/reassign-hardening 97dda15・main に未着**） | 日次で、担当替えのときに消せなかった元の担当の予定を消し、B1 の説明欄の担当の行を直す（記録 `LB_REASSIGN_FIX` をロックの中で台帳と照合してから） | R（lbReassignDailyCheck の頭で、モードが ledger でなければ何もしない） | **改訂2（2026-12-17）**。d1 の間は担当替えが op `reassign` を通り、元の予定の削除と B1 の題・説明欄は outbox の cal_trainer・cal_b1 として拾い役が当てる（§4-1・失敗は回数の表のとおりやり直し・dead は毎日要対応）＝同じ直しを**別の書き手**が台帳を見て行うと、D1 の trainer_id・op の段と食い違う直し方をしうる。だから d1 の間は日次の直し直しを止め、拾い役に一本化する。切り替えの前の条件に「`LB_REASSIGN_FIX` が空」を足す（§5-1）。`_lbRaFixOne` の説明欄の書き換えは `_lbRaSetTanto`（担当の行だけ替え、他の行は残す）なので、ledger の間に走っても説明欄の lbrid の行は消えない |

### 3-5. 対象外（拾ったが枠・予約を変えない）
| 関数（行） | 理由 |
|---|---|
| closeAllocationMonth（8992） | 台帳を**読む**だけ（書くのは割当のシート）。★S3 では「D1 の outbox に ledger の未処理があれば締めない」を足す（台帳が D1 に追いついていないまま締めない・計画書 B3 の先取り） |
| setupLineBookingSheets（5734）・_lbEnsureResvSchema（8835） | 見出しだけ |
| lbResvTagBackfill（PushToEdge.js:6990） | 予定の印（タグ）だけ。切り替えの前に必要 |
| setupMetricsProtection（PushToEdge.js:5752）・doGet（コード.js:49） | 走査の誤検知（保護の説明・HTML の題） |
| dailyHealthCheck（2547）・_lbSelfHealRun（4572）・setupCancelNotesSheet（10977） | キャンセルの記録のシートの見出し・掃除（ひとこと1年・ID2年）。D1 の同じ掃除は §4-9 |

**12/4 以降に増えた経路の数え直し**：ライトコース（設計92）は新しい書き手を足していない（`_lbReserveCoreImpl`・`syncExistingReservations`・`linkUnlinkedReservation` の16列目だけ・E-LIGHT1）。担当替え（設計82）＝1、体験の招待（設計90）＝6、キャンセルの高速化（設計100）は書き手を増やしていない（押し出しのロックの持ち方・掃除の時刻・通知の後ろ回しだけ・I-CS1）。LP の体験予約は前からあったが計画書の一覧から漏れていた。

---

## 4. 形

### 4-1. GAS の書く関数の並び（W の全部で同じ）
★改訂（関門① 5回目 指摘1）：**Worker の確定をカレンダーの読みより前に置く**。カレンダーを読んでから作るまでの間に Worker の往復が入らない＝人が手で入れる予定との窓は今（8122〜8146 の読み → 8195〜8200 の作成）より広げず、作った後の2回目の読みで閉じる（関門① 8回目）。カレンダーの判定で NG なら、同じ op を void で取り消す。
```
ロックを取る（今のまま・_lbTakeWriteLock）
 → モードを読む（§2-2）：freeze → RESV_FROZEN／ledger → Worker の truth を確かめて今と同じ処理（§2-2 ⑥）
 → d1：カレンダーを読まない判定を全部（関門・締め切り・来店人数・自動予約の上限 8037〜8115 の相当）。NG ならそのまま返す（Worker は呼ばない）。★**残数は両方が OK のときだけ通す**（関門① 16回目 指摘2 で15回目の案を撤回）：GAS の残数・人数・消化先（packKind）・自動予約の上限の判定（8090〜8115）は今どおり NG なら止める。通ったら、GAS が決めた book_type（題の接頭辞・消化先）と人数を確定に渡し、Worker は同じ割当器（allocate.js・台帳の13列目＝book_type を読む）で引当を作り、残数が足りなければ NO_REMAIN。GAS が OK・Worker が NO_REMAIN、GAS が NG（Worker は呼ばない）のどちらも書かない側。台帳の反映が遅れた会員を GAS が古い残数で断ることは後始末が失敗したときだけ起きる（普段は同じロックの中で台帳まで書いてから次の操作に移る）。その誤った断りを出さないため（関門① 17回目 指摘1）、**GAS が残数で NG のときだけ** Worker の `/resv/member-lag {customerId}`（GAS 専用）を聞く。この窓口は1つの batch で、その会員の ledger の job のうち **dead と、リースの切れた running だけ**を、条件つきの1文（`WHERE ... AND (status='dead' OR (status='running' AND lease_until < ?now))`）で pending に戻す（リースの有効な running には触らない・同じ時に拾い役が新しいリースを取った行は条件に合わず動かない・関門① 19回目 指摘3）、pending・running の数を返す。1つ以上なら NO_REMAIN ではなく `LEDGER_CATCHING_UP`（「予約の記録を更新しています。少し時間をおいてお試しください（まだ何も変更されていません）」）を返し、拾い役を一回限りで起こす（今ある `_lbCalSyncAfterWrite` の一回限りトリガー・新しいトリガーは作らない）。0なら今どおり NO_REMAIN。数えるのは `remain_diff`（GAS OK・Worker NO_REMAIN）と `ledger_catching_up`
  - **book_type は意味を変えずに運ぶ**（関門① 17回目 指摘3）：GAS が今 `recordReservationLine` に渡す13列目の値（`_lbBookTypePrefix`・BookingRules.js:90 が channel・packKind・契約の種別から作る）を**そのまま** bookings.book_type に入れ、逆変換（resv-input.js）がそのまま13列目に戻す。割当器は今と同じく13列目を読む（allocate.js:551〜580）。Worker は book_type を解釈し直さない。人数は attendee_count、振替は channel=transfer で、どれも今の台帳の列と1対1
 → op_id を決める（画面が送った値・無ければ 'G'+UUID。自動予約・取込は決まった作り方）
 → Worker /resv/confirm（UrlFetch・合言葉・予算 20秒・同じ op で最大2回送り直し。規則の版 rulesVer を添える）
     NG → Worker のコードを画面の文に（下の表）。何も書かない
     不明 → OUTCOME_PENDING（何も書かない）
     OK → カレンダーを読む判定（B1 の重なり・トレーナーの空き・1F・連続ルール＝今の 8117〜8174 の相当）
           NG → /resv/void {op_id}（下）→ 結果が VOIDED なら今と同じ NG のコードで返す（SLOT_TAKEN 等）。void の結果が分からなければ OUTCOME_PENDING
           OK → 返った reservation_id・session_id で予定を作る → 作った後にもう一度読む（他の埋まりと重なれば自分の予定を消して void・NG）→ 台帳・振替権のシート・キャンセルの記録のシートを書く（当てる関数）
                 → /resv/ack {commit:true, done:[{job_id, lease_token}]}（書けたものだけ。ack の失敗は握りつぶして数える）
 → ロックを放す → 通知（今のまま・設計45b の後ろ回しも今のまま）
```
- 取消・当日取消の取り消し・担当替え・枠の削除・体験の取り消しなど「枠を空ける・担当を替える」op もカレンダーを読む判定があれば同じ並び（担当替えは新しい担当の空きを確定の後に読む）。
- **void は同じ op の状態の遷移**（関門① 5回目 指摘2・6回目 指摘1・5）：`/resv/void {op_id}` は**確定と同じ契約の batch**（会員の版を読んで進める・REV の見張り・引当と枠の作り直し〔差分〕・見張り ALLOC／QUOTA・markBuilt。鮮度では断らない＝契約の入力が古ければ引当は作り直すが built を進めず、読み手は写しへ落ちる＝§0）で ①booking_ops のその行の result_json に `voided:{at}` を**足す**（元の結果・元の状態の控え〔確定の batch で result_json に入れておく：変えた行ごとの元の status・trainer_id・note_suffix・changed_to、付与・使用した振替権の ID〕は残す。request_hash は変えない）②その op が作った行（`write_token = op_id`）を cancelled、その op が状態を変えた行を元の状態へ（元の状態は確定の応答と同じ batch で booking_ops の result_json に持つ）③引当を作り直す ④その op の outbox の job を done（`last_code='voided'`）。見張り STATE：行が今もその op の書いたまま（`write_token = op_id`）でなければ戻す。**void の後に同じ op_id の確定が再送されても、booking_ops の行が VOIDED を返す＝何も書かない**。void の再送は同じ結果（冪等）。S3 では同じ会員を書く GAS の経路はすべて同じ ScriptLock の中なので、確定と void の間に別の op が同じ行を書くことは無い（拾い役もロックの中）。
- **op の段（commit）と、GAS が途中で分からなくなったとき**（関門① 6回目 指摘2・7回目 指摘2・4。積み残しの Script Property 案は撤回）：booking_ops の result_json に段 `phase` を持つ：`confirmed`（確定の batch が通った・GAS のカレンダーの判定はまだ）→ `committed`（GAS がカレンダーの判定を通した）→（終わり）／`confirmed` → `voided`。
  - GAS はカレンダーの判定を通したら予定を作り、**作った後にその時間の B1・担当のカレンダーをもう一度読む**（関門① 8回目 指摘3）。自分の予定（lbrid・印）以外の埋まりが重なっていれば、作った自分の予定を消し、**消えたことを読み直して確かめてから** void → NG で返す（消せない・確かめられない → void しない＝confirmed のまま OUTCOME_PENDING。拾い役が消すところからやり直す・関門① 9回目 指摘2）。重ならなければ、**拾い役と同じ commit の条件（期待のカレンダーごとに、期待の開始・終了で lbrid と印が一致する予定がちょうど1つ）**を確かめ（満たさなければ commit せず job を pending に戻して OUTCOME_PENDING・関門① 9回目 指摘3）、台帳などを書き、最初の `/resv/ack` に `commit:true` を付ける（往復は増えない・読みが1回増える＝約0.3〜0.7秒）。人が予定を入れるのが2回目の読みより後なら、その人はカレンダーに既にある予約を見る＝**読みと作成の間の窓は閉じる**（今より狭い）。ack が届く前に GAS が止まっても、下の拾い役が決める。
  - **phase の遷移は1つの条件つきの文だけ**（関門① 8回目 指摘1）：commit は `phase='confirmed'` のときだけ committed にする（ack の done と同じ batch・`WHERE op_id=? AND json_extract(result_json,'$.phase')='confirmed'`、変わらなければ見張り STATE で ack の batch ごと戻す＝古い token の ack は done も phase も変えない）。void も `phase='confirmed'` のときだけ。voided・committed からはどこへも行かない。拾い役の commit／void と GAS の遅れた ack は、先に通った方だけが効く。ack は**全部か無か**：done の全部の job の token が一致しなければ、job の状態も phase も1つも変えない（見張りで batch ごと戻す・関門① 9回目 指摘4）。
  - **確認中の会員は次の確定を受けない**（関門① 9回目 指摘1・10回目 指摘1）：会員の予約・引当・顧客IDを読むか変える**全部の op**（reserve・reserve_many・change・cancel・undo_sdc・reassign・link・cal_session・move_customer〔移す元と先の2人とも〕）の確定の頭に、同じ会員の別の op が `phase IN ('confirmed','needs_owner')` のまま残っていれば見張り `PENDING` で戻す。**拾い役の commit／void と void の窓口はこの見張りを通らない**（相手は自分の op そのもの・条件は phase='confirmed' と op の行の状態だけ） → `PREVIOUS_PENDING`（「前回のご予約を確認しています。少し時間をおいてお試しください（まだ何も変更されていません）」）。端末ではなく D1 の op で決まるので、別の端末・トレーナーの代行にも効く。普段は GAS のロックの中で commit まで数秒なので、止まるのは結果が分からなくなったときだけ（拾い役が決めるまで・最大約60分・決まらなければ要対応でオーナーが決める）。自動予約（25日）でこれに当たった会員は今の保留（設計47 §7）と同じ扱い。
  - void は `phase='confirmed'` のときだけ通る（見張り STATE）。committed の後は void しない（顧客に「取れた」と出しうる段）。
  - `/resv/op`（画面の照会）は **committed のときだけ `done`**、voided は `not_done`、confirmed は `pending`。＝GAS が判定を終える前に画面へ「取れた」と出さない。
  - **拾い役**：リース（10分）を過ぎた job の op が `confirmed` のままなら、その予約の予定を探す。**commit してよいのは「期待のカレンダー（B1・その時の担当）に、期待の開始・終了で、lbrid と印が reservation_id と一致する予定がちょうど1つずつ」あり、2回目の読みと同じ確かめ（他の埋まりが重ならない）を通ったときだけ**（関門① 8回目 指摘4）→ commit して残りを当てる。予定が片方だけ・時刻やカレンダーが違う・2つ以上 → commit せず、自分の予定を消し、消えたことを確かめてから void（顧客にはまだ「取れた」と出していない段。消せなければ confirmed のまま次の回）。予定が無い＝GAS の判定の結果が分からない → **拾い役がカレンダーの判定（§4-1 の表の「確定の後に読む」と同じ関数）をやり直し**、通れば予定を作り2回目の読みを通して commit、通らなければ void。GAS が void を送れなかった場合も同じ判定でまた NG になるので void される。読み・削除が失敗したら何もせず次の回（10分ごとに最大6回）。6回で決まらなければ op を `phase='needs_owner'` にする（下の「決まらない op」）。
  - したがって void の結果が分からないとき、GAS は同じ void を予算の中で送り直し、分からなければ OUTCOME_PENDING を返すだけでよい（失わない：D1 の op が confirmed のまま残り、拾い役が必ず決める）。
  - 最後の砦：committed の op を当てる関数（拾い役が残りを当てるとき）も、予定を作る前と後に同じ読みをし、他の埋まりと重なれば作らず（作ったなら消して）dead・オーナーと担当へ「要対応」（committed は顧客に出しうる段なので予約は生かす＝計画書 §2-4 の2・Q2）。
- **決まらない op（needs_owner）**（関門① 10回目 指摘2）：拾い役が6回で決められなかった op は、カレンダーを読めた最後の結果で次のどれかに**必ず**進める：自分の予定が1つも無い → void（顧客にはまだ「取れた」と出していない段）／期待どおり全部ある → commit／それ以外・読めない → `needs_owner`。needs_owner の間はその会員の次の確定を止め続け（PREVIOUS_PENDING）、オーナーと担当へ要対応（予約日時・担当・会員の行番号だけ）。オーナーの解決は作業依頼 `{resvResolve:{opId, to, startAt, trainerId, reason}}` の1つだけ。**GAS の作業依頼の中で書き込みのロックを持ち**、次の順で進める（関門① 12回目 指摘2）：①Worker から op と行を読む（GAS 専用の `/resv/op-detail {opId}`：booking_ops の行・その op の bookings の行・phase・job の状態。無ければ `NO_OP`・関門① 13回目 指摘1）・要求の startAt・trainerId と照らす ②commit：予定を作る（lbrid で既にあれば作らない＝再実行しても二重にならない）→ 作った後の読みで他の埋まりがあれば止める（needs_owner のまま `RESOLVE_CONFLICT`・オーナーが枠を空けてから同じ依頼をもう一度）→ commit の条件を確かめる ③void：自分の予定を消す → 消えたことを確かめる（確かめられなければ止める・needs_owner のまま `DELETE_UNCONFIRMED`）④ `/resv/resolve` で段を進める（結果が分からなければ同じ依頼をもう一度＝①〜③は既にある状態を見て何もせず④だけが通る）⑤commit なら残りの job を当てる。外を先に揃えてから D1 の段を進めるので、途中で止まっても D1 は needs_owner のまま（会員は止まったまま・失わない）。誤って解決したときは resolve をやり直さず、画面の取消・予約で直す（確定の窓口を通る）。phase は必ず committed か voided で終わる。
- **回数の表（ここだけが正・関門① 11回目 指摘3）**：
  | 何を | 間隔 | 上限 | 上限の後 |
  |---|---|---|---|
  | 同期の経路の Worker への送り直し（確定・void） | すぐ | 2回（予算20秒） | OUTCOME_PENDING |
  | confirmed の op を決める（拾い役） | 10分（リース） | 6回 | needs_owner（下） |
  | committed の後の job を当てる（拾い役） | 5分ごとの回 | 3回 | dead・オーナーへ要対応 |
  | dead の job のやり直し（日次点検 → /resv/outbox-retry） | 1日1回 | なし（済むまで） | 毎日オーナーへ要対応 |
  コードでは1つの定数の表（`LB_RESV_RETRY`・Worker 側は `RESV_RETRY`）に置き、§4-4・§8 はこの表を指す。**本文の他の所に書いた回数・時間は説明のための写しで、違ったらこの表が正**。検査で GAS と Worker の定数がこの表と同じことを見る（関門① 12回目 指摘4）。
- **当てる job が失敗し続けるとき（committed の後）**（関門① 10回目 指摘3・11回目 指摘1）：**D1 が正本なので D1 は変えない（予約を生かす）。外（カレンダー・台帳・シート）を D1 に合わせるのを上の表のとおり続ける**。D1 を戻す（予約を消す）のは、オーナーが会員に確かめて画面の取消を使うときだけ（取り消しも確定の窓口を通る）。dead が残る間は毎日の照合で食い違いとして出る（14日照合が止まる＝見落とさない）。種類ごとの外の見え方：予約の予定が作れない → 枠はカレンダーで空いて見えるが、GAS の判定の後の Worker の重なりの見張りが次の予約を SLOT_TAKEN で止める（二重予約にならない）／取消の予定が消せない → 枠はカレンダーで塞がったまま（空きが減る側＝安全側）／台帳が書けない → 会員の予約一覧（写し）に出ない＝要対応で人が確かめる。
- **commit の時点で予定は必ずある**（commit の条件＝期待のカレンダーごとにちょうど1つ）。カレンダーだけを見る人（HPB・サロンボード・人）に枠が空いて見えるのは commit の前（顧客に「取れた」と出す前）の間だけで、その間に外から入った予定は GAS か拾い役の2回目の読みで見つかり void になる＝二重予約にならない。commit の後に残る job は台帳・シート・（取消・変更の）旧い予定の削除だけで、遅れても枠は塞がったまま（安全側）（関門① 15回目 指摘2 の却下理由）。
- **commit の後に人が予約の予定を手で消す・動かしたとき**（関門① 16回目 指摘3）：**D1 の予約が正本で、予定が無くても予約は有効**。枠は D1 の重なりの見張りで塞がったまま（今は B1 の予定を消すと枠が空く＝**S3 で変わる運用**）。予約をやめるのは画面の取消だけ。毎日の owncopy で「D1 にあって予定が無い・時刻が違う」未来の予約を数え、オーナーと担当へ要対応（予約日時・担当・行番号）。拾い役は予定を作り直さない（人が消した理由が分からない）。§12 Q-3 で台帳と一緒にこの運用を確かめる。
- **void の見張り**（関門① 7回目 指摘7）：TRUTH・REV・STATE（op の書いた行が write_token=op_id のまま・phase=confirmed）・ALLOC・QUOTA は必須。FRESH は使わない（専用の頭の文の並び `voidHead`。`confirmHead` を使い回さない）。
- **void は全部か無か**（関門① 8回目 指摘2）：void の batch の頭で、その op の全部の行（booking_ops の result_json の控えにある reservation_id の一覧）が `write_token = op_id` かつ op の書いた状態のままかを1つの見張りで確かめ（数が控えの数と同じ）、1つでも違えば batch 全体を戻して `STATE_CONFLICT`・要対応。一部だけ戻すことはしない。
- **reserve_many の行**（関門① 7回目 指摘1）：1つの op（booking_ops の1行・primary_rid は最初の行）。作る全部の行の `write_token` は同じ親の op_id。reservation_id は行ごとに別（'W'…）。job_id は `op_id:reservation_id:kind`。void はその op の全部の行を戻す。設計69 §3-3 の「1件ずつ op_id#連番」は1件ずつ確定するときの作り方で、reserve_many では使わない。
- **op ごとの分け方**（関門① 6回目 指摘3。今の関数をそのまま呼ばない）：

| op | 確定の前（カレンダーを読まない判定・GAS） | 確定に渡すもの | 確定の後に読む（NG なら void） | 当てる（書く） | void で戻すもの |
|---|---|---|---|---|---|
| reserve（`_lbReserveCoreImpl` を `_lbRsvJudgeNoCal`〔8037〜8115〕・`_lbRsvJudgeCal`〔8117〜8174〕・`_lbApplyReserve`〔8175〜8227〕に分ける） | 関門・締め切り・残数・人数・消化先・自動予約の上限（NG なら止める） | 会員・担当・開始・長さ（session_min）・kind・book_type（GAS が消化先から決めた接頭辞）・人数・チャネル | B1 の重なり・担当の空き・1F・連続ルール | B1・担当の予定・台帳・（振替なら）振替権のシート | 新しい行を cancelled・振替権の使用を戻す |
| change（11312〜） | 旧の行が今も confirmed・変更の締め切り・新の残数 | 旧の reservation_id と旧の開始（期待の状態）・新の担当・開始・長さ | 新の B1・担当の空き（旧の予定は除く＝今の exStart と同じ） | 新の予定・台帳の新の行、旧の予定を消す・旧の行を changed | 新の行を cancelled・旧の行を booked に戻す（changed_to を消す） |
| cancel・ownerFreeCancel（10636〜） | 状態・前日17時（free／consumed）・権限 | 行・期待の開始・free／consumed・actor | **なし**（取消はカレンダーで判定しない） | 予定を消す／[消化]・台帳の状態・振替権・キャンセルの記録 | void は使わない（カレンダーの判定が無い） |
| undo_sdc（11224〜） | オーナー・当日取消の行 | 行・期待の状態 | なし | 予定（[消化] を消す 11169）・台帳・振替権の無効化 | 使わない |
| reassign（11505〜・`_lbReassignCore` の読み 11563〜11619 と書き 11621〜 を分ける） | 権限・LB_REASSIGN・今の担当＝期待の担当・**ロックの中で開始前**（設計82 §14-4 の判定＝枝 claude/reassign-hardening の `startMs <= Date.now()` → PAST をロックの後にも置く。Worker の確定も `start_at > now` でなければ STATE で戻す）・改訂2 | 行・旧の担当・新の担当・旧の担当の予定ID | 新の担当の空き（11571〜11619 の相当） | 新の担当に予定（lbrid と印を付ける）・B1 の題と説明（lbrid を残す）・台帳・旧の予定を消す | trainer_id・trainer_event_id を旧へ |
| admin_hold・block・trial_hold・trial（LP） | 権限・入力 | 担当・開始・終了・kind | B1・担当の重なり（今の `_lbAdminSlotGuard` 相当・LP は 683〜699） | 予定（lbrid・印） | 新しい行を cancelled |
| release・trial_release・trial_noshow | 権限・予定が自分の作ったものか | 予定ID・期待の状態 | なし | 予定を消す | 使わない |
| link・cal_session・move_customer | 今の判定 | 今の引数 | なし（既にある予定を相手にする） | 台帳・説明の書き換え（lbrid を足す） | 使わない |

- **説明欄を書き換える全部の経路で lbrid の行を残す**（関門① 6回目 指摘4）：reassign の新しい予定（11625 の `_lbRaSetTanto(_lbRaDesc(oldEv)…)`）・B1 の説明（11651）・体験の確定（13387〜）・紐付け（10203）・直し（13597）。書き換えの関数を1つ（`_lbDescWithRid(desc, rid)`）にし、検査で「説明欄を書く行は全部この関数を通る」を走査で固定する。説明欄の他の行（担当・channel・customer_id・attendee_count）は変えない（billing の読み・設計90 の印）。
- 書く部分は op ごとに**冪等な「当てる関数」**（`_lbApplyReserve(bk)`・`_lbApplyCancel`・`_lbApplyChange`・`_lbApplyReassign`・`_lbApplyHold`・`_lbApplyRelease`・`_lbApplyLink`・`_lbApplyTrial*`・`_lbApplyMove`）に切り出し、同期の経路と §4-4 の拾い役が**同じ関数**を呼ぶ。当てる前に D1 の行が今も op の書いた状態か（拾い役は /resv/outbox の添えた行・同期の経路は確定の応答）を見て、違えば書かずに done（`last_code='superseded'`）。
- **予定の見分け（関門① 5回目 指摘3・6）**：作るときに説明欄の最後に `lbrid：<reservation_id>` の1行を入れる（`createEvent` の options の description＝作成と同時に入る）。作った後に印 `lbResId` を付ける（owncopy が読む・S2）。冪等の確かめは「その時間・そのカレンダーに、説明欄の `lbrid：` か印のどちらかが reservation_id と一致する予定があるか」：
  - 1つ → 作らない。印が無ければ付け直す。付けられなければ job は done にしない（次の回にまた付け直すだけで、作り直さない）
  - 0 → 作る
  - 2つ以上 → 作らず dead・オーナーへ（`ambiguous`）
  - 印の無い・`lbrid：` の無い既存の予定（切り替えの前に作られたもの）を消す・[消化] にするときだけ今の名前・担当・時刻の照合（F6）を使い、**候補がちょうど1つで、別の reservation_id の `lbrid：`・印が無いときだけ**当てる。同じ時間に同じ予約の `lbrid：` の予定と照合の候補が両方あるときも `ambiguous`（自動で消さない）。
  - 説明欄の `lbrid：` は空き枠・埋まりの判定に使わない（自分の予定を外すのは印だけ・I-BK7 のまま）。人が予定を複製すると `lbrid：` も写るので、2つ以上＝ambiguous で止まる側に倒れる。
- 台帳は8列目の resId で行を探し、あれば列を合わせ、無ければ足す。
- ID：Worker が作る（設計69 §3-2 の `'W'…`・`'S'+UUID`）。台帳の8列目・11列目にそのまま入る＝今の照合が完全一致で動く。
- **ack とリース（関門① 5回目 指摘4・6回目 指摘6）**：確定の batch は job を `status='running'・lease_token=op_id+':sync'・lease_until=now+10分` で積む（同期の経路が持っている）。同期の経路が例外で書けなかった job は、その場で `/resv/ack {release:[{job_id, lease_token}]}` で pending に戻す（次の5分ごとの拾い役がすぐ拾う）。GAS ごと止まった（6分切れ）ときだけ10分を待つ。ack は**常に** `WHERE job_id=? AND status='running' AND lease_token=?`。拾い役は pending か lease_until を過ぎた running だけを新しい lease_token で借りる＝遅れて届いた古い ack は token が違うので何もしない（当てる関数は冪等なので、二重に当てても予定・台帳は1つ）。
- **規則の版（関門① 5回目 指摘5）**：前日17時・振替権の判定の写しは drift 検査に加えて、両方のファイルに同じ規則の版の定数を置き、確定の要求の rulesVer が Worker の版と違えば `RULES_MISMATCH`（何も書かない・busy_retry・数える）。片方だけ反映された間は書かない側に倒れる。

Worker の応答コード → 画面（新しい文は §4-5）：
| コード | 何も書いていないか | 画面 |
|---|---|---|
| OK | — | 今の完了 |
| SLOT_TAKEN（FACILITY・TRAINER・一意の索引） | 書いていない | 今の「この時間帯はすでに予約が入りました」 |
| NO_REMAIN | 書いていない | 今の残数なしの文 |
| NOT_FRESH | 書いていない | 「契約の情報を更新しています。少し時間をおいてもう一度お試しください（まだ何も変更されていません）」（計画書 Q9） |
| REV_CONFLICT | Worker が1回だけ計算し直して再試行した後も戻った | busy_retry（今の BUSY と同じ文） |
| STATE_CONFLICT | 書いていない | 今の「すでに取り消されています」系（取消・変更） |
| NOT_READY・TRUTH | 書いていない | busy_retry |
| INTERNAL_MISMATCH | 書いていない | busy_retry＋日次点検へ件数 |
| OP_REUSED | 書いていない | 「取れていません」（墓標が先） |
| VOIDED（GAS がカレンダーの判定で取り消した） | 書いていない（D1 は取り消し済み） | 今の NG の文（SLOT_TAKEN 等） |
| RULES_MISMATCH | 書いていない | busy_retry |
| PREVIOUS_PENDING | 書いていない | 「前回のご予約を確認しています。少し時間をおいてお試しください（まだ何も変更されていません）」 |
| OUTCOME_PENDING | 分からない | §4-5 |
| RESV_FROZEN（GAS） | 書いていない | §4-5 |

### 4-2. Worker `/resv/confirm`（合言葉・GAS だけ）
- 中身：`{op_id, op, actor:'customer'|'trainer'|'owner'|'system', customer_id, request_hash の元になる中身, …op ごとの引数}`。氏名・LINE ID は受けない（guest_name は admin_hold だけ）。
- 処理：booking_ops に op_id があれば（中身の指紋が同じなら元の結果・違えば OP_REUSED）→ 材料を読む（その会員の bookings・契約の入力 calc_contract_rows・source_version・booking_member_rev・今の引当）→ 割当器（allocate.js）で答えを出す → 設計69 §3-4 の並びで1つの batch（印・版・鮮度・状態の変更と確認・予約・引当の**差分**・枠・見張り alloc／quota／facility／trainer・outbox・booking_ops）→ `REV` で戻ったら読み直して1回だけやり直す。
- op ごとの書く行：

| op | bookings | 引当の作り直し | 振替権 | outbox の種類 |
|---|---|---|---|---|
| reserve | 新1行 | する | transfer なら used | cal_b1・cal_trainer・ledger |
| reserve_many | 新 n 行（write_token は全部同じ op_id） | 1回 | — | 行ごとに同じ3つ |
| cancel | 1行 → cancelled／consumed（note_suffix は今の機械の文） | する | consumed で付与（source_reservation_id で冪等） | cal_b1・cal_trainer・ledger・transfer_credit・cancel_note |
| change | 旧 → changed（changed_to）＋新1行 | する | — | 旧と新の cal・ledger |
| undo_sdc | consumed → cancelled | する | 無効化（note に履歴） | cal_b1・ledger・transfer_credit |
| reassign | trainer_id・trainer_event_id | しない（版だけ進める） | — | cal_trainer・cal_b1（題と説明の担当）・ledger（関門① 7回目 指摘5）。★元の担当の ID と元の担当の予定 ID は booking_ops の result_json の控え（元の状態）に入れ、cal_trainer の job は `/resv/outbox` がその控えを添えて返す＝拾い役の `_lbApplyReassign` が「新しい担当に作る（lbrid で既にあれば作らない）→ 元の担当の予定 ID の予定を消す（印か lbrid が同じ予約で、ちょうど1つのときだけ）」をやり直せる（改訂2 の関門 指摘1） |
| admin_hold・block・trial_hold・trial（LP） | 新1行（customer NULL） | しない | — | cal_b1・cal_trainer |
| release・trial_release・trial_noshow | → cancelled | しない | — | cal_b1・cal_trainer |
| link | admin_hold → 会員の予約（または新1行） | する | — | cal_b1・ledger |
| cal_session | 新1行（channel=calendar_sync） | する | — | ledger |
| move_customer | 2人の行の customer_id | 2人とも（版2つ） | 2人の振替権 | ledger |
| void | 元の op（`op_id`）が作った行だけ → cancelled（write_token で見分ける）・元の op が状態を変えた行は戻す | する | 元の op の付与・使用を戻す | なし（GAS は何も書いていない） |

- **outbox の job_id は `op_id:reservation_id:kind`**（関門① 3回目 指摘1。設計69 §3-1 の注記 `op_id:kind` は1つの op が1つの予約だけを書く前提で、reserve_many・change・move_customer で衝突する。表の形は変えない＝UNIQUE の値の作り方だけ）。1つの job は1つの予約の1つの種類。change は旧と新でそれぞれの job、reserve_many は行ごと、move_customer は書き換えた行ごとに ledger の job を積む。
- キャンセルの記録：batch の**後**に別の文で `booking_cancel_notes` へ（失敗しても取消は成功のまま・応答の recordSaved に出す・計画書 B4b）。
- 応答：コード・reservation_id・session_id・（会員の）引当の要約だけ。

### 4-3. 新しい窓口（Worker）
| 窓口 | 誰が | 中身 |
|---|---|---|
| `/resv/confirm` | GAS（合言葉） | §4-2 |
| `/resv/void` | GAS（合言葉） | §4-1 の void |
| `/resv/resolve` | GAS（合言葉）＝作業依頼 `{resvResolve:{opId, to:'commit'\|'void', startAt, trainerId, reason}}`（reason は固定の語 `customer_confirmed`／`calendar_fixed`／`other` のどれか・必須・関門① 13回目 指摘2） の中から（作業依頼は GitHub の承認＝オーナーだけが通せる・I15） | **段の遷移だけ**（`needs_owner` → committed／voided の条件つきの文・他の phase なら `NOT_NEEDS_OWNER`、既に同じ to で終わっていれば同じ結果、違う to で終わっていれば `ALREADY_RESOLVED`＝何も変えない）。要求の startAt・trainerId が op の行と違えば `MISMATCH`（別の op を取り違えない）。result_json に `resolved:{to, by:'owner', reason, at}` を足す。カレンダーの操作はしない（下の GAS の手順が先に済ませる）（関門① 12回目 指摘2・3） |
| `/resv/outbox-retry` | GAS の日次点検（合言葉）・作業依頼 | dead の job を pending に戻す（**新しい試行の回として attempts を0に戻し**、戻した回数を `last_code='retry:<n>'` に残す（n が7以上＝1週間以上直らないものは、毎日の要対応を「長期化」として別の見出しで出す。やり直しは止めない＝D1 を正として外を合わせ続ける・関門① 14回目 指摘2）・`next_at=now`・拾い役が新しい lease で借りる＝戻した後も回数の表の3回をもう一度試す・関門① 13回目 指摘3）。日次点検が1日1回、**期限なしで**全部戻す。dead が残る間は毎日オーナーへ要対応（予約日時・担当・会員の行番号だけ）（関門① 11回目 指摘1・12回目 指摘1） |
| `/resv/ack` | GAS（合言葉） | `{done:[{job_id, lease_token}]}` → 1件ずつ `WHERE job_id=? AND status='running' AND lease_token=?` で done（関門① 4回目 指摘2・5回目 指摘4）。同期の経路は確定の応答の job_id と `op_id:sync` の token を返す。拾い役は借りたときの token。`op_id#連番` の reserve_many も job_id は `op_id:reservation_id:kind` の1つの規則 |
| `/resv/member-lag` | GAS（合言葉） | 会員1人の ledger の job：dead とリースの切れた running を pending に戻し（1つの batch・リースの有効な running は触らない）、pending・running の数を返す（GAS の残数が NG のときだけ呼ぶ・関門① 18回目 指摘1） |
| `/resv/op-detail` | GAS（合言葉） | op_id で booking_ops の行・その op の bookings の行・phase・job の状態を返す（resolve の手順の①・GAS 専用・ログに出さない） |
| `/resv/outbox` | GAS（合言葉） | 拾い役：2分より古い pending を最大20件、リース（lease_token・5分）つきで返す。job（ID・時刻・種別）に加えて、**当てる関数に要る確定値を D1 の今の行から添える**（関門① 2回目 指摘1）：bookings の行（reservation_id・session_id・customer_id・trainer_id・start_at・end_at・session_min・kind・book_type・attendee_count・status・channel・payment_flag・note_suffix・changed_to・b1_event_id・trainer_event_id。admin_hold の guest_name だけ氏名）、transfer_credit なら booking_transfer_credits の行、cancel_note なら booking_cancel_notes の行（ひとことを含む）。氏名は GAS が customer_id から名簿で引く（計画書 §4-0）。この窓口は合言葉の GAS 専用で、作業依頼の結果・ログに中身を出さない（I-BK8 の `/resv/rows` と同じ扱い）。outbox の payload そのものは ID・時刻・種別のまま（行の正本は bookings） |
| `/resv/op` | 画面（LINE の ID トークン） | §2-3 の照会と墓標 |
| `/resv/truth {to:'ledger'}` | 作業依頼（合言葉） | 戻し。outbox の pending／running が0・最新の照合が双方向で一致（§5）のときだけ。見張り ready と同じ作法 |
| `/resv/status` に足す | 作業依頼 | outbox の数（pending・running・dead・最古の年齢）・確定の数（op 別×コード別）・照会の数（done・not_done・settle）・確定ごとの rows_written の分布（§6）。件数だけ |

### 4-4. 後始末の拾い役（outbox・S3）
- 同期の経路が書いて ack するのが普通。ack されなかった job（GAS の例外・6分切れ・ack の通信失敗）は、**`lbCalSyncTick`（5分ごと）の最後に相乗り**して拾う（新しいトリガーを作らない・MODEL §7）：`/resv/outbox` で借り、書き込みのロックの中で §4-1 の当てる関数を呼び、ack。予算 60秒・ロックが取れなければ次の回。
- 失敗の回数・dead・やり直しは §4-1 の「回数の表」のとおり。dead はオーナーへ LINE（件数だけ）。**開始24時間以内の予約の未処理が5分を超えたら担当とオーナーへ**（計画書 Q4 訂正）。S3 の普通の経路は同期で書くので、5分を超えるのは失敗のときだけ＝この知らせは S3 では「GAS が書けなかった」の知らせになる。
- 通知（LINE）は outbox に入れない（S3 は今の仕組みのまま）。同期の経路が通知の前で落ちた場合は通知が出ない＝今と同じ欠け方。拾い役が「同期の経路で書けなかった確定」を拾ったら、その件数を `notify_maybe_lost` としてオーナーへ（会員への送り直しはしない）。

### 4-5. 画面（LIFF）
- 押すたびに `op_id`（UUID v4）を作り、送り直しは同じ値。GAS へは今の引数に `opId` を足す（古い画面は送らない＝GAS が `'G'`+UUID を作る。古い画面には照会が無いので、`OUTCOME_PENDING` は今の BUSY と同じ文に倒す＝何も変わっていないとは言わない文を別に用意）。
- 状態と文言（日本語。英・中（簡）・中（繁）は `busy_retry` と同じ並びで実装時に足す）：

| 状態 | いつ | 文言 | 次の行動 |
|---|---|---|---|
| 待機中 | 押してから応答まで | 今の「予約しています」（取消・変更も同じ形） | ボタンは押せない |
| 照会中 | `OUTCOME_PENDING`・通信が切れた | 「通信が不安定なため、予約が取れたかを確認しています。画面を閉じずにお待ちください（もう一度押す必要はありません）」 | 5秒ごとに `/resv/op`。押してから60秒を過ぎたら settle をつける。最大90秒 |
| 確定 | `done` | 今の完了の画面 | 予約一覧を最新に |
| 取れていない | `not_done`・`OP_REUSED` | 「ご予約は取れていません（何も変更されていません）。もう一度お選びください」 | 空き枠を読み直す |
| 確認できない | 90秒で決まらない（★その端末は op_id を保存し、15分の間は次に開いたときも予約の画面の上に「前回のご予約を確認しています」を出して同じ op_id で照会し続け、その間は新しい予約のボタンを押せない。決まったら「取れていました（◯月◯日）」か「取れていませんでした」を1回出して消す。15分で決まらなければ店舗の LINE への案内だけ残す・関門① 8回目 指摘5） | 「予約が取れたか、いま確認できません。二重にならないよう、もう一度押さずに『予約の確認』を開いてください。数分たっても分からなければ店舗の LINE にご連絡ください」 | 「予約の確認」への1タップ。開いたときも同じ op_id で照会 |
| 切り替え中 | `RESV_FROZEN` | 「ただいまシステムの切り替えのため、予約・キャンセル・変更を数分間止めています（何も変更されていません）。少し時間をおいてお試しください」 | 何もしない |
- 取消・変更は「予約」を「キャンセル」「変更」に置き換え、取消の「取れていない」は「キャンセルはされていません（ご予約はそのままです）」。
- トレーナーの画面（代行・仮押さえ・ブロック・担当替え・体験の招待）も同じ文。LP の体験予約（コード.js）は照会を持たない＝`OUTCOME_PENDING` は「混み合っています。お手数ですが店舗の LINE にご連絡ください」（Worker は確定していれば体験を持っている＝人が確かめる）。

### 4-6. 鮮度（NOT_FRESH）
確定は設計69 §3-4 (1) のとおり契約の入力が新しいときだけ書く（I31）。チケット追加・契約の書き換えの直後は D1 に届くまで `NOT_FRESH`（計画書 Q9 で了承）。止まる時間の実測は S1a の `fresh_delay_log`（設計54）。**p95 が2分を超えていたら、S3 の実装でチケット追加（`addTicketRefill`）の応答の前に作り直し（/quota/rebuild）を同期で呼ぶ**（計画書 Q9 の「長ければ」）。

### 4-7. 作り直し（/quota/rebuild）との関係
truth=d1 のとき、作り直しは予約の入力を bookings から作り（§2-2）、会員ごとの版を進めて見張る（設計69 §3-4「世代の契約」・S2 で実装済みかは実装の初日に確かめる＝§14）。GAS が書き込みのたびに呼ぶ作り直し（F15）は今のまま（写しの印 I79 の covers を進めるのはこれ）。

### 4-8. 会員の付け替え（move_customer）
mergeMembers の今の手順（下見→実行）の実行の段で、台帳を書く前に Worker を呼ぶ。2人の行を同じ batch で書き換え、2人の版を進め、2人の引当を作り直す。体の記録の付け替え（設計72 段C）は今のまま。

### 4-9. キャンセルの記録の掃除（設計69 §10-6 の残り）
D1 の `booking_cancel_notes` のひとことを1年・ID を2年で消す処理を Worker に置く（`/resv/status` を呼ぶ日次点検に相乗り・新しい cron は作らない）。シートの掃除は今のまま。

### 4-10. truth を d1 にした瞬間に変わる読み手
- 作り直しの予約の入力（§2-2）・取り込みが断る（I-BK1）・確定が書ける。
- トレーナーの数値（F12）：答え合わせの `not_truth` が外れる（オーナーだけの画面）。`NUMBERS_COUNT_SRC` は未設定のまま＝件数の出どころは変わらない。トレーナーには出ない（`NUMBERS_TRAINER` 未設定）。
- それ以外の顧客・トレーナーの画面の答えは変わらない（予約一覧・空き枠は今の写しのまま・GAS が今どおり台帳とカレンダーを書く）。

---

## 5. 切り替えの手順（設計04 §11 の7手順・1コマンド）と戻し方

### 5-1. 切り替える前の条件（全部 ✅ でなければ始めない）
1. S2：本番の取り込み→照合・比較・owncopy が全部 ok（data_rev・指紋・世代が今）。`overlap_future`・`no_trainer_future`・`dup_id` が0（設計69 Q-B・Q-C はオーナーが台帳を直して0にする。★担当の空きは**台帳の5・6列目**を直す＝カレンダーを直しても台帳は直らない・F8）。
2. 一意の索引（12/1 以降の同じ枠）の形が決まり、別の migration が入っている（決定0218 Q-C・**S2 の結果で決める**）。
3. `lbResvTagBackfill` 済み・`LB_CALSYNC_TAG` on・owncopy ok。
3b. 担当替えの直し直しの記録 `LB_REASSIGN_FIX` が空（設計82 §14・日次で消し終えたか、オーナーが確かめて `lbReassignFixClear`）。d1 の後は日次の直し直しが止まるので、残った記録は拾い役に移らない（改訂2）。★前もって見るだけでなく、**§5-2 の⑥の直前（同じ実行・同じロック・freeze の後）にもう一度読み、空でなければ⑥に進まない**（①の後は担当替えも freeze で断られるので新しく積まれないが、①の前に積まれた分を取りこぼさない・改訂2 の関門 指摘1）。
4. S3 の GAS が反映済み（`LB_RESV_MODE` は無い＝今と同じ）・S3 の Worker が main（truth=ledger＝確定は NOT_READY で何も書かない）。
5. 訓練（§5-4）が合格。関門③が通っている。

### 5-2. 切り替え（`ops/job.json` の作業依頼 `{resvCutover:{to:'d1'}}`・オーナーの承認1回）
GAS の作業依頼の中で順に進め、各段の結果を Script Property `LB_RESV_CUTOVER`（段・時刻・件数）に残す。6分で終わらなければ**同じ依頼をもう一度**出すと続きから進む（再実行で前の段をやり直さない）。
| 段 | 中身 | 合格の印 |
|---|---|---|
| ① 受付を止める | `LB_RESV_MODE=freeze` | プロパティの値 |
| ② 処理中を待つ | 書き込みのロックを1回取って放す（ロックの中でモードを読むので、待っていた書き込みは freeze で断られる） | 取れた |
| ③ 未処理を出し切る | 写しの待ち（設計45）・二重書きの待ち行列を drain・`syncExistingReservations` を1回（直接入れた予定を台帳へ）→ 取り込み `lbResvExport`（全履歴・**未来の体験の予定を kind=trial で入れる**） | final・counts の skipped が全部0 |
| ④ D1 と台帳を合わせる | 照合・④の比較・owncopy（S2 の道具） | 3つとも ok |
| ⑤ 双方向の一致 | 照合の d1_only・ledger_only が0 | 0 |
| ⑥ 切り替える | `/resv/truth {to:'d1'}`（Worker が §5-2 の ready を SQL で確かめる）。GAS は freeze のまま（⑦で開ける） | truth=d1 |
| ⑦ 受付を再開する | ⑥では `LB_RESV_MODE` を d1 にせず freeze のまま、コマンドの実行の中で検査会員の予約を1件通す（§5-4 の検査会員）→ ⑥の最後の読みと鍵ごとに比べる → 合えば `LB_RESV_MODE=d1`＝受付を再開 | 確定・カレンダー・台帳・ack がそろう・比べて差が0 |
- ★①の後に動くのは**このコマンドの段だけ**：③の drain・`syncExistingReservations`・取り込みは、コマンドが**同じ実行の中で**書き込みのロックを持ったまま直接呼ぶ。通す印は引数ではなく、コマンドの関数だけが立てる実行中の変数（GAS のグローバル変数は実行ごとに別＝画面・トリガー・エディタの別の実行からは見えない・finally で消す）＋ `LB_RESV_CUTOVER.step` が今の段と一致、の両方（関門① 2回目 指摘5）。画面・トリガーの入口は freeze で断る（関門① 1回目 指摘2）。拾い役（§4-4）は freeze 中も動くが、当てるのは確定済みの job だけ（新しい確定は作らない）。
- ★人がカレンダーを直接変えること（設計46 §2-4 の直接入力）は止められない。止めるのは夜の30分（Q-1）で、③の後に入った会員のセッションの予定は、⑥の後の日次の `syncExistingReservations`（Worker を通る）で入る。休憩・ブロック・HPB は今どおり `calendar_events` の埋まり（bookings に入れない）。予約の予定（[RESERVED]・✅）を手で動かす・消すのは今も台帳に届かない既存の形（§12 の COO の点）。④の照合の直前に owncopy をもう一度取り、カレンダーの世代が③の後で変わっていれば④からやり直す（関門① 1回目 指摘3）。**⑥の条件に「未来の booked の行ごとに、期待のカレンダーごとに、期待の時刻・担当で印が一致する予定が**ちょうど1つ**（無い・違う・2つ以上＝ambiguous がどれも0）」を足し、⑥の truth の切り替えと同じ実行・同じロックの中で、切り替えの直前に**カレンダーを読み直して（owncopy を取り直し、世代が今と同じことを確かめて）**最後にもう一度数える。読めない・世代が違えば⑥に進まない**（関門① 15回目 指摘1）。この最後の読みは④の結果の使い回しではなく**必ず取り直す最後の写し**（T20 に固定）。カレンダーを人が変えることはロックで止められないので、⑦の直後にもう一度取り直し、**⑥の最後の読みと鍵ごとに比べる**（reservation_id・カレンダー・**予定ID**・開始・終了・印の集合。⑦のテスト予約は期待の集合に足す。予定ID が変わっていれば置き換えとして数える・関門① 18回目 指摘4）。★⑥で truth を d1 にしても、**⑦の比較が終わるまで `LB_RESV_MODE=freeze` は絶対の条件**（画面・トリガー・エディタの入口は全部 RESV_FROZEN）。通るのはコマンドの実行の中の、検査会員の、決めた op（予約→取消の2つ）だけ（実行中の変数・段・検査会員の customer_id の3つが全部合うとき）。検査会員の予約は⑦の中で作って**必ず取り消す**（取消も確定の窓口を通す）。期待の集合は「予約で足され、取消で消える」＝比べる時点の差は0。比較が合えば受付を再開する（関門① 18回目 指摘3・19回目 指摘1・2・4）。1つでも足された・消えた・置き換わった・時刻が変わったものがあれば要対応（関門① 17回目 指摘2）（戻さない＝D1 が正本・上の「commit の後に人が消す」と同じ扱い・関門① 16回目 指摘1）（関門① 14回目 指摘1）（owncopy の結果で数える。0でなければ⑥に進まず freeze のままオーナーへ・関門① 13回目 指摘5）。④と⑥の間（夜の数分）に人が予約の予定を消す・動かすことは止められないが、それは今も台帳に届かない既存の形で、S3 では D1 の重なりの見張りが次の予約を止める側に倒れる（空きに見えても二重予約にはならない）
- 止めている時間：①〜⑥。**取り込み（③）の所要時間は S2 の本番の結果で決める**（全履歴が1回の作業依頼に収まるか）。収まらなければ③④を2回目の依頼に分ける。

### 5-3. 戻し方（`{resvCutover:{to:'ledger'}}`）
① freeze ② ロックを1回 ③ outbox の pending を拾い役で出し切る（dead が残れば止めて一覧を出す＝行番号と種別だけ）④ D1 の予約が台帳とカレンダーに全部あることを照合で確かめる（S3 では GAS が同期で書いているので、差は③の未処理だけのはず）⑤ 双方向の一致（d1_only・ledger_only が0）⑥ `/resv/truth {to:'ledger'}` → `LB_RESV_CUTOVER` を `{dir:'ledger', step:'done'}`・`LB_RESV_MODE=ledger`（§2-2 の条件で ledger が有効になる）⑦ 再開。もう一度切り替えるときは §5-2 の①で `dir=d1` に書き換わる（関門① 2回目 指摘4）。
**スイッチを先に戻すだけにしない**（計画書の関門指摘5）：⑥の前に④⑤が通らなければ freeze のまま止まり、オーナーへ知らせる。
戻す判断（設計04 §11）：二重予約が1件／残数を超えた予約が1件／照合の食い違いが1件 → 即座に戻す。確定の失敗が増えた → 戻す。

### 5-4. 本番での訓練（1回・切り替えの数日前の夜）
1. §5-2 を本番で通す（受付を止める時間を実測）。
2. 検査会員（テスト用の会員1名・オーナーの端末）で、予約・変更・取消（無料・当日）・当日取消の取り消し・代行・仮押さえ・ブロック・枠の削除・担当替え・体験の招待の作成と取り消しを1回ずつ。毎回、D1・カレンダー・台帳・振替権・キャンセルの記録がそろうことを照合で見る。
3. 結果不明を作る：Worker の確定の窓口だけを一時的に遅らせるスイッチ（`RESV_CONFIRM_DELAY_MS`・検査会員だけ・既定 0）で GAS の予算を超えさせ、画面の照会→確定、照会→墓標→取れていない、の2つを通す。
4. §5-3 で戻す。戻した後、検査会員の予約が台帳・カレンダーに全部あり、D1 と一致することを見る。戻しの所要時間を実測。
5. 合格の線：止めた時間がそれぞれ30分以内・食い違い0・dead 0・確定ごとの rows_written の最大が §6 の見積もりの2倍以内。

---

## 6. D1 の書き込みの見積もり（決定0246・「行数×索引×回数×2」）

| 書くもの | 1回あたり（行×(1＋索引)） |
|---|---|
| bookings の新しい行 | 1×(表＋主キー＋session＋alloc_key＋customer＋部分索引2) ≈ 7。状態の変更 ≈ 4 |
| booking_ops・booking_member_rev | 2＋1 |
| booking_outbox | 3〜5 job ×(表＋job_id＋索引2) ≈ 12〜20。ack で同じ数 |
| 引当の**差分** | 変わった行 k×(表＋主キー＋索引3)×2（消す・入れる）＋トリガー k×2 ≈ 12k（普通 k=1〜3） |
| 枠の UPSERT・世代の印・markBuilt | 枠の行 M（月6〜12＋パック）×2 ≈ 15〜30 |
| **確定1回の合計** | reserve・cancel・change：**約 70〜150**（全部入れ替えなら A=40 で約630）。reserve_many(n)：約 50＋n×(7＋20＋ack 20)＋12k＝n=5 で約300。move_customer：2人ぶんの差分（約 300）。admin_hold・block・release・reassign：引当なしで約 40 |

- 1日の確定の数：**未確認**（S1a の `write_shadow_stat` の母数で置き換える＝作業依頼 `{writeShadow}`）。仮に普段 40回・25日は自動予約の会員 30名ぶんの `reserve_many` 30回。
- **S3 で増える量**：普段 40×150＋ack 40×20 ≈ **7,000行/日**、25日 ＋30×300（n=5）≈ **＋9,000行**（固定枠が会員1人で最大 n=10 でも ＋15,000）。上限は op ごと・n ごとに訓練で実測し（§5-4 の5）、§4-3 の rows_written の分布に op 別で出す（関門① 1回目 指摘8）。無料枠 10万行の 7〜14%。（全部入れ替えの案だと普段 約2.8万・25日は会員ごとにまとめても 約5万、まとめなければ1件ずつ130回で約8万＝枠に届く。だから §2-4・§2-5 を採る。）
- 今の使用量（作り直し・写し・同期など）は**未確認**（F15 のとおり既に払っている量）。切り替えの前に Cloudflare の画面で直近7日の rows written を見て、**今の最大＋上の増分が7万を超えるなら切り替えない**。
- 切り替えの日だけ：取り込み（全履歴 N 行×約7）×訓練と本番の2回。N は S2 の本番の結果で決める。25日と同じ日にしない（1/13 はかぶらない）。
- 見張り：確定ごとの rows_written（D1 の応答の meta）を Worker が数え、日次点検に「今日の合計・最大」。1日5万を超えたらオーナーへ。

---

## 7. 触る表と不変条件（MODEL の番号）

触る：bookings・booking_ops・booking_member_rev・booking_guard・booking_outbox・booking_meta・booking_transfer_credits・booking_cancel_notes（設計69 の表・migration 0041）、reservation_allocations・monthly_quota・ticket_packs・customer_sync_version（引当と枠・I1〜I9・I30）、体験の券の表（設計90・1列足す）。新しい表は作らない（墓標は booking_ops の行）。migration は1本（ALTER の1文ずつ・既定値なし）：`booking_meta.cutover_run`（切り替えの回・§2-2）と体験の券の表の D1 の reservation_id の列。migration は1本（ALTER の1文ずつ・既定値なし）：（切り替えの回・§2-2 ⑤）と体験の券の表の D1 の reservation_id の列。

守る既存：I1（used はトリガーだけ）・I3（枠と引当は同じ batch）・I4（引当の範囲は今の作り直しと同じ。書き方を差分にするのは確定だけ）・I15（合言葉）・I31／I53（鮮度）・I79（写しの印は今のまま）・I81（BUSY は何も書いていない。OUTCOME_PENDING とは別）・I-BK1〜I-BK13・I-CS1（押し出しのロック）・E-LIGHT1（ライトの長さ）。

足す（MODEL §3 に・検査を紐付ける）：
| 番号 | 不変条件 | 守る検査 |
|---|---|---|
| I-BK1 の言い直し | truth=d1 の後に書かないのは S2 の取り込み `/resv/import` だけ。カレンダーの会員セッションの取込（cal_session）は確定の窓口を通る | `bookings-import.test.js` T7-3（今のまま）・`resv-confirm.test.js` T7 |
| I-BK14 | `LB_RESV_MODE` が d1 のとき、§3 の W の関数は Worker の確定が OK のときだけカレンダー・台帳・振替権・キャンセルの記録のシートを書く。freeze は全部断る。モードは書き込みのロックの後に読む | `gas-resv-s3.test.js` T2〜T4 |
| I-BK15 | カレンダー・台帳・振替権・キャンセルの記録のシートを書く GAS の関数は §3 の表に全部載っている（表に無い関数が書いたら落ちる） | `gas-resv-inventory.test.js` T1 |
| I-BK16 | 確定の後の後始末の失敗で D1 を巻き戻さない。残りは outbox の pending として拾い役が**冪等に**当てる（予定は印 lbResId・台帳は resId で既存を探す） | `gas-resv-s3.test.js` T5・T6 |
| I-BK17 | 結果不明は OUTCOME_PENDING（BUSY と別）。照会は同じ op_id。墓標は行が無いときだけ置き、後から来た確定は OP_REUSED で何も書かない | `resv-confirm.test.js` T7・T8、`liff-resv-pending.test.js` |
| I-BK18 | truth を ledger に戻すのは outbox の pending・running が0、照合の双方向の一致が今のデータで ok のときだけ | `bookings-guard.test.js` T5c |
| I-BK19 | 確定の引当は差分で書き、最後の集合を見張り（指紋）が割当器の答えと比べる | `resv-confirm.test.js` T3〜T4（本物の SQLite） |
| I-BK20 | GAS を ledger に戻す関数は Worker の truth が ledger のときだけ通る。モードと truth の食い違いは日次点検で鳴る | `gas-resv-s3.test.js` T9 |

---

## 8. 判定できないとき何を返すか
- Worker が答えられない（読めない・古い・計算できない）→ 何も書かずに NOT_READY／NOT_FRESH（「少し時間をおいて」）。**今の GAS の判定へ落とさない**（設計04 §11）。
- 結果が分からない → OUTCOME_PENDING。画面は照会（§4-5）。
- 拾い役が当てられない・決められない → §4-1 の「回数の表」（D1 は変えない）。
- モードが無い・読めない（Script Property の例外）→ 切り替えの記録があれば freeze と同じ（書かない）。無ければ ledger（今と同じ）。

## 9. 検査（入口から通す・壊して落ちることを確かめる）
| # | 検査 | 壊して確かめること |
|---|---|---|
| T1 | `gas-resv-inventory.test.js`：GAS の全関数を走査し、書く関数の集合＝§3 の表（W・R・—）。W は書く前に `_lbResvConfirm(`、R は頭に `_lbResvRefuseUnlessLedger(` があること | 表から1行消す／W の関数から確定の呼び出しを消す → 落ちる |
| T2 | GAS の入口から（`_lbDispatch`→各関数・偽のカレンダーとシートと UrlFetch）：mode=d1 で Worker が OK のときだけ書く・NG で何も書かない・不明で何も書かず OUTCOME_PENDING | 確定の結果を見ずに書く1行を入れる → 落ちる |
| T3 | freeze で17の入口・自動予約・取込・体験が全部 RESV_FROZEN・何も書かない | 1つの関数のモード判定を外す → 落ちる |
| T4 | モードをロックの前に読むと、ロック待ちの間に freeze へ変わったときに書いてしまうことを再現 → ロックの後に読む実装で書かない | 読む位置をロックの前に移す → 落ちる |
| T5 | 確定の後に台帳の書き込みで例外 → D1 は残り、拾い役が台帳を足す。予定を消す巻き戻し（今の 8231）が走らない | 巻き戻しを戻す → 落ちる |
| T6 | 当てる関数の冪等：2回当てても予定・台帳の行が1つ | 印での既存の確認を外す → 落ちる |
| T7 | `/resv/confirm`（本物の SQLite・index.js の fetch から）：op ごとに書く行・見張り（REV・FACILITY・TRAINER・STATE・ALLOC・QUOTA・FRESH・TRUTH）・同じ op の再送・中身違いの OP_REUSED | 見張りを1行ずつ外す → 該当が落ちる |
| T8 | 墓標：行が無いとき settle → 後から確定が来て OP_REUSED・何も書かない／行があるとき settle は何もしない | 墓標の INSERT OR IGNORE を INSERT OR REPLACE に → 落ちる |
| T3b | 差分の引当：割当器の答えと最後の集合が同じ・前の引当が残らない・トリガーの used が期待と同じ（月額・チケット・ペア・振替・前借り・超過・ライト30分） | 差分の比較の1条件を外す → 見張り ALLOC で落ちる |
| T9 | `lbResvModeSet('ledger')` は Worker の truth が d1 なら断る | 確かめを外す → 落ちる |
| T10 | 切り替えのコマンド：段の途中で止めて再実行すると続きから・④⑤が ng なら⑥に進まない・戻しは outbox が残っていれば⑥に進まない | 条件を外す → 落ちる |
| T11 | LIFF：op_id を押すたびに作り送り直しで同じ・照会の5状態の文と遷移・60秒の settle・RESV_FROZEN の文（4言語） | 送り直しで新しい op_id を作る → 落ちる |
| T12 | LP の体験予約：Worker が SLOT_TAKEN なら予定を作らない | 確定の前に createEvent を移す → 落ちる |
| T13 | ライト（30分）：reserve・change・cal_session で end_at が session_min どおり・重なりの見張りが30分で効く | 長さを60に固定 → 落ちる |
| T14 | 個人情報：/resv/op・/resv/status の応答と作業依頼の結果・ログに氏名・顧客ID・予約IDが無い（件数とコードだけ）。GAS 専用の内部の応答（/resv/confirm・/resv/outbox）は ID を含むが、GAS 側でログ・作業依頼の結果・例外の文に出さない（応答を丸ごと Logger に出す行が無いことを走査で見る・関門① 3回目 指摘・中2） | 予約IDを1つ返す／応答を Logger に出す1行を足す → 落ちる |
| T15 | 差分の引当：差分の DELETE が used を戻せない（used < units でトリガーが0行）形を作ると、見張り QUOTA で戻る。引当を作り直す op（reserve・reserve_many・cancel・change・undo_sdc・link・cal_session・move_customer）は全部 confirmAllocGuards と confirmQuotaGuards を通る（op の一覧と見張りの有無を表で固定） | 1つの op から見張りを外す → 落ちる |
| T16 | `/resv/confirm` の入口：同じ op_id で中身が同じ→元の結果／違う→OP_REUSED／墓標あり→OP_REUSED／確定の batch の途中で墓標が入る→主キーで戻り OP_REUSED・何も書いていない | 入口の読みを外す → 落ちる |
| T18 | Worker の同じ答え：GAS が free と送り Worker の判定が consumed（17時をまたぐ）→ OUTCOME_CHANGED・何も書かない／振替権が D1 に無い振替の予約 → 書かない／当日取消でない行の undo_sdc → STATE | 写しの判定を外す → 落ちる。drift 検査で GAS と Worker の関数が1文字違う → 落ちる |
| T19 | 拾い役：同期の経路が台帳の前で落ちた確定を、/resv/outbox の行だけで当てて台帳・カレンダーがそろう | 添える行の1列を外す → 落ちる |
| T20 | 切り替えのコマンドの印：別の実行（トリガー・画面）から syncExistingReservations を呼ぶと freeze で断られる／戻しの完了の後は値が無くても ledger | 実行中の変数の確かめを外す → 落ちる |
| T32 | 担当替えの守り（改訂2）：d1 のとき lbReassignDailyCheck は何もしない（ledger のときだけ動く）／担当替えはロックの中で開始前でなければ PAST・Worker も開始を過ぎた行の reassign を STATE で戻す／`_lbRaFixOne` の説明欄の書き換えで lbrid の行が残る／書き手の棚卸しに `_lbRaFixOne` がある（T1） | それぞれ1行外す → 落ちる |
| T31 | ⑦の例外：freeze の間、検査会員・決めた op・コマンドの実行の3つが合うときだけ通り、別の会員・別の op・別の実行（画面・トリガー）は RESV_FROZEN／検査会員の予約は⑦の中で取り消され、比べる時点の差が0／member-lag と拾い役が同じ時に同じ job を取り合っても1つしか動かない | それぞれ1行外す → 落ちる |
| T30 | LEDGER_CATCHING_UP：ledger の job が残る会員で GAS が残数 NG→NO_REMAIN でなく LEDGER_CATCHING_UP・job が pending に戻る／残っていなければ NO_REMAIN／⑦の直後の比べ方は鍵ごと（置き換えを見つける）／book_type の往復（GAS の値→bookings→逆変換→13列目が1文字も変わらない） | それぞれ1行外す → 落ちる |
| T29 | 残数の両方の判定：GAS NG→`/resv/confirm` は呼ばない（`/resv/member-lag` だけ呼ぶ）／GAS OK・Worker NO_REMAIN→書かない・remain_diff／ペア・月額からチケットへ・レンタル・消化先の指定で、GAS の book_type と Worker の引当の source・pack が D1・題・台帳13列目で一致 | book_type を渡さない → 落ちる |
| T28 | dead→pending→当てる→また失敗→dead→翌日また pending、を実際に回して止まらない／⑥の前の owncopy に予定の無い未来の booked が1つあれば⑥に進まない／resolve の reason が無い・知らない語なら断る／op-detail に無い op は NO_OP | それぞれ1行外す → 落ちる |
| T27 | /resv/resolve：needs_owner 以外は NOT_NEEDS_OWNER／同じ再送は同じ結果・違う to は ALREADY_RESOLVED／startAt・trainerId が違えば MISMATCH／GAS の手順の途中で止めて同じ依頼をもう一度出すと予定が二重にならず段だけ進む／commit で他の埋まりがあれば RESOLVE_CONFLICT・needs_owner のまま／void で消えたことを確かめられなければ DELETE_UNCONFIRMED／dead の job は日次で期限なく pending に戻る／GAS と Worker の回数の定数が表と同じ | それぞれ1行外す → 落ちる |
| T26 | needs_owner：6回で決まらない op は自分の予定の有無で void／commit／needs_owner に進む・needs_owner の会員は PREVIOUS_PENDING のまま・resvResolve で必ず committed か voided／拾い役の commit は PREVIOUS_PENDING に当たらない／move_customer は2人とも見る／dead の job は1日1回やり直され D1 は変わらない | それぞれ1行外す → 落ちる |
| T25 | 確認中の会員：confirmed の op がある会員の次の確定は PREVIOUS_PENDING（別の端末・代行も）／作った後の読みで重なり→予定の削除が失敗→void しない・confirmed のまま／通常の経路でも commit の条件（ちょうど1つ・時刻・印）を満たさなければ commit しない／ack の token が1つでも違えば何も変えない | それぞれ1行外す → 落ちる |
| T24 | phase の遷移：拾い役が void した後に古い ack（commit:true）が来ても done にも committed にもならない／void の頭で1行だけ状態が違えば全部戻る／作った後の2回目の読みで他の埋まりがあれば作った予定を消して void／拾い役は期待のカレンダー・時刻・印がちょうど1つのときだけ commit／LIFF の15分の確認中は新しい予約を押せない | それぞれ1行外す → 落ちる |
| T23 | op の段：confirmed のまま止まった op を拾い役が、予定があれば commit・無ければカレンダーの判定で commit か void／/resv/op は committed だけ done／committed の後の void は STATE で戻る／reserve_many の void で全部の行が戻る／§3 の W の関数の中の createEvent・setDescription の全部の呼び出しが `_lbDescWithRid` を通る（走査） | それぞれ1行外す → 落ちる |
| T22 | void：確定と void の間に同じ会員の作り直しが入る形で REV が効く／void の結果不明→op は confirmed のまま→拾い役が判定して void／当てる関数が他の埋まりを見つけたら作らず要対応／change・reassign の void で元の状態に戻る／説明欄を書く全部の行が `_lbDescWithRid` を通る | それぞれ1行外す → 落ちる |
| T21 | ledger の書く前の truth の確かめ：truth=d1 なら書かない・読めなければ書かない／確定の後のカレンダーの判定が NG → void → VOIDED・何も書かない・その後の同じ op の再送も VOIDED／ack は running かつ token 一致だけ（古い token の ack は何もしない）／印を付けられなかった予定は作り直さず付け直すだけ／lbrid の予定が2つで ambiguous／規則の版が違えば RULES_MISMATCH | それぞれ1行外す → 落ちる |
| T17 | モードが無い・読めない：切り替えの記録が無ければ ledger、あれば freeze。truth=d1 のときの台帳の形の押し出しで RESV_MODE_MISMATCH → GAS が freeze に倒す | fail-closed を外す → 落ちる |
- 全部 `bash worker/test/run-all.sh` に入れる。

## 10. 個人情報（どこに出て誰が読めるか）
- 新しく D1 に入る氏名は、未登録客の仮押さえの guest_name だけ（設計69 と同じ）。体験（LP・招待）の行は氏名を持たない（名前は今どおり体験の記録の表とカレンダーだけ）。
- outbox の payload は ID・時刻・種別だけ（計画書 §4-0）。キャンセルのひとことは booking_cancel_notes にだけ（1年で消す）。
- `/resv/op` は op_id を知っている人だけが状態を読める。応答は状態と開始時刻だけ。
- 作業依頼の結果・日次点検は件数・コード・台帳の行番号だけ（I-BK8・I28）。

## 11. 日程と見込み（1/13 に入るか）
| 作業 | 日数 |
|---|---|
| Worker：/resv/confirm の op 15種（設計69 の部品を使う）・差分の引当・ack／outbox／op／truth の戻し・数 | 4.5 |
| GAS（＋1・void と積み残し・op ごとの分け方）：モード・判定と書く部分の切り分け（予約・取消・変更・当日取消の取り消し・担当替え・仮押さえ・ブロック・枠の削除・紐付け・取込・自動予約・体験7・LP の体験・会員の付け替え）・当てる関数・拾い役・断る14関数・日次点検 | 6 |
| LIFF：op_id・照会の5状態・4言語・切り替え中 | 1 |
| 検査（T1〜T14）・壊して確かめる | 2 |
| 切り替え・戻しのコマンド・訓練の道具 | 1 |
| 関門②（数回）・載せ直し | 1.5 |
| **合計** | **約16.5日**（関門①で void・op ごとの分け方・積み残しが増えた。12/15〜12/31 の17日にほぼ一杯＝余裕は約0.5日） |
- その後：GAS の反映（オーナー）1/5〜1/6 → 訓練 1/7〜1/8 の夜 → 関門③ 1/9〜1/10 → 切り替え 1/12 の夜〜1/13 → 14日照合（1/25 の自動予約を含む）→ 1/27 頃に S4 の関所。
- **ずれる条件**：S2 の本番の取り込み・照合が 12/26 までに ok にならない（台帳の直しが要る行・一意の索引の形が決まらない）→ その日数だけずれる。GAS の反映が 1/6 を過ぎる → 同じ。体験（招待・LP）と会員の付け替えを S3 から外すなら −1.5日だが、外すと §2-3 ① の「1つでも残る間は S3 に入らない」に反するので外さない。

## 12. オーナーへの質問（選べる形）
| # | 質問 | 選択肢（★推奨） | なぜ要るか |
|---|---|---|---|
| Q-1 | 切り替えと訓練で、予約・キャンセル・変更を止める時間帯（各回 最大30分の見込み） | ★夜 23:30〜翌0:30（訓練 1/7 か 1/8・本番 1/12）／朝 6:00〜7:00／オーナーが指定 | 止めている間は全員が「切り替え中」の文になる。朝の枠の締め切り（前日22時）を避ける |
| Q-2 | 止める時間を会員に事前に知らせるか | ★知らせない（夜の30分・画面に文が出る）／LINE で前日に一斉に知らせる（対外の発信） | 知らせるなら文面の承認が要る |
| Q-3 | S3 の後（1/13〜）、台帳のシート（line_reservations）と**カレンダーの予約の予定（[RESERVED]・✅）**を**手で直さない・消さない**運用にしてよいか（予約をやめる・動かすのは画面から。予定を手で消しても枠は空かなくなる） | ★よい（直す必要が出たら画面の操作か CTO への依頼で D1 から直す）／手で直す道を残す（D1 を直す管理の窓口を別に作る・＋1〜2日・1/13 は難しくなる） | 手で直した行は D1 に届かず、毎日の照合で食い違いとして出る（14日照合が止まる） |

COO に確かめたい点：トレーナー・オーナーが B1・トレーナーのカレンダーで、予約の予定（[RESERVED]・✅）を**手で動かす・消す**ことがあるか。S3 では今と同じく台帳にも D1 にも届かない（今も台帳に届かない）。頻度が高いなら S4 の前に画面へ寄せる。

## 13. オーナーにしかできない操作
- main へのマージ（Worker の新しい窓口・LIFF）。
- GAS の反映1回（1/6 まで）。
- 作業依頼の承認：訓練（切り替え・戻し）・本番の切り替え（6分を超えれば同じ依頼をもう一度）。
- 関門③の承認（切り替えの前）。
- Cloudflare の画面で直近7日の rows written を見る（§6・CEO が読めなければ）。

## 14. 確かめていないこと
- S2 の本番の取り込みの所要時間・行数（止める時間と §6 の取り込みの書き込み量がこれで決まる）。**S2 の結果で決める**。
- 一意の索引の形（決定0218 Q-C）。**S2 の結果で決める**。
- 1日の確定の数・今の D1 の rows written（§6）。
- 設計69 §3-4 の「truth=d1 の間は /quota/rebuild も会員ごとの版を進める」が S2 で実装済みか（実装の初日に quota-rebuild.js を読む。無ければ S3 で足す・＋0.5日）。
- コマンドがロックを持ったまま `syncExistingReservations`（自分で tryLock する・8697）を呼ぶとき、同じ実行のロックの取り直しが通るか（LockService の再入）。通らなければ、実行中の変数があるときは自分のロックを取らない形にする。
- GAS の UrlFetch で Worker を呼ぶ所要時間（ロックを持ったまま。予約・取消の秒数がどれだけ増えるか）。訓練で writePerf に段 `d1confirm` を足して測る。取消の秒数（設計100 の目標12秒）を超えるなら、取消の確定だけ先に呼ぶ位置を見直す。
- `CalendarEvent.setTag` を作成の直後に呼ぶと1回分の通信が増えるか（予約の秒数）。
- D1 の1回の batch の文の数（reserve_many の会員1人ぶん・最大 n＝その月の固定枠の回数×ペア）。30秒の上限に収まるか。
- Worker が `/resv/op` の照会に使う ID トークンの確かめ（auth.js）の所要時間。
- 体験の券の表に列を足す（trial-schema・設計90）ときの migration の形。

---

## 実装で設計から変えたこと（2026-12-17・Worker の確定・void・ack）
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 1 | §7 migration に「体験の券の表の D1 の reservation_id の列」 | 0055（main の 0053_karte_tr_fails と重なるため 0053 から改番）に入れない | 体験の券（設計90 の entry_tickets）は GAS のシートで D1 の表ではない（gas/LineBooking.js:12979）。列は GAS のシートに足す（GAS の実装で） |
| 2 | §2-4 引当は差分だけ入れ替える | 確定・void とも今の作り直しと同じ全部の入れ替え | 正しさは見張り（指紋・枠の used）が守る。差分は25日の書き込み量のための最適化として後で入れる（reserve_many は先に入れた）。MODEL I-BK19 に「未実装」と書いた |
| 3 | 確定の範囲 | GAS の作り直し（_edgeRebuildOne）と同じ規則を Worker に写した `rebuildRange`（記録開始月〜当月+2・全部の予約の最も先の月）。記録開始月が無ければ NOT_READY | 設計69 §3-4「期間・範囲を確定の側で独自に作らない」。GAS の規則の写し＝MONTHS_AHEAD は PushToEdge.js:4491 と同じ値（写しの検査は GAS の実装のときに足す） |
| 4 | ID の列が両方空の取り込みの行（'N'…） | 割当器に渡すときだけ col11 に alloc_key を入れる（loadCalcInput の d1 の経路・照合の逆変換は変えない） | 割当器の鍵が 'row'+i になり、引当が bookings.alloc_key と結び付かず、その会員の確定が見張り ALLOC で永久に戻るため |
| 5 | §4-3 /resv/ack | 予定の ID（events：b1EventId・trainerEventId）を同じ ack で、その op が書いた行にだけ入れる | 台帳の col12 と D1 の b1_event_id が合わないと照合が食い違う。引当には効かない（版を進めない） |
| 6 | §4-1 void の文 | 段の見張り（confirmed のときだけ）と全部か無か（控えの行の数）を頭に置き、job は done（voided）・段は voided（`$.voided.at` を足す・request_hash は変えない） | 設計のとおり。void の後の同じ op の確定の再送は VOIDED |
| 7 | §4-2 change の新の行 | 担当と人数は旧の行から（要求に持たない）・channel='change'・当日は OUTCOME_CHANGED {outcome:'consumed'}（GAS の SAME_DAY と同じ側） | GAS の changeReservationLine は日時だけを変え、担当・人数を旧の行から引き継ぐ（LineBooking.js:11380〜） |
| 8 | §4-2 undo_sdc の振替権の無効化 | 行を消さず expires_at を MAX(付与の時刻, 今−1分)・note に「無効化 …（オーナー訂正・元の期限 …）」。使われていれば TRANSFER_USED | GAS の undoSameDayCancel と同じ形（11262〜）。CHECK expires_at >= granted_at のため付与より前にはしない |
| 9 | §4-2 reassign | 鮮度を見ない頭（truth・rev だけ）＋PENDING・開始前でなければ STATE。trainer_event_id は NULL にし、新しい予定の ID は ack の events で入れる | 引当を作り直さない＝契約の入力の鮮度は関係しない |
| 10 | §4-2 admin_hold 等 | 予約ID は 'W'…・session_id は NULL（alloc_key＝予約ID）・session_min は長さが 30/60/90 のときだけ | 会員の引当の鍵を持たない行 |
| 11 | §4-2 release 等 | 行は reservationId か b1EventId（booked の customer NULL の行がちょうど1つ）で指す | GAS は予定 ID しか持たない（deleteAdminSlot） |
| 12 | §4-2 link・cal_session | 予約ID と session_id は Worker が作る（'W'…・'S'…）・同じ予定 ID の会員の予約があれば ALREADY_LINKED（見張りでも）。link は同じ予定の customer NULL の仮押さえを同じ batch で cancelled | §4-1「ID：Worker が作る」。cal_session の op_id は予定 ID から決まる＝毎日の再実行は再送 |
| 13 | §4-2 move_customer | 移す行の数（GAS が台帳で数えた値）と D1 の行の数が違えば STATE。booking_ops の customer_id は移す先、PENDING は控え $.prev.moved.from で移す元も見る。引当は from → to の順（主キーがぶつからない） | 台帳と D1 が食い違う統合をしない |

### 関門②（op の残り・Codex・read-only・スレッド 01a28230・2026-12-17）判定：指摘無し
コミット cdaa5ca。resv-ops.test.js 47本。壊して確かめた：reassign の開始前の判定（R-4）・change の void の restore（C-6）・link の仮押さえの取消（L-1）。
| 14 | §4-3 /resv/outbox | 借りる token は Worker が毎回作る（'P'+UUID）。拾い役が決められない op は `/resv/ack {needsOwner:true}` で needs_owner に（窓口を増やさない） | 呼び手の token を使い回すと古い ack が今のリースに当たる（関門② 指摘4） |
| 15 | §4-3 /resv/resolve の void | 「段の遷移だけ」でなく、確定と同じ契約の void の batch（voidCore を needs_owner から）で行を戻す | 段だけ voided にすると D1 の予約が booked のまま残る＝枠と残数が戻らない |
| 16 | §4-3 /resv/truth {to:'ledger'} | outbox に pending／running／dead が無い・確認中の op が無い・最新の照合が ok（同じ時刻に ok=0 が無い）で、予約の最後の変更・キャンセルの記録・op の最後の確定・切り替えの時刻より後 | §5-3 ⑥の条件を D1 の中で確かめる（関門② 指摘6・7） |
| 17 | §4-3 /resv/status | outbox の数と op の段の数を足した。断ったコード別の数と rows_written の分布は未実装（断った確定は何も書かないので数える場所が無い） | 訓練（§5-4 の5）までに要るかを決める |
| 18 | §4-7 /quota/rebuild（truth=d1） | 本文に `resvMode`（'d1'／無い＝ledger）を足し、truth=d1 で d1 でなければ RESV_MODE_MISMATCH。truth の見張りは ledger の間の作り直しにも1文足した（読んだ truth と違えば TRUTH_CHANGED） | §2-2 ③の「台帳の形の押し出し」を見分ける印が要る。「ledger の間は1文字も変えない」から外れるが、切り替えの瞬間に ledger の入力で作った引当を d1 の後に書かないため（ledger の間は常に通る1文） |
| 19 | §2-2「作り直しの予約の入力の出どころは truth に従わせる」 | loadCalcInput の出どころの既定を truth に（読めなければ TRUTH_UNKNOWN＝答えない）。`/quota/build` は truth=d1 の間は書かない（TRUTH_IS_D1・dry は通す）。会員ごとに回す呼び手（/quota/build・/quota/verify）は truth を1回だけ読む。`RESV_CALC_SOURCE`（resv-input.js resvCalcSource）はどこからも呼ばれていない＝非常口は無い | 関門② 指摘1：d1 の間に calc_reservation_rows（写し）から作る書き手が残ると、bookings が正本の枠・引当を上書きする |

### 関門②（/quota/rebuild・Codex・read-only・スレッド 01a28262・2026-12-17）判定：直してから（高1・中1）→ 直した
| # | 指摘 | 対処 |
|---|---|---|
| 1 高 | d1 の間に /quota/build が calc_reservation_rows から枠・引当を上書きできる | 認める。#19 |
| 2 中 | booking_meta の行が無い環境で truth の見張りが戻す | 認める。見張りも行が無い＝ledger（RB-9） |
再レビュー（スレッド 01a2826b）：高1（/quota/build が ledger と読んだ後の切り替えと競合して書ける）→ 認める。書く batch の頭に truth の見張り（RB-10）。中1（/quota/build の limit=8 の問い合わせの数がコメントの49を超える）→ 元からの数え違い（会員ごと readSyncVersion を数えていない）で、今回の増加は1回の truth の読みだけ。**直さない**（D1 の結び付けの問い合わせが Worker のサブリクエストの上限に数えられるかは未確認・既定は limit=5）。ROADMAP の確かめる欄に残す

### 関門②（outbox 系・Codex・read-only・スレッド 01a28237→01a2825e・2026-12-17）判定：直してから（高4・中3 のうち 高1・中3 を認める）→ 直した → 再レビュー 指摘無し
| # | 指摘 | 対処 |
|---|---|---|
| 1〜3 高 | ack の commit／needsOwner・resolve の commit が別の段のとき成功扱い | **却下**：`guard('state', 'NOT EXISTS (… phase = 目的の段)')` は更新が0行で段が目的でなければ見張りが入り batch ごと戻る。検査 O-5c で固定 |
| 4 高 | lease token が呼び手の値 | 認める。Worker が作る |
| 5 中 | retry の数が同じ時刻の更新と混ざる | 認める。毎回の印（payload の rtok）で数える・O-15b |
| 6 高 | 戻しが振替権・キャンセルの記録の変更を見ない | 認める。キャンセルの記録と op の時刻も比べる・O-17e。振替権は op だけが予約の行と同じ batch で書く（再レビューで書き手を全部挙げて確かめた） |
| 7 中 | 同じ時刻の ok=0 | 認める・O-17d |
| 8 中 | data_rev を見ない | **却下**：data_rev は取り込みの数で d1 の間は進まない |

## 実装で設計から変えたこと（2026-12-17・GAS の W：予約・取消・変更・当日取消の訂正）
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 20 | §4-1 ack の失敗は握りつぶして数える | **commit の ack** は回数の表で送り直し、届かなければ OUTCOME_PENDING（「取れた」と出さない・通知しない）。commit の無い ack（release・旧の job）は握りつぶして数える | 関門② 重1：commit されないまま「取れた」と出すと、拾い役の void と食い違う |
| 21 | §4-1「印の無い予定は候補ちょうど1つで別の予約の印が無いときだけ」 | 取消・変更の旧の予定は _lbS3CancelLegacy（候補の条件は今の _lbDeleteReservationEvents／_lbConsumeReservationEvents と同じ＋別の予約の印・lbrid を除く・当てた後に読み直す）。2つ以上は当てずに cal の job を拾い役へ | 関門② 重2・3 |
| 22 | §4-1 change | 予約の芯（_lbReserveCoreImpl）に旧の行（body.s3Change）を渡し、芯の d1 の分岐が op change を確定する（カレンダーを読まない判定・カレンダーの判定を予約と共有）。芯の ack は新の行の job だけ、旧の job は _lbS3ChangeOld | 判定の写しを作らない |
| 23 | §4-1 change の失敗 | 確定の後の OUTCOME_PENDING（と再送で前の実行が途中）は台帳の旧を changed のまま返す（印 _s3Pending）。確定そのものが分からないときは今どおり confirmed に戻す | 関門② 重（2回）：D1 の旧が changed なのに台帳を戻すと二重に見える。★拾い役が change を void したら台帳の旧を confirmed に戻す（拾い役の実装で） |
| 24 | §4-1 undo_sdc | ledger の「失敗したら振替権を戻す」補償は d1 ではしない。失敗した部分の job を拾い役へ | D1 が正本 |
| 25 | 台帳・記録の時刻 | Worker の応答に recordedAt（reserve）・at（cancel・undo_sdc）・credit.grantedAt を足し、GAS は同じ時刻を書く | 照合で記録日時・取消の時刻・振替権の時刻が食い違わないように |
| 26 | §3 の表の W の関数 | 予約の芯からカレンダーの判定を _lbRsvJudgeCal に、題・説明欄・種別の接頭辞を _lbRsvTitles・_lbRsvDesc・_lbRsvTypePrefix に切り出した（ledger の値は1文字も同じ） | ledger と d1 で同じ判定・同じ値 |

### 関門②（予約・取消・Codex・read-only・スレッド 01a282ba→01a282bd・2026-12-17）判定：直してから（重3・中1）→ 直した → 再レビュー 指摘無し
コミット 64389a6 → 40bb1f0。#20・#21。
### 関門②（変更・当日取消の訂正・Codex・read-only・スレッド 01a282ce→01a282d3→01a282d5・2026-12-17）判定：直してから（重1→重1）→ 直した → 指摘無し
コミット 22a0bdd・7b3fe3d → 35e5600。#23。

## 実装で設計から変えたこと（2026-12-17・GAS の W の残り11関数）
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 27 | §4-1 reassign | 並びは「確定 → 新しい担当の空き（NG は void）→ 新しい担当に予定 → 2回目の読み（新しい担当だけ・_lbS3OthersOverlap の trainerOnly）→ commit の形（新しい担当にちょうど1つ）→ B1 の題（書けなければ新しい予定を消して void）→ B1 の説明欄（lbrid）・印（書けなければ cal_b1 を拾い役へ）→ 台帳 E・F → 元の予定を消す → commit」。予約ID の形（LB_REASSIGN.ID_RE）に W を足した | B1 は予約自身で席は変わらない。ledger と違い台帳より B1 を先に＝void できる段で止める |
| 28 | §4-1 admin_hold・block | _lbAdminSlotGuard をカレンダーを読まない判定（noCal）と B1 の重なり（_lbAdminB1Busy・ledger と同じ判定）に分けた。2回目の読みは B1 だけ（今の判定の範囲）。deleteAdminSlot にロック（tryLock）を足した（今まで無かった） | モードはロックの後に読む |
| 29 | §3-3 体験の招待 | 券の表に resv_id（後から足す列・TICKET_LATE）。予定を消す部品 _lbTrialDeletePair がロックの中でモードを読み、d1 は券ごとに1つの op（'TR'+券ID・actor system）で trial_release してから消す（取り消し・Web へ・期限切れ・直しの全部）。再送は段を問わず当てに進む。**D1 で取り消した後は予定が消せなくても券を閉じる**（残りは outbox）。説明欄の lbrid は _lbTrialHoldDesc が残す | 関門② 中2：券が open のまま残ると D1 で空いた枠に招待を確定できる |
| 30 | §3-3 trialResultSave | 仮押さえで作った体験（route admin・D1 は admin_hold）は release、Web・招待は trial_noshow（Worker の trial_noshow は kind=trial だけ）。op は 'TN'+体験の行の指紋。予定が外から消えていても D1 は取り消す。D1 で取り消したら元に戻せない・noshow_kept を付けない。D1 が断れば消さずに noshow_kept='D1_<コード>' | 関門② 重1・再レビュー 中 |
| 31 | §3-3 LP makeReservation | 担当は今の判定（カレンダー）で決めてから確定し、確定の後に2回目の読み（B1・担当）。1F は commit の後に作る（判定に使わない）。OUTCOME_PENDING は「店舗の LINE へ」 | 担当を決めるのにカレンダーを読む必要がある（確定の前にも読む＝窓は今より狭い） |
| 32 | §3-2 cal_session | op_id は 'CS'+予定 ID の SHA-256 の先頭40。断られた予定は台帳に足さず line_unlinked に 'D1:<コード>'。台帳が書けなければ ledger の job を拾い役へ。**Worker：link・cal_session・change の応答に recordedAt を足した**（#25 と同じ・Worker の反映が要る） | 台帳の記録日時を D1 と同じに |
| 33 | §3-4 link | op は 'LK'+予定 ID の指紋。B1 と 1F の両方で予定を探す（取り込みは 1F も走査する） | 関門② 中2 |
| 34 | §4-8 move_customer | 実行のときだけロックの後にモードを読む（下見は読まない）。Worker は体の記録の付け替え・支払いの保留の後・台帳を書く前。断られたら体の記録の付け替えを取り消して中止。d1 は振替権のシートの顧客IDも付け替える（ledger は今どおり触らない） | D1 は振替権も移す＝シートを合わせないと照合が食い違う |

★決着（2026-12-17・決定0296 追記）：オンラインの予約は「入っていない・今後も入れない」＝今のまま。以下は当時の記録：**オンラインの予約**（1F・種別「オンライン」）は Worker が断る（resv-confirm.js normalize の bookTypeOk・S2 の取り込みも unknown_occupancy・設計69 Q5「別に設計する」）。d1 の間、日次の取り込みでは line_unlinked に 'D1:BAD_BOOK_TYPE' で落ち、残数を数えない（関門② 中1）。今オンラインの予約が入るかで、切り替えの前に設計が要るかが決まる。

### 関門②（担当替え・仮押さえ・体験・LP・Codex・read-only・スレッド 01a282f9→01a282ff・2026-12-17）判定：直してから（重1・中2）→ 直した → 再レビュー（中1）→ 直した
コミット 948dbd6・e829f38・24d9e3a・687bec9 → a85730e・cb30491。#29・#30。中3（担当替えの B1 の説明欄）は cal_b1 を拾い役へ渡す形で認めた。
### 関門②（日次の取り込み・紐付け・統合・Codex・read-only・スレッド 01a28317・2026-12-17）判定：重0・中2 → 中2 を直した・中1 は未決（上）
コミット 9bce328・8cee081・0ec0f30 → a7ebbcd。

## 改訂2（2026-12-17）担当替えの守り（設計82 §14）を取り込む
- 枝 claude/reassign-hardening（97dda15・main に未着）で GAS の書き手が1つ増える：`lbReassignDailyCheck` → `_lbRaFixOne`（元の担当の予定を消す・B1 の説明欄を書く）。§3-4 に R として足し、書き手の棚卸しの検査（`gas-resv-inventory.test.js`）にもその枝が main に入る前から載せた（その枝の gas/ を当てても通ることを確かめた）。
- d1 の間の扱い：**拾い役に寄せて日次の直し直しを止める**（§3-4 の理由）。D1 の bookings で照合し直す案は採らない：同じ後始末を2つの書き手が持つことになり、拾い役の op の段・リースと排他が取れない。
- 知らせ `_lbRaNotify` は op の確定の後（ロックの後）でそのまま使う。
- 開始前の判定をロックの中にも置く（設計82 §14-4）を、reassign の確定の前の判定と Worker の見張りに入れた（§4-1 の表）。
- 切り替えの前の条件に `LB_REASSIGN_FIX` が空を足した（§5-1 の3b）。T32。

### 改訂2 の関門①（Codex・read-only・スレッド 01a2820d・2026-12-17）判定：直してから（高1・中2）→ 直した
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | LB_REASSIGN_FIX が空の確かめと⑥の間に積まれる窓／拾い役が元の担当・元の予定 ID をどこから得るか | 認める。⑥の直前に同じ実行・同じロックで読み直す（§5-1 の3b）。元の担当と元の予定 ID を op の控えに入れ、/resv/outbox が添える（§4-2 の reassign の行） |
| — | `_lbRaSetTanto` は lbrid の行を消さない | 確認された（97dda15:gas/LineBooking.js:11536〜11539）。T32 に固定 |
| 中3 | T32 は設計の文だけで、まだ実コードを落とす検査が無い | 実装と一緒に入れる（設計の段階のため）。GAS のロックの中の開始前・Worker の STATE・境界の時刻の3つを T32 に書いた |
| 中4 | FUTURE に入れたまま main に入っても消し忘れに気づかない | 認める。FUTURE の関数が gas/ にあれば落ちる（T1-2b）。その枝の gas/ を当てると落ちることを確かめた（＝その枝を取り込んだら FUTURE を消すまで通らない） |

## 改訂3（2026-12-17）reserve_many の GAS 側（§2-5 の詰め・まとめて予約と25日の自動予約）
> 基準：枝 claude/plan46-s3-design b98862e。Worker の reserve_many は実装済み（resv-confirm.js normalizeReserve・buildPlan・checkNewAllocs・MANY_MAX=20）。この改訂は GAS 側の並びだけ。ledger のときは今の1件ずつ（芯を1件ずつ通る）を1文字も変えない。

### M-1. 何が問題か（実物で確かめた）
| # | 事実 | 根拠 |
|---|---|---|
| MF1 | GAS の残数の判定は台帳を読む。1つの op の中の前の件はまだ台帳に無い＝数えない。消化先（月額／チケット・レンタル）で book_type の接頭辞が変わる＝前の件を数えないと2件目以降の book_type（billing の計上）が今と違いうる | getBookableRemaining（LineBooking.js:6628）→ _lbResvSessions（6367）。_lbBookTypePrefix（BookingRules.js:90） |
| MF2 | 自動予約の月の上限（autoBookCap）も芯の中で台帳を数え直す＝同じ op の前の件を数えない | _lbReserveCoreImpl の autoBookCap（_lbResvSessions） |
| MF3 | カレンダーの判定（B1 の重なり・担当の空き・連続ルール）は今は前の件の予定ができてから次の件を読む。連続ルールはその日の予定を読む | _lbRsvJudgeCal・_lbConsecCheckAt（5956・d0〜d0+24h） |
| MF4 | Worker は断る（NO_REMAIN・REMAIN_DIFF は items の番号つき）とき booking_ops を書かない＝同じ op_id で中身を変えて送り直しても OP_REUSED にならない | resv-confirm.js confirmRoute（batch の前に return）・buildPlan |
| MF5 | void は op の全部の行を戻す（全部か無か）。void した op_id は以後 VOIDED＝同じ op_id は使えない | voidCore |
| MF6 | Worker の重なりの見張り（施設・担当）は items の番号を返さない（op 全体の SLOT_TAKEN） | booking-guard.js confirmOverlapGuards |
| MF7 | ack は done 60件・events 60件まで＝reserve_many 20件×3つの job でちょうど収まる | resv-confirm.js ACK_MAX・MANY_MAX |

### M-2. 並び（d1・ロックの中・1会員）
1. **ロック → モード**：まとめて予約は今の tryLock（20秒）、自動予約は会員ごとに _lbTakeWriteLock（BUSY は今の取り直し 3・6・10秒）。モードはロックの後に読む。d1 でなければ今の1件ずつ（ledger は今どおり／freeze は芯が RESV_FROZEN を返す＝自動予約は保留）。ロックの前に読んだモードは道を選ぶだけ（ロックの後の芯・確定が最後に決める）
2. **判定（書かない）**：件ごとに芯 `_lbReserveCoreImpl` を「判定だけ」で呼ぶ＝今と同じ関数でカレンダーを読まない判定とカレンダーを読む判定（_lbRsvJudgeCal）まで通り、Worker を呼ぶ前・書く前に戻る。印はサーバーが作る custInfo にだけ置く（`custInfo._s3Judge`・body は見ない）。★**仮の予約**：同じ op で先に通した件を、その会員の台帳の読み（_lbResvSessions）の後ろに足す（大域 `_LB_S3_PEND`・会員 ID が同じときだけ・判定の間だけ・finally で消す）。足す形は台帳の行と同じ（startAt・channel・book_type・人数 1・packKind normal）＝MF1・MF2 は今の1件ずつと同じ答え
3. **1日1件**：同じ回（round）には JST の同じ日を2件入れない。2件目は次の回へ回す＝前の回の予定と台帳ができてから判定する（MF3 は日の中で効くので、今の1件ずつと同じ答え。同じ op の中の重なり＝MF6 も起きない）
4. **確定**：通った件をまとめて reserve_many（20件まで。超えれば分ける）。**op_id**：自動予約は `'A' + 対象月(yyyyMM) + '_' + 会員ID`、まとめて予約は画面の opId（無ければ 'G'+UUID）。2つ目以降の op（次の回・やり直し）は同じ値に `'#' + n`（n=2,3,…）＝決まった作り方で、再実行は同じ列をたどる。応答ごと：
   | 応答 | どうする |
   |---|---|
   | OK | 5 へ |
   | NO_REMAIN・REMAIN_DIFF（items つき） | その件を取れなかった（NO_REMAINING／BUSY）に入れ、残りの件を **2 の判定からやり直して**（外した件は仮の予約に入らない＝残りの消化先・book_type が外した後の答えになる）**同じ op_id** で送る（MF4・何も書いていない）。数える remain_diff |
   | OP_REUSED・VOIDED | 前の実行がその op_id を使った＝次の n で同じ中身を送る（n の上限 12・尽きたら保留・数える） |
   | 再送（replay）で phase committed | 5 へ（当てる関数は冪等：予定は lbrid、台帳は予約ID で探す・ack は done 済みと committed を通す） |
   | 再送で confirmed・needs_owner／PREVIOUS_PENDING | 結果が分からない（7）／PREVIOUS_PENDING |
   | items の無い SLOT_TAKEN（MF6） | /resv/member-lag を聞く。追いついていなければ保留（LEDGER_CATCHING_UP）。追いついていれば **その回を1件ずつの芯に戻す**（op は親＋'#'+n+'s'+k・今の d1 の1件の並び） |
   | それ以外の断り（NOT_FRESH・NOT_READY・REV_CONFLICT など） | 自動予約は会員ごと保留（次の実行）。まとめて予約はその回の全部を同じコードで取れなかった |
   | OUTCOME_PENDING | 結果が分からない（7） |
5. **当てる**：件ごとに予定（B1・担当・lbrid・印）を作る → 全部作った後に件ごとの2回目の読み（_lbS3OthersOverlap）→ 重なりが1つでもあれば **op の全部の件の予定を消し、消えたことを確かめてから void**（MF5）→ void できたら重なった件を取れなかった（SLOT_TAKEN）にし、残りを次の n で 2 からやり直す（やり直しは2回まで・尽きたら残りは取れなかった BUSY）。消せない・void が分からない → 7。重ならなければ commit の形（全部の件）→ 台帳（件ごと・無ければ足す）→ /resv/ack {commit, done, release（台帳が書けなかった件の ledger）, events（件ごと）}。commit が届かなければ 7
6. **通知**：今のまま（まとめて予約はロックの後に1通・自動予約は会員ごとに1通）。取れた件だけ created／booked
7. **結果が分からない**（D1 は confirmed のまま・拾い役が決める）：自動予約はその会員を保留（冪等の印を付けない・お知らせを送らない・設計47 §7 と同じ。拾い役が決めた後の再実行は台帳で「既にある予約」として数える）。まとめて予約は code OUTCOME_PENDING と opId（確かめる op）を返す。既に commit した前の回は created に入れて返す

### M-2b. 決まりの補い（関門① スレッド 01a28323 の指摘で足した）
- **回は1つずつ最後まで進める**：回 k の 2〜5（判定・確定・予定・2回目の読み・台帳・commit）が全部終わってから回 k+1 の判定に入る。回の中は1日1件なので、連続ルール（_lbConsecCheckAt はその日の予定だけを読む）・B1・担当の判定は、前の回の予定が既にカレンダーにある状態で読む＝今の1件ずつと同じ（高2）
- **判定だけの契約**：芯は custInfo._s3Judge が真なら、モード d1 で _lbRsvJudgeCal を通った直後に `{success:true, _s3Judged:{…}}` を返し、Worker の確定・予定・台帳・通知のどれも呼ばない（d1 の確定の分岐の前で返す）。モードが d1 でなければ判定だけの呼び出しは BUSY（判定だけを ledger で書かせない）。outcome の記録は判定のときは書かず、確定の結果で1回ずつ書く（高1）
- **結果が分からない回は必ず保留の道へ**：自動予約で OUTCOME_PENDING・再送の confirmed／needs_owner・PREVIOUS_PENDING・LEDGER_CATCHING_UP は BUSY と同じ「保留」（skipped に入れない・冪等の印なし・お知らせなし）。検査 M7 で冪等の印とお知らせが無いことを見る（高3）
- **仮の予約を足す読み手は _lbResvSessions だけ**：自動予約の「既にある本人の予約」の突き合わせ（_lbResvSessionsWithLen・12230 → _hitOf）は**今も会員ごとに最初に1回だけ**全部の候補について行い、その後に取った予約とは突き合わせない（今の1件ずつも同じ）。後の回の候補（同じ日の2件目）と前の回で取った予約との関係は、今と同じくカレンダーの判定（_lbRsvJudgeCal）と2回目の読みで見る＝前の回の予定は既にカレンダーにある。だから突き合わせに仮の予約を足さない（中1 は結論だけ認め、理由を差し替えた・再レビュー）
- **判定の値をそのまま確定と当てるに使う**（再レビュー 高）：判定だけの戻り値 `_s3Judged` は {trainerId, startMs, endMs, sessMin, isTrial, att, kind, typePrefix, channel}。reserve_many の各件の trainerId・startAt・sessionMin・bookType（typePrefix から '_' を外した値）・attendeeCount・channel はこの値だけから作り、予定の題・説明欄・台帳もこの値で書く（判定し直さない・再計算しない）。Worker の応答の reservations[i] の startAt・endAt が送った件と違えば当てずに結果が分からない（7）
- **仮の予約は1回の判定の間だけ**（再々レビュー 中1）：_LB_S3_PEND は回の判定（2）の間だけ置き、確定（4）に入る前に消す。Worker が外した件・やり直しで外した件は、次の判定で仮の予約に入らない。前の回で取った件は台帳にある（台帳が書けなかった件は ledger の job が残る＝次の回の前に member-lag を聞き、追いついていなければ保留）
- **お知らせ**（再々レビュー 中2 は却下）：再実行で「既にある予約」だけの会員にも取れた日を並べて知らせるのは今の設計47 §7（保留の会員は取り終えた実行で、取れていた分も含めて1回だけ送る）。保留の会員には前の実行でお知らせを送っていない＝二重にならない。保留でない会員は冪等の印で再実行の対象にならない
- **言葉**：この節の「件」は予約1つ、「回（round）」は1つの op にまとめる件の束
- **op_id の長さ**：まとめて予約の画面の opId は 70文字までのときだけ親に使い（'#'+n の余地）、長ければ 'G'+UUID（中2）
- **2回目の読みと拾い役は同じ判定の集まり（op 単位）**：op の全部の行について「他の埋まりと重ならない（_lbS3OthersOverlap）」かつ「commit の形（_lbS3CommitShape）」。1行でも満たさなければ op の全部の行の予定を消し、全部消えたことを確かめてから void。同期の経路と拾い役（M-5）で同じ関数を呼ぶ（中3）

### M-3. §4-1 の並びから変えること（理由）
- **reserve_many はカレンダーの判定を確定の前に置く**（§4-1 は確定 → カレンダーの判定 → NG なら void）。理由：void は op の全部を戻す（MF5）。まとめて予約・自動予約は「担当が休み」などでカレンダーの判定が NG の回が普通にあり、確定の後に判定すると、1回の NG で op ごと void・残りを送り直す＝確定と void の batch（どちらも引当の全部の入れ替え）が NG の数だけ増える。§4-1 で確定を先にした理由（読みと作成の間に Worker の往復を入れない）は、作った後の2回目の読み（§4-1・関門① 8回目）が閉じる：その間に人が入れた予定は2回目の読みで見つかり void になる＝二重予約にならない。代わりに void になる回数が少し増える（25日6時・まとめて予約は会員1人の操作）
- 1件ずつの予約・変更・取消などは §4-1 のまま

### M-4. 今の1件ずつ（ledger）と答えが変わりうる所（少なく取る側）
- 自動予約の月の上限（_budget）：Worker の断り・2回目の読みの重なりで取れなかった回の分は上限に戻すが、**その回の判定で上限のために外した後ろの日付は取り直さない**（今は前の回が取れなければ後ろの日付が取れる）。起きるのは GAS と Worker の残数が食い違ったときと、作った直後に人が予定を入れたときだけ。数える `many_shortfall`
- 同じ日の2件目は次の回＝op が1つ増える（D1 の書き込みが1回増える）
- 自動予約は会員1人ぶんの判定・確定・予定・台帳の間ロックを持つ（1会員 n 回で約 n×2秒。25日6時）。他の書き込みは今どおり10秒待って BUSY

### M-5. 拾い役（§4-4）での reserve_many
- confirmed の op は **op 単位**で決める：全部の行について commit の形（期待のカレンダーごとに lbrid／印が一致する予定がちょうど1つ・他の埋まりが重ならない）を見る。全部の行が揃い他の埋まりと重ならないときだけ op を commit して残りを当てる（一部の行だけ commit することは無い）。予定が無い行があれば、その行のカレンダーの判定をやり直し、通れば作って2回目の読み。1つでも NG・形が合わない行があれば、op の全部の行の予定を消して確かめてから void（顧客にまだ「取れた」と出していない段）
- committed の後の job は行ごと（job_id に予約ID が入る）

### M-6. 検査（T-M・入口から：_lbBatchReserve と autoBookRecurringPatterns を本物のソースで vm・Worker は本物の SQLite）
| # | 確かめること |
|---|---|
| M1 | 3回（別の日）が1つの op（confirm は1回）・committed・予定は B1・担当に3つずつ・台帳3行（Worker の ID） |
| M2 | ★2回目の判定に1回目が仮の予約として入る（判定に渡る台帳の読みに1回目がある・消化先が変われば book_type も今の1件ずつと同じ）。壊し：仮の予約を足さないと落ちる |
| M3 | Worker の NO_REMAIN（items）→ その回を外して同じ op_id で送り直し・OP_REUSED にならない |
| M4 | 2回目の読みで1回が重なる → 全部の予定を消して void → 残りを '#2' で取り直す（取れた2回・取れなかった1回） |
| M5 | ★同じ日の2回 → 回が2つ（op が2つ・2つ目の判定は1つ目の予定を見る）。壊し：1日1件を外すと落ちる |
| M6 | 再実行：前の op_id が使われていれば（OP_REUSED）'#2' |
| M7 | confirmed のまま（commit が届かない）→ 自動予約は保留（冪等の印なし・お知らせなし）／まとめて予約は OUTCOME_PENDING |
| M8 | ledger：今のまま（confirm を呼ばない・台帳の ID は 'L'…） |
| M9 | items の無い SLOT_TAKEN → 1件ずつに戻す |

### 改訂3 の関門①（Codex・read-only・スレッド 01a28323→01a28325→01a28327→01a28329・2026-12-17）判定：直してから（高3・中3 → 高1・中2 → 中2）→ 直した → 指摘無し
| # | 指摘 | 対処 |
|---|---|---|
| 1回目 高1〜3・中2・中3 | 判定だけの契約・回の順序・結果が分からないときの保留・op_id の長さ・2回目の読みの単位 | 認める。M-2b |
| 1回目 中1 | _lbResvSessionsWithLen に仮の予約が入らない | 結論は却下（理由は2回目の指摘で差し替え・M-2b） |
| 2回目 高 | 判定の値と確定の入力の結び付き | 認める。判定の値だけから確定・予定・台帳を作る（M-2b） |
| 3回目 中1 | Worker が外した件が仮の予約に残る | 認める。外した後は判定からやり直す・仮の予約は判定の間だけ |
| 3回目 中2 | 既にある予約だけでも「お取りしました」 | 却下：設計47 §7 のまま（保留の会員には前の実行で送っていない）。4回目で実コードに一致と確認 |

### 改訂3 の実装（e75ff01）で設計から変えたこと
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 35 | M-2 の1 自動予約は会員ごとに _lbTakeWriteLock | 書き込みのロックの1か所 `_lbS3ManyWithLock`（_lbTrialWithLock と同じ形・13関数目）から取る | 設計47 のロックの構文の検査（gas-lock-syntax ④）が呼び手を数える |
| 36 | M-2 の7 保留の道 | 自動予約の候補のループで RESV_FROZEN・OUTCOME_PENDING・PREVIOUS_PENDING・LEDGER_CATCHING_UP も BUSY と同じ保留（ledger の道も） | 切り替え中・結果が分からないときに「お取りできませんでした」と冪等の印を付けない |

### 改訂3 の関門②（Codex・read-only・スレッド 01a28337・2026-12-17）判定：指摘無し
コミット e75ff01。gas-resv-s3-many.test.js 28本。壊して確かめた：仮の予約を外す→M2-2・M2-3 落ち／1日1件を外す→M5-2・M5-3 落ち。

## 改訂4（2026-12-17）拾い役の GAS 側（§4-4・M-5 の詰め）
> 基準：枝 claude/plan46-s3-design 84d1ed5。Worker の窓口（/resv/outbox・/resv/op-detail・/resv/ack・/resv/void）は実装済み・変えない。この改訂は GAS の拾い役だけ。

### P-1. 事実（実物で確かめた）
| # | 事実 | 根拠 |
|---|---|---|
| PF1 | /resv/outbox は最大20件を借り、op ごとに phase・kind・decideAttempts・reassigned、予約ごとに D1 の今の行（rows）・振替権（credits）・キャンセルの記録（cancelNotes）を添える。needs_owner・voided の job は借りない。committed で attempts が3に届いた job は dead にする | worker/src/routes/resv-outbox.js outboxRoute |
| PF2 | 1つの op の job が20件を超える（reserve_many 20件×3）＝1回で op の全部の job は借りられない。op の全部の行は /resv/op-detail（rows・writtenByOp）で読める | resv-outbox.js opDetailRoute |
| PF3 | ack は全部か無か。commit・needsOwner は phase='confirmed' のときだけ。done は借りた token と一致する job だけ | resv-confirm.js ackRoute |
| PF4 | void を受ける op は reserve・reserve_many・change・reassign・customer NULL の新1行（admin_hold・block・trial_hold・trial）だけ | resv-ops.js voidPlanOf |
| PF5 | 同期の経路は「予定を作る → 2回目の読み → commit の形 → 台帳 → ack commit」。commit の前に GAS が止まると op は confirmed のまま。commit の後に当てきれなかった job は release（すぐ pending）か、リース切れ（10分）で戻る | _lbS3ReserveApply・_lbS3Hold・_lbS3Reassign |
| PF6 | 体験の招待（trial_hold）の券・LP の体験（trial）の記録と 1F の予定は commit の**後**に GAS が書く（D1 の行からは作れない） | LineBooking.js 13654〜13656・_lbS3LpTrial の呼び手 |

### P-2. 入口と並び
- `lbCalSyncTick` の最後（_lbTrialReconcile・lbTrialNoticeStage の後）に `_lbS3Pickup(_wsT0)` を1行足す（新しいトリガーは作らない）。例外は外へ出さない
- 入る条件：モードが d1（_lbResvMode）・tick の経過が3分未満。どちらかでなければ何もしない（ledger の間は outbox が空＝今の動きは変わらない）
- 書き込みのロックを `_lbTakeWriteLock('PICKUP')` で取る（待ちは今の WAIT_MS）。取れなければ次の回（数える pickup_busy）
- ロックの中で /resv/outbox を1回借りる → op ごとに下の P-3・P-4 → 予算60秒（op に入る前に見る。超えたら残りは何もしない＝リースで戻る）→ ロックを放す → 知らせ（P-6）

### P-3. committed の op：job を行に合わせる（当てる・冪等）
「D1 の今の行（rows）に外を合わせる」1つの関数を job の種類ごとに置く（op の種類で分けない。行が無い job は当てない）。当てられた job だけを ack {done}（借りた token）。当てられない job は ack しない（リース5分で戻る・3回で dead＝Worker が数える）
| job | 行の status | 当て方 |
|---|---|---|
| ledger | 何でも | 台帳の行を9列目の予約ID で探す。**無い**：booked・consumed・changed なら recordReservationLine（開始・担当・channel・book_type・人数・session_min・予約ID・session_id・記録日時＝recorded_at_raw・B1 の予定 ID は D1 の値。氏名・LINE ID は名簿（MAP_SHEET）を customer_id で引く・引けなければ当てない）→ status が booked でなければ7列目を合わせる。cancelled で行が無い＝何もしない（済み）。**ある**：7列目（booked→confirmed・他は同じ語）・9列目（予約ID＋note_suffix・'?other' は '|?other'＝resv-input.js と同じ）・5・6列目（担当）・3列目（顧客ID・違えば2列目の氏名も名簿から）・13列目（空なら b1_event_id）を、違う所だけ書く |
| cal_b1・cal_trainer | booked | そのカレンダー（cal_trainer は行の trainer_id の担当のカレンダー・無い担当は済み）に、開始・終了が同じで印か lbrid が予約ID の予定が**ちょうど1つ**あれば印を付け直して済み。0：b1_event_id（cal_trainer は trainer_event_id）の予定が同じ開始ならその予定に lbrid と印を付けて済み（紐付け・取り込みの予定）・それも無ければ**作り直さず**当てない（§4-1「人が消した予定は作り直さない」→ dead → オーナー）。2つ以上：当てない |
| 〃（reassign の op） | booked | cal_trainer：新しい担当にちょうど1つを確かめた上で、控え reassigned の元の担当の予定（oldTrainerEventId）を元の担当のカレンダーから消す（同じ開始で、別の予約の印・lbrid が無いときだけ・無ければ済み）。cal_b1：B1 の自分の予定の題の担当の姓（元→新）・説明欄の担当の行（_lbRaSetTanto）・lbrid・印を合わせる |
| 〃 | cancelled・changed | 自分の予定（印・lbrid）を両方のカレンダーから消し、無ければ印の無い旧い予定を今の照合（_lbS3CancelEvents＝取消と同じ部品・氏名は名簿）。customer NULL の行（仮押さえ・ブロック・体験）は照合を使わず、自分の予定と b1_event_id・trainer_event_id の予定（同じ開始・別の予約の印が無い）だけを消す。**trial_noshow の op の cal_trainer は消さない（済み・今のまま）**。undo_sdc の op の cal_b1 は [消化] の予定を消す（自分の予定・無ければ _lbSdcDeleteConsumedEvent に台帳の行） |
| 〃 | consumed | B1 は [消化] に・担当は消す（_lbS3CancelEvents の当日の形） |
| transfer_credit | — | 振替権のシートを source_reservation_id で探す。無ければ _lbGrantTransferCredit（D1 の granted_at・expires_at）で足し、**足した行も既にある行も同じ合わせ方**で1列目（顧客ID）・3列目（期限）・4列目（used_at）・6列目（note）を D1 に合わせる（違う所だけ）。D1 の行が無い＝当てない |
| cancel_note | — | 記録のシート（_lbCnReady が ok のときだけ）に res_id が無ければ _lbCnRow（D1 の値）で足す。シートが無い・見出し違い＝今の同期の経路と同じく済み |

### P-4. confirmed の op：決める（op 単位・M-5）
- 判定の無い op（cancel・undo_sdc・release・trial_release・trial_noshow・link・cal_session・move_customer）：ack {commit:true} → 借りた job を P-3 で当てる
- 判定のある op（reserve・reserve_many・change・reassign・admin_hold・block・trial_hold・trial）：/resv/op-detail で op の全部の行を読み、対象＝`writtenByOp` かつ status booked の行。期待のカレンダー＝reassign は新しい担当のカレンダーだけ、他は _lbS3Cals（B1＋担当）。行ごとに自分の予定（印・lbrid）を数える
  | 読めた形 | どうする |
  |---|---|
  | 全部の行で「期待のカレンダーごとに開始・終了が同じ予定がちょうど1つ・他に自分の予定なし」かつ 2回目の読み（_lbS3OthersOverlap・change は旧の開始を除く・reassign は担当だけ）が false、かつ op が trial・trial_hold **でない** | ack {commit:true, events}（行ごとの予定 ID）→ P-3。数える pickup_commit（＝同期の経路で書けなかった確定＝notify_maybe_lost） |
  | 自分の予定が1つも無い | /resv/void。数える pickup_void |
  | それ以外（片方だけ・時刻違い・2つ以上・重なる・trial／trial_hold で予定がある） | 全部の行の自分の予定を消し、消えたことを確かめて（_lbS3DeleteMine）から /resv/void。消せなければ何もしない（次の回） |
  | 読めない・void が分からない | 何もしない（リース10分で次の回） |
- **予定が無い行の「判定のやり直し」はしない（§4-1・M-5 から変える）**：void に倒す。理由：判定（関門・連続ルール・1F・空き）を D1 の行だけから作り直すと、同期の経路の判定の写しがもう1つできる（写しを作らない）。顧客にはまだ「取れた」と出していない段（画面は照会で not_done＝「取れていません」）。自動予約（25日）はその会員が保留＝次の実行で取り直す
- **trial・trial_hold は拾い役では commit しない**（PF6・関門① 01a2835d 高・01a28360 高）：予定があれば消して void、無ければ void。理由：commit の後に GAS が書くもの（trial_hold の券・trial の知らせ・LP の記録・体験の記録・1F）は D1 の行から作れない。confirmed のままの op には、それらはまだ書かれていない（同期の経路は commit が通ってから書く）＝誰にも届いていない（招待の URL は券と同じ実行でしか返らない・LP の画面は「店舗の LINE へ」）
  - 同期の経路の並びは変えない（券を commit の前に書く案は採らない）。前に書くと、拾い役が void した後に券が open のまま残り、期限切れの掃除（_lbTrialDeletePair → trial_release）が D1 の STATE で毎回断られて券が閉じない＝別の穴を作る
  - 残る欠け方：commit が通った後・券／知らせを書く前に GAS が止まる（または ack の応答だけが失われる）と、D1 は committed・予定はあるが券・記録が無い。ledger の今（予定を作った後・券／知らせの前に止まる＝予定だけ残る・コード.js 765〜782・LineBooking.js 13654〜13664）と外の見え方は同じで、違いは D1 にも committed の行があること（枠は D1 でも塞がる＝安全側・照合で見える）。D1 を戻さない（顧客に出しうる段）。トレーナーの画面は OUTCOME_PENDING（「確かめてください」）を出しているので、人が見て仮押さえを消す
  - trial_hold の2回目の読みは B1 だけ（#28・admin_hold と同じ今の判定の範囲）。拾い役も同じ引数（担当を読まない）。担当の重なりまで見るのは今の判定を広げる変更なので S3 では入れない（関門① 01a28360 高は理由を付けて却下）
- void が通った後：op-detail を読み直し、op の全部の行の台帳を P-3 の ledger で合わせる（台帳に行がある行だけ＝change の旧を confirmed に戻す #23・作った行の台帳があれば cancelled）
- decideAttempts が DECIDE_MAX（6）に届いても決まらない（読めない・消せない）：ack {needsOwner:true}・オーナーへ要対応（P-6）

- **他の埋まりの読み**（関門① 中）：_lbS3OthersOverlap の引数を同期の経路と同じにする：change は旧の行の開始を exStart・reassign は trainerOnly・admin_hold・block は担当を渡さない（B1 だけ・#28）・担当のカレンダーが無い担当は期待のカレンダーも B1 だけ（_lbS3Cals）

### P-5. 個人情報
- 拾い役が扱う氏名は名簿から引いて台帳・予定に書く（今の同期の経路と同じ所だけ）。数・記録・メールには予約日時・担当・op ID・件数だけ（氏名・顧客ID を書かない）
- /resv/outbox・/resv/op-detail の応答はログに出さない

### P-6. 知らせと数（数える LB_RESV_STAT に足す）
- 足す鍵：pickup_busy・pickup_applied・pickup_apply_fail・pickup_commit・pickup_void・pickup_needs_owner・notify_maybe_lost
- オーナーへのメール（_lbHealMail・その回に1通だけ・あるときだけ）：needs_owner にした op（予約日時・担当・op ID）／拾い役が commit した op の数（notify_maybe_lost：会員への知らせが出ていないかもしれない・送り直しはしない）
- 「開始24時間以内の未処理が5分を超えたら担当とオーナーへ」（§4-4）は今回入れない（dead は日次点検の要対応・P-3 の当てられない job は3回で dead）→ 残り

### P-7. 検査（gas-resv-s3-pickup.test.js・_gas-s3-world.mjs で GAS は本物のソース・Worker は本物の SQLite）
| # | 確かめること |
|---|---|
| K1 | 予約の同期の経路で commit の ack を落とす（500）→ op は confirmed・予定はある → 拾い役（リースを過ぎた時刻）→ commit・台帳1行・job は done・/resv/op は done |
| K2 | 予約の同期の経路で予定を作る前に止める（予定なし）→ 拾い役 → void・台帳なし・/resv/op は not_done |
| K3 | B1 だけある（担当の予定なし）→ 拾い役 → B1 の予定を消して void |
| K4 | 予定はあるが他の埋まりが重なる → 消して void |
| K5 | committed で台帳が書けなかった（release）→ 拾い役が台帳を足す（Worker の ID・記録日時）→ done |
| K6 | 取消（cancel）の同期の経路で予定を消す前に止める → 拾い役 → commit・予定が消え台帳が cancelled・（当日）振替権とキャンセルの記録 |
| K7 | change の confirmed で新の予定が無い → void → 台帳の旧が confirmed に戻る（#23） |
| K8 | reassign の committed で元の担当の予定が残った（cal_trainer を release）→ 拾い役が元の予定を消す |
| K9 | trial（LP）の confirmed で予定がある → 消して void（commit しない） |
| K10 | 読めない（getEvents が例外）が6回 → ack needsOwner・メール1通（氏名なし） |
| K11 | モードが ledger → /resv/outbox を呼ばない |
| K12 | 2回目の拾い役（同じ状態）→ 何も変えない（冪等）|
| K13 | reserve_many 8件（job 24）の commit が届かない → 1回目は20件だけ借りて op 全体を判定・commit → 2回目で残りの job を当てる |
| K14 | trial_hold の confirmed で予定がある → 消して void |
| 壊し | ①commit の条件の「他の埋まり」を外す → K4 が落ちる ②void の後の台帳合わせを外す → K7 が落ちる ③trial の除外を外す → K9 が落ちる |

### 改訂4 の関門①（Codex・read-only・スレッド 01a2835d→01a28360→01a28362・2026-12-17）判定：直してから（高1・中2 → 高2・中1）→ 直した → 指摘無し
| # | 指摘 | 対処 |
|---|---|---|
| 1回目 高 | trial_hold・trial は commit の後に券・記録を書く＝拾い役の commit で欠ける | 認める。拾い役は commit しない（P-4） |
| 1回目 中 | 振替権のシートの6列目（note）が _lbGrantTransferCredit で入らない | 認める。足した行も同じ合わせ方 |
| 1回目 中 | 他の埋まりの読みの引数 | 認める。同期の経路と同じ引数（P-4） |
| 1回目 中 | reserve_many の job が20件を超える検査が無い | 認める。K13 |
| 2回目 高 | 券を commit の前に書く案の競合 | 案を撤回（void の後に券が閉じなくなる）。競合は同じ ScriptLock で起きない（3回目で確認） |
| 2回目 高 | trial_hold の2回目の読みが担当を見ない | 却下：#28（今の判定の範囲）。S3 で判定を広げない |
| 2回目 中 | trial の却下理由の書き方 | 認める。「D1 にも committed の行がある」違いを明記 |

### 改訂4 の実装（907578b・0ff8283）で設計から変えたこと
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 37 | P-2 書き込みのロック | _lbS3PickupWithLock（14関数目・LB_LC.WRITE_OPS に pickup）。lbCalSyncTick の体験の知らせの後（gas-trial-log R1 は拾い役の1行だけを後ろに許す） | 設計47 のロックの構文の検査が呼び手を数える・体験の知らせを遅らせない |
| 38 | P-3 cal の取消系 | 自分の予定を探す幅（前後12時間）に開始の違う自分の予定があれば当てない（dead → オーナー） | 関門② 重：_lbS3CancelEvents は予約の時間だけを探す＝ずれた予定を残したまま済みにしない |
| 39 | P-3 ledger | 台帳の行は9列目の予約ID、予約ID が session_id の旧い行は12列目で探す（'N'… は探せない＝当てない） | resv-input.js idWasInCol8 と同じ |
| 40 | P-3 transfer_credit | used_at・note は NULL＝空も D1 に合わせる | 関門② 中 |

### 改訂4 の関門②（Codex・read-only・スレッド 01a2836c→01a28370・2026-12-17）判定：直してから（重1・中3・軽1）→ 直した → 指摘無し
重1（#38）・中1（#40）・軽1（知らせの日時を借りた行から）を認めて直した。中2 は却下：(a) 判定の幅の差は「人がずらした自分の予定がある」ときに void 側に倒れるだけ（commit はちょうど1つで時刻一致のときだけ）(b) 'N'… は取り込み（origin=ledger）だけが作り、Worker の予約ID は 'W'… ＝origin を見ずに同じ判定。検査 33本（壊して確かめた：重なり・void の後の台帳・trial・trial_hold・ずれた予定・振替権の空）。run-all 292本。

### opId の配線と D1_READY（655e218・7eb8c39・91d3b02・53a401e）で設計から変えたこと
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 41 | §4-5 画面の op_id | 画面から届く opId は _lbScreenOpId で **UUID v4（小文字）だけ**を受け、形の外は捨てる（GAS が 'G'+UUID を作る）。入口は _lbDispatch の15の case・旧い公開の入口 doPost・liffApi・LP の doGet → makeReservation | 関門② 重：op_id は全体で1つの名前＝短い・決まった値を先に使うと他人の操作を OP_REUSED にできる。推し量れない値だけにする |
| 42 | §3 の T1-7 | LB_RESV_D1_READY を true（W・R の全部が WIRED。_lbRaFixOne は別の枝＝FUTURE。main に入れるときは同じ変更で R の頭・WIRED・FUTURE を直す＝棚卸しの検査が落ちる） | 本番は LB_RESV_MODE が未設定・ledger の間は何も変わらない（d1 になるのは値 d1・記録 dir=d1・READY の3つが揃うときだけ） |

### opId の配線の関門②（Codex・read-only・スレッド 01a2837c→01a28388→01a2838d→01a28395・2026-12-17）判定：直してから（重2・中1 → 重1 → 重1）→ 直した → 指摘無し
重「画面が opId を作っていない」は次の作業（LIFF）。重「reserve_many の OP_REUSED で次の番号へ」は却下（改訂3 M-2 の決まり・同じ押下の前の送りの続き・他人の UUID は #41 で起きない）。中「op_id の名前が全体で1つ」→ #41。旧い入口・LP の入口の漏れ（重）→ 直した。検査：gas-resv-inventory T1-8〜T1-11（どれも外すと落ちることを確かめた）。run-all 292本。

### 画面（LIFF・§4-5）の実装（42c8708・24aa483・4682b90・bf7b8c9）で設計から変えたこと
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 43 | §4-5 照会の窓口 /resv/op（LINE の ID トークン） | GAS の line_resvOp（handleLineGet が ID トークンを確かめる）→ lbResvOpState が合言葉で /resv/op。返すのは状態だけ。d1 でなければ {d1:false}。照会の opId は _lbScreenOpRef（UUID v4＋まとめて予約の '#n'・'#nsk'） | Worker の /resv/op は合言葉だけ（I-BK17）。画面から Worker を直接呼ぶ窓口を増やさない |
| 44 | §4-5 押してから60秒で settle・最大90秒 | 応答の後から5秒ごと・12回目から settle・18回で「確認できない」（回数で数える） | 押してから応答までの時間を足すと settle が早くなる側＝遅い側に倒す |
| 45 | §4-5「確認できない」端末に op_id を15分 | {opId, at, who}（who＝ID トークンの sub の FNV-1a 指紋）だけを localStorage に。予約の日時は置かない（「取れていました」の文から日時を外した）。別のアカウントなら捨てる。**代行（トレーナーの端末）は覚えない**。ホームの帯で照会し、その間は本人の確定・まとめて予約を送らない | 関門② 重：同じ端末の別のアカウント・トレーナーの端末を15分止めない・端末に予定を残さない |
| 46 | §4-5 照会の結果で画面を移す | 照会の間に別の画面へ移った・別の枠を選んだ後は画面を移さず知らせるだけ。d1 の答えを一度も受けない（古い GAS・通信が続けて落ちた）ときは今の照合（_verifyBooked）へ | 関門② 重：古い予約の完了の画面へ勝手に移さない。画面が GAS より先に出ても今と同じ |
| 47 | §4-5 取消 | OUTCOME_PENDING と通信の失敗の両方で同じ opId を照会（_cxlWatch）。決まらなければ押させない。端末には覚えない（押し直しは Worker が PREVIOUS_PENDING か STATE で止める） | 関門② 重 |
| 48 | §4-5 トレーナーの画面（代行・仮押さえ・ブロック・担当替え・枠の削除・当日取消の訂正・体験の招待） | opId を送る・断りの文は画面の言語。**照会はしない**（OUTCOME_PENDING は「結果を一覧でお確かめください」） | 範囲を絞った（トレーナーは一覧で確かめられる・同じ会員の確認中の op は Worker の PREVIOUS_PENDING が止める） |
| 49 | 改訂3 まとめて予約が分からないで止まったとき | 次の回へ回した件（同じ日の2件目）は取れなかった件（PREVIOUS_PENDING・送っていない）として返す | 関門② 中：どの欄にも出ない件を作らない |

### 画面の関門②（Codex・read-only・スレッド 01a283b7→01a283c2→01a283c8→01a283cd・2026-12-17）判定：直してから（重5・中3 → 高1 → 中1）→ 直した → 指摘無し
却下：繰り返し予約に opId が無い（お客様の繰り返し予約は止めてある＝LB_CUSTOMER_RECURRING=false）／取消の「確認できない」を端末に覚えない（押し直しは Worker が止める）／トレーナーの操作を前回の押下で止めない（代行は覚えない）。検査 liff-resv-op.test.js 24本（直した所を1つずつ外すと落ちることを確かめた）・gas-resv-s3-pickup K17・gas-resv-s3-many M7b。run-all 293本。

### 画面と GAS の入口の関門③（Codex・read-only・スレッド 01a283ce・2026-12-17）判定：ledger の今なら出してよい（条件つき）
画面だけ・GAS だけ・両方の3通りで、ledger の今は挙動が変わらない（opId は今の GAS が無視・照会は UNKNOWN_ACTION／d1:false で今の照合へ・端末に覚えない）と確認。残った2つは却下：①LP の体験予約に opId・照会が無い＝§4-5 の決まり（LP は照会を持たず「店舗の LINE へ」）。d1 で分からないまま残った体験は拾い役が commit せず void する（改訂4）＝送り直しで二重にならない ②ledger の間に通信が切れて画面を離れて押し直す二重は今と同じ（この変更で増えない）。運用の条件：GAS を出す前に Worker の truth が ledger であること（§2-2 ⑥・読めなければ GAS は書かずに BUSY）。

### main（#134 まで）との合流の関門②（Codex・read-only・スレッド 01a283db・2026-12-17）判定：指摘なし（軽1 → 直した）
衝突は liff/index.html の script の版だけ（numbers.js＝main の 2026-12-18d・trial.js＝枝の 2026-12-17a）。数字の画面（NumbersUI.rows の open）と §4-5（帯・照会・showScreen のフック）は両方残ると確認。版の印：WORKER 2026-12-18b・LIFF 2026-12-18e・LB_HEALTH_BUILD 2026-12-18b（expected-builds.json）。軽「LIFF_BUILD の固定を履歴だけにすると版上げ忘れを見ない」→ 先頭が 2026-12-18d 以降・18d が履歴に残る、の2つに（壊して落ちることを確認）。_lbRaFixOne は main に未合流＝棚卸しは変えない。run-all 293本。

### main（#135 まで）との合流の関門②（Codex・read-only・スレッド 01a283e8・2026-12-17）判定：問題なし
衝突3つ（liff/index.html の LIFF_BUILD と script の版・worker/src/index.js の WORKER_BUILD・liff-numbers-target.test.js）。main の 18e の上に S3 を 18f で足す・numbers.js＝main の 2026-12-18e・trial.js＝枝の 2026-12-17a・数字の検査は main の 18px（5か所）を採り S3 の 20px を捨てた。S3 の照会・帯と main の戻る（_staffBackToDetail・rsvBack→NumbersUI.back）は両方残ると確認。版の印：WORKER 2026-12-18f・LIFF 2026-12-18f・LB_HEALTH_BUILD 2026-12-18b。run-all 294 本通過。

### main（#136 まで）との合流の関門②（Codex・read-only・スレッド 01a28655・2026-12-18）判定：問題なし
衝突3つ（liff/index.html の LIFF_BUILD・worker/src/index.js の WORKER_BUILD・liff-numbers-target.test.js）は版の印だけ。main の 18j／18f の上に S3 を WORKER 2026-12-18k・LIFF 2026-12-18g で足す（枝の 18f を付け替え・main の版は履歴に残す・検査に「18f 記録の画面の保存の前に」が履歴に残ることを足した）。S3 の recordedAt と設計111 改訂3〜6（summaryNote・owner）は両方残ると確認。GAS は main 側の変更なし＝LB_HEALTH_BUILD 2026-12-18b（expected-builds.json と一致）。中「3ファイルが UU のまま」→ git add して合流のコミット ca18fec。run-all 294 本通過。

### 枝の全体の関門③（Codex・read-only・スレッド 01a283dd・2026-12-17）判定：ledger の今なら Worker → PR のマージ → GAS の順で出してよい
ledger の間に D1 の予約の正本へ書く経路は無い（Worker へ送るのは _lbResvLedgerTruthCheck の /resv/status {light} だけ）。順番が崩れた4通り（GAS が先・Worker が古い・liff だけ新しい・liff が古い）も害なし（旧い Worker も /resv/status は truth を返す・recordedAt は d1 の応答だけで使う・古い画面の opId なしは _lbScreenOpId で捨てて GAS が作る）。
| 重さ | 指摘 | 対処 |
|---|---|---|
| 中 | 書く関数のロックの中で /resv/status を読む。UrlFetchApp に timeout が無く、Cloudflare が受けたまま返さないとロックを握って待ち、同時の操作が BUSY になる（LineBooking.js:8213-8217・15104-15127） | **受け入れる**。決定0296 Q-4（Cloudflare 停止中は予約も止まる）の範囲。顧客には busy_retry の文が出る（黙って落ちない）・ledger_truth_unknown を数える。ロックの前に読むと切り替えとすれ違う（§2-2 ⑥）。UrlFetchApp は timeout を指定できない。訓練（1/7〜1/8）で /resv/status の所要を実測する |
| 重（d1 だけ） | trialInviteConfirm が Worker を呼ばない（13739-13783） | **却下**。設計どおり（§3 の表：仮押さえ→確定は枠を変えない・D1 は trial_hold の行のまま） |
| 中（d1 だけ） | 画面の line_linkUnlinked が opId を送らない（liff/index.html:2722） | **却下**。_lbS3Link の op は予定 ID からの決まった値（'LK'+指紋）＝押し直しても同じ op で二重にならない |

## 改訂5（2026-12-23）次の S3 の GAS（1/6 までに反映・訓練の前）：体験の取り込み・照合の所要時間・切り替えの前の宿題
> 基準：main bfbc928（#159 まで・設計112・115・116・担当の変更 改訂3 を含む）。handoff「次の S3 の GAS に入れるもの一覧」の1・2・4。3（overage の SUM）は任意＝この版では入れない。4 の⑤（admin_hold の担当の変更の op）は LB_REASSIGN_HOLD が既定 off＝切り替えまで off のまま＝後回し（d1 の間は今どおり `_lbReassignHoldCore` が R で断る）。

### V-1. 事実（実物で確かめた）
| # | 事実 | 根拠 |
|---|---|---|
| VF1 | S2 の取り込み `_lbResvCalendarOnly` は招待の予定（説明欄に `channel：invite_hold`／`channel：trial_invite`）を `trial_skip` で外し、数だけ `trial_skipped` に出す。照合も同じ数を counts に足す | PushToEdge.js `_lbResvCalendarOnly`・`_lbResvReconcileInner` |
| VF2 | `/resv/check` の reconcile で ok を妨げない鍵は match・note_other・tc_match・cn_match・cal_match・tc_no_source・overage_diff だけ＝`trial_skipped` が0でなければ ok=0（12/22 の ok=0 の原因の1つ） | routes/resv.js NEUTRAL |
| VF3 | 招待は台帳に行が無い（確定も題と説明だけ＝§3-3）。1つの券＝B1 と担当の予定の2つ。説明欄に `担当：<名前>`・印・`券：T<14桁><16進6>`。開始・終わりは券と同じ | LineBooking.js `_lbTrialHoldDesc`・`_lbTrialEvMatches` |
| VF4 | truth=ledger の間は Worker が trial_hold を NOT_READY で断る＝今ある招待は全部 D1 に行が無い。d1 の後の取り消し（`_lbTrialDeletePair`）・来なかった（trialResultSave）は、券に resv_id が無ければ B1 の予定 ID（`b1EventId`）で D1 の行を指す（Worker は booked・customer NULL の行がちょうど1つのときだけ当てる） | resv-ops.js normalizeRelease／buildRelease・LineBooking.js 14464・15271 |
| VF5 | S3 の trial_hold が作る行：kind=trial・customer NULL・book_type '体験'・channel 'trial_hold'・占有2軸・consumes_quota 0 | resv-ops.js holdRow・LineBooking.js 14498 |
| VF6 | LP の体験（makeReservation）の予定は説明欄に固定の印が無い（担当・電話・メールだけ）。台帳にも行が無い | コード.js 754〜757 |
| VF7 | 照合は台帳を2回読み・Worker の4表を全部読み・カレンダーを読む。12/23 は 244 秒で予算 210 秒（TIME_BUDGET_MS）を超え、どこで時間を使ったかが結果に出ない | PushToEdge.js `_lbResvReconcileInner`・ROADMAP 12/23 |
| VF8 | `_lbS3Reassign`（d1）は B1 の題を書いた後に読み直さない。拾い役の `_lbS3PickReassignB1` も同じ。ledger の経路（`_lbReassignCore`）は読み直し、違えば `_lbRaRestoreTitle` で戻す | LineBooking.js 12240〜12257・`_lbS3Reassign` ④・`_lbS3PickReassignB1` |
| VF9 | Worker の `cal_session` は `link` と違い、同じ B1 の予定の customer NULL の仮押さえ（admin_hold・trial）を cancelled にしない。残ると新しい会員の行と施設・担当が重なり、確定の重なりの見張り（confirmOverlapGuards）で cal_session が断られる＝取り込んだ会員のセッションが D1 に入らない | resv-ops.js buildLink（`if (n.op === 'link')`） |
| VF10 | d1 で作った仮押さえの予定（B1・担当の ✅）には仮押さえの予約 ID の印（tag lbResId・説明欄の lbrid）が付く。link は B1 の印を付け替えるが担当の ✅ は付け替えない。cal_session はどちらも付け替えない。印が別の予約のままだと、担当替え（`_lbRaImpTrIs`）・拾い役（`_lbS3PickOtherRid`）が断る側に倒れる | `_lbS3Link`・`_lbS3CalSessions`・`_lbRaImpTrIs` |
| VF11 | 設計115（開始後のオーナーの無料取消）の d1 の経路は、Worker が取り消した後に `_lbS3CancelEvents`（名前と時刻の照合）で消す。消せなければ cal の job を拾い役へ戻して commit する。ledger の経路は B1 の1件を先に決め（`_lbOcaCalCheck`）・消して読み直し・残れば台帳を書かない（I-OCA2） | LineBooking.js `_lbS3Cancel`・`_lbOcaDeleteEvents` |

### V-2. 体験の取り込み（§3-3 ★・§5-2 ③ の実装）
- **入れるもの**：未来（今日の0時以降に始まる）の招待の予定。B1 と担当の予定を**券 ID で1組にする**（時刻で組むと同じ時刻の2人の招待の B1 を取り違える）。**券 ID が読めない予定は組まない**：その予定1つを券なし（ticket 空）の item で送り、Worker が 'trial_no_ticket' で書かずに数える（時刻で組み直さない・関門① 1回目 高2）。
- **送る形**：item `{ kind:'trial', ticket, calendarId, eventUid, trainerId, startAt, endAt, b1EventId, trainerEventId }`。開始・終わりは B1 の予定（施設の埋まり）。担当は担当のカレンダーの持ち主。
- **Worker（calendarToBooking）**：kind 'trial' を受ける（ticket が `T\d{14}[0-9a-f]{6}` でなければ 'trial_no_ticket'）。行は S3 の trial_hold と同じ形（kind=trial・customer NULL・book_type '体験'・channel 'trial_hold'・占有2軸・consumes_quota 0・status booked）＋ origin 'calendar'・b1_event_id／trainer_event_id。**B1 の予定が無い体験（担当の予定だけ）は 'trial_no_b1' で書かない**（施設を塞いでいない予定に施設の占有を付けない・b1EventId で指せない）。B1 と担当の時刻が違う・担当の予定が無いは trainerId が空＝今の 'no_trainer_future' で書かない。どちらも counts の skipped に出る＝§5-2 ③ の「skipped が全部0」で止まる（黙って落とさない）。
- **trial_skipped を ok を妨げない鍵にしない**（NEUTRAL に足さない）。取り込みで体験が入れば、照合のカレンダーの件数（`cal_items` と D1 の origin=calendar の booked の数）に体験が含まれ、`trial_skipped` は無くなる。GAS は `trial_skipped` を出さない（数える物が無い）。取り込みの counts に `cal_trial`（送った体験の数）を足す（final の記録・ok には関わらない）。
- **LP の体験（VF6）は入れない**：印が無く、題（氏名を含む）で見分けることになる。台帳の体験の B1 と取り違えると、重なりの検査で台帳の行ごと書かれなくなる。入れないときの扱い：S3 の間は calendar_events の埋まり（印なし＝埋まりのまま・own-copy.js）で二重予約にはならない。切り替えの前に作った LP の体験の「来なかった」は D1 に行が無く `trial_noshow` が STATE_CONFLICT＝予定を消さず `noshow_kept` に理由（今の「消せなかった」と同じ・見える）。**S4（calendar_events の埋まりをやめる）の開始の条件に「切り替えの前に作った LP の体験の未来の予定が0（全部過ぎた）か、体験の記録（設計90 の trial_id＝B1 の予定 ID）から D1 に入れた」を足す**（§14・S4 の設計の持ち物。満たさなければ S4 に入らない・関門① 1回目 低5）。
- **数字（設計84）への影響**：truth=d1 の後だけ D1 から数える（I-NUM7）。取り込んだ招待の行は S3 の trial_hold の行と同じ形＝S3 で新しく作る招待と同じ数え方（確定済みは billing と同じく体験・仮押さえは開始の前に確定か取り消しで消える）。
- **設計90 I-TRI17 を改める**：「/resv の取り込みは招待の予定を kind=trial・origin=calendar として入れる（券 ID で1組）。B1 の無い体験は trial_no_b1・担当の分からない体験は no_trainer_future で書かず数える。calsync の埋まりからは除外しない」。Worker が trial_invite を cal_bad で断るのはそのまま（kind は 'trial' だけ受ける）。

### V-3. 照合の所要時間と §5-2 ④
- 照合の結果（成功・時間切れ・例外の3つとも）に**段ごとの所要（秒）**を1行で出す：台帳の読み・Worker の4表・カレンダー・台帳の突き合わせ・カレンダーだけの予定・振替権とキャンセルの記録・台帳の読み直し・保存。時間切れは「どの段で切れたか」を出す。保存しない・ok を残さない（今のまま）。
- **§5-2 ④ は「1回の実行で検査を1つ」**（照合・比較・owncopy を別の実行に分ける）。1つの実行で3つを続けて呼ばない。終わらなかった検査は同じ依頼を出し直す（続きは段の記録から・前の検査をやり直さない）。予算は今の TIME_BUDGET_MS のまま（変えるのは所要の数字を見てから）。**判定の値は今の仕組みのまま**：時間切れの照合は保存せず ok を残さない＝⑥の SQL_TRUTH_READY（reconcile の ok が今の回）が通らない＝切り替えない。所要は「どの段を直せば予算に入るか」を決める材料で、合否には使わない（関門① 1回目 中4）。訓練（§5-4）の合格の線に「照合・比較・owncopy がそれぞれ1回の実行で ok を保存できた（所要を記録）」を足す。

### V-4. 切り替えの前の宿題（handoff 4 の①〜④）
1. **`_lbS3Reassign` の B1 の題を読み直す**（VF8）：書いた後に読み直し、違えば `_lbRaRestoreTitle` で元へ戻す。戻せて・自分の新しい予定を消せたら void（何も変えていない）。戻せない・消せない・再送（committed）は拾い役へ（OUTCOME_PENDING）。拾い役の `_lbS3PickReassignB1` も書いた後に読み直し、違えば false（やり直し・3回で dead＝オーナーへ）。
2. **`cal_session` も同じ B1 の仮押さえを閉じる**（VF9）：Worker の buildLink で仮押さえを探す条件から `op === 'link'` を外す（kind admin_hold・trial・customer NULL・booked・同じ b1_event_id がちょうど1つ／2つ以上は STATE_CONFLICT）。同じ batch で cancelled・応答に releasedHold。
3. **閉じた仮押さえの予定の印を付け替える**（VF10）：一度きりの手当てにしない＝**outbox の job にする**（cal_session は毎日同じ op の再送で、2回目からは ALREADY_LINKED で GAS の手当てに届かない・関門① 1回目 高1）。
   - Worker：仮押さえを閉じたら、op の控え（prev）に `released: { rid, trainer_id, start_at, end_at, b1_event_id, trainer_event_id }`（閉じた行の値）を残し、/resv/outbox の op に添える（reassigned と同じ）。新しい行の trainer_event_id は、閉じた行の担当が同じなら閉じた行の trainer_event_id を引き継ぐ。job は新しい行の cal_b1（link は今のまま・cal_session は ledger に足す）と、**閉じた行の担当が新しい行と同じで trainer_event_id があるときだけ** cal_trainer（担当が違う・担当の予定 ID が無い仮押さえは cal_trainer を作らない＝担当の予定は今のまま触らない・関門① 3回目 中1）。仮押さえが無い cal_session は今のまま ledger だけ。応答の releasedHold も同じ値（GAS がその場で当てる）。
   - GAS（その場）：B1 の予定（予定 ID）と担当の予定（released の trainer_event_id で引く）が「印が無い」か「閉じた仮押さえの ID の印」で・開始が同じときだけ、印（tag・lbrid）を新しい予約 ID に替える。当てられた job を done、当てられなかった job を release（拾い役へ）。時刻や題で探さない（関門① 1回目 中3）。
   - ★job の形（関門① 2回目 高1・中3）：`_lbS3CalSessions` は応答の releasedHold（rid・trainer_event_id）を cf に持ち、印の付け替えをその場で試し、**job の種類ごとに** ok を持つ（ledger＝台帳を書けた・cal_b1＝B1 の印・cal_trainer＝担当の印）。`_lbS3CalSessionsAck` は `_lbS3Link` と同じく種類ごとに done／release を分け、commit は done だけ（release した job は pending に戻る＝ack は done の job の分だけの見張り・release は見張らない）。仮押さえの無い cal_session は今どおり ledger だけ。replay（2回目以降の再送）は保存済みの応答＝同じ job ID・同じ releasedHold が返る＝job は増えない。replay の commit 済みの job は ack が done の見張りで断る＝今の _lbS3CalSessionsAck と同じ扱い（ack_fail を数える・拾い役が当てる）。
   - ★outbox の添え方（関門① 2回目 高2）：/resv/outbox の ops[opId] に `released: prev.released || null` を足す（reassigned と同じ行）。/resv/op-detail の op にも同じ値と、その rid を rows に足す。
   - 拾い役（_lbS3CalConverge の booked）：予定 ID で引いた予定に別の予約の印があっても、それが op の released.rid なら付け替える（それ以外の別の印は今どおり断る）。3回当てられなければ dead＝オーナーへ（今と同じ）。
4. **設計115 の d1 の経路**（VF11）：開始後のオーナーの無料取消は、Worker が取り消した後に ledger と同じ消し方（`_lbOcaDeleteEvents`＝前もって決めた B1 の1件を消し読み直す）を使う。消せなければ cal の job を拾い役へ戻して commit する（D1 は正本として取り消し済み・取り消しは void できない）。拾い役が当てるまでの間を見えるようにする：`oca_b1_left` を数え、応答に `calLeft:true`。**請求側が D1 を見る案は採らない**（請求は別のシステム・S4 の範囲）。**commit しない案も採らない**（confirmed のまま残しても拾い役が決めて同じ消し方をするだけで、請求に乗る時間は変わらない）。

### V-5. 検査（入口から・壊して落ちることを確かめる）
| # | 中身 | 壊し方 |
|---|---|---|
| V5-1 | 招待3つ（仮押さえ・確定済み・直し中）が item の kind 'trial' 3つになる・b1EventId が券の hold_b1_id・trainerEventId が担当の予定 | 券 ID の組を時刻の組に戻す（同じ時刻の2人で取り違える）|
| V5-2 | 同じ時刻の2人の招待が券ごとに正しく組む | 同上 |
| V5-3 | 本物の Worker（SQLite）で取り込み → trial_release（b1EventId）が当たる＝切り替えの前の券を D1 の行で取り消せる | calendarToBooking の b1_event_id を外す |
| V5-4 | B1 の無い体験は trial_no_b1 で書かない | trial_no_b1 の分岐を外す |
| V5-5 | 照合の counts に trial_skipped が出ない・cal_match に体験が入る | |
| V5-6 | 照合の結果に段ごとの所要が出る（時間切れでも） | |
| V5-7 | `_lbS3Reassign`：題の読み直しが違う → 題を戻し自分の予定を消して void | 読み直しを外す |
| V5-8 | cal_session：同じ B1 の admin_hold を cancelled（同じ batch）・2つ以上は STATE_CONFLICT | `op === 'link'` を戻す |
| V5-9 | cal_session・link：releasedHold の B1 と担当の ✅ の印が新しい予約 ID になる（その場）・その場で当てられなければ job が残り、拾い役が released.rid の印を付け替える・ALREADY_LINKED の再送でも job は残っている | 付け替えを外す／拾い役の released の分岐を外す |
| V5-11 | 券 ID の無い招待の予定は組まずに trial_no_ticket | ticket の検査を外す |
| V5-10 | 設計115 d1：B1 が消えない → cal の job が release・calLeft | `_lbOcaDeleteEvents` を `_lbS3CancelEvents` に戻す |

### V-6. MODEL
- I-BK27（新）：切り替えの取り込みは未来の招待の予定を kind=trial・origin=calendar で入れる（券 ID で1組・B1 の無いものは書かず数える）。照合の ok を妨げない鍵に trial_skipped を足さない。検査 gas-resv-s3-trial-import.test.js
- I-BK28（新）：cal_session と link は同じ B1 の customer NULL の仮押さえを同じ batch で閉じ、GAS は閉じた仮押さえの予定の印を新しい予約 ID に替える。検査 同上
- I-TRI17 を V-2 の文に改める


### 改訂5 の関門①（Codex・read-only・スレッド 01a2a333→01a2a336→01a2a338・2026-12-23）判定：直してから（高2・中2・低1 → 高2・中1 → 中1）→ 直した → 実装へ
| 回 | 指摘 | 対処 |
|---|---|---|
| 1 高1 | cal_session は毎日同じ op の再送で、2回目から ALREADY_LINKED＝その場の付け替えが失敗すると二度と直らない | 認める。付け替えを outbox の job に（V-4 ③） |
| 1 高2 | 券 ID が読めない予定を時刻で組むと同じ時刻の別の券と取り違える | 認める。組まずに trial_no_ticket |
| 1 中3 | 担当の予定を探す情報（予定 ID）が応答に無い | 認める。released に閉じた行の予定 ID・担当・時刻 |
| 1 中4 | 所要は判定に使う値が無い | 合否は今の仕組み（時間切れは ok を残さない＝⑥に進まない）と明記・訓練の合格の線に足した |
| 1 低5 | LP の体験の S4 の前の条件の持ち主が無い | S4 の開始の条件として §14・S4 の設計の持ち物に |
| 2 高1・中3 | _lbS3CalSessionsAck が新しい cal の job を台帳の結果で全部 done にする・種類ごとの契約が無い | 認める。種類ごとの ok で done／release（「★job の形」） |
| 2 高2 | released が /resv/outbox に渡らない | 認める。ops[opId].released・op-detail（「★outbox の添え方」） |
| 3 中1 | 担当が違う・担当の予定 ID が無い仮押さえの cal_trainer の契約が無い | 認める。その場合は cal_trainer を作らない |

### 改訂5 の実装で設計から変えたこと
- 無し（V-5 の検査は gas-resv-s3-trial-import.test.js I1〜I6・gas-resv-s3-sync.test.js S6・S7・gas-resv-s3-reassign.test.js A7・owner-cancel-after.test.js ④-2・④-5・gas-trial-contract.test.js R1〜R5 を改めた）。link の担当の印の付け替えは sync と同じ部品（_lbS3RetagReleased）で、link 単独の検査は足していない（K2 は担当の予定 ID の無い仮押さえ＝cal_trainer を作らない側）

### 改訂5 の関門②（Codex・read-only・スレッド 01a2a34b・2026-12-23）判定：指摘無し
run-all 308 本（RUN_ALL_JOBS=4・TZ=UTC の両方）。壊して確かめた：券の組・b1_event_id・trial_no_b1／trial_no_ticket／kind・題の読み直し・buildLink の仮押さえ・付け替え・拾い役の released・設計115 の d1

### 改訂5 の関門③（Codex・read-only・スレッド 01a2a34e・CEO が当てた・2026-12-23）判定：会員・トレーナーへの直接の害は無し（中2）
| # | 指摘 | 対処 |
|---|---|---|
| 中1 | 照合の calItems は Worker が書かない招待の予定（trial_no_ticket・trial_no_b1・no_trainer_future）も数える＝cal_count_diff が立ち、何が原因か分からないまま ok=0 | 直した。GAS に Worker と同じ条件の1か所の判定 `_lbResvCalSkipCode` を置き、照合は書く予定を**予約 ID（Worker の migrationId と同じ 'C'+指紋）で D1 の行と1件ずつ**突き合わせる（`_lbResvCalCompare`：cal_match／cal_missing／cal_d1_only・件数だけの比べは同じ数の欠けと余計を見落とす＝関門② 01a2a357 重）。書かない予定は `cal_skip:<理由>`（cal_bad を含む・NEUTRAL に足さない＝直すまで ok=0・§5-2 ③ の skipped と同じ向き）。Worker との一致は同じ item を両方に通す検査（I7-1・25通り：trim・正の整数の時刻・cal_bad を含む）・突き合わせは I7-3a〜d |
| 中2 | GAS が先・Worker が古いと trial の part が cal_bad で止まる | 直さない（運用）。**改訂5 は Worker を先に出し、Worker の反映の成功（WORKER_BUILD 2026-12-23a 以降）を確かめてから GAS を出すことが必須**。逆の順番では取り込みが cal_bad で止まる（書かない＝害は無いが進まない） |
関門③ 中1 の直しの関門②：01a2a357（重1 件数だけの比べ・中2 cal_bad／trim・時刻 → 直した）→ 01a2a35f 指摘無し。run-all 308 本（RUN_ALL_JOBS=4・TZ=UTC）。LB_EDGE_BUILD 2026-12-23b

## 改訂6（2026-12-24）体験の日時を動かす op（trial_move）・trialInviteMove の d1 の経路
> 基準：main 75c276a ＋ 設計119（2334ec1・trialInviteMove・LB_TRIAL_MOVE 既定 off）。目的：1/12 の切り替えの後も、オーナーが招待の体験の日時を変えられる（今は d1 の間 R で断る＝§3-3）。

### X-1. 事実（実物で確かめた）
| # | 事実 | 根拠 |
|---|---|---|
| XF1 | trialInviteMove はロックの直後に `_lbResvRefuseUnlessLedger`＝d1・freeze の間は断る（R） | LineBooking.js trialInviteMove |
| XF2 | 動かし方は2つの予定（券の hold_b1_id・hold_tr_id）を setTime でその場で動かすだけ。予定 ID・trial_id・担当は変えない。担当を替える経路は設計119 に無い | 同・設計119 I-TRI25 |
| XF3 | D1 の招待の行は2通り：S3 の trial_hold（reservation_id 'W…'・券に resv_id・予定に印 lbResId と lbrid）／切り替えの取り込み（'C'+指紋・券に resv_id なし・予定に印なし・b1_event_id＝取り込んだ時の B1 の予定 ID）。どちらも kind=trial・customer NULL・channel trial_hold | resv-ops.js holdRow・booking-import.js calendarToBooking |
| XF4 | ack の events は op が書いた行（write_token=op）の b1_event_id・trainer_event_id を書く | resv-confirm.js ackRoute |
| XF5 | 控えの名前 `prev.moved` は move_customer が使っている（op-detail が `prev.moved.rids` を読む） | resv-outbox.js opDetailRoute |
| XF6 | `_lbS3OthersOverlap` は自分の予定を印（tag・lbrid）だけで外す＝印の無い取り込んだ招待の予定は自分を重なりと数える | LineBooking.js `_lbS3OthersOverlap` |
| XF7 | 拾い役の confirmed の判定は「自分の予定（印）が期待の時刻にそろう→commit／無い→void」。体験（trial・trial_hold）は commit しない（NO_COMMIT） | `_lbS3PickDecide` |

### X-2. 手段（比べた）
| 案 | オーナー操作 | 戻せるか | 面積 | 採否 |
|---|---|---|---|---|
| A. LB_TRIAL_MOVE を切り替えの前に off（今のまま R） | スイッチ1回 | ○ | 0 | ✗ オーナーが今使いたい機能が 1/12 から使えない |
| B. d1 の間は台帳の経路のまま動かし、照合で D1 を後から合わせる | 0 | △ | 小 | ✗ D1 が知らないまま枠が動く＝S3 の契約（W は確定が先）を破る・二重予約の窓 |
| **C. Worker に trial_move を足し、GAS は §4-1 の並び** | 0（GAS・Worker の反映に相乗り） | ○（void） | 中 | **採る** |

### X-3. Worker の op `trial_move`（resv-ops.js）
- 入力：`{op:'trial_move', opId, actor:'trainer'|'owner', reservationId か b1EventId のどちらか1つ, ticketId（T\d{14}[0-9a-f]{6}）, expectStart, expectEnd, expectTrainerId, startAt, endAt, rulesVer}`。
- 行を指す：reservationId、無ければ b1EventId で `kind='trial' AND status='booked' AND customer_id IS NULL` の行（ちょうど1つ・2つ以上は STATE_CONFLICT・release と同じ）。
- 断る（何も書かない）：行が無い・booked でない・customer がある・kind≠trial・channel≠trial_hold（LP の体験は対象外）・開始／終了／担当が期待と違う → STATE_CONFLICT。開始を過ぎた行 → STATE_CONFLICT（why past）。新しい開始が過去・400日より先・終了≦開始・12時間超 → BAD_START／BAD_END。新旧が同じ → BAD_START。
- batch：truth の見張り → `UPDATE bookings SET start_at, end_at, session_min（30/60/90 か NULL・holdRow と同じ）, updated_at, write_token=op WHERE 期待の値のまま` → 見張り STATE（新しい時刻・write_token=op・booked）→ **重なりの見張り FACILITY・TRAINER（confirmOverlapGuards＝同じ担当・B1 の重なり → SLOT_TAKEN）** → outbox（cal_b1・cal_trainer）→ booking_ops（控え `prev.trialMoved = {rid, ticket, start_at, end_at, session_min}`＝元の値。名前は XF5 で `moved` を避けた）。
- **担当は動かさない**（XF2：GAS に担当を替える経路が無い。足すなら reassign と同じく元の担当の予定の消し方が要る＝そのとき op を足す）。予定 ID は op の入力に入れない：commit の ack の events で今の hold_b1_id・hold_tr_id を書く（XF4。setTime なので普通は同じ値＝変わらない）。
- void：VOIDABLE に足す。`voidPlanOf` は控え trialMoved から戻す値を作る（無ければ INTERNAL_MISMATCH）。void の batch：見張り STATE（行が write_token=op・booked）→ start_at・end_at・session_min を元へ → **重なりの見張り FACILITY・TRAINER**（元の時刻が他の行で埋まっていれば SLOT_TAKEN で戻す＝op は confirmed のまま＝拾い役が決めきれず needs_owner）→ outbox を voided。
- `/resv/outbox` の ops と `/resv/op-detail` の op に `trialMoved: prev.trialMoved || null` を添え、op-detail の rows に trialMoved.rid を足す。

### X-4. GAS の d1 の経路（trialInviteMove・§4-1 の並び）
```
ロック（_lbTrialWithLock・今のまま）
 → モード（_lbResvGate）：freeze → RESV_FROZEN／ledger → 今の設計119 の経路（変えない）／d1 → 下
 → カレンダーを読まない判定（今のまま：券・権限・open/used・PAST・EXPIRED・日時の規則・SAME・TOO_LATE・NO_RECORD）
 → 券に保存した ID の2つが券の写しと合うか（_lbTrialPairAt・ID で読む＝埋まりの判定ではない。合わなければ CAL_MISMATCH・Worker は呼ばない）
 → Worker trial_move（opId＝'G'+UUID・呼ぶたびに新しい。券に resv_id があれば reservationId、無ければ b1EventId＝hold_b1_id）
     NG → _lbS3Ng（SLOT_TAKEN は今の LB_ADMIN_TAKEN の文）／分からない → OUTCOME_PENDING（何も動かしていない）
 → B1 の重なり（_lbTrialMoveB1Busy・自分の B1 を ID で除く）：読めない → void → BUSY／埋まり → void → SLOT_TAKEN
 → 2つを setTime → 読み直し（新しい時刻の券の写し）。外れ → 元の時刻へ戻せた → void → BUSY／戻せない → 直し中（下）
 → 2回目の読み（同じ _lbTrialMoveB1Busy・自分の B1 を ID で除く＝XF6 の印に頼らない）：埋まり・読めない → 元へ戻せた → void → SLOT_TAKEN／BUSY・戻せない → 直し中
 → 券と記録の時刻を書く（今のまま）。書けない → 予定と券を元へ → 戻せた → void → BUSY／戻せない → 直し中
 → /resv/ack {commit:true, done:[cal_b1, cal_trainer], events:[{reservationId, b1EventId:hold_b1_id, trainerEventId:hold_tr_id}]}
 → ロックを放す → 知らせ（今のまま）
```
- **直し中（giveUp）**：今のまま券を repair_required・記録 repair=cal_pair・オーナーと担当へ。d1 では op は confirmed のまま、job を release（拾い役へすぐ）。void しない（予定がどちらの時刻にあるか分からない）。
- **commit の ack が分からないとき**：予定・券・D1 は新しい時刻にそろっている（段だけ confirmed）。画面には成功を返し、知らせも送る（お客様に日時の変更を届けない方が害が大きい）。ack_fail を数える。拾い役が下の規則で commit する。
- ledger の経路は設計119 のまま（2回目の読みも足さない＝関門①②を通った形を変えない）。

### X-5. 拾い役（confirmed の trial_move を決める・_lbS3PickTrialMove）
**券で決める**（券を書くのは予定の読み直しと2回目の読みを通った後＝券が新しい時刻なら GAS は判定を通した）。op-detail の trialMoved（元の時刻・券 ID）と D1 の行（新しい時刻）を読み、券を券 ID で読む：
| 券の開始 | 予定（券の hold_b1_id・hold_tr_id） | 決め方 |
|---|---|---|
| 新しい時刻 | 2つとも新しい時刻で券と合う | commit（events に予定 ID）→ 残りの job を当てる。知らせは送られていない恐れ＝notify_maybe_lost |
| 元の時刻 | 2つとも元の時刻で券と合う | void |
| 元の時刻 | どちらかが新しい時刻 | 新しい時刻の方を元の時刻へ setTime → 読み直して2つとも元で合えば void・合わなければ決めない |
| それ以外（券が無い・どちらでもない時刻・予定が読めない・券が直し中で予定が割れて戻せない） | | 決めない（リースで次の回・6回で needs_owner＝オーナーへ） |
- committed の後の job（cal_b1・cal_trainer）は今の `_lbS3CalConverge` の booked のまま（印で探し、無ければ D1 の予定 ID の予定が同じ開始なら lbrid と印を足す）。

### X-6. 棚卸し・MODEL
- gas-resv-inventory：trialInviteMove を **R → W**（W 16・R 15）。新しい部品 `_lbS3PickTrialMove`（予定を setTime）は H。§3-3 の表の trialInviteMove の行を W・trial_move に改める。
- MODEL：I-BK29（新）＝ trial_move の契約（担当は変えない・同じ担当と B1 の重なりの見張り・void は元の時刻へ戻し重なりも見る・拾い役は券で決める）。I-TRI26 の「D1 の間は断る」を「D1 の間は Worker の trial_move を先に通す」に改める。

### X-7. 検査（入口から・本物の GAS のソースと本物の SQLite の Worker・壊して落ちることを確かめる）
| # | 中身 | 壊し方 |
|---|---|---|
| X7-1 | d1 の S3 の招待（resv_id あり）を動かす：D1 の行が新しい時刻・committed・予定は同じ ID で新しい時刻・券と記録が新しい時刻 | GAS の確定を外す（D1 が古いまま） |
| X7-2 | 取り込んだ招待（resv_id なし・b1EventId で指す）を動かす | b1EventId の分岐を外す |
| X7-3 | 新しい時刻に D1 だけにある別の行（施設）→ Worker が SLOT_TAKEN・何も動かない | confirmOverlapGuards を外す |
| X7-4 | 同じ担当の別の行が新しい時刻 → SLOT_TAKEN | 同上 |
| X7-5 | B1 に D1 の知らない埋まり → void・SLOT_TAKEN・D1 は元の時刻 | void を外す |
| X7-6 | 2回目の読みで埋まりが見える → 予定を元へ・void | 2回目の読みを外す |
| X7-7 | setTime が黙って動かない → 元へ・void・BUSY | |
| X7-8 | Worker に届かない → OUTCOME_PENDING・予定も券も動かない | |
| X7-9 | commit の ack が届かない → 成功を返す・op は confirmed・拾い役が commit | 拾い役の券で決める分岐を外す |
| X7-10 | 拾い役：券が元の時刻・予定が新しい時刻（GAS が途中で止まった）→ 予定を元へ → void | 戻しを外す |
| X7-11 | void：元の時刻が D1 で埋まっていたら SLOT_TAKEN・行は新しい時刻のまま | void の重なりの見張りを外す |
| X7-12 | 担当が期待と違う・開始を過ぎた・LP の体験（channel trial）→ STATE_CONFLICT | |
| X7-13 | ledger：Worker を呼ばずに今どおり | |
| X7-14 | 棚卸し T1-4（W 16・R 15）・T1-5 | trialInviteMove を R に戻す |

### X-8. 個人情報
- Worker へ送るのは ID・時刻・担当 ID・券 ID だけ（氏名・電話・LINE ID を送らない）。拾い役の知らせは op ID・予約日時・担当だけ（今のまま）。

### X-9. _lbTrialRepairOne の穴（担当が決まるまで直さない・d1 の経路で何が起きるかだけ）
- 確定済みの券で「2つとも消えた」を作り直すと、新しい予定 ID が券の hold_b1_id・hold_tr_id に入り、trial_id（記録の鍵）と D1 の行の b1_event_id は古いまま。d1 の経路の Worker は呼ばない（D1 は時刻が同じなので占有は正しい）。
- その後：①結果の「来なかった」（trialResultSave）は b1EventId=trial_id（古い）で D1 を cancelled にできるが、B1 の予定を trial_id（古い・消えた）で探す＝見つからない → cal_b1 を done で ack（`!_hadEv`）＝作り直した B1 の予定（[RESERVED] 体験_…）がカレンダーに残り、noshow_kept も残らない（黙る・請求が B1 の題を読む）。②取り込んだ券（resv_id なし）の trial_move は b1EventId=hold_b1_id（新しい）で行が見つからず STATE_CONFLICT（断る側）。③S3 の券（resv_id あり）は印で当たるので動かせ、commit の ack の events で D1 の予定 ID が新しい値に直る。

### 改訂6 の関門①（Codex・read-only・スレッド 01a2a81d・2026-12-24）判定：高1・中1 → 高1 は却下・中1 は X-9（担当が決まるまで直さない）
| 指摘 | 対処 |
|---|---|
| 高1 取り込んだ招待は印が無いので `_lbTrialPairAt` で CAL_MISMATCH になり動かせない | **却下**。`_lbTrialEvMatches` の mark は説明欄の文字列 `channel：invite_hold`／`channel：trial_invite`（LB_TRIAL.MARK_*）で、S3 の印（tag lbResId）ではない。取り込んだ招待の予定にも説明欄の印がある（VF3）。検査 X2 で取り込んだ招待を動かせることを確かめた（関門② で Codex も再確認） |
| 中1 _lbTrialRepairOne が作り直した予定を trialResultSave が消せない | X-9 のとおり既知・この改訂では直さない（担当が決まってから） |

### 改訂6 の実装で設計から変えたこと
- **commit が分からないときは、その場でお客様・担当へ知らせを送らない**（関門② 中1）。画面の notice は used なら `unknown`（「お客様に届いたか分かりません」）・招待中は ''。拾い役が券で commit した後に1回だけ送る（`rep.trialNotify` に積み、ロックを放した後に `_lbTrialMoveNotify`＝送る直前に券を読み直す・関門② 再 中1）。届かなければ notify_maybe_lost。
- 残す欠け方：commit の ack が全部の送り直しで届かなかったが実は committed だった場合、拾い役は confirmed として扱わない＝知らせは送られない（画面は unknown を出す＝担当が気づける）。commit の後・知らせの前にプロセスが止まる窓は、設計119 の通常の経路と同じ（送った印は足さない＝二重送信を避ける）。

### 改訂6 の関門②（Codex・read-only・スレッド 01a2a82a→01a2a82d→01a2a82e・2026-12-24）判定：中1 → 中2（1つは直さない）→ 指摘無し
| 回 | 指摘 | 対処 |
|---|---|---|
| 1 中1 | 拾い役の commit の後、お客様へ新しい日時の LINE が送られない | 直した（上の「変えたこと」・検査 X9b-1・X9b-2） |
| 2 中1 | 拾い役がロックの中で LINE を送る（429 で最大約10秒ロックを持つ） | 直した。ロックの外へ（検査 X9b-3） |
| 2 中2 | 拾い役の commit の後・知らせの前のプロセス停止で知らせが抜ける | 直さない。通常の経路と同じ欠け方・送った印を足すと二重送信の方が重い（Codex も妥当と判定） |
検査：gas-resv-s3-trial-move.test.js X1〜X13（23本）。壊して確かめた11か所：Worker の重なりの見張り・GAS の void（ng）・2回目の読み・拾い役の分岐・void の重なりの見張り・b1EventId の分岐・channel の絞り込み・拾い役の戻し・commit・commit が分からないときに送らない・拾い役の知らせ（ロックの外）。run-all 314 本（RUN_ALL_JOBS=4・TZ=UTC の両方）。版の印 WORKER_BUILD／LB_TRIAL_BUILD 2026-12-24w

## 改訂7（2026-12-25）切り替えのコマンド（§5-2・§5-3・§5-4 の実装の形）と訓練・本番の台本

### C-1. 事実（実物で確かめた・main 57b9b5e）
- 切り替えのコマンドは**まだ無い**。あるのは部品だけ：`lbResvJob` の export・reconcile・compare・owncopy・status と、**受付を止めずに truth を d1 にできる `truth` の case**（PushToEdge.js lbResvJob・確かめの語だけ）。Worker の `/resv/truth {to:'d1'}`（SQL_TRUTH_READY：最新の回の final から60分以内・3つの検査が ok・指紋と世代が今）と `{to:'ledger'}`（SQL_LEDGER_BACK_READY：outbox が空・確認中の op が無い・最新の照合が ok で、その時刻が予約の最後の変更と**切り替えの時刻より後**）。
- 作業依頼は quotaBuild（書き込みの op＝ScriptLock を持って走る・edgeJobPoll）。1回の実行は GAS の6分まで。報告が10分無ければ CLAIM_TIMEOUT で閉じる。依頼1回の往復（PR→検査→マージ→登録→1分ごとの受け取り）は実測で約4〜5分＋実行の時間（12/23：照合 138秒・244秒で時間切れ・43秒（12/17）、取り込みの続き 75秒、part 0 からの取り込みは1回 CLAIM_TIMEOUT）。
- 書き込みの ScriptLock は作業依頼の実行が持つ（`_lbTakeWriteLock` は hasLock なら取らない）。`syncExistingReservations` と `_lbDwLocked` は自分で tryLock して finally で releaseLock する＝作業依頼の中で呼ぶと、再入できたとしても作業依頼のロックを放す（§14 の未確認の1つ）。
- カレンダー同期（lbCalSyncTick）は UserLock＝ScriptLock を持っていても止まらない（世代は進みうる）。拾い役は mode=d1 のときだけ動く（freeze では動かない）。
- 照合（_lbResvReconcileInner）は D1 の origin=ledger の行だけを台帳と比べる。**Worker が作った行（origin=worker）があると、台帳のその行を missing_in_d1 に数える＝ok にならない＝戻し（§5-3）が通らない**（handoff の未確認「origin=worker の数え方」はここに効く）。

### C-2. 手段（比べた）
| 案 | オーナーの操作 | 止める時間 | 判定 |
|---|---|---|---|
| **A（採る）1つの作業依頼 `{resv:'cutover', to, drill, confirm:'cutover'}` を、結果の `next` のとおりに台本が出し直す** | 台本を1回 | 依頼4〜6回（約30〜45分） | 設計どおり（§5-2「同じ依頼をもう一度」）。Worker・作業依頼の仕組みを変えない |
| B 作業依頼が自分で続きを積む（Worker の jobs.js に「もう一度」） | 台本を1回 | 約10〜15分 | 作業依頼の承認の形（I15）を変える＝この改訂ではしない。**提案に回す** |
| C 段ごとに別の op | 何回も | 同じか長い | 段を飛ばす・順を間違える余地が残る |

### C-3. コマンドの段（`LB_RESV_CUTOVER` に段・時刻・回の ID を残す。再実行は今の段から）
★1回の実行では「軽い段は続けて・重い段（同期・取り込み・照合・比較・owncopy）は始めてよい経過の上限の内だけ」進む。上限を超えたら `state=continue` と `next`（同じ依頼）を返す。時間の上限：同期・取り込み・照合は開始から60秒まで・比較は180秒まで・owncopy と切り替えは240秒まで。
**to:'d1'**
| 段 | 中身 | 進む条件（合わなければ止める） |
|---|---|---|
| pre | 確かめるだけ（何も書かない）：Worker の truth＝ledger・LB_RESV_D1_READY・LB_REASSIGN_HOLD が off・今のモードが ledger（既に切り替え中なら今の段から続ける） | 全部 |
| freeze（①②） | `LB_RESV_CUTOVER={dir:'d1', step:'sync', frozenAt, drill}` → `LB_RESV_MODE=freeze`。作業依頼が ScriptLock を持つ中で書く＝待っていた書き込みはロックの後で freeze を読んで断る（②は作業依頼のロックで満たす） | 書けた |
| sync（③） | 実行中の印 `_LB_CUTOVER_PASS='sync'` を立て、`syncExistingReservations()` を1回（_lbResvGate は印と段が合い、Worker の truth が ledger のときだけ ledger として通す）。finally で印を消す | success:true |
| drain（③） | `lbDualWriteDrain()` を待ち行列が空になるまで（予算90秒・残れば次の実行） | 待ちが0 |
| export（③） | `lbResvExport`（回の ID と fromPart は記録から続ける） | final・書かなかった行0・丸ごと書かなかった part 0 |
| reconcile（④⑤） | `lbResvReconcile` | ok=1（d1_only・missing_in_d1 も0）。時間切れは次の実行でやり直す（3回まで） |
| compare（④） | `lbResvCompare` | ok=1（moved は次の実行でもう一度・3回まで） |
| truth（⑥） | `LB_REASSIGN_FIX` が空 → owncopy を取り直す（ok=1・数を残す）→ `/resv/truth {to:'d1'}` | truth=d1。READY で戻り、最新の回の final から50分を超えていれば export からやり直す（新しい回・1回まで）。それ以外は owncopy から（3回まで） |
| verify（⑦） | owncopy をもう一度取り、⑥の直前の数と同じか比べる | ok=1 で数が同じ |
| open | 本番：`LB_RESV_CUTOVER={dir:'d1', step:'done', openedAt}` → `LB_RESV_MODE=d1` → `_lbResvMode()==='d1'` を読み直す。訓練（drill）：戻しへ（下の to:'ledger' の b_pickup から・同じ実行で続ける） | 読み直しが合う |
**to:'ledger'（戻し・§5-3）**
| 段 | 中身 | 進む条件 |
|---|---|---|
| b_start | `LB_RESV_MODE=freeze`・`LB_RESV_CUTOVER={dir:'ledger', step:'b_pickup'}`。**Worker の truth が ledger なら（⑥の前に止めた）すぐ b_done へ（取りやめ）** | 書けた |
| b_pickup | 拾い役の本体（`_lbS3PickupRun`）を1回（freeze でも直接呼ぶ）→ `/resv/status` の outbox と確認中の op を読む | pending・running・dead・confirmed・needs_owner が全部0（dead があれば止めて数だけ出す） |
| b_reconcile | `lbResvReconcile`（truth=d1 のまま・保存の時刻が切り替えより後になる） | ok=1 |
| b_truth | `/resv/truth {to:'ledger'}` | truth=ledger |
| b_done | `LB_RESV_CUTOVER={dir:'ledger', step:'done'}` → `LB_RESV_MODE=ledger` → `_lbResvMode()==='ledger'` を読み直す | 読み直しが合う |

### C-4. 守ること
- **コマンドの外から truth を d1 にしない**：`lbResvJob` の `truth` の case は断る（「cutover を使う」）。truth を d1 にするのは truth の段だけ（記録の dir=d1・段=truth・モード freeze の3つが合うとき）。
- 結果の1行目は機械が読む形：`CUTOVER state=continue|done|stopped dir=… step=… truth=… mode=… frozen_min=… next=<依頼の args の JSON か ->`。2行目からは人が読む文（段ごとの所要・止めた理由・**止めたままにしたら何が残るか・戻し方**）。件数とコードだけ（予約ID・顧客ID・氏名を出さない）。
- 止まったとき（stopped）は**モードを freeze のまま**にする（受付は止まったまま・何も書かない側）。戻し方は結果に必ず書く：truth=ledger なら `to:'ledger'` で取りやめ（1回の依頼）／truth=d1 なら `to:'ledger'` で戻す（照合が通れば）か、原因を直して `to:'d1'` で続ける。
- 各段の判定は重い関数の文ではなく、関数が残す構造（`_LB_RESV_LAST`＝{kind, ok, …}・同じ実行の中だけ）で読む。
- `syncExistingReservations` は作業依頼のロックを持ったまま呼ばれるので、**ロックを既に持っていれば取らず・放さない**形にする（hasLock・普段の呼ばれ方では今と同じ）。`_lbDwLocked` も同じ。

### C-5. 訓練と本番で変えたこと（§5-2 ⑦・§5-4 から）
- **⑦の検査会員の予約→取消は、この改訂では入れない**。本番に検査会員がいない（会員の名簿・契約・LINE が要る＝COO とオーナーの判断）。代わりに⑥の後に owncopy を取り直して⑥の直前と数で比べる。最初の Worker の確定は最初のお客様の操作になる（失敗は断る側＝NOT_READY・何も書かない）。→ 検査会員を作るかはオーナーに問う。
- **§5-4 の2〜3（操作を1回ずつ・結果不明を作る）は訓練の台本に入れない**（検査会員と RESV_CONFIRM_DELAY_MS が無い）。訓練は §5-2 の①〜⑥と §5-3 を本番で通し、止める時間を測る。
- 訓練の合格：止めた時間30分以内（台本が freeze から再開までを測る）・照合／比較／owncopy が ok・戻しの後に `_lbResvMode()==='ledger'` と Worker の truth=ledger。

### C-6. 残る穴（この改訂では直さない・切り替えの前に決める）
- **切り替えの後（受付を再開した後）の戻しは、照合が origin=worker の行を数えないため通らない**（C-1）。本番の切り替えの後に戻す必要が出たら、b_reconcile で止まる（freeze のまま・何も壊さない）。1/12 までに照合を直す（Worker が作った行も台帳と比べる）か、戻さない運用にするかを決める。
- 往復の時間：訓練は依頼5〜7回（止める時間 約30〜45分）・本番は4〜5回（約25〜35分）。CI の日付の変わり目の検査（a382c42）が main に入っていなければ、0:00 前後の PR が落ちうる＝台本は 23:56〜0:26 に PR を作らず待つ（止める時間がその分のびる）。

### 改訂7 の関門①（Codex・read-only・スレッド 01a2a8d4・2026-12-25）判定：高4・中3 → 高2 は実装で閉じる・高2 は既知・中3 を設計に足した
| 指摘 | 対処 |
|---|---|
| 高1 `truth` の case がコマンドの外から d1 にできる | C-4 のとおり実装で断る（検査 CT-T） |
| 高2 コマンドがまだ無い | この改訂で作る（設計の関門なので想定どおり） |
| 高3 sync・drain が作業依頼のロックを放す | C-4 の hasLock の直しを実装（検査 CT-L） |
| 高4 切り替えの後の戻しが origin=worker で塞がる | 既知（C-6）。オーナー・CEO の判断に上げる |
| 中1 段の上限を足すと6分を超える | 読み違いの補い：C-3 の上限は**その実行の開始からの経過**（段ごとの持ち時間ではない）。重い段は「経過が上限より小さいときだけ始める」。照合は自分の3.5分の予算を持つので、始めてよいのは経過60秒まで＝最長でも約4.6分。比較・owncopy は予算を持たないので経過180／240秒より後には始めない |
| 中2 CLAIM_TIMEOUT の後の出し直しで古い実行と競合 | GAS の実行は6分で必ず切られ、CLAIM_TIMEOUT は10分＝出し直しが届く時点で古い実行は終わっている（事実）。加えて、実行ごとに印（tok）を記録に書き、段を進める書き込みの前に読み直して自分の印でなければ止める |
| 中3 2つの Script Property の書き込みが原子的でない | 書いたら必ず `_lbResvMode()` を読み直し、期待（freeze／d1／ledger）と違えば止める（stopped・モードは読めた値のまま報告）。b_start は freeze を書けて読み直せるまで先へ進まない |

### 改訂7 の関門②（Codex・read-only・スレッド 01a2a8e3→01a2a8e6・2026-12-25）判定：重2・中1 → 直した → 指摘無し
| 指摘 | 対処 |
|---|---|
| 重1 freeze の書き込みに失敗した後の再実行が freeze でないまま進む | 続きの実行も段を進める前に freeze を書いて読み直す（検査 CT-7-2）。補足：記録が d1 の途中なら _lbResvModeOf は値に関わらず freeze＝受付は開かない |
| 中1 訓練の戻しの途中に to:'d1' で ledger に開く | 戻しの途中は to:'d1' を断る（CT-7-1） |
| 重2 比較が500回で打ち切られても ok | 打ち切りは not_compared+1（ok を妨げる・CT-7-3） |

### 改訂7 の関門③（Codex・read-only・スレッド 01a2a8e8・2026-12-25）判定：普段の ledger と freeze の書かない側は可・実施の前に決めること3つ
| 指摘 | 対処 |
|---|---|
| 中 lbResvModeSet('d1') が途中の段（truth の後・⑦の前）から開ける | 直した：記録の段が done のときだけ（CT-7-4・CT-7-5） |
| 重 止まったまま朝になる（日次点検は freeze の長さを見ない） | 手順書で「止まったら寝る前に abort」・台本は止まると取りやめの1本を出す。日次点検に freeze の長さの見張りを足すのは提案（未実装） |
| 重 C-6（再開の後は戻せない） | 未決。オーナー・CEO の判断（照合を直す／戻さない運用） |
| 中 最初の Worker の確定が最初のお客様の操作（検査会員なし） | 未決。オーナー・COO の判断 |
| 軽 freeze 中も保留していた LINE 通知・カレンダーの写しは動く | そのまま（予約を作らない・消さない）。訓練で受付の再開後に照合が通ることで確かめる |
| 事実の補い | 25日の自動予約は 1/7・1/8・1/12 と重ならない。LB_JOB_BUILD を 2026-12-25a に上げた |

## 改訂8（2026-12-25・オーナーの判断）再開の後も台帳に戻せる照合・⑦の手動の確かめ・止める枠 23:00〜0:30・止めたままの見張り

### Y-1. 事実（検査で再現した）
- 改訂7 の C-6：d1 で予約（Worker の行・origin=worker）を作ると、照合は台帳のその行を missing_in_d1 に数え ok=0＝戻し（§5-3）が通らない（gas-resv-reconcile-worker RW1 を今のコードで落とした）。
- origin=worker の行を比べると、違うのは**記録日時（11列目）だけ**：D1 は ms（分まで切り捨て）、台帳は GAS が JST の 'yyyy/MM/dd HH:mm' で書く（LineBooking.js recordReservationLine・_lbS3 の台帳の書き直し）。支払いの状態（payment_status）は Worker が 'paid'／'unpaid' に決める＝取り込みの変換の確かめ（prop:payment_status＝unknown）は当てはまらない。キャンセルの記録は Worker の行とそのまま一致した（cn_match）。
- 枠・ブロック・体験（admin_hold・block・trial）の Worker の行は台帳に行が無く、カレンダーだけの照合は 'C'+予定の指紋の ID で当てる＝ID が 'W'… の Worker の行は当たらず cal_missing になる（同じ穴）。LP の体験は予定の説明欄に印が無く、カレンダーだけの照合に入らない。

### Y-2. 直し（GAS の照合だけ・Worker は変えない）
| 所 | 直し |
|---|---|
| 台帳の行ごと | D1 の行が origin=ledger **か worker** なら比べる。worker の行の記録日時は両方を JST の分までの文字にして比べる（_lbResvRecordedText・セルが日付に読み替えられても同じ）。prop:payment_status は ledger の行だけ |
| d1_only | origin=ledger の行と、origin=worker で kind が normal・transfer（台帳に載る会員の予約）の行 |
| 振替権・キャンセルの記録 | tc_d1_only・cn_d1_only に origin=worker も数える |
| カレンダーだけ | 'C'… の行で当たらない予定は、Worker の行（admin_hold・block・trial・booked）に B1 か担当の予定 ID と開始・終了が同じなら当てる（1行に1つまで）。当たらない Worker の枠（admin_hold・block）で未来の booked は cal_d1_only。Worker の体験で当たらないもの（LP の体験）は数えない |
- 判定できないとき：合わないものは全部 ok を妨げる鍵（field:・d1_only・cal_missing・cal_d1_only）＝戻さない側。
- 切り替えのコマンドの b_reconcile の止め方の文から「Worker の行は数えない」を外した。

### Y-3. ⑦（手動）・止める枠・見張り
- ⑦は手順書に「オーナー自身の会員で、再開の直後に予約1件→すぐ取消」を足す（コードは変えない）。成功の印：予約の画面に出る・D1 の行（CEO が status で確かめる）・取消の後に残数が元に戻る。失敗なら abort。
- 止める枠は 23:00〜0:30。台本は 23:00〜23:59 に始める（0:30 を越えそうなら手順書で abort の判断）。CI の 0時の待ち（23:56〜0:26）はそのまま（a382c42 が main に入れば待たない）。
- 止めたままの見張り：pushToEdgeLight（15分ごと）の最後に lbResvFreezeWatch。モードが freeze で切り替えの記録の frozenAt から90分を超えたらオーナーへメール（abort の1本を添える・CacheService で6時間に1通・Script Property は増やさない）。戻さない・開けない（知らせるだけ）。

### Y-4. 検査
- `gas-resv-reconcile-worker.test.js`（GAS は本物の予約・取消・照合・Worker は本物の SQLite）：RW1 d1 の予約で ok／RW2 d1 の取消で ok／RW3 台帳を手で変えると ok=0／RW4 台帳に無い Worker の予約は d1_only・Worker だけのキャンセルは cn_d1_only／RW5 照合の後に戻しが通る／RW6 カレンダーだけの当て方（予定 ID・時刻・1行1つ・LP の体験は数えない）。壊して確かめた7か所
- `gas-resv-cutover.test.js` CT-8（見張り・壊して確かめた3か所）
- 確かめていない：当日取消で付けた振替権（Worker の行）とシートの行の一致は、入口から通していない（GAS は Worker の時刻をそのまま書く作り＝_lbGrantTransferCredit の grantedAtMs・expiresAtMs）

### 改訂8 の関門①（Codex・read-only・スレッド 01a2aa80・2026-12-25）判定：重1・中2・軽1 → 重1・中1 を直した・中1 は安全側・軽1 は残す
| 指摘 | 対処 |
|---|---|
| 重 Worker の体験（trial）の予定が消えても数えず戻せる | 招待の体験（channel trial_hold）は当たらなければ cal_d1_only。LP の体験（channel trial・予定に印が無い）だけ数えない（RW6-4・RW6-4b・RW6-4c） |
| 中 B1 の予定 ID が当たると担当の予定 ID を試さない | 両方の候補を全部試す（RW6-7） |
| 中 同じ予定 ID の Worker の行が上書きされる | 候補を配列にした。上書きしても余った行は cal_d1_only＝戻さない側（RW6-8） |
| 軽 end_mismatch は B1 の予定がある行だけ | 残す。会員の予約は B1 の予定 ID を台帳の13列目で比べている |
（この改訂は差分の案を作ってから関門①に出した。関門①の指摘は全部この差分の上で直した）

### 改訂8 の関門②（Codex・read-only・スレッド 01a2aa87・2026-12-25）判定：重1・中1・軽1 → 重1・中1 を直した
| 指摘 | 対処 |
|---|---|
| 重 カレンダーの当て方が Worker の行の種類・channel を見ない | 予定の種類と行の種類が同じで、体験は招待（channel trial_hold）の行だけに当てる（RW6-9・RW6-10） |
| 中 CacheService が使えないと15分ごとにメール | キャッシュが無いときは90分を超えた最初の15分だけ送る（CT-8-7）。メールが送れなくても例外にしない（CT-8-8） |
| 軽 記録日時の文字は 'yyyy/MM/dd HH:mm' 以外を読み替えない | 残す（合わない側＝戻さない側。GAS が書く形はこの1つ） |

### 改訂8 の関門② 再（スレッド 01a2aa89→01a2aa91→01a2aa94・2026-12-25）
| 指摘 | 対処 |
|---|---|
| 中 CacheService.put が失敗すると15分ごとにメール | キャッシュに頼らず「frozenAt＋90分から6時間ごと」の15分の窓だけ送る（CT-8-9）。キャッシュの印は回ごとの鍵 |
| 中 15分ごとの実行が時計に揃うと窓を逃す | 窓は終わりを含む (90分, 105分]（CT-8-10） |
| 残す | put が失敗すると同じ窓に2通まで（15分ごとの実行が窓に2回入るとき）。送り続けないので受け入れる |

## 関門の記録
### 関門① 19回目（Codex・read-only・スレッド 01a27783・2026-12-15）判定：差し戻し（**高0**・中4）→ 中4つを直して**関門①を閉じる**
18回目の4点は成り立ち、二重予約・残数超過・予約の消失に直結する制御は広がっていないと確認された（高は18回目・19回目と続けて0）。
| # | 指摘 | 対処 |
|---|---|---|
| 中1 | 「⑥で mode を d1 にしても」の書き方が⑥で開ける読みを残す | 直した。⑦の比較まで freeze は絶対の条件 |
| 中2 | ⑦で検査会員だけ通す例外の検査が無い | T31 |
| 中3 | member-lag が期限切れの running を戻すときの拾い役との競合 | 条件つきの1文で、同じ時に新しいリースを取った行は動かない |
| 中4 | ⑦の検査会員の予約を残すか消すか | ⑦の中で必ず取り消す（取消も確定の窓口）・期待の集合で差0 |
関門①の判定：**高の指摘が2回続けて0になったので、実装に進む**（中は上で全部直した。実装の後に関門②で差分を見せる）。

### 関門① 18回目（Codex・read-only・スレッド 01a2774d・2026-12-15）判定：差し戻し（**高0**・中4）
17回目の3点（LEDGER_CATCHING_UP・鍵ごとの比較・book_type をそのまま運ぶ）は成り立ち、二重予約・残数超過・予約の消失に直結する新しい穴は無いと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 中1 | member-lag がどの状態の job を戻すか決まっていない | 認める。dead とリースの切れた running だけを1つの batch で pending に戻す（有効なリースには触らない） |
| 中2 | T29 の「Worker を呼ばない」と member-lag が矛盾 | 認める。「/resv/confirm は呼ばない・member-lag は呼ぶ」に |
| 中3 | ⑥で受付を開けると⑦の比較が正常な操作を差と数える | 認める。⑦の比較が合うまで freeze のまま（検査会員の予約はコマンドの中で通す）・合ってから mode=d1 |
| 中4 | 鍵に予定ID が無く、同じ印の作り直しを見つけない | 認める。予定ID を鍵に足す |

### 関門① 17回目（Codex・read-only・スレッド 01a2774b・2026-12-15）判定：差し戻し（高2・中1）
16回目の対処（GAS の NG は止め book_type を渡す・両方 OK のときだけ通す・commit の後に人が消しても D1 が正本）は成り立つと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 台帳の遅れで GAS が古い残数で断る | 認める。GAS が残数で NG のときだけ Worker に会員の ledger の遅れを聞き、遅れがあれば LEDGER_CATCHING_UP（少し時間をおいて）・その会員の job をすぐやり直す |
| 高2 | ⑦の直後の数え直しが数だけで置き換えを見つけない | 認める。鍵ごとの集合で比べる |
| 中3 | book_type の意味の対応が無い | 認める。今の13列目の値を意味を変えずに運ぶ・往復の検査 |

### 関門① 16回目（Codex・read-only・スレッド 01a27748・2026-12-15）判定：差し戻し（高3・中1・低1）
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | ⑥の最後の読みと truth の切り替えの間にカレンダーが変わる | 低として受けた（ロックで止められない既存の形・夜の数秒）。⑦の直後にもう一度数え、食い違いは要対応（D1 が正本・戻さない） |
| 高2 | GAS の残数の NG を止めないと、ペア・消化先・自動予約の上限が抜ける | 認める。15回目の案を撤回し、GAS の NG は今どおり止める。GAS の book_type を Worker に渡し同じ割当器で引当。両方 OK のときだけ通す。T29 |
| 高3 | commit の後に人が予定を消すと、D1 が枠を塞ぎ続ける | 認める（運用が変わる）。D1 が正本・予定が無くても予約は有効・取消は画面だけ・毎日の owncopy で要対応。オーナーに Q-3 で確かめる |
| 中4 | remain_diff の検査が無い | 認める。T29 |
| 低5 | ⑥の最後の読みが④の使い回しに戻る危険 | 認める。必ず取り直すと明記・T20 に固定 |

### 関門① 15回目（Codex・read-only・スレッド 01a27744・2026-12-15）判定：差し戻し（高3・中1）
14回目の dead の回数と長期化・resolve の直前の読み直しは成り立つと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | ⑥の数え直しが④の owncopy を数えるだけで、カレンダーを読み直していない | 認める。⑥の直前に同じ実行・同じロックで owncopy を取り直し、世代を確かめて数える |
| 高2 | D1 の確定からカレンダーの反映までの間に、外から同じ枠を取られる | **却下**：commit の条件で、commit の時点で予定は必ずある。予定が無いのは commit の前（顧客に取れたと出す前）だけで、その間に外から入った予定は2回目の読みで void になる。commit の後に遅れうるのは台帳・シート・旧い予定の削除だけ（枠は塞がったまま）。§4-1 に明記 |
| 高3 | GAS が台帳の古い残数で断る | 認める。d1 のとき残数の可否は Worker の答えだけ。GAS の計算は表示のためだけ・食い違いを数える |
| 中4 | resolve の読み直しと段の遷移の間 | 低として受けた（通常の経路の commit と同じ窓・Worker はカレンダーを読めないので照合の値を渡しても確かめられない） |

### 関門① 14回目（Codex・read-only・スレッド 01a27740・2026-12-15）判定：差し戻し（高1・中1・低2）
13回目の対処（op-detail・reason・attempts を0）は成り立ち、高4 の却下の理由は妥当と確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | ⑥の条件が「無い・違う」だけで、同じ予定が2つでも通る | 認める。ちょうど1つ（2つ以上は ambiguous）を数え、⑥の切り替えと同じ実行・同じロックの中で直前にもう一度数える |
| 中2 | dead を毎日0に戻すと長く直らないものが埋もれる | 一部認める。戻した回数を残し、7回以上は「長期化」として別に出す。やり直しは止めない（12回目の指摘1 で期限を外した理由と同じ） |
| 低3・低4 | resolve の前後・⑥の直前の人の変更 | 既存の形として受けた。resolve の段を進める直前の読み直しを足した |

### 関門① 13回目（Codex・read-only・スレッド 01a2773c・2026-12-15）判定：差し戻し（高3・中2）
12回目の対処（外を先に揃える・再実行で続きだけ・MISMATCH・ALREADY_RESOLVED・記録）は方向として成り立つと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 中1 | resolve で op を読む窓口が無い | 認める。/resv/op-detail（GAS 専用） |
| 中2 | reason の出どころが無い | 認める。作業依頼の必須の固定の語 |
| 高3 | dead を戻しても attempts が残り、すぐまた dead になる | 認める。戻すときに attempts を0にし、戻した回数は last_code に残す。T28 で実際に回す |
| 高4 | resolve の段を進める前後に人がカレンダーを変えうる | **却下**：GAS は予定を作って読み直してから段を進めるので、2回目の読みの後に人が見るカレンダーには既に予約がある（通常の経路で8回目に受けた理由と同じ）。resolve の段を進める直前に、もう一度だけ予定がちょうど1つかを読む（関門① 14回目 低）。人が予約の予定を消す・動かすのは今も台帳に届かない既存の形（§12 の COO の点）で、S3 では D1 の重なりの見張りが次の予約を止める側に倒れる |
| 高5 | 切り替えの④〜⑥の間に人が予約の予定を消す・動かす | 一部認める。⑥の条件に「未来の booked で期待の予定が無い・違うものが0」を足した。④と⑥の間の数分の手の変更は止められないが、既存の形で、D1 の見張りが二重予約を止める側に倒れる |

### 関門① 12回目（Codex・read-only・スレッド 01a27739・2026-12-15）判定：差し戻し（高3・中1）
11回目の対処（dead を戻す方向・回数の表・D1 を戻さない方針）は成り立つと確認された。却下・確認済みの項目の理由を覆す根拠は無いと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 30日を超えた dead の扱いが決まっていない | 認める。期限をなくし、済むまで1日1回やり直し・毎日要対応 |
| 高2 | /resv/resolve の GAS と Worker の順序・再送が決まっていない | 認める。GAS が外（予定）を先に揃えてから Worker の段だけを進める。どの段で止まっても同じ依頼の再実行で続きだけが通る |
| 高3 | resolve の実行者・確認値・記録・誤操作の扱い | 認める。作業依頼（オーナーの承認）だけ・startAt と trainerId の照合・result_json に by・reason・at・違う to は ALREADY_RESOLVED・誤りは画面の操作で直す |
| 中4 | 本文に数字が重ねて書いてある | 認める。表が正と明記し、定数を検査で表と照らす |

### 関門① 11回目（Codex・read-only・スレッド 01a27713・2026-12-15）判定：差し戻し（高2・中1）
10回目の対処（PREVIOUS_PENDING の対象と拾い役の除外・needs_owner に必ず進める・D1 を変えず外を合わせ続ける）は考え方として成り立つと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | dead の job を誰がどう pending に戻すか決まっていない | 認める。/resv/outbox-retry（日次点検が1日1回・30日まで。それより古いものはオーナーの作業依頼）。D1 は戻さない（予約を生かす）・消すのはオーナーが会員に確かめて画面の取消を使うときだけ |
| 高2 | resvResolve の窓口・権限・排他・冪等が無い | 認める。/resv/resolve を §4-3 に定義（needs_owner だけ・冪等・書き込みのロック・commit／void の失敗のコード） |
| 中3 | 回数が2か所にある | 認める。「回数の表」を1か所にし、他はそこを指す |

### 関門① 10回目（Codex・read-only・スレッド 01a27521・2026-12-14）判定：差し戻し（高3・中1）
9回目の対処（会員ごとの PREVIOUS_PENDING・削除を確かめてから void・通常の経路の commit の条件・ack の全部か無か）は成り立つと確認された。却下した項目の理由に誤りは無いと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | move_customer・reassign が PREVIOUS_PENDING の対象に無い／拾い役が自分の op に止められる | 認める。会員を読む・変える全部の op（move_customer は2人）を対象に。拾い役の commit／void は見張りを通らない |
| 高2 | 拾い役が dead にした op が confirmed のまま残り、会員が永久に予約できない | 認める。6回で予定の有無により void／commit／needs_owner に必ず進め、needs_owner はオーナーの resvResolve で必ず終わらせる |
| 高3 | committed の後に当てる job が dead のとき、どちらを正とするか決まっていない | 認める。D1 が正本で D1 は変えず、外を合わせるのを1日1回続ける。照合が食い違いとして出し続ける。種類ごとの外の見え方を書いた（予約の予定が無くても Worker の重なりの見張りが次の予約を止める） |
| 中4 | dead までの回数が2か所で違う | 認める。job は3回で dead（その後も1日1回）・commit か void を決めるのは6回、と1か所に |

### 関門① 9回目（Codex・read-only・スレッド 01a2751e・2026-12-14）判定：差し戻し（高2・中2）
8回目の対処（phase の条件・void の全部か無か・拾い役の候補の限定・作った後の読み）は成り立つと確認された。同時に作られる別の GAS の予定は ScriptLock（8072・コード.js:679〜681）と拾い役のロックで起きないと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 端末の15分の確認中は別の端末や15分の後に効かず、元の op が後で commit されると二重になる | 認める。D1 の op で会員ごとに止める（同じ会員に confirmed の op があれば次の確定は PREVIOUS_PENDING） |
| 高2 | 作った予定の削除に失敗しても void すると、枠だけ塞がる | 認める。消えたことを読み直して確かめてから void。消せなければ confirmed のまま拾い役へ |
| 中3 | 通常の経路の commit の条件が拾い役ほど明確でない | 認める。同じ条件（期待のカレンダーごとにちょうど1つ・時刻・印） |
| 中4 | ack の一部だけ token が違うとき | 認める。全部か無か |

### 関門① 8回目（Codex・read-only・スレッド 01a27510・2026-12-14）判定：差し戻し（高4・中1）
reserve_many の write_token・committed だけを done・拾い役の commit／void の分け方・reassign の cal_b1 は成り立つと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 遅れた ack が voided を committed に戻しうる | 認める。phase の遷移は confirmed からだけの条件つきの文（ack の batch の中・外れたら STATE で戻る） |
| 高2 | reserve_many の void が全部か無かと書いていない | 認める。頭で全部の行を1つの見張りで確かめ、違えば全体を戻す |
| 高3 | 読みと作成の窓を受け入れている | 認める（受け入れをやめた）。**作った後にもう一度読み**、他の埋まりと重なれば自分の予定を消して void。人が2回目の読みの後に入れるなら、カレンダーに予約が見えている＝窓が閉じる（今より狭い） |
| 高4 | 拾い役が「予定あり」で commit するとき、正しいカレンダー・時刻か見ていない | 認める。期待のカレンダー・時刻・印がちょうど1つずつのときだけ commit、それ以外は消して void |
| 中5 | 90秒の「確認できない」の後に拾い役が10分後に決めると、顧客が別の枠を取り直す | 認める。端末が op_id を15分持ち、確認中は新しい予約を押せない・決まったら1回知らせる |

### 関門① 7回目（Codex・read-only・スレッド 01a2750b・2026-12-14）判定：差し戻し（高4・中3）
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | reserve_many の行が `op_id#連番` で、void が全部を戻せない | 認める。reserve_many は1つの op・全部の行の write_token は同じ op_id |
| 高2 | リース10分を過ぎると、void の前に確定の job が当てられる | 認める。op の段（confirmed／committed／voided）を持ち、拾い役は confirmed の op を自分でカレンダーの判定にかけて commit か void を決める。committed でなければ当てない |
| 高3 | 読みと作成の間の窓が残る | 今と同じ長さの窓（8122〜8146→8195〜8200）を S3 では広げないとして受け入れる。回復は今と同じ（人が直す・照合で見つける）と明記 |
| 高4 | 積み残しの上限を超えたとき | 積み残しの Script Property をやめた（D1 の op の段が積み残しの代わり＝失わない） |
| 中5 | reassign の B1 の題・説明の変更に拾い役の道が無い | 認める。outbox に cal_b1 を足した |
| 中6 | 説明欄を書く経路の列挙が足りない | 認める。§3 の W の関数の中の createEvent・setDescription の全部を走査で `_lbDescWithRid` に通す（T23） |
| 中7 | void の頭の文の並びが曖昧 | 認める。voidHead（TRUTH・REV・STATE・ALLOC・QUOTA・FRESH なし）を固定 |

### 関門① 6回目（Codex・read-only・スレッド 01a27509・2026-12-14）判定：差し戻し（高4・中2・低1）
並びの変更・VOIDED・job の token・RULES_MISMATCH・題で分類する関数が説明欄を読まないこと（PushToEdge.js:2485〜2506・2613〜2659、BookingRules.js:15〜48）は成り立つと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | void が版・鮮度・引当の見張りを通らない | 認める。void は確定と同じ契約の batch（版・差分・ALLOC／QUOTA・markBuilt）。鮮度では断らず built を進めない |
| 高2 | void の結果が不明だと D1 にだけ予約が残る | 認める。積み残し（LB_RESV_VOID_PENDING）を拾い役が outbox より先に送る。job は10分のリース。最後の砦として当てる関数が作る前に他の埋まりを読み、あれば作らず要対応 |
| 高3 | change・cancel・reassign の分け方が無い | 認める。op ごとの表（確定の前・渡すもの・後に読むもの・当てるもの・void で戻すもの）を §4-1 に足した |
| 高4 | reassign の新しい予定が lbrid を引き継がない | 認める。説明欄を書く全部の経路を `_lbDescWithRid` に通し、走査の検査で固定 |
| 中5 | VOIDED で result_json を上書きすると元の結果を失う | 認める。voided を足し、元の結果と元の状態の控えを残す |
| 中6 | running の job を拾えるのが5分後 | 認める。同期の経路が書けなかった job はその場で pending に戻す。止まったときだけ10分 |
| 低7 | lbrid で分類の読みは変わらない | 確認として受けた。T22 で説明欄の他の行を変えないことを見る |

### 関門① 5回目（Codex・read-only・スレッド 01a27505・2026-12-14）判定：差し戻し（高4・中2）
ack の job_id 化・印の無い予定の候補の限定・ledger の書く前の truth の確かめは方向として妥当と確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 3秒以下でも Worker の往復ぶん、カレンダーの読みから作成までの窓が広がる | 認める。**並びを変えた**：Worker の確定をカレンダーの読みの前に置き、カレンダーの判定が NG なら void。読み→作成の間は今と同じ（§4-1） |
| 高2 | void の後に元の確定を再送すると成功が返り、外だけ予約が復活する | 認める。void は booking_ops の同じ行を VOIDED に書き換える状態の遷移。再送は VOIDED。当てる前に D1 の行が op の書いたままかを見る |
| 高3 | 作成の後に印だけ失敗すると、次の回に予定を二重に作る | 認める。作成と同時に説明欄へ `lbrid：<reservation_id>` を入れ、冪等の確かめはそれと印のどちらか。見つかれば作らず印を付け直すだけ |
| 高4 | pending の ack が token を見ず、遅れた ack が再処理中の job を done にする | 認める。job は積んだ時から running・token つき。ack は常に running かつ token 一致 |
| 中5 | drift 検査は実行時の食い違いを止めない | 一部認める（生成の仕組みは作らない＝4回目の理由のまま）。規則の版を要求に添え、違えば RULES_MISMATCH で書かない |
| 中6 | 印つきと印なしの予定が同じ時間にあるときの扱いが無い | 認める。ambiguous で止める（自動で消さない） |

### 関門① 4回目（Codex・read-only・スレッド 01a2747a・2026-12-14）判定：差し戻し（高3・中2）
job_id の形・T14 の分け方・truth を d1 にするのをコマンドに限る方向は妥当と確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | GAS がカレンダーを読んでから書くまでの間に Worker の往復（最大20秒）が入り、人が手で入れる予定との窓が広がる（8122〜8129・8195〜8200） | 認める（3回目 高2 の却下は「窓が今と同じ」の点で誤り）。Worker の往復が3秒を超えたときだけ書く直前に読み直し、重なれば同じ op の void で取り消して SLOT_TAKEN。普段（1秒前後）は今と同じ窓 |
| 高2 | ack が op_id と kind で、同じ種類の job が複数の op で取り違える | 認める。ack は job_id（＋拾い役は lease_token）で1件ずつ |
| 高3 | 切り替えの記録が消えると「切り替えの前」と取り違え、truth=d1 でも ledger で書く | 認める。S3 の GAS の反映の後は ledger でも書く前に Worker の truth を読む（読めなければ書かない）。切り替えまでの約1週間も Worker に依存することを §2-2 に明記 |
| 中4 | GAS と Worker の写し＋drift 検査は単一ソースではない | **却下**：このリポジトリの単一ソースの作法そのもの（allocate.js と GAS の Allocate.js・light-len.js と BookingRules.js を1文字ずつ照合する drift 検査・MODEL I85）。生成の仕組みを新しく作るより、既にある照合に1区切りを足すほうが変える面積が小さい。drift 検査は CI（run-all）で毎回走る |
| 中5 | 印の無い予定を名前・時刻で探すと別の予定に当たる | 認める。作った予定に印を付けられなければ done にしない・印の無い予定に当てるのは候補がちょうど1つで別の印が無いときだけ |

### 関門① 3回目（Codex・read-only・スレッド 01a27475・2026-12-14）判定：差し戻し（高3・中2）
2回目の対処（D1 の行を添える・振替権の単一ソース・実行中の変数と段の一致・戻しの完了の記録）は成り立つと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | outbox の job_id（op_id:kind）が reserve_many・change・move_customer で衝突する | 認める。`op_id:reservation_id:kind` に（表の形は変えない）。T19 に複数行の op を足す |
| 高2 | 切り替えの③〜⑥の間に人がカレンダーへ会員のセッションを入れると D1 に無いまま truth=d1 になる／GAS の判定と Worker の判定の間の競合 | **却下**。S3 では GAS がカレンダーを直接読む判定を残す（§2-1）ので、手で入れた予定のある枠に GAS は予約を通さない（8122〜8146）＝二重予約にならない。D1 に無いのは次の日次の syncExistingReservations（Worker を通る）までで、**今も台帳に無いのは同じ時間**（今の台帳も日次の取込で入る）＝S3 で広がらない。GAS がカレンダーを読んでから書くまでに人が入れる窓も今と同じ。S4（GAS の判定が無くなる）で設計46 §2-4 の5分の窓として扱う |
| 高3 | 手で2つの Script Property を書き換えたときの最初の1件を許しすぎ | 一部認める。truth を d1 にできるのは GAS を freeze にしたコマンドの回だけ（Worker が回を確かめる）・戻した後の ledger は書く前に truth を読む、を足した。最初の切り替えの前の ledger では読まない（今の予約を Worker に依存させない） |
| 中1 | 単一ソースへ移すと今の取消の答えが変わりうる | 認める。中身を変えずに移し、今の検査を残し、17時の境界を固定の時刻で GAS と Worker の両方で確かめる |
| 中2 | /resv/outbox の応答と T14 が矛盾 | 認める。T14 を「外に出る応答・ログ・作業依頼の結果」と「GAS 専用の内部の応答（ログに出さない）」に分けた |

### 関門① 2回目（Codex・read-only・スレッド 01a27472・2026-12-14）判定：差し戻し（高3・中2）
1回目の却下（高1・高5・中7）は成り立つと確認された。担当替えで引当を作り直さない判断も allocate.js:551〜580 で正しいと確認された。
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 拾い役は ID・時刻・種別だけでは予定・台帳を作れない | 認める。/resv/outbox が D1 の今の行（予約・振替権・キャンセルの記録）を添える（GAS 専用・I-BK8 の /resv/rows と同じ扱い）。T19 |
| 高2 | GAS の判定（free／consumed・振替）を Worker が無検証で書く | 認める。前日17時の判定と振替権の状態を BookingRules.js の単一ソースにして Worker に写し、違えば OUTCOME_CHANGED／書かない。状態の遷移は見張り STATE。T18 |
| 高3 | GAS が ledger・truth が d1 のとき、検知は書いた後 | 一部認める。ledger で書ける条件を「切り替えの記録が無い／戻しが完了」に絞った＝2つの Script Property を手で書き換えない限り起きない。書き込みのたびに Worker の truth を読む案は、今の予約を Worker に依存させるので採らない（残る危険は手で書き換えた後の最初の1件・照合で出る）と §2-2 に明記 |
| 中4 | 戻しの後に値が無いと freeze のまま | 認める。戻しの完了で `dir=ledger・step=done` を書く |
| 中5 | freeze 中に通すコマンドの見分けが引数だけ | 認める。実行中のグローバル変数（実行ごとに別）＋記録の段の一致。T20 |

### 関門① 1回目（Codex・read-only・スレッド 01a2746d・2026-12-14）判定：差し戻し（高7・中3・低1）
| # | 指摘 | 裏取り | 対処 |
|---|---|---|---|
| 高1 | syncExistingReservations を W にすると I-BK1（truth=d1 の後は取り込みを断る）と矛盾。R にすべき | I-BK1 は `/resv/import`（booking-guard.js:37 の SQL_LEDGER）の話。cal_session は確定の窓口で TRUTH の見張り（逆向き）を通る | **却下（R にはしない）**。R にするとカレンダーに直接入った会員のセッションが台帳にも D1 にも入らず残数を数えない。誤読を避けるため op 名を cal_session に変え、MODEL I-BK1 を「/resv/import だけ」と言い直す行を §7 に足した |
| 高2 | freeze は全部断るのに、手順③は freeze 中に drain・同期・取り込みをする | 認める | freeze が断るのは W と R の入口だけ。拾い役とコマンド自身の段は通す（コマンドの印と一致したときだけ）と §2-2・§5-2 に書いた |
| 高3 | 切り替え中の人のカレンダー変更を止められない | 人の休憩・ブロック・HPB は bookings に入れない（calendar_events のまま・設計69 §10-11）。会員のセッションは⑥の後の日次同期が Worker を通して入れる | 一部認める（重さは中）。④の直前に owncopy を取り直し、世代が変わっていれば④からやり直すを足した。予約の予定を手で動かすのは既存の形として §12 の COO の点に残す |
| 高4 | GAS のモードと truth の食い違いを日次だけで見ている | 認める | 値が無い・読めないは切り替えの記録の後は freeze（fail-closed）。truth=d1 で台帳の形の押し出しが来たら Worker が RESV_MODE_MISMATCH→GAS が freeze に倒す（次の書き込みから止まる）。書き込みのたびに truth を読む案は今の予約を遅くするので採らない（§2-2）。T17 |
| 高5 | LP の体験予約・会員の付け替えは今のコードでは Worker を通らない（コード.js:750〜776 で台帳にも書く） | カレンダーを直接書くのは事実（設計どおり W に変える対象）。**772〜776 の recordReservation は台帳ではなくマーケのシート `reservations`**（コード.js:852〜855） | 台帳の点は却下。W の完了は T1（書く前に確定を呼ぶかを機械で見る）で確かめる＝設計どおり |
| 高6 | 墓標の後に来た確定が OP_REUSED になる作りが confirmOpsInsert に無い | 認める（入口の読みは設計69 §3-3 にあるが本書に無かった） | 入口で op_id を読む・batch の最後の booking_ops の INSERT が同じ batch＝墓標とすれ違えば主キーで全体が戻り、読み直して OP_REUSED、を §2-3 に書いた。T16 |
| 中7 | 60秒の閾値と GAS の遅れの境界が保証されていない | 上の主キーの原子性で、遅れて届いた確定は必ず何も書かない | 却下（正しさの条件ではない）。閾値は案内の精度のためだけと §2-3 に明記 |
| 高8 | §6 は reserve_many 等を少なく見ている | 認める | op 別・n 別に見積もりを直し、訓練で op 別に実測して出す |
| 中9 | 差分の DELETE でトリガーが0行のとき used だけずれる | 見張り (6) が used・行数を期待と比べる | 引当を作り直す op を一覧にし、全部が見張り ALLOC・QUOTA を通ることを T15 で固定 |
| 中10 | RESV_CALC_SOURCE が truth と原子的に連動しない | 本書 §2-2 で truth に従わせる設計 | 環境変数で ledger に戻す非常口も外した（truth=d1 で ledger の入力から作り直すのは B2） |
| 低11 | /resv/confirm と /resv/op の応答を検査で分ける | 認める | T14 のまま（/resv/op に予約ID・顧客IDが無いこと） |
