# 設計72 — 公式 LINE の webhook（受け口）を Worker へ移す（体重の返信を速くする）

> 2026-11-27・CTO（CEO 玄から受けた）
> **改訂8（2026-11-29・実装で反映）**：オーナー指示「絶対オーナー以外に反映されないように」で、①Worker が処理するのは名簿×`LINE_BODY_WORKER_ONLY`（SHA-256("tokowaka-line-body-only-v1:"+customer_id)）の1人だけ ②それ以外の要求は本文のバイト列そのまま応答の前に GAS へ転送し GAS の結果で 200／500（今の直結と同じ意味・LINE の再送に任せる）③これにより outbox は不要になり外した（follow・vac=off も同期の転送）④警報の宛先は ONLY の1人だけ。§21。
> **改訂7**（関門① 第7周で通過・§20）。改訂0 からの大きな変更：200 を返す前に受付を D1 に確定／follow と vac=off だけは送信権つきの outbox で確実に届ける・それ以外の取りこぼしは「検知と警報」（返信トークンが短命で取り返せない＝今の GAS と同じ）と明記／5分ごとの見回り（Cron）／オーナーへの警報 push と開通の知らせ／保全部隊の口（/line/status）はやめた。
> 関連：決定0060（2026-09-25・webhook を GAS の外へ）／設計28（体の記録を D1 へ・I51）／設計37 改訂5（空き枠のお知らせの postback）
> 過去の試作 `30_projects/personal-training/meal-ai/webhook-worker/`（正本がシートだった頃。KV・GAS への押し戻し前提）は**使わない**。文面の移植（pure.js）も古い（D1 経路の文面と違う）。今の `gas/MealAi.js` から移植し直す。

---

## 0. 目的と実測

**目的（1行）：テスターの体重・体脂肪率の LINE 返信を、GAS の起動待ちを経ずに返す。**

| 実測（CEO 確認済み・maPerfReport） | |
|---|---|
| 1回のやり取り（LINE が受けてから返信まで） | 4.4〜5.2秒 |
| うち GAS の起動待ち（`起動まで` の中央値） | 2.9秒 |
| うち保存の往復（GAS → Worker `/body/write`・`/body/series`） | 1.9秒 |

- 起動待ちは GAS にいる限り縮まない（決定0060 §1）。保存の往復は、Worker が D1 を直接読み書きすれば Worker の内側の往復になる。
- **見込み（未実測）**：起動まで 0.1〜0.3秒＋コード内 0.3〜0.6秒＝**1秒前後**。断定は切り替え後の実測（§8）で。

## 1. 比べた手段

| 手段 | 起動待ち2.9秒 | 保存1.9秒 | 変える面積 | オーナー操作 | 戻せるか |
|---|---|---|---|---|---|
| **A. webhook を Worker へ。体重だけ Worker が処理、他は GAS へ転送（採用）** | 消える | Worker 内の往復に | Worker の新しい入口1つ＋見回り＋GAS の小さな追加（テスター名簿の同期） | 鍵の登録・ワークフローの取り付け・URL の切り替え | URL を GAS へ戻すだけ（1分） |
| B. GAS の中を速くする | 縮まない | 一部 | GAS だけ | GAS 反映1回 | 可 |
| C. 先に「受け付けました」を返し、後で push | 体感だけ | 変わらない | GAS | GAS 反映 | 可。push は月の通数を食う・会員に2通届く |
| D. webhook を全部 Worker で処理（follow・空き枠の postback も） | 消える | 消える | follow の名簿の行・停止の記録はシートにある＝Worker からシートを書く経路が要る | 多い | 可 |

A が最小。B・C は目的（実態を速くする・決定0060「誤魔化さない」）を満たさない。D は今回の目的に要らない面積。

## 2. 全体の形

```
LINE ──(署名つき POST)──> Worker /line/webhook
   ① 署名を確かめる（合わなければ 401・D1 に触れない）
   ② テスターの解決（D1 を1回読む）→ イベントごとに「Worker が処理」か「GAS へ転送」かを決める（§4）
   ③ ★受付の記録を1つの batch で D1 に確定（line_wh_seen：全イベント／line_wh_outbox：follow・vac の転送待ち）
        確定できたら 200。確定できなければ（D1 が使えない）その要求は GAS へ同期で転送し、GAS の結果で 200／500（今と同じ動き）
   ④ ctx.waitUntil（応答後30秒）：
        ・Worker の担当 → D1 を直接読み書き・LINE reply API → 受付の記録を「済」へ
        ・転送の担当 → 束ね直して GAS の既存 URL（whToken つき）へ → 「済」か outbox に残す
   ⑤ 5分ごとの見回り（Cron）：outbox の再送・止まった受付の回収と数え・古い行の掃除・失敗があればオーナーの LINE へ1通（間引き）
```

- **GAS の `handleLineWebhook` と meal-ai の処理は消さない・変えない**（決定0060 §5）。戻すときは LINE の URL を GAS へ戻すだけ。
- 同じイベントを Worker と GAS の両方で処理しない（返信トークンは1回しか使えない）。Worker が担当したイベントは転送の束に入れない。

## 3. 入口（`POST /line/webhook`）

1. `POST` 以外は 405。本文は 1 MB まで（`Content-Length` と実バイトの両方・超えたら 413）。
2. **鍵 `LINE_CHANNEL_SECRET` が無ければ 503**（署名を確かめられないものを処理も転送もしない）。
3. `X-Line-Signature` を **生のバイト列**の HMAC-SHA256（base64）と定数時間で比べる。欠落・不一致は 401。
   - ★**署名が通るまで D1 に一切触れない**（数えもしない）。誰でも叩ける住所なので、未認証の要求で D1 の書き込み（予約と共有）を食わせない。不一致は `console.warn('line_wh sig_bad')` の固定文だけ。
4. JSON にならなければ 400。`events` が配列でなければ 400。**空の `events`（LINE Developers の「検証」ボタン）は 200**（D1 に触れない）。
5. 解決：`message`（text）と `postback` の `source.userId` をまとめて1回の SELECT で解決（§5）。
6. **受付の記録（応答の前・1つの batch）**：
   - イベントごとに受付番号 `nonce`（`crypto.randomUUID()`）を作る。`line_wh_seen.nonce` は **UNIQUE**。
   - 全イベント：`INSERT INTO line_wh_seen(event_id, nonce, route, state, at) VALUES(?, ?, ?, 'open', ?) ON CONFLICT DO NOTHING RETURNING event_id`（衝突の対象を書かない＝event_id と nonce の**どちらの UNIQUE の衝突も**例外にせず0行で返す。route＝`worker`／`fwd`／`outbox`＝follow・vac=off）。nonce が既存の行と偶然一致した新しいイベントは重複と同じに扱われ失われるが、randomUUID（122ビット）では現実に起きない＝検査では「衝突させても例外・GAS への転送・副作用が0回」を固定する。**イベント i の文を batch の i 番目に置き**、`results[i]` が1行返したら新しい・0行なら重複（`dup`・何もしない）。
   - follow・`vac=off`：同じ batch の後ろに `INSERT INTO line_wh_outbox(…) SELECT … WHERE EXISTS (SELECT 1 FROM line_wh_seen WHERE event_id = ? AND nonce = ?) ON CONFLICT(event_id) DO NOTHING`＝**seen をこのイベントの nonce で新しく入れたときだけ** outbox に入る（nonce は UNIQUE＝既存の行と一致しない・同じ batch＝全部か無か）。欄は §7-3 の最小（replyToken を除く）。
   - batch が例外 → **D1 が使えない**：Worker は何も処理せず、元の本文をそのまま GAS へ**同期で**転送し（**10秒まで**・GAS の今の所要は3〜5秒）、GAS が success:true なら 200、それ以外・打ち切りは 500（LINE の再送がオンなら再送される・オフなら今の GAS が落ちたときと同じ）。`console.error('line_wh d1_down')` の固定文だけ。LINE 側の待ち時間の上限は**未確認**（§18）。
7. 200 を返す。以降は `ctx.waitUntil`（応答後30秒）。
   - 先に 200 を返す以上、LINE からの再送には頼らない。
   - ★**取り返せるもの／取り返せないもの**（I-LW2）：follow と `vac=off` は outbox に残るので、waitUntil が落ちても見回りが届ける＝**確実**。Worker の担当（体重）と、それ以外の転送（message・`ma=`・`vac=test` 等）は返信トークンが短命で後から送っても返信できないため、本文を置かず、取りこぼしは**見回りが検知して数え、警報を出すだけ**（今の GAS が途中で落ちたときに失われるのと同じ）。本人には返信が来ない＝送り直してもらう。
   - `webhookEventId` が無いイベント（LINE の仕様では必ず付く）は Worker では処理せず転送（受付の記録に入れられない＝`no_event_id` を数える）。

