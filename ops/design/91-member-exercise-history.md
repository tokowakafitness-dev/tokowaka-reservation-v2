# 設計91 会員カルテのトレーニングに「種目ごとの推移」（設計90 と同じ形）（2026-12-07 オーナー要望）

## 目的（1行）
お客様の会員カルテ（トレーニングのタブ）に、トレーナーのカルテの種目ごとの推移（設計90）と同じ形・同じ規則の推移を出せるようにする。**今回は作るだけ。`MEMBER_KARTE_TRAINING` は on にしない**（出すのは関門③の後のオーナー判断）。

## 最小の手段の比較
| 手段 | オーナー操作 | 戻せるか | 変える面積 |
|---|---|---|---|
| A 画面だけ（会員の応答の sessions＝直近20回で組む） | 0 | 可 | 小。全期間が出ない・トレーナーの推移と数字が食い違う＝不可（I-M7 の趣旨） |
| **B 推移の材料を作る関数を1つにして（member-karte.js）、トレーナーの k_trainingAll と会員の c_myKarte の両方から呼ぶ（採用）** | 0（Worker・LIFF とも main で自動） | 可（スイッチ off のままなら何も読まない・返さない） | Worker：series と done を作る部分を `exerciseSeries`・`exerciseDoneDays` に移す（中身は変えない）＋readTraining に history。LIFF：会員の推移の部品 |
| C 会員の応答に k_trainingAll をそのまま流用 | 0 | 可 | k_ の応答の流用＝I-M2 違反（allowlist で作る）＝不可 |

## 範囲
- 変える：`worker/src/lib/member-karte.js`（exerciseSeries・exerciseDoneDays・readExerciseParts を足す／readTraining に history・bestState／BEST 50→200）・`worker/src/routes/karte.js`（trainingAggregates が上の2つを呼ぶだけ。結果は今と同じ）・`liff/index.html`（会員カルテのトレーニングの「種目ごとの推移」を差し替え・4言語の辞書・CSS・LIFF_BUILD）・`liff/karte.js`（部位の判定を外から呼べる `KarteUI.exPartKey(name, master)` を足すだけ・KARTE_BUILD）
- 変えない：`MEMBER_KARTE_TRAINING`（wrangler.toml に書かない＝off のまま）・bestAllQuery の規則・トレーナーの exHistory の見た目と規則・前回の回・日別の記録・GAS

## 1 Worker
### 1-1 推移の材料を1か所に（member-karte.js）
- `exerciseSeries(db, cid, N)` → `{ series, from, truncated }`：今の trainingAggregates の seriesAll の部分を**そのまま**移す（session を LIMIT N+1・日の境で打ち切り・本セット・`e.forced IS NULL`・DISTINCT なし・w/r は重さ最大→回数最大・vol は Σ重さ×回数を小数1桁・e1rm は13回以上 null）。e1rm の式は routes/karte.js の `e1rm` と同じものを使う（member-karte.js に式を置き、karte.js はそれを使う＝式も1か所）
- `exerciseDoneDays(db, cid, from)` → `[{d, exercise}]`：今の doneAll の文をそのまま（karte_tr_exercises の done_only=1・exercise と日付だけ）
- trainingAggregates はこの2つを呼び、`seriesAll`・`seriesFrom`・`agg.series`・`doneAll`・`agg.done` を今と同じに組む（try の分け方も同じ）
### 1-2 会員の応答（readTraining・MEMBER_KARTE_TRAINING=on のときだけ）
- `training.history`：`{ series:[{d,exercise,w,r,vol,e1rm}], from, state:'ok'|'truncated', done:[{d,exercise}]|null, parts:{種目名:部位の鍵} }`
  - N は トレーナーと同じ 1000（PAST_LIMITS.SERIES_SESSIONS と同じ値）＝お客様とトレーナーで推移の数字が同じ
  - series が失敗 → `history:null`（画面は「いまは表示できません」）。done だけ失敗 → `done:null`（画面は実施のみの行を出さず注記）
  - parts：`karte_exercises` の生きた行（上限 501 で読み、500 を超えた分は使わない＝トレーナーの k_exercises と同じ範囲）のうち、**この会員の series・done に出る名前だけ**（他の会員の種目名を返さない）
  - 回が1つも無いときは SQL を出さず `history` は空（series:[]・done:[]）
- `training.best` の上限 50→200（bestAllQuery を limit 201 で読み、200 を超えたら `training.bestState:'truncated'`）。トレーナーの bestAll と同じ上限
- 読む列は 日付・種目名・重さ・回数・done_only・部位だけ。**セット・種目のメモ・無理やりの印は SELECT 句に書かない**（I-M3・38-14-6）。off のときはトレーニングの表にも karte_exercises にも SQL を出さない（I-M9）

