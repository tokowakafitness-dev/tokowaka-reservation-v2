// 作業の受け渡し・GAS側（2026-09-29）
//
// なぜこの形か：
//   開発中、点検を実行するのにオーナーの手を借りていた（1日20往復）。
//   GASに新しい公開入口を作ると、匿名で叩かれて実行枠を食い潰され、
//   お客様の予約が止まりうる（Codexの指摘）。
//   そこで「GASから聞きに行く」形にした。外からGASは呼べない。
//
// ★結果に個人情報を入れない。
//   作業番号は公開リポジトリに載る。2026-10-16 から結果を読むには読み取りの鍵が要る
//   （Worker 側で確かめる）が、二重の守りとして氏名・電話・LINE IDを出さない。会員は「会員#下4桁」で表す。
//   ★結果は全部 _ejScrub を通す（「〇〇様」への置き換えもここ）。通さない return を足さない
//
// 使い方：setupEdgeJobTrigger() で1分ごとの見回りを設定する。

var EJ = {
  TIMEOUT_MS: 4.5 * 60000,   // GASは1回6分。4分半で切り上げる
  ENABLED_PROP: 'EDGE_JOB_ON'   // '1' のときだけ見回る
};

function _ejOn() { return _edgeProp(EJ.ENABLED_PROP) === '1'; }

function _ejPost(payload) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/jobs', {
    method: 'post', contentType: 'application/json',
    headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText());
}

// 個人を特定できる文字列を落とす。結果は合言葉なしで読めるため。
function _ejScrub(text) {
  var s = String(text == null ? '' : text);
  // LINEのユーザーID（U+英数32文字）
  s = s.replace(/U[0-9a-f]{32}/g, 'U…');
  // 電話番号。
  //   ★前後が数字でないことを条件にする。これが無いと、時刻のミリ秒（1790658000000）の
  //     途中を電話番号と誤認して潰す（2026-09-29 実際に起きた）。結果が読めなくなる。
  s = s.replace(/(^|[^0-9])(0\d{1,4}-\d{1,4}-\d{3,4})(?![0-9])/g, '$1（電話）');      // 03-1234-5678
  s = s.replace(/(^|[^0-9])(0[789]0\d{8})(?![0-9])/g, '$1（電話）');                    // 09012345678
  s = s.replace(/(^|[^0-9])(0\d{1}\d{8})(?![0-9])/g, '$1（電話）');                    // 0312345678
  // メールアドレス
  s = s.replace(/[\w.+-]+@[\w.-]+\.\w+/g, '（メール）');
  // 顧客の氏名（2026-10-17・決定0089 の二重の守り）。予定のタイトル・点検の文は「氏名＋様」で出る。
  //   ★空白をはさむ書き方（会員A様）も1つにまとめて伏せる。直前の区切り（：/ 、（ 等）までを氏名とみなす
  //   トレーナーの名前は「様」を付けないので残る（誰の枠かは分かる）
  //   「・」「-」「'」をはさむ氏名（コウノ・ハナコ様）も1つにまとめる（関門②）
  var W = "[一-龯々〆ヵヶぁ-んァ-ヴーｦ-ﾟA-Za-z]+";
  s = s.replace(new RegExp(W + "(?:[ 　・･'’-]" + W + ")*様", 'g'), '〇〇様');
  //   ★「様」を付けずに出す窓口がある（統合の下見・移行前の点検・名前で引く残数：関門②）。
  //     名簿と台帳にある氏名を、表記の揺れ（空白の有無）ごと伏せる。読めなければ様の置き換えだけで続ける
  //     （結果は読み取りの鍵でも守られている＝二重の守りの片方）
  var names = [];
  try { names = _ejNameList(); } catch (eN) { names = []; }
  for (var i = 0; i < names.length; i++) s = s.split(names[i]).join('〇〇');
  return s;
}