## 4. 振り分け表（★この表を検査で全セル固定する）

| イベント | 条件 | 行き先 |
|---|---|---|
| `message`（text） | スイッチ on・アクセストークンあり・テスター（§5）・かつ「`MA_TRIGGER` に一致」か「直接入力の待ち（§6-3）がある」か「`maParseWeight_` が数値を返す」 | **Worker** |
| `message`（text） | 上に当たらない（テスター外・ただの会話・解決できない） | GAS |
| `message`（text 以外） | — | GAS |
| `postback` | スイッチ on・アクセストークンあり・テスター・`data` が `ma=` で始まる（GAS の前方一致 904〜905 と同じ。未知の `ma` は GAS の `_maHandlePostbackInner` が false を返すが、呼び出し元 1225〜1227 は戻り値を使わず後続へ流さない＝利用者からは「返信なし・そこで終わり」。Worker はそれを吸収して返信なし） | **Worker** |
| `postback` | `vac=off`／`vac=test`（完全一致）・それ以外の postback | GAS（今の `_lbVacIsPostbackSafe` → `_lbVacPostback`／`_maHandlePostback` の順のまま） |
| `follow` | — | GAS（`_lbUpsertFollower`） |
| `unfollow` ほか | — | GAS（今は何もしない） |
| どれでも | スイッチが on でない・`LINE_CHANNEL_ACCESS_TOKEN` が無い・解決の SELECT が例外 | GAS |

- GAS の分岐順（follow → message → vac → その他 postback：`LineBooking.js` 1213〜1228）と一致（関門① 第1周で確認）。
- GAS の message の処理は meal-ai だけ。テスター外の message は GAS へ送っても何も起きないが、それでも送る（「Worker は自分の担当だけを取り、残りは今の GAS の判断に任せる」を1つの規則にするため）。
- ★Worker が判定できずに GAS へ回すイベントには、**テスターの体重のイベントも含まれる**（鍵なし・D1 の読み取り失敗・会員の解決ができない人）。GAS はそれを処理する（`MealAi.js` 338・900）。だから転送の失敗は message も含めて数える（§7）。

## 5. テスターと会員の解決

### 5-1. 会員：D1 の `customers.line_user_id`（既にある）
- GAS の押し出しは **照合済み（verified）の行の LINE ID だけ**を送る（`PushToEdge.js` 233〜240行）。Worker の `resolveRole` もこれで会員と決めている。
- GAS の `maLookupCustomer_` は verified が無ければ pending の行にも落ちる（`getCustomerByLine` 766〜780行）。**Worker で解決できない人は GAS へ転送**するので、その人には今の GAS の動きがそのまま残る。

### 5-2. テスター：新しい表 `line_body_testers(customer_id)`（GAS が丸ごと入れ替えて送る）
- いまの正本は GAS の Script Property `MEAL_TESTERS`（LINE ID のカンマ区切り・`maIsTester_`）。**LINE ID を Worker へ写さない**。GAS が customer_line_map の verified の行で **customer_id に解決してから**送る。
- Worker の判定：`SELECT c.line_user_id, c.customer_id FROM customers c JOIN line_body_testers t ON t.customer_id = c.customer_id WHERE c.line_user_id IN (…)`。
- 送る口：`POST /line/testers`（`X-Ingest-Secret`・GAS からだけ・CORS なし）本文 `{ customerIds: [...], gasBuild }` か `{ clear: true }`。**1つの batch で全部消して入れ直す**。形（`CUSTOMER_ID_RE`）・件数（50件まで）を確かめ、外れたら 400 で**何も変えない**。
  - 空の配列・clear は受ける（＝Worker は誰も処理しない＝全部 GAS へ＝安全側）。倒れたまま隠れないよう、状態の口に `tester_n` を出し、GAS の日次点検が「GAS のテスター（解決できた数）≠ Worker の `tester_n`」を鳴らす（§7-5）。
- GAS が送る時（**トリガーを足さない**・I-SQ6 と同じ方針）：`maSyncTestersFromNames`／`maAddTesterByName`／`maRemoveTesterByName` の最後（プロパティを書いた後）と、`dailyHealthCheck` の中で1回。作業依頼 `quotaBuild {body:'testers'}` でも走らせられる。**緊急停止**：`quotaBuild {body:'testersClear'}`（GAS の `maClearEdgeTesters()`）＝ Worker の表を空にする（結果は件数だけ）。
- 送れなかったとき：Worker の表は**前のまま**（入れ替えは全部か無か）。外したテスターは最長1日（次の日次点検）処理され続ける＝日次点検の不一致で出る。急ぐときは緊急停止か §14 の戻し方。
- ★**この GAS の追加が入るまで、Worker は誰も処理しない**（表が空）。だから Worker と URL の切り替え（段A）は GAS の反映を待たずに出せ、その間は転送だけ＝今と同じ動き（§14）。

★却下した案：テスターの customer_id を `wrangler.toml` に書く（公開リポジトリ）／Worker の Secret に入れる（オーナーが ID を調べて手で入れる＝運び役）／「LINE で記録したことがある人」を D1 から推定する（外したテスターを外せない・LIFF の書き込みと区別できない）。

## 6. 体重の処理（GAS の流れを写す）

### 6-1. 共通
- **書き込みは `/body/write` と同じ関数を呼ぶ**。`handleBodyWrite` から本体を `bodyWrite(env, b)` に切り出し、HTTP の入口（合言葉・本文の読み取り）と webhook が同じ本体を通る。`channel:'line'`・`clientReqId` は GAS と同じ（`webhookEventId + ':w'`／`':f'`、無ければ `'w:'+cid+':'+today+':'+kg`）。＝二重送信の弾き（`body_requests`）・凍結の後だけ（I51）・見張り（I49）がそのまま効く。
- 「今の答え」は `/body/series` の live と同じ関数（`handleBodySeries` から `bodyLive(env, cid, days)` を切り出す）。
- 今日の日付は JST（`maToday_` と同じ `yyyy-MM-dd`）。

### 6-2. 流れ（GAS の該当行）と Worker の対応
| 場面 | GAS（MealAi.js） | Worker |
|---|---|---|
| 「体重」等 | 入力カード（前回値は `maLastValue_`＝`maSnapGet_`）342〜362 | 入力カード（前回値は §6-4） |
| 直接入力の待ち f | `maParsePercent_` → `maLogFat_` 368〜378 | 同じ |
| 直接入力の待ち w | `maParseWeight_` → `maLogWeight_` → 文＋体脂肪率の確認 379〜390 | 同じ |
| 数値だけ | `maParseWeight_` → `maLogWeight_` → 文 393〜403 | 同じ |
| タップ w | 二度押し `maOnce_('w'+today+kg, 90秒)` → 保存 → 文＋確認・失敗で印を外す 914〜925 | 同じ |
| タップ askfat | `maOnce_('askfat'+today, 20秒)` → 入力カード（前回の体脂肪率）926〜933 | 同じ（前回値は §6-4） |
| タップ f | `maOnce_('f'+today+pct)` → `maLogFat_`・失敗で印を外す 934〜941 | 同じ |
| タップ done／manual | 定型文／待ちを付ける 942〜950 | 同じ |
| 例外 | message：「記録できませんでした。少し時間をおいて、もう一度お送りください。」／postback：「記録できませんでした。もう一度お試しください。」 | 同じ文 |
| 体脂肪率で体重が無い | `NEED_WEIGHT_FIRST` →「先に体重を記録してください。」 | 同じ |
| タップの値が壊れている（`v` 欠落・NaN・範囲外・`%` の壊れた符号） | `parseFloat` → `NaN` のまま二度押しの鍵と保存へ → `/body/write` が BAD_VALUE → 例外の文（912・935行）。`decodeURIComponent` の失敗も例外の文 | 同じ（同じ `bodyWrite` を通す）。W4 で比べる |

