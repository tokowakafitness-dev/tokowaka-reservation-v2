# 設計86 予約の時間の範囲を「終了−5分」で見せる（13:00〜13:55）

2026-12-06 オーナー決定。お客様とトレーナーに見せる予約の時間の範囲を「終了−5分」にそろえる（着替えを含めて55分）。

## 目的（1行）
押さえる時間（60分）は変えず、**見せる終了時刻だけ**を −5分にする。

## 比べた手段
| | 手段 | 変える面積 | 戻し方 |
|---|---|---|---|
| A（採用） | 表示用の関数を1つ置き、範囲を表示している所だけ差し替える | 表示の行だけ | 関数の5を0に |
| B | SESSION_MINUTES を55に | カレンダー・空き枠・重なり判定・台帳・billing まで動く | 危険・戻すと枠がずれる |
| C | 枠の endTime を Worker/D1 で55分に | 空き枠の照合・写しまで動く | 写しの作り直しが要る |

## 変えるもの
- GAS `_lbShownEndMs(endMs, isTrial)`（LineBooking.js）＝体験なら endMs のまま、それ以外は endMs − 5分。`LB_SHOWN_END_TRIM_MIN = 5`
  - 予約確定の通知 `_lbNotifyReservation`（お客様・トレーナー）。体験の判定は確定と同じ `custInfo.contractType` に「体験」を含むか（引数 isTrial で渡す）
  - 予約変更の通知 `changeReservationLine`（お客様・トレーナー）。体験の判定は既にある `_chType`
  - 前日リマインド `sendLineReminders`（お客様・トレーナーの集約）。体験の判定は `_lbContractTypeOf(顧客名)`（変更と同じ関数・契約は1時間キャッシュ）。**読めなければ体験でない（−5分）に倒す**（体験の契約の会員は少数・表示だけの差）
  - スタッフグループの体験予約の通知 `sendLineReservationNotice`（コード.js）＝トレーナー向けなので −5分（CEO の指示で対象。体験の押さえる90分の終了から−5分＝例 13:00〜14:25）
- LIFF `shownEnd(hhmm)`（liff/index.html）＝"HH:MM" から5分引く（形が違えばそのまま返す）
  - 15分刻みの開始時刻の選択ボタン・確認画面（各言語の date_full に渡す t2）・完了画面（成功・照合で入っていた）
  - LIFF は契約の種別を知らない＝**全員 −5分**（今も体験の契約の会員に LIFF は60分を出している＝90分は出ていない）

## 変えないもの
- `SESSION_MINUTES`(60)・`TRIAL_SESSION_MINUTES`(90)・枠の endTime/endISO・カレンダーの予定の終了・台帳・重なり判定・billing
- 体験の Web 予約ページ（index/nakano/oki/oki_anon/suzuki/preview/monitor）・体験のお客様へのメール（コード.js の通常・モニター）
- 体験の契約の会員の確定・変更の通知（90分のまま）
- 2時間（60分×2件）＝各予約がそれぞれ −5分で出る（今回は何もしない）

## 判定できないとき
- GAS：endMs が数でなければ endMs をそのまま返す（今の表示）
- LIFF：形が "HH:MM" でなければそのまま返す

## 戻し方
`LB_SHOWN_END_TRIM_MIN` と LIFF の `SHOWN_END_TRIM_MIN` を 0 にする（GAS は反映1回）。

## 検査
`worker/test/booking-shown-end.test.js`（入口から：確定・変更・リマインド・スタッフ通知・LIFF の3画面。体験は変わらない・カレンダーの予定の終了は60分のまま）