// 伏せる氏名の一覧（名簿・台帳）。1回の実行で1度だけ読む。
//   ★姓だけは伏せない（トレーナーの姓と同じことがある＝誰の枠かが読めなくなる）。2文字以上の氏名全体だけ
var _EJ_NAMES = null;
function _ejNameList() {
  if (_EJ_NAMES) return _EJ_NAMES;
  var seen = {}, list = [];
  function addName(raw) {
    var n = String(raw || '').replace(/様+$/, '').trim();
    //   ★文字（かな・漢字・英字）を含まない値は名前とみなさない（氏名列に 2026 や 1234 が入ると、日付や会員#を壊す・関門②）
    if (!n || !/[一-龯々〆ヵヶぁ-んァ-ヴーｦ-ﾟA-Za-z]/.test(n)) return;   // 氏名＋様の正規表現と同じ文字の集合
    var forms = [n, n.replace(/[ 　]+/g, ''), n.replace(/[ 　]+/g, ' '), n.replace(/[ 　]+/g, '　')];
    for (var f = 0; f < forms.length; f++) {
      if (forms[f].length < 2 || seen[forms[f]]) continue;
      seen[forms[f]] = 1; list.push(forms[f]);
    }
  }
  var sheets = [[LINE_BOOKING.MAP_SHEET, MAP_COL.NAME], [LINE_BOOKING.RESV_SHEET, 2]];
  for (var k = 0; k < sheets.length; k++) {
    var sh = _lbSheet(sheets[k][0]);
    if (!sh || sh.getLastRow() < 2) continue;
    var v = sh.getRange(2, sheets[k][1], sh.getLastRow() - 1, 1).getValues();
    for (var r = 0; r < v.length; r++) addName(v[r][0]);
  }
  //   契約シート（名簿に無い会員・移行前の点検が出す「紐付かない契約行の氏名」）
  try {
    var cs = _lbContractSheet();
    if (cs && cs.getLastRow() >= 2) {
      var cc = _lbContractCols(cs.getRange(1, 1, 1, cs.getLastColumn()).getValues()[0]);
      if (cc && cc.name >= 0) {
        var cv = cs.getRange(2, cc.name + 1, cs.getLastRow() - 1, 1).getValues();
        for (var c = 0; c < cv.length; c++) addName(cv[c][0]);
      }
    }
  } catch (eC) {}
  //   長い順に置き換える（「山田 太郎」より先に「山田」で切らない）
  list.sort(function (a, b) { return b.length - a.length; });
  _EJ_NAMES = list;
  return list;
}

// 会員の呼び名。氏名は出さず、顧客IDの下4桁で表す。
function _ejMember(customerId) {
  var s = String(customerId || '');
  return '会員#' + (s ? s.slice(-4) : '不明');
}

// ============================================================
// 実行できる作業（固定の分岐。名前から関数を引かない）
//   ★オブジェクトから引くと、継承された名前（constructor など）を拾う余地がある。
//     switch で直接呼ぶ（Codexの指摘）。
// ============================================================
// 'YYYY-MM-DD' を、その日の正午（JST）のミリ秒にする。未指定なら null（＝いま）。
//   正午にするのは、日付の境目で前後の日に倒れないようにするため。
function _ejDateMs(text) {
  var m = String(text || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0).getTime();
}

//   作業依頼の仕組み自体の版（★反映されたかを毎回の結果で見分けるため）。
//     2026-10-09、PushToEdge.js の印を上げ忘れたために
//     「反映済みの変更を未反映だと誤認」した。印は変更のたびに上げる。
var LB_JOB_BUILD = '2026-12-25b 合流：quotaBuild {resv:cutover} と remaining {autobookDup} の両方／前版 2026-12-25a(main) remaining {autobookDup}（設計122）／前版 2026-12-25a(S3) quotaBuild {resv:cutover}（設計105 改訂7 切り替えのコマンド・truth は断る）／2026-12-04a quotaBuild {resv:export|reconcile|compare|owncopy|backfill|status|reset|truth}（設計69 S2）／2026-12-01a remaining {payP1}（支払い方の値ごとの件数・決済ログの見出し・最新の日付・行数だけ・設計75 P1）／2026-11-26a remaining {vacancy}・{vacancyMode=list|off}（設計37 改訂5）／2026-11-24b remaining {wsPrecheck}・{writeShadow}・{wsProtect=setup}（設計54 S1a）／2026-11-24a remaining {healStatus}（自己修理 P1 の状態）／2026-11-20a 作業依頼の中の押し出しの記録をロックを放した直後に書く・実行中の印（設計47）';