### 6-3. 二度押しと直接入力の待ち（GAS は CacheService・Worker は D1）
- 表 `line_body_state(k PRIMARY KEY, v, expires_at)`。鍵は **customer_id で作る**（LINE ID を置かない）：`once:<cid>:<HMAC-SHA-256(鍵 K, GAS と同じ key＝'w'+日付+値 等) の先頭32桁>`／`await:<cid>`（v は `w`／`f`）。★測った値（体重・体脂肪率）を鍵に置かない。単純な SHA-256 は候補が狭く総当たりで戻せるので、**HMAC** にする。鍵 K は新しい Secret を足さず、既存の `LINE_CHANNEL_SECRET` から HKDF-SHA256（salt＝空・info＝`line-body-once-v1`・出力32バイト）で作る（オーナーの操作を増やさない）。鍵の末尾は HMAC-SHA256 の出力を小文字の16進にした先頭32文字。Secret は登録後に誰も読めない（Worker だけが使う）＝D1 だけからは戻せない。
- チャネルシークレットを作り直すと K が変わり、作り直しの前後90秒の二度押しは見逃しうる（同じ値が同じ日に2行入る＝返信は「本日2回目です」になる。記録は全部か無かのまま）。避けるため、作り直しは §10 の手順で行う。
- 二度押し：`INSERT … ON CONFLICT(k) DO UPDATE SET v=excluded.v, expires_at=excluded.expires_at WHERE line_body_state.expires_at <= ?`。`changes === 1` のときだけ処理。保存に失敗したら `DELETE`（`maOnceRelease_` と同じ）。
- 待ち：300秒（`maSetAwait_` と同じ）。読んだら消す（`maClearAwait_`）。

### 6-4. ★GAS と違うところ（全部）
| | GAS | Worker | 誰に見えるか |
|---|---|---|---|
| **表示**：入力カードの「前回」 | `maSnapGet_`＝シート `body_log` の写し。D1 へ切り替えた後は `body_log` に書かれず、`maLogWeight_` の d1 の経路は写しを更新しない（`MealAi.js` 546〜558・492〜545）＝**切り替え時点のまま古い** | D1 の今の答え（`bodyLive`）：体重＝いちばん新しい日の `w`（今日を含む＝`lastW` と同じく日付で除かない）／体脂肪率＝いちばん新しい日の `pbf` | テスターだけ |
| 体脂肪率の `known`（その日の体重） | D1 の今日の行 → 無ければシートの写し（966行付近） | D1 の今日の行だけ | 切り替え後はシートに今日の行が無い＝同じ答え |
| 二度押しの判定 | get→put（同時の2回目が通りうる・809行） | 1文の条件つき UPSERT（同時の2回目も落ちる） | 同時押しのときだけ・より厳しい側 |
| 待ちの鍵 | LINE ID（445行） | customer_id | 同じ人には同じ（1つの LINE ID は1人の verified 会員だけ＝`_edgeVerifiedLineByRow`） |
| 切り替えの瞬間 | 待ちは CacheService（5分） | 引き継がない | 段B の直後5分以内に「直接入力」を押していたテスターの次の数値は、体重として読まれうる（20〜250 の数）。一度きり |

- 文面・形・グリッドの中心の決め方は GAS と同じ。**表示の違いは前回値の出所だけ**。突き合わせ検査（§13 W4）では GAS 側の `maSnapGet_` を D1 の答えを返す身代わりにして比べ、出所の違いは W4b、二度押し・待ちの違いは W4c で固定する。

### 6-5. 文面と Flex（一字一句同じ）
- 移植するもの：`maParseWeight_`・`maParsePercent_`・`MA_TRIGGER`・`MA_C`・`maNumberGrid_`・`maInputBubble_`・`maAskFatBubble_`・`maBuildWeightReply_`・`maWeightReplyFromLive_`・`maAvg_`・`maLogFat_`（d1 の経路の文の組み立て）・定型文。置き場所は `worker/src/lib/line-body.js`（純関数・通信なし）。
- 返信は reply API に `messages` を1回で送る（GAS の `maReply_`／`_lbReply` と同じ形）。

### 6-6. 返信と書き込みの失敗
- 返信（reply API）が 5xx・通信の失敗なら、同じ token で1回だけ送り直す（400 は token の失効＝送り直さない）。それでも失敗したら `reply_fail`（記録は済んでいる＝GAS も同じ。GAS はログだけ）。見回りが当日の警報に乗せる（§7-5）。
- 書き込みの失敗（`bodyWrite` が ok でない）は GAS と同じく失敗の文を返し、`write_fail`。`REQ_REUSED`（同じ鍵で中身が違う）も失敗として扱う。I-LW3 で同じイベントは片方しか処理しないので、GAS と Worker が同じ `clientReqId` を使うことは起きない（W4d で「起きたら失敗の文で止まり成功と言わない」を固定）。
- 終わったら `line_wh_seen.state` を `done`／`failed`（理由の鍵）へ。

## 7. 転送（GAS へ）と、失敗を誰が気づくか

### 7-1. 転送のしかた
- 宛先：Worker の Secret `GAS_WEBHOOK_URL`（いま LINE Developers に入っている `…/exec?type=webhook&whToken=…` をそのまま）。形（`https://script.google.com/macros/s/` で始まり `/exec?` と `type=webhook` と `whToken=` を含む）を確かめ、外れたら設定なしと同じ。**値はログ・応答・D1 に出さない**。
- 本文：`{ destination, events: [Worker が担当しないイベント（元の形のまま・replyToken つき）] }`（元の順のまま）。
- `fetch`（POST・`redirect:'follow'`）・**1回12秒**で打ち切り。Apps Script の Web アプリは POST に 302 を返し、転送先を GET で読むと `doPost` の応答が出る（今の LINE → GAS も同じ形で動いている）。**段A の切り替え直後に、実イベント1件で `fwd_ok` が増えることを確かめる**（§14）。
- 成功＝HTTP 200 かつ JSON の `success === true`。GAS は whToken 不一致でも HTTP 200 で `{success:false, code:'UNAUTHORIZED'}` を返す（1202〜1205行）ので、**本文まで見る**。
- 1回目が**打ち切り以外**で失敗し、ここまでの経過が12秒未満なら、2秒あけて1回だけ送り直す（12秒で打ち切り）。最悪でも 12＋2＋12＝26秒＝waitUntil の30秒の内側。打ち切り（GAS は処理したかもしれない）は送り直さない（二重の返信・記録を避ける）。

### 7-2. 数え方（`line_wh_stat`・日×鍵の数だけ・**1回の要求の数を足し合わせて1つの batch**で書く）
| 鍵 | 意味 |
|---|---|
| `recv`・`dup`・`no_event_id` | 母数・重複・ID なし |
| `fwd_ok` | 届いて success:true |
| `fwd_http` | HTTP が 200 以外・JSON でない（GAS のエラー画面） |
| `fwd_gas_false` | success:false（`UNAUTHORIZED`＝whToken が古い・`SERVER_ERROR`） |
| `fwd_timeout` | 12秒で打ち切り（GAS は処理したかもしれない） |
| `fwd_unconfigured` | `GAS_WEBHOOK_URL` が無い・形が違う |
| `fwd_retry_ok`／`fwd_gave_up` | 見回りの再送で届いた／諦めた |
| `fwd_lost_msg` | message・`ma=` 等（再送しない種類）の転送が届かなかった |
| `handled_msg`・`handled_tap`・`reply_fail`・`write_fail`・`worker_lost` | Worker の担当の結果（`worker_lost`＝見回りが見つけた「open のまま2分」） |
| `alert_sent`・`alert_fail` | オーナーへの警報 |

