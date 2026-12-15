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

## 22. 改訂9 段C（2026-12-01・案・関門①前）：会員全員に広げる（名簿で本人確認が済んだ会員）

> オーナー方針（12/1）：体重の記録の会員公開は Worker の経路が前提。GAS の遅い経路では公開しない。

### 22-1. 目的（1行）
customers.line_user_id を持つ会員（＝GAS の押し出しが verified の行にだけ LINE ID を付ける・PushToEdge.js `_edgeCustomers`）の体重のイベントを、Worker が D1 に書いて reply で返す。

### 22-2. 外すもの・残すもの
| | 改訂8 | 段C |
|---|---|---|
| 対象の決め方 | テスター名簿 かつ ONLY | 新しい変数 `LINE_BODY_WORKER_SCOPE = "members"`（厳密一致）のときは `customers.line_user_id` に**ちょうど1行**当たる会員全員（名簿・ONLY は見ない）。それ以外の値・未設定は改訂8のまま |
| ONLY | 対象と警報の宛先 | 警報の宛先だけ（変えない） |
| 混ざった要求（体重と体重以外が同じ要求に入る） | 丸ごと GAS へ（GAS が体重も処理） | ★Worker が体重のイベントを処理し、**本文はそのまま丸ごと GAS へも同期で転送**（GAS の結果で 200／500）。GAS 側では会員の体重は門番（maIsTester_）で担当外＝二重に処理しない。500 で LINE が再送しても Worker 側は line_wh_seen の event_id で1回だけ |
| GAS の MEAL_TESTERS | テスター | ★段C を入れる前に**空にする**（テスターも Worker が会員として処理する。空にしないとテスターの体重が Worker と GAS の両方で処理される＝二度返信・二度記録）。GAS の反映は要らない（Script Property） |

### 22-3. 会員の判定を D1 だけで正しくできるか
- 正しい形：LINE ID は verified の行にだけ付く（I-M6）。同じ LINE ID の verified 2行は先の行だけ（UNIQUE）。Worker は1行に当たったときだけ処理・0行や2行は GAS へ（今と同じ）。
- 鮮度：customers は pushToEdgeLight（15分ごと）で入れ替わる。**紐付けを直してから最長15分（押し出しが失敗していればそれ以上）は、古い customer_id に書く**。未確認：統合・付け替えの関数がその場で押し出しを呼ぶか。呼ばないなら、付け替えの後に押し出しを1回走らせる手順か、関数の最後で呼ぶ変更（GAS 反映）を足す。
- 名簿に無い人（未登録・pending）：Worker は処理せず GAS へ。GAS も非テスターなので無反応＝今と同じ（スタッフが読む）。

### 22-4. 体の記録・時間・失敗・費用
- 書き込みは `/body/write` と同じ bodyWrite（I-LW6・I51）。**body_freeze が verified でなければ書けない＝全員に「記録できませんでした」**。段C の前に作業依頼 `quotaBuild {body:'status'}` で確かめる。
- 時間：見込み1秒前後（§0・未実測）。段A のオーナーの体重の perf（?linewh=1 の中央値）で確かめてから広げる。
- 失敗：書けなければ GAS と同じ失敗の文（§6-6）。reply の失敗は reply_fail（記録は済み）→ 見回りがオーナーへ警報（1日4通まで）。Worker が落ちたら LINE の再送（設定次第）・Cloudflare の障害時は届かない。
- 数字だけの体重（決定0230）：「体重」と送ってから記録が終わるまでは数字だけでも体重（Worker の待ち line_body_state を「体重」の文字でも立てる・記録したら消す・5分）。★待ちの間に体重に見えない文（予約の連絡等）が来たら、待ちを消して**GAS へ回す**（「読み取れませんでした」で飲み込まない。GAS の「直接入力」の待ちは今それをしている）。それ以外の数字だけ（「30」）は体重として取らず GAS へ（スタッフが読む）。小数・kg 付きは取る。★これは GAS の今の動き（テスターは「30」も取る）と違う＝I-LW5（文面の完全一致）の例外として書く。
- 費用：返事は reply（無料・通数に数えない）。push はオーナーへの警報だけ（今と同じ）。D1 は体重1件で十数行の書き込み（seen・数え・体の記録・待ち）。無料枠 10万行/日に対して会員数×1〜2回/日。

### 22-5. 段C に入る前提（未確認）
1. 段A・B のオーナー操作（鍵3つ・URL 切り替え）が済んでいるか（ROADMAP は ⬜）
2. body_freeze が verified か
3. オーナーの体重で Worker の経路の速さと reply が実測で通っているか

### 22-6. 戻し方
`LINE_BODY_WORKER_SCOPE` の行を消して push（改訂8＝オーナーだけに戻る）。急ぐときは LINE Developers の URL を GAS へ（§14）。どちらも会員は「無反応＝スタッフが読む」に戻る。