function _ejRun(op, args) {
  return '[job ' + LB_JOB_BUILD + ']\n' + _ejRunInner(op, args);
}

function _ejRunInner(op, args) {
  switch (op) {
    case 'audit':          return _ejScrub(auditForEdgeMigrationText());
    case 'verify':         return verifyEdgeRemainingText();          // 元から氏名を出さない作りにする
    case 'previewMerge':   return _ejScrub(previewMemberMergeText());
    case 'testConnection': return _ejScrub(testEdgeConnectionText());
    // 残数が合わない会員を、オーナーの手を借りずに調べられるようにする（2026-09-29）。
    //   args = { name: '部分一致の氏名' }。読み取りだけ。氏名や電話は出さない。
    // args.name を渡せば会員1人の残数の内訳、args.date を渡せばその日の予約一覧。
    //   どちらも残数まわりの調査。新しいopを足すとオーナーに許可一覧の編集を
    //   お願いすることになるため、1つの窓口にまとめる（2026-09-30）。
    case 'remaining':
      // 繰越が「記録のない月」から生まれていないかの点検（氏名は出さない）
      if (args && args.carryImpact) return _ejScrub(carryRangeImpactText());
      // 契約行が二重に効いていないか＋会員画面にマイナスが出ていないか
      if (args && args.overlap) return _ejScrub(contractOverlapImpactText());
      // 月額会員の枠・繰越・消化・超過を1行ずつの表で出す（氏名は出さない）。
      //   ★新しいopを足さない（足すと許可一覧3箇所の更新がオーナー作業になる）。
      //     既存の窓口に寄せる方針（2026-09-30）に合わせ、ここへ足す。
      //   用途：頻度0の規則を変える前に、**誰がどれだけ影響するか**をまとめて見る。
      if (args && args.quotaTable) return _ejScrub(_monthlyQuotaTableText());
      // 締めの状態（どの月が締まっているか・いま締めたら止まるか）。読み取りだけ。
      //   「超過のまま月を跨ぐと会計上どうなるか」を事実で答えるために足した（2026-10-08）。
      if (args && args.closing) return _ejScrub(closingStatusText());
      // 日次点検をいま回して結果を読む（メールは送らない・記録も残さない）。
      //   いままで点検の結果は「悪化したときのオーナーのメール」でしか見えなかった。
      //   いまの状態を知りたいときに読めないのは不便で、確認も遅れる。
      if (args && args.health) return _ejScrub(healthCheckText());
      // shadow（写しとD1の食い違い）の心拍。args.shadow='preflight' なら入れる前の確認だけ。
      //   ★「0件」が「一致」なのか「比べていない」のかを区別するために作った（設計12）。
      if (args && args.shadow) return _ejScrub(shadowStatusText(args));
      // カレンダーの予定が「何として認識されたか」（読み取りだけ）。
      //   ★「反映されない」の原因を、遅れ／そもそも拾われていない に切り分けるため。
      if (args && args.calCheck) return _ejScrub(calendarRecognitionText(String(args.calCheck)));
      // 出勤枠がどれだけ新しいか（読み取りだけ）。
      //   ★「カレンダーを直したのに反映されない」に何分遅れか答えるため（2026-10-11）。
      if (args && args.slotsFresh) return _ejScrub(slotsFreshnessText());
      // トリガーの一覧（読み取りだけ）。止まった原因の特定に要る。
      //   ★2026-10-10、「点検が一度も走った記録がありません」の通知が来たとき、
      //     トリガーがあるのか無いのかを確かめる手段が無かった。
      if (args && args.triggers) return _ejScrub(triggerListText());
      // 届かなかったLINE通知が「誰のどの予約か」の候補（args.notifyFails=日数）。氏名・本文は出さない
      if (args && args.notifyFails) return _ejScrub(notifyFailsText(Number(args.notifyFails)));
      // トレーナーの連続セッションの実測（読み取りだけ・制限は入れない）。args.days/args.gap で条件を変える
      // 連続ルールの判定の記録（args.consecLog=日数）。弾いた判定が規則どおりかを、トレーナーと時刻で確かめる
      if (args && args.consecLog) return _ejScrub(consecLogText(Number(args.consecLog)));
      if (args && args.consec) return _ejScrub(consecutiveSessionsText(args));
      // LINEの用途別の送信通数（args.usage='2026-09'）。当月は予約が入りきっていないので
      //   見込みを立てるには実績が揃った前月を見る（2026-10-02 オーナー指示）。
      if (args && args.usage) return _ejScrub(lineUsageText(String(args.usage)));
      // 会員の LINE ID の照合状態を件数だけで出す（設計35 改訂1-6・読み取りだけ・氏名や ID は出さない）
      if (args && args.authAudit) return _ejScrub(_edgeAuthAuditText());
      // キャンセル理由（cancel_notes）の鍵ごと・状態ごとの件数だけ（設計36 改訂1-7・I-C6）。★ひとこと・ID の列は読まない
      if (args && args.cancelNotes) return _ejScrub(cancelNotesCountText());
      // 空き枠のお知らせ（設計37 改訂5）：vacancy=日数 で件数・状態・理由（名前・res_id・フル ID なし）／vacancyMode は 'list' か 'off' だけ（on はオーナーがエディタで）
      if (args && args.vacancyMode) return _ejScrub(lbVacancyJobMode(String(args.vacancyMode)));
      if (args && args.vacancy) return _ejScrub(lbVacancyStatusText(Number(args.vacancy)));
      // 書き込み（予約・取消・変更）の段ごとの所要時間（設計43 A）。数と固定の文字だけ
      if (args && args.writePerf) return _ejScrub(writePerfText());
      // 自己修理 P1 の状態（2026-11-24・I-H34）。要約・完走の印・保存の結果・台帳の行を列挙と日時だけで（読み取りだけ）。
      //   ★2026-11-24 本番で台帳が空のタブのまま初回から黙って止まっていた。CEO が自分で読めるようにする。新しい op は足さない
      if (args && (args.healStatus || args.heal_status)) return _ejScrub(lbHealStatusText());
      //   設計54 S1a：実装の前提の実測（件数と真偽だけ）・write-shadow の状態。新しい op は足さない
      if (args && args.wsPrecheck) return _ejScrub(lbWsPrecheckText());
      //   保護を置く（確かめられる範囲が通ったときだけ・冪等）。★結果を読んでから CEO が明示して呼ぶ
      if (args && args.wsProtect === 'setup') return _ejScrub(JSON.stringify(setupMetricsProtection()));
      if (args && args.writeShadow) return _ejScrub(lbWriteShadowStatusText());
      //   設計75 P1：支払い方の値ごとの件数と決済ログの見出し・最新の日付・行数だけ（氏名・メール・金額の明細は返さない）。新しい op は足さない
      if (args && args.payP1) return _ejScrub(lbPayP1Text());
      //   設計122：25日の自動予約が3回走った後の確かめ（台帳の二重・固定枠の印の型・結果の重なり）。件数だけ・新しい op は足さない
      if (args && args.autobookDup) return _ejScrub(lbAutobookDupText(String(args.autobookDup)));
      if (args && args.date) return _ejScrub(dayReservationsText(args.date));
      return _ejScrub(remainingDebugText((args && args.name) || ''));
    // 過去のある時点の残数を再現する（2026-10-04）。args = { name, at: '2026-09-25 12:56' }。
    //   いまの数字を何度見ても「その時点では空いて見えていた」ことは確かめられない。
    //   取得日時がその時点より後の予約を**計算に渡す前に除く**だけで、計算そのものは触らない。
    //   ★remaining とは別のopにする。name だけ渡して at を書き忘れたとき、
    //     黙って「いまの残数」を返すと、過去を見ているつもりで現在を見てしまう。
    case 'remainingAt':
      return _ejScrub(remainingAtText(args || {}));
    // リマインドの中身を、送らずに一覧する（読み取りだけ）。有効化の前に私が確認するため。
    // args.date（'2026-09-29'）を渡すと、その日を「今日」として一覧する。
    //   過去の実データで「誰に何が送られたか」を確かめるため。読み取りだけ。
    case 'nudgePreview':   return _ejScrub(lbNudgePreview(_ejDateMs(args && args.date)));
    // 契約から「枠」を作る（段階3-a の土台・2026-10-07）。
    //   args = { from:'2026-10', to:'2026-11', write:true }
    //   ★write を明示しない限り**書かない**（試すだけ）。
    //     枠はすべての残数の土台で、間違えると全員の残数が動く。
    //   設計69 S2：予約の正本を D1 へ移す前の取り込み・照合・比較・印の付け直し（args.resv）。
    //     ★新しい op を足さない（許可一覧3か所を変えない）。quotaBuild は書き込みの op＝ScriptLock を持って走る（設計69 §3-5）
    case 'quotaBuild':     if (args && args.resv) return _ejScrub(lbResvJob(args));
                           return _ejScrub(quotaBuildText(args || {}));
    case 'pushAll':        return _ejScrub(pushToEdgeAllText());
    default: throw new Error('許可されていない作業です：' + op);
  }
}

