# 設計77 過去の体重を裏側から取り込む（作業依頼 bodyImport）・2026-12-02

## 目的（1行）
画面に機能を足さずに、LINE のトーク・写真にある過去の体重（・体脂肪率）を、玄が表に起こして D1 `body_measurements` に入れられるようにする（オーナー依頼 2026-12-02）。

## 事実（実物で確認済み）
- リポジトリ `tokowakafitness-dev/tokowaka-reservation-v2` は **public**（GitHub API `visibility: public`・2026-12-02）。`ops/job.json` も公開・履歴に永久に残る
- 作業依頼の args は登録時に 2,000 字で切られる（`jobs.js` enqueue）。GAS が1分ごとに claim して実行する
- 既存の作業依頼で個人情報を args に載せたものは無い（quotaBuild 等は範囲・フラグだけ）。カルテの過去分の取り込み（設計62）はトレーナー画面の `k_importDay` で、作業依頼ではない
- `body_requests.channel` は CHECK で `('line','liff','gas_inbody','karte')` に固定。値を足すには表の作り直し（生きている LINE の冪等の表）が要る
- `bodyWrite` の `addFat` は「その日の最後の d1 の行」を更新する＝取り込みを通すと LINE で入った行の体脂肪率を書き換えうる
- 合成（`synthesizeBody`）は同じ日なら d1 が sheet に項目ごとに後勝ち＝過去の日に d1 を入れるとシートの値を上書きして見せる
- customers の `contract_status='統合済み'` は統合された（使われない）ID

## 個人情報の置き場所（結論）
**会員ID＋体重の表は git にも作業依頼の args にも載せない。** 公開するのは「表のハッシュ」だけ。

| 案 | git に残るもの | 新しい鍵 | オーナー操作 | 判定 |
|---|---|---|---|---|
| A 表は玄が Worker へ直接送る。job.json には塩つきハッシュだけ | ハッシュ（総当たり不能） | なし | 1取り込み＝1マージ | **採用** |
| B job.json に暗号文 | 暗号文が永久に公開 | 要（Secret 登録） | 鍵の登録＋マージ | × 鍵が漏れたら過去分も全部読める・args 2,000字 |
| C Actions の手動入力 | 公開リポジトリの Actions ログは公開 | なし | 画面操作 | × |
| D オーナーが手元で wrangler d1 execute | なし | オーナーの wrangler 認証 | 毎回 | × 検査を通らない・運び役 |

### A の仕組み
1. 玄が表を手元（scratchpad。会社リポジトリにも置かない）で JSON にする：`{"v":1,"salt":"<乱数32桁16進>","rows":[{"c":会員ID,"d":"YYYY-MM-DD","w":体重,"f":体脂肪率|null,"s":"self"|"inbody"}]}`
2. job.json：`{"op":"bodyImport","requestId":…,"args":{"dh":"<表のファイルのバイト列の SHA-256>","write":true,"_rk":"<読み取りの鍵の SHA-256>"}}`。★塩があるのでハッシュから中身は総当たりできない（塩が無いと1行の表は 会員×日×体重 ≒1億通りで戻せる）
3. オーナーがマージ → Actions が登録（今までどおり）
4. 玄が `POST /jobs/<requestId>/run`（ヘッダ `X-Job-Read-Key`・本文＝表のファイルそのもの）。既定は **dry-run**（入れずに結果だけ）。`?commit=1` のときだけ書く
5. Worker は「鍵の SHA-256 ＝ 登録時の `_rk`」かつ「本文の SHA-256 ＝ args.dh」のときだけ動く。順序は（関門① 中1）：POST・ID の形 → Content-Length 64KB → 鍵の形（48桁16進）→ **ここで初めて D1** → `safeEqual` で鍵のハッシュ → 本文を上限つきで読みハッシュを比べる
   - ＝**書けるのは、オーナーがマージした job.json のハッシュに一致するその表だけ**。鍵が漏れても別の表は入らない
   - 書く（commit）には args.write===true が要る（オーナーがマージで承認した印）。write の無い依頼は dry-run だけ
6. 表の中身は D1・ログ・console に残さない（入れた行そのもの以外）。結果は jobs.result（読み取りの鍵が要る）に件数・理由・会員の下4桁だけ

★新しい HTTP の口（`/jobs/<id>/run`）は1つ増える。体の書き込みの規則（範囲・会員の実在・凍結の後だけ・sheet は書き換えない）は `body.js` の既存の部品（`GUARD_TARGET`・`GUARD_READY`・`readMeasureValues`・`isRealDate`）をそのまま使う。