### 22-7. 関門① 第1周（Codex・2026-12-01）：重大2・中5・軽2 → 未通過（改訂10 で直す）
| 指摘 | 直す方向 |
|---|---|
| 重大：待ち中の体重に見えない文は、今の作りでは 200 を返した後（waitUntil）に分かる＝GAS の結果で応答できない・今は「読み取れません」で飲み込む（line-webhook.js 187-192・262-274・396-424） | 受付の前に「待ち＋本文」で行き先を決める（体重に見えなければ待ちを消して転送の側へ） |
| 重大：統合・付け替え（LineBooking.js mergeMemberLink・MemberMerge.js mergeMembers）が押し出しを呼ばず、体の記録も移さない＝窓の間の体重が古い customer_id に恒久的に残る | 統合・付け替えの最後で押し出しを呼び成功を確かめる／体の記録も keep へ移す手順（GAS 反映） |
| 中：MEAL_TESTERS を空にするだけでは後日のテスター追加で二重処理が戻る | GAS に段C のスイッチ（体重の webhook を担当外に固定・テスターの追加を拒む） |
| 中：混ざった要求の再送で GAS 側のイベントは再実行される（GAS に webhookEventId の重複排除が無い） | GAS に event_id の重複排除 |
| 中：「体重」で立てた待ちがカードのタップの後も残る／待ち中の「30」を体重と誤記録 | 全部の終わり方で待ちを消す／待ち中の数字だけは確認を1回挟むか kg・小数に限る（オーナー決定0230 との兼ね合いを COO・CEO へ） |
| 中：waitUntil が落ちると記録も返信も無い・reply の失敗後に送り直すと二重記録 | 失敗の文に「記録の画面で確かめてから」・見回りの警報は今どおり |
| 軽：verified の紐付けが残る退会者も対象になる | contract_status を条件にするか方針を決める（COO） |
| 軽：警報の宛先が customers の鮮度に依存（0件で誰にも届かない） | 警報をメールにも |

## 23. 改訂10 段C（2026-12-01・§22 を置き換える・関門① 第2周へ）

> CEO の方針（12/1）：待ちの間の数字だけ（「30」等）は決定0230 どおり体重として記録（20〜250 の外・待ちが切れた後は取らない・待ちは記録かカードのタップで必ず消す）。退会者は対象外。重大2・中5を入れて関門①を通す。

### 23-0. 前提の事実（確かめた）
- 段A・B は 11/29 に済んでいる（会社の sessions/2026-11-29：鍵3つ・URL を Worker へ切り替え・テスター1名＋on・オーナーへの返信 約1.2秒）。予約 repo の ROADMAP の ⬜ は古い（この PR で直す）。
- オーナーの体重が Worker で D1 に書けている＝bodyWrite の GUARD_READY を通っている＝凍結は済み（body_freeze の verified）。本番での最終確認は作業依頼 `quotaBuild {body:'status'}`。
- ★GAS の webhook（LineBooking.js `handleLineWebhook` 1199〜1235行）が message でするのは meal-ai（`_maHandleMessage`）だけ、postback は vac=off／test と meal-ai だけ、follow は `_lbUpsertFollower`（上書き）。**会員の予約の連絡の文に GAS は何もしない**（スタッフが LINE の管理画面で読む）。Worker が返事をしなければ「飲み込まない」。

### 23-1. 対象（`LINE_BODY_WORKER_SCOPE = "members"`・厳密一致）
- `customers.line_user_id` が**ちょうど1行**に当たり、その行の `contract_status` が厳密に `'active'`（syncContractStatus が書く値）。`expired`（退会・失効）・`退会`・`統合済み`・空（判定保留）は対象外＝Worker は処理せず GAS へ（GAS も門番で何もしない＝スタッフが読む）。★「expired を退会と同じに扱う」は COO に確かめる点。
- **改訂（2026-12-15 オーナー決定）**：上の「active だけ」をやめ、会員登録が済んでいれば（verified の行だけに LINE ID が付く）休会・契約終了（expired）・空も対象にする。**`contract_status` に「退会」「統合済み」を含む会員だけ対象外**（CEO の判断・個人情報の扱い）。判定は `worker/src/lib/line-body-status.js` の1か所で、解決（§23-1）・書く瞬間の見張り（I-LW11）・統合の付け替えの見張り①（§594 の条件）が同じものを使う。オーナー（ONLY）は今どおり状態を問わない。LINE ID が2行に当たれば今どおり断る。検査＝`line-members.test.js` M1-4・M4-3〜M4-5・M8、`body-reassign.test.js` R3-5〜R3-7
- ONLY・`LINE_BODY_WORKER`・鍵の条件は今のまま（ONLY は警報の宛先。ONLY が無ければ誰も処理しない）。テスター名簿は見ない。
- 未設定・打ち間違い＝改訂8（オーナー1人）のまま。

### 23-2. 振り分け（★応答の前に決める＝重大1）
`classify` を次にする（resolve は今どおり応答の前に1回の SELECT で line_body_state の待ちも読む）：
| イベント | 待ち | 行き先 |
|---|---|---|
| postback `ma=*`（対象の会員） | — | worker |
| text「体重」等（MA_TRIGGER） | — | worker（カードを返し、**待ち `w` を立てる**） |
| text・待ち `w` あり | 体重に読める（20〜250・整数も可） | worker（記録・待ちを消す） |
| text・待ち `w` あり | 体重に読めない | **fwd**（Worker は返信しない。待ちは転送の後で消す） |
| text・待ち `f` あり | 体脂肪率に読める | worker / 読めない → fwd（同上） |
| text・待ちなし | 小数か kg・キロ付きで体重に読める | worker |
| text・待ちなし | 小数も kg も無い数字（「30」）・その他 | fwd |
| それ以外（follow・vac・画像等） | — | fwd |
- 今の「待ち中に読めなければ『読み取れませんでした』と返す」は**やめる**（返事をしない＝スタッフが読む）。
- 待ちが切れた後（5分・AWAIT_SEC）は「待ちなし」として扱う。

### 23-3. 混ざった要求（体重と体重以外が同じ要求）
- worker のイベントは受付（line_wh_seen）を確定して Worker が処理（waitUntil）。本文は**丸ごと・1バイトも変えず** GAS へ同期で転送し、GAS の結果で 200／500。
- ★GAS は体重を処理しない：新しい Script Property `MEAL_EDGE_ONLY = 'on'` のとき `_maHandleMessageInner`・`_maHandlePostbackInner` は**最初の行で false**（テスターでも）。門番より前なのでテスター名簿の中身に関わらず二重処理は起きない（中1）。開閉は作業依頼 `quotaBuild {body:'edgeOnlyOn'|'edgeOnlyOff'|'edgeOnlyStatus'}`。★Worker を members にする**前**に on・戻すときは Worker を戻した**後**に off。
- 500 で LINE が再送：Worker のイベントは event_id で1回だけ。GAS 側で再実行されるのは follow の上書き・vac=off（同じ値を書く）・vac=test（返信トークンは1回しか使えない＝二通目は失敗するだけ）・meal-ai（MEAL_EDGE_ONLY で何もしない）＝**どれも二度届いて害が無い**。今の改訂8 でも全部の転送が同じ条件で再送されている（forwardRaw の送り直し・関門② 再審で確認済み）。よって GAS に event_id の重複排除は足さない（中2・却下の理由）。