/** 1分ごとに呼ばれる。作業が無ければすぐ終わる（0.3〜0.5秒） */
// ロックが取れずに作業依頼を落とした回数を記録する。
//   ★ログだけでは気づけない。続くなら「18本のトリガーが重なりすぎ」という
//     本当の原因があり、二重書きの速い道も同じ理由で止まっている可能性がある。
function _ejNoteLockMiss(op) {
  try {
    var p = PropertiesService.getScriptProperties();
    var arr = [];
    try { arr = JSON.parse(p.getProperty('LB_JOB_LOCK_MISS') || '[]'); } catch (e) { arr = []; }
    if (Object.prototype.toString.call(arr) !== '[object Array]') arr = [];
    arr.unshift({ at: Date.now(), op: String(op || '') });
    arr = arr.slice(0, 20);
    p.setProperty('LB_JOB_LOCK_MISS', JSON.stringify(arr));
  } catch (e) { Logger.log('[job] ロック失敗を記録できませんでした: ' + (e && e.message)); }
}

function edgeJobPoll() {
  if (!_ejOn()) return;                       // 開発中だけ動かす

  // ★設定が無いまま回すと、1分ごとに失敗し続けてGASの実行枠を無駄に使う。
  //   その場合は見回り自体を止める（気づかないまま枠を消費しないため）。
  if (!_edgeProp('EDGE_URL') || !_edgeProp('EDGE_SECRET')) {
    PropertiesService.getScriptProperties().setProperty(EJ.ENABLED_PROP, '0');
    Logger.log('[job] EDGE_URL / EDGE_SECRET が未設定のため見回りを止めました。設定後に setupEdgeJobTrigger を実行してください。');
    return;
  }

  var claimed = null;
  try {
    var r = _ejPost({ action: 'claim' });
    if (!r || !r.success || !r.job) { _ejNoteOk(); return; }   // 何も無い＝即終了
    claimed = r.job;
    _ejNoteOk();
  } catch (e) {
    // 続けて失敗するなら、通信先か合言葉が間違っている。回り続けても直らないので止める。
    if (_ejNoteFail() >= 20) {
      PropertiesService.getScriptProperties().setProperty(EJ.ENABLED_PROP, '0');
      Logger.log('[job] 連続して届かないため見回りを止めました。EDGE_URL / EDGE_SECRET を確認してください。');
    }
    return;
  }

  // 写しを書き換える作業は、ほかの押し出しと重ならないようにする
  //   ★待ち時間を30秒にした（2026-10-09）。
  //     それまで5秒。**2026-10-09に同じ作業依頼が2回続けて落ちた。**
  //     このプロジェクトにはトリガーが18本あり、押し出し・温め直し・
  //     二重書きの心拍・カレンダー同期が頻繁に動く。5秒ではたまたま重なるだけで落ちる。
  //     リマインドで同じ問題を踏んでいる（2026-10-07・0秒待ちで送信が丸ごと飛んだ）。
  //     ★作業依頼は私（CEO）が調査・修復に使うもの。落ちると調べ直しになり、
  //       そのあいだ本番の状態が分からない。待って取れるほうがよい。
  //   ★取れなかったときは、その回数を記録する（続くなら本当の原因がある）。
  var lock = null, lockAt = 0;
  if (claimed.isWrite) {
    lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) {
      _ejNoteLockMiss(claimed.op);
      try { _ejPost({ action: 'report', requestId: claimed.requestId, ok: false,
                      error: 'ほかの処理が動いていました（30秒待っても取れず）' }); } catch (e2) {}
      return;
    }
    lockAt = Date.now();
  }

  var t0 = Date.now(), text = '', ok = false, err = null, releasedAt = 0;
  try {
    //   設計47：作業依頼の実行中の印（入れ子の押し出しを job_ として溜める）。★解除は専用の外側の finally
    _EJ_IN_RUN = true;
    try {
      text = _ejRun(claimed.op, claimed.args);
      ok = true;
    } catch (e) {
      // 生の例外文は内部構造が漏れるので、種類と短い説明だけにする
      err = _ejScrub(String((e && e.message) || e)).slice(0, 300);   // ★例外文にも氏名が入りうる
      ok = false;
    } finally {
      if (lock) { try { lock.releaseLock(); } catch (e3) {} releasedAt = Date.now(); }
    }
  } finally {
    _EJ_IN_RUN = false;
  }
  var elapsedMs = Date.now() - t0;   // 報告の秒数は記録を書く前に決める（記録が結果を変えない）

  //   設計47：ロックを放した直後に、作業依頼の中で溜めた押し出しの記録と作業依頼の全体（jobHold）を1回だけ書く
  _ejPushFlush(lock ? releasedAt - lockAt : -1, !ok);

  try {
    _ejPost({ action: 'report', requestId: claimed.requestId, ok: ok,
              //   ★最後にもう一度通す（窓口ごとの _ejScrub の付け忘れを、ここで必ず拾う・2026-10-17）
              result: '[' + claimed.op + '] ' + Math.round(elapsedMs / 1000) + '秒\n' + _ejScrub(text),
              error: err });
  } catch (e4) { Logger.log('[job] 報告に失敗: ' + (e4 && e4.message)); }
}