### 7-3. 再送（follow と vac の postback）と、再送しない種類
- 失われると困るのは `follow`（名簿の pending 行）と `vac=off`（停止の記録＝止めたのに届き続ける）。どちらも GAS 側が冪等（`_lbUpsertFollower` は既存の行があれば何もしない／`_lbVacPostback` は既にあれば足さない）。
- この2種類（`vac=test` は除く＝見本の返信だけで、返信トークンの無い再送に意味が無い）は**受付の記録の時点で** `line_wh_outbox(event_id PK, kind, ev_json, attempts, next_at, lease_until, created_at)` に入れる（応答の前）。
- ★**送信権**：即時の転送も見回りも、同じ関数 `claimOutbox(id)` を通す＝`UPDATE line_wh_outbox SET lease_until = now+40秒, attempts = attempts + 1 WHERE event_id = ? AND (lease_until IS NULL OR lease_until < now) RETURNING event_id`。1行返ったときだけ送る。届いたら `DELETE … WHERE event_id = ?`、届かなければ `next_at` を進めて `lease_until` を戻す。★**route＝`outbox` のイベントの受付の状態は outbox の持ち主が動かす**：即時の転送も見回りも claim を取った側が、届いたら outbox の行を消すのと同じ batch で seen を `done`、諦めたら `failed` にする。claim を取れなかった側は seen に触れない（`open` のまま＝見回りの lost の数えから route＝outbox は除く）。即時の転送は claim を**送信権としてだけ**使い、束には**受けたときの元のイベント（replyToken つき）**を入れる（claim できなければ束から外す＝見回りが送っている）。outbox の最小の形（replyToken なし）を使うのは見回りの再送だけ。＝初回の `vac=off` は今どおり GAS が「受け取らない設定にしました」等を返信できる（`Nudge.js` 2254〜2270）。入れる欄は `type`・`source.userId`・`postback.data`・`timestamp`・`webhookEventId` だけ（**replyToken は入れない**＝期限切れの返信を試みない。GAS の `_lbReply` は token 無しで何もしない）。転送が届いたら消す。
- 届かなかったら（`fwd_unconfigured` を含む全部の `fwd_*`・打ち切りも＝この2種類は GAS が冪等なので二度届いてよい）行が残り、見回りが送り直す：間隔 5・10・20・40・80分、6回で諦めて消し `fwd_gave_up`。鍵の入れ忘れ（`fwd_unconfigured`）のときは、**24時間は諦めずに残す**（鍵を入れれば次の見回りで届く）。
- message・`ma=`・`vac=test` などは返信トークンが短命なので、7-1 の1回の送り直しまでで諦め `fwd_lost_msg`（**本文を D1 に置かない**）。テスターの体重がこれで落ちたら、本人には返信が来ない＝送り直してもらう（GAS が落ちたときの今の動きと同じ）。当日の警報に乗る。

### 7-4. 見回り（Cron・5分ごと・`scheduled`）
- `wrangler.toml` に `[triggers] crons = ["*/5 * * * *"]` を足し、`index.js` に `scheduled` を足す（今は無い）。
- 1回でやること（それぞれ上限つき）：
  1. outbox の期限の来た行を5件まで送り直す
  2. 止まった受付を数える：`UPDATE line_wh_seen SET state = 'lost' WHERE route IN ('worker', 'fwd') AND state IN ('open', 'processing') AND at < now − 2分 RETURNING route`（route＝worker → `worker_lost`／fwd → `fwd_lost_msg`。route＝outbox は outbox の持ち主が done／failed にする＝ここでは数えない）。waitUntil は応答後30秒で必ず終わる＝2分を過ぎて生きている処理は無い。
     - 状態の移り方：`open` → `processing` → `done`／`failed`。★**処理の開始は実行権の取得**：`UPDATE line_wh_seen SET state = 'processing' WHERE event_id = ? AND nonce = ? AND state = 'open' RETURNING route`。**1行返ったイベントだけ**書き込み・返信・転送へ進む（見回りが先に lost にしたイベントは副作用0回）。完了の更新は `WHERE event_id = ? AND nonce = ? AND state = 'processing'`。0行なら `late_done` を数えて上書きしない。
  3. 掃除（1回につき各100行まで）：`line_wh_seen` 3日・`line_body_state` の期限切れ・`line_wh_stat`／`line_perf_log` 30日
  4. 心拍：`line_wh_stat` の `cron_last_at`（状態の口と GAS の日次点検が見る）
  5. **警報**（§7-5）

### 7-5. 誰が気づくか
| 何が止まる | 気づく人・仕組み |
|---|---|
| Worker の処理（体重） | テスター本人（返信が来ない）＋見回りの警報（当日の `reply_fail`・`write_fail`・`worker_lost`・`fwd_lost_msg` が 1 以上） |
| 転送（follow・vac） | 見回りの警報（`fwd_gave_up` ≥1・outbox の最古が30分超・`fwd_unconfigured` ≥1） |
| 見回り自体 | **GAS の日次点検**（新しい点検 `line_webhook`・段B から）：`cron_last_at` が30分超・前日の失敗の鍵が1以上・`tester_n` が GAS の解決できたテスター数と違う・`recv` が一度でもあったのに最後の受信が48時間超 → 点検の結果（メールと保全部隊の要約） |

- **警報＝オーナーの LINE へ push**。宛先は D1 の `trainers` の `role='owner'`・`active=1`・`line_user_id` が空でない行（GAS が押し出している）の**全員**（重複を除き3人まで・1回の push に複数の宛先は multicast を使わず1人ずつ）。0人なら送らず `alert_fail`。
  - 種類は固定の2つ：`fwd`（転送の失敗・滞留・URL なし）／`worker`（返信・記録・止まった処理）。文は固定の数だけ：「【予約システム】LINE の受け口で失敗があります（転送 n件・返信 n件・記録 n件）。CEO に伝えてください。」（数はその時点の当日の値）
  - ★**送信権と送信済みを分ける**：表 `line_wh_alert(kind PK, lease_until, last_sent_at, day, n_day)`。
    - 送信権：`INSERT INTO line_wh_alert(kind, lease_until, last_sent_at, day, n_day) VALUES(?, now+60秒, NULL, 今日, 0) ON CONFLICT(kind) DO UPDATE SET lease_until = excluded.lease_until, n_day = CASE WHEN line_wh_alert.day <> excluded.day THEN 0 ELSE line_wh_alert.n_day END, day = excluded.day WHERE (line_wh_alert.lease_until IS NULL OR line_wh_alert.lease_until < now) AND (line_wh_alert.last_sent_at IS NULL OR line_wh_alert.last_sent_at < now − 6時間) AND (line_wh_alert.day <> excluded.day OR line_wh_alert.n_day < 4) RETURNING kind`。1行返ったときだけ送る（初回は INSERT で返る・同時の見回りでも1通）。
    - 送れた：`SET last_sent_at = now, n_day = n_day + 1, lease_until = NULL`。送れなかった：`SET lease_until = NULL` だけ（間引きを消費しない）＝次の見回りで同じ種類を、その時点の数で送り直す。`alert_fail` を数える。
  - **開通の知らせ（一度だけ）**：kind `hello1`／`hello2` を同じ表・同じ送信権で、条件を「`last_sent_at IS NULL`」だけにする（届いたら二度と送らない・失敗なら次の見回りで送り直す）。①鍵が入って最初の見回りで「【予約システム】LINE の受け口の準備ができました（警報の試験）。」②`recv` が初めて1以上になった後の見回りで「【予約システム】LINE の受け口が動き始めました（受信 n・転送成功 n・失敗 n）。」
  - それでも届かない＝鍵かオーナーの LINE の問題。段A では開通の知らせが来ないことで分かる（§14）。段B からは GAS の日次点検が `alert_fail` を拾う。
  - GAS が止まっていても鳴る。オーナー宛の運用の知らせで、会員には送らない。
- 状態の口：`/quota/status?linewh=1`（GAS の合言葉・既存の窓口に寄せる＝`?squad=1`・`?karteai=1` と同じ形）。返すのは直近3日の鍵ごとの数・`tester_n`・スイッチ・鍵の有無（真偽値）・最後の受信と見回りの時刻（分単位）・outbox の件数と最古の分数・計測の中央値（§8）・版の印。
- 保全部隊の鍵で読む口は**作らない**（I-SQ1／I-SQ2 の改訂が要るため。段B からは GAS の日次点検 → 保全部隊の要約に乗る）。

## 8. 速度の計測（移行前後を同じ形で比べる）

- GAS と同じ印を同じ名前で：タグ `メッセージ`／`タップ`、`起動まで:<ms>`（＝Worker が要求を受けた時刻 − `event.timestamp`）、`会員照合`・`前回値`・`保存`・`返信`、`[コード内 合計:<ms>]`。
- 置き場所：`line_perf_log(id, at, tag, start_ms, marks, total_ms, reply_ok, build)`。marks は上の印の文字列だけ（ID・値を入れない）。転送は `転送` のタグで GAS が応答するまでの時間を残す。
- 比べ方：状態の口が直近30件の中央値（起動まで・コード内・合計）を返す。GAS 側は今の `maPerfReport`（直近30件）。**切り替え前に GAS の30件を1回記録**し、段B の後の Worker の30件と並べる。
- 注：Worker の `Date.now()` は入出力の後でしか進まない（Cloudflare の仕様）。印は D1・fetch の後に打つので区間は測れる。

## 9. 表（migration `0043_line_webhook.sql`・CREATE IF NOT EXISTS だけ）

