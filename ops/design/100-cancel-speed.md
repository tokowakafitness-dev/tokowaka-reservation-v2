# 設計100 お客様のキャンセルを速くする（押し出しがロックを握り続ける・通知が応答の前に残る）

> 2026-12-11・CTO（CEO玄から受けた。オーナー決定 2026-12-11「キャンセルが遅すぎるので直す」）。
> 目標（決定0245 の条件）：取消（cancelReservation）の total の**最大 12秒以下**・中央をできるだけ下げる。満たしたら CXL_DEFAULT_ON の全員展開へ。
> 設計47 §4 の「段2」の候補①③を、キャンセルの速さの条件として取り直したもの。既定オフのスイッチ3つで出す。

## 目的（1行）
押し出しが ScriptLock を握る1回の時間を「1つの段」まで短くしてキャンセルのロック待ちの最大を消し、キャンセルの応答の前に残っている付け足しを削って中央を下げる。

---

## 1. 事実（実測とコードの該当行・推測は「未確認」）

### 1-1 実測（2026-12-10・作業依頼 remaining writePerf・取消15件・CEO から受け取った数字）
| 段 | 中央 | 最大 | コードの場所（印 `_lbWpMark` の位置） |
|---|---|---|---|
| total | 10.3秒（90% 12.7） | 14.3秒 | `_lbWpStart`〜`_lbWpFinish`（LineBooking.js `handleLineGet`） |
| lock | 0.2秒 | **10.26秒** | `cancelReservationLine` の `_lbTakeWriteLock('cancel')`＝`tryLock(LB_LC.WAIT_MS=10000)` |
| notify | 2.5秒 | 3.3秒 | ロックの外の `_lbCxlAfter` 全体（下の 1-3） |
| cal | — | 1.3秒 | ロックの中のカレンダーの削除／消化 |
| pre | — | 1.2秒 | `getTrainerByLine`・台帳の `getLastRow`・`_lbCnReady` |
| edgeQ | — | 1.1秒 | `edgeAfterWrite` の `_lbScheduleCalSync`（一回限りトリガー）＋`lbDwEnqueue`（ScriptLock 15秒待ち） |
| edgeMark | — | 1.1秒 | `_lbEdgePendingAdd`（ScriptLock）＋`_edgeSendMark`（Worker へ印） |
| member | — | 0.8秒 | `getCustomerByLine` |
| sheet | — | 0.6秒 | 台帳の読み・2セルの書き込み・cancel_notes の appendRow |
| notifyQ | — | 0.5秒 | `_lbNotifyHoldPersist`（ScriptLock 3秒待ち） |
押し出しが握った時間（`LB_EDGE_PUSH_COUNT`）：home holdMax 約245秒・all holdMax 約191秒・fullSync holdMax 約242秒。
- lock 10.26秒は `tryLock(10000)` の待ち切りとほぼ同じ＝**押し出しが握っている間に来た取消が10秒待った**と読むのが筋。その1件が待ち切りで BUSY を返したのか、10秒ぎりぎりで取れたのかは**未確認**（writePerf の「直近10件」のコード列で確かめる）。
- auth・other・edgeSend の値は受け取っていない（**未確認**）。中央 10.3秒は lock 以外の段の和でほぼ説明がつく（lock の中央は 0.2秒）。＝**ロック待ちを消しても中央は約10秒のまま。最大12秒を守るには、ロック待ちの上限を約1〜2秒にし、かつ他の段を削る必要がある。**

### 1-2 押し出しがロックを握ったまま重い処理をしている（PushToEdge.js）
- `pushToEdgeLight`（15分）→ `pushToEdgeAll(false)` → `_edgeLocked(..., 'all')` → `_pushToEdgeAllImpl` の**全段**（trainers・customers・reservations・recurring・body・計算入力・支払いの写し）を1回のロックの中で。
- `pushToEdgeHome`（30分）→ `_edgeLocked(_pushToEdgeHomeImpl, null, 'home')` → `_edgePushHome`：会員ごとに `_lbBuildHome` を2回（今月・翌月）。打ち切り `EDGE.BUDGET_MS`＝4分。holdMax 245秒＝打ち切りまで計算している。
- `pushToEdgeFullSync`（4時）＝全段＋home。
- ロックが共通である理由（I82・設計47 §1-3）：①押し出し同士の後着の巻き戻し ②「書きかけの名簿・固定枠を写さない」。