//   設計47：作業依頼の実行中の印（PushToEdge.js _edgeLocked が入れ子の名前を決めるのに使う）。実行ごとに偽で始まる
var _EJ_IN_RUN = false;
//   作業依頼の中の押し出しの記録を書く（ロックを放した後・1回だけ・例外は握りつぶす＝報告を変えない）
//   holdMs：作業依頼がロックを持った時間（-1＝ロックを取らない作業）
function _ejPushFlush(holdMs, threw) {
  try {
    if (holdMs >= 0) _edgeTallyKey('jobHold', holdMs, 0, threw);
    _edgePushFlush();
  } catch (e) {}
}

// 連続失敗の回数を覚える（届かない設定のまま回り続けないため）
function _ejNoteFail() {
  var n = Number(_edgeProp('EDGE_JOB_FAILS') || 0) + 1;
  try { PropertiesService.getScriptProperties().setProperty('EDGE_JOB_FAILS', String(n)); } catch (e) {}
  return n;
}
function _ejNoteOk() {
  if (_edgeProp('EDGE_JOB_FAILS')) {
    try { PropertiesService.getScriptProperties().setProperty('EDGE_JOB_FAILS', '0'); } catch (e) {}
  }
}

function setupEdgeJobTrigger() {
  var all = ScriptApp.getProjectTriggers();
  for (var i = 0; i < all.length; i++) {
    if (all[i].getHandlerFunction() === 'edgeJobPoll') ScriptApp.deleteTrigger(all[i]);
  }
  // ★設定が揃っていなければ始めない。1分ごとに失敗し続けるのを防ぐ。
  if (!_edgeProp('EDGE_URL') || !_edgeProp('EDGE_SECRET')) {
    Logger.log('❌ EDGE_URL / EDGE_SECRET が未設定です。スクリプトプロパティに登録してから実行してください。');
    return;
  }
  // 実際に届くかを先に確かめる。
  //   ★claim を使ってはいけない。仕事を1つ取って捨ててしまう（2026-09-29 実際にやった）。
  try { _ejPost({ action: 'ping' }); }
  catch (e) {
    Logger.log('❌ Workerに届きませんでした（' + (e && e.message) + '）。EDGE_URL / EDGE_SECRET を確認してください。');
    return;
  }
  ScriptApp.newTrigger('edgeJobPoll').timeBased().everyMinutes(1).create();
  PropertiesService.getScriptProperties().setProperty(EJ.ENABLED_PROP, '1');
  PropertiesService.getScriptProperties().setProperty('EDGE_JOB_FAILS', '0');
  Logger.log('✅ 届くことを確認し、1分ごとの見回りを設定しました。止めるときは stopEdgeJobPolling() を実行してください。');
}