## なぜ bodyWrite をそのまま通さないか
- `channel` を足すと `body_requests` の CHECK を変える＝LINE の書き込みが毎回使う表の作り直し（止まると体重の記録が全部失敗）。冪等は `body_requests` でなく **「その日に生きている行があれば入れない」1文の条件**で取る（同じ batch・同じ文の中＝並行しても二重にならない）
- `addFat` は「その日の最後の d1 の行」を更新する作り＝取り込みには合わない（同じ日に行があれば飛ばす方針と矛盾）
- 代わりに `body.js` に `bodyImport` を置き、同じ見張り（`GUARD_TARGET`・`GUARD_READY`）と同じ値の検査（`readMeasureValues`＝範囲・丸め・除脂肪の計算）を通す

## 1行ずつの判定（dry-run と commit で同じ関数）
| 判定 | 条件 | 扱い |
|---|---|---|
| ERR BAD_ROW | 形が違う（c が空・d が YYYY-MM-DD の実在日でない・s が self/inbody 以外・w が無い） | 誤り |
| ERR OUT_OF_RANGE | 体重 20〜250・体脂肪率 3〜60 の外（`readMeasureValues`） | 誤り |
| ERR FUTURE | JST の今日より後 | 誤り |
| ERR TOO_OLD | 2015-01-01 より前（打ち間違いの年を止める） | 誤り |
| ERR NO_MEMBER | customers に無い | 誤り |
| ERR MERGED | contract_status＝'統合済み' | 誤り（統合先の ID で起こし直す） |
| ERR FILE_CONFLICT | 表の中で同じ会員・同じ日が違う値で2回 | 誤り（どちらか決めてもらう） |
| SKIP FILE_DUP | 表の中で同じ会員・同じ日・同じ値が2回目 | 飛ばす |
| SKIP DUP | その日に生きている行が既にあり、体重（と体脂肪率を渡したなら体脂肪率）が同じ | 飛ばす（何度流しても1件） |
| SKIP SAME_DAY | その日に生きている行が既にある（sheet・d1・どの入れ方でも）が値が違う | 飛ばす（**既存を勝たせる**。d1 が sheet に勝つ合成のため、sheet の日も飛ばす） |
| OK | それ以外 | 入れる |

- **commit は誤りが1件でもあれば1行も書かない**（422・結果に誤りの一覧）。飛ばすだけなら書く
- ★**commit は D1 の batch 1つ＝全部か無か（I49）**（関門① 高1）。行は1つの JSON の値にまとめ `json_each(?)` で1文の INSERT にする（文の数・束ねる値の数が行数に比例しない）。batch の中身：
  1. 見張り（state）：jobs のこの依頼が `status='running' AND claimed_at=<自分が取った時刻>` のまま（取り直された・片付けで消えた → 巻き戻し）
  2. 見張り（ready）：いちばん新しい verified の凍結が、判定に使った凍結と同じ（無い・変わった → 巻き戻し）
  3. 見張り（target）：表の全会員が customers に在り統合済みでない
  4. 見張り（rev）：入れる行のどれかの日に、生きている行（判定と同じ範囲）が書く瞬間に在る → 巻き戻し（dry-run の後に入った）
  5. INSERT … SELECT … FROM json_each(?)
  6. jobs を done・結果を書く（同じ条件 `claimed_at` つき）
  - 巻き戻ったら jobs を pending に戻し（claimed_at が自分のときだけ）理由を返す。dry-run をやり直せば SAME_DAY として見える
- ★判定の「その日の生きている行」の範囲は読み手と同じ（関門① 中2）：**いちばん新しい verified の凍結の sheet 行（`origin_key LIKE '<freeze>:%'`・`karte.js bodyRows` と同じ式）＋削除されていない d1 の行**。verified の凍結が無いときは取り込まない（BODY_NOT_VERIFIED・読み手が答えない状態＝§0）
- 1依頼 300行まで・本文 64KB まで
- 本文の外側は `{v,salt,rows}` だけ・`v===1`・`salt` は小文字16進32桁以上（玄は crypto の乱数で作る）・`rows` は1〜300件の配列。違えば BAD_FILE（関門① 高2：塩が弱いと公開のハッシュから総当たりで戻せる。塩は実質「秘密のまま送る128bit の乱数」）

### 入れる行
`origin='d1'`・`source_raw='import:self'|'import:inbody'`（合成は 'inbody' を含めば InBody＝出所の色が合う）・`entered_by='import'`・`client_req_id='imp:<requestId>:<表の行番号>'`・体重・体脂肪率・除脂肪（体重と体脂肪率があれば `readMeasureValues` が計算）。