### 23-4. 待ちの規則（決定0230）
- 立てる：「体重」（MA_TRIGGER）→ `w`、カードの「直接入力」→ `w`／`f`。5分。
- 消す：①待ちの間の text が来たとき（読めて記録しても・読めずに fwd でも。fwd の時は転送の後に Worker が消す）②postback `ma=w`・`ma=f` の記録が成功したとき ③`ma=done` ④`ma=manual` は上書き。★タップで記録した後に送った「30」は待ちなし＝取らない（中3）。
- 待ちの間の「30」は 30kg として記録する（決定0230）。範囲 20〜250 の外は記録しない（maParseWeight_）。★この規則は GAS の今の動き（テスターは待ち無しでも「30」を取る）と違う＝I-LW5（GAS と一字一句同じ）の例外に書く。

### 23-5. 統合・付け替え（重大2）
- 新しい口 `POST /body/reassign`（X-Ingest-Secret・GAS からだけ）`{ from, to, lineSince? }`：1つの batch で `body_measurements`・`body_goals` の `origin='d1' AND customer_id=from`（lineSince があれば `entered_by='line' AND created_at >= lineSince` だけ）を `to` へ。`line_body_state` の `await:from` を消す。件数を返す。同じ呼び出しを2回しても2回目は0件（冪等）。sheet の行（凍結の写し）は動かさない。
- GAS `mergeMemberLink`・`mergeMembers` の最後（シートの書き換えとロックの解放の後）：①`pushToEdgeAll(false)` で名簿の写しを即時に入れ替える ②`/body/reassign {from: drop, to: keep}` ③60秒後でなく**同じ実行の中で②をもう1回**（①の前に解決済みで①の後に書かれた分を拾う）。どれかが失敗したら Logger と戻り値に「作業依頼 `{body:'reassign', from, to}` を実行」と出す（CEO が実行）。
- 手でシートの紐付けを直したとき（関数を通らない）：最長15分（押し出しの間隔）は古い customer_id に書く。直した人（オーナー）か CEO が作業依頼 `{body:'reassign', from, to, lineSince: 直した時刻の少し前}` で LINE の分だけ移す。★手順を ops/OPS-RULES の紐付けの直し方に書く（COO）。

### 23-6. 失敗のとき会員に何が返るか（中5）
| 起きたこと | 会員に見えるもの | 気づく人 |
|---|---|---|
| 書けない（D1・凍結） | 「記録できませんでした。少し時間をおいて、もう一度お送りください。」 | 見回り write_fail → オーナーへ |
| 返信だけ失敗 | 無反応（記録は済み） | reply_fail → オーナーへ。送り直されても同じ日の後勝ち（synthesizeBody）＝表示は同じ |
| 処理が落ちた（waitUntil） | 無反応（記録なし） | worker_lost → オーナーへ。送り直せば新しい event_id で記録 |
| 対象外（退会・未登録・判定保留） | 無反応（今と同じ） | スタッフが読む |
- 記録は会員カルテの体組成で確かめられる（設計76 で会員に開く）。

### 23-7. 費用・量
- 返事は reply（無料）。push は ONLY への警報だけ（1日4通まで・今と同じ）。
- D1：体重1件で受付・数え・計測・体の記録・待ちの十数行。会員数×1〜2回/日＝無料枠 10万行/日の1%未満。
- 警報の宛先が customers の鮮度に依存する点（軽2）は今の I-LW9 のまま（宛先が決められなければ alert_fail を数え、状態の口に出る）。メールの警報は後続（日次点検の line_webhook）。

### 23-8. 変えるもの（実装の範囲）
- Worker：line-webhook.js（SCOPE・resolve の条件・classify・待ちの立て消し・fwd のときの待ちの削除・読めないときの返信をやめる）／body.js に `/body/reassign`／index.js の配線／wrangler.toml の `LINE_BODY_WORKER_SCOPE = "members"`（★別のコミット）
- GAS（反映1回）：LineBooking.js（handleLineWebhook の edge=members・mergeMemberLink の書き換えの前に積む）・MemberMerge.js（mergeMembers の支払いの保留の前に積む）・PushToEdge.js（`_edgeBodyReassign`・`_edgePushCustomersNow`）。MealAi.js は変えない（§24 で MEAL_EDGE_ONLY をやめた）
- 不変条件：I-LW2 を書き換え（SCOPE）・I-LW10（MEAL_EDGE_ONLY）・I-LW11（待ちの規則）・I-LW12（/body/reassign）。検査：line-webhook（振り分けの表を全行・待ちの立て消し・混ざった要求で GAS へ転送かつ Worker が1回）・body-reassign（本物の SQLite）・gas（MEAL_EDGE_ONLY・統合の最後）
- 出す順（実装・12/1 オーナー方針）：**1回目＝PR-B（段C の本体・Worker と migration 0045 が先に出る）のマージ → GAS の反映**。この時点から統合の関数は SCOPE に関係なく `/body/reassign` を呼ぶ。**2回目＝PR-A（会員カルテ・MEMBER_KARTE=on）と PR-C（`LINE_BODY_WORKER_SCOPE="members"`）を同時にマージ**（GAS が先＝edge=members を GAS が分かってから SCOPE）
- 戻し方：SCOPE の行を消して push（段A に戻る・GAS は印の無い要求では今どおり）。急ぐときは LINE の URL を GAS へ（§14）

