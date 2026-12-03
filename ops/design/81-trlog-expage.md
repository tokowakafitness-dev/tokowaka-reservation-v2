# 設計81 記録の画面を「一覧 ⇄ 種目のページ」にする＋ちょい見せ（2026-12-04 オーナー承認）

見本：CEO の見本 trlog-expage-mock.html（新しい案）・trlog-swipehint-mock.html（ちょい見せ）。
対象：トレーナー画面の記録の画面と直す画面（同じ部品 trainingForm）。会員の画面・Worker・GAS は変えない。

## §1 決まったこと
| | 動き |
|---|---|
| 一覧 | 種目ごとのカード `button.k-excard`（種目名・部位・「3セット 60kg × 10・10・62.5kg × 8」／回数が1つも無ければ「実施」または「未入力」）。左へ滑らせて削除・長押しで並べ替え・下に5秒の元に戻す・［＋ 種目を足す］（全画面のシート）は今のまま。アコーディオン（.k-excol・.k-exhead・.k-exrest）はやめる |
| 種目のページ | カードを押すと右から入る（250ms・cubic-bezier(.2,.8,.2,1)）。見出し `.k-pghead`：［← 一覧］・種目名＋⇄・「2/5」。中身：部位・前回・自己ベスト・数字の無い種目のメモ・登録の欄・セット（重さ・回数・✎）・［＋ セット］・いちばん下に［‹ 前の種目］［次の種目 ›］（下に行き先の名前）。1番目は［‹ 前の種目］を押せない。最後は［一覧に戻る］ |
| セット | 左へ滑らせて削除（最後の1セットは種目ごと＝今のまま）。種目のページの中では横スワイプで種目を移らない |
| 戻る | ［← 一覧］・左の端 20px から右へ（幅の 1/3 を越えて離すと戻る・途中ならページが元へ戻る）・iPhone の端のスワイプ・Android の戻るボタン（どれも履歴の「戻る」＝1か所の処理） |
| 足したら | 足した種目のページを開き、同じ click の中で1セット目の重さに focus。続けて足したときは［完了］／［×］で**最初に**足した（まだ残っている）種目のページ |
| 下書き | 形は変えない。`D.openEi` の意味を「開いているページ（-1＝一覧）」に替える。**開き直したら必ず一覧から**（-1 に戻してから描く） |
| iPad（768px 以上） | 右の列（.k-trform）の中だけを一覧⇄ページで切り替える。左の列（.k-side）と上の見出し（.k-entryhead・保存）は残す。ページの見出しは sticky にしない |
| スマホ | ページの間は上の見出し（.k-entryhead：保存・日付）を隠す＝ページの見出しだけ（`#karteRoot:has(.k-trform.k-pgmode) .k-wrap:not(.k-wide)>.k-entryhead{display:none}`。:has の無い古い端末は見出しが残るだけで動きは同じ） |

### 自己ベストの出所
`trAllOk('best')`（全期間の集計・今のお客様の読み込みで作り直される cur.trAll）にその種目があればそれ、無ければ画面の `sessions` から `exerciseStats` で計算し「・直近N回の中」と付ける（トレーニングのタブの推移と同じ決まり）。どちらも無ければ出さない。

## §2 作り
- スクロールの入れ物は `cur.root` の1つのまま。フォーム `c`（.k-trform）の中に一覧 `list` とページ `pageBox`（.k-expage）を置き、ページの間は `c.k-pgmode` で `c` の pageBox 以外の子を隠す（edgeNudge・キーパッド・元に戻すの位置・placeRight は今の入れ物のまま効く）
- 一覧のスクロール位置は開く直前に覚え（listScroll）、一覧に戻したら当てる。ページは先頭（scrollTop 0）
- 開いた種目の中身は `exBody(it, ei, blk, bg)` に切り出し、ページで使う（前回の行・数字の無い種目のメモ・登録の欄・セットの見出し・セット・［＋ セット］・休憩の帯の置き場所）
- `draw()`：いつも一覧を描き、`D.openEi >= 0` ならページも描く。範囲外の D.openEi は -1（一覧）。頭でちょい見せを止める
- 一覧⇄ページの描き替えは `showPage(ei, how)`／`showList()`。どちらもシートを閉じ・ちょい見せを止め・`D.openEi` を替えて save・draw・動き
- 種目の位置は「同じオブジェクト」で追う：消す・元に戻す・並べ替えの前にページの種目を覚え、後で `indexOf` で付け替える。ページの種目が消えたら一覧へ
- list に固定していた参照を、いま見えている方（`view()`＝ページなら pageBox・一覧なら list）に替える：numInput の Enter・focusMemo・種目のメモの focus・滑らせる操作（受け口を list と pageBox の両方に）・lpSwallowClick の範囲。長押し（trLongPress）と上へ／下へは一覧だけ
- セットの包み `.k-setsw` に `data-ei`・`data-si` を持たせる（ページには種目の包みが無い）
- lpSkip：`.k-excard` のボタンからは長押しを始めてよい

