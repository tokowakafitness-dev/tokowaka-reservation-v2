# 88 空き枠のお知らせの「送った回」をオーナーへ／契約の再開・新規登録で契約状況をすぐ active に【2026-12-07・CTO】

オーナー決定（2026-12-07）の2点を、GAS の反映1回にまとめる。

## A. 空き枠のお知らせ（設計37）を公開する前に：送った回ごとにオーナーへ LINE

目的：`on`（お客様へ送る）にした後、実際に何が送られたかをオーナーが毎回見られるようにする。

### 比べた手段
| 手段 | オーナー操作 | 戻し | 面積 | 判定 |
|---|---|---|---|---|
| 1 作業依頼 `remaining {vacancy}` を見てもらう（今ある） | 毎回コマンド | — | 0 | 採らない：送った「回ごと」に気づけない |
| 2 日次点検のメールに載せる | 0 | — | 小 | 採らない：最大1日遅れ。「回ごと」でない |
| **3（採用）送った処理の直後に、既存のオーナー宛ての経路（`_lbHealOwnerIds`＋`_lbPushOnce`、届かなければ `_lbHealMail`）で1通** | 0 | `lbVacancySetOff` で送信ごと止まる | 小（Nudge.js の区画に関数1つ＋呼び出し1行） | ✅ 新しい鍵・トリガー・シートの列を足さない |

### 仕様
- いつ：`_lbVacProcess` が **mode=on で送信を1回以上試みた**（届いた・届かなかった・届いたか不明のどれかが1以上）処理の直後。1件のキャンセル（枠）の1回の処理につき1通。
  - `list` では送らない（送信を試みないので呼ばれない）。`off` は tick ごと何もしない。
  - 送信を試みなかった回（候補0・夜・締め切り後・予算切れで1人目の前に止まった）は送らない。
- 文（固定。氏名・LINE ID・顧客ID を書かない）：
  ```
  【空き枠のお知らせ】お客様へ送りました        ← 届いた人が0なら「送れませんでした」
  枠：12/9(火) 10:00〜（担当 T1）              ← _lbFmtResvLabel(ja)＋trainer_id
  届いた：2名／届かなかった：1名／届いたか不明：0名   ← この回の数
  この枠で送った合計：2名（上限3名）           ← nudge_log の数（sent_n）
  版 2026-12-07a
  ```
- 宛先：trainer_master の role=owner・active が真・LINE ID あり（I-H14 と同じ `_lbHealOwnerIds`。admin に送らない）。
  0人・表が読めない・LINE が全部届かない → `_lbHealMail`（OWNER_EMAIL）。`_lbPush` は使わない（失敗を通知の積み直しに入れない＝I-H19 と同じ）。
- 失敗しても送信の記録（nudge_log・vacancy_notice）を変えない。例外を外へ出さない。
- 数はこの回の `_lbVacSendOne` の返り値（sent／failed／unknown）だけで数える。`rec.sent_n` 等の累積は使わない（sent_partial の続きの回に前の回のぶんを二度知らせない）。合計の行だけ累積の `rec.sent_n` を使う。
- 本文は固定の文と数・時刻・trainer_id だけ。LINE の応答本文・例外の文字列・宛先を入れない。
- 時間：送信ループは予算（45秒−5秒）で止まる。その後にオーナー宛て1通（宛先1人で約1秒）を足す。持ち越しの仕組みは作らない（送った直後に知らせることが条件。1 tick 最大3枠＝最大3通で数秒）。
- 宛先が複数で一部だけ LINE が届いた場合は届いたとみなす（既存の点検・保全部隊の通知と同じ）。メールは `_lbAlertEmail`（OWNER_EMAIL、無ければ実行アカウント）。
- 数える（倒れた回数と母数）：Script Property `LB_VACANCY_OWNER` = `{n: 試みた回数, line: LINEで届いた, mail: メールで届いた, fail: どちらも届かない, at, code}`。`lbVacancyStatusText`（作業依頼 `remaining {vacancy}`）に1行で出す。

### 公開（on）の手順（既存・確かめた事実）
- オーナーが GAS エディタで関数 `lbVacancySetOn` を選んで実行。`LB_VACANCY_MODE='on'` を書き、ログに「→ 'on'／版 …」を出す（Nudge.js `_lbVacSwitch`）。
- 作業依頼からは on にできない（`lbVacancyJobMode` は list/off だけ・V-21）。止めるのは `lbVacancySetOff`（エディタ）か作業依頼 `vacancyMode: 'off'`。
- 見本：`lbVacancySample`（オーナーの LINE にお客様向けの ja/en の見本。既存）。

## B. 契約を再開した会員・新規登録の会員の契約状況をすぐ active に