## 24. 改訂11（2026-12-01・関門① 第2周の指摘を反映。§23 のうち下の項目を置き換える）

### 第2周の指摘と対処
| 指摘 | 対処（改訂11） |
|---|---|
| 重大：押し出し前に旧 customer_id を解決した書き込みが、2回目の付け替えの後に着地して残る | ★**書く瞬間に紐付けを確かめる**：LINE の書き込み（Worker の logWeight／logFat → bodyWrite に `lineUserId` を足す）の batch に見張りの文を1つ足す：`INSERT INTO karte_guard (target) SELECT 1 WHERE (SELECT COUNT(*) FROM customers WHERE line_user_id = ? AND customer_id = ? AND contract_status = 'active') <> 1`（見張りの表は1行入ると batch ごと巻き戻る＝今の GUARD_TARGET と同じ仕組み）。D1 は文を1つずつ順に実行する＝押し出しの batch より前に書けた分は旧 ID（→ 付け替えが拾う）、後なら見張りで失敗（会員には失敗の文・送り直せば新しい ID）。**押し出しの後の付け替え1回で窓が閉じる**（2回目は要らない） |
| 重大：pushToEdgeAll は customers の失敗を返さない | 統合の関数は pushToEdgeAll を使わず、**customers だけを送る関数** `_edgePushCustomersNow()`（`_edgeLocked` の中で `_edgePushRowsF('customers', …)`・例外を {ok:false} にする）を呼ぶ。ok のときだけ付け替え。失敗なら付け替えをせず Script Property `LB_BODY_REASSIGN_PENDING`（{from,to,mode,at} の配列・customer_id だけ）に積む。`_pushToEdgeAllImpl` の customers の段が成功したら `LB_EDGE_CUST_OK_AT` を書き、`pushToEdgeLight` の最後で「保留の at より後に customers が成功していれば付け替え→成功した分を消す」。保留が1時間を超えたら日次点検が鳴らす（body_reassign_pending） |
| 中：follow・vac=off は確認と追加にロックが無く、重なると重複行 | ★この差分で増えない：混ざった要求は改訂8 でも丸ごと転送している（§21）。転送の回数・送り直しの条件（forwardRaw）は変えない。既存の性質として ROADMAP に別件で積む（follow・vac=off をロックつきに）。この PR の範囲外 |
| 中：MEAL_EDGE_ONLY の出す順・戻す順に取りこぼしの窓 | ★**Script Property をやめ、要求ごとに決める**：Worker が members で転送するときだけ、GAS の URL に `&edge=members` を足す（URL の whToken を持つ Worker だけが付けられる・本文と署名は変えない）。GAS の `handleLineWebhook` は `e.parameter.edge === 'members'` のときだけ meal-ai を呼ばない。SCOPE を外した Worker・URL を GAS へ戻した直結はこの印を付けない＝今どおりテスターを GAS が処理。**切り替えの瞬間が要求ごとに1つ＝窓が無い**。出す順：GAS の反映 → SCOPE のコミット（GAS が古いままだと印が無視される＝混ざった要求のテスターの体重が二重。テスターはオーナー1人＝Worker が処理する人と同じなので、GAS の反映を先にする） |
| 中：「送り直せば新しい event_id」は自動再送と混同 | §23-6 を「会員が**もう一度新しいメッセージとして**送れば記録される（LINE の自動再送は同じ event_id＝処理しない）」に直す |
| 軽：待ちを消すのは転送の前か後か | **転送の前に消す**（D1 の DELETE を同期で。失敗しても転送は続ける＝5分で切れる）。GAS が 500 で再送されても、同じ文は「待ちなし」で fwd になる＝結果は同じ |
| 軽：active の鮮度（退会の反映から押し出しまで） | 受ける：見張りは D1 の contract_status を書く瞬間に見る。遅れは syncContractStatus（1日1回）＋押し出し（15分）。退会の当日に体重が1件記録されても会員本人の記録で害は無い |

### §23 から変わるところ（まとめ）
- §23-3：MEAL_EDGE_ONLY → URL の印 `edge=members`（作業依頼 edgeOnly* は作らない）
- §23-5：押し出し→付け替え1回（customers だけを送る・失敗は保留→次の押し出しの後に自動で）。手でシートを直したときの `lineSince` の作業依頼は残す（書く瞬間の見張りで、直した後に旧 ID へは書かれない。直す前の15分の LINE の分だけを移す）
- 新しい不変条件：I-LW11（LINE の書き込みは書く瞬間に line_user_id→customer_id・active を見張る）・I-LW12（edge=members の印のときだけ GAS は meal-ai を呼ばない）・I-LW13（待ちの規則）・I-LW14（/body/reassign は origin='d1' だけ・1つの batch・冪等）

## 25. 改訂12（2026-12-01・関門① 第3周の指摘を反映。§24 の「保留」を置き換える）

### 第3周の指摘と対処
| 指摘 | 対処 |
|---|---|
| 重大：Script Property の保留は読み書きがロックの外で、統合の追加と競合（消える・二重） | ★保留を**D1 の表 `body_reassign_queue` に移す**（状態は1か所・Script Property を使わない）。統合の関数は付け替えを**頼むだけ**（積む）。実際に移すのは Worker の5分ごとの見回り（既にある Cron）。行の鍵 `UNIQUE(from_cid, to_cid, mode)`＝同じ依頼は1行（`INSERT … ON CONFLICT DO NOTHING`） |
| 重大：押し出しは成功・付け替えだけ失敗が保留に残らない | 付け替えは**積んだ時点で保留**。見回りが移して `done` にするまで残る。押し出しの成否に関係しない |
| 中：保留の保存の失敗・容量 | 積む `POST /body/reassign`（X-Ingest-Secret）は D1 に書けたときだけ `{ok:true, queued|exists}`。GAS は2回まで試し、だめなら統合の戻り値と Logger に「付け替えを積めませんでした：作業依頼 `quotaBuild {body:'reassign', from, to}` を実行」と出す（統合は既に済んでいる＝取り消さない）。表は1依頼1行・`done` の行は90日で消す |

