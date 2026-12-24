# 設計117：お客様の詳細に「来店の履歴」

2026-12-22 ／ オーナー決定（CEO玄から受けた）。CTO。版の印 Worker `WORKER_BUILD`・LIFF `LIFF_BUILD`・GAS `LB_HEALTH_BUILD` を `2026-12-22v`。
見本：claude.ai の見本 2（来店の履歴の見本）。

## 目的（1行）
トレーナー・オーナーが、お客様の詳細のいちばん下で「最近どれだけ来ているか」を回数と一覧で一目で見る。読むだけ。

## 0. 倒れる向き
- Worker が判定できない（予約の写しが20分より古い・その会員の書き込みを写しがまだ含まない＝I79・会員の指定が無い）→ 答えない（FALLBACK）→ 画面は GAS へ（遅いが正しい）。
- GAS で台帳が読めない → `NO_SHEET`（0回と言わない）。名簿に無い会員 → `FORBIDDEN`（誰にも出さない）。
- 画面は読めない・形が違う・古い GAS（`UNKNOWN_ACTION`）のとき欄を出さない（0回と見せない）。

## 1. 事実（実物のコードで読んだもの）
- 台帳の状態（G列）：`confirmed`（有効）・`consumed`（前日17時以降の取消＝消化あり）・`cancelled`（無料の取消）・`changed`（変更前）。開始が過ぎた `confirmed` は「実施済み」のまま残る（来店の印の列は無い）。
- 会員本人の「これまでの記録」（GAS `getMyReservations`・Worker `compatMyReservations`）が既に同じ分け方：過去の `confirmed`＝実施済み／`consumed`＝当日キャンセル／`cancelled`・`changed` は出さない。→ 同じ語彙を使う。
- D1 の写し `reservations` は GAS `_edgeReservations` が台帳の730日前〜180日先を状態つきで送る（confirmed→booked・他は同じ語）。会員ごとの索引 `idx_resv_cust(customer_id, start_at)`。
- 見られる範囲：Worker `canSeeCustomer`（残数と同じ）・GAS `_lbTrainerMaySeeCustomer`＋`_lbCustOwnerOf`。

## 2. どこから読むか
Worker の D1 の写し（`c_visitHistory`）。答えられないときは GAS（`line_getVisitHistory`）。画面の窓口表 `EDGE_MAP` に載せ、書き込みの直後の35分は端末が GAS に聞く（`EDGE_HOME_ACTIONS`）。まとめ取得の受け皿を捨てない（`BATCH_READ_ONLY`）。

## 3. 数え方（1か所：`worker/src/lib/visit-history.js`・GAS の `_lbVh*` は同じ規則）
- 回数：今月・先月・先々月（JST の月）の来店だけ。当日取消は数えない（`VH_COUNT_SAMEDAY`／`LB_VH_COUNT_SAMEDAY`＝false。オーナー未回答の既定）。
- 一覧：3か月前の同じ日の0時（JST・その月に無ければ月末）から。新しい順。来店と当日取消。当日取消は開始が先でも出す（会員の記録と同じ）。200件で切る。
- 返す形：`{ counts:[{month:'YYYY-MM', n}]×3, items:[{dateLabel, trainerName(姓), kind:'visit'|'sameday'}], more }`。顧客の氏名・予約 ID・会員 ID は返さない。

## 4. 画面
いちばん下（固定枠の自動予約の後）。見出し「来店の履歴」→ 回数のカード（3列）→ 一覧のカード（日時は紺の太字・担当の姓・右に札＝`.schip` 来店／`.schip.warn` 当日取消）。最初は5件、［もっと見る］で残り全部。説明文は書かない。

## 5. 検査
`worker/test/visit-history.test.js`（B 境目・G GAS 本物・W 本物の押し出し→本物の SQLite・GAS と Worker の突き合わせ・P 許可表・S 本番の画面を jsdom で入口から）・`entry-perms.test.js` に1行。

## 6. 反映
Worker・LIFF は push で出る。GAS は Worker が答えられないときの代わり（反映するまでその間は欄が出ない）＝次の GAS の反映にまとめる。