### 1-3 通知（notify 2.5秒）の中身（`_lbCxlAfter`・LineBooking.js）
0. `_lbNotifyDeferFlushRes`（待ちの Property を1回読む）
1. **その枠のトレーナー：`send('slot', …, direct=true)`＝保留せず `_lbPush` を同期で呼ぶ**（LINE API）＋ `getTrainerLineId`（trainer_master を読む）
2. 契約上の担当（理由かひとことがあるときだけ）
3. 会員：`_lbMemberLang`（名簿を読む）→ 保留（LB_NOTIFY_DEFER=1 なので held）
4a. `_lbCnMark`（cancel_notes の末尾30行を2列読み・必要なら1セル書く）
4b. **`_lbCnMaintain`（cancel_notes の全行を2回読む・掃除）＝毎回のキャンセルで走る**
5. `_lbLogOutcome`（遅いときだけ）
- LB_NOTIFY_DEFER が 1 でも notify が残るのは、**その枠のトレーナー宛を応答の前に送る決まり**（設計45b・オーナー承認 2026-11-16「その枠のトレーナー宛は今どおり応答の前」）と、読み（1・3・4a・4b）が残っているから。
- `_lbSs()` は呼ぶたびに `SpreadsheetApp.openById`（LineBooking.js 63）。取消1回で約6回（名簿・トレーナー・台帳・cancel_notes・trainer_master・名簿の言語）。1回の費用は**未計測**。

---

## 2. 比べた手段

| | 手段 | 効く段 | 変える面積 | 戻せるか | 不変条件 |
|---|---|---|---|---|---|
| **採用 A** | 押し出しを**段ごとにロックを放す**（段の間で放して1.5秒空け、取り直す）＋**残数の計算をロックの外へ**（読みはロックの中・送るのもロックの中） | lock の最大 | `_edgeLocked`・`_pushToEdgeAllImpl`・`_edgePushHome`・`_edgeWithSheetCache` | スイッチ `LB_PUSH_YIELD` | I82 を「1回の保持の中で読み→送りが閉じる」に精密化（§3-2） |
| **採用 B** | 取消の付け足しを削る：cancel_notes の掃除を毎回のキャンセルから日次へ・1回の要求の中で `openById` を使い回す | notify・pre・member | `_lbCxlAfter`・`_lbSs`・`dailyHealthCheck` | スイッチ `LB_CXL_FAST` | 業務の規則は変えない（1年・2年の掃除は日次で守る） |
| **採用 C（オーナーの判断待ち）** | その枠のトレーナー宛も後ろへ回す（保留できるときだけ） | notify | `_lbCxlAfter` の `send('slot')` 1か所 | スイッチ `LB_CXL_SLOT_DEFER` | **業務の規則（2026-11-16 のオーナー承認）を変える**＝既定オフ・オンはオーナーが決める |
| 不採用 | 書き込みの待ちを短くする | — | — | — | 待ちを短くすると BUSY が増えるだけ（顧客は押し直す） |
| 不採用 | 押し出しのロックを書き込みと別にする（リース・UserLock） | — | — | — | I82・設計47 関門①第1周で不採用（書きかけを写す） |
| 不採用 | トリガーの間隔を延ばす | 頻度だけ | — | — | 1回の保持が4分のままなら当たった取消は10秒待つ |
| 後回し | edgeQ・edgeMark・notifyQ の3つのロックを1回にまとめる | 各0.1〜0.5秒 | 3つの仕組みを跨ぐ | — | 本件の測り直しの後に別の設計で |
| 後回し | 設計46 S4（確定を Worker＋D1 へ・取消1〜2秒） | 全部 | 大 | — | 本線。本件はつなぎ |

---

## 3. 段A：押し出しのロックを段ごとに放す（`LB_PUSH_YIELD`・既定オフ）