### 付け替えの規則（見回りが移す条件）
- 移してよいのは、**from に LINE の紐付けが残っていないことを D1 で確かめた後**だけ：`NOT EXISTS (SELECT 1 FROM customers WHERE customer_id = from AND line_user_id IS NOT NULL AND contract_status = 'active')`。この条件が真になった後は、書く瞬間の見張り（§24・I-LW11）で from へ LINE の書き込みは着地しない＝**1回移せば窓は閉じる**（押し出しが遅れても、条件が真になるまで待つだけ）。
- 移す：1つの batch で `body_measurements`・`body_goals` の `origin='d1' AND customer_id=from`（mode=`line` のときは `entered_by='line' AND created_at >= since` だけ）を to へ・`line_body_state` の `await:from` を消す・キューの行を `done`（移した件数）。冪等（2回目は0件）。
- 1時間たっても条件が真にならない行（例：from に別の LINE が紐付いたまま）は `reassign_stuck` を数え、見回りの警報でオーナーへ（既存の間引き）。
- 統合の関数の最後：①customers だけを即時に送る（`_edgePushCustomersNow`・失敗しても続ける＝見回りが条件を待つ）②付け替えを積む。順は②→①でもよい（条件で守られる）。
- 手でシートを直したとき：作業依頼 `{body:'reassign', from, to, mode:'line', since}` で積む（同じ規則）。

### 新しい表（D1）
`body_reassign_queue(id, from_cid, to_cid, mode CHECK IN ('all','line'), since_ms, state CHECK IN ('open','done'), moved, created_at, done_at, UNIQUE(from_cid, to_cid, mode))`。LINE ID・氏名を置かない（I-LW8）。
- 不変条件 I-LW14 を「付け替えはキューに積み、from に LINE の紐付けが無いと D1 で確かめた後に見回りが1つの batch で移す」に改める。

## 26. 改訂13（2026-12-01・関門① 第4周の指摘を反映。§25 のキューの規則を置き換える）

| 指摘 | 対処 |
|---|---|
| 重大：UNIQUE(from,to,mode) だと done の後の再依頼が積めず、exists を成功と誤認 | 一意は**開いている行だけ**：部分 UNIQUE `ON body_reassign_queue(from_cid, to_cid, mode) WHERE state = 'open'`。done の後の依頼は新しい行。開いている行と重なったら `since_ms = MIN(既存, 新)`（広げる側だけ）に更新して `{ok:true, merged:true}`。応答は必ず「その依頼を含む開いた行が在る」ことを確かめてから ok |
| 中：条件の確認と移す batch の間に customers が変わりうる | 条件は**移す batch の1文目の見張り**にする：`INSERT INTO karte_guard (target) SELECT 1 WHERE EXISTS (SELECT 1 FROM customers WHERE customer_id = from AND COALESCE(line_user_id,'') <> '' AND contract_status = 'active')`（真なら batch ごと巻き戻る＝移さない・行は open のまま次の見回りへ）。移した後に from が新しく LINE と紐付くのは正当な紐付け（その後の from への書き込みは from 本人のもの） |
| 中：並行する見回りの claim・done の上書き・連鎖（A→B と B→C） | 同じ batch の2文目で**取る**：`UPDATE body_reassign_queue SET state='done', token=?, done_at=? WHERE id=? AND state='open'`。移す文はすべて `AND EXISTS (SELECT 1 FROM body_reassign_queue WHERE id=? AND token=?)` 付き＝取れなかった見回りの batch は何も動かさない。移した件数は batch の結果から数え、`UPDATE … SET moved=? WHERE id=? AND token=?` で取った見回りだけが書く。連鎖：見回りは `id` の順に1件ずつ。行き先は実行時に「done の mode='all' の行を to から辿った最後」（5段まで・輪は止める）にする＝A→B が B→C の後に走っても C へ着く。mode='line' は辿らない（手の直しの連鎖は想定しない・stuck で見える） |
| 軽：空文字の LINE ID | 条件は `COALESCE(line_user_id,'') <> ''`。書く瞬間の見張りは Worker が受けた userId（空でない）で照合 |

- 不変条件 I-LW14：付け替えはキュー（開いた行は1依頼1行）に積み、見回りが「from に有効な LINE の紐付けが無い」を同じ batch の見張りで確かめ、条件つきで取ってから移す。行き先は done の統合（all）を辿る
- 検査（body-reassign・本物の SQLite）：同時に2本の見回り（片方だけ動かす）・取った後に customers を変えた場合・done の後の再依頼・開いた行への重ねる依頼・A→B と B→C の順を入れ替え・空文字の LINE ID

## 27. 改訂14（2026-12-01・関門① 第5周の指摘を反映。§26 の連鎖と件数を置き換える）