## 7. 関門（Codex・read-only）
- ①②（2026-12-22・設計と差分をまとめて）：高なし。
  - 中1 Worker はオーナーなら名簿に無い会員 ID でも空の履歴を返す（GAS は FORBIDDEN）→ **直した**：compatVisitHistory で customers に行が無ければ `_forbidden`（W2-6）。
  - 中2 画面が `counts:[{},{},{}]` を0回として出し得る → **直した**：`_vhShapeOk`（月の形・n は0以上の整数・札は visit/sameday・日時は空でない文字）で外れたら欄を出さない（S3）。
  - 低 担当の姓の出所が GAS（台帳の担当名）と Worker（名簿 trainers）で違う → **残した**：trainers の鮮度は入口の rolesTooOld（c_ 全部）で確かめ済み。食い違うのはトレーナーの改名の後だけで、回数・札・日時は変わらない。台帳の担当名は D1 に写していない（写すと押し出しの形を変える）。
- ②の再審（直しを見せた）：中1・中2 は直ったと確認。新たな「高：Worker の正常な応答に success が無く画面が落とす」は**却下**：入口 `worker/src/index.js` の ⑤ が全部の窓口の結果を `json({ success: true, ...safe })` で包む（compatTrainerReservations・compatMyReservations も success を自分で付けず同じ形で画面に届いている）。Codex に渡した写しに index.js の該当行が無かったための読み違い。

## 改訂1（2026-12-24 オーナー要望「今月 2／4回」）。版の印 Worker・LIFF `2026-12-24k`（GAS は触らない）

### 分母の決め方（1か所：`worker/src/lib/visit-history.js` の `vhMonthlyOf`）
- **分母＝その月の月額の契約の回数。残数の画面の「月{q}回」と同じ数**（GAS `_lbBuildHome` の `quota: sp.freq`＝`_lbMonthlyCoverage`）。繰越・回数券は分母に入れない。分子（来店の回数）は今のまま＝回数券・振替で来た回も1回に数える（だから「5／4回」もあり得る。繰越や回数券で4回を超えた月）。
- 材料は残数の計算の入力そのもの（D1 `calc_contract_rows`＋`calc_meta` の `contract_cols`）を `assembleCalcInput`→`_lbRowsToEntitlements` に通し、割当器と同じ選び方（その月を覆う月額の行のうち開始の月がいちばん新しい行）。初月だけ別の行がある月はその行。ペアの契約も支払いが月額なら月額の行。
- **分母を出さない月（`of` の鍵を作らない・画面は「2回」）**：回数券だけの月／契約の無い月・切れた月／0回の月／判定できない（契約の写しが I53 で古い・回がそろわない・列の地図が壊れている・残数の計算が要確認を返す形＝`_lbRowsToEntitlements` の issues・割当器が断る月額の行・今の月までに同じ開始の月で回数か繰越の上限が割れている）。0 と言わない・確率で埋めない。
- 分母が出ないときも回数と一覧は今どおり返す（分母のために GAS へ落とさない）。

### 返す形・見られる範囲
- `counts: [{ month, n, of? }]`。`of` は1以上の整数で、分かる月だけ。見られる範囲・他の値は改訂前と同じ（契約の行の中身・氏名・ID を返さない）。

### GAS を触らない理由
- 分母は Worker だけが付ける。Worker が答えられないとき（写しが古い・I79）の GAS `line_getVisitHistory` は分母を返さず、画面は「n回」のまま（今日 GAS の反映がある予約の移行とぶつからない）。GAS に分母を足すのは後回しにできる（足すなら `_lbSplitRemaining` の freq を同じ規則で）。

### 画面
- 3列の回数を「2／4回」（数字 `2` は太字の大きい字・「／4回」は今の「回」と同じ小さい字）。分母の無い月は今の「2回」。説明文は書かない。`of` があって1以上の整数でなければ欄ごと出さない（形の検査 `_vhShapeOk`）。

### 検査
- `visit-history.test.js` C1〜C6（本物の SQLite に契約の写しを入れて入口から・月の境目 JST・初月の行・回数券だけ・契約なし・鮮度・列の地図・割れ・0回・期限の無い回数券・ペア・切れた月・C6＝`_lbComputeRemaining` の freq と30組すべて一致）・S5・S6（本番の画面を jsdom で）。壊して落ちることを確かめた：issues を見ない／割れを見ない／0回も出す／開始の月を UTC で／鮮度を見ない／画面が分母を出さない／画面が分母の形を見ない。

### 関門②（Codex・read-only・2026-12-24・差分と割当器の該当箇所を渡した）
- 高なし。分母の選び方と割当器の食い違い・個人情報・例外時の挙動（`visitContractOf` は失敗で null＝回数は今どおり）は指摘なし。
- 中 画面の `_vhShapeOk` が月の値の範囲（`2026-13` 等）と今の月からの並びを見ない → **残した**：改訂前からの検査で今回の差分ではない。月の鍵は Worker `vhBounds`／GAS `_lbVhBounds` が作り、両方の境目は B1〜B5・W1-4 で固定済み。端末の時計で並びを確かめると月の替わり目に時計のずれで欄が消える。