### 3-1 仕組み
- `_edgeLocked` が**自分で取った**とき（入れ子でない）かつスイッチがオンのときだけ、文脈 `_EDGE_LCTX = { lock, segT0, yields, lost }` を立てる。入れ子（作業依頼 `pushAll`）・スイッチオフでは立てない＝今と同じ（全部を1回の保持で）。
- `_edgeUnlockedRun(fn)`：文脈が無ければ `fn()` をそのまま（今と同じ）。あれば「今の保持を記録 → `releaseLock` → `fn()` → `tryLock(60秒)` で取り直す」。取り直せなければ `lost=true`（`_edgeLocked` は放さない・記録 `yieldLost`）。`fn` が投げても取り直しは試みる（finally）。
- `_edgeYield()` ＝ `_edgeUnlockedRun(sleep 1.5秒)`。戻り値＝取り直せたか。
- `_pushToEdgeAllImpl`：2つ目以降の段の**前**に `_edgeYield()`。取り直せなければ残りの段は走らせない（次の回が送る）。段の中（読み→送り）は今と同じく1回の保持の中。
  - `customers`（名簿）を使う段（customers・reservations・計算入力＋支払いの写し・home）は、前に放した後なら**その段の保持の中で読み直す**（段をまたいで古い名簿を使わない）。
  - 計算入力と支払いの写しは**同じ保持**に置く（支払いの写しはその回の計算入力の行を使う＝設計75）。
- `_edgePushHome`（残数）：
  1. **保持の中**：`_cv = _edgeCoversSeqNow()`（読む前）→ 世代 `gen = EDGE_HOME_GEN+1` を書く → 4枚のシート（台帳・名簿・振替権・棚卸し）をキャッシュへ読み込む（`_edgeWithSheetCache`・`_edgeWithResvCache`）＋振替権の集計 `_edgeTransferCreditsAll`。
  2. **保持の外**（`_edgeUnlockedRun`）：会員ごとの計算 `_lbBuildHome`。キャッシュは「封をした」状態＝キャッシュに無いシートを読むとき・本物へ素通しする読みのときは、**その読みの間だけ** ScriptLock を取る（取れなければ例外＝この回の残数は送らない）。回数を記録（`homeMiss`）。
     - 契約（別のスプレッドシート・`_lbContractRowsAll`）も手順1の保持の中で1回読み、計算の間は `_LB_CONTRACT_PRELOAD` を使う（CacheService の期限切れでロックの外から読み直さない・改訂1）。
  3. **保持の中**（取り直した後）：`EDGE_HOME_SENT_GEN > gen` なら送らない（新しい回が先に送った＝後着の巻き戻しを作らない・記録 `homeStale`）。
     **★4枚のシートを読み直し、会員ごとの行（会員IDの列で集めたもの）を手順1と比べ、変わった会員の行は送らない**（改訂1・関門① 高2）。
     計算の間の書き込みは、通し番号が出せなかった・印が届かなかった場合でも、ここで必ず落ちる（I79 の門に頼らない）。落とした人数を記録 `homeRaced`。
     送り・カーソル・`EDGE_HOME_SENT_GEN = gen`。
  - スイッチオフ・入れ子でも世代は進める（オンの回とオフの回が混ざっても巻き戻さない）。
- 記録（`LB_EDGE_PUSH_COUNT`）：`holdMax`・`holdSum`・`over10Sum` は**途切れない1回の保持**ごとに数える（いまは本体の時間）。足す欄：`runMax`（本体の壁時計）・`yields`・`yieldLost`・`homeMiss`・`homeStale`・`homeRaced`。段ごとの最長は鍵 `step_<段>`（固定の名前：trainers・customers・reservations・recurring・body・calc・home_read・home_send）に `holdMax`。値は数だけ（I77・設計47 §3 の決まり）。