### 履歴（戻る・進む）
- ページを開く（showPage の 'tap'・'add'）：今の画面の状態（記録の画面の state）に `scroll` を残してから、同じ state に `ex: ei` を足して `pushState`（i を1つ進める）。**navPush は使わない**（navPush は直す画面の購読を外す edDisposeCur・つまみを捨てる gripCancel を呼ぶ＝同じフォームの中の移動で直す画面が凍る）
- 前後の移動（‹ ›）：`replaceState` で `ex` だけ替える
- 一覧へ戻す（［← 一覧］・端・最後の［一覧に戻る］・ページの種目が消えた）：いまの state がこのフォームの `ex` 付きなら `history.back()`、そうでなければ直接一覧を描く。戻る前に一覧を描いてよい（popstate の処理は同じ結果になる＝冪等）
- `onPopState`：`nav.canceling` の次に `cur.trPage.pop(st)` を呼ぶ。st が**このフォームの state**（cid・tab=training・sub=trform／tredit・sid が同じ）なら：`ex` が今の種目の範囲なら showPage(ex,'nav')（積まない）、範囲外なら ex を外して replaceState し一覧、`ex` が無ければ一覧。そして true を返す＝**「保存されていません」の確認と open() の作り直しを通さない**。フォームが画面に無い（保存の後・凍結・作り直し）なら false＝今までどおり
- `cur.trPage` は navPush・close で null に戻し、trainingForm が作るたびに置き直す
- フォームを作ったとき、いまの state がこのフォームの `ex` 付き（開き直し）なら ex を外す（一覧から始めるので）
- 画面全体の横スワイプ（onTouchEnd）：ページの間は右→左（進む）を止める。左→右（戻る）は今のまま＝一覧へ
- 端のスワイプ：`cur.root` に pointerdown を置き（フォームごとに前の受け口を外す）、ページの間・入れ物の左端（スマホ＝画面の左端／iPad＝右の列の左端）から 20px 以内で始めたら、右へ 10px 超かつ縦より大きく動いたときに追う。touchmove は追っている間だけ止める（非 passive は最初から置く）。離したとき幅の 1/3 を越えていれば一覧へ（history.back）、それ以外は戻す。pointercancel は戻す。始めない：kb.on・送信中・結果待ち・凍結・シートが開いている

## §3 ちょい見せ
| | 決まり |
|---|---|
| どこ | 一覧の1つ目の種目のカード（鍵 `trSwipeHint.v1`）／カードを押して開いた種目のページの1セット目（鍵 `trSetSwipeHint.v1`）。それぞれ端末ごとに3回まで（localStorage の数）。直す画面も同じ鍵を数える |
| いつ | 一覧：フォームを作って一覧を描いた直後に1回。ページ：このフォームで初めてカードを押して開いたとき1回（足して開いたとき・‹ ›・戻るで来たときは出さない） |
| 動き | 1秒待ってから、その行を幅の 1/3 だけ左へ（350ms・ease-out）→ 300ms 止める → 戻す（350ms）。数えるのは実際に動かしたときだけ |
| 出さない | 1秒以内に操作が始まった（pointerdown・touchstart・wheel・keydown・scroll）／動きを減らす設定（prefers-reduced-motion）／localStorage が読めない（3回済み扱い）／kb.on・送信中・結果待ち・凍結／シートが開いている／長押し・滑らせている途中／行が無い・画面に無い |
| 止める | draw の頭（動かしている途中だけ止めて戻す。待っている間は残し、動かす時に行を探し直す）・showPage・showList・フォームを離れたとき。動かしている途中に触れたらその場で戻す |
| 値 | `HINT_MAX=3, HINT_DELAY_MS=1000, HINT_DIST=1/3, HINT_SP=[350,300,350]`・`PG_NAV_MS=250`・`PG_EDGE_BACK=1/3` を上の定数に置く（変えやすく） |

