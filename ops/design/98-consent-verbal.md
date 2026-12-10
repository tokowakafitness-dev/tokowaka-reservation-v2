# 設計98 録音・AI の同意を、トレーナーが口頭で確かめて記録する（2026-12-10）

> 状態：関門① 1周（改訂1）・実装済み（関門②③は下）。オーナー決定 2026-12-10：カルテの「録音・AI の同意」（設計44・karte_consent_rec・I76-8）を、
> トレーナーがお客様に口頭で確認し、トレーナーの画面のボタンで記録できるようにする。目的は AI の振り分け（KARTE_AI_DRAFT は on）を
> トレーナーが今すぐ試せるようにすること。**同意の確認そのものは外さない**（同意の無い会員には今どおり送らない＝403 NO_CONSENT）。
> 設計44 §9-4「トレーナーが録音・AI の同意を代わりに記録 → 不可」と I-CS7 を、スイッチが on のときだけ改める。

## 0. 目的（1行）
トレーナー（またはオーナー）が、会員向けと**同じ版の文面**を画面に出して読み上げ、口頭で同意を得たことを1回確かめてから、
**誰が・いつ・どの版・取り方（staff_verbal）**つきで録音・AI の同意を記録できる。AI の関門（recConsentValid）は取り方によらず同じ。

## 1. 比べた手段

| 手段 | オーナー操作 | 戻せるか | 変える面積 | 判定 |
|---|---|---|---|---|
| A. 会員に会員画面で同意してもらう（今の経路・MEMBER_CONSENT を allow/on） | スイッチ1つ | ○ | 0 | ✗ 目的に合わない：トレーナーが今セッション中に試したい・会員が画面を開くまで待つ |
| B. オーナーが D1 に行を直接書く（作業依頼） | 会員ごとに毎回 | △ | 0 | ✗ 誰が読み上げたか・どの版かが残らない・オーナーが運び役になる |
| **C. 既存の k_saveConsent（紙の同意の経路と同じ窓口）に `kind:'rec_ai'`・`state:'agreed'`・`method:'staff_verbal'` を足す。証拠は追記だけの新しい表** | スイッチ1つ | ○（スイッチ off で今と1字も同じ挙動） | Worker 1関数・表1つ（CREATE IF NOT EXISTS）・画面1行 | **採用** |

- 健康情報の「紙の同意」（k_saveConsent health agreed method 'paper'/'line'）と同じ窓口・同じ見張り（karte_consent_guard の cstate）・同じ runWrite（replay・監査）を使う＝紙の経路と揃える。

## 2. 正本・表（MODEL §2・I-CS3 に従う：二重にしない・ALTER しない）

| 事実 | 正本 | この変更 |
|---|---|---|
| 録音・AI の同意の**いまの状態** | `karte_consent_rec`（1会員1行） | 口頭の同意でも同じ行を agreed に（`method` は NULL＝CHECK が paper/line だけなので入れない・`recorded_by`＝trainer_id・`doc_ver`＝現行の版） |
| 状態の変化の履歴 | `karte_consent_log`（method に CHECK なし） | 1行（kind 'rec_ai'・state 'agreed'・**method 'staff_verbal'**・recorded_by＝trainer_id） |
| **口頭の同意の証拠（誰が・いつ・どの版・取り方）** | **新しい `karte_consent_staff`（追記だけ・migration 0050・CREATE IF NOT EXISTS）** | 1行。CHECK：kind IN ('rec_ai')・how IN ('staff_verbal')・doc_ver NOT NULL・trainer_id NOT NULL |
| 会員が会員画面で答えた内容と版 | `karte_consent_answers` | **書かない**（「会員が会員画面で答えた」の意味を変えない・ask の判定を変えない） |

- ★取り方 how は recorded_by から推測しない（改訂1）。- `karte_consent_rec` の既存の行の意味は変えない：`recorded_by='@member'`＝会員本人（self）。trainer_id の行は今まで「トレーナーの撤回」（revoked・method NULL）だけだった。これに「トレーナーの口頭の同意」（agreed・method NULL）が加わる。
- **取り方の語彙（§4 語彙表に足す）**：`self`＝recorded_by '@member'（method 'line'）／`staff_verbal`＝state 'agreed' かつ recorded_by が trainer_id（今は口頭の経路だけがこの組を書く）。証拠は karte_consent_staff・karte_consent_log.method。
- 証拠を `karte_consent_log` だけに置かない理由：log に doc_ver の列が無い。rec.doc_ver は後の変化で上書きされる。