| 指摘 | 対処 |
|---|---|
| 重大：連鎖を5段で止めると最後に届かない・輪／枝分かれ／上限の扱いが無い | 行き先は「done の mode='all' の行を to から**終わりまで**辿る」。訪れた ID を覚え、①輪（同じ ID に戻る）②枝分かれ（同じ from に to の違う done が2つ以上）③50段を超える、のどれかなら**移さず取らず open のまま** `reassign_stuck` を数える（見回りの警報でオーナーへ）。一意の終わりが決まったときだけ batch に進む。★batch の見張りにもう1文：`INSERT INTO karte_guard (target) SELECT 1 WHERE EXISTS (SELECT 1 FROM body_reassign_queue WHERE from_cid = <終わり> AND mode = 'all' AND state = 'done')`＝辿った後に終わりが別の統合で先へ移っていたら巻き戻し、次の見回りで辿り直す |
| 軽：moved が移す batch の外 | batch の中、移す文の**前**に `UPDATE body_reassign_queue SET moved = (SELECT COUNT(*) FROM body_measurements WHERE …同じ条件…) + (SELECT COUNT(*) FROM body_goals WHERE …) WHERE id = ? AND token = ?` を置く（同じトランザクション＝移す件数と一致） |

batch の順（1つのトランザクション）：①from に有効な LINE の紐付けが在れば巻き戻す ②終わりが既に統合済みなら巻き戻す ③取る（state='open' のときだけ token を書く）④件数を書く（token 付き）⑤移す（token 付き）⑥`await:from` を消す（token 付き）。
- 検査に足す：7段の連鎖・輪・枝分かれ・辿った後に終わりが統合された場合（巻き戻し→次で正しい終わりへ）・件数が移した行の数と一致

## 28. 改訂15（2026-12-01・関門① 第6周の指摘を反映）

| 指摘 | 対処 |
|---|---|
| 重大：辿った後に途中の節で枝分かれが起きても見張り②では分からない | ★**枝分かれを作らせない**：mode='all' を積む文を `INSERT … SELECT … WHERE NOT EXISTS (SELECT 1 FROM body_reassign_queue WHERE from_cid = ? AND mode = 'all' AND to_cid <> ?)`（open・done とも）にする＝同じ from を別の行き先へ統合する依頼は1文の中で拒む（`{ok:false, code:'CONFLICT'}`・GAS は統合の戻り値に出し、`reassign_stuck` と同じ警報）。mode='all' の行は消さない（90日の掃除は mode='line' の done だけ）。よって辿った道の各節の行き先は一度決まれば変わらず、変わりうるのは終わりの先だけ＝見張り②で足りる。輪（終わりの先が道の途中へ戻る）も終わりに done が付く形なので見張り②で巻き戻り、次の見回りの探索で輪として stuck |
| 中：waitUntil が落ちると記録も返信も無く、自動再送でも戻らない | 受付の batch（応答の前）で、Worker の担当のイベントごとに `line_body_state` に `ev:<event_id>` → customer_id（1時間で切れる）を置く（customer_id は line_body_* にだけ置く＝I-LW8 のまま。本文・体重の値は置かない）。処理が終われば消す。見回りが `lost` にした行で `ev:` が残っていれば、その customer_id の LINE（customers）へ**1回だけ push**：「体重の記録ができませんでした。お手数ですが、もう一度送ってください。」（push は月の通数に数える。落ちたときだけ＝通常0通。送れなければ alert_fail と同じに数えて警報）。送ったら `ev:` を消す（二度送らない） |

- I-LW8 の例外は増やさない（customer_id は line_body_state、LINE ID は customers から送る瞬間に読むだけ）
- 検査に足す：枝分かれの依頼が拒まれる（同時に2本でも1本だけ入る）・mode='all' の done が掃除で消えない・処理が落ちた（waitUntil を捨てる）→見回りで1回だけ push・終わったイベントには push しない

## 29. 改訂16（2026-12-01・関門① 第7周の指摘を反映。§28 の lost の知らせを置き換える）

| 指摘 | 対処 |
|---|---|
| 中：知らせの宛先を customer_id から引き直すと、その間に紐付けが変わったら別人へ | `ev:<event_id>` の値は `customer_id|u:<HMAC(受けた userId)>`（HMAC の鍵は二度押しの鍵と同じ HKDF の作り方で info だけ変える・§6-3。LINE ID そのものは置かない）。push の直前に customers のその customer_id の LINE ID で同じ HMAC を作り、**一致したときだけ**送る。違えば送らず `lost_notify_skip` を数える（警報に乗る） |
| 中：lost にする段と知らせる段が一体でなく、途中で落ちると知らせが永久に落ちる | 知らせは **`ev:` の行を正本にした独立の段**にする（lost の段の RETURNING に頼らない）：毎回の見回りで `SELECT … FROM line_body_state b JOIN line_wh_seen s ON s.event_id = substr(b.k, 4) WHERE b.k LIKE 'ev:%' AND s.state = 'lost' AND (b.v のしるしが 'open' か、'sending' で10分より古い)`。取る：`UPDATE line_body_state SET v = 'sending:<token>:<元の値>' WHERE k = ? AND v = <読んだ値>`（1行のときだけ送る）。送れたら行を消す。送れなければ回数を足して 'open' に戻す（3回で止めて警報）。`ev:` は24時間で切れる（掃除の段は `ev:` の期限を24時間にする・lost の行は3日残る＝JOIN は24時間の間ずっと成り立つ）。lost の段が失敗しても次の回に lost になれば拾う |
| 残すこと（軽） | push が成功して行を消す前に落ちると、10分後にもう一度送る（同じ知らせが2通）。体重の値・他人の情報は含まない固定の文なので、取りこぼしより二度送りを選ぶ |

## 30. 改訂17（2026-12-01・関門① 第8周の指摘を反映）