### 事実
- 契約状況（customer_line_map G列 CONTRACT_STAT）を書くのは `syncContractStatus`（毎日3時のトリガー）だけ。`selfRegister` は書かない（新規は3時まで空欄）。契約の行は請求ブックの Google フォームの回答＝**このスクリプトに契約の追加を知る入口が無い**（onEdit・フォーム送信のトリガーはこのプロジェクトに無い）。
- Worker の体重（LINE 本文・段C `LINE_BODY_WORKER_SCOPE=members`）は D1 customers.contract_status が `'active'` の会員だけ（I-LW10）。空・expired は GAS へ転送され、GAS も体重は処理しない＝無言。
- D1 への名簿の送り出しは `pushToEdgeLight`（15分ごと）→ `pushToEdgeAll(false)` → customers 段（変わった行だけ書く）。

### 比べた手段
| 手段 | 面積 | 何分で体重が使えるか | 判定 |
|---|---|---|---|
| 1 新しいトリガー（5分ごとの同期） | トリガーを1本足す | 5〜20分 | 採らない：上限20に近い（MODEL §7） |
| 2 syncContractStatus をそのまま15分ごとに回す | 降格（expired）まで15分ごとになる＝3時に揃えていた降格の時刻が変わる・全員ぶん電話番号を表から引き直す（会員数×シート読み） | 15〜20分 | 採らない：今回要らない降格まで頻繁になる |
| **3（採用）`pushToEdgeLight` の先頭で「上げるだけ」の同期（`_lbContractStatusUpgrade`）** | LineBooking.js に関数1つ（判定は syncContractStatus と同じ部品）＋ pushToEdgeLight に1行 | **最大 約20分**（下記） | ✅ トリガーを足さない・同じ実行の中で D1 へ届く |
| 4 Worker で空欄も通す | Worker 1行＋検査 | 新規は即時 | 採らない（単独では）：再開（expired のまま）は直らない。3 で両方直る |
| 5 selfRegister で active を書く | 小 | 新規は即時 | 今回はやらない（3 で15分以内に直る。書く場所を増やさない）。要るなら提案 |

### 仕様（`_lbContractStatusUpgrade`）
- 対象：customer_line_map の verified の行で、CONTRACT_STAT が **空欄か 'expired'** のものだけ。
  'active'・'suspended'・'統合済み'・その他の値は触らない。**降格（active→expired）はしない**（3時の syncContractStatus のまま）。
- 判定：syncContractStatus と同じ式（`_lbContractRowsAll(氏名, 電話, false, 顧客ID)` の行のうち、終了日がない・終了日のJST終端が今以降のものが1つでもある）。判定を関数 `_lbContractWantStat(rows, nowMs)` に切り出し、syncContractStatus もそれを呼ぶ（判定が2か所に分かれない）。
  - 移行ギャップ（migrationGap）は変えない。契約シートが読めない・空なら何も書かない（syncContractStatus と同じ）。
  - 電話番号は同じ読み込みから「顧客IDで最初の行」を引く（`_lbPhoneByCustomerId` と同じ選び方。会員ごとにシートを読み直さない）。
- **同じ顧客IDの verified 行が2つ以上ある会員は上げない**（`dup` に数える。3時の同期に任せる）。
- 上げる前に契約の写し（キャッシュ `lb_contract_all`）を1回捨てる＝最初の読みで契約シートを読み直し、その回の残りはその写しを使う（15分に1回の読み込み。古い写しで上げない）。
- 書く直前にそのセルを読み直し、まだ空欄か 'expired' のときだけ 'active' を書く（同時に統合で '統合済み' になった行を上書きしない）。
- 数える：Script Property `LB_CSTAT_UP_LAST` = `{at, checked: 見た行, up: 上げた行, gap: 移行ギャップで見送った行, code, ms}`。読めない回は code に `no_contract_sheet` 等。
- 呼ぶ場所：`pushToEdgeLight` の最初（`pushToEdgeAll(false)` の前・別の try）。EDGE_PUSH_ON が切れていても GAS 側の契約状況は直る（予約・空き枠のお知らせの判定にも効く）。

### 何分で体重が使えるか
- 契約の行が足されてから次の `pushToEdgeLight` まで（通常15分以内。上げる前に契約の写し `lb_contract_all` を捨てて読み直すので写しの古さは足されない）→ G列が active になり、**同じ実行の customers 段で D1 に届く**。
- ★「通常15分以内」は正常系の概算で上限ではない（トリガーの起動遅れ・押し出しのロック待ち・customers 段の失敗は次の回＝さらに15分）。customers 段が失敗しても次の回に変わった行として送り直される（変わった行だけ書く・Worker は contract_status を含む全列で比べる＝ingest.js 369〜397行）。
- 新規登録：登録の直後から次の `pushToEdgeLight` まで（通常15分以内）。