### 3-2 不変条件（I82 の精密化＝I-CS1）
**押し出しの「読み→送り」は必ず1回の途切れない保持の中で閉じる。** 放してよいのは段と段の間と、残数の計算（読み終えた材料だけを使う）の間だけ。
- 書きかけを写さない（U2）：シートの読みは全部ロックの中（キャッシュへの読み込み・封をした後の読み）。
- 押し出し同士の後着：段は「読み→送り」が1回の保持で閉じる＝後に保持した方が後に読んでいる。残数は世代で、古い世代の送信を捨てる。
- 書き込みとの後着（残数）：計算の間に書き込まれた会員は、送る直前（保持の中）の読み直しで材料の違いとして見つかり、その会員の行を送らない＝**古い行で新しい行を上書きしない**（I79 の印が届いたかに関係しない）。送る行の材料は「読み直した今の材料」と同じ＝covers `_cv` は読む前の番号で正しい。残数は会員ごとの行だけから計算する（`_lbResvValsToSessions` は会員IDで絞る・Allocate.js 551）。
- 4時の完全同期の batchId より古い残数の送信は Worker が STALE_BATCH で捨てる（今のまま）。

### 3-3 判定できないとき
| 状況 | 返すもの |
|---|---|
| 取り直せない | 残りの段・残数の送信をしない（次の回）。`yieldLost` |
| 封をした後の読みでロックが取れない | この回の残数は送らない（例外として記録） |
| 世代が読めない | 世代の比較をせず今と同じ全部ロックの中の経路（`_EDGE_LCTX` を使わない） |
| スイッチが読めない | オフ |

### 3-4 見込み
キャンセルのロック待ちの最大 ≒ 押し出しの最長の1段＋（GAS のロックの順番が先着順でなければ）取り直しに負ける分。最長の段は**未計測**（計算入力・予約一覧が候補）。`step_*` の holdMax で確かめ、2秒を超える段があれば次の版でその段を割る。

---

## 4. 段B：取消の付け足しを削る（`LB_CXL_FAST`・既定オフ）
1. `_lbCxlAfter` の 4b（`_lbCnMaintain`）をスイッチオンのとき走らせない。**日次点検は スイッチに関係なく** `_lbCnMaintain` を最大5回（1回20行）呼ぶ（試し実行では書かない）。1年・2年の決まりは1日遅れまでで守る（点検の `cancel_notes_purge_late` は400日で warn のまま）。
2. スイッチオンのとき、取消の要求（`line_cancelReservation`・`line_ownerFreeCancel`）の間だけ `_lbSs()` の Spreadsheet を使い回す（`handleLineGet` の入口で空にする・ID が変わったら開き直す）。
- 見込み：掃除の2回の全列読み（約0.2〜0.5秒）＋`openById` 5回分（1回の費用は未計測）。合計 −0.4〜1秒（**未計測**・writePerf の pre・notify・member で確かめる）。

## 5. 段C：その枠のトレーナー宛を後ろへ（`LB_CXL_SLOT_DEFER`・既定オフ・オーナーの判断）
- オンかつ保留できる（`_lbNotifyHolding()`）ときだけ `send('slot', …, direct=false)` 相当で保留（`held`）。保留できないときは今どおり直接（時間予算で notify_retry に回さない＝設計36「その枠のトレーナーは必ず送る」を保つ）。
- 送る順と取りこぼしの守りは I80 のまま（待ち→一回限りトリガー→ 90秒・5分の受け皿・失敗は notify_retry）。取消の前の【新規予約】を先に捨てる `_lbNotifyDeferFlushRes` も今どおり先頭。
- 見込み：LINE の送信1回分（約0.5〜1.5秒・未計測）。トレーナーに届くのは応答の数秒〜数十秒後。
- **オーナーへの質問**：「キャンセルの LINE を、その枠のトレーナーにも数秒〜数十秒後に送ってよいか（会員と担当にはもう後ろで送っている）」。

## 6. 版の印・戻し方・天井・個人情報
- 版の印：`LB_HEALTH_BUILD`・`LB_EDGE_BUILD` を `2026-12-11a 設計100`。
- 戻し方：スイッチを消す（`lbCancelSpeedSetOff()`・`lbCxlSlotDeferSetOff()`）。コードを戻す必要は無い。
- Script Property：スイッチ3つ・`EDGE_HOME_GEN`・`EDGE_HOME_SENT_GEN`。トリガー0本増。`LB_EDGE_PUSH_COUNT` の鍵が増える（8,000バイトを超えたら古い日から落とす仕組みは今のまま）。
- 個人情報：記録は固定の名前と数だけ。