| 表 | 主キー | 書く | 読む | 消える | 個人情報 |
|---|---|---|---|---|---|
| `line_wh_seen` | event_id（nonce UNIQUE） | 入口（受付）・処理・outbox の持ち主・見回り | 入口・見回り | 3日 | 仮名の識別子（webhookEventId）・受付番号・経路・状態・時刻。customer_id・LINE ID は無い |
| `line_wh_alert` | kind | 見回り | 見回り | 消さない（種類の数＝4行） | なし |
| `line_wh_outbox` | event_id | 入口（follow・vac だけ） | 転送・見回り | 届いたら／6回／24時間 | ★LINE ID と postback の data（通常は数秒・最長24時間） |
| `line_body_testers` | customer_id | `/line/testers`（入れ替え） | 解決 | 入れ替え | customer_id（既に D1 にある識別子） |
| `line_body_state` | k | 体重の処理 | 同 | 期限（最長300秒） | customer_id と、日付・値の HMAC（D1 だけからは戻せない） |
| `line_wh_stat` | (day, key) | 入口・転送・処理・見回り | 状態の口・見回り | 30日 | なし |
| `line_perf_log` | id | 処理・転送 | 状態の口 | 30日 | なし |

### 9-1. D1 の書き込みの量（見積もり）
- 1イベントあたり：受付1＋状態の更新1＋数え1（要求単位にまとめる）＋計測1。体重ならさらに body_requests・body_measurements・二度押しの行で約3。follow・vac は outbox の入れる・消すで2。＝**およそ4〜7行／イベント**。
- 見回り：1回あたり心拍1＋掃除（消した行数）。route＝outbox の受付は outbox の行と同じ batch で done にする。1日288回＝約300行＋掃除。
- 公式 LINE のイベント数は**未実測**（GAS の実行数からの推定も未確認）。1日300イベントとしても約2,000〜2,500行＝D1 の1日10万行の3%以下。**段A の翌日に `recv` と書き込み量を実測し、10万行の10%を超えるなら直す**。状態の口に推定の書き込み行数を出す。

### 9-2. 番号
- main は 0040 まで、設計46 S2（`claude/plan46-s2`）が 0041・0042 を使う。**0043**。**S2 が main に入った後にこのブランチを main に載せ直し、適用済みの一覧を確かめてから PR**（`schema.sql`・`expected-builds.json`・`index.js` の `WORKER_BUILD`・`wrangler.toml`・`model-doc.test.js`・`PushToEdge.js` が S2 と同じ所を触る）。

## 10. 鍵・設定・スイッチ

| 名前 | 種類 | 中身 | 無いとき |
|---|---|---|---|
| `LINE_CHANNEL_SECRET` | Worker Secret | 署名の検証 | 503・何もしない |
| `LINE_CHANNEL_ACCESS_TOKEN` | Worker Secret | reply API・オーナーへの警報の push（GAS の `LINE_MESSAGING_TOKEN` と同じ値） | Worker は処理せず全部転送・警報は `alert_fail` |
| `GAS_WEBHOOK_URL` | Worker Secret | 転送先（whToken を含む＝秘密） | `fwd_unconfigured`（数える・follow/vac は outbox に24時間残す・警報） |
| `LINE_BODY_WORKER` | `wrangler.toml [vars]` | 厳密に `"on"` のときだけ体重を処理。**未設定は off＝全部転送** | 全部転送 |
| `[triggers] crons` | `wrangler.toml` | 5分ごとの見回り | — |

- 鍵の登録は既存の `worker-secret-anthropic.yml` と同じ形のワークフロー `worker-secret-line.yml` を `ops/workflows/` に置く。**取り付け（`.github/workflows/` への写し）はオーナー**（`ops/workflows/README.md` の決まり）。環境 `production-edge` の Secrets から標準入力で `wrangler secret put`。値はログに出さない。`put`／`delete`。
- アクセストークンを作り直したら GAS と Worker の両方を入れ替える（決定0060 §4 で受け入れ済みの事実）。
- ★チャネルシークレットを作り直すときの順（**必ずこの順**）：①LINE Developers の Webhook URL を GAS の URL（§15-1 の控え）に戻し、「検証」が成功することを見る（この間 LINE は GAS へ直接届く＝止まらない）②2分待つ（二度押しの印の寿命90秒を過ぎる）③チャネルシークレットを作り直す→ GitHub の Secret を入れ替え→ワークフロー put ④Webhook URL を Worker に戻し「検証」が成功することを見る（失敗なら①の URL のまま CEO に伝える）。Worker が古いシークレットのまま LINE が Worker を向く時間を作らない。

## 11. 不変条件（MODEL.md §3 に足す）

| | 不変条件 | 守る検査（実装で作る） |
|---|---|---|
| I-LW1 | 署名が通るまで処理も転送もせず、**D1 に触れない**。鍵が無ければ 503。空の events も D1 に触れない | `line-webhook.test.js` W1 |
| I-LW2 | **200 を返すのは受付の記録が D1 に確定した後だけ**。同じ `webhookEventId` は1回だけ処理。D1 が使えなければ Worker は処理せず同期で転送（10秒）し、GAS の結果で応答。**確実に届けるのは follow と vac=off だけ**（outbox・送信権つき）。それ以外の取りこぼしは検知して数え警報する（取り返さない） | W2・W2b・W2c |
| I-LW3 | 1つのイベントは Worker か GAS の**どちらか一方**だけが処理する（転送の束に Worker の担当を入れない） | W3（振り分け表の全セル） |
| I-LW4 | Worker が処理するのはスイッチ on・アクセストークンあり・テスター表と customers で解決できた人の §4 の体重のイベントだけ。判定できなければ GAS へ | W3・W8 |
| I-LW5 | 返信の文面と Flex は GAS の d1 経路と JSON で完全一致（表示の例外は §6-4 の前回値の出所だけ） | W4・W4b・W4c |
| I-LW6 | 体の書き込みは `/body/write` と同じ `bodyWrite` を通る（I49・I51・body_requests の冪等）。失敗を成功と返さない | W4・W4d・`body-d1.test.js` の既存 |
| I-LW7 | 転送の結果は必ず数える（成功も）。follow・vac=off の転送待ちは応答の前に outbox へ入り、届くか諦めるまで残る（replyToken を除く）。outbox の送信は `claimOutbox` で送信権を取ったものだけ（同時に2つが送らない） | W5・W5b |
| I-LW8 | 新しい表・console・状態の口・警報の文に LINE ID・氏名・メッセージの本文・体重の値・customer_id（`line_body_*` を除く）・whToken を出さない（例外：`line_wh_outbox` の LINE ID・最長24時間） | W7 |
| I-LW9 | 失敗の鍵が1以上・outbox の滞留・見回りの停止は、誰も読まなくても届く（オーナーへの push と GAS の日次点検の2経路） | W9・G2 |

## 12. 個人情報（どこに出て誰が読めるか）

| もの | 通る | 置かれる | 誰が読めるか |
|---|---|---|---|
| 全イベントの本文（テスター外の会員とスタッフの会話・LINE ID・replyToken・postback の data） | LINE → **新しく Cloudflare の Worker を通る**（メモリ）→ Google（GAS の実行主体＝今と同じ受け手） | 置かない（follow・vac=off の最小の欄だけ outbox） | 処理するのは Worker のコード。Cloudflare アカウントの管理者は基盤として通過に関わる（ログは下の行）。console に出さない |
| replyToken（短命の操作の資格） | Worker → LINE（Worker の担当）／GAS（転送） | 置かない | — |
| 体重・体脂肪率 | Worker → D1 | `body_measurements`（今と同じ） | トレーナー画面・GAS・Worker・D1／Cloudflare アカウントの管理者（今と同じ） |
| customer_id と操作の時刻 | — | `line_body_state`（`once:<cid>:<HMAC>`・`await:<cid>`・最長300秒／90秒。測った値は置かない＝Secret から作った鍵の HMAC で、D1 の管理者でも総当たりで戻せない。同じ値は `body_measurements` には今どおり平文である）・`line_body_testers` | Worker・D1 の管理者。`line_perf_log`・`line_wh_stat` には customer_id・LINE ID・event_id を置かない（`line_perf_log.id` は自動採番） |
| `webhookEventId`（仮名の識別子） | LINE → Worker → GAS（転送） | `line_wh_seen`（3日）・`line_wh_outbox`（最長24時間）・既存の `body_requests.client_req_id`（`<eventId>:w` 等・今と同じ） | Worker・D1 の管理者。単体では人を指さないが、`body_requests`（customer_id を含む行と同じ batch で書かれる）や LINE 側の情報と突き合わせれば相関できる＝仮名の識別子として扱う |
| LINE ID | Worker | `customers.line_user_id`（既存）・`line_wh_outbox`（follow・vac=off だけ・届けば数秒で消える・最長24時間。LINE ID＋時刻＋data＝「誰がいつ友だち追加／お知らせを止めたか」） | D1 の管理者（Cloudflare アカウント）・Worker |
| テスターの customer_id | GAS → Worker | `line_body_testers` | 同上。公開リポジトリには書かない |
| GAS の URL＋whToken | — | Worker Secret だけ | Worker・Cloudflare の管理者 |
| 状態の口 | — | 数・固定の語・分単位の時刻・真偽値 | GAS（合言葉の保持者）・Worker／D1 の管理者 |
| 警報の push | Worker → LINE 社 → オーナーの端末 | 固定の文と数だけ（「失敗が起きた」という事実は LINE 社とオーナーの端末を通る） | オーナー（role=owner の全員） |
| Cloudflare のログ | `console` は固定の英語の語だけ | ★`wrangler.toml` に `[observability]` が無く、ダッシュボードの状態・保持期間は**未確認**。この設計では変えない（Worker 全体の既存の障害調査に効くため別の判断＝§18-7）。新しいコードは本文・ID を console に出さない（W7） | Cloudflare の管理者 |

