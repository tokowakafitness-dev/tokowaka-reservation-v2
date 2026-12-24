/* 顧客カルテ（設計28 段1 → 設計31 ヒアリング構造化と見せ方の改修）・2026-11-04
 *
 *   予約 LIFF（index.html）の全体の変数を使う：idToken・EDGE_URL・state（trainerId・_isOwner）・liff
 *   Worker の k_ 窓口だけを呼ぶ（GAS には落とさない＝カルテの正本は D1）。
 *
 *   ★守ること
 *     ・書き込みは clientReqId を「その保存1回」で1つ作り、送り直しでも同じ値を使う（二重にならない）
 *     ・トークンが古くて断られたら（STALE_TOKEN）、入力中の内容を端末に退避して読み直し、戻す（メモを消さない）
 *     ・表示は textContent で入れる（会員の入力・メモを HTML として解釈しない）。SVG は createElementNS で数値と固定の文字だけ
 *     ・安全面（健康情報）は端末に退避しない
 *     ・顧客の画面からは呼ばれない（入口のボタンはトレーナー画面にだけある・Worker も customer を通さない）
 *     ・配色は TOKOWAKA の規約（tokowaka-lp/design-system.md §4）。注意の赤は予約画面の --warn
 */
(function () {
  'use strict';
  var KARTE_BUILD = '2026-12-24t 体組成の除脂肪体重（小さな欄の「除脂肪量」を Worker の lbm の「除脂肪体重」に・推移の行に除脂肪体重〔体脂肪率の下・既定で開く〕・同じ日・同じ出所の体重と体脂肪率が両方ある日だけ）＋2026-12-18a 記録の画面で［保存する］を押したとき、今日のまとめが送られる保存（［お客様に送る］が on・今日・Worker の summaryNote が真）で「お客様へ」が空なら、送る前に1回だけ「お客様への一言を書きますか？」（下から・［書く］＝お客様へのタブを開き欄へ・［書かずに保存］＝そのまま保存・外を押す＝やめる・設計111 改訂4）＋2026-12-17a 記録の画面の保存の左に［お客様に送る］（Worker が sessionSummary を返すときだけ・既定 on・端末に覚えない・日付が今日のときだけ出す・保存に notifyMember・完了の画面に1行・設計111）＋2026-12-15a 回数0（挙がらなかったセット・100×0）をセットとして読む・保存する（Worker が zeroRep を返すときだけ・［−］で0まで）・「100kg × 0（挙がらず）」と見せまとめ書きに混ぜない・自己ベストから外す・→ の前後の ×0 はドロップにしない・×0 にドロップ／無理やりは付けない（設計105）＋2026-12-14a 取り込みの2つのボタン（AI＝塗り・［ルールで振り分ける］＝白地に紺の枠・縦に並べ間を空ける・呼び名「読み取る」をやめた）＋2026-12-13b 読み取る・AI で確かめのカード・確認の画面を出さない（一覧に無い名前は新しい種目として記録の画面へ・橙の点＝確かめていない・名前はタップでその場で書き換え・候補は入力の下に縦1列・保存の時に確かめていない種目を1回だけ確認・共有の一覧への登録は ⋮ から・行の途中の一覧の種目名は「その種目＋この文を種目のメモ」・宛先の無い数値は社内メモの札・読めない書き方は捨てるの札・数字の無い行のモビリティ／ほぐし／ストレッチ／アップはコンディショニング＋元の言葉を種目のメモ・ワイドスクワットを固定の種目に・設計104 改訂1）＋2026-12-13a 読み取る・AI の結果を確かめの画面を挟まず記録の画面に「札」で入れる（文は全部札・推奨の場所＝種目のメモ・各セット・社内メモ／お客様へ／次回までに／注意すること／捨てる・長押し0.4秒で持ち上げて置き場へ・8px 動いたらスクロール・タップで書き換え・空で消える・橙の点は動かすか書き換えると消える・健康の言葉の札は注意すること・捨てるだけ・お客様の箱の未確認と注意することは保存しない・名前の決まらない行だけ今のカード・MEMO_FUDA＝false で今の形）・数字のある種目にも種目のメモ（Worker の exNoteAll のときだけ・✎ メモは種目のメモ・直す画面は exNoteAll:true を送る・設計104）＋2026-12-12d 読み取る・AI で入れたセットのメモ・種目のメモは「未確認」（✎ に橙の点・お客様に見えますの間だけ）・✎ を開くか打つと外れる・未確認の種目のメモは欄を自動で開かない・保存に文ごとの noteOk（未確認は偽＝お客様に出ない）・古い Worker に未確認の文を送るときは noteMember を落とす・直す画面は Worker の noteAt に無い文に印・推移の重さは小数第2位まで（設計103）＋2026-12-12c トレーナーのメモの読み方 第2弾（日付の見出しの何回目・開始時刻・後ろの文と次の行の生活の文は社内メモの提案・要望:は社内メモ・情報:の健康の言葉は注意することへ・〇〇様だけの行は捨てる・一覧の種目名の直後に数字1つ＝重さ×10回・1個／2個＝片手／両手・壁付き／グリップありはやり方・ブルガリ＝ブルガリアンスクワット・筋肉の名前だけの行＝コンディショニング・片仮名の名前＋言葉は種目のメモ・設計102 N1〜N11）＋2026-12-12b トレーナーのメモの読み方（重さが下がる→はドロップ・+20×10 は加重・15×20 3セット・文で書いた補助・種目名の後ろの器具とやり方は種目のメモ・（やり方）+N はハーフレンジのドロップ・ ・から後ろはメモ・▽から下は社内メモ・語彙表は worker/src/lib/memo-rules.js・設計102）＋2026-12-12a 記入中（自前のキーパッドの間）もセットの行を左へ滑らせて消せる（セットの行だけ・入力欄の外から始めた指だけ・種目ごとと端末のキーボードの間は今どおり止める・キーパッドは開いたまま打っていた欄へ戻る・打っている欄のセットを消したら閉じる・［元に戻す］を押しても閉じない・設計101）＋2026-12-10b 録音・AI の同意を店頭で口頭で記録（Worker が recVerbal を返したときだけ・会員画面と同じ文面を出し読み上げのチェック1つで記録・設計98）＋2026-12-10a 記録の画面を Hevy の寸法と並びに（全部の種目を1枚に縦に並べる・上の帯は白地に細線で［保存する］だけ紺・合計はボリューム｜セットの2列・種目名19太字の紺の文字と ⋮（並べ替え・種目を替える・消す）・休憩とメモのチップ・セットの行54／欄41・前回「50kg × 5」・＋セット追加は灰の面・＋種目を足すは紺の塗り・［⚙ 設定｜入力を破棄］・キーパッドは［次へ］を紺の ✓・押したら震えと色（⚙ で震えなし）・TR_LAYOUT を pages にすると一覧⇄種目のページに戻る・設計97）＋2026-12-09b 総挙上量は kg だけ・千の位にカンマ（5,400kg・t は使わない・点の上の数字は端で切らず隣と重ねない）・元に戻すは消したときだけ（足す・切り替えでは出さない）・帯は一番下（キーパッドの上）に細く・種目のページの合計は見出しの下の白いカード（紺の帯をやめた・設計96）＋2026-12-09a 記録の画面の一覧を静かに（日付の帯を一番上に細く・途中を戻した1行と⚙を小さく・合計の帯を種目のカードのすぐ上に1行の淡い帯・種目のページの合計の帯は今のまま・メモを下げて取り込み／タブ／タグを12pxの控えめなチップに・押せる高さ44pxは保つ・設計95）＋2026-12-08f 記録の画面の整理（取り込みはメモの見出しの右の小さなボタン・0件は上の始め方・休憩タイマー／終了音／端末のキーボードは［⚙ 設定］に畳む・途中を戻した案内は1行・種目のページの前回の行をやめ日付は表の列の見出し・補助は列の値・部位と自己ベストは1行・設計94）＋2026-12-08e キーパッドの［次へ］で次の欄へ移らない端末を直す（focus が効かない・focusin が届かない WebView でも打つ先を次の欄に＝印の欄・描き直しで外れた移り先は同じセットの同じ欄へ・閉じるは blur が効かなくても確定して閉じる・設計93）＋2026-12-08d 記録の画面に今日の合計の帯（総挙上量・セット）・種目のページのセットの表に前回の列・自前の数字キーパッド（inputmode=none・4段・±は重さ2.5kg／回数1回・空の欄は前回→直前のセットから・「.」は重さだけ1回・小数第2位まで・次へ・閉じる・端末のキーボードに戻す切り替え・iPad の実キーは今どおり）・休憩タイマーを戻す（キーパッドの上の帯・−15秒／＋15秒／スキップ）・入力中は前回のカードを1行・セットのメモは ✎ の中（書いてあれば点）・元に戻すは上へ（設計93）＋2026-12-08c 種目ごとの推移の総挙上量を 1,000kg 未満は kg の整数（310kg）・以上は t の小数1桁（5.8t）に・単位の行は「総挙上量」「総挙上量・合計」（設計90）＋2026-12-08b main（PR #82・#86）の上に設計90・91 を載せ直した版（中身は 2026-12-08a と同じ）＋2026-12-08a 種目ごとの推移で期間を替えて開いていた行が消えても開いた行が0にならない（開き方を今の行へ絞り、0なら既定に戻す・設計90/91）＋2026-12-07d 会員カルテの種目ごとの推移が部位を同じ規則で決められるよう KarteUI.exPartKey（共有の一覧→固定の表→名前の推定・設計91）＋2026-12-07b 種目ごとの推移を体成分の履歴と同じ部品に（1行1種目・自分の目盛り・点の上に数値・印字は34px以上最大8・行の名前で畳む開く・なぞると全部の行・期間 1ヶ月／3ヶ月／全部）・1日の値［最大重量｜推定1RM｜総挙上量］を端末に覚える・すべて＝全身の合計＋直近の回の種目・部位のチップ・総挙上量のときは部位の合計・自重は回数・実施のみは帯だけ・左の自己ベストは最大重量の規則・種目のチップをやめた（設計90）／2026-12-07a 体組成の推移の行を選ぶチップをやめ、行の名前（左の欄・44px のボタン）で畳む・開く（案2・▾▸・畳んだ行は名前・最新の値・日付の帯・最後の1行は畳めない・既定は体重・骨格筋量・体脂肪量・体脂肪率を開きウエストは畳む・設計89）／2026-12-06a 体組成の推移を体成分の履歴の形に（案E・1行1指標・各行は自分の目盛りの背の低い折れ線・既定は体重・骨格筋量・体脂肪量・体脂肪率・ウエストはチップで足す・並びは固定・印字はInBodyの日優先・34px以上・最大8回・印字した日に縦の点線と数値・なぞると全部の行に縦線と値（記録の無い行は—）・体重の行だけ目標線・●本人／○InBody・体脂肪量は計算値の注記・体脂肪量は紫の実線で体脂肪率と見分ける・設計87）／2026-12-04e 記録の画面のメモを1枚に（案B・タブ［社内｜お客様へ（見えます）］・描くたび社内から・開いていないタブに「入力あり」・次回までには1欄＋［＋足す］・日のタグは［選ぶ ›］で畳む・字数は8割を超えたら）・取り込みの呼び名を「音声・メモから取り込む」1つに・主ボタンは［AIで振り分ける］1つ（読み取るは文字のリンク・添付は欄の右）・健康の帯と挙動の説明は欄の中と ? へ（I55・設計83）／2026-12-04d 種目のページの紺の見出しをカードの列の幅に収める（左右の負の margin が overflow-x:clip で切られ右端の「1/3」が切れていた）・セットの ✎ を案A（入力1行＋［補助 ＿回］［無理やり］［ドロップ＋］の1行・定型のボタンと欄の下の注意書き・数え方の行をやめ、注意は placeholder に）／2026-12-04c 記録の画面を「一覧 ⇄ 種目のページ」に（一覧は種目のカード・押すと右から種目のページ・← 一覧／左の端から右へ／端末の戻るで一覧・前後の種目・足したらその種目のページで重さに focus・開き直したら一覧から・アコーディオンはやめた）・ちょい見せ（一覧の1つ目のカード／押して開いたページの1セット目を幅の1/3だけ左へ・それぞれ端末ごとに3回・動きを減らす設定では出さない）・直す画面も同じ・iPad は右の列だけ切り替え（設計81）／2026-12-04b 見出しの「担当 ◯◯」と取り込んだ体の注意の書いた人もサーバーの表示名（customer.trainerName・healthNotes[].byName）を先に使い、無いときだけ名簿→トレーナー／2026-12-04a 記録者の名前はサーバーの表示名（author_name）を先に使い、無いときだけ名簿→トレーナー（カルテでは名簿を読んでいないため本番で全員「トレーナー」になっていた・日別の記録・指導の履歴・直近の指導）／2026-12-03j 種目を足すを全画面のシートに（案B・部位のタブと2列の大きなボタン・押したら足す・続けて足す＝✓と［完了］・開いた直後はキーボードを出さない・検索欄を押したときだけ候補・新しい名前は部位を選ぶと足して登録・部位を直すは候補の「…」・足したら下に元に戻す5秒・閉じたら足した種目だけ開き同じ click の中で重さの欄へ・下の帯［選んだ種目を足す］はやめた・設計80）／2026-12-03i 種目の［外す］と ✎ の中の「このセットを消す」を外す（消すのは左へ滑らせる操作だけ・下に5秒の元に戻す・最後の1セットは種目ごと・記録の画面と直す画面）／2026-12-03h 記録者の名前を畳んだ日別の記録・指導の履歴の各項目・直近の指導に「記録者 ◯◯」（回・枚の author_trainer_id・名簿に無ければトレーナー・空なら不明・直した人は出さない）／2026-12-03g 種目の切り替え（開いた種目の ⇄ で検索・名前だけ替わり重さ・回数・メモは残る・同じ回の種目には「この回にあり」）・種目とセットの行を左へ滑らせて消す（半分を越えて離すと消える・端20px／キーパッド／長押し中は使わない・画面全体の戻る進むのスワイプから行を外す）・元に戻すを画面の下に5秒（形が変わったら消える）・外すと✎の中の消すは残す・設計79／2026-12-03f 実施の ✓・全部✓・実施した・畳んだ行の ✓n をやめた（種目名があれば保存・回数のあるセットは全部・回数の無い種目は実施として・回数の空のセットは記録しないに数える・休憩タイマーは回数の欄の確定で数える）・セットのメモ・種目のメモの欄に「お客様に見えます」＋?（Worker の setNoteMember が真のとき・保存に noteMember）・設計78／2026-12-03e 日別の記録の「担当」を「記録者」に（回の author_trainer_id＝保存したトレーナー・直しても元の人）・直した人の行は外す（D2 差し替え）・記録の画面の ≡ つまみを外し長押しだけで並べ替え（TR_GRIP_HANDLE＝false・D6）／2026-12-03d 種目の行を長押しすると浮いて指で動かせる（≡ のドラッグと同じ仕組み・端で自動の送り・入力欄とボタンの上では始めない・押している間に動いたらスクロール・iPhone の文字選択とメニューを止める・≡ は残す＝TR_GRIP_HANDLE・D6）／2026-12-03c 記録の画面の題名を選んだ日に合わせる（今日なら「今日の記録」・それ以外は「12/1 の記録」・直す画面は今のまま・D10）／2026-12-03b 記録の画面のいちばん下に「この回の入力を捨てる」（確認1回・端末の下書きと画面の入力だけ・保存済みは消さない・送った結果待ちは捨てない・直す画面には出さない・D1）／2026-12-03a （未反映のまま 2026-12-03e で記録者の表示に差し替え・D2）／2026-12-01c お客様の見え方の概要は注記の1行だけ（お客様のホームに会員カルテの欄を出さない・目標と進み具合は体組成のタブ）／2026-12-01b お客様の見え方のトレーニングのタブは出し、training が載らないときは「現在準備中です」（お客様の画面と同じ部品）／2026-11-30a カルテのタブレット対応（768px 以上で2列・記録の画面は左に注意すること・前回・直近の指導・概要／一覧／体組成はスマホの並びを1か所で切って左右・他は1列で中央・スマホは変えない・回転で作り直さない・設計74）／2026-11-29b 過去分の取り込みの読み取り（一覧に無い名前は既定で種目・新しい種目 N件に並べる・片手の重さ 16+16×10・×7 は直前の重さ・括弧と前置きはセットのメモ・フォースド・+3+5 は補助の合計・「？」の数字は社内メモ・該当なしのまとめは数えない・記録の画面の読み取るは変えない・設計73）／2026-11-29a 種目の候補をひらがなでも出す（べんち→ベンチプレス・インクラインベンチプレス・揃えた鍵で前方一致→部分一致・同じ名前のひらがなでは新しい種目の行を出さない）／2026-11-27c 種目の記録の書き方と折り返しを揃える（種目名は1行で独立・セットはその下・1セットの途中で折り返さない・同じ重さは「100kg × 15・15」・× の前後に空白・ドロップは（ドロップ …）で → を使わない・前回／日別／3か月より前／写す画面／取り込み／自己ベスト／月ごとの1行を1つの部品に・推移のチップは1行・設計70）／2026-11-27b 過去分の取り込みの決めることを名前ごとに（1回決めると取り込む全部の日に効く・一覧に無い名前もセットが無くても種目にできる・前の名前の続きの行はその決め方に従う・16+16×10 は前を種目にしたら［セットにする］・前置き付きの名前は一覧の名前を候補に・【確認が必要な点】は日にもまとめにも入れず一覧の上に出す・設計62 改訂9）／2026-11-27a 0件で「手動で入れる」を押したら他の始め方を消す（種目の欄を開いている間は［← 始め方に戻る］1つ・閉じると3つに戻る）／2026-11-26i 数字の無い種目（実施のみ）のメモをその種目に付ける（Worker の karte_tr_ex_notes・exNote が真のときだけ・記録の画面の ✎・AI の下書き・読み取る・直す画面・日別・取り込みの決め方の文言は「「X」のメモにする」・設計67）／2026-11-26h AI の下書きを社内で重ねない（種目のメモ→その種目の1セット目のメモ・「nセット目：」→そのセットのメモ・入らない分は今どおり社内メモ・今日の流れから種目名と数字だけの行を外す・設計66）／2026-11-26g 説明の文を削る（挙動の説明・案内の帯は出さない・毎回は要らない注意は項目の横の「?」に畳む・取り込みの直後は「n種目を入れました」の短い通知・AI のボタンの直下に「外部のAI（Anthropic）へ送ります」の1行・健康の1行はカードの一覧の上に1回・設計65）／2026-11-26f 社内メモの上限を2,000→4,000字（画面と Worker を1つの値に・取り込みの1日分が本文16KB を超えるなら押す前に理由・設計63）・同じ文を2回書かない（社内メモ・お客様の欄に同じ行を重ねない・取り込みで同じ日の同じ社内メモを重ねない・設計64）／2026-11-26e AI の確認画面で押しても進まない（社内メモの2,000字超えを押す前に帯へ・押せない理由はボタンの上・入れられなかった理由は押したボタンのすぐ上・後ろに足すのカードを見える所へ・直したら理由を消す・読み取る経路も理由を帯へ）／2026-11-26d 取り込みの行き先を言う（「いまの記録（1種目）は消さずに後ろに足す・いまある種目には書き足さない」・入れた後に社内メモへ入れた行数・確認画面の文章の欄は「その日の社内メモに入れる文章」）／2026-11-26c 過去分の取り込み（共有プロンプトの出力を丸ごと貼る→日ごとに確かめて1日ずつ入れる・続きから）・注意することに取り込んだ体の注意（設計62 段3・改訂8）／2026-11-26b 指導の履歴に過去のまとめ（期間のブロック・まとめ待ちの月）・3か月より前の記録の上に月ごとの1行（設計62 段2）／2026-11-26a 記録と指導の履歴は直近3か月を1日ずつ・それより前は畳んで20回ずつ・推移と自己ベストは全期間（同点は早い日）・［編集］は押すたびに読み直す・過去の日付の前回はその日より前を読み足す（設計62 段1）／2026-11-25i お客様へは見出しの改行を残す（設計61 改訂2）／2026-11-25h 種目名は1行目に全幅（1字ずつ縦に折れない）・実施したを小さく／直す画面は変更なしでも保存で閉じる（送らない）／休憩タイマーを一旦出さない・1件以上は種目を足すだけ＋上に音声でセッションログを残す／保存した記録を直す（日別の記録の［編集］・設計58）・種目の行はつまみ左・全部✓右・小さく／同じ日まとめで写すときは同名でも結合しない・取り込みの日付は記録の画面の上の1行で知らせる・取り込みで記録の日付を変えるのは下書きが完全に空のときだけ・種目の候補は検索欄の直下に縦1列・開いた種目の見出しで閉じる・日付の案内・同じ日を1枚に・始め方の3つ・追加の取り込み（設計56）';
  var DRAFT_KEY = 'karte_draft_v1';
  //   この画面が必要とする Worker の版。古い Worker には新しい項目を送らない（黙って捨てられるため）
  var NEED_SCHEMA = 32;   // 32＝お客様に見える欄（設計35 C2・Codex 関門②：新しい画面×古い Worker で欄が session から切り離された）
  var SCHEMA_MSG = 'システムの更新中です。少し時間をおいて、カルテを開き直してから保存してください（入力はまだ保存されていません）。';
  function schemaOk(r) { return !!(r && typeof r.karteSchema === 'number' && r.karteSchema >= NEED_SCHEMA); }
  //   新しい鍵（doneOnly・assist・forced・drops）を使う保存だけが要求する版（設計38 I68）。全体の NEED_SCHEMA は 32 のまま
  //   ★サーバーの受付の切替（KARTE_TRAINING_EXT）が off／未許可なら Worker は 32 を返す＝取り込みのボタン・補助などの欄が消える
  var NEED_SCHEMA_EXT = 33;
  var EXT_SCHEMA_MSG = 'この形の保存（補助・無理やり・ドロップ・数字だけの種目）は、いまは使えません。入力は残っています。印を外せば保存できます（カルテを開き直すと使えるようになる場合があります）。';
  function exNoteOk() { return extOk() && cur.exNote === true; }
  //   設計103：Worker が文ごとの noteOk（トレーナーが読んで確かめたか）を受けるか。古い Worker は鍵が無い＝偽＝送らない
  function noteOkOn() { return cur.noteOkKey === true; }
  //   設計105：Worker が回数0（挙がらなかったセット・100×0）を受けるか。古い Worker・スイッチ off は鍵が無いか偽＝0 のセットを送らない
  function zeroOk() { return cur.zeroRep === true; }
  //   設計103：下書きに未確認（読み取り・取り込み・AI で入り、✎ を開いていない）の文があるか
  //   設計103：印を出すのは「お客様に見えます」を出している間だけ（未確認の文が残っていれば）
  function nqShow(o) { return cur.setNoteMember === true && !!o && !!o.nq && String(o.note || '').trim() !== ''; }
  //   数字の無い種目のメモの欄を開いて見せるか：書いてあれば開いたまま（設計67）。ただし未確認の印がある間は ✎ を押すまで閉じる
  function exNoteOpen(it) { return !!it.memoOpen || (String(it.note || '').trim() !== '' && !nqShow(it)); }
  function exNoteToggle(it) { if (it.fr) { delete it.fr; delete it.nq; it.memoOpen = true; return; }   // 設計104：札を開くと文の欄に戻る（確かめた＝未確認も外れる）
    if (nqShow(it)) { delete it.nq; it.memoOpen = true; return; } if (it.memoOpen || it.note) { it.memoOpen = false; } else it.memoOpen = true; }
  function anyNq(items) { return (items || []).some(function (it) { return (it.nq && String(it.note || '').trim()) || (it.sets || []).some(function (s) { return s.nq && String(s.note || '').trim(); }); }); }   // 設計67：数字の無い種目のメモを送ってよいか（偽なら今どおり社内メモへ）
  function extOk() { return typeof cur.trSchema === 'number' && cur.trSchema >= NEED_SCHEMA_EXT; }
  //   設計104：数字のある種目も種目のメモを持てるか（Worker が exNoteAll を返したときだけ。古い Worker は今どおり1セット目のメモ）
  function exNoteAllOk() { return exNoteOk() && cur.exNoteAll === true; }
  //   ---- 設計104（2026-12-13 オーナー決定）：読み取り・AI の文は「札」で記録の画面に入る。偽にすると今のカード・確認の画面に戻る（戻すときはこの1行）
  //     window.__KARTE_MEMO_FUDA は検査用の上書き（'on'｜'off'）。画面には切り替えを出さない
  var MEMO_FUDA = true;
  if (typeof window !== 'undefined' && (window.__KARTE_MEMO_FUDA === 'on' || window.__KARTE_MEMO_FUDA === 'off')) MEMO_FUDA = window.__KARTE_MEMO_FUDA === 'on';
  //   札＝{ t: 文, nq?: 1（未確認）, h?: 1（健康の言葉）}。セット・種目は o.fr が正本、o.note・o.nq は frSync だけが書く（I106 ①）
  function frMake(t, nq) { var c = { t: String(t == null ? '' : t).trim() }; if (nq) c.nq = 1; if (MEMO_HEALTH.test(c.t)) c.h = 1; return c; }
  function frSync(o) {
    if (!o || !Array.isArray(o.fr)) return;
    o.fr = o.fr.filter(function (c) { return c && String(c.t || '').trim() !== ''; });
    if (!o.fr.length) { delete o.fr; delete o.note; delete o.nq; return; }
    o.note = o.fr.map(function (c) { return String(c.t).trim(); }).join('・');
    if (o.fr.some(function (c) { return c.nq; })) o.nq = 1; else delete o.nq;
  }
  //   つないだ文 note を札に分ける。frx（組み立ての途中で足した断片）が note と同じなら断片ごと・違えば1枚
  function frOf(note, frx) {
    var n = String(note == null ? '' : note).trim(); if (!n) return [];
    var parts = Array.isArray(frx) ? frx.map(function (t) { return String(t == null ? '' : t).trim(); }).filter(Boolean) : [];
    return parts.length && parts.join('・') === n ? parts : [n];
  }
  //   組み立ての途中：断片を足す（note はつないだ文・frx は断片）
  function frAddX(o, t) { var base = Array.isArray(o.frx) ? o.frx : (String(o.note || '').trim() ? [String(o.note).trim()] : []); base.push(String(t).trim()); o.frx = base; o.note = base.join('・'); }
  function frFits(o, t) { return ((String(o.note || '').trim() ? String(o.note).trim() + '・' : '') + String(t).trim()).length <= 200; }
  //   注意すること・捨てるの札はメモリだけ（端末に残さない＝設計51・I106 ③）。鍵は今日の記録の下書きの鍵
  var fudaMem = {};
  function fudaMemOf(k) { var m = fudaMem[k]; if (!m) m = fudaMem[k] = { health: [], drop: [] }; return m; }
  var FUDA_BINS = [['memo', '社内メモ', 0], ['member', 'お客様へ', 1], ['todo', '次回までに', 1], ['health', '注意すること', 0], ['drop', '捨てる', 0]];
  var FUDA_LP_MS = 400, FUDA_SLOP_PX = 8;
  //   決定待ちの文を札にするときの文（名前らしい印＝伏せた文・I106 ④）。札の文を決めるのはここだけ
  function pendText(p) { return p && p.pii ? String(p.masked || '〇〇') : String((p && p.text) || '').trim(); }
  /**
   * 送る中身が新しい鍵を1つでも使っているか（I68）。★Worker と同じく「値ではなく鍵があるか」で決める
   *   （drops: [] でも使った扱い）。判定は payload の中身だけで行う（画面の状態や「取り込みから来たか」では決めない）
   */
  function usesExt(payload) {
    function has(o, k) { return !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k); }
    return ((payload && Array.isArray(payload.items)) ? payload.items : []).some(function (it) {
      return has(it, 'doneOnly') || (Array.isArray(it && it.sets) && it.sets.some(function (st) { return has(st, 'assist') || has(st, 'forced') || has(st, 'drops'); }));
    });
  }
  //   お客様に見える欄（設計35 C2）。版（32）で古い Worker への送信を止める。二重の守りとして、
  //     member を送ったのに応答に mnoteId が無ければ「お客様の欄は保存されていません」（欄は下書きに残す・セットは保存済み）
  //   日のタグ（お客様に見える・選ぶだけ）。社内メモのタグ（TAGS）とは別物
  var DAY_TAGS = ['全身', '上半身', '下半身', '脚', '尻', '背中', '胸', '肩', '腕', '体幹', '有酸素', 'ストレッチ'];
  var MEMBER_MAX = { message: 400, todo: 3, todoLen: 60, tags: 6 };
  /** お客様に見える欄を送る形にそろえる。空なら null（＝送らない） */
  function memberOf(m) {
    if (!m || typeof m !== 'object') return null;
    var message = String(m.message || '').trim().slice(0, MEMBER_MAX.message);
    var todo = (Array.isArray(m.todo) ? m.todo : []).map(function (x) { return String(x == null ? '' : x).trim().slice(0, MEMBER_MAX.todoLen); }).filter(Boolean).slice(0, MEMBER_MAX.todo);
    var tags = (Array.isArray(m.tags) ? m.tags : []).filter(function (x, i, a) { return DAY_TAGS.indexOf(x) >= 0 && a.indexOf(x) === i; }).slice(0, MEMBER_MAX.tags);
    if (!message && !todo.length && !tags.length) return null;
    return { message: message, todo: todo, tags: tags };
  }

  // ---------------------------------------------------------------- 固定表（鍵は worker/src/lib/karte-hearing.js と同じ・検査で一致を確かめる）
  var PURPOSES = [['diet', 'ダイエット'], ['bodymake', 'ボディメイク'], ['strength', '筋力アップ'], ['posture', '姿勢改善'],
    ['condition', 'コンディショニング'], ['stamina', '体力づくり'], ['health', '健康維持'], ['sports', '競技・大会']];
  var SLIM_AREAS = [['face', '顔・首'], ['arm', '二の腕'], ['chest', '胸'], ['belly', 'お腹'], ['waist', 'くびれ'],
    ['back', '背中'], ['hip', 'お尻'], ['thigh', '太もも'], ['calf', 'ふくらはぎ']];
  var REGIONS = [['neck', '首'], ['shoulder_r', '右肩'], ['shoulder_l', '左肩'], ['upper_back', '背中'], ['lower_back', '腰'],
    ['elbow_r', '右肘'], ['elbow_l', '左肘'], ['wrist_r', '右手首'], ['wrist_l', '左手首'],
    ['hip_r', '右股関節'], ['hip_l', '左股関節'], ['knee_r', '右膝'], ['knee_l', '左膝'],
    ['ankle_r', '右足首'], ['ankle_l', '左足首'], ['other', 'その他']];
  var TAGS = [['training', 'トレーニング'], ['meal', '食事'], ['life', '生活'], ['body', '体組成の変化']];
  var REASONS = [['snack_down', '間食が減った', 'meal'], ['protein_low', 'タンパク質が少ない', 'meal'], ['eating_out', '外食が多い', 'meal'],
    ['cut_too_much', '量を減らしすぎ', 'meal'], ['meal_irregular', '食事の時間が不規則', 'meal'],
    ['self_training_up', '自主トレが増えた', 'exercise'], ['cardio_up', '有酸素運動が増えた', 'exercise'],
    ['visit_gap', '来店の間隔が空いた', 'exercise'], ['steps_down', '日常の歩数が減った', 'exercise'],
    ['sleep_short', '睡眠が短い', 'life'], ['busy', '仕事が忙しい', 'life'], ['tired', '疲れが抜けない', 'life']];
  var REASON_GROUPS = [['meal', '食事'], ['exercise', '運動'], ['life', '睡眠と生活']];
  //   身体図の位置（前・後ろ。人の右＝図の左）
  var REGION_POS = { neck: ['f', 60, 40], shoulder_r: ['f', 30, 52], shoulder_l: ['f', 90, 52], elbow_r: ['f', 22, 80], elbow_l: ['f', 98, 80],
    wrist_r: ['f', 22, 102], wrist_l: ['f', 98, 102], hip_r: ['f', 48, 114], hip_l: ['f', 72, 114], knee_r: ['f', 48, 150], knee_l: ['f', 72, 150],
    ankle_r: ['f', 48, 184], ankle_l: ['f', 72, 184], upper_back: ['b', 60, 62], lower_back: ['b', 60, 98] };
  //   ---- 設計52：固定の種目の一覧（1つの表）。★オーナーが直すのはここだけ
  //     直し方：1行1種目 [正式名, 部位の鍵, [別名…]]。部位の鍵は chest・legs・back・shoulder・arm・core・other。
  //       ★今ある正式名の文字は変えない（過去の記録・前回の値が名前で結びついている）。
  //       ★別名は「その種目だけを指す語」に限る（AI の名前が別名に完全一致したら、確認画面で自動で正式名に置き換える）。
  //         ベンチ・フライ・腹筋のような広い語は別名にせず、下の EX_HINTS（もしかしての候補止まり）に書く（検査 N10 の禁止リスト）
  //       ★表の部位は、過去の記録の部位の表示・部位ごとの何日ぶりにも、さかのぼって効く
  var EXERCISE_TABLE = [
    ['ベンチプレス', 'chest', ['バーベルベンチプレス']],
    ['インクラインベンチプレス', 'chest', ['インクラインベンチ']],
    ['デクラインベンチプレス', 'chest', ['デクラインベンチ']],
    ['スミスマシンベンチプレス', 'chest', ['スミスベンチ']],
    ['ダンベルプレス', 'chest', ['ダンベルベンチプレス']],
    ['インクラインダンベルプレス', 'chest', []],
    ['チェストプレス', 'chest', ['マシンチェストプレス']],
    ['ダンベルフライ', 'chest', []],
    ['ペックフライ', 'chest', ['バタフライ', 'ペックデック', 'マシンフライ']],
    ['ケーブルクロスオーバー', 'chest', ['ケーブルフライ']],
    ['腕立て伏せ', 'chest', ['プッシュアップ', '腕立て']],
    ['ディップス', 'chest', ['ディップ']],
    ['ラットプルダウン', 'back', ['ラットプル', 'ラットプルダウンマシン']],
    ['懸垂', 'back', ['チンニング', 'プルアップ']],
    ['アシストプルアップ', 'back', ['アシスト懸垂', 'アシストチンニング']],
    ['シーテッドロウ', 'back', ['シーテッドロー', 'シーテッドローイング']],
    ['ケーブルロウ', 'back', ['ケーブルロー']],
    ['ベントオーバーロウ', 'back', ['ベントオーバーロー', 'ベントロウ']],
    ['ワンハンドロウ', 'back', ['ワンハンドロー', 'ワンハンドダンベルロウ']],
    ['Tバーロウ', 'back', ['Tバーロー']],
    ['バックエクステンション', 'back', ['ハイパーエクステンション']],
    ['プルオーバー', 'back', ['ダンベルプルオーバー']],
    ['ストレートアームプルダウン', 'back', []],
    ['シュラッグ', 'back', ['シュラッグス']],
    ['スクワット', 'legs', ['バーベルスクワット']],
    ['ワイドスクワット', 'legs', []],   // 設計104 改訂1（2026-12-13 オーナーのメモ）
    ['ゴブレットスクワット', 'legs', []],
    ['スミスマシンスクワット', 'legs', ['スミススクワット']],
    ['フロントスクワット', 'legs', []],
    ['ブルガリアンスクワット', 'legs', ['ブルガリアンスプリットスクワット', 'ブルガリ']],   // ブルガリ＝設計102 N9（2026-12-12 オーナー）
    ['ランジ', 'legs', ['フロントランジ']],
    ['ウォーキングランジ', 'legs', []],
    ['ステップアップ', 'legs', []],
    ['レッグプレス', 'legs', []],
    ['レッグエクステンション', 'legs', []],
    ['レッグカール', 'legs', ['ライイングレッグカール', 'シーテッドレッグカール']],
    ['ヒップスラスト', 'legs', ['バーベルヒップスラスト']],
    ['ヒップリフト', 'legs', ['グルートブリッジ']],
    ['デッドリフト', 'legs', ['バーベルデッドリフト']],
    ['ルーマニアンデッドリフト', 'legs', ['RDL']],
    ['スティッフレッグデッドリフト', 'legs', []],
    ['アダクション', 'legs', ['アダクター']],
    ['アブダクション', 'legs', ['アブダクター']],
    ['カーフレイズ', 'legs', []],
    ['ショルダープレス', 'shoulder', ['マシンショルダープレス']],
    ['ダンベルショルダープレス', 'shoulder', []],
    ['アーノルドプレス', 'shoulder', []],
    ['サイドレイズ', 'shoulder', ['ラテラルレイズ']],
    ['ケーブルサイドレイズ', 'shoulder', []],
    ['フロントレイズ', 'shoulder', []],
    ['リアレイズ', 'shoulder', []],
    ['リアデルトフライ', 'shoulder', ['リバースフライ']],
    ['アップライトロウ', 'shoulder', ['アップライトロー']],
    ['フェイスプル', 'shoulder', []],
    ['アームカール', 'arm', ['バーベルカール']],
    ['ダンベルカール', 'arm', []],
    ['ハンマーカール', 'arm', []],
    ['インクラインカール', 'arm', ['インクラインダンベルカール']],
    ['プリーチャーカール', 'arm', []],
    ['ケーブルカール', 'arm', []],
    ['トライセプスプレスダウン', 'arm', ['ケーブルプレスダウン']],
    ['スカルクラッシャー', 'arm', ['ライイングトライセプスエクステンション']],
    ['オーバーヘッドエクステンション', 'arm', ['フレンチプレス']],
    ['キックバック', 'arm', ['トライセプスキックバック']],
    ['ナローベンチプレス', 'arm', ['クローズグリップベンチプレス']],
    ['リストカール', 'arm', []],
    ['プランク', 'core', []],
    ['サイドプランク', 'core', []],
    ['クランチ', 'core', []],
    ['シットアップ', 'core', []],
    ['ケーブルクランチ', 'core', []],
    ['バイシクルクランチ', 'core', []],
    ['レッグレイズ', 'core', []],
    ['ハンギングレッグレイズ', 'core', []],
    ['アブローラー', 'core', ['腹筋ローラー']],
    ['ロシアンツイスト', 'core', []],
    ['ドローイン', 'core', []],
    ['デッドバグ', 'core', []],
    ['バードドッグ', 'core', []],
    ['マウンテンクライマー', 'core', []],
    ['バーピー', 'other', []],
    ['ケトルベルスイング', 'other', []],
    ['エアロバイク', 'other', []],
    ['トレッドミル', 'other', ['ランニングマシン']],
    ['ストレッチ', 'other', []],
    ['コンディショニング', 'other', []],   // 設計104 改訂1：モビリティ・ほぐし・ストレッチ・アップの行（M15）
    ['縄跳び', 'other', ['なわとび']]
  ];
  //   広い語・あいまいな語（別名にしない）→ もしかしての候補止まり（自動で置き換えない）
  var EX_HINTS = { 'ベンチ': ['ベンチプレス'], 'フライ': ['ダンベルフライ', 'ペックフライ'], '腹筋': ['シットアップ', 'クランチ'], 'ケトルベル': ['ケトルベルスイング'], 'バイク': ['エアロバイク'],
    '背筋': ['バックエクステンション'], '内転': ['アダクション'], '外転': ['アブダクション'], 'リアデルト': ['リアデルトフライ', 'リアレイズ'], 'プレスダウン': ['トライセプスプレスダウン'],
    'ブルガリアン': ['ブルガリアンスクワット'], 'ルーマニアン': ['ルーマニアンデッドリフト'], 'ゴブレット': ['ゴブレットスクワット'], 'スティッフレッグ': ['スティッフレッグデッドリフト'] };
  var EXERCISES = EXERCISE_TABLE.map(function (r) { return r[0]; });
  var EX_TABLE_PART = {}, EX_ALIAS = {};
  EXERCISE_TABLE.forEach(function (r) { EX_TABLE_PART[r[0]] = r[1]; r[2].forEach(function (a) { EX_ALIAS[a] = r[0]; }); });
  //   部位の鍵と表示名（鍵は worker/src/lib/karte-exercises.js の EXERCISE_PARTS・表の CHECK と同じ＝検査で一致を確かめる）
  var PART_KEYS = [['chest', '胸'], ['legs', '脚・尻'], ['back', '背中'], ['shoulder', '肩'], ['arm', '腕'], ['core', '体幹'], ['other', 'その他']];
  //   種目名からの推定（共有の一覧に部位が無いときだけ使う）。上から順に当てる（「ショルダープレス」「プレスダウン」「レッグレイズ」を胸・脚に取られないよう、胸は最後）
  var PART_RULES = [['core', /プランク|クランチ|腹筋|レッグレイズ|ドローイン|デッドバグ/],
    ['legs', /スクワット|レッグ|ランジ|ヒップ|デッドリフト|ブルガリアン|カーフ|アダクション|アブダクション/],
    ['back', /ラット|ロウ|懸垂|プルダウン|背筋|プルオーバー/],
    ['shoulder', /ショルダー|サイドレイズ|リアレイズ|フロントレイズ|アップライト/], ['arm', /カール|トライセプス|キックバック|プレスダウン/],
    ['chest', /ベンチ|チェスト|プレス|フライ|腕立て|ディップス/]];
  //   共有の種目の一覧（k_exercises）：名前 → 部位の鍵（null＝まだ分類していない）。トレーニングのタブを開くたびに読み直す
  var exMaster = {};
  var exTruncated = false;   // k_exercises が上限で切れている（画面に「一部だけ表示」と出す）
  var EX_NAME_MAX = 50;
  function exName(v) { return String(v == null ? '' : v).trim(); }   // Worker の normalizeExerciseName と同じ（前後の空白だけ・50字）
  var MEASURE = [
    ['weight_kg', '体重', 'kg', 0.1], ['body_fat_pct', '体脂肪率', '%', 0.1], ['skeletal_muscle_kg', '骨格筋量', 'kg', 0.1],
    ['lean_kg', '除脂肪量', 'kg', 0.1], ['body_water_l', '体水分量', 'L', 0.1], ['visceral_fat', '内臓脂肪', '', 1],
    ['waist_cm', 'ウエスト', 'cm', 0.1], ['hip_cm', 'ヒップ', 'cm', 0.1], ['chest_cm', '胸囲', 'cm', 0.1],
    ['arm_cm', '上腕', 'cm', 0.1], ['thigh_cm', '太もも', 'cm', 0.1]
  ];
  var METRICS = [['w', '体重', 'kg'], ['pbf', '体脂肪率', '%'], ['smm', '骨格筋量', 'kg'], ['waist', 'ウエスト', 'cm']];
  var COND = { good: '良い', normal: '普通', bad: '悪い' };
  var TABS = [['summary', '概要'], ['body', '体組成'], ['training', 'トレーニング'], ['notes', '指導の履歴'], ['contract', '契約・会員']];

  var cur = { customerId: '', name: '', tab: 'summary', root: null, body: null, summary: null };

  // ---------------------------------------------------------------- 見た目（固定の CSS。会員のデータは入れない）
  var CSS = [
    //   モック（承認済み）と同じ作り：ゴシック体・白いカード・角丸・下のタブ。
    //   色は2026-11-05 オーナー確定の配色（会員画面と共通）：地 #fafbfc・主ネイビー #243b66・淡 #edf2fb・注意はコーラル #bb4630／ピーチ #fff0ea
    //   （11-04 のグリーン版の値：主 0e6b5c・押下 0a5246・淡 e3f1ee）
    '#karteRoot{--k-acc:#243b66;--k-acc2:#1a2d50;--k-acc-l:#edf2fb;--k-gold:#b8965a;--k-gold-l:#f3ecdc;--k-cream:#fafbfc;--k-ground:#fafbfc;--k-ink:#1c2321;--k-sub:#5b6661;--k-line:#e7ebf0;--k-warn:#bb4630;--k-warn-l:#fff0ea;',
    'position:fixed;inset:0;z-index:9000;background:var(--k-ground);overflow:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;color:var(--k-ink);font-family:"Noto Sans JP",-apple-system,"Hiragino Kaku Gothic ProN",sans-serif;font-size:14px;line-height:1.6;}',
    '#karteRoot .k-wrap{max-width:520px;margin:0 auto;min-height:calc(100% + 2px);display:flex;flex-direction:column;}',
    '#karteRoot .k-head{background:#fff;color:var(--k-ink);padding:10px 14px;border-bottom:1px solid var(--k-line);}',
    '#karteRoot .k-head-row{display:flex;align-items:center;gap:10px;}',
    '#karteRoot .k-back{min-width:44px;min-height:44px;border:1px solid var(--k-line);background:#fff;color:var(--k-ink);border-radius:12px;font-size:18px;}',
    '#karteRoot .k-name{font-size:17px;font-weight:700;letter-spacing:.02em;}',
    '#karteRoot .k-meta{font-size:12px;color:var(--k-sub);margin-top:2px;}',
    '#karteRoot .k-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;}',
    '#karteRoot .k-chip-h{font-size:12px;padding:4px 10px;background:var(--k-acc-l);color:var(--k-acc);border-radius:999px;}',
    '#karteRoot .k-gtag{font-size:12px;padding:3px 10px;background:var(--k-gold-l);color:#6b5427;border-radius:999px;}',
    '#karteRoot .k-tabs{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));background:#fff;border-top:1px solid var(--k-line);position:sticky;bottom:0;z-index:2;padding:4px 4px calc(8px + env(safe-area-inset-bottom));margin-top:auto;}',
    //   ★設計55（2026-11-24 オーナー）：上にアイコン・下にラベル1行。14px では「トレーニ/ング」が2行に折れていた。文言は変えない
    '#karteRoot .k-tab{min-height:56px;padding:6px 2px 4px;border:none;background:transparent;font-size:11px;line-height:1.2;white-space:nowrap;color:var(--k-sub);border-top:3px solid transparent;font-family:inherit;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-width:0;}',
    '#karteRoot .k-tab svg{display:block;width:24px;height:24px;flex:none;}',
    '#karteRoot .k-tab-l{display:block;white-space:nowrap;}',
    '@media (max-width:360px){#karteRoot .k-tab{letter-spacing:-.06em;}}',
    '#karteRoot .k-tab.on{color:var(--k-acc);font-weight:700;border-top-color:var(--k-acc);}',
    '#karteRoot .k-body{padding:12px 14px 18px;display:flex;flex-direction:column;gap:10px;flex:1;}',
    '#karteRoot .k-card{background:#fff;border:1px solid #dde3ea;border-radius:14px;padding:12px;box-shadow:0 1px 3px rgba(28,35,33,.07);}',
    '#karteRoot .k-h{font-size:14px;font-weight:700;color:var(--k-ink);margin:0 0 8px;}',
    '#karteRoot .k-sub{font-size:12px;color:var(--k-sub);}',
    '#karteRoot .k-msg{font-size:13px;color:var(--k-sub);margin:6px 0;}',
    '#karteRoot .k-msg.bad{color:var(--k-warn);}',
    '#karteRoot .k-caution{background:var(--k-warn-l);border-radius:14px;padding:12px;}',
    '#karteRoot .k-caution .k-h{color:var(--k-warn);font-size:14px;}',
    '#karteRoot .k-btn{display:block;width:100%;min-height:44px;border:none;border-radius:10px;background:var(--k-acc);color:#fff;font-size:14px;font-weight:700;margin-top:4px;font-family:inherit;}',
    '#karteRoot .k-btn.out{background:#fff;color:var(--k-acc);border:1.5px solid var(--k-acc);font-weight:700;}',
    '#karteRoot .k-btn.out.k-danger{color:var(--k-warn);border-color:#e09a86;font-weight:500;}',
    '#karteRoot .k-btn:active{filter:brightness(.92);}',
    '#karteRoot .k-btn.small{display:inline-block;width:auto;min-height:44px;padding:0 14px;font-size:13px;margin:0;}',
    '#karteRoot .k-pill{min-height:44px;padding:0 12px;border-radius:999px;border:1px solid #8692a6;background:#fff;color:#3f4550;font-size:13px;font-family:inherit;}',
    '#karteRoot .k-pill.on{border:1.5px solid var(--k-acc);background:var(--k-acc);color:#fff;font-weight:700;}',
    '#karteRoot .k-pills{display:flex;flex-wrap:wrap;gap:8px;}',
    '#karteRoot .k-exblock{display:flex;flex-direction:column;gap:1px;min-width:0;}',
    '#karteRoot .k-exbname{font-weight:700;font-size:14px;line-height:1.4;overflow-wrap:anywhere;}',
    '#karteRoot .k-setline{font-size:13px;line-height:1.5;color:var(--k-sub,#5b6270);}',
    //   小片は1つの塊（inline-block）：塊と塊の間で折り返し、塊の中は1行に入る限り割らない。1行より長い塊だけ中で折り返す（横にはみ出さない・関門② 中）
    '#karteRoot .k-setp{display:inline-block;max-width:100%;overflow-wrap:anywhere;}',
    '#karteRoot .k-seg{display:flex;background:#ecedef;border-radius:10px;padding:3px;gap:2px;}',
    '#karteRoot .k-seg button{flex:1;min-height:44px;border:none;border-radius:8px;background:transparent;font-size:13px;color:#3f4550;font-family:inherit;}',
    '#karteRoot .k-seg button.on{background:#fff;color:var(--k-ink);font-weight:700;box-shadow:0 1px 2px rgba(0,0,0,.06);}',
    '#karteRoot .k-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}',
    '#karteRoot .k-grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}',
    '#karteRoot .k-num{font-weight:700;color:var(--k-ink);}',
    '#karteRoot .k-up{color:var(--k-warn);font-weight:700;} #karteRoot .k-down{color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--k-sub);margin-bottom:10px;}',
    '#karteRoot .k-field input,#karteRoot .k-field textarea,#karteRoot .k-field select{min-height:44px;border:1px solid #8692a6;border-radius:8px;padding:8px 10px;font-size:16px;font-family:inherit;color:var(--k-ink);background:#fff;box-sizing:border-box;width:100%;}',
    '#karteRoot .k-tag{font-size:11px;padding:3px 8px;border-radius:6px;background:var(--k-acc-l);color:var(--k-acc);}',
    '#karteRoot .k-flag{font-size:11px;padding:3px 8px;border-radius:6px;background:var(--k-warn-l);color:var(--k-warn);font-weight:500;}',
    '#karteRoot .k-flag.soft{background:#fbefd9;color:#7a4a06;}',
    '#karteRoot .k-flag.grey{background:#eeeeec;color:#3f4550;font-weight:400;}',
    '#karteRoot .k-tl{border-left:2px solid #d5d8de;margin-left:6px;padding-left:14px;display:flex;flex-direction:column;gap:14px;}',
    '#karteRoot .k-tl-item{position:relative;}',
    '#karteRoot .k-tl-dot{position:absolute;left:-21px;top:4px;width:12px;height:12px;border-radius:6px;background:var(--k-acc);}',
    '#karteRoot .k-bar{height:12px;border-radius:6px;background:#eeeeec;} #karteRoot .k-bar>div{height:12px;border-radius:6px;background:var(--k-acc);}',
    //   ★設計55：セットを消すボタンは全部の幅で ✎ の中（✎ の右 6px に × があると押し間違えて消えた）＝5列
    '#karteRoot .k-setrow{display:grid;grid-template-columns:22px 58px minmax(0,1fr) minmax(0,1fr) 44px;gap:6px;align-items:center;margin-bottom:6px;}',   // 設計78：✓ の列をやめた・設計93：前回の列（58px）を足して5列
    '#karteRoot .k-setnote{margin:-2px 0 8px 28px;}',
    '#karteRoot .k-nq{position:relative;}',
    '#karteRoot .k-nndot{display:inline-block;flex:none;width:10px;height:10px;border-radius:50%;background:#d97706;margin:0 2px;}',   // 設計104 改訂1：種目名を確かめていない
    '#karteRoot button.k-nmtap{background:none;border:0;padding:0;margin:0;text-align:left;font:inherit;color:inherit;min-height:44px;cursor:pointer;}',
    '#karteRoot .k-nmedit{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px;}',
    '#karteRoot .k-nmin{box-sizing:border-box;width:100%;min-height:44px;border:1px solid #8692a6;border-radius:10px;padding:0 10px;font-size:17px;font-weight:700;background:#fff;}',
    '#karteRoot .k-nmcand{display:block;width:100%;min-height:44px;text-align:left;padding:0 12px;border:1px solid #dfe3ea;border-radius:10px;background:#fff;font-size:16px;}',
    '#karteRoot .k-nq::after{content:"";position:absolute;top:3px;right:3px;width:9px;height:9px;border-radius:50%;background:#d97706;box-shadow:0 0 0 2px #fff;pointer-events:none;}',   // 設計103：未確認の文（橙の点・説明の文は足さない）
    //   ---- 設計104：札（見た目 32px・押せる 44px＝背景を真ん中 32px だけ塗る）・置き場（持ち上げている間だけ点線・指の下は淡い紺）
    '#karteRoot .k-fuda{display:inline-block;box-sizing:border-box;min-height:44px;margin:0 6px 0 0;padding:6px 12px;border:0;border-radius:12px;background:linear-gradient(#f2f3f5,#f2f3f5) center/100% calc(100% - 12px) no-repeat;color:var(--k-ink);font:inherit;font-size:14px;line-height:1.45;text-align:left;max-width:100%;overflow-wrap:anywhere;position:relative;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;vertical-align:top;}',
    '#karteRoot .k-fuda.k-nq::after{top:4px;right:-2px;}',
    '#karteRoot .k-fuda.k-fghost{opacity:.3;}',
    '#karteRoot .k-fuda.k-fedit{display:block;width:100%;padding:0;background:none;}',
    '#karteRoot .k-fuin{box-sizing:border-box;width:100%;min-height:44px;border:2px solid #37527e;border-radius:12px;padding:0 10px;font:inherit;font-size:16px;background:#edf2fb;color:var(--k-ink);}',
    '#karteRoot .k-fudafly{position:fixed;z-index:60;pointer-events:none;transform:translate(-50%,-120%) scale(1.05);box-shadow:0 6px 18px rgba(0,0,0,.25);background:#fff;border:1px solid #37527e;margin:0;}',
    '#karteRoot .k-fz.k-fzx,#karteRoot .k-fz.k-fzs{border-radius:10px;min-height:8px;margin:0 0 4px;}',
    '#karteRoot .k-fz.k-fzs{margin-left:49px;}',
    '#karteRoot .k-fztag{font-size:11px;color:#8a8f98;margin:2px 0 0;}',
    '#karteRoot .k-fzx:not(.k-fzhas)>.k-fztag{display:none;}',
    '#karteRoot .k-fudadrag .k-fzx:not(.k-fzhas)>.k-fztag{display:block;}',
    '#karteRoot .k-fudadrag .k-fz.k-fzok{outline:1px dashed #37527e;outline-offset:2px;}',
    '#karteRoot .k-fz.k-fzhot{background:#edf2fb;}',
    '#karteRoot .k-fbins{display:flex;flex-direction:column;gap:8px;margin:12px 0;}',
    '#karteRoot .k-fbin{border:1px solid #e3e5e8;border-radius:12px;padding:6px 10px;min-height:44px;box-sizing:border-box;}',
    '#karteRoot .k-fzcust{color:var(--k-warn);}',
    '#karteRoot .k-fbin-drop>.k-fztag{color:#c0392b;}',
    //   幅の狭い端末（380px 以下＝iPhone SE・mini を含む）：数字の欄を広く取る
    '@media (max-width:380px){#karteRoot .k-setrow{grid-template-columns:20px 50px minmax(0,1fr) minmax(0,1fr) 44px;gap:4px;} #karteRoot .k-setrow input{padding:0 6px;} #karteRoot .k-setnote{margin-left:24px;}}',
    '#karteRoot .k-setnote input{box-sizing:border-box;width:100%;min-height:44px;border:1px solid #8692a6;border-radius:10px;padding:0 10px;font-size:16px;background:#fff;}',
    '#karteRoot .k-setrow input{box-sizing:border-box;width:100%;min-width:0;min-height:44px;border:1px solid #8692a6;border-radius:10px;padding:0 10px;font-size:16px;}',
    //   ★設計55：種目の欄の決定ボタンは下の帯（.k-savebar）の中に置く（76px に浮かせると保存の帯の裏に隠れた・2026-11-24 実機）
    '#karteRoot .k-picker-go{margin:0;}',
    //   設計56：種目を探す欄の直下の候補（予測変換のような縦1列・1行44px以上・名前は左／部位は右に小さく・一致した文字は太字・選んだものに✓）
    '#karteRoot .k-suggest{background:#fff;border:1px solid #8692a6;border-top:none;border-radius:0 0 10px 10px;overflow:hidden;margin-top:-2px;}',
    '#karteRoot .k-sugrow{display:flex;align-items:center;gap:8px;width:100%;min-height:44px;padding:0 12px;border:0;border-top:1px solid var(--k-line);background:#fff;font-size:16px;font-family:inherit;color:var(--k-ink);text-align:left;}',
    '#karteRoot .k-sugrow:first-child{border-top:none;}',
    '#karteRoot .k-sugrow.on{background:var(--k-acc-l);}',
    '#karteRoot .k-sugrow:active{background:#e3e8ef;}',
    '#karteRoot .k-sugname{flex:1;min-width:0;}',
    '#karteRoot .k-sugname b{font-weight:700;color:var(--k-acc);}',
    '#karteRoot .k-sugpart{font-size:12px;color:var(--k-sub);white-space:nowrap;}',
    '#karteRoot .k-sugchk{flex:none;width:18px;text-align:center;color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-sugnew{color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-picker-go:disabled{opacity:.45;}',
    //   キーパッドが出ているあいだ（k-kb）：下のタブを隠す
    '#karteRoot.k-kb .k-tabs{display:none;}',
    '#karteRoot .k-accessory{position:sticky;bottom:0;z-index:5;display:flex;gap:8px;align-items:center;padding:6px 10px;background:#eef0ee;border-top:1px solid var(--k-line);}',
    '#karteRoot .k-accessory button{min-height:44px;min-width:64px;border:1px solid #8692a6;border-radius:10px;background:#fff;font-size:16px;font-family:inherit;color:var(--k-ink);}',
    '#karteRoot .k-accessory button.done{background:var(--k-acc);color:#fff;border-color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-rest-done{animation:kflash 0.6s ease-in-out 0s 6 alternate;}',
    '@keyframes kflash{from{background:#fff0ea;}to{background:#f7b7a3;}}',
    'html.karte-open,html.karte-open body{overflow:hidden;}',
    //   ★はみ出し対策（2026-11-04g・iPhone の LIFF で日付の欄がカードの右端を越えた）
    //     ・iOS の date/time 入力は固有の見た目と最小幅を持ち、width:100% でも親を越える＝appearance を外し、最小幅を0にする
    //     ・grid / flex の子は既定で「中身の最小幅」より縮まない＝min-width:0 を明示する
    //     ・長い英数字（種目名・メモ・URL）は途中で折り返す
    '#karteRoot{overflow-wrap:anywhere;word-wrap:break-word;}',
    '#karteRoot .k-field{min-width:0;}',
    '#karteRoot .k-field input,#karteRoot .k-field textarea,#karteRoot .k-field select{display:block;min-width:0;max-width:100%;}',
    '#karteRoot input[type=date],#karteRoot input[type=time]{-webkit-appearance:none;appearance:none;display:block;box-sizing:border-box;width:100%;min-width:0;max-width:100%;text-align:left;line-height:1.5;}',
    '#karteRoot input[type=date]::-webkit-date-and-time-value,#karteRoot input[type=time]::-webkit-date-and-time-value{text-align:left;margin:0;min-height:1.5em;}',
    '#karteRoot .k-grid2>*,#karteRoot .k-grid3>*{min-width:0;}',
    '#karteRoot .k-pill,#karteRoot .k-btn.small{max-width:100%;}',
    //   休憩の帯：数えていないとき（中身が空）は出さない。inline の display:none と二重に守る
    //   設計93：休憩の帯は画面の下の箱（.k-kpdock）の中・キーパッドの上（金の淡色）
    '#karteRoot .k-restbar{background:#f3ecdc;border-top:1px solid var(--k-line);padding:6px 8px;display:flex;align-items:center;gap:6px;margin:0;}',
    '#karteRoot .k-resttime{flex:none;min-width:84px;font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;color:#6b5427;}',
    '#karteRoot .k-restmid{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;font-size:11px;color:#6b5427;}',
    '#karteRoot .k-restprog{display:block;height:3px;background:#e6dcc4;border-radius:2px;overflow:hidden;} #karteRoot .k-restprog>i{display:block;height:3px;background:#b8965a;}',
    '#karteRoot .k-restbar .k-restbtn{flex:none;min-height:44px;min-width:0;padding:0 8px;margin:0;font-size:13px;}',
    //   設計93：自前の数字キーパッド（4段×4列・押せる高さ 48px・本物の button）
    '#karteRoot .k-kpdock{position:fixed;left:0;right:0;bottom:0;z-index:45;background:var(--k-line);}',
    '#karteRoot .k-kp{display:none;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;padding:6px 6px calc(8px + env(safe-area-inset-bottom));background:#e7ebf0;}',
    '#karteRoot.k-kp .k-kp{display:grid;}',
    '#karteRoot .k-kpkey{min-height:48px;border:0;border-radius:10px;background:#fff;color:var(--k-ink);font-size:22px;font-family:inherit;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1;-webkit-user-select:none;user-select:none;touch-action:manipulation;}',
    '#karteRoot .k-kpkey small{font-size:10px;font-weight:400;}',
    '#karteRoot .k-kpkey:disabled{opacity:.35;}',
    '#karteRoot .k-kpf{font-size:18px;font-weight:700;background:var(--k-acc-l);color:var(--k-acc);}',
    '#karteRoot .k-kpp{font-size:16px;font-weight:700;background:var(--k-acc);color:#fff;}',
    '#karteRoot .k-kpclose{font-size:15px;}',
    '#karteRoot .k-trform.k-kpform{padding-bottom:var(--k-dockh,0px);}',
    '#karteRoot.k-undoon .k-trform{padding-bottom:40px;} #karteRoot.k-undoon .k-trform.k-kpform{padding-bottom:calc(var(--k-dockh,0px) + 40px);}',   // 設計96：元に戻すの帯の分
    //   設計93 案1：今日の合計の帯（キーパッドの間は隠す＝見えるセットを増やす）・前回の列
    '#karteRoot .k-sumbar{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));background:var(--k-acc);color:#fff;border-radius:12px;padding:6px;margin:0 0 8px;}',
    '#karteRoot .k-sumbar>div{text-align:center;} #karteRoot .k-sumbar b{display:block;font-size:17px;line-height:1.2;} #karteRoot .k-sumbar span{font-size:11px;opacity:.85;}',
    '#karteRoot.k-kp .k-sumbar{display:none !important;}',
    //   設計95：一覧の合計の帯は1行の淡い帯（「540kg 総挙上量 ・ 3 セット」）。種目のページ（.k-pgmode）は上の紺の2つ並びのまま
    '#karteRoot .k-trform:not(.k-pgmode)>.k-sumbar{display:flex;align-items:baseline;gap:6px;background:#f0f3f7;color:var(--k-ink);border-radius:8px;padding:4px 10px;margin:0 0 6px;}',
    '#karteRoot .k-trform:not(.k-pgmode)>.k-sumbar>div{display:flex;align-items:baseline;gap:3px;text-align:left;}',
    '#karteRoot .k-trform:not(.k-pgmode)>.k-sumbar b{display:inline;font-size:13px;}',
    '#karteRoot .k-trform:not(.k-pgmode)>.k-sumbar span{font-size:11px;opacity:1;color:var(--k-sub);}',
    "#karteRoot .k-trform:not(.k-pgmode)>.k-sumbar>div+div::before{content:'・';font-size:11px;color:var(--k-sub);}",
    '#karteRoot .k-prevc{font-size:12px;color:var(--k-sub);line-height:1.25;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '#karteRoot .k-prevh{text-align:center;}',
    //   設計93：入力中は前回・自己ベストのカードを1行に（押すと開く）・セットのメモは ✎ の中（書いてあれば点）・元に戻すは上へ
    '#karteRoot .k-pgmini{display:none;}',
    '#karteRoot.k-kp .k-pgmini{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;min-height:32px;margin:0 0 6px;padding:0 10px;border:1px solid var(--k-line);border-radius:10px;background:#fff;color:var(--k-acc);font-size:13px;font-family:inherit;text-align:left;}',
    '#karteRoot .k-pgminit{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '#karteRoot.k-kp .k-pginfo:not(.k-pgopen){display:none;}',
    '#karteRoot .k-setpen{position:relative;}',
    '#karteRoot .k-setpen.k-hasnote::after{content:"";position:absolute;top:5px;right:5px;width:7px;height:7px;border-radius:4px;background:var(--k-acc);}',
    '#karteRoot .k-restbar:empty{display:none !important;}',
    '#karteRoot.k-entry .k-head,#karteRoot.k-entry .k-tabs{display:none;}',
    '#karteRoot .k-entryhead{background:var(--k-acc);color:#fff;padding:10px 14px;display:flex;align-items:center;gap:10px;position:sticky;top:0;z-index:4;}',
    '#karteRoot .k-entryhead .k-back{color:#fff;background:transparent;border:1px solid rgba(255,255,255,.55);border-radius:12px;}',
    '#karteRoot .k-entrytitle{font-size:16px;font-weight:700;} #karteRoot .k-entrysub{font-size:12px;opacity:.85;}',
    '#karteRoot .k-savebar{position:sticky;bottom:0;z-index:3;background:#fff;border-top:1px solid var(--k-line);margin:10px -14px -18px;padding:10px 14px calc(10px + env(safe-area-inset-bottom));}',
    '#karteRoot.k-kb .k-savebar{position:static;}',
    '#karteRoot .k-entrytext{position:relative;min-height:44px;}',
    '#karteRoot .k-dateover{position:absolute;inset:0;opacity:0;width:100%;height:100%;min-height:44px;border:0;}',
    //   設計55：記録の画面の保存は見出しの右上。日付の入力欄は日付の文字の部分だけ（保存・タイトルを覆わない）。上下は 44px になるよう外へ広げる
    '#karteRoot .k-hsave{flex:none;min-height:44px;min-width:76px;padding:0 14px;border:none;border-radius:10px;background:#fff;color:var(--k-acc);font-size:15px;font-weight:700;font-family:inherit;}',
    '#karteRoot .k-hsave:active{filter:brightness(.92);}',
    '#karteRoot .k-hsave:disabled{opacity:.6;}',
    '#karteRoot .k-sumsend{flex:none;min-height:44px;padding:0 8px;margin-right:4px;border:none;background:transparent;color:#5b6661;font-size:12px;font-family:inherit;white-space:nowrap;}',
    '#karteRoot .k-sumsend[aria-pressed="true"]{color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-sumsend[hidden]{display:none;}',
    '#karteRoot .k-sumask{display:flex;flex-direction:column;gap:10px;}',   // 設計111 改訂4：保存の前の一言（下から・2つのボタン）
    '#karteRoot .k-sumaskq{font-size:16px;font-weight:700;color:var(--k-ink);padding:4px 0 2px;}',
    '#karteRoot .k-sumask .k-btn{min-height:48px;font-size:16px;margin-top:0;}',
    '#karteRoot .k-datehit{position:relative;display:inline-block;white-space:nowrap;}',
    '#karteRoot .k-datehit .k-dateover{inset:-14px -6px;width:auto;height:auto;}',
    '#karteRoot .k-btn.k-btn-line{background:#fff;color:var(--k-acc);border:1px solid var(--k-acc);min-height:44px;margin:0 0 10px;}',
    '#karteRoot .k-excol{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;width:100%;min-height:48px;background:#fff;border:1px solid #dde3ea;box-shadow:0 1px 3px rgba(28,35,33,.07);border-radius:12px;padding:6px 12px;margin-bottom:10px;font-family:inherit;color:var(--k-ink);}',
    //   2026-11-25 オーナー：種目名が1字ずつ縦に折れていた（名前・印・部位・セット数・右のボタンが1行で幅を取り合っていた）→ 名前は1行目に全幅・印などは2行目で折らない
    '#karteRoot .k-exname{flex:1 1 100%;min-width:0;overflow-wrap:anywhere;line-height:1.35;}',
    '#karteRoot .k-excol>span:not(.k-exname),#karteRoot .k-exhead>span:not(.k-exname){flex:none;white-space:nowrap;}',
    '#karteRoot .k-exhead{flex:1;min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-height:44px;border:0;background:transparent;padding:0;font-family:inherit;color:inherit;text-align:left;}',   // 設計56：開いた種目の見出し（押すと閉じる）
    '#karteRoot .k-addset{display:block;width:100%;min-height:44px;border:1px dashed var(--k-acc);border-radius:10px;background:#fff;color:var(--k-acc);font-size:14px;font-family:inherit;margin-top:4px;}',
    '#karteRoot .k-pick{display:flex;flex-direction:column;gap:8px;width:100%;text-align:left;font-family:inherit;font-size:14px;color:var(--k-ink);}',
    '#karteRoot .k-pick.on{border:2px solid var(--k-acc);}',
    '#karteRoot .k-hclamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;}',
    '#karteRoot .k-dayrow{display:flex;justify-content:space-between;align-items:center;width:100%;min-height:44px;border:0;background:transparent;padding:0;font-family:inherit;font-size:14px;color:var(--k-ink);}',
    '#karteRoot .k-daycard.focus{border-color:var(--k-acc);}',
    '#karteRoot input:focus,#karteRoot textarea:focus,#karteRoot select:focus{outline:none;border-color:var(--k-acc) !important;box-shadow:0 0 0 3px rgba(36,59,102,.18);}',
    //   2026-12-08e：focus が効かない端末で［次へ］の打つ先（印の欄）を、フォーカスのある見た目にする（アンカーの欄は普通の見た目）
    '#karteRoot input.k-kpcur{outline:none;border-color:var(--k-acc) !important;box-shadow:0 0 0 3px rgba(36,59,102,.18);} #karteRoot.k-kpv input[data-kp]:focus:not(.k-kpcur){border-color:#8692a6 !important;box-shadow:none;}',
    '#karteRoot .k-link{font-weight:700;}',
    '#karteRoot .k-memo{box-sizing:border-box;width:100%;border:1px solid #8692a6;border-radius:10px;padding:10px;font-size:16px;font-family:inherit;line-height:1.6;resize:vertical;background:#fff;color:var(--k-ink);}',
    '#karteRoot .k-admin{background:#f0f3f7;border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:10px;margin-top:6px;}',
    '#karteRoot .k-headrow{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:-10px 0 2px;}',
    '#karteRoot .k-link{min-height:44px;padding:0 2px 0 8px;border:none;background:transparent;color:var(--k-acc);font-size:13px;font-family:inherit;white-space:nowrap;}',
    '#karteRoot .k-caution .k-link{color:var(--k-warn);}',
    '#karteRoot .k-rtg{min-height:44px;padding:0 14px;border-radius:999px;border:1px solid #8692a6;background:#fff;color:#3f4550;font-size:13px;font-family:inherit;}',
    '#karteRoot .k-rtg[aria-pressed=true]{border:1.5px solid var(--k-acc);background:var(--k-acc-l);color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-note-hint{font-size:12px;color:var(--k-warn);background:var(--k-warn-l);border-radius:8px;padding:6px 10px;margin-bottom:10px;}',
    //   設計65：項目の横の「?」（タップ領域 44px・見た目は 22px の丸）。開いたときだけ説明を作る
    '#karteRoot .k-qrow{display:flex;align-items:center;gap:2px;}',
    //   設計83：メモのタブ［社内｜お客様へ（見えます）］（44px・社内＝灰／お客様へ＝ネイビー）・開いていないタブの「入力あり」
    '#karteRoot .k-mtabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;}',
    '#karteRoot .k-mtab{min-height:44px;border-radius:10px;border:1px solid #c9d1dc;background:#fff;color:var(--k-sub);font-size:14px;font-weight:700;font-family:inherit;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 6px;}',
    '#karteRoot .k-mtab.on{background:#f0f3f7;color:var(--k-ink);border-color:#8692a6;}',
    '#karteRoot .k-mtab.mem{color:var(--k-acc);}',
    '#karteRoot .k-mtab.mem.on{background:var(--k-acc);color:#fff;border-color:var(--k-acc);}',
    //   設計95：メモのカードは下げて控えめに。ボタンは文字12px・枠は淡く。見た目のチップは高さ30px の疑似要素＝押せる高さ44px はボタンのまま
    '#karteRoot .k-quiet{margin-top:28px;}',
    '#karteRoot .k-quiet .k-mtab,#karteRoot .k-quiet .k-pill,#karteRoot .k-quiet .k-voicelog{position:relative;isolation:isolate;background:transparent;border:0;font-size:12px;font-weight:400;color:var(--k-sub);}',
    "#karteRoot .k-quiet .k-mtab::before,#karteRoot .k-quiet .k-pill::before,#karteRoot .k-quiet .k-voicelog::before{content:'';position:absolute;left:0;right:0;top:7px;bottom:7px;z-index:-1;border:1px solid #dde3ea;border-radius:8px;background:#fff;}",
    '#karteRoot .k-quiet .k-pill::before{border-radius:999px;}',
    '#karteRoot .k-quiet .k-mtab.mem{color:var(--k-acc);}',   // 関門②中：選んでいないお客様へのタブも紺の文字（社内＝灰と見分ける）
    '#karteRoot .k-quiet .k-pill.on,#karteRoot .k-quiet .k-mtab.on{background:transparent;border:0;color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-quiet .k-pill.on::before,#karteRoot .k-quiet .k-mtab.on::before{background:#e8edf5;border-color:#b9c6da;}',
    '#karteRoot .k-quiet .k-mtab.on:not(.mem){color:var(--k-ink);}',   // 社内を選んだときは灰（元の .k-mtab.on と同じ色の考え方）
    '#karteRoot .k-quiet .k-mtab.on:not(.mem)::before{background:#f0f3f7;border-color:#8692a6;}',
    '#karteRoot .k-quiet .k-mtab.mem.on{color:#fff;}',
    '#karteRoot .k-quiet .k-mtab.mem.on::before{background:var(--k-acc);border-color:var(--k-acc);}',   // ★お客様へを選んだときの紺は残す（社内＝灰／お客様＝紺で取り違えない・設計35 C2）
    '#karteRoot .k-mtabdot{font-size:11px;font-weight:700;color:#fff;background:#c2410c;border-radius:999px;padding:1px 6px;white-space:nowrap;}',
    '#karteRoot .k-impin{display:flex;gap:6px;align-items:flex-start;}',
    '#karteRoot .k-impin>textarea{flex:1;min-width:0;}',
    '#karteRoot .k-impside{flex:none;display:flex;flex-direction:column;align-items:center;gap:4px;}',
    '#karteRoot .k-impside .k-attach{width:56px;min-height:56px;padding:0;font-size:12px;line-height:1.3;white-space:pre-line;}',
    '#karteRoot .k-qrow>:first-child{flex:1;min-width:0;}',
    '#karteRoot .k-q{flex:none;width:44px;height:44px;min-height:44px;padding:0;margin:0;border:0;background:transparent;display:inline-flex;align-items:center;justify-content:center;font-family:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;}',
    '#karteRoot .k-q span{display:inline-block;width:22px;height:22px;box-sizing:border-box;border-radius:50%;border:1.5px solid #8692a6;color:#5b6661;font-size:13px;font-weight:700;line-height:19px;text-align:center;background:#fff;}',
    '#karteRoot .k-q[aria-expanded=true] span{background:var(--k-acc);border-color:var(--k-acc);color:#fff;}',
    '#karteRoot .k-qbody{font-size:13px;line-height:1.7;color:var(--k-ink);background:#f3f5f8;border-radius:10px;padding:8px 10px;margin:2px 0 4px;white-space:pre-wrap;text-align:left;font-weight:400;}',
    '#karteRoot .k-edhint{margin:0 0 8px;}',
    '#karteRoot .k-toast{font-size:14px;font-weight:700;color:var(--k-acc);background:var(--k-acc-l);border-radius:10px;padding:8px 10px;margin:0 0 8px;}',
    //   ---- 設計38：メモから取り込む・補助/無理やり/ドロップ/実施
    //   畳んだ種目の行（設計78：「全部✓」「実施した」はやめた）
    '#karteRoot .k-lprow{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;}',
    //   設計81：記録の画面の「一覧 ⇄ 種目のページ」。ページの間はフォームのほかの子を隠す（スクロールの入れ物は #karteRoot の1つのまま）
    '#karteRoot .k-trform:not(.k-pgmode)>.k-expage{display:none;}',
    '#karteRoot .k-trform.k-pgmode>:not(.k-expage){display:none !important;}',   // 設計96：ページの間は紺の合計の帯も隠す（合計は見出しの下の白いカードの .k-pgsum）
    '#karteRoot .k-trform.k-pgmode{overflow-x:clip;}',
    '#karteRoot:has(.k-trform.k-pgmode) .k-wrap:not(.k-wide)>.k-entryhead{display:none;}',   // スマホ：ページの間は上の見出しを隠す（iPad は残す）
    '#karteRoot .k-excard{display:flex;flex-direction:column;align-items:stretch;gap:2px;width:100%;min-height:60px;background:#fff;border:1px solid #dde3ea;box-shadow:0 1px 3px rgba(28,35,33,.07);border-radius:12px;padding:8px 12px;margin:0;font-family:inherit;color:var(--k-ink);text-align:left;}',
    '#karteRoot .k-excard.k-exwarn{background:#fff7f4;border-color:#f5c9bb;}',
    '#karteRoot .k-excardtop{display:flex;align-items:center;gap:8px;}',
    '#karteRoot .k-excardtop .k-exname{flex:1 1 auto;min-width:0;font-weight:700;font-size:15px;}',
    '#karteRoot .k-excardtop>span:not(.k-exname){flex:none;white-space:nowrap;}',
    '#karteRoot .k-go{color:var(--k-sub);font-size:18px;line-height:1;}',
    '#karteRoot .k-excard .k-setcnt{color:var(--k-ink);font-weight:700;margin-right:6px;}',
    '#karteRoot .k-exline .k-excard{flex:1;min-width:0;}',
    //   ★2026-12-04d：帯はカードの列の幅に収める（左右の負の margin をやめた）。負の margin で k-body の余白まで広げると、上の .k-trform.k-pgmode の
    //     overflow-x:clip がフォームの幅で切る＝帯の左右の余白 14px が消え、右端の「1/3」が切れていた（Android・Galaxy Fold の実機）。box-sizing も明示（index.html の * に頼らない）
    '#karteRoot .k-pghead{box-sizing:border-box;background:var(--k-acc);color:#fff;padding:10px 14px;display:flex;align-items:center;gap:10px;position:sticky;top:0;z-index:4;margin:0 0 10px;border-radius:12px;}',
    '#karteRoot .k-wide .k-pghead{position:static;}',   // iPad：上の見出し（保存）が残るので sticky にしない
    '#karteRoot .k-pgback{flex:none;min-height:44px;padding:0 10px;color:#fff;background:transparent;border:1px solid rgba(255,255,255,.55);border-radius:12px;font-size:15px;font-family:inherit;white-space:nowrap;}',
    '#karteRoot .k-pgtitle{flex:1;min-width:0;display:flex;align-items:center;gap:6px;}',
    '#karteRoot .k-pgname{min-width:0;font-size:16px;font-weight:700;line-height:1.3;overflow-wrap:anywhere;}',
    '#karteRoot .k-pgno{flex:none;font-size:13px;opacity:.9;font-variant-numeric:tabular-nums;}',
    '#karteRoot .k-pginfo{display:flex;flex-direction:column;gap:4px;margin-bottom:10px;}',
    //   設計96：種目のページの合計は見出しの下の白いカードの2行目。一覧の淡い1行（設計95）と同じ形（値 13px 太字・名前 11px 灰・「・」）
    '#karteRoot .k-pgsum{display:flex;align-items:baseline;gap:6px;color:var(--k-ink);}',
    '#karteRoot .k-pgsum>div{display:flex;align-items:baseline;gap:3px;} #karteRoot .k-pgsum b{font-size:13px;} #karteRoot .k-pgsum span{font-size:11px;color:var(--k-sub);}',
    "#karteRoot .k-pgsum>div+div::before{content:'・';font-size:11px;color:var(--k-sub);}",
    '#karteRoot .k-pgprev{font-size:14px;color:var(--k-acc);}',
    '#karteRoot .k-pgbest{font-size:13px;color:var(--k-sub);}',
    '#karteRoot .k-pgnav{display:flex;gap:8px;margin-top:18px;}',
    '#karteRoot .k-pgnav button{flex:1;min-width:0;min-height:52px;border-radius:12px;border:1px solid var(--k-acc);background:#fff;color:var(--k-acc);font-family:inherit;font-size:15px;font-weight:700;line-height:1.25;padding:4px 10px;}',
    '#karteRoot .k-pgnav button small{display:block;font-size:11px;font-weight:400;color:var(--k-sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '#karteRoot .k-pgnav .k-pgprevbtn{text-align:left;}',
    '#karteRoot .k-pgnav .k-pgnextbtn{text-align:right;}',
    '#karteRoot .k-pgnav .k-pgend{background:var(--k-acc);color:#fff;text-align:center;}',
    '#karteRoot .k-pgnav .k-pgend small{color:rgba(255,255,255,.8);}',
    '#karteRoot .k-pgnav button:disabled{border-color:#d3d9e1;color:#b3bac4;}',
    '#karteRoot .k-sw{position:relative;border-radius:12px;margin-bottom:10px;}',   // 設計79：左へ滑らせて消す行の包み（余白は包みが持つ）
    '#karteRoot .k-sw.k-setsw{border-radius:10px;margin-bottom:6px;}',
    '#karteRoot .k-sw>.k-swdel{position:absolute;top:0;left:0;right:0;bottom:0;border-radius:inherit;background:var(--k-warn);color:#fff;font-weight:700;font-size:14px;display:flex;align-items:center;justify-content:flex-end;padding-right:16px;opacity:0;pointer-events:none;}',
    '#karteRoot .k-sw.k-swiping>.k-swdel{opacity:1;}',
    '#karteRoot .k-sw.k-swarmed>.k-swdel{background:#9c3522;}',
    '#karteRoot .k-sw>.k-swfg{position:relative;touch-action:pan-y;margin-bottom:0;}',   // ★縦のスクロールは残し、横の動きだけ画面へ渡す
    '#karteRoot .k-swbtn{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:44px;min-height:44px;margin:0 -8px;padding:0;border:0;background:transparent;font-family:inherit;}',   // 設計79：押せる範囲は 44px・見た目は小さな印
    '#karteRoot .k-swmark{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:13px;background:var(--k-acc-l);color:var(--k-acc);font-size:14px;font-weight:700;}',
    '#karteRoot .k-exrest{flex:1;min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-height:44px;border:0;background:transparent;padding:0;font-family:inherit;color:inherit;text-align:left;}',
    '#karteRoot .k-exrest>span{flex:none;white-space:nowrap;}',
    '#karteRoot .k-undo{position:fixed;left:12px;right:12px;z-index:46;display:flex;align-items:center;gap:8px;box-sizing:border-box;height:32px;background:#2a2f36;color:#fff;border-radius:8px;padding:0 4px 0 12px;box-shadow:0 2px 8px rgba(0,0,0,.2);}',   // 設計79：5秒・設計96：一番下（キーパッドの上）に細く（見た目 32px）
    '#karteRoot .k-undotext{flex:1;min-width:0;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '#karteRoot .k-undogo{flex:none;min-height:44px;margin:-6px 0;padding:0 10px;border:0;border-radius:8px;background:transparent;color:#ffd58a;font-weight:700;font-size:12px;font-family:inherit;}',   // 設計96：押せる高さ 44px は保つ（上下に 6px はみ出す・透明）
    '#karteRoot .k-sheet{position:fixed;left:0;right:0;top:0;height:100%;z-index:50;display:flex;flex-direction:column;justify-content:flex-end;background:rgba(20,26,36,.35);}',   // 設計79：種目の切り替えの検索（下から）
    '#karteRoot .k-sheetbox{background:#fff;border-radius:16px 16px 0 0;max-height:82%;overflow:auto;padding:12px 14px calc(12px + env(safe-area-inset-bottom));box-sizing:border-box;}',
    '#karteRoot .k-sheetbox .k-picker{margin-top:0;background:#fff;border:0;padding:0;}',
    '#karteRoot .k-sheetx{min-width:44px;min-height:44px;border:0;background:transparent;font-size:20px;color:var(--k-sub);font-family:inherit;}',
    //   設計80：種目を足す（全画面のシート・案B）。高さは placeSheet が見える範囲に合わせる。スクロールは候補の一覧（.k-addlist）だけ
    '#karteRoot.k-sheeton{overflow:hidden;}',
    '#karteRoot .k-sheetbox.k-full{max-height:none;height:100%;border-radius:0;padding:0;display:flex;flex-direction:column;overflow:hidden;background:var(--k-ground);}',
    '#karteRoot .k-addhead{display:flex;align-items:center;gap:6px;padding:4px 6px 4px 14px;background:var(--k-acc);color:#fff;flex:none;}',
    '#karteRoot .k-addtitle{flex:1;min-width:0;font-weight:700;font-size:15px;}',
    '#karteRoot .k-addtog{display:flex;align-items:center;gap:6px;font-size:12px;min-height:44px;white-space:nowrap;}',
    '#karteRoot .k-addtog input{width:20px;height:20px;margin:0;}',
    '#karteRoot .k-adddone{flex:none;min-height:36px;min-width:60px;padding:0 12px;border:0;border-radius:10px;background:#fff;color:var(--k-acc);font-size:14px;font-weight:700;font-family:inherit;}',
    '#karteRoot .k-addhead .k-addx{color:#fff;font-size:22px;}',
    '#karteRoot .k-addlimit:empty{display:none;}',
    '#karteRoot .k-addlimit{flex:none;margin:8px 14px 0;padding:8px 10px;border-radius:10px;background:var(--k-warn-l);color:var(--k-warn);font-size:13px;font-weight:700;}',
    '#karteRoot .k-addpk{flex:1;min-height:0;display:flex;flex-direction:column;}',
    '#karteRoot .k-addsearch{flex:none;padding:8px 14px;display:flex;flex-direction:column;gap:6px;}',
    '#karteRoot .k-addback{align-self:flex-start;min-height:44px;padding:0 4px;border:0;background:transparent;color:var(--k-acc);font-size:14px;font-family:inherit;}',
    '#karteRoot .k-addtabs{flex:none;display:flex;gap:4px;overflow-x:auto;padding:2px 14px 8px;}',
    '#karteRoot .k-addtab{flex:none;min-height:44px;padding:0 14px;border-radius:999px;border:1px solid #8692a6;background:#fff;color:#3f4550;font-size:14px;font-family:inherit;}',
    '#karteRoot .k-addtab.on{background:var(--k-acc);color:#fff;border-color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-addlist{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:0 14px 14px;}',
    '#karteRoot .k-addgrid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}',
    '#karteRoot .k-addbig{position:relative;min-height:64px;border-radius:12px;border:1px solid #c9d1dc;background:#fff;font-family:inherit;font-size:15px;color:var(--k-ink);text-align:left;padding:8px 12px;line-height:1.3;}',
    '#karteRoot .k-addbig small{display:block;font-size:11px;color:var(--k-sub);}',
    '#karteRoot .k-addbig.on{border:2px solid var(--k-acc);background:var(--k-acc-l);}',
    '#karteRoot .k-addbig.on::after{content:"✓";position:absolute;right:10px;top:8px;color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-sugline{display:flex;align-items:stretch;border-top:1px solid var(--k-line);} #karteRoot .k-sugline:first-child{border-top:0;}',
    '#karteRoot .k-sugline .k-sugrow{flex:1;min-width:0;border-top:0;}',
    '#karteRoot .k-sugmore{flex:none;min-width:44px;min-height:44px;border:0;background:#fff;font-size:18px;color:var(--k-sub);font-family:inherit;}',
    '#karteRoot .k-sugin{font-size:11px;color:#8a6d00;white-space:nowrap;}',   // D6：長押しで iPhone の文字選択・メニューを出さない
    '#karteRoot .k-lprow input,#karteRoot .k-lprow textarea,#karteRoot .k-lprow select{-webkit-user-select:text;user-select:text;-webkit-touch-callout:default;}',   // ★入力欄は今までどおり選べる・打てる
    '#karteRoot .k-exline{display:flex;align-items:center;gap:6px;margin-bottom:10px;}',   // 2026-11-25 オーナー：つまみは左・全部✓は右・どちらも小さく（行の高さに伸ばさない）
    '#karteRoot .k-exline .k-excol{margin-bottom:0;flex:1;min-width:0;}',
    '#karteRoot .k-allchk{flex:none;min-width:44px;min-height:44px;padding:0 6px;border-radius:10px;border:1px solid var(--k-acc);background:var(--k-acc-l);color:var(--k-acc);font-size:12px;font-weight:700;font-family:inherit;white-space:nowrap;}',
    '#karteRoot .k-donechk{flex:none;min-width:48px;min-height:48px;padding:0 8px;border-radius:10px;font-size:13px;font-weight:700;font-family:inherit;white-space:nowrap;background:#fff;color:#5b6661;border:1px solid #8692a6;}',
    '#karteRoot .k-donechk[aria-pressed=true]{background:#243b66;color:#fff;border-color:#243b66;}',
    '#karteRoot .k-frommemo{font-size:11px;padding:2px 8px;border-radius:999px;background:var(--k-gold-l);color:#6b5427;white-space:nowrap;}',
    '#karteRoot .k-marks{margin:-2px 0 6px 28px;font-size:12px;color:var(--k-acc);font-weight:700;}',
    '#karteRoot .k-extrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;}',
    '#karteRoot .k-extrow input{width:88px !important;}',
    '#karteRoot .k-setrow.k-droprow{grid-template-columns:22px minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) 44px;margin:6px 0 0;}',
    '#karteRoot .k-dropadd{min-height:44px;padding:0 14px;border-radius:10px;border:1px dashed var(--k-acc);background:#fff;color:var(--k-acc);font-size:14px;font-family:inherit;margin-top:6px;}',
    //   2026-12-04d 案A：✎ の［補助 ＿回］［無理やり］［ドロップ＋］を1行に（360px の幅でも折れない大きさ・狭すぎれば折り返す＝はみ出さない）
    '#karteRoot .k-extone{gap:6px;}',
    '#karteRoot .k-extone input{width:64px !important;}',
    '#karteRoot .k-extone .k-rtg,#karteRoot .k-extone .k-dropadd{padding:0 10px;margin-top:0;}',
    '#karteRoot .k-imp textarea{font-size:16px;}',
    '#karteRoot .k-impcard{display:flex;flex-direction:column;gap:8px;}',
    '#karteRoot .k-impcard .k-imptext{white-space:pre-wrap;background:var(--k-cream);border:1px solid var(--k-line);border-radius:10px;padding:8px 10px;font-size:14px;}',
    '#karteRoot .k-impbtns{display:flex;flex-direction:column;gap:8px;}',
    '#karteRoot .k-impbtns .k-btn{margin:0;}',
    '#karteRoot .k-impcard input[type=text]{box-sizing:border-box;width:100%;min-height:44px;border:1px solid #8692a6;border-radius:10px;padding:0 10px;font-size:16px;background:#fff;font-family:inherit;}',
    //   ---- 設計74 タブレット（iPad の縦・横）：★既存の行は1文字も変えない。足すのは 768px 以上の @media の中か、狭い画面では作らない新しいクラス（k-side・k-col・k-2col・k-wide）だけ（検査 T1）
    '#karteRoot .k-side{display:none;}',
    '@media (min-width:768px){#karteRoot .k-wrap.k-wide{max-width:1120px;--k-sidew:clamp(300px,30vw,380px);}}',
    '@media (min-width:768px){#karteRoot .k-wide .k-body:not(.k-2col){box-sizing:border-box;width:100%;max-width:680px;margin:0 auto;}}',
    '@media (min-width:768px){#karteRoot .k-wide .k-body.k-2col{display:grid;grid-template-columns:var(--k-sidew) minmax(0,1fr);gap:10px 16px;align-items:start;}}',
    '@media (min-width:768px){#karteRoot .k-wide .k-2col>.k-col{display:flex;flex-direction:column;gap:10px;min-width:0;}}',
    '@media (min-width:768px){#karteRoot .k-wide .k-2col>:not(.k-col):not(.k-side):not(.k-trform){grid-column:1/-1;}}',
    '@media (min-width:768px){#karteRoot .k-wide .k-2col>.k-trform{grid-column:2;grid-row:1;min-width:0;}}',
    '@media (min-width:768px){#karteRoot .k-wide .k-2col>.k-side{display:flex;flex-direction:column;gap:10px;min-width:0;grid-column:1;grid-row:1;position:sticky;top:76px;max-height:calc(100vh - 96px);overflow:auto;}}',
    '@media (min-width:768px){#karteRoot .k-wide .k-2col .k-savebar{margin:10px 0 -18px;}}',
    '#karteRoot .k-bhrow{display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;border-top:1px solid var(--k-line);}',
    '#karteRoot .k-bhrow:first-child{border-top:0;}',
    '#karteRoot .k-bhlab{display:block;width:100%;min-height:44px;border:0;background:none;margin:0;padding:4px 4px 4px 0;text-align:left;font-family:inherit;font-size:12px;color:var(--k-sub);line-height:1.3;min-width:0;cursor:pointer;}',   // 設計89：行の名前＝畳む・開くのボタン（片手で押せる44px）
    '#karteRoot .k-bhchev{font-size:10px;color:var(--k-sub);margin-left:auto;padding-right:2px;}',
    '#karteRoot .k-bhrow.shut{min-height:44px;}',
    '#karteRoot .k-bhrow.shut .k-bhnm{color:var(--k-sub);font-weight:500;}',
    '#karteRoot .k-bhshut{display:flex;align-items:center;gap:8px;color:var(--k-sub);font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;}',
    '#karteRoot .k-bhnm{display:flex;align-items:center;gap:4px;color:var(--k-ink);font-weight:700;white-space:nowrap;}',
    '#karteRoot .k-bhhv{font-variant-numeric:tabular-nums;color:var(--k-ink);min-height:16px;white-space:nowrap;}',
    '#karteRoot .k-bhval{font-weight:700;}',
    '#karteRoot .k-bhcw{position:relative;touch-action:pan-y;min-width:0;}',
    '#karteRoot .k-bhcw svg{display:block;width:100%;height:auto;overflow:visible;}',
    '#karteRoot .k-bhdates{display:grid;grid-template-columns:80px minmax(0,1fr);}',
    '#karteRoot .k-bhnote{font-size:11px;color:var(--k-sub);margin-top:4px;}',
    //   設計90：種目ごとの推移（体成分の履歴の部品に、左の欄を 104px・長い種目名は折り返す）
    '#karteRoot .k-eh{display:flex;flex-direction:column;gap:8px;}',
    '#karteRoot .k-eh .k-bhrow,#karteRoot .k-eh .k-bhdates{grid-template-columns:104px minmax(0,1fr);}',
    '#karteRoot .k-eh .k-bhnm{white-space:normal;overflow-wrap:anywhere;align-items:flex-start;font-size:12px;}',
    '#karteRoot .k-eh .k-bhrow.agg .k-bhnm{font-weight:700;}',
    '#karteRoot .k-ehkey{flex:none;width:8px;height:8px;border-radius:50%;margin-top:4px;}',
    '#karteRoot .k-ehkey.agg{border-radius:2px;}',
    '#karteRoot .k-eh .k-bhshut{gap:2px 10px;flex-wrap:wrap;padding:4px 0;}',   // 関門②：狭い端末でも帯の値を黙って切らない（1つの値の途中では折らない）
    '#karteRoot .k-ehstar,#karteRoot .k-eh .k-trbest{color:#8a6d36;}',
    '#karteRoot .k-eh .k-trbest,#karteRoot .k-ehmax{font-size:11px;white-space:normal;}',
    '#karteRoot .k-ehsec{font-size:11px;color:var(--k-sub);font-weight:700;padding:8px 0 2px;border-top:1px solid var(--k-line);}',
    '#karteRoot .k-ehsec+.k-bhrow,#karteRoot .k-ehbox>.k-bhrow:first-child{border-top:0;}',
    '#karteRoot .k-ehseg{display:flex;background:#ecedef;border-radius:10px;padding:3px;gap:2px;}',
    '#karteRoot .k-ehseg button{flex:1;min-height:44px;border:none;border-radius:8px;background:transparent;font-size:13px;color:#3f4550;font-family:inherit;}',
    '#karteRoot .k-ehseg button.on{background:#fff;color:var(--k-ink);font-weight:700;box-shadow:0 1px 2px rgba(0,0,0,.06);}',
    '#karteRoot .k-ehparts{flex-wrap:nowrap;overflow-x:auto;gap:6px;scrollbar-width:none;}',
    '#karteRoot .k-ehparts .k-pill{flex:none;}',
    '#karteRoot .k-ehmode{display:flex;align-items:center;gap:8px;flex:1;min-width:0;}',
    '#karteRoot .k-ehmlab{flex:none;font-size:12px;color:var(--k-sub);}',
    '#karteRoot .k-ehmode .k-ehseg{flex:1;}',
    '#karteRoot .k-ehmode .k-ehseg button{font-size:12px;}',
    '#karteRoot .k-ehlegend{font-size:11px;}',
    //   ---- 設計97（2026-12-10 オーナー決定）：記録の画面を Hevy の寸法と並びに（TR_LAYOUT='single' のときだけ付く印 .k-hv・.k-hvform・.k-hvhead の下にだけ置く＝'pages' の見た目は変えない）
    //     色は TOKOWAKA の紺（塗り --hv-navy・押した瞬間 --hv-navy2・文字と枠 --hv-navy-l）。地は白・面は薄い灰。押せる高さ 44px は保つ（見た目 41px は疑似要素・内側の枠で）
    '#karteRoot.k-hv{--hv-navy:#1b2a47;--hv-navy2:#13203a;--hv-navy-l:#37527e;--hv-surf:#f2f3f5;--hv-line:#e3e5e8;--hv-sub:#8a8f98;--hv-red:#c8463a;}',
    '#karteRoot .k-entryhead.k-hvhead{background:#fff;color:var(--k-ink);border-bottom-width:1px;border-bottom-style:solid;border-bottom-color:var(--hv-line);min-height:64px;box-sizing:border-box;}',
    '#karteRoot .k-entryhead.k-hvhead .k-back{color:var(--k-ink);background:transparent;border:0;font-size:20px;}',
    '#karteRoot .k-entryhead.k-hvhead .k-entrytitle{font-size:17px;font-weight:500;}',
    '#karteRoot .k-entryhead.k-hvhead .k-entrysub{color:var(--hv-sub);opacity:1;}',
    '#karteRoot .k-entryhead.k-hvhead .k-hsave{background-color:var(--hv-navy);color:#fff;font-weight:500;}',
    '#karteRoot .k-entryhead.k-hvhead .k-hsave:active{background-color:var(--hv-navy2);filter:none;}',
    '#karteRoot .k-trform.k-hvform:not(.k-pgmode)>.k-sumbar{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start;gap:0;background:#fff;color:var(--k-ink);border-radius:0;border-bottom-width:1px;border-bottom-style:solid;border-bottom-color:var(--hv-line);padding:2px 0 12px;margin:0 0 2px;}',
    '#karteRoot .k-trform.k-hvform:not(.k-pgmode)>.k-sumbar>div{display:flex;flex-direction:column-reverse;align-items:flex-start;gap:2px;text-align:left;}',
    '#karteRoot .k-trform.k-hvform:not(.k-pgmode)>.k-sumbar b{display:block;font-size:16px;font-weight:400;line-height:1.3;}',
    '#karteRoot .k-trform.k-hvform:not(.k-pgmode)>.k-sumbar span{font-size:12px;color:var(--hv-sub);opacity:1;}',
    "#karteRoot .k-trform.k-hvform:not(.k-pgmode)>.k-sumbar>div+div::before{content:none;}",
    '#karteRoot .k-sw.k-hvsw{border-radius:0;margin:0;border-bottom-width:1px;border-bottom-style:solid;border-bottom-color:var(--hv-line);}',
    '#karteRoot .k-hvex{background:#fff;padding:12px 0 14px;}',
    '#karteRoot .k-hvex.k-exwarn{background:#fff7f4;}',
    '#karteRoot .k-hvexh{display:flex;align-items:center;gap:8px;min-height:44px;}',
    '#karteRoot .k-hvname{flex:1 1 auto;min-width:0;font-size:19px;font-weight:700;color:var(--hv-navy-l);line-height:1.3;overflow-wrap:anywhere;}',
    '#karteRoot .k-hvmore{flex:none;width:44px;min-width:44px;height:44px;min-height:44px;margin:0 -10px 0 0;padding:0;border:0;background:transparent;color:var(--hv-sub);font-size:22px;font-weight:700;font-family:inherit;line-height:1;}',
    '#karteRoot .k-hvchips{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:6px 0 8px;}',
    //   チップ：押せる高さ 44px・見た目は上下 1.5px を透かした 41px の灰の面（select にも効くよう背景のグラデーションで描く）
    '#karteRoot .k-hvchip{box-sizing:border-box;height:44px;min-height:44px;padding:0 12px;border:0;border-radius:12px;background-color:transparent;background-image:linear-gradient(transparent 1.5px,var(--hv-surf) 1.5px,var(--hv-surf) calc(100% - 1.5px),transparent calc(100% - 1.5px));color:var(--k-ink);font-size:15px;font-family:inherit;-webkit-appearance:none;appearance:none;}',
    '#karteRoot .k-hvchip.k-hvon{color:var(--hv-navy-l);font-weight:700;background-color:transparent;background-image:linear-gradient(transparent 1.5px,#e3e9f3 1.5px,#e3e9f3 calc(100% - 1.5px),transparent calc(100% - 1.5px));}',
    '#karteRoot .k-hvdone{font-size:13px;color:var(--hv-sub);}',
    '#karteRoot .k-setrow.k-hvhd,#karteRoot .k-setrow.k-hvrow{grid-template-columns:41px minmax(0,1fr) 75px 75px 44px;gap:8px;margin:0;}',
    '#karteRoot .k-setrow.k-hvhd{font-size:13px;color:var(--hv-sub);margin:0 0 2px;}',
    '#karteRoot .k-setrow.k-hvhd>span{text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '#karteRoot .k-setrow.k-hvhd>span:first-child{text-align:left;}',
    '#karteRoot .k-setrow.k-hvrow{min-height:54px;}',
    '#karteRoot .k-hvex .k-sw.k-setsw{margin:0;border-radius:10px;}',
    '#karteRoot .k-hvno{box-sizing:border-box;height:41px;border-radius:10px;background-color:var(--hv-surf);display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:700;color:var(--k-ink);}',
    '#karteRoot .k-hvprev{font-size:15px;color:var(--hv-sub);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    //   重さ・回数の欄：押せる高さ 44px・見た目は内側の枠で 41px（outline-offset）・中央 17px。打っている欄は紺の 2px（フォーカス・印の欄 k-kpcur）
    '#karteRoot .k-setrow.k-hvrow input{box-sizing:border-box;width:75px;height:44px;min-height:44px;border:0 !important;outline:1px solid var(--hv-line);outline-offset:-1.5px;border-radius:10px;background:transparent;padding:0 4px;font-size:17px;text-align:center;box-shadow:none !important;}',
    '#karteRoot .k-setrow.k-hvrow input::placeholder{font-size:13px;color:#b3b7be;}',
    '#karteRoot:not(.k-kpv) .k-setrow.k-hvrow input:focus,#karteRoot .k-setrow.k-hvrow input.k-kpcur{outline:2px solid var(--hv-navy-l);outline-offset:-2px;}',
    '#karteRoot .k-hvpen{position:relative;isolation:isolate;box-sizing:border-box;width:44px;min-width:44px;height:44px;min-height:44px;padding:0;border:0;background:transparent;color:var(--hv-sub);font-size:16px;font-family:inherit;}',
    "#karteRoot .k-hvpen::before{content:'';position:absolute;left:1.5px;right:1.5px;top:1.5px;bottom:1.5px;z-index:-1;border-radius:10px;background-color:var(--hv-surf);}",
    '#karteRoot .k-hvpen.k-hvon{color:var(--hv-navy-l);} #karteRoot .k-hvpen.k-hvon::before{background:#e3e9f3;}',
    '#karteRoot .k-hvadd{display:block;box-sizing:border-box;width:100%;height:46px;min-height:46px;margin:8px 0 0;border:0;border-radius:12px;background-color:var(--hv-surf);color:var(--k-ink);font-size:16px;font-family:inherit;}',
    '#karteRoot .k-hvadd:active,#karteRoot .k-hvadd.k-press{background-color:var(--hv-line);}',
    '#karteRoot .k-trform.k-hvform .k-addopen{height:46px;min-height:46px;margin:14px 0 0;border:0;border-radius:12px;background-color:var(--hv-navy);color:#fff;font-size:16px;font-weight:400;}',
    '#karteRoot .k-trform.k-hvform .k-addopen:active{background-color:var(--hv-navy2);}',
    '#karteRoot .k-hvfoot{display:flex;gap:10px;margin:10px 0 0;}',
    '#karteRoot .k-trform.k-hvform .k-hvfoot>button{flex:1;min-width:0;height:46px;min-height:46px;margin:0;border:0;border-radius:12px;background-color:var(--hv-surf);color:var(--k-ink);font-size:15px;font-weight:400;font-family:inherit;padding:0 8px;}',
    '#karteRoot .k-trform.k-hvform .k-hvfoot>.k-trdiscard{color:var(--hv-red);border:0;}',
    '#karteRoot .k-hvmenu{display:flex;flex-direction:column;margin:0 -14px;}',
    '#karteRoot .k-hvmenu>button{display:block;width:100%;min-height:64px;border:0;border-top-width:1px;border-top-style:solid;border-top-color:var(--hv-line);background:#fff;text-align:left;padding:0 20px;font-size:16px;color:var(--k-ink);font-family:inherit;}',
    '#karteRoot .k-hvmenu>button:first-child{border-top:0;}',
    '#karteRoot .k-hvmenu>.k-hvdel{color:var(--hv-red);}',
    //   キーパッド（4列のまま）：地は薄い灰・キー 52px 角丸 12・右の列は濃い灰・［次へ］は紺の ✓
    '#karteRoot.k-hv .k-kp{background-color:var(--hv-surf);padding:8px 8px calc(8px + env(safe-area-inset-bottom));gap:6px;}',
    '#karteRoot.k-hv .k-kpkey{min-height:52px;border-radius:12px;font-size:22px;}',
    '#karteRoot.k-hv .k-kpf,#karteRoot.k-hv .k-kpclose{background-color:var(--hv-line);color:var(--k-ink);font-size:18px;}',
    '#karteRoot.k-hv .k-kpclose{font-size:14px;}',
    '#karteRoot.k-hv .k-kpp{background-color:var(--hv-navy);color:#fff;font-size:22px;}',
    //   設計97：押した瞬間に色を一瞬変える（iPhone は震えないので見た目で知らせる・k-press は 120ms）
    '#karteRoot .k-kpkey:active,#karteRoot .k-kpkey.k-press{filter:brightness(.85);}',
    '#karteRoot.k-hv .k-kpp:active,#karteRoot.k-hv .k-kpp.k-press{background-color:var(--hv-navy2);filter:none;}',
  ].join('\n');
  function ensureStyle() {
    if (document.getElementById('karteStyle')) return;
    var st = document.createElement('style'); st.id = 'karteStyle'; st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ---------------------------------------------------------------- 道具
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'style') e.style.cssText = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else if (k.indexOf('on') === 0) e[k] = attrs[k];
      else e.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs, text) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) e.setAttribute(k, String(attrs[k]));
    if (text != null) e.textContent = String(text);
    return e;
  }
  function label(tbl, key) { for (var i = 0; i < tbl.length; i++) if (tbl[i][0] === key) return tbl[i][1]; return key; }
  function today() { var t = new Date(Date.now() + 9 * 3600000); return t.toISOString().slice(0, 10); }
  function newReqId() {
    try { if (window.crypto && crypto.randomUUID) return 'k' + crypto.randomUUID().replace(/-/g, ''); } catch (e) {}
    return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  function fmtDate(ms) { if (!ms) return ''; var t = new Date(Number(ms) + 9 * 3600000); return (t.getUTCMonth() + 1) + '/' + t.getUTCDate() + ' ' + String(t.getUTCHours()).padStart(2, '0') + ':' + String(t.getUTCMinutes()).padStart(2, '0'); }
  function md(d) { var p = String(d || '').split('-'); return p.length === 3 ? (+p[1]) + '/' + (+p[2]) : String(d || ''); }
  function msg(text, bad) { return el('p', { class: 'k-msg' + (bad ? ' bad' : ''), text: text }); }
  //   設計65：[項目][?] の行。? を押すと直下に説明を開く（もう一度で閉じる）。説明は開いている間だけ DOM にある（ダイアログは使わない）
  //   設計83：host を渡すと説明はそこへ開く（? が狭い列にあるとき・取り込みの欄の右）
  function helpRow(node, help, cls, host) {
    var box = el('div', { class: 'k-qwrap' + (cls ? ' ' + cls : '') }), body = null;
    var b = el('button', { type: 'button', class: 'k-q', 'aria-label': '説明', 'aria-expanded': 'false', onclick: function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      if (body) { if (body.parentNode) body.parentNode.removeChild(body); body = null; b.setAttribute('aria-expanded', 'false'); return; }
      body = el('div', { class: 'k-qbody', role: 'note', text: help }); (host || box).appendChild(body); b.setAttribute('aria-expanded', 'true');
    } }, [el('span', { 'aria-hidden': 'true', text: '?' })]);
    box.appendChild(el('div', { class: 'k-qrow' }, [typeof node === 'string' ? el('span', { text: node }) : node, b]));
    return box;
  }
  var UNDO_MS = 5000;   // 設計79：元に戻すが画面の下に出ている時間
  var SW_START_PX = 12, SW_RATIO = 1.5, SW_EDGE_PX = 20, SW_DONE = 0.5;   // 設計79：左へ滑らせて消す（横 12px 超・横が縦の1.5倍超・端 20px は使わない・幅の半分超で消す）
  //   設計81：記録の画面の「一覧 ⇄ 種目のページ」。ページの出入り 250ms・左の端から右へ幅の 1/3 を越えて離すと一覧へ
  var PG_NAV_MS = 250, PG_NAV_EASE = 'cubic-bezier(.2,.8,.2,1)', PG_EDGE_BACK = 1 / 3, PG_BACK_PEEK = 30;
  //   設計81：ちょい見せ（行を少し左へ動かして「滑らせて消せる」を見せる）。端末ごとに3回まで・1秒待つ・幅の 1/3・0.35/0.30/0.35秒
  var HINT_KEYS = { row: 'trSwipeHint.v1', set: 'trSetSwipeHint.v1' };
  var HINT_MAX = 3, HINT_DELAY_MS = 1000, HINT_DIST = 1 / 3, HINT_SP = [350, 300, 350];
  var TOAST_MS = 3500;   // 設計65：取り込んだ直後の短い通知が消えるまで
  //   見出しの右に小さなリンク（「編集 ›」「体組成へ ›」）。押せる高さは 44px 取る（2026-11-05 整理：概要は読むだけ・書くのはリンクの先）
  function headRow(title, linkText, onclick, cls) {
    return el('div', { class: 'k-headrow' }, [el('div', { class: 'k-h', style: 'margin:0;', text: title }),
      linkText ? el('button', { type: 'button', class: 'k-link' + (cls ? ' ' + cls : ''), text: linkText, onclick: onclick }) : null]);
  }
  function card(title, kids, cls) { return el('div', { class: cls || 'k-card' }, [title ? el('div', { class: 'k-h', text: title }) : null].concat(kids || [])); }
  //   name：サーバーが返した表示名（k_training・k_notes・k_summary の author_name）。あればそれを使い、無いときだけ名簿 → 「トレーナー」
  //     ★2026-12-04 本番の不具合：カルテを開いた時点で名簿（state._allTrainers）は読まれていない（読むのは未登録客の予約枠の画面だけ）＝全部「トレーナー」に落ちていた
  function trainerName(id, name) {
    if (id && typeof name === 'string' && name.trim()) return name.trim();
    var list = (window.state && state._allTrainers) || [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i].name;
    return id ? 'トレーナー' : '';
  }
  //   記録者の1行（日別の記録・指導の履歴・直近の指導で同じ）：サーバーの表示名 → 名簿 → 「トレーナー」・空なら「不明」。直した人は出さない（記録者は最初に保存した人）
  function recorderText(id, name) { return '記録者 ' + (trainerName(id, name) || '不明'); }
  function r1(x) { return Math.round(Number(x) * 10) / 10; }
  var ERR = {
    EX_NOTE_CLIENT: 'この記録には種目のメモがあるため、この画面では直せません。カルテを開き直してから直してください。',   // 設計104
    NO_CONSENT: '健康情報の同意が記録されていません。先に「同意を記録」してください。',
    CONFLICT: 'ほかの人が先に更新しました。画面を開き直して最新の内容を確認してください。',
    RATE_LIMITED: '短い時間に保存が続いたため、少し時間をおいてください。',
    BODY_NOT_READY: '体組成の記録を利用できません。しばらくしてから開き直してください（続くときはオーナーへ）。',
    BAD_STATE: 'この記録はできません（退会・再入会の順序、または取り消せるのは最後の記録だけです）。',
    FORBIDDEN: 'この操作の権限がありません。', NOT_FOUND: '見つかりませんでした。', REQ_REUSED: '送信が重なりました。開き直してください。',
    TOTAL_SETS: '1回の記録は合計60セットまでです。',
    KARTE_OFF: 'カルテは一時停止中です。', TOO_LARGE: '入力が長すぎます。', BAD_REQUEST: '入力を確認してください。',
    EXISTS: 'この記録には、すでにお客様に見える欄があります。「お客様の見え方」から直してください。',
    STALE: 'ログインの更新が必要です。LINE から開き直してください（入力内容は端末に残っています）。',
    EX_LIMIT: '種目の登録は500件までです。',
    HEALTH_IMPORT_OFF: '体の注意の取り込みはいまは止めています。',
    NO_CRYPTO: 'この端末では送れません（暗号の機能が使えません）。別の端末で開いてください。',
    TRAINING_EXT_OFF: 'この形の保存はまだ使えません（補助・無理やり・ドロップ・数字だけの種目）。入力は残っています。印を外せば保存できます。'
  };
  function errText(r) { return (r && ERR[r.code]) || ('うまくいきませんでした（' + ((r && (r.code || r.detail)) || '通信') + '）'); }

  // ---------------------------------------------------------------- 通信
  function post(body) {
    return fetch(EDGE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return { success: false, code: 'BAD_RESPONSE' }; }); });
  }
  function kRead(action, params) {
    var body = { action: action, idToken: idToken };
    for (var k in params) body[k] = params[k];
    if (action === 'k_training') body.zeroRep = true;   // 設計105：回数0（挙がらず）を読める画面（Worker は鍵のある要求にだけ回数0のセットを返す）
    return post(body).then(function (r) {
      if (r && r.code === 'UNAUTHORIZED') {
        var fresh = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : '';
        if (fresh && fresh !== idToken) { idToken = fresh; body.idToken = fresh; return post(body); }
      }
      return r;
    });
  }
  // 書き込み：reqId は呼ぶ側が「保存1回」につき1つ作って渡す。draft は退避用（読み直して戻す）
  //   ★送る前に手元のトークンの発行時刻を見る。9分を超えていたら送らずに取り直す（Worker は10分超を 401 で断る＝I46・2026-11-06）
  function kWrite(action, params, reqId, draft) {
    adoptFreshToken();
    if (tokenNeedsRefresh()) return reauth(draft);
    var body = { action: action, idToken: idToken, clientReqId: reqId };
    for (var k in params) body[k] = params[k];
    //   設計105：直しは常に（回数0のある回を消さない画面）・今日の保存は回数0のセットを送るときだけ（それ以外の中身は今までと1字も変えない）
    if (action === 'k_editTraining' || (action === 'k_addTraining' && (body.items || []).some(function (it) { return (it.sets || []).some(function (st) { return st.reps === 0; }); }))) body.zeroRep = true;
    return post(body).then(function (r) {
      if (r && r.code === 'UNAUTHORIZED') {
        var fresh = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : '';
        if (fresh && fresh !== idToken) { idToken = fresh; body.idToken = fresh; return post(body).then(function (r2) { return Promise.resolve(handleStale(r2, draft)).then(doneWrite); }); }
        return handleStale(r, draft);
      }
      return doneWrite(r);
    });
  }
  //   新しいトークンで書けた＝読み直しの印を消す（次にトークンが古くなったら、また1回だけ読み直せる）
  function doneWrite(r) { if (r && r.success) { try { sessionStorage.removeItem(REAUTH_KEY); } catch (e) {} } return r; }
  //   ---- トークンの鮮度（画面の側の見積もり。最終の判定は Worker）
  var TOKEN_REFRESH_S = 3540;         // 59分。Worker の上限（KARTE_LIMITS.TOKEN_MAX_AGE_S=3600・決定0142）より1分早く取り直す
  var REAUTH_KEY = 'karte_reauth';    // 読み直し済みの印（sessionStorage・中身は印を付けた時刻）
  var REAUTH_TTL = 10 * 60 * 1000;    // 印が効くのは10分（それより前の印は無いものとして扱う）
  function adoptFreshToken() {
    try { var f = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : ''; if (f && f !== idToken) idToken = f; } catch (e) {}
  }
  /** 送るトークンの iat（秒）。読めなければ null（＝画面では判定しない・送って Worker に任せる） */
  function tokenIat() {
    try {
      //   LIFF が持っているトークンが送るものと同じなら、LIFF の読み解きを使う
      if (window.liff && typeof liff.getDecodedIDToken === 'function' && liff.getIDToken && liff.getIDToken() === idToken) {
        var dd = liff.getDecodedIDToken();
        if (dd && typeof dd.iat === 'number') return dd.iat;
      }
    } catch (e) {}
    try {
      var p = String(idToken || '').split('.');
      if (p.length !== 3) return null;
      var s = p[1].replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      var o = JSON.parse(atob(s));
      return (o && typeof o.iat === 'number') ? o.iat : null;
    } catch (e) { return null; }
  }
  function reauthMarked() {
    try {
      var v = Number(sessionStorage.getItem(REAUTH_KEY) || 0), age = Date.now() - v;
      if (v > 0 && age >= 0 && age < REAUTH_TTL) return true;
      if (v > 0 && age < 0) sessionStorage.removeItem(REAUTH_KEY);   // ★未来の時刻（時計を戻した等）は無効にして消す＝印が永久に効かない
      return false;
    } catch (e) { return false; }
  }
  /**
   * 送る前に取り直すか。★読み直したばかり（印が効いている）なら画面では判定しない＝そのまま送る
   *   （端末の時計が進んでいると、新しいトークンでも古く見えて読み直しが止まらないため。判定は Worker の 401 に任せる）
   */
  function tokenNeedsRefresh() {
    var iat = tokenIat();
    if (iat == null || reauthMarked()) return false;
    return (Date.now() / 1000 - iat) > TOKEN_REFRESH_S;
  }
  //   ★トークンが古い（発行から10分超）＝入力を退避して取り直す。読み直しても同じなら、開き直しを案内
  function handleStale(r, draft) {
    if (!r || r.code !== 'UNAUTHORIZED') return r;
    return reauth(draft);
  }
  //   取り直し：入力を端末に退避 → LINE からいったんログアウト → 読み直し（liff.init が新しいトークンを取る）
  //     ★logout は LINE アプリの外（PC 等の外部ブラウザ）だけ。LINE アプリの中で logout すると LINE のログインを経由して
  //       最初のページに戻ってしまった（2026-11-06 オーナーの実機・決定0142）。アプリの中は読み直しだけ（index.html の _apiGas と同じ）
  //     ★印（REAUTH_KEY）は新しいトークンで書けたときに消す（doneWrite）。印が効いているあいだにまた古ければ案内（入力は端末に残る）
  function reauth(draft) {
    //   ★トレーニングの送信中に別の顧客を開いていたら、読み直さない（その顧客の画面を奪わない・下書きの pending は端末に残る）
    if (draft && (draft.kind === 'training' || draft.kind === 'trainingEdit') && draft.customerId && draft.customerId !== cur.customerId) return Promise.resolve({ success: false, code: 'BAD_RESPONSE' });
    try {
      if (!reauthMarked()) {
        sessionStorage.setItem(REAUTH_KEY, String(Date.now()));
        var isTr = !!(draft && (draft.kind === 'training' || draft.kind === 'trainingEdit'));
        //   設計58：直す画面からの退避は kind:'trainingEdit' と直す元の session_id（読み直したら直す画面に戻る＝今日の記録の画面を開かない）
        var trD = !isTr ? null : (draft.kind === 'trainingEdit' ? { kind: 'trainingEdit', sid: String(draft.sid || '') } : { kind: 'training' });
        if (trD && draft.ex) trD.ex = draft.ex;
        sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ customerId: isTr ? draft.customerId : cur.customerId, name: '', tab: (draft && draft.tab) || (isTr ? 'training' : cur.tab), draft: isTr ? trD : (draft || null), at: Date.now() }));   // ★氏名は残さない（どの画面も・開き直したら概要から取る）。トレーニングの中身は下書き（localStorage）にある
        try { if (window.liff && typeof liff.logout === 'function' && typeof liff.isInClient === 'function' && liff.isInClient() === false) liff.logout(); } catch (e) {}
        reloadPage();
        return new Promise(function () {});
      }
    } catch (e) {}
    return Promise.resolve({ success: false, code: 'STALE', message: ERR.STALE });
  }
  /** 送る前に取り直しが要るか（トレーニングの保存が下書きに「送信中」を固定する前に確かめる＝送っていないのに「結果が分からない」にしない） */
  function needReauthBeforeSend() { adoptFreshToken(); return tokenNeedsRefresh(); }
  //   読み直しは1か所（検査では window.__karteReload で差し替える）
  //   退避した入力が「いま開いている顧客」のものか（読み直し後に戻すときに照合する）
  function draftFor(draft, kind) { return !!(draft && draft.kind === kind && draft.cid && draft.cid === cur.customerId); }
  function reloadPage() { if (typeof window.__karteReload === 'function') window.__karteReload(); else location.reload(); }

  // ---------------------------------------------------------------- 画面の枠
  //   ★キーパッド（2026-11-04 オーナー指示「入力欄は必ずキーパッドの上に」）
  //     iPhone はキーパッドが出ても画面（layout viewport）が縮まず、見える範囲（visual viewport）だけが縮む＝
  //     下に固定したものや入力欄がキーパッドの裏に隠れる。見える範囲の高さと位置に画面を合わせ、触った欄をその中へ動かす。
  //     Android は画面ごと縮むので、同じ計算で崩れない。
  var kb = { base: 0, w: 0, on: false, raf: 0, revealT: 0, resampleUntil: 0, lastInput: null };
  function fitViewport() {   // 何度呼ばれても1フレームに1回だけ計算する
    if (kb.raf) return;
    kb.raf = (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(function () { kb.raf = 0; fitNow(); });
  }
  function fitNow() {
    var root = cur.root; if (!root) return;
    var vv = window.visualViewport;
    var h = vv ? vv.height : window.innerHeight, top = vv ? vv.offsetTop : 0, w = vv ? vv.width : window.innerWidth;
    //   ★基準の高さは「キーパッドが無いときの高さ」。端末を回して幅が変わったら採り直す（回転で縮んだのをキーパッドと見誤らない）
    //   ★回転の途中は innerHeight が古いことがある＝混ぜない。回転のあと0.5秒のあいだだけ採り直す
    //     （出来事の回数で数えると、次の出来事がキーパッドの表示だったときにその高さを基準にしてしまう）
    if (!kb.base) { kb.base = h; kb.w = w; }
    else if (Math.abs(w - kb.w) > 80) { kb.base = h; kb.w = w; kb.resampleUntil = Date.now() + 500; }
    else if (Date.now() < (kb.resampleUntil || 0)) {
      //   採り直しの間でも、入力中に大きく縮んだのはキーパッド＝基準にしない
      var a0 = document.activeElement;
      var editing = a0 && root.contains(a0) && /^(INPUT|TEXTAREA|SELECT)$/.test(a0.tagName);
      if (editing && (kb.base - h) > 120) kb.resampleUntil = 0; else kb.base = h;
    }
    else if (h > kb.base) kb.base = h;
    root.style.top = top + 'px'; root.style.height = h + 'px'; root.style.bottom = 'auto';
    if (cur.undoPlace) cur.undoPlace();   // 設計79：元に戻すも見える範囲の下端へ
    if (cur.sheetPlace) cur.sheetPlace();   // 設計79：切り替えの検索も見える範囲へ
    var ab0 = root.querySelector('#kAccessory'); if (ab0) placeRight(ab0, true);   // 設計74：広いときだけ右の列へ
    kpPlace();   // 設計93
    var open = (kb.base - h) > 120;   // 120px 以上縮んだ＝キーパッドが出ている
    if (open !== kb.on) {
      kb.on = open; root.classList.toggle('k-kb', open);
      if (open) revealFocused();   // ★動かすのは「閉→開」に変わった瞬間の1回だけ（スクロールの連鎖でちらつかない）
    }
    accessory();
  }
  function revealFocused() {
    if (kb.revealT) clearTimeout(kb.revealT);
    kb.revealT = setTimeout(function () {
      kb.revealT = 0;
      var a = document.activeElement;
      if (!a || !cur.root || !cur.root.contains(a) || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
      if (a.closest && a.closest('.k-sheet')) return;   // 設計80：シートの中の欄で後ろの画面を動かさない（シートは見える範囲に合わせてある）
      try { a.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (e) { try { a.scrollIntoView(); } catch (e2) {} }
    }, 80);
  }
  //   キーパッドの上の「前へ／次へ／完了」（iPhone の数字のキーパッドには「次へ」のキーが無いため）
  function setInputs() { return cur.root ? Array.prototype.slice.call(cur.root.querySelectorAll('.k-setrow input')).filter(function (x) { return !x.disabled; }) : []; }
  function accessory() {
    var root = cur.root; if (!root) return;
    var bar = root.querySelector('#kAccessory');
    var a = document.activeElement;
    var show = kb.on && ((a && a.closest && a.closest('.k-setrow')) || (a && a.closest && a.closest('#kAccessory')));
    if (!show) { if (bar) bar.remove(); return; }
    if (bar) return;
    //   ★いまの欄は focusin で覚えた欄を使う（ボタンを押した瞬間にフォーカスが移る端末でも動く）
    function move(d) { var all = setInputs(), cur0 = kb.lastInput, k = all.indexOf(cur0); if (k < 0) return; var n = all[k + d]; if (n) n.focus(); else cur0.blur(); }
    function keep(e) { e.preventDefault(); }
    bar = el('div', { id: 'kAccessory', class: 'k-accessory' }, [
      el('button', { type: 'button', text: '前へ', onpointerdown: keep, onmousedown: keep, onclick: function () { move(-1); } }),
      el('button', { type: 'button', text: '次へ', onpointerdown: keep, onmousedown: keep, onclick: function () { move(1); } }),
      el('div', { style: 'flex:1;' }),
      el('button', { type: 'button', class: 'done', text: '完了', onpointerdown: keep, onmousedown: keep, onclick: function () { if (kb.lastInput) kb.lastInput.blur(); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } })]);
    var wrap = root.querySelector('.k-wrap') || root;
    wrap.appendChild(bar);
    placeRight(bar, true);   // 設計74：広いときだけ右の列の幅へ（狭いときは何もしない）
  }
  function onFocusIn(e) {
    var t = e.target;
    if (t && t.closest && t.closest('.k-setrow')) kb.lastInput = t;
    if (t && t.tagName === 'INPUT' && (t.type === 'number' || t.hasAttribute('data-kp'))) { try { t.select(); } catch (er) {} }   // 数字は触ったら全選択＝そのまま打ち直せる
    if (t && t.hasAttribute && t.hasAttribute('data-kp')) kpFor(t);   // 設計93：自前のキーパッド
    else if (kp.open) kpClose();
    if (kb.on) revealFocused();   // すでにキーパッドが出ているときは、ここで1回だけ動かす（出る前なら「閉→開」で動かす）
    accessory();
  }
  function onFocusOut(e) {
    var t = e && e.target, tg = kp.target;
    //   2026-12-08e：打つ先が印の欄（focus が効かなかった次の欄）なら、離れたのはアンカーの欄＝印の欄を確定する
    if (t && (t === tg || (tg && tg !== t && tg.classList && tg.classList.contains('k-kpcur')))) kpLeave(tg, e.relatedTarget || null);
    setTimeout(function () {
      accessory();
      //   設計93 関門① 中9：閉じるのは移った先が自前のキーパッドの欄でないときだけ（次へで別の欄へ移る間に閉じて開かない）
      var a = document.activeElement;
      if ((kp.open || kp.hw) && !(a && a.hasAttribute && a.hasAttribute('data-kp') && cur.root && cur.root.contains(a))) kpClose();
    }, 0);
  }
  // ---------------------------------------------------------------- 設計93 自前の数字キーパッド（2026-12-08 オーナー決定）
  //   欄は type=text inputmode=none＋data-kp（'kg'＝重さ／'回'＝回数・補助）。端末のキーボードは出さず、画面の下の箱（.k-kpdock）に4段のキーを出す
  //   ★戻す：KP_DEFAULT を 'device' に（全員が端末のキーボード＝今までの type=number と「前へ／次へ／完了」）。端末ごとの切り替えは記録の画面の上の行
  var KP_DEFAULT = 'pad', KP_STEP = { kg: 2.5, '回': 1 };
  var kp = { open: false, target: null, fresh: false, start: '', changed: false, hw: false, dock: null, pad: null, mem: '' };
  function kpMode() { var v = null; try { v = window.localStorage.getItem('karte_kp'); } catch (e) { v = null; } return v === 'device' || v === 'pad' ? v : (kp.mem || KP_DEFAULT); }
  function setKpMode(m) { kp.mem = m; try { window.localStorage.setItem('karte_kp', m); } catch (e) {} }
  function kpUse() { return kpMode() !== 'device'; }
  //   設計97：押したときの手応え。震え（navigator.vibrate(10)・使えない端末は何もしない）は［⚙ 設定］で あり／なし（端末に覚える・既定あり）。
  //     色の変化（k-press を 120ms）は震えの設定に関係なく出す（iPhone は震えない＝見た目で知らせる）
  var hapMem = '';
  function hapticOn() { var v = null; try { v = window.localStorage.getItem('karte_haptic'); } catch (e) { v = null; } if (v === 'on' || v === 'off') return v === 'on'; return hapMem !== 'off'; }
  function setHaptic(on) { hapMem = on ? 'on' : 'off'; try { window.localStorage.setItem('karte_haptic', hapMem); } catch (e) {} }
  function pressFlash(b) { if (!b || !b.classList) return; b.classList.add('k-press'); if (b._kpT) clearTimeout(b._kpT); b._kpT = setTimeout(function () { b.classList.remove('k-press'); b._kpT = 0; }, 120); }
  function tapFx(b) { if (hapticOn()) { try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) {} } pressFlash(b); }
  /** 画面の指の操作を止める判定（I-TRL2 ①）：端末のキーボードか自前のキーパッドが出ている */
  function kbUp() { return kb.on || kp.open; }
  /** 打った値を直す（キーパッドも実キーも同じ・関門① 重1）：重さ＝数字と「.」1つ・整数3桁・小数第2位まで／回数＝数字だけ・100まで */
  function kpNorm(v, kind) {
    var t = String(v == null ? '' : v).normalize('NFKC').replace(/,/g, '.');
    if (kind !== 'kg') { t = t.replace(/[^0-9]/g, '').slice(0, 3); if (t !== '' && Number(t) > 100) t = '100'; return t; }
    t = t.replace(/[^0-9.]/g, '');
    var i = t.indexOf('.'), ip = i >= 0 ? t.slice(0, i) : t, fp = i >= 0 ? t.slice(i + 1).replace(/\./g, '').slice(0, 2) : null;
    if (ip.length > 3) ip = ip.slice(0, 3);
    return fp == null ? ip : (ip === '' ? '0' : ip) + '.' + fp;
  }
  function kpFmt(n) { var x = Math.round(n * 100) / 100; return String(x); }
  /** ±：空の欄は前回の同じセット→直前のセット（input._kpBase）から。重さ 0 以下は空（自重）・回数は 1〜100 */
  function kpStep(t, kind, d) {
    var v = String(t.value || '').trim(), base = v;
    if (base === '' && typeof t._kpBase === 'function') base = String(t._kpBase() == null ? '' : t._kpBase()).trim();
    var n = base === '' ? NaN : Number(base);
    if (!isFinite(n)) { if (d < 0) return v; n = 0; }
    var x = n + d * KP_STEP[kind === 'kg' ? 'kg' : '回'];
    if (kind === 'kg') return x <= 0 ? '' : kpFmt(Math.min(x, 999.99));
    return String(Math.max(kind === '回' && zeroOk() ? 0 : 1, Math.min(100, Math.round(x))));   // 設計105：回数は0（挙がらず）まで（Worker が受けるときだけ）
  }
  function kpKey(k) {
    var t = kp.target;
    if (!t || !t.isConnected) { kpClose(); return; }
    //   2026-12-08e：focusin が届かず打つ先が古いまま（いまフォーカスのある欄と違う）＝いまの欄に合わせ直す（印の欄のときは合わせない）
    var a = document.activeElement;
    if (a && a !== t && a.isConnected && a.hasAttribute && a.hasAttribute('data-kp') && cur.root && cur.root.contains(a) && !t.classList.contains('k-kpcur')) { kpLeave(t, a); kpFor(a); t = kp.target; if (!t) return; }
    if (k === 'next') { var n = typeof t._kpNext === 'function' ? t._kpNext() : (t.blur(), null); if (n) kpArrive(t, n); else kpEnd(t); return; }
    if (k === 'close') { t.blur(); kpEnd(t); return; }
    var kind = t.getAttribute('data-kp'), v = String(t.value || '');
    if (/^[0-9]$/.test(k)) v = kp.fresh ? k : v + k;
    else if (k === '.') { if (kind !== 'kg') return; if (kp.fresh || v === '') v = '0.'; else if (v.indexOf('.') < 0) v = v + '.'; else return; }
    else if (k === 'bs') v = kp.fresh ? '' : v.slice(0, -1);
    else if (k === 'plus' || k === 'minus') v = kpStep(t, kind, k === 'plus' ? 1 : -1);
    else return;
    kp.fresh = false;
    var nv = kpNorm(v, kind);
    try { t.setSelectionRange(nv.length, nv.length); } catch (e) {}
    if (nv === t.value) return;
    t.value = nv; kp.changed = true;
    t.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function kpDock() {
    var root = cur.root; if (!root) return null;
    if (kp.dock && kp.dock.parentNode === root) return kp.dock;
    function keep(e) { e.preventDefault(); }
    function key(text, k, label, cls, small) {
      var b = el('button', { type: 'button', class: 'k-kpkey' + (cls ? ' ' + cls : ''), 'data-k': k, 'aria-label': label, onpointerdown: function (e) { keep(e); pressFlash(b); }, onmousedown: keep, onclick: function () { tapFx(b); kpKey(k); } },   // 設計97：押した瞬間に色・押したら震え
        small != null ? [document.createTextNode(text), el('small', { text: small })] : [document.createTextNode(text)]);
      return b;
    }
    var pad = el('div', { class: 'k-kp', role: 'group', 'aria-label': '数字のキー' }, [
      key('1', '1', '1'), key('2', '2', '2'), key('3', '3', '3'), key('−', 'minus', 'マイナス', 'k-kpf k-kpminus', ''),
      key('4', '4', '4'), key('5', '5', '5'), key('6', '6', '6'), key('＋', 'plus', 'プラス', 'k-kpf k-kpplus', ''),
      key('7', '7', '7'), key('8', '8', '8'), key('9', '9', '9'), key('次へ', 'next', '次の欄へ', 'k-kpp'),
      key('.', '.', '小数点', 'k-kpdot'), key('0', '0', '0'), key('⌫', 'bs', '1字消す'), key('閉じる', 'close', 'キーを閉じる', 'k-kpclose')]);
    var dock = el('div', { class: 'k-kpdock', 'data-nodirty': '1' }, [el('div', { class: 'k-kprest' }), pad]);
    root.appendChild(dock);
    kp.dock = dock; kp.pad = pad;
    return dock;
  }
  /** 欄の種類に合わせて ±の小さい字・「.」の可否を書く */
  function kpLabel(t) {
    var pad = kp.pad; if (!pad) return;
    var kind = t.getAttribute('data-kp'), stepT = kind === 'kg' ? '2.5kg' : '1回', stepR = kind === 'kg' ? '2.5キロ' : '1回';
    ['minus', 'plus'].forEach(function (k) {
      var b = pad.querySelector('[data-k="' + k + '"]'); if (!b) return;
      b.lastChild.textContent = stepT; b.setAttribute('aria-label', (k === 'plus' ? 'プラス ' : 'マイナス ') + stepR);
    });
    var nx = pad.querySelector('[data-k="next"]');   // 設計97：1枚の形では［次へ］を紺の ✓（役目・aria-label は同じ）
    if (nx && nx.firstChild) nx.firstChild.textContent = (cur.root && cur.root.classList.contains('k-hv')) ? '✓' : '次へ';
    var dot = pad.querySelector('[data-k="."]');
    if (dot) { dot.disabled = kind !== 'kg'; dot.setAttribute('aria-disabled', kind !== 'kg' ? 'true' : 'false'); }
  }
  function kpFor(t) {
    if (!kpUse() || !cur.root) return;
    kpUnmark();
    kp.target = t; kp.fresh = true; kp.start = String(t.value || ''); kp.changed = false;
    if (kp.hw) return;   // 実キーで打っている（iPad）＝出さない
    kpDock(); kpLabel(t);
    var was = kp.open;
    kp.open = true; cur.root.classList.add('k-kp');
    kpPlace();
    if (!was && cur.undoPlace) cur.undoPlace();
    kpReveal(t);
  }
  /** 2026-12-08e（実機の［次へ］で移らない）：同じセット（同じオブジェクト）の同じ欄を探し直す（描き直しで作り直された欄・aria-label は別の種目にも当たる） */
  function kpRefind(x) {
    if (!x) return null;
    if (x.isConnected) return x;
    if (!x._kpObj || !cur.root) return null;
    return Array.prototype.filter.call(cur.root.querySelectorAll('input[data-kp]'), function (y) { return y._kpObj === x._kpObj && y._kpF === x._kpF; })[0] || null;
  }
  function kpUnmark() {
    if (!cur.root) return;
    cur.root.classList.remove('k-kpv');
    Array.prototype.forEach.call(cur.root.querySelectorAll('.k-kpcur'), function (y) { y.classList.remove('k-kpcur'); });
  }
  /** 次へで移った後：focus が効かない（WebView）・focusin が届かない端末でも、打つ先を次の欄にする。
   *  フォーカスが移らなければ次の欄に印（k-kpcur）を付けて打つ先にし、元の欄はアンカーとして残す（外を押せばアンカーの focusout で確定して閉じる） */
  function kpArrive(t, n) {
    n = kpRefind(n);
    if (n && kp.target === n && document.activeElement === n) return;   // ふつうの端末：focusin で済んでいる
    if (kp.target === t) kpLeave(t, n);   // focusout が来なかった＝離れたのと同じに確定
    n = kpRefind(n);   // 確定の change で描き直されたら作り直した同じ欄
    if (!n) { kpEnd(null); return; }
    if (document.activeElement !== n) { try { n.focus(); } catch (e) {} }   // 確定の描き直しの間に移り先が外れた（入れ子の focus が外れた欄へ向いた）＝作り直した欄へもう一度
    if (kp.target !== n) kpFor(n);
    if (document.activeElement !== n && kp.target === n) { n.classList.add('k-kpcur'); if (cur.root) cur.root.classList.add('k-kpv'); }
  }
  /** 閉じる・最後の欄の次へ：blur が効かない・focusout が来ない端末でも確定して閉じる */
  function kpEnd(t) {
    if (t && kp.target === t) kpLeave(t, null);
    var a = document.activeElement;
    if (a && a.hasAttribute && a.hasAttribute('data-kp') && cur.root && cur.root.contains(a)) { try { a.blur(); } catch (e) {} }
    if (kp.open || kp.hw || kp.target) kpClose();
  }
  /** 欄を離れる：キーパッドで値を変えていれば change を1回（休憩の開始・補助の描き直し）。描き直しで移り先が外れたら同じ欄へ戻す（関門① 重3） */
  function kpLeave(t, rel) {
    var fire = kp.changed && String(t.value || '') !== kp.start;
    kp.changed = false; kp.target = null; kpUnmark();
    if (!fire) return;
    t.dispatchEvent(new Event('change', { bubbles: true }));
    //   2026-12-08e：移り先が描き直しで外れたら、同じセット（同じオブジェクト）の同じ欄へ（aria-label で探すと別の種目の同じ名前の欄に当たる）
    if (rel && !rel.isConnected && rel._kpObj) {
      var n = kpRefind(rel);
      if (n) { try { n.focus(); } catch (e) {} }
    }
  }
  function kpClose() {
    kp.open = false; kp.hw = false; kp.target = null; kpUnmark();
    if (cur.root) cur.root.classList.remove('k-kp');
    kpPlace();
    if (cur.undoPlace) cur.undoPlace();
  }
  /** 箱の位置（見える範囲の下端・広い画面は右の列）と、フォームの下の余白（最後のセットも上に出せる） */
  function kpPlace() {
    var d = kp.dock, root = cur.root; if (!d || !root || d.parentNode !== root) return;
    var vv = window.visualViewport, gap = vv ? Math.max(0, Math.round((window.innerHeight || 0) - (vv.offsetTop + vv.height))) : 0;
    d.style.bottom = gap + 'px';
    placeRight(d, true);
    root.style.setProperty('--k-dockh', (d.offsetHeight || 0) + 'px');
  }
  /** 出た瞬間：欄が箱に隠れていれば上へ動かす */
  function kpReveal(t) {
    var d = kp.dock, root = cur.root; if (!d || !root || !t.getBoundingClientRect) return;
    var r = t.getBoundingClientRect(), top = d.getBoundingClientRect().top;
    if (top > 0 && r.bottom > top - 8) root.scrollTop += (r.bottom - top + 16);
  }
  //   実キー（iPad の外付けキーボード）：キーパッドを通らない keydown が来たら、その欄を離れるまで隠す
  function onKeyDownKp(e) {
    var t = e.target;
    if (!t || !t.hasAttribute || !t.hasAttribute('data-kp') || !kp.open) return;
    //   関門② 中3：スマホ（768px 未満）では隠さない（inputmode=none でも keydown を出す WebView を実キーと見誤らない）。iPad（広い画面）だけ
    if (!isWide()) return;
    if (e.key && (e.key.length === 1 || e.key === 'Backspace')) { kp.hw = true; kp.open = false; if (cur.root) cur.root.classList.remove('k-kp'); kpPlace(); if (cur.undoPlace) cur.undoPlace(); }
  }
  // ---------------------------------------------------------------- 戻る・進む（2026-11-04 オーナー指示）
  //   ★カルテの画面を移るたびにブラウザの履歴へ1つ積む＝iPhone の左端スワイプ・Android の戻るボタンが
  //     LIFF を閉じずにカルテの前の画面へ戻る。履歴には顧客ID・タブだけ（氏名は入れない）
  //   ★画面の中の横スワイプ：左→右で戻る、右→左で進む
  var nav = { i: 0, restoring: false, canceling: false };
  function navState() { return (window.history && history.state && history.state.karte) ? history.state : null; }
  function navPush(st, mode) {
    cur.trPage = null;   // 設計81：別の画面へ移る＝記録の画面の一覧⇄ページの受け口を外す（作り直したフォームが置き直す）
    gripCancel();   // 設計53 関門②：画面を移るときは動かしている途中のつまみを捨てる
    edDisposeCur();   // 設計58：直す画面の購読を外す（戻る・進む・別の画面でも必ずここを通る）
    if (mode === 'none' || nav.restoring || !window.history || !history.pushState) return;
    var curSt = navState();
    try {
      //   いまの画面のスクロール位置を、いまの履歴に残してから移る（戻ったときに同じ位置へ）
      if (curSt && cur.root && mode !== 'replace') history.replaceState(Object.assign({}, curSt, { scroll: cur.root.scrollTop }), '');
      if (mode === 'replace' && curSt) { st.karte = 1; st.i = curSt.i; history.replaceState(st, ''); }
      else { st.karte = 1; st.i = (curSt ? curSt.i : 0) + 1; history.pushState(st, ''); }
      nav.i = st.i;
    } catch (e) {}
  }
  function goBack() { gripCancel(); if (navState()) history.back(); else close(); }
  function exitKarte() {
    gripCancel();
    if (cur.dirty && !window.confirm('入力中の内容は保存されていません。カルテを閉じますか？')) return;
    cur.dirty = false;
    var st = navState();
    if (st && st.i > 0) { try { history.go(-st.i); return; } catch (e) {} }
    close();
  }
  function onPopState(e) {
    gripCancel();   // 設計53 関門②：戻る・進むでも捨てる
    if (nav.canceling) { nav.canceling = false; return; }   // 取り消しで元の位置へ戻ったときの1回は描かない
    var st = e.state && e.state.karte ? e.state : null;
    //   設計81：同じ記録の画面の中の一覧⇄種目のページ＝「保存されていません」の確認と open() の作り直しを通さない（フォームが画面に無ければ偽＝今までどおり）
    if (st && cur.trPage && cur.trPage.pop(st)) { nav.i = st.i; return; }
    //   入力中なら確かめる。やめたら、来た向きの逆へ1つ動いて元の位置に戻る（積み直さない＝履歴の数え方を崩さない）
    if (cur.root && cur.dirty) {
      if (!window.confirm('入力中の内容は保存されていません。前の画面に戻りますか？')) {
        nav.canceling = true;
        try { if (!st || st.i < nav.i) history.forward(); else history.back(); } catch (er) { nav.canceling = false; }
        return;
      }
    }
    cur.dirty = false;
    if (!st) { if (cur.root) close(); return; }
    nav.i = st.i; nav.restoring = true;
    try {
      if (st.board) openBoard(null, null, 'none');
      else open(st.cid, st.cid === cur.customerId ? cur.name : '', st.tab, st.sub ? { kind: 'sub', sub: st.sub, sid: st.sid, navMode: 'none' } : null, 'none');   // sid＝直す画面（設計58）
    } finally { nav.restoring = false; }
    if (st.scroll) restoreScroll(st.scroll, st);
  }
  //   中身は読み込みのあとに伸びるので、何度か当てる。★当てるのは「その履歴の画面のまま」のときだけ・指で触ったらやめる
  var scrollFix = { gen: 0 };
  function restoreScroll(y, st) {
    var root = cur.root, gen = ++scrollFix.gen;
    [60, 400, 1000].forEach(function (t) {
      setTimeout(function () {
        var now = navState();
        if (gen !== scrollFix.gen || !root || cur.root !== root || !now) return;
        if (now.i !== st.i || (now.cid || '') !== (st.cid || '') || (now.tab || '') !== (st.tab || '') || (now.sub || '') !== (st.sub || '') || !!now.board !== !!st.board) return;
        if (root.scrollTop < y) root.scrollTop = y;
      }, t);
    });
  }
  //   いまの画面のスクロール位置を、いまの履歴に残し続ける（端末の戻るで離れても、進んで戻ったとき同じ位置に）
  var scrollSave = { t: 0 };
  function onRootScroll() {
    if (scrollSave.t) clearTimeout(scrollSave.t);
    scrollSave.t = setTimeout(function () {
      scrollSave.t = 0;
      var st = navState(); if (!st || !cur.root) return;
      try { history.replaceState(Object.assign({}, st, { scroll: cur.root.scrollTop }), ''); } catch (e) {}
    }, 150);
  }
  window.addEventListener('popstate', onPopState);
  var swipe = null;
  //   ★LINE の「下へスワイプで最小化」に動きを渡しにくくする（2026-11-05 オーナー：上から下へのスクロールで閉じる）
  //     画面の中身は常に2px長くしてあり（.k-wrap の min-height）、触った瞬間に端にいたら1px内側へ寄せる＝引き下げを画面の中で受け止める。
  //     LINE 側の仕様なので完全には止められない（実機で効き方を確かめる）
  function edgeNudge() {
    var r = cur.root; if (!r) return;
    var max = r.scrollHeight - r.clientHeight;
    if (max < 2) return;
    if (r.scrollTop <= 0) r.scrollTop = 1;
    else if (r.scrollTop >= max) r.scrollTop = max - 1;
  }
  function onTouchStart(e) {
    edgeNudge();
    scrollFix.gen++;   // 指で触ったら、残っているスクロールの当て直しをやめる
    if (kbUp() || !e.touches || e.touches.length !== 1) { swipe = null; return; }   // 設計93：自前のキーパッドの間も
    var t = e.touches[0], tg = e.target;
    //   左端20pxは端末（iPhone）の戻るに任せる。入力欄・横に並ぶ選択肢・グラフ・セットの行の上では反応しない
    //   設計87：体成分の履歴（.k-bh）の上でも反応しない（左の名前・値の列から横になぞっても戻らない）
    //   設計79：種目とセットの行（.k-sw＝左へ滑らせて消す）・切り替えの検索・休憩の帯・元に戻すの上でも反応しない（行の削除と取り合わない）
    if (t.clientX < 20 || (tg && tg.closest && tg.closest('input,textarea,select,button,a,svg,.k-pills,.k-seg,.k-setrow,.k-accessory,.k-sw,.k-sheet,.k-restbar,.k-undo,.k-bh,.k-kpdock'))) { swipe = null; return; }
    swipe = { x: t.clientX, y: t.clientY, at: Date.now() };
  }
  function onTouchEnd(e) {
    if (!swipe || !e.changedTouches || !e.changedTouches.length) { swipe = null; return; }
    var t = e.changedTouches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y, dt = Date.now() - swipe.at;
    swipe = null;
    if (dt > 700 || Math.abs(dx) < 80 || Math.abs(dy) > 50 || Math.abs(dx) < Math.abs(dy) * 2) return;
    if (dx > 0) { if (navState()) history.back(); }
    else if (cur.trPage && cur.trPage.on()) return;   // 設計81：種目のページの中では右→左で進まない（種目も移らない）
    else { try { history.forward(); } catch (er) {} }   // 右→左は進む（2026-11-05 オーナー確認：左→右＝戻る・右→左＝進む で統一）
  }
  function onDirty(e) {
    var t = e.target;
    if (t && t.closest && t.closest('.k-setrow,.k-setnote,.k-picker-go')) return;   // トレーニングの記録は端末の下書きがあるので確かめない
    if (t && t.closest && t.closest('[data-nodirty]')) return;
    cur.dirty = true;
  }

  function ensureRoot() {
    ensureStyle();
    if (cur.root) return cur.root;
    var root = el('div', { id: 'karteRoot' });
    document.body.appendChild(root);
    cur.root = root;
    document.documentElement.classList.add('karte-open');   // 後ろの予約画面がつられて動かないように
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('keydown', onKeyDownKp);   // 設計93：実キー
    root.addEventListener('touchstart', onTouchStart, { passive: true });
    root.addEventListener('touchend', onTouchEnd, { passive: true });
    root.addEventListener('input', onDirty);
    root.addEventListener('scroll', onRootScroll, { passive: true });
    if (window.visualViewport) { window.visualViewport.addEventListener('resize', fitViewport); window.visualViewport.addEventListener('scroll', fitViewport); }
    window.addEventListener('resize', fitViewport);
    wideWatch();   // 設計74
    fitNow();
    return root;
  }
  //   設計80：シート（種目を足す・切り替え）を画面から外し、後ろの画面の止め（k-sheeton）も外す
  function dropSheets() {
    cur.sheetPlace = null;
    if (!cur.root) return;
    cur.root.classList.remove('k-sheeton');
    Array.prototype.slice.call(cur.root.querySelectorAll('.k-sheet')).forEach(function (x) { if (x.parentNode) x.parentNode.removeChild(x); });
  }
  function close() {
    cur.trPage = null;   // 設計81
    edDisposeCur();   // 設計58
    cur.undoPlace = null; cur.sheetPlace = null;   // 設計79
    dropSheets();   // 設計80
    gripCancel();
    restStop();
    if (window.visualViewport) { window.visualViewport.removeEventListener('resize', fitViewport); window.visualViewport.removeEventListener('scroll', fitViewport); }
    window.removeEventListener('resize', fitViewport);
    document.documentElement.classList.remove('karte-open');
    kb.on = false; kb.base = 0; kb.w = 0; kb.resampleUntil = 0; kb.lastInput = null;
    kp.open = false; kp.target = null; kp.hw = false; kp.changed = false; kp.dock = null; kp.pad = null;   // 設計93：箱はカルテの要素と一緒に消える
    if (kb.revealT) { clearTimeout(kb.revealT); kb.revealT = 0; }
    if (scrollSave.t) { clearTimeout(scrollSave.t); scrollSave.t = 0; }
    scrollFix.gen++;
    wideClose(); cur.custWrap = null; cur.sideCtx = null;   // 設計74：回転の受け口はカルテの要素を消すここで必ず外す（閉じる・戻るの両方が通る）
    if (cur.root) { cur.root.remove(); cur.root = null; }
  }

  // ---------------------------------------------------------------- 設計74 タブレット（768px 以上で2列）
  //   ★狭い画面では何もしない（DOM を足さない・クラスも付けない）。判定できない（matchMedia が無い・例外）ときは狭い側＝今の見た目
  //   ★回転で画面を作り直さない：記録の画面は参照の欄（.k-side）を入力の前に差し込むだけ／読み取りのタブは同じ要素を左右へ移すだけ
  var WIDE_Q = '(min-width:768px)';
  var wide = { mql: null, fn: null, split: null };
  function isWide() { try { return !!(window.matchMedia && window.matchMedia(WIDE_Q).matches); } catch (e) { return false; } }
  function wideOn() { return !!(cur.custWrap && cur.custWrap.isConnected && cur.custWrap.classList.contains('k-wide')); }
  function wideWatch() {
    if (wide.mql) return;
    try {
      if (!window.matchMedia) return;
      var m = window.matchMedia(WIDE_Q), fn = function () { onWideChange(); };
      if (!m) return;
      if (m.addEventListener) m.addEventListener('change', fn); else if (m.addListener) m.addListener(fn); else return;   // 古い Safari は addListener だけ
      wide.mql = m; wide.fn = fn;
    } catch (e) {}
  }
  function wideClose() {
    var m = wide.mql, fn = wide.fn; wide.mql = null; wide.fn = null; wide.split = null;
    if (!m) return;
    try { if (m.removeEventListener) m.removeEventListener('change', fn); else if (m.removeListener) m.removeListener(fn); } catch (e) {}
  }
  function onWideChange() {
    if (!cur.root) return;
    if (cur.custWrap && cur.custWrap.isConnected) cur.custWrap.classList.toggle('k-wide', isWide());
    applySplit();
    sideEnsure();
    if (cur.undoPlace) cur.undoPlace();
    var ab = cur.root.querySelector('#kAccessory'); if (ab) placeRight(ab, true);
    kpPlace();   // 設計93
    revealFocused();   // 守るのは「入力欄が見えること」（スクロールの位置は保証しない・設計74 §5）
  }
  //   読み取りのタブ：スマホの並びを cut の前で1か所で切る（左＝cut より上・右＝cut から下）。順番は入れ替えない
  function splitAt(box, cut) {
    if (!box || !cut || cut.parentNode !== box) return;
    wide.split = { box: box, cut: cut };
    applySplit();
  }
  function applySplit() {
    var sp = wide.split; if (!sp) return;
    var box = sp.box;
    if (!box.isConnected || box !== cur.body) { wide.split = null; return; }
    var cs = Array.prototype.filter.call(box.children, function (x) { return x.classList.contains('k-col'); });
    if (wideOn() && !cs.length) {
      if (sp.cut.parentNode !== box) { wide.split = null; return; }
      var a = el('div', { class: 'k-col' }), b = el('div', { class: 'k-col' }), toB = false;
      Array.prototype.slice.call(box.childNodes).forEach(function (n) { if (n === sp.cut) toB = true; (toB ? b : a).appendChild(n); });
      box.appendChild(a); box.appendChild(b); box.classList.add('k-2col');
    } else if (!wideOn() && cs.length) {
      cs.forEach(function (c) { Array.prototype.slice.call(c.childNodes).forEach(function (n) { box.insertBefore(n, cs[0]); }); });
      cs.forEach(function (c) { c.remove(); });
      box.classList.remove('k-2col');
    }
  }
  //   記録の画面の参照の欄：注意すること（同意ありのときだけ）・前回・直近の指導。★読むだけ（画面を移るボタンを置かない）
  function sideEnsure() {
    var c = cur.sideCtx; if (!c) return;
    var box = c.box;
    if (!box.isConnected || box !== cur.body || c.cid !== cur.customerId || cur.tab !== 'training') { cur.sideCtx = null; return; }
    if (!wideOn() || box.querySelector(':scope > .k-side')) return;
    var form = box.querySelector(':scope > .k-trform'); if (!form) return;
    var side = el('div', { class: 'k-side' });
    var last = (c.sessions || []).slice().sort(byNewest)[0];
    if (last) side.appendChild(lastSessionCard(last));
    box.insertBefore(side, form);   // ★フォームは動かさない＝フォーカス・入力中の値が外れない
    box.classList.add('k-2col');
    var askedFor = c.cid;
    loadSummary().then(function (r) {
      //   ★loadSummary は別の顧客の応答も返り値では返す＝描く直前に、頼んだ顧客・記録の画面・欄がまだ画面にあるか、を確かめる（関門①）
      if (askedFor !== cur.customerId || cur.tab !== 'training' || !side.isConnected || !r || !r.success) return;
      if (r.consent && r.consent.state === 'agreed') side.insertBefore(el('div', { class: 'k-caution' }, [headRow('注意すること', null), safetyRows(r.safetyBrief)]), side.firstChild);
      if (r.lastNote) side.appendChild(el('div', { class: 'k-card', style: 'display:flex;flex-direction:column;gap:8px;' }, [headRow('直近の指導（' + md(r.lastNote.session_date) + '）', null)].concat(lastNoteKids(r.lastNote))));
    }, function () {});
  }
  //   種目の欄の帯・キーパッドの上の「前へ／次へ／完了」を、広いときだけ入力のフォームの左端と幅に合わせる（狭いときは触らない＝今の CSS のまま）
  function placeRight(node, withBottom) {
    if (!node) return;
    var form = wideOn() && cur.root ? cur.root.querySelector('.k-trform') : null;
    var r = form ? form.getBoundingClientRect() : null;
    if (r && r.width > 0) {
      node._kRight = true;
      node.style.position = 'fixed'; node.style.left = Math.round(r.left) + 'px'; node.style.width = Math.round(r.width) + 'px';
      node.style.right = 'auto'; node.style.maxWidth = 'none'; node.style.margin = '0';
      if (withBottom) { var vv = window.visualViewport; var gap = vv ? Math.max(0, Math.round((window.innerHeight || 0) - (vv.offsetTop + vv.height))) : 0; node.style.bottom = gap + 'px'; }
    } else if (node._kRight) {
      node._kRight = false;
      ['position', 'left', 'width', 'right', 'maxWidth', 'margin'].forEach(function (k) { node.style[k] = ''; });
      if (withBottom) node.style.bottom = '';
    }
  }

  function open(customerId, name, tab, draft, mode) {
    cur.trEdGen = (cur.trEdGen || 0) + 1; cur.trEdLoading = '';   // 設計62（関門② 第3周）：画面を開くたびに［編集］の読み直しの世代を進める＝離れる前の遅れた応答を、開き直した一覧の応答を待たずに捨てる
    dropSheets();   // 設計80：タブ・画面を移ったら種目を足す・切り替えのシートと後ろの止めを外す
    gripCancel();   // 設計53 関門②：別のお客様・タブの切り替え
    restStop();   // ★画面を移ったら休憩タイマーは消す（設計33 §9-7）
    navPush({ cid: String(customerId || ''), tab: tab || 'summary' }, mode);
    cur.dirty = false;
    var same = cur.customerId === String(customerId || '');
    cur.customerId = String(customerId || ''); cur.name = String(name || ''); cur.tab = tab || 'summary';
    if (!same) cur.summary = null;
    var root = ensureRoot(); root.innerHTML = ''; root.classList.remove('k-entry');
    var wrap = el('div', { class: 'k-wrap' });
    cur.custWrap = wrap; cur.sideCtx = null; wide.split = null;   // 設計74：お客様の画面だけ広くする（カルテの一覧は 520px のまま）
    if (isWide()) wrap.classList.add('k-wide');
    var meta = el('div', { class: 'k-meta' });
    var chips = el('div', { class: 'k-chips' });
    var head = el('div', { class: 'k-head' }, [
      el('div', { class: 'k-head-row' }, [
        el('button', { class: 'k-back', 'aria-label': 'カルテを閉じる', text: '←', onclick: exitKarte }),
        el('div', { style: 'flex:1;min-width:0;' }, [(cur.headName = el('div', { class: 'k-name', text: cur.name ? cur.name + ' 様' : '' })), meta])
      ]), chips
    ]);
    var tabs = el('div', { class: 'k-tabs', role: 'tablist' });
    TABS.forEach(function (t) {
      tabs.appendChild(el('button', { class: 'k-tab' + (t[0] === cur.tab ? ' on' : ''), role: 'tab', 'aria-selected': t[0] === cur.tab ? 'true' : 'false',
        onclick: function () { open(cur.customerId, cur.name, t[0]); } }, [tabIcon(t[0]), el('span', { class: 'k-tab-l', text: t[1] })]));
    });
    var body = el('div', { class: 'k-body' });
    wrap.appendChild(head); wrap.appendChild(body); wrap.appendChild(tabs);   // タブは下（モックと同じ）
    root.appendChild(wrap);
    cur.body = body; cur.headMeta = meta; cur.headChips = chips;
    fillHead();
    if (!cur.summary && !cur.name) loadSummary();
    ({ summary: tabSummary, body: tabBody, training: tabTraining, notes: tabNotes, contract: tabContract })[cur.tab](body, draft);
  }
  //   設計55：下のタブのアイコン（線のアイコン・24px・色は文字と同じ currentColor・外部読み込みなし）
  var TAB_ICON = {
    summary: [['rect', { x: 5, y: 4, width: 14, height: 17, rx: 2 }], ['rect', { x: 9, y: 2, width: 6, height: 4, rx: 1 }], ['path', { d: 'M9 11h6M9 15h6' }]],   // クリップボード
    body: [['rect', { x: 3, y: 3, width: 18, height: 18, rx: 4 }], ['path', { d: 'M7.5 10a4.5 4.5 0 0 1 9 0' }], ['path', { d: 'M12 10l1.8-2.6' }]],   // 体重計
    training: [['rect', { x: 4, y: 7, width: 3.5, height: 10, rx: 1 }], ['rect', { x: 16.5, y: 7, width: 3.5, height: 10, rx: 1 }], ['path', { d: 'M2 12h2M20 12h2M7.5 12h9' }]],   // ダンベル
    notes: [['path', { d: 'M3 6h10M3 11h6M3 16h5' }], ['circle', { cx: 16, cy: 15, r: 5 }], ['path', { d: 'M16 12.5V15l1.8 1.2' }]],   // 時計付きの一覧
    contract: [['rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }], ['circle', { cx: 8, cy: 11, r: 2 }], ['path', { d: 'M5 16c.6-1.6 1.8-2.4 3-2.4s2.4.8 3 2.4M14 10h5M14 14h4' }]]   // 会員証
  };
  function tabIcon(key) {
    var s = sv('svg', { viewBox: '0 0 24 24', width: 24, height: 24, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' });
    (TAB_ICON[key] || []).forEach(function (x) { s.appendChild(sv(x[0], x[1])); });
    return s;
  }
  //   見出しの補足（概要を一度読めば埋まる）
  function fillHead() {
    var s = cur.summary; if (!s || !cur.headMeta) return;
    var c = s.customer || {};
    if (!cur.name && c.name) { cur.name = String(c.name); if (cur.headName) cur.headName.textContent = cur.name + ' 様'; }
    cur.headMeta.textContent = (c.age != null ? c.age + '歳 ／ ' : '') + (c.trainerId ? '担当 ' + trainerName(c.trainerId, c.trainerName) : '担当なし');
    cur.headChips.innerHTML = '';
    //   ★設計45：予約の写しが書き込みに追いついていない間は「確認中」（null を「予約なし」と言わない）
    cur.headChips.appendChild(el('span', { class: 'k-chip-h', text: s.nextReservationUnknown === true ? '次回の予約：確認中'
      : (s.nextReservation ? '次回 ' + fmtDate(s.nextReservation.startAt) : '次回の予約なし') }));
    if (s.consent && s.consent.state !== 'agreed') cur.headChips.appendChild(el('span', { class: 'k-chip-h', text: '同意待ち' }));
  }
  function loadSummary() {
    if (cur.summary) return Promise.resolve(cur.summary);
    var askedFor = cur.customerId;   // ★応答が来たときに別の顧客を開いていたら、見出しにも控えにも入れない
    return kRead('k_summary', { customerId: askedFor, nextUnknownOk: true }).then(function (r) { if (cur.customerId !== askedFor) return r; if (r && r.success) { cur.summary = r; fillHead(); } return r; });
  }

  // ---------------------------------------------------------------- 身体図（数値と固定の文字だけ）
  function painColor(level) { return level >= 7 ? '#8e3b34' : (level >= 4 ? '#b8603f' : '#d9a066'); }
  function bodyFigure(pain, side, size) {
    var w = size || 110, h = Math.round(w * 200 / 120);
    var s = sv('svg', { viewBox: '0 0 120 200', width: w, height: h, role: 'img' });
    var names = [];
    var fill = '#eceae4', line = '#cfccc4';
    s.appendChild(sv('circle', { cx: 60, cy: 22, r: 16, fill: fill, stroke: line }));
    s.appendChild(sv('rect', { x: 34, y: 44, width: 52, height: 66, rx: 14, fill: fill, stroke: line }));
    s.appendChild(sv('rect', { x: 14, y: 48, width: 16, height: 60, rx: 8, fill: fill, stroke: line }));
    s.appendChild(sv('rect', { x: 90, y: 48, width: 16, height: 60, rx: 8, fill: fill, stroke: line }));
    s.appendChild(sv('rect', { x: 38, y: 112, width: 20, height: 80, rx: 9, fill: fill, stroke: line }));
    s.appendChild(sv('rect', { x: 62, y: 112, width: 20, height: 80, rx: 9, fill: fill, stroke: line }));
    (pain || []).forEach(function (p) {
      var pos = REGION_POS[p.region];
      if (!pos || pos[0] !== side) return;
      var lv = Number(p.level) || 0;
      s.appendChild(sv('circle', { cx: pos[1], cy: pos[2], r: 11, fill: painColor(lv), opacity: 0.9 }));
      s.appendChild(sv('text', { x: pos[1], y: pos[2] + 4.5, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: lv >= 4 ? '#ffffff' : '#1c1f26' }, lv));
      names.push(label(REGIONS, p.region) + ' ' + lv);
    });
    s.setAttribute('aria-label', (side === 'f' ? '身体図（前）' : '身体図（後ろ）') + (names.length ? '：' + names.join('・') : '：記録なし'));
    return s;
  }
  function ring(pct, text, size) {
    var z = size || 64, r = z / 2 - 5, c = 2 * Math.PI * r, p = Math.max(0, Math.min(1, Number(pct) || 0));
    var s = sv('svg', { viewBox: '0 0 ' + z + ' ' + z, width: z, height: z, role: 'img', 'aria-label': text });
    s.appendChild(sv('circle', { cx: z / 2, cy: z / 2, r: r, fill: 'none', stroke: '#edf2fb', 'stroke-width': 8 }));
    s.appendChild(sv('circle', { cx: z / 2, cy: z / 2, r: r, fill: 'none', stroke: '#243b66', 'stroke-width': 8, 'stroke-linecap': 'round',
      'stroke-dasharray': (c * p).toFixed(1) + ' ' + c.toFixed(1), transform: 'rotate(-90 ' + z / 2 + ' ' + z / 2 + ')' }));
    s.appendChild(sv('text', { x: z / 2, y: z / 2 + 5, 'text-anchor': 'middle', 'font-size': Math.round(z / 4.4), 'font-weight': 700, fill: '#1c1f26' }, text));
    return s;
  }

  //   注意することの中身（概要と記録の画面の参照の欄で共通・読むだけ・同意ありのときだけ呼ぶ）
  function safetyRows(sb) {
    var pain = (sb && sb.pain) || [];
    if (pain.length || (sb && (sb.restrictions || sb.painSites || sb.diagnosis || sb.medication))) {
      var row = el('div', { style: 'display:flex;gap:12px;align-items:flex-start;' });
      if (pain.length) row.appendChild(el('div', { style: 'display:flex;gap:2px;' }, [bodyFigure(pain, 'f', 64), bodyFigure(pain, 'b', 64)]));
      var txt = el('div', { style: 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;font-size:14px;line-height:1.6;' });
      pain.forEach(function (p) { txt.appendChild(el('div', { text: label(REGIONS, p.region) + ' ' + p.level + '/10' + (p.symptom ? '（' + p.symptom + '）' : '') })); });
      if (sb.restrictions) txt.appendChild(el('div', { text: '運動制限：' + sb.restrictions }));
      if (sb.painSites && !pain.length) txt.appendChild(el('div', { text: '痛む部位：' + sb.painSites }));
      txt.appendChild(el('div', { class: 'k-sub', text: '医師の診断：' + (sb.diagnosis || 'なし') + ' ／ 服薬：' + (sb.medication || 'なし') }));
      row.appendChild(txt);
      return row;
    }
    return msg('記録はまだありません。');
  }
  //   直近の指導の中身（見出しの後ろ・概要と参照の欄で共通）
  function lastNoteKids(ln) {
    var kids = [el('div', { class: 'k-sub k-recorder', text: recorderText(ln.author_trainer_id, ln.author_name) })], lnTags = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' });
    if (ln.tag) lnTags.appendChild(el('span', { class: 'k-gtag', text: label(TAGS, ln.tag) }));
    if (ln.condition) lnTags.appendChild(el('span', { class: 'k-gtag', text: '体調：' + (COND[ln.condition] || ln.condition) }));
    if (ln.body) kids.push(el('div', { style: 'white-space:pre-wrap;font-size:14px;line-height:1.7;', text: ln.body }));
    if (ln.next_plan) kids.push(el('div', { class: 'k-sub', style: 'font-size:13px;', text: '次回：' + ln.next_plan }));
    if (lnTags.children.length) kids.push(lnTags);
    return kids;
  }
  // ---------------------------------------------------------------- 概要
  function tabSummary(box, draft) {
    if (draft && draft.kind === 'sub' && draft.sub === 'mpreview') { memberPreviewSub(box, draft.navMode, draft.edit && draft.cid === cur.customerId ? 'notes' : null, draft.edit && draft.cid === cur.customerId ? draft.edit : null); return; }   // 戻る・進む・送り直しの画面から
    box.appendChild(msg('読み込み中…'));
    cur.summary = null;
    Promise.all([loadSummary(), kRead('k_body', { customerId: cur.customerId })]).then(function (rs) {
      var r = rs[0], b = rs[1];
      box.innerHTML = '';
      if (!r || !r.success) { box.appendChild(msg(errText(r), true)); return; }
      var hearing = (r.profile && r.profile.hearing) || {};
      var latest = latestBody(b && b.success && b.ready ? b.rows : []);

      //   ★概要は読むだけ（2026-11-05 オーナー承認の整理案）。書く・記録する操作は各カードの右上のリンクの先と「契約・会員」タブへ
      //   並び：注意すること → 目標と進み具合 → 直近の指導 → お客様のこと
      var agreed = r.consent && r.consent.state === 'agreed';
      var sb = r.safetyBrief;
      var caut = el('div', { class: 'k-caution' }, [headRow('注意すること', agreed ? '編集 ›' : null, function () { safetyForm(box); })]);
      if (agreed) {
        caut.appendChild(safetyRows(sb));   // 設計74：記録の画面の参照の欄と同じ部品
      } else {
        caut.appendChild(msg(r.consent && r.consent.state === 'revoked' ? '同意が撤回されています（健康情報は記録できません）。' : '同意待ち：入会時の同意書でカルテでの健康情報の管理に同意をもらってから記録できます。'));
        //   同意の記録は「契約・会員」タブの末尾（管理）へ移した。初回に迷わないよう、ここから直接行けるようにする
        caut.appendChild(el('button', { type: 'button', class: 'k-btn out small', style: 'margin-top:6px;', text: '同意を記録する（契約・会員へ）›', onclick: function () { open(cur.customerId, cur.name, 'contract'); } }));
      }
      box.appendChild(caut);

      //   目標と進み具合（モック K1：進み具合の輪＋いま／目標／期日）
      var p = r.profile || {};
      var wRows = (b && b.success && b.ready ? b.rows : []).filter(function (x) { return x.w != null; }).sort(function (x, y) { return x.d < y.d ? -1 : 1; });
      var wFirst = wRows.length ? wRows[0].w : null, wNow = latest.w != null ? latest.w : null, wTarget = hearing.targetWeight != null && hearing.targetWeight !== '' ? Number(hearing.targetWeight) : null;
      var pct = (wFirst != null && wNow != null && wTarget != null) ? (wFirst === wTarget ? 1 : Math.max(0, Math.min(1, (wFirst - wNow) / (wFirst - wTarget)))) : null;
      var dl = p.goal_deadline ? Math.ceil((Date.parse(p.goal_deadline) - Date.parse(today())) / 86400000) : null;
      function col(name, big, small) { return el('div', {}, [el('div', { class: 'k-sub', text: name }), el('div', { class: 'k-num', style: 'font-size:16px;', text: big }), el('div', { class: 'k-sub', text: small })]); }
      var goalCard = el('div', { class: 'k-card' }, [headRow('目標と進み具合', '体組成へ ›', function () { open(cur.customerId, cur.name, 'body'); }),
        el('div', { style: 'display:flex;gap:14px;align-items:center;' }, [
          pct != null ? ring(pct, Math.round(pct * 100) + '%', 60) : el('div', { class: 'k-sub', style: 'width:60px;text-align:center;', text: '目標 未設定' }),
          el('div', { class: 'k-grid3', style: 'flex:1;font-size:12px;' }, [
            col('いま', wNow != null ? String(wNow) : '—', 'kg'),
            col('目標', wTarget != null ? String(wTarget) : '—', 'kg'),
            col('期日', p.goal_deadline ? md(p.goal_deadline) : '—', dl == null ? '' : (dl >= 0 ? 'あと' + dl + '日' : '期日を過ぎています'))])])]);
      box.appendChild(goalCard);

      //   直近の指導（モック K1：日付つきの見出し・本文・ゴールドの印）
      var lnCard = null;   // 設計74：広いときの左右の切れ目（無ければ「お客様のこと」）
      if (r.lastNote) {
        var ln = r.lastNote;
        var lnKids = [headRow('直近の指導（' + md(ln.session_date) + '）', '指導の履歴へ ›', function () { open(cur.customerId, cur.name, 'notes'); })].concat(lastNoteKids(ln));
        box.appendChild((lnCard = el('div', { class: 'k-card', style: 'display:flex;flex-direction:column;gap:8px;' }, lnKids)));
      }

      //   お客様のこと（モック K1：目的の印＋やる気 n/10・2列の表）
      var hasHearing = !!(r.profile && r.profile.hearing);
      var who = el('div', { class: 'k-card', style: 'display:flex;flex-direction:column;gap:10px;' }, [headRow('お客様のこと', hasHearing ? 'ヒアリングを編集 ›' : 'ヒアリングを記入する ›', function () { hearingForm(box, r, null); })]);
      var pc = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' });
      (hearing.purposes || []).forEach(function (k) { pc.appendChild(el('span', { class: 'k-tag', style: 'font-size:12px;padding:4px 10px;border-radius:999px;', text: label(PURPOSES, k) })); });
      if (!(hearing.purposes || []).length) pc.appendChild(el('span', { class: 'k-sub', text: '目的は未記入' }));
      pc.appendChild(el('span', { class: 'k-sub', style: 'padding:4px;', text: hearing.motivation ? 'やる気 ' + hearing.motivation + '/10' : 'やる気 未記入' }));
      who.appendChild(pc);
      var rowsW = [['引き締めたい部位', (hearing.slimAreas || []).map(function (k) { return label(SLIM_AREAS, k); }).join('・')], ['いまの運動', hearing.exerciseNow], ['睡眠', hearing.sleep], ['食事', hearing.meals], ['過去の経験', hearing.exercisePast]].filter(function (x) { return x[1]; });
      if (rowsW.length) {
        var lg = el('div', { class: 'k-grid2', style: 'font-size:13px;gap:8px;' });
        rowsW.forEach(function (x) { lg.appendChild(el('div', {}, [el('div', { style: 'font-size:11px;color:var(--k-sub);', text: x[0] }), el('div', { text: x[1] })])); });
        who.appendChild(lg);
      }
      if (p.goal_text) who.appendChild(el('div', { style: 'font-size:13px;line-height:1.7;background:var(--k-cream);border-radius:10px;padding:10px 12px;', text: '理想：' + p.goal_text }));
      box.appendChild(who);
      //   お客様の見え方（設計35 C2）：会員の画面と同じ部品で、このお客様の画面を出す。★オーナーは会員として開けないので、確かめるのはここ
      box.appendChild(el('button', { type: 'button', class: 'k-btn out', text: 'お客様の見え方', 'aria-label': 'お客様の画面での見え方を確かめる', onclick: function () { memberPreviewSub(box); } }));
      splitAt(box, lnCard || who);   // 設計74：左＝注意すること・目標／右＝直近の指導から下（狭い画面では何もしない）
      if (draft && draft.kind === 'profile') hearingForm(box, r, draft.data, draft.navMode);
      else if (draft && draft.kind === 'sub' && draft.sub === 'hearing') hearingForm(box, r, null, draft.navMode);
      else if (draft && draft.kind === 'sub' && draft.sub === 'safety' && agreed) safetyForm(box, draft.navMode);
    });
  }
  function goalCol(name, now, target, unit) {
    var rest = (now != null && target != null) ? r1(Math.abs(now - target)) : null;
    return el('div', {}, [el('div', { class: 'k-sub', text: name }),
      el('div', { class: 'k-num', style: 'font-size:20px;margin-top:4px;', text: now != null ? String(now) + unit : '—' }),
      el('div', { class: 'k-sub', text: target != null ? '→ ' + target + unit : '目標 未設定' }),
      el('div', { style: 'font-size:12px;font-weight:700;color:var(--k-acc);margin-top:4px;', text: rest != null ? 'あと ' + rest + unit : '' })]);
  }

  //   設計98：同意を記録した後は概要の控え（cur.summary）を捨ててから開き直す（契約タブは loadSummary の控えを使う＝捨てないと記録前の状態のまま描いていた）
  function reopenConsent() { cur.summary = null; open(cur.customerId, cur.name, cur.tab, null, 'replace'); }
  function consentRow(consent) {
    var row = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;' });
    var state0 = consent ? consent.state : 'none';
    function rec(stateTo, method) {
      var lbl = stateTo === 'agreed' ? '同意を記録しますか？（' + (method === 'paper' ? '紙の同意書' : 'LINE') + '）'
        : '同意の撤回を記録しますか？\n★記録済みの健康情報は削除され、元に戻せません。' + (consent && consent.byMember ? '\n（会員画面でご本人が同意した記録です。ご本人の申し出を確かめてから記録してください）' : '');
      if (!window.confirm(lbl)) return;
      kWrite('k_saveConsent', { customerId: cur.customerId, state: stateTo, method: method }, newReqId()).then(function (r) {
        if (!r || !r.success) { window.alert(errText(r)); return; }
        reopenConsent();   // 記録した画面（契約・会員）に留まる
      });
    }
    if (state0 !== 'agreed') {
      row.appendChild(el('button', { class: 'k-btn out small', text: '同意を記録（紙）', onclick: function () { rec('agreed', 'paper'); } }));
      row.appendChild(el('button', { class: 'k-btn out small', text: '同意を記録（LINE）', onclick: function () { rec('agreed', 'line'); } }));
    } else {
      row.appendChild(el('button', { class: 'k-btn out small k-danger', text: '撤回を記録', onclick: function () { rec('revoked', null); } }));
    }
    return row;
  }

  //   録音と AI の記録作成の同意（設計44）。表示と「撤回を記録」
  //   設計98：Worker が recVerbal（会員画面と同じ文面・同じ版）を返したときだけ［口頭で同意を得て記録］（スイッチ KARTE_CONSENT_VERBAL）
  function recConsentRow(rc, rv) {
    var s = rc && rc.state ? rc.state : 'unknown';
    var at = rc && typeof rc.changedAt === 'number' ? (function (t) { return (t.getUTCMonth() + 1) + '/' + t.getUTCDate(); })(new Date(rc.changedAt + 9 * 3600000)) : '';
    var how = rc && rc.byMember ? '（会員画面）' : (rc && rc.how === 'staff_verbal' ? '（店頭・口頭）' : '');
    var txt = s === 'agreed' ? '同意済み ' + at + how : (s === 'revoked' ? '撤回済み ' + at : (s === 'none' ? '未回答（会員画面で同意できます）' : '確認できませんでした'));
    var box = el('div', { class: 'k-reccons', style: 'margin-top:12px;' }, [
      el('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;' }, [
        el('div', { style: 'font-size:14px;font-weight:700;', text: '録音と AI の記録作成の同意' }),
        el('div', { style: 'font-size:12px;color:' + (s === 'agreed' ? 'var(--k-acc)' : 'var(--k-warn)') + ';', text: txt })])]);
    var verbal = !!(rv && rv.ver && rv.paragraphs);
    if (s === 'agreed') {
      box.appendChild(el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;' }, [
        el('button', { class: 'k-btn out small k-danger', text: '撤回を記録（店頭・セッション中の申し出）', onclick: function () {
          if (!window.confirm('録音と AI の記録作成への同意の撤回を記録しますか？\nこのお客様には、次から AI の振り分けを使えなくなります（' + (verbal ? 'もう一度同意するときは、会員画面か店頭で口頭で' : 'もう一度同意できるのは、ご本人が会員画面からだけです') + '）。')) return;
          kWrite('k_saveConsent', { customerId: cur.customerId, kind: 'rec_ai', state: 'revoked' }, newReqId()).then(function (r) {
            if (!r || !r.success) { window.alert(errText(r)); return; }
            reopenConsent();
          });
        } })]));
    }
    //   口頭の同意：未回答・撤回済み・古い版の同意（AI に使えない）のときだけ。読めない（unknown）ときは出さない
    if (verbal && (s === 'none' || s === 'revoked' || (s === 'agreed' && rc.current === false))) box.appendChild(recVerbalBox(rv, s === 'revoked'));
    return box;
  }
  //   設計98：文面（Worker の文を textContent・** だけ太字）→ 読み上げて同意を得たチェック1つ → 記録する。確かめはこのチェックの1回だけ
  function recVerbalBox(rv, wasRevoked) {
    var wrap = el('div', { class: 'k-recverbal', style: 'margin-top:10px;' });
    var openBtn = el('button', { type: 'button', class: 'k-btn out small', text: '口頭で同意を得て記録', onclick: function () { openBtn.style.display = 'none'; wrap.appendChild(panel()); } });
    wrap.appendChild(openBtn);
    function para(t) {
      var p = el('p', { style: 'margin:0 0 8px;font-size:13px;line-height:1.7;' });
      String(t).split('**').forEach(function (seg, i) { if (seg) p.appendChild(i % 2 ? el('b', { text: seg }) : document.createTextNode(seg)); });
      return p;
    }
    function panel() {
      var doc = el('div', { class: 'k-recverbal-doc', style: 'border:1px solid var(--k-line,#ddd);border-radius:10px;padding:10px 12px;max-height:50vh;overflow-y:auto;background:#fff;' },
        [el('div', { style: 'font-size:13px;font-weight:700;margin-bottom:8px;', text: rv.title })].concat((rv.paragraphs || []).map(para)));
      var cb = el('input', { type: 'checkbox', style: 'width:22px;height:22px;flex:none;margin:0;' });
      var go = el('button', { type: 'button', class: 'k-btn small', text: '記録する', disabled: 'disabled' });
      cb.onchange = function () { go.disabled = !cb.checked; };
      var lbl = el('label', { class: 'k-recverbal-ok', style: 'display:flex;align-items:center;gap:10px;min-height:44px;margin-top:10px;font-size:13px;' },
        [cb, el('span', { text: '上の文をお客様に読み上げ、口頭で同意を得ました' })]);
      var cancel = el('button', { type: 'button', class: 'k-btn out small', text: 'やめる', onclick: function () { box.remove(); openBtn.style.display = ''; } });
      go.onclick = function () {
        if (!cb.checked || go.disabled) return;
        go.disabled = true;
        kWrite('k_saveConsent', { customerId: cur.customerId, kind: 'rec_ai', state: 'agreed', method: 'staff_verbal', docVer: rv.ver, readAloud: true }, newReqId()).then(function (r) {
          if (r && r.success) { reopenConsent(); return; }
          if (r && r.code === 'DOC_CHANGED') { window.alert('文面が更新されました。開き直します。'); reopenConsent(); return; }
          window.alert(errText(r)); go.disabled = !cb.checked;
        });
      };
      var box = el('div', { style: 'margin-top:8px;' }, [
        wasRevoked ? el('div', { style: 'font-size:12px;color:var(--k-warn);margin-bottom:6px;', text: '以前に撤回の記録があります。ご本人に改めて確かめてください' }) : null,
        doc, lbl,
        el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;' }, [go, cancel])]);
      return box;
    }
    return wrap;
  }

  function field(lbl, val, type, attrs) {
    var i = el(type === 'area' ? 'textarea' : 'input', type === 'area' ? { rows: '3' } : { type: type || 'text' });
    if (attrs) for (var k in attrs) i.setAttribute(k, attrs[k]);
    if (val != null && val !== '') i.value = val;
    if (type === 'number') { i.inputMode = 'decimal'; i.step = 'any'; }
    return { row: el('label', { class: 'k-field' }, [el('span', { text: lbl }), i]), get: function () { return i.value.trim(); }, el: i };
  }
  function pills(tbl, selected, opts) {
    var o = opts || {}, sel = (selected || []).slice();
    var box = el('div', { class: 'k-pills' });
    var btns = {};
    function paint() {
      tbl.forEach(function (t) {
        var i = sel.indexOf(t[0]);
        btns[t[0]].className = 'k-pill' + (i >= 0 ? ' on' : '');
        btns[t[0]].textContent = (o.ordered && i >= 0 ? (i + 1) + ' ' : '') + t[1];
        btns[t[0]].setAttribute('aria-pressed', i >= 0 ? 'true' : 'false');
      });
    }
    tbl.forEach(function (t) {
      btns[t[0]] = el('button', { type: 'button', onclick: function () {
        cur.dirty = true;
        var i = sel.indexOf(t[0]);
        if (i >= 0) sel.splice(i, 1);
        else if (!o.max || sel.length < o.max) sel.push(t[0]);
        if (o.single) sel = i >= 0 ? [] : [t[0]];
        paint();
      } });
      box.appendChild(btns[t[0]]);
    });
    paint();
    return { el: box, get: function () { return sel.slice(); } };
  }
  function scale(val) {
    var v = val || null;
    var box = el('div', { style: 'display:grid;grid-template-columns:repeat(10,minmax(0,1fr));gap:3px;' });
    var bs = [];
    for (var n = 1; n <= 10; n++) (function (n) {
      var b = el('button', { type: 'button', style: 'min-height:38px;border-radius:6px;font-size:13px;font-family:inherit;', text: String(n), onclick: function () { cur.dirty = true; v = (v === n ? null : n); paint(); } });
      bs.push(b); box.appendChild(b);
    })(n);
    function paint() { bs.forEach(function (b, i) { var on = v === i + 1; b.style.cssText = 'min-height:38px;border-radius:6px;font-size:13px;font-family:inherit;border:' + (on ? '2px solid #243b66;background:#243b66;color:#fff;font-weight:700' : '1px solid #8692a6;background:#fff;color:#1c1f26'); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }); }
    paint();
    return { el: box, get: function () { return v; } };
  }

  // ---------------------------------------------------------------- ヒアリング入力
  function hearingForm(box, r, draftData, mode) {
    navPush({ cid: cur.customerId, tab: 'summary', sub: 'hearing' }, mode);
    box.innerHTML = '';
    var p = r.profile || {}, h = draftData ? draftData.hearing || {} : (p.hearing || {});
    var purposes = pills(PURPOSES, h.purposes);
    var slim = pills(SLIM_AREAS, h.slimAreas, { max: 3, ordered: true });
    var mot = scale(h.motivation);
    var tw = field('目標体重 kg', h.targetWeight, 'number'), tf = field('目標体脂肪率 %', h.targetFat, 'number');
    var dl = field('期日', draftData ? draftData.goalDeadline : p.goal_deadline, 'date');
    var ideal = field('理想の姿（本人の言葉で）', draftData ? draftData.goalText : p.goal_text, 'area', { maxlength: '500' });
    var now = field('いまの運動', h.exerciseNow, 'text', { maxlength: '100' }), past = field('過去の経験', h.exercisePast, 'text', { maxlength: '100' });
    var sleep = field('睡眠', h.sleep, 'text', { maxlength: '100' }), meals = field('食事', h.meals, 'text', { maxlength: '100' });
    box.appendChild(card('目的（いくつでも）', [purposes.el]));
    box.appendChild(card('引き締めたい部位（上位3つまで・押した順）', [slim.el]));
    var tg = el('div', { class: 'k-grid2' }, [tw.row, tf.row]);
    box.appendChild(card('目標', [tg, dl.row, ideal.row, el('div', { class: 'k-sub', style: 'margin-bottom:6px;', text: 'やる気（10段階）' }), mot.el]));
    box.appendChild(card('運動と生活', [el('div', { class: 'k-note-hint', text: '痛み・診断・服薬はここに書かず「注意すること」へ' }), el('div', { class: 'k-grid2' }, [now.row, past.row, sleep.row, meals.row])]));
    var reqId = newReqId();
    function collect() {
      var num = function (s) { return s === '' ? null : Number(s); };
      return { goalText: ideal.get(), goalDeadline: dl.get(), hearing: { purposes: purposes.get(), slimAreas: slim.get(), motivation: mot.get(),
        targetWeight: num(tw.get()), targetFat: num(tf.get()), exerciseNow: now.get(), exercisePast: past.get(), sleep: sleep.get(), meals: meals.get() } };
    }
    box.appendChild(el('button', { class: 'k-btn', text: 'ヒアリングを保存', onclick: function () {
      var data = collect();
      if ((data.hearing.targetWeight != null && !(data.hearing.targetWeight >= 20 && data.hearing.targetWeight <= 250))
          || (data.hearing.targetFat != null && !(data.hearing.targetFat >= 3 && data.hearing.targetFat <= 60))) { window.alert('目標の数値を確認してください。'); return; }
      if (!schemaOk(r)) { window.alert(SCHEMA_MSG); return; }
      var params = { customerId: cur.customerId, rev: r.profile ? r.profile.rev : 0, goalText: data.goalText, goalDeadline: data.goalDeadline, hearing: data.hearing };
      kWrite('k_saveProfile', params, reqId, { kind: 'profile', data: data }).then(function (w) {
        if (!w || !w.success) { window.alert(errText(w)); return; }
        window.alert('保存しました。'); open(cur.customerId, cur.name, 'summary', null, 'replace');
      });
    } }));
    box.appendChild(el('button', { class: 'k-btn out', text: '戻る', onclick: function () { goBack(); } }));
  }

  // ---------------------------------------------------------------- 安全面（健康情報・端末に退避しない）
  function safetyForm(box, mode) {
    navPush({ cid: cur.customerId, tab: 'summary', sub: 'safety' }, mode);
    box.innerHTML = ''; box.appendChild(msg('読み込み中…'));
    kRead('k_safety', { customerId: cur.customerId }).then(function (r) {
      box.innerHTML = '';
      if (!r || !r.success) { box.appendChild(msg(errText(r), true)); return; }
      if (r.consent !== 'agreed') { box.appendChild(msg('同意が無いため、健康情報は表示・記録できません。', true)); return; }
      var s = r.safety || {};
      var pain = (s.pain || []).map(function (x) { return { region: x.region, level: x.level, symptom: x.symptom || '' }; });
      var figs = el('div', { style: 'display:flex;gap:12px;justify-content:center;' });
      var list = el('div', { style: 'display:flex;flex-direction:column;gap:8px;margin-top:10px;' });
      var editor = el('div');
      function redraw() {
        figs.innerHTML = '';
        figs.appendChild(el('div', { style: 'text-align:center;' }, [bodyFigure(pain, 'f', 110), el('div', { class: 'k-sub', text: '前' })]));
        figs.appendChild(el('div', { style: 'text-align:center;' }, [bodyFigure(pain, 'b', 110), el('div', { class: 'k-sub', text: '後ろ' })]));
        list.innerHTML = '';
        pain.forEach(function (p, i) {
          list.appendChild(el('div', { style: 'display:flex;align-items:center;gap:8px;font-size:14px;' }, [
            el('span', { style: 'flex:1;min-width:0;', text: label(REGIONS, p.region) + ' ' + p.level + '/10' + (p.symptom ? '（' + p.symptom + '）' : '') }),
            el('button', { type: 'button', class: 'k-btn out small', text: '直す', onclick: function () { edit(p.region); } }),
            el('button', { type: 'button', class: 'k-btn out small k-danger', text: '外す', onclick: function () { cur.dirty = true; pain.splice(i, 1); redraw(); } })]));
        });
      }
      function edit(region) {
        editor.innerHTML = '';
        var ex = null; pain.forEach(function (p) { if (p.region === region) ex = p; });
        var lv = scale(ex ? ex.level : null);
        var sy = field('症状（80字まで）', ex ? ex.symptom : '', 'text', { maxlength: '80' });
        editor.appendChild(el('div', { class: 'k-caution', style: 'margin-top:10px;' }, [el('div', { class: 'k-h', text: label(REGIONS, region) + ' の強さ' }), lv.el, el('div', { style: 'height:8px;' }), sy.row,
          el('button', { type: 'button', class: 'k-btn small', text: 'この部位を入れる', onclick: function () {
            if (!lv.get()) { window.alert('強さを選んでください。'); return; }
            cur.dirty = true;
            var item = { region: region, level: lv.get(), symptom: sy.get() };
            var done = false; pain.forEach(function (p, i) { if (p.region === region) { pain[i] = item; done = true; } });
            if (!done) { if (pain.length >= 12) { window.alert('部位は12か所までです。'); return; } pain.push(item); }
            editor.innerHTML = ''; redraw();
          } })]));
      }
      var pick = el('div', { class: 'k-pills', style: 'margin-top:10px;' });
      REGIONS.forEach(function (t) { pick.appendChild(el('button', { type: 'button', class: 'k-pill', text: t[1], onclick: function () { edit(t[0]); } })); });
      var f = { conditions: field('既往歴', s.conditions, 'area', { maxlength: '500' }), injuries: field('ケガ', s.injuries, 'area', { maxlength: '500' }),
                diagnosis: field('医師の診断', s.diagnosis, 'area', { maxlength: '500' }), medication: field('服薬', s.medication, 'area', { maxlength: '500' }),
                restrictions: field('運動制限', s.restrictions, 'area', { maxlength: '500' }), painSites: field('痛む部位（自由記入・旧欄）', s.pain_sites, 'area', { maxlength: '500' }) };
      box.appendChild(card('痛み・不調', [msg('部位を選び、強さを 1〜10 で入れます。ここに入れた内容は概要の一番上に出ます（トレーナー全員が読めます）。'), figs, list, pick, editor]));
      var c2 = card('健康の情報', []);
      for (var k in f) c2.appendChild(f[k].row);
      box.appendChild(c2);
      //   設計62 改訂8（I99）：過去分の取り込みで入れた体の注意（日付つき）。読めない（null）は「読めませんでした」・0件は出さない
      if (r.healthNotes === null && 'healthNotes' in r) box.appendChild(card('取り込んだ体の注意（日付つき）', [msg('読めませんでした（開き直すともう一度読みます）。', true)], 'k-card k-hnotes'));
      else if (Array.isArray(r.healthNotes) && r.healthNotes.length) {
        var c3 = card('取り込んだ体の注意（日付つき）', [], 'k-card k-hnotes');
        r.healthNotes.forEach(function (h) {
          var row = el('div', { class: 'k-hnote', style: 'border-top:1px solid var(--k-line);padding-top:6px;display:flex;flex-direction:column;gap:4px;' }, [
            el('div', { class: 'k-sub', text: mdw(h.date) + ' ' + String(h.date || '').slice(0, 4) + '・' + trainerName(h.by, h.byName) }),
            el('div', { style: 'white-space:pre-wrap;font-size:14px;', text: h.body })]);
          if (String(h.by) === String(state.trainerId) || state._isOwner) row.appendChild(el('button', { type: 'button', class: 'k-btn out small k-danger k-hndel', style: 'min-height:44px;margin:0;align-self:flex-start;', text: '削除', onclick: function () {
            if (!window.confirm('この体の注意を削除しますか？（元に戻せません）')) return;
            kWrite('k_deleteHealthNote', { hnoteId: h.id }, newReqId(), null).then(function (w) {
              if (!w || !w.success) { window.alert(errText(w)); return; }
              safetyForm(box, 'replace');
            });
          } }));
          c3.appendChild(row);
        });
        if (r.healthNotesTruncated) c3.appendChild(el('div', { class: 'k-sub', style: 'font-size:12px;', text: '新しい100件だけを表示しています。' }));
        box.appendChild(c3);
      }
      redraw();
      var reqId = newReqId();
      box.appendChild(el('button', { class: 'k-btn', text: '保存する', onclick: function () {
        if (!schemaOk(r)) { window.alert(SCHEMA_MSG); return; }
        var params = { customerId: cur.customerId, rev: r.safety ? r.safety.rev : 0,
          painMap: pain.map(function (p) { return { region: p.region, level: p.level, symptom: p.symptom || null }; }) };
        for (var k in f) params[k] = f[k].get();
        //   ★安全面は端末に退避しない（健康情報を sessionStorage に残さない）
        kWrite('k_saveSafety', params, reqId, null).then(function (w) {
          if (!w || !w.success) { window.alert(errText(w)); return; }
          window.alert('保存しました。'); open(cur.customerId, cur.name, 'summary', null, 'replace');
        });
      } }));
      box.appendChild(el('button', { class: 'k-btn out', text: '戻る', onclick: function () { goBack(); } }));
    });
  }

  function membershipCard(dd) {   // dd＝読み直しの前に入れていた発効日（退避から戻す）
    var d = field('発効日', (dd && dd.effectiveDate) || today(), 'date'); d.el.max = today();
    function rec(kind) {
      if (!window.confirm((kind === 'withdrawn' ? '退会' : '再入会') + '（' + d.get() + '）を記録しますか？')) return;
      kWrite('k_recordMembership', { customerId: cur.customerId, kind: kind, effectiveDate: d.get() }, newReqId(), { kind: 'membership', cid: cur.customerId, tab: 'contract', data: { effectiveDate: d.get() } }).then(function (r) {
        window.alert(r && r.success ? '記録しました。' : errText(r));
      });
    }
    return el('div', { style: 'border-top:1px solid #dde3eb;padding-top:12px;' }, [el('div', { style: 'font-size:14px;font-weight:700;margin-bottom:6px;', text: '退会・再入会の記録' }), msg('退会後3年の保存期間の起算日になります。契約の期限切れとは別に、退会が決まったときだけ記録してください。'), d.row,
      el('div', { style: 'display:flex;gap:6px;' }, [
        el('button', { class: 'k-btn out small', style: 'flex:1;', text: '退会を記録', onclick: function () { rec('withdrawn'); } }),
        el('button', { class: 'k-btn out small', style: 'flex:1;', text: '再入会を記録', onclick: function () { rec('rejoined'); } })])]);
  }

  // ---------------------------------------------------------------- 体組成
  function latestBody(rows) {
    var out = {};
    (rows || []).slice().sort(function (a, b) { return a.d < b.d ? -1 : 1; }).forEach(function (x) { METRICS.concat([['lean']]).forEach(function (m) { if (x[m[0]] != null) out[m[0]] = x[m[0]]; }); });
    return out;
  }
  /** 値のある記録の、最後の2つ（前回比） */
  function lastTwo(rows, key) {
    var v = (rows || []).filter(function (x) { return x[key] != null; }).sort(function (a, b) { return a.d < b.d ? -1 : 1; });
    return { first: v[0] || null, prev: v.length >= 2 ? v[v.length - 2] : null, last: v[v.length - 1] || null, n: v.length };
  }
  /**
   * 見立ての一言（規則で決める・断定しない・設計31）。記録2件未満は null
   *   返り値 { kind:'good'|'reverse'|'slow'|'mixed', text }
   */
  function assess(rows, purposes) {
    var w = lastTwo(rows, 'w'), f = lastTwo(rows, 'pbf'), m = lastTwo(rows, 'smm');
    if (!w.prev && !f.prev) return null;
    var dw = w.prev ? w.last.w - w.prev.w : 0, df = f.prev ? f.last.pbf - f.prev.pbf : 0, dm = m.prev ? m.last.smm - m.prev.smm : 0;
    var lose = (purposes || []).some(function (k) { return k === 'diet' || k === 'bodymake'; });
    if (Math.abs(dw) < 0.3 && Math.abs(df) < 0.3) return { kind: 'slow', text: '前回からの変化はゆるやかです。食事・運動・生活のうち、続けやすい点を一つ決めて次回まで試してみましょう。' };
    if (lose && dw > 0 && df > 0) return { kind: 'reverse', text: '目的とは逆の動きが見られます。下の「変化の理由を確かめる」で食事・運動・生活を整理し、次回の方針を決めましょう。' };
    if (dw <= 0 && df <= 0 && !(dm < -0.2)) return { kind: 'good', text: '体重と体脂肪率が下がり、骨格筋量は保てています。いまの進め方で良さそうです。次回も同じ時間帯に測ると比べやすくなります。' };
    return { kind: 'mixed', text: '指標によって動きが分かれています。測る時間帯や前日の食事でも変わるため、次回の測定と合わせて見ていきましょう。' };
  }

  function lineChart(points, goalPts, unit) {
    var pts = (points || []).filter(function (p) { return p.v != null; });
    if (pts.length < 1) return msg('まだ記録がありません。');
    var W = 320, H = 160, P = 28;
    var all = pts.map(function (p) { return p.v; }).concat((goalPts || []).map(function (g) { return g.v; }));
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
    if (hi === lo) { hi += 1; lo -= 1; }
    var dates = pts.map(function (p) { return p.d; }).concat((goalPts || []).map(function (g) { return g.d; })).sort();
    var t0 = Date.parse(dates[0]), t1 = Date.parse(dates[dates.length - 1]); if (t1 === t0) t1 = t0 + 86400000;
    function x(d) { return P + (W - P * 2) * (Date.parse(d) - t0) / (t1 - t0); }
    function y(v) { return H - P + 10 - (H - P * 2 + 10) * (v - lo) / (hi - lo); }
    var s = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img', 'aria-label': '推移 ' + pts[0].v + unit + ' から ' + pts[pts.length - 1].v + unit });
    [0.25, 0.5, 0.75].forEach(function (r) { s.appendChild(sv('line', { x1: P, x2: W - 4, y1: (H * r).toFixed(1), y2: (H * r).toFixed(1), stroke: '#eceae4' })); });
    if (goalPts && goalPts.length >= 2) s.appendChild(sv('polyline', { fill: 'none', stroke: '#b8965a', 'stroke-dasharray': '5 4', 'stroke-width': 1.5,
      points: goalPts.map(function (g) { return x(g.d).toFixed(1) + ',' + y(g.v).toFixed(1); }).join(' ') }));
    s.appendChild(sv('polyline', { fill: 'none', stroke: '#243b66', 'stroke-width': 2.2, 'stroke-linejoin': 'round', points: pts.map(function (p) { return x(p.d).toFixed(1) + ',' + y(p.v).toFixed(1); }).join(' ') }));
    pts.forEach(function (p) {
      //   ● 本人の記録 ○ InBody
      s.appendChild(sv('circle', p.src === 'i' ? { cx: x(p.d).toFixed(1), cy: y(p.v).toFixed(1), r: 3.6, fill: '#ffffff', stroke: '#243b66', 'stroke-width': 2 }
        : { cx: x(p.d).toFixed(1), cy: y(p.v).toFixed(1), r: 3.2, fill: '#243b66' }));
    });
    s.appendChild(sv('text', { x: 2, y: 12, 'font-size': 10, fill: '#5d574e' }, hi.toFixed(1)));
    s.appendChild(sv('text', { x: 2, y: H - 4, 'font-size': 10, fill: '#5d574e' }, lo.toFixed(1)));
    s.appendChild(sv('text', { x: P, y: H - 2, 'font-size': 10, fill: '#5d574e' }, md(dates[0])));
    s.appendChild(sv('text', { x: W - 34, y: H - 2, 'font-size': 10, fill: '#5d574e' }, md(dates[dates.length - 1])));
    return s;
  }

  // ---------------------------------------------------------------- 体成分の履歴（案E・設計87）
  //   1行1指標（並びは固定）・各行は自分の目盛りの背の低い折れ線・印字した日に縦の点線と数値・一番下に日付
  //   ★値の無い日は補間しない（なぞる値は「—」）。体脂肪量は Worker の合成値（rows.fat・出所は s.fat＝s.pbf）をそのまま使う
  //   除脂肪体重（lbm・2026-12-24）：Worker の synthesizeBody の値だけ（同じ日・同じ出所の体重と体脂肪率が両方ある日・出所は s.lbm）。画面で計算しない
  var BH_ORDER = ['w', 'smm', 'fat', 'pbf', 'lbm', 'waist'];
  var BH_M = {
    w: { name: '体重', unit: 'kg', c: '#2f5bb0', dash: '', shape: 'circle' },
    smm: { name: '骨格筋量', unit: 'kg', c: '#1d8566', dash: '2 3', shape: 'triangle' },
    fat: { name: '体脂肪量', unit: 'kg', c: '#8e3b8a', dash: '', shape: 'tdown', calc: true },   // 見本では体脂肪率と同じ色・線・点で見分けにくかった＝紫・実線・下向き三角
    pbf: { name: '体脂肪率', unit: '%', c: '#c0532a', dash: '7 4', shape: 'square' },
    lbm: { name: '除脂肪体重', unit: 'kg', c: '#2c7a8c', dash: '4 2', shape: 'diamond', calc: true },
    waist: { name: 'ウエスト', unit: 'cm', c: '#5f6b75', dash: '10 3 2 3', shape: 'diamond' }
  };
  var BH_LABEL_GAP = 34, BH_LABEL_MAX = 8, BH_DAY = 86400000;
  var bhState = { sel: ['w', 'smm', 'fat', 'pbf', 'lbm'], days: 90 };   // 開いている間は選んだ行と期間を覚える（端末には残さない）
  function bhMark(shape, x, y, c, hollow) {
    var a = { fill: hollow ? '#ffffff' : c, stroke: hollow ? c : '#ffffff', 'stroke-width': hollow ? 1.8 : 1.2, 'data-src': hollow ? 'i' : 's' };
    if (shape === 'circle') { a.cx = x.toFixed(1); a.cy = y.toFixed(1); a.r = 3.6; return sv('circle', a); }
    if (shape === 'square') { a.x = (x - 3.4).toFixed(1); a.y = (y - 3.4).toFixed(1); a.width = 6.8; a.height = 6.8; return sv('rect', a); }
    var p = shape === 'triangle' ? [x, y - 4.4, x + 4.2, y + 3.2, x - 4.2, y + 3.2] : shape === 'tdown' ? [x, y + 4.4, x + 4.2, y - 3.2, x - 4.2, y - 3.2] : [x, y - 4.6, x + 4.4, y, x, y + 4.6, x - 4.4, y];
    a.points = p.map(function (n) { return n.toFixed(1); }).join(' ');
    return sv('polygon', a);
  }
  function bhKey(m, w) {
    var s = sv('svg', { width: w, height: 12, viewBox: '0 0 ' + w + ' 12', 'aria-hidden': 'true' });
    s.appendChild(sv('line', { x1: 1, x2: w - 1, y1: 6, y2: 6, stroke: m.c, 'stroke-width': 2, 'stroke-dasharray': m.dash || 'none' }));
    var mk = bhMark(m.shape, w / 2, 6, m.c, false); mk.removeAttribute('data-src'); s.appendChild(mk);   // 印の中の点は記録の点に数えない
    return s;
  }
  function bhSrc(r, k) { return (r && r.s && r.s[k]) || null; }
  /** 目標線を横軸の範囲 [t0,t1] で切る（区間ごとに直線で補間）。2点未満・重ならないなら null */
  function bhGoalClip(goal, t0, t1) {
    var g = ((goal && goal.points) || []).map(function (p) { return { t: Date.parse(p.d), v: Number(p.v) }; })
      .filter(function (p) { return isFinite(p.t) && isFinite(p.v) && p.v; }).sort(function (a, b) { return a.t - b.t; });
    if (g.length < 2 || g[g.length - 1].t < t0 || g[0].t > t1) return null;
    function at(t) { for (var i = 1; i < g.length; i++) if (t <= g[i].t) { var a = g[i - 1], b = g[i]; return b.t === a.t ? b.v : a.v + (b.v - a.v) * (t - a.t) / (b.t - a.t); } return g[g.length - 1].v; }
    var s = Math.max(t0, g[0].t), e = Math.min(t1, g[g.length - 1].t);
    var out = [{ t: s, v: at(s) }];
    g.forEach(function (p) { if (p.t > s && p.t < e) out.push(p); });
    if (e > s) out.push({ t: e, v: at(e) });
    return out.length >= 2 ? out : null;
  }
  /** 印字する日：InBody の日（その日のどれかが 'i'）を新しい順→残りを新しい順。選んだ日と gap 以上離れていれば選ぶ・最大 max 回 */
  function bhPickLabels(dates, isI, X, gap, max) {
    var cand = dates.filter(function (d) { return isI[d]; }).reverse().concat(dates.filter(function (d) { return !isI[d]; }).reverse());
    var lab = [];
    cand.forEach(function (d) {
      if (lab.length >= max) return;
      var x = X(Date.parse(d));
      if (lab.every(function (e) { return Math.abs(X(Date.parse(e)) - x) >= gap; })) lab.push(d);
    });
    return lab.sort();
  }
  function bhFmt(v) { return r1(v).toFixed(1); }
  function bodyHistory(rows, goal) {
    var root = el('div', { class: 'k-bh' });
    var box = el('div'), seg = el('div', { class: 'k-seg', style: 'margin-top:10px;' }), notes = el('div');
    root.appendChild(box); root.appendChild(seg); root.appendChild(notes);
    var lastW = 0;
    //   除脂肪体重の行は値のある日が1つでもあるときだけ（古い Worker・材料の無いお客様では行ごと出さない）
    var ORD = BH_ORDER.filter(function (k) { return k !== 'lbm' || (rows || []).some(function (x) { return x && x.lbm != null && isFinite(Number(x.lbm)); }); });
    function width() { var w = Math.round(box.clientWidth || root.clientWidth || 0); return w > 120 ? w : 320; }
    //   設計89（案2）：行の名前を押すと畳む・開く。最後の1つの開いた行は畳めない。並びは BH_ORDER のまま
    function toggle(k) {
      var i = bhState.sel.indexOf(k), openN = ORD.filter(function (x) { return bhState.sel.indexOf(x) >= 0; }).length;
      if (i >= 0) { if (openN > 1) bhState.sel.splice(i, 1); else return; } else bhState.sel.push(k);
      draw();
    }
    [[30, '1ヶ月'], [90, '3ヶ月'], [0, '全部']].forEach(function (p) {
      seg.appendChild(el('button', { type: 'button', text: p[1], onclick: function () { bhState.days = p[0]; draw(); } }));
    });
    function draw() {
      box.innerHTML = ''; notes.innerHTML = '';
      Array.prototype.forEach.call(seg.children, function (b, i) { b.className = [30, 90, 0][i] === bhState.days ? 'on' : ''; });
      var since = bhState.days ? new Date(Date.now() + 9 * 3600000 - bhState.days * BH_DAY).toISOString().slice(0, 10) : '0000';
      var inP = (rows || []).filter(function (x) { return x && x.d >= since && isFinite(Date.parse(x.d)); }).slice().sort(function (a, b) { return a.d < b.d ? -1 : 1; });
      var keys = ORD.filter(function (k) { return bhState.sel.indexOf(k) >= 0; });
      if (!keys.length) keys = [ORD[0]];
      var ALL = ORD.map(function (k) {
        var map = {}, pts = [];
        inP.forEach(function (x) { if (x[k] != null && isFinite(Number(x[k]))) { var p = { d: x.d, t: Date.parse(x.d), v: Number(x[k]), src: bhSrc(x, k) }; pts.push(p); map[x.d] = p; } });
        return { k: k, m: BH_M[k], pts: pts, map: map, open: keys.indexOf(k) >= 0 };
      });
      var A = ALL.filter(function (a) { return a.open; });   // 日付・印字・なぞるは開いた行だけで
      var dates = []; A.forEach(function (a) { a.pts.forEach(function (p) { if (dates.indexOf(p.d) < 0) dates.push(p.d); }); }); dates.sort();
      var isI = {}; inP.forEach(function (x) { if (x.s && Object.keys(x.s).some(function (k) { return x.s[k] === 'i'; })) isI[x.d] = true; });
      var W = width(); lastW = W;
      var PW = Math.max(160, W - 80), L = 8, R = 14, H = 64, TOP = 18, BOT = H - 8;
      var t0 = dates.length ? Date.parse(dates[0]) : Date.now(), t1 = dates.length ? Date.parse(dates[dates.length - 1]) : t0;
      if (t1 === t0) { t0 -= BH_DAY; t1 += BH_DAY; }
      function X(t) { return L + (PW - L - R) * (t - t0) / (t1 - t0); }
      var lab = bhPickLabels(dates, isI, X, BH_LABEL_GAP, BH_LABEL_MAX);
      var rowsP = [];
      //   左の列（80px）に収まるよう、日付と値を2行に分ける（「最新 11/29」／「69.0 ●」）
      function setHv(hv, top, val) { hv.innerHTML = ''; if (top) hv.appendChild(el('div', { text: top })); hv.appendChild(el('div', { class: 'k-bhval', text: val })); }
      function sync(d) {
        rowsP.forEach(function (P) {
          if (!d) { P.hl.setAttribute('opacity', 0); setHv(P.hv, P.def[0], P.def[1]); return; }
          var x = X(Date.parse(d)); P.hl.setAttribute('x1', x.toFixed(1)); P.hl.setAttribute('x2', x.toFixed(1)); P.hl.setAttribute('opacity', 0.5);
          var p = P.a.map[d]; setHv(P.hv, md(d), p ? bhFmt(p.v) + (p.src === 'i' ? ' ○' : ' ●') : '—');
        });
      }
      function nearest(t) { var best = null, bd = Infinity; dates.forEach(function (d) { var x = Math.abs(Date.parse(d) - t); if (x < bd) { bd = x; best = d; } }); return best; }
      ALL.forEach(function (a) {
        var nm = el('div', { class: 'k-bhnm' }, [bhKey(a.m, 16), a.m.name, el('span', { class: 'k-bhchev', 'aria-hidden': 'true', text: a.open ? '▾' : '▸' })]);
        var lab0 = el('button', { type: 'button', class: 'k-bhlab', 'aria-expanded': a.open ? 'true' : 'false', onclick: function () { toggle(a.k); } }, [nm]);
        if (!a.open) {
          //   畳んだ行：名前と、期間の中の最新の値・日付だけの細い帯（グラフ・なぞる場所は無い）
          var lq = a.pts[a.pts.length - 1];
          var sh = el('div', { class: 'k-bhshut' }, lq ? [el('span', { class: 'k-bhval', text: bhFmt(lq.v) + ' ' + a.m.unit }), el('span', { text: '最新 ' + md(lq.d) })] : [el('span', { text: '—' })]);
          box.appendChild(el('div', { class: 'k-bhrow shut', 'data-k': a.k }, [lab0, sh]));
          return;
        }
        var hv = el('div', { class: 'k-bhhv' });
        lab0.appendChild(el('div', { text: a.m.unit + (a.m.calc ? '・計算' : '') })); lab0.appendChild(hv);
        var wrap = el('div', { class: 'k-bhcw' });
        box.appendChild(el('div', { class: 'k-bhrow', 'data-k': a.k }, [lab0, wrap]));
        var s = sv('svg', { viewBox: '0 0 ' + PW + ' ' + H, width: '100%', role: 'img', 'aria-label': a.m.name + 'の履歴' });
        lab.forEach(function (d) { var x = X(Date.parse(d)).toFixed(1); s.appendChild(sv('line', { x1: x, x2: x, y1: 2, y2: H, stroke: '#e3e1db', 'stroke-width': 1, 'stroke-dasharray': '2 3', 'data-lab': d })); });
        if (!a.pts.length) { setHv(hv, '', '—'); wrap.appendChild(s); wrap.appendChild(el('div', { class: 'k-bhnote', text: 'この期間の記録はありません' })); return; }
        var vals = a.pts.map(function (p) { return p.v; });
        var gp = a.k === 'w' ? bhGoalClip(goal, t0, t1) : null;
        if (gp) gp.forEach(function (g) { vals.push(g.v); });
        var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
        if (hi === lo) { hi += 0.5; lo -= 0.5; }
        function y(v) { return BOT - (BOT - TOP) * (v - lo) / (hi - lo); }
        if (gp) s.appendChild(sv('polyline', { class: 'k-bhgoal', fill: 'none', stroke: '#b8965a', 'stroke-width': 1.5, 'stroke-dasharray': '3 3', points: gp.map(function (g) { return X(g.t).toFixed(1) + ',' + y(g.v).toFixed(1); }).join(' ') }));
        if (a.pts.length > 1) s.appendChild(sv('polyline', { class: 'k-bhline', fill: 'none', stroke: a.m.c, 'stroke-width': 1.6, 'stroke-linejoin': 'round', 'stroke-dasharray': a.m.dash || 'none', points: a.pts.map(function (p) { return X(p.t).toFixed(1) + ',' + y(p.v).toFixed(1); }).join(' ') }));
        a.pts.forEach(function (p) {
          var x = X(p.t), yy = y(p.v);
          s.appendChild(bhMark(a.m.shape, x, yy, a.m.c, p.src === 'i'));
          if (lab.indexOf(p.d) >= 0) s.appendChild(sv('text', { x: x.toFixed(1), y: Math.max(10, yy - 7).toFixed(1), 'font-size': 10, 'text-anchor': 'middle', fill: '#1c2321', 'font-weight': 700, 'paint-order': 'stroke', stroke: '#ffffff', 'stroke-width': 3, 'data-d': p.d }, bhFmt(p.v)));
        });
        var hl = sv('line', { class: 'k-bhhl', x1: 0, x2: 0, y1: 0, y2: H, stroke: '#1c2321', 'stroke-width': 1, opacity: 0 });
        s.appendChild(hl);
        wrap.appendChild(s);
        var lp = a.pts[a.pts.length - 1];
        var P = { a: a, hl: hl, hv: hv, def: ['最新 ' + md(lp.d), bhFmt(lp.v) + (lp.src === 'i' ? ' ○' : ' ●')] };
        setHv(hv, P.def[0], P.def[1]); rowsP.push(P);
        //   なぞる：一番近い「測った日」へ吸着して全部の行へ。マウスは離れたら戻す・指は離しても残す（片手で読める）
        function mv(ev) {
          var rc = s.getBoundingClientRect(); if (!rc.width) return;
          var sx = (ev.clientX - rc.left) * PW / rc.width;
          sync(nearest(t0 + (sx - L) / (PW - L - R) * (t1 - t0)));
        }
        wrap.addEventListener('pointerdown', mv);
        wrap.addEventListener('pointermove', mv);
        wrap.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') sync(null); });
        wrap.addEventListener('pointercancel', function () { sync(null); });   // 縦にスクロールしたら外す
      });
      //   一番下の日付（印字した日）
      var ds = sv('svg', { viewBox: '0 0 ' + PW + ' 16', width: '100%', 'aria-hidden': 'true' });
      lab.forEach(function (d) { ds.appendChild(sv('text', { x: X(Date.parse(d)).toFixed(1), y: 12, 'font-size': 10, 'text-anchor': 'middle', fill: '#5b6661' }, md(d))); });
      box.appendChild(el('div', { class: 'k-bhdates' }, [el('div'), el('div', { class: 'k-bhcw' }, [ds])]));
      notes.appendChild(el('div', { class: 'k-sub', style: 'margin-top:6px;', text: '● 本人の記録　○ InBody' + (keys.indexOf('w') >= 0 ? '　点線＝体重の目標線' : '') }));
      if (keys.indexOf('fat') >= 0) notes.appendChild(el('div', { class: 'k-bhnote', text: '体脂肪量＝体重×体脂肪率（計算値）。体重と体脂肪率が同じ日に両方ある回だけ点を打ちます。' }));
      if (dates.length > lab.length) notes.appendChild(el('div', { class: 'k-bhnote', text: '数値は' + lab.length + '回分だけ印字（全' + dates.length + '回）。ほかの回はなぞると出ます。' }));
    }
    draw();
    //   置かれた入れ物の幅で描き直す（iPad で右の列へ移った後・回転）。幅が 24px 以上変わったときだけ＝描き直しで幅は変わらないので繰り返さない
    try {
      if (typeof ResizeObserver === 'function') {
        var ro = new ResizeObserver(function () {
          if (!root.isConnected) { ro.disconnect(); return; }
          var w = Math.round(box.clientWidth || 0);
          if (w > 120 && Math.abs(w - lastW) >= 24) draw();
        });
        ro.observe(box);
      }
    } catch (e) {}
    return root;
  }

  // ---------------------------------------------------------------- 種目ごとの推移（設計90・体成分の履歴と同じ部品）
  //   1行1種目・自分の目盛り・印字は全部の行で同じ日（34px 以上・最大8）・なぞると全部の行に縦線と値（記録の無い行は—）・行の名前で畳む・開く
  //   1日の値［最大重量｜推定1RM｜総挙上量］は端末に覚える。★左の自己ベストはどの値でも最大重量の規則（bestAllQuery・I-EH3）
  //   ★点・合計は本セットかつ無理やりでない行だけ（I66・I-EH1）。自重・実施のみは合計に入れない（I-EH2）。値の無い日は補間しない
  var EH_MODE_KEY = 'karte_exhist_mode_v1';
  var EH_MODES = [['a', '最大重量'], ['b', '推定1RM'], ['c', '総挙上量']];
  var EH_UNIT = { a: 'kg', b: 'kg・推定', c: '総挙上量' };   // 総挙上量は値に kg を付けるので単位の行は名前だけ
  var EH_COLORS = ['#243b66', '#2f7d5b', '#9a5b2e', '#6b4fa0', '#2c7a8c', '#a8456a', '#5b6661', '#7a6a2e'];
  var EH_OPEN_PART = 4, EH_OPEN_ALL = 8, EH_LEFT = 104, EH_ALL = 'すべて', EH_BODY = '全身';
  var EH_HELP = '最大重量＝その日いちばん重いセット（同じ重さなら回数が多い方）。推定1RM＝重量×(1＋回数÷30)。実際に挙げた重さではなく、13回以上だけの日は点になりません（点線）。総挙上量＝本セットの重量×回数の合計（kg）。無理やりを除き、ドロップの段と補助の回数は足しません。自重と実施のみの種目は合計に入りません。マシンとフリーウェイトを足した仕事量の目安で、強さの比較ではありません。左の自己ベストはどの値でも最大重量（無理やりを除く）。';
  var ehState = { cid: null, days: 0, part: EH_ALL, open: null, aopen: null };   // 開いている間だけ（端末に残さない）。値だけ端末に覚える
  function ehLoadMode() { try { var v = window.localStorage.getItem(EH_MODE_KEY); return (v === 'a' || v === 'b' || v === 'c') ? v : 'a'; } catch (e) { return 'a'; } }
  function ehSaveMode(v) { try { window.localStorage.setItem(EH_MODE_KEY, v); } catch (e) {} }
  function ehNum(v) { return String(Math.round(Number(v) * 100) / 100); }   // 設計103 (a)：重さは小数第2位まで
  //   総挙上量の書式（設計96・2026-12-09 オーナー「t は分かりづらい」）：四捨五入して kg の整数・千の位にカンマ（5,400kg・484kg）。t は使わない（設計90 の「1,000kg から t」を取り消し）。
  //     0.5kg 未満の正の値は「<1kg」（0kg と見せない・関門②）。会員側 _mkEhT と同じ
  //   設計96：点の上の数字の置き場所（10px の太字・半角 6.2px／全角 10px の見積り）。描く幅の端から文字の半分だけ離し、新しい日から順に隣と重ならないものだけ返す（{日付: x}）
  function ehLabPlace(pts, lab, X, PW) {
    var out = {}, left = Infinity;
    pts.slice().reverse().forEach(function (p) {
      if (lab.indexOf(p.d) < 0) return;
      var w = 0, t = String(p.lab); for (var i = 0; i < t.length; i++) w += t.charCodeAt(i) > 255 ? 10 : 6.2;
      var x = Math.min(Math.max(X(p.t), w / 2 + 1), PW - w / 2 - 1);
      if (x + w / 2 + 2 > left) return;
      out[p.d] = x; left = x - w / 2;
    });
    return out;
  }
  function ehT(kg) { var n = Number(kg), k = Math.round(n); if (n > 0 && k < 1) return '<1kg'; return String(k).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + 'kg'; }
  //   Worker の e1rm（routes/karte.js）と同じ式：1回はそのまま・13回以上は null
  function ehE1(w, r) { w = Number(w); r = Number(r); if (!(w >= 0) || !(r >= 1) || r > 12) return null; return r === 1 ? Math.round(w * 100) / 100 : Math.round(w * (1 + r / 30) * 10) / 10; }
  function ehColor(name) { var h = 0, s = String(name || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973; return EH_COLORS[h % EH_COLORS.length]; }
  /** 全期間の推移を使えるか：trAllOk('series') かつ全点に数の w・r・vol（古い Worker の点＝e1rm だけは使わない・関門① 重2） */
  function ehAllOk() {
    if (!trAllOk('series')) return false;
    return cur.trAll.seriesAll.every(function (x) { return x && typeof x.d === 'string' && x.exercise && typeof x.w === 'number' && typeof x.r === 'number' && typeof x.vol === 'number'; });
  }
  /** 読んだ回から日×種目の点を作る（Worker の seriesAll と同じ規則）。数字の無い種目の日も */
  function ehFromSessions(sessions) {
    var day = {}, pts = [], done = {}, dl = [];
    (sessions || []).forEach(function (s) {
      if (!s || typeof s.session_date !== 'string') return;
      (s.sets || []).forEach(function (st) {
        if (!st || st.forced === true) return;
        var w = Number(st.weight_kg), r = Number(st.reps);
        if (!(w >= 0) || !(r >= 1)) return;
        var k = s.session_date + '\u0000' + st.exercise, p = day[k];
        if (!p) { p = day[k] = { d: s.session_date, exercise: String(st.exercise), w: w, r: r, vol: 0, e1rm: null }; pts.push(p); }
        var e = ehE1(w, r);
        if (e != null && (p.e1rm == null || e > p.e1rm)) p.e1rm = e;
        if (w > p.w || (w === p.w && r > p.r)) { p.w = w; p.r = r; }
        p.vol += w * r;
      });
      if (isNewSess(s)) exOrder(s).groups.forEach(function (g) {
        if (!g.doneOnly || g.sets.length) return;
        var k = s.session_date + '\u0000' + g.exercise;
        if (!done[k]) { done[k] = 1; dl.push({ d: s.session_date, exercise: g.exercise }); }
      });
    });
    pts.forEach(function (p) { p.vol = Math.round(p.vol * 10) / 10; });
    return { pts: pts, done: dl };
  }
  /** 材料：全期間（Worker）が使えればそれ、だめなら読んだ回（src='loaded'＝「直近N回の中」と書く） */
  function ehMaterial(sessions) {
    var L = ehFromSessions(sessions);
    if (ehAllOk()) {
      var dOk = Array.isArray(cur.trAll.doneAll);
      var dn = dOk ? cur.trAll.doneAll.filter(function (x) { return x && typeof x.d === 'string' && x.exercise; }) : L.done;   // doneAll が読めなければ読んだ回の分で補い、注記する（関門② 中）
      return { pts: cur.trAll.seriesAll, done: dn, src: 'all', doneLoaded: !dOk };
    }
    return { pts: L.pts, done: L.done, src: 'loaded' };
  }
  /** 自己ベスト（最大重量の規則）。bestAll に載っていればそれ（全期間）。載っていない・使えないときは読んだ回で計算し loaded を付ける（関門① 重1） */
  function ehBest(sessions, ex) {
    if (trAllOk('best')) {
      var b = cur.trAll.bestAll.filter(function (x) { return x && x.exercise === ex; })[0];
      if (b) return { w: Number(b.w), r: Number(b.r), d: b.d, loaded: false };
      if (cur.trAll.agg.best === 'ok') return null;   // 全部載っている＝その種目に数えるセットが無い
    }
    var st = exerciseStats(sessions, ex);
    return st ? { w: Number(st.best.w), r: Number(st.best.r), d: st.best.d, loaded: true } : null;
  }
  function exHistory(sessions) {
    var root = el('div', { class: 'k-bh k-eh' });
    var head = el('div', { class: 'k-headrow' }), status = el('div'), seg = el('div', { class: 'k-ehseg' }), parts = el('div', { class: 'k-pills k-ehparts' });
    var mseg = el('div', { class: 'k-ehseg k-ehmseg', role: 'group', 'aria-label': '1日の値' });
    var mrow = helpRow(el('div', { class: 'k-ehmode' }, [el('span', { class: 'k-ehmlab', text: '1日の値' }), mseg]), EH_HELP, 'k-ehmwrap');
    var box = el('div', { class: 'k-ehbox' }), legend = el('div', { class: 'k-sub k-ehlegend' }), notes = el('div');
    [head, status, seg, parts, mrow, box, legend, notes].forEach(function (n) { root.appendChild(n); });
    if (ehState.cid !== cur.customerId) ehState = { cid: cur.customerId, days: 0, part: EH_ALL, open: null, aopen: null };
    var mode = ehLoadMode(), lastW = 0;
    [[30, '1ヶ月'], [90, '3ヶ月'], [0, '全部']].forEach(function (p) {
      seg.appendChild(el('button', { type: 'button', text: p[1], 'data-v': String(p[0]), onclick: function () { ehState.days = p[0]; draw(); } }));
    });
    EH_MODES.forEach(function (p) {
      mseg.appendChild(el('button', { type: 'button', text: p[1], 'data-v': p[0], onclick: function () { mode = p[0]; ehSaveMode(p[0]); ehState.aopen = null; draw(); } }));
    });
    function width() { var w = Math.round(box.clientWidth || root.clientWidth || 0); return w > 120 ? w : 330; }
    function draw() {
      head.innerHTML = ''; status.innerHTML = ''; parts.innerHTML = ''; box.innerHTML = ''; notes.innerHTML = ''; legend.textContent = '';
      Array.prototype.forEach.call(seg.children, function (b) { b.className = Number(b.getAttribute('data-v')) === ehState.days ? 'on' : ''; });
      Array.prototype.forEach.call(mseg.children, function (b) { b.className = b.getAttribute('data-v') === mode ? 'on' : ''; b.setAttribute('aria-pressed', b.getAttribute('data-v') === mode ? 'true' : 'false'); });
      var title = el('div', { class: 'k-h', style: 'margin:0;', text: '種目ごとの推移' }), span = el('div', { class: 'k-sub k-ehspan' });
      head.appendChild(title); head.appendChild(span);
      if (cur.trAllState === 'loading') status.appendChild(el('div', { class: 'k-sub k-trnote', style: 'font-size:12px;', text: '全期間の推移を読み込み中…' }));
      var M = ehMaterial(sessions);
      //   材料が替わったら（全期間の集計が届いた・読み直した）既定の開き方に戻す＝読み込み中に決めた開き方を残さない
      var mkey = M.src === 'all' ? cur.trAll : 'loaded:' + sessions.length;   // 読んだ回が増えたら（もっと前）も替わったと数える
      if (ehState.mkey !== mkey) { ehState.mkey = mkey; ehState.open = null; ehState.aopen = null; }
      var since = ehState.days ? new Date(Date.now() + 9 * 3600000 - ehState.days * BH_DAY).toISOString().slice(0, 10) : '0000';
      //   種目ごとに束ねる（自重＝全期間の材料のすべての点が 0kg）
      var EX = {}, names = [];
      function exOf(n) { if (!EX[n]) { EX[n] = { name: n, part: partOf(n), map: {}, days: {}, bw: true, any: false, last: null }; names.push(n); } return EX[n]; }
      M.pts.forEach(function (p) {
        if (!p || !isFinite(Date.parse(p.d))) return;
        var e = exOf(String(p.exercise)); e.any = true; if (Number(p.w) !== 0) e.bw = false;
        if (p.d >= since) { e.map[p.d] = p; e.days[p.d] = 1; }
      });
      M.done.forEach(function (x) { if (!isFinite(Date.parse(x.d))) return; var e = exOf(String(x.exercise)); if (x.d >= since) e.days[x.d] = 1; });
      var lastDay = null;
      names.forEach(function (n) { var e = EX[n]; e.dl = Object.keys(e.days).sort(); e.n = e.dl.length; e.last = e.n ? e.dl[e.n - 1] : null; e.pd = Object.keys(e.map).sort(); e.doneOnly = !e.pd.length; if (!e.any) e.bw = false; if (e.last && (!lastDay || e.last > lastDay)) lastDay = e.last; });
      var inP = names.map(function (n) { return EX[n]; }).filter(function (e) { return e.n > 0; });
      //   部位のチップ：［すべて］＋期間に行った部位だけ（PART_KEYS の順）
      var present = PART_KEYS.map(function (p) { return p[1]; }).filter(function (lb) { return inP.some(function (e) { return e.part === lb; }); });
      if (ehState.part !== EH_ALL && present.indexOf(ehState.part) < 0) { ehState.part = EH_ALL; ehState.open = null; ehState.aopen = null; }
      var isAll = ehState.part === EH_ALL;
      [EH_ALL].concat(present).forEach(function (lb) {
        parts.appendChild(el('button', { type: 'button', class: 'k-pill k-ehpart' + (lb === ehState.part ? ' on' : ''), text: lb, 'aria-pressed': lb === ehState.part ? 'true' : 'false',
          onclick: function () { if (ehState.part === lb) return; ehState.part = lb; ehState.open = null; ehState.aopen = null; draw(); } }));
      });
      //   行：すべて＝直近の回（期間の最後の日の全 session の和集合・関門① 重3）の種目／部位＝その部位の全種目。並びは日数→最後の日→名前
      var rows = inP.filter(function (e) { return isAll ? !!(lastDay && e.days[lastDay]) : e.part === ehState.part; });
      rows.sort(function (a, b) { return b.n - a.n || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0); });
      //   開いている行は今の行の中だけに絞る（期間を替えて消えた種目を残さない＝開いた行が0にならない・設計91 関門② と同じ直し方）
      if (ehState.open) ehState.open = ehState.open.filter(function (n) { return rows.some(function (e) { return e.name === n && !e.doneOnly; }); });
      if (!ehState.open) ehState.open = rows.filter(function (e) { return !e.doneOnly; }).slice(0, isAll ? EH_OPEN_ALL : EH_OPEN_PART).map(function (e) { return e.name; });
      //   その日の合計：すべて＝全身（いつも）／部位＝総挙上量のときだけその部位。自重・実施のみは入れない。0 の日は点にしない
      var aggs = [];
      if (isAll || mode === 'c') {
        var g = isAll ? EH_BODY : ehState.part, exs = inP.filter(function (e) { return !e.bw && !e.doneOnly && (isAll || e.part === g); }), sum = {};
        exs.forEach(function (e) { e.pd.forEach(function (d) { var v = Number(e.map[d].vol); if (v > 0) sum[d] = (sum[d] || 0) + v; }); });
        var ap = Object.keys(sum).sort().map(function (d) { var v = Math.round(sum[d] * 10) / 10; return { d: d, t: Date.parse(d), v: v, lab: ehT(v) }; });
        if (ap.length) { var mx = ap[0]; ap.forEach(function (p) { if (p.v > mx.v) mx = p; }); aggs.push({ agg: true, name: g, c: isAll ? '#243b66' : ehColor(g), pts: ap, mx: mx }); }
      }
      if (ehState.aopen) ehState.aopen = ehState.aopen.filter(function (n) { return aggs.some(function (a) { return a.name === n; }); });
      if (!ehState.aopen) ehState.aopen = aggs.map(function (a) { return a.name; });
      if (!ehState.open.length && !ehState.aopen.length) {   // 絞った結果どれも開いていなければ既定の開き方に戻す
        ehState.open = rows.filter(function (e) { return !e.doneOnly; }).slice(0, isAll ? EH_OPEN_ALL : EH_OPEN_PART).map(function (e) { return e.name; });
        ehState.aopen = aggs.map(function (a) { return a.name; });
      }
      //   1日の値
      function val(e, p) {
        if (e.bw) return { v: Number(p.r), lab: '×' + p.r };
        if (mode === 'a') return Number(p.w) === 0 ? { v: 0, lab: '自重×' + p.r } : { v: Number(p.w), lab: ehNum(p.w) + '×' + p.r };
        if (mode === 'b') return p.e1rm == null || !isFinite(Number(p.e1rm)) ? null : { v: Number(p.e1rm), lab: ehNum(p.e1rm) };
        return Number(p.vol) > 0 ? { v: Number(p.vol), lab: ehT(p.vol) } : null;
      }
      rows.forEach(function (e) {
        e.pts = []; e.vmap = {};
        e.pd.forEach(function (d) { var x = val(e, e.map[d]); if (x) { var q = { d: d, t: Date.parse(d), v: x.v, lab: x.lab }; e.pts.push(q); e.vmap[d] = q; } });
        e.best = ehBest(sessions, e.name); e.c = ehColor(e.name);
      });
      function isOpenRow(r) { return r.agg ? ehState.aopen.indexOf(r.name) >= 0 : (!r.doneOnly && ehState.open.indexOf(r.name) >= 0); }
      var openList = aggs.filter(isOpenRow).concat(rows.filter(isOpenRow));
      var dates = []; openList.forEach(function (r) { (r.agg ? r.pts : r.pts).forEach(function (p) { if (dates.indexOf(p.d) < 0) dates.push(p.d); }); }); dates.sort();
      span.textContent = (dates.length ? md(dates[0]) + '〜' + md(dates[dates.length - 1]) + '・' : '') + rows.length + '種目';
      if (!inP.length) { box.appendChild(el('div', { class: 'k-bhnote', text: 'この期間の記録はありません' })); }
      var W = width(); lastW = W;
      var PW = Math.max(160, W - EH_LEFT), L = 8, R = 16, H = 66, TOP = 20, BOT = H - 8;
      var t0 = dates.length ? Date.parse(dates[0]) : Date.now(), t1 = dates.length ? Date.parse(dates[dates.length - 1]) : t0;
      if (t1 === t0) { t0 -= BH_DAY; t1 += BH_DAY; }
      function X(t) { return L + (PW - L - R) * (t - t0) / (t1 - t0); }
      var lab = bhPickLabels(dates, {}, X, BH_LABEL_GAP, BH_LABEL_MAX);
      var RP = [];
      function setHv(hv, top, v) { hv.innerHTML = ''; if (top) hv.appendChild(el('div', { text: top })); hv.appendChild(el('div', { class: 'k-bhval', text: v })); }
      function sync(d) {
        RP.forEach(function (P) {
          if (!d) { P.hl.setAttribute('opacity', 0); setHv(P.hv, P.def[0], P.def[1]); return; }
          var x = X(Date.parse(d)); P.hl.setAttribute('x1', x.toFixed(1)); P.hl.setAttribute('x2', x.toFixed(1)); P.hl.setAttribute('opacity', 0.5);
          var p = P.map[d]; setHv(P.hv, md(d), p ? p.lab : '—');
        });
      }
      function nearest(t) { var b = null, bd = Infinity; dates.forEach(function (d) { var q = Math.abs(Date.parse(d) - t); if (q < bd) { bd = q; b = d; } }); return b; }
      function bestLab(e, b) { return Number(b.w) === 0 ? (e.bw ? '×' + b.r : '自重×' + b.r) : ehNum(b.w) + '×' + b.r; }
      function toggle(r) {
        var list = r.agg ? ehState.aopen : ehState.open, i = list.indexOf(r.name);
        if (i >= 0) { if (openList.length <= 1) return; list.splice(i, 1); } else list.push(r.name);   // 最後の1行は畳めない
        draw();
      }
      function sec(text) { box.appendChild(el('div', { class: 'k-ehsec', text: text })); }
      function renderRow(r) {
        var open = isOpenRow(r);
        var key = el('span', { class: 'k-ehkey' + (r.agg ? ' agg' : ''), style: 'background:' + r.c + ';', 'aria-hidden': 'true' });
        var nm = el('div', { class: 'k-bhnm' }, [key, el('span', { class: 'k-ehname', text: r.name }), el('span', { class: 'k-bhchev', 'aria-hidden': 'true', text: r.doneOnly ? '' : (open ? '▾' : '▸') })]);
        var lab0 = r.doneOnly ? el('div', { class: 'k-bhlab' }, [nm]) : el('button', { type: 'button', class: 'k-bhlab', 'aria-expanded': open ? 'true' : 'false', onclick: function () { toggle(r); } }, [nm]);
        var cls = 'k-bhrow' + (r.agg ? ' agg' : '') + (open ? '' : ' shut');
        if (!open) {
          var band = [];
          if (r.agg) { var la = r.pts[r.pts.length - 1]; band = [el('span', { class: 'k-bhval', text: la.lab }), el('span', { text: '最新 ' + md(la.d) }), el('span', { text: '最大 ' + r.mx.lab })]; }
          else if (r.doneOnly) band = [el('span', { class: 'k-ehdone', text: '実施のみ・' + r.n + '回' }), el('span', { text: '最後 ' + md(r.last) })];
          else {
            var lp = r.pts[r.pts.length - 1];
            band = [el('span', { class: 'k-bhval', text: lp ? lp.lab : '—' }), el('span', { text: '最新 ' + md(r.last) })];
            if (r.best) band.push(el('span', { class: 'k-ehstar', text: '★' + bestLab(r, r.best) }));
          }
          box.appendChild(el('div', { class: cls, 'data-ex': r.name }, [lab0, el('div', { class: 'k-bhshut' }, band)]));
          return;
        }
        var hv = el('div', { class: 'k-bhhv' });
        lab0.appendChild(el('div', { text: r.agg ? '総挙上量・合計' : r.bw ? '回・自重' : EH_UNIT[mode] })); lab0.appendChild(hv);
        if (r.agg) lab0.appendChild(el('div', { class: 'k-ehmax', text: '最大 ' + r.mx.lab + '（' + md(r.mx.d) + '）' }));
        else if (r.best) lab0.appendChild(el('div', { class: 'k-trbest', text: '自己ベスト ' + bestLab(r, r.best) + '（' + md(r.best.d) + (r.best.loaded ? '・直近' + sessions.length + '回の中' : '') + '）' }));
        var wrap = el('div', { class: 'k-bhcw' });
        box.appendChild(el('div', { class: cls, 'data-ex': r.name }, [lab0, wrap]));
        var s = sv('svg', { viewBox: '0 0 ' + PW + ' ' + H, width: '100%', role: 'img', 'aria-label': r.name + 'の推移' });
        lab.forEach(function (d) { var x = X(Date.parse(d)).toFixed(1); s.appendChild(sv('line', { x1: x, x2: x, y1: 2, y2: H, stroke: '#e3e1db', 'stroke-width': 1, 'stroke-dasharray': '2 3', 'data-lab': d })); });
        if (!r.pts.length) { setHv(hv, '', '—'); wrap.appendChild(s); wrap.appendChild(el('div', { class: 'k-bhnote', text: 'この期間の点はありません' })); return; }
        var vals = r.pts.map(function (p) { return p.v; }), lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
        if (hi === lo) { hi += 0.5; lo -= 0.5; }
        function y(v) { return BOT - (BOT - TOP) * (v - lo) / (hi - lo); }
        var dash = !r.agg && !r.bw && mode === 'b';
        if (r.pts.length > 1) s.appendChild(sv('polyline', { class: 'k-ehline', fill: 'none', stroke: r.c, 'stroke-width': 1.6, 'stroke-linejoin': 'round', 'stroke-dasharray': dash ? '4 3' : 'none', points: r.pts.map(function (p) { return X(p.t).toFixed(1) + ',' + y(p.v).toFixed(1); }).join(' ') }));
        var labX = ehLabPlace(r.pts, lab, X, PW);   // 設計96：点の上の数字は描く幅の中へ寄せ、隣と重なる印字は新しい日から順に残す（5桁＋kg で切れない）
        r.pts.forEach(function (p) {
          var x = X(p.t), yy = y(p.v), star = !r.agg && mode === 'a' && !!r.best && p.d === r.best.d;   // ★自己ベストの日（最大重量のときだけ）
          if (star) s.appendChild(sv('text', { class: 'k-ehstarpt', x: x.toFixed(1), y: (yy + 4).toFixed(1), 'font-size': 12, 'text-anchor': 'middle', fill: '#b8965a', 'data-d': p.d }, '★'));
          else s.appendChild(sv('circle', { class: 'k-ehpt', cx: x.toFixed(1), cy: yy.toFixed(1), r: 3, fill: r.c, 'data-d': p.d }));
          if (labX[p.d] != null) s.appendChild(sv('text', { class: 'k-ehlab', x: labX[p.d].toFixed(1), y: Math.max(10, yy - 7).toFixed(1), 'font-size': 10, 'text-anchor': 'middle', fill: '#1c2321', 'font-weight': 700, 'paint-order': 'stroke', stroke: '#ffffff', 'stroke-width': 3, 'data-d': p.d }, p.lab));
        });
        var hl = sv('line', { class: 'k-bhhl', x1: 0, x2: 0, y1: 0, y2: H, stroke: '#1c2321', 'stroke-width': 1, opacity: 0 });
        s.appendChild(hl); wrap.appendChild(s);
        var lp2 = r.pts[r.pts.length - 1];
        var P = { hl: hl, hv: hv, map: r.agg ? r.pts.reduce(function (m, p) { m[p.d] = p; return m; }, {}) : r.vmap, def: ['最新 ' + md(lp2.d), lp2.lab] };
        setHv(hv, P.def[0], P.def[1]); RP.push(P);
        function mv(ev) { var rc = s.getBoundingClientRect(); if (!rc.width) return; var sx = (ev.clientX - rc.left) * PW / rc.width; sync(nearest(t0 + (sx - L) / (PW - L - R) * (t1 - t0))); }
        wrap.addEventListener('pointerdown', mv);
        wrap.addEventListener('pointermove', mv);
        wrap.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') sync(null); });
        wrap.addEventListener('pointercancel', function () { sync(null); });
      }
      if (aggs.length) sec(isAll ? '全身（その日の総挙上量）' : 'その日の合計');
      aggs.forEach(renderRow);
      if (aggs.length && rows.length) sec(isAll ? '直近の回（' + md(lastDay) + '）の種目' : '種目ごと');
      rows.forEach(renderRow);
      if (dates.length) {
        var ds = sv('svg', { viewBox: '0 0 ' + PW + ' 16', width: '100%', 'aria-hidden': 'true' });
        lab.forEach(function (d) { ds.appendChild(sv('text', { x: X(Date.parse(d)).toFixed(1), y: 12, 'font-size': 10, 'text-anchor': 'middle', fill: '#5b6661' }, md(d))); });
        box.appendChild(el('div', { class: 'k-bhdates' }, [el('div'), el('div', { class: 'k-bhcw' }, [ds])]));
      }
      legend.textContent = '● その日の値' + (mode === 'b' ? '　┅ 推定' : '') + (mode === 'a' ? '　★ 自己ベストの日' : '') + '　— 記録なし';
      if (M.src === 'all' && cur.trAll.agg.series === 'truncated' && cur.trAll.seriesFrom) notes.appendChild(el('div', { class: 'k-sub k-trnote', style: 'font-size:12px;', text: '推移は ' + md(cur.trAll.seriesFrom) + ' から' }));
      if (M.src === 'all' && M.doneLoaded && inP.length) notes.appendChild(el('div', { class: 'k-sub k-trnote', style: 'font-size:12px;', text: '実施のみの回数は直近' + sessions.length + '回の中' }));
      if (M.src === 'loaded' && inP.length) notes.appendChild(el('div', { class: 'k-sub k-trnote', style: 'font-size:12px;', text: '推移は直近' + sessions.length + '回の中' }));
    }
    draw();
    root.redraw = draw;
    try {
      if (typeof ResizeObserver === 'function') {
        var ro = new ResizeObserver(function () {
          if (!root.isConnected) { ro.disconnect(); return; }
          var w = Math.round(box.clientWidth || 0);
          if (w > 120 && Math.abs(w - lastW) >= 24) draw();
        });
        ro.observe(box);
      }
    } catch (e) {}
    return root;
  }

  function delta(now, prev, unit, lowerIsGood) {
    if (now == null || prev == null) return el('div', { class: 'k-sub', text: '前回比 —' });
    var d = r1(now - prev);
    if (Math.abs(d) < 0.05) return el('div', { class: 'k-sub', text: 'ほぼ同じ' });
    var good = lowerIsGood ? d < 0 : d > 0;
    return el('div', { style: 'font-size:13px;' }, [el('span', { class: good ? 'k-down' : 'k-up', text: (d < 0 ? '▼ ' : '▲ ') + Math.abs(d) + unit }), el('span', { class: 'k-sub', text: ' 前回比' })]);
  }

  function tabBody(box, draft) {
    box.appendChild(msg('読み込み中…'));
    Promise.all([kRead('k_body', { customerId: cur.customerId }), loadSummary()]).then(function (rs) {
      var r = rs[0], s = rs[1];
      box.innerHTML = '';
      if (!r || !r.success) { box.appendChild(msg(errText(r), true)); return; }
      if (!r.ready) { box.appendChild(msg('体組成の記録を読み込めませんでした。しばらくしてから開き直してください（続くときはオーナーへ）。')); return; }
      //   ★書くのは上のボタンから専用の記入画面へ（2026-11-05 整理案）。読み直し後の復元・戻るでも記入画面を開き直す
      if (draft && (draft.kind === 'measure' || (draft.kind === 'sub' && draft.sub === 'measure'))) { measureSub(box, draft.kind === 'measure' ? draft.data : null, draft.navMode); return; }
      box.appendChild(el('button', { class: 'k-btn', text: '＋ 測定を記録', onclick: function () { measureSub(box, null); } }));
      var rows = r.rows || [];
      var hearing = (s && s.success && s.profile && s.profile.hearing) || {};
      var W2 = lastTwo(rows, 'w'), F2 = lastTwo(rows, 'pbf'), M2 = lastTwo(rows, 'smm'), WA = lastTwo(rows, 'waist'), LB = lastTwo(rows, 'lbm');
      var lastD = rows.length ? rows.slice().sort(function (a, b) { return a.d < b.d ? 1 : -1; })[0].d : null;
      box.appendChild(el('div', { class: 'k-sub', text: lastD ? '最新 ' + md(lastD) : '' }));
      function hero(name, t, key, unit) {
        return el('div', { class: 'k-card', style: 'padding:14px;' }, [el('div', { class: 'k-sub', text: name }),
          el('div', { class: 'k-num', style: 'font-size:24px;line-height:1.2;margin-top:4px;', text: t.last ? String(t.last[key]) : '—' }, []),
          el('div', { class: 'k-sub', text: unit }), delta(t.last && t.last[key], t.prev && t.prev[key], unit, true)]);
      }
      function small(name, t, key, unit, lowerIsGood) {
        return el('div', { class: 'k-card', style: 'padding:10px;' }, [el('div', { class: 'k-sub', text: name }),
          el('div', { class: 'k-num', style: 'font-size:16px;margin-top:2px;', text: t.last ? t.last[key] + unit : '—' }),
          delta(t.last && t.last[key], t.prev && t.prev[key], unit, lowerIsGood)]);
      }
      box.appendChild(el('div', { class: 'k-grid2' }, [hero('体重', W2, 'w', 'kg'), hero('体脂肪率', F2, 'pbf', '%')]));
      box.appendChild(el('div', { class: 'k-grid3' }, [small('骨格筋量', M2, 'smm', 'kg', false), small('ウエスト', WA, 'waist', 'cm', true), small('除脂肪体重', LB, 'lbm', 'kg', false)]));

      //   目標までの進み具合（最初の記録→目標）
      function prog(name, t, key, target, unit) {
        if (target == null || !t.first || !t.last) return null;
        var total = t.first[key] - target, done = t.first[key] - t.last[key];
        var pct = total === 0 ? 1 : Math.max(0, Math.min(1, done / total));
        return el('div', { style: 'display:flex;align-items:center;gap:10px;' }, [ring(pct, Math.round(pct * 100) + '%', 64),
          el('div', { style: 'font-size:12px;line-height:1.6;' }, [el('b', { text: name }), el('br'), document.createTextNode(t.first[key] + ' → ' + target + unit), el('br'),
            el('span', { style: 'color:var(--k-acc);font-weight:700;', text: 'あと ' + r1(Math.abs(t.last[key] - target)) + unit })])]);
      }
      var pw = prog('体重', W2, 'w', hearing.targetWeight, 'kg'), pf = prog('体脂肪率', F2, 'pbf', hearing.targetFat, '%');
      box.appendChild(card('目標までの進み具合', (pw || pf) ? [el('div', { class: 'k-grid2' }, [pw, pf])] : [msg('ヒアリングで目標体重・目標体脂肪率を入れると表示されます。')]));

      //   推移＝体成分の履歴（案E・設計87）：1行1指標・同じ日付で縦に揃える
      var chartCard = card('推移', [bodyHistory(rows, r.goal)]);   // 設計74：広いときの左右の切れ目
      box.appendChild(chartCard);

      var a = assess(rows, hearing.purposes);
      if (a) box.appendChild(el('div', { class: 'k-card', style: 'background:var(--k-acc-l);border-color:#d2ddf0;' }, [
        el('div', { class: 'k-h', text: '前回からの見立て（自動・目安）' }), el('div', { style: 'font-size:14px;line-height:1.75;', text: a.text }),
        el('div', { class: 'k-sub', style: 'margin-top:6px;', text: '※ 数字の動きから出す目安で、診断ではありません。' })]));
      box.appendChild(el('button', { class: 'k-btn out', text: '変化の理由を確かめる（指導の履歴へ）', onclick: function () { open(cur.customerId, cur.name, 'notes', { kind: 'reflect', data: {} }); } }));

      var gf = goalForm(r.goal, draftFor(draft, 'goalLine') ? draft.data : null);
      box.appendChild(gf);
      if (draftFor(draft, 'goalLine')) { gf.classList.add('k-restored'); try { gf.scrollIntoView({ block: 'center' }); } catch (e) {} }
      var hist = card('最近の記録', []);
      (r.raw || []).forEach(function (m) {
        var parts = MEASURE.filter(function (f) { return m[f[0]] != null; }).map(function (f) { return f[1] + ' ' + m[f[0]] + f[2]; });
        var row = el('div', { style: 'display:flex;justify-content:space-between;gap:8px;border-top:1px solid var(--k-line);padding:8px 0;font-size:13px;' }, [
          el('div', { style: 'flex:1;min-width:0;', text: md(m.d) + '　' + parts.join('・') })
        ]);
        var mine = m.origin === 'd1' && (String(m.enteredBy) === String(state.trainerId) || state._isOwner);
        if (mine || (state._isOwner && m.origin === 'sheet')) {
          row.appendChild(el('button', { class: 'k-btn out small k-danger', text: '削除', onclick: function () {
            if (!window.confirm(m.d + ' の記録を削除しますか？')) return;
            kWrite('k_deleteMeasurement', { id: m.id, rev: m.rev }, newReqId()).then(function (w) {
              if (!w || !w.success) { window.alert(errText(w)); return; }
              open(cur.customerId, cur.name, 'body', null, 'replace');
            });
          } }));
        }
        hist.appendChild(row);
      });
      if (!(r.raw || []).length) hist.appendChild(msg('まだ記録がありません。'));
      box.appendChild(hist);
      splitAt(box, chartCard);   // 設計74：左＝測定の記録・数字・目標／右＝推移のグラフから下（狭い画面では何もしない）
    });
  }

  function measureSub(box, draftData, mode) {
    navPush({ cid: cur.customerId, tab: 'body', sub: 'measure' }, mode);
    box.innerHTML = '';
    entryHead('測定を記録', '体組成の画面に戻る');
    box.appendChild(measureForm(draftData));
  }
  function measureForm(draftData) {
    var c = card('InBody・周囲径', [msg('測った項目だけ入れてください。体重と体脂肪率を入れれば除脂肪量は自動で計算します。')]);
    var d = field('測定日', (draftData && draftData.measuredDate) || today(), 'date'); d.el.max = today();
    c.appendChild(d.row);
    var inputs = {};
    var g = el('div', { class: 'k-grid2' });
    MEASURE.forEach(function (f) {
      var fl = field(f[1] + (f[2] ? '（' + f[2] + '）' : ''), draftData && draftData.values ? draftData.values[f[0]] : '', 'number');
      fl.el.step = String(f[3]);
      inputs[f[0]] = fl.el; g.appendChild(fl.row);
    });
    c.appendChild(g);
    var reqId = newReqId();
    var mbar = el('div', { class: 'k-savebar' });
    mbar.appendChild(el('button', { class: 'k-btn', text: '保存する', onclick: function () {
      var values = {}, any = false;
      for (var k in inputs) { var v = inputs[k].value.trim(); if (v !== '') { values[k] = Number(v); any = true; } }
      if (!any) { window.alert('1つ以上入力してください。'); return; }
      kWrite('k_addMeasurement', { customerId: cur.customerId, measuredDate: d.get(), values: values }, reqId, { kind: 'measure', data: { measuredDate: d.get(), values: values } }).then(function (w) {
        if (!w || !w.success) { window.alert(errText(w)); return; }
        window.alert('記録しました。'); open(cur.customerId, cur.name, 'body', null, 'replace');
      });
    } }));
    mbar.appendChild(el('div', { class: 'k-sub', style: 'text-align:center;margin-top:6px;', text: '保存すると「体組成」の画面に戻ります' }));
    return el('div', {}, [c, mbar]);
  }

  function goalForm(goal, dd) {   // dd＝読み直しの前に入れていた値（退避から戻す）
    var g = goal && goal.kind === 'line' ? goal.points : null;
    var sd = field('開始日', dd ? dd.startDate : (g ? g[0].d : today()), 'date'), ed = field('目標の期限', dd ? dd.endDate : (g ? g[1].d : ''), 'date');
    var sw = field('開始体重（kg）', dd ? dd.startWeight : (g ? g[0].v : ''), 'number'), tw = field('目標体重（kg）', dd ? dd.targetWeight : (g ? g[1].v : ''), 'number');
    var c = card('体重の目標線（グラフの点線）', [el('div', { class: 'k-grid2' }, [sd.row, ed.row, sw.row, tw.row])]);
    if (goal && goal.kind === 'phases') c.appendChild(msg('いまは期ごとの目標（シートから写したもの）が使われています。ここで保存しても、期の目標が優先されます。'));
    var reqId = (dd && dd.reqId) || newReqId();
    c.appendChild(el('button', { class: 'k-btn out', text: '目標線を保存', onclick: function () {
      var gd = { startDate: sd.get(), endDate: ed.get(), startWeight: sw.get(), targetWeight: tw.get(), reqId: reqId };
      kWrite('k_saveGoalLine', { customerId: cur.customerId, startDate: gd.startDate, endDate: gd.endDate, startWeight: gd.startWeight, targetWeight: gd.targetWeight }, reqId, { kind: 'goalLine', cid: cur.customerId, tab: 'body', data: gd }).then(function (w) {
        if (!w || !w.success) { window.alert(errText(w)); return; }
        window.alert('保存しました。'); open(cur.customerId, cur.name, 'body', null, 'replace');
      });
    } }));
    return c;
  }

  // ---------------------------------------------------------------- トレーニング
  //   部位：共有の一覧の部位 → 無ければ名前からの推定 → それも無ければ「その他」
  function guessPart(ex) { for (var i = 0; i < PART_RULES.length; i++) if (PART_RULES[i][1].test(String(ex || ''))) return PART_RULES[i][0]; return 'other'; }
  //   部位：共有の一覧に登録した部位 → 固定の表の部位（設計52）→ 名前からの推定
  function partKeyOf(ex) { var n = String(ex || ''), k = exMaster[n]; if (k && PART_KEYS.some(function (p) { return p[0] === k; })) return k; if (Object.prototype.hasOwnProperty.call(EX_TABLE_PART, n)) return EX_TABLE_PART[n]; return guessPart(ex); }
  function partOf(ex) { return label(PART_KEYS, partKeyOf(ex)); }
  //   設計91：会員の画面（index.html）とお客様の見え方が、トレーナーの partKeyOf と同じ順（共有の一覧→固定の表→名前の推定）で部位の鍵を決める。master＝Worker が返した {名前: 鍵}
  function exPartKey(ex, master) { var n = String(ex || ''), k = master && Object.prototype.hasOwnProperty.call(master, n) ? master[n] : null; if (k && PART_KEYS.some(function (p) { return p[0] === k; })) return k; if (Object.prototype.hasOwnProperty.call(EX_TABLE_PART, n)) return EX_TABLE_PART[n]; return guessPart(ex); }
  //   重量の表示：0 は「自重」（自重の種目は重量を空のまま✓して 0 で保存する・2026-11-06）
  function isBw(w) { return w !== '' && w != null && Number(w) === 0; }
  function wLabel(w) { return isBw(w) ? '自重' : w + 'kg'; }
  //   印（補助・ドロップ・無理やり）があるセットか（新しい回のセットだけが持つ鍵。古い回は鍵が無い＝今までどおり）
  function setHasMark(x) { return !!x && (x.assist_reps != null || x.forced === true || (Array.isArray(x.drops) && x.drops.length > 0)); }
  //   ---- セットの書き方（2026-11-27 オーナー：前回のカードが崩れる・書き方が種目で不揃い）。★セットを表す所は全部ここを通す
  //     「重さ × 回数」（× の前後に空白）。同じ重さが続く印の無いセットは「100kg × 15・15」、重さが変わったら「・90kg × 10」。
  //     自重は「自重 × 10」。補助は「+補助7」、できない回は「（無理）」、ドロップは「（ドロップ 40kg × 8・20kg × 8）」（→ は使わない）。
  //     印のあるセットは前のセットとまとめない（どのセットの印か分からなくなる）
  //   設計105：回数0＝挙がらなかったセット「100kg × 0（挙がらず）」
  function isFail(x) { return !!x && x.reps !== '' && x.reps != null && Number(x.reps) === 0; }
  function wr(w, r) { return wLabel(w) + ' × ' + r + (r !== '' && r != null && Number(r) === 0 ? '（挙がらず）' : ''); }
  function setOneLine(x) {   // 「50kg × 10+補助5」「80kg × 5（無理）」「60kg × 10（ドロップ 40kg × 8）」
    return setPiecesOne(x).join('');
  }
  function setPiecesOne(x) {
    var out = [wr(x.weight_kg, x.reps) + (x.assist_reps != null ? '+補助' + x.assist_reps : '') + (x.forced === true ? '（無理）' : '')];
    var ds = Array.isArray(x.drops) ? x.drops : [];
    ds.forEach(function (d, i) { out.push((i === 0 ? '（ドロップ ' : '') + wr(d.weight_kg, d.reps) + (d.assist_reps != null ? '+補助' + d.assist_reps : '') + (d.forced === true ? '（無理）' : '') + (i === ds.length - 1 ? '）' : '・')); });
    return out;
  }
  //   同じ重さか：数として読めるものだけ比べる（空・null・数でない値はまとめない＝別の重さを同じに見せない・関門② 軽）
  function wKey(w) { return (w === '' || w == null || !isFinite(Number(w))) ? null : Number(w); }
  /** セットの並び → 折り返してよい切れ目で分けた小片の配列（小片の中では折り返さない＝1セットの途中で割れない）。
   *  区切りの「・」は前の小片の尻に付ける（折り返した行の頭が「・」で始まらない・関門② 中） */
  function setPieces(st) {
    if (!st.length) return ['実施のみ'];   // 数字の無い種目（設計38・新しい回だけ）
    var out = [], prev = null;
    st.forEach(function (x) {
      var plain = !setHasMark(x) && !isFail(x), k = wKey(x.weight_kg);   // 設計105：0回はまとめ書きに混ぜない
      if (out.length) out[out.length - 1] += '・';
      if (plain && prev && prev.plain && k != null && prev.k === k) { out.push(String(x.reps)); return; }
      out = out.concat(plain ? [wr(x.weight_kg, x.reps)] : setPiecesOne(x));
      prev = { plain: plain, k: k };
    });
    return out;
  }
  function setLineOf(st) { return setPieces(st).join(''); }   // 文字の形（写す画面・取り込み・検査）
  /** 画面の形：小片ごとに折り返さない span（.k-setp）。種目名の下の行に置く */
  function setLineEl(st, cls) {
    return el('div', { class: 'k-setline' + (cls ? ' ' + cls : '') }, setPieces(st).map(function (t) { return el('span', { class: 'k-setp', text: t }); }));
  }
  /** 種目1つ：名前は1行で独立（太字）・セットはその下 */
  function exBlock(name, st, cls) {
    return el('div', { class: 'k-exblock' + (cls ? ' ' + cls : '') }, [el('div', { class: 'k-exbname', text: name }), setLineEl(st)]);
  }
  /** 種目ごとのまとめ（自己ベスト＝重量が最大のセット・同じなら回数が多い方） */
  function exerciseStats(sessions, ex) {
    var sets = [], days = {};
    //   ★種目名ごと（全 ord をまとめる）・本セットだけ（ドロップは平らな配列に無い）・無理やりを除く（設計38 I66）・回数0（挙がらず）を除く（設計105 I-Z1）
    (sessions || []).forEach(function (s) { (s.sets || []).forEach(function (st) { if (st.exercise === ex && st.forced !== true && Number(st.reps) >= 1) { sets.push({ d: s.session_date, w: st.weight_kg, r: st.reps, e: st.e1rm }); (days[s.session_date] = days[s.session_date] || []).push(st); } }); });
    if (!sets.length) return null;
    var best = sets.slice().sort(function (a, b) { return b.w - a.w || b.r - a.r || (a.d < b.d ? -1 : a.d > b.d ? 1 : 0); })[0];   // ★同点は早い日＝初めて出した日（会員の画面と同じ・設計62 I66）
    var byDay = Object.keys(days).sort().map(function (d) { var m = null; days[d].forEach(function (st) { if (st.e1rm != null && (m == null || st.e1rm > m)) m = st.e1rm; }); return { d: d, v: m, sets: days[d] }; });
    var withE = byDay.filter(function (x) { return x.v != null; });
    return { best: best, maxE: withE.length ? Math.max.apply(null, withE.map(function (x) { return x.v; })) : null,
      firstE: withE.length ? withE[0].v : null, reps: sets.reduce(function (a, b) { return a + b.r; }, 0), sets: sets.length, days: byDay };
  }

  // ---------------------------------------------------------------- トレーニングの記録（設計33 第1回）
  //   ★守ること（関門①）
  //     ・送る中身は送信の直前に buildPayload で作り直す（設計78：✓ はやめた＝回数のあるセットは全部送る。前回の値を写したセットも、消さなければ送られる）
  //     ・下書きは localStorage（トレーナー×顧客）。編集中と「送ったが応答が分からない（pending）」を分け、pending は中身と送信番号を固定
  //     ・「前回」は入力中の日付より前の、session_id 単位の直近1回
  var TR_DRAFT_PREFIX = 'karte_tr_draft_v1:';
  var TR_DRAFT_TTL = 24 * 3600 * 1000;
  var TR_TOTAL = 60;
  //   2026-12-04d（オーナー決定 案A）：セットの ✎ の「よく使うメモ」の定型ボタンはやめた（入力1行＋補助・無理やり・ドロップ＋の1行だけ）
  //   セットのメモの入力欄の placeholder（I55：健康の言葉は「注意すること」へ、を欄の中に置く）
  var SET_MEMO_PH = 'メモ（痛み・服薬は「注意すること」へ）';
  //   設計83（案B）：健康の帯は外し、欄の中（placeholder）と見出しの ? に置く（I55・セットのメモと同じ型）
  var MEMO_PH_INT = '話した内容・次回の課題（痛み・服薬は「注意すること」へ）';
  var MEMO_PH_MEM = '例：スクワットが前回より深くしゃがめていました（痛み・診断・社内のことは書かない）';
  var MEM_WARN = '痛み・診断・社内のことは書かない';   // 設計83 関門③：お客様へのタブの中だけ常に見える1行
  var NOTE_PH = '話した内容・やったこと（痛み・服薬は「注意すること」へ）';
  var NEXT_PH = '次回やること（痛み・服薬は「注意すること」へ）';
  var IMP_PH = '痛み・診断・服薬は入れない（「注意すること」へ）\n\n9/18\nヒップリフト\n30×10 50×10+5';
  var MEMO_HELP_TEXT = '痛み・診断・服薬は書かず「注意すること」へ。社内メモはお客様には見えません。「お客様へ」は保存するとお客様の画面にそのまま出ます（痛み・診断・社内のことは書かない）。';
  var NOTE_HELP_TEXT = '痛み・診断・服薬は書かず「注意すること」へ。社内メモはお客様には見えません。保存すると「指導の履歴」に戻ります。';
  var DROPS_MAX = 3;
  //   Worker の 400（BAD_REQUEST）の detail（設計38）
  var TR_DETAIL = { SET_VALUE: '重さは0.1kg刻み（0〜500）、回数・補助は1〜100で入れてください', DROPS: 'ドロップは1セット3段までです', DONE_ONLY: '「実施した」とセットの両方は送れません',
    SETS: 'セットの無い種目があります', ITEMS: '種目は1〜20までです', SET_KEY: '画面の版が古い可能性があります。カルテを開き直してください', EXERCISE: '種目名を確かめてください' };   // 1セットのドロップの段（Worker の DROPS_PER_SET と同じ）
  function trKey() { return TR_DRAFT_PREFIX + String((window.state && state.trainerId) || '') + ':' + cur.customerId; }
  function lsGet(k) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  //   ---- 設計58：保存した記録を直す。下書きは今日の下書きと別の鍵（トレーナー×顧客に1つ・24時間）
  //     ★今日の下書き（karte_tr_draft_v1）は直す画面では読まない・書かない・消さない（I87）
  var TR_EDIT_PREFIX = 'karte_tr_edit_v1:';
  var ED_EVT = 'karte-edit-draft';
  function edKey(tid, cid) { return TR_EDIT_PREFIX + String(tid || '') + ':' + String(cid || ''); }
  function edRaw(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  /** 直す下書きを書く・消す（next が null なら消す）のはここだけ。書いた後に同じ document へも通知する（storage は書いた window に届かない・§4-8） */
  function edStore(k, next, src) {
    var oldRaw = edRaw(k), ok = true;
    if (next == null) lsDel(k); else ok = lsSet(k, next);
    if (!ok) return false;
    try { document.dispatchEvent(new CustomEvent(ED_EVT, { detail: { key: k, oldValue: oldRaw, newValue: edRaw(k), sourceFormId: src || '' } })); } catch (e) {}
    return true;
  }
  //   いま開いている直す画面の後始末（購読を外す）。navPush・close から必ず呼ぶ
  function edDisposeCur() { var f = cur.edDispose; cur.edDispose = null; if (typeof f === 'function') { try { f(); } catch (e) {} } }
  /** その回が新しい鍵を「値として」使っているか（k_training は新しい形の回の全セットに assist_reps:null・forced:false・drops:[] を返す＝鍵の有無では決めない） */
  function sessUsesExt(x) {
    if (!x) return false;
    if (Array.isArray(x.exercises) && x.exercises.some(function (e) { return e && e.doneOnly === true; })) return true;
    return (x.sets || []).some(function (st) { return st.assist_reps != null || st.forced === true || (Array.isArray(st.drops) && st.drops.length > 0); });
  }
  /** k_training の1回 → 直す下書きの items（§4-4）。記録済みのセットをそのまま（設計78：✓ はやめた）。印の無い鍵は作らない */
  function sessToItems(x) {
    //   設計103：Worker が返す「いまお客様に出ている文」の位置（"ord:set_no"）。無い（古い Worker）なら印を付けない
    var shown = Array.isArray(x.noteAt) ? x.noteAt.map(String) : null;
    function nqOf(ord, setNo) { return shown != null && shown.indexOf(String(ord) + ':' + String(setNo)) < 0; }
    function setOf(st, isDrop) {
      var o = { w: isBw(st.weight_kg) ? '' : st.weight_kg, r: String(st.reps) };
      if (!isDrop) { if (st.note) { o.note = String(st.note); if (nqOf(st.ord, st.set_no)) o.nq = 1; } }
      if (st.assist_reps != null) o.assist = st.assist_reps;
      if (st.forced === true) o.forced = true;
      if (!isDrop && Array.isArray(st.drops) && st.drops.length) o.drops = st.drops.map(function (d) { return setOf(d, true); });
      return o;
    }
    return exOrder(x).groups.map(function (g) {
      var it = { exercise: String(g.exercise), sets: g.sets.map(function (st) { return setOf(st, false); }) };
      if (g.doneOnly === true && !g.sets.length) it.doneOnly = true;
      if (g.note) { it.note = String(g.note); if (nqOf(g.ord, 0)) it.nq = 1; }   // 設計67・設計103・設計104（全部の種目）
      return it;
    });
  }
  /** 「変更はありません」を見分けるための、送る中身の形（日付＋buildPayload） */
  function edBase(date, items) { return JSON.stringify({ d: String(date || ''), items: buildPayload(items) }); }
  //   期限切れの下書きを実際に消す（開くたび）
  function purgeTrDrafts() {
    try {
      var dead = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && (k.indexOf(TR_DRAFT_PREFIX) === 0 || k.indexOf(TR_EDIT_PREFIX) === 0)) { var v = lsGet(k); if (!v || Date.now() - Number(v.at || 0) > TR_DRAFT_TTL) dead.push(k); }
      }
      dead.forEach(function (k) { if (k.indexOf(TR_EDIT_PREFIX) === 0) edStore(k, null, 'purge'); else { lsDel(k); delete fudaMem[k]; } });   // 設計104：期限切れの下書きのメモリの札も   // 直す下書きは通知つき（開いている画面が気づく）
    } catch (e) {}
    purgeAiReviews();   // 設計51
  }
  function dayDiff(a, b) {   // 日本の暦日の差（YYYY-MM-DD どうし）
    var pa = String(a).split('-').map(Number), pb = String(b).split('-').map(Number);
    return Math.round((Date.UTC(pa[0], pa[1] - 1, pa[2]) - Date.UTC(pb[0], pb[1] - 1, pb[2])) / 86400000);
  }
  function byNewest(a, b) { return a.session_date !== b.session_date ? (a.session_date < b.session_date ? 1 : -1) : (Number(b.created_at || 0) - Number(a.created_at || 0)); }
  /**
   * 設計62 段1（改訂6）：k_training の初回の応答から、境界・ページの状態・全期間の集計を持つ（cur に1つだけ）
   *   boundary：Worker が決めた境界（今月を含む3か月の最初の日）。★端末の時計では決めない。無ければ古い Worker＝今までどおり1つの一覧
   *   trMore／trCursor：R の系列（直近3か月）の続き。true／false／null（古い Worker で分からない）
   *   trOlder：境界より前に回があるか（true／false／null）。trO：3か月より前の読み込みの状態
   */
  function trPageState(r, sessions) {
    cur.trBoundary = typeof r.boundary === 'string' && /^\d{4}-\d{2}-01$/.test(r.boundary) ? r.boundary : null;
    cur.trMore = r.more === true ? true : (r.more === false ? false : null);
    cur.trCursor = typeof r.nextCursor === 'string' ? r.nextCursor : null;
    cur.trOlder = r.older === true ? true : (r.older === false ? false : null);
    cur.trO = { loaded: false, more: null, cursor: null, open: false, busy: false, err: '' };
    cur.trAll = null; cur.trAllState = 'idle';   // 全期間の集計は別の窓口 k_trainingAll（一覧を描いた後に読む・関門② 中2）
    trRecalcTail(sessions);
  }
  /** k_trainingAll の応答を持つ。読めない・古い Worker（窓口が無い）は null＝画面は「直近◯回の中」 */
  function trSetAll(x) {
    var a = x && x.success && x.agg && typeof x.agg === 'object' ? x.agg : null;
    cur.trAll = a ? { agg: a, bestAll: Array.isArray(x.bestAll) ? x.bestAll : null, seriesAll: Array.isArray(x.seriesAll) ? x.seriesAll : null,
                      seriesFrom: typeof x.seriesFrom === 'string' ? x.seriesFrom : null,
                      monthsAll: Array.isArray(x.monthsAll) ? x.monthsAll : null,
                      doneAll: Array.isArray(x.doneAll) ? x.doneAll : null } : null;   // 設計90：数字の無い種目の日（null＝読めない・古い Worker＝読んだ回で補う）   // 設計62 段2：月ごとの1行（null＝読めない・古い Worker）
    cur.trAllState = a ? 'done' : 'failed';
  }
  function trOldest(sessions) { var m = null; (sessions || []).forEach(function (s) { if (s && s.session_date && (m == null || s.session_date < m)) m = s.session_date; }); return m; }
  /** つながって読んだ回の最も古い日：R を読み切っていなければ直近3か月の中だけ（3か月より前の回との間に穴がある） */
  function trRecalcTail(sessions) {
    var b = cur.trBoundary;
    var recent = b && cur.trMore !== false ? (sessions || []).filter(function (s) { return s.session_date >= b; }) : sessions;
    cur.trTail = trOldest(recent);
  }
  /** 全期間の集計が使えるか（ok か truncated で、値が配列）。unavailable・null・古い Worker は使わない＝読んだ回の中に戻す */
  function trAllOk(k) {
    var A = cur.trAll; if (!A || !A.agg) return false;
    var st = A.agg[k], v = k === 'best' ? A.bestAll : A.seriesAll;
    return (st === 'ok' || st === 'truncated') && Array.isArray(v);
  }
  /** 日付 D の「前回」に、D より前を読み足す必要があるか（全部読んだと分かっていれば要らない） */
  function trNeedBefore(date) {
    var rDone = cur.trMore === false;
    var oDone = cur.trOlder === false || !!(cur.trO && cur.trO.loaded && cur.trO.more === false);
    if (rDone && oDone) return false;
    return !cur.trTail || date <= cur.trTail;
  }
  /** 入力中の日付より前の直近1回（session_id 単位） */
  function prevSession(sessions, date) { var l = (sessions || []).filter(function (s) { return s.session_date < date; }).sort(byNewest); return l[0] || null; }
  /** その種目の、入力中の日付より前の直近1回のセット */
  //   新しい回（設計38）は exercises（ord の並び・数字の無い種目を含む）を持つ。古い回は持たない
  function isNewSess(s) { return !!s && Array.isArray(s.exercises) && s.exercises.length > 0; }
  function sessHasEx(s, ex) { return (s.sets || []).some(function (x) { return x.exercise === ex; }) || (isNewSess(s) && s.exercises.some(function (x) { return x && x.exercise === ex; })); }
  function prevOfExercise(sessions, ex, date) {
    var l = (sessions || []).filter(function (s) { return s.session_date < date && sessHasEx(s, ex); }).sort(byNewest);
    if (!l.length) return null;
    var out = { s: l[0], sets: (l[0].sets || []).filter(function (x) { return x.exercise === ex; }).sort(function (a, b) { return a.set_no - b.set_no; }) };
    //   ★新しい回：同じ名前の ord が2つ以上あれば ord ごとに並べる（混ぜない・設計38 §6-1）
    if (isNewSess(l[0])) out.groups = exOrder(l[0]).groups.filter(function (g) { return g.exercise === ex; });
    return out;
  }
  /** 部位ごとの前回からの暦日（入力中の日付まで）。同じ日の記録は「今日実施済み」 */
  function partsSince(sessions, date) {
    var last = {};
    function seen(s, name) { var p = partOf(name); if (!last[p] || s.session_date > last[p]) last[p] = s.session_date; }
    (sessions || []).forEach(function (s) {
      if (s.session_date > date) return;
      (s.sets || []).forEach(function (x) { seen(s, x.exercise); });
      if (isNewSess(s)) s.exercises.forEach(function (x) { if (x && x.exercise) seen(s, x.exercise); });   // 数字の無い種目も数える（設計38）
    });
    return Object.keys(last).map(function (p) { var d = dayDiff(date, last[p]); return { part: p, days: d, text: d === 0 ? p + ' 今日実施済み' : p + ' ' + d + '日ぶり' }; })
      .sort(function (a, b) { return b.days - a.days; });
  }
  /** 送る中身（設計78・2026-12-03 オーナー回答 Q2「✓ をやめる。種目が書いてあれば保存する」）
   *    ・種目名のある種目は保存する。回数のあるセットは全部送る（重さが空＝自重 0・今どおり）
   *    ・どのセットにも回数が無い種目（セット0個も含む）は数字の無い種目（実施）として送る。セットのメモと種目のメモは「・」でつないで種目のメモに（同じ文は1回・200字まで）
   *    ・回数のある種目の中の回数が空のセットは送らない（表が回数 1〜100 必須＝表せない）＝「記録しない」に数える（uncheckedCount）
   *    ・受付が版 33 でない（extOk 偽）なら数字の無い種目は送れない＝送らずに数える */
  //   ★設計38：印の無い鍵は送らない（Worker は「値ではなく鍵があるか」で新しい形かを決める・null や空配列も新しい鍵の扱い）。
  //     送る鍵は既知のものだけ（item: exercise/sets/doneOnly/note、set: weight/reps/note/assist/forced/drops、drop: weight/reps/assist/forced）
  function assistOf(v) { var t = String(v == null ? '' : v).trim(); if (!/^\d+$/.test(t)) return null; var n = Number(t); return n >= 1 && n <= 100 ? n : null; }
  function hasR(s) { return !!s && s.r !== '' && s.r != null; }
  function anyR(it) { return (it.sets || []).some(hasR); }
  function hasW(s) { return !!s && s.w !== '' && s.w != null; }
  function hasNote(s) { return !!s && String(s.note || '').trim() !== ''; }
  function hasMarks(s) { return !!s && (String(s.assist == null ? '' : s.assist).trim() !== '' || s.forced === true || (Array.isArray(s.drops) && s.drops.length > 0)); }
  function setHasInput(s) { return hasW(s) || hasR(s) || hasNote(s) || hasMarks(s); }
  /** 数字の無い種目にするときの種目のメモ：種目のメモ＋各セットのメモ（同じ文は1回）。{ text（200字を超えたら空）, raw（何か書いてあったか）} */
  function doneOnlyNote(it) {
    var parts = [];
    [it.note].concat((it.sets || []).map(function (s) { return s.note; })).forEach(function (v) { var t = String(v || '').trim(); if (t && parts.indexOf(t) < 0) parts.push(t); });
    var t = parts.join('・');
    return { text: t.length <= 200 ? t : '', raw: parts.length > 0 };
  }
  function buildPayload(items) {
    var out = [];
    items.forEach(function (it) {
      var ex = String(it.exercise || '').trim();
      if (!ex) return;
      var o = { exercise: ex, sets: (it.sets || []).filter(hasR)
        .map(function (s) {
          var o = { weight: (s.w === '' || s.w == null) ? 0 : Number(s.w), reps: Number(s.r) }; var n = String(s.note || '').trim(); if (n) o.note = n.slice(0, 200);
          if (n && noteOkOn()) o.noteOk = !s.nq;   // 設計103：未確認の文は偽（Worker は時刻を作らない＝お客様に出ない）
          var a = assistOf(s.assist); if (a != null) o.assist = a;
          if (s.forced === true) o.forced = true;
          //   ドロップは本セットが送られるときだけ・回数のある段だけ（重量の空は0＝I61）
          var ds = (Array.isArray(s.drops) ? s.drops : []).filter(hasR).map(function (d) {
            var x = { weight: (d.w === '' || d.w == null) ? 0 : Number(d.w), reps: Number(d.r) };
            var da = assistOf(d.assist); if (da != null) x.assist = da;
            if (d.forced === true) x.forced = true;
            return x;
          });
          if (ds.length) o.drops = ds;
          return o;
        }) };
      //   設計104：数字のある種目の種目のメモ（Worker が受けるときだけ・未確認なら noteOk 偽）
      if (o.sets.length && exNoteAllOk()) { var xn = String(it.note || '').trim(); if (xn) { o.note = xn.slice(0, 200); if (noteOkOn()) o.noteOk = !it.nq; } }
      if (!o.sets.length) {
        if (!extOk()) return;   // 数字の無い種目は受付の版 33 だけ（送らずに「記録しない」に数える）
        o.doneOnly = true;
        var en = doneOnlyNote(it).text; if (en && exNoteOk()) { o.note = en; if (noteOkOn()) o.noteOk = !(it.nq || (it.sets || []).some(function (s) { return s.nq && String(s.note || '').trim(); })); }   // 設計103：つないだ文のどれか1つでも未確認なら偽   // 設計67：数字の無い種目のメモ（Worker が受けるときだけ）
      }
      out.push(o);
    });
    return out;
  }
  //   記録しない入力（設計78）：送られない入力を1件ずつ数える（黙って落とさない）
  //     ・回数のある種目の中の、回数が空で何か入っているセット／送るセットの下の回数が空のドロップの段
  //     ・数字の無い種目にする種目で、打った重さ・印のあるセット（数字は残らない）・メモが送れない（200字超・exNote 偽）
  //     ・受付が版 33 でない端末の、回数の無い種目（種目ごと送れない）
  function uncheckedCount(items) {
    var n = 0;
    items.forEach(function (it) {
      if (!String(it.exercise || '').trim()) return;
      var sets = it.sets || [];
      if (anyR(it)) {
        if (String(it.note || '').trim() && !exNoteAllOk()) n++;   // 設計104：Worker が受けないときだけ（受けるなら送る）
        sets.forEach(function (s) {
          if (!hasR(s)) { if (setHasInput(s)) n++; return; }
          if (Array.isArray(s.drops)) s.drops.forEach(function (d) { if (!hasR(d)) n++; });
        });
        return;
      }
      if (!extOk()) { var k = sets.filter(setHasInput).length + (String(it.note || '').trim() ? 1 : 0); n += Math.max(1, k); return; }
      sets.forEach(function (s) { if (hasW(s) || hasMarks(s)) n++; });
      var dn = doneOnlyNote(it);
      if (dn.raw && (!dn.text || !exNoteOk())) n++;
    });
    return n;
  }
  //   合計はドロップの段も1つと数える（設計38 §3-2）。ドロップの無い下書きは今までと同じ数
  /** 設計105：回数0（挙がらず）のセットを送れないときの理由（送れるなら ''）。buildPayload の結果（送る中身）で見る＝送らないセットは問わない */
  function zeroIssue(payload) {
    var z = false, bad = false;
    (payload || []).forEach(function (it) { (it.sets || []).forEach(function (st) { if (st.reps === 0) { z = true; if (st.forced === true || (st.drops && st.drops.length)) bad = true; } }); });
    if (!z) return '';
    if (!zeroOk()) return '回数0（挙がらず）のセットは、いまは保存できません。入力は残っています（回数を直すか、カルテを開き直してください）。';
    if (bad) return '回数0（挙がらず）のセットには、無理やり・ドロップを付けられません。';
    return '';
  }
  function totalSets(items) { var n = 0; items.forEach(function (it) { (it.sets || []).forEach(function (s) { n += 1 + (Array.isArray(s.drops) ? s.drops.length : 0); }); }); return n; }

  // ---------------------------------------------------------------- メモの読み取り（設計38 §4・純粋関数）［memo-parse ここから］
  //   ★倒れる向き：読み取れないもの・意味が決まっていない書き方・autoKnown と完全一致しない名前・括弧書きは、
  //     推測で数値や種目やメモにせず pending（決定待ち）に入れる。黙って捨てない・黙って構造にしない（I64・I71）
  //   ★DOM・保存領域・通信・console に触れない。原文は呼び出し側のメモリにだけ置く（I63）
  //   autoKnown＝固定の EXERCISES ∪ 共有の種目（自動で種目にしてよい名前）。suggestKnown＝この方の最近の種目（「もしかして」の候補にだけ使う）
  var MEMO_LIMITS = { setsPerOrd: 10, drops: 3, items: 20, total: 60 };
  //   社内メモの字数（設計63・2026-11-26 に 2,000→4,000）。Worker の KARTE_LIMITS.NOTE_CHARS と同じ値（karte-memo-limit.test.js）。
  //   ★社内メモを入れる・判定する所は全部これを見る（reviewBuild の memoMax・取り込みのその日のメモ・社内メモの欄の maxlength）
  var NOTE_MAX = 4000;
  //   Worker の本文の上限（KARTE_LIMITS.BODY_BYTES）と、送る前に見積もるときに取っておく分（ID トークン・鍵）
  var BODY_BYTES = 16 * 1024, BODY_RESERVE = 2048;
  //   設計64：同じ文を2回書かない（消さない・削らない）。同じとみなすのは NFKC・空白の詰め・前後の空白の違いだけ（意味の近さでは判定しない＝消し過ぎない）
  function sameKey(s) { var t = String(s == null ? '' : s); try { t = t.normalize('NFKC'); } catch (e) {} return t.replace(/\s+/g, ' ').trim(); }
  /** いまの文（cur）の末尾に adds の行を足す。cur にある行・adds の中で前に出た行と同じ行は足さない。cur の行は変えない（足す行が無ければ cur のまま。足すときは今までどおり cur の末尾の空白・空行だけ詰めてから改行でつなぐ） */
  function memoMerge(cur, adds) {
    var base = String(cur || ''), seen = Object.create(null), out = [], skipped = 0;   // ★{} だと constructor・toString 等が最初から在ることになる（関門② 中1）
    base.split(/\r\n|\r|\n/).forEach(function (l) { var k = sameKey(l); if (k) seen[k] = 1; });
    (adds || []).forEach(function (x) {
      String(x == null ? '' : x).split(/\r\n|\r|\n/).forEach(function (l) {
        var k = sameKey(l); if (!k) return;
        if (seen[k]) { skipped++; return; }
        seen[k] = 1; out.push(l);
      });
    });
    var text = out.length ? (base.trim() ? base.replace(/\s+$/, '') + '\n' : '') + out.join('\n') : base;
    return { text: text, added: out, skipped: skipped };
  }
  /** UTF-8 のバイト数（TextEncoder の無い所でも同じ数え方） */
  function utf8Len(s) {
    s = String(s); var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1; else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  var FORCED_WORDS = ['できない', 'できず', '出来ない', 'できなかった', '無理やり', 'むりやり'];   // ★E：いまはこの6語だけ
  //   seg ::= WEIGHT WS* MUL WS* REPS（NFKC の後）。値の範囲は memoW・memoInt で見る（正規表現では丸めない）
  var MEMO_SEG = /(\d+(?:\.\d+)?)(?:\s*kg)?\s*(?:×|x|\*|✕|✖|かける)\s*(\d+)(?:\s*回)?/iy;
  var MEMO_ASSIST = /(\d+)(?:\s*回)?/y;
  //   設計40 G6：重さを書かない回数（×20）＝自重。セットの先頭だけ（ドロップの段には使わない）
  var MEMO_SEG0 = /(?:×|x|\*|✕|✖)\s*(\d+)(?:\s*回)?/iy;
  //   設計40 G5：重さのあるセットの直後がかな・漢字なら区切り。ただし単位・構造の語で始まるならセット全体を読まない（50×10キロ・60×5秒・50×10セット＝I64）
  var MEMO_JA = /[ぁ-ゖァ-ヺー一-鿿々]/;
  var MEMO_UNIT = /^(?:キロ|kg|秒|分|セット|set|回|目|レップ|rep|本|周|m|メートル|往復|段|枚|ずつ|種類|か所|箇所|ヶ所|sec|min)/i;
  //   設計40 §5・G9b：提案（propose）を付けない文＝健康の言葉（I55）・名前らしい印。自動で捨てもしない（1件ずつ選ぶ）
  var MEMO_HEALTH = /痛|痺|しびれ|怪我|ケガ|けが|診断|薬|手術|違和感|腫|骨折|捻|ヘルニア|病院|通院|体調|血圧|めまい|熱|妊娠|アレルギー|生理|持病|リハビリ|吐き気|頭痛|不調|医師|医者|治療|炎症|つった|つる/;
  var MEMO_PII_WEAK = /様|さん|氏|くん|君|ちゃん|回目|初回|体験/;
  //   設計40 G9：行頭の漢字・カタカナ1〜6字＋敬称＝お客様の名前らしい行（提案「捨てる」・計画では名前の部分を〇〇にする）
  var MEMO_PII_STRONG = /^([一-鿿々〆ヵヶァ-ヺー]{1,6})(様|さん|氏|くん|君|ちゃん)/;
  var MEMO_NOTE_END = /(た|る|い|く|あり|なし|〇|○|感覚|意識)$/;
  function memoQuiet(t) { t = String(t || ''); return MEMO_HEALTH.test(t) || MEMO_PII_WEAK.test(t); }
  //   設計41：オーナーに聞いて決めた読み方（R2・R5・R7・R8・R10）。★読めても items には入れない＝下見つきの決定待ち（propose 'addset'）にして、
  //     計画の一覧で原文と行き先を見てから入れる（改訂2 A）。範囲を外れたら null＝今までどおり（1件ずつ）
  var MEMO_R2 = /^([ぁ-ゖァ-ヺー一-鿿々]{1,4}?(?:チューブ|バンド))\s*[×x✕✖*]\s*(\d+)(?:\s*回)?(?:\s*\+\s*(\d+)(?:\s*回)?)?/i;
  var MEMO_R5 = /^[×x✕✖*]\s*(\d+)(?:\s*回)?(?:\s*\+\s*(\d+)(?:\s*回)?)?\s*自重/i;
  var MEMO_R7 = /^[×x✕✖*]\s*(\d+)\s*ずつ\s*(\d+)\s*種類/i;
  var MEMO_R8 = /^(\d+(?:\.\d)?)\s*\+\s*(\d+(?:\.\d)?)\s*[×x✕✖*]\s*(\d+)(?:\s*回)?(?:\s*\+\s*(\d+)(?:\s*回)?)?/i;
  var MEMO_R10 = /^(?:(\d+(?:\.\d)?)\s*(?:kg|キロ)|(自重))\s*(?:で|を|、|,)?\s*(\d+)\s*(?:回|レップ|rep)(?:\s*を?\s*(\d+)\s*セット)?/i;
  //   R10 の後ろに許す言い方（これ以外が続けば読まない＝相談・疑問・名前などを数値にしない・R11）
  var MEMO_R6 = /^\d+(?:\.\d)?\s*(?:kg|キロ)?\s*[×x✕✖*]\s*$/i;   // R6：回数の無いセット（60×）
  var MEMO_R10_END =/^(?:\s|いきます|行きます|やります|やりました|やった|でした|です|ね|よ|。|、|!)*$/;
  var memoSeqN = 0;   // 設計41 F：読んだ順の通し番号（parseMemo の呼び出しごとに 0 から）
  function memoTag(st) { if (st && st.sq == null) st.sq = ++memoSeqN; return st; }
  function memoRuleSet(w, r, a, note) {
    var o = { w: w, r: String(r), assist: a == null ? null : a, forced: false, drops: [] };
    if (note) o.note = note;
    return memoTag(o);
  }
  /** 正規化した文字の先頭から、設計41 の形を1つ読む。{ rule, sets, end, spoken }。読めなければ null */
  function memoRuleCore(s) {
    var m, r, a, w;
    if ((m = MEMO_R2.exec(s))) {
      r = memoInt(m[2]); a = m[3] != null ? memoInt(m[3]) : null;
      if (r == null || (m[3] != null && a == null)) return null;
      return { rule: 'R2', sets: [memoRuleSet('', r, a, m[1])], end: m[0].length };
    }
    if ((m = MEMO_R5.exec(s))) {
      r = memoInt(m[1]); a = m[2] != null ? memoInt(m[2]) : null;
      if (r == null || (m[2] != null && a == null)) return null;
      return { rule: 'R5', sets: [memoRuleSet('', r, a, '自重')], end: m[0].length };
    }
    if ((m = MEMO_R7.exec(s))) {
      r = memoInt(m[1]); var k = Number(m[2]);
      if (r == null || !(/^\d+$/.test(m[2]) && k >= 2 && k <= 10)) return null;
      var out7 = [];
      for (var i7 = 0; i7 < k; i7++) out7.push(memoRuleSet('', r, null, i7 === 0 ? k + '種類' : null));
      return { rule: 'R7', sets: out7, end: m[0].length };
    }
    if ((m = MEMO_R8.exec(s))) {
      var wa = memoW(m[1]), wb = memoW(m[2]);
      r = memoInt(m[3]); a = m[4] != null ? memoInt(m[4]) : null;
      if (wa == null || wb == null || wa === '' || Number(m[1]) !== Number(m[2]) || r == null || (m[4] != null && a == null)) return null;   // ★左右が違えば一部も読まない
      return { rule: 'R8', sets: [memoRuleSet(wa, r, a, '片手' + wa + 'kgずつ')], end: m[0].length };
    }
    if ((m = MEMO_R10.exec(s))) {
      w = m[2] ? '' : memoW(m[1]); r = memoInt(m[3]);
      if (w == null || r == null) return null;
      var n10 = 1;
      if (m[4] != null) { n10 = Number(m[4]); if (!(n10 >= 2 && n10 <= 10)) return null; }
      var out10 = [];
      for (var i10 = 0; i10 < n10; i10++) out10.push(memoRuleSet(w, r, null, null));
      return { rule: 'R10', sets: out10, end: m[0].length, spoken: true };
    }
    return null;
  }
  //   date ::= ( YEAR SEP_D )? MONTH SEP_D DAY 日? ( "(" WEEKDAY ")" )?   SEP_D＝/ . 月
  //   設計40 G1：日付の後ろの時刻（00〜23:00〜59）と「〜」は捨てる（保存しない）。例：11/3(火)12:30〜
  var MEMO_DATE = /^\s*(?:(\d{4})[\/.月])?(\d{1,2})[\/.月](\d{1,2})日?\s*(?:\([月火水木金土日]\))?\s*(?:(?:[01]?\d|2[0-3]):[0-5]\d\s*[~〜\-]?)?\s*$/;
  //   ★「.」区切りは年があるときだけ日付（2026.9.18）。年の無い「12.5」は重さを書いた行かもしれない＝日付にしない（関門② Codex 高）
  var MEMO_DATE_NOYEAR_DOT = /^\s*\d{1,2}\./;
  /** 1行に NFKC をかける。map[i]＝正規化後の i 文字目が元の何文字目から来たか（読めなかった部分を元の文字で返すため） */
  function memoNorm(orig) {
    var s = '', map = [], i = 0, n = orig.length;
    while (i < n) {
      var j = i + (orig.codePointAt(i) > 0xffff ? 2 : 1);
      //   半角の濁点・結合文字は前の文字とまとめて NFKC をかける（1文字ずつだと合成されない）
      while (j < n && /[ﾞﾟ゙゚̀-ͯ]/.test(orig.charAt(j))) j++;
      var t = orig.slice(i, j).normalize('NFKC');
      for (var k = 0; k < t.length; k++) map.push(i);
      s += t; i = j;
    }
    map.push(n);
    return { s: s, map: map, orig: orig };
  }
  function memoSlice(nm, a, b) { return nm.orig.slice(nm.map[a], nm.map[b == null ? nm.s.length : b]).trim(); }
  function memoName(x) { return String(x == null ? '' : x).replace(/\s+/g, ' ').trim(); }   // 種目名は元の文字のまま（空白だけそろえる）
  function memoWs(s, p) { while (p < s.length && /\s/.test(s.charAt(p))) p++; return p; }
  /** 重さ：0〜500・小数は1桁まで（0.1 刻み）。2桁以上は丸めずに読めない＝null。0 は自重として ''（I61） */
  function memoW(str) {
    if (!/^\d+(\.\d)?$/.test(str)) return null;
    var v = Number(str);
    if (!(v >= 0 && v <= 500)) return null;
    return v === 0 ? '' : String(v);
  }
  function memoInt(str) { if (!/^\d+$/.test(str)) return null; var v = Number(str); return v >= 1 && v <= 100 ? v : null; }
  //   設計105 M16：重さ×回数の回数だけは 0（挙がらなかったセット）も読む。補助・R 規則・N6 は今どおり 1〜100
  function memoReps(str) { if (!/^\d+$/.test(str)) return null; var v = Number(str); return v >= 0 && v <= 100 ? v : null; }
  function memoSeg(s, p) {
    MEMO_SEG.lastIndex = p;
    var m = MEMO_SEG.exec(s);
    if (!m) return null;
    var w = memoW(m[1]), r = memoReps(m[2]);
    if (w == null || r == null) return null;
    return { v: { w: w, r: String(r), assist: null, forced: false }, end: p + m[0].length };
  }
  function memoSeg0(s, p) {
    MEMO_SEG0.lastIndex = p;
    var m = MEMO_SEG0.exec(s);
    if (!m) return null;
    var r = memoReps(m[1]);
    if (r == null) return null;
    return { v: { w: '', r: String(r), assist: null, forced: false }, end: p + m[0].length };
  }
  //   設計102：トレーナーのメモの読み方の語彙表（全トレーナー共通）。★正本は worker/src/lib/memo-rules.js の MEMO_VOCAB。ここはその写し（memo-rules.test.js が値で突き合わせる）
  var MEMO_VOCAB = {
    added: '加重',                                   // M4：+20×10 のメモ
    half: 'ハーフレンジ',                             // M10：（やり方）+N の後半
    method: { '手で荷重': '徒手負荷' },               // M10：括弧のやり方の言い換え
    gear: '(?:[赤青黄緑黒白紫橙桃]{1,3}チューブ|チューブ|マグ(?:中|広|狭|ナロー|ワイド)?|[Vv]グリップ|スミス\\s*\\d+(?:\\.\\d+)?\\s*(?:°C?|度)|壁付[きけ]|グリップあり)',   // M9・N8：種目名の後ろに付いた器具・やり方
    rest: '^(\\d+)\\s*(?:s|秒|sec)$',               // M7：セットの後ろの休憩（30s）
    section: '▽',                                    // M13：ここから下はトレーニング以外＝社内メモ
    label: { '要望': 'memo', '情報': 'caution' },     // N3・N4：行頭の「要望:」「情報:」
    abbr: { 'ブルガリ': 'ブルガリアンスクワット' },   // N9：メモの略し方（共有の種目一覧の別名にも同じものを置く・ベント・ローイングは決めない）
    hand: { '1': '片手', '2': '両手' },               // N7：1個＝片手・2個＝両手
    repsIfOne: 10,                                   // N6：種目名の直後に数字1つ＝重さ(kg)・回数は10回の1セット
    conditioning: 'コンディショニング',               // N10：筋肉の名前だけの行の種目名
    muscle: '(?:[一-鿿々]{1,6}筋|ハムストリングス?|ローテーターカフ|インナーマッスル)',   // N10：筋肉の名前（腹筋・背筋は除く＝種目のことがある）
    cond: '(?:モビリティ|ほぐし|ストレッチ|アップ|コンディショニング)'   // M15（設計104 改訂1）：数字の無い行にこの言葉＝種目「コンディショニング」・元の言葉は種目のメモ
  };
  var MEMO_REPEAT = /(\d+)\s*(?:セット|set)(?![目め])/iy;   // ★「3セット目」は数えない（関門② 重大）
  var MEMO_WASSIST = /^[^\d。．.!?！？、,：:()（）\s]{0,8}?補助\s*(\d+)\s*回/;   // ★文の区切り・空白をまたいだ「補助N回」は取らない（関門② 重大）
  var MEMO_GEAR_END = new RegExp('^(.{2,}?)\\s*(' + MEMO_VOCAB.gear + ')$');
  var MEMO_REST = new RegExp(MEMO_VOCAB.rest, 'i');
  function memoMethod(t) { return Object.prototype.hasOwnProperty.call(MEMO_VOCAB.method, t) ? MEMO_VOCAB.method[t] : t; }
  /** 設計102 M10：括弧の直後の「+N」（N は 1〜100・後ろに×が続かない）。{ r, end } か null */
  function memoHalf(s, at) {
    var q = memoWs(s, at);
    if (s.charAt(q) !== '+') return null;
    q = memoWs(s, q + 1);
    if (memoSeg(s, q)) return null;
    MEMO_ASSIST.lastIndex = q;
    var m = MEMO_ASSIST.exec(s);
    if (!m) return null;
    var r = memoInt(m[1]);
    var e = q + m[0].length;
    if (r == null || /^\s*[×x*✕✖]/i.test(s.slice(e))) return null;
    return { r: r, end: e };
  }
  function memoCopySet(st) {
    var o = { w: st.w, r: st.r, assist: st.assist, forced: st.forced, drops: (st.drops || []).map(function (d) { return { w: d.w, r: d.r, assist: d.assist, forced: d.forced }; }) };
    if (st.note) o.note = st.note;
    if (st.ph) o.ph = st.ph;
    return o;
  }
  /** 設計102 M9：種目名の後ろに付いた器具・やり方（ラットプルマグ中・クラムシェル赤チューブ）を名前から分ける。{ name, gear } か null */
  function memoGearSplit(name) {
    var m = MEMO_GEAR_END.exec(String(name || '').normalize('NFKC'));
    if (!m || /\d$/.test(m[1])) return null;
    return { name: m[1].trim(), gear: memoGearText(m[2]) };
  }
  /** 器具・やり方の文の言い換え（スミス30℃→スミス30°） */
  function memoGearText(t) { return String(t || '').normalize('NFKC').replace(/(\d)\s*°C/g, '$1°').replace(/(\d)\s*度/g, '$1°').trim(); }
  //   設計102 第2弾 N1・N2：日付の見出しの後ろ（12/7(月)2回目・11/30(月)8:00〜・12/5(土)19:30〜 文）。★曜日の括弧があって後ろに何か続くときだけ。
  //     { dm（MEMO_DATE と同じ添字）, parts: [時刻・何回目], text: 後ろの文 }。後ろが数字で始まる・数値の行なら null（日付の見出しと読まない＝今どおり）
  var MEMO_HEAD = /^\s*(?:(\d{4})[\/.月])?(\d{1,2})[\/.月](\d{1,2})日?\s*\(([月火水木金土日])\)\s*(\S.*)$/;
  function memoHead(s) {
    var m = MEMO_HEAD.exec(s);
    if (!m || (!m[1] && MEMO_DATE_NOYEAR_DOT.test(s))) return null;
    var rest = m[5], parts = [], t;
    for (var g = 0; g < 2; g++) {
      if ((t = /^((?:[01]?\d|2[0-3]):[0-5]\d)\s*[~〜\-]?\s*/.exec(rest))) { parts.push(t[0].trim()); rest = rest.slice(t[0].length); continue; }
      if ((t = /^(\d{1,2})\s*回目\s*/.exec(rest))) { parts.push(t[1] + '回目'); rest = rest.slice(t[0].length); continue; }
      break;
    }
    rest = rest.trim();
    if (rest && (/^\d/.test(rest) || memoSetish(rest))) return null;
    return { dm: [m[0], m[1], m[2], m[3]], parts: parts, text: rest };
  }
  function memoIsDate(s) { return MEMO_DATE.test(s) || !!memoHead(s); }
  //   N5：「〇〇様」だけの1行＝お客様の氏名。どこにも入れない（決定待ち・社内メモ・止めた後の文・▽ の下にも残さない）
  var MEMO_NAME_ONLY = /^[一-鿿々〆ヵヶァ-ヺーぁ-ゖ]{1,8}(?:\s+[一-鿿々〆ヵヶァ-ヺーぁ-ゖ]{1,8})?\s*(?:様|さま)\s*[。.、,!！]?$/;   // 関門②：さま・句点つきも
  function memoDropNames(text) { return String(text == null ? '' : text).split(/\r\n|\r|\n/).filter(function (l) { return !memoNameOnly(l); }).join('\n'); }   // N5：AI へ送る前にも外す
  //   ★お・ご で始まるあいさつ（おつかれさま 等）は名前にしない。「さま」はひらがなを含む語（おつかれさま 等）を名前にしない（関門② 再確認）
  function memoNameOnly(t) {
    var x = String(t == null ? '' : t).normalize('NFKC').trim();
    if (!MEMO_NAME_ONLY.test(x) || /^[おご]/.test(x)) return false;
    return !/さま\s*[。.、,!！]?$/.test(x) || !/[ぁ-ゖ]/.test(x.replace(/さま\s*[。.、,!！]?$/, ''));
  }
  var MEMO_MUSCLE = new RegExp('^' + MEMO_VOCAB.muscle + '$');
  var MEMO_COND = new RegExp(MEMO_VOCAB.cond), MEMO_COND_ONLY = new RegExp('^' + MEMO_VOCAB.cond + '$');
  //   N6 の数字の後ろに来たら重さと読まない単位・語（30回・30秒・30°・30個・30キロ〔距離かもしれない〕等）
  var MEMO_N6_NOT = /^\s*(?:個|度|°|℃|%|時|歳|才|日|週|月|年|人|位|号|番|階|件|円|点|[A-Za-z])/;
  /**
   * 設計102 第2弾 N9・N7・N6：行の頭の書き方を決まった形に直す（読むための文字だけ。行番号・原文〔otext〕は変えない）。{ s, hand }
   *   N9：略し方（MEMO_VOCAB.abbr・ブルガリ）で始まり、後ろが文字でない＝正式名に（正式名が一覧にあるときだけ）。ほかの別名は今どおり（もしかしての候補だけ）
   *   N7：名前＋1個／2個＋数字＝片手／両手（種目のメモ・名前から外す）
   *   N6：★一覧にある名前（か共有の一覧の別名）の直後に数字1つ（ヒップスラスト30）＝重さ(kg)×10回の1セット。後ろの言葉はそのセットのメモ。
   *       一覧に無い名前・後ろに数字・単位（回・秒・セット・°・個 等）が続くときは読まない（今どおり）
   */
  function memoLineFix(s, known) {
    var hand = null, m, keys = Object.keys(MEMO_VOCAB.abbr).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < keys.length; i++) {
      var a = keys[i], to = known(MEMO_VOCAB.abbr[a]);
      if (s.indexOf(a) === 0 && !/^[ァ-ヺーぁ-ゖ一-鿿々A-Za-z]/.test(s.slice(a.length)) && to) { s = to + s.slice(a.length); break; }
    }
    if ((m = /^([^\d\s×✕✖*+→()・、,]*?)\s*([12])個\s*(?=\d)/.exec(s)) && !memoQuiet(m[1])) {
      hand = MEMO_VOCAB.hand[m[2]];
      s = (m[1] ? m[1] + ' ' : '') + s.slice(m[0].length);
    } else if ((m = /^([^\d\s×✕✖*+→()・、,]{2,50}?)(\d+(?:\.\d)?)\s*(kg)?(?=$|[\sぁ-ゖァ-ヺ一-鿿])([^\d×✕✖*]*)$/i.exec(s))) {
      var w = memoW(m[2]), nm6 = known(m[1]) || (Object.prototype.hasOwnProperty.call(EX_ALIAS, m[1]) ? known(EX_ALIAS[m[1]]) : null);   // 共有の種目一覧の別名（スミスベンチ）も、数字1つが続くときは正式名
      if (nm6 && w && !memoQuiet(m[1]) && !memoQuiet(m[4]) && !MEMO_UNIT.test(m[4].trim()) && !MEMO_N6_NOT.test(m[4]))
        s = nm6 + ' ' + w + '×' + MEMO_VOCAB.repsIfOne + (m[4].trim() ? ' ' + m[4].trim() : '');
    }
    return { s: s, hand: hand };
  }
  //   設計73（過去分の取り込みだけ・ctx.past）：左右同じの重さ（16+16×10）・セットの前の決まった語（両足・片足・フォースド 等）
  var MEMO_PH = /(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)\s*(?:×|x|\*|✕|✖)\s*(\d+)(?:\s*回)?/iy;
  var MEMO_PRE = /(両足|片足|両手|片手|左右|左|右|フォースド)\s*/y;
  /**
   * set ::= seg ( + seg )* ( + assist )? ( "(" … ")" )?。読めなければ null（そのかたまりから後ろは読めなかった部分）
   *   ctx.past === true（過去分の取り込みだけ・設計73）：PRE? (A+A×R | seg | ×R) ( + seg )* ( + assist )* ( "(" … ")" )?
   *     ×R の重さは ctx.prev（同じ種目の直前に採ったセット・無ければ自重）。+N が2つ以上は補助の合計（各1〜100・合計も100まで）＋内訳をメモに。
   *     括弧は健康の言葉・名前らしい印が無ければそのセットのメモ（あれば今どおり括弧の決定待ち）
   */
  function memoSet(s, p, ctx) {
    var px = !!(ctx && ctx.past === true);
    var segs = [], assist = null, q, m = null, noW = false, preN = [], postN = [], ph = null, forcedPre = false, parts = null, added = null, half = null;
    //   設計102 M4：セットの頭の「+重さ×回数」＝加重（ディップス +20×10＝加重20kg×10回）。重さ×回数が続くときだけ（+5 だけは読まない）
    if (s.charAt(p) === '+') {
      var am = memoSeg(s, memoWs(s, p + 1));
      if (!am || am.v.w === '') return null;
      added = am.v.w;
    }
    if (added == null && px) {
      MEMO_PRE.lastIndex = p;
      var pm = MEMO_PRE.exec(s);
      if (pm) { if (pm[1] === 'フォースド') forcedPre = true; else preN.push(pm[1]); p += pm[0].length; }
      MEMO_PH.lastIndex = p;
      var hm = MEMO_PH.exec(s);
      if (hm) {
        var wa = memoW(hm[1]), wb = memoW(hm[2]), rh = memoInt(hm[3]);
        if (wa == null || wb == null || wa === '' || Number(hm[1]) !== Number(hm[2]) || rh == null) return null;   // ★左右が違えば読まない
        m = { v: { w: wa, r: String(rh), assist: null, forced: false }, end: p + hm[0].length }; ph = wa;
      }
    }
    if (added != null) m = memoSeg(s, memoWs(s, p + 1));
    if (!m) m = memoSeg(s, p);
    if (!m) {
      m = memoSeg0(s, p); noW = true;   // G6
      if (m && px && ctx.prev) { m.v.w = ctx.prev.w; if (ctx.prev.ph && ctx.prev.ph === ctx.prev.w) ph = ctx.prev.ph; }   // 設計73 D3：同じ種目の直前のセットの重さ
    }
    if (!m) return null;
    segs.push(m.v); p = m.end;
    for (;;) {
      q = memoWs(s, p);
      if (s.charAt(q) !== '+') break;
      if (assist != null && !px) return null;       // 補助の後ろにさらに続く（50×10+5+3・50×10+5+40×10）は読まない
      q = memoWs(s, q + 1);
      m = memoSeg(s, q);
      if (m) { if (assist != null || segs[0].r === '0' || m.v.r === '0') return null; segs.push(m.v); p = m.end; continue; }   // ＋の後ろが「重さ×回数」＝ドロップ（補助の後ろは読まない）。設計105：×0 にドロップは付かない＝読まない
      MEMO_ASSIST.lastIndex = q;
      m = MEMO_ASSIST.exec(s);
      if (!m) return null;
      var a = memoInt(m[1]);                         // ＋の後ろが数字だけ＝補助の回数
      if (a == null) return null;
      if (assist != null) { parts = parts || [assist]; parts.push(a); assist += a; if (assist > 100) return null; }   // 設計73 D6
      else assist = a;
      p = q + m[0].length;
    }
    var forced = false, paren = null;
    q = memoWs(s, p);
    if (s.charAt(q) === '(') {
      var c = s.indexOf(')', q + 1);
      if (c < 0) return null;
      var inner = s.slice(q + 1, c).trim();
      //   括弧書きで構造にするのは無理やりの確定語だけ。それ以外はそのかたまりごと決定待ち（I71）
      if (FORCED_WORDS.indexOf(inner) >= 0) forced = segs[0].r !== '0';   // 設計105：0回（挙がらず）に無理やりの印は付けない
      else if (segs.length === 1 && assist == null && segs[0].w === '' && segs[0].r !== '0' && inner && inner.length <= 20 && !memoQuiet(inner) && !/[()]/.test(inner) && (half = memoHalf(s, c + 1)))
        postN.push(segs[0].r + '回' + memoMethod(inner) + '、' + half.r + '回' + MEMO_VOCAB.half);   // 設計102 M10：重さの無いセットの（やり方）+N＝同じ重さで N 回のドロップ（補助ではない）
      else if (px && inner && inner.length <= 20 && !memoQuiet(inner) && !/[()]/.test(inner)) postN.push(inner);   // 設計73 D4
      else paren = inner;
      p = c + 1;                                     // 括弧の直後は区切りなしで次のセットへ続いてよい
      if (half) { segs.push({ w: '', r: String(half.r), assist: null, forced: false }); p = half.end; }
    } else if (p < s.length && !/[\s、,→]/.test(s.charAt(p)) && !(s.charAt(p) === '-' && s.charAt(p + 1) === '>')) {
      //   区切りでも行の終わりでもない（50×10×3・50×10kg 等）＝読まない。
      //   設計40 G5：重さのあるセットの直後がかな・漢字なら区切り（20×10トップで…）。単位・構造の語なら読まない。重さ無しには使わない（×8クリア）
      if (noW || !MEMO_JA.test(s.charAt(p)) || MEMO_UNIT.test(s.slice(p))) return null;
    }
    var main = segs[0], drops = segs.slice(1);
    if (assist != null) (drops.length ? drops[drops.length - 1] : main).assist = assist;   // 補助は最後の段に付く
    //   ★ドロップのあるセットの「(できない)」は、本セットとどの段のどちらに付くかが文法から決まらない＝決定待ちにする
    if (forced && drops.length) { forced = false; paren = inner; }
    main.forced = forced || forcedPre;
    main.drops = drops;
    //   設計102：加重・（やり方）+N のメモはどちらの読み方でも付ける（数字の意味が変わるため・送る値は重さと回数のまま）
    if (!px && (added != null || postN.length)) main.note = (added != null ? [MEMO_VOCAB.added + added + 'kg'] : []).concat(postN).join('・');
    if (px && added != null) preN.unshift(MEMO_VOCAB.added + added + 'kg');
    if (px) {
      if (parts) postN.push('補助' + parts.join('+') + '回');
      var notes = preN.concat(ph ? ['片手' + ph + 'kgずつ'] : [], postN);
      if (notes.length) main.note = notes.join('・');
      if (ph) main.ph = ph;   // 片手の印（次の ×R が引き継ぐ・送る値には入らない＝impSet が持たない）
    }
    return { end: p, set: main, paren: paren, nDrops: drops.length };
  }
  /** sets_line を頭から読む。chunks＝読めたかたまり、tailAt＝読めなかった残りの位置（-1＝最後まで読めた）。ctx は memoSet と同じ（opts なしは今どおり） */
  function memoSets(s, ctx) {
    var out = [], p = memoWs(s, 0), r;
    //   設計102 M6：行の頭の矢印（スミススクワット →40×10）は種目名との区切り。ドロップにしない
    if (s.charAt(p) === '→') p = memoWs(s, p + 1); else if (s.charAt(p) === '-' && s.charAt(p + 1) === '>') p = memoWs(s, p + 2);
    while (p < s.length) {
      r = memoSet(s, p, ctx);
      if (!r) return { chunks: out, tailAt: p };
      if (ctx && ctx.past === true && r.paren == null) ctx.prev = r.set;   // 同じ行の次の ×R は、直前に採ったかたまりの重さ
      var ch = { from: p, to: r.end, set: memoTag(r.set), paren: r.paren, nDrops: r.nDrops };
      out.push(ch);
      p = memoWs(s, r.end);
      //   設計102 M5：A×B→C×D は、重さが下がればドロップ（85×10+5→45×10）・下がらなければ別のセット（20×10→50×3＝アップ）。重さの無い段は比べない＝別のセット
      for (;;) {
        var ar = s.charAt(p) === '→' ? 1 : (s.charAt(p) === '-' && s.charAt(p + 1) === '>') ? 2 : 0;
        if (!ar || ch.paren != null) break;
        var q2 = memoWs(s, p + ar), r2 = memoSet(s, q2, null);
        var last = ch.set.drops.length ? ch.set.drops[ch.set.drops.length - 1] : ch.set;
        if (!r2 || r2.paren != null || r2.nDrops || r2.set.forced || r2.set.note || ch.set.forced || last.w === '' || r2.set.w === '' || !(Number(r2.set.w) < Number(last.w))) break;
        if (last.r === '0' || r2.set.r === '0') break;   // 設計105 M16：→ の前後の ×0 はドロップにしない（別のセット）
        ch.set.drops.push({ w: r2.set.w, r: r2.set.r, assist: r2.set.assist, forced: false });
        ch.nDrops++; ch.to = r2.end; p = memoWs(s, r2.end);
      }
      //   設計102 M7：「15×20 3セット」＝同じ重さ・回数を N セット（2〜10）。後ろの休憩（30s）は読み残し（社内メモの提案）
      MEMO_REPEAT.lastIndex = p;
      var rp = ch.paren == null ? MEMO_REPEAT.exec(s) : null;
      if (rp) {
        var nr = Number(rp[1]);
        if (nr >= 2 && nr <= 10) {
          ch.to = p + rp[0].length;
          for (var k = 1; k < nr; k++) out.push({ from: ch.from, to: ch.to, set: memoTag(memoCopySet(ch.set)), paren: null, nDrops: ch.nDrops, rep: true });
          p = memoWs(s, ch.to);
        }
      }
      //   設計102 M8：セットの直後に文で書いた補助（軽めの補助5回くらい）＝補助の回数。文は読み残し（セットのメモの提案）に残す
      var wa = ch.paren == null && ch.set.assist == null && !ch.set.drops.length ? MEMO_WASSIST.exec(s.slice(p)) : null;
      if (wa && !memoQuiet(wa[0])) { var an = memoInt(wa[1]); if (an != null) ch.set.assist = an; }
      if (s.charAt(p) === '、' || s.charAt(p) === ',' || s.charAt(p) === '→') p = memoWs(s, p + 1);   // G7：矢印も区切り
      else if (s.charAt(p) === '-' && s.charAt(p + 1) === '>') p = memoWs(s, p + 2);
    }
    return { chunks: out, tailAt: -1 };
  }
  function memoFull(r) { return r.chunks.length > 0 && r.tailAt < 0; }
  //   数値を書こうとした行か（×がある・数字＋単位で始まる・数字と記号だけ）。種目名としては扱わない
  function memoSetish(s) {
    return /\d\s*(?:[×x*✕✖]|かける)/i.test(s) || /^\s*\d+(?:\.\d+)?\s*(?:kg|キロ|回|秒|分|セット)/i.test(s) || /^[\d\s.,、+()]+$/.test(s);
  }
  function memoBullet(name) {   // BULLET ::= ・ | - | • | INT ( . | ) ) WS+
    var m = /^(?:[・•\-]\s*|\d+[.)]\s+)/.exec(name.normalize('NFKC').slice(0, 8));
    if (!m) return name;
    //   NFKC で長さが変わらない範囲（数字・記号）だけを外す
    var cut = 0, n = 0;
    while (cut < name.length && n < m[0].length) { n += name.charAt(cut).normalize('NFKC').length; cut++; }
    return name.slice(cut).trim();
  }
  function memoKey(x) {   // 「もしかして」の照合だけに使う（自動の照合には使わない）
    return String(x).normalize('NFKC').toLowerCase().replace(/[\s()\[\]・\-_\/.、,]/g, '')
      .replace(/[ぁ-ゖ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0x60); });
  }
  //   設計52：もしかして（候補を出すだけ・自動では置き換えない）。畳んだ鍵＝濁点・半濁点・小さい文字・長音を畳む
  var EX_SMALL = { 'ァ': 'ア', 'ィ': 'イ', 'ゥ': 'ウ', 'ェ': 'エ', 'ォ': 'オ', 'ッ': 'ツ', 'ャ': 'ヤ', 'ュ': 'ユ', 'ョ': 'ヨ', 'ヮ': 'ワ', 'ヵ': 'カ', 'ヶ': 'ケ' };
  function exFold(x) { return memoKey(x).normalize('NFD').replace(/[\u3099\u309a]/g, '').normalize('NFC').replace(/[ァィゥェォッャュョヮヵヶ]/g, function (c) { return EX_SMALL[c]; }).replace(/ー/g, ''); }
  function editDist1(a, b) {   // 編集距離がちょうど1か
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    var i = 0, j = 0, d = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++d > 1) return false;
      if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; }
    }
    return d + (a.length - i) + (b.length - j) === 1;
  }
  /**
   * もしかしての候補（設計52 §3-3・関門① 5）。返り値 [{ name: 正式名, via: 当たった語（正式名・別名・広い語）, tier: 1|2|3 }]（最大2件・初期選択なし）
   *   段：1＝鍵（memoKey）の完全一致 → 2＝畳んだ鍵の一致 → 3＝畳んだ鍵の編集距離1（4字以上）。最初に候補が出た段だけ使う
   *   同じ段は正式名で重複を除く。3件以上なら出さない（迷わせない）。今の名前が一覧と完全一致なら出さない
   */
  function exSuggest(name, extraNames) {
    var n = exName(name);
    if (!n || n.length > EX_NAME_MAX) return [];
    var pool = [];
    EXERCISES.forEach(function (x) { pool.push([x, x]); });
    (extraNames || []).forEach(function (x) { if (EXERCISES.indexOf(x) < 0) pool.push([x, x]); });
    Object.keys(EX_ALIAS).forEach(function (a) { pool.push([a, EX_ALIAS[a]]); });
    Object.keys(EX_HINTS).forEach(function (h) { EX_HINTS[h].forEach(function (c) { pool.push([h, c]); }); });
    if (pool.some(function (pe) { return pe[1] === n && pe[0] === n; })) return [];
    var k = memoKey(n), f = exFold(n);
    var tiers = [function (pe) { return memoKey(pe[0]) === k; }, function (pe) { return exFold(pe[0]) === f; }, function (pe) { var g = exFold(pe[0]); return f.length >= 4 && g.length >= 4 && editDist1(f, g); }];
    for (var t = 0; t < tiers.length; t++) {
      var out = [];
      pool.forEach(function (pe) { if (pe[1] !== n && tiers[t](pe) && !out.some(function (o) { return o.name === pe[1]; })) out.push({ name: pe[1], via: pe[0], tier: t + 1 }); });
      if (out.length) return out.length > 2 ? [] : out;
    }
    return [];
  }
  function memoList(l) {
    var out = [];
    (Array.isArray(l) ? l : []).forEach(function (x) {
      if (typeof x !== 'string') return;
      var n = memoName(x);
      if (n && n.length <= EX_NAME_MAX && !out.some(function (o) { return o.n === n; })) out.push({ n: n, orig: exName(x) });
    });
    return out;
  }
  function memoReal(y, mo, d) {
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
    var t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
    return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
  }
  /** 日付：年が無ければ今年・今日より後なら去年。年があって未来・実在しない日は null（Worker の isPastOrToday と同じ条件） */
  function memoDate(m, today) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))) return null;
    var mo = Number(m[2]), d = Number(m[3]);
    if (m[1]) { var a = memoReal(Number(m[1]), mo, d); return a && a <= today ? a : null; }
    var y = Number(today.slice(0, 4)), v = memoReal(y, mo, d);
    if (!v) return null;
    if (v > today) v = memoReal(y - 1, mo, d);
    return v;
  }
  /**
   * メモの文字を、記録の画面の下書きと同じ形に読む（設計38 §4-2〜4-4）。
   *   返す形：{ date, items: [{ exercise, doneOnly, sets: [{ w, r, assist, forced, drops: [{ w, r, assist, forced }] }] }],
   *            pending: [{ kind, lines, text, parsed?, candidates?, item? }] }
   *   w・r は文字列（重さ0は ''＝自重）。items に入るのは autoKnown と完全一致した名前だけ。
   *   pending.item は「その決定待ちがどの種目（items の添字）に付くか」。pending が付いた種目は doneOnly にしない（決まるまで）
   *   pending.after は「名前の決定待ちの直前にある種目（items の添字）」。種目の下に書いたメモ（例：肘を上げる意識）を、その種目のメモにする選択肢に使う（2026-11-08）
   *   pending.prevPend は「直前が名前の決定待ちのとき、その pending の添字」。宛先は画面で、その決定待ちをどう決めたかから後で決める
   *     （種目にした→その種目・種目のメモにした→同じ宛先・それ以外→出さない＝Codex 関門② 高：引き継ぐと別の種目へ入る）
   *     ・数値と同じ行の名前（「名前 50×10」）には付けない
   */
  function parseMemo(text, todayYmd, autoKnown, suggestKnown, opts) {
    //   設計73：opts.past === true（過去分の取り込みだけ）のときだけ、セットの読み方を広げる（記録の画面の読み取るは opts なし＝今どおり）
    var past = !!(opts && opts.past === true);
    //   設計40（関門②）：名前らしい印（敬称・回目・初回・体験）を含む共有の種目は、自動の照合（完全一致・G2・G4・候補）から外す＝held。
    //     登録された名前を自動で種目にしない。held で始まる行は G9 の「捨てる」にもしない（赤ちゃんのポーズ等の正しい種目を名前と取り違えない）＝1件ずつ
    var autoAll = memoList(autoKnown), sugg = memoList(suggestKnown);
    var auto = autoAll.filter(function (a) { return !MEMO_PII_WEAK.test(a.n); });
    var held = autoAll.filter(function (a) { return MEMO_PII_WEAK.test(a.n); });
    var autoLong = auto.slice().sort(function (a, b) { return b.n.length - a.n.length; });
    var res = { date: null, items: [], pending: [] };
    memoSeqN = 0;
    var meta = [];        // items と同じ添字：{ pend: 決定待ちが付いたか }
    var dateSeen = false, stop = null, cur = null, total = 0;
    var lines = String(text == null ? '' : text).split(/\r\n|\r|\n/);

    function autoOf(name) { for (var i = 0; i < auto.length; i++) if (auto[i].n === name) return auto[i].orig; return null; }
    function pend(p) { res.pending.push(p); return p; }
    function candidatesOf(name) {
      var k = memoKey(name), out = [];
      if (!k || name.length > EX_NAME_MAX) return out;
      auto.forEach(function (a) { if (memoKey(a.n) === k) out.push({ name: a.orig, source: 'auto' }); });
      sugg.forEach(function (a) { if (memoKey(a.n) === k && !out.some(function (o) { return o.name === a.orig; })) out.push({ name: a.orig, source: 'suggest' }); });
      return out;
    }
    //   決定待ちのかたまり（名前・種目の無い数値・上限を超えた種目）に、続く行を足す
    function append(p, ln, otext, chunks) {
      p.lines.push(ln);
      p.text += '\n' + otext;
      if (p.parsed && chunks) chunks.forEach(function (c) { if (c.paren == null) p.parsed.sets.push(c.set); });
      if (p.kind === 'name' && p.parsed && p.parsed.sets.length) delete p.propose;   // 設計40：下に数値が続く名前は種目かもしれない＝メモを提案しない
    }
    function newItem(name, ln, otext) {
      if (res.items.length >= MEMO_LIMITS.items) {   // 種目20を超えた：入れない（捨てるだけ選べる）
        cur = { pend: pend({ kind: 'limit', lines: [ln], text: otext, parsed: { exercise: name, sets: [] } }) };
        return -1;
      }
      res.items.push({ exercise: name, doneOnly: false, sets: [] });
      meta.push({ pend: false });
      cur = { item: res.items.length - 1 };
      return cur.item;
    }
    function addChunks(idx, chunks, ln, nm) {
      var it = res.items[idx];
      chunks.forEach(function (c) {
        var ctext = memoSlice(nm, c.from, c.to);
        if (c.paren != null) {
          meta[idx].pend = true;
          var pp0 = pend({ kind: 'paren', lines: [ln], text: ctext, parsed: { exercise: it.exercise, sets: [c.set], paren: c.paren }, item: idx });
          //   設計41 R4：括弧が1つだけ・中に健康の言葉や名前の印が無い＝「セットにして、括弧の中をそのセットのメモに」を提案
          if (c.paren && (nm.s.match(/\(/g) || []).length === 1 && !memoQuiet(c.paren)) pp0.propose = 'parenset';
          return;
        }
        if (c.nDrops > MEMO_LIMITS.drops || it.sets.length >= MEMO_LIMITS.setsPerOrd || total + 1 + c.nDrops > MEMO_LIMITS.total) {
          meta[idx].pend = true;
          pend({ kind: 'limit', lines: [ln], text: ctext, parsed: { exercise: it.exercise, sets: [c.set] }, item: idx });
          return;
        }
        it.sets.push(c.set);
        total += 1 + c.nDrops;
      });
    }
    function addTail(idx, r, ln, nm, n0) {
      if (r.tailAt < 0) return;
      var t = memoSlice(nm, r.tailAt);
      if (!t) return;
      meta[idx].pend = true;
      //   設計102 M7：セットの後ろの休憩（30s）＝社内メモの提案（種目名を付ける）
      if (MEMO_REST.test(memoNorm(t).s.trim())) { pend({ kind: 'tail', lines: [ln], text: res.items[idx].exercise + '：休憩' + t, item: idx, propose: 'memo' }); return; }
      var tp = pend({ kind: 'tail', lines: [ln], text: t, item: idx });
      //   設計40 G3：その行で入ったセットがあれば「そのセットのメモ」を提案（健康の言葉・名前らしい印があれば提案しない）
      //   設計41 F：宛先はそのセットの通し番号（setSq）で持つ。行の最後が R4 の括弧のセットなら、そのセット（決まれば入る）
      var lastC = r.chunks[r.chunks.length - 1], lastP = res.pending[res.pending.length - 2];
      if (MEMO_R6.test(memoNorm(t).s)) tp.propose = 'exnote';   // 設計41 R6：回数の無いセット（60×）＝セットにしない・種目のメモを提案
      else if (lastC && lastC.paren != null && lastP && lastP.propose === 'parenset' && lastP.parsed.sets[0] === lastC.set) {
        if (!memoQuiet(t)) { tp.setSq = lastC.set.sq; tp.propose = 'setnote'; }
      } else if (res.items[idx].sets.length > n0 && !memoQuiet(t)) {
        tp.setAt = res.items[idx].sets.length - 1; tp.setSq = res.items[idx].sets[tp.setAt].sq; tp.propose = 'setnote';
      }
    }
    //   設計41：規則で読んだ数値を「下見つきの決定待ち」にする（items に入れない）。後ろの文はそのセットのメモの提案
    function addRule(idx, core, ln, otext, tail) {
      meta[idx].pend = true;
      pend({ kind: 'rule', rule: core.rule, lines: [ln], text: otext, parsed: { exercise: res.items[idx].exercise, sets: core.sets }, item: idx, propose: 'addset' });
      if (tail) {
        var rt = pend({ kind: 'tail', lines: [ln], text: tail, item: idx });
        if (!memoQuiet(tail)) { rt.setSq = core.sets[core.sets.length - 1].sq; rt.propose = 'setnote'; }
      }
    }
    //   メモの宛先の手がかり：直前が種目ならその添字、直前が名前の決定待ちならその pending の添字（宛先は画面で決定から解く）
    //   設計73：×R が引き継ぐ「直前のセット」は値で渡す。いまの種目の確定したセットの最後／名前の決定待ちの下見の最後／それ以外は無し
    function pastCtx() {
      if (!past) return null;
      var prev = null;
      if (cur && !cur.sealed) {
        if (cur.item != null && cur.item >= 0) { var ss = res.items[cur.item].sets; prev = ss.length ? ss[ss.length - 1] : null; }
        else if (cur.pend && cur.pend.kind === 'name' && cur.pend.parsed) { var ps = cur.pend.parsed.sets; prev = ps.length ? ps[ps.length - 1] : null; }
      }
      return { past: true, prev: prev };
    }
    function newCtx() { return past ? { past: true, prev: null } : null; }
    function linkPrev(p) {
      if (!cur) return;
      if (cur.item != null && cur.item >= 0) p.after = cur.item;
      else if (cur.pend && cur.pend.kind === 'name') p.prevPend = res.pending.indexOf(cur.pend);
    }

    //   設計102 M11：行の途中の「 ・」（前に空白）から後ろは、その行の種目・セットへの指導のメモ。かたまりに分けて読む（行番号は同じ）
    var ents = [];
    lines.forEach(function (t, k) {
      var tt = String(t), parts = /^\s*[・•▽▼]/.test(tt) ? [tt] : tt.split(/\s+[・•](?=\s*\S)/);
      parts.forEach(function (x, q) { ents.push({ ln: k + 1, text: q ? x.replace(/^\s*[・•]?\s*/, '') : x, note: q > 0, first: q === 0, split: parts.length > 1 }); });
    });
    var belowV = false, lineSq0 = 0, afterHead = false;
    function newestSq() {
      var mx = 0;
      res.items.forEach(function (it) { it.sets.forEach(function (st) { if (st.sq > mx) mx = st.sq; }); });
      res.pending.forEach(function (pp) { ((pp.parsed && pp.parsed.sets) || []).forEach(function (st) { if (st.sq > mx) mx = st.sq; }); });
      return mx;
    }
    function noteTarget(t, ln) {
      //   ★健康の言葉・名前らしい印は提案しない（I55・I71）
      var quiet = memoQuiet(t), sq = newestSq();
      if (sq > lineSq0) { var sp0 = pend({ kind: 'tail', lines: [ln], text: t }); if (cur && cur.item != null && cur.item >= 0) { sp0.item = cur.item; meta[cur.item].pend = true; } if (!quiet) { sp0.setSq = sq; sp0.propose = 'setnote'; } return true; }
      if (cur && !cur.sealed && cur.item != null && cur.item >= 0) { meta[cur.item].pend = true; var ep = pend({ kind: 'tail', lines: [ln], text: t, item: cur.item }); if (!quiet) ep.propose = 'exnote'; return true; }
      if (cur && !cur.sealed && cur.pend && cur.pend.kind === 'name') { var np = pend({ kind: 'name', lines: [ln], text: t, parsed: { exercise: t, sets: [] }, candidates: [], prevPend: res.pending.indexOf(cur.pend), note: t }); if (!quiet) np.propose = 'exnote'; return true; }
      return false;
    }

    for (var ei = 0; ei < ents.length; ei++) {
      var E = ents[ei], ln = E.ln, otext = E.text.trim();
      if (stop) { if (otext && !memoNameOnly(otext)) append(stop, ln, otext); continue; }   // 2つ目の日付から後ろは全部 second_date（N5：氏名だけの行は入れない）
      if (!otext) continue;
      //   設計102 N5：「〇〇様」だけの行は捨てる（どこにも入れない）。名前の後ろの数値はどの種目か決まらない＝sealed（G9 と同じ）
      if (E.first && !E.split && memoNameOnly(otext)) { if (cur) cur = { item: cur.item, pend: cur.pend, sealed: true }; continue; }
      //   設計102 N7：1個／2個 から作った「片手」「両手」＝いまの種目のメモの提案（セットのメモにしない）
      if (E.hand) {
        if (cur && !cur.sealed && cur.item != null && cur.item >= 0) { meta[cur.item].pend = true; pend({ kind: 'tail', lines: [ln], text: otext, item: cur.item, propose: 'exnote' }); }
        else if (cur && !cur.sealed && cur.pend && cur.pend.kind === 'name') pend({ kind: 'name', lines: [ln], text: otext, parsed: { exercise: otext, sets: [] }, candidates: [], prevPend: res.pending.indexOf(cur.pend), note: otext, propose: 'exnote' });
        else pend({ kind: 'line', lines: [ln], text: otext });
        continue;
      }
      var wasHead = afterHead; afterHead = false;
      var raw = E.text;
      if (E.first) lineSq0 = newestSq();
      //   設計102 M13：「▽」から下はトレーニング以外（食事・生活・会話）＝社内メモの提案（・で区切った1つずつ）。日付の行で終わる
      if (!belowV && memoNorm(otext).s.indexOf(MEMO_VOCAB.section) === 0 && !memoIsDate(memoNorm(otext).s)) belowV = true;
      if (belowV && !memoIsDate(memoNorm(otext).s)) {
        otext.replace(/^\s*[▽▼]\s*/, '').split(/\s*[・•]\s*/).forEach(function (x) {
          x = x.trim(); if (!x || memoNameOnly(x)) return;
          var vp = pend({ kind: 'line', lines: [ln], text: x, sect: 'other' });
          if (!memoQuiet(x)) vp.propose = 'memo';
        });
        cur = null;
        continue;
      }
      //   設計102 N3・N4：行頭の「要望:」「情報:」＝社内メモの提案。健康の言葉があれば提案せず「注意すること」へ（お客様の欄に入れない・I55）
      var lb = E.first ? /^(要望|情報)\s*:\s*(\S.*)$/.exec(memoNorm(otext).s) : null;
      if (lb) {
        var lp = pend({ kind: 'line', lines: [ln], text: otext, sect: 'other' });
        if (MEMO_HEALTH.test(lb[2])) lp.caution = true; else if (!memoQuiet(lb[2])) lp.propose = 'memo';
        cur = null;
        continue;
      }
      if (E.note && !belowV) {
        //   設計102 M11：・の後ろ。セットが読めれば「言葉（＝種目のメモ）＋セット」、読めなければその行のセット（無ければ種目）のメモ
        var nn = memoNorm(raw), at = nn.s.search(/[+]?\d+(?:\.\d+)?\s*(?:kg)?\s*[×x*✕✖]|[×✕✖*]\s*\d/i);
        var nwords = at > 0 ? memoSlice(nn, 0, at) : '', nr = at >= 0 ? memoSets(nn.s.slice(at), pastCtx()) : null;
        if (nr && nr.chunks.length && !memoSetish(nwords) && !memoQuiet(nwords) && cur && !cur.sealed) {
          var nsub = memoNorm(raw.slice(nn.map[at]));
          if (cur.item != null && cur.item >= 0) {
            if (nwords) { meta[cur.item].pend = true; pend({ kind: 'tail', lines: [ln], text: memoGearText(nwords), item: cur.item, propose: 'exnote' }); }
            var n1 = res.items[cur.item].sets.length;
            addChunks(cur.item, nr.chunks, ln, nsub);
            addTail(cur.item, nr, ln, nsub, n1);
            continue;
          }
          if (cur.pend && cur.pend.kind === 'name') {
            var host = cur.pend;
            if (nwords) pend({ kind: 'name', lines: [ln], text: memoGearText(nwords), parsed: { exercise: memoGearText(nwords), sets: [] }, candidates: [], prevPend: res.pending.indexOf(host), note: memoGearText(nwords), propose: 'exnote' });
            append(host, ln, otext, nr.chunks);
            if (nr.tailAt >= 0) { var nt = memoSlice(nsub, nr.tailAt); if (nt) pend({ kind: 'line', lines: [ln], text: nt, follow: res.pending.indexOf(host) }); }
            continue;
          }
        }
        if (!memoSetish(nn.s) && noteTarget(otext, ln)) continue;
      }
      //   設計40 G10：閉じない括弧で始まる行（「(ダンベルフライ9×15」）は、先頭の括弧だけ外して読む
      if (/^\s*[(（]/.test(raw) && !/[)）]/.test(raw)) raw = raw.replace(/^(\s*)[(（]/, '$1');
      var nm = memoNorm(raw), s = nm.s;

      //   日付の行：最初の1つだけ。2つ目が出たら止める
      //   設計102 N1・N2：日付の見出しの後ろの何回目・開始時刻・文は社内メモの提案（日付は今どおり）
      var hd = memoHead(s), dm = hd ? hd.dm : MEMO_DATE.exec(s);
      if (!hd && dm && !dm[1] && MEMO_DATE_NOYEAR_DOT.test(s)) dm = null;
      if (dm) {
        if (dateSeen) { stop = pend({ kind: 'second_date', lines: [ln], text: otext }); continue; }
        dateSeen = true;
        var ymd = memoDate(dm, todayYmd);
        if (ymd) res.date = ymd; else pend({ kind: 'bad_date', lines: [ln], text: otext });
        if (hd) {
          hd.parts.forEach(function (t) { pend({ kind: 'line', lines: [ln], text: t, sect: 'other', propose: 'memo' }); });
          if (hd.text) { var hp = pend({ kind: 'line', lines: [ln], text: hd.text, sect: 'other' }); if (!memoQuiet(hd.text)) hp.propose = 'memo'; }
        }
        cur = null; afterHead = true;
        continue;
      }
      //   設計102 N9・N7・N6：行の頭の書き方を決まった形に（別名・1個／2個・名前の直後の数字1つ）
      var fx = memoLineFix(s, autoOf);
      if (fx.s !== s) { raw = fx.s; nm = memoNorm(raw); s = nm.s; }
      if (fx.hand) ents.splice(ei + 1, 0, { ln: ln, text: fx.hand, note: true, first: false, split: true, hand: true });

      var name0 = memoName(raw), body = memoBullet(name0), isBullet = body !== name0;
      //   設計40 G9：お客様の名前らしい行（行頭の漢字・カタカナ＋敬称）。提案は「捨てる」。宛先の手がかりは付けない。
      //     ★known_line より先（共有の種目に名前が登録されていても種目にしない・関門②）
      //     ★sealed：次の数値行を直前の種目に足さない（名前の行の後ろの数値はどの種目か決まらない）
      var pm = MEMO_PII_STRONG.exec(body);
      if (pm && held.some(function (a) { return body.indexOf(a.n) === 0; })) pm = null;   // 登録済みの種目で始まる＝名前と決めない（下で提案なしの決定待ちになる）
      if (pm) {
        pend({ kind: 'name', lines: [ln], text: otext, parsed: { exercise: body, sets: [] }, candidates: [], propose: 'drop', pii: true, masked: '〇〇' + body.slice(pm[1].length) });
        if (cur) cur = { item: cur.item, pend: cur.pend, sealed: true };
        continue;
      }
      //   known_line：autoKnown と完全一致（suggestKnown は使わない）。箇条書き＋完全一致も種目（P42）。
      //     ★名前らしい印（敬称・回目・初回・体験）を含む名前は、一致しても自動で種目にしない＝提案なしの名前の決定待ち（関門②）
      var k = autoOf(name0) || autoOf(body);
      if (k) { newItem(k, ln, otext); continue; }
      //   設計102 N2：日付の見出しのすぐ次の行の生活の文（温泉入る 買い物）＝社内メモの提案。片仮名の名前で始まる行（種目かもしれない）は除く
      if (wasHead && E.first && !E.split && !isBullet && !/\d/.test(body) && /\s/.test(body) && !memoQuiet(body)
        && !/^[ァ-ヺーA-Za-z]{2,}\s/.test(body.normalize('NFKC')) && !autoLong.some(function (a) { return body.indexOf(a.n) === 0; })) {
        pend({ kind: 'line', lines: [ln], text: otext, sect: 'other', propose: 'memo' });
        continue;
      }
      //   設計102 N10：筋肉の名前だけの行（前鋸筋）＝種目「コンディショニング」・その部位はメモの提案
      if (E.first && !E.split && !isBullet && MEMO_MUSCLE.test(body) && !/^(?:腹筋|背筋)$/.test(body)) {
        var cnd = autoOf(MEMO_VOCAB.conditioning);
        if (cnd) { var ci = newItem(cnd, ln, otext); if (ci >= 0) { meta[ci].pend = true; pend({ kind: 'tail', lines: [ln], text: body, item: ci, propose: 'exnote' }); } }
        else {
          var cpd = pend({ kind: 'name', lines: [ln], text: otext, parsed: { exercise: MEMO_VOCAB.conditioning, sets: [] }, candidates: candidatesOf(MEMO_VOCAB.conditioning) });
          cur = { pend: cpd };
          pend({ kind: 'name', lines: [ln], text: body, parsed: { exercise: body, sets: [] }, candidates: [], prevPend: res.pending.indexOf(cpd), note: body, propose: 'exnote' });
        }
        continue;
      }
      //   設計104 改訂1 M15（2026-12-13 オーナー）：数字の無い行にモビリティ・ほぐし・ストレッチ・アップ・コンディショニング＝種目「コンディショニング」・元の言葉はその種目のメモの提案。
      //     ★一覧の種目名（プッシュアップ等）を含む行・健康の言葉・名前らしい印の行は当てない（今どおり）。数字の無い実施のみ（N15）と同じ形。過去分の取り込み（設計73）は変えない
      if (!past && autoOf(MEMO_VOCAB.conditioning) && E.first && !E.split && !isBullet && !/\d/.test(body) && MEMO_COND.test(body) && !memoQuiet(body)
        && !auto.some(function (a) { return body.indexOf(a.n) >= 0 && !MEMO_COND_ONLY.test(a.n); })) {
        var c5 = newItem(autoOf(MEMO_VOCAB.conditioning), ln, otext);   // 一覧に「コンディショニング」がある時だけ（無い一覧＝今どおり名前のまま）
        if (c5 >= 0) { meta[c5].pend = true; pend({ kind: 'tail', lines: [ln], text: body, item: c5, propose: 'exnote' }); }
        continue;
      }

      //   設計41（改訂2 B の順）：行全体に健康の言葉・名前らしい印があれば当てない／sealed 中は当てない／held の名前で始まる行は当てない
      var curOk = !!(cur && !cur.sealed && !cur.pend && cur.item != null && cur.item >= 0);
      //   設計73：過去分の取り込みでは、行全体がセットとして読めるなら R8 の下見（addset）にしない（そのままセットに）
      if (!memoQuiet(body) && !(cur && cur.sealed) && !held.some(function (a) { return body.indexOf(a.n) === 0; }) && !(past && memoFull(memoSets(s, pastCtx())))) {
        //   R9：「次」「次回」で始まる数字＝次回の目標。セットにしない＝直前の種目のメモを提案（次第・次々は除く）
        if (!isBullet && /^次(?:回)?(?![第々])/.test(body) && /\d/.test(body)) {
          if (curOk) { meta[cur.item].pend = true; pend({ kind: 'tail', rule: 'R9', lines: [ln], text: otext, item: cur.item, propose: 'exnote' }); }
          else pend({ kind: 'line', lines: [ln], text: otext });
          continue;
        }
        //   R2・R5・R7・R8・R10：行頭に登録済みの種目名（ちょうど1つ）があればその種目（G2 と同じ）。無ければ直前の確定済みの種目。
        //     ★どれも行の先頭（か行頭の種目名の直後）からだけ読む。区切りの後ろ（50×10、16+16×10）は読まない＝今までどおり（改訂5）
        var rLead = null, rCore = null, rRest = '', rc = [];
        autoLong.forEach(function (a) {
          if (body.indexOf(a.n) !== 0 || body.length <= a.n.length) return;
          var rem = memoNorm(body.slice(a.n.length).replace(/^[\s、,]+/, '')).s, cc = memoRuleCore(rem);
          if (cc) rc.push({ a: a, core: cc, rest: rem.slice(cc.end) });
        });
        if (rc.length === 1) { rLead = rc[0].a; rCore = rc[0].core; rRest = rc[0].rest; }
        else if (!rc.length) { var c0 = memoRuleCore(s); if (c0) { rCore = c0; rRest = s.slice(c0.end); } }
        if (rCore) {
          var rTail = null, okR = true;
          if (rCore.spoken) okR = MEMO_R10_END.test(rRest);                                   // R10：後ろは決まった言い方だけ（R11）
          else if (rRest && !/^\s/.test(rRest)) okR = false;                                // それ以外：後ろは空白で区切った文だけ
          else rTail = rRest.trim() || null;
          if (okR && rTail && /\d/.test(rTail)) okR = false;                                // 後ろにさらに数字＝読まない
          if (okR && rLead) {
            var ri = newItem(rLead.orig, ln, otext);
            if (ri >= 0) addRule(ri, rCore, ln, otext, rTail);
            continue;
          }
          if (okR && curOk) { addRule(cur.item, rCore, ln, otext, rTail); continue; }
        }
      }

      //   sets_line：直前の種目に足す
      var r = memoSets(s, pastCtx());
      if (r.chunks.length) {
        if (cur && cur.sealed) { pend({ kind: 'line', lines: [ln], text: otext }); continue; }   // 設計40 sealed：item も下見も付けない
        if (!cur) {
          cur = { pend: pend({ kind: 'no_exercise', lines: [ln], text: otext, parsed: { sets: [] } }) };
          r.chunks.forEach(function (c) { if (c.paren == null) cur.pend.parsed.sets.push(c.set); });
        } else if (cur.pend) {
          append(cur.pend, ln, otext, r.chunks);
          //   ★下見（parsed.sets）に入らない部分＝括弧書きのセット・読めない残りは別の決定待ちに出す。
          //     名前の決定待ちで「種目にする」を選ぶと下見のセットだけが入る＝ここで分けないと黙って消える（I64）
          //   follow＝この行が続いている決定待ち（pending の添字）。過去分の取り込みは、その決定待ちの決め方に従わせる（設計62 改訂9）
          var fw = res.pending.indexOf(cur.pend);
          r.chunks.forEach(function (c) { if (c.paren != null) pend({ kind: 'line', lines: [ln], text: memoSlice(nm, c.from, c.to), follow: fw }); });
          if (r.tailAt >= 0) {
            var tt = memoSlice(nm, r.tailAt);
            if (tt) {
              var tl = pend({ kind: 'line', lines: [ln], text: tt, follow: fw });
              //   設計102 M12：セットの直後の言葉（ベルトあり）＝そのセットのメモの提案（名前が決まって入ったときだけ選べる）
              var lc = r.chunks[r.chunks.length - 1];
              if (lc && lc.paren == null && !memoQuiet(tt) && !memoSetish(memoNorm(tt).s)) { tl.setSq = lc.set.sq; tl.propose = 'setnote'; }
            }
          }
        } else {
          var n0 = res.items[cur.item].sets.length;
          addChunks(cur.item, r.chunks, ln, nm);
          addTail(cur.item, r, ln, nm, n0);
        }
        continue;
      }

      //   known_sets_line：autoKnown を長い順に行の先頭と比べ、残りの先頭から1つ以上のセットが読める候補がちょうど1つのときだけ採る
      //     設計40 G2：残りに読めない部分があってもよい（ラットプルダウン25×10 背中に入った）。読めない残りは tail（G3）
      var cands = [];
      autoLong.forEach(function (a) {
        if (body.indexOf(a.n) !== 0 || body.length <= a.n.length) return;
        var rnm = memoNorm(body.slice(a.n.length)), rr = memoSets(rnm.s, newCtx());
        if (rr.chunks.length) cands.push({ a: a, nm: rnm, r: rr });
      });
      if (cands.length === 1) {
        var idx = newItem(cands[0].a.orig, ln, otext);
        if (idx >= 0) { addChunks(idx, cands[0].r.chunks, ln, cands[0].nm); addTail(idx, cands[0].r, ln, cands[0].nm, 0); }
        else {   // 種目20を超えた：数値も一緒に limit の中へ（行の文字は limit の text に全部ある）
          cands[0].r.chunks.forEach(function (c) { if (c.paren == null) cur.pend.parsed.sets.push(c.set); });
        }
        continue;
      }
      if (cands.length > 1) { pend({ kind: 'line', lines: [ln], text: otext }); cur = null; continue; }   // どちらの名前か決めない

      //   設計102 M9：一覧の名前＋空白＋言葉（器具・やり方）＋セット（ヒップスラスト 赤チューブ 30×20・ラットプルダウン マグ中 下制意識25×20）。
      //     言葉はその種目のメモの提案・セットはその種目・後ろの文はセットのメモの提案（G2・G3 と同じ）。名前がちょうど1つに決まるときだけ
      var g9 = [];
      autoLong.forEach(function (a) {
        if (body.indexOf(a.n) !== 0 || !/\s/.test(body.charAt(a.n.length))) return;
        var rest = body.slice(a.n.length), rn = memoNorm(rest), at9 = rn.s.search(/[+]?\d+(?:\.\d+)?\s*(?:kg)?\s*[×x*✕✖]|[×✕✖*]\s*\d/i);
        if (at9 <= 0) return;
        var words = memoSlice(rn, 0, at9);
        if (!words || memoSetish(memoNorm(words).s) || /\d$/.test(words) && !/[°度]$/.test(memoGearText(words))) return;
        var sub = memoNorm(rest.slice(rn.map[at9])), r9 = memoSets(sub.s, newCtx());
        if (r9.chunks.length) g9.push({ a: a, words: words, nm: sub, r: r9 });
      });
      if (g9.length === 1 && !memoQuiet(g9[0].words)) {
        var i9 = newItem(g9[0].a.orig, ln, otext);
        if (i9 >= 0) {
          meta[i9].pend = true; pend({ kind: 'tail', lines: [ln], text: memoGearText(g9[0].words), item: i9, propose: 'exnote' });
          addChunks(i9, g9[0].r.chunks, ln, g9[0].nm); addTail(i9, g9[0].r, ln, g9[0].nm, 0);
        }
        continue;
      }

      //   設計40 G8：箇条書きの行（完全一致の種目でない）は数値・種目として読まない＝直前の種目のメモの候補。★sealed
      if (isBullet) {
        var bp = pend({ kind: 'name', lines: [ln], text: otext, parsed: { exercise: body, sets: [] }, candidates: [] });
        linkPrev(bp);
        bp.candidates = candidatesOf(body);
        if ((bp.after != null || bp.prevPend != null) && !memoQuiet(body)) bp.propose = 'exnote';
        cur = { pend: bp, sealed: true };
        continue;
      }

      //   設計40 G4：autoKnown の名前＋空白＋文（数値なし）＝種目と、その種目のメモの候補（ベンチプレス　パワーフォームで）
      var g4 = [];
      autoLong.forEach(function (a) {
        if (body.indexOf(a.n) !== 0 || !/\s/.test(body.charAt(a.n.length))) return;
        var rest = body.slice(a.n.length).trim();
        if (rest && !memoSetish(memoNorm(rest).s)) g4.push({ a: a, rest: rest });
      });
      if (g4.length === 1) {
        var gi = newItem(g4[0].a.orig, ln, otext);
        if (gi >= 0) { var gp = pend({ kind: 'tail', lines: [ln], text: g4[0].rest, item: gi }); if (!memoQuiet(g4[0].rest)) gp.propose = 'exnote'; }
        continue;
      }

      //   一致しない名前＋空白＋数値（autoKnown が空のときの「スクワット 50×10」等）：名前の決定待ちにし、数値は下見に入れる
      var split = null;
      for (var sp = body.indexOf(' '); sp > 0 && !split; sp = body.indexOf(' ', sp + 1)) {
        var pre = body.slice(0, sp), rr2 = memoSets(memoNorm(body.slice(sp + 1)).s, newCtx());
        if (!memoSetish(pre) && memoFull(rr2)) split = { name: pre, r: rr2 };
      }
      //   設計40：名前と数値が空白なしで続く形（インクラインスミスベンチ20×10トップで…）。数字の直前で切る。読めない残りは別の決定待ち（I64）
      var dg = split ? -1 : body.search(/\d/), splitTail = null;
      //   設計102 M6：名前の後ろの矢印（スミススクワット →40×10）は区切り・M2：名前に続く ×20（重さの無いセット）は × の前で切る
      if (dg >= 2 && /[×✕✖*]\s*$/.test(body.slice(0, dg)) && !memoSetish(body.slice(0, dg).replace(/[×✕✖*]\s*$/, ''))) dg = body.slice(0, dg).search(/[×✕✖*]\s*$/);
      if (dg >= 2 && !memoSetish(body.slice(0, dg)) && !/[×✕✖*xX+]\s*$/.test(body.slice(0, dg))) {
        var snm = memoNorm(body.slice(dg)), rr3 = memoSets(snm.s, newCtx());
        if (rr3.chunks.length && rr3.chunks.every(function (c) { return c.paren == null; })) {
          split = { name: body.slice(0, dg).replace(/\s*(?:→|->)\s*$/, '').trim(), r: rr3 };
          if (rr3.tailAt >= 0) splitTail = memoSlice(snm, rr3.tailAt) || null;
        }
      }
      //   数値を書こうとしたが文法に合わない行（50×10×3・20回・60秒・50キロ10回・12.34×10・名前と数値がつながる形）
      if (!split && memoSetish(s)) {
        if (cur && cur.sealed) { pend({ kind: 'line', lines: [ln], text: otext }); continue; }   // 設計40 sealed
        if (/^\s*\d/.test(s) && cur) {
          //   ★決定待ちのかたまりに混ぜない：混ぜると「種目にする」を選んだときに黙って消える（I64・関門② 画面担当の指摘）
          if (cur.pend) pend({ kind: 'line', lines: [ln], text: otext, follow: res.pending.indexOf(cur.pend) });
          else {
            meta[cur.item].pend = true;
            var lp6 = pend({ kind: 'line', lines: [ln], text: otext, item: cur.item });
            if (MEMO_R6.test(s)) lp6.propose = 'exnote';   // 設計41 R6
          }
        } else {
          pend({ kind: 'line', lines: [ln], text: otext });
          if (!/^\s*\d/.test(s)) cur = null;   // 「名前＋数値」の行は前の種目に続けない（どの種目か分からない）
        }
        continue;
      }

      //   設計102 N11：数字の無い行の「片仮名の名前＋空白＋言葉」（ブックオープニング 胸が伸びる）＝名前の決定待ち＋言葉はその種目のメモの提案
      var n11 = null;
      if (!split && !isBullet && E.first && !/\d/.test(body) && !memoQuiet(body)) { var m11 = /^([ァ-ヺー]{3,})\s+(\S.*)$/.exec(body.normalize('NFKC')); if (m11) n11 = { name: m11[1], note: m11[2].trim() }; }
      //   それ以外は全部、決定待ちの名前（健康の文を含む）
      var p = pend({ kind: 'name', lines: [ln], text: otext, parsed: { exercise: split ? split.name : n11 ? n11.name : body, sets: [] }, candidates: [] });
      if (!split) linkPrev(p);
      //   設計40 G11：直前の種目（か名前の決定待ち）の下の「文」は、その種目のメモを提案する。短い名詞（新しい種目かもしれない）には付けない
      if (!split && !n11 && (p.after != null || p.prevPend != null) && !memoQuiet(body) && (/\s/.test(body) || body.length > 15 || MEMO_NOTE_END.test(body))) p.propose = 'exnote';
      //   設計41 R3：行の途中（先頭でない）に登録済みの種目名がちょうど1つ・1回だけある文（数字なし）。カードで「その種目にして文をメモに」を選べる。
      //     ★直前の種目のメモの提案は外す（一括の計画で別の種目のメモにしない・I71）。held の名前は候補にしない
      if (!split && !n11 && !isBullet && !/\d/.test(body) && !memoQuiet(body) && !held.some(function (a) { return body.indexOf(a.n) >= 0; })) {
        var r3 = auto.filter(function (a) { var at = body.indexOf(a.n); return at > 0 && body.indexOf(a.n, at + 1) < 0; });
        //   長い名前に含まれる短い名前（ベンチプレスの中のベンチ）は数えない
        r3 = r3.filter(function (a) { return !r3.some(function (b) { return b !== a && b.n.length > a.n.length && b.n.indexOf(a.n) >= 0 && body.indexOf(b.n) >= 0; }); });
        if (r3.length === 1 && !auto.some(function (a) { return body.indexOf(a.n) === 0; })) { p.r3 = r3[0].orig; delete p.propose; }
      }
      if (split) split.r.chunks.forEach(function (c) { if (c.paren == null) p.parsed.sets.push(c.set); });
      //   設計102 M9：名前に続けて書いた器具・やり方（ラットプルマグ中・クラムシェル赤チューブ）は名前から外し、その種目のメモの提案に
      //     名前に空白があれば最初のかたまりだけを見る（ラットプルマグ中 下制意識＝名前「ラットプル」・メモ「マグ中 下制意識」）
      var gs = null;
      if (split && !memoQuiet(split.name)) {
        var gw = String(p.parsed.exercise).split(/\s+/), g0 = gw.length > 1 ? memoGearSplit(gw[0]) : null;
        gs = g0 ? { name: g0.name, gear: [g0.gear].concat(gw.slice(1)).join(' ') } : memoGearSplit(p.parsed.exercise);
      }
      if (gs) p.parsed.exercise = gs.name;
      p.candidates = candidatesOf(p.parsed.exercise);
      cur = { pend: p };
      if (n11) pend({ kind: 'name', lines: [ln], text: n11.note, parsed: { exercise: n11.note, sets: [] }, candidates: [], prevPend: res.pending.indexOf(p), note: n11.note, propose: 'exnote' });
      if (gs) pend({ kind: 'name', lines: [ln], text: gs.gear, parsed: { exercise: gs.gear, sets: [] }, candidates: [], prevPend: res.pending.indexOf(p), note: gs.gear, propose: 'exnote' });
      var spl = split ? split.r.chunks[split.r.chunks.length - 1] : null;
      if (splitTail && spl && spl.paren == null && !memoSetish(memoNorm(splitTail).s) && !memoQuiet(splitTail)) {
        //   設計102 M12：名前＋数値の後ろの言葉（20×10 ポーズ1秒）＝そのセットのメモの提案（名前を種目にして入ったときだけ選べる）
        pend({ kind: 'tail', lines: [ln], text: splitTail, setSq: spl.set.sq, propose: 'setnote' });
      } else if (splitTail) {   // 名前＋数値の後ろの文：その名前を種目にしたら、その種目のメモにできる（prevPend）
        var stp = pend({ kind: 'name', lines: [ln], text: splitTail, parsed: { exercise: splitTail, sets: [] }, candidates: [], prevPend: res.pending.indexOf(p), note: splitTail });
        if (!memoQuiet(splitTail)) stp.propose = 'exnote';
      }
    }

    //   数字の無い種目＝セットが0で、決定待ちも付いていない種目だけ
    res.items.forEach(function (it, j) { it.doneOnly = it.sets.length === 0 && !meta[j].pend; });
    return res;
  }
  // ［memo-parse ここまで］

  //   休憩タイマー（端末内だけ・記録しない・1つだけ・終了予定の時刻から残りを出す）
  var rest = { endAt: 0, iv: null, box: null, buzzed: false, ac: null };
  //   iPhone はウェブの画面から振動できない（Safari・LINE の中のブラウザとも）。気づけるように音と点滅を足す
  function restSound() { try { return localStorage.getItem('karte_rest_sound') !== 'off'; } catch (e) { return true; } }
  function audioUnlock() {   // ✓を押した（＝利用者の操作の）瞬間に用意しておかないと、iPhone は後から音を出せない
    if (!restSound()) return;
    try { var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; if (!rest.ac) rest.ac = new AC(); if (rest.ac.state === 'suspended') rest.ac.resume(); } catch (e) {}
  }
  function beep() {
    if (!restSound() || !rest.ac) return;
    try {
      [0, 0.35, 0.7].forEach(function (t) {
        var o = rest.ac.createOscillator(), g = rest.ac.createGain();
        o.type = 'sine'; o.frequency.value = 880; o.connect(g); g.connect(rest.ac.destination);
        var s0 = rest.ac.currentTime + t; g.gain.setValueAtTime(0.0001, s0); g.gain.exponentialRampToValueAtTime(0.4, s0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s0 + 0.25);
        o.start(s0); o.stop(s0 + 0.27);
      });
    } catch (e) {}
  }
  //   休憩の秒数は種目ごと（2026-11-05 オーナー：種目で休憩を変える）。選べるのは 15・30・60・90 秒、基本は 60 秒。
  //   種目名ごとに端末へ覚える（次にその種目を足したら同じ秒数）。記録には保存しない（従来どおり）
  var REST_CHOICES = [15, 30, 60, 90], REST_DEFAULT = 60;
  function restMap() { try { var m = JSON.parse(localStorage.getItem('karte_rest_ex') || '{}'); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; } }
  function restSecondsFor(ex) { var v = Number(restMap()[String(ex || '')]); return REST_CHOICES.indexOf(v) >= 0 ? v : REST_DEFAULT; }
  function setRestSecondsFor(ex, v) { if (REST_CHOICES.indexOf(Number(v)) < 0) return; var m = restMap(); m[String(ex || '')] = Number(v); try { localStorage.setItem('karte_rest_ex', JSON.stringify(m)); } catch (e) {} }
  //   休憩タイマーを使うか（端末に覚える・既定はあり＝今までの動き・2026-11-06 オーナー）。なしなら✓で数えず、帯も秒数・終了音の行も出さない
  //   2026-11-25 オーナー：画面をシンプルにするため休憩タイマーは一旦出さない（切り替えの行も・✓で数えるのも・種目ごとの秒数も）。
  //     戻すときは REST_UI を true にするだけ（端末に覚えた あり／なし はそのまま残している）
  //   2026-12-08 オーナー決定（設計93）：戻す。帯はキーパッドの上（.k-kpdock の中）・±15秒・スキップ。隠すときは既定を偽に戻す（検査は __KARTE_REST_UI=false で隠れた形も守る）
  var REST_UI = !(typeof window !== 'undefined' && window.__KARTE_REST_UI === false);
  function restOn() { if (!REST_UI) return false; try { return localStorage.getItem('karte_rest_on') !== 'off'; } catch (e) { return true; } }
  function setRestOn(on) { try { localStorage.setItem('karte_rest_on', on ? 'on' : 'off'); } catch (e) {} if (!on) restStop(); }
  function restStart(sec) {
    if (!restOn()) { restStop(); return; }   // ★二重の守り：呼ぶ側が止め忘れても数えない
    rest.sec = REST_CHOICES.indexOf(Number(sec)) >= 0 ? Number(sec) : REST_DEFAULT;
    rest.endAt = Date.now() + rest.sec * 1000; rest.buzzed = false; audioUnlock();
    if (rest.box) rest.box.classList.remove('k-rest-done');
    if (rest.iv) clearInterval(rest.iv);
    rest.iv = setInterval(restTick, 500); restTick();
  }
  // ---------------------------------------------------------------- 設計53：種目の順番を「≡ つまみ」で入れ替える
  //   ★2026-12-03（D6）から記録の画面はつまみを出さず、行の長押し（lpBind）だけ。つまみは AI の確認画面に残る（スクロールを止めるのはつまみの上だけ＝touch-action:none）
  //   ★軽く押す（6px 未満）と「上へ／下へ」が出る・矢印キーでも動く＝支援技術・ドラッグが動かない端末の代わり
  function moveIndex(arr, from, to) {
    var a = (arr || []).slice();
    if (!(from >= 0 && from < a.length && to >= 0 && to < a.length) || from === to) return a;
    var x = a.splice(from, 1)[0];
    a.splice(to, 0, x);
    return a;
  }
  //   添字の付け替え（並べ替えの前の添字 i → 後の添字）
  function movedIndex(i, from, to) {
    if (i === from) return to;
    if (from < to && i > from && i <= to) return i - 1;
    if (from > to && i >= to && i < from) return i + 1;
    return i;
  }
  var GRIP_MOVE_PX = 6, GRIP_EDGE_PX = 56;
  //   設計97（2026-12-10 オーナー決定）：記録の画面の作り。'single'＝全部の種目を1枚に縦に並べる（Hevy の寸法）／'pages'＝一覧 ⇄ 種目のページ（設計81・2026-12-09b の形）。
  //     ★戻すときはこの1行の 'single' を 'pages' にするだけ（端末ごとの切り替えは作らない）。window.__KARTE_TR_LAYOUT は検査用の上書き（REST_UI と同じ作り）
  var TR_LAYOUT = 'single';
  if (typeof window !== 'undefined' && (window.__KARTE_TR_LAYOUT === 'pages' || window.__KARTE_TR_LAYOUT === 'single')) TR_LAYOUT = window.__KARTE_TR_LAYOUT;
  var TR_GRIP_HANDLE = false;   // D6：記録の画面の ≡ つまみは出さない（2026-12-03 オーナー：長押しだけで並べ替える）。戻すときはこの1行を true にする（AI の確認画面のつまみは別）
  var gripDrag = null;   // 動かしている途中のつまみ（同時に1つ）。保存の入口で捨てる（関門① 2）
  function gripCancel() { lpCancel(); if (gripDrag) { var g = gripDrag; gripDrag = null; g.end(false); } }
  /**
   * 並べ替えのドラッグを始める（つまみ≡ と D6 の長押しで同じ仕組み）。b＝指を捕まえる要素（つまみ／長押しした行）
   *   lifted＝真なら始めた時点で行を浮かせる（長押し）。偽なら GRIP_MOVE_PX 動いてから浮かせる（つまみ・軽く押すと上へ／下へ）
   *   ★押している間はページを縦に動かさない（touchmove を止める＝長押しで浮いた行が指に付く。つまみは touch-action:none で元から動かない）
   */
  function gripBegin(o, b, e, lifted) {
    var rows = o.rows(), row = rows[o.index], y0 = e.clientY, moved = false, to = o.index, raf = 0, lastY = e.clientY, pid = e.pointerId;
    var ctx0 = o.ctx ? o.ctx() : null;   // ★始めたときの画面・配列（落とすときに同じかを確かめる＝関門② 1 の二重の守り）
    if (!row) return;
    var sc = o.scroller, scroll0 = sc ? sc.scrollTop : 0;
    function lift() { moved = true; try { if (document.activeElement && document.activeElement !== b) document.activeElement.blur(); } catch (x) {} row.style.position = 'relative'; row.style.zIndex = '5'; row.style.boxShadow = '0 6px 18px rgba(0,0,0,.18)'; }
    function place(y) {
      var dy = y - y0 + ((sc ? sc.scrollTop : 0) - scroll0);
      row.style.transform = 'translateY(' + dy + 'px)';
      var n = 0;
      rows.forEach(function (r, i) { if (i === o.index) return; var rc = r.getBoundingClientRect(); if (y > rc.top + rc.height / 2) n++; r.style.outline = ''; });
      to = n;
      var tgt = rows.filter(function (r, i) { return i !== o.index; })[Math.min(n, rows.length - 2)];
      if (tgt) tgt.style.outline = '2px dashed var(--k-acc)';
    }
    function edge() {
      raf = 0;
      if (!gripDrag || !moved || !sc) return;
      var rc = sc.getBoundingClientRect(), d = lastY < rc.top + GRIP_EDGE_PX ? -8 : lastY > rc.bottom - GRIP_EDGE_PX ? 8 : 0;
      if (d) { sc.scrollTop += d; place(lastY); raf = (window.requestAnimationFrame || setTimeout)(edge); }
    }
    function mv(ev) {
      if (!gripDrag || gripDrag.btn !== b) return;
      lastY = ev.clientY;
      if (!moved && Math.abs(ev.clientY - y0) < GRIP_MOVE_PX) return;
      if (!moved) lift();
      place(ev.clientY);
      if (!raf) raf = (window.requestAnimationFrame || setTimeout)(edge);
    }
    function tm(ev) { if (gripDrag && gripDrag.btn === b) { try { ev.preventDefault(); } catch (x) {} } }
    function up() { if (gripDrag && gripDrag.btn === b) { gripDrag = null; end(true); } }
    function cancel() { if (gripDrag && gripDrag.btn === b) { gripDrag = null; end(false); } }
    function end(apply) {
      b.removeEventListener('pointermove', mv); b.removeEventListener('pointerup', up); b.removeEventListener('pointercancel', cancel);
      document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('touchmove', tm, { passive: false });
      try { if (pid != null && b.releasePointerCapture) b.releasePointerCapture(pid); } catch (x) {}
      rows.forEach(function (r) { r.style.outline = ''; });
      row.style.transform = ''; row.style.zIndex = ''; row.style.boxShadow = ''; row.style.position = '';
      if (!apply) return;
      //   ★画面を離れた・描き直した・配列が替わった・別のお客様＝何もしない
      if (!b.isConnected) return;
      if (ctx0) { var c1 = o.ctx(); if (!c1 || c1.items !== ctx0.items || c1.cid !== ctx0.cid) return; }
      if (!moved) { o.onTap(); return; }
      if (to !== o.index && o.canMove()) o.onMove(o.index, to, false);   // ★保存の送信中などは配列を変えない
    }
    gripDrag = { btn: b, end: end };
    if (lifted) lift();
    try { if (pid != null) b.setPointerCapture(pid); } catch (x) {}
    b.addEventListener('pointermove', mv); b.addEventListener('pointerup', up); b.addEventListener('pointercancel', cancel);
    document.addEventListener('pointermove', mv); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', cancel);
    document.addEventListener('touchmove', tm, { passive: false });
  }
  //   ---- D6（2026-12-03）：種目の行を長押しすると浮いて指で動かせる（中身は gripBegin＝つまみと同じ・GRIP_EDGE_PX の自動の送りも同じ）
  //     ★長押しを始めない所：入力欄・選ぶ欄・リンク・行を開く／閉じる以外のボタン（つまみ・外す・✓・✎ 等）・セットの行・セットを足す行・メモの欄・上へ／下へ
  //     ★押している間に LP_SLOP_PX より動いた・画面が動いた・指を離した＝スクロールか軽く押した（始めない）。動かなかったら LP_MS で浮かせる
  //     ★iPhone の長押しの文字選択・メニューは、行の CSS（.k-lprow）と contextmenu・selectstart で止める（入力欄は止めない）
  var LP_MS = 450, LP_SLOP_PX = 8;
  var lpArm = null;   // 長押しを待っている途中（同時に1つ）
  function lpCancel() { if (lpArm) { var a = lpArm; lpArm = null; a.off(); } }
  function lpSkip(t, rowEl) {
    for (var n = t; n && n !== rowEl; n = n.parentNode) {
      if (n.nodeType !== 1) continue;
      var tg = n.tagName, cl = n.classList;
      if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT' || tg === 'A' || tg === 'LABEL' || n.isContentEditable) return true;
      if (tg === 'BUTTON' && !(cl && (cl.contains('k-excard') || cl.contains('k-excol') || cl.contains('k-exhead') || cl.contains('k-exrest')))) return true;   // 設計79：見出しの部位・⌄ の部分も長押しできる（⇄ は始めない）
      if (cl && (cl.contains('k-fuda') || cl.contains('k-fzx') || cl.contains('k-fzs') || cl.contains('k-fbin') || cl.contains('k-nmedit'))) return true;   // 設計104・105（名前の書き換えの欄と候補）：札と置き場では並べ替えを始めない
      if (cl && (cl.contains('k-setrow') || cl.contains('k-addrow') || cl.contains('k-setnote') || cl.contains('k-gripud') || cl.contains('k-undo') || cl.contains('k-restbar') || cl.contains('k-regcard'))) return true;
    }
    return false;
  }
  function lpSwallowClick(box) {
    //   浮かせた行から指を離した直後の click（行を開く／閉じるボタンに届く）を1回だけ捨てる＝開閉しない
    //   ★指を離した時点から 350ms・並べ替えの一覧（box）の中の click だけ（保存など他の所は捨てない）
    function h(ev) { if (!box || !box.contains(ev.target)) return; off(); try { ev.preventDefault(); ev.stopPropagation(); } catch (x) {} }
    function off() { document.removeEventListener('click', h, true); }
    document.addEventListener('click', h, true);
    setTimeout(off, 350);
  }
  function lpBind(rowEl, o) {
    rowEl.classList.add('k-lprow');
    rowEl.addEventListener('contextmenu', function (e) { if (!lpSkip(e.target, rowEl)) { try { e.preventDefault(); } catch (x) {} } });
    rowEl.addEventListener('selectstart', function (e) { if (!lpSkip(e.target, rowEl)) { try { e.preventDefault(); } catch (x) {} } });
    //   ★関門②：touchmove を止める受け口は指が触れる前から行に置く（触れた後に足した受け口では、ブラウザがスクロールを先に決めて止められず pointercancel になる）。
    //     止めるのは、この行が浮いている間だけ（待っている間・浮いていない行は止めない＝スクロールのまま）
    rowEl.addEventListener('touchmove', function (e) { if (gripDrag && gripDrag.btn === rowEl) { try { e.preventDefault(); } catch (x) {} } }, { passive: false });
    rowEl.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button > 0) return;
      if (gripDrag || lpArm || !o.canMove() || lpSkip(e.target, rowEl)) return;
      //   ★ここでは preventDefault しない（そのまま縦に動かせばスクロールになる）
      var x0 = e.clientX || 0, y0 = e.clientY, pid = e.pointerId, sc = o.scroller, s0 = sc ? sc.scrollTop : 0;
      var arm = { t: 0, off: off };
      function off() {
        clearTimeout(arm.t);
        document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', off); document.removeEventListener('pointercancel', off);
        if (sc) sc.removeEventListener('scroll', onSc);
        if (lpArm === arm) lpArm = null;
      }
      function mv(ev) { if (Math.abs(ev.clientY - y0) > LP_SLOP_PX || Math.abs((ev.clientX || 0) - x0) > LP_SLOP_PX) off(); }
      function onSc() { if (Math.abs(sc.scrollTop - s0) > 2) off(); }
      arm.t = setTimeout(function () {
        off();
        if (!rowEl.isConnected || gripDrag || !o.canMove()) return;
        try { if (navigator.vibrate) navigator.vibrate(10); } catch (x) {}
        var box = rowEl.parentNode;
        gripBegin(o, rowEl, { clientY: y0, pointerId: pid }, true);
        if (gripDrag && gripDrag.btn === rowEl) {
          //   指を離した（capture＝gripBegin の up より先）ときだけ、直後の click を捨てる準備をする。途中で捨てた（保存・画面移動）なら何もしない
          var off0 = function () { document.removeEventListener('pointerup', up0, true); document.removeEventListener('pointercancel', off0, true); };
          var up0 = function () { off0(); if (gripDrag && gripDrag.btn === rowEl) lpSwallowClick(box); };
          document.addEventListener('pointerup', up0, true);
          document.addEventListener('pointercancel', off0, true);   // 関門②：取り消しでも残さない
          var end0 = gripDrag.end; gripDrag.end = function (apply) { off0(); end0(apply); };   // 保存・画面移動で捨てたときも外す
        }
      }, LP_MS);
      lpArm = arm;
      document.addEventListener('pointermove', mv); document.addEventListener('pointerup', off); document.addEventListener('pointercancel', off);
      if (sc) sc.addEventListener('scroll', onSc, { passive: true });
    });
  }
  /**
   * つまみ（≡）を作る。o = { label, index, count, rows()（並びの行の要素・同じ順）, canMove()（偽なら動かさない）, onMove(from, to), onTap(), scroller }
   *   ドラッグの間は描き直さない（入力欄を作り直さない）。落としたときだけ onMove を呼ぶ
   */
  function makeGrip(o) {
    var b = el('button', { type: 'button', class: 'k-grip', 'data-idx': String(o.index), 'aria-label': o.label + 'の順番を変える（上下の矢印キーでも動かせます）', 'data-nodirty': '1',
      style: 'min-width:44px;min-height:44px;flex:none;border:0;border-radius:10px;background:transparent;color:#8692a6;font-size:18px;line-height:1;touch-action:none;user-select:none;-webkit-user-select:none;cursor:grab;', text: '≡' });
    b.onkeydown = function (e) {
      var k = e.key, to = k === 'ArrowUp' ? o.index - 1 : k === 'ArrowDown' ? o.index + 1 : null;
      if (to == null) return;
      e.preventDefault();
      if (to < 0 || to >= o.count || !o.canMove()) return;
      o.onMove(o.index, to, true);
    };
    b.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button > 0) return;
      if (!o.canMove() || gripDrag) return;
      try { e.preventDefault(); } catch (x) {}
      gripBegin(o, b, e, false);
    });
    return b;
  }
  //   軽く押したときに出す「上へ／下へ」（各 44px）
  function gripUpDown(label, index, count, onMove) {
    function bt(t, to, cls) { var x = el('button', { type: 'button', class: 'k-btn out small ' + cls, style: 'min-height:44px;margin:0;flex:1;', text: t, onclick: function () { onMove(index, to, true); } }); if (to < 0 || to >= count) { x.disabled = true; x.setAttribute('aria-disabled', 'true'); } return x; }
    return el('div', { class: 'k-gripud', style: 'display:flex;gap:12px;margin:4px 0 8px;' }, [bt('上へ', index - 1, 'k-gripup'), bt('下へ', index + 1, 'k-gripdown')]);
  }
  //   種目・セットを消したとき、帯の位置（何番目の種目の何セット目）を詰める。休憩中のそれ自体を消したら止める（関門②）
  function restShift(ei, si) {
    var p = rest.pos; if (!p) return;
    if (si == null) { if (p.ei === ei) restStop(); else if (p.ei > ei) p.ei--; return; }
    if (p.ei !== ei) return;
    if (p.si === si) restStop(); else if (p.si > si) p.si--;
  }
  function restStop() { rest.endAt = 0; rest.pos = null; if (rest.iv) clearInterval(rest.iv); rest.iv = null; if (rest.box) restTick(); }
  //   設計93：±15秒は終了予定の時刻だけを動かす（覚えた秒数は変えない）。−で今より前＝おわり。おわってから＋＝今から15秒
  function restAdj(d) {
    if (!rest.endAt) return;
    var now = Date.now();
    if (rest.buzzed) { if (d < 0) return; rest.endAt = now + d * 1000; rest.buzzed = false; if (rest.box) rest.box.classList.remove('k-rest-done'); }
    else rest.endAt = Math.max(now, rest.endAt + d * 1000);
    if (!rest.iv) rest.iv = setInterval(restTick, 500);
    restTick();
  }
  function restTick() {
    if (!rest.box || !rest.box.isConnected) { if (rest.iv) clearInterval(rest.iv); rest.iv = null; return; }   // 画面から外れたら止める（戻ったら trainingForm が続きを始める）
    var b = rest.box, left = Math.ceil((rest.endAt - Date.now()) / 1000);
    if (!rest.endAt) { b.innerHTML = ''; b._k = null; b.style.display = 'none'; if (kp.dock) kpPlace(); return; }
    //   ★中身は1回だけ作り、毎回は文字だけ書き換える（押している途中のボタンを作り直さない）
    if (!b._k) {
      function keep(e) { e.preventDefault(); }   // キーパッドの欄のフォーカスを奪わない
      function bt(t, lab, fn, cls) { return el('button', { type: 'button', class: 'k-btn out small k-restbtn' + (cls ? ' ' + cls : ''), 'aria-label': lab, 'data-nodirty': '1', onpointerdown: keep, onmousedown: keep, onclick: fn, text: t }); }
      var tm = el('span', { class: 'k-resttime' }), lb = el('span', { class: 'k-restlbl' }), bar = el('span', { class: 'k-restprog' }, [el('i')]);
      var minus = bt('−15秒', '休憩を15秒短く', function () { restAdj(-15); }, 'k-restminus');
      var plus = bt('＋15秒', '休憩を15秒長く', function () { restAdj(15); }, 'k-restplus');
      var skip = bt('スキップ', '休憩をやめる', restStop, 'k-restskip');
      b.innerHTML = '';
      b.appendChild(tm); b.appendChild(el('span', { class: 'k-restmid' }, [lb, bar])); b.appendChild(minus); b.appendChild(plus); b.appendChild(skip);
      b._k = { tm: tm, lb: lb, bar: bar, minus: minus, skip: skip };
    }
    var k = b._k, was = b.style.display;
    b.style.display = '';
    b.setAttribute('data-rest-ei', rest.pos ? String(rest.pos.ei) : ''); b.setAttribute('data-rest-si', rest.pos ? String(rest.pos.si) : '');   // 設計93：帯は下の箱。どの種目の休憩か（論理の位置）は印で持つ（検査・読み上げの外）
    k.lb.textContent = '休憩 ' + (rest.sec || REST_DEFAULT) + '秒';
    if (left <= 0) {
      k.tm.textContent = '休憩おわり'; k.minus.disabled = true; k.skip.textContent = '閉じる';
      k.bar.firstChild.style.width = '0%';
      if (!rest.buzzed) {
        rest.buzzed = true;
        //   長めの振動（Android）：0.6秒×3回（間を入れて約2.2秒）
        try { if (navigator.vibrate) navigator.vibrate([600, 200, 600, 200, 600]); } catch (e) {}
        beep();
        b.classList.add('k-rest-done');
      }
      if (rest.iv) { clearInterval(rest.iv); rest.iv = null; }   // 「休憩おわり」は次の回数の確定か「閉じる」まで残す
    } else {
      k.tm.textContent = '休憩 ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'); k.minus.disabled = false; k.skip.textContent = 'スキップ';
      k.bar.firstChild.style.width = Math.max(0, Math.min(100, Math.round(left * 100 / Math.max(rest.sec || REST_DEFAULT, left)))) + '%';
    }
    if (was === 'none' && kp.dock) kpPlace();
  }

  function tabTraining(box, draft) {
    purgeTrDrafts();
    var viaNav = nav.restoring;   // ★戻る・進むで来たか（open の中で同期に読む）。戻ってきたときに途中の記録を自動で開き直すと、記録の画面から出られなくなる
    box.appendChild(msg('読み込み中…'));
    var askedFor = cur.customerId;
    //   共有の種目の一覧（部位つき）も一緒に読む。読めなければ（古い Worker・失敗）固定の種目と名前からの推定だけで続ける
    var exP = kRead('k_exercises', {}).then(function (x) { return x; }, function () { return null; });
    Promise.all([kRead('k_training', { customerId: cur.customerId }), exP]).then(function (rr) {
      var r = rr[0], ex = rr[1];
      if (ex && ex.success && Array.isArray(ex.exercises)) {
        var m = {};
        ex.exercises.forEach(function (e) { if (e && typeof e.name === 'string' && e.name) m[e.name] = (typeof e.part === 'string' ? e.part : null); });
        exMaster = m; exTruncated = ex.truncated === true;
      }
      if (cur.customerId !== askedFor || cur.tab !== 'training') return;   // ★頼んだ顧客＝いまの顧客のときだけ
      box.innerHTML = '';
      if (!r || !r.success) { cur.wantDayView = null; box.appendChild(msg(errText(r), true)); return; }
      cur.trSchema = r.karteSchema;   // 指導メモのタグを送ってよいか（今日の記録の中の指導メモ）
      cur.noteOkKey = r.noteOk === true;   // 設計103
      cur.zeroRep = r.zeroRep === true;   // 設計105
      cur.sessionSummary = r.sessionSummary === true;   // 設計111：［お客様に送る］を出すか（古い Worker は鍵が無い＝偽）
      cur.summaryNote = r.summaryNote === true;   // 設計111 改訂4：まとめに「お客様へ」が載るか（偽・鍵なし＝保存の前に一言を問わない）
      cur.setNoteMember = r.setNoteMember === true;   // 設計78：いま書くセットのメモ・種目のメモが（公開されたら）お客様に見えるか。古い Worker は鍵が無い＝偽
      cur.exNote = r.exNote === true;   // 設計67：数字の無い種目のメモを Worker が受けるか（トレーナーごとの受付と同じ判定）
      cur.exNoteAll = r.exNoteAll === true;   // 設計104：数字のある種目の種目のメモも受けるか
      cur.aiDraft = r.aiDraft === true;   // 設計39：AI の振り分けのボタンを出すか（Worker の切替が開き鍵があるときだけ真）
      cur.aiConsent = typeof r.aiConsent === 'string' ? r.aiConsent : 'unknown';   // 設計44：その会員の録音・AI の同意（画面の補助。関門は Worker）
      cur.trEdit = r.trainingEdit === true;   // 設計58：［編集］を出すか（Worker の切替。古い Worker は鍵が無い＝出さない）
      var sessions = r.sessions || [];
      trPageState(r, sessions);   // 設計62：もっと前があるか・全期間の集計（古い Worker は鍵が無い＝今までどおり読んだ回の中）
      //   設計58：直す画面（ログインの取り直し・戻る・進むから）
      if (draft && (draft.kind === 'trainingEdit' || (draft.kind === 'sub' && draft.sub === 'tredit'))) { openEditFresh(box, sessions, String(draft.sid || ''), draft.navMode, draft.kind === 'trainingEdit' ? draft.ex : null); return; }   // 設計62：1件読み直してから開く（20回の外の記録・置き換わった記録）
      //   ★今日の記録は専用の画面（2026-11-05 モックどおり）。読み直し後の復元・戻る/進むでも専用画面を開き直す
      if (draft && (draft.kind === 'training' || (draft.kind === 'sub' && draft.sub === 'trform'))) { trainingSub(box, sessions, draft.navMode, draft.kind === 'training' ? draft.ex : null); return; }
      if (draft && draft.kind === 'sub' && draft.sub === 'trpick') { trPickSub(sessions, draft.navMode); return; }
      if (draft && draft.kind === 'sub' && draft.sub === 'trimport') { trImportSub(sessions, draft.navMode); return; }
      if (draft && draft.kind === 'sub' && draft.sub === 'pastimport') { importSub(sessions, draft.navMode); return; }   // 設計62 段3：戻る・進む＝貼った文は持っていない（I63）＝空の欄から   // 戻る・進む：貼った文字は持っていない（I63）＝空の欄から
      var d0 = lsGet(trKey());
      //   ★「途中」は種目が入っている（または送り直し待ち）ときだけ。開いただけの空の下書きで毎回自動で開かない
      if (d0 && !(d0.pending || d0.memoPending || (d0.items || []).length || String(d0.memo || '').trim())) d0 = null;
      box.appendChild(el('button', { class: 'k-btn', text: d0 ? '記録の入力（途中）を開く' : '＋ 今日の記録', onclick: function () { trainingSub(box, sessions); } }));
      if (d0) box.appendChild(el('div', { class: 'k-sub', text: '入力の途中の記録があります' }));
      //   設計58：直しかけがあれば知らせる（自動では開かない）
      var e0 = lsGet(edKey((window.state && state.trainerId) || '', cur.customerId));
      if (e0 && e0.editOf && e0.cid === cur.customerId) box.appendChild(el('button', { type: 'button', class: 'k-btn out k-edresume', text: md(e0.sessionDate) + ' の記録を直している途中です（開く）', onclick: function () { openEditFresh(box, sessions, String(e0.editOf)); } }));
      trainingViews(box, sessions);
      //   設計62 段3：過去分の取り込みの入り口（トレーナー画面だけ・一番下＝日々の記録の操作と取り違えない）
      box.appendChild(el('button', { type: 'button', class: 'k-btn out k-pimp-open', style: 'min-height:44px;margin-top:12px;', text: '過去分の取り込み（スマホのメモから）', onclick: function () { importSub(sessions); } }));
      splitAt(box, box.querySelector(':scope > .k-daycard'));   // 設計74：左＝今日の記録・前回・推移／右＝日別の記録から下（狭い画面では何もしない）
      //   開き直したら入力の途中に戻す（従来どおり）。ただし戻る・進むで来たときは開かない
      if (d0 && !viaNav) trainingSub(box, sessions);
    });
  }

  //   記入の専用画面の見出し（2026-11-05 モック K3/K3b/K5）：ネイビーの帯・戻る・タイトル・小見出し。下のタブとカルテの見出しは隠す
  function entryHead(title, backLabel) {
    var root = cur.root, wrap = root && root.querySelector('.k-wrap');
    if (root) root.classList.add('k-entry');
    cur.sideCtx = null; wide.split = null;   // 設計74：記入の画面に移ったら2列を外す（記録の画面は trainingSub が参照の欄を付け直す）
    if (cur.body && cur.body.classList.contains('k-2col')) cur.body.classList.remove('k-2col');
    var old = root && root.querySelector('.k-entryhead'); if (old) old.remove();
    var subText = el('span', { class: 'k-entrydate', text: cur.name ? cur.name + ' 様' : '' });
    var sub = el('div', { class: 'k-entrysub' }, [subText]);
    var hd = el('div', { class: 'k-entryhead' }, [
      el('button', { type: 'button', class: 'k-back', 'aria-label': backLabel || '前の画面に戻る', text: '←', onclick: function () { goBack(); } }),
      el('div', { class: 'k-entrytext', style: 'flex:1;min-width:0;' }, [el('div', { class: 'k-entrytitle', text: title }), sub])]);
    if (wrap) wrap.insertBefore(hd, wrap.firstChild);
    return { sub: sub, subText: subText };
  }
  var DOW = ['日', '月', '火', '水', '木', '金', '土'];
  //   D10：記録の画面の題名（選んだ日が今日か・日付が読めなければ今日の記録＝今までどおり）
  function trTitle(d) { return (!d || d === today() || !/^\d{4}-\d{2}-\d{2}$/.test(String(d))) ? '今日の記録' : md(d) + ' の記録'; }
  function mdw(d) { var p = String(d || '').split('-'); if (p.length !== 3) return String(d || ''); var t = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); return (+p[1]) + '/' + (+p[2]) + '(' + DOW[t.getUTCDay()] + ')'; }
  //   今日の記録を入れる（専用の画面）：ネイビーの見出し・下のタブは隠す・保存は下に固定（2026-11-05 モック K3）
  function trainingSub(box, sessions, mode, exRestore) {
    navPush({ cid: cur.customerId, tab: 'training', sub: 'trform' }, mode);
    box.innerHTML = '';
    entryHead('今日の記録', 'トレーニングの画面に戻る');   // D10：題名は記録の画面の refreshTop が選んだ日に合わせる（今日の記録／12/1 の記録）
    box.appendChild(trainingForm(sessions, exRestore));
    cur.sideCtx = { box: box, sessions: sessions || [], cid: cur.customerId };   // 設計74：広いときだけ左に参照の欄
    sideEnsure();
  }
  //   設計58：保存した記録を直す（記録の画面を「この日の記録を直す」モードで開く。新しい画面は作らない）
  function trainingEditSub(box, sessions, sid, mode, exRestore, o) {
    navPush({ cid: cur.customerId, tab: 'training', sub: 'tredit', sid: sid }, mode);
    box.innerHTML = '';
    var miss = o && o.miss ? o.miss : null;
    var x = miss ? null : ((sessions || []).filter(function (s) { return String(s.session_id) === String(sid); })[0] || null);
    var tid = String((window.state && state.trainerId) || ''), cid = cur.customerId, cname = cur.name, k = edKey(tid, cid);
    //   設計62 §4-5：読み直しが失敗・たどれないときは「もうありません」と言わない
    if (miss === 'error' || miss === 'broken') {
      entryHead('記録を直す', 'トレーニングの画面に戻る');
      box.appendChild(msg(miss === 'broken' ? '新しい版を確かめられませんでした。開き直して日別の記録で確かめてください。' : '読めませんでした。通信を確かめてもう一度開いてください。', true));
      if (miss === 'error') box.appendChild(el('button', { type: 'button', class: 'k-btn k-edretry', style: 'min-height:44px;', text: 'もう一度読む', onclick: function () { openEditFresh(box, sessions, sid, 'replace', exRestore); } }));
      box.appendChild(el('button', { class: 'k-btn out', text: '日別の記録を見る', onclick: function () { cur.wantDayView = cid; open(cid, cname, 'training', null, 'replace'); } }));
      return;
    }
    if (!x) {
      //   置き換え済み・削除済み（戻る・進む・直しかけの［開く］から）。送らない
      entryHead('記録を直す', 'トレーニングの画面に戻る');
      box.appendChild(msg('この記録はもうありません（直した結果が保存されたか、ほかで消されています）。日別の記録で確かめてください。'));
      var E = lsGet(k);
      if (E && String(E.editOf) === String(sid)) box.appendChild(el('button', { class: 'k-btn out k-danger k-eddiscard', text: '直しかけを破棄する', onclick: function () {
        var cur0 = lsGet(k); if (cur0 && String(cur0.editOf) === String(sid)) edStore(k, null, 'sub');
        open(cid, cname, 'training', null, 'replace');
      } }));
      box.appendChild(el('button', { class: 'k-btn out', text: '日別の記録を見る', onclick: function () { cur.wantDayView = cid; open(cid, cname, 'training', null, 'replace'); } }));
      return;
    }
    entryHead(mdw(x.session_date) + ' の記録を直す', 'トレーニングの画面に戻る');
    if (o && o.note) box.appendChild(el('div', { class: 'k-sub k-edreplaced', style: 'margin:0 0 6px;', text: o.note }));
    box.appendChild(trainingForm(sessions, exRestore, { edit: x }));
  }
  /**
   * 設計62 §4-6（I95）：［編集］を押すたび・直す画面の復元のたびに、その1件を読み直してから開く
   *   置き換わっていれば新しい版で開く（直しかけは捨てる。ただし送り直し待ちがあれば今の流れ＝古い id のまま）
   *   trace：deleted＝もうありません／broken＝確かめられません／読めない・鍵が無い（古い Worker）＝読めませんでした
   */
  function openEditFresh(box, sessions, sid, mode, exRestore) {
    var askedFor = cur.customerId, tid = String((window.state && state.trainerId) || ''), k = edKey(tid, askedFor);
    //   ★関門② 中1：読み直しの途中にもう一度押しても2本目を走らせない（同じ記録）。別の記録を押したら世代を進め、前の応答は捨てる
    if (cur.trEdLoading === askedFor + ':' + sid) return;
    var gen = (cur.trEdGen || 0) + 1; cur.trEdGen = gen; cur.trEdLoading = askedFor + ':' + sid;
    box.innerHTML = ''; box.appendChild(msg('読み込み中…'));
    function done(o, target) {
      if (cur.trEdGen !== gen || cur.tab !== 'training') return;   // 後から押した方・開き直した後が勝つ／別のタブへ移っていたら作らない
      cur.trEdLoading = '';
      if (cur.customerId === askedFor) trainingEditSub(box, sessions, target || sid, mode, exRestore, o);
    }
    kRead('k_training', { customerId: askedFor, sessionId: sid }).then(function (r) {
      if (!r || !r.success || typeof r.trace !== 'string') { done({ miss: 'error' }); return; }
      if (r.extra && r.extra.session_id) {
        var nsid = String(r.extra.session_id), E = lsGet(k);
        if (r.replacedFrom && E && String(E.editOf) === sid && E.pending) { done(null, sid); return; }   // 送り直し待ち：今の流れ（送り直し・結果の確かめ）に任せる
        for (var i = sessions.length - 1; i >= 0; i--) { var si = String(sessions[i].session_id); if (si === sid || si === nsid) sessions.splice(i, 1); }
        sessions.push(r.extra);
        var note = '';
        if (r.replacedFrom) { note = 'ほかで直された新しい版を開きました。'; if (E && String(E.editOf) === sid) edStore(k, null, 'start'); }
        done({ note: note }, nsid);
        return;
      }
      done({ miss: r.trace === 'deleted' ? 'deleted' : (r.trace === 'broken' ? 'broken' : 'error') });
    }, function () { done({ miss: 'error' }); });
  }
  /** 日別の記録の［編集］：別の日の直しかけがあれば片づけてから開く（§4-3） */
  function startEdit(box, sessions, x) {
    var tid = String((window.state && state.trainerId) || ''), cid = cur.customerId, k = edKey(tid, cid);
    var E = lsGet(k);
    if (E && String(E.editOf) !== String(x.session_id)) {
      if (E.pending) { window.alert(md(E.sessionDate) + ' の記録の直しの結果を確かめるまで、ほかの日は直せません。直しかけを開いて確かめてください。'); return; }
      if (!window.confirm(md(E.sessionDate) + ' の直しかけを破棄して、この日を直しますか？')) return;
      edStore(k, null, 'start');
    }
    openEditFresh(box, sessions, String(x.session_id));   // 設計62：一覧に残った古い版のまま開かない
  }

  //   過去の記録から写す（専用の画面・モック K3b）：前回の日を最初から選んでおく＝「写す画面を開く→写す」の2タップで前回から始められる
  //   ★写した結果は端末の下書きに書いてから記録の画面に戻る（下書きの仕組みをそのまま使う）
  function partsOf(sess) { var m = {}, out = []; function add(name) { var pt = partOf(name); if (!m[pt]) { m[pt] = 1; out.push(pt); } } (sess.sets || []).forEach(function (x) { add(x.exercise); }); if (isNewSess(sess)) sess.exercises.forEach(function (x) { if (x && x.exercise) add(x.exercise); }); return out; }
  /**
   * その回の種目のかたまり。groups＝[{ exercise, sets（set_no の順）, doneOnly }]
   *   古い回：今までどおり名前でまとめる（by・order も今までどおり）
   *   新しい回（設計38）：ord ごとのかたまり（exercises の順・同じ名前でも別のかたまり・数字の無い種目もかたまり）
   */
  function exOrder(sess) {
    var by = {}, order = [];
    (sess.sets || []).slice().sort(function (a, b) { return a.set_no - b.set_no; }).forEach(function (x) { if (!by[x.exercise]) { by[x.exercise] = []; order.push(x.exercise); } by[x.exercise].push(x); });
    if (!isNewSess(sess)) return { by: by, order: order, groups: order.map(function (ex) { return { exercise: ex, sets: by[ex], doneOnly: false }; }) };
    var gs = [], byOrd = {};
    sess.exercises.slice().sort(function (a, b) { return a.ord - b.ord; }).forEach(function (x) { var g = { exercise: String(x.exercise), sets: [], doneOnly: x.doneOnly === true, ord: x.ord }; if (x.note) g.note = String(x.note); byOrd[x.ord] = g; gs.push(g); });   // 設計67・設計104：種目のメモ（全部の種目）
    var stray = {};
    (sess.sets || []).slice().sort(function (a, b) { return a.set_no - b.set_no; }).forEach(function (x) {
      var g = byOrd[x.ord];
      if (!g) { g = stray[x.exercise]; if (!g) { g = stray[x.exercise] = { exercise: x.exercise, sets: [], doneOnly: false }; gs.push(g); } }   // 並びの無いセット（起きないはず）も黙って消さない
      g.sets.push(x);
    });
    return { by: by, order: order, groups: gs };
  }
  function copyInto(D, sess, withNums, noMerge) {   // noMerge：設計56 同じ日の複数の記録をまとめて写す＝記録ごとに別の種目として足す（同名でも結合しない）
    var o = exOrder(sess), cut = false;
    if (isNewSess(sess)) {
      //   ★新しい回：写す元の1つの ord ＝ 下書きの1つの種目（同じ名前が下書きにあっても混ぜない・後ろに足す）。
      //     ドロップの形は写す・補助と無理やりは写さない（その日の結果）・数字の無い種目は数字の無い種目のまま
      o.groups.forEach(function (g) {
        if (D.items.length >= 20) { cut = true; return; }
        if (g.doneOnly && !g.sets.length) { D.items.push({ exercise: g.exercise, sets: [], doneOnly: false }); return; }   // 設計67：種目のメモは写さない（セットのメモと同じ＝その日の出来事）
        var sets = [], room = TR_TOTAL - totalSets(D.items);
        g.sets.slice(0, 10).forEach(function (x) {
          var st = withNums ? { w: isBw(x.weight_kg) ? '' : x.weight_kg, r: x.reps } : { w: '', r: '' };
          var ds = withNums && Array.isArray(x.drops) ? x.drops.map(function (d) { return { w: isBw(d.weight_kg) ? '' : d.weight_kg, r: d.reps }; }) : [];
          if (ds.length) st.drops = ds;
          if (1 + ds.length > room) { cut = true; return; }
          room -= 1 + ds.length; sets.push(st);
        });
        if (sets.length < g.sets.length) cut = true;
        if (sets.length) D.items.push({ exercise: g.exercise, sets: sets });
      });
      D.openEi = -1;   // 設計81：写した後は一覧から（記録の画面は開き直すと一覧）
      return cut;
    }
    o.order.forEach(function (ex) {
      var sets = o.by[ex].map(function (x) { return withNums ? { w: isBw(x.weight_kg) ? '' : x.weight_kg, r: x.reps } : { w: '', r: '' }; });   // 自重（0）は空で写す
      var same0 = noMerge ? null : D.items.filter(function (it) { return it.exercise === ex; })[0];   // ★同じ種目は1つにまとめる（1種目10セットまで・関門②）
      if (!same0 && D.items.length >= 20) { cut = true; return; }
      var cap = 10 - (same0 ? same0.sets.length : 0), room = TR_TOTAL - totalSets(D.items);
      var n = Math.min(sets.length, cap, room);
      if (n < sets.length) cut = true;
      if (n <= 0) return;
      if (same0) same0.sets = same0.sets.concat(sets.slice(0, n)); else D.items.push({ exercise: ex, sets: sets.slice(0, n) });
    });
    D.openEi = -1;   // 設計81
    return cut;
  }
  function trPickSub(sessions, mode) {
    navPush({ cid: cur.customerId, tab: 'training', sub: 'trpick' }, mode);
    var box = cur.body; box.innerHTML = '';
    entryHead('過去の記録から写す', '今日の記録に戻る');
    var tid = String((window.state && state.trainerId) || ''), cid = cur.customerId;
    var key = TR_DRAFT_PREFIX + tid + ':' + cid;
    var D = lsGet(key);
    if (D && (D.tid !== tid || D.cid !== cid || D.v !== 1)) D = null;
    if (D && D.pending) { box.appendChild(msg('前回の保存の結果を確かめるまで写せません。今日の記録の画面に戻ってください。', true)); return; }
    var sessionDate = D ? D.sessionDate : today();
    var list0 = (sessions || []).filter(function (x) { return String(x.session_date) < String(sessionDate); }).sort(byNewest).slice(0, 30);   // 記録の日付より前・新しい順に30回まで
    if (!list0.length) { box.appendChild(msg('写せる過去の記録がありません。記録の日付（' + md(sessionDate) + '）より前の記録だけが出ます。')); return; }
    //   設計56：同じ日に何回かに分けて保存した記録は1枚にまとめる（種目は保存した順につなぐ・部位は合わせる・写すときも全部写す）
    var days = [], byDay = {};
    list0.forEach(function (x) { var k = String(x.session_date); if (!byDay[k]) { byDay[k] = { session_date: x.session_date, list: [] }; days.push(byDay[k]); } byDay[k].list.push(x); });
    days.forEach(function (d) { d.list.sort(function (a, b) { return (Number(a.created_at) || 0) - (Number(b.created_at) || 0); }); });
    function dayParts(d) { var out = []; d.list.forEach(function (x) { partsOf(x).forEach(function (pt) { if (out.indexOf(pt) < 0) out.push(pt); }); }); return out; }
    function dayGroups(d) { var out = []; d.list.forEach(function (x) { out = out.concat(exOrder(x).groups); }); return out; }
    var sel = days[0], part = '';
    var chips = el('div', { class: 'k-pills', style: 'gap:6px;' }), info = el('div', { class: 'k-sub' }), cards = el('div', { style: 'display:flex;flex-direction:column;gap:10px;' });
    box.appendChild(chips); box.appendChild(info); box.appendChild(cards);
    var bar = el('div', { class: 'k-savebar' });
    box.appendChild(bar);
    function draw() {
      chips.innerHTML = ''; cards.innerHTML = '';
      var allParts = []; days.forEach(function (x) { dayParts(x).forEach(function (pt) { if (allParts.indexOf(pt) < 0) allParts.push(pt); }); });
      [''].concat(allParts).forEach(function (pt) {
        chips.appendChild(el('button', { type: 'button', class: 'k-pill' + (part === pt ? ' on' : ''), text: pt || 'すべて', onclick: function () { part = pt; var f = shown(); sel = f[0] || null; draw(); } }));
      });
      function shown() { return days.filter(function (x) { return !part || dayParts(x).indexOf(part) >= 0; }); }
      var f = shown();
      info.textContent = (part ? '「' + part + '」の日 ' : '') + f.length + '件（新しい順）';
      f.forEach(function (x) {
        var on = sel === x, o = { groups: dayGroups(x) };
        var kids = [el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;' }, [el('b', { style: 'font-size:15px;', text: mdw(x.session_date) }), on ? el('span', { style: 'font-size:12px;color:var(--k-acc);font-weight:700;', text: '選択中' }) : null]),
          el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' }, dayParts(x).map(function (pt) { return el('span', { class: 'k-tag', text: pt }); }))];
        if (on) kids.push(el('div', { style: 'display:flex;flex-direction:column;gap:4px;font-size:14px;' }, o.groups.map(function (g) {
          return exBlock(g.exercise, g.sets);
        })));
        else kids.push(el('div', { class: 'k-sub', style: 'font-size:13px;', text: o.groups.map(function (g) { return g.exercise; }).join('・') }));
        cards.appendChild(el('button', { type: 'button', 'aria-pressed': on ? 'true' : 'false', class: 'k-card k-pick' + (on ? ' on' : ''), onclick: function () { sel = x; draw(); } }, kids));
      });
      bar.innerHTML = '';
      bar.appendChild(el('div', { class: 'k-grid2' }, [
        el('button', { type: 'button', class: 'k-btn', text: '重量・回数ごと写す', onclick: function () { copy(true); } }),
        el('button', { type: 'button', class: 'k-btn out', text: '種目だけ写す', onclick: function () { copy(false); } })]));
    }
    function copy(withNums) {
      if (!sel) return;
      var T = lsGet(key);
      if (T && (T.tid !== tid || T.cid !== cid || T.v !== 1)) T = null;
      if (T && T.pending) return;
      if (!T) T = { v: 1, tid: tid, cid: cid, sessionDate: sessionDate, items: [], reqId: newReqId(), pending: null, at: Date.now() };
      var cut = false;
      var multi = sel.list.length > 1;   // 関門②：1件だけなら今までどおり（下書きの同名種目にまとめる）
      sel.list.forEach(function (x) { cut = copyInto(T, x, withNums, multi) || cut; });   // 設計56：その日の記録を保存した順に全部写す
      T.at = Date.now();
      if (!lsSet(key, T)) { window.alert('この端末に下書きを残せないため、写せませんでした。'); return; }
      if (cut) window.alert('上限（20種目・1種目10セット・合計60セット）を超える分は写していません。');
      goBack();
    }
    draw();
  }
  // ---------------------------------------------------------------- メモから取り込む（設計38 §5-2・5-3）
  //   ★守ること
  //     ・貼った原文と決定待ちは、この関数の中の変数と画面の要素（メモリ）にだけ置く。localStorage・sessionStorage・送信・console に出さない（I63）
  //     ・この画面からは何も送らない（部位の登録も記録の画面へ回す）＝トークンの取り直しが起きない・原文が退避に乗らない
  //     ・autoKnown と完全一致しない名前・括弧書きは、トレーナーが選ぶまでどこにも入れない（I71）。最近の種目の候補は名前の欄に仮に入れるだけ
  //     ・設計78：✓ はやめた（I57 の「✓ を外して入れる」は無くなった）
  var trImportMsg = null;   // 取り込んだ直後に記録の画面の上に出す1行（件数だけ・メモリだけ）
  var IMP_KIND = { name: '種目名の確かめが必要です', line: '読めなかった行', paren: '括弧書きのあるセット', tail: '行の残り（読めなかった部分）', limit: '上限を超えた分（20種目・1種目10セット・合計60・ドロップ3段）',
    second_date: '2つ目の日付から後ろ', bad_date: '日付として読めない行', no_exercise: '種目の無い数値', rule: '読めた数値（確かめてから足します）',
    aiunv: 'AI：数字を確かめられないセット' };
  //   設計39：AI の下書きのカードの見出し（cat ごと）
  var AI_CAT = { coaching: 'AI：指導のメモ', hearing: 'AI：ヒアリング', caution: 'AI：体の状態（注意すること）', member: 'AI：お客様へ', todo: 'AI：次回までに' };
  //   設計39 改訂2 高4：AI の決定待ちに許す決定（表に無い組み合わせは build が投げる＝取り込み全体を止める）
  var AI_ACTS = { caution: ['discard'], member: ['member', 'memo', 'discard'], todo: ['todo', 'memo', 'discard'], coaching: ['memo', 'discard'], hearing: ['memo', 'discard'],
    aiunv: ['memo', 'discard'], rule: ['addset', 'memo', 'discard'], name: ['item', 'memo', 'discard'] };
  var AI_TEXT_MAX = 30000;
  //   設計48：文字起こしのファイルを添付する（端末の中で読む・送らない・I63）。音声・.docx 等は読まない
  var ATT_ACCEPT = '.txt,.srt,.vtt,text/plain';
  var ATT_BYTES_MAX = 1024 * 1024;
  var ATT_AUDIO = /\.(m4a|mp3|wav|aac|amr|3gp|3ga|ogg|oga|opus|flac|wma|webm|mp4|caf|aif|aiff|m4b)$/i;
  var ATT_MSG_AUDIO = '文字起こしのテキストファイルを選んでください（音声は送れません）。';
  var ATT_MSG_TYPE = '文字起こしのテキストファイル（.txt）を選んでください。この形式は読めません。';
  function attKind(name, type) {
    name = String(name || ''); type = String(type || '').toLowerCase();
    if (/^(audio|video)\//.test(type) || ATT_AUDIO.test(name)) return 'audio';
    var m = name.match(/\.([A-Za-z0-9]{1,8})$/);
    if (m && !/^\d+$/.test(m[1])) {
      var x = m[1].toLowerCase();
      return x === 'txt' || x === 'text' ? 'txt' : x === 'srt' ? 'srt' : x === 'vtt' ? 'vtt' : 'other';
    }
    return type === 'text/plain' ? 'txt' : type === 'text/vtt' ? 'vtt' : type === 'application/x-subrip' ? 'srt' : 'other';
  }
  //   BOM → UTF-8 → Shift_JIS（どれも fatal）。読めない・NUL を含む・TextDecoder が無い＝null（欄に入れない）
  function attDecode(u8) {
    var TD = window.TextDecoder;
    if (!TD) return null;
    function dec(enc, b) { try { return new TD(enc, { fatal: true }).decode(b); } catch (e) { return null; } }
    var s;
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) s = dec('utf-16le', u8.subarray(2));
    else if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) s = dec('utf-16be', u8.subarray(2));
    else {
      if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) u8 = u8.subarray(3);
      s = dec('utf-8', u8);
      if (s == null) s = dec('shift_jis', u8);
    }
    if (s == null || s.indexOf('\u0000') >= 0) return null;
    return s.replace(/^﻿/, '');
  }
  //   時刻・話者の行を落とす。★.txt では分:秒だけの行・数字だけの行は残す（「プランク／1:30」「30」は記録そのもの＝落とすと記録が消える）
  var ATT_HMS = '\\d{1,2}:\\d{2}:\\d{2}(?:[.,]\\d{1,3})?', ATT_ANY = '\\d{1,2}:\\d{2}(?::\\d{2})?(?:[.,]\\d{1,3})?';
  var ATT_SPK = '(?:speaker|話者|スピーカー)\\s*\\d{1,2}';
  var ATT_RE = {
    arrow: new RegExp('^\\s*' + ATT_ANY + '\\s*-->\\s*' + ATT_ANY + '(?:\\s.*)?$'),
    hms: new RegExp('^\\s*[\\[(]?' + ATT_HMS + '[\\])]?\\s*$'),
    spk: new RegExp('^\\s*' + ATT_SPK + '\\s*[:：]?\\s*(?:[\\[(]?' + ATT_ANY + '[\\])]?)?\\s*$', 'i'),
    spkPre: new RegExp('^\\s*' + ATT_SPK + '\\s*(?:[\\[(]?' + ATT_ANY + '[\\])]?)?\\s*[:：]\\s*', 'i'),
    tsPre: new RegExp('^\\s*\\[' + ATT_ANY + '\\]\\s*|^\\s*' + ATT_HMS + '\\s+')
  };
  //   設計49 段階0：アプリが先頭に付ける見出しの行。★実物の文言を確かめるまでは空（自動で消さない・行全体の完全一致だけ・先頭3行だけ）
  var ATT_HEADER_LINES = [];
  function attClean(s, kind) {
    var L = String(s).split(/\r\n|\r|\n/), out = [], dropped = 0, sub = kind === 'srt' || kind === 'vtt', skip = false, blockTop = true;
    for (var i = 0; i < L.length; i++) {
      var t = L[i];
      if (i < 3 && ATT_HEADER_LINES.indexOf(t.trim()) >= 0) { dropped++; continue; }
      if (sub) {
        //   字幕の形：空行で区切ったかたまり。WEBVTT の見出し（先頭）と NOTE/STYLE/REGION のかたまりは、次の空行まで丸ごと落とす
        if (!t.trim()) { skip = false; blockTop = true; continue; }
        if (skip) { dropped++; continue; }
        var top = blockTop; blockTop = false;
        if (kind === 'vtt' && ((i === 0 && /^\s*WEBVTT\b/.test(t)) || (top && /^\s*(NOTE|STYLE|REGION)\b/.test(t)))) { skip = true; dropped++; continue; }
        if (top && i + 1 < L.length && ATT_RE.arrow.test(L[i + 1]) && !ATT_RE.arrow.test(t)) { dropped++; continue; }   // かたまりの頭の通し番号・名前（時刻の行の直前）
        t = t.replace(/<[^>]*>/g, '');
      }
      if (ATT_RE.arrow.test(t) || ATT_RE.hms.test(t) || ATT_RE.spk.test(t)) { dropped++; continue; }
      var t2 = t.replace(ATT_RE.spkPre, '').replace(ATT_RE.tsPre, '');
      if (t2 !== t) dropped++;
      out.push(t2);
    }
    return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), dropped: dropped };
  }
  var AI_STALE = 'ログインの更新が必要です。貼った文字をコピーしてから LINE で開き直し、もう一度貼ってください。';
  function aiErr(r) {
    var c = r && r.code;
    if (c === 'AI_NOT_CONFIGURED') return 'AIの振り分けはいま使えません。「ルールで振り分ける」で取り込めます。';
    if (c === 'AI_DAILY_LIMIT') return '今日のAIの振り分けの回数の上限に達しました。「ルールで振り分ける」で取り込めます。';
    if (c === 'AI_TOO_LONG' || c === 'TOO_LARGE') return '長すぎます（3万字まで）。分けて貼ってください。';
    if (c === 'UNAUTHORIZED') return AI_STALE;
    if (c === 'AI_UI_TIMEOUT' || c === 'AI_TIMEOUT') return 'AIの振り分けに時間がかかりすぎました。もう一度押すと1日の回数を1回使います。「ルールで振り分ける」でも取り込めます。';
    if (c === 'AI_REFUSED' || c === 'AI_BAD_OUTPUT' || c === 'AI_TRUNCATED') return 'AIが下書きを作れませんでした。「ルールで振り分ける」で取り込めます（もう一度押すと1日の回数を1回使います）。';
    return 'AIの振り分けに失敗しました（' + (c || '通信') + '）。もう一度押すと1日の回数を1回使います。「ルールで振り分ける」でも取り込めます。';
  }
  function impSet(st) {   // 読み取った形 → 下書きのセット（印の無い鍵は持たない・設計78：✓ はやめた＝入れたセットはそのまま保存の対象）
    var o = { w: st.w, r: st.r };
    if (st.assist != null) o.assist = String(st.assist);
    if (st.forced === true) o.forced = true;
    var ds = (st.drops || []).map(function (d) { var x = { w: d.w, r: d.r }; if (d.assist != null) x.assist = String(d.assist); if (d.forced === true) x.forced = true; return x; });
    if (ds.length) o.drops = ds;
    return o;
  }
  function impSetsOut(sets) { return (sets || []).map(function (st) { return { weight_kg: st.w === '' ? 0 : st.w, reps: st.r, assist_reps: st.assist, forced: st.forced, drops: (st.drops || []).map(function (d) { return { weight_kg: d.w === '' ? 0 : d.w, reps: d.r, assist_reps: d.assist, forced: d.forced }; }) }; }); }
  function impLine(sets) { return setLineOf(impSetsOut(sets)); }
  //   ---- 設計49：AI の下書き v2 の確認（1画面）。★状態は純粋なデータ（rv）だけ・DOM を読まない・端末のメモリの中だけ（I63・I71）
  //     AI_V2_SAVE_SCOPE：D8（同意の文面の範囲）が決まるまで 'trial' だった。2026-11-21 同意の版 rec_ai-2026-11-21（要約・推測・様子・次回の予定を含む）で 'full'（決定0195）。★不正な値は 'trial'
  //       戻すときはこの1行を 'trial' に（v2 を出す前は効かない＝KARTE_AI_FORMAT 未設定なら Worker が v1 を返す）
  var AI_V2_SAVE_SCOPE = 'full';
  var AI_UI_TIMEOUT_MS = 110000;   // 画面の締切（Worker の 90秒より長く＝Worker が先に終了処理まで行く・設計49 §6-4）
  function aiScope() { return AI_V2_SAVE_SCOPE === 'full' ? 'full' : 'trial'; }
  //   移してよい項目（表示と reviewBuild の唯一の判定）。trial＝v1 と同じ範囲。設計50：full に next（次回やること＝社内メモへ）を足した（trial には足さない）
  var AI_SCOPE = {
    trial: ['set:match', 'exercise', 'exnote', 'setnote', 'coaching', 'hearing', 'member', 'todo'],
    full: ['set:match', 'set:inferred', 'set:nobasis', 'set:healthHidden', 'exercise', 'exnote', 'setnote', 'coaching', 'hearing', 'member', 'todo', 'summary', 'condition', 'unclear', 'next']
  };
  function scopeAllows(kind, scope) { return AI_SCOPE[scope === 'full' ? 'full' : 'trial'].indexOf(kind) >= 0; }
  var AI_SRC_TEXT = { inferred: '推　AIの推論を確定', nobasis: '！　根拠なしで確定', healthHidden: '手で入力（AIの根拠は使っていません）' };
  var AI_HH_TEXT = '健康の情報を含む根拠だったため、そのままは使えません';
  var AI_STATUSES = ['match', 'inferred', 'nobasis', 'healthHidden'];
  function rvStr(v) { return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''; }
  //   設計61 改訂2：お客様へは見出しごとの改行を残す（行の中の空白だけまとめる）
  function rvMsg(v) { return typeof v === 'string' ? v.split('\n').map(function (x) { return x.replace(/\s+/g, ' ').trim(); }).filter(Boolean).join('\n') : ''; }
  //   ---- 設計50：確認の状態（純粋なデータ）。種目は1行の文字（「読み取る」の memoSets で読む）・ほかは欄の文章・お客様の欄は既定オフのチェック
  //     ★orig（AI の判定）は応答から1回だけ作り以後変えない。トレーナーが変えるのは name・line・note・fields・member・off・part だけ
  var RV_FIELDS = [['flow', 'summary'], ['condition', 'condition'], ['coaching', 'coaching'], ['hearing', 'hearing'], ['next', 'next']];   // [欄, scope の種類]
  var RV_WARN = ['nobasis', 'inferred', 'healthHidden'];   // 「直した」セットに残す警告の強さの順（関門① S-H3）
  function rvLines(t) { return String(t == null ? '' : t).split(/\r\n|\r|\n/).map(function (x) { return x.replace(/\s+/g, ' ').trim(); }).filter(Boolean); }
  function rvNum(v) { return typeof v === 'number' && isFinite(v) ? String(v) : null; }
  /** AI の1セット → 1行のかたまり（設計50 §5-3-1）。trial では一致以外の数字を入れない */
  function rvTok(o, scope) {
    if (o.status === 'healthHidden' || (o.status !== 'match' && !scopeAllows('set:' + o.status, scope))) return '?';
    var r = o.r == null ? '?' : String(o.r);
    if (o.bw) return '自重×' + r;
    if (o.w == null) return o.r == null ? '?' : '?×' + r;
    return o.w + '×' + r;
  }
  /** Worker の draft（v:2）→ 確認の状態 */
  //   設計66：今日の流れの1行が、トレーニングの記録（種目名・重さ・回数）とつなぎの言葉だけでできているか。名前を除いて残りが空なら真（保守的：別名・言い換えは外さない）
  var FLOW_FILL = /(?:の順番?で?|順に|実施(?:しました|した)?|行(?:いました|った|う)|やりました|やった|しました|した|最初に|まず|次に|その後|続いて|最後に|から|まで|キロ|kg|KG|ｋｇ|回|セット|レップ|自重|[とをでにへは0-9０-９.．×xX＊*→⇒>＞、。・,，／\/\s()（）:：\-ー〜~])/g;
  function flowOnlyLog(line, names) {
    var t = String(line || '');
    if (!t.trim() || !names.length) return false;
    names.slice().sort(function (a, b) { return b.length - a.length; }).forEach(function (n) { t = t.split(n).join(' '); });
    return t.replace(FLOW_FILL, '') === '';
  }
  function reviewFromDraft(dr, isAuto, scope) {
    scope = scope === 'full' ? 'full' : 'trial';
    var rv = { v: 3, effort: rvStr(dr.effort) };
    function lst(k) { return (Array.isArray(dr[k]) ? dr[k] : []).map(rvStr).filter(Boolean); }
    rv.exercises = (Array.isArray(dr.exercises) ? dr.exercises : []).map(function (e, ei) {
      var name = exName(e && e.name), heard = rvStr(e && e.heard);
      //   設計52：別名の表に完全一致したら正式名へ（name0 も正式名＝S-H5 の明示の例外：AI がその名前で返したのと同じ扱い）。それ以外の似た名前はもしかしてだけ
      if (name && Object.prototype.hasOwnProperty.call(EX_ALIAS, name)) name = EX_ALIAS[name];
      //   ★切り詰めない（設計52 関門②：切ると51字目以降の体のことの言葉・50字超を rvNameState が見られない）。表示の幅は画面側で扱う
      var n0 = (name && isAuto(name)) ? name : (name || heard);
      var orig = (Array.isArray(e && e.sets) ? e.sets : []).map(function (s) {
        var st = AI_STATUSES.indexOf(s && s.status) >= 0 ? s.status : 'nobasis', hid = st === 'healthHidden';
        return { status: st, w: hid || !(s && typeof s.w === 'number') ? null : s.w, r: hid || !(s && Number.isInteger(s.r)) ? null : s.r, bw: !hid && !!(s && s.bw === true),
          evidence: hid ? '' : rvStr(s && s.evidence), unsure: hid ? '' : rvStr(s && s.unsure), note: rvStr(s && s.note) };
      });
      var note = rvLines(e && e.note);
      orig.forEach(function (o, i) { if (o.note) note.push((i + 1) + 'セット目：' + o.note); });   // セットのメモは種目のメモへまとめる（設計50 §5-3-2）
      return { id: 'e' + ei, name: n0, name0: n0, heard: heard, off: false, part: null, partFor: null, orig: orig,
        line: orig.map(function (o) { return rvTok(o, scope); }).join('  '), note: note.join('\n') };
    });
    //   設計66：今日の流れは記録に残らないことだけ。AI が種目名・数字だけの行を書いたら確認画面に出す前に外す（見るものと入るものを同じに・迷ったら残す）
    var flowNames = [];
    rv.exercises.forEach(function (x) { [x.name, x.heard].forEach(function (n) { n = String(n || '').trim(); if (n && flowNames.indexOf(n) < 0) flowNames.push(n); }); });
    rv.fields = { flow: lst('summary').filter(function (l) { return !flowOnlyLog(l, flowNames); }).join('\n'), condition: lst('condition').join('\n'), coaching: lst('coaching').join('\n'), hearing: lst('hearing').join('\n'), next: lst('next_actions').join('\n') };
    rv.member = { on: false, message: rvMsg(dr.member_message), todo: lst('member_todo').join('\n') };
    rv.caution = lst('caution');
    rv.unclear = (Array.isArray(dr.unclear) ? dr.unclear : []).map(function (u) { return { text: rvStr(u && u.text), evidence: rvStr(u && u.evidence) }; }).filter(function (u) { return u.text; });
    return rv;
  }
  //   1行を読む（設計50 §5-2・関門① S-M4）：記号の前の空白と、記号の後ろで数字が続く空白を詰め（「60×  ?」は2つのかたまり）、行全体を memoSets で読み、読めない所は空白までのかたまりで ?＝入れない／それ以外＝読めない
  //     ★新しい数字の文法は作らない（重さ 0〜500・0.1刻み・回数 1〜100・ドロップ・補助・無理やりは memoSets のまま）
  function rvSetKey(st) {   // 値の並びの照合に使う鍵（ドロップ・補助・無理やりのあるセットは元と照合しない）
    if ((st.drops && st.drops.length) || st.assist != null || st.forced === true) return null;
    return (st.w === '' ? 'bw' : String(Number(st.w))) + '|' + String(Number(st.r));
  }
  function rvOrigKey(o) {
    if (o.status === 'healthHidden' || o.r == null || (o.w == null && !o.bw)) return null;
    return (o.bw ? 'bw' : String(Number(o.w))) + '|' + String(o.r);
  }
  function rvLabel(st) {
    var f = function (x) { return (x.w === '' ? '自重' : x.w) + '×' + x.r + (x.assist != null ? '+' + x.assist : ''); };
    return f(st) + (st.drops || []).map(function (d) { return '+' + f(d); }).join('') + (st.forced ? '(できない)' : '');
  }
  var RV_SKIP = /^(?:\?|(?:\d+(?:\.\d+)?(?:kg)?)?[×x*✕✖]\?|\?[×x*✕✖](?:\d+|\?))$/i;   // ?・N×?・×?（自重×?）・?×N・?×?
  function rvParseLine(line) {
    var s = String(line == null ? '' : line).normalize('NFKC').replace(/\s+(?=[×x*✕✖+])/gi, '').replace(/([×x*✕✖+])\s+(?=\d)/gi, '$1').replace(/自重(?=[×x*✕✖])/gi, '');
    var out = [], p = memoWs(s, 0);
    while (p < s.length) {
      var c = s.charAt(p);
      if (c === '、' || c === ',') { p = memoWs(s, p + 1); continue; }
      var rest = s.slice(p), r = memoSets(rest);
      r.chunks.forEach(function (k) {
        var ok = k.paren == null && k.nDrops <= MEMO_LIMITS.drops;
        out.push(ok ? { kind: 'set', set: k.set, text: rvLabel(k.set) } : { kind: 'bad', text: rest.slice(k.from, k.to).trim() });
      });
      if (r.tailAt < 0) break;
      var q = p + r.tailAt, run = (/^[^\s、,]+/.exec(s.slice(q)) || [s.charAt(q)])[0];
      out.push({ kind: RV_SKIP.test(run) ? 'skip' : 'bad', text: run });   // ★「入れない」は純粋な ? の形だけ（? と一緒に文字を書いた塊は読めない＝関門② 4）
      p = memoWs(s, q + run.length);
    }
    return out;
  }
  //   LCS の長さ（ban＝その1組だけ対応させない）。セットは1種目10まで＝小さい
  function rvLcs(A, B, bi, bj) {
    var n = A.length, m = B.length, f = [], i, j;
    for (i = 0; i <= n; i++) { f.push([]); for (j = 0; j <= m; j++) f[i].push(0); }
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--) {
      var eq = A[i] != null && A[i] === B[j] && !(i === bi && j === bj);
      f[i][j] = eq ? f[i + 1][j + 1] + 1 : Math.max(f[i + 1][j], f[i][j + 1]);
    }
    return f[0][0];
  }
  /**
   * 1種目のいまの1行 → かたまりごとの色と出所（設計50 §5-3-3・関門① S-H3・S-H5）
   *   値の並びを元の並びと LCS で照合し、**どの最長の対応にも必ず入る1組**だけ元の状態を引き継ぐ。それ以外の値は「直した」
   *   「直した」のセットには、その種目の元のセットにある最も強い警告（根拠なし＞推測＞健康）を src に残す（一致には昇格させない）
   *   種目名を元から変えた種目は、全セットを「直した（種目名を変更）」にし srcRenamed を付ける
   */
  function rvTokens(ex, scope) {
    var toks = rvParseLine(ex.line);
    var A = ex.orig.map(function (o) { return (o.status === 'match' || scopeAllows('set:' + o.status, scope)) ? rvOrigKey(o) : null; });
    var sets = toks.filter(function (t) { return t.kind === 'set'; });
    var B = sets.map(function (t) { return rvSetKey(t.set); });
    var L = rvLcs(A, B, -1, -1), pairOf = {};
    if (L > 0) {
      var cand = [];
      for (var i = 0; i < A.length; i++) for (var j = 0; j < B.length; j++) {
        if (A[i] == null || A[i] !== B[j]) continue;
        if (rvLcs(A.slice(0, i), B.slice(0, j), -1, -1) + 1 + rvLcs(A.slice(i + 1), B.slice(j + 1), -1, -1) !== L) continue;   // どの最長の対応にも乗らない
        if (rvLcs(A, B, i, j) < L) cand.push([i, j]);   // ★この組を禁じると最長が縮む＝どの最長の対応にも必ず入る
      }
      cand.forEach(function (c) { pairOf[c[1]] = c[0]; });
    }
    var warn = null;
    RV_WARN.forEach(function (k) { if (!warn && ex.orig.some(function (o) { return o.status === k; })) warn = k; });
    var renamed = ex.orig.length > 0 && exName(ex.name) !== exName(ex.name0);
    var si = 0;
    toks.forEach(function (t) {
      if (t.kind !== 'set') { if (t.kind === 'skip') { var o0 = ex.orig[toks.indexOf(t)]; t.hidden = !!(o0 && o0.status === 'healthHidden' && t.text === '?'); } return; }
      var j = si++, i = pairOf[j];
      if (renamed) { t.st = 'renamed'; t.src = warn; t.srcEdited = i == null; t.srcRenamed = true; if (i != null) t.oi = i; return; }
      if (i != null) { t.st = ex.orig[i].status; t.src = t.st === 'match' ? null : t.st; t.srcEdited = false; t.oi = i; return; }   // oi＝元の何番目のセットか（設計66：セットの備考の行き先）
      t.st = 'edited'; t.src = warn; t.srcEdited = !!warn;
    });
    return toks;
  }
  function rvNameState(ex, isAuto) {
    var n = exName(ex.name);
    if (!n) return 'empty';
    if (MEMO_HEALTH.test(n)) return 'health';
    if (n.length > EX_NAME_MAX) return 'long';
    if (isAuto(n)) return 'known';
    return ex.part && ex.partFor === n ? 'named' : 'guessed';   // 設計52：一覧に無くても止めない（部位は推定）
  }
  /** 件数と押せない理由（下の帯と reviewBuild の唯一の判定） */
  function reviewTally(rv, scope, isAuto) {
    var t = { ex: 0, sets: 0, inf: 0, nob: 0, skip: 0, bad: 0, renamed: 0, unlisted: 0, reasons: [], firstBad: null };
    var nNoName = 0, nUnres = 0, health = [];
    rv.exercises.forEach(function (ex, ei) {
      if (ex.off) return;
      var toks = rvTokens(ex, scope), ns = rvNameState(ex, isAuto);
      if (ns === 'empty') { if (toks.length || rvLines(ex.note).length) nNoName++; return; }
      if (ns === 'health') health.push('種目名');
      else if (ns === 'long') nUnres++;
      else if (ns === 'guessed' || ns === 'named') t.unlisted++;
      t.ex++;
      if (ex.orig.length && exName(ex.name) !== exName(ex.name0)) t.renamed++;
      toks.forEach(function (k, ki) {
        if (k.kind === 'bad') { t.bad++; if (!t.firstBad) t.firstBad = exName(ex.name) + ' ' + (ki + 1) + 'つ目'; }
        else if (k.kind === 'skip') t.skip++;
        else { t.sets++; if (k.st === 'inferred') t.inf++; if (k.st === 'nobasis') t.nob++; }
      });
      if (rvLines(ex.note).some(function (x) { return MEMO_HEALTH.test(x); })) health.push(exName(ex.name) + 'のメモ');
      if (MEMO_HEALTH.test(String(ex.line || ''))) health.push(exName(ex.name) + 'のセットの行');   // 関門② 4
    });
    RV_FIELDS.forEach(function (f) { if (scopeAllows(f[1], scope) && rvLines(rv.fields[f[0]]).some(function (x) { return MEMO_HEALTH.test(x); })) health.push(RV_FIELD_LABEL[f[0]]); });
    if (rv.member.on === true) {
      var msgT = String(rv.member.message || '').trim(), td = rvLines(rv.member.todo);
      if (MEMO_HEALTH.test(msgT) || td.some(function (x) { return MEMO_HEALTH.test(x); })) health.push('お客様に見える欄');
      if (msgT.length > MEMBER_MAX.message) t.reasons.push('お客様へは' + MEMBER_MAX.message + '字までです（' + msgT.length + '字）。');
      if (td.length > MEMBER_MAX.todo || td.some(function (x) { return x.length > MEMBER_MAX.todoLen; })) t.reasons.push('次回までには' + MEMBER_MAX.todo + 'つ・各' + MEMBER_MAX.todoLen + '字までです。');
    }
    if (t.bad) t.reasons.unshift('書き方が読めない所が' + t.bad + 'か所あります（' + t.firstBad + '）。');
    if (nNoName) t.reasons.push('種目名が空の種目があります。');
    if (nUnres) t.reasons.push('種目名が長すぎます（' + EX_NAME_MAX + '字まで）。');
    if (health.length) t.reasons.push('体のことの言葉を含む行があります（' + health.join('・') + '）。消すか「注意すること」の画面で入れてください。');
    return t;
  }
  var RV_FIELD_LABEL = { flow: '今日の流れ', condition: 'お客様の状態', coaching: '指導の要点', hearing: 'ヒアリング', next: '次回やること' };
  var RV_FIELD_PREFIX = { flow: '今日の流れ：', condition: '状態：', coaching: '', hearing: 'ヒアリング：', next: '次回やること：' };
  /**
   * 確認の状態 → commit() が受け取る形（items・memos・members・todos）。★出力の形は設計49 と同じ
   *   押せない理由があれば投げる（取り込み全体を止める・下書きは変えない）。evidence・unsure・caution・unclear・heard はどこにも入れない
   */
  function reviewBuild(rv, scope, isAuto) {
    var tl = reviewTally(rv, scope, isAuto);
    if (tl.reasons.length) throw new Error(tl.reasons.some(function (r) { return r.indexOf('体のこと') === 0; }) ? 'RV_HEALTH' : 'RV_OPEN');
    var items = [], memos = [], members = [], todos = [], exMemos = [];
    if (scopeAllows('summary', scope)) { var fl = rvLines(rv.fields.flow); if (fl.length) memos.push('今日の流れ：' + fl.join(' ')); }
    rv.exercises.forEach(function (ex) {
      if (ex.off) return;
      var ns = rvNameState(ex, isAuto), n = exName(ex.name);
      if (ns === 'empty') return;
      if (ns !== 'known' && ns !== 'named' && ns !== 'guessed') throw new Error('RV_OPEN');
      var sets = [], byOrig = {};
      rvTokens(ex, scope).forEach(function (k) {
        if (k.kind !== 'set') return;
        var o = impSet(k.set);   // 設計78：✓ はやめた（入れたセットは消さなければ保存される・AI と読み取りは確認の画面で決めてから入る）
        if (k.oi != null) byOrig[k.oi] = o;
        if (k.src) o.src = k.src;
        if (k.srcEdited) o.srcEdited = true;
        if (k.srcRenamed) o.srcRenamed = true;
        sets.push(o);
      });
      var it = { exercise: n, sets: sets, fromMemo: true };
      if (!sets.length) it.doneOnly = false;
      //   設計52：一覧に無い名前は推定の部位で登録の欄（任意）を出す。★名前らしい印（敬称・回目等）の名前は登録の欄を出さない（関門① 4）
      if ((ns === 'named' || ns === 'guessed') && !MEMO_PII_WEAK.test(n)) it.regPart = ns === 'named' ? ex.part : guessPart(n);
      items.push(it);
      //   設計66：種目のメモ → その種目の1セット目のメモ／「nセット目：」→ n 番目のセットのメモ（読み取るの経路の規則とそろえる）。
      //     入らない（セットが無い・n 番目が無い・200字を超える）ものは今どおり「種目名：」で社内メモへ（黙って捨てない＝I64）
      rvLines(ex.note).forEach(function (x) {
        //   「nセット目：」の n は AI が返した元のセットの番号（reviewFromDraft が付けた）＝確認画面で直しても元と対応するセットへ。対応が切れたら社内メモへ
        var m = /^(\d{1,2})セット目：\s*(.+)$/.exec(x), body = m ? m[2].trim() : x, st = m ? byOrig[Number(m[1]) - 1] : sets[0];
        if (!m && sets.length && exNoteAllOk()) { var ea = (it.note ? it.note + '・' : '') + body; if (ea.length <= 200) { it.note = ea; return; } exMemos.push(n + '：' + x); return; }   // 設計104：種目のメモへ
        var nx = st ? (st.note ? st.note + '・' : '') + body : '';
        if (st && nx.length <= 200) { st.note = nx; return; }
        //   設計67：数字の無い種目（セットが無い）は種目のメモへ（Worker が受けるときだけ・200字まで）
        var en = !sets.length && !m && exNoteOk() ? (it.note ? it.note + '・' : '') + body : '';
        if (en && en.length <= 200) { it.note = en; return; }
        exMemos.push(n + '：' + x);
      });
    });
    memos = memos.concat(exMemos);
    RV_FIELDS.forEach(function (f) {
      if (f[0] === 'flow' || !scopeAllows(f[1], scope)) return;
      rvLines(rv.fields[f[0]]).forEach(function (x) { memos.push(RV_FIELD_PREFIX[f[0]] + x); });
    });
    if (rv.member.on === true) {   // ★お客様に見える欄は明示のオンのときだけ
      var m = String(rv.member.message || '').trim();
      if (m) members.push(m);
      rvLines(rv.member.todo).forEach(function (x) { todos.push(x); });
    }
    return { items: items, memos: memos, nNote: 0, nSet: 0, blocked: {}, members: members, todos: todos, memoMax: NOTE_MAX };
  }
  //   設計104 改訂1（2026-12-13 オーナー決定）：設計104 関門① 重大3 の rvDirectOk（確認の画面を省く条件）はやめた。確かめることは記録の画面の橙の点（it.nn）と保存の時の確認で扱う
  /**
   * 設計104：AI の振り分け（v2）→ 札にする形。commit が受ける（items の note・frx／memos／members／todos／healths／drops）。
   *   健康の言葉の行は全部 healths（注意すること＝端末に残さない）。お客様の欄は memberOk（確認の画面でオンにした）でなければ未確認の札
   */
  function rvToChips(rv, scope, isAuto, memberOk) {
    var items = [], memos = [], members = [], todos = [], healths = [], drops = [];
    function put(x, dst) { x = String(x == null ? '' : x).trim(); if (!x) return; (MEMO_HEALTH.test(x) ? healths : dst).push(x); }
    if (scopeAllows('summary', scope)) {
      var fl = [];
      rvLines(rv.fields.flow).forEach(function (x) { if (MEMO_HEALTH.test(x)) healths.push(x); else fl.push(x); });
      if (fl.length) memos.push('今日の流れ：' + fl.join(' '));
    }
    rv.exercises.forEach(function (ex) {
      if (ex.off) return;
      var ns = rvNameState(ex, isAuto), n = exName(ex.name), line = String(ex.line || '').trim();
      //   設計104 改訂1：確認の画面を出さない。入れられない種目は黙って捨てず札に（名前が空＝捨てる・体のこと＝注意すること・長すぎる名前＝社内メモ・名前らしい印＝捨てる）
      if (ns === 'empty') { if (line) put(line, drops); rvLines(ex.note).forEach(function (x) { put(x, drops); }); return; }
      if (ns === 'health') { healths.push(n + (line ? '：' + line : '')); rvLines(ex.note).forEach(function (x) { healths.push(x); }); return; }
      if (ns === 'long' || ((ns === 'named' || ns === 'guessed') && MEMO_PII_WEAK.test(n))) {
        var dst = ns === 'long' ? memos : drops;
        put(n + (line ? '：' + line : ''), dst); rvLines(ex.note).forEach(function (x) { put(n + '：' + x, dst); }); return;
      }
      if (ns !== 'known' && ns !== 'named' && ns !== 'guessed') throw new Error('RV_OPEN');
      var sets = [], byOrig = {}, unsure = ns !== 'known';
      var toks = rvTokens(ex, scope);
      //   設計104 改訂1 M15：数字の無い一覧に無い名前にモビリティ・ほぐし・ストレッチ・アップ＝コンディショニング（元の名前は種目のメモ）
      var condFrom = (unsure && !toks.some(function (k) { return k.kind === 'set'; }) && MEMO_COND.test(n) && isAuto(MEMO_VOCAB.conditioning)) ? n : null;
      if (condFrom) { n = MEMO_VOCAB.conditioning; unsure = false; }
      toks.forEach(function (k) {
        if (k.kind !== 'set') { if (k.hidden) healths.push(n + '：体の話を含むセット（数字は出していません）'); else if (String(k.text || '').trim()) put(n + '：' + k.text, drops); return; }   // 読めない書き方・「?」＝捨てるの札（黙って捨てない）
        if (k.st && k.st !== 'match') unsure = true;   // 推測・根拠なし・直した＝確かめていない
        var o = impSet(k.set);
        if (k.oi != null) byOrig[k.oi] = o;
        if (k.src) o.src = k.src;
        if (k.srcEdited) o.srcEdited = true;
        if (k.srcRenamed) o.srcRenamed = true;
        sets.push(o);
      });
      var it = { exercise: n, sets: sets, fromMemo: true };
      if (!sets.length) it.doneOnly = false;
      if (unsure) it.nn = 1;   // 設計104 改訂1：一覧に無い名前・推測／根拠なしの数字＝確かめていない（橙の点）。共有の一覧への登録は ⋮ から
      items.push(it);
      (condFrom ? [condFrom] : []).concat(rvLines(ex.note)).forEach(function (x) {
        var m = /^(\d{1,2})セット目：\s*(.+)$/.exec(x), body = m ? m[2].trim() : x;
        if (MEMO_HEALTH.test(body)) { healths.push(body); return; }
        if (m) { var st = byOrig[Number(m[1]) - 1]; if (st && frFits(st, body)) frAddX(st, body); else memos.push(n + '：' + x); return; }
        var exOk = sets.length ? exNoteAllOk() : exNoteOk();
        if (exOk) { if (frFits(it, body)) frAddX(it, body); else memos.push(n + '：' + x); return; }
        if (sets.length && frFits(sets[0], body)) { frAddX(sets[0], body); return; }
        memos.push(n + '：' + x);
      });
    });
    RV_FIELDS.forEach(function (f) {
      if (f[0] === 'flow' || !scopeAllows(f[1], scope)) return;
      rvLines(rv.fields[f[0]]).forEach(function (x) { put(RV_FIELD_PREFIX[f[0]] + x, memos); });
    });
    put(rv.member && rv.member.message, members);
    rvLines(rv.member && rv.member.todo).forEach(function (x) { put(x, todos); });
    (rv.caution || []).forEach(function (x) { if (String(x || '').trim()) healths.push(String(x).trim()); });
    (rv.unclear || []).forEach(function (u) { if (u && String(u.text || '').trim()) drops.push(String(u.text).trim()); });
    return { items: items, memos: memos, members: members, todos: todos, healths: healths, drops: drops, memberOk: memberOk === true, nNote: 0, nSet: 0, blocked: {} };
  }
  //   ---- 設計51：確認の途中を端末に一時保存して続きから（当日中かつ24時間以内）・同じ文字起こしは送り直さない
  //     ★保存するのは記録の下書き（karte_tr_draft_v1・24時間）がすでに端末に置いている種類の情報だけ（種目名・1行・AI の判定の状態と数字・欄の文章・お客様の欄）
  //       根拠・迷った理由・聞こえた言葉・体のこと・分からなかった点・原文・健康由来のセットの状態・体のことの言葉を含む行（種目は名前・1行に当たれば種目ごと）は保存しない
  //     ★復元に使えるのは当日かつ24時間以内。物理削除は次回の起動（カルテの読み込み・トレーニングを開く）か保存の時（同じ接頭辞を全部見る）
  var AIR_PREFIX = 'karte_ai_review_v1:';
  var AIR_TTL = 24 * 3600 * 1000;
  var AIR_HASH_MIN = 200;   // これより短い文字起こしは照合しない（短い原文はしるしから辞書で当てられる＝関門① 2）
  //   取り込み画面の説明（設計51 関門② 2：「保存はしません」は一時保存と逆になった）
  //   取り込みの行き先（設計56 改訂・2026-11-26）：いまある種目には書き足さない。種目は後ろに増え、文章はその日の社内メモ・お客様に見える欄の末尾
  var AI_KEEP_NOTE = '送った文字起こしは保存しません。振り分けた内容は、この端末に当日中だけ残ります（記録の画面に入れると消えます。根拠・体のことは残しません。同じ端末を使う人は読めます）。';
  var AIR_KEEP_TEXT = '根拠・体のこと・分からなかった点など、保存しない項目があります';
  //   設計65：取り込みの画面の「?」の中身（入力の仕方・端末の中だけで読む）
  var IMP_HELP_TEXT = '痛み・診断・服薬は入れず「注意すること」へ。\n紙のメモを打つか、貼ってください。キーボードのマイクで話しても入ります（例：ヒップリフト／改行／30かける10　50かける10プラス5）。\n「ルールで振り分ける」と添付したファイルは端末の中だけで読み、どこにも送りません。音声のファイルは使えません。';
  var trSetOpen = false;   // 設計94：記録の画面の［⚙ 設定］を開いているか（メモリだけ＝描き直し・開き直しでも保つ／読み直すと畳む）
  var IMP_NAME = '音声・メモから取り込む';   // 設計83：取り込みの呼び名は1つ（始め方のボタン・1件以上のボタン・画面の題名）
  var RULE_NAME = 'ルールで振り分ける';   // 2026-12-14 オーナー：端末の中で規則で読む経路の呼び名（旧「読み取る」）。取り込みの画面のボタン・? の中・失敗の案内でそろえる
  var AI_SEND_LINE = '外部のAI（Anthropic）へ送ります';   // 設計65：AI のボタンの直下に必ず出す1行（同意 rec_ai・I76）。詳細は ? の中
  var IMP_HEALTH_LINE = '痛み・診断・服薬は入れない（「注意すること」へ）';   // 設計65：カードの一覧の上に1回だけ（I55・I71）
  function airKey(tid, cid) { return AIR_PREFIX + String(tid || '') + ':' + String(cid || ''); }
  /** 読む（無い／壊れている／読めた を区別する＝lsGet は区別できない） */
  function lsRead(k) {
    var raw;
    try { raw = localStorage.getItem(k); } catch (e) { return { st: 'none' }; }
    if (raw == null) return { st: 'none' };
    try { return { st: 'ok', v: JSON.parse(raw) }; } catch (e) { return { st: 'bad' }; }
  }
  function airFresh(v, now) {
    var at = v ? Number(v.at) : NaN;
    if (!isFinite(at) || at <= 0 || now - at < 0 || now - at > AIR_TTL) return false;
    return !!v && v.day === new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  }
  var airBadSeen = {};   // 起動・保存の時の物理削除で、壊れていた（JSON でない）一時保存の鍵＝取り込み画面で1行知らせる（関門① 6）
  function purgeAiReviews() {
    try {
      var now = Date.now(), dead = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(AIR_PREFIX) === 0) { var x = lsRead(k); if (x.st === 'bad') airBadSeen[k] = true; if (x.st !== 'ok' || !airFresh(x.v, now)) dead.push(k); }
      }
      dead.forEach(lsDel);
    } catch (e) {}
  }
  function airHealth(t) { return MEMO_HEALTH.test(String(t == null ? '' : t)); }
  function airKeepLines(t) { return rvLines(t).filter(function (x) { return !airHealth(x); }).join('\n'); }
  /** 確認の状態 → 保存する形（設計51 §5）。scope の外の欄は保存しない */
  function rvForSave(rv, scope) {
    var exs = [];
    rv.exercises.forEach(function (ex) {
      if (airHealth(ex.name) || airHealth(ex.name0) || airHealth(ex.line)) return;   // ★名前・1行に体のことの言葉＝種目ごと保存しない
      exs.push({ id: String(ex.id || ''), name: String(ex.name || ''), name0: String(ex.name0 || ''), off: ex.off === true, part: ex.part || null, partFor: ex.partFor == null ? null : String(ex.partFor),
        line: String(ex.line || ''), note: airKeepLines(ex.note),
        orig: ex.orig.filter(function (o) { return o.status !== 'healthHidden'; }).map(function (o) { return { status: o.status, w: o.w, r: o.r, bw: o.bw === true }; }) });   // ★健康由来のセットは状態も保存しない
    });
    var fields = {};
    RV_FIELDS.forEach(function (f) { fields[f[0]] = scopeAllows(f[1], scope) ? airKeepLines(rv.fields[f[0]]) : ''; });
    var m = String(rv.member.message || '');
    return { v: 3, effort: rvStr(rv.effort), exercises: exs, fields: fields, member: { on: rv.member.on === true, message: airHealth(m) ? '' : m, todo: airKeepLines(rv.member.todo) } };
  }
  /**
   * 保存 → 確認の状態（設計51 §7）。{ ok:true, rv, hash, at } ／ { ok:false, stale:true }（期限切れ）／ { ok:false }（壊れている・版や持ち主や範囲が違う）
   *   ★復元した rv は restored＝根拠を見せない。根拠・体のこと・分からなかった点は空
   */
  function rvRestore(sv, ctx) {
    var str = function (x, max) { return typeof x === 'string' && x.length <= max && !airHealth(x); };
    if (!sv || typeof sv !== 'object' || sv.v !== 1 || sv.tid !== ctx.tid || sv.cid !== ctx.cid) return { ok: false };
    if (!airFresh(sv, ctx.now)) return { ok: false, stale: true };
    if (sv.scope !== ctx.scope || typeof sv.hash !== 'string' || !/^(?:[0-9a-f]{64})?$/.test(sv.hash)) return { ok: false };
    var r = sv.rv;
    if (!r || typeof r !== 'object' || r.v !== 3 || !Array.isArray(r.exercises) || r.exercises.length > 40 || !r.fields || typeof r.fields !== 'object' || !r.member || typeof r.member !== 'object') return { ok: false };
    var exs = [];
    for (var i = 0; i < r.exercises.length; i++) {
      var e = r.exercises[i];
      if (!e || typeof e !== 'object' || !str(e.id, 40) || !str(e.name, 200) || !str(e.name0, 200) || typeof e.off !== 'boolean' || !str(e.line, 500) || !str(e.note, 4000)) return { ok: false };
      if (e.part !== null && !PART_KEYS.some(function (pk) { return pk[0] === e.part; })) return { ok: false };
      if (e.partFor !== null && !str(e.partFor, 200)) return { ok: false };   // 50字を超える名前も切らずに戻す（押せないまま＝rvNameState の long）
      if (!Array.isArray(e.orig) || e.orig.length > MEMO_LIMITS.setsPerOrd) return { ok: false };
      var orig = [];
      for (var j = 0; j < e.orig.length; j++) {
        var o = e.orig[j];
        if (!o || ['match', 'inferred', 'nobasis'].indexOf(o.status) < 0 || typeof o.bw !== 'boolean') return { ok: false };
        if (!(o.w === null || (typeof o.w === 'number' && o.w > 0 && o.w <= 500)) || !(o.r === null || (Number.isInteger(o.r) && o.r >= 0 && o.r <= 100))) return { ok: false };   // 設計105：0＝挙がらず
        orig.push({ status: o.status, w: o.w, r: o.r, bw: o.bw, evidence: '', unsure: '', note: '' });
      }
      exs.push({ id: e.id, name: e.name, name0: e.name0, heard: '', off: e.off, part: e.part, partFor: e.partFor, orig: orig, line: e.line, note: e.note });
    }
    var fields = {};
    for (var k = 0; k < RV_FIELDS.length; k++) {
      var f = RV_FIELDS[k], v = r.fields[f[0]];
      if (!str(v, 4000)) return { ok: false };
      if (v && !scopeAllows(f[1], ctx.scope)) return { ok: false };   // ★範囲の外の欄に文があれば捨てる（関門① 4）
      fields[f[0]] = v;
    }
    var mb = r.member;
    if (typeof mb.on !== 'boolean' || !str(mb.message, 2000) || !str(mb.todo, 1000)) return { ok: false };
    return { ok: true, hash: sv.hash, at: Number(sv.at),
      rv: { v: 3, effort: typeof r.effort === 'string' ? r.effort.slice(0, 20) : '', restored: true, exercises: exs, fields: fields, member: { on: mb.on, message: mb.message, todo: mb.todo }, caution: [], unclear: [] } };
  }
  /** 文字起こしのしるし（SHA-256・トレーナーとお客様を前置き）。短い・作れない＝''（照合しない＝今どおり送る） */
  function airHashOf(tid, cid, text) {
    try {
      if (String(text).length < AIR_HASH_MIN || !window.crypto || !crypto.subtle || !window.TextEncoder) return Promise.resolve('');
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode('karte-ai-v1:' + tid + ':' + cid + ':' + text)).then(function (b) {
        return Array.prototype.map.call(new Uint8Array(b), function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
      }, function () { return ''; });
    } catch (e) { return Promise.resolve(''); }
  }
  //   設計49 段階0：「読み取る」の結果が文字起こしらしいか（件数だけで決めない＝全部満たすとき）。案内を出すだけで何も止めない
  //     ①3,000字以上 ②構造になった行（種目・セット）が空でない行の1割未満 ③決定待ちが40件を超える
  function memoLooksTranscript(text, r) {
    var t = String(text || '');
    if (t.length < 3000 || !r || r.pending.length <= 40) return false;
    var lines = t.split(/\r\n|\r|\n/).filter(function (x) { return x.trim(); }).length;
    var built = r.items.length; r.items.forEach(function (it) { built += (it.sets || []).length; });
    return lines > 0 && built / lines < 0.1;
  }
  //   AI のボタンが出ない理由（出るなら ''）
  function aiOffReason() {
    if (!cur.aiDraft) return 'AIの振り分けは、このアカウントではまだ使えません（切替が閉じています）。';
    if (cur.aiConsent === 'none') return 'このお客様は録音と AI の利用に同意していないため、AIの振り分けは使えません（会員画面の「同意の内容」から同意できます）。';
    if (cur.aiConsent !== 'agreed') return '録音と AI の利用の同意を確認できなかったため、AIの振り分けは使えません。';
    return '';
  }
  function trImportSub(sessions, mode) {
    navPush({ cid: cur.customerId, tab: 'training', sub: 'trimport' }, mode);
    var box = cur.body; box.innerHTML = '';
    entryHead(IMP_NAME, '今日の記録に戻る');
    var tid = String((window.state && state.trainerId) || ''), cid = cur.customerId;
    var key = TR_DRAFT_PREFIX + tid + ':' + cid;
    function draftNow() { var T = lsGet(key); return (T && (T.tid !== tid || T.cid !== cid || T.v !== 1)) ? null : T; }
    var D0 = draftNow();
    if (D0 && (D0.pending || D0.mpending || D0.memoPending)) { box.appendChild(msg('前回の保存の結果を確かめるまで取り込めません。今日の記録の画面に戻ってください。', true)); return; }
    if (!extOk()) { box.appendChild(msg('いまはメモから取り込めません（システムの更新中の可能性があります）。今日の記録の画面から入力してください。', true)); return; }
    //   設計65（2026-11-26 オーナー）：「いまの記録は消さずに後ろに足します…」の案内は出さない（挙動の説明は要らない・結果は記録の画面に出る）
    //   autoKnown＝固定の種目 ∪ 共有の種目（自動で種目にしてよい名前）。suggestKnown＝この方の最近の種目（候補にだけ使う・自動では使わない）
    var autoKnown = EXERCISES.concat(Object.keys(exMaster));
    var sugg = [];
    (sessions || []).forEach(function (x) {
      (x.sets || []).forEach(function (st) { if (sugg.indexOf(st.exercise) < 0) sugg.push(st.exercise); });
      if (isNewSess(x)) x.exercises.forEach(function (e) { if (e && sugg.indexOf(e.exercise) < 0) sugg.push(e.exercise); });
    });
    function isAuto(name) { return autoKnown.some(function (a) { return exName(a) === name; }); }
    var wrap = el('div', { class: 'k-imp', style: 'display:flex;flex-direction:column;gap:8px;' });
    //   設計65：入力の仕方・端末の中だけで読むことは「?」に畳む。設計83：見出し「メモ・文字起こし」はやめ、欄の右に［添付 .txt］と ?。健康の1行（I55）は欄の中（placeholder）と ? へ
    if (exTruncated) wrap.appendChild(el('div', { class: 'k-sub', style: 'color:var(--k-warn);', text: '共有の種目を一部しか読めていないため、確かめが必要な名前が増えます。' }));
    var ta = el('textarea', { rows: '6', class: 'k-memo', 'aria-label': 'メモを貼る', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-nodirty': '1', placeholder: IMP_PH });
    var impSide = el('div', { class: 'k-impside' });
    var impHelpHost = el('div', { class: 'k-imphelpbody' });
    var impHelp = helpRow(el('span', { style: 'display:none;' }), IMP_HELP_TEXT, 'k-imphelp', impHelpHost);
    wrap.appendChild(el('div', { class: 'k-impin' }, [ta, impSide]));
    wrap.appendChild(impHelpHost);
    //   設計48：文字起こしのファイルを添付する。★端末の中で読んで上の欄に入れるだけ（fetch しない・中身もファイル名も保存領域・console に出さない＝I63）
    //     読んでいる途中に別のファイルを選んだ・画面を離れた・別の顧客を開いたら捨てる（世代と cid）。上限を超えたら切らずに入れない
    var attMsg = el('div', { class: 'k-sub k-attmsg', role: 'status', 'aria-live': 'polite', style: 'display:none;' });
    var attIn = el('input', { type: 'file', accept: ATT_ACCEPT, 'aria-label': '文字起こしのファイル', 'data-nodirty': '1', tabindex: '-1', style: 'display:none;' });
    var attGen = 0;
    function attSay(t, bad) { attMsg.textContent = t || ''; attMsg.style.display = t ? '' : 'none'; attMsg.style.color = bad ? 'var(--k-warn)' : ''; }
    attIn.onchange = function () {
      var f = attIn.files && attIn.files[0];
      try { attIn.value = ''; } catch (eV) {}   // ★受け取ったらすぐ選択を消す（隠しの欄にファイル名・中身への参照を残さない・関門②）。読み込みは f で続く
      var gen = ++attGen;
      if (!f) return;
      var kind = attKind(f.name, f.type);
      if (kind === 'audio') { attSay(ATT_MSG_AUDIO, true); return; }
      if (kind === 'other') { attSay(ATT_MSG_TYPE, true); return; }
      if (!(f.size >= 0) || f.size > ATT_BYTES_MAX) { attSay('ファイルが大きすぎます（1MBまで）。分けて書き出してください。欄には入れていません。', true); return; }
      if (!window.FileReader) { attSay('この端末ではファイルを読めません。文字起こしをコピーして貼ってください。', true); return; }
      var rd = new FileReader();
      attSay('読んでいます…');
      rd.onload = function () {
        if (gen !== attGen || !ta.isConnected || cur.customerId !== cid) return;
        var s = attDecode(new Uint8Array(rd.result));
        if (s == null) { attSay('文字を読めませんでした。文字起こしのテキストファイルを選んでください。欄には入れていません。', true); return; }
        var c = attClean(s, kind);
        if (!c.text) { attSay('ファイルに文字がありませんでした。', true); return; }
        var prev = String(ta.value || '').replace(/\s+$/, ''), next = prev ? prev + '\n' + c.text : c.text;
        if (next.length > AI_TEXT_MAX) { attSay('長すぎます（3万字まで・' + (prev ? 'いまの欄と合わせて' : '') + next.length + '字）。分けて書き出してください。欄には入れていません。', true); return; }
        ta.value = next;
        ta.oninput();   // 貼ったときと同じ：前の読み取り結果・AI の応答を捨てる
        attSay((prev ? '貼ってあった文字の後ろに ' : '') + c.text.length + '字を入れました' + (c.dropped ? '（時刻・話者の行を ' + c.dropped + '行落としました）' : ''));
      };
      rd.onerror = function () { if (gen === attGen) attSay('ファイルを読めませんでした。欄には入れていません。', true); };
      rd.readAsArrayBuffer(f);
    };
    impSide.appendChild(el('button', { type: 'button', class: 'k-btn out k-attach', 'aria-label': 'ファイルを添付（文字起こしの .txt）', style: 'margin:0;', text: '添付\n.txt',
      onclick: function () { attSay(''); attIn.value = ''; attIn.click(); } }));
    impSide.appendChild(impHelp);
    wrap.appendChild(attIn);
    wrap.appendChild(attMsg);
    var out = el('div', { style: 'display:flex;flex-direction:column;gap:10px;' });
    wrap.appendChild(out);
    var bar = el('div', { class: 'k-savebar' });
    box.appendChild(wrap); box.appendChild(bar);
    var res = null, dec = [], ui = [], ask = false, err = '', lines0 = [], planOpen = false, tlike = false, autoJ = {};   // autoJ：設計104 で自動で決めた決定待ち（カードに出さない）   // tlike：設計49 段階0（文字起こしらしい＝カードの前に案内）
    var aiBusy = false, aiGen = 0;   // 設計39：送信中・応答の世代（文字を変えたら古い応答を捨てる）
    var errSticky = false;   // err が直しても解けない種類（端末に残せない）か（関門② 2周目）
    var rv = null, pendingB = null;   // 設計49：v2 の確認の状態・最後のボタンで組み立てた中身
    //   設計51：一時保存（鍵はトレーナー×お客様）。rvHash＝この rv の元の文字起こしのしるし（無ければ ''）・airUndo＝捨てた直後の中身（メモリだけ）
    var airK = airKey(tid, cid), rvHash = '', airUndo = null, airNote = '', airReused = false;
    var resumeBox = el('div', { class: 'k-airband', style: 'display:flex;flex-direction:column;gap:6px;' });
    wrap.insertBefore(resumeBox, wrap.firstChild);
    function sameTr() { return String((window.state && state.trainerId) || '') === tid; }   // 設計51 関門②：送ったときのトレーナーのままか
    function airLoad() {
      if (!sameTr()) return null;
      var x = lsRead(airK);
      if (x.st === 'none') { if (airBadSeen[airK]) { delete airBadSeen[airK]; airNote = '前回の途中の内容は読めなかったため捨てました。'; } return null; }
      var r = x.st === 'ok' ? rvRestore(x.v, { tid: tid, cid: cid, scope: aiScope(), now: Date.now() }) : { ok: false };
      if (!r.ok) { lsDel(airK); if (!r.stale) airNote = '前回の途中の内容は読めなかったため捨てました。'; return null; }
      return r;
    }
    function airSave() {
      if (!rv || !sameTr()) return true;   // ★トレーナーが替わった画面からは前の人の鍵へ書かない
      purgeAiReviews();
      var now = Date.now();
      return lsSet(airK, { v: 1, tid: tid, cid: cid, day: today(), at: now, scope: aiScope(), hash: rvHash || '', rv: rvForSave(rv, aiScope()) });
    }
    function hhmm(at) { var d = new Date(at + 9 * 3600000); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); }
    function drawResume() {
      resumeBox.innerHTML = '';
      if (airNote) resumeBox.appendChild(el('div', { class: 'k-sub k-airnote', text: airNote }));
      if (rv || aiBusy) return;
      if (airUndo) {
        resumeBox.appendChild(el('div', { class: 'k-card k-airundo', style: 'display:flex;gap:8px;align-items:center;justify-content:space-between;' }, [el('div', { text: '前回の振り分けを捨てました' }),
          el('button', { type: 'button', class: 'k-btn out small k-airback', style: 'min-height:44px;margin:0;', text: '元に戻す', onclick: function () { lsSet(airK, airUndo); airUndo = null; drawResume(); } })]));
        return;
      }
      var L = airLoad();
      if (!L) { if (airNote && !resumeBox.firstChild) resumeBox.appendChild(el('div', { class: 'k-sub k-airnote', text: airNote })); return; }
      var t = reviewTally(L.rv, aiScope(), isAuto);
      resumeBox.appendChild(el('div', { class: 'k-card k-airresume', style: 'display:flex;flex-direction:column;gap:6px;' }, [
        helpRow(el('div', { style: 'font-weight:700;', text: '前回の振り分けが途中です（' + hhmm(L.at) + '・種目' + t.ex + '・セット' + t.sets + '）' }), AIR_KEEP_TEXT, 'k-airkeep'),
        el('div', { style: 'display:flex;gap:16px;' }, [
          el('button', { type: 'button', class: 'k-btn k-airgo', style: 'min-height:44px;margin:0;flex:1;', text: '続ける', onclick: function () { rv = L.rv; rvHash = L.hash; airNote = ''; airReused = false; res = null; err = ''; if (rvDirectPlace()) return; draw(); try { out.scrollIntoView({ block: 'start' }); } catch (e) {} } }),
          el('button', { type: 'button', class: 'k-btn out k-airdrop', style: 'min-height:44px;margin:0;flex:1;', text: '捨てて最初から', onclick: function () { var x = lsRead(airK); airUndo = x.st === 'ok' ? x.v : null; lsDel(airK); drawResume(); } })])]));
    }
    ta.oninput = function () {
      if (airUndo || airNote) { airUndo = null; airNote = ''; drawResume(); }
      var was = aiBusy; aiGen++; aiBusy = false;
      if (res || rv || err || ask || was) { res = null; rv = null; pendingB = null; dec = []; ui = []; ask = false; err = ''; planOpen = false; tlike = false; draw(); }
    };
    function allDecided() { return !!res && dec.every(function (d) { return !!d; }); }
    function read() {
      err = ''; ask = false; planOpen = false;
      lines0 = String(ta.value || '').split(/\r\n|\r|\n/);
      res = parseMemo(ta.value, today(), autoKnown, sugg);
      tlike = memoLooksTranscript(ta.value, res);
      dec = res.pending.map(function () { return null; });
      ui = res.pending.map(function (p) { return { name: (p.parsed && p.parsed.exercise) || '', open: false }; });
      autoJ = {};
      if (!res.items.length && !res.pending.length) { res = null; err = '読み取れる行がありませんでした。'; draw(); return; }
      if (!res.pending.length) { place(); return; }   // 設計56（CEO 判断）：日付の文だけでは止めない（記録の画面の上の1行で知らせる）
      if (MEMO_FUDA && !tlike && autoFill()) return;   // 設計104：決まるものは全部決めて札に。決まらない（名前・数値）ものだけカード
      draw();
      var first = out.querySelector(tlike ? '.k-imptguide' : '.k-impcard'); if (first) { try { first.scrollIntoView({ block: 'center' }); } catch (e) {} }
    }
    //   ---- 設計104・105：提案（makePlan）を全部当て、残りも全部既定で決める（設計104 改訂1：名前・数値もカードに残さない＝一覧に無い名前は新しい種目・宛先の無い数値は社内メモの札）
    //     ★今の card() が許す決定だけ（AI は aiActOk・お客様の欄は memoQuiet でなく字数の内）。pii の文は社内メモに入れない（捨てる札＝伏せた文）
    function autoAct(p, j) {
      var tx = String(p.text || ''), nSets = ((p.parsed && p.parsed.sets) || []).length;
      if (p.kind === 'name' && MEMO_HEALTH.test(tx)) return { act: 'discard' };   // 体のことの言葉の行は種目にしない（注意することの札）
      if (p.pii) return { act: 'discard' };
      //   設計104 改訂1：提案（種目のメモ・セットのメモ・足す・括弧）が今の決定で解けるなら、それ（前の名前を種目にした後で解けるものもある）
      if (p.propose && p.propose !== 'drop') {
        var pd = proposeDest(p, j), pa = pd ? proposeAct(p) : null;
        if (pa && (pa.act === 'addset' || pa.act === 'set') && !fits(j, pa)) pa = null;
        if (pa && (!p.ai || aiActOk(p, pa))) return pa;
      }
      if (p.kind === 'name') {
        //   設計104 改訂1（2026-12-13 オーナー決定）：名前の決まらない行もカードを出さない。行の途中の一覧の種目名（r3）＝その種目＋この文を種目のメモ
        if (p.r3) return { act: 'item', name: p.r3, part: null, r3: true };
        //   ひらがなを含みセットの続かない「名前」は文（例：フォームよかった）＝直前の種目のメモ（無ければ社内メモ）
        if (p.note != null || (!p.ai && !nSets && /[ぁ-ゖ]/.test(tx))) return exTarget(j) ? { act: 'exnote' } : { act: 'memo' };   // 名前の後ろの言葉（note）も同じ＝種目にしない
        var nm = exName((p.parsed && p.parsed.exercise) || '');
        if (!nm || MEMO_PII_WEAK.test(nm)) return { act: 'discard' };
        if (nm.length > EX_NAME_MAX) return { act: 'memo' };
        //   一覧に無い名前は新しい種目として入れる（橙の点＝確かめていない・保存の時に確かめる・名前はタップで直す）
        return { act: 'item', name: nm, part: null, nn: !isAuto(nm) };
      }
      if (p.kind === 'rule' || p.kind === 'paren') return (p.ai && MEMO_HEALTH.test(tx)) ? { act: 'discard' } : { act: 'memo' };   // 足せない（宛先が無い・上限）数値は社内メモの札（黙って捨てない）
      if (p.kind === 'limit' || p.kind === 'second_date' || p.caution || MEMO_HEALTH.test(tx)) return { act: 'discard' };
      if (p.kind === 'ai' && (p.cat === 'caution')) return { act: 'discard' };
      if (p.kind === 'ai' && (p.cat === 'member' || p.cat === 'todo')) return !memoQuiet(tx) && tx.length <= (p.cat === 'member' ? MEMBER_MAX.message : MEMBER_MAX.todoLen) ? { act: p.cat } : { act: 'discard' };
      if (MEMO_PII_WEAK.test(tx)) return { act: 'discard' };
      return { act: 'memo' };
    }
    function autoFill() {
      var plan = makePlan();
      plan.forEach(function (x) { dec[x.j] = x.d; autoJ[x.j] = true; });
      res.pending.forEach(function (p, j) {
        if (dec[j]) return;
        var d = autoAct(p, j);
        if (d && p.ai && !aiActOk(p, d)) d = aiActOk(p, { act: 'memo' }) ? { act: 'memo' } : { act: 'discard' };   // 設計104 改訂1：AI に許されない決定は社内メモか捨てるの札
        if (!d) return;
        dec[j] = d; autoJ[j] = true;
      });
      if (allDecided()) { place(); return true; }
      draw();
      var first = out.querySelector('.k-impcard'); if (first) { try { first.scrollIntoView({ block: 'center' }); } catch (e) {} }
      return true;
    }
    //   決定待ちの名前を、メモの行の順の位置に入れる：その行より前だけを読み取り直して、前にある種目の数を数える（読み取りの関数は変えない）
    function posOf(p) { if (p.pos != null) return p.pos; return parseMemo(lines0.slice(0, p.lines[0] - 1).join('\n'), today(), autoKnown, sugg).items.length; }
    //   ---- 設計39：AI の下書き → 既存の res（items＋pending）。AI のセットは全部 addset の決定待ち（計画の一覧を通す）・✓なし
    //     ★名前が autoKnown と完全一致した種目だけ items。一致しない名前は sets を持たない name＋その後ろの rule（pendItem）
    function aiToRes(dr) {
      var items = [], pending = [], sq = 0;
      function P(o) { o.ai = true; o.lines = []; o.label = 'AIの下書き'; o.pos = items.length; pending.push(o); return pending.length - 1; }
      function str(v) { return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''; }
      function wl(w) { return w == null ? '自重' : String(w) + 'kg'; }
      (Array.isArray(dr.exercises) ? dr.exercises : []).forEach(function (e) {
        var name = exName(e.name), heard = str(e.heard), label = name || heard || '種目';
        var quiet = [], sets = [], evs = [];
        (Array.isArray(e.sets) ? e.sets : []).forEach(function (st) {
          var o = { w: st.w == null ? '' : String(st.w), r: String(st.r), assist: null, forced: false, drops: [], sq: ++sq };
          var nt = str(st.note);
          if (nt && !memoQuiet(nt)) o.note = nt; else if (nt) quiet.push(label + '：' + nt);
          sets.push(o); evs.push('「' + str(st.evidence) + '」');
        });
        var evText = evs.join('／');
        if (name && isAuto(name)) {
          var idx = items.push({ exercise: name, sets: [], doneOnly: true }) - 1;
          if (sets.length) P({ kind: 'rule', item: idx, text: name + '：' + evText, parsed: { exercise: name, sets: sets }, propose: 'addset' });
        } else if (name || heard) {
          var nj = P({ kind: 'name', text: label + (heard && heard !== label ? '（聞こえた言葉：' + heard + '）' : ''), after: null, prevPend: null, candidates: [], parsed: { exercise: label, sets: [] } });   // ★切り詰めない（設計52 関門②）
          if (sets.length) P({ kind: 'rule', pendItem: nj, text: label + '：' + evText, parsed: { exercise: label, sets: sets }, propose: 'addset' });
        } else sets.forEach(function (o, i) { P({ kind: 'aiunv', text: '（種目名なし）' + wl(o.w === '' ? null : o.w) + '×' + o.r + ' ' + evs[i] }); });
        (Array.isArray(e.unverified) ? e.unverified : []).forEach(function (u) {
          var ev = str(u.evidence);
          P({ kind: 'aiunv', text: label + ' ' + wl(u.w) + '×' + (u.r == null ? '?' : u.r) + (ev ? '（「' + ev + '」）' : '') + '　文字起こしの中で数字を確かめられません' });
        });
        var en = str(e.note);
        if (en) P({ kind: 'ai', cat: 'coaching', text: label + '：' + en, propose: memoQuiet(en) ? null : 'memo' });
        quiet.forEach(function (t) { P({ kind: 'ai', cat: 'coaching', text: t, propose: null }); });
      });
      function list(k) { return (Array.isArray(dr[k]) ? dr[k] : []).map(str).filter(Boolean); }
      list('coaching').forEach(function (t) { P({ kind: 'ai', cat: 'coaching', text: t, propose: memoQuiet(t) ? null : 'memo' }); });
      list('hearing').forEach(function (t) { P({ kind: 'ai', cat: 'hearing', text: 'ヒアリング：' + t, propose: memoQuiet(t) ? null : 'memo' }); });
      list('caution').forEach(function (t) { P({ kind: 'ai', cat: 'caution', text: t }); });
      var mm = str(dr.member_message);
      if (mm) P({ kind: 'ai', cat: 'member', text: mm });
      list('member_todo').forEach(function (t) { P({ kind: 'ai', cat: 'todo', text: t }); });
      return { date: null, items: items, pending: pending, ai: true };
    }
    //   設計39 改訂3：AI の rule の宛先（item＝一覧の種目／pendItem＝自分より前の AI の name を「種目にした」ときだけ）。表示・提案・カード・組み立て・許可が全部これを使う
    function ruleTarget(p) {
      if (p.item != null) return (typeof p.item === 'number' && res.items[p.item]) ? { base: p.item, name: res.items[p.item].exercise } : null;
      if (p.ai && p.pendItem != null) {
        var k = p.pendItem, me = res.pending.indexOf(p), q = res.pending[k];
        if (typeof k === 'number' && k >= 0 && k < me && q && q.ai && q.kind === 'name' && dec[k] && dec[k].act === 'item') return { pend: k, name: dec[k].name };
      }
      return null;
    }
    function aiActOk(p, d) {
      var key = p.kind === 'ai' ? p.cat : p.kind, ok = AI_ACTS[key];
      if (!ok || ok.indexOf(d.act) < 0) return false;
      if ((p.kind === 'ai' || p.kind === 'aiunv' || p.kind === 'rule') && d.act !== 'discard' && d.act !== 'addset' && MEMO_HEALTH.test(String(p.text || ''))) return false;   // 関門② 高1：健康語の文は捨てるだけ
      if (p.kind === 'rule' && d.act === 'addset' && !ruleTarget(p)) return false;
      return true;
    }
    //   設計39：文字起こしを Worker へ送り、AI の下書きを受け取る（I76）。★送るのはこの1回だけ・kWrite（読み直して退避）は使わない
    function aiSend(force) {
      if (aiBusy) return;
      force = force === true;   // ★ボタンの onclick はイベントを渡す＝true のときだけ「振り分け直す」
      var text = memoDropNames(String(ta.value || '')).trim();   // 設計102 N5（関門②）：「〇〇様」だけの行は外へ送らない
      err = ''; ask = false; planOpen = false;
      if (!text) { err = '文字起こしを貼ってください。'; draw(); return; }
      if (text.length > AI_TEXT_MAX) { err = aiErr({ code: 'AI_TOO_LONG' }); draw(); return; }
      adoptFreshToken();
      if (tokenNeedsRefresh()) { err = AI_STALE; draw(); return; }   // ★送らない・読み直さない（原文を保存領域へ退避できない＝I63）
      var known = [];
      autoKnown.forEach(function (n) { var x = exName(n); if (x && x.length <= EX_NAME_MAX && known.indexOf(x) < 0) known.push(x); });
      var gen = ++aiGen; aiBusy = true; res = null; rv = null; pendingB = null; airReused = false; draw();
      //   設計51：同じ文字起こし（しるしが一致）の一時保存があれば送らずに出す（回数・料金を使わない）。短い・しるしを作れない・振り分け直す＝今どおり送る
      airHashOf(tid, cid, text).then(function (h) {
        if (gen !== aiGen || !out.isConnected || cur.customerId !== cid || !sameTr()) return;   // ★トレーナーが替わった＝捨てる（関門② 1）
        if (h && !force) {
          var L = airLoad();
          if (L && L.hash === h) { aiBusy = false; rv = L.rv; rvHash = h; airReused = true; airNote = ''; if (rvDirectPlace()) return; draw(); try { out.scrollIntoView({ block: 'start' }); } catch (e) {} return; }
        }
        aiPost(text, known, gen, h);
      });
    }
    function aiPost(text, known, gen, hash) {
      //   設計49：client_ai_format:2＝この画面は v2 を扱える（Worker は設定が v2 のときだけ v2 を返す）。clientReqId＝記録と失敗の1行を突き合わせる番号
      //     画面の締切 110秒（Worker の 90秒より長く）。超えたら応答を捨てて1行で知らせる
      var reqNo = newReqId(), ac = window.AbortController ? new AbortController() : null;
      var tmo = setTimeout(function () { if (ac) try { ac.abort(); } catch (e) {} }, AI_UI_TIMEOUT_MS);
      var opt = { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'k_aiDraft', idToken: idToken, customerId: cid, text: text, known: known.slice(0, 600), client_ai_format: 2, clientReqId: reqNo }) };
      if (ac) opt.signal = ac.signal;
      fetch(String(EDGE_URL).replace(/\/+$/, '') + '/karte/ai-draft', opt)
        .then(function (r) { return r.json().catch(function () { return { success: false, code: 'BAD_RESPONSE' }; }); }, function (e) { return { success: false, code: e && e.name === 'AbortError' ? 'AI_UI_TIMEOUT' : 'NETWORK' }; })
        .then(function (r) {
          clearTimeout(tmo);
          if (gen !== aiGen || !out.isConnected || cur.customerId !== cid || !sameTr()) return;   // 文字を変えた・画面を離れた・別の顧客・別のトレーナー＝捨てる（保存もしない）
          aiBusy = false;
          if (!r || !r.success || !r.draft || typeof r.draft !== 'object') { err = aiErr(r) + '（番号 ' + reqNo.slice(-4) + '）'; draw(); return; }
          if (r.draft.v === 2) {
            try { rv = reviewFromDraft(r.draft, isAuto, aiScope()); } catch (e) { rv = null; err = aiErr({ code: 'AI_BAD_OUTPUT' }); draw(); return; }
            rvHash = hash || '';   // 設計51：新しい結果で一時保存を上書き（drawReview の rvFoot が保存する）
            lines0 = []; res = null;
            if (rvDirectPlace()) return;   // 設計104：確かめることが無ければ確認の画面を挟まず札に
            draw();
            try { out.scrollIntoView({ block: 'start' }); } catch (e) {}
            return;
          }
          var rr;
          try { rr = aiToRes(r.draft); } catch (e) { err = aiErr({ code: 'AI_BAD_OUTPUT' }); draw(); return; }
          lines0 = [];
          res = rr;
          dec = res.pending.map(function () { return null; });
          ui = res.pending.map(function (p) { return { name: (p.parsed && p.parsed.exercise) || '', open: false }; });
          if (!res.items.length && !res.pending.length) { res = null; err = 'AIの下書きに入れられる内容がありませんでした。'; draw(); return; }
          if (!res.pending.length) { place(); return; }
          autoJ = {};
          if (MEMO_FUDA && autoFill()) return;   // 設計104
          draw();
          var first = out.querySelector('.k-impcard'); if (first) { try { first.scrollIntoView({ block: 'center' }); } catch (e) {} }
        });
    }
    //   設計41 F・G：いまの決定（dec）を pending の順に再生して、種目とセットを組み立てる。build・makePlan・カードで同じ関数を使う（数え方を1つに）
    //     セットは通し番号 sq の順に並べ直す（自動・括弧・addset・名前の下見・メモが運ぶセットを、メモの行の順にそろえる）。
    //     addset は足すと 1種目10セット・合計60段（ドロップ込み）を超えるなら1つも足さない＝blocked。lite＝並べ替えとメモの付け先だけ（画面の判定用・posOf を呼ばない）
    function assemble(lite) {
      function wrap(st) { var e = { sq: st.sq, s: impSet(st) }; if (st.note) { e.s.note = String(st.note).slice(0, 200); e.s.frx = [e.s.note]; } return e; }   // 設計104：frx＝札にする断片
      var base = res.items.map(function (it) {
        var o = { exercise: it.exercise, sets: it.sets.map(wrap), fromMemo: true };
        if (it.doneOnly) o.doneOnly = false;   // 数字の無い種目の印は外して入れる（設計78：保存のときに回数の有無で決める）
        return o;
      });
      var memos = [], named = [], exnotes = [], snotes = [], namedBy = {}, blocked = {}, nSet = 0, members = [], todos = [], healths = [], drops = [];
      function every() { return base.concat(named.map(function (x) { return x.item; })); }
      function tot() { var n = 0; every().forEach(function (o) { o.sets.forEach(function (e) { n += 1 + ((e.s.drops || []).length); }); }); return n; }
      res.pending.forEach(function (p, j) {
        var d = dec[j];
        if (!d) return;
        //   設計39 改訂2 高4：AI の決定待ちは許す決定だけ（組み立て本番だけで確かめる＝画面の判定 lite では投げない）
        if (!lite && p.ai && !aiActOk(p, d)) throw new Error('AI_ACT');
        if (d.act === 'discard') { var dt = pendText(p); if (dt) ((p.caution || p.cat === 'caution' || MEMO_HEALTH.test(String(p.text || ''))) ? healths : drops).push(dt); }   // 設計104：捨てた文も札に（pii は伏せた文・健康は注意すること）
        else if (d.act === 'memo') memos.push(p.text);
        else if (d.act === 'member') members.push(String(p.text));
        else if (d.act === 'todo') todos.push(String(p.text));
        else if (d.act === 'exnote') {
          //   種目の下に書いたメモ：その種目の1セット目のメモへ（お客様には出ない）。名前の決定待ちの下の数値は、その種目のセットにする（メモの行が種目と数値の間にあった）
          //   ★宛先は今の決定から解き直す（画面で選んだ後に前の決定が変わっていたら入れない・黙って別の種目へ入れない）
          var tg = exTarget(j), tit = !tg ? null : tg.base != null ? base[tg.base] : namedBy[tg.pend];
          if (!tit) { memos.push(p.text); return; }
          var carried = ((p.parsed && p.parsed.sets) || []).map(wrap);
          if (carried.length) { tit.sets = tit.sets.concat(carried); delete tit.doneOnly; }
          exnotes.push({ it: tit, text: exNoteText(p) });
        }
        //   設計40 G3・設計41 F：数値の後ろの文を、そのセット（通し番号）のメモへ。付け先は並べ替えた後に探す
        else if (d.act === 'setnote') snotes.push({ sq: p.setSq, text: String(p.text).trim() });
        else if (d.act === 'set' && p.item != null && base[p.item]) {
          var e0 = wrap(p.parsed.sets[0]); if (d.note && p.parsed.paren) { e0.s.note = String(p.parsed.paren).slice(0, 200); e0.s.frx = [e0.s.note]; }
          if (base[p.item].sets.length + 1 > MEMO_LIMITS.setsPerOrd || tot() + 1 + ((e0.s.drops || []).length) > MEMO_LIMITS.total) { blocked[j] = true; return; }
          base[p.item].sets.push(e0);
        }
        else if (d.act === 'addset') {
          //   設計41：規則で読んだ数値（R2・R5・R7・R8・R10）。上限を超えるなら1つも足さない
          var ti = p.item != null ? base[p.item] : null, add = (p.parsed.sets || []).map(wrap);
          if (!ti && p.ai && p.pendItem != null) { var rt = ruleTarget(p); ti = rt && rt.pend != null ? (namedBy[rt.pend] || null) : null; }   // 設計39：種目にした AI の名前へ
          var nd = add.reduce(function (n, e) { return n + 1 + ((e.s.drops || []).length); }, 0);
          if (!ti || ti.sets.length + add.length > MEMO_LIMITS.setsPerOrd || tot() + nd > MEMO_LIMITS.total) { blocked[j] = true; return; }
          ti.sets = ti.sets.concat(add); delete ti.doneOnly;
        }
        else if (d.act === 'item') {
          var it = { exercise: d.name, sets: ((p.parsed && p.parsed.sets) || []).map(wrap), fromMemo: true };
          if (!it.sets.length) it.doneOnly = false;
          if (d.part) it.regPart = d.part;
          if (d.nn) it.nn = 1;   // 設計104 改訂1：一覧に無い名前を読み取りが新しい種目にした＝確かめていない（橙の点・保存の時に確かめる）
          namedBy[j] = it;
          named.push({ pos: lite ? 0 : posOf(p), item: it });
          if (d.r3) exnotes.push({ it: it, text: String(p.text).trim() });   // 設計41 R3：行の途中の種目名。原文の全体をその種目のメモに（つながない）
        }
      });
      var live = {};
      every().forEach(function (o) { o.sets.sort(function (a, b) { return a.sq - b.sq; }); o.sets.forEach(function (e) { live[e.sq] = o; }); });
      if (lite) return { blocked: blocked, live: live };
      snotes.forEach(function (x) {
        var o = x.sq != null ? live[x.sq] : null, e = o ? o.sets.filter(function (q) { return q.sq === x.sq; })[0] : null;
        if (!e) { var hx = x.sq != null ? sqInfo(x.sq) : null; memos.push((hx ? hx.exercise + '：' : '') + x.text); return; }   // そのセットが入らなかった（捨てた・上限）＝種目名を付けて社内メモへ（切らない）
        if (frFits(e.s, x.text)) { frAddX(e.s, x.text); nSet++; } else memos.push(o.exercise + '：' + x.text);
      });
      every().forEach(function (o) { o.sets = o.sets.map(function (e) { return e.s; }); });
      var items = [];
      for (var i = 0; i <= base.length; i++) {
        named.forEach(function (x) { if (x.pos === i) items.push(x.item); });
        if (i < base.length) items.push(base[i]);
      }
      named.forEach(function (x) { if (x.pos > base.length) items.push(x.item); });
      //   ★黙って捨てない：セットが無い種目（実施のみ）・200字を超える分は、種目名を付けて社内メモへ
      var nNote = 0;
      exnotes.forEach(function (x) {
        var it = x.it, s0 = it.sets[0];
        //   設計104：Worker が数字のある種目の種目のメモを受けるなら、種目のメモへ（1セット目に入れない）
        if (s0 && exNoteAllOk()) { if (frFits(it, x.text)) { frAddX(it, x.text); nNote++; } else memos.push(it.exercise + '：' + x.text); return; }
        if (s0 && frFits(s0, x.text)) { frAddX(s0, x.text); nNote++; return; }
        //   設計67：数字の無い種目（セットが無い）は種目のメモへ（Worker が受けるときだけ・200字まで）。入らなければ今どおり社内メモ
        if (!s0 && exNoteOk() && frFits(it, x.text)) { frAddX(it, x.text); nNote++; return; }
        memos.push(it.exercise + '：' + x.text);
      });
      return { items: items, memos: memos, nNote: nNote, nSet: nSet, blocked: blocked, members: members, todos: todos, healths: healths, drops: drops };
    }
    function build() { return assemble(false); }
    //   設計41 G：その決定を足しても上限に収まるか（いまの決定を全部再生した上で判定）。dec 本体は変えない
    function fits(j, d) {
      var real = dec, dd = dec.slice(); dd[j] = d; dec = dd;
      try { return !assemble(true).blocked[j]; } finally { dec = real; }
    }
    function liveSq(sq) { return sq != null && !!assemble(true).live[sq]; }
    //   通し番号のセットがどの種目のどれか（行き先の文に使う）
    function sqInfo(sq) {
      var hit = null;
      res.items.forEach(function (it) { it.sets.forEach(function (st) { if (st.sq === sq) hit = { exercise: it.exercise, set: st }; }); });
      if (!hit) res.pending.forEach(function (p) { ((p.parsed && p.parsed.sets) || []).forEach(function (st) { if (st.sq === sq) hit = { exercise: p.item != null && res.items[p.item] ? res.items[p.item].exercise : p.parsed.exercise, set: st }; }); });
      return hit;
    }
    //   下書きへ入れる（5-3）。空なら日付をメモの日付に。種目があれば、日付が違えば入れない・同じ（または日付の行が無い）なら2択
    //   設計56（CEO 判断）：取り込みで記録の日付を変えるのは、下書きが完全に空（種目・社内メモ・お客様へ・次回まで が全部空）のときだけ。
    //     少しでも中身があれば日付は変えない（メモの日付が違っても止めない・違うことだけを確認画面に出す）
    function draftEmpty(T) {
      if (!T) return true;
      var m = (T.member && typeof T.member === 'object') ? T.member : {};
      if (T.bins && ['memo', 'member', 'todo'].some(function (k) { return Array.isArray(T.bins[k]) && T.bins[k].length; })) return false;   // 設計104：札が残っている
      return !(T.items || []).length && !String(T.memo || '').trim() && !String(m.message || '').trim() && !(Array.isArray(m.todo) && m.todo.some(function (x) { return String(x || '').trim(); }));
    }
    function dateNote() {   // 確認画面に出す1行（無ければ null）
      var rdate = res ? res.date : null; if (!rdate) return null;
      var T = draftNow(), cdate = T ? T.sessionDate : today();
      if (rdate === cdate) return null;
      return draftEmpty(T) ? '記録の日付を ' + md(rdate) + ' にします（メモの日付）' : 'メモの日付（' + md(rdate) + '）と記録の日付（' + md(cdate) + '）が違います';
    }
    function place() {
      var T = draftNow();
      if (T && (T.pending || T.mpending || T.memoPending)) { err = '前回の保存の結果を確かめるまで取り込めません。'; draw(); return; }
      if (T && (T.items || []).length && !MEMO_FUDA) { ask = true; draw(); var ak = out.querySelector('.k-impask'); if (ak) { try { ak.scrollIntoView({ block: 'center' }); } catch (e) {} } return; }   // ★下の帯で押した人に見える所へ（2026-11-26）
      commit();
    }
    function commit() {
      var T = draftNow();
      if (T && (T.pending || T.mpending || T.memoPending)) { err = '前回の保存の結果を確かめるまで取り込めません。'; ask = false; draw(); return; }
      var wasEmpty = draftEmpty(T);   // 設計56：中身が少しでもあれば記録の日付は変えない
      var cdate0 = T ? T.sessionDate : today();
      if (!T) T = { v: 1, tid: tid, cid: cid, sessionDate: today(), items: [], reqId: newReqId(), pending: null, at: Date.now() };
      var rdate = res ? res.date : null;
      if (wasEmpty && rdate) T.sessionDate = rdate;
      var b;
      try { b = pendingB || build(); } catch (e) { ask = false; err = 'この選び方では入れられません。カードを選び直してください。'; draw(); return; }   // ★下書きは変えない
      var all = (T.items || []).concat(b.items);
      //   上限（20種目・1種目10セット・合計60＝ドロップも数える）。超えるなら入れない（黙って切らない）
      //   ★設計41 G：決めたセットが上限で入らなかった（blocked）ものが1つでもあれば、取り込み全体を止める（黙って落とさない）
      if (Object.keys(b.blocked).length || all.length > 20 || totalSets(all) > TR_TOTAL || b.items.some(function (it) { return it.sets.length > 10; })) {
        ask = false; err = '上限（20種目・1種目10セット・合計60セット。ドロップも1つと数えます）を超えるため入れられません。どれかを捨てるか、いまの記録を保存してから取り込んでください。'; draw(); return;
      }
      //   設計39：お客様に見える欄（お客様へ・次回までに）。入らなければ取り込み全体を止める（途中まで入れない）。お客様に出るのは記録の画面で「保存する」を押したときだけ
      var mNew = null, mSkip = 0, mAdded = 0;
      if (!MEMO_FUDA && (b.members.length || b.todos.length)) {
        var m0 = (T.member && typeof T.member === 'object') ? T.member : {};
        mNew = { message: String(m0.message || ''), todo: Array.isArray(m0.todo) ? m0.todo.slice() : [], tags: Array.isArray(m0.tags) ? m0.tags.slice() : [] };
        while (mNew.todo.length < MEMBER_MAX.todo) mNew.todo.push('');
        //   設計64：お客様へは足す文の全部の行が既にあれば重ねない（1行でも新しければ文ごと今どおり末尾へ＝見出しの組み立てを崩さない）。次回までには同じ項目が既にあれば重ねない（違う文は今どおり末尾へ）
        if (b.members.length) { var addM = b.members.join('\n'); if (memoMerge(mNew.message, [addM]).added.length === 0) mSkip++; else { mAdded++; mNew.message = mNew.message.trim() ? mNew.message.replace(/\s+$/, '') + '\n' + addM : addM; } }
        var tdSeen = Object.create(null); mNew.todo.forEach(function (v) { var k = sameKey(v); if (k) tdSeen[k] = 1; });
        var tdAdd = []; b.todos.forEach(function (t) { var k = sameKey(t); if (!k) return; if (tdSeen[k]) { mSkip++; return; } tdSeen[k] = 1; tdAdd.push(t); });
        var free = []; mNew.todo.forEach(function (v, i) { if (i < MEMBER_MAX.todo && !String(v || '').trim()) free.push(i); });
        if (mNew.message.length > MEMBER_MAX.message || tdAdd.length > free.length || tdAdd.some(function (t) { return t.length > MEMBER_MAX.todoLen; })) {
          ask = false; err = 'お客様に見える欄に入りきりません（お客様へ' + MEMBER_MAX.message + '字・次回までに' + MEMBER_MAX.todo + 'つ）。どれかを社内メモか捨てるにしてください。'; draw(); return;
        }
        tdAdd.forEach(function (t, i) { mNew.todo[free[i]] = t; });
        mAdded += tdAdd.length;
      }
      var first = (T.items || []).length;
      var FM = MEMO_FUDA ? fudaMemOf(key) : null, fh = [], fdp = [];
      if (MEMO_FUDA) {
        //   設計104：文は全部「札」に（未確認）。健康の言葉の断片はセット・種目に置かず注意すること（メモリだけ・I106 ③）
        var toChips = function (o) {
          delete o.memoOpen;
          var parts = frOf(o.note, o.frx), keep = [];
          delete o.frx; delete o.note; delete o.nq; delete o.fr;
          parts.forEach(function (t) { if (MEMO_HEALTH.test(t)) fh.push(frMake(t)); else keep.push(frMake(t, 1)); });
          if (keep.length) { o.fr = keep; frSync(o); }
        };
        b.items.forEach(function (it) { toChips(it); (it.sets || []).forEach(toChips); });
      } else {
        //   設計103：読み取る・AI で入れた文は「未確認」（✎ を開くまでお客様に出さない）。開いた状態では入れない
        b.items.forEach(function (it) {
          delete it.memoOpen; delete it.frx; if (String(it.note || '').trim()) it.nq = 1;
          (it.sets || []).forEach(function (st) { delete st.memoOpen; delete st.frx; if (String(st.note || '').trim()) st.nq = 1; });
        });
      }
      T.items = all;
      if (MEMO_FUDA) {
        //   下の箱：社内メモ・お客様へ・次回までには下書き（未確認）／注意すること・捨てるはメモリだけ。お客様の欄は今のカードと同じ決まり（memoQuiet でない・字数の内）
        var bins = T.bins && typeof T.bins === 'object' ? T.bins : {};
        ['memo', 'member', 'todo'].forEach(function (k) { if (!Array.isArray(bins[k])) bins[k] = []; });
        var putB = function (t, k, lim) {
          t = String(t == null ? '' : t).trim(); if (!t) return;
          if (MEMO_HEALTH.test(t)) { fh.push(frMake(t)); return; }
          if (lim && memoQuiet(t)) { fdp.push(frMake(t)); return; }
          if (lim && t.length > lim) { bins.memo.push(frMake(t, 1)); return; }
          bins[k].push(frMake(t, lim && b.memberOk === true ? 0 : 1));
        };
        b.memos.forEach(function (t) { putB(t, 'memo', 0); });
        (b.members || []).forEach(function (t) { putB(t, 'member', MEMBER_MAX.message); });
        (b.todos || []).forEach(function (t) { putB(t, 'todo', MEMBER_MAX.todoLen); });
        (b.healths || []).forEach(function (t) { if (String(t || '').trim()) fh.push(frMake(t)); });
        (b.drops || []).forEach(function (t) { if (String(t || '').trim()) fdp.push(frMake(t)); });
        T.bins = bins;
      } else {
        if (mNew) T.member = mNew;
        //   選んだものだけ社内メモの末尾へ。設計64：いまの社内メモにある行・この下書きの中で前に出た行と同じ行は重ねない（既存の行は変えない）
        var mm = memoMerge(T.memo, b.memos);
        if (mm.added.length) T.memo = mm.text;
        //   設計49・設計63：社内メモは NOTE_MAX 字まで（Worker も超えたら受けない）。超えるなら入れない（切らない・下書きは変えない）
        if (b.memoMax && String(T.memo || '').length > b.memoMax) { ask = false; err = '社内メモが' + b.memoMax + '字を超えます（' + String(T.memo).length + '字）。どれかを外してください。'; draw(); return; }
      }
      T.openEi = first;
      T.at = Date.now();
      if (!lsSet(key, T)) { err = 'この端末に下書きを残せないため、入れられませんでした。'; errSticky = true; ask = false; draw(); return; }
      if (FM) { FM.health = FM.health.concat(fh); FM.drop = FM.drop.concat(fdp); }   // 設計104：下書きに残せた後だけメモリの札を足す
      if (rv) { lsDel(airK); rvHash = ''; }   // 設計51：記録の画面に入れたら一時保存を消す（続きから出すと二重に入る）
      var ns = 0, nd = 0; b.items.forEach(function (it) { it.sets.forEach(function (st) { ns++; nd += (st.drops || []).length; }); });
      //   設計65（2026-11-26 オーナー「一枚目も説明不要」）：入れた直後は「n種目を入れました」だけの短い通知（行き先・重ねなかった数・✓の説明は出さない）
      var dateSet = !!(rdate && wasEmpty && rdate !== cdate0);
      trImportMsg = { cid: cid, text: (dateSet ? md(rdate) + ' に ' : '') + (b.items.length ? b.items.length + '種目を入れました' : '入れました') };
      //   設計56（CEO 判断）：日付は記録の画面に戻った直後の上の1行で知らせる（次の描き直しまで）
      if (rdate && rdate !== cdate0 && !wasEmpty) trImportMsg.date = 'メモの日付（' + md(rdate) + '）と記録の日付（' + md(cdate0) + '）が違います';   // 判断が要る食い違いだけ残す
      res = null; rv = null; pendingB = null; dec = []; ui = [];
      goBack();
    }
    function exNoteText(p) { if (p.note != null) return String(p.note).trim(); return p.kind === 'name' ? memoBullet(String(lines0[p.lines[0] - 1] || p.parsed.exercise).trim()) : String(p.text).trim(); }   // 箇条書きの記号は外す（設計40 G8）
    //   設計40：提案の行き先の文（計画の一覧・カードの「提案：」・決めた後の表示で同じ文を使う）
    //   設計41 F：宛先はセットの通し番号。そのセットがいまの決定で入っているときだけ選べる（括弧・規則のセットは、決まってから）
    function setNoteOk(p) { return p.setSq != null && liveSq(p.setSq); }
    function setNoteDest(p) { var h = sqInfo(p.setSq); return '「' + (h ? h.exercise : '') + '」の ' + (h ? impLine([h.set]) : '') + ' のセットのメモ'; }
    function exNoteDest(p, j) { var nm = exTargetName(exTarget(j)); return '「' + nm + '」のメモ' + (p.parsed && p.parsed.sets && p.parsed.sets.length ? '。下の数値も「' + nm + '」のセットにする' : ''); }
    function ruleNote(p) { var n = (p.parsed.sets || []).map(function (st) { return st.note; }).filter(Boolean); return n.length ? '（セットのメモ「' + n.join('・') + '」）' : ''; }
    function addSetDest(p) { var t = ruleTarget(p); return '「' + (t ? t.name : '') + '」に ' + impLine(p.parsed.sets) + ' を足す' + ruleNote(p); }
    function parenSetDest(p) { return '「' + res.items[p.item].exercise + '」に ' + impLine(p.parsed.sets) + ' を足し、括弧の中「' + p.parsed.paren + '」をそのセットのメモに'; }
    function proposeDest(p, j) {
      if (p.propose === 'drop') return '捨てる';
      if (p.propose === 'setnote') return setNoteOk(p) ? setNoteDest(p) + '（お客様には見えません）' : null;
      if (p.propose === 'exnote') return exTarget(j) ? exNoteDest(p, j) + '（お客様には見えません）' : null;
      if (p.propose === 'addset') return ruleTarget(p) ? addSetDest(p) : null;
      if (p.propose === 'memo') return '社内メモ（お客様には見えません）';   // 設計39：AI の指導のメモ・ヒアリング
      if (p.propose === 'parenset') return p.item != null && res.items[p.item] ? parenSetDest(p) + '（お客様には見えません）' : null;
      return null;
    }
    function proposeAct(p) { return p.propose === 'drop' ? { act: 'discard' } : p.propose === 'parenset' ? { act: 'set', note: true } : p.propose === 'memo' ? { act: 'memo' } : { act: p.propose }; }
    //   設計40 §4「提案どおりに決める」の計画：dec の写しの上で、添字の小さい順に、未決定で提案があり行き先が解けるものを決めていく
    //   （前の決定で後ろの宛先が解ける）。★dec 本体は変えない（開いただけでは決まらない）
    function makePlan() {
      var real = dec, dd = dec.slice(), list = [];
      dec = dd;
      try {
        res.pending.forEach(function (p, j) {
          if (dd[j] || !p.propose) return;
          var dest = proposeDest(p, j);
          if (!dest) return;
          var d = proposeAct(p);
          dd[j] = d;
          //   設計41 G：足すと上限を超えるもの（それまでの決定を全部再生した上で）は計画に入れない＝未決定のまま残す
          if ((d.act === 'addset' || d.act === 'set') && assemble(true).blocked[j]) { dd[j] = null; return; }
          list.push({ j: j, d: d, text: p.pii ? p.masked : p.text, dest: dest });
        });
      } finally { dec = real; }
      return list;
    }
    //   メモの宛先：{ base: items の添字 } か { pend: 種目にした名前の決定待ちの添字 }。決まらないときは null（ボタンを出さない）
    //   ★prevPend は必ず自分より小さい添字＝たどるたびに減る（循環しない・件数の上限を置かない）
    function exTarget(j) {
      var p = res.pending[j];
      if (!p) return null;
      if (p.kind === 'line' || p.kind === 'tail') return p.item != null && res.items[p.item] ? { base: p.item } : null;
      while (p && p.kind === 'name') {
        if (p.after != null) return res.items[p.after] ? { base: p.after } : null;
        var pp = p.prevPend;
        if (pp == null || pp < 0 || pp >= j) return null;
        var dp = dec[pp];
        if (dp && dp.act === 'item') return { pend: pp };
        if (!dp || dp.act !== 'exnote') return null;
        j = pp; p = res.pending[pp];
      }
      return null;
    }
    function exTargetName(t) { return !t ? '' : t.base != null ? res.items[t.base].exercise : dec[t.pend].name; }
    function exNoteBtn(p, j) {   // 「直前の種目『〇〇』の1セット目のメモにする」（直前の種目が決まっているときだけ）
      var t = exTarget(j);
      if (!t) return null;
      return act('直前の種目「' + exTargetName(t) + '」のメモにする', function () { decide(j, { act: 'exnote' }); }, '');
    }
    //   前の決定を選び直したら、それを宛先にしていた「種目のメモ」の決定も外す（宛先が変わったまま残さない）
    function dropDependents(j) {
      //   設計41 F：選び直したもの（括弧・規則のセット）を宛先にしていた「セットのメモ」の決定も外す
      var mine = {}; ((res.pending[j] && res.pending[j].parsed && res.pending[j].parsed.sets) || []).forEach(function (st) { if (st.sq != null) mine[st.sq] = 1; });
      res.pending.forEach(function (q, k) { if (k > j && dec[k] && dec[k].act === 'setnote' && q.setSq != null && mine[q.setSq]) dec[k] = null; });
      //   設計39：AI の名前を選び直したら、そこを宛先にしていた AI の rule の「足す」も外す
      res.pending.forEach(function (q, k) { if (k > j && q.ai && q.pendItem === j && dec[k] && dec[k].act === 'addset') dec[k] = null; });
      res.pending.forEach(function (q, k) {
        if (k <= j || !dec[k] || dec[k].act !== 'exnote') return;
        for (var x = q, at = k; x && x.kind === 'name' && x.prevPend != null && x.prevPend >= 0 && x.prevPend < at; ) {
          if (x.prevPend === j) { dec[k] = null; dropDependents(k); return; }
          at = x.prevPend; x = res.pending[at];
        }
      });
    }
    function btnCol(kids) { return el('div', { class: 'k-impbtns' }, kids); }
    function act(text, fn, cls) { return el('button', { type: 'button', class: 'k-btn ' + (cls || 'out'), text: text, onclick: fn }); }
    function decide(j, d) { dec[j] = d; if (ui[j]) ui[j].err = ''; planOpen = false; if (MEMO_FUDA && res && !rv && autoFill()) return; draw(); }   // 設計104：決めたら残りを自動で決め直す（全部決まれば記録の画面へ）
    //   設計41 G：セットを足す決定は、いまの決定を全部再生して上限に収まるときだけ（超えるなら決めずにカードに理由を出す）
    function decideFit(j, d) {
      if (!fits(j, d)) { if (ui[j]) ui[j].err = '上限（1種目10セット・合計60セット。ドロップも1つと数えます）を超えるため入れられません。'; draw(); return; }
      decide(j, d);
    }
    function card(p, j) {
      var d = dec[j], u = ui[j];
      var c = el('div', { class: 'k-card k-impcard', 'data-kind': p.kind }, [
        el('div', { style: 'font-weight:700;', text: (p.kind === 'ai' ? AI_CAT[p.cat] : (p.ai && p.kind === 'rule') ? 'AI：読んだ数値（根拠を見て決めます）' : IMP_KIND[p.kind]) || '確かめが必要です' }),
        el('div', { class: 'k-sub', text: (p.lines && p.lines.length) ? p.lines.join('・') + '行目' : (p.label || '') }),
        el('div', { class: 'k-imptext', text: p.text })]);
      if (p.parsed && p.parsed.sets && p.parsed.sets.length && p.kind !== 'paren') c.appendChild(el('div', { class: 'k-sub', text: '読めた数値：' + impLine(p.parsed.sets) }));
      if (!d && p.propose) { var pd = proposeDest(p, j); if (pd) c.appendChild(el('div', { class: 'k-sub k-imppro', text: '提案：' + pd })); }
      if (d) {
        var t = d.act === 'discard' ? '捨てる' : d.act === 'memo' ? '社内メモに足す'
          : d.act === 'member' ? '「お客様へ」に入れる（お客様に見えます）' : d.act === 'todo' ? '「次回までに」に入れる（お客様に見えます）'
          : d.act === 'exnote' ? (function () { var nm = exTargetName(exTarget(j)); return '「' + nm + '」のメモにする（お客様には見えません）' + (p.parsed && p.parsed.sets && p.parsed.sets.length ? '。下の数値も「' + nm + '」のセットにする' : ''); })()
          : d.act === 'setnote' ? (setNoteOk(p) ? setNoteDest(p) + 'にする（お客様には見えません）' : '社内メモに足す')
          : d.act === 'set' ? (d.note ? '括弧の中をセットのメモに入れてセットにする' : '括弧を除いてセットにする')
          : d.act === 'addset' ? addSetDest(p)
          : '種目「' + d.name + '」にする' + (d.part ? '（' + label(PART_KEYS, d.part) + '）' : '') + (d.r3 ? '。この文をそのメモにする（お客様には見えません）' : '');
        c.appendChild(el('div', { class: 'k-impdone', style: 'font-weight:700;color:var(--k-acc);', text: '→ ' + t }));
        c.appendChild(btnCol([act('選び直す', function () { dec[j] = null; dropDependents(j); if (u) u.open = false; planOpen = false; draw(); })]));
        return c;
      }
      //   設計39：AI の文（指導のメモ・ヒアリング・体の状態・お客様へ・次回までに）と、数字を確かめられないセット。★一般の分岐に落とさない
      if (p.kind === 'ai' || p.kind === 'aiunv') {
        var cat = p.kind === 'aiunv' ? 'aiunv' : p.cat;
        if (cat === 'caution' || MEMO_HEALTH.test(String(p.text || ''))) {   // 健康語を含む文は体の状態と同じく捨てるだけ（関門② 高1）
          c.appendChild(el('div', { class: 'k-note-hint', style: 'margin:0;', text: '体のことは「注意すること」へ（ここからは入れません）' }));
          c.appendChild(btnCol([act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger')]));
          return c;
        }
        var kids = [];
        if (cat === 'member' || cat === 'todo') {
          c.appendChild(el('div', { class: 'k-sub', style: 'font-weight:700;color:var(--k-acc);', text: 'お客様にそのまま見えます' }));
          var lim = cat === 'member' ? MEMBER_MAX.message : MEMBER_MAX.todoLen;
          if (!memoQuiet(p.text) && String(p.text).length <= lim) kids.push(act(cat === 'member' ? '「お客様へ」に入れる' : '「次回までに」に入れる', function () { decide(j, { act: cat }); }, ''));
        }
        kids.push(act('社内メモに足す', function () { decide(j, { act: 'memo' }); }));
        kids.push(act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger'));
        c.appendChild(btnCol(kids));
        return c;
      }
      if (p.kind === 'name') {
        var nameOk = function () { var n = exName(u.name); return n.length >= 1 && n.length <= EX_NAME_MAX; };
        if ((p.candidates || []).length) {
          var cp = el('div', { class: 'k-pills', style: 'gap:6px;' });
          p.candidates.forEach(function (cd) {
            cp.appendChild(el('button', { type: 'button', class: 'k-pill k-impcand', 'data-source': cd.source, text: 'もしかして：' + cd.name, onclick: function () {
              //   ★autoKnown（登録済みの名前）だけ一押しで置き換える。最近の種目は名前の欄に仮に入れるだけ（部位を選んで「種目にする」まで決まらない・I71）
              if (cd.source === 'auto') { decide(j, { act: 'item', name: cd.name, part: null }); return; }
              u.name = cd.name; u.open = false; draw();
            } }));
          });
          c.appendChild(cp);
        }
        if (p.text.length <= EX_NAME_MAX || exName(u.name).length <= EX_NAME_MAX) {
          var ni = el('input', { type: 'text', maxlength: String(EX_NAME_MAX), 'aria-label': '種目名', 'data-nodirty': '1', autocomplete: 'off', value: u.name });
          ni.value = u.name;
          ni.oninput = function () { u.name = ni.value; };
          c.appendChild(ni);
        }
        if (u.open) {
          c.appendChild(el('div', { class: 'k-sub', text: '部位を選ぶ' }));
          var pp = el('div', { class: 'k-pills', role: 'radiogroup', 'aria-label': '部位', style: 'gap:6px;' });
          PART_KEYS.forEach(function (pk) { pp.appendChild(el('button', { type: 'button', role: 'radio', class: 'k-pill', 'aria-checked': 'false', 'data-part': pk[0], text: pk[1], onclick: function () {
            if (!nameOk()) { window.alert('種目名は1〜' + EX_NAME_MAX + '字で入れてください。'); return; }
            decide(j, { act: 'item', name: exName(u.name), part: pk[0] });
          } })); });
          c.appendChild(pp);
        }
        c.appendChild(btnCol([
          //   設計41 R3：行の途中に登録済みの種目名が1つだけある文。一括の計画には入れず、ここで選ぶ（原文の全体をその種目のメモに）
          p.r3 ? act('「' + p.r3 + '」を種目にして、この文をそのメモにする', function () { decide(j, { act: 'item', name: p.r3, part: null, r3: true }); }, '') : null,
          act('種目にする', function () {
            if (!nameOk()) { window.alert('種目名は1〜' + EX_NAME_MAX + '字で入れてください。'); return; }
            if (isAuto(exName(u.name))) { decide(j, { act: 'item', name: exName(u.name), part: null }); return; }   // 登録済みの名前を打ち直した
            u.open = true; draw();
          }, ''),
          exNoteBtn(p, j),
          act('社内メモに足す', function () { decide(j, { act: 'memo' }); }),
          act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger')]));
        return c;
      }
      if (p.kind === 'paren') {
        c.appendChild(el('div', { class: 'k-sub', text: 'セット：' + impLine(p.parsed.sets) + '　括弧の中：' + (p.parsed.paren || '') }));
        if (u && u.err) c.appendChild(msg(u.err, true));
        c.appendChild(btnCol([
          act('括弧を除いてセットにする', function () { decideFit(j, { act: 'set', note: false }); }, ''),
          act('括弧の中をセットのメモに入れてセットにする', function () { decideFit(j, { act: 'set', note: true }); }),
          act('社内メモに足す', function () { decide(j, { act: 'memo' }); }),
          act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger')]));
        return c;
      }
      if (p.kind === 'rule') {
        //   設計41：規則で読んだ数値。確かめてから足す（「いきます」は予告＝やり切ったかはトレーナーが見る）
        if (u && u.err) c.appendChild(msg(u.err, true));
        var rt = ruleTarget(p);
        //   設計39 改訂3：種目名をまだ決めていない／種目にしなかった AI の名前の下のセットは、足すボタンを出さない
        if (!rt && p.ai && p.pendItem != null) c.appendChild(el('div', { class: 'k-sub', text: dec[p.pendItem] ? '種目にしなかったため、社内メモに足すか捨ててください。' : '先に「' + (res.pending[p.pendItem] && res.pending[p.pendItem].parsed ? res.pending[p.pendItem].parsed.exercise : '') + '」の種目名を決めてください。' }));
        c.appendChild(btnCol([
          rt ? act('「' + rt.name + '」に ' + impLine(p.parsed.sets) + ' を足す', function () { decideFit(j, { act: 'addset' }); }, '') : null,
          (p.ai && MEMO_HEALTH.test(String(p.text || ''))) ? null : act('社内メモに足す', function () { decide(j, { act: 'memo' }); }),
          act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger')]));
        //   設計65：予告の数字の注意は見出しの「?」に畳む
        c.replaceChild(helpRow(c.firstChild, p.ai ? '数字は録音の文字起こしから読みました。根拠の文を見て、予告だけ・やり切れなかったセットは記録の画面で直してください。' : '話した数値は予告のことがあります。やり切れなかったセットは、記録の画面で直してください。', 'k-rulehelp'), c.firstChild);
        return c;
      }
      if (p.kind === 'limit' || p.kind === 'second_date') {
        if (p.kind === 'second_date') c.appendChild(el('div', { class: 'k-sub', text: String(p.text).split('\n')[0] + ' から後ろは、保存した後にもう一度取り込む（1回に1日分）' }));
        c.appendChild(btnCol([act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger')]));
        return c;
      }
      if (p.caution) {   // 設計102 N4：「情報:」の健康の言葉は、ここからは入れない（AI の体の状態と同じ・I55）
        c.appendChild(el('div', { class: 'k-note-hint', style: 'margin:0;', text: '体のことは「注意すること」へ（ここからは入れません）' }));
        c.appendChild(btnCol([act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger')]));
        return c;
      }
      c.appendChild(btnCol([setNoteOk(p) ? act(setNoteDest(p) + 'にする', function () { decide(j, { act: 'setnote' }); }, '') : null, exNoteBtn(p, j), act('社内メモに足す', function () { decide(j, { act: 'memo' }); }), act('捨てる', function () { decide(j, { act: 'discard' }); }, 'out k-danger')]));
      return c;
    }
    //   ---- 設計50：AI の振り分けの確認（1種目＝1枚の1行・欄の文章・お客様の欄は既定オフ）。rv は純粋なデータ・ここは描くだけ
    //     ★打つたびに描き直すのは、その種目のチップと下の帯だけ（入力中の欄を作り直さない＝フォーカスと IME を壊さない）
    var RV_CHIP = { match: ['文字起こしにある', '#e7f3ec', '#1f6b3e'], inferred: ['推測', '#fff4d6', '#7a5a00'], nobasis: ['根拠なし', '#fde8e6', '#a3341f'],
      edited: ['直した', '#e6ecf8', '#2b3a5e'], renamed: ['直した（種目名を変更）', '#e6ecf8', '#2b3a5e'], skip: ['入れない', '#eceef2', '#6b7280'], bad: ['書き方？', '#fde8e6', '#a3341f'] };
    var RV_TA = 'width:100%;box-sizing:border-box;min-height:88px;font-size:16px;line-height:1.6;padding:10px;border:1px solid #c9ced8;border-radius:10px;font-family:inherit;';
    function rvChips(ex, box) {
      box.innerHTML = '';
      rvTokens(ex, aiScope()).forEach(function (k, i) {
        var key = k.kind === 'set' ? k.st : k.kind, c = RV_CHIP[key];
        var txt = (i + 1) + '. ' + (k.hidden ? '?（体の話を含むため数字を出していません）' : k.text) + '　' + c[0] + (rv.restored && (key === 'match' || key === 'inferred' || key === 'nobasis') ? '（前回の判定）' : '');
        box.appendChild(el('span', { class: 'k-rvchip', 'data-st': key, style: 'display:inline-block;font-size:13px;padding:3px 8px;border-radius:999px;margin:0 6px 6px 0;background:' + c[1] + ';color:' + c[2] + ';' + (key === 'skip' ? 'text-decoration:line-through;' : '') + (key === 'bad' ? 'font-weight:700;' : ''), text: txt }));
      });
    }
    function rvEvText(o) {
      if (o.status === 'healthHidden') return AI_HH_TEXT;
      if (o.status === 'match') return '文字起こしにあります：「' + o.evidence + '」';
      if (o.status === 'inferred') return '推測' + (o.r == null || (o.w == null && !o.bw) ? '（数字が読み取れません）' : '') + '：「' + o.evidence + '」' + (o.unsure ? '（' + o.unsure + '）' : '');
      return '根拠が文字起こしに見つかりません' + (o.evidence ? '（AI の根拠：「' + o.evidence + '」）' : '') + (o.unsure ? '（' + o.unsure + '）' : '');
    }
    function rvNameBox(ex, box) {
      box.innerHTML = '';
      var ns = rvNameState(ex, isAuto);
      if (ns === 'health') box.appendChild(el('div', { class: 'k-sub', style: 'color:var(--k-warn);', text: '種目名に体のことの言葉は入れられません（「注意すること」へ）' }));
      //   設計52：一覧に無い名前でも止めない。部位は推定を既定にしたチップ（タップで7つの部位を開く）・もしかしての候補（最大2件・初期選択なし）
      if (ns === 'guessed' || ns === 'named') {
        var pk0 = ns === 'named' ? ex.part : guessPart(exName(ex.name));
        box.appendChild(el('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' }, [el('span', { class: 'k-sub', text: '一覧に無い種目です　部位：' }),
          el('button', { type: 'button', class: 'k-pill k-rvpart', 'data-part': pk0, 'aria-expanded': ex.partOpen ? 'true' : 'false', style: 'min-height:44px;', text: label(PART_KEYS, pk0) + (ns === 'guessed' ? '（推定）' : '') + ' ▾', onclick: function () { ex.partOpen = !ex.partOpen; rvNameBox(ex, box); } })]));
        if (ex.partOpen) {
          var pp = el('div', { class: 'k-pills', role: 'radiogroup', 'aria-label': '部位', style: 'gap:6px;' });
          PART_KEYS.forEach(function (pk) { pp.appendChild(el('button', { type: 'button', role: 'radio', class: 'k-pill' + (pk[0] === pk0 ? ' on' : ''), 'aria-checked': pk[0] === pk0 ? 'true' : 'false', 'data-part': pk[0], text: pk[1], onclick: function () { ex.part = pk[0]; ex.partFor = exName(ex.name); ex.partOpen = false; draw(); } })); });
          box.appendChild(pp);
        }
      }
      if (ns !== 'known' && ns !== 'empty') {
        var sg = exSuggest(ex.name, Object.keys(exMaster));
        if (sg.length) {
          var sb = el('div', { class: 'k-rvsuggs', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' }, [el('span', { class: 'k-sub', text: 'もしかして：' })]);
          sg.forEach(function (c) { sb.appendChild(el('button', { type: 'button', class: 'k-btn out small k-rvsugg', 'data-name': c.name, 'data-via': c.via, 'data-tier': String(c.tier), style: 'min-height:44px;margin:0;', text: exName(ex.name) + ' → ' + c.name, onclick: function () { ex.name = c.name; ex.partOpen = false; draw(); } })); });
          box.appendChild(sb);
        }
      }
      //   設計65：「種目名を変えたため…」は出さない（チップ「直した（種目名を変更）」が示す）
    }
    //   設計53：AI の確認画面の種目の並べ替え（色は種目の中で決まる＝順番に依らない）。並べ替えたら draw → rvFoot が一時保存する（設計51）
    var rvUd = null, rvMoveMsg = '';
    function rvReorder(from, to, keepFocus) {
      if (!rv || from === to || from < 0 || to < 0 || from >= rv.exercises.length || to >= rv.exercises.length) return;
      rv.exercises = moveIndex(rv.exercises, from, to);
      var mv = rv.exercises[to];
      rvMoveMsg = (exName(mv.name) || '種目') + 'を' + (to + 1) + '番目に動かしました';
      draw();
      if (keepFocus) { var g = out.querySelector('.k-rvex[data-id="' + mv.id + '"] .k-grip'); if (g) { try { g.focus(); } catch (e) {} } }
    }
    function rvGrip(ex) {
      var i = rv.exercises.indexOf(ex);
      return makeGrip({ label: exName(ex.name) || '種目', index: i, count: rv.exercises.length, scroller: cur.root,
        rows: function () { return Array.prototype.slice.call(out.querySelectorAll('.k-rvex')); },
        canMove: function () { return !!rv; }, onMove: rvReorder, onTap: function () { rvUd = rvUd === ex.id ? null : ex.id; draw(); },
        ctx: function () { return { items: rv ? rv.exercises : null, cid: cur.customerId === cid ? cid : null }; } });
    }
    function rvExCard(ex) {
      var c = el('div', { class: 'k-card k-rvex', 'data-id': ex.id, style: 'display:flex;flex-direction:column;gap:8px;' + (ex.off ? 'opacity:.45;' : '') });
      var ni = el('input', { type: 'text', class: 'k-rvname', maxlength: String(EX_NAME_MAX), 'aria-label': '種目名', 'data-nodirty': '1', autocomplete: 'off', style: 'flex:1;min-width:0;min-height:44px;font-size:16px;font-weight:700;' });
      ni.value = ex.name;
      var chips = el('div', { class: 'k-rvchips' }), nbox = el('div', { class: 'k-rvnamest' });
      ni.oninput = function () { ex.name = ni.value; rvNameBox(ex, nbox); rvChips(ex, chips); rvEdited(); };
      c.appendChild(el('div', { style: 'display:flex;gap:8px;align-items:center;' }, [ni,
        el('button', { type: 'button', class: 'k-btn small out k-rvoff', style: 'min-height:44px;margin:0;flex:none;', text: ex.off ? '戻す' : '外す', onclick: function () { ex.off = !ex.off; draw(); } }),
        rv.exercises.length > 1 ? rvGrip(ex) : null]));   // 設計53：つまみは右端
      if (rvUd === ex.id) c.appendChild(gripUpDown(exName(ex.name) || '種目', rv.exercises.indexOf(ex), rv.exercises.length, rvReorder));
      if (ex.off) return c;
      c.appendChild(nbox); rvNameBox(ex, nbox);
      if (ex.heard) c.appendChild(el('div', { class: 'k-sub k-rvheard', text: '聞こえた言葉：' + ex.heard }));
      var li = el('input', { type: 'text', class: 'k-rvline', inputmode: 'text', 'aria-label': (exName(ex.name) || '種目') + 'のセット', 'data-nodirty': '1', autocomplete: 'off', style: 'width:100%;box-sizing:border-box;min-height:48px;font-size:17px;font-family:ui-monospace,Menlo,monospace;padding:8px 10px;border:2px solid #c9ced8;border-radius:10px;' });
      li.value = ex.line;
      li.oninput = function () { ex.line = li.value; rvChips(ex, chips); rvEdited(); };
      c.appendChild(li);
      c.appendChild(chips); rvChips(ex, chips);
      if (ex.orig.length && !rv.restored) {   // 設計51：復元した状態では根拠を見せない（保存していない）
        var ol = el('ol', { style: 'margin:4px 0 0;padding-left:20px;font-size:13px;' });
        ex.orig.forEach(function (o) { ol.appendChild(el('li', { text: rvEvText(o) })); });
        c.appendChild(el('details', { class: 'k-rvev' }, [el('summary', { style: 'min-height:44px;display:flex;align-items:center;font-size:13px;', text: '根拠を見る（' + ex.orig.length + '）' }), ol]));
      }
      var ta = el('textarea', { class: 'k-rvexnote', 'aria-label': (exName(ex.name) || '種目') + 'のメモ（社内メモ）', 'data-nodirty': '1', style: RV_TA + 'min-height:64px;' });
      ta.value = ex.note;
      ta.oninput = function () { ex.note = ta.value; rvEdited(); };
      c.appendChild(el('label', { class: 'k-sub', text: '種目のメモ（社内）' }));
      c.appendChild(ta);
      return c;
    }
    function rvField(key) {
      var can = scopeAllows(RV_FIELDS.filter(function (f) { return f[0] === key; })[0][1], aiScope());
      var ta = el('textarea', { class: 'k-rvfield', 'data-field': key, 'aria-label': RV_FIELD_LABEL[key], 'data-nodirty': '1', style: RV_TA + (can ? '' : 'background:#f3f4f6;') });
      if (!can) ta.setAttribute('readonly', 'readonly');
      ta.value = rv.fields[key];
      ta.oninput = function () { rv.fields[key] = ta.value; rvEdited(); };
      return el('div', { class: 'k-rvfieldbox', style: 'display:flex;flex-direction:column;gap:4px;' }, [
        el('div', { style: 'font-weight:700;font-size:14px;', text: RV_FIELD_LABEL[key] + (can ? '' : '　') }, [can ? null : el('span', { class: 'k-sub', text: '見るだけ（試用中のため入れません）' })]), ta]);
    }
    //   関門②（Codex・2026-11-26）：入れられなかった理由（err）は、確認の内容を直したら消す（直した後も「入れられませんでした」が残ると押せるボタンと食い違う）
    //     ★直しても解けない理由（前回の保存の結果待ち・端末に残せない）は消さない（関門② 2周目）
    function rvEdited() {
      var T0 = draftNow(), sticky = errSticky || !!(T0 && (T0.pending || T0.mpending || T0.memoPending));
      if (err && !sticky) { err = ''; var em = out.querySelector('.k-msg.bad'); if (em && em.parentNode === out) out.removeChild(em); }
      rvFoot();
    }
    function rvFoot() {
      bar.innerHTML = '';
      var kept = airSave();   // 設計51：編集のたびに一時保存
      var t = reviewTally(rv, aiScope(), isAuto);
      var none = !t.ex && !rvAnyText();
      //   2026-11-26 オーナー実機（長い文字起こしの .txt）：社内メモの2,000字を超えると commit が err を出すが、err は画面の上（out の先頭）に出て
      //     下の帯で押した人には見えず「押しても進まない」になった。★超えるなら先に理由を帯に出して押せなくする（数は commit と同じ足し方）
      var mo = rvMemoOver();
      if (mo) t.reasons.push('社内メモが' + mo.max + '字を超えます（' + (mo.cur ? 'いまの社内メモ ' + mo.cur + '字＋この下書き ' + mo.add + '字＝' + mo.len + '字' : 'この下書き ' + mo.add + '字') + '）。「その日の社内メモ」や種目のメモを短くするか、要らない行を消してください。');
      //   ★押した後に入れられなかった理由（err）は、押したボタンのすぐ上に出す（画面の上だけに出すと見えない）
      if (err) bar.appendChild(el('div', { class: 'k-rvperr', role: 'alert', style: 'background:#fde8e6;color:#a3341f;border-radius:10px;padding:8px 10px;margin:0 0 6px;font-size:14px;font-weight:700;', text: err }));
      bar.appendChild(el('div', { class: 'k-sub k-rvcount', style: 'text-align:center;margin-bottom:6px;', text: '種目 ' + t.ex + '・セット ' + t.sets + ((t.inf || t.nob) ? '（推測 ' + t.inf + '・根拠なし ' + t.nob + ' を含む）' : '') + (t.skip ? '／「?」で入れない ' + t.skip : '') + (t.bad ? '／書き方が読めない ' + t.bad : '') + (t.renamed ? '／種目名を変えた ' + t.renamed : '') }));
      var go = el('button', { type: 'button', class: 'k-btn k-rvput', style: 'min-height:52px;', text: '記録の画面に入れる', onclick: function () { placeReview(); } });
      var stop = !!(t.reasons.length || none);
      if (stop) { go.disabled = true; go.setAttribute('aria-disabled', 'true'); }
      var why = el('div', { class: 'k-sub k-rvwhy', style: 'text-align:center;' + (stop ? 'margin:0 0 6px;' : 'margin-top:6px;') + (t.reasons.length ? 'color:var(--k-warn);font-weight:700;' : ''), text: t.reasons.length ? t.reasons.join('') : none ? '入れる項目がありません。' : '' });   // 設計65：押せるときの説明は出さない
      //   ★押せない理由はボタンの上に出す（2026-11-26 オーナー実機：ボタンの下は LINE の画面の下端に隠れて「押せない」理由が見えなかった恐れ）
      if (stop) bar.appendChild(why);
      bar.appendChild(go);
      if (!kept) bar.appendChild(el('div', { class: 'k-sub k-airfail', style: 'text-align:center;', text: 'この端末には途中の内容を残せません（画面を離れると最初からになります）' }));
    }
    //   いまの下書きの社内メモ＋この下書きの文章が commit の上限（reviewBuild の memoMax）を超えるか。組み立てられない（理由が別にある）ときは null
    function rvMemoOver() {
      var b; try { b = reviewBuild(rv, aiScope(), isAuto); } catch (e) { return null; }
      if (!b.memoMax || !b.memos.length) return null;
      //   設計64：commit と同じ memoMerge で数える（重ねない行は長さに入れない）
      var T = draftNow(), cur = String((T && T.memo) || ''), mm = memoMerge(cur, b.memos), next = mm.text, add = mm.added.join('\n');
      return mm.added.length && next.length > b.memoMax ? { max: b.memoMax, cur: cur.trim() ? cur.replace(/\s+$/, '').length : 0, add: add.length, len: next.length } : null;
    }
    function rvAnyText() {
      var any = RV_FIELDS.some(function (f) { return scopeAllows(f[1], aiScope()) && rvLines(rv.fields[f[0]]).length; });
      return any || (rv.member.on === true && (String(rv.member.message || '').trim() || rvLines(rv.member.todo).length));
    }
    function drawReview() {
      var sc = aiScope();
      if (airReused) out.appendChild(el('div', { class: 'k-card k-airreused', style: 'display:flex;flex-direction:column;gap:6px;' }, [helpRow(el('div', { text: '前回の振り分けを出しました' }), '同じ文字起こしなので送っていません（1日の回数は使っていません）。', 'k-airreusedq'),
        el('button', { type: 'button', class: 'k-btn out k-airredo', style: 'min-height:44px;margin:0;', text: '振り分け直す（1日の回数を1回使います）', onclick: function () { aiSend(true); } })]));
      if (rv.restored) out.appendChild(helpRow(el('div', { class: 'k-note-hint', style: 'margin:0;', text: '前回の判定です' }), '前回確認したときの判定です。' + AIR_KEEP_TEXT + '（根拠は保存していません）。', 'k-airrestored'));
      if (sc === 'trial') out.appendChild(el('div', { class: 'k-note-hint k-rvtrial', style: 'margin:0;', text: '試用中：AI の推測の数字・今日の流れ・状態・次回やることは入れません（見るだけ）。' }));
      var exs = el('div', { class: 'k-card k-rvexs', style: 'display:flex;flex-direction:column;gap:8px;' }, [
        helpRow(el('div', { style: 'font-weight:700;', text: 'トレーニング' }), '書き方：50×10　自重×10　?＝入れない（× は x でも可）', 'k-rvhow')]);
      if (rvMoveMsg) { exs.appendChild(el('div', { class: 'k-sub k-movemsg', role: 'status', 'aria-live': 'polite', text: rvMoveMsg })); rvMoveMsg = ''; }
      rv.exercises.forEach(function (ex) { exs.appendChild(rvExCard(ex)); });
      exs.appendChild(el('button', { type: 'button', class: 'k-btn out k-rvadd', style: 'min-height:44px;', text: '＋ 種目を足す', onclick: function () {
        rv.exercises.push({ id: 'e' + rv.exercises.length + 'x', name: '', name0: '', heard: '', off: false, part: null, partFor: null, orig: [], line: '', note: '' }); draw(); } }));
      out.appendChild(exs);
      var fs = el('div', { class: 'k-card k-rvfields', style: 'display:flex;flex-direction:column;gap:10px;' }, [el('div', { style: 'font-weight:700;', text: 'その日の社内メモ' })]);
      RV_FIELDS.forEach(function (f) { fs.appendChild(rvField(f[0])); });
      out.appendChild(fs);
      var on = rv.member.on === true;
      var cb = el('input', { type: 'checkbox', class: 'k-rvmemon', style: 'width:22px;height:22px;' });
      cb.checked = on;
      cb.onchange = function () { rv.member.on = cb.checked === true; draw(); };
      var mta = el('textarea', { class: 'k-rvmsg', 'aria-label': 'お客様へ', 'data-nodirty': '1', maxlength: '1000', style: RV_TA });
      mta.value = rv.member.message; mta.oninput = function () { rv.member.message = mta.value; rvEdited(); };
      var tta = el('textarea', { class: 'k-rvtodo', 'aria-label': '次回までに', 'data-nodirty': '1', style: RV_TA });
      tta.value = rv.member.todo; tta.oninput = function () { rv.member.todo = tta.value; rvEdited(); };
      out.appendChild(el('div', { class: 'k-card k-rvmem', style: 'display:flex;flex-direction:column;gap:8px;border:2px solid ' + (on ? 'var(--k-acc)' : '#d7dce5') + ';' }, [
        el('div', { style: 'font-weight:700;', text: 'お客様に見える欄' }),
        el('label', { style: 'display:flex;align-items:center;gap:10px;min-height:44px;font-weight:700;' }, [cb, 'お客様の画面に出す']),
        el('div', { style: 'font-weight:700;font-size:14px;', text: 'お客様へ（' + MEMBER_MAX.message + '字まで）' }), mta,
        el('div', { style: 'font-weight:700;font-size:14px;', text: '次回までに（1行1つ・' + MEMBER_MAX.todo + 'つまで）' }), tta]));
      if (rv.caution.length) out.appendChild(el('div', { class: 'k-card k-rvcau', style: 'display:flex;flex-direction:column;gap:4px;' }, [el('div', { style: 'font-weight:700;', text: '体のこと（入れません・「注意すること」へ）' })]
        .concat(rv.caution.map(function (t) { return el('div', { class: 'k-imptext k-rvcaution', text: '・' + t }); }))));
      if (rv.unclear.length) out.appendChild(el('div', { class: 'k-card k-rvunclear', style: 'display:flex;flex-direction:column;gap:4px;' }, [el('div', { style: 'font-weight:700;', text: 'AI が分からなかった点（入れません）' })]
        .concat(rv.unclear.map(function (u) { return el('div', { class: 'k-sub', text: '・' + u.text + (u.evidence ? '（「' + u.evidence + '」）' : '') }); }))));
      rvFoot();
    }
    //   設計104：確認の画面を省いてよいときだけ、札にして入れる（偽なら今の確認の画面）
    function rvDirectPlace() {
      if (!MEMO_FUDA || !rv) return false;   // 設計104 改訂1（2026-12-13 オーナー決定）：確認の画面は出さない（確かめることは記録の画面の橙の点と保存の時の確認で）
      var b; try { b = rvToChips(rv, aiScope(), isAuto, false); } catch (e) { return false; }
      if (!b.items.length && !b.memos.length && !b.members.length && !b.todos.length && !b.healths.length && !(b.drops || []).length) return false;   // 関門②：捨てるの札だけでも記録の画面へ（確認の画面に戻さない）
      pendingB = b; place(); return true;
    }
    function placeReview() {
      var b;
      err = ''; errSticky = false;
      try { b = reviewBuild(rv, aiScope(), isAuto); } catch (e) { err = 'この内容では入れられません。下の理由を直してください。'; draw(); return; }   // ★下書きは変えない
      if (MEMO_FUDA) { try { b = rvToChips(rv, aiScope(), isAuto, rv.member.on === true); } catch (e) { err = 'この内容では入れられません。下の理由を直してください。'; draw(); return; } }   // 設計104：確認の画面から入れても札に（お客様の欄はオンにしたときだけ確かめた札）
      if (!b.items.length && !b.memos.length && !b.members.length && !b.todos.length && !(b.healths || []).length && !(b.drops || []).length) { err = '入れる項目がありません。'; draw(); return; }
      pendingB = b;
      place();
    }
    function draw() {
      gripCancel();   // 設計53 関門②：描き直しで行が消える前に捨てる
      out.innerHTML = ''; bar.innerHTML = '';
      //   関門②（Codex・2026-11-26）：従来の読み取る経路でも、理由は押したボタンのある下の帯にも出す（AI の確認画面は rvFoot が帯を描き直して同じものを出す）
      if (err) bar.appendChild(el('div', { class: 'k-rvperr', role: 'alert', style: 'background:#fde8e6;color:#a3341f;border-radius:10px;padding:8px 10px;margin:0 0 6px;font-size:14px;font-weight:700;', text: err }));
      drawResume();   // 設計51
      if (err) out.appendChild(msg(err, true));
      if (rv && !ask) { drawReview(); return; }   // 設計49：AI の下書き v2
      if (res) {
        var ns = 0, nd = 0; res.items.forEach(function (it) { it.sets.forEach(function (st) { ns++; nd += (st.drops || []).length; }); });
        var dn = dateNote();
        if (dn) out.appendChild(el('div', { class: 'k-impdate', role: 'status', style: 'background:#fbefd9;border-radius:10px;padding:8px 10px;font-size:14px;font-weight:700;color:#5c3a05;', text: dn }));
        out.appendChild(el('div', { class: 'k-impsum', style: 'font-weight:700;', text: (res.ai ? 'AIの下書き' : res.date ? md(res.date) : '日付の行なし') + '・' + res.items.length + '種目・本セット' + ns + (nd ? '（ドロップ' + nd + '）' : '') + (res.pending.length ? '　確かめが必要 ' + (MEMO_FUDA ? res.pending.filter(function (p, j) { return !autoJ[j]; }).length : res.pending.length) + '件' : '') }));
      }
      if (ask) {
        out.appendChild(el('div', { class: 'k-card k-impcard k-impask' }, [
          el('div', { style: 'font-weight:700;', text: '入力中の記録に種目があります' }),
          btnCol([act('いまの入力の後ろに足す', function () { commit(); }, ''), act('やめる', function () { ask = false; draw(); })])]));
        return;
      }
      if (res && !err && tlike) {
        //   設計49 段階0：文字起こしらしい＝1件ずつのカードの前に案内。★止めない（「それでも1件ずつ確認する」で今のカードが出る）
        var why = aiOffReason();
        out.appendChild(el('div', { class: 'k-card k-imptguide', role: 'status', style: 'display:flex;flex-direction:column;gap:8px;' }, [
          el('div', { style: 'font-weight:700;', text: '文字起こしのようです（確かめが必要な行が' + res.pending.length + '件）' }),
          why ? el('div', { class: 'k-sub k-impaioff', style: 'color:var(--k-warn);', text: why }) : el('div', { class: 'k-sub', text: '下の「AIで振り分ける」が向いています' }),
          MEMO_FUDA ? act('このまま記録の画面に入れる', function () { tlike = false; autoFill(); }, 'k-imptone')
            : act('それでも1件ずつ確認する', function () { tlike = false; draw(); var f = out.querySelector('.k-impcard'); if (f) { try { f.scrollIntoView({ block: 'center' }); } catch (e) {} } }, 'k-imptone')]));
      }
      if (res && !err && !tlike) {
        //   設計40 §4：提案どおりに決める。押すと「決める内容」を全部並べ、末尾の「この内容で決める」で計画をそのまま適用する（ダイアログなし）
        var plan = makePlan();
        if (plan.length && !planOpen) out.appendChild(el('button', { type: 'button', class: 'k-btn k-impplan', text: '提案どおりに決める（' + plan.length + '件）', onclick: function () { planOpen = true; draw(); } }));
        if (plan.length && planOpen) {
          var pb = el('div', { class: 'k-card k-impplanbox', style: 'display:flex;flex-direction:column;gap:8px;' }, [el('div', { style: 'font-weight:700;', text: '決める内容（' + plan.length + '件）' })]);
          plan.forEach(function (x) { pb.appendChild(el('div', { class: 'k-impplanrow' }, [el('div', { class: 'k-imptext', text: x.text }), el('div', { class: 'k-sub', style: 'font-weight:700;', text: '→ ' + x.dest })])); });
          pb.appendChild(btnCol([act('この内容で決める', function () { plan.forEach(function (x) { dec[x.j] = x.d; }); planOpen = false; draw(); }, 'k-impplango'), act('閉じる', function () { planOpen = false; draw(); })]));
          out.appendChild(pb);
        }
        //   設計65：健康の1行（I55・I71）はカードごとに繰り返さず一覧の上に1回だけ。社内メモが見えないことは ? の中
        if (res.pending.length) out.appendChild(helpRow(el('div', { class: 'k-note-hint', style: 'margin:0;', text: IMP_HEALTH_LINE }), '社内メモはお客様には見えません。体の状態はお客様の同意が要るため「注意すること」の画面で入れます。', 'k-imphealth'));
        res.pending.forEach(function (p, j) { if (MEMO_FUDA && autoJ[j]) return; out.appendChild(card(p, j)); });   // 設計104：自動で決めたものはカードに出さない（記録の画面の札で直す）
      }
      if (res && res.pending.length && !err && !tlike) {
        var go = el('button', { type: 'button', class: 'k-btn k-impput', text: '記録の画面に入れる', onclick: function () { if (allDecided()) place(); } });
        //   設計65：押せない理由だけをボタンの上に（「何も送りません」の説明は出さない）
        if (!allDecided()) { go.disabled = true; go.setAttribute('aria-disabled', 'true'); bar.appendChild(el('div', { class: 'k-sub k-impleft', style: 'text-align:center;margin:0 0 6px;', text: '全部選ぶと押せます（' + dec.filter(function (x) { return !x; }).length + '件のこり）' })); }
        bar.appendChild(go);
        return;
      }
      //   設計55（2026-11-24 オーナー）：AI が使えて同意があるときは「AIで振り分ける」が主（塗り）・「読み取る」は枠だけ。使えないときは今までどおり
      //   設計83（案B）：AI が使えて同意ありのときは主ボタンは［AIで振り分ける］1つ（押してから始める＝自動では始めない）→ 直下に外部へ送る1行 → その下に文字のリンク「読み取る（送らずに端末の中で）」。
      //     使えない・同意なしのときは今までどおり［読み取る］が主（塗り）
      //   2026-12-14 オーナー実機：文字のリンクはボタンに見えない → 同じ高さ・角丸の白地＋紺の枠のボタン［ルールで振り分ける］（下に「外へ送りません」）。呼び名「読み取る」はやめた
      var aiMain = !!cur.aiDraft && cur.aiConsent === 'agreed';
      var readBtn = el('button', { type: 'button', class: aiMain ? 'k-btn out k-impread' : 'k-btn k-impread', style: aiMain ? 'margin-top:16px;' : '', text: RULE_NAME, onclick: read });
      if (!aiMain) bar.appendChild(readBtn);
      if (!cur.aiDraft) return;   // 設計65：「端末の中で読み取ります」は上の見出しの ? の中
      //   設計44：お客様の録音・AI の同意が無ければボタンを出さない（Worker でも 403 で止まる）
      if (cur.aiConsent !== 'agreed') {
        //   設計65：AI のボタンが無い理由は1行で残し、同意の場所は ? の中
        bar.appendChild(helpRow(el('div', { class: 'k-sub', style: 'text-align:center;', text: cur.aiConsent === 'none' ? '録音・AIの同意がありません' : '録音・AIの同意を確かめられませんでした' }),
          (cur.aiConsent === 'none' ? '会員画面の「同意の内容」から同意できます。' : '開き直すともう一度確かめます。') + '「ルールで振り分ける」は使えます。', 'k-noaiconsent'));
        return;
      }
      //   設計39：AI で振り分ける（Worker の切替が開き鍵があるときだけ）。送信中は押せない
      var ab = el('button', { type: 'button', class: 'k-btn k-impai', style: 'margin-top:8px;', text: aiBusy ? '振り分けています（1分ほど）' : 'AIで振り分ける', onclick: aiSend });
      if (aiBusy) { ab.disabled = true; ab.setAttribute('aria-disabled', 'true'); }
      bar.appendChild(ab);
      //   設計65：外部へ送ることはボタンの直下に必ず1行（同意 rec_ai・I76）。伏せ方・残るもの・保存しないことは ? の中（消さない）
      bar.appendChild(helpRow(el('div', { class: 'k-sub k-aisendline', style: 'text-align:center;font-weight:700;', text: AI_SEND_LINE }),
        '「ルールで振り分ける」は端末の中だけで読みます。「AIで振り分ける」は外部（Anthropic）へ送ります。登録済みの氏名などは機械的に伏せますが、聞き違い・第三者の名前・トレーナーの名前のかな書きは残ることがあります。' + AI_KEEP_NOTE, 'k-aiexplain'));
      bar.appendChild(readBtn);
      bar.appendChild(el('div', { class: 'k-sub k-impreadnote', style: 'text-align:center;margin-top:4px;', text: '外へ送りません' }));
    }
    draw();
  }
  //   opts.edit＝直す元の回（設計58）。あれば「この日の記録を直す」モード：下書きは別の鍵・送るのは k_editTraining だけ
  // ---------------------------------------------------------------- 過去分の取り込み（設計62 段3・I97・I98・改訂8 §16）
  //   ★貼った文・日の塊・決めた結果は画面のメモリの中だけ（localStorage・sessionStorage・console・履歴の state に入れない・I63）
  //   ★外へは何も送らない（端末で読む）。送るのは k_importDay（1日ずつ）と k_saveHistory（まとめ）だけ
  var IMP_LIM = { chars: 100000, days: 400, lines: 200, page: 50, step: 10 };
  var IMP_SEP = /^\s*={5,}\s*$/;
  var IMP_DATE = /^\s*(\d{4})\/(\d{1,2})\/(\d{1,2})\s*(?:\([月火水木金土日]\))?\s*$/;
  var IMP_HEAD = /^\s*【([^】]{1,40})】\s*(.*)$/;
  var IMP_DIGEST = /^\s*【これまでのまとめ(?:（(\d{4})年(\d{1,2})月〜(\d{4})年(\d{1,2})月）)?[^】]*】\s*$/;
  var IMP_MEMO_HEADS = ['その日の内容', '指導したこと', 'お客様の様子・話したこと'];
  var IMP_PII_WARN = /⚠\s*名前などが残っていました/;
  var IMP_NONE = /^\s*【これまでのまとめ[^】]*該当なし[^】]*】/;
  //   共有のプロンプトの最後の塊（AI が直さなかった所）。日にもまとめにも入れない・一覧の上にそのまま見せる（設計62 改訂9）
  var IMP_CHECK = /^\s*【確認が必要な点】\s*(.*)$/;
  var impPageShowOn = false, impWipe = null;   // impWipe：いま開いている取り込みの画面のメモリと DOM を全部消す（bfcache で戻ったとき・関門② 段3 中）
  /** 'YYYY/M/D' の行 → 'YYYY-MM-DD'（実在・今日以前）。年が無い・実在しない・未来は null と理由 */
  function impDateOf(line, todayYmd) {
    var m = IMP_DATE.exec(String(line || ''));
    if (!m) return { date: null, err: 'noyear' };
    var v = memoReal(Number(m[1]), Number(m[2]), Number(m[3]));
    if (!v) return { date: null, err: 'bad' };
    if (v > todayYmd) return { date: null, err: 'future' };
    return { date: v, err: null };
  }
  /**
   * 貼った文を塊に切る（設計62 §6-3・I98）：=====の行と、年/月/日の日付の行の両方で切る。
   *   返す値：{ pre: [行], blocks: [{ kind:'day'|'digest'|'check', lines:[行] }] }。最初の区切りより前は前置き（黙って捨てない）
   */
  function impSplit(text) {
    var lines = String(text == null ? '' : text).split(/\r\n|\r|\n/);
    var pre = [], blocks = [], cur = null, seenSep = false;
    lines.forEach(function (ln) {
      if (IMP_SEP.test(ln)) { cur = null; seenSep = true; return; }
      var ck = IMP_CHECK.exec(ln);
      if (ck) { cur = { kind: 'check', lines: [] }; if (ck[1].trim()) cur.lines.push(ck[1].trim()); blocks.push(cur); return; }
      if (cur && cur.kind === 'check' && !IMP_DATE.test(ln)) { cur.lines.push(ln); return; }
      if (IMP_DATE.test(ln) || (cur === null && seenSep && ln.trim() !== '')) {
        if (IMP_DIGEST.test(ln)) { cur = { kind: IMP_NONE.test(ln) ? 'none' : 'digest', lines: [ln] }; blocks.push(cur); return; }   // 設計73 D9：該当なしは中身ごと吸収して数えない
        if (cur && cur.kind === 'digest' && !IMP_DATE.test(ln)) { cur.lines.push(ln); return; }
        if (cur === null || IMP_DATE.test(ln)) { cur = { kind: 'day', lines: [ln] }; blocks.push(cur); return; }
      }
      if (cur) cur.lines.push(ln); else if (!seenSep && IMP_DIGEST.test(ln)) { cur = { kind: IMP_NONE.test(ln) ? 'none' : 'digest', lines: [ln] }; blocks.push(cur); } else pre.push(ln);
    });
    blocks.forEach(function (b) { while (b.lines.length && !String(b.lines[b.lines.length - 1]).trim()) b.lines.pop(); });
    return { pre: pre.filter(function (x) { return x.trim() !== ''; }), blocks: blocks };
  }
  /** 見出しで振り分ける：{ train:[行], memo:[行]（見出しつき）, health:[行] }。体の注意の節は memo に入れない */
  function impSections(lines) {
    var train = [], memo = [], health = [], sec = null;
    lines.forEach(function (ln) {
      var h = IMP_HEAD.exec(ln);
      if (h) {
        sec = h[1].trim() === '体の注意' ? 'health' : 'memo';
        if (sec === 'memo') memo.push('【' + h[1].trim() + '】' + (h[2] ? h[2] : ''));
        else if (h[2] && h[2].trim()) health.push(h[2].trim());
        return;
      }
      if (sec === null) { train.push(ln); return; }
      if (!String(ln).trim()) return;
      (sec === 'health' ? health : memo).push(String(ln).replace(/\s+$/, ''));
    });
    return { train: train, memo: memo, health: health };
  }
  function impMemoLines(arr) { return arr.filter(function (t) { return String(t).trim() !== '' && !memoNameOnly(t); }).map(function (t) { return { t: String(t), h: MEMO_HEALTH.test(String(t)), c: null, rw: '' }; }); }
  /** 送る本文の正規化（NFKC・改行は LF・前後の空白を落とす）。種目名は読み取りの結果のまま（共有の種目の名前を変えない） */
  function impNorm(t) { return String(t == null ? '' : t).normalize('NFKC').replace(/\r\n?/g, '\n').trim(); }

  function importSub(sessions, mode) {
    navPush({ cid: cur.customerId, tab: 'training', sub: 'pastimport' }, mode);
    var box = cur.body; box.innerHTML = '';
    entryHead('過去分の取り込み', 'トレーニングに戻る');
    var cid = cur.customerId, todayYmd = today();
    var autoKnown = EXERCISES.concat(Object.keys(exMaster));
    var sugg = [];
    (sessions || []).forEach(function (x) { (x.sets || []).forEach(function (st) { if (sugg.indexOf(st.exercise) < 0) sugg.push(st.exercise); }); });
    var S = { days: [], digests: [], pre: [], checks: [], dec: {}, decSrc: {}, autoRep: {}, autoOpen: false, piiWarn: false, shown: IMP_LIM.page, open: {}, reading: false, sending: false, stop: '', reauth: false,
              all: 'loading', dates: null, consent: 'loading', healthImport: false, gen: 0, done: 0 };
    var wrap = el('div', { class: 'k-pimp', style: 'display:flex;flex-direction:column;gap:10px;' });
    box.appendChild(wrap);
    wrap.appendChild(helpRow(el('div', { style: 'font-weight:700;font-size:14px;', text: '共有のプロンプトの出力を丸ごと貼る' }), '端末の中で日ごとに切って一覧にします。入れるボタンを押すまで、どこにも送りません。', 'k-pimphelp'));
    var ta = el('textarea', { rows: '6', class: 'k-memo k-pimp-ta', 'aria-label': '取り込む文を貼る', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-nodirty': '1', placeholder: '=====\n2025/9/20\nベンチプレス\n60×10、60×10' });
    wrap.appendChild(ta);
    var readBtn = el('button', { type: 'button', class: 'k-btn k-pimp-read', style: 'min-height:48px;margin:0;', text: '読み取る' });
    wrap.appendChild(readBtn);
    var info = el('div', { class: 'k-pimp-info', role: 'status', 'aria-live': 'polite', style: 'display:flex;flex-direction:column;gap:6px;' });
    var list = el('div', { class: 'k-pimp-list', style: 'display:flex;flex-direction:column;gap:6px;' });
    var bar = el('div', { class: 'k-savebar k-pimp-bar' });
    wrap.appendChild(info); wrap.appendChild(list); wrap.appendChild(bar);
    var healthOn = function () { return S.consent === 'agreed' && S.healthImport === true; };
    //   同じ日の記録（k_trainingAll の allDates）と健康情報の同意（k_safety）。読めなければ倒れる側（全部の日を既定で入れない／体の注意は入れない）
    kRead('k_trainingAll', { customerId: cid }).then(function (x) {
      if (cur.customerId !== cid) return;
      var ok = !!(x && x.success && x.agg && x.agg.dates === 'ok' && Array.isArray(x.allDates));
      S.all = ok ? 'ok' : 'ng';
      if (ok) { S.dates = {}; x.allDates.forEach(function (r) { if (r && typeof r.d === 'string') S.dates[r.d] = Number(r.n) || 0; }); }
      draw();
    }, function () { S.all = 'ng'; draw(); });
    kRead('k_safety', { customerId: cid }).then(function (x) {
      if (cur.customerId !== cid) return;
      S.consent = x && x.success ? (x.consent === 'agreed' ? 'agreed' : 'none') : 'unknown';
      S.healthImport = !!(x && x.success && x.healthImport === true);
      draw();
    }, function () { S.consent = 'unknown'; draw(); });
    //   ★戻る・bfcache で古い取り込みの画面が出たら空にする（貼った文を残さない・改訂8 関門① 中2）
    if (!impPageShowOn) {
      impPageShowOn = true;
      window.addEventListener('pageshow', function (e) { if (e && e.persisted && typeof impWipe === 'function') impWipe(); });
    }
    //   ★全部消す＝貼った文・日の配列・決めた結果・送る帯（見えないまま送れる状態を残さない）
    function wipe() { S.gen++; S.sending = false; S.days = []; S.digests = []; S.pre = []; S.checks = []; S.dec = {}; S.decSrc = {}; S.autoOpen = false; S.open = {}; S.progress = ''; S.sendErr = ''; S.reauth = false; S.wasRead = false; ta.value = ''; list.innerHTML = ''; info.innerHTML = ''; bar.innerHTML = ''; }
    impWipe = function () { if (ta.isConnected) { wipe(); draw(); } else impWipe = null; };
    ta.oninput = function () { if (S.sending) return; S.gen++; S.sending = false; S.wasRead = false; S.days = []; S.digests = []; S.pre = []; S.checks = []; S.dec = {}; S.decSrc = {}; S.autoOpen = false; S.stop = ''; draw(); };

    // ---- 1日の塊を読む
    function dayFrom(b, i) {
      var first = b.lines[0], rest = b.lines.slice(1);
      var dd = impDateOf(first, todayYmd);
      var sec = impSections(rest);
      var D = { k: 'd' + i, raw: String(first).trim(), date: dd.date, dateErr: dd.err, train: sec.train.join('\n'), memo: impMemoLines(sec.memo), health: sec.health.join('\n'),
                res: null, units: [], pos: {}, include: null, healthInc: null, st: 'todo', why: '', replayed: false, tooLong: b.lines.length > IMP_LIM.lines };
      parseDay(D);
      return D;
    }
    function dateLine(D) { var p = D.date.split('-'); return (+p[0]) + '/' + (+p[1]) + '/' + (+p[2]); }
    function parseDay(D) {
      D.res = null; D.units = []; D.pos = {};
      if (!D.date || D.tooLong) return;   // ★年の無い・読めない日付の塊は parseMemo に渡さない（年を推測させない・G5）
      D.res = parseMemo(dateLine(D) + '\n' + D.train, todayYmd, autoKnown, sugg, { past: true });
      D.units = D.res.pending.map(function (p, j) { return unitOf(D.res, p, j); });
    }
    //   ---- 設計62 改訂9：決めることは名前ごと（取り込む全部の日に効く）
    //     unit＝決定待ち1件を「名前（種目にできる）／セットに読める行（R2〜R10）／それ以外の行」に分けたもの。
    //     follow＝前の決定待ち（種目名の行）の続きの行。その名前の決め方に従う（孤立して1行ずつ決めさせない）
    function unitOf(R2, p, j) {
      var u = { j: j, p: p, text: String(p.text || ''), type: 'line', name: '', sets: [], note: '', follow: null, inParent: false, ruleSets: null, item: null };
      if (p.kind === 'name') { u.type = 'name'; u.name = pendName(p); u.sets = (p.parsed && p.parsed.sets) || []; }
      else if (p.kind === 'rule') { u.type = 'rule'; u.ruleSets = (p.parsed && p.parsed.sets) || []; u.item = p.item; }
      else if (typeof p.follow === 'number' && R2.pending[p.follow]) {
        u.follow = p.follow; u.inParent = (R2.pending[p.follow].lines || []).indexOf(p.lines[0]) >= 0;
        var nn = memoNorm(u.text).s.trim(), cc = memoRuleCore(nn);
        if (cc && cc.end === nn.length) u.ruleSets = cc.sets;   // 例：16+16×10（設計41 R8）。前の名前を種目にしたら［セットにする］を選べる
      }
      if ((p.kind === 'line' && u.follow == null) || (u.type === 'name' && !u.sets.length && !p.pii)) {
        //   名前＋空白＋数字の文（プランク 30秒）＝名前（数字の無い種目にして、残りをその種目のメモに）
        //   ★行のどこかに健康の言葉があれば分けない（種目のメモ・社内メモへ健康の言葉を入れない・I55・I71・関門② 改訂9 重大）
        var t = MEMO_HEALTH.test(u.text) ? '' : memoName(u.text);
        for (var sp = t.indexOf(' '); sp > 0; sp = t.indexOf(' ', sp + 1)) {
          var nm = t.slice(0, sp).trim(), rest = t.slice(sp + 1).trim();
          if (nm && !/\d/.test(nm) && nm.length <= EX_NAME_MAX && /\d/.test(rest) && memoSetish(memoNorm(rest).s)) { u.type = 'name'; u.name = nm; u.note = rest; break; }
        }
      }
      u.key = u.type === 'name' ? 'n:' + u.name : u.type === 'rule' ? 'r:' + sameKey(u.text) : 'l:' + p.kind + ':' + sameKey(u.text);
      return u;
    }
    function isEx(d) { return d === 'ex' || (typeof d === 'string' && d.indexOf('c:') === 0); }
    function exOfDec(u, d) { return d === 'ex' ? u.name : String(d).slice(2); }
    /** その日の決定待ち1件が、いま何で決まるか：{ key }＝名前ごとの決め方を見る／{ auto }＝前の行の決め方に従う（wait＝前が未決・skip＝前の文に含まれる・memo・move） */
    function actOf(D, u) {
      //   設計73 D8：種目に付いた読めない数字（「？」のある 4×？ だけ。16+18×10 等は今どおり決めること）＝セットにしない・数字は捨てず社内メモの【読めなかった行】へ「種目名：…」（名前の続きの行と同じ）
      if (u.follow == null && u.type === 'line' && (u.p.kind === 'tail' || u.p.kind === 'line') && typeof u.p.item === 'number' && u.p.item >= 0 && D.res && D.res.items[u.p.item]
        && memoSetish(memoNorm(u.text).s) && /[?？]/.test(u.text) && !MEMO_HEALTH.test(u.text) && !MEMO_PII_WEAK.test(u.text) && !u.p.pii) return { auto: 'memo', prefix: D.res.items[u.p.item].exercise };
      if (u.follow == null) return { key: u.key };
      var pu = D.units[u.follow], pd = pu ? decOf(D, pu) : null, health = MEMO_HEALTH.test(u.text);
      if (!pd) return { auto: 'wait' };
      if (isEx(pd)) {
        if (u.ruleSets) return { key: 'r:' + sameKey(u.text), rule: true };
        if (health) return { key: 'l:line:' + sameKey(u.text) };
        return { auto: 'memo', prefix: exOfDec(pu, pd) };   // 例：60×？＝入れないセット。数字は捨てず社内メモの【読めなかった行】へ（「名前：60×？」）
      }
      if (pd === 'memo' || pd === 'move' || pd === 'drop') {
        if (u.inParent) return { auto: 'skip' };          // 前の行の文に含まれている（二重に書かない・選んだとおり入れない）
        //   ★前を入れなくても、この行は黙って捨てない／★前を体の注意へ移しても、別の行（数字など）を体の注意へ自動で送らない（関門② 改訂9 中）
        if (pd !== 'memo' || health) return { key: 'l:line:' + sameKey(u.text) };
        return { auto: 'memo' };
      }
      return { key: 'l:line:' + sameKey(u.text) };
    }
    function decOf(D, u) { var a = actOf(D, u); return a.key ? (S.dec[a.key] || null) : (a.auto === 'wait' ? null : a.auto); }
    function posOf(D, u) {
      if (D.pos[u.j] == null) D.pos[u.j] = parseMemo((dateLine(D) + '\n' + D.train).split(/\r\n|\r|\n/).slice(0, u.p.lines[0] - 1).join('\n'), todayYmd, autoKnown, sugg, { past: true }).items.length;
      return D.pos[u.j];
    }
    function digestFrom(b, i) {
      var m = IMP_DIGEST.exec(b.lines[0]) || [];
      var from = m[1] ? memoYm(m[1], m[2]) : null, to = m[3] ? memoYm(m[3], m[4]) : null;
      var body = [], skipped = 0, sec = null;
      b.lines.slice(1).forEach(function (ln) {
        var h = IMP_HEAD.exec(ln);
        if (h) { sec = h[1].trim() === '体の注意' ? 'health' : 'memo'; if (sec === 'memo') body.push(String(ln).trim()); else if (String(h[2] || '').trim()) skipped++; return; }
        if (sec === 'health') { if (String(ln).trim()) skipped++; return; }
        if (String(ln).trim()) body.push(String(ln).replace(/\s+$/, ''));
      });
      return { k: 'g' + i, from: from, to: to, lines: impMemoLines(body), skipped: skipped, include: true, st: 'todo', why: '', replayed: false };
    }
    function memoYm(y, mo) { var n = Number(mo); return n >= 1 && n <= 12 ? y + '-' + (n < 10 ? '0' : '') + n : null; }
    function read() {
      var text = String(ta.value || '');
      S.stop = ''; S.days = []; S.digests = []; S.pre = []; S.checks = []; S.dec = {}; S.decSrc = {}; S.autoOpen = false; S.open = {}; S.shown = IMP_LIM.page; S.wasRead = true; S.progress = ''; S.sendErr = '';
      if (!text.trim()) { draw(); return; }
      if (text.length > IMP_LIM.chars) { S.stop = '長すぎます（10万字まで・いま' + text.length + '字）。分けて貼ってください。'; draw(); return; }
      var sp = impSplit(text);
      var dayBlocks = sp.blocks.filter(function (b) { return b.kind === 'day'; });
      if (dayBlocks.length > IMP_LIM.days) { S.stop = '日数が多すぎます（400日まで・いま' + dayBlocks.length + '日）。分けて貼ってください。'; draw(); return; }
      S.pre = sp.pre; S.piiWarn = IMP_PII_WARN.test(text);
      sp.blocks.forEach(function (b) { if (b.kind === 'check') b.lines.forEach(function (t) { t = String(t).trim(); if (t && t !== 'なし') S.checks.push(t); }); });
      S.digests = sp.blocks.filter(function (b) { return b.kind === 'digest'; }).map(digestFrom);
      //   ★10日ずつ読み、間で画面に処理を返す（400日でも固まらない）
      var gen = ++S.gen, i = 0;
      S.reading = true; draw();
      (function step() {
        if (gen !== S.gen || !ta.isConnected) return;
        var end = Math.min(dayBlocks.length, i + IMP_LIM.step);
        for (; i < end; i++) S.days.push(dayFrom(dayBlocks[i], i));
        if (i < dayBlocks.length) { setTimeout(step, 0); return; }
        S.reading = false;
        S.days.sort(function (a, b) { return a.date && b.date ? (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) : (a.date ? 1 : b.date ? -1 : 0); });
        draw();
      })();
    }
    readBtn.onclick = function () { if (!S.sending) read(); };

    // ---- 1日の中身から送るものを組む
    function existing(D) { return S.all === 'ok' && D.date ? (S.dates[D.date] || 0) : null; }
    function included(D) {
      if (D.include === true || D.include === false) return D.include;
      if (S.all !== 'ok') return false;           // ★同じ日を確かめられない＝全部の日を既定で入れない（関門① 重大3）
      return !existing(D);                        // ★同じ日に記録がある日は既定で入れない（§14 Q2・CEO 裁定）
    }
    function healthIncluded(D) { return healthOn() && D.healthInc !== false; }
    function pendName(p) { return memoName(p && p.parsed ? p.parsed.exercise : ''); }
    //   ★健康の言葉を含む名前は種目にしない（種目名・会員の自己ベストへ健康の言葉を入れない・I55・I71・関門② 段3 重大）
    //   ★名前らしい印（敬称・回目・初回・体験）の名前・記号で始まる行は種目にしない（設計52 関門① 4）。セットが無くても種目にできる＝数字の無い種目（設計67）
    function canEx(u) {
      var n = u.name;
      return u.type === 'name' && !!n && n.length <= EX_NAME_MAX && !MEMO_HEALTH.test(n) && !u.p.pii && /^[ぁ-ゖァ-ヺー一-鿿々A-Za-z]/.test(n.normalize('NFKC'))
        && (!MEMO_PII_WEAK.test(n) || autoKnown.indexOf(n) >= 0);
    }
    //   ★候補の名前にも健康の言葉・名前らしい印を許さない（最近の記録・共有の一覧に紛れた名前を種目名へ送らない・関門② 改訂9 第2周 中）
    function candOk(n) { return !!n && n.length <= EX_NAME_MAX && !MEMO_HEALTH.test(n) && !MEMO_PII_WEAK.test(n); }
    //   設計73 D1：一覧に無い名前を既定で種目にしてよいか（canEx より狭い）。提案つき（文・R3・名前らしい行）・名前に続く文・健康の言葉・名前らしい印は除く。
    //     さらに「カタカナ・英字を2字以上続けて含む」名前だけ（漢字・ひらがなだけの名前＝氏名かもしれない＝決めること・関門① 重大3・関門② 重大）
    function canDefaultEx(u) {
      //   R3（行の途中に一覧の名前）は、ひらがな・空白のある文だけ除く（股関節ストレッチ・アーチスクワットのような名前は既定にしてよい）
      if (!canEx(u) || u.p.kind !== 'name' || u.p.propose || (u.p.r3 && /[ぁ-ゖ\s]/.test(u.name)) || u.p.pii || u.p.note != null || u.note) return false;
      if (MEMO_HEALTH.test(u.text) || MEMO_PII_WEAK.test(u.text)) return false;
      if (/^(?:[・•\-]|\d+[.)]\s)/.test(memoName(u.text).normalize('NFKC'))) return false;   // 箇条書きの行は種目にしない（設計40 G8＝メモの候補）
      return /[ァ-ヺ][ァ-ヺー]|[A-Za-z]{2}/.test(u.name.normalize('NFKC'));   // ★下にセットがあっても漢字・ひらがなだけの名前は既定にしない（敬称の無い氏名・関門② 重大）
    }
    //   全部の日（入れない日も）の出現を名前の鍵ごとに集め、1つでも既定にできなければその鍵は既定にしない。既定の由来は S.decSrc（手で押した決め方は触らない）
    function applyDefaults() {
      var okK = {}; S.autoRep = {};
      S.days.forEach(function (D) {
        (D.units || []).forEach(function (u) {
          if (u.type !== 'name' || u.follow != null) return;
          if (!(u.key in okK)) { okK[u.key] = true; S.autoRep[u.key] = u; }
          if (!canDefaultEx(u)) okK[u.key] = false;
        });
      });
      Object.keys(S.decSrc).forEach(function (k) { if (S.decSrc[k] === 'default' && okK[k] !== true) { if (S.dec[k] === 'ex') delete S.dec[k]; delete S.decSrc[k]; } });
      Object.keys(okK).forEach(function (k) { if (okK[k] === true && S.dec[k] === undefined) { S.dec[k] = 'ex'; S.decSrc[k] = 'default'; } });
    }
    //   ★お客様の名前らしい行（parseMemo の pii）は、名前の部分を〇〇にした文だけを社内メモへ（設計40 G9 と同じ・関門② 改訂9 第3周 中）
    function memoText(u) { return u.p && u.p.pii ? String(u.p.masked || '〇〇') : u.text; }
    function exKnown(n) { return EXERCISES.indexOf(n) >= 0 || Object.prototype.hasOwnProperty.call(exMaster, n); }
    /** 一覧の名前の候補（最大2件・選ぶまで入れない＝設計52 のもしかしてと同じ）：読み取りの候補 → もしかして → 名前の中に一覧の名前を含む（前置き付き：ワンレッグ〜・片手〜） */
    function impCands(u) {
      var out = [];
      function add(n) { n = exName(n); if (n && n !== u.name && candOk(n) && out.indexOf(n) < 0) out.push(n); }
      (u.p.candidates || []).forEach(function (c) { if (c && c.name) add(c.name); });
      if (!out.length) exSuggest(u.name, Object.keys(exMaster)).forEach(function (c) { add(c.name); });
      if (!out.length) {
        var f = exFold(u.name), pool = [], hits = [];
        EXERCISES.concat(Object.keys(exMaster)).forEach(function (x) { pool.push([x, x]); });
        Object.keys(EX_ALIAS).forEach(function (a) { pool.push([a, EX_ALIAS[a]]); });
        Object.keys(EX_HINTS).forEach(function (h) { EX_HINTS[h].forEach(function (c) { pool.push([h, c]); }); });
        pool.forEach(function (pe) { var g = exFold(pe[0]); if (g.length >= 3 && g !== f && f.indexOf(g) >= 0) hits.push({ g: g, name: pe[1] }); });
        //   いちばん長く当たった語だけ（ルーマニアンデッドリフトの中のデッドリフトは数えない）
        hits = hits.filter(function (h) { return !hits.some(function (o) { return o.g.length > h.g.length && o.g.indexOf(h.g) >= 0; }); });
        var names = [];
        hits.forEach(function (h) { if (names.indexOf(h.name) < 0) names.push(h.name); });
        if (names.length <= 2) names.forEach(add);
      }
      return out.slice(0, 2);
    }
    function setOut(st) { var o = impSet(st); if (st.note) o.note = st.note; return o; }
    function build(D) {
      var out = { items: [], note: null, health: null, why: '' };
      if (!D.date) { out.why = '日付を直す'; return out; }
      if (D.tooLong) { out.why = '長すぎます（1日200行まで）'; return out; }
      var R2 = D.res, items = R2.items.map(function (it) { return { exercise: it.exercise, doneOnly: it.doneOnly === true, sets: (it.sets || []).map(setOut) }; });
      var orig = items.slice(), made = {}, added = 0;
      var unread = [], moved = [];
      for (var j = 0; j < D.units.length; j++) {
        var u = D.units[j], a = actOf(D, u);
        if (a.auto === 'wait' || a.auto === 'skip') continue;   // wait：前の名前が未決＝その名前の決めることで止まる
        if (a.auto === 'memo') { unread.push(a.prefix ? a.prefix + '：' + memoText(u) : memoText(u)); continue; }
        if (a.auto === 'move') { moved.push(u.text); continue; }
        var d = S.dec[a.key];
        if (!d) { out.why = '決めることがあります'; return out; }
        if (d === 'ex' && S.decSrc[a.key] === 'default' && !canDefaultEx(u)) { out.why = '決めることがあります'; return out; }   // 設計73：既定の種目は送る前にもう一度確かめる（二重）
        if (isEx(d) && (!canEx(u) || (d !== 'ex' && !candOk(exOfDec(u, d))))) { out.why = '決めることがあります'; return out; }   // 送る前にも名前を確かめる（二重）   // 種目にできない行に種目の決めが当たった（送らない）
        if (isEx(d)) {
          var it = { exercise: exName(exOfDec(u, d)), doneOnly: !u.sets.length, sets: u.sets.map(setOut) };
          if (u.note) { if (exNoteOk()) it.note = impNorm(u.note); else unread.push(u.text); }   // 設計67：数字の無い種目のメモ（Worker が受けないときは社内メモへ＝捨てない）
          //   読んだ位置に入れる。前に差し込んだ数だけずらす（同じ日に2つ以上種目にしても順が崩れない）
          items.splice(Math.min(posOf(D, u) + added, items.length), 0, it); added++; made[u.j] = it;
        } else if (d === 'set') {
          var tg = a.rule && u.follow != null ? made[u.follow] : orig[u.item];
          if (!tg) { out.why = '決めることがあります'; return out; }
          tg.sets = tg.sets.concat(u.ruleSets.map(setOut)); tg.doneOnly = false;
        } else if (d === 'memo') unread.push(memoText(u));
        else if (d === 'move') moved.push(u.text);
      }
      var ml = [];
      for (var k = 0; k < D.memo.length; k++) {
        var m = D.memo[k];
        if (!m.h) { ml.push(m.t); continue; }
        if (!m.c) { out.why = '体のことが書かれた行を選んでください'; return out; }
        if (m.c === 'rw') { var t = String(m.rw || '').trim(); if (!t || MEMO_HEALTH.test(t)) { out.why = '書き直した行に体のことが残っています'; return out; } ml.push(t); }
        else if (m.c === 'move') moved.push(m.t);
      }
      if (unread.length) { ml.push('【読めなかった行】'); unread.forEach(function (t) { ml.push(t); }); }
      var pay = buildPayload(items);
      if (pay.length > MEMO_LIMITS.items || totalSets(items) > MEMO_LIMITS.total) { out.why = '種目・セットの上限（20種目・60セット）を超えます'; return out; }
      var note = impNorm(ml.join('\n'));
      if (note.length > NOTE_MAX) { out.why = 'メモが長すぎます（' + NOTE_MAX.toLocaleString('en-US') + '字まで）'; return out; }
      var hb = impNorm([D.health].concat(moved).filter(function (x) { return String(x || '').trim(); }).join('\n'));
      if (hb && healthIncluded(D) && hb.length > 2000) { out.why = '体の注意が長すぎます（2,000字まで）'; return out; }
      out.items = pay; out.note = note || null; out.health = hb && healthIncluded(D) ? hb : null; out.healthText = hb;
      if (!pay.length && !out.note && !out.health) out.why = hb ? '入れられる中身がありません（体の注意は入れません）' : '中身がありません';
      //   設計63：メモ・体の注意・種目を合わせた1日分が Worker の本文16KB を超えるなら、押す前に止める（送ってから「入力が長すぎます」にしない・切らない）
      //   見積もり＝送る中身（snapshot）の UTF-8 ＋ action・番号の鍵（128）＋ ID トークンの分（BODY_RESERVE）
      else if (utf8Len(JSON.stringify(snapshot(D, out))) + 128 + BODY_RESERVE > BODY_BYTES) out.why = 'この日は長すぎて1回で送れません（メモか体の注意を短くしてください）';
      return out;
    }
    function snapshot(D, b) {
      var s = { customerId: cid, sessionDate: D.date };
      if (b.items.length) s.items = b.items;
      if (b.note) s.note = { body: b.note };
      if (b.health) s.health = { body: b.health };
      return s;
    }
    function digestBody(G) {
      var ml = [];
      for (var k = 0; k < G.lines.length; k++) {
        var m = G.lines[k];
        if (!m.h) { ml.push(m.t); continue; }
        if (!m.c) return { why: '体のことが書かれた行を選んでください' };
        if (m.c === 'rw') { var t = String(m.rw || '').trim(); if (!t || MEMO_HEALTH.test(t)) return { why: '書き直した行に体のことが残っています' }; ml.push(t); }
      }
      var body = impNorm(ml.join('\n'));
      if (!G.from || !G.to || G.from > G.to || G.to > todayYmd.slice(0, 7)) return { why: '期間を選んでください' };
      if (!body) return { why: '中身がありません' };
      if (body.length > 4000) return { why: '長すぎます（4,000字まで）' };
      return { body: body, why: '' };
    }

    // ---- 描く
    function badge(t, warn) { return el('span', { class: 'k-flag' + (warn ? '' : ' grey') + ' k-pimp-badge', style: 'font-size:12px;', text: t }); }
    function bandText() {
      var inc = 0, recent = 0, old = 0, same = 0, need = 0, dfix = 0, hcount = 0, bnd = cur.trBoundary || '';
      S.days.forEach(function (D) {
        var b = build(D);
        if (!D.date) dfix++; else if (b.why && b.why !== '中身がありません') need++;
        if (existing(D)) same++;
        if (D.health.trim()) hcount++;
        if (!b.why && included(D) && D.st !== 'done') { inc++; if (bnd && D.date >= bnd) recent++; else old++; }
      });
      var hl = !hcount ? '' : ('体の注意 ' + hcount + '日（' + (healthOn() ? '注意することへ入れます'
        : S.consent === 'agreed' ? 'いまは止めています・入れません' : S.consent === 'none' ? '同意が無いため入れません' : '同意を確かめられないため入れません') + '）');
      return { inc: inc, parts: ['記録に入れる ' + inc + '日' + (bnd ? '（直近3か月 ' + recent + '日・3か月より前 ' + old + '日）' : ''),
        'まとめ ' + S.digests.length + '件' + S.digests.map(function (g) { return g.from && g.to ? '（' + periodLabel(g.from, g.to) + '）' : '（期間を選ぶ）'; }).join(''),
        S.all === 'ok' ? '同じ日に記録がある日 ' + same + '日（既定で入れない）' : (S.all === 'loading' ? '同じ日の記録を確かめています…' : '同じ日の記録を確かめられません（全部の日を既定で入れない）'),
        '決めることがある日 ' + need + '日', '日付を直す日 ' + dfix + '日', hl].filter(Boolean) };
    }
    function draw() {
      info.innerHTML = ''; list.innerHTML = ''; bar.innerHTML = '';
      if (S.stop) info.appendChild(msg(S.stop, true));
      if (S.reading) { info.appendChild(msg('読んでいます…（' + S.days.length + '日）')); return; }
      if (S.checks.length) info.appendChild(el('div', { class: 'k-card k-pimp-check', style: 'display:flex;flex-direction:column;gap:2px;font-size:13px;white-space:pre-wrap;' },
        [el('div', { style: 'font-weight:700;', text: '確認が必要な点 ' + S.checks.length + '件' })].concat(S.checks.map(function (t) { return el('div', { text: t }); }))));
      if (!S.days.length && !S.digests.length) { if (S.wasRead && !S.checks.length && String(ta.value || '').trim() && !S.stop) info.appendChild(msg('日付の行（年/月/日）が見つかりませんでした。共有のプロンプトの出力をそのまま貼ってください。', true)); return; }
      if (S.piiWarn) info.appendChild(el('div', { class: 'k-msg bad k-pimp-pii', role: 'alert', text: '名前などが残っていたと AI が書いています。貼る前の置き換えを確かめてください。' }));
      if (S.pre.length) info.appendChild(el('div', { class: 'k-sub k-pimp-pre', style: 'white-space:pre-wrap;font-size:12px;', text: '区切りより前の文（入れません）：\n' + S.pre.join('\n') }));
      applyDefaults();
      var bt = bandText();
      info.appendChild(el('div', { class: 'k-card k-pimp-band', style: 'display:flex;flex-direction:column;gap:2px;font-size:13px;' }, bt.parts.map(function (t) { return el('div', { text: t }); })));
      S.gmap = {};
      var gs = groups().filter(function (g) { return S.decSrc[g.key] !== 'default'; });
      //   設計73：既定で種目にした名前は決めることに出さず、名前を全部並べた1行（押すと開いて変えられる）。数＝名前の鍵の数（全部の日）
      var au = Object.keys(S.decSrc).filter(function (k) { return S.decSrc[k] === 'default' && S.dec[k] === 'ex' && S.autoRep[k]; });
      if (au.length) {
        var ab = el('div', { class: 'k-pimp-autos', style: 'display:flex;flex-direction:column;gap:6px;' });
        ab.appendChild(el('button', { type: 'button', class: 'k-btn out small k-pimp-autotg', 'aria-expanded': S.autoOpen ? 'true' : 'false', style: 'min-height:44px;margin:0;text-align:left;white-space:normal;',
          text: '新しい種目 ' + au.length + '件：' + au.map(function (k) { return S.autoRep[k].name; }).join('・'), onclick: function () { S.autoOpen = !S.autoOpen; draw(); } }));
        if (S.autoOpen) au.forEach(function (k) { ab.appendChild(groupCard(S.gmap[k] || gOf({}, { key: k }, S.autoRep[k]), null)); });
        list.appendChild(ab);
      }
      if (gs.length) {
        var left = gs.filter(function (g) { return !S.dec[g.key]; }).length;
        var gb = el('div', { class: 'k-pimp-groups', style: 'display:flex;flex-direction:column;gap:6px;' }, [el('div', { class: 'k-pimp-gcount', style: 'font-weight:700;font-size:14px;', text: '決めること 残り' + left + '件' })]);
        gs.forEach(function (g) { gb.appendChild(groupCard(g, null)); });
        list.appendChild(gb);
      }
      S.days.slice(0, S.shown).forEach(function (D) { list.appendChild(dayRow(D)); });
      if (S.days.length > S.shown) list.appendChild(el('button', { type: 'button', class: 'k-btn out k-pimp-more', style: 'min-height:44px;', text: '続きを表示（あと' + (S.days.length - S.shown) + '日）', onclick: function () { S.shown += IMP_LIM.page; draw(); } }));
      S.digests.forEach(function (G) { list.appendChild(digestRow(G)); });
      drawBar(bt);
    }
    function dayRow(D) {
      var b = build(D), ex = existing(D), inc = included(D) && !b.why;
      var c = el('div', { class: 'k-card k-pimp-day', 'data-k': D.k, style: 'padding:8px 10px;display:flex;flex-direction:column;gap:6px;' });
      var nEx = b.items.length, nSet = b.items.reduce(function (a, x) { return a + x.sets.length; }, 0);
      var head = el('button', { type: 'button', class: 'k-dayrow k-pimp-row', 'aria-expanded': S.open[D.k] ? 'true' : 'false', style: 'min-height:44px;flex-wrap:wrap;gap:4px;text-align:left;',
        onclick: function () { S.open[D.k] = !S.open[D.k]; draw(); } }, [
        el('span', { style: 'font-weight:700;', text: D.date ? mdw(D.date) + ' ' + D.date.slice(0, 4) : D.raw || '（日付なし）' }),
        el('span', { class: 'k-sub', text: (nEx ? '種目' + nEx + '・セット' + nSet : '') + (b.note ? (nEx ? '・' : '') + 'メモ' : '') })]);
      c.appendChild(head);
      var flags = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' });
      if (D.st === 'done') flags.appendChild(badge(D.replayed ? '済（前に入れた分・二重にしていません）' : (D.noteSame ? '済（同じ社内メモがその日に既にあったため、メモは重ねていません）' : '済')));
      if (D.st === 'unknown') flags.appendChild(badge('結果を確かめています（［続きから］で送り直します）', true));
      if (D.st === 'fail') flags.appendChild(badge('入りませんでした：' + D.why, true));
      if (ex) flags.appendChild(badge('記録あり ' + ex + '件', true));
      if (!D.date) flags.appendChild(badge('日付を直す', true));
      else if (b.why) flags.appendChild(badge(b.why, true));
      if (D.health.trim()) flags.appendChild(badge(healthIncluded(D) ? '体の注意（入れます）' : '体の注意（入れません）', !healthIncluded(D)));
      c.appendChild(flags);
      if (D.st !== 'done' && !b.why) {
        c.appendChild(el('button', { type: 'button', class: 'k-btn ' + (inc ? '' : 'out ') + 'small k-pimp-inc', 'aria-pressed': inc ? 'true' : 'false', style: 'min-height:44px;margin:0;',
          text: inc ? '入れる（押すと入れない）' : '入れない（押すと入れる）', onclick: function () { D.include = !inc; draw(); } }));
      }
      if (S.open[D.k]) c.appendChild(dayDetail(D, b));
      return c;
    }
    //   名前ごとの決めること：入れる日（済んでいない・入れない日を除く）にある決定待ちを、決め方の鍵でまとめる（新しい日が上の順）
    function gOf(m, a, u) { return m[a.key] || (m[a.key] = { key: a.key, u: u, rule: !!a.rule || u.type === 'rule', n: 0, seen: {}, health: false, exOk: canEx(u) }); }
    function groups() {
      var order = [];
      S.days.forEach(function (D) {
        if (!D.res || D.st === 'done' || !included(D)) return;
        D.units.forEach(function (u) {
          var a = actOf(D, u); if (!a.key) return;
          var fresh = !S.gmap[a.key], g = gOf(S.gmap, a, u);
          if (fresh) order.push(g);
          if (!g.seen[D.k]) { g.seen[D.k] = 1; g.n++; }
          if (MEMO_HEALTH.test(u.text)) g.health = true;
          if (!canEx(u)) g.exOk = false;   // ★同じ鍵の1つでも種目にできなければ出さない（代表の1件だけで決めない・関門② 改訂9 重大）
        });
      });
      return order;
    }
    /** 決めることのカード（上の一覧＝inDay null・日の中身＝その日の決定待ち u）。ボタンは名前ごとの決め方を書き換える */
    function groupCard(g, inDay) {
      var u = inDay || g.u, d = S.dec[g.key] || null, nameG = g.key.indexOf('n:') === 0;
      var pc = el('div', { class: 'k-caution ' + (inDay ? 'k-pimp-pend' : 'k-pimp-group'), 'data-key': g.key, style: 'display:flex;flex-direction:column;gap:6px;' });
      var head = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' }, [el('span', { style: 'white-space:pre-wrap;font-size:14px;' + (nameG && !inDay ? 'font-weight:700;' : ''), text: nameG && !inDay ? u.name : u.text })]);
      if (!inDay && g.n > 1) head.appendChild(badge(g.n + '日'));
      pc.appendChild(head);
      var set = function (v) { return function () { S.dec[g.key] = S.dec[g.key] === v ? null : v; delete S.decSrc[g.key]; draw(); }; };
      var bs = [];
      if (g.rule) bs.push(sbtn('セットにする（' + impLine(u.ruleSets) + '）', 'k-pimp-set', set('set'), d === 'set'));
      if (nameG && g.exOk && canEx(u)) {
        bs.push(sbtn('「' + u.name + '」を種目にする', 'k-pimp-ex', set('ex'), d === 'ex'));
        impCands(u).forEach(function (cn) { bs.push(sbtn('「' + cn + '」にする', 'k-pimp-cand', set('c:' + cn), d === 'c:' + cn)); });
      }
      if (!g.health && !MEMO_HEALTH.test(u.text)) bs.push(sbtn(u.p && u.p.pii ? '「' + memoText(u) + '」をメモに残す' : 'メモに残す', 'k-pimp-memo', set('memo'), d === 'memo'));
      else if (healthOn()) bs.push(sbtn('体の注意へ移す', 'k-pimp-move', set('move'), d === 'move'));
      bs.push(sbtn('入れない', 'k-pimp-drop', set('drop'), d === 'drop'));
      pc.appendChild(btnRow(bs));
      if (isEx(d) && !exKnown(exOfDec(u, d))) pc.appendChild(el('div', { class: 'k-sub k-pimp-part', text: '部位：' + label(PART_KEYS, guessPart(exOfDec(u, d))) + '（推定）' }));
      return pc;
    }
    function btnRow(kids) { return el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, kids); }
    function sbtn(text, cls, fn, on) { return el('button', { type: 'button', class: 'k-btn small ' + (on ? '' : 'out ') + cls, 'aria-pressed': on ? 'true' : 'false', style: 'min-height:44px;margin:0;', text: text, onclick: fn }); }
    function dayDetail(D, b) {
      var x = el('div', { class: 'k-pimp-detail', style: 'display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--k-line);padding-top:8px;' });
      if (!D.date || D.dateErr) {
        var di = el('input', { type: 'date', class: 'k-in k-pimp-date', 'aria-label': 'この日の日付', max: todayYmd, value: D.date || '' });
        x.appendChild(el('div', { class: 'k-sub', text: '日付の行：' + D.raw + '（' + (D.dateErr === 'future' ? '未来の日付です' : D.dateErr === 'bad' ? '実在しない日付です' : '年が分かりません') + '）。正しい日付を選んでください。' }));
        x.appendChild(btnRow([di, sbtn('この日付にする', 'k-pimp-dateok', function () {
          var v = String(di.value || '');
          if (!isRealYmd(v) || v > todayYmd) { window.alert('今日以前の実在する日付を選んでください。'); return; }
          D.date = v; D.dateErr = null; D.include = null; parseDay(D); draw();
        })]));
      }
      b.items.forEach(function (it) { x.appendChild(exBlock(it.exercise, it.sets.map(function (st) { return { weight_kg: st.weight, reps: st.reps, assist_reps: st.assist, forced: st.forced, drops: (st.drops || []).map(function (q) { return { weight_kg: q.weight, reps: q.reps, assist_reps: q.assist, forced: q.forced }; }) }; }))); });
      //   この日の決めること（押すと、同じ名前・同じ行の全部の日に効く）
      D.units.forEach(function (u) { var a = actOf(D, u); if (a.key) x.appendChild(groupCard(S.gmap[a.key] || gOf({}, a, u), u)); });
      D.memo.forEach(function (m) { x.appendChild(lineBox(m, true)); });
      if (D.health.trim()) {
        x.appendChild(el('div', { class: 'k-caution k-pimp-health', style: 'white-space:pre-wrap;font-size:14px;', text: '体の注意：' + D.health + '\n' + (healthIncluded(D) ? '→「注意すること」の日付つきの記録に入れます' : healthOn() ? '→ 入れません' : S.consent === 'none' ? '→ 同意が無いため入れません' : S.consent === 'agreed' ? '→ いまは止めているため入れません' : '→ 同意を確かめられないため入れません') }));
        if (healthOn()) x.appendChild(sbtn(healthIncluded(D) ? '体の注意を入れない' : '体の注意を入れる', 'k-pimp-hinc', function () { D.healthInc = !healthIncluded(D); draw(); }));
      }
      //   この日の文を直す（数字とメモ）。読み直したら、それまでの決定は捨てる
      var ed = el('div', { style: 'display:none;flex-direction:column;gap:6px;' });
      var tTa = el('textarea', { rows: '5', class: 'k-memo k-pimp-tedit', 'aria-label': 'この日の数字', 'data-nodirty': '1' }); tTa.value = D.train;
      var mTa = el('textarea', { rows: '4', class: 'k-memo k-pimp-medit', 'aria-label': 'この日のメモ', 'data-nodirty': '1' }); mTa.value = D.memo.map(function (m) { return m.t; }).join('\n');
      ed.appendChild(tTa); ed.appendChild(mTa);
      ed.appendChild(sbtn('読み直す', 'k-pimp-reparse', function () { D.train = String(tTa.value || ''); D.memo = impMemoLines(String(mTa.value || '').split(/\r\n|\r|\n/)); D.include = null; parseDay(D); draw(); }, true));
      x.appendChild(sbtn('この日の文を直す', 'k-pimp-edit', function () { ed.style.display = ed.style.display === 'none' ? 'flex' : 'none'; }));
      x.appendChild(ed);
      x.appendChild(el('div', { class: 'k-note-hint', style: 'margin:0;', text: '痛み・診断・服薬は社内メモに入れません（「注意すること」へ）' }));
      return x;
    }
    //   健康の言葉に当たった行：書き直す／入れない（同意あり・開いているときは体の注意へ移す）。当たらない行はそのまま
    function lineBox(m, canMove) {
      if (!m.h) return el('div', { style: 'white-space:pre-wrap;font-size:14px;', text: m.t });
      var c = el('div', { class: 'k-caution k-pimp-hline', style: 'display:flex;flex-direction:column;gap:6px;' });
      c.appendChild(el('div', { style: 'white-space:pre-wrap;font-size:14px;', text: '体のことが書かれた行：' + m.t }));
      var bs = [sbtn('書き直す', 'k-pimp-rw', function () { m.c = m.c === 'rw' ? null : 'rw'; if (m.c === 'rw' && !m.rw) m.rw = m.t; draw(); }, m.c === 'rw')];
      if (canMove && healthOn()) bs.push(sbtn('体の注意へ移す', 'k-pimp-hmove', function () { m.c = m.c === 'move' ? null : 'move'; draw(); }, m.c === 'move'));
      bs.push(sbtn('入れない', 'k-pimp-hdrop', function () { m.c = m.c === 'drop' ? null : 'drop'; draw(); }, m.c === 'drop'));
      c.appendChild(btnRow(bs));
      if (m.c === 'rw') {
        var inp = el('input', { type: 'text', class: 'k-in k-pimp-rwin', 'aria-label': '書き直す', value: m.rw, 'data-nodirty': '1' });
        inp.onchange = function () { m.rw = inp.value; draw(); };
        c.appendChild(inp);
        if (MEMO_HEALTH.test(String(m.rw || ''))) c.appendChild(el('div', { class: 'k-sub', style: 'color:var(--k-warn);', text: 'まだ体のことの言葉が残っています。消してください。' }));
      }
      return c;
    }
    function digestRow(G) {
      var r = digestBody(G);
      var c = el('div', { class: 'k-card k-pimp-digest', style: 'padding:8px 10px;display:flex;flex-direction:column;gap:6px;' });
      c.appendChild(el('div', { style: 'font-weight:700;', text: 'これまでのまとめ ' + (G.from && G.to ? periodLabel(G.from, G.to) : '（期間が読めません）') }));
      var flags = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' });
      if (G.st === 'done') flags.appendChild(badge(G.replayed ? '済（前に入れた分・二重にしていません）' : '済'));
      if (G.st === 'unknown') flags.appendChild(badge('結果を確かめています', true));
      if (G.st === 'fail') flags.appendChild(badge('入りませんでした：' + G.why, true));
      if (r.why) flags.appendChild(badge(r.why, true));
      if (G.skipped) flags.appendChild(badge('体の注意の節 ' + G.skipped + '行は入れません', true));
      c.appendChild(flags);
      if (!G.from || !G.to || G.from > G.to || G.to > todayYmd.slice(0, 7)) {
        var f = el('input', { type: 'month', class: 'k-in k-pimp-gfrom', 'aria-label': 'いつから', value: G.from || '' }), t = el('input', { type: 'month', class: 'k-in k-pimp-gto', 'aria-label': 'いつまで', value: G.to || '' });
        c.appendChild(btnRow([f, t, sbtn('この期間にする', 'k-pimp-gok', function () { G.from = /^\d{4}-\d{2}$/.test(f.value) ? f.value : null; G.to = /^\d{4}-\d{2}$/.test(t.value) ? t.value : null; draw(); })]));
      }
      G.lines.forEach(function (m) { c.appendChild(lineBox(m, false)); });
      if (G.st !== 'done' && !r.why) c.appendChild(sbtn(G.include ? '入れる（押すと入れない）' : '入れない（押すと入れる）', 'k-pimp-ginc', function () { G.include = !G.include; draw(); }, G.include));
      return c;
    }
    function isRealYmd(v) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); return !!m && memoReal(+m[1], +m[2], +m[3]) === v; }
    function queue() {
      var days = S.days.filter(function (D) { return D.st !== 'done' && included(D) && !build(D).why; }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
      var digs = S.digests.filter(function (G) { return G.st !== 'done' && G.include && !digestBody(G).why; });
      return { days: days, digs: digs };
    }
    function drawBar(bt) {
      var q = queue(), n = q.days.length + q.digs.length;
      var started = S.days.some(function (D) { return D.st !== 'todo'; }) || S.digests.some(function (G) { return G.st !== 'todo'; });
      if (S.progress) bar.appendChild(el('div', { class: 'k-sub k-pimp-prog', role: 'status', style: 'text-align:center;', text: S.progress }));
      if (S.reauth) {
        bar.appendChild(msg('ログインの更新が必要です。［ログインし直す］→ 戻ったら同じ文を貼り直して［続きから］（入った日は二重になりません）。', true));
        bar.appendChild(el('button', { type: 'button', class: 'k-btn k-pimp-reauth', style: 'min-height:48px;', text: 'ログインし直す', onclick: function () { wipe(); reauth(null); } }));
        return;
      }
      if (S.sendErr) bar.appendChild(msg(S.sendErr, true));
      var b = el('button', { type: 'button', class: 'k-btn k-pimp-send', style: 'min-height:48px;', text: S.sending ? '入れています…' : (n ? (started ? '続きから（' : '') + (q.days.length ? q.days.length + '日分' : '') + (q.digs.length ? (q.days.length ? '・' : '') + 'まとめ' + q.digs.length + '件' : '') + 'を入れる' + (started ? '）' : '') : '入れるものはありません') });
      b.disabled = S.sending || !n || S.all === 'loading' || S.consent === 'loading';
      b.onclick = function () { send(); };
      bar.appendChild(b);
    }

    // ---- 送る（1日ずつ・止まったら［続きから］）
    function impPost(body) {
      adoptFreshToken();
      if (tokenNeedsRefresh()) return Promise.resolve({ success: false, code: 'NEED_REAUTH' });
      body.idToken = idToken;
      return post(body).then(function (r) {
        if (r && r.code === 'UNAUTHORIZED') {
          var f = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : '';
          if (f && f !== idToken) { idToken = f; body.idToken = f; return post(body).then(function (r2) { return r2 && r2.code === 'UNAUTHORIZED' ? { success: false, code: 'NEED_REAUTH' } : r2; }, function () { return { success: false, code: 'NETWORK' }; }); }
          return { success: false, code: 'NEED_REAUTH' };
        }
        return r;
      }, function () { return { success: false, code: 'NETWORK' }; });
    }
    function hhmmOf(ms) { var t = new Date(Number(ms) + 9 * 3600000); return t.getUTCHours() + '時' + String(t.getUTCMinutes()).padStart(2, '0') + '分'; }
    function stopWith(r, item) {
      S.sending = false;
      var c = r && r.code;
      if (c === 'NEED_REAUTH') { S.reauth = true; }
      else if (c === 'NETWORK' || c === 'BAD_RESPONSE' || !r) { item.st = 'unknown'; S.sendErr = '通信が切れました。［続きから］で同じ内容を送り直します（入っていれば二重になりません）。'; }
      else if (c === 'RATE_LIMITED') { S.sendErr = '回数の上限です。' + (typeof r.retryAt === 'number' ? hhmmOf(r.retryAt) + 'から' : '少し時間をおいて') + '［続きから］を押してください（まだ送っていない日から送ります）。'; }
      else if (c === 'NO_CONSENT') { S.consent = 'none'; S.sendErr = '健康情報の同意が記録されていないため止めました。体の注意を外したので、［続きから］で残りを入れられます。'; }
      else if (c === 'HEALTH_IMPORT_OFF') { S.healthImport = false; S.sendErr = '体の注意の取り込みはいまは止めています。体の注意を外したので、［続きから］で残りを入れられます。'; }
      else { item.st = 'fail'; item.why = errText(r); S.sendErr = (item.date ? md(item.date) : 'まとめ') + '：' + errText(r) + '（止めました）'; }
      draw();
    }
    function send() {
      if (S.sending) return;
      var gen = S.gen, q = queue(), total = q.days.length + q.digs.length, i = 0;
      if (!total) return;
      S.sending = true; S.sendErr = ''; S.reauth = false; draw();
      var items = q.days.map(function (D) { return { D: D }; }).concat(q.digs.map(function (G) { return { G: G }; }));
      (function next() {
        //   ★古い世代（文を変えた・wipe した）の続きは何もしない。S.sending は wipe・入力の側が戻す（新しい送信の印を古い続きが倒さない・関門② 段3 2周目）
        if (gen !== S.gen || !ta.isConnected || cur.customerId !== cid) return;
        if (i >= items.length) { S.sending = false; S.progress = total + '件 入れました'; draw(); return; }
        var it = items[i], target = it.D || it.G;
        S.progress = (i + 1) + '／' + total + ' 入れています';
        var p;
        if (it.D) {
          var b = build(it.D);
          if (b.why) { i++; next(); return; }
          var snap = snapshot(it.D, b);
          p = reqIdFrom('imp-', snap).then(function (rid) {
            if (!rid) return { success: false, code: 'NO_CRYPTO' };
            var body = { action: 'k_importDay', clientReqId: rid };
            if (zeroOk()) body.zeroRep = true;   // 設計105：古い Worker は知らない鍵を 400 にする＝受けると分かったときだけ
            for (var k in snap) body[k] = snap[k];
            return impPost(body);
          });
        } else {
          var g = digestBody(it.G);
          if (g.why) { i++; next(); return; }
          var gs = { customerId: cid, rev: 0, periodFrom: it.G.from, periodTo: it.G.to, body: g.body, origin: 'import' };
          p = reqIdFrom('imh-', gs).then(function (rid) {
            if (!rid) return { success: false, code: 'NO_CRYPTO' };
            var body = { action: 'k_saveHistory', clientReqId: rid };
            for (var k in gs) body[k] = gs[k];
            return impPost(body);
          });
        }
        p.then(function (r) {
          if (gen !== S.gen || !ta.isConnected || cur.customerId !== cid) return;
          if (r && r.success) { target.st = 'done'; target.replayed = r.replayed === true; target.noteSame = r.noteSame === true; i++; draw(); next(); return; }
          stopWith(r, target);
        }, function () { if (gen !== S.gen || !ta.isConnected || cur.customerId !== cid) return; stopWith(null, target); });
      })();
    }
    draw();
  }

  function trainingForm(sessions, exRestore, opts) {
    var c = el('div', { class: 'k-trform k-kpform' }), formC = c;   // 設計93：k-kpform＝下の箱の高さだけ余白   // formC：フォームの箱（c は直す画面で一時的に外の箱を指す・設計58）
    var tid = String((window.state && state.trainerId) || ''), cid = cur.customerId, cname = cur.name;
    var EX = opts && opts.edit ? opts.edit : null, EDIT = !!EX;
    var HV = TR_LAYOUT === 'single';   // 設計97：全部の種目を1枚に縦に並べる（D.openEi は常に -1＝ページは開かない）
    //   ★鍵・顧客・名前はフォームを作った時点で固定する（送信中に別の顧客を開いても、その顧客の下書きを触らない・関門②）
    var draftKey = EDIT ? edKey(tid, cid) : TR_DRAFT_PREFIX + tid + ':' + cid;
    var sending = false;
    function same() { return String((window.state && state.trainerId) || '') === tid && cur.customerId === cid; }
    //   ログインの取り直しの退避（直す画面は直す画面に戻る・§4-7）
    function trTag(extra) {
      var t = EDIT ? { kind: 'trainingEdit', customerId: cid, sid: String(EX.session_id) } : { kind: 'training', customerId: cid };
      if (extra) Object.keys(extra).forEach(function (k) { t[k] = extra[k]; });
      return t;
    }
    var D = lsGet(draftKey);
    if (D && (D.tid !== tid || D.cid !== cid || D.v !== 1)) D = null;
    //   ---- 設計58 §4-8：直す下書きの持ち主（formId）と世代（ver）。後から開いた入力の画面が持ち主になる
    var formId = newReqId(), edFrozen = false, edDisposed = false, edReadOnly = false, edSent = '', edNote = '';
    if (EDIT) {
      if (D && String(D.editOf) !== String(EX.session_id)) { c.appendChild(msg('ほかの日の記録を直している途中です。日別の記録から開き直してください。', true)); return c; }
      if (D && !D.pending && Number(D.editRev) !== Number(EX.rev)) { edNote = 'ほかの端末で記録が変わっていたため、直しかけを破棄して最新の記録から開きました。'; D = null; }
    }
    var restored = !!D;
    if (EDIT && !D) {
      D = { v: 1, tid: tid, cid: cid, mode: 'edit', editOf: String(EX.session_id), editRev: Number(EX.rev), sessionDate: String(EX.session_date),
            items: sessToItems(EX), reqId: newReqId(), pending: null, at: Date.now(), owner: formId, ver: 0 };
      D.base = edBase(D.sessionDate, D.items);
    }
    if (!D) D = { v: 1, tid: tid, cid: cid, sessionDate: today(), items: [], reqId: newReqId(), pending: null, at: Date.now() };
    D.openEi = -1;   // 設計81：開き直したら必ず一覧から（下書きの形は変えない・openEi の意味は「開いているページ（-1＝一覧）」）
    if (EDIT) {
      if (D.pending) edReadOnly = true;   // ★送り直しの画面は持ち主を取らない・何も書かない（§4-8）
      else { D.owner = formId; D.ver = Number(D.ver || 0) + 1; D.at = Date.now(); if (!edStore(draftKey, D, formId)) { D.ver -= 1; } }   // このフォームの最初の書き込み（例外はこの1回だけ）
    }
    /** 直す下書きを書く：持ち主が自分・世代が同じときだけ（違えば凍結して書かない） */
    function edSave() {
      if (edFrozen || edDisposed || edReadOnly) return true;   // ★凍結・後始末の後は何も書かない（画面はもう使えない）
      var st = lsGet(draftKey);
      if (!st || st.owner !== formId || Number(st.ver) !== Number(D.ver)) { edFreeze('ほかの画面で変わりました。開き直してください。'); return true; }
      D.ver = Number(D.ver) + 1; D.at = Date.now();
      if (!edStore(draftKey, D, formId)) { D.ver -= 1; return false; }
      return true;
    }
    function save() {
      if (EDIT) { var ok1 = edSave(); if (!ok1 && note) note.textContent = 'この端末に下書きを残せません（保存するまで画面を閉じないでください）。'; return ok1; }
      D.at = Date.now(); var ok = lsSet(draftKey, D); if (!ok && note) note.textContent = 'この端末に下書きを残せません（保存するまで画面を閉じないでください）。'; return ok;
    }
    //   凍結：このフォームを止め、理由と次の操作を出す（書かない・送らない）。購読も外す
    function edFreeze(text, dayLink) {
      if (edFrozen || edDisposed) return;
      edFrozen = true; edDispose(); pgOff();   // 設計81：ページの印・ちょい見せ・端の受け口を外してから中身を替える
      if (saveBtn && saveBtn.parentNode && saveBtn.classList.contains('k-hsave')) saveBtn.parentNode.removeChild(saveBtn);
      try { closeSheet(); } catch (e) {}   // 設計80
      c.innerHTML = '';
      c.appendChild(el('div', { class: 'k-caution k-edfrozen' }, [el('div', { class: 'k-h', text: text })]));
      if (dayLink) c.appendChild(el('button', { class: 'k-btn out', text: '日別の記録を確かめる', onclick: function () { cur.wantDayView = cid; open(cid, cname, 'training', null, 'replace'); } }));
      c.appendChild(el('button', { class: 'k-btn out', text: '開き直す', onclick: function () { open(cid, cname, 'training', null, 'replace'); } }));
    }
    //   購読（ほかのタブ＝storage・同じタブ＝通知）。自分の書き込みの通知は無視する
    function edOnChange(key, oldRaw, newRaw, src) {
      if (edDisposed || edFrozen || key !== draftKey || (src && src === formId)) return;
      if (!c.isConnected) { edDispose(); return; }
      if (newRaw == null) {
        var ov = null; try { ov = oldRaw ? JSON.parse(oldRaw) : null; } catch (e) { ov = null; }
        var pr = ov && ov.pending ? String(ov.pending.reqId || '') : '';
        //   ★ほかの画面では成功と言い切らない（鍵が消える理由は成功・破棄・期限切れの3つ・§4-8）
        if (pr && (pr === edSent || (D.pending && pr === String(D.pending.reqId)))) edFreeze('この直しは別の画面で片づきました（保存または破棄）。日別の記録で確かめてください。', true);
        else edFreeze('ほかの画面で変わりました。開き直してください。');
        return;
      }
      var nv = null; try { nv = JSON.parse(newRaw); } catch (e) { nv = null; }
      if (edReadOnly) {
        //   送り直しの画面：pending の有無か reqId が変わったときだけ作り直す（owner・ver だけの変化は無視＝連鎖しない）
        var was = D.pending ? String(D.pending.reqId) : '', now = nv && nv.pending ? String(nv.pending.reqId) : '';
        if (was !== now && !sending) { edDispose(); open(cid, cname, 'training', { kind: 'trainingEdit', customerId: cid, sid: String(EX.session_id), navMode: 'replace' }, 'replace'); }
        return;
      }
      if (sending) return;   // 送信中は結果の処理に任せる（入力欄は止めてある）
      if (!nv || nv.owner !== formId || Number(nv.ver) !== Number(D.ver)) edFreeze('ほかの画面で変わりました。開き直してください。');
    }
    function onStorage(e) { if (e && e.key === draftKey) edOnChange(e.key, e.oldValue, e.newValue, ''); }
    function onEdEvt(e) { var d = e && e.detail; if (d) edOnChange(d.key, d.oldValue, d.newValue, d.sourceFormId); }
    function edDispose() {
      if (edDisposed) return;
      edDisposed = true;
      try { window.removeEventListener('storage', onStorage); document.removeEventListener(ED_EVT, onEdEvt); } catch (e) {}
      if (cur.edDispose === edDispose) cur.edDispose = null;
    }
    if (EDIT) {
      edDisposeCur();
      window.addEventListener('storage', onStorage);
      document.addEventListener(ED_EVT, onEdEvt);
      cur.edDispose = edDispose;
    }
    function rOn() { return !EDIT && restOn(); }   // ★直す画面では休憩タイマーを数えない
    //   設計53：種目の並べ替え。開いている種目・休憩の帯は同じ種目に付いたまま（添字を付け替える）。送信中・送った結果待ちは動かさない
    var udFor = -1, moveMsg = '';
    function canReorder() { return !sending && !D.pending && D.items.length > 1; }
    function reorderItems(from, to, keepFocus) {
      if (!canReorder() || from === to || from < 0 || to < 0 || from >= D.items.length || to >= D.items.length) return;
      var prev = D.items, prevOpen = D.openEi, prevRest = rest.pos ? { ei: rest.pos.ei, si: rest.pos.si } : null;
      D.items = moveIndex(D.items, from, to);
      if (D.openEi != null && D.openEi >= 0) D.openEi = movedIndex(D.openEi, from, to);
      if (rest.pos) rest.pos.ei = movedIndex(rest.pos.ei, from, to);
      if (!save()) { D.items = prev; D.openEi = prevOpen; if (prevRest) { rest.pos.ei = prevRest.ei; } window.alert('この端末に下書きを残せないため、順番を変えられませんでした。'); draw(); return; }
      udFor = udFor >= 0 ? movedIndex(udFor, from, to) : -1;   // 設計53 関門② 2：上へ／下へを出している種目に付いたまま
      moveMsg = D.items[to].exercise + 'を' + (to + 1) + '番目に動かしました';
      draw();
      if (keepFocus) { var g = list.querySelector('.k-grip[data-idx="' + to + '"]'); if (g) { try { g.focus(); } catch (e) {} } }
    }
    function trDragOpts(it, ei) {
      return { label: it.exercise, index: ei, count: D.items.length, scroller: cur.root,
        rows: function () { return Array.prototype.filter.call(list.children, function (x) { return x.hasAttribute && x.hasAttribute('data-ei'); }); },
        canMove: canReorder, onMove: reorderItems, onTap: function () { udFor = udFor === ei ? -1 : ei; draw(); },
        ctx: function () { return { items: D.items, cid: cur.customerId === cid ? cid : null }; } };
    }
    function trGrip(it, ei) { return TR_GRIP_HANDLE ? makeGrip(trDragOpts(it, ei)) : null; }
    //   D6：種目の行の長押しで浮かせる（種目が2つ以上・送信中／結果待ちは canReorder が止める）
    function trLongPress(rowEl, it, ei) { if (D.items.length > 1) lpBind(rowEl, trDragOpts(it, ei)); }
    var note = el('div', { class: 'k-sub', style: 'margin-bottom:8px;' });
    c.appendChild(note);

    //   ---- 送ったが応答が分からない（pending）＝編集させない
    if (D.pending) {
      c.appendChild(el('div', { class: 'k-caution' }, [el('div', { class: 'k-h', text: EDIT ? '記録を直した結果を確かめられませんでした' : '前回の保存の結果を確かめられませんでした' }),
        msg('通信が途中で切れた可能性があります。同じ内容で送り直しても、二重には記録されません。'),
        el('div', { style: 'font-size:13px;', text: md(D.pending.payload.sessionDate) + '・' + D.pending.payload.items.map(function (it) { return it.exercise + ' ' + (it.doneOnly === true ? '実施' : it.sets.length + 'セット'); }).join('・') }),
        D.pending.payload.member ? el('div', { class: 'k-sub', text: 'お客様に見える欄も一緒に送ります（同じ内容）' }) : null]));
      c.appendChild(el('button', { class: 'k-btn', text: '同じ内容で送り直す', onclick: function () { if (EDIT) sendEdit(D.pending.payload, D.pending.reqId); else send(D.pending.payload, D.pending.reqId); } }));
      c.appendChild(el('button', { class: 'k-btn out', text: '日別の記録を確かめる', onclick: function () { cur.wantDayView = cid; goBack(); } }));   // ★お客様に紐づける（別のお客様に持ち越さない・関門②）   // 専用画面→トレーニングの画面に戻って日別を開く
      var discardBtn = c.appendChild(el('button', { class: 'k-btn out k-danger', text: '破棄して入れ直す', onclick: function () {
        if (!window.confirm('送り直さずに破棄しますか？（記録されていたかは「日別の記録を確かめる」で見られます）')) return;
        if (EDIT) {   // ★保存されている pending が画面に出しているものと同じときだけ消す（ほかで片づいていたら触らない）
          var st0 = lsGet(draftKey);
          if (st0 && st0.pending && String(st0.pending.reqId) === String(D.pending.reqId)) edStore(draftKey, null, formId);
          edDispose(); open(cid, cname, 'training', null, 'replace'); return;
        }
        lsDel(draftKey); open(cid, cname, 'training', null, 'replace');
      } }));
      if (EDIT) discardBtn.textContent = '送り直さずに破棄';   // 設計58：直す画面は「入れ直す」ではない
      return c;
    }
    //   ---- お客様に見える欄だけを送ったが応答が分からない（mpending）＝編集させない（トレーニングの pending と同じ扱い）
    if (D.mpending) {
      var mq = D.mpending.payload || {};
      c.appendChild(el('div', { class: 'k-caution' }, [el('div', { class: 'k-h', text: 'お客様に見える欄の保存の結果を確かめられませんでした' }),
        msg('同じ内容で送り直しても、二重には残りません。'),
        el('div', { style: 'font-size:13px;white-space:pre-wrap;', text: md(mq.sessionDate) + '：' + String(mq.message || (mq.todo || []).join('・') || (mq.tags || []).join('・')).slice(0, 120) })]));
      c.appendChild(el('button', { class: 'k-btn', text: '同じ内容で送り直す', onclick: function () { sendMember(D.mpending.payload, D.mpending.reqId); } }));
      c.appendChild(el('button', { class: 'k-btn out', text: 'お客様の見え方を確かめる', onclick: function () { open(cid, cname, 'summary', { kind: 'sub', sub: 'mpreview' }); } }));
      c.appendChild(el('button', { class: 'k-btn out k-danger', text: '送り直さずに破棄', onclick: function () {
        if (!window.confirm('お客様に見える欄を送り直さずに破棄しますか？（残っていたかは「お客様の見え方を確かめる」で見られます）')) return;
        D.mpending = null; D.member = null; D.mReqId = newReqId(); save();   // 社内メモの書きかけは残す
        open(cid, cname, 'training', null, 'replace');
      } }));
      return c;
    }
    if (D.memoPending) {
      var mp0 = D.memoPending;
      c.appendChild(el('div', { class: 'k-caution' }, [el('div', { class: 'k-h', text: '指導メモの保存の結果を確かめられませんでした' }),
        msg((mp0.withTraining ? 'トレーニングの記録は保存済みです。' : '') + (mp0.memberSaved ? 'お客様に見える欄は保存済みです。' : '') + '指導メモは同じ内容で送り直しても、二重には残りません。'),
        el('div', { style: 'font-size:13px;white-space:pre-wrap;', text: md(mp0.date) + '：' + mp0.body.slice(0, 120) + (mp0.body.length > 120 ? '…' : '') })]));
      var resend = el('button', { class: 'k-btn', text: '同じ内容で送り直す', onclick: function () { if (!sending) submitMemo(mp0.date, mp0.body, '', !!mp0.memberSaved); } });
      saveBtn = resend; c.appendChild(resend);
      c.appendChild(el('button', { class: 'k-btn out', text: '指導の履歴を確かめる', onclick: function () { open(cid, cname, 'notes'); } }));
      c.appendChild(el('button', { class: 'k-btn out k-danger', text: '送り直さずに破棄', onclick: function () {
        if (!window.confirm('この指導メモを送り直さずに破棄しますか？（残っていたかは「指導の履歴を確かめる」で見られます）')) return;
        lsDel(draftKey); open(cid, cname, 'training', null, 'replace');
      } }));
      return c;
    }
    if (HV) c.classList.add('k-hvform');   // 設計97：送り直し・結果待ちの画面（上で返す）には付けない
    if (cur.root) cur.root.classList.toggle('k-hv', HV);   // キーパッドの見た目（入れ物に1つの箱）
    if (restored) { note.textContent = (EDIT ? '直しかけを戻しました（' : '途中を戻しました（') + fmtDate(D.at) + '）'; note.title = 'この端末に最大24時間残ります'; }   // 設計94：1行に短く（24時間の説明は title）
    if (EDIT && edNote) note.textContent = edNote;
    //   設計58：直す画面の案内（ダイアログは増やさない＝1行で知らせる）
    //   設計65：お客様に影響することだけ1行で残し、残りの2文は ? の中
    if (EDIT) c.appendChild(helpRow(el('div', { style: 'background:#edf2fb;border-radius:10px;padding:8px 10px;font-size:14px;color:var(--k-acc);', text: '保存すると、お客様の画面の数字も変わります' }), 'お客様に見える欄は「お客様の見え方」から直せます。日付を変えると、この日のお客様に見える欄も同じ日に移ります。', 'k-edhint'));
    //   メモから取り込んだ直後の1行（メモリにだけある件数の案内・原文は持たない）
    //   設計65：取り込みの直後の短い通知。TOAST_MS で消える・タップでも消える（帯で説明しない）
    if (!EDIT && trImportMsg && trImportMsg.cid === cid) {
      var toast = el('div', { class: 'k-toast', role: 'status', 'aria-live': 'polite', text: trImportMsg.text, onclick: function () { if (toast.parentNode) toast.parentNode.removeChild(toast); } });
      c.insertBefore(toast, note);
      setTimeout(function () { if (toast.parentNode) toast.parentNode.removeChild(toast); }, TOAST_MS);
    }
    if (!EDIT && trImportMsg && trImportMsg.cid === cid && trImportMsg.date) c.appendChild(el('div', { class: 'k-impdate', role: 'status', style: 'background:#fbefd9;border-radius:10px;padding:8px 10px;margin:0 0 8px;font-size:14px;font-weight:700;color:#5c3a05;', text: trImportMsg.date }));   // 設計56：取り込みの日付の1行
    if (!EDIT) trImportMsg = null;   // 設計58：直す画面は取り込みの案内を使わない（今日の記録の画面に残す）

    //   設計93 案1：今日の合計の帯（総挙上量・セット）。保存される本セットだけ・無理やり／ドロップ／自重は足さない＝設計90 の vol と同じ規則
    var sumVol = el('b', { class: 'k-sumvol' }), sumN = el('b', { class: 'k-sumn' });
    var sumBar = el('div', { class: 'k-sumbar', role: 'status', 'aria-live': 'off', 'data-nodirty': '1' }, [
      el('div', null, [sumVol, el('span', { text: HV ? 'ボリューム' : '総挙上量' })]), el('div', null, [sumN, el('span', { text: 'セット' })])]);
    c.insertBefore(sumBar, c.firstChild);
    function sumDraw() {
      var vol = 0, n = 0;
      buildPayload(D.items).forEach(function (x) { x.sets.forEach(function (st) {
        n++;
        var w = Number(st.weight), r = Number(st.reps);
        if (st.forced !== true && isFinite(w) && isFinite(r) && w > 0 && r >= 1) vol += w * r;
      }); });
      sumVol.textContent = ehT(Math.round(vol * 10) / 10); sumN.textContent = String(n);
      if (pgSumVol && pgSumVol.isConnected) { pgSumVol.textContent = sumVol.textContent; pgSumN.textContent = sumN.textContent; }   // 設計96：種目のページの合計（同じ値）
    }
    var pgSumVol = null, pgSumN = null;
    //   日付は見出しに出す（モック K3）。見出しの日付を押すと端末の日付ピッカーで変えられる
    var d = field('日付', D.sessionDate, 'date'); d.el.max = today(); d.el.setAttribute('data-nodirty', '1');
    //   ★設計55：透明な日付の入力欄は日付の文字の部分（.k-datehit）だけに置く（見出しの右上の保存・タイトルを覆わない）。置くのは refreshTop
    var hdDate = cur.root && cur.root.querySelector('.k-entrytext');
    if (hdDate) { d.el.className = 'k-dateover'; d.el.setAttribute('aria-label', '記録の日付を変える'); }
    else c.appendChild(d.row);
    //   設計55：トレーニング全体の保存は見出しの右上（下の帯は「いま開いている操作の確定ボタン」だけにする）
    var hdr = cur.root && cur.root.querySelector('.k-entryhead');
    var saveBtn = null;
    var sumOn = true, sumBtn = null, sumQ = false, noteAsked = false;   // noteAsked：設計111 改訂4 この画面で一言を1回問うた   // 設計111：［お客様に送る］（既定 on・端末に覚えない＝開くたび on）・sumQ＝Worker が送る段に積んだ
    if (hdr) { var oldHs = hdr.querySelector('.k-hsave'); if (oldHs) oldHs.remove(); hdr.classList.toggle('k-hvhead', HV); }   // 設計97：上の帯は白地に細線・［保存する］だけ紺の塗り
    //   設計56：下書きの日付が今日でないとき（前の日の下書きの続き）は1行で知らせる。過去の日をわざと入れる運用もある＝自動で変えない・ダイアログも出さない
    var dateWarn = el('div', { class: 'k-datewarn', role: 'status', 'aria-live': 'polite' });
    c.appendChild(dateWarn);
    function drawDateWarn() {
      dateWarn.innerHTML = '';
      if (EDIT) { dateWarn.style.display = 'none'; return; }   // 設計58：直す画面は過去の日が普通＝日付を変えても「今日にする」を出さない
      if (!D.sessionDate || D.sessionDate === today()) { dateWarn.style.display = 'none'; return; }
      //   設計95：細い帯（高さ32px・12px）。［今日にする］は枠なしの文字のボタン＝見た目は帯の中・押せる高さ44px は上へ12px はみ出す（上は .k-body の余白）
      dateWarn.style.cssText = 'display:flex;align-items:center;gap:6px;background:#fbefd9;border-radius:8px;padding:0 0 0 10px;margin:0 0 12px;min-height:32px;';
      dateWarn.appendChild(el('span', { style: 'flex:1;min-width:0;font-size:12px;font-weight:700;color:#5c3a05;', text: '日付が ' + mdw(D.sessionDate) + ' のままです' }));
      dateWarn.appendChild(el('button', { type: 'button', class: 'k-datetoday', style: 'flex:none;min-height:44px;margin:-12px 0 0;padding:0 10px;border:0;background:none;color:#5c3a05;font-size:12px;font-weight:700;text-decoration:underline;font-family:inherit;', text: '今日にする', onclick: function () {
        D.sessionDate = today(); d.el.value = D.sessionDate; save(); refreshTop(); drawDateWarn(); ensurePrev(); draw();
      } }));
    }
    drawDateWarn();
    //   設計56（2026-11-24 CEO 裁定・オーナー回答）：始め方は種目が0件のときだけ上に3つ（前回の記録から／メモ・音声から／手動で入れる）。
    //     1件以上のときは上に出さず、「＋ 種目を足す」の下に「＋ 音声・メモを追加で取り込む」（枠のボタン）と小さな「前回から写す」。
    //     ★取り込み（設計38）は既存の入力を上書きしない：種目は後ろに足す・メモ／お客様へは後ろに改行して足す（commit）
    //   メモから取り込むは Worker が新しい鍵を受け付けるとき（karteSchema 33）だけ。送信中・結果待ちの間はここまで来ない（上で return）
    var airT = String((window.state && state.trainerId) || ''), airX = lsRead(airKey(airT, cur.customerId));
    var airHas = airX.st === 'ok' && rvRestore(airX.v, { tid: airT, cid: cur.customerId, scope: aiScope(), now: Date.now() }).ok;   // 設計51：振り分けの途中があれば気づけるように
    var hasPast = (sessions || []).length > 0;
    var startBox = el('div', { class: 'k-start' });
    c.appendChild(startBox);
    //   休憩タイマーの切り替え（端末に覚える・2026-11-06 オーナー）。なし＝✓で数えない・帯と秒数・終了音の行を出さない
    var restTg = el('button', { type: 'button', class: 'k-rtg', 'data-nodirty': '1', onclick: function () {
      setRestOn(!restOn()); drawRestTg(); draw();   // ★なしにした瞬間に動いているタイマーは止める（setRestOn の中）
    } });
    //   設計55：終了音は端末で1つ＝休憩タイマーの隣に1つだけ（種目ごとに出していた）。タイマーなしなら出さない
    var sndTg = el('button', { type: 'button', class: 'k-rtg k-sndtg', 'data-nodirty': '1', onclick: function () {
      var on = !restSound(); try { localStorage.setItem('karte_rest_sound', on ? 'on' : 'off'); } catch (e) {}
      if (on) audioUnlock();   // ★この操作の中で用意する（後からでは iPhone は鳴らせない）
      drawRestTg();
    } });
    function drawRestTg() {
      var on = restOn(); restTg.setAttribute('aria-pressed', on ? 'true' : 'false'); restTg.textContent = on ? '休憩タイマー：あり' : '休憩タイマー：なし';
      var so = restSound(); sndTg.setAttribute('aria-pressed', so ? 'true' : 'false'); sndTg.textContent = so ? '終了音：あり' : '終了音：なし';
      if (on && sndTg.parentNode !== restRow && restTg.parentNode === restRow) restRow.insertBefore(sndTg, restTg.nextSibling);
      else if (!on && sndTg.parentNode) sndTg.parentNode.removeChild(sndTg);   // なし＝終了音の切り替えも出さない（文字も残さない）
    }
    //   設計93：端末のキーボードに戻す切り替え（読み上げ・大きな文字の利用者向け・端末に覚える）。直す画面にも出す
    var kpTg = el('button', { type: 'button', class: 'k-rtg k-kptg', 'data-nodirty': '1', onclick: function () {
      setKpMode(kpUse() ? 'device' : 'pad');
      var a = document.activeElement; if (a && a.blur && cur.root && cur.root.contains(a)) a.blur();
      kpClose(); drawKpTg(); draw();
    } });
    function drawKpTg() { var dv = !kpUse(); kpTg.setAttribute('aria-pressed', dv ? 'true' : 'false'); kpTg.textContent = dv ? '端末のキーボード：使う' : '端末のキーボード：使わない'; }
    drawKpTg();
    //   設計97：震えの あり／なし（端末に覚える・既定あり）。直す画面にも出す
    var hapTg = el('button', { type: 'button', class: 'k-rtg k-haptg', 'data-nodirty': '1', onclick: function () { setHaptic(!hapticOn()); drawHapTg(); } });
    function drawHapTg() { var on = hapticOn(); hapTg.setAttribute('aria-pressed', on ? 'true' : 'false'); hapTg.textContent = on ? '震え：あり' : '震え：なし'; }
    drawHapTg();
    var restRow = el('div', { class: 'k-setrowtg', style: 'display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin:0 0 8px;' }, [(!EDIT && REST_UI) ? restTg : null, kpTg, hapTg]);
    drawRestTg();
    if (!(!EDIT && REST_UI)) { if (sndTg.parentNode) sndTg.parentNode.removeChild(sndTg); }   // 直す画面・REST_UI が偽は休憩の切り替えを出さない（I88・2026-11-25）
    //   設計94：3つの切り替え（休憩タイマー・終了音・端末のキーボード）は［⚙ 設定］1つに畳む。既定は畳む・開閉はメモリ（trSetOpen）＝描き直し・開き直しでも保つ
    //     置き場所は「途中を戻しました」の1行の右（空でも右端）。直す画面は今どおり端末のキーボードだけ
    var gearBtn = el('button', { type: 'button', class: 'k-setgear', 'data-nodirty': '1', 'aria-expanded': 'false',
      style: 'flex:none;min-height:44px;margin:-12px 0 0 auto;padding:0 8px;border:0;background:none;color:var(--k-sub);font-size:12px;font-family:inherit;',   // 設計95：枠なしの小さな文字・押せる高さ44px は上へ12px はみ出す（上は日付の帯の下の余白12px か .k-body の余白）
      text: '⚙ 設定', onclick: function () { trSetOpen = !trSetOpen; drawGear(); } });
    function drawGear() { gearBtn.setAttribute('aria-expanded', trSetOpen ? 'true' : 'false'); restRow.style.display = trSetOpen ? 'flex' : 'none'; }
    drawGear();
    var noteRow = el('div', { class: 'k-noterow', style: 'display:flex;align-items:center;gap:8px;margin:0 0 6px;min-height:32px;' });
    if (note.parentNode === c) { c.insertBefore(noteRow, note); note.style.margin = '0'; note.style.flex = '1'; note.style.minWidth = '0'; note.style.fontSize = '12px'; noteRow.appendChild(note); }
    else c.appendChild(noteRow);
    noteRow.appendChild(gearBtn);
    c.appendChild(restRow);
    //   設計95（2026-12-09 オーナー）：並びは 日付の帯 → 途中を戻した・⚙ →（開いたとき）3つの切り替え → … → 合計の帯 → 始め方／種目のカード
    c.insertBefore(dateWarn, c.firstChild); c.insertBefore(noteRow, dateWarn.nextSibling); c.insertBefore(restRow, noteRow.nextSibling);
    c.appendChild(sumBar); c.appendChild(startBox);
    if (HV) {   // 設計97：日付の帯 → 合計（2列）→ 途中を戻した1行 → 種目…（⚙ は下の［⚙ 設定｜入力を破棄］へ・切り替えの行もその下）
      c.insertBefore(sumBar, noteRow);
      if (gearBtn.parentNode) gearBtn.parentNode.removeChild(gearBtn);
      gearBtn.style.cssText = ''; noteRow.style.minHeight = '0';
    }
    var restBar = el('div', { class: 'k-restbar', style: 'display:none;', role: 'status' });   // ★見た目は CSS の .k-restbar（inline に display を2つ書くと後の flex が勝ち、空の帯が出ていた）
    rest.box = restBar;
    //   設計93：帯の置き場所は画面の下の箱（キーパッドの上）。キーパッドを閉じても残る。直す画面は数えない（rOn）
    (function () { var dk = kpDock(); if (!dk) return; var slot = dk.querySelector('.k-kprest'); slot.innerHTML = ''; if (!EDIT) slot.appendChild(restBar); })();
    //   ★休憩中に上の「記録の入力」をもう一度押すと、この欄ごと作り直される。この時点の欄はまだ画面に無い（返してから置かれる）ので、
    //     ここで数えると「外れた帯」と見なして止まる。画面に置かれた後に、残り時間があれば新しい帯で続ける（関門②）
    setTimeout(function () {
      if (rest.box !== restBar || !restBar.isConnected) return;
      if (rest.endAt && !rest.buzzed && !rest.iv) rest.iv = setInterval(restTick, 500);
      restTick();
    }, 0);
    var list = el('div'); c.appendChild(list);
    var pageBox = el('div', { class: 'k-expage' }); c.appendChild(pageBox);   // 設計81：種目のページ（ページの間は c.k-pgmode で c のほかの子を隠す）
    var drawnPg = false, listScroll = 0;   // 設計81：いま描いてあるのがページか・一覧のスクロール位置
    function view() { return (!HV && D.openEi >= 0) ? pageBox : list; }   // 設計81：いま見えている方
    //   ---- 設計79：種目の行・セットの行を左へ滑らせて消す（半分を越えて離すと消える・途中で離すと戻る・直後に画面の下へ5秒［元に戻す］）
    //     ★判定できない動きは何もしない（§0）：横 SW_START_PX 超かつ横が縦の SW_RATIO 倍超で初めて「滑らせた」。それまでに縦・右へ動いた・画面が動いた＝やめる（スクロールのまま）
    //     ★始めない：キーパッドが出ている間（kb.on）・画面の左右の端 SW_EDGE_PX・長押しで浮いている間（gripDrag）・送信中／結果待ち／直す画面の凍結
    //     ★開いた枠の中で、入力欄（セットの行の外）・メモの欄・登録の欄・選ぶ欄から始めた指は種目を消さない（メモの入力中に種目ごと消さない）
    //     ★touchmove を止める受け口は一覧を作った時から非 passive で置く（触れた後に足すと止められない＝D6 関門② と同じ）。止めるのは滑らせている間だけ
    function swWrap(fg, cls) {
      fg.classList.add('k-swfg');
      return el('div', { class: 'k-sw' + (cls ? ' ' + cls : '') }, [el('div', { class: 'k-swdel', 'aria-hidden': 'true', text: '削除' }), fg]);
    }
    function swFg(w) { for (var i = 0; i < w.children.length; i++) if (w.children[i].classList.contains('k-swfg')) return w.children[i]; return null; }
    var swp = null;   // いま扱っている指（同時に1つ）
    function swSkipEx(t, wrap) {
      for (var n = t; n && n !== wrap; n = n.parentNode) {
        if (n.nodeType !== 1) continue;
        var tg = n.tagName, cl = n.classList;
        if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT' || tg === 'LABEL' || n.isContentEditable) return true;
        if (cl && (cl.contains('k-fuda') || cl.contains('k-fzx') || cl.contains('k-fzs') || cl.contains('k-fbin') || cl.contains('k-nmedit'))) return true;   // 設計104・105（名前の書き換えの欄と候補）：札と置き場から始めた指は種目を消さない
        if (cl && (cl.contains('k-addrow') || cl.contains('k-addset') || cl.contains('k-hvchips') || cl.contains('k-hvchip') || cl.contains('k-hvmore') || cl.contains('k-exrest'))) return true;   // 設計97 関門①重3：＋セット追加・チップ・⋮ の上から始めた指は種目を消さない
        if (cl && (cl.contains('k-setnote') || cl.contains('k-regcard') || cl.contains('k-pills') || cl.contains('k-gripud') || cl.contains('k-restbar') || cl.contains('k-swbtn') || cl.contains('k-exnotebtn'))) return true;   // 関門②：⇄・種目のメモの ✎ の上から始めた指は種目を消さない（セットの行は見本どおりどこからでも）
      }
      return false;
    }
    function swInField(t, wrap) {   // 設計101：入力欄（とその札）の上から始めた指
      for (var n = t; n && n !== wrap; n = n.parentNode) {
        if (n.nodeType !== 1) continue;
        var tg = n.tagName;
        if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT' || tg === 'LABEL' || n.isContentEditable) return true;
      }
      return false;
    }
    function swOff() {
      document.removeEventListener('pointermove', swMove); document.removeEventListener('pointerup', swUp); document.removeEventListener('pointercancel', swCancel);
    }
    function swReset(p) {
      if (!p || !p.fg) return;
      p.fg.style.transition = 'transform .18s ease'; p.fg.style.transform = 'translateX(0)';
      var w0 = p.wrap, f0 = p.fg;
      setTimeout(function () { w0.classList.remove('k-swiping', 'k-swarmed'); f0.style.transform = ''; f0.style.transition = ''; }, 190);
    }
    function swMove(e) {
      var p = swp; if (!p || (e.pointerId != null && p.id != null && e.pointerId !== p.id)) return;
      var dx = (e.clientX || 0) - p.x0, dy = (e.clientY || 0) - p.y0;
      if (p.mode === 'wait') {
        if (gripDrag) { swp = null; swOff(); return; }   // 長押しで浮いた＝並べ替えに任せる
        if (cur.root && Math.abs(cur.root.scrollTop - p.s0) > 2) { swp = null; swOff(); return; }   // 画面が動いた＝スクロール
        if (dx < -SW_START_PX && Math.abs(dx) > Math.abs(dy) * SW_RATIO) {
          p.mode = 'swipe';
          lpCancel();   // 長押しの待ちを捨てる（8px で lpBind も捨てている・二重の守り）
          if (!kp.open) { try { var a = document.activeElement; if (a && a.blur && cur.root && cur.root.contains(a)) a.blur(); } catch (x) {} }   // 設計101：キーパッドの間は外さない（外すと確定の描き直しで滑らせている行が消え、キーパッドも閉じる）
          p.w = (p.wrap.getBoundingClientRect().width) || 300;
          p.wrap.classList.add('k-swiping');
          p.fg.style.transition = 'none';
        } else if (Math.abs(dy) > LP_SLOP_PX || dx > LP_SLOP_PX) { swp = null; swOff(); return; }   // 縦・右＝何もしない
        else return;
      }
      var x = Math.min(0, dx);
      p.fg.style.transform = 'translateX(' + x + 'px)';
      p.armed = -x > p.w * SW_DONE;
      p.wrap.classList.toggle('k-swarmed', p.armed);
    }
    function swUp(e) {
      var p = swp; if (!p || (e && e.pointerId != null && p.id != null && e.pointerId !== p.id)) return;
      swp = null; swOff();
      if (p.mode !== 'swipe') return;
      lpSwallowClick(p.box || list);   // 離した直後の click（ページを開く・✎）を1回だけ捨てる
      if (!p.armed || sending || D.pending || edFrozen) { swReset(p); return; }
      p.fg.style.transition = 'transform .17s ease'; p.fg.style.transform = 'translateX(-110%)';
      setTimeout(function () {
        //   ★始めた時の種目／セット（同じオブジェクト）がまだ同じ位置にあるときだけ消す（その間に描き直し・並べ替えがあったら何もしない）
        var ei = D.items.indexOf(p.item);
        if (!c.isConnected || ei < 0 || ei !== p.ei) { draw(); return; }
        if (p.kind === 'set') { if (p.item.sets[p.si] !== p.set) { draw(); return; } rmSet(ei, p.si); }
        else rmEx(ei);
      }, 170);
    }
    function swCancel(e) { var p = swp; if (!p || (e && e.pointerId != null && p.id != null && e.pointerId !== p.id)) return; swp = null; swOff(); if (p.mode === 'swipe') swReset(p); }
    function swTm(e) { if (swp && swp.mode === 'swipe') { try { e.preventDefault(); } catch (x) {} } }
    function swDown(e) {
      if (swp || (e.button != null && e.button > 0) || kb.on || gripDrag || sending || D.pending || edFrozen) return;   // 設計101：端末のキーボードの間は今どおり何もしない
      var box = e.currentTarget, t = e.target, setW = t && t.closest ? t.closest('.k-setsw') : null, exW = t && t.closest ? t.closest('.k-sw[data-ei]') : null;
      if (!exW || !box.contains(exW)) return;
      //   設計101（2026-12-12 オーナー）：自前のキーパッドの間は、セットの行だけ・入力欄の外から始めた指だけ受ける（種目ごと消さない・欄を押す＝その欄へ移る）
      if (kp.open && (!setW || swInField(t, setW))) return;   // 設計81：一覧（カード）とページ（セット）の両方で受ける。ページのセットの包みは自分で data-ei を持つ
      var vw = window.innerWidth || 0, x0 = e.clientX || 0;
      if (x0 < SW_EDGE_PX || (vw && x0 > vw - SW_EDGE_PX)) return;   // 端は端末の戻る・進む（ページは一覧へ戻る）に任せる
      if (!setW && swSkipEx(t, exW)) return;
      var ei = Number(exW.getAttribute('data-ei')), item = D.items[ei];
      if (!item) return;
      var wrap = setW || exW, si = setW ? Number(setW.getAttribute('data-si')) : -1;
      if (setW && !item.sets[si]) return;
      swp = { id: e.pointerId, x0: x0, y0: e.clientY || 0, s0: cur.root ? cur.root.scrollTop : 0, mode: 'wait', wrap: wrap, fg: swFg(wrap), box: box,
        kind: setW ? 'set' : 'ex', ei: ei, si: si, item: item, set: setW ? item.sets[si] : null, armed: false };
      document.addEventListener('pointermove', swMove); document.addEventListener('pointerup', swUp); document.addEventListener('pointercancel', swCancel);
    }
    [list, pageBox].forEach(function (b) { b.addEventListener('touchmove', swTm, { passive: false }); b.addEventListener('pointerdown', swDown); });
    [list, pageBox].forEach(function (b) { b.addEventListener('touchmove', fudaTm, { passive: false }); });   // 設計104：札を持ち上げている間だけ止める

    //   ---- 設計81：一覧 ⇄ 種目のページ（履歴・前後・端のスワイプ・動き）
    //     ★同じフォームの中の移動は navPush を使わない（navPush は直す画面の購読を外す＝凍る）。開く＝pushState・前後＝replaceState・戻る＝history.back
    //     ★戻るは onPopState → cur.trPage.pop（確認と open() の作り直しを通さない）。先に一覧を描いてよい（pop は同じ結果＝冪等）
    var subName = EDIT ? 'tredit' : 'trform', pgBusy = 0, edge = null, hintSetDone = false;
    function pgAlive() { return formC.isConnected && list.isConnected && !edFrozen; }
    function pgOwn(st) { return !!st && st.cid === cid && st.tab === 'training' && st.sub === subName && (!EDIT || String(st.sid) === String(EX.session_id)); }
    function pgState() { var st = navState(); return pgOwn(st) ? st : null; }
    function pgItem() { return (!HV && D.openEi >= 0) ? (D.items[D.openEi] || null) : null; }   // 設計97：1枚の形はページを持たない
    //   ページの種目（同じオブジェクト）を付け替える。消えていたら一覧へ（履歴のページを1つ戻す）。描くのは呼んだ側
    function pgFix(it) {
      if (HV) { D.openEi = -1; return; }   // 設計97 関門①重4：1枚の形は履歴を戻さない
      if (!it) { if (D.openEi >= D.items.length) D.openEi = -1; return; }
      var k = D.items.indexOf(it);
      if (k >= 0) { D.openEi = k; return; }
      D.openEi = -1; hintStop(); closeSheet(); pgBack();
    }
    function pgBack() { var st = pgState(); if (st && st.ex != null) { pgBusy = Date.now(); try { history.back(); } catch (e) { pgBusy = 0; } } }
    function pgPush(ei) {
      var st = pgState(); if (!st) return;   // 履歴が無い（mode none 等）＝積まない（戻るは直接一覧を描く）
      try {
        if (st.ex != null) { var rs = Object.assign({}, st, { ex: ei }); delete rs.scroll; history.replaceState(rs, ''); return; }
        history.replaceState(Object.assign({}, st, { scroll: cur.root ? cur.root.scrollTop : 0 }), '');
        var ns = Object.assign({}, st, { ex: ei, i: st.i + 1 }); delete ns.scroll;
        history.pushState(ns, ''); nav.i = ns.i;
      } catch (e) {}
    }
    function pgReplace(ei) { var st = pgState(); if (!st || st.ex == null) return; try { var rs = Object.assign({}, st, { ex: ei }); delete rs.scroll; history.replaceState(rs, ''); } catch (e) {} }
    function reducedMotion() { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } }
    function pgSlide(node, from) {   // from：始めの位置（%）。動きを減らす設定では動かさない
      if (reducedMotion() || !node) return;
      node.style.transition = 'none'; node.style.transform = 'translateX(' + from + '%)';
      void node.offsetWidth;
      node.style.transition = 'transform ' + PG_NAV_MS + 'ms ' + PG_NAV_EASE; node.style.transform = '';
      setTimeout(function () { if (!node.style.transform) node.style.transition = ''; }, PG_NAV_MS + 30);
    }
    //   how：'tap'（カード）・'add'（足した）・'prev'／'next'（前後）・'nav'（履歴の進む・戻る）
    function showPage(ei, how) {
      if (HV || !pgAlive() || !D.items[ei]) return;   // 設計97：1枚の形はページを開かない
      if (how === 'tap' && pgBusy && Date.now() - pgBusy < 700) return;   // 一覧へ戻している途中（history.back の応答待ち）にカードを押しても積まない
      closeSheet(); hintStop();
      D.openEi = ei; save();
      if (how === 'tap' || how === 'add') pgPush(ei); else if (how === 'prev' || how === 'next') pgReplace(ei);
      draw();
      if (cur.root) cur.root.scrollTop = 0;   // 関門② 中：ページ→ページ（‹ ›・進む）でも新しい種目は先頭から（draw は一覧⇄ページの切り替えのときだけ当てる）
      pgSlide(pageBox, how === 'prev' ? -100 : 100);
      if (how === 'tap' && !hintSetDone) { hintSetDone = true; hintArm('set'); }   // セットのちょい見せは、このフォームで初めてカードから開いたときだけ
    }
    function showList() {
      if (!pgAlive()) return;
      closeSheet(); hintStop(); edgeReset();
      D.openEi = -1; save(); draw();
      pgSlide(formC, -PG_BACK_PEEK);
    }
    function goList() {
      if (D.openEi < 0 || !pgAlive()) return;
      var st = pgState();
      showList();
      if (st && st.ex != null) { pgBusy = Date.now(); try { history.back(); } catch (e) { pgBusy = 0; } }
    }
    function goSibling(dir) { var k = D.openEi + dir; if (D.openEi >= 0 && D.items[k]) showPage(k, dir < 0 ? 'prev' : 'next'); }
    var pgApi = {
      pop: function (st) {
        if (!pgAlive()) { if (cur.trPage === pgApi) cur.trPage = null; return false; }
        if (!pgOwn(st)) return false;
        pgBusy = 0;
        if (HV) { if (st.ex != null) { try { var hs = Object.assign({}, st); delete hs.ex; history.replaceState(hs, ''); } catch (e) {} } D.openEi = -1; return true; }   // 設計97：1枚の形（ページは無い）
        var ex = st.ex;
        if (ex == null) { if (D.openEi >= 0) showList(); return true; }
        if (typeof ex === 'number' && D.items[ex]) { if (D.openEi !== ex) showPage(ex, 'nav'); return true; }
        try { var ns = Object.assign({}, st); delete ns.ex; history.replaceState(ns, ''); } catch (e) {}   // 種目が無くなった＝一覧
        if (D.openEi >= 0) showList();
        return true;
      },
      on: function () { return pgAlive() && D.openEi >= 0; }
    };
    //   左の端から右へ＝一覧へ（スマホ＝画面の左端・iPad＝右の列の左端から SW_EDGE_PX 以内）。幅の PG_EDGE_BACK を越えて離すと戻る
    function edgeOffDoc() { document.removeEventListener('pointermove', edgeMove); document.removeEventListener('pointerup', edgeUp); document.removeEventListener('pointercancel', edgeCancel); }
    function edgeReset() { if (edge) { edge = null; edgeOffDoc(); } if (pageBox) { pageBox.style.transition = ''; pageBox.style.transform = ''; } }   // ★送り直し待ちの画面（pageBox を作る前に返す）からも呼ばれる
    function edgeDown(e) {
      if (!pgAlive()) { edgeUnbind(); return; }
      if (HV || D.openEi < 0 || edge || swp || gripDrag || kbUp() || sending || D.pending || sheet || (e.button != null && e.button > 0)) return;
      var x0 = e.clientX || 0, left = wideOn() ? formC.getBoundingClientRect().left : (cur.root ? cur.root.getBoundingClientRect().left : 0);
      if (x0 - left < 0 || x0 - left >= SW_EDGE_PX) return;
      edge = { id: e.pointerId, x0: x0, y0: e.clientY || 0, w: pageBox.getBoundingClientRect().width || window.innerWidth || 375, dx: 0, on: false, ei: D.openEi };
      document.addEventListener('pointermove', edgeMove); document.addEventListener('pointerup', edgeUp); document.addEventListener('pointercancel', edgeCancel);
    }
    function edgeMove(e) {
      var g = edge; if (!g || (e.pointerId != null && g.id != null && e.pointerId !== g.id)) return;
      var dx = Math.max(0, (e.clientX || 0) - g.x0), dy = (e.clientY || 0) - g.y0;
      if (!g.on) {
        if (dx > 10 && dx > Math.abs(dy)) { g.on = true; hintStop(); pageBox.style.transition = 'none'; }
        else if (Math.abs(dy) > 10) { edge = null; edgeOffDoc(); return; }
        else return;
      }
      g.dx = dx; pageBox.style.transform = 'translateX(' + dx + 'px)';
    }
    function edgeEnd(e, cancel) {
      var g = edge; if (!g || (e && e.pointerId != null && g.id != null && e.pointerId !== g.id)) return;
      edge = null; edgeOffDoc();
      if (!g.on) return;
      lpSwallowClick(formC);
      if (!cancel && g.dx > g.w * PG_EDGE_BACK && D.openEi === g.ei && pgAlive()) { pageBox.style.transition = ''; pageBox.style.transform = ''; goList(); return; }
      pageBox.style.transition = 'transform ' + PG_NAV_MS + 'ms ' + PG_NAV_EASE; pageBox.style.transform = '';   // 手前で離した＝戻す
      setTimeout(function () { if (!pageBox.style.transform) pageBox.style.transition = ''; }, PG_NAV_MS + 30);
    }
    function edgeUp(e) { edgeEnd(e, false); }
    function edgeCancel(e) { edgeEnd(e, true); }
    function edgeTm(e) { if (edge && edge.on) { try { e.preventDefault(); } catch (x) {} } }
    var edgeRoot = null;
    function edgeUnbind() { if (edgeRoot) { edgeRoot.removeEventListener('pointerdown', edgeDown); edgeRoot.removeEventListener('touchmove', edgeTm, { passive: false }); } if (cur.trEdgeOff === edgeUnbind) cur.trEdgeOff = null; edgeRoot = null; edgeReset(); }
    function edgeBind() {
      if (cur.trEdgeOff) cur.trEdgeOff();   // 前のフォームの受け口を外す（入れ物の cur.root は作り直さない）
      if (!cur.root) return;
      edgeRoot = cur.root; edgeRoot.addEventListener('pointerdown', edgeDown); edgeRoot.addEventListener('touchmove', edgeTm, { passive: false });   // ★非 passive は触れる前から置く
      cur.trEdgeOff = edgeUnbind;
    }
    function pgOff() { hintStop(); edgeUnbind(); formC.classList.remove('k-pgmode'); if (cur.trPage === pgApi) cur.trPage = null; }
    //   ---- 設計81：ちょい見せ（一覧の1つ目のカード／カードから開いたページの1セット目を、幅の 1/3 だけ左へ動かして戻す）
    //     ★出さない：3回済み・localStorage が読めない（3回済み扱い）・動きを減らす・1秒以内に操作・キーパッド・送信中・結果待ち・凍結・シート・長押しや滑らせている途中
    var hintCur = null;
    function hintCount(k) { try { var n = parseInt(window.localStorage.getItem(k) || '0', 10); return isFinite(n) && n > 0 ? n : 0; } catch (e) { return HINT_MAX; } }
    function hintBump(k) { try { window.localStorage.setItem(k, String(hintCount(k) + 1)); return true; } catch (e) { return false; } }
    var HINT_ACTS = ['pointerdown', 'touchstart', 'wheel', 'keydown'];
    function hintArm(kind) {
      hintStop();
      var key = HINT_KEYS[kind], root = cur.root;
      if (!root || hintCount(key) >= HINT_MAX || reducedMotion()) return;
      var h = { kind: kind, key: key, root: root, t: 0, ts: 0, a: [], scroll: false };
      h.act = function () { if (hintCur === h) hintStop(); };
      HINT_ACTS.forEach(function (t) { root.addEventListener(t, h.act, { capture: true, passive: true }); });
      //   スクロールは少し後から数える（画面を開いた直後のスクロール位置の当て直しを操作と見なさない）
      h.ts = setTimeout(function () { h.ts = 0; if (hintCur === h) { root.addEventListener('scroll', h.act, { capture: true, passive: true }); h.scroll = true; } }, Math.min(100, HINT_DELAY_MS / 2));
      h.t = setTimeout(function () { h.t = 0; hintRun(h); }, HINT_DELAY_MS);
      hintCur = h;
    }
    function hintRun(h) {
      if (hintCur !== h) return;
      var wrap = null;
      if (h.kind === 'row' && D.openEi < 0) wrap = list.querySelector('.k-sw[data-ei]');
      if (h.kind === 'set' && !HV && D.openEi >= 0) wrap = pageBox.querySelector('.k-setsw');
      if (h.kind === 'set' && HV) wrap = list.querySelector('.k-setsw');   // 設計97：1枚の形は一覧の1つ目のセットの行
      var fg = wrap ? swFg(wrap) : null;
      if (!fg || !formC.isConnected || !wrap.isConnected || kbUp() || sending || D.pending || edFrozen || sheet || swp || gripDrag || lpArm || edge || reducedMotion() || hintCount(h.key) >= HINT_MAX || !hintBump(h.key)) { hintStop(); return; }
      var dist = Math.round((wrap.getBoundingClientRect().width || 300) * HINT_DIST);
      h.wrap = wrap; h.fg = fg;
      wrap.classList.add('k-swiping', 'k-hinting');
      fg.style.transition = 'transform ' + HINT_SP[0] + 'ms cubic-bezier(.2,.8,.2,1)';
      void fg.offsetWidth;
      fg.style.transform = 'translateX(' + (-dist) + 'px)';
      h.t = setTimeout(function () {
        h.t = setTimeout(function () {
          fg.style.transition = 'transform ' + HINT_SP[2] + 'ms cubic-bezier(.4,0,.2,1)'; fg.style.transform = 'translateX(0)';
          h.t = setTimeout(function () { if (hintCur === h) hintStop(); }, HINT_SP[2]);
        }, HINT_SP[1]);
      }, HINT_SP[0]);
    }
    function hintStop() {
      var h = hintCur; if (!h) return;
      hintCur = null;
      clearTimeout(h.t); clearTimeout(h.ts);
      HINT_ACTS.forEach(function (t) { h.root.removeEventListener(t, h.act, { capture: true, passive: true }); });
      if (h.scroll) h.root.removeEventListener('scroll', h.act, { capture: true, passive: true });
      if (h.wrap) { h.wrap.classList.remove('k-swiping', 'k-hinting'); h.fg.style.transition = ''; h.fg.style.transform = ''; }
    }
    var remain = el('div');   // セット数の集計（画面には出さない＝モック K3。保存の確認で知らせる）

    //   設計62 §4-6（I59）：日付が読んだ回の最も古い日以前なら、その日より前の20回を読み足す（before＝その日を含まない）
    //     ★sessions はこの画面の中だけで足す（一覧の配列は変えない）
    var prevWin = {};
    function ensurePrev() {
      var date = D.sessionDate;
      if (!date || prevWin[date] || !trNeedBefore(date)) return;
      prevWin[date] = 'loading';
      kRead('k_training', { customerId: cid, before: date }).then(function (r) {
        if (!same()) return;
        if (!r || !r.success || !Array.isArray(r.sessions)) { prevWin[date] = 'fail'; if (D.sessionDate === date) draw(); return; }
        var have = {}; sessions.forEach(function (s) { have[s.session_id] = 1; });
        var add = r.sessions.filter(function (s) { return s && !have[s.session_id]; });
        if (add.length) sessions = sessions.concat(add);
        prevWin[date] = 'ok';
        if (D.sessionDate === date) draw();
      }, function () { prevWin[date] = 'fail'; if (same() && D.sessionDate === date) draw(); });
    }
    function refreshTop() {
      var t = cur.root && cur.root.querySelector('.k-entrydate');
      if (!t) return;
      //   ▾＝押すと日付を変えられる。★設計55：押せるのは日付の文字の部分（.k-datehit）だけ＝透明な日付の入力欄はその中に置く
      t.textContent = cname ? cname + ' 様 ／ ' : '';
      var hit = el('span', { class: 'k-datehit', text: mdw(D.sessionDate) + ' ▾' });
      if (hdDate && d.el.className === 'k-dateover') hit.appendChild(d.el);
      t.appendChild(hit);
      //   D10（2026-12-03）：題名を選んだ日に合わせる（今日なら「今日の記録」・それ以外は「12/1 の記録」）。直す画面は「◯/◯(◯) の記録を直す」のまま
      var tt = !EDIT && cur.root && cur.root.querySelector('.k-entrytitle');
      if (tt) tt.textContent = trTitle(D.sessionDate);
      sendBtnDraw();   // 設計111：日付が今日でなければ［お客様に送る］を出さない
    }
    function sendBtnDraw() {
      if (!sumBtn) return;
      sumBtn.setAttribute('aria-pressed', sumOn ? 'true' : 'false');
      sumBtn.textContent = (sumOn ? '✓ ' : '') + 'お客様に送る';
      sumBtn.hidden = D.sessionDate !== today();
    }
    function trimTotal() { var n = 0; D.items.forEach(function (it) { it.sets = it.sets.filter(function () { n++; return n <= TR_TOTAL; }); }); D.items = D.items.filter(function (it) { return it.sets.length; }); }
    d.el.onchange = function () { D.sessionDate = d.get() || today(); save(); refreshTop(); drawDateWarn(); ensurePrev(); draw(); };

    function numInput(val, kind, label, onv) {   // kind：'kg'（重量）／'回'
      var pad = kpUse();   // 設計93：自前のキーパッド＝type=text inputmode=none＋data-kp／端末のキーボード＝今までの type=number
      var i = pad
        ? el('input', { type: 'text', inputmode: 'none', 'data-kp': kind === 'kg' ? 'kg' : '回', placeholder: kind === 'kg' ? '自重は空' : '回', 'aria-label': label, enterkeyhint: 'next', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false' })
        : el('input', { type: 'number', step: kind === 'kg' ? '0.5' : '1', placeholder: kind === 'kg' ? '自重なら空のまま' : '回', 'aria-label': label, enterkeyhint: 'next', autocomplete: 'off' });
      //   キーパッドの「次へ」で、重量→回数→次のセットの重量…と進む（最後はキーパッドを閉じる）
      //   2026-12-08e：探すのは自分のいる箱（種目のページ／一覧）の中・移り先を返す（最後・見つからない＝null で閉じる）
      function next() {
        var box = pageBox.contains(i) ? pageBox : list.contains(i) ? list : view();
        var all = Array.prototype.slice.call(box.querySelectorAll('.k-setrow input')).filter(function (x) { return !x.disabled; });
        var k = all.indexOf(i);
        if (k >= 0 && k < all.length - 1) { var n = all[k + 1]; try { n.focus(); } catch (e) {} return n; }
        i.blur(); return null;
      }
      i._kpNext = next;
      i.onkeydown = function (ev) {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        next();
      };
      if (pad) i.setAttribute('inputmode', 'none'); else i.inputMode = kind === 'kg' ? 'decimal' : 'numeric';
      if (val !== '' && val != null) i.value = val;   // 関門② 中2：下書きの値をそのまま見せる（直すのは打ったときだけ＝画面と下書きを食い違わせない）
      i.oninput = function () {
        if (pad) { var nv = kpNorm(i.value, i.getAttribute('data-kp')); if (nv !== i.value) i.value = nv; }   // 関門① 重1：実キー・貼り付けも同じ規則
        onv(i.value.trim()); save(); sumDraw();
      };
      return i;
    }
    //   ---- 設計55 → 設計79：外す・セットを消す・左へ滑らせて消す・種目の切り替えの直後に、画面の下へ5秒「〇〇を外しました［元に戻す］」（確認のダイアログは増やさない）
    //     ★元に戻せるのは形（種目名とセット数の並び）が変わっていない間だけ：足す・消す・並べ替え・切り替えをしたら案内ごと捨てる＝古い位置に差し戻さない（設計55 の守り）
    //       開く・閉じる・数字やメモの入力では残る（行の中の帯だった頃は描き直しで消え、5秒もたなかった）
    //     ★戻すのは消したもの（同じオブジェクト）だけを同じ位置へ（関門① 重大1：形が同じでも別のものには入れない）。消した後に打った数字は消さない。
    //       休憩の帯の位置も付け替え、消したことで止まった休憩は続きから
    var undo = null, undoEl = null, undoT = 0;
    function shapeOf() { return D.items.map(function (it) { return String(it.exercise) + '#' + it.sets.length; }).join('\u0000'); }
    function restSnap() { return { endAt: rest.endAt, buzzed: rest.buzzed, pos: rest.pos ? { ei: rest.pos.ei, si: rest.pos.si } : null }; }
    function hideUndo() {
      undo = null;
      if (undoT) { clearTimeout(undoT); undoT = 0; }
      if (undoEl && undoEl.parentNode) undoEl.parentNode.removeChild(undoEl);
      undoEl = null;
      if (cur.root) cur.root.classList.remove('k-undoon');
    }
    function placeUndo() {   // 設計96：見える範囲の一番下（キーパッドが出ていればその箱のすぐ上・下に貼り付いた帯が見えていればその上）。紺の見出し・入力欄に重ねない。広い画面は右の列の幅
      if (!undoEl) return;
      var vv = window.visualViewport, ih = window.innerHeight || 0;
      var gap = vv ? Math.max(0, Math.round(ih - (vv.offsetTop + vv.height))) : 0;
      var vb = ih - gap, top = vb, root = cur.root;
      if (kp.open && kp.dock && kp.dock.parentNode === root) { var dr = kp.dock.getBoundingClientRect(); if (dr.height > 0) top = Math.min(top, dr.top); }
      if (root) [].forEach.call(root.querySelectorAll('.k-savebar,.k-accessory'), function (b) {   // 下に貼り付いて見えている帯（保存・端末のキーボードの帯）
        var r = b.getBoundingClientRect(); if (r.height > 0 && r.top < vb && r.bottom >= vb - 2) top = Math.min(top, r.top);
      });
      undoEl.style.top = 'auto';
      undoEl.style.bottom = top < vb ? Math.max(0, Math.round(ih - top) + 4) + 'px' : 'calc(' + (gap + 8) + 'px + env(safe-area-inset-bottom))';
      var form = wideOn() && root ? root.querySelector('.k-trform') : null, r = form ? form.getBoundingClientRect() : null;
      if (r && r.width > 0) { undoEl.style.left = Math.round(r.left) + 'px'; undoEl.style.width = Math.round(r.width) + 'px'; undoEl.style.right = 'auto'; }
      else { undoEl.style.left = ''; undoEl.style.width = ''; undoEl.style.right = ''; }
      //   打っている欄が帯に隠れたら、その分だけ画面を送る（入力欄の上に重ねない）
      var a = kp.open && kp.target ? kp.target : document.activeElement;
      if (root && a && a !== document.body && root.contains(a) && a.getBoundingClientRect) {
        var ar = a.getBoundingClientRect(), ur = undoEl.getBoundingClientRect();
        if (ur.height > 0 && ar.bottom > ur.top - 4 && ar.top < ur.bottom) root.scrollTop += Math.ceil(ar.bottom - ur.top + 8);
      }
    }
    function undoKeep(e) { e.preventDefault(); }   // 設計101：押しても打っている欄のフォーカスを奪わない（キーパッドを閉じない・キーと同じ）
    function showUndo(u) {   // ★描き直しの後に呼ぶ（形は消した後の形で覚える）
      hideUndo();
      if (!cur.root || !c.isConnected) return;
      u.shape = shapeOf(); undo = u;
      undoEl = el('div', { class: 'k-undo', role: 'status', 'aria-live': 'polite', 'data-nodirty': '1' }, [
        el('span', { class: 'k-undotext', text: u.text }),
        el('button', { type: 'button', class: 'k-undogo', style: 'min-height:44px;', text: '元に戻す', onpointerdown: undoKeep, onmousedown: undoKeep, onclick: doUndo })]);
      cur.root.appendChild(undoEl);
      cur.root.classList.add('k-undoon');   // 設計96：出ている間は下に帯の分の余白（最後の欄も帯の上まで送れる）
      placeUndo();
      undoT = setTimeout(hideUndo, UNDO_MS);
    }
    cur.undoPlace = placeUndo;
    //   設計101：消すセット（種目なら全部のセット）の欄を打っている＝キーパッドを閉じる。値は下書きに入っている（元に戻すで戻る）・change は出さない（消えたセットで休憩を数えない）
    //     別のセットの欄を打っている＝消す前に確定（change 1回・関門② 中：欄の change は描いた時の位置を覚えている＝消した後に出すと休憩の位置が1つずれる）。キーパッドと打つ先はそのまま
    function kpDropIf(sets) {
      var t = kp.target, o = t && t._kpObj; if (!t || !t.isConnected) return;
      var hit = !!o && sets.some(function (s) { return s === o || (Array.isArray(s.drops) && s.drops.indexOf(o) >= 0); });
      if (hit) { kp.changed = false; kpEnd(t); return; }
      if (!kp.changed || String(t.value || '') === kp.start) return;
      kp.changed = false; kp.start = String(t.value || '');
      t.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function rmEx(ei, text) {
      if (sending || D.pending || edFrozen || !D.items[ei]) return;
      kpDropIf(D.items[ei].sets);
      var u = { kind: 'ex', ei: ei, item: D.items[ei], rest: restSnap(), text: text || (D.items[ei].exercise + 'を外しました') };
      var pgIt = pgItem();
      restShift(ei); D.items.splice(ei, 1);
      pgFix(pgIt);   // 設計81：ページの種目を消した＝一覧へ（元に戻しても一覧のまま）
      save(); draw(); showUndo(u);
    }
    function rmSet(ei, si) {
      var it = D.items[ei];
      if (sending || D.pending || edFrozen || !it || !it.sets[si]) return;
      var text = it.exercise + 'の' + (si + 1) + 'セット目を消しました';
      if (it.sets.length === 1) { rmEx(ei, text); return; }   // 最後のセット＝種目ごと消える（今までどおり）。戻すときも種目ごと
      kpDropIf([it.sets[si]]);
      var u = { kind: 'set', ei: ei, si: si, it: it, set: it.sets[si], rest: restSnap(), text: text };
      restShift(ei, si); it.sets.splice(si, 1);
      save(); draw(); showUndo(u);
    }
    function doUndo() {
      var u = undo; hideUndo();
      if (!u || sending || D.pending || edFrozen || u.shape !== shapeOf()) { draw(); return; }
      var pgIt = pgItem();   // 設計81：ページは同じ種目（同じオブジェクト）に付いたまま。消えたら一覧へ
      //   設計96：元に戻すは消したときだけ（種目・セット）。足す・切り替えでは出さない
      if (u.kind === 'ex') {
        if (u.ei > D.items.length || D.items.indexOf(u.item) >= 0) { draw(); return; }   // ★同じものが既にある＝二重に入れない
        D.items.splice(u.ei, 0, u.item);
        if (rest.pos && rest.pos.ei >= u.ei) rest.pos.ei++;
      } else {
        var it = D.items[u.ei];
        if (!it || it !== u.it || u.si > it.sets.length || it.sets.indexOf(u.set) >= 0) { draw(); return; }   // ★別の種目に入れない
        it.sets.splice(u.si, 0, u.set);
        if (rest.pos && rest.pos.ei === u.ei && rest.pos.si >= u.si) rest.pos.si++;
      }
      pgFix(pgIt);
      //   消したことで休憩が止まり、その後に新しく数え始めていない＝続きから
      if (!rest.endAt && u.rest.endAt && u.rest.pos && rOn()) { rest.endAt = u.rest.endAt; rest.buzzed = u.rest.buzzed; rest.pos = u.rest.pos; }
      if (!save()) window.alert('この端末に下書きを残せません（保存するまで画面を閉じないでください）。');
      draw();
      if (rest.endAt && !rest.buzzed && !rest.iv) rest.iv = setInterval(restTick, 500);
      if (rest.endAt) restTick();
    }
    //   ---- 設計79：種目を別の種目に切り替える（名前だけ替える・重さ・回数・メモ・印は残す・手の切り替えは srcRenamed を付けない）
    function switchEx(it, name) {
      if (sending || D.pending || edFrozen || D.items.indexOf(it) < 0) return;
      var from = it.exercise;
      name = String(name || '');
      if (!name || name === from) return;
      var u = { kind: 'rename', it: it, from: from, to: name, regPart: it.regPart != null ? it.regPart : null, regReq: it.regReq != null ? it.regReq : null, regPend: it.regPend != null ? it.regPend : null, text: '「' + from + '」→「' + name + '」に切り替えました' };
      it.exercise = name;
      delete it.nn;   // 設計104 改訂1：一覧から選んで替えた＝確かめた
      delete it.regPart; delete it.regReq; delete it.regPend;   // ★古い名前の登録の欄を新しい名前に出さない（設計80：送っている途中の登録の印も）
      if (!save()) { it.exercise = from; if (u.regPart != null) it.regPart = u.regPart; if (u.regReq != null) it.regReq = u.regReq; if (u.regPend != null) it.regPend = u.regPend; window.alert('この端末に下書きを残せないため、切り替えられませんでした。'); draw(); return; }
      draw();   // 設計96：切り替えは何も失わない＝元に戻すを出さない
    }
    var sheet = null;
    function closeSheet() {
      if (sheet && sheet.parentNode) sheet.parentNode.removeChild(sheet);
      sheet = null; cur.sheetPlace = null;
      if (cur.root) cur.root.classList.remove('k-sheeton');   // 設計80
      if (typeof addExBtn !== 'undefined' && addExBtn) addExBtn.setAttribute('aria-expanded', 'false');
    }
    function placeSheet() {   // 見える範囲（キーパッドの上）に合わせる
      if (!sheet) return;
      var vv = window.visualViewport;
      sheet.style.top = (vv ? vv.offsetTop : 0) + 'px';
      sheet.style.height = (vv ? vv.height : window.innerHeight) + 'px';
    }
    function openSwitch(it) {
      if (sending || D.pending || edFrozen || D.items.indexOf(it) < 0 || !cur.root) return;
      closeSheet(); hideUndo();
      var others = D.items.filter(function (x) { return x !== it; }).map(function (x) { return x.exercise; });
      var pk = exercisePicker(sessions, function (names) { var n = names && names[0]; closeSheet(); if (n) switchEx(it, n); }, cid, null,
        function () { return trTag(); },   // ★関門① 重大3：ログインの取り直しの退避に ex を載せない（戻ったときに「足す」へ化けない）
        { single: true, current: it.exercise, inSession: function (x) { return others.indexOf(x) >= 0; } });
      var box = el('div', { class: 'k-sheetbox', role: 'dialog', 'aria-label': '種目を切り替える' }, [
        el('div', { style: 'display:flex;align-items:center;gap:8px;' }, [
          el('div', { style: 'flex:1;min-width:0;font-weight:700;font-size:15px;', text: '種目を切り替える' }),
          el('button', { type: 'button', class: 'k-sheetx', 'aria-label': '閉じる', 'data-nodirty': '1', text: '×', onclick: closeSheet })]),
        el('div', { class: 'k-sub', style: 'margin:0 0 6px;', text: '今：' + it.exercise }),
        pk]);
      sheet = el('div', { class: 'k-sheet', 'data-nodirty': '1' }, [box]);
      sheet.addEventListener('click', function (e) { if (e.target === sheet) closeSheet(); });
      cur.root.appendChild(sheet);
      cur.sheetPlace = placeSheet; placeSheet();
      var q = pk.querySelector('input[aria-label="種目を探す"]'); if (q) setTimeout(function () { try { q.focus(); } catch (e) {} }, 50);
    }
    var kpDrawing = false;
    function draw() {
      //   設計93 関門② 中1：入力中の欄が作り直される＝離れたのと同じに確定（change を1回）し、描いた後に同じ欄へ戻す（ブラウザが focusout を出さない端末でも漏らさない）
      //   ★戻す先は同じセット（同じオブジェクト）の同じ欄だけ（関門② 2周目 重：aria-label は別の種目・消した後の別のセットにも当たる）。送信中・凍結は確定しない
      var kpObj = null, kpF = '';
      if (!kpDrawing && !sending && !edFrozen && kp.target && kp.target.isConnected && formC.contains(kp.target)) { kpObj = kp.target._kpObj || null; kpF = kp.target._kpF || ''; kpDrawing = true; try { kpLeave(kp.target, null); } finally { kpDrawing = false; } }
      drawBody();
      if (kpObj && cur.root) {
        var a0 = document.activeElement;
        if (!(a0 && a0.isConnected && a0.hasAttribute && a0.hasAttribute('data-kp'))) {
          var n0 = Array.prototype.filter.call(formC.querySelectorAll('input[data-kp]'), function (x) { return x._kpObj === kpObj && x._kpF === kpF; })[0];
          if (n0) { try { n0.focus(); } catch (e) {} if (kp.target !== n0) { kpFor(n0); if (document.activeElement !== n0 && kp.target === n0) { n0.classList.add('k-kpcur'); cur.root.classList.add('k-kpv'); } } } else kpClose();
        }
      }
    }
    //   ---- 設計104（2026-12-13 オーナー決定・見本3）：札（読み取り・AI の文）。長押しで持ち上げて置き場へ・軽くタップで書き換え
    //     ★札は今日の記録の画面だけ（直す画面には取り込みが無い）。注意すること・捨てるはメモリだけ（FM）
    //     ★指の順番（設計104 §8）：札は button＝画面全体の戻る進む・並べ替えは始めない／札と置き場は左へ滑らせて消すを始めない（swSkipEx）
    var FM = (EDIT || !MEMO_FUDA) ? { health: [], drop: [] } : fudaMemOf(draftKey);
    if (!restored) { FM.health = []; FM.drop = []; }   // 関門② 軽3：下書きが無い（期限切れ・保存・破棄の後）なら前のメモリの札も捨てる
    var fd = null, fEdit = null, fudaLastDrag = 0;
    function binArr(k) {
      if (k === 'health' || k === 'drop') return FM[k];
      if (!D.bins || typeof D.bins !== 'object') D.bins = {};
      if (!Array.isArray(D.bins[k])) D.bins[k] = [];
      return D.bins[k];
    }
    function fudaAny() {
      if (EDIT || !MEMO_FUDA) return false;
      if (FM.health.length || FM.drop.length) return true;
      if (D.bins && ['memo', 'member', 'todo'].some(function (k) { return Array.isArray(D.bins[k]) && D.bins[k].length; })) return true;
      return D.items.some(function (it) { return (it.fr && it.fr.length) || (it.sets || []).some(function (s) { return s.fr && s.fr.length; }); });
    }
    function fudaOn() { return fudaAny(); }
    function fudaLim(z) { return z.k === 'b' ? (z.bin === 'member' ? MEMBER_MAX.message : z.bin === 'todo' ? MEMBER_MAX.todoLen : 0) : 200; }
    //   その札をその置き場に置けるか（I106 ③・お客様の箱は今のカードと同じ決まり・セットと種目は「・」でつないで200字まで）
    function fudaAllowed(c, z, text) {
      if (!z) return false;
      var t = String(text == null ? c.t : text).trim();
      if (MEMO_HEALTH.test(t)) return z.k === 'b' && (z.bin === 'health' || z.bin === 'drop');
      if (z.k === 'b') {
        if (z.bin === 'member' || z.bin === 'todo') return !memoQuiet(t) && t.length <= fudaLim(z);
        return true;
      }
      var o = z.k === 'x' ? z.it : z.s;
      if (D.items.indexOf(z.it) < 0 || (z.k === 's' && z.it.sets.indexOf(z.s) < 0)) return false;
      var rest = (o.fr ? o.fr.filter(function (x) { return x !== c; }).map(function (x) { return x.t; }) : (String(o.note || '').trim() ? [String(o.note).trim()] : []));
      return rest.concat([t]).join('・').length <= 200;
    }
    function fudaArrOf(z) {
      if (z.k === 'b') return binArr(z.bin);
      var o = z.k === 'x' ? z.it : z.s;
      if (!o.fr) { var n = String(o.note || '').trim(); o.fr = n ? [o.nq ? { t: n, nq: 1 } : { t: n }] : []; delete o.memoOpen; }
      return o.fr;
    }
    function fudaZone(z, cls, tag, arr) {
      var box = el('div', { class: 'k-fz ' + cls + (arr && arr.length ? ' k-fzhas' : '') });
      box._fz = z;
      if (tag) box.appendChild(el('div', { class: 'k-fztag', text: tag }));
      (arr || []).forEach(function (c) { box.appendChild(fudaChip(c, z, arr)); });
      return box;
    }
    function fudaBinsEl() {
      var box = el('div', { class: 'k-fbins' });
      FUDA_BINS.forEach(function (b) {
        var arr = binArr(b[0]), z = { k: 'b', bin: b[0] };
        var zb = fudaZone(z, 'k-fbin k-fbin-' + b[0] + (b[2] ? ' k-fcust' : ''), '', arr);
        zb.setAttribute('data-bin', b[0]);
        zb.insertBefore(el('div', { class: 'k-fztag' }, [document.createTextNode(b[1]), b[2] ? el('span', { class: 'k-fzcust', text: '　お客様に見えます' }) : null]), zb.firstChild);
        box.appendChild(zb);
      });
      return box;
    }
    //   橙の点：お客様に出うる札だけ（セット・種目＝お客様に見えますの間・お客様へ・次回までに＝いつも）
    function fudaDot(c, z) { return !!c.nq && (z.k === 'b' ? (z.bin === 'member' || z.bin === 'todo') : cur.setNoteMember === true); }
    function fudaChip(c, z, arr) {
      if (fEdit && fEdit.c === c) {
        var inp = el('input', { type: 'text', class: 'k-fuin', 'data-nodirty': '1', enterkeyhint: 'done', autocomplete: 'off', 'aria-label': '札の文を書き換える' });
        inp.value = c.t;
        inp.onkeydown = function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); fudaEditDone(); } else if (ev.key === 'Escape') { ev.preventDefault(); fEdit = null; draw(); } };
        inp.onblur = function () { if (fEdit && fEdit.inp === inp) fudaEditDone(); };
        fEdit.inp = inp;
        setTimeout(function () { if (inp.isConnected) { try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} } }, 0);
        return el('span', { class: 'k-fuda k-fedit' }, [inp]);
      }
      var dot = fudaDot(c, z);
      var b = el('button', { type: 'button', class: 'k-fuda' + (dot ? ' k-nq' : '') + (c.h ? ' k-fh' : ''), 'data-nodirty': '1', 'aria-label': c.t + (dot ? '（未確認）' : '') + '（長押しで動かす・押して書き換え）', text: c.t });
      b._fc = { c: c, arr: arr, z: z };
      b.addEventListener('pointerdown', fudaDown);
      b.addEventListener('contextmenu', function (e) { try { e.preventDefault(); } catch (x) {} });
      b.addEventListener('click', function () {
        if (Date.now() - fudaLastDrag < 500 || sending || D.pending) return;   // 持ち上げた直後の click は捨てる
        if (arr.indexOf(c) < 0) return;
        fEdit = { c: c, arr: arr, z: z }; draw();
      });
      return b;
    }
    function fudaOwner(z) { return z.k === 'x' ? z.it : z.k === 's' ? z.s : null; }
    //   書き換えの確定（Enter・外を押す）。空で確定＝消す。字数・置けない所は確定しない（元の文のまま）。健康の言葉になったら注意することへ
    function fudaEditDone() {
      var e = fEdit; if (!e) return;
      var v = String(e.inp ? e.inp.value : e.c.t).trim();
      fEdit = null;
      var idx = e.arr.indexOf(e.c);
      if (idx >= 0) {
        if (!v) e.arr.splice(idx, 1);
        else if (v !== e.c.t || e.c.nq) {
          if (MEMO_HEALTH.test(v) && !(e.z.k === 'b' && (e.z.bin === 'health' || e.z.bin === 'drop'))) {
            e.arr.splice(idx, 1); e.c.t = v; e.c.h = 1; delete e.c.nq; FM.health.push(e.c); moveMsg = '体のことの言葉があるため「注意すること」へ移しました';
          } else if (!fudaAllowed(e.c, e.z, v)) { window.alert(e.z.k === 'b' ? 'この欄に入る字数（または言葉）ではありません。' : 'メモは200字までです。'); }
          else { e.c.t = v; delete e.c.nq; if (MEMO_HEALTH.test(v)) e.c.h = 1; else delete e.c.h; }
        }
        var ow = fudaOwner(e.z); if (ow) frSync(ow);
        save();
      }
      draw();
    }
    function fudaEditFlush() {   // 描き直しの頭：書き換え中なら確定だけする（描き直しは呼ばない）
      var e = fEdit; if (!e || !e.inp) return;
      var v = String(e.inp.value).trim(); fEdit = null;
      var idx = e.arr.indexOf(e.c); if (idx < 0) return;
      if (!v) e.arr.splice(idx, 1);
      else if (v !== e.c.t && MEMO_HEALTH.test(v)) {   // 関門② 重大1：健康の言葉になったら、どの箱にも残さず注意すること（メモリだけ）へ
        if (e.z.k === 'b' && (e.z.bin === 'health' || e.z.bin === 'drop')) { e.c.t = v; e.c.h = 1; delete e.c.nq; }
        else { e.arr.splice(idx, 1); e.c.t = v; e.c.h = 1; delete e.c.nq; FM.health.push(e.c); moveMsg = '体のことの言葉があるため「注意すること」へ移しました'; }
      }
      else if (v !== e.c.t && fudaAllowed(e.c, e.z, v)) { e.c.t = v; delete e.c.nq; delete e.c.h; }
      var ow = fudaOwner(e.z); if (ow) frSync(ow);
      save();
    }
    function fudaDown(e) {
      if (fd || fEdit || (e.button != null && e.button > 0) || sending || D.pending || edFrozen || kp.open || kb.on || gripDrag) return;
      var b = e.currentTarget, fc = b && b._fc; if (!fc) return;
      fd = { fc: fc, btn: b, x0: e.clientX || 0, y0: e.clientY || 0, x: e.clientX || 0, y: e.clientY || 0, id: e.pointerId, live: false, s0: cur.root ? cur.root.scrollTop : 0, raf: 0, fly: null };
      fd.t = setTimeout(fudaLift, FUDA_LP_MS);
      document.addEventListener('pointermove', fudaMove, { passive: false });
      document.addEventListener('pointerup', fudaUp); document.addEventListener('pointercancel', fudaCancel);
      if (cur.root) cur.root.addEventListener('scroll', fudaScroll, { passive: true });
    }
    function fudaScroll() { if (fd && !fd.live && cur.root && Math.abs(cur.root.scrollTop - fd.s0) > 2) fudaEnd(); }   // 待っている間に画面が動いた＝スクロール
    function fudaLift() {
      if (!fd) return;
      if (!fd.btn.isConnected || fd.fc.arr.indexOf(fd.fc.c) < 0) { fudaEnd(); return; }
      fd.live = true;
      if (hapticOn()) { try { if (navigator.vibrate) navigator.vibrate(10); } catch (x) {} }
      var fly = fd.btn.cloneNode(true); fly.classList.add('k-fudafly'); fly.removeAttribute('aria-label'); fly.setAttribute('aria-hidden', 'true');
      (cur.root || document.body).appendChild(fly); fd.fly = fly;
      fd.btn.classList.add('k-fghost');
      formC.classList.add('k-fudadrag');
      Array.prototype.forEach.call(formC.querySelectorAll('.k-fz'), function (z) { if (z._fz && fudaAllowed(fd.fc.c, z._fz)) z.classList.add('k-fzok'); });
      fudaPos();
      var loop = function () {
        if (!fd || !fd.live) return;
        var r = cur.root, h = window.innerHeight || 0, m = 60;
        if (r && h) { if (fd.y < m) r.scrollTop -= 12; else if (fd.y > h - m) r.scrollTop += 12; }
        fudaPos();
        fd.raf = (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(loop);
      };
      fd.raf = (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(loop);
    }
    function fudaZoneAt(x, y) {
      var t = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
      var z = t && t.closest ? t.closest('.k-fz') : null;
      return z && formC.contains(z) ? z : null;
    }
    function fudaPos() {
      if (!fd) return;
      if (fd.fly) { fd.fly.style.left = fd.x + 'px'; fd.fly.style.top = fd.y + 'px'; }
      Array.prototype.forEach.call(formC.querySelectorAll('.k-fzhot'), function (z) { z.classList.remove('k-fzhot'); });
      var z = fudaZoneAt(fd.x, fd.y); if (z && z.classList.contains('k-fzok')) z.classList.add('k-fzhot');
    }
    function fudaMove(e) {
      if (!fd || (fd.id != null && e.pointerId != null && e.pointerId !== fd.id)) return;
      fd.x = e.clientX || 0; fd.y = e.clientY || 0;
      if (!fd.live) { if (Math.abs(fd.x - fd.x0) > FUDA_SLOP_PX || Math.abs(fd.y - fd.y0) > FUDA_SLOP_PX) fudaEnd(); return; }   // 8px 動いた＝スクロール
      try { e.preventDefault(); } catch (x) {}
      fudaPos();
    }
    function fudaTm(e) { if (fd && fd.live) { try { e.preventDefault(); } catch (x) {} } }   // 持ち上げている間だけ縦のスクロールを止める（受け口は触れる前から非 passive）
    function fudaUp(e) {
      if (!fd || (fd.id != null && e.pointerId != null && e.pointerId !== fd.id)) return;
      var was = fd, x = e.clientX != null ? e.clientX : fd.x, y = e.clientY != null ? e.clientY : fd.y;
      if (!was.live) { fudaEnd(); return; }   // 軽く押した＝click で書き換え
      var z = fudaZoneAt(x, y);
      fudaEnd(); fudaLastDrag = Date.now();
      if (z && z._fz) fudaMoveTo(was.fc, z._fz);
    }
    function fudaCancel() { fudaEnd(); }
    function fudaEnd() {
      var p = fd; if (!p) return;
      fd = null;
      clearTimeout(p.t);
      if (p.raf) { try { (window.cancelAnimationFrame || clearTimeout)(p.raf); } catch (x) {} }
      document.removeEventListener('pointermove', fudaMove, { passive: false });
      document.removeEventListener('pointerup', fudaUp); document.removeEventListener('pointercancel', fudaCancel);
      if (cur.root) cur.root.removeEventListener('scroll', fudaScroll);
      if (p.fly && p.fly.parentNode) p.fly.parentNode.removeChild(p.fly);
      if (p.btn) p.btn.classList.remove('k-fghost');
      formC.classList.remove('k-fudadrag');
      Array.prototype.forEach.call(formC.querySelectorAll('.k-fzok,.k-fzhot'), function (z) { z.classList.remove('k-fzok'); z.classList.remove('k-fzhot'); });
    }
    //   落とす：始めた時の札が元の配列にまだあり、置き先の種目・セットが下書きに今もあるときだけ（描き直しで作り直されても同じオブジェクトか）
    function fudaMoveTo(fc, z) {
      var c = fc.c, idx = fc.arr.indexOf(c);
      if (idx < 0 || !fudaAllowed(c, z)) return;
      var to = fudaArrOf(z);
      if (to === fc.arr) return;
      fc.arr.splice(idx, 1);
      delete c.nq;   // 動かした＝確かめた（設計103 の未確認を外す）
      to.push(c);
      var o1 = fudaOwner(fc.z), o2 = fudaOwner(z);
      if (o1) frSync(o1); if (o2) { frSync(o2); delete o2.memoOpen; }
      save(); draw();
    }
    //   ★保存の最初：下の箱を欄へ移す（I106 ②）。確かめた札だけ。お客様の箱の未確認・注意すること・捨てるは保存しない（確認で数える）。やめたら何も変えない
    function fudaFlush() {
      if (EDIT || !MEMO_FUDA || !fudaAny()) return true;
      var bins = D.bins || {}, mc = bins.memo || [], mb = bins.member || [], td = bins.todo || [];
      var okB = mb.filter(function (c) { return !c.nq; }), okT = td.filter(function (c) { return !c.nq; });
      var nqN = (mb.length - okB.length) + (td.length - okT.length), hN = FM.health.length;
      var mm = memoMerge(D.memo, mc.map(function (c) { return c.t; })), memoNext = mm.added.length ? mm.text : String(D.memo || '');
      if (memoNext.length > NOTE_MAX) { window.alert('社内メモが' + NOTE_MAX + '字を超えます（' + memoNext.length + '字）。社内メモの札を減らしてください。'); return false; }
      var m0 = (D.member && typeof D.member === 'object') ? D.member : { message: '', todo: [], tags: [] };
      var msgN = String(m0.message || '');
      if (okB.length) { var add = okB.map(function (c) { return c.t; }).join('\n'); if (memoMerge(msgN, [add]).added.length) msgN = msgN.trim() ? msgN.replace(/\s+$/, '') + '\n' + add : add; }
      if (msgN.length > MEMBER_MAX.message) { window.alert('お客様へは' + MEMBER_MAX.message + '字までです（' + msgN.length + '字）。札を減らしてください。'); return false; }
      var todo = (Array.isArray(m0.todo) ? m0.todo : []).slice(); while (todo.length < MEMBER_MAX.todo) todo.push('');
      var seen = Object.create(null); todo.forEach(function (v) { var k = sameKey(v); if (k) seen[k] = 1; });
      var tdAdd = []; okT.forEach(function (c) { var k = sameKey(c.t); if (!k || seen[k]) return; seen[k] = 1; tdAdd.push(c.t); });
      var free = []; todo.forEach(function (v, i) { if (i < MEMBER_MAX.todo && !String(v || '').trim()) free.push(i); });
      if (tdAdd.length > free.length) { window.alert('次回までには' + MEMBER_MAX.todo + 'つまでです。札を減らしてください。'); return false; }
      if (nqN || hN) {
        var parts = [];
        if (nqN) parts.push('お客様に見える箱の確かめていない札 ' + nqN + ' 枚');
        if (hN) parts.push('「注意すること」の札 ' + hN + ' 枚');
        if (!window.confirm(parts.join('と、') + 'は保存しません（体のことは「注意すること」の画面で入れてください）。よいですか？')) return false;
      }
      tdAdd.forEach(function (t, i) { todo[free[i]] = t; });
      D.memo = memoNext;
      D.member = { message: msgN, todo: todo, tags: Array.isArray(m0.tags) ? m0.tags : [] };
      delete D.bins; FM.health = []; FM.drop = [];
      save();
      try { memoTa.value = D.memo; mTa.value = D.member.message; todoIns.forEach(function (ti, i) { ti.value = D.member.todo[i] || ''; if (String(ti.value).trim()) todoShown = Math.max(todoShown, i + 1); }); drawTodo(); drawCount(); drawMemoTabs(); } catch (e) {}
      draw();
      return true;
    }
    function drawBody() {
      gripCancel();   // 設計53 関門②：描き直しで行が消える前に捨てる
      fudaEditFlush(); fudaEnd();   // 設計104：書き換え中の札は確定・持ち上げ中の札は捨てる（行が作り直される）
      if (swp) { swp = null; swOff(); }   // 設計79：滑らせている途中の行も捨てる（消す前に同じものか確かめる＝swUp）
      if (hintCur && hintCur.wrap) hintStop();   // 設計81：描き直しの頭で、動かしている途中のちょい見せを止めて戻す（行が作り直される）。待っている間は残す（動かす時に行を探し直す）
      //   設計81：D.openEi＝開いている種目のページ（-1＝一覧）。null・範囲外は一覧
      if (HV || D.openEi == null || !(D.openEi >= -1 && D.openEi < D.items.length)) D.openEi = -1;   // 設計97 関門①重1：1枚の形は必ず -1
      var pg = D.openEi >= 0;
      if (pg && !drawnPg && cur.root) listScroll = cur.root.scrollTop;   // 一覧→ページ：一覧のスクロール位置を覚える（まだ一覧の中身のとき）
      list.innerHTML = '';
      if (udFor >= D.items.length) udFor = -1;
      if (moveMsg) { list.appendChild(el('div', { class: 'k-sub k-movemsg', role: 'status', 'aria-live': 'polite', text: moveMsg })); moveMsg = ''; }   // 設計53：動かした結果を読み上げる1行
      //   設計79：元に戻すは画面の下（showUndo）。形が変わったら捨てる
      if (undo && undo.shape !== shapeOf()) hideUndo();
      //   設計81：一覧は種目ごとのカード（押すと種目のページ）。左へ滑らせて削除・長押しで並べ替えは今のまま（包みに data-ei と長押し）
      D.items.forEach(function (it, ei) {
        if (it.regPend && regFlight.indexOf(it) < 0) { it.regPart = it.regPend; delete it.regPend; }   // 設計80：登録を送っている途中で読み直した＝行の登録の欄へ（同じ送信番号）
        if (HV) {   // 設計97：種目ごとの包み（見出し・チップ・表・＋セット追加）。左へ滑らせて消す・長押しの並べ替えは包みに（セットの行・欄・ボタンからは始めない）
          var hw = swWrap(hvBlock(it, ei), 'k-hvsw');
          hw.setAttribute('data-ei', String(ei));
          trLongPress(hw, it, ei);
          list.appendChild(hw);
          if (udFor === ei) list.appendChild(gripUpDown(it.exercise, ei, D.items.length, reorderItems));
          return;
        }
        var card = exCard(it, ei);
        var gp = D.items.length > 1 ? trGrip(it, ei) : null;   // 設計53（TR_GRIP_HANDLE が偽なら出さない）
        var rowC = swWrap(!gp ? card : el('div', { class: 'k-exline' }, [gp, card]), '');
        rowC.setAttribute('data-ei', String(ei));
        trLongPress(rowC, it, ei);
        list.appendChild(rowC);
        if (udFor === ei) list.appendChild(gripUpDown(it.exercise, ei, D.items.length, reorderItems));
      });
      if (fudaOn()) list.appendChild(fudaBinsEl());   // 設計104：下の箱（社内メモ・お客様へ・次回までに・注意すること・捨てる）
      formC.classList.toggle('k-pgmode', pg);
      pageBox.innerHTML = '';
      if (pg) drawPage(D.items[D.openEi], D.openEi);   // 設計93：休憩の帯は画面の下の箱（ここでは動かさない・関門① 重6）
      if (rest.box === restBar) { restBar.setAttribute('data-rest-ei', rest.pos ? String(rest.pos.ei) : ''); restBar.setAttribute('data-rest-si', rest.pos ? String(rest.pos.si) : ''); }
      drawStart();   // 設計56：種目が0件なら上に始め方の3つ・1件以上なら下に追加の取り込みと前回から写す
      sumDraw();   // 設計93
      var t = totalSets(D.items), rec = 0;
      buildPayload(D.items).forEach(function (x) { rec += x.sets.length; });
      remain.textContent = '記録する ' + rec + 'セット・記録しない入力 ' + uncheckedCount(D.items) + '件（合計 ' + t + '／' + TR_TOTAL + '）';   // 設計78：記録しないものはセットとメモを1件ずつ数える
      //   設計81：一覧⇄ページが替わったときだけスクロールを当てる（ページは先頭・一覧は覚えた位置）。同じ画面の描き直しでは動かさない
      if (cur.root && pg !== drawnPg) cur.root.scrollTop = pg ? 0 : listScroll;
      drawnPg = pg;
    }
    //   ---- 設計81：一覧のカード（種目名・部位・「3セット 60kg × 10・10・62.5kg × 8」）。回数のあるセットが無ければ「実施」（保存の決まり＝設計78）
    function srvSet(s) {   // 下書きのセット → セットの書き方の部品（setPieces）の形
      function a(v) { var t = String(v == null ? '' : v).trim(); return t === '' ? null : t; }
      return { weight_kg: hasW(s) ? s.w : 0, reps: s.r, assist_reps: a(s.assist), forced: s.forced === true,
        drops: (Array.isArray(s.drops) ? s.drops : []).filter(hasR).map(function (d) { return { weight_kg: hasW(d) ? d.w : 0, reps: d.r, assist_reps: a(d.assist), forced: d.forced === true }; }) };
    }
    function exWarn(it) { return anyR(it) && it.sets.some(function (s) { return !hasR(s) && setHasInput(s); }); }   // 設計78：回数が空で何か入っているセット＝保存されない
    function exCard(it, ei) {
      var done = it.sets.filter(hasR);
      var line = el('div', { class: 'k-setline' }, [el('span', { class: 'k-setcnt', text: done.length ? done.length + 'セット' : '実施' })]
        .concat(done.length ? setPieces(done.map(srvSet)).map(function (t) { return el('span', { class: 'k-setp', text: t }); }) : []));
      return el('button', { type: 'button', class: 'k-excard' + (exWarn(it) ? ' k-exwarn' : ''), 'aria-label': it.exercise + '（' + (ei + 1) + '/' + D.items.length + '）を開く', 'data-nodirty': '1',
        onclick: function () { showPage(D.items.indexOf(it), 'tap'); } }, [
        el('div', { class: 'k-excardtop' }, [
          el('span', { class: 'k-exname', text: it.exercise }),
          it.nn ? el('span', { class: 'k-nndot', role: 'img', 'aria-label': '種目名を確かめていません' }) : null,
          it.fromMemo ? el('span', { class: 'k-frommemo', text: 'メモから' }) : null,
          el('span', { class: 'k-tag', text: partOf(it.exercise) }),
          el('span', { class: 'k-go', 'aria-hidden': 'true', text: '›' })]),
        line]);
    }
    //   ---- 設計104 改訂1（2026-12-13 オーナー決定）：取り込んだ種目の名前はタップでその場で書き換える（候補は入力の下に縦1列・共有の一覧と固定の種目）
    //     確定＝Enter・外を押す・候補を押す。空なら元の名前のまま。確定すると「確かめていない」（it.nn）が外れる。直す画面では出さない
    var nmEdit = null, nmVal = null;
    function nmTapOk(it) { return MEMO_FUDA && !EDIT && !!(it.nn || it.fromMemo); }
    function nmCands(t, cur0) {
      var k = memoKey(t) || String(t || '').trim(); if (!k) return [];
      var all = [], seen = {};
      EXERCISES.concat(Object.keys(exMaster)).forEach(function (x) { if (x && !seen[x]) { seen[x] = 1; all.push(x); } });
      var kx = function (x) { return memoKey(x) || x; };
      return all.filter(function (x) { return kx(x).indexOf(k) === 0; }).concat(all.filter(function (x) { return kx(x).indexOf(k) > 0; }))
        .filter(function (x) { return x !== cur0 && !MEMO_PII_WEAK.test(x); }).slice(0, 6);
    }
    function nmDone(it, v) {
      if (nmEdit !== it) return;
      var n = exName(v);
      if (n && n.length > EX_NAME_MAX) { window.alert('種目名は' + EX_NAME_MAX + '字までです。'); return; }
      if (n && MEMO_HEALTH.test(n)) { window.alert('体のことの言葉は種目名にできません（「注意すること」の画面で入れてください）。'); return; }
      if (n && MEMO_PII_WEAK.test(n)) { window.alert('お客様の名前らしい言葉（様・さん・回目など）は種目名にできません。'); return; }   // 関門②：名前らしい印の名前を確かめた種目として送らない
      nmEdit = null; nmVal = null;
      if (n && D.items.indexOf(it) >= 0) {
        if (n !== it.exercise) { it.exercise = n; delete it.regPart; delete it.regReq; delete it.regPend; }
        delete it.nn;
      }
      save(); draw();
    }
    function nmEl(it) {
      if (!nmTapOk(it)) return el('span', { class: 'k-exname k-hvname', text: it.exercise });
      if (nmEdit !== it) {
        return el('button', { type: 'button', class: 'k-exname k-hvname k-nmtap', 'data-nodirty': '1', 'aria-label': it.exercise + '（押すと名前を直せます）', text: it.exercise, onclick: function () {
          if (sending || D.pending || edFrozen) return;
          nmEdit = it; nmVal = null; draw();
          var i = list.querySelector('input.k-nmin'); if (i) { try { i.focus(); } catch (e) {} }   // ★同じ click の中で（iPhone のキーボードの条件）
        } });
      }
      var inp = el('input', { type: 'text', class: 'k-nmin', maxlength: String(EX_NAME_MAX), 'aria-label': '種目名', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done', 'data-nodirty': '1' });
      inp.value = nmVal != null ? nmVal : it.exercise;
      var cl = el('div', { class: 'k-nmcands' });
      function drawC() {
        cl.innerHTML = '';
        nmCands(inp.value, it.exercise).forEach(function (x) {
          cl.appendChild(el('button', { type: 'button', class: 'k-nmcand', 'data-nodirty': '1', text: x,
            onmousedown: function (e) { e.preventDefault(); }, onclick: function () { nmDone(it, x); } }));   // ★押しても欄の blur を先に起こさない
        });
      }
      inp.oninput = function () { nmVal = inp.value; drawC(); };
      inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); nmDone(it, inp.value); } else if (e.key === 'Escape') { nmEdit = null; nmVal = null; draw(); } };
      inp.onblur = function () { setTimeout(function () { if (nmEdit === it && inp.isConnected && document.activeElement !== inp) nmDone(it, inp.value); }, 200); };
      drawC();
      return el('div', { class: 'k-nmedit' }, [inp, cl]);
    }
    //   ---- 設計97：1枚の形の種目の包み（種目名 19 太字・紺の文字・右に ⋮／チップ／表／＋ セット追加）。部位・自己ベストは出さない（Hevy は名前だけ）・「メモから」の出所の印は残す
    function hvBlock(it, ei) {
      var warn = exWarn(it), bg = warn ? '#fff7f4' : '#fff';
      var blk = el('div', { class: 'k-hvex' + (warn ? ' k-exwarn' : '') });
      blk.appendChild(el('div', { class: 'k-hvexh' }, [
        nmEl(it),
        (it.nn && nmEdit !== it) ? el('span', { class: 'k-nndot', role: 'img', 'aria-label': '種目名を確かめていません' }) : null,
        it.fromMemo ? el('span', { class: 'k-frommemo', text: 'メモから' }) : null,
        el('button', { type: 'button', class: 'k-hvmore', 'aria-label': it.exercise + 'のメニュー', 'aria-haspopup': 'dialog', 'data-nodirty': '1', text: '⋮', onclick: function () { openHvMenu(it); } })]));
      exBody(it, ei, blk, bg);
      return blk;
    }
    //   設計97：⋮ のメニュー（下から出る白い面・行 64px）。並べ替え（上へ／下へ）・種目を替える・消す（赤・元に戻すは今の帯）。送信中・結果待ち・凍結では開かない
    function openHvMenu(it) {
      if (sending || D.pending || edFrozen || D.items.indexOf(it) < 0 || !cur.root) return;
      closeSheet(); gripCancel();
      function act(f) { return function () { closeSheet(); var k = D.items.indexOf(it); if (k < 0 || sending || D.pending || edFrozen) { draw(); return; } f(k); }; }
      var rows = [];
      if (D.items.length > 1) rows.push(el('button', { type: 'button', class: 'k-hvmv', 'data-nodirty': '1', text: '並べ替え', onclick: act(function (k) { udFor = k; draw(); }) }));
      rows.push(el('button', { type: 'button', class: 'k-hvsw2', 'data-nodirty': '1', text: '種目を替える', onclick: act(function () { openSwitch(it); }) }));
      //   設計104 改訂1：一覧に無い名前は ⋮ から共有の一覧に登録（部位は名前から推定した値を既定に・登録の欄で直す）。名前らしい印の名前は出さない
      if (!EDIT && !registeredEx(it.exercise) && !it.regPart && !MEMO_PII_WEAK.test(String(it.exercise || ''))) rows.push(el('button', { type: 'button', class: 'k-hvreg', 'data-nodirty': '1', text: '共有の一覧に登録（部位を選ぶ）', onclick: act(function () { it.regPart = exPartKey(it.exercise, exMaster); delete it.nn; save(); draw(); }) }));
      rows.push(el('button', { type: 'button', class: 'k-hvdel', 'data-nodirty': '1', text: '消す', onclick: act(function (k) { rmEx(k); }) }));
      var box = el('div', { class: 'k-sheetbox', role: 'dialog', 'aria-label': it.exercise + 'のメニュー' }, [
        el('div', { style: 'display:flex;align-items:center;gap:8px;' }, [
          el('div', { style: 'flex:1;min-width:0;font-weight:700;font-size:15px;overflow-wrap:anywhere;', text: it.exercise }),
          el('button', { type: 'button', class: 'k-sheetx', 'aria-label': '閉じる', 'data-nodirty': '1', text: '×', onclick: closeSheet })]),
        el('div', { class: 'k-hvmenu' }, rows)]);
      sheet = el('div', { class: 'k-sheet k-hvmenusheet', 'data-nodirty': '1' }, [box]);
      sheet.addEventListener('click', function (e) { if (e.target === sheet) closeSheet(); });
      cur.root.appendChild(sheet);
      cur.sheetPlace = placeSheet; placeSheet();
    }
    //   設計81：自己ベスト（全期間の集計にあればそれ・無ければこの画面の回から「直近N回の中」）。どちらも無ければ出さない
    function bestLabel(ex) {
      var b = (same() && trAllOk('best')) ? cur.trAll.bestAll.filter(function (x) { return x && x.exercise === ex; })[0] : null;
      if (b) return '自己ベスト ' + wr(b.w, b.r) + '（' + md(b.d) + '）';
      var st = exerciseStats(sessions, ex);
      return st ? '自己ベスト ' + wr(st.best.w, st.best.r) + '（' + md(st.best.d) + '・直近' + sessions.length + '回の中）' : '';
    }
    //   ---- 設計81：種目のページ（見出し：← 一覧・種目名 ⇄・n/N／部位・前回・自己ベスト／セット／前後の種目）
    function drawPage(it, ei) {
      var n = D.items.length, prev = D.items[ei - 1], next = D.items[ei + 1];
      var warn = exWarn(it), bg = warn ? '#fff7f4' : '#fff';
      pageBox.setAttribute('data-page', String(ei));
      pageBox.appendChild(el('div', { class: 'k-pghead' }, [
        el('button', { type: 'button', class: 'k-pgback', 'aria-label': '一覧に戻る', 'data-nodirty': '1', text: '← 一覧', onclick: function () { goList(); } }),
        el('div', { class: 'k-pgtitle' }, [
          el('span', { class: 'k-pgname', text: it.exercise }),
          el('button', { type: 'button', class: 'k-swbtn', 'aria-label': it.exercise + 'を別の種目に切り替える', 'data-nodirty': '1', onclick: function (e) { try { e.stopPropagation(); } catch (x) {} openSwitch(it); } }, [el('span', { class: 'k-swmark', 'aria-hidden': 'true', text: '⇄' })])]),
        el('span', { class: 'k-pgno', 'aria-label': n + '種目中' + (ei + 1) + '番目', text: (ei + 1) + '/' + n })]));
      var bl = bestLabel(it.exercise);   // 設計94：前回は表の列（見出しに日付・値に補助）＝上のカードと1行には出さない
      //   設計93：キーパッドの間は1行（押すと元のカードを開く・フォーカスは奪わない）
      var mini = el('button', { type: 'button', class: 'k-pgmini', 'data-nodirty': '1', 'aria-expanded': 'false', onpointerdown: function (e) { e.preventDefault(); }, onmousedown: function (e) { e.preventDefault(); },
        onclick: function () { var cd = pageBox.querySelector('.k-pginfo'); if (!cd) return; var o = !cd.classList.contains('k-pgopen'); cd.classList.toggle('k-pgopen', o); mini.setAttribute('aria-expanded', o ? 'true' : 'false'); } },
        [el('span', { class: 'k-pgminit', text: [partOf(it.exercise), bl].filter(Boolean).join(' ｜ ').replace(/ × /g, '×') }), el('span', { 'aria-hidden': 'true', text: '›' })]);
      pageBox.appendChild(mini);
      pgSumVol = el('b', { class: 'k-pgsumvol' }); pgSumN = el('b', { class: 'k-pgsumn' });
      pageBox.appendChild(el('div', { class: 'k-card k-pginfo' }, [
        el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [it.fromMemo ? el('span', { class: 'k-frommemo', text: 'メモから' }) : null, el('span', { class: 'k-tag', text: partOf(it.exercise) }),
          bl ? el('span', { class: 'k-sub k-pgbest', text: bl }) : null]),   // 設計94：部位と自己ベストを1行（前回の行はやめ、表の列へ）
        el('div', { class: 'k-pgsum', 'data-nodirty': '1' }, [el('div', null, [pgSumVol, el('span', { text: '総挙上量' })]), el('div', null, [pgSumN, el('span', { text: 'セット' })])])]));   // 設計96：今日の合計は見出しの下の白いカード（紺の帯はやめた）
      var blk = el('div', { class: 'k-pgsets', style: 'border:1px solid ' + (warn ? '#f5c9bb' : 'var(--k-line)') + ';border-radius:12px;padding:10px;background:' + bg + ';' });
      var placed = exBody(it, ei, blk, bg);
      pageBox.appendChild(blk);
      var pb = el('button', { type: 'button', class: 'k-pgprevbtn', 'data-nodirty': '1', 'aria-label': prev ? '前の種目 ' + prev.exercise : '前の種目はありません', onclick: function () { goSibling(-1); } }, [document.createTextNode('‹ 前の種目'), el('small', { text: prev ? prev.exercise : '　' })]);
      if (!prev) pb.disabled = true;
      var nb = next
        ? el('button', { type: 'button', class: 'k-pgnextbtn', 'data-nodirty': '1', 'aria-label': '次の種目 ' + next.exercise, onclick: function () { goSibling(1); } }, [document.createTextNode('次の種目 ›'), el('small', { text: next.exercise })])
        : el('button', { type: 'button', class: 'k-pgend', 'data-nodirty': '1', onclick: function () { goList(); } }, [document.createTextNode('一覧に戻る'), el('small', { text: '最後の種目です' })]);
      pageBox.appendChild(el('div', { class: 'k-pgnav' }, [pb, nb]));
      return placed;
    }
    //   設計81：開いた種目の中身（数字の無い種目のメモ・登録の欄・セット・＋ セット）。休憩の帯をこの中に置いたら真
    function exBody(it, ei, blk, blkBg) {
      var placed = false;
      //   設計67：数字の無い種目のメモ（✎ で開く・入っていれば開いたまま）。Worker が受けるときだけ（exNoteOk）。設計78：セットが0個の種目に出す（「実施した」の ✓ はやめた）
      var exNShow = exNoteOk() && (!it.sets.length || exNoteAllOk());   // 設計104：Worker が受けるなら数字のある種目も種目のメモ
      if (HV) {   // 設計97：休憩・メモのチップ（高さ41・角丸12・灰の面）。休憩はタイマー「あり」のときだけ・メモはセットのある種目＝1セット目のメモ（設計66 の置き場所）／無い種目＝種目のメモ（設計67）
        var chips = el('div', { class: 'k-hvchips' });
        if (!it.sets.length) chips.appendChild(el('span', { class: 'k-hvdone k-doneonly', text: '実施' }));
        if (rOn()) {
          var rsc = el('select', { class: 'k-hvchip k-hvrest', 'data-nodirty': '1', 'aria-label': it.exercise + 'の休憩の秒数' });
          REST_CHOICES.forEach(function (v) { var o = el('option', { value: String(v), text: '⏱ 休憩：' + v + '秒' }); if (v === restSecondsFor(it.exercise)) o.selected = true; rsc.appendChild(o); });
          rsc.onchange = function () { setRestSecondsFor(it.exercise, rsc.value); };
          chips.appendChild(rsc);
        }
        if (it.sets.length && !exNoteAllOk()) {
          var s0 = it.sets[0], n0 = hasNote(s0), o0 = s0.memoOpen === true;
          chips.appendChild(el('button', { type: 'button', class: 'k-hvchip k-hvmemo' + (n0 || o0 ? ' k-hvon' : ''), 'data-nodirty': '1', 'aria-label': it.exercise + 'のメモ（1セット目）' + (n0 ? '（メモあり）' : ''), 'aria-expanded': o0 ? 'true' : 'false',
            text: '✎ メモ', onclick: function () { s0.memoOpen = !(s0.memoOpen === true); if (s0.memoOpen) { delete s0.nq; delete s0.fr; } save(); draw(); if (s0.memoOpen) focusMemo(D.items.indexOf(it), 0); } }));
          if (nqShow(s0)) { var c0 = chips.lastChild; c0.classList.add('k-nq'); c0.setAttribute('aria-label', c0.getAttribute('aria-label') + '（未確認）'); }
        } else if (exNShow) {
          chips.appendChild(el('button', { type: 'button', class: 'k-hvchip k-hvmemo k-exnotebtn' + (it.note || it.memoOpen ? ' k-hvon' : '') + (nqShow(it) ? ' k-nq' : ''), 'data-nodirty': '1', 'aria-label': it.exercise + 'のメモ' + (nqShow(it) ? '（未確認）' : ''), 'aria-expanded': exNoteOpen(it) ? 'true' : 'false',
            text: '✎ メモ', onclick: function () { exNoteToggle(it); save(); draw(); var m = view().querySelector('input[data-exnote="' + D.items.indexOf(it) + '"]'); if (m) { try { m.focus(); } catch (e) {} } } }));
        }
        if (chips.children.length) blk.appendChild(chips);
      }
      var exN = (!HV && exNShow) ? el('button', { type: 'button', class: 'k-exnotebtn' + (nqShow(it) ? ' k-nq' : ''), 'aria-label': it.exercise + 'のメモ' + (nqShow(it) ? '（未確認）' : ''), 'aria-expanded': exNoteOpen(it) ? 'true' : 'false',
        style: 'min-width:44px;min-height:44px;border-radius:10px;font-size:16px;' + (it.note ? 'background:var(--k-acc-l);color:var(--k-acc);border:1px solid var(--k-acc);' : 'background:#fff;color:#9a9ea6;border:1px solid #8692a6;'),
        text: '✎', onclick: function () { exNoteToggle(it); save(); draw(); var m = view().querySelector('input[data-exnote="' + ei + '"]'); if (m) { try { m.focus(); } catch (e) {} } } }) : null;
      if (exN) blk.appendChild(el('div', { style: 'display:flex;align-items:center;gap:8px;margin:0 0 8px;' }, [it.sets.length ? el('span', { class: 'k-sub', style: 'font-size:13px;', text: '種目のメモ' }) : el('span', { class: 'k-sub k-doneonly', style: 'font-size:13px;', text: '実施' }), exN]));   // 設計65：説明の文は出さない・設計104：数字のある種目は「種目のメモ」
      var fzx = (exNShow && fudaOn()) ? fudaZone({ k: 'x', it: it }, 'k-fzx', '種目のメモ', it.fr || []) : null;   // 設計104：種目のメモの札と置き場
      if (fzx) { fzx.setAttribute('data-ei', String(ei)); blk.appendChild(fzx); }
      if (exNShow && exNoteOpen(it) && !it.fr) {
        var eni = el('input', { type: 'text', class: 'k-exnote', maxlength: '200', 'aria-label': it.exercise + 'のメモ（200字まで）', 'data-exnote': String(ei), enterkeyhint: 'done', autocomplete: 'off',
          style: 'box-sizing:border-box;width:100%;min-height:44px;border:1px solid #8692a6;border-radius:10px;padding:0 10px;font-size:16px;background:#fff;' });
        eni.value = String(it.note || '');
        eni.oninput = function () { var v = eni.value; delete it.nq; if (String(v).trim()) it.note = v; else delete it.note; save(); };
        eni.onkeydown = function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); eni.blur(); } };
        (fzx || blk).appendChild(el('div', { class: 'k-setnote', style: 'margin-left:0;' }, [eni, noteHint()]));   // I55：入力欄の真下（設計78：お客様に見えるときは「お客様に見えます」＋?）
      }
      if (it.regPart && !registeredEx(it.exercise) && !MEMO_PII_WEAK.test(String(it.exercise || ''))) blk.appendChild(regCard(it));   // 設計52：名前らしい印の名前は登録の欄を出さない
      if (it.sets.length && HV) blk.appendChild(el('div', { class: 'k-setrow k-sethead k-hvhd' }, [el('span', { text: 'セット' }), el('span', { class: 'k-prevh', text: prevHead(it) }), el('span', { text: 'kg' }), el('span', { text: '回数' }), el('span')]));   // 設計97：13 灰
      else if (it.sets.length) blk.appendChild(el('div', { class: 'k-setrow k-sethead', style: 'margin-bottom:2px;font-size:12px;color:var(--k-sub);' }, [el('span'), el('span', { class: 'k-prevh', text: prevHead(it) }), el('span', { text: '重量 kg' }), el('span', { text: '回数' }), el('span', { style: 'text-align:center;line-height:1.2;', text: extOk() ? 'メモ・補助' : 'メモ' })]));   // 設計78：「実施」の列はやめた・設計93：前回の列
      var pv = prevSetsFor(it);   // 設計93：前回の同じセット番号（null＝読み込み中／読めない／無い）
      it.sets.forEach(function (s, si) {
        //   設計78：休憩タイマーは、回数の欄を確定したとき（change・値あり）に数え始める（✓ の代わり）。描き直さない（次の欄へ移るフォーカスを奪わない）
        //   設計93：帯は画面の下の箱（キーパッドの上）。ここでは位置（rest.pos）だけ覚える
        var ri = numInput(s.r, '回', (si + 1) + 'セット目の回数', function (v) { s.r = v; });
        var wi = numInput(s.w, 'kg', (si + 1) + 'セット目の重量', function (v) { s.w = v; });
        var ps = pv.sets ? pv.sets[si] : null;
        //   ±の起点（空の欄だけ）：前回の同じセット → 直前のセット
        wi._kpObj = s; wi._kpF = 'w'; ri._kpObj = s; ri._kpF = 'r';   // 描き直しの後に同じ欄へ戻すための印（同じオブジェクト）
        wi._kpBase = function () { if (ps) return isBw(ps.weight_kg) ? '' : ps.weight_kg; var b = it.sets[si - 1]; return b && hasW(b) ? b.w : ''; };
        ri._kpBase = function () { if (ps) return ps.reps; var b = it.sets[si - 1]; return b && hasR(b) ? b.r : ''; };
        var srow = null, sw = null;
        ri.onchange = function () {
          if (!hasR(s) || !rOn()) return;   // ★タイマーなしなら数えない
          rest.pos = { ei: ei, si: si }; save();
          restStart(restSecondsFor(it.exercise));
        };
        var hasN = hasNote(s), open1 = s.memoOpen === true;
        var nqS = nqShow(s), nqL = nqS ? '（未確認）' : '';   // 設計103：未確認の文の印（説明の文は足さない）
        var pen = HV ? el('button', { type: 'button', class: 'k-setpen k-hvpen' + (hasN ? ' k-hasnote' : '') + (hasN || hasExt(s) || open1 ? ' k-hvon' : '') + (nqS ? ' k-nq' : ''), 'aria-label': (si + 1) + 'セット目のメモ' + (hasN ? '（メモあり）' : '') + nqL, 'aria-expanded': open1 ? 'true' : 'false',
            text: '✎', onclick: function () { s.memoOpen = !(s.memoOpen === true); if (s.memoOpen) { delete s.nq; delete s.fr; } save(); draw(); if (s.memoOpen) focusMemo(ei, si); } })   // 設計97：同じ灰の面（✓ は置かない）
          : el('button', { type: 'button', class: 'k-setpen' + (hasN ? ' k-hasnote' : '') + (nqS ? ' k-nq' : ''), 'aria-label': (si + 1) + 'セット目のメモ' + (hasN ? '（メモあり）' : '') + nqL, 'aria-expanded': open1 ? 'true' : 'false',
            style: 'min-width:44px;min-height:44px;border-radius:10px;font-size:16px;' + (hasN || hasExt(s) ? 'background:var(--k-acc-l);color:var(--k-acc);border:1px solid var(--k-acc);' : 'background:#fff;color:#9a9ea6;border:1px solid #8692a6;'),
            text: '✎', onclick: function () { s.memoOpen = !(s.memoOpen === true); if (s.memoOpen) { delete s.nq; delete s.fr; } save(); draw(); if (s.memoOpen) focusMemo(ei, si); } });   // 設計93：メモは ✎ を押したときだけ開く（書いてあれば点）
        if (HV) srow = el('div', { class: 'k-setrow k-hvrow', style: 'background:' + blkBg + ';' }, [
          el('span', { class: 'k-setno k-hvno', text: String(si + 1) }),
          el('span', { class: 'k-prevc k-hvprev', 'aria-label': (si + 1) + 'セット目の前回 ' + prevCellHv(pv, si), text: prevCellHv(pv, si) }),
          wi, ri, pen]);
        else srow = el('div', { class: 'k-setrow', style: 'background:' + blkBg + ';' }, [
          el('span', { class: 'k-setno', style: 'color:var(--k-sub);font-size:15px;font-weight:700;text-align:center;', text: String(si + 1) }),
          el('span', { class: 'k-prevc', 'aria-label': (si + 1) + 'セット目の前回 ' + prevCell(pv, si), text: prevCell(pv, si) }),
          wi, ri, pen]);   // 設計55：× を隣に置かない（セットを消すのは左へ滑らせる・設計79）
        sw = swWrap(srow, 'k-setsw');   // 設計79：セットの行を左へ滑らせて消す
        sw.setAttribute('data-si', String(si)); sw.setAttribute('data-ei', String(ei));   // 設計81：ページには種目の包みが無い＝セットの包みが種目の位置も持つ
        blk.appendChild(sw);
        if (fudaOn()) {   // 設計104：セットの行とその下の札の段が置き場（同じセット）
          sw.classList.add('k-fz'); sw._fz = { k: 's', it: it, s: s };
          if (s.fr && s.fr.length) { var fzs = fudaZone({ k: 's', it: it, s: s }, 'k-fzs', '', s.fr); fzs.setAttribute('data-ei', String(ei)); fzs.setAttribute('data-si', String(si)); blk.appendChild(fzs); }
        }
        //   印（補助・ドロップ・無理やり）はセットの行の真下に小さく＝✎ を閉じていても分かる（設計38 §5-4）
        var mk = marksOf(s);
        if (mk) blk.appendChild(el('div', { class: 'k-marks', text: mk }));
        //   設計49 §7-6：AI の要確認から入ったセットの出所の印（保存する直前まで出す・保存の payload には入らない＝buildPayload は許可した鍵だけ）
        //   設計50：種目名を変えた AI の数字は srcRenamed（src が無くても印を出す）
        if ((s.src && AI_SRC_TEXT[s.src]) || s.srcRenamed === true) blk.appendChild(el('div', { class: 'k-aisrc k-aisrc-' + (s.src && AI_SRC_TEXT[s.src] ? s.src : 'renamed'), style: 'font-size:12px;font-weight:700;' + (s.src === 'nobasis' ? 'color:var(--k-warn);' : 'color:#8a6d00;'), text: (s.src && AI_SRC_TEXT[s.src] ? AI_SRC_TEXT[s.src] : 'AIの数字') + (s.srcEdited ? '（直した）' : '') + (s.srcRenamed === true ? '（種目名を変更）' : '') }));
        //   セットのメモ（✎ で開く・入っていれば開いたまま）。痛み・診断は書かない（注意すること へ）
        if (s.memoOpen === true) {   // 設計93：✎ の中（書いてあっても閉じたまま＝1行の背を約50px に）
          var mi = el('input', { type: 'text', maxlength: '200', placeholder: SET_MEMO_PH, 'aria-label': (si + 1) + 'セット目のメモ（200字まで）', 'data-memo': ei + ':' + si, enterkeyhint: 'done', autocomplete: 'off' });
          if (s.note) mi.value = s.note;
          mi.oninput = function () { s.note = mi.value; delete s.nq; delete s.fr; save(); };
          mi.onkeydown = function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); mi.blur(); } };
          //   2026-12-04d 案A：入力1行＋補助・無理やり・ドロップ＋の1行だけ（定型のボタン・欄の下の注意書きはやめ、注意は placeholder に・I55）
          //   ★お客様に見えるとき（setNoteMember）だけ「お客様に見えます」＋? を残す（誰が読むかの印＝設計78）
          blk.appendChild(el('div', { class: 'k-setnote' }, [mi,
            cur.setNoteMember === true ? noteHint() : null,
            extPanel(it, s, ei, si)]));   // 2026-12-03 オーナー：✎ の中に「このセットを消す」は置かない＝セットの行を左へ滑らせて消す（最後の1セットは種目ごと・設計79）
        }
      });
      //   セットを足す＝直前のセットを複製（設計78：写した値は消さなければ保存される）
      var addBtn = el('button', { type: 'button', class: HV ? 'k-addset k-hvadd' : 'k-addset', style: HV ? '' : 'flex:1;min-width:0;width:auto;margin-top:0;', text: HV ? '＋ セット追加' : '＋ セット', 'aria-label': 'セットを足す（前のセットを複製）', onclick: function () {
        if (HV) tapFx(addBtn);   // 設計97：押したら震え・色を一瞬
        if (totalSets(D.items) >= TR_TOTAL) { window.alert('1回の記録は合計60セットまでです。'); return; }
        if (it.sets.length >= 10) { window.alert('1種目10セットまでです。'); return; }
        var last = it.sets[it.sets.length - 1] || { w: '', r: '' };
        var ns = { w: last.w, r: last.r };
        //   設計67：数字の無い種目にセットを足したら、種目のメモは1セット目のメモへ移す（数字のある種目は種目のメモを持たない＝黙って捨てない）
        if (!it.sets.length && String(it.note || '').trim() && !exNoteAllOk()) { ns.note = String(it.note).trim().slice(0, 200); if (it.nq) ns.nq = 1; if (it.fr) ns.fr = it.fr; delete it.note; delete it.nq; delete it.fr; }   // 設計103：未確認の印も一緒に移す・設計104：Worker が受けるなら種目のメモのまま
        it.sets.push(ns); save(); draw();
      } });
      //   休憩の秒数はこの種目に覚える。★設計55：「＋ セット」と同じ行に置く（終了音は上部に1つ）。タイマーなしなら秒数は出さない
      var rs = null;
      if (HV) addBtn.onpointerdown = function () { pressFlash(addBtn); };
      if (!HV && rOn()) {
        rs = el('select', { 'data-nodirty': '1', 'aria-label': it.exercise + 'の休憩の秒数', style: 'flex:none;min-height:44px;border:1px solid #8692a6;border-radius:8px;padding:0 8px;font-size:16px;background:#fff;' });
        REST_CHOICES.forEach(function (v) { var o = el('option', { value: String(v), text: '休憩 ' + v + '秒' }); if (v === restSecondsFor(it.exercise)) o.selected = true; rs.appendChild(o); });
        rs.onchange = function () { setRestSecondsFor(it.exercise, rs.value); };
      }
      if (HV) blk.appendChild(el('div', { class: 'k-addrow' }, [addBtn]));   // 設計97：幅いっぱい・46・灰の面（休憩の秒は上のチップ）
      else blk.appendChild(el('div', { class: 'k-addrow', style: 'display:flex;align-items:stretch;gap:8px;margin-top:4px;' }, [addBtn, rs]));
      return placed;
    }
    //   ---- 設計93 案1：前回の列。同じ名前の種目が前の回に2つ（ord が2つ）なら、今の回でその名前が何番目か（j）と同じ段
    //     返す値：{ st: 'ok'|'none'|'loading'|'fail', sets: [セット]|null }。★読めない・読み込み中を「無い（—）」と言わない（§0）
    function prevSetsFor(it) {
      var p = prevOfExercise(sessions, it.exercise, D.sessionDate);
      if (!p) { var pw = prevWin[D.sessionDate]; return { st: pw === 'loading' ? 'loading' : pw === 'fail' ? 'fail' : 'none', sets: null }; }
      var bySet = function (a, b) { return a.set_no - b.set_no; };
      if (p.groups) {
        var j = 0, k = D.items.indexOf(it);
        for (var q = 0; q < k; q++) if (D.items[q].exercise === it.exercise) j++;
        var g = p.groups[j];
        return { st: 'ok', d: p.s.session_date, sets: g ? g.sets.slice().sort(bySet) : [] };
      }
      return { st: 'ok', d: p.s.session_date, sets: p.sets.slice().sort(bySet) };
    }
    //   設計94：列の見出し「前回 12/3」。前回が無い・読み込み中・読めないときは「前回」だけ（日付を作らない＝§0）
    function prevHead(it) { var pv = prevSetsFor(it); return pv.st === 'ok' && pv.d ? '前回 ' + md(pv.d) : '前回'; }
    function prevCell(pv, si) {
      if (pv.st === 'loading') return '…';
      if (pv.st === 'fail') return '?';
      var x = pv.sets ? pv.sets[si] : null;
      if (!x) return '—';
      return (isBw(x.weight_kg) ? '自重' : String(Number(x.weight_kg))) + '×' + x.reps + (x.assist_reps != null ? '+' + x.assist_reps : '');   // 設計94：補助は値へ（12×15+5）
    }
    //   設計97：前回は「50kg × 5」（自重は「自重 × 5」・補助は +5）。読み込み中・読めない・無いは今どおり（…／?／—＝§0）
    function prevCellHv(pv, si) {
      if (pv.st === 'loading') return '…';
      if (pv.st === 'fail') return '?';
      var x = pv.sets ? pv.sets[si] : null;
      if (!x) return '—';
      return (isBw(x.weight_kg) ? '自重' : String(Number(x.weight_kg)) + 'kg') + ' × ' + x.reps + (x.assist_reps != null ? '+' + x.assist_reps : '');
    }
    //   ---- 設計38：補助・無理やり・ドロップ（設計78：実施（数字なし）・全部✓ の印はやめた）
    function hasExt(s) { return String(s.assist == null ? '' : s.assist).trim() !== '' || s.forced === true || (Array.isArray(s.drops) && s.drops.length > 0); }
    function dLabel(w) { return (w === '' || w == null) ? '自重' : wLabel(w); }
    function marksOf(s) {   // 「＋補助5」「ドロップ 自重 × 10」「無理」（→ は使わない・2026-11-27）
      var out = [], a = String(s.assist == null ? '' : s.assist).trim();
      if (a) out.push('＋補助' + a);
      (Array.isArray(s.drops) ? s.drops : []).forEach(function (d) { var da = String(d.assist == null ? '' : d.assist).trim(); out.push('ドロップ ' + dLabel(d.w) + ' × ' + (hasR(d) ? d.r : '？') + (da ? '＋補助' + da : '') + (d.forced === true ? '（無理）' : '')); });
      if (s.forced === true) out.push('無理');
      return out.join('　');
    }
    //   設計78：セットのメモ・種目のメモの欄の下。お客様に見える（Worker の setNoteMember が真）なら「お客様に見えます」＋［?］、そうでなければ今どおり健康の1行
    function noteHint() {
      if (cur.setNoteMember === true) {
        return helpRow(el('span', { class: 'k-notevis', style: 'font-size:12px;font-weight:700;color:var(--k-acc);', text: 'お客様に見えます' }),
          '見せたくないことは社内メモへ。痛み・診断・服薬はここに書かず「注意すること」へ（ここに書くとお客様に見えます）', 'k-notehelp');
      }
      return el('div', { class: 'k-sub', style: 'margin-top:4px;color:var(--k-warn);', text: '痛み・診断・服薬はここに書かず「注意すること」へ' });
    }
    //   ✎ の欄の補助・無理やり・ドロップ。33 のときだけ出す（I68）。33 でなくても印が入っていれば外せるように出す
    function extPanel(it, s, ei, si) {
      if (!(extOk() || hasExt(s))) return null;
      var n = si + 1;
      var ai = numInput(s.assist == null ? '' : s.assist, '回', n + 'セット目の補助の回数', function (v) { s.assist = v; if (!v) delete s.assist; });
      ai.onchange = function () { draw(); }; ai._kpObj = s; ai._kpF = 'a';
      var fz = el('button', { type: 'button', class: 'k-rtg', 'aria-pressed': s.forced === true ? 'true' : 'false', 'aria-label': n + 'セット目を無理やりにする', text: '無理やり', onclick: function () {
        if (s.forced === true) delete s.forced; else s.forced = true; save(); draw();
      } });
      //   2026-12-04d 案A：［補助 ＿回］［無理やり］［ドロップ＋］を1行に（「数え方」の行はやめた）。足したドロップの段はこの行の下
      var row = el('div', { class: 'k-extrow k-extone' }, [el('span', { style: 'font-size:13px;', text: '補助' }), ai, el('span', { style: 'font-size:13px;', text: '回' }), fz]);
      var box = el('div', { class: 'k-extpanel', style: 'margin-top:8px;' }, [row]);
      (Array.isArray(s.drops) ? s.drops : []).forEach(function (d, k) {
        var lb = n + 'セット目のドロップ' + (k + 1) + '段目の';
        var wi = numInput(d.w, 'kg', lb + '重量', function (v) { d.w = v; }); wi.onchange = function () { draw(); }; wi._kpObj = d; wi._kpF = 'w';
        var ri = numInput(d.r, '回', lb + '回数', function (v) { d.r = v; }); ri.onchange = function () { draw(); }; ri._kpObj = d; ri._kpF = 'r';
        var dai = numInput(d.assist == null ? '' : d.assist, '回', lb + '補助', function (v) { d.assist = v; if (!v) delete d.assist; }); dai.setAttribute('placeholder', '補助'); dai.onchange = function () { draw(); }; dai._kpObj = d; dai._kpF = 'a';
        box.appendChild(el('div', { class: 'k-setrow k-droprow' }, [el('span', { style: 'color:var(--k-sub);text-align:center;', text: '→' }), wi, ri, dai,
          el('button', { type: 'button', 'aria-label': lb.replace(/の$/, '') + 'を消す', style: 'min-width:44px;min-height:44px;border:none;background:transparent;color:var(--k-warn);font-size:16px;', text: '×', onclick: function () {
            s.drops.splice(k, 1); if (!s.drops.length) delete s.drops; save(); draw();
          } })]));
      });
      if (!s.drops || s.drops.length < DROPS_MAX) row.appendChild(el('button', { type: 'button', class: 'k-dropadd', text: 'ドロップ＋', 'aria-label': n + 'セット目にドロップを足す', onclick: function () {
        if (totalSets(D.items) >= TR_TOTAL) { window.alert('1回の記録は合計60セットまでです（ドロップも1つと数えます）。'); return; }
        if (!Array.isArray(s.drops)) s.drops = [];
        s.drops.push({ w: '', r: '' }); save(); draw();
      } }));
      return box;
    }
    function registeredEx(x) { return EXERCISES.indexOf(x) >= 0 || Object.prototype.hasOwnProperty.call(exMaster, x); }
    //   メモから「種目にする」で部位を選んだ名前：記録の画面で、選んだ部位を初期値にして登録の欄を出す（設計38 §5-2・I60）。
    //   ★取り込みの画面からは送らない。登録するか（全員の一覧に出すか）は今までどおりトレーナーが選ぶ
    var regBusy = false;
    //   設計80：新しい名前を部位を選んで足したら、その行で共有の一覧へ登録を送る（結果を待たない＝重さの欄の focus を奪わない）
    //     ★送っている間は it.regPend（下書きに残る）。成功＝描き直さない。失敗・結果が分からない・読み直した後（送っている途中で消えた）＝行の登録の欄（regPart）に回す
    var regFlight = [];
    function regSendNew(it, part, had) {
      var name = it.exercise, reqId = newReqId();
      it.regPend = part; it.regReq = reqId; save(); regFlight.push(it);
      function off() { var k = regFlight.indexOf(it); if (k >= 0) regFlight.splice(k, 1); }
      //   ★応答を当てるのは、このフォームがまだ画面にあり（離れた後の古い D で今の下書きを上書きしない・関門②）、同じ行・同じ名前・同じ送信番号のときだけ
      function mine() { return same() && c.isConnected && !edFrozen && D.items.indexOf(it) >= 0 && it.exercise === name && it.regReq === reqId; }
      function toCard(text, keepReq) {
        off();
        if (!had && exMaster[name] === part) delete exMaster[name];
        if (!mine()) return;   // 離れた・消した・切り替えた＝何もしない（下書きに残った regPend は次に開いたとき行の登録の欄になる）
        delete it.regPend; it.regPart = part; if (!keepReq) delete it.regReq;
        save();
        window.alert(text); draw();
      }
      kWrite('k_saveExercise', { name: name, part: part }, reqId, trTag()).then(function (w) {
        if (w && w.success) { off(); exMaster[name] = part; if (mine()) { delete it.regPend; delete it.regReq; save(); } return; }   // ★描き直さない（重さの欄の focus を奪わない）
        if (!w || w.code === 'BAD_RESPONSE') { toCard('「' + name + '」の部位の保存の結果を確かめられませんでした。行の「登録する」をもう一度押してください（二重にはなりません）。', true); return; }
        toCard('「' + name + '」の部位を保存できませんでした（' + (w.code === 'BAD_STATE' ? ERR.EX_LIMIT : errText(w)) + '）。今日の記録には足しました。', false);
      }, function () { toCard('「' + name + '」の部位の保存の結果を確かめられませんでした。行の「登録する」をもう一度押してください（二重にはなりません）。', true); });
    }
    function regCard(it) {
      var name = it.exercise, rp = it.regPart;
      var pp = el('div', { class: 'k-pills', role: 'radiogroup', 'aria-label': name + 'の部位', style: 'gap:6px;margin-top:6px;' });
      PART_KEYS.forEach(function (pk) {
        pp.appendChild(el('button', { type: 'button', role: 'radio', class: 'k-pill' + (rp === pk[0] ? ' on' : ''), 'aria-checked': rp === pk[0] ? 'true' : 'false', 'data-part': pk[0], text: pk[1], onclick: function () { it.regPart = pk[0]; delete it.regReq; save(); draw(); } }));
      });
      var rb = el('button', { type: 'button', class: 'k-btn out small k-exreg', text: regBusy ? '送信中…' : label(PART_KEYS, rp) + 'で登録する', onclick: function () {
        if (regBusy) return;
        regBusy = true; draw();
        var reqId = it.regReq || (it.regReq = newReqId()); save();
        kWrite('k_saveExercise', { name: name, part: rp }, reqId, trTag()).then(function (w) {
          regBusy = false;
          if (w && w.success) { exMaster[name] = rp; delete it.regPart; delete it.regReq; save(); if (same()) draw(); return; }
          if (!w || w.code === 'BAD_RESPONSE') { if (same()) { window.alert('部位の保存の結果を確かめられませんでした。もう一度「登録する」を押してください（二重にはなりません）。'); draw(); } return; }
          delete it.regReq; save();
          if (same()) { window.alert('部位を保存できませんでした（' + (w.code === 'BAD_STATE' ? ERR.EX_LIMIT : errText(w)) + '）。今日の記録には足せます。'); draw(); }
        }, function () { regBusy = false; if (same()) draw(); });
      } });
      if (regBusy) rb.disabled = true;
      return el('div', { class: 'k-card k-exunreg', 'data-name': name, style: 'margin:0 0 8px;display:flex;flex-direction:column;gap:6px;' }, [
        helpRow(el('div', { style: 'font-weight:700;', text: '「' + name + '」は共有の一覧にありません' }), '部位を選んで登録すると、全トレーナー・全お客様の一覧に出ます（登録しなくても今日の記録には足せます）。', 'k-reghelp'),
        pp, el('div', { class: 'k-grid2' }, [rb, el('button', { type: 'button', class: 'k-btn out small', text: '登録しない', onclick: function () { delete it.regPart; delete it.regReq; save(); draw(); } })]),
        el('div', { class: 'k-note-hint', style: 'margin:0;', text: '種目名に痛み・診断・服薬が入っていたら登録しない（「注意すること」へ）' })]);
    }
    function focusMemo(ei, si) { var m = view().querySelector('input[data-memo="' + ei + ':' + si + '"]'); if (m) { try { m.focus(); } catch (e) {} } }
    function addExercises(names) {   // 足したもの（同じオブジェクト）を返す
      var pushed = [];
      names.forEach(function (ex) {
        if (D.items.length >= 20 || totalSets(D.items) >= TR_TOTAL) return;
        var p = prevOfExercise(sessions, ex, D.sessionDate);
        var first = { w: '', r: '' };
        //   前回の回の、その名前の全 ord の本セットのうち、無理やりでない最大（無ければ空・設計38 §6-1）
        var top = p ? p.sets.filter(function (x) { return x.forced !== true; }).sort(function (a, b) { return b.weight_kg - a.weight_kg || b.reps - a.reps; })[0] : null;
        if (top) first = { w: isBw(top.weight_kg) ? '' : top.weight_kg, r: top.reps };
        var it0 = { exercise: ex, sets: [first] };
        D.items.push(it0); pushed.push(it0);
      });
      if (!pushed.length) return pushed;   // 上限（20種目・60セット）＝何も変えない
      save(); draw();   // 設計81：開くのは呼んだ側（focusItem＝足した種目のページ）。ここでは D.openEi を触らない
      return pushed;
    }
    var addExBtn = el('button', { type: 'button', class: 'k-btn out k-addopen', text: '＋ 種目を足す', 'aria-expanded': 'false', onclick: function () { openAdd(null); } });
    c.appendChild(addExBtn);
    //   ---- 設計80：種目を足す（全画面のシート・案B）。押したら足す・続けて足す・閉じたら足した種目の重さの欄へ
    //     ★focus は押した click の中で同期して行う（iPhone で数字のキーパッドを出す条件。setTimeout・Promise を挟まない）
    function focusItem(it) {
      var ei = D.items.indexOf(it); if (ei < 0) return;
      if (HV) {   // 設計97 関門①重2：ページを開かず、その種目の包みを見える所へ送り、同じ click の中で1セット目の重さに focus
        draw();
        var hw = list.querySelector('.k-hvsw[data-ei="' + ei + '"]');
        if (hw) { try { hw.scrollIntoView({ block: 'start' }); } catch (e) {} }
        var hi = hw && hw.querySelector('input[aria-label="1セット目の重量"]');
        if (hi) { try { hi.focus(); } catch (e) {} }
        return;
      }
      if (D.openEi !== ei) showPage(ei, 'add'); else draw();   // 設計81：足した種目のページを開く（セットのちょい見せは出さない）
      var inp = pageBox.querySelector('input[aria-label="1セット目の重量"]');
      if (inp) { try { inp.focus(); } catch (e) {} }   // ★同じ click の中で同期して（iPhone の数字のキーパッドの条件）
    }
    function openAdd(restore) {
      if (sending || D.pending || edFrozen || !cur.root) return;
      closeSheet(); hideUndo(); gripCancel();
      if (swp) { swp = null; swOff(); }   // 滑らせている途中の行は捨てる
      var cont = false, addedItems = [];
      var contIn = el('input', { type: 'checkbox', class: 'k-addcont', 'data-nodirty': '1', 'aria-label': '続けて足す' });
      contIn.onchange = function () { cont = contIn.checked === true; drawHead(); };
      var doneBtn = el('button', { type: 'button', class: 'k-adddone', 'data-nodirty': '1', text: '完了', onclick: finish });
      var limitBox = el('div', { class: 'k-addlimit', role: 'status', 'aria-live': 'polite' });
      function drawHead() { doneBtn.style.display = cont && addedItems.length ? '' : 'none'; }
      function firstLive() { for (var i = 0; i < addedItems.length; i++) if (D.items.indexOf(addedItems[i]) >= 0) return addedItems[i]; return null; }
      function finish() { var first = firstLive(); closeSheet(); if (first) focusItem(first); }   // ［完了］・× ：設計81＝最初に足した（残っている）種目のページを開いて重さの欄へ
      var pk = exercisePicker(sessions, null, cid, restore, trTag, { full: true,
        onPick: function (name, newPart) {   // newPart：一覧に無い名前を部位を選んで足した
          limitBox.textContent = '';
          var had = Object.prototype.hasOwnProperty.call(exMaster, name);
          if (newPart && !had) exMaster[name] = newPart;   // 足した行の部位の印を選んだ部位に（登録に失敗したら戻す）
          var its = addExercises([name]);
          if (!its.length) { if (newPart && !had) delete exMaster[name]; limitBox.textContent = '1回の記録は20種目・60セットまでです。'; return false; }   // ★閉じずに理由を出す
          addedItems.push(its[0]);
          if (!cont) { closeSheet(); focusItem(its[0]); } else drawHead();
          //   設計96：足したときは元に戻すを出さない（消したときだけ）
          if (newPart) regSendNew(its[0], newPart, had);   // ★focus の後（送るのは非同期・描き直さない）
          return true;
        } });
      var head = el('div', { class: 'k-addhead' }, [
        el('div', { class: 'k-addtitle', text: '種目を足す' }),
        el('label', { class: 'k-addtog' }, [contIn, el('span', { text: '続けて足す' })]),
        doneBtn,
        el('button', { type: 'button', class: 'k-sheetx k-addx', 'aria-label': '閉じる', 'data-nodirty': '1', text: '×', onclick: finish })]);
      drawHead();
      var box = el('div', { class: 'k-sheetbox k-full', role: 'dialog', 'aria-label': '種目を足す' }, [head, limitBox, pk]);
      sheet = el('div', { class: 'k-sheet k-addsheet', 'data-nodirty': '1' }, [box]);
      cur.root.appendChild(sheet);
      cur.root.classList.add('k-sheeton');   // 後ろの記録の画面を動かさない
      addExBtn.setAttribute('aria-expanded', 'true');
      cur.sheetPlace = placeSheet; placeSheet();
    }
    var moreBox = el('div', { class: 'k-more' });
    var micSlot = el('span', { class: 'k-micslot', style: 'display:flex;margin-left:auto;' });   // 設計94：メモの見出しの右（drawStart が入れる）   // 設計56：種目が1件以上のとき「＋ 種目を足す」の下（種目の欄はその間に開く）
    function impLabel() { return IMP_NAME + (airHas ? '（振り分けの途中あり）' : ''); }   // 設計83：呼び名は1つ
    function drawStart() {
      if (EDIT) { startBox.innerHTML = ''; moreBox.innerHTML = ''; micSlot.innerHTML = ''; addExBtn.style.display = ''; return; }   // 直す画面：写す・取り込み・AI は今日の下書きに書く＝出さない（I87）
      var empty = !D.items.length;
      startBox.innerHTML = ''; moreBox.innerHTML = ''; micSlot.innerHTML = '';
      addExBtn.style.display = empty ? 'none' : '';   // 0件のときは「手動で入れる」が同じ役（設計80：どちらも全画面のシートを開く）
      if (empty) {
        startBox.appendChild(el('div', { class: 'k-h', style: 'margin:4px 0 8px;', text: 'どう始めますか？' }));
        var pb = el('button', { type: 'button', class: 'k-btn k-startbtn k-pickgo', style: 'min-height:52px;margin:0 0 8px;', text: hasPast ? '前回の記録から' : '前回の記録から（過去の記録がありません）', onclick: function () { trPickSub(sessions); } });
        if (!hasPast) pb.disabled = true;
        startBox.appendChild(pb);
        if (extOk()) startBox.appendChild(el('button', { type: 'button', class: 'k-btn k-startbtn k-impgo', style: 'min-height:52px;margin:0 0 8px;', text: impLabel(true), onclick: function () { trImportSub(sessions); } }));
        startBox.appendChild(el('button', { type: 'button', class: 'k-btn out k-startbtn k-manualgo', style: 'min-height:52px;margin:0 0 12px;', text: '手動で入れる', onclick: function () { openAdd(null); } }));   // 設計80：開いた直後はキーボードを出さない
        return;
      }
      //   2026-11-25 オーナー：1件以上のときは「＋ 種目を足す」だけ（下の追加の取り込み・前回から写すは出さない）。取り込みは上書きせず足す＝設計38 のまま
      //   設計94：1件以上の取り込みの入口はメモのカードの見出しの右（小さく・44px 以上）。0件は上の始め方の3つにある＝メモの見出しには出さない
      if (extOk()) micSlot.appendChild(el('button', { type: 'button', class: 'k-impgo k-voicelog', 'data-nodirty': '1',
        style: 'flex:none;min-height:44px;margin:0;padding:0 10px;border:0;background:none;font-family:inherit;',   // 設計95：見た目のチップは .k-quiet の疑似要素（押せる高さ44px のまま）
        text: '🎤 ' + impLabel(), onclick: function () { trImportSub(sessions); } }));
    }
    c.appendChild(moreBox);
    //   設計97：［⚙ 設定｜入力を破棄］（半分ずつ・灰の面・破棄は赤い文字）。⚙ を開いたときの切り替えの行はその下。直す画面は ⚙ だけ
    var hvFoot = HV ? el('div', { class: 'k-hvfoot' }, [gearBtn]) : null;
    if (HV) { c.appendChild(hvFoot); c.appendChild(restRow); }
    //   設計58：直す画面には社内メモ・お客様に見える欄を出さない（作るだけで画面に置かない＝c をいったん外の箱に向ける）
    var cMain = c; if (EDIT) c = el('div');
    //   指導メモ（2026-11-05 モック K3：セッション中にそのまま書く）。社内メモ＝既存の指導メモ（k_addNote）にそのまま残す
    //   ★書きかけは記録の下書き（D.memo）に残す＝セットと同じく画面を離れても消えない。「お客様へ」は第2弾（保存先を作る）
    if (!D.memoReqId) D.memoReqId = newReqId();
    if (D.memoTag == null) D.memoTag = 'training';
    //   設計83（案B・2026-12-04 オーナー決定）：社内メモとお客様に見える欄を「メモ」カード1枚に・タブ［社内｜お客様へ（見えます）］で切り替え。
    //     ★保存の形・書く先・送信は変えない（隠すものは DOM に残して hidden で表示だけ消す＝oninput・下書き・取り込みの末尾に足す処理は今のまま）
    //     ★タブは描くたびに「社内」から（お客様へを覚えない＝社内のつもりでお客様に見える欄へ書く取り違えを起こさない側へ倒す）
    //     ★開いていないタブに中身があれば、そのタブに「入力あり」（お客様へは message・todo のどれか・tags のどれか）
    var memoTa = el('textarea', { rows: '3', maxlength: String(NOTE_MAX), 'aria-label': '社内メモ', placeholder: MEMO_PH_INT, 'data-nodirty': '1', class: 'k-memo' });
    memoTa.value = D.memo || '';
    memoTa.oninput = function () { D.memo = memoTa.value; save(); drawMemoTabs(); };
    var memoTags = el('div', { class: 'k-pills', style: 'gap:6px;' });
    function drawMemoTags() {
      memoTags.innerHTML = '';
      TAGS.filter(function (t) { return t[0] !== 'body'; }).forEach(function (t) {
        memoTags.appendChild(el('button', { type: 'button', class: 'k-pill' + (D.memoTag === t[0] ? ' on' : ''), 'aria-pressed': D.memoTag === t[0] ? 'true' : 'false', text: t[1], onclick: function () { D.memoTag = D.memoTag === t[0] ? '' : t[0]; save(); drawMemoTags(); } }));
      });
    }
    drawMemoTags();
    //   お客様に見える欄（設計35 C2）：お客様へ・次回までに（3つ）・日のタグ。★保存するとお客様の画面にそのまま出る（下書き・公開の2段は設けない＝オーナー判断）
    //   書きかけは記録の下書き（D.member）に残す。送るのは「保存する」の1回（セットがあれば k_addTraining に同梱・無ければ k_saveMemberNote）
    if (!D.member || typeof D.member !== 'object') D.member = { message: '', todo: ['', '', ''], tags: [] };
    if (!Array.isArray(D.member.todo)) D.member.todo = ['', '', ''];
    while (D.member.todo.length < MEMBER_MAX.todo) D.member.todo.push('');
    if (!Array.isArray(D.member.tags)) D.member.tags = [];
    if (!D.mReqId) D.mReqId = newReqId();
    var mTa = el('textarea', { rows: '3', maxlength: String(MEMBER_MAX.message), 'aria-label': 'お客様へ', placeholder: MEMO_PH_MEM, 'data-nodirty': '1', class: 'k-memo' });
    mTa.value = D.member.message || '';
    var mCount = el('div', { class: 'k-sub k-mcount', style: 'text-align:right;' });
    //   設計83：字数は上限の8割を超えたときだけ（maxlength で切れるのは今どおり）
    function drawCount() { var n = mTa.value.length; mCount.textContent = String(n) + '／' + MEMBER_MAX.message + '字'; mCount.hidden = n <= Math.floor(MEMBER_MAX.message * 0.8); mCount.style.display = mCount.hidden ? 'none' : ''; }
    mTa.oninput = function () { D.member.message = mTa.value; drawCount(); save(); drawMemoTabs(); };
    drawCount();
    //   設計83：次回までには1欄目だけ。2・3欄目は中身があれば出す（取り込みが末尾に足したものも描き直しで出る）。［＋ 次回までにを足す（あと n つ）］で1つずつ
    var todoBox = el('div', { style: 'display:flex;flex-direction:column;gap:6px;' });
    var todoIns = [], todoShown = 1;
    D.member.todo.slice(0, MEMBER_MAX.todo).forEach(function (v, i) {
      var ti = el('input', { type: 'text', maxlength: String(MEMBER_MAX.todoLen), 'aria-label': '次回までに ' + (i + 1) + 'つ目', placeholder: i === 0 ? '次回までに（例：股関節のストレッチ 2分）' : '', 'data-nodirty': '1', enterkeyhint: 'next', autocomplete: 'off', class: 'k-todoin',
        style: 'box-sizing:border-box;width:100%;min-height:44px;border:1px solid #8692a6;border-radius:10px;padding:0 10px;font-size:16px;background:#fff;color:var(--k-ink);font-family:inherit;' });
      ti.value = v || '';
      if (String(v || '').trim()) todoShown = Math.max(todoShown, i + 1);
      ti.oninput = function () { D.member.todo[i] = ti.value; save(); drawMemoTabs(); };
      todoIns.push(ti);
      todoBox.appendChild(ti);
    });
    var todoAdd = el('button', { type: 'button', class: 'k-link k-todoadd', 'data-nodirty': '1', style: 'align-self:flex-start;padding:0 2px;', onclick: function () {
      if (todoShown >= todoIns.length) return;
      todoShown++; drawTodo();
      try { todoIns[todoShown - 1].focus(); } catch (eF) {}
    } });
    function drawTodo() {
      todoIns.forEach(function (ti, i) { var hid = i >= todoShown; ti.hidden = hid; ti.style.display = hid ? 'none' : ''; });
      var left = todoIns.length - todoShown;
      todoAdd.textContent = '＋ 次回までにを足す（あと' + left + 'つ）';
      todoAdd.hidden = left <= 0; todoAdd.style.display = left <= 0 ? 'none' : '';
    }
    drawTodo();
    //   設計83：日のタグは畳む。行に選んだタグの名前と［選ぶ ›］／開いたら［閉じる］
    var dayTags = el('div', { class: 'k-pills k-daytags', style: 'gap:6px;' });
    var dayOpen = false;
    var dayPicked = el('span', { class: 'k-sub k-daypicked', style: 'flex:1;min-width:0;text-align:right;' });
    var dayBtn = el('button', { type: 'button', class: 'k-pill k-daytog', 'data-nodirty': '1', 'aria-expanded': 'false', onclick: function () { dayOpen = !dayOpen; drawDayOpen(); } });
    function drawDayOpen() {
      dayTags.hidden = !dayOpen; dayTags.style.display = dayOpen ? '' : 'none';
      dayBtn.textContent = dayOpen ? '閉じる' : '選ぶ ›'; dayBtn.setAttribute('aria-expanded', dayOpen ? 'true' : 'false');
      dayPicked.textContent = D.member.tags.join('・');
    }
    function drawDayTags() {
      dayTags.innerHTML = '';
      DAY_TAGS.forEach(function (tg) {
        var onTag = D.member.tags.indexOf(tg) >= 0;
        dayTags.appendChild(el('button', { type: 'button', class: 'k-pill' + (onTag ? ' on' : ''), 'aria-pressed': onTag ? 'true' : 'false', text: tg, onclick: function () {
          var k = D.member.tags.indexOf(tg);
          if (k >= 0) D.member.tags.splice(k, 1);
          else { if (D.member.tags.length >= MEMBER_MAX.tags) { window.alert('日のタグは' + MEMBER_MAX.tags + 'つまでです。'); return; } D.member.tags.push(tg); }
          save(); drawDayTags(); drawDayOpen(); drawMemoTabs();
        } }));
      });
    }
    drawDayTags(); drawDayOpen();
    //   ★社内＝灰・お客様＝ネイビーの淡（設計35 C2）。見た目で取り違えないように色を分ける
    var pInt = el('div', { class: 'k-card k-internal', role: 'tabpanel', 'aria-label': '社内', style: 'display:flex;flex-direction:column;gap:8px;background:#f0f3f7;border-color:#e3e8ee;box-shadow:none;padding:10px;margin:0;' }, [memoTa, memoTags]);
    var pMem = el('div', { class: 'k-card k-member', role: 'tabpanel', 'aria-label': 'お客様へ（見えます）', style: 'display:flex;flex-direction:column;gap:8px;background:#edf2fb;border-color:#d2ddf0;padding:10px;margin:0;' }, [mTa,
      //   設計83 関門③（2026-12-04 オーナー決定）：お客様へのタブの中だけ、欄の真下に常に見える1行（社内のタブには出さない）
      el('div', { class: 'k-sub k-memwarn', style: 'margin:0;font-size:12px;color:var(--k-warn);', text: MEM_WARN }), mCount, todoBox, todoAdd,
      el('div', { class: 'k-qrow k-dayrow2', style: 'gap:8px;' }, [el('span', { style: 'flex:none;font-size:13px;font-weight:700;color:var(--k-acc);', text: '日のタグ' }), dayPicked, dayBtn]), dayTags]);
    var memoTab = 'int';
    var tInt = el('button', { type: 'button', role: 'tab', class: 'k-mtab', 'data-tab': 'int', 'data-nodirty': '1', onclick: function () { memoTab = 'int'; drawMemoTabs(); } });
    var tMem = el('button', { type: 'button', role: 'tab', class: 'k-mtab mem', 'data-tab': 'mem', 'data-nodirty': '1', onclick: function () { memoTab = 'mem'; drawMemoTabs(); } });
    function memberHas() { var m = D.member; return !!(String(m.message || '').trim() || m.todo.some(function (x) { return String(x || '').trim(); }) || m.tags.length); }
    function tabLabel(b, text, has) {
      b.innerHTML = '';
      b.appendChild(el('span', { text: text }));
      if (has) b.appendChild(el('span', { class: 'k-mtabdot', text: '入力あり' }));
    }
    function drawMemoTabs() {
      var onI = memoTab === 'int';
      tabLabel(tInt, '社内', !onI && !!String(D.memo || '').trim());
      tabLabel(tMem, 'お客様へ（見えます）', onI && memberHas());
      tInt.classList.toggle('on', onI); tMem.classList.toggle('on', !onI);
      tInt.setAttribute('aria-selected', onI ? 'true' : 'false'); tMem.setAttribute('aria-selected', onI ? 'false' : 'true');
      pInt.hidden = !onI; pInt.style.display = onI ? 'flex' : 'none';
      pMem.hidden = onI; pMem.style.display = onI ? 'none' : 'flex';
    }
    drawMemoTabs();
    c.appendChild(el('div', { class: 'k-card k-memocard k-quiet', style: 'display:flex;flex-direction:column;gap:8px;' }, [   // 設計95：下げて控えめに（.k-quiet）
      (function () { var hr = helpRow(el('div', { style: 'font-size:15px;font-weight:700;', text: 'メモ' }), MEMO_HELP_TEXT, 'k-memohelp'); var q = hr.querySelector('.k-qrow'); if (q) { q.style.display = 'flex'; q.style.alignItems = 'center'; q.style.gap = '6px'; q.appendChild(micSlot); } return hr; })(),   // 設計94：見出しの右に取り込み
      el('div', { class: 'k-mtabs', role: 'tablist', 'aria-label': 'メモ' }, [tInt, tMem]),
      pInt, pMem]));
    c = cMain;   // 設計58：ここから先は画面に置く
    //   指導メモを送る。★結果が確定するまで、本文と送信番号を記録の下書き（D.memoPending）に残す（関門② High×3）
    //     ・結果が分からない（通信切れ・応答が読めない）＝同じ送信番号で「同じ内容で送り直す」＝二重にならない
    //     ・送信中に別のお客様を開いても、元のお客様の下書きに残る（鍵は開いた時点で固定）
    //     ・ログインが古いときは記録の下書きとして退避（お客様の番号を固定・別のお客様を開いていたら読み直さない）
    function submitMemo(date, body, trainingLine, memberSaved) {
      if (needReauthBeforeSend()) { save(); reauth({ kind: 'training', customerId: cid }).then(function (w) { if (w && w.code === 'STALE' && same()) window.alert(errText(w)); }); return; }   // send と同じ
      if (!D.memoPending) D.memoPending = { date: date, body: body, tag: schemaOk({ karteSchema: cur.trSchema }) ? (D.memoTag || '') : '', reqId: D.memoReqId, withTraining: !!trainingLine, memberSaved: !!memberSaved };
      var mp = D.memoPending;
      if (!save()) { window.alert('この端末に送信の控えを残せないため、指導メモを送りませんでした（ブラウザの保存領域を確かめてください）。'); return; }
      sending = true;
      saveBusy();   // 設計55：見出しの保存は c の外＝ここで止める
      function again() { if (same()) open(cid, cname, 'training', null, 'replace'); }
      function unknownMemo() { sending = false; if (same()) { window.alert('指導メモの保存の結果を確かめられませんでした。「同じ内容で送り直す」から送ってください。'); again(); } }
      kWrite('k_addNote', { customerId: cid, sessionDate: mp.date, tag: mp.tag, condition: '', body: mp.body, nextPlan: '' }, mp.reqId, { kind: 'training', customerId: cid }).then(function (w) {
        if (!w || w.code === 'BAD_RESPONSE' || w.code === 'STALE') { unknownMemo(); return; }
        sending = false;
        if (w.success) {
          //   お客様の欄が保存されずに残っている（古い Worker）＝その欄だけ下書きに残す
          if (memberOf(D.member)) { D.memoPending = null; D.memo = ''; D.memoReqId = newReqId(); save(); } else lsDel(draftKey);
          if (same()) doneScreen(trainingLine, true, mp.body, mp.date, !!mp.memberSaved);
          return;
        }
        //   はっきり断られた＝残っていない。本文は下書きに残したまま、次は新しい送信番号
        D.memoPending = null; D.memoReqId = newReqId(); save();
        if (same()) { window.alert('指導メモは保存できませんでした（' + errText(w) + '）。内容は残っています。もう一度「保存する」を押してください。'); again(); }
      }, unknownMemo);
    }
    //   設計55：送信中は保存のボタンを押せない（見出しの保存は c の外にあるため、c の中を止めるだけでは止まらない）
    //   設計55 関門②：記録の入力を離れる（保存の完了・保存中の案内に替える）ときは、種目の欄・帯・フォームの余白・位置合わせを外す
    function leaveForm() { closeSheet(); pgOff(); }   // 設計81：ページの印（k-pgmode）・ちょい見せ・端の受け口も外す（完了の画面を隠さない）   // 設計80：種目を足すシート・切り替えのシートを閉じる（後ろの画面の止めも外す）
    function saveBusy() { if (saveBtn) { saveBtn.textContent = '送信中…'; saveBtn.disabled = true; } }
    function doneScreen(trainingLine, memoSaved, memoBody, date, memberSaved) {
      if (saveBtn && saveBtn.classList.contains('k-hsave') && saveBtn.parentNode) saveBtn.parentNode.removeChild(saveBtn);   // 保存した後は見出しの保存を出さない
      leaveForm();
      c.innerHTML = '';
      c.appendChild(el('div', { class: 'k-h', text: '記録しました' }));
      if (trainingLine) c.appendChild(el('div', { style: 'font-size:14px;margin-bottom:4px;', text: trainingLine }));
      if (memberSaved) c.appendChild(el('div', { style: 'font-size:14px;margin-bottom:4px;', text: 'お客様に見える欄も保存しました（お客様の画面に出ます）' }));
      if (sumQ) c.appendChild(el('div', { class: 'k-sumdone', style: 'font-size:14px;margin-bottom:4px;', text: 'お客様に今日のまとめを送ります' }));   // 設計111
      if (memoSaved) c.appendChild(el('div', { style: 'font-size:14px;margin-bottom:8px;', text: '指導メモも保存しました' }));
      if (!memoBody) c.appendChild(el('button', { class: 'k-btn', text: '続けて指導メモを書く', onclick: function () { open(cid, cname, 'notes', { kind: 'note', data: { sessionDate: date, tag: 'training', condition: '', body: '', nextPlan: '' } }); } }));
      c.appendChild(el('button', { class: 'k-btn out', text: '記録の一覧を見る', onclick: function () { if (same()) open(cid, cname, 'training', null, 'replace'); } }));
    }


    function send(payload, reqId) {
      if (sending) return;   // ★連打・送信中の再保存を止める（関門②）
      hideUndo(); closeSheet();   // 設計79：送ったら元に戻す・切り替えの検索は捨てる
      //   ★古い Worker（版 32 未満）には送らない＝お客様の欄が session から切り離されない（Codex 関門②）。入力は下書きに残る
      if (!schemaOk({ karteSchema: cur.trSchema })) { window.alert(SCHEMA_MSG); return; }
      //   ★新しい鍵（doneOnly・assist・forced・drops）を使う保存は 33 以上のときだけ（設計38 I68）。確かめるのはここ1か所＝
      //     通常の保存・pending の固定 payload の送り直し・下書きの復元後・doneOnly だけ・drops だけ・ドロップの中の印だけ、のすべてがここを通る。
      //     判定は送る中身（payload）だけで行い、固定した時点の判定を使い回さない（古い Worker は新しい鍵を黙って捨てる＝F2）
      if (usesExt(payload) && !extOk()) { window.alert(EXT_SCHEMA_MSG); return; }
      //   ★送る直前に、トレーナー・顧客が下書きと同じかを確かめる（違えば送らない・下書きも消さない）
      if (!same() || D.tid !== tid || D.cid !== cid || payload.customerId !== cid) { window.alert('開いているお客様が変わったため送りませんでした。カルテを開き直してください。'); return; }
      //   ★トークンが古ければ送らずに取り直す（送信中の控えを固定する前＝送っていないのに「結果が分からない」にしない。入力は下書きに残っている）
      if (needReauthBeforeSend()) { save(); reauth({ kind: 'training', customerId: cid }).then(function (w) { if (w && w.code === 'STALE' && same()) window.alert(errText(w)); }); return; }
      D.pending = { payload: payload, reqId: reqId };
      //   ★送った中身を端末に固定できないなら送らない（送り直しで二重にしないための前提）
      if (!save()) { D.pending = null; window.alert('この端末に送信の控えを残せないため、送りませんでした（ブラウザの保存領域を確かめてください）。'); return; }
      sending = true;   // ★送信中はお客様の欄・メモも止める（送った後に書き足した分が、成功で下書きから消えないように）
      Array.prototype.forEach.call(c.querySelectorAll('button,input,select,textarea'), function (x) { x.disabled = true; });
      saveBusy();   // 設計55：見出しの保存は c の外＝ここで止める
      function back() { if (same()) open(cid, cname, 'training', null, 'replace'); }
      function unknown() { sending = false; if (same()) { window.alert('通信の結果を確かめられませんでした。「同じ内容で送り直す」から送ってください。'); back(); } }
      kWrite('k_addTraining', payload, reqId, { kind: 'training', customerId: cid }).then(function (w) {
        if (!w || w.code === 'BAD_RESPONSE') { unknown(); return; }
        sending = false;
        if (w.success) {
          sumQ = w.summary === 'queued';   // 設計111
          var memoBody = String(D.memo || '').trim();
          //   ★お客様の欄が書けたかは応答の mnoteId で確かめる（古い Worker は member を黙って捨てて success を返す）
          var memberSent = !!payload.member && !!w.mnoteId, memberLost = !!payload.member && !w.mnoteId;
          //   ★お客様の欄はセットと同じ1回で書けた＝セットと同じ時点で下書きから消す（設計35 改訂1-2）。書けていなければ欄は下書きに残す
          if (!memberLost) { D.member = null; }
          D.mReqId = newReqId();
          //   ★メモがあるなら下書きは消さない：セットだけを外し、メモは送信待ちとして残す（別のお客様を開いていても元のお客様の下書きに残る）
          if (memoBody) { D.items = []; D.pending = null; D.reqId = newReqId(); D.memoPending = { date: payload.sessionDate, body: memoBody, tag: schemaOk({ karteSchema: cur.trSchema }) ? (D.memoTag || '') : '', reqId: D.memoReqId, withTraining: true, memberSaved: memberSent }; save(); }
          else if (memberLost) { D.items = []; D.pending = null; D.reqId = newReqId(); save(); }
          else lsDel(draftKey);
          if (memberLost) window.alert('トレーニングの記録は保存しました。お客様の欄は保存されていません（システムの更新中の可能性があります）。内容は今日の記録の画面に残っています。');
          if (!same()) return;   // 別の顧客を開いていたら画面は触らない
          var n = 0; payload.items.forEach(function (x) { n += x.sets.length; });
          var line = md(payload.sessionDate) + '・' + payload.items.length + '種目・' + n + 'セット';
          if (!memoBody) { doneScreen(line, false, '', payload.sessionDate, memberSent); return; }
          leaveForm(); c.innerHTML = ''; c.appendChild(msg('記録しました。指導メモを保存しています…'));
          submitMemo(payload.sessionDate, memoBody, line, memberSent);
          return;
        }
        //   はっきり断られた＝記録されていない。pending を解き、次は新しい送信番号（鍵は固定したもの）
        D.pending = null; D.reqId = newReqId(); save();
        if (!same()) return;
        if (w.code === 'REQ_REUSED') window.alert('この送信番号は別の内容で使われています。日別の記録を確かめてから、必要なら保存し直してください。');
        else if (w.code === 'TOTAL_SETS') window.alert('1回の記録は合計60セットまでです。');
        //   ★サーバーの受付の切替が off／未許可（設計38 §3-7・I72）：はっきりした断り。pending は上で解いた・下書き（種目・セット・印）は残す・次は新しい送信番号
        else if (w.code === 'TRAINING_EXT_OFF') window.alert(ERR.TRAINING_EXT_OFF);
        else if (w.code === 'BAD_REQUEST' && TR_DETAIL[w.detail]) window.alert(TR_DETAIL[w.detail] + '（入力は残っています）');
        else window.alert(errText(w));
        back();
      }, unknown);
    }
    //   セットが無く、お客様に見える欄だけを送る（k_saveMemberNote・新規・トレーニングなし＝設計35 改訂3-1）。扱いはトレーニングの send と同じ
    //     ・結果が分からない＝同じ送信番号で「同じ内容で送り直す」（D.mpending）。はっきり断られた＝欄は残したまま、次は新しい送信番号
    function sendMember(payload, reqId) {
      if (sending) return;
      if (!schemaOk({ karteSchema: cur.trSchema })) { window.alert(SCHEMA_MSG); return; }   // 古い Worker には送らない（send と同じ）
      if (!same() || D.tid !== tid || D.cid !== cid || payload.customerId !== cid) { window.alert('開いているお客様が変わったため送りませんでした。カルテを開き直してください。'); return; }
      if (needReauthBeforeSend()) { save(); reauth({ kind: 'training', customerId: cid }).then(function (w) { if (w && w.code === 'STALE' && same()) window.alert(errText(w)); }); return; }   // send と同じ
      D.mpending = { payload: payload, reqId: reqId };
      if (!save()) { D.mpending = null; window.alert('この端末に送信の控えを残せないため、送りませんでした（ブラウザの保存領域を確かめてください）。'); return; }
      sending = true;
      Array.prototype.forEach.call(c.querySelectorAll('button,input,select,textarea'), function (x) { x.disabled = true; });
      saveBusy();   // 設計55：見出しの保存は c の外＝ここで止める
      function back() { if (same()) open(cid, cname, 'training', null, 'replace'); }
      function unknown() { sending = false; if (same()) { window.alert('通信の結果を確かめられませんでした。「同じ内容で送り直す」から送ってください。'); back(); } }
      kWrite('k_saveMemberNote', payload, reqId, { kind: 'training', customerId: cid }).then(function (w) {
        if (!w || w.code === 'BAD_RESPONSE') { unknown(); return; }
        sending = false;
        if (w.success) {
          var memoBody = String(D.memo || '').trim();
          D.mpending = null; D.member = null; D.mReqId = newReqId();
          if (memoBody) { D.items = []; D.memoPending = { date: payload.sessionDate, body: memoBody, tag: schemaOk({ karteSchema: cur.trSchema }) ? (D.memoTag || '') : '', reqId: D.memoReqId, withTraining: false, memberSaved: true }; save(); }
          else lsDel(draftKey);
          if (!same()) return;
          if (!memoBody) { doneScreen('', false, '', payload.sessionDate, true); return; }
          leaveForm(); c.innerHTML = ''; c.appendChild(msg('お客様に見える欄を保存しました。指導メモを保存しています…'));
          submitMemo(payload.sessionDate, memoBody, '', true);
          return;
        }
        D.mpending = null; D.mReqId = newReqId(); save();
        if (!same()) return;
        window.alert('お客様に見える欄は保存できませんでした（' + errText(w) + '）。内容は残っています。');
        back();
      }, unknown);
    }
    //   ---- 設計58：直す画面の送信（k_editTraining だけ）。中身は sessionId・rev・sessionDate・items（customerId・member は載せない）
    //     結果の処理は持ち主を見ない：保存されている pending.reqId が送った reqId と同じときだけ鍵を消す・pending を解く（§4-8）
    function sendEdit(payload, reqId) {
      if (sending || edFrozen || edDisposed) return;
      hideUndo(); closeSheet();   // 設計79
      if (!schemaOk({ karteSchema: cur.trSchema })) { window.alert(SCHEMA_MSG); return; }
      if (usesExt(payload) && !extOk()) { window.alert(EXT_SCHEMA_MSG); return; }
      if (!same() || D.tid !== tid || D.cid !== cid || String(payload.sessionId) !== String(D.editOf) || payload.customerId !== undefined) { window.alert('開いているお客様が変わったため送りませんでした。カルテを開き直してください。'); return; }
      if (needReauthBeforeSend()) { if (!edReadOnly) save(); reauth(trTag()).then(function (w) { if (w && w.code === 'STALE' && same()) window.alert(errText(w)); }); return; }
      var st = lsGet(draftKey);
      if (edReadOnly) {   // 送り直し：保存されている pending が画面に出しているものと同じときだけ
        if (!st || !st.pending || String(st.pending.reqId) !== String(reqId)) { edFreeze('この直しは別の画面で片づきました（保存または破棄）。日別の記録で確かめてください。', true); return; }
      } else {
        if (!st || st.owner !== formId || Number(st.ver) !== Number(D.ver)) { edFreeze('ほかの画面で変わりました。開き直してください。'); return; }
        D.pending = { payload: payload, reqId: reqId };
        if (!save() || edFrozen) { D.pending = null; if (!edFrozen) window.alert('この端末に送信の控えを残せないため、送りませんでした（ブラウザの保存領域を確かめてください）。'); return; }
      }
      sending = true; edSent = String(reqId);
      Array.prototype.forEach.call(c.querySelectorAll('button,input,select,textarea'), function (x) { x.disabled = true; });
      saveBusy();
      function ui() { return !edDisposed && !edFrozen && same(); }   // ★後始末・凍結の後は画面を触らない（結果の処理だけ行う）
      function reopenEdit() { if (ui()) { edDispose(); open(cid, cname, 'training', { kind: 'trainingEdit', customerId: cid, sid: String(D.editOf), navMode: 'replace' }, 'replace'); } }
      function unknown() { sending = false; if (ui()) { window.alert('通信の結果を確かめられませんでした。「同じ内容で送り直す」から送ってください。'); reopenEdit(); } }
      kWrite('k_editTraining', payload, reqId, trTag()).then(function (w) {
        if (!w || w.code === 'BAD_RESPONSE') { unknown(); return; }
        sending = false;
        var cur0 = lsGet(draftKey), mine = !!(cur0 && cur0.pending && String(cur0.pending.reqId) === String(reqId));
        if (w.success) {
          if (mine) edStore(draftKey, null, formId);
          if (!ui()) return;
          edDispose();
          var n = 0; payload.items.forEach(function (x) { n += x.sets.length; });
          if (saveBtn && saveBtn.classList.contains('k-hsave') && saveBtn.parentNode) saveBtn.parentNode.removeChild(saveBtn);
          leaveForm(); c.innerHTML = '';
          c.appendChild(el('div', { class: 'k-h k-eddone', text: '直しました' }));
          c.appendChild(el('div', { style: 'font-size:14px;margin-bottom:8px;', text: md(payload.sessionDate) + '・' + payload.items.length + '種目・' + n + 'セット（お客様の画面にも出ます）' }));
          c.appendChild(el('button', { class: 'k-btn out', text: '記録の一覧を見る', onclick: function () { if (same()) open(cid, cname, 'training', null, 'replace'); } }));
          return;
        }
        //   はっきり断られた＝直っていない。保存されている pending が今回のものなら解き、次は新しい送信番号（owner は変えない）
        if (mine) { cur0.pending = null; cur0.reqId = newReqId(); cur0.ver = Number(cur0.ver || 0) + 1; cur0.at = Date.now(); edStore(draftKey, cur0, formId); }
        if (!ui()) return;
        var gone = w.code === 'CONFLICT' || w.code === 'NOT_FOUND';
        if (gone) window.alert('ほかの端末で直されたか消されています。日別の記録を開き直して確かめてください（直しかけは残っています）。');
        else if (w.code === 'REQ_REUSED') window.alert('この送信番号は別の内容で使われています。日別の記録を確かめてから、必要なら直し直してください。');
        else if (w.code === 'TOTAL_SETS') window.alert('1回の記録は合計60セットまでです。');
        else if (w.code === 'TRAINING_EDIT_OFF') window.alert('記録を直す機能は、いまは使えません（入力は残っています）。');
        else if (w.code === 'TRAINING_EXT_OFF') window.alert(ERR.TRAINING_EXT_OFF);
        else if (w.code === 'BAD_REQUEST' && TR_DETAIL[w.detail]) window.alert(TR_DETAIL[w.detail] + '（入力は残っています）');
        else window.alert(errText(w));
        if (gone) { edDispose(); open(cid, cname, 'training', null, 'replace'); } else reopenEdit();
      }, unknown);
    }
    function badAssistIn(items) {
      return items.some(function (it) { return it.sets.some(function (s) {
        function bad(v) { var t = String(v == null ? '' : v).trim(); return t !== '' && assistOf(t) == null; }
        return hasR(s) && (bad(s.assist) || (Array.isArray(s.drops) && s.drops.some(function (d) { return hasR(d) && bad(d.assist); })));
      }); });
    }
    function editNoChange(items) {
      var cur0 = lsGet(draftKey);
      if (cur0 && cur0.pending) { edFreeze('送信の結果を確かめている直しがあります。開き直して確かめてください。'); return; }   // ★送り直し待ちを黙って消さない
      if (!cur0 || cur0.owner !== formId || Number(cur0.ver) !== Number(D.ver)) { edFreeze('ほかの画面で変わりました。開き直してください。'); return; }   // ★sendEdit と同じ所有者・世代の確かめ（関門②）
      edStore(draftKey, null, formId);   // この画面の下書きだけ消す
      edDispose();
      var n = 0; items.forEach(function (x) { n += x.sets.length; });
      if (saveBtn && saveBtn.classList.contains('k-hsave') && saveBtn.parentNode) saveBtn.parentNode.removeChild(saveBtn);
      leaveForm(); c.innerHTML = '';
      c.appendChild(el('div', { class: 'k-h k-eddone k-ednochange', text: '更新しました' }));
      c.appendChild(el('div', { style: 'font-size:14px;margin-bottom:8px;', text: md(D.sessionDate) + '・' + items.length + '種目・' + n + 'セット（変更はありませんでした）' }));
      c.appendChild(el('button', { class: 'k-btn out', text: '記録の一覧を見る', onclick: function () { if (same()) open(cid, cname, 'training', null, 'replace'); } }));
    }
    function editSave() {
      if (edFrozen || edDisposed || sending) return;
      //   設計67 関門②（重大）：数字の無い種目のメモがある記録は、Worker が受けない（exNote が偽）間は直さない（置き換えで現行版からメモが消えるため）
      if ((!exNoteOk() && D.items.some(function (it) { return String(it.note || '').trim(); })) || (!exNoteAllOk() && D.items.some(function (it) { return anyR(it) && String(it.note || '').trim(); }))) { window.alert('この記録には種目のメモがあるため、いまは直せません（直すとメモが消えます）。'); return; }
      var items = buildPayload(D.items);
      //   ★送るものが無い＝送らない（直すで記録を消さない。消すのは［削除］・I88）
      if (!items.length) { window.alert('記録を全部消すときは、日別の記録の［削除］を使ってください。'); return; }
      if (badAssistIn(D.items)) { window.alert('補助の回数は1〜100の数で入れてください。'); return; }
      var zi = zeroIssue(items); if (zi) { window.alert(zi); return; }   // 設計105
      var n = uncheckedCount(D.items);
      if (n && !window.confirm('記録されない入力が ' + n + ' 件あります（回数が空のセットなど）。保存すると、その入力（セットのメモも）は消えます。よいですか？')) return;
      var total = 0; items.forEach(function (it) { it.sets.forEach(function (st) { total += 1 + (st.drops ? st.drops.length : 0); }); });
      if (total > TR_TOTAL) { window.alert('1回の記録は合計60セットまでです。'); return; }
      //   2026-11-25 オーナー指示：変更が無くても「保存する」で閉じられる。★サーバーには送らない（空の置き換えで版を増やさない）。直しかけの下書きだけ片づけ、直したときと同じ完了の画面を出す
      if (edBase(D.sessionDate, D.items) === D.base) { editNoChange(items); return; }
      var ep = { sessionId: String(D.editOf), rev: Number(D.editRev), sessionDate: D.sessionDate, items: items, exNoteAll: true };   // 設計104：数字のある種目の種目のメモを戻せる画面（Worker は無いと 409 EX_NOTE_CLIENT）
      if (cur.setNoteMember === true && (noteOkOn() || !anyNq(D.items))) ep.noteMember = true;   // 設計103：未確認の文を古い Worker に送るときは noteMember を落とす（1文も出さない側）。設計78：「お客様に見えます」を出していた画面で直した（Worker は真のときだけ新しい文に時刻を付ける）
      sendEdit(ep, D.reqId);
    }
    //   設計55：保存は見出しの右上（見出しが無いときだけ従来どおり下の帯）。中身・確認・送信は今までと同じ
    saveBtn = el('button', { type: 'button', class: hdr ? 'k-hsave' : 'k-btn', text: '保存する', onclick: function () {
      gripCancel();   // 設計53 関門① 2：動かしている途中の並べ替えは捨ててから送る中身を作る（送る中身と下書きの順を食い違わせない）
      if (EDIT) { editSave(); return; }   // 設計58：直す画面は k_editTraining だけ
      fudaEditFlush(); fudaEnd();
      if (nmEdit) { var nmI = list.querySelector('input.k-nmin'); nmDone(nmEdit, nmI ? nmI.value : ''); if (nmEdit) return; }   // 設計104 改訂1：書き換え中の名前を先に確定
      //   設計104 改訂1：確かめていない種目名（読み取り・AI が一覧に無い名前・推測の数字で入れた種目）は、この名前で保存してよいかを1回だけ聞く（お客様の記録に出る名前）
      var nnL = D.items.filter(function (x) { return x.nn; });
      if (nnL.length && !window.confirm('確かめていない種目が ' + nnL.length + ' 件あります（' + nnL.map(function (x) { return x.exercise; }).join('・') + '）。この名前と数字で保存します。違うときは「いいえ」を押し、名前を押して直してください。')) return;
      if (!fudaFlush()) return;   // 設計104：下の箱を欄へ（確かめた札だけ・I106 ②）。やめたら何も変えない
      if (nnL.length) { nnL.forEach(function (x) { delete x.nn; }); save(); }
      var items = buildPayload(D.items);
      var memo = String(D.memo || '').trim();
      var mem = memberOf(D.member);
      if (!items.length) {
        if (!memo && !mem) { window.alert(uncheckedCount(D.items) ? '回数を入れてください（この画面では、回数の無い種目はまだ保存できません）。' : '種目を入れるか、指導メモ・お客様に見える欄を書いてください。'); return; }
        //   ★トレーニングの無い日は、日のタグだけでは会員のどこにも出ない＝「お客様へ」か「次回までに」が要る（Codex 関門②）
        if (mem && !mem.message && !(mem.todo && mem.todo.length)) { window.alert('トレーニングの記録が無い日は、日のタグだけでは保存できません。「お客様へ」か「次回までに」を書いてください。'); return; }
        var n0 = uncheckedCount(D.items);
        if (n0 && !window.confirm('保存できる種目が無いため、' + (mem ? 'お客様に見える欄' + (memo ? 'と指導メモ' : '') : '指導メモ') + 'だけを保存します。入力中の ' + n0 + ' 件は消えます。よいですか？')) return;
        if (sending) return;
        D.items = []; save();
        if (mem) { sendMember({ rev: 0, customerId: cid, sessionDate: D.sessionDate, message: mem.message, todo: mem.todo, tags: mem.tags }, D.mReqId); return; }
        submitMemo(D.sessionDate, memo, '');
        return;
      }
      //   補助の回数は1〜100（黙って捨てない・設計38）
      var badA = D.items.some(function (it) { return it.sets.some(function (s) {
        function bad(v) { var t = String(v == null ? '' : v).trim(); return t !== '' && assistOf(t) == null; }
        return hasR(s) && (bad(s.assist) || (Array.isArray(s.drops) && s.drops.some(function (d) { return hasR(d) && bad(d.assist); })));
      }); });
      if (badA) { window.alert('補助の回数は1〜100の数で入れてください。'); return; }
      var zi = zeroIssue(items); if (zi) { window.alert(zi); return; }   // 設計105
      var n = uncheckedCount(D.items);
      if (n && !window.confirm('記録されない入力が ' + n + ' 件あります（回数が空のセットなど）。保存すると、その入力（セットのメモも）は消えます。よいですか？')) return;
      var total = 0; items.forEach(function (it) { it.sets.forEach(function (st) { total += 1 + (st.drops ? st.drops.length : 0); }); });   // ドロップも1つと数える
      if (total > TR_TOTAL) { window.alert('1回の記録は合計60セットまでです。'); return; }
      var payload = { customerId: cur.customerId, sessionDate: D.sessionDate, items: items };
      if (cur.setNoteMember === true && (noteOkOn() || !anyNq(D.items))) payload.noteMember = true;   // 設計103：未確認の文を古い Worker に送るときは落とす。設計78：「お客様に見えます」を出していた画面で書いた（古い画面は送らない＝その文は出さない）
      if (mem) payload.member = mem;   // 空なら送らない（member なし＝今までと同じ形）
      if (sumBtn) payload.notifyMember = sumOn && D.sessionDate === today();   // 設計111：切り替えを出した画面だけ鍵を送る（Worker はハッシュに入れない）
      //   設計111 改訂4（2026-12-17 オーナー決定）：まとめは保存の瞬間に1回だけ送る＝後から書いた「お客様へ」は載らない。
      //     まとめが送られる保存（切り替えが on・今日・Worker の summaryNote が真）で「お客様へ」が空なら、送る前に1回だけ問う（［書く］＝お客様へのタブへ・［書かずに保存］＝そのまま）
      if (payload.notifyMember === true && cur.summaryNote === true && !noteAsked && !(mem && mem.message)) { askNote(payload); return; }
      send(payload, D.reqId);
    } });
    //   設計111 改訂4：保存の前の一言（下から出る面・問いの1行と2つのボタン）。外を押す＝やめる（保存しない・次の保存でまた問う）
    function askNote(payload) {
      if (!cur.root || sending || D.pending) return;
      closeSheet(); gripCancel();   // ★noteAsked は答えたとき（［書く］［書かずに保存］）だけ立てる＝ほかの経路で面が閉じたら次の保存でまた問う（関門②）
      var box = el('div', { class: 'k-sheetbox k-sumask', role: 'dialog', 'aria-label': 'お客様への一言' }, [
        el('div', { class: 'k-sumaskq', text: 'お客様への一言を書きますか？' }),
        el('button', { type: 'button', class: 'k-btn k-sumwrite', 'data-nodirty': '1', text: '書く', onclick: function () {
          closeSheet(); noteAsked = true;
          if (!HV && D.openEi >= 0) goList();   // ページの形：メモは一覧の側
          memoTab = 'mem'; drawMemoTabs();
          try { pMem.scrollIntoView({ block: 'center' }); } catch (e) {}
          try { mTa.focus(); } catch (e) {}
        } }),
        el('button', { type: 'button', class: 'k-btn out k-sumskip', 'data-nodirty': '1', text: '書かずに保存', onclick: function () {
          closeSheet(); noteAsked = true;
          if (sending || D.pending || !same()) return;
          send(payload, D.reqId);
        } })]);
      sheet = el('div', { class: 'k-sheet k-sumasksheet', 'data-nodirty': '1' }, [box]);
      sheet.addEventListener('click', function (e) { if (e.target === sheet) closeSheet(); });
      cur.root.appendChild(sheet);
      cur.sheetPlace = placeSheet; placeSheet();
    }
    //   設計111：記録の画面（直す画面でない）で Worker が sessionSummary を返すときだけ、保存の左に［お客様に送る］
    if (!EDIT && hdr && cur.sessionSummary === true) {
      sumBtn = el('button', { type: 'button', class: 'k-sumsend', 'data-nodirty': '1', onclick: function () { sumOn = !sumOn; sendBtnDraw(); } });
      hdr.appendChild(sumBtn); sendBtnDraw();
    }
    if (hdr) hdr.appendChild(saveBtn); else c.appendChild(el('div', { class: 'k-savebar' }, [saveBtn]));
    //   D1（2026-12-03）：記入中の1回分をまるごと捨てる（端末の下書きと画面の入力だけ。保存済みの記録は消さない＝それは日別の記録の［削除］）
    //     ★置き場所は記録の画面のいちばん下（右上の保存・種目の操作から離す＝片手で押し間違えない）。確認は1回。直す画面には出さない（直しかけは今の流れ）
    //     ★サーバーには何も送らない。送った結果待ち（ほかの画面で保存を押した等）が下書きにあれば捨てない
    //   2026-12-10 オーナー：文言は「入力を破棄」・確認も「破棄」（1枚の形は［⚙ 設定］の隣・ページの形は今どおりいちばん下）
    var discardBtn2 = EDIT ? null : el('button', { type: 'button', class: 'k-btn out k-danger k-trdiscard', 'data-nodirty': '1', style: HV ? '' : 'min-height:44px;margin-top:28px;', text: '入力を破棄', onclick: function () {
      if (sending || D.pending || D.mpending || D.memoPending || !same()) return;
      gripCancel();
      if (!window.confirm('この回の入力（種目・セット・メモ・お客様へ）を破棄しますか？保存済みの記録は消えません。')) return;
      if (sending || !same()) return;
      var st = lsGet(draftKey);
      if (st && (st.pending || st.mpending || st.memoPending)) { window.alert('保存の結果を確かめている記録があるため、破棄できません。開き直してください。'); open(cid, cname, 'training', null, 'replace'); return; }
      lsDel(draftKey); delete fudaMem[draftKey]; restStop(); leaveForm(); cur.dirty = false;   // 設計104：メモリの札も捨てる
      open(cid, cname, 'training', null, 'replace');
    } });
    if (discardBtn2) { if (HV && hvFoot) hvFoot.appendChild(discardBtn2); else c.appendChild(discardBtn2); }
    refreshTop(); ensurePrev(); draw();
    //   設計81：一覧から始める＝いまの履歴がこのフォームのページ（開き直し）なら ex を外す。戻る・進むの受け口と端の受け口を置く
    (function () { var st = pgState(); if (st && st.ex != null) { try { var ns = Object.assign({}, st); delete ns.ex; history.replaceState(ns, ''); } catch (e) {} } })();
    cur.trPage = pgApi;
    edgeBind();
    if (exRestore && exRestore.cid === cid) openAdd(exRestore);   // 種目の登録の途中で読み直したら、種目を足すシートを検索の状態で開き直す
    else if (D.items.length) hintArm(HV ? 'set' : 'row');   // 設計81：一覧の1つ目のカードのちょい見せ
    if (!restored) save();
    return c;
  }

  //   種目の選び方：この方の最近の種目 → 部位ごと（固定の種目＋共有の一覧）→ 検索・名前を入れて部位を選んで登録。複数選んでまとめて足す
  //   ★共有の一覧（k_exercises）は画面で登録された種目だけ（記録の自由文は読まない＝CEO 決定 2026-11-06）。新しく足した種目と部位は全員に出る
  //   ★「最近の種目」から選んだ名前が共有の一覧に無ければ、選んだ下にその場で部位を選んで登録する欄を出す（ダイアログを増やさない）
  //   ★部位を直すのは「部位を直す」を押してから種目を押す（選ぶ操作と取り違えない）
  //   ★登録の途中でトークンを取り直したら、検索の文字・部位・モード・送信番号を退避して、読み直し後に同じ欄で戻す（restore）
  function exercisePicker(sessions, onAdd, cid, restore, tagFn, po) {   // tagFn：ログインの取り直しの退避の形（設計58：直す画面は trainingEdit）
    //   設計79：po.single＝1つ選ぶ型（種目の切り替え）。押したら即決（onAdd([名前])）・「部位を直す」と［選んだ種目を足す］は出さない・
    //     今の名前に印（po.current）・同じ回の別の種目の名前に「この回にあり」（po.inSession）。新しい名前は今どおり登録して選ぶ→即決
    var SINGLE = !!(po && po.single);
    //   設計80：po.full＝全画面の「種目を足す」（案B）。押したら po.onPick(名前) で即座に足す（真なら足せた）・部位のタブ＋2列の大きなボタン・
    //     検索欄は押したときだけ（自動でフォーカスしない）・候補の行の「…」で部位を直す・新しい名前は部位を選ぶと足して共有の一覧へ登録（結果を待たない）
    var FULL = !!(po && po.full);
    function inSess(x) { return !!(SINGLE && po.inSession && po.inSession(x)); }
    var cnt = {};
    //   数字の無い種目も数える（設計38・回ごとに名前を1回）
    (sessions || []).forEach(function (s) { var seen = {}; function add(n) { if (n && !seen[n]) { seen[n] = 1; cnt[n] = (cnt[n] || 0) + 1; } } (s.sets || []).forEach(function (x) { add(x.exercise); }); if (isNewSess(s)) s.exercises.forEach(function (x) { if (x) add(x.exercise); }); });
    var recent = Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a]; }).slice(0, FULL ? 12 : 8);
    var local = [];   // この画面で足したが、共有の一覧に保存できなかった名前
    function allNames() {
      var out = [];
      [recent, EXERCISES, Object.keys(exMaster), local].forEach(function (l) { l.forEach(function (x) { if (x && out.indexOf(x) < 0) out.push(x); }); });
      return out;
    }
    function registered(x) { return EXERCISES.indexOf(x) >= 0 || Object.prototype.hasOwnProperty.call(exMaster, x); }
    var picked = [], editMode = false, editing = null, editPart = null, newPart = null, busy = false, lastReq = {}, regPart = {}, openPart = null;   // openPart：開いている部位（2026-11-25 オーナー：部位は大きな見出しだけ・押すと中の種目）
    var box = el('div', { class: 'k-card k-picker', style: 'margin-top:8px;background:var(--k-cream);' });
    var q = el('input', { 'data-nodirty': '1', type: 'search', maxlength: String(EX_NAME_MAX), placeholder: '種目を探す・新しい名前を入れる', 'aria-label': '種目を探す', enterkeyhint: 'search', style: 'width:100%;min-height:44px;border:1px solid #8692a6;border-radius:8px;padding:0 10px;font-size:16px;box-sizing:border-box;' });
    var editBtn = el('button', { type: 'button', class: 'k-btn out small k-exedit', 'data-nodirty': '1', onclick: function () { editMode = !editMode; editing = null; draw(); } });
    var area = el('div');
    var sug = el('div', { class: 'k-suggest', role: 'listbox', 'aria-label': '種目の候補', style: 'display:none;' });   // 設計56：検索欄の直下
    var SUG_MAX = 8;
    var go = el('button', { type: 'button', class: 'k-btn k-picker-go', text: '選んだ種目を足す' });
    if (restore) {
      q.value = String(restore.q || '');
      newPart = restore.newPart || null; editMode = !!restore.editMode; editing = restore.editing || null; editPart = restore.editPart || null;
      (Array.isArray(restore.picked) ? restore.picked : []).forEach(function (x) { if (typeof x === 'string' && picked.indexOf(x) < 0) picked.push(x); });
      if (restore.name && restore.part && restore.reqId) lastReq[restore.name + '\u0000' + restore.part] = restore.reqId;   // 同じ名前・部位なら同じ送信番号
      if (restore.regName && restore.part) regPart[restore.regName] = restore.part;
    }
    function partPills(cur0, onPick, labelFor) {
      var p = el('div', { class: 'k-pills', role: 'radiogroup', 'aria-label': labelFor, style: 'gap:6px;margin-top:6px;' });
      PART_KEYS.forEach(function (pk) {
        p.appendChild(el('button', { type: 'button', role: 'radio', class: 'k-pill' + (cur0 === pk[0] ? ' on' : ''), 'aria-checked': cur0 === pk[0] ? 'true' : 'false', 'data-part': pk[0], text: pk[1], onclick: function () { onPick(pk[0]); } }));
      });
      return p;
    }
    //   共有の一覧へ保存する。結果が分からないときは同じ名前・部位なら同じ送信番号で送り直す（二重にならない）
    //   how：'new'（検索から新しく）／'edit'（部位を直す）／'reg'（最近の種目から選んで登録）
    function saveEx(name, part, how, done) {
      if (busy) return;
      var k = name + '\u0000' + part;
      var reqId = lastReq[k] || (lastReq[k] = newReqId());
      var ex = { cid: cid, q: q.value, newPart: newPart, editMode: editMode, editing: editing, editPart: editPart, picked: picked.slice(), name: name, part: part, reqId: reqId, regName: how === 'reg' ? name : '' };
      busy = true; draw();
      kWrite('k_saveExercise', { name: name, part: part }, reqId, tagFn ? tagFn({ ex: ex }) : { kind: 'training', customerId: cid, ex: ex }).then(function (w) {
        busy = false;
        if (w && w.success) { delete lastReq[k]; exMaster[name] = part; done(true); return; }
        if (!w || w.code === 'BAD_RESPONSE') { done(false, '部位の保存の結果を確かめられませんでした。必要なら「部位を直す」からもう一度保存してください。'); return; }
        delete lastReq[k];
        done(false, '部位を保存できませんでした（' + (w.code === 'BAD_STATE' ? ERR.EX_LIMIT : errText(w)) + '）。');
      }, function () { busy = false; done(false, '部位の保存の結果を確かめられませんでした。必要なら「部位を直す」からもう一度保存してください。'); });
    }
    //   設計56：候補の順＝前方一致 → 部分一致 → 別名 → もしかして。同じ段の中は「この方の最近の種目」を先に。最大 SUG_MAX 件
    //   2026-11-29 オーナー：ひらがなで打っても候補を出す（べんち→ベンチプレス）。比べる前に memoKey で揃える（ひらがな→カタカナ・全角半角・大小・空白と記号を落とす）
    function sk(x) { var k = memoKey(x); return k || String(x); }
    function hasKey(x, t) { return sk(x).indexOf(sk(t)) >= 0; }
    function sameName(t, all) { var k = sk(t); return all.some(function (x) { return sk(x) === k; }); }
    function aliasHit(x, t) { return EXERCISE_TABLE.some(function (r) { return r[0] === x && r[2].some(function (a) { return hasKey(a, t); }); }); }
    function rankSuggest(t, all) {
      var seen = {}, out = [], k = sk(t);
      //   ★段の中の順は allNames() の順（最近の種目 → 固定の種目 → 共有の一覧）のまま＝最近の種目が先に来る
      function push(list, tier) { list.forEach(function (x) { if (!seen[x]) { seen[x] = 1; out.push({ name: x, tier: tier }); } }); }
      push(all.filter(function (x) { return sk(x).indexOf(k) === 0; }), 'prefix');
      push(all.filter(function (x) { return sk(x).indexOf(k) > 0; }), 'part');
      push(all.filter(function (x) { return aliasHit(x, t); }), 'alias');
      push(exSuggest(t, all).map(function (c) { return c.name; }).filter(function (x) { return all.indexOf(x) >= 0 || EXERCISES.indexOf(x) >= 0; }), 'maybe');
      return out.slice(0, SUG_MAX);
    }
    function sugName(x, t) {   // 一致した文字を太字に（textContent で入れる＝HTML として解釈しない）
      //   ★揃えた鍵で探し、元の名前の何文字目かへ戻す（ひらがなで打っても名前のカタカナを太字に）
      var sp = el('span', { class: 'k-sugname' }), key = '', at = [], tk = t ? sk(t) : '';
      for (var c = 0; c < x.length; c++) { var kc = memoKey(x.charAt(c)); for (var m = 0; m < kc.length; m++) at.push(c); key += kc; }
      var i = tk ? key.indexOf(tk) : -1;
      if (i < 0) { sp.textContent = x; return sp; }
      var a = at[i], b = at[i + tk.length - 1] + 1;
      if (a > 0) sp.appendChild(document.createTextNode(x.slice(0, a)));
      sp.appendChild(el('b', { text: x.slice(a, b) }));
      if (b < x.length) sp.appendChild(document.createTextNode(x.slice(b)));
      return sp;
    }
    //   選んだら入力欄を空にして、キーパッドは出したまま（続けて別の種目を探せる）
    function keepTyping() { if (SINGLE && picked.length) { var one = picked[picked.length - 1]; picked = []; onAdd([one]); return; } q.value = ''; newPart = null; draw(); try { q.focus(); } catch (e) {} }
    function addNew(name, np) {
      saveEx(name, np, 'new', function (ok2, m) {
        //   ★保存できなくても今日の記録には足せる（部位は後で直せる）。記録を止めない
        if (!ok2) { if (local.indexOf(name) < 0 && !(name in exMaster)) local.push(name); window.alert(m + '「' + name + '」は今日の記録用に選びました。'); }
        if (picked.indexOf(name) < 0) picked.push(name);
        keepTyping();
      });
    }
    function drawSuggest(t, all, hit) {
      sug.innerHTML = '';
      sug.style.display = t ? '' : 'none';
      if (!t) return;
      rankSuggest(t, all).forEach(function (c) {
        var x = c.name, on = picked.indexOf(x) >= 0;
        sug.appendChild(el('button', { type: 'button', role: 'option', class: 'k-sugrow' + (on ? ' on' : ''), 'data-tier': c.tier, 'aria-selected': on ? 'true' : 'false', 'aria-pressed': on ? 'true' : 'false',
          'aria-label': editMode ? x + 'の部位を直す' : x + (on ? '（選択済み）' : ''),
          onclick: function () {
            if (editMode) { editing = x; editPart = partKeyOf(x); q.value = ''; draw(); return; }
            if (SINGLE) { onAdd([x]); return; }   // 設計79：押したら即決
            var i = picked.indexOf(x); if (i >= 0) picked.splice(i, 1); else picked.push(x);
            keepTyping();
          } }, [sugName(x, t), inSess(x) ? el('span', { class: 'k-sugin', text: 'この回にあり' }) : null, el('span', { class: 'k-sugpart', text: partOf(x) + (c.tier === 'alias' ? '・別名' : c.tier === 'maybe' ? '・もしかして' : '') }), el('span', { class: 'k-sugchk', text: on || (SINGLE && x === po.current) ? '✓' : '' })]));
      });
      //   一覧に無い名前（設計52）：最後の行で新しい種目として足す（部位は下の欄で変えられる）
      if (!editMode && !sameName(t, all) && t.length <= EX_NAME_MAX) {
        var np = newPart || guessPart(t);
        var nb = el('button', { type: 'button', role: 'option', class: 'k-sugrow k-sugnew', 'aria-selected': 'false', onclick: function () { addNew(t, np); } },
          [el('span', { class: 'k-sugname', text: '「' + t + '」を新しい種目として足す' }), el('span', { class: 'k-sugpart', text: label(PART_KEYS, np) })]);
        if (busy) nb.disabled = true;
        sug.appendChild(nb);
      }
    }
    function chip(ex) {
      var on = picked.indexOf(ex) >= 0;
      if (editMode) return el('button', { type: 'button', class: 'k-pill', 'aria-label': ex + 'の部位を直す', text: ex + ' ✎', onclick: function () { editing = ex; editPart = partKeyOf(ex); draw(); } });
      if (SINGLE) return el('button', { type: 'button', class: 'k-pill' + (ex === po.current ? ' on' : ''), 'aria-pressed': ex === po.current ? 'true' : 'false', 'aria-label': ex + (inSess(ex) ? '（この回にあり）' : ''), text: ex + (inSess(ex) ? '（この回にあり）' : ''), onclick: function () { onAdd([ex]); } });   // 設計79：押したら即決
      return el('button', { type: 'button', class: 'k-pill' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', text: ex, onclick: function () { var i = picked.indexOf(ex); if (i >= 0) picked.splice(i, 1); else picked.push(ex); draw(); } });
    }
    //   ---- 設計80（FULL）：全画面の種目を足す
    var fSearch = !!(FULL && restore), fTab = recent.length ? 'recent' : '', fNew = '', added = [];
    var fTabs = el('div', { class: 'k-addtabs', role: 'tablist', 'aria-label': '部位' });
    var fBack = el('button', { type: 'button', class: 'k-addback', 'data-nodirty': '1', text: '← 部位から選ぶ', onclick: function () { fSearch = false; fNew = ''; q.value = ''; editMode = false; editing = null; try { q.blur(); } catch (e) {} draw(); } });
    function fNames(tab) {
      if (tab === 'recent') return recent.slice();
      return allNames().filter(function (x) { return partKeyOf(x) === tab; });
    }
    function fPick(x) {   // ★click の中で同期して足す（足して閉じたら、呼んだ側が同じ click の中で重さの欄に focus する）
      if (busy) return;
      if (!po.onPick(x)) return;
      if (added.indexOf(x) < 0) added.push(x);
      q.value = ''; fNew = '';
      if (box.isConnected) { try { q.blur(); } catch (e) {} draw(); }   // 続けて足す：✓ を付け、検索の文字を空に、キーボードを閉じる（検索の一覧のまま＝最近の種目の行）
    }
    function fPickNew(t, pk) {   // 新しい名前：部位を選んだら足す。共有の一覧への登録は呼んだ側が足した行で送る（結果を待たない・関門① 重大1）
      if (!po.onPick(t, pk)) return;
      if (added.indexOf(t) < 0) added.push(t);
      fNew = ''; q.value = '';
      if (box.isConnected) { try { q.blur(); } catch (e) {} draw(); }
    }
    function fRow(x, t, tier) {
      var on = added.indexOf(x) >= 0;
      return el('div', { class: 'k-sugline' }, [
        el('button', { type: 'button', class: 'k-sugrow' + (on ? ' on' : ''), 'data-tier': tier || 'recent', 'aria-pressed': on ? 'true' : 'false', 'aria-label': x + (on ? '（足しました）' : 'を足す'), onclick: function () { fPick(x); } },
          [sugName(x, t), el('span', { class: 'k-sugpart', text: partOf(x) + (tier === 'alias' ? '・別名' : tier === 'maybe' ? '・もしかして' : '') }), el('span', { class: 'k-sugchk', text: on ? '✓' : '' })]),
        el('button', { type: 'button', class: 'k-sugmore', 'aria-label': x + 'の部位を直す', 'data-nodirty': '1', text: '…', onclick: function () { editMode = true; editing = x; editPart = partKeyOf(x); draw(); } })]);
    }
    function drawFull() {
      area.innerHTML = '';
      fBack.style.display = fSearch ? '' : 'none';
      fTabs.style.display = fSearch ? 'none' : '';
      fTabs.innerHTML = '';
      var tabs = (recent.length ? [['recent', '最近']] : []).concat(PART_KEYS.filter(function (pk) { return fNames(pk[0]).length; }));
      if (!tabs.some(function (tb) { return tb[0] === fTab; })) fTab = tabs.length ? tabs[0][0] : '';
      tabs.forEach(function (tb) {
        fTabs.appendChild(el('button', { type: 'button', role: 'tab', class: 'k-addtab' + (tb[0] === fTab ? ' on' : ''), 'aria-selected': tb[0] === fTab ? 'true' : 'false', 'data-tab': tb[0], 'data-nodirty': '1', text: tb[1], onclick: function () { fTab = tb[0]; draw(); try { area.scrollTop = 0; } catch (e) {} } }));
      });
      if (exTruncated) area.appendChild(el('div', { class: 'k-sub k-extrunc', style: 'margin-top:8px;color:var(--k-warn);', text: '共有の種目は一部だけ表示しています。見つからなければ検索欄に名前を入力してください。' }));
      if (editMode && editing) {   // 部位を直す（候補の行の「…」から）
        var ed = el('div', { class: 'k-card k-exeditor', style: 'margin:0 0 10px;display:flex;flex-direction:column;gap:6px;' }, [
          el('div', { style: 'font-weight:700;', text: '「' + editing + '」の部位' }),
          el('div', { class: 'k-sub', text: 'いま：' + label(PART_KEYS, partKeyOf(editing)) + (exMaster[editing] ? '' : '（種目名からの推定）') + '。保存すると全トレーナー・全お客様の一覧で変わります' }),
          partPills(editPart, function (pk) { editPart = pk; draw(); }, editing + 'の部位'),
          el('div', { class: 'k-grid2', style: 'margin-top:4px;' }, [
            el('button', { type: 'button', class: 'k-btn', text: busy ? '送信中…' : '保存する', onclick: function () {
              var name = editing; saveEx(name, editPart, 'edit', function (ok2, m) { if (!ok2) { window.alert(m); draw(); return; } editMode = false; editing = null; draw(); });
            } }),
            el('button', { type: 'button', class: 'k-btn out', text: 'やめる', onclick: function () { editMode = false; editing = null; draw(); } })])]);
        if (busy) ed.querySelector('.k-btn').disabled = true;
        area.appendChild(ed);
      }
      if (fSearch) {
        var t = exName(q.value), all = allNames();
        var rows = el('div', { class: 'k-suggest', role: 'listbox', 'aria-label': '種目の候補' });
        if (!t) {
          if (recent.length) area.appendChild(el('div', { class: 'k-sub', style: 'margin:4px 0 6px;font-weight:700;', text: 'この方の最近の種目' }));
          recent.forEach(function (x) { rows.appendChild(fRow(x, '')); });
        } else {
          rankSuggest(t, all).forEach(function (c0) { rows.appendChild(fRow(c0.name, t, c0.tier)); });
          if (!sameName(t, all) && t.length <= EX_NAME_MAX) {
            rows.appendChild(el('div', { class: 'k-sugline' }, [el('button', { type: 'button', class: 'k-sugrow k-sugnew', 'aria-expanded': fNew === t ? 'true' : 'false', onclick: function () { fNew = fNew === t ? '' : t; draw(); } },
              [el('span', { class: 'k-sugname', text: '「' + t + '」を新しい種目にする' })])]));
          }
        }
        if (rows.children.length) area.appendChild(rows);
        if (t && fNew === t) {
          var np = el('div', { class: 'k-card k-exnew', style: 'margin-top:10px;display:flex;flex-direction:column;gap:6px;' }, [
            el('div', { style: 'font-weight:700;', text: '「' + t + '」の部位を選ぶと足します' }),
            partPills(null, function (pk) { fPickNew(t, pk); }, '新しい種目の部位'),
            el('div', { class: 'k-sub', text: '登録した種目は、全トレーナー・全お客様の一覧に出ます。' }),
            el('div', { class: 'k-note-hint', style: 'margin:0;', text: '種目名だけを書く（痛み・診断・服薬は「注意すること」へ）' })]);
          area.appendChild(np);
        }
        return;
      }
      var g = el('div', { class: 'k-addgrid', 'data-tab': fTab });
      fNames(fTab).forEach(function (x) {
        var on = added.indexOf(x) >= 0;
        g.appendChild(el('button', { type: 'button', class: 'k-addbig' + (on ? ' on' : ''), 'data-name': x, 'aria-label': x + (on ? '（足しました）' : 'を足す'), onclick: function () { fPick(x); } }, [
          el('span', { class: 'k-addbigname', text: x }), el('small', { text: partOf(x) })]));
      });
      if (!g.children.length) area.appendChild(msg('この部位の種目はまだありません。検索して足してください。'));
      else area.appendChild(g);
    }
    function draw() {
      if (FULL) { drawFull(); return; }
      area.innerHTML = '';
      editBtn.textContent = editMode ? '部位を直すのをやめる' : '部位を直す';
      editBtn.setAttribute('aria-pressed', editMode ? 'true' : 'false');
      go.style.display = editMode || SINGLE ? 'none' : '';
      if (SINGLE) editBtn.style.display = 'none';
      if (exTruncated) area.appendChild(el('div', { class: 'k-sub k-extrunc', style: 'margin-top:8px;color:var(--k-warn);', text: '共有の種目は一部だけ表示しています。見つからなければ名前を入力してください。' }));
      //   部位を直す（1つずつ・上にまとめて出す＝片手で探さない）
      if (editMode && editing) {
        var ed = el('div', { class: 'k-card k-exeditor', style: 'margin-top:10px;display:flex;flex-direction:column;gap:6px;' }, [
          el('div', { style: 'font-weight:700;', text: '「' + editing + '」の部位' }),
          el('div', { class: 'k-sub', text: 'いま：' + label(PART_KEYS, partKeyOf(editing)) + (exMaster[editing] ? '' : '（種目名からの推定）') + '。保存すると全トレーナー・全お客様の一覧で変わります' }),
          partPills(editPart, function (pk) { editPart = pk; draw(); }, editing + 'の部位'),
          el('div', { class: 'k-grid2', style: 'margin-top:4px;' }, [
            el('button', { type: 'button', class: 'k-btn', text: busy ? '送信中…' : '保存する', onclick: function () {
              var name = editing; saveEx(name, editPart, 'edit', function (ok2, m) { if (!ok2) { window.alert(m); draw(); return; } editing = null; draw(); });
            } }),
            el('button', { type: 'button', class: 'k-btn out', text: 'やめる', onclick: function () { editing = null; draw(); } })])]);
        if (busy) ed.querySelector('.k-btn').disabled = true;
        area.appendChild(ed);
      }
      if (editMode && !editing) area.appendChild(el('div', { class: 'k-sub', style: 'margin-top:8px;', text: '部位を直す種目を押してください。' }));
      var t = exName(q.value), all = allNames();
      var hit = t ? all.filter(function (x) { return hasKey(x, t) || aliasHit(x, t); }) : [];   // 設計52：別名でも正式名を出す
      drawSuggest(t, all, hit);   // 設計56：候補は検索欄の直下に縦1列（チップの折り返しはやめた）
      if (t) {
        if (!editMode && !sameName(t, all) && t.length <= EX_NAME_MAX) {
          var np = newPart || guessPart(t);
          var addBtn = el('button', { type: 'button', class: 'k-btn k-exadd', text: busy ? '送信中…' : '「' + t + '」を' + label(PART_KEYS, np) + 'で登録して選ぶ', onclick: function () { addNew(t, np); } });
          if (busy) addBtn.disabled = true;
          area.appendChild(el('div', { class: 'k-card k-exnew', style: 'margin-top:10px;display:flex;flex-direction:column;gap:6px;' }, [
            el('div', { style: 'font-weight:700;', text: '新しい種目「' + t + '」の部位' }),
            partPills(np, function (pk) { newPart = pk; draw(); }, '新しい種目の部位'),
            addBtn,
            el('div', { class: 'k-sub', text: '登録した種目は、全トレーナー・全お客様の一覧に出ます。' }),
            el('div', { class: 'k-note-hint', style: 'margin:0;', text: '種目名だけを書く（痛み・診断・服薬は「注意すること」へ）' })]));
        }
      } else {
        if (recent.length) { area.appendChild(el('div', { class: 'k-sub', style: 'margin:10px 0 6px;font-weight:700;', text: 'この方の最近の種目' })); var p2 = el('div', { class: 'k-pills' }); recent.forEach(function (x) { p2.appendChild(chip(x)); }); area.appendChild(p2); }
        //   最近の種目から選んだが共有の一覧に無い名前：選んだまま足せる。部位を選んで登録すると全員の一覧に出る（任意）
        if (!editMode) picked.filter(function (x) { return recent.indexOf(x) >= 0 && !registered(x) && local.indexOf(x) < 0; }).forEach(function (x) {
          var rp = regPart[x] || guessPart(x);
          var rb = el('button', { type: 'button', class: 'k-btn out small k-exreg', text: busy ? '送信中…' : label(PART_KEYS, rp) + 'で登録する', onclick: function () {
            saveEx(x, rp, 'reg', function (ok2, m) { if (!ok2) { local.push(x); window.alert(m + '「' + x + '」は今日の記録用に選んだままです。'); } draw(); });
          } });
          if (busy) rb.disabled = true;
          area.appendChild(el('div', { class: 'k-card k-exunreg', 'data-name': x, style: 'margin-top:8px;display:flex;flex-direction:column;gap:6px;' }, [
            el('div', { style: 'font-weight:700;', text: '「' + x + '」は共有の一覧にありません' }),
            el('div', { class: 'k-sub', text: '部位を選んで登録すると、全トレーナー・全お客様の一覧に出ます（登録しなくても今日の記録には足せます）。' }),
            partPills(rp, function (pk) { regPart[x] = pk; draw(); }, x + 'の部位'), rb,
            el('div', { class: 'k-note-hint', style: 'margin:0;', text: '種目名に痛み・診断・服薬が入っていたら登録しない（「注意すること」へ）' })]));
        });
        var groups = {};
        all.forEach(function (x) { if (recent.indexOf(x) >= 0) return; var p = partKeyOf(x); (groups[p] = groups[p] || []).push(x); });
        PART_KEYS.forEach(function (pk) {
          var g = groups[pk[0]]; if (!g) return;
          //   2026-11-25 オーナー：最近の種目はそのまま並べ、それ以外は部位の見出しだけ。押すと中の種目が開く（もう一度押すと閉じる・開くのは1つだけ）
          //   ★選んだ種目が閉じた部位に隠れても分かるように、見出しに選んだ数を出す
          var isOpen = openPart === pk[0], np2 = g.filter(function (x) { return picked.indexOf(x) >= 0; }).length;
          area.appendChild(el('button', { type: 'button', class: 'k-partgroup', 'data-part': pk[0], 'data-nodirty': '1', 'aria-expanded': isOpen ? 'true' : 'false',
            style: 'display:flex;align-items:center;gap:8px;width:100%;min-height:48px;margin-top:8px;padding:0 14px;border:1px solid #c9ced8;border-radius:12px;background:' + (isOpen ? 'var(--k-acc-l)' : '#fff') + ';color:var(--k-acc);font-size:16px;font-weight:700;font-family:inherit;text-align:left;',
            onclick: function () { openPart = isOpen ? null : pk[0]; draw(); } }, [
            el('span', { style: 'flex:1;min-width:0;', text: pk[1] }),
            np2 ? el('span', { class: 'k-partpicked', style: 'font-size:12px;', text: np2 + 'つ選択中' }) : null,
            el('span', { class: 'k-sub', style: 'font-size:13px;', text: g.length + '種目 ' + (isOpen ? '▾' : '›') })]));
          if (isOpen) { var p3 = el('div', { class: 'k-pills k-partpills', 'data-part': pk[0], style: 'margin-top:8px;' }); g.forEach(function (x) { p3.appendChild(chip(x)); }); area.appendChild(p3); }
        });
      }
      go.textContent = picked.length ? '選んだ ' + picked.length + ' 種目を足す' : '選んだ種目を足す';
      go.disabled = !picked.length; go.setAttribute('aria-disabled', picked.length ? 'false' : 'true');   // 設計55：選ぶまで押せない（帯には常に出す）
    }
    q.oninput = function () { newPart = null; fNew = ''; draw(); };
    if (FULL) {
      //   ★自動でフォーカスしない。押したとき（focus）だけ検索の一覧に替える。blur では戻さない（押した行が消えて隣を押す事故を防ぐ）＝［← 部位から選ぶ］で戻る
      q.placeholder = '一覧に無いときは検索（ひらがな可）';
      q.onfocus = function () { if (!fSearch) { fSearch = true; draw(); } };
      box = el('div', { class: 'k-addpk' }, [el('div', { class: 'k-addsearch' }, [q, fBack]), fTabs, el('div', { class: 'k-addlist' }, [area])]);
      box.addedNames = function () { return added.slice(); };
      box.unmark = function (x) { var k = added.indexOf(x); if (k >= 0) { added.splice(k, 1); if (box.isConnected) draw(); } };   // 元に戻した種目の ✓ を外す
      draw();
      return box;
    }
    go.onclick = function () { if (!picked.length) { window.alert('種目を選んでください。'); return; } onAdd(picked.slice()); picked = []; q.value = ''; draw(); };
    box.appendChild(q);
    box.appendChild(sug);   // 設計56：候補は検索欄にくっつけて出す（「部位を直す」はその下）
    box.appendChild(el('div', { style: 'display:flex;justify-content:flex-end;margin-top:6px;' }, [editBtn]));
    box.appendChild(area); box.appendChild(go);
    draw();
    return box;
  }

  //   トレーニングの「見る」（モック K2）：前回 → 種目ごとの推移 → 日別の記録（部位で絞る・押すと中身と削除）
  function exRowsOf(sess, withNotes) {
    var o = exOrder(sess), out = el('div', { style: 'display:flex;flex-direction:column;gap:6px;font-size:14px;' });
    o.groups.forEach(function (g) {
      out.appendChild(exBlock(g.exercise, g.sets.slice().sort(function (a, b) { return a.set_no - b.set_no; })));
      if (withNotes && g.note) out.appendChild(el('div', { class: 'k-sub k-exnoteview', style: 'margin:-2px 0 2px 10px;', text: 'メモ：' + g.note }));   // 設計67・設計104：種目のメモ（セットのメモより先）
      if (withNotes) g.sets.forEach(function (st) { if (st.note) out.appendChild(el('div', { class: 'k-sub', style: 'margin:-2px 0 2px 10px;', text: st.set_no + 'セット目：' + st.note })); });
    });
    return out;
  }
  //   前回のカード（トレーニング一覧と記録の画面の参照の欄で共通・読むだけ）
  function lastSessionCard(last) {
    var lo = exOrder(last);
    return el('div', { class: 'k-card', style: 'display:flex;flex-direction:column;gap:8px;' }, [
      el('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;' }, [el('div', { class: 'k-h', style: 'margin:0;', text: '前回（' + md(last.session_date) + '）' }), el('div', { class: 'k-sub', text: lo.groups.length + '種目・' + (last.sets || []).length + 'セット' })]),
      exRowsOf(last, true)]);
  }
  function trainingViews(box, sessions) {
    box.appendChild(el('div', { class: 'k-sub', style: 'letter-spacing:.08em;padding:4px 2px 0;', text: '見る' }));
    var wantDay = cur.wantDayView; cur.wantDayView = null;   // 使っても使わなくても消す
    if (!sessions.length && cur.trOlder !== true) { box.appendChild(msg('まだ記録がありません。')); cur.showDayView = function () {}; return; }   // 設計62：直近3か月が0回でも3か月より前があれば続ける
    var sorted = sessions.slice().sort(byNewest);   // ★日別の記録は drawDays の中で毎回並べ直す（もっと前を足すため）
    var exRows = exRowsOf;
    //   前回
    var last = sorted[0];
    if (last) box.appendChild(lastSessionCard(last));
    //   種目ごとの推移（設計90：1行1種目・体成分の履歴と同じ部品）。読んだ回の配列は参照のまま＝もっと前を足しても描き直しで入る
    var exCard = el('div', { class: 'k-card k-ehcard', style: 'display:flex;flex-direction:column;gap:10px;' });
    box.appendChild(exCard);
    var ehView = null;
    function drawEx() { if (!ehView) { ehView = exHistory(sessions); exCard.appendChild(ehView); } else ehView.redraw(); }
    drawEx();
    //   設計62（関門② 中2）：全期間の集計は一覧を描いた後に別の窓口で読む＝集計が重くて落ちても一覧は残る
    (function () {
      var aFor = cur.customerId;
      cur.trAllState = 'loading'; drawEx();
      kRead('k_trainingAll', { customerId: aFor }).then(function (x) {
        if (cur.customerId !== aFor || cur.tab !== 'training' || !exCard.isConnected) return;
        trSetAll(x); drawEx(); drawOlder();
      }, function () { if (cur.customerId === aFor && exCard.isConnected) { trSetAll(null); drawEx(); drawOlder(); } });
    })();
    //   日別の記録（いまは種目から分かる部位で絞る。日のタグは第2弾）
    var dayCard = el('div', { class: 'k-card k-daycard', style: 'display:flex;flex-direction:column;gap:8px;' });
    box.appendChild(dayCard);
    var dayPart = '', openDay = null, moreBusy = false, moreErr = false;
    var B = cur.trBoundary, O = cur.trO || { loaded: false, more: null, cursor: null, open: false, busy: false, err: '' };
    var olderCard = el('div', { class: 'k-card k-oldcard', style: 'display:flex;flex-direction:column;gap:8px;' });
    if (B && cur.trOlder === true) box.appendChild(olderCard);
    //   設計62：月が替わった（Worker が 409 BOUNDARY_MOVED）＝初回から読み直す
    function moved(r) { if (r && r.code === 'BOUNDARY_MOVED') { open(cur.customerId, cur.name, 'training', null, 'replace'); return true; } return false; }
    function addRows(r) { var have = {}; sessions.forEach(function (x) { have[x.session_id] = 1; }); r.sessions.forEach(function (x) { if (x && !have[x.session_id]) sessions.push(x); }); }
    //   直近3か月の続き（R の系列・上限100を超えたときだけ）。★3か月より前には入らない（Worker が境界より前へ進まない）
    function loadMore() {
      if (moreBusy || !cur.trCursor) return;
      moreBusy = true; moreErr = false; drawDays();
      var askedFor = cur.customerId;
      kRead('k_training', { customerId: askedFor, cursor: cur.trCursor }).then(function (r) {
        moreBusy = false;
        if (cur.customerId !== askedFor || moved(r)) return;
        if (!r || !r.success || !Array.isArray(r.sessions)) { moreErr = true; drawDays(); return; }   // 読んだ分は残す
        addRows(r);
        cur.trMore = r.more === true; cur.trCursor = typeof r.nextCursor === 'string' ? r.nextCursor : null;
        trRecalcTail(sessions);
        drawDays(); if (exCard.isConnected) drawEx();   // 設計90 関門②（外れた画面には描かない）：読んだ回が増えたら推移も描き直す（全期間が使えないときの材料）
      }, function () { moreBusy = false; if (cur.customerId === askedFor) { moreErr = true; drawDays(); } });
    }
    //   3か月より前（O の系列）：最初は older:true、以後は O のカーソル。一覧の配列に足す＝［編集］・前回もその回を見る
    function loadOlder() {
      if (O.busy || (O.loaded && !O.cursor)) return;
      O.busy = true; O.err = ''; drawOlder();
      var askedFor = cur.customerId;
      kRead('k_training', O.loaded ? { customerId: askedFor, cursor: O.cursor } : { customerId: askedFor, older: true }).then(function (r) {
        O.busy = false;
        if (cur.customerId !== askedFor || moved(r)) return;
        if (!r || !r.success || !Array.isArray(r.sessions)) { O.err = '読めませんでした（もう一度押してください）。'; drawOlder(); return; }
        addRows(r);
        O.loaded = true; O.more = r.more === true; O.cursor = typeof r.nextCursor === 'string' ? r.nextCursor : null;
        trRecalcTail(sessions);
        drawOlder(); if (exCard.isConnected) drawEx();   // 設計90 関門②
      }, function () { O.busy = false; if (cur.customerId === askedFor) { O.err = '読めませんでした（もう一度押してください）。'; drawOlder(); } });
    }
    function dayRow(x, k, n, redraw) {
      var on = openDay === x.session_id, o = exOrder(x);
      var row = el('div', { style: 'display:flex;flex-direction:column;gap:6px;padding:10px 0;' + (k < n - 1 ? 'border-bottom:1px solid var(--k-line);' : '') });
      row.appendChild(el('button', { type: 'button', class: 'k-dayrow', 'aria-expanded': on ? 'true' : 'false', onclick: function () { openDay = on ? null : x.session_id; redraw(); } }, [
        el('span', { style: 'font-weight:700;', text: mdw(x.session_date) }), el('span', { class: 'k-sub', text: o.groups.length + '種目 ' + (on ? '▾' : '›') })]));
      //   D2（2026-12-03 オーナー）：記録を実際に行った人＝回の author_trainer_id（保存したトレーナー・直しても元の人のまま）。
      //     「担当」は会員の担当トレーナーと紛らわしいので「記録者」。会員の画面はこの部品を使わない。
      //     2026-12-03 オーナー「記録者の名前を載せて」：開かなくても見えるよう、畳んだ行に出す
      row.appendChild(el('div', { class: 'k-sub k-recorder', text: recorderText(x.author_trainer_id, x.author_name) }));
      row.appendChild(el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' }, partsOf(x).map(function (pt) { return el('span', { class: 'k-tag', style: 'border-radius:999px;padding:2px 9px;font-size:12px;', text: pt }); })));
      if (on) {
        row.appendChild(exRows(x, true));
        if (String(x.author_trainer_id) === String(state.trainerId) || state._isOwner) {
          //   設計58：［編集］は切替が開いていて、新しい鍵を値で使う回なら 33 のときだけ（押しても 409 になるだけの回には出さない）
          var dayBtns = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-self:flex-start;' });
          if (cur.trEdit === true && (!sessUsesExt(x) || extOk())) dayBtns.appendChild(el('button', { type: 'button', class: 'k-btn out small k-dayedit', style: 'min-height:44px;min-width:88px;margin:0;', text: '編集', onclick: function () { startEdit(cur.body, sessions, x); } }));
          row.appendChild(dayBtns);
          dayBtns.appendChild(el('button', { class: 'k-btn out small k-danger', style: 'min-height:44px;margin:0;', text: '削除', onclick: function () {
            if (!window.confirm(x.session_date + ' の記録を削除しますか？')) return;
            kWrite('k_deleteTraining', { sessionId: x.session_id, rev: x.rev }, newReqId()).then(function (w) {
              if (!w || !w.success) { window.alert(errText(w)); return; }
              open(cur.customerId, cur.name, 'training', null, 'replace');
            });
          } }));
        }
      }
      return row;
    }
    function moreBtn(cls, label, busy, fn) {
      var b = el('button', { type: 'button', class: 'k-btn out ' + cls, style: 'min-height:44px;margin:4px 0 0;', text: busy ? '読み込み中…' : label, onclick: fn });
      b.disabled = busy;   // ★el に disabled:null を渡すと属性が付いて押せなくなる
      return b;
    }
    function drawDays() {
      dayCard.innerHTML = '';
      sorted = sessions.slice().sort(byNewest);
      var recent = B ? sorted.filter(function (x) { return x.session_date >= B; }) : sorted;   // 古い Worker（境界なし）は今までどおり全部
      dayCard.appendChild(el('div', { class: 'k-h', style: 'margin:0;', text: B ? '日別の記録（直近3か月）' : '日別の記録' }));
      var allParts = []; recent.forEach(function (x) { partsOf(x).forEach(function (pt) { if (allParts.indexOf(pt) < 0) allParts.push(pt); }); });
      var chips = el('div', { class: 'k-pills', style: 'gap:6px;' });
      [''].concat(allParts).forEach(function (pt) { chips.appendChild(el('button', { type: 'button', class: 'k-pill' + (dayPart === pt ? ' on' : ''), text: pt || 'すべて', onclick: function () { dayPart = pt; drawDays(); } })); });
      dayCard.appendChild(chips);
      var shown = recent.filter(function (x) { return !dayPart || partsOf(x).indexOf(dayPart) >= 0; });
      shown.forEach(function (x, k) { dayCard.appendChild(dayRow(x, k, shown.length, drawDays)); });
      if (B && !recent.length) dayCard.appendChild(msg('直近3か月の記録はありません。'));
      if (moreErr) dayCard.appendChild(msg('読めませんでした（もう一度押してください）。', true));
      if (cur.trMore === true && cur.trCursor) dayCard.appendChild(moreBtn('k-trmore', '続きを見る（直近3か月）', moreBusy, loadMore));
    }
    function drawOlder() {
      if (!(B && cur.trOlder === true)) return;
      olderCard.innerHTML = '';
      var bm = Number(B.slice(5, 7));
      //   設計62 段2：畳んだ「3か月より前の記録」の上に月ごとの1行（回数・主な種目・最高）。読めないときは書かない（「無い」とも言わない）
      var MA = cur.trAll && cur.trAll.monthsAll;
      if (MA && MA.length) {
        MA.forEach(function (m) {
          if (!m || typeof m.month !== 'string') return;
          var t = ymLabel(m.month) + '：' + Number(m.sessions || 0) + '回' + ((m.top || []).length ? '・主な種目 ' + m.top.join('／') : '')
            + (m.best ? '・最高 ' + wr(m.best.w, m.best.r) + '（' + m.best.exercise + '）' : '');
          olderCard.appendChild(el('div', { class: 'k-sub k-trmonth', style: 'font-size:13px;line-height:1.6;', text: t }));
        });
        if (cur.trAll.agg && cur.trAll.agg.months === 'truncated') olderCard.appendChild(el('div', { class: 'k-sub', style: 'font-size:12px;', text: '月ごとの行は新しい36か月だけ' }));
      }
      olderCard.appendChild(el('button', { type: 'button', class: 'k-dayrow k-oldtoggle', 'aria-expanded': O.open ? 'true' : 'false', style: 'min-height:44px;',
        onclick: function () { O.open = !O.open; if (O.open && !O.loaded) loadOlder(); else drawOlder(); } }, [
        el('span', { style: 'font-weight:700;', text: '3か月より前の記録' }), el('span', { class: 'k-sub', text: bm + '月より前 ' + (O.open ? '▾' : '›') })]));
      if (!O.open) return;
      var older = sessions.filter(function (x) { return x.session_date < B; }).sort(byNewest);
      older.forEach(function (x, k) { olderCard.appendChild(dayRow(x, k, older.length, drawOlder)); });
      if (O.busy && !O.loaded) olderCard.appendChild(msg('読み込み中…'));
      if (O.loaded && !older.length && !O.err) olderCard.appendChild(msg('3か月より前の記録はありません。'));
      if (O.err) olderCard.appendChild(msg(O.err, true));
      if (O.loaded ? (O.more === true && O.cursor) : !!O.err) olderCard.appendChild(moreBtn('k-trolder', O.loaded ? 'もっと前を見る（20回ずつ）' : 'もう一度読む', O.busy, loadOlder));
    }
    drawOlder();
    drawDays();
    //   送り直しの画面の「日別の記録を確かめる」：日別の記録へ移って一番新しい日を開く
    cur.showDayView = function () { dayPart = ''; openDay = sorted[0] ? sorted[0].session_id : null; drawDays(); dayCard.classList.add('focus'); try { dayCard.scrollIntoView({ block: 'start' }); } catch (e) {} };
    if (wantDay && wantDay === cur.customerId) cur.showDayView();
  }

  // ---------------------------------------------------------------- 指導の履歴（メモ＋変化の理由）
  function noteView(n) {
    var box = el('div', { style: 'display:flex;flex-direction:column;gap:6px;' });
    var tags = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' });
    if (n.tag) tags.appendChild(el('span', { class: 'k-tag', text: label(TAGS, n.tag) }));
    if (n.condition) tags.appendChild(el('span', { class: 'k-flag grey', text: '体調：' + (COND[n.condition] || n.condition) }));
    if (tags.children.length) box.appendChild(tags);
    if ((n.reasons || []).length) box.appendChild(el('div', { style: 'font-size:13px;', text: '理由：' + n.reasons.map(function (k) { return label(REASONS, k); }).join('・') }));
    if (n.body) box.appendChild(el('div', { style: 'white-space:pre-wrap;font-size:14px;line-height:1.7;', text: n.body }));
    if (n.next_check) box.appendChild(el('div', { style: 'font-size:13px;', text: '次回確かめること：' + n.next_check }));
    if (n.next_plan) box.appendChild(el('div', { style: 'font-size:13px;background:var(--k-cream);border-radius:10px;padding:8px 10px;', text: '次回：' + n.next_plan }));
    return box;
  }

  function noteSub(box, draftData, mode) {
    navPush({ cid: cur.customerId, tab: 'notes', sub: 'note' }, mode);
    box.innerHTML = '';
    //   ★版（タグを送ってよいか）は記入画面を開くたびに読み直す。戻る・読み直しの復元から直接ここへ来ても判定できるように（読めなければ信用しない）
    cur.notesSchema = null;
    var askedFor = cur.customerId;
    kRead('k_notes', { customerId: askedFor }).then(function (r) { if (r && r.success && cur.customerId === askedFor) cur.notesSchema = r.karteSchema; });
    entryHead('指導メモを書く', '指導の履歴に戻る');
    box.appendChild(noteForm(draftData));
  }
  function tabNotes(box, draft) {
    //   ★書くのは上のボタンから専用の記入画面へ（2026-11-05 整理案）
    if (draft && (draft.kind === 'note' || (draft.kind === 'sub' && draft.sub === 'note'))) { noteSub(box, draft.kind === 'note' ? draft.data : null, draft.navMode); return; }
    if (draft && draft.kind === 'history' && draft.data) { historySub(box, draft.data); return; }   // 設計62 段2：ログインの取り直しの後にまとめを書く画面へ戻す
    var reflectOpen = !!(draft && (draft.kind === 'reflect' || draft.kind === 'reflectNote'));
    box.appendChild(el('button', { class: 'k-btn', text: '＋ メモを書く', onclick: function () { noteSub(box, null); } }));
    var rbox = el('div');
    box.appendChild(rbox);
    function showReflect(data) { rbox.innerHTML = ''; rbox.appendChild(reflectForm(data)); }
    if (reflectOpen) showReflect(draft.kind === 'reflectNote' ? draft.data : null);
    else rbox.appendChild(el('button', { class: 'k-btn out', text: '変化の理由を確かめる', onclick: function () { showReflect(null); } }));
    var filt = { tag: '' };
    var chips = el('div', { class: 'k-pills', style: 'gap:6px;' });
    var list = el('div', { class: 'k-tl' });
    box.appendChild(el('div', { class: 'k-h', style: 'margin:6px 0 0;', text: '指導の履歴' }));
    box.appendChild(chips); box.appendChild(list);
    list.appendChild(msg('読み込み中…'));
    //   ★版は毎回読み直す（前に読んだ 31 を、今回の読み取りが失敗したときに信用しない・関門②）
    cur.notesSchema = null;
    var askedFor = cur.customerId;
    kRead('k_notes', { customerId: cur.customerId }).then(function (r) {
      if (!r || !r.success) { list.innerHTML = ''; list.appendChild(msg(errText(r), true)); return; }
      if (cur.customerId === askedFor) cur.notesSchema = r.karteSchema;
      var notes = r.notes || [];
      //   設計62 段1（改訂6）：直近3か月（境界は Worker の値）＋R の続き＋畳んだ「3か月より前のメモ」（older → O）。古い Worker（境界なし）は今までどおり
      var NB = typeof r.boundary === 'string' && /^\d{4}-\d{2}-01$/.test(r.boundary) ? r.boundary : null;
      var nMore = r.more === true, nCursor = typeof r.nextCursor === 'string' ? r.nextCursor : null, nBusy = false, nErr = false;
      var NO = { has: r.older === true, loaded: false, more: null, cursor: null, open: false, busy: false, err: '', rows: [] };
      //   設計62 段2：過去のまとめ（期間のブロック）・まとめ待ちの月。鍵が無い＝古い Worker（出さない）／null＝読めなかった（「無い」と言わない）
      var HS = { has: NB && 'history' in r, history: Array.isArray(r.history) ? r.history : null, pending: Array.isArray(r.pendingMonths) ? r.pendingMonths : null,
                 trunc: !!(r.agg && (r.agg.history === 'truncated' || r.agg.pending === 'truncated')), open: {} };
      [['', 'すべて']].concat(TAGS).forEach(function (t) {
        chips.appendChild(el('button', { type: 'button', class: 'k-pill', text: t[1], onclick: function () { filt.tag = t[0]; draw(); } }));
      });
      function nMoved(x) { if (x && x.code === 'BOUNDARY_MOVED') { open(cur.customerId, cur.name, 'notes', null, 'replace'); return true; } return false; }
      function nAdd(arr, rows) { var have = {}; arr.forEach(function (n) { have[n.note_id] = 1; }); (rows || []).forEach(function (n) { if (n && !have[n.note_id]) arr.push(n); }); }
      function noteItem(n) {
        var item = el('div', { class: 'k-tl-item' }, [el('div', { class: 'k-tl-dot' }),
          el('div', { class: 'k-sub k-recorder', text: md(n.session_date) + '・' + recorderText(n.author_trainer_id, n.author_name) + (n.edited_at ? '（編集済み）' : '') })]);
        var c = el('div', { class: 'k-card', style: 'padding:12px;margin-top:6px;' }, [noteView(n)]);
        if (String(n.author_trainer_id) === String(state.trainerId) || state._isOwner) {
          c.appendChild(el('button', { class: 'k-btn out small k-danger', style: 'margin-top:8px;', text: '削除', onclick: function () {
            if (!window.confirm('このメモを削除しますか？')) return;
            kWrite('k_deleteNote', { noteId: n.note_id, rev: n.rev }, newReqId()).then(function (w) {
              if (!w || !w.success) { window.alert(errText(w)); return; }
              open(cur.customerId, cur.name, 'notes', null, 'replace');
            });
          } }));
        }
        item.appendChild(c);
        return item;
      }
      function nBtn(cls, label, busy, fn) { var b = el('button', { type: 'button', class: 'k-btn out ' + cls, style: 'min-height:44px;margin:4px 0 0;', text: busy ? '読み込み中…' : label, onclick: fn }); b.disabled = busy; return b; }
      function loadMoreNotes() {
        if (nBusy || !nCursor) return;
        nBusy = true; nErr = false; draw();
        kRead('k_notes', { customerId: askedFor, cursor: nCursor }).then(function (x) {
          nBusy = false;
          if (cur.customerId !== askedFor || nMoved(x)) return;
          if (!x || !x.success || !Array.isArray(x.notes)) { nErr = true; draw(); return; }
          nAdd(notes, x.notes); nMore = x.more === true; nCursor = typeof x.nextCursor === 'string' ? x.nextCursor : null; draw();
        }, function () { nBusy = false; nErr = true; draw(); });
      }
      function loadOlderNotes() {
        if (NO.busy || (NO.loaded && !NO.cursor)) return;
        NO.busy = true; NO.err = ''; draw();
        kRead('k_notes', NO.loaded ? { customerId: askedFor, cursor: NO.cursor } : { customerId: askedFor, older: true }).then(function (x) {
          NO.busy = false;
          if (cur.customerId !== askedFor || nMoved(x)) return;
          if (!x || !x.success || !Array.isArray(x.notes)) { NO.err = '読めませんでした（もう一度押してください）。'; draw(); return; }
          nAdd(NO.rows, x.notes); NO.loaded = true; NO.more = x.more === true; NO.cursor = typeof x.nextCursor === 'string' ? x.nextCursor : null; draw();
        }, function () { NO.busy = false; NO.err = '読めませんでした（もう一度押してください）。'; draw(); });
      }
      function draw() {
        Array.prototype.forEach.call(chips.children, function (b, i) { b.className = 'k-pill' + ((i === 0 ? '' : TAGS[i - 1][0]) === filt.tag ? ' on' : ''); });
        list.innerHTML = '';
        if (NB) list.appendChild(el('div', { class: 'k-sub', style: 'font-size:12px;', text: '直近3か月のメモ' }));
        var shown = notes.filter(function (n) { return !filt.tag || n.tag === filt.tag; });
        shown.forEach(function (n) { list.appendChild(noteItem(n)); });
        if (!shown.length) list.appendChild(msg(notes.length ? 'このタグのメモはありません。' : (NB && NO.has ? '直近3か月のメモはありません。' : 'まだメモがありません。')));
        if (nErr) list.appendChild(msg('読めませんでした（もう一度押してください）。', true));
        if (nMore && nCursor) list.appendChild(nBtn('k-ntmore', '続きを見る（直近3か月）', nBusy, loadMoreNotes));
        if (HS.has) list.appendChild(historyCard(HS, function () { draw(); }));
        if (!(NB && NO.has)) return;
        var bm = Number(NB.slice(5, 7));
        var oc = el('div', { class: 'k-card k-oldnotes', style: 'display:flex;flex-direction:column;gap:8px;margin-top:8px;' });
        oc.appendChild(el('button', { type: 'button', class: 'k-dayrow k-oldtoggle', 'aria-expanded': NO.open ? 'true' : 'false', style: 'min-height:44px;',
          onclick: function () { NO.open = !NO.open; if (NO.open && !NO.loaded) loadOlderNotes(); else draw(); } }, [
          el('span', { style: 'font-weight:700;', text: '3か月より前のメモ' }), el('span', { class: 'k-sub', text: bm + '月より前 ' + (NO.open ? '▾' : '›') })]));
        if (NO.open) {
          var os = NO.rows.filter(function (n) { return !filt.tag || n.tag === filt.tag; });
          os.forEach(function (n) { oc.appendChild(noteItem(n)); });
          if (NO.busy && !NO.loaded) oc.appendChild(msg('読み込み中…'));
          if (NO.loaded && !os.length && !NO.err) oc.appendChild(msg(NO.rows.length ? 'このタグのメモはありません。' : '3か月より前のメモはありません。'));
          if (NO.err) oc.appendChild(msg(NO.err, true));
          if (NO.loaded ? (NO.more === true && NO.cursor) : !!NO.err) oc.appendChild(nBtn('k-ntolder', NO.loaded ? 'もっと前を見る（20件ずつ）' : 'もう一度読む', NO.busy, loadOlderNotes));
        }
        list.appendChild(oc);
      }
      draw();
    });
  }

  // ---------------------------------------------------------------- 過去のまとめ（設計62 段2・I96）
  var HISTORY_MAX = 4000;
  /** 鍵の順を固定した JSON（辞書順・入れ子も・null と undefined の鍵は落とす）。番号の元（設計62 §6-4） */
  function stableJson(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(function (x) { return x === undefined ? 'null' : stableJson(x); }).join(',') + ']';
    return '{' + Object.keys(v).filter(function (k) { return v[k] !== null && v[k] !== undefined; }).sort().map(function (k) { return JSON.stringify(k) + ':' + stableJson(v[k]); }).join(',') + '}';
  }
  /**
   * 渡した obj から決まる番号：prefix + SHA-256(トレーナー + '\n' + 安定 JSON) の先頭40字（同じ obj なら同じ番号）。何を obj に入れるか（中身だけか・画面の印も入れるか）は呼ぶ側が決める。
   *   ★計算できない端末は null（乱数で代えない＝再送で二重に入る経路を作らない）
   */
  function reqIdFrom(prefix, obj) {
    try {
      if (!window.crypto || !crypto.subtle || !window.TextEncoder) return Promise.resolve(null);
      var tid = String((window.state && state.trainerId) || '');
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(tid + '\n' + stableJson(obj))).then(function (b) {
        return prefix + Array.prototype.map.call(new Uint8Array(b), function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('').slice(0, 40);
      }, function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }
  function ymLabel(m) { var p = String(m || '').split('-'); return p.length === 2 ? (+p[0]) + '年' + (+p[1]) + '月' : String(m || ''); }
  function periodLabel(f, t) { return f === t ? ymLabel(f) : ymLabel(f) + '〜' + ymLabel(t); }
  /** 指導の履歴の「過去のまとめ」のカード（ブロックを新しい順・3行で畳む・全文・直す）と「まとめ待ち」の月 */
  function historyCard(HS, redraw) {
    var c = el('div', { class: 'k-card k-history', style: 'display:flex;flex-direction:column;gap:8px;margin-top:8px;' });
    c.appendChild(el('div', { class: 'k-h', style: 'margin:0;', text: '過去のまとめ' }));
    if (HS.history === null) c.appendChild(msg('まとめを読めませんでした（開き直すともう一度読みます）。', true));
    else if (!HS.history.length) c.appendChild(helpRow(msg('まだありません'), '原本は「3か月より前のメモ」から見られます。', 'k-hnone'));
    (HS.history || []).forEach(function (h) {
      var full = !!HS.open[h.id];
      var b = el('div', { class: 'k-hblock', style: 'border-top:1px solid var(--k-line,#e5e0d8);padding-top:8px;display:flex;flex-direction:column;gap:6px;' });
      b.appendChild(el('div', { style: 'font-weight:700;', text: periodLabel(h.from, h.to) + (h.origin === 'import' ? '（取り込み）' : '') }));
      b.appendChild(el('div', { class: 'k-hbody' + (full ? '' : ' k-hclamp'), style: 'white-space:pre-wrap;font-size:14px;line-height:1.7;', text: h.body }));
      b.appendChild(el('div', { style: 'display:flex;gap:12px;' }, [
        el('button', { type: 'button', class: 'k-btn out small k-hfull', style: 'min-height:44px;margin:0;flex:1;', text: full ? '畳む' : '全文', onclick: function () { HS.open[h.id] = !full; redraw(); } }),
        el('button', { type: 'button', class: 'k-btn out small k-hedit', style: 'min-height:44px;margin:0;flex:1;', text: '直す', onclick: function () { historySub(cur.body, { digestId: h.id, rev: h.rev, from: h.from, to: h.to, body: h.body }); } })]));
      c.appendChild(b);
    });
    if (HS.pending === null) c.appendChild(msg('まとめ待ちの月を読めませんでした。', true));
    (HS.pending || []).forEach(function (pm) {
      c.appendChild(el('button', { type: 'button', class: 'k-dayrow k-hpending', style: 'min-height:44px;', onclick: function () { historySub(cur.body, { month: pm.month, from: pm.month, to: pm.month, body: '' }); } }, [
        el('span', { style: 'font-weight:700;', text: 'まとめ待ち：' + ymLabel(pm.month) }), el('span', { class: 'k-sub', text: 'メモ ' + pm.n + '件 ›' })]));
    });
    if (HS.trunc) c.appendChild(el('div', { class: 'k-sub', style: 'font-size:12px;', text: '数が多いため、新しい分だけを表示しています。' }));
    c.appendChild(el('button', { type: 'button', class: 'k-btn out k-hnew', style: 'min-height:44px;margin:0;', text: '＋ まとめを書く', onclick: function () { historySub(cur.body, { from: '', to: '', body: '' }); } }));
    return c;
  }
  /**
   * まとめを書く・直す画面。o＝{ digestId?, rev?, from, to, body, month? }（month＝まとめ待ちの月：その月の指導メモを上に並べる）
   *   ★送るのは k_saveHistory だけ。ログインの取り直しは同じ画面へ戻す（kind:'history'・氏名なし・I62）
   */
  function historySub(box, o) {
    navPush({ cid: cur.customerId, tab: 'notes', sub: 'history' });
    box.innerHTML = '';
    entryHead(o.digestId ? 'まとめを直す' : 'まとめを書く', '指導の履歴に戻る');
    var wrap = el('div', { class: 'k-hsub', style: 'display:flex;flex-direction:column;gap:10px;' });
    box.appendChild(wrap);
    var askedFor = cur.customerId;
    if (o.month) {
      var mc = card(ymLabel(o.month) + 'の指導メモ', []), mlist = el('div', { class: 'k-tl' }), mBusy = false, mCursor = null, mMore = false;
      mc.appendChild(mlist); wrap.appendChild(mc);
      var mload = function () {
        if (mBusy) return;
        mBusy = true;
        var moreB = mc.querySelector('.k-hmore'); if (moreB) moreB.remove();
        kRead('k_notes', mCursor ? { customerId: askedFor, cursor: mCursor } : { customerId: askedFor, month: o.month }).then(function (x) {
          mBusy = false;
          if (cur.customerId !== askedFor || !mc.isConnected) return;
          if (!x || !x.success || !Array.isArray(x.notes)) { mc.appendChild(msg('メモを読めませんでした（まとめは書けます）。', true)); return; }
          x.notes.forEach(function (n) { mlist.appendChild(el('div', { class: 'k-tl-item' }, [el('div', { class: 'k-sub', text: md(n.session_date) }), el('div', { class: 'k-card', style: 'padding:10px;margin-top:4px;' }, [noteView(n)])])); });
          mMore = x.more === true; mCursor = typeof x.nextCursor === 'string' ? x.nextCursor : null;
          if (mMore && mCursor) mc.appendChild(el('button', { type: 'button', class: 'k-btn out k-hmore', style: 'min-height:44px;', text: '続きを見る（20件ずつ）', onclick: mload }));
        }, function () { mBusy = false; if (mc.isConnected) mc.appendChild(msg('メモを読めませんでした（まとめは書けます）。', true)); });
      };
      mload();
    }
    var fFrom = el('input', { type: 'month', class: 'k-in k-hfrom', 'aria-label': 'いつから', value: o.from || '' });
    var fTo = el('input', { type: 'month', class: 'k-in k-hto', 'aria-label': 'いつまで', value: o.to || '' });
    var ta = el('textarea', { rows: '10', class: 'k-memo k-hta', maxlength: String(HISTORY_MAX), 'aria-label': 'まとめ' });
    ta.value = o.body || '';
    var cnt = el('div', { class: 'k-sub', style: 'text-align:right;font-size:12px;' });
    function drawCnt() { cnt.textContent = ta.value.length + '／' + HISTORY_MAX + '字'; }
    ta.oninput = drawCnt; drawCnt();
    var c = card('期間とまとめ', [
      el('div', { style: 'display:flex;gap:8px;align-items:center;' }, [fFrom, el('span', { text: '〜' }), fTo]),
      ta, cnt, el('div', { class: 'k-note-hint', style: 'margin:0;', text: '痛み・診断・服薬はここに書かず「注意すること」へ' })]);
    wrap.appendChild(c);
    var err = el('div', { class: 'k-msg bad k-herr', role: 'alert', style: 'display:none;' });
    wrap.appendChild(err);
    var sending = false;
    //   ★作る画面の印（関門② 段2 2周目）：作るときの番号は「この画面の印＋中身」から。開き直した新しい画面は別の印＝作って消した同じ中身をもう一度作れる。
    //     ログインの取り直しの退避には印も入れる（戻った画面で同じ中身なら同じ番号）。直す・消す・戻すは digestId と rev が入るので中身だけで決める
    var nonce = typeof o.nonce === 'string' && o.nonce ? o.nonce : newReqId();
    function data(body) { return { digestId: o.digestId || null, rev: o.digestId ? o.rev : 0, from: fFrom.value, to: fTo.value, body: body, month: o.month || null, nonce: nonce }; }
    function send(body) {
      if (sending) return;
      var dt = data(body);
      var params = { customerId: askedFor, rev: dt.rev, body: body, origin: 'trainer' };
      if (dt.digestId) params.digestId = dt.digestId;
      if (body) { params.periodFrom = dt.from; params.periodTo = dt.to; }
      sending = true; err.style.display = 'none';
      //   ★番号（関門② 段2）：作るときは「画面の印＋中身」＝同じ画面の A→B→A・ログインの取り直しで戻った画面では同じ番号／新しく開いた画面は別の番号。直す・消す・戻すは中身（digestId・rev を含む）だけ
      reqIdFrom('his-', dt.digestId ? params : { p: params, n: nonce }).then(function (reqId) {
        if (!reqId) { sending = false; err.textContent = 'この端末では保存できません（暗号の機能が使えません）。別の端末で開いてください。'; err.style.display = ''; return; }
        return kWrite('k_saveHistory', params, reqId, { kind: 'history', data: dt }).then(function (w) {
        sending = false;
        if (!w || !w.success) { err.textContent = errText(w); err.style.display = ''; return; }
        open(askedFor, cur.name, 'notes', null, 'replace');
        });
      }).then(null, function () { sending = false; err.textContent = errText(null); err.style.display = ''; });
    }
    var bar = el('div', { class: 'k-savebar' });
    bar.appendChild(el('button', { type: 'button', class: 'k-btn k-hsave', text: '保存する', onclick: function () {
      var body = String(ta.value || '').trim();
      if (!body) { err.textContent = 'まとめを入れてください（消すときは下の「このまとめを消す」）。'; err.style.display = ''; return; }
      if (!/^\d{4}-\d{2}$/.test(fFrom.value) || !/^\d{4}-\d{2}$/.test(fTo.value) || fFrom.value > fTo.value) { err.textContent = '期間（いつから〜いつまで）を選んでください。'; err.style.display = ''; return; }
      send(body);
    } }));
    if (o.digestId) bar.appendChild(el('button', { type: 'button', class: 'k-btn out k-danger k-hdel', style: 'margin-top:8px;', text: 'このまとめを消す', onclick: function () {
      if (!window.confirm('このまとめを消しますか？（元のメモと記録は消えません）')) return;
      send('');
    } }));
    wrap.appendChild(bar);
  }

  function noteForm(draftData) {
    //   モック K5：社内メモ（お客様には見えません）のカード＋保存は下に固定。日付は見出し（押すと変えられる）
    //   ★体調・次回やることはモックに無いが、概要の「直近の指導」に出る情報なので残す
    var c = el('div', { class: 'k-card', style: 'display:flex;flex-direction:column;gap:10px;' }, [
      el('div', { class: 'k-headrow', style: 'margin:0;' }, [helpRow(el('div', { style: 'font-size:15px;font-weight:700;', text: '社内メモ' }), NOTE_HELP_TEXT, 'k-notehelp2'), el('span', { class: 'k-chip-h', style: 'background:#f0f3f7;color:var(--k-sub);', text: 'お客様には見えません' })])]);
    var d = field('日付', (draftData && draftData.sessionDate) || today(), 'date'); d.el.max = today(); d.el.setAttribute('data-nodirty', '1');
    var hdDate = cur.root && cur.root.querySelector('.k-entrytext'), hdText = cur.root && cur.root.querySelector('.k-entrydate');
    function showDate() { if (hdText) hdText.textContent = (cur.name ? cur.name + ' 様 ／ ' : '') + mdw(d.get() || today()) + ' ▾'; }
    if (hdDate) { d.el.className = 'k-dateover'; d.el.setAttribute('aria-label', 'メモの日付を変える'); hdDate.appendChild(d.el); d.el.addEventListener('change', showDate); showDate(); }
    else c.appendChild(d.row);
    var body = field('', draftData && draftData.body, 'area', { maxlength: String(NOTE_MAX), 'aria-label': '社内メモ', placeholder: NOTE_PH });
    c.appendChild(body.el);
    var tag = pills(TAGS.filter(function (t) { return t[0] !== 'body'; }), draftData && draftData.tag ? [draftData.tag] : [], { single: true });
    c.appendChild(tag.el);
    var cond = pills([['good', '体調：良い'], ['normal', '体調：普通'], ['bad', '体調：悪い']], draftData && draftData.condition ? [draftData.condition] : [], { single: true });
    c.appendChild(cond.el);
    var next = field('次回やること', draftData && draftData.nextPlan, 'area', { maxlength: '500', placeholder: NEXT_PH });
    c.appendChild(next.row);
    //   設計83：健康の帯と「保存すると…戻ります」は外し、見出しの ? と欄の中（placeholder）へ（I55）
    var reqId = newReqId();
    var bar = el('div', { class: 'k-savebar' });
    bar.appendChild(el('button', { class: 'k-btn', text: '保存する', onclick: function () {
      var data = { sessionDate: d.get(), tag: tag.get()[0] || '', condition: cond.get()[0] || '', body: body.get(), nextPlan: next.get() };
      if (!data.condition && !data.body && !data.nextPlan) { window.alert('体調か内容を入れてください。'); return; }
      //   タグは新しい項目＝古い Worker では捨てられる。タグを付けたときだけ版を確かめる（タグなしのメモは古い Worker でも同じ意味で残る）
      if (data.tag && !schemaOk({ karteSchema: cur.notesSchema })) { window.alert(SCHEMA_MSG); return; }
      var params = { customerId: cur.customerId }; for (var k in data) params[k] = data[k];
      kWrite('k_addNote', params, reqId, { kind: 'note', data: data }).then(function (w) {
        if (!w || !w.success) { window.alert(errText(w)); return; }
        open(cur.customerId, cur.name, 'notes', null, 'replace');
      });
    } }));
    return el('div', { style: 'display:flex;flex-direction:column;gap:12px;' }, [c, bar]);
  }

  function reflectForm(draftData) {
    var dd = draftData || {};
    var c = card('変化の理由を確かめる', [msg('体組成の変化について、当てはまる理由を選び、次回の方針を残します。')]);
    var groups = {};
    REASON_GROUPS.forEach(function (g) {
      var tbl = REASONS.filter(function (x) { return x[2] === g[0]; });
      groups[g[0]] = pills(tbl, (dd.reasons || []).filter(function (k) { return tbl.some(function (x) { return x[0] === k; }); }));
      c.appendChild(el('div', { class: 'k-sub', style: 'font-weight:700;margin:8px 0 6px;', text: g[1] }));
      c.appendChild(groups[g[0]].el);
    });
    c.appendChild(el('div', { style: 'height:12px;' }));
    var chk = field('次回確かめること', dd.nextCheck, 'text', { maxlength: '500' });
    var plan = field('次回の方針', dd.nextPlan, 'text', { maxlength: '500' });
    c.appendChild(chk.row); c.appendChild(plan.row);
    var reqId = newReqId();
    c.appendChild(el('button', { class: 'k-btn', text: '履歴に残す', onclick: function () {
      var reasons = []; REASON_GROUPS.forEach(function (g) { reasons = reasons.concat(groups[g[0]].get()); });
      var data = { sessionDate: today(), tag: 'body', reasons: reasons, nextCheck: chk.get(), nextPlan: plan.get() };
      if (!reasons.length && !data.nextCheck && !data.nextPlan) { window.alert('理由か方針を入れてください。'); return; }
      if (!schemaOk({ karteSchema: cur.notesSchema })) { window.alert(SCHEMA_MSG); return; }
      var params = { customerId: cur.customerId }; for (var k in data) params[k] = data[k];
      kWrite('k_addNote', params, reqId, { kind: 'reflectNote', data: data }).then(function (w) {
        if (!w || !w.success) { window.alert(errText(w)); return; }
        open(cur.customerId, cur.name, 'notes', null, 'replace');
      });
    } }));
    return c;
  }

  // ---------------------------------------------------------------- 契約
  //   契約・会員（2026-11-05 整理：契約の一覧＋末尾に「管理」＝同意の記録・退会と再入会の記録。概要から移した）
  //   ★契約が読めない（担当外）・契約が無いときも「管理」は出す（同意の記録は従来どおり誰でも・退会と再入会は担当だけ＝従来の条件のまま）
  function tabContract(box, draft) {
    box.appendChild(msg('読み込み中…'));
    var askedFor = cur.customerId;
    Promise.all([kRead('k_contract', { customerId: askedFor }), loadSummary()]).then(function (rs) {
      if (cur.customerId !== askedFor || cur.tab !== 'contract') return;
      var r = rs[0], sm = rs[1];
      box.innerHTML = '';
      box.appendChild(el('div', { class: 'k-sub', style: 'letter-spacing:.08em;padding:0 2px;', text: '契約' }));
      if (r && r.code === 'FORBIDDEN') box.appendChild(msg('担当外のお客様の契約は表示されません。'));
      else if (!r || !r.success) box.appendChild(msg(errText(r), true));
      else if (!(r.contracts || []).length) box.appendChild(msg('契約の記録が見つかりませんでした。'));
      else r.contracts.forEach(function (c) {
        var d0 = c.startMs ? new Date(c.startMs + 9 * 3600000).toISOString().slice(0, 10) : '?';
        var d1 = c.endMs ? new Date(c.endMs + 9 * 3600000).toISOString().slice(0, 10) : '';
        var nowMs = Date.now(), live = c.startMs && c.startMs <= nowMs && (!c.endMs || nowMs <= c.endMs + 86400000);   // 終了日の当日いっぱいは有効
        box.appendChild(el('div', { class: 'k-card' }, [
          el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;' }, [
            el('div', { class: 'k-h', style: 'margin:0;', text: [c.type, c.course].filter(Boolean).join('・') || '契約' }),
            live ? el('span', { class: 'k-chip-h', text: 'いま有効' }) : null]),
          el('div', { class: 'k-sub', text: d0 + ' 〜 ' + (d1 || '（期限なし）') }),
          el('div', { style: 'font-size:14px;margin-top:4px;', text: (c.freq ? '月' + c.freq + '回　' : '') + (c.tickets ? 'チケット' + c.tickets + '枚　' : '') + (c.trainer ? '担当：' + c.trainer : '') })
        ]));
      });
      //   管理（ときどき使う記録）
      if (!sm || !sm.success) return;
      var adm = el('div', { class: 'k-admin' }, [el('div', { class: 'k-h', style: 'margin:0;color:var(--k-sub);', text: '管理（ときどき使う記録）' })]);
      var cs = sm.consent ? sm.consent.state : 'none';
      var cAt = sm.consent && typeof sm.consent.changedAt === 'number' ? (function (t) { return (t.getUTCMonth() + 1) + '/' + t.getUTCDate(); })(new Date(sm.consent.changedAt + 9 * 3600000)) : '';
      var cHow = sm.consent && sm.consent.byMember ? '（会員画面）' : (sm.consent && sm.consent.method === 'paper' ? '（紙）' : (sm.consent && sm.consent.method === 'line' ? '（LINE）' : ''));
      //   紙で同意済みのまま、会員画面では「同意しない」と答えた（紙の同意は有効のまま・止めずに見せる・CEO 裁定 2026-11-16）
      if (cs === 'agreed' && sm.consent && sm.consent.memberDeclined === true) cHow += '／会員画面では同意しなかった（紙は同意済み）';
      adm.appendChild(el('div', {}, [
        el('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;' }, [
          el('div', { style: 'font-size:14px;font-weight:700;', text: '健康情報の取り扱いの同意' }),
          el('div', { style: 'font-size:12px;color:' + (cs === 'agreed' ? 'var(--k-acc)' : 'var(--k-warn)') + ';', text: cs === 'agreed' ? '同意済み ' + cAt + cHow : (cs === 'revoked' ? '撤回済み ' + cAt : '同意待ち') })]),
        consentRow(sm.consent)]));
      adm.appendChild(recConsentRow(sm.recConsent, sm.recVerbal));
      if (sm.assigned) adm.appendChild(membershipCard(draftFor(draft, 'membership') ? draft.data : null));
      box.appendChild(adm);
    });
  }

  // ---------------------------------------------------------------- お客様の見え方（設計35 C2）
  //   k_memberPreview の応答（会員の c_myKarte と同じ形＋枚の mnoteId・rev・sessionId・authorIsMe）を、会員の画面と同じ部品（index.html の MemberKarteView）で描く
  //   ★「直す」「消す」は書いた本人（authorIsMe）かオーナーだけ。消すは確かめてから
  //   ★表示は部品の中で textContent（ここでは HTML を組み立てない）
  var PREVIEW_TABS = [['home', '概要'], ['body', '体組成'], ['training', 'トレーニング'], ['notes', '指導の履歴'], ['contract', '契約']];
  function memberPreviewSub(box, mode, tab0, restoreEdit) {   // restoreEdit＝読み直しの前に直していた枚（退避から戻す）
    navPush({ cid: cur.customerId, tab: 'summary', sub: 'mpreview' }, mode);
    box.innerHTML = '';
    cur.dirty = false;
    entryHead('お客様の見え方', '概要に戻る');
    var askedFor = cur.customerId, tab = tab0 || 'home', data = null, ui = { metric: 'weight', ex: '', openDay: '' };
    var seg = el('div', { class: 'k-pills', style: 'gap:6px;', role: 'tablist' });
    var area = el('div', { class: 'k-mpreview', style: 'display:flex;flex-direction:column;gap:10px;' });
    box.appendChild(el('div', { class: 'k-sub', text: 'お客様の画面と同じ組み立てで出しています。「お客様へ」は保存した時点でお客様に見えます。' }));
    box.appendChild(seg); box.appendChild(area);
    function reload() { memberPreviewSub(box, 'none', tab); }
    function draw() {
      seg.innerHTML = '';
      //   トレーニングのタブはお客様の画面と同じく常に出す。training が載らないときの「現在準備中です」は描く部品（MemberKarteView）が出す
      PREVIEW_TABS.forEach(function (p) {
        seg.appendChild(el('button', { type: 'button', role: 'tab', class: 'k-pill' + (p[0] === tab ? ' on' : ''), 'aria-selected': p[0] === tab ? 'true' : 'false', text: p[1], onclick: function () { tab = p[0]; draw(); } }));
      });
      area.innerHTML = '';
      if (!window.MemberKarteView) { area.appendChild(msg('表示の部品が読み込まれていません。画面を開き直してください。', true)); return; }
      if (!data) { area.appendChild(msg('読み込み中…')); return; }
      if (!data.success) { area.appendChild(msg(errText(data), true)); return; }
      window.MemberKarteView.tab(area, data, tab, { ui: ui, goTab: function (t2) { tab = t2; draw(); }, noteActions: noteActions, showTagOnly: true,
        remainNote: '残り回数は、お客様の画面ではここに出ます（予約画面の残数と同じ）。',
        homeNote: 'お客様の概要には、予約とご利用状況だけが出ます（目標と進み具合は体組成のタブに出ます）。' });
    }
    //   枚の操作（指導の履歴のタブ）
    function noteActions(n, cardEl) {
      if (!n || !n.mnoteId || !(n.authorIsMe === true || (window.state && state._isOwner))) return null;
      //   ★読み直しの前に直していた枚なら、同じカードで編集を開き直して入力を戻す（1回だけ）
      if (restoreEdit && restoreEdit.mnoteId === n.mnoteId) { var re = restoreEdit; restoreEdit = null; setTimeout(function () { if (cardEl.isConnected) editNote(n, cardEl, re); }, 0); }
      return el('div', { style: 'display:flex;gap:12px;margin-top:4px;' }, [
        el('button', { type: 'button', class: 'k-btn out small', text: '直す', 'aria-label': md(n.date) + 'のお客様への欄を直す', onclick: function () { editNote(n, cardEl); } }),
        el('button', { type: 'button', class: 'k-btn out small k-danger', style: 'margin-left:auto;', text: '消す', 'aria-label': md(n.date) + 'のお客様への欄を消す', onclick: function () {
          if (!window.confirm(md(n.date) + ' の「お客様へ」を消しますか？\nお客様の画面からも消えます。')) return;
          kWrite('k_deleteMemberNote', { mnoteId: n.mnoteId, rev: n.rev }, newReqId()).then(function (w) {
            if (!w || !w.success) { window.alert(errText(w)); return; }
            if (cur.customerId === askedFor) reload();
          });
        } })]);
    }
    //   日のタグ：その枚の tags だけを使う（日付から推測しない＝同じ日に2回あっても取り違えない・Codex 関門②）。
    //     載っていなければ null＝この画面ではタグを直させない（空から作って上書きしない）
    function tagsOf(n) { return Array.isArray(n.tags) ? n.tags.slice() : null; }
    function editNote(n, cardEl, re) {   // re＝退避から戻す入力（rev はいまの枚のものを使う＝古ければ Worker が CONFLICT）
      var known = tagsOf(n);
      //   タグを直せるのは、タグが分かっていて、トレーニングに付いた枚だけ（トレーニングの無い枚のタグは会員に出ない）
      var tagsEditable = !!known && !!n.sessionId;
      var m = { message: String(n.message || ''), todo: (Array.isArray(n.todo) ? n.todo : []).concat(['', '', '']).slice(0, MEMBER_MAX.todo), tags: (known || []).filter(function (x) { return DAY_TAGS.indexOf(x) >= 0; }) };
      var reqId = newReqId(), busy = false, tagsTouched = false;
      if (re && re.rev === n.rev) {
        m.message = String(re.message || ''); m.todo = (Array.isArray(re.todo) ? re.todo : []).concat(['', '', '']).slice(0, MEMBER_MAX.todo);
        if (re.tagsTouched && Array.isArray(re.tags)) { m.tags = re.tags.filter(function (x) { return DAY_TAGS.indexOf(x) >= 0; }); tagsTouched = true; }
        if (typeof re.reqId === 'string') reqId = re.reqId;
      } else if (re) window.alert('この欄はほかの操作で更新されていたため、入力していた内容は戻せませんでした。いまの内容を確かめてから直してください。');   // ★編集は送った鍵だけ置き換わる＝タグは触ったときだけ送る
      cardEl.innerHTML = '';
      cardEl.appendChild(el('div', { style: 'font-size:14px;font-weight:700;color:var(--k-acc);', text: md(n.date) + ' のお客様に見える欄を直す' }));
      var ta = el('textarea', { rows: '4', maxlength: String(MEMBER_MAX.message), 'aria-label': 'お客様へ', class: 'k-memo' }); ta.value = m.message;
      ta.oninput = function () { m.message = ta.value; };
      cardEl.appendChild(ta);
      m.todo.forEach(function (v, i) {
        var ti = el('input', { type: 'text', maxlength: String(MEMBER_MAX.todoLen), 'aria-label': '次回までに ' + (i + 1) + 'つ目', autocomplete: 'off', style: 'box-sizing:border-box;width:100%;min-height:44px;border:1px solid #8692a6;border-radius:10px;padding:0 10px;font-size:16px;background:#fff;font-family:inherit;' });
        ti.value = v || ''; ti.oninput = function () { m.todo[i] = ti.value; };
        cardEl.appendChild(ti);
      });
      var tg = el('div', { class: 'k-pills', style: 'gap:6px;' });
      function drawTags() {
        tg.innerHTML = '';
        DAY_TAGS.forEach(function (x) {
          var onT = m.tags.indexOf(x) >= 0;
          tg.appendChild(el('button', { type: 'button', class: 'k-pill' + (onT ? ' on' : ''), 'aria-pressed': onT ? 'true' : 'false', text: x, onclick: function () {
            var k = m.tags.indexOf(x);
            if (k >= 0) m.tags.splice(k, 1); else { if (m.tags.length >= MEMBER_MAX.tags) { window.alert('日のタグは' + MEMBER_MAX.tags + 'つまでです。'); return; } m.tags.push(x); }
            tagsTouched = true; drawTags();
          } }));
        });
      }
      if (tagsEditable) { drawTags(); cardEl.appendChild(tg); }
      var saveB = el('button', { type: 'button', class: 'k-btn', text: '保存する', onclick: function () {
        if (busy) return;
        var mem = memberOf(m);
        if (!mem) { window.alert('空にするときは「消す」を使ってください。'); return; }
        if (!n.sessionId && !mem.message && !(mem.todo && mem.todo.length)) { window.alert('トレーニングの記録が無い日は、「お客様へ」か「次回までに」を残してください。消すときは「消す」を使ってください。'); return; }
        busy = true; saveB.textContent = '送信中…';
        var body = { mnoteId: n.mnoteId, rev: n.rev, message: mem.message, todo: mem.todo };   // 本文の最上位に置く（member で包まない）
        if (tagsTouched) body.tags = mem.tags;
        kWrite('k_saveMemberNote', body, reqId, { kind: 'sub', sub: 'mpreview', tab: 'summary', cid: askedFor, edit: { mnoteId: n.mnoteId, rev: n.rev, message: m.message, todo: m.todo.slice(), tags: m.tags.slice(), tagsTouched: tagsTouched, reqId: reqId } }).then(function (w) {
          busy = false; saveB.textContent = '保存する';
          if (!w || w.code === 'BAD_RESPONSE') { window.alert('結果を確かめられませんでした。もう一度「保存する」を押すと同じ内容で送ります（二重にはなりません）。'); return; }
          if (w.code === 'BAD_STATE') { window.alert('全部を空にするときは「消す」を使ってください。'); return; }
          if (!w.success) { window.alert(errText(w)); return; }
          if (cur.customerId === askedFor) reload();
        }, function () { busy = false; saveB.textContent = '保存する'; window.alert('結果を確かめられませんでした。もう一度「保存する」を押すと同じ内容で送ります（二重にはなりません）。'); });
      } });
      cardEl.appendChild(el('div', { class: 'k-grid2', style: 'margin-top:4px;' }, [saveB, el('button', { type: 'button', class: 'k-btn out', text: 'やめる', onclick: function () { cur.dirty = false; draw(); } })]));
      cardEl.appendChild(el('div', { class: 'k-note-hint', style: 'margin:0;', text: '保存するとお客様の画面にそのまま出ます。痛み・診断・社内のことは書かない' }));
    }
    draw();
    kRead('k_memberPreview', { customerId: askedFor }).then(function (r) {
      if (cur.customerId !== askedFor || !area.isConnected) return;   // ★頼んだお客様＝いまのお客様のときだけ
      data = r || { success: false, code: 'BAD_RESPONSE' };
      draw();
    });
  }

  // ---------------------------------------------------------------- 一覧
  var FLAG = {
    caution: ['注意あり', null, 'soft'],
    noNextBooking: ['次の予約なし', '予約の同期を確認中'],
    recordStale: ['記録が30日以上ない', '記録の準備中'],
    contractEnding: ['契約の終了が近い', '契約を確認中'],
    paymentPending: ['支払い待ち', '残数を確認中'],
    hearingMissing: ['ヒアリング未記入', null, 'soft'],
    consentPending: ['同意待ち', null, 'soft']
  };
  //   声かけの印（並べ替えに使う）。注意・未記入・同意待ちは並べ替えに入れない（毎回上に来てしまう）
  var CALL_FLAGS = ['noNextBooking', 'recordStale', 'contractEnding', 'paymentPending'];
  function openBoard(after, acc, mode) {
    if (!after) navPush({ board: 1 }, mode);   // 「さらに表示」は積まない
    var root = ensureRoot(); root.innerHTML = ''; root.classList.remove('k-entry');
    var wrap = el('div', { class: 'k-wrap' });
    cur.custWrap = null; cur.sideCtx = null; wide.split = null;   // 設計74：カルテの一覧は広くしない
    wrap.appendChild(el('div', { class: 'k-head' }, [el('div', { class: 'k-head-row' }, [
      el('button', { class: 'k-back', 'aria-label': 'カルテを閉じる', text: '←', onclick: exitKarte }),
      el('div', { class: 'k-name', style: 'flex:1;', text: 'カルテの一覧' })])]));
    var filt = el('div', { class: 'k-pills', style: 'gap:6px;padding:12px 14px 0;' });
    var list = el('div', { class: 'k-body' });
    wrap.appendChild(filt); wrap.appendChild(list); root.appendChild(wrap);
    list.appendChild(msg('読み込み中…'));
    kRead('k_board', after ? { after: after } : {}).then(function (r) {
      list.innerHTML = '';
      if (!r || !r.success) { list.appendChild(msg(errText(r), true)); return; }
      var all = (acc || []).concat(r.customers || []);
      all.sort(function (a, b) { return score(b.flags) - score(a.flags); });
      var mode = 'call';
      [['call', '声かけが要る'], ['hearing', 'ヒアリング未記入'], ['all', 'すべて']].forEach(function (m) {
        filt.appendChild(el('button', { type: 'button', class: 'k-pill', text: m[1], onclick: function () { mode = m[0]; draw(); } }));
      });
      function draw() {
        Array.prototype.forEach.call(filt.children, function (b, i) { b.className = 'k-pill' + (['call', 'hearing', 'all'][i] === mode ? ' on' : ''); });
        Array.prototype.slice.call(list.querySelectorAll('.k-card,.k-msg,.k-btn')).forEach(function (n) { n.remove(); });
        var shown = all.filter(function (c) { return mode === 'all' || (mode === 'call' ? score(c.flags) > 0 : c.flags.hearingMissing === true); });
        shown.forEach(function (c) {
          var tags = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;' });
          Object.keys(FLAG).forEach(function (k) {
            var v = c.flags[k];
            if (v === true) tags.appendChild(el('span', { class: 'k-flag' + (FLAG[k][2] ? ' ' + FLAG[k][2] : ''), text: FLAG[k][0] }));
            else if (k === 'recordStale' && v === 'none') tags.appendChild(el('span', { class: 'k-flag', text: '体組成の記録なし' }));
            else if (typeof v === 'string' && v !== 'none' && FLAG[k][1]) tags.appendChild(el('span', { class: 'k-flag grey', text: FLAG[k][1] }));
          });
          var initial = String(c.name || '').slice(0, 1);
          list.appendChild(el('div', { class: 'k-card', style: 'cursor:pointer;', role: 'button', tabindex: '0', onclick: function () { open(c.customerId, c.name, 'summary'); } }, [
            el('div', { style: 'display:flex;align-items:center;gap:10px;' }, [
              el('div', { style: 'width:40px;height:40px;border-radius:20px;background:var(--k-acc-l);color:var(--k-acc);display:flex;align-items:center;justify-content:center;font-weight:700;', text: initial }),
              el('b', { style: 'flex:1;min-width:0;font-size:15px;', text: c.name + ' 様' })]), tags]));
        });
        if (!shown.length) list.appendChild(msg(all.length ? 'この条件のお客様はいません。' : '対象のお客様がいません。'));
        if (r.next) list.appendChild(el('button', { class: 'k-btn out', text: 'さらに表示', onclick: function () { openBoard(r.next, all); } }));
      }
      draw();
    });
  }
  function score(f) { var s = 0; CALL_FLAGS.forEach(function (k) { if (f[k] === true || (k === 'recordStale' && f[k] === 'none')) s++; }); return s; }

  // ---------------------------------------------------------------- 読み直した後に戻す
  function resume() {
    var raw = null;
    try { raw = sessionStorage.getItem(DRAFT_KEY); } catch (e) {}
    if (!raw) return;
    var d; try { d = JSON.parse(raw); } catch (e) { d = null; }
    try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) {}
    //   ★戻さないときも読み直し済みの印を消す（残ると、次にトークンが古くなったとき読み直しが永久に止まる）
    if (!d || !d.customerId || Date.now() - Number(d.at || 0) > 30 * 60 * 1000) { try { sessionStorage.removeItem('karte_reauth'); } catch (e) {} return; }
    var tries = 0;
    (function wait() {
      //   トレーナーの起動（state.trainerId）が済むのを待つ
      if (window.state && state.trainerId) {
        //   ★読み直す前の履歴がそのまま残っている＝積み足さず置き換える（戻る回数を増やさない）
        var m = navState() ? 'replace' : undefined;
        if (d.draft && m) d.draft.navMode = 'replace';
        open(d.customerId, d.name, d.tab, d.draft, m);
        //   ★読み直し済みの印はここでは消さない：新しいトークンで書けたとき（doneWrite）に消す。
        //     読み直した後もまだ古ければ、もう一度読み直さずに「LINE から開き直して」を出す（無限に読み直さない）。印は10分で効かなくなる
        window.alert('ログインを更新しました。入力内容を戻したので、もう一度「保存」を押してください。');
        return;
      }
      if (++tries < 40) setTimeout(wait, 500);
      else { try { sessionStorage.removeItem('karte_reauth'); } catch (e) {} }
    })();
  }

  purgeAiReviews();   // 設計51：起動のたびに期限切れ・壊れた一時保存を物理削除する
  window.KarteUI = { open: open, openBoard: openBoard, build: KARTE_BUILD, exPartKey: exPartKey,
    _sheetPlace: function () { return cur.sheetPlace || null; },   // 検査用（設計80：シートの位置合わせが残っていないか）
    //   検査用（純粋な部分だけ）
    _t: { NEED_SCHEMA: NEED_SCHEMA, NEED_SCHEMA_EXT: NEED_SCHEMA_EXT, usesExt: usesExt, exOrder: exOrder, setLineOf: setLineOf, copyInto: copyInto, totalSets: totalSets, memberOf: memberOf, PART_KEYS: PART_KEYS, uncheckedCount: uncheckedCount, wLabel: wLabel, partKeyOf: partKeyOf, DAY_TAGS: DAY_TAGS, buildPayload: buildPayload, reviewFromDraft: reviewFromDraft, reviewBuild: reviewBuild, reviewTally: reviewTally, rvParseLine: rvParseLine, rvTokens: rvTokens, rvForSave: rvForSave, rvRestore: rvRestore, exSuggest: exSuggest, moveIndex: moveIndex, movedIndex: movedIndex, EXERCISE_TABLE: EXERCISE_TABLE, EX_ALIAS: EX_ALIAS, EX_HINTS: EX_HINTS, guessPart: guessPart, partsOf: partsOf, AIR_HASH_MIN: AIR_HASH_MIN, scopeAllows: scopeAllows, aiScope: aiScope, parseMemo: parseMemo, MEMO_VOCAB: MEMO_VOCAB, zeroIssue: zeroIssue, wr: wr, prevSession: prevSession, prevOfExercise: prevOfExercise, partsSince: partsSince, dayDiff: dayDiff, assess: assess, partOf: partOf, exerciseStats: exerciseStats, PURPOSES: PURPOSES, SLIM_AREAS: SLIM_AREAS, REGIONS: REGIONS, TAGS: TAGS, REASONS: REASONS } };
  resume();
})();