| 指摘 | 対処 |
|---|---|
| 中：書けた後・`ev:` を消す前に落ちると、記録済みの会員に「記録できませんでした」 | ①`ev:` を置くのは**書き込みをするイベントだけ**（待ち中や数字の text・`ma=w`・`ma=f`）。カード・askfat・done・manual には置かない ②**書き込みの batch の中で `ev:` を消す**（bodyWrite に任意の `evKey` を足し、`DELETE FROM line_body_state WHERE k = ?` を同じ batch に入れる）＝記録できたら必ず消えている。書けずに失敗の文を返したときは処理の終わりで消す（返した後・消す前に落ちたら知らせが重なる＝固定の文・害は小さい） |
| 中：付け替え先 to が本当の統合先か確かめていない（誤った ID へ全記録を移せる） | ★**証拠を積む時点で D1 から取り、移す batch で照らす**：積む `/body/reassign` は統合の関数が**押し出しの前**に呼ぶ（順を ②積む→①押し出し に固定）。積むとき Worker は from のいまの LINE ID の HMAC（§29 と同じ鍵）を行に `line_mac` として残す（LINE ID は置かない）。移す batch の見張り：`to` の LINE ID の HMAC が `line_mac` と同じ（＝その LINE が from から to へ移った・mergeMemberLink）**か**、from の contract_status が `'統合済み'`（mergeMembers が書く値・pay.js と同じ値で変えない）のどちらでもなければ巻き戻し、1時間で stuck の警報。mode='line'（手の直し）は**やめる**（to を確かめる証拠が無い。シートを手で直したときの直す前の15分は、もともと誤って紐付いていた期間の記録＝この設計の範囲外として ROADMAP に別件） |
| 軽：値の書式が未固定 | 実装で `ev:` の値を JSON `{"c":customer_id,"u":HMAC,"s":"open"|"sending","t":token,"n":回数,"at":ms}` に固定し検査する |

- HMAC はアプリの外に出ない（D1 の中だけ）。LINE ID は 33字のランダム＝HMAC から戻せない
- 検査に足す：書けた後に落ちたら知らせない・to の取り違え（LINE が移っていない・統合済みでない）は移さず stuck・mergeMembers の統合済みでは移す

## 31. 改訂18（2026-12-01・関門① 第9周の指摘を反映）

| 指摘 | 対処 |
|---|---|
| 中：mergeMembers の '統合済み' には行き先が入らず、誤った A→C を通せる | ★**積めるのは統合の関数だけ・行き先はその関数自身の引数だけ**にする：①`/body/reassign` を呼ぶのは `mergeMemberLink(keepCid, dropCid)`・`mergeMembers` の中の1か所だけ（`_edgeBodyReassignEnqueue(dropCid, keepCid)`）。同じ関数が同じ引数で予約の customer_id を付け替えている（LineBooking.js 5080〜5085・MemberMerge.js 198〜201）＝体の記録は**予約と同じ行き先**へ行く。②手で from/to を打つ作業依頼は作らない。積めなかったときは、関数が `{from,to}` を Script Property `LB_BODY_REASSIGN_RETRY` に **LockService のスクリプトロックの中で**足す（読み→足す→書く を同じロックの中で・重複は除く・20件まで、超えたら統合の戻り値で止めて知らせる）。作業依頼 `{body:'reassignRetry'}`（引数なし）と日次点検が同じロックの中でその一覧を読み、積めた分だけ消す。③移す batch の見張りは §30 のとおり（mergeMemberLink＝to の LINE の HMAC が line_mac と同じ／mergeMembers＝from が '統合済み' かつ **to が customers に在って '統合済み' でない**）。④A→B が先に在れば A→C は §28 の1文で拒まれる |
| 軽：「書き込みをするイベント」の範囲 | `ev:` を置くのは、振り分け（§23-2）の結果 bodyWrite を呼ぶ経路に入るイベントだけ：待ち `w` 中で体重に読める text・待ち `f` 中で体脂肪率に読める text・待ちなしで小数か kg の text・`ma=w`・`ma=f`。fwd・カード・askfat・done・manual には置かない |

- 残る前提（受ける）：統合の関数に渡す keepCid 自体の誤りは、予約の付け替えも同じく誤る＝この設計の外（統合のやり直しで直す）

## 32. 改訂19（2026-12-01・関門① 第10周の指摘を反映。§31 の再試行の一覧をやめる）

| 指摘 | 対処 |
|---|---|
| 中：積めず一覧も満杯なら、名簿と予約は書き換わったのに付け替えが失われる | ★**積むのを書き換えの前の必須条件にする**：統合の関数は「引数と行の確認（ROW_NOT_FOUND 等）→（mergeMembers は支払いの保留の後）→ `/body/reassign` に積む → 成功したときだけシートを書き換える」。積めなければ（2回試して）何も書き換えずに `{ok:false, code:'REASSIGN_ENQUEUE_FAILED'}`＝統合そのものをやり直せばよい（今の BUSY・支払いの保留の失敗と同じ扱い）。Script Property の再試行の一覧と `reassignRetry` は作らない |

- 先に積んだのに統合が後の段で止まった場合：行は open のまま。移す条件（mergeMemberLink＝to の LINE の HMAC が line_mac と同じ／mergeMembers＝from が統合済み）が満たされない＝**移さない**。1時間で `reassign_stuck` の警報。同じ引数で統合をやり直せば、開いた行と重なって1行のまま（§26）条件が満たされた時点で移る
- 積む時点は名簿を書き換える前＝D1 の from にはまだ LINE が在る＝line_mac が取れる（mergeMemberLink）。from に LINE が無い統合（mergeMembers で LINE の無い行同士）は line_mac が空＝'統合済み' の見張りだけで移る

## 33. 改訂20（2026-12-01・関門① 第11周の指摘を反映）