- 越境：体重は既に D1（Cloudflare）にある（設計28 で決着）。この設計で新しく増えるのは「**全イベントの本文が Cloudflare の処理系を通る**（置かない）」と「follow・vac の LINE ID を最長24時間置く」。決定0060 は Worker を通す形でオーナーが決裁済み（§4 COMPLIANCE の未決は保存についての論点）。

## 13. 検査（先に書く・入口から通す）

`worker/test/line-webhook.test.js`（`run-all.sh` に足す）。D1 は本物の SQLite（`karte-sqlite-env.mjs`）・LINE と GAS は fetch の身代わり・waitUntil は捕まえて明示的に走らせる（途中で捨てる場合も作れる）。

| | 何を | 壊して落ちることを確かめる1行 |
|---|---|---|
| W1 | 正しい署名→200／欠落・不一致→401／鍵なし→503／空の events→200。401・503・空のとき **D1 への呼び出し0回**（DB の身代わりで数える） | 比較を `true` にする・401 の前に stat を書く |
| W2 | 応答の前に受付の記録がある（応答を見た時点で行がある）。同じ eventId を2回 → 2回目は reply も転送も0回 | 受付を waitUntil へ移す・重複の判定を外す |
| W2b | 受付の batch が例外 → 同期で転送・GAS の success で 200／500 | 例外で 200 を返す |
| W2c | ★waitUntil を途中で捨てる → 見回りが `open`／`processing` を2分後に `lost` として数え警報、follow・vac=off は outbox から届く。lost の後に遅れて始まった処理は**書き込み・返信・転送が0回**。lost の後の完了の更新は上書きしない（`late_done`） | 開始の claim を外す・完了の WHERE から state を外す |
| W3 | §4 の全セル（イベント種別×テスターか×文の形×スイッチ×鍵×解決の失敗）→ Worker か GAS か。転送の本文に Worker の担当が無い・元の順 | 1セルの条件を反転 |
| W4 | ★突き合わせ：`gas/MealAi.js` の `_maHandleMessageInner`／`_maHandlePostbackInner` を**元のまま** vm で動かす（`maBodyPost_` を同じ SQLite の `bodyWrite`／`bodyLive` に繋ぐ・`_lbReply`／`maReply_` は送る中身を捕まえる・`maSnapGet_` は D1 の答えを返す身代わり）。Worker と**同じ場面の列**を流し、LINE へ送る `messages` を `JSON.stringify` で完全一致。場面：体重→記録する→f 値／直接入力 w・f（範囲外も）／数値だけ／同日2回目／二度押し／NEED_WEIGHT_FIRST／「体重」で前回なし／done／未知の `ma`／タップの値の欠落・NaN・範囲外・壊れた符号／例外 | Worker の文面の1字・Flex の1属性を変える |
| W4b | 前回値の出所：D1 に新しい行・シートの写しに古い値 → Worker のカードは D1 の値 | 出所をシートの身代わりに戻す |
| W4c | 同時の二度押し（2要求を並べる）→ 1回だけ保存・待ちの期限の境界（299秒／301秒）・切り替え直後（Worker に待ちが無い）の数値は体重 | UPSERT の WHERE を外す |
| W4d | 書き込みの失敗・`REQ_REUSED` → 失敗の文・`write_fail`・二度押しの印が外れる。返信 5xx → 1回送り直し・400 → 送り直さない | 印を外す行を消す |
| W5 | 転送：200+success:true／200+success:false／502／HTML／打ち切り／URL なし／302 の先が JSON → 鍵ごとの数・送り直しは打ち切り以外の1回だけ・全体が26秒以内。follow・vac=off は outbox に残り見回りで届く・6回で諦める・URL なしは24時間残す・replyToken が outbox に無い。message・vac=test は outbox に入らない | 数える行を消す・replyToken を残す・vac=test を入れる |
| W5b | 送信権：即時の転送と見回りが同じ行を同時に claim → 送るのは1つ・期限の切れた lease だけ取り直せる。重複の受付（seen が既にある）では outbox が増えない。nonce を既存の行と同じにすると、例外にならず・GAS への転送も副作用も0回。route＝outbox の seen は claim を取った側だけが done／failed にし、見回りの lost に数えない。初回の `vac=off` の転送は replyToken つき・見回りの再送は replyToken なし | claim の WHERE を外す・outbox の EXISTS を外す・即時の束に outbox の形を入れる |
| W6 | 計測：`起動まで`・印・合計が入る | 印を1つ消す |
| W7 | ★機密の目印：fixture に目印の値（LINE ID・会話の文・体重 `73.7`・customer_id・whToken）を埋め、全部の応答・捕まえた console・新しい表の全行（outbox の LINE ID を除く）・警報の文・状態の口を検索して0件 | console に本文を出す行を足す |
| W8 | スイッチ未設定／`"On"`／`"1"` → 全部転送 | 厳密一致を truthy に |
| W9 | 見回り：失敗の鍵が1以上でオーナーへ push・種類ごとに6時間に1通・1日4通まで（同時の見回り2本でも1通・初回は INSERT で送る・日をまたぐと数え直す）・宛先0人→`alert_fail`・2人→2通・push の失敗→間引きを消費せず次回に同じ種類で送り直す・開通の知らせは「初回失敗→次回成功→以後0通」 | 間引きの WHERE を外す・失敗で last_sent_at を進める |
| W10 | `/line/testers`：合言葉なし 401・形の違う ID 400 で何も変えない・入れ替えと clear が1つの batch | batch を2回に分ける |
| G1 | GAS（vm）：`maPushTestersToEdge_` が送るのは customer_id だけ（LINE ID・氏名を含まない）・`maClearEdgeTesters` は clear だけ | 送る配列に uid を入れる |
| G2 | GAS（vm）：日次点検 `line_webhook` が §7-5 の条件で鳴る／鳴らない | 条件を1つ外す |

## 14. 段階・切り替え・戻し方

| 段 | 何を | オーナー | 体重の返信 |
|---|---|---|---|
| A | Worker（入口・転送・見回り・警報・計測・表）を反映し、鍵3つを入れ、LINE の URL を Worker へ。**テスター表は空**＝Worker は全部を GAS へ転送 | 鍵の登録・ワークフローの取り付けと実行・URL の切り替え | 今と同じ（GAS・転送ぶん約0.1秒増の見込み） |
| B | GAS の追加（テスター名簿の同期・緊急停止・日次点検 `line_webhook`・作業依頼）を反映 → 次の日次点検（か作業依頼）でテスター表が埋まる | GAS 反映（他の束と一緒に） | **Worker が返す** |
| C | 全員に開く（テスター判定を外す） | オーナーの決裁（決定0060） | 本設計の範囲外 |

- 段A の確かめ（**順番を守る**）：
  ① 鍵を入れた後5分以内に「準備ができました（警報の試験）」がオーナーの LINE に届く＝push の経路が生きている。**届かなければ URL を切り替えない**
  ② URL を切り替え、LINE Developers の「検証」が成功（＝署名と住所が合っている。転送はしない）
  ③ 公式 LINE にひとこと送る（実イベント1件）→ 5分以内に「動き始めました（受信1・転送成功1・失敗0）」が届く。失敗が1以上・届かない → URL を戻す
  - 段A の時点では GAS に状態の口を読む関数が無いので、確かめはこの2通の知らせで行う（状態の口は段B から GAS の日次点検が読む）。