## 2 LIFF（会員の画面 liff/index.html・お客様の見え方も同じ部品＝I-M7）
- トレーニングのタブの「種目ごとの推移」のカード（今の種目チップ＋1本の線＋自己ベスト）を、設計90 と同じ形の `_mkExHistory` に差し替える。前回の回・日別の記録は変えない
- 材料は `training.history` だけ（読んだ20回からは作らない＝トレーナーの全期間の推移と食い違わない）。history が無い・形が崩れている（点のどれかが日付・種目名・数の w/r/vol を欠く）→ カードに「種目ごとの推移はいま表示できません」だけ（答えない側）
- 行・値・並び・開く数・合計・印字・なぞる・畳む開くは設計90 §2 と同じ（会員画面の部品 mk-bh* と色・フォントで）：
  - 1日の値［最大重量｜推定1RM｜総挙上量］（既定 最大重量）。値は ui に持つ（端末に残さない）
  - すべて＝「全身（その日の総挙上量）」の行＋直近の回（期間の最後の日）の種目（最大8開く）。部位＝その部位の全種目（上から4開く）・総挙上量のときだけ先頭に部位の合計
  - 期間 1か月／3か月／全期間（既定 全期間・今日 JST から）。部位のチップは期間に行った部位だけ
  - 自重の種目＝回数・合計に入れない。実施のみの種目＝帯「実施のみ・n回・最後 m/d」
- 部位：`parts[名前]`（共有の一覧）→ 無ければ karte.js の固定の表と名前からの推定（`KarteUI.exPartKey`・トレーナーの partKeyOf と同じ順）→ karte.js が無ければ「その他」。表示名は4言語の辞書
- ★推定の誤解を防ぐ（お客様向け）：推定1RM の値は線を点線・単位「kg・推定」・**数値の前に「約」**（点の上・帯・なぞった値）・★は付けない。凡例に「┅ 推定」。説明は「1日の値」の ? に畳む（実際に挙げた重さではない・13回以上だけの日は点にならない）
- 自己ベスト（左）はどの値でも `training.best`（bestAllQuery＝実際に挙げた最大重量）。載っていない種目は bestState が truncated なら出さない（推測しない）
- truncated のときの注記「推移は m/d から」・done が null のときの注記「実施のみの記録はいまは表示できません」
- 4言語（ja・en・zh-CN・zh-TW）の辞書に新しい鍵を全部持つ。種目名は今どおり訳さない

## 不変条件（MODEL §3 に足す）
- I-M13 会員の種目ごとの推移はトレーナーの推移と同じ関数（exerciseSeries・exerciseDoneDays・bestAllQuery）から作る。会員の応答は MEMBER_KARTE_TRAINING=on のときだけ・メモと無理やりの印は読まない・parts はその会員の種目名だけ
- I-M14 会員の画面の推移は history だけから描く（読んだ回で補わない）。形が崩れていれば描かない。推定1RM は「約」・点線・「推定」の単位で出し、★を付けない

## 検査
- Worker `member-exercise-history.test.js`（入口 index.js から c_myKarte・k_memberPreview・k_trainingAll）：off で history が無い・トレーニングの表と karte_exercises に SQL を出さない／on で出る／会員の series とトレーナーの seriesAll・doneAll が同じ／同じ重さ×回数の3セット・無理やり・ドロップ・補助・13回以上・自重・消した回・別の会員の回／parts に他の会員の種目名が無い／応答にメモの文・forced が無い／bestState
- LIFF `liff-member-exercise-history.test.js`（本番の liff/index.html を jsdom・タブを押す）：training が null で準備中だけ／3つの値・★・推定の点線と「約」・t の書式／すべて＝全身＋直近の回／部位のチップと合計／自重・実施のみ／畳む開く・最後の1行は畳めない／期間／壊れた history で描かない／4言語／お客様の見え方の部品で同じ DOM
- 壊して落ちることを確かめる（Worker の forced の条件・「約」・history の形の見張り）

## 戻し方
スイッチは off のまま＝本番の会員には何も出ない。問題があればこの PR を戻す（トレーナーの k_trainingAll は同じ結果を返す＝karte-past-paging の検査で固定）。