## 改訂2（2026-12-24 オーナー要望「予約の履歴」）。版の印 Worker・LIFF `2026-12-24r`（GAS は触らない）

### 目的（1行）
今月の目標（月の契約の回数）に届くかが分かるように、今月は来店に今月のこれからの予約を足して数える。

### 変えたこと
- 見出し「来店の履歴」→「予約の履歴」。
- 今月の回数＝来店（`booked` で開始が今より前）＋今月のこれからの予約（`booked` で開始が今以後・日本時間で今月中）。来月の予約・当日取消（`consumed`）・無料取消・変更前は足さない。1か所：`worker/src/lib/visit-history.js` の `vhUpcoming`。
- 返す形：`counts[0] = { month, n, visit, upcoming, of? }`（`n＝visit＋upcoming`）。先月・先々月は `{ month, n, of? }` のまま（来店だけ）。分母 `of` は改訂1のまま。
- 一覧は今のまま過去の予約だけ（今月のこれからの予約は画面の上の「今後のご予約」と重なるので足さない）。

### 画面
- 今月の列：「3／4回」（数字は今の太字）、その下に小さく（11px・薄い字）「来店2・予約1」。先月・先々月は今のまま。説明文は書かない。
- 内訳は `visit`・`upcoming` の両方があるときだけ出す。今月以外にある・片方だけ・整数でない・合計が n と違う＝欄ごと出さない（`_vhShapeOk`）。

### GAS を触らない理由（Worker が答えないとき）
- GAS `line_getVisitHistory` は今のまま来店だけを数え、内訳の鍵を返さない＝画面は内訳の行が無い「n回」。内訳の行の有無で「予約を含む／来店だけ」が画面で区別できる。写しが古い・I79・書き込みの直後35分（`EDGE_HOME_ACTIONS`）はこちら。
- GAS に足すなら `_lbVh*` に同じ `vhUpcoming` の規則（台帳 `confirmed`・開始が今以後・JST で今月）を写し、W1-4 の突き合わせを n どうしに戻す。

### 検査
- `visit-history.test.js` V1〜V8（今月の未来だけ・12月31日23:59 は入り1月1日0時は入らない・年またぎの元日0時半・月末の夜・開始がちょうど今・当日取消／無料取消／変更前は数えない・一覧に出さない・先月に内訳の鍵なし）・W1-1（本物の押し出し→本物の SQLite→入口から 来店5＋予約2）・W1-4（GAS の n＝Worker の visit・一覧は文字まで同じ）・C1-2（分母と内訳が両方残る）・S1-9（GAS の答えは内訳なし）・S7（「3／4回」＋「来店2・予約1」・11px・Worker の本物の答えを画面へ）・S8（形が違えば出さない）。
- 壊して落ちることを確かめた：月の条件を外す／月を UTC で／booked 以外も数える／分母で内訳を落とす／合計に予約を足さない／画面が内訳を出さない／画面が合計を見ない／画面が今月だけを見ない／見出しを戻す／内訳の字の大きさが効かない。「予約を一覧にも」（`continue` を外す）は落ちない＝`vhKind` が未来の `booked` を null にするので同じ動き（等価の変異）。

### 関門②（Codex・read-only・2026-12-24・差分と visit-history.js・compatVisitHistory・画面の描画・GAS の該当関数を渡した）
- 高なし。数え漏れ・二重数え（開始がちょうど今・月末・JST）・`vhWithOf` が内訳を残すこと・一覧に予約を足さないこと・GAS が内訳を付けないこと・個人情報は指摘なし。
- 中 `_vhShapeOk` が `Infinity` を「0以上の整数」として通す → **直した**：n・of・visit・upcoming に `isFinite`（JSON では Infinity は届かないが、形の検査として閉じる）。S8 に無限の3通り（画面の身代わりを `structuredClone` にして Infinity のまま渡す）。壊して確かめた：of の isFinite を外す→落ちる／n・visit・upcoming の isFinite を全部外す→落ちる（どれか1つだけなら合計の検査と残りの isFinite で止まる）。
- 低（断定せず）入口の `json({ success: true, ...safe })` は `safe.success` が後から上書きし得る → **残した**：改訂前からの入口の形で今回の差分ではない。compatVisitHistory の返す値に success の鍵は無い（W1-5・C1-3 が鍵を固定）。