- `LINE_BODY_WORKER` は段A の反映から `"on"` にしてよい（テスター表が空の間は誰も処理しない）。止めるスイッチとして残す。
- **戻し方（速い順）**：
  1. LINE Developers の Webhook URL を GAS の URL に戻す（オーナー・1分・GAS は何も変えていない）。outbox に残った follow・vac は見回りが送り続ける（GAS に二度届いても冪等）
  2. テスター表を空にする（作業依頼 `{body:'testersClear'}`・段B から）
  3. `LINE_BODY_WORKER` の行を消して反映（PR のマージ）

## 15. オーナーの操作（鍵の値は扱わない・名前だけ）

段A（まとめて1回）：
1. GitHub → リポジトリ → Settings → Environments → `production-edge` → Environment secrets に3つ足す
   - `LINE_CHANNEL_SECRET`：LINE Developers → 該当チャネル → チャネル基本設定 → チャネルシークレット
   - `LINE_CHANNEL_ACCESS_TOKEN`：同 → Messaging API設定 → チャネルアクセストークン（長期）。GAS の `LINE_MESSAGING_TOKEN` と同じもの（**作り直さない**＝作り直すと GAS が止まる）
   - `GAS_WEBHOOK_URL`：同 → Messaging API設定 → Webhook URL の欄に**いま入っている文字列をそのまま**（控えとしても残しておく＝戻すときに使う）
2. ブランチを push → PR をマージ（Worker と見回りが自動で反映）
3. ワークフローの取り付け：`ops/workflows/worker-secret-line.yml` を `.github/workflows/` へ写して commit・push（`ops/workflows/README.md` の手順・CEO が1行のコマンドで渡す）→ GitHub の Actions に「Worker の鍵 LINE を登録・削除する」が出たことを見る
4. Actions → 「Worker の鍵 LINE を登録・削除する」→ Run workflow（action=put）が緑
5. **最大5分待ち、オーナーの LINE に「LINE の受け口の準備ができました（警報の試験）」が届いたことを見る。届かなければここで止める**（URL は変えない・CEO に伝える）
6. LINE Developers → Messaging API設定 → Webhook URL を `<Worker の住所>/line/webhook` に変えて「更新」→「検証」が成功（失敗なら 1 で控えた文字列に戻す）
7. 公式 LINE にひとこと送る（実イベント1件）→ **最大5分待ち、「動き始めました（受信 n・転送成功 n・失敗 0）」が届くことを見る**。届かない・失敗が1以上なら、Webhook URL を 1 で控えた文字列に戻す

段B：GAS の反映（他の GAS の変更と同じ1回に入れる）。

## 16. 設計46 S2 と重ならないこと
- migration は 0043（S2 は 0041・0042）。
- 触るファイル：新規 `worker/src/routes/line-webhook.js`・`worker/src/lib/line-body.js`・`worker/test/line-webhook.test.js`・`ops/workflows/worker-secret-line.yml`。既存は `worker/src/routes/body.js`（関数の切り出しだけ・S2 は触らない）・`worker/src/index.js`（ルート・`scheduled`・`WORKER_BUILD`＝S2 も触る）・`worker/src/routes/quota.js`（`?linewh=1`）・`wrangler.toml`（`LINE_BODY_WORKER`・crons＝S2 も触る）・`schema.sql`・`expected-builds.json`・`gas/MealAi.js`・`gas/LineBooking.js`（日次点検に1つ）・`gas/PushToEdge.js`（作業依頼の `body` に `testers`／`testersClear`＝S2 も触る）。
- **S2 のマージの後に、このブランチを main に載せ直してから PR**。

## 17. 見積もり
- Worker（入口・受付・振り分け・体重の移植・転送・outbox・見回り・警報・計測・状態の口・migration・ワークフロー）と検査 W1〜W10：約1.5日
- GAS（テスターの同期・緊急停止・日次点検・作業依頼）と検査 G1・G2：約0.3日
- 関門②・直し：約0.5日
- 段A は実装の2〜3日目。段B は GAS の反映の日。

## 18. 未確認・決めること
1. **段B の GAS 反映を、S2 の束（12/3〜4）に入れるか、先に単独で出すか**。単独なら main にある未反映の GAS の変更も一緒に出る（CEO の判断）。推奨：段A を先に出し、段B は S2 の束に入れる（GAS はまとめて1回）。オーナーが「すぐ」を優先するなら単独の反映が1本増える。
2. `BODY_WRITE_TARGET` が本番で `'d1'` であること（CEO 確認済み）。段B の前に作業依頼 `quotaBuild {body:'status'}` で印を見る。
3. LINE Developers の「Webhook の再送」の設定と、LINE が webhook の応答を待つ上限（どちらも未確認）。この設計は再送に頼らない。D1 が使えないときの同期転送は10秒で切る（GAS の今の所要3〜5秒で LINE は動いている＝少なくともその長さは待つ）。
4. Workers のプラン（Cron は無料でも使える・サブリクエスト数は1要求で LINE 1〜2・GAS 1〜2・D1 数回＝足りる）と Workers Logs の設定（§12）。
5. 1日のイベント数（§9-1・段A の翌日に実測）。
6. オーナーへの警報の push（月の通数を使う・種類ごとに1日4通まで＋開通の知らせ2通）でよいか。代わりはメールだが Worker からは送れない。
7. Workers Logs の設定（有効か・保持期間・閲覧者）の確認。無効にするかは既存の障害調査への影響と合わせて別に判断する（この設計の前提にはしない）。

## 19. 効果を確かめる数字
- 段B の翌日：状態の口の直近30件の中央値（起動まで・合計）と、切り替え前の GAS の `maPerfReport` の30件。合格の目安：合計の中央値が 1.5秒以下。
- 段A から7日：失敗の鍵（`fwd_*`・`fwd_gave_up`・`fwd_lost_msg`・`worker_lost`）・`dup`・書き込み行数／日。

## 20. 関門① の記録

### 第1周（2026-11-27・Codex read-only）：15件（高4・中7・低4）→ 全部反映
| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 受付の印を先に確定し 200 を先に返すため、waitUntil が落ちると取り返せない | 受付の記録を応答の前に確定（I-LW2）・`open` のまま残った行を見回りが回収・数える（§3-6・§7-4・W2c） |
| 高2 | GAS へ回した体重のイベントも転送が落ちれば失われる | message も数える（`fwd_lost_msg`）・同じ waitUntil で1回送り直し・当日の警報。本文は置かない（返信トークンが短命＝後で送っても返信できない） |
| 高3 | `fwd_unconfigured` の再送の扱いが矛盾 | 全部の `fwd_*` で outbox に残す・URL なしは24時間残す（§7-3・W5） |
| 高4 | 返信失敗を誰も鳴らさない | 1回送り直し・`reply_fail`／`write_fail`／`worker_lost` を当日のオーナー警報に（§6-6・§7-5） |
| 中5 | 違いは前回値だけではない | §6-4 を表にして全部並べた・W4c |
| 中6 | 同じ clientReqId で GAS と Worker の中身が違えば REQ_REUSED | I-LW3 で同じイベントは片方だけ。起きたら失敗の文で止まることを W4d で固定 |
| 中7 | D1 の書き込み量の見積もりが無い | §9-1・数えを要求単位にまとめた・段A の翌日に実測 |
| 中8 | 個人情報が置き場所寄りで、通過を過小評価 | §12 を「通る／置かれる」に分け、Workers Logs を未確認として挙げた・W7 を目印の値の検索に |
| 中9 | 状態の口を誰がいつ読むかが無い・再送が流量頼み | 5分ごとの見回り（Cron）とオーナーへの push・GAS の日次点検が見回りを見張る（§7-4・§7-5） |
| 中10 | /line/status は I-SQ1/2 の改訂が要る | 作らない |
| 中11 | テスター表の緊急停止が弱い | `{clear:true}`・`testersClear`・送れなかったときは前のまま（§5-2） |
| 中12 | ワークフローの置き場が矛盾 | オーナーの取り付けを手順に明記（§15-3） |
| 低13 | 302 の検査 | W5 に 302 の先・段A で実イベント1件で確かめる |
| 低14 | migration はマージ順を条件に | §9-2 に必須として書いた |
| 低15 | 「検証」では fwd_ok は増えない | 実イベント1件で確かめる（§14・§15-6） |