| 指摘 | 対処 |
|---|---|
| 中：mergeMemberLink は drop に LINE が無くても通る・D1 の名簿が遅れて from の LINE が無いこともある＝空の line_mac で積み、永久に stuck | mergeMemberLink：シートの drop 行に LINE ID が在る（dLu が空でない）ときは、積む応答の **line_mac が空でないことを必須**にし、空なら書き換えずに `{ok:false, code:'REASSIGN_NO_LINE_PROOF'}`（D1 の名簿が追いついてからやり直す＝15分以内）。dLu が空のとき（LINE の無い行の統合）は**積まない**（Worker の LINE の経路で drop に書かれることは無い＝この設計の窓が無い。drop にトレーナーが入れた体の記録を移すかは今の統合でも移していない既存の性質＝ROADMAP に別件） |
| 中：mergeMembers で支払いの保留の後に積むと、積めないとき支払いの保留だけが残る | mergeMembers は**支払いの保留より前に積む**：確認→積む→支払いの保留→書き換え。支払いの保留が失敗して止まるときは、積んだ行を取り消す `POST /body/reassign {cancel:true, from, to}`（open のときだけ state='cancelled'）。取り消しに失敗しても行は open のまま移らない（from が統合済みにならない）＝1時間で stuck の警報だけ |

- 表の state に 'cancelled' を足す（部分 UNIQUE は open だけ＝取り消した後に同じ統合をやり直せる）

## 34. 改訂21（2026-12-01・関門① 第12周の指摘を反映）

| 指摘 | 対処 |
|---|---|
| 中：シートの drop に LINE が無くても、D1 には古い LINE が残っていて Worker が drop に書けることがある | mergeMemberLink は**いつも** `/body/reassign` を呼び、`expectLine`（シートの dLu が空でないか）を渡す。Worker は D1 の from の LINE ID から line_mac を作り、①expectLine=真・line_mac 空 → 積まず `NO_LINE_PROOF` ②expectLine=偽・line_mac 空でない（D1 がシートより遅れている）→ 積まず `D1_LAG` ③expectLine=偽・line_mac 空 → 積まず `{ok:true, skip:true}`（どちらにも LINE が無い＝Worker が drop に書く経路が無い）④expectLine=真・line_mac 在り → 積む。①②は GAS が書き換えずに止める（押し出しの後にやり直す） |
| 中：要求ごとの `edge=members` が、同じ要求の GAS で処理すべき meal-ai まで止める | ★members のときは**GAS の meal-ai（webhook の体重）を使わないのが方針**（オーナー 12/1「GAS 経由の遅い経路では公開しない」）。テスターもオーナー1人＝会員として Worker が処理する。だから members の Worker は**すべての転送**に `edge=members` を付け、GAS はその要求の meal-ai を呼ばない＝Worker が fwd にした体重らしい文（退会・判定保留・待ちなしの「30」）は**わざと誰も処理しない**（スタッフが読む・§23-2 の表のとおり）。止めて困る GAS の meal-ai の処理は members の間は無い。follow・vac は meal-ai ではないので止まらない（LineBooking.js 1215〜1225 の分岐） |

## 35. 改訂22（2026-12-01・関門① 第13周の指摘を反映。§34 の expectLine を置き換える）

| 指摘 | 対処 |
|---|---|
| 中：D1 の from の LINE がシートの dLu と別の LINE でも積めてしまい、移る見張りを永久に通れない | GAS は `expectLine` の代わりに**シートの dLu そのもの**（空なら空）を積む要求に入れる（X-Ingest-Secret・HTTPS。GAS は今も押し出しで LINE ID を Worker へ送っている＝新しい経路ではない）。Worker は D1 の from の `line_user_id`（`COALESCE(…,'')`）と**完全一致**を確かめる：①一致かつ空でない → 積み、line_mac＝HMAC(dLu) を残す（LINE ID は置かない）②一致かつ両方空 → 積まず `{ok:true, skip:true}` ③不一致 → 積まず `D1_LAG`（GAS は書き換えずに止める・押し出しの後にやり直す）。要求の dLu は記録・console に出さない（I-LW8） |

## 36. 改訂23（2026-12-01・関門① 第14周の指摘を反映）

| 指摘 | 対処 |
|---|---|
| 中：LINE の無い mergeMembers を「両方空＝積まない」にすると、drop の体の記録が移らない | 積む要求に**統合の種類** `kind: 'link'`（mergeMemberLink）／`'members'`（mergeMembers）を入れる。§35 の dLu の完全一致は両方で確かめる（不一致は D1_LAG）。両方空のとき：`link` → 積まない（skip）／`members` → **空の line_mac で積む**。移す見張りは種類で分ける：`link`＝to の LINE の HMAC が line_mac と同じ／`members`＝from が '統合済み' かつ to が在って '統合済み' でない（line_mac が在っても無くても）。種類は行に残し、§28 の枝分かれの拒否は種類に関わらず mode='all' で効く |

## 37. 改訂24（2026-12-01・関門① 第15周の指摘を反映）

| 指摘 | 対処 |
|---|---|
| 中：種類（kind）の違う依頼が同じ開いた行へ合流し、古い種類の見張りで stuck | 開いた行と重なったとき、**kind と line_mac が両方とも同じときだけ合流**（`{ok:true, merged:true}`）。違えば積まず `{ok:false, code:'CONFLICT'}`＝GAS は書き換えずに止める（統合の戻り値に出す）。古い開いた行は、止まった統合の後始末として `cancel` で消せる（§33）。一意の鍵は (from, to, mode) の open のままで、同じ from に2本の開いた行は作らない |

### 関門① 段C の結論（2026-12-01）
- 第1〜15周の指摘（重大7・中20 前後）を改訂10〜24 で反映。第16周で「重大・中・軽なし＝関門① 通過」（Codex）。
- 却下・範囲外として受けたもの：follow／vac=off の重複（改訂8 から同じ・別件）／LINE の無い mergeMemberLink の drop のトレーナー入力の記録（既存の性質・別件）／シートを手で直したときの直す前の15分（もともと誤った紐付けの期間・別件）／統合の関数に渡す keepCid の誤り
- 実装の正本は §23 を土台に §24〜§37 の置き換えを当てたもの（実装の前に1枚に畳む）
