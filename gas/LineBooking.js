// ============================================================
// LINE予約システム — Phase 1（会員登録基盤・ID Token検証・トレーナー認証）
// アカウント: tokowaka.fitness@gmail.com ／ 既存 pt-gas と同一スクリプトに相乗り
// 設計: line-booking/DESIGN.md・TECH_SPEC.md
// セキュリティ不変条件: decisions/0032（fail-closed 等）・0033（案B認証・構成）
// ------------------------------------------------------------
// ★機密の値はこのファイルに書かない。すべて Script Properties から名前で参照する:
//   LINE_CHANNEL_ID / LINE_CHANNEL_SECRET / LINE_MESSAGING_TOKEN /
//   LINE_ADMIN_TOKEN / LINE_WEBHOOK_TOKEN / LINE_CODE_SALT / STAGING_SPREADSHEET_ID
// ============================================================

var LINE_BOOKING = {
  MAP_SHEET:     'customer_line_map',   // 会員紐付け（制限付きSS）
  BALANCE_SHEET: 'line_balance',        // 月次残数（Phase 2）
  RESV_SHEET:    'line_reservations',   // line予約（Phase 2・既存reservationsは汚さない）
  TRAINER_SHEET: 'trainer_master',      // トレーナー認証（案B・line_user_id/role）
  CONTRACT_SS_ID: '1ch84msnulH7HX5DZ82yd0nRl5Hm95Ho72J39WCNfVkc',  // 契約フォーム回答（請求ブック）。列はヘッダ名で特定＝並べ替え可
  CARRYOVER_RATE: 1 / 3,   // 繰越率fallback（テーブル外の頻度のみ使用）。上限の本則は Allocate.js の LB_CARRY_CAP_TABLE（頻度→回数）＋契約「繰越上限」列override
  VERIFY_URL:    'https://api.line.me/oauth2/v2.1/verify',
  CODE_DIGITS:   6,
  CODE_TTL_MIN:  10,     // 認証番号の有効期限（分）
  CODE_MAX_TRIES: 5,     // lineUserId単位の照合試行上限（レート制限窓内）
  TRY_WINDOW_SEC: 600    // 試行カウントの窓（秒）＝10分
};

// customer_line_map 列（1始まり）
var MAP_COL = {
  LINE_USER_ID: 1, // A
  CUSTOMER_ID:  2, // B
  NAME:         3, // C
  PHONE:        4, // D
  TRAINER_ID:   5, // E
  CONTRACT_TYPE:6, // F
  CONTRACT_STAT:7, // G  active/suspended/expired
  AUTH_STATE:   8, // H  pending/verified/rejected
  LINKED_AT:    9, // I
  CODE_HASH:   10, // J  ワンタイム番号のhash（平文保存しない）
  CODE_EXPIRE: 11, // K  番号有効期限
  TRY_COUNT:   12, // L  照合試行回数（監査用）
  NOTE:        13, // M
  EMAIL:       14, // N  会員登録の基本情報（PII・制限付きSSのみ）
  BIRTHDAY:    15, // O  生年月日
  GOAL:        16, // P  トレーニングの目標・ご要望
  LANG:        17  // Q  表示/通知言語（'ja'|'en'・空欄はja）
};

// trainer_master 列（1始まり）
var TR_COL = { LINE_USER_ID:1, TRAINER_ID:2, NAME:3, ROLE:4, ACTIVE:5, NAME_EN:6 };   // F=英語名（空欄なら日本語名で表示）

// ============================================================
// 小道具
// ============================================================
function _lbProp(key) { return PropertiesService.getScriptProperties().getProperty(key); }

function _lbJson(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// 書き込み先SS（staging対応）。STAGING_SPREADSHEET_ID があればそちら＝本番SSを汚さない（憲法第13節）。
// ※本番デプロイ環境では STAGING_SPREADSHEET_ID を設定しないこと。将来デプロイID判定に置換予定。
function _lbIsStaging() { return !!_lbProp('STAGING_SPREADSHEET_ID'); }   // staging判定（本番はこのプロパティを設定しない）
function _lbSs() {
  var id = _lbProp('STAGING_SPREADSHEET_ID') || SETTINGS.SPREADSHEET_ID;
  //   ★設計100 段B：取消の要求の間だけ（LB_CXL_FAST）開いたものを使い回す。ID が違えば開き直す。入口（handleLineGet）で空にする
  var m = (typeof _LB_SS_MEMO !== 'undefined') ? _LB_SS_MEMO : null;
  if (m && m.on === true) {
    if (m.id === id && m.ss) return m.ss;
    var ss = SpreadsheetApp.openById(id);
    m.id = id; m.ss = ss;
    return ss;
  }
  return SpreadsheetApp.openById(id);
}
var _LB_SS_MEMO = null;
var LB_SS_MEMO_OPS = { line_cancelReservation: 1, line_ownerFreeCancel: 1 };

// 会員名簿を読む幅。
//   ★照合状態（8列目）までは必ず読む。
//     氏名（3列目）までしか読まずに照合状態を参照していたため、
//     undefined が 'verified' と一致せず **静かに全員が除外される**事故が
//     2026-09-29（残数の突合）と 2026-10-01（棚卸し）で2日続けて起きた。
//     例外も出ず件数が0になるだけなので気づきにくい。幅は1箇所で決める。
function _lbMapWidth(sh) {
  // getLastColumn を持たない相手（検証用の身代わり等）でも落とさない。
  var last = 0;
  try { if (sh && typeof sh.getLastColumn === 'function') last = sh.getLastColumn(); } catch (e) {}
  return Math.max(MAP_COL.NOTE || 14, MAP_COL.AUTH_STATE, last);
}

function _lbSheet(name) {
  var ss = _lbSs();
  return ss.getSheetByName(name);
}

// SHA-256 hex。認証番号は平文保存しない（decisions/0032 不変条件④）。
function _lbHashCode(code) {
  var salt = _lbProp('LINE_CODE_SALT') || '';
  var raw  = String(code) + ':' + salt;
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] & 0xff).toString(16);
    hex += (b.length === 1 ? '0' : '') + b;
  }
  return hex;
}

// 一定長のランダム数字コード
function _lbRandomCode(digits) {
  var s = '';
  for (var i = 0; i < digits; i++) { s += Math.floor(Math.random() * 10); }
  return s;
}

// ============================================================
// ① ID Token検証（fail-closed・decisions/0032 不変条件①）
//    失敗・未設定・異常応答・例外のいずれでも必ず拒否する。
//    既存 verifyRecaptcha の fail-open（可用性優先で許可）を絶対に真似ない。
// ============================================================
function verifyLineIdToken(idToken) {
  var channelId = _lbProp('LINE_CHANNEL_ID');
  if (!channelId) { Logger.log('verifyLineIdToken: LINE_CHANNEL_ID未設定 → 拒否(fail-closed)'); return { ok:false, code:'UNAUTHORIZED' }; }
  if (!idToken)   { return { ok:false, code:'UNAUTHORIZED' }; }
  // 検証済み結果を5分だけ再利用（api.line.me往復を省き体感短縮・decisions/0032補遺）。
  // 初回は必ず下でfail-closed検証。キャッシュは"検証済みlineUserIdの再利用"で認証を緩めない。
  var _cache = CacheService.getScriptCache();
  var _ckey = 'idtok_' + _lbHashCode(idToken).substring(0, 40);
  var _hit = _cache.get(_ckey);
  if (_hit) { return { ok:true, lineUserId: _hit }; }
  try {
    var res = UrlFetchApp.fetch(LINE_BOOKING.VERIFY_URL, {
      method: 'post',
      payload: { id_token: idToken, client_id: channelId },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) { return { ok:false, code:'UNAUTHORIZED' }; }
    var data = JSON.parse(res.getContentText());
    // aud一致（他LIFFアプリのトークンによる成りすまし防止）
    if (String(data.aud) !== String(channelId)) { return { ok:false, code:'UNAUTHORIZED' }; }
    // exp検証（LINE側も検証済だが多層で）
    if (data.exp && (Number(data.exp) * 1000) < new Date().getTime()) { return { ok:false, code:'UNAUTHORIZED' }; }
    if (!data.sub) { return { ok:false, code:'UNAUTHORIZED' }; }
    _cache.put(_ckey, String(data.sub), 300); // 検証成功を5分キャッシュ
    return { ok:true, lineUserId: String(data.sub), name: data.name || '' };
  } catch (err) {
    Logger.log('verifyLineIdToken 例外 → 拒否(fail-closed): ' + err.message);
    return { ok:false, code:'UNAUTHORIZED' };
  }
}

// ============================================================
// doPost — line系の唯一の入口
//   ・Webhook（LINE Platform→GAS）と LIFF API（クライアント→GAS）を分離
//   ・LIFF API は全action入口で verifyLineIdToken を通し lineUserId を確定
//   ・body の lineUserId / customer_id は一切信用しない（decisions/0032 不変条件②）
// ============================================================
function doPost(e) {
  _LB_LOCK_TALLY = null;   // 設計47
  try {
    if (!e || !e.postData || !e.postData.contents) return _lbJson({ success:false, code:'BAD_REQUEST' });

    // Webhook判定：URLクエリ ?type=webhook で明示（GASはヘッダ非取得のため署名の代わりにwhTokenで検証）
    var p = (e.parameter) || {};
    if (p.type === 'webhook') { return handleLineWebhook(e); }

    var body = JSON.parse(e.postData.contents);
    body.opId = _lbScreenOpId(body.opId);   // 設計105 §4-5：旧経路でも画面の op_id は UUID v4 だけ（関門② 01a28388）
    var action = body.action || '';

    // 管理系（ADMIN_TOKEN必須）— ID Tokenではなく管理トークンで守る（不変条件③）
    if (action === 'issueVerifyCode') {
      if (!_lbRequireAdmin(body.adminToken)) return _lbJson({ success:false, code:'UNAUTHORIZED' });
      return _lbJson(issueVerifyCode(body));
    }

    // ここから先は全て会員LIFF系 → ID Token検証を最初に通す
    var auth = verifyLineIdToken(body.idToken);
    if (!auth.ok) return _lbJson({ success:false, code:'UNAUTHORIZED' });
    var lineUserId = auth.lineUserId;   // ★以降これだけを信用する

    // ★書き込みのあと必ず写しを直す（2026-10-08・Codex関門①で判明した漏れ）。
    //   いま生きている経路は doGet → handleLineGet → _lbDispatch → edgeAfterWrite。
    //   この doPost は旧経路だが**公開Web Appなので到達可能**で、
    //   `edgeAfterWrite` を通らないため予約してもD1に伝わらなかった。
    //   case ごとに return せず、1つの出口にまとめる。
    var _res;
    //   設計108：友だちの関門（旧経路にも置く・止めるときだけ答えがある）
    var _fgP = (typeof _lbFriendGate === 'function') ? _lbFriendGate('line_' + action, lineUserId) : null;
    if (_fgP) return _lbJson(_fgP);
    switch (action) {
      case 'verifyMembership':   _res = verifyMembership(lineUserId, body.code); break;
      case 'getMemberStatus':    _res = getMemberStatus(lineUserId); break;
      case 'getTrainers':        _res = getTrainers(); break;
      case 'getTrainerSlots':    _res = getTrainerSlots(body, lineUserId); break;   // ★検証済みの lineUserId（顧客かを見る・設計18）
      case 'makeReservationLine':_res = makeReservationLine(lineUserId, body); break;
      case 'makeReservationLineProxy': {
        var tr = requireTrainer(lineUserId);           // 案B：トレーナー権限を確認
        _res = tr ? makeReservationLineProxy(tr, body) : { success: false, code: 'FORBIDDEN' };
        break;
      }
      // Phase 4以降: getMyReservations/cancelReservation/changeReservation/confirmAttendance
      default: _res = { success:false, code:'UNKNOWN_ACTION' };
    }
    // 中央出口と同じ形。action 名も同じ前置き（line_）に揃える
    try { edgeAfterWrite('line_' + action, body, _res, lineUserId); } catch (e) {}
    return _lbJson(_res);
  } catch (err) {
    Logger.log('doPost エラー: ' + err.message);
    return _lbJson({ success:false, code:'SERVER_ERROR' });
  } finally {
    _lbWlFlush();   // 設計47：旧経路の出口でも数を書く（ロックを持たずに・例外は握りつぶす）
  }
}

// ============================================================
// liffApi — LIFF（HtmlService sandbox）から google.script.run で呼ぶ窓口
//   ★HtmlServiceのサンドボックスからは fetch がCORSで通らないため、
//     クライアントは fetch ではなく google.script.run.liffApi(...) を使う。
//   doPost と同じく、入口で必ず verifyLineIdToken を通し lineUserId を確定する。
//   引数/戻り値は JSON文字列（google.script.run は構造体をそのまま返せるが、
//   互換のため文字列で統一）。
// ============================================================
function liffApi(payloadJson) {
  _LB_LOCK_TALLY = null;   // 設計47
  try {
    var body = JSON.parse(payloadJson || '{}');
    body.opId = _lbScreenOpId(body.opId);   // 設計105 §4-5：旧経路でも画面の op_id は UUID v4 だけ（関門② 01a28388）
    var action = body.action || '';
    var auth = verifyLineIdToken(body.idToken);
    if (!auth.ok) return JSON.stringify({ success: false, code: 'UNAUTHORIZED' });
    var lineUserId = auth.lineUserId;
    var res;
    //   設計108：友だちの関門（旧経路にも置く）
    var _fgL = (typeof _lbFriendGate === 'function') ? _lbFriendGate('line_' + action, lineUserId) : null;
    if (_fgL) return JSON.stringify(_fgL);
    switch (action) {
      case 'getMemberStatus':    res = getMemberStatus(lineUserId); break;
      case 'verifyMembership':   res = verifyMembership(lineUserId, body.code); break;
      case 'getTrainers':        res = getTrainers(); break;
      case 'getTrainerSlots':    res = getTrainerSlots(body, lineUserId); break;   // ★検証済みの lineUserId（設計18）
      case 'makeReservationLine':res = makeReservationLine(lineUserId, body); break;
      case 'makeReservationLineProxy': {
        var tr = requireTrainer(lineUserId);
        res = tr ? makeReservationLineProxy(tr, body) : { success: false, code: 'FORBIDDEN' };
        break;
      }
      default: res = { success: false, code: 'UNKNOWN_ACTION' };
    }
    // ★doPost と同じ理由（2026-10-08・Codex関門①）。旧経路でも写しを直す。
    try { edgeAfterWrite('line_' + action, body, res, lineUserId); } catch (e) {}
    return JSON.stringify(res);
  } catch (err) {
    Logger.log('liffApi エラー: ' + err.message);
    return JSON.stringify({ success: false, code: 'SERVER_ERROR', message: err.message });
  } finally {
    _lbWlFlush();   // 設計47：旧経路の出口でも数を書く（ロックを持たずに・例外は握りつぶす）
  }
}

// ============================================================
// handleLineGet — GitHub Pages上のLIFFから JSONP(doGet) で呼ぶ窓口
//   ★LIFF画面はGitHub Pages（独自ドメイン）でホストし、GAS HtmlServiceは使わない
//     （HtmlServiceは消せないバナー＋googleusercontent.comドメインでliff.initが停止するため）。
//   ★GitHub Pages→GASはCORSでfetch不可のため、既存の体験予約と同じ JSONP(doGet+callback) で通信する。
//   入口で必ず verifyLineIdToken を通し lineUserId を確定（body/paramのidは信用しない）。
//   注意：JSONPはGETのため idToken がURLに載る（短命JWT・aud検証必須で影響限定・実行ログに残る点はdecisions/0033補遺に記録）。
// ============================================================
// 窓口。ここを1つの出口にして、書き込みが成功したら写しを直す。
//   ★各 case に個別に書き足さない。足し忘れがそのまま
//     「古い残数が見える」につながるため、必ずここを通す。
function handleLineGet(params) {
  var action = String((params && params.action) || '');
  _LB_WRITE_CUST = null;   // 設計45：前の要求の値を持ち越さない
  _LB_LOCK_TALLY = null;   // 設計47：前の要求の数を持ち越さない
  _lbWpStart(action);   // 書き込みの段ごとの時間（設計43 A）。対象外の操作では何もしない
  _lbNotifyHoldStart(action);   // 設計45b：対象の操作でスイッチがオンなら LINE 通知を保留する（オフ・対象外は何もしない）
  _LB_SS_MEMO = null;           // 設計100：前の要求の Spreadsheet を持ち越さない
  if (typeof LB_SS_MEMO_OPS !== 'undefined' && LB_SS_MEMO_OPS[action] && typeof _lbCxlFastOn === 'function' && _lbCxlFastOn()) _LB_SS_MEMO = { on: true, id: '', ss: null };
  var res, auth;
  try {
    var _tv = new Date().getTime();
    auth = verifyLineIdToken(params && params.idToken);
    Logger.log('[perf] verifyLineIdToken: ' + (new Date().getTime() - _tv) + 'ms (' + action + ')');
    _lbWpMark('auth');
    if (!auth.ok) { res = { success: false, code: 'UNAUTHORIZED' }; _lbWpFinish(res, null); return res; }

    res = _lbDispatch(params, action, auth.lineUserId, auth);
    _lbWpMark('other');
  } catch (eD) {
    //   ★認証と振り分けが外へ投げた例外だけ。記録してから同じ例外を投げ直す（ふるまいは変えない・設計43 関門①）
    _lbNotifyHoldSettle(false);   // 設計45b：保留した通知を投げ直す前に今の経路で送る（黙って落とさない）
    _lbWpFinish(null, eD);
    _lbWlFlush();   // 設計47：ロックを取った後の例外の経路でも数を書く（書き込みのロックは関数の finally で放してある・例外は握りつぶす）
    throw eD;
  }

  //   設計45b：保留した通知を、トリガーを作る前に待ちへ入れる（先に動いたトリガーが空振りしない）
  _lbNotifyHoldPersist();
  // 写しを直す。ここで何が起きても、返す答えは変えない。
  try { edgeAfterWrite(action, params, res, auth.lineUserId); } catch (e) {}
  //   設計45b：トリガーを作れなかった・待ちに入れられなかった通知は、ここで今の _lbPush で送る
  _lbNotifyHoldSettle(true);
  _lbWpFinish(res, null);
  _lbWlFlush();   // 設計47：ロックの競合の数（ロックを持たずに1回だけ）
  return res;
}

// ============================================================
// 書き込みの段ごとの所要時間（設計43 A・2026-11-13）
//   ★持つのは 操作名（固定の集合）・成否・コード（許可リストに完全一致）・版・最後の印・段の ms だけ。
//     氏名・電話・LINE ID・予約ID・例外の文は持たない（I77）
//   ★ロックは取らない（裏の押し出しと同じ ScriptLock を取ると計測が遅さを作る）＝同時に終わった2件の片方が落ち得る＝標本
//   ★記録の失敗は握りつぶす（予約の結果を変えない）
//   ★印は「処理を終えた直後に、終えた処理の段の名前で」付ける。前の印からいままでをその段に足す
// ============================================================
var LB_WP = {
  PROP: 'LB_WRITE_PERF', BAD_PROP: 'LB_WRITE_PERF_BAD', MAX: 60, MAX_BYTES: 8000,
  STAGES: ['auth', 'pre', 'lock', 'remain', 'calread', 'cal', 'sheet', 'notify', 'edgeQ', 'edgeSend', 'other', 'member', 'edgeMark', 'notifyCalc', 'notifyQ',
           'preTrainer', 'preLedger', 'preType', 'remainText'],
  //   ★2026-11-18：変更の pre をトレーナー名簿（preTrainer）・台帳（preLedger）・契約種別（preType）に、
  //     remain を芯（remain）とトレーナー宛の文（remainText）に分けた。後ろに足した＝古い行の位置は変わらない。
  //     反映の前の行（段15個）も読めるように STAGES_V3 を残す
  STAGES_V3: ['auth', 'pre', 'lock', 'remain', 'calread', 'cal', 'sheet', 'notify', 'edgeQ', 'edgeSend', 'other', 'member', 'edgeMark', 'notifyCalc', 'notifyQ'],
  //   ★設計45b：notifyCalc（予約のトレーナー宛の残数の文＝応答の前に残る計算）・notifyQ（通知の待ちへの追加と片付け）を後ろに足した。
  //     M2（段13個）が先に反映された場合の行も読めるように STAGES_V2 を残す
  STAGES_V2: ['auth', 'pre', 'lock', 'remain', 'calread', 'cal', 'sheet', 'notify', 'edgeQ', 'edgeSend', 'other', 'member', 'edgeMark'],
  //   ★設計45：member（会員名簿の読み）・edgeMark（写しを後ろへ回すときの待ちへの追加と印の送信）を**後ろに**足した。
  //     反映の前の記録（段11個の行）も読めるように、古い並びを残す（行の長さで見分ける）
  STAGES_V1: ['auth', 'pre', 'lock', 'remain', 'calread', 'cal', 'sheet', 'notify', 'edgeQ', 'edgeSend', 'other'],
  OPS: { line_makeReservationLine: 1, line_makeReservationLineProxy: 1, line_makeBatchReservation: 1, line_makeBatchReservationProxy: 1,
         line_makeTransferReservation: 1, line_cancelReservation: 1, line_changeReservation: 1, line_ownerFreeCancel: 1, line_ownerFreeChange: 1 }
  //   ★設計82 の付け替え（line_reassignTrainer）は入れない（EDGE_SLOTS_ONLY_LAG と同じ9つ＝write-perf ⑤-9）。所要 ms は booking_metrics の REASSIGN_* に残す
};
//   予約・取消・変更が返すコード（このファイルの return 文から集めた）。ここに無いものは OTHER
var LB_WP_CODES = { NOT_FRIEND: 1, UNAUTHORIZED: 1, UNKNOWN_ACTION: 1, BAD_REQUEST: 1, NOT_VERIFIED: 1, NO_SHEET: 1, NOT_FOUND: 1, BAD_EXPECTATION: 1,
  AMBIGUOUS_RESERVATION_ID: 1, FORBIDDEN: 1, ALREADY: 1, SERVER_ERROR: 1, PAST: 1, OUTCOME_CHANGED: 1, NO_TRANSFER_CHANGE: 1, SAME_DAY: 1,
  CONTRACT_INACTIVE: 1, SLOT_TAKEN: 1, SLOT_CHECK_UNAVAILABLE: 1, TOO_SOON: 1, NO_REMAINING: 1, REVIEW_REQUIRED: 1, INVALID_ATTENDEE_COUNT: 1,
  BALANCE_NOT_APPROVED: 1, BOOKING_FROZEN: 1, NOT_LIVE: 1, RESERVATION_SOURCE_UNAVAILABLE: 1, NOT_OPEN_YET: 1, BUSY: 1,
  NO_TRANSFER_ENTITLEMENT: 1, OUT_OF_CONTRACT: 1, RECURRING_DISABLED: 1,
  SAME_TRAINER: 1, CHANGED: 1, NOT_SUPPORTED: 1, TRAINER_EVENT_UNCLEAR: 1, B1_EVENT_UNCLEAR: 1 };   // 設計82
var _LB_WP = null;   // GAS の実行は要求ごとに独立＝この要求だけの記録器
//   ★設計54 S1a：予約の芯（_lbReserveCoreImpl）が「どこで決まったか」と材料を置く場所。芯を呼ぶたびに作り直す（Script Property は使わない）
var _LB_WS = null;
//   ★設計45：書き込みの関数が既に知っている会員ID（氏名は持たない）。edgeAfterWrite が名簿を読み直さずに使う。
//     handleLineGet の入口で null に戻す。応答には載せない
var _LB_WRITE_CUST = null;
//   ★設計45b：要求の中で保留した LINE 通知（配列のときだけ保留する）・待ちに入れた id・一回限りトリガーを作れたか。
//     handleLineGet の入口（_lbNotifyHoldStart）で戻す。トリガー・作業依頼の実行では null のまま＝今のまま送る
var _LB_NOTIFY_HOLD = null;
var _LB_NOTIFY_PERSISTED = null;
var _LB_CAL_SCHEDULED = false;

function _lbWpStart(action) {
  _LB_WP = null;
  if (!LB_WP.OPS[String(action || '')]) return;
  var now = Date.now();
  _LB_WP = { op: String(action).replace(/^line_/, ''), t0: now, last: now, at: 'start', ms: {} };
}

function _lbWpMark(stage) {
  var w = _LB_WP;
  if (!w) return;
  var now = Date.now();
  var st = (LB_WP.STAGES.indexOf(stage) >= 0) ? stage : 'other';
  w.ms[st] = (w.ms[st] || 0) + Math.max(0, now - w.last);
  w.last = now;
  w.at = st;
}

function _lbWpCode(res, err) {
  if (err) return 'THROW';
  if (res && res.success === true) return 'OK';
  var c = (res && typeof res.code === 'string') ? res.code : '';
  return Object.prototype.hasOwnProperty.call(LB_WP_CODES, c) ? c : 'OTHER';
}

//   1件を行にする（純粋）。[時刻, 操作, 成否, コード, 版, 最後の印, 段のms…, 合計]
function _lbWpRow(w, res, err, now) {
  var row = [now, w.op, (!err && res && res.success === true) ? 1 : 0, _lbWpCode(res, err),
             String((typeof LB_HEALTH_BUILD === 'string') ? LB_HEALTH_BUILD : '').slice(0, 11), w.at];
  for (var i = 0; i < LB_WP.STAGES.length; i++) row.push(Math.round(w.ms[LB_WP.STAGES[i]] || 0));
  row.push(Math.max(0, now - w.t0));
  return row;
}

//   行の形を確かめる（純粋・設計43 関門②）。数と固定の文字だけでできた行だけを真にする。
//   ★書くときも読むときも通す。手で直された・古い版の・部分的に壊れた記録を「数と固定の文字だけ」と言い切るため
function _lbWpStagesOf(r) {
  //   行の長さで段の並びを決める（設計45 で段を後ろに足した。古い行は段11個）
  if (Object.prototype.toString.call(r) !== '[object Array]') return null;
  if (r.length === 6 + LB_WP.STAGES.length + 1) return LB_WP.STAGES;
  if (r.length === 6 + LB_WP.STAGES_V3.length + 1) return LB_WP.STAGES_V3;
  if (r.length === 6 + LB_WP.STAGES_V2.length + 1) return LB_WP.STAGES_V2;
  if (r.length === 6 + LB_WP.STAGES_V1.length + 1) return LB_WP.STAGES_V1;
  return null;
}
function _lbWpValidRow(r) {
  if (!_lbWpStagesOf(r)) return false;
  function nonNegInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0; }
  if (!nonNegInt(r[0]) || r[0] <= 0) return false;
  if (typeof r[1] !== 'string' || !LB_WP.OPS['line_' + r[1]]) return false;
  if (r[2] !== 0 && r[2] !== 1) return false;
  if (typeof r[3] !== 'string' || !(r[3] === 'OK' || r[3] === 'THROW' || r[3] === 'OTHER' || Object.prototype.hasOwnProperty.call(LB_WP_CODES, r[3]))) return false;
  if (typeof r[4] !== 'string' || !/^(\d{4}-\d{2}-\d{2}[a-z]?)?$/.test(r[4])) return false;
  if (typeof r[5] !== 'string' || !(r[5] === 'start' || LB_WP.STAGES.indexOf(r[5]) >= 0)) return false;
  for (var i = 6; i < r.length; i++) if (!nonNegInt(r[i])) return false;
  return true;
}

function _lbWpFinish(res, err) {
  var w = _LB_WP;
  _LB_WP = null;
  if (!w) return false;
  try {
    var now = Date.now();
    if (now > w.last) { w.ms.other = (w.ms.other || 0) + (now - w.last); }   // 印の無い残りは other
    var row = _lbWpRow(w, res, err, now);
    var p = PropertiesService.getScriptProperties();
    var raw = p.getProperty(LB_WP.PROP);
    var items = [];
    if (raw) {
      var o = null;
      try { o = JSON.parse(raw); } catch (eP) { o = null; }
      //   ★1行でも形が外れていたら、印（時刻だけ）を残して記録ごと作り直す（外れた行を書き戻さない・関門②）
      var good = !!(o && typeof o === 'object' && Object.prototype.toString.call(o.items) === '[object Array]');
      if (good) { for (var gi = 0; gi < o.items.length; gi++) if (!_lbWpValidRow(o.items[gi])) { good = false; break; } }
      if (good) items = o.items;
      else { try { p.setProperty(LB_WP.BAD_PROP, String(now)); } catch (eB) {} }
    }
    items.unshift(row);
    if (items.length > LB_WP.MAX) items = items.slice(0, LB_WP.MAX);
    var s = JSON.stringify({ v: 1, stages: LB_WP.STAGES, items: items });
    while (s.length > LB_WP.MAX_BYTES && items.length > 1) { items.pop(); s = JSON.stringify({ v: 1, stages: LB_WP.STAGES, items: items }); }
    p.setProperty(LB_WP.PROP, s);
    return true;
  } catch (e) { return false; }
}

// ============================================================
// 設計47（2026-11-20・ops/design/47-push-lock-contention.md）：ロックの競合を数える＋ロック待ちは BUSY で返す
//   ★記録は数と固定の名前だけ（op／kind は許可リスト・外は OTHER）。例外の文・会員ID・予約ID・氏名・LINE ID を持たない
//   ★記録はロックを持たずに書く（書き込み・押し出しのロックの区間を延ばさない）＝同時に終わった2件の片方が落ちうる＝下限
//   ★記録の失敗で予約・押し出しの結果を変えない（握りつぶす）
// ============================================================
var LB_LC = {
  WRITE_PROP: 'LB_WRITE_LOCK_COUNT',   // 書き込み（対象10操作）がロックを取りに行った回・BUSY の回
  PUSH_PROP: 'LB_EDGE_PUSH_COUNT',     // 押し出しが ScriptLock を握った時間（PushToEdge.js _edgeLocked）
  BAD_PROP: 'LB_LOCK_COUNT_BAD',       // 壊れていた・大きすぎた：鍵の名前・理由・時刻だけ（中身は写さない）
  MAX_BYTES: 8000, KEEP_DAYS: 3,
  WAIT_MS: 10000,                      // 書き込みがロックを待つ時間（今の waitLock(10000) と同じ）
  WRITE_OPS: { reserve: 1, cancel: 1, change: 1, undoSdc: 1, recurAdd: 1, recurDel: 1, verify: 1, selfReg: 1, merge: 1, offline: 1, trial: 1, reassign: 1, pickup: 1 },   // trial＝設計90（_lbTrialWithLock）
  SUM: { n: 1, busy: 1, err: 1, skip: 1, thrown: 1, holdSum: 1, over10Sum: 1,   // err＝tryLock 自体の例外（BUSY にせず投げ直した回）
         yields: 1, yieldLost: 1, homeMiss: 1, homeStale: 1, homeRaced: 1, homeContract: 1, runStop: 1,
         retry: 1, retryGot: 1,
         sent: 1, sStale: 1, sUnknown: 1, sRecFail: 1, sErr: 1, buildFail: 1, tick: 1, unfinished: 1 },   // 設計112b：空き枠の写しの結果（slotsOut）   // 設計112：押し出しの取り直し（取り直した回・取り直しで取れた回）     // 設計100：段ごとに放した回・取り直せなかった回・封の後の読み・古い世代・計算の間に変わった会員
  MAX: { waitMax: 1, holdMax: 1, runMax: 1, buildMax: 1 },   // 設計112b：buildMax＝空き枠の作り直しの最長                                     // 設計100：holdMax＝途切れない1回の保持の最長・runMax＝本体の壁時計
  BUSY_MESSAGE: 'ただいま混み合っています。少し時間をおいてもう一度お試しください（まだ何も変更されていません）。'
};
//   要求の中で溜める（書き込みの記録）。handleLineGet・doPost・liffApi の出口と保守関数の終わりで1回だけ書く
var _LB_LOCK_TALLY = null;

function _lbUtf8Bytes(s) {
  s = String(s);
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
    else n += 3;
  }
  return n;
}
function _lbLcDay(nowMs) { return Utilities.formatDate(new Date(nowMs), 'Asia/Tokyo', 'yyyy-MM-dd'); }

//   溜めた数を日ごとの記録へ足す。key は固定の名前・値は数だけ。壊れていたら上書きせず BAD に時刻だけ
//   ★書く前に UTF-8 のバイト数を測り、8,000バイトを超えたら古い日から落とす。今日だけで超えたら書かない
function _lbLcMerge(prop, tally, nowMs) {
  var p = PropertiesService.getScriptProperties();
  var now = (typeof nowMs === 'number') ? nowMs : Date.now();
  var bad = function (why) { try { p.setProperty(LB_LC.BAD_PROP, prop + '|' + why + '|' + now); } catch (e) {} return false; };
  var raw = p.getProperty(prop);
  var o = {};
  if (raw) {
    try { o = JSON.parse(raw); } catch (eJ) { return bad('BAD_JSON'); }
    if (!o || typeof o !== 'object' || Object.prototype.toString.call(o) === '[object Array]') return bad('BAD_SHAPE');
  }
  var day = _lbLcDay(now);
  var d = o[day] || {};
  if (typeof d !== 'object' || Object.prototype.toString.call(d) === '[object Array]') return bad('BAD_DAY');
  for (var k in tally) {
    if (!Object.prototype.hasOwnProperty.call(tally, k)) continue;
    var src = tally[k], dst = d[k] || {};
    for (var f in src) {
      if (!Object.prototype.hasOwnProperty.call(src, f)) continue;
      var v = Number(src[f]);
      if (!isFinite(v)) continue;
      if (LB_LC.MAX[f]) dst[f] = Math.max(Number(dst[f] || 0), v);
      else if (LB_LC.SUM[f]) dst[f] = Number(dst[f] || 0) + v;
    }
    d[k] = dst;
  }
  o[day] = d;
  var days = [];
  for (var dk in o) if (Object.prototype.hasOwnProperty.call(o, dk) && /^\d{4}-\d{2}-\d{2}$/.test(dk)) days.push(dk);
  days.sort();
  days = days.slice(-LB_LC.KEEP_DAYS);
  var keep = {};
  for (var i = 0; i < days.length; i++) keep[days[i]] = o[days[i]];
  var s = JSON.stringify(keep);
  while (_lbUtf8Bytes(s) > LB_LC.MAX_BYTES && days.length > 1) { delete keep[days.shift()]; s = JSON.stringify(keep); }
  if (_lbUtf8Bytes(s) > LB_LC.MAX_BYTES) return bad('TOO_BIG');
  p.setProperty(prop, s);
  return true;
}

//   書き込みのロックを取る（設計47 A2）。既に持っていれば取り直さない（予約の芯が変更から呼ばれるとき）。
//   ★取れなければ { got:false }＝呼ぶ側は何も書かずに BUSY を返す。ロックを取った後の例外は呼ぶ側の今のまま
function _lbTakeWriteLock(op) {
  var key = LB_LC.WRITE_OPS[op] ? op : 'OTHER';
  var lock = LockService.getScriptLock();
  var held = false;
  try { held = lock.hasLock(); } catch (e) { held = false; }
  if (held) return { got: true, owned: false, lock: lock };
  var t0 = Date.now();
  var got = false;
  //   ★tryLock の例外は BUSY にしない（「混んでいる」と言い切れない＝今までどおり例外で返す・関門② 設計47）。数だけ別の項目 err に
  try { got = lock.tryLock(LB_LC.WAIT_MS); }
  catch (e2) { _lbWlTallyErr(key); throw e2; }
  var waitMs = Date.now() - t0;
  _lbWlTally(key, got, waitMs);
  return { got: got, owned: got, lock: got ? _lbWlHoldWrap(lock, key) : lock };   // 設計112：自分で取ったときだけ包んで保持の長さを数える
}
//   設計112 I-EL3：書き込みが ScriptLock を持った長さ（取ってから放すまで）を op ごとに数える。
//     ★メモリに足すだけ（I/O なし＝保持を延ばさない）。書くのは既存の出口の _lbWlFlush（放した後）。
//     S3 の _lbResvGate（ロックの後に Worker の /resv/status を読む）もこの保持に入る。
//     入れ子（変更から呼ばれる予約の芯）は包まない＝外側の op（change）に入る。2回目の releaseLock は数えない。
//     ★拾い役（pickup・lbCalSyncTick から＝要求の出口が無い）は放した直後に書く（顧客の応答に乗らない経路だけ）
function _lbWlHoldWrap(real, op) {
  var t0 = Date.now(), done = false;
  return {
    hasLock: function () { return real.hasLock(); },
    tryLock: function (ms) { return real.tryLock(ms); },
    waitLock: function (ms) { return real.waitLock(ms); },
    releaseLock: function () {
      var h = Date.now() - t0;
      var r = real.releaseLock();
      if (!done) {
        done = true;
        _lbWlHold(op, h);
        if (op === 'pickup') { try { _lbWlFlush(); } catch (eF) {} }
      }
      return r;
    }
  };
}
function _lbWlHold(op, holdMs) {
  try {
    if (!_LB_LOCK_TALLY) _LB_LOCK_TALLY = {};
    var r = _LB_LOCK_TALLY[op] || (_LB_LOCK_TALLY[op] = { n: 0, busy: 0, waitMax: 0 });
    var h = Math.max(0, Number(holdMs) || 0);
    r.holdMax = Math.max(Number(r.holdMax || 0), h);
    r.holdSum = Number(r.holdSum || 0) + h;
    r.over10Sum = Number(r.over10Sum || 0) + Math.max(0, h - 10000);
  } catch (e) {}
}
function _lbWlTally(op, got, waitMs) {
  try {
    if (!_LB_LOCK_TALLY) _LB_LOCK_TALLY = {};
    var r = _LB_LOCK_TALLY[op] || (_LB_LOCK_TALLY[op] = { n: 0, busy: 0, waitMax: 0 });
    r.n++;
    if (!got) r.busy++;
    else if (waitMs > r.waitMax) r.waitMax = waitMs;
  } catch (e) {}
}
function _lbWlTallyErr(op) {
  try {
    if (!_LB_LOCK_TALLY) _LB_LOCK_TALLY = {};
    var r = _LB_LOCK_TALLY[op] || (_LB_LOCK_TALLY[op] = { n: 0, busy: 0, waitMax: 0 });
    r.n++;
    r.err = Number(r.err || 0) + 1;
  } catch (e) {}
}
function _lbWlBusy() { return { success: false, code: 'BUSY', message: LB_LC.BUSY_MESSAGE }; }
//   溜めを書く（ロックを持たずに・1回だけ）。書いたら空にする（同じ実行で二度書かない）。例外は握りつぶす
function _lbWlFlush() {
  try { if (typeof _lbLightStatFlush === 'function') _lbLightStatFlush(); } catch (eL) {}   // 設計92：ライトの数も同じ出口で（ロックの外・例外は握りつぶす）
  var t = _LB_LOCK_TALLY;
  _LB_LOCK_TALLY = null;
  if (!t) return false;
  try { return _lbLcMerge(LB_LC.WRITE_PROP, t); } catch (e) { return false; }
}

//   日次点検（設計47）：昨日の数。nowMs・getProp を渡す（純粋）。戻り値 [{key,severity,count,detail}]
function lbLockCountDailyCheck(nowMs, getProp) {
  var out = [];
  var yday = _lbLcDay(nowMs - 86400000), today = _lbLcDay(nowMs);
  function read(prop) {
    var raw = getProp(prop);
    if (!raw) return {};
    try { var o = JSON.parse(raw); return (o && typeof o === 'object') ? o : null; } catch (e) { return null; }
  }
  var badRaw = String(getProp(LB_LC.BAD_PROP) || '');
  if (badRaw) {
    var bp = badRaw.split('|');
    out.push({ key: 'lock_count_bad', severity: 'high', count: 1, detail: 'ロックの記録が壊れていた／大きすぎた: ' + bp[0] + ' ' + (bp[1] || '') + '（中身は写していません）' });
  }
  var w = read(LB_LC.WRITE_PROP);
  if (w === null) out.push({ key: 'write_lock_count_unreadable', severity: 'high', count: 1, detail: '書き込みのロックの記録が読めません' });
  else if (w[yday]) {
    var busy = 0, parts = [], holdLong = [];
    for (var op in w[yday]) if (Object.prototype.hasOwnProperty.call(w[yday], op)) {
      var r = w[yday][op];
      busy += Number(r.busy || 0);
      if (Number(r.busy || 0) > 0) parts.push(op + ' ' + Number(r.busy || 0) + '/' + Number(r.n || 0));
      if (Number(r.holdMax || 0) > 10000) holdLong.push(op + ' 最長' + Math.round(Number(r.holdMax) / 1000) + '秒');   // 設計112 I-EL3
    }
    if (holdLong.length) out.push({ key: 'write_lock_hold_long', severity: 'warn', count: holdLong.length,
      detail: '書き込みが ScriptLock を10秒より長く持った（押し出し・ほかの書き込みが待つ窓・下限）: 昨日 ' + holdLong.join('・') });
    if (busy > 0) out.push({ key: 'write_lock_busy', severity: 'warn', count: busy,
      detail: '対象10操作のロック競合（全書き込みのロックではない・下限）: 昨日 ' + parts.join('・') + '（BUSY/ロックを取りに行った回）' });
  }
  var pc = read(LB_LC.PUSH_PROP);
  if (pc === null) out.push({ key: 'push_count_unreadable', severity: 'high', count: 1, detail: '押し出しのロックの記録が読めません' });
  else {
    var keys = Object.keys(pc).filter(function (k) { return /^\d{4}-\d{2}-\d{2}$/.test(k); }).sort();
    if (!keys.length) out.push({ key: 'push_count_none', severity: 'info', count: 1, detail: '押し出しのロックの記録がまだありません（反映の前か、反映した日）' });
    else if (!pc[yday]) {
      if (keys[0] < yday) out.push({ key: 'push_count_missing', severity: 'high', count: 1, detail: '昨日の押し出しの記録がありません（押し出しが走った証拠が無い）' });
    } else {
      var over = 0, thrown = 0, longest = 0, nested = 0, ps = [];
      var skipN = 0, skipParts = [], lightRunMax = 0;   // 設計112
      for (var kd in pc[yday]) if (Object.prototype.hasOwnProperty.call(pc[yday], kd)) {
        var x = pc[yday][kd];
        if (kd === 'lightRun') { lightRunMax = Math.max(lightRunMax, Number(x.runMax || 0)); continue; }   // 押し出しの保持ではない（light の全体の長さ）
        if (kd === 'slotsOut') continue;   // 設計112b：空き枠の写しの結果（保持ではない）＝下で別に読む
        if ((kd === 'all' || kd === 'home' || kd === 'fullSync') && (Number(x.skip || 0) > 0 || Number(x.retry || 0) > 0)) {
          skipN += Number(x.skip || 0);
          skipParts.push(kd + ' 見送り' + Number(x.skip || 0) + '回（取り直し' + Number(x.retry || 0) + '回・うち取れた' + Number(x.retryGot || 0) + '回）');
        }
        over += Number(x.over10Sum || 0); thrown += Number(x.thrown || 0);
        longest = Math.max(longest, Number(x.holdMax || 0));
        if (/^nested_/.test(kd)) nested += Number(x.n || 0);
        ps.push(kd + ' ' + Number(x.n || 0) + '回・最長' + Math.round(Number(x.holdMax || 0) / 1000) + '秒');
      }
      if (over > 0) out.push({ key: 'push_lock_over10', severity: 'warn', count: Math.round(over / 1000),
        detail: '押し出しが ScriptLock を10秒より長く握った（書き込みが落ちうる窓・下限）: 昨日 合計' + Math.round(over / 1000) + '秒／' + ps.join('・') });
      if (thrown > 0) out.push({ key: 'push_thrown', severity: 'warn', count: thrown, detail: '押し出しの本体が例外で終わった回: 昨日 ' + thrown + '回' });
      if (longest > 300000) out.push({ key: 'push_hold_long', severity: 'warn', count: 1, detail: '押し出しの最長 ' + Math.round(longest / 1000) + '秒（6分の制限に近い）' });
      if (skipN > 0) out.push({ key: 'push_lock_skip', severity: 'warn', count: skipN,
        detail: '写しの押し出しがロックを取れず見送った（設計112・15分ごとの写しが2回続くとトレーナー画面が止まる）: 昨日 ' + skipParts.join('・') });
      if (lightRunMax > 300000) out.push({ key: 'light_run_long', severity: 'warn', count: 1,
        detail: '15分ごとの写し（pushToEdgeLight）の全体の最長 ' + Math.round(lightRunMax / 1000) + '秒（6分の制限に近い・取り直しの待ちを含む）' });
      //   ★設計112b I-ES1：空き枠の写し（10分ごと）が送れなかった回の内訳。見送り（slots.skip）は push_lock_skip に入っていない
      var so = pc[yday].slotsOut || {}, sk = pc[yday].slots || {};
      var sN = function (o, f) { var v = Number(o[f] || 0); return isFinite(v) ? v : 0; };
      var sFail = sN(sk, 'skip') + sN(so, 'sUnknown') + sN(so, 'sRecFail') + sN(so, 'sErr') + sN(so, 'unfinished');
      if (sFail > 0) out.push({ key: 'slots_push_fail', severity: sFail >= 3 ? 'warn' : 'info', count: sFail,
        detail: '空き枠の写し（pushToEdgeSlots）が送れなかった回: 昨日 ロック見送り' + sN(sk, 'skip') + '・いつの枠か分からない' + sN(so, 'sUnknown')
          + '（作り直しの例外' + sN(so, 'buildFail') + '）・失敗' + sN(so, 'sErr') + '・記録できない' + sN(so, 'sRecFail') + '・終わらなかった10分の回' + sN(so, 'unfinished')
          + '／送れた' + sN(so, 'sent') + '・10分の回' + sN(so, 'tick') + '・作り直しの最長' + Math.round(sN(so, 'buildMax') / 1000) + '秒・全体の最長' + Math.round(sN(so, 'runMax') / 1000) + '秒' });
      var olderSlots = keys.some(function (k) { return k < yday && pc[k] && pc[k].slotsOut; });
      var ticks = sN(so, 'tick') + sN(so, 'unfinished');
      if (olderSlots && ticks < 120) out.push({ key: 'slots_tick_low', severity: 'warn', count: ticks,
        detail: '空き枠の写しの10分ごとの回が昨日 ' + ticks + '回（ふだん144回）。トリガーが走っていない時間がある疑い' });
      if (nested > 0) out.push({ key: 'push_nested_unexpected', severity: 'warn', count: nested, detail: '作業依頼の外で、ロックを持ったまま押し出しを呼んだ回（nested_）: ' + nested + '回' });
    }
  }
  //   ★設計112b I-ES2：空き枠の写しをいま送れているか（鍵の名前は PushToEdge.js LB_SLOTS_PUSHED_AT_PROP と同じ・元栓が開いているときだけ）
  var spa = Number(getProp('LB_SLOTS_PUSHED_AT') || 0);
  if (String(getProp('EDGE_PUSH_ON') || '') === '1' && isFinite(spa) && spa > 0 && nowMs - spa > 25 * 60000) out.push({ key: 'slots_push_stale', severity: 'high', count: Math.floor((nowMs - spa) / 60000),
    detail: '空き枠の写しが ' + Math.floor((nowMs - spa) / 60000) + '分 送れていません（20分を超えるとお客様の予約画面が GAS へ落ちて遅い）。GAS エディタで pushToEdgeSlots を1回' });
  //   ★設計112 I-EL2：役割の写し（trainers・customers）をいま送れているか。鍵の名前は PushToEdge.js LB_EDGE_ROLES.AT_PROP と同じ
  //     記録が無いのは、昨日 light（all）がロックを取って走ったのに一度も送れていないときだけ warn（反映前・押し出しを使っていない日は鳴らさない）
  var ra = Number(getProp('LB_EDGE_ROLES_AT') || 0);
  var allRanYday = !!(pc && pc[yday] && pc[yday].all && Number(pc[yday].all.n || 0) > 0);
  if (!(isFinite(ra) && ra > 0)) { if (allRanYday) out.push({ key: 'push_roles_never', severity: 'warn', count: 1, detail: '役割の写しを送れた時刻の記録がありません（昨日 light は走ったのに、トレーナー・担当の写しを一度も送れていない）' }); }
  else if (nowMs - ra > 30 * 60000) out.push({ key: 'push_roles_stale', severity: 'high', count: Math.floor((nowMs - ra) / 60000),
    detail: '役割の写し（トレーナー・担当）が ' + Math.floor((nowMs - ra) / 60000) + '分 送れていません（30分を超えるとトレーナーのカルテが「権限がありません」）。GAS エディタで pushToEdgeFullSync を1回' });
  return out;
}

//   作業依頼 remaining {writePerf:true} に載せる（数だけ）
function lbLockCountText() {
  var p = PropertiesService.getScriptProperties();
  var lines = ['ロックの競合（設計47・下限＝同時に終わった回は落ちうる）'];
  function show(label, prop) {
    var raw = null;
    try { raw = p.getProperty(prop); } catch (e) { lines.push(label + '：読めません'); return; }
    if (!raw) { lines.push(label + '：まだ記録がありません'); return; }
    var o = null;
    try { o = JSON.parse(raw); } catch (e2) { lines.push(label + '：壊れています'); return; }
    var days = Object.keys(o || {}).sort();
    for (var i = 0; i < days.length; i++) {
      var d = o[days[i]], parts = [];
      for (var k in d) if (Object.prototype.hasOwnProperty.call(d, k)) {
        var r = d[k], fs = [];
        for (var f in r) if (Object.prototype.hasOwnProperty.call(r, f)) fs.push(f + '=' + Number(r[f]));
        parts.push(k + '{' + fs.join(',') + '}');
      }
      lines.push(label + ' ' + days[i] + '：' + parts.join(' '));
    }
  }
  show('対象10操作のロック競合', LB_LC.WRITE_PROP);
  show('押し出しが握った時間(ms)', LB_LC.PUSH_PROP);
  var bad = '';
  try { bad = p.getProperty(LB_LC.BAD_PROP) || ''; } catch (e3) {}
  if (bad) lines.push('★記録の異常: ' + bad.split('|').slice(0, 2).join(' '));
  return lines.join('\n');
}

//   作業依頼 remaining {writePerf:true} の結果（設計43 A）。操作ごとの件数・成功数・段の中央値/90%/最大と、直近10件。
//   ★数と固定の文字だけ（記録にそれ以外が無い）。読めなければ「0件」と言わない
function writePerfText() {
  var raw = null;
  try { raw = PropertiesService.getScriptProperties().getProperty(LB_WP.PROP); } catch (e) { return '書き込みの計測：読めません（' + String((e && e.name) || 'Error') + '）'; }
  var bad = '';
  try { bad = PropertiesService.getScriptProperties().getProperty(LB_WP.BAD_PROP) || ''; } catch (e2) {}
  var head = '書き込みの計測（設計43・版 ' + String(LB_HEALTH_BUILD).slice(0, 11) + '・直近' + LB_WP.MAX + '件までの標本＝同時に終わった回が落ちることがある）'
    + (bad ? '\n★記録が壊れていて作り直した: ' + bad : '')
    + '\n' + _lbNotifyDeferSummaryText()   // 設計45b：後ろへ回した LINE 通知の待ち・回数・通信の時間（数だけ）
    + ((typeof lbLockCountText === 'function') ? '\n' + lbLockCountText() : '');   // 設計47：ロックの競合（数だけ）
  if (!raw) return head + '\nまだ記録がありません（反映後、予約・取消・変更が1回あると入ります）';
  var o = null;
  try { o = JSON.parse(raw); } catch (eP) { return head + '\n記録が読めません（壊れています）'; }
  var items = (o && Object.prototype.toString.call(o.items) === '[object Array]') ? o.items : null;
  if (!items) return head + '\n記録の形が違います';
  //   ★段の名前は記録の中の stages を信用せず、いつもコードの LB_WP.STAGES を使う。形の外れた行は出さずに数だけ言う（関門②）
  var names = LB_WP.STAGES.concat(['total']);
  var all = items, bad = 0;
  //   行ごとの段の並び（古い行は段11個・設計45）
  function namesOf(row) { return (_lbWpStagesOf(row) || LB_WP.STAGES).concat(['total']); }
  items = [];
  for (var vi = 0; vi < all.length; vi++) { if (_lbWpValidRow(all[vi])) items.push(all[vi]); else bad++; }
  if (bad) head += '\n★形の外れた行 ' + bad + ' 件は出していません（次の書き込みで作り直されます）';
  function q(arr, f) { if (!arr.length) return '-'; var a = arr.slice().sort(function (x, y) { return x - y; }); return a[Math.min(a.length - 1, Math.floor(f * (a.length - 1) + 0.5))]; }
  var byOp = {};
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var op = String(it[1]);
    if (!byOp[op]) byOp[op] = { n: 0, ok: 0, codes: {}, ms: {} };
    var b = byOp[op];
    b.n++; if (it[2] === 1) b.ok++;
    b.codes[String(it[3])] = (b.codes[String(it[3])] || 0) + 1;
    var nm = namesOf(it);
    for (var k = 0; k < nm.length; k++) { var v = Number(it[6 + k]); if (isFinite(v)) (b.ms[nm[k]] = b.ms[nm[k]] || []).push(v); }
  }
  var lines = [head, '件数 ' + items.length];
  for (var op2 in byOp) if (byOp.hasOwnProperty(op2)) {
    var bb = byOp[op2], cs = [];
    for (var c in bb.codes) if (bb.codes.hasOwnProperty(c)) cs.push(c + '=' + bb.codes[c]);
    lines.push('■ ' + op2 + '：' + bb.n + '件（成功 ' + bb.ok + '）コード ' + cs.join(' '));
    for (var m = 0; m < names.length; m++) {
      var arr = bb.ms[names[m]] || [];
      if (!arr.length || (names[m] !== 'total' && q(arr, 1) === 0)) continue;   // 一度も時間を使わなかった段は省く
      lines.push('   ' + names[m] + '：中央 ' + q(arr, 0.5) + 'ms／90% ' + q(arr, 0.9) + 'ms／最大 ' + q(arr, 1) + 'ms');
    }
  }
  lines.push('直近10件（時刻・操作・成否・コード・版・最後の印・' + names.join('/') + '）');
  for (var j = 0; j < Math.min(10, items.length); j++) {
    var r = items[j];
    var t = '';
    try { t = Utilities.formatDate(new Date(Number(r[0])), 'Asia/Tokyo', 'MM/dd HH:mm:ss'); } catch (eT) { t = String(r[0]); }
    lines.push('  ' + t + ' ' + r.slice(1, 6).join(' ') + ' | ' + r.slice(6).join('/') + (r.length !== 6 + LB_WP.STAGES.length + 1 ? '（旧い並び）' : ''));
  }
  return lines.join('\n');
}

function _lbDispatch(params, action, lineUserId, auth) {
  //   設計108：友だちの関門。会員本人の登録・新しい予約だけ（LB_FRIEND_OPS）。止めるときだけ答えがある（ロックの前・書く前）
  var _fg = (typeof _lbFriendGate === 'function') ? _lbFriendGate(action, lineUserId) : null;
  if (_fg) return _fg;
  switch (action) {
    // ★まとめ取得。起動時の複数回を1回にする（LbBatch.js）。
    //   中身は下の個別の case と同じ関数を呼ぶ。答えの形も変えていない。
    case 'line_boot':               return lbBoot(lineUserId);
    case 'line_customerCard':       return lbCustomerCard(lineUserId, params.customerId);
    case 'line_getMemberStatus':    return getMemberStatus(lineUserId);
    case 'line_verifyMembership':   return verifyMembership(lineUserId, params.code);
    case 'line_selfRegister':       return selfRegister(lineUserId, { name: params.name, phone: params.phone, email: params.email, birthday: params.birthday, goal: params.goal, lang: params.lang });
    case 'line_setLang':            return setMemberLang(lineUserId, params.lang);
    case 'line_getTrainers':        return getTrainers(lineUserId);
    case 'line_getAllTrainers':     return requireTrainer(lineUserId) ? getAllTrainers(lineUserId) : { success: false, code: 'FORBIDDEN' };   // 未登録客枠の担当選択用（全トレーナー・越権はmakeAdminBookingが遮断）
    case 'line_getTrainerSlots':    return getTrainerSlots({ trainerId: params.trainerId, excludeStartISO: params.excludeStartISO, forCustomerId: params.forCustomerId }, lineUserId);   // ★検証済みの lineUserId（設計18）
    case 'line_makeReservationLine':return makeReservationLine(lineUserId, { trainerId: params.trainerId, startISO: params.startISO, attendeeCount: params.attendeeCount, packKind: params.packKind, opId: _lbScreenOpId(params.opId) });   // packKind＝消化先の明示（併存会員用・省略時は実体から自動）
    case 'line_makeRecurringReservation':return makeRecurringReservationLine(lineUserId, { trainerId: params.trainerId, startISO: params.startISO, repeatCount: params.repeatCount });
    case 'line_makeBatchReservation':   return makeBatchReservationLine(lineUserId, { items: _lbParseItems(params.items), opId: _lbScreenOpId(params.opId) });   // まとめて予約（会員本人・items=JSON配列[{trainerId,startISO}]）
    case 'line_makeBatchReservationProxy': {
      var _bptr = requireTrainer(lineUserId);
      return _bptr ? makeBatchReservationLineProxy(_bptr, { customerId: params.customerId, items: _lbParseItems(params.items), opId: _lbScreenOpId(params.opId) }) : { success: false, code: 'FORBIDDEN' };
    }
    case 'line_makeTransferReservation':return makeTransferReservationLine(lineUserId, { trainerId: params.trainerId, startISO: params.startISO, opId: _lbScreenOpId(params.opId) });
    case 'line_getBookingOptions':  return getBookingOptions(lineUserId, params.startISO, params.customerId);   // 予約対象日時ベースの選択肢（ペア残・通常経路）
    case 'line_getMyReservations':  return getMyReservations(lineUserId);
    //   理由・ひとこと・同意した結果（設計36）。理由とひとことは「おまけ」＝壊れていても取消は成立する。cxlExpect だけは壊れていれば止める
    case 'line_cancelReservation':  return cancelReservationLine(lineUserId, params.reservationId, { cxl: { reason: params.cxlReason, note: params.cxlNote, expect: params.cxlExpect }, opId: _lbScreenOpId(params.opId) });
    case 'line_listSameDayCancels': return listSameDayCancels(lineUserId);                             // オーナーのみ（設計24）
    case 'line_undoSameDayCancel':  return undoSameDayCancel(lineUserId, params.reservationId, { opId: _lbScreenOpId(params.opId) });        // オーナーのみ（設計24）
    case 'line_changeReservation':  return changeReservationLine(lineUserId, params.reservationId, params.newStartISO, { opId: _lbScreenOpId(params.opId) });
    case 'line_ownerFreeCancel':    return cancelReservationLine(lineUserId, params.reservationId, { ownerFree: true, opId: _lbScreenOpId(params.opId) });                    // オーナーのみ・当日でも無料（設計26）
    case 'line_ownerFreeChange':    return changeReservationLine(lineUserId, params.reservationId, params.newStartISO, { ownerFree: true, opId: _lbScreenOpId(params.opId) }); // オーナーのみ・当日でも無料（設計26）
    case 'line_reassignTrainer':    return reassignReservationTrainer(lineUserId, params.reservationId, params.newTrainerId, params.expectTrainerId, { opId: _lbScreenOpId(params.opId), holdEventId: params.holdEventId });   // 設計82：担当だけを替える（オーナー・今の担当・LB_REASSIGN）／改訂2：未登録客の枠は holdEventId（B1 の予定 ID）
    case 'line_getTrainerReservations': return getTrainerReservations(lineUserId);
    case 'line_getPaceBoard':       return getPaceBoard(lineUserId);
    case 'line_getHealthBoard':     return getHealthBoard(lineUserId);
    case 'line_refreshContract':    return refreshContractForApp(lineUserId);
    case 'line_getCustomerHome':    return getCustomerHomeForTrainer(lineUserId, params.customerId);
    case 'line_getUnlinked':        return getUnlinkedReservations(lineUserId);
    case 'line_linkUnlinked':       return linkUnlinkedReservation(lineUserId, params.resId, params.customerId, params.attendeeCount);   // ペアは来店人数必須
    case 'line_addTicketRefill':    return addTicketRefill(lineUserId, params.customerId, params.tickets, params.unitPrice, params.expireISO, params.pair, params.normalUnitPrice, params.rental);
    case 'line_makeReservationLineProxy': {
      var _ptr = requireTrainer(lineUserId);
      return _ptr ? makeReservationLineProxy(_ptr, { customerId: params.customerId, trainerId: params.trainerId, startISO: params.startISO, attendeeCount: params.attendeeCount, packKind: params.packKind, opId: _lbScreenOpId(params.opId) }) : { success: false, code: 'FORBIDDEN' };   // ペア代行時の来店人数（未指定=1名）
    }
    case 'line_makeAdminBooking': {
      var _pab = requireTrainer(lineUserId);
      return _pab ? makeAdminBooking(_pab, { trainerId: params.trainerId, startISO: params.startISO, customerName: params.customerName, kind: params.kind, opId: _lbScreenOpId(params.opId) }) : { success: false, code: 'FORBIDDEN' };   // 未登録客の予約枠（本予約書式・登録後に同期で計上）
    }
    case 'line_makeBlock': {
      var _pbk = requireTrainer(lineUserId);
      return _pbk ? makeBlock(_pbk, { trainerId: params.trainerId, startISO: params.startISO, label: params.label, opId: _lbScreenOpId(params.opId) }) : { success: false, code: 'FORBIDDEN' };   // ブロック枠（施設/担当を塞ぐ）
    }
    case 'line_listAdminSlots':     return listAdminSlots(lineUserId);          // 自分が作った枠/ブロックの一覧
    case 'line_deleteAdminSlot':    return deleteAdminSlot(lineUserId, params.eventId, { opId: _lbScreenOpId(params.opId) });   // 同上の削除（本予約は対象外）
    case 'line_deleteRecurringPattern': return deleteRecurringPattern(lineUserId, params.patternId);   // 固定枠の設定/登録/削除はトレーナー限定（顧客本人アクションは非公開）
    case 'line_addRecurringPatternByTrainer':  return addRecurringPatternByTrainer(lineUserId, params.customerId, { weekday: params.weekday, time: params.time, trainerId: params.trainerId });
    case 'line_listRecurringPatternsByTrainer':return listRecurringPatternsByTrainer(lineUserId, params.customerId);
    // ── meal-ai：InBody入力（トレーナー限定）── MealAi.js が未配置でも予約側を巻き込まない
    case 'line_maInBodyCard': {
      var _pic = requireTrainer(lineUserId);
      if (!_pic) return { success: false, code: 'FORBIDDEN' };
      // ★体の記録はトレーナー全員が読める（2026-11-03 オーナー決定・設計28）。名簿に無い顧客は返さない
      if (!_lbTrainerMaySeeShared(_pic, params.customerId)) return { success: false, code: 'FORBIDDEN' };
      try { return maInBodyCard_(_pic, params.customerId); }
      catch (e1) { Logger.log('meal-ai 隔離(card): ' + e1.message); return { success: false, code: 'UNAVAILABLE' }; }
    }
    case 'line_maSaveInBody': {
      var _pis = requireTrainer(lineUserId);
      if (!_pis) return { success: false, code: 'FORBIDDEN' };
      // ★体の記録はトレーナー全員が書ける（2026-11-03 オーナー決定・設計28）。名簿に無い顧客には書かない
      if (!_lbTrainerMaySeeShared(_pis, params.customerId)) return { success: false, code: 'FORBIDDEN' };
      try {
        return maSaveInBody_(_pis, params.customerId, {
          date: params.date, w: params.w, pbf: params.pbf,
          lean: params.lean, tbw: params.tbw, vis: params.vis
        });
      } catch (e2) { Logger.log('meal-ai 隔離(save): ' + e2.message); return { success: false, code: 'UNAVAILABLE', message: e2.message }; }
    }
    // ── 設計90：体験の紹介（招待 URL）と体験の記録（LineBooking.js の TRIAL_BEGIN〜TRIAL_END）。招待を開く・確定は LINE でログインした人なら誰でも（Q8）
    case 'line_trialHome':          return trialHome(requireTrainer(lineUserId));
    case 'line_trialInviteCreate':  return trialInviteCreate(requireTrainer(lineUserId), { trainerId: params.trainerId, startISO: params.startISO, opId: _lbScreenOpId(params.opId) });
    case 'line_trialInviteList':    return trialInviteList(requireTrainer(lineUserId));
    case 'line_trialInviteRevoke':  return trialInviteRevoke(requireTrainer(lineUserId), params.ticketId);
    case 'line_trialInviteOpen':    return trialInviteOpen(lineUserId, params.inv);
    case 'line_trialInviteConfirm': return trialInviteConfirm(lineUserId, { inv: params.inv, lastName: params.lastName, firstName: params.firstName, phone: params.phone });
    case 'line_trialInviteWeb':     return trialInviteWeb(lineUserId, params.inv);
    case 'line_trialResultList':    return trialResultList(requireTrainer(lineUserId));
    case 'line_trialResultSave':    return trialResultSave(requireTrainer(lineUserId), { trialId: params.trialId, attended: params.attended, outcome: params.outcome, reason: params.reason, reasons: params.reasons, reasonNote: params.reasonNote, recheckDays: params.recheckDays, rev: params.rev });
    case 'line_trialResultUndo':    return trialResultUndo(requireTrainer(lineUserId), { trialId: params.trialId, rev: params.rev });
    case 'line_resvOp':             return lbResvOpState(_lbScreenOpRef(params.opId), params.settle === '1');   // 設計105 §4-5：押した op の結果の照会（状態だけ・UUID v4 だけ）
    case 'line_whoami':             return { success: true, lineUserId: lineUserId, name: auth.name || '' };
    default: return { success: false, code: 'UNKNOWN_ACTION' };
  }
}

// 設計105 §4-5：画面が押すたびに作る op_id は UUID v4 だけを受ける（推し量れない値＝他人の op_id を先に使って OP_REUSED にする妨害を防ぐ・関門② 01a2837c）。
//   形の外は undefined（GAS が 'G'+UUID を作る＝送り直しの照会は無い古い画面と同じ扱い）
function _lbScreenOpId(v) {
  var s = v == null ? '' : String(v);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s) ? s : undefined;
}
//   照会だけ：まとめて予約の2つ目以降の op（画面の UUID＋'#'+n、1件ずつに戻した回は＋'s'+k・改訂3 M-2）も引ける。書く関数へは渡さない
function _lbScreenOpRef(v) {
  var s = v == null ? '' : String(v);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(#[0-9]{1,2}(s[0-9]{1,2})?)?$/.test(s) ? s : undefined;
}

// 管理トークン照合（オーナー限定の最上位操作用・decisions/0033-5）
function _lbRequireAdmin(token) {
  var expected = _lbProp('LINE_ADMIN_TOKEN');
  if (!expected) return false;          // 未設定なら管理系は全拒否（fail-closed）
  if (!token) return false;
  return String(token) === String(expected);
}

// ============================================================
// customer_line_map ヘルパー
// ============================================================
function getCustomerByLine(lineUserId) {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return null;
  var last = sh.getLastRow();
  if (last < 2) return null;
  var values = sh.getRange(2, 1, last - 1, MAP_COL.NOTE).getValues();
  var fallback = null;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][MAP_COL.LINE_USER_ID - 1]) === String(lineUserId)) {
      if (String(values[i][MAP_COL.AUTH_STATE - 1]) === 'verified') return { row: i + 2, data: values[i] };   // verified優先（6-A：pending/verified二重行でも認証済を返す）
      if (!fallback) fallback = { row: i + 2, data: values[i] };
    }
  }
  return fallback;
}

// 名前→会員（verified）を逆引き（既存予約同期の自動紐付け用）。_lbNormNameで様・空白を吸収して照合。
function _lbFindMemberByName(name) {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return null;
  var last = sh.getLastRow();
  if (last < 2) return null;
  var target = _lbNormName(name);
  if (!target) return null;
  var vals = sh.getRange(2, 1, last - 1, MAP_COL.NOTE).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    if (_lbNormName(vals[i][MAP_COL.NAME - 1]) === target) {
      return { lineUserId: String(vals[i][MAP_COL.LINE_USER_ID - 1]), customerId: String(vals[i][MAP_COL.CUSTOMER_ID - 1]), name: String(vals[i][MAP_COL.NAME - 1]) };
    }
  }
  return null;
}

// 氏名一致する verified 会員を「全件」返す（同名衝突の検出用・Codex#9）。同期は1件のときだけ自動紐付け。
function _lbFindMembersByName(name) {
  var out = [];
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET); if (!sh) return out;
  var last = sh.getLastRow(); if (last < 2) return out;
  var target = _lbNormName(name); if (!target) return out;
  var vals = sh.getRange(2, 1, last - 1, MAP_COL.NOTE).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    if (_lbNormName(vals[i][MAP_COL.NAME - 1]) === target) {
      out.push({ lineUserId: String(vals[i][MAP_COL.LINE_USER_ID - 1]), customerId: String(vals[i][MAP_COL.CUSTOMER_ID - 1]), name: String(vals[i][MAP_COL.NAME - 1]) });
    }
  }
  return out;
}

// verified 済みで、この lineUserId が既に使われているか（多重紐付けの逆方向チェック用）
function _lbFindVerifiedByLine(lineUserId) {
  var rec = getCustomerByLine(lineUserId);
  if (rec && String(rec.data[MAP_COL.AUTH_STATE - 1]) === 'verified') return rec;
  return null;
}

// ============================================================
// 会員登録 — 認証番号発行（管理・ADMIN_TOKEN必須）
//   顧客マスタ行（customer_id）に対しワンタイム番号を発行し hash+期限を保存。
//   番号平文はレスポンスで管理者に返す（対面/書面で顧客へ配布・DESIGN §5.1）。
// ============================================================
function issueVerifyCode(body) {
  var customerId = String(body.customerId || '').trim();
  if (!customerId) return { success:false, code:'BAD_REQUEST', message:'customerId必須' };

  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return { success:false, code:'NO_SHEET', message:'customer_line_map未作成' };

  // customer_id で対象行を探す（なければ新規行）
  var last = sh.getLastRow();
  var row = null;
  if (last >= 2) {
    var values = sh.getRange(2, 1, last - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < values.length; i++) {
      if (String(values[i][MAP_COL.CUSTOMER_ID - 1]) === customerId) { row = i + 2; break; }
    }
  }
  var code = _lbRandomCode(LINE_BOOKING.CODE_DIGITS);
  var hash = _lbHashCode(code);
  var expire = new Date(new Date().getTime() + LINE_BOOKING.CODE_TTL_MIN * 60000);

  if (row) {
    sh.getRange(row, MAP_COL.CODE_HASH).setValue(hash);
    sh.getRange(row, MAP_COL.CODE_EXPIRE).setValue(expire);
    sh.getRange(row, MAP_COL.TRY_COUNT).setValue(0);
    if (String(sh.getRange(row, MAP_COL.AUTH_STATE).getValue()) !== 'verified') {
      sh.getRange(row, MAP_COL.AUTH_STATE).setValue('pending');
    }
  } else {
    var newRow = sh.getLastRow() + 1;
    sh.getRange(newRow, MAP_COL.CUSTOMER_ID).setValue(sanitizeCell(customerId));
    if (body.name)  sh.getRange(newRow, MAP_COL.NAME).setValue(sanitizeCell(body.name));
    if (body.phone) sh.getRange(newRow, MAP_COL.PHONE).setValue(sanitizeCell(String(body.phone)));
    sh.getRange(newRow, MAP_COL.AUTH_STATE).setValue('pending');
    sh.getRange(newRow, MAP_COL.CODE_HASH).setValue(hash);
    sh.getRange(newRow, MAP_COL.CODE_EXPIRE).setValue(expire);
    sh.getRange(newRow, MAP_COL.TRY_COUNT).setValue(0);
  }
  // 番号は管理者にだけ返す（顧客へは対面/書面で渡す）
  return { success:true, customerId: customerId, code: code, expiresAt: expire.toISOString() };
}

// ============================================================
// 会員登録 — 認証番号照合（顧客LIFF・ID Token検証済 lineUserId）
//   ・lineUserId単位のレート制限（総当たり対策・decisions/0032 不変条件④）
//   ・hash照合＋期限内
//   ・多重紐付け双方向禁止
// ============================================================
function verifyMembership(lineUserId, code) {
  code = String(code || '').trim();
  if (!/^[0-9]{4,8}$/.test(code)) return { success:false, code:'BAD_REQUEST', message:'認証番号の形式が正しくありません。' };

  // レート制限（lineUserId単位・窓内 CODE_MAX_TRIES 回）
  var cache = CacheService.getScriptCache();
  var rlKey = 'lc_try_' + lineUserId;
  var tries = parseInt(cache.get(rlKey) || '0', 10);
  if (tries >= LINE_BOOKING.CODE_MAX_TRIES) {
    return { success:false, code:'RATE_LIMITED', message:'認証の試行が続いています。しばらくしてからお試しください。' };
  }
  cache.put(rlKey, String(tries + 1), LINE_BOOKING.TRY_WINDOW_SEC);

  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return { success:false, code:'NO_SHEET' };

  // 逆方向の多重紐付け：この lineUserId が既に別customerで verified なら拒否
  var already = _lbFindVerifiedByLine(lineUserId);
  if (already) return { success:false, code:'ALREADY_LINKED', message:'このLINEアカウントは既に会員登録済みです。' };

  var last = sh.getLastRow();
  if (last < 2) return { success:false, code:'NOT_FOUND', message:'認証番号が正しくないか、有効期限が切れています。' };

  var _wl = _lbTakeWriteLock('verify');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { return _lbWlBusy(); }
  var lock = _wl.lock;
  try {
    var values = sh.getRange(2, 1, last - 1, MAP_COL.NOTE).getValues();
    var hash = _lbHashCode(code);
    var now = new Date().getTime();

    for (var i = 0; i < values.length; i++) {
      var r = values[i];
      if (String(r[MAP_COL.CODE_HASH - 1]) !== hash) continue;

      var rowIndex = i + 2;
      // 試行回数を監査列にも加算
      sh.getRange(rowIndex, MAP_COL.TRY_COUNT).setValue(Number(r[MAP_COL.TRY_COUNT - 1] || 0) + 1);

      // 期限チェック
      var exp = r[MAP_COL.CODE_EXPIRE - 1];
      var expMs = (exp instanceof Date) ? exp.getTime() : new Date(exp).getTime();
      if (!expMs || expMs < now) return { success:false, code:'CODE_EXPIRED', message:'認証番号の有効期限が切れています。担当トレーナーへご連絡ください。' };

      // 正方向の多重紐付け：この行が既に別 lineUserId で verified なら拒否
      if (String(r[MAP_COL.AUTH_STATE - 1]) === 'verified' &&
          String(r[MAP_COL.LINE_USER_ID - 1]) && String(r[MAP_COL.LINE_USER_ID - 1]) !== String(lineUserId)) {
        return { success:false, code:'ALREADY_LINKED', message:'この認証番号は既に使用されています。' };
      }

      // 紐付け確定
      sh.getRange(rowIndex, MAP_COL.LINE_USER_ID).setValue(lineUserId);
      sh.getRange(rowIndex, MAP_COL.AUTH_STATE).setValue('verified');
      sh.getRange(rowIndex, MAP_COL.LINKED_AT).setValue(new Date());
      // ワンタイム番号を無効化（使い捨て）
      sh.getRange(rowIndex, MAP_COL.CODE_HASH).setValue('');
      sh.getRange(rowIndex, MAP_COL.CODE_EXPIRE).setValue('');
      cache.remove(rlKey);

      return { success:true, verified:true, customerId: String(r[MAP_COL.CUSTOMER_ID - 1]) };
    }
    return { success:false, code:'NOT_FOUND', message:'認証番号が正しくないか、有効期限が切れています。' };
  } finally {
    if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */
  }
}

// ============================================================
// 会員登録（自己登録）— 公式LINEの登録URLから顧客が基本情報を入力。
//   お名前＋電話番号で契約フォーム(顧客マスタ)と照合し、一致で customer_id を自動採番。
//   customer_line_map に基本情報(PII)を保存し line_user_id を紐付け（verified）。認証番号方式は併存（フォールバック）。
// ============================================================
// 電話番号の正規化：数字のみ＋先頭0除去（契約フォームの電話が数値型で先頭0が消えても照合できるように＝電話型）
function _lbNormPhone(s) { return String(s == null ? '' : s).replace(/[^0-9]/g, '').replace(/^0+/, ''); }
// PIIは空欄補完のみ（既存の値を無条件上書きしない・段階4）
function _lbSetIfBlank(sh, row, col, value) { var cur = sh.getRange(row, col).getValue(); if (cur === '' || cur == null) sh.getRange(row, col).setValue(sanitizeCell(value)); }

// 会員登録の失敗を記録する（2026-10-23）。いままで失敗はどこにも残らず、お客様がトレーナーに連絡しない限り気づけなかった。
//   ★氏名・電話は残さない（理由のコードだけ）。予約の成否の集計（getBookingMetrics）とは別勘定
function _lbRegFail(code, message) {
  try { _lbLogOutcome('REGISTER_' + code, 'selfRegister', ''); } catch (e) {}
  return { success: false, code: code, message: message };
}
function selfRegister(lineUserId, body) {
  var name = String(body.name || '').trim();
  var phone = _lbNormPhone(body.phone);   // 数字のみ＋先頭0除去（数値型セル対策）
  var email = String(body.email || '').trim();
  var birthday = String(body.birthday || '').trim();
  var goal = String(body.goal || '').trim();
  if (!name || !phone || !email || !birthday || !goal) {
    return { success: false, code: 'BAD_REQUEST', message: 'すべての項目をご入力ください。' };
  }
  // 契約フォーム（顧客マスタ）と「お名前＋電話番号」で照合
  //   ★開始日がこれから先の契約も対象にする（2026-10-23）。新しいお客様は初回の前に LINE 登録するのが普通で、
  //     契約期間の中だけを探すと、開始日まで「契約情報が見つかりません」になっていた（終わった契約は対象外のまま）。
  //   ★電話番号も渡す：同じ名前の行があれば、電話が一致する行を優先する
  var c = _lbFindContract(name, phone, { allowFuture: true });
  if (!c) {
    // 記憶を捨てる：トレーナーが契約フォームに追加した直後に会員が再試行すれば、その場で通るようにする。
    //   （TTLを1時間に延ばしたため、これが無いと「追加したのに登録できない」時間が最大1時間続く）
    try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {}
    return _lbRegFail('NOT_FOUND', '契約情報が見つかりません。お名前をご確認のうえ、担当トレーナーへご連絡ください。');
  }
  var cPhone = _lbNormPhone(c.cols.phone >= 0 ? c.row[c.cols.phone] : '');
  if (!cPhone) return _lbRegFail('NO_CONTRACT_PHONE', 'ご登録には電話番号の照合が必要です。担当トレーナーへご連絡ください。');
  if (cPhone !== phone) return _lbRegFail('PHONE_MISMATCH', '電話番号が契約情報と一致しません。ご確認のうえ担当トレーナーへご連絡ください。');

  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return { success: false, code: 'NO_SHEET', message: 'customer_line_map未作成' };
  var _wl = _lbTakeWriteLock('selfReg');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { return _lbWlBusy(); }
  var lock = _wl.lock;
  try {
    // map を正規化して昇格判定（新規発行/既存ID再利用/更新/再バインド認証必須/曖昧）を純粋関数で決める（段階4）
    var last = sh.getLastRow();
    var entries = [];
    if (last >= 2) {
      var vals = sh.getRange(2, 1, last - 1, MAP_COL.GOAL).getValues();
      for (var i = 0; i < vals.length; i++) {
        entries.push({ rowIndex: i + 2,
          lineUserId: String(vals[i][MAP_COL.LINE_USER_ID - 1] || ''),
          customerId: String(vals[i][MAP_COL.CUSTOMER_ID - 1] || ''),
          name: _lbNormName(vals[i][MAP_COL.NAME - 1]),
          phone: _lbNormPhone(vals[i][MAP_COL.PHONE - 1]),
          authState: String(vals[i][MAP_COL.AUTH_STATE - 1] || '') });
      }
    }
    var decision = _lbResolveRegistration(entries, lineUserId, _lbNormName(name), phone);   // phoneは上で正規化済み
    if (decision.action === 'idempotent') return { success: true, verified: true, customerId: decision.customerId };
    if (decision.action === 'ambiguous') return _lbRegFail('AMBIGUOUS_MEMBER', 'ご登録情報の確認が必要です。担当トレーナーへご連絡ください。');
    if (decision.action === 'rebind_required') return _lbRegFail('VERIFY_REQUIRED', '機種変更などの再登録には認証番号が必要です。担当トレーナーへご連絡ください。');

    var kind = (c.cols.type >= 0) ? String(c.row[c.cols.type] || '') : '';   // 契約の種別をmapにも記録（自己予約のタイトル種別の土台）
    var trName = (c.cols.trainer >= 0) ? String(c.row[c.cols.trainer] || '') : '';
    var trId = _lbTrainerIdByName(trName);
    var customerId = decision.customerId || ('C' + Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyyMMddHHmmss'));
    var row = (decision.rowIndex && decision.rowIndex > 0) ? decision.rowIndex : (sh.getLastRow() + 1);
    // バインド確定（ID/紐付けは確定値・PIIは空欄補完のみで既存を上書きしない）
    sh.getRange(row, MAP_COL.LINE_USER_ID).setValue(lineUserId);
    sh.getRange(row, MAP_COL.CUSTOMER_ID).setValue(sanitizeCell(customerId));
    _lbSetIfBlank(sh, row, MAP_COL.NAME, name);
    _lbSetIfBlank(sh, row, MAP_COL.PHONE, phone);
    sh.getRange(row, MAP_COL.CONTRACT_TYPE).setValue(sanitizeCell(kind));   // 種別は最新契約で更新
    if (trId) sh.getRange(row, MAP_COL.TRAINER_ID).setValue(trId);
    sh.getRange(row, MAP_COL.AUTH_STATE).setValue('verified');
    sh.getRange(row, MAP_COL.LINKED_AT).setValue(Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm'));
    _lbSetIfBlank(sh, row, MAP_COL.EMAIL, email);
    _lbSetIfBlank(sh, row, MAP_COL.BIRTHDAY, birthday);
    _lbSetIfBlank(sh, row, MAP_COL.GOAL, goal);
    sh.getRange(row, MAP_COL.LANG).setValue(_lbNormLang(body.lang));   // 表示/通知言語（登録時の検出値・以後トグルで更新）
    // 登録直後にカレンダー同期を裏で走らせる＝「登録したのにマイ予約が空」を防ぐ。
    //   失敗しても登録自体は成功（6時間毎の定期同期で取り込まれる）。
    _lbScheduleSyncAfterRegister();
    return { success: true, verified: true, customerId: customerId };
  } finally {
    if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */
  }
}

// ============================================================
// 会員状態の取得（骨格・残数計算はPhase 2で請求連携）
// ============================================================
function getMemberStatus(lineUserId) {
  // トレーナー本人なら管理モード（顧客の会員情報より優先）
  var _tr = getTrainerByLine(lineUserId);
  //   roleは'trainer'固定（オーナーもトレーナー画面を使うため）。オーナー限定の導線を出し分けたいので
  //   isOwner を別に返す（画面側で判定できるようにする）。
  if (_tr) return { success: true, verified: true, role: 'trainer', trainerName: _tr.name, trainerId: _tr.trainerId, isOwner: _lbIsOwnerRole(_tr) };
  var rec = getCustomerByLine(lineUserId);
  if (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified') {
    return { success:true, verified:false };
  }
  var customerId = String(rec.data[MAP_COL.CUSTOMER_ID - 1]);
  // オンボード期間（登録可・予約不可）＝残数はまだ棚卸し前で正確でないため、数字を出さず「9/1開始」案内に切り替える。
  var _onboarding = (String(_lbProp('LB_ONBOARDING_MODE')) === 'true' && String(_lbProp('LB_FACILITY_LIVE')) !== 'true');
  var _lang = _lbMemberLang(lineUserId);   // 期限ラベル等を会員の言語で
  var _home = _onboarding ? { type: null } : _lbBuildHome(customerId, String(rec.data[MAP_COL.NAME - 1] || ''), _lang);
  return {
    success: true,
    verified: true,
    onboarding:      _onboarding,
    name:            String(rec.data[MAP_COL.NAME - 1] || '会員'),
    customerId:      customerId,
    contractStatus:  String(rec.data[MAP_COL.CONTRACT_STAT - 1] || ''),
    contractType:    String(rec.data[MAP_COL.CONTRACT_TYPE - 1] || ''),
    defaultTrainerId:String(rec.data[MAP_COL.TRAINER_ID - 1] || ''),
    // ★ペア判定は契約種別の文字列でなく実体（有効なペアpack残）で行う＝購入直後から効き、失効後は自動で消える。
    isPair:          ((_home && _home.pairRemaining) > 0),                    // ペアチケットを持つ＝予約時に来店人数を選ぶ
    hasNormalRoute:  !!(_home && _home.hasNormalRoute),                       // 月額枠 or 通常チケットが残っている＝消化先を選べる
    pairRemaining:   (_home && _home.pairRemaining) || 0,
    pairPackMax:     (_home && _home.pairPackMax) || 0,                       // 単一packの最大残（2名来店の可否目安）
    transferCredits: _onboarding ? { available: 0 } : _lbTransferCreditsFor(customerId, _lang),   // #9：有効な振替権（予約画面の①通常/②振替の分岐＋ホーム表示）
    home:            _home   // オンボード中は残数を計算・表示しない
  };
}

// ホーム表示用の契約・残数情報（契約フォーム回答＋line_reservationsから）。契約期間内の行が無ければ type:null。
// targetDateMs＝残数を「いつ時点」で出すか。省略＝今日（ホーム画面）。
//   通知は「予約した日の月」で出す必要がある。25日以降は翌月の予約ができるため、
//   今日基準のままだと月途中で契約が変わる会員に誤った回数が届く（2026-09-26 実害）。
function _lbBuildHome(customerId, customerName, lang, targetDateMs) {
  if (!customerName) return { type: null };
  var rows = _lbContractRowsAll(customerName, _lbPhoneByCustomerId(customerId), false, customerId);   // 全履歴（H1）＋ID優先join（H3）
  if (rows.migrationGap) return { type: null, reviewRequired: true };   // C-2：ID移行未完了
  if (!rows.length) return { type: null };
  var sp = _lbSplitRemaining(rows, customerId, (targetDateMs != null && isFinite(targetDateMs)) ? targetDateMs : undefined);   // 月額+チケット併存対応（月額優先消化）
  if (!sp._ok) return { type: null, reviewRequired: true };   // M1：割当器ok=false時は壊れた残数を表示しない
  if (!sp.hasMonthly && !sp.hasTicket) return { type: null };

  // チケットの有効期限（最も遅い行）
  var ticketExpire = '', ticketExpireMs = null;
  if (sp.hasTicket) {
    for (var i = 0; i < rows.length; i++) {
      var rr = rows[i], cc = rr.cols, rw = rr.row;
      var mth = String(cc.method >= 0 ? rw[cc.method] : ''), tp = String(cc.type >= 0 ? rw[cc.type] : '');
      var isT = mth ? (mth.indexOf('チケット') >= 0) : (tp.indexOf('チケット') >= 0);
      //   ★期限は「終了日のJST終端（23:59:59.999）まで有効」に正規化する（2026-10-09）。
      //     計算側（Allocate.js の expEnd）と割当器はそうしているのに、
      //     **ここだけ契約行のセルの生の値（0:00）を返していた。**
      //     shadow（写しとD1を比べる仕組み）を入れた初回の比較で見つかった
      //     （写し=2027-01-12 00:00:00.000 ／ D1=2027-01-12 23:59:59.999）。
      //   ★いまこの鍵（ticketExpireMs / expireMs）を読んでいる画面は無いので
      //     顧客への影響は無い。**規則を1つに揃えるために直す。**
      //     放っておくと shadow の食い違いとして出続け、本物の差が埋もれる。
      if (isT && rr.end) {
        var _endJst = rr.end.getTime() + 9 * 3600000;
        var _endOfDay = (Math.floor(_endJst / 86400000) * 86400000 - 9 * 3600000) + 86399999;
        if (ticketExpireMs === null || _endOfDay > ticketExpireMs) {
          ticketExpireMs = _endOfDay;
          ticketExpire = _lbFmtDateOnly(cc.end >= 0 ? rw[cc.end] : '', lang);
        }
      }
    }
  }
  // 翌月の受付が始まっていれば（25日ゲート）、翌月に使える回数も返す。
  //   ホームの残数は「今日」基準のため、25日以降は「今月0回／翌月6回」のようにズレる。
  //   お客様が「もう予約できない」と誤解して翌月の枠を取りに来ないのを防ぐ（全会員で起きる）。
  var nextMonth = null;
  try {
    var _now = new Date();
    if (_now.getDate() >= 25) {
      var _nm = new Date(_now.getFullYear(), _now.getMonth() + 1, 15, 12, 0, 0);   // 翌月の中旬＝確実にその月
      var spN = _lbSplitRemaining(rows, customerId, _nm.getTime(), sp._sessions);
      if (spN && spN._ok) {
        var _tot = (spN.monthlyRem == null ? 0 : Number(spN.monthlyRem)) + Number(spN.ticketRem || 0);
        if (_tot > 0) nextMonth = { month: _nm.getMonth() + 1, total: _tot };   // 0回なら出さない（契約終了など）
      }
    }
  } catch (e) { Logger.log('翌月残数の算出に失敗（表示を省略）: ' + e.message); }

  var month = _lbCountReservations(customerId, 'month');
  //   ★超過を数えるのに使う「月のキー」。上の month は**件数**であって月ではない（2026-10-04）。
  //     残数の計算が今月を基準にしているので、同じ月を見る。
  var _ovKey = _lbMonthKeyJst(new Date().getTime());
  var type = (sp.hasMonthly && sp.hasTicket) ? 'both' : (sp.hasTicket ? 'ticket' : 'monthly');
  return {
    type: type, active: true, nextMonth: nextMonth,
    quota: sp.freq, carryover: (sp.avail - sp.freq), thisMonth: month, monthlyRemaining: sp.monthlyRem,
    ticketTotal: sp.ticketTotal, ticketRemaining: sp.ticketRem, ticketExpire: ticketExpire, ticketExpireMs: ticketExpireMs,
    // ペア／通常の内訳と「通常経路が使えるか」。予約確定画面が消化先の選択を出すか決めるのに使う（当日基準の目安・最終判定はサーバ）。
    pairRemaining: sp.ticketRemPair, pairPackMax: sp.pairPackMax, normalTicketRemaining: sp.ticketRemNormal,
    hasNormalRoute: ((sp.monthlyRem == null) ? !!sp.hasMonthly : (sp.monthlyRem > 0)) || (sp.ticketRemNormal > 0),
    ticketPacks: (sp.ticketPacks || []).map(function (p) { return { remaining: p.remaining, expire: _lbFmtDateOnly(new Date(p.expireMs), lang), kind: (p.kind || 'normal') }; }),   // #3：pack別（残枚数・期限・種別）
    // 後方互換（既存フロントの単一type表示用）
    remaining: (type === 'ticket') ? sp.ticketRem : sp.monthlyRem,
    // ★超過の表示（2026-10-04 オーナー要望）。**ここだけ顧客の画面が読む。**
    //   枠にもチケットにも割り当たらなかった予約が、超過。
    //   それまでは残数が0で止まるだけで、超過は画面のどこにも出なかった
    //   （monthlyRemaining は quota - used で、used は月額に割り当たった分だけ）。
    //   ★既存の monthlyRemaining / ticketRemaining / remaining は**変えない**。
    //     それらは予約の可否・締め・請求・リマインドの文面・D1の写しが使っており、
    //     負数にすると「今月はあと -2回ご利用いただけます」のような文面が出る（Codex指摘）。
    //   ★チケットを足せば、その予約が割り当たって超過は自然に消える。
    //     ただしチケットの有効開始日が、超過した予約の日より前であること。
    overageCount: _lbOverageOf(sp, _ovKey),
    displayRemaining: (function () {
      var _ov = _lbOverageOf(sp, _ovKey);
      if (_ov > 0) return -_ov;
      return (type === 'ticket') ? sp.ticketRem : sp.monthlyRem;
    })(),
    paymentRequired: _lbOverageOf(sp, _ovKey) > 0,
    total: sp.ticketTotal, used: (sp.ticketTotal - sp.ticketRem), expire: ticketExpire, expireMs: ticketExpireMs
  };
}

// ============================================================
// トレーナー認証（案B・decisions/0033-4）
//   LIFFのID Tokenで確定した lineUserId を trainer_master で照合し role=trainer を確認。
//   共有トークンは使わない（個人単位で監査可能）。
// ============================================================
function getTrainerByLine(lineUserId) {
  var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET);
  if (!sh) return null;
  var last = sh.getLastRow();
  if (last < 2) return null;
  var values = sh.getRange(2, 1, last - 1, TR_COL.ACTIVE).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][TR_COL.LINE_USER_ID - 1]) === String(lineUserId)) {
      var active = values[i][TR_COL.ACTIVE - 1];
      var _act = String(active).trim().toLowerCase();
      if (!(active === true || _act === 'true' || _act === '1' || _act === '有効' || _act === 'yes' || _act === 'active')) return null;   // fail-closed：認識できる有効値のみ許可（空欄/壊れ値/false系は無効・Codex）
      return {
        row: i + 2,
        trainerId: String(values[i][TR_COL.TRAINER_ID - 1]),
        name:      String(values[i][TR_COL.NAME - 1]),
        role:      String(values[i][TR_COL.ROLE - 1] || 'trainer')
      };
    }
  }
  return null;
}

// トレーナー権限を要求（Phase 2+ の confirmAttendance / 代理予約 で使用）
function requireTrainer(lineUserId) {
  var tr = getTrainerByLine(lineUserId);
  if (!tr || (tr.role !== 'trainer' && tr.role !== 'owner' && tr.role !== 'admin')) return null;   // 有効スタッフロールのホワイトリスト（owner/adminも許可・Codex退行修正）
  return tr;
}

// ============================================================
// follow webhook（friend追加時に line_user_id を記録＝配信の会員/非会員振り分け土台）
//   GASはHTTPヘッダを取得できず x-line-signature 検証不可 → URLクエリの whToken で代替検証（fail-closed）。
//   ※follow情報だけでは会員にならない（会員化は verifyMembership の認証番号が必須）。
// ============================================================
function handleLineWebhook(e) {
  var p = e.parameter || {};
  var expected = _lbProp('LINE_WEBHOOK_TOKEN');
  if (!expected || String(p.whToken) !== String(expected)) {
    Logger.log('webhook: whToken不一致 → 拒否');
    return _lbJson({ success:false, code:'UNAUTHORIZED' });
  }
  //   ★設計72 段C（I-LW12）：Worker が会員全員を処理しているときの転送には edge=members が付く。その要求では meal-ai（体重）を呼ばない
  //     （体重は Worker だけが処理する・二重に返信しない）。URL の whToken を持つ Worker だけが付けられる。follow・vac は今どおり
  var edgeBody = String(p.edge || '') === 'members';
  try {
    var payload = JSON.parse(e.postData.contents);
    var events = (payload && payload.events) || [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      var uid = ev && ev.source && ev.source.userId;
      if (!uid) continue;
      if (ev.type === 'follow') { _lbUpsertFollower(uid); }   // あいさつはLINE公式の管理画面で設定（二重送信を避けるためwebhook側では送らない）
      // ★meal-ai（体重・のちに食事）。MealAi.js が未配置でも ReferenceError をここで握りつぶし、
      //   予約側は絶対に巻き込まない（設計 §2.1）。
      else if (ev.type === 'message') {
        if (edgeBody) continue;
        try { _maHandleMessage(ev); }
        catch (mealErr) { Logger.log('meal-ai 隔離: ' + mealErr.message); }
      }
      //   ★空き枠のお知らせの「今後受け取らない」（設計37 改訂5 §5-10）。vac=off／vac=test の完全一致だけを先に取る。それ以外は今どおり meal-ai
      else if (ev.type === 'postback' && _lbVacIsPostbackSafe(ev)) {
        try { _lbVacPostback(ev); }
        catch (vacErr) { Logger.log('空き枠のお知らせ（postback）で例外: ' + String((vacErr && vacErr.name) || 'Error')); }
      }
      else if (ev.type === 'postback') {
        if (edgeBody) continue;
        try { _maHandlePostback(ev); }
        catch (mealErr2) { Logger.log('meal-ai 隔離(postback): ' + mealErr2.message); }
      }
      // unfollow等は将来: 配信対象フラグの更新
    }
    return _lbJson({ success:true });
  } catch (err) {
    Logger.log('webhook エラー: ' + err.message);
    return _lbJson({ success:false, code:'SERVER_ERROR' });
  }
}

// postback が空き枠のお知らせのものか（Nudge.js が未配置でも meal-ai を巻き込まない）
function _lbVacIsPostbackSafe(ev) {
  try { return (typeof _lbVacIsPostback === 'function') && _lbVacIsPostback(ev) === true; } catch (e) { return false; }
}

// friend追加者を記録（未登録なら pending 行を用意。既存行があれば何もしない）
function _lbUpsertFollower(lineUserId) {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return;
  if (getCustomerByLine(lineUserId)) return; // 既に行あり
  var newRow = sh.getLastRow() + 1;
  sh.getRange(newRow, MAP_COL.LINE_USER_ID).setValue(lineUserId);
  sh.getRange(newRow, MAP_COL.AUTH_STATE).setValue('pending');
  sh.getRange(newRow, MAP_COL.LINKED_AT).setValue(new Date());
  sh.getRange(newRow, MAP_COL.NOTE).setValue('follow');
}

// ============================================================
// 日次契約同期（骨格・請求マスタ連携はPhase 4）
//   退会・休会・失効を verified→アクセス制限へ降格（DESIGN §5.4）。
//   Phase 4で請求マスタ（種別・開始/終了日）を読み G列 contract_status を更新する。
// ============================================================
// 契約の終了日を「その日のJST終端(23:59:59.999)」のミリ秒にする（割当器 Allocate.js の expEnd と同じ式）。null は期限なし。
function _lbContractEndOfDayMs(end) {
  if (!end) return null;
  var ms = end.getTime(); if (isNaN(ms)) return null;
  return (Math.floor((ms + 9 * 3600000) / 86400000) * 86400000 - 9 * 3600000) + 86399999;
}
// その日時がどれかの契約期間（開始日のJST始まり〜終了日のJST終端）に入っているか。振替の門番（2026-10-29 Codex 関門②）。
function _lbInSomeContractPeriod(rows, ms) {
  for (var i = 0; i < (rows || []).length; i++) {
    var st = rows[i].start ? rows[i].start.getTime() : null;
    if (st !== null && !isNaN(st)) st = Math.floor((st + 9 * 3600000) / 86400000) * 86400000 - 9 * 3600000;
    var en = _lbContractEndOfDayMs(rows[i].end);
    if ((st === null || isNaN(st) || st <= ms) && (en === null || ms <= en)) return true;
  }
  return false;
}

// 契約の行（_lbContractRowsAll の返り値）から、契約状況の列に書くべき値を決める（syncContractStatus と _lbContractStatusUpgrade の共通・設計88）。
//   'active'＝終了日なし、または終了日のJST終端が今以降の行が1つでもある／'expired'＝無い／''＝移行ギャップ（判定保留＝変更しない）
function _lbContractWantStat(rows, nowMs) {
  if (rows && rows.migrationGap) return '';
  for (var k = 0; k < (rows || []).length; k++) {
    var en = _lbContractEndOfDayMs(rows[k].end);
    if (en === null || en >= nowMs) return 'active';
  }
  return 'expired';
}

function syncContractStatus() {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) { Logger.log('syncContractStatus: customer_line_map未作成/空'); return { success: true, updated: 0 }; }
  // ★契約シートが読めない/空なら同期中止（全verified会員を誤ってexpired降格しない・Codex）。
  var _csh = _lbContractSheet();
  if (!_csh || _csh.getLastRow() < 2) { Logger.log('syncContractStatus: 契約シート読取不可/空→同期中止(全員降格を防ぐ)'); return { success: false, code: 'NO_CONTRACT_SHEET' }; }
  var last = sh.getLastRow();
  var vals = sh.getRange(2, 1, last - 1, MAP_COL.AUTH_STATE).getValues();   // AUTH_STATE(8列)まで読む（NAME幅だと認証/契約状況列がundefinedになるバグ修正）
  var updated = 0, expired = 0;
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var name = String(vals[i][MAP_COL.NAME - 1] || ''), cid = String(vals[i][MAP_COL.CUSTOMER_ID - 1] || '');
    // 氏名＋電話（＋顧客ID）で厳密に絞った契約行のうち、まだ終わっていないものが1つでもあれば active。
    //   ※_lbFindContractは電話不一致時に同名別人の最新行へfallbackし誤active化しうるため使わない（Codex）。
    //   ★開始日がこれから先の契約も active（2026-10-29）。登録は開始前でも通す（10/23）のに、ここで「期間外」と数えて
    //     expired にしていた＝11/1開始の新規会員が10/25以降に11月分を予約しようとして CONTRACT_INACTIVE で止まった。
    //     開始前の日付を予約させないのは割当器（契約期間の判定）が担う。この列は「退会・失効したか」だけを表す。
    //   ★終了日は「その日のJST終端まで有効」（割当器 Allocate.js の expEnd と同じ）。0時で切ると最終日の3時に expired になり、最終日の予約が止まっていた。
    var rows = _lbContractRowsAll(name, _lbPhoneByCustomerId(cid), false, cid);
    var want = _lbContractWantStat(rows, new Date().getTime());   // 移行ギャップは判定保留（空＝変更しない）
    if (want === '') continue;
    var cur = String(vals[i][MAP_COL.CONTRACT_STAT - 1] || '');
    if (cur !== want) { sh.getRange(i + 2, MAP_COL.CONTRACT_STAT).setValue(want); updated++; if (want === 'expired') expired++; }
  }
  Logger.log('syncContractStatus: ' + updated + '件更新（expired ' + expired + '件）。予約可否は割当器の契約期間判定でも二重に担保。');
  return { success: true, updated: updated, expired: expired };
}

// ============================================================
// 契約の再開・新規登録をすぐ active に（設計88・2026-12-07）。pushToEdgeLight（15分ごと）の先頭から呼ぶ＝同じ実行で D1 へ届く。
//   ★上げるだけ：verified の行で契約状況が「空欄か expired」のものだけを、syncContractStatus と同じ判定で active にする。
//     下げない（active→expired は3時の syncContractStatus のまま）。suspended・統合済み・その他の値は触らない。
//   ★同じ顧客IDの verified 行が2つ以上なら上げない（dup）。移行ギャップ・契約シートが読めない＝書かない。
//   ★上げる前に契約の写し（lb_contract_all）を捨てる＝古い写しで上げない。最初の読みが写しを作り直す（15分に1回の読み込み）。
//   新しいトリガーは作らない（MODEL §7）。記録 LB_CSTAT_UP_LAST {at, checked, up, gap, dup, code, ms}
// ============================================================
var LB_CSTAT_UP_PROP = 'LB_CSTAT_UP_LAST';
function _lbContractStatusUpgrade() {
  var t0 = Date.now(), out = { checked: 0, up: 0, gap: 0, dup: 0, code: 'ok' };
  function note() {
    out.ms = Date.now() - t0; out.at = t0;
    try { PropertiesService.getScriptProperties().setProperty(LB_CSTAT_UP_PROP, JSON.stringify(out)); } catch (e) {}
    return out;
  }
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) { out.code = 'no_map'; return note(); }
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.AUTH_STATE).getValues();
  var phoneOf = {}, verifiedN = {}, cands = [];
  for (var i = 0; i < vals.length; i++) {
    var cid0 = String(vals[i][MAP_COL.CUSTOMER_ID - 1] || '');
    if (cid0 && !(cid0 in phoneOf)) phoneOf[cid0] = String(vals[i][MAP_COL.PHONE - 1] || '');   // _lbPhoneByCustomerId と同じ（顧客IDで最初の行）
    if (String(vals[i][MAP_COL.AUTH_STATE - 1]) !== 'verified' || !cid0) continue;
    verifiedN[cid0] = (verifiedN[cid0] || 0) + 1;
    var cur0 = String(vals[i][MAP_COL.CONTRACT_STAT - 1] || '');
    if (cur0 === '' || cur0 === 'expired') cands.push(i);
  }
  if (!cands.length) return note();
  var csh = _lbContractSheet();
  if (!csh || csh.getLastRow() < 2) { out.code = 'no_contract_sheet'; return note(); }
  try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (eC) {}
  var nowMs = Date.now();
  for (var j = 0; j < cands.length; j++) {
    var r = cands[j], cid = String(vals[r][MAP_COL.CUSTOMER_ID - 1] || '');
    out.checked++;
    if (verifiedN[cid] > 1) { out.dup++; continue; }
    var rows = _lbContractRowsAll(String(vals[r][MAP_COL.NAME - 1] || ''), phoneOf[cid] || '', false, cid);
    var want = _lbContractWantStat(rows, nowMs);
    if (want === '') { out.gap++; continue; }
    if (want !== 'active') continue;
    //   書く直前に読み直す（その間に統合等で値が変わった行を上書きしない）
    var cell = sh.getRange(r + 2, MAP_COL.CONTRACT_STAT);
    var now0 = String(cell.getValue() || '');
    if (now0 !== '' && now0 !== 'expired') continue;
    cell.setValue('active');
    out.up++;
  }
  if (out.up) Logger.log('契約状況を active に上げた: ' + out.up + '件（見た ' + out.checked + '・保留 ' + out.gap + '・重複 ' + out.dup + '）');
  return note();
}

// ============================================================
// 前日リマインダー（毎日トリガー）— 翌日のline予約を顧客＋トレーナー両方のLINEへ通知
//   line_reservations の翌日分 confirmed を抽出し push。トレーナーは trainer_master の line_user_id 宛。
// ============================================================
function sendLineReminders() {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) { Logger.log('sendLineReminders: line_reservations未作成'); return; }
  var last = sh.getLastRow();
  if (last < 2) return;
  var values = sh.getRange(2, 1, last - 1, 16).getValues();   // 設計92：16列目 session_min まで（終了の時刻に使う）
  var tz = SETTINGS.TIMEZONE;
  var tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  var ts = new Date(tomorrow); ts.setHours(0, 0, 0, 0);
  var te = new Date(tomorrow); te.setHours(23, 59, 59, 999);
  var now = new Date().getTime();
  var byTrainer = {};   // trainerId → { name, list:[{sort,time,custName,isTransfer,zanText,warn}] }
  var enMap = _lbTrainerEnMap();   // 顧客が英語なら英語名でトレーナー名を出す
  // 送達の実測（来ない原因を後から切り分けるため）：対象/送信成功/未達/LINE未連携/行エラー
  var sent = 0, failed = 0, targets = 0, noLine = 0, rowErrors = [];
  for (var i = 0; i < values.length; i++) {
   try {
    var r = values[i];
    if (String(r[6]) !== 'confirmed') continue;                 // G=status
    var dt = _lbParseResvDate(r[0]);                            // A=予約日時（文字列/日付型の両方を吸収）
    if (!dt || dt < ts || dt > te) continue;
    targets++;
    var custLine    = String(r[3]);   // D=line_user_id
    var custName    = String(r[1]);   // B=顧客名
    var trainerId   = String(r[4]);   // E=trainer_id
    var trainerName = String(r[5]);   // F=トレーナー名
    var dow = ['日','月','火','水','木','金','土'][dt.getDay()];
    var stt = Utilities.formatDate(dt, tz, 'HH:mm');
    //   設計86：見せる終了＝60分の終了 − 5分。体験の契約の会員は開始＋75分（設計92・変更と同じ _lbContractTypeOf）。読めなければ体験でない側（−5分）＝行は止めない
    var _remTrial = false;
    try { _remTrial = String(_lbContractTypeOf(custName) || '').indexOf('体験') >= 0; } catch (eCt) { _remTrial = false; }
    //   設計92：終了は台帳の16列目の長さ（空欄＝今と同じ60・判定できない＝今どおり60で数える）。体験の判定は今のまま
    var _remLen = (typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, 'reminder') : 60;
    var _remMin = (_remLen === 30) ? 30 : SETTINGS.SESSION_MINUTES;   // 30分だけが今と違う（体験は開始＋75分の規則のまま）
    var ett = Utilities.formatDate(new Date(_lbShownEndMs(dt.getTime() + _remMin * 60000, _remTrial, dt.getTime())), tz, 'HH:mm');
    var label = Utilities.formatDate(dt, tz, 'M/d') + '（' + dow + '）' + stt;   // トレーナー集約は日本語のまま
    var isTransfer = (String(r[9]) === 'transfer');
    // 残数情報＋注意喚起（トレーナー用・日本語。顧客向けは下で言語別に組む）
    var home = _lbBuildHome(String(r[2]), custName);
    var zanText = '', warn = '';
    if (home && home.type === 'ticket') {
      zanText = 'チケット残り' + home.remaining + '回' + (home.expire ? '（有効期限 ' + home.expire + '）' : '');
      if (home.remaining <= 1) warn = '※チケット残りわずか。継続のご案内を';
      else if (home.expireMs && (home.expireMs - now) < 30 * 24 * 3600 * 1000) warn = '※有効期限が近づいています。継続のご案内を';
    } else if (home && home.type === 'monthly') {
      zanText = '今月' + home.thisMonth + '回 / 月' + home.quota + '回' + (home.carryover ? '＋繰越' + home.carryover + '回' : '') + (home.remaining !== null ? '（残り' + home.remaining + '回）' : '');
      if (home.remaining !== null && home.remaining <= 0) warn = '※今月の枠を使い切ります。継続・追加のご案内を';
    }
    // 顧客へ（各予約1通・会員の言語で）
    if (custLine) {
      var clang = _lbMemberLang(custLine, String(r[2]));
      var custLabel = _lbFmtDateShort(dt, clang) + ' ' + stt;   // 「M月d日 HH:mm」/「Sep 1 10:00」
      var zanC = '';   // 顧客向け残数（言語別）
      if (home && home.type === 'ticket') zanC = _lbSt(clang,'zan_ticket',{n:home.remaining}) + (home.expireMs ? _lbSt(clang,'zan_ticket_exp',{e:_lbFmtDateShort(new Date(home.expireMs), clang)}) : '');
      else if (home && home.type === 'monthly') zanC = _lbSt(clang,'zan_monthly',{ used:home.thisMonth, q:home.quota, carry:(home.carryover?_lbSt(clang,'zan_carry',{c:home.carryover}):''), rem:(home.remaining!==null?_lbSt(clang,'zan_rem',{r:home.remaining}):'') });
      var _okPush = _lbPush(custLine,
        _lbSt(clang, isTransfer ? 'rem_title_transfer' : 'rem_title') +
        '\n' + _lbStripSama(custName) + _lbSt(clang,'name_suffix') +   // 敬称はname_suffix側だけ＝「様 様」を防ぐ（2026-09-16）
        '\n' + _lbSt(clang,'rem_datetime') + custLabel + '〜' + ett +
        '\n' + _lbSt(clang,'rem_trainer') + _lbTrainerNameLang(trainerId, trainerName, clang, enMap) +
        '\n' + _lbSt(clang,'rem_place') + _lbSt(clang,'gym_name') +
        (zanC ? '\n' + _lbSt(clang,'rem_status') + zanC : '') +
        '\n\n' + _lbSt(clang,'rem_arrive') +
        '\n\n' + _lbSt(clang,'rem_footer') + (isTransfer ? '' : '\n' + _lbSt(clang,'rem_free_cancel')), 'reminder_customer',
        { resId: String(r[8] || '').split('|')[0], customerId: String(r[2]), startMs: dt.getTime() });
      if (_okPush) sent++; else failed++;
      Utilities.sleep(250);   // 連続送信で429を招かないための間隔（対象20名でも5秒程度）
    } else { noLine++; }   // LINE未連携の会員（同期で取り込んだ予約など）＝送りようがない
    // トレーナー向けは集約（後でトレーナーごとに1通）
    if (!byTrainer[trainerId]) byTrainer[trainerId] = { name: trainerName, list: [] };
    byTrainer[trainerId].list.push({ sort: dt.getTime(), time: stt + '〜' + ett, custName: custName, isTransfer: isTransfer, zanText: zanText, warn: warn });
   } catch (eRow) {
     // ★1件の異常（残数データ不備など）で全員のリマインドを止めない。行を記録して次へ進む。
     rowErrors.push(String(values[i] && values[i][1] || '?') + ': ' + eRow.message);
     Logger.log('リマインド1件失敗（他は継続）: ' + eRow.message);
   }
  }
  // トレーナーごとに翌日分をまとめて1通（時刻順）
  var dowJa = ['日','月','火','水','木','金','土'];
  var tomoLabel = Utilities.formatDate(tomorrow, tz, 'M/d') + '（' + dowJa[tomorrow.getDay()] + '）';
  var trSent = 0, trNoLine = 0, trFailed = 0;
  for (var tid in byTrainer) {
   try {
    var trLine = getTrainerLineId(tid);
    if (!trLine) { trNoLine++; continue; }   // trainer_master に line_user_id 未登録＝届かない
    var g = byTrainer[tid];
    g.list.sort(function (a, b) { return a.sort - b.sort; });
    var msg = '【明日のセッション予定】' + tomoLabel + '　' + g.list.length + '件\n場所：' + SETTINGS.GYM_NAME;
    for (var j = 0; j < g.list.length; j++) {
      var s = g.list[j];
      msg += '\n\n' + (j + 1) + '. ' + s.time + (s.isTransfer ? '（振替）' : '') +
        '\n　お客様：' + s.custName + ' 様' +
        (s.zanText ? '\n　残数：' + s.zanText : '') +
        (s.warn ? '\n　' + s.warn : '');
    }
    if (_lbPush(trLine, msg, 'reminder_trainer')) trSent++; else trFailed++;
   } catch (eTr) { trFailed++; Logger.log('トレーナーリマインド失敗（他は継続）: ' + eTr.message); }
  }
  var _res = { success: true, targets: targets, sent: sent, failed: failed, noLine: noLine,
               trainerSent: trSent, trainerNoLine: trNoLine, trainerFailed: trFailed,
               rowErrors: rowErrors.slice(0, 10), tomorrow: Utilities.formatDate(tomorrow, tz, 'yyyy/MM/dd') };
  Logger.log('sendLineReminders: ' + JSON.stringify(_res));
  _lbLogReminderStatus(_res);
  //   設計90：明日の招待の体験へ LINE のリマインド（招待で確定した方だけ＝LINE ID を持つ行）。例外を外へ出さない
  try { lbTrialRemindTomorrow(); } catch (eTrial) { Logger.log('体験のリマインドで例外: ' + String((eTrial && eTrial.name) || 'Error')); }
  try { if (typeof _lbLightStatFlush === 'function') _lbLightStatFlush(); } catch (eLs) {}   // 設計92：resv:reminder:* を書く
  return _res;
}

// 前日リマインドの実行記録（sync_status と同方針）。「そもそも動いたのか」を後から確認できるようにする。
//   ここに行が増えない＝トリガーが動いていない、という切り分けができる。
var LB_REMINDER_STATUS_SHEET = 'reminder_status';
function _lbLogReminderStatus(res) {
  try {
    var ss = _lbSs(); var sh = ss.getSheetByName(LB_REMINDER_STATUS_SHEET) || ss.insertSheet(LB_REMINDER_STATUS_SHEET);
    if (sh.getLastRow() === 0) { sh.getRange(1, 1, 1, 3).setValues([['実行時刻', '結果', '詳細']]).setFontWeight('bold'); sh.setFrozenRows(1); }
    var when = Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm');
    var okTxt = '対象' + res.targets + '件／顧客' + res.sent + '通' + (res.failed ? '（未達' + res.failed + '）' : '') +
                (res.noLine ? '／LINE未連携' + res.noLine : '') + '／トレーナー' + res.trainerSent + '名' +
                (res.trainerNoLine ? '（未登録' + res.trainerNoLine + '）' : '') + (res.rowErrors.length ? '／⚠️行エラー' + res.rowErrors.length : '');
    sh.insertRowsAfter(1, 1); sh.getRange(2, 1, 1, 3).setValues([["'" + when, okTxt, String(JSON.stringify(res)).slice(0, 500)]]);
  } catch (e) { Logger.log('reminder_status記録失敗: ' + e.message); }
}

// ============================================================
// 前日リマインドが届かないときの診断（GASエディタで実行・送信はしない・読み取りのみ）
//   「トリガーが無い」「LINE未連携」「トレーナー未登録」「残数データ不備で落ちる」「通知がLINE側で弾かれている」を
//   1回の実行で切り分ける。機密（トークンの値）は出力しない（有無と桁数のみ）。
// ============================================================
function debugReminders() {
  var tz = SETTINGS.TIMEZONE, out = [];
  out.push('=== 前日リマインド 診断 ' + Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd HH:mm') + ' ===');

  // ① トリガー（ここに sendLineReminders が無ければ、そもそも自動実行されていない＝最有力原因）
  var trs = ScriptApp.getProjectTriggers(), names = {};
  for (var i = 0; i < trs.length; i++) { var h = trs[i].getHandlerFunction(); names[h] = (names[h] || 0) + 1; }
  var list = []; for (var k in names) list.push(k + (names[k] > 1 ? '×' + names[k] : ''));
  out.push('① トリガー(' + trs.length + '件): ' + (list.length ? list.join(', ') : 'なし'));
  out.push('   → sendLineReminders: ' + (names['sendLineReminders'] ? '✅登録あり' : '❌未登録＝自動実行されない。setupLineTriggers() を1回実行してください'));

  // ② 送信トークン（値は出さない）
  var tk = _lbProp('LINE_MESSAGING_TOKEN');
  out.push('② LINE_MESSAGING_TOKEN: ' + (tk ? '✅設定あり（' + String(tk).length + '文字）' : '❌未設定＝全通知が送られない'));

  // ③ 明日の予約と、その宛先が揃っているか
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh || sh.getLastRow() < 2) { out.push('③ line_reservations: 行なし'); Logger.log(out.join('\n')); return out.join('\n'); }
  var tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  var ts = new Date(tomorrow); ts.setHours(0, 0, 0, 0);
  var te = new Date(tomorrow); te.setHours(23, 59, 59, 999);
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 11).getValues();
  var rows = [], noLine = [], homeErr = [], trainers = {};
  for (var j = 0; j < v.length; j++) {
    var r = v[j];
    if (String(r[6]) !== 'confirmed') continue;
    var dt = _lbParseResvDate(r[0]);
    if (!dt || dt < ts || dt > te) continue;
    var nm = String(r[1]), luid = String(r[3]), tid = String(r[4]);
    rows.push(Utilities.formatDate(dt, tz, 'M/d HH:mm') + ' ' + nm + '（担当' + String(r[5]) + '）' + (luid ? '' : ' ※LINE未連携'));
    if (!luid) noLine.push(nm);
    trainers[tid] = String(r[5]);
    // 残数計算が例外を投げる会員がいると、以前はそこで全員分が止まっていた（現在は行単位で継続）
    try { _lbBuildHome(String(r[2]), nm); } catch (e) { homeErr.push(nm + ': ' + e.message); }
  }
  out.push('③ 明日(' + Utilities.formatDate(tomorrow, tz, 'yyyy/MM/dd') + ')の確定予約: ' + rows.length + '件');
  for (var x = 0; x < rows.length; x++) out.push('   ・' + rows[x]);
  if (!rows.length) out.push('   → 0件なら「送るものが無い」＝正常。前日に予約がある日で再確認してください');
  if (noLine.length) out.push('   ⚠️ LINE未連携で顧客に届かない: ' + noLine.join(', '));
  if (homeErr.length) out.push('   ⚠️ 残数計算でエラー: ' + homeErr.join(' / '));

  // ④ トレーナー側の宛先（trainer_master の line_user_id）
  var trOk = [], trNg = [];
  for (var t2 in trainers) { (getTrainerLineId(t2) ? trOk : trNg).push(trainers[t2] || t2); }
  out.push('④ トレーナー宛先: 送れる=' + (trOk.join(',') || 'なし') + ' / ❌未登録=' + (trNg.join(',') || 'なし'));

  // ⑤ 実行記録（行が増えていない＝トリガーが動いていない）
  var rs = _lbSheet(LB_REMINDER_STATUS_SHEET);
  if (rs && rs.getLastRow() > 1) {
    var rv = rs.getRange(2, 1, Math.min(3, rs.getLastRow() - 1), 2).getValues();
    out.push('⑤ 直近の実行記録:');
    for (var y = 0; y < rv.length; y++) out.push('   ・' + rv[y][0] + ' ' + rv[y][1]);
  } else {
    out.push('⑤ 実行記録: なし（このデプロイ以降まだ1度も動いていない）');
  }

  // ⑥ LINE側で弾かれた通知（401=トークン失効 / 403=ブロック / 429=送信上限）
  var m = getBookingMetrics(7), nf = m.notifyFail || { total: 0, byReason: {} };
  var rr = []; for (var rk in nf.byReason) rr.push(rk + ':' + nf.byReason[rk]);
  out.push('⑥ 直近7日のLINE未達: ' + nf.total + '件' + (rr.length ? '（' + rr.join(' / ') + '）' : ''));

  var txt = out.join('\n');
  Logger.log(txt);
  return txt;
}

// ============================================================
// LINE公式アカウントの当月メッセージ通数を確認する（読み取りのみ・送信しない）
//   HTTP 429 が出る原因は「短時間の連打」か「当月の無料通数の上限」かの二択で、
//   後者なら全ての push が弾かれる＝予約確定もリマインドも一切届かない。ここで一意に判定する。
//   quota: {"type":"limited","value":200} / {"type":"none"}（無制限）
//   consumption: {"totalUsage":123}
// ============================================================
// 当月通数の取得（純粋な読み取り。表示・監視の両方から使う）
//   quota: {"type":"limited","value":5000} / {"type":"none"}（無制限）　consumption: {"totalUsage":123}
function _lbQuotaFetch() {
  var token = _lbProp('LINE_MESSAGING_TOKEN');
  if (!token) return { ok: false, error: 'NO_TOKEN' };
  var opt = { method: 'get', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
  function get(url) {
    var res = UrlFetchApp.fetch(url, opt);
    var code = Number(res.getResponseCode());
    var body = String(res.getContentText() || '');
    if (code !== 200) return { ok: false, code: code, body: body.slice(0, 200) };
    try { return { ok: true, data: JSON.parse(body) }; } catch (e) { return { ok: false, code: code, body: body.slice(0, 200) }; }
  }
  var q = get('https://api.line.me/v2/bot/message/quota');
  var c = get('https://api.line.me/v2/bot/message/quota/consumption');
  if (!q.ok || !c.ok) return { ok: false, error: 'HTTP', quota: q, consumption: c };
  var type = String(q.data.type || ''), limit = Number(q.data.value || 0), used = Number(c.data.totalUsage || 0);
  if (type === 'none') return { ok: true, limited: false, used: used, limit: null, left: null, pct: 0 };
  return { ok: true, limited: true, used: used, limit: limit, left: limit - used, pct: limit ? Math.round(used / limit * 100) : 0 };
}

// 当月のメッセージ通数を表示する（GASエディタから実行・読み取りのみ）
function debugLineQuota() {
  var q = _lbQuotaFetch();
  var out = ['=== LINE 当月メッセージ通数 ' + Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm') + ' ==='];
  if (!q.ok) { out.push('❌ 取得失敗: ' + JSON.stringify(q).slice(0, 300)); Logger.log(out.join('\n')); return null; }
  if (!q.limited) {
    out.push('プラン上限：なし（無制限）／今月の送信: ' + q.used + '通');
  } else {
    out.push('プラン上限：' + q.limit + '通／今月の送信: ' + q.used + '通（' + q.pct + '%）／残り: ' + q.left + '通');
    out.push(q.left <= 0 ? '🔴 上限に到達＝以降の通知はすべて届きません'
           : q.pct >= 95 ? '🔴 残りわずか。今月中に上限へ到達する見込み'
           : q.pct >= 80 ? '⚠️ 8割を超過。用途別の内訳を確認してください（monthlyLineUsageReport）'
           : '✅ 余裕あり');
  }
  // 用途別の内訳（何が通数を食っているか）
  var u = estimateLineUsage();
  if (u.total) {
    out.push('--- 今月の送信内訳（既存データからの概算） ---');
    var keys = Object.keys(u.byPurpose).sort(function (a, b) { return u.byPurpose[b] - u.byPurpose[a]; });
    for (var i = 0; i < keys.length; i++) out.push('   ' + keys[i] + ': ' + u.byPurpose[keys[i]] + '通');
    out.push('   合計: ' + u.total + '通（概算）');
  }
  Logger.log(out.join('\n'));
  return q;
}

// ============================================================
// 送信通数のマネジメント
//   ①用途別に実績を記録（何を削れば効くかを数字で示す）
//   ②日次で残量を監視し、8割／9.5割でオーナーへ**メール**警告（メールは通数を消費しない）
// ============================================================
var LB_QUOTA_SHEET = 'quota_status';

// 用途別の送信通数を「既存データから再構成」する（読み取りのみ・月1回の実行を想定）。
//   ★1通ごとに記録する方式はやめた：予約完了フロー(Lock内)にシート往復が増え、顧客の待ち時間に直結するため。
//   リマインドは実測値(reminder_status)、予約系は台帳(line_reservations)の件数から概算する。
//   概算でよい理由＝この数字の用途は「どの通知を削れば効くか」の判断材料であり、請求根拠ではない。
function estimateLineUsage(ym) {
  var month = ym || Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy-MM');
  var byPurpose = {}, notes = [];
  function add(k, n) { if (n) byPurpose[k] = (byPurpose[k] || 0) + n; }

  // ① 前日リマインド＝実測（sendLineReminders が毎回記録している）
  var rs = _lbSheet(LB_REMINDER_STATUS_SHEET);
  if (rs && rs.getLastRow() > 1) {
    var rv = rs.getRange(2, 1, rs.getLastRow() - 1, 3).getValues();
    for (var i = 0; i < rv.length; i++) {
      if (String(rv[i][0]).replace(/\//g, '-').indexOf(month) !== 0) continue;
      try { var d = JSON.parse(rv[i][2]); add('reminder_customer', Number(d.sent || 0)); add('reminder_trainer', Number(d.trainerSent || 0)); } catch (e) {}
    }
  } else { notes.push('リマインドの実測記録なし'); }

  // ② 予約・変更・取消＝台帳の件数×2（顧客＋担当トレーナーの2通）。トレーナーがLINE未登録なら過大になる。
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 11).getValues();
    var booked = 0, cancelled = 0, changed = 0;
    for (var j = 0; j < v.length; j++) {
      var created = String(v[j][10] || '').replace(/\//g, '-');   // K=記録日時
      if (created.indexOf(month) !== 0) continue;
      booked++;
      var st = String(v[j][6]);
      if (st === 'cancelled' || st === 'consumed') cancelled++;
      else if (st === 'changed') changed++;
    }
    add('booking_customer', booked); add('booking_trainer', booked);
    add('cancel_customer', cancelled); add('cancel_trainer', cancelled);
    add('change_customer', changed); add('change_trainer', changed);
    notes.push('予約系は台帳件数×2の概算（トレーナー未登録分は過大）');
  }

  // ③ 予約を促すリマインド＝実測（nudge_log に1通1行で残る。sent の行だけ数える）
  //   これが無いと、quota が返す総数と内訳の合計がリマインド分だけ食い違い、
  //   「何が通数を食っているか」を内訳から判断できない（2026-10-02）。
  try {
    // シート名は Nudge.js で定義される。読み込み順に依存しないよう既定値を持つ。
    var nlName = (typeof LB_NUDGE_LOG_SHEET !== 'undefined') ? LB_NUDGE_LOG_SHEET : 'nudge_log';
    var nl = _lbSheet(nlName);
    if (nl && nl.getLastRow() > 1) {
      var nv = nl.getRange(2, 1, nl.getLastRow() - 1, 5).getValues();
      var nudged = 0;
      for (var n = 0; n < nv.length; n++) {
        var at = String(nv[n][0] || '').replace(/\//g, '-');
        if (at.indexOf(month) !== 0) continue;
        if (String(nv[n][4] || '') !== 'sent') continue;      // 未達は送ったことにしない
        var kind = String(nv[n][1] || 'nudge');
        add(kind, 1);
        nudged++;
      }
      if (!nudged) notes.push('リマインドの送信記録は当月0件');
    } else { notes.push('リマインドの送信記録なし（まだ送っていない／シート未作成）'); }
  } catch (eN) { notes.push('リマインドの記録を読めません: ' + eN.message); }

  var total = 0; for (var k in byPurpose) total += byPurpose[k];
  return { month: month, total: total, byPurpose: byPurpose, notes: notes, estimated: true };
}

// 通知の宛先メール（Script Property OWNER_EMAIL 優先・未設定なら実行アカウント）
function _lbAlertEmail() {
  var e = _lbProp('OWNER_EMAIL');
  if (e) return e;
  try { return Session.getEffectiveUser().getEmail(); } catch (e2) { return ''; }
}

// 日次：残量を監視し、閾値超過でメール警告（トリガーは setupLineTriggers）
//   ★警告をLINEで送ると、上限が近い状況で通数をさらに消費する。メールなら消費ゼロで確実に届く。
function checkLineQuota() {
  var q = _lbQuotaFetch();
  var tz = SETTINGS.TIMEZONE, now = new Date();
  var month = Utilities.formatDate(now, tz, 'yyyy-MM');
  var u = estimateLineUsage(month);
  // 記録（推移を残す＝増加ペースが見える）
  try {
    var ss = _lbSs(); var sh = ss.getSheetByName(LB_QUOTA_SHEET);
    if (!sh) { sh = ss.insertSheet(LB_QUOTA_SHEET); sh.getRange(1, 1, 1, 5).setValues([['日時', '上限', '送信済み', '残り', '内訳(自社計測)']]).setFontWeight('bold'); sh.setFrozenRows(1); }
    sh.appendRow(["'" + Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm'),
      (q.ok && q.limited) ? q.limit : (q.ok ? '無制限' : '取得失敗'),
      q.ok ? q.used : '', (q.ok && q.limited) ? q.left : '',
      JSON.stringify(u.byPurpose).slice(0, 400)]);
  } catch (e) { Logger.log('quota_status記録失敗: ' + e.message); }
  if (!q.ok) { Logger.log('checkLineQuota: 取得失敗 ' + JSON.stringify(q).slice(0, 200)); return null; }
  if (!q.limited) { Logger.log('checkLineQuota: 無制限プラン（送信' + q.used + '通）'); return q; }

  // 共有は8割到達の1回だけ（オーナー方針 2026-09-15）。残1,000通＝数週間分あり、対処の時間は足りる。
  //   例外＝上限に到達した場合。これは「状況共有」ではなく通知が全停止する障害なので必ず知らせる。
  var level = (q.left <= 0) ? 100 : (q.pct >= 80 ? 80 : 0);
  Logger.log('checkLineQuota: ' + q.used + '/' + q.limit + '通（' + q.pct + '%）');
  if (!level) return q;
  var propKey = 'LB_QUOTA_ALERTED', seen = String(_lbProp(propKey) || '');
  var stamp = month + ':' + level;
  if (seen === stamp) return q;   // 通知済み
  var to = _lbAlertEmail();
  if (to) {
    var keys = Object.keys(u.byPurpose).sort(function (a, b) { return u.byPurpose[b] - u.byPurpose[a]; });
    var head = (level === 100)
      ? 'LINE公式アカウントの当月メッセージ通数が上限に達しました。\n★予約確定・変更・取消・前日リマインドのすべてが、今この瞬間から届いていません。\n'
      : 'LINE公式アカウントの当月メッセージ通数が ' + q.pct + '% に達しました。\n';
    var body = head + '\n'
      + '上限：' + q.limit + '通\n送信済み：' + q.used + '通\n残り：' + q.left + '通\n\n'
      + '【今月の送信内訳（既存データからの概算）】\n'
      + (keys.length ? keys.map(function (k) { return '・' + k + '：' + u.byPurpose[k] + '通'; }).join('\n') : '（記録なし）')
      + (level === 100
         ? '\n\n復旧するには上位プランへの変更が必要です（翌月1日には無料枠がリセットされます）。'
         : '\n\n上限に達すると、すべての通知が届かなくなります。'
           + '\n削減するなら、件数の多い用途から（顧客向けはメール／LIFF画面／リプライへの振替が可能です）。');
    var subject = (level === 100)
      ? '【🔴LINE通知が停止】当月の上限に到達（' + month + '）'
      : '【LINE通数 ' + q.pct + '%】残り' + q.left + '通（' + month + '）';
    try {
      GmailApp.sendEmail(to, subject, body);
      try { PropertiesService.getScriptProperties().setProperty(propKey, stamp); } catch (e3) {}
    } catch (e4) { Logger.log('通数警告メール失敗: ' + e4.message); }
  }
  return q;
}

// 用途別の内訳をメールで受け取る（手動実行 or 月初トリガー）。削る対象を数字で決めるための材料。
function monthlyLineUsageReport(ym) {
  var u = estimateLineUsage(ym), q = _lbQuotaFetch();
  var keys = Object.keys(u.byPurpose).sort(function (a, b) { return u.byPurpose[b] - u.byPurpose[a]; });
  var lines = ['【LINE送信内訳】' + u.month,
    (q.ok && q.limited) ? ('上限' + q.limit + '通 / 送信' + q.used + '通 / 残り' + q.left + '通') : (q.ok ? ('無制限プラン / 送信' + q.used + '通') : '通数の取得に失敗'),
    ''];
  for (var i = 0; i < keys.length; i++) lines.push('・' + keys[i] + '：' + u.byPurpose[keys[i]] + '通');
  lines.push('', '合計：' + u.total + '通（概算）');
  if (u.notes && u.notes.length) lines.push('※ ' + u.notes.join(' / '));
  var txt = lines.join('\n');
  Logger.log(txt);
  var to = _lbAlertEmail();
  if (to) { try { GmailApp.sendEmail(to, '【LINE送信内訳】' + u.month, txt); } catch (e) { Logger.log('内訳メール失敗: ' + e.message); } }
  return u;
}


// ============================================================
// カレンダーと台帳の突合（★読み取りのみ・削除も変更も一切しない）
//   キャンセル/変更時のカレンダー削除は失敗してもログに残るだけで自動回復しない。放置すると
//   「台帳では空いているのにカレンダーが埋まったまま」＝**その枠が二度と売れない**状態になる。
//   逆に「台帳にあるのにカレンダーに無い」は二重予約のリスク。両方向を洗い出す。
//   除外：[消化]（計上の証跡＝正常）／ブロック／出勤シフト／仮押さえ(channel：admin_hold＝台帳に書かない仕様)。
//   検出結果は「要確認リスト」。削除の判断は人が行う（手動作成の予定を誤って消さないため）。
// ============================================================
//   daysAhead を渡すと期間を延長できる（例 debugOrphanEvents(60)）。既定は予約窓の地平まで。
//   台帳には窓より先の予約が入りうる（同期の窓が広かった時期の取込など）ので、その整合も見たいときに使う。
function debugOrphanEvents(daysAhead) {
  var tz = SETTINGS.TIMEZONE, now = new Date();
  var endD = _lbBookingHorizonEnd(now);
  if (daysAhead && Number(daysAhead) > 0) {
    var ext = new Date(now.getTime() + Number(daysAhead) * 86400000);
    if (ext > endD) endD = ext;
  }
  // 照合キー＝開始時刻＋顧客名。名前の表記は経路によって揺れる：
  //   ・LINE予約  … 台帳「山田 太郎」／カレンダー「山田 太郎様」
  //   ・同期由来  … 台帳「会員B様」（カレンダーのcnameをそのまま記録）／カレンダー「会員B様様」（様が二重）
  //   末尾の敬称を**繰り返し**落とし、空白も除いて両側を同じ土俵に乗せる（_lbNormNameは様を1つしか外さない）。
  function nkey(name) { return String(name || '').replace(/\s+/g, '').replace(/様+$/, ''); }
  function key(d, name) { return Utilities.formatDate(d, tz, 'yyyyMMddHHmm') + '|' + nkey(name); }
  function label(d) { return Utilities.formatDate(d, tz, 'M/d HH:mm'); }
  function disp(name) { return String(name || '').replace(/様+$/, '') + '様'; }   // 表示は敬称1つに畳む
  // カレンダー起点の予約（同期・手動紐付け）は、システムがトレーナーcalに✅を作らない＝④の対象外。
  var CAL_ORIGIN = { 'calendar_sync': 1, 'manual_link': 1 };
  var out = ['=== カレンダーと台帳の突合 ' + Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm') + '（読み取りのみ）==='];
  out.push('対象期間：' + Utilities.formatDate(now, tz, 'yyyy/MM/dd') + ' 〜 ' + Utilities.formatDate(endD, tz, 'yyyy/MM/dd'));

  // ---- 台帳（未来の confirmed）----
  //   ★getEvents(now, …) は「いま進行中」の予定も返す。台帳を開始 now 以降だけにすると、
  //     点検を日中に回すたびに進行中の正しいセッションを「台帳に無い」と誤報する
  //     （10/16・10/17 に各1件。開始の数分後に点検が走り、進行中の予約を誤報した）。
  //     だから**開始済みの予約も照合の相手（ledger）には入れる**。②④の「台帳にあるのにカレンダーに無い」の
  //     対象（ledgerList）には入れない（開始済みは [消化] に変わることがある＝無いのが正常）。
  //   ★カレンダー側を「開始済みは飛ばす」で直さない（関門②）。朝の点検の後に変更・取消され、
  //     旧予定の削除だけ失敗した残骸が、開始した瞬間から永久に見えなくなる。
  //     開始済みでも台帳が changed / cancelled / consumed なら、ここに入らない＝①③に出る
  var ledger = {}, ledgerList = [];
  var startedFloor = new Date(now.getTime() - 24 * 3600000);
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 11).getValues();
    for (var i = 0; i < v.length; i++) {
      var st6 = String(v[i][6]);
      var dt = _lbParseResvDate(v[i][0]);
      if (!dt || dt > endD || dt < startedFloor) continue;
      var started = dt < now;
      //   ★開始済みでも confirmed だけ（関門②）。consumed（当日キャンセル）は施設calが [消化] に改名・担当calの✅は削除が正常で、
      //     照合の相手に入れると、改名・削除に失敗して残った予定を「一致」と隠してしまう
      if (st6 !== 'confirmed') continue;
      var k = key(dt, v[i][1]);
      ledger[k] = { dt: dt, name: String(v[i][1]), trainerId: String(v[i][4]), trainerName: String(v[i][5]), channel: String(v[i][9] || '') };
      if (!started) ledgerList.push(k);
    }
  }
  out.push('台帳の確定予約：' + ledgerList.length + '件');

  var surToId = {}; for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) { surToId[_lbNormTok(CALENDAR_IDS.TRAINERS[t].name.split(' ')[0])] = CALENDAR_IDS.TRAINERS[t].id; }

  // ---- ① 施設calに予定があるのに台帳に無い ----
  //   走査対象は同期と同じ B1＋1F。1Fを見ないと「オンライン等で1Fに置いた予約」が全部欠落扱いになる。
  var orphan = [], manual = [], rental = [], hold = 0, calSeen = {}, calWhere = {}, b1Count = 0, f1Count = 0;
  // 同時刻に「解析できない予定」が居るかを見るための素データ（[消化]・ブロック・タイトル非公開なども全部拾う）。
  //   ②の原因が「予定が消えた」のか「タイトルが読めないだけ」なのかは、これが無いと切り分けられない。
  var slotAny = {};
  var targets = [{ id: CALENDAR_IDS.CAPACITY_B1, name: 'B1' }, { id: CALENDAR_IDS.CAPACITY_1F, name: '1F' }];
  for (var ci = 0; ci < targets.length; ci++) {
    var cal = null; try { cal = CalendarApp.getCalendarById(targets[ci].id); } catch (eX) { cal = null; }
    if (!cal) continue;
    var copts = { b1Id: CALENDAR_IDS.CAPACITY_B1, oneFId: CALENDAR_IDS.CAPACITY_1F, surToId: surToId, isMember: function () { return false; } };
    var evs = cal.getEvents(now, endD);
    for (var e = 0; e < evs.length; e++) {
      //   ★予定の題と開始は1件につき1回だけ取る（2026-11-29）。予定の値の取り出しは1回ごとに Calendar への呼び出しになる
      var ttl = String(evs[e].getTitle());
      var st = evs[e].getStartTime();
      var _sk = Utilities.formatDate(st, tz, 'yyyyMMddHHmm');
      (slotAny[_sk] = slotAny[_sk] || []).push(targets[ci].name + ':' + (ttl || '(タイトルなし)'));
      if (ttl.indexOf('[消化]') === 0) continue;                 // 計上の証跡＝正常
      var cls = _lbClassifyBooking(ttl, targets[ci].id, copts);
      // ★照合対象＝台帳に載りうる予約すべて。isSessionKind（残数を消化する種別）で切ってはいけない：
      //   レンタルは残数を消化しないが会員契約として台帳に載るため、除外すると全件が②に誤検知される。
      //   台帳に載らないのは体験・カウンセリング（非会員・枠確保のみ）＝ここだけ外す。
      if (!cls.parsed) continue;                                   // ブロック/出勤シフト/休憩など
      if (cls.mode === 'trial' || cls.mode === 'consultation') continue;
      var kk = key(st, cls.cname);
      if (!calSeen[kk]) { calSeen[kk] = true; calWhere[kk] = targets[ci].name; if (targets[ci].name === 'B1') b1Count++; else f1Count++; }
      if (ledger[kk]) continue;                                   // 正常（台帳と一致）
      var desc = ''; try { desc = String(evs[e].getDescription() || ''); } catch (eD) {}
      if (desc.indexOf('admin_hold') >= 0) { hold++; continue; }   // 未登録客の枠確保＝台帳に書かない仕様
      if (cls.mode === 'rental') { rental.push(label(st) + ' ' + disp(cls.cname) + '（' + targets[ci].name + '）'); continue; }   // 非会員の場所貸し＝台帳に載らなくて正常
      if (desc.indexOf('channel') < 0) { manual.push(label(st) + ' ' + disp(cls.cname) + '（' + targets[ci].name + '）'); continue; }
      orphan.push(label(st) + ' ' + disp(cls.cname) + '（' + cls.kind + '_' + cls.sur + '／' + targets[ci].name + '）');
    }
  }
  out.push('施設カレンダーの予約：B1 ' + b1Count + '件／1F ' + f1Count + '件');

  // ---- ③④ トレーナーカレンダー（②の材料にも使うので先に集める）----
  var orphanTr = [], missingTr = [], trSeen = {}, trAny = {};
  for (var ti = 0; ti < CALENDAR_IDS.TRAINERS.length; ti++) {
    var tr = CALENDAR_IDS.TRAINERS[ti];
    if (!tr.email) continue;
    var tcal = null; try { tcal = CalendarApp.getCalendarById(tr.email); } catch (eC) { tcal = null; }
    if (!tcal) continue;
    var tEvs = tcal.getEvents(now, endD);
    for (var x = 0; x < tEvs.length; x++) {
      var tt = String(tEvs[x].getTitle());
      if (tt.indexOf('[消化]') === 0) continue;
      var tSt = tEvs[x].getStartTime();   // ★1件につき1回だけ取る（上と同じ）
      var _tk = Utilities.formatDate(tSt, tz, 'yyyyMMddHHmm');
      if (tt.indexOf('出勤') < 0 && tt.indexOf('休憩') < 0) (trAny[_tk + '|' + tr.id] = trAny[_tk + '|' + tr.id] || []).push(tt);
      if (tt.indexOf('✅') !== 0 || tt.indexOf('_line') < 0) continue;   // システムが作る予約本体のみ
      var nm = tt.replace(/^✅\s*/, '').split('｜')[0];
      var kt = key(tSt, nm);
      trSeen[kt] = true;
      if (!ledger[kt]) {
        //   ★未登録のお客様の仮押さえ（makeAdminBooking・説明欄に channel：admin_hold）は台帳に書かない仕様。
        //     施設cal側（上の②）は除外していたのに、ここでは見ておらず「残骸」と誤報していた
        //     （2026-10-14：10月下旬の2件・会員F／会員G＝トレーナーが取った新規体験の仮押さえ）
        var _td = ''; try { _td = String(tEvs[x].getDescription() || ''); } catch (eD) {}
        if (_td.indexOf('admin_hold') >= 0) continue;
        orphanTr.push(label(tSt) + ' ' + disp(nm) + '（' + tr.name + '）');
      }
    }
  }
  for (var y = 0; y < ledgerList.length; y++) {
    var L2 = ledger[ledgerList[y]];
    if (CAL_ORIGIN[L2.channel]) continue;          // カレンダー起点＝システムは✅を作らない（正常）
    if (!calSeen[ledgerList[y]]) continue;         // 施設calにも無いものは②で扱う（二重計上しない）
    if (!trSeen[ledgerList[y]]) missingTr.push(label(L2.dt) + ' ' + disp(L2.name) + '（' + L2.trainerName + '／channel=' + (L2.channel || '不明') + '）');
  }

  // ---- ② 台帳にあるのに施設calに予定が無い（原因の切り分け材料つき）----
  var missing = [];
  for (var m = 0; m < ledgerList.length; m++) {
    if (calSeen[ledgerList[m]]) continue;
    var L = ledger[ledgerList[m]];
    var sk = Utilities.formatDate(L.dt, tz, 'yyyyMMddHHmm');
    var near = slotAny[sk] ? ('同時刻の施設cal＝' + slotAny[sk].join(' / ')) : '同時刻の施設cal＝空';
    var trh = trAny[sk + '|' + L.trainerId];
    var trTxt = trh ? ('担当cal＝' + trh.join(' / ')) : '担当cal＝空';
    missing.push(label(L.dt) + ' ' + disp(L.name) + '（担当' + L.trainerName + '／channel=' + (L.channel || '不明') + '）\n        ' + near + '／' + trTxt);
  }

  function section(title, arr, note) {
    out.push('');
    out.push(title + '：' + arr.length + '件' + (arr.length ? '' : ' ✅'));
    for (var i = 0; i < Math.min(arr.length, 30); i++) out.push('   ・' + arr[i]);
    if (arr.length > 30) out.push('   …ほか' + (arr.length - 30) + '件');
    if (arr.length && note) out.push('   → ' + note);
  }
  section('① 施設calに予定があるのに台帳に無い【枠が売れない】', orphan, 'キャンセル/変更時の削除漏れの疑い。内容を確認のうえカレンダーから削除してください');
  section('② 台帳にあるのに施設calに予定が無い【二重予約のリスク】', missing, '別の顧客に同じ枠が売れてしまいます。カレンダーへ復元するか、台帳側を取消にしてください');
  section('③ トレーナーcalに✅が残っているが台帳に無い', orphanTr, 'トレーナーの画面上だけ埋まって見えます。削除してください');
  section('④ システム作成の予約なのに担当calに✅が無い', missingTr, 'トレーナーが予定を見落とします。担当カレンダーへ追加してください');
  out.push('');
  out.push('参考：仮押さえ(admin_hold) ' + hold + '件は正常（台帳に書かない仕様）');
  if (rental.length) out.push('参考：台帳に無いレンタル ' + rental.length + '件 ＝ 非会員の場所貸しなら正常（会員のレンタルなら未同期）');
  if (manual.length) {
    out.push('参考：手動作成（channel記録なし）' + manual.length + '件 ＝ Googleカレンダー直接編集の可能性。①とは区別しています');
    for (var mi = 0; mi < Math.min(manual.length, 10); mi++) out.push('   ・' + manual[mi]);
  }
  var txt = out.join('\n');
  Logger.log(txt);
  return { orphanB1: orphan, missingB1: missing, orphanTrainer: orphanTr, missingTrainer: missingTr, hold: hold, manual: manual, rental: rental };
}

// 突合を期間指定で回すラッパー（★GASエディタの実行ボタンは引数を渡せないため必要）。
//   既定90日先まで＝予約窓より先に入っている予約（同期の窓が広かった時期の取込）の整合も確認できる。
//   期間を変えたいときは下の daysAhead を書き換えて実行する。
function runOrphanCheck() {
  var daysAhead = 90;   // ← 何日先まで突合するか
  return debugOrphanEvents(daysAhead);
}

// ============================================================
// 消化ペースの把握（★読み取りのみ・送信しない）
//   月額は「月内に使い切れるか」、チケットは「期限までに使い切れるか」で、間に合わない会員を洗い出す。
//   使い切れない＝顧客は払った分を受け取れず、トレーナーは実施報酬を得られず、継続率も落ちる。
//   ※この関数は数字を出すだけ。誰にどう伝えるかは別途（トレーナー週次メール／顧客通知）。
//   pace = 残りを消化するために必要な「週あたり回数」。週2回を超えると現実的に厳しい＝要フォロー。
// ============================================================
// 月額の理想ペース＝契約回数を4週で割った「週あたり回数」。
//   月4回＝週1回／月8回＝週2回／月2回＝2週に1回。オーナー方針（2026-09-17）：
//   目的は「間に合わせる」ことではなく**均等に通う習慣をつくる**こと。月末に偏る消化を避ける。
//   月に週が5回ある月は、4週分のペースで通えば月末前に契約回数へ到達する＝自然に余裕が生まれる
//   （あるべき消化数を契約回数で頭打ちにすることで表現）。
//   戻り値 behind＝「今この時点で何回分の遅れか」。1回以上で要フォロー、2回以上で深刻。
function _lbMonthlyPace(quota, carryover, used, dayNow) {
  var q = Number(quota || 0), carry = Number(carryover || 0), u = Number(used || 0);
  if (q <= 0) return { weekly: 0, should: 0, behind: 0 };
  var weekly = q / 4;                                   // 週あたりの理想回数
  var weeksElapsed = Math.max(0, Number(dayNow || 0)) / 7;
  var should = Math.min(q + carry, weekly * weeksElapsed);   // あるべき消化数（契約回数＋繰越で頭打ち）
  var behind = Math.max(0, should - u);
  return { weekly: Math.round(weekly * 100) / 100, should: Math.round(should * 10) / 10, behind: Math.round(behind * 10) / 10 };
}
// チケットの最低ライン＝**月1回**（回数券の有効期限は「枚数＝ヶ月」で設計されているため）。
//   顧客ごとに目指すペースは違うので踏み込まず、「月1回ペースで期限までに使い切れるか」だけを見る。
//   needPerMonth > 1 ＝ 月1回では間に合わない＝失効の恐れあり。期限切れ後は残数がそのまま遅れ。
function _lbTicketPace(remaining, expireMs, nowMs) {
  var rem = Number(remaining || 0);
  if (rem <= 0) return { monthsLeft: null, needPerMonth: 0, behind: 0 };
  if (!expireMs) return { monthsLeft: null, needPerMonth: 0, behind: 0 };   // 期限なし＝失効しない
  var monthsLeft = (Number(expireMs) - Number(nowMs)) / (30.44 * 86400000);
  if (monthsLeft <= 0) return { monthsLeft: 0, needPerMonth: rem, behind: rem };
  return { monthsLeft: Math.round(monthsLeft * 10) / 10,
           needPerMonth: Math.round(rem / monthsLeft * 10) / 10,
           behind: Math.round(Math.max(0, rem - monthsLeft) * 10) / 10 };
}
//   freshContracts=true なら契約の記憶を捨てて最新を読む（診断用・数十秒かかる）。
//   画面から呼ぶときは false＝記憶を活かす（応答速度を優先。1時間以内の契約変更は次の更新で反映）。
function _lbCollectPace(freshContracts) {
  var tz = SETTINGS.TIMEZONE, now = new Date();
  if (freshContracts) { try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {} }
  var monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  var daysInMonth = monthEnd.getDate(), dayNow = now.getDate();
  var daysLeftInMonth = Math.max(0, daysInMonth - dayNow);
  var elapsedPct = Math.round(dayNow / daysInMonth * 100);

  var monthly = [], ticket = [], done = [], checked = 0, members = 0;
  //   ★支払い待ち（枠を超えて押さえた予約）を**この走査の中で**数える（2026-10-08）。
  //     別に走査を足すと、全会員の契約と予約をもう一度読むことになる
  //     （refreshPaceBoard は33名で60秒級・契約の全読込も実測59秒・Codex関門②）。
  //     home には既に overageCount がある。それを足すだけで済む。
  var pendingPay = { members: 0, sessions: 0, names: [] };
  var broken = [], noContract = [], typeCount = { monthly: 0, ticket: 0, both: 0 };
  //   ★自己修理 P1（§4-1）：残数を確定できない会員の**会員番号**を、氏名とは別の配列で持つ。
  //     要約（LB_HEALTH_STATUS）は氏名の配列（broken）からは作らない。ここで読んだ cid から直接組み立てる
  var brokenIds = [];
  var ticketDone = 0;
  //   ★会員ごとの _lbBuildHome は、顧客マスタ（電話・登録月）・棚卸し・予約台帳を**1人ごとに丸ごと読み直す**（1人7〜8回）。
  //     2026-11-29 の日次点検で、この段（会員データ）だけで 124.5 秒かかり、4分の打ち切りに当たった（版 2026-11-28a の LB_HEALTH_STEP）。
  //     残数の押し出し（_edgeHomeRows）が同じ _lbBuildHome を同じ包み（_edgeWithSheetCache＋_edgeWithResvCache）で回しており、
  //     本番で 150 秒 → 9.7 秒の実績がある。この走査は読み取りだけ（書き込みは呼び出し側の refreshPaceBoard が走査の後に行う）。
  //     包みが無い環境（検査の身代わり等）では今のまま読む
  function _paceCached(fn) {
    var inner = (typeof _edgeWithResvCache === 'function') ? function () { return _edgeWithResvCache(fn); } : fn;
    return (typeof _edgeWithSheetCache === 'function') ? _edgeWithSheetCache(inner) : inner();
  }
  _paceCached(function () {
  var mapSh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (mapSh && mapSh.getLastRow() > 1) {
    var mv = mapSh.getRange(2, 1, mapSh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < mv.length; i++) {
      if (String(mv[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
      var nm = String(mv[i][MAP_COL.NAME - 1] || ''); if (!nm) continue;
      var cid = String(mv[i][MAP_COL.CUSTOMER_ID - 1] || '');
      var tid = String(mv[i][MAP_COL.TRAINER_ID - 1] || '');   // 担当（週次レポートを担当別に配るのに使う）
      members++;
      var h; try { h = _lbBuildHome(cid, nm); } catch (e) { broken.push(nm); brokenIds.push(cid); continue; }
      if (h && h.reviewRequired) { broken.push(nm); brokenIds.push(cid); continue; }        // 残数を確定できない＝データ不備（debugDataHealthの担当）
      if (!h || !h.type) { noContract.push(nm); continue; }            // 契約が見つからない＝退会・契約切れ・氏名不一致
      checked++;
      //   支払い待ち：枠を超えて押さえた予約。異常ではなく、支払い確認後の
      //   チケット付与で相殺する運用（オーナー説明 2026-10-08）。
      //   ★ただし相殺しないまま月が終わると、1名でも未裁定で月全体が締まらない。
      var _ovN = Number((h && h.overageCount) || 0);
      if (_ovN > 0) {
        pendingPay.members++; pendingPay.sessions += _ovN;
        if (pendingPay.names.length < 20) pendingPay.names.push(nm + '(' + _ovN + '件)');
      }
      if (h.type === 'monthly') typeCount.monthly++;
      else if (h.type === 'ticket') typeCount.ticket++;
      else if (h.type === 'both') typeCount.both++;
      // 月額：今月の枠を月内に使い切れるか（繰越込みの残数を使う）
      if (h.type === 'monthly' || h.type === 'both') {
        var rem = (h.monthlyRemaining != null) ? Number(h.monthlyRemaining) : Math.max(0, Number(h.quota || 0) - Number(h.thisMonth || 0));
        var usedPct = (Number(h.quota || 0) + Number(h.carryover || 0)) > 0
          ? Math.round(Number(h.thisMonth || 0) / (Number(h.quota || 0) + Number(h.carryover || 0)) * 100) : 0;
        if (rem > 0) {
          var mp = _lbMonthlyPace(h.quota, h.carryover, h.thisMonth, dayNow);
          monthly.push({ name: nm, trainerId: tid, rem: rem, quota: Number(h.quota || 0), used: Number(h.thisMonth || 0),
            carry: Number(h.carryover || 0), usedPct: usedPct,
            weekly: mp.weekly, should: mp.should, behind: mp.behind });
        } else { done.push(nm + '（月額を消化済み）'); }
      }
      // チケット：有効期限までに使い切れるか
      if (h.type === 'ticket' || h.type === 'both') {
        var tRem = Number((h.type === 'ticket') ? h.remaining : h.ticketRemaining) || 0;
        var expMs = (h.type === 'ticket') ? h.expireMs : h.ticketExpireMs;
        if (tRem > 0) {
          var dLeft = expMs ? Math.ceil((Number(expMs) - now.getTime()) / 86400000) : null;
          var tp = _lbTicketPace(tRem, expMs, now.getTime());
          ticket.push({ name: nm, trainerId: tid, rem: tRem, daysLeft: dLeft,
            expire: expMs ? Utilities.formatDate(new Date(Number(expMs)), tz, 'M/d') : '期限なし',
            monthsLeft: tp.monthsLeft, needPerMonth: tp.needPerMonth, behind: tp.behind });
        } else { ticketDone++; }   // 使い切り済み（ここを数えないと合計が合わない）
      }
    }
  }
  });   // _paceCached（字下げは変えていない）
  // 遅れている順に並べる（均等ペースからの乖離が大きい順）
  monthly.sort(function (a, b) { return b.behind - a.behind; });
  ticket.sort(function (a, b) { return b.needPerMonth - a.needPerMonth; });
  return { month: { elapsedPct: elapsedPct, daysLeft: daysLeftInMonth, dayNow: dayNow, daysInMonth: daysInMonth },
           monthly: monthly, ticket: ticket, done: done.length, checked: checked,
           // 内訳（合計が合うように、会員数と行数を分けて持つ）
           members: members, typeCount: typeCount, monthlyDone: done.length, ticketDone: ticketDone,
           broken: broken, brokenIds: brokenIds, noContract: noContract,
           //   支払い待ち（枠を超えて押さえた予約）。この走査の中で数えた
           pendingPay: pendingPay };
}

// GASエディタから実行して全体を眺める（読み取りのみ・契約は最新を読む）
function debugConsumptionPace() {
  var tz = SETTINGS.TIMEZONE, now = new Date();
  var r = _lbCollectPace(true);
  var monthly = r.monthly, ticket = r.ticket, done = r.done, checked = r.checked;
  var out = ['=== 消化ペース ' + Utilities.formatDate(now, tz, 'yyyy/MM/dd') + '（読み取りのみ）==='];
  out.push('今月の経過：' + r.month.dayNow + '/' + r.month.daysInMonth + '日（' + r.month.elapsedPct + '%）／残り' + r.month.daysLeft + '日');
  var th = _lbPaceThresholds();
  function markM(behind) { return behind >= th.alert ? '🔴' : behind >= th.warn ? '⚠️' : '　'; }
  function markT(y) { return (y.daysLeft != null && y.daysLeft <= 30) ? '🔴' : (y.needPerMonth > 1 ? '⚠️' : '　'); }
  out.push('');
  out.push('【月額】残数がある会員：' + monthly.length + '名（遅れの大きい順）');
  for (var m = 0; m < monthly.length; m++) {
    var x = monthly[m];
    out.push('  ' + markM(x.behind) + ' ' + x.name + '様　月' + x.quota + '回（週' + x.weekly + '回ペース）' + (x.carry ? '＋繰越' + x.carry : '') +
      '／今月' + x.used + '回（本来' + x.should + '回）' + (x.behind > 0 ? '　→ ' + x.behind + '回分の遅れ' : '　→ 予定どおり') + '　残' + x.rem + '回');
  }
  out.push('');
  out.push('【チケット】残枚数がある会員：' + ticket.length + '名（月1回ペースで間に合わない順）');
  for (var t = 0; t < ticket.length; t++) {
    var y = ticket[t];
    out.push('  ' + markT(y) + ' ' + y.name + '様　残' + y.rem + '回／期限' + y.expire +
      (y.daysLeft != null ? '（あと' + y.daysLeft + '日）' : '（期限なし）') +
      (y.needPerMonth > 0 ? '　→ 月' + y.needPerMonth + '回ペースが必要' + (y.needPerMonth > 1 ? '（月1回では間に合いません）' : '') : ''));
  }
  out.push('');
  out.push('会員' + r.members + '名を集計：残数を算出できた' + checked + '名（月額' + r.typeCount.monthly + '／チケット' + r.typeCount.ticket + '／併用' + r.typeCount.both + '）');
  out.push('　今月の月額を使い切り：' + r.monthlyDone + '名／チケットを使い切り：' + r.ticketDone + '名');
  if (r.noContract.length) out.push('　契約が見つからない：' + r.noContract.length + '名（' + r.noContract.slice(0, 8).join(', ') + '）＝退会・契約切れなら正常');
  if (r.broken.length) out.push('　⚠️ 残数を確定できない：' + r.broken.length + '名（' + r.broken.slice(0, 8).join(', ') + '）→ debugDataHealth / runRemainingDebug で原因を特定してください');
  out.push('※月額＝均等ペース（月4回なら週1回）に対する遅れで判定。🔴' + th.alert + '回以上／⚠️' + th.warn + '回以上の遅れ');
  out.push('※チケット＝最低ライン月1回。🔴期限30日以内に残あり／⚠️月1回では間に合わない');
  var txt = out.join('\n');
  Logger.log(txt);
  return r;
}

// ============================================================
// 消化ペースのダッシュボード（LIFFのトレーナー管理画面から参照）
//   通知は流れて消えるが、画面はいつでも見られる。トレーナーは自分の担当だけ、
//   オーナー/管理者は全員を見る（越権防止と情報量の最適化を兼ねる）。
//   契約の記憶を活かして応答を優先（診断=debugConsumptionPaceは最新を読み直す）。
// ============================================================
// ★画面から全会員の残数を計算し直してはいけない（33名で60秒級＝LIFFの20秒制限を超える）。
//   集計は1日1回まとめて行い（refreshPaceBoard）、シートに書き出す。画面はそれを読むだけ＝一瞬。
//   「いつ時点の数字か」を必ず一緒に返す（古い数字を最新だと誤解させない）。
var LB_PACE_SHEET = 'pace_board';
// ★シートに日時を「文字列」で書いてもスプレッドシートが日付型に変換して保存するため、
//   読み戻すと "Thu Sep 17 2026 18:53:00 GMT+0900 (日本標準時)" になる。
//   **シートから読んだ日時を画面やメールに出すときは、必ずこの関数を通すこと。**
//   書き出し側でも先頭に ' を付けて文字列固定するが、既存データを救うため読む側でも吸収する。
// 日時を「9/25(金) 16:00」の形で返す。
//   ★Utilities.formatDate の 'E'/'EEE' はロケール依存で「Fri」と英語になるため使わない。
//     日本語の曜日は必ずこの関数（または同等の配列）を通す。
function _lbFmtWhenJa(d, withTime) {
  // instanceof は実行コンテキストが違うと false になる（検証環境など）。振る舞いで判定する。
  if (!d || typeof d.getTime !== 'function' || isNaN(d.getTime())) return '';
  var tz = SETTINGS.TIMEZONE;
  var w = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  return Utilities.formatDate(d, tz, 'M/d') + '(' + w + ')' + (withTime === false ? '' : ' ' + Utilities.formatDate(d, tz, 'HH:mm'));
}
// 「09/25(金) 16:00」の形（診断ログ用・月日ゼロ埋め）
function _lbFmtWhenJaPad(d) {
  if (!d || typeof d.getTime !== 'function' || isNaN(d.getTime())) return '';
  var tz = SETTINGS.TIMEZONE;
  var w = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  return Utilities.formatDate(d, tz, 'MM/dd') + '(' + w + ') ' + Utilities.formatDate(d, tz, 'HH:mm');
}
function _lbFmtSheetDate(v, fmt) {
  var f = fmt || 'yyyy/MM/dd HH:mm';
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, SETTINGS.TIMEZONE, f);
  var t = String(v == null ? '' : v).replace(/^'/, '');
  if (!t) return '';
  // 生のDate文字列（Thu Sep 17 2026 …）や ISO/スラッシュ日付が入っている行も整形して救う
  if (/GMT|^[A-Z][a-z]{2}\s[A-Z][a-z]{2}\s\d|^\d{4}[-/]\d{1,2}[-/]\d{1,2}T/.test(t)) {
    var d = new Date(t);
    if (!isNaN(d.getTime())) return Utilities.formatDate(d, SETTINGS.TIMEZONE, f);
  }
  return t;   // 既に「2026/09/17 18:53」等の表示用文字列ならそのまま
}
function _lbFmtExpireCell(v) { return _lbFmtSheetDate(v, 'M/d'); }
var LB_PACE_COLS = ['更新時刻', '種別', '担当', '氏名', '契約回数', '週ペース', '今月消化', '本来', '遅れ', '残', '期限', '期限まで日数', '必要月ペース', '判定'];

// 集計してシートへ書き出す（日次トリガー。GASエディタから手動実行も可）
function refreshPaceBoard() {
  var tz = SETTINGS.TIMEZONE, now = new Date();
  var r = _lbCollectPace(true);
  var th = _lbPaceThresholds();
  var stamp = Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm');
  var rows = [];
  var stampCell = "'" + stamp;   // 先頭の ' で文字列として固定（表示には出ない）
  for (var i = 0; i < r.monthly.length; i++) {
    var x = r.monthly[i];
    rows.push([stampCell, 'monthly', x.trainerId || '', x.name, x.quota, x.weekly, x.used, x.should, x.behind, x.rem, '', '', '',
      (x.behind >= th.alert ? 'alert' : (x.behind >= th.warn ? 'warn' : 'ok'))]);
  }
  for (var j = 0; j < r.ticket.length; j++) {
    var y = r.ticket[j];
    var urgent = (y.daysLeft != null && y.daysLeft <= 30);
    rows.push([stampCell, 'ticket', y.trainerId || '', y.name, '', '', '', '', y.behind, y.rem, "'" + y.expire,
      (y.daysLeft == null ? '' : y.daysLeft), y.needPerMonth, (urgent ? 'alert' : (y.needPerMonth > 1 ? 'warn' : 'ok'))]);
  }
  var ss = _lbSs();
  var sh = ss.getSheetByName(LB_PACE_SHEET);
  if (!sh) { sh = ss.insertSheet(LB_PACE_SHEET); }
  sh.clear();
  sh.getRange(1, 1, 1, LB_PACE_COLS.length).setValues([LB_PACE_COLS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (rows.length) sh.getRange(2, 1, rows.length, LB_PACE_COLS.length).setValues(rows);
  // 月の進み具合と全体件数はA1メモとして別行に持たず、プロパティに保存（画面の説明文に使う）
  try {
    PropertiesService.getScriptProperties().setProperty('LB_PACE_META', JSON.stringify({
      stamp: stamp, dayNow: r.month.dayNow, daysInMonth: r.month.daysInMonth,
      elapsedPct: r.month.elapsedPct, daysLeft: r.month.daysLeft, checked: r.checked, done: r.done,
      members: r.members, typeCount: r.typeCount, monthlyDone: r.monthlyDone, ticketDone: r.ticketDone,
      brokenCount: r.broken.length, brokenNames: r.broken.slice(0, 20),
      //   自己修理 P1：会員番号（氏名とは別。要約はこちらだけを使う）
      brokenIds: (r.brokenIds || []).slice(0, 20),
      noContractCount: r.noContract.length, noContractNames: r.noContract.slice(0, 20),
      //   支払い待ち（枠を超えて押さえた予約）。日次点検がここから読む＝走査は1回だけ
      pendingPayMembers: (r.pendingPay || {}).members || 0,
      pendingPaySessions: (r.pendingPay || {}).sessions || 0,
      pendingPayNames: (r.pendingPay || {}).names || []
    }));
  } catch (e) { Logger.log('pace metaの保存に失敗: ' + e.message); }
  Logger.log('refreshPaceBoard: ' + rows.length + '行を書き出し（' + stamp + '）');
  return { rows: rows.length, stamp: stamp, checked: r.checked };
}

// ============================================================
// 消化ペースのダッシュボード（LIFFのトレーナー管理画面から参照）
//   ★書き出し済みのシートを読むだけ＝応答は一瞬。再計算はしない。
//   トレーナーは自分の担当だけ、オーナー/管理者は全員（越権防止と情報量の最適化）。
// ============================================================
function getPaceBoard(lineUserId) {
  var tr = requireTrainer(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナーのみ利用できます。' };
  var isOwner = _lbIsOwnerRole(tr);
  var sh = _lbSheet(LB_PACE_SHEET);
  if (!sh || sh.getLastRow() < 2) {
    return { success: true, isOwner: isOwner, trainerName: tr.name, stale: true, stamp: '',
             month: null, monthly: [], ticket: [], checked: 0, done: 0,
             message: '集計がまだありません。オーナーに集計の実行（refreshPaceBoard）をご依頼ください。' };
  }
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, LB_PACE_COLS.length).getValues();
  var monthly = [], ticket = [], stamp = '';
  for (var i = 0; i < v.length; i++) {
    var row = v[i];
    stamp = _lbFmtSheetDate(row[0]) || stamp;
    if (!isOwner && String(row[2] || '') !== String(tr.trainerId)) continue;   // 自分の担当だけ
    if (String(row[1]) === 'monthly') {
      monthly.push({ name: String(row[3]), quota: Number(row[4] || 0), weekly: Number(row[5] || 0),
        used: Number(row[6] || 0), should: Number(row[7] || 0), behind: Number(row[8] || 0),
        rem: Number(row[9] || 0), level: String(row[13] || 'ok') });
    } else {
      ticket.push({ name: String(row[3]), rem: Number(row[9] || 0), expire: _lbFmtExpireCell(row[10]),
        daysLeft: (row[11] === '' ? null : Number(row[11])), needPerMonth: Number(row[12] || 0),
        level: String(row[13] || 'ok') });
    }
  }
  monthly.sort(function (a, b) { return b.behind - a.behind; });
  ticket.sort(function (a, b) { return b.needPerMonth - a.needPerMonth; });
  var meta = {}; try { meta = JSON.parse(_lbProp('LB_PACE_META') || '{}'); } catch (e) { meta = {}; }
  return { success: true, isOwner: isOwner, trainerName: tr.name, stamp: stamp || meta.stamp || '',
           month: (meta.dayNow ? { dayNow: meta.dayNow, daysInMonth: meta.daysInMonth, elapsedPct: meta.elapsedPct, daysLeft: meta.daysLeft } : null),
           monthly: monthly, ticket: ticket, checked: Number(meta.checked || 0), done: Number(meta.done || 0),
           // 内訳（合計が合うように会員数と行数を分けて返す）。集計できなかった方はオーナーにだけ知らせる。
           stats: { members: Number(meta.members || 0), typeCount: meta.typeCount || null,
                    monthlyDone: Number(meta.monthlyDone || 0), ticketDone: Number(meta.ticketDone || 0),
                    brokenCount: Number(meta.brokenCount || 0), noContractCount: Number(meta.noContractCount || 0),
                    brokenNames: (isOwner ? (meta.brokenNames || []) : []),
                    noContractNames: (isOwner ? (meta.noContractNames || []) : []) },
           thresholds: _lbPaceThresholds() };
}

// 点検結果をダッシュボードへ（★オーナー限定＝他担当の顧客名や全体の不備を一般トレーナーに見せない）
//   書き出し済みの health_status を読むだけ＝一瞬。点検そのものは1日1回だけ走る。
function getHealthBoard(lineUserId) {
  var tr = requireTrainer(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナーのみ利用できます。' };
  if (!_lbIsOwnerRole(tr)) return { success: false, code: 'OWNER_ONLY', message: 'この画面はオーナーのみ閲覧できます。' };
  var sh = _lbSheet(LB_HEALTH_SHEET);
  if (!sh || sh.getLastRow() < 2) {
    return { success: true, stamp: '', issues: [], message: '点検の記録がまだありません。dailyHealthCheck を1回実行してください。' };
  }
  var last = Math.min(sh.getLastRow() - 1, 60);   // 直近分だけ読む（履歴は全部シートに残る）
  var v = sh.getRange(2, 1, last, LB_HEALTH_COLS.length).getValues();
  var stamp = _lbFmtSheetDate(v[0][0]), issues = [];
  for (var i = 0; i < v.length; i++) {
    if (_lbFmtSheetDate(v[i][0]) !== stamp) break;   // 最新の点検分だけを返す
    if (String(v[i][2]) === 'ok') continue;
    issues.push({ area: String(v[i][1]), severity: String(v[i][2]), count: Number(v[i][3] || 0), detail: String(v[i][4] || '') });
  }
  // ★ high の重みは 0。|| を使うと 0 が falsy と判定されて最後尾に落ちる（実際に落ちていた）。
  var order = { high: 0, warn: 1, info: 2 };
  function rank(sev) { var v = order[sev]; return (v === undefined) ? 9 : v; }
  issues.sort(function (a, b) { return rank(a.severity) - rank(b.severity); });
  return { success: true, stamp: stamp, issues: issues,
           counts: { high: issues.filter(function (x) { return x.severity === 'high'; }).length,
                     warn: issues.filter(function (x) { return x.severity === 'warn'; }).length,
                     info: issues.filter(function (x) { return x.severity === 'info'; }).length } };
}

// ============================================================
// 契約（顧客マスタ）の修正を会員の表示へ即時反映する
//   契約フォームは重い読み込みのため1時間キャッシュしている。修正しても既定では
//   最大1時間反映されない。店頭で直した直後に「残数が違う」と言われないよう、
//   キャッシュを捨てて読み直す入口を用意する（GASエディタ／トレーナー画面の両方から）。
//   ★残数そのものは保存していない＝契約を読み直せば即座に正しくなる。
// ============================================================
//   ★画面から呼ぶ経路で契約を読み直してはいけない（実測59秒＝LIFFの20秒制限を超える）。
//     キャッシュを捨てるのは一瞬。読み直しは1秒後のトリガーに逃がし、裏で温める。
function refreshContractCache(warmNow) {
  try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {}
  var sh = _lbContractSheet();
  var rows = (sh && sh.getLastRow() > 1) ? (sh.getLastRow() - 1) : 0;
  if (warmNow) {
    try { _lbFindContract('__warmup__'); } catch (e) {}   // GASエディタから実行するとき用（時間がかかってよい）
  }
  Logger.log('契約情報を読み直しました（' + rows + '件）。会員の残数表示に即時反映されます。');
  return { success: true, rows: rows };
}

// ============================================================
// 予約台帳の line_user_id（D列）を会員情報から埋め直す（★dryRun既定）
//   症状：トレーナー画面には予約が出るのに、本人のマイ予約に出ない。
//   原因：D列が空 or 古いまま。本人未登録の時点で同期された予約や、二重登録の統合で発生する。
//   customer_id（C列）は正しいので、そこから会員のLINE IDを引いて埋める。
//   ※ customer_line_map に verified で存在する会員だけを対象にする（勝手な推測はしない）。
// ============================================================
function repairReservationLineIds(dryRun) {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh || sh.getLastRow() < 2) { Logger.log('line_reservations が空です'); return { fixed: 0 }; }
  // customerId → lineUserId（verifiedのみ）
  var cid2lu = {};
  var map = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (map && map.getLastRow() > 1) {
    var mv = map.getRange(2, 1, map.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < mv.length; i++) {
      if (String(mv[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
      var c = String(mv[i][MAP_COL.CUSTOMER_ID - 1] || ''), l = String(mv[i][MAP_COL.LINE_USER_ID - 1] || '');
      if (c && l) cid2lu[c] = l;
    }
  }
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
  var targets = [];
  for (var j = 0; j < v.length; j++) {
    var cid = String(v[j][2] || ''), lu = String(v[j][3] || '');
    if (!cid || !cid2lu[cid]) continue;
    if (lu === cid2lu[cid]) continue;        // 既に正しい
    targets.push({ row: j + 2, name: String(v[j][1]), when: _lbFmtSheetDate(v[j][0], 'M/d HH:mm'),
                   from: (lu || '(空)'), to: cid2lu[cid] });
  }
  Logger.log('=== 予約のLINE ID修復' + (dryRun === false ? '（実行）' : '（DRYRUN・変更なし）') + ' ===');
  Logger.log('対象 ' + targets.length + '行');
  for (var k = 0; k < Math.min(targets.length, 30); k++) {
    var t = targets[k];
    Logger.log('  行' + t.row + '：' + t.name + ' ' + t.when + '　' + t.from + ' → ' + t.to);
  }
  if (targets.length > 30) Logger.log('  …ほか' + (targets.length - 30) + '行');
  if (dryRun !== false) { Logger.log('→ 問題なければ runRepairReservationLineIds() を実行してください。'); return { dryRun: true, would: targets.length }; }
  for (var m = 0; m < targets.length; m++) sh.getRange(targets[m].row, 4).setValue(targets[m].to);
  Logger.log('✅ ' + targets.length + '行を修復しました。お客様のマイ予約に反映されます。');
  return { dryRun: false, fixed: targets.length };
}
function runRepairReservationLineIdsDryRun() { return repairReservationLineIds(true); }
function runRepairReservationLineIds() { return repairReservationLineIds(false); }

// 会員登録の直後にカレンダー同期を走らせる（オーナー方針 2026-09-18）。
//   登録した瞬間は、カレンダーにある既存予約がまだ台帳に取り込まれていない＝
//   「登録したのにマイ予約が空」になる。定期同期(6時間毎)を待たせない。
//   ★同期は数十秒かかる＝画面から直接呼べない（LIFFは20秒で切れる）。
//     1秒後の一回限りトリガーに逃がし、裏で走らせる。トリガーは実行後に自分を消す。
function _lbCleanSyncTriggers() {
  try {
    var ts = ScriptApp.getProjectTriggers();
    for (var i = 0; i < ts.length; i++) {
      if (ts[i].getHandlerFunction() === '_lbSyncAfterRegister') ScriptApp.deleteTrigger(ts[i]);
    }
  } catch (e) { Logger.log('登録後同期トリガーの掃除に失敗: ' + e.message); }
}
function _lbSyncAfterRegister() {
  try { dailySync(); } catch (e) { Logger.log('登録後の同期に失敗（次の定期同期で取り込まれます）: ' + e.message); }
  _lbCleanSyncTriggers();   // 役目を終えたら自分を消す
}
function _lbScheduleSyncAfterRegister() {
  try {
    _lbCleanSyncTriggers();   // 同時刻に複数人が登録しても1本にまとめる（同期は全件走査なので1回で足りる）
    ScriptApp.newTrigger('_lbSyncAfterRegister').timeBased().after(1000).create();
    return true;
  } catch (e) { Logger.log('登録後同期の予約に失敗（定期同期で取り込まれます）: ' + e.message); _lbNoteTriggerFail('syncAfterRegister', e); return false; }
}

// 契約の読み込みを「1秒後の一回限りトリガー」に逃がす。画面を待たせずに裏で温める。
//   トリガーは実行後に自分で消す（上限20件に溜めない）。作成に失敗しても実害はない
//   （次に会員が開いたときに読み込まれるだけ）。
function _lbCleanWarmTriggers() {
  try {
    var ts = ScriptApp.getProjectTriggers();
    for (var i = 0; i < ts.length; i++) {
      if (ts[i].getHandlerFunction() === '_lbWarmContract') ScriptApp.deleteTrigger(ts[i]);
    }
  } catch (e) { Logger.log('温めトリガーの掃除に失敗: ' + e.message); }
}
function _lbWarmContract() {
  try { _lbFindContract('__warmup__'); } catch (e) { Logger.log('契約の温め直しに失敗: ' + e.message); }
  _lbCleanWarmTriggers();   // 役目を終えたら自分を消す
}
function _lbScheduleContractWarm() {
  try {
    _lbCleanWarmTriggers();   // 重複を作らない
    ScriptApp.newTrigger('_lbWarmContract').timeBased().after(1000).create();
    return true;
  } catch (e) { Logger.log('温め直しの予約に失敗（次のアクセスで読み込まれます）: ' + e.message); _lbNoteTriggerFail('contractWarm', e); return false; }
}

// GASエディタから実行するとき用（読み直しまで行う。数十秒かかる）
function runRefreshContract() { return refreshContractCache(true); }

// トレーナー管理画面から実行（オーナー／トレーナーのどちらでも可＝店頭ですぐ直せるように）
//   ここでは**読み直さない**＝即座に返す。読み込みは裏のトリガーが引き受ける。
function refreshContractForApp(lineUserId) {
  var tr = requireTrainer(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナーのみ利用できます。' };
  var r = refreshContractCache(false);
  var warmed = _lbScheduleContractWarm();
  return { success: true, rows: r.rows, warmScheduled: warmed,
           message: '契約情報を読み直しました（' + r.rows + '件）。お客様の画面にも最新の残数が表示されます。'
                  + (warmed ? '\n（数十秒後から表示が速くなります）' : '') };
}

// ============================================================
// 翌月の空き枠の見張り（設計57・2026-11-25）
//   ★25日以降（予約できる最終日 _lbBookingHorizonEnd が翌月末に伸びた後）に、翌月の空き枠が開いているかを日次点検で見る。
//     翌月の出勤の入れ忘れ・出勤はあるのに枠ができない、を翌朝に気づけるようにする（オーナー 2026-11-25）。
//   ★読み方（関門② 再審の CEO 判断：書き直しの途中が見えるシートは読まない＝状態の置き場所を変える）
//     顧客へ出す枠を作るのと同じ計算 buildAvailableSlots（コード.js・カレンダーを読んで枠を返すだけ。
//     キャッシュ・公開シート・Script Properties への書き込みは呼び出し側 buildAndCacheSlots にある）を、
//     翌月の範囲だけで日次点検の中から呼び、その場で顧客向けの枠のある日を数える。
//     出勤は同じ呼び出しが読んだもの（LB_SLOTS_READ_LOCAL）を使い回す＝カレンダーを二重に読まない。
//   ★倒れる向き：顧客向けトレーナーのカレンダーが1本でも読めない・日次点検の時間が足りない → 「0日」と言わず
//     next_month_slots_unknown。24日までは何も読まない。新しいトリガー・op・Property は足さない。
//   ★出すのは日数とトレーナーの記号（A/B/C）だけ。氏名・予定名を出さない。
//   START_LIMIT_MS：点検の経過がこれ未満のときだけ数え始める。カレンダーの読みは同期で途中で止められないため、
//   見込み（5〜30秒）に対し6分の制限まで3分の余裕を残す（関門② 再審）
var LB_NMO = { START_LIMIT_MS: 3 * 60000, PRE_MS: 3 * 3600000 };
//   翌月が予約できる範囲に入っていれば、翌月の {from, to, key} を返す（入っていなければ null）。判定は _lbBookingHorizonEnd と同じ式
function _lbNextMonthRange(now) {
  var hz = _lbBookingHorizonEnd(now);
  if (hz.getFullYear() === now.getFullYear() && hz.getMonth() === now.getMonth()) return null;
  var from = new Date(hz.getFullYear(), hz.getMonth(), 1, 0, 0, 0);
  return { from: from, to: hz, key: Utilities.formatDate(from, SETTINGS.TIMEZONE, 'yyyy-MM') };
}
//   枠の計算（buildAvailableSlots）を翌月だけで呼ぶ。書き込みはしない（buildAndCacheSlots・writeToSpreadsheet を呼ばない）。
//   「いま」を翌月1日の3時間前に置く：地平がちょうど翌月末になり（その日は25日以降）、翌月1日の午前枠（前日22時締め）も締め切り前のまま数えられる。
//   その3時間ぶん（前月末の夜）の枠は呼ぶ側が翌月の範囲で捨てる
function _lbNextMonthOpenRead(rg) {
  LB_SLOTS_READ_LOCAL = null;
  var slots = buildAvailableSlots(null, rg.from.getTime() - LB_NMO.PRE_MS);
  var rd = LB_SLOTS_READ_LOCAL || { shifts: {}, unread: null };
  var out = { slots: (slots || []).map(function (x) { return [x.startISO, x.trainerId]; }), shifts: {} };
  for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) {
    var id = String(CALENDAR_IDS.TRAINERS[t].id);
    //   読めなかった（または読んだ記録が無い）トレーナーは null＝数えない（0日とは言わない）
    if (!rd.unread || rd.unread.indexOf(id) >= 0 || !rd.shifts[id]) { out.shifts[id] = null; continue; }
    out.shifts[id] = rd.shifts[id].map(function (sh) { return sh.start.getTime(); });
  }
  return out;
}
//   点検の本体。返すのは null（24日まで）か {kind: 'unknown'|'none'|'open', count, detail, safe}。key は日次点検の add で付ける
//   hcElapsedMs … 日次点検がここまでに使った時間（3分以上なら読まない）。readFn は検査で差し替える
function lbNextMonthOpenCheck(nowMs, hcElapsedMs, readFn) {
  var now = new Date(nowMs), rg = _lbNextMonthRange(now);
  if (!rg) return null;   // 24日まで：翌月はまだ予約できる範囲にない＝読まない
  var tz = SETTINGS.TIMEZONE, mo = Number(rg.key.slice(5)) + '月';
  function unknown(why, msg) {
    return { kind: 'unknown', count: 1, safe: { facts: [why] },
             detail: mo + 'の空き枠が開いているか判定できません（' + msg + '）。0日とは言っていません。' };
  }
  if (!(Number(hcElapsedMs || 0) < LB_NMO.START_LIMIT_MS)) return unknown('no_time', '日次点検の経過が3分以上で、数え始めない');
  var _t0 = Date.now();
  var r = (readFn || _lbNextMonthOpenRead)(rg);
  var took = '・数えるのに' + Math.round((Date.now() - _t0) / 1000) + '秒';   // ★かかった時間を残す（次の25日に見積りを確かめる）
  var hidden = {};
  for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) if (CALENDAR_IDS.TRAINERS[t].hidden) hidden[String(CALENDAR_IDS.TRAINERS[t].id)] = true;
  var fromMs = rg.from.getTime(), toMs = rg.to.getTime();
  function dayOf(ms) { return Utilities.formatDate(new Date(ms), tz, 'yyyy-MM-dd'); }
  var allDays = {}, pubDays = {};
  for (var i = 0; i < r.slots.length; i++) {
    var ms = new Date(String(r.slots[i][0] || '')).getTime();
    if (!isFinite(ms) || ms < fromMs || ms > toMs) continue;
    var d = dayOf(ms);
    allDays[d] = true;
    if (!hidden[String(r.slots[i][1] || '')]) pubDays[d] = true;
  }
  var shiftAny = {}, perTr = [], unread = [], pubUnread = [];
  for (var u = 0; u < CALENDAR_IDS.TRAINERS.length; u++) {
    var id = String(CALENDAR_IDS.TRAINERS[u].id), list = (r.shifts || {})[id];
    if (list == null) { unread.push(id); if (!hidden[id]) pubUnread.push(id); continue; }
    var mine = {};
    for (var k = 0; k < list.length; k++) {
      var s = Number(list[k]);
      if (!isFinite(s) || s < fromMs || s > toMs) continue;
      mine[dayOf(s)] = true; shiftAny[dayOf(s)] = true;
    }
    perTr.push(id + (hidden[id] ? '(非表示)' : '') + ':' + Object.keys(mine).length);
  }
  var nAll = Object.keys(allDays).length, nPub = Object.keys(pubDays).length, nShift = Object.keys(shiftAny).length;
  var facts = 'トレーナーに出勤のある日 ' + nShift + '日（' + perTr.join('・') + (unread.length ? '・読めない ' + unread.join('/') : '') + '）'
    + '・枠のある日 全体 ' + nAll + '日／顧客向け ' + nPub + '日' + took;
  if (nPub === 0 && pubUnread.length) {
    //   ★顧客向けトレーナーのカレンダーが1本でも読めなければ、原因（出勤なし／枠なし）を確定できない＝0日と言わない（関門②）
    return unknown('cal_unreadable', '顧客向けトレーナーのカレンダーが読めない ' + pubUnread.join('/') + '・' + facts);
  }
  if (nPub === 0) {
    return { kind: 'none', count: 1, safe: { facts: [nShift === 0 ? 'no_shift' : 'not_covered'] },
             detail: mo + 'に顧客が予約できる空き枠のある日が0日です。' + facts + '。'
               + (nShift === 0 ? '翌月の出勤がカレンダーに入っていない見込み。' : '出勤はあるのに枠が無い＝出勤の予定名・予約やブロックで埋まっていないかを確かめてください。') };
  }
  return { kind: 'open', count: nPub, detail: mo + 'の空き枠：' + facts };
}

// ============================================================
// 毎日の健康チェック（★問題の発見を人の申告に頼らない）
//   顧客やトレーナーが「予約できない」「残数が違う」と気づいて報告してくる前に、
//   こちらが先に把握して直すための仕組み。会員・予約・カレンダー・通知を1回でまとめて点検し、
//   結果を health_status シートへ蓄積する（推移が見える）。
//   ★通知は「前回より悪化したとき」だけ。同じ問題を毎日送ると読まれなくなり、
//     本当に新しい問題が埋もれる。件数が減った/横ばいなら静かにしている。
//   トリガーは setupLineTriggers（毎日 6:30＝ペース集計の直後）。
// ============================================================
// ★日次点検の版の印（2026-10-08）。
//   点検の内容を直したのに結果が変わらないとき、「反映されていない」のか
//   「本当に変わらない」のかを見分けられないと切り分けられない。
//   実際に 2026-10-08、反映が止まっているのに前日と同じ出力で気づけなかった。
//   **直したらここを上げる。**
var LB_HEALTH_BUILD = '2026-12-22a 設計113 直し1 日次点検の段「タスク」に前日の skipped(scope)（範囲の外の人宛てで送らなかった LINE の数）／前版 2026-12-21r 合流（設計82 §14＋改訂2 担当替え・設計112b 空き枠の写しの見張り）：設計82 改訂2 未登録客の枠（admin_hold）の担当を替える（line_reassignTrainer の holdEventId・台帳を書かない・B1 の予定は ID のまま題の姓と説明欄・2人の担当のカレンダー・通常／モニターだけ・取り込み済みは断る）・listAdminSlots に trainerId・別のスイッチ LB_REASSIGN_HOLD（既定 off・lbReassignHoldSetOwner/On/Off）・S3 の R（正本が D1 の間は断る）・ロックの保持は op reassign で数える（設計112）・§14 の日次の直し _lbRaFixOne も R に配線・題を書いた後に失敗したら題も元へ（_lbRaRestoreTitle）＋設計82 §14 担当替えの守り（知らせは宛先ごとに送れたかを見て NOTIFY_FAIL に残す・元の担当の予定の残りと B1 の説明欄は LB_REASSIGN_FIX に積み日次点検の段「担当替え」がロックの中で照合して直す・B1 は題と説明欄を読み直して確かめる・ロックの中でも開始前を確かめる・lbReassignFixClear）＋設計112b 日次点検に slots_push_fail・slots_tick_low・slots_push_stale（空き枠の写しの結果の内訳・10分の回の数・いまの古さ）／前版 2026-12-21m 設計113 日次点検に段「タスク」（lbTaskHubDailyCheck・?taskhub=1・taskhub_warn／taskhub_check_fail）／前版 2026-12-21k 設計112 写しの見送りを黙らせない：日次点検に push_lock_skip・push_roles_stale／never・light_run_long・write_lock_hold_long、書き込みの ScriptLock の保持の長さを op ごとに（_lbWlHoldWrap・S3 の _lbResvGate を含む）／前版 2026-12-18b 設計105 S3 予約の正本の切り替えの GAS 側（W の配線・reserve_many・拾い役 _lbS3Pickup・opId・LB_RESV_D1_READY=true。LB_RESV_MODE 未設定なら ledger のまま）／前版 2026-12-16a 設計90 §15 招待の確定の知らせを宛先ごとに最大1回（trial_notices の c_cust／c_staff.<id>／c_group を送る前に置く・lbTrialConfirmRetry が見回りの末尾で送り直す・日次点検 trial_confirm_stuck）／前版 2026-12-15c 設計108 友だちの関門（LineBooking.js 末尾・既定 off＝LB_FRIEND_GATE・lbFriendGateSetLog/On/Off・lbFriendGateReport）／前版 2026-12-15b 設計90 改訂8 見送りの理由を複数（decline_reason にカンマ区切り）・［その他］のときだけひとこと reason_note（シートだけ・D1 に送らない）・段3 lbTrialInviteSetOwner（list:A）／lbTrialInviteSetOwnerOki（list:A,C）／前版 2026-12-15a 設計90 段3 招待を沖さん（C）だけに開く lbTrialInviteSetOki（引数なしでエディタから押せる・中身は lbTrialInviteSetList の C）／前版 2026-12-12a 設計92 ライトコース（30分・既定オフ LB_LIGHT_COURSE・台帳16列目 session_min）／2026-12-11a 設計100 キャンセルを速くする（LB_PUSH_YIELD 押し出しが段ごとにロックを放す・残数の計算はロックの外／LB_CXL_FAST 取消の掃除は日次・openById の使い回し／LB_CXL_SLOT_DEFER その枠のトレーナー宛も後ろへ・どれも既定 off）／前版 2026-12-10a 設計82 予約の担当だけを替える（line_reassignTrainer・既定 off＝LB_REASSIGN・lbReassignSetOwner/On/Off）／前版 2026-12-08b 設計92 体験の表示は開始＋75分（LINE の確定・変更・前日・スタッフ通知・招待の知らせ・メールの所要時間・モニターは60分のまま・押さえる90分は変えない）／前版 2026-12-08a トリガーの本数の見張り trigger_near_limit は19本以上で鳴らす（普段の18本では鳴らさない・自己修理の上限18本は今のまま）（main の 2026-12-07c の上に載せ直し）／前版 2026-12-07c 日次点検に段「体験の記録」（設計90：掃除の鮮度・期限切れの残り・直し中・知らせの遅れと stuck・締めた月の来なかった体験・D1 の表の形）／前版 2026-12-07b 日次点検に段「数値」（設計84：開いた数・倒れた数・件数の鮮度・答え合わせの差・書き込みの上限・統計の失敗・中継の失敗）（main の 2026-12-07a と合流）／前版 2026-12-07a 設計88 契約の再開・新規登録を15分以内に active に（pushToEdgeLight の先頭・上げるだけ）・空き枠のお知らせの送った回をオーナーへ／前版 2026-12-06a 設計86 予約の確定・変更・前日リマインドの時間の範囲を「終了−5分」で見せる（13:00〜13:55・押さえる60分は変えない・体験の契約の会員は今のまま）／前版 2026-12-04a 日次点検に「支払いの写し」の1行（送った・印だけ・PAY off・失敗の数・PAY off でないのに0回なら warn・設計75 §16）／前版 2026-11-29a 重い2段を軽く：会員データの走査をシートの読み込み1回に（_edgeWithSheetCache＋_edgeWithResvCache）・予約データは点検で使わない②（全会員の残数）を飛ばす・カレンダーは予定の題と開始を1件1回／前版 2026-11-28a 時間の上限：開始から4分で次の段に入らず打ち切り（health_partial・記録とメールだけ・DONE と要約は書かない）・段ごとの経過を全部 LB_HEALTH_STEP に・印を取るロックが混んでいれば6回試す（借りる印は35分のまま）・Nudge の判定は同じ実行の段の記録だけ（[check_id]）／2026-11-27a 保全部隊：要約（点検と修理の完走の後）・心拍（pushToEdgeLight・1時間に1回）を Worker へ・部隊の報告を固定の文で LINE（失敗はメール）・見張り squad_quiet／squad_check_fail・lbHealStatusObject（状態の読み取りを1か所に）／2026-11-26a 設計37 改訂5：空き枠のお知らせの見張り vacancy_stale・webhook の vac= postback・_lbPushOnce に messages／2026-11-25d 設計57 関門② 再審2：数え始めるのは点検の経過3分未満だけ・かかった秒数を詳細に残す／2026-11-25c 設計57 関門② 再審：公開シートを読まず、枠の計算 buildAvailableSlots を翌月だけで呼んで数える（書き直しとの競合・正常な0枠の取り違えを無くす）／2026-11-25b 設計57 関門②：公開シートの書き直し中（meta の前後・0行）と顧客向けトレーナーのカレンダーが読めないときは unknown／2026-11-25a 設計57：25日以降に翌月の空き枠のある日を数える（next_month_slots_none／判定できなければ next_month_slots_unknown・出勤のある日数も出す）／2026-11-24c 設計54 S1a：書き込みの比較（ws_*）・booking_metrics の保護の見張りと解除（metrics_*）／2026-11-24b 自己修理 P1：保存の失敗は SaveNote の印の確認でも SKIP に数える・壊れた未来の DONE で失敗を解除しない・見張りの段の失敗を selfheal_watch_fail で出す／空の incidents タブは印を確かめて見出しを書いて使う（header_repaired）・保存できなかった理由を LB_HEALTH_SAVE_LAST に残し翌日の点検が heal_save_fail で悪化メールに載せる・作業依頼 remaining {healStatus}／自己修理 P1：副作用の直前は延長できたときだけ通す（busy は3回試す・段の進行だけ残り5分で続ける）・完走後の通知の見送りは deferred_lease で数えない／印を失ったら以降の副作用をしない（ok/busy/lost）・修理の予算（うながしの残り）・作った後の上限超え／点検と修理は同時に1本だけ（借りる印）・氏名を外した要約と案件台帳・完走の印 LB_HEALTH_DONE・lbSelfHeal（lbNudgeDaily の最後に相乗り・練習が既定・トリガーを足すだけ18本以下／cancel_notes の見出し）・宛先は owner かつ active';
var LB_HEALTH_SHEET = 'health_status';
var LB_HEALTH_COLS = ['点検時刻', '区分', '重大度', '件数', '内容'];

function dailyHealthCheck(dryRunArg) {
  //   ★★時間主導のトリガーは**第1引数にイベントオブジェクトを渡す**（2026-10-11）。
  //
  //     この関数は `dailyHealthCheck(dryRun)` という形だったので、
  //     トリガーから呼ばれると dryRun にイベントオブジェクトが入り、
  //     オブジェクトは真なので **dryRun が常に真**になっていた。
  //     結果：`if (!dryRun)` の中が一度も実行されず、
  //       ・最後に走った時刻を残さない（LB_HEALTH_LAST）
  //       ・どこまで進んだかを残さない（LB_HEALTH_STEP）
  //       ・★悪化してもメールを送らない
  //     ＝**点検が一度も機能していなかった。** しかも「悪化したときだけ鳴る」作りなので
  //       沈黙が正常と区別できず、誰も気づけなかった。
  //
  //   ★`=== true` にする。手で dry-run したいときだけ true を渡す。
  //     それ以外（undefined・イベントオブジェクト）は**本番の実行**として扱う。
  var dryRun = (dryRunArg === true);
  //   ★時間の上限の数え始め＝関数の入口（印を取るまでの待ちも数える・2026-11-28）
  var _hcStart = Date.now();
  //   ★自己修理 P1（§2-1・I-H20・I-H28）：点検と修理は同時に1本だけ。手で回す dry-run も同じ印を取る
  //     （dry-run も refreshPaceBoard でシートを書く＝読み取り専用ではない）。取れなければ何もしない。
  //     ScriptLock は印を取る・延ばす・放す瞬間だけ持つ（予約・振替と同じロック＝長く持つと顧客が待つ）
  var _hcEntry = dryRun ? 'check_dry' : 'check';
  var _hcLease = _lbLeaseAcquire(_hcEntry, LB_HEAL.ACQ_TRIES);   // ★混んでいれば数回試す（2026-11-28・11/27 は1回で見送り）
  if (!_hcLease.ok) {
    _lbHealthSkipNote(_hcEntry, _hcLease.why);
    Logger.log('dailyHealthCheck: 見送り（' + _hcLease.why + '）。点検か修理が走っています');
    return { stamp: '', skipped: _hcLease.why, issues: [], worsened: 0, notified: false };
  }
  try {   // ★finally で印を放す（自分の印のときだけ）。本体の字下げは変えていない
  var tz = SETTINGS.TIMEZONE, now = new Date();
  var stamp = Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm');
  var issues = [];   // { key, area, severity, count, detail, safe, stage }
  //   ★check_id＝開始の時刻（ms）。LB_HEALTH_LAST にも**同じ数**を書く（§4-2・I-H24。ずれると完走しても DONE < LAST になる）
  var _hcCheckId = now.getTime();
  //   ★前回までの見送りの回数（§2-1 の順序①）。今回の要約に health_skipped として載せ、保存できた後に引く
  var _hcSkipPrev = _lbHealthSkipRead();
  Logger.log('dailyHealthCheck 版: ' + LB_HEALTH_BUILD);
  //   ★走った時刻を残す（2026-10-09）。
  //     この点検は「悪化したときだけ」メールを送る。だから**点検そのものが止まると
  //     何も届かず、沈黙が正常と区別できない。** 自分では気づけないので、
  //     別の処理（リマインドの日次）が「最後に走った時刻」を見張る。
  if (!dryRun) {
    try { PropertiesService.getScriptProperties().setProperty('LB_HEALTH_LAST', String(_hcCheckId)); }
    catch (e) { Logger.log('点検の実行時刻を残せませんでした: ' + (e && e.message)); }
  }
  //   ★どこまで進んだかを残す（2026-10-10）。
  //     2026-10-10、点検が**557秒（6分の制限超え）で落ちた**。
  //     落ちると Logger も読みに行くしかなく、**どこが重いのか分からない。**
  //     段ごとに「名前と経過時間」を Script Properties に残せば、
  //     落ちても**最後に記録された段が落ちた場所**になる。
  //   ★書き込みは数ミリ秒。段が20個あっても点検は重くならない。
  var _hcT0 = _hcStart;
  var _hcSteps = [];
  //   ★打ち切り（2026-11-28）：開始から LB_HEAL.CHECK_SOFT_MS を過ぎたら次の段に入らない（_step が lbHcTimeUp を投げ、段の塊の外で受ける）。
  //     記録・悪化のメールはする。★要約・台帳・完走の印（DONE）は書かない＝DONE の意味（最後まで来た）は変えない
  var _hcCut = null;
  //   ★自己修理 P1（§4-2・I-H23）：checked＝**例外なく終わった段**の名前。_step（段の始め）とは共用しない。
  //     段の終わりに _done(名前) で足す。段の中で例外が起きた（*_fail を出した・黙って握りつぶした）段は _bad() で印を付け、足さない
  var _hcChecked = [], _hcBad = {}, _hcCur = '';
  //   ★印の見張り（I-H21・I-H27）。印を失った（他人の印・期限切れ・ロックが取れないまま期限が近い）と分かった時点で、
  //     以降の副作用をせずに終える（_hcNeed が投げ、外側で受けて返す）。段の中では _hcAlive で止める
  var _hcG = _lbLeaseGuard(_hcLease, _hcEntry, false);
  function _hcAlive() { return _lbLeaseOk(_hcG); }
  function _hcNeed() { if (!_lbLeaseOk(_hcG)) { var eL = new Error('lease'); eL.lbLeaseLost = true; throw eL; } }   // 副作用の直前（延長できたときだけ通す）
  function _hcStepNeed() { if (!_lbLeaseStep(_hcG)) { var eS = new Error('lease'); eS.lbLeaseLost = true; throw eS; } }   // 段の進行（読み取り）
  function _bad() { _hcBad[_hcCur] = true; }
  function _done(name) { if (name === _hcCur && !_hcBad[name] && _hcChecked.indexOf(name) < 0) _hcChecked.push(name); }
  function _stepWrite(text) {
    if (dryRun) return;
    //   ★先頭に [check_id]（＝LB_HEALTH_LAST と同じ数）。Nudge が「いま見ている点検の記録か」を確かめる（関門② 再審・古い「打ち切り@」で落ちたのを取り違えない）
    try { PropertiesService.getScriptProperties().setProperty('LB_HEALTH_STEP', ('[' + _hcCheckId + '] ' + String(text)).slice(0, 2000)); } catch (e) {}
  }
  function _step(name) {
    var ms = Date.now() - _hcT0;
    if (name !== '記録' && ms >= LB_HEAL.CHECK_SOFT_MS) {
      var eT = new Error('time'); eT.lbHcTimeUp = true; eT.lbHcAt = name; eT.lbHcMs = ms; throw eT;
    }
    _hcSteps.push(name + '=' + ms);
    _hcCur = name;
    //   ★印を段ごとに LEASE_MS（35分）延ばす（§2-1）。印を失った → ここで投げて点検を終える（以降の段・記録・メール・要約をしない）
    //     段の進行は読み取りだけなので、busy でも期限の残りが5分以上なら続ける（副作用の直前は _hcNeed で延長できたときだけ）
    _hcStepNeed();
    //   ★全部の段を残す（2026-11-28：直近6段だけでは、重い段が6段より前だと見えなかった）。段は25前後・1段20字前後＝2,000字に収まる
    //   打ち切った後の段（記録）も先頭の「打ち切り@」を消さない（Nudge のメールと作業依頼が打ち切りと落ちたのを見分ける）
    _stepWrite((_hcCut ? '打ち切り@' + _hcCut.at + '@' + _hcCut.ms + 'ms→' : '') + name + '@' + ms + 'ms / ' + _hcSteps.join(' '));
  }
  _step('開始');
  try {   // ★段の塊（打ち切りを受ける）。字下げは変えていない

  //   ★自己修理 P1（§4-1）：6番目の safe = { facts: [...], ids: [...] }。要約は safe だけから作り、detail は読まない
  //     点検そのものが失敗した key（LB_FACT_EXCEPTION_KEYS）はその段に印を付ける＝その段の key 不在を 0 とみなさない
  function add(key, area, severity, count, detail, safe) {
    if (LB_FACT_EXCEPTION_KEYS.indexOf(key) >= 0) _bad();
    if (!count) return;
    issues.push({ key: key, area: area, severity: severity, count: count, detail: String(detail || '').slice(0, 300),
                  safe: safe || null, stage: _hcCur });
  }

  _step('自己修理の見張り');
  // ---- 自己修理 P1：見送りの回数・lbSelfHeal の心拍・練習の長さ（§2-1・§6）----
  try {
    if (_hcSkipPrev.count > 0) {
      add('health_skipped', '定期処理', 'warn', _hcSkipPrev.count,
          '点検・自己修理が重なって見送られた回が ' + _hcSkipPrev.count + '回あります（直近の理由: ' + (_hcSkipPrev.why || '不明') + '）。'
          + '続くなら Script Properties の LB_HEALTH_LEASE と LB_HEALTH_SKIP を確かめてください',
          { facts: _hcSkipPrev.why ? [_hcSkipPrev.why] : [] });
    }
    //   ★前回までの保存が失敗していたら知らせる（2026-11-24・I-H33）。保存の失敗は Logger だけ＝黙っていた
    //     （incidents が空のタブ → header_mismatch → DONE も通知も無し）。悪化したときだけ知らせる既存の規則に乗せる
    var _svFail = _lbHealthSaveFailRead();
    add('heal_save_fail', '定期処理', 'warn', _svFail.fail ? 1 : 0,
        '自己修理の台帳に保存できませんでした（理由: ' + _svFail.why + '）。要約・台帳・完走の印（LB_HEALTH_DONE）が書かれず、自己修理が動きません。'
        + '作業依頼 remaining {healStatus} で状態を確かめてください',
        { facts: _svFail.fail ? [_svFail.why] : [] });
    var _sfMode = _lbSelfHealMode();
    if (_sfMode !== 'off') {
      var _sfDone = Number(_lbProp(LB_HEAL.HEAL_DONE_PROP) || 0);
      var _sfWatch = Number(_lbProp(LB_HEAL.WATCH_FROM_PROP) || 0);
      //   ★まだ一度も完走していない（反映直後・トリガー未設定）は、見張りを始めてから 26 時間は鳴らさない（Nudge と同じ猶予）
      if (!_sfWatch) {
        _sfWatch = _hcCheckId;
        if (!dryRun) { _hcNeed(); try { PropertiesService.getScriptProperties().setProperty(LB_HEAL.WATCH_FROM_PROP, String(_hcCheckId)); } catch (eW) {} }   // 新しく足した書き込み＝延長できたときだけ（関門②4回目）
      }
      var _sfStale = _sfDone ? (_hcCheckId - _sfDone > LB_HEAL.FRESH_MS) : (_hcCheckId - _sfWatch > LB_HEAL.FRESH_MS);
      add('selfheal_stale', '定期処理', 'warn', _sfStale ? 1 : 0,
          '自己修理（lbSelfHeal）が26時間以上完走していません（モード ' + _sfMode + '）。lbSelfHeal は lbNudgeDaily（10時）の最後で動きます。lbNudgeDaily のトリガーと実行ログを確かめてください');
      if (_sfMode === 'practice') {
        var _sfPf = Number(_lbProp(LB_HEAL.PRACTICE_FROM_PROP) || 0);
        add('selfheal_practice_long', '定期処理', 'info', (_sfPf && _hcCheckId - _sfPf > LB_HEAL.PRACTICE_LONG_MS) ? 1 : 0,
            '自己修理の練習モードが14日を超えています（would_attempts を確かめて SELF_HEAL_MODE を決める）');
      }
    }
    _done('自己修理の見張り');
  } catch (eSh) {
    if (eSh && eSh.lbLeaseLost) throw eSh;   // 印を失った＝以降の副作用をせずに終える（外側で受ける・I-H21）
    _bad();
    //   ★見張りの段そのものが落ちたことを外に出す（関門②・2026-11-24）。例外の文は出さない（I-H1）。_done は付けない（今どおり）
    add('selfheal_watch_fail', '定期処理', 'warn', 1, '自己修理の見張り（見送り・保存の失敗・修理の心拍）の点検そのものが失敗しました');   // ★name も出さない（投げられた値の name は任意の文字列になりうる・関門②2回目）
  }

  _step('会員データ');
  // ---- 会員データ（消化ペースの集計と同時に取る＝二度手間を避ける）----
  var pace = null;
  try { pace = refreshPaceBoard(); } catch (e) { add('pace_fail', '会員', 'high', 1, '消化ペースの集計に失敗: ' + e.message); }
  var meta = {}; try { meta = JSON.parse(_lbProp('LB_PACE_META') || '{}'); } catch (e) { meta = {}; _bad(); }
  //   ★safe.ids は会員番号の配列（brokenIds）だけから作る。氏名の配列（brokenNames）からは作らない（§4-1）
  add('member_broken', '会員', 'high', Number(meta.brokenCount || 0),
      '残数を確定できない（契約データの不備。本人が予約できない恐れ）: ' + (meta.brokenNames || []).join('、'),
      { ids: (Object.prototype.toString.call(meta.brokenIds) === '[object Array]') ? meta.brokenIds : [] });
  add('member_nocontract', '会員', 'info', Number(meta.noContractCount || 0),
      '契約が見つからない（退会・契約切れなら正常）: ' + (meta.noContractNames || []).join('、'));
  _done('会員データ');

  _step('予約データ');
  // ---- 予約データ（重複・未紐付け）----
  try {
    var dh = debugDataHealth({ skipMembers: true });   // ★②（全会員の残数）は点検で使っていない＝会員データの段と二重（2026-11-29 に 124.6 秒）
    add('resv_dup_ev', '予約', 'high', dh.dupEv.length, '同じ予定を重複取込＝残数が多重に減る: ' + dh.dupEv.join(' / '));
    add('resv_dup_slot', '予約', 'high', dh.dupSlot.length, '同一日時に2行＝実質の重複: ' + dh.dupSlot.join(' / '));
    add('resv_unlinked', '予約', 'warn', dh.unlinked, '未紐付け＝消化が計上されない: ' + (dh.unlinkedList || []).join(' / '));
    add('resv_future', '予約', 'info', dh.future.length, '予約窓より先の予約: ' + dh.future.join(' / '));
    //   ★振替が起きたかを出す（2026-10-08・段階3-aの最後の条件）。
    //     振替は会員本人のLINEからしか入口がなく、私が作って試せない。
    //     自然に起きるのを待つしかないので、**起きたかどうか**を知る必要がある。
    //     起きていて、かつD1の照合が一致していれば、その条件は満たされたと言える。
    //     0件のうちは「まだ確認できていない」。害ではないので info で出す。
    add('transfer_seen', '予約', 'info', Number(dh.transferAll || 0),
        '振替で取られた予約が累計' + Number(dh.transferAll || 0) + '件（今月' + Number(dh.transferThisMonth || 0) + '件）。'
        + '★二重書きの最後の確認（振替の入口）は、これが1件以上あって照合が一致していれば満たされます。');
  } catch (e) { add('datahealth_fail', '予約', 'high', 1, '予約データの点検に失敗: ' + e.message); }
  _done('予約データ');

  _step('カレンダー');
  // ---- カレンダーと台帳の整合 ----
  try {
    var oe = debugOrphanEvents();
    add('cal_orphan', 'カレンダー', 'warn', oe.orphanB1.length, '台帳に無い予定＝枠が売れない: ' + oe.orphanB1.join(' / '));
    add('cal_missing', 'カレンダー', 'high', oe.missingB1.length, '予定が無い予約＝二重予約のリスク: ' + oe.missingB1.join(' / '));
    add('cal_orphan_tr', 'カレンダー', 'warn', oe.orphanTrainer.length, '担当calの残骸: ' + oe.orphanTrainer.join(' / '));
    add('cal_missing_tr', 'カレンダー', 'warn', oe.missingTrainer.length, '担当calに予定が無い: ' + oe.missingTrainer.join(' / '));
    add('cal_manual', 'カレンダー', 'info', oe.manual.length, '手動作成（台帳に無い）: ' + oe.manual.join(' / '));
  } catch (e) { add('orphan_fail', 'カレンダー', 'high', 1, 'カレンダー突合に失敗: ' + e.message); }
  _done('カレンダー');

  _step('通知');
  // ---- 通知（未達）----
  try {
    var bm = getBookingMetrics(1);
    var nf = bm.notifyFail || { total: 0, byReason: {}, byPurpose: {} };
    var rs = []; for (var k in nf.byReason) rs.push(k + ':' + nf.byReason[k]);
    //   ★何の通知が届かなかったかも出す（2026-10-09）。
    //     理由（429=上限）だけでは「誰に何が届かなかったか」が分からず、
    //     **届かなかった連絡を人が代わりに入れる判断ができない。**
    //     前日リマインドなら顧客が来店を忘れる。予約通知ならトレーナーが知らない。
    var ps = []; for (var k2 in (nf.byPurpose || {})) ps.push(k2 + ':' + nf.byPurpose[k2]);
    add('notify_fail', '通知', 'high', nf.total,
        '昨日のLINE未達（401=トークン失効/403=ブロック/429=上限か送りすぎ）: ' + rs.join(' / ')
        + (function () {
            //   ★相手が何と言って断ったかを載せる（2026-10-13）。
            //     件数だけだと、同じ対処を繰り返して効かない、ということが起きる。
            try {
              var d = getNotifyFailDetails(2), ks = Object.keys(d);
              if (!ks.length) return '　（理由の記録はまだありません。次回から出ます）';
              var lines = [];
              for (var i = 0; i < ks.length; i++) lines.push(ks[i] + '＝' + d[ks[i]]);
              return '　★相手の応答: ' + lines.join(' / ');
            } catch (e) { return ''; }
          })()
        + (ps.length ? '　用途: ' + ps.join(' / ') : '')
        + '　★429（上限）なら、その通知は**送り直さないと届きません。**');
    add('booking_error', '予約', 'warn', bm.byOutcome['SERVER_ERROR'] || 0, '昨日の予約の内部失敗');
    //   ★届かなかった通知の送り直し（2026-10-13・設計17）が止まっていないか。
    //     送り直しは warmupCache（10分ごと）に相乗りしている。最後に終えたのが1時間より前なら止まっている
    try {
      var nq = _lbNqStatus();
      var nqAge = nq.completedAgeMin;
      add('notify_retry_stalled', '通知', 'high', (nqAge == null || nqAge > 60) ? 1 : 0,
          '届かなかったLINEの送り直しが動いていない（最後に終えたのは'
          + (nqAge == null ? '記録なし' : nqAge + '分前') + '・最後に始めたのは'
          + (nq.startedAgeMin == null ? '記録なし' : nq.startedAgeMin + '分前') + '・ロックを取り損ねたのは'
          + (nq.lockMissAgeMin == null ? '記録なし' : nq.lockMissAgeMin + '分前') + '）' + (nq.lastError ? '　最後の例外: ' + nq.lastError : ''));
      add('notify_retry_pending', '通知', 'warn', nq.pending, '送り直し待ちのLINE通知');
      add('notify_alert_unsent', '通知', 'high', nq.emailFailing,
          '届かなかった通知を知らせるメールが送れていない（notify_retry シートの state=alert を確認）');
      add('notify_queue_write_fail', '通知', 'high', Number(String(nq.writeFail).split('|')[0]) || 0,
          '届かなかった通知を記録できなかった（Script Properties ' + LB_NQ.FAIL_PROP + '）');
    } catch (eNq) { add('notify_retry_read_fail', '通知', 'warn', 1, '送り直しの状態が読めない: ' + eNq.message); }
    //   ★連続ルール（設計18）。on なのに写しが on で届いていない＝顧客に禁止の枠が出ているかもしれない
    try {
      var _cmode = _lbConsecMode();
      var _sent = String(_lbProp('LB_SLOTS_CONSEC_SENT') || '').split('|');
      var _sentAge = Number(_sent[1]) ? Math.round((Date.now() - Number(_sent[1])) / 60000) : null;
      add('consec_display_miss', '予約', 'high', (_cmode === 'on' && (_sent[0] !== 'on' || _sentAge == null || _sentAge > 20)) ? 1 : 0,
          '連続ルールが on なのに、on の写しが届いていない（最後に送った写し: ' + (_sent[0] || '記録なし')
          + (_sentAge == null ? '' : '・' + _sentAge + '分前') + '）。顧客に禁止の枠が出ている可能性');
      //   ★会員登録の失敗（2026-10-23）。お客様が止まっても連絡が無ければ気づけないため、点検に出す
      var _rg = bm.register || {}, _rgl = [], _rgn = 0;
      for (var _rk in _rg) if (_rg.hasOwnProperty(_rk)) { _rgl.push(_rk.replace('REGISTER_', '') + ':' + _rg[_rk]); _rgn += Number(_rg[_rk]); }
      if (_rgn) add('register_fail', '会員', 'warn', _rgn, '昨日、会員登録に失敗した回数（理由別）: ' + _rgl.join(' / ')
                    + '。NOT_FOUND＝契約表に名前が無い・表記違い／NO_CONTRACT_PHONE＝契約表の電話が空／PHONE_MISMATCH＝電話が違う');
      var _cc = bm.consec || {}, _cl = [];
      for (var _ck in _cc) _cl.push(_ck.replace('CONSEC_', '') + ':' + _cc[_ck]);
      var _cp = _lbConsecPerf(1);
      add('consec_counts', '予約', 'info', _cl.length ? 1 : 0, '昨日の連続ルール（モード ' + _cmode + '）: ' + _cl.join(' / ')
          + (_cp.n ? '　判定の時間 中央値' + _cp.median + 'ms・最大' + _cp.max + 'ms（' + _cp.n + '件）' : '')
          + '　★DRY_OK/DRY_REJECT＝dry で on なら通した/弾いた数／REJECT＝弾いた数（表示の後に別の予約が入った競合も含む）／UNKNOWN＝カレンダーが読めなかった数');
    } catch (eCo) { add('consec_read_fail', '予約', 'warn', 1, '連続ルールの状態が読めない: ' + eCo.message); }
    //   ★shadow を毎日まとめて取る（設計19）の心拍。完了・期限切れ・計画的な見送り・MODE_OFF のどれでも心拍
    try {
      var _slRaw = _lbProp('LB_SHADOW_SWEEP_LAST') || '';
      var _sl = JSON.parse(_slRaw || 'null');   // ★壊れていたら下の catch で「読めない」と出す（記録なしと区別する）
      var _slAge = (_sl && _sl.at) ? Math.round((Date.now() - Number(_sl.at)) / 3600000) : null;
      if (!_sl || _sl.result !== 'MODE_OFF') {
        add('shadow_sweep_stale', 'D1', 'warn', (_slAge == null || _slAge > 26) ? 1 : 0,
            'shadow のまとめた比較が動いていない（最後の記録: ' + (_slAge == null ? 'なし' : _slAge + '時間前') + '）');
        add('shadow_sweep_expired', 'D1', 'warn', (_sl && _sl.result === 'expired') ? 1 : 0,
            'shadow のまとめた比較が7時までに終わらなかった（' + (_sl && _sl.day) + '・比べ終わった ' + (_sl && _sl.completed) + '名／再試行に残った ' + (_sl && _sl.retry) + '名・理由 ' + JSON.stringify((_sl && _sl.why) || {}) + '）');
        add('shadow_sweep_state_broken', 'D1', 'warn', (_sl && _sl.result === 'STATE_BROKEN') ? 1 : 0,
            'shadow のまとめた比較の状態が壊れていて止まっています（' + (_sl && _sl.reason) + '）。Script Properties の LB_SHADOW_SWEEP_STATE を確認');
        add('shadow_sweep_short', 'D1', 'warn', (_sl && _sl.result === 'done' && _sl.target && _sl.completed < _sl.target) ? 1 : 0,
            'shadow のまとめた比較で、比べ終わった会員が対象より少ない（' + (_sl && _sl.completed) + '/' + (_sl && _sl.target) + '名・見送った ' + (_sl && _sl.terminal) + '名・理由 ' + JSON.stringify((_sl && _sl.why) || {}) + '）');
      }
    } catch (eSw) { add('shadow_sweep_read_fail', 'D1', 'warn', 1, 'shadow のまとめた比較の記録が読めない: ' + eSw.message); }
  } catch (e) { add('metrics_fail', '通知', 'warn', 1, '実測ログの集計に失敗: ' + e.message); }
  _done('通知');

  _step('キャンセル理由');
  // ---- キャンセル理由の記録（設計36）。★ひとことの列は読まない（空にした印 note_purged_at で見る・I-C6）。日数と件数だけ ----
  try {
    //   ★設計100 段B：掃除を毎日（スイッチに関係なく・試し実行では書かない）。1回20行×最大5回。5回目も20行触れば残りあり
    var cnBacklog = 0;
    if (!dryRun && _hcAlive()) {   // ★書く直前に印を確かめる（lbNotifyDeferDailyMaint と同じ）
      try {
        var cnr = _lbCnReady();
        if (cnr.ok) {
          for (var cni = 0; cni < 5; cni++) {
            var cm = _lbCnMaintain(cnr.sheet, Date.now());
            if (Number(cm.note || 0) + Number(cm.ids || 0) < LB_CN.PURGE_MAX) break;
            if (cni === 4) cnBacklog = 1;
          }
        }
      } catch (eCm) { cnBacklog = 1; }
    }
    add('cancel_notes_purge_backlog', '予約', 'warn', cnBacklog, 'キャンセルのひとこと・識別子の掃除が今日のうちに終わりませんでした（1日100行まで）。明日の点検で続きをします');
    var cnh = _lbCnHealth(Date.now());
    add('cancel_notes_unready', '予約', 'warn', cnh.ready ? 0 : 1,
        'cancel_notes が使えません（' + cnh.why + '）。キャンセルは成立していますが、理由・ひとこと・キャンセルの時刻が保存されていません。setupCancelNotesSheet を実行し、見出しを確かめてください',
        { facts: [LB_CN_WHY_FACT[cnh.why] || 'unreadable'] });
    add('cancel_notes_purge_late', '予約', 'warn', (cnh.oldestNoteDays != null && cnh.oldestNoteDays > LB_CN.HEALTH_DAYS) ? 1 : 0,
        'キャンセルのひとことが ' + cnh.oldestNoteDays + '日 残っています（1年で空にする決まり）。キャンセルのたびの掃除が止まっていないか確かめてください');
    var cxm = (bm && bm.cxl) || {};   // 上の「通知」で読んだ実測ログを使う（点検を重くしない）
    add('cancel_notes_save_fail', '予約', 'warn', Number(cxm.CXL_NOTE_SAVE_FAIL || 0), '直近1日、キャンセル理由の保存に失敗した回数（キャンセルは成立）');
    add('cancel_notify_slow', '通知', 'info', Number(cxm.CXL_NOTIFY_SLOW || 0), '直近1日、キャンセルの通知が時間の予算を超えた回数（担当・会員の通知は送り直しの列へ）');
  } catch (e) { add('cancel_notes_check_fail', '予約', 'warn', 1, 'キャンセル理由の記録の点検に失敗: ' + String((e && e.name) || 'Error')); }
  _done('キャンセル理由');

  _step('空き枠のお知らせ');
  // ---- 空き枠のお知らせ（設計37 改訂5 §5-13）。mode が off なら見ない ----
  try {
    var vh = (typeof _lbVacHealth === 'function') ? _lbVacHealth(Date.now()) : null;
    if (vh) add('vacancy_stale', '通知', 'warn', vh.bad, vh.text);
  } catch (e) { add('vacancy_stale', '通知', 'warn', 1, '空き枠のお知らせの点検に失敗: ' + String((e && e.name) || 'Error')); }
  _done('空き枠のお知らせ');

  _step('LINE通数');
  // ---- LINE通数 ----
  try {
    var q = _lbQuotaFetch();
    if (q && q.ok && q.limited && q.left <= 0) add('quota_exhausted', '通知', 'high', 1, 'LINE通数が上限＝すべての通知が届きません');
    else if (q && q.ok && q.limited && q.pct >= 80) add('quota_near', '通知', 'warn', 1, 'LINE通数が' + q.pct + '%（残' + q.left + '通）');
    if (!(q && q.ok)) _bad();   // 読めなかった＝上限かどうか分からない（不在を 0 とみなさない）
  } catch (e) { _bad(); }
  _done('LINE通数');

  _step('定期処理の鮮度');
  // ---- 定期処理が動いているか（止まっていても誰も気づけない）----
  try {
    var ss = _lbSheet(LB_SYNC_STATUS_SHEET);
    if (ss && ss.getLastRow() > 1) {
      var lastSync = _lbParseResvDate(ss.getRange(2, 1).getValue());
      if (lastSync && (now.getTime() - lastSync.getTime()) > 24 * 3600000) {
        add('sync_stale', '定期処理', 'high', 1, 'カレンダー同期が24時間以上動いていません（最終 ' + Utilities.formatDate(lastSync, tz, 'M/d HH:mm') + '）');
      }
    } else { add('sync_never', '定期処理', 'warn', 1, 'カレンダー同期の実行記録がありません'); }
  } catch (e) { _bad(); }
  try {
    var rsh = _lbSheet(LB_REMINDER_STATUS_SHEET);
    if (rsh && rsh.getLastRow() > 1) {
      var lastRem = _lbParseResvDate(rsh.getRange(2, 1).getValue());
      if (lastRem && (now.getTime() - lastRem.getTime()) > 36 * 3600000) {
        add('reminder_stale', '定期処理', 'high', 1, '前日リマインドが36時間以上動いていません（最終 ' + Utilities.formatDate(lastRem, tz, 'M/d HH:mm') + '）');
      }
    }
  } catch (e) { _bad(); }
  _done('定期処理の鮮度');

  _step('うながしの取りこぼし');
  // ---- 予約を促すリマインドが取りこぼしていないか（2026-10-07）----
  //   ★ロックが取れずに1通も送れなかった日があると、その日の対象者は
  //     翌日には条件（昨日来店）から外れて**永久に取りこぼす**。
  //     2026-10-07 の運用初日に実際に起きた。黙って消えるのを止める。
  //   記録は設定（LB_NUDGE_LOCK_MISS）にある。nudge_log には書けない
  //     （送信中の行番号をずらして、未達を送信済み扱いにしてしまうため。Nudge.js の同名関数を参照）。
  try {
    var lm = [];
    try { lm = JSON.parse(_lbProp('LB_NUDGE_LOCK_MISS') || '[]'); } catch (e) { lm = []; _bad(); }
    if (Object.prototype.toString.call(lm) === '[object Array]') {
      var missN = 0, missWhen = '';
      for (var li = 0; li < lm.length; li++) {
        var at = Number(lm[li] && lm[li].at);
        if (!isFinite(at)) continue;
        if ((now.getTime() - at) > 48 * 3600000) continue;   // 直近2日ぶんだけ見る
        missN++; if (!missWhen) missWhen = Utilities.formatDate(new Date(at), tz, 'M/d HH:mm');
      }
      if (missN) add('nudge_lock_miss', 'リマインド', 'high', missN,
        'ロックが取れず1通も送れなかった回が' + missN + '回あります（直近 ' + missWhen + '）。その日の対象者は取りこぼしています。');
    }
  } catch (e) { _bad(); }
  _done('うながしの取りこぼし');

  _step('トリガーの揃い');
  // ---- 定期処理（トリガー）が揃っているか（2026-10-09）----
  //   ★いままで塞いだ見張りは、どれも「定期処理が動いている」ことが前提。
  //     トリガーが消えると、その処理が黙って止まる。
  //     個別には「○時間動いていない」で気づける作りもあるが、**全部には無い。**
  //     トリガーそのものを数えるのが、いちばん確実で安い。
  //   ★消える原因：setupTriggers の作り直し、手で削除、GASの上限（20本）に当たる。
  try {
    var _trs = ScriptApp.getProjectTriggers();
    var _have = {};
    for (var _ti = 0; _ti < _trs.length; _ti++) {
      var _h = _trs[_ti].getHandlerFunction();
      _have[_h] = (_have[_h] || 0) + 1;
    }
    //   ★止まったら困るもの（止まったときに何が起きるかを書いておく）
    var _need = [
      ['dailyHealthCheck',  'この点検そのもの。止まるとすべての見張りが黙る'],
      ['lbNudgeDaily',      'リマインド。顧客に届かない＋この点検の見張りも止まる'],
      ['sendLineReminders', '前日リマインド。顧客に届かない'],
      ['pushToEdgeLight',   '写しの押し出しと二重書きの心拍。D1が古くなる'],
      ['pushToEdgeFullSync','深夜の完全同期。消えた行がD1に残り続ける'],
      ['dailySync',         'カレンダー取込。予約が台帳に入らない'],
      ['edgeJobPoll',       '作業依頼の見回り。CEOが調査・修復を回せなくなる'],
      ['syncContractStatus','退会・失効の反映。期限切れの会員が予約できてしまう'],
    ];
    var _missing = [], _missingNames = [];
    for (var _ni = 0; _ni < _need.length; _ni++) {
      if (!_have[_need[_ni][0]]) { _missing.push(_need[_ni][0] + '（' + _need[_ni][1] + '）'); _missingNames.push(_need[_ni][0]); }
    }
    if (_missing.length) {
      //   ★★「setupTriggers を実行し直す」と案内してはいけない（2026-10-09・Codex関門①）。
      //     あの関数は**名前で絞らずに全部のトリガーを消し、3本しか戻さない**。
      //     案内どおりに実行すると、押し出し・作業依頼・カレンダー同期・
      //     うながし・固定枠の自動予約・この点検そのものが丸ごと止まる。
      //     ＝顧客の残数が固まり、リマインドが届かず、予約が自動で作られない。
      //   ★用途ごとの関数を名指しで案内する。
      add('trigger_missing', '定期処理', 'high', _missing.length,
          '🚨 定期処理が登録されていません: ' + _missing.join(' ／ ')
          + '　★setupTriggers は実行しないでください（全部消して3本しか戻しません）。'
          + '　用途ごとの関数で入れ直します：'
          + 'pushToEdge系→setupEdgeTrigger ／ edgeJobPoll→setupEdgeJobTrigger ／ '
          + 'カレンダー同期→setupCalSyncTrigger ／ lbNudgeDaily→setupNudgeTrigger ／ '
          + '固定枠・シフト→setupRecurringTriggers ／ その他→setupLineTriggers',
          { facts: _missingNames });   // ★要約へは処理名（LB_FACT_ENUM の一覧に照らす）だけ
    }
    //   ★実際に作れなかった記録があれば出す（2026-10-09）。
    //     「近い」ではなく「もう当たっている」ので、重大度を上げる。
    var _tf = [];
    try { _tf = JSON.parse(_lbProp('LB_TRIGGER_FAIL') || '[]'); } catch (e2) { _tf = []; _bad(); }
    if (Object.prototype.toString.call(_tf) === '[object Array]' && _tf.length) {
      var _recent = 0, _when = '';
      for (var _fi = 0; _fi < _tf.length; _fi++) {
        var _at = Number(_tf[_fi] && _tf[_fi].at);
        if (!isFinite(_at) || (now.getTime() - _at) > 7 * 86400000) continue;
        _recent++; if (!_when) _when = Utilities.formatDate(new Date(_at), tz, 'M/d HH:mm');
      }
      if (_recent) {
        add('trigger_create_fail', '定期処理', 'high', _recent,
            '🚨 一回限りトリガーを作れなかった回が直近7日で ' + _recent + '回（直近 ' + _when + '）。'
            + 'ほぼ「トリガーが上限20本に当たった」が原因です。'
            + 'その間、二重書きの速い道とカレンダー同期の即時反映が黙って止まります。'
            + '不要なトリガーを減らしてください。');
      }
    }
    //   ★上限（20本）に近いと、新しいトリガーが作れず**黙って失敗する**
    //   ★鳴らすのは上限まで1本（19本以上）のときだけ（2026-12-07 CEO 判断 案(b)）。
    //     普段は18本（自己修理 P1 も足した後 LB_HEAL.TRIGGER_MAX＝18本以下）＝18本で毎日鳴ると誰も読まなくなる。
    //     19本＝普段の本数を超えた（誰かが足した）＝一回限りトリガーの余地が1本しかない。
    if (_trs.length >= 19) {
      add('trigger_near_limit', '定期処理', 'warn', _trs.length,
          'トリガーが ' + _trs.length + '本あります（GASの上限は20本）。'
          + '上限に当たると新しい一回限りトリガーが作れず、二重書きの速い道などが黙って止まります。');
    }
    //   ★同じ処理が二重に登録されていると、二重送信・二重書き込みが起きる
    var _dup = [];
    for (var _k in _have) if (_have.hasOwnProperty(_k) && _have[_k] > 1) _dup.push(_k + '×' + _have[_k]);
    if (_dup.length) {
      add('trigger_dup', '定期処理', 'high', _dup.length,
          '🚨 同じ処理が二重に登録されています: ' + _dup.join(' ／ ')
          + '　同じ人に2通届く・同じ行を2回書く恐れがあります。');
    }
  } catch (e) {
    add('trigger_check_fail', '定期処理', 'high', 1,
        'トリガーの点検そのものが失敗しました: ' + (e && e.message));
  }
  _done('トリガーの揃い');

  _step('作業依頼のロック');
  // ---- 作業依頼がロックで落ちていないか（2026-10-09）----
  //   ★作業依頼は私（CEO）が調査・修復に使うもの。落ちると調べ直しになり、
  //     そのあいだ本番の状態が分からない。
  //   ★続いているなら「トリガーが重なりすぎ」という本当の原因があり、
  //     二重書きの速い道も同じ理由で止まっている可能性がある。
  try {
    var _jm = [];
    try { _jm = JSON.parse(_lbProp('LB_JOB_LOCK_MISS') || '[]'); } catch (e2) { _jm = []; _bad(); }
    if (Object.prototype.toString.call(_jm) === '[object Array]' && _jm.length) {
      var _jn = 0, _jw = '';
      for (var _ji = 0; _ji < _jm.length; _ji++) {
        var _jat = Number(_jm[_ji] && _jm[_ji].at);
        if (!isFinite(_jat) || (now.getTime() - _jat) > 3 * 86400000) continue;
        _jn++; if (!_jw) _jw = Utilities.formatDate(new Date(_jat), tz, 'M/d HH:mm');
      }
      if (_jn >= 3) {
        add('job_lock_miss', '定期処理', 'warn', _jn,
            '作業依頼がロックで落ちた回が直近3日で ' + _jn + '回（直近 ' + _jw + '）。'
            + 'トリガーが重なりすぎています。二重書きの速い道も同じ理由で止まっている恐れがあります。');
      }
    }
  } catch (e) { _bad(); }
  _done('作業依頼のロック');

  _step('押し出しの元栓');
  // ---- 押し出しの元栓が開いているか（2026-10-08）----
  //   ★EDGE_PUSH_ON が '1' でなければ、写しの押し出しも二重書きも**丸ごと動かない。**
  //     既定は停止（安全側）なので、切れたことに誰も気づかない経路があった。
  //     切れると D1 は止まった時点の値で固まり、残数の読み取りをD1へ向けたあとなら
  //     **顧客に古い残数を見せ続ける。** いちばん高い重大度で出す。
  try {
    if (_lbProp('EDGE_PUSH_ON') !== '1') {
      add('edge_push_off', 'D1', 'high', 1,
          '🚨 押し出しの元栓（EDGE_PUSH_ON）が 1 ではありません。'
          + '写しの更新と二重書きが**丸ごと止まっています。**'
          + 'D1は止まった時点の値で固まります。Script Properties で EDGE_PUSH_ON を 1 にしてください。');
    }
  } catch (e) { _bad(); }
  _done('押し出しの元栓');

  _step('世代の追いつき');
  // ---- 作り直しが追いついていない会員が居座っていないか（2026-10-11・設計16）----
  //
  //   ★「何件あるか」だけでは居座りを見つけられない。
  //     前日5名 → 本日5名 → 翌日5名 は増えも減りもしないので「前日より増えた」では
  //     永久に鳴らない。だが同じ5名が居座っているのはまさに検知したい状態である。
  //     だから**滞留の長さ**（いちばん古い source_at）を主に見る。
  //
  //   ★検知は最長およそ30時間遅れる。点検は7時に1回だけなので、
  //     4時に遅れ始めた会員は7時には3時間で鳴らず、次の点検は翌日7時になる。
  //     いまは許容する（遅れていること自体は顧客に害が無い＝写しへ落ちるだけ）。
  //
  //   ★倒れる向き：時刻が無い（source_at が NULL）ときは「新しい扱い」にしない。
  //     滞留を判定できないので**警告**へ倒す。
  try {
    var _svSt = _edgeQuotaStatus('');
    var _sv = (_svSt && _svSt.syncVersion) || null;
    if (_sv && _sv.table === 'ok') {
      var _behind = Number(_sv.stale || 0);
      add('gen_behind', 'D1', 'info', _behind, '作り直しが追いついていない会員の数');

      var _oldest = (_sv.behindOldestSourceAt == null) ? null : Number(_sv.behindOldestSourceAt);
      if (_behind && _oldest) {
        var _hrs = Math.floor((Date.now() - _oldest) / 3600000);
        if (_hrs >= 6) {
          add('gen_behind_stuck', 'D1', 'warn', _behind,
              'いちばん古い会員が ' + _hrs + '時間 追いつけていません。'
              + '巡回（15分ごとに2名）が回っていれば、40名でも約5時間で追いつきます。'
              + '回っていないか、同じ会員が何度やっても作り直せていない可能性があります。');
        }
      }
      //   ★書き込みに追いついていない会員（設計20 §2-3・決定0091）。dirty_since（追いついていた状態から
      //     初めて外れた時刻）で見る。30分を超えたら warn（後追い処理は1秒〜15分で追いつくはず）
      var _wb = Number(_sv.writeBehind || 0);
      var _wbSince = (_sv.writeBehindOldestSince == null) ? null : Number(_sv.writeBehindOldestSince);
      if (_wb && _wbSince != null) {
        var _wbMin = Math.floor((Date.now() - _wbSince) / 60000);
        if (_wbMin >= 30) {
          add('gen_write_behind', 'D1', 'warn', _wb,
              '書き込みの後、作り直しが ' + _wbMin + '分 追いついていない会員がいます（D1 は古いので答えません＝写しを出すだけ）。'
              + '後追い処理が止まっているか、同じ会員が何度やっても作り直せていない可能性があります。');
        }
      }
      //   ★設計45・I79：写しが書き込みの印を含んでいない（Worker が答えない）会員の滞留（Worker 側の事実で見る）
      var _wc = lbWriteCoversDailyCheck(_sv, Date.now());
      for (var _wci = 0; _wci < _wc.length; _wci++) add(_wc[_wci].key, 'D1', _wc[_wci].severity, _wc[_wci].count, _wc[_wci].detail);
      if (Number(_sv.writeBehindSinceMissing || 0)) {
        add('gen_write_behind_no_time', 'D1', 'warn', Number(_sv.writeBehindSinceMissing),
            '書き込みに追いついていない会員のうち、いつから遅れたかの記録が無い会員がいます（滞留を判定できません）。');
      }
      var _noAt = Number(_sv.behindSourceAtMissing || 0);
      if (_noAt) {
        add('gen_behind_no_time', 'D1', 'warn', _noAt,
            '遅れている会員のうち ' + _noAt + '名は「いつ入力が進んだか」の記録がありません。'
            + '滞留しているかを判定できません（migration 0017 で後付けした行は時刻が空です）。');
      }
    } else { _bad(); }   // 窓口の状態が読めない＝世代の key は測れていない
  } catch (e) { _bad(); }

  //   ★容量で積めなかった回数（増え続けていたら修復が永久に回っていない）
  try {
    //   ★大きすぎて作り直せない会員（設計20 §7-3 の10）。再試行の輪にせず待ち行列から外している＝人が見る
    var _tl = [];
    try { _tl = JSON.parse(_lbProp('LB_DW_TOO_LARGE') || '[]'); } catch (eTl) { _tl = []; _bad(); }
    if (Object.prototype.toString.call(_tl) === '[object Array]' && _tl.length) {
      add('dualwrite_too_large', 'D1', 'high', _tl.length,
          '作り直せない（大きすぎる）会員: ' + _tl.slice(0, 5).map(function (x) { return String(x.who) + '（' + String(x.why || '') + '）'; }).join(' / ')
          + '。D1 はこの会員で答えません。上限（worker/src/routes/quota-rebuild.js の REBUILD_LIMITS）を見直します。');
    }
    //   ★D1 から出す仕組み（設計21 I38・I39）
    try {
      var _rr = (_svSt && _svSt.remainRead) || null;
      if (_rr) {
        if (!_rr.allow || _rr.allow.table !== 'ok') {
          add('d1_allow_unreadable', 'D1', 'warn', 1, 'D1 から読ませる会員の許可表が読めません（読み取りは写しに倒れています）');
        } else if (_rr.mode === 'on' && Number(_rr.allow.count || 0) > 0) {
          var _yd = ((_rr.sources && _rr.sources.yesterday && _rr.sources.yesterday.rows) || []);
          var _d1n = 0, _cp = [];
          for (var _yi = 0; _yi < _yd.length; _yi++) {
            if (_yd[_yi].entry === 'slots_after') continue;   // 設計43：枠の数え方（残数の出どころではない）。下で別に出す
            if (_yd[_yi].source === 'd1') _d1n += Number(_yd[_yi].n || 0);
            else _cp.push(_yd[_yi].entry + ':' + _yd[_yi].source + '=' + _yd[_yi].n);
          }
          add('d1_read_served', 'D1', 'info', _d1n, '昨日 D1 から答えた回数（許可表 ' + _rr.allow.count + '名）'
              + (_cp.length ? '／写しに落ちた: ' + _cp.join(' / ') : ''));
          if (!_d1n && !_cp.length) {
            add('d1_read_none', 'D1', 'warn', 1, '許可表に会員がいるのに、昨日は D1 から一度も答えていません（開かれなかったか、配線の故障）');
          }
        }
      }
    } catch (eRr) { _bad(); }
    //   ★書き込みの直後に枠を Worker で答えた／GAS へ落とした回数（設計43 B・entry slots_after）。母数と倒れた回数を並べる
    try {
      var _sa = (_svSt && _svSt.remainRead && _svSt.remainRead.sources && _svSt.remainRead.sources.yesterday && _svSt.remainRead.sources.yesterday.rows) || [];
      var _saOk = 0, _saNg = [];
      for (var _si = 0; _si < _sa.length; _si++) {
        if (_sa[_si].entry !== 'slots_after') continue;
        if (_sa[_si].source === 'ok') _saOk += Number(_sa[_si].n || 0);
        else _saNg.push(_sa[_si].source + '=' + _sa[_si].n);
      }
      if (_saOk || _saNg.length) add('slots_after', 'D1', 'info', _saOk, '昨日 書き込みの直後に枠を Worker で答えた回数（設計43）' + (_saNg.length ? '／GAS へ落とした: ' + _saNg.join(' / ') : ''));
    } catch (eSa) { _bad(); }
    //   ★写しも予約一覧も送れなかった会員（設計21 §2-5）
    try {
      var _bfRaw = _lbProp('LB_EDGE_AFTER_WRITE_BOTH_FAIL');
      var _bfBroken = _lbProp('LB_EDGE_AFTER_WRITE_BOTH_FAIL_BROKEN');
      if (_bfBroken) add('both_fail_broken', 'D1', 'warn', 1, '「写しも予約一覧も送れなかった」記録が壊れていました（' + _bfBroken + '）。記録は保全して、更新を止めています（中身を確かめて直す）');
      if (_bfRaw) {
        var _bf = JSON.parse(_bfRaw), _bfl = [];
        for (var _bk in (_bf.items || {})) if (_bf.items.hasOwnProperty(_bk)) {
          var _it = _bf.items[_bk];
          if (Number(_it.last || 0) >= Date.now() - 86400000) _bfl.push('会員#' + String(_bk).slice(-4) + ' ' + _it.n + '回');
        }
        if (_bfl.length) add('both_fail', 'D1', 'warn', _bfl.length, '書き込みの直後に写しも予約一覧も送れなかった会員（24時間以内）: ' + _bfl.join(' / ')
                            + '。D1 から読ませている会員なら、残数だけ新しい状態になりえます');
        if (Number(_bf.overflow || 0) > 0) add('both_fail_overflow', 'D1', 'warn', Number(_bf.overflow), '上の記録が満杯で古い会員を入れ替えた回数（累計）');
      }
    } catch (eBf) { _bad(); add('both_fail_broken', 'D1', 'warn', 1, '「写しも予約一覧も送れなかった」記録が読めません'); }
    //   ★重複パック（設計20 §2-5・切り替えの合格条件）
    try {
      var _dp = (_svSt && _svSt.dupPackPrefix) || null;
      if (_dp && _dp.table === 'ok' && Number(_dp.groups || 0) > 0) {
        add('dup_pack_prefix', 'D1', 'warn', Number(_dp.groups),
            '同じ開始日・終了日のチケット行が複数ある会員: ' + (_dp.customers || []).join(' / ')
            + '（棚卸しの付け替えが一意に決まらない＝切り替えの前に契約表を直す）');
      }
    } catch (eDp) { _bad(); }
    var _capSkip = Number(_lbProp('LB_DW_BEHIND_SKIPPED_CAPACITY') || 0);
    if (_capSkip) {
      add('gen_behind_capacity', 'D1', 'warn', _capSkip,
          '待ち行列に空きが無くて、遅れている会員を積めなかった回数（累計）。'
          + '増え続けているなら、実データの変更が詰まっていて修復が回っていません。');
    }
  } catch (e) { _bad(); }
  _done('世代の追いつき');

  _step('shadowの心拍');
  // ---- shadow が on なのに一度も比べていないか（2026-10-09）----
  //   ★「食い違い0件」は、次の**全部**で同じ0件になる。
  //       人が来なかった／モードが off／入口の配線の渡し忘れ／
  //       応答より前に return している／D1の読み取りが落ちた／表が無い
  //     だから「比べ終わった回数」が0のまま続いていないかを見る。
  //   ★今日（2026-10-09）on にした直後、まさにこれが区別できなかった。
  //     一度も比べていなければ、shadow は**存在しないのと同じ**。
  try {
    var _shMode = '', _shRead = false;
    try {
      var _shSt = _edgeQuotaStatus('?shadow=1');
      _shMode = String((_shSt && _shSt.preflight && _shSt.preflight.mode) || '');
      if (_shMode === 'shadow' || _shMode === 'on') {   // 'on'（D1 から出す段）でも比べ続ける＝心拍も見る（設計21）
        var _shTot = (_shSt && _shSt.total) || {};
        var _shDone = Number(_shTot.completed || 0);
        var _shInc = Number(_shTot.incomplete || 0);
        //   ★その日のうちに1回も比べていない＝配線か経路を疑う
        if (!_shDone) {
          add('shadow_idle', 'D1', 'warn', 1,
              'shadow が on なのに、今日まだ一度も比べていません。'
              + '誰も画面を開いていないのか、入口の配線が効いていないのか区別できません。'
              + 'LINEで画面を1回開いて、それでも0なら配線を疑ってください。');
        }
        //   ★枠を取ったのに結末を残せなかった＝D1の障害か、処理が途中で終わっている
        if (_shInc > 0) {
          add('shadow_incomplete', 'D1', 'warn', _shInc,
              'shadow で「結末を残せなかった」回が ' + _shInc + '回あります。'
              + 'D1の障害か、処理が途中で終わっています。');
        }
        //   ★食い違いが出ていれば、鍵の種類を出す（中身は作業依頼で読む）
        var _shFields = Number(_shTot.diffFields || 0);
        if (_shFields > 0) {
          add('shadow_diff', 'D1', 'warn', _shFields,
              '写しとD1で食い違う鍵が ' + _shFields + '種類あります（比べ終わった ' + _shDone + '回）。'
              + '読み取りをD1へ向ける前に原因を潰してください。');
        }
      }
      _shRead = true;
    } catch (e2) { /* 窓口が読めないだけ＝点検そのものは続ける */ }
    if (!_shRead) _bad();   // 窓口が読めなかった＝shadow の key は測れていない（不在を 0 とみなさない）
  } catch (e) { _bad(); }
  _done('shadowの心拍');

  _step('支払い待ち');
  // ---- 支払い待ち（枠を超えて押さえた予約）が月末まで残っていないか（2026-10-08）----
  //   ★オーナーの運用：未登録顧客の予定を作るとき、既存顧客の未払いチケット分を先に押さえる。
  //     次回のセッションで支払いをいただき、トレーナーが確認してからチケットを付与して相殺する。
  //   ★異常ではない。**ただし締めは待ってくれない。**
  //     相殺しないまま月が終わると、1名でも未裁定で**月全体が締まらない**（FAIL_CLOSED）。
  //     月初に締めようとして初めて止まるのでは遅い。月末が近いうちに出す。
  //   ★数は消化ペースの集計（上で既に走った refreshPaceBoard）から読む。
  //     別に走査を足すと全会員の契約と予約をもう一度読む（33名で60秒級）。
  try {
    var _lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    var _daysLeft = _lastDay - now.getDate();
    var _ppM = Number(meta.pendingPayMembers || 0);
    var _ppS = Number(meta.pendingPaySessions || 0);
    if (_daysLeft <= 7 && _ppM > 0) {
      //   ★3日以内は件数が同じでも知らせる（2026-10-08・Codex関門②）。
      //     悪化の判定は「同じ名前の件数が増えたか」だけを見るので、
      //     warn のまま件数が変わらないと high のメールが飛ばない。
      //     締まらなくなる予告は、件数ではなく**日付で**強くする必要がある。
      //     名前を分けることで「増えた」と判定され、必ず知らせる。
      var _ppKey = (_daysLeft <= 3) ? 'pending_payment_overage_urgent' : 'pending_payment_overage';
      //   ★「月全体が締まりません」は、月次の確定処理（closeAllocationMonth）を
      //     **運用に入れているときだけ**の話（2026-10-08・オーナーに説明して判明）。
      //     いまは手で実行するもので、回していない。会計の数字も狂わない
      //     （未割当は旧カレンダー経路で請求される＝振替と同じ扱い）。
      //     使っていない機能を理由に強く言うと、本当に困ることが埋もれる。
      //     → 締めの記録があるときだけ、その一文を出す。
      var _closedAny = false;
      try {
        var _csh = _lbSs().getSheetByName(LB_ALLOC_SHEET);
        _closedAny = !!(_csh && _csh.getLastRow() >= 2);
      } catch (e2) { _closedAny = false; }
      add(_ppKey, '請求', (_daysLeft <= 3 && _closedAny ? 'high' : 'warn'), _ppM,
          '枠を超えて押さえた予約（支払い待ち）が ' + _ppS + '件 / ' + _ppM + '名に残っています'
          + '（月末まで' + _daysLeft + '日）。支払いを確認してチケットを付与すれば相殺されます。'
          + (_closedAny
              ? '**このまま月が終わると、1名でも残っていれば月次の確定処理が止まります。**'
              : '（月次の確定処理は使っていないので、月を跨いでも支障はありません）')
          + ' 該当：' + (meta.pendingPayNames || []).slice(0, 8).join('、'));
    }
    //   ★集計そのものが走っていなければ、0件と報告しない（2026-10-08・Codex関門②）。
    //     「読めなかった」を「支払い待ちは無い」と言うと、締まらなくなる直前に気づけない。
    if (_daysLeft <= 7 && meta.pendingPayMembers == null) {
      add('pending_payment_unknown', '請求', 'high', 1,
          '支払い待ちの件数が分かりません（消化ペースの集計が走っていない）。'
          + '月末まで' + _daysLeft + '日。`remaining` の args.quotaTable で手で確かめてください。');
    }
  } catch (e) {
    add('pending_payment_check_fail', '請求', 'high', 1,
        '支払い待ちの点検そのものが失敗しました: ' + (e && e.message));
  }
  _done('支払い待ち');

  _step('翌月の解放');
  // ---- 解放日に「翌月の契約が無くて案内を送れなかった人」（2026-10-08）----
  //   ★解放の判定は25日にしか走らない。その日に翌月の契約が入っていなければ、
  //     **後から入れても案内は飛ばない。** ここで出さないと誰も気づかない。
  //   運用：翌月の契約は24日までに入れる。入れ忘れた月はここに出る。
  try {
    var om = [];
    try { om = JSON.parse(_lbProp('LB_NUDGE_OPEN_MISS') || '[]'); } catch (e) { om = []; _bad(); }
    if (Object.prototype.toString.call(om) === '[object Array]' && om.length) {
      var last = om[0];
      var lastN = Number(last && last.n || 0);
      //   直近の解放日ぶんだけ見る（過去の記録は残すが、毎日は言わない）
      if (lastN && (now.getTime() - Number(last.at || 0)) <= 10 * 86400000) {
        add('nudge_open_miss', 'リマインド', 'warn', lastN,
            String(last.monthKey || '') + 'の解放日に、翌月を覆う契約が無くて案内を送れなかった方が'
            + lastN + '名います。解放日（25日）にしか判定しないため、**いま契約を入れても案内は飛びません。**'
            + '翌月の契約は24日までに入れてください。該当者は nudgePreview の対象外一覧（nextMonthNoPlan）で分かります。');
      }
    }
  } catch (e) { _bad(); }
  // ---- 翌月の空き枠が開いているか（設計57・2026-11-25）----
  //   ★25日以降だけ、枠の計算 buildAvailableSlots を翌月だけで呼ぶ（書き込みなし・シートは読まない）。24日までは何も読まない。
  //     顧客向けトレーナーのカレンダーが読めない・時間が足りないときは next_month_slots_unknown（0日とは言わない）
  try {
    var nmo = lbNextMonthOpenCheck(now.getTime(), Date.now() - _hcT0);
    if (nmo && nmo.kind === 'unknown') add('next_month_slots_unknown', '翌月の解放', 'warn', 1, nmo.detail, nmo.safe);
    if (nmo && nmo.kind === 'none') add('next_month_slots_none', '翌月の解放', 'warn', 1, nmo.detail, nmo.safe);
    if (nmo && nmo.kind === 'open') add('next_month_open', '翌月の解放', 'info', nmo.count, nmo.detail);
  } catch (e) {
    add('next_month_check_fail', '翌月の解放', 'warn', 1, '翌月の空き枠の点検そのものが失敗しました: ' + _lbErrType(e));
  }
  _done('翌月の解放');

  _step('二重書き');
  // ---- 二重書き（段階3-a・2026-10-08）----
  //   ★新しいトリガーは作らない。この日次点検に相乗りする（上限20本・設計第4節）。
  //   「14日連続で食い違い0件」を待つ代わりに、**毎日照合して食い違いを見つける。**
  //   放置すると積み上がる（2026-10-08 朝、一晩で1名ズレた）。
  try {
    var dw = lbDwDailyCheck(dryRun);
    for (var dwi = 0; dwi < dw.length; dwi++) {
      add(dw[dwi].key, '二重書き', dw[dwi].severity, dw[dwi].count, dw[dwi].detail);
    }
  } catch (e) {
    add('dualwrite_check_fail', '二重書き', 'high', 1,
        '二重書きの点検そのものが失敗しました: ' + (e && e.message));
  }
  _done('二重書き');

  _step('枠のすぐ押し出し');
  // ---- カレンダーの変更で枠をすぐ押し出す（設計42・2026-11-11）----
  //   ★止まっても誰も気づかない経路にしない。配線の印・昨日の件数・記録の異常を見る
  try {
    var cs = lbCalSlotsDailyCheck(Date.now(), function (k) { return _lbProp(k); });
    for (var csi = 0; csi < cs.length; csi++) add(cs[csi].key, '枠のすぐ押し出し', cs[csi].severity, cs[csi].count, cs[csi].detail);
  } catch (e) {
    add('calslots_check_fail', '枠のすぐ押し出し', 'warn', 1, '点検そのものが失敗しました: ' + (e && e.message));
  }
  // ---- 写しの送信を応答の後ろへ（設計45）：待ちの古さ・送れなかった回・後ろへ回せなかった回 ----
  try {
    var ed = lbEdgeDeferDailyCheck(Date.now(), function (k) { return _lbProp(k); });
    for (var edi = 0; edi < ed.length; edi++) add(ed[edi].key, '写しの後ろ回し', ed[edi].severity, ed[edi].count, ed[edi].detail);
  } catch (e) {
    add('edge_defer_check_fail', '写しの後ろ回し', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  // ---- LINE 通知を応答の後ろへ（設計45b）：30分超の引き渡し（送る側が止まっていても待ちに残さない）→ 待ち・回数の点検 ----
  try {
    if (!dryRun && _hcAlive()) lbNotifyDeferDailyMaint();   // 試し実行（dryRun）では書かない・★書く直前に印を確かめる
    var nd = lbNotifyDeferDailyCheck(Date.now(), function (k) { return _lbProp(k); });
    for (var ndi = 0; ndi < nd.length; ndi++) add(nd[ndi].key, '通知の後ろ回し', nd[ndi].severity, nd[ndi].count, nd[ndi].detail);
  } catch (e) {
    add('notify_defer_check_fail', '通知の後ろ回し', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  // ---- 固定枠の自動予約（設計47）：混雑で保留した会員（対象月ごと・月をまたいでも記録の対象月で出す） ----
  try {
    var abk = lbAutoBookHeldDailyCheck(function (k) { return _lbProp(k); });
    for (var abi = 0; abi < abk.length; abi++) add(abk[abi].key, '固定枠の自動予約', abk[abi].severity, abk[abi].count, abk[abi].detail);
  } catch (e) {
    add('autobook_check_fail', '固定枠の自動予約', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  // ---- ロックの競合（設計47）：対象10操作の BUSY・押し出しが10秒より長く握った秒数・例外・入れ子・記録の異常 ----
  try {
    var lc = lbLockCountDailyCheck(Date.now(), function (k) { return _lbProp(k); });
    for (var lci = 0; lci < lc.length; lci++) add(lc[lci].key, 'ロックの競合', lc[lci].severity, lc[lci].count, lc[lci].detail);
  } catch (e) {
    add('lock_count_check_fail', 'ロックの競合', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('枠のすぐ押し出し');

  _step('数値');
  // ---- トレーナーの数値（設計84）：開いた数・倒れた数・件数の鮮度・答え合わせの差・書き込みの上限・統計の失敗 ----
  try {
    //   ★key はここに字で書く（LB_TRIAGE と表の一致の検査が add('key' を読む）
    var nm = lbNumbersDailyCheck(_edgeQuotaStatus('?numbers=1'), Date.now(), function (k) { return _lbProp(k); });
    for (var nmi = 0; nmi < nm.length; nmi++) {
      var ni = nm[nmi];
      if (ni.key === 'numbers_ok') add('numbers_ok', '数値', 'info', ni.count, ni.detail);
      else if (ni.key === 'numbers_stale') add('numbers_stale', '数値', 'warn', ni.count, ni.detail);
      else if (ni.key === 'numbers_reconcile_diff') add('numbers_reconcile_diff', '数値', 'warn', ni.count, ni.detail);
      else if (ni.key === 'numbers_count_diff') add('numbers_count_diff', '数値', 'warn', ni.count, ni.detail);
      else if (ni.key === 'numbers_write_cap') add('numbers_write_cap', '数値', 'warn', ni.count, ni.detail);
      else if (ni.key === 'numbers_stat_fail') add('numbers_stat_fail', '数値', 'warn', ni.count, ni.detail);
      else if (ni.key === 'numbers_stat_capped') add('numbers_stat_capped', '数値', 'info', ni.count, ni.detail);
      else if (ni.key === 'numbers_fwd_fail') add('numbers_fwd_fail', '数値', 'warn', ni.count, ni.detail);
    }
  } catch (e) {
    add('numbers_check_fail', '数値', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('数値');

  _step('体験の記録');
  // ---- 体験の記録・招待（設計90）：掃除の鮮度・期限切れの残り・直し中・知らせの遅れと stuck・締めた月の来なかった体験・D1 の表の形 ----
  try {
    var _trRows = { tickets: null, notices: null, log: null };
    try { _trRows.tickets = _lbTrialTicketT().rows; } catch (eT1) {}
    try { _trRows.notices = _lbTrialNoticeT().rows; } catch (eT2) {}
    try { _trRows.log = _lbTrialLogT().rows; } catch (eT3) {}
    var _trSt = null; try { _trSt = _edgeQuotaStatus('?trial=1'); } catch (eT4) { _trSt = null; }
    var tc = lbTrialDailyCheck(Date.now(), function (k) { return _lbProp(k); }, _trSt, _trRows);
    //   ★key はここに字で書く（LB_TRIAGE と表の一致の検査が add('key' を読む）
    for (var tci = 0; tci < tc.length; tci++) {
      var ti = tc[tci];
      if (ti.key === 'trial_ok') add('trial_ok', '体験の記録', 'info', ti.count, ti.detail);
      else if (ti.key === 'trial_sweep_stale') add('trial_sweep_stale', '体験の記録', 'warn', ti.count, ti.detail);
      else if (ti.key === 'trial_ticket_overdue') add('trial_ticket_overdue', '体験の記録', 'warn', ti.count, ti.detail);
      else if (ti.key === 'trial_repair') add('trial_repair', '体験の記録', 'warn', ti.count, ti.detail);
      else if (ti.key === 'trial_notice_stuck') add('trial_notice_stuck', '体験の記録', 'warn', ti.count, ti.detail);
      else if (ti.key === 'trial_notice_late') add('trial_notice_late', '体験の記録', 'warn', ti.count, ti.detail);
      else if (ti.key === 'trial_late_noshow') add('trial_late_noshow', '体験の記録', 'warn', ti.count, ti.detail);
      else if (ti.key === 'trial_recon_added') add('trial_recon_added', '体験の記録', 'info', ti.count, ti.detail);
      else if (ti.key === 'trial_push_many') add('trial_push_many', '体験の記録', 'warn', ti.count, ti.detail);
      else if (ti.key === 'trial_schema_bad') add('trial_schema_bad', '体験の記録', 'warn', ti.count, ti.detail);
    }
  } catch (e) {
    add('trial_check_fail', '体験の記録', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('体験の記録');

  _step('ライト');
  // ---- 設計92 ライトコース：入力の誤り（月の途中の開始・チケットのつなぎ・コースの食い違い）と倒れた回数（GAS の LB_LIGHT_STAT・Worker の light_stat） ----
  //   ★数と鍵だけ（氏名・顧客IDは出さない）。スイッチが off でも台帳の長さの読み（resv:*）は数える
  try {
    //   （typeof の守り：点検の段だけを取り出して走らせる検査ではライトの区切りが無い。GAS では全ファイルが同じ大域にある）
    var lg = [];
    if (typeof lbLightDailyCheck === 'function' && typeof _lbLightDayYmd === 'function' && typeof LB_LIGHT !== 'undefined') {
      var _lgW = null; try { _lgW = _edgeQuotaStatus('?light=1'); } catch (eLg) { _lgW = null; }
      lg = lbLightDailyCheck(Date.now(), function (k) { return _lbProp(k); }, _lgW);
    }
    //   ★key はここに字で書く（LB_TRIAGE と表の一致の検査が add('key' を読む）
    for (var lgi = 0; lgi < lg.length; lgi++) add('light_input_bad', 'ライト', 'warn', lg[lgi].count, lg[lgi].detail);
  } catch (e) {
    add('light_check_fail', 'ライト', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('ライト');

  _step('まとめのLINE');
  // ---- 設計111 今日のまとめの LINE：前日に送れなかった（failed）・届いたか分からない（lost）の数（Worker の karte_summary_sends）。数と理由だけ ----
  try {
    var sm = [];
    if (typeof lbSummaryDailyCheck === 'function') sm = lbSummaryDailyCheck(_edgeQuotaStatus('?summary=1'), Date.now());
    //   ★key はここに字で書く（LB_TRIAGE と表の一致の検査が add('key' を読む）
    for (var smi = 0; smi < sm.length; smi++) add('summary_send_fail', 'まとめのLINE', 'warn', sm[smi].count, sm[smi].detail);
  } catch (e) {
    add('summary_check_fail', 'まとめのLINE', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('まとめのLINE');

  _step('タスク');
  // ---- 設計113 タスク連携：見回りが止まった・保留（hold）・写しの途中・送れなかった通知・LINE が届かない人・回の作成の遅れ・上限（Worker の ?taskhub=1）。数と理由だけ・名前なし ----
  try {
    var th = [];
    if (typeof lbTaskHubDailyCheck === 'function') th = lbTaskHubDailyCheck(_edgeQuotaStatus('?taskhub=1'), Date.now());
    //   ★key はここに字で書く（LB_TRIAGE と表の一致の検査が add('key' を読む）
    for (var thi = 0; thi < th.length; thi++) add('taskhub_warn', 'タスク', 'warn', th[thi].count, th[thi].detail);
  } catch (e) {
    add('taskhub_check_fail', 'タスク', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('タスク');
  _step('担当替え');
  // ---- 設計82 §14：担当替えの直し直し（元の担当の予定の残り・B1 の説明欄）と知らせの失敗の数。直すのは試し実行でなく印が生きているときだけ ----
  //   ★数だけ（氏名・予約ID を出さない）。直すのは書き込みのロックの中で照合が全部合うものだけ（合わなければ reassign_fix_owner）
  try {
    //   （typeof の守り：点検の段だけを取り出して走らせる検査では担当替えの区切りが無い。GAS では全ファイルが同じ大域にある）
    if (typeof lbReassignDailyCheck === 'function') {
      var _ra = lbReassignDailyCheck(Date.now(), !dryRun && _hcAlive(), (typeof bm !== 'undefined' && bm) ? bm : null);
      add('reassign_ok', '担当替え', 'info', 1, _ra.line);
      add('reassign_fix_left', '担当替え', 'warn', _ra.left, '担当替えの後に残った元の担当の予定・B1 の説明欄の直し直しが ' + _ra.left + ' 件残っています（読めなかった・ロックが混んだ＝明日もう一度）');
      add('reassign_fix_owner', '担当替え', 'warn', _ra.owner + _ra.expired + _ra.unrecorded + (_ra.broken ? 1 : 0),
          '担当替えの直し直しで照合が合わず消さなかった ' + _ra.owner + ' 件・直せないまま開始を過ぎた ' + _ra.expired + ' 件・記録できなかった ' + _ra.unrecorded + ' 件' + (_ra.broken ? '・記録 LB_REASSIGN_FIX が壊れている' : '')
          + '。元の担当のカレンダーと B1 を見て直し、終えたら lbReassignFixClear を押してください');
    }
  } catch (e) {
    if (e && e.lbLeaseLost) throw e;
    add('reassign_check_fail', '担当替え', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('担当替え');

  _step('カルテのAI');
  // ---- カルテの AI 振り分け（設計39・2026-11-12）----
  //   ★切替が off で0件は「未使用」（info）。失敗が続いた・上限・鍵なし・読みの未登録（切替が開いているとき）は warn
  try {
    var ka = lbKarteAiDailyCheck(_edgeQuotaStatus('?karteai=1'));
    for (var kai = 0; kai < ka.length; kai++) add(ka[kai].key, 'カルテのAI', ka[kai].severity, ka[kai].count, ka[kai].detail);
  } catch (e) {
    add('karte_ai_check_fail', 'カルテのAI', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
  }
  _done('カルテのAI');

  _step('契約の入力');
  // ---- 契約の入力（2026-11-03・設計28 の付帯）----
  //   ★顧客IDが空の同名の契約行が1つでもあると、D1 への契約の送信が全員分止まる（PushToEdge.js _edgeCalcContracts）。
  //     日次点検にも出ていなかった（静かに壊れる経路）。原因（ID の空欄）と結果（送信の停止）の両方を見る
  try {
    var ci = lbContractInputCheck();
    for (var cii = 0; cii < ci.length; cii++) add(ci[cii].key, '契約の入力', ci[cii].severity, ci[cii].count, ci[cii].detail);
  } catch (e) {
    add('contract_input_check_fail', '契約の入力', 'warn', 1, '契約の入力の点検そのものが失敗しました: ' + (e && e.message));
  }
  _done('契約の入力');

  _step('書き込みの比較');
  // ---- 設計54 S1a：予約の確定を Worker でも判定して比べる（write-shadow）・booking_metrics の保護 ----
  //   ★保護が置かれていて booking_metrics に書けなかった事実（失敗の記録・台帳との比較）があれば、印つきの保護を外して元に戻す。
  //     自己修理のモードに関係なく行う（S1a の前の状態に戻すだけ）。副作用の直前に印を確かめる（I-H21）
  try {
    var wsr = lbWriteShadowDailyCheck(now.getTime());
    if (wsr.danger) add('ws_danger', '書き込みの比較', 'warn', wsr.danger, '危険側の食い違い（GAS が断り Worker が通した）が前日 ' + wsr.danger + ' 件');
    if (wsr.notRunning) add('ws_not_running', '書き込みの比較', 'warn', wsr.notRunning, '比べる対象が前日 ' + wsr.notRunning + ' 件あるのに Worker の記録が0件');
    if (wsr.partial) add('ws_partial', '書き込みの比較', 'warn', wsr.partial, '比べる対象と Worker の記録が合わない（欠け ' + wsr.partial + ' 件・' + wsr.partialWhere + '）');
    if (wsr.backlog) add('ws_backlog', '書き込みの比較', 'info', wsr.backlog, '期限で顧客IDだけ消した行・送る側のロックの取りこぼしがある');
    if (wsr.unprotected) add('metrics_unprotected', '書き込みの比較', 'warn', 1, 'booking_metrics の保護が無い・崩れている・行が動いた（送るのを止めています）');
    if (wsr.eraseStuck) add('ws_erase_stuck', '書き込みの比較', 'warn', wsr.eraseStuck, '顧客IDを消す照合が同じ行で続けて失敗し、その行を飛ばしています（' + (wsr.eraseStuckWhere || '') + '・保護の崩れか不具合の印）');
    if (wsr.protectBlocked) add('metrics_protect_blocked', '書き込みの比較', 'warn', 1, '書き手が同じアカウントか確かめられず、保護を置きませんでした');
    if (wsr.writeFail) {
      add('metrics_write_fail', '書き込みの比較', 'warn', wsr.writeFail, 'booking_metrics に書けなかった（' + wsr.writeFailWhy + '）。印つきの保護を外して元に戻します');
      if (!dryRun) { _hcNeed(); _lbWsUnprotect(); _lbWsFailConsume(wsr.failSeen); }
    }
  } catch (e) {
    if (e && e.lbLeaseLost) throw e;   // ★印を失ったら外へ（I-H21）
    add('ws_check_fail', '書き込みの比較', 'warn', 1, '書き込みの比較の点検そのものが失敗しました: ' + _lbErrType(e));
  }
  _done('書き込みの比較');

  _step('支払いの写し');
  // ---- 支払いの写し（設計75 §16）：送った・印だけ・PAY off・失敗の数（静かに止まっていないか）----
  try {
    var ps = lbPaySnapDailyCheck(Date.now(), function (k) { return _lbProp(k); });
    if (ps.state === 'broken') add('pay_snap_stat_broken', '支払いの写し', 'warn', 1, ps.line);
    else if (ps.state === 'quiet') add('pay_snap_quiet', '支払いの写し', 'warn', 1, ps.line);
    else if (ps.state === 'fail') add('pay_snap_fail', '支払いの写し', 'warn', ps.n, ps.line);
    else if (ps.state === 'ok') add('pay_snap_ok', '支払いの写し', 'info', 1, ps.line);
  } catch (e) {
    add('pay_snap_check_fail', '支払いの写し', 'warn', 1, '点検そのものが失敗しました: ' + String((e && e.name) || 'Error'));
    _bad();
  }
  _done('支払いの写し');

  _step('保全部隊の見張り');
  // ---- 保全部隊（会社の決定0208）：部隊が最後に読んだ時刻。26時間読まれていなければ squad_quiet（C）----
  //   ★Worker の /quota/status?squad=1 に相乗り（新しいトリガー・窓口を GAS に足さない）。read_on=false（鍵の欄が空・off）は数えない
  //   ★応答の形が違う（古い Worker 等）は判定できない＝squad_check_fail（閉じない）
  try {
    var sqs = _edgeQuotaStatus('?squad=1');
    var sq = sqs && sqs.squad;
    if (!sq || typeof sq.read_on !== 'boolean' || typeof sq.quiet !== 'boolean') throw new Error('shape');
    add('squad_quiet', '保全部隊', 'warn', (sq.read_on && sq.quiet) ? 1 : 0,
        '保全部隊（Mac の定時点検）が26時間以上、状態を読んでいません。Mac が眠っているか、launchd の部隊が止まっています', { facts: [] });
    _done('保全部隊の見張り');
  } catch (e) {
    if (e && e.lbLeaseLost) throw e;
    add('squad_check_fail', '保全部隊', 'warn', 1, '保全部隊の見張りの点検そのものが失敗しました: ' + _lbErrType(e));
  }

  } catch (eCut) {
    if (!(eCut && eCut.lbHcTimeUp)) throw eCut;   // 印を失った・ほかの例外は今どおり外へ
    _hcCut = { at: String(eCut.lbHcAt || ''), ms: Number(eCut.lbHcMs) || 0 };
    _hcSteps.push(_hcCut.at + '=cut');
    _stepWrite('打ち切り@' + _hcCut.at + '@' + _hcCut.ms + 'ms / ' + _hcSteps.join(' '));
    //   段の名前と秒数だけ（固定の文字と数）。完走ではない＝要約・DONE は書かない（自己修理は動かない）。
    //   ★この key は要約に載らない（打ち切った回は _lbHealthSave を呼ばない）＝LB_TRIAGE・振り分け表・部隊の SQ_KEYS には足さない
    add('health_partial', '定期処理', 'warn', 1,
        '日次点検が時間の上限（6分）に近づいたため「' + _hcCut.at + '」から先の段を見ずに打ち切りました（開始から'
        + Math.round(_hcCut.ms / 1000) + '秒）。完走の印は書いていません。重い段は Script Properties の LB_HEALTH_STEP（段=経過ミリ秒）で分かります',
        { facts: [] });
  }

  _step('記録');
  // ---- 記録（推移が見えるよう追記）----
  if (!dryRun) _hcNeed();   // ★書く直前に印を確かめる（I-H21）
  if (!dryRun) {
    try {
      var ss2 = _lbSs(); var sh = ss2.getSheetByName(LB_HEALTH_SHEET);
      if (!sh) { sh = ss2.insertSheet(LB_HEALTH_SHEET); sh.getRange(1, 1, 1, LB_HEALTH_COLS.length).setValues([LB_HEALTH_COLS]).setFontWeight('bold'); sh.setFrozenRows(1); }
      var stampCell2 = "'" + stamp;
      var rows = issues.length
        ? issues.map(function (x) { return [stampCell2, x.area, x.severity, x.count, x.detail]; })
        : [[stampCell2, '—', 'ok', 0, '問題なし']];
      sh.insertRowsAfter(1, rows.length);
      sh.getRange(2, 1, rows.length, LB_HEALTH_COLS.length).setValues(rows);
    } catch (e) { Logger.log('health_status記録失敗: ' + e.message); }
  }

  // ---- 悪化したときだけ知らせる（同じ問題を毎日送らない）----
  var prev = {}; try { prev = JSON.parse(_lbProp('LB_HEALTH_PREV') || '{}'); } catch (e) { prev = {}; }
  var worsened = issues.filter(function (x) { return x.severity !== 'info' && x.count > Number(prev[x.key] || 0); });
  var cur = {};
  //   ★打ち切った回は、見ていない段の key を消さない（前回の数を引き継ぐ）。消すと、次に完走した点検が同じ数を「悪化」として送り直す
  if (_hcCut) for (var pk in prev) if (prev.hasOwnProperty(pk)) cur[pk] = prev[pk];
  issues.forEach(function (x) { cur[x.key] = x.count; });
  if (!dryRun) _hcNeed();
  if (!dryRun) { try { PropertiesService.getScriptProperties().setProperty('LB_HEALTH_PREV', JSON.stringify(cur)); } catch (e) {} }

  var report = ['【システム点検】' + stamp, ''];
  if (!issues.length) report.push('問題は見つかりませんでした。');
  ['high', 'warn', 'info'].forEach(function (sev) {
    var g = issues.filter(function (x) { return x.severity === sev; });
    if (!g.length) return;
    report.push((sev === 'high' ? '🔴 至急' : sev === 'warn' ? '⚠️ 要確認' : 'ℹ️ 参考') + '：');
    g.forEach(function (x) { report.push('・[' + x.area + '] ' + x.count + '件 ' + x.detail); });
    report.push('');
  });
  var txt = report.join('\n');
  Logger.log(txt);

  if (!dryRun && worsened.length) _hcNeed();
  if (!dryRun && worsened.length) {
    var to = _lbAlertEmail();
    if (to) {
      var body = '前回より悪化した項目があります。\n\n'
        + worsened.map(function (x) { return '・[' + x.area + '] ' + x.detail + '（' + (prev[x.key] || 0) + '件 → ' + x.count + '件）'; }).join('\n')
        + '\n\n---- 全体 ----\n' + txt;
      try { GmailApp.sendEmail(to, '【要対処】システム点検で' + worsened.length + '件の悪化', body); }
      catch (e) { Logger.log('点検メール送信失敗: ' + e.message); }
    }
  }

  // ---- 自己修理 P1：氏名を外した要約・案件台帳・完走の印・オーナーへの通知（★最後に1回で・§4-2）----
  //   dry-run では書かない。印を失った（期限切れ・奪われた）実行は書かない（I-H21・I-H27）
  var _hcSaved = null;
  if (!dryRun && _hcCut) { try { _lbSquadCount('skipped_time'); } catch (eSc) {} }   // ★打ち切った回は要約・DONE・部隊への要約を書かない
  if (!dryRun && !_hcCut) {
    _hcNeed();
    try { _hcSaved = _lbHealthSave(issues, _hcCheckId, _hcChecked, _hcG, _hcSkipPrev); }
    catch (eHs) { _hcSaved = { saved: false, why: 'exception' }; Logger.log('要約の保存に失敗: ' + _lbErrType(eHs)); }
    Logger.log('自己修理 P1 の要約: ' + JSON.stringify(_hcSaved));
    try { _lbHealthSaveNote(_hcSaved, _hcCheckId, _hcG); }   // ★黙らない：次の点検が heal_save_fail で知らせる（I-H33）
    catch (eSn) { Logger.log('保存の結果を残せませんでした: ' + _lbErrType(eSn)); }
    //   ★保全部隊へ要約を送る（完走の印 LB_HEALTH_DONE を書いた後・会社の決定0208 §3-1）。残り30秒未満なら送らず数える
    try {
      if (Date.now() - _hcT0 > LB_SQUAD.CHECK_LEFT_MS) _lbSquadCount('skipped_time');
      else lbSquadSend('digest');
    } catch (eSq) {}
  }
  return { stamp: stamp, issues: issues, worsened: worsened.length, notified: (!dryRun && worsened.length > 0),
           checkId: _hcCheckId, checked: _hcChecked.slice(), saved: _hcSaved,
           partial: _hcCut ? _hcCut.at : '', steps: _hcSteps.slice() };
  } catch (eLease) {
    if (!(eLease && eLease.lbLeaseLost)) throw eLease;
    //   ★印を失った点検は、ここで何もせずに終える（他人の印は放さない＝_lbLeaseRelease が owner を見る）
    Logger.log('dailyHealthCheck: 印を失ったので以降の副作用をせずに終えます（' + _hcG.why + '）');
    return { stamp: '', skipped: _hcG.why || 'lost', leaseLost: true, issues: [], worsened: 0, notified: false };
  } finally {
    _lbLeaseRelease(_hcLease.owner);
  }
}
// 送信も記録もせず、内容だけ確認する
function runHealthCheckDryRun() { return dailyHealthCheck(true); }

// ============================================================
// 自己修理 P1（AI なし）・氏名を外した要約・案件台帳・練習モード（2026-11-23）
//   設計＝30_projects/personal-training/ops/design-self-heal-P1.md 第5版（関門①4回目で条件付き実装可・決定0201）
//   振り分け＝ops/booking-health-triage.md。不変条件＝ops/MODEL.md I-H1〜I-H28
//
//   ★何をするか
//     点検（dailyHealthCheck・7時）の後、lbNudgeDaily（10時）の最後に相乗りした lbSelfHeal が**本当に安全な2つだけ**を直す
//     （専用のトリガーは作らない＝本番のトリガーは18本で上限20に近い・CEO 裁定 2026-11-23）：
//       trigger_missing      … 足りない処理名のトリガーを1本ずつ足す（消さない・足した後18本以下）
//       cancel_notes_unready … setupCancelNotesSheet（空のシートの見出しだけを書き直す・データ行があれば触らない）
//     直ったかは**次の点検が完走して、その段が例外なく終わり、key が無い**ことでだけ決める（I-H2）。
//   ★倒れる向き：判定できないときは直さない・閉じない（unknown）。
//   ★モード SELF_HEAL_MODE：off／practice／on。未設定・不正値は practice（I-H7）。
// ============================================================
var LB_HEAL = {
  LEASE_PROP: 'LB_HEALTH_LEASE',          // 借りる印 {owner, until, entry}
  SKIP_PROP: 'LB_HEALTH_SKIP',            // 見送りの記録 {count, last, entry, why}
  STATUS_PROP: 'LB_HEALTH_STATUS',        // 氏名を外した要約
  SINCE_PROP: 'LB_HEALTH_SINCE',          // key ごとの「いつから出ているか」(ms)
  DONE_PROP: 'LB_HEALTH_DONE',            // 完走した最大の check_id
  MODE_PROP: 'SELF_HEAL_MODE',
  HEAL_LAST_PROP: 'LB_SELFHEAL_LAST',     // lbSelfHeal の開始
  HEAL_DONE_PROP: 'LB_SELFHEAL_DONE',     // lbSelfHeal の完走
  WATCH_FROM_PROP: 'LB_SELFHEAL_WATCH_FROM',
  PRACTICE_FROM_PROP: 'LB_SELFHEAL_PRACTICE_FROM',
  DIGEST_DATE_PROP: 'LB_OWNER_DIGEST_DATE',
  WOULD_WAKE_PROP: 'LB_SQUAD_WOULD_WAKE',
  DONE_FUTURE_MS: 5 * 60000,              // これより先の DONE は壊れている（保存の失敗を解除しない・関門②）
  SAVE_LAST_PROP: 'LB_HEALTH_SAVE_LAST',   // 最後の保存の結果 {saved, why, check_id, header_repaired, repairs}（2026-11-24・I-H32/I-H33）
  LEASE_MS: 35 * 60000,                   // ★どの実行上限（30分）よりも長い。段ごと・副作用ごとに延ばす。
                                          //   2026-11-28 に10分へ短くする案は関門②で差し戻し：実行の上限が未確認（10/10 に手で回した点検が557秒）で、
                                          //   延長の直後の外部送信（_lbPushOnce の UrlFetch・GmailApp）が10分以内に終わる保証がコードに無い。
                                          //   代わりに点検を開始4分で打ち切る（CHECK_SOFT_MS）＝時間切れで印が残る回そのものを減らす
  CHECK_SOFT_MS: 240000,                  // ★日次点検：関数の開始からこれを過ぎたら次の段に入らず、記録とメールだけして終える（打ち切り・DONE は書かない）。
                                          //   残りの約2分で最後の段・記録・メール。2026-11-26 07:52 を最後に完走しなくなった（11/28 は時間切れの見立て）
  ACQ_TRIES: 6,                           // ★日次点検：印を取るときの ScriptLock が混んでいたら試す回数（11/27 は1回の 300ms で lock_busy・1日分の点検が消えた）
  ACQ_GAP_MS: 2000,                       //   その間の待ち（ロックの外で sleep）
  LEASE_FUTURE_MAX_MS: 2 * 3600000,       // これより先の期限は壊れた印
  LOCK_MS: 300,                           // ScriptLock は印を取る・延ばす・放す瞬間だけ
  BUSY_MARGIN_MS: 5 * 60000,              // 点検の段の進行（読み取り）だけ：ロックが取れず延ばせなくても、手元の期限の残りがこれ以上なら続ける
  SURE_TRIES: 3,                          // 副作用の直前：延長できるまで tryLock(300ms) を試す回数
  NUDGE_TOTAL_MS: 5 * 60000,              // lbNudgeDaily の開始から修理の終わりまで（6分の上限に余白）
  MIN_HEAL_MS: 60000,                     // 修理の予算がこれ未満なら始めない（no_time）
  TRIGGER_MAX: 18,                        // 足した後の総数の上限（普段の本数を超えない＝元に戻すだけ・CEO 裁定 2026-11-23）
  MAX_ATTEMPTS: 3,
  BUDGET_MS: 4 * 60000,
  FRESH_MS: 26 * 3600000,
  PRACTICE_LONG_MS: 14 * 86400000,
  NOTIFY_MAX_TRIES: 3,
  LIST_MAX: 20,
  SHEET: 'incidents',
  COLS: ['id', 'key', 'cls', 'stage', 'opened_at', 'last_seen', 'closed_at', 'count_first', 'count_last',
         'attempts', 'would_attempts', 'last_action', 'status', 'notified_at', 'notify_code', 'notify_tries', 'notify_state']
};

//   key → [区分, それを測る段]。booking-health-triage.md と一致すること（I-H10・self-heal-triage.test.js）
//   区分 A＝GAS が直す／AB＝点検そのものの失敗（P1 では B と同じく直さない）／B＝部隊／C＝オーナー／info＝記録だけ（案件にしない）
//   ★表に無い key は B（段は add した時の段で閉じる）
var LB_TRIAGE = {
  trigger_missing: ['A', 'トリガーの揃い'], cancel_notes_unready: ['A', 'キャンセル理由'],
  cancel_notes_check_fail: ['AB', 'キャンセル理由'],
  trigger_dup: ['B', 'トリガーの揃い'], sync_stale: ['B', '定期処理の鮮度'], sync_never: ['B', '定期処理の鮮度'],
  gen_behind_stuck: ['B', '世代の追いつき'], gen_write_behind: ['B', '世代の追いつき'],
  gen_behind_no_time: ['B', '世代の追いつき'], gen_write_behind_no_time: ['B', '世代の追いつき'],
  reminder_stale: ['B', '定期処理の鮮度'], notify_retry_stalled: ['B', '通知'], pace_fail: ['B', '会員データ'],
  shadow_sweep_stale: ['B', '通知'], shadow_sweep_expired: ['B', '通知'], shadow_sweep_short: ['B', '通知'],
  datahealth_fail: ['AB', '予約データ'], orphan_fail: ['AB', 'カレンダー'], metrics_fail: ['AB', '通知'],
  notify_retry_read_fail: ['AB', '通知'], consec_read_fail: ['AB', '通知'], shadow_sweep_read_fail: ['AB', '通知'],
  trigger_check_fail: ['AB', 'トリガーの揃い'], pending_payment_check_fail: ['AB', '支払い待ち'],
  dualwrite_check_fail: ['AB', '二重書き'], calslots_check_fail: ['AB', '枠のすぐ押し出し'],
  contract_input_check_fail: ['AB', '契約の入力'], d1_allow_unreadable: ['AB', '世代の追いつき'],
  booking_error: ['B', '通知'], notify_fail: ['B', '通知'], notify_retry_pending: ['B', '通知'],
  notify_queue_write_fail: ['B', '通知'], nudge_lock_miss: ['B', 'うながしの取りこぼし'], nudge_open_miss: ['B', '翌月の解放'],
  consec_display_miss: ['B', '通知'], register_fail: ['B', '通知'],
  cancel_notes_save_fail: ['B', 'キャンセル理由'], cancel_notes_purge_late: ['B', 'キャンセル理由'], cancel_notes_purge_backlog: ['B', 'キャンセル理由'],
  vacancy_stale: ['B', '空き枠のお知らせ'],
  both_fail: ['B', '世代の追いつき'], both_fail_broken: ['B', '世代の追いつき'], both_fail_overflow: ['B', '世代の追いつき'],
  d1_read_none: ['B', '世代の追いつき'], dualwrite_too_large: ['B', '世代の追いつき'], dup_pack_prefix: ['B', '世代の追いつき'],
  edge_push_off: ['B', '押し出しの元栓'], gen_behind_capacity: ['B', '世代の追いつき'],
  shadow_diff: ['B', 'shadowの心拍'], shadow_idle: ['B', 'shadowの心拍'], shadow_incomplete: ['B', 'shadowの心拍'],
  shadow_sweep_state_broken: ['B', '通知'], trigger_near_limit: ['B', 'トリガーの揃い'],
  trigger_create_fail: ['B', 'トリガーの揃い'], job_lock_miss: ['B', '作業依頼のロック'],
  member_broken: ['B', '会員データ'], resv_dup_ev: ['B', '予約データ'], resv_dup_slot: ['B', '予約データ'],
  resv_unlinked: ['B', '予約データ'], cal_missing: ['B', 'カレンダー'], cal_orphan: ['B', 'カレンダー'],
  cal_missing_tr: ['B', 'カレンダー'], cal_orphan_tr: ['B', 'カレンダー'],
  quota_exhausted: ['C', 'LINE通数'], notify_alert_unsent: ['C', '通知'],
  pending_payment_overage_urgent: ['C', '支払い待ち'], pending_payment_overage: ['C', '支払い待ち'],
  pending_payment_unknown: ['C', '支払い待ち'], quota_near: ['C', 'LINE通数'],
  cal_manual: ['info', 'カレンダー'], cancel_notify_slow: ['info', 'キャンセル理由'], consec_counts: ['info', '通知'],
  d1_read_served: ['info', '世代の追いつき'], gen_behind: ['info', '世代の追いつき'], member_nocontract: ['info', '会員データ'],
  resv_future: ['info', '予約データ'], transfer_seen: ['info', '予約データ'],
  //   ★カルテの key は cancel_notes の key から離して置く（gas-cancel-reason 11-7 の近さの検査に当たらないため・意味は無い）
  karte_ai_check_fail: ['AB', 'カルテのAI'],
  //   P1 で足した見張り（振り分け表の「P1 で足した key」）
  health_skipped: ['B', '自己修理の見張り'], selfheal_stale: ['B', '自己修理の見張り'],
  heal_save_fail: ['B', '自己修理の見張り'],   // 2026-11-24：要約・台帳・完走の印を保存できなかった（I-H33）
  selfheal_watch_fail: ['B', '自己修理の見張り'],   // 2026-11-24：見張りの段そのものが落ちた（関門②）
  selfheal_practice_long: ['info', '自己修理の見張り'],
  //   設計54 S1a で足した見張り（振り分け表の「P1 で足した key」の後半）。★A にしない：保護を外すのは日次点検の段の中で行い、
  //     lbSelfHeal の修理ではない（LB_HEAL_KEYS・I-H12 は変えない）
  ws_danger: ['B', '書き込みの比較'], ws_not_running: ['B', '書き込みの比較'], ws_partial: ['B', '書き込みの比較'],
  metrics_unprotected: ['B', '書き込みの比較'], metrics_protect_blocked: ['B', '書き込みの比較'],
  metrics_write_fail: ['B', '書き込みの比較'], ws_check_fail: ['AB', '書き込みの比較'], ws_erase_stuck: ['B', '書き込みの比較'],
  ws_backlog: ['info', '書き込みの比較'],
  //   設計57 で足した見張り（翌月の空き枠・25日以降だけ）
  next_month_slots_none: ['B', '翌月の解放'], next_month_slots_unknown: ['B', '翌月の解放'],
  next_month_check_fail: ['AB', '翌月の解放'], next_month_open: ['info', '翌月の解放'],
  //   保全部隊の見張り（会社の決定0208）：部隊（Mac の定時点検）が26時間読んでいない／その点検そのものの失敗
  squad_quiet: ['C', '保全部隊の見張り'], squad_check_fail: ['AB', '保全部隊の見張り'],
  //   設計75 §16：支払いの写し（送った・印だけ・PAY off・失敗の数）。顧客に直接の害は無い（オーナーの支払いの画面だけ）＝B
  pay_snap_quiet: ['B', '支払いの写し'], pay_snap_fail: ['B', '支払いの写し'], pay_snap_stat_broken: ['B', '支払いの写し'],
  pay_snap_check_fail: ['AB', '支払いの写し'], pay_snap_ok: ['info', '支払いの写し'],
  //   設計84：トレーナーの数値（社内の数字・顧客に直接の害は無い）＝B
  numbers_ok: ['info', '数値'], numbers_stale: ['B', '数値'], numbers_reconcile_diff: ['B', '数値'], numbers_count_diff: ['B', '数値'],
  numbers_write_cap: ['B', '数値'], numbers_stat_fail: ['B', '数値'], numbers_stat_capped: ['info', '数値'], numbers_fwd_fail: ['B', '数値'],
  numbers_check_fail: ['AB', '数値'],
  //   設計90：体験の記録・招待（顧客に届く知らせと枠の押さえ）。招待の押さえ・直し中は枠に効く＝B
  trial_ok: ['info', '体験の記録'], trial_sweep_stale: ['B', '体験の記録'], trial_ticket_overdue: ['B', '体験の記録'], trial_repair: ['B', '体験の記録'],
  trial_notice_stuck: ['B', '体験の記録'], trial_notice_late: ['B', '体験の記録'], trial_late_noshow: ['C', '体験の記録'], trial_recon_added: ['info', '体験の記録'],
  trial_push_many: ['B', '体験の記録'], trial_schema_bad: ['B', '体験の記録'], trial_check_fail: ['AB', '体験の記録'],
  //   設計92：ライトコース（入力の誤り・倒れた回数）。倒れた向きは60分＝顧客に誤った数字は出ない＝B
  light_input_bad: ['B', 'ライト'], light_check_fail: ['AB', 'ライト'],
  //   設計111：今日のまとめの LINE が送れなかった（お客様に届かないだけ・数字の誤りは出ない）＝B
  summary_send_fail: ['B', 'まとめのLINE'], summary_check_fail: ['AB', 'まとめのLINE'],
  //   設計113：タスク連携の通知・見回りが止まった（お客様には届かない社内の知らせ・数字の誤りは出ない）＝B
  taskhub_warn: ['B', 'タスク'], taskhub_check_fail: ['AB', 'タスク'],
  //   設計82 §14：担当替えの直し直し（元の担当の予定の残り＝枠が塞がる・B1 の説明欄）。照合が合わない・期限切れ・記録できないはオーナー＝C
  reassign_ok: ['info', '担当替え'], reassign_fix_left: ['B', '担当替え'], reassign_fix_owner: ['C', '担当替え'], reassign_check_fail: ['AB', '担当替え']
};
function _lbTriage(key) {
  var t = LB_TRIAGE.hasOwnProperty(key) ? LB_TRIAGE[key] : null;
  return t ? { cls: t[0], stage: t[1], known: true } : { cls: 'B', stage: '', known: false };
}

//   修理してよい処理名（dailyHealthCheck の必須一覧 8 つのうち dailyHealthCheck 以外の 7 つ）
var LB_HEAL_TARGETS = ['lbNudgeDaily', 'sendLineReminders', 'pushToEdgeLight', 'pushToEdgeFullSync', 'dailySync', 'edgeJobPoll', 'syncContractStatus'];
//   処理名 → 作り方（★既存の設定関数と同じ組み立て。I-H18 で setup* を身代わりの ScriptApp で動かして突き合わせる）
//   setupCalSyncTrigger（lbCalSyncTick）は必須一覧に無い＝対象外
var LB_HEAL_SCHEDULE = {
  lbNudgeDaily: function () { return ScriptApp.newTrigger('lbNudgeDaily').timeBased().everyDays(1).atHour(10).inTimezone(SETTINGS.TIMEZONE); },
  sendLineReminders: function () { return ScriptApp.newTrigger('sendLineReminders').timeBased().everyDays(1).atHour(12).inTimezone(SETTINGS.TIMEZONE); },
  syncContractStatus: function () { return ScriptApp.newTrigger('syncContractStatus').timeBased().everyDays(1).atHour(3).inTimezone(SETTINGS.TIMEZONE); },
  dailySync: function () { return ScriptApp.newTrigger('dailySync').timeBased().everyHours(6); },
  pushToEdgeLight: function () { return ScriptApp.newTrigger('pushToEdgeLight').timeBased().everyMinutes(15); },
  pushToEdgeFullSync: function () { return ScriptApp.newTrigger('pushToEdgeFullSync').timeBased().atHour(4).everyDays(1); },
  edgeJobPoll: function () { return ScriptApp.newTrigger('edgeJobPoll').timeBased().everyMinutes(1); }
};
//   EDGE_URL・EDGE_SECRET が無ければ足さない（設定が無いのに動かしても失敗が積もるだけ）
var LB_HEAL_NEEDS_EDGE = { edgeJobPoll: 1, pushToEdgeLight: 1, pushToEdgeFullSync: 1 };

//   要約に出してよい facts（key ごとの一覧・★自由な文字は通さない。I-H13）
var LB_FACT_ENUM = {
  trigger_missing: LB_HEAL_TARGETS,
  cancel_notes_unready: ['missing', 'mismatch', 'unreadable'],
  health_skipped: ['held', 'lock_busy', 'lease_broken', 'expired', 'no_time'],
  heal_save_fail: ['ledger', 'header_mismatch', 'exception', 'lease', 'lock_busy', 'expired', 'lost', 'other', 'broken'],
  next_month_slots_none: ['no_shift', 'not_covered'],          // 設計57：出勤が0日／出勤はあるのに枠が0日
  next_month_slots_unknown: ['no_time', 'cal_unreadable']  // 設計57：判定できなかった理由
};
//   保存の失敗の理由（_lbHealthSave の why のうち newer 以外）。一覧に無い値は other
var LB_SAVE_WHY = ['ledger', 'header_mismatch', 'exception', 'lease', 'lock_busy', 'expired', 'lost'];
//   _lbCnReady の why → facts
var LB_CN_WHY_FACT = { no_sheet: 'missing', header_mismatch: 'mismatch', read_failed: 'unreadable' };
//   点検そのものが失敗した key（facts は exception だけ・その段の不在を 0 とみなさない）
var LB_FACT_EXCEPTION_KEYS = ['cancel_notes_check_fail', 'pace_fail', 'datahealth_fail', 'orphan_fail', 'metrics_fail', 'notify_retry_read_fail',
  'consec_read_fail', 'shadow_sweep_read_fail', 'trigger_check_fail', 'pending_payment_check_fail', 'dualwrite_check_fail',
  'calslots_check_fail', 'contract_input_check_fail', 'd1_allow_unreadable',
  'edge_defer_check_fail', 'notify_defer_check_fail', 'autobook_check_fail', 'lock_count_check_fail', 'karte_ai_check_fail',
  'selfheal_watch_fail', 'ws_check_fail', 'next_month_check_fail', 'squad_check_fail', 'pay_snap_check_fail'];
//   いまの詳細に氏名が入る key（要約へは ids_unavailable か会員番号だけ）
var LB_FACT_NAME_KEYS = ['member_broken', 'member_nocontract', 'resv_dup_ev', 'resv_dup_slot', 'resv_unlinked',
  'cal_missing', 'cal_orphan', 'cal_missing_tr', 'cal_orphan_tr', 'cal_manual'];
var LB_ID_KEYS = ['member_broken'];   // P1 で ids を出すのは member_broken だけ

//   台帳の last_action（固定のコード）
var LB_ACTION_ENUM = (function () {
  var a = ['add_trigger:multi', 'practice_add_trigger:multi', 'skip_no_config', 'skip_near_limit', 'skip_no_target',
           'practice_skip_no_config', 'practice_skip_near_limit', 'practice_skip_no_target', 'skip_attempts',
           'dup_after', 'over_limit_after', 'create_failed', 'heal_exception', 'lease_lost', 'practice_setup_cancel_notes',
           'setup_cancel_notes:created', 'setup_cancel_notes:ok', 'setup_cancel_notes:rewrote',
           'setup_cancel_notes:mismatch', 'setup_cancel_notes:exception'];
  for (var i = 0; i < LB_HEAL_TARGETS.length; i++) a.push('add_trigger:' + LB_HEAL_TARGETS[i], 'practice_add_trigger:' + LB_HEAL_TARGETS[i]);
  return a;
})();
var LB_NOTIFY_ENUM = {
  state: ['sending', 'delivered', 'failed'],
  code: ['line_ok', 'line_fail_mail_ok', 'line_fail_mail_fail', 'no_recipient_mail_ok', 'no_recipient_mail_fail',
         'resend_by_mail_ok', 'resend_by_mail_fail', 'deferred_lease']
};
var LB_STATUS_ENUM = ['open', 'fixing', 'fixed', 'escalated', 'owner', 'unknown'];
//   即時に LINE で知らせる key（失敗ならメール）。quota_exhausted は LINE を試さない（通数が尽きている）
var LB_HEAL_LINE_KEYS = ['notify_alert_unsent', 'pending_payment_overage_urgent'];

//   オーナーへの固定の文（★差し込めるのは列挙の値・件数・会員番号の末尾4桁だけ。detail は使わない）
var LB_OWNER_MSG = {
  quota_exhausted: 'LINE の送信数が上限に達しました。すべての LINE 通知が届きません。LINE 公式アカウントの管理画面でプランを確かめてください。',
  quota_near: 'LINE の送信数が上限の8割を超えました。月末までにプランを確かめてください。',
  notify_alert_unsent: '届かなかった LINE 通知を知らせるメールが送れていません。スプレッドシートの notify_retry シート（state=alert）を確かめてください。',
  pending_payment_overage_urgent: '枠を超えて押さえた予約（支払い待ち）が残ったまま、月末まで3日以内です。支払いを確かめてチケットを付与してください。',
  pending_payment_overage: '枠を超えて押さえた予約（支払い待ち）が残っています（月末まで7日以内）。支払いを確かめてチケットを付与してください。',
  pending_payment_unknown: '支払い待ちの件数が分かりません（消化ペースの集計が走っていません）。',
  selfheal_stale: '自己修理（lbSelfHeal）が26時間以上完走していません。lbNudgeDaily（10時）のトリガーと実行ログを確かめてください。',
  health_skipped: '日次点検・自己修理が重なって見送られました。続くなら Script Properties の LB_HEALTH_LEASE を確かめてください。',
  heal_save_fail: '自己修理の台帳（incidents）に保存できませんでした。自己修理が動いていません。CEO が確かめます。',
  selfheal_watch_fail: '自己修理の見張りの点検が失敗しました。見送り・保存の失敗・修理の心拍を確かめられていません。CEO が確かめます。',
  squad_quiet: '保全部隊（Mac の定時点検）が26時間以上、予約システムの状態を読んでいません。Mac が眠っているか電源が切れている、または部隊の起動（launchd）が止まっています。Mac を起こしてから CEO に伝えてください。',
  _escalated: '自己修理で直せませんでした（3回試した・上限に近い・設定が無い のいずれか）。CEO が確かめます。',
  _unknown: '点検の段が途中で失敗したため、直ったかどうか判定できていません。',
  _other: '点検の項目が開いたままです。'
};

//   モード（★Script Properties だけで決める。トリガーの第1引数は見ない）
function _lbSelfHealMode() {
  var m = '';
  try { m = String(_lbProp(LB_HEAL.MODE_PROP) || ''); } catch (e) { m = ''; }
  return (m === 'off' || m === 'on') ? m : 'practice';
}

// ---------- 借りる印（§2-1） ----------
function _lbLeaseLock() {
  var lock = null, got = false;
  try { lock = LockService.getScriptLock(); got = lock.tryLock(LB_HEAL.LOCK_MS); } catch (e) { got = false; }
  return got ? lock : null;
}
function _lbLeaseUnlock(lock) { try { if (lock) lock.releaseLock(); } catch (e) {} }
//   印を読む。★壊れた印（JSON が壊れている・owner/until が無い・数でない・2時間以上未来）は期限切れとみなさない
function _lbLeaseParse(raw, now) {
  if (raw == null || raw === '') return { state: 'none' };
  var o = null;
  try { o = JSON.parse(raw); } catch (e) { return { state: 'broken' }; }
  if (!o || typeof o !== 'object' || typeof o.owner !== 'string' || !o.owner
      || typeof o.until !== 'number' || !isFinite(o.until) || (o.until - now) >= LB_HEAL.LEASE_FUTURE_MAX_MS) return { state: 'broken' };
  return { state: (o.until > now) ? 'held' : 'expired', lease: o };
}
//   取る。返り値 { ok, owner } か { ok:false, why: held|lock_busy|lease_broken }
//   tries（日次点検だけ渡す）：ScriptLock が混んでいれば ACQ_GAP_MS 待って tries 回まで試す（held・壊れた印は試し直さない）
function _lbLeaseAcquire(entry, tries) {
  var n = (typeof tries === 'number' && tries > 1) ? Math.min(10, Math.floor(tries)) : 1;
  var lock = _lbLeaseLock();
  for (var t = 1; !lock && t < n; t++) { try { Utilities.sleep(LB_HEAL.ACQ_GAP_MS); } catch (eS) {} lock = _lbLeaseLock(); }
  if (!lock) return { ok: false, why: 'lock_busy' };
  try {
    var p = PropertiesService.getScriptProperties(), now = Date.now();
    var cur = _lbLeaseParse(p.getProperty(LB_HEAL.LEASE_PROP), now);
    if (cur.state === 'broken') return { ok: false, why: 'lease_broken' };
    if (cur.state === 'held') return { ok: false, why: 'held' };
    //   ★owner は実行ごとの乱数（check_id を使わない＝同じミリ秒に起動した2本が同じ owner にならない・I-H26）
    var owner = Utilities.getUuid();
    p.setProperty(LB_HEAL.LEASE_PROP, JSON.stringify({ owner: owner, until: now + LB_HEAL.LEASE_MS, entry: String(entry || '') }));
    return { ok: true, owner: owner, until: now + LB_HEAL.LEASE_MS };
  } catch (e) {
    return { ok: false, why: 'lock_busy' };
  } finally { _lbLeaseUnlock(lock); }
}
//   印に触る（確かめて延ばす）。返り値（★「ロックが取れない」と「印を失った」を分ける）：
//     'ok'      … 自分の印で期限内 → LEASE_MS（35分）延ばした
//     'busy'    … ScriptLock が取れない（予約・振替などが持っている）＝印の状態は分からない・延ばしていない
//     'lost'    … 印が無い・他人の印・壊れた
//     'expired' … 自分の印だが期限を過ぎた（owner が一致しても副作用をしない・I-H27）
function _lbLeaseTouch(owner, entry) {
  if (!owner) return 'lost';
  var lock = _lbLeaseLock();
  if (!lock) return 'busy';
  try {
    var p = PropertiesService.getScriptProperties(), now = Date.now();
    var cur = _lbLeaseParse(p.getProperty(LB_HEAL.LEASE_PROP), now);
    if (cur.state === 'held' && cur.lease.owner === owner) {
      p.setProperty(LB_HEAL.LEASE_PROP, JSON.stringify({ owner: owner, until: now + LB_HEAL.LEASE_MS, entry: String(cur.lease.entry || entry || '') }));
      return 'ok';
    }
    if (cur.state === 'expired' && cur.lease.owner === owner) return 'expired';
    return 'lost';
  } catch (e) { return 'busy'; }
  finally { _lbLeaseUnlock(lock); }
}
//   1回の実行の見張り役。until＝最後に延ばせた期限（手元で覚える）
function _lbLeaseGuard(lease, entry) {
  return { owner: lease.owner, entry: String(entry || ''), until: Number(lease.until) || 0, dead: false, why: '' };
}
//   ★副作用の直前に呼ぶ：**延長できたときだけ**真（関門②3回目・CEO 裁定）。真の後は LEASE_MS（35分）、誰も印を取れない＝その間の書き込み・送信は自分の印の下。
//     busy（ScriptLock が取れない）なら SURE_TRIES 回まで試す（tryLock は1回 300ms 待つ）。それでも延長できなければ偽。
//     偽になったら以降はずっと偽（dead）。理由は g.why（lock_busy・expired・lost）。
//     noSkip＝完走した点検の後の通知の見送り（「見送り」ではないので LB_HEALTH_SKIP に数えない）
function _lbLeaseOk(g, noSkip) {
  if (!g || g.dead) return false;
  var st = 'busy';
  for (var i = 0; i < LB_HEAL.SURE_TRIES && st === 'busy'; i++) st = _lbLeaseTouch(g.owner, g.entry);
  if (st === 'ok') { g.until = Date.now() + LB_HEAL.LEASE_MS; return true; }
  g.dead = true;
  g.why = (st === 'busy') ? 'lock_busy' : (st === 'expired' ? 'expired' : 'lost');
  if (g.why !== 'lost' && !noSkip) _lbHealthSkipNote(g.entry, g.why);
  return false;
}
//   ★段の進行（副作用の無い読み取り）にだけ使う：busy でも手元の期限の残りが BUSY_MARGIN_MS 以上なら延ばさずに続ける
//     （その期限までは誰も印を取れない）。残りが少なければ延長を試し（_lbLeaseOk）、だめなら偽
function _lbLeaseStep(g) {
  if (!g || g.dead) return false;
  var st = _lbLeaseTouch(g.owner, g.entry);
  if (st === 'ok') { g.until = Date.now() + LB_HEAL.LEASE_MS; return true; }
  if (st === 'busy') return ((g.until - Date.now()) >= LB_HEAL.BUSY_MARGIN_MS) ? true : _lbLeaseOk(g);
  g.dead = true;
  g.why = (st === 'expired') ? 'expired' : 'lost';
  if (g.why !== 'lost') _lbHealthSkipNote(g.entry, g.why);
  return false;
}
//   放す（まだ自分の印なら消す・他人の印は消さない）。ロックが取れなければ3回まで試し、だめなら期限で切れる
function _lbLeaseRelease(owner) {
  if (!owner) return;
  var lock = null;
  for (var t = 0; t < 3 && !lock; t++) lock = _lbLeaseLock();
  if (!lock) return;
  try {
    var p = PropertiesService.getScriptProperties();
    var cur = _lbLeaseParse(p.getProperty(LB_HEAL.LEASE_PROP), Date.now());
    if (cur.lease && cur.lease.owner === owner) p.deleteProperty(LB_HEAL.LEASE_PROP);
  } catch (e) {}
  finally { _lbLeaseUnlock(lock); }
}

// ---------- 見送りの記録 ----------
var LB_SKIP_WHY = ['held', 'lock_busy', 'lease_broken', 'expired', 'no_time'];
var LB_SKIP_ENTRY = ['check', 'check_dry', 'heal'];
function _lbHealthSkipRead() {
  var raw = '';
  try { raw = String(_lbProp(LB_HEAL.SKIP_PROP) || ''); } catch (e) { raw = ''; }
  if (!raw) return { count: 0, why: '' };
  try {
    var o = JSON.parse(raw);
    var n = Number(o && o.count);
    return { count: (isFinite(n) && n > 0) ? Math.floor(n) : 0, why: (LB_SKIP_WHY.indexOf(o && o.why) >= 0) ? o.why : '' };
  } catch (e2) { return { count: 1, why: '' }; }   // 壊れている＝見送りがあったかもしれない（0 とみなさない）
}
function _lbHealthSkipNote(entry, why) {
  try {
    var p = PropertiesService.getScriptProperties();
    var cur = _lbHealthSkipRead();
    p.setProperty(LB_HEAL.SKIP_PROP, JSON.stringify({
      count: cur.count + 1, last: Date.now(),
      entry: (LB_SKIP_ENTRY.indexOf(entry) >= 0) ? entry : '',
      why: (LB_SKIP_WHY.indexOf(why) >= 0) ? why : ''
    }));
  } catch (e) {}
}
//   完走した点検が保存できた後に、読んだ分だけ引く（★走っている間に増えた見送りは残す）
function _lbHealthSkipConsume(prevCount) {
  if (!(prevCount > 0)) return;
  try {
    var p = PropertiesService.getScriptProperties();
    var raw = String(p.getProperty(LB_HEAL.SKIP_PROP) || '');
    var o = {}; try { o = JSON.parse(raw) || {}; } catch (e) { o = {}; }
    var cur = _lbHealthSkipRead().count;
    o.count = Math.max(0, cur - prevCount);
    p.setProperty(LB_HEAL.SKIP_PROP, JSON.stringify({ count: o.count, last: Number(o.last) || 0,
      entry: (LB_SKIP_ENTRY.indexOf(o.entry) >= 0) ? o.entry : '', why: (LB_SKIP_WHY.indexOf(o.why) >= 0) ? o.why : '' }));
  } catch (e2) {}
}

// ---------- 氏名を外した要約（§4-1） ----------
function _lbFactAllowed(key, f) {
  if (typeof f !== 'string') return false;
  if (LB_FACT_ENUM.hasOwnProperty(key) && LB_FACT_ENUM[key].indexOf(f) >= 0) return true;
  if (f === 'exception' && LB_FACT_EXCEPTION_KEYS.indexOf(key) >= 0) return true;
  if (f === 'ids_unavailable' && LB_FACT_NAME_KEYS.indexOf(key) >= 0) return true;
  return false;
}
//   ★要約は issues の key・count・severity・safe だけから作る。detail と例外の文は読まない（I-H1）
function _lbHealthSummary(issues, checkId, checked) {
  var items = [], rejected = 0, truncated = {};
  var SEV = { high: 1, warn: 1, info: 1 };
  for (var i = 0; i < issues.length; i++) {
    var x = issues[i] || {};
    var key = String(x.key || '');
    if (!/^[a-z][a-z0-9_]{0,60}$/.test(key)) { rejected++; continue; }
    var tri = _lbTriage(key);
    var safe = x.safe || {};
    var facts = [], ids = [];
    var fs = (Object.prototype.toString.call(safe.facts) === '[object Array]') ? safe.facts : [];
    for (var f = 0; f < fs.length; f++) {
      if (_lbFactAllowed(key, fs[f])) { if (facts.indexOf(fs[f]) < 0) facts.push(fs[f]); }
      else rejected++;
    }
    var is = (Object.prototype.toString.call(safe.ids) === '[object Array]') ? safe.ids : [];
    for (var j = 0; j < is.length; j++) {
      var id = is[j];
      if (LB_ID_KEYS.indexOf(key) >= 0 && typeof id === 'string' && /^C\d{14}$/.test(id)) { if (ids.indexOf(id) < 0) ids.push(id); }
      else rejected++;
    }
    if (LB_FACT_EXCEPTION_KEYS.indexOf(key) >= 0 && facts.indexOf('exception') < 0) facts.push('exception');
    if (LB_FACT_NAME_KEYS.indexOf(key) >= 0 && !ids.length && facts.indexOf('ids_unavailable') < 0) facts.push('ids_unavailable');
    if (facts.length > LB_HEAL.LIST_MAX) { truncated[key + '.f'] = facts.length - LB_HEAL.LIST_MAX; facts = facts.slice(0, LB_HEAL.LIST_MAX); }
    if (ids.length > LB_HEAL.LIST_MAX) { truncated[key + '.i'] = ids.length - LB_HEAL.LIST_MAX; ids = ids.slice(0, LB_HEAL.LIST_MAX); }
    var cnt = Number(x.count);
    //   段：表にある key は表の段、無い key は add した時の段（段の名前はコードの固定の文字）
    var st = tri.known ? tri.stage : String(x.stage || '');
    items.push({ k: key, cls: tri.cls, st: st, sev: SEV[x.severity] ? x.severity : 'warn',
                 c: (isFinite(cnt) && cnt > 0) ? Math.floor(cnt) : 0, f: facts, i: ids });
  }
  return { v: 1, check_id: checkId, completed: true, checked: (checked || []).slice(), items: items,
           facts_rejected: rejected, truncated: truncated, build: String(LB_HEALTH_BUILD).slice(0, 11) };
}

//   最後に1回で保存する（§4-2）：印 → 新しい要約があれば上書きしない → 要約 → SINCE → 台帳 → DONE → 見送りを引く → 通知
//   ログに残す例外の型。英字の型名（TypeError 等）だけを通し、それ以外は 'Error'（投げられた値の name は任意の文字列になりうる・I-H1）
function _lbErrType(e) { var n = String((e && e.name) || ''); return /^[A-Za-z]{1,40}$/.test(n) ? n : 'Error'; }
function _lbHealthSave(issues, checkId, checked, g, skipPrev) {
  var p = PropertiesService.getScriptProperties();
  function lost() { return { saved: false, why: g.why || 'lease' }; }
  var prev = null;   // （読むだけ。書き込みの直前ごとに印を確かめる）
  try { prev = JSON.parse(p.getProperty(LB_HEAL.STATUS_PROP) || 'null'); } catch (e) { prev = null; }
  if (prev && Number(prev.check_id) > checkId) return { saved: false, why: 'newer' };   // ★古い点検は新しい要約を上書きしない（I-H11）
  var done0 = Number(p.getProperty(LB_HEAL.DONE_PROP) || 0);
  if (done0 > checkId) return { saved: false, why: 'newer' };
  var sum = _lbHealthSummary(issues, checkId, checked);
  if (!_lbLeaseOk(g)) return lost();   // ★各書き込みの直前に確かめる
  p.setProperty(LB_HEAL.STATUS_PROP, JSON.stringify(sum));
  //   SINCE：key ごとに「いつから出ているか」。前回から続く key は前の時刻を引き継ぐ
  var since0 = {}, since = {};
  try { since0 = JSON.parse(p.getProperty(LB_HEAL.SINCE_PROP) || '{}') || {}; } catch (e2) { since0 = {}; }
  for (var i = 0; i < sum.items.length; i++) {
    var k = sum.items[i].k, v = Number(since0[k]);
    since[k] = (isFinite(v) && v > 0 && v <= checkId) ? v : checkId;
  }
  if (!_lbLeaseOk(g)) return lost();
  p.setProperty(LB_HEAL.SINCE_PROP, JSON.stringify(since));
  var inc = _lbIncReflect(sum, g);
  if (!inc.ok) return { saved: false, why: inc.why || 'ledger', header_repaired: !!inc.header_repaired };
  //   DONE は完走した最大の check_id（小さい値で戻さない）
  var done = Number(p.getProperty(LB_HEAL.DONE_PROP) || 0);
  if (!_lbLeaseOk(g)) return lost();
  if (!(done > checkId)) p.setProperty(LB_HEAL.DONE_PROP, String(checkId));
  //   ★DONE を書いた＝この点検は完走として確定した。ここから後で印を確かめ直さない（関門②2回目・CEO 裁定）。
  //     確かめ直して busy/expired になると _lbLeaseOk が SKIP を数え、「DONE は完走・SKIP は見送り・戻り値は saved:false」が
  //     同時に成り立って矛盾する。★DONE の直前の確認は延長つきで通っている（_lbLeaseOk は延長できたときだけ真）＝そこから LEASE_MS（35分）は
  //     誰も印を取れない。下の SKIP の引き算・起こすはずだった回数は、その35分の中の数ミリ秒の自分の書き込みなので確認しない（関門②3回目）。
  //     通知（_lbHealNotify）は送るたびに確かめるが、延長できなくても SKIP に数えない（deferred_lease）
  _lbHealthSkipConsume(skipPrev && skipPrev.count);
  _lbHealWouldWake(inc);
  var notified = null;
  try { notified = _lbHealNotify(sum, g); } catch (eN) { notified = { error: _lbErrType(eN) }; }
  return { saved: true, opened: inc.opened.length, fixed: inc.fixed.length, unknown: inc.unknown.length, notified: notified,
           header_repaired: !!inc.header_repaired };
}

//   保存の結果を残す（2026-11-24・I-H33）。★newer（新しい点検が保存済み）は失敗ではないので書かない。
//     印を失った回（g.dead）は書かない＝見送りは LB_HEALTH_SKIP が数える（health_skipped）。
//     ★DONE を書いた回（saved:true）だけ延長の失敗を SKIP に数えない（noSkip・完走は確定済み）。書けなくても、読む側が DONE と突き合わせるので古い失敗では鳴らない。
//     ★DONE を書いていない回（saved:false）は noSkip にしない（関門②・2026-11-24）：延長できなければ LB_HEALTH_SKIP に数え、翌日 health_skipped が鳴る
//       （SKIP にも SAVE_LAST にも残らない＝保存の失敗がまた黙る、を作らない）
function _lbHealthSaveNote(saved, checkId, g) {
  if (!saved || saved.why === 'newer') return false;
  if (!_lbLeaseOk(g, saved.saved === true)) return false;
  var p = PropertiesService.getScriptProperties();
  var prev = {}; try { prev = JSON.parse(p.getProperty(LB_HEAL.SAVE_LAST_PROP) || '{}') || {}; } catch (e) { prev = {}; }
  var rep = !!saved.header_repaired, n0 = Number(prev.repairs);
  var why = (saved.saved === true) ? '' : ((LB_SAVE_WHY.indexOf(String(saved.why)) >= 0) ? String(saved.why) : 'other');
  p.setProperty(LB_HEAL.SAVE_LAST_PROP, JSON.stringify({
    v: 1, at: Date.now(), check_id: checkId, saved: saved.saved === true, why: why, header_repaired: rep,
    repairs: ((isFinite(n0) && n0 > 0) ? Math.floor(n0) : 0) + (rep ? 1 : 0),
    repaired_at: rep ? checkId : (Number(prev.repaired_at) || 0)
  }));
  return true;
}
//   前回までの保存が失敗しているか。★後で保存できた（DONE ≥ 記録の check_id）なら失敗ではない。
//     ★ただし DONE を信じるのは「有限・正・いま＋5分以下」かつ「要約の check_id === DONE・completed === true」のときだけ
//       （関門②・2026-11-24：壊れた未来の DONE が失敗を隠さない）。DONE が数でない・0以下・未来なら broken で鳴らす。
//     壊れた記録は broken（0 とみなさない）。一覧に無い理由は other（自由な文字を通さない）
function _lbHealthSaveFailRead() {
  var raw = '';
  try { raw = String(_lbProp(LB_HEAL.SAVE_LAST_PROP) || ''); } catch (e) { raw = ''; }
  if (!raw) return { fail: false, why: '' };
  var o = null;
  try { o = JSON.parse(raw); } catch (e2) { return { fail: true, why: 'broken' }; }
  if (!o || typeof o !== 'object') return { fail: true, why: 'broken' };
  if (o.saved === true) return { fail: false, why: '' };
  var why = (LB_SAVE_WHY.indexOf(String(o.why)) >= 0) ? String(o.why) : 'other';
  var rawDone = _lbProp(LB_HEAL.DONE_PROP);
  if (rawDone == null || rawDone === '') return { fail: true, why: why };   // まだ一度も保存できていない
  var done = Number(rawDone), cid = Number(o.check_id);
  if (!isFinite(done) || done <= 0 || done > Date.now() + LB_HEAL.DONE_FUTURE_MS) return { fail: true, why: 'broken' };
  var sum = null; try { sum = JSON.parse(_lbProp(LB_HEAL.STATUS_PROP) || 'null'); } catch (e3) { sum = null; }
  if (isFinite(cid) && done >= cid && sum && Number(sum.check_id) === done && sum.completed === true) return { fail: false, why: '' };
  return { fail: true, why: why };
}

// ---------- 案件台帳（§5） ----------
function _lbIncCol(name) { return LB_HEAL.COLS.indexOf(name); }
function _lbIncSheet(g, create) {
  var ss = _lbSs(), sh = ss.getSheetByName(LB_HEAL.SHEET);
  if (sh || !create) return sh;
  if (!_lbLeaseOk(g)) return null;
  sh = ss.insertSheet(LB_HEAL.SHEET);
  sh.getRange(1, 1, 1, LB_HEAL.COLS.length).setValues([LB_HEAL.COLS]);
  return sh;
}
//   ★空のタブ（見出しの行も無い・中身が何も無い）だけは、印を確かめてから見出しを書く（2026-11-24・I-H32）。
//     本番で incidents が「在るが完全に空」だった（手で作られたか、insertSheet の後の見出しの書き込みだけ落ちたか＝未確定）。
//     1行でも中身がある・見出しが違うなら書かない（行の意味を変えない＝今どおり header_mismatch）。
//     返り値：'repaired'（書いた）／'not_empty'（触らない）／'lease'（印を確かめられず書かない）
function _lbIncRepairEmpty(sh, g) {
  if (sh.getLastRow() >= 1 || sh.getLastColumn() >= 1) return 'not_empty';
  if (!_lbLeaseOk(g)) return 'lease';
  sh.getRange(1, 1, 1, LB_HEAL.COLS.length).setValues([LB_HEAL.COLS]);
  return 'repaired';
}
//   読む。見出しが違えば書かない（行の意味を変えない）
function _lbIncRead(sh) {
  var W = LB_HEAL.COLS.length, last = sh.getLastRow();
  if (last < 1) return { ok: false, why: 'header_mismatch' };
  var head = sh.getRange(1, 1, 1, W).getValues()[0];
  for (var c = 0; c < W; c++) if (String(head[c]) !== LB_HEAL.COLS[c]) return { ok: false, why: 'header_mismatch' };
  var rows = (last >= 2) ? sh.getRange(2, 1, last - 1, W).getValues() : [];
  return { ok: true, rows: rows };
}
function _lbIncSetEnum(row, col, val, list) { row[_lbIncCol(col)] = (list.indexOf(val) >= 0) ? val : ''; }
function _lbIncOpen(status) { return status !== 'fixed' && status !== ''; }
//   要約を台帳へ反映する。★開く・更新・閉じるは印を持った1本だけ（§2-1）。同じ結果を2回反映しても同じになる
function _lbIncReflect(sum, g) {
  var out = { ok: false, opened: [], fixed: [], unknown: [], escalated: [] };
  var sh = _lbIncSheet(g, true);
  if (!sh) { out.why = 'lease'; return out; }
  var rep = _lbIncRepairEmpty(sh, g);   // ★空のタブだけは見出しを書いて使う（I-H32）
  if (rep === 'lease') { out.why = 'lease'; return out; }
  if (rep === 'repaired') out.header_repaired = true;
  var rd = _lbIncRead(sh);
  if (!rd.ok) { out.why = rd.why; return out; }
  var rows = rd.rows, W = LB_HEAL.COLS.length, C = function (n) { return _lbIncCol(n); };
  var present = {}, checked = {};
  for (var i = 0; i < sum.items.length; i++) present[sum.items[i].k] = sum.items[i];
  for (var j = 0; j < sum.checked.length; j++) checked[sum.checked[j]] = true;
  var openIdx = {};
  for (var r = 0; r < rows.length; r++) {
    var st = String(rows[r][C('status')]);
    if (_lbIncOpen(st) && openIdx[String(rows[r][C('key')])] == null) openIdx[String(rows[r][C('key')])] = r;
  }
  var changed = false;
  //   開いている行：出ていれば更新、出ていなければ「段が checked にあるときだけ」閉じる（I-H2）
  for (var key in openIdx) {
    if (!openIdx.hasOwnProperty(key)) continue;
    var row = rows[openIdx[key]];
    var stNow = String(row[C('status')]);
    var it = present[key];
    if (it) {
      row[C('last_seen')] = sum.check_id; row[C('count_last')] = it.c;
      var att = Number(row[C('attempts')]) || 0;
      var back = (String(row[C('cls')]) === 'C') ? 'owner' : 'open';
      if (stNow === 'unknown') stNow = back;
      if (stNow === 'fixing') stNow = (att >= LB_HEAL.MAX_ATTEMPTS) ? 'escalated' : back;
      if (stNow === 'open' && att >= LB_HEAL.MAX_ATTEMPTS) stNow = 'escalated';
      if (stNow === 'escalated' && String(row[C('status')]) !== 'escalated') out.escalated.push(key);
      _lbIncSetEnum(row, 'status', stNow, LB_STATUS_ENUM);
      changed = true;
    } else {
      var stage = _lbTriage(key).known ? _lbTriage(key).stage : String(row[C('stage')] || '');
      if (stage && checked[stage]) {
        row[C('status')] = 'fixed'; row[C('closed_at')] = sum.check_id; out.fixed.push(key);
      } else {
        if (stNow !== 'unknown') out.unknown.push(key);
        row[C('status')] = 'unknown';
      }
      changed = true;
    }
  }
  //   新しく開く（記録だけの info は案件にしない）
  var add = [];
  for (var n = 0; n < sum.items.length; n++) {
    var x = sum.items[n];
    if (x.cls === 'info' || openIdx[x.k] != null) continue;
    var nr = []; for (var c = 0; c < W; c++) nr.push('');
    nr[C('id')] = x.k + '@' + sum.check_id; nr[C('key')] = x.k; nr[C('cls')] = x.cls; nr[C('stage')] = x.st;
    nr[C('opened_at')] = sum.check_id; nr[C('last_seen')] = sum.check_id;
    nr[C('count_first')] = x.c; nr[C('count_last')] = x.c; nr[C('attempts')] = 0; nr[C('would_attempts')] = 0;
    nr[C('status')] = (x.cls === 'C') ? 'owner' : 'open'; nr[C('notify_tries')] = 0;
    add.push(nr); out.opened.push(x.k);
  }
  if (changed && rows.length) {
    if (!_lbLeaseOk(g)) { out.why = 'lease'; return out; }
    sh.getRange(2, 1, rows.length, W).setValues(rows);
  }
  if (add.length) {
    if (!_lbLeaseOk(g)) { out.why = 'lease'; return out; }
    sh.getRange(rows.length + 2, 1, add.length, W).setValues(add);
  }
  out.ok = true;
  return out;
}
//   部隊を起こすはずだった回数（P1 では起こさない・決定0200）。日付ごと・上限 5 を超えた日も数える
function _lbHealWouldWake(inc) {
  try {
    var n = 0;
    for (var i = 0; i < inc.opened.length; i++) { var c = _lbTriage(inc.opened[i]).cls; if (c === 'B' || c === 'AB') n++; }
    n += inc.escalated.length + inc.unknown.length;
    if (!n) return;
    var p = PropertiesService.getScriptProperties();
    var o = {}; try { o = JSON.parse(p.getProperty(LB_HEAL.WOULD_WAKE_PROP) || '{}') || {}; } catch (e) { o = {}; }
    var day = Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy-MM-dd');
    o[day] = (Number(o[day]) || 0) + 1;
    var ks = Object.keys(o).sort();
    while (ks.length > 14) { delete o[ks.shift()]; }
    p.setProperty(LB_HEAL.WOULD_WAKE_PROP, JSON.stringify(o));
  } catch (e2) {}
}

// ---------- 通知（§7） ----------
//   宛先：trainer_master の role=owner・active が真（既存 _lbOwnerLineIds と同じ _lbTruthy）・line_user_id が空でない人（同じ ID は1回）。
//     ★_lbOwnerLineIds をそのまま使わない：admin も返す（設計は admin に送らない）・重複を除かない・表が読めないと例外
function _lbHealOwnerIds() {
  try {
    var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET);
    if (!sh) return { ok: false, ids: [] };
    if (sh.getLastRow() < 2) return { ok: true, ids: [] };
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, TR_COL.ACTIVE).getValues(), ids = [];
    for (var i = 0; i < v.length; i++) {
      if (String(v[i][TR_COL.ROLE - 1] || '').trim() !== 'owner' || !_lbTruthy(v[i][TR_COL.ACTIVE - 1])) continue;
      var lid = String(v[i][TR_COL.LINE_USER_ID - 1] || '').trim();
      if (lid && ids.indexOf(lid) < 0) ids.push(lid);
    }
    return { ok: true, ids: ids };
  } catch (e) { return { ok: false, ids: [] }; }
}
function _lbHealDay(ms) { return Utilities.formatDate(new Date(Number(ms)), SETTINGS.TIMEZONE, 'yyyy-MM-dd'); }
function _lbHealMsg(key, status, item) {
  var t = LB_OWNER_MSG.hasOwnProperty(key) ? LB_OWNER_MSG[key]
        : (status === 'escalated' ? LB_OWNER_MSG._escalated : (status === 'unknown' ? LB_OWNER_MSG._unknown : LB_OWNER_MSG._other));
  var tail = '（コード ' + key + (item ? '・' + item.c + '件' : '') + '）';
  if (item && item.i && item.i.length) {
    var l4 = []; for (var i = 0; i < item.i.length && i < 5; i++) l4.push(String(item.i[i]).slice(-4));
    tail += '　会員番号の末尾: ' + l4.join('・');
  }
  return t + tail;
}
function _lbHealMail(subject, body) {
  var to = _lbAlertEmail();
  if (!to) return false;
  try { GmailApp.sendEmail(to, subject, body); return true; } catch (e) { return false; }
}
//   ★モードが off なら送らない（戻すときは SELF_HEAL_MODE=off で即時に止まる）
function _lbHealNotify(sum, g) {
  var out = { line: 0, mail: 0, digest: false };
  if (_lbSelfHealMode() === 'off') return out;
  var sh = _lbIncSheet(g, false);
  if (!sh) return out;
  var rd = _lbIncRead(sh);
  if (!rd.ok) return out;
  var rows = rd.rows, W = LB_HEAL.COLS.length, C = function (n) { return _lbIncCol(n); };
  var items = {}; for (var i = 0; i < sum.items.length; i++) items[sum.items[i].k] = sum.items[i];
  var now = Date.now(), today = _lbHealDay(now);
  //   ★書く・送るたびに延長つきで確かめる。延長できなければ送らずに次回へ（deferred_lease・SKIP に数えない＝完走した点検の後なので見送りではない）
  out.deferred = 0;
  function sure() { if (_lbLeaseOk(g, true)) return true; out.deferred++; out.code = 'deferred_lease'; return false; }
  function writeRow(r) {
    if (!sure()) return false;
    sh.getRange(r + 2, 1, 1, W).setValues([rows[r]]);
    return true;
  }
  //   メールを1通送る（直前に確かめる）。null＝確かめられず送っていない
  function mail(subject, text) { if (!sure()) return null; return _lbHealMail(subject, text); }
  //   即時（LINE＋失敗ならメール）。案件ごとに届くまで・1日1回・最大3日
  for (var r = 0; r < rows.length; r++) {
    var row = rows[r], key = String(row[C('key')]), st = String(row[C('status')]);
    if (LB_HEAL_LINE_KEYS.indexOf(key) < 0 || !_lbIncOpen(st)) continue;
    var ns = String(row[C('notify_state')]), tries = Number(row[C('notify_tries')]) || 0;
    if (ns === 'delivered' || tries >= LB_HEAL.NOTIFY_MAX_TRIES) continue;
    var na = Number(row[C('notified_at')]) || 0;
    if (na && _lbHealDay(na) === today && ns !== 'sending') continue;
    var text = '【要対処】' + _lbHealMsg(key, st, items[key]);
    var crashed = (ns === 'sending');   // 送信中に落ちた＝LINE は送り直さずメール（二重に届くより安全）
    //   ★送る前に sending と時刻を書く（tries +1）
    _lbIncSetEnum(row, 'notify_state', 'sending', LB_NOTIFY_ENUM.state);
    row[C('notify_tries')] = tries + 1; row[C('notified_at')] = now;
    if (!writeRow(r)) return out;
    var code = '', m = null;
    if (crashed) {
      m = mail('【要対処】予約システムの点検', text); if (m === null) return out;
      code = m ? 'resend_by_mail_ok' : 'resend_by_mail_fail';
    } else {
      var rc = _lbHealOwnerIds();
      if (!rc.ok || !rc.ids.length) {
        m = mail('【要対処】予約システムの点検', text); if (m === null) return out;
        code = m ? 'no_recipient_mail_ok' : 'no_recipient_mail_fail';
      } else {
        var any = false;
        for (var k = 0; k < rc.ids.length; k++) {
          if (!sure()) { if (!any) return out; break; }   // ★1通ごとに直前に確かめる（届いた分があれば結果を書きに行く）
          //   ★_lbPush を使わない：失敗が _lbNqOnFail に積まれ、警告の未達が警告を呼ぶループになる（I-H19）
          var res = null;
          try { res = _lbPushOnce(rc.ids[k], text, { purpose: 'owner_heal', noInlineRetry: true }); } catch (eP) { res = null; }
          if (res && res.ok) { any = true; out.line++; }
        }
        if (any) code = 'line_ok';
        else { m = mail('【要対処】予約システムの点検', text); if (m === null) return out; code = m ? 'line_fail_mail_ok' : 'line_fail_mail_fail'; }
      }
    }
    if (/mail_ok$/.test(code)) out.mail++;
    _lbIncSetEnum(row, 'notify_code', code, LB_NOTIFY_ENUM.code);
    _lbIncSetEnum(row, 'notify_state', (code === 'line_ok' || /_mail_ok$/.test(code)) ? 'delivered' : 'failed', LB_NOTIFY_ENUM.state);
    if (!writeRow(r)) return out;
  }
  //   オーナーにしかできないこと（メール・悪化と無関係に開いている間は日付ごとに1通）
  var lines = [];
  for (var d = 0; d < rows.length; d++) {
    var rw = rows[d], kk = String(rw[C('key')]), ss = String(rw[C('status')]);
    if (!_lbIncOpen(ss) || LB_HEAL_LINE_KEYS.indexOf(kk) >= 0) continue;
    if (ss === 'owner' || ss === 'escalated' || ss === 'unknown' || kk === 'selfheal_stale' || kk === 'health_skipped' || kk === 'heal_save_fail' || kk === 'selfheal_watch_fail') {
      lines.push('・' + _lbHealMsg(kk, ss, items[kk]));
    }
  }
  if (lines.length && String(_lbProp(LB_HEAL.DIGEST_DATE_PROP) || '') !== today) {
    if (!sure()) return out;
    var body = '予約システムの点検で、オーナーにしかできないこと・自動では直せなかったことがあります（' + lines.length + '件）。\n\n'
             + lines.join('\n') + '\n\n（このメールは開いている間、1日1通です。版 ' + String(LB_HEALTH_BUILD).slice(0, 11) + '）';
    if (_lbHealMail('【オーナーにしかできないこと】予約システムの点検（' + lines.length + '件）', body)) {
      out.digest = true;
      try { PropertiesService.getScriptProperties().setProperty(LB_HEAL.DIGEST_DATE_PROP, today); } catch (e) {}
    }
  }
  return out;
}

//   ★検査（列挙・数・時刻・key・facts）は下の _lbHs* の1か所。作業依頼の文字（lbHealStatusText）と
//     部隊へ送る要約（lbHealStatusObject・会社の決定0208）の両方が _lbHealStatusRead の同じ読み取りから作る（I-SQ5）
var LB_HS_CLS = ['A', 'AB', 'B', 'C', 'info'], LB_HS_SEV = ['high', 'warn', 'info'];
function _lbHsEn(v, list) { var x = String(v == null ? '' : v); return (list.indexOf(x) >= 0) ? x : (x === '' ? '' : '?'); }
function _lbHsNum(v) { if (v === '' || v == null) return ''; var n = Number(v); return (isFinite(n) && n >= 0 && n < 1e6) ? String(Math.floor(n)) : '?'; }
function _lbHsMsn(v) { var n = Number(v); return (isFinite(n) && n >= 1e12 && n < 1e14) ? String(Math.floor(n)) : '?'; }   // ミリ秒の時刻（check_id 等）
function _lbHsKey(v) { var x = String(v == null ? '' : v); return /^[a-z][a-z0-9_]{0,60}$/.test(x) ? x : (x === '' ? '' : '?'); }
function _lbHsJson(r) { if (!r) return { none: true }; try { var o = JSON.parse(r); return (o && typeof o === 'object') ? o : { broken: true }; } catch (e) { return { broken: true }; } }
function _lbHsIsArr(v) { return Object.prototype.toString.call(v) === '[object Array]'; }
function _lbHsStages() {
  var stages = [], st0 = Object.keys(LB_TRIAGE);
  for (var a = 0; a < st0.length; a++) if (stages.indexOf(LB_TRIAGE[st0[a]][1]) < 0) stages.push(LB_TRIAGE[st0[a]][1]);
  return stages;
}
//   読むだけ（プロパティ・シート・トリガーを書かない・印を取らない）。返すのは読んだ生の値（整えるのは呼ぶ側）
function _lbHealStatusRead() {
  var p = PropertiesService.getScriptProperties();
  function gp(k) { try { return p.getProperty(k); } catch (e) { return null; } }
  var r = { modeEff: _lbSelfHealMode(), modeRaw: gp(LB_HEAL.MODE_PROP),
    health_last: gp('LB_HEALTH_LAST'), health_done: gp(LB_HEAL.DONE_PROP), heal_last: gp(LB_HEAL.HEAL_LAST_PROP), heal_done: gp(LB_HEAL.HEAL_DONE_PROP),
    watch_from: gp(LB_HEAL.WATCH_FROM_PROP), practice_from: gp(LB_HEAL.PRACTICE_FROM_PROP), digest_date: String(gp(LB_HEAL.DIGEST_DATE_PROP) || ''),
    save: _lbHsJson(gp(LB_HEAL.SAVE_LAST_PROP)), skip: _lbHsJson(gp(LB_HEAL.SKIP_PROP)), lease: _lbHsJson(gp(LB_HEAL.LEASE_PROP)),
    sm: _lbHsJson(gp(LB_HEAL.STATUS_PROP)), since: _lbHsJson(gp(LB_HEAL.SINCE_PROP)), gate: '?', sheet: 'none', rows: [], lastRow: 0, lastCol: 0 };
  try { r.gate = _lbSelfHealGate(Date.now()).why; } catch (eG) {}
  var sh = null; try { sh = _lbSs().getSheetByName(LB_HEAL.SHEET); } catch (eS) { sh = null; }
  if (!sh) return r;
  r.lastRow = sh.getLastRow(); r.lastCol = sh.getLastColumn();
  if (r.lastRow < 1 && r.lastCol < 1) { r.sheet = 'empty'; return r; }
  var rd = null; try { rd = _lbIncRead(sh); } catch (eR) { rd = { ok: false, why: 'read_failed' }; }
  if (!rd.ok) { r.sheet = 'mismatch'; return r; }
  r.sheet = 'ok'; r.rows = rd.rows;
  return r;
}

// ---------- CEO が読む状態（作業依頼 remaining {healStatus}・2026-11-24・I-H34） ----------
//   ★読むだけ（プロパティ・シート・トリガーを書かない・印を取らない）。
//   ★返すのは列挙・数・日時だけ。氏名・会員番号（件数だけ）・自由文・印の owner は返さない。
//     列挙に無い値は '?' に置き換える（台帳に人が手で書いた文字を通さない）
function lbHealStatusText() {
  var r = _lbHealStatusRead();
  function ts(v) { var n = Number(v); return (isFinite(n) && n > 0) ? Utilities.formatDate(new Date(n), SETTINGS.TIMEZONE, 'yyyy-MM-dd HH:mm') : '—'; }
  var en = _lbHsEn, num = _lbHsNum, msn = _lbHsMsn, key = _lbHsKey;
  var stages = _lbHsStages(), CLS = LB_HS_CLS, SEV = LB_HS_SEV;
  var L = ['===== 自己修理 P1 の状態（読み取りだけ・氏名や会員番号は出さない）=====', '版: ' + String(LB_HEALTH_BUILD).slice(0, 11), ''];
  L.push('モード: ' + r.modeEff + '（SELF_HEAL_MODE=' + (en(r.modeRaw, ['off', 'practice', 'on']) || '未設定') + '）');
  var tl = [['LB_HEALTH_LAST（点検の開始）', 'health_last'], ['LB_HEALTH_DONE（点検の完走）', 'health_done'],
            ['LB_SELFHEAL_LAST（修理の開始）', 'heal_last'], ['LB_SELFHEAL_DONE（修理の完走）', 'heal_done'],
            ['LB_SELFHEAL_WATCH_FROM', 'watch_from'], ['LB_SELFHEAL_PRACTICE_FROM', 'practice_from'],
            ['LB_OWNER_DIGEST_DATE', null]];
  for (var i = 0; i < tl.length; i++) {
    if (!tl[i][1]) { var dd = r.digest_date; L.push(tl[i][0] + ': ' + (/^\d{4}-\d{2}-\d{2}$/.test(dd) ? dd : (dd ? '?' : '—'))); continue; }
    var raw = r[tl[i][1]]; L.push(tl[i][0] + ': ' + ts(raw) + (raw ? '（' + msn(raw) + '）' : ''));
  }
  var sv = r.save;
  L.push('LB_HEALTH_SAVE_LAST（最後の保存の結果）: ' + (sv.none ? 'まだ無い' : sv.broken ? '壊れている' :
         'saved=' + (sv.saved === true) + ' why=' + (en(sv.why, LB_SAVE_WHY.concat(['other'])) || '—') + ' check_id=' + msn(sv.check_id)
         + ' at=' + ts(sv.at) + ' header_repaired=' + (sv.header_repaired === true) + ' repairs=' + num(sv.repairs) + ' repaired_at=' + ts(sv.repaired_at)));
  var sf = _lbHealthSaveFailRead();
  L.push('保存の失敗として次の点検が知らせるか: ' + (sf.fail ? 'はい（heal_save_fail・' + sf.why + '）' : 'いいえ'));
  var sk = r.skip;
  L.push('LB_HEALTH_SKIP（見送り）: ' + (sk.none ? 'なし' : sk.broken ? '壊れている' :
         'count=' + num(sk.count) + ' last=' + ts(sk.last) + ' entry=' + en(sk.entry, LB_SKIP_ENTRY) + ' why=' + en(sk.why, LB_SKIP_WHY)));
  var ls = r.lease;
  L.push('LB_HEALTH_LEASE（借りる印）: ' + (ls.none ? 'なし' : ls.broken ? '壊れている' : 'entry=' + en(ls.entry, LB_SKIP_ENTRY) + ' until=' + ts(ls.until)));
  L.push('修理の関門（要約.check_id = DONE・完走・26時間以内）: ' + en(r.gate, ['ok', 'status_broken', 'no_status', 'not_done', 'not_completed', 'stale']));
  L.push('');
  var sm = r.sm;
  if (sm.none) L.push('LB_HEALTH_STATUS（要約）: まだ無い');
  else if (sm.broken) L.push('LB_HEALTH_STATUS（要約）: 壊れている');
  else {
    var its = _lbHsIsArr(sm.items) ? sm.items : [];
    L.push('LB_HEALTH_STATUS（要約）: check_id=' + msn(sm.check_id) + '（' + ts(sm.check_id) + '） completed=' + (sm.completed === true)
           + ' 完走した段=' + (_lbHsIsArr(sm.checked) ? sm.checked.length : '?')
           + ' 項目=' + its.length + ' facts_rejected=' + num(sm.facts_rejected));
    for (var j = 0; j < its.length && j < 100; j++) {
      var x = its[j] || {}, k = key(x.k), fs = [];
      var fa = _lbHsIsArr(x.f) ? x.f : [];
      for (var f = 0; f < fa.length; f++) fs.push(_lbFactAllowed(k, fa[f]) ? fa[f] : '?');
      L.push('  ' + k + ' cls=' + en(x.cls, CLS) + ' 段=' + en(x.st, stages) + ' sev=' + en(x.sev, SEV) + ' count=' + num(x.c)
             + (fs.length ? ' facts=' + fs.join(',') : '') + ((_lbHsIsArr(x.i) && x.i.length) ? ' ids=' + x.i.length : ''));
    }
  }
  L.push('');
  if (r.sheet === 'none') { L.push('台帳 incidents: まだ無い'); return L.join('\n'); }
  if (r.sheet === 'empty') { L.push('台帳 incidents: 空（見出しの行も無い）＝次の点検が見出しを書いて使う'); return L.join('\n'); }
  if (r.sheet === 'mismatch') { L.push('台帳 incidents: 見出しが違う（' + r.lastRow + '行・' + r.lastCol + '列。中身は出さない）＝保存できない'); return L.join('\n'); }
  var rows = r.rows, C = function (n) { return _lbIncCol(n); };
  L.push('台帳 incidents: 使える（' + rows.length + '行・新しい順に最大60行）');
  L.push('key\tcls\tstage\tstatus\tattempts\twould_attempts\tlast_action\topened_at\tlast_seen\tclosed_at\tnotified_at');
  for (var q = rows.length - 1, shown = 0; q >= 0 && shown < 60; q--, shown++) {
    var w = rows[q];
    L.push([key(w[C('key')]), en(w[C('cls')], CLS), en(w[C('stage')], stages), en(w[C('status')], LB_STATUS_ENUM),
            num(w[C('attempts')]), num(w[C('would_attempts')]), en(w[C('last_action')], LB_ACTION_ENUM),
            ts(w[C('opened_at')]), ts(w[C('last_seen')]), ts(w[C('closed_at')]), ts(w[C('notified_at')])].join('\t'));
  }
  return L.join('\n');
}

// ---------- 保全部隊へ送る要約（会社の決定0208・2026-11-27・I-SQ1・I-SQ5） ----------
//   ★Worker の許可リスト（worker/src/lib/squad-schema.js）の形。会員番号の配列 i は送らない（件数 n_ids だけ）。
//     台帳の id・notify_code・notify_state・health_status シートの「内容」列（氏名入り）は読まない。台帳の時刻は時間単位に切り下げる
//   r … _lbHealStatusRead() の結果。snapAt … プロパティを読む直前の時刻（ms）
function lbHealStatusObject(r, snapAt, sendFail) {
  function ms(v) { if (v === null || v === undefined || v === '') return null; var n = Number(v); return (isFinite(n) && n >= 1e12 && n < 1e14) ? Math.floor(n) : null; }
  function cnt(v) { var n = Number(v); return (isFinite(n) && n >= 0 && n <= 1e6) ? Math.floor(n) : 0; }
  function hr(v) { var n = ms(v); return n === null ? null : Math.floor(n / 3600000) * 3600000; }
  function enN(v, list) { var x = _lbHsEn(v, list); return x === '' ? null : x; }
  var stages = _lbHsStages(), rejected = 0, unknown = 0;
  var sm = (r.sm.none || r.sm.broken) ? {} : r.sm;
  var since = (r.since.none || r.since.broken) ? {} : r.since;
  var items = [], its = _lbHsIsArr(sm.items) ? sm.items : [];
  for (var j = 0; j < its.length && items.length < 100; j++) {
    var x = its[j] || {}, k = _lbHsKey(x.k);
    if (!k || k === '?') { k = '?'; unknown++; }   // 形の違う key は ?（表に無いだけの key はそのまま送る＝Worker が ? にして数える）
    var fa = _lbHsIsArr(x.f) ? x.f : [], f = [];
    for (var a = 0; a < fa.length; a++) { if (k !== '?' && _lbFactAllowed(k, fa[a]) && f.indexOf(fa[a]) < 0 && f.length < 9) f.push(fa[a]); else rejected++; }
    items.push({ k: k, cls: _lbHsEn(x.cls, LB_HS_CLS) || '?', st: _lbHsEn(x.st, stages) || '?', sev: _lbHsEn(x.sev, LB_HS_SEV) || '?',
                 c: cnt(x.c), f: f, n_ids: _lbHsIsArr(x.i) ? Math.min(x.i.length, 1e6) : 0, since: ms(since[k]) });
  }
  var incidents = [];
  if (r.sheet === 'ok') {
    var C = function (n) { return _lbIncCol(n); };
    for (var q = r.rows.length - 1; q >= 0 && incidents.length < 60; q--) {
      var w = r.rows[q], ik = _lbHsKey(w[C('key')]) || '?';
      incidents.push({ k: ik, cls: _lbHsEn(w[C('cls')], LB_HS_CLS) || '?', stage: _lbHsEn(w[C('stage')], stages) || '?',
        status: _lbHsEn(w[C('status')], LB_STATUS_ENUM) || '?', attempts: cnt(w[C('attempts')]), would_attempts: cnt(w[C('would_attempts')]),
        last_action: enN(w[C('last_action')], LB_ACTION_ENUM),
        opened_at: hr(w[C('opened_at')]), last_seen: hr(w[C('last_seen')]), closed_at: hr(w[C('closed_at')]), notified_at: hr(w[C('notified_at')]) });
    }
  }
  var sv = r.save, sk = r.skip, ls = r.lease;
  var mr = _lbHsEn(r.modeRaw, ['off', 'practice', 'on']);
  var sf = sendFail || {}, sfo = {};
  for (var s = 0; s < LB_SQUAD.FAIL_KEYS.length; s++) sfo[LB_SQUAD.FAIL_KEYS[s]] = cnt(sf[LB_SQUAD.FAIL_KEYS[s]]);
  return {
    schema: 1, kind: 'digest', gas_build: String(LB_HEALTH_BUILD).slice(0, 11), snap_at: snapAt, check_id: ms(sm.check_id),
    health_last: ms(r.health_last), health_done: ms(r.health_done), heal_last: ms(r.heal_last), heal_done: ms(r.heal_done),
    watch_from: ms(r.watch_from), practice_from: ms(r.practice_from),
    digest_date: /^\d{4}-\d{2}-\d{2}$/.test(r.digest_date) ? r.digest_date : null,
    mode: mr === '' ? 'unset' : mr, completed: sm.completed === true, gate: enN(r.gate, ['ok', 'status_broken', 'no_status', 'not_done', 'not_completed', 'stale']),
    save_last: (sv.none || sv.broken) ? null : { saved: sv.saved === true, why: enN(sv.why, LB_SAVE_WHY.concat(['other'])), check_id: ms(sv.check_id),
                                                header_repaired: sv.header_repaired === true, repairs: cnt(sv.repairs) },
    skip: (sk.none || sk.broken) ? null : { count: cnt(sk.count), last: ms(sk.last), entry: enN(sk.entry, LB_SKIP_ENTRY), why: enN(sk.why, LB_SKIP_WHY) },
    lease: { present: !ls.none, until: ls.none || ls.broken ? null : ms(ls.until), entry: ls.none || ls.broken ? null : enN(ls.entry, LB_SKIP_ENTRY) },
    items: items, incidents: incidents,
    facts_rejected: Math.min(1e6, cnt(sm.facts_rejected) + rejected), unknown_keys: unknown, send_fail: sfo
  };
}

// ---------- 修理（§6） ----------
//   トリガーを数える
function _lbHealCountTriggers() {
  var all = ScriptApp.getProjectTriggers(), by = {};
  for (var i = 0; i < all.length; i++) { var h = all[i].getHandlerFunction(); by[h] = (by[h] || 0) + 1; }
  return { total: all.length, by: by };
}
//   足りない処理名のトリガーを1本ずつ足す（★消さない・既存の setup* を呼ばない。I-H3〜I-H6）
//   planOnly=true は数えるだけ（練習モード）
//   返り値 { result: 固定のコード, added: [...], plan: [...] }
function lbHealAddMissingTriggers(names, g, planOnly) {
  var out = { result: '', added: [], plan: [] };
  var want = [];
  for (var i = 0; i < (names || []).length; i++) {
    var n = names[i];
    if (LB_HEAL_SCHEDULE.hasOwnProperty(n) && LB_HEAL_TARGETS.indexOf(n) >= 0 && want.indexOf(n) < 0) want.push(n);
  }
  var cnt = _lbHealCountTriggers();
  var cand = [], noConfig = [];
  var edgeOk = !!(_lbProp('EDGE_URL') && _lbProp('EDGE_SECRET'));
  for (var j = 0; j < want.length; j++) {
    if (cnt.by[want[j]] > 0) continue;   // 0本の処理名だけ
    if (LB_HEAL_NEEDS_EDGE[want[j]] && !edgeOk) { noConfig.push(want[j]); continue; }
    //   ★作業依頼の見回りは EDGE_JOB_ON が 1 のときだけ（止めている＝わざと。止めた状態を勝手に戻さない）
    if (want[j] === 'edgeJobPoll' && String(_lbProp('EDGE_JOB_ON') || '') !== '1') { noConfig.push(want[j]); continue; }
    cand.push(want[j]);
  }
  out.plan = cand.slice();
  if (!cand.length) { out.result = noConfig.length ? 'skip_no_config' : 'skip_no_target'; return out; }
  if (cnt.total + cand.length > LB_HEAL.TRIGGER_MAX) { out.result = 'skip_near_limit'; return out; }
  if (planOnly) { out.result = noConfig.length ? 'skip_no_config' : ''; return out; }
  var stop = '';
  for (var k = 0; k < cand.length; k++) {
    if (!_lbLeaseOk(g)) { stop = 'lease_lost'; break; }
    var c2 = _lbHealCountTriggers();   // ★作る直前に数え直す（別の処理が作っていれば作らない）
    if (c2.by[cand[k]] > 0) continue;
    if (c2.total + 1 > LB_HEAL.TRIGGER_MAX) { stop = 'skip_near_limit'; break; }
    try { LB_HEAL_SCHEDULE[cand[k]]().create(); out.added.push(cand[k]); }
    catch (e) { stop = 'create_failed'; break; }
  }
  //   ★作った後にもう一度数える。2本以上なら消さずに escalated
  var c3 = _lbHealCountTriggers(), dup = false, miss = false;
  for (var a = 0; a < out.added.length; a++) {
    if (c3.by[out.added[a]] >= 2) dup = true;
    else if (!(c3.by[out.added[a]] >= 1)) miss = true;
  }
  if (dup) out.result = 'dup_after';
  else if (out.added.length && c3.total > LB_HEAL.TRIGGER_MAX) out.result = 'over_limit_after';   // ★作った後に上限を超えた（消さない）
  else if (miss) out.result = 'create_failed';
  else if (stop) out.result = stop;
  else if (noConfig.length) out.result = 'skip_no_config';
  else out.result = (out.added.length === 1) ? 'add_trigger:' + out.added[0] : (out.added.length ? 'add_trigger:multi' : 'skip_no_target');
  return out;
}

//   修理の入口（lbNudgeDaily の最後から毎日1回・専用のトリガーは無い）。
//   nudgeStartMs … lbNudgeDaily が始まった時刻（数のときだけ使う。それ以外＝イベント・true・未指定は「いま」）。
//     ★修理の予算＝min(4分, 5分 − うながしにかかった時間)。60秒未満なら始めず no_time を数える（GAS の6分の上限に当てない）
function lbSelfHeal(nudgeStartMs) {
  var res = _lbSelfHealMain(nudgeStartMs);
  //   ★保全部隊へ要約を送る（完走の印の後・会社の決定0208）。lbNudgeDaily の開始から5分30秒を過ぎていたら送らず数える
  try {
    var st0 = (typeof nudgeStartMs === 'number' && isFinite(nudgeStartMs)) ? nudgeStartMs : null;
    if (st0 !== null && Date.now() - st0 > LB_SQUAD.HEAL_LEFT_MS) _lbSquadCount('skipped_time');
    else lbSquadSend('digest');
  } catch (eSq) {}
  return res;
}
function _lbSelfHealMain(nudgeStartMs) {
  var p = PropertiesService.getScriptProperties();
  var t0 = Date.now();
  var startMs = (typeof nudgeStartMs === 'number' && isFinite(nudgeStartMs) && nudgeStartMs <= t0) ? nudgeStartMs : t0;
  var budget = Math.min(LB_HEAL.BUDGET_MS, LB_HEAL.NUDGE_TOTAL_MS - (t0 - startMs));
  try { p.setProperty(LB_HEAL.HEAL_LAST_PROP, String(t0)); } catch (e) {}
  var mode = _lbSelfHealMode();
  var res = { mode: mode, ran: false, gate: '', actions: [], budgetMs: budget };
  try {
    if (mode === 'practice') { if (!_lbProp(LB_HEAL.PRACTICE_FROM_PROP)) p.setProperty(LB_HEAL.PRACTICE_FROM_PROP, String(t0)); }
    else p.deleteProperty(LB_HEAL.PRACTICE_FROM_PROP);
  } catch (e0) {}
  if (mode === 'off') {
    try { p.setProperty(LB_HEAL.HEAL_DONE_PROP, String(Date.now())); } catch (e1) {}
    Logger.log('lbSelfHeal: off');
    return res;
  }
  if (budget < LB_HEAL.MIN_HEAL_MS) {   // ★うながしが長かった日は修理を始めない（完走の印も書かない＝続けば selfheal_stale）
    _lbHealthSkipNote('heal', 'no_time'); res.gate = 'skip_no_time'; Logger.log('lbSelfHeal: 見送り no_time'); return res;
  }
  var lease = _lbLeaseAcquire('heal');
  if (!lease.ok) { _lbHealthSkipNote('heal', lease.why); res.gate = 'skip_' + lease.why; Logger.log('lbSelfHeal: 見送り ' + lease.why); return res; }
  //   ★修理の副作用は全部 _lbLeaseOk（延長できたときだけ）。延長できなければ副作用をせず次回へ
  var g = _lbLeaseGuard(lease, 'heal');
  try {
    var gate = _lbSelfHealGate(t0);
    res.gate = gate.why;
    if (gate.ok) { res.ran = true; _lbSelfHealRun(gate.sum, mode, g, t0, res, budget); }
    //   ★完走の印は**印を放す前に**、延長できたときだけ書く（関門②4回目：放した後に書くと、別の実行が印を取った後の書き込みになる）
    if (!g.dead && _lbLeaseOk(g)) { try { p.setProperty(LB_HEAL.HEAL_DONE_PROP, String(Date.now())); } catch (e2) {} }
  } finally {
    _lbLeaseRelease(lease.owner);
  }
  Logger.log('lbSelfHeal: ' + JSON.stringify(res));
  return res;
}
//   ★要約.check_id === LB_HEALTH_DONE・completed・26時間以内 のときだけ進む（I-H8）
function _lbSelfHealGate(nowMs) {
  var sum = null, done = 0;
  try { sum = JSON.parse(_lbProp(LB_HEAL.STATUS_PROP) || 'null'); } catch (e) { return { ok: false, why: 'status_broken' }; }
  done = Number(_lbProp(LB_HEAL.DONE_PROP) || 0);
  if (!sum || typeof sum !== 'object') return { ok: false, why: 'no_status' };
  if (!done || Number(sum.check_id) !== done) return { ok: false, why: 'not_done' };
  if (sum.completed !== true) return { ok: false, why: 'not_completed' };
  if (!(nowMs - done <= LB_HEAL.FRESH_MS) || done > nowMs) return { ok: false, why: 'stale' };
  if (Object.prototype.toString.call(sum.items) !== '[object Array]') return { ok: false, why: 'status_broken' };
  return { ok: true, why: 'ok', sum: sum };
}
var LB_HEAL_KEYS = ['trigger_missing', 'cancel_notes_unready'];
function _lbSelfHealRun(sum, mode, g, t0, res, budget) {
  var sh = _lbIncSheet(g, false);
  if (!sh) { res.gate = 'no_ledger'; return; }
  var rd = _lbIncRead(sh);
  if (!rd.ok) { res.gate = rd.why; return; }
  var rows = rd.rows, W = LB_HEAL.COLS.length, C = function (n) { return _lbIncCol(n); };
  var items = {}; for (var i = 0; i < sum.items.length; i++) items[sum.items[i].k] = sum.items[i];
  function writeRow(r) {
    if (!_lbLeaseOk(g)) return false;
    sh.getRange(r + 2, 1, 1, W).setValues([rows[r]]);
    return true;
  }
  for (var r = 0; r < rows.length; r++) {
    var row = rows[r], key = String(row[C('key')]), st = String(row[C('status')]);
    if (String(row[C('cls')]) !== 'A' || LB_HEAL_KEYS.indexOf(key) < 0 || (st !== 'open' && st !== 'fixing')) continue;
    if (Date.now() - t0 > budget) { res.budget = true; break; }   // 予算（最大4分・うながしの残り）で打ち切り
    var item = items[key];
    if (!item) continue;   // 最新の要約に無い＝次の点検が閉じる
    var practice = (mode !== 'on');
    var att = Number(row[C('attempts')]) || 0, would = Number(row[C('would_attempts')]) || 0;
    if (!practice && att >= LB_HEAL.MAX_ATTEMPTS) {
      _lbIncSetEnum(row, 'status', 'escalated', LB_STATUS_ENUM); _lbIncSetEnum(row, 'last_action', 'skip_attempts', LB_ACTION_ENUM);
      if (!writeRow(r)) { res.actions.push('lease_lost'); return; }
      res.actions.push(key + ':skip_attempts');
      continue;
    }
    if (practice && would >= LB_HEAL.MAX_ATTEMPTS) continue;
    var code = '';
    if (practice) {
      //   ★練習：status を fixing にしない・attempts を使わない。would_attempts だけ増やす
      if (key === 'trigger_missing') {
        var pl = lbHealAddMissingTriggers(item.f || [], g, true);
        code = pl.result ? 'practice_' + pl.result
             : ('practice_add_trigger:' + (pl.plan.length === 1 ? pl.plan[0] : 'multi'));
      } else code = 'practice_setup_cancel_notes';
      row[C('would_attempts')] = would + 1;
      _lbIncSetEnum(row, 'last_action', code, LB_ACTION_ENUM);
      if (!writeRow(r)) { res.actions.push('lease_lost'); return; }
      res.actions.push(key + ':' + code);
      continue;
    }
    //   ★本番：呼ぶ前に attempts +1・fixing（呼んだ後に落ちても「試した」に数える＝3回で必ず止まる）
    row[C('attempts')] = att + 1;
    _lbIncSetEnum(row, 'status', 'fixing', LB_STATUS_ENUM);
    if (!writeRow(r)) { res.actions.push('lease_lost'); return; }
    var escalate = false;
    try {
      if (key === 'trigger_missing') {
        var hr = lbHealAddMissingTriggers(item.f || [], g, false);
        code = hr.result;
        escalate = (code === 'skip_no_config' || code === 'skip_near_limit' || code === 'skip_no_target' || code === 'dup_after' || code === 'over_limit_after');
      } else {
        if (!_lbLeaseOk(g)) code = 'lease_lost';
        else {
          var cr = String(setupCancelNotesSheet());
          code = 'setup_cancel_notes:' + (/^(created|ok|rewrote|mismatch)$/.test(cr) ? cr : 'exception');
          if (cr === 'mismatch') escalate = true;   // データ行があって見出しが違う＝触らない
          _LB_CN_READY = null;
          res.after = { cancelNotesReady: !!_lbCnHealth(Date.now()).ready };   // 直後の測り直しは記録だけ（閉じるのは次の点検）
        }
      }
    } catch (eH) { code = (key === 'trigger_missing') ? 'heal_exception' : 'setup_cancel_notes:exception'; }
    _lbIncSetEnum(row, 'last_action', code, LB_ACTION_ENUM);
    if (escalate) _lbIncSetEnum(row, 'status', 'escalated', LB_STATUS_ENUM);
    if (code === 'lease_lost') { res.actions.push(key + ':lease_lost'); return; }
    if (!writeRow(r)) { res.actions.push('lease_lost'); return; }
    res.actions.push(key + ':' + code);
  }
}


// ============================================================
// 消化ペースの週次レポート（トレーナーへLINE／オーナーへメール）
//   目的は「使い切れずに終わる会員を、まだ間に合ううちに拾う」こと。
//   声かけは関係性のあるトレーナーがやる方が効くので、システムは顧客に直接送らず**担当へ渡す**。
//   閾値は Script Property で調整可能（実データの分布を見てから決められるように）：
//     LB_PACE_WARN  … 要フォロー（既定 2.0＝週2回ペースが必要）
//     LB_PACE_ALERT … ほぼ間に合わない（既定 3.0＝週3回ペースが必要）
//   トリガーは setupLineTriggers（毎週月曜 8時）。
// ============================================================
//   LB_PACE_WARN  … 何回分の遅れで要フォローとするか（既定 1.0回）
//   LB_PACE_ALERT … 何回分の遅れで深刻とするか（既定 2.0回）
//   ※チケットは「期限30日以内に残あり＝🔴」「月1回ペースで間に合わない＝⚠️」の固定判定。
function _lbPaceThresholds() {
  function num(key, def) { var v = Number(_lbProp(key)); return (_lbIsFiniteNum(v) && v > 0) ? v : def; }
  return { warn: num('LB_PACE_WARN', 1), alert: num('LB_PACE_ALERT', 2) };
}
function weeklyPaceReport(dryRunArg) {
  //   ★同じ穴（2026-10-11）。トリガーの第1引数はイベントオブジェクトなので
  //     dryRun が常に真になり、**トレーナーへのLINEもメールも一度も送られていなかった。**
  var dryRun = (dryRunArg === true);
  var th = _lbPaceThresholds();
  var r = _lbCollectPace(true);   // 週次は最新の契約で判断する
  var byTrainer = {}, allLines = [];
  function mark(behind) { return behind >= th.alert ? '🔴' : '⚠️'; }
  function add(tid, line) { (byTrainer[tid] = byTrainer[tid] || []).push(line); allLines.push(line); }

  // 月額：均等ペース（月4回なら週1回）からの遅れで判定。予定どおりの会員は載せない。
  for (var i = 0; i < r.monthly.length; i++) {
    var x = r.monthly[i];
    if (x.behind < th.warn) continue;
    add(x.trainerId, mark(x.behind) + ' ' + x.name + '様　月' + x.quota + '回（週' + x.weekly + '回ペース）\n' +
      '　今月' + x.used + '回／本来' + x.should + '回 → ' + x.behind + '回分の遅れ（残' + x.rem + '回）');
  }
  // チケット：最低ライン＝月1回。期限が迫っている／月1回では間に合わない会員だけを載せる。
  for (var j = 0; j < r.ticket.length; j++) {
    var y = r.ticket[j];
    var urgent = (y.daysLeft != null && y.daysLeft <= 30);
    if (!urgent && !(y.needPerMonth > 1)) continue;
    add(y.trainerId, (urgent ? '🔴' : '⚠️') + ' ' + y.name + '様　チケット残' + y.rem + '回／期限' + y.expire +
      (y.daysLeft != null ? '（あと' + y.daysLeft + '日）' : '') + '\n' +
      '　月' + y.needPerMonth + '回ペースが必要' + (y.needPerMonth > 1 ? '＝月1回では使い切れません' : '') + (urgent ? '　※失効が近づいています' : ''));
  }

  // トレーナーへ（自分の担当分だけ・LINE）。該当が無いトレーナーには送らない＝無駄な通知を出さない。
  var sentTr = 0;
  for (var tid in byTrainer) {
    var lid = getTrainerLineId(tid);
    if (!lid) continue;
    var msg = '【今週のフォロー候補】\n消化が偏らないよう、ご予約のお声かけをお願いします。\n（月末にまとめて通うのではなく、均等なペースで習慣にしていただくのが目的です）\n\n' + byTrainer[tid].join('\n\n');
    if (!dryRun && _lbPush(lid, msg, 'pace_trainer')) sentTr++;
  }
  // オーナーへ（全体・メール＝LINE通数を消費しない）
  var body = '消化ペースの週次レポート\n今月の経過：' + r.month.elapsedPct + '%／残り' + r.month.daysLeft + '日\n'
    + '判定：月額＝均等ペース（月4回なら週1回）から' + th.warn + '回以上の遅れで要フォロー／' + th.alert + '回以上で深刻\n'
    + '　　　チケット＝最低ライン月1回。期限30日以内または月1回で間に合わない場合に掲載\n\n'
    + (allLines.length ? allLines.join('\n') : '該当なし（全員が間に合うペースです）')
    + '\n\n対象会員：' + r.checked + '名／今月の月額を消化済み：' + r.done + '名';
  var to = _lbAlertEmail();
  if (!dryRun && to) { try { GmailApp.sendEmail(to, '【消化ペース】要フォロー ' + allLines.length + '名', body); } catch (e) { Logger.log('ペースレポート送信失敗: ' + e.message); } }
  Logger.log(body);
  return { targets: allLines.length, trainersNotified: sentTr, checked: r.checked, dryRun: !!dryRun, thresholds: th };
}
// 送信せずに内容だけ確認する（GASエディタから実行）
function runPaceReportDryRun() { return weeklyPaceReport(true); }

// ============================================================
// 予約データの健康診断（★読み取りのみ）
//   debugOrphanEvents が見るのは「カレンダーと台帳の食い違い」だけ。
//   それとは別に、台帳の中だけで起きる損失がある：
//     ・同じ予約が二重に取り込まれる → 残数が多重に消化される（顧客の損）
//     ・残数計算が壊れて表示できない → 予約できない／過大に見える
//     ・未紐付けの予約が残る → 消化が計上されない（店舗の損）
//   月1回これを回せば、顧客からの申告を待たずに拾える。
// ============================================================
//   opts.skipMembers === true … ②（全会員の残数を1人ずつ計算する）を飛ばす。日次点検だけが渡す。
//     ★日次点検は②の結果（broken / noContract / checked）を**どこにも使っていない**。
//       点検の member_broken / member_nocontract は「会員データ」の段（refreshPaceBoard → LB_PACE_META）から読む。
//       ②は同じ全会員の _lbBuildHome をもう一度回すだけで、2026-11-29 の点検ではこの段だけで 124.6 秒かかり、
//       4分の打ち切りでカレンダー以降の段が一度も走らなかった（版 2026-11-28a の LB_HEALTH_STEP）。
//     ★`=== true` だけで判定する（GAS エディタの実行・時間主導のトリガーは引数に別のものを渡しうる＝I-H の作法）
function debugDataHealth(opts) {
  var tz = SETTINGS.TIMEZONE, now = new Date();
  var _skipMembers = !!(opts && typeof opts === 'object' && opts.skipMembers === true);
  // ★契約フォームは5分キャッシュされる。キャッシュを読むと「契約が見つからない会員」が実態より
  //   多く出て、1分後の再実行で結果が変わる（2026-09-15に実測：8秒/4名 → 59秒/0名）。
  //   診断は速度より正確さを取り、必ず実データを読む。（②を飛ばすときは契約を読まないので消さない）
  if (!_skipMembers) { try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {} }
  var out = ['=== 予約データの健康診断 ' + Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm') + '（読み取りのみ）==='];
  var dupEv = [], dupSlot = [], future = [];
  //   ★振替の件数を数える（2026-10-08）。
  //     段階3-a の最後の条件に「振替が1件起きた後の照合が一致」がある。
  //     振替は会員本人のLINEからしか入口がなく、私が作って試せない
  //     （検証用の会員はLINE未連携にしてある。通知が実在の誰かに飛ぶ経路を作らないため）。
  //     だから**自然に起きるのを待つ**。待つには「起きたかどうか」が分からないと困る。
  //     0件なら「まだ確認できていない」と分かる。読み取りは既にある走査に相乗りする。
  var transferAll = 0, transferThisMonth = 0;
  var _tmKey = _lbMonthKeyJst(now.getTime());

  // ---- ① 台帳の重複（残数の多重消化）----
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 14).getValues();
    var seenEv = {}, seenSlot = {};
    var horizon = _lbBookingHorizonEnd(now);
    for (var i = 0; i < v.length; i++) {
      var st = String(v[i][6]);
      if (st !== 'confirmed' && st !== 'consumed') continue;
      var cid = String(v[i][2]), nm = String(v[i][1]), evId = String(v[i][12] || '');
      var d = _lbParseResvDate(v[i][0]);
      var when = d ? Utilities.formatDate(d, tz, 'M/d HH:mm') : String(v[i][0]);
      // a) 同一カレンダー予定を2回取り込んでいる
      if (evId) {
        var k1 = evId + '|' + cid;
        if (seenEv[k1]) dupEv.push('行' + (i + 2) + ' ' + nm + ' ' + when + '（同じカレンダー予定を重複取込）');
        else seenEv[k1] = true;
      }
      // b) evIdが違っても「同じ人・同じ日時」で2行＝実質の重複（手動紐付けの多重実行など）
      if (d) {
        var k2 = Utilities.formatDate(d, tz, 'yyyyMMddHHmm') + '|' + String(nm).replace(/\s+/g, '').replace(/様+$/, '');
        if (seenSlot[k2]) dupSlot.push('行' + (i + 2) + ' ' + nm + ' ' + when + '（同一日時に2行）');
        else seenSlot[k2] = true;
      }
      // c) 予約窓より先の未来（固定枠の先取り等。想定外なら要確認）
      //   入口（col9=channel）が transfer の行＝振替で取られた予約
      if (String(v[i][9] || '') === 'transfer') {
        transferAll++;
        if (d && _lbMonthKeyJst(d.getTime()) === _tmKey) transferThisMonth++;
      }
      if (d && d > horizon && st === 'confirmed') future.push(nm + ' ' + Utilities.formatDate(d, tz, 'M/d HH:mm') + '（担当' + String(v[i][5] || '') + '／channel=' + String(v[i][9] || '不明') + '）');
    }
  }

  // ---- ② 残数が算出できない会員（予約できない／表示が壊れる）----
  var broken = [], noContract = [], checked = 0;
  var mapSh = _skipMembers ? null : _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (mapSh && mapSh.getLastRow() > 1) {
    var mv = mapSh.getRange(2, 1, mapSh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var m = 0; m < mv.length; m++) {
      if (String(mv[m][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
      var cname = String(mv[m][MAP_COL.NAME - 1] || ''); if (!cname) continue;
      var ccid = String(mv[m][MAP_COL.CUSTOMER_ID - 1] || '');
      checked++;
      try {
        var h = _lbBuildHome(ccid, cname);
        if (h && h.reviewRequired) broken.push(cname + '（' + ccid + '）');
        else if (!h || !h.type) noContract.push(cname);
      } catch (e) { broken.push(cname + '（' + ccid + '）※例外: ' + e.message); }
    }
  }

  // ---- ③ 未紐付け（消化が計上されないまま残っている）----
  var unlinked = 0, unlinkedList = [];
  var ush = _lbSheet('line_unlinked');
  if (ush && ush.getLastRow() > 1) {
    unlinked = ush.getLastRow() - 1;
    var uv = ush.getRange(2, 1, unlinked, 7).getValues();
    for (var ui = 0; ui < uv.length; ui++) {
      var _ud = _lbParseResvDate(uv[ui][0]);   // セルがDate型で返ると生の文字列になるため必ず整形する
      var _ul = _ud ? _lbFmtWhenJa(_ud) : String(uv[ui][0]);
      unlinkedList.push(_ul + ' ' + String(uv[ui][1]) + '（担当' + String(uv[ui][2] || '?') + '／' + String(uv[ui][3] || '?') + '）' + (uv[ui][6] ? ' ※' + String(uv[ui][6]) : ''));
    }
  }

  function section(title, arr, note) {
    out.push('');
    out.push(title + '：' + arr.length + '件' + (arr.length ? '' : ' ✅'));
    for (var i = 0; i < Math.min(arr.length, 20); i++) out.push('   ・' + arr[i]);
    if (arr.length > 20) out.push('   …ほか' + (arr.length - 20) + '件');
    if (arr.length && note) out.push('   → ' + note);
  }
  section('① 同じカレンダー予定の重複取込【残数が多重に減る】', dupEv, 'runDedupeReservations（dryRun=true）で確認→是正できます');
  section('② 同一日時に2行【実質の重複】', dupSlot, '手動紐付けの多重実行の疑い。内容を確認のうえ片方をchangedに');
  if (_skipMembers) { out.push(''); out.push('③ 残数を算出できない会員：日次点検では省略（会員データの段＝refreshPaceBoard で見ています）'); }
  else section('③ 残数を算出できない会員【予約できない/表示が壊れる】', broken, 'runRemainingDebug に氏名を入れて原因を特定してください（pack未入力・契約不備など）');
  section('④ 予約窓より先の予約', future, '固定枠の先取りなら正常。身に覚えが無ければ要確認');
  out.push('');
  if (!_skipMembers) out.push('契約が見つからない会員：' + noContract.length + '件' + (noContract.length ? '（' + noContract.slice(0, 10).join(', ') + '）＝退会・契約切れなら正常' : ' ✅'));
  out.push('');
  out.push('未紐付けの予約（line_unlinked）：' + unlinked + '件' + (unlinked ? ' → トレーナー管理画面「未紐付け予約を紐付ける」から会員を選ぶと残数に計上されます' : ' ✅'));
  for (var uj = 0; uj < Math.min(unlinkedList.length, 20); uj++) out.push('   ・' + unlinkedList[uj]);
  if (unlinkedList.length > 20) out.push('   …ほか' + (unlinkedList.length - 20) + '件');
  if (!_skipMembers) out.push('残数を確認した会員：' + checked + '名');
  var txt = out.join('\n');
  Logger.log(txt);
  _LB_DATA_HEALTH_TEXT = txt;   // ★文字列でも取れるようにする（作業依頼から中身を見るため）
  return { dupEv: dupEv, dupSlot: dupSlot, broken: broken, future: future, noContract: noContract, unlinked: unlinked, unlinkedList: unlinkedList, checked: checked,
           transferAll: transferAll, transferThisMonth: transferThisMonth, membersSkipped: _skipMembers };
}

// 健康診断の結果を文字列で返す（読み取りだけ）。
//   エディタを開かなくても中身を確認できるようにするため（2026-09-30）。
var _LB_DATA_HEALTH_TEXT = '';
function dataHealthText() {
  _LB_DATA_HEALTH_TEXT = '';
  try { debugDataHealth(); } catch (e) { return '健康診断に失敗しました: ' + (e && e.message); }
  return _LB_DATA_HEALTH_TEXT || '（結果を取得できませんでした）';
}

// 前日リマインドを今すぐ手動送信する（トリガー不発のリカバリ用・★実際に顧客とトレーナーへ送信されます）
function runRemindersNow() {
  var r = sendLineReminders();
  Logger.log('手動送信の結果: ' + JSON.stringify(r));
  return r;
}

// ============================================================
// セットアップ（オーナーがGASエディタで1回実行）
//   ・customer_line_map / trainer_master のヘッダ作成
//   ・LINE_CODE_SALT が無ければ生成
// ============================================================
// ============================================================
// テスト専用ヘルパー（通し検証用・staging環境でのみ動作）
// GASエディタから引数なしで実行 → ログに認証番号が出る → LIFFで入力
// ============================================================
function testLbIssueCode() {
  if (!PropertiesService.getScriptProperties().getProperty('STAGING_SPREADSHEET_ID')) {
    Logger.log('⛔ 拒否：STAGING_SPREADSHEET_ID未設定。本番環境ではテスト実行しません（本番SS汚染防止）。');
    return;
  }
  var r = issueVerifyCode({ customerId: 'TEST001', name: 'テスト太郎', phone: '09000000000' });
  Logger.log('✅ テスト会員の認証番号 = ' + (r && r.code) + '（有効期限 ' + (r && r.expiresAt) + '）');
  Logger.log(JSON.stringify(r));
  return r;
}

// 1F担当ブロック(Codex#1)の事前検証・読み取りのみ：1Fの3分割予約が既知担当に帰属するか、全員ブロック(blockAll)が0か。
//   ★PIIは出さない（顧客名を出さず 種別/担当姓/帰属先trainerId のみ）。フラグONの前にこれで安全確認。
function testLb1FBlock() {
  var now = new Date(), endD = new Date(now.getTime() + SETTINGS.SYNC_DAYS * 86400000);
  var surToId = {}; for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) { surToId[_lbNormTok(CALENDAR_IDS.TRAINERS[i].name.split(' ')[0])] = CALENDAR_IDS.TRAINERS[i].id; }
  var copts = { b1Id: CALENDAR_IDS.CAPACITY_B1, oneFId: CALENDAR_IDS.CAPACITY_1F, surToId: surToId, isMember: function () { return false; } };
  var cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_1F);
  if (!cal) { Logger.log('❌ 1Fカレンダー取得不能→フラグONは不可(fail-closedで全予約拒否になる)'); return; }
  var evs = cal.getEvents(now, endD);
  var total = evs.length, parsed = 0, byTid = { A: 0, B: 0, C: 0 }, blockAll = [];
  var modeCnt = {};
  for (var e = 0; e < evs.length; e++) {
    var cls = _lbClassifyBooking(String(evs[e].getTitle()), CALENDAR_IDS.CAPACITY_1F, copts);
    if (!cls.parsed) continue;
    parsed++;
    modeCnt[cls.mode] = (modeCnt[cls.mode] || 0) + 1;
    if (cls.trainerId) byTid[cls.trainerId] = (byTid[cls.trainerId] || 0) + 1;
    else blockAll.push('種別「' + cls.kind + '」担当姓「' + cls.sur + '」');   // 担当姓不明＝全員ブロック要因
  }
  var mc = []; for (var m in modeCnt) mc.push(m + ':' + modeCnt[m]);
  Logger.log('=== 1F担当ブロック 事前検証（未来' + SETTINGS.SYNC_DAYS + '日・読み取りのみ）===');
  Logger.log('1F総イベント: ' + total + ' / 3分割予約(帰属対象): ' + parsed + ' / 非予約(無視): ' + (total - parsed));
  Logger.log('担当帰属: A(中野)=' + (byTid.A || 0) + ' / B(鈴木)=' + (byTid.B || 0) + ' / C(沖)=' + (byTid.C || 0));
  Logger.log('mode内訳: ' + (mc.join(' / ') || 'なし'));
  Logger.log('★全員ブロック要因(担当姓不明): ' + blockAll.length + '件' + (blockAll.length ? ' → ' + blockAll.join(' / ') : ''));
  Logger.log(blockAll.length ? '⚠️ 担当姓不明が有る＝フラグONで該当時間帯が全トレーナー予約不可になる。1Fタイトルの姓を中野/鈴木/沖に是正してからON。' : '✅ 全員ブロック要因なし＝フラグONにしても過剰ブロックは起きない。');
  Logger.log('現在のLB_1F_TRAINER_BLOCK: ' + (String(PropertiesService.getScriptProperties().getProperty('LB_1F_TRAINER_BLOCK') || '(未設定=OFF)')));
}

// テスト専用・読み取りのみ：契約フォームSS（請求管理ブック1ch84の「フォームの回答」）の列構成を把握。
//   ★PIIの値は出力しない。列名・列数・件数のみ（残数参照の設計用）。
function testLbReadContractSheet() {
  var ss = SpreadsheetApp.openById('1ch84msnulH7HX5DZ82yd0nRl5Hm95Ho72J39WCNfVkc');
  var sheets = ss.getSheets();
  var sh = null;
  for (var i = 0; i < sheets.length; i++) { if (sheets[i].getName().indexOf('フォーム') >= 0) { sh = sheets[i]; break; } }
  if (!sh) { Logger.log('「フォーム」を含むシート未検出。全シート: ' + sheets.map(function (s) { return s.getName(); }).join(' / ')); return; }
  var lastCol = sh.getLastColumn();
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  Logger.log('=== シート「' + sh.getName() + '」の列構成（値は出しません・列名のみ）===');
  Logger.log('契約データ件数: ' + Math.max(0, sh.getLastRow() - 1) + ' 件 / 列数: ' + lastCol);
  for (var j = 0; j < headers.length; j++) { Logger.log((j + 1) + '列目: ' + headers[j]); }
}

// 移行Phase1・読み取りのみ：本番契約26行の「中身の品質」を検証（値は出さず・行番号とカウントのみ）。
//   目的：担当トレーナー／顧客ID(col18)／電話／種別／単価 が全行埋まっているか＝移行の前提を確定。
function testLbValidateContracts() {
  var sh = _lbContractSheet();
  if (!sh) { Logger.log('契約シート未検出'); return; }
  var last = sh.getLastRow(); if (last < 2) { Logger.log('契約データなし'); return; }
  var lastCol = sh.getLastColumn();
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  function col(sub) { for (var j = 0; j < headers.length; j++) { if (String(headers[j]).indexOf(sub) >= 0) return j; } return -1; }
  var cName = col('お客様名'), cType = col('種別'), cTr = col('担当'), cPhone = col('電話'),
      cPrice = col('単価'), cCid = col('顧客ID'), cStart = col('開始日'), cEnd = col('終了日');
  var vals = sh.getRange(2, 1, last - 1, lastCol).getValues();
  var n = vals.length;
  var blankName = [], blankTr = [], badTr = [], blankCid = [], blankPhone = [], blankType = [];
  var nameToCids = {};   // 正規化氏名→{cid:true} 同名で別IDが割れていないか
  for (var i = 0; i < n; i++) {
    var r = vals[i], rowNo = i + 2;
    var nm = cName >= 0 ? _lbNormName(r[cName]) : '';
    var tr = cTr >= 0 ? String(r[cTr] || '').trim() : '';
    var cid = cCid >= 0 ? String(r[cCid] || '').trim() : '';
    var ph = cPhone >= 0 ? _lbNormPhone(r[cPhone]) : '';
    var ty = cType >= 0 ? String(r[cType] || '').trim() : '';
    if (!nm) blankName.push(rowNo);
    if (!tr) blankTr.push(rowNo); else if (!_lbTrainerIdByName(tr)) badTr.push(rowNo);
    if (cCid < 0 || !cid) blankCid.push(rowNo);
    if (!ph) blankPhone.push(rowNo);
    if (!ty) blankType.push(rowNo);
    if (nm) { if (!nameToCids[nm]) nameToCids[nm] = {}; if (cid) nameToCids[nm][cid] = true; }
  }
  var splitNames = 0;
  for (var k in nameToCids) { if (Object.keys(nameToCids[k]).length > 1) splitNames++; }
  Logger.log('=== 契約データ品質検証（値は出さず・行番号のみ）===');
  Logger.log('総行数: ' + n + ' / 列: 担当=' + (cTr + 1) + ' 顧客ID=' + (cCid + 1) + ' 電話=' + (cPhone + 1) + ' 種別=' + (cType + 1));
  Logger.log('氏名なし: ' + blankName.length + (blankName.length ? ' 行' + blankName.join(',') : ''));
  Logger.log('担当なし: ' + blankTr.length + (blankTr.length ? ' 行' + blankTr.join(',') : '') + '（★オーナー整備必須：予約時のトレーナー割当キー）');
  Logger.log('担当が中野/鈴木/沖に一致しない: ' + badTr.length + (badTr.length ? ' 行' + badTr.join(',') : '') + '（★要名寄せ）');
  Logger.log('顧客ID記入済(col18): ' + (n - blankCid.length) + '/' + n + '（※システムが移行バッチで書き戻す列。現時点で空=正常。オーナー入力不要）');
  Logger.log('電話なし: ' + blankPhone.length + (blankPhone.length ? ' 行' + blankPhone.join(',') : '') + '（★オーナー整備必須：自己登録の照合キー）');
  Logger.log('種別なし: ' + blankType.length + (blankType.length ? ' 行' + blankType.join(',') : '') + '（★オーナー整備必須）');
  Logger.log('同名で顧客IDが2つ以上に割れている氏名: ' + splitNames + '件（>0なら同名別人か採番ミス・要確認）');
  Logger.log('=== 検証完了。★印(担当/電話/種別)の空=0 が Phase1 の合格条件。顧客IDは移行時に自動投入 ===');
}

// 移行Phase2の事前点検・読み取り中心：B1施設カレンダーの既存予約(種別_担当姓_顧客)を契約名と突合。
//   運用実態＝予約はB1に集約・担当はタイトルparts[1](姓)で表現・1Fは体験用で対象外（オーナー確認2026-08-05）。
//   種別別に「契約会員に一致/非会員」を集計。姓→trainerId不能も検出。不一致明細は sync_preview シートへbest-effort。
//   ログ主体（PIIなし）。line_reservations等の本番データは書かない。会員登録前でも実行可（契約名と突合）。
function testLbSyncPreview() {
  var csh = _lbContractSheet(); if (!csh) { Logger.log('契約シート未検出'); return; }
  var clast = csh.getLastRow(); if (clast < 2) { Logger.log('契約なし'); return; }
  var chead = csh.getRange(1, 1, 1, csh.getLastColumn()).getValues()[0];
  var nameCol = -1; for (var j = 0; j < chead.length; j++) { if (String(chead[j]).indexOf('お客様名') >= 0) { nameCol = j; break; } }
  if (nameCol < 0) { Logger.log('お客様名列なし'); return; }
  var cvals = csh.getRange(2, 1, clast - 1, csh.getLastColumn()).getValues();
  var contractNames = {}; for (var i = 0; i < cvals.length; i++) { var nm = _lbNormName(cvals[i][nameCol]); if (nm) contractNames[nm] = true; }
  var surToId = {}; for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) { surToId[CALENDAR_IDS.TRAINERS[t].name.split(' ')[0]] = CALENDAR_IDS.TRAINERS[t].id; }
  var copts = { b1Id: CALENDAR_IDS.CAPACITY_B1, oneFId: CALENDAR_IDS.CAPACITY_1F, surToId: surToId, isMember: function (c) { return !!contractNames[_lbNormName(c)]; } };
  var SESSION_KINDS = { '通常': 1, 'モニター': 1, 'オンライン': 1 };
  var now = new Date(), endD = new Date(now.getTime() + SETTINGS.SYNC_DAYS * 86400000), tz = SETTINGS.TIMEZONE;
  var scanTargets = [CALENDAR_IDS.CAPACITY_B1, CALENDAR_IDS.CAPACITY_1F];
  var scanned = 0, badTrainer = 0, unmatched = [];
  var sessMatched = {}, sessUnmatched = {}, nonSession = {};
  for (var s = 0; s < scanTargets.length; s++) {
    var cal = CalendarApp.getCalendarById(scanTargets[s]); if (!cal) continue;
    var evs = cal.getEvents(now, endD);
    for (var e = 0; e < evs.length; e++) {
      var cls = _lbClassifyBooking(String(evs[e].getTitle()), scanTargets[s], copts);
      if (!cls.parsed) continue;
      scanned++;
      if (!cls.trainerId) badTrainer++;
      if (!SESSION_KINDS[cls.kind]) { nonSession[cls.kind] = (nonSession[cls.kind] || 0) + 1; continue; }   // レンタル/体験＝非計上
      if (cls.isMemberSession) sessMatched[cls.kind] = (sessMatched[cls.kind] || 0) + 1;
      else { sessUnmatched[cls.kind] = (sessUnmatched[cls.kind] || 0) + 1; unmatched.push([Utilities.formatDate(evs[e].getStartTime(), tz, 'yyyy/MM/dd HH:mm'), cls.cname, cls.sur, cls.kind]); }
    }
  }
  var wrote = false;
  try {
    var ss = _lbSs(); var psh = ss.getSheetByName('sync_preview');
    if (psh) psh.clearContents(); else psh = ss.insertSheet('sync_preview');
    psh.getRange(1, 1, 1, 4).setValues([['予約日時', '顧客名(カレンダー)', '担当姓', '種別']]);
    if (unmatched.length) psh.getRange(2, 1, unmatched.length, 4).setValues(unmatched);
    wrote = true;
  } catch (ex) { Logger.log('sync_preview書込スキップ（SS一時エラー）: ' + ex.message); }
  function _fmt(o) { var a = [], tot = 0; for (var k in o) { a.push(k + ':' + o[k]); tot += o[k]; } return (a.length ? a.join(' / ') : 'なし') + '（計' + tot + '）'; }
  Logger.log('=== Phase2 同期プレビュー（B1＋1F・読み取り／書込はsync_previewのみ）===');
  Logger.log('3分割予約(未消化・未来' + SETTINGS.SYNC_DAYS + '日): ' + scanned + '件');
  Logger.log('会員セッション×契約一致（=同期対象）: ' + _fmt(sessMatched));
  Logger.log('会員セッション×契約に無い名前（要確認・表記ゆれ/契約漏れ）: ' + _fmt(sessUnmatched));
  Logger.log('非セッション（レンタル/体験＝残数計上せず）: ' + _fmt(nonSession));
  Logger.log('担当姓→trainerId変換不能: ' + badTrainer + '件（>0なら姓の表記ゆれ）');
  Logger.log(wrote ? '要確認明細 → sync_previewシート参照（PIIはシート内・オーナーのみ）' : '要確認明細のシート出力は今回スキップ（再実行で反映）');
  Logger.log('=== 同期対象＝会員セッション×契約一致。レンタル/体験は残数に数えない（容量/担当は別途エンジンで考慮）===');
}

// 移行Phase2の地ならし・読み取りのみ：既存カレンダーの実タイトル形式を監査。
//   ログは構造フィンガープリント（カテゴリ別カウント）のみ＝PIIをチャットに出さない。
//   全文は「title_audit」シート（予約管理SS内・オーナー自身が確認）へ。手動運用のタイトル形式を確定しPhase2方式を決める土台。
function testLbCalendarTitleAudit() {
  var now = new Date(), endD = new Date(now.getTime() + SETTINGS.SYNC_DAYS * 86400000), tz = SETTINGS.TIMEZONE;
  var cats = { shift: 0, consumed: 0, reserved: 0, check: 0, brk: 0, migrated: 0, other: 0 };
  var otherUnderscore = 0, otherSama = 0, otherPlain = 0, partsDist = {};
  var tok0 = {}, tok1 = {};   // 3分割OTHERの parts[0]/parts[1] 出現分布（種別語/担当名＝非PII）。parts[2]=顧客名は出さない。
  var rows = [];   // [カレンダー, 日時, タイトル全文, 分類] → title_audit シート（オーナー確認用）
  var scanTargets = [];
  for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) scanTargets.push({ label: CALENDAR_IDS.TRAINERS[t].name, email: CALENDAR_IDS.TRAINERS[t].email });
  scanTargets.push({ label: 'B1施設', email: CALENDAR_IDS.CAPACITY_B1 });
  var total = 0;
  for (var s = 0; s < scanTargets.length; s++) {
    var cal = CalendarApp.getCalendarById(scanTargets[s].email); if (!cal) continue;
    var evs = cal.getEvents(now, endD);
    for (var e = 0; e < evs.length; e++) {
      var title = String(evs[e].getTitle());
      total++;
      var cls;
      if (isShiftEvent(title)) { cats.shift++; cls = 'shift'; }
      else if (title.indexOf('[消化]') >= 0) { cats.consumed++; cls = 'consumed'; }
      else if (title.indexOf('[RESERVED]') === 0) { cats.reserved++; cls = 'reserved'; }
      else if (title.indexOf('✅') === 0) { cats.check++; cls = 'check'; }
      else if (title.indexOf('休憩') >= 0) { cats.brk++; cls = 'break'; }
      else if (title.indexOf('[MIGRATED]') >= 0) { cats.migrated++; cls = 'migrated'; }
      else {
        cats.other++; cls = 'OTHER';
        if (title.indexOf('_') >= 0) {
          otherUnderscore++; var pp = title.split('_'); partsDist[pp.length] = (partsDist[pp.length] || 0) + 1;
          if (pp.length === 3) { var a = pp[0].trim(), b = pp[1].trim(); tok0[a] = (tok0[a] || 0) + 1; tok1[b] = (tok1[b] || 0) + 1; }
        }
        else if (title.indexOf('様') >= 0) otherSama++;
        else otherPlain++;
      }
      if (cls === 'OTHER' || cls === 'reserved' || cls === 'check' || cls === 'consumed')
        rows.push([scanTargets[s].label, Utilities.formatDate(evs[e].getStartTime(), tz, 'yyyy/MM/dd HH:mm'), title, cls]);
    }
  }
  var ss = _lbSs();
  var ash = ss.getSheetByName('title_audit'); if (ash) ss.deleteSheet(ash); ash = ss.insertSheet('title_audit');
  ash.getRange(1, 1, 1, 4).setValues([['カレンダー', '日時', 'タイトル全文', '分類']]);
  if (rows.length) ash.getRange(2, 1, rows.length, 4).setValues(rows);
  var pd = []; for (var k in partsDist) pd.push(k + '分割:' + partsDist[k]);
  Logger.log('=== カレンダー・タイトル監査（未来' + SETTINGS.SYNC_DAYS + '日／トレーナー3＋B1・読み取りのみ）===');
  Logger.log('総イベント: ' + total);
  Logger.log('出勤シフト: ' + cats.shift + ' / [消化]: ' + cats.consumed + ' / [RESERVED]: ' + cats.reserved + ' / ✅: ' + cats.check + ' / 休憩: ' + cats.brk + ' / [MIGRATED]: ' + cats.migrated);
  Logger.log('★その他(予約候補・システム形式でない): ' + cats.other + '　内訳 _含む:' + otherUnderscore + '(' + pd.join(' ') + ') / 様含む:' + otherSama + ' / 素:' + otherPlain);
  function _fmtTok(o) { var a = []; for (var kk in o) a.push('「' + kk + '」:' + o[kk]); return a.join(' / '); }
  Logger.log('3分割OTHERの parts[0]（種別候補・非PII）: ' + _fmtTok(tok0));
  Logger.log('3分割OTHERの parts[1]（担当候補・非PII）: ' + _fmtTok(tok1));
  Logger.log('→ 予約実体(OTHER/RESERVED/✅/消化)の全文は title_audit シート参照（PIIはシート内・オーナーのみ）');
  Logger.log('=== ★その他が多い＝手動タイトル。形式を見てPhase2の取り込み方式を決める ===');
}

// 軽量版・カレンダーのみ走査（SpreadsheetApp不使用＝タイムアウト回避）。3分割OTHERタイトルの
//   parts[0]（種別候補）/parts[1]（担当候補）分布をログに出す。顧客名(parts[2])は出さない。形式確定用。
function testLbTitleTokens() {
  var now = new Date(), endD = new Date(now.getTime() + SETTINGS.SYNC_DAYS * 86400000);
  var tok0 = {}, tok1 = {}, other = 0, partsDist = {};
  var targets = [];
  for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) targets.push({ label: CALENDAR_IDS.TRAINERS[t].name.split(' ')[0] + 'cal', email: CALENDAR_IDS.TRAINERS[t].email });
  targets.push({ label: 'B1', email: CALENDAR_IDS.CAPACITY_B1 });
  targets.push({ label: '1F', email: CALENDAR_IDS.CAPACITY_1F });
  var perCal = {};   // カレンダー別 {shift, booking(3分割), other}
  for (var s = 0; s < targets.length; s++) {
    var cal = CalendarApp.getCalendarById(targets[s].email); if (!cal) continue;
    var evs = cal.getEvents(now, endD);
    var pc = perCal[targets[s].label] = { shift: 0, booking: 0, other: 0, total: evs.length };
    for (var e = 0; e < evs.length; e++) {
      var title = String(evs[e].getTitle());
      if (isShiftEvent(title) || title.indexOf('休憩') >= 0) { pc.shift++; continue; }
      if (title.indexOf('_') < 0) { other++; pc.other++; continue; }
      var pp = title.split('_'); partsDist[pp.length] = (partsDist[pp.length] || 0) + 1;
      if (pp.length === 3) { pc.booking++; var a = pp[0].trim(), b = pp[1].trim(); tok0[a] = (tok0[a] || 0) + 1; tok1[b] = (tok1[b] || 0) + 1; }
      else pc.other++;
    }
  }
  function _fmt(o) { var a = []; for (var kk in o) a.push('「' + kk + '」:' + o[kk]); return a.join(' / '); }
  var pd = []; for (var k in partsDist) pd.push(k + '分割:' + partsDist[k]);
  Logger.log('=== タイトル・トークン分布＋カレンダー別内訳（SS不使用）===');
  Logger.log('_区切り分布: ' + pd.join(' / ') + ' / _なし:' + other);
  Logger.log('3分割 parts[0]（種別・非PII）: ' + _fmt(tok0));
  Logger.log('3分割 parts[1]（担当姓・非PII）: ' + _fmt(tok1));
  for (var lbl in perCal) { var c = perCal[lbl]; Logger.log('[' + lbl + '] 総' + c.total + ' / 出勤シフト' + c.shift + ' / 予約(3分割)' + c.booking + ' / その他' + c.other); }
  Logger.log('=== ★予約(3分割)がどのカレンダーに載るか＝Phase2の同期対象カレンダーが確定 ===');
}

// 運用確認用・読み取りのみ：customer_line_map と line_reservations の最新行を表示（PIIはマスク）
function testLbInspect() {
  var ss = _lbSs();
  Logger.log('=== customer_line_map（最新5行）===');
  var map = ss.getSheetByName(LINE_BOOKING.MAP_SHEET);
  if (map && map.getLastRow() >= 2) {
    var from = Math.max(2, map.getLastRow() - 4);
    var mv = map.getRange(from, 1, map.getLastRow() - from + 1, MAP_COL.GOAL).getValues();
    mv.forEach(function (r) {
      var ph = String(r[MAP_COL.PHONE - 1] || '');
      var phMask = ph ? ('****' + ph.slice(-4)) : '(なし)';
      Logger.log('名前=' + r[MAP_COL.NAME - 1] + ' / cid=' + r[MAP_COL.CUSTOMER_ID - 1] +
        ' / 認証=' + r[MAP_COL.AUTH_STATE - 1] + ' / 種別=' + r[MAP_COL.CONTRACT_TYPE - 1] +
        ' / TEL=' + phMask + ' / email=' + (r[MAP_COL.EMAIL - 1] ? 'あり' : 'なし'));
    });
  } else Logger.log('（会員登録なし）');

  Logger.log('=== line_reservations（最新5行）===');
  var resv = ss.getSheetByName(LINE_BOOKING.RESV_SHEET);
  if (resv && resv.getLastRow() >= 2) {
    var rf = Math.max(2, resv.getLastRow() - 4);
    var rv = resv.getRange(rf, 1, resv.getLastRow() - rf + 1, 11).getValues();
    rv.forEach(function (r) {
      Logger.log('日時=' + r[0] + ' / 名前=' + r[1] + ' / status=' + r[6] +
        ' / channel=' + r[9] + ' / trainer=' + r[5] + ' / resId=' + r[8]);
    });
  } else Logger.log('（予約なし）');
  Logger.log('=== inspect 完了 ===');
}

// 会員登録の進捗（登録済◯/期待◯・未登録者一覧）。読み取りのみ。オンボード進捗把握用。
//   期待＝契約マスタで現在有効（終了日が空 or 未来）な契約を持つ会員（氏名＋電話末尾でユニーク化）。
//   登録済＝customer_line_map の verified（氏名正規化で照合）。同名は電話末尾で目視区別。
function testLbRegistrationProgress() {
  var csh = _lbContractSheet();
  if (!csh || csh.getLastRow() < 2) { Logger.log('契約シートが読めません'); return; }
  var lastCol = csh.getLastColumn();
  var cols = _lbContractCols(csh.getRange(1, 1, 1, lastCol).getValues()[0]);
  if (cols.name < 0) { Logger.log('契約シートに「お客様名」列がありません'); return; }
  var cVals = csh.getRange(2, 1, csh.getLastRow() - 1, lastCol).getValues();
  var cutMs = new Date().getTime() - 86400000;   // 昨日以前に終了＝失効として除外
  var expected = {};   // key=正規化氏名|電話末尾 → {name, phoneTail, trainer, types:{}}
  for (var i = 0; i < cVals.length; i++) {
    var r = cVals[i];
    var nm = (cols.name >= 0) ? String(r[cols.name] || '') : ''; if (!nm) continue;
    var type = (cols.type >= 0) ? String(r[cols.type] || '') : ''; if (!type) continue;   // 種別空＝契約行でない
    var endCell = (cols.end >= 0) ? r[cols.end] : '';
    if (endCell !== '' && endCell != null) {
      var endD = (endCell instanceof Date) ? endCell : new Date(endCell);
      if (!isNaN(endD.getTime()) && endD.getTime() < cutMs) continue;   // 失効
    }
    var ph = _lbNormPhone((cols.phone >= 0) ? r[cols.phone] : '');
    var pt = ph ? ph.slice(-4) : '(なし)';
    var key = _lbNormName(nm) + '|' + pt;
    if (!expected[key]) expected[key] = { name: nm, phoneTail: pt, trainer: (cols.trainer >= 0 ? String(r[cols.trainer] || '') : ''), types: {} };
    expected[key].types[type] = 1;
  }
  var reg = {};   // 正規化氏名 → true（verified）
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.AUTH_STATE).getValues();   // AUTH_STATE(8列)まで読む（NAMEまでだと認証列がundefinedで全員未登録扱いになるバグ修正）
    for (var m = 0; m < mv.length; m++) {
      if (String(mv[m][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
      reg[_lbNormName(mv[m][MAP_COL.NAME - 1])] = true;
    }
  }
  var keys = Object.keys(expected).sort(), done = [], missing = [];
  for (var e = 0; e < keys.length; e++) { var ex = expected[keys[e]]; (reg[_lbNormName(ex.name)] ? done : missing).push(ex); }
  Logger.log('=== 会員登録 進捗 ===');
  Logger.log('登録済 ' + done.length + ' / 期待 ' + keys.length + '名 （未登録 ' + missing.length + '名）');
  Logger.log('--- 未登録（要フォロー）---');
  if (!missing.length) Logger.log('（なし・全員登録済み）');
  missing.forEach(function (x) { Logger.log('・' + x.name + '（担当:' + (x.trainer || '?') + ' / TEL末尾:' + x.phoneTail + ' / ' + Object.keys(x.types).join(',') + '）'); });
  Logger.log('--- 登録済み ---');
  done.forEach(function (x) { Logger.log('・' + x.name + '（担当:' + (x.trainer || '?') + '）'); });
  Logger.log('=== 進捗 完了 ===');
}

// 読み取りのみ：登録でつまずく会員（＝現在有効な契約が無い＝selfRegister/予約が NOT_FOUND になる）をあぶり出す。
//   testLbRegistrationProgress は失効契約を"期待"から除外するため、契約切れの会員は一覧から消えて見えなくなる。
//   本関数はその盲点を埋め、「来店して登録しようとしても弾かれる会員」を最新契約終了日つきで洗い出す（佐野香奈子タイプ）。
function testLbRegistrationReadiness() {
  try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {}   // 常に最新の契約フォームを読む
  var csh = _lbContractSheet();
  if (!csh || csh.getLastRow() < 2) { Logger.log('契約シートが読めません'); return; }
  var lastCol = csh.getLastColumn();
  var cols = _lbContractCols(csh.getRange(1, 1, 1, lastCol).getValues()[0]);
  if (cols.name < 0) { Logger.log('契約シートに「お客様名」列がありません'); return; }
  var cVals = csh.getRange(2, 1, csh.getLastRow() - 1, lastCol).getValues();
  var now = new Date().getTime();
  function ymd(ms) { if (!ms) return '(終了日なし)'; var d = new Date(ms); return d.getFullYear() + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + ('0' + d.getDate()).slice(-2); }
  var mem = {};   // key=正規化氏名|TEL末尾 → {name,phoneTail,trainer,types:{},hasActive,latestEnd}
  for (var i = 0; i < cVals.length; i++) {
    var r = cVals[i];
    var nm = String(r[cols.name] || ''); if (!nm) continue;
    var type = (cols.type >= 0) ? String(r[cols.type] || '') : ''; if (!type) continue;   // 種別空＝契約行でない
    var ph = _lbNormPhone((cols.phone >= 0) ? r[cols.phone] : '');
    var key = _lbNormName(nm) + '|' + (ph ? ph.slice(-4) : '(なし)');
    if (!mem[key]) mem[key] = { name: nm, phoneTail: ph ? ph.slice(-4) : '(なし)', trainer: (cols.trainer >= 0 ? String(r[cols.trainer] || '') : ''), types: {}, hasActive: false, latestEnd: 0, noEnd: false };
    mem[key].types[type] = 1;
    var start = cols.start >= 0 ? _lbParseResvDate(r[cols.start]) : null;
    var end = cols.end >= 0 ? _lbParseResvDate(r[cols.end]) : null;
    var startOk = !start || start.getTime() <= now;
    var endOk = !end || _lbEndOfJstDayMs(end) >= now;   // 終了日の当日は有効（_lbFindContract とそろえる・2026-11-10）
    if (startOk && endOk) mem[key].hasActive = true;   // 現在有効な契約が1行でもあれば登録可
    if (!end) mem[key].noEnd = true; else if (end.getTime() > mem[key].latestEnd) mem[key].latestEnd = end.getTime();
  }
  var reg = {};
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.AUTH_STATE).getValues();
    for (var m = 0; m < mv.length; m++) { if (String(mv[m][MAP_COL.AUTH_STATE - 1]) === 'verified') reg[_lbNormName(mv[m][MAP_COL.NAME - 1])] = true; }
  }
  var stuck = [], stuckReg = [];
  Object.keys(mem).forEach(function (k) {
    var x = mem[k];
    if (x.hasActive) return;   // 登録可＝問題なし
    (reg[_lbNormName(x.name)] ? stuckReg : stuck).push(x);
  });
  function line(x) { return '・' + x.name + '（担当:' + (x.trainer || '?') + ' / TEL末尾:' + x.phoneTail + ' / ' + Object.keys(x.types).join(',') + ' / 最新契約終了:' + (x.noEnd ? '(終了日なし)' : ymd(x.latestEnd)) + '）'; }
  Logger.log('=== 登録つまずき診断（現在有効な契約が無い会員）===');
  Logger.log('🔴 未登録＋有効契約なし（来店しても登録で弾かれる／9月契約の要否を判断）: ' + stuck.length + '名');
  if (!stuck.length) Logger.log('（なし）');
  stuck.sort(function (a, b) { return b.latestEnd - a.latestEnd; }).forEach(function (x) { Logger.log(line(x)); });   // 直近に切れた順＝現役の可能性が高い順
  Logger.log('🟡 登録済み＋有効契約なし（移行済みだが契約切れ・念のため確認）: ' + stuckReg.length + '名');
  stuckReg.forEach(function (x) { Logger.log(line(x)); });
  Logger.log('=== 診断 完了 ===（🟢有効契約ありの会員は testLbRegistrationProgress を参照）');
}

// 運用確認用・読み取りのみ：最新登録会員の残数内訳（契約開始・前月消化・繰越）を表示
// ★GASエディタから：下の 氏名 を書き換えて実行→その会員の残数内訳・不正フラグをログ出力（読み取りのみ）。
//   「残数が反映されない」原因（契約行なし／migrationGap／割当器ok=false／消化計上ズレ）を切り分ける。
// 「本人端末で残数が出ない」を診断：customer_line_map行(lineUserId/電話/認証/担当・同名複数も検出)＋契約フォームの電話有無。
//   GASエディタでは一時的な関数から debugMemberLink(氏名) と引数で渡して実行（コードに実名を書かない・決定0164）。selfRegisterが電話照合で失敗していないか等の切り分けに使う。
function debugMemberLink(fullName) {
  var 氏名 = String(fullName || '');   // ★実在の氏名をコードに書かない（決定0164）。GAS エディタから呼ぶときは debugMemberLink('姓 名') ではなく、一時的な関数から引数で渡す
  if (!氏名) { Logger.log('debugMemberLink: 名前を引数で渡してください'); return; }
  var target = _lbNormName(氏名);
  Logger.log('=== メンバー紐付け診断: ' + 氏名 + ' ===');
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  var hit = 0;
  if (sh && sh.getLastRow() >= 2) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.GOAL).getValues();
    for (var i = 0; i < v.length; i++) {
      if (_lbNormName(v[i][MAP_COL.NAME - 1]) !== target) continue;
      hit++;
      var lu = String(v[i][MAP_COL.LINE_USER_ID - 1] || '');
      Logger.log('  map行' + (i + 2) + '：lineUserId=' + (lu ? (lu.slice(0, 8) + '…(紐付けあり)') : '❌空(本人端末に未紐付け)') +
        ' / customerId=' + v[i][MAP_COL.CUSTOMER_ID - 1] +
        ' / 電話=' + (v[i][MAP_COL.PHONE - 1] ? ('あり(' + String(v[i][MAP_COL.PHONE - 1]).slice(-4) + ')') : '❌空') +
        ' / 認証=' + v[i][MAP_COL.AUTH_STATE - 1] +
        ' / 担当=' + v[i][MAP_COL.TRAINER_ID - 1]);
    }
  }
  if (!hit) Logger.log('  ⚠️ customer_line_map に「' + 氏名 + '」の行なし');
  var c = _lbFindContract(氏名);
  if (!c) Logger.log('  契約フォーム：❌該当なし（氏名不一致の可能性）');
  else {
    var cp = (c.cols.phone >= 0) ? String(c.row[c.cols.phone] || '') : '';
    Logger.log('  契約フォーム：あり / 電話=' + (cp ? ('あり(' + _lbNormPhone(cp).slice(-4) + ')') : '❌空 ←本人のselfRegisterが NO_CONTRACT_PHONE で失敗する原因'));
  }
  Logger.log('→ 本人端末で残数が出ない典型原因： (a)lineUserId空=本人が登録できていない / (b)契約電話が空で照合不可 / (c)認証≠verified');
}

// 二重登録の統合：本人LINE(lineUserId)と予約を「残数を持つcustomerId」へ寄せ、余分な行を無効化(rejected)。
//   典型：契約電話が空でselfRegisterが既存会員にマッチできず新規customerIdを発番→残数(旧)とLINE(新)が分離。
//   ★GASエディタで下の keep/drop を確認して runMergeMemberLink を実行。冪等（再実行しても壊れない）。
function runMergeMemberLink() {
  var 残すCID = 'C20260826153232';   // ← 残数・移行残高を持つ側（LINEを寄せる先）
  var 消すCID = 'C20260911133249';   // ← 本人がselfRegisterで作った新規側（lineUserIdの出所）
  var r = mergeMemberLink(残すCID, 消すCID);
  Logger.log('=== runMergeMemberLink 結果 ===\n' + JSON.stringify(r));
  return r;
}
function mergeMemberLink(keepCid, dropCid) {
  keepCid = String(keepCid || ''); dropCid = String(dropCid || '');
  if (!keepCid || !dropCid || keepCid === dropCid) return { ok: false, code: 'BAD_ARGS' };
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET); if (!sh) return { ok: false, code: 'NO_MAP' };
  var _wl = _lbTakeWriteLock('merge');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { return (_lbWlFlush(), { ok: false, code: 'BUSY' }); }
  var lock = _wl.lock;
  try {
    var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
    var last = sh.getLastRow(); if (last < 2) return { ok: false, code: 'EMPTY' };
    var v = sh.getRange(2, 1, last - 1, MAP_COL.GOAL).getValues();
    var keepRow = -1, dropRow = -1, dLu = '', dPhone = '';
    for (var i = 0; i < v.length; i++) {
      var cid = String(v[i][MAP_COL.CUSTOMER_ID - 1] || '');
      if (cid === keepCid) keepRow = i + 2;
      if (cid === dropCid) { dropRow = i + 2; dLu = String(v[i][MAP_COL.LINE_USER_ID - 1] || ''); dPhone = String(v[i][MAP_COL.PHONE - 1] || ''); }
    }
    if (keepRow < 0 || dropRow < 0) return { ok: false, code: 'ROW_NOT_FOUND', keepRow: keepRow, dropRow: dropRow };
    //   ★設計72 段C（I-LW14）：体の記録の付け替えを「書き換えの前」に積む。積めなければ何も書き換えずに止める（予約と同じ行き先＝この関数の引数）
    var rq = _edgeBodyReassign({ kind: 'link', from: dropCid, to: keepCid, lineUserId: dLu });
    if (!rq.ok) return { ok: false, code: 'REASSIGN_' + String(rq.code || 'FAILED') };
    // keep行へ本人LINE・電話を寄せる（lineUserIdは値があるときだけ＝冪等／電話は空欄補完）
    if (dLu) sh.getRange(keepRow, MAP_COL.LINE_USER_ID).setValue(dLu);
    if (dPhone) _lbSetIfBlank(sh, keepRow, MAP_COL.PHONE, dPhone);
    sh.getRange(keepRow, MAP_COL.AUTH_STATE).setValue('verified');
    // line_reservations の dropCid 予約を keepCid へ付け替え（col3=customer_id）
    var resvSh = _lbSheet(LINE_BOOKING.RESV_SHEET), moved = 0;
    if (resvSh && resvSh.getLastRow() >= 2) {
      // C列(customer_id)だけでなく **D列(line_user_id)も揃える**。
      //   D列を放置すると「トレーナー画面には出るが本人のマイ予約に出ない」ズレが残る（2026-09-18に実害）。
      var rv = resvSh.getRange(2, 3, resvSh.getLastRow() - 1, 2).getValues();   // C:customer_id / D:line_user_id
      for (var j = 0; j < rv.length; j++) {
        if (String(rv[j][0]) !== dropCid && String(rv[j][0]) !== keepCid) continue;
        if (String(rv[j][0]) === dropCid) { resvSh.getRange(j + 2, 3).setValue(keepCid); moved++; }
        if (dLu && String(rv[j][1]) !== String(dLu)) resvSh.getRange(j + 2, 4).setValue(dLu);   // 本人のLINE IDへ揃える
      }
    }
    // drop行を無効化（lineUserId除去＋rejected＝本人LINEの二重紐付けを断つ）
    sh.getRange(dropRow, MAP_COL.LINE_USER_ID).setValue('');
    sh.getRange(dropRow, MAP_COL.AUTH_STATE).setValue('rejected');
    Logger.log('✅ 統合：' + dropCid + '→' + keepCid + ' / lineUserId寄せ=' + (dLu ? 'あり' : 'なし') + ' / 予約' + moved + '件付替 / drop行rejected');
    //   段C：名簿の写しを今すぐ入れ替える（失敗しても15分ごとの押し出しが追う。付け替えは見回りが条件を待って行う）
    var cp = null; try { cp = _edgePushCustomersNow(); } catch (eP) { cp = { ok: false }; }
    return { ok: true, keepCid: keepCid, dropCid: dropCid, movedReservations: moved, bodyReassign: rq.skip ? 'skip' : 'queued', customersPushed: !!(cp && cp.ok) };
  } finally { if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */ _lbWlFlush(); }   // 設計47：放した後に数を書く
}

// ペア機能の一気通貫を「仮想顧客」で検証（本番SS/カレンダーへ一切書き込まない・純粋ロジック）。
//   種別=通常／コース=ペアの契約を組み、pack種別・2名/1名の消化枚数・カレンダー接頭辞をログに出す。
//   GASエディタで実行するだけ。合格＝「pack種別pair／2名で2枚／1名で1枚／接頭辞ペア_」。
function testPairFlow() {
  var headers = ['お客様名', '種別', 'コース', '残数方式', 'チケット枚数', '契約終了日', 'チケット単価', '1名来店時単価(ペアトレ)'];
  var cols = _lbContractCols(headers);
  var row = ['検証ペア子', '通常', 'ペアトレーニング', 'チケット', 4, '2026/12/31', 8000, 6000];
  var rows = [{ cols: cols, row: row, start: new Date('2026-07-01'), end: new Date('2026-12-31') }];
  var ent = _lbRowsToEntitlements(rows, 1).entitlements;
  Logger.log('=== ペア機能 仮想検証（本番未書込）===');
  if (!ent.packs.length) { Logger.log('❌ packが作られませんでした（コース列/期限/枚数を確認）'); return; }
  var pk = ent.packs[0], pid = pk.packId;
  Logger.log('① 契約(種別=通常/コース=ペア) → pack種別=「' + pk.kind + '」' + (pk.kind === 'pair' ? '✅' : '❌通常のまま') + ' / 枚数=' + pk.qty + ' / ペア単価=' + pk.unitPrice + ' / 1名来店単価=' + pk.normalUnitPrice);
  function used(att) {
    var r = _lbAllocateSessions('test', ent, [{ sessionId: 's1', startAt: new Date('2026-08-05T10:00:00+09:00').getTime(), channel: 'line', attendeeCount: att, packKind: 'pair' }], { asOfMonth: '2026-08' });
    var p = (r.perPack || []).filter(function (x) { return x.packId === pid; })[0];
    return p ? { used: p.used, rem: p.remaining, ok: r.ok } : { used: '-', rem: '-', ok: r.ok };
  }
  var u2 = used(2), u1 = used(1);
  Logger.log('② ペア予約(2名) → 消化' + u2.used + '枚 / 残' + u2.rem + '枚 ' + (u2.used === 2 ? '✅' : '❌'));
  Logger.log('③ 1名来店 → 消化' + u1.used + '枚 / 残' + u1.rem + '枚 ' + (u1.used === 1 ? '✅' : '❌'));
  var pfx = _lbBookTypePrefix('line', 'pair', '通常', 'ticket');
  Logger.log('④ カレンダー接頭辞 = 「' + pfx + '」' + (pfx === 'ペア_' ? '✅（タイトルはペア_始まり）' : '❌'));
  var allOk = (pk.kind === 'pair' && u2.used === 2 && u1.used === 1 && pfx === 'ペア_');
  Logger.log('=== 判定：' + (allOk ? '✅ 一気通貫OK（契約→ペアpack→2名2枚/1名1枚→タイトルペア_）' : '⚠️ 上の❌を確認') + ' ===');
  Logger.log('※これは仮想データの検証です。本番SS・カレンダーには何も書き込んでいません。');
}

// 指定会員の line_reservations 行を実データで一覧＋重複検出（二重取込の有無を目視確認）。
//   GASエディタで customerId を書き換えて実行。runRemainingDebug のヘッダに出る customerId を貼る。
function debugCustomerReservations() {
  var customerId = 'C20260913112249';   // ← 確認したい会員のcustomerId（会員Bの例）
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh || sh.getLastRow() < 2) { Logger.log('line_reservations が空です'); return; }
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 15).getValues();
  Logger.log('=== ' + customerId + ' の line_reservations 行（実データ）===');
  var n = 0, keyCount = {};
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][2]) !== customerId) continue;   // C列(index2)=customer_id
    n++;
    var dt = v[i][0], cname = v[i][1], trId = v[i][4], status = v[i][6], ch = v[i][9], evId = String(v[i][12] || ''), kind = v[i][13];
    var dtStr = '';
    try { dtStr = Utilities.formatDate((dt instanceof Date) ? dt : new Date(dt), SETTINGS.TIMEZONE, 'MM/dd HH:mm'); } catch (e) { dtStr = String(dt); }
    var key = dtStr + '|' + String(trId);
    if (status === 'confirmed' || status === 'consumed') keyCount[key] = (keyCount[key] || 0) + 1;   // 有効行のみ重複判定
    Logger.log('  行' + (i + 2) + '：' + dtStr + ' / 顧客名=「' + cname + '」/ 担当=' + trId + ' / status=' + status + ' / 種別=' + kind + ' / ch=' + ch + ' / evId=' + evId.slice(0, 14));
  }
  Logger.log('→ 計' + n + '行。');
  var dup = 0;
  for (var k in keyCount) if (keyCount[k] > 1) { Logger.log('  ⚠️ 重複疑い: 「' + k + '」が ' + keyCount[k] + '件（同一日時+担当のconfirmed/consumed）'); dup++; }
  if (!dup) Logger.log('  ✅ 有効行に重複なし（同一日時+担当の二重取込は見当たらない）');
}

// 同一calendar_event_id+customerIdのconfirmed/consumed重複を、1件だけ残して他をchangedに是正（残数の多重消化を戻す）。
//   GASエディタで customerId を設定して実行（空文字なら全会員が対象＝影響大なので通常は会員指定）。dryRunで先に確認。
function runDedupeReservations() {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var customerId = 'C20260913112249';   // ← 是正したい会員のcustomerId（会員Bの例／''で全会員）
  var dryRun = true;                     // ← まずtrueで確認→問題なければfalseで実行
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh || sh.getLastRow() < 2) { Logger.log('line_reservations が空です'); return; }
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 14).getValues();
  var seen = {}, targets = [];
  for (var i = 0; i < v.length; i++) {
    if (customerId && String(v[i][2]) !== customerId) continue;
    var st = String(v[i][6]), evId = String(v[i][12] || '');
    if (!evId || (st !== 'confirmed' && st !== 'consumed')) continue;
    var key = evId + '|' + String(v[i][2]);
    if (seen[key]) targets.push({ row: i + 2, resId: String(v[i][8]), dt: String(v[i][0]), name: String(v[i][1]) });   // 2件目以降＝重複
    else seen[key] = true;
  }
  Logger.log('=== 重複是正' + (dryRun ? '（DRYRUN・変更なし）' : '（実行）') + ' 対象=' + (customerId || '全会員') + ' ===');
  Logger.log('残す(1件目)=' + Object.keys(seen).length + '種 / changedにする重複=' + targets.length + '行');
  targets.forEach(function (t) { Logger.log('  行' + t.row + '：' + t.name + ' ' + t.dt + '（resId ' + t.resId + '）' + (dryRun ? ' ←changed予定' : ' →changed')); });
  if (dryRun) { Logger.log('→ 問題なければ dryRun=false に変えて再実行。'); return { dryRun: true, wouldChange: targets.length }; }
  targets.forEach(function (t) { sh.getRange(t.row, 7).setValue('changed'); sh.getRange(t.row, 9).setValue(t.resId + '|重複解消'); });
  Logger.log('✅ ' + targets.length + '行をchangedに是正（1件目のconfirmedは維持）。runRemainingDebugで残数を確認してください。');
  return { dryRun: false, changed: targets.length };
}

// 指定会員の予約(line_reservations)とmapの担当を、1人のトレーナーに統一（表示/残数の担当を揃える）。
//   ※カレンダー(トレーナーcal)側の予定移動やタイトルの担当姓修正は別途Google側で必要な場合がある。dryRun付。
function runSetCustomerTrainer() {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var customerId = 'C20260913112249';   // ← 対象会員のcustomerId（会員B）
  var trainerId = 'B';                   // ← 統一する担当（A=中野／B=鈴木／C=沖）
  var dryRun = true;                     // ← まずtrueで確認→falseで実行
  var tr = _lbTrainerById(trainerId); if (!tr) { Logger.log('❌ 担当ID不正: ' + trainerId); return; }
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET), rows1 = [];
  if (sh && sh.getLastRow() >= 2) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 15).getValues();
    for (var i = 0; i < v.length; i++) {
      if (String(v[i][2]) !== customerId) continue;
      var st = String(v[i][6]); if (st !== 'confirmed' && st !== 'consumed') continue;
      if (String(v[i][4]) === trainerId) continue;   // 既にその担当
      rows1.push({ row: i + 2, from: String(v[i][4]), dt: String(v[i][0]) });
    }
  }
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET), mrow = -1, mfrom = '';
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var j = 0; j < mv.length; j++) { if (String(mv[j][MAP_COL.CUSTOMER_ID - 1]) === customerId) { mrow = j + 2; mfrom = String(mv[j][MAP_COL.TRAINER_ID - 1]); break; } }
  }
  Logger.log('=== 担当統一' + (dryRun ? '（DRYRUN・変更なし）' : '（実行）') + ' ' + customerId + ' → ' + trainerId + '(' + tr.name + ') ===');
  rows1.forEach(function (r) { Logger.log('  予約 行' + r.row + '：' + r.dt + ' 担当' + r.from + '→' + trainerId); });
  Logger.log('  map行' + mrow + '：担当' + mfrom + (mfrom === trainerId ? '（変更なし）' : '→' + trainerId));
  if (dryRun) { Logger.log('→ 問題なければ dryRun=false で再実行。※カレンダーの予定の担当calは必要ならGoogle側で移動/タイトル担当姓を修正。'); return; }
  rows1.forEach(function (r) { sh.getRange(r.row, 5).setValue(trainerId); sh.getRange(r.row, 6).setValue(tr.name); });
  if (mrow > 0 && mfrom !== trainerId) msh.getRange(mrow, MAP_COL.TRAINER_ID).setValue(trainerId);
  Logger.log('✅ 予約' + rows1.length + '行・map' + (mrow > 0 && mfrom !== trainerId ? 1 : 0) + '行の担当を' + trainerId + '(' + tr.name + ')に統一しました。');
}

function runRemainingDebug() {
  var 氏名 = '会員D';   // ← 会員登録名（部分一致で探索。フルネームが確実）
  try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {}
  var map = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!map || map.getLastRow() < 2) { Logger.log('会員なし'); return; }
  var target = _lbNormName(氏名);
  var vals = map.getRange(2, 1, map.getLastRow() - 1, MAP_COL.NOTE).getValues(), hit = null;
  for (var i = 0; i < vals.length; i++) {
    if (_lbNormName(vals[i][MAP_COL.NAME - 1]).indexOf(target) >= 0 && String(vals[i][MAP_COL.AUTH_STATE - 1]) === 'verified') { hit = vals[i]; break; }
  }
  if (!hit) { Logger.log('⛔ 「' + 氏名 + '」に一致するverified会員が customer_line_map に見つかりません（登録名を確認）。'); return; }
  var customerId = String(hit[MAP_COL.CUSTOMER_ID - 1]), name = String(hit[MAP_COL.NAME - 1]);
  var cstat = String(hit[MAP_COL.CONTRACT_STAT - 1] || '');
  Logger.log('=== 残数デバッグ: ' + name + '（customerId=' + customerId + ' / 契約状態=' + (cstat || '(空)') + '）===');
  var rows = _lbContractRowsAll(name, _lbPhoneByCustomerId(customerId), false, customerId);
  if (rows.migrationGap) Logger.log('⚠️ migrationGap=true → 残数はREVIEW_REQUIRED（ID移行未完了行あり）。要データ整備。');
  if (!rows.length) { Logger.log('⛔ 有効契約行なし（fail-closed＝残数が出ない）。契約フォームの氏名/電話/契約期間を確認。'); return; }
  var sp = _lbSplitRemaining(rows, customerId);
  if (!sp._ok) Logger.log('⚠️ FAIL: 割当器ok=false（残数不正でREVIEW_REQUIRED）issues=' + JSON.stringify(sp._issues));
  var month = _lbCountReservations(customerId, 'month');
  Logger.log('当月消化(month)=' + month + ' / 月額枠=' + sp.avail + ' → 月額残=' + sp.monthlyRem + ' / チケット残=' + sp.ticketRem);
  Logger.log('▶ 予約可能残数(合計)=' + ((sp.monthlyRem || 0) + (sp.ticketRem || 0)));
  var sess = _lbResvSessions(customerId);
  Logger.log('line_reservations 計上セッション数=' + (sess === null ? '読取不可(残数不明)' : sess.length));
  rows.forEach(function (rr) { var cc = rr.cols, r = rr.row; Logger.log('  契約行: 種別=' + (cc.type >= 0 ? r[cc.type] : '') + ' / 方式=' + (cc.method >= 0 ? r[cc.method] : '') + ' / 頻度=' + (cc.freq >= 0 ? r[cc.freq] : '') + ' / チケット=' + (cc.ticket >= 0 ? r[cc.ticket] : '') + ' / 期間=' + (rr.start ? Utilities.formatDate(rr.start, SETTINGS.TIMEZONE, 'yyyy/MM/dd') : '') + '〜' + (rr.end ? Utilities.formatDate(rr.end, SETTINGS.TIMEZONE, 'yyyy/MM/dd') : '(終了日なし)')); });
}

function testLbRemainingDebug() {
  try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {}   // 診断は常に最新の契約フォームを読む（5分キャッシュ回避）
  var map = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!map || map.getLastRow() < 2) { Logger.log('会員なし'); return; }
  var last = map.getRange(map.getLastRow(), 1, 1, MAP_COL.GOAL).getValues()[0];
  var customerId = last[MAP_COL.CUSTOMER_ID - 1];
  var name = last[MAP_COL.NAME - 1];
  var rows = _lbContractRowsAll(name, _lbPhoneByCustomerId(customerId), false, customerId);
  if (!rows.length) { Logger.log('契約なし（fail-closed対象）'); return; }
  var sp = _lbSplitRemaining(rows, customerId);
  var month = _lbCountReservations(customerId, 'month');
  if (!sp._ok) Logger.log('⚠️ FAIL: 割当器ok=false（残数不正）issues=' + JSON.stringify(sp._issues));   // M1
  Logger.log('=== 残数デバッグ（併存対応）: ' + name + ' ===');
  Logger.log('LINE登録日時: ' + last[MAP_COL.LINKED_AT - 1]);
  Logger.log('有効契約行数: ' + rows.length + '（月額:' + (sp.hasMonthly ? 'あり' : 'なし') + ' / チケット:' + (sp.hasTicket ? 'あり合計' + sp.ticketTotal + '枚' : 'なし') + '）');
  Logger.log('当月消化(month): ' + month);
  Logger.log('月額枠(頻度+繰越): ' + sp.avail + ' → 月額残: ' + sp.monthlyRem);
  Logger.log('チケット合計: ' + sp.ticketTotal + ' → チケット残: ' + sp.ticketRem);
  Logger.log('▶ 予約可能残数(合計): ' + ((sp.monthlyRem || 0) + sp.ticketRem) + '（月額' + (sp.monthlyRem || 0) + '＋チケット' + sp.ticketRem + '）');
  rows.forEach(function (rr) {
    var cc = rr.cols, r = rr.row;
    Logger.log('  行: 種別=' + (cc.type >= 0 ? r[cc.type] : '') + ' / 方式=' + (cc.method >= 0 ? r[cc.method] : '') +
      ' / 頻度=' + (cc.freq >= 0 ? r[cc.freq] : '') + ' / チケット=' + (cc.ticket >= 0 ? r[cc.ticket] : '') +
      ' / ' + (rr.start ? Utilities.formatDate(rr.start, SETTINGS.TIMEZONE, 'yyyy/MM/dd') : '') + '〜' + (rr.end ? Utilities.formatDate(rr.end, SETTINGS.TIMEZONE, 'yyyy/MM/dd') : ''));
  });
}

// reconciliation診断（読み取り専用・PIIマスク）：line_reservations 正本と B1カレンダーの乖離を検出。
//   ・GHOST：SSにconfirmed/consumedがあるのにカレンダー予定が無い（席が実際は空＝取りこぼし/補償ギャップ）
//   ・ORPHAN：カレンダーに _line 予定があるのにSSに予約が無い（席は埋まるが残数未計上＝部分失敗の孤児）
//   Codexの段階2→3繰越条件。オーナー/CEOがGASエディタで実行し、乖離があれば手当て。
function _lbReconcile(daysAhead) {
  daysAhead = daysAhead || 60;
  var now = new Date(), until = new Date(now.getTime() + daysAhead * 86400000);
  var mask = function (s) { s = String(s || ''); return s ? s.slice(0, 1) + '***' : '(空)'; };
  var tz = SETTINGS.TIMEZONE;
  var fmt = function (t) { return Utilities.formatDate(new Date(t), tz, 'MM/dd HH:mm'); };
  var ssRows = [];
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (sh && sh.getLastRow() >= 2) {
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 11).getValues();
    for (var i = 0; i < vals.length; i++) {
      var r = vals[i]; var st = String(r[6]); if (st !== 'confirmed' && st !== 'consumed') continue;
      if (String(r[9]) === 'transfer') continue;   // 振替は独立枠・在席照合の対象外
      var dt = _lbParseResvDate(r[0]); if (!dt) continue;
      if (dt.getTime() < now.getTime() || dt.getTime() > until.getTime()) continue;
      ssRows.push({ t: dt.getTime(), name: _lbNormName(r[1]), status: st });
    }
  }
  // カレンダーは状態別に分類：[RESERVED]→在席(reserved)／[消化]→消化(consumed)。正当な当日消化を誤検知しない（H-1）。
  var calItems = [];
  var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  var evs = calB1 ? calB1.getEvents(now, until) : [];
  for (var e = 0; e < evs.length; e++) {
    var title = evs[e].getTitle();
    if (title.indexOf('_line') < 0) continue;          // LINE予約のみ
    var cls, inner;
    if (title.indexOf('[消化]') === 0) { cls = 'consumed'; inner = title.replace('[消化]', '').trim(); }
    else if (title.indexOf('[RESERVED]') === 0) { cls = 'reserved'; inner = title.replace('[RESERVED]', '').trim(); }
    else continue;
    var parts = inner.split('_');
    calItems.push({ t: evs[e].getStartTime().getTime(), name: parts.length >= 3 ? _lbNormName(parts[2]) : '', cls: cls });
  }
  // status別に期待カレンダー種別を対応（confirmed↔reserved／consumed↔consumed）。60秒窓は境界含む。
  function findMatch(t, name, cls) { for (var k = 0; k < calItems.length; k++) if (!calItems[k]._used && calItems[k].cls === cls && calItems[k].name === name && Math.abs(calItems[k].t - t) <= 60000) return k; return -1; }
  var ghost = [], orphan = [];
  for (var s = 0; s < ssRows.length; s++) {
    var expect = (ssRows[s].status === 'confirmed') ? 'reserved' : 'consumed';
    var idx = findMatch(ssRows[s].t, ssRows[s].name, expect);
    if (idx < 0) ghost.push(ssRows[s]); else calItems[idx]._used = true;
  }
  for (var c = 0; c < calItems.length; c++) if (!calItems[c]._used) orphan.push(calItems[c]);
  Logger.log('=== reconciliation（今後' + daysAhead + '日・読み取り専用・オーナー診断）===');
  Logger.log('SS confirmed/consumed: ' + ssRows.length + ' / B1 _lineイベント(在席+消化): ' + calItems.length);
  Logger.log('⚠️ GHOST（SS予約ありカレンダー種別不一致/無し）: ' + ghost.length);
  ghost.slice(0, 10).forEach(function (g) { Logger.log('  ' + fmt(g.t) + ' ' + mask(g.name) + ' [' + g.status + ']'); });
  Logger.log('⚠️ ORPHAN（カレンダーありSS予約無し）: ' + orphan.length);
  orphan.slice(0, 10).forEach(function (o) { Logger.log('  ' + fmt(o.t) + ' ' + mask(o.name) + ' [' + o.cls + ']'); });
  return { ghost: ghost.length, orphan: orphan.length, ssCount: ssRows.length, calCount: calItems.length };
}

// 運用確認用・読み取りのみ：trainer_masterとCALENDAR_IDS.TRAINERSの照合＝トレーナー通知が飛ばない原因の切り分け
function testLbTrainers() {
  var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET);
  if (!sh || sh.getLastRow() < 2) { Logger.log('trainer_master なし/空'); return; }
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, TR_COL.ACTIVE).getValues();
  Logger.log('=== trainer_master（登録内容）===');
  vals.forEach(function (r) {
    var luid = String(r[TR_COL.LINE_USER_ID - 1] || '');
    Logger.log('trainer_id=' + r[TR_COL.TRAINER_ID - 1] + ' / name=' + r[TR_COL.NAME - 1] +
      ' / line_user_id=' + (luid ? (luid.slice(0, 8) + '…登録あり') : '❌未登録') + ' / active=' + r[TR_COL.ACTIVE - 1]);
  });
  Logger.log('=== 予約時の通知先（CALENDAR_IDS.TRAINERS × getTrainerLineId）===');
  CALENDAR_IDS.TRAINERS.forEach(function (t) {
    Logger.log('id=' + t.id + ' / name=' + t.name + ' / 通知先=' + (getTrainerLineId(t.id) ? '✅取得OK' : '❌空（通知が飛ばない）'));
  });
}

// テスト専用・読み取りのみ（書き込まない）：現在の実行環境とシート状態を診断
function testLbDiagnose() {
  var props = PropertiesService.getScriptProperties();
  var stagingId = props.getProperty('STAGING_SPREADSHEET_ID');
  var targetId = stagingId || SETTINGS.SPREADSHEET_ID;
  var env = stagingId ? '✅ STAGING（テストSS）' : '⚠️ 本番SS（STAGING_SPREADSHEET_ID未登録）';
  var ss = SpreadsheetApp.openById(targetId);
  var names = ss.getSheets().map(function (s) { return s.getName(); });
  Logger.log('環境: ' + env);
  Logger.log('対象SS ID: ' + targetId);
  Logger.log('customer_line_map: ' + (ss.getSheetByName(LINE_BOOKING.MAP_SHEET) ? 'あり' : '❌ なし'));
  Logger.log('trainer_master: ' + (ss.getSheetByName('trainer_master') ? 'あり' : '❌ なし'));
  Logger.log('line_reservations: ' + (ss.getSheetByName('line_reservations') ? 'あり' : '❌ なし'));
  Logger.log('全シート: ' + names.join(', '));
  Logger.log('--- Script Properties（値は出さず有無のみ）---');
  ['LINE_CHANNEL_ID','LINE_LIFF_ID','LINE_MESSAGING_TOKEN','LINE_ADMIN_TOKEN',
   'LINE_WEBHOOK_TOKEN','LINE_CODE_SALT','LINE_CHANNEL_ACCESS_TOKEN','STAGING_SPREADSHEET_ID'
  ].forEach(function (k) {
    Logger.log(k + ': ' + (props.getProperty(k) ? '✅あり' : '❌なし'));
  });
}

// ============================================================
// セルフテスト — バックエンドの主要ロジックをLIFF抜きで一括検証（読み取りのみ・副作用なし）
//   GASエディタで実行 → ログの ✅/❌ で健全性を確認。実機LIFFは最終の見た目確認だけに絞れる。
// ============================================================
// 日次reconcile（移行B3・読取専用）：カレンダー↔line_reservations↔未紐付けの乖離を照合。
//   (a)DBにevent_idありなのにB1に該当イベント無し（カレンダー削除の疑い）
//   (b)B1に_lineイベントありなのにDBに未収録（DB漏れ）(c)DB内のevent_id重複 (d)未紐付け残 (e)当日以降の負残数
//   安定化監視・GO判定の根拠。差分ゼロが健全。
function reconcileDaily() {
  var out = { calMissing: [], dbMissing: [], dupEvent: [], unlinked: 0, negativeRemaining: [] };
  var rsh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  var now = new Date().getTime();
  var byEvent = {}, futureRows = [];
  if (rsh && rsh.getLastRow() >= 2) {
    var rv = rsh.getRange(2, 1, rsh.getLastRow() - 1, Math.max(14, rsh.getLastColumn())).getValues();
    for (var i = 0; i < rv.length; i++) {
      if (String(rv[i][6]) !== 'confirmed') continue;            // 今後のconfirmedのみ
      var dt = _lbParseResvDate(rv[i][0]); if (!dt || dt.getTime() < now) continue;
      var ev = String(rv[i][12] || '');                          // col13=calendar_event_id
      futureRows.push({ ev: ev, name: String(rv[i][1] || ''), when: _lbFmtResvLabel(rv[i][0]), cid: String(rv[i][2] || '') });
      if (ev) { if (byEvent[ev]) out.dupEvent.push(ev); else byEvent[ev] = true; }
    }
  }
  // B1カレンダーの今後の _line イベント
  var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  var evs = calB1.getEvents(new Date(now), new Date(now + 60 * 86400000));
  var calIds = {};
  for (var e = 0; e < evs.length; e++) {
    var t = evs[e].getTitle(); if (t.indexOf('_line') < 0) continue; if (t.indexOf('[消化]') === 0 || t.indexOf('✅') === 0) continue;
    var id = evs[e].getId(); calIds[id] = true;
    if (!byEvent[id]) out.dbMissing.push(_lbFmtResvLabel(Utilities.formatDate(evs[e].getStartTime(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm')) + ' ' + t);
  }
  // DBにevent_idありなのにカレンダーに無い
  for (var f = 0; f < futureRows.length; f++) { if (futureRows[f].ev && !calIds[futureRows[f].ev]) out.calMissing.push(futureRows[f].name + ' ' + futureRows[f].when); }
  // 未紐付け
  var ush = _lbSheet('line_unlinked'); if (ush && ush.getLastRow() >= 2) out.unlinked = ush.getLastRow() - 1;
  // 負残数（verified会員）
  var mems = _lbActiveMembers();
  for (var m = 0; m < mems.length; m++) {
    var rows = _lbContractRowsAll(mems[m].name, _lbPhoneByCustomerId(mems[m].customerId), false, mems[m].customerId);
    if (!rows.length || rows.migrationGap) continue;
    var sp = _lbSplitRemaining(rows, mems[m].customerId);
    if (sp._ok && ((sp.monthlyRem != null && sp.monthlyRem < 0) || (sp.ticketRem != null && sp.ticketRem < 0))) out.negativeRemaining.push(mems[m].name + '(月' + sp.monthlyRem + '/券' + sp.ticketRem + ')');
  }
  var total = out.calMissing.length + out.dbMissing.length + out.dupEvent.length + out.unlinked + out.negativeRemaining.length;
  Logger.log('=== reconcileDaily === ' + (total === 0 ? '✅ 差分ゼロ' : '⚠️ 要確認 ' + total + '件'));
  if (out.calMissing.length) Logger.log('⚠️ カレンダーに無い(DB confirmed): ' + out.calMissing.join(' / '));
  if (out.dbMissing.length) Logger.log('⚠️ DB未収録のB1 _lineイベント: ' + out.dbMissing.join(' / '));
  if (out.dupEvent.length) Logger.log('⚠️ event_id重複: ' + out.dupEvent.join(','));
  if (out.unlinked) Logger.log('⚠️ 未紐付け(line_unlinked): ' + out.unlinked + '件');
  if (out.negativeRemaining.length) Logger.log('⚠️ 負の残数: ' + out.negativeRemaining.join(' / '));
  return { ok: total === 0, total: total, detail: out };
}

// 会員募集前セットアップ診断（引数なし）。値は出さず存在/読取可否のみ報告（機密は伏せる）。
//   会員登録E2Eの前提（LIFF/トークン/契約シート/環境モード）が揃っているかを一発で確認する。
function testLbSetupCheck() {
  function has(k) { return !!_lbProp(k); }
  Logger.log('=== LINE予約 セットアップ診断 ===');
  // 1) 環境モード（本番会員登録の前に staging系プロパティは必ずクリア）
  var staging = has('STAGING_SPREADSHEET_ID');
  Logger.log((staging ? '⚠️' : '✅') + ' 環境モード: ' + (staging ? 'STAGING（会員登録/予約が staging SS に入る＝本番募集前に STAGING_SPREADSHEET_ID を削除）' : '本番'));
  if (has('STAGING_CONTRACT_SS_ID')) Logger.log('⚠️ STAGING_CONTRACT_SS_ID 設定中＝契約照合が staging側。本番募集前に削除');
  // 2) 必須プロパティ（値は出さず存在のみ）
  Logger.log((has('LINE_LIFF_ID') ? '✅' : '❌') + ' LINE_LIFF_ID ' + (has('LINE_LIFF_ID') ? '設定済' : '未設定＝ミニアプリ起動不可'));
  Logger.log((has('LINE_CHANNEL_ACCESS_TOKEN') ? '✅' : '❌') + ' LINE_CHANNEL_ACCESS_TOKEN ' + (has('LINE_CHANNEL_ACCESS_TOKEN') ? '設定済' : '未設定＝ID token検証/通知不可'));
  Logger.log((has('LINE_CODE_SALT') ? '✅' : '⚠️') + ' LINE_CODE_SALT ' + (has('LINE_CODE_SALT') ? '設定済' : '未設定＝認証番号hash用'));
  Logger.log((has('LINE_WEBHOOK_TOKEN') ? '✅' : '⚠️') + ' LINE_WEBHOOK_TOKEN ' + (has('LINE_WEBHOOK_TOKEN') ? '設定済' : '未設定＝Webhook検証用(任意)'));
  // 3) Web App URL（LIFFエンドポイントがこのURLと一致している必要あり）
  try { Logger.log('📍 Web App URL（LIFFのエンドポイントURLがこれと一致か確認）: ' + ScriptApp.getService().getUrl()); } catch (e) { Logger.log('⚠️ Web App URL取得不可（デプロイ未/権限）: ' + e.message); }
  // 4) 契約シート（登録の名前+電話照合の元）
  var csh = _lbContractSheet();
  if (csh) { var cn = csh.getParent().getName(), rows = Math.max(0, csh.getLastRow() - 1); Logger.log((rows > 0 ? '✅' : '⚠️') + ' 契約シート読取可: 「' + cn + '」' + rows + '行' + (rows === 0 ? '（テスト契約1件を入れると登録照合できる）' : '')); }
  else Logger.log('❌ 契約シート読取不可（CONTRACT_SS_ID/権限）');
  // 5) 会員・トレーナー基盤
  Logger.log((_lbSheet(LINE_BOOKING.MAP_SHEET) ? '✅' : '❌') + ' customer_line_map シート');
  var tr = getTrainers(); Logger.log(((tr && tr.success && tr.trainers && tr.trainers.length) ? '✅' : '❌') + ' トレーナー登録: ' + ((tr && tr.trainers) ? tr.trainers.length : 0) + '名');
  Logger.log('=== 診断終了（❌/⚠️ を解消してから会員E2E）===');
  return { staging: staging, liff: has('LINE_LIFF_ID'), token: has('LINE_CHANNEL_ACCESS_TOKEN') };
}

function testLbSelfCheck() {
  var pass = 0, fail = 0;
  function check(name, cond) { Logger.log((cond ? '✅' : '❌') + ' ' + name); if (cond) pass++; else fail++; }

  // 1) 環境・シート
  check('staging環境である', !!_lbProp('STAGING_SPREADSHEET_ID'));
  check('customer_line_map あり', !!_lbSheet(LINE_BOOKING.MAP_SHEET));
  check('line_reservations あり', !!_lbSheet(LINE_BOOKING.RESV_SHEET));

  // 2) 前日17時判定（無料/消化の境界ロジック）
  var day2 = new Date(new Date().getTime() + 2 * 24 * 3600 * 1000); day2.setHours(10, 0, 0, 0);
  check('2日後10時の予約は無料キャンセル可', _lbIsFreeCancelWindow(day2) === true);
  var soon = new Date(new Date().getTime() + 3600 * 1000);
  check('1時間後の予約は消化(無料でない)', _lbIsFreeCancelWindow(soon) === false);

  // 3) 日付パース・整形
  check('文字列"2026/07/27 08:00"をDateに', _lbParseResvDate('2026/07/27 08:00') instanceof Date);
  check('Date型はそのまま通る', _lbParseResvDate(new Date()) instanceof Date);
  check('不正文字列はnull', _lbParseResvDate('xxx') === null);
  check('整形が「M月d日(曜) HH:mm」形式', /月.+日\(.\)\s\d{1,2}:\d{2}/.test(_lbFmtResvLabel('2026/07/27 08:00')));

  // 4) 主要ハンドラ関数の存在（handleLineGetのcaseが呼ぶ実体）
  ['getMemberStatus','verifyMembership','getTrainers','getTrainerSlots',
   'makeReservationLine','getMyReservations','cancelReservationLine','changeReservationLine'].forEach(function (fn) {
    check('関数 ' + fn + ' が存在', eval('typeof ' + fn) === 'function');   // 固定名の存在確認（安全）
  });

  // 5) トレーナー一覧が取れる
  var tr = getTrainers();
  check('getTrainers()がトレーナーを返す', tr && tr.success && tr.trainers && tr.trainers.length > 0);

  // 6) 残数チェックが応答する（契約未登録は degraded＝okで素通り＝移行期の設計どおり）
  var rem = getBookableRemaining('___nobody___', 'ticket', '___nobody___');
  check('getBookableRemaining が {ok} を返す', rem && typeof rem.ok === 'boolean');
  check('未登録顧客は degraded(ok=true)', rem.ok === true && rem.degraded === true);
  check('_lbCountReservations が数値を返す', typeof _lbCountReservations('___nobody___', 'future') === 'number');

  Logger.log('=== セルフテスト結果: ' + pass + '件合格 / ' + fail + '件失敗 ===');
  return { pass: pass, fail: fail };
}

// ============================================================
// 前日リマインダーのトリガー設定 — sendLineReminders を毎日12時に実行（重複登録を防止）
//   オーナーがGASエディタで1回実行するだけ。
// ============================================================
function setupLineTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var h = t.getHandlerFunction();
    if (h === 'sendLineReminders' || h === 'syncContractStatus' || h === 'dailySync' || h === 'checkLineQuota' || h === 'weeklyPaceReport' || h === 'refreshPaceBoard' || h === 'dailyHealthCheck') ScriptApp.deleteTrigger(t);   // 重複登録防止
  });
  ScriptApp.newTrigger('sendLineReminders').timeBased().everyDays(1).atHour(12).inTimezone(SETTINGS.TIMEZONE).create();
  ScriptApp.newTrigger('syncContractStatus').timeBased().everyDays(1).atHour(3).inTimezone(SETTINGS.TIMEZONE).create();   // 退会/失効の自動降格を毎日3時
  ScriptApp.newTrigger('dailySync').timeBased().everyHours(6).create();   // 移行(autoRollingMigrate)廃止後の恒久カレンダー同期（6時間毎）
  ScriptApp.newTrigger('checkLineQuota').timeBased().everyDays(1).atHour(8).inTimezone(SETTINGS.TIMEZONE).create();   // LINE通数の残量監視（8割/9.5割でメール警告）
  ScriptApp.newTrigger('refreshPaceBoard').timeBased().everyDays(1).atHour(6).inTimezone(SETTINGS.TIMEZONE).create();   // 消化ペースの集計（画面はこの結果を読むだけ＝一瞬）
  ScriptApp.newTrigger('dailyHealthCheck').timeBased().everyDays(1).atHour(7).inTimezone(SETTINGS.TIMEZONE).create();   // 会員/予約/カレンダー/通知の点検（悪化時だけメール）
  ScriptApp.newTrigger('weeklyPaceReport').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).inTimezone(SETTINGS.TIMEZONE).create();   // 消化ペースの週次フォロー候補
  Logger.log('✅ 前日リマインダー(12時)＋契約状態同期(3時)＋カレンダー同期(dailySync 6時間毎)＋LINE通数監視(8時)＋消化ペース集計(毎日6時)＋システム点検(毎日7時)＋週次フォロー(月曜8時)を設定しました。');
}

// ============================================================
// 移行(autoRollingMigrate)廃止後の恒久カレンダー同期。
//   syncExistingReservations を単独で回し、カレンダーの予約/セッションを会員の残数・マイ予約へ反映する。
//   移行完了後は残高再承認(runCutoverApprove)は不要なので呼ばない。トリガーは setupLineTriggers（6時間毎）。
//   失敗は sync_status シートに1行記録して黙って止まらない（migrate_status と同方針）。冪等（重複取込は同期側でdedup）。
// ============================================================
var LB_SYNC_STATUS_SHEET = 'sync_status';
function dailySync() {
  var r;
  try { r = syncExistingReservations(); } catch (e) { r = { success: false, code: 'EXCEPTION', message: e.message }; }
  try {
    var ss = _lbSs(); var sh = ss.getSheetByName(LB_SYNC_STATUS_SHEET) || ss.insertSheet(LB_SYNC_STATUS_SHEET);
    if (sh.getLastRow() === 0) { sh.getRange(1, 1, 1, 3).setValues([['実行時刻', '結果', '詳細']]).setFontWeight('bold'); sh.setFrozenRows(1); }
    var when = Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm');
    var okTxt = (r && r.success) ? ('✅同期' + (r.synced != null ? r.synced + '件' : '') + (r.unlinked ? '／未紐付け' + r.unlinked : '')) : ('⚠️' + (r && r.code ? r.code : 'error'));
    sh.insertRowsAfter(1, 1); sh.getRange(2, 1, 1, 3).setValues([["'" + when, okTxt, String(JSON.stringify(r)).slice(0, 500)]]);
  } catch (e2) { Logger.log('sync_status記録失敗: ' + e2.message); }
  Logger.log('dailySync: ' + JSON.stringify(r));
  try { if (typeof _lbLightStatFlush === 'function') _lbLightStatFlush(); } catch (eLs) {}   // 設計92：W2 で空欄にした数（sync:len_other）を書く
  return r;
}

function setupLineBookingSheets() {
  var ss = _lbSs();

  // 冪等化：既存シートでもヘッダーを常時設定し各段階でflush（タイムアウト中断からの再実行で修復可能）
  var map = ss.getSheetByName(LINE_BOOKING.MAP_SHEET) || ss.insertSheet(LINE_BOOKING.MAP_SHEET);
  map.getRange(1, 1, 1, MAP_COL.LANG).setValues([[
    'line_user_id','customer_id','顧客名','電話番号','reserved_trainer_id',
    '契約種別','contract_status','認証状態','紐付け日時','認証番号hash',
    '認証番号有効期限','認証試行回数','備考','email','birthday','goal','lang'
  ]]);
  SpreadsheetApp.flush();
  Logger.log('customer_line_map OK');

  var tr = ss.getSheetByName(LINE_BOOKING.TRAINER_SHEET) || ss.insertSheet(LINE_BOOKING.TRAINER_SHEET);
  tr.getRange(1, 1, 1, TR_COL.NAME_EN).setValues([[
    'line_user_id','trainer_id','name','role','active','name_en'
  ]]);
  if (tr.getLastRow() < 2) {   // トレーナー行が無ければ設定（既存のline_user_id登録があれば保持）
    var rows = CALENDAR_IDS.TRAINERS.map(function(t){ return ['', t.id, t.name, 'trainer', true, '']; });   // name_en は空欄（オーナーが後から記入）
    tr.getRange(2, 1, rows.length, TR_COL.NAME_EN).setValues(rows);
  }
  SpreadsheetApp.flush();
  Logger.log('trainer_master OK（line_user_id は登録待ち）');

  var resv = ss.getSheetByName(LINE_BOOKING.RESV_SHEET) || ss.insertSheet(LINE_BOOKING.RESV_SHEET);
  resv.getRange(1, 1, 1, 11).setValues([[
    '予約日時', '顧客名', 'customer_id', 'line_user_id', 'trainer_id',
    'トレーナー名', 'status', 'payment_flag', '備考', 'channel', '記録日時'
  ]]);
  SpreadsheetApp.flush();
  Logger.log('line_reservations OK');

  var salt = _lbProp('LINE_CODE_SALT');
  if (!salt) {
    var gen = Utilities.getUuid() + ':' + _lbRandomCode(8);
    PropertiesService.getScriptProperties().setProperty('LINE_CODE_SALT', gen);
    Logger.log('LINE_CODE_SALT 生成・保存');
  }
  Logger.log('=== setupLineBookingSheets 完了 ===');
}

// ============================================================
// staging用SS作成（憲法第13節・書き込みを伴うためテストSSで検証）
//   本番と同構造（ヘッダーのみ）の customer_line_map / trainer_master を新SSに作り、
//   STAGING_SPREADSHEET_ID を Script Properties に登録する。
// ============================================================
function setupStagingSpreadsheet() {
  var props = PropertiesService.getScriptProperties();
  var existing = props.getProperty('STAGING_SPREADSHEET_ID');
  if (existing) { Logger.log('staging SS 既存: ' + existing); return existing; }

  var ss = SpreadsheetApp.create('TOKOWAKA_LINE予約_staging（テスト用・本番データなし）');
  var map = ss.getSheets()[0].setName(LINE_BOOKING.MAP_SHEET);
  ss.getSheetByName(LINE_BOOKING.MAP_SHEET).getRange(1, 1, 1, MAP_COL.NOTE).setValues([[
    'line_user_id','customer_id','顧客名','電話番号','reserved_trainer_id',
    '契約種別','contract_status','認証状態','紐付け日時','認証番号hash',
    '認証番号有効期限','認証試行回数','備考'
  ]]);
  var tr = ss.insertSheet(LINE_BOOKING.TRAINER_SHEET);
  tr.getRange(1, 1, 1, TR_COL.NAME_EN).setValues([['line_user_id','trainer_id','name','role','active','name_en']]);

  var id = ss.getId();
  props.setProperty('STAGING_SPREADSHEET_ID', id);
  Logger.log('✅ staging SS 作成: ' + id);
  Logger.log('URL: ' + ss.getUrl());
  Logger.log('⚠️ 本番デプロイ環境では STAGING_SPREADSHEET_ID を設定しないこと。');
  return id;
}

// ============================================================
// ============  Phase 2: 予約コア（空き枠・予約確定）  ============
// ============================================================

// トレーナー3名リスト（LIFFのトレーナー先選択UI用）
// 未登録客の枠作成の担当選択用：全トレーナー(hidden中野含む)を返す。越権は_lbAdminSlotGuardが最終遮断（一般トレーナーは自分の担当枠のみ）。
function getAllTrainers(lineUserId) {
  var tr = requireTrainer(lineUserId); if (!tr) return { success: false, code: 'FORBIDDEN' };
  return { success: true, isOwner: _lbIsOwnerRole(tr), myTrainerId: String(tr.trainerId || ''), reassign: _lbReassignMode(), reassignHold: _lbReassignHoldMode(),   // 設計82：画面がボタンを出すか（reassignHold＝改訂2 の未登録客の枠）
    trainers: CALENDAR_IDS.TRAINERS.map(function (t) { return { id: t.id, name: t.name }; }) };
}

function getTrainers(lineUserId) {
  var lang = _lbMemberLang(lineUserId);   // 会員/トレーナーの言語で表示名を差し替え
  var enMap = _lbTrainerEnMap();
  // 会員の担当trainerId。hidden(中野=オーナー等)は原則非表示だが、【担当が本人の顧客＝固定客】にだけは選択肢に出す。
  var myTrainerId = '';
  var rec = getCustomerByLine(lineUserId);
  if (rec) myTrainerId = String(rec.data[MAP_COL.TRAINER_ID - 1] || '');
  return {
    success: true,
    trainers: CALENDAR_IDS.TRAINERS.filter(function (t) { return !t.hidden || String(t.id) === myTrainerId; }).map(function (t) { return { id: t.id, name: _lbTrainerNameLang(t.id, t.name, lang, enMap) }; })
  };
}
// オーナー/管理者ロールか（全顧客の閲覧・操作を許可）
function _lbIsOwnerRole(tr) { return !!(tr && (tr.role === 'owner' || tr.role === 'admin')); }
// 全verified会員（オーナーの全顧客ビュー用）
function _lbAllVerifiedCustomers() {
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET), out = [], seen = {};
  if (!msh || msh.getLastRow() < 2) return out;
  var all = msh.getRange(1, 1, msh.getLastRow(), Math.max(MAP_COL.NOTE, msh.getLastColumn())).getValues();
  var kc = _lbCustKanaCol(all[0]), mv = all.slice(1);   // kana＝設計71（_lbTrainerCustomers と同じ）
  for (var i = 0; i < mv.length; i++) {
    if (String(mv[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var cid = String(mv[i][MAP_COL.CUSTOMER_ID - 1] || ''); if (!cid || seen[cid]) continue;
    seen[cid] = true;
    out.push({ customerId: cid, name: String(mv[i][MAP_COL.NAME - 1] || ''), kana: kc >= 0 ? _edgeTrainerKana(mv[i][kc]) : '' });
  }
  return out;
}

// 選択トレーナーの空き枠（顧客・トレーナーの入口）。
//   ★lineUserId は入口で検証済みのものだけを渡す（body の値は使わない・設計18 §3-5）。
//   ★連続ルール（LB_CONSEC_RULE=on）のとき、顧客には consecOk === true の枠だけを返す。
//     トレーナー（代行で取る）には全部返す。トレーナー表が読めなければ顧客として扱う（顧客側に倒す）。
function getTrainerSlots(body, lineUserId) {
  var r = _lbTrainerSlotsAll(String((body && body.trainerId) || ''), body && body.excludeStartISO);
  //   ★設計92：ライトが効く会員（本人・代行の forCustomerId）は日ごとに60分／30分の組を選ぶ。効かなければ今と同じ
  var _lc = (typeof _lbLightSlotCust === 'function') ? _lbLightSlotCust(body, lineUserId) : {};
  if (_lc.forbidden) return { success: false, code: 'FORBIDDEN', message: 'この会員の枠は見られません。' };
  var _lenOf = null;
  if (r.success && _lc.cust) {
    _lenOf = _lbLightLenOfFn(_lc.cust);
    var _rgDays = _lbLightRangeDays(Date.now());
    var _pk = _lbLightPickSlots(r.slots || [], r.slots30, _lenOf, _rgDays);
    if (_pk.missing) {   // 30分の日があるのに30分の組が無い（作る前・切れた）＝その場で作り直す
      var _b3 = buildAndCacheSlots(), _tid3 = String(body.trainerId);
      _pk = _lbLightPickSlots(_lbDropClosedSlots(_b3.filter(function (s) { return String(s.trainerId) === _tid3; })),
                              _b3.slots30 ? _lbDropClosedSlots(_b3.slots30.filter(function (s) { return String(s.trainerId) === _tid3; })) : null, _lenOf, _rgDays);
      if (_pk.missing) return { success: false, code: 'SLOTS_UNAVAILABLE', message: '空き枠を確認できませんでした。時間をおいて開き直してください。' };
    }
    r = { success: true, slots: _pk.slots, fresh: r.fresh };
  }
  if (!r.success || _lbConsecMode() !== 'on' || _lbIsTrainerCaller(lineUserId)) return r;
  var slots = r.slots || [];
  if (!_lbConsecAllMarked(slots) && !r.fresh) {
    //   ★on に切り替えた直後は、印の無い古いキャッシュが残っている（寿命は最大11分）。
    //     そのまま絞ると枠が全部消え、絞らないと禁止の枠が出る。どちらも避けて、その場で作り直す
    Logger.log('[consec] 印の無いキャッシュ → 作り直す');
    var built = buildAndCacheSlots();
    slots = _lbDropClosedSlots(built.filter(function (s) { return String(s.trainerId) === String(body.trainerId); }));
    if (_lenOf) {   // 設計92：作り直した枠も同じ選び方で
      var _pk2 = _lbLightPickSlots(slots, built.slots30 ? _lbDropClosedSlots(built.slots30.filter(function (s) { return String(s.trainerId) === String(body.trainerId); })) : null, _lenOf, _lbLightRangeDays(Date.now()));
      if (_pk2.missing) return { success: false, code: 'SLOTS_UNAVAILABLE', message: '空き枠を確認できませんでした。時間をおいて開き直してください。' };
      slots = _pk2.slots;
    }
  }
  //   ★作り直しても印が無い＝判定できない。全部見せず、0件とも言わず、失敗で答える（MODEL §0）
  if (!_lbConsecAllMarked(slots)) return { success: false, code: 'SLOTS_UNAVAILABLE', message: '空き枠を確認できませんでした。時間をおいて開き直してください。' };
  return { success: true, slots: slots.filter(function (s) { return s.consecOk === true; }) };
}

// 内部用：絞らない全部の枠（写しへ送る処理・トレーナーの入口）。
//   ★写しへ送る処理（_edgeSlotRows）は必ずこれを使う。顧客用に絞った枠を写しに入れると、
//     トレーナーの画面からも枠が消える（設計18 §3-4）。
function _lbTrainerSlotsAll(trainerId, excludeStartISO) {
  trainerId = String(trainerId || '');
  if (!trainerId) return { success: false, code: 'BAD_REQUEST', message: 'trainerId必須' };
  // 変更/振替時は自分の旧予定を除外してリアルタイム計算（キャッシュは元予定を含み22:00等が候補に出ない＝問題2）
  var exISO = excludeStartISO;
  if (exISO && !isNaN(new Date(exISO).getTime())) {
    var exMs = new Date(exISO).getTime();
    var built0 = buildAvailableSlots(exMs);
    var rt = built0.filter(function (s) { return String(s.trainerId) === trainerId; });
    var out0 = { success: true, slots: rt, fresh: true };
    if (built0.slots30) out0.slots30 = built0.slots30.filter(function (s) { return String(s.trainerId) === trainerId; });   // 設計92
    return out0;
  }
  var slots = getCachedSlots(trainerId); // 既存グローバル（コード.js）: trainerIdでフィルタ済み
  var out1 = { success: true, slots: slots };
  var s30 = (typeof _lbCachedSlots30 === 'function') ? _lbCachedSlots30(trainerId) : null;   // 設計92：30分の組（無ければ undefined＝作っていない・切れた）
  if (s30) out1.slots30 = s30;
  return out1;
}
// 設計92：トレーナー別の30分の組のキャッシュ（buildAndCacheSlots が置く）。無い・壊れていれば null
function _lbCachedSlots30(trainerId) {
  try {
    var tc = CacheService.getScriptCache().get(SETTINGS.CACHE_KEY + '_t30_' + String(trainerId || ''));
    if (!tc) return null;
    var a = JSON.parse(tc);
    return Array.isArray(a) ? _lbDropClosedSlots(a) : null;
  } catch (e) { return null; }
}

// 連続ルールのモード（Script Properties LB_CONSEC_RULE）。未設定・知らない値は off
function _lbConsecMode() {
  var v = String(_lbProp('LB_CONSEC_RULE') || '').toLowerCase();
  return (v === 'on' || v === 'dry') ? v : 'off';
}
// 全部の枠に真偽値の consecOk があるか（0件は「ある」とみなす）
function _lbConsecAllMarked(slots) {
  for (var i = 0; i < (slots || []).length; i++) if (typeof slots[i].consecOk !== 'boolean') return false;
  return true;
}
// 確定時の連続ルールの判定（設計18 §3-6）。その日（0〜24時）のトレーナーcal と B1 を読む（+2回）。
//   返り値 { ok, unknown, lengthMin, side }。★読めない・判定できないは unknown（呼ぶ側が弾く＝MODEL §0）
function _lbConsecCheckAt(trainer, start, end, exStart) {
  try {
    var d0 = new Date(start.getTime()); d0.setHours(0, 0, 0, 0);
    var d1 = new Date(d0.getTime() + 24 * 3600000);
    var tcal = CalendarApp.getCalendarById(trainer.email);
    var b1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
    if (!tcal || !b1) return { ok: false, unknown: true };
    var tev = tcal.getEvents(d0, d1).map(function (ev) { return { title: ev.getTitle(), start: ev.getStartTime().getTime(), end: ev.getEndTime().getTime() }; });
    var bev = b1.getEvents(d0, d1).filter(function (ev) { return ev.getTitle().indexOf('[消化]') !== 0; })
      .map(function (ev) { return { title: ev.getTitle(), start: ev.getStartTime().getTime(), end: ev.getEndTime().getTime() }; });
    var sessions = _lbConsecSessionsOf(tev, bev, String(trainer.name || '').split(' ')[0], _lbConsecSurCount(CALENDAR_IDS.TRAINERS), _lbIsSessionTitle, exStart || null);
    var v = _lbConsecVerdict(sessions, start.getTime(), end.getTime());
    if (v.invalid) return { ok: false, unknown: true };
    return { ok: v.ok, unknown: false, lengthMin: v.lengthMin, side: v.side };
  } catch (e) {
    Logger.log('[consec] 確定時の判定で例外: ' + e.message);
    return { ok: false, unknown: true };
  }
}

// dry の後判定。いま作った予約（新しい開始）と、変更なら旧予定を連続から外して判定し、かかった時間と一緒に残す
function _lbConsecDryRecord(body, channel, sessionMin) {
  var trainer = _lbTrainerById(String((body && body.trainerId) || ''));
  var st = new Date(body && body.startISO);
  if (!trainer || isNaN(st.getTime())) return;
  //   設計92：確定で決めた長さ（_lbReserveCore の返り値）。渡されなければ今と同じ60（dry の記録だけ）
  var _dm = (sessionMin === 30 || sessionMin === 60 || sessionMin === 90) ? sessionMin : SETTINGS.SESSION_MINUTES;
  var en = new Date(st.getTime() + _dm * 60000);
  var ex = [st.getTime()];
  if (body.excludeStartISO) { var ox = new Date(body.excludeStartISO).getTime(); if (isFinite(ox)) ex.push(ox); }
  var t0 = Date.now();
  var cv = _lbConsecCheckAt(trainer, st, en, ex);
  _lbLogOutcome('CONSEC_DRY_' + (cv.unknown ? 'UNKNOWN' : (cv.ok ? 'OK' : 'REJECT')), channel,
                (cv.unknown ? 'read_fail' : ('len=' + cv.lengthMin + ' side=' + cv.side)) + ' ms=' + (Date.now() - t0)
                + _lbConsecWhere(trainer, st));
}

// ★記録に「どのトレーナーの、何時の予約か」を足す（2026-10-17）。
//   長さと向きだけでは、弾いた判定が規則どおりだったかを確かめられなかった（10/16 の dry で2件）。
//   顧客は書かない（トレーナーの姓と予約の開始時刻だけ）。ms= の読み取り（_lbConsecPerf）は前にあるので壊れない
function _lbConsecWhere(trainer, start) {
  try {
    return ' tr=' + String((trainer && trainer.name) || '?').split(' ')[0]
         + ' at=' + Utilities.formatDate(start, SETTINGS.TIMEZONE, 'yyyy-MM-dd HH:mm');
  } catch (e) { return ' tr=? at=?'; }
}

// 連続ルールの記録を読む（作業依頼の args.consecLog=日数）。読み取りだけ。顧客の情報は入っていない
function consecLogText(days) {
  var d = Number(days); if (!(d > 0 && d <= 31)) d = 3;
  var out = ['===== 連続ルールの記録（直近' + d + '日・読み取りだけ）=====', '版: ' + LB_AUDIT_BUILD, 'モード: ' + _lbConsecMode()];
  var sh = _lbSheet(LB_METRICS_SHEET);
  if (!sh || sh.getLastRow() < 2) { out.push('記録がありません'); return out.join('\n'); }
  var cutoff = Utilities.formatDate(new Date(Date.now() - d * 86400000), SETTINGS.TIMEZONE, 'yyyy-MM-dd');
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(5, sh.getLastColumn())).getValues(), n = 0;
  for (var i = 0; i < v.length; i++) {
    if (_lbDateKey(v[i][1]) < cutoff) continue;
    if (String(v[i][2] || '').indexOf('CONSEC_') !== 0) continue;
    n++;
    out.push(String(v[i][0]) + '  ' + String(v[i][2]).replace('CONSEC_', '') + '  ' + String(v[i][3] || '') + '  ' + String(v[i][4] || ''));
  }
  out.push('（' + n + '件。tr/at が無い行は 2026-10-17 の反映より前の記録）');
  return out.join('\n');
}

// 判定にかかった時間（点検用）。直近 days 日の CONSEC_ 行の ms= から中央値・最大を出す
function _lbConsecPerf(days) {
  var sh = _lbSheet(LB_METRICS_SHEET);
  if (!sh || sh.getLastRow() < 2) return { n: 0, median: null, max: null };
  var cutoff = Utilities.formatDate(new Date(Date.now() - (days || 1) * 86400000), SETTINGS.TIMEZONE, 'yyyy-MM-dd');
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(5, sh.getLastColumn())).getValues(), ms = [];
  for (var i = 0; i < v.length; i++) {
    if (_lbDateKey(v[i][1]) < cutoff) continue;
    if (String(v[i][2] || '').indexOf('CONSEC_') !== 0) continue;
    var m = String(v[i][4] || '').match(/ms=(\d+)/);
    if (m) ms.push(Number(m[1]));
  }
  ms.sort(function (a, b) { return a - b; });
  return { n: ms.length, median: ms.length ? ms[Math.floor(ms.length / 2)] : null, max: ms.length ? ms[ms.length - 1] : null };
}

// ★連続ルールの切り替え（オーナーが GAS エディタで1回押す。エディタからは引数を渡せないので3つに分ける）。
//   切り替えたら**その場で枠を作り直して写しを送る**（次の定期処理まで最大10分、画面と判定がずれるのを防ぐ・関門③）。
//   返す文で、写しが届いたモードを確かめられる。
function lbConsecSetOff() { return _lbConsecSwitch('off'); }
function lbConsecSetDry() { return _lbConsecSwitch('dry'); }
function lbConsecSetOn()  { return _lbConsecSwitch('on'); }

// ★写しの後ろ回し（LB_EDGE_DEFER）・LINE 通知の後ろ回し（LB_NOTIFY_DEFER）の切り替え（2026-11-18）
//   オーナーが GAS エディタで1回押す（引数なし）。理由：スクリプト プロパティが50個を超えて画面から追加できず、
//   エディタでの一時編集が HEAD を古い版で上書きする事故が 11/17 に起きた＝コードを書き換えずに切り替える手段を置く。
//   On は '1' を入れる。Off は**消す**（未設定＝オフ。'0' を置くとプロパティの数が減らない）。
//   返す文と Logger に、切り替え前→後の値と EDGE_PUSH_ON（写しの押し出しの元栓）の値を出す。
//   ★切り替えの前提（移行の残り0・関門③）はこの関数では確かめない。押す前に CEO が日次点検で確かめる。
function lbEdgeDeferSetOn()    { return _lbDeferSwitch('LB_EDGE_DEFER', true); }
function lbEdgeDeferSetOff()   { return _lbDeferSwitch('LB_EDGE_DEFER', false); }
function lbNotifyDeferSetOn()  { return _lbDeferSwitch('LB_NOTIFY_DEFER', true); }
function lbNotifyDeferSetOff() { return _lbDeferSwitch('LB_NOTIFY_DEFER', false); }
function _lbDeferSwitch(key, on) {
  if (key !== 'LB_EDGE_DEFER' && key !== 'LB_NOTIFY_DEFER') throw new Error('切り替えられるのは LB_EDGE_DEFER / LB_NOTIFY_DEFER だけ');
  var p = PropertiesService.getScriptProperties();
  function show(v) { return (v === null || v === undefined) ? '（未設定＝オフ）' : ("'" + v + "'"); }
  var before = p.getProperty(key);
  if (on) p.setProperty(key, '1'); else p.deleteProperty(key);
  var after = p.getProperty(key);
  var edgeOn = p.getProperty('EDGE_PUSH_ON');
  var okNow = on ? (after === '1') : (after === null || after === undefined);
  var msg = key + ': ' + show(before) + ' → ' + show(after) + '／EDGE_PUSH_ON: ' + show(edgeOn)
    + (okNow ? '　✅ 切り替え完了' : '　❌ 切り替わっていません（CEO に連絡してください）')
    + ((key === 'LB_EDGE_DEFER' && on && edgeOn !== '1') ? '　★EDGE_PUSH_ON が 1 ではないため、写しの押し出しそのものが動いていません' : '');
  Logger.log(msg);
  return msg;
}
// ★設計100（2026-12-11）：キャンセルを速くするスイッチ。既定オフ。
//   lbCancelSpeedSetOn  … LB_PUSH_YIELD（押し出しが段ごとにロックを放す）と LB_CXL_FAST（取消の付け足しを削る）を立てる
//   lbCxlSlotDeferSetOn … LB_CXL_SLOT_DEFER（その枠のトレーナー宛のキャンセルの LINE も応答の後ろへ）＝オーナーの判断の後だけ
function lbCancelSpeedSetOn()  { return _lbSpeedSwitch(['LB_PUSH_YIELD', 'LB_CXL_FAST'], true); }
function lbCancelSpeedSetOff() { return _lbSpeedSwitch(['LB_PUSH_YIELD', 'LB_CXL_FAST'], false); }
function lbCxlSlotDeferSetOn()  { return _lbSpeedSwitch(['LB_CXL_SLOT_DEFER'], true); }
function lbCxlSlotDeferSetOff() { return _lbSpeedSwitch(['LB_CXL_SLOT_DEFER'], false); }
var LB_SPEED_SWITCHES = { LB_PUSH_YIELD: 1, LB_CXL_FAST: 1, LB_CXL_SLOT_DEFER: 1 };
function _lbSpeedSwitch(keys, on) {
  var p = PropertiesService.getScriptProperties(), parts = [], ok = true;
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!LB_SPEED_SWITCHES[key]) throw new Error('切り替えられるのは LB_PUSH_YIELD / LB_CXL_FAST / LB_CXL_SLOT_DEFER だけ');
    var before = p.getProperty(key);
    if (on) p.setProperty(key, '1'); else p.deleteProperty(key);
    var after = p.getProperty(key);
    if (on ? after !== '1' : (after !== null && after !== undefined)) ok = false;
    parts.push(key + ': ' + (before == null ? '（未設定＝オフ）' : "'" + before + "'") + ' → ' + (after == null ? '（未設定＝オフ）' : "'" + after + "'"));
  }
  var msg = parts.join('／') + '／版 ' + String(LB_HEALTH_BUILD).slice(0, 11) + (ok ? '　✅ 切り替え完了' : '　❌ 切り替わっていません（CEO に連絡してください）');
  Logger.log(msg);
  return msg;
}
function _lbCxlFastOn() { try { return String(PropertiesService.getScriptProperties().getProperty('LB_CXL_FAST') || '') === '1'; } catch (e) { return false; } }
function _lbCxlSlotDeferOn() { try { return String(PropertiesService.getScriptProperties().getProperty('LB_CXL_SLOT_DEFER') || '') === '1'; } catch (e) { return false; } }

function _lbConsecSwitch(mode) {
  if (mode !== 'off' && mode !== 'dry' && mode !== 'on') throw new Error('mode は off / dry / on');
  var p = PropertiesService.getScriptProperties();
  var before = _lbConsecMode();
  var want = (mode === 'on') ? 'on' : 'off';
  //   ★「今回送れたか」は、押した時刻より**後**に書かれた送信記録だけで判定する（関門③）。
  //     5分以内の記録で判定すると、直前に別の実行が送った記録で ✅ になる（今回の送信が失敗していても）。
  //     送信記録は送れた後にしか書かれない（_edgeSendSlots）。
  function sentSince(t0) {
    var s = String(p.getProperty('LB_SLOTS_CONSEC_SENT') || '').split('|');
    return (Number(s[1]) >= t0) ? s[0] : '';
  }
  var t0 = Date.now();
  p.setProperty('LB_CONSEC_RULE', mode);
  var note = '';
  try { pushToEdgeSlots(); } catch (e) { note = '　例外: ' + e.message; }
  var got = sentSince(t0);
  if (got === want) {
    var okMsg = '連続ルール: ' + before + ' → ' + mode + '／写しのモード: ' + got + '（たったいま送った）　✅ 切り替え完了';
    Logger.log(okMsg);
    return okMsg;
  }
  //   ★送れなかった：スイッチを元に戻して送り直す（GAS だけ on・写しは off のまま、を残さない）
  p.setProperty('LB_CONSEC_RULE', before);
  var t1 = Date.now(), back = '';
  try { pushToEdgeSlots(); } catch (e2) { back = '　戻しの送信でも例外: ' + e2.message; }
  var gotBack = sentSince(t1);
  var msg = '連続ルール: ' + mode + ' に切り替えられませんでした（写しが送れていない: ' + (got || '送信記録なし') + '）' + note
    + '　→ ' + before + ' に戻しました（戻しの写し: ' + (gotBack || '★送れていない') + '）' + back + '　❌ CEO に連絡してください';
  Logger.log(msg);
  return msg;
}

// 呼んだのがトレーナー（オーナー含む）か。読めなければ false＝顧客として扱う
function _lbIsTrainerCaller(lineUserId) {
  if (!lineUserId) return false;
  try { return !!getTrainerByLine(lineUserId); } catch (e) { return false; }
}

// CALENDAR_IDS.TRAINERS から id で引く
function _lbTrainerById(id) {
  var list = CALENDAR_IDS.TRAINERS.filter(function (t) { return t.id === id; });
  return list.length ? list[0] : null;
}

// 担当トレーナー名（契約フォーム）→ trainerId（CALENDAR_IDS.TRAINERSの名前と部分一致）
function _lbTrainerIdByName(name) {
  if (!name) return '';
  var n = _lbNormName(name);
  if (!n) return '';
  var hit = CALENDAR_IDS.TRAINERS.filter(function (t) {
    var tn = _lbNormName(t.name);
    return tn && (tn.indexOf(n) >= 0 || n.indexOf(tn) >= 0);
  });
  return hit.length ? hit[0].id : '';
}

// trainer_master から trainerId の line_user_id を引く（トレーナー通知用）
function getTrainerLineId(trainerId) {
  var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET);
  if (!sh) return '';
  var last = sh.getLastRow();
  if (last < 2) return '';
  var values = sh.getRange(2, 1, last - 1, TR_COL.ACTIVE).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][TR_COL.TRAINER_ID - 1]) === String(trainerId)) {
      return String(values[i][TR_COL.LINE_USER_ID - 1] || '');
    }
  }
  return '';
}

// 選択トレーナーが該当時間に予約可能か（出勤シフト内かつ未予約）をリアルタイム照合
// 既存 makeReservation 内 checkTrainerAvailable と同ロジック（isShiftEvent はコード.jsのグローバル）
function _lbCheckTrainerAvailable(trainer, start, end, excludeStart) {
  var cal = CalendarApp.getCalendarById(trainer.email);
  if (!cal) return false;
  var evs = cal.getEvents(start, end);
  var shifts = [], reserved = [];
  for (var j = 0; j < evs.length; j++) {
    var t = evs[j].getTitle();
    if (isShiftEvent(t)) {
      shifts.push({ start: evs[j].getStartTime(), end: evs[j].getEndTime() });
    } else if (_lbIsBusyTitle(t)) {   // 休憩・ブロックも埋まり扱い。判定は コード.js の1か所に寄せた（2026-10-02）
      if (excludeStart && evs[j].getStartTime().getTime() === excludeStart) continue;   // 変更/振替元(自分の旧予定)は除外（問題2）
      reserved.push({ start: evs[j].getStartTime(), end: evs[j].getEndTime() });
    }
  }
  var onShift = shifts.some(function (sh) { return start >= sh.start && end <= sh.end; });
  var notBooked = !reserved.some(function (r) { return start < r.end && end > r.start; });
  return onShift && notBooked;
}

// 1F担当ブロック(Codex#1)の点灯フラグ。既定OFF＝現行挙動（staging無し環境で安全にデプロイ→検証後にON）。
//   ONで空き枠エンジン・予約確定の両方が1Fオンライン等でトレーナーを塞ぐ。カットオーバー前にperf_test検証してON。
function _lb1FBlockEnabled() {
  try { return String(PropertiesService.getScriptProperties().getProperty('LB_1F_TRAINER_BLOCK') || '') === 'on'; } catch (e) { return false; }
}

// 1Fカレンダーの予約を担当姓で帰属し、トレーナー別busy＋帰属不能(fail-closed)を返す（Codex#1）。
//   オンライン等はB1容量を使わず担当トレーナーだけ塞ぐ運用。空き枠エンジン・予約確定検査の両方が共通利用。
//   1Fの予約(種別_担当姓_顧客の3分割)のみ対象＝1Fの非予約(打合せ等)は無視。担当姓不明はblockAll(全員ブロック=安全側)。
function _lb1FTrainerBusy(startD, endD) {
  var out = { ok: false, trainerBusy: {}, blockAll: [] };
  var surToId = {};
  for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) { var tr = CALENDAR_IDS.TRAINERS[i]; out.trainerBusy[tr.id] = []; surToId[_lbNormTok(tr.name.split(' ')[0])] = tr.id; }
  var copts = { b1Id: CALENDAR_IDS.CAPACITY_B1, oneFId: CALENDAR_IDS.CAPACITY_1F, surToId: surToId, isMember: function () { return false; } };
  try {
    var cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_1F);
    if (!cal) { Logger.log('⚠️ 1Fカレンダー取得不能（fail-closed）'); return out; }   // ok=false のまま返す（Codex#3・呼出側で予約拒否）
    var evs = cal.getEvents(startD, endD);
    for (var e = 0; e < evs.length; e++) {
      var cls = _lbClassifyBooking(String(evs[e].getTitle()), CALENDAR_IDS.CAPACITY_1F, copts);
      if (!cls.parsed) continue;                 // 1Fの非予約は無視（1Fは体験/オンライン用・容量には数えない）
      var evId = ''; try { evId = evs[e].getId(); } catch (x) {}
      var iv = { start: evs[e].getStartTime(), end: evs[e].getEndTime(), evId: evId };
      if (cls.trainerId) out.trainerBusy[cls.trainerId].push(iv);   // その担当を占有
      else out.blockAll.push(iv);                                    // 担当姓不明＝fail-closed（全員を塞ぎ二重予約を防ぐ）
    }
    out.ok = true;
  } catch (ex) { Logger.log('⚠️ 1F busy取得例外（fail-closed）: ' + ex.message); out.ok = false; }
  return out;
}

// [start,end) が busy区間リストと重なるか（exStart/exEvId＝自分の旧予定は除外）。
function _lbOverlapsBusy(list, startMs, endMs, exStartMs, exEvId) {
  for (var i = 0; i < list.length; i++) {
    var s = list[i].start.getTime(), e = list[i].end.getTime();
    if (exEvId && list[i].evId && list[i].evId === exEvId) continue;
    if (exStartMs && s === exStartMs) continue;
    if (s < endMs && e > startMs) return true;
  }
  return false;
}

// ============================================================
// 契約フォーム回答（請求ブック 1ch84）の参照ヘルパー
//   列は「ヘッダ名」で特定＝オーナーが列を並べ替えても追従（手動管理しやすさと両立）。
//   顧客照合＝お客様名（末尾「様」・空白を正規化）。契約期間内（開始≤今≤終了）の最新行を採用。
// ============================================================
function _lbContractSheet() {
  try {
    // staging検証時は STAGING_CONTRACT_SS_ID（隔離した契約シート）を読む。本番はCONTRACT_SS_ID固定。
    var id = _lbProp('STAGING_CONTRACT_SS_ID') || LINE_BOOKING.CONTRACT_SS_ID;
    var ss = SpreadsheetApp.openById(id);
    var sh = ss.getSheetByName('フォームの回答 1');   // 直接指定で高速化（getSheets全走査を回避）
    if (sh) return sh;
    var sheets = ss.getSheets();
    for (var i = 0; i < sheets.length; i++) { if (sheets[i].getName().indexOf('フォーム') >= 0) return sheets[i]; }
  } catch (e) { Logger.log('_lbContractSheet: ' + e.message); }
  return null;
}
// 厳密IDモード（顧客ID/pack_id列を有効化）は明示フィーチャーフラグでのみON。列見出しの有無を切替条件にしない
//   （設計整合スイープ発見3/4・鶏卵同型の罠回避：書き戻し未実装のまま列を足しても会員をロックアウトしない）。
//   有効化の前提＝(1)登録時の顧客ID書き戻し実装 (2)pack_id採番付きaddTicketRefill (3)全行バックフィル完了。
function _lbStrictIdMode() {
  try { return String(PropertiesService.getScriptProperties().getProperty('LB_STRICT_ID_MODE') || '') === 'on'; }
  catch (e) { return false; }
}
function _lbContractCols(headers) {
  function find(kw) { for (var i = 0; i < headers.length; i++) { if (String(headers[i]).indexOf(kw) >= 0) return i; } return -1; }
  var strict = _lbStrictIdMode();
  // チケット単価は「既存の単価欄」を流用（専用列があればそれを優先）。顧客ID/pack_idはstrictモード時のみ有効化。
  //   ※顧客ID列は「オーナー入力」ではなくシステムが登録時に書き戻す任意列（鶏卵回避）。既定(strict off)は customer_line_map id＋氏名/電話join。
  // ペア専用列「1名来店時単価（ペアトレ）」。単価フォールバック(find('単価'))がこの列を誤って掴むのを防ぐため
  //   除外して探す（同じセルにペア単価と通常単価を二重書きする事故＝Codex#6の封じ込め）。
  //   見出しの表記ゆれに強くするため「1名来店」で照合する。
  //   「1名来店」かつ「単価」を両方含む列だけを対象にする（備考等への誤マッチを防ぐ）。複数一致は曖昧＝-2で通知。
  var normalPrice = -1, _npHits = 0;
  for (var _h = 0; _h < headers.length; _h++) {
    var _hd = String(headers[_h]);
    if (_hd.indexOf('1名来店') >= 0 && _hd.indexOf('単価') >= 0) { if (normalPrice < 0) normalPrice = _h; _npHits++; }
  }
  if (_npHits > 1) normalPrice = -2;   // 見出しが重複＝どちらに書くべきか決められない（呼び出し側でfail-loud）
  // 単価フォールバックは「1名来店」を含む列を常に除外（ペア専用列を通常単価として拾わない）。
  function findPlainPrice() { for (var i = 0; i < headers.length; i++) { var h = String(headers[i]); if (h.indexOf('単価') >= 0 && h.indexOf('1名来店') < 0) return i; } return -1; }
  var tPrice = find('チケット単価'); if (tPrice < 0) tPrice = findPlainPrice();
  return { name: find('お客様名'), type: find('種別'), course: find('コース'), freq: find('頻度'), reward: find('報酬'), ticket: find('チケット枚数'), start: find('開始日'), end: find('契約終了日'), carry: find('繰越率'), carryCap: find('繰越上限'), phone: find('電話'), method: find('残数方式'), trainer: find('担当'),
    custId: strict ? find('顧客ID') : -1, ticketPrice: tPrice, packId: strict ? find('pack_id') : -1, normalPrice: normalPrice };
}
// 敬称を1つに畳んで付ける。顧客名に既に「様」が入っていても二重にならない（2026-09-16）。
//   カレンダータイトルの生成は必ずこれを通すこと（「様様_line」の再発防止）。
function _lbStripSama(name) { return String(name || '').replace(/[\s　]*様+[\s　]*$/, ''); }
function _lbWithSama(name) { return _lbStripSama(name) + '様'; }
// タイトル内の連続した敬称を1つに畳む（既存データの修復用）。
function _lbCollapseSama(title) { return String(title || '').replace(/様{2,}/g, '様'); }
function _lbNormName(s) { return String(s || '').replace(/\s+/g, '').replace(/様+$/, ''); }   // 「様様」も除去（2026-09-16）
// 顧客名で契約行を返す { row, cols, start, end } / 無ければ null（契約期間内・開始が最新の行）
//   opts.allowFuture === true のときだけ、開始日がこれから先の契約も対象にする（会員登録の照合だけが使う・2026-10-23）。
//   ★既定は今までどおり（12か所から呼ばれる。残数や予約の判定を変えない）
function _lbFindContract(customerName, phone, opts) {
  var cols, vals;
  var cache = CacheService.getScriptCache();
  var cached = cache.get('lb_contract_all');
  if (cached) {
    var d = JSON.parse(cached); cols = d.cols; vals = d.vals;   // 5分キャッシュ（請求ブックの重い読み込みを回避）
  } else {
    var sh = _lbContractSheet();
    if (!sh) return null;
    var last = sh.getLastRow();
    if (last < 2) return null;
    var lastCol = sh.getLastColumn();
    var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    cols = _lbContractCols(headers);
    if (cols.name < 0) return null;
    vals = sh.getRange(2, 1, last - 1, lastCol).getValues();
    // TTL=1時間。請求ブックの全読み込みは重く（実測59秒）、記憶が切れた直後のアクセスは
    //   応答前に接続が切れることがある（深夜の会員登録で実際に発生・2026-09-16）。
    //   契約を追加した直後に反映されない副作用は、NOT_FOUND時のキャッシュ破棄で埋める（selfRegister）。
    try { cache.put('lb_contract_all', JSON.stringify({ cols: cols, vals: vals }), 3600); } catch (e) { Logger.log('契約キャッシュ失敗: ' + e.message); }
  }
  var target = _lbNormName(customerName);
  var normPhone = phone ? _lbNormPhone(phone) : '';
  var now = new Date().getTime();
  var best = null, bestStart = -1;
  var pMatch = null, pMatchStart = -1;
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (_lbNormName(r[cols.name]) !== target) continue;
    var start = cols.start >= 0 ? _lbParseResvDate(r[cols.start]) : null;
    var end = cols.end >= 0 ? _lbParseResvDate(r[cols.end]) : null;
    if (start && start.getTime() > now && !(opts && opts.allowFuture === true)) continue;   // 契約開始前（登録の照合では対象にする）
    if (end && _lbEndOfJstDayMs(end) < now) continue;   // 契約終了後（終了日の日本時間 23:59:59.999 まで有効＝残数の Allocate.js expEnd とそろえる）
    var st = start ? start.getTime() : 0;
    if (st >= bestStart) { bestStart = st; best = { row: r, cols: cols, start: start, end: end }; }
    // 同名区別：電話が渡され一致する行を優先（数値型セル対策で_lbNormPhone）
    if (normPhone && cols.phone >= 0 && _lbNormPhone(r[cols.phone]) === normPhone && st >= pMatchStart) {
      pMatchStart = st; pMatch = { row: r, cols: cols, start: start, end: end };
    }
  }
  return pMatch || best;   // 電話一致があれば同名別人と区別して優先。無ければ従来どおり最新start行
}

// 会員の全有効契約行（期間内）を返す。月額+チケット併存に対応。電話一致があれば同名を絞る。
function _lbContractRows(customerName, phone) {
  var cols, vals;
  var cache = CacheService.getScriptCache();
  var cached = cache.get('lb_contract_all');
  if (cached) { var d = JSON.parse(cached); cols = d.cols; vals = d.vals; }
  else {
    var sh = _lbContractSheet(); if (!sh) return [];
    var last = sh.getLastRow(); if (last < 2) return [];
    var lastCol = sh.getLastColumn();
    var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    cols = _lbContractCols(headers); if (cols.name < 0) return [];
    vals = sh.getRange(2, 1, last - 1, lastCol).getValues();
    try { cache.put('lb_contract_all', JSON.stringify({ cols: cols, vals: vals }), 300); } catch (e) {}
  }
  var target = _lbNormName(customerName);
  var normPhone = phone ? _lbNormPhone(phone) : '';
  var now = new Date().getTime();
  var all = [], matched = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (_lbNormName(r[cols.name]) !== target) continue;
    var start = cols.start >= 0 ? _lbParseResvDate(r[cols.start]) : null;
    var end = cols.end >= 0 ? _lbParseResvDate(r[cols.end]) : null;
    if (start && start.getTime() > now) continue;   // 契約開始前
    if (end && _lbEndOfJstDayMs(end) < now) continue;   // 契約終了後（終了日の日本時間 23:59:59.999 まで有効＝残数の Allocate.js expEnd とそろえる）
    // 同名区別：電話が記入され「別人」の行のみ除外。電話一致 or 電話空（同一人物の月額/チケット別行）は含める。
    if (normPhone && cols.phone >= 0) {
      var rp = _lbNormPhone(r[cols.phone]);
      if (rp && rp !== normPhone) continue;   // 電話記入あり・不一致＝別人 → 除外
    }
    all.push({ row: r, cols: cols, start: start, end: end });
  }
  return all;
}

// line_reservations から本人の割当器session列を作る（confirmed/consumed・振替channel保持）
//   ＝旧 _lbCountReservations を割当器入力に置換（段階2）。純粋な変換は Allocate.js の _lbResvValsToSessions。
//   C2：正本シート欠落は null を返す（＝fail-closed シグナル）。空シート（存在・行なし）は [] と区別。
function _lbResvSessions(customerId) {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return null;   // 正本シート欠落＝残数不明 → 上位で予約停止（満額復活を防ぐ）
  var last = sh.getLastRow();
  var lastCol = Math.max(12, sh.getLastColumn());   // 専用session_id(col12)・attendee_count(col15)まで読む
  var out = (last < 2) ? [] : _lbResvValsToSessions(sh.getRange(2, 1, last - 1, lastCol).getValues(), customerId, _lbParseResvDate);
  //   設計105 改訂3：reserve_many の判定の間だけ、同じ op で先に通した件を仮の予約として足す（その会員だけ・台帳の行と同じ形）
  if (typeof _LB_S3_PEND !== 'undefined' && _LB_S3_PEND && _LB_S3_PEND.cid === String(customerId)) out = out.concat(_LB_S3_PEND.sessions);
  return out;
}

// 設計92：固定枠の突き合わせ用。台帳を1回だけ読み、_lbResvSessions と同じセッションの列と、本人の予約の開始→台帳の長さの表を返す。
//   ★_lbResvSessions と Allocate.js は変えない（Allocate.js は GAS・Worker・billing の写し）。シートが無ければ null（今と同じ）
//   同じ開始に複数行があれば長いほう（巻き込まない側＝候補を取らない側）。判定できない長さは表に入れない（呼び手が60・数える）
function _lbResvSessionsWithLen(customerId) {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return null;
  var last = sh.getLastRow(); if (last < 2) return { sessions: [], lenAt: {} };
  var lastCol = Math.max(16, sh.getLastColumn());
  var vals = sh.getRange(2, 1, last - 1, lastCol).getValues();
  var sessions = _lbResvValsToSessions(vals, customerId, _lbParseResvDate);
  var lenAt = {}, cid = String(customerId);
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (String(r[2]) !== cid) continue;
    var st = String(r[6]);
    if (st !== 'confirmed' && st !== 'consumed') continue;
    var d = _lbParseResvDate(r[0]); if (!d || isNaN(d.getTime())) continue;
    var L = _lbResvLenCounted(r, 'recur');
    if (L === null) continue;
    var k = d.getTime();
    if (!(lenAt[k] >= L)) lenAt[k] = L;
  }
  return { sessions: sessions, lenAt: lenAt };
}

// 事前読みした契約vals/colsから会員の契約行を絞る（締めのバッチ用＝シート再読込を避ける）。_lbContractRowsAllと同ロジック。
function _lbFilterContractRowsFrom(vals, cols, customerName, phone, customerId) {
  var target = _lbNormName(customerName);
  var normPhone = phone ? _lbNormPhone(phone) : '';
  var cid = (customerId != null && String(customerId) !== '') ? String(customerId).replace(/^\s+|\s+$/g, '') : '';
  var idMode = (cols.custId >= 0 && cid !== '');
  var all = [], gap = false;
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (idMode) {
      var rid = String(r[cols.custId] == null ? '' : r[cols.custId]).replace(/^\s+|\s+$/g, '');
      if (rid) { if (rid !== cid) continue; }
      else { if (_lbNormName(r[cols.name]) === target) gap = true; continue; }
    } else {
      if (_lbNormName(r[cols.name]) !== target) continue;
      if (normPhone && cols.phone >= 0) { var rp = _lbNormPhone(r[cols.phone]); if (rp && rp !== normPhone) continue; }
    }
    var start = cols.start >= 0 ? _lbParseResvDate(r[cols.start]) : null;
    var end = cols.end >= 0 ? _lbParseResvDate(r[cols.end]) : null;
    all.push({ row: r, cols: cols, start: start, end: end, idx: i });
  }
  return { rows: all, migrationGap: gap };
}

// 顧客名（又は顧客ID）で「全履歴の契約行」を返す（期間で切らない＝割当器の履歴再導出要件・H1）。
//   fresh=true でキャッシュ回避（M2）。customerId 指定＋「顧客ID」列に値がある行はID厳密一致（H3安定join）。
//   ID列が無い/行のIDが空なら従来の 氏名＋電話 にフォールバック。
//   ★設計100：残数の押し出しがロックの中で1回読んだ契約（{cols, vals}）。計算をロックの外でする間だけ立つ（PushToEdge.js _edgePushHome）
var _LB_CONTRACT_PRELOAD = null;
function _lbContractPreloadRead() {
  var sh = _lbContractSheet(); if (!sh) return null;
  var last = sh.getLastRow(); if (last < 2) return null;
  var lastCol = sh.getLastColumn();
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var cols = _lbContractCols(headers); if (cols.name < 0) return null;
  return { cols: cols, vals: sh.getRange(2, 1, last - 1, lastCol).getValues() };
}
function _lbContractRowsAll(customerName, phone, fresh, customerId) {
  var cols, vals;
  var _pl = (typeof _LB_CONTRACT_PRELOAD !== 'undefined') ? _LB_CONTRACT_PRELOAD : null;
  var cache = _pl ? null : CacheService.getScriptCache();
  var cached = (fresh || _pl) ? null : cache.get('lb_contract_all');
  if (_pl) { cols = _pl.cols; vals = _pl.vals; }
  else if (cached) { var d = JSON.parse(cached); cols = d.cols; vals = d.vals; }
  else {
    var sh = _lbContractSheet(); if (!sh) return [];
    var last = sh.getLastRow(); if (last < 2) return [];
    var lastCol = sh.getLastColumn();
    var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    cols = _lbContractCols(headers); if (cols.name < 0) return [];
    vals = sh.getRange(2, 1, last - 1, lastCol).getValues();
    if (!fresh) { try { cache.put('lb_contract_all', JSON.stringify({ cols: cols, vals: vals }), 300); } catch (e) {} }
  }
  var target = _lbNormName(customerName);
  var normPhone = phone ? _lbNormPhone(phone) : '';
  var cid = (customerId != null && String(customerId) !== '') ? String(customerId).replace(/^\s+|\s+$/g, '') : '';
  var idMode = (cols.custId >= 0 && cid !== '');   // 顧客ID列あり＋ID指定＝厳密IDモード（移行後の正）
  var all = [], gap = false;
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (idMode) {
      var rid = String(r[cols.custId] == null ? '' : r[cols.custId]).replace(/^\s+|\s+$/g, '');
      if (rid) { if (rid !== cid) continue; }                       // ID一致行のみ採用（氏名不問・分裂/同名を解消・C-2）
      else { if (_lbNormName(r[cols.name]) === target) gap = true; continue; }   // ID空の同名行＝移行ギャップ（自動採用しない→fail-closed）
    } else {
      if (_lbNormName(r[cols.name]) !== target) continue;
      // 期間で切らない（過去・未来の契約行も割当器へ渡し、有効期間判定は割当器に委譲）。同名別人のみ電話で除外。
      if (normPhone && cols.phone >= 0) { var rp = _lbNormPhone(r[cols.phone]); if (rp && rp !== normPhone) continue; }
    }
    var start = cols.start >= 0 ? _lbParseResvDate(r[cols.start]) : null;
    var end = cols.end >= 0 ? _lbParseResvDate(r[cols.end]) : null;
    all.push({ row: r, cols: cols, start: start, end: end, idx: i });   // idx＝シート行順（互換合成pack_idの基）
  }
  all.migrationGap = gap;   // IDモードで同名の未採番行が残る＝移行未完了 → 呼び出し側で fail-closed
  return all;
}

// 契約行群を月額/チケットに分離し残数を計算（割当器 _lbComputeRemaining に委譲・段階2載せ替え）
//   targetDateMs 省略時は当日。月額優先→超過チケット・振替除外・繰越cap・base/carry・チケット期限gatingは割当器が一元管理。
//   カレンダータイトルの焼き込みでなく line_reservations 実績から都度導出（設計v2 §1）。表示用（決定は _lbBookability）。
// 移行棚卸しの会員opening（migration_balance・承認済みのみ）。無ければnull＝現行の履歴計算のまま（後方互換）。
//   列：customer_id / cutover_month / carry(月額繰越) / packs_json({packId:used}) / 基準日 / 承認者 / 承認日
var LB_MIGBAL_SHEET = 'migration_balance';
function _lbMemberOpening(customerId) {
  var sh = _lbSheet(LB_MIGBAL_SHEET); if (!sh || sh.getLastRow() < 2) return null;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues();
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][0]) !== String(customerId)) continue;
    if (!String(v[i][5] || '') || !String(v[i][6] || '')) return null;   // 承認者・承認日が揃っていなければ使わない（未承認棚卸しは無効）
    var mk = _lbMonthKeyCell(v[i][1], SETTINGS.TIMEZONE);
    var carry = Number(v[i][2] || 0); if (!isFinite(carry)) carry = 0;
    var packs = {}; try { packs = v[i][3] ? JSON.parse(String(v[i][3])) : {}; } catch (e) { packs = {}; }
    var c = {}; c[mk] = carry;
    return { carry: c, packsUsed: packs, cutoverMonth: mk, recordsFrom: mk };
  }
  return null;
}

// 予約台帳（line_reservations）が記録を持ち始めた月。
//   これより前は、誰についても「予約0件＝来ていない」と判断できない。
//   8月以前の残は残数ログ（migration_balance）から引き継ぐ。
//   （2026-10-01 オーナー確定：「下限は予約台帳に入力がある9月から」）
var LB_RECORDS_FROM_DEFAULT = '2026-09';
function _lbRecordsFromMonth() {
  var v = '';
  try { v = String(_lbProp('LB_RECORDS_FROM_MONTH') || '').trim(); } catch (e) { v = ''; }
  return /^\d{4}-\d{2}$/.test(v) ? v : LB_RECORDS_FROM_DEFAULT;
}

// 残数計算に渡す「記録が完全な最古の月」。棚卸しがあればその月、無ければLINE会員登録の月。
//   繰越を契約開始月から数えるようにしたため、登録より前の月を「予約0件＝来ていない」と
//   誤判定しないための下限（2026-09-25 Codexレビュー指摘への対応）。
//   棚卸しが無い会員でも必ず下限が付くよう、opening が null でも recordsFrom だけのオブジェクトを返す。
function _lbMemberOpeningWithFloor(customerId) {
  var op = _lbMemberOpening(customerId);
  if (op && op.recordsFrom) return op;
  var linked = _lbLinkedAtMonth(customerId);
  if (!linked) return op;                       // 登録日時が読めなければ従来どおり
  if (!op) return { carry: {}, packsUsed: {}, cutoverMonth: undefined, recordsFrom: linked };
  op.recordsFrom = linked;
  return op;
}

// customer_line_map の登録日時から 'YYYY-MM' を得る（読めなければ null）
function _lbLinkedAtMonth(customerId) {
  try {
    var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
    if (!sh || sh.getLastRow() < 2) return null;
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < v.length; i++) {
      if (String(v[i][MAP_COL.CUSTOMER_ID - 1]) !== String(customerId)) continue;
      var d = v[i][MAP_COL.LINKED_AT - 1];
      var t = (d && typeof d.getTime === 'function') ? d.getTime() : new Date(String(d)).getTime();
      if (!isFinite(t)) return null;
      return _lbMonthKeyJst(t);
    }
  } catch (e) { Logger.log('_lbLinkedAtMonth: ' + e.message); }
  return null;
}

// 予約作成の一元ゲート（移行B2・全作成経路 _lbReserveCore で適用）。
//   LB_BOOKING_FROZEN=true：全停止（kill switch・ロールバック用。閲覧/取消は別経路で可能）。
//   LB_ONBOARDING_MODE=true（移行中のみ）：施設カットオーバー(LB_FACILITY_LIVE=true)＋承認済み初期残高(migration_balance)の会員のみ予約可。
//   いずれも未設定＝現行挙動（verified会員は予約可）。後方互換。
function _lbBookingGate(customerId, channel) {
  if (channel === 'perf_test') return { ok: true };   // 内部self-check（残数プローブ）は対象外
  if (String(_lbProp('LB_BOOKING_FROZEN')) === 'true') return { ok: false, code: 'BOOKING_FROZEN', message: '現在ご予約を停止しています。復旧までしばらくお待ちください。' };
  if (String(_lbProp('LB_ONBOARDING_MODE')) === 'true') {
    if (String(_lbProp('LB_FACILITY_LIVE')) !== 'true') return { ok: false, code: 'NOT_LIVE', message: 'LINE予約の開始までもうしばらくお待ちください。' };
    if (!_lbMemberOpeningWithFloor(customerId)) return { ok: false, code: 'BALANCE_NOT_APPROVED', message: 'ご予約の準備中です。担当トレーナーへご確認ください。' };
  }
  return { ok: true };
}

//   sessionsCache＝既に読み込んだ予約履歴。翌月分をもう一度計算するときに渡すと、
//     line_reservations の読み込みが1回で済む（ホームで当月＋翌月の2回計算するため）。
function _lbSplitRemaining(rows, customerId, targetDateMs, sessionsCache) {
  var nowKey = _lbMonthKeyJst(new Date().getTime());
  var tMs = _lbIsFiniteNum(targetDateMs) ? targetDateMs : new Date().getTime();
  var sessions = sessionsCache || _lbResvSessions(customerId);
  if (sessions === null) return { hasMonthly: false, hasTicket: false, monthlyRow: null, monthlyRem: null,
    ticketTotal: 0, ticketRem: 0, freq: 0, avail: 0, _ok: false, _issues: [{ code: 'RESERVATION_SOURCE_UNAVAILABLE' }] };
  var a = _lbComputeRemaining(customerId, rows, sessions, nowKey, tMs, LINE_BOOKING.CARRYOVER_RATE, _lbMemberOpeningWithFloor(customerId));
  return { hasMonthly: a.hasMonthly, hasTicket: a.hasTicket, monthlyRow: null, _sessions: sessions,
    monthlyRem: a.monthlyRem, ticketTotal: a.ticketTotal, ticketRem: a.ticketRem, ticketPacks: a.ticketPacks || [],
    ticketRemPair: a.ticketRemPair || 0, ticketRemNormal: a.ticketRemNormal || 0, pairPackMax: a.pairPackMax || 0,   // ペア／通常の内訳（消化先の選択UI用）
    freq: a.freq, avail: a.avail, _ok: a.ok, _issues: a.issues,
    _perSession: a.perSession };   // ★割当の結果（超過を数えるため。計算には使わない）
}

// 顧客名から契約種別を引く（代行予約・変更でカレンダータイトルのプレフィックスを顧客ごとの種別に正す）
function _lbContractTypeOf(customerName) {
  var c = _lbFindContract(customerName);
  if (!c) return '';
  return String(c.cols.type >= 0 ? c.row[c.cols.type] : '');
}

// 月額の繰越（前月の未消化分を翌月へ・上限＝月回数×繰越率）
function _lbMonthlyCarryover(customerId, quota, rate, contractStart, linkedAt) {
  if (!(quota > 0)) return 0;
  var now = new Date();
  var prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  // 契約開始が前月末以前でなければ繰越なし（当月開始の新規会員に前月繰越を誤付与しない）
  if (contractStart && contractStart.getTime() > prevMonthEnd.getTime()) return 0;
  // LINE登録が前月末以前でなければ繰越なし（移行期＝前月にLINEで予約できず記録が無いため、
  // 前月消化0を「未消化」と誤認して繰越を付けない）
  if (linkedAt) {
    var la = (linkedAt instanceof Date) ? linkedAt : _lbParseResvDate(linkedAt);
    if (la && la.getTime() > prevMonthEnd.getTime()) return 0;
  }
  var lastUsed = _lbCountReservations(customerId, 'lastmonth');
  var unused = Math.max(0, quota - lastUsed);
  return Math.min(unused, _lbResolveCarryCap(quota, null, rate));   // 頻度テーブル＋率fallback（残数の本則は割当器_lbComputeRemaining）
}

// 予約可能残数（契約フォーム回答を参照）。契約期間内の行が無ければ degraded＝skip（移行期は止めない）。
//   通常・モニター（月額）：頻度/月 − 当月消化／チケット：枚数 − 契約期間内消化。
//   ※当日キャンセルの消化計上（consumed）は次フェーズ。現在は confirmed 予約数で計算。
// customer_line_map から customerId → 電話番号を引く（同名会員を契約フォームの電話で区別するため）
function _lbPhoneByCustomerId(customerId) {
  if (!customerId) return '';
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) return '';
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, _lbMapWidth(sh)).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.CUSTOMER_ID - 1]) === String(customerId)) return String(vals[i][MAP_COL.PHONE - 1] || '');
  }
  return '';
}

// customer_line_map から customerId → LINE登録日時を引く（移行期の繰越判定に使用）
function _lbLinkedAtByCustomerId(customerId) {
  if (!customerId) return '';
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) return '';
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.LINKED_AT).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.CUSTOMER_ID - 1]) === String(customerId)) return vals[i][MAP_COL.LINKED_AT - 1] || '';
  }
  return '';
}

// 予約可否＋残数。targetDateMs＝予約対象日（省略時は当日）。excludeStartMs＝変更元の旧枠開始（除外して判定）。
//   判定は「対象日時の仮セッションを割当器に入れて割り当たるか」（probe方式・C1）。表示残数は対象日有効分のみ。
//   attendeeCount＝ペアの来店人数(1/2・既定1)。packKind＝消化先の明示指定（'pair'/'normal'・省略時は実体から自動決定）。
//   ★消化先は契約種別の文字列ではなく「対象日に有効なpackの実体」で決める（最新契約行がペアというだけで
//     通常予約までペアpackを食う／逆にペアpackを持つのに使えない、を防ぐ・Codex指摘）。
function getBookableRemaining(customerId, contractType, customerName, targetDateMs, excludeStartMs, attendeeCount, packKind) {
  // fail-closed（総B/2-D）：氏名不明・契約未検出は予約拒否（無制限予約を防ぐ）。前提＝契約フォームに全会員の行があること。
  if (!customerName) return { ok: false, code: 'NO_CONTRACT', message: '契約情報が確認できません。担当トレーナーへご連絡ください。' };
  var isBooking = _lbIsFiniteNum(targetDateMs);   // 予約確定時は最新の契約を読む（M2：取消/訂正直後の古いキャッシュを避ける）
  var rows = _lbContractRowsAll(customerName, _lbPhoneByCustomerId(customerId), isBooking, customerId);   // 全履歴（H1）＋ID優先join（H3）
  if (rows.migrationGap) return { ok: false, code: 'REVIEW_REQUIRED', message: 'ご契約情報の確認が必要です。恐れ入りますが担当トレーナーへご連絡ください。' };   // C-2：ID移行未完了行あり
  if (!rows.length) return { ok: false, code: 'NO_CONTRACT', message: '有効なご契約が確認できません。契約状況をご確認のうえ、担当トレーナーへご連絡ください。' };
  var sessions = _lbResvSessions(customerId);
  if (sessions === null) return { ok: false, code: 'REVIEW_REQUIRED', message: '予約情報の確認ができません。恐れ入りますが担当トレーナーへご連絡ください。' }; // C2
  var nowKey = _lbMonthKeyJst(new Date().getTime());
  var tMs = isBooking ? targetDateMs : new Date().getTime();
  var rate = LINE_BOOKING.CARRYOVER_RATE;
  var opening = _lbMemberOpeningWithFloor(customerId);   // 移行棚卸しopening（承認済みのみ・無ければnull）を予約可否/残数に反映
  // ペア：来店人数と消化先(pair pack)をprobeへ渡す＝「合計残は足りるが単一packに2枚無い」も正しく不可になる。
  var wantAtt = (attendeeCount == null || attendeeCount === '') ? 1 : Number(attendeeCount);
  var disp = _lbComputeRemaining(customerId, rows, sessions, nowKey, tMs, rate, opening);   // 消化先の決定に実体（有効pack）を使うので先に算出
  var wantKind;
  if (packKind === 'pair' || packKind === 'normal') wantKind = packKind;                    // 明示指定が最優先
  else if (wantAtt === 2) wantKind = 'pair';                                                // 2名来店はペアpack以外あり得ない
  else {
    // 「通常経路が使えるか」は履歴に月額行があるかではなく“対象月に実際に使える枠があるか”で見る
    //   （過去に終了した月額契約が残っているだけでペア単独会員の予約を拒否しないため・Codex指摘）。
    //   ★null の意味は「月額契約が無い」だけになった（2026-10-08・頻度0は月0回へ）。
    //     そのとき hasMonthly も false なので、この式はそのまま正しく働く。
    var monthlyRoute = (disp.monthlyRem == null) ? !!disp.hasMonthly
      : (disp.monthlyRem > 0);
    var normalRoute = monthlyRoute || (disp.ticketRemNormal || 0) > 0;
    wantKind = (!normalRoute && (disp.ticketRemPair || 0) > 0) ? 'pair' : 'normal';
  }
  // ↑1名来店は既定で通常経路（月額→通常pack）＝ペアpackが無い会員の挙動は従来と完全に同一。
  //   通常経路が尽きている（or 無い）会員のときだけ 'pair'（＝1名来店＝通常単価計上）へ自動で倒す。
  var b = _lbBookability(customerId, rows, sessions, nowKey, tMs, rate, (_lbIsFiniteNum(excludeStartMs) ? excludeStartMs : undefined), opening, wantAtt, wantKind);
  if (b.code === 'INVALID_ATTENDEE_COUNT') return { ok: false, code: 'INVALID_ATTENDEE_COUNT', message: '来店人数の指定が不正です。' };
  // Codex条件：割当器 result.ok===true を厳守。不正入力（データ不整合・期限欠損）は fail-closed で予約拒否。
  if (!b.ok) return { ok: false, code: 'REVIEW_REQUIRED', message: 'ご契約情報の確認が必要です。恐れ入りますが担当トレーナーへご連絡ください。' };
  if (!b.canBook) return { ok: false, code: 'NO_REMAINING', packKind: wantKind, message: (wantAtt > 1 ? 'ペアチケットの残数が不足しています（2名分が同一チケットに必要です）。' : '予約可能な残数がありません。') };
  // ★月額(通常/モニター)契約の種別を求める（2026-10-05）。予約タイトルの種別を決めるのに使う。
  //   contractType は最新の契約行から来るため、追加チケット行が並列にあると 'チケット' になる。
  //   月額枠を消化した予約が チケット_ に化けるのを防ぐため、月額契約の種別を別に渡す。
  //   ★以前あった「頻度0＝無制限」の早期returnより前で求める作りにしていた。後ろに置くと、
  //     その経路だけ contractType（＝チケット行）を見てしまい、月額の予約が チケット_ に化けた（Codex関門③）。
  //     その早期returnは 2026-10-08 に廃止したが、求める位置はここのままでよい。
  //   選び方は findMaster（billing側）と揃える＝予約日時点で有効な月額行のうち開始日が最も新しいもの。
  //   種別を「モニター優先」で決めると、新しい通常契約があっても古いモニター契約が勝って売上内訳がずれる。
  var _monthlyType = '', _monthlyStart = -1;
  for (var _mr = 0; _mr < rows.length; _mr++) {
    var _rr = rows[_mr];
    if (_rr.start && _rr.start.getTime() > tMs) continue;
    if (_rr.end && _lbEndOfJstDayMs(_rr.end) < tMs) continue;   // 終了日の当日の予約も月額として数える
    var _mt = String((_rr.cols.type >= 0 ? _rr.row[_rr.cols.type] : '') || '');
    if (!_mt || _mt.indexOf('チケット') >= 0 || _mt.indexOf('レンタル') >= 0 || _mt.indexOf('ペア') >= 0) continue;
    var _st = _rr.start ? _rr.start.getTime() : 0;
    if (_st >= _monthlyStart) { _monthlyStart = _st; _monthlyType = (_mt.indexOf('モニター') >= 0) ? 'モニター' : '通常'; }
  }
  //   ★「頻度0＝無制限」の早期returnは廃止した（2026-10-08・オーナー承認）。
  //     残すと、無くした概念の分岐が残って読む人を誤らせる。
  //     頻度0の月は枠＝繰越ぶんだけ。下の通常の計算がそれを返す。
  return { ok: true, remaining: (disp.monthlyRem || 0) + (disp.ticketRem || 0),
           monthlyRem: disp.monthlyRem, ticketRem: disp.ticketRem,
           ticketRemPair: disp.ticketRemPair, ticketRemNormal: disp.ticketRemNormal,
           packKind: wantKind, attendeeCount: wantAtt, consumeType: b.consumeType, monthlyType: _monthlyType,
           consumeRental: b.consumeRental,   // チケット消化のとき、使ったpackがレンタルか（予約タイトルの種別に使う・2026-10-27）
           //   ★固定枠の自動予約が「その月の合計回数」を抑えるのに使う（2026-10-25・方針A）。他の読み手は見ない
           monthlyQuota: disp.avail, monthlyCoverage: disp.coverage,
           //   対象の月より後に始まる月額の行があるか（月額が一時的に途切れた「空白の月」と、チケットへ移った月を分ける）。
           //   月額かどうかは _lbRowsToEntitlements と同じ判定（残数方式・種別のどちらにも「チケット」が無い行）
           monthlyResumes: _lbMonthlyResumesAfter(rows, tMs) };
}

function _lbMonthlyResumesAfter(rows, tMs) {
  var t = new Date(tMs), monthEnd = new Date(t.getFullYear(), t.getMonth() + 1, 1).getTime();
  for (var i = 0; i < (rows || []).length; i++) {
    var rr = rows[i], cc = rr.cols, r = rr.row;
    var method = String((cc.method >= 0 ? r[cc.method] : '') || ''), type = String((cc.type >= 0 ? r[cc.type] : '') || '');
    if (method.indexOf('チケット') >= 0 || type.indexOf('チケット') >= 0) continue;
    if (rr.start && rr.start.getTime() >= monthEnd) return true;
  }
  return false;
}

// 予約確定画面の選択肢を「予約対象日時ベース」で返す（ホームの当日基準の内訳で未来予約を縛らないため）。
//   会員本人＝自分の分。トレーナー＝customerId指定で代行対象顧客の分。返すのは選択UIの材料のみ（可否の最終判定は予約時）。
function getBookingOptions(lineUserId, startISO, customerId) {
  var startMs = new Date(startISO).getTime();
  if (!_lbIsFiniteNum(startMs)) return { success: false, code: 'BAD_REQUEST', message: '日時が不正です。' };
  var name = '', cid = '';
  var tr = getTrainerByLine(lineUserId);
  if (tr) {   // 代行：トレーナーは対象顧客を明示
    cid = String(customerId || ''); if (!cid) return { success: false, code: 'BAD_REQUEST' };
    // ★担当外の顧客の残数内訳（チケット残・ペア残・期限）を見せない（2026-10-03・Codexの再判定）。
    //   Worker側（compatBookingOptions）は 2026-09-29 に塞いだが、GAS側が塞がれていなかった。
    //   画面はWorkerが FORBIDDEN を返しても**GASへ落ちる**ので、両方塞がないと意味がない。
    if (!_lbTrainerMaySeeCustomer(tr, _lbCustOwnerOf(cid))) {
      return { success: false, code: 'FORBIDDEN', message: 'この会員は他のトレーナーの担当です。' };
    }
    var msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
    if (msh && msh.getLastRow() >= 2) {
      var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
      for (var i = 0; i < mv.length; i++) if (String(mv[i][MAP_COL.CUSTOMER_ID - 1]) === cid) { name = String(mv[i][MAP_COL.NAME - 1] || ''); break; }
    }
  } else {
    var rec = getCustomerByLine(lineUserId);
    if (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified') return { success: false, code: 'NOT_VERIFIED' };
    cid = String(rec.data[MAP_COL.CUSTOMER_ID - 1]); name = String(rec.data[MAP_COL.NAME - 1] || '');
  }
  if (!name) return { success: false, code: 'NOT_FOUND' };
  var rows = _lbContractRowsAll(name, _lbPhoneByCustomerId(cid), false, cid);
  // データ不整合を「成功・権利なし」に化けさせない（確定直前まで予約できるように見せない）。
  if (rows.migrationGap) return { success: false, code: 'REVIEW_REQUIRED', message: 'ご契約情報の確認が必要です。恐れ入りますが担当トレーナーへご連絡ください。' };
  if (!rows.length) return { success: false, code: 'NO_CONTRACT', message: '有効なご契約が確認できません。担当トレーナーへご連絡ください。' };
  var sp = _lbSplitRemaining(rows, cid, startMs);   // ★対象日時基準（期限切れ・開始前を正しく除外）
  if (!sp._ok) return { success: false, code: 'REVIEW_REQUIRED', message: 'ご契約情報の確認が必要です。恐れ入りますが担当トレーナーへご連絡ください。' };
  var monthlyRoute = (sp.monthlyRem == null) ? !!sp.hasMonthly : (sp.monthlyRem > 0);
  // 対象日に有効なペアpackのうち最短の期限（FEFO順の先頭）。当日基準の期限を確定画面に出さないため。
  var pairExpire = '';
  var _bolang = _lbMemberLang(lineUserId);   // 会員/トレーナーの言語で期限ラベル
  var _tp = sp.ticketPacks || [];
  for (var p = 0; p < _tp.length; p++) if ((_tp[p].kind || 'normal') === 'pair') { pairExpire = _lbFmtDateOnly(new Date(_tp[p].expireMs), _bolang); break; }
  return { success: true, customerId: cid, startISO: String(startISO),
    pairRemaining: sp.ticketRemPair || 0, pairPackMax: sp.pairPackMax || 0, pairExpire: pairExpire,
    normalTicketRemaining: sp.ticketRemNormal || 0,
    hasNormalRoute: monthlyRoute || (sp.ticketRemNormal > 0) };
}

// line_reservations から本人の予約を数える
//   mode='future':未来 / 'month':当月 / 'contract':契約期間内（第3引数 contract{start,end}）
function _lbCountReservations(customerId, mode, contract) {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return 0;
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var vals = sh.getRange(2, 1, last - 1, 11).getValues();
  var now = new Date(), y = now.getFullYear(), m = now.getMonth(), cnt = 0;
  var cStart = (contract && contract.start) ? contract.start.getTime() : null;
  var cEnd = (contract && contract.end) ? contract.end.getTime() : null;
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (String(r[2]) !== String(customerId)) continue;   // customer_id 列
    var _st = String(r[6]); if (_st !== 'confirmed' && _st !== 'consumed') continue;   // 予約中＋当日消化(consumed)を残数に計上（無料cancelledは戻す）
    if (String(r[9]) === 'transfer') continue;   // 振替(transfer)は残数を消化しない（当日消化済み＋5,500円別請求）
    var dt = _lbParseResvDate(r[0]);
    if (!dt) continue;
    if (mode === 'future') { if (dt.getTime() >= now.getTime()) cnt++; }
    else if (mode === 'contract') {
      var t = dt.getTime();
      if ((cStart === null || t >= cStart) && (cEnd === null || t <= cEnd)) cnt++;
    }
    else if (mode === 'lastmonth') {   // 前月の消化（繰越計算用）
      var lmY = (m === 0) ? y - 1 : y, lmM = (m === 0) ? 11 : m - 1;
      if (dt.getFullYear() === lmY && dt.getMonth() === lmM) cnt++;
    }
    else if (dt.getFullYear() === y && dt.getMonth() === m) cnt++;   // month
  }
  return cnt;
}

// ==== NOTIFY_QUEUE_BEGIN ====
// ★この区画は worker/test/notify-retry.test.js が丸ごと取り出して動かす。
//   区画の外の関数を足したら、テストのモックにも足すこと。
//
// 予約通知（新チャネルの Messaging API で個別 lineUserId へ push）
// ★既存 sendLineReservationNotice（旧通知bot・GROUP宛）とは別。新チャネルの LINE_MESSAGING_TOKEN を使う。
//   ★muteHttpExceptions のため LINE 側のエラー（トークン失効401・ブロック403・レート超過429）は
//     例外を投げない＝黙って届かない。ステータスを必ず検査し、失敗は実測ログ(booking_metrics)に残して可視化する。
//     戻り値 true=送信成功／false=未送信。予約処理は従来どおり通知失敗で覆さない（非致命）。
//   purpose: 用途タグ（reminder_customer / booking_trainer など）。省略時は 'other'。
//   ★連続送信のあいだに最小の間隔を空ける（2026-10-09）。
//     429（短時間に送りすぎ）は**そもそも出さないほうがよい。**
//     ★1件目は待たない（単発の予約通知を遅くしない）。2件目以降だけ空ける。
//     ★260ms＝1秒あたり約4通。前日リマインド30通で約8秒。6分の制限に対して十分小さい。
//
// ★届かなかった通知を、誰も気づかないまま終わらせない（2026-10-13・設計17）。
//   それまでは失敗の「理由と用途」しか残しておらず、**誰にどの文面が届かなかったかが分からなかった。**
//   9/17・10/08・10/12 に、いずれも4件が届かなかった。
//   いまは：
//     ・1件の予約に紐づく通知は、宛先・本文・予約IDごと notify_retry に積み、10分ごとに送り直す
//       （送る前に、その予約が今もその状態かを台帳で確かめる＝取り消した予約に「承りました」を送らない）
//     ・それ以外（まとめ通知・通信例外・ブロック等）と、送り直しても届かなかったものはオーナーへメール
//   倒れる向き：迷ったら**送らずにオーナーへ知らせる。** 間違った案内は、届かないより悪い。
var _LB_PUSH_LAST_MS = 0;
var LB_PUSH_MIN_GAP_MS = 260;

var LB_NQ = {
  SHEET: 'notify_retry',
  HEAD: ['id', 'created_at', 'token_key', 'to', 'text', 'purpose', 'ctx_json', 'state', 'attempts', 'next_at',
         'last_code', 'last_detail', 'alerted_at', 'email_attempts', 'last_email_error', 'lease_id', 'lease_until'],
  RETRY_AFTER_MIN: [10, 30, 120],   // 積んだ10分後 → 1回目が駄目なら30分後 → 2回目が駄目なら2時間後 → 3回目で駄目ならオーナーへ
  MAX_ATTEMPTS: 3,
  LEASE_MS: 5 * 60000,              // 取り分けた行を他の実行が触らない時間
  TICK_BUDGET_MS: 90000,            // 1回の送り直しで使ってよい時間
  TICK_MAX_START_MS: 3 * 60000,     // warmupCache の開始からこれを過ぎていたら、送り直しはしない（6分の制限）
  CLAIM_MAX: 8,                     // 1回で送り直す上限
  CLAIM_LOCK_WAIT_MS: 30000,        // 取り分けのロックを待つ上限。★0（待たない）だと、押し出し（_edgeLocked）が
                                    //   作業中ずっとロックを持つため毎回取り損ね、反映後1回も走らなかった（2026-10-13）。
                                    //   待っている間はロックを持たないので、予約の10秒待ちは妨げない
  ALERT_MAX: 30,                    // 1通のメールに載せる上限
  TEXT_KEEP_DAYS: 30,               // 終わった行（sent・stale・closed）の本文を空にするまでの日数（設計36：ひとこと・氏名入りの本文を持ち続けない）
  TEXT_PURGE_MAX: 50,               // 1回で本文を空にする行の上限
  ON_PROP: 'LB_NOTIFY_RETRY_ON',               // '0' で自動の送り直しだけを止める（記録とオーナーへのメールは続ける）
  FAIL_PROP: 'LB_NOTIFY_QUEUE_WRITE_FAIL',     // キューに書けなかった（別の媒体に残す）
  STARTED_PROP: 'LB_NOTIFY_RETRY_STARTED',
  COMPLETED_PROP: 'LB_NOTIFY_RETRY_COMPLETED', // ★見張り：これが1時間より古ければ送り直しが止まっている
  LOCKMISS_PROP: 'LB_NOTIFY_RETRY_LOCK_MISS',
  ERROR_PROP: 'LB_NOTIFY_RETRY_LAST_ERROR'
};
function _lbNqCol(name) { return LB_NQ.HEAD.indexOf(name); }

// 記録の日付セルを 'yyyy-MM-dd' にそろえる。
//   ★スプレッドシートは '2026-09-15' という文字列を書くと**日付型に変える**。読むと Date が返り、
//     String(Date) は 'Tue Sep 15 2026 …' になる。これを '2026-10-12' と文字で比べると**常に新しい側**に入る。
//     そのため booking_metrics の「直近N日」の絞り込みが効かず、9/15（無料枠を使い切った日）の4件を
//     **毎朝「昨日のLINE未達4件」と数え続けていた**（2026-10-13 実測で確定）。存在しない失敗に2回対処した。
function _lbDateKey(v) {
  if (v && typeof v.getTime === 'function') {
    var t = v.getTime();
    return isFinite(t) ? Utilities.formatDate(v, SETTINGS.TIMEZONE, 'yyyy-MM-dd') : '';
  }
  return String(v == null ? '' : v).slice(0, 10);
}

// 用途ごとの扱い（設計17 §2）
//   'single' … 1件の予約に紐づく。予約IDなどが揃っていれば送り直す
//   'alert'  … 送り直さずオーナーへ（複数の予約をまとめた通知・予約に紐づかない通知）
//   'none'   … 何もしない（声かけ。独自の記録があり、二重に送る害のほうが大きい）
function _lbNqPolicy(purpose) {
  var p = String(purpose || '');
  if (p.indexOf('nudge_') === 0) return 'none';
  if (/^(booking|change|cancel)_(customer|trainer)$/.test(p) || p === 'reminder_customer') return 'single';
  return 'alert';
}

// 送り直してよい応答か。
//   ★通信例外（uncertain）は送り直さない：LINE側に届いていて、応答だけ失われた可能性がある
//   ★400番台（401=トークン失効 403=ブロック 等）は待っても通らない
function _lbNqRetryable(r) {
  if (!r || r.uncertain) return false;
  var c = r.code;
  return c === 429 || (typeof c === 'number' && c >= 500 && c <= 599);
}

function _lbPushCode(res) {
  try { var c = Number(res.getResponseCode()); return isFinite(c) ? c : 0; } catch (e) { return 0; }
}
function _lbPushBody(res) {
  try { return String(res.getContentText()).slice(0, 200); } catch (e) { return ''; }
}

// 送るだけ（記録も積むこともしない）。送り直しの tick はこちらだけを使う＝**送り直しの失敗が再び積まれない**。
//   返り値 { ok, code, body, uncertain }
//     code は**最後の試行**の値（429→401 なら 401。最初の値を返すと、待っても通らないものを送り直してしまう）
//     uncertain=true … 通信例外・応答コードが読めない＝届いたかどうか分からない
//   opts.noInlineRetry … 429 の短い粘り（最大約10秒）を省く。tick の時間を読めるようにするため
//   opts.messages … 送るメッセージの配列（Flex 等・設計37 改訂5）。無ければ今どおり text 1通
function _lbPushOnce(to, text, opts) {
  opts = opts || {};
  var token = _lbProp('LINE_MESSAGING_TOKEN');
  if (!token) return { ok: false, code: 'NO_TOKEN', body: '', uncertain: false };
  if (!to) return { ok: false, code: 'NO_TO', body: '', uncertain: false };
  //   前回の送信からの間隔が足りなければ、足りないぶんだけ待つ
  if (_LB_PUSH_LAST_MS) {
    var _gap = Date.now() - _LB_PUSH_LAST_MS;
    if (_gap >= 0 && _gap < LB_PUSH_MIN_GAP_MS) Utilities.sleep(LB_PUSH_MIN_GAP_MS - _gap);
  }
  _LB_PUSH_LAST_MS = Date.now();
  function send() {
    return UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ to: to, messages: (opts.messages && opts.messages.length) ? opts.messages : [{ type: 'text', text: text }] }),
      muteHttpExceptions: true
    });
  }
  var res;
  try { res = send(); }
  catch (e) { return { ok: false, code: 'EXCEPTION', body: String((e && e.message) || e).slice(0, 200), uncertain: true }; }
  var code = _lbPushCode(res);
  // ★成功時は一切書き込まない。予約完了フロー（Lock内）でシート往復を増やさないため。
  if (code === 200) return { ok: true, code: 200, body: '', uncertain: false };
  var body = _lbPushBody(res);
  // 429：1.2秒 → 3秒 → 6秒 と待って粘る（2026-10-09）。合計で最大10秒＝落ちた人だけが待つ。
  //   ★ただし 2026-10-12 にこれでも4件届かなかった＝「短時間の送りすぎ」という見立て自体が疑わしい。
  //     原因は相手の応答本文（body）で確かめる。
  if (code === 429 && !opts.noInlineRetry) {
    var waits = [1200, 3000, 6000];
    for (var wi = 0; wi < waits.length; wi++) {
      Utilities.sleep(waits[wi]);
      var res2;
      //   ★送り直しで例外＝届いたかどうか分からない。もう送らない（二重送信を避ける）
      try { res2 = send(); }
      catch (eR) {
        Logger.log('_lbPush 再送エラー(' + (wi + 1) + '回目): ' + eR.message);
        return { ok: false, code: 'EXCEPTION', body: String(eR.message || eR).slice(0, 200), uncertain: true };
      }
      var c2 = _lbPushCode(res2);
      code = c2; body = _lbPushBody(res2);   // ★最後の試行の値を持つ
      if (c2 === 200) { Logger.log('_lbPush 429→再送で成功（' + (wi + 1) + '回目・' + waits[wi] + 'ms待ち）'); return { ok: true, code: 200, body: '', uncertain: false }; }
      if (c2 !== 429) break;   // 429以外（401/403等）は待っても直らない
    }
    if (code === 429) Logger.log('_lbPush 429→3回送り直しても届きませんでした（用途: ' + String(opts.purpose || '?') + '）');
  }
  return { ok: false, code: code, body: body, uncertain: code === 0 };
}

// 今までの入口（呼び出し元13か所はこのまま）。4つ目の ctx は任意：
//   { resId, oldResId, customerId, startMs } … 1件の予約に紐づく通知だけが渡す（設計17 §4-0 の配線表）
//   5つ目の opts は任意：{ noInlineRetry } … キャンセルの要求の中だけが渡す（429 でその場で粘らない＝届かなければ今どおり積む・設計36 改訂2-1）
function _lbPush(to, text, purpose, ctx, opts) {
  var r;
  try { r = _lbPushOnce(to, text, { purpose: purpose, noInlineRetry: !!(opts && opts.noInlineRetry) }); }
  catch (e) { r = { ok: false, code: 'EXCEPTION', body: String((e && e.message) || e).slice(0, 200), uncertain: true }; }
  if (r.ok) return true;
  if (r.code === 'NO_TO') { Logger.log('_lbPush skip: to無し'); return false; }   // LINE未連携＝想定内
  //   ★トークンが無い：staging は意図的（記録しない）。本番で無いのは**全通知の停止**＝記録して知らせる
  if (r.code === 'NO_TOKEN' && _lbIsStaging()) { Logger.log('_lbPush skip: token無し（staging）'); return false; }
  Logger.log('_lbPush 失敗 ' + r.code + ': ' + r.body);
  var reason = (typeof r.code === 'number') ? ('HTTP_' + r.code) : String(r.code);
  _lbLogNotifyFail(reason, purpose, r.body);   // 失敗は稀＝書き込みコストが問題にならない
  try { _lbNqOnFail(to, text, purpose, ctx, r); }
  catch (eQ) { _lbNqEmergency(purpose, r.code, eQ); }
  return false;
}

// 届かなかった通知を積む。送り直すか（pending）、オーナーへ知らせるか（alert）をここで決める。
//   ★シートはここでは作らない（予約のロックの中を重くしない）。無ければ例外→非常用記録へ
function _lbNqOnFail(to, text, purpose, ctx, r) {
  var pol = _lbNqPolicy(purpose);
  if (pol === 'none') return;
  var c = ctx || {};
  var hasCtx = !!(c.resId && c.customerId && _lbIsFiniteNum(Number(c.startMs)));
  if (String(purpose || '').indexOf('change_') === 0 && !c.oldResId) hasCtx = false;
  var state = (pol === 'single' && hasCtx && _lbNqRetryable(r)) ? 'pending' : 'alert';
  var now = Date.now();
  var row = [];
  for (var i = 0; i < LB_NQ.HEAD.length; i++) row.push('');
  row[_lbNqCol('id')] = 'N' + Utilities.getUuid();
  row[_lbNqCol('created_at')] = now;
  row[_lbNqCol('token_key')] = 'msg';
  row[_lbNqCol('to')] = String(to || '');
  row[_lbNqCol('text')] = String(text || '');
  row[_lbNqCol('purpose')] = String(purpose || 'other');
  row[_lbNqCol('ctx_json')] = JSON.stringify(c);
  row[_lbNqCol('state')] = state;
  row[_lbNqCol('attempts')] = 0;
  row[_lbNqCol('next_at')] = (state === 'pending') ? now + LB_NQ.RETRY_AFTER_MIN[0] * 60000 : '';
  row[_lbNqCol('last_code')] = String(r && r.code);
  row[_lbNqCol('last_detail')] = ((r && r.uncertain) ? 'delivery_unknown: ' : '') + String((r && r.body) || '').slice(0, 200);
  row[_lbNqCol('email_attempts')] = 0;
  _lbNqAppendRow(row);
}

// 送らずに積む（設計36 改訂2-1・3-3）。キャンセルの要求の中で、時間の予算を超えた残りの宛先だけに使う。
//   ★_lbPush を呼んだ通知をここで積まない（失敗の積み込みは _lbPush → _lbNqOnFail に任せる＝二重に積まない）
//   ★例外は握る（キャンセルの応答を壊さない）。積めなければ非常用の記録へ
//   積む行：attempts=0・next_at=いま+10分・state=pending（ctx が揃っていれば。揃わなければ alert）・last_code=DEFERRED
//   送り直しの判定（I17）は送る直前に台帳を見る＝取消の状態のまま・開始前のときだけ送られる
//   opt（任意・設計45b の引き渡しだけが渡す）：{ id, alert, code, detail }
//     id … 行の id（'D'+待ちの id＝重複を見分ける鍵）／alert … 送らずオーナーへ（送ったか分からない）／code・detail … last_code・last_detail
function _lbNqDefer(to, text, purpose, ctx, opt) {
  try {
    if (!to) return false;                         // LINE 未連携＝送る先が無い（_lbPush の NO_TO と同じ扱い）
    var pol = _lbNqPolicy(purpose);
    if (pol === 'none') return false;
    var o = opt || {};
    var c = ctx || {};
    var hasCtx = !!(c.resId && c.customerId && _lbIsFiniteNum(Number(c.startMs)));
    if (String(purpose || '').indexOf('change_') === 0 && !c.oldResId) hasCtx = false;
    var state = (pol === 'single' && hasCtx && o.alert !== true) ? 'pending' : 'alert';
    var now = Date.now();
    var row = [];
    for (var i = 0; i < LB_NQ.HEAD.length; i++) row.push('');
    row[_lbNqCol('id')] = (typeof o.id === 'string' && o.id) ? o.id : ('N' + Utilities.getUuid());
    row[_lbNqCol('created_at')] = now;
    row[_lbNqCol('token_key')] = 'msg';
    row[_lbNqCol('to')] = String(to);
    row[_lbNqCol('text')] = String(text || '');
    row[_lbNqCol('purpose')] = String(purpose || 'other');
    row[_lbNqCol('ctx_json')] = JSON.stringify(c);
    row[_lbNqCol('state')] = state;
    row[_lbNqCol('attempts')] = 0;
    row[_lbNqCol('next_at')] = (state === 'pending') ? now + LB_NQ.RETRY_AFTER_MIN[0] * 60000 : '';
    row[_lbNqCol('last_code')] = (typeof o.code === 'string' && o.code) ? o.code : 'DEFERRED';
    row[_lbNqCol('last_detail')] = (typeof o.detail === 'string' && o.detail) ? o.detail : 'not_sent: CANCEL_TIME_BUDGET';
    row[_lbNqCol('email_attempts')] = 0;
    _lbNqAppendRow(row);
    return true;
  } catch (e) { _lbNqEmergency(purpose, 'DEFERRED', e); return false; }
}

// 体験予約のスタッフ通知（旧トークン・コード.js）など、送り直さずオーナーへ知らせるだけのもの
function _lbNqRecordAlert(purpose, tokenKey, to, text, code, body) {
  try {
    var row = [];
    for (var i = 0; i < LB_NQ.HEAD.length; i++) row.push('');
    row[_lbNqCol('id')] = 'N' + Utilities.getUuid();
    row[_lbNqCol('created_at')] = Date.now();
    row[_lbNqCol('token_key')] = String(tokenKey || '');
    row[_lbNqCol('to')] = String(to || '');
    row[_lbNqCol('text')] = String(text || '');
    row[_lbNqCol('purpose')] = String(purpose || 'other');
    row[_lbNqCol('ctx_json')] = '{}';
    row[_lbNqCol('state')] = 'alert';
    row[_lbNqCol('attempts')] = 0;
    row[_lbNqCol('last_code')] = String(code);
    row[_lbNqCol('last_detail')] = String(body || '').slice(0, 200);
    row[_lbNqCol('email_attempts')] = 0;
    _lbNqAppendRow(row);
  } catch (e) { _lbNqEmergency(purpose, code, e); }
}

function _lbNqAppendRow(row) {
  var sh = _lbSs().getSheetByName(LB_NQ.SHEET);
  if (!sh) throw new Error('NO_QUEUE_SHEET');   // tick が作る。まだ無い＝反映直後の10分以内
  sh.appendRow(row);
}

// ★キューに書けなかったことを、**スプレッドシートとは別の媒体**に残す。
//   booking_metrics に書くだけだと、同じ原因（権限・障害）で一緒に書けず、完全に無言になる。
//   氏名・本文・LINE ID は入れない。
function _lbNqEmergency(purpose, code, err) {
  try {
    Logger.log('🔴 通知のキューに書けません（' + String(purpose) + '/' + String(code) + '）: ' + String((err && err.message) || err));
    var p = PropertiesService.getScriptProperties();
    var cur = String(p.getProperty(LB_NQ.FAIL_PROP) || '');
    var n = Number(cur.split('|')[0]) || 0;
    p.setProperty(LB_NQ.FAIL_PROP, [n + 1, Date.now(), String(purpose || '?').slice(0, 40), String(code).slice(0, 20)].join('|'));
  } catch (e2) { Logger.log('非常用記録にも書けません: ' + e2.message); }
}

function _lbNqSheet(create) {
  var ss = _lbSs();
  var sh = ss.getSheetByName(LB_NQ.SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(LB_NQ.SHEET);
    sh.getRange(1, 1, 1, LB_NQ.HEAD.length).setValues([LB_NQ.HEAD]);
  }
  return sh;
}

function _lbNqReadResv() {
  try {
    var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
    if (!sh) return null;
    var last = sh.getLastRow();
    if (last < 2) return [];
    return sh.getRange(2, 1, last - 1, 11).getValues();
  } catch (e) { Logger.log('[notify-retry] 台帳が読めません: ' + e.message); return null; }
}

// 予約IDで台帳の行を引く。★備考(I列)は取消・変更のあと「予約ID|無料取消」等になるので '|' の前で比べる
function _lbNqFindResv(vals, resId) {
  var hits = [], id = String(resId || '');
  if (!id) return hits;
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][8] || '').split('|')[0] === id) hits.push(vals[i]);
  }
  return hits;
}

function _lbNqSameStart(v, startMs) {
  var d = _lbParseResvDate(v);
  return !!d && Math.abs(d.getTime() - Number(startMs)) < 60000;
}

// 送る前の確認（設計17 §2）。返り値 { ok } か { ok:false, state:'stale'|'alert', why }
//   stale … 送るべきでなくなった（取消・変更済み・開始時刻を過ぎた）。オーナーにも知らせない
//   alert … 判定できない。送らずにオーナーへ
function _lbNqValidate(purpose, ctx, vals, now) {
  var p = String(purpose || '');
  var c = ctx || {};
  if (_lbNqPolicy(p) !== 'single' || !c.resId || !c.customerId) return { ok: false, state: 'alert', why: 'NO_CTX' };
  var startMs = Number(c.startMs);
  if (!_lbIsFiniteNum(startMs)) return { ok: false, state: 'alert', why: 'NO_START' };
  if (!(startMs > now)) return { ok: false, state: 'stale', why: 'PAST' };
  if (!vals) return { ok: false, state: 'alert', why: 'NO_LEDGER' };
  var hits = _lbNqFindResv(vals, c.resId);
  if (hits.length !== 1) return { ok: false, state: 'alert', why: hits.length ? 'AMBIGUOUS' : 'NOT_FOUND' };
  var r = hits[0], st = String(r[6] || '');
  if (String(r[2]) !== String(c.customerId)) return { ok: false, state: 'alert', why: 'OTHER_CUSTOMER' };
  if (p.indexOf('booking_') === 0 || p === 'reminder_customer') {
    return (st === 'confirmed' && _lbNqSameStart(r[0], startMs)) ? { ok: true } : { ok: false, state: 'stale', why: 'NOT_CONFIRMED' };
  }
  if (p.indexOf('change_') === 0) {
    if (!(st === 'confirmed' && _lbNqSameStart(r[0], startMs))) return { ok: false, state: 'stale', why: 'NEW_NOT_CONFIRMED' };
    var old = _lbNqFindResv(vals, c.oldResId);
    if (old.length !== 1) return { ok: false, state: 'alert', why: old.length ? 'OLD_AMBIGUOUS' : 'OLD_NOT_FOUND' };
    return (String(old[0][6]) === 'changed') ? { ok: true } : { ok: false, state: 'stale', why: 'OLD_NOT_CHANGED' };
  }
  if (p.indexOf('cancel_') === 0) {
    if (st !== 'cancelled' && st !== 'consumed') return { ok: false, state: 'stale', why: 'NOT_CANCELLED' };
    //   ★同じ会員が同じ時刻を取り直していたら、遅れて届く「キャンセル」は今の予約まで取り消したと誤解させる
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][2]) === String(c.customerId) && String(vals[i][6]) === 'confirmed' && _lbNqSameStart(vals[i][0], startMs)) {
        return { ok: false, state: 'stale', why: 'REBOOKED' };
      }
    }
    return { ok: true };
  }
  return { ok: false, state: 'alert', why: 'UNKNOWN_PURPOSE' };
}

// 送り直し（warmupCache の末尾から呼ぶ。新しいトリガーは作らない）。
//   startedAtMs … warmupCache が始まった時刻（数値だけ受け付ける。トリガーのイベントを渡さない）
//
//   ★ScriptLock は「取り分け」の短い区間だけ（tryLock(0)＝取れなければこの回は何もしない）。
//     予約・取消・変更は同じ ScriptLock を10秒待つので、LINEへの送信中に握ると予約が失敗する。
//   ★取り分けた行には lease_id を書く。書き戻しは「lease_id が自分の行だけ」。
//     lease の期限（5分）内は他の実行がその行を触らないので、書き戻しにロックは要らない。
function lbNotifyRetryTick(startedAtMs) {
  var t0 = Date.now();
  var props = PropertiesService.getScriptProperties();
  try { props.setProperty(LB_NQ.STARTED_PROP, String(t0)); } catch (eP) {}
  if (typeof startedAtMs === 'number' && isFinite(startedAtMs) && t0 - startedAtMs > LB_NQ.TICK_MAX_START_MS) {
    Logger.log('[notify-retry] warmupCache に時間がかかったので、今回は送り直さない');
    return { ok: false, code: 'LATE' };
  }
  var out = { ok: true, sent: 0, retry: 0, stale: 0, alert: 0, mailed: 0, recovered: 0, purged: 0 };
  try {
    var leaseId = Utilities.getUuid();
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(LB_NQ.CLAIM_LOCK_WAIT_MS)) {
      try { props.setProperty(LB_NQ.LOCKMISS_PROP, String(Date.now())); } catch (eL) {}
      return { ok: false, code: 'LOCK_MISS' };
    }
    var sh, w = LB_NQ.HEAD.length, claimed = [], alerts = [];
    try {
      sh = _lbNqSheet(true);
      var last = sh.getLastRow();
      if (last >= 2) {
        var vals = sh.getRange(2, 1, last - 1, w).getValues();
        var now = Date.now(), anyChanged = false;
        //   ★止めたときは「送らずにオーナーへ」に倒す（待たせたまま誰にも知らせない、にしない）
        var retryOff = String(props.getProperty(LB_NQ.ON_PROP) || '') === '0';
        for (var i = 0; i < vals.length; i++) {
          var row = vals[i], st = String(row[_lbNqCol('state')] || ''), changed = false;
          var lu = Number(row[_lbNqCol('lease_until')]) || 0;
          //   途中で止まった実行の後始末：期限切れの取り分けを元に戻す
          if ((st === 'sending' || st === 'alerting') && lu && lu < now) {
            st = (st === 'sending') ? 'pending' : 'alert';
            row[_lbNqCol('state')] = st; row[_lbNqCol('lease_id')] = ''; row[_lbNqCol('lease_until')] = '';
            changed = true; out.recovered++;
          }
          //   ★終わった行の本文を30日で空にする（設計36・オーナー決定 2026-11-06）。行は消さない（番号がずれない）。
          //     取り分けと同じロック・同じ1回の書き込みに相乗りする（シートの往復を増やさない）
          if (out.purged < LB_NQ.TEXT_PURGE_MAX && (st === 'sent' || st === 'stale' || st === 'closed') && String(row[_lbNqCol('text')] || '') !== '') {
            var doneAt = Math.max(Number(row[_lbNqCol('created_at')]) || 0, Number(row[_lbNqCol('alerted_at')]) || 0);
            if (doneAt && now - doneAt > LB_NQ.TEXT_KEEP_DAYS * 86400000) { row[_lbNqCol('text')] = ''; changed = true; out.purged++; }
          }
          if (st === 'pending' && retryOff) {
            st = 'alert'; row[_lbNqCol('state')] = 'alert'; row[_lbNqCol('last_detail')] = 'not_sent: RETRY_OFF / ' + String(row[_lbNqCol('last_detail')] || '');
            changed = true;
          }
          if (st === 'pending' && claimed.length < LB_NQ.CLAIM_MAX && (Number(row[_lbNqCol('next_at')]) || 0) <= now) {
            row[_lbNqCol('state')] = 'sending'; row[_lbNqCol('lease_id')] = leaseId; row[_lbNqCol('lease_until')] = now + LB_NQ.LEASE_MS;
            claimed.push({ rowNum: i + 2, row: row }); changed = true;
          } else if (st === 'alert' && alerts.length < LB_NQ.ALERT_MAX) {
            row[_lbNqCol('state')] = 'alerting'; row[_lbNqCol('lease_id')] = leaseId; row[_lbNqCol('lease_until')] = now + LB_NQ.LEASE_MS;
            alerts.push({ rowNum: i + 2, row: row }); changed = true;
          }
          if (changed) anyChanged = true;
        }
        //   ★ロックの中のシート往復は「読み1回・書き1回」（関門②）。行ごとに書くと予約の10秒待ちを超えうる
        if (anyChanged) sh.getRange(2, 1, vals.length, w).setValues(vals);
      }
    } finally { lock.releaseLock(); }

    // ---- 送り直し（ロックの外） ----
    var resv = null, resvRead = false;
    for (var k = 0; k < claimed.length; k++) {
      var cr = claimed[k].row;
      var purpose = String(cr[_lbNqCol('purpose')] || '');
      var ctx = {}; try { ctx = JSON.parse(String(cr[_lbNqCol('ctx_json')] || '{}')) || {}; } catch (eJ) { ctx = {}; }
      var attempts = Number(cr[_lbNqCol('attempts')]) || 0;
      if (Date.now() - t0 > LB_NQ.TICK_BUDGET_MS) {   // 時間切れ：送らずに戻す
        cr[_lbNqCol('state')] = 'pending'; out.retry++;
      } else {
        if (!resvRead) { resv = _lbNqReadResv(); resvRead = true; }
        var v = _lbNqValidate(purpose, ctx, resv, Date.now());
        if (!v.ok) {
          cr[_lbNqCol('state')] = v.state; cr[_lbNqCol('last_detail')] = 'not_sent: ' + v.why;
          if (v.state === 'stale') out.stale++; else out.alert++;
        } else {
          var r = _lbPushOnce(String(cr[_lbNqCol('to')]), String(cr[_lbNqCol('text')]), { purpose: purpose, noInlineRetry: true });
          attempts++;
          cr[_lbNqCol('attempts')] = attempts;
          cr[_lbNqCol('last_code')] = String(r.code);
          cr[_lbNqCol('last_detail')] = (r.uncertain ? 'delivery_unknown: ' : '') + String(r.body || '').slice(0, 200);
          if (r.ok) { cr[_lbNqCol('state')] = 'sent'; out.sent++; }
          else if (_lbNqRetryable(r) && attempts < LB_NQ.MAX_ATTEMPTS) {
            cr[_lbNqCol('state')] = 'pending'; cr[_lbNqCol('next_at')] = Date.now() + LB_NQ.RETRY_AFTER_MIN[attempts] * 60000; out.retry++;
          } else { cr[_lbNqCol('state')] = 'alert'; out.alert++; }
        }
      }
      cr[_lbNqCol('lease_id')] = ''; cr[_lbNqCol('lease_until')] = '';
    }
    _lbNqWriteBack(sh, leaseId, claimed);   // ★全行まとめて1回のロックで

    // ---- オーナーへまとめて1通（ロックの外） ----
    if (alerts.length) {
      var mail = _lbNqMailAlerts(alerts);
      for (var a = 0; a < alerts.length; a++) {
        var ar = alerts[a].row;
        if (mail.ok) { ar[_lbNqCol('state')] = 'closed'; ar[_lbNqCol('alerted_at')] = Date.now(); }
        else {
          ar[_lbNqCol('state')] = 'alert';
          ar[_lbNqCol('email_attempts')] = (Number(ar[_lbNqCol('email_attempts')]) || 0) + 1;
          ar[_lbNqCol('last_email_error')] = String(mail.error || '').slice(0, 200);
        }
        ar[_lbNqCol('lease_id')] = ''; ar[_lbNqCol('lease_until')] = '';
      }
      _lbNqWriteBack(sh, leaseId, alerts);
      if (mail.ok) out.mailed = alerts.length;
    }
    try { props.setProperty(LB_NQ.COMPLETED_PROP, String(Date.now())); } catch (eC) {}
    if (claimed.length || alerts.length || out.recovered || out.purged) Logger.log('[notify-retry] ' + JSON.stringify(out));
    return out;
  } catch (e) {
    Logger.log('[notify-retry] 例外: ' + e.message);
    try { props.setProperty(LB_NQ.ERROR_PROP, Date.now() + '|' + String(e.message).slice(0, 150)); } catch (eE) {}
    return { ok: false, code: 'EXCEPTION', detail: String(e.message) };
  }
}

// lease_id が自分のときだけ書き戻す（期限切れで他の実行に回収されていたら触らない）。
//   ★「読む→確かめる→書く」をロックの中で行う（関門②・2026-10-13）。
//     ロック無しだと、確かめた直後に期限が切れて別の実行が回収し、その印を古い行で上書きしうる。
//     ロックを持つのはシートの読み書きの一瞬だけ（LINE・メールの通信中は持たない）。
//   ★全行をまとめて**1回のロック**で書く（関門②）。行ごとに待つと、待ちが行数ぶん積み上がる。
//     待つのは最大5秒×1回。待たない（tryLock(0)）にしないのは、予約がたまたまロックを持っていた瞬間に
//     書き戻せず、5分後に回収されて**送信済みの通知をもう一度送る**（顧客に2通届く）ため。
//   ★取れなければ書き戻さない。行は sending のまま残り、期限（5分）のあと回収される。
//     そのとき送信済みなら二重に届きうる（設計17 §7：絶対に防げるとは言わない）。
function _lbNqWriteBack(sh, leaseId, items) {
  if (!items || !items.length) return 0;
  var w = LB_NQ.HEAD.length;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) { Logger.log('[notify-retry] 書き戻しでロックが取れない（' + items.length + '行は期限後に回収）'); return 0; }
  var n = 0;
  try {
    //   ★対象の最小行〜最大行を1回で読み、メモリ上で lease_id を確かめて差し替え、1回で書く（関門②）。
    //     範囲の途中にある他の行も、同じロックの中で読んだ値をそのまま書き戻すだけなので変わらない。
    //     新しく積まれる行は末尾への追記なので、この範囲には入らない。
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < items.length; i++) { lo = Math.min(lo, items[i].rowNum); hi = Math.max(hi, items[i].rowNum); }
    var block = sh.getRange(lo, 1, hi - lo + 1, w).getValues();
    for (var j = 0; j < items.length; j++) {
      var off = items[j].rowNum - lo;
      if (String(block[off][_lbNqCol('lease_id')]) !== String(leaseId)) {
        Logger.log('[notify-retry] 行' + items[j].rowNum + 'は他の実行に回収済み。書き戻さない');
        continue;
      }
      block[off] = items[j].row;
      n++;
    }
    if (n) sh.getRange(lo, 1, hi - lo + 1, w).setValues(block);
  } finally { lock.releaseLock(); }
  return n;
}

// ============================================================
// 設計45b（M3）予約・取消の LINE 通知を応答の後ろへ回す（2026-11-16・ops/design/45-write-latency-defer.md の 45b）
//   スイッチ LB_NOTIFY_DEFER（'1' のときだけ・LB_EDGE_DEFER とは別＝片方だけ戻せる）。オフなら今と同じ。
//   ・応答の前：文面は今と同じ場所・順序で作る（残数・日時は書き込みの時点で固定）。_lbPush の呼び出しだけを保留する
//   ・待ち LB_NOTIFY_PENDING に入れてから edgeAfterWrite（一回限りトリガー）。作れなければ取り戻して今の _lbPush
//   ・送る側：_lbCalSyncAfterWrite（年齢0）・lbCalSyncTick（90秒）・warmupCache（5分）・日次点検（30分超の引き渡しだけ）。新しいトリガー0本
//   ★I80：取り分け（ScriptLock の中で li/lu）をした1つの実行だけが送り、試みたら消す（失敗は _lbPush が notify_retry に1回積む）。
//     期限切れの取り分けは送らず notify_retry の alert、30分超は pending で引き渡す（id 'D'+待ちの id・重複は追記しない）
//   ★待ちには LINE ID と本文（氏名・ひとことを含みうる）が入る＝送る試みで消す・最長およそ1日。ログ・点検・作業依頼には数だけ
// ============================================================
var LB_NOTIFY_DEFER = {
  ON_PROP: 'LB_NOTIFY_DEFER',
  PENDING_PROP: 'LB_NOTIFY_PENDING',
  PENDING_BAD_PROP: 'LB_NOTIFY_PENDING_BAD',   // '時刻|長さ'（中身は写さない）
  COUNT_PROP: 'LB_NOTIFY_DEFER_COUNT',         // { 'yyyy-MM-dd': {held,…,maxAgeMs} } 直近3日
  COUNT_BAD_PROP: 'LB_NOTIFY_DEFER_COUNT_BAD',
  MAX_ITEMS: 16, MAX_BYTES: 8000,              // 1つの Property の上限 9KB（UTF-8）
  REQ_LOCK_MS: 3000,                           // 要求の中で待つ上限（取れなければ今の経路）
  BG_LOCK_MS: 10000,                           // 送る側の取り分け
  WRITEBACK_LOCK_MS: 5000,                     // 送った後に消す・取り分けを戻す（取れなければ期限後に：送る試みの印があれば alert・無ければ普通に送る）
  MARK_LOCK_MS: 4000,                          // 送る直前に「送る試みの印 a=1」を立てる（取れなければその回は送らない）
  LEASE_MS: 5 * 60000,
  CLAIM_MAX: 10, HANDOVER_MAX: 5,
  BUDGET_MS: 30000,
  TICK_MIN_AGE_MS: 90000, WARM_MIN_AGE_MS: 300000,
  HANDOVER_AGE_MS: 30 * 60000,                 // これより古いものは送らず notify_retry（送る前に台帳を確かめる I17）へ
  BAD_CLEAR_MS: 86400000,                      // 壊れた値はこの後に日次点検が中身を出さずに消す
  FLUSH_POLL_MS: 250, FLUSH_WAIT_MAX_MS: 2000, FLUSH_MARGIN_MS: 2000,
  DUP_SCAN_ROWS: 200,                          // 引き渡しの重複を探す notify_retry の末尾の行数
  KEEP_DAYS: 3
};
//   後ろへ回す操作（handleLineGet の action）。ここに無い操作・要求の外（トリガー等）は今のまま送る
var LB_NOTIFY_DEFER_OPS = { line_makeReservationLine: 1, line_makeReservationLineProxy: 1, line_makeTransferReservation: 1,
                            line_cancelReservation: 1, line_ownerFreeCancel: 1 };
var LB_NOTIFY_DEFER_KINDS = ['held', 'inline_noTrigger', 'inline_pendFail', 'inline_throw', 'sentAfter', 'sentTick', 'sentWarm',
                             'sendFail', 'leaseLost', 'handover', 'staleDropped', 'flushTimeout', 'badCleared', 'reclaimLeft', 'sendMsSum', 'sendN'];
var LB_NOTIFY_DEFER_MAXES = ['maxAgeMs', 'sendMsMax', 'lockMsMax'];

function _lbNotifyDeferOn() {
  try { return String(PropertiesService.getScriptProperties().getProperty(LB_NOTIFY_DEFER.ON_PROP) || '') === '1'; } catch (e) { return false; }
}

// 要求の入口。対象の操作で、スイッチがオンで、一回限りトリガーを作れる設定のときだけ保留を始める
function _lbNotifyHoldStart(action) {
  _LB_NOTIFY_HOLD = null; _LB_NOTIFY_PERSISTED = null; _LB_CAL_SCHEDULED = false;
  if (!LB_NOTIFY_DEFER_OPS[String(action || '')]) return;
  try { if (_lbNotifyDeferOn() && _calsyncAutoOn() === true) _LB_NOTIFY_HOLD = []; } catch (e) { _LB_NOTIFY_HOLD = null; }
}

function _lbNotifyHolding() { return typeof _LB_NOTIFY_HOLD !== 'undefined' && Object.prototype.toString.call(_LB_NOTIFY_HOLD) === '[object Array]'; }

// 保留できるなら完成した文を保留し 'held'、それ以外は今の _lbPush（引数もそのまま）
function _lbPushOrHold(to, text, purpose, ctx, opts) {
  if (to && _lbNotifyHolding()) {
    var c = ctx || {};
    _LB_NOTIFY_HOLD.push({ to: String(to), text: String(text), p: String(purpose || ''),
      c: { resId: String(c.resId || ''), customerId: String(c.customerId || ''), startMs: Number(c.startMs) },
      nr: (opts && opts.noInlineRetry) ? 1 : 0, at: Date.now() });
    return 'held';
  }
  return _lbPush(to, text, purpose, ctx, opts);
}

// UTF-8 のバイト数（純粋）
function _lbUtf8Len(s) {
  s = String(s == null ? '' : s);
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// 待ちを読む（純粋）。[] ／ null（壊れている）
function _lbNdParse(raw) {
  if (raw == null || raw === '') return [];
  try {
    var a = JSON.parse(String(raw));
    if (Object.prototype.toString.call(a) !== '[object Array]') return null;
    for (var i = 0; i < a.length; i++) {
      var it = a[i];
      if (!it || typeof it !== 'object') return null;
      if (typeof it.id !== 'string' || !it.id) return null;
      if (!(typeof it.at === 'number' && it.at > 0)) return null;
      if (typeof it.to !== 'string' || typeof it.text !== 'string' || typeof it.p !== 'string') return null;
      if (!it.c || typeof it.c !== 'object') return null;
      if (typeof it.li !== 'string' || !(typeof it.lu === 'number' && it.lu >= 0)) return null;
      if (it.nr !== 0 && it.nr !== 1) return null;
      if (it.a !== undefined && it.a !== 0 && it.a !== 1) return null;   // 送る試みの印（関門② 中）
    }
    return a;
  } catch (e) { return null; }
}

// 壊れていた印（時刻と長さだけ・中身は写さない）。既に立っていれば最初の時刻を残す
function _lbNdMarkBad(p, raw) {
  try { if (!p.getProperty(LB_NOTIFY_DEFER.PENDING_BAD_PROP)) p.setProperty(LB_NOTIFY_DEFER.PENDING_BAD_PROP, Date.now() + '|' + String(raw == null ? '' : raw).length); } catch (e) {}
}

// 記録（数とミリ秒だけ）。inc＝足す数、mx＝最大を取る欄。★ロックを取らない＝同時の回の片方が落ち得る（標本）
function _lbNdCount(inc, mx) {
  try {
    var p = PropertiesService.getScriptProperties();
    var rec = _lbEdgeDeferParse(p.getProperty(LB_NOTIFY_DEFER.COUNT_PROP));
    if (rec === null) { try { p.setProperty(LB_NOTIFY_DEFER.COUNT_BAD_PROP, String(Date.now())); } catch (eB) {} rec = {}; }
    var key = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    var day = rec[key] || {};
    var k;
    for (k in (inc || {})) if (inc.hasOwnProperty(k) && LB_NOTIFY_DEFER_KINDS.indexOf(k) >= 0 && typeof inc[k] === 'number' && isFinite(inc[k]) && inc[k] > 0) day[k] = Number(day[k] || 0) + Math.round(inc[k]);
    for (k in (mx || {})) if (mx.hasOwnProperty(k) && LB_NOTIFY_DEFER_MAXES.indexOf(k) >= 0 && typeof mx[k] === 'number' && isFinite(mx[k]) && mx[k] >= 0) day[k] = Math.max(Number(day[k] || 0), Math.round(mx[k]));
    rec[key] = day;
    var keys = []; for (var d in rec) if (/^\d{4}-\d{2}-\d{2}$/.test(d)) keys.push(d); else delete rec[d];
    keys.sort(); keys.reverse();
    for (var i = LB_NOTIFY_DEFER.KEEP_DAYS; i < keys.length; i++) delete rec[keys[i]];
    p.setProperty(LB_NOTIFY_DEFER.COUNT_PROP, JSON.stringify(rec));
  } catch (e) { /* 記録の失敗で通知を止めない */ }
}

// 書き込みが返った後・edgeAfterWrite の前：保留を待ちに入れる（トリガーを作る前に入れる＝先に動いたトリガーが空振りしない）
function _lbNotifyHoldPersist() {
  var h = _LB_NOTIFY_HOLD;
  if (!_lbNotifyHolding() || !h.length) return;
  try {
    var items = [], ids = [];
    for (var i = 0; i < h.length; i++) {
      var id = 'q' + Utilities.getUuid();
      items.push({ id: id, at: h[i].at, to: h[i].to, text: h[i].text, p: h[i].p, c: h[i].c, nr: h[i].nr, li: '', lu: 0 });
      ids.push(id);
    }
    var lockMs = 0;
    var r = _lbDwLocked(function () {
      var tl = Date.now();
      try {
        var p = PropertiesService.getScriptProperties();
        var raw = p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP);
        var q = _lbNdParse(raw);
        if (q === null) { _lbNdMarkBad(p, raw); return 'BAD'; }   // ★書き換えない
        if (q.length + items.length > LB_NOTIFY_DEFER.MAX_ITEMS) return 'FULL';
        var s = JSON.stringify(q.concat(items));
        if (_lbUtf8Len(s) > LB_NOTIFY_DEFER.MAX_BYTES) return 'FULL';
        p.setProperty(LB_NOTIFY_DEFER.PENDING_PROP, s);
        return 'OK';
      } finally { lockMs = Date.now() - tl; }
    }, LB_NOTIFY_DEFER.REQ_LOCK_MS);
    _lbNdCount({}, { lockMsMax: lockMs });
    if (r === 'OK') _LB_NOTIFY_PERSISTED = ids;
  } catch (e) { _LB_NOTIFY_PERSISTED = null; }
  if (typeof _lbWpMark === 'function') _lbWpMark('notifyQ');
}

// 応答の前の片付け。normal=false は振り分けが例外を投げたとき
function _lbNotifyHoldSettle(normal) {
  var h = _LB_NOTIFY_HOLD, ids = _LB_NOTIFY_PERSISTED;
  _LB_NOTIFY_HOLD = null; _LB_NOTIFY_PERSISTED = null;
  if (Object.prototype.toString.call(h) !== '[object Array]' || !h.length) return;
  try {
    if (ids && ids.length) {
      if (normal && _LB_CAL_SCHEDULED === true) {
        _lbNdCount({ held: h.length }, {});
        if (typeof _lbWpMark === 'function') _lbWpMark('notifyQ');
        return;
      }
      //   ★トリガーを作れなかった：自分が入れた項目だけ待ちから取り出して、今の経路（_lbPush）で送る（関門② 3周目 中）。
      //     取り出した後は今と同じ意味（印もリースも使わない）。別の実行が取り分け中の分はその実行が送る。
      //     取り出せなかった（ロック）分は待ちに残り、5分ごとの受け皿が送る（遅れるが落ちない）
      var got = _lbNdReclaim(ids), sentN = 0;
      if (got) {
        for (var g = 0; g < got.length; g++) {
          try { _lbPush(got[g].to, got[g].text, got[g].p, got[g].c, got[g].nr ? { noInlineRetry: true } : undefined); } catch (eG) {}
          sentN++;
        }
      }
      _lbNdCount(got ? { inline_noTrigger: sentN } : { reclaimLeft: ids.length }, {});
      if (typeof _lbWpMark === 'function') _lbWpMark('notify');
      return;
    }
  } catch (eR) { return; }   // 取り戻しの途中の例外：待ちに残った分は送る側が拾う
  //   待ちに入れられなかった：メモリの保留を今の _lbPush で送る（同じ文・同じ引数）
  var n = 0;
  for (var i = 0; i < h.length; i++) {
    try { _lbPush(h[i].to, h[i].text, h[i].p, h[i].c, h[i].nr ? { noInlineRetry: true } : undefined); } catch (eP) {}
    n++;
  }
  var inc = {}; inc[normal ? 'inline_pendFail' : 'inline_throw'] = n;
  _lbNdCount(inc, {});
  if (typeof _lbWpMark === 'function') _lbWpMark('notify');
}

// 取り分けた項目を消す（id と取り分けの印が自分のものだけ）。実際に消した id の配列（ロックが取れない・壊れている＝null）
function _lbNdRemove(idList, leaseId) {
  var r = _lbDwLocked(function () {
    var p = PropertiesService.getScriptProperties();
    var raw = p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP);
    var q = _lbNdParse(raw);
    if (q === null) { _lbNdMarkBad(p, raw); return null; }
    var keep = [], gone = [];
    for (var i = 0; i < q.length; i++) {
      if (idList.indexOf(q[i].id) >= 0 && q[i].li === leaseId) { gone.push(q[i].id); continue; }
      keep.push(q[i]);
    }
    if (gone.length) p.setProperty(LB_NOTIFY_DEFER.PENDING_PROP, JSON.stringify(keep));
    return gone;
  }, LB_NOTIFY_DEFER.WRITEBACK_LOCK_MS);
  return (Object.prototype.toString.call(r) === '[object Array]') ? r : null;
}

// 取り戻し（要求の中・トリガーを作れなかったとき）：自分が入れた id のうち、取り分けられていないものを待ちから取り出して返す。
//   ロックが取れない・壊れている＝null（待ちに残す）
function _lbNdReclaim(ids) {
  var r = _lbDwLocked(function () {
    var p = PropertiesService.getScriptProperties();
    var raw = p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP);
    var q = _lbNdParse(raw);
    if (q === null) { _lbNdMarkBad(p, raw); return null; }
    var keep = [], got = [];
    for (var i = 0; i < q.length; i++) {
      if (ids.indexOf(q[i].id) >= 0 && !q[i].li) got.push(q[i]);   // 取り分けられていたら触らない（その実行が送る）
      else keep.push(q[i]);
    }
    if (got.length) p.setProperty(LB_NOTIFY_DEFER.PENDING_PROP, JSON.stringify(keep));
    return got;
  }, LB_NOTIFY_DEFER.REQ_LOCK_MS);
  return (Object.prototype.toString.call(r) === '[object Array]') ? r : null;
}

// 送る直前の印（a=1＝送ったか分からない側）。取り分けが自分のものだけ。立てられたら true
function _lbNdMarkAttempt(id, leaseId) {
  return _lbDwLocked(function () {
    var p = PropertiesService.getScriptProperties();
    var q = _lbNdParse(p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP));
    if (q === null) return false;
    for (var i = 0; i < q.length; i++) {
      if (q[i].id === id && q[i].li === leaseId) { q[i].a = 1; p.setProperty(LB_NOTIFY_DEFER.PENDING_PROP, JSON.stringify(q)); return true; }
    }
    return false;
  }, LB_NOTIFY_DEFER.MARK_LOCK_MS) === true;
}

// 取り分けを戻す（送らなかった項目）
function _lbNdRelease(idList, leaseId) {
  if (!idList.length) return;
  _lbDwLocked(function () {
    var p = PropertiesService.getScriptProperties();
    var q = _lbNdParse(p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP));
    if (q === null) return false;
    var n = 0;
    for (var i = 0; i < q.length; i++) if (idList.indexOf(q[i].id) >= 0 && q[i].li === leaseId) { q[i].li = ''; q[i].lu = 0; n++; }
    if (n) p.setProperty(LB_NOTIFY_DEFER.PENDING_PROP, JSON.stringify(q));
    return true;
  }, LB_NOTIFY_DEFER.WRITEBACK_LOCK_MS);
}

// notify_retry へ引き渡す（★ロックの外。取り分けの期限の間は他の実行が触らない）。行の id は 'D'+待ちの id。
//   末尾の行に同じ id があれば追記しない（途中で死んだ回の重複を作らない）。引き渡せた（既にある）なら true
function _lbNdHandover(it, alert) {
  var sh = _lbSs().getSheetByName(LB_NQ.SHEET);
  if (!sh) return false;
  var rid = 'D' + it.id;
  var last = sh.getLastRow();
  if (last >= 2) {
    var n = Math.min(LB_NOTIFY_DEFER.DUP_SCAN_ROWS, last - 1);
    var col = sh.getRange(last - n + 1, 1, n, 1).getValues();
    for (var i = 0; i < col.length; i++) if (String(col[i][0]) === rid) return true;
  }
  return _lbNqDefer(it.to, it.text, it.p, it.c, alert
    ? { id: rid, alert: true, code: 'DEFER_LEASE_LOST', detail: 'delivery_unknown: DEFER_LEASE_LOST' }
    : { id: rid, code: 'DEFER_LATE', detail: 'not_sent: DEFER_LATE' }) === true;
}

// 待ちを送る本体（裏の実行：AFTER・TICK・WARM・DAILY が通る）。pick(it, now) が真の項目を送る
//   ★取り分けだけが排他（ロックの中は Property の読み書きだけ）。LINE の通信・引き渡しはロックの外。1通ごとに消す
function _lbNotifyDeferRun(who, pick, budgetMs) {
  var t0 = Date.now(), out = { sent: 0, failed: 0, lost: 0, handed: 0 };
  var leaseId = Utilities.getUuid(), claimed = [], lost = [], hand = [], lockMs = 0;
  var r = _lbDwLocked(function () {
    var tl = Date.now();
    try {
      var p = PropertiesService.getScriptProperties();
      var raw = p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP);
      var q = _lbNdParse(raw);
      if (q === null) { _lbNdMarkBad(p, raw); return 'BAD'; }
      if (!q.length) return 'EMPTY';
      var now = Date.now(), changed = false;
      for (var i = 0; i < q.length; i++) {
        var it = q[i];
        if (it.li && it.lu > now) continue;                       // 別の実行が取り分け中
        var take = function (list) { it.li = leaseId; it.lu = now + LB_NOTIFY_DEFER.LEASE_MS; list.push(it); changed = true; };
        //   期限切れの取り分け：送る試みの印（a=1）があれば送ったか分からない＝送らず alert。
        //   印が無ければ送っていないと確定している（予算切れ・印を立てる前に止まった・戻せなかった）＝普通の項目に戻す（関門② 中）
        if (it.li && it.a === 1) { if (lost.length < LB_NOTIFY_DEFER.HANDOVER_MAX) take(lost); continue; }
        if (it.li) { it.li = ''; it.lu = 0; changed = true; }
        if (now - it.at > LB_NOTIFY_DEFER.HANDOVER_AGE_MS) { if (hand.length < LB_NOTIFY_DEFER.HANDOVER_MAX) take(hand); continue; }
        if (!pick(it, now)) continue;
        if (claimed.length < LB_NOTIFY_DEFER.CLAIM_MAX) take(claimed);
      }
      if (changed) p.setProperty(LB_NOTIFY_DEFER.PENDING_PROP, JSON.stringify(q));
      return 'OK';
    } finally { lockMs = Date.now() - tl; }
  }, LB_NOTIFY_DEFER.BG_LOCK_MS);
  if (r !== 'OK') return { skipped: r || 'LOCK' };

  var inc = {}, mx = { lockMsMax: lockMs }, sentKind = { AFTER: 'sentAfter', TICK: 'sentTick', WARM: 'sentWarm' }[who] || 'sentTick';
  function add(k, n) { inc[k] = (inc[k] || 0) + n; }
  //   引き渡し（送らない）
  var handedIds = [], backIds = [], handedKind = {};
  for (var j = 0; j < lost.length + hand.length; j++) {
    var hi = (j < lost.length) ? lost[j] : hand[j - lost.length], isLost = j < lost.length;
    var okH = false;
    try { okH = _lbNdHandover(hi, isLost); } catch (eH) { okH = false; }
    if (okH) { handedIds.push(hi.id); handedKind[hi.id] = isLost ? 'leaseLost' : 'handover'; }
    else backIds.push(hi.id);   // ★引き渡せなければ待ちに残す（黙って消さない）
  }
  //   ★数えるのは待ちから消せたときだけ（消せなければ次の回にもう一度引き渡す＝id で重複を作らない・二重に数えない・関門② 低）
  var goneH = handedIds.length ? _lbNdRemove(handedIds, leaseId) : null;
  if (goneH) for (var hk = 0; hk < goneH.length; hk++) add(handedKind[goneH[hk]], 1);   // ★実際に消せた分だけ（関門② 2周目 低）
  //   送る（今の _lbPush と同じ引数。失敗は _lbPush が notify_retry に積む）
  var unsent = [];
  for (var k = 0; k < claimed.length; k++) {
    var it2 = claimed[k];
    if (Date.now() - t0 > budgetMs) { unsent.push(it2.id); continue; }
    //   ★送る直前に「送る試みの印」を立てる。立てられなければこの回は送らない（印の無い項目は期限後に普通に送られる）
    var tm = Date.now(), marked = _lbNdMarkAttempt(it2.id, leaseId);
    mx.lockMsMax = Math.max(mx.lockMsMax || 0, Date.now() - tm);
    if (!marked) { unsent.push(it2.id); continue; }
    var ts = Date.now(), okS = false;
    mx.maxAgeMs = Math.max(mx.maxAgeMs || 0, ts - it2.at);
    try { okS = _lbPush(it2.to, it2.text, it2.p, it2.c, it2.nr ? { noInlineRetry: true } : undefined) === true; } catch (eS) { okS = false; }
    var ms = Date.now() - ts;
    add('sendMsSum', ms); add('sendN', 1); mx.sendMsMax = Math.max(mx.sendMsMax || 0, ms);
    add(sentKind, 1); if (!okS) add('sendFail', 1);
    _lbNdRemove([it2.id], leaseId);   // ★試みたら消す。消せなければ取り分けのまま（印 a=1）＝期限後に alert（送り直さない）
    out.sent++;
  }
  _lbNdRelease(unsent.concat(backIds), leaseId);
  _lbNdCount(inc, mx);
  out.handed = handedIds.length; out.ms = Date.now() - t0;
  return out;
}

// 受け皿（AFTER・TICK・WARM）。★待ちが空ならロックを取らない。例外を外へ出さない
function _lbNotifyDeferDrain(who, budgetMs, minAgeMs) {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(LB_NOTIFY_DEFER.PENDING_PROP);
    if (raw == null || raw === '' || raw === '[]') return { sent: 0 };
    return _lbNotifyDeferRun(who, function (it, now) { return now - it.at >= minAgeMs; }, budgetMs);
  } catch (e) {
    Logger.log('[notify-defer] 待ちの送信で例外（次の受け皿が拾います）: ' + String((e && e.name) || 'Error'));
    return { skipped: 'EXCEPTION' };
  }
}

// 取消・変更の後（台帳の確定・成立の後・ロックの外）：その予約の確定の通知（booking_*）を待ちから捨てる（I17 と同じ判断）。
//   取り分け中のものだけは止められない＝ロックを持たずに読み直して待つ（受付12秒の予算の内側・最大2秒）。消えなければ数えて進む
function _lbNotifyDeferFlushRes(resId, t0) {
  try {
    var id = String(resId || '');
    if (!id) return;
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty(LB_NOTIFY_DEFER.PENDING_PROP);
    if (raw == null || raw === '' || raw === '[]') return;
    var match = function (it) { return it.c && String(it.c.resId) === id && /^booking_/.test(String(it.p)); };
    var q0 = _lbNdParse(raw);
    if (!q0) return;
    var any = false; for (var a = 0; a < q0.length; a++) if (match(q0[a])) any = true;
    if (!any) return;
    var r = _lbDwLocked(function () {
      var q = _lbNdParse(props.getProperty(LB_NOTIFY_DEFER.PENDING_PROP));
      if (q === null) return null;
      var now = Date.now(), keep = [], dropped = 0, inflight = 0;
      for (var i = 0; i < q.length; i++) {
        if (!match(q[i])) { keep.push(q[i]); continue; }
        if (q[i].li && q[i].lu > now) { inflight++; keep.push(q[i]); } else dropped++;
      }
      if (dropped) props.setProperty(LB_NOTIFY_DEFER.PENDING_PROP, JSON.stringify(keep));
      return { dropped: dropped, inflight: inflight };
    }, LB_NOTIFY_DEFER.REQ_LOCK_MS);
    if (!r) { _lbNdCount({ flushTimeout: 1 }, {}); return; }
    if (r.dropped) _lbNdCount({ staleDropped: r.dropped }, {});
    if (!r.inflight) return;
    var base = (typeof t0 === 'number' && isFinite(t0)) ? t0 : null;
    var limit = LB_NOTIFY_DEFER.FLUSH_WAIT_MAX_MS;
    if (base !== null) limit = Math.min(limit, LB_CXL_BUDGET.ACCEPT_MS - (Date.now() - base) - LB_NOTIFY_DEFER.FLUSH_MARGIN_MS);
    var w0 = Date.now(), gone = false;
    while (limit > 0 && Date.now() - w0 < limit) {
      Utilities.sleep(LB_NOTIFY_DEFER.FLUSH_POLL_MS);   // ★ロックを持たない
      var q2 = _lbNdParse(props.getProperty(LB_NOTIFY_DEFER.PENDING_PROP));
      if (!q2) break;
      var still = false, nw = Date.now();
      for (var b = 0; b < q2.length; b++) if (match(q2[b]) && q2[b].li && q2[b].lu > nw) still = true;
      if (!still) { gone = true; break; }
    }
    if (!gone) _lbNdCount({ flushTimeout: 1 }, {});
  } catch (e) { /* 取消・変更の応答を壊さない */ }
}

// 日次の手入れ（dailyHealthCheck から・別のトリガー）：30分超の引き渡しと期限切れの取り分け。壊れた値は24時間後に中身を出さず消す
function lbNotifyDeferDailyMaint() {
  try {
    var p = PropertiesService.getScriptProperties();
    var raw = p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP);
    if (raw == null || raw === '') return;
    if (_lbNdParse(raw) === null) {
      _lbNdMarkBad(p, raw);
      var bad = Number(String(p.getProperty(LB_NOTIFY_DEFER.PENDING_BAD_PROP) || '').split('|')[0]) || 0;
      if (bad && Date.now() - bad > LB_NOTIFY_DEFER.BAD_CLEAR_MS) {
        p.deleteProperty(LB_NOTIFY_DEFER.PENDING_PROP);
        p.deleteProperty(LB_NOTIFY_DEFER.PENDING_BAD_PROP);
        _lbNdCount({ badCleared: 1 }, {});
      }
      return;
    }
    _lbNotifyDeferRun('DAILY', function () { return false; }, LB_NOTIFY_DEFER.BUDGET_MS);
  } catch (e) { /* 点検を止めない */ }
}

// 日次点検（純粋）。get(k) で Script Property を読む。★数だけ（LINE ID・本文を出さない）
function lbNotifyDeferDailyCheck(nowMs, get) {
  var out = [];
  function add(key, sev, n, detail) { if (n) out.push({ key: key, severity: sev, count: n, detail: detail }); }
  var q = _lbNdParse(get(LB_NOTIFY_DEFER.PENDING_PROP));
  if (q === null) add('notify_defer_pending_broken', 'high', 1, 'LINE 通知を後ろへ回す待ち（LB_NOTIFY_PENDING）が読めません。新しい通知は応答の前に送っています。読めない待ちの中の通知は届いていない可能性があります（24時間後に消します）');
  else {
    var old = 0;
    for (var i = 0; i < q.length; i++) if (nowMs - q[i].at > 10 * 60000) old++;
    add('notify_defer_pending_old', 'warn', old, '後ろへ回した LINE 通知のうち、10分より長く送れていないもの ' + old + '通（受け皿のトリガーが止まっている疑い）');
  }
  var bad = Number(String(get(LB_NOTIFY_DEFER.PENDING_BAD_PROP) || '').split('|')[0]) || 0;
  if (bad && nowMs - bad <= 86400000) add('notify_defer_pending_rebuilt', 'high', 1, 'LINE 通知の待ちが壊れていた（24時間以内）');
  if (String(get(LB_NOTIFY_DEFER.ON_PROP) || '') !== '1') return out;
  var rec = _lbEdgeDeferParse(get(LB_NOTIFY_DEFER.COUNT_PROP));
  if (rec === null) { add('notify_defer_count_broken', 'warn', 1, 'LINE 通知を後ろへ回した回数の記録が壊れています'); return out; }
  var y = rec[Utilities.formatDate(new Date(nowMs - 86400000), 'Asia/Tokyo', 'yyyy-MM-dd')];
  if (!y) return out;
  var n = function (f) { return Number(y[f] || 0); };
  add('notify_defer_lease_lost', 'warn', n('leaseLost'), '昨日、送ったか分からない LINE 通知 ' + n('leaseLost') + '通（送り直さずオーナーへメール）');
  add('notify_defer_handover', 'warn', n('handover'), '昨日、30分以上送れず送り直しの仕組みへ渡した LINE 通知 ' + n('handover') + '通');
  add('notify_defer_flush_timeout', 'warn', n('flushTimeout'), '昨日、取消・変更の直前に確定の通知を止めきれなかった回 ' + n('flushTimeout') + '（トレーナーに順序が逆に届いた可能性）');
  if (n('maxAgeMs') > 10 * 60000) add('notify_defer_slow', 'warn', 1, '昨日、書き込みから LINE を送るまでの最大 ' + Math.round(n('maxAgeMs') / 1000) + '秒（10分超）');
  if (n('lockMsMax') > 1000) add('notify_defer_lock_slow', 'warn', 1, '昨日、待ちのロックを持った最大 ' + n('lockMsMax') + 'ms（1秒超・他の予約を待たせうる）');
  var inl = n('inline_noTrigger') + n('inline_pendFail') + n('inline_throw');
  if (n('held') + inl > 0 && inl > (n('held') + inl) * 0.2) add('notify_defer_inline', 'warn', inl, '昨日、後ろへ回せず応答の前に送った LINE 通知 ' + inl + '通（後ろへ回した ' + n('held') + '通）');
  return out;
}

// 作業依頼 remaining {writePerf:true} の結果に載せる1行（数だけ）
function _lbNotifyDeferSummaryText() {
  try {
    var p = PropertiesService.getScriptProperties();
    var q = _lbNdParse(p.getProperty(LB_NOTIFY_DEFER.PENDING_PROP));
    var now = Date.now(), head = '通知の後ろ回し（設計45b・LB_NOTIFY_DEFER=' + (String(p.getProperty(LB_NOTIFY_DEFER.ON_PROP) || '') === '1' ? '1' : '未設定') + '）：';
    if (q === null) head += '待ち 読めない（壊れている）';
    else {
      var oldest = null; for (var i = 0; i < q.length; i++) oldest = (oldest === null) ? q[i].at : Math.min(oldest, q[i].at);
      head += '待ち ' + q.length + '件' + (oldest !== null ? '・最古 ' + Math.floor((now - oldest) / 60000) + '分' : '');
    }
    var rec = _lbEdgeDeferParse(p.getProperty(LB_NOTIFY_DEFER.COUNT_PROP)) || {};
    var keys = Object.keys(rec).sort().reverse().slice(0, 2), parts = [];
    for (var k = 0; k < keys.length; k++) {
      var d = rec[keys[k]], f = [];
      for (var x in d) if (d.hasOwnProperty(x) && d[x]) f.push(x + '=' + d[x]);
      parts.push(keys[k] + ' ' + (f.length ? f.join(' ') : '0'));
    }
    return head + (parts.length ? '／' + parts.join('／') : '');
  } catch (e) { return '通知の後ろ回し：読めません'; }
}

var LB_NQ_LABEL = {
  booking_customer: '予約確定（お客様へ）', booking_trainer: '予約確定（トレーナーへ）',
  change_customer: '予約変更（お客様へ）', change_trainer: '予約変更（トレーナーへ）',
  cancel_customer: 'キャンセル（お客様へ）', cancel_trainer: 'キャンセル（トレーナーへ）',
  reminder_customer: '前日リマインド（お客様へ）', reminder_trainer: '翌日の予定（トレーナーへ）',
  batch_customer: 'まとめて予約（お客様へ）', batch_trainer: 'まとめて予約（トレーナーへ）',
  autobook_customer: '自動予約（お客様へ）', autobook_trainer: '自動予約（トレーナー・オーナーへ）',
  shift_trainer: 'シフト提出のお願い', pace_trainer: '消化ペースの案内', trial_staff: '体験予約（スタッフグループへ）'
};

// 宛先の呼び名（メールはオーナーだけが読むので氏名を出してよい）
function _lbNqWho(row) {
  var purpose = String(row[_lbNqCol('purpose')] || '');
  var ctx = {}; try { ctx = JSON.parse(String(row[_lbNqCol('ctx_json')] || '{}')) || {}; } catch (e) {}
  try {
    if (purpose === 'trial_staff') return 'スタッフのLINEグループ';
    if (/_trainer$/.test(purpose)) { var t = getTrainerByLine(String(row[_lbNqCol('to')])); if (t && t.name) return t.name + '（トレーナー）'; }
    if (ctx.customerId) { var ci = _lbCustInfoById(String(ctx.customerId)); if (ci && ci.customerName) return ci.customerName + ' 様'; }
  } catch (e2) {}
  return '不明（本文をご確認ください）';
}

function _lbNqMailAlerts(alerts) {
  var to = '';
  try { to = _lbAlertEmail(); } catch (e) { to = ''; }
  if (!to) return { ok: false, error: 'NO_EMAIL' };
  var tz = SETTINGS.TIMEZONE, has401 = false, lines = [];
  for (var i = 0; i < alerts.length; i++) {
    var r = alerts[i].row;
    var code = String(r[_lbNqCol('last_code')] || '');
    if (code === '401') has401 = true;
    var ctx = {}; try { ctx = JSON.parse(String(r[_lbNqCol('ctx_json')] || '{}')) || {}; } catch (eJ) {}
    var when = _lbIsFiniteNum(Number(ctx.startMs)) && Number(ctx.startMs) > 0
      ? Utilities.formatDate(new Date(Number(ctx.startMs)), tz, 'M/d HH:mm') : '—';
    var purpose = String(r[_lbNqCol('purpose')] || '');
    lines.push((i + 1) + '. ' + (LB_NQ_LABEL[purpose] || purpose)
      + '\n   宛先：' + _lbNqWho(r)
      + '\n   予約：' + when
      + '\n   理由：' + code + (r[_lbNqCol('last_detail')] ? '（' + String(r[_lbNqCol('last_detail')]).slice(0, 120) + '）' : '')
      + '\n   送ろうとした文面：\n' + String(r[_lbNqCol('text')] || '').split('\n').map(function (s) { return '     ' + s; }).join('\n'));
  }
  var subject = has401
    ? '【至急】LINE通知がすべて止まっています（トークン失効）'
    : '【要対応】LINEの通知が ' + alerts.length + ' 件届いていません';
  var body = '以下のLINE通知が届いていません。予約そのものは成立しています。\n'
    + '必要に応じて、担当トレーナーからお客様へご連絡ください。\n'
    + (has401 ? '\n★401＝LINEのトークンが無効です。予約確定・変更・取消・リマインドのすべてが今届いていません。\n' : '')
    + '\n' + lines.join('\n\n')
    + '\n\n（自動送信：予約システム。送り直しで届いたものはここに載りません）';
  try { MailApp.sendEmail(to, subject, body); return { ok: true }; }
  catch (e2) { return { ok: false, error: String(e2.message || e2) }; }
}

// 点検（dailyHealthCheck）が読む状態。シートは読むだけ。
function _lbNqStatus(now) {
  now = _lbIsFiniteNum(now) ? now : Date.now();
  var p = PropertiesService.getScriptProperties();
  var out = { pending: 0, alertOpen: 0, emailFailing: 0, closed24h: 0, sent24h: 0,
              completedAgeMin: null, writeFail: String(p.getProperty(LB_NQ.FAIL_PROP) || ''),
              lastError: String(p.getProperty(LB_NQ.ERROR_PROP) || '') };
  var done = Number(p.getProperty(LB_NQ.COMPLETED_PROP) || 0);
  if (done) out.completedAgeMin = Math.round((now - done) / 60000);
  //   ★「終えていない」理由を外から読めるように（2026-10-13：反映後1回も終わらず、理由が読めなかった）
  var began = Number(p.getProperty(LB_NQ.STARTED_PROP) || 0), miss = Number(p.getProperty(LB_NQ.LOCKMISS_PROP) || 0);
  out.startedAgeMin = began ? Math.round((now - began) / 60000) : null;
  out.lockMissAgeMin = miss ? Math.round((now - miss) / 60000) : null;
  var sh = _lbNqSheet(false);
  if (sh && sh.getLastRow() >= 2) {
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, LB_NQ.HEAD.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      var st = String(vals[i][_lbNqCol('state')] || '');
      var created = Number(vals[i][_lbNqCol('created_at')]) || 0;
      if (st === 'pending' || st === 'sending') out.pending++;
      if (st === 'alert' || st === 'alerting') { out.alertOpen++; if ((Number(vals[i][_lbNqCol('email_attempts')]) || 0) > 0) out.emailFailing++; }
      if (now - created < 86400000) { if (st === 'closed') out.closed24h++; if (st === 'sent') out.sent24h++; }
    }
  }
  return out;
}

// 作業依頼（公開URLに出る）用：過去の失敗が誰のどの通知だったかの「候補」。
//   ★許可した項目だけで組み立てる（行を文字列化して伏せる方式にしない＝氏名・本文・LINE ID を出さない）
//   ★過去の失敗には宛先の記録が無い。出せるのは「候補」まで。2件以上なら AMBIGUOUS と明記する
function notifyFailsText(days) {
  var d = (typeof days === 'number' && isFinite(days) && days > 0) ? Math.min(days, 60) : 14;
  var tz = SETTINGS.TIMEZONE;
  var out = ['===== 届かなかったLINE通知（直近' + d + '日・読み取りだけ）=====', '版: ' + LB_HEALTH_BUILD, ''];
  var msh = _lbSheet(LB_METRICS_SHEET);
  var fails = [];
  if (msh && msh.getLastRow() >= 2) {
    var cutoff = Utilities.formatDate(new Date(Date.now() - d * 86400000), tz, 'yyyy-MM-dd');
    var w = Math.max(5, msh.getLastColumn());
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, w).getValues();
    for (var i = 0; i < mv.length; i++) {
      if (_lbDateKey(mv[i][1]) < cutoff) continue;
      var oc = String(mv[i][2] || '');
      if (oc.indexOf('NOTIFY_FAIL_') !== 0) continue;
      fails.push({ ts: mv[i][0], reason: oc.slice('NOTIFY_FAIL_'.length), purpose: String(mv[i][3] || ''), detail: String(mv[i][4] || '') });
    }
  }
  var resv = _lbNqReadResv() || [];
  function tsMs(v) {
    if (v && typeof v.getTime === 'function') return v.getTime();
    var m = String(v || '').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return NaN;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)).getTime();
  }
  function cand(r) {
    var dt = _lbParseResvDate(r[0]);
    return '      ・' + (dt ? Utilities.formatDate(dt, tz, 'M/d HH:mm') : '日時不明') + '　担当 ' + String(r[5] || '?')
      + '　' + _lbNqMemberTag(r[2]) + '　status=' + String(r[6] || '') + '　channel=' + String(r[9] || '');
  }
  out.push('失敗の行: ' + fails.length + '件');
  for (var f = 0; f < fails.length; f++) {
    var x = fails[f], fm = tsMs(x.ts), list = [];
    out.push('');
    out.push((f + 1) + '. ' + (fm === fm ? Utilities.formatDate(new Date(fm), tz, 'M/d HH:mm:ss') : String(x.ts))
      + '　' + _lbNqSafeReason(x.reason) + '　用途=' + _lbNqSafePurpose(x.purpose) + (x.detail ? '　応答=' + _lbNqSafeDetail(x.detail) : ''));
    if (fm !== fm) { out.push('    候補: 時刻が読めない'); continue; }
    if (x.purpose.indexOf('reminder_') === 0) {
      //   リマインドは「失敗した日の翌日」の予約が対象。
      //   ★状態では絞らない（関門②の指摘を検討して逆にした）。リマインドは前日12時に送るが、
      //     そのあと17時までの無料取消・変更・当日消化で状態が変わる。**いまの状態は送った時点の状態ではない。**
      //     全部を候補に出し、状態を併記する
      var nd = new Date(fm); nd.setDate(nd.getDate() + 1);
      var key = Utilities.formatDate(nd, tz, 'yyyy-MM-dd');
      for (var j = 0; j < resv.length; j++) {
        var rd = _lbParseResvDate(resv[j][0]);
        if (rd && Utilities.formatDate(rd, tz, 'yyyy-MM-dd') === key) list.push(resv[j]);
      }
      out.push('    候補（翌日の予約・リマインドの対象）: ' + list.length + '件' + (list.length > 1 ? '　AMBIGUOUS（どれか1件または複数）' : ''));
    } else {
      //   それ以外は、台帳の記録日時（分単位）が失敗時刻の3分前〜1分後の行
      for (var k = 0; k < resv.length; k++) {
        var rm = tsMs(resv[k][10]);
        if (rm === rm && rm >= fm - 3 * 60000 && rm <= fm + 60000) list.push(resv[k]);
      }
      out.push('    候補（台帳の記録日時が近い予約）: ' + list.length + '件' + (list.length > 1 ? '　AMBIGUOUS' : '') + (list.length === 0 ? '　★取消は記録日時が更新されないので、ここには出ない' : ''));
    }
    for (var c = 0; c < list.length && c < 15; c++) out.push(cand(list[c]));
  }
  try {
    var st = _lbNqStatus();
    out.push('');
    out.push('■ 送り直しの状態: 待ち ' + st.pending + '件 ／ オーナー未通知 ' + st.alertOpen + '件（メール失敗 ' + st.emailFailing + '）'
      + ' ／ 直近24時間: 送り直しで届いた ' + st.sent24h + '件・オーナーへ知らせた ' + st.closed24h + '件');
    out.push('  最後に送り直しを終えた: ' + (st.completedAgeMin == null ? '記録なし（まだ一度も走っていない）' : st.completedAgeMin + '分前')
      + ' ／ 最後に始めた: ' + (st.startedAgeMin == null ? '記録なし' : st.startedAgeMin + '分前')
      + ' ／ 最後にロックを取り損ねた: ' + (st.lockMissAgeMin == null ? '記録なし' : st.lockMissAgeMin + '分前')
      + (st.lastError ? ' ／ 最後の例外: ' + _lbNqSafeDetail(st.lastError) : ''));
    if (st.writeFail) out.push('  ★キューに書けなかった記録: ' + st.writeFail.split('|')[0] + '件');
  } catch (eS) { out.push('■ 送り直しの状態: 読めない（' + eS.message + '）'); }
  out.push('');
  out.push('===== ここまで。何も書き換えていません =====');
  return out.join('\n');
}

function _lbNqMemberTag(customerId) {
  var s = String(customerId || '');
  return '会員#' + (s ? s.slice(-4) : '不明');
}

// 公開窓口に出す応答は**固定の語彙だけ**（関門②・2026-10-13）。
//   本文をそのまま（英数字だけに絞っても）出すと、英字の氏名や例外文に混ざった本文が公開URLに出る。
//   ★原因の切り分けに要るのは「どの種類の断りか」だけ。生の応答はオーナー宛てのメールと点検に出る
function _lbNqSafeDetail(s) {
  var t = String(s || '');
  if (!t) return '';
  if (/monthly limit/i.test(t)) return 'MONTHLY_LIMIT（月の上限）';
  if (/rate limit/i.test(t)) return 'RATE_LIMIT（短時間の送りすぎ）';
  if (/authentication|access token|invalid.*token/i.test(t)) return 'AUTH（トークン）';
  if (/^delivery_unknown/.test(t)) return 'DELIVERY_UNKNOWN（通信例外）';
  if (/Failed to send messages/i.test(t)) return 'FAILED_TO_SEND';
  if (/not found/i.test(t)) return 'NOT_FOUND';
  return 'OTHER（未知の応答・' + t.length + '文字）';
}
//   理由・用途も**既知の値だけ**を通す（文字を削るだけだと、混ざった英字の氏名が残る）
function _lbNqSafeReason(s) {
  var t = String(s || '');
  return /^(HTTP_\d{1,3}|EXCEPTION|NO_TOKEN)$/.test(t) ? t : 'UNKNOWN';
}
function _lbNqSafePurpose(s) {
  var t = String(s || '');
  if (Object.prototype.hasOwnProperty.call(LB_NQ_LABEL, t)) return t;
  return /^(nudge_[a-z_]{1,30}|push|other)$/.test(t) ? t : 'UNKNOWN';
}
// ==== NOTIFY_QUEUE_END ====

// reply（友だち追加あいさつ等・reply枠は無料）。follow直後の応答に使う。
function _lbReply(replyToken, text) {
  var token = _lbProp('LINE_MESSAGING_TOKEN');
  if (!token || !replyToken) { Logger.log('_lbReply skip: token/replyToken無し'); return; }
  try {
    UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ replyToken: replyToken, messages: [{ type: 'text', text: text }] }),
      muteHttpExceptions: true
    });
  } catch (e) { Logger.log('_lbReply エラー: ' + e.message); }
}

// 友だち追加あいさつ文面（会員登録の入口＝LIFF URLへ誘導）
function _lbWelcomeText() {
  var liffId = _lbProp('LINE_LIFF_ID') || '2010827953-QgBQFzh9';
  return 'はじめまして。' + SETTINGS.GYM_NAME + 'です🌿\nご登録ありがとうございます。\n\n' +
    'まずは会員登録をお願いします。下記から、ご契約時のお名前・お電話番号などをご入力ください。\n\n' +
    '▼ 会員登録・ご予約はこちら\nhttps://liff.line.me/' + liffId + '\n\n' +
    '登録後は、LINEからいつでもセッションのご予約・変更・キャンセルができます。\nご不明な点は担当トレーナーへお気軽にどうぞ。';
}

// トレーナー向けの「顧客の残り」の文面（予約した日の月で出す）。
//   ★予約確定と予約変更の両方で使う（2026-10-13・関門③）。変更で「新規予約」通知を止めたとき、
//     この情報が変更通知から消えていた。月をまたぐ変更では対象月の残数が変わるので、変更でも要る。
//   coreStage（2026-11-18・任意）：渡されたら _lbBuildHome（芯）の直後にその段の印を付ける（変更だけが 'remain' を渡す）。
//     予約の通知（_lbNotifyReservation）は渡さない＝今までどおり呼び出し側の notifyCalc に全部数える
function _lbTrainerRemainText(customerId, customerName, start, coreStage) {
  var _remTxt = '';
  try {
    var _h;
    try { _h = _lbBuildHome(customerId, customerName, null, start.getTime()); }   // 予約した日の月で出す
    finally { if (coreStage && typeof _lbWpMark === 'function') _lbWpMark(coreStage); }
    if (_h && _h.type) {
      var _lines = [];
      // 予約が翌月以降なら「10月分：」のように月を明記する（今月の残数と取り違えないため）
      var _now = new Date();
      var _sameMonth = (start.getFullYear() === _now.getFullYear() && start.getMonth() === _now.getMonth());
      var _mPfx = _sameMonth ? '' : ((start.getMonth() + 1) + '月分　');
      if (_h.type === 'monthly' || _h.type === 'both') {
        var _quota = (_h.quota || 0) + (_h.carryover || 0);                       // 枠＝頻度＋繰越
        var _mRem = (_h.monthlyRemaining != null) ? _h.monthlyRemaining : 0;
        var _used = Math.max(0, _quota - _mRem);                                   // 対象月の消化数（枠−残）
        _lines.push(_mPfx + '月額：月' + (_h.quota || 0) + '回中' + _used + '回目（残' + _mRem + '回）'
          + ((_h.carryover || 0) > 0 ? '　※繰越' + _h.carryover + '回を含む' : ''));
      }
      if (_h.type === 'ticket' || _h.type === 'both') {
        var _tRem = (_h.type === 'ticket') ? _h.remaining : _h.ticketRemaining;
        var _tExp = (_h.type === 'ticket') ? _h.expire : _h.ticketExpire;
        _lines.push(_mPfx + 'チケット：残' + _tRem + '枚' + (_tExp ? '（期限 ' + _tExp + '）' : ''));
      }
      if (_lines.length) _remTxt = '\n【顧客の残り】\n' + _lines.join('\n');
    }
  } catch (e) { Logger.log('通知の残数取得失敗: ' + e.message); }
  return _remTxt;
}

// 設計86：見せる終了時刻＝押さえる終了 − 5分（着替えを含めて55分・2026-12-06 オーナー決定）。
//   ★表示だけ。押さえる時間（SESSION_MINUTES・カレンダー・台帳・重なり判定）には使わない。
//   設計92：体験（isTrial）は開始＋SETTINGS.TRIAL_SHOWN_MINUTES（75分・2026-12-08 オーナー決定）。
//     開始か分数が読めなければ endMs のまま（今までの表示）。endMs が数でなければそのまま返す
var LB_SHOWN_END_TRIM_MIN = 5;
function _lbShownEndMs(endMs, isTrial, startMs) {
  if (typeof endMs !== 'number' || !isFinite(endMs)) return endMs;
  if (!isTrial) return endMs - LB_SHOWN_END_TRIM_MIN * 60000;
  var _tm = (typeof SETTINGS !== 'undefined' && SETTINGS) ? SETTINGS.TRIAL_SHOWN_MINUTES : undefined;
  if (typeof startMs !== 'number' || !isFinite(startMs) || typeof _tm !== 'number' || !isFinite(_tm) || _tm <= 0) return endMs;
  return startMs + _tm * 60000;
}

function _lbNotifyReservation(customerLineUserId, trainer, start, end, customerName, channel, customerId, resId, isTrial) {
  //   ★予約IDを渡す（2026-10-13・設計17）。届かなかったとき、送り直す前に「その予約がまだ有効か」を台帳で確かめるため
  var _nctx = { resId: String(resId || ''), customerId: String(customerId || ''), startMs: start.getTime() };
  var tz = SETTINGS.TIMEZONE;
  var dow = ['日', '月', '火', '水', '木', '金', '土'][start.getDay()];
  var s = Utilities.formatDate(start, tz, 'yyyy年MM月dd日') + '（' + dow + '）' + Utilities.formatDate(start, tz, 'HH:mm');
  var e = Utilities.formatDate(new Date(_lbShownEndMs(end.getTime(), isTrial === true, start.getTime())), tz, 'HH:mm');   // 設計86：見せる終了（体験は開始＋75分・設計92）
  var isTransfer = (channel === 'transfer');
  // 顧客へ完了push（代理予約で顧客のlineUserId未確定なら skip）
  //   ★設計45b：_lbPushOrHold＝要求の中で保留できるなら完成した文を保留（送る相手・文・引数は今と同じ）。それ以外は今の _lbPush
  if (customerLineUserId) {
    _lbPushOrHold(customerLineUserId, isTransfer
      ? '振替セッションを承りました。\n日時：' + s + '〜' + e + '\n担当：' + trainer.name + '\n場所：' + SETTINGS.GYM_NAME + '\n※振替料金 5,500円は別途ご請求します。'
      : 'ご予約を承りました。\n日時：' + s + '〜' + e + '\n担当：' + trainer.name + '\n場所：' + SETTINGS.GYM_NAME + '\nキャンセルは前日17時まで無料です。', 'booking_customer', _nctx);
  }
  // 選択トレーナーへ通知push
  var trId = getTrainerLineId(trainer.id);
  _lbWpMark('notify');
  if (trId) {
    var _remTxt = isTransfer ? '' : _lbTrainerRemainText(customerId, customerName, start);   // 振替は残数を消化しないため残数は載せない
    _lbWpMark('notifyCalc');   // 設計45b：残数の文（書き込みの時点で固定するため応答の前に残る計算）
    _lbPushOrHold(trId, (isTransfer ? '【振替予約】' : '【新規予約】') + customerName + '様\n日時：' + s + '〜' + e + _remTxt +
      (isTransfer ? '\n※振替セッション（5,500円・手動請求）' : ''), 'booking_trainer', _nctx);
  }
}

// 予約確定の共通コア（会員本人・トレーナー代理の両方から呼ぶ）＝全予約経路の choke point。
//   薄いラッパで成否を実測ログに1行記録する（軽量・非致命）。ログ失敗は予約に影響させない。
function _lbReserveCore(custInfo, body, channel) {
  var r = _lbReserveCoreImpl(custInfo, body, channel);
  if (r && r._s3Pending && channel !== 'change') delete r._s3Pending;   // 設計105 S3：変更の呼び手だけが使う印（応答に出さない）
  if (r && r._skipOutcome) delete r._skipOutcome;   // 連続ルールで弾いた分は CONSEC_ で記録済み（二重に数えない）
  else {
    //   ★設計54 S1a：比べる材料は outcome の行の6列目に相乗りする（新しい書き込み・ロック・Script Property は足さない）。
    //     作れなければ今と同じ5列の行（_lbWsFacts は例外を外へ出さない）
    var _ws = null; try { _ws = _lbWsFacts(custInfo, body, channel, r); } catch (eWs) { _ws = null; }
    try { _lbLogOutcome((r && r.success) ? 'success' : ((r && r.code) || 'ERROR'), channel, '', _ws); } catch (e) { Logger.log('outcomeログ失敗（予約は継続）: ' + e.message); }
  }
  //   ★連続ルールの dry（設計18 §3-10・関門③）：予約が成立したあとで「on なら弾いたか」と「判定にかかった時間」を記録する。
  //     ロックの外なので同時に予約した人を待たせない。結果は変えない。例外は外へ出さない
  if (r && r.success && custInfo && custInfo.consecRule === true && String(custInfo.contractType || '').indexOf('体験') < 0) {
    try { if (_lbConsecMode() === 'dry') _lbConsecDryRecord(body, channel, r.sessionMin); } catch (eDry) { Logger.log('[consec] dry の記録に失敗（予約は成立済み）: ' + eDry.message); }
  }
  return r;
}
// 予約のカレンダーを読む判定（B1 の重なり・担当の空き・1F・連続ルール）。返す：null＝通す／NG の結果（何も書いていない）
//   設計105 §4-1：ledger は今どおり書く前に、d1 は Worker の確定の後に呼ぶ（NG なら同じ op を void）。_lap は呼び手の段の印
function _lbRsvJudgeCal(custInfo, body, channel, trainer, start, end, calB1, _lap) {
    // 施設キャパシティ競合（★通常予約はB1=地下のみ使用。1Fは初回体験のみ。billingも[RESERVED]はB1のみ参照）
    // [消化]は計上の証跡として残るが席は空き。施設キャパ判定からは除外（共通ルール）。
    // 変更/振替元(自分の旧予定)を空き判定から除外＝隣接/重複時刻への変更・振替を可能に（問題2）
    var exStart = body.excludeStartISO ? new Date(body.excludeStartISO).getTime() : null;
    _LB_WS.ex = exStart; _LB_WS.at = 'b1';
    var b1busy = calB1.getEvents(start, end).filter(function (ev) {
      if (ev.getTitle().indexOf('[消化]') === 0) return false;                       // [消化]は席開放
      if (exStart && ev.getStartTime().getTime() === exStart) return false;          // 自分の旧予定は除外
      // 境界で接するだけの予定は競合ではない（getEvents は end ちょうどに始まる予定も返す・2026-09-26）
      return _lbEventOverlaps(ev, start.getTime(), end.getTime());
    });
    if (b1busy.length > 0) {
      return { success: false, code: 'SLOT_TAKEN', message: 'この時間帯はすでに予約が入りました。別の時間をお選びください。' };
    }
    _lap('B1競合チェック');
    // 選択トレーナーのリアルタイム空き照合
    _LB_WS.at = 'trainer';
    if (!_lbCheckTrainerAvailable(trainer, start, end, exStart)) {
      return { success: false, code: 'SLOT_TAKEN', message: 'この時間帯は選択されたトレーナーが対応できません。' };
    }
    // 1Fオンライン等でそのトレーナーが埋まっていないか（B1容量を使わない予約の二重防止・Codex#1）
    //   1F取得失敗は fail-closed で予約拒否。除外はstart時刻でなくcalendar_event_id一致のみ（変更元の誤除外防止・Codex#2）。
    _LB_WS.at = 'f1';
    if (_lb1FBlockEnabled()) {
      var _f1 = _lb1FTrainerBusy(start, end);
      if (!_f1.ok) return { success: false, code: 'SLOT_CHECK_UNAVAILABLE', message: '空き状況を確認できませんでした。時間をおいて再度お試しください。' };
      var _exEvId = body.excludeEventId ? String(body.excludeEventId) : '';
      if (_lbOverlapsBusy(_f1.trainerBusy[trainer.id] || [], start.getTime(), end.getTime(), null, _exEvId) ||
          _lbOverlapsBusy(_f1.blockAll, start.getTime(), end.getTime(), null, _exEvId)) {
        return { success: false, code: 'SLOT_TAKEN', message: 'この時間帯は選択されたトレーナーが対応できません。' };
      }
    }
    _lap('トレーナー空き照合');
    //   ★連続ルール（設計18 §3-6）。顧客が自分で取る予約だけ（custInfo.consecRule）。
    //     体験の契約の予約は連続に数えないので当てない。カレンダーを作る前＝弾いても巻き戻しは要らない
    if (custInfo.consecRule === true && String(custInfo.contractType || '').indexOf('体験') < 0) {
      //   ★ロックの中で判定するのは on のときだけ。dry は結果を変えないので、予約が成立して
      //     ロックを離した後（_lbReserveCore）で判定する＝同時に予約した人を待たせない（関門③）
      _LB_WS.at = 'consec';
      var _cm = _lbConsecMode();
      if (_cm === 'on') {
        var _cvT0 = Date.now();
        var _cv = _lbConsecCheckAt(trainer, start, end, exStart);
        if (!_cv.ok) {
          //   記録は CONSEC_ で始める（予約の成否の集計に混ぜない）
          try { _lbLogOutcome('CONSEC_' + (_cv.unknown ? 'UNKNOWN' : 'REJECT'), channel,
                              (_cv.unknown ? 'read_fail' : ('len=' + _cv.lengthMin + ' side=' + _cv.side)) + ' ms=' + (Date.now() - _cvT0)
                              + _lbConsecWhere(trainer, start)); } catch (eCl) {}
          {
            //   ★_skipOutcome：CONSEC_ で記録済み。外側（_lbReserveCore）で SLOT_TAKEN をもう一度記録すると、
            //     「他の方が先に取った」の集計に連続ルールの分が混ざる（関門②）
            if (_cv.unknown) return { success: false, code: 'SLOT_CHECK_UNAVAILABLE', message: '空き状況を確認できませんでした。時間をおいて再度お試しください。', _skipOutcome: true };
            return { success: false, code: 'SLOT_TAKEN', message: 'この時間帯は選択されたトレーナーが対応できません。', _skipOutcome: true };
          }
        }
      }
      _LB_WS.cm = String(_cm || '') + '1';   // 設計54：既に読んだモードを使う（新しく読まない）
      _lap('連続ルール');
    }
    return null;
}

// 予約の予定の題（B1・担当）と説明欄。ledger の書き込みと d1 の当てる関数（同期の経路・拾い役）で同じ形にする（設計105 §4-1）
function _lbRsvTitles(custInfo, trainer, typePrefix) {
  var _testPfx = _lbIsStaging() ? '[TEST] ' : '';
  var lastName = String(trainer.name || '').split(' ')[0];
  return { b1: _testPfx + '[RESERVED] ' + typePrefix + lastName + '_' + _lbWithSama(custInfo.customerName) + '_line',
           tr: _testPfx + '✅ ' + custInfo.customerName + '様｜セッション_line' };
}
//   ★ペアは来店人数を説明欄に固定キーで記録する（billingがこれを読んで人数分を計上する）
function _lbRsvDesc(custInfo, trainer, channel, kind, att, sessMins) {
  return '担当：' + trainer.name + '\nchannel：' + channel + '\ncustomer_id：' + custInfo.customerId + (kind === 'pair' ? '\nattendee_count：' + att : '') + (sessMins === 30 ? '\nsession_min：30' : '') + (channel === 'transfer' ? '\n※振替セッション（5,500円・手動請求）' : '') + (custInfo.actingTrainer ? '\n代行実行：' + custInfo.actingTrainer + '(' + (custInfo.actingTrainerId || '') + ')' : '');
}
// 予約の種別の接頭辞（題・台帳の14列目＝book_type）。ledger の書き込みと d1 の確定（Worker へ渡す book_type）で同じ値にする（設計105 §4-1）
function _lbRsvTypePrefix(custInfo, channel, kind, rem) {
  var ct = String((custInfo && custInfo.contractType) || '');
  var _consume = (rem && rem.consumeType) ? rem.consumeType : '';   // 併存会員の消化種別（月額優先→尽きたらチケット）
  var _mct = (rem && rem.monthlyType) ? rem.monthlyType : '';   // 月額契約の種別（追加チケット行に化けさせない）
  var _rentalPack = rem ? rem.consumeRental : null;   // 使ったpackがレンタルか（true/false・不明はnull）
  return _lbBookTypePrefix(channel, kind, ct, _consume, _mct, _rentalPack);
}
// custInfo: { customerId, customerName, lineUserId(空可) }
function _lbReserveCoreImpl(custInfo, body, channel) {
  _LB_WS = { at: 'gate', pk: '', e: null, ex: null, cm: '' };   // 設計54：どこで決まったか（値は固定の語）
  var _gate = _lbBookingGate(String(custInfo.customerId || ''), channel);   // 移行B2：kill switch＋オンボードゲート（通常/変更/振替/代行の全作成経路に適用）
  if (!_gate.ok) return { success: false, code: _gate.code, message: _gate.message };
  _LB_WS.at = 'bad';
  var trainer = _lbTrainerById(String(body.trainerId || ''));
  if (!trainer) return { success: false, code: 'BAD_REQUEST', message: 'トレーナーが不明です。' };
  var start = new Date(body.startISO);
  if (isNaN(start.getTime())) return { success: false, code: 'BAD_REQUEST', message: '予約時間が不正です。' };
  if (start <= new Date()) return { success: false, code: 'BAD_REQUEST', message: '過去の時間は予約できません。' };
  // 極端な未来日時のガード（残数割当器が対象月まで月単位でループ＝異常な遠未来でLock占有DoSになるのを遮断・Codex）。
  //   予約窓は当月〜翌月なので400日先で十分に余裕。全予約経路(単発/一括/代行)を保護。
  if (start.getTime() > new Date().getTime() + 400 * 86400000) return { success: false, code: 'BAD_REQUEST', message: 'ご予約は先すぎる日時です。' };
  _LB_WS.at = 'deadline';
  // 受付締め切り（午前枠＝前日22時／それ以外＝開始3時間前）。トレーナー代理/テストは除外。
  //   表示(buildAvailableSlots)と同じ _lbBookingOpen を使う＝「見えているのに予約できない」を構造的に防ぐ。
  if (channel !== 'trainer_manual' && channel !== 'perf_test' &&
      !_lbBookingOpen(start.getTime(), new Date().getTime(), _lbBookingCfg(SETTINGS))) {
    return { success: false, code: 'TOO_SOON',
      message: _lbBookingDeadlineText(start.getTime(), _lbBookingCfg(SETTINGS)) + '別の時間をお選びください。' };
  }
  // 予約できる最終日（25日以降は翌月末・それ以前は当月末）より先は、本人の操作なら作らない（設計25）。
  //   印 enforceHorizon はサーバーが組み立てる custInfo にだけ付く（body は見ない）。代行・固定枠の自動予約には付かない（繰り返しは全回に付く）
  _LB_WS.at = 'horizon';
  if (custInfo.enforceHorizon === true) { var _hzNg = _lbHorizonGate(start.getTime()); if (_hzNg) return _hzNg; }
  // 設計92：押さえる長さはサーバーが予約の開始日の契約行から決める（画面から受け取らない・_lbSessionMinutesFor の1か所）。
  //   スイッチ off の会員は今と同じ（体験契約の会員は90分・他60分）。体験かどうかは長さから推し量らず kind で持つ（I-LIGHT4）
  //   （typeof の守り：関数を取り出して走らせる検査ではライトの区切りが無い＝今と同じ長さ。GAS では全ファイルが同じ大域にある）
  var _len = (typeof _lbSessionMinutesFor === 'function') ? _lbSessionMinutesFor(custInfo, start.getTime()) : null;
  if (!_len || !(_len.min === 30 || _len.min === 60 || _len.min === 90)) _len = (String((custInfo && custInfo.contractType) || '').indexOf('体験') >= 0)
    ? { min: SETTINGS.TRIAL_SESSION_MINUTES || SETTINGS.SESSION_MINUTES, kind: 'trial' } : { min: SETTINGS.SESSION_MINUTES, kind: 'standard' };
  var _sessMins = _len.min;
  var _isTrial = (_len.kind === 'trial');
  var end = new Date(start.getTime() + _sessMins * 60000);
  _LB_WS.e = end.getTime(); _LB_WS.at = 'busy';

  _lbWpMark('pre');
  var _wl = _lbTakeWriteLock('reserve');   // 設計47：既に持っていれば取り直さない（変更から呼ばれるとき）・取れなければ BUSY
  if (!_wl.got) { _lbWpMark('lock'); return _lbWlBusy(); }
  var lock = _wl.lock;
  var _lbOwnedLock = _wl.owned;
  _lbWpMark('lock');   // 呼び出し側(change)が既にLock保持なら再取得せず＝変更を単一クリティカルセクションで原子化(C3)
  var _t0 = new Date().getTime();
  //   既存の _lap に段の印を相乗りする（設計43 A）。名前 → 段の表に無いものは other
  var _LAP_STAGE = { '残数チェック': 'remain', 'B1競合チェック': 'calread', 'トレーナー空き照合': 'calread', '連続ルール': 'calread',
                     'B1カレンダー登録': 'cal', 'トレーナーカレンダー登録': 'cal', 'SS記録': 'sheet', '通知push': 'notify' };
  function _lap(n){ Logger.log('[perf] ' + n + ': ' + (new Date().getTime() - _t0) + 'ms'); _lbWpMark(_LAP_STAGE[n] || 'other'); }
  var rem;
  try {
    //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var _rgMode = _rg.mode;
    if (custInfo._s3Judge === true && _rgMode !== 'd1') return { success: false, code: 'BUSY', reason: 'busy_retry', message: LB_LC.BUSY_MESSAGE };   // 設計105 改訂3：判定だけは d1 の reserve_many の中だけ（ledger で判定だけを書かせない）
    if (_rgMode === 'd1' && channel === 'change' && !(body && body.s3Change)) return { success: false, code: 'BUSY', reason: 'busy_retry', message: LB_LC.BUSY_MESSAGE };   // d1 の変更は changeReservationLine が旧の行を渡す（op change）。渡さずに来たら配線の誤り＝書かない
    // 残数チェックをLock内で実施（TOCTOU解消・F2）。対象＝予約日時で判定（翌月先取り・チケット期限も正しく・C1）。
    //   振替＝当日消化済みの独立枠なのでスキップ。変更＝呼び出し側(changeReservationLine)が旧行を先に changed へ
    //   落として残数集合から除外済み＝ここで別途 exclude は渡さない（同時刻の別sessionを過剰除外しない・C3）。
    // ペア来店人数：1 or 2 の整数のみ（既定1）。黙って丸めない＝不正値は予約を通さない。
    //   「ペア会員かどうか」は契約種別の文字列でなく実体（有効なペアpack）で判定する＝probeに委ねる。
    _LB_WS.at = 'att';
    var _att = (body.attendeeCount == null || body.attendeeCount === '') ? 1 : Number(body.attendeeCount);
    if (!(_att === 1 || _att === 2)) return { success: false, code: 'INVALID_ATTENDEE_COUNT', message: '来店人数の指定が不正です。' };
    var _kind = 'normal';
    _LB_WS.at = 'remain';
    if (channel !== 'transfer') {
      // 残数判定は probe 一本（合計残での通過を廃止：ペアは単一packに人数ぶんの空きが必要）
      rem = getBookableRemaining(custInfo.customerId, custInfo.contractType, custInfo.customerName, start.getTime(), undefined, _att, body.packKind);
      if (rem && (rem.packKind === 'pair' || rem.packKind === 'normal')) _LB_WS.pk = rem.packKind;   // 設計54：GAS が決めた消化先（Worker が同じ種別で判定する）
      if (!rem.ok) {
        //   ★設計105 §4-1：d1 で GAS の残数が NG のときだけ、台帳が D1 に追いついていない会員かを Worker に聞く（追いついていなければ誤った断りを出さない）
        if (_rgMode === 'd1') { var _lag = _lbS3LagRefuse(custInfo.customerId); if (_lag) return _lag; }
        return { success: false, code: rem.code || 'NO_REMAINING', message: rem.message || '予約可能な残数がありません。' };
      }
      _kind = rem.packKind || 'normal';   // 実際に消化する種別＝カレンダー種別・記録(book_type)と厳密に一致させる
      //   ★固定枠の自動予約だけ：その月の合計回数の上限（2026-10-25・方針A）。**ロックの内側で**数え直す。
      //     自動予約は1件ずつロックを取り直すので、途中で本人が予約すると外で数えた上限を超えうる（Codex関門②）。
      //     数えるのは本人のその月の予約（confirmed/consumed）のうち振替以外（振替は月の回数を使わない別枠）。
      _LB_WS.at = (body.autoBookCap == null) ? 'remain' : 'cap';   // 設計54
      if (body.autoBookCap != null && _lbIsFiniteNum(Number(body.autoBookCap))) {
        var _capSs = _lbResvSessions(custInfo.customerId);
        if (_capSs === null) return { success: false, code: 'REVIEW_REQUIRED', message: '予約情報の確認ができません。' };
        var _capFrom = new Date(start.getFullYear(), start.getMonth(), 1).getTime(), _capTo = new Date(start.getFullYear(), start.getMonth() + 1, 1).getTime(), _capN = 0;
        for (var _ci = 0; _ci < _capSs.length; _ci++) {
          var _cx = _capSs[_ci];
          if (_cx.channel !== 'transfer' && _cx.startAt >= _capFrom && _cx.startAt < _capTo) _capN++;
        }
        if (_capN >= Number(body.autoBookCap)) return { success: false, code: 'NO_REMAINING', message: 'ご契約の回数を超えるため、お取りしていません。' };
      }
    }
    _lap('残数チェック');
    // 施設キャパシティ競合（★通常予約はB1=地下のみ使用。1Fは初回体験のみ。billingも[RESERVED]はB1のみ参照）
    var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
    //   ★設計105 §4-1：d1 はカレンダーを読む前に Worker で確定する（GAS の残数・人数・消化先が決めた book_type を渡す）
    //   ★設計105 改訂3（reserve_many）：判定だけ。カレンダーの判定まで通ったら、Worker の確定・予定・台帳・通知のどれも呼ばずに判定の値を返す（M-2b）
    if (custInfo._s3Judge === true) {
      var _jng = _lbRsvJudgeCal(custInfo, body, channel, trainer, start, end, calB1, _lap);
      if (_jng) return _jng;
      return { success: true, trainerName: trainer.name, _s3Judged: { trainerId: String(trainer.id), startMs: start.getTime(), endMs: end.getTime(), sessMin: _sessMins,
        isTrial: _isTrial, att: _att, kind: _kind, typePrefix: _lbRsvTypePrefix(custInfo, channel, _kind, rem), channel: String(channel || '') } };
    }
    var _d1cf = null;
    if (_rgMode === 'd1') {
      _d1cf = (channel === 'change')
        ? _lbS3ChangeConfirm(custInfo, body, start, _sessMins, _lbRsvTypePrefix(custInfo, channel, _kind, rem))   // 旧→changed と新→booked を1つの batch（§4-2）
        : _lbS3ReserveConfirm(custInfo, body, channel, trainer, start, _sessMins, _lbRsvTypePrefix(custInfo, channel, _kind, rem), _att);
      if (!_d1cf.ok) return _d1cf.res;
    }
    var _calNg = (_d1cf && _d1cf.committed) ? null : _lbRsvJudgeCal(custInfo, body, channel, trainer, start, end, calB1, _lap);   // 送り直しで既に committed＝判定は済んでいる
    //   ★確定の後の OUTCOME_PENDING には印 _s3Pending（D1 は confirmed のまま＝変更なら旧の行は D1 で changed）。変更の呼び手が台帳の旧の行を戻さないため（関門② 重）
    if (_calNg) {
      if (!_d1cf) return _calNg;
      var _vr = _lbS3VoidThen(_d1cf.opId, _calNg);
      if (_vr.code === 'OUTCOME_PENDING') _vr._s3Pending = true;
      return _vr;
    }
    if (_d1cf) {
      _LB_WS.at = 'write';
      var _ar = _lbS3ReserveApply(_d1cf, { custInfo: custInfo, body: body, channel: channel, trainer: trainer, start: start, end: end, sessMin: _sessMins,
        isTrial: _isTrial, att: _att, kind: _kind, typePrefix: _lbRsvTypePrefix(custInfo, channel, _kind, rem), calB1: calB1, lap: _lap });
      if (!_ar.success && _ar.code === 'OUTCOME_PENDING') _ar._s3Pending = true;
      return _ar;
    }
    _LB_WS.at = 'write';
    // カレンダー登録（TECH_SPEC §5・末尾 _line で billingパーサ非破壊）※B1のみ＋トレーナーカレンダー

    // 予約種別プレフィックス：振替(channel) → レンタル(契約種別) → 通常 の優先順で決定。
    // レンタル＝トレーナーへの場所貸し。billing.gsがこのタイトルで2,000円計上・月額売上/トレーナー報酬から分離する。
    // 顧客体験（表示・通知・残数）は通常会員と一切変えず、カレンダータイトルのプレフィックスのみ切り替える。
    // 顧客ごとの契約種別をカレンダータイトルに反映（billingが種別別に計上）。優先＝振替>レンタル>モニター>通常。
    var typePrefix = _lbRsvTypePrefix(custInfo, channel, _kind, rem);   // 純粋関数（Codex#3：消化連動・レンタルは月額消化時に計上しない）。テスト=booking-rules
    // F-6：staging中はカレンダーが本番共有のため、テストマーカー[TEST]を先頭に付す→billingが計上から除外
    //   （billingは[RESERVED]/[消化]===0で判定するため、[TEST]接頭辞は素通り＝集計対象外になる）。残数側はstaging SSで隔離済み。
    var _testPfx = _lbIsStaging() ? '[TEST] ' : '';
    var capTitle = _lbRsvTitles(custInfo, trainer, typePrefix).b1;
    //   ★ペアは来店人数を説明欄に固定キーで記録する（billingがこれを読んで人数分を計上する）。
    //     タイトル側は 'ペア_' のまま＝book_type・タイトル分類器・修復処理・既存同期を壊さない（Codexレビュー 2026-10-05）。
    var desc = _lbRsvDesc(custInfo, trainer, channel, _kind, _att, _sessMins);   // 代行の監査（誰が代行したか）も含む
    var capEv = calB1.createEvent(capTitle, start, end, { description: desc });
    var capEvId = '';
    try { capEvId = capEv.getId(); } catch (eId) { Logger.log('eventId捕捉失敗（予約は継続）: ' + eId.message); }   // billing載せ替えのID接合用（決定0043）
    _lap('B1カレンダー登録');
    var tcal = CalendarApp.getCalendarById(trainer.email);
    var tEv = tcal ? tcal.createEvent(_lbRsvTitles(custInfo, trainer, typePrefix).tr, start, end, { description: desc }) : null;   // 巻き戻し用に参照保持
    var tEvId = ''; try { tEvId = tEv ? String(tEv.getId()) : ''; } catch (eT) { tEvId = ''; }   // 変更時に旧枠削除から新枠を守るためのID
    _lap('トレーナーカレンダー登録');

    // line_reservations に記録（既存 reservations は触らない）
    var resId = recordReservationLine({
      customerId: custInfo.customerId, customerName: custInfo.customerName,
      lineUserId: custInfo.lineUserId || '', trainer: trainer, start: start, channel: channel,
      calendarEventId: capEvId, bookType: typePrefix.replace(/_$/, ''),   // 種別（通常/モニター/レンタル/チケット/振替/ペア）＝会員表示用
      attendeeCount: _att,   // ペア来店人数（残数の人数回消化・billingの1名差額判定に使用）
      sessionMin: _sessMins  // 設計92：押さえた長さ（台帳の16列目・既にある予約の長さの唯一の出所）
    });
    _lap('SS記録');

    // ★体感短縮（TECH_SPEC §8.5）：重い空き枠再計算(invalidateCache)は確定フローから外し、warmupCache(10分毎)に委譲。
    //   表示反映は最大10分遅れるが、二重予約はB1競合＋リアルタイム照合(_lbCheckTrainerAvailable)で確実に防止済み。
    // 通知は非致命：予約行はコミット済みのため、通知が失敗しても success を覆さない（変更ロールバックの安全性の前提）。
    //   suppressNotify＝自動予約(固定パターン)等で個別通知を抑制し、呼出側でまとめて1通知する場合に立てる。
    if (!custInfo.suppressNotify) {
      try {
        _lbNotifyReservation(custInfo.lineUserId, trainer, start, end, custInfo.customerName, channel, custInfo.customerId, resId, _isTrial);   // 設計92：体験は kind から（長さから推し量らない・I-LIGHT4）
      } catch (e2) { Logger.log('通知失敗（予約は確定済み）: ' + e2.message); }
    }
    _lap('通知push');

    _LB_WRITE_CUST = { id: String(custInfo.customerId || '') };   // 設計45：会員IDだけ（応答には載せない）
    _LB_WS.at = 'ok';
    return { success: true, reservationId: resId, trainerName: trainer.name, calendarEventId: capEvId, trainerEventId: tEvId,
             sessionMin: _sessMins, isTrial: _isTrial };   // 設計92：押さえた長さと体験か（変更の通知・固定枠のまとめはこれを使う）
  } catch (e) {
    Logger.log('_lbReserveCore エラー: ' + e.message);
    // 台帳記録(recordReservationLine)等で失敗した場合、作成済みカレンダー予定を巻き戻す。
    //   放置すると「カレンダーに[RESERVED]が残るが台帳に無い＝枠占有・過小消化」の孤児予約になる（Codex・全経路保護）。
    try { if (typeof capEv !== 'undefined' && capEv) capEv.deleteEvent(); } catch (rb1) { Logger.log('B1予定の巻き戻し失敗: ' + rb1.message); }
    try { if (typeof tEv !== 'undefined' && tEv) tEv.deleteEvent(); } catch (rb2) { Logger.log('トレーナー予定の巻き戻し失敗: ' + rb2.message); }
    return { success: false, code: 'SERVER_ERROR', message: e.message };
  } finally {
    if (_lbOwnedLock) lock.releaseLock();
  }
}

// 予約確定（会員本人・LIFF）
function makeReservationLine(lineUserId, body) {
  var rec = getCustomerByLine(lineUserId);
  _lbWpMark('member');   // 設計45：会員名簿の読み
  if (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified') return { success: false, code: 'NOT_VERIFIED', message: '会員登録が必要です。' };
  var cstat = String(rec.data[MAP_COL.CONTRACT_STAT - 1] || '');
  if (cstat && cstat !== 'active') return { success: false, code: 'CONTRACT_INACTIVE', message: '現在ご予約いただけない契約状態です。' };
  var _cn = String(rec.data[MAP_COL.NAME - 1] || '会員');
  return _lbReserveCore({
    customerId: String(rec.data[MAP_COL.CUSTOMER_ID - 1]),
    customerName: _cn,
    contractType: _lbContractTypeOf(_cn) || String(rec.data[MAP_COL.CONTRACT_TYPE - 1] || ''),   // 契約から最新種別（総括C：自己予約のタイトル/計上を正す）・無ければmap値
    lineUserId: lineUserId,
    consecRule: true,   // ★顧客が自分で取る予約＝連続ルールを当てる（設計18 §3-6）
    enforceHorizon: true   // ★本人の操作＝予約できる最終日より先は作らない（設計25）
  }, body, 'line');
}

// #6 繰り返し予約：同じ曜日・時刻でN回分を一括作成（定期イベントは使わず各回独立予約）。
//   残数・容量は各回 _lbReserveCore が判定。作成できた回/できなかった回を返す（部分成功）。全体を1Lockで直列化。
//   ★2026-10-31 お客様向けは廃止（オーナー：お客様が選べる繰り返しは無くてよい）。画面の選択欄も消した（SHOW_CUSTOMER_REPEAT）。
//     中身は残す（戻すときはこのスイッチと画面のスイッチを両方 true に）。固定枠の自動予約・まとめて予約は別の経路で影響しない
var LB_CUSTOMER_RECURRING = false;
function makeRecurringReservationLine(lineUserId, body) {
  if (LB_CUSTOMER_RECURRING !== true) return { success: false, code: 'RECURRING_DISABLED', message: '繰り返し予約の受付は終了しました。お手数ですが1件ずつ（または「まとめて予約」で）お取りください。' };
  var rec = getCustomerByLine(lineUserId);
  if (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified') return { success: false, code: 'NOT_VERIFIED', message: '会員登録が必要です。' };
  var cstat = String(rec.data[MAP_COL.CONTRACT_STAT - 1] || '');
  if (cstat && cstat !== 'active') return { success: false, code: 'CONTRACT_INACTIVE', message: '現在ご予約いただけない契約状態です。' };
  var _cn = String(rec.data[MAP_COL.NAME - 1] || '会員');
  var custInfo = { customerId: String(rec.data[MAP_COL.CUSTOMER_ID - 1]), customerName: _cn,
    contractType: _lbContractTypeOf(_cn) || String(rec.data[MAP_COL.CONTRACT_TYPE - 1] || ''), lineUserId: lineUserId,
    consecRule: true,   // ★顧客が自分で取る予約＝連続ルールを当てる（設計18 §3-6）
    enforceHorizon: true   // ★全回に付ける＝予約できる最終日より先の回は作らない（設計25・2026-10-31 オーナー「2回目以降も先は作らない」）
  };
  // 繰り返しは常に通常経路（1名・normal）で作る。ペアは来店人数を回ごとに選ぶ必要があるため、この経路では
  //   ペアpackを消化させない（契約種別の文字列で会員を弾くのではなく、消化先を固定して安全にする）。
  var start0 = new Date(body.startISO);
  if (isNaN(start0.getTime())) return { success: false, code: 'BAD_REQUEST', message: '予約時間が不正です。' };
  //   ★1回目（画面で選んだ枠）が予約できる最終日より先なら、1件も作らずに止める（設計25・関門①）。
  //     2回目以降も各回で止める（custInfo の印）。先の回は skipped に NOT_OPEN_YET で返り、画面は件数を分けて出す
  var _hzNg0 = _lbHorizonGate(start0.getTime());
  if (_hzNg0) return _hzNg0;
  var occ = _lbRecurringStartMs(start0.getTime(), body.repeatCount, 7, 8);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { success: false, code: 'BUSY', message: '混み合っています。少し時間をおいて再度お試しください。' };
  var created = [], skipped = [];
  try {
    for (var k = 0; k < occ.length; k++) {
      var iso = new Date(occ[k]).toISOString();
      var r = _lbReserveCore(custInfo, { trainerId: body.trainerId, startISO: iso, attendeeCount: 1, packKind: 'normal' }, 'line');   // 同一Lockを共有・繰り返しは通常経路固定
      if (r && r.success) created.push({ startISO: iso });
      else skipped.push({ startISO: iso, code: (r && r.code) || 'ERROR', message: (r && r.message) || '' });
    }
  } finally { lock.releaseLock(); }
  var notOpen = skipped.filter(function (x) { return x.code === 'NOT_OPEN_YET'; }).length;
  return { success: created.length > 0, created: created, createdCount: created.length, skipped: skipped, skippedCount: skipped.length, notOpenCount: notOpen };
}

// ============================================================
// 振替権（#9・6日猶予）：当日キャンセルで1件付与・6日有効・使用で消費。専用シート transfer_credits。
//   列：customer_id(1) / granted_at(2) / expires_at(3) / used_at(4) / source_reservation_id(5)
// ============================================================
var LB_TCREDIT_SHEET = 'transfer_credits';
var LB_TRANSFER_GRACE_DAYS = 6;
function _lbTcreditSheet() {
  var ss = _lbSs(); var sh = ss.getSheetByName(LB_TCREDIT_SHEET);
  if (!sh) { sh = ss.insertSheet(LB_TCREDIT_SHEET); sh.getRange(1, 1, 1, 6).setValues([['customer_id', 'granted_at', 'expires_at', 'used_at', 'source_reservation_id', 'note']]); }   // note＝無効化の履歴（設計24）
  return sh;
}
// 当日キャンセル時に振替権を1件付与（有効期限＝キャンセル日＋6日の終わり）。
//   source_reservation_id で冪等（同一キャンセルの再実行で二重付与しない・Codex#3,4）。Lockはキャンセル側/呼出側で担保。
//   grantedAtMs・expiresAtMs（設計105 S3）：d1 の間は Worker が決めた時刻をそのまま書く（D1 の行と照合が合うように）。無ければ今どおり
function _lbGrantTransferCredit(customerId, sourceResId, grantedAtMs, expiresAtMs) {
  var tz = SETTINGS.TIMEZONE, now = grantedAtMs ? new Date(Number(grantedAtMs)) : new Date();
  var exp = expiresAtMs ? new Date(Number(expiresAtMs)) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + LB_TRANSFER_GRACE_DAYS, 23, 59, 59);   // 6日後の終日まで有効
  var sh = _lbTcreditSheet();
  var src = String(sourceResId || '');
  if (src && sh.getLastRow() >= 2) {   // 冪等：同一source既存ならスキップ
    var ex = sh.getRange(2, 5, sh.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < ex.length; i++) { if (String(ex[i][0]) === src) return; }
  }
  sh.appendRow([String(customerId), Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm'), Utilities.formatDate(exp, tz, 'yyyy/MM/dd HH:mm'), '', src]);
}
// 会員の有効な振替権（未使用・未失効）を返す { available, nextExpiryMs, nextExpireLabel }。
function _lbTransferCreditsFor(customerId, lang) {
  var sh = _lbSheet(LB_TCREDIT_SHEET); if (!sh || sh.getLastRow() < 2) return { available: 0, nextExpiryMs: null, nextExpireLabel: '' };
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  var rows = [], cid = String(customerId);
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][0]) !== cid) continue;
    var g = _lbParseResvDate(v[i][1]), e = _lbParseResvDate(v[i][2]), u = v[i][3] ? _lbParseResvDate(v[i][3]) : null;
    if (!v[i][3] && !e) Logger.log('⚠️ transfer_credits 行' + (i + 2) + ' 期限parse不能（cid=' + cid + '）→要確認。');   // 未使用なのに期限不正＝静かに消さず可視化（Codex#8）
    rows.push({ grantedMs: g ? g.getTime() : 0, expiresMs: e ? e.getTime() : 0, usedMs: u ? u.getTime() : 0, rowIndex: i + 2 });
  }
  var st = _lbTransferCreditState(rows, new Date().getTime());
  return { available: st.available, nextExpiryMs: st.nextExpiryMs, nextExpireLabel: st.nextExpiryMs ? _lbFmtDateShort(new Date(st.nextExpiryMs), lang) : '' };
}
// 有効な振替権を1件（最短失効を優先）消費して used_at を刻む。ok:false=有効な権利なし。rowIndexを返す（予約失敗時のrevert用）。
//   ★呼出側でScriptLockを保持したまま「再確認→消費→予約→（失敗なら復元）」を直列化すること（Codex#1,2）。
function _lbUseTransferCredit(customerId) {
  var sh = _lbSheet(LB_TCREDIT_SHEET); if (!sh || sh.getLastRow() < 2) return { ok: false };
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  var cid = String(customerId), nowMs = new Date().getTime(), best = -1, bestExp = null;
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][0]) !== cid) continue;
    if (v[i][3]) continue;                                   // 使用済み
    var e = _lbParseResvDate(v[i][2]); var em = e ? e.getTime() : 0;
    if (!(em >= nowMs)) continue;                            // 失効
    if (bestExp === null || em < bestExp) { bestExp = em; best = i + 2; }   // 最短失効を消費
  }
  if (best < 0) return { ok: false };
  sh.getRange(best, 4).setValue(Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm'));
  return { ok: true, rowIndex: best };
}
// 消費した振替権を戻す（予約が成立しなかった時の補償・Codex#2）。同一Lock内で呼ぶ。
function _lbRevertTransferCredit(rowIndex) {
  if (!(rowIndex > 1)) return;
  var sh = _lbSheet(LB_TCREDIT_SHEET); if (!sh) return;
  sh.getRange(rowIndex, 4).setValue('');   // used_at をクリア＝未使用に戻す
}

// 振替の権利＝「当日消化した通常予約数 ＞ 既存の有効な振替数」。振替のキャンセル(consumed)は通常消化を増やさない＝
//   振替の振替(再振替)を止める。無料キャンセルの振替(cancelled)は権利を消費しない＝再申込可。
function _lbTransferEligibility(customerId) {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh || sh.getLastRow() < 2) return { allowed: false, consumedRegular: 0, activeTransfer: 0 };
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(12, sh.getLastColumn())).getValues();
  var cr = 0, at = 0, cid = String(customerId);
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][2]) !== cid) continue;                 // col3=customer_id
    var ch = String(v[i][9] || ''), st = String(v[i][6] || '');   // col10=channel, col7=status
    if (ch === 'transfer') { if (st === 'confirmed' || st === 'consumed') at++; }   // 有効な振替（当日消化した振替も権利を使い切る）
    else if (st === 'consumed') cr++;                       // 当日消化した通常予約＝振替の権利
  }
  return { allowed: cr > at, consumedRegular: cr, activeTransfer: at };
}

// 振替予約（当日消化後の振替・5,500円手動請求・残数は消化しない・タイトル「振替_」）
function makeTransferReservationLine(lineUserId, body) {
  var rec = getCustomerByLine(lineUserId);
  if (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified') return { success: false, code: 'NOT_VERIFIED', message: '会員登録が必要です。' };
  var _cn2 = String(rec.data[MAP_COL.NAME - 1] || '会員');
  var customerId = String(rec.data[MAP_COL.CUSTOMER_ID - 1]);
  if (String(rec.data[MAP_COL.CONTRACT_STAT - 1] || '') === 'expired') return { success: false, code: 'CONTRACT_INACTIVE', message: '現在のご契約では振替をお受けできません。担当トレーナーへご連絡ください。' };   // 退会会員は不可（Codex#6）
  //   ★振替先の日付がどれかの契約期間に入っていること（2026-10-29 Codex 関門②）。振替は残数・契約期間の判定を通らない（_lbReserveCore の channel==='transfer'）。
  //     G列は「終わっていない契約が1つでもあれば active」になった（開始前の契約も含む）ため、契約の切れ目（例：11月末で終わり1月から次）に
  //     G列だけを見ると12月の振替が通ってしまう。権利を消費する前に止める。
  //     移行ギャップ（契約行が揃っていない）のときは判定を保留する＝従来どおり（syncContractStatus と同じ扱い）。
  var _tStart = new Date(body && body.startISO);
  var _tRows = _lbContractRowsAll(_cn2, _lbPhoneByCustomerId(customerId), true, customerId);   // 確定処理＝最新の契約を読む（通常予約と同じ・Codex）
  if (!isNaN(_tStart.getTime()) && !_tRows.migrationGap && !_lbInSomeContractPeriod(_tRows, _tStart.getTime())) {
    return { success: false, code: 'OUT_OF_CONTRACT', message: 'ご契約期間外の日時は振替をお受けできません。担当トレーナーへご連絡ください。' };
  }
  // #9：有効な振替権（当日キャンセルで付与・6日有効）がある時だけ振替可。ScriptLockで「消費→予約→失敗時復元」を原子化（Codex#1,2）。
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { success: false, code: 'BUSY', message: '混み合っています。少し時間をおいて再度お試しください。' };
  try {
    var _hzNgT = _lbHorizonGate(new Date(body.startISO).getTime());   // ★権利を使う前に止める（設計25）
    if (_hzNgT) return _hzNgT;
    var use = _lbUseTransferCredit(customerId);   // 先に権利を確保（Lock内＝二重消費・二重予約を防止）
    if (!use.ok) return { success: false, code: 'NO_TRANSFER_ENTITLEMENT', message: '有効な振替権がありません。振替は当日キャンセルから6日以内にご利用いただけます。' };
    var res = _lbReserveCore({
      customerId: customerId,
      customerName: _cn2,
      contractType: _lbContractTypeOf(_cn2) || String(rec.data[MAP_COL.CONTRACT_TYPE - 1] || ''),
      lineUserId: lineUserId,
      consecRule: true,   // ★顧客が自分で取る予約＝連続ルールを当てる（設計18 §3-6）
      enforceHorizon: true   // ★本人の操作（設計25）
    }, body, 'transfer');   // 同一Lockを共有（_lbReserveCoreはhasLock時に再取得しない）
    if (!(res && res.success)) _lbRevertTransferCredit(use.rowIndex);   // 予約不成立→権利を未使用に戻す
    return res;
  } finally {
    lock.releaseLock();
  }
}

// 予約確定（トレーナー代理・案B認証済 trainer・DESIGN §4.7）
function makeReservationLineProxy(trainer, body) {
  var customerId = String(body.customerId || '').trim();
  if (!customerId) return { success: false, code: 'BAD_REQUEST', message: '対象customerId必須' };
  // customer_line_map から顧客情報（line_user_id は無くても可＝LINE未登録顧客の代理）
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  var name = '会員', custLine = '', custTrainerId = '', custType = '', custPhone = '', found = false;
  if (sh) {
    var last = sh.getLastRow();
    if (last >= 2) {
      var values = sh.getRange(2, 1, last - 1, MAP_COL.NOTE).getValues();
      for (var i = 0; i < values.length; i++) {
        if (String(values[i][MAP_COL.CUSTOMER_ID - 1]) === customerId) {
          name = String(values[i][MAP_COL.NAME - 1] || '会員');
          custLine = String(values[i][MAP_COL.LINE_USER_ID - 1] || '');
          custTrainerId = String(values[i][MAP_COL.TRAINER_ID - 1] || '');
          custType = String(values[i][MAP_COL.CONTRACT_TYPE - 1] || '');
          custPhone = String(values[i][MAP_COL.PHONE - 1] || '');
          found = true; break;
        }
      }
    }
  }
  if (!found) return { success: false, code: 'NOT_FOUND', message: '対象の会員が見つかりません。' };
  // 権限：この会員の担当トレーナーのみ代行可（担当未設定なら任意トレーナー可）。他担当への水平越権を遮断（Codex#8）。オーナーは全顧客可。
  if (!_lbTrainerMaySeeCustomer(trainer, custTrainerId)) return { success: false, code: 'FORBIDDEN', message: 'この会員の担当トレーナーのみ代行予約ができます。' };   // 判定は1か所に寄せる（名簿から読んだ直後＝実在は確認済み）
  var _ctFb = custType;   // 種別＝map優先（customerId精密）。空欄は電話で同名を絞った契約から（氏名単独フォールバックはしない・Codex#2）。
  if (!_ctFb) { var _c = _lbFindContract(name, custPhone); _ctFb = (_c && _c.cols.type >= 0) ? String(_c.row[_c.cols.type] || '') : ''; }
  return _lbReserveCore({ customerId: customerId, customerName: name, lineUserId: custLine, contractType: _ctFb,
    actingTrainer: (trainer && trainer.name) || '', actingTrainerId: (trainer && trainer.trainerId) || '' }, body, 'trainer_manual');
}

// 非LINE会員の代理登録：LINEを使わない/電話取得できない会員を customer_line_map に登録（line_user_idなし・verified）。
//   これでトレーナーの担当一覧に出て、代行予約＋残数追跡が可能になる。契約(氏名+電話)照合で実在会員のみ・冪等。
//   オーナーがGASエディタで実行、または管理UIから。generated customerId は selfRegister と同形式（C+時刻）。
// ★GASエディタから使う実行用ランナー：下の「氏名」「電話」を書き換えてこの関数を実行する。
//   （addOfflineMember を直接「実行」すると引数が渡らず何も起きないため、必ずこのランナーを使う）。
function runAddOfflineMember() {
  var 氏名 = '';   // ← 例：'山田太郎'（非LINE会員の氏名）
  var 電話 = '';   // ← 電話があれば入れる。無ければ空のまま
  if (!String(氏名).trim()) { Logger.log('⛔ 上の 氏名 に会員名を入れてから runAddOfflineMember を実行してください（addOfflineMemberの直接実行は不可）。'); return; }
  var r = addOfflineMember(氏名, 電話);
  Logger.log('addOfflineMember 結果: ' + JSON.stringify(r));
  return r;
}

function addOfflineMember(name, phone) {
  name = String(name || '').trim();
  if (!name) { Logger.log('⛔ addOfflineMember: 氏名が空です。GASエディタからは runAddOfflineMember（氏名を記入）を実行してください。'); return { success: false, code: 'BAD_REQUEST', message: '氏名を入れてください。' }; }
  var c = _lbFindContract(name, phone);
  if (!c) return { success: false, code: 'NOT_FOUND', message: '契約が見つかりません。氏名（＋電話）をご確認ください。' };
  var kind = (c.cols.type >= 0) ? String(c.row[c.cols.type] || '') : '';
  var trId = _lbTrainerIdByName((c.cols.trainer >= 0) ? String(c.row[c.cols.trainer] || '') : '');
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return { success: false, code: 'NO_SHEET', message: 'customer_line_map未作成' };
  var phoneN = _lbNormPhone(phone), targetName = _lbNormName(name);
  var _wl = _lbTakeWriteLock('offline');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { return (_lbWlFlush(), _lbWlBusy()); }
  var lock = _wl.lock;
  try {
    var last = sh.getLastRow();
    if (last >= 2) {   // 冪等：氏名(＋電話)一致の既存があればそのcustomerIdを返す
      var vals = sh.getRange(2, 1, last - 1, MAP_COL.NOTE).getValues();
      for (var i = 0; i < vals.length; i++) {
        if (_lbNormName(vals[i][MAP_COL.NAME - 1]) === targetName && (!phoneN || _lbNormPhone(vals[i][MAP_COL.PHONE - 1]) === phoneN)) {
          return { success: true, customerId: String(vals[i][MAP_COL.CUSTOMER_ID - 1]), name: name, existing: true };
        }
      }
    }
    var customerId = 'C' + Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyyMMddHHmmss');
    var row = sh.getLastRow() + 1;
    sh.getRange(row, MAP_COL.CUSTOMER_ID).setValue(sanitizeCell(customerId));
    sh.getRange(row, MAP_COL.NAME).setValue(sanitizeCell(name));
    if (phoneN) sh.getRange(row, MAP_COL.PHONE).setValue(phoneN);
    if (kind) sh.getRange(row, MAP_COL.CONTRACT_TYPE).setValue(sanitizeCell(kind));
    if (trId) sh.getRange(row, MAP_COL.TRAINER_ID).setValue(trId);
    sh.getRange(row, MAP_COL.AUTH_STATE).setValue('verified');   // LINE無しでも会員として扱う＝担当一覧・代行・残数が有効に
    sh.getRange(row, MAP_COL.LINKED_AT).setValue(Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm'));
    Logger.log('addOfflineMember: ' + name + ' を非LINE会員として登録（customerId=' + customerId + '・担当' + trId + '・種別' + kind + '）');
    return { success: true, customerId: customerId, name: name, existing: false };
  } finally { if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */ _lbWlFlush(); }   // 設計47：放した後に数を書く
}

// ============================================================
// 未登録客の枠確保（LINE管理画面・トレーナー/オーナー限定）
//   予約枠(makeAdminBooking)：本予約書式 [RESERVED] 種別_担当姓_お名前様_line を B1＋トレーナーcal に作成。
//     customerId/契約は不要（カレンダーのみ）＝会員登録後に syncExistingReservations がフルネーム一致で
//     自動紐付け→残数へ計上。※体験/カウンセリングは同期の isSessionKind 外＝枠確保のみ（残数非計上・正当）。
//   ブロック(makeBlock)：ブロック_ラベル を B1＋トレーナーcal に作成＝施設/担当の枠を塞ぐ（空き枠から除外）。
//   どちらも二重予約チェック（B1競合＋トレーナー空き＋過去/horizon上限）を先に通す（fail-closed）。
//   台帳(line_reservations)には書かない＝残数モデルは触れず、カレンダーのみ。billingは[RESERVED]をB1で拾う。
// ============================================================
var LB_ADMIN_KINDS = { '体験':1, '通常':1, 'モニター':1, 'レンタル':1 };   // 未登録客の枠に使う実在種別のみ（billing CONTENT_TYPES準拠）。通常/モニターは登録後に残数計上、体験は枠確保のみ、レンタルは場所貸し(残数非計上・billing-2000)。チケットは通常の残数フローで扱う。

// 入力サニタイズ：'_'（書式区切り）を全角へ退避、改行除去、末尾「様」除去、数式無害化(sanitizeCell)。
function _lbAdminSanitize(s) {
  var t = String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').replace(/_/g, '＿');
  t = t.replace(/^\s+|\s+$/g, '').replace(/\s+/g, ' ');
  return String(sanitizeCell(t)).replace(/様+$/, '');
}

// 日時・トレーナー・権限・競合を検証（枠作成の共通ガード）。ok時 {ok,start,end,tr,calB1}。
// kind＝枠の種別。'体験' は実際に TRIAL_SESSION_MINUTES（90分）押さえる。
//   表示・案内は60分のままだが、カウンセリングと館内案内で実際は60分で終わらないため（2026-09-26）。
//   体験サイト(コード.js)だけに入れていたので、トレーナーが管理画面から取る枠が60分のままだった。
//   noCal：カレンダーを読まない（設計105 S3 の d1：B1 の重なりは Worker の確定の後に _lbAdminB1Busy で読む）
function _lbAdminSlotGuard(trainer, trainerId, startISO, kind, noCal) {
  var tr = _lbTrainerById(String(trainerId || ''));
  if (!tr) return { ok:false, code:'BAD_REQUEST', message:'担当が正しくありません。' };
  // 権限：オーナーは任意トレーナー可／一般トレーナーは自分の担当枠のみ（水平越権を遮断）
  if (!_lbIsOwnerRole(trainer) && String(tr.id) !== String((trainer && trainer.trainerId) || ''))
    return { ok:false, code:'FORBIDDEN', message:'ご自身の担当枠のみ作成できます。' };
  if (!startISO) return { ok:false, code:'BAD_REQUEST', message:'日時が指定されていません。' };
  var start = new Date(startISO);
  if (isNaN(start.getTime())) return { ok:false, code:'BAD_REQUEST', message:'日時が正しくありません。' };
  var nowMs = new Date().getTime();
  if (start.getTime() < nowMs) return { ok:false, code:'PAST_TIME', message:'過去の時間には作成できません。' };
  if (start.getTime() > nowMs + 400 * 86400000) return { ok:false, code:'TOO_FAR', message:'指定日時が遠すぎます。' };
  var _mins = (String(kind || '').indexOf('体験') >= 0)
    ? (SETTINGS.TRIAL_SESSION_MINUTES || SETTINGS.SESSION_MINUTES) : SETTINGS.SESSION_MINUTES;
  var end = new Date(start.getTime() + _mins * 60000);
  var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  if (!calB1) return { ok:false, code:'NO_CALENDAR', message:'カレンダーを取得できませんでした。' };
  if (!noCal && _lbAdminB1Busy(calB1, start, end)) return { ok:false, code:'SLOT_TAKEN', message:LB_ADMIN_TAKEN };
  return { ok:true, start:start, end:end, tr:tr, calB1:calB1 };
}
var LB_ADMIN_TAKEN = 'この時間帯はすでに予定が入っています。別の時間をお選びください。';
// 施設B1(capacity-1)の競合のみで二重予約を防ぐ。出勤シフト内外は問わない＝トレーナーの意図的な枠確保
//   （翌月シフト提出前の先取り・特別対応も許可）。[消化]は席開放で除外。rid（設計105 S3）の自分の予定は除く
function _lbAdminB1Busy(calB1, start, end, rid) {
  var b1busy = calB1.getEvents(start, end).filter(function (ev) {
    if (String(ev.getTitle()).indexOf('[消化]') === 0) return false;
    if (rid && _lbS3IsMine(ev, rid)) return false;
    return _lbEventOverlaps(ev, start.getTime(), end.getTime());   // 接するだけの予定は競合にしない（2026-09-26）
  });
  return b1busy.length > 0;
}

function makeAdminBooking(trainer, body) {
  var custName = _lbAdminSanitize(body.customerName);
  var kind = String(body.kind || '通常').replace(/^\s+|\s+$/g, '');
  if (!custName) return { success:false, code:'BAD_REQUEST', message:'お名前を入力してください。' };
  if (!LB_ADMIN_KINDS[kind]) return { success:false, code:'BAD_KIND', message:'種別が正しくありません。' };
  var lock = LockService.getScriptLock(); if (!lock.tryLock(10000)) return { success:false, code:'BUSY', message:'混み合っています。少し待って再度お試しください。' };
  try {
    //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var g = _lbAdminSlotGuard(trainer, body.trainerId, body.startISO, kind, _rg.mode === 'd1');   // 体験は90分押さえる
    if (!g.ok) return { success:false, code:g.code, message:g.message };
    var lastName = g.tr.name.split(' ')[0];
    var _testPfx = _lbIsStaging() ? '[TEST] ' : '';
    var capTitle = _testPfx + '[RESERVED] ' + kind + '_' + lastName + '_' + _lbWithSama(custName) + '_line';
    var desc = '担当：' + g.tr.name + '\nchannel：admin_hold\n未登録客の枠確保（会員登録後に同期で残数計上）\n作成：' + ((trainer && trainer.name) || '') + '(' + ((trainer && trainer.trainerId) || '') + ')';
    //   設計90：体験の枠は紹介者（作った人）を説明欄に残し、体験の記録に1行（LB_TRIAL_LOG が on のときだけ）
    var _trialOn = (kind === '体験' && typeof _lbTrialLogOn === 'function' && _lbTrialLogOn());
    if (_trialOn) desc += '\n紹介：' + ((trainer && trainer.trainerId) || '');
    var _b1Ev;
    if (_rg.mode === 'd1') {   // 設計105 §4-1：Worker で確定 → B1 の重なり（NG は void）→ 予定（lbrid・印）→ 2回目の読み → ack commit
      var _h = _lbS3Hold({ op: 'admin_hold', opId: body.opId, trainer: trainer, g: g, b1Title: capTitle, trTitle: _testPfx + '✅ ' + custName + '様｜セッション_line',
        desc: desc, bookType: kind, guest: custName, channel: 'admin_hold' });
      if (!_h.ok) return _h.res;
      _b1Ev = _h.b1Ev;
    } else {
    _b1Ev = g.calB1.createEvent(capTitle, g.start, g.end, { description: desc });
    var tcal = CalendarApp.getCalendarById(g.tr.email);
    if (tcal) tcal.createEvent(_testPfx + '✅ ' + custName + '様｜セッション_line', g.start, g.end, { description: desc });
    }
    if (_trialOn) { try { _lbTrialOnAdmin(trainer, g, _b1Ev, custName); } catch (eTr) {} }
    Logger.log('makeAdminBooking: ' + capTitle + ' @ ' + Utilities.formatDate(g.start, SETTINGS.TIMEZONE, 'MM/dd HH:mm'));
    return { success:true, title: capTitle, kind: kind, customerName: custName, trainerName: g.tr.name,
      start: Utilities.formatDate(g.start, SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm') };
  } finally { lock.releaseLock(); }
}

// ============================================================
// 自分が作った「未登録客の枠」「ブロック」を一覧・削除する
//   これらは台帳に書かない＝顧客詳細のキャンセルでは消せず、Googleカレンダーを
//   直接開くしかなかった。管理画面で完結させる。
//   ★消せるのは admin_hold（未登録客の枠）と block（枠を塞ぐ）だけ。
//     会員の本予約は絶対に消さない（誤操作で予約を失わせない）。
//   ★一般トレーナーは自分が作ったものだけ。オーナー/管理者は全部。
// ============================================================
function _lbAdminSlotKind(desc) {
  var d = String(desc || '');
  if (d.indexOf('admin_hold') >= 0) return 'hold';
  if (d.indexOf('block：') >= 0) return 'block';
  return '';
}
function listAdminSlots(lineUserId) {
  var tr = requireTrainer(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナーのみ利用できます。' };
  var isOwner = _lbIsOwnerRole(tr), tz = SETTINGS.TIMEZONE, now = new Date();
  var endD = new Date(now.getTime() + 120 * 86400000);   // 先の分も消せるよう広めに見る
  var cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  if (!cal) return { success: false, code: 'NO_CALENDAR', message: 'カレンダーを取得できませんでした。' };
  var evs = cal.getEvents(now, endD), out = [];
  for (var i = 0; i < evs.length; i++) {
    var desc = ''; try { desc = String(evs[i].getDescription() || ''); } catch (e) {}
    var kind = _lbAdminSlotKind(desc);
    if (!kind) continue;
    // 一般トレーナーは自分が作ったものだけ（descの「作成：名前(ID)」で判定）
    if (!isOwner && desc.indexOf('(' + tr.trainerId + ')') < 0) continue;
    var st = evs[i].getStartTime();
    var id = ''; try { id = String(evs[i].getId()); } catch (e) { continue; }   // IDが取れない予定は対象外
    var item = { id: id, kind: kind, title: String(evs[i].getTitle()),
               when: _lbFmtWhenJa(st), startISO: st.toISOString() };
    //   設計82 改訂2：未登録客の枠の今の担当（題の姓が1人に決まり、替えられる種別のときだけ。空＝画面は［担当を替える］を出さない）
    if (kind === 'hold') { try { item.trainerId = _lbRaHoldTrainerId(item.title, desc); } catch (eRa) { item.trainerId = ''; } }
    out.push(item);
  }
  out.sort(function (a, b) { return a.startISO < b.startISO ? -1 : 1; });
  return { success: true, isOwner: isOwner, slots: out };
}

//   ★設計105 S3：ロックを取ってモードを読む（今まではロックが無かった＝仮押さえ・ブロックの作成と同じロックで並べる）
function deleteAdminSlot(lineUserId, eventId, opts) {
  var tr = requireTrainer(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナーのみ利用できます。' };
  if (!eventId) return { success: false, code: 'BAD_REQUEST', message: '対象が指定されていません。' };
  var lock = LockService.getScriptLock(); if (!lock.tryLock(10000)) return { success:false, code:'BUSY', message:'混み合っています。少し待って再度お試しください。' };
  try {
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var mode = _rg.mode;
  var cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  if (!cal) return { success: false, code: 'NO_CALENDAR', message: 'カレンダーを取得できませんでした。' };
  var ev = null; try { ev = cal.getEventById(String(eventId)); } catch (e) { ev = null; }
  if (!ev) return { success: false, code: 'NOT_FOUND', message: 'この予定は見つかりませんでした（既に削除された可能性があります）。' };

  var desc = ''; try { desc = String(ev.getDescription() || ''); } catch (e) {}
  var kind = _lbAdminSlotKind(desc);
  // ★本予約は絶対に消さない
  if (!kind) return { success: false, code: 'NOT_ADMIN_SLOT', message: 'これはお客様のご予約です。顧客の画面からキャンセルしてください。' };
  if (!_lbIsOwnerRole(tr) && desc.indexOf('(' + tr.trainerId + ')') < 0) {
    return { success: false, code: 'FORBIDDEN', message: 'ご自身が作成した枠のみ削除できます。' };
  }

  var title = String(ev.getTitle()), start = ev.getStartTime(), tz = SETTINGS.TIMEZONE;
  // 既に会員の予約として台帳に取り込まれていないか（取り込み後は残数に影響するため通常のキャンセル経路へ）
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (sh && sh.getLastRow() > 1) {
    var key = Utilities.formatDate(start, tz, 'yyyyMMddHHmm');
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 11).getValues();
    for (var j = 0; j < v.length; j++) {
      if (String(v[j][6]) !== 'confirmed') continue;
      var d = _lbParseResvDate(v[j][0]);
      if (d && Utilities.formatDate(d, tz, 'yyyyMMddHHmm') === key) {
        return { success: false, code: 'ALREADY_LINKED',
                 message: 'この枠は既にお客様のご予約として登録されています（' + String(v[j][1]) + '様）。顧客の画面からキャンセルしてください。' };
      }
    }
  }

  //   ★設計105 §4-1：d1 は Worker で cancelled にしてから消す（枠を空けるだけ＝カレンダーで判定しない・void は使わない）
  var _d1 = null;
  if (mode === 'd1') {
    _d1 = _lbS3ReleaseConfirm('release', opts && opts.opId, _lbIsOwnerRole(tr) ? 'owner' : 'trainer', { b1EventId: String(eventId) }, start.getTime());
    if (!_d1.ok) return _d1.res;
  }
  // 担当カレンダー側の対になる予定も消す（枠作成時に同時刻で作っている）
  var removedTrainer = 0, _trFail = false;
  for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) {
    var trn = CALENDAR_IDS.TRAINERS[t];
    if (!trn.email) continue;
    var tcal = null; try { tcal = CalendarApp.getCalendarById(trn.email); } catch (e) { tcal = null; }
    if (!tcal) continue;
    try {
      var end = new Date(start.getTime() + SETTINGS.SESSION_MINUTES * 60000);
      tcal.getEvents(start, end).forEach(function (te) {
        if (te.getStartTime().getTime() !== start.getTime()) return;   // 同時刻のみ
        var tt = String(te.getTitle());
        var same = (kind === 'block') ? (tt === title)
                 : (tt.indexOf('✅') === 0 && tt.indexOf('_line') >= 0);   // 枠はトレーナーcalでは ✅…_line
        if (!same) return;
        try { te.deleteEvent(); removedTrainer++; } catch (e2) { _trFail = true; Logger.log('担当cal削除失敗: ' + e2.message); }
      });
    } catch (e3) { _trFail = true; Logger.log('担当cal走査失敗: ' + e3.message); }
  }

  if (_d1) {   // d1：B1 が消せなくても D1 では空いている＝job を拾い役へ渡して成功（枠はカレンダーで塞がったまま＝安全側）
    var _b1Ok = true; try { ev.deleteEvent(); } catch (e5) { _b1Ok = false; }
    if (!_lbS3ReleaseApply(_d1, { cal_b1: _b1Ok, cal_trainer: !_trFail })) return _lbS3Ng('OUTCOME_PENDING');
  } else {
  try { ev.deleteEvent(); } catch (e4) { return { success: false, code: 'DELETE_FAILED', message: '削除できませんでした：' + e4.message }; }
  }
  Logger.log('deleteAdminSlot: ' + title + ' @ ' + Utilities.formatDate(start, tz, 'MM/dd HH:mm') + '（担当cal ' + removedTrainer + '件）');
  return { success: true, title: title, when: _lbFmtWhenJa(start), trainerRemoved: removedTrainer };
  } finally { lock.releaseLock(); }
}

function makeBlock(trainer, body) {
  var label = _lbAdminSanitize(body.label);
  var lock = LockService.getScriptLock(); if (!lock.tryLock(10000)) return { success:false, code:'BUSY', message:'混み合っています。少し待って再度お試しください。' };
  try {
    //   ★設計105 S3：モードを読む（ロックの後）
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var g = _lbAdminSlotGuard(trainer, body.trainerId, body.startISO, undefined, _rg.mode === 'd1');
    if (!g.ok) return { success:false, code:g.code, message:g.message };
    var _testPfx = _lbIsStaging() ? '[TEST] ' : '';
    var title = _testPfx + 'ブロック_' + (label || '仮押さえ');
    var desc = '担当：' + g.tr.name + '\nblock：枠確保（施設/担当）\n作成：' + ((trainer && trainer.name) || '') + '(' + ((trainer && trainer.trainerId) || '') + ')';
    if (_rg.mode === 'd1') {   // 設計105 §4-1（makeAdminBooking と同じ並び）
      var _h = _lbS3Hold({ op: 'block', opId: body.opId, trainer: trainer, g: g, b1Title: title, trTitle: title, desc: desc, bookType: '', guest: '', channel: 'block' });
      if (!_h.ok) return _h.res;
    } else {
    g.calB1.createEvent(title, g.start, g.end, { description: desc });
    var tcal = CalendarApp.getCalendarById(g.tr.email);
    if (tcal) tcal.createEvent(title, g.start, g.end, { description: desc });
    }
    Logger.log('makeBlock: ' + title + ' @ ' + Utilities.formatDate(g.start, SETTINGS.TIMEZONE, 'MM/dd HH:mm'));
    return { success:true, title: title, trainerName: g.tr.name,
      start: Utilities.formatDate(g.start, SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm') };
  } finally { lock.releaseLock(); }
}

// 既存予約同期：トレーナーカレンダーの未来予約(種別_担当_顧客様)を読み、名前一致→line_reservationsに取り込み、
//   不一致(レンタル・表記ゆれ)→line_unlinkedシートに出力(手動紐付け用)。オーナーがGASエディタで実行。
// 既存予約同期（運用モデル確定版 2026-08-05）：B1＋1F施設カレンダーの `種別_担当姓_顧客` を読み、
//   会員セッション種別（通常/モニター/オンライン）のみを line_reservations に取り込む。レンタル/体験は非計上でスキップ。
//   担当はタイトルparts[1](姓)→trainerId。dedupは calendar_event_id（col13）。dryRun=true で書込ゼロのプレビュー。
//   会員照合＝登録済み(customer_line_map verified)のみ自動取込。未登録の会員セッション候補は line_unlinked へ（後で手動紐付け）。
function syncExistingReservations(dryRun) {
  var tz = SETTINGS.TIMEZONE;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { success: false, message: 'ロック取得失敗（他の処理が実行中）' };   // Codex#3：並行実行の二重取込を防止
  try {
    //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var resvSh = _lbSheet(LINE_BOOKING.RESV_SHEET);
    if (!resvSh) return { success: false, message: 'line_reservations未作成' };
    _lbEnsureResvSchema();   // 15列スキーマを保証（旧12列シートに col13-15 のヘッダを補う）
    var existing = {}, existingKey = {};                // existing=calendar_event_id取込済み判定／existingKey=内容キー(日時|顧客|担当)＝event ID欠落行の二重取込防止（当月過去取込の安全化・Codex）
    var rlast = resvSh.getLastRow();
    if (rlast >= 2) {
      var rvals = resvSh.getRange(2, 1, rlast - 1, 14).getValues();
      for (var i = 0; i < rvals.length; i++) {
        var ev13 = String(rvals[i][12] || ''); if (ev13) existing[ev13] = true;
        var st6 = String(rvals[i][6] || '');            // 有効行(confirmed/consumed)のみ内容dedup対象＝取消/変更済は再同期を妨げない
        if (st6 === 'confirmed' || st6 === 'consumed') { var _ed = _lbParseResvDate(rvals[i][0]); if (_ed) existingKey[Utilities.formatDate(_ed, tz, 'yyyyMMddHHmm') + '|' + _lbNormName(rvals[i][1]) + '|' + String(rvals[i][4] || '')] = true; }
      }
    }
    var surToId = {}, idToTrainer = {};
    for (var t0 = 0; t0 < CALENDAR_IDS.TRAINERS.length; t0++) { var tr0 = CALENDAR_IDS.TRAINERS[t0]; surToId[_lbNormTok(tr0.name.split(' ')[0])] = tr0.id; idToTrainer[tr0.id] = tr0; }
    // verified会員を氏名で一度だけロード（Codex NEW-1：分類のisMemberへ渡す＋同名一意判定に共用）。
    var memByName = {}, unverifiedNames = {};
    var mapSh = _lbSheet(LINE_BOOKING.MAP_SHEET);
    if (mapSh && mapSh.getLastRow() >= 2) {
      var mv = mapSh.getRange(2, 1, mapSh.getLastRow() - 1, MAP_COL.NOTE).getValues();
      for (var mi = 0; mi < mv.length; mi++) {
        var nm = _lbNormName(mv[mi][MAP_COL.NAME - 1]); if (!nm) continue;
        if (String(mv[mi][MAP_COL.AUTH_STATE - 1]) === 'verified') {
          (memByName[nm] = memByName[nm] || []).push({ customerId: String(mv[mi][MAP_COL.CUSTOMER_ID - 1]), lineUserId: String(mv[mi][MAP_COL.LINE_USER_ID - 1]) });
        } else { unverifiedNames[nm] = true; }
      }
    }
    var copts = { b1Id: CALENDAR_IDS.CAPACITY_B1, oneFId: CALENDAR_IDS.CAPACITY_1F, surToId: surToId, isMember: function (c) { return !!memByName[_lbNormName(c)]; } };
    // 同期の窓＝【今月の頭 〜 予約窓の地平(25日ゲート)】。前方は顧客が予約できる範囲に揃える（25日前は当月末まで／25日以降は翌月末まで）。
    //   後方を今月頭に拡張＝手動作成の"今月すでに過ぎたセッション"も残数へ計上。移行初期残高は当月始点で凍結＝当月分は二重計上にならない。
    //   ＝25日前は翌月(10月)を走査しない→翌月の定期予定で同期が止まらない（顧客は翌月をまだ予約できないので表示不要）。
    var now = new Date(), endD = _lbBookingHorizonEnd(now);
    var scanFrom = new Date(now.getFullYear(), now.getMonth(), 1);
    var scanTargets = [CALENDAR_IDS.CAPACITY_B1, CALENDAR_IDS.CAPACITY_1F];
    var appendRows = [], appendEvs = [], unlinked = [], synced = 0, scanned = 0, skippedNonSession = 0, badSur = 0, anomalies = 0, dupInWindow = 0, dupCrossCal = 0;
    var seenEv = {}, seenKey = {}, dupList = [];   // seenEv=同一evId(定期) / seenKey=B1↔1Fの別evID同一予約（日時+顧客+担当+種別）二次dedup（Codex#5）／dupList=定期の疑い一覧
    for (var s = 0; s < scanTargets.length; s++) {
      var cal = CalendarApp.getCalendarById(scanTargets[s]); if (!cal) continue;
      var evs = cal.getEvents(scanFrom, endD);   // 今月頭〜SYNC_DAYS先（過去の当月分も取込）
      for (var e = 0; e < evs.length; e++) {
        var cls = _lbClassifyBooking(String(evs[e].getTitle()), scanTargets[s], copts);   // 分類関数が唯一の正本（Codex#7）
        if (!cls.parsed) continue;
        var evId = evs[e].getId();
        if (seenEv[evId]) { dupInWindow++; if (dupList.length < 40) dupList.push(_lbFmtWhenJaPad(evs[e].getStartTime()) + '  ' + evs[e].getTitle()); continue; }   // 同一window内の重複（定期イベント等）検出＋一覧化
        seenEv[evId] = true;
        if (existing[evId]) continue;                                // 既に取込済み（calendar_event_id）
        var start = evs[e].getStartTime();
        // event ID欠落の既存台帳行との二重取込を防止（当月過去取込の安全化）：同一(日時|顧客|担当)が既にconfirmed/consumedであればスキップ。
        if (existingKey[Utilities.formatDate(start, tz, 'yyyyMMddHHmm') + '|' + _lbNormName(cls.cname) + '|' + cls.trainerId]) { dupCrossCal++; continue; }
        var contentKey = Utilities.formatDate(start, tz, 'yyyyMMddHHmm') + '|' + _lbNormName(cls.cname) + '|' + cls.trainerId + '|' + cls.kind;
        if (seenKey[contentKey]) { dupCrossCal++; continue; }        // B1↔1Fに別event IDで複製された同一予約の二重取込を防止（Codex#5）
        seenKey[contentKey] = true;
        // ★ペアは来店人数(1名/2名)がカレンダーから判定できない＝自動取込すると必ず1名で会計される（fail-open）。
        //   人数はトレーナーの手動紐付けで指定する運用に倒す（line_unlinkedへ）。isSessionKind skipより前に判定（Codex再#1）。
        if (cls.kind === 'ペア') {
          unlinked.push([Utilities.formatDate(start, tz, 'yyyy/MM/dd HH:mm'), cls.cname, cls.sur, cls.kind,
            evId, (cls.trainerId ? '' : '担当姓不明'), 'ペア＝来店人数(2名/1名)の指定が必要']);
          continue;
        }
        var isRental = (cls.kind === 'レンタル');   // レンタルは「登録済み会員」だけ取込（0円pack消化）＝純レンタル非会員はskip（Codex#1）
        if (!cls.isSessionKind && !isRental) { skippedNonSession++; continue; }   // 体験/カウンセリング/未知＝会員セッションでない
        scanned++;
        if (cls.anomaly) anomalies++;
        if (!cls.trainerId) badSur++;
        var nmk = _lbNormName(cls.cname);
        var mm = memByName[nmk] || [];                               // verified会員（全一致・事前ロード）
        if (mm.length === 1 && cls.trainerId && !cls.anomaly) {      // 一意一致＋担当確定＋異常なし のみ自動取込（Codex#9）
          var trainer = idToTrainer[cls.trainerId];
          var _isTransfer = (cls.kind === '振替');                   // 振替は当日消化済みの独立枠＝通常残数を再消化しない（Codex#5-new）
          appendRows.push([
            Utilities.formatDate(start, tz, 'yyyy/MM/dd HH:mm'), cls.cname, mm[0].customerId, mm[0].lineUserId,
            cls.trainerId, trainer.name, 'confirmed', (_isTransfer ? '振替5500(手動請求)' : ''), 'G' + Utilities.formatDate(start, tz, 'yyyyMMddHHmmss') + '_' + cls.trainerId,
            (_isTransfer ? 'transfer' : 'calendar_sync'), Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd HH:mm'), 'S' + Utilities.getUuid(), evId, cls.kind, 1,   // col15=来店人数（ペアはここに来ない＝常に1）
            ((typeof _lbLenCellFromEvent === 'function') ? _lbLenCellFromEvent(evs[e]) : '')   // col16=session_min（設計92：予定の長さが30/60ならその値・他は空欄＝今と同じ60・E-LIGHT1）
          ]);
          appendEvs.push({ evId: evId, startMs: start.getTime(), endMs: evs[e].getEndTime().getTime(), sur: cls.sur, kind: cls.kind });
          existing[evId] = true; synced++;
        } else if (isRental && mm.length === 0 && !unverifiedNames[nmk]) {
          skippedNonSession++;   // 純レンタル（契約/登録なし）＝非会員の場所貸し→unlinkせずskip（ノイズにしない）
        } else {
          var memNote = (mm.length > 1) ? '同名複数(' + mm.length + ')' : (unverifiedNames[nmk] ? '登録済み未認証' : '契約/登録なし');
          unlinked.push([Utilities.formatDate(start, tz, 'yyyy/MM/dd HH:mm'), cls.cname, cls.sur, cls.kind,
            evId, (cls.trainerId ? '' : '担当姓不明'), memNote + (cls.anomaly ? '/' + cls.anomaly : '')]);
        }
      }
    }
    // 定期イベント等でwindow内に同一evIdが複数＝一意キーとして破綻→fail-closed（Codex#8）。
    if (dupInWindow > 0) {
      Logger.log('❌ 同期中止: window内で同一calendar_event_idが' + dupInWindow + '件重複（定期イベントの疑い）。定期予約を単発化してから再実行。');
      Logger.log('--- 定期の疑いがある予定（Googleカレンダーで「単発の予定」に作り直しが必要）---');
      dupList.forEach(function (d) { Logger.log('  ・' + d); });
      return { success: false, code: 'DUP_EVENT_IN_WINDOW', dupInWindow: dupInWindow, scanned: scanned, dupSamples: dupList };
    }
    if (!dryRun) {
      //   ★設計105 §3-2：d1 は予定1件ずつ Worker で cal_session を確定してから台帳に足す（ID・記録日時は Worker の値）。断られた予定は台帳に足さず line_unlinked に理由つきで
      var _cs = (_rg.mode === 'd1') ? _lbS3CalSessions(appendRows, appendEvs, unlinked) : null;
      if (_cs) { appendRows = _cs.rows; synced = appendRows.length; }
      var _csWrote = false;
      try {
        if (appendRows.length) resvSh.getRange(resvSh.getLastRow() + 1, 1, appendRows.length, 16).setValues(appendRows);   // まとめてsetValues（Codex#3）※col16=session_min まで（設計92）
        _csWrote = true;
      } finally { if (_cs) _lbS3CalSessionsAck(_cs.cfs, _csWrote); }   // 書けなかった ledger の job は拾い役へ（D1 は確定済み）
      // ★二重書き（2026-10-08・段階3-a・Codex関門①で判明した漏れ）。
      //   カレンダー取込は中央出口（handleLineGet → edgeAfterWrite）を通らないため、
      //   ここで足した予約はD1の引当に反映されない（翌日の完全同期まで）。
      //   取り込んだ会員を重複なく待ち行列へ積む（3列目＝customer_id）。
      try {
        var _dwSeen = {};
        for (var _dw = 0; _dw < appendRows.length; _dw++) {
          var _dwCid = String(appendRows[_dw][2] || '');
          if (!_dwCid || _dwSeen[_dwCid]) continue;
          _dwSeen[_dwCid] = 1;
          //   ★積んだ番号を写しと一緒に D1 へ伝える（設計20）。中央出口を通らない書き込みもここで印を付ける
          var _dwSeq = lbDwEnqueue(_dwCid);
          _lbDwMarkDirty(_dwCid, _dwSeq);
        }
      } catch (e) { Logger.log('[dw] カレンダー取込ぶんを積めませんでした: ' + (e && e.message)); }
      // line_unlinked は毎回clearContentsで再構築（削除→作成の消失窓を回避・Codex#11）
      var ss = _lbSs();
      var ush = ss.getSheetByName('line_unlinked') || ss.insertSheet('line_unlinked');
      ush.clearContents();
      ush.getRange(1, 1, 1, 7).setValues([['予約日時', '顧客名(カレンダー)', '担当姓', '種別', 'calendar_event_id', '担当メモ', '会員メモ']]);
      if (unlinked.length) ush.getRange(2, 1, unlinked.length, 7).setValues(unlinked);
    } else {
      // #7：dryRunは「取り込む予定」を sync_preview シートに明細出力（日時/顧客名/customerId/担当/種別）＝本番前に人が確認できる。
      try {
        var pss = _lbSs(); var psh = pss.getSheetByName('sync_preview') || pss.insertSheet('sync_preview');
        psh.clearContents();
        psh.getRange(1, 1, 1, 6).setValues([['予約日時', '顧客名', 'customer_id', 'trainer_id', '種別', 'channel']]);
        var prevRows = appendRows.map(function (r) { return [r[0], r[1], r[2], r[4], r[13], r[9]]; });   // 取込予定の要点
        if (prevRows.length) psh.getRange(2, 1, prevRows.length, 6).setValues(prevRows);
      } catch (ex) { Logger.log('sync_preview書込スキップ: ' + ex.message); }
    }
    Logger.log((dryRun ? '[dryRun] ' : '') + '同期: 会員セッション走査' + scanned + '件 / 取込' + synced + '件 / 未紐付け' + unlinked.length +
      '件 / 非セッション(レンタル/体験等)' + skippedNonSession + '件 / 担当姓不明' + badSur + '件 / 異常' + anomalies + '件 / window内重複' + dupInWindow + '件 / 施設間重複' + dupCrossCal + '件');
    return { success: true, dryRun: !!dryRun, scanned: scanned, synced: synced, unlinked: unlinked.length, skippedNonSession: skippedNonSession, badSur: badSur, anomalies: anomalies, dupInWindow: dupInWindow, dupCrossCal: dupCrossCal };
  } finally {
    lock.releaseLock();
  }
}

// line_reservations（A:K・11列）に記録。既存 reservations（マーケ分析用）は一切触らない。
// line_reservations の15列スキーマを保証（無ければ作成・旧12列シートには不足ヘッダを補う）。
//   予約作成・カレンダー同期・手動紐付けの「書き込む全経路」から必ず通す＝列の意味が不定な状態を作らない。
function _lbEnsureResvSchema() {
  var ss = _lbSs();
  var sh = ss.getSheetByName(LINE_BOOKING.RESV_SHEET);
  if (!sh) {
    sh = ss.insertSheet(LINE_BOOKING.RESV_SHEET);
    sh.getRange(1, 1, 1, 16).setValues([[
      '予約日時', '顧客名', 'customer_id', 'line_user_id', 'trainer_id',
      'トレーナー名', 'status', 'payment_flag', '備考', 'channel', '記録日時', 'session_id', 'calendar_event_id', 'book_type', 'attendee_count', 'session_min'
    ]]);
    return sh;
  }
  if (String(sh.getRange(1, 13).getValue() || '') !== 'calendar_event_id') sh.getRange(1, 13).setValue('calendar_event_id');   // 既存12列シートへ列追加（決定0043・billing ID接合用）
  if (String(sh.getRange(1, 14).getValue() || '') !== 'book_type') sh.getRange(1, 14).setValue('book_type');                    // 種別（表示用）列追加
  if (String(sh.getRange(1, 15).getValue() || '') !== 'attendee_count') sh.getRange(1, 15).setValue('attendee_count');          // ペア来店人数（既定1・#ペア）
  if (String(sh.getRange(1, 16).getValue() || '') !== 'session_min') sh.getRange(1, 16).setValue('session_min');                // 設計92：押さえた長さ（空欄＝今と同じ60・体験90）
  return sh;
}
// 設計92：台帳の16列目に書く長さ。30/60/90 以外は書かない（呼び手の誤り＝例外で止める。黙って60にしない）
function _lbRecordLenCell(v) {
  if (v == null || v === '') return SETTINGS.SESSION_MINUTES;   // 長さを渡さない古い呼び手（今は無い）＝今と同じ60
  var n = Number(v);
  if (n !== 30 && n !== 60 && n !== 90) throw new Error('INVALID_SESSION_MIN: ' + v);
  return n;
}
function recordReservationLine(o) {
  var sh = _lbEnsureResvSchema();
  var tz = SETTINGS.TIMEZONE;
  // M1：resIdを全行一意に（秒＋UUID断片）。旧「分精度＋trainerId」は同分・同トレーナーで衝突し
  //   cancel/change の resId 照合が別行を掴む恐れがあった。既存行は旧形式のまま（完全一致照合なので互換）。
  // 永続化境界でも来店人数を厳密検証（1/2のみ）。別経路から不正値が入ると締めまで発覚しないため黙って矯正しない。
  var _ac = (o.attendeeCount == null || o.attendeeCount === '') ? 1 : Number(o.attendeeCount);
  if (!(_ac === 1 || _ac === 2)) throw new Error('INVALID_ATTENDEE_COUNT: ' + o.attendeeCount);
  //   設計105 S3：d1 の間は ID と記録日時を Worker が決める（o.resId・o.sessionId・o.recordedAt＝確定の応答の値をそのまま書く）
  var resId = o.resId ? String(o.resId) : 'L' + Utilities.formatDate(o.start, tz, 'yyyyMMddHHmmss') + '_' + o.trainer.id + '_' + Utilities.getUuid().slice(0, 8);
  // H-3：締めの参照キー用に不変の専用 session_id（col L=12）を作成時に一度だけ採番。resId(操作ID)とは別。
  var sessionId = o.sessionId ? String(o.sessionId) : 'S' + Utilities.getUuid();
  sh.appendRow([
    Utilities.formatDate(o.start, tz, 'yyyy/MM/dd HH:mm'),
    sanitizeCell(o.customerName),
    sanitizeCell(o.customerId),
    o.lineUserId || '',
    o.trainer.id,
    o.trainer.name,
    'confirmed',
    (o.channel === 'transfer' ? '振替5500(手動請求)' : ''),
    sanitizeCell(resId),
    o.channel,
    Utilities.formatDate(o.recordedAt ? new Date(Number(o.recordedAt)) : new Date(), tz, 'yyyy/MM/dd HH:mm'),
    sessionId,
    sanitizeCell(o.calendarEventId || ''),  // col13：B1カレンダーeventID（billing除外のID接合キー）
    sanitizeCell(o.bookType || ''),         // col14：種別（通常/モニター/レンタル/チケット/振替）＝会員表示用
    _ac,  // col15：来店人数（ペア=2・既定1・上で1/2に検証済み）
    _lbRecordLenCell(o.sessionMin)   // col16：session_min（設計92・押さえた長さ 30/60/90）
  ]);
  return resId;
}

// 既存 line_reservations 行に calendar_event_id を後付け（決定0043・billing ID接合の前提）。
//   B1イベントを開始時刻+氏名+'_line'で高信頼1件一致のみ採番。0件/複数はskip＋ログ（曖昧は自動確定しない）。冪等（col13空のみ）。
function backfillCalendarEventIds() {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET); if (!sh || sh.getLastRow() < 2) return { ok: true, filled: 0, skipped: 0, note: '対象行なし' };
  if (String(sh.getRange(1, 13).getValue() || '') !== 'calendar_event_id') sh.getRange(1, 13).setValue('calendar_event_id');
  var tz = SETTINGS.TIMEZONE, n = sh.getLastRow() - 1;
  var vals = sh.getRange(2, 1, n, 13).getValues();
  var targets = [], minMs = null, maxMs = null;
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][12] || '') !== '') continue;                 // 既に採番済みは触らない（冪等）
    var dt = _lbParseResvDate(vals[i][0]); if (!dt) continue;
    var ms = dt.getTime();
    targets.push({ rowIdx: i, ms: ms, name: String(vals[i][1] || '') });
    if (minMs == null || ms < minMs) minMs = ms;
    if (maxMs == null || ms > maxMs) maxMs = ms;
  }
  if (!targets.length) return { ok: true, filled: 0, skipped: 0, note: '未採番行なし' };
  var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  var evs = calB1.getEvents(new Date(minMs - 3600000), new Date(maxMs + 3600000));
  var byMs = {};
  for (var e = 0; e < evs.length; e++) {
    var t = evs[e].getTitle(); if (t.indexOf('_line') < 0) continue;   // LINE予約イベントのみ
    var k = evs[e].getStartTime().getTime();
    (byMs[k] = byMs[k] || []).push(evs[e]);
  }
  var filled = 0, skipped = 0, writes = [];
  for (var g = 0; g < targets.length; g++) {
    var tg = targets[g], cand = byMs[tg.ms] || [], hit = [];
    for (var c = 0; c < cand.length; c++) { var ct = cand[c].getTitle(); if (tg.name && ct.indexOf(tg.name) >= 0) hit.push(cand[c]); }
    if (hit.length === 1) { writes.push({ row: tg.rowIdx + 2, id: hit[0].getId() }); filled++; }
    else { skipped++; Logger.log('⚠️ backfill skip（' + hit.length + '件一致）: ' + tg.name + ' ' + Utilities.formatDate(new Date(tg.ms), tz, 'yyyy/MM/dd HH:mm') + ' → 手動照合'); }
  }
  for (var w = 0; w < writes.length; w++) sh.getRange(writes[w].row, 13).setValue(writes[w].id);
  Logger.log('backfillCalendarEventIds: 採番' + filled + '件 / skip' + skipped + '件（対象' + targets.length + '件）');
  return { ok: true, filled: filled, skipped: skipped, targets: targets.length };
}

// ============================================================
// 段階5-4：会計の月次締め（atomic close）— pt-gasが版付き割当結果を確定し billing が読む正本
//   line_allocations: type(manifest/detail) / run_id / month_key / state(STAGING/CLOSED/VOID) /
//     customer_id / payload(JSON {record,closing,...}) / checksum(SHA-256 of canonical) /
//     closed_at / member_count / computed_at / logic_version / input_hash
//   締めは script lock 下・STAGING追記→flush→再読込checksum検証→manifestをCLOSEDに(commit-last)。
//   1会員でも未裁定issueがあれば月全体を締めない(fail-closed)。CLOSED行はimmutable。
// ============================================================
var LB_ALLOC_SHEET = 'line_allocations';
function _lbAllocSheet() {
  var ss = _lbSs();
  var sh = ss.getSheetByName(LB_ALLOC_SHEET);
  if (!sh) {
    sh = ss.insertSheet(LB_ALLOC_SHEET);
    sh.getRange(1, 1, 1, 12).setValues([['type', 'run_id', 'month_key', 'state', 'customer_id', 'payload', 'checksum', 'closed_at', 'member_count', 'computed_at', 'logic_version', 'input_hash']]);
  }
  sh.getRange(1, 3, sh.getMaxRows(), 1).setNumberFormat('@');   // month_key列をテキスト固定＝'2026-07'の日付強制を防ぐ
  return sh;
}
// month_keyセルの正規化：Sheetsが'2026-07'を日付強制してもYYYY-MMへ戻す（型強制耐性・読取側の防波堤）
function _lbMonthKeyCell(x, tz) {
  if (Object.prototype.toString.call(x) === '[object Date]') return Utilities.formatDate(x, tz || 'Asia/Tokyo', 'yyyy-MM');
  var s = String(x).trim();
  var m = s.match(/^(\d{4})[\/\-](\d{1,2})/);
  return m ? (m[1] + '-' + ('0' + m[2]).slice(-2)) : s;
}
function _lbSha256Hex(str) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(str), Utilities.Charset.UTF_8);
  var hex = ''; for (var i = 0; i < bytes.length; i++) { var b = (bytes[i] + 256) % 256; hex += (b < 16 ? '0' : '') + b.toString(16); }
  return hex;
}
function _lbAllocRows(sh) { var last = sh.getLastRow(); if (last < 2) return []; return sh.getRange(2, 1, last - 1, 12).getValues(); }
function _lbFindClosedManifest(sh, monthKey) {
  var v = _lbAllocRows(sh);
  var tz = (sh.getParent && sh.getParent().getSpreadsheetTimeZone()) || 'Asia/Tokyo';
  for (var i = 0; i < v.length; i++) if (String(v[i][0]) === 'manifest' && _lbMonthKeyCell(v[i][2], tz) === String(monthKey) && String(v[i][3]) === 'CLOSED') return { row: i + 2, runId: String(v[i][1]), checksum: String(v[i][6]), memberCount: Number(v[i][8] || 0), logicVersion: String(v[i][10] || '') };
  return null;
}
function _lbClosedDetail(sh, monthKey, customerId) {
  var man = _lbFindClosedManifest(sh, monthKey); if (!man) return null;
  var v = _lbAllocRows(sh);
  // detailの版はmanifest（権威run）の版と完全一致を要求＝版混在runをpt-gas側でも受理しない（billingと判定を揃える）。
  for (var i = 0; i < v.length; i++) if (String(v[i][0]) === 'detail' && String(v[i][1]) === man.runId && String(v[i][4]) === String(customerId)) return { payload: String(v[i][5]), checksum: String(v[i][6]), logicVersion: String(v[i][10] || ''), manifestVersion: man.logicVersion };
  return null;
}
// 会員の当月opening＝前月CLOSEDの closing。checksum再検証で破損を検知（破損は締め側でfail-closed）。
function _lbOpeningForMonth(sh, customerId, monthKey) {
  var prev = _lbOrdToKey(_lbMonthOrd(monthKey) - 1);
  var det = _lbClosedDetail(sh, prev, customerId);
  if (!det) return {};   // 前月に該当会員のdetailなし＝繰越/pack残なし（新規/前月活動なし）
  var pl; try { pl = JSON.parse(det.payload); } catch (e) { return { _corrupt: true }; }
  if (!LB_ALLOC_ACCEPTED_VERSIONS[det.logicVersion] || det.logicVersion !== det.manifestVersion ||
      !_lbCanonicalVersionOk(det.logicVersion, pl.record)) return { _corrupt: true };   // 版混在／版と記録形式の食い違い＝checksum保護の抜け
  if (_lbSha256Hex(_lbAllocationCanonical(pl.record, pl.closing)) !== det.checksum) return { _corrupt: true };   // 前月detail改ざん/破損
  return pl.closing || {};
}
function _lbActiveMembers() {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET); if (!sh || sh.getLastRow() < 2) return [];
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.AUTH_STATE).getValues(), out = [];   // AUTH_STATE(8列)まで読む（NAME幅だと認証列undefinedで全員skip＝会員0になるバグ修正）
  for (var i = 0; i < vals.length; i++) { if (String(vals[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue; out.push({ customerId: String(vals[i][MAP_COL.CUSTOMER_ID - 1]), name: String(vals[i][MAP_COL.NAME - 1] || '') }); }
  return out;
}

// opts.cutover=true＝最初の締め(前月CLOSED不要・opening=棚卸し or {})。既定は前月CLOSED必須(fail-closed)。
function closeAllocationMonth(monthKey, opts) {
  monthKey = String(monthKey || ''); opts = opts || {};
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) return { success: false, code: 'BAD_MONTH', message: 'monthKeyは YYYY-MM' };
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var sh = _lbAllocSheet();
    if (_lbFindClosedManifest(sh, monthKey)) return { success: false, code: 'ALREADY_CLOSED', message: monthKey + ' は締め済み（immutable）' };
    // 前月CLOSED必須（cutover除く）。getClosedAllocationで manifest一意性・集約checksum・件数・全detailを検証した
    //   openingのみ採用（個別detailだけの検証では不十分・Codex）。前月未締め/破損は締めない（fail-open防止）。
    var prevKey = _lbOrdToKey(_lbMonthOrd(monthKey) - 1);
    var prevClosings = {};
    if (!opts.cutover) {
      var pc = getClosedAllocation(prevKey);
      if (!pc.ok) return { success: false, code: (pc.code === 'NOT_CLOSED' ? 'PREV_NOT_CLOSED' : 'PREV_' + pc.code), message: '前月(' + prevKey + ')の締めを検証できません: ' + (pc.message || pc.code) };
      prevClosings = pc.closings || {};
    }
    // 失敗残骸のSTAGING run を VOID 化（累積防止）
    _lbVoidStagingRuns(sh, monthKey);

    var tz = SETTINGS.TIMEZONE, carryRate = LINE_BOOKING.CARRYOVER_RATE;
    var closeOrd = _lbMonthOrd(monthKey);
    var y = parseInt(monthKey.slice(0, 4), 10), mm = parseInt(monthKey.slice(5, 7), 10);
    var cutoffMs = new Date(y, mm, 1).getTime() - 1;   // 月末JST（appsscript.json timeZone=Asia/Tokyo 前提）
    var rsh = _lbSheet(LINE_BOOKING.RESV_SHEET);
    if (!rsh) return { success: false, code: 'NO_RESV', message: 'line_reservations未作成＝会計不能（fail-closed）' };
    var rvals = (rsh.getLastRow() >= 2) ? rsh.getRange(2, 1, rsh.getLastRow() - 1, Math.max(12, rsh.getLastColumn())).getValues() : [];

    // 締め対象＝当月に活動(confirmed/consumed)した全 customer_id（退会者含む）∪ verified会員。名前はmap優先・無ければ予約行。
    var memberMap = {}, mems = _lbActiveMembers();
    for (var vm = 0; vm < mems.length; vm++) memberMap[mems[vm].customerId] = { customerId: mems[vm].customerId, name: mems[vm].name };
    for (var rv = 0; rv < rvals.length; rv++) {
      var st = String(rvals[rv][6]); if (st !== 'confirmed' && st !== 'consumed') continue;
      var dt = _lbParseResvDate(rvals[rv][0]); if (!dt || _lbMonthKeyJst(dt.getTime()) !== monthKey) continue;
      var cid = String(rvals[rv][2] || ''); if (!cid) continue;
      if (!memberMap[cid]) memberMap[cid] = { customerId: cid, name: String(rvals[rv][1] || '') };
    }
    // 前月CLOSED runの繰越保持者（当月活動なし）も締め集合に含める＝残高チェーンを切らさない（Codex）。
    //   氏名は customer_line_map から補完（契約照合に必要）。契約終了者は割当器でfreq0→carryOut0＝チェーン自然終了。
    if (!opts.cutover) {
      var nameById = {}, msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
      if (msh && msh.getLastRow() >= 2) { var mvv = msh.getRange(2, 1, msh.getLastRow() - 1, _lbMapWidth(msh)).getValues(); for (var q = 0; q < mvv.length; q++) { var qc = String(mvv[q][MAP_COL.CUSTOMER_ID - 1] || ''); if (qc) nameById[qc] = String(mvv[q][MAP_COL.NAME - 1] || ''); } }
      for (var pcid in prevClosings) if (prevClosings.hasOwnProperty(pcid) && !memberMap[pcid]) memberMap[pcid] = { customerId: pcid, name: nameById[pcid] || '' };
    }
    var members = []; for (var mk in memberMap) if (memberMap.hasOwnProperty(mk)) members.push(memberMap[mk]);

    // 契約シートは1回だけ読む（6分制限・lock占有対策）→ pure filter を会員ごとに
    var csh = _lbContractSheet(); if (!csh || csh.getLastRow() < 2) return { success: false, code: 'NO_CONTRACT_SHEET' };
    var cLastCol = csh.getLastColumn();
    var cCols = _lbContractCols(csh.getRange(1, 1, 1, cLastCol).getValues()[0]);
    var cVals = csh.getRange(2, 1, csh.getLastRow() - 1, cLastCol).getValues();

    var runId = 'R' + Utilities.formatDate(new Date(), tz, 'yyyyMMddHHmmss') + '_' + Utilities.getUuid().slice(0, 6);
    var details = [], blocked = [];
    for (var i = 0; i < members.length; i++) {
      var mem = members[i];
      var fr = _lbFilterContractRowsFrom(cVals, cCols, mem.name, _lbPhoneByCustomerId(mem.customerId), mem.customerId);
      if (fr.migrationGap) { blocked.push({ customerId: mem.customerId, issues: [{ code: 'MIGRATION_GAP' }] }); continue; }
      // 会計projectionを当月分だけに絞る（前月以前は締め済みでopeningに凍結済＝二重・PRE_CUTOVER回避）
      var projAll = _lbBuildAccountingProjection(rvals, mem.customerId, cutoffMs, _lbParseResvDate);
      var sessMonth = [];
      for (var ps = 0; ps < projAll.sessions.length; ps++) { var sa = projAll.sessions[ps].startAt; if (typeof sa === 'number' && isFinite(sa) && _lbMonthKeyJst(sa) === monthKey) sessMonth.push(projAll.sessions[ps]); }
      // opening＝cutoverは棚卸し／通常は検証済み前月closings（getClosedAllocationで集約検証済）
      var opening = opts.cutover ? (opts.opening && opts.opening[mem.customerId] ? opts.opening[mem.customerId] : {}) : (prevClosings[mem.customerId] || {});
      opening = { carry: opening.carry, packsUsed: opening.packsUsed || opening.packs, cutoverMonth: monthKey };   // 当月を境界に（当月sessionのみなのでPRE_CUTOVER無し）
      var run = _lbBuildCloseRun(mem.customerId, fr.rows, sessMonth, opening, monthKey, carryRate, projAll.issues);
      if (!run.ok) { blocked.push({ customerId: mem.customerId, issues: run.issues }); continue; }
      var payload = JSON.stringify({ record: run.record, closing: run.closing, logicVersion: run.logicVersion, inputHash: run.inputHash });
      var checksum = _lbSha256Hex(_lbAllocationCanonical(run.record, run.closing));
      details.push(['detail', runId, monthKey, 'STAGING', mem.customerId, payload, checksum, '', '', Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd HH:mm'), run.logicVersion, String(run.inputHash)]);
    }
    if (blocked.length) return { success: false, code: 'FAIL_CLOSED', message: blocked.length + '名に未裁定issue→月全体を締めません', blocked: blocked };
    // 先にdetailsをSTAGINGで追記（manifestはまだ書かない＝この時点では権威runは存在しない）
    if (details.length) sh.getRange(sh.getLastRow() + 1, 1, details.length, 12).setValues(details);
    SpreadsheetApp.flush();
    // 再読込検証（checksum再計算＋件数）
    var v = _lbAllocRows(sh), rr = [];
    for (var d = 0; d < v.length; d++) if (String(v[d][0]) === 'detail' && String(v[d][1]) === runId) rr.push({ customerId: String(v[d][4]), payload: String(v[d][5]), checksum: String(v[d][6]) });
    if (rr.length !== details.length) return { success: false, code: 'VERIFY_FAIL', message: '再読込件数不一致' };
    var aggParts = [];
    for (var e = 0; e < rr.length; e++) {
      var pl; try { pl = JSON.parse(rr[e].payload); } catch (ex) { return { success: false, code: 'VERIFY_FAIL', message: 'payload破損 ' + rr[e].customerId }; }
      var recheck = _lbSha256Hex(_lbAllocationCanonical(pl.record, pl.closing));
      if (recheck !== rr[e].checksum) return { success: false, code: 'VERIFY_FAIL', message: 'checksum不一致 ' + rr[e].customerId };
      aggParts.push(rr[e].customerId + ':' + recheck);
    }
    var aggChecksum = _lbSha256Hex(aggParts.sort().join('|'));
    // commit-last：manifestを直接CLOSEDで1回appendするのが締め確定点（これ以前にクラッシュしても権威runは無く安全）
    sh.appendRow(['manifest', runId, monthKey, 'CLOSED', '', '', aggChecksum, Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd HH:mm'), details.length, Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd HH:mm'), LB_ALLOC_LOGIC_VERSION, '']);
    return { success: true, monthKey: monthKey, runId: runId, members: details.length, checksum: aggChecksum };
  } finally { lock.releaseLock(); }
}
// 失敗残骸のSTAGING run（同月・未CLOSED）をVOID化（累積防止・監査に残す）
function _lbVoidStagingRuns(sh, monthKey) {
  var v = _lbAllocRows(sh);
  var tz = (sh.getParent && sh.getParent().getSpreadsheetTimeZone()) || 'Asia/Tokyo';
  for (var i = 0; i < v.length; i++) if (_lbMonthKeyCell(v[i][2], tz) === String(monthKey) && String(v[i][3]) === 'STAGING') sh.getRange(i + 2, 4).setValue('VOID');
}

// staging限定：shadow検証用の自己完結テストデータを staging SS に生成（本番契約に触れない）。
//   契約(フォームの回答1)＋会員(customer_line_map)＋7月予約(line_reservations)を作り、
//   STAGING_CONTRACT_SS_ID を staging SS に向ける。実行後：closeAllocationMonth('2026-07',{cutover:true})→lineRevenueShadow('2026-07')。
function seedShadowTest() {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  if (!_lbIsStaging()) { Logger.log('⛔ seedShadowTest は staging限定（STAGING_SPREADSHEET_ID未設定）'); return { success: false, code: 'NOT_STAGING' }; }
  var ss = _lbSs(), tz = SETTINGS.TIMEZONE;
  PropertiesService.getScriptProperties().setProperty('STAGING_CONTRACT_SS_ID', ss.getId());   // 契約もstaging SSから読む
  // 契約フォーム（テスト会員：月額4回¥10000＋チケット5枚¥8000・7月契約）
  var csh = ss.getSheetByName('フォームの回答 1') || ss.insertSheet('フォームの回答 1');
  csh.clearContents();
  csh.getRange(1, 1, 1, 9).setValues([['お客様名', '種別', '頻度', 'チケット枚数', '単価', '開始日', '契約終了日', '電話番号', '報酬割合']]);
  csh.getRange(2, 1, 2, 9).setValues([
    ['テスト太郎', '通常', 4, '', 10000, '2026/07/01', '2026/12/31', '09011112222', 40],
    ['テスト太郎', 'チケット', '', 5, 8000, '2026/07/01', '2026/12/31', '09011112222', 40]
  ]);
  // 会員（customer_line_map）
  var msh = ss.getSheetByName(LINE_BOOKING.MAP_SHEET) || ss.insertSheet(LINE_BOOKING.MAP_SHEET);
  if (msh.getLastRow() === 0) setupLineBookingSheets();   // ヘッダ整備
  msh = ss.getSheetByName(LINE_BOOKING.MAP_SHEET);
  var mrow = msh.getLastRow() + 1;
  msh.getRange(mrow, MAP_COL.LINE_USER_ID).setValue('Utest_shadow');
  msh.getRange(mrow, MAP_COL.CUSTOMER_ID).setValue('CTEST');
  msh.getRange(mrow, MAP_COL.NAME).setValue('テスト太郎');
  msh.getRange(mrow, MAP_COL.PHONE).setValue('09011112222');
  msh.getRange(mrow, MAP_COL.AUTH_STATE).setValue('verified');
  // 7月の予約（6件：月額4＋チケット2消化・全confirmed）
  var rsh = ss.getSheetByName(LINE_BOOKING.RESV_SHEET);
  if (!rsh) { rsh = ss.insertSheet(LINE_BOOKING.RESV_SHEET); rsh.getRange(1, 1, 1, 13).setValues([['予約日時', '顧客名', 'customer_id', 'line_user_id', 'trainer_id', 'トレーナー名', 'status', 'payment_flag', '備考', 'channel', '記録日時', 'session_id', 'calendar_event_id']]); }
  var rows = [];
  for (var d = 1; d <= 6; d++) rows.push(['2026/07/0' + d + ' 10:00', 'テスト太郎', 'CTEST', 'Utest_shadow', 'nakano', '中野', 'confirmed', '', 'Ltest' + d, 'line', '2026/07/0' + d + ' 09:00', 'Sseed' + d, 'evSeed' + d]);   // col13=合成eventID（2b疎通用）
  rsh.getRange(rsh.getLastRow() + 1, 1, rows.length, 13).setValues(rows);
  Logger.log('✅ seedShadowTest: 契約2行＋会員CTEST＋7月予約6件を staging SS(' + ss.getId() + ')に生成。STAGING_CONTRACT_SS_ID設定済。');
  Logger.log('次：closeAllocationMonth("2026-07",{cutover:true}) → billingで lineRevenueShadow("2026-07")。');
  Logger.log('期待＝月額売上40000/チケット売上16000。※報酬はREWARD_RATE_MISSING(テスト会員が本番顧客マスタに無いため・想定内。検証対象は売上)。');
  return { success: true, ssId: ss.getId() };
}

// cutover前の点検（読み取り専用・PIIマスク）：同一人物(氏名+電話一致)が複数の customer_id に分裂している登録を検出。
//   段階4の昇格判定で新規分裂は防止済だが、過去の分裂を統合前に洗い出す。統合は別途レビュー付き一括関数で。
function detectDuplicateRegistrations() {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) { Logger.log('detectDuplicateRegistrations: map未作成/空'); return { success: true, dups: 0 }; }
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, _lbMapWidth(sh)).getValues();
  var byKey = {};   // 氏名+電話 → [customerId...]
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var nm = _lbNormName(vals[i][MAP_COL.NAME - 1]), ph = _lbNormPhone(vals[i][MAP_COL.PHONE - 1]);
    if (!nm || !ph) continue;
    var key = nm + '|' + ph, cid = String(vals[i][MAP_COL.CUSTOMER_ID - 1] || '');
    if (!byKey[key]) byKey[key] = {};
    if (cid) byKey[key][cid] = true;
  }
  var mask = function (s) { s = String(s || ''); return s ? s.slice(0, 1) + '***' : '(空)'; };
  var dups = 0;
  Logger.log('=== 二重登録検出（読み取り専用）===');
  for (var k in byKey) if (byKey.hasOwnProperty(k)) {
    var ids = Object.keys(byKey[k]);
    if (ids.length > 1) { dups++; Logger.log('⚠️ ' + mask(k.split('|')[0]) + '（同一人物）→ customer_id ' + ids.length + '件に分裂: ' + ids.join(', ')); }
  }
  Logger.log('分裂登録: ' + dups + '件（統合はレビュー付き一括関数で・cutover前）');
  return { success: true, dups: dups };
}

// ================= 二重登録マージ（cutover前・破壊的・preview→hash承認→apply） =================
// ⚠️ draft：本番実行前に決定0044の残ハードニング必須（before-image/merge manifestでの部分適用復旧・
//   canonicalを契約側正規IDに合わせる・生年月日/メール等の第2要素確認・TOCTOUスナップショットhash）。
//   現状は cheap guard（hash文字列比較・空氏名電話fail-closed・cid複数グループabort・verified限定・CLOSED存在ガード・ScriptLock）まで。
// 同一人物(氏名+電話)が複数customer_idに分裂している場合、正規ID(最古LINKED_AT)へ統合。
//   customer_line_map と line_reservations の customer_id を書き換える。★締め前のみ安全（CLOSED記録は不変・後だとchecksum不整合）。
// マージ計画を構築（純粋に近い・map/予約から）。canonical=グループ内で最古LINKED_ATのcid（同点はcid昇順）。
function _lbBuildMergePlan() {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET); if (!sh || sh.getLastRow() < 2) return { groups: [], fromTo: {}, hashInput: '', incomplete: [], conflict: [] };
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.NOTE).getValues();
  var byKey = {}, cidKey = {}, incomplete = [];   // 氏名+電話 → { cid: earliestLinkedMs }／cid→key（矛盾検知）
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var cid = String(vals[i][MAP_COL.CUSTOMER_ID - 1] || ''); if (!cid) continue;
    var nm = _lbNormName(vals[i][MAP_COL.NAME - 1]), ph = _lbNormPhone(vals[i][MAP_COL.PHONE - 1]);
    if (!nm || !ph) { incomplete.push(cid); continue; }   // 空氏名/電話＝fail-closed対象（silent skipで「分裂なし」誤判定を防ぐ・Codex#7）
    var la = _lbParseResvDate(vals[i][MAP_COL.LINKED_AT - 1]); var ms = (la && !isNaN(la.getTime())) ? la.getTime() : 8.64e15;
    var key = nm + '|' + ph;
    if (cidKey[cid] != null && cidKey[cid] !== key) { /* 同一cidが別グループ＝データ矛盾 */ } else cidKey[cid] = key;
    if (!byKey[key]) byKey[key] = {};
    if (byKey[key][cid] == null || ms < byKey[key][cid]) byKey[key][cid] = ms;
  }
  var groups = [], fromTo = {}, hashParts = [], conflict = [];
  for (var k in byKey) if (byKey.hasOwnProperty(k)) {
    var cids = Object.keys(byKey[k]); if (cids.length < 2) continue;
    cids.sort(function (a, b) { var d = byKey[k][a] - byKey[k][b]; return d !== 0 ? d : (a < b ? -1 : (a > b ? 1 : 0)); });   // 最古→cid昇順
    var canonical = cids[0], froms = cids.slice(1);
    for (var f = 0; f < froms.length; f++) {
      if (fromTo[froms[f]] != null && fromTo[froms[f]] !== canonical) { conflict.push(froms[f]); continue; }   // 同一from-cidが複数canonicalへ＝矛盾→中止対象
      fromTo[froms[f]] = canonical; hashParts.push(froms[f] + '>' + canonical);
    }
    groups.push({ key: k, canonical: canonical, from: froms });
  }
  hashParts.sort();
  return { groups: groups, fromTo: fromTo, hashInput: hashParts.join('|'), incomplete: incomplete, conflict: conflict };
}

// dry-run：統合計画と影響予約数を表示（書込なし）。maskで氏名を伏せる。
function previewMergeDuplicates() {
  var plan = _lbBuildMergePlan();
  if (plan.incomplete.length) Logger.log('⚠️ 氏名/電話欠損のverified会員 ' + plan.incomplete.length + '件＝マージ不可（補完後に再実行）: ' + plan.incomplete.join(','));
  if (plan.conflict.length) Logger.log('⚠️ 同一cidが複数グループに出現 ' + plan.conflict.length + '件＝データ矛盾（要人手）: ' + plan.conflict.join(','));
  if (!plan.groups.length) { Logger.log('previewMergeDuplicates: 分裂なし'); return { ok: plan.incomplete.length === 0 && plan.conflict.length === 0, groups: 0, incomplete: plan.incomplete.length, conflict: plan.conflict.length, hash: _lbHashStr('') }; }
  var rsh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  var rvals = (rsh && rsh.getLastRow() >= 2) ? rsh.getRange(2, 1, rsh.getLastRow() - 1, Math.max(12, rsh.getLastColumn())).getValues() : [];
  var affected = {};
  for (var i = 0; i < rvals.length; i++) { var c = String(rvals[i][2] || ''); if (plan.fromTo[c]) affected[c] = (affected[c] || 0) + 1; }
  var mask = function (s) { s = String(s || ''); return s ? s.slice(0, 1) + '***' : '(空)'; };
  var hash = _lbHashStr(plan.hashInput);
  Logger.log('=== previewMergeDuplicates（書込なし）hash=' + hash + ' ===');
  for (var g = 0; g < plan.groups.length; g++) {
    var gr = plan.groups[g], cnt = 0; for (var q = 0; q < gr.from.length; q++) cnt += (affected[gr.from[q]] || 0);
    Logger.log('  ' + mask(gr.key.split('|')[0]) + ': ' + gr.from.join(',') + ' → ' + gr.canonical + '（予約' + cnt + '件を付替え）');
  }
  PropertiesService.getScriptProperties().setProperty('LB_MERGE_APPROVED', hash);
  Logger.log('→ 問題なければ runMergeDuplicatesApproved() で実行（内容確認後）');
  return { ok: true, groups: plan.groups.length, hash: hash };
}

// GASエディタRunボタン用（引数不可対応）：preview時に保存したhashで実行。run側で計画再構築しhash再照合（変化ならmismatch）。
function runMergeDuplicatesApproved() {
  var appr = String(_lbProp('LB_MERGE_APPROVED') || '');
  if (!appr) return { success: false, code: 'NO_PREVIEW', message: '先に previewMergeDuplicates() を実行し内容確認を' };
  return runMergeDuplicates(appr);
}

// 承認実行：hash一致を確認→ map と line_reservations の customer_id を canonical へ書換（ScriptLock・cutover前限定）。
function runMergeDuplicates(approvedHash) {
  var lock = LockService.getScriptLock(); if (!lock.tryLock(30000)) return { success: false, code: 'LOCKED' };
  try {
    var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
    var plan = _lbBuildMergePlan();
    if (plan.incomplete.length) return { success: false, code: 'INCOMPLETE_IDENTITY', detail: plan.incomplete, message: '氏名/電話欠損のverified会員あり→補完後に再実行' };
    if (plan.conflict.length) return { success: false, code: 'CID_GROUP_CONFLICT', detail: plan.conflict, message: '同一cidが複数グループ＝データ矛盾→人手解消' };
    if (!plan.groups.length) return { success: true, merged: 0, note: '分裂なし' };
    var hash = _lbHashStr(plan.hashInput);
    if (approvedHash == null || String(approvedHash) !== String(hash)) return { success: false, code: 'HASH_MISMATCH', currentHash: hash, message: '分裂状況が変化→再preview必須' };
    // 締め済みがあると checksum 不整合になるためガード（cutover前のみ許可）
    var ash = _lbAllocSheet();
    if (ash && ash.getLastRow() >= 2) { var av = _lbAllocRows(ash); for (var a = 0; a < av.length; a++) if (String(av[a][0]) === 'manifest' && String(av[a][3]) === 'CLOSED') return { success: false, code: 'ALREADY_CLOSED_EXISTS', message: 'CLOSED記録あり＝マージ不可（ID書換でchecksum不整合）。締め前に実施すべき' }; }
    // 1) line_reservations の customer_id 付替え
    var rsh = _lbSheet(LINE_BOOKING.RESV_SHEET), rMoved = 0;
    if (rsh && rsh.getLastRow() >= 2) {
      var rvals = rsh.getRange(2, 1, rsh.getLastRow() - 1, Math.max(12, rsh.getLastColumn())).getValues();
      for (var i = 0; i < rvals.length; i++) { var c = String(rvals[i][2] || ''); if (plan.fromTo[c]) { rsh.getRange(i + 2, 3).setValue(plan.fromTo[c]); rMoved++; } }
    }
    // 2) customer_line_map の customer_id を canonical へ統一（全行・監査のため行は残す）
    var msh = _lbSheet(LINE_BOOKING.MAP_SHEET), mMoved = 0;
    var mvals = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues(), pendingSkipped = 0;
    for (var j = 0; j < mvals.length; j++) {
      var mc = String(mvals[j][MAP_COL.CUSTOMER_ID - 1] || '');
      if (!plan.fromTo[mc]) continue;
      if (String(mvals[j][MAP_COL.AUTH_STATE - 1]) !== 'verified') { pendingSkipped++; continue; }   // pending/rejected（生きた認証コード等）は自動移行しない（Codex#6）
      msh.getRange(j + 2, MAP_COL.CUSTOMER_ID).setValue(plan.fromTo[mc]);
      var note = String(mvals[j][MAP_COL.NOTE - 1] || ''); msh.getRange(j + 2, MAP_COL.NOTE).setValue((note ? note + ' / ' : '') + 'merged<-' + mc);
      mMoved++;
    }
    if (pendingSkipped) Logger.log('⚠️ 非verifiedのfrom-cid行 ' + pendingSkipped + '件は自動移行せず（要人手確認）');
    Logger.log('runMergeDuplicates: 予約' + rMoved + '件・map' + mMoved + '行を canonical へ統合（hash=' + hash + '）');
    return { success: true, groups: plan.groups.length, reservationsMoved: rMoved, mapRowsMoved: mMoved, hash: hash };
  } finally { lock.releaseLock(); }
}

// shadow検証用：GASエディタのRunボタンは引数を渡せないため、引数なしで呼べるラッパー。
function testCloseShadowJuly() { var r = closeAllocationMonth('2026-07', { cutover: true }); Logger.log('closeAllocationMonth結果: ' + JSON.stringify(r)); return r; }

// ================= cutover棚卸しopening（決定0042・Codex10ゲート） =================
// 会計の最上流の根。cutover月M1日時点の凍結残をシートで受け、opening を組み立てて最初の締めに渡す。
//   1) setupCutoverInventorySheet(M) でシート自動生成（会員×契約から固定行・残だけ入力）
//   2) previewCutoverClose(M) で dry-run（issue/breakdown/inputHash を表示・書込なし）
//   3) runCutoverClose(M, hash) で hash一致を確認して cutover締めを実行
var LB_CUTOVER_SHEET = 'cutover_inventory';
var LB_RESIDUAL_INPUT_SHEET = '残数入力';   // オーナー保守の残数リスト（別タブ）。setupがK列へ自動注入する源（B案）。

// オーナー保守の残数リスト（別タブ '残数入力'）を読む。氏名(+電話末尾)で会員に突合。
//   ヘッダ（順不同）：氏名／電話末尾(任意)／月額繰越／残枚数(チケット・レンタル)。完全一致優先→部分一致（"上限""備考"等は除外）。
//   数値は非負整数のみ採用。不正値(負/小数/文字)は bad フラグで注入せず報告。同名・同キー重複は _dupKey で曖昧化。
//   返り値: { exists, err?, byKey, byName, nameCount, entries }。rec={name,phoneTail,monthly,ticket,bad,_dupKey,matched,usedMonthly,usedTicket}
function _lbReadResidualInputTab() {
  var ss = _lbSs();
  var aliases = [LB_RESIDUAL_INPUT_SHEET, '残数ログ', '残数リスト'];   // 別名も許容（オーナー命名ゆれ吸収）
  var sh = null;
  for (var a = 0; a < aliases.length; a++) { sh = ss.getSheetByName(aliases[a]); if (sh) break; }
  if (!sh) return { exists: false, byKey: {}, byName: {}, nameCount: {}, entries: [] };
  var lastCol = sh.getLastColumn();
  var hdr = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  function nrm(s) { return String(s == null ? '' : s).replace(/\s/g, ''); }
  function findCol(exacts, partials, excludes) {
    for (var i = 0; i < hdr.length; i++) if (exacts.indexOf(nrm(hdr[i])) >= 0) return i;   // 完全一致優先
    for (var i2 = 0; i2 < hdr.length; i2++) {
      var h = nrm(hdr[i2]), bad = false;
      for (var e2 = 0; e2 < (excludes || []).length; e2++) if (h.indexOf(excludes[e2]) >= 0) { bad = true; break; }
      if (bad) continue;
      for (var j = 0; j < partials.length; j++) if (h.indexOf(partials[j]) >= 0) return i2;
    }
    return -1;
  }
  var cN = findCol(['氏名', 'お客様名', '名前', '会員名'], ['氏名', '名前'], []);
  if (cN < 0) return { exists: true, err: 'NO_NAME_COL', byKey: {}, byName: {}, nameCount: {}, entries: [] };   // ヘッダ検査は行数に依らず先に行う
  var cP = findCol(['電話末尾', '電話番号末尾', '電話', '電話番号'], ['電話', 'tel', 'TEL'], []);
  var cM = findCol(['月額繰越', '月額繰越回数', '繰越回数', '繰越'], ['月額繰越', '繰越'], ['上限']);
  var cT = findCol(['残枚数', 'チケット残', 'レンタル残', '残数'], ['残枚数', '残'], ['備考', '前回', '上限']);
  if (sh.getLastRow() < 2) return { exists: true, byKey: {}, byName: {}, nameCount: {}, entries: [] };
  function numOrNull(cell) {   // 非負整数のみ採用。それ以外は {v:null, bad:true|false}
    if (cell === '' || cell == null) return { v: null, bad: false };
    var n = Number(cell);
    if (isFinite(n) && n >= 0 && Math.floor(n) === n) return { v: n, bad: false };
    return { v: null, bad: true };
  }
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, lastCol).getValues();
  var byKey = {}, byName = {}, nameCount = {}, entries = [];
  for (var i = 0; i < v.length; i++) {
    var nm = String(v[i][cN] || '').replace(/^\s+|\s+$/g, ''); if (!nm) continue;
    var ph = (cP >= 0) ? _lbNormPhone(v[i][cP]) : '';
    var pt = ph ? ph.slice(-4) : '';
    var moR = (cM >= 0) ? numOrNull(v[i][cM]) : { v: null, bad: false };
    var tkR = (cT >= 0) ? numOrNull(v[i][cT]) : { v: null, bad: false };
    var nn = _lbNormName(nm);
    var rec = { name: nm, phoneTail: pt, monthly: moR.v, ticket: tkR.v, bad: (moR.bad || tkR.bad), matched: false, usedMonthly: false, usedTicket: false };
    var kk = nn + '|' + pt;
    if (byKey[kk]) { byKey[kk]._dupKey = true; rec._dupKey = true; }   // 同一キー重複＝曖昧
    byKey[kk] = rec;
    nameCount[nn] = (nameCount[nn] || 0) + 1;
    if (!byName[nn]) byName[nn] = rec;
    entries.push(rec);
  }
  return { exists: true, byKey: byKey, byName: byName, nameCount: nameCount, entries: entries };
}
var LB_CUTOVER_HEADER = ['customer_id', '氏名', '電話末尾', '区分', 'pack_id', '期限', 'qty', '単価', '月額頻度', 'carry上限(参考)', '残入力★未来予約を引く前(月額=繰越/チケット=残枚数)', '状態(空=未入力/数値=入力/対象外)'];

// 会員（customer_line_map verified）→ {cid:{monthlyRows,packs}}。契約シートは1回だけ読む。
function _lbCutoverEntByCustomer(monthKey) {
  var carryRate = LINE_BOOKING.CARRYOVER_RATE;
  var mems = _lbActiveMembers();
  var csh = _lbContractSheet(); if (!csh || csh.getLastRow() < 2) return { err: 'NO_CONTRACT_SHEET' };
  var cLastCol = csh.getLastColumn();
  var cCols = _lbContractCols(csh.getRange(1, 1, 1, cLastCol).getValues()[0]);
  var cVals = csh.getRange(2, 1, csh.getLastRow() - 1, cLastCol).getValues();
  var entByCustomer = {}, meta = {};
  for (var i = 0; i < mems.length; i++) {
    var m = mems[i];
    var fr = _lbFilterContractRowsFrom(cVals, cCols, m.name, _lbPhoneByCustomerId(m.customerId), m.customerId);
    var _re = _lbRowsToEntitlements(fr.rows, carryRate);
    var ent = _re.entitlements;
    if (_re.issues && _re.issues.length) ent._entIssues = _re.issues;   // 不正契約(繰越上限等)をcutoverでもfail-closedにするため伝播（Codex）
    entByCustomer[m.customerId] = ent;
    meta[m.customerId] = { name: m.name, phone: _lbPhoneByCustomerId(m.customerId), migrationGap: fr.migrationGap };
  }
  return { entByCustomer: entByCustomer, meta: meta, carryRate: carryRate };
}

// 棚卸しシートを会員×契約から自動生成（オーナーは残入力のみ。packIdは固定・手入力させない）。
function setupCutoverInventorySheet(monthKey) {
  monthKey = String(monthKey || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) { Logger.log('❌ BAD_MONTH: ' + monthKey + '（YYYY-MM形式で。例 2026-09）'); return { ok: false, code: 'BAD_MONTH', message: 'monthKeyは YYYY-MM（例 2026-09）' }; }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) { Logger.log('❌ LOCKED: 他の処理が実行中。少し待って再実行を'); return { ok: false, code: 'LOCKED', message: '他の処理が実行中です。少し待って再実行してください。' }; }
  try {
    var e = _lbCutoverEntByCustomer(monthKey); if (e.err) { Logger.log('❌ ' + e.err + '（契約シート読取不可等）'); return { ok: false, code: e.err }; }
    // 不正契約（繰越上限等の不正値・チケット期限欠損）があれば、既存シートを削除・再生成せず停止（fail-closed・Codex）。
    var entIssues = [];
    var _cidsChk = Object.keys(e.entByCustomer);
    for (var _ci = 0; _ci < _cidsChk.length; _ci++) {
      var _entChk = e.entByCustomer[_cidsChk[_ci]];
      if (_entChk && _entChk._entIssues && _entChk._entIssues.length) {
        for (var _ii = 0; _ii < _entChk._entIssues.length; _ii++) entIssues.push({ customerId: _cidsChk[_ci], code: _entChk._entIssues[_ii].code, detail: _entChk._entIssues[_ii].detail });
      }
    }
    if (entIssues.length) {
      Logger.log('❌ CONTRACT_ENTITLEMENT_INVALID（契約に不備あり・既存シート保護のため停止）:');
      entIssues.forEach(function (x) { Logger.log('  ・' + (e.meta[x.customerId] ? e.meta[x.customerId].name : x.customerId) + ' : ' + x.code + (x.code === 'TICKET_NO_EXPIRY' ? '（レンタル/チケットの契約終了日=有効期限が空欄）' : '') + ' ' + x.detail); });
      Logger.log('→ 上記会員の契約を修正してから再実行してください。');
      return { ok: false, code: 'CONTRACT_ENTITLEMENT_INVALID', message: '契約に不備があります（レンタル/チケットの契約終了日欠損・繰越上限の不正値等）。ログの会員を修正して再実行してください。既存の棚卸しシートは変更していません。', issues: entIssues };
    }
    var tz = SETTINGS.TIMEZONE;
    // オーナー保守の残数リスト（別タブ '残数入力'）を読み、登録済み会員のK列へ自動注入（B案）。
    var resid = _lbReadResidualInputTab();
    if (resid.err === 'NO_NAME_COL') { Logger.log('❌ RESIDUAL_TAB_NO_NAME: 「残数入力」タブに氏名列なし'); return { ok: false, code: 'RESIDUAL_TAB_NO_NAME', message: '「残数入力」タブに「氏名」列が見つかりません。ヘッダに氏名/月額繰越/残枚数を用意してください。既存の棚卸しシートは変更していません。' }; }
    // 前回失敗の残骸から復旧：正規が無くtmp/bakだけ残る状態なら、K/L退避の前に正規へ戻す（復旧値を確実に引き継ぐ・Codex）。
    var CN = LB_CUTOVER_SHEET, TMP = CN + '_tmp', BAK = CN + '_bak';
    var _ssR = _lbSs();
    if (!_ssR.getSheetByName(CN)) { var _rec0 = _ssR.getSheetByName(BAK) || _ssR.getSheetByName(TMP); if (_rec0) _rec0.setName(CN); }
    // 既存シートのK列(残入力)・L列(状態=対象外等)を退避＝リストに無い会員の手入力・対象外指定を消さない（保持・冪等性）。
    var prevInputs = {}, prevStatus = {};
    var _prevSh = _lbSs().getSheetByName(LB_CUTOVER_SHEET);
    if (_prevSh && _prevSh.getLastRow() >= 2) {
      var _pv = _prevSh.getRange(2, 1, _prevSh.getLastRow() - 1, LB_CUTOVER_HEADER.length).getValues();
      for (var _x = 0; _x < _pv.length; _x++) {
        var _pk = String(_pv[_x][0]) + '|' + String(_pv[_x][3]) + '|' + String(_pv[_x][4]);
        if (_pv[_x][10] !== '' && _pv[_x][10] != null) prevInputs[_pk] = _pv[_x][10];
        if (_pv[_x][11] !== '' && _pv[_x][11] != null) prevStatus[_pk] = _pv[_x][11];
      }
    }
    // 会員側の同名・同(氏名|末尾)衝突を事前集計＝別人へ複製注入するのを防ぐ（電話末尾4桁は衝突しうる）。
    var cids = Object.keys(e.entByCustomer).sort();
    var memNameCount = {}, memKeyCount = {};
    for (var mc = 0; mc < cids.length; mc++) {
      var _nn = _lbNormName(e.meta[cids[mc]].name), _pt = (e.meta[cids[mc]].phone || '').slice(-4);
      memNameCount[_nn] = (memNameCount[_nn] || 0) + 1;
      memKeyCount[_nn + '|' + _pt] = (memKeyCount[_nn + '|' + _pt] || 0) + 1;
    }
    // 厳格突合：残数側・会員側の双方が一意な時だけ注入。曖昧（同名/末尾不一致/重複/会員側衝突）は注入せず記録。
    var ambiguous = [];
    function residFor(name, phoneTail) {
      var nn = _lbNormName(name), cnt = resid.nameCount[nn] || 0;
      if (cnt === 0) return null;
      if (cnt === 1) {
        var only = resid.byName[nn];
        if (only._dupKey) { ambiguous.push(name + '(重複キー)'); return null; }
        if (phoneTail && only.phoneTail) {
          if (phoneTail !== only.phoneTail) { ambiguous.push(name + '(電話末尾不一致)'); return null; }
          if ((memKeyCount[nn + '|' + phoneTail] || 0) > 1) { ambiguous.push(name + '(会員側 同名+末尾 複数)'); return null; }   // 別人へ複製防止
          only.matched = true; return only;
        }
        if ((memNameCount[nn] || 0) > 1) { ambiguous.push(name + '(会員側 同名複数・末尾照合不可)'); return null; }   // 氏名のみ突合は会員が一意な時だけ
        only.matched = true; return only;
      }
      if (phoneTail) {
        var exact = resid.byKey[nn + '|' + phoneTail];
        if (exact && !exact._dupKey) {
          if ((memKeyCount[nn + '|' + phoneTail] || 0) > 1) { ambiguous.push(name + '(会員側 同名+末尾 複数)'); return null; }
          exact.matched = true; return exact;
        }
      }
      ambiguous.push(name + '(同名複数・特定不可)'); return null;   // 残数側 同名複数で末尾特定できない＝注入しない
    }
    var rows = [], filledMonthly = 0, filledTicket = 0, multiPackNames = [], defaultedFull = [];
    for (var c = 0; c < cids.length; c++) {
      var cid = cids[c], ent = e.entByCustomer[cid], mt = e.meta[cid];
      var phoneTail = (mt.phone || '').slice(-4);
      var rf = residFor(mt.name, phoneTail);
      var cover = _lbMonthlyCoverAtCutover(ent.monthlyRows || [], monthKey, e.carryRate);
      if (cover.has && cover.frequency > 0) {
        var cap = _lbResolveCarryCap(cover.frequency, cover.carryCap, cover.carryRate);   // 頻度テーブル＋顧客override（旧: floor×率）
        var mk = cid + '|月額|', kM = '', lM = '';
        if (rf && rf.monthly != null) { kM = rf.monthly; rf.usedMonthly = true; filledMonthly++; }   // リスト値注入時はL(対象外)をクリア
        else { if (prevInputs[mk] != null) kM = prevInputs[mk]; if (prevStatus[mk] != null) lM = prevStatus[mk]; }
        rows.push([cid, mt.name, phoneTail, '月額', '', '', '', '', cover.frequency, cap, kM, lM]);
      }
      var packs = ent.packs || [];
      var singlePack = (packs.length === 1);
      if (packs.length > 1 && rf && rf.ticket != null) multiPackNames.push(mt.name);   // 複数packは1数字で割れない→手動
      for (var p = 0; p < packs.length; p++) {
        var pk = packs[p];
        var exp = (pk.expiresAt != null && pk.expiresAt > -8e15) ? Utilities.formatDate(new Date(pk.expiresAt), tz, 'yyyy/MM/dd') : '';
        var tk = cid + '|チケット|' + pk.packId, kT = '', lT = '';
        if (rf && rf.ticket != null && singlePack) { kT = rf.ticket; rf.usedTicket = true; filledTicket++; }   // 単一packのみリスト値を自動注入・L対象外はクリア
        else if (rf && singlePack) { kT = pk.qty; rf.usedTicket = true; defaultedFull.push(mt.name + '(' + pk.qty + '枚)'); }   // 残数ログに"行あり・残枚数空欄"→契約枚数を残数に（オーナーが空欄にした意図＝前回保持値より優先）
        else { if (prevInputs[tk] != null) kT = prevInputs[tk]; if (prevStatus[tk] != null) lT = prevStatus[tk]; }
        // 契約枚数のdefaultは【単一packのみ】。複数packで空欄なら埋めない→previewのPACK_ROW_MISSINGで停止（消化済み全復活を防ぐ・Codex Critical）。
        if (kT === '' && lT === '' && singlePack) { kT = pk.qty; defaultedFull.push(mt.name + '(' + pk.qty + '枚)'); }
        rows.push([cid, mt.name, phoneTail, 'チケット', pk.packId, exp, pk.qty, (pk.unitPrice == null ? '' : pk.unitPrice), '', '', kT, lT]);
      }
    }
    // リスト検証の集計：不正値／今回シートに未反映（未登録・氏名不一致・提供値が会員側に当てはまらない）
    var badEntries = [], notReflected = [];
    for (var u = 0; u < resid.entries.length; u++) {
      var en = resid.entries[u];
      if (en.bad) badEntries.push(en.name);
      // 0は「注入不要」＝未反映扱いしない。非0の値が当たらなかった時だけ警告（登録待ち/氏名不一致/区分なし）。
      var hasM = (en.monthly != null && en.monthly > 0), hasT = (en.ticket != null && en.ticket > 0);
      if ((hasM || hasT) && (!en.matched || (hasM && !en.usedMonthly) || (hasT && !en.usedTicket))) notReflected.push(en.name);
    }
    var ss = _lbSs();
    // CN/TMP/BAK は上で定義済み。前回失敗からの復旧は prevInputs 読取り前に実施済み（K/L引継ぎ担保・Codex）。
    // 新データを一時シートへ作成（正規が在るので残骸tmpは破棄して良い）。
    var stTmp = ss.getSheetByName(TMP); if (stTmp) ss.deleteSheet(stTmp);
    var sh = ss.insertSheet(TMP);
    sh.getRange(1, 1, 1, LB_CUTOVER_HEADER.length).setValues([LB_CUTOVER_HEADER]).setFontWeight('bold');
    if (rows.length) sh.getRange(2, 1, rows.length, LB_CUTOVER_HEADER.length).setValues(rows);
    sh.setFrozenRows(1);
    sh.getRange(1, 11).setNote('★重要：ここには「点火時点(' + monthKey + '-01 00:00)の実残」を入れる＝未来予約を引く前の値。\n月額＝前月からの繰越回数（使い残し・上限はJ列参照）。\nチケット＝そのpackの残枚数。\n※点火後の残数＝ここの入力 −（同期＝syncExistingReservationsで取り込む未来予約数）。管理画面の"予約差引後"を入れると二重控除になるので注意。');
    // スワップ：旧正規→bak（正規が在る時のみ古いbakを消してから）→ tmp→正規 → 確認後bak削除。setName失敗時はbakを正規へ戻す。
    var oldCanon = ss.getSheetByName(CN);
    if (oldCanon) { var stBak = ss.getSheetByName(BAK); if (stBak) ss.deleteSheet(stBak); oldCanon.setName(BAK); }
    try { sh.setName(CN); }
    catch (swapErr) { if (!ss.getSheetByName(CN)) { var _b = ss.getSheetByName(BAK); if (_b) _b.setName(CN); } throw swapErr; }
    var doneBak = ss.getSheetByName(BAK); if (doneBak && ss.getSheetByName(CN)) ss.deleteSheet(doneBak);
    Logger.log('cutover_inventory を ' + rows.length + '行で生成（' + cids.length + '名・' + monthKey + '基準）。');
    if (resid.exists) {
      Logger.log('★残数リスト「' + LB_RESIDUAL_INPUT_SHEET + '」から自動注入：月額' + filledMonthly + '件／チケット' + filledTicket + '件。');
      if (notReflected.length) Logger.log('⚠️ リストにあるが未反映（未登録/氏名不一致/会員側に該当区分なし）' + notReflected.length + '名：' + notReflected.join('、'));
      if (ambiguous.length) Logger.log('⚠️ 曖昧で注入せず（同名・電話不一致・重複）：' + ambiguous.join('、'));
      if (multiPackNames.length) Logger.log('⚠️ 複数packのため自動注入せず手動入力要：' + multiPackNames.join('、'));
      if (badEntries.length) Logger.log('⚠️ 残数リストに不正値（負/小数/文字）' + badEntries.length + '名：' + badEntries.join('、') + ' ← 修正を');
      if (defaultedFull.length) Logger.log('ℹ️ 残数ログ空欄のため契約マスタのチケット枚数を残数として使用（消化前提なし）' + defaultedFull.length + '件：' + defaultedFull.join('、'));
    } else {
      var _names = _lbSs().getSheets().map(function (s) { return s.getName(); }).join(' / ');
      Logger.log('（残数リスト「' + LB_RESIDUAL_INPUT_SHEET + '」タブが見つかりません＝手入力モード。現在のタブ一覧: ' + _names);
      Logger.log(' → 残数リストを使うには、タブ名を正確に「' + LB_RESIDUAL_INPUT_SHEET + '」にしてください（前後の空白・全角半角に注意））');
    }
    Logger.log('★K列「残入力」＝点火時点の実残（未来予約を引く前）。月額=繰越回数／チケット=残枚数。');
    Logger.log('  順序：①旧受付停止→②syncExistingReservations→③この棚卸し入力→④previewCutoverClose→⑤approveMigrationBalance(hash)。');
    return { ok: true, monthKey: monthKey, members: cids.length, rows: rows.length,
      residualTab: resid.exists, filledMonthly: filledMonthly, filledTicket: filledTicket,
      notReflected: notReflected, ambiguous: ambiguous, multiPack: multiPackNames, badEntries: badEntries };
  } finally { lock.releaseLock(); }
}

// ── GASエディタのRunボタンは引数を渡せない。月を固定した実行用ラッパー（対象月を変えるならここを編集）──
var CUTOVER_MONTH = '2026-09';   // ← 点火月。10/1へ延期時は '2026-10' に変更
function runSetupCutover() { var r = setupCutoverInventorySheet(CUTOVER_MONTH); Logger.log('=== runSetupCutover(' + CUTOVER_MONTH + ') 結果 ===\n' + JSON.stringify(r)); return r; }
function runPreviewCutover() { var r = previewCutoverClose(CUTOVER_MONTH); Logger.log('=== runPreviewCutover(' + CUTOVER_MONTH + ') 結果 ===\n' + JSON.stringify(r)); return r; }
// ローリング一括移行：登録済み全員の残数を確定（setup→preview→承認を内部で一気に実行）。会員登録後にこれを1回叩くだけ。
//   preview に error（CARRY_EXCEEDS_CAP等）がある間は承認せず停止＝不正なまま確定しない。何度でも安全に再実行可。
function runCutoverApprove() {
  var s = setupCutoverInventorySheet(CUTOVER_MONTH);
  if (!s.ok) { Logger.log('❌ setup失敗（上のログの理由を修正して再実行）: ' + JSON.stringify(s)); return s; }
  Logger.log('setup: 会員' + s.members + '名／行' + s.rows + '／自動注入 月額' + s.filledMonthly + '・チケット' + s.filledTicket + (s.notReflected && s.notReflected.length ? '／未反映' + s.notReflected.length + '名(=未登録等・登録後に自動で入る)' : ''));
  var p = previewCutoverClose(CUTOVER_MONTH);
  if (!p.ok) { Logger.log('❌ preview: error ' + p.blockingCount + '件を解消してから再実行（上のログの[error]行を参照）'); return p; }
  try { SpreadsheetApp.flush(); Utilities.sleep(2000); } catch (e) { }   // 承認(migration_balanceの入替)前に小休止＝連続SS操作のタイムアウト緩和
  var a;
  try { a = approveMigrationBalance(CUTOVER_MONTH, '中野', p.inputHash); }
  catch (e2) { Logger.log('⚠️ 承認でSSタイムアウト等: ' + e2.message + ' → もう一度 runCutoverApprove を実行してください（setup/preview/hashは冪等）'); return { ok: false, code: 'EXCEPTION', message: e2.message }; }
  Logger.log('=== runCutoverApprove 結果 ===\n' + JSON.stringify(a));
  if (a.ok) Logger.log('✅ 登録済み ' + a.members + '名の残数(初期残高)を確定しました。以降この会員はLINEで正しい残数で予約できます。');
  return a;
}
// ローリング運用の"1ボタン"：①既存の未来予約を同期(残数から差し引く)→②残数の初期残高を確定。
//   会員を登録した後にこれを1回叩けば、登録済み全員が「残数−既存予約」の正しい状態になる。何度でも安全に再実行可。
function runRollingMigrate() {
  Logger.log('① 既存の未来予約を同期（登録済み会員ぶんをline_reservationsへ取込＝残数から差し引く土台）...');
  var sy;
  try { sy = syncExistingReservations(); Logger.log('  同期結果: ' + JSON.stringify(sy)); }
  catch (err) { Logger.log('  ❌ 同期で例外: ' + err.message + ' → 承認を中止（予約が引かれないまま承認しない）。原因を解消して再実行。'); return { ok: false, code: 'SYNC_EXCEPTION', message: err.message }; }
  if (!sy || sy.success !== true) { Logger.log('  ❌ 同期が未完了（' + (sy && sy.code ? sy.code : 'unknown') + '）→ 承認を中止。既存予約が残数に反映されないまま予約可能になるのを防ぐ。原因(定期イベント等)を解消して再実行。'); return { ok: false, code: 'SYNC_INCOMPLETE', sync: sy }; }
  if ((sy.unlinked || 0) > 0 || (sy.badSur || 0) > 0 || (sy.anomalies || 0) > 0) Logger.log('  ⚠️ 同期の要確認：未紐付け' + (sy.unlinked || 0) + '件／担当姓不明' + (sy.badSur || 0) + '件／異常' + (sy.anomalies || 0) + '件。未登録会員ぶんは正常だが、登録済み会員の予約が未紐付けなら残数から引かれない＝line_unlinkedシートを確認（姓のみタイトルは renameSurname 済みか）。');
  try { SpreadsheetApp.flush(); Utilities.sleep(3000); } catch (e) { }   // 同期直後の連続SS操作でタイムアウトしやすい→flush+小休止で緩和
  Logger.log('② 残数の初期残高を確定...');
  return runCutoverApprove();
}
// 定期予約(繰り返しイベント)を単発の予定に自動変換（同期を通すため）。破壊的なので dryRun=true で必ず先に確認。
//   同期windowと同じ範囲の「予約形式(種別_担当姓_顧客)の繰り返しイベント」の各回を単発予定として作成→元の定期シリーズを削除。
// 点火月(CUTOVER_MONTH)の末尾(月末23:59)を返す。定期の単発化/削除は「その月だけ」に限定＝10月以降は触らない。
function _lbCutoverMonthEnd() {
  var mk = CUTOVER_MONTH, y = parseInt(mk.slice(0, 4), 10), mo = parseInt(mk.slice(5, 7), 10);
  var nm = (mo === 12) ? ((y + 1) + '-01') : (y + '-' + (mo + 1 < 10 ? '0' + (mo + 1) : String(mo + 1)));
  return new Date(_lbFirstOfMonthMsJst(nm) - 1);
}
function convertRecurringBookingsToSingles(dryRun) {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var tz = SETTINGS.TIMEZONE, now = new Date(), endD = _lbCutoverMonthEnd();   // 点火月の月末まで＝9月内のみ
  var cals = [CALENDAR_IDS.CAPACITY_B1, CALENDAR_IDS.CAPACITY_1F];
  var KINDS = { '通常': 1, 'モニター': 1, 'オンライン': 1, 'チケット': 1, '振替': 1, 'レンタル': 1, '体験': 1, 'カウンセリング': 1, 'ペア': 1, '招待': 1, '単発': 1 };
  function isBookingTitle(t) { var p = String(t == null ? '' : t).replace(/^\[RESERVED\]\s*/, '').replace(/^✅\s*/, '').split('_'); return p.length >= 3 && KINDS[_lbNormTok(p[0])]; }
  // 既存の単発(非recurring)を先に把握＝二重作成を防ぐ（冪等）。キー＝タイトル|開始ms
  var singleKeys = {}, occs = [];
  for (var c0 = 0; c0 < cals.length; c0++) {
    var calS = CalendarApp.getCalendarById(cals[c0]); if (!calS) continue;
    var evS = calS.getEvents(now, endD);
    for (var s0 = 0; s0 < evS.length; s0++) { var e0 = evS[s0]; if (e0.isRecurringEvent() || !isBookingTitle(e0.getTitle())) continue; singleKeys[e0.getTitle() + '|' + e0.getStartTime().getTime()] = 1; }
  }
  for (var c = 0; c < cals.length; c++) {
    var cal = CalendarApp.getCalendarById(cals[c]); if (!cal) continue;
    var evs = cal.getEvents(now, endD);
    for (var e = 0; e < evs.length; e++) {
      var ev = evs[e];
      if (!ev.isRecurringEvent() || !isBookingTitle(ev.getTitle())) continue;
      if (singleKeys[ev.getTitle() + '|' + ev.getStartTime().getTime()]) continue;   // 既に単発あり＝スキップ（冪等）
      occs.push({ calId: cals[c], title: ev.getTitle(), start: ev.getStartTime(), end: ev.getEndTime(), desc: ev.getDescription() || '', loc: ev.getLocation() || '' });
    }
  }
  Logger.log((dryRun ? '【DRYRUN・変更なし】' : '【実行】') + ' 単発を新規作成する対象 ' + occs.length + '件（既存単発と重複する回は除外・' + CUTOVER_MONTH + '月内のみ）');
  occs.forEach(function (o) { Logger.log('  ・' + _lbFmtWhenJaPad(o.start) + '  ' + o.title); });
  if (dryRun) { Logger.log('→ 問題なければ runConvertRecurring() で単発を作成 → その後 runDeleteFutureRecurring() で定期の未来回を削除。'); return { dryRun: true, toCreate: occs.length }; }
  var created = 0;
  for (var i = 0; i < occs.length; i++) { var o = occs[i]; var cal2 = CalendarApp.getCalendarById(o.calId); if (!cal2) continue; cal2.createEvent(o.title, o.start, o.end, { description: o.desc, location: o.loc }); created++; }
  Logger.log('✅ 単発 ' + created + '件を新規作成（既存単発は重複させず）。次に runDeleteFutureRecurring() で定期の未来回を削除してください。');
  return { dryRun: false, created: created };
}
function runConvertRecurringDryRun() { return convertRecurringBookingsToSingles(true); }
function runConvertRecurring() { return convertRecurringBookingsToSingles(false); }

// getEventSeriesById はID書式にうるさい。生ID／日時サフィックス除去／@google.com除去 の各組合せで粘る。
function _lbTryGetSeries(rid) {
  var base = String(rid || '');
  var cands = [base, base.replace(/_\d{8}T\d{6}Z?/, ''), base.replace(/@google\.com$/, ''), base.replace(/_\d{8}T\d{6}Z?/, '').replace(/@google\.com$/, '')];
  for (var i = 0; i < cands.length; i++) { if (!cands[i]) continue; try { var s = CalendarApp.getEventSeriesById(cands[i]); if (s) return s; } catch (x) { } }
  return null;
}
// 予約形式の「定期シリーズだけ」を削除（単発は作成済みなので作らない＝二重化の後始末）。dryRunで対象確認。
function deleteRecurringBookingSeries(dryRun) {
  var tz = SETTINGS.TIMEZONE, now = new Date(), endD = new Date(now.getTime() + SETTINGS.SYNC_DAYS * 86400000);
  var cals = [CALENDAR_IDS.CAPACITY_B1, CALENDAR_IDS.CAPACITY_1F];
  var KINDS = { '通常': 1, 'モニター': 1, 'オンライン': 1, 'チケット': 1, '振替': 1, 'レンタル': 1, '体験': 1, 'カウンセリング': 1, 'ペア': 1, '招待': 1, '単発': 1 };
  function isBookingTitle(t) { var p = String(t == null ? '' : t).replace(/^\[RESERVED\]\s*/, '').replace(/^✅\s*/, '').split('_'); return p.length >= 3 && KINDS[_lbNormTok(p[0])]; }
  var seen = {}, del = 0, fail = [];
  for (var c = 0; c < cals.length; c++) {
    var cal = CalendarApp.getCalendarById(cals[c]); if (!cal) continue;
    var evs = cal.getEvents(now, endD);
    for (var e = 0; e < evs.length; e++) {
      var ev = evs[e];
      if (!ev.isRecurringEvent() || !isBookingTitle(ev.getTitle())) continue;
      var rid = ev.getId(); if (seen[rid]) continue; seen[rid] = ev.getTitle();
      if (dryRun) continue;
      var series = _lbTryGetSeries(rid);
      if (series) { try { series.deleteEventSeries(); del++; } catch (x2) { fail.push(ev.getTitle() + ': ' + x2.message); } }
      else fail.push(ev.getTitle() + ': series取得不可（手動削除要）');
    }
  }
  var names = Object.keys(seen).map(function (k) { return seen[k]; });
  Logger.log((dryRun ? '【DRYRUN】' : '【実行】') + ' 定期シリーズ ' + names.length + '系統: ' + names.join(' / '));
  if (!dryRun) { Logger.log('✅ 削除 ' + del + '系統' + (fail.length ? (' / ⚠️失敗 ' + fail.length + '件（下記を手動削除）:\n  ' + fail.join('\n  ')) : '')); }
  return { dryRun: !!dryRun, series: names.length, deleted: del, failed: fail };
}
function runDeleteRecurringSeries() { return deleteRecurringBookingSeries(false); }

// 【安全版】定期予約の「未来の該当回だけ」を個別に削除（deleteEvent=この予定のみ）。過去には一切触れない（今日以降のwindowのみ走査）。
//   単発は作成済みなので作らない。isRecurringEventの回だけ消す＝作成した単発(非recurring)は残る。dryRunで対象確認。
function deleteFutureRecurringOccurrences(dryRun) {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var tz = SETTINGS.TIMEZONE, now = new Date(), endD = _lbCutoverMonthEnd();   // 点火月の月末まで＝9月内のみ（10月以降の定期は残す）
  var cals = [CALENDAR_IDS.CAPACITY_B1, CALENDAR_IDS.CAPACITY_1F];
  var KINDS = { '通常': 1, 'モニター': 1, 'オンライン': 1, 'チケット': 1, '振替': 1, 'レンタル': 1, '体験': 1, 'カウンセリング': 1, 'ペア': 1, '招待': 1, '単発': 1 };
  function isBookingTitle(t) { var p = String(t == null ? '' : t).replace(/^\[RESERVED\]\s*/, '').replace(/^✅\s*/, '').split('_'); return p.length >= 3 && KINDS[_lbNormTok(p[0])]; }
  var del = 0, fail = [], list = [];
  for (var c = 0; c < cals.length; c++) {
    var cal = CalendarApp.getCalendarById(cals[c]); if (!cal) continue;
    var evs = cal.getEvents(now, endD);   // ★今日以降のみ＝過去は対象外
    for (var e = 0; e < evs.length; e++) {
      var ev = evs[e];
      if (!ev.isRecurringEvent() || !isBookingTitle(ev.getTitle())) continue;   // 定期の回のみ（作成済み単発は非recurring＝除外）
      list.push(_lbFmtWhenJaPad(ev.getStartTime()) + '  ' + ev.getTitle());
      if (dryRun) continue;
      try { ev.deleteEvent(); del++; } catch (x) { fail.push(ev.getTitle() + ' ' + Utilities.formatDate(ev.getStartTime(), tz, 'MM/dd HH:mm') + ': ' + x.message); }
    }
  }
  Logger.log((dryRun ? '【DRYRUN・変更なし】' : '【実行】') + ' 未来の定期回 ' + list.length + '件（今日以降のみ・過去は対象外）');
  list.forEach(function (d) { Logger.log('  ・' + d); });
  if (!dryRun) Logger.log('✅ 削除 ' + del + '件' + (fail.length ? (' / ⚠️失敗 ' + fail.length + '件:\n  ' + fail.join('\n  ')) : '') + ' → 9月は作成済みの単発だけが残ります。');
  return { dryRun: !!dryRun, occurrences: list.length, deleted: del, failed: fail };
}
function runDeleteFutureRecurringDryRun() { return deleteFutureRecurringOccurrences(true); }
function runDeleteFutureRecurring() { return deleteFutureRecurringOccurrences(false); }

// 予約タイトルの顧客名が「姓のみ(会員D様)」の予約を、登録フルネーム(会員D)に一括改名（同期でマッチさせる為）。
//   安全条件（Codex）：姓が【全verified会員中で一意】＋【担当も一致】の時だけ自動改名。曖昧は改名せずフラグ→手動。dryRunで必ず確認。
function renameSurnameTitlesToFullName(dryRun) {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var tz = SETTINGS.TIMEZONE, now = new Date(), endD = new Date(now.getTime() + SETTINGS.SYNC_DAYS * 86400000);
  var cals = [CALENDAR_IDS.CAPACITY_B1, CALENDAR_IDS.CAPACITY_1F];
  var KINDS = { '通常': 1, 'モニター': 1, 'オンライン': 1, 'チケット': 1, '振替': 1, 'レンタル': 1, '体験': 1, 'カウンセリング': 1, 'ペア': 1, '招待': 1, '単発': 1 };
  function isBookingTitle(t) { var p = String(t == null ? '' : t).replace(/^\[RESERVED\]\s*/, '').replace(/^✅\s*/, '').split('_'); return p.length >= 3 && KINDS[_lbNormTok(p[0])]; }
  // 照合先＝契約マスタ全員（未登録会員のフルネームも含む）。氏名でユニーク化。担当は_lbTrainerIdByNameでidへ。
  var members = [], _seen = {};   // {norm, name, trainerId}
  var csh = _lbContractSheet();
  if (csh && csh.getLastRow() >= 2) {
    var _lc = csh.getLastColumn(), _cols = _lbContractCols(csh.getRange(1, 1, 1, _lc).getValues()[0]);
    if (_cols.name >= 0) {
      var _cv = csh.getRange(2, 1, csh.getLastRow() - 1, _lc).getValues();
      for (var mi = 0; mi < _cv.length; mi++) {
        var nm = String(_cv[mi][_cols.name] || '').replace(/^\s+|\s+$/g, ''); if (!nm) continue;
        var nn = _lbNormName(nm); if (!nn || _seen[nn]) continue; _seen[nn] = 1;
        var trId = (_cols.trainer >= 0) ? (_lbTrainerIdByName(String(_cv[mi][_cols.trainer] || '')) || '') : '';
        members.push({ norm: nn, name: nm, trainerId: trId });
      }
    }
  }
  var surToId = {}; for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) { var tr = CALENDAR_IDS.TRAINERS[t]; surToId[_lbNormTok(tr.name.split(' ')[0])] = tr.id; }
  var proposed = [], flagged = [], renamed = 0;
  for (var c = 0; c < cals.length; c++) {
    var cal = CalendarApp.getCalendarById(cals[c]); if (!cal) continue;
    var evs = cal.getEvents(now, endD);
    for (var e = 0; e < evs.length; e++) {
      var ev = evs[e], title = ev.getTitle();
      if (!isBookingTitle(title)) continue;
      var body = title.replace(/^\[RESERVED\]\s*/, '').replace(/^✅\s*/, ''), parts = body.split('_');
      if (parts.length < 3) continue;
      var sur = _lbNormTok(parts[1]), cust = parts.slice(2).join('_').replace(/^\s+|\s+$/g, ''), custNorm = _lbNormName(cust);
      if (!custNorm) continue;
      if (members.some(function (m) { return m.norm === custNorm; })) continue;   // 既にフルネーム一致＝skip
      var trId = surToId[sur] || '';
      var cand = members.filter(function (m) { return m.norm.length > custNorm.length && m.norm.indexOf(custNorm) === 0; });   // 姓prefix（全会員中）
      var candTr = cand.filter(function (m) { return trId && m.trainerId === trId; });
      var when = _lbFmtWhenJaPad(ev.getStartTime());
      if (cand.length === 1 && trId && candTr.length === 1) {   // 全会員中で姓一意＋担当一致 のみ自動改名
        var full = candTr[0].name, hadSama = /様\s*$/.test(cust);
        var newCust = full + ((hadSama && !/様\s*$/.test(full)) ? '様' : '');
        var newTitle = parts[0] + '_' + parts[1] + '_' + newCust;
        proposed.push(when + '  「' + title + '」 → 「' + newTitle + '」');
        if (!dryRun) { ev.setTitle(newTitle); renamed++; }
      } else if (cand.length > 0) {
        flagged.push(when + '  「' + title + '」（候補' + cand.length + '名・担当一致' + candTr.length + '名＝要手動）');
      }
    }
  }
  Logger.log((dryRun ? '【DRYRUN・変更なし】' : '【実行】') + ' フルネーム改名 対象' + proposed.length + '件 / 曖昧(手動要)' + flagged.length + '件');
  proposed.forEach(function (p) { Logger.log('  ・' + p); });
  if (flagged.length) { Logger.log('--- 曖昧で自動改名せず（手動で直す）---'); flagged.forEach(function (f) { Logger.log('  ⚠️ ' + f); }); }
  if (!dryRun) Logger.log('✅ ' + renamed + '件を改名。次に runRollingMigrate で同期すれば予約が残数から差し引かれます。');
  return { dryRun: !!dryRun, proposed: proposed.length, flagged: flagged.length, renamed: renamed };
}
function runRenameSurnameDryRun() { return renameSurnameTitlesToFullName(true); }
function runRenameSurname() { return renameSurnameTitlesToFullName(false); }

// 時間トリガーから呼ぶ自動移行。runRollingMigrateを実行し、結果を migrate_status シートに1行記録（黙って止まらない）。
//   ※トリガー登録はGASエディタの「トリガー」画面で autoRollingMigrate を時間主導・30分毎に設定（新スコープ不要）。
var LB_MIGRATE_STATUS_SHEET = 'migrate_status';
function autoRollingMigrate() {
  var r;
  // 同期＋残数確定（新規登録会員の既存カレンダー予約も差し引く／同期失敗なら承認しない・Codex）。
  //   タイムアウト時はEXCEPTION＝次回30分後に自動再試行。同期未完了(定期イベント等)はSYNC_INCOMPLETEで通知。
  try { r = runRollingMigrate(); } catch (e) { r = { ok: false, code: 'EXCEPTION', message: e.message }; }
  try {
    var ss = _lbSs(); var sh = ss.getSheetByName(LB_MIGRATE_STATUS_SHEET) || ss.insertSheet(LB_MIGRATE_STATUS_SHEET);
    if (sh.getLastRow() === 0) { sh.getRange(1, 1, 1, 4).setValues([['実行時刻', '結果', '要約', '詳細']]).setFontWeight('bold'); sh.setFrozenRows(1); }
    var when = Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm');
    var okTxt = (r && r.ok) ? '✅OK' : (r && r.code === 'EXCEPTION' ? '↻一時失敗(次回再試行)' : '⚠️停止');
    var summary = (r && r.ok) ? (r.members + '名の残数を確定') : ((r && r.code === 'EXCEPTION') ? '一時的エラー（' + (r.message || '') + '）→次回自動再試行' : '停止: ' + (r && r.code ? r.code : 'error') + '（要修正）');
    sh.insertRowsAfter(1, 1); sh.getRange(2, 1, 1, 4).setValues([[when, okTxt, summary, String(JSON.stringify(r)).slice(0, 500)]]);
  } catch (e2) { Logger.log('migrate_status記録失敗: ' + e2.message); }
  // データ不備(preview error等)のみ通知＝要修正。一時的タイムアウト(EXCEPTION)は次回30分後に自動再試行するので通知しない（誤アラート防止）。
  if (r && !r.ok && r.code !== 'EXCEPTION') throw new Error('自動残数移行が停止: ' + r.code + ' — migrate_statusと preview の[error]行を確認し、契約/残数を修正してください。');
  return r;
}

// 棚卸しシート → inv マップ。空セル=blank（≠0）、数値=input、「対象外」=na を厳守。
function _lbReadCutoverInventory() {
  var ss = _lbSs(); var sh = ss.getSheetByName(LB_CUTOVER_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, LB_CUTOVER_HEADER.length).getValues();
  var inv = {};
  for (var i = 0; i < v.length; i++) {
    var cid = String(v[i][0] || '').replace(/^\s+|\s+$/g, ''); if (!cid) continue;
    var name = String(v[i][1] || ''), kind = String(v[i][3] || ''), pid = String(v[i][4] || '');
    var rawIn = v[i][10], stText = String(v[i][11] || '').replace(/^\s+|\s+$/g, '');
    var status, val = null;
    if (stText === '対象外') status = 'na';
    else if (rawIn === '' || rawIn == null) status = 'blank';
    else if (isFinite(Number(rawIn))) { status = 'input'; val = Number(rawIn); }
    else status = 'blank';
    if (!inv[cid]) inv[cid] = { name: name, monthly: null, packs: {} };
    if (kind === '月額') inv[cid].monthly = { status: status, carry: val };
    else if (kind === 'チケット' && pid) inv[cid].packs[pid] = { status: status, remaining: val };
  }
  return inv;
}

// opening の安定ハッシュ（承認と実行の同一性担保・gate9）。
function _lbCutoverOpeningHash(opening) {
  var cids = Object.keys(opening).sort(), parts = [];
  for (var c = 0; c < cids.length; c++) {
    var op = opening[cids[c]];
    var ck = Object.keys(op.carry || {}).sort().map(function (k) { return k + '=' + op.carry[k]; }).join(',');
    var pk = Object.keys(op.packsUsed || {}).sort().map(function (k) { return k + '=' + op.packsUsed[k]; }).join(',');
    parts.push(cids[c] + '|carry:' + ck + '|packs:' + pk + '|cm:' + op.cutoverMonth);
  }
  return _lbHashStr(parts.join('||'));
}

// dry-run：opening を組み立て、issue/breakdown/inputHash を表示（書込なし）。オーナーはこれで確認してから承認。
function previewCutoverClose(monthKey) {
  monthKey = String(monthKey || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) return { ok: false, code: 'BAD_MONTH' };
  var e = _lbCutoverEntByCustomer(monthKey); if (e.err) return { ok: false, code: e.err };
  var inv = _lbReadCutoverInventory(); if (!inv) return { ok: false, code: 'NO_INVENTORY', message: 'cutover_inventory未作成→setupCutoverInventorySheet(' + monthKey + ')を先に' };
  var r = _lbBuildCutoverOpening(inv, e.entByCustomer, monthKey, e.carryRate);
  var hash = _lbCutoverOpeningHash(r.opening);
  Logger.log('=== previewCutoverClose ' + monthKey + ' ===');
  Logger.log('ok=' + r.ok + ' / blocking(error)=' + r.blockingCount + ' / inputHash=' + hash);
  for (var i = 0; i < r.issues.length; i++) Logger.log('  [' + r.issues[i].severity + '] ' + r.issues[i].code + ' : ' + r.issues[i].detail);
  for (var b = 0; b < r.breakdown.length; b++) {
    var bk = r.breakdown[b];
    var mline = bk.monthly ? ('月額 頻度' + bk.monthly.frequency + '/上限' + bk.monthly.cap + '/繰越' + bk.monthly.carry) : '月額なし';
    var pline = bk.packs.map(function (x) { return x.packId + ':残' + x.remaining + '/使用' + x.used + (x.expired ? '(失効)' : ''); }).join(' ');
    var _fut = _lbCountReservations(bk.customerId, 'future');   // #6：同期済みの未来予約＝棚卸し入力からこの分だけ点火後に引かれる（二重控除チェック）
    Logger.log('  ' + bk.customerId + ' ' + bk.name + ' | ' + mline + ' | ' + pline + ' | 未来予約' + _fut + '件(点火後この分が残数から減る)');
  }
  if (r.ok) {
    Logger.log('→ 問題なし。inputHash = ' + hash);
    Logger.log('  ・残数の初期残高を確定： approveMigrationBalance("' + monthKey + '", "承認者名", "' + hash + '")');
    Logger.log('  ・会計を締める（段階5）： runCutoverClose("' + monthKey + '", ' + hash + ')');
    Logger.log('  ※このhashは今の棚卸し内容に対応。棚卸しを変えたら再度previewして新しいhashで承認すること。');
  } else Logger.log('→ error ' + r.blockingCount + '件を解消してから再preview。');
  return { ok: r.ok, monthKey: monthKey, inputHash: hash, blockingCount: r.blockingCount, issues: r.issues };
}

// 承認実行：opening を再構築し inputHash 一致を確認（gate9）→ cutover締め。preview で出た hash を渡す。
function runCutoverClose(monthKey, approvedHash) {
  monthKey = String(monthKey || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) return { success: false, code: 'BAD_MONTH' };
  var e = _lbCutoverEntByCustomer(monthKey); if (e.err) return { success: false, code: e.err };
  var inv = _lbReadCutoverInventory(); if (!inv) return { success: false, code: 'NO_INVENTORY' };
  var r = _lbBuildCutoverOpening(inv, e.entByCustomer, monthKey, e.carryRate);
  if (!r.ok) return { success: false, code: 'OPENING_HAS_ERRORS', blockingCount: r.blockingCount, issues: r.issues };
  var hash = _lbCutoverOpeningHash(r.opening);
  if (approvedHash == null || String(approvedHash) !== String(hash)) return { success: false, code: 'HASH_MISMATCH', message: '承認hash(' + approvedHash + ')≠現在(' + hash + ')。棚卸しが変わった→再preview必須', currentHash: hash };
  Logger.log('runCutoverClose: opening検証OK（hash=' + hash + '）→ closeAllocationMonth(' + monthKey + ', cutover)');
  return closeAllocationMonth(monthKey, { cutover: true, opening: r.opening });
}

// GASエディタRunボタン用（引数不可対応）：月は Script Property LB_TARGET_MONTH(YYYY-MM)、hashはpreview時に保存→approvedで実行。
//   runは runCutoverClose 内で opening を再構築しhash再照合するため、preview後に棚卸しが変われば自動でmismatch（安全）。
function previewCutoverCloseTarget() {
  var mk = _lbProp('LB_TARGET_MONTH'); if (!mk) { Logger.log('⛔ Script Property LB_TARGET_MONTH を YYYY-MM で設定してください'); return { ok: false, code: 'NO_TARGET_MONTH' }; }
  var r = previewCutoverClose(mk);
  if (r.ok) { PropertiesService.getScriptProperties().setProperty('LB_CUTOVER_APPROVED', mk + '|' + r.inputHash); Logger.log('→ 内容OKなら runCutoverCloseTarget() で締め実行'); }
  return r;
}
function runCutoverCloseTarget() {
  var mk = _lbProp('LB_TARGET_MONTH'); if (!mk) return { success: false, code: 'NO_TARGET_MONTH' };
  var appr = String(_lbProp('LB_CUTOVER_APPROVED') || '').split('|');
  if (appr[0] !== mk || !appr[1]) return { success: false, code: 'NO_PREVIEW', message: '先に previewCutoverCloseTarget() を実行し内容確認を' };
  return runCutoverClose(mk, appr[1]);
}

// 会員残数の初期残高を確定＝migration_balance へ承認付きで書込む（移行B1）。会計棚卸しツールの opening を再利用。
//   前提：setupCutoverInventorySheet(月) で棚卸しシート生成→残数入力→previewCutoverClose(月) で内容確認済み。
//   これ以降 _lbBuildHome/getBookableRemaining が承認済みopeningを使う（月次遷移・繰越・pack単位で正しく算出）。
//   ★expectedHash 必須（Codex#5）：previewCutoverClose(月) が出す inputHash を渡す＝preview後に棚卸しが変わっていないことを保証。
//     不一致なら承認せず INVENTORY_CHANGED。書込はtemp→swap（旧migration_balanceを残したまま新規に書き、成功後に入替＝失敗時のopening喪失を防ぐ）。
function approveMigrationBalance(monthKey, approver, expectedHash) {
  monthKey = String(monthKey || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) return { ok: false, code: 'BAD_MONTH', message: 'monthKeyは YYYY-MM' };
  approver = String(approver || '').trim(); if (!approver) return { ok: false, code: 'NO_APPROVER', message: '承認者名を渡してください' };
  expectedHash = String(expectedHash == null ? '' : expectedHash).trim();
  if (!expectedHash) return { ok: false, code: 'NO_PREVIEW_HASH', message: '先に previewCutoverClose(' + monthKey + ') を実行し、表示された inputHash を第3引数で渡してください（棚卸しの改変を防ぐため）。' };
  var e = _lbCutoverEntByCustomer(monthKey); if (e.err) return { ok: false, code: e.err };
  var inv = _lbReadCutoverInventory(); if (!inv) return { ok: false, code: 'NO_INVENTORY', message: '先に setupCutoverInventorySheet(' + monthKey + ') と残数入力を' };
  var r = _lbBuildCutoverOpening(inv, e.entByCustomer, monthKey, e.carryRate);
  if (!r.ok) return { ok: false, code: 'OPENING_HAS_ERRORS', blockingCount: r.blockingCount, issues: r.issues };
  var hash = _lbCutoverOpeningHash(r.opening);
  if (String(hash) !== expectedHash) return { ok: false, code: 'INVENTORY_CHANGED', message: 'previewCutoverClose以降に棚卸しが変更されています。再度previewして最新のinputHashで承認してください。', currentHash: hash };
  var tz = SETTINGS.TIMEZONE, today = Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd');
  var rows = [], cids = Object.keys(r.opening).sort();
  for (var c = 0; c < cids.length; c++) {
    var cid = cids[c], op = r.opening[cid], carry = (op.carry && op.carry[monthKey] != null) ? op.carry[monthKey] : 0;
    rows.push([cid, monthKey, carry, JSON.stringify(op.packsUsed || {}), today, approver, today, (e.meta[cid] ? e.meta[cid].name : '')]);
  }
  // 承認のwrite+swapをScriptLockで直列化（二重実行の_new競合を防ぐ・Codex#3）。
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, code: 'BUSY', message: '他の処理が実行中です。少し待って再度お試しください。' };
  try {
    var ss = _lbSs(), tmpName = LB_MIGBAL_SHEET + '_new', bakName = LB_MIGBAL_SHEET + '_bak';
    var tOld = ss.getSheetByName(tmpName); if (tOld) ss.deleteSheet(tOld);
    var bOld = ss.getSheetByName(bakName); if (bOld) ss.deleteSheet(bOld);   // 前回失敗の残骸を掃除
    var tmp = ss.insertSheet(tmpName);
    tmp.getRange(1, 1, 1, 8).setValues([['customer_id', 'cutover_month', 'carry', 'packs_json', '基準日', '承認者', '承認日', '氏名']]).setFontWeight('bold');
    tmp.getRange(1, 2, tmp.getMaxRows(), 1).setNumberFormat('@');
    if (rows.length) tmp.getRange(2, 1, rows.length, 8).setValues(rows);
    if (tmp.getLastRow() !== rows.length + 1) { ss.deleteSheet(tmp); return { ok: false, code: 'WRITE_FAILED', message: '書込検証に失敗（旧migration_balanceは保持）。再実行してください。' }; }
    // swap：旧→_bak にrename → _new→正規名 → _bak削除。setName失敗時は _bak→正規名 で復元（正規名が消えない）。
    var old = ss.getSheetByName(LB_MIGBAL_SHEET);
    if (old) old.setName(bakName);
    try { tmp.setName(LB_MIGBAL_SHEET); }
    catch (swapErr) {
      var b = ss.getSheetByName(bakName); if (b) b.setName(LB_MIGBAL_SHEET);   // 旧を正規名へ復元
      try { ss.deleteSheet(tmp); } catch (x) {}
      return { ok: false, code: 'SWAP_FAILED', message: '入替に失敗（旧migration_balanceを復元）。再実行してください。' };
    }
    var b2 = ss.getSheetByName(bakName); if (b2) ss.deleteSheet(b2);   // 新が正規名に付いた後で旧を削除
    Logger.log('approveMigrationBalance: ' + rows.length + '名の初期残高を承認（' + monthKey + '基準・承認者' + approver + '・hash' + hash + '）');
    return { ok: true, monthKey: monthKey, members: rows.length, approver: approver, hash: hash };
  } finally {
    lock.releaseLock();
  }
}

// cutover前に1回実行：line_reservationsの専用session_id列(col12)が空の既存行にUUIDを一括採番。
//   これを実行しないと、旧行/sync行がresIdフォールバックのまま締めキーに使われる（不安定）。冪等（空行のみ採番）。
function backfillSessionIds() {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh || sh.getLastRow() < 2) return { success: true, filled: 0, message: '対象なし' };
  var last = sh.getLastRow();
  var col = sh.getRange(2, 12, last - 1, 1).getValues();   // col12=session_id
  var filled = 0;
  for (var i = 0; i < col.length; i++) {
    if (String(col[i][0] || '') === '') { sh.getRange(i + 2, 12).setValue('S' + Utilities.getUuid()); filled++; }
  }
  Logger.log('backfillSessionIds: ' + filled + '行に採番');
  return { success: true, filled: filled };
}

// billing/確認用：CLOSED月の割当結果を読む（権威run一意・checksum再検証・fail-loud）。
function getClosedAllocation(monthKey) {
  var sh = _lbAllocSheet();
  var tz = (sh.getParent && sh.getParent().getSpreadsheetTimeZone()) || 'Asia/Tokyo';
  var v = _lbAllocRows(sh), manifests = [];
  for (var i = 0; i < v.length; i++) if (String(v[i][0]) === 'manifest' && _lbMonthKeyCell(v[i][2], tz) === String(monthKey) && String(v[i][3]) === 'CLOSED') manifests.push({ runId: String(v[i][1]), checksum: String(v[i][6]), memberCount: Number(v[i][8] || 0), logicVersion: String(v[i][10] || '') });
  if (manifests.length === 0) return { ok: false, code: 'NOT_CLOSED', message: monthKey + ' は未締め' };
  if (manifests.length > 1) return { ok: false, code: 'AMBIGUOUS_RUN', message: monthKey + ' にCLOSED run複数（要調査）' };
  var man = manifests[0], recs = [], aggParts = [], closings = {};
  if (!LB_ALLOC_ACCEPTED_VERSIONS[man.logicVersion]) return { ok: false, code: 'LOGIC_VERSION_MISMATCH', message: 'manifest ' + man.logicVersion };
  for (var d = 0; d < v.length; d++) if (String(v[d][0]) === 'detail' && String(v[d][1]) === man.runId) {
    var pl; try { pl = JSON.parse(String(v[d][5])); } catch (e) { return { ok: false, code: 'PAYLOAD_CORRUPT', message: String(v[d][4]) }; }
    var _lv = String(v[d][10] || '');
    if (_lv !== man.logicVersion) return { ok: false, code: 'LOGIC_VERSION_MISMATCH', message: String(v[d][4]) + ' ' + _lv + '!=' + man.logicVersion };   // 版混在run＝破損
    if (!_lbCanonicalVersionOk(_lv, pl.record)) return { ok: false, code: 'CANONICAL_VERSION_MISMATCH', message: String(v[d][4]) };   // 版と記録形式の食い違い
    var recheck = _lbSha256Hex(_lbAllocationCanonical(pl.record, pl.closing));
    if (recheck !== String(v[d][6])) return { ok: false, code: 'CHECKSUM_FAIL', message: String(v[d][4]) };
    recs.push(pl.record); closings[String(v[d][4])] = pl.closing || {}; aggParts.push(String(v[d][4]) + ':' + recheck);
  }
  if (recs.length !== man.memberCount) return { ok: false, code: 'COUNT_FAIL', message: '件数不一致' };
  if (_lbSha256Hex(aggParts.sort().join('|')) !== man.checksum) return { ok: false, code: 'AGG_CHECKSUM_FAIL' };
  return { ok: true, monthKey: monthKey, runId: man.runId, records: recs, closings: closings };
}

// ============================================================
// マイ予約一覧 — 会員本人の「未来かつconfirmed」の予約を返す
//   line_reservations 未生成（未予約）でも success:true・空配列を返す（エラーにしない）
// ============================================================
function getMyReservations(lineUserId) {
  var lang = _lbMemberLang(lineUserId);   // 会員の表示言語（dateLabel/statusLabel/トレーナー名を言語化）
  var _rec = getCustomerByLine(lineUserId);
  var _myCid = _rec ? String(_rec.data[MAP_COL.CUSTOMER_ID - 1] || '') : '';   // D列が空でも拾えるようにする
  var enMap = _lbTrainerEnMap();
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return { success: true, reservations: [], history: [] };
  var last = sh.getLastRow();
  if (last < 2) return { success: true, reservations: [], history: [] };
  var values = sh.getRange(2, 1, last - 1, Math.max(14, sh.getLastColumn())).getValues();
  var now = new Date().getTime();
  var upcoming = [], history = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    // ★line_user_id（D列）だけで絞ると、D列が空/古い行が本人に見えない。
    //   二重登録の統合や、本人未登録の時点で同期された予約がこれに該当する
    //   （トレーナー画面は customer_id で引くため「トレーナーには見えて本人に見えない」ズレになる）。
    //   customer_id は会員に一意なので、どちらか一致すれば本人の予約として扱う。
    if (String(r[3]) !== String(lineUserId) && !(_myCid && String(r[2]) === _myCid)) continue;
    var st = String(r[6]);                               // status 列
    var dt = _lbParseResvDate(r[0]);                     // 予約日時 列
    if (!dt) continue;
    var isTransfer = (String(r[9]) === 'transfer');
    var bookType = String(r[13] || '');                  // col14=種別（表示用）。振替はisTransferで判定するのでそちら優先。
    if (st === 'confirmed' && dt.getTime() >= now) {
      // 今後のご予約（変更・キャンセルの対象）
      upcoming.push({
        reservationId: String(r[8]), trainerId: String(r[4]),
        dateLabel: _lbFmtResvLabel(r[0], lang), trainerName: _lbTrainerNameLang(String(r[4]), String(r[5]), lang, enMap), status: st,
        startISO: dt.toISOString(),   // 変更/振替時に自分の旧予定を空き判定から除外するため
        freeCancel: _lbIsFreeCancelWindow(dt), transfer: isTransfer, bookType: bookType, _sort: dt.getTime()
      });
    } else if (st === 'confirmed' && dt.getTime() < now) {
      // 実施済み（過去のconfirmed）＝消化した記録
      history.push({ dateLabel: _lbFmtResvLabel(r[0], lang), trainerName: _lbTrainerNameLang(String(r[4]), String(r[5]), lang, enMap),
        statusLabel: isTransfer ? _lbSt(lang,'st_transfer_done') : _lbSt(lang,'st_done'), _sort: dt.getTime() });
    } else if (st === 'consumed') {
      // 当日キャンセル（消化）＝顧客が忘れないよう記録に残す。振替も「当日キャンセル」と明記（実施済みと誤認させない）。
      history.push({ dateLabel: _lbFmtResvLabel(r[0], lang), trainerName: _lbTrainerNameLang(String(r[4]), String(r[5]), lang, enMap),
        statusLabel: isTransfer ? _lbSt(lang,'st_transfer_sameday') : _lbSt(lang,'st_sameday_used'), _sort: dt.getTime() });
    }
    // cancelled(前日までの無料取消)・changed は消化していないので履歴に出さない
  }
  upcoming.sort(function (a, b) { return a._sort - b._sort; });   // 近い順
  history.sort(function (a, b) { return b._sort - a._sort; });    // 新しい順（最近の記録が上）
  upcoming.forEach(function (o) { delete o._sort; });
  history.forEach(function (o) { delete o._sort; });
  return { success: true, reservations: upcoming, history: history };
}

// ============================================================
// トレーナー管理ページ — 担当の「今後かつconfirmed」の予約一覧
//   顧客名を含む（担当トレーナー本人のみ閲覧可＝getTrainerByLineで認証）。
//   トレーナーはこの一覧から時刻変更・キャンセルを行い、Google直接編集を廃止する（状態乖離の防止）。
// ============================================================
function getTrainerReservations(lineUserId) {
  var tr = getTrainerByLine(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナー権限が必要です。' };
  var isOwner = _lbIsOwnerRole(tr);   // オーナーは全顧客・全予約を閲覧
  var customers = isOwner ? _lbAllVerifiedCustomers() : _lbTrainerCustomers(tr.trainerId);   // 担当顧客＋担当なし（予約の有無に関係なく customer_line_map の trainer_id から）
  var _custIds = {}; customers.forEach(function (c) { _custIds[c.customerId] = true; });   // 担当なし含む顧客の予約も一覧に出すため
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return { success: true, trainerName: tr.name, reservations: [], customers: customers };
  var last = sh.getLastRow();
  if (last < 2) return { success: true, trainerName: tr.name, reservations: [], customers: customers };
  var values = sh.getRange(2, 1, last - 1, 11).getValues();
  var now = new Date().getTime();
  var list = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (!isOwner && String(r[4]) !== String(tr.trainerId) && !_custIds[String(r[2])]) continue;   // 予約担当が自分／顧客が担当(担当なし含む)に居る（オーナーは全員）
    if (String(r[6]) !== 'confirmed') continue;                // status 列
    var dt = _lbParseResvDate(r[0]);
    if (!dt || dt.getTime() < now) continue;                   // 今後のみ
    list.push({
      reservationId: String(r[8]), dateLabel: _lbFmtResvLabel(r[0]),
      customerName:  String(r[1]), customerId: String(r[2]),
      // ★この予約の担当（2026-10-03・Codexの最終判定）。
      //   一覧には「自分の担当顧客が、別のトレーナーで取った予約」も出る。
      //   ところが変更・取消は**その予約の担当**しかできない。
      //   画面がボタンを出し分けられるよう、誰の予約かを返す。
      trainerId:     String(r[4] || ''),
      startISO: dt.toISOString(),   // 代行変更時に旧予定を空き判定から除外（問題2）
      freeCancel: _lbIsFreeCancelWindow(dt),
      transfer: (String(r[9]) === 'transfer'), _sort: dt.getTime()
    });
  }
  list.sort(function (a, b) { return a._sort - b._sort; });
  list.forEach(function (o) { delete o._sort; });
  return { success: true, trainerName: tr.name, reservations: list, customers: customers };
}

// 会員の読みの列（設計71・2026-11-28）。トレーナー画面の顧客の検索で、ひらがな・カタカナでも当てるため（照合にだけ使う・画面に出さない）
//   ★列の位置を決め打ちしない：A〜Q は MAP_COL で決まっている。1行目の見出しが「kana」（前後の空白・大文字小文字を無視）の
//     R 以降の列だけを読む。見つからなければ -1＝全員の kana は空文字（今と同じ＝名前だけで探す）
function _lbCustKanaCol(header) {
  var h = header || [];
  for (var i = MAP_COL.LANG; i < h.length; i++) {
    if (String(h[i] == null ? '' : h[i]).trim().toLowerCase() === 'kana') return i;
  }
  return -1;
}

// 担当トレーナーの顧客（予約の有無に関係なく）＝customer_line_mapのverified×trainer_id一致。代行/管理の顧客選択に使う。
//   ★kana（設計71）：見出し kana の列の値を _edgeTrainerKana（PushToEdge.js・押し出しと同じ規則）に通したもの。無ければ空文字
function _lbTrainerCustomers(trainerId) {
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET), out = [], seen = {};
  if (!msh || msh.getLastRow() < 2) return out;
  var all = msh.getRange(1, 1, msh.getLastRow(), Math.max(MAP_COL.NOTE, msh.getLastColumn())).getValues();
  var kc = _lbCustKanaCol(all[0]), mv = all.slice(1);
  for (var i = 0; i < mv.length; i++) {
    if (String(mv[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var _tid = String(mv[i][MAP_COL.TRAINER_ID - 1] || '');
    if (_tid !== String(trainerId) && _tid !== '') continue;   // 担当が自分 or 担当なし（空）＝担当なしは全トレーナーの一覧に表示
    var cid = String(mv[i][MAP_COL.CUSTOMER_ID - 1] || ''); if (!cid || seen[cid]) continue;
    seen[cid] = true;
    out.push({ customerId: cid, name: String(mv[i][MAP_COL.NAME - 1] || ''), kana: kc >= 0 ? _edgeTrainerKana(mv[i][kc]) : '' });
  }
  return out;
}

// この顧客を見てよいトレーナーか（2026-10-03）。
//   規則は代行予約の判定（makeReservationLineProxy）とそろえる：
//     オーナー             … 全員を見てよい
//     顧客の担当が未設定   … どのトレーナーが見てもよい（指名ではないため）
//     顧客の担当が自分     … 見てよい
//     顧客の担当が他の人   … **見てはいけない**
//   他のトレーナーの担当顧客を見せない理由は、契約行から報酬割合が読めるため
//   （2026-09-29 オーナー決定）。
//   ★この関数は「map に載っている担当トレーナーID」を受け取る。シートを二度読まない。
function _lbTrainerMaySeeCustomer(tr, ownerTrainerId) {
  if (!tr) return false;
  // ★「判定できない」（顧客が見つからない・シートが読めない）は**誰にも通さない。**
  //   オーナーより先に見る（2026-10-03・Codexの4回目の判定）。
  //   後ろに置くと、オーナーが実在しない顧客IDで体組成を書けてしまい、
  //   誰のものでもない記録が残る。権限の話ではなくデータの整合の話。
  if (ownerTrainerId === null || ownerTrainerId === undefined) return false;
  if (_lbIsOwnerRole(tr)) return true;
  var owner = String(ownerTrainerId);
  if (!owner) return true;                                  // 実在して担当なし＝誰が見てもよい
  return owner === String((tr && tr.trainerId) || '');
}

// カルテの共有の範囲（2026-11-03 オーナー決定・設計28 4-2）：体の記録はトレーナー全員が読み書きできる。
//   ★担当の照合はしないが、「判定できない」（名簿に無い顧客・シートが読めない）は誰にも通さない（上と同じ）。
//   使う入口は3つだけ（line_maInBodyCard・line_maSaveInBody・ma_series）。検査（gas-entry-guard）が固定する
function _lbTrainerMaySeeShared(tr, customerId) {
  if (!tr) return false;
  var owner = _lbCustOwnerOf(customerId);
  return !(owner === null || owner === undefined);
}

// この月に「枠にもチケットにも割り当たらなかった予約」が何件あるか（2026-10-04）。
//   ★対象の月だけを数える。他の月の超過を混ぜると、顧客の画面が理由なく赤くなる。
//   ★入力が壊れている予約（人数が不正・種別が不明など）は数えない。
//     それは「お支払いが必要な超過」ではなく、直すべき入力の誤り。
//     混ぜると、顧客に身に覚えのない請求を案内してしまう。
//   ★「残りが無い／使えない」理由を、割当器が実際に出す名前で並べる（2026-10-04）。
//     最初に書いたときは想像で名前を付け（NO_MONTHLY_LEFT など）、
//     実際には存在しない名前だったため**超過が常に0になった。**
//     本番で確かめたら、会員E様の2件は PACK_EXHAUSTED だった。
//     ★推測で名前を書かない。割当器の実際の出力を見てから並べる。
var LB_OVERAGE_REASONS = {
  NO_ENTITLEMENT: 1,          // 使える権利がそもそも無い
  PACK_EXHAUSTED: 1,          // チケットを使い切った
  PACK_EXPIRED: 1,            // チケットの期限が切れていた
  PACK_NOT_YET_AVAILABLE: 1,  // チケットがまだ有効でない（開始日より前の予約）
  PACK_KIND_UNAVAILABLE: 1,   // 種別が合わない（ペア券しか無いのに1名で取った等）
};
function _lbOverageOf(sp, monthKey) {
  if (!sp || !sp._ok || !sp._perSession || !monthKey) return 0;
  var n = 0;
  for (var i = 0; i < sp._perSession.length; i++) {
    var ps = sp._perSession[i];
    if (!ps || ps.alloc !== 'unallocated') continue;
    if (String(ps.monthKey) !== String(monthKey)) continue;
    if (ps.reason && !LB_OVERAGE_REASONS[String(ps.reason)]) continue;   // 入力の誤りは数えない
    n++;
  }
  return n;
}

// トレーナー用：指定顧客の残数(home)を返す。担当トレーナー（と担当なしの顧客）のみ閲覧可。
function getCustomerHomeForTrainer(lineUserId, customerId) {
  var tr = getTrainerByLine(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナー権限が必要です。' };
  customerId = String(customerId || '');
  if (!customerId) return { success: false, code: 'BAD_REQUEST' };
  var name = '', ownerTid = '', msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < mv.length; i++) {
      if (String(mv[i][MAP_COL.CUSTOMER_ID - 1]) === customerId) {
        name = String(mv[i][MAP_COL.NAME - 1] || '');
        ownerTid = String(mv[i][MAP_COL.TRAINER_ID - 1] || '');   // 担当トレーナー（空＝未設定）
        break;
      }
    }
  }
  if (!name) return { success: false, code: 'NOT_FOUND', message: '顧客が見つかりません。' };
  // ★担当外の顧客の残数を見せない（2026-10-03・Codexの最終判定で見つかった越権）。
  //   それまでは「トレーナーであること」しか見ておらず、顧客IDを知っていれば
  //   他のトレーナーの担当顧客の残数を取得できた。
  //   Worker側（canSeeCustomer）は 2026-09-29 に塞いだが、**GAS側が塞がれていなかった。**
  //   画面はWorkerが答えられないときGASへ落ちるので、両方塞がないと意味がない。
  if (!_lbTrainerMaySeeCustomer(tr, ownerTid)) {
    return { success: false, code: 'FORBIDDEN', message: 'この会員は他のトレーナーの担当です。' };
  }
  return { success: true, name: name, home: _lbBuildHome(customerId, name) };
}

// 未紐付け予約（同期でline_unlinkedに落ちた分）の一覧＋会員候補を返す（トレーナー/管理者用）
function getUnlinkedReservations(lineUserId) {
  var tr = getTrainerByLine(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナー権限が必要です。' };
  var ss = _lbSs();
  var ush = ss.getSheetByName('line_unlinked');
  var list = [];
  if (ush && ush.getLastRow() >= 2) {
    var vals = ush.getRange(2, 1, ush.getLastRow() - 1, 5).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (!vals[i][4]) continue;
      list.push({ dateLabel: String(vals[i][0]), customerName: String(vals[i][1]), trainerName: String(vals[i][2]), kind: String(vals[i][3]), resId: String(vals[i][4]) });
    }
  }
  var members = [];
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var j = 0; j < mv.length; j++) {
      if (String(mv[j][MAP_COL.AUTH_STATE - 1]) === 'verified')
        members.push({ customerId: String(mv[j][MAP_COL.CUSTOMER_ID - 1]), name: String(mv[j][MAP_COL.NAME - 1]) });
    }
  }
  return { success: true, unlinked: list, members: members };
}

// 未紐付け予約を指定会員に紐付け→line_reservationsへ取り込み、line_unlinkedから除去（トレーナー/管理者用）
//   attendeeCount＝ペア種別のときのみ必須（1/2）。カレンダーからは人数が判らないため紐付け時に確定させる。
function linkUnlinkedReservation(lineUserId, resId, customerId, attendeeCount) {
  var tr = getTrainerByLine(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナー権限が必要です。' };
  resId = String(resId || ''); customerId = String(customerId || '');
  if (!resId || !customerId) return { success: false, code: 'BAD_REQUEST', message: '予約と会員を指定してください。' };
  var ss = _lbSs();
  var ush = ss.getSheetByName('line_unlinked');
  if (!ush || ush.getLastRow() < 2) return { success: false, code: 'NOT_FOUND', message: '未紐付けリストがありません。' };
  var vals = ush.getRange(2, 1, ush.getLastRow() - 1, 5).getValues();
  var row = -1, rec = null;
  for (var i = 0; i < vals.length; i++) { if (String(vals[i][4]) === resId) { row = i + 2; rec = vals[i]; break; } }
  if (!rec) return { success: false, code: 'NOT_FOUND', message: '対象の未紐付け予約が見つかりません。' };
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  var member = null;
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var j = 0; j < mv.length; j++) { if (String(mv[j][MAP_COL.CUSTOMER_ID - 1]) === customerId) { member = { lineUserId: String(mv[j][MAP_COL.LINE_USER_ID - 1]), name: String(mv[j][MAP_COL.NAME - 1]) }; break; } }
  }
  if (!member) return { success: false, code: 'NOT_FOUND', message: '会員が見つかりません。' };
  var start = _lbParseResvDate(rec[0]);
  var m = resId.match(/_([^_]+)$/); var tId = m ? m[1] : tr.trainerId;   // resId=G日時_trainerId から担当を復元
  // ★種別(rec[3])・calendar_event_id(rec[4])・来店人数を必ず引き継ぐ。落とすと締めで種別normal/1名に化け、
  //   eventID欠落でbillingの二重計上除外も組めない（Codex指摘）。
  var kind = String(rec[3] || '');
  var att = 1;
  if (kind.indexOf('ペア') >= 0) {
    att = (attendeeCount == null || attendeeCount === '') ? null : Number(attendeeCount);
    if (!(att === 1 || att === 2)) return { success: false, code: 'ATTENDEE_COUNT_REQUIRED', message: 'ペアの予約は来店人数（2名／1名）を指定してください。' };
  }
  var evId = String(rec[4] || '');
  // ★同時クリックで二重appendされ残数が二重消化されるのを防ぐ（Codex関門③）。
  //   重複確認→説明欄同期→append→未紐付け行の削除までを不可分にする。
  //   取れなければ失敗を返す（黙って通すと二重取込になる）。
  var _linkLock = LockService.getScriptLock();
  if (!_linkLock.tryLock(15000)) return { success: false, code: 'BUSY', message: '他の操作と重なりました。少し待ってからもう一度お試しください。' };
  try {
  //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す
  var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
  var resvSh = _lbEnsureResvSchema();   // 16列スキーマを保証してから書く（設計92：16列目 session_min）
  // 多重取込防止：同じcalendar_event_idが既にconfirmed/consumedで台帳にあれば再紐付けしない（linkの複数回実行で重複行→残数の多重消化を防ぐ）。
  if (evId) {
    var _rl = resvSh.getLastRow();
    if (_rl >= 2) {
      var _rv = resvSh.getRange(2, 1, _rl - 1, 14).getValues();
      for (var _k = 0; _k < _rv.length; _k++) {
        var _st = String(_rv[_k][6]);
        if (String(_rv[_k][12]) === evId && (_st === 'confirmed' || _st === 'consumed')) {
          ush.deleteRow(row);   // 未紐付けリストからは消す（重複表示を止める）＝押しても増えない
          return { success: true, alreadyLinked: true, message: 'この予約は既に紐付け済みです。' };
        }
      }
    }
  }
  // ★ペアはカレンダー予定の説明欄にも人数を書く。**台帳に書く前**に行い、失敗したら紐付けを完了させない。
  //   LB_CUTOVER_MONTH 適用前の billing は台帳ではなくカレンダーを読むため、ここが欠けると顧客名が
  //   連名（A様・B様）でない限り1名計上になり、2名来店ぶんの売上と報酬が落ちる。
  //   台帳を先に書くと、失敗時に「台帳は2名・カレンダーは1名・未紐付け一覧からは消滅」が確定して
  //   通常操作から直せなくなる。だから順序はこちらが先で、失敗は握りつぶさず返す（Codexレビュー 2026-10-05）。
  if (kind.indexOf('ペア') >= 0) {
    // evId が空＝カレンダー予定を特定できない。ログだけ出して続けると、まさにこの修正で防ごうとした
    //   「台帳は2名・カレンダーは1名・未紐付け一覧からは消滅」が確定する。だから中断する（Codexレビュー 2026-10-05）。
    //   line_unlinked の行はカレンダー由来で作られるため evId が空になるのは異常であり、止めて気づく方が安全。
    if (!evId) {
      Logger.log('⚠️ ペアの人数同期: calendar_event_id が空のため紐付けを中断しました（未紐付けのまま残します）: ' + resId);
      return { success: false, code: 'PAIR_EVENT_ID_MISSING', message: 'カレンダー予定との紐付け情報がありません。既存予約の再同期を実行してからもう一度お試しください。' };
    } else {
      try {
        var _ce = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1).getEventById(String(evId));
        if (!_ce) return { success: false, code: 'PAIR_EVENT_NOT_FOUND', message: 'カレンダーの予定が見つかりません。予定が削除・再作成されていないか確認してください。' };
        // 既存の説明欄は保持し、attendee_count の行だけを入れ替える。
        //   既存行が複数あっても全部落としてから1行だけ足す（1行だけ置換すると重複が残り、billing側で
        //   「複数記載＝どれが正か不明」として人数を採用しなくなる）。
        var _cd  = String(_ce.getDescription() || '');
        var _cd2 = _cd.replace(/^attendee_count[：:].*$/gm, '').replace(/\n{2,}/g, '\n').replace(/^\n|\n$/g, '');
        _cd2 = (_cd2 ? _cd2 + '\n' : '') + 'attendee_count：' + att;
        if (_cd2 !== _cd) _ce.setDescription(_cd2);
      } catch (eDesc) {
        Logger.log('⚠️ ペアの人数同期に失敗（紐付けを中断・未紐付けのまま残します）: ' + eDesc.message);
        return { success: false, code: 'PAIR_DESC_SYNC_FAILED', message: 'カレンダーへの人数反映に失敗しました。もう一度お試しください。' };
      }
    }
  }
  //   設計92：16列目＝その行の B1 予定の長さ（30/60 ならその値・読めない／他は空欄＝今と同じ60・E-LIGHT1）。ペアは上で読んだ予定を使い回す
  var _lenCell = '';
  if (typeof _lbLenCellFromEvent === 'function') {
    var _lev = (typeof _ce !== 'undefined' && _ce) ? _ce : null;
    if (!_lev && evId) { try { _lev = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1).getEventById(String(evId)); } catch (eLe) { _lev = null; } }
    _lenCell = _lev ? _lbLenCellFromEvent(_lev) : (_lbLightStatAdd('sync:len_other'), '');
  }
  var _lrow = [
    Utilities.formatDate(start, SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm'), member.name, customerId, member.lineUserId,
    tId, String(rec[2]), 'confirmed', '', resId, 'manual_link', Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm'), 'S' + Utilities.getUuid(),
    evId, kind, att, _lenCell
  ];
  if (_rg.mode === 'd1') {
    //   ★設計105 §3-4：d1 は Worker で link を確定してから書く（台帳の ID・session・記録日時は Worker の値・B1 の説明欄に lbrid・印）
    var _lk = _lbS3Link({ evId: evId, customerId: customerId, trainerId: tId, start: start, lenCell: _lenCell, kind: kind, att: att, row: _lrow, sheet: resvSh });
    if (!_lk.ok) return _lk.res;
    ush.deleteRow(row);
    if (!_lk.committed) return _lbS3Ng('OUTCOME_PENDING');
  } else {
  resvSh.appendRow(_lrow);
  ush.deleteRow(row);
  }
  } finally { _linkLock.releaseLock(); }
  // 通知はLockの外（送信の遅さでLockを握り続けない）
  if (member.lineUserId) { var _ml = _lbMemberLang(member.lineUserId); _lbPush(member.lineUserId, _lbSt(_ml, 'push_booked', { dt: _lbFmtResvLabel(rec[0], _ml) }), 'booking_customer', { resId: String(resId), customerId: String(customerId), startMs: start.getTime() }); }
  return { success: true };
}

// チケット補充：契約フォームに新行（チケット枚数・有効期限=今日＋⌈枚数/2⌉ヶ月）を追加。残数方式=チケット。トレーナー用。
//   単価＝トレーナーが毎回入力（必須）。月額会員のチケット購入にも対応（契約に単価が無くても安全）。空欄放置=会計PRICE_MISSINGを防ぐ。
//   有効期限＝expireISO指定があればそれ、無ければ今日＋⌈枚数/2⌉ヶ月。購入パックごとに独立（既存packの期限は不変）。
//   pair=trueでペアチケット：種別=ペア・qty=人数回(枚数×2)・ペア単価(unitPrice)＋通常単価(normalUnitPrice)。1名来店の差額算定に使う。
// この会員が「レンタル契約」を持つか（期間問わず・種別に'レンタル'）。0円補充フラグのサーバ検証用（Codex越権対策）。
// 読み取りのみ診断：会員が「0円補充可(レンタル契約あり)」と判定されるか、契約マスタの行を並べて可視化。
//   引数は customerId でも 会員名 でもOK（どちらでヒットするか自動判定）。
function testLbRentalCheck(idOrName) {
  try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {}
  var name = '', phone = '', kind = '';
  var q = String(idOrName || '').trim(), qn = _lbNormName(q);
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < mv.length; i++) {
      if (String(mv[i][MAP_COL.CUSTOMER_ID - 1]) === q || _lbNormName(mv[i][MAP_COL.NAME - 1]) === qn) {
        name = String(mv[i][MAP_COL.NAME - 1] || ''); phone = String(mv[i][MAP_COL.PHONE - 1] || ''); kind = String(mv[i][MAP_COL.CONTRACT_TYPE - 1] || ''); break;
      }
    }
  }
  if (!name) { name = q; Logger.log('※customer_line_mapに未登録。引数を会員名として契約マスタを直接照合します（電話なし）。'); }
  Logger.log('=== レンタル判定チェック ===');
  Logger.log('会員: ' + name + ' / 電話(map): ' + phone + ' / 種別(map): ' + kind);
  var sh = _lbContractSheet();
  if (!sh || sh.getLastRow() < 2) { Logger.log('契約シートが読めません'); return; }
  var lastCol = sh.getLastColumn(), cols = _lbContractCols(sh.getRange(1, 1, 1, lastCol).getValues()[0]);
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, lastCol).getValues();
  var tn = _lbNormName(name), hit = 0;
  Logger.log('--- 契約マスタ内の同名行 ---');
  for (var r = 0; r < vals.length; r++) {
    if (_lbNormName(vals[r][cols.name]) !== tn) continue;
    hit++;
    var ty = String(cols.type >= 0 ? vals[r][cols.type] : ''), ph = String(cols.phone >= 0 ? vals[r][cols.phone] : ''), me = String(cols.method >= 0 ? vals[r][cols.method] : '');
    Logger.log('・種別=「' + ty + '」/ 電話=「' + ph + '」/ 残数方式=「' + me + '」/ レンタル含む=' + (ty.indexOf('レンタル') >= 0));
  }
  if (!hit) Logger.log('（同名の契約行なし＝氏名不一致。契約マスタの「お客様名」と会員名の表記を確認）');
  Logger.log('--- 判定結果 ---');
  Logger.log('_lbAnyContractIsRental = ' + _lbAnyContractIsRental(name, phone) + '（true=0円補充OK / false=PRICE_REQUIRED）');
  Logger.log('=== 完了 ===');
}
function _lbAnyContractIsRental(name, phone) {
  var sh = _lbContractSheet(); if (!sh || sh.getLastRow() < 2) return false;
  var lastCol = sh.getLastColumn(), cols = _lbContractCols(sh.getRange(1, 1, 1, lastCol).getValues()[0]);
  if (cols.name < 0 || cols.type < 0) return false;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, lastCol).getValues();
  var tn = _lbNormName(name), pn = phone ? _lbNormPhone(phone) : '';
  for (var i = 0; i < vals.length; i++) {
    if (_lbNormName(vals[i][cols.name]) !== tn) continue;
    // 電話で"別人"を除外：契約行の電話が非空かつ会員電話と不一致ならskip（同名別人のレンタル行を誤採用しない・Codex fail-open対策）。
    //   空欄はオフライン/複数契約(月額に電話・レンタル行は電話なし)として氏名一致で許容。
    if (pn && cols.phone >= 0) { var rp = _lbNormPhone(vals[i][cols.phone]); if (rp && rp !== pn) continue; }
    if (String(vals[i][cols.type] || '').indexOf('レンタル') >= 0) return true;
  }
  return false;
}
function addTicketRefill(lineUserId, customerId, tickets, unitPrice, expireISO, pair, normalUnitPrice, rental) {
  Logger.log('[REFILL v3] 受信: customerId=*' + String(customerId).slice(-4) + ' unitPrice=' + unitPrice + ' pair=' + pair + ' rental=' + rental + ' tickets=' + tickets);   // 配信バージョン確認用（実行数ログにこの行が出れば最新コードが稼働）
  var tr = getTrainerByLine(lineUserId);
  if (!tr) return { success: false, code: 'FORBIDDEN', message: 'トレーナー権限が必要です。' };
  tickets = Number(tickets);
  if (!_lbIsFiniteNum(tickets) || tickets <= 0 || Math.floor(tickets) !== tickets || tickets > 50) return { success: false, code: 'BAD_REQUEST', message: 'チケット枚数を選んでください（1〜50の整数）。' };   // 非有限/小数/巨大値を弾く（Codex）
  // ★doGet経由のパラメータは全て"文字列"。pair="false"を !! で true 化するとLINEからの非ペア補充が
  //   誤ってペア扱いになり、単価0でPRICE_REQUIRED(ペア単価要求)になる（エディタは真偽値なので再現しない実バグ）。
  var isPair = (pair === true || String(pair) === 'true' || String(pair) === '1');
  unitPrice = Number(unitPrice);
  if (!_lbIsFiniteNum(unitPrice) || unitPrice < 0) return { success: false, code: 'PRICE_REQUIRED', message: (isPair ? 'ペア単価' : 'チケット単価') + 'を入力してください。' };   // 非有限/負は不可（0円可否は種別確定後に判定・Codex）
  if (isPair) {
    if (!(unitPrice > 0)) return { success: false, code: 'PRICE_REQUIRED', message: 'ペア単価を入力してください。' };
    normalUnitPrice = Number(normalUnitPrice);
    if (!_lbIsFiniteNum(normalUnitPrice) || !(normalUnitPrice > 0)) return { success: false, code: 'PRICE_REQUIRED', message: '通常単価（1名来店の差額算定用）を入力してください。' };
    if (!(normalUnitPrice >= unitPrice)) return { success: false, code: 'PRICE_INVALID', message: '通常単価はペア単価（1名あたり）以上で入力してください。' };   // 差額が負＝1名来店が割安になる矛盾
  }
  var name = '', phone = '', custTrainerId = '', custType = '';
  var msh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (msh && msh.getLastRow() >= 2) {
    var mv = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < mv.length; i++) {
      if (String(mv[i][MAP_COL.CUSTOMER_ID - 1]) === String(customerId)) {
        name = String(mv[i][MAP_COL.NAME - 1]); phone = String(mv[i][MAP_COL.PHONE - 1] || '');
        custTrainerId = String(mv[i][MAP_COL.TRAINER_ID - 1] || ''); custType = String(mv[i][MAP_COL.CONTRACT_TYPE - 1] || '');   // customerId精密（同名回避）＋担当照合
        break;
      }
    }
  }
  if (!name) return { success: false, code: 'NOT_FOUND', message: '会員が見つかりません。' };
  // 権限：この会員の担当トレーナーのみ補充可（担当未設定なら任意トレーナー可）。他担当への水平越権を遮断（Codex#4）。オーナーは全顧客可。
  if (!_lbTrainerMaySeeCustomer(tr, custTrainerId)) return { success: false, code: 'FORBIDDEN', message: 'この会員の担当トレーナーのみチケット補充ができます。' };   // 判定は1か所に寄せる（名簿から読んだ直後＝実在は確認済み）
  var contract = _lbFindContract(name, phone);   // 期限計算等の参照用（電話で同名を絞る・Codex#2）
  // 種別＝customer_line_map の契約種別（customerId精密＝同名で別会員の種別を誤採用しない・Codex#4）。
  //   空欄時は電話で絞った契約から（氏名単独フォールバックはしない・Codex#2）。
  var kind = custType || ((contract && contract.cols.type >= 0) ? String(contract.row[contract.cols.type] || '') : '');
  // ★通常チケットの追加で既存の「ペア」種別を引き継がない（引き継ぐと通常枚数・通常単価欠損のまま
  //   ペアpackとして扱われ、1名来店の締めが PAIR_NORMAL_PRICE_MISSING で止まる・Codex指摘）。
  if (!isPair && kind.indexOf('ペア') >= 0) kind = 'チケット';
  // 0円はレンタル会員のみ許可（レンタル＝売上はcount×2000で別計上・チケット売上0）。通常/チケット/月額は誤0円によるサイレント売上0を防ぐため>0必須。
  //   種別判定＝会員データ(map/契約)由来。判定が外れる場合に備え、トレーナーが「レンタル(0円)」を明示チェックした時(rental=true)も0円を許可（明示宣言＝サイレントでない）。
  //   0円可否は【契約マスタのレンタル種別】でのみ判定（非pairで単価0の時だけ検証）。mapのstale種別やrentalフラグ単独に依存しない（Codex越権対策）。
  if (!isPair && !(unitPrice > 0)) {
    if (!_lbAnyContractIsRental(name, phone)) {
      Logger.log('❌ 0円拒否(PRICE_REQUIRED): 会員=*' + String(customerId).slice(-4) + ' / mapKind=' + kind + ' → 契約マスタに「種別」がレンタルの行が見つからない。testLbRentalCheck(顧客ID) で契約行を確認。');   // ★氏名・電話・フルIDを出さない
      return { success: false, code: 'PRICE_REQUIRED', message: 'チケット単価を入力してください（0円はレンタル契約の会員のみ）。' };
    }
    unitPrice = 0;   // レンタルは0円で確定（負や空は上で弾き済み）
    if (kind.indexOf('レンタル') < 0) kind = 'レンタル';   // 0円確定＝会計上レンタルに固定（mapがstaleで種別が通常でも正す・Codex）
  }
  var sh = _lbContractSheet();
  if (!sh) return { success: false, code: 'NO_SHEET', message: '契約フォームが見つかりません。' };
  var lastCol = sh.getLastColumn();
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var cols = _lbContractCols(headers);
  // 単価の置き場が無いまま行を作ると、予約は通るのに締めが TICKET_PRICE_MISSING で月全体停止する＝先に止める。
  if (cols.ticketPrice < 0) return { success: false, code: 'SCHEMA_MISSING', message: '契約フォームに単価列（チケット単価 or 単価）がありません。列を追加してから再実行してください。' };
  // ペアは通常単価の置き場（専用列）が無いと会計が組めない＝行を作らずここで止める（黙って単価列へ二重書きしない）。
  if (isPair && cols.normalPrice === -2) return { success: false, code: 'SCHEMA_AMBIGUOUS', message: '契約フォームに「1名来店…単価」列が複数あります。1つに統一してから再実行してください。' };
  if (isPair && cols.normalPrice < 0) return { success: false, code: 'SCHEMA_MISSING', message: '契約フォームに「1名来店時単価（ペアトレ）」列がありません。列を追加してから再実行してください。' };
  if (isPair && cols.normalPrice === cols.ticketPrice) return { success: false, code: 'SCHEMA_MISSING', message: '「1名来店時単価（ペアトレ）」列がチケット単価列と重複しています。列見出しを分けてください。' };
  var today = new Date();
  var expire = null;
  if (expireISO) { expire = _lbParseResvDate(expireISO) || new Date(expireISO); if (isNaN(expire.getTime())) expire = null; }   // トレーナー指定の期限を優先
  if (!expire) { var months = tickets; expire = new Date(today.getFullYear(), today.getMonth() + months, today.getDate()); }   // 既定＝月1回消化ペース＝枚数ヶ月後（8回→8ヶ月）
  var expireStr = Utilities.formatDate(expire, SETTINGS.TIMEZONE, 'yyyy/MM/dd');
  // ★各購入は独立pack（新規行）として発行。既存packの枚数加算・期限延長はしない（Codex：期限延長副作用の除去・移行B）。
  //   期限・単価の異なる複数packが正しく併存し、割当器がFEFO（期限順）で消化する。追加購入＝新pack。
  var rowArr = [];
  for (var k = 0; k < lastCol; k++) rowArr.push('');
  var qty = isPair ? tickets * 2 : tickets;   // ペアは人数回（2名×回数）
  if (cols.name >= 0)   rowArr[cols.name]   = name;
  // ★種別＝チケット。既存契約の種別(kind)を流用してはいけない（2026-10-05 オーナー決定・Codex指摘）。
  //   月額会員が追加チケットを買うと「種別=通常・開始=購入日」の行ができ、billing の findMaster が
  //   期間の重なる行から開始日の新しいものを選ぶため、生きている月額契約（単価あり）を押しのけて
  //   売上¥0・報酬¥0になる（2026-09に会員E様ほかで実際に発生。単価0が23件）。
  //   月額行とチケット行は種別で分けて並列に持たせる＝互いの候補に入らず押しのけ合わない。
  //   レンタルの0円packだけは会計上レンタルとして扱うため維持する（売上はcount×2000で別計上）。
  if (cols.type >= 0)   rowArr[cols.type]   = isPair ? 'ペア' : (kind.indexOf('レンタル') >= 0 ? 'レンタル' : 'チケット');   // ペアは種別=ペア（予約時のペア判定・計上）
  if (cols.ticket >= 0) rowArr[cols.ticket] = qty;
  if (cols.start >= 0)  rowArr[cols.start]  = Utilities.formatDate(today, SETTINGS.TIMEZONE, 'yyyy/MM/dd');
  if (cols.end >= 0)    rowArr[cols.end]    = expireStr;
  if (cols.method >= 0) rowArr[cols.method] = 'チケット';   // ペアもpack管理（method=チケット）
  if (cols.phone >= 0 && phone) rowArr[cols.phone] = phone;   // 会員の電話を記入（併存の照合安定化）
  if (cols.packId >= 0) rowArr[cols.packId] = 'PK' + Utilities.formatDate(today, SETTINGS.TIMEZONE, 'yyyyMMddHHmmss') + '_' + Utilities.getUuid().slice(0, 4);   // 新pack固有ID（会計join用）
  // 単価＝トレーナー入力（必須・上で検証済み）。月額会員の月額単価を誤って拾わないよう自動フォールバックはしない。
  // ★担当トレーナーを既存契約から引き継ぐ（2026-10-05）。顧客マスタを人が見たときに担当が空の行は
  //   追えないし、将来の集計が担当列を使うようになった時点で壊れる。計上自体は担当を見ていない。
  if (cols.trainer >= 0) {
    var _tn = (contract && contract.cols && contract.cols.trainer >= 0) ? contract.row[contract.cols.trainer] : '';
    if (_tn !== '' && _tn != null) rowArr[cols.trainer] = _tn;
  }
  // ★報酬割合を既存契約から引き継ぐ（2026-10-05）。書かないとチケット行の報酬割合が空になり、
  //   billing は行ごとの割合で報酬を出すため、チケット消化ぶんのトレーナー報酬が丸ごと¥0になる。
  //   同じ60分のセッションなので月額と同率にする。レンタルの0円packは報酬なしが正しいので引き継がない。
  if (cols.reward >= 0 && kind.indexOf('レンタル') < 0) {
    var _rw = (contract && contract.cols && contract.cols.reward >= 0) ? contract.row[contract.cols.reward] : '';
    if (_rw !== '' && _rw != null) rowArr[cols.reward] = _rw;
    else Logger.log('⚠️ チケット補充：既存契約から報酬割合を読めず空のまま行を作ります（*' + String(customerId).slice(-4) + '）→ 顧客マスタでこの行の報酬割合を入れてください（空だとチケット分の報酬が¥0になります）');
  }
  if (cols.ticketPrice >= 0) rowArr[cols.ticketPrice] = unitPrice;   // 通常＝チケット単価／ペア＝ペア単価
  if (isPair) rowArr[cols.normalPrice] = normalUnitPrice;   // 1名来店の通常単価＝専用列（上でスキーマ検証済み）
  //   設計92 §4：補充する日にライトの月額の行（1日始まり）が掛かっている会員なら、コース列に「ライト」を書く（ペア・レンタルの補充は除く）。
  //     書かないとライトの会員がチケットを買うたびに月額とチケットのコースが食い違い、30分の予約が判定できなくなる。契約が読めなければ書かない
  if (!isPair && kind.indexOf('レンタル') < 0 && cols.course >= 0 && typeof _lbLightRefillCourse === 'function') {
    var _lcRef = '';
    try { _lcRef = _lbLightRefillCourse(_lbContractRowsAll(name, phone, false, customerId), today.getTime()); } catch (eLc) { _lcRef = ''; }
    if (_lcRef) rowArr[cols.course] = _lcRef;
  }
  sh.appendRow(rowArr);
  try { CacheService.getScriptCache().remove('lb_contract_all'); } catch (e) {}   // 残数キャッシュ破棄→即反映
  return { success: true, tickets: qty, pair: isPair, total: qty, expire: Utilities.formatDate(expire, SETTINGS.TIMEZONE, 'yyyy年M月d日') };
}

// 契約の終了日を「その日の日本時間 23:59:59.999」に直す（2026-11-10）。
//   以前は終了日の 0時と比べていた＝終了日の当日 0時から契約が無いことになっていた（月末の最終日に予約・登録・残数の判定から外れる）。
//   残数の計算（Allocate.js の expEnd）と同じ式。セルに時刻が入っていても（23:59 等）当日の終わりに正規化する
function _lbEndOfJstDayMs(d) {
  var j = d.getTime() + 9 * 3600000;
  return Math.floor(j / 86400000) * 86400000 - 9 * 3600000 + 86399999;
}

function _lbParseResvDate(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;   // セルが日付型で返る場合
  var m = String(v).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  var d = new Date(v);                                           // 最後の手段
  return isNaN(d.getTime()) ? null : d;
}

function _lbFmtResvLabel(s, lang) {
  var d = _lbParseResvDate(s);
  if (!d) return String(s);
  var _l = _lbNormLang(lang);
  if (_l === 'en') {
    var mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()];
    var dowE = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getDay()];
    return mon + ' ' + d.getDate() + ' (' + dowE + ') ' + Utilities.formatDate(d, SETTINGS.TIMEZONE, 'HH:mm');
  }
  if (_l === 'zh-Hant') {
    var dowT = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'][d.getDay()];
    return Utilities.formatDate(d, SETTINGS.TIMEZONE, 'M月d日') + '(' + dowT + ') ' + Utilities.formatDate(d, SETTINGS.TIMEZONE, 'HH:mm');
  }
  if (_l === 'zh') {
    var dowZ = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return Utilities.formatDate(d, SETTINGS.TIMEZONE, 'M月d日') + '(' + dowZ + ') ' + Utilities.formatDate(d, SETTINGS.TIMEZONE, 'HH:mm');
  }
  var dow = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  return Utilities.formatDate(d, SETTINGS.TIMEZONE, 'M月d日') + '(' + dow + ') ' +
         Utilities.formatDate(d, SETTINGS.TIMEZONE, 'HH:mm');
}
// 期限など日付のみの短縮ラベル（「M月d日」/「Mon d」）
function _lbFmtDateShort(v, lang) {
  var d = _lbParseResvDate(v);
  if (!d) return String(v || '');
  if (_lbNormLang(lang) === 'en') return ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()] + ' ' + d.getDate();
  return Utilities.formatDate(d, SETTINGS.TIMEZONE, 'M月d日');
}
// ===== 通知/ラベルの言語 =====
function _lbNormLang(v) {
  var s = String(v || '').toLowerCase();
  if (s.indexOf('zh') === 0) return /hant|-tw|-hk|-mo|_tw|_hk|_mo|traditional/.test(s) ? 'zh-Hant' : 'zh';
  if (s.indexOf('en') === 0) return 'en';
  return 'ja';
}
// customer_line_map の LANG 列から会員の言語を引く（既定 ja）。lineUserId 優先、無ければ customerId。
function _lbMemberLang(lineUserId, customerId) {
  try {
    var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
    if (!sh || sh.getLastRow() < 2) return 'ja';
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.LANG).getValues();
    for (var i = 0; i < vals.length; i++) {
      var luid = String(vals[i][MAP_COL.LINE_USER_ID - 1] || '');
      var cid = String(vals[i][MAP_COL.CUSTOMER_ID - 1] || '');
      if ((lineUserId && luid === String(lineUserId)) || (!lineUserId && customerId && cid === String(customerId))) {
        return _lbNormLang(vals[i][MAP_COL.LANG - 1]);
      }
    }
  } catch (e) { Logger.log('_lbMemberLang: ' + e.message); }
  return 'ja';
}
// 会員の表示/通知言語を保存（登録済みの行のみ更新。未登録は何もしない＝登録時に確定）。
function setMemberLang(lineUserId, lang) {
  var l = _lbNormLang(lang);
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) return { success: true, saved: false };
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, _lbMapWidth(sh)).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][MAP_COL.LINE_USER_ID - 1] || '') === String(lineUserId)) {
      sh.getRange(i + 2, MAP_COL.LANG).setValue(l);
      return { success: true, saved: true, lang: l };
    }
  }
  return { success: true, saved: false, lang: l };   // 未登録＝行なし（selfRegisterで確定）
}
// サーバ側の通知/ラベル文言（顧客向けpush・statusLabel）。UI文字列はフロントのI18Nが担当。
var _LB_ST = {
  st_transfer_done:  { ja:'振替・実施済み', en:'Transfer · done', zh:'改期・已完成', 'zh-Hant':'改期・已完成' },
  st_done:           { ja:'実施済み', en:'Done', zh:'已完成', 'zh-Hant':'已完成' },
  st_transfer_sameday:{ ja:'振替セッション（当日キャンセル）', en:'Transfer session (same-day cancel)', zh:'改期课程（当天取消）', 'zh-Hant':'改期課程（當天取消）' },
  st_sameday_used:   { ja:'当日キャンセル（消化）', en:'Same-day cancel (used)', zh:'当天取消（已消耗）', 'zh-Hant':'當天取消（已消耗）' },
  name_suffix:       { ja:' 様', en:'', zh:'', 'zh-Hant':'' },
  // 前日リマインダー（顧客向け）
  rem_title:         { ja:'【明日のご予約】', en:"[Tomorrow's booking]", zh:'【明日的预约】', 'zh-Hant':'【明日的預約】' },
  rem_title_transfer:{ ja:'【明日の振替セッション】', en:"[Tomorrow's transfer session]", zh:'【明日的改期课程】', 'zh-Hant':'【明日的改期課程】' },
  rem_datetime:      { ja:'日時：', en:'Date/Time: ', zh:'时间：', 'zh-Hant':'時間：' },
  rem_trainer:       { ja:'担当：', en:'Trainer: ', zh:'教练：', 'zh-Hant':'教練：' },
  rem_place:         { ja:'場所：', en:'Location: ', zh:'地点：', 'zh-Hant':'地點：' },
  gym_name:          { ja:'TOKOWAKA 吉祥寺', en:'TOKOWAKA Kichijoji', zh:'TOKOWAKA 吉祥寺', 'zh-Hant':'TOKOWAKA 吉祥寺' },
  rem_status:        { ja:'ご利用状況：', en:'Your balance: ', zh:'使用情况：', 'zh-Hant':'使用情況：' },
  rem_arrive:        { ja:'当日は、お時間ちょうどを目安にお越しいただけますとスムーズにご案内できます。', en:'Arriving right on time on the day helps us guide you smoothly.', zh:'当天请尽量准时到店，以便我们顺利为您安排。', 'zh-Hant':'當天請盡量準時蒞臨，以便我們順利為您安排。' },
  rem_footer:        { ja:'お気をつけてお越しください。', en:'We look forward to seeing you.', zh:'请注意安全，期待您的到来。', 'zh-Hant':'請注意安全，期待您的蒞臨。' },
  rem_free_cancel:   { ja:'キャンセルは前日17時まで無料です。', en:'Free cancellation until 17:00 the day before.', zh:'前一天17点前可免费取消。', 'zh-Hant':'前一天17點前可免費取消。' },
  zan_ticket:        { ja:'チケット残り{n}回', en:'{n} tickets left', zh:'剩余次卡{n}次', 'zh-Hant':'剩餘堂數{n}次' },
  zan_ticket_exp:    { ja:'（有効期限 {e}）', en:' (expires {e})', zh:'（有效期 {e}）', 'zh-Hant':'（有效期限 {e}）' },
  zan_monthly:       { ja:'今月{used}回 / 月{q}回{carry}{rem}', en:'{used} used / {q} per month{carry}{rem}', zh:'本月{used}次 / 每月{q}次{carry}{rem}', 'zh-Hant':'本月{used}次 / 每月{q}次{carry}{rem}' },
  zan_carry:         { ja:'＋繰越{c}回', en:' + {c} carried', zh:' + 结转{c}次', 'zh-Hant':' + 結轉{c}次' },
  zan_rem:           { ja:'（残り{r}回）', en:' ({r} left)', zh:'（剩余{r}次）', 'zh-Hant':'（剩餘{r}次）' },
  // 予約確定/変更/キャンセルの顧客通知
  push_booked:       { ja:'ご予約を登録しました。\n日時：{dt}\nLINEの「予約を確認する」からご確認いただけます。', en:'Your booking is confirmed.\nDate/Time: {dt}\nYou can check it from "View my bookings" in LINE.', zh:'您的预约已确认。\n时间：{dt}\n可通过LINE的“查看我的预约”确认。', 'zh-Hant':'您的預約已確認。\n時間：{dt}\n可透過LINE的「查看我的預約」確認。' },
  push_changed:      { ja:'ご予約の時間を変更しました。\n変更前：{old}\n変更後：{new}\n担当：{trainer}', en:'Your booking time was changed.\nBefore: {old}\nAfter: {new}\nTrainer: {trainer}', zh:'您的预约时间已更改。\n更改前：{old}\n更改后：{new}\n教练：{trainer}', 'zh-Hant':'您的預約時間已變更。\n變更前：{old}\n變更後：{new}\n教練：{trainer}' },
  push_change_owner_free:{ ja:'\n（今回は無料でのご変更となります）', en:'\n(This change is free of charge)', zh:'\n（本次更改免费）', 'zh-Hant':'\n（本次變更免費）' },
  push_cancel_owner_free:{ ja:'\n（今回は無料でのお取り消しとなります）', en:'\n(This cancellation is free of charge)', zh:'\n（本次取消免费）', 'zh-Hant':'\n（本次取消免費）' },
  push_change_penalty:{ ja:'\n（当日変更のため1回分の消化となります）', en:'\n(Same-day change: counts as one used session)', zh:'\n（当天更改将消耗一次）', 'zh-Hant':'\n（當天變更將消耗一次）' },
  push_cancelled:    { ja:'ご予約を取り消しました。\n日時：{dt}\n担当：{trainer}', en:'Your booking was cancelled.\nDate/Time: {dt}\nTrainer: {trainer}', zh:'您的预约已取消。\n时间：{dt}\n教练：{trainer}', 'zh-Hant':'您的預約已取消。\n時間：{dt}\n教練：{trainer}' },
  push_cancel_free:  { ja:'\n（前日17時までのため無料です）', en:'\n(Free: before 17:00 the day before)', zh:'\n（前一天17点前免费）', 'zh-Hant':'\n（前一天17點前免費）' },
  push_cancel_penalty:{ ja:'\n（当日取消のため1回分の消化となります）', en:'\n(Same-day cancellation: counts as one used session)', zh:'\n（当天取消将消耗一次）', 'zh-Hant':'\n（當天取消將消耗一次）' },
  //   ひとことを預かったときだけ足す（設計36）。ひとことの本文は会員宛に写さない
  push_cancel_note_relayed:{ ja:'\nひとことは担当トレーナーにお伝えします。', en:'\nWe will pass your message on to your trainer.', zh:'\n您的留言将转达给负责教练。', 'zh-Hant':'\n您的留言將轉達給負責教練。' }
};
function _lbSt(lang, key, vars) {
  var e = _LB_ST[key]; var s = e ? (e[_lbNormLang(lang)] != null ? e[_lbNormLang(lang)] : e.ja) : key;
  if (typeof s === 'string' && vars) s = s.replace(/\{(\w+)\}/g, function(_, k){ return (vars[k] != null) ? vars[k] : ''; });
  return s;
}
// trainer_master の {trainerId: 英語名} マップ（顧客向け表示の言語差し替え用・空欄は除外）。
function _lbTrainerEnMap() {
  var out = {};
  try {
    var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET);
    if (!sh || sh.getLastRow() < 2 || sh.getLastColumn() < TR_COL.NAME_EN) return out;
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, TR_COL.NAME_EN).getValues();
    for (var i = 0; i < vals.length; i++) {
      var tid = String(vals[i][TR_COL.TRAINER_ID - 1] || '');
      var en = String(vals[i][TR_COL.NAME_EN - 1] || '').trim();
      if (tid && en) out[tid] = en;
    }
  } catch (e) { Logger.log('_lbTrainerEnMap: ' + e.message); }
  return out;
}
// 顧客の言語に応じたトレーナー表示名。en かつ英語名があれば英語名、無ければ日本語名。
//   enMap を渡せばシート再読込を避けられる（一覧・ループ用）。
function _lbTrainerNameLang(trainerId, jaName, lang, enMap) {
  if (_lbNormLang(lang) === 'ja') return jaName;   // en/zh は英語名を使う（オーナー方針：トレーナー名は英語でOK）
  var m = enMap || _lbTrainerEnMap();
  return (trainerId && m[String(trainerId)]) ? m[String(trainerId)] : jaName;
}

// 日付のみ整形（Date型セル/文字列 → 「2026年10月26日」/「Oct 26, 2026」）
function _lbFmtDateOnly(v, lang) {
  var d = _lbParseResvDate(v);
  if (!d) return String(v);
  if (_lbNormLang(lang) === 'en') return ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
  return Utilities.formatDate(d, SETTINGS.TIMEZONE, 'yyyy年M月d日');
}

// ============================================================
// キャンセル — 本人の confirmed 予約を取消
//   前日17:00まで＝無料／それ以降（当日等）＝1回消化（DESIGN v3・decisions/0031）
// ============================================================
function _lbIsFreeCancelWindow(start) {
  var deadline = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1, 17, 0, 0);
  return new Date().getTime() < deadline.getTime();
}

// カレンダー（B1・トレーナー）から該当予約の予定を削除（末尾_line＋顧客名で照合）
//   exclude: { eventIds:[...], startMs:n } ＝ 削除してはいけない予定。
//   ★時間変更では「旧枠の削除範囲(開始から60分)」に新枠が重なるのが日常的（同じ日の近い時刻へ
//     ずらす変更が最も多い）。顧客名一致だけで消すと、直前に作った新枠まで巻き込んで消してしまい、
//     「台帳には予約があるのにカレンダーに無い＝枠が二重に売れる」状態を作る（2026-09-15 実害を検出）。
//   lenMin（設計92）：台帳の16列目の長さ（_lbResvLenCounted）。30なら30分の範囲（10:00 と 10:30 の30分2件で後ろを巻き込まない）。
//     null＝判定できない：範囲は60のまま、開始時刻が完全に一致する予定だけを消す（巻き込みを防ぐ側）。省略＝今と同じ60
function _lbDeleteReservationEvents(customerName, trainer, start, exclude, lenMin) {
  var _exact = (lenMin === null);
  var end = new Date(start.getTime() + ((lenMin === 30 || lenMin === 60 || lenMin === 90) ? lenMin : SETTINGS.SESSION_MINUTES) * 60000);
  exclude = exclude || {};
  var exIds = {}; (exclude.eventIds || []).forEach(function (x) { if (x) exIds[String(x)] = true; });
  var exStart = Number(exclude.startMs || 0);
  // isTrainer=true（トレーナーcal）では ✅ が予約本体（`✅ 顧客名様｜セッション_line`）＝削除する。
  //   isTrainer=false（B1）では ✅ 完了マークは触らない（B1の予約は[RESERVED]始まり）。[消化]は両方触らない。
  //   出勤シフトは顧客名を含まないので下の顧客名照合で自然に除外される。
  function delMatch(cal, isTrainer) {
    if (!cal) return;
    cal.getEvents(start, end).forEach(function (ev) {
      var t = ev.getTitle();
      if (t.indexOf('[消化]') === 0) return;                        // 消化済みは触らない（B1/トレーナー共通）
      if (!isTrainer && t.indexOf('✅') === 0) return;              // B1側の✅完了だけスキップ（トレーナーcalの✅予約は削除）
      // 変更で作ったばかりの新枠は守る：IDで一致判定し、IDが取れない環境では開始時刻で判定する。
      var _evId = ''; try { _evId = String(ev.getId()); } catch (eI) { _evId = ''; }
      if (_evId && exIds[_evId]) return;
      if (exStart && ev.getStartTime().getTime() === exStart) return;
      if (_exact && ev.getStartTime().getTime() !== start.getTime()) return;   // 設計92：長さが判定できない＝開始の完全一致だけ
      // 5-A修正：_line有無で照合せず顧客名で照合（sync由来の既存予約=_line無しもカレンダー削除）
      if (t.indexOf(customerName) >= 0) {
        try { ev.deleteEvent(); } catch (e) { Logger.log('event削除失敗: ' + e.message); }
      }
    });
  }
  try { delMatch(CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1), false); } catch (e) { Logger.log('B1削除: ' + e.message); }
  if (trainer && trainer.email) {
    try { delMatch(CalendarApp.getCalendarById(trainer.email), true); } catch (e) { Logger.log('trainer削除: ' + e.message); }
  }
}

// 当日消化：B1予定は先頭を [消化] にリネーム（削除しない＝billing計上・空き枠系からは除外）、
//   トレーナーの実セッション ✅ は削除（実施されないため）。共通ルール「[消化]＝空き枠系で空き・計上系で生存」。
function _lbConsumeReservationEvents(customerName, trainer, start, lenMin) {
  var _exact = (lenMin === null);   // 設計92：_lbDeleteReservationEvents と同じ（null＝開始の完全一致だけ・省略＝60）
  var end = new Date(start.getTime() + ((lenMin === 30 || lenMin === 60 || lenMin === 90) ? lenMin : SETTINGS.SESSION_MINUTES) * 60000);
  try {
    var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
    if (calB1) calB1.getEvents(start, end).forEach(function (ev) {
      var t = ev.getTitle();
      if (t.indexOf('[消化]') === 0 || t.indexOf('✅') === 0) return;      // 既に消化済み・完了は触らない
      if (_exact && ev.getStartTime().getTime() !== start.getTime()) return;
      // 5-A修正：_line有無で照合せず顧客名で照合（sync由来もカレンダーを[消化]化）
      if (t.indexOf(customerName) >= 0) {
        try { ev.setTitle(t.replace(/^\[RESERVED\]\s*/, '') .replace(/^/, '[消化] ')); }
        catch (e) { Logger.log('消化リネーム失敗: ' + e.message); }
      }
    });
  } catch (e) { Logger.log('B1消化: ' + e.message); }
  if (trainer && trainer.email) {
    try {
      var tcal = CalendarApp.getCalendarById(trainer.email);
      if (tcal) tcal.getEvents(start, end).forEach(function (ev) {
        var t = ev.getTitle();
        if (t.indexOf('[消化]') === 0) return;   // 消化済みは触らない（✅は予約本体＝トレーナーの実セッションなので削除する）
        if (_exact && ev.getStartTime().getTime() !== start.getTime()) return;
        if (t.indexOf(customerName) >= 0) {
          try { ev.deleteEvent(); } catch (e) { Logger.log('trainer消化削除失敗: ' + e.message); }
        }
      });
    } catch (e) { Logger.log('trainer消化: ' + e.message); }
  }
}

//   opts.ownerFree（設計26）：オーナーが当日（前日17時以降）でも無料で取り消す。専用の入口 line_ownerFreeCancel からだけ付く。
//     オーナー以外が頼んだら何も書かずに FORBIDDEN（黙って当日消化にしない）
//   opts.cxl（設計36）：会員の取消の理由 reason・ひとこと note・同意した結果 expect（free／consumed）。
//     ★理由とひとことは「おまけ」：どんな値でも取消を止めない（捨てて成立させる）。expect だけは同意の内容なので、壊れていれば止める
//     ★ロックの中は「判定・台帳・振替権・cancel_notes の1行」だけ（I-C7）。通知・検索・掃除・記録はロックの後（_lbCxlAfter・I-C11）
function cancelReservationLine(lineUserId, reservationId, opts) {
  var _cxT0 = Date.now();   // 受付の時刻（通知の時間予算の起点・設計36 改訂2-1）
  reservationId = String(reservationId || '').trim();
  if (!reservationId) return { success: false, code: 'BAD_REQUEST', message: '予約IDがありません。' };
  var rec = getCustomerByLine(lineUserId);
  _lbWpMark('member');   // 設計45：会員名簿の読み
  var _actorTrainer = getTrainerByLine(lineUserId);   // トレーナーも操作可（管理ページ）＝会員verified必須の対象外。行単位で担当を再検証する。
  var _ownerFreeReq = !!(opts && opts.ownerFree === true);
  if (_ownerFreeReq && !_lbIsOwnerRole(_actorTrainer)) return { success: false, code: 'FORBIDDEN', message: 'オーナーのみ操作できます。' };
  if (!_actorTrainer && (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified')) return { success: false, code: 'NOT_VERIFIED', message: '会員登録が必要です。' };

  // ★「表そのものが読めない」と「その予約が見つからない」を分ける（2026-10-04）。
  //   画面は NOT_FOUND を「すでに取り消されている」と受け取って、
  //   その旨を案内する（一覧は写しなので、別の端末が先に取り消すと残って見えるため）。
  //   表が壊れているときに同じコードを返すと、**壊れているのに
  //   「すでに取り消されています」と案内してしまう。**
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return { success: false, code: 'NO_SHEET', message: '予約の台帳が読めません。恐れ入りますが担当トレーナーへご連絡ください。' };
  var last = sh.getLastRow();
  if (last < 2) return { success: false, code: 'NOT_FOUND', message: '予約が見つかりません。' };

  //   ★同意した結果（設計36 改訂2-2）：無い・空＝古い画面（比べない）／free・consumed＝比べる／それ以外＝何も書かずに止める
  var _cxIn = (opts && opts.cxl) || {};
  var _cxExpect = _lbCxlExpect(_cxIn.expect);
  if (_cxExpect === null) return { success: false, code: 'BAD_EXPECTATION', message: 'もう一度お試しください。' };
  var _cx = _lbCxlNormalize(_cxIn);   // 入力だけを見る（ロックの前）
  var _cn = _lbCnReady();             // cancel_notes の見出しの確認（実行ごとに1回・ロックの中で表を読まない＝改訂1-8）
  //   ★オーナーの無料取消の認可に使う名簿（顧客→担当）は、ロックの前に1回だけ読む（I-C7・2026-11-06 関門②）。
  //     ロックの中では手元の値を引くだけ。読めない・名簿に無い＝null＝誰にも通さない（_lbTrainerMaySeeCustomer と同じ倒れ方）
  var _ownMap = _ownerFreeReq ? _lbCustOwnerMap() : null;
  //   ロックの中で決まった値。ロックの外へ渡すのは**台帳の行から既に読めた値**と判定の結果だけ（改訂2-3）
  var done = null;

  _lbWpMark('pre');
  var _wl = _lbTakeWriteLock('cancel');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { _lbWpMark('lock'); return _lbWlBusy(); }
  var lock = _wl.lock;
  _lbWpMark('lock');
  try {
    //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var values = sh.getRange(2, 1, last - 1, 16).getValues();   // 設計92：16列目 session_min まで（後始末の範囲に使う）
    _lbWpMark('sheet');
    // H-2：旧形式resIdの重複で別行を掴むのを防ぐ。完全一致が2件以上なら fail-closed。
    var _mc = 0; for (var _m = 0; _m < values.length; _m++) if (String(values[_m][8]) === reservationId) _mc++;
    if (_mc > 1) return { success: false, code: 'AMBIGUOUS_RESERVATION_ID', message: '予約の特定ができません。恐れ入りますが担当トレーナーへご連絡ください。' };
    for (var i = 0; i < values.length; i++) {
      var r = values[i];
      if (String(r[8]) !== reservationId) continue;               // 備考＝resId
      // 本人（顧客）または担当トレーナーのみ操作可（トレーナー管理ページ対応）
      var _actorTr = _actorTrainer;   // ★ロックの前に読んだものを使う（ロックの中で trainer_master を読まない・I-C7）
      var _isOwner = String(r[3]) === String(lineUserId);
      var _isTrainer = _actorTr && String(r[4]) === String(_actorTr.trainerId);
      if (!_isOwner && !_isTrainer && !_lbIsOwnerRole(_actorTr)) return { success: false, code: 'FORBIDDEN', message: 'この予約は操作できません。' };   // オーナーは全予約を操作可
      //   ★オーナーの無料取消は認可の正本も通す（設計24と同じ・例外を増やさない・名簿に無い顧客は止める）
      if (_ownerFreeReq && !_lbTrainerMaySeeCustomer(_actorTr, _lbCustOwnerFromMap(_ownMap, String(r[2] || '')))) return { success: false, code: 'FORBIDDEN', message: 'この予約は操作できません。' };
      if (String(r[6]) !== 'confirmed') return { success: false, code: 'ALREADY', message: 'この予約は既に取消・変更済みです。' };
      var start = _lbParseResvDate(r[0]);
      if (!start) return { success: false, code: 'SERVER_ERROR', message: '予約日時を解釈できません。' };
      if (start.getTime() < new Date().getTime()) return { success: false, code: 'PAST', message: '過ぎた予約は取消できません。' };

      var _freeWin = _lbIsFreeCancelWindow(start);
      var _ownerApplied = _ownerFreeReq && !_freeWin;   // ★オーナー権限で無料にした（期限前はもともと無料＝通常の無料として扱う）
      var free = _freeWin || _ownerApplied;
      //   ★判定が「画面で同意した結果」と違えば何も書かない（I-C8・設計36 改訂1-5）。画面を開いたまま前日17時をまたいだとき。
      //     判定そのものは変えない（_lbIsFreeCancelWindow のまま）。古い画面（expect なし）は比べない
      if (_cxExpect && _cxExpect !== (free ? 'free' : 'consumed')) return { success: false, code: 'OUTCOME_CHANGED', freeCancel: free, message: '前日17時を過ぎたため、キャンセルの扱いが変わりました。' };
      var customerName = String(r[1]);
      var trainer = _lbTrainerById(String(r[4]));   // カレンダーの後始末に使う（判定と後始末の一部＝ロックの中・改訂2-3）
      //   ★設計105 §4-1：d1 は Worker で確定してから書く（取消はカレンダーで判定しない＝void は使わない）
      if (_rg.mode === 'd1') {
        var _d1Actor = (_isOwner && !_ownerFreeReq) ? 'customer' : (_lbIsOwnerRole(_actorTr) ? 'owner' : 'trainer');
        var _d1x = _lbS3Cancel({ opId: opts && opts.opId, row: r, rowNo: i + 2, sheet: sh, reservationId: reservationId, start: start, trainer: trainer,
          customerName: customerName, outcome: _ownerApplied ? 'owner_free' : (free ? 'free' : 'consumed'), actor: _d1Actor, cx: _cx, cn: _cn });
        if (!_d1x.ok) return _d1x.res;
        done = { resId: reservationId, customerId: String(r[2] || ''), customerLineId: String(r[3] || ''), customerName: customerName,
                 slotTrainerId: String(r[4] || ''), trainer: trainer, start: start, rawStart: r[0], free: _d1x.outcome !== 'consumed', ownerApplied: _d1x.outcome === 'owner_free',
                 actor: _d1Actor, key: _d1x.key, note: _d1x.note, saved: _d1x.saved, dropped: _d1x.dropped,
                 keyDropped: _d1Actor === 'customer' && _cx.keyDropped, cnOk: !!_cn.ok, cnWhy: _cn.ok ? '' : String(_cn.why || '') };
        break;
      }

      // 無料＝両方削除（枠開放・計上なし）／当日消化＝B1を[消化]化（billing計上・空き枠系から除外）・トレーナー✅削除
      //   設計92：範囲は台帳の16列目の長さ（契約から決め直さない・スイッチに依らない・I-LIGHT3）
      if (free) _lbDeleteReservationEvents(customerName, trainer, start, null, ((typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, 'cancel') : undefined));
      else _lbConsumeReservationEvents(customerName, trainer, start, ((typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, 'consume') : undefined));
      _lbWpMark('cal');

      var row = i + 2;
      sh.getRange(row, 7).setValue(free ? 'cancelled' : 'consumed');   // 無料=cancelled(残数が戻る)／当日=consumed(消化計上=戻さない)
      //   ★備考（9列目）は予約の鍵。理由・ひとことを一切入れない（I-C1・設計36）。書く値は設計36の前と1文字も同じ
      sh.getRange(row, 9).setValue(reservationId + (_ownerApplied ? '|無料取消（オーナー権限 ' + Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm') + '）' : (free ? '|無料取消' : '|当日消化取消')));  // 備考に記録
      // #9：当日キャンセル（消化）で振替権を1件付与（6日有効）。振替予約のキャンセルには付与しない（再振替ループ防止）。
      if (!free && String(r[9] || '') !== 'transfer') _lbGrantTransferCredit(String(r[2]), reservationId);
      // （回数券の実消化は残数管理フェーズで payment_flag/請求連携。ここでは記録＋penalty返却のみ）

      //   ---- cancel_notes に1行（設計36）。理由が無くても・誰が操作しても1行（設計37 の計測の土台）----
      //   誰の操作か：本人＝customer／オーナーの役割＝owner／それ以外＝trainer。理由とひとことは会員本人のときだけ受け取る
      var _actor = (_isOwner && !_ownerFreeReq) ? 'customer' : (_lbIsOwnerRole(_actorTr) ? 'owner' : 'trainer');
      var _cxKey = '', _cxNote = '', _cxTr = '', _cxDropped = '', _cxSaved = false;
      if (_actor === 'customer') { _cxKey = _cx.key; _cxNote = _cx.note; _cxDropped = _cx.dropped; }
      else { if (_cx.sent) _cxDropped = 'not_customer'; _cxTr = _cx.trainerReason; }   // trainer_reason は判定・消化・振替権に使わない（I-C10）
      if (_cn.ok) {
        //   ★appendRow だけを囲む（改訂2-5）。書けなくても台帳と振替権は書き終わっている＝必ず成功の応答へ進む
        try {
          _cn.sheet.appendRow(_lbCnRow({ resId: reservationId, cancelledAt: Date.now(), startAt: start.getTime(), trainerId: String(r[4] || ''),
            customerId: String(r[2] || ''), actor: _actor, outcome: _ownerApplied ? 'owner_free' : (free ? 'free' : 'consumed'),
            transfer: String(r[9] || '') === 'transfer', reasonKey: _cxKey, trainerReason: _cxTr, note: _cxNote, notified: trainer ? 'slot' : 'none' }));
          _cxSaved = true;
        } catch (eCn) { _cxSaved = false; }
      }
      //   保存できなかった理由・ひとことは、通知にも載せない（画面に「お送りできませんでした」と出すのと揃える）
      if (!_cxSaved) {
        if (_cxKey || _cxNote) _cxDropped = _cn.ok ? 'save_failed' : 'header_mismatch';
        _cxKey = ''; _cxNote = '';
      }
      done = { resId: reservationId, customerId: String(r[2] || ''), customerLineId: String(r[3] || ''), customerName: customerName,
               slotTrainerId: String(r[4] || ''), trainer: trainer, start: start, rawStart: r[0], free: free, ownerApplied: _ownerApplied,
               actor: _actor, key: _cxKey, note: _cxNote, saved: _cxSaved, dropped: _cxDropped,
               keyDropped: _actor === 'customer' && _cx.keyDropped, cnOk: !!_cn.ok, cnWhy: _cn.ok ? '' : String(_cn.why || '') };
      break;
    }
    if (!done) return { success: false, code: 'NOT_FOUND', message: '予約が見つかりません。' };
  } finally {
    if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */
    _lbWpMark('sheet');
  }

  //   ---- ここからロックの外：成立後の付け足し（通知・担当の検索・言語・掃除・記録）。何が落ちても応答は成功のまま（I-C11）----
  var _af = null;
  try { _af = _lbCxlAfter(done, _cxT0); } catch (eAf) { _lbCxlLogErr('after', eAf); }
  _lbWpMark('notify');

  //   ★会員IDを返す（2026-10-08・二重書きの穴を塞ぐ）。
  //     返さないと、edgeAfterWrite は lineUserId から会員を引く。
  //     **トレーナーが取り消したとき、それはトレーナーのIDなので会員が特定できず、
  //     D1の引当が更新されないまま残る。** 翌朝の照合で食い違いとして出るだけで、
  //     その間ずっと古い残数がD1に入っている。
  //     行（r[2]=customer_id）から読めるのだから、返すのが正しい。
  //   ★氏名は返さない（2026-10-08・Codex関門②）。
  //     edgeAfterWrite は氏名が無ければ customerId から引き直す。
  //     応答に不要な個人情報を増やす理由がない。
  //   ★設計36：recordSaved（cancel_notes に行を書けた）・messageAccepted（空でないひとことを保存して通知の文に載せた）・noteDropped を足すだけ
  return { success: true, penalty: !done.free, ownerFree: done.ownerApplied, customerId: String(r[2] || ''),
           recordSaved: done.saved, messageAccepted: !!(_af && _af.relayed === true), noteDropped: done.dropped };
}

// ============================================================
// キャンセル理由（設計36・2026-11-06）
//   会員がキャンセルするときの理由（選択肢）とひとこと（100字・任意）を、専用シート cancel_notes に1行で残し、
//   その枠のトレーナー（と契約上の担当）への通知に載せる。
//   ★倒れる向き：理由・ひとことは「おまけ」。判定できない・保存できない・長すぎる・知らない鍵 → 理由を捨ててキャンセルは成立させる。
//   ★ひとことは機密に準じる：ログ・作業依頼の結果・公開の場所に本文を出さない。カルテへは写さない（I-C3・I-C4）。
// ============================================================
//   選択肢の鍵とトレーナー宛の表示名（日本語固定）。画面（liff/index.html の CXL_KEYS）と同じ鍵
var LB_CXL_KEYS = { work: '仕事・急な予定', family: '家庭の事情', condition: '体調・コンディション', other: 'その他' };
//   第2段（トレーナーのキャンセルの理由）の鍵。第1段では入口から来ない。使い道は設計37 の対象判定だけ（I-C10）
var LB_CXL_TRAINER_KEYS = { trainer_convenience: 1, customer_proxy: 1 };
var LB_CXL_NOTE_MAX = 100;   // コードポイントで数える（絵文字1つ＝1字）。画面と同じ
//   通常時の時間予算（保証ではない・改訂3-1）。受付から12秒＝LIFF の待ち切り20秒から応答・JSONP の余裕8秒を引いたもの。
//   通知を始めてから4秒＝最大3通を通常4秒以内に収める余裕。超えたら担当と会員の通知は送らずに積む（その枠のトレーナーは必ず送る）
var LB_CXL_BUDGET = { ACCEPT_MS: 12000, NOTIFY_MS: 4000 };

//   同意した結果の正規化。'' ＝比べない（無い・空）／'free'・'consumed'／null ＝壊れている（止める）
function _lbCxlExpect(v) {
  if (v == null || v === '') return '';
  if (v === 'free' || v === 'consumed') return v;
  return null;
}

//   ひとことの整え方（画面の _cxlNorm と同じ規則・worker/test/gas-cancel-reason.test.js が突き合わせる）
//     改行をそろえ、制御文字と向きを変える不可視の文字を落とし、各行の前後の空白を落とし、空の行を落とす。
//     4行目以降は3行目へ1つの空白でつなぐ（最大3行）
function _lbCxlNormText(s) {
  s = String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
  var lines = s.split('\n').map(function (x) { return x.replace(/^\s+|\s+$/g, ''); }).filter(function (x) { return x !== ''; });
  if (lines.length > 3) lines = lines.slice(0, 2).concat([lines.slice(2).join(' ')]);
  return lines.join('\n');
}

//   入力だけを見る（シートも時刻も読まない）。400 にしない＝知らない鍵・長すぎるひとことは捨てて印だけ残す（設計36 §1）
//     返り値 { key, note, dropped, keyDropped, sent, trainerReason }
//       sent … 何か送られてきたか（会員以外が送ったものを捨てた印に使う）
function _lbCxlNormalize(raw) {
  var c = raw || {};
  var k = (typeof c.reason === 'string') ? c.reason : '';
  var n = (typeof c.note === 'string') ? c.note : '';
  var tr = (typeof c.trainerReason === 'string') ? c.trainerReason : '';
  var out = { key: '', note: '', dropped: '', keyDropped: false, sent: !!(k || n || tr), trainerReason: '' };
  if (k) { if (Object.prototype.hasOwnProperty.call(LB_CXL_KEYS, k)) out.key = k; else out.keyDropped = true; }
  if (tr && Object.prototype.hasOwnProperty.call(LB_CXL_TRAINER_KEYS, tr)) out.trainerReason = tr;
  if (n) {
    var t = _lbCxlNormText(n);
    //   ★切り詰めない（途中で切ると意味が変わる）。丸ごと捨てて印を残す
    if (Array.from(t).length > LB_CXL_NOTE_MAX) out.dropped = 'too_long';
    else out.note = t;
  }
  return out;
}

//   例外を残すのは「どの単位か」と例外の種類だけ（理由・ひとこと・氏名・ID を出さない・改訂4-1）
function _lbCxlLogErr(unit, e) {
  try { Logger.log('[cancel] 成立後の付け足しで例外（' + unit + '）: ' + String((e && e.name) || 'Error')); } catch (e2) {}
}

//   成立後の付け足し（ロックの外・改訂4-1）。5つの単位を**それぞれ独立に**囲む＝1つの失敗で後ろを止めない。
//     1. その枠のトレーナー（時間予算を見ずに直接・noInlineRetry＝改訂3-2）
//     2. 契約上の担当の検索と通知（会員の操作で理由かひとことがあるときだけ・同じ人・担当なし・LINE が無い・読めない → 送らない）
//     3. 会員の言語の検索と通知
//     4. cancel_notes の掃除（＋ notified の印）
//     5. booking_metrics の記録
//   ★各通知は一度だけ unsent → attempted（_lbPush を呼んだ）か unsent → deferred（_lbNqDefer で積んだ）に進む（改訂3-3）。
//     _lbPush を呼んだ通知は外から積まない（失敗の積み込みは _lbPush → _lbNqOnFail に任せる）
function _lbCxlAfter(d, t0) {
  var tN = Date.now();
  var st = { slot: 'unsent', owner: 'unsent', customer: 'unsent' }, failed = [];
  var ctx = { resId: String(d.resId), customerId: String(d.customerId), startMs: d.start.getTime() };
  var slotLine = '';
  function over() { var n = Date.now(); return (n - t0 > LB_CXL_BUDGET.ACCEPT_MS) || (n - tN > LB_CXL_BUDGET.NOTIFY_MS); }
  function send(name, to, text, purpose, direct) {
    if (st[name] !== 'unsent' || !to) return;
    //   ★設計45b：保留できるなら時間予算より先に保留（'held'＝relayed・notified では送った／積んだと同じ扱い・CXL_NOTIFY_SLOW には数えない）
    if (!direct && _lbNotifyHolding()) { st[name] = 'held'; _lbPushOrHold(to, text, purpose, ctx, { noInlineRetry: true }); return; }
    if (!direct && over()) { st[name] = 'deferred'; _lbNqDefer(to, text, purpose, ctx); return; }
    st[name] = 'attempted';
    _lbPush(to, text, purpose, ctx, { noInlineRetry: true });   // キャンセルの要求の中では429で粘らない（改訂2-1）
  }
  //   トレーナー宛の文（日本語固定）。理由とひとことは会員の操作で保存できたときだけ載る（d.key・d.note は保存できなければ空）
  function trText() {
    return '【予約キャンセル】' + d.customerName + '様\n日時：' + _lbFmtResvLabel(d.rawStart)
      + (d.ownerApplied ? '\n（無料取消・オーナー権限）' : (d.free ? '\n（無料取消）' : '\n（当日消化）'))
      + (d.key ? '\n理由：' + LB_CXL_KEYS[d.key] : '') + (d.note ? '\nひとこと：' + d.note : '');
  }
  // 0. 設計45b：この予約の確定の通知がまだ待ちにあれば捨てる（取消の後に【新規予約】を届けない・I17 と同じ判断）
  try { _lbNotifyDeferFlushRes(d.resId, t0); } catch (eF) { _lbCxlLogErr('flush', eF); }
  // 1. その枠のトレーナー
  try {
    //   ★設計100 段C：スイッチ LB_CXL_SLOT_DEFER がオンで保留できるときだけ保留（held）。保留できないときは今どおり直接
    //     （時間予算で notify_retry に回さない＝その枠のトレーナーは必ず送る・設計36）
    if (d.trainer) { slotLine = String(getTrainerLineId(d.trainer.id) || ''); send('slot', slotLine, trText(), 'cancel_trainer', !(_lbNotifyHolding() && typeof _lbCxlSlotDeferOn === 'function' && _lbCxlSlotDeferOn())); }
  } catch (e1) { failed.push('slot'); _lbCxlLogErr('slot', e1); }
  // 2. 契約上の担当（★読めないときは送らない側＝担当を推測しない）
  try {
    if (d.actor === 'customer' && (d.key || d.note)) {
      var ownTid = String(_lbCustTrainerId(d.customerId) || '');
      if (ownTid && ownTid !== d.slotTrainerId) {
        var ownLine = String(getTrainerLineId(ownTid) || '');
        if (ownLine && ownLine !== slotLine) send('owner', ownLine, '（担当のお客様です）\n' + trText(), 'cancel_trainer', false);
      }
    }
  } catch (e2) { failed.push('owner'); _lbCxlLogErr('owner', e2); }
  //   ★「ひとことを伝えた」＝保存できて、かつトレーナーの誰か（その枠か担当）へ送ったか積んだとき（2026-11-06 関門②）。
  //     その枠のトレーナーに LINE が無く、担当も同じ人なら、誰にも届いていない＝会員にも画面にも「伝えた」と言わない
  st.relayed = !!(d.saved && d.note) && (st.slot !== 'unsent' || st.owner !== 'unsent');
  // 3. 会員（「お伝えします」は上の relayed のときだけ。ひとことの本文は写さない）
  try {
    if (d.customerLineId) {
      var cl = _lbMemberLang(d.customerLineId);
      var tn = d.trainer ? _lbTrainerNameLang(d.trainer.id, d.trainer.name, cl) : '';
      send('customer', d.customerLineId,
        _lbSt(cl, 'push_cancelled', { dt: _lbFmtResvLabel(d.rawStart, cl), trainer: tn })
        + _lbSt(cl, d.ownerApplied ? 'push_cancel_owner_free' : (d.free ? 'push_cancel_free' : 'push_cancel_penalty'))
        + (st.relayed ? _lbSt(cl, 'push_cancel_note_relayed') : ''), 'cancel_customer', false);
    }
  } catch (e3) { failed.push('customer'); _lbCxlLogErr('customer', e3); }
  var notifyMs = Date.now() - tN;
  // 4a. この行の notified を実際の結果に直す（★時間予算を見ない・掃除と別の単位＝遅れても誤った印を残さない・2026-11-06 関門②）
  try {
    if (d.cnOk && d.saved) {
      var notified = st.owner !== 'unsent' ? 'slot+owner_trainer' : (st.slot !== 'unsent' ? 'slot' : 'none');
      _lbCnMark(_lbCnReady().sheet, d.resId, notified);
    }
  } catch (e4a) { failed.push('mark'); _lbCxlLogErr('mark', e4a); }
  // 4b. cancel_notes の掃除（時間予算の内側だけ。遅れても次のキャンセルで追いつく）
  try {
    //   ★設計100 段B：LB_CXL_FAST がオンなら要求の中では掃除しない（日次点検が毎日する）
    if (d.cnOk && !(typeof _lbCxlFastOn === 'function' && _lbCxlFastOn()) && Date.now() - t0 <= LB_CXL_BUDGET.ACCEPT_MS) _lbCnMaintain(_lbCnReady().sheet, Date.now());
  } catch (e4) { failed.push('purge'); _lbCxlLogErr('purge', e4); }
  // 5. booking_metrics（本文・氏名・ID は書かない）
  try {
    var codes = [];
    if (d.cnWhy) codes.push('CXL_NOTE_HEADER');
    else if (!d.saved) codes.push('CXL_NOTE_SAVE_FAIL');
    if (d.keyDropped) codes.push('CXL_REASON_DROPPED');
    if (d.dropped === 'too_long') codes.push('CXL_NOTE_TOO_LONG');
    var deferred = (st.owner === 'deferred' ? 1 : 0) + (st.customer === 'deferred' ? 1 : 0);
    if (deferred || notifyMs > LB_CXL_BUDGET.NOTIFY_MS || Date.now() - t0 > LB_CXL_BUDGET.ACCEPT_MS) codes.push('CXL_NOTIFY_SLOW');
    var detail = 'notify_ms=' + notifyMs + ' total_ms=' + (Date.now() - t0) + ' deferred=' + deferred + (failed.length ? ' failed=' + failed.join(',') : '') + (d.cnWhy ? ' why=' + d.cnWhy : '');
    for (var ci = 0; ci < codes.length; ci++) _lbLogOutcome(codes[ci], 'cancel', detail);
  } catch (e5) { _lbCxlLogErr('metrics', e5); }
  try { Logger.log('[perf] cancel notify: ' + notifyMs + 'ms（その枠=' + st.slot + ' 担当=' + st.owner + ' 会員=' + st.customer + (failed.length ? ' 例外=' + failed.join(',') : '') + '）'); } catch (e6) {}
  return st;
}

// ---- 専用シート cancel_notes（設計36 §3-4・改訂1-2〜1-8・2-4）----
//   ★キャンセルの経路では作らない（無ければ書かない）。作るのは setupCancelNotesSheet だけ。
//   ★見出しが完全一致しなければ書かない（キャンセルは成立・I-C9）。
//   ★行は消さない（行の番号がずれない）。ひとことは1年で空に・識別子（res_id・customer_id・trainer_id）は2年で空に。
//   ★note_purged_at は「ひとことが残っていない」印も兼ねる：ひとことが無い行は書いた時点で '-'。
//     だから日次点検と作業依頼は note 列を一度も読まずに「残っている行」を数えられる（I-C6）
var LB_CN = {
  SHEET: 'cancel_notes',
  HEAD: ['res_id', 'cancelled_at', 'start_at', 'trainer_id', 'customer_id', 'actor', 'outcome', 'transfer',
         'reason_key', 'trainer_reason', 'note', 'note_purged_at', 'notified', 'ids_purged_at'],
  NOTE_DAYS: 365,      // ひとことを空にする（オーナー決定 2026-11-06）
  IDS_DAYS: 730,       // 識別子を空にする（同）
  PURGE_MAX: 20,       // 1回の掃除で触る行の上限
  MARK_SCAN: 30,       // notified を直すときに末尾から見る行数（今書いた行は末尾付近・並行キャンセルの余裕）
  HEALTH_DAYS: 400,    // 日次点検：ひとことが残る最も古い行がこれより古ければ悪化
  //   作業依頼の件数が読む列（allowlist）。★note・res_id・customer_id・trainer_id を入れない（I-C6）
  COUNT_COLS: ['cancelled_at', 'actor', 'outcome', 'transfer', 'reason_key', 'trainer_reason', 'note_purged_at', 'ids_purged_at']
};
var _LB_CN_READY = null;   // 実行ごとに1回だけ見出しを確かめる
function _lbCnCol(name) { return LB_CN.HEAD.indexOf(name) + 1; }   // 1始まりの列番号

//   見出しの確認。{ ok:true, sheet } か { ok:false, why:'no_sheet'|'header_mismatch'|'read_failed' }
function _lbCnReady() {
  if (_LB_CN_READY) return _LB_CN_READY;
  var r;
  try {
    var sh = _lbSs().getSheetByName(LB_CN.SHEET);
    if (!sh) r = { ok: false, why: 'no_sheet' };
    else if (sh.getLastColumn() !== LB_CN.HEAD.length) r = { ok: false, why: 'header_mismatch' };
    else {
      var h = sh.getRange(1, 1, 1, LB_CN.HEAD.length).getValues()[0], same = true;
      for (var i = 0; i < LB_CN.HEAD.length; i++) if (String(h[i]) !== LB_CN.HEAD[i]) same = false;
      r = same ? { ok: true, sheet: sh } : { ok: false, why: 'header_mismatch' };
    }
  } catch (e) { r = { ok: false, why: 'read_failed' }; }
  _LB_CN_READY = r;
  return r;
}

//   1行を組み立てる。文字の値はすべて sanitizeCell（=・+・-・@ で始まる文を数式にしない）
function _lbCnRow(o) {
  var row = [];
  for (var i = 0; i < LB_CN.HEAD.length; i++) row.push('');
  row[_lbCnCol('res_id') - 1] = sanitizeCell(o.resId);
  row[_lbCnCol('cancelled_at') - 1] = Number(o.cancelledAt);
  row[_lbCnCol('start_at') - 1] = Number(o.startAt);
  row[_lbCnCol('trainer_id') - 1] = sanitizeCell(o.trainerId);
  row[_lbCnCol('customer_id') - 1] = sanitizeCell(o.customerId);
  row[_lbCnCol('actor') - 1] = sanitizeCell(o.actor);
  row[_lbCnCol('outcome') - 1] = sanitizeCell(o.outcome);
  row[_lbCnCol('transfer') - 1] = !!o.transfer;
  row[_lbCnCol('reason_key') - 1] = sanitizeCell(o.reasonKey || '');
  row[_lbCnCol('trainer_reason') - 1] = sanitizeCell(o.trainerReason || '');
  row[_lbCnCol('note') - 1] = o.note ? sanitizeCell(o.note) : '';
  row[_lbCnCol('note_purged_at') - 1] = o.note ? '' : '-';   // ひとことが無い＝空にする対象が無い
  row[_lbCnCol('notified') - 1] = sanitizeCell(o.notified || 'none');
  return row;
}

//   シートを作る（オーナーが GAS エディタで1回実行する）。見出しだけを書く。
//   ★既にあって行があるのに見出しが違うときは**書き換えない**（行の意味を変えない）。ログで知らせて止める
function setupCancelNotesSheet() {
  var ss = _lbSs(), sh = ss.getSheetByName(LB_CN.SHEET);
  if (!sh) {
    sh = ss.insertSheet(LB_CN.SHEET);
    sh.getRange(1, 1, 1, LB_CN.HEAD.length).setValues([LB_CN.HEAD]);
    _LB_CN_READY = null;
    Logger.log('✅ cancel_notes を作りました（見出し ' + LB_CN.HEAD.length + '列）');
    return 'created';
  }
  _LB_CN_READY = null;
  if (_lbCnReady().ok) { Logger.log('✅ cancel_notes は作成済みで、見出しも一致しています'); return 'ok'; }
  if (sh.getLastRow() <= 1) {
    sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), LB_CN.HEAD.length)).clearContent();
    sh.getRange(1, 1, 1, LB_CN.HEAD.length).setValues([LB_CN.HEAD]);
    _LB_CN_READY = null;
    Logger.log('✅ cancel_notes の見出しを書き直しました（行はありませんでした）');
    return 'rewrote';
  }
  Logger.log('❌ cancel_notes に行があるのに見出しが違います。書き換えません。見出しを次に揃えてください：' + LB_CN.HEAD.join(','));
  return 'mismatch';
}

//   掃除（ロックの外・キャンセル1回につき1回）。設計36 改訂1-2・1-3・2-4
//     1年を過ぎてひとことが残る行（note_purged_at が空）と、2年を過ぎて識別子が残る行（ids_purged_at が空）を
//     古い順に合わせて最大20行。行ごとに1回読み（res_id と cancelled_at で位置を確かめる）、1回で書く。
//     mark … { resId, notified }：直前に書いた行の notified を直す（誰に送ろうとしたか）
//   返り値 { note, ids, marked }
function _lbCnMaintain(sh, nowMs, mark) {
  var out = { note: 0, ids: 0, marked: 0 };
  var last = sh.getLastRow();
  if (last < 2) return out;
  var n = last - 1, W = LB_CN.HEAD.length;
  var a = sh.getRange(2, 1, n, 2).getValues();                                  // res_id・cancelled_at
  var b = sh.getRange(2, _lbCnCol('note_purged_at'), n, 3).getValues();          // note_purged_at・notified・ids_purged_at
  var noteCut = nowMs - LB_CN.NOTE_DAYS * 86400000, idsCut = nowMs - LB_CN.IDS_DAYS * 86400000;
  var cands = [];
  for (var i = 0; i < n; i++) {
    var at = Number(a[i][1]);
    if (!_lbIsFiniteNum(at) || at <= 0) continue;
    var needNote = at < noteCut && String(b[i][0]) === '';
    var needIds = at < idsCut && String(b[i][2]) === '';
    if (needNote || needIds) cands.push({ i: i, at: at, resId: String(a[i][0]) });
  }
  cands.sort(function (x, y) { return x.at - y.at; });
  cands = cands.slice(0, LB_CN.PURGE_MAX);
  for (var k = 0; k < cands.length; k++) {
    var rowNum = cands[k].i + 2;
    var cur = sh.getRange(rowNum, 1, 1, W).getValues()[0];
    //   ★書く位置を確かめる（行が動いていたら書かない）
    if (String(cur[0]) !== cands[k].resId || Number(cur[1]) !== cands[k].at) continue;
    var changed = false;
    if (cands[k].at < noteCut && String(cur[_lbCnCol('note_purged_at') - 1]) === '') {
      cur[_lbCnCol('note') - 1] = ''; cur[_lbCnCol('note_purged_at') - 1] = nowMs; out.note++; changed = true;
    }
    if (cands[k].at < idsCut && String(cur[_lbCnCol('ids_purged_at') - 1]) === '') {
      cur[_lbCnCol('res_id') - 1] = ''; cur[_lbCnCol('customer_id') - 1] = ''; cur[_lbCnCol('trainer_id') - 1] = '';
      cur[_lbCnCol('ids_purged_at') - 1] = nowMs; out.ids++; changed = true;
    }
    if (changed) sh.getRange(rowNum, 1, 1, W).setValues([cur]);
  }
  if (mark && mark.resId) out.marked = _lbCnMark(sh, mark.resId, mark.notified);   // 互換（旧い呼び方）
  return out;
}

//   直前に書いた行の notified を直す（書いた時点では担当への2通目を送るか分からないため）。違うときだけ1回書く。
//   ★末尾の LB_CN.MARK_SCAN 行だけを見る（今書いた行は末尾にある・表全体を読まない）。見つからなければ何もしない
function _lbCnMark(sh, resId, notified) {
  var last = sh.getLastRow();
  if (last < 2 || !resId) return 0;
  var n = Math.min(last - 1, LB_CN.MARK_SCAN), top = last - n + 1;
  var a = sh.getRange(top, 1, n, 1).getValues(), b = sh.getRange(top, _lbCnCol('notified'), n, 1).getValues();
  var want = sanitizeCell(resId);
  for (var j = n - 1; j >= 0; j--) {
    if (String(a[j][0]) !== want) continue;
    if (String(b[j][0]) !== String(notified)) { sh.getRange(top + j, _lbCnCol('notified')).setValue(sanitizeCell(notified)); return 1; }
    return 0;
  }
  return 0;
}

//   日次点検が読む状態。★note 列を読まない（note_purged_at の空で「ひとことが残っている」を見る・I-C6）。日数だけを返す
function _lbCnHealth(nowMs) {
  var ready = _lbCnReady();
  var out = { ready: !!ready.ok, why: ready.ok ? '' : String(ready.why || ''), rows: 0, oldestNoteDays: null };
  if (!ready.ok) return out;
  var sh = ready.sheet, last = sh.getLastRow();
  if (last < 2) return out;
  var n = last - 1;
  var at = sh.getRange(2, _lbCnCol('cancelled_at'), n, 1).getValues();
  var np = sh.getRange(2, _lbCnCol('note_purged_at'), n, 1).getValues();
  var oldest = null;
  out.rows = n;
  for (var i = 0; i < n; i++) {
    var t = Number(at[i][0]);
    if (!_lbIsFiniteNum(t) || t <= 0 || String(np[i][0]) !== '') continue;
    if (oldest == null || t < oldest) oldest = t;
  }
  if (oldest != null) out.oldestNoteDays = Math.floor((nowMs - oldest) / 86400000);
  return out;
}

//   作業依頼（remaining の cancelNotes）：鍵ごと・状態ごとの**件数だけ**（設計36 改訂1-7・I-C6）。
//   ★読む列は LB_CN.COUNT_COLS だけ（列ごとに読む）。ひとこと・ID の列は読まない。例外の文にセルの値を連結しない
function cancelNotesCountText() {
  var ready = _lbCnReady();
  if (!ready.ok) return 'cancel_notes：使えません（' + ready.why + '）。setupCancelNotesSheet を実行してください。';
  var sh = ready.sheet, last = sh.getLastRow(), n = Math.max(0, last - 1);
  var lines = ['cancel_notes：見出し 一致／行 ' + n];
  if (!n) return lines.join('\n');
  var col = {};
  for (var c = 0; c < LB_CN.COUNT_COLS.length; c++) {
    var name = LB_CN.COUNT_COLS[c];
    col[name] = sh.getRange(2, _lbCnCol(name), n, 1).getValues();
  }
  var now = Date.now(), since = now - 30 * 86400000;
  function bump(o, k) { o[k] = (o[k] || 0) + 1; }
  var all = { actor: {}, outcome: {}, reason: {} }, recent = { actor: {}, outcome: {}, reason: {} };
  var notesKept = 0, idsPurged = 0, transfer = 0, trReason = {}, badTime = 0, recentN = 0;
  //   表に出す鍵は固定の一覧だけ（知らない値は「その他の値」に寄せる＝セルの文字を出さない）
  var ACT = { customer: 1, trainer: 1, owner: 1 }, OUT = { free: 1, consumed: 1, owner_free: 1 };
  for (var i = 0; i < n; i++) {
    var t = Number(col.cancelled_at[i][0]);
    if (!_lbIsFiniteNum(t) || t <= 0) { badTime++; continue; }
    var a = String(col.actor[i][0]), o = String(col.outcome[i][0]), rk = String(col.reason_key[i][0]);
    a = ACT[a] ? a : '?'; o = OUT[o] ? o : '?';
    rk = rk === '' ? '（なし）' : (Object.prototype.hasOwnProperty.call(LB_CXL_KEYS, rk) ? rk : '?');
    bump(all.actor, a); bump(all.outcome, o); if (a === 'customer') bump(all.reason, rk);
    if (t >= since) { recentN++; bump(recent.actor, a); bump(recent.outcome, o); if (a === 'customer') bump(recent.reason, rk); }
    if (String(col.note_purged_at[i][0]) === '') notesKept++;
    if (String(col.ids_purged_at[i][0]) !== '') idsPurged++;
    if (col.transfer[i][0] === true || String(col.transfer[i][0]).toUpperCase() === 'TRUE') transfer++;
    var tr = String(col.trainer_reason[i][0]);
    if (tr) bump(trReason, Object.prototype.hasOwnProperty.call(LB_CXL_TRAINER_KEYS, tr) ? tr : '?');
  }
  function fmt(o) { var s = []; for (var k in o) s.push(k + ' ' + o[k]); return s.length ? s.join('・') : '0'; }
  lines.push('直近30日：' + recentN + '件／操作 ' + fmt(recent.actor) + '／判定 ' + fmt(recent.outcome) + '／会員の理由 ' + fmt(recent.reason));
  lines.push('全期間：操作 ' + fmt(all.actor) + '／判定 ' + fmt(all.outcome) + '／会員の理由 ' + fmt(all.reason) + '／振替 ' + transfer);
  lines.push('ひとことが残っている行 ' + notesKept + '／識別子を空にした行 ' + idsPurged + (badTime ? '／時刻が読めない行 ' + badTime : ''));
  if (Object.keys(trReason).length) lines.push('トレーナーの理由（第2段）：' + fmt(trReason));
  return lines.join('\n');
}

// ============================================================
// 間違えた当日キャンセルを、オーナーが無料キャンセルに直す（設計24・2026-10-30）
//   当日キャンセルが書いた3か所を戻す：台帳（consumed→cancelled）／振替権（無効化）／B1の [消化] 予定（削除）。
//   D1 は書き込みの入口（edgeAfterWrite → lbDwEnqueue）がこの会員を作り直す＝無料キャンセルと同じ後始末。
//   ★戻さないもの：お客様・トレーナーへの LINE（送信済み）／トレーナーのカレンダー（同じ時間に受けるなら代行予約で取り直す）。
//   ★倒れる向き：直してよいか判定できなければ何も書かない。
// ============================================================
var LB_SDC_TAG = '|当日消化取消';
var LB_SDC_MSG = {
  FORBIDDEN:       'オーナーのみ操作できます。',
  NOT_FOUND:       '予約が見つかりません。',
  AMBIGUOUS:       '同じ予約IDの行が複数あり、特定できません。台帳を確認してください。',
  ALREADY:         'この予約はすでに無料キャンセルに直してあります。',
  STATE_MISMATCH:  '当日キャンセル（消化）の状態ではないため直せません。',
  BAD_DATE:        '予約日時を読めません。台帳を確認してください。',
  PAST_MONTH:      '先月以前の予約は直せません（精算と食い違うため）。',
  CLOSED_MONTH:    'この月は締め済みのため直せません。',
  CREDIT_MISMATCH: '振替権の行が別の会員と食い違っています。transfer_credits を確認してください。',
  TRANSFER_USED:   'この当日キャンセルで付いた振替権がすでに使われているため直せません。'
};
// 備考 'resId|…' の resId 部分
function _lbResIdOfNote(note) {
  var s = String(note == null ? '' : note), k = s.indexOf('|');
  return k < 0 ? s : s.slice(0, k);
}
// 直してよいか（純関数）。r＝台帳の行（0始まり）。isClosed(monthKey)→締めの記録があるか。
function _lbSdcVerdict(r, nowMs, isClosed) {
  var note = String(r[8] == null ? '' : r[8]), st = String(r[6] || '');
  var resId = _lbResIdOfNote(note);
  if (st === 'cancelled' && note.indexOf(resId + LB_SDC_TAG + '→無料取消') === 0) return 'ALREADY';
  if (!(st === 'consumed' && note === resId + LB_SDC_TAG)) return 'STATE_MISMATCH';
  var d = _lbParseResvDate(r[0]);
  if (!d) return 'BAD_DATE';
  var tz = SETTINGS.TIMEZONE;
  var mk = Utilities.formatDate(d, tz, 'yyyy-MM'), nowMk = Utilities.formatDate(new Date(nowMs), tz, 'yyyy-MM');
  if (mk < nowMk) return 'PAST_MONTH';
  if (isClosed(mk)) return 'CLOSED_MONTH';
  return 'OK';
}
function _lbSdcCreditRows() {
  var sh = _lbSheet(LB_TCREDIT_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues(), out = [];
  for (var i = 0; i < v.length; i++) {
    out.push({ cid: String(v[i][0] == null ? '' : v[i][0]), src: String(v[i][4] == null ? '' : v[i][4]), used: !!v[i][3], exp: v[i][2], row: i + 2 });
  }
  return out;
}
// B1 の [消化] 予定を1件だけ消す。消せたら 1／見つからない・候補が複数なら 0（消さない）。
//   13列目の B1 予定IDを優先（[消化] にしても ID は変わらない）。ID でも時刻・顧客名・[消化] を確かめる。
function _lbSdcDeleteConsumedEvent(r) {
  try {
    var cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
    var start = _lbParseResvDate(r[0]), name = String(r[1] || '');
    if (!cal || !start || !name) return 0;
    //   ★顧客名は完全一致（関門②）。部分一致だと「山田」の訂正で「山田太郎」の予定を消しうる。
    //     タイトルの形は '[消化] 種別_姓_顧客名様_line'（_lbReserveCoreImpl の capTitle を [消化] に置き換えたもの）。
    var want = _lbNormName(name);
    var match = function (ev) {
      var t = ev.getTitle();
      if (t.indexOf('[消化]') !== 0 || ev.getStartTime().getTime() !== start.getTime()) return false;
      var parts = t.replace(/^\[消化\]\s*/, '').split('_');
      return parts.length >= 3 && _lbNormName(parts.slice(2).join('_').replace(/_line$/, '')) === want;   // 顧客名の '_' を保つ（BookingRules の解析と同じ）
    };
    var id = String(r[12] == null ? '' : r[12]);
    if (id) {
      var ev = null;
      try { ev = cal.getEventById(id); } catch (e) { ev = null; }
      if (ev && match(ev)) { ev.deleteEvent(); return 1; }
    }
    var _sl = (typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, 'sdc') : 60;   // 設計92：台帳の長さ（null は60のまま＝開始の完全一致を match が見ている）
    var end = new Date(start.getTime() + ((_sl === 30 || _sl === 60 || _sl === 90) ? _sl : SETTINGS.SESSION_MINUTES) * 60000);
    var cands = cal.getEvents(start, end).filter(match);
    if (cands.length === 1) { cands[0].deleteEvent(); return 1; }
    return 0;
  } catch (e) {
    Logger.log('B1の[消化]予定を消せませんでした（台帳は訂正済み）: ' + e.message);
    return 0;
  }
}
// 一覧（オーナーのみ）：今月以降の当日キャンセル（消化）。顧客IDは返さない（画面に不要）。
function listSameDayCancels(lineUserId) {
  if (!_lbIsOwnerRole(getTrainerByLine(lineUserId))) return { success: false, code: 'FORBIDDEN', message: LB_SDC_MSG.FORBIDDEN };
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return { success: false, code: 'NO_SHEET', message: '予約の台帳が読めません。' };
  var last = sh.getLastRow();
  if (last < 2) return { success: true, items: [] };
  var v = sh.getRange(2, 1, last - 1, 11).getValues();
  var credits = _lbSdcCreditRows();
  var tz = SETTINGS.TIMEZONE, nowMk = Utilities.formatDate(new Date(), tz, 'yyyy-MM'), out = [];
  for (var i = 0; i < v.length; i++) {
    var r = v[i], note = String(r[8] == null ? '' : r[8]), resId = _lbResIdOfNote(note);
    if (String(r[6]) !== 'consumed' || note !== resId + LB_SDC_TAG) continue;
    var d = _lbParseResvDate(r[0]);
    if (!d || Utilities.formatDate(d, tz, 'yyyy-MM') < nowMk) continue;
    var cid = String(r[2] || ''), used = false;
    for (var c = 0; c < credits.length; c++) if (credits[c].src === resId && credits[c].cid === cid && credits[c].used) used = true;
    out.push({ reservationId: resId, dateLabel: _lbFmtResvLabel(r[0]), customerName: String(r[1] || ''),
               trainerName: String(r[5] || ''), transferUsed: used, _s: d.getTime() });
  }
  out.sort(function (a, b) { return b._s - a._s; });   // 新しい順
  out.forEach(function (o) { delete o._s; });
  return { success: true, items: out };
}
// 取り消しの本体（オーナーのみ）
function undoSameDayCancel(lineUserId, reservationId, opts) {
  var _tr = getTrainerByLine(lineUserId);
  if (!_lbIsOwnerRole(_tr)) return { success: false, code: 'FORBIDDEN', message: LB_SDC_MSG.FORBIDDEN };
  var _sdcOpId = opts && opts.opId;   // 設計105 S3：画面の op_id（無ければ GAS が作る）
  reservationId = String(reservationId || '').trim();
  if (!reservationId || reservationId.indexOf('|') >= 0) return { success: false, code: 'BAD_REQUEST', message: '予約IDがありません。' };
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return { success: false, code: 'NO_SHEET', message: '予約の台帳が読めません。' };
  var fail = function (code) { return { success: false, code: code, message: LB_SDC_MSG[code] || code }; };
  var _wl = _lbTakeWriteLock('undoSdc');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { return _lbWlBusy(); }
  var lock = _wl.lock;
  try {
    //   ★設計105 S3：モードを読む（ロックの後）
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var last = sh.getLastRow();
    if (last < 2) return fail('NOT_FOUND');
    var v = sh.getRange(2, 1, last - 1, 16).getValues();   // 設計92：16列目まで（振替の訂正の範囲）
    //   ★行は備考の resId 部分で探す（直した後も同じ行に当たる＝2回目は ALREADY になる）。重複は止める
    var hits = [];
    for (var i = 0; i < v.length; i++) if (_lbResIdOfNote(v[i][8]) === reservationId) hits.push(i);
    if (!hits.length) return fail('NOT_FOUND');
    if (hits.length > 1) return fail('AMBIGUOUS');
    var r = v[hits[0]], row = hits[0] + 2, cid = String(r[2] || '');
    //   認可の正本も通す（オーナーなら常に通る。顧客が名簿に見つからない＝判定できないときは止める）
    if (!_lbTrainerMaySeeCustomer(_tr, _lbCustOwnerOf(cid))) return fail('FORBIDDEN');
    var asheet = null;
    var verdict = _lbSdcVerdict(r, new Date().getTime(), function (mk) {
      if (!asheet) asheet = _lbAllocSheet();
      return !!_lbFindClosedManifest(asheet, mk);
    });
    if (verdict !== 'OK') return fail(verdict);
    //   振替権：同じ会員×同じ予約ID。同じIDで別の会員の行があれば止める。使われていたら止める
    var credits = _lbSdcCreditRows(), mine = [];
    for (var c = 0; c < credits.length; c++) {
      if (credits[c].src !== reservationId) continue;
      if (credits[c].cid !== cid) return fail('CREDIT_MISMATCH');
      if (credits[c].used) return fail('TRANSFER_USED');
      mine.push(credits[c]);
    }
    //   ★設計105 S3：d1 は Worker で確定してから書く（元に戻す補償はしない＝D1 が正本・失敗は拾い役へ）
    if (_rg.mode === 'd1') return _lbS3UndoSdc({ opId: _sdcOpId, cid: cid, reservationId: reservationId, row: row, r: r, sheet: sh, mine: mine, fail: fail });
    var tz = SETTINGS.TIMEZONE, now = new Date(), stamp = Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm');
    //   ① 振替権を無効化（行は消さない）：C列（期限）を1分前に・F列に履歴。C〜F を1行1回で書く（D・E はそのまま）。
    //     全ての読み手（予約の入口・残数の写し・声かけ）が「期限切れ＝使えない」と読む。
    //   ② 台帳を最後に確定する。②で失敗したら①を元の期限に戻す＝「無料キャンセルなのに振替権も使える」を残さない（関門②）
    var csh = mine.length ? _lbSheet(LB_TCREDIT_SHEET) : null, done = [];
    var past = Utilities.formatDate(new Date(now.getTime() - 60000), tz, 'yyyy/MM/dd HH:mm');
    var restore = function () {
      var bad = 0;
      for (var k = done.length - 1; k >= 0; k--) {
        try { csh.getRange(done[k].row, 3, 1, 4).setValues([[done[k].exp, done[k].used, done[k].src, '']]); }
        catch (e) { bad++; }
      }
      return bad;
    };
    try {
      for (var m = 0; m < mine.length; m++) {
        var cur = csh.getRange(mine[m].row, 3, 1, 4).getValues()[0];   // [expires, used, src, 履歴]
        var ex = cur[0], exS = (ex instanceof Date) ? Utilities.formatDate(ex, tz, 'yyyy/MM/dd HH:mm') : String(ex || '');
        csh.getRange(mine[m].row, 3, 1, 4).setValues([[past, cur[1], cur[2], '無効化 ' + stamp + '（オーナー訂正・元の期限 ' + exS + '）']]);
        done.push({ row: mine[m].row, exp: ex, used: cur[1], src: cur[2] });
      }
    } catch (e1) {
      var b1 = restore();
      Logger.log((b1 ? '⛔' : '⚠️') + ' [undoSameDayCancel] 振替権の無効化に失敗→' + (b1 ? '元に戻せない行あり（transfer_credits を確認）' : '元に戻した') + ': ' + e1.message);
      return { success: false, code: b1 ? 'PARTIAL' : 'WRITE_FAILED',
               message: b1 ? '振替権の書き込みが途中で失敗し、元に戻せませんでした。transfer_credits を確認してください。' : '書き込みに失敗しました。何も変えていません。もう一度お試しください。' };
    }
    try {
      //   payment_flag は当日キャンセルでも変えていないのでそのまま
      sh.getRange(row, 7, 1, 3).setValues([['cancelled', r[7], reservationId + LB_SDC_TAG + '→無料取消（オーナー訂正 ' + stamp + '）']]);
    } catch (e2) {
      var b2 = restore();
      Logger.log((b2 ? '⛔' : '⚠️') + ' [undoSameDayCancel] 台帳の書き込みに失敗→振替権を' + (b2 ? '元に戻せない行あり（transfer_credits を確認）' : '元に戻した') + ': ' + e2.message);
      return { success: false, code: b2 ? 'PARTIAL' : 'WRITE_FAILED',
               message: b2 ? '台帳の書き込みに失敗し、振替権を元に戻せませんでした。transfer_credits を確認してください。' : '書き込みに失敗しました。何も変えていません。もう一度お試しください。' };
    }
    //   ③ B1 の [消化] 予定（精算が読む）。消せなくても台帳は確定済み＝0を返して画面で知らせる
    var calendarDeleted = _lbSdcDeleteConsumedEvent(r);
    Logger.log('[undoSameDayCancel] 会員*' + cid.slice(-4) + ' 振替権無効化=' + done.length + ' カレンダー削除=' + calendarDeleted);
    return { success: true, customerId: cid, creditsRevoked: done.length, calendarDeleted: calendarDeleted };
  } finally {
    if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */
  }
}

// ============================================================
// 時間変更 — 同トレーナーの別時刻へ。新枠を先に確保し、成功したら旧を changed に。
//   前日17:00まで＝無料／以降＝1回消化。Lockは _lbReserveCore に委譲（ネスト回避）。
// ============================================================
//   opts.ownerFree（設計26）：オーナーが当日（前日17時以降）でも無料で変更する。専用の入口 line_ownerFreeChange からだけ付く。
//     記録・通知・戻り値も同じ値（free）で揃える＝「無料で通したのに当日消化と通知」を作らない（Codex 関門①）
function changeReservationLine(lineUserId, reservationId, newStartISO, opts) {
  reservationId = String(reservationId || '').trim();
  if (!reservationId || !newStartISO) return { success: false, code: 'BAD_REQUEST', message: '変更に必要な情報が不足しています。' };
  var rec = getCustomerByLine(lineUserId);
  _lbWpMark('member');   // 設計45：会員名簿の読み
  var _actorTrainerC = getTrainerByLine(lineUserId);   // トレーナーも操作可（管理ページ）＝会員verified必須の対象外。行単位で担当を再検証する。
  _lbWpMark('preTrainer');   // 2026-11-18：トレーナー名簿の読み（pre を分ける）
  var _ownerFreeReqC = !!(opts && opts.ownerFree === true);
  if (_ownerFreeReqC && !_lbIsOwnerRole(_actorTrainerC)) return { success: false, code: 'FORBIDDEN', message: 'オーナーのみ操作できます。' };
  if (!_actorTrainerC && (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified')) return { success: false, code: 'NOT_VERIFIED', message: '会員登録が必要です。' };
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return { success: false, code: 'NO_SHEET', message: '予約の台帳が読めません。恐れ入りますが担当トレーナーへご連絡ください。' };   // ★表が壊れているのを「すでに取り消されている」と見せない（2026-10-04）
  var last = sh.getLastRow();
  if (last < 2) return { success: false, code: 'NOT_FOUND', message: '予約が見つかりません。' };

  // 旧予約を検索・事前検証（本人/担当・振替不可・過去不可等）。confirmedの最終判定は後段のLock内で再検証する。
  //   ★col15(attendee_count)まで読む：ペアの来店人数を変更後の新枠へ引き継ぐ（落とすと2名→1名に巻き戻る）。
  var values = sh.getRange(2, 1, last - 1, Math.max(11, sh.getLastColumn())).getValues();
  // H-2：旧形式resIdの重複で別行を掴むのを防ぐ。完全一致が2件以上なら fail-closed。
  var _mc = 0; for (var _m = 0; _m < values.length; _m++) if (String(values[_m][8]) === reservationId) _mc++;
  if (_mc > 1) return { success: false, code: 'AMBIGUOUS_RESERVATION_ID', message: '予約の特定ができません。恐れ入りますが担当トレーナーへご連絡ください。' };
  var row = -1, r = null;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][8]) === reservationId) { row = i + 2; r = values[i]; break; }
  }
  if (!r) return { success: false, code: 'NOT_FOUND', message: '予約が見つかりません。' };
  _lbWpMark('preLedger');   // 2026-11-18：台帳の読みと検索
  // 本人（顧客）または担当トレーナーのみ操作可（トレーナー管理ページ対応）
  //   ★認可の直前に名簿を読み直す（1回目は台帳を読む前）。1回にまとめると、その間に無効化・担当変更された
  //     スタッフを古い権限で通しうる（2026-11-18 関門② Codex 指摘で1回化を取り下げ）。速さより権限の新しさを取る
  var _actorTr = getTrainerByLine(lineUserId);
  var _isOwner = String(r[3]) === String(lineUserId);
  var _isTrainer = _actorTr && String(r[4]) === String(_actorTr.trainerId);
  if (!_isOwner && !_isTrainer && !_lbIsOwnerRole(_actorTr)) return { success: false, code: 'FORBIDDEN', message: 'この予約は操作できません。' };   // オーナーは全予約を操作可
  if (_ownerFreeReqC && !_lbTrainerMaySeeCustomer(_actorTr, _lbCustOwnerOf(String(r[2] || '')))) return { success: false, code: 'FORBIDDEN', message: 'この予約は操作できません。' };   // ★設計26：認可の正本も通す
  if (String(r[6]) !== 'confirmed') return { success: false, code: 'ALREADY', message: 'この予約は既に取消・変更済みです。' };
  if (String(r[9]) === 'transfer') return { success: false, code: 'NO_TRANSFER_CHANGE', message: '振替セッションは変更できません。キャンセルのうえ、改めてお申し込みください。' };   // 要望1：振替の振替禁止
  var oldStart = _lbParseResvDate(r[0]);
  if (!oldStart) return { success: false, code: 'SERVER_ERROR', message: '予約日時を解釈できません。' };
  if (oldStart.getTime() < new Date().getTime()) return { success: false, code: 'PAST', message: '過ぎた予約は変更できません。' };

  var _freeWinC = _lbIsFreeCancelWindow(oldStart);
  var _ownerAppliedC = _ownerFreeReqC && !_freeWinC;
  var free = _freeWinC || _ownerAppliedC;
  // 当日（前日17時以降）の変更は不可 → キャンセル(1消化)＋振替(5,500円)に統一（オーナー運用・二重防御）
  if (!free) return { success: false, code: 'SAME_DAY', message: '当日の変更はできません。キャンセルのうえ振替セッションをお申し込みください。' };
  var customerName = String(r[1]);
  var trainer = _lbTrainerById(String(r[4]));
  _lbWpMark('pre');

  var _chType = _lbContractTypeOf(customerName);   // 予約の作成と通知の終了時刻で同じ値を使う（ロックの外で読む）
  _lbWpMark('preType');   // 2026-11-18：契約種別の読み（契約表）
  // 変更全体を単一Lockで原子化（並行二重変更を防ぐ・C3）。_lbReserveCore は hasLock を見て再取得しない。
  var _wl = _lbTakeWriteLock('change');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { _lbWpMark('lock'); return _lbWlBusy(); }
  var lock = _wl.lock;
  _lbWpMark('lock');
  var made;
  try {
    //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    // Lock内で旧行の現在statusを再検証（TOCTOU：別の変更/キャンセルが先行していれば中止）
    if (String(sh.getRange(row, 7).getValue()) !== 'confirmed') return { success: false, code: 'ALREADY', message: 'この予約は既に取消・変更済みです。' };
    // 旧行を先に changed（＝残数判定から除外＋二重confirmed防止）。以降 core コミット前の失敗は confirmed へ補償。
    sh.getRange(row, 7).setValue('changed');
    try { SpreadsheetApp.flush(); } catch (eF) { sh.getRange(row, 7).setValue('confirmed'); return { success: false, code: 'SERVER_ERROR', message: eF.message }; }
    _lbWpMark('sheet');
    try {
      made = _lbReserveCore(
        //   ★suppressNotify（2026-10-13・設計17）：それまで変更のたびに「ご予約を承りました」【新規予約】も送られ、
        //     「変更しました」と合わせて**1回の変更で4通**届いていた。通知は下の「変更」2通だけにする
        { customerId: String(r[2]), customerName: customerName, lineUserId: String(r[3]), contractType: _chType, suppressNotify: true,
          //   ★連続ルールは「自分の予約を自分で変える」ときだけ（設計18 §3-6）。トレーナーが他人の予約を変えるときは当てない
          consecRule: (String(r[3]) === String(lineUserId)),
          enforceHorizon: (String(r[3]) === String(lineUserId)) },   // ★本人が自分の予約を変えるときだけ（設計25）。トレーナーが他人の予約を変えるときは付けない
        { trainerId: String(r[4]), startISO: newStartISO, excludeStartISO: oldStart.toISOString(),
          // 変更は「日時だけ」が不変条件。会計属性（来店人数・消化先）は旧行から復元して持ち越す。
          //   packKindを渡さないと月額＋ペア併存会員の「ペア1名」予約が変更で月額/通常packへ変質する。
          attendeeCount: ((r[14] === '' || r[14] == null) ? 1 : Number(r[14])),
          packKind: (String(r[13] || '').indexOf('ペア') >= 0 ? 'pair' : 'normal'),
          wsOldRid: String(reservationId || ''),   // 問題2：自分の旧予定を空き判定から除外／設計54：変更前の予約ID（比べるときに Worker が外す）
          //   設計105 S3：d1 は旧→changed と新→booked を Worker の1つの op（change）で確定する（ledger では使わない）
          s3Change: _rg.mode === 'd1' ? { opId: opts && opts.opId, reservationId: reservationId, expectStart: oldStart.getTime(), outcome: _ownerAppliedC ? 'owner_free' : 'free',
            actor: (_isOwner && !_ownerFreeReqC) ? 'customer' : (_lbIsOwnerRole(_actorTr) ? 'owner' : 'trainer') } : undefined },
        'change'
      );
    } catch (eC) { sh.getRange(row, 7).setValue('confirmed'); return { success: false, code: 'SERVER_ERROR', message: eC.message }; }  // core例外＝新行未コミット→旧復活
    //   ★d1 で確定の後に分からなくなった（_s3Pending）：D1 の旧は changed のまま＝台帳の旧も changed のまま（戻すと旧と新が二重に見える・関門② 重）。
    //     拾い役が commit なら旧の後始末を当て、void なら旧を confirmed に戻す
    if (!made.success && made._s3Pending) {
      delete made._s3Pending;
      return made;
    }
    if (!made.success) { sh.getRange(row, 7).setValue('confirmed'); return made; }   // 新行未コミット→旧復活（残数中立）
    //   ★d1：新の予定・台帳・commit は済み。旧の予定・備考は Worker の値で（失敗は拾い役へ・変更は成立）
    if (made._s3) {
      _lbS3ChangeOld(made._s3, { reservationId: reservationId, customerName: customerName, trainer: trainer, oldStart: oldStart, sheet: sh, rowNo: row,
        lenMin: ((typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, 'change_old') : undefined) });
      _ownerAppliedC = made._s3.outcome === 'owner_free';
      delete made._s3;
    } else {
    // ここで新枠はコミット済み。以降の失敗は旧を changed のまま維持＝残数二重計上なし（旧カレンダー残置は再照合で回収）。
    //   新枠(made)のカレンダー予定を削除対象から除外する。渡さないと「10時→10時半」のような
    //   近接時刻への変更で、作ったばかりの新枠を旧枠の削除が巻き込む。
    try {
      _lbDeleteReservationEvents(customerName, trainer, oldStart,
        { eventIds: [made.calendarEventId, made.trainerEventId], startMs: new Date(newStartISO).getTime() },
        ((typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, 'change_old') : undefined));   // 設計92：古い側の長さは台帳の16列目
    } catch (eD) { Logger.log('旧予定削除失敗（予約変更は確定済み）: ' + eD.message); }
    _lbWpMark('cal');
    try { sh.getRange(row, 9).setValue(reservationId + '|→' + made.reservationId + (_ownerAppliedC ? '|無料変更（オーナー権限 ' + Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm') + '）' : (free ? '|無料変更' : '|当日消化変更'))); } catch (eN) {}
    }
  } finally {
    if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */
    _lbWpMark('sheet');
  }

  //   ★設計45b：旧い予約の確定の通知がまだ待ちにあれば捨てる（変更の通知に終了時刻・場所まで載る＝確定の通知は要らない）
  try { _lbNotifyDeferFlushRes(reservationId); } catch (eF) {}
  var _cl = _lbMemberLang(String(r[3]));
  var _chCtx = { resId: String(made.reservationId || ''), oldResId: String(reservationId), customerId: String(r[2]), startMs: new Date(newStartISO).getTime() };
  //   ★変更の通知だけで足りるように補う（2026-10-13・関門③）。
  //     それまでは「ご予約を承りました」【新規予約】も一緒に届いていて、終了時刻・場所・無料キャンセル・
  //     トレーナー向けの残数はそちらにしか無かった。二重通知を止めたので、ここに載せる。
  var _newStart = new Date(newStartISO);
  //   設計92：終了時刻と体験の判定は _lbReserveCore の返り値（押さえた長さ・kind）から作る。_chType（今日の契約）から長さを出さない
  //     （月初をまたぐ変更で、台帳・カレンダーは30分なのに通知が60分になるのを防ぐ・I-LIGHT4）
  var _chMins = (made.sessionMin === 30 || made.sessionMin === 60 || made.sessionMin === 90) ? made.sessionMin : SETTINGS.SESSION_MINUTES;
  var _newEndHm = Utilities.formatDate(new Date(_lbShownEndMs(_newStart.getTime() + _chMins * 60000, made.isTrial === true, _newStart.getTime())), SETTINGS.TIMEZONE, 'HH:mm');   // 設計86：見せる終了（体験は開始＋75分・設計92）
  _lbPush(String(r[3]), _lbSt(_cl, 'push_changed', { old: _lbFmtResvLabel(r[0], _cl), new: _lbFmtResvLabel(_newStart, _cl) + '〜' + _newEndHm, trainer: (trainer ? _lbTrainerNameLang(trainer.id, trainer.name, _cl) : '') }) +
    '\n' + _lbSt(_cl, 'rem_place') + _lbSt(_cl, 'gym_name') + '\n' + _lbSt(_cl, 'rem_free_cancel') +
    (_ownerAppliedC ? _lbSt(_cl, 'push_change_owner_free') : (free ? '' : _lbSt(_cl, 'push_change_penalty'))), 'change_customer', _chCtx);
  _lbWpMark('notify');
  if (trainer) {
    var trId = getTrainerLineId(trainer.id);
    if (trId) {
      //   ★残数の文を先に作る（設計43 A：計算の時間を remain に数える）。以前も _lbPush の引数として呼ぶ前に評価していた＝順序は同じ
      //   ★2026-11-18：芯（_lbBuildHome）は中で remain に、文を組む残りを remainText に数える
      var _chRemainText = _lbTrainerRemainText(String(r[2]), customerName, _newStart, 'remain');
      _lbWpMark('remainText');
      _lbPush(trId, '【予約変更】' + customerName + '様\n変更前：' + _lbFmtResvLabel(r[0]) + '\n変更後：' + _lbFmtResvLabel(_newStart) + '〜' + _newEndHm
        + (_ownerAppliedC ? '\n（当日の無料変更・オーナー権限）' : '')
        + _chRemainText, 'change_trainer', _chCtx);
    }
    _lbWpMark('notify');
  }

  //   ★取消と同じ理由で会員IDを返す（2026-10-08）。
  //     トレーナーが変更したときに会員が特定できず、D1の引当が更新されない。
  //   ★氏名は返さない（取消と同じ理由）
  return { success: true, penalty: !free, ownerFree: _ownerAppliedC, newReservationId: made.reservationId,
           customerId: String(r[2] || '') };
}

// ============================================================
// 設計82（2026-12-10）：予約の担当だけを替える（日時・残数・予約ID・session_id は変えない）REASSIGN_BEGIN
//   ★書く順番：新しい担当のカレンダーに作る → 台帳 E・F列 → B1 の題（請求が読む） → 元の担当の予定を消す（I-RA3）。
//     B1 の題を書けなければ台帳を戻し、戻せたときだけ新しい予定を消す＝「台帳は新しい担当・新しい担当のカレンダーに予定なし」を作らない
//   ★予定の特定はロックの中で（開始が一致・✅／[RESERVED] の形・顧客名・_line・説明欄の customer_id が一致・タグがあれば予約ID と一致）。
//     1件に決まらなければ何も書かない（I-RA5）
//   ★お客様へは送らない。新しい担当と元の担当の両方へ（決定0254 Q1）。残数の文は付けない（I47）。送るのはロックを放した後（I19）
//   ★記録（booking_metrics）は REASSIGN_<結果> と所要 ms・warn・操作者の種類だけ（氏名・LINE ID・予約ID を書かない）
//   ★設計82 §14（2026-12-17・関門②③の中4件）：
//     ・知らせは宛先ごとに送れたかを見る（LINE ID が空・引けない・送れない＝送れなかった）。送れなかった宛先は warn と
//       NOTIFY_FAIL_<理由>（用途 reassign_new／reassign_old）に残す＝日次点検の notify_fail に出る。宛先ごとに _lbPush は最大1回（送り直さない）
//     ・元の担当の予定を消せなかった（old_event_left）・B1 の説明欄を書けなかった（b1_desc_not_updated）は、ロックの中で
//       直し直しの記録 LB_REASSIGN_FIX に積み、日次点検の段「担当替え」が書き込みのロックの中で照合して直す（lbReassignDailyCheck）。
//       照合が合わなければ消さない・書かない（オーナーへ＝reassign_fix_owner）
//     ・B1 は題と説明欄を書いた後に読み直して確かめる。題が違えば今どおり台帳を戻す（請求は題を読む）
// ============================================================
var LB_REASSIGN = { PROP: 'LB_REASSIGN', LOG_CH: 'reassign', TAG: 'lbResId', ID_RE: /^[LW]\d{14}_/ };   // W＝設計105 S3 の Worker が作った予約（同じくシステムが作った行）
function _lbReassignMode() {
  try { var v = String(PropertiesService.getScriptProperties().getProperty(LB_REASSIGN.PROP) || ''); return (v === 'owner' || v === 'on') ? v : 'off'; }
  catch (e) { return 'off'; }
}
//   エディタで押す（画面から Script Property を足さない・off は値を消す・MODEL §7）
function _lbReassignSet(v) {
  var p = PropertiesService.getScriptProperties(), before = _lbReassignMode();
  if (v === 'off') p.deleteProperty(LB_REASSIGN.PROP); else p.setProperty(LB_REASSIGN.PROP, v);
  var msg = 'LB_REASSIGN: ' + before + ' → ' + _lbReassignMode();
  Logger.log(msg);
  return msg;
}
function lbReassignSetOwner() { return _lbReassignSet('owner'); }
function lbReassignSetOn() { return _lbReassignSet('on'); }
function lbReassignSetOff() { return _lbReassignSet('off'); }

function _lbRaTitle(ev) { var t = ''; try { t = String(ev.getTitle() || ''); } catch (e) { t = ''; } return t.replace(/^\[TEST\] /, ''); }
function _lbRaDesc(ev) { try { return String(ev.getDescription() || ''); } catch (e) { return null; } }
function _lbRaHasCid(desc, cid) {
  if (desc == null || !cid) return false;
  return String(desc).split('\n').some(function (l) { return String(l).replace(/^\s+|\s+$/g, '') === 'customer_id：' + cid; });
}
function _lbRaStartMs(ev) { try { return ev.getStartTime().getTime(); } catch (e) { return NaN; } }
function _lbRaTag(ev) { try { return String(ev.getTag(LB_REASSIGN.TAG) || ''); } catch (e) { return ''; } }
//   元の担当のカレンダーの予約本体か（_lbReserveCoreImpl の tEv と同じ形）
function _lbRaIsTrainerEv(ev, startMs, rid, cid, name) {
  var t = _lbRaTitle(ev);
  if (t.indexOf('✅') !== 0 || t.indexOf('[消化]') >= 0 || t.indexOf(name) < 0 || !/_line$/.test(t)) return false;
  if (_lbRaStartMs(ev) !== startMs) return false;
  if (!_lbRaHasCid(_lbRaDesc(ev), cid)) return false;
  var tag = _lbRaTag(ev);
  return !tag || tag === rid;
}
//   B1 の予約か（capTitle の形 `[RESERVED] <種別>_<担当の姓>_<名前>様_line`）。合えば種別を返す・合わなければ ''
function _lbRaB1Kind(ev, startMs, cid, name, oldLast) {
  var t = _lbRaTitle(ev);
  var m = t.match(/^\[RESERVED\] ([^_]+)_([^_]+)_/);
  if (!m || m[2] !== oldLast || t.indexOf(name) < 0 || !/_line$/.test(t)) return '';
  if (_lbRaStartMs(ev) !== startMs) return '';
  if (!_lbRaHasCid(_lbRaDesc(ev), cid)) return '';
  return m[1];
}
function _lbRaSetTanto(desc, newName) {
  var d = String(desc || '');
  return /^担当：.*$/m.test(d) ? d.replace(/^担当：.*$/m, '担当：' + newName) : ('担当：' + newName + (d ? '\n' + d : ''));
}
//   説明欄に「担当：<名前>」の行があるか（§14 の読み直し）
function _lbRaHasTanto(desc, name) {
  if (desc == null || !name) return false;
  return String(desc).split('\n').some(function (l) { return String(l).replace(/^\s+|\s+$/g, '') === '担当：' + name; });
}
//   §14：1人の担当へ1回だけ送る（送り直さない＝宛先ごとに最大1回）。送れたら true
//     LINE ID が空・引けない → NOTIFY_FAIL_NO_LINE_ID／NOTIFY_FAIL_LOOKUP_FAIL（_lbPush の失敗と同じ数え方・用途は purpose）
function _lbRaNotify(trainerId, text, purpose, ctx) {
  var to = '';
  try { to = String(getTrainerLineId(trainerId) || ''); }
  catch (eL) { try { _lbLogNotifyFail('LOOKUP_FAIL', purpose, ''); } catch (e1) {} return false; }
  if (!to) { try { _lbLogNotifyFail('NO_LINE_ID', purpose, ''); } catch (e2) {} return false; }
  try { return _lbPush(to, text, purpose, ctx) === true; }
  catch (eP) { try { _lbLogNotifyFail('EXCEPTION', purpose, ''); } catch (e3) {} return false; }
}

//   ---- §14 直し直しの記録（Script Property LB_REASSIGN_FIX・コードが書く・画面から足さない）----
//     1件＝{ k:'old'|'b1d', rid, nt:新しい担当, ot:元の担当, s:開始 ms, ev:予定の ID, tg:元の予定の印（lbResId）, at, st:'open'|'owner', why }
//     ★氏名・顧客ID・LINE ID を入れない（照合のときに台帳から読む）。書くのは書き込みのロックの中だけ（担当替え・日次の直し）
var LB_RA_FIX = { PROP: 'LB_REASSIGN_FIX', MAX: 30, MAX_BYTES: 8000, KEEP_MS: 86400000 };
//   読めない・壊れていれば null（上書きしない＝積めなかったことにする）
function _lbRaFixRead() {
  var raw = '';
  try { raw = String(PropertiesService.getScriptProperties().getProperty(LB_RA_FIX.PROP) || ''); } catch (e) { return null; }
  if (!raw) return [];
  try { var a = JSON.parse(raw); return Object.prototype.toString.call(a) === '[object Array]' ? a : null; } catch (e2) { return null; }
}
function _lbRaFixWrite(list) {
  var p = PropertiesService.getScriptProperties();
  if (!list.length) { p.deleteProperty(LB_RA_FIX.PROP); return true; }
  var str = JSON.stringify(list);
  if (unescape(encodeURIComponent(str)).length > LB_RA_FIX.MAX_BYTES) return false;
  p.setProperty(LB_RA_FIX.PROP, str);
  return true;
}
//   積めたら true。上限・壊れた記録・例外は false（呼ぶ側が fix_not_recorded を数える）
function _lbRaFixAdd(entry) {
  try {
    var list = _lbRaFixRead();
    if (list === null || list.length >= LB_RA_FIX.MAX) return false;
    list.push(entry);
    return _lbRaFixWrite(list);
  } catch (e) { return false; }
}
//   エディタで押す：オーナーが確かめ終えた記録を消す（引数なし＝全部）
//   ★関門②：担当替え・日次の直しと同じ書き込みのロックを取る（読みと削除を同じロックの中に＝消している間に積まれた記録を一緒に消さない）。取れなければ消さずに BUSY
function lbReassignFixClear() {
  var _wl = _lbTakeWriteLock('reassign');
  if (!_wl.got) { Logger.log('LB_REASSIGN_FIX: 混んでいるため消しませんでした（BUSY）。少し待って押し直してください'); return 'BUSY'; }
  var lock = _wl.lock;
  try {
    var before = _lbRaFixRead();
    PropertiesService.getScriptProperties().deleteProperty(LB_RA_FIX.PROP);
    var msg = 'LB_REASSIGN_FIX: ' + (before === null ? '壊れていた記録' : before.length + '件') + 'を消しました';
    Logger.log(msg);
    return msg;
  } finally { if (_wl.owned) lock.releaseLock(); }
}

//   関門②（合わせた差分・2026-12-21）：題を書いた後に失敗したら題も元へ戻す。元の題に戻ったと読み直せたときだけ true
function _lbRaRestoreTitle(b1, raw) {
  try {
    if (String(b1.getTitle()) === raw) return true;
    b1.setTitle(raw);
    return String(b1.getTitle()) === raw;
  } catch (e) { return false; }
}
function _lbRaNg(code, message, extra) { var o = { success: false, code: code, message: message }; if (extra) for (var k in extra) o[k] = extra[k]; return o; }

function reassignReservationTrainer(lineUserId, reservationId, newTrainerId, expectTrainerId, opts) {
  var t0 = Date.now();
  var rid = String(reservationId == null ? '' : reservationId).trim(), hid = String((opts && opts.holdEventId) == null ? '' : opts.holdEventId).trim();
  var nid = String(newTrainerId == null ? '' : newTrainerId).trim(), eid = String(expectTrainerId == null ? '' : expectTrainerId).trim();
  //   改訂2（2026-12-20）：未登録客の枠（admin_hold・台帳に行が無い）は B1 の予定 ID（holdEventId）で指す。予約 ID と両方は受けない
  var res = (rid && hid) ? _lbRaNg('BAD_REQUEST', '担当の変更に必要な情報が不足しています。')
    : hid ? _lbReassignHoldCore(lineUserId, hid, nid, eid)
    : _lbReassignCore(lineUserId, rid, nid, eid, opts);
  var by = res._by || ''; delete res._by;
  try {
    _lbLogOutcome('REASSIGN_' + (res.success ? 'OK' : String(res.code || 'OTHER')), LB_REASSIGN.LOG_CH,
      'ms=' + (Date.now() - t0) + (by ? ';by=' + by : '') + (hid ? ';kind=hold' : '') + ((res.warn && res.warn.length) ? ';warn=' + res.warn.join(',') : ''));
  } catch (eL) {}
  return res;
}

function _lbReassignCore(lineUserId, rid, newId, expectId, opts) {
  if (!rid || !newId || !expectId) return _lbRaNg('BAD_REQUEST', '担当の変更に必要な情報が不足しています。');
  var actor0 = getTrainerByLine(lineUserId);
  _lbWpMark('preTrainer');
  if (!actor0) return _lbRaNg('FORBIDDEN', 'トレーナーのみ操作できます。');
  var mode = _lbReassignMode();
  if (mode === 'off') return _lbRaNg('NOT_LIVE', 'この機能はまだ使えません。');
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return _lbRaNg('NO_SHEET', '予約の台帳が読めません。');
  var last = sh.getLastRow();
  if (last < 2) return _lbRaNg('NOT_FOUND', '予約が見つかりません。');
  var values = sh.getRange(2, 1, last - 1, Math.max(15, sh.getLastColumn())).getValues();
  var row = -1, r = null, n = 0;
  for (var i = 0; i < values.length; i++) if (String(values[i][8]) === rid) { n++; if (!r) { r = values[i]; row = i + 2; } }
  if (n > 1) return _lbRaNg('AMBIGUOUS_RESERVATION_ID', '予約の特定ができません。');
  if (!r) return _lbRaNg('NOT_FOUND', '予約が見つかりません。');
  _lbWpMark('preLedger');
  //   ★認可の直前に名簿を読み直す（changeReservationLine と同じ・2026-11-18 関門②）。認可は台帳の行の担当と名簿だけで決める（I-RA4）
  var actor = getTrainerByLine(lineUserId);
  if (!actor) return _lbRaNg('FORBIDDEN', 'トレーナーのみ操作できます。');
  var isOwner = _lbIsOwnerRole(actor);
  if (mode === 'owner' && !isOwner) return _lbRaNg('NOT_LIVE', 'この機能はまだ使えません。');
  if (!isOwner && String(r[4]) !== String(actor.trainerId)) return _lbRaNg('FORBIDDEN', 'この予約の担当を替えられるのは、今の担当とオーナーだけです。');
  if (String(r[6]) !== 'confirmed') return _lbRaNg('ALREADY', 'この予約は既に取消・変更済みです。');
  if (String(r[4]) !== expectId) return _lbRaNg('CHANGED', '予約の担当が変わっています。一覧を読み直してください。');
  if (newId === String(r[4])) return _lbRaNg('SAME_TRAINER', '今と同じ担当です。');
  var newTr = _lbTrainerById(newId), oldTr = _lbTrainerById(String(r[4]));
  if (!newTr) return _lbRaNg('BAD_REQUEST', '選んだトレーナーが見つかりません。');
  var start = _lbParseResvDate(r[0]);
  if (!start) return _lbRaNg('SERVER_ERROR', '予約日時を解釈できません。');
  var startMs = start.getTime();
  if (startMs <= Date.now()) return _lbRaNg('PAST', '始まった予約・過ぎた予約は担当を替えられません。');
  var cid = String(r[2] || ''), name = String(r[1] || ''), ch = String(r[9] || '');
  //   ★対象外（決定0254 Q4・Q5）：システムが作っていない行（ID が L で始まらない・カレンダーの取り込み・手の紐付け）・レンタル・顧客が分からない行
  if (!oldTr || !cid || !name || !LB_REASSIGN.ID_RE.test(rid) || ch === 'calendar_sync' || ch === 'manual_link' || String(r[13] || '') === 'レンタル') {
    return _lbRaNg('NOT_SUPPORTED', 'この予約は担当を替えられません。');
  }
  var by = isOwner ? 'owner' : 'trainer';
  _lbWpMark('pre');

  var _wl = _lbTakeWriteLock('reassign');   // 設計47：取れなければ何も書かずに BUSY（I-RA2）
  if (!_wl.got) { _lbWpMark('lock'); return _lbWlBusy(); }
  var lock = _wl.lock;
  _lbWpMark('lock');
  var warn = [], label = '';
  try {
    //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    //   ロックの中で台帳の行を読み直す（TOCTOU：取消・変更・当日消化・別の端末の付け替え）
    var cur = sh.getRange(row, 1, 1, 15).getValues()[0];
    if (String(cur[8]) !== rid) return _lbRaNg('CHANGED', '予約が変わっています。一覧を読み直してください。', { _by: by });
    if (String(cur[6]) !== 'confirmed') return _lbRaNg('ALREADY', 'この予約は既に取消・変更済みです。', { _by: by });
    if (String(cur[4]) !== expectId) return _lbRaNg('CHANGED', '予約の担当が変わっています。一覧を読み直してください。', { _by: by });
    var curStart = _lbParseResvDate(cur[0]);
    if (!curStart || curStart.getTime() !== startMs) return _lbRaNg('CHANGED', '予約が変わっています。一覧を読み直してください。', { _by: by });
    //   ★§14：ロックを待つ間に始まった予約も替えない（Q9 開始前だけ＝過ぎた予約は請求の締め〔前月〕と交わらない）
    if (startMs <= Date.now()) return _lbRaNg('PAST', '始まった予約・過ぎた予約は担当を替えられません。', { _by: by });

    //   元の担当の予定を1件に決める（I-RA5・ロックの中）
    var oldEv = null;
    try {
      var oldCal = CalendarApp.getCalendarById(oldTr.email);
      if (oldCal) {
        var oc = oldCal.getEvents(new Date(startMs), new Date(startMs + 60000)).filter(function (ev) { return _lbRaIsTrainerEv(ev, startMs, rid, cid, name); });
        if (oc.length === 1) oldEv = oc[0];
      }
    } catch (eO) { oldEv = null; }
    if (!oldEv) return _lbRaNg('TRAINER_EVENT_UNCLEAR', 'カレンダーの予定を特定できないため、担当を替えられません。', { _by: by });
    var endMs = 0; try { endMs = oldEv.getEndTime().getTime(); } catch (eE) { endMs = 0; }
    if (!(endMs > startMs)) return _lbRaNg('TRAINER_EVENT_UNCLEAR', 'カレンダーの予定を特定できないため、担当を替えられません。', { _by: by });
    var end = new Date(endMs);   // ★体験は90分＝元の予定の終わりで確かめる（60分と決め打ちしない）
    var oldEvId = ''; try { oldEvId = String(oldEv.getId() || ''); } catch (eOi) { oldEvId = ''; }

    //   B1 の予定を1件に決める（請求が題の担当の姓を読む＝書き換えられない行は替えない）
    var oldLast = String(oldTr.name).split(' ')[0], newLast = String(newTr.name).split(' ')[0];
    var b1 = null, b1Kind = '';
    try {
      var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
      if (calB1) {
        //   ★関門②：列13 の ID があっても同じ開始の候補を全部数え、ちょうど1件のときだけ使う（ID があればその1件が同じ ID であること）
        var b1Id = String(cur[12] || '');
        var bc = calB1.getEvents(new Date(startMs), new Date(startMs + 60000)).filter(function (ev) { return !!_lbRaB1Kind(ev, startMs, cid, name, oldLast); });
        if (bc.length === 1) {
          var bcId = ''; try { bcId = String(bc[0].getId()); } catch (eI) { bcId = ''; }
          if (!b1Id || bcId === b1Id) { b1 = bc[0]; b1Kind = _lbRaB1Kind(b1, startMs, cid, name, oldLast); }
        }
      }
    } catch (eB2) { b1 = null; }
    if (!b1) return _lbRaNg('B1_EVENT_UNCLEAR', '施設の予定を特定できないため、担当を替えられません。', { _by: by });
    if (b1Kind === 'レンタル') return _lbRaNg('NOT_SUPPORTED', 'この予約は担当を替えられません。', { _by: by });
    _lbWpMark('calread');

    //   ★設計105 §4-1：d1 は Worker で担当を替えてから、新しい担当の空きを読む（NG は void）・書く（_lbS3Reassign）
    if (_rg.mode === 'd1') {
      var _ra = _lbS3Reassign({ opId: opts && opts.opId, actor: by, cid: cid, rid: rid, start: start, end: end, oldTr: oldTr, newTr: newTr,
        oldEv: oldEv, b1: b1, b1Kind: b1Kind, oldLast: oldLast, newLast: newLast, sh: sh, row: row, actorName: String(actor.name || '') });
      if (!_ra.ok) { _ra.res._by = by; return _ra.res; }
      warn = _ra.warn;
    } else {   // ▼ledger（今のまま）

    //   新しい担当の空き（シフト内かつ埋まりなし・1F が on なら 1F も）。読めなければ「空いている」と言わない
    var newCal = null;
    try { newCal = CalendarApp.getCalendarById(newTr.email); } catch (eN) { newCal = null; }
    if (!newCal) return _lbRaNg('SLOT_CHECK_UNAVAILABLE', '空き状況を確認できませんでした。時間をおいて再度お試しください。', { _by: by });
    var avail;
    try { avail = _lbCheckTrainerAvailable(newTr, start, end, null); }
    catch (eA) { return _lbRaNg('SLOT_CHECK_UNAVAILABLE', '空き状況を確認できませんでした。時間をおいて再度お試しください。', { _by: by }); }
    if (!avail) return _lbRaNg('SLOT_TAKEN', newTr.name + 'さんはこの時間に入れません（シフト外か別の予約）。', { _by: by });
    if (_lb1FBlockEnabled()) {
      var f1 = _lb1FTrainerBusy(start, end);
      if (!f1.ok) return _lbRaNg('SLOT_CHECK_UNAVAILABLE', '空き状況を確認できませんでした。時間をおいて再度お試しください。', { _by: by });
      if (_lbOverlapsBusy(f1.trainerBusy[newTr.id] || [], startMs, endMs, null, '') || _lbOverlapsBusy(f1.blockAll, startMs, endMs, null, '')) {
        return _lbRaNg('SLOT_TAKEN', newTr.name + 'さんはこの時間に入れません（シフト外か別の予約）。', { _by: by });
      }
    }
    _lbWpMark('calread');

    //   ① 新しい担当のカレンダーに作る（題・時間は元の予定のまま・説明欄の担当だけ替える）
    var newEv;
    try {
      var rawTitle = ''; try { rawTitle = String(oldEv.getTitle()); } catch (eT) { rawTitle = ''; }
      newEv = newCal.createEvent(rawTitle, start, end, { description: _lbRaSetTanto(_lbRaDesc(oldEv), newTr.name) });
    } catch (eC) { return _lbRaNg('SERVER_ERROR', '担当を替えられませんでした。何も変えていません。', { _by: by }); }
    var oldTag = _lbRaTag(oldEv);
    if (oldTag) { try { newEv.setTag(LB_REASSIGN.TAG, oldTag); } catch (eTg) { warn.push('tag_not_copied'); } }
    _lbWpMark('cal');
    function dropNew() { try { newEv.deleteEvent(); return true; } catch (eD) { warn.push('orphan_new'); return false; } }

    //   ② 台帳の E・F列を1回で（他の列は触らない＝I-RA1）
    try { sh.getRange(row, 5, 1, 2).setValues([[newTr.id, newTr.name]]); SpreadsheetApp.flush(); }
    catch (eS) { dropNew(); return _lbRaNg('SERVER_ERROR', '担当を替えられませんでした。何も変えていません。', { _by: by, warn: warn }); }
    _lbWpMark('sheet');

    //   ③ B1 の題の担当の姓（請求が読む）。書けなければ台帳を戻し、戻せたときだけ新しい予定を消す
    var b1Raw = ''; try { b1Raw = String(b1.getTitle()); } catch (eR) { b1Raw = ''; }
    var head = '[RESERVED] ' + b1Kind + '_' + oldLast + '_';
    var b1IdNow = ''; try { b1IdNow = String(b1.getId() || ''); } catch (eBi) { b1IdNow = ''; }
    try {
      if (b1Raw.indexOf(head) < 0) throw new Error('b1 title shape');
      var b1Want = b1Raw.replace(head, '[RESERVED] ' + b1Kind + '_' + newLast + '_');
      b1.setTitle(b1Want);
      //   ★§14：書いた後に読み直す（題は請求が読む＝確かめられなければ書けなかったものとして台帳を戻す）
      if (String(b1.getTitle()) !== b1Want) throw new Error('b1 title readback');
    } catch (eB3) {
      //   ★関門②（合わせた差分）：題を元へ戻せなければ、台帳・新しい予定も新しい担当のまま残す（題・台帳・新しい担当のカレンダーを揃える＝同期・請求が新しい担当で読んでも予定がある）
      if (!_lbRaRestoreTitle(b1, b1Raw)) {
        warn.push('b1_title_revert_failed');
        return _lbRaNg('SERVER_ERROR', '担当の変更が途中で止まりました。オーナーに連絡してください。', { _by: by, warn: warn });
      }
      var reverted = false;
      try { sh.getRange(row, 5, 1, 2).setValues([[cur[4], cur[5]]]); SpreadsheetApp.flush(); reverted = true; } catch (eRv) { warn.push('ledger_revert_failed'); }
      if (reverted) dropNew();   // ★戻せなかったら新しい予定は残す（台帳は新しい担当のまま＝新しい担当が埋まっていなければ二重予約の入口）
      return _lbRaNg('SERVER_ERROR', reverted ? '担当を替えられませんでした。何も変えていません。' : '担当の変更が途中で止まりました。オーナーに連絡してください。', { _by: by, warn: warn });
    }
    //   説明欄（担当の行・監査の1行）。★§14：題と説明欄をひとまとまりとして読み直して確かめ、説明欄だけ違えば直し直しに積む
    var descOk = false;
    try {
      var stamp = Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm');
      b1.setDescription(_lbRaSetTanto(_lbRaDesc(b1), newTr.name) + '\n担当変更：' + oldTr.name + '→' + newTr.name + '（' + stamp + '・' + String(actor.name || '') + '）');
      descOk = _lbRaHasTanto(_lbRaDesc(b1), newTr.name);
    } catch (eDs) { descOk = false; }
    if (!descOk) {
      warn.push('b1_desc_not_updated');
      if (!_lbRaFixAdd({ k: 'b1d', rid: rid, nt: newTr.id, ot: oldTr.id, s: startMs, ev: b1IdNow, tg: '', at: Date.now(), st: 'open' })) warn.push('fix_not_recorded');
    }

    //   ④ 元の担当の予定を消す。消せなくても元の担当が余分に埋まるだけ（安全側）。★§14：消せなければ直し直しに積む（日次点検が照合して消す）
    try { oldEv.deleteEvent(); } catch (eDo) {
      warn.push('old_event_left');
      if (!_lbRaFixAdd({ k: 'old', rid: rid, nt: newTr.id, ot: oldTr.id, s: startMs, ev: oldEvId, tg: oldTag || '', at: Date.now(), st: 'open' })) warn.push('fix_not_recorded');
    }
    _lbWpMark('cal');
    }   // ▲ledger
    label = _lbFmtResvLabel(r[0]);
  } finally {
    if (_wl.owned) lock.releaseLock();   // 設計47：自分で取ったときだけ放す
  }

  //   ロックの後：新しい担当と元の担当へ（お客様へは送らない・残数の文なし）
  var text = '【担当の変更】' + name + '様\n' + label + '\n担当：' + newTr.name + '（前：' + oldTr.name + '）';
  var ctx = { resId: rid, customerId: cid, startMs: startMs };
  //   ★§14：宛先ごとに送れたかを見る。送れなければ warn（notify_new_failed／notify_old_failed）。_lbPush の失敗は _lbPush が
  //     NOTIFY_FAIL_<理由> に残し通知の待ち（alert＝オーナーへのメール）に積む。LINE ID が空・引けないは _lbPush を呼ばないので、ここで同じ形で残す
  if (!_lbRaNotify(newTr.id, text, 'reassign_new', ctx)) warn.push('notify_new_failed');
  if (!_lbRaNotify(oldTr.id, text, 'reassign_old', ctx)) warn.push('notify_old_failed');
  if (warn.indexOf('fix_not_recorded') >= 0) { try { _lbLogOutcome('REASSIGN_FIX_UNRECORDED', LB_REASSIGN.LOG_CH, ''); } catch (eFu) {} }
  _lbWpMark('notify');
  _LB_WRITE_CUST = { id: cid };   // 設計45：会員IDだけ（応答には氏名を載せない）
  return { success: true, customerId: cid, reservationId: rid, trainerId: newTr.id, trainerName: newTr.name, warn: warn, _by: by };
}

//   ---- §14 日次の直し直し（日次点検の段「担当替え」から）----
//   1件を照合して直す。返り値 'fixed'（直した）／'gone'（もう直っていた）／'owner'（照合が合わない＝消さない・書かない）／'retry'（読めない＝次の日）
//   ★台帳：予約ID がちょうど1行・confirmed・担当＝記録の新しい担当・開始＝記録の開始。合わなければ owner（取消・変更・戻した後に推測で消さない）
//   ★元の予定（old）：元の担当のカレンダーで、同じ開始の「✅・顧客名・_line・customer_id・印」の形（_lbRaIsTrainerEv）。
//     記録の予定 ID があればその1件だけ・記録の印（tg）があれば予定の印と一致。形の合う予定が無ければ gone
//   ★B1 の説明欄（b1d）：B1 の記録の ID の予定で、題が新しい担当の姓の形（_lbRaB1Kind）。説明欄に新しい担当の行があれば gone
function _lbRaFixOne(e, vals, nowMs) {
  //   ★設計105 S3（R）：予約の正本が D1 の間（切り替えの途中を含む）は直さない＝次の日へ（retry・記録は残る）
  var _ng = _lbResvRefuseUnlessLedger(); if (_ng) { _ng.r = 'retry'; _ng.why = 'truth'; return _ng; }
  var rows = [];
  for (var i = 0; i < vals.length; i++) if (String(vals[i][8]) === String(e.rid)) rows.push(vals[i]);
  if (rows.length !== 1) return { r: 'owner', why: 'ledger' };
  var r = rows[0], st = _lbParseResvDate(r[0]);
  if (String(r[6]) !== 'confirmed' || String(r[4]) !== String(e.nt) || !st || st.getTime() !== Number(e.s)) return { r: 'owner', why: 'ledger' };
  var cid = String(r[2] || ''), name = String(r[1] || ''), s = Number(e.s);
  if (!cid || !name) return { r: 'owner', why: 'ledger' };
  if (e.k === 'old') {
    var otr = _lbTrainerById(String(e.ot));
    if (!otr) return { r: 'owner', why: 'trainer' };
    var cal = null; try { cal = CalendarApp.getCalendarById(otr.email); } catch (eC) { cal = null; }
    if (!cal) return { r: 'retry', why: 'cal' };
    var evs = cal.getEvents(new Date(s), new Date(s + 60000));
    var shape = evs.filter(function (ev) { return _lbRaIsTrainerEv(ev, s, String(e.rid), cid, name); });
    if (!shape.length) return { r: 'gone' };
    var target = null;
    if (e.ev) { for (var j = 0; j < shape.length; j++) { var id = ''; try { id = String(shape[j].getId()); } catch (eI) {} if (id === String(e.ev)) target = shape[j]; } }
    else if (shape.length === 1) target = shape[0];
    if (!target) return { r: 'owner', why: 'event' };
    if (e.tg && _lbRaTag(target) !== String(e.tg)) return { r: 'owner', why: 'tag' };
    try { target.deleteEvent(); } catch (eD) { return { r: 'retry', why: 'delete' }; }
    return { r: 'fixed' };
  }
  if (e.k === 'b1d') {
    var ntr = _lbTrainerById(String(e.nt)), otr2 = _lbTrainerById(String(e.ot));
    if (!ntr || !otr2) return { r: 'owner', why: 'trainer' };
    var calB1 = null; try { calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1); } catch (eB) { calB1 = null; }
    if (!calB1) return { r: 'retry', why: 'cal' };
    var newLast = String(ntr.name).split(' ')[0];
    var hit = calB1.getEvents(new Date(s), new Date(s + 60000)).filter(function (ev) { var id = ''; try { id = String(ev.getId()); } catch (eI2) {} return !!e.ev && id === String(e.ev); });
    if (hit.length !== 1 || !_lbRaB1Kind(hit[0], s, cid, name, newLast)) return { r: 'owner', why: 'event' };
    var d0 = _lbRaDesc(hit[0]);
    if (d0 == null) return { r: 'retry', why: 'read' };
    if (_lbRaHasTanto(d0, ntr.name)) return { r: 'gone' };
    try {
      var stamp = Utilities.formatDate(new Date(nowMs), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm');
      hit[0].setDescription(_lbRaSetTanto(d0, ntr.name) + '\n担当変更：' + otr2.name + '→' + ntr.name + '（' + stamp + '・日次の直し）');
    } catch (eW) { return { r: 'retry', why: 'write' }; }
    return _lbRaHasTanto(_lbRaDesc(hit[0]), ntr.name) ? { r: 'fixed' } : { r: 'retry', why: 'readback' };
  }
  return { r: 'owner', why: 'kind' };
}

//   日次点検の段「担当替え」（dailyHealthCheck から・write＝試し実行でなく印が生きているとき）。bm＝その実行の getBookingMetrics(1)（無ければ null）
//   返り値 { left, owner, fixed, expired, broken, busy, ops, notifyFail, unrecorded, line }＝数だけ（氏名・予約ID を返さない）
function lbReassignDailyCheck(nowMs, write, bm) {
  var o = { left: 0, owner: 0, fixed: 0, expired: 0, broken: false, busy: false, ops: 0, notifyFail: 0, unrecorded: 0, line: '' };
  var ra = (bm && bm.reassign) || {}, nf = (bm && bm.notifyFail && bm.notifyFail.byPurpose) || {};
  o.ops = Number(ra.REASSIGN_OK || 0);
  o.unrecorded = Number(ra.REASSIGN_FIX_UNRECORDED || 0);
  o.notifyFail = Number(nf.reassign_new || 0) + Number(nf.reassign_old || 0);
  var list = _lbRaFixRead();
  if (list === null) { o.broken = true; return _lbRaFixFinish(o, null); }
  if (!list.length) return _lbRaFixFinish(o, null);
  if (!write) return _lbRaFixFinish(o, list);
  //   担当替えと同じロック＝担当替えの途中を直さない・積んだばかりの記録を失わない
  var _wl = _lbTakeWriteLock('reassign');
  if (!_wl.got) { o.busy = true; return _lbRaFixFinish(o, list); }
  var lock = _wl.lock;
  try { _lbRaFixSweep(o, nowMs); }
  finally { if (_wl.owned) lock.releaseLock(); }
  return _lbRaFixFinish(o, null);
}
//   ロックの中：記録を読み直して1件ずつ照合して直す
function _lbRaFixSweep(o, nowMs) {
  var list = _lbRaFixRead();
  if (list === null) { o.broken = true; return; }
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET), last = sh ? sh.getLastRow() : 0;
  var vals = (sh && last >= 2) ? sh.getRange(2, 1, last - 1, 15).getValues() : [];
  var keep = [];
  for (var i = 0; i < list.length; i++) {
    var e = list[i] || {};
    if (!(Number(e.s) > nowMs - LB_RA_FIX.KEEP_MS)) { o.expired++; continue; }   // 開始から1日過ぎた＝空き枠に効かない・落とす（数える）
    if (e.st === 'owner') { keep.push(e); o.owner++; continue; }
    var x;
    try { x = sh ? _lbRaFixOne(e, vals, nowMs) : { r: 'retry', why: 'sheet' }; } catch (eX) { x = { r: 'retry', why: 'exception' }; }
    if (x.r === 'fixed' || x.r === 'gone') { o.fixed++; continue; }
    if (x.r === 'owner') { e.st = 'owner'; e.why = x.why; o.owner++; }
    else o.left++;
    keep.push(e);
  }
  if (!_lbRaFixWrite(keep)) o.broken = true;
}
//   数え（list を渡せば記録を数えるだけ）と1行の文
function _lbRaFixFinish(o, list) {
  if (list) list.forEach(function (e) { if (e && e.st === 'owner') o.owner++; else o.left++; });
  o.line = '担当替え（設計82）：昨日 ' + o.ops + '回・知らせが届かなかった宛先 ' + o.notifyFail + '（宛先は1回に2つ）・直し直し 直した ' + o.fixed
    + '・残り ' + o.left + '・オーナーへ ' + o.owner + '・期限切れ ' + o.expired + '・記録できなかった ' + o.unrecorded + (o.busy ? '・ロックが混んで見送り' : '') + (o.broken ? '・記録が壊れている' : '');
  return o;
}
// ============================================================
// 設計82 改訂2（2026-12-20）：未登録客の枠（admin_hold）の担当を替える。台帳に行が無い＝B1 の予定 ID で指す
//   ★B1 の予定は作り直さない（会員登録後の同期は B1 の予定 ID で重複を除き、題の姓で担当を決める＝題を書き換えれば新しい担当で1回だけ取り込まれる）
//   ★対象＝説明欄に「channel：admin_hold」の行・種別が通常／モニター・台帳に取り込まれていない枠（体験は体験の記録の担当が残る・レンタルは Q4＝対象外）
//   ★予定の特定（ロックの中）：B1 は ID で引き、同じ開始に「_<名前>様_line」を含む予定がほかに無いこと。
//     元の担当の ✅ は同じ開始で名前を含むものがちょうど1件で、それが題の完全一致・admin_hold・終わりが同じ。決まらなければ何も書かない
//   ★書く順番：新しい担当に作る → B1 の説明欄 → B1 の題（請求と同期が読む） → 元の担当から消す。題を書けなければ説明欄を戻し新しい予定を消す
// ============================================================
var LB_RA_HOLD_KINDS = { '通常': 1, 'モニター': 1 };
//   ★未登録客の枠は別のスイッチ LB_REASSIGN_HOLD（無し＝off／owner／on）。LB_REASSIGN（12/17 から on）と弱いほうを取る
//     ＝GAS を反映しても既定 off。owner でオーナーが1件 → 関門③ → on（設計82 改訂2 R2-10）
var LB_RA_HOLD_PROP = 'LB_REASSIGN_HOLD';
function _lbReassignHoldMode() {
  var base = _lbReassignMode(), v = 'off';
  try { v = String(PropertiesService.getScriptProperties().getProperty(LB_RA_HOLD_PROP) || ''); } catch (e) { v = ''; }
  if (v !== 'owner' && v !== 'on') return 'off';
  if (base === 'off') return 'off';
  return (base === 'owner' || v === 'owner') ? 'owner' : 'on';
}
function _lbReassignHoldSet(v) {
  var p = PropertiesService.getScriptProperties(), before = _lbReassignHoldMode();
  if (v === 'off') p.deleteProperty(LB_RA_HOLD_PROP); else p.setProperty(LB_RA_HOLD_PROP, v);
  var msg = 'LB_REASSIGN_HOLD: ' + before + ' → ' + _lbReassignHoldMode() + '（LB_REASSIGN=' + _lbReassignMode() + '）';
  Logger.log(msg);
  return msg;
}
function lbReassignHoldSetOwner() { return _lbReassignHoldSet('owner'); }
function lbReassignHoldSetOn() { return _lbReassignHoldSet('on'); }
function lbReassignHoldSetOff() { return _lbReassignHoldSet('off'); }
function _lbRaHoldLine(desc) { return desc != null && String(desc).split('\n').some(function (l) { return String(l).replace(/^\s+|\s+$/g, '') === 'channel：admin_hold'; }); }
function _lbRaTantoLines(desc) { return String(desc == null ? '' : desc).split('\n').filter(function (l) { return /^担当：/.test(l); }); }
//   姓がトレーナー名簿でちょうど1人のときだけ、その ID（同期の surToId と同じ切り方）
function _lbRaTrainerBySur(sur) {
  var hit = [];
  for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) {
    var t = CALENDAR_IDS.TRAINERS[i];
    if (_lbNormTok(String(t.name).split(' ')[0]) === _lbNormTok(sur)) hit.push(t);
  }
  return hit.length === 1 ? hit[0] : null;
}
//   B1 の題（[TEST] を外したもの）を分ける。形が違えば null
function _lbRaHoldTitle(t) {
  var m = String(t || '').match(/^\[RESERVED\] ([^_]+)_([^_]+)_([^_]+)様_line$/);
  if (!m) return null;
  var name = m[3].replace(/様+$/, '');
  if (!name.replace(/\s+/g, '')) return null;
  return { kind: m[1], sur: m[2], name: name };
}
//   listAdminSlots が画面に渡す今の担当（未登録客の枠で、種別が替えられるもので、姓が1人に決まるときだけ）
function _lbRaHoldTrainerId(title, desc) {
  if (!_lbRaHoldLine(desc)) return '';
  var p = _lbRaHoldTitle(String(title || '').replace(/^\[TEST\] /, ''));
  if (!p || !LB_RA_HOLD_KINDS[p.kind]) return '';
  var t = _lbRaTrainerBySur(p.sur);
  return t ? String(t.id) : '';
}

function _lbReassignHoldCore(lineUserId, hid, newId, expectId) {
  //   ★設計105 S3（R）：admin_hold には D1 の op が無い（D1 の reassign は customer 必須）＝予約の正本が D1 の間（切り替えの途中を含む）は断る。
  //     truth=d1 に切り替える前の扱い（op を足すか LB_REASSIGN_HOLD を off）は予約の移行の会話が持つ（設計82 改訂2 R2-9）
  var _ng = _lbResvRefuseUnlessLedger(); if (_ng) { return _ng; }
  if (!hid || !newId || !expectId) return _lbRaNg('BAD_REQUEST', '担当の変更に必要な情報が不足しています。');
  var actor0 = getTrainerByLine(lineUserId);
  if (!actor0) return _lbRaNg('FORBIDDEN', 'トレーナーのみ操作できます。');
  var mode = _lbReassignHoldMode();
  if (mode === 'off') return _lbRaNg('NOT_LIVE', 'この機能はまだ使えません。');
  //   ★認可の直前に名簿を読み直す（I-RA4 と同じ）。今の担当であることはロックの中で B1 の題の姓と説明欄の担当で確かめる
  var actor = getTrainerByLine(lineUserId);
  if (!actor) return _lbRaNg('FORBIDDEN', 'トレーナーのみ操作できます。');
  var isOwner = _lbIsOwnerRole(actor);
  if (mode === 'owner' && !isOwner) return _lbRaNg('NOT_LIVE', 'この機能はまだ使えません。');
  if (!isOwner && expectId !== String(actor.trainerId)) return _lbRaNg('FORBIDDEN', 'この枠の担当を替えられるのは、今の担当とオーナーだけです。');
  if (newId === expectId) return _lbRaNg('SAME_TRAINER', '今と同じ担当です。');
  var newTr = _lbTrainerById(newId), oldTr = _lbTrainerById(expectId);
  if (!newTr || !oldTr) return _lbRaNg('BAD_REQUEST', '選んだトレーナーが見つかりません。');
  var oldLast = String(oldTr.name).split(' ')[0], newLast = String(newTr.name).split(' ')[0];
  //   ★同期・請求は姓で担当を決める＝姓が1人に決まらない担当へは（からは）替えない
  var oT = _lbRaTrainerBySur(oldLast), nT = _lbRaTrainerBySur(newLast);
  if (!oT || !nT || String(oT.id) !== String(oldTr.id) || String(nT.id) !== String(newTr.id)) return _lbRaNg('NOT_SUPPORTED', 'この枠は担当を替えられません。');
  var by = isOwner ? 'owner' : 'trainer';

  var _wl = _lbTakeWriteLock('reassign');
  if (!_wl.got) { return _lbWlBusy(); }
  var lock = _wl.lock;
  var warn = [], name = '', startMs = 0;
  try {
    //   ロックの中で読み直す（ロックを待つ間に切り替えが始まった）
    var _ng2 = _lbResvRefuseUnlessLedger(); if (_ng2) { _ng2._by = by; return _ng2; }
    //   関門②（軽）：ロックを待つ間にスイッチが切られたら書かない
    var _m2 = _lbReassignHoldMode();
    if (_m2 === 'off' || (_m2 === 'owner' && !isOwner)) return _lbRaNg('NOT_LIVE', 'この機能はまだ使えません。', { _by: by });
    var calB1 = null;
    try { calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1); } catch (eC1) { calB1 = null; }
    if (!calB1) return _lbRaNg('B1_EVENT_UNCLEAR', '施設の予定を特定できないため、担当を替えられません。', { _by: by });
    var b1 = null;
    try { b1 = calB1.getEventById(hid); } catch (eG) { b1 = null; }
    if (!b1) return _lbRaNg('NOT_FOUND', 'この枠は見つかりませんでした（既に削除された可能性があります）。', { _by: by });
    var b1Desc = _lbRaDesc(b1);
    if (b1Desc == null) return _lbRaNg('B1_EVENT_UNCLEAR', '施設の予定を特定できないため、担当を替えられません。', { _by: by });
    if (!_lbRaHoldLine(b1Desc)) return _lbRaNg('NOT_SUPPORTED', 'この枠は担当を替えられません。', { _by: by });
    var p = _lbRaHoldTitle(_lbRaTitle(b1));
    if (!p) return _lbRaNg('B1_EVENT_UNCLEAR', '施設の予定を特定できないため、担当を替えられません。', { _by: by });
    if (!LB_RA_HOLD_KINDS[p.kind]) return _lbRaNg('NOT_SUPPORTED', 'この枠は担当を替えられません。', { _by: by });
    name = p.name;
    //   今の担当（TOCTOU）：題の姓と説明欄の担当の行（ちょうど1行）が、画面が見ていた担当と同じ
    var tl = _lbRaTantoLines(b1Desc);
    if (p.sur !== oldLast || tl.length !== 1 || tl[0].replace(/\s+$/, '') !== '担当：' + oldTr.name) {
      return _lbRaNg('CHANGED', '枠の担当が変わっています。一覧を読み直してください。', { _by: by });
    }
    startMs = _lbRaStartMs(b1);
    var endMs = 0; try { endMs = b1.getEndTime().getTime(); } catch (eE) { endMs = 0; }
    if (!(startMs > 0) || !(endMs > startMs)) return _lbRaNg('B1_EVENT_UNCLEAR', '施設の予定を特定できないため、担当を替えられません。', { _by: by });
    if (startMs <= Date.now()) return _lbRaNg('PAST', '始まった枠・過ぎた枠は担当を替えられません。', { _by: by });
    var start = new Date(startMs), end = new Date(endMs);
    //   同じ開始に同じ名前の予約がほかにあれば、取り違えの余地＝断る（部分一致でも数える＝断る側）
    var key = '_' + name + '様_line';
    var same = calB1.getEvents(start, new Date(startMs + 60000)).filter(function (ev) { return _lbRaStartMs(ev) === startMs && _lbRaTitle(ev).indexOf(name) >= 0; });
    if (same.length !== 1 || _lbRaTitle(same[0]).indexOf(key) < 0) return _lbRaNg('B1_EVENT_UNCLEAR', '同じ時間に同じお名前の予定があるため、担当を替えられません。', { _by: by });
    var sid = ''; try { sid = String(same[0].getId()); } catch (eI) { sid = ''; }
    if (sid !== hid) return _lbRaNg('B1_EVENT_UNCLEAR', '施設の予定を特定できないため、担当を替えられません。', { _by: by });

    //   台帳に取り込まれていないこと（取り込み済み＝calendar_sync の行＝Q5 で替えない）。同じ開始・同じ名前も断る側
    var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
    if (!sh) return _lbRaNg('NO_SHEET', '予約の台帳が読めません。', { _by: by });
    var last = sh.getLastRow();
    if (last >= 2) {
      var vals = sh.getRange(2, 1, last - 1, 13).getValues(), nn = _lbNormName(name);
      for (var i = 0; i < vals.length; i++) {
        var st = String(vals[i][6] || '');
        if (st !== 'confirmed' && st !== 'consumed') continue;
        var d = _lbParseResvDate(vals[i][0]);
        if (String(vals[i][12] || '') === hid || (d && d.getTime() === startMs && _lbNormName(vals[i][1]) === nn)) {
          return _lbRaNg('ALREADY_LINKED', 'この枠は既にお客様のご予約として登録されています。顧客の画面から操作してください。', { _by: by });
        }
      }
    }

    //   元の担当の ✅（同じ開始で名前を含むものがちょうど1件・それが完全一致の題・admin_hold・終わりが B1 と同じ）
    var oldEv = null;
    try {
      var oldCal = CalendarApp.getCalendarById(oldTr.email);
      if (oldCal) {
        var oc = oldCal.getEvents(start, new Date(startMs + 60000)).filter(function (ev) {
          var t = _lbRaTitle(ev);
          return _lbRaStartMs(ev) === startMs && t.indexOf('✅') === 0 && t.indexOf('[消化]') < 0 && t.indexOf(name) >= 0;
        });
        if (oc.length === 1 && _lbRaTitle(oc[0]) === '✅ ' + name + '様｜セッション_line' && _lbRaHoldLine(_lbRaDesc(oc[0]))) {
          var oe = 0; try { oe = oc[0].getEndTime().getTime(); } catch (eOe) { oe = 0; }
          if (oe === endMs) oldEv = oc[0];
        }
      }
    } catch (eO) { oldEv = null; }
    if (!oldEv) return _lbRaNg('TRAINER_EVENT_UNCLEAR', 'カレンダーの予定を特定できないため、担当を替えられません。', { _by: by });

    //   新しい担当の空き（設計82 §4-2 の 10 と同じ）
    var newCal = null;
    try { newCal = CalendarApp.getCalendarById(newTr.email); } catch (eN) { newCal = null; }
    if (!newCal) return _lbRaNg('SLOT_CHECK_UNAVAILABLE', '空き状況を確認できませんでした。時間をおいて再度お試しください。', { _by: by });
    var avail;
    try { avail = _lbCheckTrainerAvailable(newTr, start, end, null); }
    catch (eA) { return _lbRaNg('SLOT_CHECK_UNAVAILABLE', '空き状況を確認できませんでした。時間をおいて再度お試しください。', { _by: by }); }
    if (!avail) return _lbRaNg('SLOT_TAKEN', newTr.name + 'さんはこの時間に入れません（シフト外か別の予約）。', { _by: by });
    if (_lb1FBlockEnabled()) {
      var f1 = _lb1FTrainerBusy(start, end);
      if (!f1.ok) return _lbRaNg('SLOT_CHECK_UNAVAILABLE', '空き状況を確認できませんでした。時間をおいて再度お試しください。', { _by: by });
      if (_lbOverlapsBusy(f1.trainerBusy[newTr.id] || [], startMs, endMs, null, '') || _lbOverlapsBusy(f1.blockAll, startMs, endMs, null, '')) {
        return _lbRaNg('SLOT_TAKEN', newTr.name + 'さんはこの時間に入れません（シフト外か別の予約）。', { _by: by });
      }
    }

    //   ① 新しい担当のカレンダーに作る（題・時間は元のまま・説明欄の担当だけ替える）
    var newEv;
    try {
      var rawTitle = ''; try { rawTitle = String(oldEv.getTitle()); } catch (eT) { rawTitle = ''; }
      newEv = newCal.createEvent(rawTitle, start, end, { description: _lbRaSetTanto(_lbRaDesc(oldEv), newTr.name) });
    } catch (eC) { return _lbRaNg('SERVER_ERROR', '担当を替えられませんでした。何も変えていません。', { _by: by }); }
    function dropNew() { try { newEv.deleteEvent(); return true; } catch (eD) { warn.push('orphan_new'); return false; } }

    //   ② B1 の説明欄（担当の行・監査の1行。channel・作成の行はそのまま）
    try {
      var stamp = Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm');
      b1.setDescription(_lbRaSetTanto(b1Desc, newTr.name) + '\n担当変更：' + oldTr.name + '→' + newTr.name + '（' + stamp + '・' + String(actor.name || '') + '）');
      //   ★関門②（合わせた差分）：§14 と同じく書いた後に読み直す。新しい担当の行が無ければ書けなかったものとして戻す（題はまだ元のまま）
      if (!_lbRaHasTanto(_lbRaDesc(b1), newTr.name)) throw new Error('b1 desc readback');
    } catch (eDs) {
      try { b1.setDescription(b1Desc); } catch (eRv0) { warn.push('b1_desc_revert_failed'); }
      dropNew();
      return _lbRaNg('SERVER_ERROR', '担当を替えられませんでした。', { _by: by, warn: warn });
    }

    //   ③ B1 の題の担当の姓（請求と会員登録後の同期が読む）。書けなければ説明欄を戻し、新しい予定を消す
    var b1Raw = ''; try { b1Raw = String(b1.getTitle()); } catch (eR) { b1Raw = ''; }
    var head = '[RESERVED] ' + p.kind + '_' + oldLast + '_';
    try {
      if (b1Raw.indexOf(head) < 0) throw new Error('b1 title shape');
      var b1Want = b1Raw.replace(head, '[RESERVED] ' + p.kind + '_' + newLast + '_');
      b1.setTitle(b1Want);
      //   ★§14 と同じ：書いた後に読み直す（題は請求と同期が読む＝確かめられなければ書けなかったものとして戻す）
      if (String(b1.getTitle()) !== b1Want) throw new Error('b1 title readback');
    } catch (eB3) {
      //   ★関門②（合わせた差分）：題を元へ戻せたときだけ説明欄を戻し新しい予定を消す。戻せなければ新しい担当のまま残す（同期・請求は題で新しい担当を読む＝新しい担当のカレンダーに ✅ を残す）
      if (!_lbRaRestoreTitle(b1, b1Raw)) {
        warn.push('b1_title_revert_failed');
        return _lbRaNg('SERVER_ERROR', '担当の変更が途中で止まりました。オーナーに連絡してください。', { _by: by, warn: warn });
      }
      try { b1.setDescription(b1Desc); } catch (eRv) { warn.push('b1_desc_revert_failed'); }
      dropNew();
      return _lbRaNg('SERVER_ERROR', '担当を替えられませんでした。', { _by: by, warn: warn });
    }

    //   ④ 元の担当の予定を消す。消せなくても元の担当が余分に埋まるだけ（安全側）。
    //     ★§14 の直し直し（LB_REASSIGN_FIX）には積まない：日次の照合は台帳の予約ID で行う＝台帳に行の無い枠は照合できない。画面が「前の担当の予定が残りました」を出し、枠の削除は全員のカレンダーの ✅ を消す
    try { oldEv.deleteEvent(); } catch (eDo) { warn.push('old_event_left'); }
  } finally {
    if (_wl.owned) lock.releaseLock();
  }

  //   ロックの後：新しい担当と元の担当へ（お客様は LINE 未登録＝送らない）
  var text = '【担当の変更】' + name + '様（未登録の枠）\n' + _lbFmtWhenJa(new Date(startMs)) + '\n担当：' + newTr.name + '（前：' + oldTr.name + '）';
  var ctx = { holdEventId: hid, startMs: startMs };
  //   ★§14 と同じ：宛先ごとに送れたかを見る（送れなければ warn・NOTIFY_FAIL_<理由> に残る）
  if (!_lbRaNotify(newTr.id, text, 'reassign_new', ctx)) warn.push('notify_new_failed');
  if (!_lbRaNotify(oldTr.id, text, 'reassign_old', ctx)) warn.push('notify_old_failed');
  return { success: true, holdEventId: hid, trainerId: newTr.id, trainerName: newTr.name, warn: warn, _by: by };
}
// REASSIGN_END

// ============================================================
// テスト用：会員認証番号を発行してログに表示（GASエディタから実行）
//   staging（STAGING_SPREADSHEET_ID設定時）ではテストSSに書かれる。
//   本番の番号発行は issueVerifyCode を管理トークン経由で呼ぶ。
// ============================================================
function testIssueMemberCode() {
  var r = issueVerifyCode({ customerId: 'TEST001', name: 'テスト会員', phone: '09000000000' });
  Logger.log('=== テスト認証番号 ===');
  Logger.log('customerId: ' + r.customerId);
  Logger.log('認証番号: ' + r.code + '  （有効期限: ' + r.expiresAt + '）');
  Logger.log('↑この番号をLIFFの会員登録画面に入力してください（10分有効）');
  return r;
}

// ============================================================
// テスト用：予約確定の各ステップ所要時間を計測（GASエディタから実行）
//   ★実カレンダー(B1・中野)にテスト予約が作られます → 実行後にカレンダーから削除してください。
//   verifyLineIdToken（LINE認証往復）は含みません（_lbReserveCoreの内訳を測る）。
// ============================================================
function testReservePerf() {
  var trainer = CALENDAR_IDS.TRAINERS[0]; // 中野A
  // 3日後の空いていそうな時間（重複したら別時間に変えて再実行）
  var start = new Date();
  start.setDate(start.getDate() + 3);
  start.setHours(10, 0, 0, 0);
  var body = { trainerId: trainer.id, startISO: start.toISOString() };
  var custInfo = { customerId: 'PERF001', customerName: 'perf計測', lineUserId: '' };
  Logger.log('=== 予約確定の所要時間計測 開始 ===');
  var whole = new Date().getTime();
  var r = _lbReserveCore(custInfo, body, 'perf_test');
  Logger.log('[perf] _lbReserveCore 全体: ' + (new Date().getTime() - whole) + 'ms');
  Logger.log('結果: ' + JSON.stringify(r));
  Logger.log('※ カレンダーにできたテスト予約（' + Utilities.formatDate(start, SETTINGS.TIMEZONE, 'M/d HH:mm') + ' 中野）を削除してください');
  return r;
}

// ============================================================
// 固定パターン自動予約（毎月20日=シフト提出リマインド → 25日=翌月解禁＋固定枠を自動予約）
//   シート recurring_patterns：会員が「毎週◯曜◯時・担当◯」を登録 → 毎月25日に翌月分をまとめて自動予約。
//   取れない回（枠埋まり/シフトなし/残数不足）はスキップし、会員へ「別の時間を選んでください」と通知する。
//   1顧客が複数パターン可。冪等＝last_booked_month（翌月キー）で二重予約を防止。
// ============================================================
var LB_RECUR_SHEET = 'recurring_patterns';
var LB_AUTOBOOK_RESULT_PREFIX = 'LB_AUTOBOOK_RESULT_';   // + 'yyyy-MM' → {customerId: {b,s,p}}（25日のお知らせが読む）
var RP_COL = { PATTERN_ID:1, CUSTOMER_ID:2, WEEKDAY:3, TIME:4, TRAINER_ID:5, ACTIVE:6, SOURCE:7, CREATED_AT:8, LAST_MONTH:9, NOTE:10 };

function _lbTruthy(v) { var s = String(v).toLowerCase(); return v === true || s === 'true' || s === '1' || s === '有効' || s === 'yes' || s === 'active'; }
function _lbValidWeekday(w) { var n = Number(w); return _lbIsFiniteNum(n) && n >= 0 && n <= 6 && Math.floor(n) === n; }
function _lbValidTimeHHmm(s) { return /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(s == null ? '' : s)); }

// 固定枠の時刻（D列）を "HH:mm" で返す（2026-10-24）。
//   ★シートは "09:00" を時刻型に変える。getValues は Date（1899-12-30 09:00）を返し、
//     String() すると "Sat Dec 30 1899 09:00:00 GMT+0900 ..." になる。
//     文面に崩れた時刻が出て、自動予約は split(":") で0時0分になっていた。読む側は必ずここを通す。
//   ★時刻型のセルはシートの時刻帯で作られる。スクリプトの時刻帯で読むと、両者が違うとき時差ぶんずれる（Codex関門②）
var _LB_RECUR_TZ = null;
function _lbRecurTz() {
  if (_LB_RECUR_TZ) return _LB_RECUR_TZ;
  try { _LB_RECUR_TZ = _lbSs().getSpreadsheetTimeZone() || SETTINGS.TIMEZONE; } catch (e) { _LB_RECUR_TZ = SETTINGS.TIMEZONE; }
  return _LB_RECUR_TZ;
}
function _lbRecurTime(v) {
  if (Object.prototype.toString.call(v) === "[object Date]") return isNaN(v.getTime()) ? "" : Utilities.formatDate(v, _lbRecurTz(), "HH:mm");
  var s = String(v == null ? "" : v).trim(), m = s.match(/^(\d{1,2}):(\d{2})$/);
  return m ? ("0" + m[1]).slice(-2) + ":" + m[2] : s;
}

// 同期用：**シートを作らずに**取るだけ（2026-10-03・Codexの4回目の判定）。
//   _lbRecurSheet は無ければ新規作成する。押し出しがこれを使うと、
//   元シートが誤って消えたときに空シートが生まれ、「本当に0件」として
//   D1の固定枠を全部消してしまう。読むだけのときはこちらを使う。
function _lbRecurSheetReadOnly() {
  try { return _lbSs().getSheetByName(LB_RECUR_SHEET) || null; } catch (e) { return null; }
}

function _lbRecurSheet() {
  var ss = _lbSs(); var sh = ss.getSheetByName(LB_RECUR_SHEET);
  if (!sh) {
    sh = ss.insertSheet(LB_RECUR_SHEET);
    sh.getRange(1, 1, 1, 10).setValues([['pattern_id', 'customer_id', 'weekday', 'time', 'trainer_id', 'active', 'source', 'created_at', 'last_booked_month', 'note']]);
  }
  return sh;
}

// 権限判定のために「この顧客の担当は誰か」を引く（2026-10-03・Codexの再判定）。
//   ★_lbCustTrainerId との違い：**顧客が見つからない／シートが読めないときに null を返す。**
//     _lbCustTrainerId は同じ場合も '' を返すため、権限判定に使うと
//     「担当なし＝誰が見てもよい」と解釈され、**実在しない顧客IDを投げれば通る**（fail-open）。
//     権限の判定にはこちらだけを使う。_lbCustTrainerId は通知先を引くなど
//     「担当が分かれば足りる」用途に限る。
//   返り値： trainerId（担当あり） ／ ''（実在して担当なし） ／ null（判定できない）
//   名簿（顧客→担当）を1回で読んで手元に持つ（ロックの中で表を読まないため・設計36 I-C7）。
//   読めない＝null（_lbCustOwnerFromMap が常に null を返す＝判定できない側へ倒れる）
function _lbCustOwnerMap() {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, _lbMapWidth(sh)).getValues(), m = {};
  for (var i = 0; i < v.length; i++) {
    var cid = String(v[i][MAP_COL.CUSTOMER_ID - 1] || '');
    if (cid && !Object.prototype.hasOwnProperty.call(m, cid)) m[cid] = String(v[i][MAP_COL.TRAINER_ID - 1] || '');   // 最初の行（_lbCustOwnerOf と同じ）
  }
  return m;
}
//   _lbCustOwnerOf と同じ契約：空の ID・読めない・見つからない＝null
function _lbCustOwnerFromMap(m, customerId) {
  var cid = String(customerId || '');
  if (!cid || !m || !Object.prototype.hasOwnProperty.call(m, cid)) return null;
  return m[cid];
}

function _lbCustOwnerOf(customerId) {
  var cid = String(customerId || '');
  if (!cid) return null;
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;           // 読めない＝判定できない
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, _lbMapWidth(sh)).getValues();
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][MAP_COL.CUSTOMER_ID - 1]) === cid) return String(v[i][MAP_COL.TRAINER_ID - 1] || '');
  }
  return null;                                           // 見つからない＝判定できない
}

// customer_line_map から customerId の担当trainer_idを引く（通知先など）
function _lbCustTrainerId(customerId) {
  if (!customerId) return '';
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) return '';
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, _lbMapWidth(sh)).getValues();
  for (var i = 0; i < v.length; i++) { if (String(v[i][MAP_COL.CUSTOMER_ID - 1]) === String(customerId)) return String(v[i][MAP_COL.TRAINER_ID - 1] || ''); }
  return '';
}

// customerId から予約コア用の custInfo を組む（verified会員のみ。自動予約で使用）
function _lbCustInfoById(customerId) {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.NOTE).getValues();
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][MAP_COL.CUSTOMER_ID - 1]) !== String(customerId)) continue;
    if (String(v[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') return null;   // 未認証は自動予約しない
    var cstat = String(v[i][MAP_COL.CONTRACT_STAT - 1] || '');
    if (cstat && cstat !== 'active') return null;                            // 退会/失効は自動予約しない
    var nm = String(v[i][MAP_COL.NAME - 1] || '会員');
    // 契約種別＝map優先(customerId精密)。空欄は電話で同名を絞った契約から（氏名単独の誤分類/同名別人を防ぐ・proxyと同方針）。
    var _ct = String(v[i][MAP_COL.CONTRACT_TYPE - 1] || '');
    if (!_ct) { var _c = _lbFindContract(nm, String(v[i][MAP_COL.PHONE - 1] || '')); _ct = (_c && _c.cols.type >= 0) ? String(_c.row[_c.cols.type] || '') : ''; }
    return { customerId: String(customerId), customerName: nm, contractType: _ct,
      lineUserId: String(v[i][MAP_COL.LINE_USER_ID - 1] || '') };
  }
  return null;
}

// 指定年月(1-indexed)の、指定曜日・時刻の全日付を返す（Dateの配列）
function _lbDatesOfWeekdayInMonth(year, month1, weekday, timeHHmm) {
  var p = String(timeHHmm || '0:0').split(':'); var hh = Number(p[0]) || 0, mm = Number(p[1]) || 0;
  var out = [], d = new Date(year, month1 - 1, 1);
  while (d.getMonth() === month1 - 1) {
    if (d.getDay() === weekday) out.push(new Date(year, month1 - 1, d.getDate(), hh, mm, 0));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

// パターンのラベル（「毎週火曜 10:00」/「Every Tue 10:00」/中文）
function _lbRecurLabel(weekday, time, lang) {
  var _l = _lbNormLang(lang);
  if (_l === 'en') return 'Every ' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekday] + ' ' + time;
  if (_l === 'zh-Hant') return '每週' + ['日', '一', '二', '三', '四', '五', '六'][weekday] + ' ' + time;
  if (_l === 'zh') return '每周' + ['日', '一', '二', '三', '四', '五', '六'][weekday] + ' ' + time;
  return '毎週' + ['日', '月', '火', '水', '木', '金', '土'][weekday] + '曜 ' + time;
}

// 追加の共通処理（バリデーション＋dedup＋append）。source: customer/trainer/owner
function _lbAddRecurPattern(customerId, body, source) {
  if (!customerId) return { success: false, code: 'BAD_REQUEST', message: '対象顧客が不明です。' };
  var _wdRaw = (body.weekday == null) ? '' : String(body.weekday).trim();
  if (_wdRaw === '') return { success: false, code: 'BAD_REQUEST', message: '曜日を選んでください。' };   // 空を Number('')===0（日曜）に化けさせない（Codex#8）
  var weekday = Number(_wdRaw), time = String(body.time == null ? '' : body.time).trim(), trainerId = String(body.trainerId == null ? '' : body.trainerId).trim();
  if (!_lbValidWeekday(weekday)) return { success: false, code: 'BAD_REQUEST', message: '曜日の指定が不正です。' };
  if (!_lbValidTimeHHmm(time)) return { success: false, code: 'BAD_REQUEST', message: '時刻の指定が不正です。' };
  time = _lbRecurTime(time);   // "9:00" と "09:00" を同じものとして扱う（重複判定が読む側と揃う）
  var hh = Number(time.split(':')[0]);
  if (hh < SETTINGS.BUSINESS_START || hh > SETTINGS.BUSINESS_END - 1) return { success: false, code: 'BAD_REQUEST', message: '営業時間内の時刻をお選びください。' };
  var _tr = _lbTrainerById(trainerId);
  // trainerId空＝「担当なし固定枠」＝autoBookRecurringPatternsがシフトインのトレーナーへ均等割当（許可）。
  // hidden(中野=オーナー)は原則固定予約させない（顧客選択除外の迂回防止・Codex#6）。ただし【担当が本人の顧客＝固定客】のみ許可。
  if (trainerId && (!_tr || (_tr.hidden && String(trainerId) !== _lbCustTrainerId(customerId)))) return { success: false, code: 'BAD_REQUEST', message: 'トレーナーの指定が不正です。' };
  if (!_lbCustInfoById(customerId)) return { success: false, code: 'NOT_FOUND', message: '対象の会員が見つかりません。' };
  var sh = _lbRecurSheet();
  var _wl = _lbTakeWriteLock('recurAdd');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { return _lbWlBusy(); }
  var lock = _wl.lock;
  try {
    if (sh.getLastRow() >= 2) {   // dedup：同一 customer+weekday+time+trainer の有効行が既にあれば返す
      var v = sh.getRange(2, 1, sh.getLastRow() - 1, 10).getValues();
      for (var i = 0; i < v.length; i++) {
        if (String(v[i][RP_COL.CUSTOMER_ID - 1]) === String(customerId) && Number(v[i][RP_COL.WEEKDAY - 1]) === weekday &&
            _lbRecurTime(v[i][RP_COL.TIME - 1]) === time && String(v[i][RP_COL.TRAINER_ID - 1]) === trainerId && _lbTruthy(v[i][RP_COL.ACTIVE - 1])) {
          return { success: true, patternId: String(v[i][RP_COL.PATTERN_ID - 1]), existing: true };
        }
      }
    }
    var pid = 'P-' + Utilities.getUuid();
    sh.appendRow([pid, String(customerId), weekday, time, trainerId, true, source, Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm'), '', '']);
    // ★時刻は文字のまま残す（時刻型に変えられると読む側が崩れる）。読む側も _lbRecurTime で守っている
    try { sh.getRange(sh.getLastRow(), RP_COL.TIME).setNumberFormat("@").setValue(time); } catch (eTf) { Logger.log("固定枠の時刻を文字にできませんでした: " + eTf.message); }
    return { success: true, patternId: pid };
  } finally { if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */ }
}

function _lbListRecurFor(customerId, lang) {
  var sh = _lbSheet(LB_RECUR_SHEET); if (!sh || sh.getLastRow() < 2) return [];
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 10).getValues(), out = [];
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][RP_COL.CUSTOMER_ID - 1]) !== String(customerId)) continue;
    var wd = Number(v[i][RP_COL.WEEKDAY - 1]), tm = _lbRecurTime(v[i][RP_COL.TIME - 1]), trId = String(v[i][RP_COL.TRAINER_ID - 1]);
    out.push({ patternId: String(v[i][RP_COL.PATTERN_ID - 1]), weekday: wd, time: tm, trainerId: trId,
      active: _lbTruthy(v[i][RP_COL.ACTIVE - 1]), source: String(v[i][RP_COL.SOURCE - 1]), label: _lbRecurLabel(wd, tm, lang) });
  }
  return out;
}

// パターン行の解決＋管理権限判定（会員本人／担当トレーナー／オーナー）
// ★返り値： {sh,rowIndex,row}（見つかった） ／ null（行が無い） ／ false（表が読めない）
//   表が読めないことと、行が無いことを分ける（2026-10-04・Codex指摘）。
//   画面は「行が無い」を**すでに削除されている**と受け取って案内するので、
//   表が壊れているときに同じ返し方をすると、壊れているのに
//   「すでに削除されています」と案内してしまう。
function _lbRecurRowByPattern(patternId) {
  var sh = _lbSheet(LB_RECUR_SHEET);
  if (!sh) return false;                       // 表そのものが無い／読めない
  if (sh.getLastRow() < 2) return null;        // 表はあるが1件も無い
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 10).getValues();
  for (var i = 0; i < v.length; i++) { if (String(v[i][RP_COL.PATTERN_ID - 1]) === String(patternId)) return { sh: sh, rowIndex: i + 2, row: v[i] }; }
  return null;
}
// このトレーナー/オーナーが対象顧客の固定枠を操作できるか（担当 or owner）。※固定枠は顧客の自己操作不可（オーナー方針2026-09-03）。
function _lbTrainerCanManageRecur(lineUserId, customerId) {
  var tr = requireTrainer(lineUserId);   // トレーナー/オーナー（active・fail-closed）以外は不可
  if (!tr) return null;
  // ★判定は _lbTrainerMaySeeCustomer に一本化する（2026-10-03・Codexの4回目の判定）。
  //   ここだけ緩い版（_lbCustTrainerId）を使っており、名簿が読めないときに
  //   「担当なし」と解釈されて**担当外の顧客の固定枠を削除できる**状態だった。
  if (!_lbTrainerMaySeeCustomer(tr, _lbCustOwnerOf(customerId))) return null;
  return tr;
}

// ---- トレーナー/オーナー（固定枠の設定・登録・削除はトレーナーアカウント限定）----
function addRecurringPatternByTrainer(lineUserId, customerId, body) {
  var tr = requireTrainer(lineUserId); if (!tr) return { success: false, code: 'FORBIDDEN' };
  // 判定は _lbTrainerMaySeeCustomer に一本化する（同じ規則を2通り書かない）。
  if (!_lbTrainerMaySeeCustomer(tr, _lbCustOwnerOf(customerId))) {
    return { success: false, code: 'FORBIDDEN', message: 'この会員の担当トレーナーのみ登録できます。' };
  }
  return _lbAddRecurPattern(String(customerId), body, _lbIsOwnerRole(tr) ? 'owner' : 'trainer');
}
function listRecurringPatternsByTrainer(lineUserId, customerId) {
  var tr = requireTrainer(lineUserId); if (!tr) return { success: false, code: 'FORBIDDEN' };
  // 判定は _lbTrainerMaySeeCustomer に一本化する（同じ規則を2通り書かない）。
  if (!_lbTrainerMaySeeCustomer(tr, _lbCustOwnerOf(customerId))) return { success: false, code: 'FORBIDDEN' };
  return { success: true, patterns: _lbListRecurFor(String(customerId), 'ja') };
}

// ---- 削除（担当トレーナー／オーナー限定）----
function deleteRecurringPattern(lineUserId, patternId) {
  var hit = _lbRecurRowByPattern(patternId);
  if (hit === false) return { success: false, code: 'NO_SHEET', message: '固定枠の台帳が読めません。恐れ入りますが担当トレーナーへご連絡ください。' };
  if (!hit) return { success: false, code: 'NOT_FOUND', message: 'パターンが見つかりません。' };
  var cid = String(hit.row[RP_COL.CUSTOMER_ID - 1]);
  if (!_lbTrainerCanManageRecur(lineUserId, cid)) return { success: false, code: 'FORBIDDEN' };
  var _wl = _lbTakeWriteLock('recurDel');   // 設計47：取れなければ何も書かずに BUSY（ロックを取った後の例外は今のまま）
  if (!_wl.got) { return _lbWlBusy(); }
  var lock = _wl.lock;
  try {
    var re = _lbRecurRowByPattern(patternId);   // Lock内で再解決（行ズレ防止）
    if (re === false) return { success: false, code: 'NO_SHEET' };
    if (!re) return { success: false, code: 'NOT_FOUND' };
    re.sh.deleteRow(re.rowIndex);
  } finally { if (_wl.owned) lock.releaseLock();   /* 設計47：自分で取ったときだけ放す */ }
  //   ★会員IDを返す（2026-10-08・Codex関門②）。
  //     固定枠の削除そのものは引当を変えない（既に作られた予約は残る）。
  //     ただし呼び出しは customerId を渡さないので、返さないと
  //     edgeAfterWrite が**操作したトレーナー**を会員と見てしまう。
  //     その場合は「会員が特定できず」で止まるだけだが、入口によって
  //     伝え方が揃っていないほうが危うい。既に cid を読んでいるのだから返す。
  return { success: true, customerId: cid };
}

// ============================================================
// 毎月25日：翌月分の固定枠を自動予約（時間主導トリガー autoBookRecurringPatterns）
// ============================================================
// 担当なし固定枠の割当：指定日時に「シフトイン（出勤かつ空き）」のトレーナーから、当バッチの割当回数が最小の群を取り、その中からランダムに1人選ぶ（均等＋分散）。
//   hidden(中野=オーナー)は自動割当の対象外。誰もシフトインしていなければ ''（呼出側でスキップ）。
//   lenMin（設計92）：押さえる長さ（ライトの会員の候補は30）。省略＝SESSION_MINUTES（今の呼び出しと同じ）
function _lbPickBalancedTrainer(start, assignCount, lenMin) {
  var end = new Date(start.getTime() + ((lenMin === 30 || lenMin === 60 || lenMin === 90) ? lenMin : SETTINGS.SESSION_MINUTES) * 60000);
  var cands = [];
  for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) {
    var tr = CALENDAR_IDS.TRAINERS[i];
    if (tr.hidden) continue;                                   // オーナー(中野)は自動割当しない
    if (_lbCheckTrainerAvailable(tr, start, end, null)) cands.push(tr.id);   // 出勤シフト内かつ未予約
  }
  if (!cands.length) return '';
  var minC = Infinity;
  for (var j = 0; j < cands.length; j++) { var c = assignCount[cands[j]] || 0; if (c < minC) minC = c; }
  var pool = cands.filter(function (id) { return (assignCount[id] || 0) === minC; });   // 割当回数が最小の群
  return pool[Math.floor(Math.random() * pool.length)];       // 同数はランダムで分散
}

function autoBookRecurringPatterns() {
  var now = new Date();
  var targetY = now.getFullYear() + (now.getMonth() === 11 ? 1 : 0);   // 翌月の年
  var targetM = (now.getMonth() + 1) % 12 + 1;                          // 翌月(1-indexed)
  var targetKey = ('' + targetY) + '-' + ('0' + targetM).slice(-2);     // 冪等キー yyyy-MM
  //   ★設計47：予約のロックが混んで取れない（BUSY）ときは、間隔をあけて取り直す（3秒・6秒・10秒の最大3回）。
  //     1回の取り直しはロック待ち10秒＋間隔なので1枠で最悪およそ1分。GAS の1実行は6分のため、
  //     走り始めから4分を過ぎたら取り直さず、残りの会員は「保留」にする（次の実行で拾う）。
  //     それでも BUSY の会員は「保留」：冪等マーク（LAST_MONTH）を付けず・お知らせを送らず・件数にも足さない
  //     （同じ月の再実行で、取れた予約は本人の予約として見分けられ二重に取らない）
  var _AB = { BUSY_WAITS_MS: [3000, 6000, 10000], RUN_BUDGET_MS: 240000 };
  var _abT0 = Date.now(), _heldN = 0;
  var sh = _lbRecurSheet();
  if (sh.getLastRow() < 2) {
    //   設計47（関門② 第4周）：固定枠が0行でも「保留0で終わった」としてこの対象月の保留記録を消す（残すと warn が鳴り続ける）
    if (typeof _lbAutoBookHeldNote === 'function') { try { _lbAutoBookHeldNote(targetKey, 0, Date.now()); } catch (eHN0) { Logger.log('自動予約の保留を消せませんでした: ' + eHN0.message); } }
    Logger.log('autoBookRecurring: パターンなし'); return { customers: 0 };
  }
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 10).getValues();
  var byCustomer = {}, order = [], assignCount = {};   // assignCount=担当なし固定枠のシフトイン均等割当カウント（当バッチ）
  for (var i = 0; i < v.length; i++) {
    if (!_lbTruthy(v[i][RP_COL.ACTIVE - 1])) continue;
    if (String(v[i][RP_COL.LAST_MONTH - 1]) === targetKey) continue;   // 当該月は予約済み（冪等・再実行安全）
    var cid = String(v[i][RP_COL.CUSTOMER_ID - 1]);
    var weekday = Number(v[i][RP_COL.WEEKDAY - 1]), time = _lbRecurTime(v[i][RP_COL.TIME - 1]), trainerId = String(v[i][RP_COL.TRAINER_ID - 1]);
    if (!byCustomer[cid]) { byCustomer[cid] = { booked: [], skipped: [], rows: [], pats: [] }; order.push(cid); }
    byCustomer[cid].rows.push(i + 2);
    byCustomer[cid].pats.push({ w: weekday, t: time });
    var dates = _lbDatesOfWeekdayInMonth(targetY, targetM, weekday, time);
    if (!byCustomer[cid].cands) byCustomer[cid].cands = [];
    for (var d = 0; d < dates.length; d++) byCustomer[cid].cands.push({ start: dates[d], trainerId: trainerId });
  }
  // ★会員ごとに、その月の日付の早い順に取る（2026-10-25）。
  //   以前は固定枠の行の順（例：火曜を全部→木曜を全部）だったため、回数が足りなくなると
  //   月の途中の日が落ち、月末の日が取れることがあった。早い順なら落ちるのは月末側になる。
  // ★本人の予約が同じ時刻に既にあれば「取れている」と数える（2026-10-25）。
  //   トレーナーが先に手入力していると、自分の予約と競合して SLOT_TAKEN になり、
  //   予約済みの日を「お取りできませんでした」と案内していた（10/25 に現実化しかけた）。
  for (var oc = 0; oc < order.length; oc++) {
    var cid = order[oc], agg0 = byCustomer[cid];
    if (Date.now() - _abT0 > _AB.RUN_BUDGET_MS) { agg0.held = true; continue; }   // 設計47：時間切れ前に残りを保留へ
    //   同じ日時の候補は1つにまとめる（担当だけ違う固定枠の行が2つあっても二重に数えない・Codex関門②）
    var _seen = {}, cands = [];
    (agg0.cands || []).slice().sort(function (a, b) { return a.start.getTime() - b.start.getTime(); })
      .forEach(function (c) { var key = c.start.getTime(); if (_seen[key]) return; _seen[key] = true; cands.push(c); });
    //   本人の予約の開始時刻。★完全一致ではなく「同じ1時間に重なる」で見る（9:15 の手入力・秒のずれも拾う・Codex関門②）
    var mine = [], mineCh = [], mineLen = [];   // mineCh＝各予約のチャネル（振替は月の回数に数えない）／mineLen＝台帳の長さ（設計92）
    try {
      var _sw = (typeof _lbResvSessionsWithLen === 'function') ? _lbResvSessionsWithLen(cid) : (function (x) { return x === null ? null : { sessions: x, lenAt: {} }; })(_lbResvSessions(cid));   // 設計92：台帳は1回だけ読む（セッションの列は _lbResvSessions と同じ）
      var _ss = _sw ? _sw.sessions : null;
      if (_ss === null) Logger.log('autoBookRecurring: 予約台帳が読めません（既存の予約を見分けずに進めます）');
      else for (var si = 0; si < _ss.length; si++) if (isFinite(_ss[si].startAt)) {
        mine.push(_ss[si].startAt); mineCh.push(_ss[si].channel);
        var _ml = _sw.lenAt[_ss[si].startAt];
        if (!(_ml === 30 || _ml === 60 || _ml === 90)) _ml = SETTINGS.SESSION_MINUTES;   // 無い・判定できない＝60（数えは中で）
        mineLen.push(_ml);
      }
    } catch (eS) { Logger.log('autoBookRecurring: 本人の予約が読めません（既存の予約を見分けずに進めます）: ' + eS.message); }
    //   設計92：候補の長さ（ライトの会員だけ契約を読む。スイッチが効かなければ読まずに全部60＝今と同じ）
    var candLen = [];
    var _ciLen = null;
    if (typeof _lbLightOnFor === 'function' && _lbLightOnFor(cid)) { try { _ciLen = _lbCustInfoById(cid); } catch (eCl) { _ciLen = null; } }
    for (var cl = 0; cl < cands.length; cl++) {
      var _cm = SETTINGS.SESSION_MINUTES;
      if (_ciLen) { var _lm = _lbSessionMinutesFor(_ciLen, cands[cl].start.getTime()); if (_lm.min === 30) _cm = 30; }
      candLen.push(_cm);
    }
    //   ★1件の予約は1つの候補にしか使わない（Codex関門②）。同じ日に限る（前日 23:30 と当日 0:00 を同じ予約とみなさない）。
    //     割り当ては日ごとに「割り当てる件数が最大 → 時刻差の合計が最小」を選ぶ。
    //     近い組から順に決めると取りこぼす（固定枠 9:00・10:00／予約 8:10・9:20 で、9:00↔9:20 を先に取ると 10:00 が空く）。
    //     ★時刻順に並べた両者を表で解く（動的計画法・候補数×予約数）。直線上の対応は交差させない形に最適解があるため、
    //       全部の組み合わせを試すのと同じ答えになる。全部試すと異常データで指数的に重くなる（Codex関門②）。
    //     未来の候補だけを対象にする。
    var _hitOf = {};   // 設計92：同じ枠かは区間の重なりで見る（両方60分なら今の |差|<60分 と同じ答え）
    function _dayKey(ms) { var x = new Date(ms); return x.getFullYear() + '-' + x.getMonth() + '-' + x.getDate(); }
    var _byDay = {};
    for (var ci = 0; ci < cands.length; ci++) {
      var _cs = cands[ci].start.getTime(); if (_cs <= now.getTime()) continue;
      var _k = _dayKey(_cs); (_byDay[_k] || (_byDay[_k] = { c: [], m: [] })).c.push(ci);
    }
    for (var mj = 0; mj < mine.length; mj++) { var _mk = _dayKey(mine[mj]); if (_byDay[_mk]) _byDay[_mk].m.push(mj); }
    Object.keys(_byDay).forEach(function (k) {
      var g = _byDay[k]; if (!g.m.length) return;
      var C = g.c.slice().sort(function (x, y) { return cands[x].start.getTime() - cands[y].start.getTime(); });
      var M = g.m.slice().sort(function (x, y) { return mine[x] - mine[y]; });
      var nc = C.length, nm = M.length, n = [], cost = [], how = [];
      for (var i = nc; i >= 0; i--) {
        n[i] = []; cost[i] = []; how[i] = [];
        for (var j = nm; j >= 0; j--) {
          if (i === nc || j === nm) { n[i][j] = 0; cost[i][j] = 0; how[i][j] = 0; continue; }
          //   0=候補を割り当てない／1=予約を使わない／2=この組を割り当てる。件数が多い方、同じなら差が小さい方
          var bn = n[i + 1][j], bc = cost[i + 1][j], bh = 0;
          if (n[i][j + 1] > bn || (n[i][j + 1] === bn && cost[i][j + 1] < bc)) { bn = n[i][j + 1]; bc = cost[i][j + 1]; bh = 1; }
          var _cS = cands[C[i]].start.getTime(), _mS = mine[M[j]];
          var df = Math.abs(_mS - _cS);
          if (_mS < _cS + candLen[C[i]] * 60000 && _cS < _mS + mineLen[M[j]] * 60000) {
            var tn = 1 + n[i + 1][j + 1], tc = df + cost[i + 1][j + 1];
            if (tn > bn || (tn === bn && tc < bc)) { bn = tn; bc = tc; bh = 2; }
          }
          n[i][j] = bn; cost[i][j] = bc; how[i][j] = bh;
        }
      }
      for (var ii = 0, jj = 0; ii < nc && jj < nm;) {
        var h = how[ii][jj];
        if (h === 2) { _hitOf[C[ii]] = mine[M[jj]]; ii++; jj++; } else if (h === 1) jj++; else ii++;
      }
    });
    //   ★月額契約の会員は、その月の予約の**合計回数**を「月額の回数＋繰越」までに抑える（2026-10-25 オーナー決定＝方針A）。
    //     上限＝月額の回数＋繰越（monthlyQuota）−その月に既にある本人の予約（**消化先に関係なく全部**）。
    //     ★月額の残り（monthlyRem）は使わない。チケットに割り当たった既存予約が引かれていないため、
    //       合計が契約回数を超えてチケットで足されてしまう（Codex関門②）。
    //     どの枠から消化するかは割り当ての仕組みに任せる。失効の近いチケットを先に使うのは全予約共通の規則で、
    //     回数は契約内に収まり、失効するはずのチケットが無駄にならない（会員が自分で予約した場合と同じ）。
    //     月額契約が無い会員（チケットだけ）と、その月を月額が覆っていない会員（月額が終わりチケットに移った等）は、
    //     チケットで通う意思があるので従来どおり上限なし。読めないときは上限を置かず、予約の判定（_lbReserveCore）に任せる。
    var _budget = null, _cap = null;   // _budget：null＝まだ求めていない／Infinity＝上限なし。_cap：予約の確定処理がロック内で数え直す上限（月の合計）
    //   ★設計105 改訂3：d1 は会員ごとに書き込みのロックを持ち、件を回ごとに1つの op（reserve_many）にまとめる（M-2）。
    //     ロックの前に読むモードは道を選ぶだけ（ロックの後に芯の判定が読み直す＝d1 でなければ BUSY で保留）。ledger は今の1件ずつのまま
    var _abRd = null, _abDef = null;
    var _abPass = function (list) {
      for (var li = 0; li < list.length; li++) {
        var d = list[li];
        var startDate = cands[d].start, trainerId = cands[d].trainerId;
        if (startDate.getTime() <= now.getTime()) continue;   // 過去・当日以前はスキップ
        var _hit = (_hitOf[d] != null) ? _hitOf[d] : null;
        //   通知には**実際の予約の時刻**を出す（9:15 の予約を 9:00 と案内しない）
        if (_hit !== null) { agg0.booked.push({ start: new Date(_hit), trainerId: trainerId, already: true }); continue; }
        var custInfo = _lbCustInfoById(cid);
        if (!custInfo) { agg0.skipped.push({ start: startDate, code: 'MEMBER_UNAVAILABLE' }); continue; }
        if (_budget === null) {
          _budget = Infinity;
          try {
            var _rb = getBookableRemaining(cid, custInfo.contractType, custInfo.customerName, startDate.getTime(), undefined, 1, 'normal');
            if (_rb && _rb.ok && _rb.monthlyRem != null) {
              //   ★月額の契約がその月を覆っていないとき：
              //     ・後の月に月額の行がある＝月額が一時的に途切れた「空白の月」→ 自動では取らない（チケットを知らないうちに使わない）
              //     ・後の月にも月額の行が無い＝チケットに移った → その月はチケット会員として上限なし
              //     （2026-10-26：月額0回で繰越を使い切り以後チケットで続ける会員で、固定枠が1件も取られなくなっていた。
              //       空白の月との区別は Codex 関門②の指摘）
              if (_rb.monthlyCoverage === 'uncovered') { if (_rb.monthlyResumes === true) { _budget = 0; _cap = 0; } }
              else if (isFinite(Number(_rb.monthlyQuota))) {
                var _mFrom = new Date(targetY, targetM - 1, 1).getTime(), _mTo = new Date(targetY, targetM, 1).getTime(), _have = 0;
                for (var hi = 0; hi < mine.length; hi++) if (mineCh[hi] !== 'transfer' && mine[hi] >= _mFrom && mine[hi] < _mTo) _have++;
                _cap = Number(_rb.monthlyQuota);
                _budget = Math.max(0, _cap - _have);
              }
            }
          } catch (eB) { Logger.log('autoBookRecurring: 月額の残りが読めません（上限を置かずに進めます）: ' + eB.message); }
        }
        if (_budget <= 0) { agg0.skipped.push({ start: startDate, code: 'NO_REMAINING' }); continue; }
        var useTrainer = trainerId;
        if (!useTrainer) {   // 担当なし固定枠＝その日時にシフトインのトレーナーへ均等ランダムに割当
          useTrainer = _lbPickBalancedTrainer(startDate, assignCount, candLen[d]);
          if (!useTrainer) { agg0.skipped.push({ start: startDate, code: 'NO_TRAINER_ON_SHIFT' }); continue; }
        }
        custInfo.suppressNotify = true;   // 個別通知を抑制→まとめて1通知
        var _body = { trainerId: useTrainer, startISO: startDate.toISOString(), attendeeCount: 1, packKind: 'normal' };
        if (_cap !== null) _body.autoBookCap = _cap;   // ★ロックの内側でもう一度数え直してもらう（途中で本人が予約しても超えない）
        var r;
        if (_abRd) {   // 設計105 改訂3：d1 は判定だけ（回に入れる）。同じ日の2件目・21件目は次の回へ
          r = _lbS3ManyJudge(_abRd, custInfo, _body);
          if (r && r.deferred) { _abDef.push(d); continue; }
        } else {
        r = _lbReserveCore(custInfo, _body, 'line');
        //   設計47：ロックが混んで取れなければ、間隔をあけて取り直す（4分を過ぎたら取り直さない）
        for (var _bt = 0; r && r.code === 'BUSY' && _bt < _AB.BUSY_WAITS_MS.length && (Date.now() - _abT0) < _AB.RUN_BUDGET_MS; _bt++) {
          Utilities.sleep(_AB.BUSY_WAITS_MS[_bt]);
          if ((Date.now() - _abT0) >= _AB.RUN_BUDGET_MS) break;   // ★待った後にも見る（関門② 第4周：3分59秒で入ると4分09秒に取り直していた）＝ BUSY のまま保留
          r = _lbReserveCore(custInfo, _body, 'line');
        }
        }
        if (r && r.success) { var _bk = { start: startDate, trainerId: useTrainer }; agg0.booked.push(_bk); _budget--; if (!trainerId) assignCount[useTrainer] = (assignCount[useTrainer] || 0) + 1;
          if (_abRd) _abRd.items[r._s3Item].ref = { bk: _bk, pinned: trainerId, useTrainer: useTrainer, start: startDate }; }
        //   ★保留：お知らせの skipped に載せない・残りの枠も次の実行で。設計105：切り替え中（RESV_FROZEN）・結果が分からない・前の op の確認中・台帳が追いついていないも保留
        else if (r && (r.code === 'BUSY' || r.code === 'RESV_FROZEN' || r.code === 'OUTCOME_PENDING' || r.code === 'PREVIOUS_PENDING' || r.code === 'LEDGER_CATCHING_UP')) { agg0.held = true; break; }
        else agg0.skipped.push({ start: startDate, code: (r && r.code) || 'ERROR', trainerId: useTrainer });
      }
    };
    var _abAll = []; for (var _ai = 0; _ai < cands.length; _ai++) _abAll.push(_ai);
    if (typeof _lbResvMode === 'function' && _lbResvMode() === 'd1') {
      //   書き込みのロックは1か所（_lbS3ManyWithLock）から。取れなければ今と同じ間隔で取り直し、尽きたら保留（設計47）
      var _abRun = function () {
        try {
          var _abSeq = { n: 1 }, _abBase = 'A' + targetKey.replace('-', '') + '_' + cid, _abList = _abAll;
          while (_abList.length && !agg0.held) {
            _abRd = _lbS3ManyRound(null, 'line'); _abDef = [];
            _abPass(_abList);
            var _rdNow = _abRd; _abRd = null;
            if (agg0.held || !_rdNow.items.length) { _abList = _abDef; continue; }
            var _fr = _lbS3ManyFlush(_rdNow, _abBase, _abSeq, 'system');
            for (var _ik = 0; _ik < _rdNow.items.length; _ik++) {
              var _ref = _rdNow.items[_ik].ref, _x = _fr.byIdx[_ik];
              if (_x && _x.ok) continue;
              //   取れなかった・分からない件は仮に数えた分を戻す（上限・均等割当）。上限で外した後ろの日付は取り直さない（M-4・少なく取る側）
              var _bi = agg0.booked.indexOf(_ref.bk); if (_bi >= 0) agg0.booked.splice(_bi, 1);
              _budget++; if (!_ref.pinned) assignCount[_ref.useTrainer] = Math.max(0, (assignCount[_ref.useTrainer] || 0) - 1);
              _lbResvCount('many_shortfall');
              if (_x) agg0.skipped.push({ start: _ref.start, code: _x.code, trainerId: _ref.useTrainer });
            }
            //   結果が分からない・保留の断り・台帳が追いついていない → 保留（冪等の印なし・お知らせなし・設計47 §7）
            if (_fr.stop || (_fr.ledgerLag && _abDef.length)) { agg0.held = true; break; }
            _abList = _abDef;
          }
        } finally { _abRd = null; _LB_S3_PEND = null; }
      };
      var _lk = null;
      for (var _bw = 0; ; _bw++) {
        _lk = _lbS3ManyWithLock(_abRun);
        if (!_lk.busy || _bw >= _AB.BUSY_WAITS_MS.length || (Date.now() - _abT0) >= _AB.RUN_BUDGET_MS) break;
        Utilities.sleep(_AB.BUSY_WAITS_MS[_bw]);
      }
      if (_lk.busy) agg0.held = true;
    } else _abPass(_abAll);
  }
  for (var k = 0; k < order.length; k++) {
    var c2 = order[k], agg = byCustomer[c2];
    if (agg.held) {
      //   ★設計47：保留の会員は冪等マークを付けない・お知らせを送らない（再実行が全部を取り終えたときに、取れていた分も含めて1回だけ送る）。
      //     ただし新しく取れた予約は写しへ積む（データは今の正しさ）
      _heldN++;
      if (agg.booked.some(function (x) { return !x.already; })) {
        try { _lbDwMarkDirty(c2, lbDwEnqueue(c2)); } catch (eH) { Logger.log('[dw] 固定枠ぶんを積めませんでした: ' + (eH && eH.message)); }
      }
      continue;
    }
    for (var ri = 0; ri < agg.rows.length; ri++) sh.getRange(agg.rows[ri], RP_COL.LAST_MONTH).setValue(targetKey);   // 冪等マーク
    // ★二重書き（2026-10-08・段階3-a・Codex関門①で判明した漏れ）。
    //   この処理は _lbReserveCore を直接呼び、中央出口を通らない。
    //   ★1件でも予約できた会員だけ積む。order には予約できなかった会員も入る。
    //   ★既存の予約しか無い会員は積まない（何も書いていない）
    if (agg.booked.some(function (x) { return !x.already; })) {
      try { _lbDwMarkDirty(c2, lbDwEnqueue(c2)); } catch (e) { Logger.log('[dw] 固定枠ぶんを積めませんでした: ' + (e && e.message)); }
    }
    try { _lbNotifyAutoBook(c2, agg.booked, agg.skipped); } catch (e) { Logger.log('自動予約通知失敗(' + c2 + '): ' + e.message); }
  }
  // ★何件取れたかを残す（2026-10-24・Codex関門②）。25日10時のお知らせは、これが1件以上の会員にだけ
  //   「自動でお取りしました」と言う。残せなければお知らせは固定枠なしの文面になる（言い切らない側へ倒れる）。
  //   同じ月に2回走ったとき（冪等マークで2回目は対象0）に1回目の結果を消さないよう、足し合わせる。
  try {
    var _abKey = LB_AUTOBOOK_RESULT_PREFIX + targetKey, _abProps = PropertiesService.getScriptProperties();
    var _ab = {}; try { _ab = JSON.parse(_abProps.getProperty(_abKey) || '{}') || {}; } catch (eP) { _ab = {}; }
    //   会員ごとに {b:取れた件数, s:取れなかった件数, p:[処理した固定枠 {w:曜日, t:時刻}]}。
    //   ★お知らせは「s が0で b が1以上」の会員にだけ言い切る。一部でも取れなければ言い切らない（Codex関門②）。
    //   ★ラベルは p（6時に実際に処理した固定枠）から作る。6時より後に足された固定枠を含めない。
    for (var k3 = 0; k3 < order.length; k3++) {
      if (byCustomer[order[k3]].held) continue;   // 設計47：保留の会員は取り終えた実行で数える（二重に足さない）
      var _c = order[k3], _g = byCustomer[_c], _e = (_ab[_c] && typeof _ab[_c] === 'object') ? _ab[_c] : { b: 0, s: 0, p: [] };
      _e.b = Number(_e.b || 0) + _g.booked.length; _e.s = Number(_e.s || 0) + _g.skipped.length;
      _e.p = (_e.p || []).concat(_g.pats || []);
      _ab[_c] = _e;
    }
    _abProps.setProperty(_abKey, JSON.stringify(_ab));
  } catch (eR) { Logger.log('自動予約の件数を残せませんでした: ' + eR.message); }
  //   設計47：保留した会員の数を対象月ごとに残す（会員IDは残さない）。保留0で終わったらその対象月の記録を消す
  if (typeof _lbAutoBookHeldNote === 'function') { try { _lbAutoBookHeldNote(targetKey, _heldN, Date.now()); } catch (eHN) { Logger.log('自動予約の保留を残せませんでした: ' + eHN.message); } }
  Logger.log('autoBookRecurringPatterns 完了: ' + order.length + '顧客（保留 ' + _heldN + '）/ 対象月 ' + targetKey);
  try { if (typeof _lbLightStatFlush === 'function') _lbLightStatFlush(); } catch (eLs) {}   // 設計92：new:*・resv:recur:* を書く（ロックの外）
  return { customers: order.length, month: targetKey, held: _heldN };
}

// ============================================================
// 設計47：固定枠の自動予約で、予約のロックが混んで（BUSY）保留した会員の数（会員IDは持たない）
//   LB_AUTOBOOK_HELD = { 'yyyy-MM'（対象月）: { n: 保留の人数, at: 時刻 } }
//   ・保留が1名以上なら、その対象月の値を書き直す。保留0で終わったら、その対象月の値を消す（ほかの月は触らない）
//   ・日次点検は記録の対象月を読む（今日の日付から計算しない＝月をまたいでも見失わない）
//   ・取り直しは人が GAS エディタで autoBookRecurringPatterns を再実行（自動の取り直し・実行の排他は範囲外＝設計47 §7）
// ============================================================
var LB_AUTOBOOK_HELD_PROP = 'LB_AUTOBOOK_HELD';
function _lbAutoBookHeldNote(targetKey, heldN, nowMs) {
  var p = PropertiesService.getScriptProperties();
  var raw = p.getProperty(LB_AUTOBOOK_HELD_PROP), rec = {};
  if (raw) {
    try { rec = JSON.parse(raw); } catch (e) { rec = null; }
    if (!rec || typeof rec !== 'object' || Object.prototype.toString.call(rec) === '[object Array]') rec = {};   // 壊れていたら作り直す（今回の分は必ず残す）
  }
  if (heldN > 0) rec[targetKey] = { n: heldN, at: nowMs };
  else delete rec[targetKey];
  if (Object.keys(rec).length) p.setProperty(LB_AUTOBOOK_HELD_PROP, JSON.stringify(rec));
  else p.deleteProperty(LB_AUTOBOOK_HELD_PROP);
  return rec;
}
//   日次点検（純粋）。getProp を渡す。戻り値 [{key,severity,count,detail}]
function lbAutoBookHeldDailyCheck(getProp) {
  var out = [], raw = getProp(LB_AUTOBOOK_HELD_PROP);
  if (!raw) return out;
  var rec = null;
  try { rec = JSON.parse(String(raw)); } catch (e) { rec = null; }
  if (!rec || typeof rec !== 'object') return [{ key: 'autobook_held_unreadable', severity: 'warn', count: 1, detail: '固定枠の自動予約の保留の記録が読めません（中身は写していません）' }];
  var months = Object.keys(rec).sort();
  for (var i = 0; i < months.length; i++) {
    var n = Number(rec[months[i]] && rec[months[i]].n);
    if (!(n > 0)) continue;
    out.push({ key: 'autobook_held', severity: 'warn', count: n,
      detail: '対象月 ' + months[i] + ' の固定枠の自動予約を混雑で保留した会員 ' + n + ' 名・GAS エディタで autoBookRecurringPatterns を再実行' });
  }
  return out;
}

// 回数が足りずに取らなかった、を表す理由（_lbReserveCore / getBookableRemaining が返す）
var _LB_AUTOBOOK_NO_REMAIN = { NO_REMAINING: true };
// 契約の情報が確かめられずに取らなかった、を表す理由（回数の話ではない・Codex関門②）
var _LB_AUTOBOOK_NEED_REVIEW = { NO_CONTRACT: true, REVIEW_REQUIRED: true };

// 自動予約の結果を通知（会員＝本人言語／担当トレーナー＋オーナー＝集計）
function _lbNotifyAutoBook(customerId, booked, skipped) {
  var ci = _lbCustInfoById(customerId);
  var name = ci ? ci.customerName : String(customerId);
  var lineUserId = ci ? ci.lineUserId : '';
  var lang = _lbMemberLang(lineUserId, customerId);
  var _l = _lbNormLang(lang);
  function labels(arr) { return arr.map(function (x) { return '・' + _lbFmtResvLabel(x.start.toISOString(), lang); }); }
  // 会員へ
  if (lineUserId) {
    //   ★1件も取れなかったときに「お取りしました」で始めない（2026-10-24・Codex関門②）
    var head = booked.length
      ? { ja: '来月分のご予約を\n自動でお取りしました。', en: 'We have auto-booked your sessions for next month.', zh: '已为您自动预约下月的课程。', 'zh-Hant': '已為您自動預約下月的課程。' }[_l]
      : { ja: '来月分の固定枠のご予約を\nお取りできませんでした。', en: 'We could not auto-book your regular sessions for next month.', zh: '未能为您自动预约下月的固定时段。', 'zh-Hant': '未能為您自動預約下月的固定時段。' }[_l];
    var okH = { ja: '【ご予約】', en: '[Booked]', zh: '【已预约】', 'zh-Hant': '【已預約】' }[_l];
    var ngH = { ja: '【お取りできませんでした】\n別の時間をお選びください：', en: '[Could not book] Please pick another time:', zh: '【无法预约】请另选时间：', 'zh-Hant': '【無法預約】請另選時間：' }[_l];
    //   ★回数が足りずに取らなかった日は「別の時間を」と言わない（別の時間でも取れないため）
    var noRem = skipped.filter(function (x) { return _LB_AUTOBOOK_NO_REMAIN[x.code]; });
    var review = skipped.filter(function (x) { return _LB_AUTOBOOK_NEED_REVIEW[x.code]; });
    var ngOther = skipped.filter(function (x) { return !_LB_AUTOBOOK_NO_REMAIN[x.code] && !_LB_AUTOBOOK_NEED_REVIEW[x.code]; });
    var remH = { ja: '【ご契約の回数を超えるため\nお取りしていません】', en: '[Not booked: beyond your plan for the month]', zh: '【超出合约次数，未预约】', 'zh-Hant': '【超出合約次數，未預約】' }[_l];
    var revH = { ja: '【ご契約情報の確認が必要なため\nお取りしていません】\n担当よりご連絡いたします：', en: '[Not booked: we need to check your plan] Your trainer will contact you:', zh: '【需确认合约信息，未预约】教练将与您联系：', 'zh-Hant': '【需確認合約資訊，未預約】教練將與您聯繫：' }[_l];
    var msg = head;
    if (booked.length) msg += '\n\n' + okH + '\n' + labels(booked).join('\n');
    if (ngOther.length) msg += '\n\n' + ngH + '\n' + labels(ngOther).join('\n');
    if (noRem.length) msg += '\n\n' + remH + '\n' + labels(noRem).join('\n');
    if (review.length) msg += '\n\n' + revH + '\n' + labels(review).join('\n');
    _lbPush(lineUserId, msg, 'autobook_customer');
  }
  // 担当トレーナー＋オーナーへ集計
  var _already = booked.filter(function (x) { return x.already; }).length;
  var summary = '【自動予約】' + name + '様\n予約' + booked.length + '件' + (_already ? '（うち既に予約済み' + _already + '件）' : '') + ' / 取れず' + skipped.length + '件';
  if (skipped.length) summary += '\n未予約：\n' + skipped.map(function (x) { return '・' + _lbFmtResvLabel(x.start.toISOString(), 'ja') + '（' + (x.code || '') + '）'; }).join('\n');
  var notified = {};
  var trId = getTrainerLineId(_lbCustTrainerId(customerId));   // 担当トレーナー
  if (trId) { _lbPush(trId, summary, 'autobook_trainer'); notified[trId] = true; }
  var owners = _lbOwnerLineIds();                              // オーナー/管理者
  for (var i = 0; i < owners.length; i++) { if (owners[i] && !notified[owners[i]]) { _lbPush(owners[i], summary, 'autobook_trainer'); notified[owners[i]] = true; } }
}

// trainer_master から owner/admin ロールの line_user_id を集める（自動予約サマリーの宛先）
function _lbOwnerLineIds() {
  var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET); if (!sh || sh.getLastRow() < 2) return [];
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, TR_COL.NAME_EN).getValues(), out = [];
  for (var i = 0; i < v.length; i++) {
    var role = String(v[i][TR_COL.ROLE - 1] || '');
    if ((role === 'owner' || role === 'admin') && _lbTruthy(v[i][TR_COL.ACTIVE - 1])) {
      var lid = String(v[i][TR_COL.LINE_USER_ID - 1] || ''); if (lid) out.push(lid);
    }
  }
  return out;
}

// ============================================================
// 毎月20日：全トレーナーへ「翌月シフト提出」リマインド（時間主導トリガー sendShiftReminders）
// ============================================================
function sendShiftReminders() {
  var now = new Date();
  var y = now.getFullYear() + (now.getMonth() === 11 ? 1 : 0);
  var m = (now.getMonth() + 1) % 12 + 1;   // 翌月(1-indexed)
  var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET); if (!sh || sh.getLastRow() < 2) { Logger.log('sendShiftReminders: trainer_master無し'); return; }
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, TR_COL.NAME_EN).getValues(), sent = 0;
  for (var i = 0; i < v.length; i++) {
    var lid = String(v[i][TR_COL.LINE_USER_ID - 1] || '');
    if (!lid || !_lbTruthy(v[i][TR_COL.ACTIVE - 1])) continue;
    _lbPush(lid, '【シフト提出のお願い】\n' + y + '年' + m + '月のシフトを、今月25日の顧客予約解禁までにご提出ください。\n提出後、25日に固定枠のお客様の翌月予約が自動で入ります。', 'shift_trainer');
    sent++;
  }
  Logger.log('sendShiftReminders: ' + sent + '名へ送信');
  return { sent: sent };
}

// 月次トリガー登録（20日=シフトリマインド / 25日=自動予約）。重複登録防止つき。setupLineTriggers と分離。
function setupRecurringTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var h = t.getHandlerFunction();
    if (h === 'sendShiftReminders' || h === 'autoBookRecurringPatterns') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendShiftReminders').timeBased().onMonthDay(20).atHour(10).inTimezone(SETTINGS.TIMEZONE).create();
  ScriptApp.newTrigger('autoBookRecurringPatterns').timeBased().onMonthDay(25).atHour(6).inTimezone(SETTINGS.TIMEZONE).create();
  Logger.log('✅ 月次トリガー設定：20日10時=シフトリマインド / 25日6時=固定枠の翌月自動予約');
}

// ============================================================
// 一括予約（まとめて予約）：選択した複数日時を【1つのScriptLockで直列予約】。各回 _lbReserveCore が残数/枠を再判定。
//   残数超過・枠埋まりの回はスキップ＋理由。通知は1通に集約。会員本人＋トレーナー代行の両対応。
//   バッチは通常経路固定（1名・normal）。ペア/振替は特殊なので従来どおり個別予約。
// ============================================================
var LB_BATCH_MAX = 12;   // 1回の一括予約で処理する上限（URL長・実行時間の安全弁。残数でも自然に制限）

function _lbParseItems(s) { try { var a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }

function _lbBatchReserve(custInfo, items, channel, opId) {
  if (!items || !items.length) return { success: false, code: 'BAD_REQUEST', message: '予約する日時が選択されていません。' };
  if (items.length > LB_BATCH_MAX) return { success: false, code: 'TOO_MANY', message: '一度に予約できるのは' + LB_BATCH_MAX + '件までです。分けてお試しください。' };
  _lbWpMark('pre');   // 設計43 A：まとめて予約はここでロックを待つ（芯の中ではもう持っている）
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) { _lbWpMark('lock'); return { success: false, code: 'BUSY', message: '混み合っています。少し時間をおいて再度お試しください。' }; }
  _lbWpMark('lock');
  var _ci = {}; for (var kk in custInfo) _ci[kk] = custInfo[kk];
  _ci.suppressNotify = true;   // 個別通知を抑制→まとめて1通知
  var created = [], skipped = [], _pend = null;
  try {
    //   ★設計105 改訂3：d1 は会員1人の件を回ごとに1つの op（reserve_many）にまとめる（モードはロックの後に読む）
    if (typeof _lbResvMode === 'function' && _lbResvMode() === 'd1') _pend = _lbS3BatchMany(_ci, items, channel, opId, created, skipped);
    else
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      var r = _lbReserveCore(_ci, { trainerId: it.trainerId, startISO: it.startISO, attendeeCount: 1, packKind: 'normal' }, channel);   // 同一Lock共有・通常経路固定
      if (r && r.success) created.push({ startISO: it.startISO, trainerId: it.trainerId, trainerName: r.trainerName });
      else skipped.push({ startISO: it.startISO, trainerId: it.trainerId, code: (r && r.code) || 'ERROR', message: (r && r.message) || '' });
      // 直前の予約行を確定→次の残数判定が確実に見える（残数の二重取り防止）。flush失敗時は「中断」する：
      //   例外を投げると確定済み予約が「リクエスト失敗」に見え利用者が二重申込→過大予約になるため、
      //   ここで打ち切り、それまでのcreated/skippedを正常返却する（残数の整合が保てない状態で次へ進めない・Codex）。
      try { SpreadsheetApp.flush(); } catch (fe) { Logger.log('一括予約 flush失敗→残りを中断: ' + fe.message); break; }
    }
  } finally { lock.releaseLock(); }
  if (created.length || skipped.length) { try { _lbNotifyBatch(custInfo, created, skipped); } catch (e) { Logger.log('一括予約通知失敗: ' + e.message); } }
  var _out = { success: created.length > 0, created: created, createdCount: created.length, skipped: skipped, skippedCount: skipped.length };
  if (_pend) { _out.code = 'OUTCOME_PENDING'; _out.opId = _pend.opId; _out.pending = _pend.items; _out.pendingCount = _pend.items.length; _out.message = LB_S3.MSG.PENDING; }   // 取れたかが分からない件（D1 は confirmed のまま・拾い役が決める）
  return _out;
}
// 設計105 改訂3：まとめて予約の d1（ロックの中）。created・skipped に足す。返す null／{opId, items}（結果が分からない件）
function _lbS3BatchMany(ci, items, channel, opId, created, skipped) {
  var raw = opId == null ? '' : String(opId);
  var base = (LB_S3.OP_ID_RE.test(raw) && raw.length <= LB_S3_MANY.BASE_MAX) ? raw : 'G' + Utilities.getUuid();
  var actor = (ci.actingTrainer || channel === 'trainer_manual') ? 'trainer' : 'customer';
  var seq = { n: 1 }, list = [];
  for (var i = 0; i < items.length; i++) list.push(i);
  while (list.length) {
    var rd = _lbS3ManyRound(ci, channel), deferred = [], refOf = [];
    for (var li = 0; li < list.length; li++) {
      var it = items[list[li]] || {};
      var r = _lbS3ManyJudge(rd, ci, { trainerId: it.trainerId, startISO: it.startISO, attendeeCount: 1, packKind: 'normal' });
      if (r && r.deferred) { deferred.push(list[li]); continue; }
      if (r && r.success) refOf[r._s3Item] = list[li];
      else skipped.push({ startISO: it.startISO, trainerId: it.trainerId, code: (r && r.code) || 'ERROR', message: (r && r.message) || '' });
    }
    if (!rd.items.length) { list = deferred; continue; }
    var fr = _lbS3ManyFlush(rd, base, seq, actor);
    var unresolved = [];
    for (var k = 0; k < rd.items.length; k++) {
      var src = items[refOf[k]] || {}, x = fr.byIdx[k];
      if (x && x.ok) created.push({ startISO: src.startISO, trainerId: src.trainerId, trainerName: x.trainerName });
      else if (x) skipped.push({ startISO: src.startISO, trainerId: src.trainerId, code: x.code, message: x.message || '' });
      else unresolved.push(refOf[k]);
    }
    var rest = unresolved.concat(deferred);
    if (fr.stop && fr.stop.kind === 'pending') {
      //   次の回へ回した件（同じ日の2件目など）は送っていない＝取れなかった（前回の確認中・何も書いていない）として返す（どの欄にも出ない件を作らない・関門② 01a283c8 中）
      var ngP = _lbS3Ng('PREVIOUS_PENDING');
      for (var dq = 0; dq < deferred.length; dq++) skipped.push({ startISO: items[deferred[dq]].startISO, trainerId: items[deferred[dq]].trainerId, code: ngP.code, message: ngP.message || '' });
      return { opId: fr.stop.opId, items: unresolved.map(function (q) { return { startISO: items[q].startISO, trainerId: items[q].trainerId }; }) };
    }
    var stopCode = fr.stop ? fr.stop.code : (fr.ledgerLag && deferred.length ? 'LEDGER_CATCHING_UP' : null);
    if (stopCode) {
      var ng = _lbS3Ng(stopCode);
      if (stopCode === 'LEDGER_CATCHING_UP') ng = { code: 'LEDGER_CATCHING_UP', message: LB_S3.MSG.CATCHING };
      for (var q = 0; q < rest.length; q++) skipped.push({ startISO: items[rest[q]].startISO, trainerId: items[rest[q]].trainerId, code: ng.code, message: ng.message || '' });
      return null;
    }
    list = deferred;
  }
  return null;
}

// 会員本人（LIFF）
function makeBatchReservationLine(lineUserId, body) {
  var rec = getCustomerByLine(lineUserId);
  if (!rec || String(rec.data[MAP_COL.AUTH_STATE - 1]) !== 'verified') return { success: false, code: 'NOT_VERIFIED', message: '会員登録が必要です。' };
  var cstat = String(rec.data[MAP_COL.CONTRACT_STAT - 1] || '');
  if (cstat && cstat !== 'active') return { success: false, code: 'CONTRACT_INACTIVE', message: '現在ご予約いただけない契約状態です。' };
  var _cn = String(rec.data[MAP_COL.NAME - 1] || '会員');
  return _lbBatchReserve({
    customerId: String(rec.data[MAP_COL.CUSTOMER_ID - 1]), customerName: _cn,
    contractType: _lbContractTypeOf(_cn) || String(rec.data[MAP_COL.CONTRACT_TYPE - 1] || ''), lineUserId: lineUserId,
    consecRule: true,   // ★顧客が自分で取る予約＝連続ルールを当てる（設計18 §3-6）
    enforceHorizon: true   // ★本人の操作（設計25）
  }, (body && body.items) || [], 'line', body && body.opId);
}

// トレーナー代行（担当 or オーナーのみ）
function makeBatchReservationLineProxy(trainer, body) {
  var customerId = String((body && body.customerId) || '').trim();
  if (!customerId) return { success: false, code: 'BAD_REQUEST', message: '対象customerId必須' };
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  var name = '会員', custLine = '', custTrainerId = '', custType = '', custPhone = '', found = false;
  if (sh && sh.getLastRow() >= 2) {
    var values = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < values.length; i++) {
      if (String(values[i][MAP_COL.CUSTOMER_ID - 1]) === customerId) {
        name = String(values[i][MAP_COL.NAME - 1] || '会員'); custLine = String(values[i][MAP_COL.LINE_USER_ID - 1] || '');
        custTrainerId = String(values[i][MAP_COL.TRAINER_ID - 1] || ''); custType = String(values[i][MAP_COL.CONTRACT_TYPE - 1] || '');
        custPhone = String(values[i][MAP_COL.PHONE - 1] || ''); found = true; break;
      }
    }
  }
  if (!found) return { success: false, code: 'NOT_FOUND', message: '対象の会員が見つかりません。' };
  if (!_lbTrainerMaySeeCustomer(trainer, custTrainerId)) return { success: false, code: 'FORBIDDEN', message: 'この会員の担当トレーナーのみ代行予約ができます。' };   // 判定は1か所に寄せる（名簿から読んだ直後＝実在は確認済み）
  var _ctFb = custType;
  if (!_ctFb) { var _c = _lbFindContract(name, custPhone); _ctFb = (_c && _c.cols.type >= 0) ? String(_c.row[_c.cols.type] || '') : ''; }
  return _lbBatchReserve({ customerId: customerId, customerName: name, lineUserId: custLine, contractType: _ctFb,
    actingTrainer: (trainer && trainer.name) || '', actingTrainerId: (trainer && trainer.trainerId) || '' }, (body && body.items) || [], 'trainer_manual', body && body.opId);
}

// 一括予約の結果通知（会員＝本人言語／担当トレーナー＝集計・4言語）
function _lbNotifyBatch(custInfo, created, skipped) {
  var lineUserId = custInfo.lineUserId || '';
  var lang = _lbMemberLang(lineUserId, custInfo.customerId);
  var _l = _lbNormLang(lang);
  function labels(arr) { return arr.map(function (x) { return '・' + _lbFmtResvLabel(x.startISO, lang); }); }
  if (lineUserId) {
    var head = { ja: 'ご予約を承りました。', en: 'Your bookings are confirmed.', zh: '已为您预约。', 'zh-Hant': '已為您預約。' }[_l];
    var okH = { ja: '【ご予約】', en: '[Booked]', zh: '【已预约】', 'zh-Hant': '【已預約】' }[_l];
    var ngH = { ja: '【お取りできませんでした】別の時間をお選びください：', en: '[Could not book] Please pick another time:', zh: '【无法预约】请另选时间：', 'zh-Hant': '【無法預約】請另選時間：' }[_l];
    var msg = head;
    if (created.length) msg += '\n\n' + okH + '\n' + labels(created).join('\n');
    if (skipped.length) msg += '\n\n' + ngH + '\n' + labels(skipped).join('\n');
    _lbPush(lineUserId, msg, 'batch_customer');
  }
  var trId = getTrainerLineId(_lbCustTrainerId(custInfo.customerId));
  if (trId) {
    var s = '【まとめて予約】' + custInfo.customerName + '様\n予約' + created.length + '件 / 取れず' + skipped.length + '件';
    if (created.length) s += '\n' + created.map(function (x) { return '・' + _lbFmtResvLabel(x.startISO, 'ja'); }).join('\n');
    _lbPush(trId, s, 'batch_trainer');
  }
}

// ============================================================
// 予約成否の実測ログ（内部失敗率・枠競合率を数字で把握）。全予約経路の choke point (_lbReserveCore) から記録。
//   軽量方針：1予約＝小さな1行 append（読み取りなし）。カレンダー処理に比べ誤差レベルの負荷。
//   outcome: success / SERVER_ERROR(内部失敗＝孤児が出うる稀ケース) / SLOT_TAKEN(枠競合) / NO_REMAINING(残数切れ) / TOO_SOON / BAD_REQUEST 等
// ============================================================
var LB_METRICS_SHEET = 'booking_metrics';

function _lbMetricsSheet() {
  var ss = _lbSs(); var sh = ss.getSheetByName(LB_METRICS_SHEET);
  if (!sh) { sh = ss.insertSheet(LB_METRICS_SHEET); sh.getRange(1, 1, 1, 4).setValues([['ts', 'date', 'outcome', 'channel']]); }
  return sh;
}
// 通知(push)の失敗を実測ログに記録。予約の成否率を歪めないよう outcome に NOTIFY_FAIL_ 接頭辞を付け、
//   getBookingMetrics 側で予約集計から分離して notifyFail として数える。記録自体の失敗は無視（非致命）。
function _lbLogNotifyFail(reason, purpose, detail) {
  try { _lbLogOutcome('NOTIFY_FAIL_' + String(reason || '?'), String(purpose || 'push'), detail); }
  catch (e) { Logger.log('通知失敗ログの記録に失敗: ' + e.message); }
}
function _lbLogOutcome(outcome, channel, detail, ws) {
  var tz = SETTINGS.TIMEZONE, now = new Date();
  //   ★5列目に「相手が何と言って断ったか」を残す（2026-10-13）。
  //
  //     2026-10-08 と 2026-10-12 に、どちらも **429で4件**が届かなかった。
  //     10-08 のあと待ち時間を 1.2秒→3秒→6秒 の3回に増やしたが、**また同じ4件が落ちた**。
  //     ＝**効かなかった対処を繰り返している。** 原因が分かっていないまま直そうとしたため。
  //
  //     LINEは429の本文に理由を返す（月間上限なのか、短時間の送りすぎなのか）。
  //     いままで Logger にしか出しておらず、**翌日の点検では理由が分からなかった**。
  //     ここに残せば、次からは点検のメールが理由まで教えてくれる。
  //
  //   ★集計（getBookingMetrics）は4列しか読まないので、足しても壊れない。
  //   ★相手の応答にはお客様の情報は入らない（LINEの汎用のエラー文）。長さだけ切る。
  var row = [
    Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm:ss'),
    Utilities.formatDate(now, tz, 'yyyy-MM-dd'),
    String(outcome || ''),
    String(channel || ''),
    String(detail == null ? '' : detail).slice(0, 200)
  ];
  //   ★設計54 S1a：6列目に比べる材料（'ws1'＋JSON・_lbWsFacts が作る）。無ければ今と同じ5列
  if (typeof ws === 'string' && ws.indexOf('ws1') === 0) row.push(ws);
  try {
    _lbMetricsSheet().appendRow(row);
  } catch (eA) {
    //   ★設計54 §3-1-e：断られた事実を数える（失敗したときだけ・成功では何もしない）。
    //     記録は別の try の中＝記録が落ちても元の例外をそのまま投げ直す（呼び出し元が握る＝予約の結果は変わらない）
    try { _lbMetricsWriteFailNote(eA, 'append'); } catch (eN) {}
    throw eA;
  }
}

// 直近 sinceDays 日の「通知失敗の理由（相手の応答）」を、種別ごとに1件ずつ返す。
//   ★件数だけでは何も分からない。**相手が何と言ったか**が分かれば、
//     「上限」か「送りすぎ」かが一発で決まる（2026-10-13）。
function getNotifyFailDetails(sinceDays) {
  var days = (_lbIsFiniteNum(Number(sinceDays)) && Number(sinceDays) > 0) ? Number(sinceDays) : 2;
  var sh = _lbSheet(LB_METRICS_SHEET);
  if (!sh || sh.getLastRow() < 2) return {};
  var cutoff = Utilities.formatDate(new Date(new Date().getTime() - days * 86400000), SETTINGS.TIMEZONE, 'yyyy-MM-dd');
  var w = Math.max(5, sh.getLastColumn());
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, w).getValues();
  var out = {};
  for (var i = 0; i < v.length; i++) {
    if (_lbDateKey(v[i][1]) < cutoff) continue;
    var oc = String(v[i][2] || '');
    if (oc.indexOf('NOTIFY_FAIL_') !== 0) continue;
    var rs = oc.slice('NOTIFY_FAIL_'.length) || '?';
    var dt = String(v[i][4] || '').replace(/^\s+|\s+$/g, '');
    //   ★新しいものを残す（行は時系列に積まれる）。空の行で上書きしない
    if (dt) out[rs] = dt;
  }
  return out;
}

// 直近 sinceDays 日の成否を集計（date列=yyyy-MM-dd の辞書比較でフィルタ＝日付parse不要で軽い）。
function getBookingMetrics(sinceDays) {
  var days = (_lbIsFiniteNum(Number(sinceDays)) && Number(sinceDays) > 0) ? Number(sinceDays) : 7;
  var sh = _lbSheet(LB_METRICS_SHEET); if (!sh || sh.getLastRow() < 2) return { total: 0, byOutcome: {}, byChannel: {}, notifyFail: { total: 0, byReason: {}, byPurpose: {} }, days: days };
  var cutoff = Utilities.formatDate(new Date(new Date().getTime() - days * 86400000), SETTINGS.TIMEZONE, 'yyyy-MM-dd');
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
  var byOutcome = {}, byChannel = {}, total = 0, nfTotal = 0, nfByReason = {}, nfByPurpose = {}, consec = {}, register = {}, cxl = {}, reassign = {};
  for (var i = 0; i < v.length; i++) {
    if (_lbDateKey(v[i][1]) < cutoff) continue;   // yyyy-MM-dd の辞書比較＝時系列比較（★日付型のセルはそろえてから）
    var oc = String(v[i][2] || '?'), ch = String(v[i][3] || '?');
    if (oc.indexOf('NOTIFY_FAIL_') === 0) {   // 通知失敗は予約成否と別勘定（成功率を歪めない）
      var rs = oc.slice('NOTIFY_FAIL_'.length) || '?';
      nfByReason[rs] = (nfByReason[rs] || 0) + 1; nfByPurpose[ch] = (nfByPurpose[ch] || 0) + 1; nfTotal++; continue;
    }
    if (oc.indexOf('CONSEC_') === 0) { consec[oc] = (consec[oc] || 0) + 1; continue; }   // 連続ルール（設計18）も別勘定
    if (oc.indexOf('REGISTER_') === 0) { register[oc] = (register[oc] || 0) + 1; continue; }   // 会員登録の失敗（2026-10-23）も別勘定
    if (oc.indexOf('CXL_') === 0) { cxl[oc] = (cxl[oc] || 0) + 1; continue; }
    if (oc.indexOf('REASSIGN_') === 0) { reassign[oc] = (reassign[oc] || 0) + 1; continue; }   // 設計82：担当の付け替えも別勘定   // キャンセル理由の保存・通知の遅れ（設計36）も別勘定
    byOutcome[oc] = (byOutcome[oc] || 0) + 1; byChannel[ch] = (byChannel[ch] || 0) + 1; total++;
  }
  return { total: total, byOutcome: byOutcome, byChannel: byChannel, notifyFail: { total: nfTotal, byReason: nfByReason, byPurpose: nfByPurpose }, consec: consec, register: register, cxl: cxl, reassign: reassign, days: days };
}

// 直近7日の成否レポート（GASエディタから実行、または週次トリガーで）。数字で失敗率を把握。
function weeklyBookingMetrics() {
  var m = getBookingMetrics(7);
  function pct(n) { return m.total ? (Math.round(n / m.total * 1000) / 10) + '%' : '0%'; }
  var succ = m.byOutcome['success'] || 0, internal = m.byOutcome['SERVER_ERROR'] || 0;
  var taken = m.byOutcome['SLOT_TAKEN'] || 0, noRem = m.byOutcome['NO_REMAINING'] || 0;
  Logger.log('=== 予約実測（直近7日）total=' + m.total + ' ===');
  Logger.log('✅ 成功: ' + succ + '（' + pct(succ) + '）');
  Logger.log('⚠️ 内部失敗 SERVER_ERROR: ' + internal + '（' + pct(internal) + '）← 孤児が出うる稀ケース。ここが高ければ要調査');
  Logger.log('🟡 枠競合 SLOT_TAKEN: ' + taken + '（' + pct(taken) + '）← 他の方が先に予約（正常）');
  Logger.log('🟡 残数切れ NO_REMAINING: ' + noRem + '（' + pct(noRem) + '）');
  var others = [];
  for (var k in m.byOutcome) { if (['success', 'SERVER_ERROR', 'SLOT_TAKEN', 'NO_REMAINING'].indexOf(k) < 0) others.push(k + ':' + m.byOutcome[k] + '(' + pct(m.byOutcome[k]) + ')'); }
  if (others.length) Logger.log('その他: ' + others.join(' / '));
  // LINE通知の未達（予約自体は成立している）。0以外なら顧客が予約内容を受け取れていない＝要対処。
  var nf = m.notifyFail || { total: 0, byReason: {} };
  if (nf.total) {
    var reasons = []; for (var rk in nf.byReason) reasons.push(rk + ':' + nf.byReason[rk]);
    Logger.log('🔴 LINE通知の未達: ' + nf.total + '件（' + reasons.join(' / ') + '）← 401=トークン失効/403=ブロック/429=送信上限。予約は成立済み');
  } else {
    Logger.log('✅ LINE通知の未達: 0件');
  }
  return m;
}

// ============================================================
// オーナー(中野=hidden)の固定客向け予約枠を【曜日別】に絞る（B方式・曜日別）。
//   シフト(出勤)は新規対応用に大量に残しつつ、固定客に"見せる"枠だけ曜日ごとに制御。
//   設定：Script Property OWNER_SLOT_WINDOW = 曜日(0=日..6=土)→ルールのマップ。
//     ルール {"from":17,"to":24}＝その時刻帯[from〜to)のみ表示 ／ "all"＝カレンダー通り(制限なし) ／ 曜日キー無し＝非表示。
//   例：{"1":{"from":17,"to":24},"2":{"from":17,"to":24},"4":{"from":17,"to":24},"5":{"from":17,"to":24},"6":"all"}
//       ＝月火木金は17時〜／土は終日／水(3)・日(0)は非表示。
//   未設定(null)＝制限なし（従来どおり全シフトが枠に）。中野以外(非hidden)には一切影響しない。
// ============================================================
function _lbOwnerSlotWindow() {
  try {
    var raw = _lbProp('OWNER_SLOT_WINDOW');
    if (!raw) return null;
    var w = JSON.parse(raw);
    if (!w || typeof w !== 'object') return null;
    return w;   // 曜日(文字列/数値キー) -> {from,to} | 'all'
  } catch (e) { Logger.log('OWNER_SLOT_WINDOW parse失敗→制限なし: ' + e.message); return null; }
}
// 枠の開始 st が表示対象か（純関数・テスト可）。win=null は制限なし＝常にtrue。時刻はJST（GASのDateは script timezone）。
//   その曜日のルール：無し→非表示(false) ／ 'all'/true→制限なし(true) ／ {from,to}→ h∈[from,to)。
function _lbInOwnerWindow(st, win) {
  if (!win) return true;
  var rule = win[String(st.getDay())];
  if (rule === undefined || rule === null) return false;   // その曜日はルール無し＝非表示
  if (rule === 'all' || rule === true) return true;        // カレンダー通り
  var h = st.getHours();
  return h >= Number(rule.from) && h < Number(rule.to);
}
// 設定用。byDay＝{0..6 -> {from,to} | 'all' | null}。null/未指定の曜日は非表示。
function setOwnerSlotWindow(byDay) {
  var clean = {};
  for (var k in byDay) { if (byDay[k] !== null && byDay[k] !== undefined) clean[String(k)] = byDay[k]; }
  PropertiesService.getScriptProperties().setProperty('OWNER_SLOT_WINDOW', JSON.stringify(clean));
  Logger.log('✅ 中野の固定客向け枠(曜日別)を設定：' + JSON.stringify(clean) + '（記載の無い曜日＝非表示）');
}
function clearOwnerSlotWindow() { PropertiesService.getScriptProperties().deleteProperty('OWNER_SLOT_WINDOW'); Logger.log('✅ 中野の曜日フィルタを解除（全シフトが枠に戻る）'); }
// ★GASエディタから使う設定ランナー：下の曜日別ルールを書き換えて実行するだけ。
//   {from:17,to:24}＝その時刻〜 ／ 'all'＝カレンダー通り ／ null＝非表示。
function runSetOwnerSlotWindow() {
  var 設定 = {
    0: null,                 // 日：非表示
    1: 'all',                // 月：カレンダー通り（終日）※2026-10-29 オーナー指示で17時〜から変更
    2: 'all',                // 火：カレンダー通り（終日）※2026-10-29 オーナー指示で17時〜から変更
    3: 'all',                // 水：カレンダー通り（終日）※本番の値に合わせた（2026-10-29 ログで確認・既定は非表示のままだった）
    4: { from: 17, to: 24 }, // 木：17時〜
    5: { from: 17, to: 24 }, // 金：17時〜
    6: 'all'                 // 土：カレンダー通り（終日）
  };
  setOwnerSlotWindow(設定);
}

// 1つの曜日だけを変える（2026-10-29）。他の曜日は本番に入っている値のまま残す。
//   ★なぜ runSetOwnerSlotWindow を使わないのか
//     あれは全曜日を上の既定で上書きする。本番で別の曜日を変えていたら、それが黙って巻き戻る。
//     本番の値はリポジトリから読めない（Script Property にしか無い）ので、本番の値を読んでから1曜日だけ差し替える。
//   ★未設定（＝全曜日制限なし）・読めない値のときは書かない
//     未設定のまま1曜日だけ書くと、書かなかった曜日が全部「非表示」になる＝枠が一斉に消える。
//   純関数：raw＝今の値（JSON文字列 or null）→ { ok, next, before, reason }
// 1つのルールが Worker（calsync.js normalizeOwnerWindow）でも通るか。'all'/true/null/{from,to}（0〜24の整数）だけ。
function _lbOwnerRuleOk(rule) {
  if (rule === 'all' || rule === true || rule === null) return true;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return false;
  var f = rule.from, t = rule.to;
  return typeof f === 'number' && typeof t === 'number' && Math.floor(f) === f && Math.floor(t) === t &&   // Worker は整数だけ受ける（落ちると公開が止まる）
    f >= 0 && f <= 24 && t >= 0 && t <= 24;
}
function _lbOwnerWindowWithDay(raw, day, rule) {
  var d = Number(day);
  if (!(d >= 0 && d <= 6 && Math.floor(d) === d)) return { ok: false, reason: 'BAD_DAY' };
  if (rule === true || !_lbOwnerRuleOk(rule) || (rule && typeof rule === 'object' && !(rule.from < rule.to))) return { ok: false, reason: 'BAD_RULE' };
  if (!raw) return { ok: false, reason: 'UNSET' };
  var cur;
  try { cur = JSON.parse(raw); } catch (e) { return { ok: false, reason: 'UNREADABLE' }; }
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return { ok: false, reason: 'UNREADABLE' };
  //   ★既存の値も全体を検査する（Codex 関門②）。一部だけ壊れた値に書き足すと、壊れたまま公開を止める値を上書き保存してしまう
  for (var k0 in cur) { if (!/^[0-6]$/.test(k0) || !_lbOwnerRuleOk(cur[k0])) return { ok: false, reason: 'UNREADABLE' }; }
  var next = {};
  for (var k in cur) { if (k !== String(d) && cur[k] !== null) next[k] = cur[k]; }
  if (rule !== null) next[String(d)] = (rule === 'all') ? 'all' : { from: Number(rule.from), to: Number(rule.to) };
  return { ok: true, before: cur, next: next };
}
function setOwnerSlotDay(day, rule) {
  var r = _lbOwnerWindowWithDay(_lbProp('OWNER_SLOT_WINDOW'), day, rule);
  if (!r.ok) {
    Logger.log('⛔ 変更しませんでした（' + r.reason + '）。UNSET＝いまは全曜日が制限なし（月曜も既に全部出ています）／UNREADABLE＝値が壊れています');
    return r;
  }
  PropertiesService.getScriptProperties().setProperty('OWNER_SLOT_WINDOW', JSON.stringify(r.next));
  Logger.log('✅ 中野の固定客向け枠：変更前 ' + JSON.stringify(r.before) + ' → 変更後 ' + JSON.stringify(r.next) + '（記載の無い曜日＝非表示）');
  return r;
}
// ★GASエディタから実行：月曜をカレンダー通り（終日）にする。他の曜日はそのまま。
function runOpenOwnerMonday() { return setOwnerSlotDay(1, 'all'); }
// ★GASエディタから実行：火曜をカレンダー通り（終日）にする。他の曜日はそのまま（2026-10-29）。
function runOpenOwnerTuesday() { return setOwnerSlotDay(2, 'all'); }

// 予約窓/同期の共通"地平"（25日ゲート）：当月末まで／毎月25日以降は翌月末まで。buildAvailableSlots と syncExistingReservations で共用。
function _lbBookingHorizonEnd(now) {
  now = now || new Date();
  var hzMonth = (now.getDate() >= 25) ? now.getMonth() + 1 : now.getMonth();
  return new Date(now.getFullYear(), hzMonth + 1, 0, 23, 59, 59);   // その月の末日23:59
}
// 開始時刻が予約できる最終日より先なら止める結果を返す（範囲内は null）。案内はその月の前月25日（画面の灰色の案内と同じ・設計25）
function _lbHorizonGate(startMs) {
  if (!(startMs > _lbBookingHorizonEnd(new Date()).getTime())) return null;
  var st = new Date(startMs), open = new Date(st.getFullYear(), st.getMonth() - 1, 25);
  return { success: false, code: 'NOT_OPEN_YET',
    message: (st.getMonth() + 1) + '月' + st.getDate() + '日のご予約は、' + (open.getMonth() + 1) + '月25日から受け付けます。' };
}

// ============================================================
// 診断：移行(autoRollingMigrate)とカレンダー同期(dailySync)のどちらが動いているかを確認する
//   読み取り専用。シート・カレンダー・トリガーを一切変更しない。
//   2026-09-16 追加。Googleからの実行失敗通知（autoRollingMigrate）の原因切り分け用。
// ============================================================
function diagnoseLbSyncHealth() {
  Logger.log('========== トリガー一覧 ==========');
  var triggers = ScriptApp.getProjectTriggers();
  var found = {};
  if (triggers.length === 0) {
    Logger.log('  ⚠️ トリガーが1件も登録されていません');
  }
  triggers.forEach(function (t) {
    var h = t.getHandlerFunction();
    found[h] = (found[h] || 0) + 1;
    Logger.log('  ・' + h + '（' + t.getEventType() + '）');
  });

  Logger.log('');
  Logger.log('========== 判定 ==========');
  if (found['autoRollingMigrate']) {
    Logger.log('  ⚠️ autoRollingMigrate がまだ登録されています（' + found['autoRollingMigrate'] + '件）');
    Logger.log('     → 移行は2026-09-10に廃止済み。これが失敗通知の発生源。トリガー画面から削除してください');
  } else {
    Logger.log('  ✅ autoRollingMigrate は登録されていません（移行は停止済み＝正しい状態）');
  }
  if (found['dailySync']) {
    Logger.log('  ✅ dailySync が登録されています（' + found['dailySync'] + '件）＝カレンダー同期は継続中');
  } else {
    Logger.log('  🔴 dailySync が登録されていません＝カレンダー同期が止まっています');
    Logger.log('     → setupLineTriggers() を実行してください（6時間毎の同期が復活します）');
  }
  ['sendLineReminders', 'syncContractStatus', 'checkLineQuota'].forEach(function (h) {
    Logger.log((found[h] ? '  ✅ ' : '  ⚠️ ') + h + (found[h] ? ' 登録あり' : ' 登録なし'));
  });

  Logger.log('');
  Logger.log('========== sync_status（カレンダー同期の実行履歴・最新5件）==========');
  _lbDumpStatusSheet(LB_SYNC_STATUS_SHEET, 5, 3);

  Logger.log('');
  Logger.log('========== migrate_status（移行の実行履歴・最新5件）==========');
  _lbDumpStatusSheet(LB_MIGRATE_STATUS_SHEET, 5, 4);

  Logger.log('');
  Logger.log('※ sync_status の最新行が6時間以内なら同期は生きています。');
  Logger.log('※ migrate_status が9/10以降で止まっていれば、移行は正しく停止しています。');
}

function _lbDumpStatusSheet(sheetName, rows, cols) {
  try {
    var sh = _lbSs().getSheetByName(sheetName);
    if (!sh) { Logger.log('  （' + sheetName + ' シートが存在しません）'); return; }
    var last = sh.getLastRow();
    if (last < 2) { Logger.log('  （記録がありません）'); return; }
    var n = Math.min(rows, last - 1);
    var v = sh.getRange(2, 1, n, cols).getValues();
    for (var i = 0; i < v.length; i++) {
      var when = v[i][0];
      var whenTxt = (when instanceof Date)
        ? Utilities.formatDate(when, SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm')
        : String(when);
      Logger.log('  ' + whenTxt + ' | ' + v[i][1] + ' | ' + String(v[i][2] || '').slice(0, 120));
    }
    // 最新行の経過時間
    var top = v[0][0];
    var topDate = (top instanceof Date) ? top : new Date(String(top).replace(/\//g, '-'));
    if (!isNaN(topDate.getTime())) {
      var hours = Math.floor((new Date().getTime() - topDate.getTime()) / 3600000);
      Logger.log('  → 最新記録は ' + hours + ' 時間前');
    }
  } catch (e) {
    Logger.log('  読み取り失敗: ' + e.message);
  }
}

// ============================================================
// 既存カレンダーの「様様」修復（2026-09-16）
//   生成側は _lbWithSama で再発防止済み。既に作られてしまったタイトルをここで畳む。
//   対象：地下キャパ・1F・トレーナー全員のカレンダー
//   影響：タイトルのみ。日時・説明・イベントIDは変更しない。
//     ・billing → clientName が「会員B様様」→「会員B様」になり、正規化後に完全一致する（照合が改善する）
//     ・line_reservations → calendar_event_id で紐付いているためタイトル変更の影響を受けない
//     ・syncExistingReservations → 取込済み判定も event ID ベースなので影響なし
//   ※必ず runFixDoubleSamaDryRun() で一覧を確認してから runFixDoubleSama() を実行すること。
// ============================================================
function fixDoubleSamaTitles(dryRun, monthsBack, monthsForward) {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var back = (monthsBack == null) ? 3 : monthsBack;
  var fwd  = (monthsForward == null) ? 3 : monthsForward;
  var now = new Date();
  var from = new Date(now.getFullYear(), now.getMonth() - back, 1);
  var to   = new Date(now.getFullYear(), now.getMonth() + fwd + 1, 0, 23, 59, 59);
  var tz = SETTINGS.TIMEZONE;

  var targets = [
    { id: CALENDAR_IDS.CAPACITY_B1, label: '地下キャパ' },
    { id: CALENDAR_IDS.CAPACITY_1F, label: '1F' }
  ];
  for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) {
    var tr = CALENDAR_IDS.TRAINERS[t];
    targets.push({ id: tr.email || tr.id, label: 'トレーナー(' + tr.name + ')' });
  }

  Logger.log('=== 「様様」修復 ' + (dryRun ? '【ドライラン：変更しません】' : '【実行】') + ' ===');
  Logger.log('対象期間: ' + Utilities.formatDate(from, tz, 'yyyy/MM/dd') + ' 〜 ' + Utilities.formatDate(to, tz, 'yyyy/MM/dd'));

  var hits = [], fixed = 0, failed = 0;

  for (var i = 0; i < targets.length; i++) {
    var cal = CalendarApp.getCalendarById(targets[i].id);
    if (!cal) { Logger.log('  ⚠️ カレンダー取得不可: ' + targets[i].label); continue; }
    var evs;
    try { evs = cal.getEvents(from, to); } catch (e) { Logger.log('  ⚠️ 取得失敗 ' + targets[i].label + ': ' + e.message); continue; }

    for (var e2 = 0; e2 < evs.length; e2++) {
      var title = evs[e2].getTitle();
      if (!/様{2,}/.test(title)) continue;
      var next = _lbCollapseSama(title);
      var when = Utilities.formatDate(evs[e2].getStartTime(), tz, 'yyyy/MM/dd HH:mm');
      hits.push({ cal: targets[i].label, when: when, before: title, after: next });

      if (!dryRun) {
        try { evs[e2].setTitle(next); fixed++; }
        catch (e3) { failed++; Logger.log('  ❌ 変更失敗: ' + title + ' : ' + e3.message); }
      }
    }
  }

  Logger.log('');
  if (hits.length === 0) {
    Logger.log('✅ 「様様」のタイトルは見つかりませんでした。');
  } else {
    Logger.log('検出 ' + hits.length + '件:');
    for (var h = 0; h < hits.length; h++) {
      Logger.log('  [' + hits[h].cal + '] ' + hits[h].when);
      Logger.log('      before: ' + hits[h].before);
      Logger.log('      after : ' + hits[h].after);
    }
  }
  Logger.log('');
  if (dryRun) {
    Logger.log('※ ドライランです。実際に直すには runFixDoubleSama() を実行してください。');
  } else {
    Logger.log('修復 ' + fixed + '件 / 失敗 ' + failed + '件');
    if (failed > 0) throw new Error('「様様」修復に失敗が ' + failed + '件あります（上のログを確認）');
  }
  return { dryRun: !!dryRun, detected: hits.length, fixed: fixed, failed: failed };
}

function runFixDoubleSamaDryRun() { return fixDoubleSamaTitles(true); }
function runFixDoubleSama() { return fixDoubleSamaTitles(false); }

// ───────────────────────────────────────────────────────────
// FEFO優先（2026-09-24）の影響点検：本番反映前に1回だけ実行する。
//   当月末で失効するチケットを月額より先に消化する変更で、既存会員の残数がどう変わるかを新旧で比較する。
//   読み取りのみ・書き込みなし。差分が出た会員は名指しで出すので、反映前にオーナーが確認できる。
// 実行: GASエディタで debugFefoImpact を選んで実行 → 実行ログを見る
// ───────────────────────────────────────────────────────────
function debugFefoImpact() {
  var tz = SETTINGS.TIMEZONE;
  var now = new Date(), nowMs = now.getTime();
  var nowKey = _lbMonthKeyJst(nowMs);
  var rate = LINE_BOOKING.CARRYOVER_RATE;
  var mapSh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!mapSh || mapSh.getLastRow() < 2) { Logger.log('会員がいません。'); return; }

  var mv = mapSh.getRange(2, 1, mapSh.getLastRow() - 1, MAP_COL.NOTE).getValues();
  var members = 0, compared = 0, skipped = [], diffs = [];
  for (var i = 0; i < mv.length; i++) {
    if (String(mv[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var nm = String(mv[i][MAP_COL.NAME - 1] || ''); if (!nm) continue;
    var cid = String(mv[i][MAP_COL.CUSTOMER_ID - 1] || '');
    members++;
    var rows, sessions, opening;
    try {
      rows = _lbContractRowsAll(nm, _lbPhoneByCustomerId(cid), false, cid);
      if (!rows || !rows.length || rows.migrationGap) { skipped.push(nm + '（契約なし/要確認）'); continue; }
      sessions = _lbResvSessions(cid);
      if (sessions === null) { skipped.push(nm + '（予約情報を読めない）'); continue; }
      opening = _lbMemberOpening(cid);
    } catch (e) { skipped.push(nm + '（' + e.message + '）'); continue; }

    // 今月と翌月の両方を見る（翌月＝25日以降にホームへ出す残数）
    var checks = [{ label: '今月', ms: nowMs }, { label: '翌月', ms: new Date(now.getFullYear(), now.getMonth() + 1, 15, 12, 0, 0).getTime() }];
    for (var c = 0; c < checks.length; c++) {
      var neo, old;
      try {
        neo = _lbComputeRemaining(cid, rows, sessions, nowKey, checks[c].ms, rate, opening);
        old = _lbComputeRemaining(cid, rows, sessions, nowKey, checks[c].ms, rate, opening, true);
      } catch (e2) { skipped.push(nm + '（計算エラー: ' + e2.message + '）'); break; }
      compared++;
      var nM = (neo.monthlyRem == null) ? -1 : Number(neo.monthlyRem), nT = Number(neo.ticketRem || 0);
      var oM = (old.monthlyRem == null) ? -1 : Number(old.monthlyRem), oT = Number(old.ticketRem || 0);
      if (nM !== oM || nT !== oT) {
        diffs.push({ name: nm, when: checks[c].label,
          oldM: oM, oldT: oT, newM: nM, newT: nT,
          oldSum: Math.max(0, oM) + oT, newSum: Math.max(0, nM) + nT });
      }
    }
  }

  Logger.log('════════ FEFO優先の影響点検 ════════');
  Logger.log('点検時点: ' + Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm'));
  Logger.log('会員数: ' + members + '名 / 比較した月: ' + compared + '件（1名あたり今月・翌月の2件）');
  Logger.log('');
  if (!diffs.length) {
    Logger.log('✅ 残数が変わる会員はいません。そのまま本番反映して問題ありません。');
  } else {
    Logger.log('⚠️ 残数の内訳が変わる会員: ' + diffs.length + '件');
    Logger.log('（合計が同じなら「どちらから引くか」が変わっただけ＝予約できる回数は不変。合計が増えていれば顧客の失権が減った＝改善）');
    Logger.log('');
    for (var d = 0; d < diffs.length; d++) {
      var x = diffs[d];
      var sign = (x.newSum > x.oldSum) ? '↑改善' : (x.newSum < x.oldSum ? '↓要確認' : '→内訳のみ');
      Logger.log('  ' + x.name + '（' + x.when + '）' + sign
        + '  旧: 月額' + (x.oldM < 0 ? '—' : x.oldM) + '/チケット' + x.oldT + '（計' + x.oldSum + '）'
        + ' → 新: 月額' + (x.newM < 0 ? '—' : x.newM) + '/チケット' + x.newT + '（計' + x.newSum + '）');
    }
    var worse = diffs.filter(function (y) { return y.newSum < y.oldSum; });
    Logger.log('');
    Logger.log(worse.length ? ('❌ 予約できる回数が減る会員が ' + worse.length + '件あります。反映前に原因を確認してください。')
      : '✅ 予約できる回数が減る会員はいません（内訳の変化のみ、または改善）。');
  }
  if (skipped.length) {
    Logger.log('');
    Logger.log('（比較できなかった会員 ' + skipped.length + '名）');
    for (var s = 0; s < skipped.length; s++) Logger.log('  - ' + skipped[s]);
  }
  Logger.log('════════════════════════════════════');
}

// ───────────────────────────────────────────────────────────
// 繰越の計算範囲を「契約開始月」まで広げた場合の影響点検（2026-09-25）。
//   いまは「予約のある月＋当月＋対象月」しか数えていないため、1件も予約が無い月は
//   枠を使ったことすら計算されず、その月の未消化が翌月へ繰り越されない。
//   契約が始まっている以上、来なかった月にも枠は発生している＝契約開始月から数えるのが正しい。
//   本番で既定にする前に、誰の残数がいくつ変わるかをこの関数で確認する。読み取りのみ。
// 実行: GASエディタで debugCarryRangeImpact を選んで実行 → 実行ログを見る
// ───────────────────────────────────────────────────────────
function debugCarryRangeImpact() {
  var tz = SETTINGS.TIMEZONE;
  var now = new Date(), nowMs = now.getTime();
  var nowKey = _lbMonthKeyJst(nowMs);
  var rate = LINE_BOOKING.CARRYOVER_RATE;
  var mapSh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!mapSh || mapSh.getLastRow() < 2) { Logger.log('会員がいません。'); return; }

  var mv = mapSh.getRange(2, 1, mapSh.getLastRow() - 1, MAP_COL.NOTE).getValues();
  var members = 0, skipped = [], diffs = [], noChange = 0;
  for (var i = 0; i < mv.length; i++) {
    if (String(mv[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var nm = String(mv[i][MAP_COL.NAME - 1] || ''); if (!nm) continue;
    var cid = String(mv[i][MAP_COL.CUSTOMER_ID - 1] || '');
    members++;
    var rows, sessions, opening;
    try {
      rows = _lbContractRowsAll(nm, _lbPhoneByCustomerId(cid), false, cid);
      if (!rows || !rows.length || rows.migrationGap) { skipped.push(nm + '（契約なし/要確認）'); continue; }
      sessions = _lbResvSessions(cid);
      if (sessions === null) { skipped.push(nm + '（予約情報を読めない）'); continue; }
      opening = _lbMemberOpening(cid);
    } catch (e) { skipped.push(nm + '（' + e.message + '）'); continue; }

    var checks = [{ label: '今月', ms: nowMs }, { label: '翌月', ms: new Date(now.getFullYear(), now.getMonth() + 1, 15, 12, 0, 0).getTime() }];
    var hit = false;
    for (var c = 0; c < checks.length; c++) {
      var oldR, newR;
      try {
        oldR = _lbComputeRemaining(cid, rows, sessions, nowKey, checks[c].ms, rate, opening);
        newR = _lbComputeRemaining(cid, rows, sessions, nowKey, checks[c].ms, rate, opening, false, true);
      } catch (e2) { skipped.push(nm + '（計算エラー: ' + e2.message + '）'); hit = true; break; }
      var o = (oldR.monthlyRem == null) ? -1 : Number(oldR.monthlyRem);
      var n = (newR.monthlyRem == null) ? -1 : Number(newR.monthlyRem);
      if (o !== n) {
        hit = true;
        diffs.push({ name: nm, when: checks[c].label, old: o, neo: n,
          hasOpening: !!opening, freq: newR.freq || 0 });
      }
    }
    if (!hit) noChange++;
  }

  Logger.log('════════ 繰越の計算範囲を契約開始月に広げた場合の影響 ════════');
  Logger.log('点検時点: ' + Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm'));
  Logger.log('会員数: ' + members + '名 / 残数が変わらない会員: ' + noChange + '名');
  Logger.log('');
  if (!diffs.length) {
    Logger.log('✅ 残数が変わる会員はいません。そのまま既定にして問題ありません。');
  } else {
    Logger.log('⚠️ 残数が変わる会員: ' + diffs.length + '件');
    Logger.log('（増える＝1ヶ月まるごと来店が無く、繰越を取りこぼしていた方。減る＝要確認）');
    Logger.log('');
    var up = 0, down = 0;
    for (var d = 0; d < diffs.length; d++) {
      var x = diffs[d];
      var mark = (x.neo > x.old) ? '↑' : '↓要確認';
      if (x.neo > x.old) up++; else down++;
      Logger.log('  ' + mark + ' ' + x.name + '（' + x.when + '・月' + x.freq + '回）'
        + '  ' + (x.old < 0 ? '—' : x.old) + ' → ' + (x.neo < 0 ? '—' : x.neo) + ' 回'
        + (x.hasOpening ? '  ※棚卸しあり' : ''));
    }
    Logger.log('');
    Logger.log('増える: ' + up + '件 / 減る: ' + down + '件');
    Logger.log(down ? '❌ 減る会員がいます。原因を確認してから既定にしてください。'
      : '✅ 減る会員はいません（取りこぼしていた繰越が戻るだけ）。');
  }
  if (skipped.length) {
    Logger.log('');
    Logger.log('（点検できなかった会員 ' + skipped.length + '名）');
    for (var s = 0; s < skipped.length; s++) Logger.log('  - ' + skipped[s]);
  }
  Logger.log('══════════════════════════════════════════════');
}

// ===== TRIAL_BEGIN =====（設計90 段1〜3・ここから TRIAL_END までが体験の記録と招待。検査は印の間を丸ごと読む）
// ============================================================
// 設計90 段1〜3：トレーナーの紹介で受ける体験（招待 URL）と体験の記録（2026-12-07）
//   ・体験の記録の正本＝シート trial_log（1回の体験＝1行・鍵は B1 の予定 ID）。D1 へは個人情報を外した列だけを差分で写す
//   ・入口の券＝シート entry_tickets（鍵は持たない・SHA-256 だけ）。押さえは「ブロック_招待の仮押さえ」の予定
//   ・結果の知らせ＝シート trial_notices（1件1行・鍵＝体験 ID｜種類｜対象の日）
//   ・既定オフ3段：LB_TRIAL_LOG（記録）／LB_TRIAL_RESULT（結果の入力・知らせ）／LB_TRIAL_INVITE（off／list:<trainer_id,...>／on）
//     ★期限切れの掃除（lbTrialSweepTick）はスイッチが off でも動く（I-TRI4）
//   ★段4（HPB の取り込み）はここに無い。HPB の予定には行を作らず数えもしない（改訂7）
//   ★氏名・電話・LINE ID を Logger・応答（許可した欄の外）・通知の固定の語・例外の本文に出さない（I-TRI7・I-TRI14）
//   ★書き込みは全部 _lbTrialWithLock（_lbTakeWriteLock の同じロック）を通る（I-TRI11）
//   不変条件：ops/MODEL.md §3 I-TRI1〜I-TRI24
// ============================================================

var LB_TRIAL_BUILD = '2026-12-16a 設計90 §15 確定の知らせは宛先ごとに1回／前版 2026-12-07a 設計90 段1〜3（体験の記録・結果の入力と知らせ・招待 URL・既定オフ）';

var LB_TRIAL = {
  LOG_SHEET: 'trial_log', TICKET_SHEET: 'entry_tickets', NOTICE_SHEET: 'trial_notices',
  PROP_LOG: 'LB_TRIAL_LOG', PROP_RESULT: 'LB_TRIAL_RESULT', PROP_INVITE: 'LB_TRIAL_INVITE', STAT_PROP: 'LB_TRIAL_SWEEP',
  LOG_HEAD: ['trial_id', 'route', 'basis', 'hpb_id', 'kind', 'start_at', 'end_at', 'trainer_id', 'referrer_id', 'source', 'medium', 'campaign',
    'name', 'phone', 'line_user_id', 'attended', 'outcome', 'decline_reason', 'outcome_by', 'prev_outcome', 'customer_id', 'link_state',
    'result_at', 'nudged_at', 'nudged2_at', 'recheck_on', 'recheck_nudged_at', 'recheck_nudged_for', 'rev', 'person_key', 'repair', 'sent_rev',
    'created_at', 'line_ng', 'noshow_kept', 'reason_note'],
  //   ★後から足した列（末尾だけ）。今のシートの見出しに無くても読める・最初に書くときに見出しを足す（_lbTrialTable）
  LOG_LATE: ['reason_note'],
  //   ★D1 へ送る列（許可リスト）。name・phone・line_user_id・hpb_id・sent_rev・line_ng・noshow_kept・reason_note は送らない（I-TRI7・I-TRI22）
  D1_COLS: ['trial_id', 'route', 'basis', 'kind', 'start_at', 'end_at', 'trainer_id', 'referrer_id', 'source', 'medium', 'campaign',
    'attended', 'outcome', 'decline_reason', 'outcome_by', 'prev_outcome', 'customer_id', 'link_state',
    'result_at', 'nudged_at', 'nudged2_at', 'recheck_on', 'recheck_nudged_at', 'recheck_nudged_for', 'rev', 'person_key', 'repair', 'created_at'],
  TICKET_HEAD: ['ticket_id', 'kind', 'token_hash', 'created_by', 'trainer_id', 'start_at', 'end_at', 'expires_at', 'hold_b1_id', 'hold_tr_id',
    'status', 'used_line_hash', 'used_at', 'closed_at', 'notified_at', 'trial_id', 'repair_at', 'alerted_at', 'created_at', 'resv_id'],
  //   ★後から足した列（末尾だけ）。resv_id＝設計105 S3：D1 の予約ID（d1 で作った券だけ。ledger の券は空）
  TICKET_LATE: ['resv_id'],
  NOTICE_HEAD: ['notice_key', 'trial_id', 'kind', 'target_day', 'trainer_id', 'status', 'attempts', 'created_at', 'sending_at', 'sent_at', 'last_code',
    'resend_at', 'resend_by', 'resend_key', 'closed_by', 'closed_at', 'alerted_at'],
  //   ★後から足した列（末尾だけ）。alerted_at＝担当宛ての確定の知らせが dead／stuck になってオーナーへ知らせた時刻（1行に1回・I-TRI23）
  NOTICE_LATE: ['alerted_at'],
  BASIS: { coupon: 1, amount_only: 1, none: 1 },
  KINDS: { '体験': 1, 'カウンセリング': 1 },
  //   見送りの理由（決定0253）。鍵は変えない・表示名と並びだけ変えられる。鍵を消すときも古い行の表示のため残す
  //   ★複数選べる（2026-12-15 オーナー決定）。decline_reason に鍵をこの並びでカンマ区切り（例 'price,other'）。1つだけの古い行はそのまま読める
  //   ★［その他］を選んだときだけ、ひとこと（reason_note・NOTE_MAX 字まで・シートだけ＝D1・Logger・応答に出さない＝I-TRI22）
  REASONS: [['price', '料金'], ['access', '時間・距離'], ['schedule', '日程'], ['effect', '効果に不安'], ['other_gym', '他を検討'], ['family', '家族と相談'], ['other', 'その他']],
  REASON_OTHER: 'other', NOTE_MAX: 100,
  RECHECK_DAYS: [3, 7, 14], RECHECK_DEFAULT: 7, AUTO_DAYS: 30, MORNING_HOUR: 9,
  //   紹介 URL の slug（唯一の定義は worker/test/utm-referral.test.js・ここはその写し＝gas-trial-log.test.js が一致を見る）
  SLUGS: { A: 'tr_nakano', B: 'tr_suzuki', C: 'tr_oki' },
  HOLD_TITLE: 'ブロック_招待の仮押さえ', REPAIR_TITLE: 'ブロック_直し中',
  MARK_HOLD: 'channel：invite_hold', MARK_DONE: 'channel：trial_invite',
  RECON_MAX: 20, RECON_PAST_DAYS: 7, RECON_FUTURE_DAYS: 60,
  NOTICE_ENTER_MS: 210000, NOTICE_BUDGET_MS: 30000, NOTICE_MAX: 20, STUCK_MS: 600000, FAIL_MAX: 3, CONFIRM_RECOVER_MS: 30 * 60000,
  SWEEP_ENTER_MS: 180000, PUSH_MAX: 50, RATE_N: 20, RATE_WIN_S: 600,
  REPAIR_HOURS: 24, LEAD_MS: 3 * 3600000, SHORT_MS: 10 * 60000
};

// ------------------------------------------------------------ 文面（★スイッチを on にする前にオーナーが確かめる＝決定0253。料金は書かない）
var LB_TRIAL_TEXT = {
  confirmCustomer: '{name} 様\n\n体験のご予約を承りました。\n\n日時：{when}\n担当：{trainer}\n場所：パーソナルジムTOKOWAKA 吉祥寺\nhttps://maps.google.com/?cid=242651090825663109\n\nご都合が変わった場合は、このトークでご連絡ください。',
  remindCustomer: '{name} 様\n\n明日は体験のご予約日です。\n\n日時：{when}\n担当：{trainer}\n場所：パーソナルジムTOKOWAKA 吉祥寺\nhttps://maps.google.com/?cid=242651090825663109\n\nお気をつけてお越しください。',
  cancelCustomer: '{name} 様\n\n{when} の体験のご予約を取り消しました。\nご不明な点はこのトークでご連絡ください。',
  confirmStaff: '【招待の体験が確定しました】\n日時：{when}\n担当：{trainer}\nお名前：{name} 様\n違う方なら招待の一覧から取り消せます\n{link}',
  confirmNoLine: '【確定の知らせがお客様に届いていません】\n日時：{when}\nお名前：{name} 様\n友だち追加が無い可能性があります。お電話などでご連絡ください。',
  staffGroup: '【新規体験予約（招待）】\n\nお名前：{name} 様\n日時：{when}\n担当：{trainer}\n紹介：{referrer}\n\n流入元\nソース：{source}\nメディア：referral_trainer\nキャンペーン：trial_invite',
  memberTried: '【招待の URL を会員の方が開きました】\n{when} の招待は確定させていません（券はそのまま）。',
  expired: '【招待の期限が切れました】\n{when} の仮押さえを外しました。',
  resultNudge: '【体験の結果を入れてください】\n{list}\n{link}',
  recheckNudge: '【検討中の方の確かめ直し】\n{list}\n{link}',
  confirmStaffFail: '【招待の確定の知らせが担当に{state}】\n日時：{when}\n宛先：{to}\n担当へ直接お伝えください。',
  repairAlert: '【招待の予定の直しが必要です】\n券 …{tail}：{what}\nカレンダーを確かめてください。',
  overlapAlert: '【招待の体験の枠が重なっている恐れ】\n券 …{tail}：置き直す時間に別の予定があります。どちらかを動かしてください。'
};
function _lbTrialFill(tpl, v) {
  return String(tpl).replace(/\{(\w+)\}/g, function (m, k) { return v.hasOwnProperty(k) ? String(v[k]) : m; });
}

// ------------------------------------------------------------ スイッチ（Script Property・画面から足さない＝関数で切り替える）
function _lbTrialLogOn() { return String(_lbProp(LB_TRIAL.PROP_LOG) || '') === 'on'; }
function _lbTrialResultOn() { return String(_lbProp(LB_TRIAL.PROP_RESULT) || '') === 'on'; }
/** 招待を作れるか：off（既定）／list:<id,id>／on */
function _lbTrialInviteAllowed(trainerId) {
  var v = String(_lbProp(LB_TRIAL.PROP_INVITE) || '').replace(/^\s+|\s+$/g, '');
  if (v === 'on') return true;
  if (v.indexOf('list:') === 0) {
    var ids = v.slice(5).split(',');
    for (var i = 0; i < ids.length; i++) if (ids[i].replace(/\s/g, '') && ids[i].replace(/\s/g, '') === String(trainerId || '')) return true;
  }
  return false;
}
function lbTrialLogSetOn() { PropertiesService.getScriptProperties().setProperty(LB_TRIAL.PROP_LOG, 'on'); if (!_lbTrialSince()) _lbTrialStat('since', { at: _lbTrialNow() }); Logger.log('LB_TRIAL_LOG=on'); }
/** 記録を始めた時刻。見回りはこれより前に始まる予定に行を作らない（段1の開始日より前は作らない）。無ければ見回りの最初の回で今にする */
function _lbTrialSince() { var s = _lbTrialStatGet('since'); return s && Number(s.at) > 0 ? Number(s.at) : 0; }
function lbTrialLogSetOff() { PropertiesService.getScriptProperties().deleteProperty(LB_TRIAL.PROP_LOG); Logger.log('LB_TRIAL_LOG=off'); }
function lbTrialResultSetOn() { PropertiesService.getScriptProperties().setProperty(LB_TRIAL.PROP_RESULT, 'on'); Logger.log('LB_TRIAL_RESULT=on'); }
function lbTrialResultSetOff() { PropertiesService.getScriptProperties().deleteProperty(LB_TRIAL.PROP_RESULT); Logger.log('LB_TRIAL_RESULT=off'); }
/** 招待を1名で試す：lbTrialInviteSetList('C') のように trainer_id を渡す */
function lbTrialInviteSetList(ids) {
  var s = String(ids || '').replace(/[^A-Za-z0-9_,-]/g, '');
  if (!s) { Logger.log('trainer_id を渡してください'); return; }
  PropertiesService.getScriptProperties().setProperty(LB_TRIAL.PROP_INVITE, 'list:' + s); Logger.log('LB_TRIAL_INVITE=list:' + s);
}
/** 段3：招待を沖さんだけに開く（エディタから引数なしで押せる版。C＝沖さん＝LB_TRIAL.SLUGS の C: 'tr_oki'）。スクリプト プロパティの画面が50個超で読み取り専用のため（2026-12-15） */
function lbTrialInviteSetOki() { lbTrialInviteSetList('C'); }
/** 段3：招待をオーナーだけに開く（A＝中野＝オーナー＝LB_TRIAL.SLUGS の A: 'tr_nakano'）。オーナーが先に自分で URL を発行して中身を確かめる（2026-12-15） */
function lbTrialInviteSetOwner() { lbTrialInviteSetList('A'); }
/** 段3：オーナーが確かめた後に沖さんも開く（A＝中野・C＝沖さん＝LB_TRIAL.SLUGS の A: 'tr_nakano'・C: 'tr_oki'） */
function lbTrialInviteSetOwnerOki() { lbTrialInviteSetList('A,C'); }
function lbTrialInviteSetOn() { PropertiesService.getScriptProperties().setProperty(LB_TRIAL.PROP_INVITE, 'on'); Logger.log('LB_TRIAL_INVITE=on'); }
function lbTrialInviteSetOff() { PropertiesService.getScriptProperties().deleteProperty(LB_TRIAL.PROP_INVITE); Logger.log('LB_TRIAL_INVITE=off'); }

// ------------------------------------------------------------ 小道具
function _lbTrialNow() { return new Date().getTime(); }
function _lbTrialSha(s) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8), hex = '';
  for (var i = 0; i < b.length; i++) { var h = ((b[i] < 0 ? b[i] + 256 : b[i])).toString(16); hex += (h.length < 2 ? '0' : '') + h; }
  return hex;
}
/** 鍵：Utilities.getUuid() を2つつないだ乱数（244 ビット）を base64url。表には持たない */
function _lbTrialNewToken() {
  var hex = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''), bytes = [];
  for (var i = 0; i + 1 < hex.length; i += 2) { var v = parseInt(hex.substr(i, 2), 16); bytes.push(v > 127 ? v - 256 : v); }
  return String(Utilities.base64EncodeWebSafe(bytes)).replace(/=+$/, '');
}
function _lbTrialYmd(ms) { var p = _lbJstParts(ms); return p.y + '-' + ('0' + (p.mo + 1)).slice(-2) + '-' + ('0' + p.d).slice(-2); }
function _lbTrialYm(ms) { return _lbTrialYmd(ms).slice(0, 7); }
function _lbTrialDay0(ymd) { var a = String(ymd).split('-'); return _lbJstMs(Number(a[0]), Number(a[1]) - 1, Number(a[2]), 0, 0); }
function _lbTrialAddDays(ymd, n) { return _lbTrialYmd(_lbTrialDay0(ymd) + n * 86400000 + 3600000); }
function _lbTrialWhen(ms) {
  var p = _lbJstParts(ms), w = ['日', '月', '火', '水', '木', '金', '土'][new Date(_lbJstMs(p.y, p.mo, p.d, 12, 0)).getUTCDay()];
  return (p.mo + 1) + '/' + p.d + '（' + w + '）' + ('0' + p.h).slice(-2) + ':' + ('0' + p.mi).slice(-2);
}
function _lbTrialWhenRange(startMs) {
  //   体験の表示は開始＋SETTINGS.TRIAL_SHOWN_MINUTES（75分・設計92・2026-12-08 オーナー決定・押さえる90分は見せない）。読めなければ60分（今までの表示）
  var _tm = SETTINGS.TRIAL_SHOWN_MINUTES;
  if (typeof _tm !== 'number' || !isFinite(_tm) || _tm <= 0) _tm = SETTINGS.SESSION_MINUTES;
  var e = _lbJstParts(startMs + _tm * 60000);
  return _lbTrialWhen(startMs) + '〜' + ('0' + e.h).slice(-2) + ':' + ('0' + e.mi).slice(-2);
}
function _lbTrialSlugOf(trainerId) { return LB_TRIAL.SLUGS.hasOwnProperty(String(trainerId)) ? LB_TRIAL.SLUGS[String(trainerId)] : ''; }
function _lbTrialTrainerOfSlug(slug) {
  for (var k in LB_TRIAL.SLUGS) if (LB_TRIAL.SLUGS.hasOwnProperty(k) && LB_TRIAL.SLUGS[k] === String(slug)) return k;
  return '';
}
function _lbTrialTrainerName(id) { var t = _lbTrainerById(String(id || '')); return t ? t.name : ''; }
function _lbTrialSurname(id) { return _lbTrialTrainerName(id).split(' ')[0]; }
function _lbTrialTail(id) { return String(id || '').slice(-4); }
function _lbTrialLink(tab) { return _lbNudgeLiffUrl() + '?tab=' + tab; }
function _lbTrialStaging() { return _lbIsStaging() ? '[TEST] ' : ''; }

/** 書き込みのロック（I-TRI11）。取れなければ { busy:true }＝呼ぶ側は何も書かない。既に持っていれば取り直さない */
function _lbTrialWithLock(fn) {
  var _wl = _lbTakeWriteLock('trial');
  if (!_wl.got) { return { busy: true }; }
  var lock = _wl.lock;
  try { return { busy: false, value: fn() }; }
  finally { if (_wl.owned) lock.releaseLock(); }
}

// ------------------------------------------------------------ シート（見出しが決めた形と違えば読まない＝例外）
//   ★無ければ作らない（読むだけの処理・日次点検・掃除が本番のブックにシートを足さない）。最初に書くときに見出しを書いて作る
//   ★late＝後から末尾に足した列の数。今のシートにその見出しが無ければ（空・列そのものが無い）空として読み、最初に書くときに見出しを足す
//     途中の列が違う・後の列だけ在って前が無い、は今までどおり読まない（例外）
function _lbTrialTable(name, head, late) {
  var ss = _lbSs(), sh = ss.getSheetByName(name);
  if (!sh) return { sh: null, name: name, head: head, rows: [] };
  var nc = head.length;
  if (typeof sh.getMaxColumns === 'function') nc = Math.min(nc, Number(sh.getMaxColumns()) || 0);
  var h = nc > 0 ? sh.getRange(1, 1, 1, nc).getValues()[0] : [];
  var base = head.length - (late || 0), short = false;
  for (var i = 0; i < head.length; i++) {
    var hv = i < nc ? String(h[i]) : '';
    if (hv === head[i]) { if (short) throw new Error('TRIAL_BAD_HEAD'); continue; }
    if (i >= base && hv === '') { short = true; continue; }
    throw new Error('TRIAL_BAD_HEAD');
  }
  var rows = [], last = sh.getLastRow();
  if (last >= 2 && nc > 0) {
    var v = sh.getRange(2, 1, last - 1, nc).getValues();
    for (var r = 0; r < v.length; r++) { var o = { _r: r + 2 }; for (var c = 0; c < head.length; c++) o[head[c]] = c < nc ? v[r][c] : ''; rows.push(o); }
  }
  return { sh: sh, name: name, head: head, rows: rows, headShort: short };
}
function _lbTrialSave(t, o) {
  if (!t.sh) {
    var ss = _lbSs();
    t.sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name);
    if (t.sh.getLastRow() < 1) t.sh.getRange(1, 1, 1, t.head.length).setValues([t.head]);
  }
  if (t.headShort) {
    //   後から足した列の見出しを書く（列が足りなければ足す）。前の列の見出しは読んだときに一致を確かめてある
    if (typeof t.sh.getMaxColumns === 'function') { var mc = Number(t.sh.getMaxColumns()) || 0; if (mc < t.head.length) t.sh.insertColumnsAfter(Math.max(mc, 1), t.head.length - mc); }
    t.sh.getRange(1, 1, 1, t.head.length).setValues([t.head]);
    t.headShort = false;
  }
  var arr = [];
  for (var c = 0; c < t.head.length; c++) arr.push(o.hasOwnProperty(t.head[c]) && o[t.head[c]] != null ? o[t.head[c]] : '');
  if (o._r) { t.sh.getRange(o._r, 1, 1, t.head.length).setValues([arr]); return o; }
  t.sh.appendRow(arr);
  o._r = t.sh.getLastRow();
  t.rows.push(o);
  return o;
}
function _lbTrialFind(t, col, val) {
  for (var i = 0; i < t.rows.length; i++) if (String(t.rows[i][col]) === String(val) && String(val) !== '') return t.rows[i];
  return null;
}
function _lbTrialLogT() { return _lbTrialTable(LB_TRIAL.LOG_SHEET, LB_TRIAL.LOG_HEAD, LB_TRIAL.LOG_LATE.length); }
function _lbTrialTicketT() { return _lbTrialTable(LB_TRIAL.TICKET_SHEET, LB_TRIAL.TICKET_HEAD, LB_TRIAL.TICKET_LATE.length); }
function _lbTrialNoticeT() { return _lbTrialTable(LB_TRIAL.NOTICE_SHEET, LB_TRIAL.NOTICE_HEAD, LB_TRIAL.NOTICE_LATE.length); }

// ------------------------------------------------------------ 数の記録（LB_TRIAL_SWEEP・数と時刻だけ）
function _lbTrialStat(section, o) {
  try {
    var p = PropertiesService.getScriptProperties();
    var all = null; try { all = JSON.parse(p.getProperty(LB_TRIAL.STAT_PROP) || 'null'); } catch (e) { all = null; }
    if (!all || typeof all !== 'object') all = {};
    var cur = all[section] && typeof all[section] === 'object' ? all[section] : {};
    for (var k in o) if (o.hasOwnProperty(k)) cur[k] = o[k];
    all[section] = cur;
    p.setProperty(LB_TRIAL.STAT_PROP, JSON.stringify(all));
  } catch (e2) {}
}
function _lbTrialStatAdd(section, key, n) {
  try {
    var p = PropertiesService.getScriptProperties();
    var all = null; try { all = JSON.parse(p.getProperty(LB_TRIAL.STAT_PROP) || 'null'); } catch (e) { all = null; }
    if (!all || typeof all !== 'object') all = {};
    var day = _lbTrialYmd(_lbTrialNow()), cur = all[section] && typeof all[section] === 'object' ? all[section] : {};
    if (cur.day !== day) cur = { day: day };
    cur[key] = Number(cur[key] || 0) + (n == null ? 1 : n);
    all[section] = cur;
    p.setProperty(LB_TRIAL.STAT_PROP, JSON.stringify(all));
  } catch (e2) {}
}
function _lbTrialStatGet(section) {
  try { var all = JSON.parse(_lbProp(LB_TRIAL.STAT_PROP) || 'null'); return (all && all[section]) || null; } catch (e) { return null; }
}

// ============================================================ trial_log に書く唯一の入口（I-TRI1・basis の守り）
/**
 * 行を作る・直す。★段1〜3 は basis を引数で受け取らない：作るときは常に 'none'（段4 で HPB の経路だけ別の引数を足す）
 *   fields に basis を含めて渡したら書かない（BAD_BASIS を数える）。rev は書くたび +1
 */
function _lbTrialRowPut(t, fields) {
  if (!fields || !fields.trial_id) return null;
  if (fields.hasOwnProperty('basis')) { _lbTrialStatAdd('guard', 'badBasis'); return null; }
  var row = _lbTrialFind(t, 'trial_id', fields.trial_id);
  var basis = row ? String(row.basis || '') : 'none';
  if (!LB_TRIAL.BASIS[basis]) { _lbTrialStatAdd('guard', 'badBasis'); return null; }
  if (!row) {
    row = { trial_id: String(fields.trial_id), basis: 'none', rev: 0, sent_rev: 0, created_at: _lbTrialNow() };
    for (var k in fields) if (fields.hasOwnProperty(k)) row[k] = fields[k];
    row.person_key = _lbTrialPersonKey(t, row.phone, row.line_user_id);
  } else {
    for (var k2 in fields) if (fields.hasOwnProperty(k2) && k2 !== 'trial_id') row[k2] = fields[k2];
  }
  row.rev = Number(row.rev || 0) + 1;
  return _lbTrialSave(t, row);
}
/** 同じ人の行に同じ乱数（電話・そのハッシュからは作らない＝I-TRI10） */
function _lbTrialPersonKey(t, phone, lineId) {
  var p = _lbNormPhone(phone), l = String(lineId || '');
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (!r.person_key) continue;
    if ((p && _lbNormPhone(r.phone) === p) || (l && String(r.line_user_id || '') === l)) return String(r.person_key);
  }
  return 'P' + String(Utilities.getUuid()).replace(/-/g, '');
}

// ============================================================ 経路：枠を作る（makeAdminBooking から・ロックの中）
/** 体験の枠を作った直後に1行（route=admin）。紹介者＝作った人（Q4）。失敗しても枠の作成は変えない */
function _lbTrialOnAdmin(trainer, g, b1Event, custName) {
  try {
    if (!_lbTrialLogOn() || !b1Event) return false;
    var id = String(b1Event.getId());
    var by = String((trainer && trainer.trainerId) || '');
    var r = _lbTrialWithLock(function () {
      var t = _lbTrialLogT();
      if (_lbTrialFind(t, 'trial_id', id)) return 'exists';
      _lbTrialRowPut(t, { trial_id: id, route: 'admin', kind: '体験', start_at: g.start.getTime(), end_at: g.end.getTime(), trainer_id: String(g.tr.id),
        referrer_id: by, source: _lbTrialSlugOf(by) || 'unknown', medium: 'referral_trainer', campaign: 'admin_hold', name: sanitizeCell(custName) });
      return 'ok';
    });
    if (r.busy) _lbTrialStatAdd('route', 'busy');
    return !r.busy;
  } catch (e) { _lbTrialStatAdd('route', 'fail'); Logger.log('体験の記録（枠を作る）で例外: ' + String((e && e.name) || 'Error')); return false; }
}

// ============================================================ 経路：Web（コード.js makeReservation から・ロックの中）
function _lbTrialOnWeb(params, assigned, start, end, b1Event) {
  try {
    if (!_lbTrialLogOn() || !b1Event) return false;
    var id = String(b1Event.getId());
    var src = String((params && params.utmSource) || 'direct');
    var ref = '';
    if (src.indexOf('tr_') === 0) { ref = _lbTrialTrainerOfSlug(src); if (!ref) _lbTrialStatAdd('route', 'refUnmatched'); }
    var r = _lbTrialWithLock(function () {
      var t = _lbTrialLogT();
      if (_lbTrialFind(t, 'trial_id', id)) return 'exists';
      _lbTrialRowPut(t, { trial_id: id, route: 'web', kind: '体験', start_at: start.getTime(), end_at: end.getTime(), trainer_id: String(assigned.id),
        referrer_id: ref, source: sanitizeCell(src).slice(0, 64), medium: sanitizeCell(String(params.utmMedium || 'none')).slice(0, 64),
        campaign: sanitizeCell(String(params.utmCampaign || 'none')).slice(0, 64), name: sanitizeCell(params.customerName), phone: sanitizeCell(params.customerPhone) });
      return 'ok';
    });
    if (r.busy) _lbTrialStatAdd('route', 'busy');
    return !r.busy;
  } catch (e) { _lbTrialStatAdd('route', 'fail'); Logger.log('体験の記録（Web）で例外: ' + String((e && e.name) || 'Error')); return false; }
}

// ============================================================ 招待：期限（決定0253・§5）
/** 前日17:00 より前に作った券＝min(作った時刻＋24時間, 前日17:00)／前日17:00〜開始の3時間前＝min(作った時刻＋24時間, 開始の3時間前)／それより後＝TOO_LATE */
function _lbTrialInviteExpiry(createdMs, startMs) {
  var p = _lbJstParts(startMs);
  var prev17 = _lbJstMs(p.y, p.mo, p.d - 1, 17, 0);
  var lead = startMs - LB_TRIAL.LEAD_MS;
  if (createdMs > lead) return { ok: false, code: 'TOO_LATE' };
  var cap24 = createdMs + 24 * 3600000;
  if (createdMs < prev17) return { ok: true, expiresMs: Math.min(cap24, prev17) };
  return { ok: true, expiresMs: Math.min(cap24, lead) };
}

// ------------------------------------------------------------ カレンダーの1組（I-TRI12・I-TRI16）
function _lbTrialCalTr(trainerId) { var tr = _lbTrainerById(String(trainerId || '')); return tr ? CalendarApp.getCalendarById(tr.email) : null; }
function _lbTrialEv(cal, id) { if (!cal || !id) return null; try { return cal.getEventById(String(id)) || null; } catch (e) { return null; } }
function _lbTrialDesc(ev) { try { return String(ev.getDescription() || ''); } catch (e) { return ''; } }
/** 券の予定か：説明欄の印・券 ID・開始と終わりが券と全部合う（mark＝MARK_HOLD／MARK_DONE／null＝どちらでも） */
function _lbTrialEvMatches(ev, tk, mark) {
  if (!ev) return false;
  var d = _lbTrialDesc(ev);
  if (d.indexOf('券：' + tk.ticket_id) < 0) return false;
  if (d.indexOf('担当：' + _lbTrialTrainerName(tk.trainer_id)) < 0) return false;
  var hasHold = d.indexOf(LB_TRIAL.MARK_HOLD) >= 0, hasDone = d.indexOf(LB_TRIAL.MARK_DONE) >= 0;
  if (mark === LB_TRIAL.MARK_HOLD && !hasHold) return false;
  if (mark === LB_TRIAL.MARK_DONE && !hasDone) return false;
  if (!mark && !hasHold && !hasDone) return false;
  try { if (ev.getStartTime().getTime() !== Number(tk.start_at) || ev.getEndTime().getTime() !== Number(tk.end_at)) return false; } catch (e) { return false; }
  return true;
}
//   ★設計105 S3：d1 で作った券（resv_id あり）は説明欄の最後に lbrid の行を残す（確定・直しの書き換えでも消さない・§4-1）
function _lbTrialHoldDesc(tk, mark, by, extra) {
  var d = '担当：' + _lbTrialTrainerName(tk.trainer_id) + '\n' + mark + '\n券：' + tk.ticket_id + (extra ? '\n' + extra : '') + '\n作成：' + by;
  return tk.resv_id ? _lbDescWithRid(d, String(tk.resv_id)) : d;
}
/** 券に保存した ID の2件だけを消す。2件とも印・券・担当・時刻が合うときだけ。合わなければ何も消さず false（I-TRI16）
 *  ★設計105 S3：呼び手はロックの中。モードを読み（rg＝呼び手が読んだもの）、d1 は消す前に Worker で trial_release（券ごとに1つの op）
 *    断り・分からない → 何も消さず { ok:false, code }（呼び手は今の「消せなかった」と同じ扱い＝次の回にやり直す） */
function _lbTrialDeletePair(tk, mark, rg) {
  rg = rg || _lbResvGate();
  if (rg.refuse) return { ok: false, code: String(rg.refuse.code || 'BUSY') };
  var b1 = _lbTrialEv(CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1), tk.hold_b1_id);
  var tr = _lbTrialEv(_lbTrialCalTr(tk.trainer_id), tk.hold_tr_id);
  var okB1 = !b1 || _lbTrialEvMatches(b1, tk, mark), okTr = !tr || _lbTrialEvMatches(tr, tk, mark);
  if (!okB1 || !okTr) return { ok: false, code: 'MISMATCH', b1: !!b1, tr: !!tr };
  var cf = null;
  if (rg.mode === 'd1') {
    cf = _lbS3ReleaseConfirm('trial_release', 'TR' + String(tk.ticket_id), 'system',
      tk.resv_id ? { reservationId: String(tk.resv_id) } : { b1EventId: String(tk.hold_b1_id || '') }, Number(tk.start_at), true);
    if (!cf.ok) return { ok: false, code: String(cf.res.code || 'BUSY') };
  }
  var fail = 0, fB1 = false, fTr = false;
  if (b1) { try { b1.deleteEvent(); } catch (e) { fail++; fB1 = true; } }
  if (tr) { try { tr.deleteEvent(); } catch (e2) { fail++; fTr = true; } }
  //   ★d1 で D1 を取り消した後は、予定が消せなくても・ack が届かなくても券を閉じてよい（ok）：残りは outbox の job を拾い役が当てる。
  //     ここで失敗を返すと券が open のまま残り、D1 では空いた枠に招待を確定できてしまう（関門② 中2）
  if (cf) { var _ap = _lbS3ReleaseApply(cf, { cal_b1: !fB1, cal_trainer: !fTr }); return { ok: true, b1: !!b1, tr: !!tr, left: fail > 0 || !_ap }; }
  return fail ? { ok: false, code: 'DELETE_FAILED' } : { ok: true, b1: !!b1, tr: !!tr };
}

// ============================================================ 招待：作る（トレーナー）
function trialInviteCreate(trainer, body) {
  if (!trainer) return { success: false, code: 'FORBIDDEN' };
  if (!_lbTrialInviteAllowed(trainer.trainerId)) return { success: false, code: 'NOT_OPEN' };
  var r = _lbTrialWithLock(function () {
    //   ★設計105 S3：モードを読む（ロックの後）
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var g = _lbAdminSlotGuard(trainer, body.trainerId, body.startISO, '体験', _rg.mode === 'd1');
    if (!g.ok) return { success: false, code: g.code, message: g.message };
    var now = _lbTrialNow();
    var exp = _lbTrialInviteExpiry(now, g.start.getTime());
    if (!exp.ok) return { success: false, code: exp.code };
    var token = _lbTrialNewToken();
    var tk = { ticket_id: 'T' + Utilities.formatDate(new Date(now), SETTINGS.TIMEZONE, 'yyyyMMddHHmmss') + String(Utilities.getUuid()).replace(/-/g, '').slice(0, 6),
      kind: 'trial_invite', token_hash: _lbTrialSha(token), created_by: String(trainer.trainerId || ''), trainer_id: String(g.tr.id),
      start_at: g.start.getTime(), end_at: g.end.getTime(), expires_at: exp.expiresMs, status: 'open', created_at: now };
    var by = String(trainer.name || '') + '(' + String(trainer.trainerId || '') + ')';
    var desc = _lbTrialHoldDesc(tk, LB_TRIAL.MARK_HOLD, by);
    var title = _lbTrialStaging() + LB_TRIAL.HOLD_TITLE;
    var b1, tev = null;
    if (_rg.mode === 'd1') {   // 設計105 §4-1：Worker で trial_hold → B1 の重なり（NG は void）→ 2つの予定（lbrid・印・担当のカレンダーも必須）→ ack commit
      var _h = _lbS3Hold({ op: 'trial_hold', opId: body.opId, trainer: trainer, g: g, b1Title: title, trTitle: title, desc: desc, bookType: '体験', guest: '', channel: 'trial_hold', needTrainer: true });
      if (!_h.ok) return _h.res;
      b1 = _h.b1Ev; tev = _h.trEv; tk.resv_id = _h.rid;
    } else {
    b1 = g.calB1.createEvent(title, g.start, g.end, { description: desc });
    var tcal = CalendarApp.getCalendarById(g.tr.email);
    try { tev = tcal ? tcal.createEvent(title, g.start, g.end, { description: desc }) : null; } catch (eT) { tev = null; }
    if (!tev) { try { b1.deleteEvent(); } catch (eD) {} return { success: false, code: 'BUSY' }; }   // 1組で置けなければ何も残さない
    }
    tk.hold_b1_id = String(b1.getId()); tk.hold_tr_id = String(tev.getId());
    _lbTrialSave(_lbTrialTicketT(), tk);
    Logger.log('trialInviteCreate: 券 …' + _lbTrialTail(tk.ticket_id));
    return { success: true, url: _lbNudgeLiffUrl() + '?inv=' + token, expiresAt: tk.expires_at, expiresLabel: _lbTrialWhen(tk.expires_at),
      startLabel: _lbTrialWhenRange(tk.start_at), short: (tk.expires_at - now) < LB_TRIAL.SHORT_MS };
  });
  if (r.busy) return _lbWlBusy();
  if (r.value && r.value.success) { try { _lbScheduleCalSync(); } catch (e) {} }
  return _lbTrialPick(r.value, ['success', 'code', 'message', 'url', 'expiresAt', 'expiresLabel', 'startLabel', 'short']);
}
/** 応答の鍵の許可リスト（I-TRI14） */
function _lbTrialPick(o, keys) {
  var out = {};
  for (var i = 0; i < keys.length; i++) if (o && o.hasOwnProperty(keys[i])) out[keys[i]] = o[keys[i]];
  return out;
}

// ------------------------------------------------------------ 招待：開く・確定（LINE でログインした人なら誰でも＝Q8）
function _lbTrialRate(lineUserId) {
  try {
    var c = CacheService.getScriptCache(), k = 'trv_' + _lbTrialSha('rate:' + lineUserId).slice(0, 32);
    var n = Number(c.get(k) || 0) + 1;
    c.put(k, String(n), LB_TRIAL.RATE_WIN_S);
    return n <= LB_TRIAL.RATE_N;
  } catch (e) { return true; }
}
function _lbTrialIsMember(lineUserId) {
  var rec = getCustomerByLine(lineUserId);
  return !!(rec && String(rec.data[MAP_COL.AUTH_STATE - 1]) === 'verified');
}
function _lbTrialTicketByToken(t, inv) {
  var s = String(inv || '');
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(s)) return null;
  return _lbTrialFind(t, 'token_hash', _lbTrialSha(s));
}
function _lbTrialOpenView(tk, lineUserId, nowMs) {
  var view = { success: true, state: 'invalid' };
  if (!tk) return view;
  var mine = String(tk.used_line_hash || '') === _lbTrialSha('line:' + lineUserId);
  var st = String(tk.status);
  if (st === 'open' && nowMs <= Number(tk.expires_at)) view.state = 'open';
  else if ((st === 'used' || st === 'repair_required') && mine) view.state = 'done';
  if (view.state !== 'invalid') { view.startLabel = _lbTrialWhenRange(Number(tk.start_at)); view.trainerName = _lbTrialTrainerName(tk.trainer_id); view.place = SETTINGS.GYM_NAME; }
  return view;
}
function trialInviteOpen(lineUserId, inv) {
  if (!_lbTrialRate(lineUserId)) return _lbWlBusy();
  var t; try { t = _lbTrialTicketT(); } catch (e) { return { success: true, state: 'invalid' }; }
  var tk0 = _lbTrialTicketByToken(t, inv);
  //   ★招待のスイッチ（作った人に開いているか）が off なら、既にある URL も開かない・確定させない（関門② 高1・設計 §10）。掃除は別（off でも動く）
  if (tk0 && !_lbTrialInviteAllowed(tk0.created_by)) return { success: false, code: 'NOT_OPEN' };
  var v = _lbTrialOpenView(tk0, lineUserId, _lbTrialNow());
  if (v.state === 'open' && _lbTrialIsMember(lineUserId)) v.state = 'member';
  return _lbTrialPick(v, ['success', 'code', 'state', 'startLabel', 'trainerName', 'place']);
}
function _lbTrialName(s) { return String(sanitizeCell(String(s == null ? '' : s).replace(/[\r\n_]+/g, ' ').replace(/^[\s　]+|[\s　]+$/g, ''))).replace(/様+$/, ''); }
function trialInviteConfirm(lineUserId, body) {
  if (!_lbTrialRate(lineUserId)) return _lbWlBusy();
  var last = _lbTrialName(body.lastName), first = _lbTrialName(body.firstName), phone = _lbNormPhone(body.phone);
  if (!last || !first || last.length > 30 || first.length > 30) return { success: false, code: 'BAD_NAME' };
  if (phone.length < 9 || phone.length > 11) return { success: false, code: 'BAD_PHONE' };
  if (_lbTrialIsMember(lineUserId)) { _lbTrialMemberTried(body.inv); return { success: false, code: 'MEMBER' }; }
  var name = last + ' ' + first, now = _lbTrialNow(), lineHash = _lbTrialSha('line:' + lineUserId);
  var out = null;
  var r = _lbTrialWithLock(function () {
    var tt = _lbTrialTicketT(), tk = _lbTrialTicketByToken(tt, body.inv);
    if (!tk) return { success: false, code: 'INVALID' };
    if (!_lbTrialInviteAllowed(tk.created_by)) return { success: false, code: 'NOT_OPEN' };   // 関門② 高1（ロックの中で読み直す）
    if ((String(tk.status) === 'used' || String(tk.status) === 'repair_required') && String(tk.used_line_hash) === lineHash) return { success: true, already: true };
    if (String(tk.status) !== 'open') return { success: false, code: 'INVALID' };
    if (now > Number(tk.expires_at)) return { success: false, code: 'EXPIRED' };
    var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1), tcal = _lbTrialCalTr(tk.trainer_id);
    var b1 = _lbTrialEv(calB1, tk.hold_b1_id), tr = _lbTrialEv(tcal, tk.hold_tr_id);
    if (!_lbTrialEvMatches(b1, tk, LB_TRIAL.MARK_HOLD) || !_lbTrialEvMatches(tr, tk, LB_TRIAL.MARK_HOLD)) {
      //   押さえが無い・時刻が違う → 確定させない。両方とも無いときだけ expired（残っている片方は消さない＝見回りが直す）
      if (!b1 && !tr) { tk.status = 'expired'; tk.closed_at = now; _lbTrialSave(tt, tk); }
      return { success: false, code: 'EXPIRED' };
    }
    var by = '紹介：' + String(tk.created_by);
    var titleB1 = _lbTrialStaging() + '[RESERVED] 体験_' + _lbTrialSurname(tk.trainer_id) + '_' + _lbWithSama(name) + '_line';
    var titleTr = _lbTrialStaging() + '✅ ' + name + '様｜体験_line';
    var desc = _lbTrialHoldDesc(tk, LB_TRIAL.MARK_DONE, String(tk.created_by), by);
    var oldT = String(b1.getTitle()), oldD = _lbTrialDesc(b1);
    try { b1.setTitle(titleB1); b1.setDescription(desc); } catch (eB) { try { b1.setTitle(oldT); b1.setDescription(oldD); } catch (eB2) {} return { success: false, code: 'BUSY' }; }
    var trOk = true;
    try { tr.setTitle(titleTr); tr.setDescription(desc); } catch (eT) { trOk = false; }
    tk.used_line_hash = lineHash; tk.used_at = now; tk.trial_id = String(b1.getId());
    var lt = _lbTrialLogT();
    if (!trOk) {
      //   担当の cal が失敗 → B1 を元に戻す。戻すのも失敗したら直し中（B1 は確定の形のまま＝お客様の予約は在る）
      try { b1.setTitle(oldT); b1.setDescription(oldD); tk.used_line_hash = ''; tk.used_at = ''; tk.trial_id = ''; return { success: false, code: 'BUSY' }; }
      catch (eR) { tk.status = 'repair_required'; tk.repair_at = now; }
    } else { tk.status = 'used'; }
    _lbTrialSave(tt, tk);
    //   ★招待の確定は LB_TRIAL_LOG が off でも記録する（招待は LB_TRIAL_INVITE で開く機能・記録が無いと結果も知らせも作れない）
    _lbTrialRowPut(lt, { trial_id: tk.trial_id, route: 'invite', kind: '体験', start_at: Number(tk.start_at), end_at: Number(tk.end_at),
      trainer_id: String(tk.trainer_id), referrer_id: String(tk.created_by), source: _lbTrialSlugOf(tk.created_by) || 'unknown',
      medium: 'referral_trainer', campaign: 'trial_invite', name: name, phone: phone, line_user_id: String(lineUserId),
      repair: tk.status === 'repair_required' ? 'cal_pair' : '' });
    out = { tk: tk, name: name };
    return tk.status === 'used' ? { success: true } : { success: true, pending: true };
  });
  if (r.busy) return _lbWlBusy();
  var res = r.value || { success: false, code: 'SERVER_ERROR' };
  if (out) {
    try { _lbScheduleCalSync(); } catch (e) {}
    if (out.tk.status === 'used') _lbTrialSendConfirm(out.tk, out.name, String(lineUserId));
    else _lbTrialRepairAlert(out.tk, '担当のカレンダーだけが仮押さえのまま');
  }
  return _lbTrialPick(res, ['success', 'code', 'already', 'pending']);
}
/** 確定の LINE：本人・担当と紹介者（同じなら1通）・スタッフグループ。宛先ごとに最大1回（I-TRI23・設計90 §15）
 *   ①ロックの中で宛先ごとの作業（trial_notices・鍵＝<trial_id>|c_cust|日・c_staff.<id>・c_group）を sending で置く。鍵が在る宛先は送らない
 *   ②ロックの外で送る ③ロックの中で結果を書く（書けなければ sending のまま＝10分で stuck・送り直さない）
 *   ★印（作業の行）を送る前に置くので、送った直後に落ちても2通目は出ない。①が取れなければ送らない（見回りが拾う） */
function _lbTrialSendConfirm(tk, name, lineUserId) {
  var picked = [];
  var r;
  try {
    r = _lbTrialWithLock(function () {
      var nt = _lbTrialNoticeT(), now = _lbTrialNow();
      picked = _lbTrialConfirmReserve(nt, tk, now, 'sending');
      var tt = _lbTrialTicketT(), x = _lbTrialFind(tt, 'ticket_id', tk.ticket_id);
      if (x && !x.notified_at) { x.notified_at = now; _lbTrialSave(tt, x); }
      return true;
    });
  } catch (e) { _lbTrialStatAdd('confirm', 'readFail'); return; }
  if (r.busy) { _lbTrialStatAdd('confirm', 'lockMiss'); return; }
  var info = { name: name, line: String(lineUserId), start_at: Number(tk.start_at), trainer_id: String(tk.trainer_id), referrer_id: String(tk.created_by), ng: false };
  _lbTrialConfirmFinish(_lbTrialConfirmDeliver(picked.map(function (p) { p.info = info; return p; }), 0));
}
/** 確定の知らせの宛先（本人・担当と紹介者・スタッフグループ）。鍵が無い宛先だけ status で置いて返す。ロックの中で呼ぶ */
function _lbTrialConfirmReserve(nt, tk, now, status) {
  var day = _lbTrialYmd(Number(tk.start_at)), tid = String(tk.trial_id), out = [];
  var tg = [{ kind: 'c_cust', rid: '' }];
  var ids = [String(tk.trainer_id)]; if (String(tk.created_by) && ids.indexOf(String(tk.created_by)) < 0) ids.push(String(tk.created_by));
  for (var i = 0; i < ids.length; i++) tg.push({ kind: 'c_staff', rid: ids[i] });
  tg.push({ kind: 'c_group', rid: '' });
  for (var j = 0; j < tg.length; j++) {
    var key = tid + '|' + tg[j].kind + (tg[j].rid ? '.' + tg[j].rid : '') + '|' + day;
    if (_lbTrialFind(nt, 'notice_key', key)) continue;
    _lbTrialSave(nt, { notice_key: key, trial_id: tid, kind: tg[j].kind, target_day: day, trainer_id: tg[j].rid, status: status, attempts: 0, created_at: now, sending_at: status === 'sending' ? now : '' });
    out.push({ key: key, kind: tg[j].kind, rid: tg[j].rid, trial_id: tid });
  }
  return out;
}
/** 送った結果を作業の状態に：届いた sent／届かないと決まった（400番台）dead／届いたか分からない（例外・応答が読めない）stuck／ほか failed */
function _lbTrialConfirmVerdict(pr) {
  if (pr.ok) return 'sent';
  var c = String(pr.code);
  if (pr.uncertain || pr.code === 'EXCEPTION') return 'stuck:' + c;
  if (typeof pr.code === 'number' && pr.code >= 400 && pr.code < 500 && pr.code !== 429) return 'dead:' + c;
  return 'fail:' + c;
}
/** ロックの外で送る。本人を先に（400番台なら担当への知らせに「届いていない」を添える）。t0 があれば予算を過ぎた分は送らずに戻す */
function _lbTrialConfirmDeliver(picked, t0) {
  var order = { c_cust: 0, c_staff: 1, c_group: 2 };
  picked = picked.slice().sort(function (a, b) { return order[a.kind] - order[b.kind]; });
  var res = { results: {}, ng: [], meta: {} };
  for (var i = 0; i < picked.length; i++) {
    var p = picked[i], f = p.info, pr;
    if (t0 && _lbTrialNow() - t0 > LB_TRIAL.NOTICE_BUDGET_MS) { res.results[p.key] = 'unsent'; continue; }
    var when = _lbTrialWhenRange(f.start_at), trainer = _lbTrialTrainerName(f.trainer_id);
    try {
      if (p.kind === 'c_cust') {
        pr = f.line ? _lbPushOnce(f.line, _lbTrialFill(LB_TRIAL_TEXT.confirmCustomer, { name: f.name, when: when, trainer: trainer }), { purpose: 'trial_confirm' }) : { ok: false, code: 'NO_TO' };
        if (!pr.ok && typeof pr.code === 'number' && pr.code >= 400 && pr.code < 500) { f.ng = true; res.ng.push(p.trial_id || String(p.key).split('|')[0]); }
      } else if (p.kind === 'c_staff') {
        var to = getTrainerLineId(p.rid);
        if (!to) pr = { ok: false, code: 'NO_TO' };
        else {
          var msgs = [{ type: 'text', text: _lbTrialFill(LB_TRIAL_TEXT.confirmStaff, { when: when, trainer: trainer, name: f.name, link: _lbTrialLink('invite') }) }];
          if (f.ng) msgs.push({ type: 'text', text: _lbTrialFill(LB_TRIAL_TEXT.confirmNoLine, { when: when, name: f.name }) });
          pr = _lbPushOnce(to, msgs[0].text, { purpose: 'trial_staff_line', messages: msgs });
        }
      } else {
        pr = _lbTrialStaffGroup(f, when, trainer);
      }
    } catch (e) { pr = { ok: false, code: 'EXCEPTION', uncertain: true }; }
    res.results[p.key] = pr.code === 'NO_TO' ? 'skip:no_to' : _lbTrialConfirmVerdict(pr);
    res.meta[p.key] = { kind: p.kind, rid: p.rid, at: f.start_at };
  }
  return res;
}
/** ロックの中で結果を書く（sending の行だけ）。失敗は3回で dead（I-TRI20 と同じ）。印を書けなければ sending のまま＝stuck */
function _lbTrialConfirmFinish(res) {
  var r, owner = [];
  try {
    r = _lbTrialWithLock(function () {
      var nt = _lbTrialNoticeT(), now = _lbTrialNow();
      for (var key in res.results) {
        if (!res.results.hasOwnProperty(key)) continue;
        var n = _lbTrialFind(nt, 'notice_key', key); if (!n || String(n.status) !== 'sending') continue;
        var v = res.results[key], code = v.indexOf(':') >= 0 ? v.slice(v.indexOf(':') + 1, 40) : '';
        if (v === 'sent') { n.status = 'sent'; n.sent_at = now; n.last_code = '200'; }
        else if (v === 'unsent') { n.status = 'pending'; n.sending_at = ''; }
        else if (/^skip:/.test(v)) { n.status = 'skipped'; n.last_code = code; }
        else if (/^stuck:/.test(v)) { n.status = 'stuck'; n.last_code = code; }
        else if (/^dead:/.test(v)) { n.attempts = Number(n.attempts || 0) + 1; n.status = 'dead'; n.last_code = code; }
        else { n.attempts = Number(n.attempts || 0) + 1; n.last_code = code; n.status = n.attempts >= LB_TRIAL.FAIL_MAX ? 'dead' : 'failed'; }
        var m = res.meta[key];
        _lbTrialConfirmStaffAlert(n, m ? m.at : null, now, owner);
        _lbTrialSave(nt, n);
      }
      if (res.ng.length) { var lt = _lbTrialLogT(); for (var i = 0; i < res.ng.length; i++) { var row = _lbTrialFind(lt, 'trial_id', res.ng[i]); if (row && !row.line_ng) { row.line_ng = 'line_ng'; _lbTrialSave(lt, row); } } }
      return true;
    });
  } catch (e) { r = { busy: true }; }
  for (var k = 0; k < res.ng.length; k++) _lbTrialStatAdd('notify', 'lineNg');
  if (r.busy) _lbTrialStatAdd('confirm', 'markLockMiss');
  _lbTrialConfirmOwnerSend(owner);
}
/** 担当宛て（c_staff）が dead／stuck になったら、印（alerted_at）を書いてオーナーへの知らせを1件積む。印が在れば積まない（同じ行で2回知らせない）。ロックの中で呼び、行の保存は呼び手 */
function _lbTrialConfirmStaffAlert(n, startAt, now, owner) {
  if (String(n.kind) !== 'c_staff' || n.alerted_at) return;
  var st = String(n.status);
  if (st !== 'dead' && st !== 'stuck') return;
  n.alerted_at = now;
  owner.push({ state: st === 'dead' ? '届きませんでした' : '届いたか分かりません', at: startAt, to: String(n.trainer_id) });
}
/** ロックの外でオーナーへ（既存の _lbTrialOwnerPush＝届かなければ通知の待ち行列へ） */
function _lbTrialConfirmOwnerSend(owner) {
  for (var i = 0; i < owner.length; i++) {
    var o = owner[i];
    _lbTrialOwnerPush(_lbTrialFill(LB_TRIAL_TEXT.confirmStaffFail, { state: o.state, when: o.at ? _lbTrialWhenRange(Number(o.at)) : '不明', to: _lbTrialTrainerName(o.to) || o.to }));
    _lbTrialStatAdd('confirm', 'staffAlert');
  }
}
/** 確定の知らせの送り直し（lbTrialSweepTick の末尾・スイッチが off でも動く）。結果の知らせ（lbTrialNoticeStage）と同じ規則：
 *   sending のまま10分で stuck（送り直さない）・failed は3回で dead・pending（手の送り直し <元>|resend）を送る。
 *   確定済みで知らせの作業を置けなかった券（notified_at が空・確定から30分以内）はここで置く。体験の開始を過ぎた・取り消した分は送らない（skipped） */
function lbTrialConfirmRetry(t0) {
  var picked = [], owner = [];
  var r;
  try {
    r = _lbTrialWithLock(function () {
      var nt = _lbTrialNoticeT(), tt = _lbTrialTicketT(), now = _lbTrialNow(), add = 0;
      for (var a = 0; a < tt.rows.length; a++) {
        var tk = tt.rows[a];
        if (String(tk.status) !== 'used' || tk.notified_at || !tk.trial_id || Number(tk.start_at) <= now || !(now - Number(tk.used_at) <= LB_TRIAL.CONFIRM_RECOVER_MS)) continue;
        add += _lbTrialConfirmReserve(nt, tk, now, 'pending').length; tk.notified_at = now; _lbTrialSave(tt, tk);
      }
      if (!nt.sh) return { add: 0 };
      var lt = _lbTrialLogT();
      for (var s0 = 0; s0 < nt.rows.length; s0++) {
        var x0 = nt.rows[s0];
        if (/^c_/.test(String(x0.kind)) && String(x0.status) === 'sending' && now - Number(x0.sending_at || 0) > LB_TRIAL.STUCK_MS) {
          x0.status = 'stuck';
          var lr0 = _lbTrialFind(lt, 'trial_id', x0.trial_id);
          _lbTrialConfirmStaffAlert(x0, lr0 ? lr0.start_at : null, now, owner);
          _lbTrialSave(nt, x0);
        }
      }
      var q = nt.rows.filter(function (x) { return /^c_/.test(String(x.kind)) && (String(x.status) === 'pending' || (String(x.status) === 'failed' && Number(x.attempts) < LB_TRIAL.FAIL_MAX)); })
        .sort(function (a, b) { return Number(a.created_at) - Number(b.created_at); }).slice(0, LB_TRIAL.NOTICE_MAX);
      for (var k = 0; k < q.length; k++) {
        var n = q[k], row = _lbTrialFind(lt, 'trial_id', n.trial_id), tk2 = _lbTrialFind(tt, 'trial_id', n.trial_id);
        if (!row || !tk2 || String(tk2.status) !== 'used' || String(row.attended) === 'cancelled' || Number(row.start_at) <= now) { n.status = 'skipped'; n.last_code = 'not_target'; _lbTrialSave(nt, n); continue; }
        n.status = 'sending'; n.sending_at = now; _lbTrialSave(nt, n);
        picked.push({ key: String(n.notice_key), kind: String(n.kind), rid: String(n.trainer_id || ''), trial_id: String(n.trial_id),
          info: { name: String(row.name || ''), line: String(row.line_user_id || ''), start_at: Number(row.start_at), trainer_id: String(row.trainer_id), referrer_id: String(row.referrer_id || ''), ng: String(row.line_ng) === 'line_ng' } });
      }
      return { add: add };
    });
  } catch (e) { _lbTrialStatAdd('confirm', 'readFail'); return 'read_fail'; }
  if (r.busy) { _lbTrialStatAdd('confirm', 'lockMiss'); return 'lock_miss'; }
  _lbTrialConfirmOwnerSend(owner);
  if (r.value && r.value.add) _lbTrialStatAdd('confirm', 'recovered', r.value.add);
  if (picked.length) _lbTrialConfirmFinish(_lbTrialConfirmDeliver(picked, t0 || _lbTrialNow()));
  return 'done';
}
function _lbTrialStaffGroup(f, when, trainer) {
  if (!LINE_CONFIG || !LINE_CONFIG.TOKEN || !LINE_CONFIG.GROUP_ID) return { ok: false, code: 'NO_TO' };
  var text = _lbTrialFill(LB_TRIAL_TEXT.staffGroup, { name: f.name, when: when, trainer: trainer, referrer: _lbTrialTrainerName(f.referrer_id) || String(f.referrer_id), source: _lbTrialSlugOf(f.referrer_id) || 'unknown' });
  var res;
  try {
    res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + LINE_CONFIG.TOKEN },
      payload: JSON.stringify({ to: LINE_CONFIG.GROUP_ID, messages: [{ type: 'text', text: text }] }), muteHttpExceptions: true });
  } catch (e) { return { ok: false, code: 'EXCEPTION', uncertain: true }; }
  var c = _lbPushCode(res);
  return { ok: c === 200, code: c, uncertain: c === 0 };
}
function _lbTrialMemberTried(inv) {
  try {
    var t = _lbTrialTicketT(), tk = _lbTrialTicketByToken(t, inv);
    if (!tk || String(tk.status) !== 'open') return;
    var c = CacheService.getScriptCache(), k = 'trm_' + _lbTrialTail(tk.ticket_id) + String(tk.ticket_id).length;
    if (c.get(k)) return; c.put(k, '1', 21600);
    var to = getTrainerLineId(tk.trainer_id); if (to) _lbPush(to, _lbTrialFill(LB_TRIAL_TEXT.memberTried, { when: _lbTrialWhen(Number(tk.start_at)) }), 'trial_staff_line');
  } catch (e) {}
}
/** LINE を使わない方：券を web にして押さえを外し、作ったトレーナーの紹介 URL を返す */
function trialInviteWeb(lineUserId, inv) {
  if (!_lbTrialRate(lineUserId)) return _lbWlBusy();
  var r = _lbTrialWithLock(function () {
    var tt = _lbTrialTicketT(), tk = _lbTrialTicketByToken(tt, inv);
    if (!tk || String(tk.status) !== 'open') return { success: false, code: 'INVALID' };
    var d = _lbTrialDeletePair(tk, LB_TRIAL.MARK_HOLD);
    if (!d.ok) { if (d.code === 'MISMATCH') { tk.status = 'repair_required'; tk.repair_at = _lbTrialNow(); _lbTrialSave(tt, tk); } return { success: false, code: 'BUSY' }; }
    tk.status = 'web'; tk.closed_at = _lbTrialNow(); _lbTrialSave(tt, tk);
    var slug = _lbTrialSlugOf(tk.created_by);
    return { success: true, url: 'https://reservation.tokowaka-gym.com/?utm_source=' + (slug || 'direct') + '&utm_medium=referral_trainer&utm_campaign=trial_referral' };
  });
  if (r.busy) return _lbWlBusy();
  if (r.value && r.value.success) { try { _lbScheduleCalSync(); } catch (e) {} }
  return _lbTrialPick(r.value, ['success', 'code', 'url']);
}

// ------------------------------------------------------------ 招待：一覧・取り消し（トレーナー）
function _lbTrialMayTouch(trainer, tk) {
  if (_lbIsOwnerRole(trainer)) return true;
  var me = String(trainer.trainerId || '');
  return me && (String(tk.created_by) === me || String(tk.trainer_id) === me);
}
function trialInviteList(trainer) {
  if (!trainer) return { success: false, code: 'FORBIDDEN' };
  var tt, lt; try { tt = _lbTrialTicketT(); lt = _lbTrialLogT(); } catch (e) { return { success: false, code: 'UNAVAILABLE' }; }
  var now = _lbTrialNow(), out = [];
  for (var i = 0; i < tt.rows.length; i++) {
    var tk = tt.rows[i], st = String(tk.status);
    if (!_lbTrialMayTouch(trainer, tk)) continue;
    if (!(st === 'open' || st === 'repair_required' || (st === 'used' && Number(tk.start_at) > now))) continue;
    var row = st !== 'open' ? _lbTrialFind(lt, 'trial_id', tk.trial_id) : null;
    out.push({ ticketId: String(tk.ticket_id), status: st, startLabel: _lbTrialWhenRange(Number(tk.start_at)), startAt: Number(tk.start_at),
      expiresLabel: st === 'open' ? _lbTrialWhen(Number(tk.expires_at)) : '', trainerName: _lbTrialTrainerName(tk.trainer_id), name: row ? String(row.name || '') : '' });
  }
  out.sort(function (a, b) { return a.startAt - b.startAt; });
  return { success: true, invites: out };
}
//   消せなかったときの画面のコード：今の2つ（合わない・消せない）は REPAIR_REQUIRED のまま。設計105 S3 の断り（RESV_FROZEN・BUSY・OUTCOME_PENDING 等）はそのまま返す
function _lbTrialDelCode(d) { return (d.code === 'MISMATCH' || d.code === 'DELETE_FAILED') ? 'REPAIR_REQUIRED' : String(d.code || 'BUSY'); }
/** 確定の前＝押さえを外して revoked／確定の後＝2つの予定を消して cancelled・行 attended=cancelled・本人へ LINE */
function trialInviteRevoke(trainer, ticketId) {
  if (!trainer) return { success: false, code: 'FORBIDDEN' };
  var after = null;
  var r = _lbTrialWithLock(function () {
    var tt = _lbTrialTicketT(), tk = _lbTrialFind(tt, 'ticket_id', ticketId);
    if (!tk) return { success: false, code: 'NOT_FOUND' };
    if (!_lbTrialMayTouch(trainer, tk)) return { success: false, code: 'FORBIDDEN' };
    var st = String(tk.status), now = _lbTrialNow();
    if (st === 'open') {
      var d = _lbTrialDeletePair(tk, LB_TRIAL.MARK_HOLD);
      if (!d.ok) { if (d.code === 'MISMATCH') { tk.status = 'repair_required'; tk.repair_at = now; _lbTrialSave(tt, tk); } return { success: false, code: _lbTrialDelCode(d) }; }
      tk.status = 'revoked'; tk.closed_at = now; _lbTrialSave(tt, tk);
      return { success: true, status: 'revoked' };
    }
    if (st === 'used') {
      if (Number(tk.start_at) <= now) return { success: false, code: 'PAST' };
      var d2 = _lbTrialDeletePair(tk, LB_TRIAL.MARK_DONE);
      if (!d2.ok) { if (d2.code === 'MISMATCH') { tk.status = 'repair_required'; tk.repair_at = now; _lbTrialSave(tt, tk); } return { success: false, code: _lbTrialDelCode(d2) }; }
      tk.status = 'cancelled'; tk.closed_at = now; _lbTrialSave(tt, tk);
      var lt = _lbTrialLogT(), row = _lbTrialFind(lt, 'trial_id', tk.trial_id);
      if (row && !row.attended) { _lbTrialRowPut(lt, { trial_id: row.trial_id, attended: 'cancelled' }); after = { line: String(row.line_user_id || ''), name: String(row.name || ''), at: Number(tk.start_at) }; }
      return { success: true, status: 'cancelled' };
    }
    return { success: false, code: 'ALREADY' };
  });
  if (r.busy) return _lbWlBusy();
  if (r.value && r.value.success) { try { _lbScheduleCalSync(); } catch (e) {} }
  if (after && after.line) _lbPush(after.line, _lbTrialFill(LB_TRIAL_TEXT.cancelCustomer, { name: after.name, when: _lbTrialWhenRange(after.at) }), 'trial_cancel');
  return _lbTrialPick(r.value, ['success', 'code', 'status']);
}

// ============================================================ 期限切れの掃除・直し（warmupCache の末尾・スイッチが off でも動く＝I-TRI4）
function lbTrialSweepTick(startMs) {
  var t0 = _lbTrialNow();
  if (startMs && t0 - startMs > LB_TRIAL.SWEEP_ENTER_MS) { _lbTrialStatAdd('sweepSkip', 'time'); return 'skip'; }
  //   招待を一度も作っていなければロックも取らない（予約と同じロックを10分ごとに取りに行かない）
  try { if (!_lbSs().getSheetByName(LB_TRIAL.TICKET_SHEET)) return 'no_sheet'; } catch (e0) {}
  var alerts = [], notify = [];
  var r = _lbTrialWithLock(function () {
    var tt;
    try { tt = _lbTrialTicketT(); } catch (e) { _lbTrialStat('sweep', { at: t0, readFail: 1 }); return 'read_fail'; }
    if (!tt.sh) return 'no_sheet';   // 招待を一度も作っていない＝何もしない（Script Property も書かない）
    var now = _lbTrialNow(), s = { at: now, open: 0, overdue: 0, delFail: 0, repair: 0, expired: 0, repaired: 0, bothMissing: 0 };
    for (var i = 0; i < tt.rows.length; i++) {
      var tk = tt.rows[i], st = String(tk.status);
      if (st === 'open') {
        if (now <= Number(tk.expires_at)) { s.open++; continue; }
        var d = _lbTrialDeletePair(tk, LB_TRIAL.MARK_HOLD);
        if (d.ok) {
          if (!d.b1 && !d.tr) s.bothMissing++;
          tk.status = 'expired'; tk.closed_at = now; s.expired++;
          if (!tk.notified_at) { tk.notified_at = now; notify.push({ to: String(tk.created_by), at: Number(tk.start_at) }); }
          _lbTrialSave(tt, tk);
        } else if (d.code === 'MISMATCH') { tk.status = 'repair_required'; tk.repair_at = now; _lbTrialSave(tt, tk); s.repair++; }
        else { s.delFail++; s.overdue++; }
        continue;
      }
      if (st === 'used' && Number(tk.start_at) > now) {
        //   ★確定済みなのに予定が外から消えた・片方だけ（§5-2）：直し中にして同じ回で直す（置き直す前に B1 の競合を見る）
        var cb1 = _lbTrialEv(CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1), tk.hold_b1_id), ctr = _lbTrialEv(_lbTrialCalTr(tk.trainer_id), tk.hold_tr_id);
        //   ★両方在っても、題でなく印・券・担当・時刻が券と合わなければ直し中（関門② 高3・§5-2）
        if (cb1 && ctr && _lbTrialEvMatches(cb1, tk, LB_TRIAL.MARK_DONE) && _lbTrialEvMatches(ctr, tk, LB_TRIAL.MARK_DONE)) continue;
        if (!cb1 && !ctr) s.bothMissing++;
        tk.status = 'repair_required'; tk.repair_at = now; tk.alerted_at = '';
        try { var lt0 = _lbTrialLogT(), r0 = _lbTrialFind(lt0, 'trial_id', tk.trial_id); if (r0) _lbTrialRowPut(lt0, { trial_id: r0.trial_id, repair: 'cal_pair' }); } catch (eR0) {}
        st = 'repair_required';
      }
      if (st === 'repair_required') {
        var fixed = _lbTrialRepairOne(tt, tk, now, alerts);
        if (fixed) s.repaired++; else s.repair++;
      }
    }
    _lbTrialStat('sweep', s);
    return 'done';
  });
  if (r.busy) { _lbTrialStatAdd('sweepSkip', 'lock'); return 'lock_miss'; }
  for (var n = 0; n < notify.length; n++) {
    var to = getTrainerLineId(notify[n].to);
    if (to) _lbPush(to, _lbTrialFill(LB_TRIAL_TEXT.expired, { when: _lbTrialWhen(notify[n].at) }), 'trial_staff_line');
  }
  for (var a = 0; a < alerts.length; a++) { try { alerts[a](); } catch (eA) {} }
  //   確定の知らせの送り直し（宛先ごとに最大1回・I-TRI23）。予算は掃除の開始から
  try { lbTrialConfirmRetry(t0); } catch (eC) { _lbTrialStatAdd('confirm', 'retryErr'); }
  return r.value;
}
/** 直し中の券を1件直す（券を正とする）。直せたら true。期限を過ぎて直らなければオーナーへ1回（I-TRI12） */
function _lbTrialRepairOne(tt, tk, now, alerts) {
  //   ★設計105 S3：モードを読む（呼び手 lbTrialSweepTick のロックの中）。断られたら何もしない（次の回）
  var _rg = _lbResvGate(); if (_rg.refuse) return false;
  var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1), tcal = _lbTrialCalTr(tk.trainer_id);
  var b1 = _lbTrialEv(calB1, tk.hold_b1_id), tr = _lbTrialEv(tcal, tk.hold_tr_id);
  var used = !!tk.trial_id;
  var ok = false;
  try {
    if (!used) {
      //   確定の前（取り消し・期限切れの途中）：残っている予定のうち券の印が合うものを消して閉じる
      var d = _lbTrialDeletePair(tk, null, _rg);
      if (d.ok) { tk.status = Number(tk.expires_at) < now ? 'expired' : 'revoked'; tk.closed_at = now; ok = true; }
    } else {
      var lt = _lbTrialLogT(), row = _lbTrialFind(lt, 'trial_id', tk.trial_id);
      var name = row ? String(row.name || '') : '';
      var titleB1 = _lbTrialStaging() + '[RESERVED] 体験_' + _lbTrialSurname(tk.trainer_id) + '_' + _lbWithSama(name) + '_line';
      var titleTr = _lbTrialStaging() + '✅ ' + name + '様｜体験_line';
      var desc = _lbTrialHoldDesc(tk, LB_TRIAL.MARK_DONE, String(tk.created_by), '紹介：' + String(tk.created_by));
      var st = new Date(Number(tk.start_at)), en = new Date(Number(tk.end_at));
      if (!b1 && !tr) {
        //   両方無い：置く前に B1 の競合を見る。他の予約があれば置かずに即知らせる（消すことはしない）
        var busy = (calB1.getEvents(st, en) || []).filter(function (ev) { return String(ev.getTitle()).indexOf('[消化]') !== 0 && _lbEventOverlaps(ev, st.getTime(), en.getTime()); });
        if (busy.length) { if (!tk.alerted_at) { tk.alerted_at = now; alerts.push(function () { _lbTrialOwnerPush(_lbTrialFill(LB_TRIAL_TEXT.overlapAlert, { tail: _lbTrialTail(tk.ticket_id) })); }); } _lbTrialSave(tt, tk); return false; }
        b1 = calB1.createEvent(titleB1, st, en, { description: desc }); tk.hold_b1_id = String(b1.getId());
        tr = tcal ? tcal.createEvent(titleTr, st, en, { description: desc }) : null; if (tr) tk.hold_tr_id = String(tr.getId());
      } else {
        if (!b1) { b1 = calB1.createEvent(titleB1, st, en, { description: desc }); tk.hold_b1_id = String(b1.getId()); }
        else { b1.setTitle(titleB1); b1.setDescription(desc); }
        if (!tr) { tr = tcal ? tcal.createEvent(titleTr, st, en, { description: desc }) : null; if (tr) tk.hold_tr_id = String(tr.getId()); }
        else { tr.setTitle(titleTr); tr.setDescription(desc); }
      }
      //   ★設計105 S3：d1 で作った券は置き直した予定にも印を付ける（説明欄の lbrid は _lbTrialHoldDesc が残す）
      if (tk.resv_id) { try { if (b1) b1.setTag(LB_S3.TAG, String(tk.resv_id)); if (tr) tr.setTag(LB_S3.TAG, String(tk.resv_id)); } catch (eTg) {} }
      //   置き直したら読み直す（在る・時刻・印）
      var b1r = _lbTrialEv(calB1, tk.hold_b1_id), trr = _lbTrialEv(tcal, tk.hold_tr_id);
      ok = _lbTrialEvMatches(b1r, tk, LB_TRIAL.MARK_DONE) && _lbTrialEvMatches(trr, tk, LB_TRIAL.MARK_DONE);
      if (ok) {
        tk.status = 'used';
        if (row) _lbTrialRowPut(lt, { trial_id: row.trial_id, repair: '' });
        if (!tk.notified_at && row && row.line_user_id) { var cp = { tk: tk, name: name, line: String(row.line_user_id) }; alerts.push(function () { _lbTrialSendConfirm(cp.tk, cp.name, cp.line); }); }
      }
    }
  } catch (e) { ok = false; }
  if (!ok) {
    var due = Math.min(Number(tk.repair_at || now) + LB_TRIAL.REPAIR_HOURS * 3600000, Number(tk.start_at) - LB_TRIAL.LEAD_MS);
    if (!tk.alerted_at && (now >= due || !tk.repair_at)) {
      tk.alerted_at = now;
      var what = (b1 ? 'B1 あり' : 'B1 なし') + '・' + (tr ? '担当あり' : '担当なし');
      alerts.push(function () { _lbTrialOwnerPush(_lbTrialFill(LB_TRIAL_TEXT.repairAlert, { tail: _lbTrialTail(tk.ticket_id), what: what })); });
    }
    if (!tk.repair_at) tk.repair_at = now;
  }
  _lbTrialSave(tt, tk);
  return ok;
}
function _lbTrialRepairAlert(tk, what) {
  _lbTrialOwnerPush(_lbTrialFill(LB_TRIAL_TEXT.repairAlert, { tail: _lbTrialTail(tk.ticket_id), what: what }));
  var to = getTrainerLineId(tk.trainer_id); if (to) _lbPush(to, _lbTrialFill(LB_TRIAL_TEXT.repairAlert, { tail: _lbTrialTail(tk.ticket_id), what: what }), 'trial_staff_line');
}
function _lbTrialOwnerPush(text) {
  try { var o = _lbHealOwnerIds(); for (var i = 0; i < (o.ids || []).length; i++) _lbPush(o.ids[i], text, 'trial_owner'); } catch (e) {}
}

// ============================================================ 予定と行の突き合わせ（lbCalSyncTick の最後・LB_TRIAL_LOG が on のとき）
/** B1 の題から体験・カウンセリングを読む。HPB の予定（段4）は null。返り値 { kind, trainerId, name } */
function _lbTrialParseTitle(title) {
  var t = String(title || '').replace(/^\[TEST\]\s*/, '');
  if (t.indexOf('[RESERVED]') !== 0) return null;
  var body = t.replace(/^\[RESERVED\]\s*/, ''), parts = body.split('_');
  if (parts.length < 3) return null;
  var kind = _lbNormTok(parts[0]);
  if (!LB_TRIAL.KINDS[kind]) return null;   // 'HPB体験' は完全一致しない＝段1〜3 では作らない
  var sur = _lbNormTok(parts[1]), tid = '';
  for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) if (_lbNormTok(CALENDAR_IDS.TRAINERS[i].name.split(' ')[0]) === sur) tid = CALENDAR_IDS.TRAINERS[i].id;
  return { kind: kind, trainerId: tid, name: _lbStripSama(String(parts.slice(2).join('_')).replace(/_line$/, '')) };
}
function _lbTrialReconcile(tickStartMs) {
  if (!_lbTrialLogOn()) return 'off';
  var now = _lbTrialNow();
  //   ★前の段が長引いた回は入らない（知らせの段と同じ考え方・6分の上限に近づけない）
  if (tickStartMs && now - tickStartMs > LB_TRIAL.SWEEP_ENTER_MS) { _lbTrialStatAdd('reconSkip', 'time'); return 'time_skip'; }
  var from = new Date(now - LB_TRIAL.RECON_PAST_DAYS * 86400000), to = new Date(now + LB_TRIAL.RECON_FUTURE_DAYS * 86400000);
  var cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  if (!cal) return 'no_cal';
  var evs = cal.getEvents(from, to) || [];
  var r = _lbTrialWithLock(function () {
    var since = _lbTrialSince(); if (!since) { since = now; _lbTrialStat('since', { at: now }); }
    var t = _lbTrialLogT(), seen = {}, s = { at: now, added: 0, cancelled: 0, fixed: 0, hpbSkipped: 0, more: 0 };
    for (var i = 0; i < evs.length; i++) {
      var ev = evs[i], title = String(ev.getTitle());
      if (/HPB体験/.test(title)) { s.hpbSkipped++; continue; }
      var p = _lbTrialParseTitle(title); if (!p) continue;
      var id = String(ev.getId()); seen[id] = 1;
      var st = ev.getStartTime().getTime(), en = ev.getEndTime().getTime();
      var row = _lbTrialFind(t, 'trial_id', id);
      if (!row) {
        if (st < since) continue;   // 記録を始める前に始まる予定は作らない
        if (s.added >= LB_TRIAL.RECON_MAX) { s.more++; continue; }
        _lbTrialRowPut(t, { trial_id: id, route: 'sweep', kind: p.kind, start_at: st, end_at: en, trainer_id: p.trainerId, referrer_id: '', source: 'unknown', medium: '', campaign: '', name: sanitizeCell(p.name) });
        s.added++; continue;
      }
      if (Number(row.start_at) !== st || Number(row.end_at) !== en || (p.trainerId && String(row.trainer_id) !== p.trainerId)) {
        _lbTrialRowPut(t, { trial_id: id, start_at: st, end_at: en, trainer_id: p.trainerId || String(row.trainer_id) }); s.fixed++;
      }
    }
    //   行があって予定が無い：体験の前なら cancelled（直し中・体験の後は触らない）
    for (var j = 0; j < t.rows.length; j++) {
      var x = t.rows[j];
      //   ★招待の行は券が持ち主（取り消しは trialInviteRevoke・外から消えた予定は掃除が直す＝§5-2）。ここでは触らない
      if (seen[String(x.trial_id)] || x.attended || x.repair || String(x.route) === 'invite') continue;
      var xs = Number(x.start_at);
      if (!(xs > now && xs < to.getTime())) continue;
      _lbTrialRowPut(t, { trial_id: x.trial_id, attended: 'cancelled' }); s.cancelled++;
    }
    _lbTrialStat('recon', s);
    return s;
  });
  if (r.busy) { _lbTrialStatAdd('reconSkip', 'lock'); return 'lock_miss'; }
  return r.value;
}

// ============================================================ 結果の知らせ（lbCalSyncTick のいちばん最後・§8-4〜§8-6）
function _lbTrialMorningMs(ymd) { return _lbTrialDay0(ymd) + LB_TRIAL.MORNING_HOUR * 3600000; }
/** 検討中が最初の体験の日（JST）の30日後の 0:00 を過ぎたら見送り（auto_30d・前の値を prev_outcome に）。ロックの中で呼ぶ */
function _lbTrialExpire30(t, nowMs) {
  var n = 0;
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (String(r.outcome) !== 'considering') continue;
    var lim = _lbTrialDay0(_lbTrialYmd(Number(r.start_at))) + LB_TRIAL.AUTO_DAYS * 86400000;
    if (nowMs < lim) continue;
    _lbTrialRowPut(t, { trial_id: r.trial_id, prev_outcome: 'considering', outcome: 'declined', outcome_by: 'auto_30d', recheck_on: '' });
    n++;
  }
  return n;
}
function _lbTrialExpired30(r, nowMs) { return nowMs >= _lbTrialDay0(_lbTrialYmd(Number(r.start_at))) + LB_TRIAL.AUTO_DAYS * 86400000; }
/** 対象か（送る直前の読み直しにも使う） */
function _lbTrialNoticeTarget(r, kind, day, nowMs, notices) {
  if (!r) return false;
  var att = String(r.attended || '');
  if (kind === 'r1') return !att && Number(r.end_at) <= nowMs && Number(r.start_at) >= nowMs - LB_TRIAL.RECON_PAST_DAYS * 86400000;
  if (kind === 'r2') {
    if (att) return false;
    var r1 = notices ? _lbTrialFind(notices, 'notice_key', r.trial_id + '|r1|' + day) : null;
    if (!r1 || String(r1.status) !== 'sent') return false;   // 1回目が送れていなければ2回目も送らない
    return nowMs >= _lbTrialMorningMs(_lbTrialAddDays(_lbTrialYmd(Number(r.end_at)), 1));
  }
  if (kind === 'recheck') {
    if (String(r.outcome) !== 'considering' || !r.recheck_on || String(r.recheck_on) !== String(day)) return false;
    if (_lbTrialExpired30(r, nowMs)) return false;
    return nowMs >= _lbTrialMorningMs(String(r.recheck_on));
  }
  return false;
}
function lbTrialNoticeStage(tickStartMs) {
  if (!_lbTrialResultOn()) return 'off';
  var t0 = _lbTrialNow();
  if (tickStartMs && t0 - tickStartMs > LB_TRIAL.NOTICE_ENTER_MS) { _lbTrialStatAdd('notice', 'timeSkip'); return 'time_skip'; }
  var picked = [];
  var r1 = _lbTrialWithLock(function () {
    var lt = _lbTrialLogT(), nt = _lbTrialNoticeT(), now = _lbTrialNow();
    _lbTrialExpire30(lt, now);   // ①期限を先に（I-TRI20）
    //   sending のまま10分を過ぎたら stuck（送ったか分からない＝二度送らない側）
    for (var s0 = 0; s0 < nt.rows.length; s0++) { var x0 = nt.rows[s0]; if (String(x0.status) === 'sending' && now - Number(x0.sending_at || 0) > LB_TRIAL.STUCK_MS) { x0.status = 'stuck'; _lbTrialSave(nt, x0); } }
    //   ②作業を作る（鍵が無いときだけ）
    for (var i = 0; i < lt.rows.length; i++) {
      var r = lt.rows[i]; if (!r.trial_id || String(r.attended) === 'cancelled') continue;
      var d0 = _lbTrialYmd(Number(r.start_at));
      var cands = [['r1', d0], ['r2', d0]]; if (r.recheck_on) cands.push(['recheck', String(r.recheck_on)]);
      for (var c = 0; c < cands.length; c++) {
        var key = r.trial_id + '|' + cands[c][0] + '|' + cands[c][1];
        if (_lbTrialFind(nt, 'notice_key', key)) continue;
        if (!_lbTrialNoticeTarget(r, cands[c][0], cands[c][1], now, nt)) continue;
        _lbTrialSave(nt, { notice_key: key, trial_id: String(r.trial_id), kind: cands[c][0], target_day: cands[c][1], trainer_id: String(r.trainer_id), status: 'pending', attempts: 0, created_at: now });
      }
    }
    //   ③送る分を選ぶ（pending と failed<3・作った順に最大20件）→ 読み直して対象でなければ skipped
    //   ★確定の知らせ（kind c_*）はここで送らない（lbTrialConfirmRetry が送る・I-TRI23）
    var q = nt.rows.filter(function (x) { return !/^c_/.test(String(x.kind)) && (String(x.status) === 'pending' || (String(x.status) === 'failed' && Number(x.attempts) < LB_TRIAL.FAIL_MAX)); })
      .sort(function (a, b) { return Number(a.created_at) - Number(b.created_at); }).slice(0, LB_TRIAL.NOTICE_MAX);
    for (var k = 0; k < q.length; k++) {
      var n = q[k], row = _lbTrialFind(lt, 'trial_id', n.trial_id);
      //   手で送り直す作業（<元>|resend）は、行が在れば送る（オーナーが届いている恐れを見たうえで押したもの）
      var ok = /\|resend$/.test(String(n.notice_key)) ? !!row : _lbTrialNoticeTarget(row, String(n.kind), String(n.target_day), now, nt);
      if (!ok) { n.status = 'skipped'; n.last_code = 'not_target'; _lbTrialSave(nt, n); continue; }
      n.status = 'sending'; n.sending_at = now; _lbTrialSave(nt, n);
      picked.push({ key: String(n.notice_key), kind: String(n.kind), trainer: String(n.trainer_id), name: String(row.name || ''), at: Number(row.start_at) });
    }
    return true;
  });
  if (r1.busy) { _lbTrialStatAdd('notice', 'lockMiss'); return 'lock_miss'; }
  //   ④ロックの外で送る（同じ担当は1通にまとめる）。予算を過ぎたら送らない分を pending に戻す（送っていないと分かっている分だけ）
  var groups = {}, order = [];
  for (var p = 0; p < picked.length; p++) { var gk = picked[p].trainer + '|' + (picked[p].kind === 'recheck' ? 'c' : 'r'); if (!groups[gk]) { groups[gk] = []; order.push(gk); } groups[gk].push(picked[p]); }
  var result = {};
  var budgetOut = 0;
  for (var o = 0; o < order.length; o++) {
    var list = groups[order[o]];
    if (_lbTrialNow() - t0 > LB_TRIAL.NOTICE_BUDGET_MS) { for (var z = 0; z < list.length; z++) result[list[z].key] = 'unsent'; budgetOut++; continue; }
    var to = getTrainerLineId(list[0].trainer);
    var lines = list.map(function (x) { return '・' + _lbTrialWhen(x.at) + ' ' + x.name + ' 様'; }).join('\n');
    var text = _lbTrialFill(list[0].kind === 'recheck' ? LB_TRIAL_TEXT.recheckNudge : LB_TRIAL_TEXT.resultNudge, { list: lines, link: _lbTrialLink('trial') });
    var pr = to ? _lbPushOnce(to, text, { purpose: 'trial_result', noInlineRetry: true }) : { ok: false, code: 'NO_TO' };
    for (var y = 0; y < list.length; y++) result[list[y].key] = pr.ok ? 'sent' : ('fail:' + String(pr.code));
  }
  //   ⑤ロックの中で結果を書く（印を書けなければ sending のまま＝次の段で stuck）
  var r3 = _lbTrialWithLock(function () {
    var lt = _lbTrialLogT(), nt = _lbTrialNoticeT(), now = _lbTrialNow(), st = { at: now, sent: 0, failed: 0, dead: 0, stuck: 0, pending: 0, budgetOut: budgetOut };
    for (var key in result) {
      if (!result.hasOwnProperty(key)) continue;
      var n = _lbTrialFind(nt, 'notice_key', key); if (!n || String(n.status) !== 'sending') continue;
      var v = result[key];
      if (v === 'sent') {
        n.status = 'sent'; n.sent_at = now; n.last_code = '200';
        var row = _lbTrialFind(lt, 'trial_id', n.trial_id);
        if (row) {
          var f = { trial_id: row.trial_id };
          if (n.kind === 'r1') f.nudged_at = now; else if (n.kind === 'r2') f.nudged2_at = now; else { f.recheck_nudged_at = now; f.recheck_nudged_for = String(n.target_day); }
          _lbTrialRowPut(lt, f);
        }
      } else if (v === 'unsent') { n.status = 'pending'; n.sending_at = ''; }
      else { n.attempts = Number(n.attempts || 0) + 1; n.last_code = v.slice(5, 40); n.status = n.attempts >= LB_TRIAL.FAIL_MAX ? 'dead' : 'failed'; }
      _lbTrialSave(nt, n);
    }
    for (var i = 0; i < nt.rows.length; i++) { if (/^c_/.test(String(nt.rows[i].kind))) continue; var s = String(nt.rows[i].status); if (st.hasOwnProperty(s)) st[s]++; }
    _lbTrialStat('notice', st);
    return true;
  });
  if (r3.busy) _lbTrialStatAdd('notice', 'markLockMiss');
  return 'done';
}
/** stuck の1件を送らずに閉じる（手で・作業依頼からも）。stuck 以外・鍵が無いは何もしない */
function lbTrialNoticeClose(noticeKey, who) {
  var r = _lbTrialWithLock(function () {
    var nt = _lbTrialNoticeT(), n = _lbTrialFind(nt, 'notice_key', noticeKey);
    if (!n || String(n.status) !== 'stuck') return { ok: false, code: 'NOT_STUCK' };
    n.status = 'skipped'; n.last_code = 'manual_close'; n.closed_by = String(who || 'editor').slice(0, 40); n.closed_at = _lbTrialNow();
    _lbTrialSave(nt, n);
    return { ok: true };
  });
  return r.busy ? { ok: false, code: 'BUSY' } : r.value;
}
/** stuck の1件を送り直す（元の行は stuck のまま・鍵は固定の <元>|resend・1回だけ） */
function lbTrialNoticeResendStuck(noticeKey, who) {
  var r = _lbTrialWithLock(function () {
    var nt = _lbTrialNoticeT(), n = _lbTrialFind(nt, 'notice_key', noticeKey);
    if (!n || String(n.status) !== 'stuck' || n.resend_at) return { ok: false, code: 'ALREADY' };
    var key = String(noticeKey) + '|resend';
    if (_lbTrialFind(nt, 'notice_key', key)) return { ok: false, code: 'ALREADY' };
    var now = _lbTrialNow();
    n.resend_at = now; n.resend_by = String(who || 'editor').slice(0, 40); n.resend_key = key; _lbTrialSave(nt, n);
    _lbTrialSave(nt, { notice_key: key, trial_id: String(n.trial_id), kind: String(n.kind), target_day: String(n.target_day), trainer_id: String(n.trainer_id), status: 'pending', attempts: 0, created_at: now });
    return { ok: true, key: key };
  });
  return r.busy ? { ok: false, code: 'BUSY' } : r.value;
}

// ============================================================ 結果の入力（トレーナー・最大3タップ）
function _lbTrialMayResult(trainer, row) { return _lbIsOwnerRole(trainer) || String(row.trainer_id) === String(trainer.trainerId || ''); }
function _lbTrialRecheckChoices(startMs, fromMs) {
  var base = _lbTrialYmd(fromMs), lim = _lbTrialAddDays(_lbTrialYmd(startMs), LB_TRIAL.AUTO_DAYS - 1), out = [];
  for (var i = 0; i < LB_TRIAL.RECHECK_DAYS.length; i++) { var d = _lbTrialAddDays(base, LB_TRIAL.RECHECK_DAYS[i]); if (d <= lim) out.push({ days: LB_TRIAL.RECHECK_DAYS[i], day: d }); }
  return out;
}
function trialResultList(trainer) {
  if (!trainer) return { success: false, code: 'FORBIDDEN' };
  if (!_lbTrialResultOn()) return { success: false, code: 'NOT_OPEN' };
  var lt; try { lt = _lbTrialLogT(); } catch (e) { return { success: false, code: 'UNAVAILABLE' }; }
  var now = _lbTrialNow(), today = _lbTrialYmd(now), out = [];
  for (var i = 0; i < lt.rows.length; i++) {
    var r = lt.rows[i];
    if (!_lbTrialMayResult(trainer, r) || Number(r.start_at) > now || String(r.attended) === 'cancelled') continue;
    var need = !r.attended || (String(r.attended) === 'yes' && !r.outcome) || (String(r.outcome) === 'considering' && r.recheck_on && String(r.recheck_on) <= today);
    if (!need) continue;
    out.push({ trialId: String(r.trial_id), name: String(r.name || ''), startLabel: _lbTrialWhen(Number(r.start_at)), startAt: Number(r.start_at), attended: String(r.attended || ''),
      outcome: String(r.outcome || ''), recheckOn: String(r.recheck_on || ''), rev: Number(r.rev || 0), choices: _lbTrialRecheckChoices(Number(r.start_at), now) });
  }
  out.sort(function (a, b) { return a.startAt - b.startAt; });
  return { success: true, items: out, reasons: LB_TRIAL.REASONS.map(function (x) { return { key: x[0], label: x[1] }; }) };
}
function _lbTrialReasonOk(k) { for (var i = 0; i < LB_TRIAL.REASONS.length; i++) if (LB_TRIAL.REASONS[i][0] === k) return true; return false; }
/** 見送りの理由（複数）を許す鍵だけの並びにする。配列でもカンマ区切りの文字でも受ける（JSONP は配列を 'a,b' で送る）。
 *   古い画面の reason（1つ）も受ける。重なりは1つに・並びは REASONS の順。許さない鍵が1つでもあれば null（保存しない） */
function _lbTrialReasonList(reasons, reason) {
  var src = reasons != null && reasons !== '' ? reasons : reason;
  var a = Array.isArray(src) ? src : String(src == null ? '' : src).split(',');
  var seen = {};
  for (var i = 0; i < a.length; i++) {
    var k = String(a[i] == null ? '' : a[i]).replace(/^\s+|\s+$/g, '');
    if (!k) continue;
    if (!_lbTrialReasonOk(k)) return null;
    seen[k] = 1;
  }
  var out = [];
  for (var j = 0; j < LB_TRIAL.REASONS.length; j++) if (seen[LB_TRIAL.REASONS[j][0]]) out.push(LB_TRIAL.REASONS[j][0]);
  return out;
}
/** ひとこと：前後の空白（全角も）を落とす・改行などは空白に・空白だけは空。長さは文字（サロゲートを1字）で数え、超えたら null。
 *   ★シートの式にならないよう sanitizeCell を通す。値は Logger・応答・D1 に出さない（I-TRI22） */
function _lbTrialNote(v) {
  var s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  if (!s) return '';
  if (Array.from(s).length > LB_TRIAL.NOTE_MAX) return null;
  return sanitizeCell(s);
}
function trialResultSave(trainer, body) {
  if (!trainer) return { success: false, code: 'FORBIDDEN' };
  if (!_lbTrialResultOn()) return { success: false, code: 'NOT_OPEN' };
  var att = String(body.attended || ''), oc = String(body.outcome || ''), days = Number(body.recheckDays || 0);
  var rs = _lbTrialReasonList(body.reasons, body.reason), note = _lbTrialNote(body.reasonNote);
  if (att !== 'yes' && att !== 'no') return { success: false, code: 'BAD_REQUEST' };
  if (att === 'no' && oc) return { success: false, code: 'BAD_REQUEST' };
  if (oc && !({ joined: 1, considering: 1, declined: 1 })[oc]) return { success: false, code: 'BAD_REQUEST' };
  if (rs === null) return { success: false, code: 'BAD_REQUEST' };                                    // 許さない理由
  if (oc === 'declined' && !rs.length) return { success: false, code: 'BAD_REQUEST' };               // 見送りは1つ以上
  if (oc !== 'declined' && rs.length) return { success: false, code: 'BAD_REQUEST' };
  if (note === null) return { success: false, code: 'NOTE_TOO_LONG' };
  if (note && rs.indexOf(LB_TRIAL.REASON_OTHER) < 0) return { success: false, code: 'BAD_REQUEST' }; // ひとことは［その他］のときだけ
  var reason = rs.join(',');
  var monthState = null;
  var r = _lbTrialWithLock(function () {
    //   ★設計105 S3：モードを読む（ロックの後）
    var _rg = _lbResvGate(); if (_rg.refuse) return _rg.refuse;
    var lt = _lbTrialLogT(), row = _lbTrialFind(lt, 'trial_id', body.trialId);
    if (!row) return { success: false, code: 'NOT_FOUND' };
    if (!_lbTrialMayResult(trainer, row)) return { success: false, code: 'FORBIDDEN' };
    if (body.rev != null && body.rev !== '' && Number(body.rev) !== Number(row.rev)) return { success: false, code: 'OUTCOME_CHANGED' };
    var now = _lbTrialNow();
    if (Number(row.start_at) > now) return { success: false, code: 'NOT_YET' };
    var prev = {}; ['attended', 'outcome', 'decline_reason', 'reason_note', 'outcome_by', 'recheck_on', 'result_at', 'noshow_kept'].forEach(function (k) { prev[k] = row[k] == null ? '' : row[k]; });
    var f = { trial_id: row.trial_id, attended: att, outcome: oc, decline_reason: oc === 'declined' ? reason : '', reason_note: oc === 'declined' ? note : '', outcome_by: oc ? 'trainer' : '', result_at: now, recheck_on: '' };
    if (oc === 'considering') {
      var ch = _lbTrialRecheckChoices(Number(row.start_at), now), pick = null;
      for (var i = 0; i < ch.length; i++) if (ch[i].days === (days || LB_TRIAL.RECHECK_DEFAULT)) pick = ch[i];
      f.recheck_on = pick ? pick.day : '';   // 30日を超えるなら空＝30日の自動の見送りに任せる
    }
    var deleted = false;
    if (att === 'no' && String(row.attended) !== 'no') {
      //   来なかった：その月を billing がまだ締めていなければ予定を消す（OPEN だけ・I-TRI9・I-TRI18）
      monthState = _lbTrialMonthState(_lbTrialYm(Number(row.start_at)), now);
      if (monthState.state === 'OPEN') {
        var ev = _lbTrialEv(CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1), row.trial_id), _nf = 'DELETE_FAILED';
        //   ★設計105 §4-1：d1 は消す前に Worker で取り消す（仮押さえの枠＝release・Web と招待＝trial_noshow・体験の行ごとに1つの op）。断られたら消さずに残す（理由を残す）
        var _ns = null;
        if (_rg.mode === 'd1') {   // ★予定が外から消えていても D1 は取り消す（関門② 重1）
          _ns = _lbS3ReleaseConfirm(String(row.route) === 'admin' ? 'release' : 'trial_noshow', 'TN' + _lbTrialSha(String(row.trial_id)).slice(0, 40),
            _lbIsOwnerRole(trainer) ? 'owner' : 'trainer', { b1EventId: String(row.trial_id) }, Number(row.start_at), true);
          if (!_ns.ok) { _nf = 'D1_' + String(_ns.res.code || 'BUSY'); ev = null; _ns = null; }
        }
        var _hadEv = !!ev, _d1Done = !!_ns;   // D1 で取り消した＝予定が残っても拾い役が消す・元に戻せない（関門② 再レビュー 中）
        if (ev) { try { ev.deleteEvent(); deleted = true; } catch (eD) { deleted = false; } }
        if (_ns && !_lbS3ReleaseApply(_ns, { cal_b1: deleted || !_hadEv, cal_trainer: true })) _nf = 'D1_OUTCOME_PENDING';   // 担当の予定は今も消さない（今のまま）
        if (!deleted && !_d1Done) f.noshow_kept = _nf + '|' + _lbTrialYm(Number(row.start_at));
        if (_d1Done) deleted = true;
      } else f.noshow_kept = monthState.state + '|' + _lbTrialYm(Number(row.start_at));
    }
    _lbTrialRowPut(lt, f);
    var undoable = !deleted;
    if (undoable) { try { CacheService.getScriptCache().put('trundo_' + _lbTrialSha(String(row.trial_id) + '|' + row.rev).slice(0, 40), JSON.stringify(prev), 60); } catch (eC) { undoable = false; } }
    return { success: true, rev: Number(row.rev), undoable: undoable, recheckOn: f.recheck_on || '', kept: !!f.noshow_kept };
  });
  if (r.busy) return _lbWlBusy();
  if (r.value && r.value.success && monthState && monthState.state === 'OPEN') { try { _lbScheduleCalSync(); } catch (e) {} }
  return _lbTrialPick(r.value, ['success', 'code', 'rev', 'undoable', 'recheckOn', 'kept']);
}
/** 保存の直後5秒の［元に戻す］。保存した rev のまま・予定を消していないときだけ */
function trialResultUndo(trainer, body) {
  if (!trainer) return { success: false, code: 'FORBIDDEN' };
  var r = _lbTrialWithLock(function () {
    var lt = _lbTrialLogT(), row = _lbTrialFind(lt, 'trial_id', body.trialId);
    if (!row || !_lbTrialMayResult(trainer, row)) return { success: false, code: 'NOT_FOUND' };
    if (Number(body.rev) !== Number(row.rev)) return { success: false, code: 'OUTCOME_CHANGED' };
    var raw = null; try { raw = CacheService.getScriptCache().get('trundo_' + _lbTrialSha(String(row.trial_id) + '|' + row.rev).slice(0, 40)); } catch (e) { raw = null; }
    if (!raw) return { success: false, code: 'NOT_UNDOABLE' };
    var prev = JSON.parse(raw), f = { trial_id: row.trial_id };
    for (var k in prev) if (prev.hasOwnProperty(k)) f[k] = prev[k];
    _lbTrialRowPut(lt, f);
    return { success: true, rev: Number(row.rev) };
  });
  if (r.busy) return _lbWlBusy();
  return _lbTrialPick(r.value, ['success', 'code', 'rev']);
}

// ------------------------------------------------------------ 締めの状態（§9-4・判定は上から順に・覚えない）
//   ★billing の numbers_closed のシートの実物（PushToEdge.js _lbNumbersForward_ が読む形）：1行目＝['numbers_closed', 月, 回, 版, cutover, apply, close_id, 行数, source]
//     2行目＝列の見出し・3行目から明細。最新の1回だけを持つ（月ごとの行は無い）。だから「最後に締めた月」M を1行目から読む
function _lbTrialMonthState(ym, nowMs) {
  var out = { state: 'UNKNOWN', ym: ym, readAt: nowMs };
  var cur = _lbTrialYm(nowMs);
  var prev = _lbTrialYm(_lbTrialDay0(cur + '-01') - 86400000);
  var hd;
  try {
    var id = _lbProp('STAGING_CONTRACT_SS_ID') || LINE_BOOKING.CONTRACT_SS_ID;
    var sh = SpreadsheetApp.openById(id).getSheetByName('numbers_closed');
    if (!sh) return out;                                                       // 段1：シートが無い
    hd = sh.getRange(1, 1, 1, 9).getValues()[0];
  } catch (e) { return out; }                                                  // 段1：開けない・例外
  if (String(hd[0]) !== 'numbers_closed' || !/^\d{4}-\d{2}$/.test(String(hd[1])) || !(Number(hd[2]) > 0)) return out;   // 段2：形が違う
  var src = String(hd[8]), M = src === 'close' ? String(hd[1]) : '';
  out.closeId = String(hd[6] || ''); out.billingVersion = String(hd[3] || ''); out.closedAt = Number(hd[2]);
  if (M && ym <= M) { out.state = 'CLOSED'; return out; }                     // 段3：その月まで締めた
  if (ym === cur) { out.state = 'OPEN'; return out; }                         // 段4：今の月
  if (ym === prev && M && M >= _lbTrialYm(_lbTrialDay0(prev + '-01') - 86400000)) { out.state = 'OPEN'; return out; }   // 段5：前の前の月以前の締めが在る
  return out;                                                                  // 段6
}

// ============================================================ 日次（lbNudgeDaily の末尾）：30日の自動・契約との照合・person_key（情報は消さない＝決定0253）
function lbTrialDaily(nowMs) {
  //   ★30日の自動・契約との照合は結果の段（LB_TRIAL_RESULT）の機能。記録だけ on の段1では行を変えない（関門② 高2・設計 §10）
  if (!_lbTrialLogOn() || !_lbTrialResultOn()) return 'off';
  var now = nowMs || _lbTrialNow();
  var r = _lbTrialWithLock(function () {
    var lt = _lbTrialLogT(), s = { at: now, expired: 0, linked: 0, ambiguous: 0, none: 0, keyFixed: 0, lateNoshow: 0 };
    s.expired = _lbTrialExpire30(lt, now);
    var msh = _lbSheet(LINE_BOOKING.MAP_SHEET), map = [];
    if (msh && msh.getLastRow() >= 2) map = msh.getRange(2, 1, msh.getLastRow() - 1, MAP_COL.NOTE).getValues();
    for (var i = 0; i < lt.rows.length; i++) {
      var r = lt.rows[i];
      if (String(r.noshow_kept)) s.lateNoshow++;
      if (String(r.attended) !== 'yes' || String(r.link_state) === 'linked') continue;
      if (Number(r.start_at) < now - 90 * 86400000) continue;
      var ph = _lbNormPhone(r.phone), li = String(r.line_user_id || ''), cids = {};
      for (var m = 0; m < map.length; m++) {
        if (String(map[m][MAP_COL.AUTH_STATE - 1]) !== 'verified' || String(map[m][MAP_COL.CONTRACT_STAT - 1]) !== 'active') continue;
        var hit = (ph && _lbNormPhone(map[m][MAP_COL.PHONE - 1]) === ph) || (li && String(map[m][MAP_COL.LINE_USER_ID - 1]) === li);
        if (hit) cids[String(map[m][MAP_COL.CUSTOMER_ID - 1])] = 1;
      }
      var ks = Object.keys(cids);
      if (ks.length === 1) {
        var f = { trial_id: r.trial_id, link_state: 'linked', customer_id: ks[0] };
        if (String(r.outcome) !== 'joined') { f.prev_outcome = String(r.outcome || ''); f.outcome = 'joined'; f.outcome_by = 'auto_contract'; f.recheck_on = ''; }
        _lbTrialRowPut(lt, f); s.linked++;
      } else if (ks.length > 1) { if (String(r.link_state) !== 'ambiguous') _lbTrialRowPut(lt, { trial_id: r.trial_id, link_state: 'ambiguous' }); s.ambiguous++; }
      else if (String(r.link_state) !== 'none') { _lbTrialRowPut(lt, { trial_id: r.trial_id, link_state: 'none' }); s.none++; }
    }
    //   同じ customer_id の行の person_key をいちばん古い行の値にそろえる
    var first = {};
    lt.rows.slice().sort(function (a, b) { return Number(a.created_at) - Number(b.created_at); }).forEach(function (x) {
      if (!x.customer_id) return;
      var c = String(x.customer_id);
      if (!first[c]) { first[c] = String(x.person_key); return; }
      if (String(x.person_key) !== first[c]) { _lbTrialRowPut(lt, { trial_id: x.trial_id, person_key: first[c] }); s.keyFixed++; }
    });
    _lbTrialStat('daily', s);
    return s;
  });
  if (r.busy) { _lbTrialStatAdd('dailySkip', 'lock'); return 'lock_miss'; }
  return r.value;
}

// ============================================================ 前日のリマインド（sendLineReminders の末尾）：明日の招待の体験へ
function lbTrialRemindTomorrow(nowMs) {
  var now = nowMs || _lbTrialNow();
  var lt; try { lt = _lbTrialLogT(); } catch (e) { return { sent: 0, failed: 0 }; }
  var tom = _lbTrialAddDays(_lbTrialYmd(now), 1), sent = 0, failed = 0;
  for (var i = 0; i < lt.rows.length; i++) {
    var r = lt.rows[i];
    if (String(r.route) !== 'invite' || !r.line_user_id || r.attended) continue;
    if (_lbTrialYmd(Number(r.start_at)) !== tom) continue;
    var ok = _lbPush(String(r.line_user_id), _lbTrialFill(LB_TRIAL_TEXT.remindCustomer, { name: String(r.name || ''), when: _lbTrialWhenRange(Number(r.start_at)),
      trainer: _lbTrialTrainerName(r.trainer_id) }), 'trial_remind');
    if (ok) sent++; else failed++;
  }
  _lbTrialStat('remind', { at: now, sent: sent, failed: failed });
  return { sent: sent, failed: failed };
}

// ============================================================ D1 への写し（pushToEdgeLight の末尾）：rev > sent_rev の行だけ・1回50行
function _lbTrialD1Row(r) {
  var o = {};
  for (var i = 0; i < LB_TRIAL.D1_COLS.length; i++) {
    var k = LB_TRIAL.D1_COLS[i], v = r[k];
    if (k === 'rev' || /_at$/.test(k) || k === 'start_at' || k === 'end_at') o[k] = (v === '' || v == null) ? null : Number(v);
    else o[k] = (v == null) ? '' : String(v);
  }
  o.basis = o.basis || 'none';
  return o;
}
function lbTrialPushRows() {
  //   ★記録が off でも0行の心拍は送る（15分ごとの見張り＝数値タブが写しの古さを見分ける・関門② 中4）。行を送るのは on のときだけ
  if (!_lbTrialLogOn()) {
    try { _lbNumbersPost('/trial/rows', { rows: [] }); } catch (eH) { _lbTrialStatAdd('push', 'fail'); return 'fail'; }
    return 'heartbeat';
  }
  var lt; try { lt = _lbTrialLogT(); } catch (e) { _lbTrialStatAdd('push', 'readFail'); return 'read_fail'; }
  //   ★送る行が無くても送る（0行＝心拍。数値タブが「写しが古い」を見分ける）
  var todo = lt.rows.filter(function (r) { return Number(r.rev || 0) > Number(r.sent_rev || 0); }).slice(0, LB_TRIAL.PUSH_MAX);
  var res;
  try { res = _lbNumbersPost('/trial/rows', { rows: todo.map(_lbTrialD1Row) }); }
  catch (e2) { _lbTrialStatAdd('push', 'fail'); return 'fail'; }
  var acc = {}; (res.accepted || []).forEach(function (x) { acc[String(x.id)] = Number(x.rev); });
  var r = _lbTrialWithLock(function () {
    var t = _lbTrialLogT(), n = 0;
    for (var id in acc) {
      if (!acc.hasOwnProperty(id)) continue;
      var row = _lbTrialFind(t, 'trial_id', id);
      if (row && Number(row.sent_rev || 0) < acc[id]) { row.sent_rev = acc[id]; _lbTrialSave(t, row); n++; }   // ★sent_rev だけ（rev を進めない）
    }
    return n;
  });
  if (!r.busy && todo.length) _lbTrialStatAdd('push', 'rows', todo.length);
  return todo.length ? 'done' : 'heartbeat';
}

// ============================================================ トレーナーのホームの行（招待中 n・体験の結果 n）
function trialHome(trainer) {
  if (!trainer) return { success: false, code: 'FORBIDDEN' };
  var inv = _lbTrialInviteAllowed(trainer.trainerId), res = _lbTrialResultOn();
  if (!inv && !res) return { success: false, code: 'NOT_OPEN' };
  var out = { success: true, invite: inv, result: res, inviting: 0, results: 0 };
  try { if (inv) out.inviting = (trialInviteList(trainer).invites || []).length; } catch (e) {}
  try { if (res) out.results = (trialResultList(trainer).items || []).length; } catch (e2) {}
  return out;
}

// ============================================================ 日次点検（dailyHealthCheck の段「体験の記録」から）。数と時刻だけ
/** get＝Script Property の読み手・st＝/quota/status?trial=1 の応答（読めなければ null）・rows＝{ notices, tickets, log }（読めなければ null） */
function lbTrialDailyCheck(nowMs, get, st, rows) {
  var out = [];
  var anyOn = get(LB_TRIAL.PROP_LOG) === 'on' || get(LB_TRIAL.PROP_RESULT) === 'on' || !!get(LB_TRIAL.PROP_INVITE);
  var all = null; try { all = JSON.parse(get(LB_TRIAL.STAT_PROP) || 'null'); } catch (e) { all = null; }
  var sw = (all && all.sweep) || null;
  out.push({ key: 'trial_ok', severity: 'info', count: 1, detail: '体験の記録：記録 ' + (get(LB_TRIAL.PROP_LOG) === 'on' ? 'on' : 'off') + '・結果 ' + (get(LB_TRIAL.PROP_RESULT) === 'on' ? 'on' : 'off') + '・招待 ' + (get(LB_TRIAL.PROP_INVITE) || 'off') });
  //   掃除はスイッチに関係なく動く＝券が1枚でもあれば見る
  var tks = rows && rows.tickets ? rows.tickets : null;
  if (tks && tks.length) {
    if (!sw || !(Number(sw.at) > 0) || nowMs - Number(sw.at) > 30 * 60000) out.push({ key: 'trial_sweep_stale', severity: 'warn', count: 1, detail: '招待の掃除が30分より長く走っていません（warmupCache の末尾）' });
    var over = tks.filter(function (t) { return String(t.status) === 'open' && nowMs - Number(t.expires_at) > 30 * 60000; }).length;
    if (over) out.push({ key: 'trial_ticket_overdue', severity: 'warn', count: over, detail: '期限を30分以上過ぎても外れていない仮押さえ ' + over + ' 件' });
    var rep = tks.filter(function (t) { return String(t.status) === 'repair_required'; }).length;
    if (rep || (sw && Number(sw.delFail) > 0)) out.push({ key: 'trial_repair', severity: 'warn', count: rep + Number((sw && sw.delFail) || 0), detail: '直し中の券 ' + rep + ' 件・消せなかった ' + Number((sw && sw.delFail) || 0) + ' 件' });
  }
  if (!anyOn) return out;
  var ns = rows && rows.notices ? rows.notices : null, lg = rows && rows.log ? rows.log : null;
  if (get(LB_TRIAL.PROP_RESULT) === 'on' && ns && lg) {
    var bad = ns.filter(function (n) { return !/^c_/.test(String(n.kind)) && (String(n.status) === 'stuck' || String(n.status) === 'dead'); }).length;
    if (bad) out.push({ key: 'trial_notice_stuck', severity: 'warn', count: bad, detail: '送ったか分からない（stuck）・送れなかった（dead）知らせ ' + bad + ' 件' });
    var late = lg.filter(function (r) {
      if (r.attended || Number(r.end_at) > nowMs - 30 * 60000 || Number(r.start_at) < nowMs - LB_TRIAL.RECON_PAST_DAYS * 86400000) return false;
      var n1 = ns.filter(function (n) { return String(n.notice_key) === r.trial_id + '|r1|' + _lbTrialYmd(Number(r.start_at)); })[0];
      return !n1 || String(n1.status) !== 'sent';
    }).length;
    if (late) out.push({ key: 'trial_notice_late', severity: 'warn', count: late, detail: '予定の終わりから30分たっても結果の知らせが送れていない体験 ' + late + ' 件' });
  }
  //   確定の知らせ（I-TRI23）：送ったか分からない（stuck）・送れなかった（dead）。招待が誰かに開いていれば見る
  if (get(LB_TRIAL.PROP_INVITE) && ns) {
    var cbad = ns.filter(function (n) { return /^c_/.test(String(n.kind)) && (String(n.status) === 'stuck' || String(n.status) === 'dead'); }).length;
    if (cbad) out.push({ key: 'trial_confirm_stuck', severity: 'warn', count: cbad, detail: '招待の確定の知らせ：送ったか分からない（stuck）・送れなかった（dead） ' + cbad + ' 件（送り直しは lbTrialNoticeResendStuck の1回だけ）' });
  }
  if (lg) {
    var keep = {}, nk = 0;
    lg.forEach(function (r) { var v = String(r.noshow_kept || ''); if (!v) return; var ym = v.split('|')[1] || '?'; keep[ym] = (keep[ym] || 0) + 1; nk++; });
    if (nk) out.push({ key: 'trial_late_noshow', severity: 'warn', count: nk, detail: '締めた月（か締めたか分からない月）の来なかった体験・報酬の調整が要る ' + Object.keys(keep).sort().map(function (k) { return k + ' ' + keep[k] + '件'; }).join('・') });
  }
  var rc = (all && all.recon) || null;
  if (get(LB_TRIAL.PROP_LOG) === 'on' && rc && Number(rc.added) > 0) out.push({ key: 'trial_recon_added', severity: 'info', count: Number(rc.added), detail: '見回りが足した行（作る処理が落とした数）直近 ' + Number(rc.added) + ' 件' });
  var pu = (all && all.push) || null;
  if (pu && Number(pu.rows) > 500) out.push({ key: 'trial_push_many', severity: 'warn', count: Number(pu.rows), detail: '体験の記録の写しが1日 ' + Number(pu.rows) + ' 行（500 を超えた）' });
  if (st && st.schemaOk === false) out.push({ key: 'trial_schema_bad', severity: 'warn', count: 1, detail: 'D1 の trial_log の形が決めた形と違います（受け口は止まっています）' });
  return out;
}
// ===== TRIAL_END =====

// ==== 設計92 ライトコース（GAS の入口） 始まり ====
// 設計92 ライトコース（30分）：GAS 側の入口（スイッチ・契約の読み・倒れた回数の記録）
//   答えの表そのものは BookingRules.js の区切り「設計92 ライトの長さ」（Worker と同じ写し）。ここは「読む」と「数える」だけ。
//   ★記録は数と固定の鍵だけ（氏名・顧客ID・予約IDを入れない）

var LB_LIGHT = {
  PROP: 'LB_LIGHT_COURSE',          // 無い＝off／'list:<customer_id,...>'／'on'
  STAT_PROP: 'LB_LIGHT_STAT',       // {日(JST): {鍵: 数}}・直近3日・8,000バイト
  KEEP_DAYS: 3, MAX_BYTES: 8000,
  SLOTS30_MAX_BYTES: 512 * 1024,    // 1トレーナーぶんの payload の上限（D1 の1行 2,000,000 バイトの半分以下・設計92 §6-1-1）
  KEY_RE: /^(new|resv|sync|slots):[a-z0-9_:]{1,40}$/
};

// ---- スイッチ ------------------------------------------------------------
function _lbLightRaw() {
  try { return String(PropertiesService.getScriptProperties().getProperty(LB_LIGHT.PROP) || ''); } catch (e) { return ''; }
}
function _lbLightOnFor(customerId) { return _lbLightSwitchFor(_lbLightRaw(), customerId); }
function _lbLightAny() { return _lbLightSwitchAny(_lbLightRaw()); }
// エディタで押す関数（MODEL §7：コードが書く Property は画面から足すものに数えない。Off は値を消す）
function lbLightCourseSetList(idsCsv) {
  var ids = String(idsCsv == null ? '' : idsCsv).split(',').map(function (x) { return x.replace(/^\s+|\s+$/g, ''); }).filter(function (x) { return x; });
  if (!ids.length) return 'ライト：顧客IDを1つ以上渡してください（何も変えていません）';
  PropertiesService.getScriptProperties().setProperty(LB_LIGHT.PROP, 'list:' + ids.join(','));
  return 'ライト：名簿 ' + ids.length + '人に効かせました';
}
function lbLightCourseSetOn() { PropertiesService.getScriptProperties().setProperty(LB_LIGHT.PROP, 'on'); return 'ライト：全員に効かせました'; }
function lbLightCourseSetOff() { PropertiesService.getScriptProperties().deleteProperty(LB_LIGHT.PROP); return 'ライト：止めました（既に取った30分の予約は台帳の長さで扱います）'; }

// ---- 倒れた回数の記録（要求の出口でまとめて1回・ロックの外） ---------------------------
var _LB_LIGHT_TALLY = null;
function _lbLightStatAdd(key, n) {
  try {
    if (!LB_LIGHT.KEY_RE.test(String(key))) key = 'new:other';
    if (!_LB_LIGHT_TALLY) _LB_LIGHT_TALLY = {};
    _LB_LIGHT_TALLY[key] = (_LB_LIGHT_TALLY[key] || 0) + ((typeof n === 'number' && isFinite(n)) ? n : 1);
  } catch (e) {}
}
// 溜めを Script Property へ足す（純粋な合成は _lbLightStatMergeObj）。例外は握りつぶす
function _lbLightStatFlush(nowMs) {
  var t = _LB_LIGHT_TALLY;
  _LB_LIGHT_TALLY = null;
  if (!t) return false;
  try {
    var p = PropertiesService.getScriptProperties();
    var s = _lbLightStatMergeObj(p.getProperty(LB_LIGHT.STAT_PROP), t, (typeof nowMs === 'number') ? nowMs : Date.now());
    if (s === null) return false;
    p.setProperty(LB_LIGHT.STAT_PROP, s);
    return true;
  } catch (e) { return false; }
}
//   raw（今の値）＋ tally → 書く文字（null＝書かない）。直近3日・UTF-8 8,000バイトを超えたら古い日から落とす
function _lbLightStatMergeObj(raw, tally, nowMs) {
  var o = {};
  if (raw) { try { o = JSON.parse(raw); } catch (e) { o = {}; } if (!o || typeof o !== 'object' || Object.prototype.toString.call(o) === '[object Array]') o = {}; }
  var day = _lbLightDayYmd(nowMs);
  var d = (o[day] && typeof o[day] === 'object') ? o[day] : {};
  for (var k in tally) {
    if (!Object.prototype.hasOwnProperty.call(tally, k) || !LB_LIGHT.KEY_RE.test(k)) continue;
    var v = Number(tally[k]); if (!isFinite(v)) continue;
    d[k] = Number(d[k] || 0) + v;
  }
  o[day] = d;
  var days = [];
  for (var dk in o) if (Object.prototype.hasOwnProperty.call(o, dk) && /^\d{4}-\d{2}-\d{2}$/.test(dk)) days.push(dk);
  days.sort(); days = days.slice(-LB_LIGHT.KEEP_DAYS);
  var keep = {};
  for (var i = 0; i < days.length; i++) keep[days[i]] = o[days[i]];
  var s = JSON.stringify(keep);
  while (_lbUtf8Bytes(s) > LB_LIGHT.MAX_BYTES && days.length > 1) { delete keep[days.shift()]; s = JSON.stringify(keep); }
  if (_lbUtf8Bytes(s) > LB_LIGHT.MAX_BYTES) return null;
  return s;
}

// ---- 契約行 → 答えの表の入力 ----------------------------------------------
//   rows＝_lbContractRowsAll の返り値（{row, cols, start:Date|null, end:Date|null}）
function _lbLightRowsFromContract(rows) {
  var out = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var rr = rows[i], cc = rr.cols, r = rr.row;
    var rawStart = cc.start >= 0 ? r[cc.start] : '';
    var hasStart = !(rawStart === '' || rawStart == null);
    out.push({
      type: cc.type >= 0 ? String(r[cc.type] == null ? '' : r[cc.type]) : '',
      method: cc.method >= 0 ? String(r[cc.method] == null ? '' : r[cc.method]) : '',
      course: cc.course >= 0 ? String(r[cc.course] == null ? '' : r[cc.course]) : '',
      start: rr.start ? _lbLightDayYmd(rr.start.getTime()) : '',
      end: rr.end ? _lbLightDayYmd(rr.end.getTime()) : '',
      startBad: hasStart && !rr.start
    });
  }
  return out;
}

// ---- 新しく取る予約の長さ（設計92 §5・1か所だけ） --------------------------------
//   custInfo：{ customerId, customerName, phone?, contractType }・startMs：予約の開始
//   返り値：{ min: 30|60|90, kind: 'light'|'standard'|'trial', src, why, fell }（fell＝判定できず60に倒した）
//   ★スイッチが効かない会員は契約を読まない＝今と同じ（体験90・他60）
//   ★判定できなければ60に倒す（体験の契約の会員は90＝今と同じ）。60分の会員を30分にする向きには倒さない
function _lbSessionMinutesFor(custInfo, startMs, opt) {
  var ci = custInfo || {};
  var trialNow = String(ci.contractType || '').indexOf('体験') >= 0;
  var base = trialNow ? { min: SETTINGS.TRIAL_SESSION_MINUTES || SETTINGS.SESSION_MINUTES, kind: 'trial' } : { min: SETTINGS.SESSION_MINUTES, kind: 'standard' };
  if (!_lbLightOnFor(ci.customerId)) return { min: base.min, kind: base.kind, src: 'off', why: 'ok', fell: false };
  _lbLightStatAdd('new:asked');
  var rows, why = '';
  try {
    rows = (opt && opt.rows) ? opt.rows : _lbContractRowsAll(ci.customerName, ci.phone || '', false, ci.customerId);
    if (!rows || rows.migrationGap) why = 'contract_unread';
    else if (rows.length && rows[0].cols && !(rows[0].cols.course >= 0)) why = 'contract_unread';   // 見出しのコース列が決められない
  } catch (e) { why = 'contract_unread'; }
  if (why) { _lbLightStatAdd('new:' + why); return { min: base.min, kind: base.kind, src: '', why: why, fell: true }; }
  var dec = _lbLightLenDecide(_lbLightRowsFromContract(rows), _lbLightDayYmd(startMs));
  if (dec.min === null) { _lbLightStatAdd('new:' + dec.why); return { min: base.min, kind: base.kind, src: dec.src, why: dec.why, fell: true }; }
  if (dec.why === 'no_row') _lbLightStatAdd('new:no_row');
  if (dec.kind === 'light') { _lbLightStatAdd('new:light'); return { min: 30, kind: 'light', src: dec.src, why: 'ok', fell: false }; }
  //   ライトでない：体験は今と同じ判定（今日の契約の種別）も残す＝体験の会員の90分を失わない
  if (dec.kind === 'trial' || trialNow) return { min: SETTINGS.TRIAL_SESSION_MINUTES || SETTINGS.SESSION_MINUTES, kind: 'trial', src: dec.src, why: dec.why, fell: false };
  return { min: SETTINGS.SESSION_MINUTES, kind: 'standard', src: dec.src, why: dec.why, fell: false };
}

// ---- 既にある予約の長さ（台帳の16列目・スイッチに依らない） --------------------------
//   where：'cancel'|'consume'|'sdc'|'change_old'|'reminder'|'vacancy'|'push'|'import'|'recur'
//   返り値：30|60|90|null（null＝判定できない。呼び手が巻き込まない側で扱う）
function _lbResvLenCounted(row, where) {
  var w = /^[a-z_]{1,20}$/.test(String(where)) ? where : 'other';
  _lbLightStatAdd('resv:' + w + ':n');
  var len = _lbResvLenOf(row);
  if (len === null) _lbLightStatAdd('resv:' + w + ':bad');
  return len;
}

// ---- カレンダーの予定の長さ → 台帳の16列目（W2・W3）-------------------------------
//   30／60 ならその値、それ以外（45・90 等の手で作った長さ・読めない）は空欄＝今と同じ60扱い（E-LIGHT1）
function _lbLenCellFromEvent(ev) {
  try {
    var m = Math.round((ev.getEndTime().getTime() - ev.getStartTime().getTime()) / 60000);
    if (m === 30 || m === 60) return m;
  } catch (e) {}
  _lbLightStatAdd('sync:len_other');
  return '';
}

// ---- チケット補充のコース（設計92 §4）--------------------------------------------
//   rows＝その会員の契約行（_lbContractRowsAll）・dayMs＝補充する日。ライトの月額の行（1日始まり）が掛かっていれば 'ライト'、無ければ ''
function _lbLightRefillCourse(rows, dayMs) {
  var lr = _lbLightRowsFromContract(rows), d = _lbLightDayYmd(dayMs);
  for (var i = 0; i < lr.length; i++) {
    var r = lr[i];
    if (String(r.type).indexOf('チケット') >= 0 || String(r.method).indexOf('チケット') >= 0) continue;
    if (_lbLightCourseClass(r.course) !== 'light') continue;
    if (r.startBad || !/^\d{4}-\d{2}-01$/.test(String(r.start || ''))) continue;
    if (r.start && d < r.start) continue;
    if (r.end && d > r.end) continue;
    return LB_LIGHT_COURSE_WORD;
  }
  return '';
}

// ---- 日次点検の段「ライト」（数と鍵だけ・氏名と顧客IDは出さない）-----------------------
//   getProp を渡す（純粋）。昨日と今日の 0 でない鍵を並べる
// 設計111 今日のまとめの LINE の日次点検（純関数）。st＝/quota/status?summary=1 の応答 { ok, on, days:{ 'YYYY-MM-DD': { 'failed:http': n, 'lost:stale': n, … } } }
//   返り値 [{ count, detail }]。前日（JST）の failed・lost を数える。0件・スイッチ off で0件は何も返さない。読めない形は投げる（呼ぶ側が check_fail）
/**
 * 設計113 タスク連携の日次点検（I-HUB8）。st＝Worker の /quota/status?taskhub=1。返す：[{ count, detail }]（数と理由だけ）
 *   ★止まっていることを黙らせない：見回りが30分超止まった・保留（hold）のまま・写しの途中が30分超・前日に送れなかった通知・
 *     LINE が届かない人・回の作成の遅れ・LINE の通数／書き込みの上限で止めた
 */
function lbTaskHubDailyCheck(st, nowMs) {
  if (!st || st.ok !== true || typeof st.mode !== 'string') throw new Error('TaskHubUnreadable');
  if (st.mode === 'closed') return [];   // まだ始めていない（既定）
  var out = [], now = Number(nowMs);
  var mins = function (t) { return t ? Math.floor((now - Number(t)) / 60000) : null; };
  if (st.mode === 'importing') { var mi = mins(st.movedAt); if (mi == null || mi > 30) out.push({ count: 1, detail: '既存のタスクの写しが終わっていない（' + (mi == null ? '時刻不明' : mi + '分') + '）＝新しい画面が開かない' }); }
  if (st.mode === 'hold') { var dh = st.modeSince ? Math.floor((now - Number(st.modeSince)) / 86400000) : null; out.push({ count: 1, detail: 'タスク連携は保留中（スイッチ TASK_HUB が外れている・' + (dh == null ? '' : dh + '日目・') + '通知・回の作成・朝のまとめが止まっている）' }); }
  var lc = mins(st.lastCronAt);
  if (lc == null || lc > 30) out.push({ count: 1, detail: 'タスクの見回りが止まっている（最後に走ってから ' + (lc == null ? '記録なし' : lc + '分') + '）' });
  var y = st.yesterday || {}, fails = 0, parts = [];
  (y.notify || []).forEach(function (x) { if (x.state === 'failed' && Number(x.n) > 0) { fails += Number(x.n); parts.push((x.reason || '?') + ' ' + Number(x.n)); } });
  if (fails) out.push({ count: fails, detail: '前日にタスクの LINE を送れなかった：' + parts.join('・') + '（http_401＝鍵が切れた疑い・expired＝6時間で届かなかった）' });
  //   設計113 直し1（2026-12-22）：範囲の外の人宛て（owner・pilot の間のトレーナー）は依頼を残し LINE を送らない＝skipped(scope)。本人はまだ気づいていないので数を出す
  var outScope = 0;
  (y.notify || []).forEach(function (x) { if (x.state === 'skipped' && x.reason === 'scope') outScope += Number(x.n || 0); });
  if (outScope) out.push({ count: outScope, detail: '前日、範囲の外の人宛てのタスクの LINE を送らなかった ' + outScope + '件（スイッチ TASK_HUB が ' + st.mode + '・依頼は残り、範囲を広げれば本人の画面に出る）' });
  var r = st.reach || {}, unr = Number(r.not_friend || 0) + Number(r.no_line_id || 0) + Number(r.unknown || 0);
  if (unr) out.push({ count: unr, detail: 'タスクの LINE が届かない人 ' + unr + '人（友だち追加なし ' + Number(r.not_friend || 0) + '・LINE 未連携 ' + Number(r.no_line_id || 0) + '・確かめられない ' + Number(r.unknown || 0) + '）' });
  if (Number(st.genLag || 0) > 1) out.push({ count: Number(st.genLag), detail: 'くり返しのタスクの回の作成が ' + Number(st.genLag) + '日遅れている（失われはしない・追いつけば作る）' });
  var t = st.today || {};
  var cap = Number(y.lineCap || 0) + Number(t.lineCap || 0), full = Number(y.lineCapFull || 0) + Number(t.lineCapFull || 0), wcap = Number(y.writeCap || 0) + Number(t.writeCap || 0);
  if (full) out.push({ count: full, detail: 'タスクの LINE の月の枠を使い切った（朝のまとめも止めている・オーナー宛てだけ送る）' });
  else if (cap) out.push({ count: cap, detail: 'タスクの LINE の即時の上限に達した（即時を止め、朝のまとめだけ送っている）' });
  if (wcap) out.push({ count: wcap, detail: 'タスクの回の作成が1日の上限に達した（残りは次の見回りで作る）' });
  return out;
}

function lbSummaryDailyCheck(st, nowMs) {
  if (!st || st.ok !== true || typeof st.days !== 'object' || !st.days) throw new Error('SummaryUnreadable');
  var y = new Date(Number(nowMs) + 9 * 3600000 - 86400000).toISOString().slice(0, 10);
  var d = st.days[y] || {}, n = 0, parts = [];
  for (var k in d) {
    if (!d.hasOwnProperty(k)) continue;
    if (/^(failed|lost)(:|$)/.test(k) && Number(d[k]) > 0) { n += Number(d[k]); parts.push(k + ' ' + Number(d[k])); }
  }
  if (!n) return [];
  return [{ count: n, detail: '今日のまとめの LINE を送れなかった（' + y + '）：' + parts.join('・') + '（http＝LINE の断り・429 は月の通数の上限の疑い／lost＝届いたか分からない・送り直していない）' }];
}

function lbLightDailyCheck(nowMs, getProp, workerStatus) {
  var raw = getProp(LB_LIGHT.STAT_PROP);
  var o = {};
  if (raw) { try { o = JSON.parse(raw) || {}; } catch (e) { return [{ key: 'light', severity: 'warn', count: 1, detail: 'ライト：記録が壊れています（LB_LIGHT_STAT）' }]; } }
  var out = [];
  var days = [_lbLightDayYmd(nowMs - 86400000), _lbLightDayYmd(nowMs)];
  for (var i = 0; i < days.length; i++) {
    var d = o[days[i]] || {};
    var bad = [], keys = Object.keys(d).sort();
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      if (/^new:(light_mid_month|light_ticket_bridge|course_split|course_mixed|contract_unread)$/.test(key) || /:bad$/.test(key)
          || key === 'sync:len_other' || key === 'slots:omitted' || key === 'slots:too_big_base') if (Number(d[key]) > 0) bad.push(key + '=' + d[key]);
    }
    if (bad.length) out.push({ key: 'light', severity: 'warn', count: bad.length, detail: 'ライト（' + days[i] + '）：' + bad.join('・') + '（母数 asked=' + (d['new:asked'] || 0) + '）' });
  }
  //   Worker の light_stat（会員の枠）。読めなかったら1行（0件と取り違えない）。スイッチが off なら Worker は何も数えない
  if (workerStatus !== undefined) {
    if (!workerStatus || workerStatus.ok !== true || !workerStatus.days || typeof workerStatus.days !== 'object') {
      if (_lbLightAny()) out.push({ key: 'light', severity: 'warn', count: 1, detail: 'ライト：Worker の記録（light_stat）が読めません' });
    } else {
      for (var j = 0; j < days.length; j++) {
        var w = workerStatus.days[days[j]] || {}, wb = [], wk = Object.keys(w).sort();
        for (var x = 0; x < wk.length; x++) if (/^w:(light_mid_month|light_ticket_bridge|course_split|course_mixed|contract_stale|slots30_missing)$/.test(wk[x]) && Number(w[wk[x]]) > 0) wb.push(wk[x] + '=' + w[wk[x]]);
        if (wb.length) out.push({ key: 'light', severity: 'warn', count: wb.length, detail: 'ライト・会員の枠（' + days[j] + '）：' + wb.join('・') + '（母数 w:asked=' + (w['w:asked'] || 0) + '）' });
      }
    }
  }
  return out;
}

// ---- 会員の枠の選び分け（設計92 §6-1・GAS の入口 getTrainerSlots）--------------------------
//   枠を見る人の会員（ライトが効く会員だけ）。返り値 { cust } ／ { forbidden: true } ／ {}（今と同じ60分の組）
//   会員本人＝検証済みの lineUserId から。トレーナー＝body.forCustomerId（担当でなければ拒否）。トレーナーが一覧を見るだけ＝{}
function _lbLightSlotCust(body, lineUserId) {
  if (!_lbLightAny()) return {};   // off：何も読まない＝今と同じ（代行の forCustomerId も見ない）
  var fc = String((body && body.forCustomerId) || '').replace(/^\s+|\s+$/g, '');
  var cust = null;
  if (_lbIsTrainerCaller(lineUserId)) {
    if (!fc) return {};
    var tr = requireTrainer(lineUserId);
    var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
    if (!tr || !sh || sh.getLastRow() < 2) return { forbidden: true };
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, MAP_COL.NOTE).getValues(), row = null;
    for (var i = 0; i < v.length; i++) if (String(v[i][MAP_COL.CUSTOMER_ID - 1]) === fc) { row = v[i]; break; }
    if (!row) return { forbidden: true };
    if (!_lbTrainerMaySeeCustomer(tr, String(row[MAP_COL.TRAINER_ID - 1] || ''))) return { forbidden: true };
    cust = { customerId: fc, customerName: String(row[MAP_COL.NAME - 1] || ''), contractType: String(row[MAP_COL.CONTRACT_TYPE - 1] || ''), phone: String(row[MAP_COL.PHONE - 1] || '') };
  } else {
    var rec = null;
    try { rec = lineUserId ? getCustomerByLine(lineUserId) : null; } catch (e) { rec = null; }
    if (!rec || !rec.data) return {};
    cust = { customerId: String(rec.data[MAP_COL.CUSTOMER_ID - 1] || ''), customerName: String(rec.data[MAP_COL.NAME - 1] || ''),
             contractType: String(rec.data[MAP_COL.CONTRACT_TYPE - 1] || ''), phone: '' };
  }
  if (!cust.customerId || !_lbLightOnFor(cust.customerId)) return {};
  return { cust: cust };
}

//   日ごとに 60分の組か30分の組を採って1本にする（純粋）。lenOf(ymd) → 30|60
//   返り値 { slots } ／ { missing: true }（30分の日があるのに slots30 が無い）
//   rangeDays（任意）：問い合わせの期間の日（YYYY-MM-DD）。★枠の有無に依らず30分の日を見つけるため（60分の枠が0件の日・slots30 が無い日）
function _lbLightPickSlots(slots60, slots30, lenOf, rangeDays) {
  var days = {}, all = (slots60 || []).concat(slots30 || []);
  for (var r0 = 0; r0 < (rangeDays || []).length; r0++) days[rangeDays[r0]] = true;
  for (var i = 0; i < all.length; i++) days[_lbLightDayYmd(new Date(all[i].startISO).getTime())] = true;
  var len = {}, need30 = false;
  for (var d in days) if (Object.prototype.hasOwnProperty.call(days, d)) { len[d] = lenOf(d); if (len[d] === 30) need30 = true; }
  if (need30 && !Array.isArray(slots30)) return { missing: true };
  var out = [];
  for (var a = 0; a < (slots60 || []).length; a++) if (len[_lbLightDayYmd(new Date(slots60[a].startISO).getTime())] !== 30) out.push(slots60[a]);
  for (var b = 0; b < (slots30 || []).length; b++) if (len[_lbLightDayYmd(new Date(slots30[b].startISO).getTime())] === 30) out.push(slots30[b]);
  out.sort(function (x, y) { return x.startISO < y.startISO ? -1 : (x.startISO > y.startISO ? 1 : 0); });
  return { slots: out };
}

//   問い合わせの期間の日（今日〜予約できる最終日・JST）。枠の有無に依らない
function _lbLightRangeDays(nowMs) {
  var out = [], end = _lbBookingHorizonEnd(new Date(nowMs)).getTime();
  for (var t = nowMs, n = 0; t <= end && n < 100; t += 86400000, n++) out.push(_lbLightDayYmd(t));
  var last = _lbLightDayYmd(end);
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

//   その会員の日ごとの長さ（GAS 版 §5）。契約は1回だけ読む。判定できない日は60（§5-2）・数える
function _lbLightLenOfFn(cust) {
  _lbLightStatAdd('new:asked');
  var rows = null, bad = '';
  try {
    rows = _lbContractRowsAll(cust.customerName, cust.phone || '', false, cust.customerId);
    if (!rows || rows.migrationGap || (rows.length && rows[0].cols && !(rows[0].cols.course >= 0))) bad = 'contract_unread';
  } catch (e) { bad = 'contract_unread'; }
  if (bad) { _lbLightStatAdd('new:' + bad); return function () { return 60; }; }
  var lr = _lbLightRowsFromContract(rows), seen = {};
  return function (ymd) {
    var dec = _lbLightLenDecide(lr, ymd);
    if (!seen[dec.why]) { seen[dec.why] = 1; if (dec.min === null || dec.why === 'no_row') _lbLightStatAdd('new:' + dec.why); else if (dec.min === 30) _lbLightStatAdd('new:light'); }
    return dec.min === 30 ? 30 : 60;
  };
}
// ==== 設計92 ライトコース（GAS の入口） 終わり ====

// ============================================================
// ▼設計108 友だちの関門（2026-12-15）★新しいファイルにしない（反映の許可一覧＝.github/workflows の gas-deploy に無いと反映が止まる）
//   会員本人の登録・新しい予約の前に、顧客向けの公式LINE（Messaging API）の友だちかを確かめる。
//   ★友だちでないと確定したとき（profile が 404）だけ止める。確かめられないときは通して数える（MODEL §0 の例外 E-FRIEND1）
//   ★スイッチ LB_FRIEND_GATE：厳密に 'log'＝数えるだけ／厳密に 'on'＝止める／それ以外＝何もしない（LINE へ問い合わせない）
//   ★LINE のユーザーID は検証済みの ID トークンからのものだけ。数・ログ・応答に書かない
// ============================================================
var LB_FRIEND_OPS = {
  line_selfRegister: 1, line_verifyMembership: 1, line_makeReservationLine: 1,
  line_makeRecurringReservation: 1, line_makeBatchReservation: 1, line_makeTransferReservation: 1
};
var LB_FRIEND = { PROP: 'LB_FRIEND_GATE', STAT: 'LB_FRIEND_STAT', CACHE_SEC: 3600, DAYS: 7,
  MESSAGE: '公式LINEの友だち追加（ブロック中の方はブロック解除）をしてから、もう一度お試しください。' };

function _lbFriendMode() {
  var v = '';
  try { v = String(PropertiesService.getScriptProperties().getProperty(LB_FRIEND.PROP) || ''); } catch (e) { return 'off'; }
  return (v === 'on' || v === 'log') ? v : 'off';
}

// 'friend' | 'not_friend' | 'unknown'
function _lbFriendState(lineUserId) {
  var uid = String(lineUserId || '');
  if (!/^U[0-9a-f]{32}$/.test(uid)) return 'unknown';
  var token = '';
  try { token = PropertiesService.getScriptProperties().getProperty('LINE_MESSAGING_TOKEN') || ''; } catch (e) { return 'unknown'; }
  if (!token) return 'unknown';
  var cache = null;
  try { cache = CacheService.getScriptCache(); if (cache.get('lbfg:' + uid) === '1') return 'friend'; } catch (e) { cache = null; }
  var code = 0;
  try {
    var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/profile/' + uid, {
      method: 'get', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
    code = Number(res.getResponseCode());
  } catch (e) { return 'unknown'; }
  if (code === 200) {
    //   ★友だちである答えだけ控える（友だちでない答えは控えない＝追加した直後に通る）
    try { if (cache) cache.put('lbfg:' + uid, '1', LB_FRIEND.CACHE_SEC); } catch (e) {}
    return 'friend';
  }
  if (code === 404) return 'not_friend';
  return 'unknown';
}

// 数（JST の日ごと・直近7日・ID は持たない）。ロックを取らない＝同時の回が落ちることがある（下限）。失敗しても結果を変えない
function _lbFriendTally(st, blocked) {
  try {
    var props = PropertiesService.getScriptProperties();
    var all = {};
    try { all = JSON.parse(props.getProperty(LB_FRIEND.STAT) || '{}') || {}; } catch (e) { all = {}; }
    var day = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    var d = all[day] || { friend: 0, not_friend: 0, unknown: 0, blocked: 0 };
    if (st === 'friend' || st === 'not_friend' || st === 'unknown') d[st] = (Number(d[st]) || 0) + 1;
    if (blocked) d.blocked = (Number(d.blocked) || 0) + 1;
    all[day] = d;
    var keys = Object.keys(all).sort();
    while (keys.length > LB_FRIEND.DAYS) delete all[keys.shift()];
    props.setProperty(LB_FRIEND.STAT, JSON.stringify(all));
  } catch (e) {}
}

// 対象の操作で、止めるときだけ答えを返す。それ以外は null（今までどおり進む）
function _lbFriendGate(action, lineUserId) {
  try {
    if (!LB_FRIEND_OPS[String(action || '')]) return null;
    var mode = _lbFriendMode();
    if (mode === 'off') return null;
    var st = _lbFriendState(lineUserId);
    var block = (mode === 'on' && st === 'not_friend');
    _lbFriendTally(st, block);
    if (!block) return null;
    return { success: false, code: 'NOT_FRIEND', message: LB_FRIEND.MESSAGE };
  } catch (e) {
    return null;   // 関門の中の例外で登録・予約を止めない（E-FRIEND1）
  }
}

// ── エディタから押す（引数なし） ──
function lbFriendGateSetLog() { PropertiesService.getScriptProperties().setProperty(LB_FRIEND.PROP, 'log'); return 'LB_FRIEND_GATE=log（数えるだけ）'; }
function lbFriendGateSetOn()  { PropertiesService.getScriptProperties().setProperty(LB_FRIEND.PROP, 'on');  return 'LB_FRIEND_GATE=on（友だちでない登録・予約を止める）'; }
function lbFriendGateSetOff() { PropertiesService.getScriptProperties().deleteProperty(LB_FRIEND.PROP);      return 'LB_FRIEND_GATE を外した（何もしない）'; }
function lbFriendGateReport() {
  var p = PropertiesService.getScriptProperties();
  var out = 'LB_FRIEND_GATE=' + _lbFriendMode() + '\n' + (p.getProperty(LB_FRIEND.STAT) || '{}');
  Logger.log(out);
  return out;
}
// ▲設計108 友だちの関門ここまで

// ▼設計105 S3 の土台（予約の正本を D1 へ切り替える・GAS 側）
// 設計105 S3（予約の正本を D1 へ切り替える）の GAS 側の土台（2026-12-17）
//   ・モード LB_RESV_MODE と切り替えの記録 LB_RESV_CUTOVER を読む（§2-2。読むのは書き込みのロックの後）
//   ・ledger で書く前に Worker の truth を1回読む（§2-2 ⑥・/resv/status {light:true}）
//   ・R の関数の頭で断る（§3 の R）
//   ・Worker の確定の窓口へ送る（§4-1・回数の表 LB_RESV_RETRY）
//   ★判定できないときは書かない側へ倒す（MODEL §0）。倒れた回数は LB_RESV_STAT に数える（Script Property は1つだけ足す）
//   ★個人情報を数・記録に書かない（コードと件数だけ）

// 回数の表（設計105 §4-1「回数の表」・ここだけが GAS 側の正。Worker 側は worker/src/routes/resv-outbox.js RESV_RETRY と同じ値＝検査で突き合わせる）
var LB_RESV_RETRY = {
  SYNC_RESEND: 2,                 // 同期の経路の Worker への送り直し（確定・void）
  SYNC_BUDGET_MS: 20000,          //   予算
  DECIDE_LEASE_MS: 10 * 60000,    // confirmed の op を決める（拾い役）：リース
  DECIDE_MAX: 6,                  //   上限 → needs_owner
  APPLY_LEASE_MS: 5 * 60000,      // committed の後の job を当てる（拾い役）
  APPLY_MAX: 3,                   //   上限 → dead
  LONG_RETRIES: 7                 // dead のやり直しが7回以上＝長期化
};
var LB_RESV_STAT_KEYS = ['ledger_truth_unknown', 'resv_mode_mismatch', 'mode_unreadable', 'refused_r', 'frozen', 'outcome_pending', 'confirm_ng', 'confirm_ok',
  'remain_diff', 'ledger_catching_up', 'void_ok', 'void_pending', 'ack_fail', 'apply_fail', 'recheck_conflict', 'many_shortfall',
  'pickup_busy', 'pickup_applied', 'pickup_apply_fail', 'pickup_commit', 'pickup_void', 'pickup_needs_owner', 'notify_maybe_lost'];
// ★W・R の全部の経路が配線済みになるまで d1 にしない（関門② 重：配線前に d1 にすると W の経路が D1 を通らずに書く）。
//   true にするのは gas-resv-inventory の WIRED が W・R の全部を含むときだけ（同じ検査で突き合わせる）
var LB_RESV_D1_READY = true;
var _LB_RESV_TRUTH_SEEN = null;   // 1回の実行で1回だけ truth を読む（§2-2 ⑥）

// モード（§2-2）：'ledger' | 'freeze' | 'd1'。★知らない値・読めない・記録と合わない＝freeze
//   ledger になれるのは、切り替えの記録が無いか、記録が {dir:'ledger', step:'done'} のときだけ
//   d1 になれるのは、値が 'd1' で記録が dir='d1' のときだけ（Worker の truth の見張りが最後の砦）
function _lbResvModeOf(modeRaw, cutRaw) {
  var mode = modeRaw == null ? null : String(modeRaw);
  var cut = null;
  if (cutRaw != null && cutRaw !== '') {
    try { cut = JSON.parse(String(cutRaw)); } catch (e) { return 'freeze'; }
    if (!cut || typeof cut !== 'object' || (cut.dir !== 'd1' && cut.dir !== 'ledger')) return 'freeze';
  }
  if (mode === 'freeze') return 'freeze';
  if (mode === 'd1') return (LB_RESV_D1_READY === true && cut && cut.dir === 'd1') ? 'd1' : 'freeze';
  if (mode === null || mode === 'ledger') {
    if (!cut) return 'ledger';
    return (cut.dir === 'ledger' && cut.step === 'done') ? 'ledger' : 'freeze';
  }
  return 'freeze';
}
function _lbResvMode() {
  try {
    var p = PropertiesService.getScriptProperties();
    return _lbResvModeOf(p.getProperty('LB_RESV_MODE'), p.getProperty('LB_RESV_CUTOVER'));
  } catch (e) { _lbResvCount('mode_unreadable'); return 'freeze'; }
}

// 数える（コードごとの件数だけ・直近7日）
function _lbResvCount(key) {
  if (LB_RESV_STAT_KEYS.indexOf(key) < 0) return;
  try {
    var p = PropertiesService.getScriptProperties(), o = {};
    try { o = JSON.parse(p.getProperty('LB_RESV_STAT') || '{}') || {}; } catch (e0) { o = {}; }
    var day = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    var d = o[day] || (o[day] = {});
    d[key] = Math.min(1e6, (Number(d[key]) || 0) + 1);
    var days = Object.keys(o).sort();
    while (days.length > 7) delete o[days.shift()];
    p.setProperty('LB_RESV_STAT', JSON.stringify(o));
  } catch (e) {}
}

// Worker の /resv/* へ送る。返す：{ http, body }（body は JSON か null）／送れなかった・例外＝null
function _lbS3Post(path, payload) {
  try {
    var url = _lbProp('EDGE_URL'), secret = _lbProp('EDGE_SECRET');
    if (!url || !secret) return null;
    var res = UrlFetchApp.fetch(String(url).replace(/\/+$/, '') + path, {
      method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': secret },
      payload: JSON.stringify(payload || {}), muteHttpExceptions: true
    });
    var body = null;
    try { body = JSON.parse(res.getContentText()); } catch (e1) { body = null; }
    return { http: res.getResponseCode(), body: body };
  } catch (e) { return null; }
}

// ledger で書く前に Worker の truth を確かめる（§2-2 ⑥）。返す：null＝書いてよい／{success:false, code} ＝書かない
//   d1 なら書かずに freeze に倒して知らせる（RESV_MODE_MISMATCH）。読めなければ書かない（BUSY・ledger_truth_unknown）
function _lbResvLedgerTruthCheck() {
  //   ★読んだ結果は成功・失敗とも1回の実行の間覚える（同じ実行で2回目は Worker を読まない・関門② 中）
  if (_LB_RESV_TRUTH_SEEN === 'ledger') return null;
  if (_LB_RESV_TRUTH_SEEN === 'd1') return { success: false, code: 'RESV_FROZEN' };
  if (_LB_RESV_TRUTH_SEEN === 'unknown') return { success: false, code: 'BUSY', reason: 'busy_retry' };
  var r = _lbS3Post('/resv/status', { light: true });
  var t = r && r.http === 200 && r.body && r.body.success === true ? r.body.truth : undefined;
  if (t === 'ledger') { _LB_RESV_TRUTH_SEEN = 'ledger'; return null; }
  if (t === 'd1') { _LB_RESV_TRUTH_SEEN = 'd1'; _lbResvMismatch(); return { success: false, code: 'RESV_FROZEN' }; }
  _LB_RESV_TRUTH_SEEN = 'unknown';
  _lbResvCount('ledger_truth_unknown');
  return { success: false, code: 'BUSY', reason: 'busy_retry' };
}
// GAS が ledger なのに Worker が d1（§2-2 ③）：次の書き込みから止める＝freeze にしてオーナーへメール
function _lbResvMismatch() {
  _lbResvCount('resv_mode_mismatch');
  try { PropertiesService.getScriptProperties().setProperty('LB_RESV_MODE', 'freeze'); } catch (e) {}
  try { if (typeof _lbHealMail === 'function') _lbHealMail('【要対応】予約のモードの食い違い（RESV_MODE_MISMATCH）',
    'GAS の予約のモードが ledger のまま、予約の正本（Worker）が d1 でした。GAS を freeze にし、新しい予約・変更を止めています。\n'
    + '切り替えの記録（LB_RESV_CUTOVER）と Worker の truth を確かめてください（設計105 §2-2）。'); } catch (e2) {}
}

// 書く関数の頭（ロックの後）で呼ぶ。返す：{ mode:'ledger'|'d1' }＝進めてよい／{ refuse:{success:false, code} }＝何も書かずに返す
function _lbResvGate() {
  var m = _lbResvMode();
  if (m === 'freeze') { _lbResvCount('frozen'); return { refuse: { success: false, code: 'RESV_FROZEN' } }; }
  if (m === 'ledger') {
    var ng = _lbResvLedgerTruthCheck();
    return ng ? { refuse: ng } : { mode: 'ledger' };
  }
  return { mode: 'd1' };
}

// R の関数の頭（ロックを取る関数はロックの後）で呼ぶ（§3 の R）。返す：null＝進めてよい（ledger で Worker も ledger）／断りの結果
function _lbResvRefuseUnlessLedger() {
  var g = _lbResvGate();
  if (g.refuse) { _lbResvCount('refused_r'); return g.refuse; }
  if (g.mode !== 'ledger') { _lbResvCount('refused_r'); return { success: false, code: 'TRUTH_D1' }; }
  return null;
}
//   R の関数で、断ったら例外で止める版（エディタ・作業依頼から人が実行する関数は戻り値を見ないことがあるため）
function _lbResvRequireLedger(fn) {
  var ng = _lbResvRefuseUnlessLedger();
  if (ng) throw new Error((fn || 'この関数') + ' は予約の正本が D1 の間（または切り替えの途中）は実行できません（' + ng.code + '・設計105 §3）');
}

// Worker の確定の窓口（/resv/confirm・/resv/void など）へ、同じ op で送り直しつきで送る（§4-1・回数の表）
//   返す：{ ok:true, body } ／ { ok:false, code, body }（Worker が断った＝何も書いていない）／ { ok:false, code:'OUTCOME_PENDING' }（分からない）
//   ★断りと分からないの区別：JSON の success:false と code があれば断り（Worker はどの断りも書く前に返す）。それ以外（5xx・通信の失敗・読めない応答）は分からない
function _lbResvSend(path, payload) {
  var t0 = Date.now();
  for (var i = 0; i <= LB_RESV_RETRY.SYNC_RESEND; i++) {
    if (i > 0 && Date.now() - t0 > LB_RESV_RETRY.SYNC_BUDGET_MS) break;
    var r = _lbS3Post(path, payload);
    if (r && r.body && typeof r.body === 'object') {
      if (r.http === 200 && r.body.success === true) { _lbResvCount('confirm_ok'); return { ok: true, body: r.body }; }
      if (r.body.success === false && typeof r.body.code === 'string' && r.http >= 400 && r.http < 500) {
        _lbResvCount('confirm_ng');
        return { ok: false, code: r.body.code, body: r.body };
      }
    }
  }
  _lbResvCount('outcome_pending');
  return { ok: false, code: 'OUTCOME_PENDING' };
}
function _lbResvConfirm(payload) { return _lbResvSend('/resv/confirm', payload); }
function _lbResvVoid(opId) { return _lbResvSend('/resv/void', { opId: opId }); }

// エディタから切り替える（§2-2）。画面からは足さない
//   'freeze'：いつでも／'ledger'：Worker の truth が ledger で、切り替えの記録が ledger を許すときだけ／'d1'：Worker の truth が d1 で記録が dir='d1' のときだけ
function lbResvModeSet(mode) {
  var m = String(mode || '');
  var p = PropertiesService.getScriptProperties();
  if (m === 'freeze') { p.setProperty('LB_RESV_MODE', 'freeze'); return { success: true, mode: 'freeze' }; }
  if (m !== 'ledger' && m !== 'd1') return { success: false, code: 'BAD_MODE' };
  var r = _lbS3Post('/resv/status', { light: true });
  var t = r && r.http === 200 && r.body && r.body.success === true ? r.body.truth : undefined;
  if (t !== m) return { success: false, code: 'TRUTH_DIFFERS', truth: t === undefined ? null : t };
  if (_lbResvModeOf(m, p.getProperty('LB_RESV_CUTOVER')) !== m) return { success: false, code: 'CUTOVER_RECORD' };
  p.setProperty('LB_RESV_MODE', m);
  return { success: true, mode: m };
}
// ▲設計105 S3 の土台ここまで

// ▼設計105 S3 の W（Worker の確定を先に呼ぶ書き手の共通部品・§4-1）
//   並び：ロック → モード → カレンダーを読まない判定 → Worker 確定 → カレンダーを読む判定（NG なら void）→ 予定を作る → 2回目の読み
//         → commit の形（期待のカレンダーごとに lbrid／印が一致する予定がちょうど1つ）→ 台帳など → /resv/ack {commit:true}
//   ★結果が分からないときは OUTCOME_PENDING（何も書いていないとは言わない）。D1 の op は confirmed のまま残り、拾い役が決める
//   ★説明欄の lbrid の行と印 lbResId で自分の予定を見分ける（空き枠・埋まりの判定には lbrid を使わない・I-BK7）
var LB_S3 = {
  RID_LINE: 'lbrid：',
  TAG: 'lbResId',
  OP_ID_RE: /^[A-Za-z0-9:#_-]{8,80}$/,
  MSG: {
    PENDING: 'ただいま混み合っています。ご予約が取れたかを予約の一覧でお確かめください（二重にならないよう、もう一度押す前にご確認ください）。',
    NOT_FRESH: '契約の情報を更新しています。少し時間をおいてもう一度お試しください（まだ何も変更されていません）。',
    PREVIOUS: '前回のご予約を確認しています。少し時間をおいてお試しください（まだ何も変更されていません）。',
    CATCHING: '予約の記録を更新しています。少し時間をおいてお試しください（まだ何も変更されていません）。',
    NOT_DONE: 'ご予約は取れていません（何も変更されていません）。もう一度お選びください。',
    STATE: 'ご予約の状態が変わっています。画面を開き直してください（まだ何も変更されていません）。'
  }
};

// op_id：画面が送った値（形が合うときだけ）・無ければ 'G'+UUID（§4-5）
function _lbS3OpId(raw, prefix) {
  var s = raw == null ? '' : String(raw);
  return LB_S3.OP_ID_RE.test(s) ? s : (prefix || 'G') + Utilities.getUuid();
}
// Worker のコード → 画面の結果（§4-1 の表）。何も書いていない断りだけ（OUTCOME_PENDING は分からない）
function _lbS3Ng(code) {
  var c = String(code || '');
  if (c === 'SLOT_TAKEN') return { success: false, code: 'SLOT_TAKEN', message: 'この時間帯はすでに予約が入りました。別の時間をお選びください。' };
  if (c === 'NO_REMAIN') return { success: false, code: 'NO_REMAINING', message: '予約可能な残数がありません。' };
  if (c === 'NO_TRANSFER_CREDIT') return { success: false, code: 'NO_TRANSFER_ENTITLEMENT', message: '有効な振替権がありません。振替は当日キャンセルから6日以内にご利用いただけます。' };
  if (c === 'NOT_FRESH') return { success: false, code: 'NOT_FRESH', message: LB_S3.MSG.NOT_FRESH };
  if (c === 'PREVIOUS_PENDING') return { success: false, code: 'PREVIOUS_PENDING', message: LB_S3.MSG.PREVIOUS };
  if (c === 'OP_REUSED' || c === 'VOIDED') return { success: false, code: 'NOT_DONE', message: LB_S3.MSG.NOT_DONE };
  if (c === 'STATE_CONFLICT') return { success: false, code: 'STATE_CONFLICT', message: LB_S3.MSG.STATE };
  if (c === 'OUTCOME_PENDING') return { success: false, code: 'OUTCOME_PENDING', message: LB_S3.MSG.PENDING };
  if (/^BAD_/.test(c)) return { success: false, code: 'BAD_REQUEST', message: 'ご予約の内容が正しくありません。画面を開き直してください（まだ何も変更されていません）。' };
  //   REV_CONFLICT・NOT_READY・TRUTH・INTERNAL_MISMATCH・RULES_MISMATCH・REMAIN_DIFF・知らないコード＝もう一度
  return { success: false, code: 'BUSY', reason: 'busy_retry', message: LB_LC.BUSY_MESSAGE };
}
// カレンダーの判定が NG：同じ op を void。void できたら元の NG・分からなければ OUTCOME_PENDING（D1 は confirmed のまま＝拾い役が決める）
function _lbS3VoidThen(opId, ng) {
  var v = _lbResvVoid(opId);
  if (v.ok) { _lbResvCount('void_ok'); return ng; }
  _lbResvCount('void_pending');
  return _lbS3Ng('OUTCOME_PENDING');
}
// GAS の残数が NG のとき：台帳の後始末が D1 に追いついていない会員なら NO_REMAIN でなく LEDGER_CATCHING_UP（拾い役を一回限りで起こす）
//   聞けなければ null（今どおり GAS の NO_REMAIN＝書かない側）
function _lbS3LagRefuse(customerId) {
  var r = _lbS3Post('/resv/member-lag', { customerId: String(customerId || '') });
  if (!(r && r.http === 200 && r.body && r.body.success === true && r.body.lagging === true)) return null;
  _lbResvCount('ledger_catching_up');
  try { if (typeof _lbScheduleCalSync === 'function') _lbScheduleCalSync(); } catch (e) {}
  return { success: false, code: 'LEDGER_CATCHING_UP', message: LB_S3.MSG.CATCHING };
}
// /resv/ack（1回だけ・失敗は握りつぶして数える）。返す：true＝届いた
function _lbS3Ack(opId, o) {
  var p = { opId: opId };
  for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) p[k] = o[k];
  var r = _lbS3Post('/resv/ack', p);
  var ok = !!(r && r.http === 200 && r.body && r.body.success === true);
  if (!ok) _lbResvCount('ack_fail');
  return ok;
}
// commit の ack（同じ要求で送り直し・回数の表）。返す true＝committed になった（既に committed も含む）／false＝分からない・断られた
function _lbS3Commit(opId, o) {
  var p = { opId: opId, commit: true };
  for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) p[k] = o[k];
  var r = _lbResvSend('/resv/ack', p);
  if (!r.ok) _lbResvCount('ack_fail');
  return r.ok === true;
}
// 同期の経路で当てきれなかった：持っている job を拾い役へすぐ渡す（§4-1「ack とリース」）
function _lbS3ReleaseAll(cf) {
  var rel = [];
  for (var i = 0; i < (cf.jobs || []).length; i++) rel.push({ jobId: cf.jobs[i].jobId, leaseToken: cf.leaseToken });
  if (rel.length) _lbS3Ack(cf.opId, { release: rel });
}

// ---- 予定の見分け（§4-1「予定の見分け」）----
//   説明欄の lbrid の行を1つにする（他の行は変えない）。rid が空なら lbrid の行を消すだけ
function _lbDescWithRid(desc, rid) {
  var lines = String(desc == null ? '' : desc).split('\n').filter(function (l) { return l.indexOf(LB_S3.RID_LINE) !== 0; });
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (rid) lines.push(LB_S3.RID_LINE + rid);
  return lines.join('\n');
}
//   予定の rid（印・説明欄の lbrid）。読めなければ ''
function _lbS3EvRids(ev) {
  var tag = '', line = '';
  try { tag = String(ev.getTag(LB_S3.TAG) || ''); } catch (e) { tag = ''; }
  try {
    var ls = String(ev.getDescription() || '').split('\n');
    for (var i = 0; i < ls.length; i++) if (ls[i].indexOf(LB_S3.RID_LINE) === 0) { line = ls[i].slice(LB_S3.RID_LINE.length).replace(/\s+$/, ''); break; }
  } catch (e2) { line = ''; }
  return { tag: tag, line: line };
}
function _lbS3IsMine(ev, rid) { var r = _lbS3EvRids(ev); return !!rid && (r.tag === rid || r.line === rid); }
//   そのカレンダーの [startMs, endMs) と重なる予定のうち、rid の予定（exact＝開始・終了が同じものだけ）
function _lbS3FindMine(cal, startMs, endMs, rid, exact) {
  var evs = cal.getEvents(new Date(startMs), new Date(endMs)), out = [];
  for (var i = 0; i < evs.length; i++) {
    if (!_lbS3IsMine(evs[i], rid)) continue;
    if (exact && !(evs[i].getStartTime().getTime() === startMs && evs[i].getEndTime().getTime() === endMs)) continue;
    out.push(evs[i]);
  }
  return out;
}
//   rid の予定を作る（冪等：あれば作らない・印が無ければ付け直す・2つ以上は例外 S3_AMBIGUOUS）。印が付けられなければ例外（job を done にしない）
function _lbS3EnsureEvent(cal, rid, title, startMs, endMs, desc) {
  var mine = _lbS3FindMine(cal, startMs, endMs, rid, false);
  if (mine.length > 1) throw new Error('S3_AMBIGUOUS');
  var ev = mine[0] || cal.createEvent(title, new Date(startMs), new Date(endMs), { description: _lbDescWithRid(desc, rid) });
  if (String(ev.getTag(LB_S3.TAG) || '') !== rid) ev.setTag(LB_S3.TAG, rid);
  return ev;
}
//   期待のカレンダー（B1・担当）。担当のカレンダーが無い担当は B1 だけ（今の作り方と同じ）
function _lbS3Cals(trainer) {
  var out = [{ k: 'b1', cal: CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1) }];
  var t = trainer && trainer.email ? CalendarApp.getCalendarById(trainer.email) : null;
  if (t) out.push({ k: 'tr', cal: t });
  return out;
}
// 2回目の読み（§4-1）：自分の予定以外の埋まりが重なるか。返す true／false／null（読めない）
//   B1：[消化] は席を空ける・exStart（変更の旧の予定）は除く。担当：埋まりの題（予約・休憩・ブロック）だけ・シフトは見ない
//   trainerOnly：担当だけを読む（担当替え＝B1 の予定はその予約自身で、席は変わらない）
function _lbS3OthersOverlap(rid, trainer, startMs, endMs, exStart, trainerOnly) {
  try {
    var b1 = trainerOnly ? null : CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
    if (!b1 && !trainerOnly) return null;
    var evs = trainerOnly ? [] : b1.getEvents(new Date(startMs), new Date(endMs));
    for (var i = 0; i < evs.length; i++) {
      var ev = evs[i];
      if (String(ev.getTitle()).indexOf('[消化]') === 0) continue;
      if (_lbS3IsMine(ev, rid)) continue;
      if (exStart && ev.getStartTime().getTime() === exStart) continue;
      if (_lbEventOverlaps(ev, startMs, endMs)) return true;
    }
    if (trainer && trainer.email) {
      var tc = CalendarApp.getCalendarById(trainer.email);
      if (!tc) return null;
      var te = tc.getEvents(new Date(startMs), new Date(endMs));
      for (var j = 0; j < te.length; j++) {
        var t = String(te[j].getTitle());
        if (isShiftEvent(t) || !_lbIsBusyTitle(t)) continue;
        if (_lbS3IsMine(te[j], rid)) continue;
        if (exStart && te[j].getStartTime().getTime() === exStart) continue;
        if (_lbEventOverlaps(te[j], startMs, endMs)) return true;
      }
    }
    return false;
  } catch (e) { return null; }
}
// 自分の予定を消し、消えたことを読み直して確かめる。返す true＝消えた／false＝消せない・確かめられない
function _lbS3DeleteMine(cals, rid, startMs, endMs) {
  try {
    for (var i = 0; i < cals.length; i++) {
      var m = _lbS3FindMine(cals[i].cal, startMs, endMs, rid, false);
      for (var j = 0; j < m.length; j++) m[j].deleteEvent();
    }
    for (var k = 0; k < cals.length; k++) if (_lbS3FindMine(cals[k].cal, startMs, endMs, rid, false).length) return false;
    return true;
  } catch (e) { return false; }
}
// commit の形：期待のカレンダーごとに、期待の開始・終了で rid の予定がちょうど1つ
function _lbS3CommitShape(cals, rid, startMs, endMs) {
  try {
    for (var i = 0; i < cals.length; i++) if (_lbS3FindMine(cals[i].cal, startMs, endMs, rid, true).length !== 1) return false;
    return true;
  } catch (e) { return false; }
}
// 台帳の行（9列目の予約ID）を探す。返す 行番号（2〜）／0＝無い。読めなければ例外
function _lbS3LedgerRowOf(rid) {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) throw new Error('S3_NO_LEDGER');
  var n = sh.getLastRow() - 1;
  if (n < 1) return 0;
  var v = sh.getRange(2, 9, n, 1).getValues();
  for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0] == null ? '' : v[i][0]).split('|')[0].replace(/^\s+|\s+$/g, '') === rid) return i + 2;
  return 0;
}

// ---- reserve（§4-1 の表の1行目）----
//   確定に渡すもの：会員・担当・開始・長さ・book_type（GAS が決めた接頭辞から）・人数・チャネル。返す {ok:true, opId, rv, jobs, leaseToken}／{ok:false, res}
function _lbS3ReserveConfirm(custInfo, body, channel, trainer, start, sessMin, typePrefix, att) {
  var opId = _lbS3OpId(body && body.opId, 'G');
  var actor = (body && body.autoBookCap != null) ? 'system' : ((custInfo && custInfo.actingTrainer) || channel === 'trainer_manual') ? 'trainer' : 'customer';
  var r = _lbResvConfirm({ op: 'reserve', opId: opId, actor: actor, customerId: String(custInfo.customerId || ''), rulesVer: LB_RESV_RULES_VER,
    trainerId: String(trainer.id), startAt: start.getTime(), sessionMin: sessMin, bookType: String(typePrefix || '').replace(/_$/, ''),
    attendeeCount: att, channel: String(channel || '') });
  if (!r.ok) {
    if (r.code === 'NO_REMAIN' || r.code === 'REMAIN_DIFF') _lbResvCount('remain_diff');   // GAS は OK・Worker は残数で断った
    return { ok: false, res: _lbS3Ng(r.code) };
  }
  var b = r.body || {}, rv = (b.reservations || [])[0];
  if (!rv || !rv.reservationId) { _lbResvCount('apply_fail'); return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') }; }
  //   同じ op の送り直し（画面の再送）：committed なら判定を済ませた予約＝当てるだけ（冪等）。それ以外の段は前の実行の結果が分からない＝拾い役に任せる
  if (b.replay === true && b.phase !== 'committed') return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  return { ok: true, opId: opId, rv: rv, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync'), committed: b.replay === true };
}
//   確定の後：予定を作る → 2回目の読み → commit の形 → 台帳 → ack。返す 今の予約の結果の形
function _lbS3ReserveApply(cf, o) {
  var rid = String(cf.rv.reservationId), s = o.start.getTime(), e = o.end.getTime();
  var exStart = o.body && o.body.excludeStartISO ? new Date(o.body.excludeStartISO).getTime() : null;
  var cals, titles = _lbRsvTitles(o.custInfo, o.trainer, o.typePrefix), desc = _lbRsvDesc(o.custInfo, o.trainer, o.channel, o.kind, o.att, o.sessMin);
  var evB1 = null, evTr = null;
  try {
    cals = _lbS3Cals(o.trainer);
    for (var i = 0; i < cals.length; i++) {
      var ev = _lbS3EnsureEvent(cals[i].cal, rid, cals[i].k === 'b1' ? titles.b1 : titles.tr, s, e, desc);
      if (cals[i].k === 'b1') evB1 = ev; else evTr = ev;
    }
  } catch (eMk) {
    _lbResvCount('apply_fail');
    _lbS3ReleaseAll(cf);
    return _lbS3Ng('OUTCOME_PENDING');
  }
  if (o.lap) o.lap('B1カレンダー登録');
  //   2回目の読み：他の埋まりと重なれば自分の予定を消し、消えたことを確かめてから void
  var ov = _lbS3OthersOverlap(rid, o.trainer, s, e, exStart);
  if (ov === true) {
    _lbResvCount('recheck_conflict');
    if (_lbS3DeleteMine(cals, rid, s, e)) return _lbS3VoidThen(cf.opId, _lbS3Ng('SLOT_TAKEN'));
    _lbS3ReleaseAll(cf);
    return _lbS3Ng('OUTCOME_PENDING');
  }
  if (ov === null || !_lbS3CommitShape(cals, rid, s, e)) { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return _lbS3Ng('OUTCOME_PENDING'); }
  var b1Id = '', trId = '';
  try { b1Id = String(evB1.getId()); } catch (x1) { b1Id = ''; }
  try { trId = evTr ? String(evTr.getId()) : ''; } catch (x2) { trId = ''; }
  //   台帳（無ければ足す＝拾い役と同じく冪等）。失敗しても予約は D1 で確定済み＝ledger の job を拾い役へ渡す（予定は消さない・§3-1）
  var ledgerOk = false;
  try {
    if (!_lbS3LedgerRowOf(rid)) {
      recordReservationLine({ customerId: o.custInfo.customerId, customerName: o.custInfo.customerName, lineUserId: o.custInfo.lineUserId || '',
        trainer: o.trainer, start: o.start, channel: o.channel, calendarEventId: b1Id, bookType: String(o.typePrefix || '').replace(/_$/, ''),
        attendeeCount: o.att, sessionMin: o.sessMin, resId: rid, sessionId: cf.rv.sessionId, recordedAt: cf.rv.recordedAt });
    }
    ledgerOk = true;
  } catch (eL) { _lbResvCount('apply_fail'); }
  if (o.lap) o.lap('SS記録');
  var done = [], rel = [];
  for (var j = 0; j < cf.jobs.length; j++) {
    if (cf.jobs[j].reservationId && String(cf.jobs[j].reservationId) !== rid) continue;   // 変更の旧の行の job は呼び手（changeReservationLine）が当てる
    var jb = { jobId: cf.jobs[j].jobId, leaseToken: cf.leaseToken };
    if (cf.jobs[j].kind === 'ledger' && !ledgerOk) rel.push(jb); else done.push(jb);
  }
  //   ★commit が届かなければ「取れた」と出さない（D1 は confirmed のまま＝画面の照会は pending・拾い役が決める・関門② 重1）
  if (!_lbS3Commit(cf.opId, { done: done, release: rel, events: [{ reservationId: rid, b1EventId: b1Id || null, trainerEventId: trId || null }] })) return _lbS3Ng('OUTCOME_PENDING');
  if (!o.custInfo.suppressNotify) {
    try { _lbNotifyReservation(o.custInfo.lineUserId, o.trainer, o.start, o.end, o.custInfo.customerName, o.channel, o.custInfo.customerId, rid, o.isTrial); }
    catch (eN) { Logger.log('通知失敗（予約は確定済み）: ' + eN.message); }
  }
  if (o.lap) o.lap('通知push');
  _LB_WRITE_CUST = { id: String(o.custInfo.customerId || '') };
  _LB_WS.at = 'ok';
  var res = { success: true, reservationId: rid, trainerName: o.trainer.name, calendarEventId: b1Id, trainerEventId: trId, sessionMin: o.sessMin, isTrial: o.isTrial, opId: cf.opId };
  if (cf.change) res._s3 = { opId: cf.opId, leaseToken: cf.leaseToken, jobs: cf.jobs, oldNoteSuffix: cf.oldNoteSuffix, outcome: cf.outcome };   // 変更の旧の行の後始末に使う（応答には出さない）
  return res;
}
// ---- change（§4-1 の表）：旧の行が今も booked・期待の開始・free／owner_free・新の開始・長さ・book_type。担当・人数は Worker が旧の行から
//   body.s3Change = { opId, actor, reservationId, expectStart, outcome }（changeReservationLine が台帳の旧の行から作る）
function _lbS3ChangeConfirm(custInfo, body, start, sessMin, typePrefix) {
  var x = body.s3Change, opId = _lbS3OpId(x.opId, 'G');
  var r = _lbResvConfirm({ op: 'change', opId: opId, actor: x.actor, customerId: String(custInfo.customerId || ''), rulesVer: LB_RESV_RULES_VER,
    reservationId: String(x.reservationId), expectStart: Number(x.expectStart), outcome: x.outcome,
    item: { startAt: start.getTime(), sessionMin: sessMin, bookType: String(typePrefix || '').replace(/_$/, '') } });
  if (!r.ok) {
    if (r.code === 'NO_REMAIN' || r.code === 'REMAIN_DIFF') _lbResvCount('remain_diff');
    if (r.code === 'OUTCOME_CHANGED') return { ok: false, res: { success: false, code: 'SAME_DAY', message: '当日の変更はできません。キャンセルのうえ振替セッションをお申し込みください。' } };
    if (r.code === 'STATE_CONFLICT') return { ok: false, res: { success: false, code: 'ALREADY', message: 'この予約は既に取消・変更済みです。' } };
    return { ok: false, res: _lbS3Ng(r.code) };
  }
  var b = r.body || {}, rv = b.reservation;
  if (!rv || !rv.reservationId) { _lbResvCount('apply_fail'); return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') }; }
  //   同じ op の再送で前の実行が途中（confirmed 等）：D1 の旧は changed＝台帳の旧も changed のまま（印 _s3Pending・関門② 再レビュー 重）。
  //   確定そのものの結果が分からない（送れない・5xx）ときは印を付けない＝旧を confirmed に戻す（D1 が書いていれば拾い役が commit で changed に・void なら confirmed のまま）
  if (b.replay === true && b.phase !== 'committed') { var _pr = _lbS3Ng('OUTCOME_PENDING'); _pr._s3Pending = true; return { ok: false, res: _pr }; }
  return { ok: true, opId: opId, rv: rv, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync'), committed: b.replay === true,
           change: true, oldNoteSuffix: String(b.oldNoteSuffix || ''), outcome: String(b.outcome || x.outcome) };
}
//   変更の旧の行の後始末（新の予定・台帳・commit は済み）：旧の予定を消す（新の予定は印が別の予約なので触らない）→ 旧の行の備考 → 旧の job を ack
//   返す true＝全部済んだ／false＝一部を拾い役へ渡した（変更は成立している）
function _lbS3ChangeOld(s3, o) {
  var ok = { cal: _lbS3CancelEvents(o.reservationId, o.customerName, o.trainer, o.oldStart, o.lenMin, true) };
  try { o.sheet.getRange(o.rowNo, 7).setValue('changed'); o.sheet.getRange(o.rowNo, 9).setValue(o.reservationId + s3.oldNoteSuffix); ok.ledger = true; }
  catch (e) { ok.ledger = false; }
  var done = [], rel = [];
  for (var j = 0; j < (s3.jobs || []).length; j++) {
    if (String(s3.jobs[j].reservationId) !== o.reservationId) continue;
    var k = s3.jobs[j].kind, jb = { jobId: s3.jobs[j].jobId, leaseToken: s3.leaseToken };
    if (((k === 'cal_b1' || k === 'cal_trainer') ? ok.cal : ok[k]) === false) rel.push(jb); else done.push(jb);
  }
  if (rel.length) _lbResvCount('apply_fail');
  if (done.length || rel.length) _lbS3Ack(s3.opId, { done: done, release: rel });
  return !rel.length;
}
// ---- cancel・ownerFreeCancel（§4-1 の表）：Worker で確定 → 予定（消す／[消化]）→ 台帳の状態と備考 → 振替権 → キャンセルの記録 → ack commit
//   o = { opId, row（台帳の行）, rowNo, sheet, reservationId, start, trainer, customerName, outcome, actor, cx（理由の正規化）, cn（記録のシート） }
//   返す {ok:false, res}／{ok:true, outcome, key, note, saved, dropped}
function _lbS3Cancel(o) {
  var r = o.row, opId = _lbS3OpId(o.opId, 'G');
  var key = o.actor === 'customer' ? o.cx.key : '', note = o.actor === 'customer' ? o.cx.note : '';
  var dropped = o.actor === 'customer' ? o.cx.dropped : (o.cx.sent ? 'not_customer' : '');
  var tr = o.actor === 'customer' ? '' : o.cx.trainerReason;
  var c = _lbResvConfirm({ op: 'cancel', opId: opId, actor: o.actor, customerId: String(r[2] || ''), rulesVer: LB_RESV_RULES_VER,
    reservationId: o.reservationId, expectStart: o.start.getTime(), outcome: o.outcome,
    cancelNote: { reasonKey: key, trainerReason: tr, note: note, notified: o.trainer ? 'slot' : 'none' } });
  if (!c.ok) {
    if (c.code === 'OUTCOME_CHANGED') return { ok: false, res: { success: false, code: 'OUTCOME_CHANGED', freeCancel: !(c.body && c.body.outcome === 'consumed'), message: '前日17時を過ぎたため、キャンセルの扱いが変わりました。' } };
    if (c.code === 'STATE_CONFLICT') return { ok: false, res: { success: false, code: 'ALREADY', message: 'この予約は既に取消・変更済みです。' } };
    return { ok: false, res: _lbS3Ng(c.code) };
  }
  var b = c.body || {};
  if (b.replay === true && b.phase !== 'committed') return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  var outcome = String(b.outcome || o.outcome), lenMin = (typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, outcome === 'consumed' ? 'consume' : 'cancel') : undefined;
  var ok = {};
  ok.cal = _lbS3CancelEvents(o.reservationId, o.customerName, o.trainer, o.start, lenMin, outcome !== 'consumed');
  try {
    o.sheet.getRange(o.rowNo, 7).setValue(outcome === 'consumed' ? 'consumed' : 'cancelled');
    o.sheet.getRange(o.rowNo, 9).setValue(o.reservationId + String(b.noteSuffix || ''));   // 備考の機械の文は Worker の値（D1 の note_suffix と同じ）
    ok.ledger = true;
  } catch (eL) { ok.ledger = false; }
  if (b.credit) { try { _lbGrantTransferCredit(String(r[2] || ''), o.reservationId, b.credit.grantedAt, b.credit.expiresAt); ok.transfer_credit = true; } catch (eT) { ok.transfer_credit = false; } }
  var saved = false;
  if (o.cn && o.cn.ok) {
    try {
      o.cn.sheet.appendRow(_lbCnRow({ resId: o.reservationId, cancelledAt: Number(b.at) || Date.now(), startAt: o.start.getTime(), trainerId: String(r[4] || ''),
        customerId: String(r[2] || ''), actor: o.actor, outcome: outcome, transfer: String(r[9] || '') === 'transfer', reasonKey: key, trainerReason: tr, note: note,
        notified: o.trainer ? 'slot' : 'none' }));
      saved = true;
    } catch (eC) { saved = false; }
  }
  ok.cancel_note = saved || !(o.cn && o.cn.ok) ? true : false;   // 記録のシートが無い（見出し違い）は今と同じく書かない＝job は済みにする
  if (!saved && (key || note)) { dropped = (o.cn && o.cn.ok) ? 'save_failed' : 'header_mismatch'; key = ''; note = ''; }
  var done = [], rel = [];
  for (var j = 0; j < (b.jobs || []).length; j++) {
    var k = b.jobs[j].kind, jb = { jobId: b.jobs[j].jobId, leaseToken: b.leaseToken };
    var good = (k === 'cal_b1' || k === 'cal_trainer') ? ok.cal : ok[k];
    if (good === false) rel.push(jb); else done.push(jb);
  }
  if (rel.length) _lbResvCount('apply_fail');
  if (!_lbS3Commit(opId, { done: done, release: rel })) return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };   // 関門② 中4
  return { ok: true, outcome: outcome, key: key, note: note, saved: saved, dropped: dropped, opId: opId };
}
//   取消の予定：自分の予定（印・lbrid）があればそれだけを相手にする。無い（切り替えの前に作った印の無い予定）は今の名前・時刻の照合（F6）
//   返す true＝済んだ／false＝消せない・確かめられない（job を拾い役へ）
function _lbS3CancelEvents(rid, customerName, trainer, start, lenMin, free) {
  try {
    var cals = _lbS3Cals(trainer);
    var e = start.getTime() + ((lenMin === 30 || lenMin === 60 || lenMin === 90) ? lenMin : SETTINGS.SESSION_MINUTES) * 60000;
    var mine = [], any = false;
    for (var i = 0; i < cals.length; i++) { mine.push(_lbS3FindMine(cals[i].cal, start.getTime(), e, rid, false)); if (mine[i].length) any = true; }
    if (!any) return _lbS3CancelLegacy(cals, rid, customerName, start, e, lenMin === null, free);
    for (var c = 0; c < cals.length; c++) {
      for (var m = 0; m < mine[c].length; m++) {
        var ev = mine[c][m], t = String(ev.getTitle());
        if (!free && cals[c].k === 'b1') { if (t.indexOf('[消化]') !== 0) ev.setTitle('[消化] ' + t.replace(/^\[RESERVED\]\s*/, '')); }
        else ev.deleteEvent();
      }
    }
    //   確かめる：B1 は無い（無料）か [消化] だけ（当日）・担当は無い
    for (var v = 0; v < cals.length; v++) {
      var left = _lbS3FindMine(cals[v].cal, start.getTime(), e, rid, false);
      for (var x = 0; x < left.length; x++) if (free || cals[v].k !== 'b1' || String(left[x].getTitle()).indexOf('[消化]') !== 0) return false;
    }
    return true;
  } catch (eX) { return false; }
}
//   印も lbrid も無い予定（切り替えの前に作られたもの）：今の照合（名前・時刻・[消化]／✅ の扱いは _lbDeleteReservationEvents・_lbConsumeReservationEvents と同じ）で、
//   別の予約の印・lbrid が付いた予定を除き、カレンダーごとに候補がちょうど1つのときだけ当てる（0＝既に無い・2つ以上＝ambiguous で当てない・§4-1・関門② 重3）。
//   当てた後に読み直して確かめる。返す true／false
function _lbS3CancelLegacy(cals, rid, customerName, start, endMs, exact, free) {
  function cands(c) {
    var out = [], evs = c.cal.getEvents(start, new Date(endMs));
    for (var i = 0; i < evs.length; i++) {
      var ev = evs[i], t = String(ev.getTitle());
      if (t.indexOf('[消化]') === 0) continue;
      if (c.k === 'b1' && t.indexOf('✅') === 0) continue;
      if (exact && ev.getStartTime().getTime() !== start.getTime()) continue;
      if (t.indexOf(customerName) < 0) continue;
      var ids = _lbS3EvRids(ev);
      if ((ids.tag && ids.tag !== rid) || (ids.line && ids.line !== rid)) continue;   // 別の予約の予定
      out.push(ev);
    }
    return out;
  }
  for (var a = 0; a < cals.length; a++) if (cands(cals[a]).length > 1) { _lbResvCount('apply_fail'); return false; }
  for (var b = 0; b < cals.length; b++) {
    var cs = cands(cals[b]);
    if (!cs.length) continue;
    var t0 = String(cs[0].getTitle());
    if (!free && cals[b].k === 'b1') cs[0].setTitle('[消化] ' + t0.replace(/^\[RESERVED\]\s*/, ''));
    else cs[0].deleteEvent();
  }
  for (var v = 0; v < cals.length; v++) if (cands(cals[v]).length) return false;
  return true;
}
// ---- undo_sdc（§4-1 の表）：当日取消の訂正。Worker で確定 → 振替権の無効化（Worker と同じ時刻の文）→ 台帳 → B1 の [消化] を消す → ack commit
function _lbS3UndoSdc(o) {
  var opId = _lbS3OpId(o.opId, 'G'), start = _lbParseResvDate(o.r[0]);
  var c = _lbResvConfirm({ op: 'undo_sdc', opId: opId, actor: 'owner', customerId: o.cid, rulesVer: LB_RESV_RULES_VER,
    reservationId: o.reservationId, expectStart: start ? start.getTime() : 0 });
  if (!c.ok) {
    if (c.code === 'TRANSFER_USED') return o.fail('TRANSFER_USED');
    if (c.code === 'STATE_CONFLICT') return o.fail('ALREADY');
    return _lbS3Ng(c.code);
  }
  var b = c.body || {};
  if (b.replay === true && b.phase !== 'committed') return _lbS3Ng('OUTCOME_PENDING');
  var tz = SETTINGS.TIMEZONE, now = new Date(Number(b.at) || Date.now()), stamp = Utilities.formatDate(now, tz, 'yyyy/MM/dd HH:mm');
  var past = Utilities.formatDate(new Date(now.getTime() - 60000), tz, 'yyyy/MM/dd HH:mm'), ok = {}, revoked = 0;
  if (o.mine.length) {
    try {
      var csh = _lbSheet(LB_TCREDIT_SHEET);
      for (var m = 0; m < o.mine.length; m++) {
        var cur = csh.getRange(o.mine[m].row, 3, 1, 4).getValues()[0];
        if (String(cur[3] || '').indexOf('無効化 ') === 0) continue;   // 既に無効化（同じ op の再送）
        var ex = cur[0], exS = (ex instanceof Date) ? Utilities.formatDate(ex, tz, 'yyyy/MM/dd HH:mm') : String(ex || '');
        csh.getRange(o.mine[m].row, 3, 1, 4).setValues([[past, cur[1], cur[2], '無効化 ' + stamp + '（オーナー訂正・元の期限 ' + exS + '）']]);
        revoked++;
      }
      ok.transfer_credit = true;
    } catch (e1) { ok.transfer_credit = false; }
  }
  try { o.sheet.getRange(o.row, 7, 1, 3).setValues([['cancelled', o.r[7], o.reservationId + String(b.noteSuffix || '')]]); ok.ledger = true; }
  catch (e2) { ok.ledger = false; }
  var calendarDeleted = _lbSdcDeleteConsumedEvent(o.r);
  ok.cal_b1 = calendarDeleted > 0;   // 消せない・見つからない＝拾い役へ（何度も見つからなければ dead＝オーナーへ要対応）
  var done = [], rel = [];
  for (var j = 0; j < (b.jobs || []).length; j++) {
    var jb = { jobId: b.jobs[j].jobId, leaseToken: b.leaseToken };
    if (ok[b.jobs[j].kind] === false) rel.push(jb); else done.push(jb);
  }
  if (rel.length) _lbResvCount('apply_fail');
  if (!_lbS3Commit(opId, { done: done, release: rel })) return _lbS3Ng('OUTCOME_PENDING');
  return { success: true, customerId: o.cid, creditsRevoked: revoked, calendarDeleted: calendarDeleted };
}
// ---- reassign（§4-1 の表）：Worker で担当を替える → 新しい担当の空き（確定の後に読む・NG は void）→ 新しい担当に予定（lbrid・印）
//   → 2回目の読み（新しい担当だけ）→ commit の形（新しい担当にちょうど1つ）→ B1 の題の姓と説明（lbrid を残す・書けなければ新しい予定を消して void）
//   → 台帳 E・F → 元の担当の予定を消す → ack commit（events に新しい担当の予定 ID）
//   ★台帳の順番は ledger と違う（B1 を台帳より先に）：B1 の題が書けないまま台帳だけ新しい担当にしない（I-RA3）・void できる段で止める
//   o = { opId, actor, cid, rid, start, end, oldTr, newTr, oldEv, b1, b1Kind, oldLast, newLast, sh, row, actorName }。返す {ok:true, warn}／{ok:false, res}
function _lbS3Reassign(o) {
  var s = o.start.getTime(), e = o.end.getTime(), warn = [], rid = o.rid;
  var ngUnav = _lbRaNg('SLOT_CHECK_UNAVAILABLE', '空き状況を確認できませんでした。時間をおいて再度お試しください。');
  var ngTaken = _lbRaNg('SLOT_TAKEN', o.newTr.name + 'さんはこの時間に入れません（シフト外か別の予約）。');
  var ngNothing = _lbRaNg('SERVER_ERROR', '担当を替えられませんでした。何も変えていません。');
  var oldEvId = ''; try { oldEvId = String(o.oldEv.getId()); } catch (x0) { oldEvId = ''; }
  var opId = _lbS3OpId(o.opId, 'G');
  var c = _lbResvConfirm({ op: 'reassign', opId: opId, actor: o.actor, customerId: o.cid, rulesVer: LB_RESV_RULES_VER, reservationId: rid,
    expectStart: s, expectTrainerId: String(o.oldTr.id), newTrainerId: String(o.newTr.id), oldTrainerEventId: oldEvId });
  if (!c.ok) {
    if (c.code === 'STATE_CONFLICT') return { ok: false, res: _lbRaNg('CHANGED', '予約が変わっています。一覧を読み直してください。') };
    if (c.code === 'SLOT_TAKEN') return { ok: false, res: ngTaken };
    return { ok: false, res: _lbS3Ng(c.code) };
  }
  var b = c.body || {}, cf = { opId: opId, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync') };
  if (b.replay === true && b.phase !== 'committed') return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  var replayDone = b.replay === true;   // committed の再送＝判定は済み・当てるだけ（冪等）
  function pend() { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') }; }
  var newCal = null;
  try { newCal = CalendarApp.getCalendarById(o.newTr.email); } catch (eN) { newCal = null; }
  if (!newCal) return { ok: false, res: replayDone ? _lbS3Ng('OUTCOME_PENDING') : _lbS3VoidThen(opId, ngUnav) };
  var mineCals = [{ k: 'tr', cal: newCal }];
  //   ① 確定の後に読む：新しい担当の空き（シフト内かつ埋まりなし・1F が on なら 1F も）
  if (!replayDone) {
    var avail;
    try { avail = _lbCheckTrainerAvailable(o.newTr, o.start, o.end, null); } catch (eA) { return { ok: false, res: _lbS3VoidThen(opId, ngUnav) }; }
    if (!avail) return { ok: false, res: _lbS3VoidThen(opId, ngTaken) };
    if (_lb1FBlockEnabled()) {
      var f1 = _lb1FTrainerBusy(o.start, o.end);
      if (!f1.ok) return { ok: false, res: _lbS3VoidThen(opId, ngUnav) };
      if (_lbOverlapsBusy(f1.trainerBusy[o.newTr.id] || [], s, e, null, '') || _lbOverlapsBusy(f1.blockAll, s, e, null, '')) return { ok: false, res: _lbS3VoidThen(opId, ngTaken) };
    }
  }
  //   ② 新しい担当に作る（題・時間は元の予定のまま・説明欄の担当だけ替え、lbrid の行を残す）
  var newEv;
  try {
    var rawTitle = ''; try { rawTitle = String(o.oldEv.getTitle()); } catch (eT) { rawTitle = ''; }
    newEv = _lbS3EnsureEvent(newCal, rid, rawTitle, s, e, _lbRaSetTanto(_lbRaDesc(o.oldEv), o.newTr.name));
  } catch (eC) {
    if (!replayDone && _lbS3DeleteMine(mineCals, rid, s, e)) return { ok: false, res: _lbS3VoidThen(opId, ngNothing) };
    return pend();
  }
  //   ③ 2回目の読み（新しい担当だけ）。重なれば自分の予定を消し、消えたことを確かめてから void
  var ov = _lbS3OthersOverlap(rid, o.newTr, s, e, null, true);
  if (ov === true && !replayDone) {
    _lbResvCount('recheck_conflict');
    if (_lbS3DeleteMine(mineCals, rid, s, e)) return { ok: false, res: _lbS3VoidThen(opId, ngTaken) };
    return pend();
  }
  if (ov !== false && !replayDone) return pend();
  if (!_lbS3CommitShape(mineCals, rid, s, e)) return pend();
  //   ④ B1 の題の担当の姓（請求が読む）。書けなければ新しい予定を消して void（何も変えていない）
  var headOld = '[RESERVED] ' + o.b1Kind + '_' + o.oldLast + '_', headNew = '[RESERVED] ' + o.b1Kind + '_' + o.newLast + '_', b1Changed = false, b1DescOk = false;
  try {
    var b1Raw = String(o.b1.getTitle());
    if (b1Raw.indexOf(headOld) >= 0) { o.b1.setTitle(b1Raw.replace(headOld, headNew)); b1Changed = true; }
    else if (b1Raw.indexOf(headNew) < 0) throw new Error('b1 title shape');
  } catch (eB) {
    if (!replayDone && _lbS3DeleteMine(mineCals, rid, s, e)) return { ok: false, res: _lbS3VoidThen(opId, ngNothing) };
    return pend();
  }
  try {
    var desc = _lbRaSetTanto(_lbRaDesc(o.b1), o.newTr.name);
    if (b1Changed) desc += '\n担当変更：' + o.oldTr.name + '→' + o.newTr.name + '（' + Utilities.formatDate(new Date(), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm') + '・' + o.actorName + '）';
    o.b1.setDescription(_lbDescWithRid(desc, rid));
    b1DescOk = true;
  } catch (eDs) { warn.push('b1_desc_not_updated'); }
  try { if (_lbRaTag(o.b1) !== rid) o.b1.setTag(LB_REASSIGN.TAG, rid); } catch (eTg) { warn.push('b1_tag_not_set'); b1DescOk = false; }
  //   ⑤ 台帳の E・F列（他の列は触らない＝I-RA1）。書けなければ ledger の job を拾い役へ
  //   ★B1 の説明欄（担当の行・lbrid）・印が書けなければ cal_b1 の job を拾い役へ（題は書けている＝請求は新しい担当・関門② 中3）
  var ok = { cal_b1: b1DescOk, cal_trainer: true, ledger: true };
  try { o.sh.getRange(o.row, 5, 1, 2).setValues([[o.newTr.id, o.newTr.name]]); SpreadsheetApp.flush(); } catch (eS) { ok.ledger = false; }
  //   ⑥ 元の担当の予定を消す。消せなければ cal_trainer の job を拾い役へ（元の担当が余分に埋まるだけ＝安全側）
  try { o.oldEv.deleteEvent(); } catch (eDo) { ok.cal_trainer = false; warn.push('old_event_left'); }
  var done = [], rel = [];
  for (var j = 0; j < cf.jobs.length; j++) {
    var jb = { jobId: cf.jobs[j].jobId, leaseToken: cf.leaseToken };
    if (ok[cf.jobs[j].kind] === false) rel.push(jb); else done.push(jb);
  }
  if (rel.length) _lbResvCount('apply_fail');
  var trId = ''; try { trId = String(newEv.getId()); } catch (eI) { trId = ''; }
  if (!_lbS3Commit(opId, { done: done, release: rel, events: [{ reservationId: rid, b1EventId: null, trainerEventId: trId || null }] })) return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  return { ok: true, warn: warn, opId: opId };
}
// ---- admin_hold・block（§4-1 の表）：Worker で確定 → B1 の重なり（今の _lbAdminSlotGuard と同じ判定・NG は void）→ B1・担当に予定（lbrid・印）
//   → 2回目の読み（B1 だけ＝今の判定と同じ範囲）→ commit の形 → ack commit（events に予定 ID）
//   o = { op, opId, trainer（操作した人）, g（_lbAdminSlotGuard の結果）, b1Title, trTitle, desc, bookType, guest, channel }。返す {ok:true, b1Ev, rid}／{ok:false, res}
function _lbS3Hold(o) {
  var g = o.g, s = g.start.getTime(), e = g.end.getTime(), opId = _lbS3OpId(o.opId, 'G');
  var taken = { success: false, code: 'SLOT_TAKEN', message: LB_ADMIN_TAKEN };
  var c = _lbResvConfirm({ op: o.op, opId: opId, actor: _lbIsOwnerRole(o.trainer) ? 'owner' : 'trainer', rulesVer: LB_RESV_RULES_VER,
    trainerId: String(g.tr.id), startAt: s, endAt: e, bookType: String(o.bookType || ''), channel: o.channel, guestName: o.guest || '' });
  if (!c.ok) return { ok: false, res: c.code === 'SLOT_TAKEN' ? taken : _lbS3Ng(c.code) };
  var b = c.body || {}, rid = String(b.reservationId || '');
  if (!rid) { _lbResvCount('apply_fail'); return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') }; }
  if (b.replay === true && b.phase !== 'committed') return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  var replayDone = b.replay === true, cf = { opId: opId, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync') };
  function pend() { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') }; }
  if (!replayDone) {
    var busy;
    try { busy = _lbAdminB1Busy(g.calB1, g.start, g.end, rid); } catch (eR) { return { ok: false, res: _lbS3VoidThen(opId, _lbS3Ng('BUSY')) }; }
    if (busy) return { ok: false, res: _lbS3VoidThen(opId, taken) };
  }
  var cals, evB1 = null, evTr = null;
  try {
    cals = _lbS3Cals(g.tr);
    if (o.needTrainer && cals.length < 2) throw new Error('S3_NO_TRAINER_CAL');   // 体験の招待：1組で置けなければ何も残さない
    for (var i = 0; i < cals.length; i++) {
      var ev = _lbS3EnsureEvent(cals[i].cal, rid, cals[i].k === 'b1' ? o.b1Title : o.trTitle, s, e, o.desc);
      if (cals[i].k === 'b1') evB1 = ev; else evTr = ev;
    }
  } catch (eMk) {
    if (!replayDone && cals && _lbS3DeleteMine(cals, rid, s, e)) return { ok: false, res: _lbS3VoidThen(opId, _lbS3Ng('BUSY')) };
    return pend();
  }
  var ov = _lbS3OthersOverlap(rid, null, s, e);
  if (ov === true && !replayDone) {
    _lbResvCount('recheck_conflict');
    if (_lbS3DeleteMine(cals, rid, s, e)) return { ok: false, res: _lbS3VoidThen(opId, taken) };
    return pend();
  }
  if ((ov !== false && !replayDone) || !_lbS3CommitShape(cals, rid, s, e)) return pend();
  var b1Id = '', trId = '';
  try { b1Id = String(evB1.getId()); } catch (x1) { b1Id = ''; }
  try { trId = evTr ? String(evTr.getId()) : ''; } catch (x2) { trId = ''; }
  var done = [];
  for (var j = 0; j < cf.jobs.length; j++) done.push({ jobId: cf.jobs[j].jobId, leaseToken: cf.leaseToken });
  if (!_lbS3Commit(opId, { done: done, events: [{ reservationId: rid, b1EventId: b1Id || null, trainerEventId: trId || null }] })) return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  return { ok: true, b1Ev: evB1, trEv: evTr, rid: rid, opId: opId };
}
// ---- release・trial_release・trial_noshow（§4-1 の表）：Worker で cancelled → 予定を消す（呼び手）→ _lbS3ReleaseApply で ack commit
//   ref＝{ b1EventId } か { reservationId }。返す {ok:true, opId, jobs, leaseToken, reservationId}／{ok:false, res}
//   anyReplay：同じ op の再送は段を問わず当てに進む（券・体験の行ごとに決まる op＝前の回が途中で止まった続き。当てる関数は冪等）
function _lbS3ReleaseConfirm(op, rawOpId, actor, ref, expectStart, anyReplay) {
  var opId = _lbS3OpId(rawOpId, 'G'), p = { op: op, opId: opId, actor: actor, rulesVer: LB_RESV_RULES_VER, expectStart: expectStart };
  for (var k in ref) if (Object.prototype.hasOwnProperty.call(ref, k)) p[k] = ref[k];
  var c = _lbResvConfirm(p);
  if (!c.ok) return { ok: false, res: _lbS3Ng(c.code) };   // STATE_CONFLICT＝D1 の行が無い・既に空いている・会員の予約（今の画面の文）
  var b = c.body || {};
  if (b.replay === true && b.phase !== 'committed' && !anyReplay) return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  return { ok: true, opId: opId, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync'), reservationId: String(b.reservationId || '') };
}
//   ok＝{ cal_b1:true|false, cal_trainer:true|false }（false の job は拾い役へ）。返す true＝committed
function _lbS3ReleaseApply(cf, ok) {
  var done = [], rel = [];
  for (var j = 0; j < cf.jobs.length; j++) {
    var jb = { jobId: cf.jobs[j].jobId, leaseToken: cf.leaseToken };
    if (ok[cf.jobs[j].kind] === false) rel.push(jb); else done.push(jb);
  }
  if (rel.length) _lbResvCount('apply_fail');
  return _lbS3Commit(cf.opId, { done: done, release: rel });
}
// ---- trial（LP の体験予約・コード.js makeReservation・§4-1 の表）：担当は今の判定（カレンダーを読む）で決めてから Worker で確定 →
//   B1・担当に予定（lbrid・印）→ 2回目の読み（B1 と担当の埋まり・自分の予定は除く）→ commit の形 → ack commit（予定 ID）
//   o = { trainer, start, end, b1Title, b1Desc, trTitle, trDesc, opId }。返す {ok:true, b1Ev, rid}／{ok:false, res}
//   ★担当のカレンダーが無ければ B1 だけ（今の makeReservation と同じ）
function _lbS3LpTrial(o) {
  var s = o.start.getTime(), e = o.end.getTime(), opId = _lbS3OpId(o.opId, 'G');
  var c = _lbResvConfirm({ op: 'trial', opId: opId, actor: 'customer', rulesVer: LB_RESV_RULES_VER, trainerId: String(o.trainer.id), startAt: s, endAt: e, bookType: '体験', channel: 'trial' });
  if (!c.ok) return { ok: false, res: _lbS3Ng(c.code) };
  var b = c.body || {}, rid = String(b.reservationId || '');
  if (!rid || (b.replay === true && b.phase !== 'committed')) return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  var cf = { opId: opId, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync') };
  function pend() { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') }; }
  var cals, evB1 = null, evTr = null;
  try {
    cals = _lbS3Cals(o.trainer);
    for (var i = 0; i < cals.length; i++) {
      var ev = cals[i].k === 'b1' ? _lbS3EnsureEvent(cals[i].cal, rid, o.b1Title, s, e, o.b1Desc) : _lbS3EnsureEvent(cals[i].cal, rid, o.trTitle, s, e, o.trDesc);
      if (cals[i].k === 'b1') evB1 = ev; else evTr = ev;
    }
  } catch (eMk) {
    if (cals && _lbS3DeleteMine(cals, rid, s, e)) return { ok: false, res: _lbS3VoidThen(opId, _lbS3Ng('BUSY')) };
    return pend();
  }
  var ov = _lbS3OthersOverlap(rid, o.trainer, s, e);
  if (ov === true) {
    _lbResvCount('recheck_conflict');
    if (_lbS3DeleteMine(cals, rid, s, e)) return { ok: false, res: _lbS3VoidThen(opId, _lbS3Ng('SLOT_TAKEN')) };
    return pend();
  }
  if (ov !== false || !_lbS3CommitShape(cals, rid, s, e)) return pend();
  var b1Id = '', trId = '';
  try { b1Id = String(evB1.getId()); } catch (x1) { b1Id = ''; }
  try { trId = evTr ? String(evTr.getId()) : ''; } catch (x2) { trId = ''; }
  var done = [];
  for (var j = 0; j < cf.jobs.length; j++) done.push({ jobId: cf.jobs[j].jobId, leaseToken: cf.leaseToken });
  if (!_lbS3Commit(opId, { done: done, events: [{ reservationId: rid, b1EventId: b1Id || null, trainerEventId: trId || null }] })) return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') };
  return { ok: true, b1Ev: evB1, rid: rid };
}
//   LP（照会を持たない）の文（§4-5）：OUTCOME_PENDING は「店舗の LINE へ」・切り替え中・埋まり・それ以外は今の画面の文かもう一度
function _lbS3LpMessage(res) {
  var c = String((res && res.code) || '');
  if (c === 'OUTCOME_PENDING') return '混み合っています。お手数ですが店舗の LINE にご連絡ください。';
  if (c === 'RESV_FROZEN') return 'ただいまシステムの切り替えのため、予約・キャンセル・変更を数分間止めています（何も変更されていません）。少し時間をおいてお試しください。';
  if (c === 'SLOT_TAKEN') return 'この時間帯はすでに予約が入りました。別の時間をお選びください。';
  return (res && res.message) || '混み合っています。少し時間をおいてお試しください。';
}
// ---- cal_session（§3-2・syncExistingReservations）：取り込む予定1件ずつ Worker で確定（op_id は予定 ID から決まる＝毎日の再実行は同じ op の再送）
//   rows＝台帳に足す行（今の形）・evs＝同じ並びの予定の情報。返す { rows（Worker の ID・記録日時に替えた行だけ）, cfs }。断られた予定は unlinked へ
function _lbS3CalSessions(rows, evs, unlinked) {
  var out = [], cfs = [], tz = SETTINGS.TIMEZONE;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i], x = evs[i], opId = 'CS' + _lbS3Hex(String(x.evId)).slice(0, 40);
    var c = _lbResvConfirm({ op: 'cal_session', opId: opId, actor: 'system', customerId: String(r[2]), rulesVer: LB_RESV_RULES_VER,
      item: { trainerId: String(r[4]), startAt: x.startMs, endAt: x.endMs, sessionMin: r[15] === '' ? null : Number(r[15]), bookType: String(r[13] || ''),
        attendeeCount: 1, channel: String(r[9]), b1EventId: String(x.evId) } });
    var rv = c.ok && c.body && c.body.reservation;
    if (!rv || !rv.reservationId) {
      unlinked.push([r[0], r[1], x.sur, x.kind, x.evId, '', 'D1:' + (c.ok ? 'OUTCOME_PENDING' : String(c.code || 'BUSY'))]);
      continue;
    }
    r[8] = String(rv.reservationId); r[11] = String(rv.sessionId || '');
    if (rv.recordedAt) r[10] = Utilities.formatDate(new Date(Number(rv.recordedAt)), tz, 'yyyy/MM/dd HH:mm');
    out.push(r);
    cfs.push({ opId: opId, jobs: c.body.jobs || [], leaseToken: c.body.leaseToken || (opId + ':sync') });
  }
  return { rows: out, cfs: cfs };
}
//   台帳に書けた（wrote）→ ledger の job を done にして commit（カレンダーの判定は無い）／書けなかった → job を拾い役へ（commit しない）
function _lbS3CalSessionsAck(cfs, wrote) {
  for (var i = 0; i < cfs.length; i++) {
    var cf = cfs[i], list = [];
    for (var j = 0; j < cf.jobs.length; j++) list.push({ jobId: cf.jobs[j].jobId, leaseToken: cf.leaseToken });
    if (wrote) { if (!_lbS3Commit(cf.opId, { done: list })) _lbResvCount('ack_fail'); }
    else { _lbResvCount('apply_fail'); _lbS3Ack(cf.opId, { release: list }); }
  }
}
//   op_id を予定 ID などの文字から決める（op_id の形に合う16進）
function _lbS3Hex(s) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8), hex = '';
  for (var i = 0; i < b.length; i++) { var h = ((b[i] < 0 ? b[i] + 256 : b[i])).toString(16); hex += (h.length < 2 ? '0' : '') + h; }
  return hex;
}
// ---- link（§3-4・linkUnlinkedReservation）：未紐付けの予定を会員の予約にする。Worker で確定（同じ予定の仮押さえは同じ batch で cancelled）→
//   B1 の説明欄に lbrid・印（cal_b1）→ 台帳（Worker の ID・session・記録日時・ledger）→ ack commit。カレンダーの判定は無い（void は使わない）
//   o = { evId, customerId, trainerId, start, lenCell, kind, att, row（今の台帳の行）, sheet }。返す {ok:false, res}／{ok:true, committed}
function _lbS3Link(o) {
  if (!o.evId) return { ok: false, res: { success: false, code: 'EVENT_ID_MISSING', message: 'カレンダー予定との紐付け情報がありません。既存予約の再同期を実行してからもう一度お試しください。' } };
  var ev = null;
  //   取り込みは B1 と 1F を走査する（syncExistingReservations）＝未紐付けの予定は 1F にもある（関門② 中2）
  var _calIds = [CALENDAR_IDS.CAPACITY_B1, CALENDAR_IDS.CAPACITY_1F];
  for (var _ci = 0; _ci < _calIds.length && !ev; _ci++) { try { var _c = CalendarApp.getCalendarById(_calIds[_ci]); ev = _c ? _c.getEventById(String(o.evId)) : null; } catch (e0) { ev = null; } }
  if (!ev) return { ok: false, res: { success: false, code: 'EVENT_NOT_FOUND', message: 'カレンダーの予定が見つかりません。予定が削除・再作成されていないか確認してください。' } };
  var opId = 'LK' + _lbS3Hex(String(o.evId)).slice(0, 40), endMs = ev.getEndTime().getTime();
  var c = _lbResvConfirm({ op: 'link', opId: opId, actor: 'trainer', customerId: String(o.customerId), rulesVer: LB_RESV_RULES_VER,
    item: { trainerId: String(o.trainerId), startAt: o.start.getTime(), endAt: endMs, sessionMin: o.lenCell === '' ? null : Number(o.lenCell), bookType: String(o.kind || ''),
      attendeeCount: o.att, channel: 'manual_link', b1EventId: String(o.evId) } });
  if (!c.ok) {
    if (c.code === 'ALREADY_LINKED') return { ok: false, res: { success: false, code: 'ALREADY_LINKED', message: 'この予定は既に別の会員の予約として登録されています。' } };
    return { ok: false, res: _lbS3Ng(c.code) };
  }
  var b = c.body || {}, rv = b.reservation || {}, rid = String(rv.reservationId || '');
  if (!rid) { _lbResvCount('apply_fail'); return { ok: false, res: _lbS3Ng('OUTCOME_PENDING') }; }
  var cf = { opId: opId, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync') }, ok = { cal_b1: false, ledger: false };
  try { ev.setDescription(_lbDescWithRid(String(ev.getDescription() || ''), rid)); ev.setTag(LB_S3.TAG, rid); ok.cal_b1 = true; } catch (eD) { ok.cal_b1 = false; }
  try {
    if (!_lbS3LedgerRowOf(rid)) {
      var r = o.row.slice();
      r[8] = rid; r[11] = String(rv.sessionId || '');
      if (rv.recordedAt) r[10] = Utilities.formatDate(new Date(Number(rv.recordedAt)), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm');
      o.sheet.appendRow(r);
    }
    ok.ledger = true;
  } catch (eL) { ok.ledger = false; }
  var done = [], rel = [];
  for (var j = 0; j < cf.jobs.length; j++) {
    var jb = { jobId: cf.jobs[j].jobId, leaseToken: cf.leaseToken };
    if (ok[cf.jobs[j].kind] === false) rel.push(jb); else done.push(jb);
  }
  if (rel.length) _lbResvCount('apply_fail');
  return { ok: true, committed: _lbS3Commit(opId, { done: done, release: rel }) };
}
// ---- move_customer（§4-8・mergeMembers）：二重登録の統合。Worker で2人の行・振替権を付け替える（移す行の数は台帳で数えた値＝食い違えば STATE）
//   op_id は2人の ID から決まる（同じ統合の再実行は同じ op）。返す {ok:true, opId, jobs, leaseToken}／{ok:false, code}
function _lbS3Move(keepId, dropId, count) {
  var opId = 'MV' + _lbS3Hex(String(dropId) + '|' + String(keepId)).slice(0, 40);
  var c = _lbResvConfirm({ op: 'move_customer', opId: opId, actor: 'owner', rulesVer: LB_RESV_RULES_VER, fromCustomerId: String(dropId), toCustomerId: String(keepId), expectCount: count });
  if (!c.ok) return { ok: false, code: String(c.code || 'BUSY') };
  var b = c.body || {};
  return { ok: true, opId: opId, jobs: b.jobs || [], leaseToken: b.leaseToken || (opId + ':sync') };
}
//   振替権のシート（1列目＝顧客ID）を from → to。返す true／false（書けなければ transfer_credit の job を拾い役へ）
function _lbS3MoveCredits(fromId, toId) {
  try {
    var sh = _lbSheet(LB_TCREDIT_SHEET);
    if (!sh || sh.getLastRow() < 2) return true;
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < v.length; i++) if (String(v[i][0]) === String(fromId)) sh.getRange(i + 2, 1).setValue(String(toId));
    return true;
  } catch (e) { return false; }
}
//   書けた job を done・書けなかった job を拾い役へ・commit（カレンダーの判定は無い）
function _lbS3MoveAck(mv, ok) {
  var done = [], rel = [];
  for (var j = 0; j < mv.jobs.length; j++) {
    var jb = { jobId: mv.jobs[j].jobId, leaseToken: mv.leaseToken };
    if (ok[mv.jobs[j].kind] === false) rel.push(jb); else done.push(jb);
  }
  if (rel.length) _lbResvCount('apply_fail');
  return _lbS3Commit(mv.opId, { done: done, release: rel });
}
// ---- reserve_many（設計105 改訂3・まとめて予約と25日の自動予約）----
//   回（round）＝1つの op にまとめる件の束。1つの回に同じ JST の日は1件だけ・20件まで（Worker の MANY_MAX・ack の ACK_MAX）
//   判定は芯を「判定だけ」（custInfo._s3Judge）で呼び、同じ回で先に通した件を仮の予約（_LB_S3_PEND）として台帳の読みに足す
//   ★回は1つずつ最後まで進める（判定 → 確定 → 予定 → 2回目の読み → 台帳 → commit）。次の回の判定は前の回の予定と台帳を見る
var LB_S3_MANY = { CHUNK: 20, SEQ_MAX: 12, REDO_MAX: 2, BASE_MAX: 70 };
var _LB_S3_PEND = null;
//   自動予約（d1）が会員1人ぶんの回を全部済ませる間、書き込みのロックを持つ（設計47 の書き込みのロックの1か所・13関数目）。返す {busy}／{busy:false, value}
function _lbS3ManyWithLock(fn) {
  var _wl = _lbTakeWriteLock('reserve');
  if (!_wl.got) { return { busy: true }; }
  var lock = _wl.lock;
  try { return { busy: false, value: fn() }; }
  finally { if (_wl.owned) lock.releaseLock(); }
}
function _lbS3ManyOpId(base, n) { return n <= 1 ? base : base + '#' + n; }
function _lbS3ManyDay(ms) { return Utilities.formatDate(new Date(ms), 'Asia/Tokyo', 'yyyy-MM-dd'); }
//   仮の予約（台帳の行を _lbResvValsToSessions が読んだのと同じ形）
function _lbS3ManyPendSession(j, k) {
  var bt = String(j.typePrefix || '').replace(/_$/, ''), pair = bt.indexOf('ペア') >= 0;
  return { sessionId: 'P' + k, resId: '', startAt: j.startMs, channel: j.channel === 'transfer' ? 'transfer' : 'line', attendeeCount: j.att,
           packKind: pair ? 'pair' : 'normal', consumptionMode: pair ? 'pack' : '', bookType: bt, createdAt: Date.now(), channelRaw: j.channel };
}
function _lbS3ManyRound(custInfo, channel) { return { custInfo: custInfo, channel: String(channel || ''), items: [], days: {} }; }
//   1件を判定する。返す：{deferred:true}（次の回へ）／{success:true, _s3Item:k}（回に入れた）／芯の NG
function _lbS3ManyJudge(rd, custInfo, body) {
  var st = new Date(body && body.startISO).getTime();
  if (isFinite(st) && (rd.days[_lbS3ManyDay(st)] || rd.items.length >= LB_S3_MANY.CHUNK)) return { deferred: true };
  if (!rd.custInfo) rd.custInfo = custInfo;   // 回の会員の情報（題・説明欄・台帳）は最初に判定した件のもの
  var r = _lbS3ManyJudgeOne(rd, custInfo, body, rd.items);
  if (!(r && r.success && r._s3Judged)) return r;
  rd.items.push({ j: r._s3Judged, body: body });
  rd.days[_lbS3ManyDay(r._s3Judged.startMs)] = 1;
  return { success: true, trainerName: r.trainerName, _s3Item: rd.items.length - 1 };
}
function _lbS3ManyJudgeOne(rd, custInfo, body, kept) {
  var ci = {}; for (var k in custInfo) if (Object.prototype.hasOwnProperty.call(custInfo, k)) ci[k] = custInfo[k];
  ci._s3Judge = true;
  var r;
  _LB_S3_PEND = { cid: String(custInfo.customerId || ''), sessions: kept.map(function (x, i) { return _lbS3ManyPendSession(x.j, i); }) };
  try { r = _lbReserveCoreImpl(ci, body, rd.channel); } finally { _LB_S3_PEND = null; }
  if (r && !r.success) {
    if (r._skipOutcome) delete r._skipOutcome;
    else { try { _lbLogOutcome(r.code || 'ERROR', rd.channel, ''); } catch (eL) {} }
  }
  return r;
}
//   回を確定して当てる。返す { byIdx:{k:{ok:true, reservationId, trainerName}|{ok:false, code, message}}, stop:null|{kind:'pending', opId}|{kind:'held', code}, ledgerLag:bool }
//   seq＝{n}（会員ごとに共有・op_id の連番）。actor：'system'（自動予約）／'customer'／'trainer'
function _lbS3ManyFlush(rd, base, seq, actor) {
  var out = { byIdx: {}, stop: null, ledgerLag: false };
  var live = rd.items.map(function (x, k) { return { k: k, j: x.j, body: x.body }; });
  var rejudge = false, redo = 0;
  while (live.length) {
    if (rejudge) {   // 外した件の後：残りを判定からやり直す（仮の予約は残りだけ・M-2 の4）
      var kept = [];
      for (var a = 0; a < live.length; a++) {
        var jr = _lbS3ManyJudgeOne(rd, rd.custInfo, live[a].body, kept);
        if (jr && jr.success && jr._s3Judged) { live[a].j = jr._s3Judged; kept.push(live[a]); }
        else out.byIdx[live[a].k] = { ok: false, code: (jr && jr.code) || 'ERROR', message: (jr && jr.message) || '' };
      }
      live = kept; rejudge = false;
      if (!live.length) break;
    }
    if (seq.n > LB_S3_MANY.SEQ_MAX) { _lbResvCount('many_shortfall'); out.stop = { kind: 'held', code: 'BUSY' }; return out; }
    var opId = _lbS3ManyOpId(base, seq.n);
    var r = _lbResvConfirm({ op: 'reserve_many', opId: opId, actor: actor, customerId: String(rd.custInfo.customerId || ''), rulesVer: LB_RESV_RULES_VER,
      items: live.map(function (x) { return { trainerId: x.j.trainerId, startAt: x.j.startMs, sessionMin: x.j.sessMin, bookType: String(x.j.typePrefix || '').replace(/_$/, ''),
        attendeeCount: x.j.att, channel: x.j.channel }; }) });
    if (!r.ok) {
      var c = r.code, its = (r.body && r.body.items) || null;
      if ((c === 'NO_REMAIN' || c === 'REMAIN_DIFF') && its && its.length) {
        _lbResvCount('remain_diff');
        var drop = {}; for (var di = 0; di < its.length; di++) drop[Number(its[di])] = 1;
        var rest = [];
        for (var b = 0; b < live.length; b++) {
          if (drop[b]) out.byIdx[live[b].k] = _lbS3ManyNg(c === 'NO_REMAIN' ? 'NO_REMAIN' : 'BUSY');
          else rest.push(live[b]);
        }
        live = rest; rejudge = true; continue;   // 同じ op_id（Worker は何も書いていない）
      }
      if (c === 'OP_REUSED' || c === 'VOIDED') { seq.n++; continue; }
      if (c === 'SLOT_TAKEN') {   // items の無い重なり（D1 にあってカレンダーに無い予約）：追いついていなければ保留、追いついていれば1件ずつ
        if (_lbS3LagRefuse(rd.custInfo.customerId)) { out.stop = { kind: 'held', code: 'LEDGER_CATCHING_UP' }; return out; }
        return _lbS3ManySingles(rd, live, base, seq, out);
      }
      if (c === 'OUTCOME_PENDING') { out.stop = { kind: 'pending', opId: opId }; return out; }
      out.stop = { kind: 'held', code: c }; return out;
    }
    var bd = r.body || {};
    if (bd.replay === true && bd.phase !== 'committed') { out.stop = { kind: 'pending', opId: opId }; return out; }
    var ap = _lbS3ManyApply(rd, live, opId, bd);
    if (ap.pending) { out.stop = { kind: 'pending', opId: opId }; return out; }
    if (ap.conflict) {   // 2回目の読みで重なった：全部を消して void 済み。重なった件を外して次の n で判定から
      seq.n++;
      var rest2 = [];
      for (var e = 0; e < live.length; e++) { if (ap.conflict[e]) out.byIdx[live[e].k] = _lbS3ManyNg('SLOT_TAKEN'); else rest2.push(live[e]); }
      live = rest2;
      if (++redo > LB_S3_MANY.REDO_MAX) { for (var f = 0; f < live.length; f++) out.byIdx[live[f].k] = _lbS3ManyNg('BUSY'); _lbResvCount('many_shortfall'); return out; }
      rejudge = true; continue;
    }
    for (var g = 0; g < live.length; g++) out.byIdx[live[g].k] = { ok: true, reservationId: ap.rids[g], trainerName: (_lbTrainerById(live[g].j.trainerId) || {}).name || '' };
    out.ledgerLag = ap.ledgerLag;
    seq.n++;   // 次の回は次の n
    return out;
  }
  return out;
}
function _lbS3ManyNg(code) { var r = _lbS3Ng(code); return { ok: false, code: r.code, message: r.message }; }
//   items の無い SLOT_TAKEN の後：その回を1件ずつの芯（d1 の1件の並び・op は親+'#'+n+'s'+k）に戻す
function _lbS3ManySingles(rd, live, base, seq, out) {
  var n = seq.n; seq.n++;
  for (var i = 0; i < live.length; i++) {
    var body = {}; for (var k in live[i].body) if (Object.prototype.hasOwnProperty.call(live[i].body, k)) body[k] = live[i].body[k];
    body.opId = base + '#' + n + 's' + (i + 1);
    var ci = {}; for (var c in rd.custInfo) if (Object.prototype.hasOwnProperty.call(rd.custInfo, c)) ci[c] = rd.custInfo[c];
    ci.suppressNotify = true;
    var r = _lbReserveCore(ci, body, rd.channel);
    if (r && r.success) { out.byIdx[live[i].k] = { ok: true, reservationId: r.reservationId, trainerName: r.trainerName }; continue; }
    if (r && (r.code === 'OUTCOME_PENDING' || r.code === 'PREVIOUS_PENDING' || r.code === 'LEDGER_CATCHING_UP' || r.code === 'BUSY')) {
      out.stop = r.code === 'OUTCOME_PENDING' ? { kind: 'pending', opId: body.opId } : { kind: 'held', code: r.code }; return out;
    }
    out.byIdx[live[i].k] = { ok: false, code: (r && r.code) || 'ERROR', message: (r && r.message) || '' };
  }
  return out;
}
//   当てる（op 単位）：全部の件の予定 → 全部の件の2回目の読みと commit の形 → 1件でも重なれば全部消して void → 台帳 → commit
//   返す {rids, ledgerLag}／{conflict:{e:true}}（void 済み）／{pending:true}
function _lbS3ManyApply(rd, live, opId, bd) {
  var cf = { opId: opId, jobs: bd.jobs || [], leaseToken: bd.leaseToken || (opId + ':sync') };
  var rvs = bd.reservations || [];
  if (rvs.length !== live.length) { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { pending: true }; }
  var ws = [];
  for (var i = 0; i < live.length; i++) {
    var j = live[i].j, rv = rvs[i];
    if (!rv || !rv.reservationId || Number(rv.startAt) !== j.startMs || Number(rv.endAt) !== j.endMs) { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { pending: true }; }
    var tr = _lbTrainerById(j.trainerId);
    if (!tr) { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { pending: true }; }
    ws.push({ rid: String(rv.reservationId), rv: rv, j: j, tr: tr });
  }
  try {
    for (var a = 0; a < ws.length; a++) {
      var w = ws[a], titles = _lbRsvTitles(rd.custInfo, w.tr, w.j.typePrefix), desc = _lbRsvDesc(rd.custInfo, w.tr, w.j.channel, w.j.kind, w.j.att, w.j.sessMin);
      w.cals = _lbS3Cals(w.tr);
      for (var c = 0; c < w.cals.length; c++) {
        var ev = _lbS3EnsureEvent(w.cals[c].cal, w.rid, w.cals[c].k === 'b1' ? titles.b1 : titles.tr, w.j.startMs, w.j.endMs, desc);
        if (w.cals[c].k === 'b1') w.evB1 = ev; else w.evTr = ev;
      }
    }
  } catch (eMk) { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { pending: true }; }
  //   2回目の読みと commit の形（op 単位・M-2b）
  var conflict = {}, anyConflict = false;
  for (var b = 0; b < ws.length; b++) {
    var ov = _lbS3OthersOverlap(ws[b].rid, ws[b].tr, ws[b].j.startMs, ws[b].j.endMs, null);
    if (ov === true) { conflict[b] = true; anyConflict = true; continue; }
    if (ov === null || !_lbS3CommitShape(ws[b].cals, ws[b].rid, ws[b].j.startMs, ws[b].j.endMs)) { _lbResvCount('apply_fail'); _lbS3ReleaseAll(cf); return { pending: true }; }
  }
  if (anyConflict) {
    _lbResvCount('recheck_conflict');
    for (var d = 0; d < ws.length; d++) if (!_lbS3DeleteMine(ws[d].cals, ws[d].rid, ws[d].j.startMs, ws[d].j.endMs)) { _lbS3ReleaseAll(cf); return { pending: true }; }
    var v = _lbResvVoid(opId);
    if (!v.ok) { _lbResvCount('void_pending'); return { pending: true }; }
    _lbResvCount('void_ok');
    return { conflict: conflict };
  }
  //   台帳（件ごと・無ければ足す）
  var done = [], rel = [], events = [], lag = false, okL = {};
  for (var e = 0; e < ws.length; e++) {
    var x = ws[e], b1Id = '', trId = '';
    try { b1Id = String(x.evB1.getId()); } catch (x1) { b1Id = ''; }
    try { trId = x.evTr ? String(x.evTr.getId()) : ''; } catch (x2) { trId = ''; }
    events.push({ reservationId: x.rid, b1EventId: b1Id || null, trainerEventId: trId || null });
    try {
      if (!_lbS3LedgerRowOf(x.rid)) {
        recordReservationLine({ customerId: rd.custInfo.customerId, customerName: rd.custInfo.customerName, lineUserId: rd.custInfo.lineUserId || '',
          trainer: x.tr, start: new Date(x.j.startMs), channel: x.j.channel, calendarEventId: b1Id, bookType: String(x.j.typePrefix || '').replace(/_$/, ''),
          attendeeCount: x.j.att, sessionMin: x.j.sessMin, resId: x.rid, sessionId: x.rv.sessionId, recordedAt: x.rv.recordedAt });
      }
      okL[x.rid] = true;
    } catch (eL) { _lbResvCount('apply_fail'); lag = true; }
  }
  for (var f = 0; f < cf.jobs.length; f++) {
    var jb = { jobId: cf.jobs[f].jobId, leaseToken: cf.leaseToken };
    if (cf.jobs[f].kind === 'ledger' && !okL[String(cf.jobs[f].reservationId)]) rel.push(jb); else done.push(jb);
  }
  if (!_lbS3Commit(opId, { done: done, release: rel, events: events })) return { pending: true };
  for (var g = 0; g < ws.length; g++) { try { _lbLogOutcome('success', rd.channel, ''); } catch (eO) {} }
  _LB_WRITE_CUST = { id: String(rd.custInfo.customerId || '') };
  return { rids: ws.map(function (y) { return y.rid; }), ledgerLag: lag };
}
// ---- 拾い役（§4-4・改訂4）：lbCalSyncTick の最後に相乗り。/resv/outbox で借り、書き込みのロックの中で外（カレンダー・台帳・シート）を D1 の行に合わせる
//   committed の op：job ごとに当てる（冪等）→ 当てられた job だけ ack done（当てられない job はリースで戻る・3回で dead＝Worker が数える）
//   confirmed の op：判定の無い op は commit して当てる。判定のある op は予定の形で決める（P-4）：全部そろう→commit／自分の予定が無い→void／それ以外→消して void
//   ★予定が無い行の判定のやり直しはしない（void に倒す・P-4）。trial・trial_hold は commit しない
//   ★数・メールには予約日時・担当・op ID・件数だけ（氏名・顧客ID を書かない・P-5）
var LB_S3_PICK = {
  BUDGET_MS: 60000,          // 1回の予算（op に入る前に見る）
  TICK_MAX_MS: 180000,       // tick の経過がこれ以上なら入らない
  WIN_MS: 12 * 3600000,      // 自分の予定を探す幅（開始・終了の前後）＝人が時刻をずらした予定も「自分の予定がある」と数える
  JUDGED: { reserve: 1, reserve_many: 1, change: 1, reassign: 1, admin_hold: 1, block: 1, trial_hold: 1, trial: 1 },
  NO_COMMIT: { trial: 1, trial_hold: 1 },
  B1_ONLY: { admin_hold: 1, block: 1, trial_hold: 1 },   // 2回目の読みは B1 だけ（#28・同期の経路と同じ引数）
  TO_LEDGER: { booked: 'confirmed', consumed: 'consumed', cancelled: 'cancelled', changed: 'changed' }
};
function _lbS3Pickup(t0) {
  if (t0 && Date.now() - t0 > LB_S3_PICK.TICK_MAX_MS) return { skip: 'late' };
  if (_lbResvMode() !== 'd1') return { skip: 'mode' };
  var rep = { commit: 0, voided: 0, applied: 0, fail: 0, maybeLost: 0, owner: [] };
  var r = _lbS3PickupWithLock(function () { _lbS3PickupRun(rep); return true; });
  if (r.busy) { _lbResvCount('pickup_busy'); return { skip: 'busy' }; }
  _lbS3PickupMail(rep);
  return rep;
}
//   書き込みのロックの1か所（設計47・14関数目）。返す {busy}／{busy:false, value}
function _lbS3PickupWithLock(fn) {
  var _wl = _lbTakeWriteLock('pickup');
  if (!_wl.got) { return { busy: true }; }
  var lock = _wl.lock;
  try { return { busy: false, value: fn() }; }
  finally { if (_wl.owned) lock.releaseLock(); }
}
function _lbS3PickupRun(rep) {
  var t1 = Date.now();
  var r = _lbS3Post('/resv/outbox', {});
  if (!(r && r.http === 200 && r.body && r.body.success === true)) { _lbResvCount('pickup_apply_fail'); rep.fail++; return; }
  var b = r.body, ops = {}, byOp = {}, order = [], i;
  for (i = 0; i < (b.ops || []).length; i++) ops[b.ops[i].opId] = b.ops[i];
  for (i = 0; i < (b.jobs || []).length; i++) {
    var jb = b.jobs[i];
    if (!byOp[jb.opId]) { byOp[jb.opId] = []; order.push(jb.opId); }
    byOp[jb.opId].push(jb);
  }
  var data = { rows: b.rows || {}, credits: b.credits || {}, notes: b.cancelNotes || {}, decideMax: Number(b.decideMax) || LB_RESV_RETRY.DECIDE_MAX, names: {} };
  for (i = 0; i < order.length; i++) {
    if (Date.now() - t1 > LB_S3_PICK.BUDGET_MS) break;   // 残りはリースで戻る
    var op = ops[order[i]];
    if (!op) continue;
    try {
      if (op.phase === 'committed') _lbS3PickApplyOp(op, byOp[order[i]], data, rep);
      else if (op.phase === 'confirmed') _lbS3PickDecide(op, byOp[order[i]], data, rep);
    } catch (e) { _lbResvCount('pickup_apply_fail'); rep.fail++; }
  }
}
//   committed の op の借りた job を当てる → 当てられた job だけ ack done
function _lbS3PickApplyOp(op, jobs, data, rep) {
  var done = [];
  for (var i = 0; i < jobs.length; i++) {
    var good = false;
    try { good = _lbS3PickApplyJob(op, jobs[i], data) === true; } catch (e) { good = false; }
    if (good) done.push({ jobId: jobs[i].jobId, leaseToken: jobs[i].leaseToken });
    else { rep.fail++; _lbResvCount('pickup_apply_fail'); }
  }
  if (done.length && _lbS3Ack(op.opId, { done: done })) { rep.applied += done.length; _lbResvCount('pickup_applied'); }
}
function _lbS3PickApplyJob(op, job, data) {
  var row = data.rows[job.reservationId] || null, k = String(job.kind);
  if (k === 'ledger') return row ? _lbS3LedgerConverge(row, data) : false;
  if (k === 'cal_b1' || k === 'cal_trainer') return row ? _lbS3CalConverge(op, k, row, data) : false;
  if (k === 'transfer_credit') return job.credit && data.credits[job.credit] ? _lbS3CreditConverge(data.credits[job.credit]) : false;
  if (k === 'cancel_note') return data.notes[job.reservationId] ? _lbS3NoteConverge(data.notes[job.reservationId]) : false;
  return false;
}
//   名簿（customer_id → 氏名・LINE ID）。引けなければ null（当てない側）。1回の実行で覚える
function _lbS3PickName(cid, data) {
  var c = String(cid || '');
  if (!c) return null;
  if (Object.prototype.hasOwnProperty.call(data.names, c)) return data.names[c];
  var out = null;
  try {
    var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
    if (sh && sh.getLastRow() >= 2) {
      var w = Math.max(MAP_COL.CUSTOMER_ID, MAP_COL.NAME, MAP_COL.LINE_USER_ID || 0);
      var v = sh.getRange(2, 1, sh.getLastRow() - 1, w).getValues();
      for (var i = 0; i < v.length; i++) {
        if (String(v[i][MAP_COL.CUSTOMER_ID - 1]) !== c) continue;
        var nm = String(v[i][MAP_COL.NAME - 1] || '');
        if (nm) out = { name: nm, lineUserId: MAP_COL.LINE_USER_ID ? String(v[i][MAP_COL.LINE_USER_ID - 1] || '') : '' };
        break;
      }
    }
  } catch (e) { out = null; }
  data.names[c] = out;
  return out;
}
//   台帳の9列目に予約ID を書いた行か（worker/src/lib/resv-input.js idWasInCol8 と同じ）
function _lbS3IdInCol9(row) {
  var rid = String(row.reservation_id);
  if (row.session_id != null && rid === String(row.session_id)) return false;
  if (row.session_id == null && /^N[0-9A-V]{26}$/.test(rid)) return false;
  return true;
}
//   台帳の行を探す：9列目の予約ID／予約ID が session_id の行は12列目。返す 行番号／0
function _lbS3PickLedgerRow(row) {
  if (_lbS3IdInCol9(row)) return _lbS3LedgerRowOf(String(row.reservation_id));
  if (row.session_id == null) return 0;
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) throw new Error('S3_NO_LEDGER');
  var n = sh.getLastRow() - 1;
  if (n < 1) return 0;
  var v = sh.getRange(2, 12, n, 1).getValues();
  for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0] == null ? '' : v[i][0]) === String(row.session_id)) return i + 2;
  return 0;
}
//   ledger：台帳を D1 の行に合わせる（P-3）。行を足すのは Worker が作った予約（'W'…）だけ
function _lbS3LedgerConverge(row, data) {
  var rid = String(row.reservation_id), st = LB_S3_PICK.TO_LEDGER[String(row.status)];
  if (!st) return false;
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return false;
  var tr = row.trainer_id ? _lbTrainerById(String(row.trainer_id)) : null;
  var cid = row.customer_id == null ? '' : String(row.customer_id);
  var n = _lbS3PickLedgerRow(row);
  if (!n) {
    if (st === 'cancelled') return true;                      // 無い取消の行は足さない（作って取り消した行）
    if (!/^W/.test(rid) || !cid || !tr) return false;          // 足せるのは Worker が作った会員の予約だけ（旧い行の取り違えを作らない）
    var nm = _lbS3PickName(cid, data);
    if (!nm) return false;
    recordReservationLine({ customerId: cid, customerName: nm.name, lineUserId: nm.lineUserId, trainer: tr, start: new Date(Number(row.start_at)),
      channel: String(row.channel || ''), calendarEventId: row.b1_event_id || '', bookType: String(row.book_type || ''), attendeeCount: Number(row.attendee_count) || 1,
      sessionMin: row.session_min, resId: rid, sessionId: row.session_id, recordedAt: Number(row.recorded_at_raw) || null });
    n = _lbS3LedgerRowOf(rid);
    if (!n) return false;
  }
  var cur = sh.getRange(n, 1, 1, 13).getValues()[0];
  var suf = String(row.note_suffix == null ? '' : row.note_suffix);
  var want9 = (_lbS3IdInCol9(row) ? rid : '') + (suf === '?other' ? '|?other' : suf);
  if (String(cur[6]) !== st) sh.getRange(n, 7).setValue(st);
  if (String(cur[8] == null ? '' : cur[8]) !== want9) sh.getRange(n, 9).setValue(want9);
  if (tr && (String(cur[4]) !== String(tr.id) || String(cur[5]) !== String(tr.name))) sh.getRange(n, 5, 1, 2).setValues([[tr.id, tr.name]]);
  if (cid && String(cur[2]) !== cid) {
    var nm2 = _lbS3PickName(cid, data);
    if (!nm2) return false;
    sh.getRange(n, 2, 1, 2).setValues([[nm2.name, cid]]);
  }
  if (row.b1_event_id && String(cur[12] == null ? '' : cur[12]) === '') sh.getRange(n, 13).setValue(String(row.b1_event_id));
  return true;
}
function _lbS3PickEvById(cal, id) { try { return id ? cal.getEventById(String(id)) : null; } catch (e) { return null; } }
function _lbS3PickOtherRid(ev, rid) { var r = _lbS3EvRids(ev); return !!((r.tag && r.tag !== rid) || (r.line && r.line !== rid)); }
//   cal_b1・cal_trainer：予定を D1 の行に合わせる（P-3）
function _lbS3CalConverge(op, kind, row, data) {
  var rid = String(row.reservation_id), s = Number(row.start_at), e = Number(row.end_at), st = String(row.status);
  var tr = row.trainer_id ? _lbTrainerById(String(row.trainer_id)) : null;
  var cal = null;
  if (kind === 'cal_b1') { cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1); if (!cal) return false; }
  else { if (!tr || !tr.email) return true; cal = CalendarApp.getCalendarById(tr.email); if (!cal) return true; }   // 担当のカレンダーが無い＝作っていない（_lbS3Cals と同じ）
  if (st === 'booked') {
    var mine = _lbS3FindMine(cal, s, e, rid, false);
    if (mine.length > 1) return false;
    var ev = mine[0] || null;
    if (ev && !(ev.getStartTime().getTime() === s && ev.getEndTime().getTime() === e)) return false;
    if (!ev) {   // 紐付け・取り込みの予定（印の無い既存の予定）：D1 の予定 ID の予定が同じ開始なら lbrid を足す。それも無ければ作り直さない
      var x = _lbS3PickEvById(cal, kind === 'cal_b1' ? row.b1_event_id : row.trainer_event_id);
      if (!x || x.getStartTime().getTime() !== s || _lbS3PickOtherRid(x, rid)) return false;
      x.setDescription(_lbDescWithRid(String(x.getDescription() || ''), rid));
      ev = x;
    }
    if (String(ev.getTag(LB_S3.TAG) || '') !== rid) ev.setTag(LB_S3.TAG, rid);
    if (op.kind === 'reassign') return kind === 'cal_b1' ? _lbS3PickReassignB1(ev, rid, tr, op) : _lbS3PickReassignOld(rid, s, op);
    return true;
  }
  if (st !== 'cancelled' && st !== 'changed' && st !== 'consumed') return false;
  if (op.kind === 'trial_noshow' && kind === 'cal_trainer') return true;   // 体験の来なかったは担当の予定を消さない（今のまま）
  var wide = _lbS3FindMine(cal, s - LB_S3_PICK.WIN_MS, e + LB_S3_PICK.WIN_MS, rid, false);
  if (row.customer_id == null) {   // 仮押さえ・ブロック・体験：照合を使わない。自分の予定と D1 の予定 ID の予定だけ
    for (var a = 0; a < wide.length; a++) wide[a].deleteEvent();
    var y = _lbS3PickEvById(cal, kind === 'cal_b1' ? row.b1_event_id : row.trainer_event_id);
    if (y && y.getStartTime().getTime() === s && !_lbS3PickOtherRid(y, rid)) y.deleteEvent();
    return _lbS3FindMine(cal, s - LB_S3_PICK.WIN_MS, e + LB_S3_PICK.WIN_MS, rid, false).length === 0;
  }
  if (op.kind === 'undo_sdc' && kind === 'cal_b1') {   // [消化] の予定を消す（自分の予定・無ければ台帳の行で今の照合）
    if (wide.length) { for (var u = 0; u < wide.length; u++) wide[u].deleteEvent(); return _lbS3FindMine(cal, s - LB_S3_PICK.WIN_MS, e + LB_S3_PICK.WIN_MS, rid, false).length === 0; }
    var ln = _lbS3PickLedgerRow(row);
    if (!ln) return false;
    var lr = _lbSheet(LINE_BOOKING.RESV_SHEET).getRange(ln, 1, 1, 16).getValues()[0];
    return _lbSdcDeleteConsumedEvent(lr) > 0;
  }
  //   ★人が時刻をずらした自分の予定は当てない（_lbS3CancelEvents は予約の時間だけを探す＝ずれた予定を残したまま済みにしない・関門② 重）→ dead → オーナー
  for (var w0 = 0; w0 < wide.length; w0++) if (wide[w0].getStartTime().getTime() !== s) return false;
  var nm = _lbS3PickName(String(row.customer_id), data), len = Math.round((e - s) / 60000);
  if (!nm) return false;   // 印の無い旧い予定の照合に氏名が要る（空の氏名で照合しない）
  return _lbS3CancelEvents(rid, nm.name, tr, new Date(s), (len === 30 || len === 60 || len === 90) ? len : null, st !== 'consumed');
}
//   担当替えの B1：題の担当の姓（元→新）・説明欄の担当の行・lbrid（_lbS3Reassign の④と同じ値）
function _lbS3PickReassignB1(ev, rid, newTr, op) {
  var a = op.reassigned || null, oldTr = a && a.trainer_id ? _lbTrainerById(String(a.trainer_id)) : null;
  if (!newTr || !oldTr) return false;
  var oldLast = String(oldTr.name || '').split(' ')[0], newLast = String(newTr.name || '').split(' ')[0];
  var t = String(ev.getTitle()), m = t.match(/^(.*\[RESERVED\] [^_]*_)([^_]*)(_.*)$/);
  if (!m) return false;
  if (m[2] === oldLast && oldLast !== newLast) ev.setTitle(m[1] + newLast + m[3]);
  else if (m[2] !== newLast) return false;
  var d0 = String(ev.getDescription() || ''), d1 = _lbDescWithRid(_lbRaSetTanto(d0, newTr.name), rid);
  if (d1 !== d0) ev.setDescription(d1);
  return true;
}
//   担当替えの元の担当の予定（控え reassigned の予定 ID）を消す。同じ開始で別の予約の印が無いときだけ。無ければ済み
function _lbS3PickReassignOld(rid, s, op) {
  var a = op.reassigned || null;
  if (!a) return false;
  var id = a.oldTrainerEventId || a.trainer_event_id, oldTr = a.trainer_id ? _lbTrainerById(String(a.trainer_id)) : null;
  if (!id || !oldTr || !oldTr.email) return true;
  var cal = CalendarApp.getCalendarById(oldTr.email);
  if (!cal) return true;
  var x = _lbS3PickEvById(cal, id);
  if (!x) return true;
  if (x.getStartTime().getTime() !== s || _lbS3PickOtherRid(x, rid)) return false;
  x.deleteEvent();
  return true;
}
//   transfer_credit：振替権のシートを D1 の行に合わせる（足した行も既にある行も同じ合わせ方・関門① 中）
function _lbS3CreditConverge(c) {
  var src = String(c.source_reservation_id || '');
  if (!src) return false;
  var tz = SETTINGS.TIMEZONE, fmt = function (ms) { return ms == null || ms === '' ? '' : Utilities.formatDate(new Date(Number(ms)), tz, 'yyyy/MM/dd HH:mm'); };
  var find = function () {
    var sh0 = _lbTcreditSheet();
    if (sh0.getLastRow() < 2) return 0;
    var v = sh0.getRange(2, 5, sh0.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < v.length; i++) if (String(v[i][0]) === src) return i + 2;
    return 0;
  };
  var n = find();
  if (!n) {
    if (c.used_at != null || !c.customer_id) return false;   // 使った権利の行が無い＝付与の時点から食い違い（人が確かめる）
    _lbGrantTransferCredit(String(c.customer_id), src, Number(c.granted_at), Number(c.expires_at));
    n = find();
    if (!n) return false;
  }
  var sh = _lbTcreditSheet(), cur = sh.getRange(n, 1, 1, 6).getValues()[0];
  var asText = function (x) { return x instanceof Date ? Utilities.formatDate(x, tz, 'yyyy/MM/dd HH:mm') : String(x == null ? '' : x); };
  if (c.customer_id && String(cur[0]) !== String(c.customer_id)) sh.getRange(n, 1).setValue(String(c.customer_id));
  if (asText(cur[2]) !== fmt(c.expires_at)) sh.getRange(n, 3).setValue(fmt(c.expires_at));
  if (asText(cur[3]) !== fmt(c.used_at)) sh.getRange(n, 4).setValue(fmt(c.used_at));   // NULL＝空（使っていない）も合わせる（関門② 中）
  if (String(cur[5] == null ? '' : cur[5]) !== String(c.note == null ? '' : c.note)) sh.getRange(n, 6).setValue(String(c.note == null ? '' : c.note));
  return true;
}
//   cancel_note：記録のシートに res_id が無ければ D1 の値で足す（シートが無い・見出し違いは同期の経路と同じく済み）
function _lbS3NoteConverge(n) {
  var cn = _lbCnReady();
  if (!cn || !cn.ok) return true;
  var sh = cn.sheet, col = _lbCnCol('res_id'), last = sh.getLastRow();
  if (last >= 2) {
    var v = sh.getRange(2, col, last - 1, 1).getValues();
    for (var i = 0; i < v.length; i++) if (String(v[i][0]) === String(n.res_id)) return true;
  }
  sh.appendRow(_lbCnRow({ resId: n.res_id, cancelledAt: n.cancelled_at, startAt: n.start_at, trainerId: n.trainer_id, customerId: n.customer_id, actor: n.actor,
    outcome: n.outcome, transfer: !!Number(n.transfer), reasonKey: n.reason_key || '', trainerReason: n.trainer_reason || '', note: n.note_purged_at ? '' : (n.note || ''),
    notified: n.notified || 'none' }));
  return true;
}
//   confirmed の op を決める（P-4）
function _lbS3PickDecide(op, jobs, data, rep) {
  if (!LB_S3_PICK.JUDGED[op.kind]) {   // 判定の無い op：commit して当てる
    if (!_lbS3Ack(op.opId, { commit: true })) return _lbS3PickUndecided(op, data, rep, null);
    rep.commit++; rep.maybeLost++; _lbResvCount('pickup_commit');
    op.phase = 'committed';
    return _lbS3PickApplyOp(op, jobs, data, rep);
  }
  var det = _lbS3Post('/resv/op-detail', { opId: op.opId });
  if (!(det && det.http === 200 && det.body && det.body.success === true)) return _lbS3PickUndecided(op, data, rep, data.rows[jobs[0].reservationId] || null);   // 知らせの日時・担当は借りた行から（関門② 軽）
  var all = det.body.rows || [], rows = [], exStart = null, i, j;
  for (i = 0; i < all.length; i++) {
    if (all[i].writtenByOp && String(all[i].status) === 'booked') rows.push(all[i]);
    if (op.kind === 'change' && String(all[i].status) === 'changed') exStart = Number(all[i].start_at);
  }
  if (!rows.length) return _lbS3PickUndecided(op, data, rep, null);
  var shape = true, any = false, err = false, plan = [], events = [];
  for (i = 0; i < rows.length && !err; i++) {
    var rw = rows[i], rid = String(rw.reservation_id), s = Number(rw.start_at), e = Number(rw.end_at);
    var tr = _lbTrainerById(String(rw.trainer_id || ''));
    var cals;
    try {
      if (op.kind === 'reassign') {
        var tc = tr && tr.email ? CalendarApp.getCalendarById(tr.email) : null;
        if (!tc) { err = true; break; }
        cals = [{ k: 'tr', cal: tc }];
      } else cals = _lbS3Cals(tr);
      var ev = { reservationId: rid, b1EventId: null, trainerEventId: null };
      for (j = 0; j < cals.length; j++) {
        var list = _lbS3FindMine(cals[j].cal, s - LB_S3_PICK.WIN_MS, e + LB_S3_PICK.WIN_MS, rid, false);
        if (list.length) any = true;
        if (list.length !== 1 || !(list[0].getStartTime().getTime() === s && list[0].getEndTime().getTime() === e)) { shape = false; continue; }
        if (cals[j].k === 'b1') ev.b1EventId = String(list[0].getId()); else ev.trainerEventId = String(list[0].getId());
      }
      if (op.kind === 'trial_hold' && cals.length < 2) shape = false;   // 招待は1組（同期の経路の needTrainer）
      plan.push({ rid: rid, s: s, e: e, cals: cals, tr: tr });
      events.push(ev);
      if (shape) {
        var ov = _lbS3OthersOverlap(rid, LB_S3_PICK.B1_ONLY[op.kind] ? null : tr, s, e, exStart, op.kind === 'reassign');
        if (ov === null) err = true;
        else if (ov === true) { shape = false; _lbResvCount('recheck_conflict'); }
      }
    } catch (eR) { err = true; }
  }
  if (err) return _lbS3PickUndecided(op, data, rep, rows[0]);
  if (shape && !LB_S3_PICK.NO_COMMIT[op.kind]) {
    if (!_lbS3Ack(op.opId, { commit: true, events: events })) return _lbS3PickUndecided(op, data, rep, rows[0]);
    rep.commit++; rep.maybeLost++; _lbResvCount('pickup_commit');
    op.phase = 'committed';
    return _lbS3PickApplyOp(op, jobs, data, rep);
  }
  if (any) {   // 形が合わない：op の全部の行の自分の予定を消し、消えたことを確かめてから void
    for (i = 0; i < plan.length; i++) if (!_lbS3DeleteMine(plan[i].cals, plan[i].rid, plan[i].s - LB_S3_PICK.WIN_MS, plan[i].e + LB_S3_PICK.WIN_MS)) return _lbS3PickUndecided(op, data, rep, rows[0]);
  }
  var v = _lbResvVoid(op.opId);
  if (!v.ok) return _lbS3PickUndecided(op, data, rep, rows[0]);
  rep.voided++; _lbResvCount('pickup_void');
  //   void の後：op の行の台帳を D1 に合わせる（台帳に行があるものだけ＝change の旧を confirmed に戻す #23・作った行は cancelled）
  var det2 = _lbS3Post('/resv/op-detail', { opId: op.opId });
  var all2 = det2 && det2.http === 200 && det2.body && det2.body.success === true ? (det2.body.rows || []) : [];
  for (i = 0; i < all2.length; i++) {
    try { if (_lbS3PickLedgerRow(all2[i])) _lbS3LedgerConverge(all2[i], data); } catch (eL) { _lbResvCount('pickup_apply_fail'); rep.fail++; }
  }
}
//   決まらない：リースで次の回。上限に届いたら needs_owner・オーナーへ（予約日時・担当・op ID だけ）
function _lbS3PickUndecided(op, data, rep, row) {
  if (Number(op.decideAttempts) < data.decideMax) return;
  if (!_lbS3Ack(op.opId, { needsOwner: true })) return;
  _lbResvCount('pickup_needs_owner');
  var tr = row && row.trainer_id ? _lbTrainerById(String(row.trainer_id)) : null;
  rep.owner.push({ opId: String(op.opId), startAt: row ? Number(row.start_at) : null, trainer: tr ? String(tr.name) : '' });
}
//   オーナーへ（その回に1通・あるときだけ）。氏名・顧客ID は書かない
function _lbS3PickupMail(rep) {
  if (rep.maybeLost) for (var c = 0; c < rep.maybeLost; c++) _lbResvCount('notify_maybe_lost');
  if (!rep.owner.length && !rep.maybeLost) return false;
  var lines = [];
  if (rep.owner.length) {
    lines.push('■ 予約の確定が決められませんでした（要対応・作業依頼 resvResolve で commit か void を決めてください・設計105 §4-1）');
    for (var i = 0; i < rep.owner.length; i++) {
      var o = rep.owner[i];
      lines.push('・' + (o.startAt ? Utilities.formatDate(new Date(o.startAt), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm') : '日時不明') + '・担当 ' + (o.trainer || '不明') + '・op ' + o.opId);
    }
  }
  if (rep.maybeLost) lines.push('■ 同期の経路で書けなかった確定を拾い役が確定しました：' + rep.maybeLost + '件（会員への知らせが出ていないかもしれません。送り直しはしていません）');
  try { return _lbHealMail('【要対応】予約の後始末（拾い役）', lines.join('\n')); } catch (e) { return false; }
}
// ---- 画面の照会（§4-5・/resv/op の窓口を GAS が合言葉で代わりに呼ぶ）：返すのは状態だけ（予約ID・顧客ID・中身を返さない＝I-BK17）
//   d1 でなければ { d1:false }（画面は今の照合へ）。opId は UUID v4 だけ（推し量れない値＝他人の op の結果は事実上引けない）
function lbResvOpState(opId, settle) {
  if (!opId) return { success: false, code: 'BAD_OP_ID' };
  if (_lbResvMode() !== 'd1') return { success: true, d1: false };
  var r = _lbS3Post('/resv/op', { opId: String(opId), settle: settle === true });
  var st = r && r.http === 200 && r.body && r.body.success === true ? String(r.body.state || '') : '';
  if (!/^(done|not_done|pending|none|unknown)$/.test(st)) return { success: false, code: 'BUSY' };
  return { success: true, d1: true, state: st };
}
// ▲設計105 S3 の W ここまで