### 第2周（改訂1 に対して）：A 部分対応4・新しい穴（高3・中4）・個人情報（中）・食い違い（中1・低2）→ 全部反映して改訂2
| 指摘 | 対処 |
|---|---|
| 高：`open` は復旧ではなく検知にすぎない | そのとおり。§3-7・I-LW2 に「確実に届けるのは follow と vac=off だけ・それ以外は検知と警報（返信トークンが短命で取り返せない＝今の GAS と同じ）」と明記 |
| 高：waitUntil 30秒に 25＋2＋25 が収まらない | 1回12秒・送り直しは打ち切り以外の1回だけ（最悪26秒）・D1 が使えないときの同期転送は10秒（§3-6・§7-1） |
| 高：outbox の二重送信を防ぐ送信権が無い | `lease_until` と条件つき UPDATE＋RETURNING の `claimOutbox` を即時と見回りが共有（§7-3・W5b） |
| 中：batch と RETURNING の対応・seen が既にあるとき outbox だけ復活しうる | イベント i ＝ batch の i 番目・seen に受付番号 `rq`・outbox は `EXISTS(seen WHERE rq = この要求)` を条件に同じ batch で（§3-6） |
| 中：2分の lost と処理中の競合 | `open→processing→done` と、完了の更新を `state='processing' AND rq` で条件づけ・負けたら `late_done`（§7-4） |
| 中：警報の宛先・種類・間引きの原子性・失敗・段A | 宛先＝role=owner の全員（3人まで・0人は alert_fail）・種類3つ・`line_wh_alert` の条件つき UPSERT・失敗は `push` で送り直し・開通の知らせ2通（§7-5） |
| 中：段A の確かめが自己矛盾 | 開通の知らせ2通で確かめる順番に直した（試験の知らせが届かなければ切り替えない）（§14） |
| 中：個人情報の受け手の記述不足・vac=test を outbox に置く益が無い・Workers Logs | §12 を受け手ごとに・vac=test を outbox から外した・`[observability] enabled = false` を明記（CEO の裁量・§18-7） |
| 低：未知の `ma` を GAS は担当として受ける | GAS と同じく `ma=` の前方一致で Worker が担当し、未知の値は何もしない（§4） |
| 低：タップの値の壊れた場合が検査に無い | §6-2 の行と W4 の場面に足した |

### 第3周（改訂2 に対して）：高1・中4・低2・個人情報の補足 → 全部反映して改訂3
| 指摘 | 対処 |
|---|---|
| 高：初回の `vac=off` の即時転送から replyToken が落ち、GAS の返信が消える | claim は送信権だけ・即時の束は元のイベント（replyToken つき）・最小の形は見回りの再送だけ（§7-3・W5b） |
| 中：`processing` への遷移が実行権になっていない | `open→processing` を条件つき UPDATE＋RETURNING で取り、1行返ったイベントだけ副作用へ（§7-4・W2c） |
| 中：警報の UPSERT の初回値・失敗で間引きを消費 | 送信権（lease）と送信済み（last_sent_at・n_day）を分けた・初回は INSERT で返る・失敗は間引きを消費しない（§7-5・W9） |
| 中：開通の知らせの「一度だけ」と失敗時の再試行 | 同じ表・送信権で条件を `last_sent_at IS NULL` だけに（§7-5・W9） |
| 中：observability を false にするのは Worker 全体の保守に効く | 段A の変更から外し、別の判断として §18-7 に |
| 低：`rq` の衝突で outbox が復活しうる | イベントごとの `nonce`（randomUUID）を UNIQUE に（§3-6） |
| 低：未知の `ma` の説明 | GAS の戻り値と呼び出し元の扱いを正確に書いた（§4） |
| 個人情報：body の読み手・customer_id の相関・outbox の行動履歴 | §12 に足した。seen・perf・stat に人を結べる値を置かないことを明記 |

### 第4周（改訂3 に対して）：中4・低1 → 全部反映して改訂4（第3周の7件は反映済みと確認された）
| 指摘 | 対処 |
|---|---|
| 中：`ON CONFLICT(event_id)` は nonce の UNIQUE 衝突を吸収せず、batch の例外 → 同期転送で二重処理しうる | 衝突の対象を書かない `ON CONFLICT DO NOTHING`＝どちらの衝突も0行。検査で「例外・転送・副作用0回」を固定（§3-6・W5b） |
| 中：follow・vac の seen を誰が done にするか未確定・lost の誤検知 | route＝`outbox` を足し、outbox の持ち主（claim を取った側）が届いた／諦めたと同じ batch で done／failed。見回りの lost からは除く（§3-6・§7-3・§7-4・W5b） |
| 中：開通の知らせを待つ手順が §15 に無い | §15 の 5・7 に「最大5分待つ・届かなければ止める／戻す」を足した |
| 中：二度押しの鍵に体重の値がそのまま入る（健康情報） | 鍵の後半を SHA-256 にした・§9・§12 を直した（§6-3） |
| 低：webhookEventId を「個人情報なし」と断定 | 仮名の識別子として §9・§12 に書き直した（body_requests と相関しうる） |

### 第5周（改訂4 に対して）：中1 → 反映して改訂5（第4周の5件は塞がれていると確認・新しい穴は無しと確認）
| 指摘 | 対処 |
|---|---|
| 中：二度押しの鍵の単純な SHA-256 は候補が狭く総当たりで戻せる | `LINE_CHANNEL_SECRET` から HKDF で作った鍵の HMAC にした（Secret を足さない）・§9・§12 を直した（§6-3） |

### 第6周（改訂5 に対して）：中1 → 反映して改訂6
| 指摘 | 対処 |
|---|---|
| 中：チャネルシークレットの作り直しで HMAC の鍵が変わり、前後90秒の二度押しを見逃す・HKDF の引数が未固定 | 作り直しの手順（スイッチを切る→2分待つ→作り直し→put→戻す）を §10 に・見逃したときの影響（同じ日に2行・記録は全部か無か）を §6-3 に・HKDF の salt／info／出力長と鍵の形を固定 |

### 第7周（改訂6 に対して）：中1 → 反映して改訂7・**関門① 通過**
| 指摘 | 対処 |
|---|---|
| 中：作り直しの手順で、put までの間 Worker が 401 を返し全 webhook が止まる（「GAS に戻しておけば」が任意） | 「先に URL を GAS へ戻して検証→作り直し→put→URL を Worker へ戻して検証」を必須の順にした（§10） |

- Codex の第7周の結論：HKDF の固定と影響の明記で第6周の本題は塞がれた。この1点のほかに、実装前に直すべき顧客被害・個人情報漏えいの問題は見当たらない。指摘は手順の文の修正で、仕組みの変更ではない＝この修正をもって関門① 通過とする（CTO 判断）。
- 却下した指摘：なし（7周の指摘を全部反映）。

## 21. 改訂8（2026-11-29・オーナー指示「絶対オーナー以外に反映されないように」）

| | 改訂7 | 改訂8（実装） |
|---|---|---|
| Worker が処理する人 | テスター名簿 | テスター名簿 **かつ** `LINE_BODY_WORKER_ONLY`（customer_id のハッシュ1つ）。どちらかが読めない・空・形違い → 誰も処理しない |
| それ以外の要求 | 200 を先に返し、Worker が束ね直して GAS へ（非同期） | **本文のバイト列そのまま・応答の前に** GAS へ。GAS が success:true → 200／それ以外 → 500（LINE の再送に任せる）。Worker は reply/push しない・D1 に置かない |
| 混ざった要求 | Worker の担当だけ抜いて残りを転送 | **丸ごと** GAS へ（オーナーの体重もその回は GAS が処理） |
| follow・vac=off | outbox（送信権つき）で非同期に確実に | 同期の転送（GAS の結果で応答）＝outbox を外した |
| 警報の宛先 | trainers の owner 全員（3人まで） | ONLY に一致する1人だけ |

- ONLY の値は公開リポジトリに載るので customer_id ではなくハッシュで持つ。ただし customer_id は候補が狭く、ハッシュは総当たりで戻せる（customer_id そのものは氏名ではない＝秘密ではない識別子として扱う）。
- オーナー以外に残る違い：Worker を1段通る分の遅れ（未実測・perf の 転送 で測る）・Cloudflare の障害時は届かない（LINE の再送の設定次第）・本文が Cloudflare の処理系を通る（置かない）。