```sql
CREATE TABLE IF NOT EXISTS karte_consent_staff (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('rec_ai')),
  how         TEXT NOT NULL CHECK (how IN ('staff_verbal')),
  confirm     TEXT NOT NULL CHECK (confirm IN ('read_aloud')),
  doc_ver     TEXT NOT NULL,
  trainer_id  TEXT NOT NULL,
  at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_karte_consent_staff_cust ON karte_consent_staff (customer_id, at);
```

## 3. Worker（k_saveConsent に足す）

- スイッチ `KARTE_CONSENT_VERBAL`：**厳密に 'on' のときだけ**有効。未設定・それ以外は今と同じ（method 'staff_verbal' は 400 'method'・method なしの rec_ai の agreed は 400 'rec_ai'・k_summary に新しい鍵を出さない）＝既定オフ。
- 受ける形：`{ customerId, kind:'rec_ai', state:'agreed', method:'staff_verbal', docVer, readAloud:true }`。
  - `method` が 'staff_verbal' 以外・`readAloud !== true` → 400（rec_ai の agreed は口頭の経路だけ）
  - `docVer` が `CONSENT_DOCS.rec_ai.ver` と違う → **409 DOC_CHANGED**（何も書かない・画面は読み直す）
  - 共有の範囲は既存の `canSeeKarteShared`（trainer／owner・会員が実在）＝条件⑤。許可表は既存の k_saveConsent（trainer、owner は継承）。入口の Origin・iat（isKarteWrite）も既存のまま。
- 1つの batch（runWrite：同じ clientReqId の再送は replay が先）：
  1. `G.target(cid)`
  2. 見張り：**有効な同意（agreed かつ doc_ver が CONSENT_VALID_REC）が既にあれば CONFLICT 409**（会員本人の記録を口頭で上書きしない・二重に作らない）
  3. `karte_consent_rec` upsert（agreed・changed_at・method NULL・recorded_by tid・doc_ver 現行）
  4. `karte_consent_log`（rec_ai・agreed・method 'staff_verbal'・tid）
  5. `karte_consent_staff`（rec_ai・staff_verbal・doc_ver・tid・at）
- 撤回済み（revoked）・古い版の agreed・行なしの会員は記録できる（口頭で改めて同意を得た）。画面は revoked のとき確かめの中に「以前に撤回の記録があります」を出す。
- 撤回（条件③）は今の仕組みのまま：会員画面 m_saveConsent rec_ai revoked（agreed の見張り・切替が閉じていても revoke_only で出る＝I-CS5）・店頭の k_saveConsent rec_ai revoked。どちらも recorded_by を問わない。
- AI の関門（条件④）：`recConsentValid(row)`（state と doc_ver だけ）を変えない＝口頭でも会員画面でも同じ。

### k_summary
- `recConsent` に `how`（'self'｜'staff_verbal'｜なし）を足す（agreed のときだけ。版は今どおり返さない）。
- スイッチ on のときだけ `recVerbal: { ver, title, paragraphs, check }`（docOut('rec_ai') と同じ・会員画面と同じ文・同じ版）。会員の情報は含まない。

## 4. 画面（liff/karte.js の recConsentRow）
- `sm.recVerbal` があり、状態が none／revoked／agreed で current が偽のときだけ、ボタン［口頭で同意を得て記録］（高さ44px 以上）。
- 押す → 同じ枠の中に**文面（Worker が返した文を textContent・** は太字）**と、行全体を押せるチェック1つ「上の文をお客様に読み上げ、口頭で同意を得ました」（44px）・［記録する］（チェックまで押せない）・［やめる］。window.confirm は足さない（確かめは1回＝このチェック）。
- revoked なら文面の上に「以前に撤回の記録があります。ご本人に改めて確かめてください」。
- 記録 → `k_saveConsent { kind:'rec_ai', state:'agreed', method:'staff_verbal', docVer: recVerbal.ver, readAloud:true }`。成功で開き直す（AI のボタンが出る）。DOC_CHANGED は「文面が更新されました。開き直します」→開き直す。
- 状態の表示：agreed で how が staff_verbal なら「同意済み M/D（店頭・口頭）」。
- 撤回の確かめの文の「もう一度同意できるのは、ご本人が会員画面からだけです」は、recVerbal があるときだけ「もう一度同意するときは、会員画面か店頭で口頭で」に変える。
- スイッチ off（recVerbal なし）のとき画面は今と同じ（L9-3：未回答・撤回済みにボタンなし）。

## 5. 個人情報
- 新しい表は customer_id・版・trainer_id・時刻だけ（氏名・文面の中身・LINE ID なし）。応答（トレーナー）は how と文面（固定の文）だけ。console は既存の固定の文のみ（新しい console 出力なし）。karte_requests は既存どおり hash だけ。
- 読める人：D1 の管理権限者・Worker。トレーナーの画面には状態・日付・会員画面か店頭か。