## 7. 入口から通す検査（`worker/test/gas-push-yield.test.js`・`gas-cancel-fast.test.js`）
LockService の身代わりは再入を許さない（設計47 と同じ）。
- Y1 スイッチオフ：今と同じ（1回の保持・tryLock 1回・放す1回）
- Y2 オン：段の間で放す。**段の中の読み→送りの間に放さない**（呼ばれた順で確かめる）
- Y3 放している間に書き込み（別の実行）がロックを取れる
- Y4 取り直せないと残りの段を送らず、放さない・`yieldLost`
- Y5 残数：読み（キャッシュへ）と送信は保持の中・計算は保持の外。封をした後のキャッシュに無い読みは保持の中
- Y6 世代：古い世代は送らない・カーソルを動かさない
- Y7 入れ子（作業依頼の中）は放さない
- Y8 記録：holdMax は途切れない保持の最長・step_* が付く・`homeRaced`
- F1 LB_CXL_FAST オン：取消で `_lbCnMaintain` を呼ばない／オフで呼ぶ
- F2 日次点検は掃除を呼ぶ（試し実行では呼ばない）
- F3 openById の使い回しは取消の要求の中だけ・次の要求で開き直す
- S1 LB_CXL_SLOT_DEFER オン＋保留中：slot は held・`_lbPush` を応答の前に呼ばない／保留できないときは直接
- S2 オフ：今どおり直接
各検査は実装を1行壊して落ちることを確かめる。

## 8. 測り直しの手順
1. GAS 反映1回（版の印 2026-12-11a を writePerf の見出しで確かめる）
2. オーナーがエディタで `lbCancelSpeedSetOn()`（A と B を立てる）
3. 1〜2日後に作業依頼 `remaining {writePerf:true}`：取消の total の中央・最大、lock の最大、notify・pre の中央。押し出しの `step_*` の holdMax・`yields`・`yieldLost`・`homeMiss`・`homeStale`・`homeRaced`、対象10操作の `busy`
4. 最大 12秒以下 → CXL_DEFAULT_ON の PR。超えたら step_* の最長の段を割る
5. C はオーナーの判断の後に `lbCxlSlotDeferSetOn()`

---

## 9. 関門①（2026-12-11・Codex read-only・スレッド 01a263f1）：条件付き差し戻し → 改訂1
| 指摘 | 重さ | 対処 |
|---|---|---|
| 書き込み側の home 送信（`pushToEdgeHomeFor`）が世代の門を通らない | 高 | **却下（理由つき）**：書き込み側はロックの外で計算・送信する作りで、今も定期の押し出しと世代で揃っていない（本件の前からある関係）。書き込み側は書き込みの後に読むので、定期の回より新しい材料を持つ。本件が新しく作るのは「定期の古い行が書き込み側の新しい行の後に届く」向きだけで、これは下の読み直しで塞いだ。書き込み側を世代へ入れると、定期の回が先に世代を取ったとき書き込み側の新しい行が捨てられる（逆効果） |
| dirty が届かない（`lbDwEnqueue` の失敗）と、古い残数が開いて見える | 高 | **採用**：送る直前に4枚を読み直し、材料が変わった会員の行を送らない（§3-1 手順3）。I79 の印に頼らない |
| Proxy の素通し・契約のキャッシュ切れでロックの外の読みが残る | 高 | **採用**：封をした後は素通しも短いロックの中。契約は手順1で読み `_LB_CONTRACT_PRELOAD`。`_lbMemberOpeningWithFloor`・`_lbLinkedAtMonth` は `_lbSheet` 経由＝キャッシュに乗る（棚卸し・名簿は手順1で読む） |
| 日次の掃除の上限（20行×5回）で間に合わない日 | 中 | **採用**：5回目も20行触ったら残りありとして点検に warn（`cancel_notes_purge_backlog`） |
| `openById` の使い回しは ID ごとに | 中 | **採用**：`{id, ss}` で持ち、ID が違えば開き直す。入口で空にし、取消の要求でだけ使う |
| 段C は I80 と整合（保留の持ち込み失敗時に同じ文を送る経路を残す） | — | 今の `_lbNotifyHoldSettle` をそのまま使う（変えない） |
| 段の中央の足し算は total の中央の根拠にならない | 低 | **採用**：§1-1 の「和で説明がつく」は目安。判定は total の最大と 90% で行う |

