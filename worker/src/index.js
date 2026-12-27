// TOKOWAKA 予約・契約 API（Cloudflare Workers）
//
// 入口はここ1本だけ。すべてのリクエストが
//   ① ID Tokenの署名検証 → ② 役割の確定 → ③ 許可表の照合 → ④ 処理 → ⑤ 応答から機密を落とす
// を必ず通る。個々の処理に権限チェックを書かないので、書き忘れによる穴ができない。
//
// 第1段階の方針：読み取りだけをここで受ける。書き込み（予約・契約）は当面GASのまま。
//   未実装の操作は NOT_IMPLEMENTED を返し、フロントはGASへ落とす。

import { verifyIdToken, resolveRole } from './auth.js';
import { handlePageHit, handlePageHitList } from './routes/pagehits.js';
import { isAllowed, redact, canActOnOther } from './perms.js';
import { routeBoot } from './routes/boot.js';
import { routeCustomerDetail, routeContractList } from './routes/customer.js';
import { routeSlots, routeBookingOptions } from './routes/slots.js';
import { handleIngest } from './routes/ingest.js';
import { handleMailClick, handleMailClickList, handleMailClickLookup } from './routes/mailclick.js';
import { handleCalSync } from './routes/calsync.js';
import { handleCalCompare } from './routes/calcompare.js';
import { handleWriteShadow } from './routes/write-shadow.js';
import { buildQuota, quotaStatus, quotaBehind } from './routes/quota.js';
import { quotaRebuild } from './routes/quota-rebuild.js';
import { remainAllow, remainProbe } from './routes/remain-allow.js';
import { verifyQuota } from './routes/quota-verify.js';
import { handleCalc } from './routes/verify.js';
import { handleJobs, handleJobRead, handleJobRun } from './routes/jobs.js';
import { handleResv } from './routes/resv.js';
import { handleSquadDigest, handleSquadStatus, handleSquadReport, handleSquadReportAck } from './routes/squad.js';
import { KARTE_HANDLERS, isKarteWrite, KARTE_LIMITS } from './routes/karte.js';
import { KARTE_AI_HANDLERS, AI_LIMITS, AI_PATH } from './routes/karte-ai.js';
import { NUMBERS_HANDLERS, handleNumbersClosed, handleNumbersCounts, runNumbersCron } from './routes/numbers.js';
import { TRIAL_HANDLERS, handleTrialRows } from './routes/trial.js';
import { PAY_HANDLERS, PAY_TRAINER_ACTIONS, isPayWrite, handlePaySnapshot, handlePayMerge } from './routes/pay.js';
import { TASK_HANDLERS, isTaskWrite, runTaskHubCron } from './routes/task-hub.js';
import { currentMode as taskHubMode, inScope as taskHubInScope } from './lib/task-hub.js';
import { handleBodyWrite, handleBodyFreeze, handleBodySeries } from './routes/body.js';
import { handleLineWebhook, handleLineTesters, runLineCron } from './routes/line-webhook.js';
import { handleBodyReassign } from './routes/body-reassign.js';
import { compatMyKarte, memberKarteOn } from './routes/member-karte.js';
import { handleMgmtExportHttp } from './routes/mgmt-export.js';
import { MEMBER_CONSENT_HANDLERS, isMemberAction, isMemberWrite } from './routes/member-consent.js';
import { compatMemberStatus, compatTrainers, compatTrainerReservations,
         compatCustomerHome, compatRecurringList, compatBookingOptions,
         compatBoot, compatCustomerCard, rolesTooOld,
         compatTrainerSlots, compatMyReservations, compatVisitHistory } from './routes/compat.js';