## 6. 倒れる向き
| 状況 | 出るもの |
|---|---|
| スイッチ off／k_summary の recConsent が unknown | ボタンを出さない・サーバーは 400（今と同じ） |
| 版が変わった | 409 DOC_CHANGED・何も書かない |
| 同時に会員が同意 | 見張りで CONFLICT・何も書かない |
| 書き込み失敗 | batch ごと巻き戻る（rec・log・staff の片方だけ残らない） |

## 7. 切り替え・戻し方
- push 時：`KARTE_CONSENT_VERBAL` 未設定＝今と同じ。migration 0050 は空の表と索引（CREATE IF NOT EXISTS）。
- 使い始め：wrangler.toml の [vars] に `KARTE_CONSENT_VERBAL = "on"` を足して push（Worker の反映だけ・GAS 不要・Pages は liff/karte.js）。
- 止める："off" を push。記録は残る（消さない）。口頭で記録した同意は止めても有効（AI の関門は state と版だけ）＝止めたいときは撤回で。

## 8. 検査（入口から・本物の SQLite＋全 migration）
`worker/test/consent-verbal.test.js`：
- V1 スイッチ off：rec_ai agreed は 400・何も書かない・k_summary に recVerbal なし
- V2 on：担当でないトレーナー（T2）とオーナー（A）は記録できる／会員本人（customer）は 403／会員でない customerId は 404
- V3 版・取り方の記録：rec（agreed・recorded_by・doc_ver）・log（method staff_verbal）・staff（全列）
- V4 docVer 違い 409 DOC_CHANGED・何も書かない／method 違い・readAloud なしは 400
- V5 既に有効な同意（会員本人）は CONFLICT・上書きしない／同じ clientReqId の再送は replay
- V6 撤回済み・古い版からは記録できる
- V7 AI：口頭の記録の前は 403 NO_CONSENT（fetch なし）・後は通る・会員画面の撤回の後は 403（fetch なし）
- V8 会員の m_myConsent は rec_ai を current・ask に出さない・revoke_only で撤回できる（切替 off でも）
- V9 k_summary の how・recVerbal の文は CONSENT_DOCS と同じ
- V10 console に customer_id・trainer_id が出ない・migration を2回流しても同じ
`worker/test/liff-consent-verbal.test.js`（jsdom・本番の karte.js）：ボタンの有無・文面・チェック前は押せない・送る本文・44px・撤回済みの注記・off で今と同じ。

## 関門①（1周目・スレッド 01a25e7e-7648-7fc3-a385-d5fdbcd61cfe）→ 改訂1

| # | 指摘 | 対処 |
|---|---|---|
| 重大1 | 会員の rec_ai agreed は見張りなしで upsert＝トレーナーの見張りの後に会員が書くと上書きし合う | **却下（理由）**：トレーナーの見張りと upsert は同じ D1 batch（1つのトランザクション・D1 は書き込みを直列に実行）＝見張りを通った後に別の書き込みが割り込む隙は無い。会員が先なら見張りで CONFLICT。会員が後なら会員本人の同意（self）が口頭の記録を置き換える＝本人の記録が残る向きで、害はない（同じ版・AI の判定も同じ） |
| 重大2 | readAloud は保存されず、読み上げた事実が残らない | **受け入れ**：karte_consent_staff に `confirm TEXT NOT NULL CHECK (confirm IN ('read_aloud'))` を足した。サーバーが読み上げを検証できないのはそのとおり（受け入れる危険：トレーナーの申告。画面の外から呼ぶにも Origin・ID トークン・トレーナーの役割が要る） |
| 重大3 | 取り方を recorded_by から推測するのは危険 | **受け入れ**：`how` は karte_consent_staff の行が rec の行と時刻・版・記録者で一致するときだけ 'staff_verbal'。一致しなければ how を付けない（V8） |
| 高4 | スイッチ・版の判定を replay の外に置くと、保存済みの再送が壊れる | **受け入れ**：runWrite に `preGate`（replay の後・回数の前）を足し、スイッチ・形・版をそこで見る（V5c：on で保存→off→同じ clientReqId の再送は replay） |
| 高5 | 回数（karte_rate）は本体と別 batch | 既存の仕様のまま（全部の書き込みと同じ）。同意の3表と karte_requests は同じ batch＝片方だけ残らない |
| 高6 | 画面の表示（店頭・口頭）と撤回の文が設計だけ | 実装した（「同意済み M/D（店頭・口頭）」・recVerbal があるときの撤回の文は「会員画面か店頭で口頭で」） |
| 高7 | 古い版の会員の同意を口頭で現行の版へ上書きしてよいか | 受け入れる（現行の版への同意の取り直し＝会員画面で再同意するのと同じ結果・会員の旧版の回答は answers に残る）。設計44 §9-4 に注記した |
| 中8 | answers に書かない判断 | 妥当（変更なし） |
| 中9 | 新しい表に FK・形式の制約が無い | 却下：同意の既存の表（karte_consent・_rec・_log・_answers）も FK を持たない（customers は GAS の写しで行が入れ替わる）。trainer_id は認証済みの本人から Worker が入れる |
| 中10・11 | 撤回は口頭の同意にも効く・MEMBER_CONSENT off でも撤回できる | 確認どおり（V7・V7b・V7c）。スイッチを止めても同意は有効のまま＝wrangler.toml の注記に書いた |
| 中12 | 「ログに出さない」と既存の access_log | 条件⑥は console・エラー文・応答のこと。access_log の customer_id・trainer_id は既存の監査の仕様（設計44 §7）のまま |
| 低13 | 足りない検査 | replay（V5c）・撤回の後（V7b〜V7d）・旧版（V6）・staff の行なし（V8）・CHECK（V9c）を足した。同時実行は batch の原子性に依る（SQLite の検査では並行を作れない） |