## 取り消し（op bodyImportUndo）
- job.json：`{"op":"bodyImportUndo","requestId":…,"args":{"batch":"<取り込みの requestId>","write":true,"_rk":…}}`。本文なしで `/jobs/<id>/run`
- 対象：`entered_by='import' AND origin='d1' AND deleted_at IS NULL AND substr(client_req_id,1,len)='imp:<batch>:'`（LIKE は `_` が当たるので使わない）
- dry-run は件数だけ。commit で `deleted_at=now, deleted_by='import-undo', rev=rev+1`。2回目は0件（冪等）

## GAS との関係
- この2つの op は **Worker が自分で実行する**。GAS の claim には渡さない（`claim` の SELECT で除く）。GAS は op を知らない＝渡すと失敗で閉じられる
- 実行中に落ちて running のまま10分経てば、claim の巻き戻しで pending に戻る（GAS には渡らない）。戻された後に先の実行が書こうとしても、batch の見張り1（claimed_at が自分のもの）で巻き戻る＝二重の実行が両方書くことは無い（関門① 中4）
- 片付け（24時間で jobs の行を消す）：消えた依頼は NOT_FOUND。commit の途中で消えても見張り1で巻き戻る（関門① 中3）。**dry-run から commit までは登録から24時間以内**（運用の決まり）。鍵は依頼ごとに作り直す

## 結果（jobs.result に JSON 文字列・読み取りの鍵が要る）
```
{ mode:'dry'|'commit', rows:n, ok:n, inserted:n(commit), skipped:{DUP,SAME_DAY,FILE_DUP,RACE}, errors:{…},
  detail:[{i:行番号, m:'*1234', r:'SAME_DAY'}…最大200], members:[{m:'*1234', n}] }
```
氏名・体重の値・日付・フルの会員ID は出さない（関門① 低1：下4桁と日付の組も個人に結びつくため detail から日付を外した）。結果は読み取りの鍵つきで jobs に24時間残る。表そのもの・値は D1・console・エラー文に残さない。

## オーナーの操作
- 一度だけ：`ops/workflows/edge-job.yml`（許可一覧に2つ足した）を `.github/workflows/` へ取り付け（開発者のトークンはワークフローを書けない）＋この PR のマージ（Worker は worker-deploy.yml が自動で流す・migration なし）
- 取り込みのたび：job.json の PR を1回マージ（write:true 入り。dry-run と本番を同じ依頼で行う）

## 検査（worker/test/body-import.test.js）
本物の SQLite（node:sqlite）に schema＋migrations を流し、`worker.fetch` で `/jobs`（登録）→`/jobs/<id>/run` を通す。鍵違い・ハッシュ違い・write なしの commit・誤りがあると0行・dry-run は0行・2回流して1件・同じ日の既存は飛ばす・統合済み・未来日・GAS の claim に渡らない・取り消しは印の行だけ・結果に氏名とフル ID と体重が無い。1行壊して落ちることを確かめる。

## 関門の記録
- 関門① 1周（2026-12-02）：高2（50行ずつの batch は I49 に反する→batch 1つ＋json_each／塩の検査が無い→{v,salt,rows}・塩32桁以上）・中4（/run も鍵の形を D1 の前に／同じ日の範囲を読み手と同じに・verified 必須／片付けで消える→見張り1／10分の巻き戻しで二重実行→claimed_at の見張り）・低1（detail から日付を外す）。全部反映
- 関門② 1周目：高（道具の作業フォルダが相対パスでリポジトリの中に作れる→git の作業ツリーの中なら止める）・高（.github/workflows/edge-job.yml が未取り付け→オーナーの操作に明記・drift 検査が赤で知らせる）・中（本文の上限が Content-Length 頼み→上限つきで読む）・中（dry-run だけの依頼が待機の枠を24時間ふさぐ→write の無い依頼は dry-run で閉じる）・中（4字以下の ID が全部出る→* だけ）。全部反映
- 関門② 再確認：中（dry-run で閉じる更新の失敗を握りつぶして200）→失敗・0件は 500 JOB_CLOSE_FAILED。ほか問題なし
- 実装の違い：取り込みの本体は `body.js` でなく `body-import.js` に置いた（`readMeasureValues`・`isRealDate`・`guardOf` を共有。会員と凍結の見張りは行ごとの GUARD_TARGET でなく json_each の1文）