// 版の印（/health に載せる・認証不要・個人情報なし）。★Worker を変えて出すたびに上げる。
//   無いと「反映したつもりで入っていない」を外から見分けられない（2026-11-07・設計38 の設置で気づいた）
export const WORKER_BUILD = '2026-12-27b 設計84 §30-1d 契約率の期間を全期間に（体験の記録の最初の行の開始〔MIN(start_at)〕から今まで・今より先は入れない・記録に無い体験を照らす予約の表と締めの明細も同じ範囲・締めた月の回は1文で引く・締めていない月の HPB は範囲と NOT IN で引く・window は { from, to, all, days }〔days は古い画面のための移り変わり＝全期間の日数の切り上げ〕・線 10・3 と継続率は今のまま）／2026-12-27a 設計120 /trial/rows の移り変わり（scope・tag・channel の無い行も受ける）を閉じた＝列は TRIAL_D1_COLS と完全一致だけ／前版 2026-12-26a 設計120 体験の種別のタグ：D1 trial_log に tag と channel（migration 0061・trialSchemaOk・受け口は移り変わりの間 tag・channel の無い行も受ける）・体験タブは「体験ではない」を別に数える／前版 2026-12-25f 設計120 体験報酬なしの体験を契約率の対象外に（D1 trial_log に scope・migration 0060・trialSchemaOk・受け口は移り変わりの間 scope の無い行も受ける・契約率と体験タブは対象外を外し excluded を数える・明細の鍵で引く行も scope を読む）／前版 2026-12-25e 理想の来店頻度は一度書いたら書き直すまで使う（契約の終わりを見ない・レンタルの行も読む）／2026-12-25d 設計84 §30-1c 契約率の母集団を体験の記録（trial_log）に（期間の中・取り消し／rekeyed／カウンセリングを除く・遡った行も同じ・担当は記録の trainer_id・予約の表と締めの明細にあって記録に無い体験は notInLog の件数だけ・予約が取消でも記録が来店なら分母に入れ食い違いを並べる・outside／hpb／manual をやめる）／2026-12-25c 設計84 §31 関門③ 条件：翌月の読み（targetInputs・nextInputs・nextTarget）の失敗を next の state error で返す（出すものが無い none と分ける・nextTrainers は空）・NUMBERS_NEXT を on／2026-12-25b 設計84 §31 翌月のあるべき（NUMBERS_NEXT が on かつ NUMBERS_TARGET が on のときだけ・n_mine に next・n_store に next と nextTrainers〔担当なしはオーナーだけ〕・回数と人数だけ〔金額・会員の鍵なし〕・合計は翌月の枠の行が使える会員の base_freq〔繰越なし〕・退会／休会の内訳は契約の写しから会員ごと〔vhNextOf・終了日が今月以前で翌月を覆う月額の行が無い＝退会・翌月を覆う頻度0＝休会・写しの欠け／要確認／空白／枠との食い違い／月の初めは確認中〕・今月の状態は checking→paused→none→excluded の順に除く・回数券が切れても減らさない・作り置きの世代に付与／覆い方／前借り／作った月／世代／回数券の期間と枚数／契約の写しの会員ごとの変化）／2026-12-25a 設計121 体験の記録で鍵をそろえた古い行（repair=rekeyed）を数えない（n_trial・契約率の材料）／前版 2026-12-24z 設計105 改訂6 op trial_move（招待の体験の開始・終了を動かす・同じ担当と B1 の重なりの見張り・void で元へ）／前版 2026-12-24v 設計120 段A-1 保全部隊の key の一覧（SQ_KEYS）に体験の記録の4つ（trial_key_secret_missing・trial_key_secret_bad・trial_bf_until_bad・trial_route_fail）／前版 2026-12-24u 設計84 §30 関門③ 条件2：契約率の rates に closedState（ok＝締めた月がある／none＝まだ無い／error＝締めの明細を読めなかった・読めなかったときは窓の月を全部 uncovered にして HPB を件数で別に出す）／2026-12-24t 除脂肪体重（lib/body-series.js の lbmOf・synthesizeBody の lbm＝同じ日・同じ出所〔店舗／ご自身〕の体重と体脂肪率が両方あるときだけ 体重×(1−体脂肪率/100)・小数第1位・両方の出所で出せる日は店舗・k_body の rows に lbm と s.lbm・会員のカルテは MEMBER_KARTE_LBM が on のときだけ body に lbm・lbmSource）／2026-12-24s 設計117 改訂2 c_visitHistory の今月の n に今月のこれからの予約（booked で開始が今以後・日本時間で今月中）を足し、counts[0] に内訳 visit・upcoming（先月・先々月は来店だけ・一覧は今のまま）／2026-12-24l 設計84 §30 トレーナーごとの契約率・継続率（NUMBERS_RATES が on のときだけ・n_store に担当ごと・n_mine に自分の分＝分子・分母・期間・未入力・食い違い・判定できない・予約の表に無い・HPB・手入力・結べない明細・重なった行の件数だけ・分母3未満は件数も返さない・母集団に billing の締めの明細の HPB・手入力の体験・予約の表は担当で絞らず読み最新の1行を選んでから数える・bookings(b1_event_id) の索引 migration 0059・作り置きの世代に trial_log・関門②通過）／2026-12-24k 設計117 改訂1 c_visitHistory の counts に of（その月の月額の契約の回数＝残数の「月N回」と同じ・calc_contract_rows を割当器と同じ選び方で・材料が I53 で古い／要確認／回数券だけ／契約なし／0回の月は付けない）／2026-12-24a 設計117 来店の履歴 c_visitHistory（お客様の詳細のいちばん下・今月／先月／先々月の来店の回数と3か月の一覧・booked で開始が過ぎた回＝来店・consumed＝当日取消は数えず一覧だけ・cancelled／changed は出さない・見られる範囲は canSeeCustomer・写しが古い／I79 の門で答えない＝GAS へ）／2026-12-23a 設計105 改訂5：取り込みの calendarToBooking が招待の体験（kind trial・trial_no_ticket／trial_no_b1）を受ける・cal_session も同じ B1 の仮押さえを閉じる（released を op の控えと outbox に・印の付け替えの job）／前版 2026-12-22y 数値の作り置きの世代に予約・枠・会員の版の書き換えを足す（関門② 中）／2026-12-22x 数値：n_mine／n_store／n_all の重い計算を作り置く（担当ごと・窓口ごとの鍵・既定5分 NUMBERS_CACHE_MS・入力の写しの世代で作り直す・隠す条件と役割での絞りは返す直前・builtAt）・n_recon（オーナーだけ・答え合わせの差の行ごとの明細・氏名なし・200行まで）・会員の一覧（札を押す・customer_id と理由の鍵だけ）／2026-12-22w 設計115 /resv/confirm の cancel に afterStart（開始後のオーナーの無料取消・actor owner・outcome owner_free・開始から7日以内・同じ月〔JST〕だけ・真のときだけ指紋に入る）／2026-12-22m 設計82 改訂3 トレーナーの予約一覧（compatTrainerReservations）に channel（calendar_sync の行は画面が GAS に事前に確かめてから［担当を替える］を出す）／2026-12-21a 設計113 タスク連携 段階1（t_*・hub_* 0056・見回り・?taskhub=1・既定は TASK_HUB 未設定＝closed で誰にも出ない）／2026-12-18k 設計105 S3 の応答に recordedAt（link・cal_session・change。GAS の S3 版より先に反映する）（枝の 2026-12-18f を付け替え）＋main の 2026-12-18j と合流／2026-12-18j 設計111 改訂6 KARTE_SESSION_SUMMARY に "owner"（オーナー本人の会員＝会員の LINE の userId がトレーナー台帳の role=owner・在籍の人と一致するときだけ送る・他のお客様は台帳にも書かず［お客様に送る］も出さない・判定できなければ送らない・1人1日1通は同じ）／2026-12-18i 会員カルテの「お客様へ」（指導の履歴）は書いた時刻（created_at）が MEMBER_SET_NOTE_SINCE 以後の枚だけ（未設定・形が違う＝1枚も返さない・SQL も出さない・直した時刻では開かない・お客様の見え方も同じ・I-M10）／2026-12-18h 設計111 改訂5 今日のまとめのたとえを今月の合計の段に（LIKE_TIERS 1本・あと X kg・到達・節目の日に通い始めてからの合計・KARTE_SUMMARY_LIKE をやめた・SUMMARY 2026-12-18a）／2026-12-18g 設計111 改訂4 k_training の頭に summaryNote（今日のまとめに「お客様へ」が載るとき＝KARTE_SESSION_SUMMARY・MEMBER_KARTE_TRAINING・MEMBER_KARTE_NOTES が on かつ MEMBER_SET_NOTE_SINCE 以後だけ真・画面は真のときだけ保存の前に一言を問う）／2026-12-18f 設計111 改訂3 今日のまとめの「続けている回数」をやめ、通算の節目（10・25・50・100、以後50ごと）の日だけ「通算 n 回目です！」（今月の回数・点を出さない・I-SS7・枝では 2026-12-17c と書いていたものを main の S3 の 17c と重ならないよう付け替え）／2026-12-18e 数値：見込みの報酬をトレーナーに隠す条件（I-NUM12）では n_mine の target に金額の鍵（yen・yenExcluded・会員ごとの unit）を作らない（関門③ 高）／2026-12-18a 数値（決定0299 追記 2026-12-17）：n_store に店舗の売上の見込み（店舗の合計だけ・月額／回数券／その他・確認中の件数・トレーナーには見込みの報酬と同じ門）と種別の分からない予定の件数・n_all に店舗の売上の見込みと担当ごとの会員の行（オーナーだけ）／2026-12-17c 設計105 S3 予約の正本の切り替えの Worker 側（/resv/confirm・/resv/cancel・/resv/op・op の段・/resv/outbox・ack・void・/resv/truth の ledger への戻し・truth=d1 の /quota/rebuild・migration 0055_booking_s3。truth=ledger の間は確定・op は NOT_READY で何も書かない）／2026-12-17b 設計111 今日のまとめを公式 LINE に1通（KARTE_SESSION_SUMMARY と MEMBER_KARTE_TRAINING が on のときだけ・k_addTraining の新しい書き込みの後に waitUntil で push・1人1日1通＝karte_summary_sends〔0054〕・k_training に sessionSummary・/quota/status?summary=1）／2026-12-17a 設計84 §23 段1.5 前半 あるべきセッション（NUMBERS_TARGET が on のときだけ n_mine に本人の担当会員の target と会員ごとの行・n_store に担当ごとの回数だけ・n_all に担当ごとと店舗の合計〔見込み・確定・あるべき〕・判定できない会員は合計に入れない I-NUM18・lib/target.js と calc-inputs.js の targetInputs）／2026-12-15d 回数0（挙がらなかったセット）を karte_tr_fails に（KARTE_ZERO_REP が on のときだけ受ける・読むのは常に・自己ベスト・推移に入らない・設計105）／2026-12-15c 公式 LINE の体重を会員登録済みの全員へ（契約の状態が「退会」「統合済み」を含む会員だけ断る・休会・契約終了・空も記録・解決／書く瞬間の見張り／統合の付け替えの見張りが lib/line-body-status.js の同じ判定）／2026-12-15b 数値の見込み：その月の予約の材料が無いときは 0円と言わず none（I-NUM2）／2026-12-15a 書き込みの作業依頼は10分で報告が無ければ失敗で閉じる（やり直さない）・/resv/status に回の ID と受けた行の数／前版 2026-12-13a 設計104 種目のメモを全部の種目に（karte_tr_ex_notes を数字のある種目にも・migration なし・trShape は note_without_ex・k_training に exNoteAll・会員の remark も set_no 0 で数字のある種目に・k_editTraining は要求に exNoteAll:true が無く直す元に数字のある種目のメモがあれば 409 EX_NOTE_CLIENT）／2026-12-12a 設計103 読んで確かめた文だけをお客様に（セット・種目の noteOk：偽＝時刻を作らない・真＝時刻の無い古い文でも切り替え以後の noteMember なら now・鍵なしは今まで・ハッシュに入る）・k_training に noteOk:true・1件の読み直しに noteAt（いま出ている文の位置）・重さを小数第2位まで受ける（新しい鍵は 0.01 刻み・古い形の丸めも第2位・1回の推定1RM も第2位）／2026-12-11a 経営ダッシュボードの集計の口（RPC MgmtExport.exportCounts〔src/main.js を入口に〕・GET /mgmt/export・既定オフ MGMT_EXPORT・件数だけ・mgmt_export_log〔0051〕）／2026-12-10c 設計98 録音・AI の同意を店頭で口頭で記録（k_saveConsent rec_ai agreed staff_verbal・既定オフ KARTE_CONSENT_VERBAL・証拠は karte_consent_staff〔0050〕・k_summary に recConsent.how と recVerbal）／2026-12-08a main（PR #82 トレーナーの数値・PR #86 体験の紹介 2026-12-07a）の上に設計90・91 を載せ直した版（中身は 2026-12-07b と同じ）／2026-12-07b 設計91 会員カルテの training に history（種目ごとの推移・トレーナーの seriesAll／2026-12-07a 設計90 k_trainingAll の seriesAll の各点に w・r（その日の重さ最大→回数最大のセット）と vol（Σ重さ×回数・同じセットを DISTINCT で潰さない）・e1rm が null の日も点を返す（e1rm は残す）・doneAll（数字の無い種目の日・agg.done）／2026-12-07a 設計90 体験の記録の写し（/trial/rows・rev が大きい行だけ・表の形を trialSchemaOk で突き合わせ）・n_trial（担当か紹介者の行だけ）・?trial=1／2026-12-05a 設計84 段1 トレーナーの数値（n_mine・n_store・n_all・既定は NUMBERS 未設定で 503）・/numbers/closed・/numbers/counts・答え合わせ（設計85 売上を含む）・担当会員の写し・?numbers=1／2026-12-04c 設計69 S2 予約の正本の形の表（bookings ほか・誰も読まない）・/resv/*（取り込み・照合の材料・比較・自分の予定の数・検査・truth）・calendar_events.src_rid／2026-12-04b k_summary の customer に trainerName（担当の名簿の表示名・名簿に無ければ null）・k_safety の healthNotes に byName（書いた人の表示名）／2026-12-04a トレーナーのカルテの k_training・k_notes・k_summary の lastNote に author_name（回・枚の author_trainer_id の名簿の表示名・名簿に無ければ null）／2026-12-03g 会員のカルテのトレーニングの各回に trainerName（回を最初に保存したトレーナーの名簿の表示名・同じ文で trainers を LEFT JOIN・ID は返さない・名簿に無ければ null）／2026-12-03f 設計78 セットのメモ・種目のメモを会員に（karte_tr_note_at の時刻が MEMBER_SET_NOTE_SINCE 以後の文だけ remark で返す・未設定は1件も出さない・取り込みと古い画面の文は時刻を付けない・直すときは文で引き継ぐ・k_training に setNoteMember）／2026-12-02b 公式 LINE：体脂肪率のカードの後に打った数字を体重にしない（［記録する］で待ち f・体重の記録の後は問いの待ち a＝体脂肪率にも読める数字は書かない・数える ask_num_skip）／2026-12-02a 公式 LINE の体重・体脂肪率のカードを会員ページの配色に（入力カード・確認カード・記録の返事をカードに＝altText は今の文・前回比の色は目標体重で・最後のカードからカルテへ）／2026-12-01e 体脂肪率（addFat）は店舗の行を書き換えない（その日の自己の行だけを更新・無ければ自己の行を作る・店舗の日は体脂肪率だけ）／2026-12-01d 会員のカルテの体重を店舗／ご自身に分ける（body.series に weightStore・weightSelf・weightSource・body.recent は日×出所の行で source・出所の振り分けは sourceTag だけ）／2026-12-01c 設計72 段C 公式 LINE の体重を会員全員へ（LINE_BODY_WORKER_SCOPE=members・/body/reassign・書く瞬間の見張り）／2026-12-01b 設計75 改訂19 支払いの記録：終了日が空の契約を続いている契約として読む（no_period は開始日が無いときだけ・古い行へ戻った月と退会の終わりの無い行は確認が要る・期限の無いチケットは確認が要る）／2026-12-01a 設計75 段A 支払いの記録・毎月のやること（p_*・/pay/snapshot・/pay/merge・既定は PAY 未設定で 503）／2026-11-29b 設計72 段A 公式 LINE の受け口・オーナーだけ（名簿×ONLY）・他は本文そのまま同期で GAS へ（/line/webhook・/line/testers・5分ごとの見回り・?linewh=1）／2026-11-27a 保全部隊が要約を読む口（/squad/digest・/squad/status・/squad/report・?squad=1）・/jobs/<id> は鍵の形を D1 より前に見る／2026-11-24a 設計54 S1a write-shadow（/writeshadow・既定は記録しない WRITE_SHADOW 未設定）／2026-11-19a 設計44 同意の規則（会員画面からの健康情報の撤回・紙の同意の人にも聞く）＋印だけ（行0件）の送信で表の全行を読まない（打ち手A）・設計45 写しが書き込みの印を含まなければ答えない（I79）';