## 10. 関門②（2026-12-11・Codex read-only・スレッド 01a26400）：差し戻し → 直した
| 指摘 | 重さ | 対処 |
|---|---|---|
| ロックを失った後、計算入力の次の支払いの写しが `_first=true` で走りうる | 高 | **採用**：段の入口で `_EDGE_LCTX.lost` なら止める（`step`）。検査 Y12 |
| 契約（別のスプレッドシート）が計算の間に変わっても落とせない・契約が読めないとロックの外で読み直す | 高 | **採用**：送る直前（ロックの中）に契約を読み直し、1行でも違えばこの回は送らない（`homeContract`）。契約が読めなければ計算しない。検査 Y11 |
| 書き込み側の即時押し出し（`pushToEdgeHomeFor`・`_edgePushReservationsFor`）はロック無しで読み→送る | 高相当（今回の差分ではない） | **範囲外として残す（理由）**：本件の前からある経路で、書き込みの直後に読むため定期の回より新しい材料を持つ。本件は定期の古い行がその後に届く向きだけを塞いだ（読み直しで落とす）。I-CS1 は `_edgeLocked` の押し出しが対象と MODEL に明記 |
| `_edgeWithSheetCache` の既存の呼び出し元（`_paceCached`）の素通しの検査が無い | 中 | 文脈が無いとき `_lr` は素通し＝ふるまいは同じ（`health-fast.test.js` 25本が通る）。素通しのメソッドごとの検査は足していない（確かめていないこと） |
| 契約の Date（読み込み）と ISO 文字列（CacheService）の違い | 中 | キャッシュが切れたとき今も Date で計算している（`_lbContractRowsAll` の読み込みの経路）＝新しい型ではない。日付だけ・タイムゾーン境界の同値の検査は足していない（確かめていないこと） |
| 個人情報の新しい記録は無い | 低 | — |

## 11. 関門② 再審＋関門③（2026-12-11・Codex read-only・スレッド 01a26405）
- 再審：前回の3指摘は塞がれた（条件付き通過）。契約の比較が実データで毎回不一致にならないかは本番で `homeContract` を見て確かめる。
- 関門③の判定：`lbCancelSpeedSetOn` も `lbCxlSlotDeferSetOn` も**条件付き**。
| 指摘 | 対処 |
|---|---|
| 取り直しの待ち（最大60秒）が重なると6分の上限を超えうる | **採用**：本体の開始から4分半（`RUN_STOP_MS`）を過ぎたら段の間で放さずに止める（`runStop`）・取り直しの待ちもそこまで。検査 Y13 |
| `homeContract`／`homeStale` が続くと残数の写しが更新されない（契約だけの変更は dirty を立てない＝古い home が開いたまま） | 残す（条件）：今も契約の変更は次の残数の押し出し（30分）まで写しに入らない。1回飛ばすと最長60分。オンの後に `homeContract`・`homeStale` が毎回増えていないかを見る（測り直しの手順 3） |
| 枠の押し出し（`pushToEdgeSlots`）は対象外 | そのとおり（ロックの中は送るだけ・約2秒）。変えない |
| 段C：`flushTimeout`（取り分け中の【新規予約】を2秒待っても消えない）で順序が逆になりうる | 会員宛の取消の通知で既にある経路と同じ。オンの条件＝`LB_NOTIFY_DEFER_COUNT` の flushTimeout が実質0・待ちの点検が0 |
| `lbCancelSpeedSetOff` は次の実行から元に戻る（走っている実行は止めない） | そのとおり。段C は別のスイッチ |