function stopEdgeJobPolling() {
  PropertiesService.getScriptProperties().setProperty(EJ.ENABLED_PROP, '0');
  var all = ScriptApp.getProjectTriggers();
  for (var i = 0; i < all.length; i++) {
    if (all[i].getHandlerFunction() === 'edgeJobPoll') ScriptApp.deleteTrigger(all[i]);
  }
  Logger.log('見回りを止めました。');
}

// ============================================================
// 設計75 P1：支払い方の値と決済ログの形を、氏名なしで数える（読み取りだけ）
//   返すのは (1)「フォームの回答 1」の「支払」を含む見出しの列ごとに、値の文字列と件数
//   (2)「決済ログ」の見出しの行・最新の日付・行数 だけ。氏名・メール・金額の明細は返さない
//   ★値の文字列が名前らしい・メールらしい・電話らしい・長い自由文なら、返す前に伏せる（件数は数える）
//   ★_ejScrub をさらに通す（二重の守り）
// ============================================================
//   これより長い値は自由文とみなして伏せる／値の種類がこれより多ければ残りはまとめる
var LB_PAYP1_MAX_LEN = 20;
var LB_PAYP1_MAX_VALUES = 40;
function _lbPayP1Mask(v, names) {
  var t = String(v == null ? '' : v).replace(/^\s+|\s+$/g, '');
  if (!t) return { blank: true };
  if (/@/.test(t)) return { masked: 'mail' };
  //   ★支払い方の値に3桁以上の数字は要らない＝金額・番号・電話とみなして伏せる（関門②）
  if (/[0-9０-９]{3,}/.test(t) || /[0-9０-９]{2,}[-‐－]?[0-9０-９]{2,}[-‐－]?[0-9０-９]{3,}/.test(t)) return { masked: 'number' };   // 全角の数字も
  if (/様$/.test(t)) return { masked: 'name' };
  var flat = t.replace(/[ 　]+/g, '');
  for (var i = 0; i < names.length; i++) { var n = String(names[i]).replace(/[ 　]+/g, ''); if (n.length >= 2 && flat.indexOf(n) >= 0) return { masked: 'name' }; }
  if (t.length > LB_PAYP1_MAX_LEN) return { masked: 'long' };
  return { value: t };
}
function lbPayP1Text() {
  var names = [];
  try { names = _ejNameList(); } catch (e) { names = []; }
  var id = _lbProp('STAGING_CONTRACT_SS_ID') || LINE_BOOKING.CONTRACT_SS_ID;
  var ss = SpreadsheetApp.openById(id);
  var out = { build: LB_JOB_BUILD.slice(0, 10), method: null, log: null };
  // (1) 支払い方
  var sh = ss.getSheetByName('フォームの回答 1');
  if (!sh) out.method = { error: 'NO_SHEET' };
  else {
    var lastCol = sh.getLastColumn(), last = sh.getLastRow();
    var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    var cols = [];
    //   ★「支払」と「方法・方式・手段」を両方含み、金額・番号・ID・人・日付の語を含まない見出しだけ（支払金額・支払者ID を読まない・関門②）
    for (var c = 0; c < headers.length; c++) {
      var hh = String(headers[c]);
      if (hh.indexOf('支払') >= 0 && /方法|方式|手段/.test(hh) && !/額|金|番号|[iIｉＩ][dDｄＤ]|者|日|名/.test(hh)) cols.push(c);
    }
    var res = [];
    var vals = last >= 2 ? sh.getRange(2, 1, last - 1, lastCol).getValues() : [];
    for (var k = 0; k < cols.length; k++) {
      var cnt = {}, masked = { mail: 0, number: 0, name: 0, long: 0 }, blank = 0, total = 0;
      for (var r = 0; r < vals.length; r++) {
        var row = vals[r], any = false;
        for (var q = 0; q < row.length; q++) if (String(row[q] == null ? '' : row[q]).replace(/\s+/g, '') !== '') { any = true; break; }
        if (!any) continue;
        total++;
        var m = _lbPayP1Mask(row[cols[k]], names);
        if (m.blank) blank++;
        else if (m.masked) masked[m.masked]++;
        else cnt[m.value] = (cnt[m.value] || 0) + 1;
      }
      var list = Object.keys(cnt).map(function (v) { return { v: v, n: cnt[v] }; }).sort(function (a, b) { return b.n - a.n || (a.v < b.v ? -1 : 1); });
      var other = 0;
      if (list.length > LB_PAYP1_MAX_VALUES) { for (var z = LB_PAYP1_MAX_VALUES; z < list.length; z++) other += list[z].n; list = list.slice(0, LB_PAYP1_MAX_VALUES); }
      var hm = _lbPayP1Mask(headers[cols[k]], names);
      res.push({ header: hm.value || '（伏せた見出し）', counts: list, other: other, masked: masked, blank: blank, rows: total });
    }
    out.method = { columns: res, columnCount: cols.length };
  }
  // (2) 決済ログ
  var lg = ss.getSheetByName('決済ログ');
  if (!lg) out.log = { error: 'NO_SHEET' };
  else {
    var lc = lg.getLastColumn(), lr = lg.getLastRow();
    var hs = lc >= 1 ? lg.getRange(1, 1, 1, lc).getValues()[0] : [];
    var latest = null, rows = 0;
    if (lr >= 2 && lc >= 1) {
      var lv = lg.getRange(2, 1, lr - 1, lc).getValues();
      for (var i = 0; i < lv.length; i++) {
        var has = false;
        for (var j = 0; j < lv[i].length; j++) {
          var x = lv[i][j];
          if (x !== '' && x != null) has = true;
          if (x instanceof Date && !isNaN(x.getTime()) && (!latest || x.getTime() > latest.getTime())) latest = x;
        }
        if (has) rows++;
      }
    }
    out.log = { headers: hs.map(function (h) { var m = _lbPayP1Mask(h, names); return m.value || (m.blank ? '' : '（伏せた見出し）'); }), rows: rows,
                latest: latest ? Utilities.formatDate(latest, SETTINGS.TIMEZONE, 'yyyy-MM-dd') : null };
  }
  return JSON.stringify(out);
}