## 関門①（Codex read-only・2026-12-07）の指摘と対処
| # | 指摘 | 対処 |
|---|---|---|
| 重1 | 既存の日別の回にはメモ（remark・I-M12）を付ける経路がある。設計の「メモを読まない」との関係が不明 | 明記：**history の SQL はメモの表を読まない**。日別の回の remark（I-M12・member-set-remark.js）は今どおり（変えない） |
| 重2 | off の保証を会員の材料を作る側でも固定 | 会員の材料は readTraining の中だけで呼ぶ（buildMemberKarte の memberTrainingOn の分岐の内側）。検査は karte_tr_* と karte_exercises を別々に数える |
| 重3 | history の形の見張りが点だけ | 画面は history を一体で見る：series（点ごとに厳密な日付・空でない種目名・有限の w≥0・r≥1・vol≥0・e1rm は null か有限）・state は ok／truncated だけ・from は日付か null・done は配列か null（配列なら各行の日付と種目名）・parts はオブジェクト（値が知らない鍵なら使わない）。どれか外れたら全体を描かない。bestState が ok／truncated 以外なら自己ベストは載っている種目だけ・載っていない種目は出さない |
| 中4 | 推定の出し方を全部の出口で固定 | 推定1RM のとき：点の上・畳んだ帯の値・なぞった値・開いた行の値すべて「約◯」。単位「kg・推定」。凡例「┅ 推定」。★なし。**w×r（実際の重さ×回数）は推定のとき点・帯に出さない**（左の自己ベストの行だけは実際の記録として「自己ベスト」の見出しつきで残す） |
| 中5 | 移した後のトレーナーの結果の同一性 | trainingAggregates の try の範囲と失敗時の値（seriesAll:null・seriesFrom:null・agg.series:'unavailable'・doneAll:null・agg.done）は今のまま。検査で k_trainingAll と会員の history の series・done が完全一致、境界日の打ち切りも karte-past-paging の既存の検査で固定 |
| 中6 | ソースの検査との衝突 | 規約：新しい SQL の SELECT 句に forced を書かない（条件にだけ）・member-karte.js に note の単語を足さない（コメント・名前も）・karte_exercises は name, part だけ |
| 中7 | 応答の大きさの上限 | 会員だけ点の上限 `MEMBER_LIMITS.SERIES_POINTS = 4000`。超えたら古い日から日ごと丸ごと外し、state:'truncated'・from を残した最古の日に（画面は「推移は m/d から」）。parts はその会員の名前だけ（点の種目数以下）。best は 200 |
| 軽8 | parts の失敗 | parts だけ失敗は `parts:{}`（画面は固定の表と名前の推定に倒れる・数字は変わらない）。全件は返さない |

## 関門②（Codex read-only・2026-12-07）の指摘と対処
| # | 指摘 | 対処 |
|---|---|---|
| 中1 | 期間を替えると開いていた行が消え、開いた行が0になる（その後1行開くと畳めない） | 直す：描くたびに開いている行を今の行に絞り、どれも開いていなければ既定の開き方に戻す（検査 6-4〜6-6）。★トレーナーの exHistory（設計90）も同じ形＝別件として CEO に返す |
| 中2 | トレーニングのタブを描き直すたびに幅の見張り（ResizeObserver）が増える | 直す：置き場所ごとに1つ（前のものを外してから付ける・体組成の推移と同じ形・検査 6-8） |
| 中3 | readExerciseHistory が SQL 以外で投げると Promise.all ごと日別の回も落ちる | 直す：`.catch(() => null)`＝history:null（検査 EH4-3b） |
| 中4 | ★が「自己ベストの日」の別の点にも付く | **直さない**：点は1種目1日1つ（その日の重さ最大→回数最大＝exerciseSeries）。自己ベストは全期間の重さ最大→回数最大→早い日（bestAllQuery）なので、その日の点の重さ×回数は自己ベストと必ず同じ。別の点は存在しない |
| 軽5 | 上限を書き換える検査が投げたら戻らない | 直す：try/finally |
| 軽6 | 画面が bestState を見ない | **直さない**：載っていない種目は bestState に関係なく出さない（推測しない側）＝bestState で表示が変わる経路が無い |
| 軽〜中7（③） | 自重でない種目の重さ0の日に推定1RM が「約0」 | 直す：推定のとき重さ0の日は点にしない（検査 6-7）。最大重量の「自重×回数」は実際の記録＝トレーナーと同じ |

## 関門③（Codex・会員に誤った数字・印・見せてはいけない物が出る経路）
- 塞がっている：負・0回・非有限の値（Worker と画面の両方で弾く）／補助・ドロップの加算（本セットの reps だけ）／無理やりのセット（`e.forced IS NULL`）／メモ（推移の SQL は日付・種目名・重さ・回数だけ）／別の会員の種目名（customer_id で絞り・parts もその会員の名前だけ）／推定を実際の記録と取り違える（点線・「約」・単位「推定」・★なし・重さ×回数を出さない・重さ0の日は出さない）／壊れた応答（一体で見て描かない）
- 今の仕様のまま出るもの（オーナーの判断事項）：①日別の回の「セットのメモ」（I-M12・MEMBER_SET_NOTE_SINCE 以後に書いた文だけ）②日別の回の担当トレーナーの表示名（2026-12-03 オーナー決定）。どちらも今回の推移とは別の既存の経路で、MEMBER_KARTE_TRAINING を on にした時点で一緒に出る
- お客様の見え方とお客様本人は同じ部品・同じデータ。開いた行・部位・期間・値はそれぞれの画面の中だけで持つ（共有しない）

## 関門② 再（直した分・Codex read-only）
- 開き方の絞り込み・幅の見張り・★の却下理由：問題なし
- 指摘：倒れたこと（history:null・done:null・parts:{}）が静かに隠れる → 直す：段の名前だけを console.warn（`[member-karte] history fallback series|done|parts|build`・ID と中身は書かない＝I-M8・検査 EH4-6）。Cloudflare のログで数える