## §4 守ること（壊さない）
- 送信・結果待ち・凍結・直す画面の持ち主（edSave の世代）・下書きの形は今のまま。ページの開閉も今の開閉と同じく save（直す画面では edSave＝世代が進む）
- 元に戻す：消したもの（同じオブジェクト）だけ。形（shapeOf）が変わったら捨てる＝今のまま。ページの種目を消したら一覧へ・元に戻しても一覧のまま
- 足す（addExercises）は D.openEi を触らない（開くのは呼んだ側の focusItem）
- 休憩の帯：✓のセット（rest.pos）がページに出ていればその真下、出ていなければ見えている方（ページの先頭／一覧の先頭）
- 送った後の画面（doneScreen・editDone・凍結）は `c.k-pgmode` を外してから中身を替える（leaveForm・edFreeze）

## §5 検査（入口から・本番の初期状態から・壊して落ちる）
`worker/test/liff-karte-expage.test.js`：KarteUI.open から（名簿の _allTrainers を置かない本番と同じ初期状態も通す）
- P1 開き直したら一覧（下書きの openEi が 0 でも）・カードの文（3セット 60kg × 10・10・62.5kg × 8）・アコーディオンが無い
- P2 カードを押すとページ・見出し（← 一覧・名前・2/5）・前回・自己ベスト・‹ › の行き先・1番目の ‹ は押せない・最後は［一覧に戻る］
- P3 ‹ › は replaceState（履歴の長さが増えない）・開くと pushState 1つ
- P4 戻る：［← 一覧］・最後の［一覧に戻る］・popstate（Android の戻る）・端のスワイプ（1/3 越え＝戻る・手前＝戻らない）。どれも confirm を出さず open() を通らない（k_training を読み直さない）
- P5 一覧のスクロール位置が戻る
- P6 足したらページ・同じ click の中で重さに focus・続けて足したら最初の種目
- P7 ページでセットを左へ滑らせて消す・元に戻す・最後のセットを消すと一覧へ
- P8 一覧で長押しの並べ替え・左へ滑らせて削除・元に戻す
- P9 ページの間は画面全体の右→左で進まない（history.forward を呼ばない）
- P10 ちょい見せ：3回まで・鍵が別・1秒以内の操作で出さない・動きを減らすで出さない・localStorage が読めなければ出さない・足して開いたときは出さない・kb.on で出さない・draw で止まる
- P11 直す画面：同じ作り・popstate で凍らない（edDispose されない）・ちょい見せは同じ数を共有
- P12 iPad：.k-side が残る・ページは .k-trform の中
- 既存の検査（アコーディオンを前提にした所）はページを開いてから同じことを確かめる形に直す

## §6 反映
LIFF だけ（Pages）。Worker・GAS は変えない。版の印 LIFF_BUILD／KARTE_BUILD を 2026-12-04c に。

## §7 関門①（Codex・2026-12-04）の指摘と対処
| 指摘 | 対処 |
|---|---|
| 重大：onPopState の dirty の確認が先に走る | `cur.trPage.pop(st)` は `nav.canceling` の直後・dirty の確認より前に置く（P4・P11） |
| 重大：navPush は edDisposeCur を呼ぶ | ページの出入りは navPush を使わない（pgPush／pgReplace／history.back）。P11 で「戻った後も購読が生きている（ほかのタブで凍結する）」を確かめる |
| 重大：setInputs・numInput・focusMemo・focusItem が list 固定 | 一覧には入力欄が無い（カードだけ）＝setInputs はページの欄だけになる。numInput の Enter・focusMemo・種目のメモの focus は `view()`、focusItem はページの欄 |
| 重大：範囲外の openEi は最後を開く／addExercises が openEi を触る／削除と元に戻すが添字で追う／受け口が list だけ | 範囲外・null は -1／addExercises は触らない／`pgItem`・`pgFix` で同じオブジェクトを追う（u.openEi はやめた）／受け口は list と pageBox |
| 中：back の応答待ちの間の押下・連打 | `pgBusy`：一覧へ戻した直後 700ms はカードの押下で積まない（popstate が来たら解く）。前後の連打は replaceState なので積まない |
| 中：state が無い（mode none）・同じフォームでない state | `pgOwn(st)` が偽なら false＝今までどおり。state が無ければ積まず、戻るは直接一覧を描く |
| 中：copyInto の openEi | 写した後は -1（フォームを作るときも -1 に戻す） |
| 中：leaveForm・edFreeze で k-pgmode を外す | `pgOff()`（印・ちょい見せ・端の受け口）を両方で呼ぶ。送り直し待ちの画面（pageBox を作る前に返す）からも安全に呼べる（P12） |
| 軽：個人情報 | 新しく出すのはトレーナー画面の種目名・数字・自己ベストだけ（今の畳んだ行・推移のカードと同じもの）。会員の画面・Worker は変えない |