// このオリジンからだけ受ける。ワイルドカードは使わない。
const ALLOWED_ORIGINS = [
  'https://reservation.tokowaka-gym.com',
  'https://tokowakafitness-dev.github.io',
  /* ★tokowaka-gym.com（LP）はここに足さない（2026-10-22）。
     足すと予約APIの全経路がLPドメインからのCORSを受け入れることになる。
     計測のために予約の口を緩めるのは逆。/h は自分で許可オリジンを持ち、
     自分で CORS ヘッダを返すので、この一覧に入れる必要がない。 */
];

// 読み取り操作 → 実装
const HANDLERS = {
  boot:           routeBoot,
  customerDetail: routeCustomerDetail,
  contractList:   routeContractList,
  slots:          routeSlots,
  mySlots:        routeSlots,
  bookingOptions: routeBookingOptions,

  // GAS互換の窓口（画面はこれを呼ぶ）
  c_memberStatus:        compatMemberStatus,
  c_trainers:            compatTrainers,
  c_trainerSlots:        compatTrainerSlots,
  c_bookingOptions:      compatBookingOptions,
  c_myReservations:      compatMyReservations,
  c_trainerReservations: compatTrainerReservations,
  c_customerHome:        compatCustomerHome,
  c_recurringList:       compatRecurringList,
  c_visitHistory:        compatVisitHistory,   // 設計117：来店の履歴（読むだけ）

  // まとめ取得（画面の _fetchBoot / _fetchCustomerCard が呼ぶ）。
  //   2026-10-03 の実測で、通信の86%がGASのこの2つだった。
  c_boot:                compatBoot,
  c_customerCard:        compatCustomerCard,

  // 会員が自分のカルテを読む（設計35）。GAS へ送り直さない（画面の EDGE_MAP に載せない）
  c_myKarte:             compatMyKarte,

  // 顧客カルテ（設計28）。k_ は入口で鮮度・停止・Origin・トークンの新しさを通ってから届く
  ...KARTE_HANDLERS,
  // 録音の文字起こしの AI 下書き（設計39）。本文はパス /karte/ai-draft だけ128KB。何も保存しない
  ...KARTE_AI_HANDLERS,
  // 支払いの記録・毎月のやること（設計75 段A）。入口で PAY・PAY_TRAINER・鮮度・Origin・トークンの新しさを通ってから届く
  ...PAY_HANDLERS,
  // タスク連携（設計113 段階1）。入口で hubMode・範囲・鮮度・Origin・トークンの新しさを通ってから届く（I-HUB12）
  ...TASK_HANDLERS,
  // トレーナーの数値（設計84）。入口で NUMBERS・NUMBERS_TRAINER・役割の鮮度を通ってから届く。GAS へ落とさない
  ...NUMBERS_HANDLERS,
  // 体験の数（設計90 §9-2）。n_ なので数値と同じ入口（NUMBERS・NUMBERS_TRAINER・役割の鮮度）を通る
  ...TRIAL_HANDLERS,
  // 会員画面の同意（設計44）。m_＝Worker だけの会員の窓口（GAS に対応が無い・FALLBACK を返さない）
  ...MEMBER_CONSENT_HANDLERS,
};

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(body, origin, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(origin),
      ...extra,
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const t0 = Date.now();

    if (request.method === 'OPTIONS') {
      //   ★事前確認には本文が無く action が分からない（設計28 4-5）。許可外の Origin には CORS を返さず403
      if (!ALLOWED_ORIGINS.includes(origin)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      // 同期の鮮度だけ返す。認証不要・個人情報なし。
      let sync = [];
      try {
        const r = await env.DB.prepare('SELECT key, synced_at, rows, ok FROM sync_state').all();
        sync = r.results || [];
      } catch (_) {}
      return json({ ok: true, now: Date.now(), build: WORKER_BUILD, sync }, origin);
    }

    // メールのリンクが踏まれたことの記録（2026-10-16）。
    //   ★記録のために予約を止めない。何があっても 204 を返し、
    //     呼び出し側（/r/ の中継ページ）は応答を待たずに予約サイトへ進む。
    if (url.pathname === '/r') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handleMailClick(request, env, origin);
    }
    if (url.pathname === '/r/list') return handleMailClickList(request, env);

    /* LP到達とCTAクリックの件数（2026-10-22）。
       ★完全一致で見る。startsWith('/h') にすると /health を飲み込む。
       ★一般のPOST処理より前に置く（あちらは body.action を読む別の口）。 */
    if (url.pathname === '/h') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handlePageHit(request, env, origin);
    }
    if (url.pathname === '/h/list') return handlePageHitList(request, env);
    /* 台帳が「この印は踏まれたか」を引く口。**合言葉が要る**（2026-10-16 関門②）。
       当初は「印を知っていることが条件」で公開する設計だったが、
       印は16進8桁で総当たりが現実的なうえ、認証なしだと予約系と同じD1を
       無制限に読ませることになるため、合言葉で閉じた。 */
    if (url.pathname === '/r/lookup') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handleMailClickLookup(request, env);
    }

    // 公式 LINE の webhook（設計72）。★LINE の署名（X-Line-Signature）で確かめる。CORS を返さない（ブラウザから呼ばせない）
    //   署名が通るまで D1 に触れない（I-LW1）。体重のイベントだけ Worker が処理し、残りは GAS へ転送する
    if (url.pathname === '/line/webhook') return handleLineWebhook(request, env, ctx);
    //   体重を Worker が処理するテスター（GAS から・合言葉・丸ごと入れ替え）
    if (url.pathname === '/line/testers') return handleLineTesters(request, env);
    //   設計72 段C：統合のときの体の記録の付け替えを積む・取り消す（GAS の統合の関数から・合言葉・POST）
    if (url.pathname === '/body/reassign') return handleBodyReassign(request, env);
    // 設計75：支払いの写し（GAS・合言葉）と会員の統合の保留（GAS・合言葉）。PAY が 'on' でなければ受けない
    if (url.pathname === '/pay/snapshot' || url.pathname === '/pay/merge') {
      if (request.method !== 'POST') return json({ success: false, code: 'METHOD_NOT_ALLOWED' }, origin, 405);
      if (String((env && env.PAY) || '') !== 'on') return json({ success: false, code: 'PAY_OFF' }, origin, 503);
      return url.pathname === '/pay/snapshot' ? handlePaySnapshot(request, env) : handlePayMerge(request, env);
    }

    // 設計84：締めた月の明細・退避用の件数（予約 GAS の10分ごとの処理から・合言葉・CORS を返さない）。
    //   ★NUMBERS が off でも受ける（画面に出す前から件数と答え合わせを溜める・オーナーだけが読む）
    if (url.pathname === '/numbers/closed') return handleNumbersClosed(request, env);
    if (url.pathname === '/numbers/counts') return handleNumbersCounts(request, env);
    // 設計90：体験の記録の写し（予約 GAS の15分ごとの押し出しから・合言葉・CORS を返さない）。表の形が違えば 503
    if (url.pathname === '/trial/rows') return handleTrialRows(request, env);

    // GASからの押し出し。LINEのID Tokenではなく合言葉で確かめる別経路。
    //   お客様のブラウザからは呼ばせないので、CORSも許さない（Originを返さない）。
    if (url.pathname === '/ingest') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handleIngest(request, env);
    }

    // ① カレンダー → D1。GASが分類済みの形で押し出す（2026-10-02）。
    //   お客様のブラウザからは呼ばせないので、CORSも許さない（Originを返さない）。
    //   Workerはカレンダーを読まない。ここは受け取って検査して公開するだけ。
    if (url.pathname === '/calsync') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handleCalSync(request, env);
    }

    // ①の突き合わせ（GASとD1の空き枠を本番で比べて compare_log に記録する）。読み取りのみ。
    // 設計54 S1a：予約の確定を Worker でも判定して比べる（計測だけ・合言葉・既定は WRITE_SHADOW 未設定＝記録しない）
    if (url.pathname === '/writeshadow' || url.pathname === '/writeshadow/status') return handleWriteShadow(request, env);

    if (url.pathname === '/calcompare' || url.pathname === '/calcompare/status'
        || url.pathname === '/calcompare/direct') return handleCalCompare(request, env);

    // 照合専用の入口。GASの計算結果と突き合わせるためだけに使う。
    //   ID Tokenではなく合言葉で確かめる（お客様のブラウザからは呼ばせない）。
    //   nowKey・繰越率・時点はすべてGASから受け取る。こちらで決めると、
    //   時計のずれや既定値の違いが「実装の差」に見えてしまう。
    // 作業の受け渡し。結果を読むには読み取りの鍵（ヘッダ X-Job-Read-Key）が要る（2026-10-16）。
    //   request_id は公開リポジトリの ops/job.json に載る＝秘密ではない。
    //   設計77：Worker が自分で実行する作業（体重の取り込み）。読み取りの鍵＋本文のハッシュ。CORS は返さない
    const jobRun = /^\/jobs\/([^/]+)\/run$/.exec(url.pathname);
    if (jobRun) {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handleJobRun(request, env, jobRun[1]);
    }
    if (url.pathname.startsWith('/jobs/')) {
      if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
      return handleJobRead(request, env, url.pathname.slice('/jobs/'.length));
    }
    if (url.pathname === '/jobs') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handleJobs(request, env);
    }

    // 保全部隊が要約を読む口（会社の決定0208・2026-11-27）。★CORS を返さない（ブラウザから呼ばせない）
    //   書く：/squad/digest（GAS の合言葉）・/squad/report/ack（GAS）／読む：/squad/status（部隊の鍵）／報告：/squad/report（部隊の鍵・SQUAD_REPORT=on）
    if (url.pathname === '/squad/digest' || url.pathname === '/squad/report' || url.pathname === '/squad/report/ack') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      if (url.pathname === '/squad/digest') return handleSquadDigest(request, env);
      if (url.pathname === '/squad/report') return handleSquadReport(request, env);
      return handleSquadReportAck(request, env);
    }
    if (url.pathname === '/squad/status') {
      if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
      return handleSquadStatus(request, env, WORKER_BUILD);
    }

    // 設計69 S2：予約の正本を D1 へ移す前の窓口。★GAS の合言葉だけ・CORS を返さない（作業依頼の中の GAS だけが呼ぶ）。
    //   S2 では会員・トレーナーの経路から bookings を読まない
    if (url.pathname.startsWith('/resv/')) return handleResv(request, env, url.pathname);

    // 契約から「枠」を作る（段階3-a の土台・2026-10-07）。
    //   既定は dry＝書かない。dry=0 のときだけ D1 へ書く。
    //   合言葉で守る。お客様のブラウザからは呼ばせない（CORSも許さない）。
    if (url.pathname === '/quota/build') return buildQuota(request, env);
    //   ★D1 から読ませる会員の許可表と、検証用の会員の試し読み（設計21）。合言葉・POST・本文で ID を受け取る
    if (url.pathname === '/quota/remain-allow') return remainAllow(request, env);
    if (url.pathname === '/quota/remain-probe') return remainProbe(request, env);
    //   ★1名の計算入力を受け取り、入れ替え・作り直し・記録を1つの batch で行う（設計20・決定0091）。
    //     二重書きの後追い処理だけが呼ぶ。合言葉で守る。書き込みなので POST に限る
    if (url.pathname === '/quota/rebuild') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return quotaRebuild(request, env);
    }
    if (url.pathname === '/quota/status') return quotaStatus(request, env);
    //   ★体の記録（設計28 3-1）。GAS からの転送・凍結の写し・突き合わせ用の読み取り。合言葉・POST
    if (url.pathname === '/body/write' || url.pathname === '/body/freeze' || url.pathname === '/body/series') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      if (url.pathname === '/body/write') return handleBodyWrite(request, env);
      if (url.pathname === '/body/freeze') return handleBodyFreeze(request, env);
      return handleBodySeries(request, env);
    }
    //   作り直しが追いついていない会員のID（読み取りだけ・設計16）。
    //   呼ぶ側は積むだけ。ここでは作り直さない（古い入力に印を付ける窓を作らないため）。
    if (url.pathname === '/quota/behind') {
      //   読み取りだけなので GET に限る（書き換えの入口と見間違えないため）
      if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
      return quotaBehind(request, env);
    }
    // D1の枠と引当から出した残数が、計算と一致するか（読み取りだけ）。
    //   ★既存の /verify とは別物。あちらは「GASの計算 vs Workerの計算」で、
    //     同じコードを回すので合って当然。こちらは「計算 vs D1の行」を比べる。
    if (url.pathname === '/quota/verify') return verifyQuota(request, env);

    if (url.pathname === '/calc') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return handleCalc(request, env);
    }

    // 経営ダッシュボードの集計の口（会社の設計 mgmt-dashboard §3-2・既定オフ MGMT_EXPORT）。★パスの完全一致・GET だけ・鍵の確認の後に D1。
    //   CORS を返さない（サーバー同士）。鍵が通る前の失敗は 403 の denied 一語。RPC の道は src/main.js の MgmtExport
    if (url.pathname === '/mgmt/export') return handleMgmtExportHttp(request, env);

    if (request.method !== 'POST') {
      return json({ success: false, code: 'METHOD_NOT_ALLOWED' }, origin, 405);
    }

    // ★本文の大きさを JSON を読む前に縛る（設計28 4-5）。action は本文の中なので全 action に掛ける。
    //   画面からの要求は小さい（最大のまとめて予約12件でも数KB）。/ingest など別の道は上で分かれている
    //   ★設計39：パスが /karte/ai-draft のときだけ128KB（文字起こし）。action との組は読んだ後に両方向で確かめる
    const aiPath = url.pathname === AI_PATH;
    const bodyMax = aiPath ? AI_LIMITS.BODY_BYTES : KARTE_LIMITS.BODY_BYTES;
    const declared = Number(request.headers.get('Content-Length') || 0);
    if (declared > bodyMax) return json({ success: false, code: 'TOO_LARGE' }, origin, 413);
    let body;
    try {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > bodyMax) return json({ success: false, code: 'TOO_LARGE' }, origin, 413);
      body = JSON.parse(new TextDecoder().decode(buf));
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not object');
    } catch (_) {
      return json({ success: false, code: 'BAD_JSON' }, origin, 400);
    }

    const action = String(body.action || '');
    if (!action) return json({ success: false, code: 'NO_ACTION' }, origin, 400);
    //   ★大きい枠を他の窓口へ流用させない／k_aiDraft は専用のパスだけ（設計39 改訂1 高8）
    if (aiPath !== (action === 'k_aiDraft')) return json({ success: false, code: 'BAD_PATH' }, origin, 400);

    //   ★会員のカルテの停止スイッチ（wrangler.toml の MEMBER_KARTE）。**'on' でなければ必ず 503**（設計35 改訂1-4）
    //     古い画面が直接呼んでも止まる。認可や D1 より前に止める（窓口の中でも同じ判定をもう一度する）
    if (action === 'c_myKarte' && !memberKarteOn(env)) {
      return json({ success: false, code: 'MEMBER_KARTE_OFF' }, origin, 503);
    }

    //   ★支払いの記録の停止スイッチ（wrangler.toml の PAY・設計75）。**'on' でなければ必ず 503**＝既定で誰にも出ない。認可や D1 より前に止める
    const isPay = /^p_/.test(action);
    if (isPay && String((env && env.PAY) || '') !== 'on') {
      return json({ success: false, code: 'PAY_OFF' }, origin, 503);
    }
    if (isPay && isPayWrite(action) && !ALLOWED_ORIGINS.includes(origin)) {
      return json({ success: false, code: 'FORBIDDEN', detail: 'ORIGIN' }, origin, 403);
    }

    //   ★タスク連携の停止（設計113 I-HUB11・I-HUB12）：hubMode が closed・importing なら認可より前に 503。D1 の印が読めなければ 503
    const isTask = /^t_/.test(action);
    let taskMode = null;
    if (isTask) {
      try { taskMode = await taskHubMode(env); } catch (_) { return json({ success: false, code: 'TASK_HUB_OFF', detail: 'DB' }, origin, 503); }
      if (taskMode === 'closed') return json({ success: false, code: 'TASK_HUB_OFF' }, origin, 503);
      if (taskMode === 'importing') return json({ success: false, code: 'TASK_HUB_IMPORTING' }, origin, 503);
      if (isTaskWrite(action) && !ALLOWED_ORIGINS.includes(origin)) return json({ success: false, code: 'FORBIDDEN', detail: 'ORIGIN' }, origin, 403);
    }

    //   ★トレーナーの数値の停止スイッチ（wrangler.toml の NUMBERS・設計84 §8）。**'on' でなければ必ず 503**＝既定で誰にも出ない。認可や D1 より前に止める
    const isNumbers = /^n_/.test(action);
    if (isNumbers && String((env && env.NUMBERS) || '') !== 'on') {
      return json({ success: false, code: 'NUMBERS_OFF' }, origin, 503);
    }

    //   ★カルテの停止スイッチ（wrangler.toml の KARTE = "off"）。認可や D1 より前に止める
    const isKarte = /^k_/.test(action);
    if (isKarte && String((env && env.KARTE) || '') === 'off') {
      return json({ success: false, code: 'KARTE_OFF' }, origin, 503);
    }
    //   ★カルテの書き込みは Origin が許可の1つと完全一致のときだけ（欠けていても403）
    if (isKarte && isKarteWrite(action) && !ALLOWED_ORIGINS.includes(origin)) {
      return json({ success: false, code: 'FORBIDDEN', detail: 'ORIGIN' }, origin, 403);
    }
    //   ★会員の同意の書き込み（設計44）も Origin の完全一致と iat の新しさを掛ける（他サイト・盗まれた古いトークンから同意を書かせない）
    const memberWrite = isMemberWrite(action);
    if (memberWrite && !ALLOWED_ORIGINS.includes(origin)) {
      return json({ success: false, code: 'FORBIDDEN', detail: 'ORIGIN' }, origin, 403);
    }

    // ① 署名検証
    const auth = await verifyIdToken(body.idToken, env);
    if (!auth.ok) {
      // 期限切れはフロントが取り直せるよう、他の失敗と区別して返す
      const status = auth.code === 'EXPIRED' ? 401 : 401;
      return json({ success: false, code: auth.code === 'EXPIRED' ? 'UNAUTHORIZED' : 'FORBIDDEN', detail: auth.code }, origin, status);
    }
    //   ★カルテの書き込みは ID トークンの発行時刻が新しいものだけ（盗まれたトークンの使い回しを狭める・設計28 4-5）
    //     iat がある・未来60秒以内・発行から10分以内。画面は保存の直前に取り直す
    if ((isKarte && isKarteWrite(action)) || memberWrite || (isPay && isPayWrite(action)) || (isTask && isTaskWrite(action))) {
      const iat = auth.claims && auth.claims.iat;
      const nowS = Math.floor(Date.now() / 1000);
      if (typeof iat !== 'number' || iat > nowS + 60 || nowS - iat > KARTE_LIMITS.TOKEN_MAX_AGE_S) {
        return json({ success: false, code: 'UNAUTHORIZED', detail: 'STALE_TOKEN' }, origin, 401);
      }
    }

    // ② 役割の確定
    let who;
    try {
      who = await resolveRole(auth.lineUserId, env);
    } catch (_) {
      return json({ success: false, code: 'DB_UNAVAILABLE' }, origin, 503);
    }

    // ②-2 ★役割と担当の写しが古ければ、何も答えない（2026-10-03・Codexの最終判定）
    //
    //   Workerは「誰がトレーナーか」「誰が誰の担当か」をD1だけで決めている。
    //   その写しが古いまま答えると、
    //     ・会員登録した直後、別の端末では「未登録のお客様」になる
    //     ・担当を変えた直後、前の担当トレーナーがまだその顧客を見られる
    //     ・**同期が止まると、古い権限が無期限に残る**
    //   残数や予約一覧には鮮度の判定があるのに、権限そのものには無かった。
    //   古い権限のうえで正しい残数を返しても意味がない。ここが一番外側の関門。
    //
    //   ★guest も落とす。「まだ登録していない」も役割の判定だから。
    //   ★カルテ（k_）にも掛ける（設計28 4-1）。k_ には GAS へ落とす道が無いので、古ければ何も返さず403
    //   ★m_（会員の同意・設計44）にも掛ける。GAS に対応が無いので FALLBACK にせず 503（関門① 1周目 重大2）
    //   ★n_（トレーナーの数値・設計84）にも掛ける。GAS に対応が無いので何も返さず403
    if (/^(c_|k_|m_|p_|n_|t_)/.test(action) && await rolesTooOld(env)) {
      if (isKarte || isPay || isNumbers || isTask) return json({ success: false, code: 'FORBIDDEN', detail: 'ROLES_STALE' }, origin, 403);
      if (isMemberAction(action)) return json({ success: false, code: 'ROLES_STALE' }, origin, 503);
      return json({ success: false, code: 'FALLBACK', detail: 'ROLES_STALE' }, origin, 200,
                  { 'X-Worker-Ms': String(Date.now() - t0) });
    }

    // ③ 許可表の照合（表に無い組み合わせはここで終わる）
    if (!isAllowed(action, who.role)) {
      return json({ success: false, code: 'FORBIDDEN' }, origin, 403);
    }

    //   ★トレーナー向けの支払いの窓口は PAY_TRAINER が 'on' のときだけ（既定オフ＝オーナー先行の1か月・設計75 §10）
    if (isPay && PAY_TRAINER_ACTIONS.has(action) && who.role !== 'owner' && String((env && env.PAY_TRAINER) || '') !== 'on') {
      return json({ success: false, code: 'PAY_TRAINER_OFF' }, origin, 503);
    }

    //   ★タスク連携の範囲（I-HUB11）：owner はオーナーだけ・pilot はオーナー＋名簿の人・hold の書き込みはオーナーだけ
    if (isTask) {
      if (taskMode === 'hold' && isTaskWrite(action) && who.role !== 'owner') return json({ success: false, code: 'TASK_HUB_HOLD' }, origin, 503);
      if (!taskHubInScope(env, taskMode, who.role, who.trainerId)) return json({ success: false, code: 'TASK_HUB_SCOPE' }, origin, 503);
    }

    //   ★トレーナーに数値を出すのは NUMBERS_TRAINER が 'on' のときだけ（既定オフ＝オーナーだけ・設計84 §8）
    if (isNumbers && who.role !== 'owner' && String((env && env.NUMBERS_TRAINER) || '') !== 'on') {
      return json({ success: false, code: 'NUMBERS_TRAINER_OFF' }, origin, 503);
    }

    // 他人の顧客IDを指定できるのは trainer / owner だけ
    if (body.customerId && !canActOnOther(who.role) && body.customerId !== who.customerId) {
      return json({ success: false, code: 'FORBIDDEN' }, origin, 403);
    }

    // ④-0 ★読み取りの肩代わりを全部止めるための一行（2026-10-03）
    //
    //   EDGE_READS = "off" を wrangler.toml に足して deploy すれば、
    //   画面に一切触れずに**全員がGASへ戻る**。1分ほどで効く。
    //
    //   ★なぜ画面側の既定（EDGE_ON）だけでは足りないか
    //     1. 画面は端末のキャッシュに載っている。push しても即座には届かない。
    //     2. 既定を false にしても、鍵の読み方（`!== '0'`）が対で直っていないと
    //        鍵の無い端末は式のほうで true に戻る。**2026-09-29に実際に起きた。**
    //        「止めたつもりで止まっていなかった」事故は、止める手段を画面に置いたことが原因。
    //     止める手段は、画面を経由しない1か所に置く。ここがその1か所。
    //
    //   ★対象は画面が呼ぶ窓口（c_ で始まるもの）。
    //     画面の EDGE_MAP の値がすべて c_ で始まることを機械で検査している
    //     （worker/test/edge-killswitch.test.js）。新しい窓口の付け忘れで
    //     「止めたのに一部だけ残る」が起きないようにするため。
    if (String((env && env.EDGE_READS) || '') === 'off' && /^c_/.test(action)) {
      return json({ success: false, code: 'FALLBACK', detail: 'EDGE_READS_OFF' }, origin, 200,
                  { 'X-Worker-Ms': String(Date.now() - t0) });
    }

    // ④ 処理
    const handler = HANDLERS[action];
    if (!handler) {
      // 表には載っているが、まだWorkerに移していない操作。フロントはGASへ落とす。
      return json({ success: false, code: 'NOT_IMPLEMENTED' }, origin, 501);
    }

    let result;
    try {
      result = await handler({ body, env, ctx, who, lineUserId: auth.lineUserId });
    } catch (e) {
      //   ★k_aiDraft は message を出さない（文字起こし・AI の文が乗り得る・設計39 改訂1 重大3）
      //   ★p_ も message を出さない（やることの本文が乗り得る・I-PAY8）
      if (action === 'k_aiDraft' || isMemberAction(action) || /^(p_|n_|t_)/.test(action)) console.error(action, 'INTERNAL');
      else console.error(action, e && e.message);
      return json({ success: false, code: 'INTERNAL' }, origin, 500);
    }

    // 写しを持っていない／古すぎる場合は「答えない」。画面はGASに聞き直す。
    //   間違った残数や古い枠を返すより、遅いほうがよい。
    if (result && result._forbidden) {
      return json({ success: false, code: 'FORBIDDEN' }, origin, 403);
    }
    //   カルテの失敗は code と HTTP の状態をそのまま返す（429・409・404 等）
    if (result && result._error) {
      //   retryAt：カルテの回数の上限のとき Worker の時計でいつから送れるか（設計62 §6-4）。ほかの失敗には付かない
      return json({ success: false, code: result._error, detail: result.detail || undefined, retryAt: typeof result.retryAt === 'number' ? result.retryAt : undefined }, origin,
                  result._status || 400);
    }
    if (result && result._fallback) {
      return json({ success: false, code: 'FALLBACK' }, origin, 200,
                  { 'X-Worker-Ms': String(Date.now() - t0) });
    }

    // ⑤ 役割に応じて応答から落とす（粗利・他人の連絡先など）
    const safe = redact(result, who.role);
    return json({ success: true, ...safe }, origin, 200, { 'X-Worker-Ms': String(Date.now() - t0) });
  },

  // 5分ごとの見回り（設計72 §7-4・wrangler.toml の [triggers] crons）。公式 LINE の受け口の止まった受付・掃除・オーナーへの警報
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runLineCron(env, Date.now()));
    //   設計84：担当会員の写し（1日1回）・答え合わせの再点検（1日1回 JST 7時〜）。失敗しても公式 LINE の見回りを止めない
    ctx.waitUntil(runNumbersCron(env, Date.now()).catch(() => console.error('numbers', 'CRON_FAILED')));
    //   設計113：タスク連携の見回り（回の作成・後回しの戻し・束ね・期日・朝のまとめ・送り直し・写し）。失敗しても他の見回りを止めない
    ctx.waitUntil(runTaskHubCron(env, Date.now()).catch(() => console.error('taskhub', 'CRON_FAILED')));
  },
};