### 倒れる向き
判定できない（契約シートが読めない・移行ギャップ・顧客の行が読めない）→ 書かない（今のまま3時を待つ）。上げるだけで下げないので、誤りがあっても「使える人が増える」側ではなく「3時の結果に揃う」側に戻る（3時の syncContractStatus がこれまでどおり全員を正しい値にする）。

## 検査（入口から）
- A：`worker/test/gas-vacancy.test.js` に V-23（送った回にオーナーへ1通・文に氏名・LINE ID・顧客IDが無い・list では送らない・失敗/不明の回も送る・宛先なし→メール・LB_VACANCY_OWNER の数）。
- B：`worker/test/contract-status-upgrade.test.js`（本物の `_lbContractStatusUpgrade`・`syncContractStatus`・`pushToEdgeLight` の配線：expired→active・空欄→active・active→下げない・suspended/統合済みは触らない・ギャップ・シート不可・読み直し・customers の押し出しより前に呼ぶ）。

## 戻し方
- A：`lbVacancySetOff`（送信ごと止まる）。オーナーへの通知だけ止めるスイッチは作らない（送るなら知らせるのが条件のため）。
- B：pushToEdgeLight の1行を消して GAS を反映し直す。書いた 'active' は3時の syncContractStatus が正しい値に揃える。

## 関門①（Codex・2026-12-07）の記録
| 指摘 | 対処 |
|---|---|
| 1 オーナー通知が時間予算を超える | 受ける：数秒の超過は GAS の上限（6分）と warmupCache の中で問題にならない。持ち越しは作らない（理由は A の仕様「時間」） |
| 2 累積の数で二重に知らせる | 直す：この回の返り値で数える |
| 3 同じ顧客IDの重複行 | 直す：重複は上げない（dup） |
| 4 同名別人・移行ギャップ | 3時の同期と同じ部品・同じ規則（ID列があれば ID、無ければ氏名＋電話・ギャップは触らない）。新しく緩めるところは無い |
| 5 5分の写しで終わった契約を active に | 直す：上げる前に写しを捨てて読み直す |
| 6 customers 段の失敗 | 記録：次の回に変わった行として送り直される（作り直さない） |
| 7 「最大20分」は上限でない | 直す：「通常15分以内・正常系の概算」に書き換え |
| 8 本文に例外文字列を入れない | 直す：固定の文だけ |
| 9 メールの宛先・一部だけ届いた | 既存（点検・保全部隊）と同じと明記 |
| 10 トリガー本数の書き方 | 直す：「1本足す」に |

## 関門②（Codex・2026-12-07）の記録 — 重大なし
| 指摘 | 対処 |
|---|---|
| 中 引き上げの所要が pushToEdgeLight の t0 からの経過に乗り、lbSquadBeat（3分超で見送り）に影響しうる | 受ける：契約シートの読み込み1回（数秒）。3分に対して小さい。LB_CSTAT_UP_LAST の ms で所要を見られる |
| 低 契約の読み込みで例外 → その回の残りの会員は次の回へ | 受ける：安全側（上げないだけ）。押し出しは止まらない（⑦-1） |
| 低 slot_full_now・retry の分岐は直接の検査なし | 受ける：送信を試みた数が0なら知らせない・1以上なら知らせる、の同じ1行で決まる（V-23 の失敗／不明／続きの回で守る） |

## 関門③（Codex・2026-12-07・on にする前）の記録
| 指摘 | 裏取り・対処 |
|---|---|
| 高 退会を終了日以外で表す運用なら、引き上げで active になる | 3時の syncContractStatus と同じ判定で、これまでも毎朝 active になっていた（新しい経路ではなく、早くなるだけ）。退会の表し方は業務の事実＝COO に確認する点として返す |
| 高 vacancy_notice（末尾300行）から外れた listed 行を再処理しうる | 既存（設計37）。cancel_notes も末尾300行かつ「開始が未来・キャンセルが4日以内」に絞る＝4日で300件を超えるキャンセルが無ければ起きない。今回の変更とは無関係。記録だけ |
| 高 nudge_log を先頭3000行しか読まない＝上限が効かなくなる | **却下**：`_lbNudgeLogAppendOne` は2行目に挿入する（insertRowsAfter(1)・Nudge.js 1287〜1294）＝先頭が最新。先頭3000行は最新3000行 |
| 中 off は実行中の tick を止めない | 受ける：1 tick は最大45秒。次の tick（10分後）から止まる |
| 低 オーナー通知の失敗で顧客送信が止まる・二重になる経路 | 無し（送信の後に呼び、例外を握る・送る権利は nudge_log の sending） |