## 関門②（スレッド 01a25ea6-c23f-75a0-8d5f-dd754e84db58）
| # | 指摘 | 対処 |
|---|---|---|
| 中1 | スイッチ off のとき、method 'staff_verbal' の答えが旧 400 'method' から 400 'rec_ai' に変わっている（「今と1字も同じ」に反する） | **受け入れ**：off の preGate を 400 'method' に（V1 で detail まで見る） |

## 関門③（スイッチを on にする前・スレッド 01a25ea8-9404-7402-8d22-74bf8fca9bf6）
| # | 指摘（顧客に害が出る筋） | 対処 |
|---|---|---|
| a | customerId は本文から受ける＝トレーナーが別の会員を開いて記録すると、その会員が AI に通る | 受け入れる危険（仕様）：条件⑤＝共有カルテを見られるトレーナー（canSeeKarteShared）。画面は開いている会員の cur.customerId を送る。紙の同意・撤回の既存の窓口と同じ形。版・replay・本人の有効な同意の上書きは防いでいる（V3〜V5c） |
| b | 撤回した会員を口頭の記録で agreed に戻せる | 仕様（設計§3：撤回済みからも口頭で改めて同意を得て記録できる・画面は「以前に撤回の記録があります。ご本人に改めて確かめてください」）。★業務として許すかはオーナー決定の範囲（条件③は撤回の経路だけを定める）＝報告で名指し |
| c | 会員画面の ask が口頭の記録で変わる | 一部却下：rec_ai の current は recConsentValid（state と版）だけ＝口頭で agreed になれば ask に出ない（V7）。指摘の「回答がまだ無ければ ask に残る」は health の規則（hMember）で rec_ai には当たらない（member-consent.js readState）。会員画面は「同意済み」と撤回の導線を出す＝会員は撤回できる（I-CS5） |
| d | 個人情報 | 新しい表は customer_id・trainer_id・版・時刻だけ。応答は how と固定の文面だけ。console は固定の文（V3d）。既存の access_log は監査の仕様のまま |
| e | 反映の順 | worker-deploy.yml は migrations を流してから wrangler deploy（同じ job）＝0050 の前に新しい Worker は動かない。0050 が無くても batch ごと巻き戻る（500・片方だけ残らない）。新 Pages＋古い Worker／古い Pages＋新 Worker はボタンが出ない |
| f | off に戻しても記録した同意は有効＝AI は送れる | 仕様（§7・wrangler.toml に注記）。止めたい会員は撤回 |

## 実装（2026-12-10・枝 claude/consent-verbal）
- Worker：`karte.js` saveConsent → saveRecVerbal・runWrite の preGate・recHowOf・k_summary の how／recVerbal。版の印 WORKER_BUILD 2026-12-10c
- D1：migration `0050_consent_staff.sql`
- 画面：`liff/karte.js` recConsentRow・recVerbalBox・reopenConsent（記録の後に概要の控えを捨てる＝今までの紙の同意・撤回の記録でも契約タブが記録前の状態のまま描かれていたのを直した）。版の印 KARTE_BUILD 2026-12-10b
- 検査：`worker/test/consent-verbal.test.js`（28）・`worker/test/liff-consent-verbal.test.js`（17）
