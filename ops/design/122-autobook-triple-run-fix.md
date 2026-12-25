# 設計122 25日の固定枠の自動予約が同じ日に3回全員をやり直した件（2026-12-25 本番）

## 事実
- 12/25 8:49 のお知らせ（オーナー宛の集計・会員宛）が1回分のちょうど3倍。「既に」が2回分＝3回とも全員を処理した。予約そのものは重なった候補を already として数えるので二重にはならない見込み（作業依頼 `remaining {autobookDup:'2027-01'}` で数える）
- 3回＝0時（月次トリガー）・6時（refreshPaceBoard のトリガー → `_lbAutoBookBackupRun`）・**7時（dailyHealthCheck の段「会員データ」が `refreshPaceBoard()` を呼ぶ → 予備がもう1回）**。予備の条件は「25日かつ6≦時<8」だけだった
- 2回目以降が全員をやり直した＝冪等の印が効いていない。`setValue('2027-01')` はセルの自動書式で日付に変わる見込みで、`String(Date) === '2027-01'` が外れる（シートの実物は作業依頼で型ごとの行数を数えて確かめる）。今までの月は1回しか走らなかったので表に出なかった
- 重なりが会員の文に出たのは `_lbAbNoticeEnqueue` が同じ鍵に重複を見ず足すため。結果（LB_AUTOBOOK_RESULT）も b・s を足し p を concat

## 直し
1. 印の比較を同じ月なら一致（Date・文字・`'`・`2027/1`）。書くときは書式を `@` に
2. 予備は refreshPaceBoard がトリガーのイベント（`typeof evt.triggerUid === 'string'`）で呼ばれたときだけ
3. お知らせは会員×月で日時ごとに1つ（ためる時に既存と合わせて・送る時にも＝今日ためた古い形も）
4. 結果は全部の行を処理した回なら置き換え、一部なら足す。p は曜日×時刻で重ねない。前の前の月より古い結果の鍵は消す
5. 後始末（エディタで押す）：`lbAbResultDedupCheck/Apply`・`lbRemindOnRestore`・`lbNudgeRedoTodayCheck/Send`（昨日1日の来店＝毎日の回と同じ相手・25日なら月の解放も）・`lbAbApologyPreview/Send`（今朝お知らせが届いた会員へ1人1通・送る前に印）・`lbAbFixCleanup`
6. 検査：`gas-autobook-midnight.test.js` ⑨（本番の再現＝印が日付に変わる世界で0時／6時／7時）・`gas-autobook-cleanup.test.js`。どれも1行壊して落ちることを確かめた
