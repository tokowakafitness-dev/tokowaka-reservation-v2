// GAS → Cloudflare への押し出し（2026-09-28）
//
// 第1段階の役割分担：
//   真実はここ（スプレッドシートとGoogleカレンダー）。Cloudflareはその写しを配るだけ。
//   だから「書くのはGAS、読むのはWorker」。この向きを崩さない。
//
// 押し出すもの：
//   D1 … トレーナー・顧客・契約・予約・固定枠（一人ひとり違う／正確さが要る）
//   KV … トレーナー名簿・空き枠・残数（みんなが同じものを読む）
//
// 設定（Script Properties）：
//   EDGE_URL        … 例 https://tokowaka-api.tokowaka-fitness.workers.dev
//   EDGE_SECRET     … Worker側の SHARED_SECRET と同じ合言葉
//   EDGE_PUSH_ON    … '1' のときだけ押し出す（既定は停止。安全側）
//
// 使い方：
//   1) 手動で1回 pushToEdgeAll() を実行して疎通を見る
//   2) 問題なければ setupEdgeTrigger() で5分ごとに回す

var EDGE = {
  CHUNK: 300,            // 1回の送信で送る行数（Worker側の上限は500）
  BUDGET_MS: 4 * 60000   // GASは1回6分で止められる。4分で残数の計算を打ち切り、残りは次回に回す
};

// ★版の印（2026-10-08）。反映が入ったかを一目で確かめるため。
//   これが無いと「反映したつもりで入っていない」ことに気づけない。
//   実際に 2026-10-08、新しいファイルが許可一覧に無くて反映が止まっていたのに、
//   出力が前日と同じで区別がつかなかった。**反映のたびにここを上げる。**
var LB_EDGE_BUILD = '2026-12-23b 設計105 改訂5 関門③ 中1：照合は Worker が書かない招待の予定（券なし・B1 なし・担当の時刻違い）を cal_skip:<理由> で数え、書く予定は予約 ID で D1 と1件ずつ突き合わせる（cal_match／cal_missing／cal_d1_only・_lbResvCalSkipCode・_lbResvCalCompare）／前版 2026-12-23a 設計105 改訂5 取り込みが未来の招待の体験を kind=trial・origin=calendar で入れる（券 ID で B1 と担当を1組・trial_skipped をやめ cal_trial を数える）・照合の結果に段ごとの所要（秒）／前版 2026-12-22g 設計116 計算入力の段（step_calc）を短く：契約（請求ブック）を段の頭で1回だけ読む（_edgeWithContractPreload・会員ごとの開き直しをやめる）・予約／棚卸し／契約＋支払いの写しの3つの段に分け LB_PUSH_YIELD のとき段の間で放す（各段の読み→送りは1回の保持のまま）／前版 2026-12-22w 設計115 line_ownerFreeCancelAfter（開始後のオーナーの無料取消）を EDGE_AFTER_WRITE・EDGE_CALSYNC_AFTER に／前版 2026-12-21r 設計112b 空き枠の写しの結果を種類ごとに数える（LB_EDGE_PUSH_COUNT の slotsOut・LB_SLOTS_LAST_OUT・終わらなかった10分の回）と見張り lbEdgeSlotsWatch（25分でオーナーへメール）／前版 2026-12-21k 設計112 写しの押し出しの取り直し（all・fullSync 55秒・home 25秒）・役割の写しの時刻 LB_EDGE_ROLES_AT と見張り lbEdgeRolesWatch（25分でオーナーへメール）・light の全体の長さ／前版 2026-12-15a 数値の中継：シートの月の欄が日付で返っても YYYY-MM で送る（12/9 から件数・締めが毎回 400）／前版 2026-12-12a 設計92 ライトコース（30分・既定オフ LB_LIGHT_COURSE・台帳16列目 session_min）／2026-12-11a 設計100 キャンセルを速くする（LB_PUSH_YIELD 押し出しが段ごとにロックを放す・残数の計算はロックの外／LB_CXL_FAST 取消の掃除は日次・openById の使い回し／LB_CXL_SLOT_DEFER その枠のトレーナー宛も後ろへ・どれも既定 off）／前版 2026-12-10a 設計82 担当の付け替え line_reassignTrainer を EDGE_AFTER_WRITE・EDGE_CALSYNC_AFTER に（EDGE_SLOTS_ONLY_LAG には載せない）／前版 2026-12-07c 設計90 体験の記録を D1 へ（lbTrialPushRows・pushToEdgeLight の末尾）・lbCalSyncTick の最後に突き合わせと結果の知らせ・/resv の取り込みは招待の予定を除外して数える（trial_skipped）／前版 2026-12-07b 設計84 トレーナーの数値：billing の numbers_counts・numbers_closed を warmupCache の末尾で読み Worker へ（_lbNumbersForward_・送り元 NUMBERS_SRC_SS_ID・lbNumbersSetSource）・日次点検の段「数値」（main の 2026-12-07a と合流）／前版 2026-12-07a 設計88 pushToEdgeLight の先頭で契約状況を上げる（_lbContractStatusUpgrade）→ 同じ実行で customers を D1 へ／前版 2026-12-04b 設計75 §16 支払いの写しに中身の指紋（fp）・Worker が印だけ進めたら残りを送らない・送った／印だけ／PAY off／失敗を LB_PAY_SNAP_STAT に／前版 2026-12-04a 設計69 S2 取り込み・照合・印の付け直し（作業依頼 quotaBuild {resv}）・同期のタグ読み（LB_CALSYNC_TAG 既定 off）・中身の印の項目を Worker とそろえた／2026-12-01b 設計72 段C 統合のときの体の記録の付け替え（_edgeBodyReassign・_edgePushCustomersNow）／2026-12-01a 支払いの写し（/pay/snapshot・独立の段・計算入力と同じ回・設計75）／2026-11-29a 作業依頼 quotaBuild {body:testers|testersClear|linewh}（設計72 段B）／2026-11-28a 会員の読み（名簿の見出し kana の列）を押し出す（設計71）／2026-11-21b カルテのAIの日次点検に、記録まで届かなかった回・形式と考える量の打ち間違い・v2 なのに成功がすべて v1・v2 の失敗が続いた を足す（設計49）';

function _edgeProp(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

// 空欄は '' ではなく null で送る。'' は「そういうIDが実在する」ことになってしまい、
// 参照先を探しても見つからない行を作る。
function _edgeIdOrNull(v) {
  var s = String(v == null ? '' : v).replace(/^\s+|\s+$/g, '');
  return s === '' ? null : s;
}
function _edgeEnabled() { return _edgeProp('EDGE_PUSH_ON') === '1'; }

// ============================================================
// 設計72 段C：統合のときの体の記録の付け替え（Worker の /body/reassign）・2026-12-01
//   統合の関数（mergeMemberLink・mergeMembers）が「シートを書き換える前」に積む。積めなければ統合を止める（I-LW14）
//   obj：{ kind:'link'|'members', from, to, lineUserId } か { cancel:true, from, to }
//   返り値 { ok, code?, skip?, queued?, merged? }。LINE ID・氏名を Logger に出さない
// ============================================================
function _edgeBodyReassign(obj) {
  //   ★写しが止まっていても D1 に体の記録はありうる＝積めないなら統合を止める（関門②：off で黙って通さない）
  if (!_edgeEnabled()) return { ok: false, code: 'EDGE_OFF' };
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return { ok: false, code: 'NOT_CONFIGURED' };
  var last = { ok: false, code: 'FETCH_FAILED' };
  for (var i = 0; i < 2; i++) {
    try {
      var res = UrlFetchApp.fetch(String(url).replace(/\/+$/, '') + '/body/reassign', {
        method: 'post', contentType: 'application/json', payload: JSON.stringify(obj),
        headers: { 'X-Ingest-Secret': secret }, muteHttpExceptions: true
      });
      var j = {}; try { j = JSON.parse(res.getContentText() || '{}'); } catch (eJ) { j = {}; }
      if (res.getResponseCode() === 200 && j.ok === true) return j;
      last = { ok: false, code: String(j.code || ('HTTP_' + res.getResponseCode())) };
      if (res.getResponseCode() === 200) return last;   // 答えのある拒否（D1_LAG・CONFLICT 等）は送り直さない
    } catch (e) { last = { ok: false, code: 'FETCH_FAILED' }; }
  }
  return last;
}

/** 名簿の写し（customers）だけを今すぐ送る。成否を {ok} で返す（pushToEdgeAll は段の失敗を返さないため・段C §24） */
function _edgePushCustomersNow() {
  if (!_edgeEnabled()) return { ok: false, code: 'EDGE_OFF' };
  var r = _edgeLocked(function () {
    try { _edgePushRowsF('customers', _edgeCustomersForPush(_edgeCustomers()), Date.now(), { scope: 'all', deleteStale: false }); return { ok: true }; }
    catch (e) { return { ok: false, code: 'PUSH_FAILED' }; }
  }, 10000, 'customers');
  return r && r.ok === true ? r : { ok: false, code: (r && r.code) || 'BUSY' };
}

function _edgePost(payload) {
  var url = _edgeProp('EDGE_URL');
  var secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/ingest', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code !== 200) throw new Error('ingest ' + payload.kind + ' が失敗（HTTP ' + code + '）: ' + text.slice(0, 200));
  return JSON.parse(text);
}

// 行を分割して送り、最後の塊にだけ final を付ける。
//   → 途中で失敗したら final が届かないので、Worker側は古い行を消さない（中途半端に消えない）。
// 押し出し本体から「完全同期かどうか」を渡すための包み
function _edgePushRowsF(kind, rows, batchId, opts) { return _edgePushRows(kind, rows, batchId, opts); }

// 同じ識別子の行が複数あったら、最後のものだけ残す。
//   重複したまま送ると、押し出しのたびに互いを上書きし合い、
//   書き込みが無駄に発生するうえ、画面に出る内容が毎回入れ替わる。
function _edgeDedupe(kind, rows) {
  if (!rows || !rows.length) return rows;
  var keyOf = { trainers: 'trainer_id', customers: 'customer_id', reservations: 'reservation_id',
                recurring: 'pattern_id', home: 'customer_id', slots: 'trainer_id',
                body: 'record_id' }[kind];
  if (!keyOf) return rows;
  var seen = {}, out = [];
  for (var i = 0; i < rows.length; i++) {
    var k = String(rows[i][keyOf] == null ? '' : rows[i][keyOf]);
    if (!k) continue;
    if (seen[k] != null) out[seen[k]] = rows[i];   // 後のもので置き換える
    else { seen[k] = out.length; out.push(rows[i]); }
  }
  return out;
}

// ★scope は必ず書く（2026-10-03・Codexの設計レビュー）。
//
//   scope … 今回その表の**全件を走査し終えたか**
//     'all'     … 全件を見て送った（15分ごとの同期・日次の完全同期・10分の枠同期）
//     'partial' … 一部だけ（予約直後の1人ぶん・1トレーナーぶん・時間切れの続き）
//
//   deleteStale … 含まれなかった行を**消してよいか**（日次の完全同期だけ）
//
//   ★この2つは別物である。
//     以前は full ひとつで両方を表しており、「全件を送っているのに full=false」
//     （15分ごとの同期）と「1人ぶんだけで full=false」が区別できなかった。
//     そのため Worker 側で全体の同期時刻を押す条件を作れず、
//     1人が予約するたびに予約一覧全体が「たったいま同期した」ことになっていた。
//
//   ★既定値を持たせない。書き忘れたら**例外で止める。**
//     既定を 'partial' にすると、新しい呼び出しを足したときに書き忘れても
//     黙って「同期時刻を押さない」状態になり、遅くなった理由が分からなくなる。
//     安全に失敗することと、黙って劣化することは別である。
function _edgePushRows(kind, rows, batchId, opts) {
  var _o = opts || {};
  var scope = _o.scope;
  if (scope !== 'all' && scope !== 'partial') {
    throw new Error('_edgePushRows: scope は "all"（全件を走査した）か "partial"（一部だけ）を必ず指定してください。kind=' + kind);
  }
  var full = !!_o.deleteStale;
  if (full && scope !== 'all') {
    throw new Error('_edgePushRows: 含まれない行を消してよいのは全件を走査したときだけです。kind=' + kind);
  }
  // ★0件のときに「本当に0件だ」と名乗るか（2026-10-03・Codexの再判定）。
  //   受け取る側は、元データが読めなかった事故を疑って**0件の完全同期では消さない**。
  //   そのため最後の1件を消したとき、次の同期が0件になり、D1に残り続けていた。
  //   「読めなかった」と「本当に0件」を送る側で区別できる表だけ、これを立てる。
  //   （固定枠は _edgeRecurring が読めないとき null を返して送信ごと中止する）
  var allowEmpty = !!_o.allowEmpty;
  if (allowEmpty && !full) {
    throw new Error('_edgePushRows: allowEmpty は消す指定とあわせてのみ使えます。kind=' + kind);
  }

  var sent = 0, wrote = 0, skip = 0, i;
  // 元データが読めなかった（null）ときは、何も送らない。
  //   空配列を final 付きで送ると、取り込み側が全行を消してしまう。
  if (rows == null) throw new Error(kind + ' の元データが読めませんでした（送信を中止）');
  rows = _edgeDedupe(kind, rows);
  //   ★書き込みの通し番号は本文に**明示的に**載せる（任意の opts は転送しない作り・関門①の指摘）。home だけ
  var dirtySeq = ((kind === 'home' || kind === 'reservations') && typeof _o.dirtySeq === 'number' && _o.dirtySeq > 0) ? _o.dirtySeq : null;
  //   予約一覧は会員を本文で示す（Worker が全行の会員一致と、0件でも印を立てる相手を確かめる）
  var dirtyCustomer = (dirtySeq != null && kind === 'reservations') ? String(_o.customerId || '') : '';
  if (dirtySeq != null && kind === 'reservations' && !dirtyCustomer) dirtySeq = null;
  //   ★写しが含む番号（設計45・I79）。台帳を読む前に読んだ通し番号。home は毎回の batch に、
  //     reservations は最後の batch にだけ載せる（途中の batch で載せると、まだ送っていない行の会員を開いてしまう）。
  //     全体の予約一覧は coveredCustomers（その回に走査した会員）も最後の batch に載せる。一部の送信は customerId の会員
  var coversSeq = ((kind === 'home' || kind === 'reservations') && typeof _o.coversSeq === 'number' && _o.coversSeq > 0
                   && Math.floor(_o.coversSeq) === _o.coversSeq) ? _o.coversSeq : null;
  var coversCustomer = (coversSeq != null && kind === 'reservations' && scope === 'partial') ? String(_o.customerId || '') : '';
  var covered = (coversSeq != null && kind === 'reservations' && scope === 'all'
                 && Object.prototype.toString.call(_o.coveredCustomers) === '[object Array]') ? _o.coveredCustomers : null;
  if (!rows.length) {
    _edgePost({ kind: kind, batchId: batchId, rows: [], final: true, deleteStale: full, scope: scope, allowEmpty: allowEmpty });
    return '0件';
  }
  for (i = 0; i < rows.length; i += EDGE.CHUNK) {
    var chunk = rows.slice(i, i + EDGE.CHUNK);
    var last = (i + EDGE.CHUNK) >= rows.length;
    var _body = { kind: kind, batchId: batchId, rows: chunk, final: last, deleteStale: full, scope: scope };
    if (dirtySeq != null) { _body.dirtySeq = dirtySeq; if (dirtyCustomer) _body.customerId = dirtyCustomer; }
    if (coversSeq != null && (kind === 'home' || last)) {
      if (kind === 'home') _body.coversSeq = coversSeq;
      else if (scope === 'partial' && coversCustomer) { _body.coversSeq = coversSeq; _body.customerId = coversCustomer; }
      else if (scope === 'all' && covered) { _body.coversSeq = coversSeq; _body.coveredCustomers = covered; }
    }
    var res = _edgePost(_body);
    sent += chunk.length;
    wrote += Number((res && res.written) || 0);
    skip  += Number((res && res.skipped) || 0);
  }
  // 「送った件数」ではなく「実際に書いた件数」を出す。
  //   変わっていない行を書き直していないか、ここで分かるようにする。
  return sent + '件中' + wrote + '件を書込' + (skip ? '（' + skip + '件は変更なし）' : '');
}

// ============================================================
// それぞれの材料を作る
// ============================================================

// トレーナーの読み（かな）の列（設計39 の続き・2026-11-12）。カルテの AI 振り分けで、送る前に読みも伏せるため
//   ★列の位置を決め打ちしない：A〜F は TR_COL で決まっているが、G 以降に何があるかはコードから分からない。
//     1行目の見出しが「kana」（前後の空白・大文字小文字を無視）の列だけを読む。A〜F は見出しが kana でも使わない。
//     見つからなければ -1＝全員の kana は空文字（伏せられない＝今と同じ動き）
function _edgeTrainerKanaCol(header) {
  var h = header || [];
  for (var i = TR_COL.NAME_EN; i < h.length; i++) {
    if (String(h[i] == null ? '' : h[i]).trim().toLowerCase() === 'kana') return i;
  }
  return -1;
}
//   ★会員の読み（設計71・_edgeCustomers と getTrainerReservations の customers）も同じ規則でこの関数を通す。
//   ★かな（ひらがな・カタカナ・長音・中黒）と空白だけ・1〜40字だけ送る。それ以外は空文字＝伏せない（今と同じ）。
//     伏せる処理は単語の境目なしに全文を置き換えるので、数字・英字・メモが入ると文字起こしの数字（照合の根拠）まで消える（関門② 高2）
function _edgeTrainerKana(v) {
  var s = String(v == null ? '' : v);
  try { s = s.normalize('NFKC'); } catch (e) {}
  s = s.trim();
  if (s.length < 1 || s.length > 40) return '';
  return /^[ぁ-ゖァ-ヺー・ 　]+$/.test(s) && /[ぁ-ゖァ-ヺ]/.test(s) ? s : '';
}

function _edgeTrainers() {
  var out = [];
  var sh = _lbSheet(LINE_BOOKING.TRAINER_SHEET);
  var byId = {};
  if (sh && sh.getLastRow() >= 2) {
    var width = Math.max(TR_COL.NAME_EN, sh.getLastColumn());
    var kc = _edgeTrainerKanaCol(sh.getRange(1, 1, 1, width).getValues()[0]);
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, width).getValues();
    for (var i = 0; i < v.length; i++) {
      var id = String(v[i][TR_COL.TRAINER_ID - 1] || '');
      if (!id) continue;
      byId[id] = {
        trainer_id: id,
        name: String(v[i][TR_COL.NAME - 1] || ''),
        name_en: String(v[i][TR_COL.NAME_EN - 1] || ''),
        calendar_id: '',
        line_user_id: _edgeIdOrNull(v[i][TR_COL.LINE_USER_ID - 1]),
        role: String(v[i][TR_COL.ROLE - 1] || 'trainer'),
        active: _lbTruthy(v[i][TR_COL.ACTIVE - 1]) ? 1 : 0,
        hidden: 0,
        kana: kc >= 0 ? _edgeTrainerKana(v[i][kc]) : ''
      };
    }
  }
  // カレンダー定義側にしか無いトレーナー（hidden含む）も名簿に載せる
  var list = (CALENDAR_IDS && CALENDAR_IDS.TRAINERS) || [];
  for (var j = 0; j < list.length; j++) {
    var t = list[j], tid = String(t.id || '');
    if (!tid) continue;
    if (!byId[tid]) byId[tid] = { trainer_id: tid, name: String(t.name || ''), name_en: '', line_user_id: '', role: 'trainer', active: 1, kana: '' };
    byId[tid].calendar_id = String(t.calendarId || t.email || '');
    byId[tid].hidden = t.hidden ? 1 : 0;
  }
  for (var k in byId) out.push(byId[k]);
  return out;
}

function _edgeCustomers() {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  // ★シートが取れないのは「0件」ではなく「読めなかった」。空配列を返すと、
  //   取り込み側が「全員いなくなった」と解釈して消してしまう。
  if (!sh) return null;
  if (sh.getLastRow() < 2) return null;
  var last = sh.getLastRow();
  var v = sh.getRange(2, 1, last - 1, Math.max(MAP_COL.NOTE || 14, sh.getLastColumn())).getValues();
  var out = [], now = Date.now();
  // ★LINE ID を送るのは照合済み（AUTH_STATE === 'verified'）の行だけ（2026-11-06・設計35 改訂1-6）。
  //   Worker の resolveRole は customers.line_user_id だけで customer と決める（auth_state を見ない）。
  //   pending／rejected／merged の行の LINE ID を送ると、未承認の人が D1 で会員になる。
  //   GAS の getMemberStatus は verified でなければ未登録として答えるので、それに揃える。
  //   ★行そのもの（customer_id）は今までどおり送る。予約・残数・リマインドは customer_id で動く。
  //   ★同じ LINE ID の verified 行が2つあるときは、GAS の getCustomerByLine と同じく
  //     シートで先の行だけに付ける（D1 の UNIQUE(line_user_id) を破って押し出し全体が落ちないように）。
  var lineFor = _edgeVerifiedLineByRow(v);
  //   ★読み（設計71）：名簿の見出し kana の列（R 以降）だけ。値の規則はトレーナーの読みと同じ（_edgeTrainerKana）。列が無い・かな以外＝空文字
  var kc = _lbCustKanaCol(sh.getRange(1, 1, 1, v.length ? v[0].length : 1).getValues()[0]);
  for (var i = 0; i < v.length; i++) {
    var cid = String(v[i][MAP_COL.CUSTOMER_ID - 1] || '');
    if (!cid) continue;
    var linked = v[i][MAP_COL.LINKED_AT - 1];
    var created = (linked instanceof Date) ? linked.getTime() : now;
    out.push({
      customer_id: cid,
      name: String(v[i][MAP_COL.NAME - 1] || ''),
      kana: kc >= 0 ? _edgeTrainerKana(v[i][kc]) : '',
      phone: String(v[i][MAP_COL.PHONE - 1] || ''),
      email: '',
      birthday: '',
      line_user_id: lineFor[i] || null,
      default_trainer_id: _edgeIdOrNull(v[i][MAP_COL.TRAINER_ID - 1]),
      contract_status: String(v[i][MAP_COL.CONTRACT_STAT - 1] || ''),
      contract_type: String(v[i][MAP_COL.CONTRACT_TYPE - 1] || ''),
      lang: '',
      goal: '',
      note: '',
      created_at: created,
      // ★ここに「いまの時刻」を入れてはいけない。中身が同じでも毎回違う行になり、
      //   変更の有無を見比べられなくなる（顧客39件が毎回書き直されていた）。
      //   写し元に更新時刻が無いので、登録日時をそのまま使う。
      updated_at: created
    });
  }
  return out;
}

// 顧客の行を「LINE ID を外す行（null）が先」に並べ替えた写しを返す（押し出し専用）。
//   Worker は行の順に1つの batch で upsert する。D1 にまだ古い LINE ID が残る行より先に、
//   同じ ID を持つ別の行を書くと UNIQUE で batch 全体が落ちる。外す側を先に書けば、その ID が空いてから付く。
//   ★_edgeCustomers 自体の順は変えない。残数の押し出しは名簿の順の番号（EDGE_HOME_CURSOR）で続きから回るため、
//     照合状態で順が動くと、時間切れの続きで会員を飛ばす。
function _edgeCustomersForPush(customers) {
  if (customers == null) return customers;
  var nulls = [], withLine = [];
  for (var k = 0; k < customers.length; k++) (customers[k].line_user_id ? withLine : nulls).push(customers[k]);
  return nulls.concat(withLine);
}

// 行ごとに「送ってよい LINE ID」を返す（送らない行は null）。
//   verified の行だけ。同じ ID の verified 行が複数あれば、シートで先の行だけ（getCustomerByLine と同じ選び方）。
function _edgeVerifiedLineByRow(v) {
  var res = [], taken = {};
  for (var i = 0; i < v.length; i++) {
    res.push(null);
    if (!String(v[i][MAP_COL.CUSTOMER_ID - 1] || '')) continue;
    if (String(v[i][MAP_COL.AUTH_STATE - 1]) !== 'verified') continue;
    var lid = _edgeIdOrNull(v[i][MAP_COL.LINE_USER_ID - 1]);
    if (!lid || taken[lid]) continue;
    taken[lid] = 1;
    res[i] = lid;
  }
  return res;
}

// 会員の LINE ID の照合状態を数える（読み取りだけ・2026-11-06・設計35 改訂1-6 の①④）。
//   ★件数だけを返す。氏名・customer_id・LINE ID は返さない・ログにも出さない。
//   作業依頼では remaining の args.authAudit で読む（新しい op を足さない＝許可一覧の変更が要らない）。
//   返す値：
//     unverifiedWithLine  … verified でなく LINE ID がある行（反映後は D1 で null になる＝guest になる）
//     verifiedWithLine    … verified で LINE ID がある行
//     dupLineIds          … 同じ LINE ID が2行以上にある ID の数
//     dupVerifiedLineIds  … そのうち verified の行が2行以上ある ID の数（先の行だけ送る）
//     sentLine            … 押し出しで LINE ID を付けて送る行（＝ _edgeCustomers と同じ判定）
//   読めなければ null（0件と言わない）。
function _edgeAuthAudit() {
  var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
  if (!sh) return null;
  if (sh.getLastRow() < 2) return null;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(MAP_COL.NOTE || 14, sh.getLastColumn())).getValues();
  var r = { rows: 0, unverifiedWithLine: 0, verifiedWithLine: 0, dupLineIds: 0, dupVerifiedLineIds: 0, sentLine: 0 };
  var cnt = {}, vcnt = {};
  for (var i = 0; i < v.length; i++) {
    if (!String(v[i][MAP_COL.CUSTOMER_ID - 1] || '')) continue;
    r.rows++;
    var lid = _edgeIdOrNull(v[i][MAP_COL.LINE_USER_ID - 1]);
    if (!lid) continue;
    cnt[lid] = (cnt[lid] || 0) + 1;
    if (String(v[i][MAP_COL.AUTH_STATE - 1]) === 'verified') { r.verifiedWithLine++; vcnt[lid] = (vcnt[lid] || 0) + 1; }
    else r.unverifiedWithLine++;
  }
  for (var a in cnt) if (cnt[a] > 1) r.dupLineIds++;
  for (var b in vcnt) if (vcnt[b] > 1) r.dupVerifiedLineIds++;
  var lf = _edgeVerifiedLineByRow(v);
  for (var j = 0; j < lf.length; j++) if (lf[j]) r.sentLine++;
  return r;
}
function _edgeAuthAuditText() {
  var r = _edgeAuthAudit();
  if (!r) return '[edge ' + LB_EDGE_BUILD + '] 名簿が読めません（数えていません）';
  return '[edge ' + LB_EDGE_BUILD + '] 会員の行 ' + r.rows
    + ' ／ verified でなく LINE ID あり ' + r.unverifiedWithLine
    + ' ／ verified で LINE ID あり ' + r.verifiedWithLine
    + ' ／ 同じ LINE ID が複数行 ' + r.dupLineIds + '件（うち verified が複数 ' + r.dupVerifiedLineIds + '件）'
    + ' ／ LINE ID を付けて送る行 ' + r.sentLine;
}

function _edgeReservations() {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return null;                     // 読めなかった（0件ではない）
  if (sh.getLastRow() < 2) return null;
  var lastCol = Math.max(16, sh.getLastColumn());   // 設計92：16列目 session_min まで読む
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, lastCol).getValues();
  // 会員の「これまでの記録」は全件表示されるため、過去も広く写す。
  //   60日で切ると、会員の画面から過去の記録が消えてしまう。
  var lo = Date.now() - 730 * 86400000, hi = Date.now() + 180 * 86400000;
  var mins = (SETTINGS && SETTINGS.SESSION_MINUTES) || 60;
  var out = [];
  for (var i = 0; i < v.length; i++) {
    var r = v[i];
    // ★状態はそのまま写す。画面に出すのは 'booked'（＝confirmed）だけ。
    //   当日キャンセルは残数を戻さないため 'consumed' のまま残る（cancelled にならない）。
    //   ここを「消化計上用の条件」（confirmed か consumed）で写すと、
    //   当日キャンセルした予約が「予約あり」として復活する（2026-09-28 実際に起きた）。
    var st = String(r[6] || '');
    var status = (st === 'confirmed') ? 'booked'
               : (st === 'consumed')  ? 'consumed'
               : (st === 'cancelled') ? 'cancelled'
               : (st === 'changed')   ? 'changed' : '';
    if (!status) continue;
    var dt = _lbParseResvDate(r[0]);
    if (!dt || isNaN(dt.getTime())) continue;
    var startAt = dt.getTime();
    if (startAt < lo || startAt > hi) continue;
    // ★識別子は「備考欄のresId」を使う。session_id を優先してはいけない。
    //   GASのキャンセル・変更・振替はすべて備考欄（8列目）で予約行を探すため、
    //   画面がWorkerから受け取ったIDでキャンセルを頼むと、行が見つからず
    //   サーバーエラーになる（2026-09-28 実際に起きた）。
    //   session_id は行が見つからないときの最後の手段としてだけ使う。
    var rid = String(r[8] == null ? '' : r[8]).split('|')[0].replace(/^\s+|\s+$/g, '');
    var sid = String(r[11] == null ? '' : r[11]).replace(/^\s+|\s+$/g, '');
    var id = rid || sid;
    if (!id) continue;
    var bt = String(r[13] == null ? '' : r[13]);
    var kind = (bt.indexOf('体験') >= 0) ? 'trial' : (String(r[9]) === 'transfer' ? 'transfer' : 'normal');
    //   設計92：長さは台帳の16列目（空欄＝今と同じ：体験90・他60）。30/60/90 以外は end_at を作れない＝送らずに数える（I-LIGHT3）
    var _len = (typeof _lbResvLenCounted === 'function') ? _lbResvLenCounted(r, 'push') : 60;
    if (_len === null) continue;
    var _blank = (r[15] === '' || r[15] == null || String(r[15]).replace(/\s/g, '') === '');
    var dur = _blank ? ((kind === 'trial') ? ((SETTINGS && SETTINGS.TRIAL_SESSION_MINUTES) || mins) : mins) : _len;
    out.push({
      reservation_id: id,
      customer_id: _edgeIdOrNull(r[2]),
      customer_name: String(r[1] || ''),
      trainer_id: _edgeIdOrNull(r[4]) || 'unknown',
      start_at: startAt,
      end_at: startAt + dur * 60000,
      kind: kind,
      book_type: bt,                       // 台帳の「種別」そのまま（画面のラベル表示に使う）
      attendee_count: (r[14] === '' || r[14] == null) ? 1 : Number(r[14]),
      status: status,
      calendar_event_id: null,
      channel: String(r[9] || 'line'),
      created_by: null,
      created_at: startAt
    });
  }
  return out;
}

// ★固定枠は**行ごと削除される**（deleteRecurringPattern が deleteRow する）。
//   状態（active）では消えたことを表せないので、15分ごとの全件同期で
//   「含まれなかった行＝消えた行」として落とす（下の deleteStale: true）。
//   そのため「読めなかった」と「本当に0件」を区別する必要がある。
//   読めなかったときに [] を返すと、全件を消してしまう。
function _edgeRecurring() {
  //   ★シートを作らない版を使う。_lbRecurSheet は無ければ新規作成するため、
  //     元シートが誤って消えたときに空シートが生まれ、「本当に0件」として
  //     D1の固定枠を全部消してしまう（2026-10-03・Codexの4回目の判定）。
  var sh = _lbRecurSheetReadOnly();
  if (!sh) return null;                     // 無い／読めなかった（0件ではない）＝送らない
  if (sh.getLastRow() < 2) return [];       // 本当に1件も無い
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 10).getValues();
  var out = [];
  for (var i = 0; i < v.length; i++) {
    var pid = String(v[i][RP_COL.PATTERN_ID - 1] || '');
    if (!pid) continue;
    if (!_lbTruthy(v[i][RP_COL.ACTIVE - 1])) continue;
    var ca = v[i][RP_COL.CREATED_AT - 1];
    out.push({
      pattern_id: pid,
      customer_id: _edgeIdOrNull(v[i][RP_COL.CUSTOMER_ID - 1]),
      trainer_id: _edgeIdOrNull(v[i][RP_COL.TRAINER_ID - 1]),
      weekday: Number(v[i][RP_COL.WEEKDAY - 1]),
      time: _lbRecurTime(v[i][RP_COL.TIME - 1]),
      active: 1,
      created_at: (ca instanceof Date) ? ca.getTime() : Date.now()
    });
  }
  return out;
}

// 残数の写し。計算そのもの（Allocate.js）はGASに置いたまま、結果だけをKVへ。
//   第2段階でD1が契約の真実になったら、この計算をWorkerへ移す。
function _edgeMonthKey(d) {
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
}

//   振替権を**1回のシート読みで全員ぶん**作る（2026-10-09）。
//
//   ★なぜ写しに入れるのか
//     transferCredits は顧客の画面に出る（ホームの「振替 N回」＋
//     予約画面の「①通常／②振替」の分岐）。ところがGASは memberStatus の
//     **home の外**に置き、Workerは **home の中**を読んでいた（compat.js:89）。
//     ＝Worker経由では**常に { available: 0 }**。
//     振替権を持つ会員が、振替で予約できない状態だった。
//
//   ★1回だけ読む。_lbTransferCreditsFor は会員ごとにシート全体を読むので、
//     40名ぶん呼ぶと40回の全行読みになる（_edgeHomeRows は既に42秒かかっている）。
//
//   ★★読めなかったら押し出しを**止める**（2026-10-09・関門③の2周目）。
//     最初は「失敗しても止めない（0に見えるだけ）」と書いたが、**それは退行だった。**
//     振替権を写しに入れたあとは、読めないときに 0 を書くと
//     **正しい写しを「振替0回」で上書きする**＝振替で予約できなくなる。
//     「不明」を「0件」に変換して押し出してはいけない。
//     押し出さなければ前の正しい写しが残る（keepStale なので消えない）。
//     残数の写しは古くなるが、40分の安全弁で画面がGASへ落ちる＝遅いが正しい。
//   返り値 { ok, byCid }
function _edgeTransferCreditsAll() {
  var out = {};
  try {
    var sh = _lbSheet(LB_TCREDIT_SHEET);
    //   ★シートが無い／空は「振替権を持つ人がいない」＝正常。0でよい
    if (!sh) return { ok: true, byCid: out, empty: 'no_sheet' };
    if (sh.getLastRow() < 2) return { ok: true, byCid: out, empty: 'no_rows' };
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
    var byCid = {};
    for (var i = 0; i < v.length; i++) {
      var cid = String(v[i][0] == null ? '' : v[i][0]).replace(/^\s+|\s+$/g, '');
      if (!cid) continue;
      var g = _lbParseResvDate(v[i][1]), e = _lbParseResvDate(v[i][2]);
      var u = v[i][3] ? _lbParseResvDate(v[i][3]) : null;
      (byCid[cid] = byCid[cid] || []).push({
        grantedMs: g ? g.getTime() : 0, expiresMs: e ? e.getTime() : 0,
        usedMs: u ? u.getTime() : 0, rowIndex: i + 2
      });
    }
    var now = Date.now();
    for (var c in byCid) {
      if (!byCid.hasOwnProperty(c)) continue;
      var st = _lbTransferCreditState(byCid[c], now);
      out[c] = {
        available: st.available, nextExpiryMs: st.nextExpiryMs || null,
        //   ★ラベルは日本語で固定。写しは1つなので言語ごとに作れない。
        //     英語の会員には日本語の日付が出る（振替が0に見えるより軽い）。
        nextExpireLabel: st.nextExpiryMs ? _lbFmtDateShort(new Date(st.nextExpiryMs), null) : ''
      };
    }
  } catch (e) {
    //   ★0 を返さない。読めなかったことを呼ぶ側へ伝える
    Logger.log('⚠️ 振替権が読めませんでした（残数の写しを押し出しません）: ' + (e && e.message));
    return { ok: false, byCid: {}, error: String((e && e.message) || e) };
  }
  return { ok: true, byCid: out };
}

function _edgeHomeRows(customerIds, deadlineMs) {
  var rows = [];
  var now = new Date();
  // 25日以降は翌月の枠が開く。「今日の残数」だけでは、翌月の予約に答えられない
  //   （9月の残数と10月の残数は別物）。今月分と翌月分の2つを持たせる。
  var nextMid = new Date(now.getFullYear(), now.getMonth() + 1, 15, 12, 0, 0);
  var curKey = _edgeMonthKey(now), nextKey = _edgeMonthKey(nextMid);
  //   ★振替権は1回だけ読む（顧客の画面に出る値・compat が home から読む）
  //   ★読めなければ**押し出さない**。0 で上書きすると振替で予約できなくなる
  var _tc = _edgeTransferCreditsAll();
  if (!_tc.ok) {
    Logger.log('⚠️ 残数の写しを押し出しません（振替権が読めないため）: ' + (_tc.error || ''));
    return [];   // 前の正しい写しを残す（keepStale なので消えない）
  }
  var tcAll = _tc.byCid;

  for (var i = 0; i < customerIds.length; i++) {
    // GASは1回の実行が6分で止められる。全員分を作りきれなくても、
    // そこまでを送って残りは次回に回す（残数は会員ごとに独立しているので部分更新でよい）。
    if (deadlineMs && Date.now() > deadlineMs) break;
    var cid = customerIds[i].id, name = customerIds[i].name;
    var cur = null, nxt = null;
    try { cur = _lbBuildHome(cid, name); } catch (e) { cur = null; }
    if (!cur) continue;
    try { nxt = _lbBuildHome(cid, name, null, nextMid.getTime()); } catch (e) { nxt = null; }
    rows.push({
      customer_id: cid,
      payload: JSON.stringify({ currentMonth: curKey, nextMonth: nextKey, current: cur, next: nxt,
                                //   ★振替権（顧客の画面に出る。写しに無いと常に0になる）
                                transferCredits: tcAll[cid] || { available: 0, nextExpiryMs: null, nextExpireLabel: '' } }),
      computed_at: Date.now()
    });
  }
  return rows;
}

// InBody・体重の記録。トレーナーが顧客を開いたときに出す（現在 maInBodyCard が3.5秒かかっている）。
function _edgeBodyRows() {
  var ss;
  try { ss = maOpenSs_(); } catch (e) { return []; }
  var sh = ss && ss.getSheetByName('body_log');
  if (!sh || sh.getLastRow() < 2) return [];
  var lastRow = sh.getLastRow();
  var from = Math.max(2, lastRow - 4000);          // 直近4000行だけ見る（既存の読み方に合わせる）
  var v = sh.getRange(from, 1, lastRow - from + 1, 11).getValues();
  var out = [];
  for (var i = 0; i < v.length; i++) {
    var cid = _edgeIdOrNull(v[i][0]);
    if (!cid) continue;
    var d = v[i][1];
    var ms = (d instanceof Date) ? d.getTime() : new Date(String(d)).getTime();
    if (!ms || isNaN(ms)) continue;
    out.push({
      // 同じ人・同じ日でも、測定元が違えば別の記録（体組成計とInBodyの両方がありうる）。
      //   測定元を入れないと互いを上書きし合い、押し出しのたびに内容が入れ替わる。
      record_id: cid + '_' + ms + '_' + String(v[i][7] || '-').replace(/[^A-Za-z0-9_-]/g, ''),
      customer_id: cid,
      measured_at: ms,
      weight_kg: Number(v[i][2]) || null,
      body_fat_pct: Number(v[i][3]) || null,
      muscle_kg: Number(v[i][4]) || null,
      note: String(v[i][7] || ''),                 // 測定元（inbody / scale）
      created_at: ms
    });
  }
  return out;
}

// 空き枠の写し。枠の作り方（吸着方式）はGASのまま、出来上がりをKVへ。
function _edgeSlotRows(builtAtOverride, builtSlots, readStartAtOpt) {
  var entries = [];
  var list = (CALENDAR_IDS && CALENDAR_IDS.TRAINERS) || [];

  //   ★ここでは枠を作り直さない（2026-10-11・関門②の指摘で直した）。
  //
  //     一度は「押し出す前に作り直す」をここに書いた。だが**ここは共有ロックの中**である。
  //     buildAndCacheSlots は施設と全トレーナーのカレンダーを読み、キャッシュを書き、
  //     公開シートまで書き直す。重い。これをロックの中で回すと、
  //     15分ごとの押し出しと4時の完全同期が**5秒で諦めて見送る**。
  //     ＝「枠が負ける」問題を「ほかが枠に負ける」問題に反転させていた。
  //
  //     作り直すのは呼ぶ側（pushToEdgeSlots）が**ロックを取る前に**行う。
  //     ここはキャッシュを読むだけに戻す。15分同期・完全同期からも呼ばれるので、
  //     それらが無条件に作り直してしまうのも防げる。
  //
  //   builtAtOverride ＝ 呼ぶ側が「自分が作り直した時刻」を渡す。
  //     渡されなければ記録（LB_SLOTS_BUILT_AT）を読む。
  //     ★自分で作り直していない経路（15分同期・完全同期）では、
  //       別の実行が作った時刻になる。それが事実なので隠さない。
  var builtAt = 0;
  if (builtAtOverride != null && Number(builtAtOverride) > 0) {
    builtAt = Number(builtAtOverride);
  } else {
    try { builtAt = Number(_edgeProp(LB_SLOTS_BUILT_AT_PROP) || 0); } catch (e) { builtAt = 0; }
  }

  //   ★作りたての枠を渡されたら、それを使う（キャッシュを読み直さない）。
  //     読み直すと、保存に失敗していた場合や別の実行が上書きした場合に
  //     builtAt と中身がずれる。
  //   渡されなければ従来どおりキャッシュから読む（15分同期・完全同期の経路）。
  var fresh = (builtSlots && builtSlots.length != null) ? builtSlots : null;
  //   ★読み始めた時刻（設計43 B）は、作りたての枠を渡されたときだけ載せる。キャッシュから読む経路は載せない
  //     （いつ読み始めたか分からない＝Worker は書き込みの後の写しと確かめられない＝GAS へ落ちる）
  var readStartAt = (fresh && typeof readStartAtOpt === 'number' && readStartAtOpt > 0 && Math.floor(readStartAtOpt) === readStartAtOpt) ? readStartAtOpt : 0;
  var rules = {
    leadMinutes: (SETTINGS && SETTINGS.BOOKING_LEAD_MINUTES) || 180,
    morningUntilHour: (SETTINGS && SETTINGS.MORNING_UNTIL_HOUR) || 12,
    prevDeadlineHour: (SETTINGS && SETTINGS.MORNING_PREV_DEADLINE_HOUR) || 22
  };
  //   ★連続ルール（設計18 §3-4）の印を数える。変換の前（src）と後（slots）で別々に数え、
  //     全トレーナー分を通して見てからモードを決める（トレーナーごとに決めない）
  var cMark = { srcBool: 0, srcNone: 0, outBool: 0, outNone: 0 };
  //   ★設計92：ライトのスイッチが誰かに効くときだけ30分の組を別の鍵 slots30 で送る（.slots には混ぜない＝古い読み手には見えない）
  var _light = (typeof _lbLightAny === 'function') && _lbLightAny();
  for (var i = 0; i < list.length; i++) {
    var tid = String(list[i].id || '');
    if (!tid) continue;
    var slots = [];
    var slots30 = null;
    try {
      var src, src30 = null;
      if (fresh) {
        //   getCachedSlots のキャッシュ外れ時と同じ絞り方にする（ふるまいを変えない）。
        //     トレーナーで絞る → 締め切り済みを落とす
        src = _lbDropClosedSlots(fresh.filter(function (s0) {
          return String(s0.trainerId) === String(tid);
        }));
        if (_light && fresh.slots30) src30 = _lbDropClosedSlots(fresh.slots30.filter(function (s0) { return String(s0.trainerId) === String(tid); }));
      } else {
        var r = _lbTrainerSlotsAll(tid);   // ★絞らない全部の枠（顧客用に絞った枠を写しに入れない・設計18）
        src = (r && r.slots) || [];
        if (_light && r && Array.isArray(r.slots30)) src30 = r.slots30;
      }
      if (src30) {
        slots30 = [];
        for (var j3 = 0; j3 < src30.length; j3++) {
          var s3 = src30[j3], ms3 = s3.startISO ? new Date(s3.startISO).getTime() : NaN;
          if (!ms3 || isNaN(ms3)) continue;
          var row3 = { startMs: ms3, startISO: s3.startISO, endISO: s3.endISO, date: s3.date, dayOfWeek: s3.dayOfWeek, startTime: s3.startTime, endTime: s3.endTime,
                       trainerId: s3.trainerId, trainerName: s3.trainerName, trialOk: !!s3.trialOk };
          if (typeof s3.consecOk === 'boolean') row3.consecOk = s3.consecOk;
          slots30.push(row3);
        }
      }
      for (var j = 0; j < src.length; j++) {
        var s = src[j];
        var ms = s.startISO ? new Date(s.startISO).getTime() : NaN;
        if (!ms || isNaN(ms)) continue;
        // 画面がそのまま描けるよう、GASが作った項目をそのまま持たせる。
        // startMs は Worker 側で締め切り判定に使う（毎回パースしないで済む）。
        var row = {
          startMs: ms, startISO: s.startISO, endISO: s.endISO,
          date: s.date, dayOfWeek: s.dayOfWeek, startTime: s.startTime, endTime: s.endTime,
          trainerId: s.trainerId, trainerName: s.trainerName, trialOk: !!s.trialOk
        };
        if (typeof s.consecOk === 'boolean') { row.consecOk = s.consecOk; cMark.srcBool++; } else cMark.srcNone++;
        if (typeof row.consecOk === 'boolean') cMark.outBool++; else cMark.outNone++;
        slots.push(row);
      }
    } catch (e) {
      //   ★1人でも組み立てられなければ**送信ごと中止する**（2026-10-11・関門②の指摘）。
      //
      //     以前は continue で飛ばしていた。だが枠は
      //     「含まれない＝Google側から消えたトレーナー」として消す設定になった。
      //     飛ばすと、**変換に失敗しただけのトレーナーの枠がD1から消え、
      //     そのトレーナーは誰にも予約されなくなる。**
      //     消えたのか失敗したのかは区別できないので、区別できない側に倒れず止める。
      throw new Error('枠を組み立てられないトレーナーがいます（' + tid + '）: ' + (e && e.message));
    }
    //   ★builtAt＝カレンダーを読んだ時刻。computed_at（押し出した時刻）とは**別物**。
    //     これが無いと「反映されない」と言われたときに何分遅れているか答えられない。
    //     0 は「作り直した時刻が分からない」＝前のキャッシュを使った印（隠さない）。
    var pl = { trainerId: tid, slots: slots, rules: rules, builtAt: builtAt };
    if (readStartAt > 0) pl.readStartAt = readStartAt;   // 全トレーナーの行に同じ値
    if (slots30) pl.slots30 = slots30;
    entries.push({
      trainer_id: tid,
      _payload: pl,
      computed_at: Date.now(),
    });
  }
  //   ★写しのモードは「作った枠」と「いまのスイッチ」の表で決める（設計18 §3-4・関門①で7往復）。
  //     スイッチを読み直すだけだと、作ったあとに切り替えると枠とモードが食い違う。
  //     枠だけで決めると、変換で印が全部落ちたとき off に見えて禁止の枠を顧客に出す。
  var consec = _edgeConsecModeFor(cMark, (typeof _lbConsecMode === 'function') ? _lbConsecMode() : 'off');
  //   点検用の記録は**送れた後**に書く（_edgeSendSlots）。ここでは控えるだけ。
  //   ★組み立てた時点で書くと、送信が失敗し続けても「送った」ことになり見張りが黙る（関門②）
  _LB_SLOTS_CONSEC_BUILT = consec.mode;
  for (var k = 0; k < entries.length; k++) {
    entries[k]._payload.consec = consec;
    entries[k].payload = (typeof _edgeSlotsPayloadText === 'function') ? _edgeSlotsPayloadText(entries[k]._payload) : JSON.stringify(entries[k]._payload);
    delete entries[k]._payload;
  }
  return entries;
}

// 設計92 §6-1-1：1トレーナーぶんの payload を文字にする。大きすぎれば slots30 だけを落とし（slots30Omitted）、
//   slots は切り詰めない（切ると空きが黙って消える）。数は LB_LIGHT_STAT（slots:omitted・slots:too_big_base）
function _edgeSlotsPayloadText(pl, maxBytes) {
  var max = (typeof maxBytes === 'number' && maxBytes > 0) ? maxBytes : ((typeof LB_LIGHT !== 'undefined') ? LB_LIGHT.SLOTS30_MAX_BYTES : 512 * 1024);
  var s = JSON.stringify(pl);
  if (pl.slots30 && _lbUtf8Bytes(s) > max) {
    delete pl.slots30;
    pl.slots30Omitted = 'too_big';
    if (typeof _lbLightStatAdd === 'function') _lbLightStatAdd('slots:omitted');
    s = JSON.stringify(pl);
  }
  if (_lbUtf8Bytes(s) > max && typeof _lbLightStatAdd === 'function') _lbLightStatAdd('slots:too_big_base');
  return s;
}

var _LB_SLOTS_CONSEC_BUILT = '';   // この実行で組み立てた写しのモード（送れたら記録する）

// 写しの consec を決める（純粋）。送ってはいけない組み合わせは例外＝送信ごと中止（既存の作法）
//   cMark: 変換の前（srcBool/srcNone）と後（outBool/outNone）の印の数。switchMode: いまのスイッチ
function _edgeConsecModeFor(cMark, switchMode) {
  var total = cMark.srcBool + cMark.srcNone;
  if (total === 0) return { mode: (switchMode === 'on') ? 'on' : 'off', version: 1 };           // 0件：どちらでも見える枠は0件
  if (cMark.srcBool > 0 && cMark.srcNone > 0) throw new Error('連続ルールの印が混ざった枠は送らない（' + cMark.srcBool + '/' + total + '）');
  if (cMark.srcBool === total) {
    if (cMark.outBool !== total) throw new Error('連続ルールの印が変換で落ちた（' + cMark.outBool + '/' + total + '）。送らない');
    return { mode: 'on', version: 1 };                                                           // 作ったのは on の枠
  }
  if (switchMode === 'on') throw new Error('スイッチは on なのに印の無い枠。切り替え直後か取りこぼしか分からないので送らない');
  return { mode: 'off', version: 1 };                                                            // off/dry の枠（今の形）
}

// 押し出しの間だけ、シートの読み込みを1回で済ませる。
//
//   残数の計算は会員1人ごとに
//     ・顧客マスタ（電話番号を引くため）
//     ・顧客マスタ（登録月を引くため）
//     ・棚卸しシート（繰越の初期値を引くため）
//     ・予約シート
//   を丸ごと読み直している。39人×2ヶ月で200回を超える。
//
//   ここでは書き込みを一切しないので、1回読んだ内容を配り続けてよい。
//   ★ふるまいを変えないため、取り出し方（getRange→getValues）はそのまま真似る。
//     知らない操作は本物のシートへ素通しする。差し替えは finally で必ず戻す。
//   ★設計100：hold を渡すと hold.cache に読んだ中身を置く（送る直前の読み直しと比べるため）。
//     キャッシュに無いシートの読み・本物への素通しは _edgeLockedRead を通す＝残数の計算をロックの外で
//     しているとき（_EDGE_LCTX が保持していない）だけ、その読みの間ロックを取る。それ以外は今と同じ
function _edgeWithSheetCache(fn, hold) {
  var orig = (typeof _lbSheet === 'function') ? _lbSheet : null;
  if (!orig) return fn();
  var cache = {};
  if (hold) hold.cache = cache;
  var _lr = (typeof _edgeLockedRead === 'function') ? _edgeLockedRead : function (f) { return f(); };

  function fake(name) {
    var real = orig(name);
    if (!real) return real;
    if (!cache[name]) {
      cache[name] = _lr(function () {
        var lastRow = real.getLastRow(), lastCol = real.getLastColumn();
        var vals = (lastRow >= 1 && lastCol >= 1) ? real.getRange(1, 1, lastRow, lastCol).getValues() : [];
        return { lastRow: lastRow, lastCol: lastCol, vals: vals, real: real };
      });
    }
    var c = cache[name];

    // 知らない操作は本物のシートへ素通しする。
    //   ここで用意していないメソッド（getDataRange・createTextFinder など）が
    //   将来使われたとき、黙って失敗して残数だけ更新されない事故を防ぐ。
    function passThrough(target, real) {
      for (var k in real) {
        if (target[k] !== undefined) continue;
        if (typeof real[k] !== 'function') continue;
        (function (key) {
          target[key] = function () { return real[key].apply(real, arguments); };
        })(k);
      }
      return target;
    }

    var fakeRange = function (row, col, numRows, numCols) {
      var nr = (numRows == null) ? 1 : numRows;
      var nc = (numCols == null) ? 1 : numCols;
      var realRange = null;
      function real() {
        if (!realRange) realRange = c.real.getRange(row, col, numRows, numCols);
        return realRange;
      }
      var r = {
        getValues: function () {
          var out = [];
          for (var i = 0; i < nr; i++) {
            var src = c.vals[row - 1 + i] || [];
            var line = [];
            for (var j = 0; j < nc; j++) line.push(src[col - 1 + j]);
            out.push(line);
          }
          return out;
        },
        getValue: function () { var rr = c.vals[row - 1] || []; return rr[col - 1]; },
        getNumRows: function () { return nr; },
        getNumColumns: function () { return nc; },
        getRow: function () { return row; },
        getColumn: function () { return col; }
      };
      // 上記以外（getDisplayValues など）は本物へ回す
      return new Proxy(r, {
        get: function (t, k) {
          if (k in t) return t[k];
          var v = real()[k];
          return (typeof v === 'function') ? function () { var a = arguments, rr = real(); return _lr(function () { return v.apply(rr, a); }); } : v;
        }
      });
    };

    var fakeSheet = {
      getLastRow: function () { return c.lastRow; },
      getLastColumn: function () { return c.lastCol; },
      getName: function () { return name; },
      getRange: fakeRange,
      getDataRange: function () { return fakeRange(1, 1, c.lastRow, c.lastCol); }
    };
    return new Proxy(fakeSheet, {
      get: function (t, k) {
        if (k in t) return t[k];
        var v = c.real[k];
        return (typeof v === 'function') ? function () { var a = arguments; return _lr(function () { return v.apply(c.real, a); }); } : v;
      }
    });
  }

  try { _lbSheet = fake; return fn(); } finally { _lbSheet = orig; }
}

// 残数の計算は、会員1人ごとに予約シート全体を読み直している（39人×2ヶ月＝78回）。
// 押し出しの間だけ1回読んだ内容を使い回す。ここでは書き込みをしないので安全。
//   ※ この差し替えは finally で必ず戻す。GASは実行ごとに新しい場になるため、
//     仮に戻し損ねても次の実行には持ち越さない。
function _edgeWithResvCache(fn) {
  var orig = (typeof _lbResvSessions === 'function') ? _lbResvSessions : null;
  if (!orig) return fn();
  var vals;
  try {
    var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
    if (!sh) return fn();                       // 正本が無いときは元の挙動のまま（安全側）
    var last = sh.getLastRow();
    vals = (last < 2) ? [] : sh.getRange(2, 1, last - 1, Math.max(15, sh.getLastColumn())).getValues();
  } catch (e) { return fn(); }
  try {
    _lbResvSessions = function (customerId) {
      return _lbResvValsToSessions(vals, customerId, _lbParseResvDate);
    };
    return fn();
  } finally {
    _lbResvSessions = orig;
  }
}

// ============================================================
// 残数計算のための「入力の写し」
//
//   ★列に変換しない。契約シートの行と予約台帳の行を、そのまま写す。
//     変換すると意味がずれる余地ができる（終了日の空欄・繰越率の列なし・pack_idの有無）。
//     GASとWorkerで同じ関数に同じ形を渡せば、出力は必ず一致する。
//
//   ★顧客の紐付けはここ（GAS側）で済ませる。いまは氏名＋電話で照合しており、
//     その手順をWorkerへ移すのは危険なため。紐付けられない行は取り込まず、
//     同期を失敗させる（黙って落とさない）。
// ============================================================

// 設計116：契約（請求ブック）を段の頭で1回だけ読み、fn の間だけ全員に配る（_lbContractRowsAll が使う）。
//   読めなければ立てない＝今と同じ経路（会員ごとの読み・読めなければ _edgeCalcContracts が null で送信を中止）。
//   ★元の値に必ず戻す（残数の押し出し _edgePushHome が自分の読みを立てている間に呼ばれても混ぜない）
function _edgeWithContractPreload(fn) {
  var prev = (typeof _LB_CONTRACT_PRELOAD !== 'undefined') ? _LB_CONTRACT_PRELOAD : null;
  var pre = null;
  try { pre = (typeof _lbContractPreloadRead === 'function') ? _lbContractPreloadRead() : null; } catch (e) { pre = null; }
  if (!pre || !pre.headers) return fn();
  _LB_CONTRACT_PRELOAD = pre;
  try { return fn(); } finally { _LB_CONTRACT_PRELOAD = prev; }
}

// 契約シートの行を、顧客ごとに解決して写す
function _edgeCalcContracts(customers) {
  if (customers == null) throw new Error('顧客の元データが読めませんでした');
  var headers, cols;
  var _pl = (typeof _LB_CONTRACT_PRELOAD !== 'undefined') ? _LB_CONTRACT_PRELOAD : null;
  if (_pl && _pl.headers) {
    //   設計116：段の頭で1回読んだ契約（_edgeWithContractPreload）。会員ごとの照合も同じ読みを使う
    headers = _pl.headers; cols = _pl.cols;
  } else {
    var sh = _lbContractSheet();
    if (!sh) return null;                              // 読めなかった（0件ではない）
    var last = sh.getLastRow(); if (last < 2) return null;
    var lastCol = sh.getLastColumn();
    headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    cols = _lbContractCols(headers);
  }
  if (cols.name < 0) throw new Error('契約シートに「お客様名」の列が見つかりません');

  var rows = [], meta = [], unresolved = 0;
  for (var c = 0; c < customers.length; c++) {
    var cid = customers[c].customer_id, name = customers[c].name;
    if (!cid || !name) continue;
    var hit;
    try { hit = _lbContractRowsAll(name, _lbPhoneByCustomerId(cid), false, cid); }
    catch (e) { throw new Error('契約の照合に失敗（*' + String(cid).slice(-4) + '）'); }   // ★ログに氏名を出さない（下4桁）
    if (hit && hit.migrationGap) { unresolved++; continue; }   // 同名の未採番行が残る＝紐付けられない
    for (var i = 0; i < (hit || []).length; i++) {
      var rr = hit[i];
      rows.push({
        row_key: cid + '#' + rr.idx,
        customer_id: cid,
        idx: rr.idx,
        row_json: JSON.stringify(rr.row),
        start_ms: (rr.start && !isNaN(rr.start.getTime())) ? rr.start.getTime() : null,
        end_ms:   (rr.end   && !isNaN(rr.end.getTime()))   ? rr.end.getTime()   : null
      });
    }
  }
  if (unresolved) throw new Error('契約を紐付けられない会員が ' + unresolved + '名います（同名の未採番行）。取り込みを中止しました');

  // 列の位置と見出しの構成も一緒に写す。見出しが変われば計算が変わるため。
  meta.push({ key: 'contract_cols', payload: JSON.stringify({ cols: cols, headers: headers.map(String) }) });
  _edgeCalcContracts._meta = meta;
  return rows;
}

// 予約台帳の行をそのまま写す
function _edgeCalcReservations() {
  var sh = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (!sh) return null;                     // シートが無い／読めない＝送らない
  //   ★ヘッダだけ（予約0件）は**正常**なので空配列を返す（2026-10-08・Codex関門②）。
  //     null にすると「読めなかった」と同じ扱いになり、二重書きが永遠に進まない。
  //     送り先は0件＋全件走査のとき削除を止める作りなので、全体同期も安全。
  var last = sh.getLastRow(); if (last < 2) return [];
  var v = sh.getRange(2, 1, last - 1, Math.max(15, sh.getLastColumn())).getValues();
  var out = [];
  for (var i = 0; i < v.length; i++) {
    var r = v[i];
    var st = String(r[6] || '');
    if (st !== 'confirmed' && st !== 'consumed') continue;   // 残数に関わるのはこの2つだけ
    var cid = _edgeIdOrNull(r[2]);
    if (!cid) continue;                                      // 未紐付けは残数に関係しない
    var sid = String(r[11] == null ? '' : r[11]).replace(/^\s+|\s+$/g, '');
    var rid = String(r[8] == null ? '' : r[8]).split('|')[0].replace(/^\s+|\s+$/g, '');
    var key = sid || rid || (cid + '#' + i);
    // 日付はGASが解釈したミリ秒に直してから渡す（文字列のままだと解釈が環境で変わる）
    var d = _lbParseResvDate(r[0]);
    var copy = r.slice();
    copy[0] = (d && !isNaN(d.getTime())) ? d.getTime() : null;
    out.push({ row_key: key, customer_id: cid, row_json: JSON.stringify(copy) });
  }
  return out;
}

// 棚卸し（繰越の初期値）。39名中31名がこれに依存している。
function _edgeOpening(customers) {
  if (customers == null) throw new Error('顧客の元データが読めませんでした');
  //   ★読めなかった会員を黙って抜かさない（設計30・Codex 関門②）。
  //     抜かしたまま scope:'all' で送ると、Worker は「全件届いた」と印を押し、
  //     その会員の古い棚卸しで D1 が答え続ける。1名でも読めなければ送らない＝印を進めない
  //     （D1 側は4つの印の回が割れて写しに倒れる）。棚卸しが無い会員（null）は正常。
  var out = [], failed = [];
  for (var i = 0; i < customers.length; i++) {
    var cid = customers[i].customer_id;
    if (!cid) continue;
    var op = null;
    try { op = _lbMemberOpeningWithFloor(cid); }
    catch (e) { failed.push('*' + String(cid).slice(-4)); continue; }
    if (!op) continue;
    out.push({ customer_id: cid, payload: JSON.stringify(op) });
  }
  if (failed.length) throw new Error('棚卸しを読めなかった会員が ' + failed.length + '名（' + failed.slice(0, 5).join('・') + '）。送信を中止しました');
  return out;
}

// ============================================================
// 押し出し本体
// ============================================================

function _edgePushHome(customers, batchId, t0, log, full) {
  if (customers == null) throw new Error('顧客の元データが読めませんでした（残数の押し出しを中止）');
  var all = [];
  for (var i = 0; i < customers.length; i++) {
    if (customers[i].contract_status === '退会') continue;
    all.push({ id: customers[i].customer_id, name: customers[i].name });
  }
  if (!all.length) return 0;

  // ★時間切れになったとき、次回は「続きから」始める。
  //   毎回先頭から始めると、後半の会員はいつまでも更新されない。
  var startAt = 0;
  try { startAt = Number(_edgeProp('EDGE_HOME_CURSOR') || 0) || 0; } catch (e) { startAt = 0; }
  if (startAt >= all.length || startAt < 0) startAt = 0;

  var ids = all.slice(startAt).concat(all.slice(0, startAt));   // 続きから一周する
  var deadline = t0 + EDGE.BUDGET_MS;
  var _cv = _edgeCoversSeqNow();   // ★設計45：台帳を読む前に読む
  //   ★設計100：世代（ロックの中で進める）。古い世代の送信は捨てる（押し出し同士の後着の巻き戻しを作らない）。
  //     スイッチがオフ・入れ子でも進める（オンの回と混ざっても巻き戻さない）。読めなければ比べない
  var gen = _edgeHomeGenNext();
  var ctx = _EDGE_LCTX;
  var split = !!(ctx && ctx.held && !ctx.lost);
  var hold = {}, rows, skipIds = null, tRead = Date.now();
  if (split) {
    //   ★設計100 段A：読み（4枚＋契約）はロックの中 → 計算はロックの外 → 取り直して読み直し・比べて・送る
    rows = _edgeWithSheetCache(function () {
      return _edgeWithResvCache(function () {
        _edgeHomePrewarm();
        var _pre = null;
        try { _pre = (typeof _lbContractPreloadRead === 'function') ? _lbContractPreloadRead() : null; } catch (eC) { _pre = null; }
        hold.contract = _pre;
        _edgeStepTally(ctx, 'home_read', Date.now() - tRead);
        //   ★契約が読めなければこの回は計算しない（ロックの外で契約を読み直す経路を作らない・関門② 高2）
        if (!_pre) return null;
        return _edgeUnlockedRun(function () {
          var prevPre = (typeof _LB_CONTRACT_PRELOAD !== 'undefined') ? _LB_CONTRACT_PRELOAD : null;
          _LB_CONTRACT_PRELOAD = _pre;
          try { return _edgeHomeRows(ids, deadline); } finally { _LB_CONTRACT_PRELOAD = prevPre; }
        });
      });
    }, hold);
    if (rows === null) { log.push('（残数：契約が読めず送りません）'); return 0; }
    if (ctx.lost) { log.push('（残数：ロックを取り直せず送りません）'); return 0; }
    var tSend = Date.now();
    if (gen != null && _edgeHomeGenStale(gen)) { ctx.ex.homeStale = (ctx.ex.homeStale || 0) + 1; log.push('（残数：新しい回が先に送ったので送りません）'); return 0; }
    //   ★計算の間に材料が変わった会員の行は送らない（I79 の印が届いたかに頼らない・関門① 高2）
    skipIds = _edgeHomeChanged(hold.cache);
    if (skipIds === null) { log.push('（残数：読み直しができず送りません）'); return 0; }
    //   ★契約（別のスプレッドシート）は会員ごとに分けられない＝計算の間に1行でも変わればこの回は送らない（関門② 高2）
    if (!_edgeContractSame(hold.contract)) { ctx.ex.homeContract = (ctx.ex.homeContract || 0) + 1; log.push('（残数：計算の間に契約が変わったので送りません）'); return 0; }
    var keep = [], dropped = 0;
    for (var k = 0; k < rows.length; k++) { if (skipIds[String(rows[k].customer_id)]) dropped++; else keep.push(rows[k]); }
    if (dropped) { ctx.ex.homeRaced = (ctx.ex.homeRaced || 0) + dropped; log.push('（残数：計算の間に変わった ' + dropped + '名は送りません）'); }
    var computed = rows.length;
    rows = keep;
    var r1 = _edgeHomeSend(rows, computed, all, startAt, batchId, full, _cv, gen, log);
    _edgeStepTally(ctx, 'home_send', Date.now() - tSend);
    return r1;
  }
  rows = _edgeWithSheetCache(function () {
    return _edgeWithResvCache(function () { return _edgeHomeRows(ids, deadline); });
  });
  return _edgeHomeSend(rows, rows.length, all, startAt, batchId, full, _cv, gen, log);
}

//   送る（カーソル・世代の記録を含む）。computed＝計算した人数（カーソルはこれで進める＝落とした会員は次の回か書き込み側が送る）
function _edgeHomeSend(rows, computed, all, startAt, batchId, full, _cv, gen, log) {
  var next = (startAt + computed) % all.length;
  try { PropertiesService.getScriptProperties().setProperty('EDGE_HOME_CURSOR', String(computed >= all.length ? 0 : next)); } catch (e) {}
  if (computed < all.length) {
    log.push('（残数は時間切れで ' + computed + '/' + all.length + ' 件。次回は ' + next + ' 番目から）');
  }
  // ★全員ぶん送れたときだけ 'all'。時間切れで途中までなら 'partial'（Codex指摘・2026-10-03）。
  //   「_pushToEdgeAllImpl から呼ばれた」ことは全件を見終えたことを意味しない。
  //   ★設計100：計算の間に変わった会員を落とした回も 'partial'（全員ぶんではない）
  var _done = (rows.length >= all.length);
  var out = _edgePushRows('home', rows, batchId,
    { scope: _done ? 'all' : 'partial', deleteStale: !!full && _done, coversSeq: _cv });
  if (gen != null) { try { PropertiesService.getScriptProperties().setProperty('EDGE_HOME_SENT_GEN', String(gen)); } catch (eG) {} }
  return out;
}

//   ★設計100：契約を読み直して、計算の前と同じか（ロックの中で呼ぶ）。読めない＝違う扱い
function _edgeContractSame(before) {
  try {
    var now = _lbContractPreloadRead();
    if (!before || !now) return false;
    var norm = function (o) { return JSON.stringify([o.cols, o.vals.map(function (r) { return r.map(function (x) { return (x instanceof Date) ? 'D' + x.getTime() : x; }); })]); };
    return norm(before) === norm(now);
  } catch (e) { return false; }
}

//   ★設計100：世代。読めない・壊れている＝null（比べない＝今と同じ経路）
function _edgeHomeGenNext() {
  try {
    var p = PropertiesService.getScriptProperties();
    var raw = p.getProperty('EDGE_HOME_GEN');
    var cur = raw == null || raw === '' ? 0 : Number(raw);
    if (!(isFinite(cur) && cur >= 0 && Math.floor(cur) === cur)) return null;
    p.setProperty('EDGE_HOME_GEN', String(cur + 1));
    return cur + 1;
  } catch (e) { return null; }
}
function _edgeHomeGenStale(gen) {
  try {
    var sent = Number(PropertiesService.getScriptProperties().getProperty('EDGE_HOME_SENT_GEN') || 0);
    return isFinite(sent) && sent > gen;
  } catch (e) { return false; }
}

//   残数の計算が読むシート（_lbBuildHome・_edgeTransferCreditsAll）。ロックの中でキャッシュへ読み込む
function _edgeHomeSheetList() {
  //   [シート名, 会員IDの列（0始まり）, 見出し行を飛ばすか]
  return [[LINE_BOOKING.RESV_SHEET, 2], [LINE_BOOKING.MAP_SHEET, MAP_COL.CUSTOMER_ID - 1], [LB_TCREDIT_SHEET, 0], [LB_MIGBAL_SHEET, 0]];
}
function _edgeHomePrewarm() {
  var list = _edgeHomeSheetList();
  for (var i = 0; i < list.length; i++) {
    var sh = _lbSheet(list[i][0]);   // ★_edgeWithSheetCache の中＝ここで全行がキャッシュに入る
    if (sh) sh.getLastRow();
  }
}
//   会員ごとの行の指紋（見出し行を除く）。{ 会員ID: 'JSON…' }
function _edgeHomeFp(vals, col) {
  var out = {};
  for (var i = 1; i < (vals || []).length; i++) {
    var cid = String(vals[i][col] == null ? '' : vals[i][col]).replace(/^\s+|\s+$/g, '');
    if (!cid) continue;
    var v = vals[i].map(function (x) { return (x instanceof Date) ? 'D' + x.getTime() : x; });
    out[cid] = (out[cid] ? out[cid] + '\n' : '') + JSON.stringify(v);
  }
  return out;
}
//   ★送る直前（ロックの中）：4枚を読み直し、手順1の中身と会員ごとに比べる。変わった会員の集合 { id: 1 } を返す。
//     読めない＝null（この回は送らない）。キャッシュに無かった（シートが無い）ものは「今も無い」ことを確かめる
function _edgeHomeChanged(cache) {
  try {
    var list = _edgeHomeSheetList(), changed = {};
    for (var i = 0; i < list.length; i++) {
      var name = list[i][0], col = list[i][1];
      var before = cache && cache[name];
      var sh = _lbSheet(name);
      if (!sh && !before) continue;
      if (!sh || !before) return null;   // 有る・無いが変わった＝比べられない
      var lr = sh.getLastRow(), lc = sh.getLastColumn();
      var now = (lr >= 1 && lc >= 1) ? sh.getRange(1, 1, lr, lc).getValues() : [];
      if (lc !== before.lastCol) return null;   // 列が変わった＝比べられない
      var a = _edgeHomeFp(before.vals, col), b = _edgeHomeFp(now, col), k;
      for (k in a) if (a.hasOwnProperty(k) && a[k] !== b[k]) changed[k] = 1;
      for (k in b) if (b.hasOwnProperty(k) && a[k] !== b[k]) changed[k] = 1;
    }
    return changed;
  } catch (e) { return null; }
}

// 契約や予約が変わった会員1人分だけを、その場で押し出す。
//   写しは15〜30分ごとに更新されるが、その間に予約すると残数がずれる。
//   予約・取消の直後にここを呼べば、その会員だけ即座に正しくなる。
//   ★成否を返す（2026-10-03）。画面は書き込みの直後、残数と枠をGASに直接聞く作りで、
//     その期間をここの結果で決める。失敗を黙って握りつぶすと、画面は
//     「写しが新しい」と信じて古い残数を出してしまう。
//   ★dirtySeq（2026-10-20・設計20）：書き込みの通し番号。渡すと、写しと同じ batch で D1 に
//     「この会員はこの番号まで書かれた」と記録する＝写しが新しくなった瞬間に D1 は自分が古いと知る。
//     edgeAfterWrite だけが渡す。正の整数でなければ載せない（定期の写しと同じ）
function pushToEdgeHomeFor(customerId, customerName, dirtySeq) {
  if (!_edgeEnabled()) return false;
  try {
    var _cv = _edgeCoversSeqNow();   // ★設計45：台帳を読む前に読む
    var rows = _edgeHomeRows([{ id: String(customerId), name: String(customerName || '') }], 0);
    if (!rows.length) return false;                 // 作れなかった＝写しは直っていない
    var _ds = (typeof dirtySeq === 'number' && dirtySeq > 0 && Math.floor(dirtySeq) === dirtySeq) ? dirtySeq : null;
    _edgePushRows('home', rows, Date.now(), { scope: 'partial', dirtySeq: _ds, coversSeq: _cv });
    return true;
  } catch (e) { Logger.log('[edge] 残数の即時更新に失敗: ' + (e && e.message)); return false; }
}

// ============================================================
// 書き込みの直後に、その会員ぶんだけ写しを直す（2026-09-29）
//
//   写しは残数30分・予約15分・枠10分ごとにしか更新されない。
//   その間に予約や取消をすると、写しは古いままになる。
//   画面側にも「書き込み後35分はGASに聞く」印があるが、これは
//   書き込みをした端末にしか付かない。
//   スマホで予約してPCで開いた人、トレーナーが代行で予約した顧客には
//   印が付かず、予約前の残数や予約前の空き枠が見えてしまう。
//   だから端末ではなくサーバー側で直す。
//
//   ★ここで失敗しても、予約そのものは成功している。
//     例外は決して外へ出さない（写しの都合で予約を落とさない）。
// ============================================================

// 写しを直す必要がある操作。読み取りは入れない。
var EDGE_AFTER_WRITE = {
  line_makeReservationLine: 1, line_makeReservationLineProxy: 1,
  line_makeRecurringReservation: 1, line_makeBatchReservation: 1,
  line_makeBatchReservationProxy: 1, line_makeTransferReservation: 1,
  line_cancelReservation: 1, line_changeReservation: 1, line_undoSameDayCancel: 1, line_ownerFreeCancel: 1, line_ownerFreeChange: 1,
  line_ownerFreeCancelAfter: 1,   // 設計115：開始後の無料取消（その会員の写しの作り直し・カレンダーの送り直し）
  line_makeAdminBooking: 1, line_makeBlock: 1, line_deleteAdminSlot: 1,
  line_addTicketRefill: 1, line_linkUnlinked: 1, line_selfRegister: 1,
  line_addRecurringPatternByTrainer: 1, line_deleteRecurringPattern: 1,
  line_reassignTrainer: 1   // 設計82：台帳の担当が変わる＝その会員の予約の写しを作り直す
};

function _edgeNameByCustomerId(customerId) {
  try {
    var sh = _lbSheet(LINE_BOOKING.MAP_SHEET);
    if (!sh || sh.getLastRow() < 2) return '';
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(MAP_COL.NAME, sh.getLastColumn())).getValues();
    for (var i = 0; i < v.length; i++) {
      if (String(v[i][MAP_COL.CUSTOMER_ID - 1] || '') === String(customerId)) {
        return String(v[i][MAP_COL.NAME - 1] || '');
      }
    }
  } catch (e) {}
  return '';
}

// その会員の予約だけを送り直す。含まれない行は消えない（削除は1日1回の完全同期だけ）。
//   ★dirtySeq（2026-10-22・設計21 §2-5）：書き込みの通し番号を予約一覧の送信にも載せる。
//     写しの送信が失敗しても、こちらが届けば D1 は自分が古いと知る。
//     ★予約が0件の会員でも、番号があれば必ず送る（rows:[]・会員は customerId で示す）。
//       以前は0件なら送らずに「成功」と答えていた＝チケット追加・自己登録の直後に番号が届かなかった（関門①）
//   戻り値：送れた＝true／送れなかった＝false（番号が無く0件で送る必要が無いときは true）
function _edgePushReservationsFor(customerId, dirtySeq) {
  var _cv = _edgeCoversSeqNow();   // ★設計45：台帳を読む前に読む
  var all = _edgeReservations();
  if (all == null) return false;                  // 読めなかった＝送らない（写しは直っていない）
  var mine = [];
  for (var i = 0; i < all.length; i++) {
    if (String(all[i].customer_id || '') === String(customerId)) mine.push(all[i]);
  }
  var ds = (typeof dirtySeq === 'number' && dirtySeq > 0 && Math.floor(dirtySeq) === dirtySeq) ? dirtySeq : null;
  if (!mine.length) {
    if (ds == null) return true;
    try {
      var b0 = { kind: 'reservations', batchId: Date.now(), rows: [], final: true, scope: 'partial',
                 customerId: String(customerId), dirtySeq: ds };
      if (_cv != null) b0.coversSeq = _cv;
      var r0 = _edgePost(b0);
      return !!(r0 && r0.success);
    } catch (e) { return false; }
  }
  try {
    _edgePushRows('reservations', mine, Date.now(), { scope: 'partial', dirtySeq: ds, customerId: String(customerId), coversSeq: _cv });
    return true;
  } catch (e) { return false; }
}

// 書き込みの直後に、その会員の写し（残数）と予約一覧の写しを送る（設計21 §2-5）。
//   edgeAfterWrite（中央出口）と _lbDwMarkDirty（中央出口を通らない書き込み）の**両方**が使う。
//   返り値 { home, reservations, bothFailed }。両方失敗したら会員ごとに記録する（点検に出す）
function _edgeSendAfterWrite(customerId, customerName, seq) {
  var home = false, resv = false;
  try { home = !!pushToEdgeHomeFor(customerId, customerName, seq); } catch (e) { home = false; }
  try { resv = (_edgePushReservationsFor(customerId, seq) === true); } catch (e) { resv = false; }
  var both = !home && !resv;
  if (both) _lbNoteBothFail(customerId);
  return { home: home, reservations: resv, bothFailed: both };
}

// 写しも予約一覧も送れなかった会員の記録（設計21 §2-5・最大20名）。
//   ①24時間より古い項目を除く ②既にいる会員は満杯でも更新 ③新しい会員で満杯なら最後の時刻が最も古い項目と入れ替え overflow+1
//   ④壊れた値は「0件」とみなさず BROKEN を残す ⑤内部の鍵はフル ID（同じ下4桁の別人を合算しない）・出力は下4桁
//   ★ScriptLock を既に持っている経路がある（中央出口）。持っていなければ短く取る。取れなければ書き換えずに BROKEN（LOCK_MISS）
var LB_BOTH_FAIL_PROP = 'LB_EDGE_AFTER_WRITE_BOTH_FAIL';
var LB_BOTH_FAIL_MAX = 20;
function _lbNoteBothFail(customerId, nowMs) {
  var p = PropertiesService.getScriptProperties();
  var now = Number(nowMs || Date.now());
  var broken = function (why) { try { p.setProperty(LB_BOTH_FAIL_PROP + '_BROKEN', String(now) + ' ' + why); } catch (e) {} return false; };
  //   ★ロック：既に持っていればそのまま。持っていなければ取れたときだけ読み書きする。
  //     取れないまま読み書きすると、並んだ2つの実行が同じ古い値を読んで後勝ちで上書きし、記録を黙って落とす（関門②）
  var lock = null, got = false;
  try { lock = LockService.getScriptLock(); } catch (e) { lock = null; }
  if (!lock) return broken('NO_LOCK_SERVICE');
  var held = false;
  try { held = lock.hasLock(); } catch (e) { held = false; }
  if (!held) {
    try { got = lock.tryLock(3000); } catch (e) { got = false; }
    if (!got) return broken('LOCK_MISS');   // 書き換えない。点検で warn
  }
  try {
    var raw = p.getProperty(LB_BOTH_FAIL_PROP);
    var o = { items: {}, overflow: 0 };
    if (raw) {
      //   ★形まで確かめる。壊れていたら書き換えずに BROKEN を立てる（中身は調べるために残す）
      try { o = JSON.parse(raw); } catch (eP) { return broken('BAD_JSON'); }
      if (!o || typeof o !== 'object' || Array.isArray(o)) return broken('BAD_SHAPE');
      if (!o.items || typeof o.items !== 'object' || Array.isArray(o.items)) return broken('BAD_ITEMS');
      if (o.overflow == null) o.overflow = 0;
      if (typeof o.overflow !== 'number' || !isFinite(o.overflow) || o.overflow < 0 || Math.floor(o.overflow) !== o.overflow) return broken('BAD_OVERFLOW');
    }
    var cid = String(customerId);
    for (var k in o.items) if (o.items.hasOwnProperty(k) && Number(o.items[k].last || 0) < now - 86400000) delete o.items[k];
    if (o.items[cid]) { o.items[cid].last = now; o.items[cid].n = Number(o.items[cid].n || 0) + 1; }
    else {
      var keys = Object.keys(o.items);
      if (keys.length >= LB_BOTH_FAIL_MAX) {
        keys.sort(function (a, b) { return Number(o.items[a].last || 0) - Number(o.items[b].last || 0); });
        delete o.items[keys[0]];
        o.overflow = o.overflow + 1;
      }
      o.items[cid] = { first: now, last: now, n: 1 };
    }
    p.setProperty(LB_BOTH_FAIL_PROP, JSON.stringify(o));
    return true;
  } catch (e) {
    return broken('WRITE_FAILED');
  } finally {
    if (got) { try { lock.releaseLock(); } catch (e3) {} }
  }
}

// そのトレーナーの枠だけを送り直す ――★やめた（2026-10-11・関門②の指摘）。
//
//   この経路は**速くしていなかった**。
//     LINEの予約・ブロックの確定フローは、重い空き枠の再計算（invalidateCache）を
//     意図的に外して warmupCache（10分ごと）に委ねている（LineBooking.js の TECH_SPEC §8.5）。
//     つまりここで読むキャッシュは**古いまま**で、古い枠を新しい batchId で押し出し直すだけだった。
//
//   そのうえ害があった。
//     枠を送る経路には「古いスナップショットで新しいものを巻き戻さない」ガードを入れたが、
//     ここはガードを通らない（_edgePushRows を直に呼んでいた）。
//     ＝専用同期が新しい枠を送った直後に、ここが古い1トレーナー分を送って巻き戻せる。
//
//   だから送らない。代わりに**「写しは同期できていない」と名乗る**（_syncedSlots = false）。
//     画面はそれを見てGASへ落ち、カレンダーを直接読む＝遅いが**新しい**。
//     枠そのものは10分ごとの専用同期が、作り直してからガードを通して送る。
//
//   ★関数は残さない。残すと「あるのに呼んでいない」状態になり、また呼ばれる。

// 中央出口（edgeAfterWrite）を通らない書き込み（カレンダー取込・固定枠の自動予約）の印（設計20）。
//   積んだ通し番号を、その会員の写しの送信に載せて D1 に伝える。番号が無ければ何もしない（今と同じ窓）。
//   ★例外を外に出さない（書き込みそのものは成功している）
function _lbDwMarkDirty(customerId, seq) {
  try {
    if (!(typeof seq === 'number' && seq > 0)) return false;
    var nm = _edgeNameByCustomerId(customerId);
    return _edgeSendAfterWrite(customerId, nm, seq);   // 写しと予約一覧の両方（設計21 §2-5）
  } catch (e) { Logger.log('[dw] 書き込みの印を送れませんでした: ' + (e && e.message)); return false; }
}

// ============================================================
// 設計45 写しの送信を応答の後ろへ回す（2026-11-16・ops/design/45-write-latency-defer.md）
//   スイッチ LB_EDGE_DEFER（'1' のときだけ）。オフなら書き込み直後の送信は今と同じ（番号の欄が1つ増えるだけ）
//   ・応答の前：通し番号を積む → 待ち LB_EDGE_PENDING に足す → 書き込みの印だけを Worker へ（D1 は dirty_seq を知り I79 の門が閉じる）
//   ・応答の後：既にある一回限りトリガー _lbCalSyncAfterWrite の先頭で写しと予約一覧を送る（新しいトリガーは作らない）
//   ・受け皿：5分ごとの lbCalSyncTick が90秒より古い待ちを送る
//   ★どれか1つでもできなければ今の経路（応答の前に写しと予約一覧を送る）
//   ★待ちは会員IDと番号・時刻だけ（運用の状態）。ログ・点検・応答に会員IDを出さない
// ============================================================
var LB_EDGE_DEFER = {
  ON_PROP: 'LB_EDGE_DEFER',
  PENDING_PROP: 'LB_EDGE_PENDING',
  PENDING_BAD_PROP: 'LB_EDGE_PENDING_BAD',     // 壊れていた時刻だけ（中身は写さない）
  COUNT_PROP: 'LB_EDGE_DEFER_COUNT',           // { 'yyyy-MM-dd': {deferred,…,maxAgeMs} } 直近3日
  COUNT_BAD_PROP: 'LB_EDGE_DEFER_COUNT_BAD',
  MAX_PENDING: 30, MAX_BYTES: 6000,
  AFTER_BUDGET_MS: 60000,                      // 一回限りトリガーの先頭で使う時間の上限（同期と枠の前なので短く）
  TICK_MIN_AGE_MS: 90000,                      // 5分ごとの受け皿が拾う待ちの古さ
  DROP_AGE_MS: 86400000,                       // これより古い待ちは捨てて数える（定期の押し出しが回復させている）
  KEEP_DAYS: 3
};
var LB_EDGE_DEFER_KINDS = ['deferred', 'inline_noTrigger', 'inline_noSeq', 'inline_pendFail', 'inline_markFail',
                           'sentAfter', 'sentTick', 'sendFail', 'dropped'];

function _lbEdgeDeferOn() {
  try { return _edgeProp(LB_EDGE_DEFER.ON_PROP) === '1'; } catch (e) { return false; }
}

// 写しを作るために台帳を読む**前**に読む、いまの通し番号（I79 の covers）。0・読めない＝null（載せない＝covers を進めない）
function _edgeCoversSeqNow() {
  try {
    var c = _lbDwCurrentSeqInLock();
    return (typeof c === 'number' && c > 0 && Math.floor(c) === c) ? c : null;
  } catch (e) { return null; }
}

// 全体の予約一覧の送信で covers を立てる会員（走査した会員の全部・予約0件の会員を含む）。
//   ★Worker の形（英数字・_・-・40字まで）に合わないIDは入れない（1つでも合わないと送信ごと断られる）。2,000人を超えたら載せない
var EDGE_COVERED_MAX = 2000;
function _edgeCoveredCustomers(customers, rows) {
  if (customers == null || rows == null) return null;
  var seen = {}, out = [];
  function add(id) {
    var s = String(id == null ? '' : id).replace(/^\s+|\s+$/g, '');
    if (!s || seen[s] || !/^[A-Za-z0-9_-]{1,40}$/.test(s)) return;
    seen[s] = 1; out.push(s);
  }
  for (var i = 0; i < customers.length; i++) add(customers[i] && customers[i].customer_id);
  for (var j = 0; j < rows.length; j++) add(rows[j] && rows[j].customer_id);
  if (out.length > EDGE_COVERED_MAX) { Logger.log('[edge] 走査した会員が多すぎて covers を載せません: ' + out.length); return null; }
  return out;
}

// 待ちを読む（純粋）。{} ／ null（壊れている）
function _lbEdgePendingParse(raw) {
  if (raw == null || raw === '') return {};
  try {
    var o = JSON.parse(String(raw));
    if (!o || typeof o !== 'object' || Object.prototype.toString.call(o) === '[object Array]') return null;
    for (var k in o) {
      if (!o.hasOwnProperty(k)) continue;
      var e = o[k];
      if (!e || typeof e !== 'object') return null;
      if (!(typeof e.seq === 'number' && e.seq > 0 && Math.floor(e.seq) === e.seq)) return null;
      if (!(typeof e.at === 'number' && e.at > 0)) return null;
    }
    return o;
  } catch (e2) { return null; }
}

// 待ちに足す（待ち行列と同じロックの中）。足せたら true
function _lbEdgePendingAdd(cid, seq) {
  var r = _lbDwLocked(function () {
    var p = PropertiesService.getScriptProperties();
    var q = _lbEdgePendingParse(p.getProperty(LB_EDGE_DEFER.PENDING_PROP));
    if (q === null) {
      //   ★壊れていたら中身を別の場所へ写さず、時刻だけ印を立てて作り直す（待っていた会員は I79 の門で GAS に倒れ、定期の押し出しで戻る）
      try { p.setProperty(LB_EDGE_DEFER.PENDING_BAD_PROP, String(Date.now())); } catch (eB) {}
      q = {};
    }
    var cur = q[cid];
    if (!cur && Object.keys(q).length >= LB_EDGE_DEFER.MAX_PENDING) return false;
    q[cid] = { seq: Math.max(seq, cur ? cur.seq : 0), at: cur ? cur.at : Date.now() };
    var sj = JSON.stringify(q);
    if (sj.length > LB_EDGE_DEFER.MAX_BYTES) return false;
    p.setProperty(LB_EDGE_DEFER.PENDING_PROP, sj);
    return true;
  });
  return r === true;
}

// 送れた会員を外す。その間に番号が上がっていたら外さない（_lbDwDone と同じ考え方）
function _lbEdgePendingDone(cid, seq) {
  return _lbDwLocked(function () {
    var p = PropertiesService.getScriptProperties();
    var q = _lbEdgePendingParse(p.getProperty(LB_EDGE_DEFER.PENDING_PROP));
    if (q === null || !q[cid]) return 'GONE';
    if (q[cid].seq !== seq) return 'NEWER';
    delete q[cid];
    p.setProperty(LB_EDGE_DEFER.PENDING_PROP, JSON.stringify(q));
    return 'DONE';
  });
}

// 書き込みの印だけを送る（予約0件の会員で使っている形・covers は載せない）。送れたら true
function _edgeSendMark(cid, seq) {
  try {
    var r = _edgePost({ kind: 'reservations', batchId: Date.now(), rows: [], final: true, scope: 'partial',
                        customerId: String(cid), dirtySeq: seq });
    return !!(r && r.success);
  } catch (e) { return false; }
}

// 記録（数と時刻だけ）。★ロックを取らない＝同時に書いた回の片方が落ち得る（標本・LB_WRITE_PERF と同じ考え方）。
//   全数の見張りは Worker 側の「閉じている会員」（/quota/status の writeCovers）
function _lbEdgeDeferParse(raw) {
  if (raw == null || raw === '') return {};
  try {
    var o = JSON.parse(String(raw));
    if (!o || typeof o !== 'object' || Object.prototype.toString.call(o) === '[object Array]') return null;
    for (var d in o) {
      if (!o.hasOwnProperty(d)) continue;
      if (!o[d] || typeof o[d] !== 'object') return null;
      for (var f in o[d]) if (o[d].hasOwnProperty(f) && !(typeof o[d][f] === 'number' && isFinite(o[d][f]) && o[d][f] >= 0)) return null;
    }
    return o;
  } catch (e) { return null; }
}
function _lbEdgeDeferCount(kind, ageMs) {
  try {
    var p = PropertiesService.getScriptProperties();
    var raw = p.getProperty(LB_EDGE_DEFER.COUNT_PROP);
    var rec = _lbEdgeDeferParse(raw);
    if (rec === null) { try { p.setProperty(LB_EDGE_DEFER.COUNT_BAD_PROP, String(Date.now())); } catch (eB) {} rec = {}; }
    var key = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    var day = rec[key] || {};
    if (LB_EDGE_DEFER_KINDS.indexOf(kind) >= 0) day[kind] = Number(day[kind] || 0) + 1;
    if (typeof ageMs === 'number' && isFinite(ageMs) && ageMs >= 0) day.maxAgeMs = Math.max(Number(day.maxAgeMs || 0), Math.round(ageMs));
    rec[key] = day;
    var keys = []; for (var k in rec) if (/^\d{4}-\d{2}-\d{2}$/.test(k)) keys.push(k); else delete rec[k];
    keys.sort(); keys.reverse();
    for (var i = LB_EDGE_DEFER.KEEP_DAYS; i < keys.length; i++) delete rec[keys[i]];
    p.setProperty(LB_EDGE_DEFER.COUNT_PROP, JSON.stringify(rec));
  } catch (e) { /* 記録の失敗で写しの送信を止めない */ }
}

// 待ちの写しを送る。who = 'AFTER'（一回限りトリガーの先頭）／'TICK'（5分ごとの受け皿）
//   ★例外を外へ出さない（呼ぶ側の同期・二重書き・枠を止めない）
function _lbEdgePendingDrain(who, budgetMs, minAgeMs) {
  var t0 = Date.now(), sent = 0, failed = 0;
  try {
    if (!_edgeEnabled()) return { skipped: 'EDGE_OFF' };
    var q = _lbEdgePendingParse(PropertiesService.getScriptProperties().getProperty(LB_EDGE_DEFER.PENDING_PROP));
    if (q === null) {
      try { PropertiesService.getScriptProperties().setProperty(LB_EDGE_DEFER.PENDING_BAD_PROP, String(Date.now())); } catch (eB) {}
      return { skipped: 'BROKEN' };
    }
    var ids = Object.keys(q);
    if (!ids.length) return { sent: 0 };
    ids.sort(function (a, b) { return q[a].at - q[b].at; });   // 古い順
    for (var i = 0; i < ids.length; i++) {
      if (Date.now() - t0 > budgetMs) break;
      var cid = ids[i], e = q[cid], age = Date.now() - e.at;
      if (age < minAgeMs) continue;
      if (age > LB_EDGE_DEFER.DROP_AGE_MS) { _lbEdgePendingDone(cid, e.seq); _lbEdgeDeferCount('dropped'); continue; }
      var nm = _edgeNameByCustomerId(cid);
      var r = _edgeSendAfterWrite(cid, nm, e.seq);   // 写しと予約一覧（どちらも dirtySeq と、読む前に読んだ coversSeq）
      if (r && r.home && r.reservations) {
        _lbEdgePendingDone(cid, e.seq);
        _lbEdgeDeferCount(who === 'TICK' ? 'sentTick' : 'sentAfter', Date.now() - e.at);
        sent++;
      } else {
        _lbEdgeDeferCount('sendFail');
        failed++;
      }
    }
  } catch (e3) {
    Logger.log('[edge] 待ちの写しの送信で例外（5分ごとの受け皿が拾います）: ' + String((e3 && e3.name) || 'Error'));
  }
  return { sent: sent, failed: failed, ms: Date.now() - t0 };
}

// 日次点検（純粋）。get(k) で Script Property を読む。スイッチがオフなら何も言わない（数えるだけ）
function lbEdgeDeferDailyCheck(nowMs, get) {
  var out = [];
  function add(key, sev, n, detail) { if (n) out.push({ key: key, severity: sev, count: n, detail: detail }); }
  if (String(get(LB_EDGE_DEFER.ON_PROP) || '') !== '1') return out;
  var q = _lbEdgePendingParse(get(LB_EDGE_DEFER.PENDING_PROP));
  if (q === null) add('edge_defer_pending_broken', 'high', 1, '写しを後ろへ回す待ち（LB_EDGE_PENDING）が壊れています');
  else {
    var old = 0;
    for (var k in q) if (q.hasOwnProperty(k) && nowMs - q[k].at > 10 * 60000) old++;
    add('edge_defer_pending_old', 'warn', old, '写しを後ろへ回した会員のうち、10分より長く送れていない会員 ' + old + '名（その間は Worker が答えず GAS）');
  }
  var bad = Number(get(LB_EDGE_DEFER.PENDING_BAD_PROP) || 0);
  if (bad && nowMs - bad <= 86400000) add('edge_defer_pending_rebuilt', 'warn', 1, '待ちが壊れていて作り直した（24時間以内）');
  var rec = _lbEdgeDeferParse(get(LB_EDGE_DEFER.COUNT_PROP));
  if (rec === null) { add('edge_defer_count_broken', 'warn', 1, '写しを後ろへ回した回数の記録が壊れています'); return out; }
  var y = rec[Utilities.formatDate(new Date(nowMs - 86400000), 'Asia/Tokyo', 'yyyy-MM-dd')];
  if (!y) return out;
  var n = function (f) { return Number(y[f] || 0); };
  add('edge_defer_send_fail', 'warn', n('sendFail'), '昨日、後ろへ回した写しを送れなかった回 ' + n('sendFail'));
  if (n('maxAgeMs') > 10 * 60000) add('edge_defer_slow', 'warn', 1, '昨日、書き込みから写しを送り終えるまでの最大 ' + Math.round(n('maxAgeMs') / 1000) + '秒（10分超）');
  var inl = n('inline_noTrigger') + n('inline_noSeq') + n('inline_pendFail') + n('inline_markFail');
  if (n('deferred') + inl > 0 && inl > (n('deferred') + inl) * 0.2) {
    add('edge_defer_inline', 'warn', inl, '昨日、後ろへ回せず応答の前に送った回 ' + inl + '（後ろへ回した ' + n('deferred') + '）');
  }
  return out;
}

// I79 の見張り（純粋）。sv＝/quota/status の syncVersion。閉じている会員（退会を除く）の最長が10分で warn・60分で high
function lbWriteCoversDailyCheck(sv, nowMs) {
  var out = [];
  function add(key, sev, n, detail) { if (n) out.push({ key: key, severity: sev, count: n, detail: detail }); }
  if (!sv || sv.table !== 'ok' || sv.writeCovers === undefined) return out;   // 反映前の Worker
  var w = sv.writeCovers;
  if (!w || w.table !== 'ok') { add('covers_unreadable', 'warn', 1, '写しが書き込みの印を含むか（I79）の数を読めません（migration 0034 の前か読み取りの失敗）'); return out; }
  var kinds = [['home', '残数'], ['resv', '予約一覧']];
  for (var i = 0; i < kinds.length; i++) {
    var k = kinds[i][0], label = kinds[i][1];
    var closed = Number(w[k + 'Closed'] || 0), since = w[k + 'OldestSince'];
    if (closed && since != null) {
      var min = Math.floor((nowMs - Number(since)) / 60000);
      if (min >= 60) add('covers_' + k + '_stuck', 'high', closed, label + 'の写しが書き込みに追いついていない会員 ' + closed + '名・最長 ' + min + '分（その間は Worker が答えず GAS）');
      else if (min >= 10) add('covers_' + k + '_slow', 'warn', closed, label + 'の写しが書き込みに追いついていない会員 ' + closed + '名・最長 ' + min + '分');
    }
    var rem = Number(w[k + 'Remnant'] || 0);
    add('covers_' + k + '_remnant', 'warn', rem, label + 'の写しが番号つきの押し出しをまだ受けていない会員 ' + rem + '名（migration 0034 の後の移行の残り・その間は GAS）');
  }
  //   ★問題が無いときも1行（info）出す（2026-11-18）。何も出ないと「見張りが動いて問題なし」と「動いていない」を見分けられない。
  //     閉じている数（10分未満で warn にならない分も含む）と移行の残りを数だけ出す（会員IDなし）
  if (!out.length) {
    var parts = [];
    for (var j = 0; j < kinds.length; j++) {
      var kk = kinds[j][0];
      parts.push(kinds[j][1] + ' 閉じている ' + Number(w[kk + 'Closed'] || 0) + '名・移行の残り ' + Number(w[kk + 'Remnant'] || 0) + '名');
    }
    out.push({ key: 'covers_ok', severity: 'info', count: 1, detail: '写しが書き込みの印を含むか（I79）：問題なし（' + parts.join('／') + '）' });
  }
  return out;
}

// 振り分けの出口から呼ぶ。書き込みが成功したときだけ働く。
function edgeAfterWrite(action, params, res, lineUserId) {
  //   ★書き込みの処理が返った後の時刻（設計43 B）。カレンダーへの書き込みは全部これより前に同期で終わっている
  var _writeAt = Date.now();
  try {
    if (!_edgeEnabled()) return;
    if (!EDGE_AFTER_WRITE[String(action || '')]) return;
    if (!res || res.success !== true) return;     // 失敗した書き込みでは何も変わっていない

    // ★カレンダーが変わった操作なら、空き枠の元データ（D1のcalsync）も作り直す。
    //   ここで直接 pushCalSync を呼ばない（カレンダー5本を読むのでお客様を数秒待たせる）。
    //   1秒後の一回限りトリガーに逃がす。詳しくは下の「①-b 自動で回す」の節。
    //   ★会員が特定できなくても実行する。席の埋まりは「誰の操作か」とは無関係に変わるため、
    //     下の cid 判定より前に置く。
    var _calOk = false;
    if (EDGE_CALSYNC_AFTER[String(action || '')]) _calOk = (_lbScheduleCalSync() === true);

    params = params || {};
    var cid = String(res.customerId || params.customerId || '');
    var nm  = String(res.customerName || '');
    //   ★設計45：後ろへ回せる操作では、書き込みの関数が知っている会員IDを使う（名簿を読み直さない・氏名は後で）
    var _deferable = _lbEdgeDeferOn() && !!EDGE_SLOTS_ONLY_LAG[String(action || '')];
    var _fromWrite = false;
    if (!cid && _deferable && typeof _LB_WRITE_CUST !== 'undefined' && _LB_WRITE_CUST && _LB_WRITE_CUST.id) {
      cid = String(_LB_WRITE_CUST.id); _fromWrite = true;
    }
    if (!cid && lineUserId) {
      var m = getCustomerByLine(lineUserId);
      if (m) {
        cid = String(m.data[MAP_COL.CUSTOMER_ID - 1] || '');
        nm  = String(m.data[MAP_COL.NAME - 1] || '');
      }
    }
    if (!cid) { Logger.log('[edge] 書き込み後：会員が特定できず写しを直せません（' + action + '）'); return; }
    //   氏名は今の経路で写しを作るときだけ引く（後ろへ回すときは要らない）。★スイッチがオフの順序・中身は今と同じ
    var _resolveName = function () {
      if (nm) return;
      if (_fromWrite && lineUserId) {
        var m2 = getCustomerByLine(lineUserId);
        if (m2 && String(m2.data[MAP_COL.CUSTOMER_ID - 1] || '') === cid) nm = String(m2.data[MAP_COL.NAME - 1] || '');
      }
      if (!nm) nm = _edgeNameByCustomerId(cid);
    };
    if (!_deferable) _resolveName();

    // ★押し直しが済んだかを応答に載せる（2026-10-03・オーナーの指摘から）。
    //
    //   画面は書き込みの直後35分、残数と枠をWorkerではなくGASに直接聞く
    //   （自分が取った枠が「まだ空いている」と見えるのを防ぐため）。
    //   ところがここで、その方の残数・予約・空き枠をすぐ押し直している。
    //   **成功しているなら35分も待つ理由がない。**
    //   予約を終えた直後こそ「残りが減った」を見たい場面なのに、
    //   そこだけ遅いという、ちょうど逆の体験になっていた。
    //
    //   ★3つとも成功したときだけ真にする。1つでも落ちたら画面は待つ側に倒れる
    //     （遅いほうが、古い残数を見せるより良い）。
    // ★二重書き（2026-10-08・段階3-a）。
    //   計算入力と枠・引当の作り直しは**ここでやらない**（予約確定の応答を待たせない）。
    //   待ち行列に積み、速い道（1秒後）か心拍（15分ごと）が処理する。設計第4節。
    //   ★積んだ通し番号を写しの送信に載せる（設計20 §2-2）。順番は「積む → 写し」のまま
    //     （§4③：積んだ直後に後追いが先に作り直しても、番号は届いているので名乗ってよい）
    var _seq = false;
    try { _seq = lbDwEnqueue(cid); } catch (e) { Logger.log('[dw] 積めませんでした: ' + (e && e.message)); }
    if (typeof _lbWpMark === 'function') _lbWpMark('edgeQ');

    //   ★設計45：写しの送信を応答の後ろへ回す（スイッチ・対象の操作・一回限りトリガーを作れた・番号・待ち・印が全部そろったときだけ）
    if (_deferable) {
      var _why = '';
      if (!_calOk) _why = 'inline_noTrigger';
      else if (typeof _seq !== 'number') _why = 'inline_noSeq';
      else if (!_lbEdgePendingAdd(cid, _seq)) _why = 'inline_pendFail';
      else if (!_edgeSendMark(cid, _seq)) _why = 'inline_markFail';   // 待ちは残る＝後でもう一度送る（害は無い）
      if (typeof _lbWpMark === 'function') _lbWpMark('edgeMark');
      _lbEdgeDeferCount(_why || 'deferred');
      if (!_why) {
        //   写しは送っていない＝同期済みと名乗らない（画面は今と同じ35分 GAS・edgeSyncedExceptSlots も付けない）
        if (res && typeof res === 'object') res.edgeSynced = false;
        return;
      }
      _resolveName();
    }

    //   ★写し（残数）と予約一覧は共通の関数で送る（設計21 §2-5）。どちらにも番号を載せる
    var _sent = _edgeSendAfterWrite(cid, nm, (typeof _seq === 'number') ? _seq : null);
    var _syncedHome = _sent.home;          // 残数
    var _syncedResv = _sent.reservations;  // その人の予約
    if (typeof _lbWpMark === 'function') _lbWpMark('edgeSend');

    //   ★枠はここから送らない（上の理由）。
    //     「同期できていない」と名乗るので、画面はGASへ落ちる（遅いが新しい）。
    //
    //   ★trainerId の有無で判断しない（2026-10-11・関門②の指摘）。
    //     取消（line_cancelReservation）と変更（line_changeReservation）は
    //     入力も応答も reservationId だけで **trainerId を持たない**。
    //     有無で判断すると、枠を送っていないのに「同期済み」と名乗り、
    //     **取消で空いた枠・変更で埋まった枠を古い写しから読ませてしまう。**
    //     判断は「その操作が枠を変えるか」で行う（カレンダー同期と同じ集合）。
    var _slotsChanged = !!EDGE_CALSYNC_AFTER[String(action || '')];
    var _syncedSlots = !_slotsChanged;

    if (res && typeof res === 'object') {
      res.edgeSynced = !!(_syncedHome && _syncedResv && _syncedSlots);
      //   ★設計43 B：枠のほかに遅れる写しが無い操作で、残数と予約一覧を送れて、通し番号を積めた（＝D1 の残数は
      //     作り直しが追いつくまで behind_write で答えない）ときだけ「枠以外は同期済み」と名乗る。
      //     画面はこれを見て残数・予約一覧を Worker に戻し、枠だけは「書き込みの時刻より後に読み始めた写し」を Worker が
      //     確かめたときに Worker から出す（edgeWriteAt はその比較の基準・GAS の時計）
      if (EDGE_SLOTS_ONLY_LAG[String(action || '')] && _syncedHome && _syncedResv && typeof _seq === 'number') {
        res.edgeSyncedExceptSlots = true;
        res.edgeWriteAt = _writeAt;
      }
    }
  } catch (e) {
    // ★予約は成功している。写しの都合で失敗にしてはいけない。
    Logger.log('[edge] 書き込み後の写し更新に失敗: ' + (e && e.message));
  }
}

// 枠のほかに遅れる写しが無い書き込み（設計43 B）。
//   ★固定枠の追加・削除（固定枠の写しを送っていない）・ブロック・未登録枠・削除（トレーナーの枠一覧）は入れない。
//     ここに無い操作は今までどおり35分 GAS に聞く
var EDGE_SLOTS_ONLY_LAG = {
  line_makeReservationLine: 1, line_makeReservationLineProxy: 1, line_makeBatchReservation: 1, line_makeBatchReservationProxy: 1,
  line_makeTransferReservation: 1, line_cancelReservation: 1, line_changeReservation: 1, line_ownerFreeCancel: 1, line_ownerFreeChange: 1
};

// 押し出し同士が重ならないようにする。
//   定期実行と手動実行が重なると、古い方が後から完了して新しい内容を巻き戻しうる。
// 見送った回数を残す鍵（2026-10-11）。
//   ★なぜ要るのか
//     以前は見送りを Logger にしか書いていなかった。
//     ログは誰も見ないので、**押し出しが毎回見送られていても気づけない。**
//     2026-10-11、トレーナーの「カレンダーを直したのに30分反映されない」で
//     初めて気づいた。顧客が申告するまで分からない状態だった。
var LB_EDGE_SKIP_PROP = 'LB_EDGE_LOCK_SKIPS';   // '件数|最後の時刻|最後の種類'

function _edgeRecordLockSkip(label) {
  try {
    var p = PropertiesService.getScriptProperties();
    var cur = String(p.getProperty(LB_EDGE_SKIP_PROP) || '').split('|');
    var n = Number(cur[0] || 0) + 1;
    p.setProperty(LB_EDGE_SKIP_PROP, n + '|' + Date.now() + '|' + String(label || '?'));
  } catch (e) {}
}

/**
 * 押し出しを1つずつ走らせる。
 *   @param fn      中身
 *   @param waitMs  ロックを待つ時間。★既定は 5秒（これまでと同じ）
 *   @param label   見送ったときに残す名前
 *
 * ★待ち時間を種類ごとに変えられるようにした（2026-10-11）。
 *   枠の押し出しは10分ごと・2秒で終わるのに、15分ごとの押し出し（約43秒）と
 *   30分おきに必ずぶつかる。5秒で諦めると**その回を丸ごと捨てて次は10分後**になる。
 *   待てば済む話なので待つ。ただし既定は変えない（重い押し出しまで長く待たせない）。
 */
//
// ★設計47（2026-11-20）：所有権方式＋握った時間の記録
//   ・呼び出し元が既に ScriptLock を持っていれば（作業依頼 pushAll）取り直さず、**自分で取ったときだけ放す**。
//     以前は tryLock で取り直して finally で放していた＝GAS のロックが入れ子を数えないなら作業依頼のロックまで外れ、
//     作業の残りが排他なしで走りうる（未確認の仕様に頼らない・_lbReserveCoreImpl の hasLock と同じ型）
//   ・握った時間は内側の finally でメモリに確定 → ロックを放す → 放した後に best-effort で書く → 元の戻り値／元の例外
//     （本体が例外で終わった回も数える。記録はロックの中で書かない＝握る時間を延ばさない）
//   ・入れ子の回（自分で取らなかった回）は書かずに溜める。作業依頼は edgeJobPoll がロックを放した直後に書く（EdgeJob.js）
var LB_EDGE_KINDS = { slots: 1, all: 1, home: 1, fullSync: 1 };
var _EDGE_PUSH_TALLY = null;
function _edgeKindOf(label) { return LB_EDGE_KINDS[label] ? String(label) : 'OTHER'; }
//   入れ子の名前：作業依頼の実行中（_EJ_IN_RUN）なら job_、それ以外は nested_（いまのコードには無い経路＝点検が warn）
function _edgeNestedPrefix() { return (typeof _EJ_IN_RUN !== 'undefined' && _EJ_IN_RUN === true) ? 'job_' : 'nested_'; }
function _edgeTallyKey(key, holdMs, waitMs, threw) {
  try {
    if (!_EDGE_PUSH_TALLY) _EDGE_PUSH_TALLY = {};
    var r = _EDGE_PUSH_TALLY[key] || (_EDGE_PUSH_TALLY[key] = { n: 0, thrown: 0, holdMax: 0, holdSum: 0, over10Sum: 0, waitMax: 0 });
    r.n++;
    if (threw === true) r.thrown++;
    if (holdMs > r.holdMax) r.holdMax = holdMs;
    r.holdSum += holdMs;
    r.over10Sum += Math.max(0, holdMs - 10000);
    if (waitMs > r.waitMax) r.waitMax = waitMs;
  } catch (e) {}
}
function _edgeTallyRun(kind, nested, holdMs, waitMs, threw) {
  _edgeTallyKey(nested === true ? _edgeNestedPrefix() + kind : kind, holdMs, waitMs, threw);
}
function _edgeTallySkip(kind) {
  try {
    if (!_EDGE_PUSH_TALLY) _EDGE_PUSH_TALLY = {};
    var r = _EDGE_PUSH_TALLY[kind] || (_EDGE_PUSH_TALLY[kind] = { skip: 0 });
    r.skip = Number(r.skip || 0) + 1;
  } catch (e) {}
}
//   溜めを書く（ロックを持たずに・1回だけ）。書いたら空にする。例外は握りつぶす
function _edgePushFlush() {
  var t = _EDGE_PUSH_TALLY;
  _EDGE_PUSH_TALLY = null;
  if (!t) return false;
  try { return _lbLcMerge(LB_LC.PUSH_PROP, t); } catch (e) { return false; }
}
// ============================================================
// 設計100 段A（2026-12-11）：押し出しのロックを段ごとに放す（スイッチ LB_PUSH_YIELD・既定オフ）
//   ★I-CS1：押し出しの「読み→送り」は必ず1回の途切れない保持の中で閉じる。放してよいのは段と段の間と、
//     残数の計算（読み終えた材料だけを使う・封をしたキャッシュ）の間だけ。
//   ★文脈 _EDGE_LCTX は _edgeLocked が自分で取ったとき（入れ子でない）かつスイッチがオンのときだけ立つ。
//     立っていなければ _edgeUnlockedRun は fn() をそのまま呼ぶ＝今と同じ（全部を1回の保持で）
// ============================================================
//   RUN_STOP_MS：本体の開始からこれを過ぎたら段の間で放さずに止める・取り直しの待ちもここまで（GAS の6分の上限に余裕を残す・関門③）
var LB_PUSH_YIELD = { ON_PROP: 'LB_PUSH_YIELD', GAP_MS: 1500, REACQ_WAIT_MS: 60000, READ_WAIT_MS: 10000, RUN_STOP_MS: 270000 };
var _EDGE_LCTX = null;
function _edgeYieldOn() { try { return _edgeProp(LB_PUSH_YIELD.ON_PROP) === '1'; } catch (e) { return false; } }
//   今の保持を閉じて長さを記録する（保持していないときは何もしない）
function _edgeSegClose(ctx) {
  if (!ctx || !ctx.held) return;
  ctx.segs.push(Math.max(0, Date.now() - ctx.segT0));
  ctx.held = false;
}
//   ロックを放して fn を走らせ、取り直す。文脈が無い・取り直せなかった後は fn() をそのまま（ロックの状態は変えない）
function _edgeUnlockedRun(fn) {
  var ctx = _EDGE_LCTX;
  if (!ctx || ctx.lost || !ctx.held) return fn();
  _edgeSegClose(ctx);
  try { ctx.lock.releaseLock(); } catch (eR) {}
  try { return fn(); }
  finally {
    var got = false;
    var wait = Math.min(LB_PUSH_YIELD.REACQ_WAIT_MS, LB_PUSH_YIELD.RUN_STOP_MS - (Date.now() - ctx.runT0));
    try { got = wait > 0 && ctx.lock.tryLock(wait); } catch (eT) { got = false; }
    if (got) { ctx.held = true; ctx.segT0 = Date.now(); ctx.yields++; }
    else ctx.lost = true;
  }
}
//   段の間で放す。戻り値＝この後もロックを持っているか（文脈が無ければ真＝今と同じ）
function _edgeYield() {
  var ctx = _EDGE_LCTX;
  if (!ctx) return true;
  if (ctx.lost) return false;
  if (Date.now() - ctx.runT0 > LB_PUSH_YIELD.RUN_STOP_MS) { ctx.ex.runStop = (ctx.ex.runStop || 0) + 1; return false; }   // ★放さずに止める（持ったまま＝_edgeLocked が放す）
  _edgeUnlockedRun(function () { Utilities.sleep(LB_PUSH_YIELD.GAP_MS); });
  return !ctx.lost;
}
//   封をした後の読み（キャッシュに無いシート・本物への素通し）は、その読みの間だけロックを取る
function _edgeLockedRead(fn) {
  var ctx = _EDGE_LCTX;
  if (!ctx || ctx.held) return fn();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LB_PUSH_YIELD.READ_WAIT_MS)) throw new Error('EDGE_SEALED_READ_LOCK');
  ctx.ex.homeMiss = (ctx.ex.homeMiss || 0) + 1;
  try { return fn(); } finally { try { lock.releaseLock(); } catch (e) {} }
}
function _edgeStepTally(ctx, name, ms) {
  if (!ctx) return;
  var k = 'step_' + name;
  ctx.steps[k] = Math.max(ctx.steps[k] || 0, Math.max(0, ms));
}
function _edgeTallyYieldRun(kind, ctx, runMs, waitMs, threw) {
  try {
    if (!_EDGE_PUSH_TALLY) _EDGE_PUSH_TALLY = {};
    var r = _EDGE_PUSH_TALLY[kind] || (_EDGE_PUSH_TALLY[kind] = { n: 0, thrown: 0, holdMax: 0, holdSum: 0, over10Sum: 0, waitMax: 0 });
    r.n = Number(r.n || 0) + 1;
    if (threw === true) r.thrown = Number(r.thrown || 0) + 1;
    for (var i = 0; i < ctx.segs.length; i++) {
      var h = ctx.segs[i];
      if (h > Number(r.holdMax || 0)) r.holdMax = h;
      r.holdSum = Number(r.holdSum || 0) + h;
      r.over10Sum = Number(r.over10Sum || 0) + Math.max(0, h - 10000);
    }
    if (waitMs > Number(r.waitMax || 0)) r.waitMax = waitMs;
    r.runMax = Math.max(Number(r.runMax || 0), runMs);
    r.yields = Number(r.yields || 0) + ctx.yields;
    if (ctx.lost) r.yieldLost = Number(r.yieldLost || 0) + 1;
    for (var ek in ctx.ex) if (Object.prototype.hasOwnProperty.call(ctx.ex, ek) && LB_PUSH_YIELD_EX[ek]) r[ek] = Number(r[ek] || 0) + Number(ctx.ex[ek] || 0);
    for (var sk in ctx.steps) if (Object.prototype.hasOwnProperty.call(ctx.steps, sk)) {
      var s = _EDGE_PUSH_TALLY[sk] || (_EDGE_PUSH_TALLY[sk] = { n: 0, holdMax: 0 });
      s.n = Number(s.n || 0) + 1;
      if (ctx.steps[sk] > Number(s.holdMax || 0)) s.holdMax = ctx.steps[sk];
    }
  } catch (e) {}
}
var LB_PUSH_YIELD_EX = { homeMiss: 1, homeStale: 1, homeRaced: 1, homeContract: 1, runStop: 1 };

// ============================================================
// 設計112（2026-12-21 本番の障害の再発防止・ops/design/112-edge-lock-skip.md）
//   12/21 13:29〜16:20、light（all）が tryLock(5000) を取れず約3時間見送り続け、役割の写し（30分で期限）が古くなって
//   トレーナーのカルテが「権限がありません」になった。見送りは数えるだけで、誰も気づけなかった。
//   ①取り直し：5秒で取れなければ同じ実行の中でもう1回だけ待つ（I-EL1）。トリガーは作らない（ふだん18本・19本で警報・上限20）
//     all・fullSync は55秒（合計60秒＝12/21 に並んだ最長の実行 57秒を1本まるごと待てる）。
//     home は25秒（本体の打ち切り EDGE.BUDGET_MS 4分は本体の開始から数える＋shadow の掃除＝6分に余裕を残す）。slots は今の90秒のまま
//   ②役割の写しを最後に送れた時刻 LB_EDGE_ROLES_AT（I-EL2）：trainers と customers の段が両方送れた回だけ・ScriptLock を持つ間に新しいときだけ書く
//   ③見張り lbEdgeRolesWatch：light の最後で、25分より古ければオーナーへ既存のメールで1通（1つの古い状態に1通・1日3通まで）
// ============================================================
var LB_EDGE_RETRY_MS = { all: 55000, fullSync: 55000, home: 25000 };
var LB_EDGE_ROLES = {
  AT_PROP: 'LB_EDGE_ROLES_AT',        // 役割の写し（trainers・customers）を両方送れた時刻（ミリ秒）
  MAIL_PROP: 'LB_EDGE_ROLES_MAIL',    // '知らせた時点の ROLES_AT|日(JST)|その日の通数'
  OFF_PROP: 'LB_EDGE_STALE_MAIL',     // '0' でメールを止める（既定は送る）
  ALERT_MS: 25 * 60000,               // Worker の役割の写しの期限 30分（compat.js LIST_TTL_MS）の手前。1回だけの見送り（約15分）では鳴らさない
  STALE_MS: 30 * 60000,               // 日次点検の線（Worker の期限と同じ）
  MAIL_MAX_DAY: 3
};
//   取り直しの数（設計112）。形は _edgeTallyKey と同じにしておく（後で同じ鍵に本体の記録が足されても NaN にしない）
function _edgeTallyRetry(kind, got) {
  try {
    if (!_EDGE_PUSH_TALLY) _EDGE_PUSH_TALLY = {};
    var r = _EDGE_PUSH_TALLY[kind] || (_EDGE_PUSH_TALLY[kind] = { n: 0, thrown: 0, holdMax: 0, holdSum: 0, over10Sum: 0, waitMax: 0 });
    r.retry = Number(r.retry || 0) + 1;
    if (got === true) r.retryGot = Number(r.retryGot || 0) + 1;
  } catch (e) {}
}
//   役割の写しを送れた時刻を書く（設計112 I-EL2）。★ScriptLock を持っている間だけ・今の値より新しいときだけ
//     写しを書く実行は必ずロックの持ち主（自分で取った light・fullSync か、ロックを持つ作業依頼の入れ子）＝持ち主どうしで1つずつ＝巻き戻らない。
//     設計47「記録はロックの外」の例外：読み1回・書き1回だけ保持が延びる（単調さのため）。設計100 でロックを失った回は書かない
function _edgeRolesNote(at) {
  var ctx = _EDGE_LCTX;
  if (ctx && (ctx.lost || !ctx.held)) return false;
  try { if (LockService.getScriptLock().hasLock() !== true) return false; } catch (eH) { return false; }
  var p = PropertiesService.getScriptProperties();
  var cur = Number(p.getProperty(LB_EDGE_ROLES.AT_PROP) || 0);
  if (isFinite(cur) && cur >= at) return false;
  p.setProperty(LB_EDGE_ROLES.AT_PROP, String(Math.floor(at)));
  return true;
}
//   見張り（設計112 I-EL2）。pushToEdgeLight の押し出しの直後（別の try）から。戻り値は固定の文字（検査用）
//   ★light のトリガーそのものが消えたら走らない＝そこは日次点検の trigger_missing と保全部隊の beat_old に任せる
function lbEdgeRolesWatch(nowMs) {
  var now = (typeof nowMs === 'number') ? nowMs : Date.now();
  var p = PropertiesService.getScriptProperties();
  var at = Number(p.getProperty(LB_EDGE_ROLES.AT_PROP) || 0);
  if (!(isFinite(at) && at > 0)) return 'no_record';   // 反映の直後（日次点検が push_roles_never）
  var age = now - at;
  if (age < LB_EDGE_ROLES.ALERT_MS) return 'fresh';
  if (p.getProperty(LB_EDGE_ROLES.OFF_PROP) === '0') return 'off';
  var day = Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'yyyy-MM-dd');
  var m = String(p.getProperty(LB_EDGE_ROLES.MAIL_PROP) || '').split('|');
  if (Number(m[0]) === Math.floor(at)) return 'already';   // 同じ古い状態はもう知らせた
  var dayN = (m[1] === day) ? Number(m[2] || 0) : 0;
  if (!(isFinite(dayN) && dayN >= 0)) dayN = 0;   // 関門②：壊れた記録で黙らない（知らせない側へ倒さない＝この見張りは知らせるのが本業）
  if (!(dayN < LB_EDGE_ROLES.MAIL_MAX_DAY)) return 'capped';
  var to = (typeof _lbAlertEmail === 'function') ? _lbAlertEmail() : '';
  if (!to) return 'no_to';
  var hm = Utilities.formatDate(new Date(at), 'Asia/Tokyo', 'M/d HH:mm');
  var min = Math.floor(age / 60000);
  var subject = '【予約システム】トレーナー画面の写しが ' + min + '分 更新されていません';
  var body = 'トレーナー・担当の写し（GAS から Worker へ15分ごと）が、' + hm + ' を最後に ' + min + '分 届いていません。\n'
    + '30分を超えると、トレーナーのカルテが「この操作の権限がありません」になり、数値の欄が消えます（会員の画面も止まります）。\n\n'
    + '戻し方：GAS エディタで pushToEdgeFullSync を1回実行してください（約1〜2分）。\n'
    + '原因の多くは、ほかの定期処理がロックを握っていて写しが見送られることです（実行ログの「[edge] ほかの押し出しが動いているので今回は見送ります」）。\n\n'
    + '（このメールは古い状態1回につき1通・1日' + LB_EDGE_ROLES.MAIL_MAX_DAY + '通まで。止めるには Script Property LB_EDGE_STALE_MAIL を 0 に。版 ' + String(LB_EDGE_BUILD).slice(0, 11) + '）';
  try { GmailApp.sendEmail(to, subject, body); } catch (eM) { Logger.log('[edge] 写しの古さのメールに失敗: ' + ((eM && eM.name) || 'Error')); return 'mail_fail'; }   // 次の回にもう一度
  try { p.setProperty(LB_EDGE_ROLES.MAIL_PROP, Math.floor(at) + '|' + day + '|' + (dayN + 1)); } catch (eS) {}   // 書けなければ次の回にもう1通（黙るより重複を選ぶ）
  return 'sent';
}
//   light の全体の長さ（設計112 §5）：取り直しの待ち・本体・後段の合計。日次点検 light_run_long が5分超の日を出す
function _edgeLightRunNote(ms) {
  try {
    if (!_EDGE_PUSH_TALLY) _EDGE_PUSH_TALLY = {};
    var r = _EDGE_PUSH_TALLY.lightRun || (_EDGE_PUSH_TALLY.lightRun = { n: 0, runMax: 0 });
    r.n = Number(r.n || 0) + 1;
    r.runMax = Math.max(Number(r.runMax || 0), Math.max(0, ms));
  } catch (e) {}
  _edgePushFlush();
}

function _edgeLocked(fn, waitMs, label) {
  var lock = LockService.getScriptLock();
  var wait = (waitMs == null) ? 5000 : Number(waitMs);
  var kind = _edgeKindOf(label);
  var nested = false, owned = false, lockWaitMs = 0;
  try { nested = lock.hasLock() === true; } catch (eH) { nested = false; }
  var tw = Date.now();
  if (!nested) {
    owned = lock.tryLock(wait);
    //   ★設計112 I-EL1：取れなければ同じ実行の中でもう1回だけ待つ（all・fullSync 55秒・home 25秒）。2回目の例外は「取れなかった」に数える
    var retryMs = LB_EDGE_RETRY_MS.hasOwnProperty(kind) ? Number(LB_EDGE_RETRY_MS[kind]) : 0;
    if (!owned && retryMs > 0) {
      var got2 = false;
      try { got2 = lock.tryLock(retryMs) === true; } catch (eR) { got2 = false; }
      owned = got2;
      _edgeTallyRetry(kind, got2);
    }
    lockWaitMs = Date.now() - tw;
    if (!owned) {
      Logger.log('[edge] ほかの押し出しが動いているので今回は見送ります（' + (label || '?')
                 + '・' + Math.round(lockWaitMs / 1000) + '秒待ちました）');
      _edgeRecordLockSkip(label);
      _edgeTallySkip(kind);
      _edgePushFlush();   // ロックは持っていない
      return;
    }
  }
  var t0 = Date.now(), r, err = null, threw = false;
  //   設計100：自分で取ったときだけ、スイッチがオンなら段ごとに放せる文脈を立てる（入れ子・オフは今と同じ）
  //   ★設計112：打ち切り（RUN_STOP_MS）は待ち始めから数える＝取り直しで待った分だけ本体の持ち時間が減る（6分の上限）
  var ctx = (owned && _edgeYieldOn()) ? { lock: lock, held: true, runT0: tw, segT0: t0, segs: [], steps: {}, ex: {}, yields: 0, lost: false } : null;
  var prevCtx = _EDGE_LCTX;
  if (ctx) _EDGE_LCTX = ctx;
  try {
    try { r = fn(); }
    catch (eF) { err = eF; threw = true; }
    finally {
      var holdMs = Date.now() - t0;
      if (ctx) { _edgeSegClose(ctx); _EDGE_LCTX = prevCtx; _edgeTallyYieldRun(kind, ctx, holdMs, lockWaitMs, threw); }
      else _edgeTallyRun(kind, nested, holdMs, lockWaitMs, threw);   // メモリに確定（数・固定の名前・真偽値だけ）
    }
  } finally {
    //   ★自分で取ったときだけ放す。段の間で取り直せなかった（lost）なら持っていない＝放さない
    if (owned && !(ctx && ctx.lost)) { try { lock.releaseLock(); } catch (e) {} }
  }
  if (owned) _edgePushFlush();   // ★放した後に書く。入れ子は外側（作業依頼）が放した後に書く
  if (owned && typeof _lbLightStatFlush === 'function') { try { _lbLightStatFlush(); } catch (eL) {} }   // 設計92：写し・枠の大きさの数（resv:push:*・slots:*）も放した後に
  if (threw) throw err;           // 元の例外をそのまま
  return r;
}

function pushToEdgeAll(withHome) {
  if (withHome === undefined) withHome = true;
  if (!_edgeEnabled()) { Logger.log('EDGE_PUSH_ON が 1 ではないので何もしません'); return; }
  return _edgeLocked(function () { return _pushToEdgeAllImpl(withHome, false); }, null, 'all');
}

// 1日1回の完全同期。全行を書き直し、Google側から消えた行を消す。
//   ふだんの押し出しは「変わった行だけ」書くので、消す判断はここでまとめて行う。
function pushToEdgeFullSync() {
  if (!_edgeEnabled()) return;
  return _edgeLocked(function () { return _pushToEdgeAllImpl(true, true); }, null, 'fullSync');
}

function _pushToEdgeAllImpl(withHome, full) {
  var batchId = Date.now();
  var t0 = batchId, log = [];

  //   ★設計100：段の前でロックを放せる（スイッチ LB_PUSH_YIELD・文脈があるときだけ）。段の中（読み→送り）は1回の保持。
  //     取り直せなければ残りの段は走らせない（次の回が送る）。名簿は放した後に、使う段の保持の中で読み直す
  var _first = true, _stop = false, _cusAt = -1;
  var _rolesOk = {};   // 設計112：trainers・customers の段を送り始めた時刻（送れた段だけ）
  function step(name, fn, tag, needCustomers) {
    if (_stop) return;
    if (_EDGE_LCTX && _EDGE_LCTX.lost) { _stop = true; log.push('⏸ ' + name + ' 以降は見送り（ロックを持っていない）'); return; }   // 関門②：持っていないまま走らせない
    if (!_first) {
      if (!_edgeYield()) { _stop = true; log.push('⏸ ' + name + ' 以降は見送り（ロックを取り直せなかった）'); return; }
    }
    _first = false;
    var _ctx = _EDGE_LCTX;
    if (needCustomers && _ctx && _cusAt !== _ctx.yields) { customers = _edgeCustomers(); _cusAt = _ctx.yields; }
    var s = Date.now();
    try {
      var n = fn();
      log.push(name + ' ' + n + ' (' + (Date.now() - s) + 'ms)');
      if (tag === 'trainers' || tag === 'customers') _rolesOk[tag] = s;   // 設計112：例外なく送れた段だけ（_edgePost は 200 以外で例外）
    } catch (e) {
      log.push('❌ ' + name + ' 失敗: ' + (e && e.message));
    }
    if (tag && tag !== 'home') _edgeStepTally(_ctx, tag, Date.now() - s);   // home は読みと送りを別に記録（_edgePushHome）
  }

  var customers = _edgeCustomers();
  if (_EDGE_LCTX) _cusAt = _EDGE_LCTX.yields;
  var _payCr = null;   // 設計75：計算入力の段が送った契約行（支払いの写しの段がこの回の分だけ使う）

  step('trainers',     function () { return _edgePushRowsF('trainers', _edgeTrainers(), batchId, { scope: 'all', deleteStale: full }); }, 'trainers');
  step('customers',    function () { return _edgePushRowsF('customers', _edgeCustomersForPush(customers), batchId, { scope: 'all', deleteStale: full }); }, 'customers', true);
  step('reservations', function () {
    //   ★設計45：番号は台帳を読む前に読む。走査した会員（予約0件の会員を含む）を coveredCustomers で示す
    var _cv = _edgeCoversSeqNow();
    var _rv = _edgeReservations();
    var _cov = (_cv != null) ? _edgeCoveredCustomers(customers, _rv) : null;
    return _edgePushRowsF('reservations', _rv, batchId, { scope: 'all', deleteStale: full, coversSeq: _cov ? _cv : null, coveredCustomers: _cov });
  }, 'reservations', true);
  // ★固定枠だけは、ふだんの同期でも消す（2026-10-03・Codexの最終判定）。
  //   固定枠の削除はシートから行ごと消えるため、押し出す側に「消えた」という情報が残らない。
  //   日次4時の完全同期まで待つと、**削除したのに丸一日「まだ固定枠がある」と見える。**
  //   件数が少なく（顧客ごとに数件）、全件を毎回送っているので、ここで消して問題ない。
  //   元データが読めなかったときは _edgeRecurring が null を返して送信ごと中止する。
  //   0件だった場合は Worker 側が EMPTY_SOURCE で削除を止める（全消しを防ぐ）。
  //   ★0件でも消す（allowEmpty）。最後の1件を消したとき、次の同期は0件になる。
  //     受け取る側は事故を疑って0件では消さないので、ここで「本当に0件だ」と名乗らないと
  //     **最後の固定枠だけが永久に残る**（2026-10-03・Codexの再判定）。
  //     名乗ってよいのは、読めなかったときに null を返して送信ごと中止するから。
  step('recurring',    function () { return _edgePushRowsF('recurring', _edgeRecurring(), batchId, { scope: 'all', deleteStale: true, allowEmpty: true }); }, 'recurring');
  //   ★枠はここから送らない（2026-10-11・関門②の指摘）。
  //
  //     枠は専用の同期（pushToEdgeSlots・10分ごと）が、作り直してから世代のガードを
  //     通して送る。ここから素のキャッシュを送ると、**そのガードを迂回して
  //     新しい枠を古いキャッシュで巻き戻せる**。
  //     15分同期は10分同期と重複しているだけなので、外して問題ない。
  //
  //     完全同期（4時）だけは残す：Google側から消えたトレーナーの行を
  //     落とせるのはこの経路だけ（deleteStale）。ただし**同じガードを通す**。
  //   ★枠はここから送らない（2026-10-11・関門②の指摘）。
  //
  //     完全同期だけ残して「消えたトレーナーの行を落とす」役にしようとしたが、
  //     この経路はトレーナー別キャッシュを**順番に読む**ので、
  //     その間に別の実行が作り直すと**混ざった集合**になる。
  //     しかも枠は全トレーナー共通の施設の空きを引いて作るので、
  //     混ざった集合は「全体として一度も実在しなかった状態」になり得る。
  //
  //     10分ごとの専用同期は、全トレーナーぶんを**1回で作った自己完結の集合**を送る。
  //     そこで deleteStale を立てれば、消えたトレーナーの行もそこで落ちる。
  //     ＝枠を送る経路は専用同期の1本だけになり、例外経路が無くなる。
  step('body',         function () { return _edgePushRowsF('body', _edgeBodyRows(), batchId, { scope: 'all', deleteStale: full }); }, 'body');
  // 残数計算の入力。★設計116（2026-12-22）：3つの段に分ける（予約 → 棚卸し → 契約＋支払いの写し）
  //   ・12/22 実測：1段（4つの入力）で ScriptLock を最長125秒持っていた。主因は契約の読みが会員の数だけ
  //     繰り返されていたこと（_lbContractRowsAll は 5分のキャッシュ 'lb_contract_all' に頼るが、100KB を超えると
  //     入らず、会員ごとに請求ブックを開き直す）。契約は段の頭で1回だけ読み（_LB_CONTRACT_PRELOAD）、全員に配る。
  //   ・★I-CS1 を守る：各段の「読み→送り」は1回の途切れない保持の中（ロックの外へ出すのは段の間だけ）。
  //     送りはロックの外へ出さない（D1 の会員ごとの作り直し /quota/rebuild がロックの中で同じ表を書く。
  //     ロックの外で送ると、古い読みがその後に届いて新しい入力を上書きしうる・ops/design/116）。
  //   ・段の間で書き込みが入っても、各段はその段の保持の中で読んだ「今」を送る（古い読みを後から送らない）。
  //   ・スイッチ LB_PUSH_YIELD がオフなら段の間で放さない＝今と同じ1回の保持（契約の読みが1回になるだけ）
  var _calcOk = { resv: false, open: false };
  step('計算入力（予約）', function () {
    return _edgeWithSheetCache(function () {
      var b = _edgePushRowsF('calcReservations', _edgeCalcReservations(), batchId, { scope: 'all', deleteStale: full });
      _calcOk.resv = true;
      return '予約' + b;
    });
  }, 'calc_resv');
  step('計算入力（棚卸し）', function () {
    return _edgeWithSheetCache(function () {
      var o = _edgePushRowsF('opening', _edgeOpening(customers), batchId, { scope: 'all', deleteStale: full });
      _calcOk.open = true;
      return '棚卸し' + o;
    });
  }, 'calc_open', true);
  step('計算入力（契約）', function () {
    return _edgeWithSheetCache(function () {
      return _edgeWithContractPreload(function () {
        var cr = _edgeCalcContracts(customers);
        var a = _edgePushRowsF('calcContracts', cr, batchId, { scope: 'all', deleteStale: full });
        var m = (_edgeCalcContracts._meta || []);
        if (m.length) _edgePushRowsF('calcMeta', m, batchId, { scope: 'all', deleteStale: full });
        //   ★3つの段とも送れた回だけ（どれかが失敗したら支払いの写しは送らない＝Worker は回の不一致で確認が要るに倒す）
        if (_calcOk.resv && _calcOk.open) _payCr = cr;
        return '契約' + a;
      });
    });
  }, 'calc', true);
  //   ★設計75：支払いの写し。独立した段（失敗しても上の入力は止まらない）・同じ batchId
  //   ★設計100：契約の段と同じ保持に置く（その回の契約の行を使う）＝この段の前では放さない
  _first = true;
  step('支払いの写し', function () {
    if (!_payCr) { _edgePayStat('noInput'); return '見送り（計算入力が送れなかった）'; }   // ★設計75 §16：数える（点検が「止まった」と取り違えない）
    return _edgePushPaySnapshot(batchId, customers, _payCr);
  }, 'pay');
  if (withHome) {
    step('home',       function () { return _edgePushHome(customers, batchId, t0, log, full); }, 'home', true);
  }

  //   ★設計112 I-EL2：役割の写しが両方送れた回だけ、ロックを持っている間に時刻を書く（新しいときだけ）
  if (_rolesOk.trainers && _rolesOk.customers) {
    try { _edgeRolesNote(Math.min(_rolesOk.trainers, _rolesOk.customers)); } catch (eRn) { log.push('役割の写しの印を書けません'); }
  }
  var _line = '[edge] ' + log.join(' / ') + ' 合計 ' + (Date.now() - t0) + 'ms';
  Logger.log(_line);
  return _line;
}

// 作業の受け渡しで使う版（文字列を返す）
function pushToEdgeAllText() {
  var r = pushToEdgeAll();
  return String(r == null ? '（EDGE_PUSH_ON が 1 ではないため何もしませんでした）' : r);
}

// 枠だけを短い間隔で押し出す（予約の反映を早くするため）
function pushToEdgeSlots(e) {
  if (!_edgeEnabled()) return 'EDGE_OFF';
  var _t0Slots = Date.now();
  //   ★設計112b I-ES1：10分ごとのトリガーの回か（時間主導のトリガーは第1引数にイベント＝triggerUid が文字）。
  //     手・設計42（_lbCalSlotsAfter）・連続ルールの切り替えは引数なし＝tick にも OPEN にも触らない
  var _tick = (typeof e === 'object' && e !== null && typeof e.triggerUid === 'string');
  var _unfinished = _tick ? _edgeSlotsTickOpen(_t0Slots) : false;
  var _buildFail = false, _tBuild = 0, r, _threw = false;
  try {

  //   ★順番が大事（2026-10-11・関門②の指摘）。
  //
  //     ① 共有ロックの**外**で枠を作り直す（重い：カレンダー読み＋キャッシュ＋公開シート）
  //     ② 共有ロックを取って、作りたてを**送るだけ**（軽い：約2秒）
  //
  //     逆にすると、重い作り直しのあいだロックを握り続け、
  //     15分ごとの押し出しと4時の完全同期が5秒で諦めて見送る。
  //   ★作った枠そのものを持ち回す（2026-10-11・関門②の指摘）。
  //
  //     はじめは「作り直す → キャッシュを読み直して送る」と書いた。だがそれでは
  //     **送る枠と builtAt が別のスナップショットになり得る**：
  //       ・buildAndCacheSlots はキャッシュ保存の失敗を**握りつぶして正常に返る**
  //         → 古いキャッシュを読み、いまの時刻を付けて送る
  //         ＝「古い枠なのに新しい」と見える。見張りが逆に倒れる
  //       ・作り直してからロックを取るまでに warmupCache が同じキャッシュを上書きし得る
  //     戻り値をそのまま送れば、どちらも起きない。
  var builtSlots = null;
  var builtAt = 0;
  var readStartAt = 0;
  try {
    builtSlots = buildAndCacheSlots();
    //   ★カレンダーを読み終えた時刻（キャッシュ・公開シートを書く前の時刻）。
    //     Script Properties を読み直さない。読み直すと別の実行の時刻になる。
    builtAt = Number(LB_SLOTS_BUILT_AT_LOCAL || 0);
    //   ★読み始めた時刻（設計43 B）。作り直せたときだけ持つ（作れなければ 0＝写しに載せない＝Worker は確かめられない）
    readStartAt = Number(LB_SLOTS_READ_START_LOCAL || 0);
  } catch (e) {
    //   作り直せなくても押し出しは続ける。前のキャッシュが出る。
    //   古い枠が出るのは「枠が1つも出ない」より軽い（予約できなくなるのを防ぐ）。
    _buildFail = true;
    Logger.log('[edge] 枠を作り直せませんでした（前のキャッシュで押し出します）: ' + (e && e.message));
  }

  //   ★所要時間を残す（2026-10-11・関門②の指摘）。
  //     「作り直し」「ロック待ち」「送信」の合計がこの実行の6分枠を使う。
  //     既存の _wlap はカレンダー読みまでしか測っておらず、
  //     キャッシュ保存・公開シート更新・送信が入っていない。
  //     ★測らずに「6分に遠い」と言わない（前の版でそう書いて指摘された）。
  _tBuild = Date.now() - _t0Slots;
  var _tLock0 = Date.now();

  //   ★90秒待つ。15分ごとの押し出しは約43秒かかる。
  //     5秒で諦めると「次は10分後」になり、カレンダーの編集が最大30分届かない。
  //     ここで待つのは**送るだけ**なので、作り直しを待たせない。
  if (!builtSlots) readStartAt = 0;   // 前のキャッシュで送る回は読み始めを名乗らない
  r = _edgeLocked(function () { return _pushToEdgeSlotsImpl(builtAt, builtSlots, readStartAt); }, 90000, 'slots');

  var _timing = '作り直し=' + _tBuild + 'ms / ロック待ち＋送信=' + (Date.now() - _tLock0) + 'ms'
    + ' / 合計=' + (Date.now() - _t0Slots) + 'ms';
  //   ★Property は「いまどうか」、ログは「分布」。両方に残す（2026-10-11・関門②の指摘）。
  //     Property は最後の1回しか残らないので、p95や最大を出せない。
  Logger.log('[edge] 枠の所要時間 ' + _timing);
  try { PropertiesService.getScriptProperties().setProperty('LB_SLOTS_TIMING', _timing + ' @' + Date.now()); }
  catch (e) {}
  } catch (eRun) { _threw = true; throw eRun; }
  finally {
    //   ★設計112b I-ES1：結果を種類ごとに数える（例外で終わった回も）。6分の打ち切りではここに来ない＝次の10分の回が unfinished に数える
    _edgeSlotsNoteOut(_threw ? 'err' : _edgeSlotsOutcome(r), { tick: _tick, unfinished: _unfinished, buildFail: _buildFail,
      buildMs: _tBuild, runMs: Date.now() - _t0Slots, t0: _t0Slots });
  }
  //   ★設計42：結果を状態で返す。_edgeLocked が undefined を返した＝ロックを取れず見送った
  return (r === undefined) ? 'LOCK_SKIP' : r;
}

// ============================================================
// 設計112b（2026-12-21 夜・ops/design/112-edge-lock-skip.md 追記 112b）
//   空き枠の写しが 18:13〜19:08・19:37〜20:55 に届かなかった。経路（見送り・作り直しの例外・送信の失敗・6分の打ち切り）を
//   区別する数が無かった（slots.n は送れなくても増える）。結果を種類ごとに数え、25分より古ければオーナーへ1通
// ============================================================
var LB_SLOTS_OUT = {
  LAST_PROP: 'LB_SLOTS_LAST_OUT',     // '結果の名前|時刻|全体ms|作り直しms'（固定の名前と数だけ）
  OPEN_PROP: 'LB_SLOTS_TICK_OPEN',    // 10分ごとの回が始めに書く自分の開始時刻（最後に自分の値なら消す）
  MAIL_PROP: 'LB_EDGE_SLOTS_MAIL',    // '知らせた時点の LB_SLOTS_PUSHED_AT|日(JST)|その日の通数'（役割の写しとは別）
  ALERT_MS: 25 * 60000,               // 画面の古さの線 20分（worker slots.js CACHE_STALE_MS）＋1回の見送り＝2回続けて届かない
  MAIL_MAX_DAY: 3,
  FIELD: { sent: 'sent', stale: 'sStale', unknown: 'sUnknown', recFail: 'sRecFail', err: 'sErr' }   // skip は既存の slots.skip
};
//   pushToEdgeSlots の戻り値の名前（純粋）。ここに無い値は err
function _edgeSlotsOutcome(r) {
  if (r === undefined) return 'skip';
  if (typeof r === 'number' && isFinite(r)) return 'sent';
  if (typeof r === 'string' && /^\d+件(中\d+件を書込|$)/.test(r)) return 'sent';
  if (r === 'STALE_SNAPSHOT') return 'stale';
  if (r === 'UNKNOWN_SNAPSHOT') return 'unknown';
  if (r === 'RECORD_FAILED') return 'recFail';
  return 'err';
}
//   10分ごとの回の始め：前の回の印が残っていれば（最後まで来なかった）真。自分の開始時刻を書く
function _edgeSlotsTickOpen(t0) {
  try {
    if (LockService.getScriptLock().hasLock() === true) return false;   // ロックの中では書かない（10分の回はロックの外から始まる）
    var p = PropertiesService.getScriptProperties();
    var prev = String(p.getProperty(LB_SLOTS_OUT.OPEN_PROP) || '');
    p.setProperty(LB_SLOTS_OUT.OPEN_PROP, String(t0));
    return prev !== '';
  } catch (e) { return false; }
}
//   結果を溜めて（ロックを持っていなければ）書く。例外は外へ出さない（写しの結果を変えない）
function _edgeSlotsNoteOut(out, o) {
  try {
    if (!_EDGE_PUSH_TALLY) _EDGE_PUSH_TALLY = {};
    var t = _EDGE_PUSH_TALLY.slotsOut || (_EDGE_PUSH_TALLY.slotsOut = {});
    var f = LB_SLOTS_OUT.FIELD[out];
    if (f) t[f] = Number(t[f] || 0) + 1;
    if (o.tick) t.tick = Number(t.tick || 0) + 1;
    if (o.unfinished) t.unfinished = Number(t.unfinished || 0) + 1;
    if (o.buildFail) t.buildFail = Number(t.buildFail || 0) + 1;
    t.buildMax = Math.max(Number(t.buildMax || 0), Math.max(0, Number(o.buildMs) || 0));
    t.runMax = Math.max(Number(t.runMax || 0), Math.max(0, Number(o.runMs) || 0));
  } catch (e) {}
  //   ★ロックを持っていれば何も書かない（溜めるだけ・外側の持ち主が放した後に書く＝作業依頼の _ejPushFlush・関門②）
  var held = false;
  try { held = LockService.getScriptLock().hasLock() === true; } catch (eH) { held = false; }
  if (held) return;
  try {
    var p = PropertiesService.getScriptProperties();
    p.setProperty(LB_SLOTS_OUT.LAST_PROP, out + '|' + Date.now() + '|' + Math.round(Number(o.runMs) || 0) + '|' + Math.round(Number(o.buildMs) || 0));
    //   ★自分の開始時刻のときだけ消す（遅れて終わった古い回が新しい回の印を消さない・関門① 中4）
    if (o.tick && String(p.getProperty(LB_SLOTS_OUT.OPEN_PROP) || '') === String(o.t0)) p.deleteProperty(LB_SLOTS_OUT.OPEN_PROP);
  } catch (e2) {}
  _edgePushFlush();
}
//   見張り（設計112b I-ES2）。pushToEdgeLight の lbEdgeRolesWatch の直後（別の try）から。戻り値は固定の文字（検査用）
function lbEdgeSlotsWatch(nowMs) {
  var now = (typeof nowMs === 'number') ? nowMs : Date.now();
  if (!_edgeEnabled()) return 'edge_off';
  var p = PropertiesService.getScriptProperties();
  var at = Number(p.getProperty(LB_SLOTS_PUSHED_AT_PROP) || 0);
  if (!(isFinite(at) && at > 0)) return 'no_record';
  var age = now - at;
  if (age < LB_SLOTS_OUT.ALERT_MS) return 'fresh';
  if (p.getProperty(LB_EDGE_ROLES.OFF_PROP) === '0') return 'off';   // 役割の写しと共通のスイッチ
  var day = Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'yyyy-MM-dd');
  var m = String(p.getProperty(LB_SLOTS_OUT.MAIL_PROP) || '').split('|');
  if (Number(m[0]) === Math.floor(at)) return 'already';
  var dayN = (m[1] === day) ? Number(m[2] || 0) : 0;
  if (!(isFinite(dayN) && dayN >= 0)) dayN = 0;   // 壊れた記録で黙らない
  if (!(dayN < LB_SLOTS_OUT.MAIL_MAX_DAY)) return 'capped';
  var to = (typeof _lbAlertEmail === 'function') ? _lbAlertEmail() : '';
  if (!to) return 'no_to';
  var last = String(p.getProperty(LB_SLOTS_OUT.LAST_PROP) || '').split('|');
  var lastName = /^(sent|skip|stale|unknown|recFail|err)$/.test(last[0] || '') ? last[0] : '記録なし';
  var lastHm = Number(last[1]) > 0 ? Utilities.formatDate(new Date(Number(last[1])), 'Asia/Tokyo', 'M/d HH:mm') : '';
  var open = String(p.getProperty(LB_SLOTS_OUT.OPEN_PROP) || '') !== '';
  var hm = Utilities.formatDate(new Date(at), 'Asia/Tokyo', 'M/d HH:mm');
  var min = Math.floor(age / 60000);
  var subject = '【予約システム】予約画面の空き時間の写しが ' + min + '分 更新されていません';
  var body = '空き時間の写し（GAS から Worker へ10分ごと・pushToEdgeSlots）が、' + hm + ' を最後に ' + min + '分 届いていません。\n'
    + '20分を超えると、お客様の予約画面の空き時間は GAS から読み直すため遅くなります（表示は正しいまま）。\n\n'
    + '最後の回の結果: ' + lastName + (lastHm ? '（' + lastHm + '）' : '') + (open ? '・最後まで終わっていない回があります（6分の上限の疑い）' : '') + '\n'
    + '（skip＝ほかの処理がロックを握っていて見送り／unknown＝カレンダーから枠を作り直せなかった／err＝送信か組み立ての失敗）\n\n'
    + '戻し方：GAS エディタで pushToEdgeSlots を1回実行してください（約1分）。\n'
    + '原因を見るには：実行数の画面で pushToEdgeSlots の状態（完了／失敗／時間超過）と、ログの [edge] の行を見てください。\n\n'
    + '（このメールは古い状態1回につき1通・1日' + LB_SLOTS_OUT.MAIL_MAX_DAY + '通まで。止めるには Script Property LB_EDGE_STALE_MAIL を 0 に。版 ' + String(LB_EDGE_BUILD).slice(0, 11) + '）';
  try { GmailApp.sendEmail(to, subject, body); } catch (eM) { Logger.log('[edge] 空き枠の写しの古さのメールに失敗: ' + ((eM && eM.name) || 'Error')); return 'mail_fail'; }
  try { p.setProperty(LB_SLOTS_OUT.MAIL_PROP, Math.floor(at) + '|' + day + '|' + (dayN + 1)); } catch (eS) {}
  return 'sent';
}
var LB_SLOTS_PUSHED_AT_PROP = 'LB_SLOTS_PUSHED_AT';   // 最後に枠を押し出せた時刻（★成功だけ）

var LB_SLOTS_LAST_BUILT_PROP = 'LB_SLOTS_LAST_PUSHED_BUILT_AT';   // 最後に送れたスナップショットの時刻

/**
 * 枠を送る。**枠を送る経路はここだけにする**（2026-10-11・関門②の指摘）。
 *
 *   ★なぜ1本にするのか
 *     はじめはガードを枠専用の同期（10分）にだけ置いた。だが枠は
 *     15分同期・4時の完全同期からも送られていて、**そちらはガードを通らなかった**。
 *     ＝専用同期が新しい枠を送った直後に、15分同期が古いキャッシュを送って巻き戻せた。
 *
 *   ★巻き戻さない仕組み
 *     ロックの外で枠を作るので「作り終えた順」と「ロックを取れた順」は一致しない。
 *       実行A 作る(100) / 実行B 作る(200) / B が先に送る / A があとから 100 を送る
 *     ＝消したはずのブロックが「空き」に戻って見える。だから世代を比べる。
 *
 *   ★記録は**送る前**に書く（関門②の指摘）。
 *     あとに書くと「送れたのに記録に失敗した／直後に実行が終わった」ときに
 *     記録が古いまま残り、より古いスナップショットが通る窓が開く。
 *     先に書いても止まらない：比較は `<` なので同じ世代の再送は通り、新しい世代も通る。
 *
 *   @param builtAt    その枠がいつのカレンダーか（0＝分からない）
 *   @param builtSlots 作りたての枠（無ければキャッシュから読む）
 *   @param opts       { batchId, deleteStale }
 */
function _edgeSendSlots(builtAt, builtSlots, opts) {
  opts = opts || {};
  var batchId = opts.batchId || Date.now();

  var last = 0;
  try { last = Number(_edgeProp(LB_SLOTS_LAST_BUILT_PROP) || 0); } catch (e0) { last = 0; }
  if (last > 0) {
    if (builtAt > 0 && builtAt < last) {
      Logger.log('[edge] 枠は送りません（これより新しいものを既に送っています: '
                 + builtAt + ' < ' + last + '）');
      return 'STALE_SNAPSHOT';
    }
    //   builtAt が 0 ＝ どの時点の枠か分からない（作り直しに失敗して前のキャッシュを使った）。
    //   既に分かっている世代を送れているなら、**分からないもので上書きしない**。
    //   止まりはしない：ウォームアップが作り直せば記録が進み、次の回で送れる。
    if (!(builtAt > 0)) {
      Logger.log('[edge] 枠は送りません（いつの枠か分からないため・既に ' + last + ' を送っています）');
      return 'UNKNOWN_SNAPSHOT';
    }
  }

  //   ★送る前に記録する。
  if (builtAt > 0) {
    try { PropertiesService.getScriptProperties().setProperty(LB_SLOTS_LAST_BUILT_PROP, String(builtAt)); }
    catch (e1) {
      //   記録できないなら送らない。送ると、次に古いものが通る窓が開く。
      Logger.log('[edge] 枠は送りません（世代を記録できませんでした: ' + (e1 && e1.message) + '）');
      return 'RECORD_FAILED';
    }
  }

  _LB_SLOTS_CONSEC_BUILT = '';
  var n = _edgePushRowsF('slots', _edgeSlotRows(builtAt, builtSlots, opts.readStartAt), batchId,
                         { scope: 'all', deleteStale: !!opts.deleteStale });
  try { PropertiesService.getScriptProperties().setProperty(LB_SLOTS_PUSHED_AT_PROP, String(Date.now())); }
  catch (e2) {}
  //   ★送れた（_edgePushRowsF が例外を投げずに戻った）ときだけ、写しのモードを記録する（設計18・点検用）
  if (_LB_SLOTS_CONSEC_BUILT) {
    try { PropertiesService.getScriptProperties().setProperty('LB_SLOTS_CONSEC_SENT', _LB_SLOTS_CONSEC_BUILT + '|' + Date.now()); } catch (eCs) {}
  }
  return n;
}

function _pushToEdgeSlotsImpl(builtAt, builtSlots, readStartAt) {
  try {
    //   ★deleteStale を立てる（2026-10-11）。枠を送るのはここだけになったので、
    //     Google側から消えたトレーナーの行を落とすのもここの役目になる。
    //     送るのは全トレーナーぶんを1回で作った自己完結の集合なので安全。
    //     0件のときは受け取る側が EMPTY_SOURCE で削除を止める（全消しを防ぐ）。
    var n = _edgeSendSlots(builtAt, builtSlots, { batchId: Date.now(), deleteStale: true, readStartAt: readStartAt });
    Logger.log('[edge] 枠 ' + n);
    return n;   // 件数／STALE_SNAPSHOT／UNKNOWN_SNAPSHOT／RECORD_FAILED（設計42）
  } catch (e) { Logger.log('[edge] 枠の押し出しに失敗: ' + (e && e.message)); return 'ERROR'; }
}

function pushToEdgeLight() {
  var t0 = Date.now();
  try { _lbContractStatusUpgrade(); } catch (eUp) { Logger.log('[cstat] 例外'); }   // 設計88：押し出しの前に契約状況を上げる
  // ★それぞれ別の try で囲む（2026-10-08・Codex関門②）。
  //   以前は押し出しのあとに二重書きを呼んでいた。**押し出しが落ちると
  //   二重書きの心拍まで届かない。**「15分ごとに必ず再送する」が嘘になる。
  try { pushToEdgeAll(false); } catch (e) { Logger.log('[edge] 押し出しで例外: ' + (e && e.message)); }
  //   ★設計112：写しが25分より古ければオーナーへ1通（押し出しの直後＝後段が長くても遅れない・別の try）
  try { lbEdgeRolesWatch(); } catch (e) { Logger.log('[edge] 写しの古さの見張りで例外'); }
  //   ★設計112b：空き枠の写しが25分より古ければオーナーへ1通（別の try）
  try { lbEdgeSlotsWatch(); } catch (e) { Logger.log('[edge] 空き枠の写しの古さの見張りで例外'); }
  try { _edgeHealJobTrigger(); } catch (e) { Logger.log('[edge] 見回りの回復で例外: ' + (e && e.message)); }
  //   ★遅れている会員を拾ってキューに積む（2026-10-11・設計16）。
  //     drain の**前**に置く。積んだぶんがこの回の drain で処理され始める。
  //     ★キューが空かどうかを条件にしない。`todo` が空でも「全員が取り置き中」のことがあり、
  //       キューが空にならない運用では修復が永久に走らない（関門①の指摘）。
  //     ★別の try で囲む。ここが落ちても drain は動かす。
  try { lbDwPullBehind(); } catch (e) { Logger.log('[dw] 遅れている会員の巡回で例外: ' + (e && e.message)); }
  // 二重書きの心拍：速い道（_lbCalSyncAfterWrite）が働かなかったぶんを15分ごとに拾う。
  //   新しいトリガーを作らないためにここへ相乗りする（上限20本・設計第4節）。
  try { lbDualWriteDrain(); } catch (e) { Logger.log('[dw] 心拍で例外: ' + (e && e.message)); }
  //   ★保全部隊への心拍（会社の決定0208）。1時間に1回まで・開始から3分を超えた回は見送る（写しの鮮度が本業）。最後に・別の try で
  try { lbSquadBeat(t0); } catch (e) { Logger.log('[squad] 心拍で例外'); }
  //   ★設計90：体験の記録を D1 へ（rev が送った印より大きい行だけ・1回50行・LB_TRIAL_LOG が on のときだけ）。最後に・別の try で
  try { lbTrialPushRows(); } catch (e) { Logger.log('[trial] 写しで例外'); }
  //   ★設計105 改訂8：受付を止めたまま90分を超えたらオーナーへメール（別の try）
  try { lbResvFreezeWatch(); } catch (e) { Logger.log('[resv] 止めたままの見張りで例外'); }
  //   ★設計112 §5：light の全体の長さ（取り直しの待ち・本体・後段）。日次点検 light_run_long
  try { _edgeLightRunNote(Date.now() - t0); } catch (e) {}
}

// 見回り（1分ごと）が消えていたら作り直す。
//   見回りは連続して届かないと自分を止める（実行枠を守るため）。
//   そのままだと再開に人の手が要るので、既に動いているこの押し出しから戻す。
//   ★新しい入口は増えない。既存のトリガーから動くだけ。
function _edgeHealJobTrigger() {
  try {
    if (_edgeProp('EDGE_JOB_ON') !== '1') return;      // そもそも使っていない
    if (!_edgeProp('EDGE_URL') || !_edgeProp('EDGE_SECRET')) return;   // 設定が無ければ戻さない
    var all = ScriptApp.getProjectTriggers();
    for (var i = 0; i < all.length; i++) {
      if (all[i].getHandlerFunction() === 'edgeJobPoll') return;       // 生きている
    }
    ScriptApp.newTrigger('edgeJobPoll').timeBased().everyMinutes(1).create();
    PropertiesService.getScriptProperties().setProperty('EDGE_JOB_FAILS', '0');
    Logger.log('[edge] 見回りが止まっていたので戻しました');
  } catch (e) { /* 戻せなくても押し出しは止めない */ }
}

// 残数だけ
function pushToEdgeHome() {
  var t0 = Date.now();
  if (!_edgeEnabled()) {
    //   ★押し出しが止まっていても、期限切れ・前日の掃除・月初の心拍は要る（比べはしない）
    try { _edgeMaybeShadowSweep({ pushOk: false, reason: 'EDGE_OFF', startedAt: t0 }); } catch (e) {}
    return { ok: false, reason: 'EDGE_OFF' };
  }
  var pushed = _edgeLocked(_pushToEdgeHomeImpl, null, 'home');   // 設計47：記録の名前（無いと OTHER に入る）
  //   ★shadow を毎日まとめて取る（設計19）。**ロックを離した後**・押し出しの成否にかかわらず必ず呼ぶ
  //     （期限切れ・前日の掃除・月初の心拍は成否と関係なく要る）。比べる処理だけが成功時に限られる
  try { _edgeMaybeShadowSweep({ pushOk: !!(pushed && pushed.ok === true), startedAt: t0 }); }
  catch (e) { Logger.log('[sweep] 例外: ' + (e && e.message)); }
  return pushed;
}
function _pushToEdgeHomeImpl() {
  var t0 = Date.now(), log = [];
  var customers = _edgeCustomers();
  try {
    var n = _edgePushHome(customers, t0, t0, log);
    Logger.log('[edge] 残数 ' + n + ' (' + (Date.now() - t0) + 'ms) ' + log.join(' '));
    return { ok: true, result: n };   // ★成否を返す（設計19：成功したときだけ比べる）
  } catch (e) {
    Logger.log('[edge] 残数の押し出しに失敗: ' + (e && e.message));
    return { ok: false, reason: String((e && e.message) || e) };
  }
}

// ============================================================
// shadow を毎日まとめて取る（sweep）・設計19（第8版・関門①を9往復で通過）
//   ★作り直さない。食い違いはそのまま記録され、合格を止める。
//   ★5〜7時（予約がほぼ入らない・日付の境目から遠い）。月の1日は計画的に見送る
//   ★同時に1つだけ（リース）。状態は STATE（カーソル・再試行・数）／DAY（完了した日）／LAST（心拍）
// ============================================================
var LB_SWEEP = {
  STATE: 'LB_SHADOW_SWEEP_STATE', DAY: 'LB_SHADOW_SWEEP_DAY', LEASE: 'LB_SHADOW_SWEEP_LEASE', LAST: 'LB_SHADOW_SWEEP_LAST',
  HOUR_FROM: 5, HOUR_TO: 7, LEASE_MS: 10 * 60000, DEADLINE_MS: 300000, MIN_LEFT_MS: 30000, MAX_PAGES: 12, PAGE: 4
};
function _sweepRead(k) { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(k) || 'null'); } catch (e) { return null; } }
//   ★「無い」と「壊れている」を分ける（関門②）。壊れた STATE を「無い」とみなすと、最初からやり直して
//     再試行の会員とカーソルを上書きで失う
function _sweepReadSafe(k) {
  var raw = PropertiesService.getScriptProperties().getProperty(k);
  if (!raw) return { ok: true, value: null };
  try {
    var v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Object.prototype.toString.call(v) === '[object Array]') return { ok: false, reason: 'BAD_SHAPE' };
    return { ok: true, value: v };
  } catch (e) { return { ok: false, reason: 'BAD_JSON' }; }
}
//   ★形まで確かめる（関門②）。JSON として読めても、項目の型が違えば壊れている
function _sweepReadLease() {
  var r = _sweepReadSafe(LB_SWEEP.LEASE);
  if (!r.ok || r.value == null) return r;
  var v = r.value;
  if (typeof v.token !== 'string' || !v.token || typeof v.until !== 'number' || !isFinite(v.until)) return { ok: false, reason: 'BAD_LEASE_SHAPE' };
  return r;
}
function _sweepReadState() {
  var r = _sweepReadSafe(LB_SWEEP.STATE);
  if (!r.ok || r.value == null) return r;
  var v = r.value;
  var arrOk = Object.prototype.toString.call(v.retry) === '[object Array]';
  var num = function (x) { return typeof x === 'number' && isFinite(x); };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v.day || '')) || typeof v.after !== 'string' || typeof v.listDone !== 'boolean'
      || !arrOk || !v.retry.every(function (x) { return typeof x === 'string'; })
      || !num(v.completed) || !num(v.terminal) || !num(v.diffs)
      || !v.why || typeof v.why !== 'object' || Object.prototype.toString.call(v.why) === '[object Array]') {
    return { ok: false, reason: 'BAD_STATE_SHAPE' };
  }
  return r;
}
function _sweepLast(o) {
  o.at = Date.now();
  try { PropertiesService.getScriptProperties().setProperty(LB_SWEEP.LAST, JSON.stringify(o)); } catch (e) {}
}
// 短い ScriptLock の中で、リースが自分（token）か空・期限切れなら fn を実行する
function _sweepWithLease(token, fn, take) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return false;
  try {
    var Ls = _sweepReadLease();
    if (!Ls.ok) return false;                                  // ★壊れたリースは「空」とみなさない（点検が STATE/LAST で気づく）
    var L = Ls.value;
    var live = L && Number(L.until) > Date.now();
    if (live && L.token !== token) return false;              // ★別の実行が持っている
    if (!live && !take) return false;                          // ★自分のリースが切れた＝もう書かない
    if (take) PropertiesService.getScriptProperties().setProperty(LB_SWEEP.LEASE, JSON.stringify({ token: token, until: Date.now() + LB_SWEEP.LEASE_MS }));
    fn();
    return true;
  } finally { lock.releaseLock(); }
}
function _sweepCall(q, skip) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var qs = '?sweep=1&limit=' + LB_SWEEP.PAGE
         + (q.only ? '&only=' + encodeURIComponent(q.only.join(',')) : '&after=' + encodeURIComponent(q.after || ''))
         + '&skip=' + encodeURIComponent((skip || []).join(','));
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/quota/status' + qs, {
    method: 'get', headers: { 'X-Ingest-Secret': secret }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('sweep が失敗（HTTP ' + res.getResponseCode() + '）');
  return JSON.parse(res.getContentText());
}

function _edgeMaybeShadowSweep(o) {
  o = o || {};
  var t0 = Number(o.startedAt) || Date.now();
  var p = PropertiesService.getScriptProperties();
  var now = new Date(), tz = SETTINGS.TIMEZONE;
  var today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  var hour = Number(Utilities.formatDate(now, tz, 'H'));
  var dom = Number(Utilities.formatDate(now, tz, 'd'));
  var stS = _sweepReadState();
  if (!stS.ok) {
    //   ★壊れた状態は上書きしない。比べない。心拍に残して点検で知らせる
    var lb = _sweepRead(LB_SWEEP.LAST);
    if (!(lb && lb.day === today && lb.result === 'STATE_BROKEN')) _sweepLast({ result: 'STATE_BROKEN', day: today, reason: stS.reason });
    return { skipped: 'STATE_BROKEN' };
  }
  var st = stS.value;
  var lastL = _sweepRead(LB_SWEEP.LAST);
  function summary(s0, result, day) {
    return { result: result, day: day, completed: (s0 && s0.completed) || 0, terminal: (s0 && s0.terminal) || 0,
             retry: ((s0 && s0.retry) || []).length, listDone: !!(s0 && s0.listDone), diffs: (s0 && s0.diffs) || 0,
             target: (s0 && s0.target) || null, why: (s0 && s0.why) || {} };
  }
  // ① 前日以前の未完了 → expired を残して状態を捨てる（★時間帯の判定より先）
  if (st && st.day && st.day !== today) {
    var cleared = _sweepWithLease('_clear', function () {
      if (p.getProperty(LB_SWEEP.DAY) !== st.day && !(lastL && lastL.day === st.day && lastL.result === 'expired')) _sweepLast(summary(st, 'expired', st.day));
      p.deleteProperty(LB_SWEEP.STATE);
      p.deleteProperty(LB_SWEEP.LEASE);
    }, true);
    if (!cleared) return { skipped: 'LEASE_BUSY' };
    st = null; lastL = _sweepRead(LB_SWEEP.LAST);
  }
  if (p.getProperty(LB_SWEEP.DAY) === today) return { skipped: 'DONE_TODAY' };
  // ② 月の1日：計画的な見送りを心拍として残す
  if (dom === 1) {
    if (!(lastL && lastL.day === today && lastL.result === 'MONTH_FIRST')) _sweepLast({ result: 'MONTH_FIRST', day: today });
    return { skipped: 'MONTH_FIRST' };
  }
  // ③ 7時を過ぎて未完了 → expired（★時間帯の判定より先・1日1回だけ書く）
  if (hour >= LB_SWEEP.HOUR_TO) {
    //   ★リースを確かめてから書く（関門②）。実行中のものがいれば待つ（期限後の次の回で書く）
    var ex = _sweepWithLease('_expire', function () {
      var cur = _sweepRead(LB_SWEEP.STATE), l2 = _sweepRead(LB_SWEEP.LAST);
      if (p.getProperty(LB_SWEEP.DAY) === today) return;
      if (!(l2 && l2.day === today && l2.result === 'expired')) _sweepLast(summary(cur, 'expired', today));
      p.deleteProperty(LB_SWEEP.LEASE);
    }, true);
    if (!ex) return { skipped: 'LEASE_BUSY' };
    return { skipped: 'AFTER_WINDOW' };
  }
  if (hour < LB_SWEEP.HOUR_FROM) return { skipped: 'BEFORE_WINDOW' };
  // ④ 写しが新しくなければ比べ始めない
  if (o.pushOk !== true) return { skipped: 'PUSH_NOT_OK' };
  // ⑤ リースを取って処理する
  var token = Utilities.getUuid();
  if (!_sweepWithLease(token, function () {}, true)) return { skipped: 'LEASE_BUSY' };
  var res = { pages: 0 };
  try {
    var stS2 = _sweepReadState();
    if (!stS2.ok) { res.stopped = 'STATE_BROKEN'; return res; }
    st = stS2.value;
    if (!st || st.day !== today) st = { day: today, after: '', listDone: false, retry: [], completed: 0, terminal: 0, diffs: 0, why: {}, target: null };
    var skip = [];
    try { var dq = _lbDwReadQueue(); if (dq) skip = Object.keys(dq); } catch (eQ) {}
    var retryNow = (st.retry || []).slice();   // この回で再試行するのは始めた時点の集合だけ（同じ会員を回し続けない）
    while (res.pages < LB_SWEEP.MAX_PAGES) {
      if (Date.now() - t0 > LB_SWEEP.DEADLINE_MS - LB_SWEEP.MIN_LEFT_MS) { res.stopped = 'TIME'; break; }
      var q;
      if (retryNow.length) q = { only: retryNow.splice(0, LB_SWEEP.PAGE) };
      else if (!st.listDone) q = { after: st.after };
      else break;
      var r;
      try { r = _sweepCall(q, skip); }
      catch (eC) {
        //   ★失敗の理由を残す（関門②）。保存済みの状態は失わない（この回の結果を足さずに抜ける）
        st.why.sweep_call_failed = (st.why.sweep_call_failed || 0) + 1;
        st.lastError = String((eC && eC.message) || eC).slice(0, 120);
        _sweepWithLease(token, function () { p.setProperty(LB_SWEEP.STATE, JSON.stringify(st)); }, false);
        res.stopped = 'CALL_FAILED';
        break;
      }
      res.pages++;
      if (r && r.skipped === 'MODE_OFF') { res.modeOff = true; break; }
      var gone = {};
      (r.completedIds || []).concat(r.terminalIds || []).forEach(function (x) { gone[x] = true; });
      var set = {};
      (st.retry || []).concat(r.retry || []).forEach(function (x) { if (!gone[x]) set[x] = true; });
      st.retry = Object.keys(set);
      st.completed += (r.completedIds || []).length;
      st.terminal += (r.terminalIds || []).length;
      st.diffs += Number((r.done && r.done.diffs) || 0);
      if (r.target != null && st.target == null) st.target = Number(r.target);
      for (var w in (r.why || {})) st.why[w] = (st.why[w] || 0) + Number(r.why[w] || 0);
      if (!q.only) { if (r.next) st.after = r.next; else st.listDone = true; }
      var saved = _sweepWithLease(token, function () { p.setProperty(LB_SWEEP.STATE, JSON.stringify(st)); }, false);
      if (!saved) { res.stopped = 'LEASE_LOST'; return res; }   // ★リースを失った＝古い実行は書かない
    }
    if (res.modeOff) {
      _sweepWithLease(token, function () { p.setProperty(LB_SWEEP.DAY, today); _sweepLast({ result: 'MODE_OFF', day: today }); }, false);
    } else if (st.listDone && !(st.retry || []).length) {
      //   ★完了は「一覧を最後まで回った」かつ「再試行の集合が空」のときだけ
      _sweepWithLease(token, function () { p.setProperty(LB_SWEEP.DAY, today); _sweepLast(summary(st, 'done', today)); }, false);
      res.done = true;
    }
    return res;
  } finally {
    _sweepWithLease(token, function () { p.deleteProperty(LB_SWEEP.LEASE); }, false);
  }
}

function setupEdgeTrigger() {
  var all = ScriptApp.getProjectTriggers();
  var mine = { pushToEdgeAll: 1, pushToEdgeSlots: 1, pushToEdgeLight: 1, pushToEdgeHome: 1, pushToEdgeFullSync: 1 };
  for (var i = 0; i < all.length; i++) {
    if (mine[all[i].getHandlerFunction()]) ScriptApp.deleteTrigger(all[i]);
  }
  // 残数は重いので分ける。GASの1日あたりの実行時間を使い切らないため。
  // D1の書き込みは1日10万行まで。ふだんは「変わった行だけ」書くので回数を増やしても軽いが、
  // 完全同期は全行を書くので1日1回だけにする。
  ScriptApp.newTrigger('pushToEdgeSlots').timeBased().everyMinutes(10).create();   // 枠
  ScriptApp.newTrigger('pushToEdgeLight').timeBased().everyMinutes(15).create();   // 残数以外
  ScriptApp.newTrigger('pushToEdgeHome').timeBased().everyMinutes(30).create();    // 残数
  ScriptApp.newTrigger('pushToEdgeFullSync').timeBased().atHour(4).everyDays(1).create();   // 完全同期（深夜4時）
  Logger.log('押し出しのトリガーを設定しました（枠10分 / 残数以外15分 / 残数30分 / 完全同期は毎日4時）');
}

// 疎通だけを確かめる。データは送らない。
function testEdgeConnectionText() {
  var out = [];
  var url = _edgeProp('EDGE_URL');
  if (!url) return 'EDGE_URL が未設定です';
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/health', { muteHttpExceptions: true });
  out.push('health: HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300));
  try {
    //   ★scope は 'partial'（2026-10-11・関門②の指摘で2回直した）。
    //
    //     付けないと受け取る側が SCOPE_REQUIRED で断るので、
    //     **合言葉が正しくても「失敗」と出る**（疎通テストが嘘をつく）。
    //     だが 'all' にすると `final` と合わさって「全件を見終えた」と名乗り、
    //     **データを送らないはずの疎通テストが slots の同期時刻を押してしまう。**
    //     押されると、同時に走っていた本物の枠同期が「古いバッチ」として断られ得る。
    //     'partial' なら認証・入力検査・応答までは通り、状態は何も変えない。
    _edgePost({ kind: 'slots', batchId: Date.now(), rows: [], final: true, scope: 'partial' });
    out.push('合言葉の照合: OK（取り込み口に届きました）');
  } catch (e) {
    out.push('合言葉の照合: 失敗 — ' + (e && e.message));
  }
  return out.join('\n');
}

function testEdgeConnection() { Logger.log(testEdgeConnectionText()); }

// ============================================================
// ① カレンダー → D1（2026-10-02・設計書 ops/design/01-calendar-to-d1.md 第4版）
//
//   なぜGASが読むか：
//     当初はWorkerがサービスアカウントで直接カレンダーを読む設計だったが、
//     組織ポリシー（iam.disableServiceAccountKeyCreation）が鍵の作成を禁じていた。
//     ポリシーは緩めない。鍵を使わない方法（Workload Identity）もCloudflare Workers
//     からは結局自前の鍵が要るので目的を達しない。
//     そして①は移行期間だけの仕組みで、③（予約の正本をD1へ）が終われば向きが逆になり
//     消える。捨てるものに認証の仕組みを作り込まない。
//
//   顧客の速度は落ちない：
//     速度を決めるのは「顧客が読むときの経路」。D1に誰が書くかは待ち時間に影響しない。
//     むしろ予約直後は edgeAfterWrite が即座に押し出すので、定期取得だけの設計より速い。
//
//   ★ここでは分類の条件を書かない。コード.js の isShiftEvent / _lbIsBusyTitle /
//     _lbIsSessionTitle を呼ぶ。同じ条件を2か所に書くと必ず食い違う（2026-10-02に
//     体験予約で実際に起きた）。Worker側（worker/src/lib/calclass.js）とは
//     ハーネス（worker/test/calclass.test.js）が答えの一致を検査する。
// ============================================================

var LB_CALSYNC_RULE_VERSION = 1;   // 分類規則の版。規則を変えたら必ず上げる（世代が作り直される）

// 予定を「D1に入れる形」に直す。タイトルは入れない（会員の氏名が入るため）。
//   戻り値は { role, effect, reason } 。effect が ignore なら送らない。
function _calsyncClassify(role, title) {
  var t = String(title == null ? '' : title);

  if (role === 'capacity_b1') {
    // B1は席そのもの。「[消化]で始まるか」だけで決まり、それ以外はすべて埋まり（fail-closed）。
    if (t.indexOf('[消化]') === 0) return { effect: 'ignore', reason: 'consumed' };
    return { effect: 'room_busy', reason: 'room' };
  }

  if (role === 'capacity_1f') {
    // ★1Fは「部屋が埋まる」ではない（2026-10-02 修正）。
    //   1Fはオンライン・体験用で、B1の席は使わない。塞ぐのは**担当トレーナーだけ**。
    //   GAS側の _lb1FTrainerBusy と同じ読み方にする：
    //     ・予約として読めない予定は無視（1Fの非予約は容量に数えない）
    //     ・担当が分かればそのトレーナーを塞ぐ
    //     ・担当が分からなければ全員を塞ぐ（fail-closed。二重予約を作らない）
    //   ここを room_busy で一括りにすると、1Fのオンライン1件でB1の枠が全部消える。
    if (t.indexOf('[消化]') === 0) return { effect: 'ignore', reason: 'consumed' };
    var cls1f = _calsync1FClassify(t);
    if (!cls1f.parsed) return { effect: 'ignore', reason: 'other' };
    if (cls1f.trainerId) return { effect: 'busy', reason: 'online', trainerId: cls1f.trainerId };
    return { effect: 'room_busy', reason: 'online_unknown' };   // 担当不明＝全員を塞ぐ
  }

  // トレーナー。評価順はシフトが最優先（コード.js の buildAvailableSlots と同じ）。
  if (isShiftEvent(t)) return { effect: 'shift', reason: 'shift' };
  if (!_lbIsBusyTitle(t)) return { effect: 'ignore', reason: 'other' };
  // 埋まりの内訳（なぜ埋まっているか）。タイトルは残さないので、理由だけ持つ。
  var reason = 'reserved';
  if (t.indexOf('休憩') >= 0) reason = 'break';
  else if (t.indexOf('ブロック') >= 0) reason = 'block';
  return { effect: 'busy', reason: reason };
}

// 1Fの予定から担当トレーナーを読む。GAS側の _lb1FTrainerBusy と同じ判定を使う
//   （_lbClassifyBooking。条件を書き写さない）。
function _calsync1FClassify(title) {
  var surToId = {};
  for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) {
    var tr = CALENDAR_IDS.TRAINERS[i];
    surToId[_lbNormTok(tr.name.split(' ')[0])] = tr.id;
  }
  var copts = { b1Id: CALENDAR_IDS.CAPACITY_B1, oneFId: CALENDAR_IDS.CAPACITY_1F,
                surToId: surToId, isMember: function () { return false; } };
  try {
    var cls = _lbClassifyBooking(String(title), CALENDAR_IDS.CAPACITY_1F, copts);
    return { parsed: !!cls.parsed, trainerId: cls.trainerId || '' };
  } catch (e) {
    // 読めなければ「担当不明の予約」として扱う＝全員を塞ぐ（fail-closed）
    return { parsed: true, trainerId: '' };
  }
}

// 中身が前回と同じかを判定するための印。
//   ★並び順で変わらないようにしてから作る。カレンダーAPIの返す順は保証されない。
function _calsyncHash(rows) {
  var keys = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    //   ★設計69 §3-6：Worker の差分の比較（calsync.js EV_CMP）と同じ項目にそろえた（role・trainerId・srcRid を足す）。
    //     それまで EV_CMP は role・trainer_id を見るがここは見なかった。calsync.test.js が両方の項目を突き合わせる。
    //     ★規則の版（LB_CALSYNC_RULE_VERSION）は上げない：上げると Worker の CAL_RULE_VERSION と食い違い、全員の空き枠が GAS へ落ちる。
    //       中身の印が変わるので、反映後の最初の同期で差分（変わる行は0）として1回だけ書き直される
    keys.push([r.calendarId, r.eventId, r.role, (r.trainerId == null ? '' : r.trainerId), r.effect, r.reason, r.startAt, r.endAt, r.allDay,
               (r.srcRid == null ? '' : r.srcRid)].join('|'));
  }
  keys.sort();
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
                                       keys.join('\n'), Utilities.Charset.UTF_8);
  var hex = '';
  for (var d = 0; d < digest.length; d++) {
    var b = (digest[d] + 256) % 256;
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

// 取得するカレンダーの一覧（役割つき）。構成が変わったら世代を作り直すため、送って比べる。
function _calsyncCalendars() {
  var list = [{ calendarId: CALENDAR_IDS.CAPACITY_B1, role: 'capacity_b1' }];
  // ★1Fは LB_1F_TRAINER_BLOCK が on のときだけ送る（2026-10-02）。
  //   1Fはオンライン・体験用で、B1の席は使わない。フラグが off のあいだは
  //   空き枠の計算に入れない仕様（コード.js の buildAvailableSlots と同じ）。
  //   なのに送ってしまうと、読み取り側が「room_busy なら塞がる」と素朴に書いた瞬間、
  //   off のはずの1Fの予定でB1の枠が消える。送らなければその誤りが起きようがない。
  //   フラグを on にすると flag_1f が変わるので、世代は自動で作り直される。
  if (CALENDAR_IDS.CAPACITY_1F && _calsyncUse1F()) {
    list.push({ calendarId: CALENDAR_IDS.CAPACITY_1F, role: 'capacity_1f' });
  }
  for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) {
    var tr = CALENDAR_IDS.TRAINERS[i];
    list.push({ calendarId: tr.email, role: 'trainer', trainerId: tr.id });
  }
  return list;
}

// 1Fを空き枠の計算に入れるか。コード.js の判定をそのまま使う（条件を書き写さない）。
function _calsyncUse1F() {
  return (typeof _lb1FBlockEnabled === 'function') && _lb1FBlockEnabled();
}

// カレンダー全量を読んで、D1へ押し出す形を作る（読み取りだけ・送信はしない）。
//   送る前にこの関数だけを実行すれば、何を送ることになるかを確認できる。
function buildCalSyncPayload(nowMs) {
  var _wsLu = (typeof _lbWsOn === 'function') && _lbWsOn();   // 設計54 M2：最終更新の時刻を足すか
  //   設計69 ⑥：自分が書いた予定の印（タグ lbResId）を読むか（既定 off＝getTag を呼ばず、送り物に srcRid を足さない）
  var _tagOn = (typeof _lbCalsyncTagOn === 'function') && _lbCalsyncTagOn();
  var now = (nowMs != null) ? new Date(nowMs) : new Date();
  var horizonEnd = _lbBookingHorizonEnd(now);
  // 地平の始まりは当日0時（設計書 §2）。過去の予定は空き枠に影響しないが、
  //   「当日の朝からの埋まり」を取りこぼさないために0時から取る。
  var horizonStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);

  var cals = _calsyncCalendars();
  var events = [], invalid = [];

  for (var c = 0; c < cals.length; c++) {
    var cal = null;
    try { cal = CalendarApp.getCalendarById(cals[c].calendarId); } catch (e) { cal = null; }
    if (!cal) {
      // ★1つでも読めなければ、その回は送らない（部分的な世代を作らない）。
      //   読めないカレンダーの予定が「無い」ことになると、席が空いていると誤判断する。
      return { ok: false, code: 'CALENDAR_UNREADABLE', calendarId: cals[c].calendarId };
    }
    var evs;
    try { evs = cal.getEvents(horizonStart, horizonEnd); }
    catch (e2) { return { ok: false, code: 'CALENDAR_FETCH_FAILED', detail: String(e2.message).slice(0, 120) }; }

    for (var j = 0; j < evs.length; j++) {
      var ev = evs[j];
      var cls = _calsyncClassify(cals[c].role, ev.getTitle());
      if (cls.effect === 'ignore') continue;          // 空き枠に影響しないものは持たない

      var s = ev.getStartTime(), e3 = ev.getEndTime();
      var sMs = s ? s.getTime() : null, eMs = e3 ? e3.getTime() : null;
      var id = '';
      try { id = String(ev.getId() || ''); } catch (eId) { id = ''; }

      // 壊れた予定は送らずに「壊れていた」と伝える。黙って捨てると、日時変換の
      //   不具合が「予定が無い」に化けて席が空いていることになる。
      if (!id) { invalid.push({ calendarId: cals[c].calendarId, eventId: '', reason: 'NO_EVENT_ID' }); continue; }
      if (sMs == null || eMs == null || !isFinite(sMs) || !isFinite(eMs)) {
        invalid.push({ calendarId: cals[c].calendarId, eventId: id, reason: 'NOT_INTEGER_MS' }); continue;
      }
      if (eMs < sMs) { invalid.push({ calendarId: cals[c].calendarId, eventId: id, reason: 'REVERSED' }); continue; }
      if (eMs === sMs) { invalid.push({ calendarId: cals[c].calendarId, eventId: id, reason: 'ZERO_WIDTH' }); continue; }

      // ★繰り返し予定は、各回で getId() が同じ値を返す（GASの仕様）。
      //   出勤シフトを毎週の繰り返しで入れていると、全部が同じIDになって重複する。
      //   開始時刻を足して回ごとに一意にする。これなら「同じ予定の別の回」と
      //   「本当に重複している予定」を区別できる（後者は Worker が DUPLICATE_EVENT で弾く）。
      var uid = id + '#' + String(sMs);

      var allDay = 0;
      try { allDay = ev.isAllDayEvent() ? 1 : 0; } catch (eA) { allDay = 0; }

      var _evOut = {
        calendarId: cals[c].calendarId,
        eventId: uid,
        role: cals[c].role,
        // 1Fは予定ごとに担当が変わる。カレンダーの担当（トレーナーcal）より優先する。
        trainerId: cls.trainerId || cals[c].trainerId || null,
        effect: cls.effect,
        reason: cls.reason,
        startAt: sMs,
        endAt: eMs,
        allDay: allDay
      };
      //   ★設計54 M2：人が入れた予定（トレーナーの 出勤・休憩・ブロック）だけ最終更新の時刻を足す。
      //     中身の印（_calsyncHash）と Worker の差分の比べ方（EV_CMP）には入れない＝unchanged の判定と枠の押し出し（I74）を変えない
      //     ★LB_WS_ON が on のときだけ（スイッチを入れるまで同期の送り物も呼び出しも今と同じ）
      //   ★設計69 ⑥：埋まり（busy／room_busy）の予定だけタグを読む（出勤・休憩には読まない＝呼ぶ回数を絞る）。
      //     形の違う値は送らない（印なし＝埋まりのまま。Worker も壊れた印は BAD_SRC_RID で世代ごと公開しない）。外すかは Worker の own-copy.js だけが決める
      if (_tagOn && (cls.effect === 'busy' || cls.effect === 'room_busy')) {
        try { var _tg = ev.getTag('lbResId'); if (_tg && /^[A-Za-z0-9_]{1,64}$/.test(String(_tg))) _evOut.srcRid = String(_tg); } catch (eTg) {}
      }
      if (_wsLu && cals[c].role === 'trainer' && (cls.reason === 'shift' || cls.reason === 'break' || cls.reason === 'block')) {
        try { var _lu = ev.getLastUpdated(); if (_lu && isFinite(_lu.getTime())) _evOut.updatedAt = _lu.getTime(); } catch (eLu) {}
      }
      events.push(_evOut);
    }
  }

  // 送る前に重複を見つける。Workerに弾かれてから原因を探すより、ここで分かる方が早い。
  var seen = {}, dups = 0;
  for (var k = 0; k < events.length; k++) {
    var key = events[k].calendarId + '|' + events[k].eventId;
    if (seen[key]) { dups++; invalid.push({ calendarId: events[k].calendarId, eventId: events[k].eventId, reason: 'DUPLICATE' }); }
    seen[key] = true;
  }
  if (dups) {
    // 重複したまま送ると世代ごと拒否される。送らずに知らせる。
    return { ok: false, code: 'DUPLICATE_EVENTS', detail: dups + '件が重複しています', invalid: invalid };
  }

  return {
    ok: true,
    horizonStart: horizonStart.getTime(),
    horizonEnd: horizonEnd.getTime(),
    ruleVersion: LB_CALSYNC_RULE_VERSION,
    flag1f: _calsyncUse1F() ? 'on' : 'off',
    // ★固定枠の持ち主（hidden なトレーナー）の曜日×時間帯（2026-10-03）。
    //   Worker側がこれを持っていないと、その人の枠が本来出ない曜日・時間にも出る。
    //   世代の一部として保存し、読み取り側が同じ条件で絞れるようにする。
    //   未設定なら null（制限なし）。
    ownerWindow: _lbOwnerSlotWindow(),
    // ★読み**始めた**時刻（関数の最初の now。2026-11-11 コメントを訂正・設計42）。遅れて届いた押し出しで鮮度を偽らないための印。
    //   3分前に読んだ内容がいま届くと、確認時刻が「いま」になって古い内容が新鮮に見える。
    pushedAt: now.getTime(),
    calendars: cals,
    events: events,
    contentHash: _calsyncHash(events),
    invalid: invalid
  };
}

// D1へ送る。5分ごとのトリガー（lbCalSyncTick）と、予約の確定直後から呼ぶ。
//   ★何が起きたかを必ずログに出す。出さないとGASエディタで実行しても
//     「実行開始／実行完了」しか出ず、成功したのか途中で止まったのか分からない。
//     2026-10-02、まさにそれで切り分けに往復した。
function pushCalSync() {
  if (!_edgeEnabled()) {
    Logger.log('⛔ calsync 中止: EDGE_PUSH_ON が 1 ではありません'
               + '（GASエディタ → ⚙プロジェクトの設定 → スクリプト プロパティ で確認してください）');
    return { ok: false, code: 'EDGE_OFF' };
  }
  var p = buildCalSyncPayload();
  if (!p.ok) { Logger.log('⛔ calsync 中止: ' + p.code + ' ' + (p.calendarId || p.detail || '')); return p; }

  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) {
    Logger.log('⛔ calsync 中止: EDGE_URL / EDGE_SECRET が未設定です');
    return { ok: false, code: 'EDGE_NOT_CONFIGURED' };
  }
  Logger.log('calsync: ' + p.events.length + '件を送ります（壊れていた予定 ' + p.invalid.length + '件）');
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/calsync', {
    method: 'post', contentType: 'application/json',
    headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(p), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), text = res.getContentText();
  if (code !== 200) {
    Logger.log('❌ calsync 失敗 HTTP ' + code + ': ' + text.slice(0, 400));
    return { ok: false, code: 'HTTP_' + code, body: text.slice(0, 400) };
  }
  var out = {};
  try { out = JSON.parse(text); } catch (e) { out = {}; }
  // 何が起きたかを人が読める形で出す
  if (out.unchanged) {
    Logger.log('✅ calsync: 中身は前回と同じ（世代は増やさず、確認時刻だけ更新）世代=' + (out.generation || '?'));
  } else if (out.status === 'rejected') {
    Logger.log('⚠️ calsync: 検査に引っかかって公開していません。理由=' + JSON.stringify(out.reasons || out.reason || out));
    Logger.log('   公開中の世代はそのままです（壊れたものは出しません）。');
  } else {
    Logger.log('✅ calsync: 公開しました 世代=' + (out.generation || '?') + ' / 状態=' + (out.status || '?')
               + ' / 送った予定=' + p.events.length + '件');
    if (out.warnings && out.warnings.length) Logger.log('   ⚠ 警告: ' + JSON.stringify(out.warnings));
  }
  return { ok: true, result: out, sent: p.events.length, invalid: p.invalid.length };
}

// 何を送ることになるかを、送らずに確認する（GASエディタ用）。
function calSyncPreview() {
  var p = buildCalSyncPayload();
  var out = [];
  out.push('===== カレンダー → D1 に送る内容（送信しません）=====');
  if (!p.ok) { out.push('⛔ 中止: ' + p.code + ' ' + (p.calendarId || p.detail || '')); Logger.log(out.join('\n')); return; }
  out.push('地平: ' + Utilities.formatDate(new Date(p.horizonStart), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm')
           + ' 〜 ' + Utilities.formatDate(new Date(p.horizonEnd), SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm'));
  out.push('規則の版: ' + p.ruleVersion + ' ／ 1Fフラグ: ' + p.flag1f);
  out.push('カレンダー: ' + p.calendars.length + '件');
  out.push('送る予定: ' + p.events.length + '件');
  var byEffect = {}, byReason = {};
  for (var i = 0; i < p.events.length; i++) {
    byEffect[p.events[i].effect] = (byEffect[p.events[i].effect] || 0) + 1;
    byReason[p.events[i].reason] = (byReason[p.events[i].reason] || 0) + 1;
  }
  var ke = []; for (var k in byEffect) ke.push(k + ' ' + byEffect[k] + '件');
  var kr = []; for (var k2 in byReason) kr.push(k2 + ' ' + byReason[k2] + '件');
  out.push('  効果の内訳: ' + ke.join(' / '));
  out.push('  理由の内訳: ' + kr.join(' / '));
  out.push('中身の印: ' + p.contentHash.slice(0, 16) + '…');
  out.push('壊れていた予定: ' + p.invalid.length + '件'
           + (p.invalid.length ? '（' + p.invalid.map(function (x) { return x.reason; }).join(',') + '）' : ''));
  out.push('');
  out.push('※ タイトルは送りません（会員の氏名が入るため）。時刻と分類だけです。');
  Logger.log(out.join('\n'));
}

// ============================================================
// ①-b カレンダー → D1 の同期を自動で回す（2026-10-02・設計書 ops/design/01-calendar-to-d1.md 第4版）
//
//   誰が呼ぶか（設計書「誰が呼ぶか」）：
//     ・5分ごとの時間主導トリガー … lbCalSyncTick（カレンダー全量を読んでD1へ押し出す）
//     ・予約の確定・変更・取消 … edgeAfterWrite から、その場で押し出す
//
//   ★なぜ予約の処理の中で直接 pushCalSync を呼ばないか（顧客の待ち時間を増やさないため）：
//     edgeAfterWrite は handleLineGet の中＝お客様が答えを待っている最中に同期で動く
//     （LineBooking.js：res を作ったあと、return の直前）。
//     pushCalSync はカレンダー5本を地平の終わりまで読むので数秒かかる。そこへ足すと
//     予約の応答がそのぶん遅くなり、LIFFの20秒制限にも近づく。
//     そこで会員登録後の同期（_lbScheduleSyncAfterRegister）と同じ作法を使う：
//       「1秒後の一回限りトリガー」を作って別の実行に逃がす。作るのは数十ミリ秒。
//     押し出しは1〜2秒後に別実行で走るので、顧客の応答は遅くならず、反映はほぼ即時。
//     ★トリガーを作れなくても（上限20件・一時的な失敗）予約は通る。5分ごとの同期が
//       最大5分後に拾うだけ。だから作成の失敗は例外にせずログに残す。
//
//   止めかた（押し出し全体は止めずに、同期だけ止める）：
//     ・LB_CALSYNC_ON を '0' にする … トリガーは残るが何もしない（すぐ戻せる）
//     ・stopCalSyncTrigger() … トリガーごと外す
//     ・EDGE_PUSH_ON が '1' でなければ、そもそも何も動かない（押し出し全体の元栓）
//
//   ★ここでは pushCalSync / buildCalSyncPayload / calSyncPreview の中身を変えない。呼ぶだけ。
// ============================================================

var LB_CALSYNC = {
  EVERY_MINUTES: 5,            // 定期の間隔（分）。無料アカウントの実行枠に合わせる
  ON_PROP:       'LB_CALSYNC_ON',        // '0' のときだけ止まる（未設定は EDGE_PUSH_ON に従う）
  LAST_OK_PROP:  'LB_CALSYNC_LAST_OK',   // 最後に成功した時刻（ミリ秒）
  FAILS_PROP:    'LB_CALSYNC_FAILS',     // 連続して失敗した回数
  LAST_ERR_PROP: 'LB_CALSYNC_LAST_ERR',  // 最後の失敗の理由（個人情報は入らない）
  TICK_HANDLER:  'lbCalSyncTick',        // 5分ごとに呼ばれる関数（EVERY_MINUTES）
  AFTER_HANDLER: '_lbCalSyncAfterWrite', // 予約直後に一度だけ呼ばれる関数
  STALE_MS:      15 * 60000              // 15分以上成功していなければ「止まっている」と見なす
};

// 予約の直後にカレンダー同期をやり直す操作。
//   ★カレンダーの予定が変わるものだけを挙げる。残数や紐付けだけが変わる操作
//     （チケット追加・会員登録・未紐付けの解消）は席の埋まりを変えないので入れない。
//   もし取りこぼしても、5分ごとの同期が最大5分で追いつく（安全側に倒れる）。
var EDGE_CALSYNC_AFTER = {
  line_makeReservationLine: 1, line_makeReservationLineProxy: 1,
  line_makeRecurringReservation: 1, line_makeBatchReservation: 1,
  line_makeBatchReservationProxy: 1, line_makeTransferReservation: 1,
  line_cancelReservation: 1, line_changeReservation: 1, line_undoSameDayCancel: 1, line_ownerFreeCancel: 1, line_ownerFreeChange: 1,
  line_ownerFreeCancelAfter: 1,   // 設計115：開始後の無料取消（その会員の写しの作り直し・カレンダーの送り直し）
  line_makeAdminBooking: 1, line_makeBlock: 1, line_deleteAdminSlot: 1,
  line_addRecurringPatternByTrainer: 1, line_deleteRecurringPattern: 1,
  line_reassignTrainer: 1   // 設計82：2人の担当のカレンダーが変わる（EDGE_SLOTS_ONLY_LAG には載せない＝写しは応答の前）
};

function _calsyncSetProp(k, v) {
  try { PropertiesService.getScriptProperties().setProperty(k, String(v)); } catch (e) {}
}

// 同期を動かしてよいか。押し出し全体の元栓（EDGE_PUSH_ON）と、同期だけの栓（LB_CALSYNC_ON）。
function _calsyncAutoOn() {
  if (!_edgeEnabled()) return false;                       // 押し出し全体が止まっている
  return _edgeProp(LB_CALSYNC.ON_PROP) !== '0';            // 既定は動く（'0' のときだけ止める）
}

// ------------------------------------------------------------
// 定期（5分ごと）の入口。トリガーからも、予約直後の一回限りトリガーからも、ここを通す。
//   記録（成功時刻・連続失敗）と重なり防止を1か所にまとめるため。
// ------------------------------------------------------------
function lbCalSyncTick() {
  var _wsT0 = Date.now();   // 設計54：送る段の残り時間の起点
  //   ★設計42（2026-11-11）：同期 → 配線の印 → 変わっていれば枠をすぐ押し出す（ロックの外）。
  //     引数は取らない（時間主導トリガーは第1引数にイベントを渡す・trigger-args.test.js）。
  //   ★設計45：一回限りトリガーが消えた・遅れた・時間切れの待ちを拾う（90秒より古いものだけ）
  try { _lbEdgePendingDrain('TICK', LB_EDGE_DEFER.AFTER_BUDGET_MS, LB_EDGE_DEFER.TICK_MIN_AGE_MS); } catch (eP) {}
  //   ★設計45b：一回限りトリガーが拾えなかった LINE 通知（90秒より古いもの）
  try { _lbNotifyDeferDrain('TICK', LB_NOTIFY_DEFER.BUDGET_MS, LB_NOTIFY_DEFER.TICK_MIN_AGE_MS); } catch (eN) {}
  var r = _lbCalSyncCore();
  _lbCalSlotsWired();
  _lbCalSlotsAfter(r, 'TICK');
  //   ★設計54 S1a：最後に（今ある段の後）。経過が3分以上なら何もしない。例外は外へ出さない
  try { _lbWsTick('TICK', _wsT0); } catch (eWs) {}
  //   ★設計90：予定と体験の記録の突き合わせ（LB_TRIAL_LOG）→ 結果の知らせ（LB_TRIAL_RESULT・いちばん最後・入る条件と独自の予算は中で）。例外を外へ出さない
  try { _lbTrialReconcile(_wsT0); } catch (eTr) {}
  try { lbTrialNoticeStage(_wsT0); } catch (eTn) {}
  //   ★設計105 改訂4：後始末の拾い役（いちばん最後・d1 のときだけ・予算60秒・ロックが取れなければ次の回）。例外を外へ出さない
  try { if (typeof _lbS3Pickup === 'function') _lbS3Pickup(_wsT0); } catch (eS3) {}
  return r;
}

// 同期の本体（設計42 で lbCalSyncTick から切り出した。中身は以前の lbCalSyncTick のまま）
function _lbCalSyncCore() {
  if (!_edgeEnabled()) return { ok: false, code: 'EDGE_OFF' };          // 元栓が閉じている（静かに終わる）
  if (_edgeProp(LB_CALSYNC.ON_PROP) === '0') return { ok: false, code: 'CALSYNC_OFF' };

  // 同期同士が重ならないようにする（5分ごとの実行と、予約直後の実行がぶつかりうる）。
  //   ★押し出し本体の _edgeLocked（スクリプトロック）は使わない。5分ごとに数秒握ると、
  //     10分ごとの枠の押し出しがロック待ちで見送られる。別のロックで同期だけを直列化する。
  var lock = null;
  try { lock = LockService.getUserLock(); } catch (e) { lock = null; }
  if (lock) {
    var got = false;
    try { got = lock.tryLock(2000); } catch (e2) { got = true; lock = null; }   // ロックが使えない環境では止めない
    if (!got) { Logger.log('[calsync] 前の同期がまだ動いているので今回は見送ります'); return { ok: false, code: 'BUSY' }; }
  }

  var r = null;
  try {
    r = pushCalSync();                                     // ★中身は変えない。呼ぶだけ
  } catch (e3) {
    r = { ok: false, code: 'EXCEPTION', detail: String((e3 && e3.message) || e3).slice(0, 200) };
    Logger.log('❌ calsync で例外: ' + r.detail);
  } finally {
    if (lock) { try { lock.releaseLock(); } catch (e4) {} }
  }
  _calsyncNote(r);
  return r;
}

// 実行の記録。5分ごとに回るので「失敗が続いていること」に気づけなければ意味がない。
function _calsyncNote(r) {
  try {
    if (r && r.ok) {
      _calsyncSetProp(LB_CALSYNC.LAST_OK_PROP, Date.now());
      if (_edgeProp(LB_CALSYNC.FAILS_PROP) && _edgeProp(LB_CALSYNC.FAILS_PROP) !== '0') {
        _calsyncSetProp(LB_CALSYNC.FAILS_PROP, '0');
      }
      return;
    }
    var code = String((r && r.code) || 'UNKNOWN');
    var n = Number(_edgeProp(LB_CALSYNC.FAILS_PROP) || 0) + 1;
    _calsyncSetProp(LB_CALSYNC.FAILS_PROP, n);
    _calsyncSetProp(LB_CALSYNC.LAST_ERR_PROP, code + ' / ' + new Date().toISOString());
    Logger.log('[calsync] 失敗（連続' + n + '回目・理由 ' + code + '）');

    // 設定が足りない失敗は、回り続けても直らない。5分ごとに失敗して実行枠を食うだけなので
    //   同期だけ止める（押し出し全体は触らない）。setupCalSyncTrigger で再開できる。
    if (code === 'EDGE_NOT_CONFIGURED') {
      _calsyncSetProp(LB_CALSYNC.ON_PROP, '0');
      Logger.log('[calsync] ⛔ EDGE_URL / EDGE_SECRET が未設定のため同期を止めました。設定後に setupCalSyncTrigger() を実行してください。');
      return;
    }
    // 10回（＝約10分）連続で失敗したら、以後は60回ごとに強く出す（ログが埋まらない程度に鳴らし続ける）。
    if (n === 10 || (n > 10 && n % 60 === 0)) {
      Logger.log('[calsync] ⚠️ ' + n + '回続けて失敗しています。公開中の世代は古いままです（理由 ' + code + '）。'
                 + ' calSyncStatus() で状態を確認してください。');
    }
  } catch (e) { /* 記録に失敗しても同期は止めない */ }
}

// ------------------------------------------------------------
// 予約の確定・変更・取消の直後（edgeAfterWrite から呼ばれる）
//   1秒後の一回限りトリガーに逃がす。お客様の応答を遅くしないため。
// ------------------------------------------------------------
//   onlyUid（任意）：その一意IDのトリガーだけを消す（設計45・関門① 中4：実行中に別の書き込みが作った次のトリガーを消さない）。
//     渡さない・文字列でないときは今のまま同名を全部消す
function _lbCleanCalSyncAfterTriggers(onlyUid) {
  try {
    var only = (typeof onlyUid === 'string' && onlyUid) ? onlyUid : '';
    var ts = ScriptApp.getProjectTriggers();
    for (var i = 0; i < ts.length; i++) {
      if (ts[i].getHandlerFunction() !== LB_CALSYNC.AFTER_HANDLER) continue;
      if (only && String(ts[i].getUniqueId()) !== only) continue;
      ScriptApp.deleteTrigger(ts[i]);
    }
  } catch (e) { Logger.log('[calsync] 予約直後トリガーの掃除に失敗: ' + (e && e.message)); }
}

function _lbCalSyncAfterWrite(e) {
  var _wsT0 = Date.now();   // 設計54：送る段の残り時間の起点
  //   ★時間主導トリガーは第1引数にイベントを渡す。真偽で判定せず、オブジェクトで triggerUid が文字列のときだけ使う
  //     （手で実行したとき・形が違うときは ''＝今のまま同名を全部消す・記憶 env_gas_trigger_passes_event_arg）
  var _uid = (typeof e === 'object' && e !== null && typeof e.triggerUid === 'string') ? e.triggerUid : '';
  //   ★設計45：後ろへ回した写しを最初に送る（同期・二重書き・枠より前＝写しをいちばん早く届ける）。スイッチに関係なく待ちがあれば送る
  try { _lbEdgePendingDrain('AFTER', LB_EDGE_DEFER.AFTER_BUDGET_MS, 0); }
  catch (eP) { Logger.log('[edge] 待ちの写しの送信で例外（5分ごとの受け皿が拾います）'); }
  //   ★設計45b：後ろへ回した LINE 通知を送る（スイッチに関係なく待ちがあれば。同期より前）
  try { _lbNotifyDeferDrain('AFTER', LB_NOTIFY_DEFER.BUDGET_MS, 0); } catch (eN) {}
  var r = null;
  try { r = _lbCalSyncCore(); }
  catch (e) { Logger.log('[calsync] 予約直後の同期に失敗（5分ごとの同期で追いつきます）: ' + (e && e.message)); }
  // ★二重書きの速い道（2026-10-08・段階3-a）。
  //   このトリガーは予約系の書き込みの1秒後に一度だけ動く。そこへ相乗りする。
  //   失敗しても待ち行列に残るので、心拍（15分ごと）が拾う。
  try { lbDualWriteDrain(); }
  catch (e) { Logger.log('[dw] 速い道で例外（心拍で追いつきます）: ' + (e && e.message)); }
  _lbCleanCalSyncAfterTriggers(_uid);   // 役目を終えたら自分を消す（トリガー上限20件に溜めない）。自分のものだけ（設計45）
  //   ★設計42：枠の押し出し（25〜115秒）は最後。二重書きの速い道とトリガーの枠を先に済ませる。
  _lbCalSlotsAfter(r, 'AFTER');
  //   ★設計54 S1a：さらにその後（今ある段の開始時刻を変えない）。経過が4分以上なら何もしない。例外は外へ出さない
  try { _lbWsTick('AFTER', _wsT0); } catch (eWs) {}
}

// ============================================================
// 設計42 カレンダーが変わったら、空き枠をすぐ押し出す（2026-11-11）
//   ops/design/42-slots-on-calendar-change.md
//   ・新しいトリガーは作らない（上限20本）。同期と同じ実行の後ろで pushToEdgeSlots を呼ぶ
//   ・呼ぶのは同期が patched / published を返したときだけ（unchanged・知らない mode は呼ばない）
//   ・送り終えた実測の当日合計（usedMs）が目標予算30分に達したら呼ばない（10分ごとの押し出しが受け皿）
//   ・記録は固定のコードと時刻・ミリ秒だけ（個人情報・例外の全文・応答本文を残さない）
// ============================================================
var LB_CALSLOTS = {
  ON_PROP: 'LB_CALSLOTS_ON',                 // '0' のときだけ止まる
  COUNT_PROP: 'LB_CALSLOTS_COUNT',           // { 'yyyy-MM-dd': {changed,sent,lockSkip,stale,error,capped,slow,usedMs} } 直近3日
  BAD_PROP: 'LB_CALSLOTS_COUNT_BAD',         // 壊れていた記録の退避先
  LAST_PROP: 'LB_CALSLOTS_LAST',             // 時刻|分類|ms
  START_PROP: 'LB_CALSLOTS_LAST_START',      // 呼ぶ直前の時刻（終わらなかったことを見分ける）
  WIRED_PROP: 'LB_CALSLOTS_WIRED',           // 版|時刻（lbCalSyncTick が毎回書く＝配線の印）
  REC_ERR_PROP: 'LB_CALSLOTS_RECORD_ERROR',  // 時刻|BAD_JSON / TICK_NOT_VISIBLE（別のユーザー・トリガーの付け直し中・消失）/ USER_UNKNOWN
  LOST_PROP: 'LB_CALSLOTS_COUNT_LOST',       // 件数を書けなかった時刻（成功しても消さない）
  LAST_ERR_PROP: 'LB_CALSLOTS_LAST_ERR',     // 時刻|理由|ms（最後の失敗。成功しても消さない＝原因を後から読める）
  BUDGET_MS: 30 * 60000,                     // 目標予算（厳密な上限ではない）
  SLOW_MS: 115000,                           // これを超えた1回は slow
  KEEP_DAYS: 3
};
var LB_CALSLOTS_KINDS = ['changed', 'sent', 'lockSkip', 'stale', 'error', 'capped', 'slow'];

function _lbCalSlotsDayKey(ms) {
  return Utilities.formatDate(new Date(ms), 'Asia/Tokyo', 'yyyy-MM-dd');
}

// 同期の結果から「押し出すべきか」（純粋）
function _lbCalSlotsShouldRun(r) {
  if (!r || r.ok !== true || !r.result) return false;
  var m = r.result.mode;
  return m === 'patched' || m === 'published';
}

// pushToEdgeSlots の戻り値の分類（純粋・ここに無い値は error）
// 失敗の理由を短い文字にする（純粋）。例外の文は URL を伏せて切る（応答の本文や宛先を記録に残さない）
function _lbCalSlotsWhy(res, thrown) {
  if (thrown) return 'THROW ' + String(thrown).replace(/https?:\/\/[^\s"']+/g, '<url>').replace(/[|\r\n]+/g, ' ').slice(0, 80);
  if (res === undefined) return 'UNDEFINED';
  if (res === null) return 'NULL';
  return String(res).replace(/[|\r\n]+/g, ' ').slice(0, 40);
}

function _lbCalSlotsClassify(res) {
  if (typeof res === 'number' && isFinite(res)) return 'sent';
  //   ★送れたときの本物の戻り値は文字（_edgePushRows の「3件中3件を書込」「0件」）。
  //     設計42 の検査は身代わりが数値 12 を返していたため、本番の成功が全部 error に数えられていた（2026-11-13 実測）
  if (typeof res === 'string' && /^\d+件(中\d+件を書込|$)/.test(res)) return 'sent';
  if (res === 'LOCK_SKIP') return 'lockSkip';
  if (res === 'STALE_SNAPSHOT') return 'stale';
  return 'error';
}

// 記録を読む（純粋）。壊れていれば null
function _lbCalSlotsParse(raw) {
  if (raw == null || raw === '') return {};
  var isObj = function (x) { return !!x && typeof x === 'object' && Object.prototype.toString.call(x) !== '[object Array]'; };
  try {
    var o = JSON.parse(String(raw));
    if (!isObj(o)) return null;
    //   ★数値の破損も壊れた記録として扱う（関門②）。usedMs が "broken" だと NaN になり、予算の判定が黙って偽になる
    for (var k in o) {
      if (!isObj(o[k])) return null;
      for (var f in o[k]) {
        var v = o[k][f];
        if (typeof v !== 'number' || !isFinite(v) || v < 0) return null;
      }
    }
    return o;
  } catch (e) { return null; }
}

// 1日ぶんの入れ物（純粋）
function _lbCalSlotsDay(rec, key) {
  var d = rec[key];
  if (!d || typeof d !== 'object') d = {};
  for (var i = 0; i < LB_CALSLOTS_KINDS.length; i++) d[LB_CALSLOTS_KINDS[i]] = Number(d[LB_CALSLOTS_KINDS[i]] || 0);
  d.usedMs = Number(d.usedMs || 0);
  rec[key] = d;
  return d;
}

// 直近 KEEP_DAYS 日だけ残す（純粋）。キーは yyyy-MM-dd なので文字列の順で新しい順に並ぶ
function _lbCalSlotsPrune(rec) {
  var keys = [];
  for (var k in rec) if (/^\d{4}-\d{2}-\d{2}$/.test(k)) keys.push(k); else delete rec[k];
  keys.sort(); keys.reverse();
  for (var i = LB_CALSLOTS.KEEP_DAYS; i < keys.length; i++) delete rec[keys[i]];
  return rec;
}

function _lbCalSlotsProp() { return PropertiesService.getScriptProperties(); }

// 配線の印（5分ごとの lbCalSyncTick が毎回書く）
function _lbCalSlotsWired() {
  try {
    _lbCalSlotsProp().setProperty(LB_CALSLOTS.WIRED_PROP, String(LB_HEALTH_BUILD).split(' ')[0] + '|' + Date.now());
  } catch (e) { Logger.log('[calslots] 配線の印を書けませんでした: ' + (e && e.message)); }
}

// 予約直後の実行が、5分ごとのトリガーと同じユーザーで動いているか。
//   ★GAS の getProjectTriggers は「いまのユーザーのトリガー」だけを返す。
//     予約直後の実行から lbCalSyncTick のトリガーが見えれば、同じユーザー＝ユーザーロックが効く。
//     メールを読まないので、新しい権限（userinfo.email）は要らない（関門②）。
//   戻り値：'same' / 'mismatch' / 'unknown'（読めない）
function _lbCalSlotsSameUser() {
  try {
    var ts = ScriptApp.getProjectTriggers();
    for (var i = 0; i < ts.length; i++) if (ts[i].getHandlerFunction() === LB_CALSYNC.TICK_HANDLER) return 'same';
    return 'mismatch';
  } catch (e) { return 'unknown'; }
}

// 当日の記録をユーザーロックの中で読み書きする。fn(day) が false を返したら書かない
//   戻り値：'ok' / 'nolock' / 'bad'
function _lbCalSlotsWithRecord(nowMs, fn) {
  var lock = null;
  try { lock = LockService.getUserLock(); } catch (e) { lock = null; }
  if (!lock) return 'nolock';
  var got = false;
  try { got = lock.tryLock(3000); } catch (e1) { got = false; }
  if (!got) return 'nolock';
  try {
    var p = _lbCalSlotsProp();
    var raw = p.getProperty(LB_CALSLOTS.COUNT_PROP);
    var rec = _lbCalSlotsParse(raw);
    if (rec === null) {
      //   壊れていた：同じロックの中で退避して作り直す。この回は押し出さない
      try { p.setProperty(LB_CALSLOTS.BAD_PROP, String(raw).slice(0, 2000)); } catch (e2) {}
      p.setProperty(LB_CALSLOTS.COUNT_PROP, '{}');
      p.setProperty(LB_CALSLOTS.REC_ERR_PROP, Date.now() + '|BAD_JSON');
      return 'bad';
    }
    var day = _lbCalSlotsDay(rec, _lbCalSlotsDayKey(nowMs));
    if (fn(day) === false) return 'ok';
    p.setProperty(LB_CALSLOTS.COUNT_PROP, JSON.stringify(_lbCalSlotsPrune(rec)));
    return 'ok';
  } finally { try { lock.releaseLock(); } catch (e3) {} }
}

function _lbCalSlotsLost() {
  try { _lbCalSlotsProp().setProperty(LB_CALSLOTS.LOST_PROP, String(Date.now())); } catch (e) {}
}

// 日次点検（設計42）。get(k) で Script Property を読む（検査で差し替えられるように）。
//   戻り値：[{ key, severity, count, detail }]（重大度は既存の high / warn だけ）
function lbCalSlotsDailyCheck(nowMs, get) {
  var out = [];
  function add(key, sev, n, detail) { if (n) out.push({ key: key, severity: sev, count: n, detail: detail }); }
  var calOk = Number(get('LB_CALSYNC_LAST_OK') || 0);
  var wired = String(get(LB_CALSLOTS.WIRED_PROP) || '').split('|');
  var ver = String(LB_HEALTH_BUILD).split(' ')[0];
  if (calOk && nowMs - calOk <= 15 * 60000) {
    var wAt = Number(wired[1] || 0);
    if (!wired[0] || !wAt || nowMs - wAt > 30 * 60000 || wired[0] !== ver) {
      add('calslots_unwired', 'high', 1, 'カレンダー同期は動いているのに、枠のすぐ押し出し（設計42）の配線の印が無い・古い・版が違う（反映漏れの疑い）: '
          + (wired[0] || '記録なし'));
    }
  }
  var rawErr = String(get(LB_CALSLOTS.REC_ERR_PROP) || '');
  var errAt = Number(rawErr.split('|')[0] || 0);
  if (errAt && nowMs - errAt <= 86400000) {
    add('calslots_record', 'high', 1, '枠のすぐ押し出しが止まる記録の異常: ' + (rawErr.split('|')[1] || '?'));
  }
  var lost = Number(get(LB_CALSLOTS.LOST_PROP) || 0);
  if (lost && nowMs - lost <= 86400000) add('calslots_lost', 'warn', 1, '件数を書けなかった回がある（ロックが取れない）');
  var last = Number(String(get(LB_CALSLOTS.LAST_PROP) || '').split('|')[0] || 0);
  var start = Number(get(LB_CALSLOTS.START_PROP) || 0);
  if (start && start > last && nowMs - start > 10 * 60000) add('calslots_unfinished', 'warn', 1, '始めたまま終わっていない押し出しがある（GAS の強制終了の疑い）');

  var rec = _lbCalSlotsParse(get(LB_CALSLOTS.COUNT_PROP));
  if (rec === null) { add('calslots_record', 'high', 1, '件数の記録が壊れている'); return out; }
  var y = rec[_lbCalSlotsDayKey(nowMs - 86400000)];
  if (!y) return out;
  var n = function (k) { return Number(y[k] || 0); };
  if (n('changed') > 0 && n('sent') + n('stale') === 0) {
    add('calslots_none_sent', 'high', n('changed'), '昨日カレンダーの変更が ' + n('changed') + ' 回あったのに、枠を1回も送れていない（失敗 ' + n('error') + '・ロック見送り ' + n('lockSkip') + '）');
  }
  if (n('error') >= 3) add('calslots_error', 'warn', n('error'), '昨日の押し出しの失敗 ' + n('error') + ' 回');
  if (n('capped') > 0) add('calslots_capped', 'warn', n('capped'), '昨日は目標予算（30分）に達し、' + n('capped') + ' 回見送った（10分ごとの押し出しが拾う）');
  if (n('lockSkip') >= 5 || (n('changed') > 0 && n('lockSkip') >= n('changed') * 0.2)) {
    add('calslots_lockskip', 'warn', n('lockSkip'), '昨日のロック見送り ' + n('lockSkip') + ' 回（変更 ' + n('changed') + ' 回）');
  }
  if (n('usedMs') > LB_CALSLOTS.BUDGET_MS || n('slow') > 0) {
    add('calslots_over', 'warn', 1, '昨日の使った時間 ' + Math.round(n('usedMs') / 1000) + '秒（目標 1800秒）・115秒を超えた回 ' + n('slow'));
  }
  return out;
}

// 同期の後に呼ぶ入口。who = 'TICK'（5分ごと）/ 'AFTER'（予約直後）。例外は外へ出さない（同期そのものは済んでいる）
function _lbCalSlotsAfter(r, who) {
  try {
    if (!_lbCalSlotsShouldRun(r)) return 'skip';
    var p = _lbCalSlotsProp();
    if (p.getProperty(LB_CALSLOTS.ON_PROP) === '0') return 'off';
    if (who !== 'TICK') {
      //   予約直後：5分ごとのトリガーと別のユーザーならユーザーロックが効かない。分からないときも押し出さない（10分ごとが拾う）
      var same = _lbCalSlotsSameUser();
      if (same !== 'same') {
        p.setProperty(LB_CALSLOTS.REC_ERR_PROP, Date.now() + '|' + (same === 'mismatch' ? 'TICK_NOT_VISIBLE' : 'USER_UNKNOWN'));
        return 'user';
      }
    }
    var go = false, why = '';
    var st = _lbCalSlotsWithRecord(Date.now(), function (day) {
      if (day.usedMs >= LB_CALSLOTS.BUDGET_MS) { day.capped++; why = 'capped'; return true; }
      day.changed++; go = true; return true;
    });
    if (st === 'nolock') { _lbCalSlotsLost(); return 'nolock'; }
    if (st === 'bad') return 'bad';
    if (!go) {
      p.setProperty(LB_CALSLOTS.LAST_PROP, Date.now() + '|' + (why || 'none') + '|0');
      return why || 'none';
    }
    var t0 = Date.now();
    p.setProperty(LB_CALSLOTS.START_PROP, String(t0));
    var res, thrown = '';
    try { res = pushToEdgeSlots(); } catch (eP) { res = 'ERROR'; thrown = String((eP && eP.message) || eP); }
    var ms = Date.now() - t0;
    var kind = _lbCalSlotsClassify(res);
    //   ★失敗の理由を残す（2026-11-13）。「error」だけでは、ロック待ちの後に送信で落ちたのか、
    //     枠の作り直しが読めなかったのか（UNKNOWN_SNAPSHOT 等）を見分けられなかった。
    //     成功で上書きされないよう別の Property に置く。URL は伏せ、長さを切る。
    if (kind === 'error') {
      try { p.setProperty(LB_CALSLOTS.LAST_ERR_PROP, Date.now() + '|' + _lbCalSlotsWhy(res, thrown) + '|' + ms); } catch (eW) {}
    }
    var st2 = _lbCalSlotsWithRecord(Date.now(), function (day) {
      day[kind]++;
      day.usedMs += ms;
      if (ms > LB_CALSLOTS.SLOW_MS) day.slow++;
      return true;
    });
    if (st2 !== 'ok') _lbCalSlotsLost();
    p.setProperty(LB_CALSLOTS.LAST_PROP, Date.now() + '|' + kind + '|' + ms);
    Logger.log('[calslots] カレンダーの変更で枠を押し出しました: ' + kind + ' ' + ms + 'ms');
    return kind;
  } catch (e) {
    Logger.log('[calslots] 例外（10分ごとの押し出しが拾います）: ' + String((e && e.message) || e).slice(0, 120));
    try { _lbCalSlotsProp().setProperty(LB_CALSLOTS.LAST_PROP, Date.now() + '|error|0'); } catch (e2) {}
    return 'error';
  }
}

// ★ここで例外を外へ出してはいけない。予約は既に成立している。
// 一回限りトリガーが作れなかったことを記録する。
//   ★ログだけでは誰も気づけない。原因はほぼ「上限20本に当たった」。
//     その状態では二重書きの速い道も黙って止まる。
function _lbNoteTriggerFail(where, err) {
  try {
    var p = PropertiesService.getScriptProperties();
    var arr = [];
    try { arr = JSON.parse(p.getProperty('LB_TRIGGER_FAIL') || '[]'); } catch (e) { arr = []; }
    if (Object.prototype.toString.call(arr) !== '[object Array]') arr = [];
    arr.unshift({ at: Date.now(), where: String(where || ''), msg: String((err && err.message) || '').slice(0, 120) });
    arr = arr.slice(0, 20);
    p.setProperty('LB_TRIGGER_FAIL', JSON.stringify(arr));
  } catch (e) { Logger.log('トリガー作成の失敗を記録できませんでした: ' + (e && e.message)); }
}

function _lbScheduleCalSync() {
  if (!_calsyncAutoOn()) return false;
  try {
    // 同時刻に複数の予約が入っても1本にまとめる（同期は全量を読み直すので1回で足りる）
    _lbCleanCalSyncAfterTriggers();
    ScriptApp.newTrigger(LB_CALSYNC.AFTER_HANDLER).timeBased().after(1000).create();
    _LB_CAL_SCHEDULED = true;   // 設計45b：作れた（handleLineGet が保留した LINE 通知を後ろへ回してよい）
    return true;
  } catch (e) {
    // 作れなくても予約は通る。5分ごとの同期が最大5分で拾う。
    Logger.log('[calsync] 予約直後の同期を予約できませんでした（5分ごとの同期で反映されます）: ' + (e && e.message));
    //   ★作れなかったことを記録する（2026-10-09）。
    //     いままでログだけで、**誰も気づけなかった。**
    //     作れない原因はほぼ「トリガーが上限（20本）に当たった」。
    //     その状態では二重書きの速い道も黙って止まり、心拍（15分）まで遅れる。
    //     一時的なら害は小さいが、**続いていれば上限の問題なので知る必要がある。**
    _lbNoteTriggerFail('calsyncAfter', e);
    return false;
  }
}

// ------------------------------------------------------------
// トリガーの登録／解除（★オーナーがGASエディタで1回実行する）
// ------------------------------------------------------------
function setupCalSyncTrigger() {
  // 設定が揃っていなければ始めない。5分ごとに失敗し続けるのを防ぐ（setupEdgeJobTrigger と同じ考え方）。
  if (!_edgeProp('EDGE_URL') || !_edgeProp('EDGE_SECRET')) {
    Logger.log('❌ EDGE_URL / EDGE_SECRET が未設定です。スクリプト プロパティに登録してから実行してください。');
    return;
  }
  var all = ScriptApp.getProjectTriggers(), removed = 0;
  for (var i = 0; i < all.length; i++) {
    var h = all[i].getHandlerFunction();
    // 重複登録を防ぐ。pushCalSync を直接登録してしまった場合も外す（二重に走らせない）。
    if (h === LB_CALSYNC.TICK_HANDLER || h === 'pushCalSync') { ScriptApp.deleteTrigger(all[i]); removed++; }
  }
  // ★5分ごと（2026-10-02 変更）。1分ごとにすると無料アカウントの実行枠を超える。
  //   1440回/日 × 3〜5秒 ＝ 1日72〜120分。無料の上限は90分/日で、しかも
  //   edgeJobPoll も1分ごとに動いている。枠を使い切ると**リマインド・予約通知・
  //   残数の押し出しが全部止まる**。顧客に届く通知が止まるのが最悪なので、
  //   同期の粒度を落とす側を選ぶ。
  //   粗くしても実害が小さいのは、予約・変更・取消の直後は一回限りトリガーで
  //   即座に押し出すため。定期が拾うのは「カレンダーの直接編集」だけで、
  //   そこは最大5分の遅れを許容できる（いまのキャッシュは11分なので改善になる）。
  ScriptApp.newTrigger(LB_CALSYNC.TICK_HANDLER).timeBased()
    .everyMinutes(LB_CALSYNC.EVERY_MINUTES).create();
  _calsyncSetProp(LB_CALSYNC.ON_PROP, '1');
  _calsyncSetProp(LB_CALSYNC.FAILS_PROP, '0');
  Logger.log('✅ カレンダー → D1 の同期を' + LB_CALSYNC.EVERY_MINUTES + '分ごとに設定しました（' + LB_CALSYNC.TICK_HANDLER + '）'
             + (removed ? '／古い登録 ' + removed + '件を外しました' : ''));
  Logger.log('   予約の確定・変更・取消の直後にも、1秒後の一回限りトリガーで押し出します。');
  Logger.log('   元栓 EDGE_PUSH_ON = ' + (_edgeEnabled() ? '1（動きます）' : '1 ではありません（このままでは何も送りません）'));
  Logger.log('   同期だけ止めるときは LB_CALSYNC_ON を 0 に／トリガーごと外すときは stopCalSyncTrigger()。');
  Logger.log('   状態の確認は calSyncStatus()。');
}

function stopCalSyncTrigger() {
  _calsyncSetProp(LB_CALSYNC.ON_PROP, '0');
  var all = ScriptApp.getProjectTriggers(), removed = 0;
  for (var i = 0; i < all.length; i++) {
    var h = all[i].getHandlerFunction();
    if (h === LB_CALSYNC.TICK_HANDLER || h === LB_CALSYNC.AFTER_HANDLER) { ScriptApp.deleteTrigger(all[i]); removed++; }
  }
  Logger.log('カレンダー同期を止めました（外したトリガー ' + removed + '件・LB_CALSYNC_ON=0）。'
             + '押し出し全体（EDGE_PUSH_ON）は触っていません。');
}

// ------------------------------------------------------------
// 状態（日次点検から相乗りできる形で返す。個人情報は含まない）
// ------------------------------------------------------------
function calSyncHealth() {
  var on = _calsyncAutoOn();
  var lastOk = Number(_edgeProp(LB_CALSYNC.LAST_OK_PROP) || 0);
  var ageMs = lastOk ? (Date.now() - lastOk) : null;
  var alive = false;
  try {
    var all = ScriptApp.getProjectTriggers();
    for (var i = 0; i < all.length; i++) {
      if (all[i].getHandlerFunction() === LB_CALSYNC.TICK_HANDLER) { alive = true; break; }
    }
  } catch (e) {}
  return {
    on: on,
    triggerAlive: alive,
    lastOkMs: lastOk || null,
    ageMin: (ageMs == null) ? null : Math.round(ageMs / 60000),
    fails: Number(_edgeProp(LB_CALSYNC.FAILS_PROP) || 0),
    lastError: _edgeProp(LB_CALSYNC.LAST_ERR_PROP),
    // 動かしているつもりなのに成功が途絶えている＝空き枠が古いまま配られている
    stale: !!(on && (lastOk === 0 || (ageMs != null && ageMs > LB_CALSYNC.STALE_MS)))
  };
}

function calSyncStatus() {
  var h = calSyncHealth();
  var out = ['===== カレンダー → D1 同期の状態 ====='];
  out.push('同期: ' + (h.on ? '動かす設定' : '止めている（EDGE_PUSH_ON か LB_CALSYNC_ON）'));
  out.push('5分ごとのトリガー: ' + (h.triggerAlive ? 'あり' : 'なし（setupCalSyncTrigger() を実行してください）'));
  out.push('最後に成功: ' + (h.lastOkMs ? (h.ageMin + '分前') : 'まだ成功していません'));
  out.push('連続失敗: ' + h.fails + '回' + (h.lastError ? '（最後の理由 ' + h.lastError + '）' : ''));
  if (h.stale) out.push('⚠️ 15分以上成功していません。公開中の世代が古いままです。');
  Logger.log(out.join('\n'));
  return h;
}

// ============================================================
// ① の仕上げ：GASの空き枠とD1の空き枠を突き合わせる（2026-10-03）
//
//   完了条件は「GASとD1が同じ答えを出すこと」。手元のテストでは52件すべて
//   一致しているが、本番のカレンダーには想定外の形が必ずある。
//
//   ★7日間待たずに済ませる（2026-10-03 オーナー提案）。
//     いまのカレンダーのデータで「いま」をずらしながら計算すれば、
//     本来7日かけても踏めるとは限らない状況を**狙って踏める**：
//       ・25日の翌月解放  ・月またぎで地平が伸びる瞬間
//       ・締め切りの境界（午前枠の前日22時／他は開始180分前）
//     両方が同じデータ・同じ時点で計算するので、一致すべきである。
//
//   ★送るのは時刻とトレーナーIDだけ。氏名もタイトルも送らない。
// ============================================================

// 突き合わせを1回ぶん送る。nowMsOpt を渡すと、その時点として計算する。
//   nowMsOpt を渡したとき（＝時点をずらした突き合わせ）は sweep:true を付ける。
//   Worker側は「時計がずれている」要求を既定で拒否するが、ここは意図してずらすため。
function pushCalCompare(nowMsOpt) {
  if (!_edgeEnabled()) return { ok: false, code: 'EDGE_OFF' };
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return { ok: false, code: 'EDGE_NOT_CONFIGURED' };

  var nowMs = (nowMsOpt != null) ? Number(nowMsOpt) : new Date().getTime();

  // ★比べる範囲は「実時刻の地平」に固定する（2026-10-03）。
  //   D1の地平は押し出した時点（＝実時刻）で決まる。時点をずらすと、
  //   ずらした時点の地平（例：1日前なら前日0時から／25日なら翌月末まで）が
  //   D1の地平からはみ出し、**比較そのものが成立しない**（horizon で落ちる）。
  //   実際、最初の実行で10時点が horizon で止まった。
  //   範囲は固定し、ずらすのは「いま」だけにする。
  //   ★この結果、25日の解放や月末の地平の伸びは比較できない（範囲がD1にない）。
  //     そこは実際にその日が来たときに確認する。範囲を無理に広げてD1側の地平を
  //     動かすと、公開中の世代を壊すので採らない。
  var realNow = new Date();
  var horizonEnd = _lbBookingHorizonEnd(realNow);
  var fromMs = new Date(realNow.getFullYear(), realNow.getMonth(), realNow.getDate(), 0, 0, 0).getTime();
  var toMs = horizonEnd.getTime();

  // ★GASの答え。ここは本番と同じ関数を使う（別の実装で作ると比較の意味がない）。
  var slots;
  try { slots = buildAvailableSlots(null, nowMs) || []; }
  catch (e) { Logger.log('⛔ 突き合わせ中止: 空き枠を作れません: ' + e.message); return { ok: false, code: 'BUILD_FAILED' }; }

  // 送るのは3つだけ。氏名・タイトル・顧客情報は入れない。
  var payload = {
    fromMs: fromMs, toMs: toMs,
    ruleVersion: LB_CALSYNC_RULE_VERSION,
    flag1f: _calsyncUse1F() ? 'on' : 'off',
    nowMs: nowMs,
    trainers: CALENDAR_IDS.TRAINERS.map(function (t) { return { id: t.id, hidden: !!t.hidden }; }),
    ownerWindow: _lbOwnerSlotWindow(),
    requiredCalendars: _calsyncCalendars(),
    sweep: (nowMsOpt != null),      // 時点をずらしているときだけ true
    slots: slots.map(function (s) {
      return { startMs: new Date(s.startISO).getTime(), trainerId: s.trainerId, trialOk: s.trialOk !== false };
    })
  };

  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/calcompare', {
    method: 'post', contentType: 'application/json',
    headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), text = res.getContentText();
  if (code !== 200) { Logger.log('❌ 突き合わせ失敗 HTTP ' + code + ': ' + text.slice(0, 300)); return { ok: false, code: 'HTTP_' + code }; }
  var out = {};
  try { out = JSON.parse(text); } catch (e) { out = {}; }
  return { ok: true, result: out, gasSlots: slots.length };
}

// 5分ごとの同期のあとに、そのまま突き合わせる。
//   ★押し出した直後に比べる。別のタイミングで比べると、D1が最大7分古いせいで
//     「カレンダー変更直後の時間差」が大量の不一致として記録され、本当の実装差が埋もれる。
function lbCalSyncAndCompare() {
  var sync = pushCalSync();
  if (!sync || !sync.ok) return sync;
  var cmp = pushCalCompare();
  if (cmp && cmp.ok && cmp.result) {
    var r = cmp.result;
    if (r.compared === false) Logger.log('突き合わせ: 比較できませんでした（' + r.reason + '）');
    else Logger.log('突き合わせ: ' + (r.matched ? '✅ 一致' : '❌ 食い違い')
                    + ' GAS ' + r.gasCount + '件 / D1 ' + r.d1Count + '件');
  }
  return { sync: sync, compare: cmp };
}

// ------------------------------------------------------------
// 一括の突き合わせ（オーナーがGASエディタで1回実行する）
//
//   時点をずらして何度も比べる。7日間の観察の代わりになる。
//   ★カレンダーを何度も読むので重い。GASの実行時間（6分）に収まるよう、
//     既定では時点を絞ってある。足りなければ日を分けて実行する。
// ------------------------------------------------------------
function calCompareSweep() {
  Logger.log(calCompareSweepText());
}

function calCompareSweepText() {
  var out = [];
  function say(x) { out.push(x); }
  var now = new Date(), nowMs = now.getTime();

  say('===== GASとD1の空き枠を、時点をずらして突き合わせます =====');
  say('版: ' + LB_CALSYNC_RULE_VERSION + ' ／ 1Fフラグ: ' + (_calsyncUse1F() ? 'on' : 'off'));
  say('※ 送るのは時刻とトレーナーIDだけ。氏名もタイトルも送りません。');
  say('');

  if (!_edgeEnabled()) { say('⛔ EDGE_PUSH_ON が 1 ではありません'); return out.join('\n'); }

  // まず、いまの状態をD1へ押し出す。これをしないと「古いD1」と比べることになる。
  var sync = pushCalSync();
  if (!sync || !sync.ok) {
    say('⛔ 先にD1へ押し出す段で止まりました: ' + ((sync && sync.code) || '不明'));
    return out.join('\n');
  }
  say('D1へ押し出しました（' + (sync.sent || 0) + '件）');
  say('');

  // 狙って踏みたい時点。カレンダーのデータは「いま」のものを使い、
  //   計算の基準時刻だけをずらす。両方が同じデータ・同じ時点で計算する。
  var day = 24 * 60 * 60 * 1000;
  var points = [];
  points.push({ label: 'いま', ms: nowMs });
  for (var d = 1; d <= 7; d++) points.push({ label: d + '日前', ms: nowMs - d * day });
  // 月のかたちが変わる時点（25日の翌月解放・月末・月初）
  //   ★これらは「その時点の地平」がD1の地平と違うため、比較できないことがある。
  //     比較できるかは Worker が判定する（horizon）。出しておいて、
  //     できなかったものは理由とともに一覧に残す（黙って消さない）。
  var y = now.getFullYear(), mo = now.getMonth();
  points.push({ label: '今月25日 10時（翌月の解放）', ms: new Date(y, mo, 25, 10, 0, 0).getTime() });
  points.push({ label: '今月24日 10時（解放の前日）', ms: new Date(y, mo, 24, 10, 0, 0).getTime() });
  points.push({ label: '月末 23時', ms: new Date(y, mo + 1, 0, 23, 0, 0).getTime() });
  points.push({ label: '翌月1日 9時', ms: new Date(y, mo + 1, 1, 9, 0, 0).getTime() });
  // 締め切りの境界（午前枠は前日22時・他は開始180分前）
  points.push({ label: '今日 22時（午前枠の締め切り）', ms: new Date(y, mo, now.getDate(), 22, 0, 0).getTime() });
  points.push({ label: '今日 21時59分', ms: new Date(y, mo, now.getDate(), 21, 59, 0).getTime() });

  var okCount = 0, ngCount = 0, skipCount = 0, details = [];
  for (var i = 0; i < points.length; i++) {
    var p = points[i];
    var cmp;
    try { cmp = pushCalCompare(p.ms); } catch (e) { cmp = { ok: false, code: 'EXCEPTION', detail: e.message }; }

    if (!cmp || !cmp.ok) {
      ngCount++;
      say('  ❌ ' + p.label + ' … 送れませんでした（' + ((cmp && cmp.code) || '不明') + '）');
      continue;
    }
    var r = cmp.result || {};
    if (r.compared === false) {
      skipCount++;
      say('  ⏭ ' + p.label + ' … 比較できず（' + r.reason + '）');
      continue;
    }
    if (r.matched) {
      okCount++;
      say('  ✅ ' + p.label + ' … 一致（' + r.gasCount + '枠）');
    } else {
      ngCount++;
      say('  ❌ ' + p.label + ' … 食い違い（GAS ' + r.gasCount + ' / D1 ' + r.d1Count + '）');
      // どのトレーナーで、どの時間帯が違うか
      var trs = r.trainers || [];
      for (var t = 0; t < trs.length; t++) {
        if (trs[t].matched) continue;
        var c = trs[t].counts || {};
        details.push('     ' + p.label + ' / ' + trs[t].trainerId
          + '：GASだけ ' + (c.onlyGas || 0) + '件 ／ D1だけ ' + (c.onlyD1 || 0) + '件'
          + ' ／ 体験の可否 ' + (c.trial || 0) + '件');
        if ((trs[t].onlyGas || []).length) details.push('       GASだけ: ' + trs[t].onlyGas.slice(0, 5).join(' / '));
        if ((trs[t].onlyD1 || []).length) details.push('       D1だけ: ' + trs[t].onlyD1.slice(0, 5).join(' / '));
      }
    }
  }

  say('');
  say('────── 結果 ──────');
  say('  一致 ' + okCount + ' / 食い違い ' + ngCount + ' / 比較できず ' + skipCount
      + '（全 ' + points.length + ' 時点）');
  if (details.length) {
    say('');
    say('■ 食い違いの中身');
    for (var k = 0; k < details.length; k++) say(details[k]);
  }
  say('');
  if (ngCount > 0) {
    say('⛔ 食い違いがあります。切り替える前に、上の中身を潰してください。');
  } else if (okCount === 0) {
    say('⛔ 1つも比較できていません。切り替えの判断材料がありません。');
  } else if (skipCount === 0) {
    say('✅ すべての時点で一致しました。読み取りをD1へ切り替える判断材料が揃っています。');
  } else {
    // 比較できた分はすべて一致している。できなかった分の理由で意味が変わる。
    say('△ 比較できた ' + okCount + ' 時点はすべて一致しました（食い違い 0）。');
    say('   比較できなかった ' + skipCount + ' 時点は、理由を見て判断してください。');
    say('     horizon … その時点の地平がD1の範囲外。**実装の問題ではない**。');
    say('               25日の解放・月末の地平の伸びは、その日が来たときに確認する。');
    say('     stale   … D1が古い。押し出しの直後に実行し直す。');
    say('     rule / flag / calendars … 設定が食い違っている。先にそこを揃える。');
  }
  return out.join('\n');
}

// ============================================================
// 任意の月を検証する（D1に触らない・2026-10-03 オーナー提案）
//
//   D1経由の突き合わせは、D1が持っている地平の中しか比べられない。
//   地平は「いま」で決まるので、**25日の翌月解放や月末の地平の伸び**を比べられなかった。
//   かといって9月のデータをD1へ押し出すと、公開中の世代が9月になって本番が壊れる。
//
//   だから予定をそのまま送り、Workerに同じ計算をさせて比べる。
//   **D1には一切触らない**ので本番は無傷のまま、過ぎた月の実データで確かめられる。
//   9月は実際に25日の解放が起きた月なので、そのときの形をそのまま検証できる。
// ============================================================

// 指定した期間の予定を読んで、D1に入れる形に直す（押し出しはしない）。
function _calsyncEventsFor(fromDate, toDate) {
  var cals = _calsyncCalendars();
  var events = [], invalid = [];
  for (var c = 0; c < cals.length; c++) {
    var cal = null;
    try { cal = CalendarApp.getCalendarById(cals[c].calendarId); } catch (e) { cal = null; }
    if (!cal) return { ok: false, code: 'CALENDAR_UNREADABLE', calendarId: cals[c].calendarId };
    var evs;
    try { evs = cal.getEvents(fromDate, toDate); }
    catch (e2) { return { ok: false, code: 'CALENDAR_FETCH_FAILED', detail: String(e2.message).slice(0, 120) }; }

    for (var j = 0; j < evs.length; j++) {
      var ev = evs[j];
      var cls = _calsyncClassify(cals[c].role, ev.getTitle());
      if (cls.effect === 'ignore') continue;
      var s = ev.getStartTime(), e3 = ev.getEndTime();
      var sMs = s ? s.getTime() : null, eMs = e3 ? e3.getTime() : null;
      var id = ''; try { id = String(ev.getId() || ''); } catch (eId) { id = ''; }
      if (!id) { invalid.push({ reason: 'NO_EVENT_ID' }); continue; }
      if (sMs == null || eMs == null || !isFinite(sMs) || !isFinite(eMs)) { invalid.push({ reason: 'NOT_INTEGER_MS' }); continue; }
      if (eMs <= sMs) { invalid.push({ reason: eMs < sMs ? 'REVERSED' : 'ZERO_WIDTH' }); continue; }
      var allDay = 0; try { allDay = ev.isAllDayEvent() ? 1 : 0; } catch (eA) { allDay = 0; }
      events.push({
        calendarId: cals[c].calendarId, eventId: id + '#' + String(sMs),
        role: cals[c].role, trainerId: cls.trainerId || cals[c].trainerId || null,
        effect: cls.effect, reason: cls.reason,
        startAt: sMs, endAt: eMs, allDay: allDay
      });
    }
  }
  return { ok: true, events: events, invalid: invalid };
}

// 1つの時点について、D1を使わずに突き合わせる。
function _calCompareDirectAt(nowMs, fromMs, toMs, events) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return { ok: false, code: 'EDGE_NOT_CONFIGURED' };

  var slots;
  try { slots = buildAvailableSlots(null, nowMs) || []; }
  catch (e) { return { ok: false, code: 'BUILD_FAILED', detail: e.message }; }

  var payload = {
    fromMs: fromMs, toMs: toMs, nowMs: nowMs,
    trainers: CALENDAR_IDS.TRAINERS.map(function (t) { return { id: t.id, hidden: !!t.hidden }; }),
    ownerWindow: _lbOwnerSlotWindow(),
    events: events,
    slots: slots.map(function (s) {
      return { startMs: new Date(s.startISO).getTime(), trainerId: s.trainerId, trialOk: s.trialOk !== false };
    })
  };
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/calcompare/direct', {
    method: 'post', contentType: 'application/json',
    headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), text = res.getContentText();
  if (code !== 200) return { ok: false, code: 'HTTP_' + code, body: text.slice(0, 300) };
  var out = {}; try { out = JSON.parse(text); } catch (e) { out = {}; }
  return { ok: true, result: out };
}

// 過ぎた月を検証する。オーナーがGASエディタで実行する。
//   月を変えたいときは下の ym を書き換える（'2026-09' の形）。
function calCompareMonth() {
  var ym = '2026-09';          // ← 検証したい月
  Logger.log(calCompareMonthText(ym));
}

function calCompareMonthText(ym) {
  var out = [];
  function say(x) { out.push(x); }
  var m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return '月を YYYY-MM の形で指定してください（例 2026-09）。';
  var y = Number(m[1]), mo = Number(m[2]) - 1;

  say('===== ' + ym + ' の空き枠を突き合わせます（D1には触りません）=====');
  say('※ 予定をそのまま送り、Workerに同じ計算をさせて比べます。');
  say('   本番のD1は無傷のままです。過ぎた月の実データで確かめられます。');
  say('');

  if (!_edgeEnabled()) { say('⛔ EDGE_PUSH_ON が 1 ではありません'); return out.join('\n'); }

  // その月の予定をまとめて1回だけ読む（時点ごとに読み直すとAPIを無駄に叩く）
  var monthStart = new Date(y, mo, 1, 0, 0, 0);
  var monthEnd = new Date(y, mo + 2, 1, 0, 0, 0);   // 翌月末まで（25日の解放で翌月が見えるため）
  var got = _calsyncEventsFor(monthStart, monthEnd);
  if (!got.ok) { say('⛔ 予定を読めません: ' + got.code + ' ' + (got.calendarId || got.detail || '')); return out.join('\n'); }
  say('読んだ予定: ' + got.events.length + '件（壊れていた予定 ' + got.invalid.length + '件）');
  say('');

  // その月に起きた「月のかたちが変わる瞬間」を狙う
  var points = [
    { label: ym + '-01 09時（月初）', d: new Date(y, mo, 1, 9, 0, 0) },
    { label: ym + '-10 12時（平常時）', d: new Date(y, mo, 10, 12, 0, 0) },
    { label: ym + '-20 10時（シフト提出）', d: new Date(y, mo, 20, 10, 0, 0) },
    { label: ym + '-24 10時（解放の前日）', d: new Date(y, mo, 24, 10, 0, 0) },
    { label: ym + '-25 10時（★翌月の解放）', d: new Date(y, mo, 25, 10, 0, 0) },
    { label: ym + '-25 23時（解放日の夜）', d: new Date(y, mo, 25, 23, 0, 0) },
    { label: '月末 12時', d: new Date(y, mo + 1, 0, 12, 0, 0) },
    { label: '月末 23時', d: new Date(y, mo + 1, 0, 23, 0, 0) },
    { label: '翌月1日 9時', d: new Date(y, mo + 1, 1, 9, 0, 0) }
  ];

  var okCount = 0, ngCount = 0, details = [];
  for (var i = 0; i < points.length; i++) {
    var p = points[i], nowMs = p.d.getTime();
    // ★その時点の地平で比べる。D1を使わないので、範囲を固定する必要がない。
    //   これが D1経由では比べられなかった「月のかたちが変わる瞬間」を見る鍵。
    var hEnd = _lbBookingHorizonEnd(p.d);
    var fromMs = new Date(p.d.getFullYear(), p.d.getMonth(), p.d.getDate(), 0, 0, 0).getTime();
    var toMs = hEnd.getTime();

    var r;
    try { r = _calCompareDirectAt(nowMs, fromMs, toMs, got.events); }
    catch (e) { r = { ok: false, code: 'EXCEPTION', detail: e.message }; }

    if (!r || !r.ok) {
      ngCount++;
      say('  ❌ ' + p.label + ' … 送れませんでした（' + ((r && r.code) || '不明') + '）');
      continue;
    }
    var x = r.result || {};
    if (x.matched) {
      okCount++;
      say('  ✅ ' + p.label + ' … 一致（' + x.gasCount + '枠）');
    } else {
      ngCount++;
      say('  ❌ ' + p.label + ' … 食い違い（GAS ' + x.gasCount + ' / D1 ' + x.d1Count + '）');
      var trs = x.trainers || [];
      for (var t = 0; t < trs.length; t++) {
        if (trs[t].matched) continue;
        var c = trs[t].counts || {};
        details.push('     ' + p.label + ' / ' + trs[t].trainerId
          + '：GASだけ ' + (c.onlyGas || 0) + '件 ／ D1だけ ' + (c.onlyD1 || 0) + '件'
          + ' ／ 体験の可否 ' + (c.trial || 0) + '件');
        if ((trs[t].onlyGas || []).length) details.push('       GASだけ: ' + trs[t].onlyGas.slice(0, 5).join(' / '));
        if ((trs[t].onlyD1 || []).length) details.push('       D1だけ: ' + trs[t].onlyD1.slice(0, 5).join(' / '));
      }
    }
  }

  say('');
  say('────── 結果 ──────');
  say('  一致 ' + okCount + ' / 食い違い ' + ngCount + '（全 ' + points.length + ' 時点）');
  if (details.length) {
    say('');
    say('■ 食い違いの中身');
    for (var k = 0; k < details.length; k++) say(details[k]);
  }
  say('');
  if (ngCount === 0) {
    say('✅ ' + ym + ' のすべての時点で一致しました。');
    say('   月のかたちが変わる瞬間（25日の解放・月末・月初）も含めて確認できています。');
  } else {
    say('⛔ 食い違いがあります。切り替える前に、上の中身を潰してください。');
  }
  say('');
  say('※ この検証は分類と空き枠の計算を見るものです。');
  say('   D1の読み書き・鮮度判定・世代の公開は calCompareSweep の責務です。両方が要ります。');
  return out.join('\n');
}

// ============================================================
// 枠を作る（段階3-a の土台・2026-10-07）
// ============================================================
//   Worker の /quota/build を呼んで、契約から monthly_quota / ticket_packs を作る。
//
//   ★なぜGASから呼ぶのか
//     Workerの窓口は合言葉（EDGE_SECRET）で守ってある。合言葉を持っているのはGASだけ。
//     CEOは secrets を読めないので、作業依頼（job）→GAS→Worker の順で辿る。
//
//   ★既定は「書かない」
//     Worker側も dry が既定だが、ここでも明示する。
//     枠はすべての残数の土台で、間違えると全員の残数が動く。
//
//   ★人数で区切って、続きがある限り繰り返す
//     会員1人につきWorkerが5本のクエリを投げる。一度に回すとサブリクエスト上限に当たる。
//     next が返る限り after を進める。1回の実行で止まっても、同じ after からやり直せる
//     （枠の書き込みは UPSERT で used に触れないため、二度処理しても壊れない）。
function _edgeQuotaBuild(opts) {
  var o = opts || {};
  var url = _edgeProp('EDGE_URL');
  var secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var base = url.replace(/\/+$/, '');

  // ★Worker側の指定は dry（1=書かない / 0=書く）。こちらは write で受けて変換する。
  //   名前が違うので、どちらを見ているかを取り違えないよう明示しておく。
  var dry = (o.write === true) ? '0' : '1';          // ★既定は書かない（write を明示したときだけ 0）
  var alloc = (o.alloc === true) ? '1' : '';         // 引当も作るか（枠だけ作ると used が0のまま）
  var from = String(o.from || '');
  var to = String(o.to || '');
  var limit = Math.max(1, Math.min(Number(o.limit || 5) || 5, 8));
  var maxPages = Math.max(1, Math.min(Number(o.maxPages || 12) || 12, 40));   // 1回の実行で回す上限

  var after = String(o.after || '');
  var total = { pages: 0, customers: 0, monthlyRows: 0, packRows: 0, allocRows: 0, overflow: 0, wrote: 0,
                skipped: [], issues: [], lastAfter: after, done: false };

  for (var p = 0; p < maxPages; p++) {
    var q = '?dry=' + dry + '&limit=' + limit + '&after=' + encodeURIComponent(after)
          + (alloc ? '&alloc=1' : '')
          + (from ? '&from=' + encodeURIComponent(from) : '')
          + (to ? '&to=' + encodeURIComponent(to) : '');
    var res = UrlFetchApp.fetch(base + '/quota/build' + q, {
      method: 'get',
      headers: { 'X-Ingest-Secret': secret },
      muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    var text = res.getContentText();
    if (code !== 200) throw new Error('quota/build が失敗（HTTP ' + code + '・after=' + after + '）: ' + text.slice(0, 200));

    var r = JSON.parse(text);
    total.pages++;
    total.customers += Number(r.customers || 0);
    total.monthlyRows += Number(r.monthlyRows || 0);
    total.packRows += Number(r.packRows || 0);
    total.allocRows += Number(r.allocRows || 0);
    total.overflow += Number(r.overflow || 0);
    total.wrote += Number(r.wrote || 0);
    // 問題は全部ためる（件数だけだと、何が起きたか分からない）
    for (var i = 0; i < (r.skipped || []).length; i++) total.skipped.push(r.skipped[i]);
    for (var j = 0; j < (r.issues || []).length; j++) total.issues.push(r.issues[j]);

    if (r.done || !r.next) { total.done = true; break; }
    after = String(r.next);
    total.lastAfter = after;
    Utilities.sleep(200);   // Workerを急かさない
  }
  return total;
}

// いまD1に入っている枠を数える（書き込みの結果を、報告ではなく実物で確かめる）。
//   ★「何件作れるか」と「何件入っているか」は別のこと。
//     作る側の報告だけを見ると、書けていなくても気づけない。
// カルテの AI 振り分け（設計39）の日次点検（2026-11-12）。st＝/quota/status?karteai=1 の応答。
//   戻り値：[{ key, severity, count, detail }]（名前・trainer_id は入れない）
//   ★切替が off で0件＝「未使用」の info（注意にしない）。読めないときは0件と言わない
//   ★失敗が続いた（API まで行った回のうち失敗が3回以上かつ半分以上）＝warn。上限到達・鍵なし・読みの未登録（切替が開いているとき）も warn
function lbKarteAiDailyCheck(st) {
  var out = [];
  function add(key, sev, n, detail) { if (n) out.push({ key: key, severity: sev, count: n, detail: detail }); }
  var k = st && st.karteAi;
  if (!k || typeof k !== 'object') {
    add('karte_ai_unreadable', 'warn', 1, 'カルテの AI 振り分けの記録を読めません（Worker が古いか窓口の故障）');
    return out;
  }
  var open = (k.mode === 'on' || k.mode === 'allow');
  var kana = k.kana || {};
  var kanaTxt = kana.table === 'ok'
    ? '読み（かな）未登録のトレーナー ' + Number(kana.missing || 0) + '/' + Number(kana.active || 0) + '名'
    : '読みの登録数は読めません';
  var modeTxt = '切替 ' + (k.mode || '?') + (k.mode === 'allow' ? '（' + Number(k.allowCount || 0) + '名）' : '');
  if (open && k.keySet === false) add('karte_ai_no_key', 'warn', 1, '切替が開いているのに鍵（ANTHROPIC_API_KEY）が登録されていません（ボタンが出ない）');
  //   設計49：形式・考える量の打ち間違い（Worker が formatBad／effortBad を返す版だけ。古い版は undefined＝何も出さない）
  //   ★形式の打ち間違いは AI を閉じる（503 FORMAT）＝ボタンを押しても下書きが出ない。考える量の打ち間違いは黙って low に倒れる
  if (k.formatBad === true) add('karte_ai_format_bad', open ? 'warn' : 'info', 1, 'KARTE_AI_FORMAT の値が "v1"／"v2" 以外です。AI の振り分けは閉じています（wrangler.toml を直す）');
  if (k.effortBad === true) add('karte_ai_effort_bad', open ? 'warn' : 'info', 1, 'KARTE_AI_EFFORT の値が "low"／"medium" 以外です。考える量は low に倒れています（wrangler.toml を直す）');
  if (open && (kana.table !== 'ok' || Number(kana.missing || 0) > 0)) {
    add('karte_ai_kana_missing', 'warn', kana.table === 'ok' ? Number(kana.missing) : 1,
        '切替が開いているのに、' + kanaTxt + '。そのトレーナーの名前のかな書きは伏せられずに外部へ送られます（trainer_master の見出し kana の列に書く）');
  }
  if (k.table !== 'ok') {
    add('karte_ai_unreadable', open ? 'warn' : 'info', 1, 'カルテの AI 振り分けの記録（karte_ai_log）を読めません（' + modeTxt + '）');
    return out;
  }
  var by = k.byResult || {}, total = Number(k.total || 0);
  if (!total) {
    if (open) add('karte_ai_idle', 'info', 1, 'カルテの AI 振り分け：' + modeTxt + '・昨日（' + k.day + '）は0回（誰も押していない）。' + kanaTxt);
    else add('karte_ai_unused', 'info', 1, 'カルテの AI 振り分け：未使用（' + modeTxt + '・昨日0回）。' + kanaTxt);
    return out;
  }
  var parts = [];
  for (var r in by) if (by.hasOwnProperty(r)) parts.push(r + ':' + by[r]);
  parts.sort();
  var u = k.unverified || {};
  var den = Number(u.unv || 0) + Number(u.sets || 0);
  var rate = den ? Math.round(Number(u.unv || 0) * 100 / den) + '%（' + Number(u.unv || 0) + '/' + den + 'セット・' + Number(u.runs || 0) + '回）' : '出せない（確かめたセットの記録が無い）';
  add('karte_ai_counts', 'info', total, 'カルテの AI 振り分け（昨日 ' + k.day + '・' + modeTxt + '）結果別: ' + parts.join(' / ')
      + '　確かめられない数字: ' + rate + (Number(u.runsNoSets || 0) ? '（古い版の成功 ' + u.runsNoSets + '回は除く）' : '')
      + '　API の回数: ' + Number(k.usage || 0) + '/' + Number(k.dailyMax || 0) + (k.limitHit ? '（上限到達）' : '') + '　' + kanaTxt
      + (k.okByFmt ? '　成功の形式: v1:' + Number(k.okByFmt.v1 || 0) + ' / v2:' + Number(k.okByFmt.v2 || 0) + '（考える量 ' + (k.effort || '?') + '）' + (typeof k.v2Fail === 'number' ? '・v2 の失敗 ' + k.v2Fail + '回' : '') : ''));
  var FAILS = ['http_error', 'refused', 'timeout', 'truncated', 'bad_output', 'error', 'unavailable'];
  var f = 0;
  for (var i = 0; i < FAILS.length; i++) f += Number(by[FAILS[i]] || 0);
  var attempts = f + Number(by.ok || 0);
  if (f >= 3 && f * 2 >= attempts) {
    add('karte_ai_fail', 'warn', f, 'カルテの AI 振り分けが昨日 ' + f + '/' + attempts + '回失敗しました（画面は「読み取る」へ戻るので記録は止まりません）。'
        + 'http_error＝API の拒否・鍵・版／refused＝断られた／timeout＝60秒超／bad_output・truncated＝出力が壊れた／unavailable＝回数を数えられない');
  }
  //   設計49：回数を数えたのに終了処理まで届かなかった回（強制終了など＝記録が残らない）。1回でも出す（届くのが正常）
  if (Number(k.lost || 0) > 0) add('karte_ai_lost', 'warn', Number(k.lost), 'カルテの AI 振り分けで、API の回数を数えたのに結果の記録まで届かなかった回が昨日 ' + Number(k.lost) + '回ありました（処理が途中で止まった疑い・画面は「読み取る」へ戻る）');
  //   設計49：形式を v2 にしたのに成功がすべて v1＝画面が古い（client_ai_format:2 を送らない）
  //   関門③：v2 の失敗が続いた（v2 の試行のうち失敗が3回以上かつ半分以上）。v2 だけが全部失敗しても気づける
  if (k.okByFmt && typeof k.v2Fail === 'number') {
    var v2f = Number(k.v2Fail || 0), v2a = v2f + Number(k.okByFmt.v2 || 0);
    if (v2f >= 3 && v2f * 2 >= v2a) add('karte_ai_v2_fail', 'warn', v2f, '新しい形式（v2）の AI の下書きが昨日 ' + v2f + '/' + v2a + '回失敗しました（戻すときは wrangler.toml の KARTE_AI_FORMAT の行を消す）');
  }
  if (k.v2Zero === true) add('karte_ai_v2_zero', 'warn', 1, 'KARTE_AI_FORMAT は v2 なのに、昨日の成功はすべて v1 の形でした（トレーナーの画面が古い版のまま）');
  if (k.limitHit) add('karte_ai_limit', 'warn', Number(by.daily_limit || 0) || 1, 'カルテの AI 振り分けが1日の上限（' + Number(k.dailyMax || 0) + '回）に当たりました（断った ' + Number(by.daily_limit || 0) + '回）');
  return out;
}

function _edgeQuotaStatus(query) {
  var url = _edgeProp('EDGE_URL');
  var secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  //   query（例 '?shadow=1'）を付けられるようにした（2026-10-09・shadow の心拍）。
  //   ★新しいルートを足さず、既存の窓口に寄せる方針に合わせる。
  var q = query ? String(query) : '';
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/quota/status' + q, {
    method: 'get', headers: { 'X-Ingest-Secret': secret }, muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) throw new Error('quota/status が失敗（HTTP ' + code + '）: ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText());
}

// ---------- 保全部隊へ要約と心拍を送る・部隊の報告をオーナーへ届ける（会社の決定0208・2026-11-27） ----------
//   ★トリガーを増やさない（I-SQ6）：要約は dailyHealthCheck の最後（完走の印の後）と lbSelfHeal の最後、
//     心拍は pushToEdgeLight の最後（1時間に1回まで・間引きは CacheService＝Script Property を増やさない）
//   ★認証は既存の EDGE_SECRET（X-Ingest-Secret）。新しい鍵を GAS に入れない
//   ★失敗は理由ごとに CacheService で数え、次の要約に載せる（最大6時間で消える＝止まったかは Worker の受け取り時刻が正）
var LB_SQUAD = {
  FAIL_KEYS: ['ok', 'http_4xx', 'http_5xx', 'exception', 'skipped_time', 'skipped_late'],
  CACHE_BEAT: 'lb_squad_beat', CACHE_FAIL: 'lb_squad_fail',
  BEAT_GAP_S: 3300,          // 55分（15分ごとの送り出しで約1時間に1回）
  FAIL_TTL_S: 21600,         // CacheService の上限（6時間）
  LATE_MS: 3 * 60000,        // 写しの送り出しがこれより長くかかった回は心拍を見送る（写しの鮮度が本業）
  CHECK_LEFT_MS: 330000,     // 日次点検の開始からこれを過ぎていたら要約を送らない（6分の上限に30秒の余白）
  HEAL_LEFT_MS: 330000       // lbNudgeDaily の開始から同じ
};
function _lbSquadCache() { try { return CacheService.getScriptCache(); } catch (e) { return null; } }
function _lbSquadFailRead() {
  var c = _lbSquadCache(), o = {};
  try { o = JSON.parse((c && c.get(LB_SQUAD.CACHE_FAIL)) || '{}') || {}; } catch (e) { o = {}; }
  return o;
}
function _lbSquadCount(why) {
  if (LB_SQUAD.FAIL_KEYS.indexOf(why) < 0) return;
  try {
    var c = _lbSquadCache(); if (!c) return;
    var o = _lbSquadFailRead();
    o[why] = Math.min(1e6, (Number(o[why]) || 0) + 1);
    c.put(LB_SQUAD.CACHE_FAIL, JSON.stringify(o), LB_SQUAD.FAIL_TTL_S);
  } catch (e) {}
}
function _lbSquadPost(path, payload) {
  var url = _lbProp('EDGE_URL'), secret = _lbProp('EDGE_SECRET');
  if (!url || !secret) return null;
  return UrlFetchApp.fetch(String(url).replace(/\/+$/, '') + path, {
    method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  });
}
//   kind: 'digest' | 'beat'。返り値は固定のコード（ok / no_config / http_4xx / http_5xx / exception）
function lbSquadSend(kind) {
  if (!_lbProp('EDGE_URL') || !_lbProp('EDGE_SECRET')) return 'no_config';
  var code = 'exception';
  try {
    var snap = Date.now(), payload;
    if (kind === 'digest') {
      payload = lbHealStatusObject(_lbHealStatusRead(), snap, _lbSquadFailRead());
    } else {
      var p = PropertiesService.getScriptProperties();
      var ms = function (k) { var v = p.getProperty(k), n = Number(v); return (v && isFinite(n) && n >= 1e12 && n < 1e14) ? Math.floor(n) : null; };
      payload = { schema: 1, kind: 'beat', gas_build: String(LB_HEALTH_BUILD).slice(0, 11), snap_at: snap,
                  health_last: ms('LB_HEALTH_LAST'), health_done: ms(LB_HEAL.DONE_PROP), heal_last: ms(LB_HEAL.HEAL_LAST_PROP), heal_done: ms(LB_HEAL.HEAL_DONE_PROP) };
    }
    var res = _lbSquadPost('/squad/digest', payload);
    if (!res) return 'no_config';
    var hc = res.getResponseCode();
    if (hc === 200) {
      code = 'ok';
      if (kind === 'digest') { try { var c = _lbSquadCache(); if (c) c.remove(LB_SQUAD.CACHE_FAIL); } catch (eC) {} }   // 載せて届いた数は消す
      if (kind === 'beat') {
        var body = null; try { body = JSON.parse(res.getContentText()); } catch (eJ) { body = null; }
        if (body && body.report) { try { _lbSquadDeliver(body.report); } catch (eD) { Logger.log('部隊の報告を届けられませんでした: ' + _lbErrType(eD)); } }
      }
    } else code = (hc >= 500) ? 'http_5xx' : 'http_4xx';
  } catch (e) { code = 'exception'; }
  if (code !== 'ok') _lbSquadCount(code);
  else if (kind === 'beat') _lbSquadCount('ok');
  return code;
}
//   pushToEdgeLight の最後から（15分ごと）。startMs＝pushToEdgeLight の開始
function lbSquadBeat(startMs) {
  if (!_lbProp('EDGE_URL') || !_lbProp('EDGE_SECRET')) return 'no_config';
  if (typeof startMs === 'number' && Date.now() - startMs > LB_SQUAD.LATE_MS) { _lbSquadCount('skipped_late'); return 'skipped_late'; }
  var c = _lbSquadCache();
  try { if (c && c.get(LB_SQUAD.CACHE_BEAT)) return 'throttled'; } catch (e) {}
  var code = lbSquadSend('beat');
  if (code === 'ok') { try { if (c) c.put(LB_SQUAD.CACHE_BEAT, '1', LB_SQUAD.BEAT_GAP_S); } catch (e2) {} }
  return code;
}

//   部隊の報告（④）をオーナーへ。★届くのは固定の文だけ（列挙の値を文に置き換える・key は英字の識別子・件数）。
//     自由文・会員番号は報告の形に無い（Worker の許可リストで組み直した後）。ここでももう一度列挙で確かめる
var LB_SQUAD_ACK = ['line_ok', 'mail_ok', 'failed'];
var LB_SQUAD_MSG = {
  verdict: { fixed: '直したものがあります', owner_needed: 'オーナーの判断が要るものがあります', cannot_judge: '判定できないものがあります', all_ok: '異常はありません' },
  judge: { fixed: '直った', not_fixed: '直っていない', cannot_judge: '判定できない', 'new': '新しく出た' },
  ask: {
    none: '', gas_deploy: 'GAS の反映が要ります（手順は CEO が用意します）。', merge_pr: 'PR のマージが要ります（中身は CEO が確かめてからお願いします）。',
    check_mac: 'Mac が起きているか・電源を確かめてください。', rotate_key: '部隊の鍵の入れ替えが要ります（手順は CEO が用意します）。',
    check_system: '予約システムの定期処理が止まっている恐れがあります。CEO に「保全部隊の報告を見て」と伝えてください。'
  },
  key: { squad_gas_quiet: '予約システムからの心拍・要約が届いていない', squad_read_fail: '部隊が状態を読めない', squad_not_completed: '点検・修理が完走していない' }
};
function _lbSquadReportText(rep) {
  if (!rep || typeof rep !== 'object') return null;
  var M = LB_SQUAD_MSG;
  if (!M.verdict.hasOwnProperty(rep.verdict) || !M.ask.hasOwnProperty(rep.ask) || (rep.urgency !== 'now' && rep.urgency !== 'daily')) return null;
  var id = Number(rep.run_id);
  if (!(isFinite(id) && id >= 1e12 && id < 1e14)) return null;
  var items = Object.prototype.toString.call(rep.items) === '[object Array]' ? rep.items : [];
  var L = [(rep.urgency === 'now' ? '【至急】' : '') + '【保全部隊】予約システムの点検：' + M.verdict[rep.verdict]];
  for (var i = 0; i < items.length && i < 20; i++) {
    var x = items[i] || {}, k = String(x.k || ''), c = Number(x.c);
    if (!/^[a-z][a-z0-9_]{0,60}$/.test(k) || !M.judge.hasOwnProperty(x.j) || !(isFinite(c) && c >= 0 && c <= 1e6)) return null;
    L.push('・' + (M.key.hasOwnProperty(k) ? M.key[k] + '（' + k + '）' : k) + '：' + M.judge[x.j] + '（' + Math.floor(c) + '件）');
  }
  if (M.ask[rep.ask]) L.push(M.ask[rep.ask]);
  L.push('（報告 ' + Utilities.formatDate(new Date(id), SETTINGS.TIMEZONE, 'MM/dd HH:mm') + '・版 ' + String(LB_HEALTH_BUILD).slice(0, 11) + '）');
  return { id: Math.floor(id), text: L.join('\n') };
}
function _lbSquadAck(id, code) {
  try {
    var res = _lbSquadPost('/squad/report/ack', { id: id, code: code });
    var hc = res ? res.getResponseCode() : 0;
    if (hc !== 200) _lbSquadCount(hc >= 500 ? 'http_5xx' : (hc ? 'http_4xx' : 'exception'));   // 200＝記録した・同じ番号で既に記録済み／409＝別の報告に上書きされた等（数える）
  } catch (eA) { _lbSquadCount('exception'); }
}
function _lbSquadDeliver(rep) {
  var t = _lbSquadReportText(rep);
  if (!t) return 'bad_report';
  //   ★同じ報告を二度 LINE で送らない（Worker は ack が無いと2時間後に渡し直す＝関門② 中1）。台帳の通知（I-H15）と同じ型：
  //     送る前に番号を 'sending' で覚える → 届いたら結果で上書き。渡し直されたとき
  //       結果が覚えてある … 送らずに覚えた結果で ack（二重にしない）
  //       'sending' のまま … 送っている最中に落ちた＝LINE は送り直さずメールで送る（取りこぼさない・二重に届くならメール側）
  //       何も覚えていない（CacheService が使えない・6時間を過ぎた）… もう一度送る（★取りこぼしより二重に倒す）
  var c = _lbSquadCache(), sentKey = 'lb_squad_sent_' + t.id;
  var prev = null; try { prev = c ? c.get(sentKey) : null; } catch (eC) { prev = null; }
  if (prev && LB_SQUAD_ACK.indexOf(prev) >= 0) { _lbSquadAck(t.id, prev); return 'dup'; }
  var code = 'failed', any = false;
  if (prev === 'sending') {
    code = _lbHealMail('【保全部隊】予約システムの点検', t.text) ? 'mail_ok' : 'failed';
    try { if (c) c.put(sentKey, code, LB_SQUAD.FAIL_TTL_S); } catch (eC4) {}
    _lbSquadAck(t.id, code);
    return code;
  }
  try { if (c) c.put(sentKey, 'sending', LB_SQUAD.FAIL_TTL_S); } catch (eC2) {}
  //   ★_lbPush を使わない（失敗を _lbNqOnFail に積まない・I-H19 と同じ）。宛先は trainer_master の owner かつ active（I-H14 と同じ）
  var rc = _lbHealOwnerIds();
  if (rc.ok && rc.ids.length) {
    for (var k = 0; k < rc.ids.length; k++) {
      var res = null;
      try { res = _lbPushOnce(rc.ids[k], t.text, { purpose: 'owner_squad', noInlineRetry: true }); } catch (eP) { res = null; }
      if (res && res.ok) any = true;
    }
  }
  if (any) code = 'line_ok';
  else code = _lbHealMail('【保全部隊】予約システムの点検', t.text) ? 'mail_ok' : 'failed';
  try { if (c) c.put(sentKey, code, LB_SQUAD.FAIL_TTL_S); } catch (eC3) {}
  _lbSquadAck(t.id, code);
  return code;
}

// D1の枠と引当から出した残数が、計算と一致するかを突き合わせる（2026-10-07）。
//   ★「D1を正本にしてよいか」はここが一致するかで決まる。
//     正本にするとは、残数を計算で出すのをやめて**行から読む**こと。
//     行から読んだ値が計算と違えば、顧客の残数が変わる。
// ★照合の結果が「全員一致」と言えるか。表示（verifyEdgeRemainingText）と溢れの確かめ済み（lbDwDailyCheck）の
//   **両方がこれを使う**（2026-10-17・関門②：確かめ済みの側だけ条件が少なく、引当の残りや主キーの食い違いがあっても進めていた）。
//   === 0 で比べる＝値が無い（返ってこなかった）ときは一致と言わない
function _edgeQuotaAllGood(v) {
  return !!(v && v.done === true && v.checked > 0 && v.differ === 0 && v.skipped === 0
         && v.overUsedPacks === 0 && v.overUsedMonths === 0 && v.coverageMissing === 0
         && v.staleCoverage === 0 && v.quotaInvariantBroken === 0
         && v.keyMismatch === 0 && v.keyRangeMissing === 0 && v.keyChecked > 0
         && v.orphans && !v.orphans.quotaRows && !v.orphans.packRows && !v.orphans.allocRows);
}

function _edgeQuotaVerify(opts) {
  var o = opts || {};
  var url = _edgeProp('EDGE_URL');
  var secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var base = url.replace(/\/+$/, '');
  var limit = Math.max(1, Math.min(Number(o.limit || 5) || 5, 8));
  var maxPages = Math.max(1, Math.min(Number(o.maxPages || 12) || 12, 40));
  var month = String(o.month || '');
  var after = String(o.after || '');
  var total = { pages: 0, checked: 0, agree: 0, differ: 0, skipped: 0, diffs: [],
                skippedWhy: {}, orphans: null, overUsedPacks: 0, overUsedMonths: 0, coverageMissing: 0,
                staleCoverage: null, quotaInvariantBroken: null, lastAfter: after, done: false,
                //   ★主キーの集合の照合（2026-10-09・設計13）。
                //     残数が一致しても、別の月・別のパックに入れ替わっていれば一致しない。
                //     **切り替えの合格条件はこちら。** 走った数（keyChecked）も見る
                //     ＝「0件だから一致」と読ませないため。
                keyMismatch: 0, keyChecked: 0, keyRangeMissing: 0, keyDetail: [] };

  for (var p = 0; p < maxPages; p++) {
    var q = '?limit=' + limit + '&after=' + encodeURIComponent(after) + (month ? '&month=' + encodeURIComponent(month) : '');
    var res = UrlFetchApp.fetch(base + '/quota/verify' + q, {
      method: 'get', headers: { 'X-Ingest-Secret': secret }, muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) throw new Error('quota/verify が失敗（HTTP ' + res.getResponseCode() + '・after=' + after + '）: ' + res.getContentText().slice(0, 200));
    var r = JSON.parse(res.getContentText());
    total.pages++;
    total.checked += Number(r.checked || 0);
    total.agree += Number(r.agree || 0);
    total.differ += Number(r.differ || 0);
    total.skipped += Number(r.skipped || 0);
    total.overUsedPacks += Number(r.overUsedPacks || 0);
    total.overUsedMonths += Number(r.overUsedMonths || 0);
    total.coverageMissing += Number(r.coverageMissing || 0);
    total.keyMismatch += Number(r.keyMismatch || 0);
    total.keyChecked += Number(r.keyChecked || 0);
    total.keyRangeMissing += Number(r.keyRangeMissing || 0);
    //   詳細は増えすぎないように20件で止める。数（keyMismatch）は止めない。
    for (var k2 = 0; k2 < (r.keyMismatchDetail || []).length; k2++) {
      if (total.keyDetail.length < 20) total.keyDetail.push(r.keyMismatchDetail[k2]);
    }
    //   表全体の検査は最後のページでだけ返る。返ってきた値をそのまま採る（足さない）。
    if (r.staleCoverage != null) total.staleCoverage = Number(r.staleCoverage);
    if (r.quotaInvariantBroken != null) total.quotaInvariantBroken = Number(r.quotaInvariantBroken);
    for (var i = 0; i < (r.diffs || []).length; i++) total.diffs.push(r.diffs[i]);
    //   比べられなかった理由と、D1にだけ残った行（孤児）もためる。
    //   ★孤児は最後のページでしか返らないので、上書きでよい。
    for (var w in (r.skippedWhy || {})) if (r.skippedWhy.hasOwnProperty(w)) {
      total.skippedWhy[w] = (total.skippedWhy[w] || 0) + Number(r.skippedWhy[w] || 0);
    }
    if (r.orphans) total.orphans = r.orphans;
    if (r.done || !r.next) { total.done = true; break; }
    after = String(r.next); total.lastAfter = after;
    Utilities.sleep(200);
  }
  return total;
}

/** 作業依頼から呼ぶ：枠を作れるか試す／実際に作る／いま入っている数を見る／突き合わせる。氏名は出さない。 */
// ★D1 から読ませる会員の許可表（設計21 §2-2）。作業依頼の本文（公開の job.json）には下4桁だけ書く。
//   下4桁 → 名簿で**ちょうど1名**のときだけフル ID にして、合言葉つきの本文で Worker に送る。
//   結果・失敗・ログは固定の形（ok / action / *下4桁 / changed）だけ。氏名・フル ID を出さない
function _edgeRemainAllowCall(body) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return { ok: false, code: 'NO_EDGE_SETTING' };
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/quota/remain-allow', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'X-Ingest-Secret': secret }, payload: JSON.stringify(body),
  });
  var o = {};
  try { o = JSON.parse(res.getContentText() || '{}'); } catch (e) { o = {}; }
  o.http = res.getResponseCode();
  return o;
}
function _edgeD1AllowText(a0) {
  var out = ['=== D1 から読ませる会員（許可表・設計21）==='];
  var line = function (o) {
    return 'ok=' + (o.ok === true) + ' / action=' + String(o.action || '') + ' / 会員=' + String(o.customer || '-')
         + ' / changed=' + String(o.changed == null ? '-' : o.changed) + (o.ok === true ? '' : ' / code=' + String(o.code || '') + ' / http=' + String(o.http || ''));
  };
  var SFX = /^\*[A-Za-z0-9]{4}$/;
  if (a0.d1AllowList === true) {
    var l = _edgeRemainAllowCall({ action: 'list' });
    out.push(l.ok === true ? ('人数: ' + l.count + ' / ' + (l.customers || []).join(' ')) : ('読めません: code=' + String(l.code || '') + ' http=' + String(l.http || '')));
    return out.join('\n');
  }
  if (a0.d1Remove != null) {
    var r = String(a0.d1Remove);
    if (!SFX.test(r)) return out.concat(['形が違います（*と下4桁）']).join('\n');
    var o = _edgeRemainAllowCall({ action: 'remove', customer: r });
    o.action = 'remove'; o.customer = r;
    out.push(line(o));
    return out.join('\n');
  }
  if (a0.d1Allow != null) {
    var sfx = String(a0.d1Allow);
    if (!SFX.test(sfx)) return out.concat(['形が違います（*と下4桁）']).join('\n');
    var cs = _edgeCustomers();
    if (cs == null) return out.concat(['名簿が読めません（何もしていません）']).join('\n');
    var hit = [];
    for (var i = 0; i < cs.length; i++) {
      var id = String(cs[i].customer_id || '');
      if (id && id.slice(-4) === sfx.slice(1)) hit.push(id);
    }
    if (hit.length !== 1) return out.concat(['名簿で ' + sfx + ' に当たる会員が ' + hit.length + '名（ちょうど1名のときだけ足します。何もしていません）']).join('\n');
    var o2 = _edgeRemainAllowCall({ action: 'add', customerId: hit[0] });
    o2.action = 'add'; o2.customer = sfx;
    out.push(line(o2));
    return out.join('\n');
  }
  return out.concat(['引数がありません（d1Allow / d1Remove / d1AllowList）']).join('\n');
}
// 検証用の会員の試し読み（設計21 §2-3）。ID は検証用で固定（公開の job.json に実在の会員を書かない）
function _edgeD1ProbeText() {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return '設定がありません';
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/quota/remain-probe', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'X-Ingest-Secret': secret }, payload: JSON.stringify({ customerId: 'CVERIFY0000001' }),
  });
  return '=== 試し読み（検証用の会員・設計21）===\nhttp=' + res.getResponseCode() + '\n' + String(res.getContentText() || '').slice(0, 600);
}
// 段階1の前提：オンボーディングの分岐が無効か（設計21 F9）
function _edgeOnboardingText() {
  var a = String(_lbProp('LB_ONBOARDING_MODE')), b = String(_lbProp('LB_FACILITY_LIVE'));
  var on = (a === 'true' && b !== 'true');
  return '=== オンボーディングの分岐（設計21 F9）===\nLB_ONBOARDING_MODE=' + a + ' / LB_FACILITY_LIVE=' + b
       + '\n' + (on ? '🚨 有効です（段階1へ進まない）' : '✅ 無効です（段階1の前提を満たす）');
}

function quotaBuildText(args) {
  var a0 = args || {};
  if (a0.d1Allow != null || a0.d1Remove != null || a0.d1AllowList === true) return _edgeD1AllowText(a0);
  if (a0.d1Probe === true) return _edgeD1ProbeText();
  if (a0.onboardingCheck === true) return _edgeOnboardingText();
  //   体の記録を D1 へ（設計28 3-1）。arm → 6分以上待つ → cutover → copy → verify。status は読み取りだけ
  if (a0.body) {
    var bstep = String(a0.body);
    if (bstep === 'status') return bodyStatus();
    if (bstep === 'arm') return bodyArm();
    if (bstep === 'cutover') return bodyCutover();
    if (bstep === 'copy') return bodyCopy();
    if (bstep === 'verify') return bodyVerify();
    //   設計72 段B：公式 LINE の受け口のテスター（customer_id だけを Worker へ）／緊急停止
    if (bstep === 'testers') return maEdgeTestersText_(false);
    if (bstep === 'testersClear') return maEdgeTestersText_(true);
    if (bstep === 'linewh') return maEdgeLineWhText_();
    return 'body は status / arm / cutover / copy / verify / testers / testersClear / linewh のどれか';
  }
  // args.verify を付けたら、D1の行と計算を突き合わせる
  if (a0.verify === true || a0.verify === '1') {
    var v = _edgeQuotaVerify({ month: a0.month, limit: a0.limit, after: a0.after, maxPages: a0.maxPages });
    var vo = [];
    vo.push('=== D1の行と計算の突き合わせ（' + (a0.month || '今月') + '）===');
    vo.push('★見ているのは「計算の答え」と「D1の枠・引当から読んだ答え」が同じか。');
    vo.push('　 ここが一致して初めて、残数の読み取りをD1へ向けられます。');
    vo.push('');
    vo.push('回した回数: ' + v.pages + ' ／ 比べた会員 ' + v.checked + '名'
            + (v.done ? ' ／ 最後まで到達' : ' ／ ★途中（続き after=' + v.lastAfter + '）'));
    vo.push('一致 ' + v.agree + '名 ／ ★食い違い ' + v.differ + '名 ／ 比べられず ' + v.skipped + '名');
    if (v.coverageMissing) {
      vo.push('★契約の覆い方がまだ入っていない枠の行: ' + v.coverageMissing + '件'
            + '（枠を作り直すと入る。入るまで比べられない）');
    }
    if (v.overUsedMonths) {
      vo.push('★枠を超えて使っている月がある会員: ' + v.overUsedMonths + '名（直すまでD1へ向けない）');
    }
    if (v.staleCoverage) {
      vo.push('★契約の覆い方が入っていない枠の行（表全体）: ' + v.staleCoverage + '件'
            + '（作り直しで取り残された行。消すか作り直すまでD1へ向けない）');
    }
    if (v.quotaInvariantBroken) {
      vo.push('🚨使った数が枠を超えている行（表全体）: ' + v.quotaInvariantBroken + '件'
            + '（引当かトリガーの異常。原因を特定するまでD1へ向けない）');
    }
    if (v.overUsedPacks) {
      vo.push('★買った枚数を超えて使っているチケットがある会員: ' + v.overUsedPacks + '名（直すまでD1へ向けない）');
    }
    // ★「全員一致」と言えるのは、全ページを集計して次が**すべて**満たされたとき。
    //   ページごとの判定（pageOk）を見て決めない。前のページの食い違いを見落とす。
    //   ★主キーの集合も条件に入れる（2026-10-09・設計13・関門②）。
    //     残数が一致しても、別の月・別のパックに入れ替わっていれば一致しない。
    //   ★keyChecked > 0 も条件。**照合が1人も走っていない状態を「一致」と読ませない。**
    var allGood = _edgeQuotaAllGood(v);

    if (v.orphans) {
      vo.push('D1にだけ残った行: 枠 ' + v.orphans.quotaRows + ' ／ チケット ' + v.orphans.packRows
              + ' ／ 引当 ' + v.orphans.allocRows + '（契約が無い会員の行。0であるべき）');
    } else {
      vo.push('D1にだけ残った行: ★最後まで到達していないため、まだ数えていません');
    }
    var swk = [];
    for (var w2 in v.skippedWhy) if (v.skippedWhy.hasOwnProperty(w2)) swk.push(w2 + ' ' + v.skippedWhy[w2] + '名');
    if (swk.length) vo.push('比べられなかった理由: ' + swk.join(' / '));

    vo.push('主キーの集合の照合: 走った ' + v.keyChecked + '名 / 合わない ' + v.keyMismatch
            + '名 / 範囲が無くて照合できない ' + v.keyRangeMissing + '名');
    if (v.keyDetail.length) {
      vo.push('');
      vo.push('── 主キーの集合が合わない会員（別の月・別のパックに入れ替わっている）');
      for (var k3 = 0; k3 < v.keyDetail.length; k3++) {
        var kd = v.keyDetail[k3];
        vo.push('   ・' + kd.customerId + '  範囲=' + kd.range
                + '  月:欠け[' + (kd.monthsMissing || []).join(',') + '] 余り[' + (kd.monthsExtra || []).join(',') + ']'
                + '  チケット:欠け' + kd.packsMissing + ' 余り' + kd.packsExtra);
      }
      if (v.keyMismatch > v.keyDetail.length) vo.push('   …ほか ' + (v.keyMismatch - v.keyDetail.length) + '名');
    }

    if (v.diffs.length) {
      vo.push('');
      vo.push('── 食い違った会員');
      for (var k = 0; k < Math.min(v.diffs.length, 20); k++) {
        var d = v.diffs[k];
        vo.push('   ・' + d.customerId
                + '  月額 計算=' + d.monthly.calc + ' / D1=' + d.monthly.d1
                + '  チケット 計算=' + d.ticket.calc + ' / D1=' + d.ticket.d1
                + (d.quotaRow ? '  （枠=' + d.quotaRow.quota + ' 使った=' + d.quotaRow.used + '）' : '  （枠の行なし）'));
      }
      if (v.diffs.length > 20) vo.push('   …ほか ' + (v.diffs.length - 20) + '名');
    }
    vo.push('');
    if (allGood) {
      vo.push('✅ 全員で一致しました。D1の行から正しい残数が読めています。');
      vo.push('　 （全員を比べ、食い違い0・比べられない人0・D1にだけ残った行0）');
    } else {
      vo.push('⚠️ まだ「全員一致」とは言えません。次のどれかが残っています：');
      if (!v.done) vo.push('　 ・最後まで到達していない（続き after=' + v.lastAfter + '）');
      if (!v.checked) vo.push('　 ・1人も比べられていない');
      if (v.differ) vo.push('　 ・食い違いが ' + v.differ + '名');
      if (v.skipped) vo.push('　 ・比べられなかった人が ' + v.skipped + '名');
      if (v.overUsedPacks) vo.push('　 ・買った枚数を超えて使っているチケットがある（' + v.overUsedPacks + '名）');
      if (v.overUsedMonths) vo.push('　 ・枠を超えて使っている月がある（' + v.overUsedMonths + '名）');
      if (v.coverageMissing) vo.push('　 ・契約の覆い方が入っていない行がある（' + v.coverageMissing + '件・作り直しが必要）');
      if (v.keyMismatch) vo.push('　 ・主キーの集合が合わない（' + v.keyMismatch + '名・別の月／別のパックに入れ替わっている）');
      if (v.keyRangeMissing) vo.push('　 ・作り直しの範囲が保存されていないので照合できない（' + v.keyRangeMissing + '名・作り直しが必要）');
      if (!v.keyChecked) vo.push('　 ・★主キーの集合の照合が1人も走っていない（これを「一致」と読んではいけない）');
      if (v.staleCoverage !== 0) vo.push('　 ・表全体の覆い方の検査が済んでいない（staleCoverage=' + v.staleCoverage + '）');
      if (v.quotaInvariantBroken !== 0) vo.push('　 ・表全体の不変条件の検査が済んでいない（quotaInvariantBroken=' + v.quotaInvariantBroken + '）');
      if (v.orphans && (v.orphans.quotaRows || v.orphans.packRows || v.orphans.allocRows)) {
        vo.push('　 ・D1にだけ残った行がある（契約が無い会員の枠や引当）');
      }
      vo.push('　 ★ここが全部片づくまで、残数の読み取りをD1へ向けてはいけません。');
    }
    var vt = vo.join('\n'); Logger.log(vt); return vt;
  }

  // args.status を付けたら、作らずに「いま入っている数」だけを返す
  if (a0.status === true || a0.status === '1') {
    var st = _edgeQuotaStatus();
    var o = [];
    o.push('版の印: ' + LB_EDGE_BUILD);
    o.push('');
    o.push('=== いまD1に入っている枠 ===');
    o.push('月額の枠: ' + st.monthly.rows + '行（使った数の合計 ' + st.monthly.used + '）');
    o.push('チケット: ' + st.packs.rows + '組（使った数の合計 ' + st.packs.used + '）');
    o.push('');
    //   ★契約の覆い方の内訳（2026-10-07）。unlimited が1件でもあれば
    //     「頻度欄が空の月額契約」が実在する＝オーナーの判断が要る。
    var cv = st.coverage || {};
    o.push('── 契約の覆い方の内訳');
    o.push('   契約が覆っている（頻度あり）: ' + (cv.limited || 0) + '行');
    o.push('   契約が覆っていない（繰越だけ）: ' + (cv.uncovered || 0) + '行');
    //   ★2026-10-08 以降、'unlimited' は**新しく作られない**（頻度0は月0回＝limited）。
    //     ここに出るのは、それより前に作られた古い行。作り直せば消える。
    o.push('   旧「上限なし」のまま残っている行: ' + (cv.unlimited || 0) + '行'
           + ((cv.unlimited || 0) ? '（★枠を作り直してください。古い規則の行です）' : ''));
    var cd = st.coverageDetail || {};
    if (cd.unlimited && cd.unlimited.length) {
      o.push('      該当: ' + cd.unlimited.join(' / '));
    }
    if (cd.notSet && cd.notSet.length) {
      o.push('      覆い方が入っていない行: ' + cd.notSet.join(' / '));
    }
    if (cv['(未設定)']) {
      o.push('   ★覆い方が入っていない: ' + cv['(未設定)'] + '行（作り直しの取り残し。作り直してください）');
    }
    o.push('');
    o.push('※ 使った数が0なら、まだ引当を作っていないということ（これから入れる）。');
    //   ★3-b で足した2列の入り具合（2026-10-09）。
    //     base_freq が入っていない行から繰越を作ると、quota 全部を繰越として見せる。
    //     読み取りをD1へ向ける前に0件であることを確かめる。
    var b3 = st.stage3b || {};
    o.push('');
    o.push('── 段階3-b の土台（顧客の残数をD1から作るための2列）');
    o.push('   枠の行: ' + (b3.rows || 0) + '行');
    o.push('   頻度が入っていない行: ' + (b3.baseFreqMissing == null ? '?' : b3.baseFreqMissing) + '行'
           + ((b3.baseFreqMissing) ? '（★作り直しが必要。繰越が過大に見えます）' : '（✅ 全部入っています）'));
    o.push('   支払い待ち: ' + (b3.overageSessions || 0) + '件（' + (b3.overageMonths || 0) + 'か月に分布）');

    //   ★会員ごとの世代（決定0076）と行ごとの世代（決定0078）、shadow の表（決定0077）。
    //     作業依頼の結果はCEOから読めない（この環境では gh が TLS で落ちる）ので、
    //     **1回の依頼で確かめる量を増やす。**
    var sv = st.syncVersion || {};
    o.push('');
    o.push('── 会員ごとの世代（作り直しが入力に追いついているか）');
    if (sv.table !== 'ok') {
      o.push('   ★表がまだ入っていません（' + (sv.detail || 'customer_sync_version') + '）');
    } else {
      o.push('   行がある会員: ' + (sv.total || 0) + '名');
      o.push('   ✅ 追いついている: ' + (sv.fresh || 0) + '名  ／  🔄 遅れている: ' + (sv.stale || 0) + '名');
      o.push('   まだ作り直していない: ' + (sv.noBuilt || 0) + '名'
             + ((sv.ahead) ? '  ／  ★あってはならない向き: ' + sv.ahead + '名' : ''));
      if (sv.staleIds && sv.staleIds.length) o.push('   遅れている会員: ' + sv.staleIds.join(' / '));
      //   ★書き込みの通し番号（設計20・決定0091）
      o.push('   ✍️ 書き込みに追いついていない: ' + (sv.writeBehind || 0) + '名'
             + ((sv.writeBehindOldestSince != null) ? '（最も古いもの ' + Math.floor((Date.now() - Number(sv.writeBehindOldestSince)) / 60000) + '分前から）' : ''));
    }
    //   ★D1 から出す仕組み（設計21）
    var rr = st.remainRead || {};
    o.push('── D1 から出す仕組み: mode=' + String(rr.mode || '-') + (rr.all ? '（全員）' : '')
           + ' ／ 許可表: ' + ((rr.allow && rr.allow.table === 'ok') ? rr.allow.count + '名' + (rr.allow.count ? '（' + rr.allow.customers.join(' ') + '）' : '') : '★読めません'));
    if (rr.sources && rr.sources.yesterday) {
      var _fmt = function (x) { return (x.rows || []).map(function (y) { return y.entry + ':' + y.source + '=' + y.n; }).join(' / ') || 'なし'; };
      o.push('   出どころ 今日 ' + _fmt(rr.sources.today) + ' ／ 昨日 ' + _fmt(rr.sources.yesterday));
    }
    var dp = st.dupPackPrefix || {};
    o.push('── 同じ開始日・終了日のチケット行が複数ある組（切り替えの合格条件・0であるべき）: '
           + (dp.table === 'ok' ? (dp.groups || 0) + '組' + ((dp.customers && dp.customers.length) ? '（' + dp.customers.join(' / ') + '）' : '') : '読めません'));
    try {
      var _rbm = JSON.parse(PropertiesService.getScriptProperties().getProperty('LB_DW_REBUILD_MS') || '{}');
      if (_rbm && _rbm.max != null) o.push('── 1名の作り直し（rebuild）: 直近 ' + _rbm.last + 'ms・' + _rbm.lastStatements + '文 ／ 最大 ' + _rbm.max + 'ms・' + _rbm.maxStatements + '文');
    } catch (eR) {}

    var gen = st.generation || {};
    o.push('');
    o.push('── 行ごとの世代（顧客に出るのは「いまの世代」の行だけ）');
    if (gen.table !== 'ok') {
      o.push('   ★列がまだ入っていません（' + (gen.detail || 'built_version') + '）');
    } else {
      o.push('   枠　　: 全' + gen.quota.rows + '行 ／ いまの世代 ' + gen.quota.current
             + ' ／ 古い行 ' + gen.quota.stale + ' ／ 印が無い ' + gen.quota.noMark);
      o.push('   チケット: 全' + gen.packs.rows + '行 ／ いまの世代 ' + gen.packs.current
             + ' ／ 古い行 ' + gen.packs.stale + ' ／ 印が無い ' + gen.packs.noMark);
      o.push('   ※「印が無い」は作り直す前の行。古い行は**消さずに読まない**方針（決定0078）');
    }

    var sht = st.shadowTables || {};
    var shk = Object.keys(sht);
    if (shk.length) {
      var shOk = 0;
      for (var _s = 0; _s < shk.length; _s++) if (sht[shk[_s]]) shOk++;
      o.push('');
      o.push('── shadow の表: ' + shOk + '/' + shk.length + ' 入っています'
             + (shOk === shk.length ? '（✅）' : '（★まだ比べられません）'));
    }

    //   ★二重書きの状態も同じ窓口で見られるようにする（2026-10-08）。
    //     新しいopを足すと許可一覧（3箇所）の更新がオーナー作業になるため、ここへ寄せる。
    //     ★囲む理由：待ち行列が壊れている等でここが落ちても、
    //       **枠の状態を見る窓口そのものを落としてはいけない。**
    o.push('');
    try {
      o.push(lbDualWriteStatusText());
    } catch (e) {
      o.push('=== 二重書きの待ち行列 ===');
      o.push('状態が読めませんでした: ' + (e && e.message));
    }
    var t0 = o.join('\n'); Logger.log(t0); return t0;
  }
  var a = a0;
  var write = (a.write === true || a.write === '1');
  var alloc = (a.alloc === true || a.alloc === '1');
  var t = _edgeQuotaBuild({ write: write, alloc: alloc, from: a.from, to: a.to, limit: a.limit, after: a.after, maxPages: a.maxPages });

  var out = [];
  out.push('=== 枠を作る（' + (write ? '⚠️ 実際に書きました' : '試しただけ・書いていません') + '） ===');
  out.push('対象の月: ' + (a.from || '(今月)') + ' 〜 ' + (a.to || '(翌月)'));
  out.push('回した回数: ' + t.pages + ' ／ 会員 ' + t.customers + '名'
           + (t.done ? ' ／ 最後まで到達' : ' ／ ★途中（続き after=' + t.lastAfter + '）'));
  out.push('作られる枠: 月額 ' + t.monthlyRows + '行 ／ チケット ' + t.packRows + '組'
           + (write ? ' ／ 書いた文 ' + t.wrote : ''));
  if (alloc) {
    out.push('作られる引当: ' + t.allocRows + '件'
             + ' ／ 枠に入りきらなかった予約 ' + t.overflow + '件（＝超過。行は作らない）');
    out.push('　※ 引当を入れるとトリガーが「使った数」を増やします。これで残数が実際の値になります。');
  } else {
    out.push('※ 引当は作っていません（args に alloc:true を付けると作ります）。');
    out.push('　 引当が無いと「使った数」は0のまま＝誰も使っていないことになります。');
  }

  if (t.skipped.length) {
    out.push('');
    out.push('── 計算入力が揃わず飛ばした会員 ' + t.skipped.length + '名');
    var why = {};
    for (var i = 0; i < t.skipped.length; i++) {
      var k = String(t.skipped[i].reason || '?');
      (why[k] = why[k] || []).push(t.skipped[i].customerId);
    }
    for (var w in why) if (why.hasOwnProperty(w)) out.push('   ・' + w + '：' + why[w].length + '名（' + why[w].slice(0, 8).join(' ') + '）');
  }
  if (t.issues.length) {
    out.push('');
    out.push('── 枠を作れなかった ' + t.issues.length + '件（★これが残っていると、その会員はD1で予約できません）');
    for (var j = 0; j < Math.min(t.issues.length, 20); j++) {
      var is = t.issues[j];
      out.push('   ・' + is.customerId + ' ' + (is.monthKey || '') + ' ' + is.code + ' ' + String(is.detail || '').slice(0, 120));
    }
    if (t.issues.length > 20) out.push('   …ほか ' + (t.issues.length - 20) + '件');
  }
  if (!t.skipped.length && !t.issues.length) {
    out.push('');
    out.push('✅ 全員ぶんの枠を作れました（問題なし）');
  }
  out.push('');
  out.push('===== ここまで =====');
  var txt = out.join('\n');
  Logger.log(txt);
  return txt;
}

// ============================================================
// ===== DUALWRITE:BEGIN =====
//   段階3-a「二重書き」
//
//   ★独立したファイル（gas/DualWrite.js）にしていたが、PushToEdge.js へ寄せた
//     （2026-10-08）。GASの反映は「押し出すファイルの許可一覧」と一致しないと
//     **全体ごと止まる**（.github/workflows/gas-deploy.yml の step 2）。
//     その一覧は「増減のときに人間のレビューを入れる」ための安全装置で、
//     CEOの権限では直せない。オーナーに1行足してもらう手もあるが、
//     **この二重書きが差し込む先（edgeAfterWrite／pushToEdgeLight／_lbCalSyncAfterWrite）は
//     すべてこのファイルにある。** 置き場所としても自然なので、ここへ寄せる。
//
//   ★テストはこの BEGIN/END に挟まれた範囲だけを切り出して動かす
//     （worker/test/dualwrite-queue.test.js）。節の名前を変えるときはそちらも直す。
// ============================================================

//   台帳に書いたあと、**その会員ぶんの計算入力と枠・引当をD1にも作り直す。**
//
//   ★なぜ「作り直す」のか（設計 ops/design/07-dualwrite-3a.md 第2節）
//     入口は11以上ある（取消・変更・振替・一括・代行・固定枠…）。
//     入口ごとに引当の増減を書けば、**同じ計算が11通り生まれる。** 1つ間違えば残数が狂う。
//     作り直しの処理（buildQuotaForCustomer / buildAllocationsForCustomer）は
//     39名の実データで計算と一致することを確認済み。**新しいロジックを持ち込まない。**
//
//   ★なぜ「あとで」やるのか（同 第4節）
//     予約確定の応答に2呼び出しぶん足すと、1,703msまで削った経路が遅くなる。
//     3-a では顧客の予約可否・残数表示に枠・引当を使う経路が0件なので、遅れは見えない。
//     ★3-b（読み取りをD1へ向ける）の前に、ここは同期呼び出しへ戻す。
//
//   ★なぜ新しいトリガーを作らないのか（同 第4節・2026-10-08 測って決めた）
//     コード上のトリガーは21ハンドラ分。GASの上限は1プロジェクト20本。余裕がない。
//     「掃除してから作る」には並行実行の競合もある。既にある2つに相乗りする。
//
//       速い道  _lbCalSyncAfterWrite  書き込みの1秒後（予約系の操作）
//       心拍    pushToEdgeLight       15分ごと（速い道が働かなかったぶん）
//       網      pushToEdgeFullSync    1日1回・深夜4時（計算入力を全件入れ直す）
// ============================================================

var LB_DW = {
  QUEUE_PROP:    'LB_DUALWRITE_QUEUE',      // { "C123": { version, queuedAt }, … }
  OVERFLOW_PROP: 'LB_DUALWRITE_OVERFLOW',   // 溢れて捨てた件数（累計）
  OVERFLOW_ACK_PROP: 'LB_DUALWRITE_OVERFLOW_ACK',   // そのうち「全員の照合が一致して、追いついたと確かめた」件数（2026-10-17）
  LAST_PROP:     'LB_DUALWRITE_LAST',       // 最後に処理した時刻と結果（点検用）
  // ★待ち行列の人数の上限（2026-10-08・Codex関門②で計算して決めた）。
  //   Script Properties は1つの値が9KBまで。実測（顧客IDは 'C'+14桁＝15文字）：
  //     200名・全部取り置き中 → 16,601 bytes  ★上限超え
  //     100名・全部取り置き中 →  8,301 bytes
  //      80名・全部取り置き中 →  6,641 bytes  ← ここにする（項目が増えても余裕がある）
  //   人数だけでなく、書く直前にバイト数も見る（下の _lbDwWriteQueue）。
  MAX_QUEUE: 80,           // これを超えたら古い順に捨てる（捨てた件数は記録する）
  MAX_PER_RUN: 5,          // 1回の実行で処理する人数（下の時間の上限と両方で縛る）
  LOCK_WAIT_MS: 15000,     // キューの読み書きを待つ時間
  MONTHS_AHEAD: 2,         // 枠を作る先（当月＋この数）。予約が更に先ならそこまで広げる

  // ★取り置きの期限（2026-10-08・Codex関門②）
  //   GASの1実行の上限は6分（一般・Workspaceとも同じ。Workspaceの6時間/日は
  //   トリガーの合計時間で、1実行の上限ではない）。
  //   ただし**ちょうど6分にすると境目が弱い。** 落ちた実行の通信やロック解放が
  //   完全に終わったとは言い切れない。上限＋余裕で10分にする。
  //   ふだんの復帰は「失敗したら取り置きを外す」で速いので、
  //   10分待つのは異常終了のときだけ。**古い世代に上書きされるより安全。**
  LEASE_MS: 10 * 60 * 1000,

  // 1回の実行で使う時間の上限。人数だけで縛ると、1名が重いときに溢れる
  BUDGET_MS: 90 * 1000,
};

// ------------------------------------------------------------
// 待ち行列
//   ★会員IDの配列にしてはいけない（2026-10-08・Codex関門①）。
//     処理中に同じ会員へ新しい予約が入ると「既に居る」ので積まれず、
//     処理成功で外されて、その予約が永遠に反映されない。
//     version を持たせ、外すときに変わっていないことを確かめる。
// ------------------------------------------------------------

function _lbDwLocked(fn, waitMs) {
  var lock = LockService.getScriptLock();
  //   ★設計105 改訂7：既に持っている（切り替えのコマンド＝作業依頼の中）なら取らず・放さない
  var held = false; try { held = lock.hasLock(); } catch (eH) { held = false; }
  if (!held && !lock.tryLock(waitMs == null ? LB_DW.LOCK_WAIT_MS : waitMs)) return null;   // 取れなかった
  try { return fn(); } finally { if (!held) { try { lock.releaseLock(); } catch (e) {} } }
}

// ★「空」と「壊れている」を取り違えない（2026-10-08・Codex関門②）。
//   壊れたときに {} を返すと、次の enqueue がその空の中身を保存し、
//   **待っていた会員が全部消える。** 壊れていたら null を返し、呼ぶ側が中止する。
function _lbDwReadQueue() {
  var raw = PropertiesService.getScriptProperties().getProperty(LB_DW.QUEUE_PROP) || '';
  if (!raw) return {};                      // 一度も積んでいない＝正常な空
  try {
    var q = JSON.parse(raw);
    if (q && typeof q === 'object' && !Array.isArray(q)) return q;
    Logger.log('[dw] 待ち行列の形が想定と違います（中止します）');
    return null;
  } catch (e) {
    Logger.log('[dw] 待ち行列が読めませんでした（中止します）: ' + (e && e.message));
    return null;
  }
}

//   ★9KBを超えたら古い順に落としてから書く（2026-10-08・Codex関門②）。
//     人数の上限だけでは守れない（項目が増えたり顧客IDが長くなったりする）。
//     溢れたぶんは記録する（黙って捨てない）。
// キューの大きさをバイトで測る（2026-10-11・設計16で共通化）。
//   ★数え方を2箇所に書かない。片方だけ直した日に黙ってずれる。
var LB_DW_QUEUE_BYTES_LIMIT = 8500;   // 9KBに対する余裕（★この数字も1箇所にする）

function _lbDwBytes(str) {
  var n = 0;
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }   // 4バイト文字（上位・下位の対）
    else n += 3;
  }
  return n;
}

function _lbDwWriteQueue(q, protectIds) {
  var LIMIT = LB_DW_QUEUE_BYTES_LIMIT;
  var json = JSON.stringify(q);
  var dropped = [];
  //   ★見るのは**バイト数**（2026-10-08・Codex関門②の4回目）。
  //     JSONの文字数で測ると、日本語など1文字が複数バイトになる値が入ったとき足りない。
  //     いまの顧客IDは 'C'＋数字14桁なので文字数＝バイト数だが、
  //     将来ほかの文字が入っても守れるようにしておく。
  if (_lbDwBytes(json) > LIMIT) {
    //   ★取り置いた会員は**最後まで残す**（2026-10-08・Codex関門②の3回目）。
    //     取り置きも容量削りも「古い順」なので、素朴に削ると
    //     **いま取り置いた会員が最初に捨てられる。**
    //     呼ぶ側はその会員を処理し続けるので、終わったときには待ち行列に居ない
    //     （＝取り置きの約束が破れる）。守る会員を後ろに回して削る。
    var protect = {};
    for (var pi = 0; pi < (protectIds || []).length; pi++) protect[protectIds[pi]] = 1;
    var keys = Object.keys(q);
    keys.sort(function (a, b) { return (q[a].queuedAt || 0) - (q[b].queuedAt || 0); });
    var order = [];
    for (var a = 0; a < keys.length; a++) if (!protect[keys[a]]) order.push(keys[a]);
    for (var b = 0; b < keys.length; b++) if (protect[keys[b]]) order.push(keys[b]);
    //   ★1件だけでも超えるなら、その1件も捨てる（keys.length > 1 だと守れない）
    while (_lbDwBytes(json) > LIMIT && order.length) {
      var k = order.shift();
      delete q[k]; dropped.push(k);
      json = JSON.stringify(q);
    }
    var p = PropertiesService.getScriptProperties();
    p.setProperty(LB_DW.OVERFLOW_PROP,
      String(Number(p.getProperty(LB_DW.OVERFLOW_PROP) || 0) + dropped.length));
    Logger.log('[dw] 待ち行列が容量を超えたので古い ' + dropped.length + '名を捨てました');
  }
  PropertiesService.getScriptProperties().setProperty(LB_DW.QUEUE_PROP, json);
  return dropped;   // 捨てた会員ID（呼ぶ側は処理対象から外す）
}

// その会員を待ち行列に積む。既に居れば version を上げる。
//   ★「読む→直す→書く」の全体をロックで囲む。個々の setProperty は原子的だが、
//     全体は原子的ではない。囲わないと並行予約で会員IDが失われる。
/**
 * 遅れている会員を「いなければ足す」だけ（修復専用・2026-10-11・設計16）
 *
 *   ★なぜ lbDwEnqueue を使わないのか（関門①の指摘）
 *     lbDwEnqueue は**冪等ではない**。既にいる会員に対しても
 *       version   +1 される
 *       queuedAt  いまの時刻に押し直される
 *     を行う。これは「実データが変わった」という通知なので正しい。だが修復では害になる：
 *       ① 処理中の会員をもう一度積むと version が合わなくなり、
 *          作り直しが成功していても「やり直し」と判定される（成功した仕事を捨てる）
 *       ② 取り出しは queuedAt の古い順。押し直すと**列の後ろへ送られる**
 *          ＝取消を早く伝えるべき会員が待たされる
 *
 *   ★容量は2つとも見る（人数だけでは守れない）
 *     溢れると _lbDwWriteQueue が古い順に捨てる。古い＝先に待っていた予約・取消の会員。
 *     **修復を積むためにそれを捨てては本末転倒**なので、
 *     「超えたら足さない」（削って収めない）に倒す。
 *
 *   @param customerIds 会員IDの配列
 *   @return { status, added, missing } … status は呼ぶ側が栞を進めるかの判断に使う
 *       ADDED / EXISTS / CAPACITY        → 栞を進める
 *       BROKEN / LOCKED / WRITE_FAILED   → 栞を進めない（進めると1周まで再試行されない）
 */
var LB_DW_BEHIND_PROP = 'LB_DW_BEHIND_AFTER';            // 巡回の栞（最後に見た customer_id）
var LB_DW_BEHIND_SKIP_PROP = 'LB_DW_BEHIND_SKIPPED_CAPACITY';   // 容量で積めなかった回数
var LB_DW_BEHIND_N = 2;   // 1回に拾う人数（★drainは1回5名。実データに3枠残す）

/**
 * 作り直しが追いついていない会員を、**キューに積むだけ**（2026-10-11・設計16）
 *
 *   ★作り直さない。積むだけ。
 *     作り直しは既存の drain が行う（台帳を読む → 計算入力をD1へ送る → 正しい範囲で作り直す）。
 *     ここで自分で作り直そうとすると、入力がまだ届いていない窓で
 *     **古い入力に「最新」の印を付ける**（＝顧客の残数が1回多く見える）。
 *     関門①でこの穴を作りかけて止められた。
 *
 *   ★なぜ要るのか
 *     `calcMeta`（契約表の列の並び）が一度でも本当に変わると、全員の世代が進む。
 *     キューに積むのは「その会員に何か起きたとき」の3箇所だけなので、
 *     活動のない会員は正当な変更のあとも**永久に追いつかない**。
 *
 *   ★順序の契約
 *     ① 栞を読む（ロックの外）
 *     ② WorkerへGET（★通信中はロックを持たない）
 *     ③ ロックを取る → 栞が②の時点と変わっていたら**結果を捨てて次回へ**
 *     ④ キューを書く → 成功を確かめる → **最後に栞を書く**
 *        逆だと「キューを書けず栞だけ進む」＝その区間が1周まで飛ばされる
 */
function lbDwPullBehind() {
  if (!_edgeEnabled()) return { skipped: 'EDGE_OFF' };
  var url = _edgeProp('EDGE_URL');
  var secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return { skipped: 'NOT_CONFIGURED' };

  var before = '';
  try { before = String(_edgeProp(LB_DW_BEHIND_PROP) || ''); } catch (e) { before = ''; }

  var body;
  try {
    var res = UrlFetchApp.fetch(
      url.replace(/\/+$/, '') + '/quota/behind?limit=' + LB_DW_BEHIND_N
        + '&after=' + encodeURIComponent(before),
      { method: 'get', headers: { 'X-Ingest-Secret': secret }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) {
      Logger.log('[dw] 遅れている会員を引けません（HTTP ' + res.getResponseCode() + '）');
      return { skipped: 'HTTP_' + res.getResponseCode() };       // ★栞を進めない
    }
    body = JSON.parse(res.getContentText());
  } catch (e) {
    Logger.log('[dw] 遅れている会員を引けません: ' + (e && e.message));
    return { skipped: 'FETCH_FAILED' };                          // ★栞を進めない
  }
  if (!body || body.ok !== true) {
    Logger.log('[dw] 遅れている会員を読めません: ' + (body && body.code));
    return { skipped: (body && body.code) || 'BAD_BODY' };       // ★栞を進めない
  }

  var ids = body.customerIds || [];
  //   末尾に到達（返りが limit 未満）→ 栞を空に戻して次は先頭から
  var nextCursor = body.done ? '' : String(body.next || '');

  //   ★ロックの中で「栞の再確認 → キュー → 栞」を行う
  var r = _lbDwLocked(function () {
    var now = '';
    try { now = String(_edgeProp(LB_DW_BEHIND_PROP) || ''); } catch (e) { now = ''; }
    if (now !== before) return { status: 'CURSOR_CHANGED' };      // 別の実行が先に進めた

    var er = { status: 'EXISTS', added: 0 };
    if (ids.length) {
      //   ★ロックの中で二重に取らない。_lbDwEnsureQueuedInLock が中身を行う
      er = _lbDwEnsureQueuedInLock(ids);
      if (er.status === 'BROKEN' || er.status === 'WRITE_FAILED') return er;   // 栞を進めない
      if (er.status === 'CAPACITY') {
        try {
          var p = PropertiesService.getScriptProperties();
          p.setProperty(LB_DW_BEHIND_SKIP_PROP,
            String(Number(p.getProperty(LB_DW_BEHIND_SKIP_PROP) || 0) + 1));
        } catch (e2) {
          //   ★握り潰さない（2026-10-11・関門②の指摘）。
          //     数えられなかった回は、容量不足を**見張れない回**になる。
          Logger.log('[dw] 容量不足の回数を記録できませんでした（この回は見張りに出ません）: '
                     + (e2 && e2.message));
        }
      }
    }
    //   ★栞は最後。ADDED / EXISTS / CAPACITY のときだけ進める
    try { PropertiesService.getScriptProperties().setProperty(LB_DW_BEHIND_PROP, nextCursor); }
    catch (e3) {
      //   ★状態を分けて返す（2026-10-11・関門②の指摘）。
      //     正しさは壊れない（栞が古いまま＝次回同じ区間を取り直し、
      //     EnsureQueued は既存項目を触らない）。だが元の状態を返すと
      //     **ログ上は栞が進んだように見える**ので、診断で迷う。
      return { status: 'CURSOR_WRITE_FAILED', added: er.added || 0, inner: er.status,
               detail: (e3 && e3.message) };
    }
    return { status: er.status, added: er.added || 0 };
  });
  if (r === null) return { status: 'LOCKED' };                   // ★栞を進めない

  //   ★栞が実際に進んだのかを、嘘なく出す。
  var moved = (r.status !== 'CURSOR_CHANGED' && r.status !== 'CURSOR_WRITE_FAILED'
               && r.status !== 'BROKEN' && r.status !== 'WRITE_FAILED');
  Logger.log('[dw] 遅れている会員 ' + ids.length + '名を拾いました（' + r.status
             + (r.inner ? '/' + r.inner : '')
             + '／積んだ ' + (r.added || 0) + '名／栞 '
             + (moved ? '"' + before + '" → "' + nextCursor + '"'
                      : '"' + before + '" のまま（進めていません）') + '）');
  return { status: r.status, pulled: ids.length, added: r.added || 0,
           oldestSourceAt: body.oldestSourceAt == null ? null : Number(body.oldestSourceAt) };
}

function lbDwEnsureQueued(customerIds) {
  var ids = [];
  for (var i = 0; i < (customerIds || []).length; i++) {
    var cid = String(customerIds[i] || '').replace(/^\s+|\s+$/g, '');
    if (cid) ids.push(cid);
  }
  if (!ids.length) return { status: 'EXISTS', added: 0, missing: 0 };

  var r = _lbDwLocked(function () { return _lbDwEnsureQueuedInLock(ids); });
  //   ロックが取れなかった（_lbDwLocked が null を返す）
  if (r === null) return { status: 'LOCKED', added: 0, missing: 0 };
  return r;
}

//   ★ロックの中身だけを切り出す（2026-10-11）。
//     修復の巡回は「栞の再確認 → キュー → 栞」を**ひとつのロック区間**で行う必要があり、
//     ロックを二重に取ると（GASのScript Lockは再入可能でも）区間が分かれて意味が消える。
function _lbDwEnsureQueuedInLock(ids) {
  {
    var q = _lbDwReadQueue();
    if (q === null) return { status: 'BROKEN', added: 0, missing: 0 };

    //   まだキューにいない人だけを数える（2名とも既にいれば増える人数は0）
    var missing = [];
    for (var k = 0; k < ids.length; k++) if (!q[ids[k]]) missing.push(ids[k]);
    if (!missing.length) return { status: 'EXISTS', added: 0, missing: 0 };

    //   ① 人数：実データ用に枠を残す
    var room = LB_DW.MAX_QUEUE - 10;
    if (Object.keys(q).length + missing.length > room) {
      return { status: 'CAPACITY', added: 0, missing: missing.length, why: 'count' };
    }

    //   ② バイト数：足したあとの大きさを**書く前に**測る
    var probe = {};
    for (var a in q) probe[a] = q[a];
    for (var b = 0; b < missing.length; b++) probe[missing[b]] = { version: 1, queuedAt: Date.now(), seq: 9999999 };   // 番号の分も測る
    if (_lbDwBytes(JSON.stringify(probe)) > LB_DW_QUEUE_BYTES_LIMIT) {
      return { status: 'CAPACITY', added: 0, missing: missing.length, why: 'bytes' };
    }

    //   ★新規の形は固定する。leaseUntil は付けない（取り置きは _lbDwClaim の役目）。
    //     version は 1 から。あとで実データの変更が来れば 1→2 になり、
    //     処理中なら確実に「やり直し」になる＝実データの変更が修復に埋もれない。
    //   ★新しく足すときだけ番号を発行する（§7-7 の2）。既にいる会員の番号は書き換えない
    for (var c = 0; c < missing.length; c++) {
      var ns;
      try { ns = _lbDwNextSeqInLock(); } catch (eNs) { ns = null; }
      if (ns == null) return { status: 'SEQ_FAILED', added: 0, missing: missing.length };
      q[missing[c]] = { version: 1, queuedAt: Date.now(), seq: ns };
    }
    try { _lbDwWriteQueue(q); }
    catch (e) { return { status: 'WRITE_FAILED', added: 0, missing: missing.length, detail: (e && e.message) }; }
    return { status: 'ADDED', added: missing.length, missing: missing.length };
  }
}

// ★書き込みの通し番号（設計20 §2-2・決定0091）。全体で1本・減らない。**_lbDwLocked の中でだけ呼ぶ。**
//   ★番号を**先に保存**してから待ち行列を保存する（§7-5 の16）。逆順だと「番号の保存だけ失敗」で、
//     D1 に立てた番号に後追い処理がいつまでも届かない。番号が飛ぶのは害が無い（比較は >=）。
//   ★壊れた値（数でない）を 0 に戻さない（戻すと番号が減り、追いついたと誤って名乗れる）。null を返して積まない
var LB_DW_SEQ_PROP = 'LB_DW_SEQ';
function _lbDwNextSeqInLock() {
  var p = PropertiesService.getScriptProperties();
  var raw = p.getProperty(LB_DW_SEQ_PROP);
  var cur = (raw == null || raw === '') ? 0 : Number(raw);
  if (!(cur >= 0) || !isFinite(cur) || Math.floor(cur) !== cur) return null;
  var next = cur + 1;
  p.setProperty(LB_DW_SEQ_PROP, String(next));   // 失敗すれば例外＝呼ぶ側で積まない
  return next;
}
// いまの番号を読むだけ（進めない）。後追い処理が、番号を持たない古い行を取り置くときに使う
function _lbDwCurrentSeqInLock() {
  var raw = PropertiesService.getScriptProperties().getProperty(LB_DW_SEQ_PROP);
  var cur = (raw == null || raw === '') ? 0 : Number(raw);
  return (cur >= 0 && isFinite(cur) && Math.floor(cur) === cur) ? cur : null;
}

//   ★戻り値：積めたら通し番号（正の整数）、積めなかったら false（2026-10-20 設計20。以前は true/false）。
//     呼ぶ側の `if (lbDwEnqueue(x))` はそのまま真偽で使える
function lbDwEnqueue(customerId) {
  var cid = String(customerId || '').replace(/^\s+|\s+$/g, '');
  if (!cid) return false;
  var r = _lbDwLocked(function () {
    var q = _lbDwReadQueue();
    if (q === null) return 'BROKEN';        // 壊れている＝上書きしない（消してしまう）
    var cur = q[cid];
    // ★有効な取り置きを**引き継ぐ**（2026-10-08・Codex関門②の2回目）。
    //   取り置きを足したのに、ここでオブジェクトごと置き換えて消していた。
    //   消すと、処理中の会員を別の実行が取れてしまい、
    //   **防ごうとしていた「古い世代が最後に残る」競合がそのまま再発する。**
    //     Aが version 1 を処理中 → 予約が入り version 2 かつ取り置きが消える
    //     → Bが version 2 を取る → AとBが並んで書き、古いAが最後に残り得る
    //   version が変わったことは _lbDwDone が見て、そこで取り置きを外す。
    var seq;
    try { seq = _lbDwNextSeqInLock(); } catch (eSeq) { seq = null; }
    if (seq == null) return 'SEQ_FAILED';   // 番号が出せない＝積まない（溢れとして数える）
    var next = { version: (cur && Number(cur.version) || 0) + 1, queuedAt: Date.now(), seq: seq };
    if (cur && Number(cur.leaseUntil || 0) > Date.now()) next.leaseUntil = cur.leaseUntil;
    q[cid] = next;

    // 溢れたら古い順に捨てる。**黙って捨てない**（捨てた件数を記録し、照合で気づけるようにする）
    var keys = Object.keys(q);
    if (keys.length > LB_DW.MAX_QUEUE) {
      keys.sort(function (a, b) { return (q[a].queuedAt || 0) - (q[b].queuedAt || 0); });
      var drop = keys.slice(0, keys.length - LB_DW.MAX_QUEUE);
      for (var i = 0; i < drop.length; i++) if (drop[i] !== cid) delete q[drop[i]];
      var p = PropertiesService.getScriptProperties();
      var over = Number(p.getProperty(LB_DW.OVERFLOW_PROP) || 0) + drop.length;
      p.setProperty(LB_DW.OVERFLOW_PROP, String(over));
      Logger.log('[dw] 待ち行列が上限を超えました。古い ' + drop.length + '件を捨てました（累計 ' + over + '）');
    }
    _lbDwWriteQueue(q);
    return seq;
  });
  if (r === 'BROKEN' || r === 'SEQ_FAILED') {
    if (r === 'SEQ_FAILED') Logger.log('[dw] 通し番号が出せず積めませんでした: 会員#' + String(cid).slice(-4));
    //   壊れた待ち行列を上書きしない。積めていないので記録して気づけるようにする
    var p3 = PropertiesService.getScriptProperties();
    p3.setProperty(LB_DW.OVERFLOW_PROP,
      String(Number(p3.getProperty(LB_DW.OVERFLOW_PROP) || 0) + 1));
    return false;
  }
  if (r === null) {
    // ロックが取れなかった＝積めていない。**黙って落とさない。**
    //   心拍（15分ごと）では拾えないので、ここだけは記録して気づけるようにする。
    Logger.log('[dw] 待ち行列のロックが取れず積めませんでした: ' + cid);
    var p2 = PropertiesService.getScriptProperties();
    p2.setProperty(LB_DW.OVERFLOW_PROP,
      String(Number(p2.getProperty(LB_DW.OVERFLOW_PROP) || 0) + 1));
    return false;
  }
  return r;   // 通し番号
}

// 待ち行列から処理対象を**取り置く**（消さない。成功してから外す）
//
//   ★ただ読むだけにしてはいけない（2026-10-08・Codex関門②）。
//     2つの実行が同じ会員を同時に取ると、こうなる：
//       実行A が version 1 を取り、古い計算入力で枠を作り始める
//       → 新しい予約が入り version 2 になる
//       → 実行B が version 2 を取り、新しい内容で枠を作る
//       → **Bが先に終わり、Aの古い内容が後から上書きする**
//       → Bが version 2 を外す。Aは ALREADY_GONE
//       → **待ち行列は空なのに、D1には古い枠と引当が残る**
//
//     「全削除→全挿入」は同じ入力なら冪等だが、**違う世代同士は順序が入れ替わる。**
//     version の照合は「外してよいか」を守るだけで、D1への書き込み順は守らない。
//
//     だから取り置く。期限は6分＝GASの実行制限。**6分を超えて生きている実行は無い**ので、
//     期限が切れた取り置きは落ちた実行のものとみなして取り直せる。
function _lbDwClaim(limit) {
  return _lbDwLocked(function () {
    var q = _lbDwReadQueue();
    if (q === null) return null;                 // 壊れている＝触らない
    var now = Date.now();
    var keys = Object.keys(q);
    keys.sort(function (a, b) { return (q[a].queuedAt || 0) - (q[b].queuedAt || 0); });   // 古い順
    var out = [];
    //   ★取り置いたときの通し番号を固定する（§7-7 の1）。処理の途中で読み直さない。
    //     番号を持たない行（反映前に積まれた行）は、いまの番号を使う＝取り置いた後に台帳を読むので、
    //     それまでの書き込みは全部含まれる。いまの番号が0なら1つ発行する（rebuild は正の番号しか受けない）
    var curSeq = null;
    for (var i = 0; i < keys.length && out.length < limit; i++) {
      var e = q[keys[i]];
      var lease = Number(e.leaseUntil || 0);
      if (lease > now) continue;                 // 他の実行が処理中（期限内）＝飛ばす
      var s = Number(e.seq || 0);
      if (!(s > 0)) {
        if (curSeq == null) {
          curSeq = _lbDwCurrentSeqInLock();
          if (curSeq === 0) { try { curSeq = _lbDwNextSeqInLock(); } catch (eS) { curSeq = null; } }
        }
        s = curSeq;
      }
      if (!(s > 0)) continue;                    // 番号が出せない＝今回は取らない（次の実行で）
      e.leaseUntil = now + LB_DW.LEASE_MS;
      out.push({ customerId: keys[i], version: Number(e.version || 0), seq: s });
    }
    if (out.length) {
      //   ★取り置いた会員を守りながら書く。それでも容量で落ちたぶんは
      //     処理対象から外す（待ち行列に居ない会員を処理しても、
      //     終わったときに「既に消えていた」になるだけ）。
      var ids = [];
      for (var oi = 0; oi < out.length; oi++) ids.push(out[oi].customerId);
      var gone = _lbDwWriteQueue(q, ids);
      if (gone.length) {
        var lost = {};
        for (var gi = 0; gi < gone.length; gi++) lost[gone[gi]] = 1;
        var kept = [];
        for (var ki = 0; ki < out.length; ki++) if (!lost[out[ki].customerId]) kept.push(out[ki]);
        out = kept;
        Logger.log('[dw] 容量で捨てられた会員を処理対象から外しました: ' + gone.join(' '));
      }
    }
    //   ★待っている人数も返す（2026-10-08・Codex関門②）。
    //     全員が処理中のとき out は空になる。そこで「残り0」と報告すると、
    //     実際には残っているのに片づいたように見える。
    return { items: out, total: Object.keys(q).length };
  });
}

// 成功したので外す。★version が取り置いたときと同じときだけ外す。
//   違っていれば、処理中に新しい書き込みがあった＝残し、**取り置きを外して**
//   次の実行がすぐ取れるようにする。
function _lbDwDone(customerId, version) {
  return _lbDwLocked(function () {
    var q = _lbDwReadQueue();
    if (q === null) return 'BROKEN';
    var cur = q[customerId];
    if (!cur) return 'ALREADY_GONE';
    if (Number(cur.version) !== Number(version)) {
      delete cur.leaseUntil;                     // 取り置きを外す（次の実行がすぐ取れる）
      _lbDwWriteQueue(q);
      return 'REQUEUED';
    }
    delete q[customerId];
    _lbDwWriteQueue(q);
    return 'DONE';
  });
}

// 失敗したので取り置きだけ外す（会員は残す＝次の実行で再送される）。
//   外さないと期限（10分）まで待つことになる。
function _lbDwRelease(customerId) { return _lbDwReleaseMany([customerId]); }

//   ★複数をまとめて外す（2026-10-08・Codex関門②）。
//     1名ずつ呼ぶと、1回ごとにロックを最大15秒待つ。5名で75秒。
//     **時間切れで打ち切るための処理が、さらに時間を使う形になっていた。**
function _lbDwReleaseMany(customerIds) {
  if (!customerIds || !customerIds.length) return 'RELEASED';
  return _lbDwLocked(function () {
    var q = _lbDwReadQueue();
    if (q === null) return 'BROKEN';
    var touched = 0;
    for (var i = 0; i < customerIds.length; i++) {
      var e = q[customerIds[i]];
      if (e && e.leaseUntil != null) { delete e.leaseUntil; touched++; }
    }
    if (touched) _lbDwWriteQueue(q);
    return 'RELEASED';
  });
}

// ------------------------------------------------------------
// その会員の計算入力をD1へ送る ― ★_edgePushCalcResvFor と _edgeQuotaBuildOne は 2026-10-20 に消した（設計20）。
//   予約だけ送って作り直すと、契約（チケット追加）が古いまま「新しい」と名乗った。いまは _edgeRebuildOne が1回で送る。
//   ★関数を残さない（残すと「あるのに呼んでいない」状態になり、また呼ばれる）
// ------------------------------------------------------------

// ★「読めなかった（null）」と「0件（[]）」を取り違えない（2026-10-08・Codex関門①）。
//   `(_edgeCalcReservations() || []).filter(...)` と書いてはいけない。
//   読めなかった null が正常な空配列に化け、その会員の生きている予約を全部消す。
//   （_edgeRebuildOne の冒頭で all == null を断っているのはこのため）

// その会員の予約の、最も先の月。枠を作る範囲の上端に使う。
//   「当月+2」と決め打つと、それより先の予約の引当が作れず NO_QUOTA_ROW で止まる。
//   ★引数の all を使い回す（2026-10-08・Codex関門②）。
//     以前は自分で _edgeCalcReservations() を呼び直していた。
//     1名で台帳を2回読むうえ、**2回の間に予約が変わると違う写しを見る。**
function _lbDwMaxResvMonth(customerId, all) {
  if (all == null) return null;
  var max = null;
  for (var i = 0; i < all.length; i++) {
    if (String(all[i].customer_id || '') !== String(customerId)) continue;
    var vals = null;
    try { vals = JSON.parse(all[i].row_json); } catch (e) { continue; }
    var ms = vals && vals[0];
    if (ms == null) continue;
    var mk = _lbMonthKeyJst(Number(ms));
    if (!max || mk > max) max = mk;
  }
  return max;
}

function _lbDwMonthKeyAhead(n) {
  var d = new Date();
  var y = d.getFullYear(), m = d.getMonth() + 1 + n;
  y += Math.floor((m - 1) / 12); m = ((m - 1) % 12) + 1;
  return y + '-' + ('0' + m).slice(-2);
}

// ------------------------------------------------------------
// 1名を作り直す（設計20・決定0091）：契約・予約・棚卸しを1回で送る
// ------------------------------------------------------------
//   戻り値：'OK' / 'TOO_LARGE' / 'FAIL'（理由は _LB_DW_WHY）
//   ★読めなかった（null・例外）入力は**送らない**。送ると D1 は「無い」として行を消す
//     （とくに棚卸し：消えると移行前に使ったチケットが復活する）
//   ★応答の本文をログに出さない（契約行の中身＝氏名・電話が返ることは無いが、念のため code だけ）
function _edgeRebuildOne(customerId, all, seq) {
  if (!(seq > 0)) { _LB_DW_WHY = 'NO_SEQ'; return 'FAIL'; }
  if (all == null) { _LB_DW_WHY = 'LEDGER_NULL'; return 'FAIL'; }
  var from = null;
  try {
    var op0 = _lbMemberOpeningWithFloor(customerId);
    if (op0 && op0.recordsFrom) from = String(op0.recordsFrom);
  } catch (e) { _LB_DW_WHY = 'OPENING_UNREADABLE'; return 'FAIL'; }
  if (!from) { _LB_DW_WHY = 'NO_RECORDS_FROM（名簿の登録日時も棚卸しも無い）'; return 'FAIL'; }
  var to = _lbDwMonthKeyAhead(LB_DW.MONTHS_AHEAD);
  var maxMk = _lbDwMaxResvMonth(customerId, all);
  if (maxMk && maxMk > to) to = maxMk;
  if (from > to) to = from;

  //   予約（台帳は呼ぶ側で1回だけ読んだもの）
  var resv = [];
  for (var i = 0; i < all.length; i++) if (String(all[i].customer_id || '') === String(customerId)) resv.push(all[i]);
  //   契約（その会員1名ぶん。シートは呼ぶ側のキャッシュで1回だけ読む）
  var nm = _edgeNameByCustomerId(customerId);
  if (!nm) { _LB_DW_WHY = 'NO_NAME'; return 'FAIL'; }
  var contracts;
  try { contracts = _edgeCalcContracts([{ customer_id: String(customerId), name: nm }]); }
  catch (e) { _LB_DW_WHY = 'CONTRACT_UNRESOLVED'; return 'FAIL'; }
  if (contracts == null) { _LB_DW_WHY = 'CONTRACT_UNREADABLE'; return 'FAIL'; }
  //   棚卸し：例外は送らない／null は「無い」として送る
  //   ★記録開始月を決めるときに読んだもの（op0）をそのまま送る（同じものを2回読まない・関門②）。
  //     op0 が無ければ上で NO_RECORDS_FROM として戻っている
  var opening = op0 ? { customer_id: String(customerId), payload: JSON.stringify(op0) } : null;

  var url = _edgeProp('EDGE_URL');
  if (!url) { _LB_DW_WHY = 'NO_EDGE_URL'; return 'FAIL'; }
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/quota/rebuild', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'X-Ingest-Secret': _edgeProp('EDGE_SECRET') },
    payload: JSON.stringify({ customerId: String(customerId), seq: seq, from: from, to: to,
                              contracts: contracts, reservations: resv, opening: opening }),
  });
  var code = res.getResponseCode();
  var body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (e) { body = {}; }
  if (code === 413) { _LB_DW_WHY = 'TOO_LARGE ' + String(body.kind || '') + ' ' + String(body.count || ''); return 'TOO_LARGE'; }
  if (code !== 200 || body.ok !== true) { _LB_DW_WHY = 'HTTP_' + code + ' ' + String(body.code || ''); return 'FAIL'; }
  //   ★問題があれば成功としない（Worker は入力だけ入れ替え、作り直しの記録はしていない＝名乗らない）
  if (body.blocked) {
    _LB_DW_WHY = 'ISSUES ' + JSON.stringify((body.issues || []).map(function (x) { return (x && x.code) || '?'; })).slice(0, 80);
    return 'FAIL';
  }
  _lbDwNoteRebuildMs(Number(body.ms || 0), Number(body.statements || 0));
  return 'OK';
}

// 大きすぎて作り直せない会員を残す（点検に出す・会員は下4桁）
function _lbDwNoteTooLarge(customerId, why) {
  try {
    var p = PropertiesService.getScriptProperties();
    var arr = [];
    try { arr = JSON.parse(p.getProperty('LB_DW_TOO_LARGE') || '[]'); } catch (e) { arr = []; }
    if (Object.prototype.toString.call(arr) !== '[object Array]') arr = [];
    arr.unshift({ at: Date.now(), who: '会員#' + String(customerId).slice(-4), why: String(why || '').slice(0, 60) });
    p.setProperty('LB_DW_TOO_LARGE', JSON.stringify(arr.slice(0, 10)));
  } catch (e) {}
}
// rebuild 1回の所要時間（最大・直近）を残す（§7-3 の11：本番の最大の会員で測ってから人数を決める）
function _lbDwNoteRebuildMs(ms, statements) {
  try {
    var p = PropertiesService.getScriptProperties();
    var cur = {};
    try { cur = JSON.parse(p.getProperty('LB_DW_REBUILD_MS') || '{}'); } catch (e) { cur = {}; }
    var mx = Number(cur.max || 0);
    p.setProperty('LB_DW_REBUILD_MS', JSON.stringify({
      last: ms, lastStatements: statements, max: Math.max(mx, ms),
      maxStatements: Math.max(Number(cur.maxStatements || 0), statements), at: Date.now() }));
  } catch (e) {}
}

// ------------------------------------------------------------
// 待ち行列を処理する（相乗り先から呼ばれる）
// ------------------------------------------------------------

//   ★失敗した会員と理由（2026-10-14）。それまで実行ログにしか出ず、待ち行列に18時間残った1名が
//     誰で、なぜ失敗しているのかを記録から読めなかった（検証用の会員の登録日時が空だった）。
var _LB_DW_WHY = '';

function lbDualWriteDrain(limit) {
  //   ★見送ったことも必ず記録する（2026-10-08・実際に見えなくなった）。
  //     待ち行列に1名残っているのに「最後の処理: まだ一度も動いていません」と出た。
  //     ロックが取れずに早く戻ると何も書き残さないため、
  //     **「動いていない」と「動いたが見送った」が区別できなかった。**
  //     成功だけ記録すると、落ちた理由が追えない（記憶 feedback_measure_failures_too）。
  function _note(o) {
    try {
      o.at = Date.now();
      PropertiesService.getScriptProperties().setProperty(LB_DW.LAST_PROP, JSON.stringify(o));
    } catch (e) {}
    return o;
  }
  if (!_edgeEnabled()) return _note({ skipped: 'EDGE_OFF' });
  var t0 = Date.now();
  var n = Number(limit || LB_DW.MAX_PER_RUN);
  var claim = _lbDwClaim(n);
  if (claim === null) {
    //   壊れている／ロックが取れなかった。どちらも次の実行で拾える
    return _note({ skipped: 'QUEUE_BROKEN_OR_LOCKED' });
  }
  var todo = claim.items, queued = claim.total;
  if (!todo.length) {
    //   ★実際の残り人数を返す。全員が処理中のとき0と報告してはいけない
    return _note({ done: 0, left: queued, allLeased: queued > 0 });
  }

  // ★台帳は**1回だけ**読む（2026-10-08・Codex関門②）。
  //   会員ごとに読み直すと、5名で10回読むうえ、読んだ時点が会員ごとにずれる。
  //   ★「読めなかった（null）」と「0件（[]）」を取り違えない。
  //     `(… || []).filter()` と書くと、読めなかった null が空配列に化け、
  //     その会員の生きている予約を全部消す。
  var all = null;
  try { all = _edgeCalcReservations(); } catch (e) {
    Logger.log('[dw] 台帳が読めませんでした: ' + (e && e.message));
  }
  if (all == null) {
    // 読めなかった＝何も送らない。取り置きを**まとめて**外して次の実行に回す
    var back = [];
    for (var j = 0; j < todo.length; j++) back.push(todo[j].customerId);
    _lbDwReleaseMany(back);
    Logger.log('[dw] 台帳が読めないので今回は見送ります（' + back.length + '名を戻しました）');
    return _note({ skipped: 'LEDGER_UNREADABLE', left: queued });
  }

  var done = 0, failed = 0, requeued = 0, overBudget = 0, anomaly = 0, failedWho = [];
  //   ★契約表は1回の実行で1回だけ読む（_edgeWithSheetCache・設計20 §5 の②）
  _edgeWithSheetCache(function () {
  for (var i = 0; i < todo.length; i++) {
    // ★人数だけでなく時間でも縛る。1名が重いと人数の上限内でも6分に届く
    if (Date.now() - t0 > LB_DW.BUDGET_MS) {
      var rest = [];
      for (var k = i; k < todo.length; k++) rest.push(todo[k].customerId);
      _lbDwReleaseMany(rest);        // ★まとめて1回のロックで外す（1名ずつだと更に時間を使う）
      overBudget = rest.length;
      Logger.log('[dw] 時間の上限に達したので ' + overBudget + '名を次回に回しました');
      break;
    }
    var cid = todo[i].customerId, ver = todo[i].version, seq = todo[i].seq;
    // ★1名につき /quota/rebuild を1回（設計20・決定0091）。
    //   以前は「予約の入力だけ送る → 作り直す」の2回で、契約（チケット追加）は送っていなかった。
    //   そのため古い契約のまま作り直し、D1 が「新しい」と名乗っていた（10/18 の食い違い）。
    //   契約・予約・棚卸しを1回で送り、D1 が入れ替え・作り直し・記録を1つの batch で行う。
    //   ★seq は**取り置いたときの番号**（処理の途中で読み直さない・§7-7 の1）
    _LB_DW_WHY = '';
    var rb = 'ERROR';
    try { rb = _edgeRebuildOne(cid, all, seq); } catch (e) {
      _LB_DW_WHY = 'EXCEPTION';   // ★例外文に行の中身が入りうるので残さない
    }
    if (rb === 'TOO_LARGE') {
      //   ★大きすぎる会員は再試行の輪にしない（§7-3 の10）。待ち行列から外し、点検に出す
      _lbDwDone(cid, ver);
      _lbDwNoteTooLarge(cid, _LB_DW_WHY);
      failed++;
      if (failedWho.length < 5) failedWho.push(cid + ':TOO_LARGE');
      continue;
    }
    if (rb === 'OK') {
      var r = _lbDwDone(cid, ver);
      if (r === 'REQUEUED') requeued++;
      else if (r === 'DONE') done++;
      else if (r === 'ALREADY_GONE') {
        //   ★成功に数えない（2026-10-08・Codex関門②）。
        //     取り置きがあるのに他の実行が外した＝取り置きの仕組みが破れている
        //     （期限切れでの取り直し／溢れで捨てられた／手で空にした のいずれか）。
        //     D1には書けているが、**取り置いた世代を安全に終えたとは言えない。**
        anomaly++;
        Logger.log('[dw] 🚨待ち行列から既に消えていました（取り置きが破れています）: ' + cid);
      } else { failed++; Logger.log('[dw] 外せませんでした（次の実行で処理されます）: ' + cid + ' ' + r); }
    } else {
      _lbDwRelease(cid);   // 取り置きを外す（6分待たずに次の実行で再送）
      failed++;
      if (failedWho.length < 5) failedWho.push(cid + ':' + (_LB_DW_WHY || '?'));
    }
  }
  });

  var leftQ = _lbDwReadQueue();
  var left = (leftQ === null) ? -1 : Object.keys(leftQ).length;
  var ms = Date.now() - t0;
  PropertiesService.getScriptProperties().setProperty(LB_DW.LAST_PROP, JSON.stringify({
    at: Date.now(), ms: ms, done: done, failed: failed, failedWho: failedWho,
    requeued: requeued, overBudget: overBudget, anomaly: anomaly, left: left,
  }));
  Logger.log('[dw] ' + ms + 'ms 成功' + done + ' 失敗' + failed
             + ' 再更新' + requeued + ' 時間切れ' + overBudget
             + (anomaly ? ' 🚨異常' + anomaly : '') + ' 残り' + left);
  return { ms: ms, done: done, failed: failed, requeued: requeued,
           overBudget: overBudget, anomaly: anomaly, left: left };
}

// 点検用（GASエディタから引数なしで呼べる）
function lbDualWriteStatusText() {
  var p = PropertiesService.getScriptProperties();
  var q = _lbDwReadQueue();
  if (q === null) {
    var tb = '=== 二重書きの待ち行列 ===\n🚨 待ち行列が壊れています（読めません）。'
           + 'lbDualWriteClearQueue() で空にすると、待っていた会員は失われます。'
           + '先に照合（quotaBuild verify）で食い違いを確認してください。';
    Logger.log(tb); return tb;
  }
  var keys = Object.keys(q);
  var last = {};
  try { last = JSON.parse(p.getProperty(LB_DW.LAST_PROP) || '{}'); } catch (e) {}
  var o = [];
  o.push('=== 二重書きの待ち行列 ===');
  o.push('待っている会員: ' + keys.length + '名');
  if (keys.length) {
    keys.sort(function (a, b) { return (q[a].queuedAt || 0) - (q[b].queuedAt || 0); });
    var lines = [];
    for (var i = 0; i < Math.min(keys.length, 10); i++) {
      var lu = Number(q[keys[i]].leaseUntil || 0);
      lines.push(keys[i] + '(v' + q[keys[i]].version + (lu > Date.now() ? '・処理中' : '') + ')');
    }
    o.push('  古い順: ' + lines.join(' / ') + (keys.length > 10 ? ' …ほか' + (keys.length - 10) + '名' : ''));
  }
  var over = Number(p.getProperty(LB_DW.OVERFLOW_PROP) || 0);
  if (over) o.push('🚨 溢れて捨てた／積めなかった件数（累計）: ' + over + '（★照合で食い違いが出る原因になります）');
  if (last.at && last.skipped) {
    o.push('最後の処理: ' + Utilities.formatDate(new Date(Number(last.at)), SETTINGS.TIMEZONE, 'MM/dd HH:mm')
           + '  ★見送りました（' + last.skipped + '）'
           + (last.left != null ? ' / 残り' + last.left : ''));
    if (last.skipped === 'QUEUE_BROKEN_OR_LOCKED') {
      o.push('  → ロックが取れなかった（他の処理と重なった）か、待ち行列が壊れています。'
             + '続くなら 1回に処理する人数か待ち時間を見直します');
    }
  } else if (last.at) {
    o.push('最後の処理: ' + Utilities.formatDate(new Date(Number(last.at)), SETTINGS.TIMEZONE, 'MM/dd HH:mm')
           + '  ' + (last.ms || 0) + 'ms'
           + ' / 成功' + (last.done || 0) + ' / 失敗' + (last.failed || 0)
           + ' / 処理中に再更新' + (last.requeued || 0)
           + ' / 時間切れ' + (last.overBudget || 0) + ' / 残り' + (last.left || 0));
    if (last.failedWho && last.failedWho.length) o.push('  失敗した会員と理由: ' + last.failedWho.join(' / '));
  } else {
    o.push('最後の処理: まだ一度も動いていません');
  }
  var t = o.join('\n');
  Logger.log(t);
  return t;
}

// 契約の入力の点検（2026-11-03・dailyHealthCheck から）。読み取りだけ
//   ① 顧客IDが空の同名の契約行（移行ギャップ）がある会員 … D1 への契約の送信を全員分止める原因
//   ② D1 の calcContracts の完全同期が26時間以上前 … 原因を問わず「送信が止まっている」結果
//   ★計算の材料4つの印（設計30）。Worker の calcInputStatus（remain-read-on.js）と同じ規則
var LB_CALC_INPUT_KEYS = ['calcContracts', 'calcMeta', 'calcReservations', 'opening'];
function lbCalcInputStatus(calc, nowMs) {
  var at = null, missing = [], split = false;
  for (var i = 0; i < LB_CALC_INPUT_KEYS.length; i++) {
    var v = calc[LB_CALC_INPUT_KEYS[i]];
    if (typeof v !== 'number' || !isFinite(v) || v <= 0 || Math.floor(v) !== v) { missing.push(LB_CALC_INPUT_KEYS[i]); continue; }
    if (at === null) at = v; else if (v !== at) split = true;
  }
  var times = LB_CALC_INPUT_KEYS.map(function (k) {
    var v = calc[k]; return k + '=' + ((typeof v === 'number' && v > 0) ? Math.floor((nowMs - v) / 60000) + '分前' : '無し');
  }).join(' / ');
  if (missing.length) return { status: 'unknown', text: '届いた記録がありません（' + missing.join('・') + '）', detail: '（' + times + '）' };
  if (split) return { status: 'split', text: '同じ回でそろって届いていません', detail: '（' + times + '）' };
  if (at > nowMs + 5 * 60000) return { status: 'unknown', text: '未来の時刻で届いています', detail: '（' + times + '）' };
  if (nowMs - at >= 45 * 60000) return { status: 'stale', text: Math.floor((nowMs - at) / 60000) + '分届いていません', detail: '' };
  return { status: 'ok', text: '', detail: '' };
}

function lbContractInputCheck() {
  var out = [];
  var customers = _edgeCustomers();
  if (!customers) out.push({ key: 'contract_input_unreadable', severity: 'warn', count: 1, detail: '名簿を読めず、契約の入力の点検ができませんでした。' });
  if (customers) {
    //   ★名簿は _edgeCustomers の1回だけ（電話番号もそこに入っている。会員ごとに名簿を読み直さない）
    var gaps = [], failed = 0;
    for (var i = 0; i < customers.length; i++) {
      var c = customers[i];
      if (!c.customer_id || !c.name) continue;
      var hit = null;
      //   契約表は _lbContractRowsAll のキャッシュから（読み直さない）。読めなかった会員は数えて warn にする（黙って「異常なし」にしない）
      try { hit = _lbContractRowsAll(c.name, c.phone || '', false, c.customer_id); } catch (e) { failed++; continue; }
      if (hit && hit.migrationGap) gaps.push('*' + String(c.customer_id).slice(-4));
    }
    if (failed) out.push({ key: 'contract_input_partial', severity: 'warn', count: failed, detail: '契約を読めなかった会員が ' + failed + '名いて、その方は点検できていません。' });
    if (gaps.length) {
      out.push({ key: 'contract_id_blank', severity: 'high', count: gaps.length,
                 detail: '契約シートに「顧客IDが空で名前が同じ行」がある会員 ' + gaps.length + '名（' + gaps.slice(0, 5).join('・') + '）。'
                       + 'フォームで足した行の顧客ID欄を、同じ方の既存の行と同じIDで埋めてください。'
                       + 'このままだと、その行は残数の計算に入らず、D1 への契約の送信も全員分止まります。' });
    }
  }
  try {
    var url = _edgeProp('EDGE_URL');
    if (url) {
      var res = UrlFetchApp.fetch(String(url).replace(/\/+$/, '') + '/health', { muteHttpExceptions: true });
      var body = JSON.parse(res.getContentText() || '{}');
      var at = 0, calc = {};
      (body.sync || []).forEach(function (s) {
        if (s.key === 'calcContracts') at = Number(s.synced_at || 0);
        if (LB_CALC_INPUT_KEYS.indexOf(s.key) >= 0) calc[s.key] = s.synced_at;
      });
      var hours = at ? (Date.now() - at) / 3600000 : null;
      if (hours === null || hours > 26) {
        out.push({ key: 'contract_push_stalled', severity: 'high', count: 1,
                   detail: 'D1 への契約の完全同期が ' + (hours === null ? '一度も記録されていません' : Math.floor(hours) + '時間止まっています') + '。'
                         + 'D1 から答えている会員の残数が古い契約のままになります（顧客IDの空欄・シートの読み取り失敗を確認）。' });
      }
      var ci = lbCalcInputStatus(calc, Date.now());
      if (ci.status !== 'ok') {
        out.push({ key: 'calc_input_' + ci.status, severity: 'high', count: 1,
                   detail: '残数の計算の材料（契約・列の並び・予約・棚卸し）が D1 に' + ci.text + '。'
                         + 'この間は D1 から答えず写しで答えています（顧客の表示は安全）が、続くと D1 へ移る意味がなくなります。'
                         + '計算入力の送信のログ（[edge] 計算入力）を確認してください。' + ci.detail });
      }
    }
  } catch (e) {
    out.push({ key: 'contract_push_check_fail', severity: 'warn', count: 1, detail: 'D1 の同期の時刻を読めませんでした: ' + (e && e.message) });
  }
  return out;
}

// 待ち行列を空にする（取り扱い注意・手で呼ぶときだけ）
function lbDualWriteClearQueue() {
  _lbDwLocked(function () { _lbDwWriteQueue({}); });
  Logger.log('[dw] 待ち行列を空にしました');
}

// ------------------------------------------------------------
// 日次の点検（dailyHealthCheck から呼ばれる）
//
//   ★「14日連続で食い違い0件」を待つ代わりに、**毎日照合して食い違いを見つける。**
//     放置すると積み上がる（2026-10-08 朝、一晩で1名ズレた）。
//     設計：ops/design/06-verify-without-waiting.md ／ 07-dualwrite-3a.md 第7節
//
//   返すもの：[{ key, severity, count, detail }] — dailyHealthCheck の add() にそのまま渡す
// ------------------------------------------------------------

function lbDwDailyCheck(dryRunArg) {
  //   ★dryRun は真偽値の true のときだけ（トリガーから呼ばれるとイベントが入る：env_gas_trigger_passes_event_arg）
  var dryRun = (dryRunArg === true);
  var out = [];
  var p = PropertiesService.getScriptProperties();

  // ① 待ち行列が溜まっていないか
  //   速い道と心拍で片づくはずのものが残っている＝作り直しが失敗し続けている
  var q = _lbDwReadQueue();
  if (q === null) {
    out.push({ key: 'dualwrite_queue_broken', severity: 'high', count: 1,
               detail: '二重書きの待ち行列が壊れています（読めません）。'
                     + '新しい書き込みが積めず、D1に伝わりません。' });
    q = {};
  }
  var left = Object.keys(q).length;
  if (left) {
    var oldest = null;
    for (var k in q) if (q.hasOwnProperty(k)) {
      var t = Number(q[k].queuedAt || 0);
      if (t && (oldest == null || t < oldest)) oldest = t;
    }
    var ageH = oldest ? Math.floor((Date.now() - oldest) / 3600000) : 0;
    //   15分の心拍で片づくので、1時間以上残っていれば失敗が続いている
    out.push({
      key: 'dualwrite_queue', severity: (ageH >= 1 ? 'high' : 'warn'), count: left,
      detail: '二重書きの待ち行列に' + left + '名残っています（最も古いもの ' + ageH + '時間前）。'
            + (ageH >= 1 ? 'D1の引当が追いついていません。' : '処理中の可能性があります。')
            + (function () {
                //   ★誰が・なぜ（2026-10-14）。件数だけだと原因を探しに行く手間がかかる
                try { var l = JSON.parse(p.getProperty(LB_DW.LAST_PROP) || '{}');
                      return (l.failedWho && l.failedWho.length) ? '　直近の失敗: ' + l.failedWho.join(' / ') : ''; } catch (e) { return ''; }
              })(),
    });
  }

  // ② 溢れた／積めなかったことがないか
  //   ここが0でなければ、**その会員の変更はD1に伝わっていない**（照合で食い違いとして出る）
  //   ★累計だけを見ると、追いついた後も毎朝「至急」が出続ける（2026-10-16〜：1回の溢れが残り続けた）。
  //     毎朝の照合（下の③）が**最後まで・食い違い0・比べられない会員0**なら、それまでの溢れは
  //     D1 に追いついたと確かめられる。その時点の累計を「確かめ済み」として残し、超えた分だけ知らせる。
  //   ★確かめ済みの値が読めない・累計より大きい（数え直した等）ときは 0 とみなす＝知らせる側へ倒す
  var over = Number(p.getProperty(LB_DW.OVERFLOW_PROP) || 0);
  if (!(over >= 0)) over = 0;
  var ack = Number(p.getProperty(LB_DW.OVERFLOW_ACK_PROP) || 0);
  if (!(ack >= 0) || ack > over) ack = 0;
  var fresh = over - ack;
  var overIdx = -1;
  if (fresh > 0) {
    overIdx = out.length;
    out.push({
      key: 'dualwrite_overflow', severity: 'high', count: fresh,
      detail: '待ち行列から捨てた／積めなかった回数が新たに' + fresh + '回あります（累計' + over + '回・確かめ済み' + ack + '回）。'
            + 'その会員の変更はD1に伝わっていない可能性があります。下の照合が全員一致なら、追いついています。',
    });
  }

  // ③ D1と計算の突き合わせ（全員）
  //   ★これが本体。食い違いが1名でもあれば、読み取りをD1へ向けてはいけない。
  var v = null;
  try { v = _edgeQuotaVerify({ limit: 5, maxPages: 12 }); }
  catch (e) {
    out.push({ key: 'dualwrite_verify_fail', severity: 'high', count: 1,
               detail: '照合そのものが失敗しました: ' + (e && e.message) });
    return out;
  }

  if (!v.done) {
    out.push({ key: 'dualwrite_verify_partial', severity: 'warn', count: 1,
               detail: '照合が最後まで到達しませんでした（比べた会員 ' + v.checked + '名）。'
                     + '会員が増えたなら1回に見る人数の上限を見直す。' });
  }
  if (v.differ) {
    out.push({ key: 'dualwrite_differ', severity: 'high', count: v.differ,
               detail: 'D1と計算が食い違う会員が' + v.differ + '名います。'
                     + '二重書きが届いていないか、計算側が変わっています。読み取りをD1へ向けてはいけません。' });
  }
  if (v.skipped) {
    out.push({ key: 'dualwrite_skipped', severity: 'warn', count: v.skipped,
               detail: '比べられなかった会員が' + v.skipped + '名います（理由: '
                     + JSON.stringify(v.skippedWhy || {}) + '）。' });
  }
  if (v.overUsedPacks) {
    out.push({ key: 'dualwrite_over_packs', severity: 'high', count: v.overUsedPacks,
               detail: '買った枚数を超えて使っているチケットの会員が' + v.overUsedPacks + '名います。' });
  }
  if (v.overUsedMonths) {
    out.push({ key: 'dualwrite_over_months', severity: 'high', count: v.overUsedMonths,
               detail: '枠を超えて使っている月がある会員が' + v.overUsedMonths + '名います。' });
  }
  if (v.coverageMissing || v.staleCoverage) {
    out.push({ key: 'dualwrite_coverage', severity: 'high',
               count: Number(v.coverageMissing || 0) + Number(v.staleCoverage || 0),
               detail: '契約の覆い方が入っていない枠の行があります（比べられず '
                     + (v.coverageMissing || 0) + '件 / 表全体 ' + (v.staleCoverage || 0) + '件）。'
                     + '枠の作り直しが必要です。' });
  }
  if (v.quotaInvariantBroken) {
    out.push({ key: 'dualwrite_invariant', severity: 'high', count: v.quotaInvariantBroken,
               detail: '使った数が枠を超えている行が' + v.quotaInvariantBroken + '件あります。'
                     + '引当かトリガーの異常です。' });
  }
  if (v.orphans && (v.orphans.quotaRows || v.orphans.packRows || v.orphans.allocRows)) {
    out.push({ key: 'dualwrite_orphans', severity: 'high',
               count: v.orphans.quotaRows + v.orphans.packRows + v.orphans.allocRows,
               detail: '契約が無い会員の行がD1に残っています（枠 ' + v.orphans.quotaRows
                     + ' / チケット ' + v.orphans.packRows + ' / 引当 ' + v.orphans.allocRows + '）。' });
  }

  //   ★溢れの「確かめ済み」を進める。照合が「全員一致」（_edgeQuotaAllGood・表示と同じ条件）のときだけ。
  //     累計は照合の**前**に読んだ値を使う（照合の最中に溢れた分は確かめていない＝翌朝また知らせる）。
  //     dry（作業依頼からの点検）では書かない（点検は記録を残さない約束）
  if (fresh > 0 && _edgeQuotaAllGood(v)) {
    var note = '（照合' + v.checked + '名が全員一致＝追いついたと確かめました'
             + (dryRun ? '・dry のため記録はしていません' : '') + '）';
    if (!dryRun) { try { p.setProperty(LB_DW.OVERFLOW_ACK_PROP, String(over)); } catch (eAck) { note = '（確かめ済みの記録に失敗: ' + eAck.message + '）'; } }
    if (overIdx >= 0 && !/失敗/.test(note)) {
      out[overIdx].severity = 'info';
      out[overIdx].detail += note;
    }
  }

  return out;
}

// ===== DUALWRITE:END =====

// ===== WRITESHADOW:BEGIN =====
// ============================================================
// 設計54 S1a：予約の確定を Worker でも判定して比べる（計測だけ・write-shadow・2026-11-24）
//   ops/design/54-write-shadow-measure.md（関門① 10回で通過・決定0207 追記）
//
//   ★顧客の要求の中で増えるのは、既に毎回書いている outcome の記録（_lbLogOutcome の appendRow）の6列目だけ。
//     新しい Script Property・ロック・書き込みの回数は足さない（I83）。6列目は常に書く（CEO 承認）。
//   ★送るのは一回限りトリガー（_lbCalSyncAfterWrite）と5分ごとの同期（lbCalSyncTick）の最後だけ。新しいトリガーは作らない。
//     送るのは LB_WS_ON が 'on'・booking_metrics の保護が置かれている・押し出しの元栓が開いている、のすべてのときだけ。
//   ★顧客IDは送れたら6列目から消す。送れなくても2時間で消す（スイッチ・保護に関係なく毎回の走査で行う）。
//   ★排他は UserLock（顧客の経路は使わない鍵）。ScriptLock は使わない（I81・I82 のロックに新しい保持者を作らない）。
//   ★氏名・LINE の ID・電話・予定名・顧客が書いた文は6列目に載せない（許可した鍵だけ・1セル1,000文字以内）。
// ============================================================
var LB_WS = {
  ON_PROP: 'LB_WS_ON',                     // 'on' のときだけ送る（切替関数 lbWriteShadowSetOn/Off）
  CURSOR_PROP: 'LB_WS_CURSOR',             // 送信カーソル { row, k }（行番号とその行の1列目の epoch ミリ秒）
  ERASE_PROP: 'LB_WS_ERASE_CURSOR',        // 消去カーソル { row, k }（2時間超の顧客IDを消した所まで）
  STAT_PROP: 'LB_WS_STAT',                 // 送る側の数・印（トリガーと作業依頼と日次点検だけが書く）
  FAIL_PROP: 'LB_METRICS_WRITE_FAIL',      // booking_metrics に書けなかった数（失敗したときだけ書く）
  PROTECT_DESC: 'lb-write-shadow-v1',      // setupMetricsProtection が置いた保護の印
  PREFIX: 'ws1',
  MAX_CHARS: 1000, MAX_ID: 120, STALE_MS: 2 * 3600000,
  READ_MAX: 500, SEND_MAX: 50,
  AFTER_BUDGET_MS: 4 * 60000, TICK_BUDGET_MS: 3 * 60000, LOCK_MS: 1000,
  USER_RECHECK_MS: 6 * 3600000,
  SWEEP_BUDGET_MS: 20000,
  STAT_LOCK_MS: 500,                       // LB_WS_STAT の読み直し→合成→書き込みを囲む ScriptLock の待ち（数ミリ秒だけ持つ）
  STAT_MISS_PROP: 'LB_WS_STAT_MISS',       // 取れずに捨てた数（下限値）                  // 掃き出しの1回の上限（送る役の後・500行まで）
  //   6列目に載せてよい鍵（これ以外は載せない・検査 ③ が固定）
  KEYS: ['n', 'op', 'ok', 'code', 'at', 'cid', 'rid', 'xr', 'eb', 'et', 'tid', 's', 'e', 'ex', 'att', 'pk', 'cm', 't', 'sent', 'stale', 'too_long'],
  //   GAS の「どこで決まったか」（_lbReserveCoreImpl の _LB_WS.at）。Worker の WS_GAS_AT と同じ集合（検査で突き合わせる）
  AT: ['gate', 'bad', 'deadline', 'horizon', 'busy', 'att', 'remain', 'cap', 'b1', 'trainer', 'f1', 'consec', 'write', 'ok'],
  OPS: ['reserve', 'proxy', 'batch', 'transfer', 'change', 'autobook', 'recurring', 'other'],
  //   保護の前に「同じアカウントから見えるか」を確かめるトリガー（booking_metrics に書く・送る・点検する実行）
  WATCH_HANDLERS: ['lbCalSyncTick', 'dailyHealthCheck', 'edgeJobPoll', 'autoBookRecurringPatterns'],
  STAT_KEYS: ['lock_miss', 'write_conflict', 'write_skip', 'stale', 'cursor_reset', 'scan_more', 'too_long', 'unparsed']
};
var LB_WS_BUILD = '2026-11-24a 設計54 S1a';

// ---- 6列目の材料を作る（顧客の要求の中・_lbReserveCore から）----------------------------
//   ★Script Property を読まない・書かない。例外を外へ出さない（呼び出し元も try で包む）。
//   ★code の許可値は LB_WP_CODES（LineBooking.js）の1か所だけ。外は OTHER
function _lbWsOpOf(channel, body) {
  if (body && body.autoBookCap != null) return 'autobook';
  var c = String(channel || '');
  if (c === 'change') return 'change';
  if (c === 'transfer') return 'transfer';
  var a = (typeof _LB_WP !== 'undefined' && _LB_WP && _LB_WP.op) ? String(_LB_WP.op) : '';
  if (a === 'makeReservationLine') return 'reserve';
  if (a === 'makeReservationLineProxy') return 'proxy';
  if (a === 'makeBatchReservation' || a === 'makeBatchReservationProxy') return 'batch';
  if (a === 'makeTransferReservation') return 'transfer';
  return 'other';
}
function _lbWsId(v) { var s = String(v == null ? '' : v); return (s && s.length <= LB_WS.MAX_ID) ? s : ''; }
function _lbWsFacts(custInfo, body, channel, r) {
  try {
    if (String(channel || '') === 'perf_test') return null;
    var w = (typeof _LB_WS !== 'undefined' && _LB_WS) ? _LB_WS : null;
    if (!w) return null;
    var ok = !!(r && r.success === true);
    var code = ok ? '' : String((r && r.code) || '');
    if (code && !(typeof LB_WP_CODES !== 'undefined' && LB_WP_CODES[code])) code = 'OTHER';
    var s = body && body.startISO ? new Date(body.startISO).getTime() : NaN;
    var o = {
      n: String(Utilities.getUuid()).replace(/-/g, '').slice(0, 8).toLowerCase(),
      op: _lbWsOpOf(channel, body),
      ok: ok ? 1 : 0,
      code: code,
      at: (LB_WS.AT.indexOf(w.at) >= 0) ? w.at : 'gate',
      cid: /^C\d{6,20}$/.test(String((custInfo && custInfo.customerId) || '')) ? String(custInfo.customerId) : '',
      tid: _lbWsId(body && body.trainerId).slice(0, 40),
      s: isFinite(s) ? s : null,
      e: (typeof w.e === 'number' && isFinite(w.e)) ? w.e : null,
      ex: (typeof w.ex === 'number' && isFinite(w.ex)) ? w.ex : null,
      att: (body && Number(body.attendeeCount) === 2) ? 2 : 1,
      pk: (w.pk === 'pair' || w.pk === 'normal') ? w.pk : '',
      cm: String(w.cm || '').slice(0, 8),
      t: Date.now()
    };
    if (ok) { o.rid = _lbWsId(r.reservationId); o.eb = _lbWsId(r.calendarEventId); o.et = _lbWsId(r.trainerEventId); }
    if (body && body.wsOldRid) o.xr = _lbWsId(body.wsOldRid);
    var str = LB_WS.PREFIX + JSON.stringify(o);
    if (str.length > LB_WS.MAX_CHARS) str = LB_WS.PREFIX + JSON.stringify({ n: o.n, op: o.op, ok: o.ok, t: o.t, too_long: 1 });
    return str;
  } catch (e) { return null; }
}

// ---- booking_metrics に書けなかった事実を数える（失敗したときだけ・I83）---------------------
//   ★ロックを取らずに足す（同時の2件で1件落ちうる下限値。判定は「0より大きいか」だけ）。例外の文は残さない
function _lbMetricsWriteFailNote(e, kind) {
  var p = PropertiesService.getScriptProperties();
  var o = null;
  try { o = JSON.parse(p.getProperty(LB_WS.FAIL_PROP) || 'null'); } catch (e1) { o = null; }
  if (!o || typeof o !== 'object') o = { n: 0 };
  o.n = (Number(o.n) || 0) + 1;
  o.last = Date.now();
  o.type = (typeof _lbErrType === 'function') ? _lbErrType(e) : 'Error';
  o.kind = (kind === 'rewrite') ? 'rewrite' : 'append';
  p.setProperty(LB_WS.FAIL_PROP, JSON.stringify(o));
}

// ---- スイッチ（画面で Script Property を足さない・決定0192）-----------------------------------
function lbWriteShadowSetOn() { PropertiesService.getScriptProperties().setProperty(LB_WS.ON_PROP, 'on'); Logger.log('LB_WS_ON=on'); return 'on'; }
function lbWriteShadowSetOff() { PropertiesService.getScriptProperties().deleteProperty(LB_WS.ON_PROP); Logger.log('LB_WS_ON を外しました'); return 'off'; }
function _lbWsOn() { try { return PropertiesService.getScriptProperties().getProperty(LB_WS.ON_PROP) === 'on'; } catch (e) { return false; } }

// ---- 送る側の数と印（LB_WS_STAT）-----------------------------------------------------------
function _lbWsDay(ms) { return Utilities.formatDate(new Date(ms), SETTINGS.TIMEZONE, 'yyyy-MM-dd'); }
//   ★保存している状態（LB_WS_STAT）を読む関数はこれ1つ（関門② 再審6回目）。全フィールドを型・整数・範囲・組み合わせで確かめ、
//     不正なものは安全側の初期値に戻す（sweep は needed=true・row=2・from2=false・nextAt=0）。戻した数は o._resets に返す
//     last：booking_metrics の最終行（分からなければ省略＝行番号は 2〜1e9 で確かめる）
function _lbWsIsInt(v, lo, hi) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= lo && v <= hi; }
function _lbWsStatRead(last) {
  var raw = null;
  try { raw = JSON.parse(PropertiesService.getScriptProperties().getProperty(LB_WS.STAT_PROP) || 'null'); } catch (e) { raw = '__broken__'; }
  return _lbWsStatClean(raw, last, Date.now());
}
function _lbWsStatClean(raw, last, nowMs) {
  var o = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  var out = { days: {}, unsent: {}, _resets: (raw === '__broken__' || (raw != null && o !== raw)) ? 1 : 0 };
  var L = _lbWsIsInt(last, 1, 1e9) ? last : 1e9;
  var tMax = nowMs + 86400000;
  function keepCounts(src) {
    var c = {};
    if (src && typeof src === 'object' && !Array.isArray(src)) for (var i = 0; i < LB_WS.STAT_KEYS.length; i++) { var k = LB_WS.STAT_KEYS[i]; if (_lbWsIsInt(src[k], 0, 1e9)) c[k] = src[k]; }
    return c;
  }
  if (o.days && typeof o.days === 'object' && !Array.isArray(o.days)) {
    for (var d in o.days) if (/^\d{4}-\d{2}-\d{2}$/.test(d)) out.days[d] = keepCounts(o.days[d]);
  }
  out.unsent = keepCounts(o.unsent);
  var times = ['mismatchAt', 'resetAt', 'fullScanAt', 'blockedAt', 'protectedAt', 'unprotectedAt'];
  for (var t = 0; t < times.length; t++) if (o[times[t]] != null) { if (_lbWsIsInt(o[times[t]], 1, tMax)) out[times[t]] = o[times[t]]; else out._resets++; }
  if (o.userSame && typeof o.userSame === 'object' && ['same', 'mismatch', 'unknown'].indexOf(o.userSame.v) >= 0 && _lbWsIsInt(o.userSame.at, 1, tMax)) out.userSame = { v: o.userSame.v, at: o.userSame.at };
  if (o.sendResetWhy && typeof o.sendResetWhy === 'object' && ['broken', 'range', 'moved'].indexOf(o.sendResetWhy.why) >= 0) out.sendResetWhy = { why: o.sendResetWhy.why, at: _lbWsIsInt(o.sendResetWhy.at, 1, tMax) ? o.sendResetWhy.at : nowMs };
  out.lockStreak = _lbWsIsInt(o.lockStreak, 0, 1e6) ? o.lockStreak : 0;
  if (o.phaseFail && typeof o.phaseFail === 'object') {
    out.phaseFail = {};
    for (var ph in o.phaseFail) if (['erase', 'send', 'sweep'].indexOf(ph) >= 0 && o.phaseFail[ph] && _lbWsIsInt(o.phaseFail[ph].n, 0, 1e9)) {
      out.phaseFail[ph] = { n: o.phaseFail[ph].n, type: /^[A-Za-z]{1,40}$/.test(String(o.phaseFail[ph].type || '')) ? o.phaseFail[ph].type : 'Error', at: _lbWsIsInt(o.phaseFail[ph].at, 1, tMax) ? o.phaseFail[ph].at : nowMs };
    }
  }
  //   連続失敗の回数：同じ行で1〜2回まで（3回目は飛ばして消える）
  var ef = o.eraseFail;
  if (ef != null) {
    if (ef && typeof ef === 'object' && _lbWsIsInt(ef.row, 2, L) && typeof ef.k === 'string' && ef.k.length <= 200 && _lbWsIsInt(ef.n, 1, 2) && _lbWsIsInt(ef.first, 1, tMax)) out.eraseFail = { row: ef.row, k: ef.k, n: ef.n, first: ef.first };
    else { out.eraseFail = null; out._resets++; }
  } else out.eraseFail = null;
  //   掃き出し：needed=false ならそのまま（下りている）。needed=true は全フィールドを確かめ、だめなら安全側（一周を最初から・from2 なし）
  var sw = o.sweep;
  if (sw != null) {
    var skips = (sw && _lbWsIsInt(sw.skips, 0, 1e9)) ? sw.skips : 1;
    if (sw && typeof sw === 'object' && sw.needed === false) out.sweep = { needed: false, skips: skips, laps: _lbWsIsInt(sw.laps, 0, 1e9) ? sw.laps : 0, doneAt: _lbWsIsInt(sw.doneAt, 1, tMax) ? sw.doneAt : 0 };
    else if (sw && typeof sw === 'object' && sw.needed === true && _lbWsIsInt(sw.row, 2, L) && _lbWsIsInt(sw.found, 0, 1e9) && _lbWsIsInt(sw.laps, 0, 1e9)
             && _lbWsIsInt(sw.first, 1, tMax) && typeof sw.from2 === 'boolean' && (sw.nextAt == null || _lbWsIsInt(sw.nextAt, 0, nowMs + 3600000))
             && !(sw.from2 === false && sw.found > 0 && sw.row === 2)) {
      out.sweep = { needed: true, skips: skips, first: sw.first, row: sw.row, found: sw.found, laps: sw.laps, from2: sw.from2, nextAt: sw.nextAt || 0 };
    } else {
      out.sweep = { needed: true, skips: skips, first: nowMs, row: 2, found: 0, laps: (sw && _lbWsIsInt(sw.laps, 0, 1e9)) ? sw.laps : 0, from2: false, nextAt: 0 };
      out._resets++;
    }
  }
  return out;
}
function _lbWsStatWrite(o) {
  delete o._resets;
  //   日の数は直近3日だけ残す（値の天井 9KB に当たらない）
  var days = Object.keys(o.days || {}).sort();
  while (days.length > 3) delete o.days[days.shift()];
  PropertiesService.getScriptProperties().setProperty(LB_WS.STAT_PROP, JSON.stringify(o));
}
function _lbWsStatBump(o, key, n, nowMs) {
  if (LB_WS.STAT_KEYS.indexOf(key) < 0 || !(n > 0)) return;
  o.days = o.days || {};
  var d = _lbWsDay(nowMs);
  o.days[d] = o.days[d] || {};
  o.days[d][key] = (Number(o.days[d][key]) || 0) + n;
  o.unsent = o.unsent || {};
  o.unsent[key] = (Number(o.unsent[key]) || 0) + n;
}
//   UserLock の中で読んで書く（トリガー・作業依頼・日次点検から）。取れなければ書かない
function _lbWsStatEdit(fn) {
  //   ★LB_WS_STAT の書き込みは「書く直前に読み直して、変えたい所だけ変えて書く」を ScriptLock で数ミリ秒だけ囲む（関門② 再審7回目）。
  //     UserLock だと別のアカウントのトリガーと排他にならず後勝ちで巻き戻る。tryLock は500ms・取れなければ変更を捨てて数える（下限値）
  var lock = null;
  try { lock = LockService.getScriptLock(); } catch (e) { lock = null; }
  var got = false;
  try { got = !!(lock && lock.tryLock(LB_WS.STAT_LOCK_MS)); } catch (e2) { got = false; }
  if (!got) { _lbWsStatMissNote(); return false; }
  try { var o = _lbWsStatRead(); fn(o); _lbWsStatWrite(o); return true; }
  catch (e3) { return false; }
  finally { try { lock.releaseLock(); } catch (e4) {} }
}
//   ScriptLock が取れずに捨てた変更の数（ロックを取らずに足す・下限値）
function _lbWsStatMissNote() {
  try {
    var p = PropertiesService.getScriptProperties();
    var n = Number(p.getProperty(LB_WS.STAT_MISS_PROP) || 0);
    p.setProperty(LB_WS.STAT_MISS_PROP, String((isFinite(n) && n >= 0 ? Math.floor(n) : 0) + 1));
  } catch (e) {}
}

// ---- 6列目の読み書き -------------------------------------------------------------------
function _lbWsParse(cell) {
  var s = String(cell == null ? '' : cell);
  if (s.indexOf(LB_WS.PREFIX) !== 0) return null;
  try { var o = JSON.parse(s.slice(LB_WS.PREFIX.length)); return (o && typeof o === 'object' && typeof o.n === 'string') ? o : false; }
  catch (e) { return false; }
}
function _lbWsStrip(o, mark) {
  var out = {};
  for (var i = 0; i < LB_WS.KEYS.length; i++) {
    var k = LB_WS.KEYS[i];
    if (k === 'cid') continue;   // ★顧客IDを消す
    if (o[k] != null && o[k] !== '') out[k] = o[k];
  }
  out[mark] = 1;
  return LB_WS.PREFIX + JSON.stringify(out);
}
function _lbWsSame5(a, b) {
  for (var i = 0; i < 5; i++) {
    var x = a[i], y = b[i];
    var xs = (x instanceof Date) ? 'd' + x.getTime() : String(x == null ? '' : x);
    var ys = (y instanceof Date) ? 'd' + y.getTime() : String(y == null ? '' : y);
    if (xs !== ys) return false;
  }
  return true;
}
//   ★シートには「比べてから書く」を1回で行う手段が無い：書く前に行（1〜6列目）を取り直して照合し、書いた後にも照合する。
//     違えば直さない（'skip'＝書かなかった／'conflict'＝書いた後に確かめられない）
function _lbWsRewrite(sh, row, expect, n, str) {
  var v = sh.getRange(row, 1, 1, 6).getValues()[0];
  var cur = _lbWsParse(v[5]);
  if (!_lbWsSame5(v, expect) || !cur || cur.n !== n) return 'skip';
  try { sh.getRange(row, 6).setValue(str); }
  catch (eW) { try { _lbMetricsWriteFailNote(eW, 'rewrite'); } catch (eN) {} return 'conflict'; }
  var v2 = sh.getRange(row, 1, 1, 6).getValues()[0];
  if (!_lbWsSame5(v2, expect) || String(v2[5]) !== str) return 'conflict';
  return 'ok';
}

// ---- 保護 -------------------------------------------------------------------------------
function _lbWsProtectionOf(sh) {
  var ps = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET) || [];
  for (var i = 0; i < ps.length; i++) if (String(ps[i].getDescription() || '') === LB_WS.PROTECT_DESC) return ps[i];
  return null;
}
//   { present, ok, editors, warning, domain }。ok＝保護があり・警告だけでない・ドメインの編集が無い・編集者が2人以下（持ち主＋置いた人）
function _lbWsProtState(sh) {
  var pr = _lbWsProtectionOf(sh);
  if (!pr) return { present: false, ok: false };
  var eds = 0, warn = true, dom = true;
  try { eds = (pr.getEditors() || []).length; } catch (e1) { eds = 99; }
  try { warn = !!pr.isWarningOnly(); } catch (e2) { warn = true; }
  try { dom = !!pr.canDomainEdit(); } catch (e3) { dom = true; }
  return { present: true, ok: (!warn && !dom && eds <= 2), editors: eds, warning: warn, domain: dom };
}
//   保護の前に確かめられる範囲（設計54 §3-1-e の1・2）。メールで比べる案は権限が要るので採らない
function _lbWsPrecheckCore(nowMs) {
  var st = _lbWsStatRead();
  var u = st.userSame || null;
  var item1 = (u && u.v === 'same' && nowMs - Number(u.at || 0) <= 48 * 3600000) ? true
            : (u && u.v === 'mismatch') ? false : null;
  var visible = {};
  try {
    var ts = ScriptApp.getProjectTriggers();
    for (var i = 0; i < LB_WS.WATCH_HANDLERS.length; i++) visible[LB_WS.WATCH_HANDLERS[i]] = false;
    for (var j = 0; j < ts.length; j++) { var h = ts[j].getHandlerFunction(); if (h in visible) visible[h] = true; }
  } catch (e) { visible = null; }
  var item2 = null;
  if (visible) { item2 = true; for (var k in visible) if (!visible[k]) item2 = false; }
  return { ok: item1 === true && item2 === true, item1: item1, item2: item2, visible: visible };
}
//   保護を置く（冪等）。確かめられる範囲が通ったときだけ。作業依頼から1回呼ぶ
function setupMetricsProtection() {
  var now = Date.now();
  var pre = _lbWsPrecheckCore(now);
  if (!pre.ok) {
    _lbWsStatEdit(function (o) { o.blockedAt = now; });
    Logger.log('[ws] 保護を置きません（確かめられない）: item1=' + pre.item1 + ' item2=' + pre.item2);
    return { ok: false, why: 'precheck', item1: pre.item1, item2: pre.item2 };
  }
  var sh = _lbMetricsSheet();
  var st = _lbWsProtState(sh);
  if (st.ok) { _lbWsStatEdit(function (o) { o.protectedAt = o.protectedAt || now; delete o.blockedAt; }); return { ok: true, already: true }; }
  var pr = _lbWsProtectionOf(sh) || sh.protect().setDescription(LB_WS.PROTECT_DESC);
  pr.setWarningOnly(false);
  //   ★Session.getEffectiveUser は userinfo.email の権限が要る（appsscript.json に無い・2026-11-27 作業依頼で失敗）。権限は足さない。
  //     置いた人（＝実行者）と持ち主は removeEditors で外れないので、取れないときは足さずに進む（結果は _lbWsProtState で確かめる）
  try { pr.addEditor(Session.getEffectiveUser()); } catch (eMe) {}
  pr.removeEditors(pr.getEditors());   // 置いた人と持ち主は外れない
  if (pr.canDomainEdit()) pr.setDomainEdit(false);
  //   ★実行者が自分で書けるかを確かめる（canEdit は今の実行者を見る・権限を足さない）。既にあった印つきの保護を別の人が置いていた場合、
  //     removeEditors で実行者が外れうる（外れないのは置いた人と持ち主だけ・関門② 2026-12-04）。書けなければ置いた保護を外して元に戻す
  var selfOk = false;
  try { selfOk = pr.canEdit() === true; } catch (eCe) { selfOk = false; }
  if (!selfOk) {
    try { pr.remove(); } catch (eRm) {}
    _lbWsStatEdit(function (o) { o.blockedAt = now; });
    return { ok: false, why: 'self_not_editor' };
  }
  var after = _lbWsProtState(sh);
  //   保護の形が整ったときだけ protectedAt（整わなければ blockedAt＝点検の metrics_protect_blocked。送る側は prot.ok を直接見るので送らない）
  if (after.ok) _lbWsStatEdit(function (o) { o.protectedAt = now; delete o.blockedAt; });
  else _lbWsStatEdit(function (o) { o.blockedAt = now; });
  return { ok: after.ok, editors: after.editors };
}
//   自分が置いた印つきの保護だけを外す（元に戻すだけ・日次点検が metrics_write_fail のときに呼ぶ）
function _lbWsUnprotect() {
  var sh = _lbMetricsSheet();
  var pr = _lbWsProtectionOf(sh);
  if (pr) pr.remove();
  var now = Date.now();
  _lbWsStatEdit(function (o) { o.unprotectedAt = now; });
  return !!pr;
}
//   保護が「置かれているはず」か（一度置いて、その後に自分で外していない）
function _lbWsProtectExpected(st) {
  return !!(st && st.protectedAt && (!st.unprotectedAt || Number(st.unprotectedAt) < Number(st.protectedAt)));
}

// ---- 送る側（一回限りトリガー・5分ごとの同期の最後）--------------------------------------
function _lbWsNoteUser(nowMs) {
  var st = _lbWsStatRead();
  if (st.userSame && nowMs - Number(st.userSame.at || 0) < LB_WS.USER_RECHECK_MS) return;
  var v = 'unknown';
  try { v = (typeof _lbCalSlotsSameUser === 'function') ? _lbCalSlotsSameUser() : 'unknown'; } catch (e) { v = 'unknown'; }
  _lbWsStatEdit(function (o) { o.userSame = { v: (v === 'same' || v === 'mismatch') ? v : 'unknown', at: nowMs }; });
}
function _lbWsTick(who, startedAt) {
  try {
    var budget = (who === 'AFTER') ? LB_WS.AFTER_BUDGET_MS : LB_WS.TICK_BUDGET_MS;
    if (Date.now() - startedAt >= budget) return 'no_time';
    if (who === 'AFTER') _lbWsNoteUser(Date.now());   // Web アプリの実行者＝同期のトリガーの作成者か（設計42 の印・保護の前の確認の1）
    var lock = LockService.getUserLock();
    var got = false;
    try { got = lock.tryLock(LB_WS.LOCK_MS); } catch (eL) { got = false; }
    if (!got) {
      //   ★取れなければ何もしない。次の一回限りトリガーか5分ごとの同期が続きから読む（カーソルは進んでいない）
      _lbWsStatEdit(function (o) { _lbWsStatBump(o, 'lock_miss', 1, Date.now()); });
      return 'lock_miss';
    }
    try { return _lbWsRun(who, startedAt, budget); }
    finally { try { lock.releaseLock(); } catch (eR) {} }
  } catch (e) { return 'error'; }
}

function _lbWsCellKey(v) { var ms = _lbWsCellMs(v); return (ms == null) ? 's:' + String(v == null ? '' : v) : 'm' + ms; }
function _lbWsCursorRead(p, prop, sh, last) {
  var raw = p.getProperty(prop);
  var R0 = (raw == null) ? null : String(raw);
  if (raw == null || raw === '') return { state: 'none', row: 1, raw: R0 };
  var cur = null;
  try { cur = JSON.parse(raw); } catch (e) { return { state: 'broken', row: 1, raw: R0 }; }
  if (!cur || typeof cur !== 'object' || !_lbWsIsInt(cur.row, -1e12, 1e12)) return { state: 'broken', row: 1, raw: R0 };
  if (cur.row < 1 || cur.row > last) return { state: 'range', row: 1, raw: R0 };
  if (cur.row === 1) return { state: 'ok', row: 1, raw: R0 };
  if (typeof cur.k !== 'string') return { state: 'broken', row: 1, raw: R0 };
  if (_lbWsCellKey(sh.getRange(cur.row, 1).getValue()) !== cur.k) return { state: 'moved', row: 1, raw: R0 };
  return { state: 'ok', row: cur.row, raw: R0 };
}
//   カーソルを保存する予定を作る（シートの読みはここ＝ロックの外）。実際に書くのは _lbWsCommit（前進のみ・リセットは読んだときから変わっていなければ）
function _lbWsCursorPlan(plans, prop, sh, row, readState) {
  plans[prop] = { row: row, k: row >= 2 ? _lbWsCellKey(sh.getRange(row, 1).getValue()) : '', reset: readState.state !== 'ok', raw: readState.raw };
}
//   本体（UserLock の中）。返り値は固定の語
//   ★3つの段に分け、それぞれ独立の try/catch（関門② 再審6回目）：①消去 ②送信 ③掃き出し。どの段が例外でも他の段は必ず走る。
//     段ごとの例外は LB_WS_STAT.phaseFail に型名と回数だけ残す。状態は _lbWsStatRead（全フィールドを確かめる1つの関数）で読む
//   ①消去カーソル LB_WS_ERASE_CURSOR：前へ読み、2時間超の行は顧客IDを消し（照合つき）、最初の「2時間未満で顧客IDの残る行」で止まって保存。
//     同じ行で照合が3回続けて失敗したら飛ばし、掃き出しを立てる（行は覚えない）
//   ②送信カーソル LB_WS_CURSOR：無い・壊れた・範囲の外・行が動いた → 消去カーソルの位置から再出発（none 以外の回は送らない）
//   ③掃き出し：送る役の後・1回20秒かつ500行・2行目から一周（from2）して残り0なら下ろす・残った周の後は1時間あける
function _lbWsRun(who, startedAt, budget) {
  var sh = _lbSheet(LB_METRICS_SHEET);
  if (!sh) return 'no_sheet';
  var last = sh.getLastRow();
  if (last < 2) return 'empty';
  var p = PropertiesService.getScriptProperties();
  var nowMs = Date.now();
  var baseRaw = p.getProperty(LB_WS.STAT_PROP);   // ★読んだときの生の値（書く直前に読み直した生の値と同じなら、他の実行は書いていない）
  var st = _lbWsStatRead(last);
  var base = JSON.parse(JSON.stringify(st));
  base._raw = (baseRaw == null) ? null : String(baseRaw);   // ★読んだときの状態（書く直前に読み直したものと比べて、他の実行が変えた所を巻き戻さない）
  var plans = {};
  var counts = {};
  function bump(k, n) { counts[k] = (counts[k] || 0) + (n || 1); }
  if (st._resets) bump('cursor_reset', st._resets);
  function timeLeft() { return Date.now() - startedAt < budget; }
  function phaseFail(ph, e) {
    st.phaseFail = st.phaseFail || {};
    var f = st.phaseFail[ph] || { n: 0 };
    st.phaseFail[ph] = { n: (Number(f.n) || 0) + 1, type: _lbErrType(e), at: nowMs };
  }
  var statOut = null;   // 報告できた数（null＝報告していない）
  var res = 'erased';
  var ec = { state: 'none', row: 1 }, eRow = 1;

  // ---- ① 消す役 ----
  try {
    ec = _lbWsCursorRead(p, LB_WS.ERASE_PROP, sh, last);
    if (ec.state !== 'ok') { st.resetAt = nowMs; if (ec.state !== 'none') { bump('cursor_reset'); st.mismatchAt = nowMs; } }
    eRow = ec.row;
    var eStop = '';
    var efPrev = (ec.state === 'ok') ? st.eraseFail : null;
    st.eraseFail = null;
    var eEnd = Math.min(last, eRow + LB_WS.READ_MAX);
    if (eRow < last) {
      var eBase = eRow;
      var ev = sh.getRange(eBase + 1, 1, eEnd - eBase, 6).getValues();
      for (var i = 0; i < ev.length; i++) {
        if (!timeLeft()) { eStop = 'time'; break; }
        var row = eBase + 1 + i, o = _lbWsParse(ev[i][5]);
        if (o === false) { bump('unparsed'); eRow = row; efPrev = null; continue; }
        if (o === null || !o.cid) { eRow = row; efPrev = null; continue; }
        if (o.too_long === 1) bump('too_long');
        var age = nowMs - Number(o.t || 0);
        if (Number(o.t) > 0 && age <= LB_WS.STALE_MS) { eStop = 'fresh'; break; }
        var rw = _lbWsRewrite(sh, row, ev[i], o.n, _lbWsStrip(o, 'stale'));
        if (rw !== 'ok') {
          bump(rw === 'skip' ? 'write_skip' : 'write_conflict');
          var fk = _lbWsCellKey(ev[i][0]);
          var ef = (efPrev && efPrev.row === row && efPrev.k === fk) ? { row: row, k: fk, n: efPrev.n, first: efPrev.first } : { row: row, k: fk, n: 0, first: nowMs };
          ef.n = (Number(ef.n) || 0) + 1;
          if (ef.n >= 3) {
            var sw0 = st.sweep || {};
            st.sweep = sw0.needed ? Object.assign({}, sw0, { skips: (Number(sw0.skips) || 0) + 1 })
                                  : { needed: true, skips: (Number(sw0.skips) || 0) + 1, first: nowMs, row: 2, found: 0, laps: 0, from2: true, nextAt: 0 };
            eRow = row; efPrev = null; continue;
          }
          st.eraseFail = ef; eStop = 'verify'; break;
        }
        bump('stale'); eRow = row; efPrev = null;
      }
      if (!eStop && eEnd < last) { eStop = 'more'; bump('scan_more'); }
    }
    if (eRow !== ec.row || ec.state !== 'ok') _lbWsCursorPlan(plans, LB_WS.ERASE_PROP, sh, eRow, ec);
    if (eStop === '' || eStop === 'fresh') st.fullScanAt = nowMs;
  } catch (eE) { if (eE && eE.lbLeaseLost) throw eE; phaseFail('erase', eE); }   // ★将来、借りる印の中で呼ぶときのため（I-H21）

  // ---- ② 送る役 ----
  try {
    var prot = _lbWsProtState(sh);
    var sendOk = _lbWsOn() && prot.ok && _edgeEnabled();
    if (sendOk) {
      var sc = _lbWsCursorRead(p, LB_WS.CURSOR_PROP, sh, last);
      var sRow = sc.row;
      if (sc.state !== 'ok') {
        sRow = eRow;
        if (sc.state !== 'none') { bump('cursor_reset'); st.mismatchAt = nowMs; st.sendResetWhy = { why: sc.state, at: nowMs }; _lbWsCursorPlan(plans, LB_WS.CURSOR_PROP, sh, sRow, sc); sendOk = false; }
      }
      if (sendOk) {
        if (sRow < eRow) sRow = eRow;
        var plan = [], toSend = [];
        var sEnd = Math.min(last, sRow + LB_WS.READ_MAX);
        var sv = sRow < last ? sh.getRange(sRow + 1, 1, sEnd - sRow, 6).getValues() : [];
        for (var j = 0; j < sv.length; j++) {
          var r2 = sRow + 1 + j, o2 = _lbWsParse(sv[j][5]);
          if (o2 === null || o2 === false || o2.sent === 1 || o2.stale === 1 || !o2.cid) { plan.push({ row: r2, act: 'done' }); continue; }
          if (toSend.length >= LB_WS.SEND_MAX || !timeLeft()) break;
          var item = {};
          for (var k = 0; k < LB_WS.KEYS.length; k++) { var kk = LB_WS.KEYS[k]; if (o2[kk] != null && o2[kk] !== '') item[kk] = o2[kk]; }
          toSend.push(item);
          plan.push({ row: r2, act: 'send', v: sv[j], o: o2 });
        }
        var acked = {};
        var so = _lbWsStatOut(st, counts);
        if (toSend.length || Object.keys(so).length) {
          var pr = _lbWsPost({ items: toSend, drain: who, build: LB_WS_BUILD, stat: so });
          if (pr && pr.ok) { for (var a = 0; a < pr.acked.length; a++) acked[String(pr.acked[a])] = true; statOut = so; }   // 報告した数（書くときに引く）
        }
        var adv = sRow, stopped = false;
        for (var q = 0; q < plan.length; q++) {
          var pl = plan[q], done = (pl.act === 'done');
          if (!done && acked[pl.o.n]) {
            if (!timeLeft()) { stopped = true; break; }
            var rw2 = _lbWsRewrite(sh, pl.row, pl.v, pl.o.n, _lbWsStrip(pl.o, 'sent'));
            if (rw2 === 'ok') done = true; else bump(rw2 === 'skip' ? 'write_skip' : 'write_conflict');
          }
          if (!done) stopped = true;
          if (stopped) break;
          adv = pl.row;
        }
        if (adv !== sc.row || sc.state !== 'ok') _lbWsCursorPlan(plans, LB_WS.CURSOR_PROP, sh, adv, sc);
        res = stopped ? 'partial' : 'done';
      }
    }
  } catch (eS) { if (eS && eS.lbLeaseLost) throw eS; phaseFail('send', eS); }   // ★将来、借りる印の中で呼ぶときのため（I-H21）

  // ---- ③ 掃き出し ----
  try {
    var sw = st.sweep;
    if (sw && sw.needed && timeLeft() && !(Number(sw.nextAt) > nowMs)) {
      var swT0 = Date.now();
      if (!_lbWsIsInt(sw.row, 2, last)) { sw.row = 2; sw.found = 0; sw.from2 = false; bump('cursor_reset'); }
      var sFrom = sw.row;
      var sTo = Math.min(last, sFrom + LB_WS.READ_MAX - 1), sAt = sFrom;
      var swv = sh.getRange(sFrom, 1, sTo - sFrom + 1, 6).getValues();
      for (var w2 = 0; w2 < swv.length; w2++) {
        if (!timeLeft() || Date.now() - swT0 >= LB_WS.SWEEP_BUDGET_MS) break;
        var o3 = _lbWsParse(swv[w2][5]);
        sAt = sFrom + w2 + 1;
        if (!o3 || !o3.cid || !(nowMs - Number(o3.t || 0) > LB_WS.STALE_MS)) continue;
        var rw3 = _lbWsRewrite(sh, sFrom + w2, swv[w2], o3.n, _lbWsStrip(o3, 'stale'));
        if (rw3 === 'ok') bump('stale'); else { sw.found = (Number(sw.found) || 0) + 1; bump(rw3 === 'skip' ? 'write_skip' : 'write_conflict'); }
      }
      sw.row = sAt;
      if (sAt > last) {
        if (sw.from2 === true && !(Number(sw.found) > 0)) sw = { needed: false, skips: sw.skips, laps: sw.laps, doneAt: nowMs };
        else {
          if (sw.from2 === true) { sw.laps = (Number(sw.laps) || 0) + 1; sw.nextAt = nowMs + 3600000; }
          sw.row = 2; sw.found = 0; sw.from2 = true;
        }
      }
      st.sweep = sw;
    }
  } catch (eW) { if (eW && eW.lbLeaseLost) throw eW; phaseFail('sweep', eW); }   // ★将来、借りる印の中で呼ぶときのため（I-H21）

  _lbWsCommit(base, st, counts, statOut, plans, last);
  return res;
}
//   まだ Worker に報告していない数（前回までの残り＋今回）
function _lbWsStatOut(st, counts) {
  var out = {}, un = st.unsent || {};
  for (var i = 0; i < LB_WS.STAT_KEYS.length; i++) {
    var k = LB_WS.STAT_KEYS[i];
    var n = (Number(un[k]) || 0) + (Number(counts[k]) || 0);
    if (n > 0) out[k] = n;
  }
  return out;
}
//   数を LB_WS_STAT に書く（UserLock は呼び出し元が持っている＝直接書く）。statOut が null なら報告済み＝unsent を空に
//   ★書く直前に読み直し、今回の差分だけを足して書く（ScriptLock は getProperty→検証→合成→setProperty の数ミリ秒だけ・tryLock 500ms）。
//     顧客の書き込み（_lbTakeWriteLock・I81 は10秒待つ）を待たせるのはこの数ミリ秒だけ。取れなければ差分を捨てて数える（下限値）
//     ・数：足す（報告できた数は引く）  ・時刻の印：大きい方  ・sweep・eraseFail：読んだときから他の実行が変えていなければ自分の値、
//       変えていれば sweep は「立てる」を優先（どちらかが立てたら立つ）・eraseFail は相手の値  ・カーソル：前進のみ（大きい方）。
//       自分がリセットしたカーソルは、読んだときから変わっていなければ書く
function _lbWsCommit(base, st, counts, reported, plans, last) {
  var lock = null;
  try { lock = LockService.getScriptLock(); } catch (e) { lock = null; }
  var got = false;
  try { got = !!(lock && lock.tryLock(LB_WS.STAT_LOCK_MS)); } catch (e2) { got = false; }
  if (!got) { _lbWsStatMissNote(); return false; }
  try {
    var p = PropertiesService.getScriptProperties();
    var nowMs = Date.now();
    var curRaw = p.getProperty(LB_WS.STAT_PROP);
    var untouched = (base && '_raw' in base) && String(curRaw == null ? '' : curRaw) === String(base._raw == null ? '' : base._raw);
    var cur = _lbWsStatRead(last);
    //   ★他の実行が書いていなければ自分の値をそのまま（検証で入れた初期値の時刻の違いを「相手が変えた」と取り違えない）
    var same = function (a, b) { return untouched || JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b); };
    //   数
    var d = _lbWsDay(nowMs);
    cur.days = cur.days || {};
    for (var k in counts) {
      if (LB_WS.STAT_KEYS.indexOf(k) < 0) continue;
      cur.days[d] = cur.days[d] || {};
      cur.days[d][k] = (Number(cur.days[d][k]) || 0) + counts[k];
    }
    cur.unsent = cur.unsent || {};
    for (var i = 0; i < LB_WS.STAT_KEYS.length; i++) {
      var kk = LB_WS.STAT_KEYS[i];
      var v = (Number(cur.unsent[kk]) || 0) + (Number(counts[kk]) || 0) - (reported ? (Number(reported[kk]) || 0) : 0);
      if (v > 0) cur.unsent[kk] = v; else delete cur.unsent[kk];
    }
    //   時刻の印：大きい方
    var times = ['mismatchAt', 'resetAt', 'fullScanAt'];
    for (var t = 0; t < times.length; t++) if (Number(st[times[t]]) > (Number(cur[times[t]]) || 0)) cur[times[t]] = st[times[t]];
    if (st.sendResetWhy && (!cur.sendResetWhy || st.sendResetWhy.at > cur.sendResetWhy.at)) cur.sendResetWhy = st.sendResetWhy;
    //   段の例外：今回ふえた分だけ足す
    if (st.phaseFail) {
      cur.phaseFail = cur.phaseFail || {};
      for (var ph in st.phaseFail) {
        var dn = (Number(st.phaseFail[ph].n) || 0) - ((base.phaseFail && base.phaseFail[ph]) ? Number(base.phaseFail[ph].n) || 0 : 0);
        if (dn > 0) cur.phaseFail[ph] = { n: ((cur.phaseFail[ph] && Number(cur.phaseFail[ph].n)) || 0) + dn, type: st.phaseFail[ph].type, at: st.phaseFail[ph].at };
      }
    }
    //   連続失敗の回数
    if (same(cur.eraseFail, base.eraseFail)) cur.eraseFail = st.eraseFail || null;
    //   掃き出し：立てるを優先
    if (same(cur.sweep, base.sweep)) { if (st.sweep) cur.sweep = st.sweep; }
    else if (st.sweep && st.sweep.needed === true && !(cur.sweep && cur.sweep.needed === true)) cur.sweep = st.sweep;
    else if (cur.sweep && cur.sweep.needed === true && st.sweep) cur.sweep.skips = Math.max(Number(cur.sweep.skips) || 0, Number(st.sweep.skips) || 0);
    cur.lockStreak = counts.lock_miss ? (Number(cur.lockStreak) || 0) + 1 : 0;
    _lbWsStatWrite(cur);
    //   カーソル：前進のみ
    for (var prop in plans) {
      var pl = plans[prop], raw = p.getProperty(prop);
      var write = false;
      if (pl.reset) write = (String(raw == null ? '' : raw) === String(pl.raw == null ? '' : pl.raw));
      else {
        var c0 = null; try { c0 = JSON.parse(raw); } catch (e3) { c0 = null; }
        write = !(c0 && _lbWsIsInt(c0.row, 1, 1e9)) || pl.row > c0.row;
      }
      if (write) p.setProperty(prop, JSON.stringify({ row: pl.row, k: pl.k }));
    }
    return true;
  } catch (e4) { return false; }
  finally { try { lock.releaseLock(); } catch (e5) {} }
}
function _lbWsPost(payload) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return null;
  try {
    var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/writeshadow', {
      method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': secret },
      payload: JSON.stringify(payload), muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return null;
    var j = JSON.parse(res.getContentText());
    return { ok: !!(j && j.success), acked: (j && Array.isArray(j.acked)) ? j.acked : [] };
  } catch (e) { return null; }
}
function _lbWsStatusFetch() {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) return null;
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/writeshadow/status', {
    method: 'get', headers: { 'X-Ingest-Secret': secret }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('writeshadow/status HTTP ' + res.getResponseCode());
  return JSON.parse(res.getContentText());
}

// ---- 時刻の変換（設計54 改訂10：時刻を落とさない・日付だけの _lbDateKey は使わない）----------
//   Date 値は epoch ミリ秒。文字列は SETTINGS.TIMEZONE の 'yyyy/MM/dd HH:mm[:ss]'。形に合わなければ null
function _lbWsCellMs(v) {
  if (v instanceof Date) { var t = v.getTime(); return isFinite(t) ? t : null; }
  var s = String(v == null ? '' : v).replace(/^\s+|\s+$/g, '');
  var fmt = /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? 'yyyy/MM/dd HH:mm:ss'
          : /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(s) ? 'yyyy/MM/dd HH:mm' : '';
  if (!fmt) return null;
  try { var d = Utilities.parseDate(s, SETTINGS.TIMEZONE, fmt); var ms = d.getTime(); return isFinite(ms) ? ms : null; }
  catch (e) { return null; }
}
//   その日の 00:00:00.000（SETTINGS.TIMEZONE）
function _lbWsDayStartMs(ms) {
  var key = Utilities.formatDate(new Date(ms), SETTINGS.TIMEZONE, 'yyyy/MM/dd');
  return Utilities.parseDate(key + ' 00:00:00', SETTINGS.TIMEZONE, 'yyyy/MM/dd HH:mm:ss').getTime();
}

// ---- 独立の検知：台帳の前日の確定（L）と outcome の success（M）を比べる（設計54 改訂8〜10）----
//   L＝台帳の作成日時（11列目・分まで）が前日 00:00:00 ≤ t < 前日 23:50:00、channel が _lbReserveCore の channel
//   M＝booking_metrics の時刻（1列目・秒まで）が前日 00:00:00 ≤ t ≤ 当日 00:10:00、同じ channel、outcome が success
//   ★当日 00:10:00 より後の実行だけ比べる（それより前は M の窓が閉じていない）。返り値 { checked, L, M, unparsed, fail }
var LB_WS_CORE_CHANNELS = { line: 1, trainer_manual: 1, transfer: 1, change: 1, proxy: 1 };
function _lbWsIndependentCheck(nowMs) {
  var today0 = _lbWsDayStartMs(nowMs);
  var out = { checked: false, L: 0, M: 0, unparsed: 0, fail: false };
  if (nowMs <= today0 + 10 * 60000) return out;
  var y0 = _lbWsDayStartMs(today0 - 3600000);
  var lEnd = y0 + (23 * 60 + 50) * 60000, mEnd = today0 + 10 * 60000;
  var rs = _lbSheet(LINE_BOOKING.RESV_SHEET);
  if (rs && rs.getLastRow() >= 2) {
    var lv = rs.getRange(2, 10, rs.getLastRow() - 1, 2).getValues();   // 10列目 channel・11列目 作成日時
    for (var i = 0; i < lv.length; i++) {
      if (!LB_WS_CORE_CHANNELS[String(lv[i][0] || '')]) continue;
      var t = _lbWsCellMs(lv[i][1]);
      if (t == null) { if (String(lv[i][1] || '') !== '') out.unparsed++; continue; }
      if (t >= y0 && t < lEnd) out.L++;
    }
  }
  var ms = _lbSheet(LB_METRICS_SHEET);
  if (ms && ms.getLastRow() >= 2) {
    var mv = ms.getRange(2, 1, ms.getLastRow() - 1, 4).getValues();
    for (var j = mv.length - 1; j >= 0; j--) {
      var tm = _lbWsCellMs(mv[j][0]);
      if (tm == null) { if (String(mv[j][0] || '') !== '') out.unparsed++; continue; }
      if (tm < y0 - 86400000) break;   // 末尾から読んで前々日より前に来たら止める（日次点検の時間を守る）
      if (tm >= y0 && tm <= mEnd && String(mv[j][2]) === 'success' && LB_WS_CORE_CHANNELS[String(mv[j][3] || '')]) out.M++;
    }
  }
  out.checked = true;
  out.fail = (out.L >= 1 && out.M === 0) || (out.L >= 5 && out.M / out.L < 0.8);
  return out;
}

// ---- 日次点検から呼ぶ（dailyHealthCheck の段「書き込みの比較」）------------------------------
//   返り値は数と固定の語だけ。保護を外す副作用は日次点検の側で（印を確かめてから）行う
function lbWriteShadowDailyCheck(nowMs) {
  var r = { danger: 0, notRunning: 0, partial: 0, partialWhere: '', backlog: 0, unprotected: 0, protectBlocked: 0,
            writeFail: 0, writeFailWhy: '', failSeen: 0, protectedNow: false, independent: null };
  var st = _lbWsStatRead();
  var p = PropertiesService.getScriptProperties();
  var sh = _lbSheet(LB_METRICS_SHEET);
  var prot = sh ? _lbWsProtState(sh) : { present: false, ok: false };
  r.protectedNow = !!prot.present;
  if (_lbWsProtectExpected(st) && !prot.ok) r.unprotected = 1;
  if (st.mismatchAt && nowMs - Number(st.mismatchAt) <= 26 * 3600000) r.unprotected = 1;
  if (st.blockedAt && nowMs - Number(st.blockedAt) <= 26 * 3600000) r.protectBlocked = 1;
  //   ws_erase_stuck：掃き出しが立っている間（数＝周回の数＋1）。行番号は覚えていない
  r.eraseStuck = (st.sweep && st.sweep.needed) ? (Number(st.sweep.laps) || 0) + 1 : 0;
  if (r.eraseStuck) r.eraseStuckWhere = '飛ばした回数 ' + (Number(st.sweep.skips) || 0) + '・周回 ' + (Number(st.sweep.laps) || 0);
  var f = null;
  try { f = JSON.parse(p.getProperty(LB_WS.FAIL_PROP) || 'null'); } catch (eF) { f = null; }
  if (f && Number(f.n) > 0) { r.writeFail = Number(f.n); r.failSeen = Number(f.n); r.writeFailWhy = 'recorded:' + String(f.type || 'Error') + '/' + String(f.kind || ''); }
  if (prot.present) {
    var ind = _lbWsIndependentCheck(nowMs);
    r.independent = ind;
    if (ind.fail) { r.writeFail = Math.max(r.writeFail, 1); r.writeFailWhy = (r.writeFailWhy ? r.writeFailWhy + ' ' : '') + 'independent:L=' + ind.L + ',M=' + ind.M; }
  }
  var yd = _lbWsDay(nowMs - 86400000);
  var ys = (st.days && st.days[yd]) || {};
  if (Number(ys.stale) > 0 || Number(st.lockStreak) >= 3) r.backlog = (Number(ys.stale) || 0) + (Number(st.lockStreak) >= 3 ? 1 : 0);
  //   Worker の記録と、booking_metrics の6列目つきの行（前日）を op×時間帯で突き合わせる（スイッチ on のときだけ）
  if (_lbWsOn()) {
    var target = {}, tSum = 0;
    if (sh && sh.getLastRow() >= 2) {
      var y0 = _lbWsDayStartMs(_lbWsDayStartMs(nowMs) - 3600000), y1 = y0 + 86400000;
      var n = Math.min(sh.getLastRow() - 1, 5000);
      var vv = sh.getRange(sh.getLastRow() - n + 1, 1, n, 6).getValues();
      for (var i = 0; i < vv.length; i++) {
        var o = _lbWsParse(vv[i][5]);
        if (!o || String(vv[i][2]) === 'BUSY') continue;
        var t = Number(o.t);
        if (!(t >= y0 && t < y1)) continue;
        var key = String(o.op || 'other') + '@' + Number(Utilities.formatDate(new Date(t), SETTINGS.TIMEZONE, 'H'));
        target[key] = (target[key] || 0) + 1; tSum++;
      }
    }
    var ws = _lbWsStatusFetch();
    var day = ws && ws.days ? ws.days[yd] : null;
    var rec = day ? (day.byOpHour || {}) : {}, rSum = day ? Number(day.n || 0) : 0;
    if (day) r.danger = Number((day.side || {}).gas_ng_worker_ok || 0);
    if (tSum > 0 && rSum === 0) r.notRunning = tSum;
    else if (tSum > 0) {
      var bad = [];
      for (var kk in target) { var got = Number(rec[kk] || 0); if (target[kk] >= 3 && got / target[kk] < 0.95) bad.push(kk); }
      if (rSum / tSum < 0.95 || bad.length) { r.partial = Math.max(1, tSum - rSum); r.partialWhere = bad.slice(0, 5).join(',') || 'total'; }
    }
  }
  return r;
}
//   日次点検が見た分だけ失敗の数を引く（読んだ後に増えた分は残す）
function _lbWsFailConsume(seen) {
  if (!(seen > 0)) return;
  var p = PropertiesService.getScriptProperties();
  var f = null;
  try { f = JSON.parse(p.getProperty(LB_WS.FAIL_PROP) || 'null'); } catch (e) { f = null; }
  if (!f) return;
  f.n = Math.max(0, (Number(f.n) || 0) - seen);
  if (f.n === 0) p.deleteProperty(LB_WS.FAIL_PROP); else p.setProperty(LB_WS.FAIL_PROP, JSON.stringify(f));
}

// ---- 作業依頼 remaining {wsPrecheck}：実装の前提の実測（件数と真偽だけ・読み取りだけ）---------
function lbWsPrecheckText() {
  var out = ['===== 設計54 S1a 実装の前提の実測（' + LB_WS_BUILD + '） ====='];
  var now = Date.now();
  var pre = _lbWsPrecheckCore(now);
  out.push('1. Web アプリの実行者＝同期のトリガーの作成者（設計42 の印）: ' + (pre.item1 === true ? 'true' : pre.item1 === false ? 'false' : 'unknown（まだ観測していない）'));
  var vis = pre.visible ? LB_WS.WATCH_HANDLERS.map(function (h) { return h + '=' + (pre.visible[h] ? 'true' : 'false'); }).join(' ') : 'unknown';
  out.push('2. 作業依頼のアカウントから見えるトリガー: ' + vis + ' → ' + (pre.item2 === true ? 'true' : pre.item2 === false ? 'false' : 'unknown'));
  out.push('   保護を置いてよいか（1・2 が true）: ' + (pre.ok ? 'true' : 'false'));
  try {
    var ss = _lbSs(), sheets = ss.getSheets(), grid = 0, bmR = 0, bmC = 0, bmLast = 0;
    for (var i = 0; i < sheets.length; i++) {
      var r = sheets[i].getMaxRows(), c = sheets[i].getMaxColumns();
      grid += r * c;
      if (sheets[i].getName() === LB_METRICS_SHEET) { bmR = r; bmC = c; bmLast = sheets[i].getLastRow(); }
    }
    out.push('3. グリッド: シート数=' + sheets.length + ' 合計セル=' + grid + '（上限 10000000・' + Math.round(grid / 100000) + '%）'
             + ' booking_metrics 最大行=' + bmR + ' 最大列=' + bmC + ' 最終行=' + bmLast
             + ' 6列目の増分=' + (bmR * Math.max(0, 6 - bmC)) + ' → ' + (grid > 8000000 ? '80%超（6列目の前に整理を決める）' : '80%以下'));
    try { out.push('4. 共有: 編集者=' + (ss.getEditors() || []).length + ' 閲覧者=' + (ss.getViewers() || []).length + '（持ち主を含む・人数だけ）'); }
    catch (eS) { out.push('4. 共有: 読めない（' + _lbErrType(eS) + '）'); }
    var bm = _lbSheet(LB_METRICS_SHEET);
    if (bm && bm.getLastRow() >= 2) {
      var first = bm.getRange(2, 2).getValue();
      out.push('5. booking_metrics の保持: 行=' + (bm.getLastRow() - 1) + ' 最初の行の日付=' + (first instanceof Date ? Utilities.formatDate(first, SETTINGS.TIMEZONE, 'yyyy-MM-dd') : String(first).slice(0, 10)));
      var n = Math.min(bm.getLastRow() - 1, 5000);
      var v = bm.getRange(bm.getLastRow() - n + 1, 1, n, 4).getValues();
      var perDay = {}, times = [];
      for (var j = 0; j < v.length; j++) {
        var t = _lbWsCellMs(v[j][0]); if (t == null || now - t > 7 * 86400000) continue;
        var d = _lbWsDay(t); perDay[d] = (perDay[d] || 0) + 1; times.push(t);
      }
      times.sort(function (a, b) { return a - b; });
      var max3h = 0;
      for (var a = 0, b = 0; b < times.length; b++) { while (times[b] - times[a] > 3 * 3600000) a++; max3h = Math.max(max3h, b - a + 1); }
      var days = Object.keys(perDay).sort();
      out.push('6. booking_metrics の行数（直近7日）: ' + days.map(function (k) { return k.slice(5) + '=' + perDay[k]; }).join(' ') + ' 3時間の最大=' + max3h);
    }
    var rs = _lbSheet(LINE_BOOKING.RESV_SHEET);
    if (rs && rs.getLastRow() >= 2) {
      var m = Math.min(rs.getLastRow() - 1, 5000);
      var cv = rs.getRange(rs.getLastRow() - m + 1, 10, m, 2).getValues(), ch = {};
      for (var q = 0; q < cv.length; q++) {
        var tt = _lbWsCellMs(cv[q][1]); if (tt == null || now - tt > 30 * 86400000) continue;
        var nm = String(cv[q][0] || '');
        nm = /^[a-z_]{1,20}$/.test(nm) ? nm : (nm ? 'OTHER' : '(空)');
        ch[nm] = (ch[nm] || 0) + 1;
      }
      out.push('7. 台帳の channel（直近30日・作成日時で）: ' + Object.keys(ch).sort().map(function (k) { return k + '=' + ch[k]; }).join(' '));
    }
    var ps = bm ? _lbWsProtState(bm) : { present: false };
    out.push('8. 保護: ' + (ps.present ? ('あり ok=' + ps.ok + ' 編集者=' + ps.editors + ' 警告だけ=' + ps.warning) : 'なし'));
  } catch (e) { out.push('（読めなかった段がある: ' + _lbErrType(e) + '）'); }
  var f = null; try { f = JSON.parse(PropertiesService.getScriptProperties().getProperty(LB_WS.FAIL_PROP) || 'null'); } catch (eF) {}
  out.push('9. booking_metrics に書けなかった数: ' + (f ? (Number(f.n) || 0) + '（型 ' + String(f.type || '') + '）' : '0'));
  out.push('10. LB_WS_ON: ' + (_lbWsOn() ? 'on' : 'off'));
  var st0 = _lbWsStatRead();
  out.push('11. 先頭から読み直した後に最終行まで片づけたか: ' + (st0.resetAt ? (Number(st0.fullScanAt || 0) >= Number(st0.resetAt) ? 'true' : 'false（まだ途中）') : '（まだ一度も走っていない）'));
  return out.join('\n');
}
//   作業依頼 remaining {writeShadow}：Worker の status と送る側の数（件数と分布だけ）
function lbWriteShadowStatusText() {
  var out = ['===== 設計54 S1a write-shadow の状態（' + LB_WS_BUILD + '） ====='];
  var st = _lbWsStatRead();
  out.push('LB_WS_ON=' + (_lbWsOn() ? 'on' : 'off') + ' 保護が置かれているはず=' + _lbWsProtectExpected(st));
  var days = Object.keys(st.days || {}).sort();
  for (var i = 0; i < days.length; i++) out.push('送る側 ' + days[i] + ': ' + JSON.stringify(st.days[days[i]]));
  try {
    var w = _lbWsStatusFetch();
    out.push('Worker: on=' + (w && w.on));
    var ks = Object.keys((w && w.days) || {}).sort();
    for (var j = 0; j < ks.length; j++) {
      var d = w.days[ks[j]];
      out.push(ks[j] + ': n=' + d.n + ' verdict=' + JSON.stringify(d.byVerdict) + ' side=' + JSON.stringify(d.side)
               + ' totalMs=' + JSON.stringify(d.totalMs) + ' allocMs=' + JSON.stringify(d.allocMs) + ' lagAfterMs=' + JSON.stringify(d.lagAfterMs)
               + ' stat=' + JSON.stringify(d.stat));
      out.push('   op×verdict=' + JSON.stringify(d.byOpVerdict));
    }
    out.push('M3 契約の入力が届くまで（前日）: ' + JSON.stringify(w && w.freshDelay));
    out.push('M2 直接入れた予定が届くまで（前日）: ' + JSON.stringify(w && w.arrival));
  } catch (e) { out.push('Worker の status が読めない（' + _lbErrType(e) + '）'); }
  return out.join('\n');
}
// ===== WRITESHADOW:END =====

// =====================================================// 設計75：支払いの写し（いまのシートにある契約行と、名簿に無い行の数）
//   ★Worker の /pay/snapshot へ。最初のかたまりに期待の件数、最後のかたまりだけ final。
//     Worker は全部そろったときだけ切り替える（途中で止まった回は使われない）
//   ★送るのは customer_id・行の鍵（cid#idx）・月ごとの数だけ（氏名・行の中身を送らない）
//   ★Worker の PAY が 'on' でないとき（503 PAY_OFF）は静かに見送る
// ============================================================
function _edgePayPost(body) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/pay/snapshot', {
    method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), text = res.getContentText();
  var j = null; try { j = JSON.parse(text); } catch (e) { j = null; }
  if (code === 503 && j && j.code === 'PAY_OFF') return { payOff: true };
  if (code !== 200) throw new Error('pay/snapshot が失敗（HTTP ' + code + '）: ' + String(text).slice(0, 200));
  return j || {};
}
function _edgePayMonthKeys(nowMs) {
  var d = new Date(nowMs + 9 * 3600000);
  var y = d.getUTCFullYear(), m = d.getUTCMonth();
  function mk(off) { var t = y * 12 + m + off; return Math.floor(t / 12) + '-' + ('0' + (t % 12 + 1)).slice(-2); }
  return [mk(-1), mk(0), mk(1)];
}
// 会員ごとの行の鍵（名簿の全員・0行の会員も row_count=0 で明示）
function _edgePaySnapshotRows(customers, cr) {
  var count = {}, rows = [], members = [], i;
  for (i = 0; i < customers.length; i++) { var c0 = customers[i].customer_id; if (c0) count[c0] = 0; }
  for (i = 0; i < cr.length; i++) {
    var c = cr[i].customer_id;
    if (count[c] == null) count[c] = 0;
    count[c]++;
    rows.push({ t: 'r', c: c, k: cr[i].row_key });
  }
  for (var k in count) if (Object.prototype.hasOwnProperty.call(count, k)) members.push({ t: 'm', c: k, n: count[k] });
  return { members: members, rows: rows };
}
// 月ごとに、期間がかかる契約行の数と、そのうち名簿の誰にも結べない行の数
function _edgePayCoverage(cr, monthKeys) {
  var cols, vals;
  var cached = null;
  try { cached = CacheService.getScriptCache().get('lb_contract_all'); } catch (e) { cached = null; }
  if (cached) { var d0 = JSON.parse(cached); cols = d0.cols; vals = d0.vals; }
  else {
    var sh = _lbContractSheet(); if (!sh) throw new Error('契約シートが読めません');
    var last = sh.getLastRow(), lastCol = sh.getLastColumn();
    var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    cols = _lbContractCols(headers);
    vals = last >= 2 ? sh.getRange(2, 1, last - 1, lastCol).getValues() : [];
  }
  var linked = {};
  for (var i = 0; i < cr.length; i++) linked[cr[i].idx] = true;
  var out = [];
  for (var m = 0; m < monthKeys.length; m++) {
    var p = monthKeys[m].split('-'), y = Number(p[0]), mo = Number(p[1]);
    var ms0 = Date.UTC(y, mo - 1, 1) - 9 * 3600000, ms1 = Date.UTC(y, mo, 1) - 9 * 3600000;
    var tot = 0, un = 0;
    for (var r = 0; r < vals.length; r++) {
      var row = vals[r];
      var blank = true;
      for (var q = 0; q < row.length; q++) { if (String(row[q] == null ? '' : row[q]).replace(/\s+/g, '') !== '') { blank = false; break; } }
      if (blank) continue;
      var st = cols.start >= 0 ? _lbParseResvDate(row[cols.start]) : null;
      var en = cols.end >= 0 ? _lbParseResvDate(row[cols.end]) : null;
      //   期間が読めない行はどの月にもかかるとみなす（数を小さく見せない）
      var hit = (!st || !en) ? true : (st.getTime() < ms1 && en.getTime() + 86400000 - 1 >= ms0);
      if (!hit) continue;
      tot++;
      if (!linked[r]) un++;
    }
    out.push({ t: 'x', mk: monthKeys[m], tot: tot, un: un });
  }
  return out;
}
function _edgePushPaySnapshot(batchId, customers, cr) {
  var s = _edgePaySnapshotRows(customers, cr);
  var months = _edgePayMonthKeys(Date.now());
  var body = s.members.concat(s.rows);
  var expect = { m: s.members.length, r: s.rows.length, x: months.length };
  var first = body.slice(0, EDGE.CHUNK);
  try {
    //   ★設計75 §16：月ごとの数は指紋に要るので先に作る（送るのは今までどおり final）。読めなければ何も送らずに失敗
    var cov = _edgePayCoverage(cr, months);
    var fp = _edgePayFingerprint(s, cov);
    var r0 = _edgePayPost({ batchId: batchId, expect: expect, fp: fp, rows: first, final: false });
    if (r0 && r0.payOff) { _edgePayStat('off'); return '見送り（PAY off）'; }
    //   ★中身が今のデータの回と同じ：Worker が印だけ進めた。残りを送らない（D1 の書き込み1行）
    if (r0 && r0.reused === true) { _edgePayStat('reused'); return '会員' + expect.m + ' / 行' + expect.r + '（印だけ・同じ中身）'; }
    for (var i = EDGE.CHUNK; i < body.length; i += EDGE.CHUNK) {
      var ri = _edgePayPost({ batchId: batchId, rows: body.slice(i, i + EDGE.CHUNK), final: false });
      if (ri && ri.payOff) { _edgePayStat('off'); return '見送り（PAY off・途中）'; }
    }
    var fin = _edgePayPost({ batchId: batchId, rows: cov, final: true });
    if (fin && fin.payOff) { _edgePayStat('off'); return '見送り（PAY off・最後）'; }
    _edgePayStat(fin && fin.stamped ? 'sent' : 'notStamped');
    return '会員' + expect.m + ' / 行' + expect.r + ' / 名簿に無い行 ' + cov.map(function (x) { return x.mk + ':' + x.un; }).join(',') + (fin && fin.stamped ? '（切り替え）' : '（切り替えなし）');
  } catch (e) { _edgePayStat('fail'); throw e; }
}
// 設計75 §16：写しの中身の指紋（会員と行数・行の鍵・月ごとの数を並べ替えて SHA-256・16進64字）。氏名は入らない
function _edgePayFingerprint(s, cov) {
  var m = s.members.map(function (x) { return x.c + ':' + x.n; }).sort();
  var r = s.rows.map(function (x) { return x.c + '|' + x.k; }).sort();
  var x = cov.map(function (y) { return y.mk + ':' + y.tot + ':' + y.un; }).sort();
  var raw = JSON.stringify([m, r, x]);
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  return b.map(function (v) { var h = ((v < 0 ? v + 256 : v)).toString(16); return h.length < 2 ? '0' + h : h; }).join('');
}
// 設計75 §16：送った・印だけ・PAY off・切り替えなし・失敗の数と時刻（数と時刻だけ・3日分）。記録の失敗で送信は止めない
var LB_PAY_SNAP = { PROP: 'LB_PAY_SNAP_STAT', KEEP_DAYS: 3 };
function _edgePayStat(kind) {
  try {
    var p = PropertiesService.getScriptProperties();
    var o = null; try { o = JSON.parse(p.getProperty(LB_PAY_SNAP.PROP) || 'null'); } catch (eP) { o = null; }
    if (!o || typeof o !== 'object' || !o.d || typeof o.d !== 'object') o = { d: {} };
    var now = Date.now(), day = Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'yyyy-MM-dd');
    var r = o.d[day] || (o.d[day] = {});
    r[kind] = (Number(r[kind]) || 0) + 1;
    if (kind === 'sent') o.lastSentAt = now;
    if (kind === 'reused') o.lastReusedAt = now;
    var days = Object.keys(o.d).sort();
    while (days.length > LB_PAY_SNAP.KEEP_DAYS) delete o.d[days.shift()];
    p.setProperty(LB_PAY_SNAP.PROP, JSON.stringify(o));
  } catch (e) {}
}
// 日次点検の材料（純粋）。{ state: 'none'|'broken'|'quiet'|'fail'|'ok', n, line }。key を付けるのは日次点検（LB_TRIAGE と同じ所で add する・I-H10）
//   PAY off でない日に送った・印だけが0なら quiet（静かに止まっていないか）
function lbPaySnapDailyCheck(nowMs, get) {
  var raw = get(LB_PAY_SNAP.PROP);
  if (!raw) return { state: 'none', n: 0, line: '' };   // ★まだ1回も走っていない（反映の直後）。走れば PAY off でも off が数えられる
  var o = null; try { o = JSON.parse(raw); } catch (e) { o = null; }
  if (!o || typeof o !== 'object' || !o.d || typeof o.d !== 'object') return { state: 'broken', n: 1, line: '支払いの写しの記録（LB_PAY_SNAP_STAT）が壊れています' };
  var y = o.d[Utilities.formatDate(new Date(nowMs - 86400000), 'Asia/Tokyo', 'yyyy-MM-dd')] || {};
  var n = function (f) { return Number(y[f] || 0); };
  var line = '支払いの写し：昨日 送った ' + n('sent') + '・印だけ ' + n('reused') + '・PAY off ' + n('off') + '・切り替えなし ' + n('notStamped') + '・失敗 ' + n('fail') + '・計算入力なしで見送り ' + n('noInput');
  var bad = n('fail') + n('notStamped') + n('noInput');
  if (n('off') === 0 && n('sent') + n('reused') === 0 && bad === 0) return { state: 'quiet', n: 1, line: line + '（PAY off でないのに1回も走っていない）' };
  if (bad > 0) return { state: 'fail', n: bad, line: line };
  return { state: 'ok', n: 1, line: line };
}

// ===== RESVTRUTH:BEGIN =====
// 設計69 S2：予約の正本を D1 へ移す前の取り込み・照合・自分の予定の印（2026-11-27・決定0217／0218）
//
//   ★作業依頼 quotaBuild {resv:'…'} からだけ呼ぶ（新しい op を足さない＝許可一覧3か所を変えない）。quotaBuild は書き込みの op＝
//     ScriptLock を持って走る（設計69 §3-5：取り込み・reset・照合・比較・owncopy は全部書き込みの op）。トリガーを作らない。
//   ★台帳・シートは書かない。書くのは Worker の D1（/resv/*）と、付け直し（backfill write）のときのカレンダーの予定のタグだけ。
//   ★作業依頼の結果に出すのは件数・理由のコード・台帳の行番号だけ（予約ID・顧客ID・氏名を出さない・B-8）。
//   ★会員の氏名（col1）・LINE ID（col3）・トレーナー名（col5）は送らない。未登録客（customer_id が空）の行の col1 だけ送る（guest_name）。
//   ★予約の多い時間に走らせない（ScriptLock を持つ間、予約は BUSY で待つ）。夜に作業依頼で流す。
var LB_RESV = {
  BUILD: '2026-12-25b 設計105 改訂8 照合に Worker の行／前版 2026-12-25a 設計105 改訂7 切り替えのコマンド（cutover）／前版 2026-11-27a 設計69 S2',
  PART_ROWS: 400,                 // 1回の送信の行数（Worker の上限は500）
  TIME_BUDGET_MS: 3.5 * 60000,    // 作業依頼の4分半より前に切り上げ、続きの依頼の形を返す
  PREP_BUDGET_MS: 2.5 * 60000,    // 読み取り・照らし合わせ（送る前の段）にかけてよい時間。超えたら送らずに止める（関門② 中）
  LAST_RUN_PROP: 'LB_RESV_LAST_RUN',   // 最後に始めた取り込みの回（6分で切られても続きの runId を失わない・関門② 中）
  TAG: 'lbResId',
  SRC_RID_RE: /^[A-Za-z0-9_]{1,64}$/,
  ROWNO_MAX: 50
};

function _lbResvPost(path, payload) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + path, {
    method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': secret },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  });
  var j = null;
  try { j = JSON.parse(res.getContentText()); } catch (e) { j = null; }
  if (!j) throw new Error('resv ' + path + ' HTTP ' + res.getResponseCode());   // ★本文は出さない
  j._http = res.getResponseCode();
  return j;
}

// 'N'/'C' + base32hex(SHA-256(text)) の先頭26字。Worker の migrationId と同じ値（bookings-import.test.js が突き合わせる）
function _lbResvMigId(prefix, text) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  var A = '0123456789ABCDEFGHIJKLMNOPQRSTUV', out = '', bits = 0, val = 0;
  for (var i = 0; i < d.length; i++) {
    val = ((val << 8) | ((d[i] + 256) % 256)); bits += 8;
    while (bits >= 5) { out += A.charAt((val >>> (bits - 5)) & 31); bits -= 5; }
    val &= 0xff;
  }
  if (bits > 0) out += A.charAt((val << (5 - bits)) & 31);
  return prefix + out.slice(0, 26);
}
function _lbResvTrim(v) { return String(v == null ? '' : v).replace(/^\s+|\s+$/g, ''); }
// セルを文字に（日付は getTime の十進）。col10（記録日時）と照合で使う
function _lbResvCellText(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : String(v.getTime());
  return String(v == null ? '' : v);
}
function _lbResvStartMs(v) { var d = _lbParseResvDate(v); return (d && !isNaN(d.getTime())) ? d.getTime() : null; }
// 台帳の行の予約ID（col8 の '|' より前 → col11 → 'N'+ハッシュ）。Worker の ledgerRowId と同じ規則
function _lbResvRowId(r) {
  var rid8 = _lbResvTrim(String(r[8] == null ? '' : r[8]).split('|')[0]);
  if (rid8) return rid8;
  var sid = _lbResvTrim(r[11]);
  if (sid) return sid;
  var s = _lbResvStartMs(r[0]);
  return _lbResvMigId('N', [_lbResvTrim(r[2]), s == null ? '' : String(s), _lbResvTrim(r[4]), _lbResvTrim(r[6]), _lbResvCellText(r[10])].join('|'));
}
// 台帳の行 → 送る形（col1・col3・col5 は空。未登録客の行だけ col1 を送る）
function _lbResvLedgerCells(r) {
  var cid = _lbResvTrim(r[2]);
  var out = [_lbResvStartMs(r[0]), cid ? '' : _lbResvTrim(r[1]), _lbResvCellText(r[2]), '', _lbResvCellText(r[4]), '',
             _lbResvCellText(r[6]), _lbResvCellText(r[7]), _lbResvCellText(r[8]), _lbResvCellText(r[9]), _lbResvCellText(r[10]),
             _lbResvCellText(r[11]), _lbResvCellText(r[12]), _lbResvCellText(r[13]),
             (r[14] === '' || r[14] == null) ? '' : (typeof r[14] === 'number' ? r[14] : _lbResvCellText(r[14])),
             (r[15] === '' || r[15] == null) ? '' : (typeof r[15] === 'number' ? r[15] : _lbResvCellText(r[15]))];   // 設計92：session_min
  return out;
}
function _lbResvSheetMs(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : v.getTime();
  if (v === '' || v == null) return '';
  if (typeof v === 'number') return v;
  var d = new Date(v); return isNaN(d.getTime()) ? String(v) : d.getTime();
}

// 台帳（16列・設計92）・transfer_credits（6列）・cancel_notes（14列）を1回ずつ読む。読めないシートは null（0件ではない）
function _lbResvReadSources() {
  function read(name, cols) {
    var sh = _lbSheet(name);
    if (!sh) return null;
    var last = sh.getLastRow();
    if (last < 2) return [];
    return sh.getRange(2, 1, last - 1, cols).getValues();
  }
  return { ledger: read(LINE_BOOKING.RESV_SHEET, 16), tc: read(LB_TCREDIT_SHEET, 6), cn: read(LB_CN.SHEET, 14) };   // 設計92：台帳は16列（session_min）
}

// 台帳とシート2枚の指紋（設計69 §5「台帳の指紋」・中身は送らない）
//   ★符号化を固定：要素ごとに「型の印1バイト＋長さ4バイト（符号なし・BE）＋値の UTF-8」。
//     シートごとに S（名前）・R（行数・null は -1）・C（列数）、続けて行の順・列の順にセル（E 空・T 文字・N 数・D 日付の getTime・B 真偽 1/0）
function _lbResvFpBytes(src) {
  var bytes = [];
  function el(type, value) {
    var b = Utilities.newBlob(String(value)).getBytes();
    var n = b.length;
    bytes.push(type.charCodeAt(0), (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
    for (var i = 0; i < n; i++) bytes.push((b[i] + 256) % 256);
  }
  var sheets = [['line_reservations', src.ledger, 15], ['transfer_credits', src.tc, 6], ['cancel_notes', src.cn, 14]];
  for (var s = 0; s < sheets.length; s++) {
    var vals = sheets[s][1];
    el('S', sheets[s][0]); el('R', vals == null ? -1 : vals.length); el('C', sheets[s][2]);
    if (!vals) continue;
    for (var r = 0; r < vals.length; r++) {
      for (var c = 0; c < sheets[s][2]; c++) {
        var v = vals[r][c];
        if (v === '' || v == null) el('E', '');
        else if (v instanceof Date) el('D', isNaN(v.getTime()) ? 'NaN' : String(v.getTime()));
        else if (typeof v === 'number') el('N', String(v));
        else if (typeof v === 'boolean') el('B', v ? '1' : '0');
        else el('T', String(v));
      }
    }
  }
  return bytes;
}
function _lbResvSourceFp(src) {
  var bytes = _lbResvFpBytes(src).map(function (b) { return b > 127 ? b - 256 : b; });   // GAS の Byte[] は符号つき
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  var hex = '';
  for (var i = 0; i < d.length; i++) { var x = (d[i] + 256) % 256; hex += (x < 16 ? '0' : '') + x.toString(16); }
  return hex;
}
function _lbResvSeq() { var s = _lbDwCurrentSeqInLock(); return (s == null) ? -1 : s; }
function _lbResvNormEv(id) { return String(id == null ? '' : id).replace(/^\s+|\s+$/g, '').replace(/@google\.com$/, ''); }
function _lbResvToday0(now) { return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0); }

// 今日以降の予定を読む（B1 とトレーナー個人）。読めないカレンダーは null（＝何も拾わない・安全側）
function _lbResvReadCalendars(now) {
  var from = _lbResvToday0(now), to = _lbBookingHorizonEnd(now);
  var out = { b1: null, trainers: {} };
  try { var b1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1); out.b1 = b1 ? b1.getEvents(from, to) : null; } catch (e) { out.b1 = null; }
  for (var i = 0; i < CALENDAR_IDS.TRAINERS.length; i++) {
    var tr = CALENDAR_IDS.TRAINERS[i];
    try { var c = CalendarApp.getCalendarById(tr.email); out.trainers[tr.id] = c ? c.getEvents(from, to) : null; } catch (e2) { out.trainers[tr.id] = null; }
  }
  return out;
}
function _lbResvTagOf(ev) { try { return String(ev.getTag(LB_RESV.TAG) || ''); } catch (e) { return ''; } }

// 既存の予定と台帳の行を照らす（★1か所・取り込みと付け直しの両方が使う・設計69 §3-6）
//   B1 は col12 の予定ID が一致するものだけ。トレーナーは「同じトレーナー・同じ開始・✅ で始まる・台帳の生きた行がちょうど1件・
//   その予定に別の印が無い」のときだけ。0件・複数は拾わない（＝埋まりのまま・安全側）
//   返り値：{ byRow: { 行の位置: { rid, b1: ev|null, tr: ev|null } }, counts }
function _lbResvMatchEvents(ledger, cals, now) {
  var t0 = _lbResvToday0(now).getTime();
  var byRow = {}, counts = { live: 0, b1_matched: 0, tr_matched: 0, tr_ambiguous: 0, tr_none: 0 };
  var liveKey = {};
  var rows = [];
  for (var i = 0; i < (ledger || []).length; i++) {
    var r = ledger[i];
    if (_lbResvTrim(r[6]) !== 'confirmed') continue;
    var s = _lbResvStartMs(r[0]);
    if (s == null || s < t0) continue;
    var tid = _lbResvTrim(r[4]);
    rows.push({ i: i, s: s, tid: tid, rid: _lbResvRowId(r), b1: _lbResvNormEv(r[12]) });
    var k = tid + '|' + s; liveKey[k] = (liveKey[k] || 0) + 1;
  }
  counts.live = rows.length;
  var b1ById = {};
  if (cals.b1) for (var b = 0; b < cals.b1.length; b++) { try { b1ById[_lbResvNormEv(cals.b1[b].getId())] = cals.b1[b]; } catch (e) {} }
  var trByKey = {};
  for (var t in cals.trainers) {
    var evs = cals.trainers[t];
    if (!evs) continue;
    for (var e = 0; e < evs.length; e++) {
      var title = '';
      try { title = String(evs[e].getTitle() || ''); } catch (eT) { title = ''; }
      if (title.indexOf('✅') !== 0) continue;
      var st = evs[e].getStartTime(); if (!st) continue;
      var key = t + '|' + st.getTime();
      (trByKey[key] = trByKey[key] || []).push(evs[e]);
    }
  }
  for (var j = 0; j < rows.length; j++) {
    var x = rows[j], m = { rid: x.rid, b1: null, tr: null };
    if (x.b1 && b1ById[x.b1]) { m.b1 = b1ById[x.b1]; counts.b1_matched++; }
    var cand = (trByKey[x.tid + '|' + x.s] || []).filter(function (ev) { var g = _lbResvTagOf(ev); return !g || g === x.rid; });
    if (x.tid && liveKey[x.tid + '|' + x.s] === 1 && cand.length === 1) { m.tr = cand[0]; counts.tr_matched++; }
    else if (cand.length > 1 || liveKey[x.tid + '|' + x.s] > 1) counts.tr_ambiguous++;
    else counts.tr_none++;
    byRow[x.i] = m;
  }
  return { byRow: byRow, counts: counts };
}

// カレンダーにだけある予定（未登録客の仮押さえ・ブロック・招待の体験）。説明欄の固定の文で決める（タイトルの氏名は読まない）
//   B1 の予定とトレーナーの予定（同じ種類・同じ開始と終わり）を1件にまとめる。台帳の生きた行と重なるものは取り込まない
//   ★設計105 改訂5 V-2：招待の予定（invite_hold・trial_invite・直し中）は kind 'trial' で入れる（§3-3 ★・§5-2 ③）。
//     B1 と担当の予定は**券 ID で**1組にする（時刻で組まない＝同じ時刻の2人の招待を取り違えない）。券 ID が読めない予定は組まずに
//     1つずつ ticket 空で送る（Worker が trial_no_ticket で書かずに数える）。B1 と担当の時刻が違えば担当を空に（no_trainer_future）
function _lbResvCalendarOnly(ledger, cals, now) {
  function descOf(ev) { try { return String(ev.getDescription() || ''); } catch (e) { return ''; } }
  function kindOf(d) {
    if (d.indexOf('channel：invite_hold') >= 0 || d.indexOf('channel：trial_invite') >= 0) return 'trial';
    if (d.indexOf('channel：admin_hold') >= 0) return 'admin_hold';
    if (d.indexOf('block：枠確保') >= 0) return 'block';
    return null;
  }
  function ticketOf(d) { var m = d.match(/(?:^|\n)券：(T\d{14}[0-9a-f]{6})(?:\n|$)/); return m ? m[1] : ''; }
  var t0 = _lbResvToday0(now).getTime(), liveB1 = {}, liveTr = {};
  for (var i = 0; i < (ledger || []).length; i++) {
    var r = ledger[i]; if (_lbResvTrim(r[6]) !== 'confirmed') continue;
    var s = _lbResvStartMs(r[0]); if (s == null || s < t0) continue;
    if (_lbResvTrim(r[12])) liveB1[_lbResvNormEv(r[12])] = 1;
    liveTr[_lbResvTrim(r[4]) + '|' + s] = 1;
  }
  var groups = {}, order = [], lone = [];
  function evId(ev) { try { return String(ev.getId() || ''); } catch (e) { return ''; } }
  function add(ev, calId, trainerId) {
    var d = descOf(ev), k = kindOf(d); if (!k) return;
    var st = ev.getStartTime(), en = ev.getEndTime(); if (!st || !en) return;
    var id = evId(ev);
    if (k === 'trial') {
      var tk = ticketOf(d);
      if (!tk) { lone.push({ kind: 'trial', ticket: '', calId: calId, id: id, startAt: st.getTime(), endAt: en.getTime(), trainerId: trainerId || '', isB1: !trainerId }); return; }
      var tg = 'trial|' + tk;
      if (!groups[tg]) { groups[tg] = { kind: 'trial', ticket: tk, startAt: null, endAt: null, trainerId: '', b1: null, tr: null, trS: null, trE: null, dup: false }; order.push(tg); }
      var g0 = groups[tg];
      if (!trainerId) { if (g0.b1) g0.dup = true; g0.b1 = { id: id, calId: calId }; g0.startAt = st.getTime(); g0.endAt = en.getTime(); }
      else { if (g0.tr) g0.dup = true; g0.tr = { id: id, calId: calId }; g0.trainerId = trainerId; g0.trS = st.getTime(); g0.trE = en.getTime(); }
      return;
    }
    var gk = k + '|' + st.getTime() + '|' + en.getTime() + '|' + (trainerId || '');
    if (!groups[gk]) { groups[gk] = { kind: k, startAt: st.getTime(), endAt: en.getTime(), trainerId: trainerId || '', b1: null, tr: null }; order.push(gk); }
    if (calId === CALENDAR_IDS.CAPACITY_B1) groups[gk].b1 = { id: id, calId: calId }; else groups[gk].tr = { id: id, calId: calId };
  }
  for (var t in cals.trainers) { var evs = cals.trainers[t]; if (!evs) continue; var tr = null;
    for (var q = 0; q < CALENDAR_IDS.TRAINERS.length; q++) if (CALENDAR_IDS.TRAINERS[q].id === t) tr = CALENDAR_IDS.TRAINERS[q];
    for (var e = 0; e < evs.length; e++) add(evs[e], tr ? tr.email : t, t); }
  //   B1 の予定は、同じ種類・同じ時間のトレーナーの組に入れる（担当はトレーナーの予定で決まる）。体験は券 ID の組へ（add の中）
  if (cals.b1) for (var b = 0; b < cals.b1.length; b++) {
    var ev = cals.b1[b], d1 = descOf(ev), k = kindOf(d1); if (!k) continue;
    if (k === 'trial') { add(ev, CALENDAR_IDS.CAPACITY_B1, ''); continue; }
    var st = ev.getStartTime(), en = ev.getEndTime(); if (!st || !en) continue;
    var hit = null;
    for (var o = 0; o < order.length; o++) { var g = groups[order[o]]; if (g.kind === k && g.startAt === st.getTime() && g.endAt === en.getTime() && !g.b1) { hit = g; break; } }
    var id = evId(ev);
    if (hit) hit.b1 = { id: id, calId: CALENDAR_IDS.CAPACITY_B1 };
    else { var gk = k + '|' + st.getTime() + '|' + en.getTime() + '|'; groups[gk] = { kind: k, startAt: st.getTime(), endAt: en.getTime(), trainerId: '', b1: { id: id, calId: CALENDAR_IDS.CAPACITY_B1 }, tr: null }; order.push(gk); }
  }
  var items = [], nTrial = 0;
  for (var n = 0; n < order.length; n++) {
    var x = groups[order[n]];
    if (x.kind === 'trial') {
      //   開始・終わりは B1（施設の埋まり）。B1 が無ければ担当の予定の時刻で送る（Worker が trial_no_b1 で書かない）
      var sA = x.b1 ? x.startAt : x.trS, eA = x.b1 ? x.endAt : x.trE;
      if (sA == null || sA < t0) continue;
      var tid = (x.tr && x.b1 && !x.dup && x.trS === x.startAt && x.trE === x.endAt) ? x.trainerId : (x.b1 ? '' : x.trainerId);
      if (x.dup) tid = '';
      var key0 = x.b1 || x.tr;
      items.push({ kind: 'trial', ticket: x.ticket, calendarId: key0.calId, eventUid: key0.id + '#' + sA, trainerId: tid,
                   startAt: sA, endAt: eA, b1EventId: x.b1 ? x.b1.id : '', trainerEventId: x.tr ? x.tr.id : '' });
      nTrial++;
      continue;
    }
    if ((x.b1 && liveB1[_lbResvNormEv(x.b1.id)]) || (x.trainerId && liveTr[x.trainerId + '|' + x.startAt])) continue;
    var key = x.b1 || x.tr;
    items.push({ kind: x.kind, calendarId: key.calId, eventUid: key.id + '#' + x.startAt, trainerId: x.trainerId,
                 startAt: x.startAt, endAt: x.endAt, b1EventId: x.b1 ? x.b1.id : '', trainerEventId: x.tr ? x.tr.id : '' });
  }
  for (var l = 0; l < lone.length; l++) {
    var y = lone[l]; if (y.startAt < t0) continue;
    items.push({ kind: 'trial', ticket: '', calendarId: y.calId, eventUid: y.id + '#' + y.startAt, trainerId: y.trainerId,
                 startAt: y.startAt, endAt: y.endAt, b1EventId: y.isB1 ? y.id : '', trainerEventId: y.isB1 ? '' : y.id });
    nTrial++;
  }
  items.trialCount = nTrial;   // 設計105 改訂5：送った体験の数（取り込みの counts の cal_trial・ok には関わらない）
  return items;
}

//   ★設計105 改訂5 関門③ 中1：Worker の calendarToBooking が書かない item の理由（GAS の照合はこの1か所で同じ条件を見る）
//     ''＝書く／trial_no_ticket・bad_date・trial_no_b1・no_trainer_future（並びも Worker と同じ）。Worker との一致は gas-resv-s3-trial-import I7 が同じ item を両方に通して見る
function _lbResvCalSkipCode(it) {
  var x = it || {}, tr = _lbResvTrim, isMs = function (v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v > 0; };   // Worker の trim・isMsInt と同じ
  if (!(x.kind === 'admin_hold' || x.kind === 'block' || x.kind === 'trial') || !tr(x.calendarId) || !tr(x.eventUid)) return 'cal_bad';
  if (x.kind === 'trial' && !/^T\d{14}[0-9a-f]{6}$/.test(tr(x.ticket))) return 'trial_no_ticket';
  if (!isMs(x.startAt) || !isMs(x.endAt) || !(x.endAt > x.startAt)) return 'bad_date';
  if (x.kind === 'trial' && !tr(x.b1EventId)) return 'trial_no_b1';
  if (!tr(x.trainerId)) return 'no_trainer_future';
  return '';
}

//   照合のカレンダーだけの予定（★関門③ 中1・関門② 重）：Worker が書かない予定は理由ごとに cal_skip:<理由>（ok を妨げる）、
//     書く予定は件数でなく予約 ID（Worker の migrationId と同じ 'C'+指紋）で D1 の行と1件ずつ：cal_match／cal_missing（D1 に無い）／cal_d1_only（D1 にだけある未来の booked）
function _lbResvCalCompare(calItems, d1, t0, bump) {
  var want = {};
  for (var i = 0; i < calItems.length; i++) {
    var it = calItems[i], sc = _lbResvCalSkipCode(it);
    if (sc) { bump('cal_skip:' + sc, null); continue; }
    want[_lbResvMigId('C', _lbResvTrim(it.calendarId) + '|' + _lbResvTrim(it.eventUid))] = it;
  }
  //   ★設計105 改訂8：d1 の間に Worker が作った枠（origin=worker の admin_hold・block・trial）は ID が 'W'… なので、予定 ID（B1・担当）と時刻で当てる
  //     同じ予定 ID の行が複数あっても全部を候補にし（上書きしない）、1行に1つまで・B1 が合わなければ担当でも試す（関門① 中）
  var wEv = {}, used = {}, norm = _lbResvNormEv;
  function wAdd(k, rid) { (wEv[k] = wEv[k] || []).push(rid); }
  //   予定に印（説明欄）があり calItems に入る Worker の枠＝admin_hold・block・招待の体験（channel trial_hold）。LP の体験（channel trial）は印が無い＝数えない
  function wCounted(x) { return x.kind === 'admin_hold' || x.kind === 'block' || (x.kind === 'trial' && String(x.row[9]) === 'trial_hold'); }
  for (var w in d1) {
    var x = d1[w];
    if (x.origin !== 'worker' || x.row[6] !== 'confirmed' || !(x.kind === 'admin_hold' || x.kind === 'block' || x.kind === 'trial')) continue;
    if (x.b1) wAdd('b|' + norm(x.b1), w);
    if (x.te) wAdd('t|' + norm(x.te), w);
  }
  for (var k in want) {
    var d = d1[k];
    if (d && d.origin === 'calendar' && d.row[6] === 'confirmed') { bump('cal_match', null); continue; }
    var it2 = want[k], cands = [].concat(it2.b1EventId ? (wEv['b|' + norm(it2.b1EventId)] || []) : [], it2.trainerEventId ? (wEv['t|' + norm(it2.trainerEventId)] || []) : []);
    var hit = null;
    for (var ci = 0; ci < cands.length; ci++) { var c0 = d1[cands[ci]]; if (!used[cands[ci]] && c0.kind === it2.kind && wCounted(c0) && c0.row[0] === it2.startAt && c0.end === it2.endAt) { hit = cands[ci]; break; } }   // 種類（体験は招待の channel）も同じとき（関門② 重）
    if (hit) { used[hit] = 1; bump('cal_match', null); continue; }
    bump('cal_missing', null);
  }
  for (var r in d1) {
    var y = d1[r];
    if (y.row[6] !== 'confirmed' || y.row[0] < t0 || want[r] || used[r]) continue;
    if (y.origin === 'calendar') bump('cal_d1_only', null);
    //   Worker の枠で、カレンダーに当たる予定が無いもの（予定が消えた・同じ予定に2行）＝戻さない
    else if (y.origin === 'worker' && wCounted(y)) bump('cal_d1_only', null);
  }
}

function _lbResvFmtCounts(o) {
  var ks = Object.keys(o || {}).sort(), out = [];
  for (var i = 0; i < ks.length; i++) out.push(ks[i] + '=' + (typeof o[ks[i]] === 'object' ? JSON.stringify(o[ks[i]]) : o[ks[i]]));
  return out.join(' ');
}

// ---- ⑤ 取り込み（設計69 §3-5）----------------------------------------------
//   args：{ runId?, fromPart? }。時間が足りなければ「続きの依頼」を返す（同じ runId・fromPart で頼み直す）
//   ★例外は種類だけを返す（下位の API の例外文を作業依頼の結果に出さない）
function _lbResvErrName(e) { var n = String((e && e.name) || ''); return /^[A-Za-z]{1,40}$/.test(n) ? n : 'Error'; }
//   ★start が通った後は、どの止まり方でも印を放す（例外も・関門② 3回目）。final が通った後は Worker が放している
//   設計105 改訂7：重い関数が同じ実行の中に残す結果の形（切り替えのコマンドが文でなくこれで判定する）。{kind, ok|done, …}
var _LB_RESV_LAST = null;
function lbResvExport(args) {
  var held = { runId: null };
  _LB_RESV_LAST = { kind: 'export', done: false };
  try { return _lbResvExportInner(args, held); }
  catch (e) {
    var rel = '';
    if (held.runId) { try { var rr = _lbResvPost('/resv/import', { runId: held.runId, release: true }); rel = rr.success ? '・印を放した' : '・印は15分で切れる'; } catch (eR) { rel = '・印は15分で切れる'; } }
    return '取り込み: 例外で止まりました（' + _lbResvErrName(e) + '）' + rel + '。同じ runId・fromPart で頼み直せる（' + LB_RESV.LAST_RUN_PROP + '）';
  }
}
function _lbResvExportInner(args, held) {
  var a = args || {}, t0 = Date.now(), now = new Date();
  var runId = a.runId ? String(a.runId) : ('R' + Utilities.formatDate(now, SETTINGS.TIMEZONE, 'yyyyMMddHHmmss') + '_' + Utilities.getUuid().slice(0, 8));
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(runId)) return '取り込み: runId の形が違います';
  var from = (a.fromPart == null) ? 0 : a.fromPart;
  if (!(typeof from === 'number' && isFinite(from) && Math.floor(from) === from && from >= 0)) return '取り込み: fromPart の形が違います（0 以上の整数）';
  //   ★回と進み（fromPart）を残す。残せなければ始めない（6分で切られたときに続きの runId を失わない・関門② 2回目）
  function note(p) { PropertiesService.getScriptProperties().setProperty(LB_RESV.LAST_RUN_PROP, JSON.stringify({ runId: runId, at: Date.now(), fromPart: p })); }
  try { note(from); } catch (eP) { return '取り込み: 回を残せないので始めません（' + _lbResvErrName(eP) + '）'; }
  var st = _lbResvPost('/resv/import', { runId: runId, start: true });
  if (!st.success) return '取り込み: 始められません（' + st.code + '）';
  held.runId = runId;
  //   途中で止めるときは印を放す（他の回・reset・truth を15分待たせない。続きは同じ runId の start で取り直す）
  //   印を放す（結果を文にする。放せなければ15分で切れる＝そう書く）
  var release = function () {
    var ok = false;
    try { ok = !!_lbResvPost('/resv/import', { runId: runId, release: true }).success; } catch (eR) { ok = false; }
    held.runId = null;   // 放す試みは1回だけ（外側の catch でもう一度試さない）
    return ok ? '印を放した' : '印を放せない（15分で切れる）';
  };
  var cont = function (p, why) {
    try { note(p); } catch (eN) {}
    var rel = release();
    _LB_RESV_LAST = { kind: 'export', done: false, runId: runId, fromPart: p };
    return '取り込み: 途中（' + why + '・' + rel + '）。続き：quotaBuild {"resv":"export","runId":"' + runId + '","fromPart":' + p + '}';
  };
  var src = _lbResvReadSources();
  if (!src.ledger) return cont(from, '台帳が読めない・何も送っていない');
  if (Date.now() - t0 > LB_RESV.PREP_BUDGET_MS) return cont(from, '台帳を読んだ時点で時間切れ・何も送っていない');
  var cals = _lbResvReadCalendars(now);
  if (Date.now() - t0 > LB_RESV.PREP_BUDGET_MS) return cont(from, 'カレンダーを読んだ時点で時間切れ・何も送っていない');
  var match = _lbResvMatchEvents(src.ledger, cals, now);
  var calItems = _lbResvCalendarOnly(src.ledger, cals, now);
  if (Date.now() - t0 > LB_RESV.PREP_BUDGET_MS) return cont(from, '照らし合わせの時点で時間切れ・何も送っていない');
  var ctx = { sessionMin: SETTINGS.SESSION_MINUTES, trialMin: SETTINGS.TRIAL_SESSION_MINUTES || SETTINGS.SESSION_MINUTES };
  var parts = [], i, k;
  for (i = 0; i < src.ledger.length; i += LB_RESV.PART_ROWS) {
    var rows = [];
    for (k = i; k < Math.min(i + LB_RESV.PART_ROWS, src.ledger.length); k++) {
      var m = match.byRow[k];
      var row = { rowNo: k + 2, cells: _lbResvLedgerCells(src.ledger[k]) };
      if (m && m.tr) { try { row.trainerEventId = String(m.tr.getId()); } catch (eId) {} }
      rows.push(row);
    }
    parts.push({ kind: 'ledger', rows: rows });
  }
  for (i = 0; i < calItems.length; i += LB_RESV.PART_ROWS) {
    parts.push({ kind: 'calendar', rows: calItems.slice(i, i + LB_RESV.PART_ROWS).map(function (it, j) { return { rowNo: i + j + 1, item: it }; }) });
  }
  function sheetParts(kind, vals) {
    for (var p = 0; p < (vals || []).length; p += LB_RESV.PART_ROWS) {
      var rs = [];
      for (var q = p; q < Math.min(p + LB_RESV.PART_ROWS, vals.length); q++) rs.push({ rowNo: q + 2, cells: vals[q].map(_lbResvSheetMs) });
      parts.push({ kind: kind, rows: rs });
    }
  }
  //   transfer_credits：customer_id と note は文字、日付は ms
  sheetParts('tcredit', (src.tc || []).map(function (r) { return [_lbResvTrim(r[0]), r[1], r[2], r[3], _lbResvTrim(r[4]), String(r[5] == null ? '' : r[5])]; }));
  sheetParts('cnote', (src.cn || []).map(function (r) {
    return [_lbResvTrim(r[0]), r[1], r[2], _lbResvTrim(r[3]), _lbResvTrim(r[4]), String(r[5] == null ? '' : r[5]), String(r[6] == null ? '' : r[6]),
            String(r[7] == null ? '' : r[7]), String(r[8] == null ? '' : r[8]), String(r[9] == null ? '' : r[9]), String(r[10] == null ? '' : r[10]),
            _lbResvCellText(r[11]), String(r[12] == null ? '' : r[12]), _lbResvCellText(r[13])];
  }));
  if (from > parts.length) return cont(0, 'fromPart（' + from + '）が part の数（' + parts.length + '）より大きい・何も送っていない');
  var skipped = {}, rowNos = {}, shapes = {}, written = 0, noteOther = 0, noSource = 0, rejected = [];
  for (var p = from; p < parts.length; p++) {
    if (Date.now() - t0 > LB_RESV.TIME_BUDGET_MS) {
      return cont(p, p + '/' + parts.length + ' part') + '\n書いた ' + written + '・書かなかった ' + _lbResvFmtCounts(skipped);
    }
    var res = _lbResvPost('/resv/import', { runId: runId, part: p, kind: parts[p].kind, rows: parts[p].rows, ctx: ctx });
    if (!res.success) {
      if (res.code === 'TRUTH_IS_D1' || res.code === 'RUN_BUSY') return cont(p, '止めました ' + res.code + '・part ' + p);
      //   ★丸ごと書かなかった part があれば、そこで止める（後ろの part を送って final にしない＝進みがその part を飛び越えない・関門② 3回目）
      rejected.push(parts[p].kind + '#' + p + ':' + res.code + (res.constraint ? '(' + res.constraint + ')' : '') + (res.rows ? ' 行' + res.rows.join(',') : ''));
      return cont(p, '丸ごと書かなかった part ' + rejected.join(' / ') + '・台帳を直してから頼み直す') + '\n書いた ' + written + '・書かなかった ' + (_lbResvFmtCounts(skipped) || 'なし');
    }
    written += res.written || 0; noteOther += res.noteOther || 0; noSource += res.noSource || 0;
    for (var c in (res.skipped || {})) skipped[parts[p].kind + ':' + c] = (skipped[parts[p].kind + ':' + c] || 0) + res.skipped[c];
    for (var c2 in (res.skipRows || {})) {
      var key = parts[p].kind + ':' + c2; rowNos[key] = (rowNos[key] || []).concat(res.skipRows[c2]).slice(0, LB_RESV.ROWNO_MAX);
    }
    for (var s in (res.overlapShapes || {})) shapes[s] = (shapes[s] || 0) + res.overlapShapes[s];
    //   進みを part ごとに残す（6分で切られても、そこから頼み直せる。送り直しは冪等）。残せなければ止める
    try { note(p + 1); } catch (eN2) { return cont(p + 1, '進みを残せない（' + _lbResvErrName(eN2) + '）'); }
  }
  var byStatus = {};
  for (i = 0; i < src.ledger.length; i++) { var sv = 'ledger_' + (_lbResvTrim(src.ledger[i][6]) || 'empty').replace(/[^a-z_]/g, '_'); byStatus[sv] = (byStatus[sv] || 0) + 1; }
  var counts = Object.assign({ ledger_rows: src.ledger.length, tc_rows: (src.tc || []).length, cn_rows: (src.cn || []).length,
    cal_items: calItems.length, cal_trial: calItems.trialCount || 0, trainer_ev_matched: match.counts.tr_matched, part_rejected: rejected.length }, byStatus);
  var fin = _lbResvPost('/resv/import', { runId: runId, final: true, srcFp: _lbResvSourceFp(src), ledgerRows: src.ledger.length, counts: counts });
  var finRel = '';
  if (fin.success) held.runId = null;           // final が印を放した
  else finRel = '・' + release();
  var skipN = 0; for (var sk in skipped) skipN += skipped[sk];
  _LB_RESV_LAST = { kind: 'export', done: !!fin.success, runId: runId, fromPart: fin.success ? null : parts.length, skipped: skipN, rejected: rejected.length };
  var out = ['取り込み ' + LB_RESV.BUILD + ' run=' + runId + (fin.success ? ' 完了' : ' final 失敗（' + fin.code + finRel + '）'),
    '送った: ' + _lbResvFmtCounts(counts),
    '書いた行: ' + written + '・手書きの備考（?other）: ' + noteOther + '・source の無い振替権: ' + noSource,
    '書かなかった: ' + (_lbResvFmtCounts(skipped) || 'なし'),
    '重なりの形（12/1 以降）: ' + (_lbResvFmtCounts(shapes) || 'なし'),
    '書かなかった行番号（理由ごと最大' + LB_RESV.ROWNO_MAX + '）: ' + (JSON.stringify(rowNos)),
    '丸ごと書かなかった part: ' + (rejected.join(' / ') || 'なし')];
  if (fin.success && fin.counts) out.push('D1 にあって今回出てこなかった台帳の行（stale_d1_only）: ' + fin.counts.stale_d1_only);
  return out.join('\n');
}

// ---- ⑤ 照合（設計69 §5）：Worker の逆変換（/resv/rows）と台帳の生のセルを比べる -----------------
function _lbResvFetchAll(what, deadline) {
  var rows = [], head = null;
  for (var p = 0; p < 200; p++) {
    if (deadline && Date.now() > deadline) throw new Error('RESV_TIME_BUDGET');
    var r = _lbResvPost('/resv/rows', { what: what, part: p });
    if (!r.success) throw new Error('rows ' + what + ' ' + r.code);
    if (!head) head = r;
    rows = rows.concat(r.rows || []);
    if (!r.more) break;
  }
  return { head: head, rows: rows };
}
//   設計105 改訂8：Worker が作った予約の記録日時。D1 は ms、台帳は GAS が JST の 'yyyy/MM/dd HH:mm' で書いた文字（シートが日付に読み替えれば Date）。
//   どちらも JST の分までの文字にして比べる（数字の ms・読めない値はそのままの文字＝合わない側）
function _lbResvRecordedText(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? 'NaN' : Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm');
  return _lbResvTrim(v);
}
// 台帳の1行と、D1 の逆変換の1行を比べ、違う列の番号を返す
function _lbResvDiffCols(raw, d) {
  var out = [], row = d.row;
  if (_lbResvStartMs(raw[0]) !== row[0]) out.push(0);
  if (_lbResvTrim(raw[2]) !== String(row[2])) out.push(2);
  if (_lbResvTrim(raw[4]) !== String(row[4])) out.push(4);
  if (_lbResvTrim(raw[6]) !== String(row[6])) out.push(6);
  if (_lbResvCellText(raw[7]) !== String(row[7])) out.push(7);
  if (d.noteOther) {   // 手書きの備考は写していない＝'|' より前（予約ID）だけ比べる
    if (_lbResvTrim(_lbResvCellText(raw[8]).split('|')[0]) !== _lbResvTrim(String(row[8]).split('|')[0])) out.push(8);
  } else if (_lbResvCellText(raw[8]) !== String(row[8])) out.push(8);
  if (_lbResvCellText(raw[9]) !== String(row[9])) out.push(9);
  if (d.origin === 'worker') { if (_lbResvRecordedText(raw[10]) !== _lbResvRecordedText(row[10] === '' ? '' : new Date(Number(row[10])))) out.push(10); }
  else if (_lbResvCellText(raw[10]) !== String(row[10])) out.push(10);
  if (_lbResvTrim(raw[11]) !== String(row[11])) out.push(11);
  if (_lbResvTrim(raw[12]) !== String(row[12])) out.push(12);
  if (_lbResvCellText(raw[13]) !== String(row[13])) out.push(13);
  var att = (raw[14] === '' || raw[14] == null) ? 1 : Number(raw[14]);
  if (att !== Number(row[14])) out.push(14);
  //   設計92：16列目（空欄⇔NULL）。逆変換が15要素（古い Worker）なら比べない
  if (row.length > 15) {
    var lr = (raw[15] === '' || raw[15] == null) ? '' : String(raw[15]).replace(/^\s+|\s+$/g, '');
    var ld = (row[15] === '' || row[15] == null) ? '' : String(row[15]);
    if (lr !== ld) out.push(15);
  }
  return out;
}
//   ★時間の予算（関門② 中）：読み取りの途中で予算を超えたら保存せずに止める（ok を残さない＝安全側・ScriptLock を長く持たない）
//   ★設計105 改訂5 V-3：段ごとの所要（秒）を結果に出す（成功・時間切れ・例外の3つとも）。合否には使わない（時間切れは ok を残さない＝今のまま）
function lbResvReconcile(args) {
  var tm = _lbResvTimer();
  _LB_RESV_LAST = { kind: 'reconcile', ok: null };
  try { return _lbResvReconcileInner(args, Date.now() + LB_RESV.TIME_BUDGET_MS, tm); }
  catch (e) {
    if (String(e && e.message) === 'RESV_TIME_BUDGET') _LB_RESV_LAST = { kind: 'reconcile', ok: null, timeout: true };
    if (String(e && e.message) === 'RESV_TIME_BUDGET') return '照合: 時間切れ（保存していない・ok を残していない）。行数が増えたら分けて照らす作りに直す\n' + tm.line('切れた段');
    return '照合: 例外で止まりました（' + _lbResvErrName(e) + '・保存していない）\n' + tm.line('止まった段');
  }
}
//   段の時計：mark(段) で前の段を閉じて次の段を始める。line() で「所要（秒）: 段=秒 …」と、今いる段の名前
function _lbResvTimer() {
  var t = Date.now(), cur = '始め', at = t, out = [];
  return {
    mark: function (name) { var n = Date.now(); out.push(cur + '=' + ((n - at) / 1000).toFixed(1)); cur = name; at = n; },
    line: function (label) { var n = Date.now(); return '所要（秒）: ' + out.concat([cur + '=' + ((n - at) / 1000).toFixed(1)]).join(' ') + '・計 ' + ((n - t) / 1000).toFixed(1) + (label ? '・' + label + ' ' + cur : ''); }
  };
}
function _lbResvReconcileInner(args, deadline, tm) {
  tm = tm || _lbResvTimer();
  var now = new Date(), seqS = _lbResvSeq();
  function chk() { if (Date.now() > deadline) throw new Error('RESV_TIME_BUDGET'); }
  tm.mark('台帳');
  var src = _lbResvReadSources();
  if (!src.ledger) return '照合: 台帳が読めません';
  chk();
  var fpS = _lbResvSourceFp(src);
  chk();
  tm.mark('D1の4表');
  var B = _lbResvFetchAll('bookings', deadline), S = _lbResvFetchAll('skips', deadline), T = _lbResvFetchAll('tcredit', deadline), C = _lbResvFetchAll('cnote', deadline);
  if (Date.now() > deadline) throw new Error('RESV_TIME_BUDGET');
  var head = B.head;
  if (!head.runId || !head.runFinished) return '照合: 完了した取り込みの回がありません（取り込みを先に）';
  var counts = { match: 0, missing_in_d1: 0, d1_only: 0, dup_ledger_id: 0 }, rowNos = {};
  function bump(k, rowNo) { counts[k] = (counts[k] || 0) + 1; if (rowNo != null) { var a = rowNos[k] = rowNos[k] || []; if (a.length < LB_RESV.ROWNO_MAX) a.push(rowNo); } }
  var d1 = {}, skip = {};
  for (var i = 0; i < B.rows.length; i++) d1[B.rows[i].rid] = B.rows[i];
  for (i = 0; i < S.rows.length; i++) if (S.rows[i].kind === 'ledger') skip[S.rows[i].rid] = S.rows[i].code;
  var seen = {}, t0 = _lbResvToday0(now).getTime();
  var b1End = {};
  tm.mark('カレンダー');
  var cals = _lbResvReadCalendars(now);
  chk();
  tm.mark('台帳の突き合わせ');
  if (cals.b1) for (i = 0; i < cals.b1.length; i++) { try { b1End[_lbResvNormEv(cals.b1[i].getId())] = cals.b1[i].getEndTime().getTime(); } catch (e) {} }
  for (i = 0; i < src.ledger.length; i++) {
    if (i % 200 === 0) chk();
    var raw = src.ledger[i], rid = _lbResvRowId(raw), rowNo = i + 2;
    if (seen[rid]) { bump('dup_ledger_id', rowNo); continue; }
    seen[rid] = 1;
    var d = d1[rid];
    //   ★設計105 改訂8：Worker が作った予約（origin=worker・d1 の間に GAS が同じ ID で台帳へ書いた行）も比べる＝再開の後も §5-3 の戻しが通る
    if (!d || (d.origin !== 'ledger' && d.origin !== 'worker')) { if (skip[rid]) bump('skipped:' + skip[rid], rowNo); else bump('missing_in_d1', rowNo); continue; }
    var diff = _lbResvDiffCols(raw, d);
    if (d.noteOther) bump('note_other', null);
    if (diff.length) { for (var q = 0; q < diff.length; q++) bump('field:' + diff[q], rowNo); continue; }
    //   導出した列の性質（逆変換では戻せない列を別のコードで確かめる・関門① 指摘7）
    var bt = String(raw[13] == null ? '' : raw[13]), ch = String(raw[9] == null ? '' : raw[9]);
    var wantKind = bt.indexOf('体験') >= 0 ? 'trial' : (ch === 'transfer' ? 'transfer' : 'normal');
    if (d.kind !== wantKind) bump('prop:kind', rowNo);
    if (d.origin === 'ledger' && d.ps !== 'unknown') bump('prop:payment_status', rowNo);   // Worker の行は Worker が決めた支払いの状態（取り込みの変換の確かめではない）
    var sMs = d.row[0], online = bt.indexOf('オンライン') >= 0;
    if ((d.occF === 0) !== (online && sMs < now.getTime())) bump('prop:occupancy', rowNo);
    if (sMs >= t0 && String(d.row[6]) === 'confirmed' && d.b1) {
      var e = b1End[_lbResvNormEv(d.b1)];
      if (e == null || e !== d.end) bump('prop:end_mismatch', rowNo);
    }
    bump('match', null);
  }
  //   Worker の行で台帳に載るのは会員の予約（normal・transfer）だけ（枠・ブロック・体験は台帳に行が無い＝カレンダーだけの照合で見る）
  for (var r2 in d1) if ((d1[r2].origin === 'ledger' || (d1[r2].origin === 'worker' && (d1[r2].kind === 'normal' || d1[r2].kind === 'transfer'))) && !seen[r2]) bump('d1_only', null);
  //   カレンダーにだけある予定：件数で比べる
  chk();
  tm.mark('カレンダーだけ');
  var calItems = _lbResvCalendarOnly(src.ledger, cals, now);
  _lbResvCalCompare(calItems, d1, t0, bump);
  //   設計105 改訂5：招待の体験も calItems に入る（trial_skipped は無い・ok を妨げない鍵に足さない）
  //   振替権・キャンセルの記録
  tm.mark('振替権と記録');
  var tc = {}; for (i = 0; i < T.rows.length; i++) tc[T.rows[i].id] = T.rows[i];
  var tcSeen = {};
  for (i = 0; i < (src.tc || []).length; i++) {
    var tr = src.tc[i], s4 = _lbResvTrim(tr[4]), id = s4 ? 'TC' + s4 : 'TC_ROW' + (i + 2);
    if (!s4) bump('tc_no_source', null);
    tcSeen[id] = 1;
    var dt = tc[id];
    if (!dt) { bump('tc_missing', i + 2); continue; }
    var want = [_lbResvTrim(tr[0]), _lbResvSheetMs(tr[1]), _lbResvSheetMs(tr[2]), _lbResvSheetMs(tr[3]), s4, String(tr[5] == null ? '' : tr[5])];
    if (JSON.stringify(want) !== JSON.stringify(dt.row)) bump('tc_field', i + 2); else bump('tc_match', null);
  }
  for (var t3 in tc) if ((tc[t3].origin === 'sheet' || tc[t3].origin === 'worker') && !tcSeen[t3]) bump('tc_d1_only', null);
  var cn = {}; for (i = 0; i < C.rows.length; i++) cn[C.rows[i].id] = C.rows[i];
  var cnSeen = {};
  for (i = 0; i < (src.cn || []).length; i++) {
    var cr = src.cn[i], cid0 = _lbResvTrim(cr[0]);
    if (!cid0) { bump('cn_no_id', null); continue; }
    cnSeen[cid0] = 1;
    var dc = cn[cid0];
    if (!dc) { bump('cn_missing', i + 2); continue; }
    var wantC = [cid0, _lbResvSheetMs(cr[1]), _lbResvSheetMs(cr[2]), _lbResvTrim(cr[3]), _lbResvTrim(cr[4])];
    for (var z = 5; z < 14; z++) wantC.push(z === 11 || z === 13 ? _lbResvCellText(cr[z]) : String(cr[z] == null ? '' : cr[z]));
    if (JSON.stringify(wantC) !== JSON.stringify(dc.row)) bump('cn_field', i + 2); else bump('cn_match', null);
  }
  for (var c3 in cn) if ((cn[c3].origin === 'sheet' || cn[c3].origin === 'worker') && !cnSeen[c3]) bump('cn_d1_only', null);
  //   引当の集合（Worker の SQL・/resv/rows の head.props）
  var pr = head.props || {};
  for (var pk in pr) counts[pk === 'cq_no_alloc' ? 'overage_diff' : 'prop:' + pk] = pr[pk];
  chk();
  tm.mark('台帳の読み直し');
  var src2 = _lbResvReadSources();
  chk();
  var fpE = _lbResvSourceFp(src2), seqE = _lbResvSeq();
  chk();
  var nTotal = src.ledger.length;
  tm.mark('保存');
  var save = _lbResvPost('/resv/check', { kind: 'reconcile', runId: head.runId, dataRev: head.dataRev, seqStart: seqS, seqEnd: seqE,
    fpStart: fpS, fpEnd: fpE, nTotal: nTotal, counts: counts });
  _LB_RESV_LAST = { kind: 'reconcile', ok: save.success ? Number(save.ok) : null, missing: counts.missing_in_d1 || 0, d1only: counts.d1_only || 0 };
  return ['照合 ' + LB_RESV.BUILD + '（台帳 ' + nTotal + ' 行）' + (save.success ? ' ok=' + save.ok : ' 保存できず（' + save.code + '）'),
    _lbResvFmtCounts(counts), '通し番号 ' + seqS + '→' + seqE + '・指紋 ' + (fpS === fpE ? '同じ' : '違う'),
    '行番号（最大' + LB_RESV.ROWNO_MAX + '）: ' + JSON.stringify(rowNos), tm.line('')].join('\n');
}

// ---- ④ 比較・⑥ 自分の予定の数（Worker が数え、GAS が台帳の指紋と通し番号で挟んで保存する）-----------
function lbResvCompare(args) {
  _LB_RESV_LAST = { kind: 'compare', ok: null };
  var seqS = _lbResvSeq(), fpS = _lbResvSourceFp(_lbResvReadSources());
  var counts = { match: 0, not_compared: 0, diff: 0 }, mm = {}, off = 0, head = null, total = 0;
  for (var guard = 0; guard < 500 && off != null; guard++) {
    var r = _lbResvPost('/resv/compare-calc', { offset: off, limit: 20 });
    if (!r.success) return '比較: 止めました（' + r.code + '）';
    if (!head) head = r;
    if (r.dataRev !== head.dataRev || r.runId !== head.runId) counts.not_compared += 1;
    total = r.nTotal;
    for (var k in r.counts) counts[k] = (counts[k] || 0) + r.counts[k];
    for (var h in (r.mm || {})) mm[h] = r.mm[h];
    off = r.next;
  }
  //   ★設計105 改訂7 関門②：上限（500回×20人）で打ち切ったら、残りを比べていない＝ok にしない（not_compared は ok を妨げる鍵）
  if (off != null) counts.not_compared += 1;
  if (!head || !head.runId) return '比較: 取り込みの回がありません';
  var fpE = _lbResvSourceFp(_lbResvReadSources()), seqE = _lbResvSeq();
  var save = _lbResvPost('/resv/check', { kind: 'compare', runId: head.runId, dataRev: head.dataRev, seqStart: seqS, seqEnd: seqE,
    fpStart: fpS, fpEnd: fpE, nTotal: total, counts: counts, mm: mm });
  _LB_RESV_LAST = { kind: 'compare', ok: save.success ? Number(save.ok) : null };
  return '比較 ' + LB_RESV.BUILD + '（会員 ' + total + '）' + (save.success ? ' ok=' + save.ok + ' ' + _lbResvFmtCounts(save.counts) : ' 保存できず（' + save.code + '）')
    + '\n材料が揃っていた: ' + (head.ready ? 'はい' : 'いいえ') + '・通し番号 ' + seqS + '→' + seqE + '・指紋 ' + (fpS === fpE ? '同じ' : '違う');
}
function lbResvOwncopy(args) {
  _LB_RESV_LAST = { kind: 'owncopy', ok: null };
  var seqS = _lbResvSeq(), fpS = _lbResvSourceFp(_lbResvReadSources());
  var r = _lbResvPost('/resv/owncopy-status', {});
  if (!r.success) return 'owncopy: 止めました（' + r.code + '）';
  var fpE = _lbResvSourceFp(_lbResvReadSources()), seqE = _lbResvSeq();
  if (!r.runId) return 'owncopy: 取り込みの回がありません ' + _lbResvFmtCounts(r.counts);
  if (r.calGen == null) return 'owncopy: カレンダーの世代が読めません（' + r.reason + '）';
  var save = _lbResvPost('/resv/check', { kind: 'owncopy', runId: r.runId, dataRev: r.dataRev, seqStart: seqS, seqEnd: seqE,
    fpStart: fpS, fpEnd: fpE, calGen: r.calGen, nTotal: r.nTotal, counts: r.counts });
  _LB_RESV_LAST = { kind: 'owncopy', ok: save.success ? Number(save.ok) : null, counts: r.counts || {}, nTotal: r.nTotal };
  return 'owncopy ' + LB_RESV.BUILD + ' 予定 ' + r.nTotal + '・' + (r.usable ? '' : '使えない（' + r.reason + '）・') + _lbResvFmtCounts(r.counts)
    + (save.success ? ' ok=' + save.ok : ' 保存できず（' + save.code + '）');
}

// ---- ⑥ 印の付け直し（既存の予定に予約ID のタグを付ける・既定は dry）-------------------------------
//   args：{ write:true } で書く／{ clear:true, write:true } で当社のタグを外す
function lbResvTagBackfill(args) {
  var a = args || {}, now = new Date(), write = a.write === true;
  var src = _lbResvReadSources();
  if (!src.ledger) return '付け直し: 台帳が読めません';
  var cals = _lbResvReadCalendars(now);
  var n = { b1_set: 0, tr_set: 0, already: 0, cleared: 0, failed: 0 };
  if (a.clear) {
    var all = [].concat(cals.b1 || []);
    for (var t in cals.trainers) all = all.concat(cals.trainers[t] || []);
    for (var i = 0; i < all.length; i++) {
      if (!_lbResvTagOf(all[i])) continue;
      if (write) { try { all[i].deleteTag(LB_RESV.TAG); n.cleared++; } catch (e) { n.failed++; } } else n.cleared++;
    }
    return '付け直し（外す・' + (write ? '書いた' : 'dry') + '）: ' + _lbResvFmtCounts(n);
  }
  var m = _lbResvMatchEvents(src.ledger, cals, now);
  for (var k in m.byRow) {
    var x = m.byRow[k];
    if (!LB_RESV.SRC_RID_RE.test(x.rid)) { n.failed++; continue; }
    var evs = [['b1_set', x.b1], ['tr_set', x.tr]];
    for (var j = 0; j < evs.length; j++) {
      var ev = evs[j][1]; if (!ev) continue;
      if (_lbResvTagOf(ev) === x.rid) { n.already++; continue; }
      if (write) { try { ev.setTag(LB_RESV.TAG, x.rid); n[evs[j][0]]++; } catch (e2) { n.failed++; } } else n[evs[j][0]]++;
    }
  }
  return '付け直し（' + (write ? '書いた' : 'dry') + '）: ' + _lbResvFmtCounts(n) + '・照らした結果: ' + _lbResvFmtCounts(m.counts);
}

function lbResvStatusText() {
  var r = _lbResvPost('/resv/status', {});
  if (!r.success) return '状態: 読めません（' + r.code + '）';
  return ['状態 ' + LB_RESV.BUILD + ' / Worker ' + r.build, 'truth=' + r.truth + ' busy=' + r.busy + ' data_rev=' + r.dataRev,
    '最新の回: ' + JSON.stringify(r.latest), '検査: ' + JSON.stringify(r.checks), 'bookings: ' + JSON.stringify(r.bookings)].join('\n');
}

// 作業依頼の入口（EdgeJob.js の quotaBuild から）。★名前から関数を引かない（switch で固定）
function lbResvJob(args) {
  var a = args || {};
  switch (String(a.resv || '')) {
    case 'export':    return lbResvExport(a);
    case 'reconcile': return lbResvReconcile(a);
    case 'compare':   return lbResvCompare(a);
    case 'owncopy':   return lbResvOwncopy(a);
    case 'backfill':  return lbResvTagBackfill(a);
    case 'status':    return lbResvStatusText();
    //   取り込んだ行を捨てる（truth が ledger のときだけ Worker が受ける）。★確かめの語が要る
    case 'reset':     if (a.confirm !== 'reset') return 'reset: confirm:"reset" が要ります'; var rr = _lbResvPost('/resv/import', { reset: true }); return 'reset: ' + (rr.success ? '済み' : rr.code);
    //   truth を d1 に変えるのは S3 の切り替えの手順の中だけ（受付を止めている間）。★確かめの語が要る
    //   ★設計105 改訂7：truth を d1 にするのは切り替えのコマンド（cutover）の truth の段だけ（受付を止めずに d1 にしない）
    case 'truth':     return 'truth: 断りました。切り替えは quotaBuild {"resv":"cutover","to":"d1","confirm":"cutover"} で行います（設計105 改訂7）';
    case 'cutover':   return lbResvCutover(a);
    default:          return 'resv: 知らない作業です';
  }
}

// ⑥ カレンダー同期でタグを読むスイッチ（既定 off）。on にすると同期の送り物に srcRid が載る
function _lbCalsyncTagOn() { return _edgeProp('LB_CALSYNC_TAG') === 'on'; }
function lbCalsyncTagSetOn() { PropertiesService.getScriptProperties().setProperty('LB_CALSYNC_TAG', 'on'); Logger.log('LB_CALSYNC_TAG=on'); }
function lbCalsyncTagSetOff() { PropertiesService.getScriptProperties().deleteProperty('LB_CALSYNC_TAG'); Logger.log('LB_CALSYNC_TAG=off'); }
// ▼設計105 改訂7 切り替えのコマンド（§5-2・§5-3・§5-4）
//   作業依頼 quotaBuild {resv:'cutover', to:'d1'|'ledger', drill:true|false, confirm:'cutover'}。作業依頼は ScriptLock を持って走る（EdgeJob.js）。
//   段は LB_RESV_CUTOVER に残し、出し直すと今の段から続ける。1回の実行では、重い段は「実行の開始からの経過が上限より小さい」ときだけ始める。
//   結果の1行目は機械が読む：CUTOVER state=continue|done|stopped|refused dir= step= truth= mode= frozen_min= next=<args の JSON か ->
//   ★止まったらモードは freeze のまま（何も書かない側）。2行目から、止めたままにしたら何が残るか・戻し方を書く。件数とコードだけ
var LB_CUT = {
  PROP: 'LB_RESV_CUTOVER',
  START_BELOW_MS: { sync: 60000, drain: 120000, export: 60000, reconcile: 60000, compare: 180000, truth: 240000, verify: 270000, b_pickup: 120000, b_reconcile: 60000 },
  DRAIN_MS: 90000,
  TRIES: 3,
  REEXPORT_MS: 50 * 60000,   // 最新の回の final からこれを超えたら取り込みからやり直す（Worker の TRUTH_MAX_AGE_MS 60分より前に）
  LOG_MAX: 16
};
function _lbCutRead() {
  var raw = PropertiesService.getScriptProperties().getProperty(LB_CUT.PROP);
  if (raw == null || raw === '') return null;
  var c = JSON.parse(String(raw));   // 壊れていれば例外＝止める（外側で stopped）
  if (!c || typeof c !== 'object' || (c.dir !== 'd1' && c.dir !== 'ledger')) throw new Error('CUTOVER_RECORD_BROKEN');
  return c;
}
function _lbCutTruth() {
  var r = _lbS3Post('/resv/status', { light: true });
  return r && r.http === 200 && r.body && r.body.success === true && (r.body.truth === 'ledger' || r.body.truth === 'd1') ? r.body.truth : null;
}
function lbResvCutover(args) {
  var a = args || {}, t0 = Date.now(), lines = [];
  var to = String(a.to || ''), drill = a.drill === true;
  if (a.confirm !== 'cutover') return _lbCutOut('refused', to, drill, ['confirm:"cutover" が要ります。何もしていません']);
  if (to !== 'd1' && to !== 'ledger') return _lbCutOut('refused', to, drill, ['to は d1 か ledger です。何もしていません']);
  var ctx = { t0: t0, tok: Utilities.getUuid().slice(0, 8), last: undefined, lines: lines, to: to, drill: drill, accept: a.accept };
  try { return _lbCutRun(ctx); }
  catch (e) {
    lines.push('例外で止めました（' + (typeof _lbResvErrName === 'function' ? _lbResvErrName(e) : 'Error') + '・' + String((e && e.message) || '').replace(/[^A-Z_]/g, '').slice(0, 40) + '）');
    return _lbCutOut('stopped', to, drill, lines);
  } finally { _LB_CUTOVER_PASS = null; }
}
//   記録を書く：書く前に読み直し、前に読んだ（または自分が書いた）印と違えば止める（別の実行が進めた・関門① 中2）
function _lbCutSave(ctx, rec) {
  var cur = _lbCutRead();
  var curTok = cur ? (cur.tok || null) : null;
  if (ctx.last !== undefined && curTok !== ctx.last) throw new Error('CUT_TOKEN');
  rec.tok = ctx.tok; rec.at = Date.now();
  PropertiesService.getScriptProperties().setProperty(LB_CUT.PROP, JSON.stringify(rec));
  ctx.last = ctx.tok;
}
function _lbCutLog(rec, step, t, r) {
  rec.log = (rec.log || []).concat([{ s: step, sec: Math.round((Date.now() - t) / 1000), r: String(r).slice(0, 60) }]).slice(-LB_CUT.LOG_MAX);
}
function _lbCutMode(m) { PropertiesService.getScriptProperties().setProperty('LB_RESV_MODE', m); return _lbResvMode() === m; }
function _lbCutRun(ctx) {
  var L = ctx.lines, rec = _lbCutRead();
  ctx.last = rec ? (rec.tok || null) : null;
  var active = rec && rec.step !== 'done';
  // ---- どこから始めるか ----
  if (!active) {
    if (ctx.to === 'd1') {
      if (rec && rec.dir === 'd1') { L.push('既に切り替え済みです（D1 が正本）。何もしていません'); return _lbCutOut('done', 'd1', ctx.drill, L); }
      var tr0 = _lbCutTruth(), why = [];
      if (tr0 !== 'ledger') why.push('Worker の truth が ledger でない（' + tr0 + '）');
      if (LB_RESV_D1_READY !== true) why.push('LB_RESV_D1_READY が true でない');
      var hold = (typeof _lbReassignHoldMode === 'function') ? _lbReassignHoldMode() : 'off';
      if (hold !== 'off') why.push('LB_REASSIGN_HOLD が off でない（' + hold + '）');
      if (_lbResvMode() !== 'ledger') why.push('今のモードが ledger でない（' + _lbResvMode() + '）');
      if (why.length) { L.push('始める前の確かめで止めました（何も書いていません・受付はそのまま）：' + why.join('／')); return _lbCutOut('refused', 'd1', ctx.drill, L); }
      rec = { dir: 'd1', step: 'sync', frozenAt: Date.now(), drill: ctx.drill, tries: {}, log: [] };
      _lbCutSave(ctx, rec);
      if (!_lbCutMode('freeze')) { L.push('freeze を書いたが読み直しが合いません'); return _lbCutOut('stopped', 'd1', ctx.drill, L); }
      _lbCutLog(rec, 'freeze', ctx.t0, 'ok'); _lbCutSave(ctx, rec);
      L.push('① 受付を止めました（freeze）・② 作業依頼のロックの中で書いた');
    } else {
      if ((!rec || rec.dir === 'ledger') && _lbResvMode() === 'ledger') { L.push('切り替えていません（台帳が正本）。何もしていません'); return _lbCutOut('done', 'ledger', ctx.drill, L); }
      //   d1 で受付を再開した後の戻し／記録は戻し済みなのにモードが ledger でない（再開の書き込みの失敗）→ b_start（truth が ledger ならそのまま再開）
      rec = { dir: 'ledger', step: 'b_start', frozenAt: rec ? rec.frozenAt : null, drill: false, tries: {}, log: (rec && rec.log) || [] };
    }
  } else if (rec.dir === 'd1' && ctx.to === 'ledger') {
    //   切り替えの途中で戻す（取りやめ・または truth=d1 の後の戻し）
    rec = { dir: 'ledger', step: 'b_start', frozenAt: rec.frozenAt, drill: rec.drill, tries: {}, log: rec.log || [] };
  } else if (rec.dir === 'ledger' && ctx.to === 'd1') {   //   戻しの途中（訓練の戻しも）に d1 へは進めない（関門② 中）
    L.push('戻しの途中です。to:"ledger" で続けてください（何もしていません）');
    return _lbCutOut('stopped', 'ledger', ctx.drill, L);
  }
  //   ★続きの実行も、段を進める前に freeze を書いて読み直す（初回の freeze の書き込みが失敗していても ledger のまま進まない・関門② 重）
  if (active && !_lbCutMode('freeze')) { L.push('freeze を書いたが読み直しが合いません（段 ' + rec.step + '・何も進めていません）'); return _lbCutOut('stopped', rec.dir, rec.drill, L); }
  rec.tries = rec.tries || {};
  // ---- 段を進める ----
  for (var guard = 0; guard < 30; guard++) {
    var st = rec.step, t = Date.now(), el = t - ctx.t0;
    var lim = LB_CUT.START_BELOW_MS[st];
    if (lim != null && el > lim) { L.push('この実行はここまで（経過 ' + Math.round(el / 1000) + '秒・次は ' + st + '）'); _lbCutSave(ctx, rec); return _lbCutOut('continue', rec.dir, rec.drill, L); }
    var stop = function (msg) { _lbCutLog(rec, st, t, 'stop'); _lbCutSave(ctx, rec); L.push('止めました（段 ' + st + '）：' + msg); return _lbCutOut('stopped', rec.dir, rec.drill, L); };
    var retry = function (msg) {
      rec.tries[st] = (rec.tries[st] || 0) + 1;
      if (rec.tries[st] >= LB_CUT.TRIES) return stop(msg + '（' + LB_CUT.TRIES + '回）');
      _lbCutLog(rec, st, t, 'retry'); _lbCutSave(ctx, rec); L.push(st + '：' + msg + '・次の実行でやり直します');
      return _lbCutOut('continue', rec.dir, rec.drill, L);
    };
    var next = function (s2, note) { _lbCutLog(rec, st, t, note || 'ok'); rec.step = s2; _lbCutSave(ctx, rec); if (note) L.push(st + '：' + note); };
    switch (st) {
      case 'sync': {   // ③ カレンダーに直接入れた予定を台帳へ
        var sy = null;
        _LB_CUTOVER_PASS = 'sync';
        try { sy = syncExistingReservations(); } finally { _LB_CUTOVER_PASS = null; }
        if (!sy || sy.success !== true) return stop('カレンダーの取り込み（' + String((sy && (sy.code || sy.message)) || '不明').slice(0, 40) + '）');
        next('drain', '取り込み ' + (sy.synced || 0) + '件・未紐付け ' + (sy.unlinked || 0)); break;
      }
      case 'drain': {   // ③ 二重書きの待ちを出し切る
        var q = null;
        while (Date.now() - t < LB_CUT.DRAIN_MS) {
          q = _lbDwReadQueue();
          if (q === null) return stop('二重書きの待ち行列が読めない');
          if (!Object.keys(q).length) break;
          var dr = lbDualWriteDrain();
          if (dr && (dr.skipped || dr.allLeased)) break;
        }
        q = _lbDwReadQueue();
        if (q === null) return stop('二重書きの待ち行列が読めない');
        if (Object.keys(q).length) return retry('待ちが残る（' + Object.keys(q).length + '名）');
        next('export', '待ち 0'); break;
      }
      case 'export': {   // ③ 取り込み（全履歴）
        var ea = rec.exp && rec.exp.runId && !rec.exp.done ? { runId: rec.exp.runId, fromPart: rec.exp.fromPart || 0 } : {};
        lbResvExport(ea);
        var E = _LB_RESV_LAST || {};
        if (E.done) {
          if (E.skipped || E.rejected) return stop('取り込みで書かなかった行 ' + (E.skipped || 0) + '・丸ごと書かなかった part ' + (E.rejected || 0) + '（台帳を直してから）');
          rec.exp = { runId: E.runId, done: true, finAt: Date.now() };
          next('reconcile', '取り込み 完了'); break;
        }
        if (E.runId) {   //   途中：進んでいれば数えない（進まなければ数える）
          if (rec.exp && rec.exp.runId === E.runId && (rec.exp.fromPart || 0) >= (E.fromPart || 0)) { rec.exp.fromPart = E.fromPart || 0; return retry('取り込み 進まない（part ' + (E.fromPart || 0) + '）'); }
          rec.exp = { runId: E.runId, fromPart: E.fromPart || 0 }; _lbCutLog(rec, st, t, 'part' + (E.fromPart || 0)); _lbCutSave(ctx, rec);
          L.push('取り込み 途中（次は part ' + (E.fromPart || 0) + ' から）'); return _lbCutOut('continue', rec.dir, rec.drill, L);
        }
        return retry('取り込みを始められない');
      }
      case 'reconcile': case 'b_reconcile': {   // ④⑤ 照合（双方向）
        lbResvReconcile({});
        var R = _LB_RESV_LAST || {};
        if (R.ok === 1) { next(st === 'reconcile' ? 'compare' : 'b_truth', '照合 ok'); break; }
        if (R.timeout || R.ok == null) return retry('照合 時間切れ・保存できず');
        return stop('照合 ok=0（D1 に無い台帳の行 ' + (R.missing || 0) + '・台帳に無い D1 の行 ' + (R.d1only || 0) + '）'
          + (st === 'b_reconcile' ? '。台帳か D1 のどちらかが違っています（受付は止めたまま・照合の行番号を CEO へ）' : ''));
      }
      case 'compare': {   // ④ 比較
        lbResvCompare({});
        var C = _LB_RESV_LAST || {};
        if (C.ok === 1) { next('truth', '比較 ok'); break; }
        return retry('比較 ok=' + C.ok);
      }
      case 'truth': {   // ⑥ 切り替える（直前に owncopy を取り直す）
        var fix = (typeof _lbRaFixRead === 'function') ? _lbRaFixRead() : [];
        if (fix === null) return stop('担当替えの直し直しの記録（LB_REASSIGN_FIX）が読めない');
        if (fix.length) return stop('担当替えの直し直しの記録が ' + fix.length + '件残っている（日次で消えるのを待つか lbReassignFixClear）');
        if (rec.exp && rec.exp.finAt && Date.now() - rec.exp.finAt > LB_CUT.REEXPORT_MS) {
          if (rec.tries.reexport) return stop('取り込みから50分を超えた（2回目）');
          rec.tries.reexport = 1; rec.exp = null; rec.tries.reconcile = 0; rec.tries.compare = 0; next('export', '取り込みから50分を超えたので取り込みからやり直します'); break;
        }
        lbResvOwncopy({});
        var O = _LB_RESV_LAST || {};
        if (O.ok !== 1) return retry('owncopy ok=' + O.ok);
        rec.own = O.counts; _lbCutSave(ctx, rec);
        var tr = _lbS3Post('/resv/truth', { to: 'd1' });
        if (tr && tr.http === 200 && tr.body && tr.body.success === true) {
          _LB_RESV_TRUTH_SEEN = null; rec.truthAt = Date.now();
          next('verify', '⑥ truth=d1 にしました（受付は freeze のまま）'); break;
        }
        return retry('truth を d1 にできない（' + String((tr && tr.body && (tr.body.guard || tr.body.code)) || 'unknown').slice(0, 30) + '）');
      }
      case 'verify': {   // ⑦ もう一度読み、⑥の直前と数で比べる
        lbResvOwncopy({});
        var V = _LB_RESV_LAST || {};
        if (V.ok !== 1) return retry('owncopy ok=' + V.ok);
        if (JSON.stringify(V.counts || {}) !== JSON.stringify(rec.own || {}) && ctx.accept !== 'verify') {
          return stop('⑥の直前と自分の予定の数が違う（だれかがカレンダーを変えた疑い）。確かめてから accept:"verify" を付けて to:"d1" で続けるか、to:"ledger" で戻す');
        }
        if (rec.drill) {   // 訓練：同じ実行で戻しへ
          _lbCutLog(rec, st, t, 'ok');
          rec = { dir: 'ledger', step: 'b_pickup', frozenAt: rec.frozenAt, truthAt: rec.truthAt, drill: true, tries: {}, log: rec.log };
          _lbCutSave(ctx, rec); L.push('⑦ ok・訓練なので戻しに入ります'); break;
        }
        next('open', '⑦ ok'); break;
      }
      case 'open': {   // 受付を再開する（D1 が正本）
        rec.step = 'done'; rec.openedAt = Date.now(); _lbCutLog(rec, st, t, 'ok'); _lbCutSave(ctx, rec);
        if (!_lbCutMode('d1')) { rec.step = 'open'; _lbCutSave(ctx, rec); _lbCutMode('freeze'); return stop('d1 を書いたが読み直しが合わない（freeze に戻しました）'); }
        L.push('受付を再開しました（予約の正本は D1）');
        return _lbCutOut('done', 'd1', rec.drill, L);
      }
      case 'b_start': {   // 戻し①：受付を止める
        if (!_lbCutMode('freeze')) return stop('freeze を書いたが読み直しが合わない');
        if (!rec.frozenAt) rec.frozenAt = Date.now();
        var trb = _lbCutTruth();
        if (trb === 'ledger') { next('b_done', '正本は台帳のまま＝取りやめ'); break; }
        if (trb !== 'd1') return stop('Worker の truth が読めない');
        next('b_pickup', '受付を止めました（freeze）'); break;
      }
      case 'b_pickup': {   // 戻し③：outbox を出し切る
        var rep = { commit: 0, voided: 0, applied: 0, fail: 0, maybeLost: 0, owner: [] };
        try { if (typeof _lbS3PickupRun === 'function') _lbS3PickupRun(rep); } catch (eP) { rep.fail++; }
        var ss = _lbResvPost('/resv/status', {});
        if (!ss.success || !ss.s3) return retry('状態が読めない');
        var ob = ss.s3.outbox || {}, pend = 0;
        for (var oi = 0; oi < (ss.s3.ops || []).length; oi++) { var ph = ss.s3.ops[oi].phase; if (ph === 'confirmed' || ph === 'needs_owner') pend += Number(ss.s3.ops[oi].n) || 0; }
        if (ob.dead) return stop('後始末が dead ' + ob.dead + '件（一覧は日次点検の要対応）');
        if (ob.pending || ob.running || pend) return retry('後始末の残り pending ' + (ob.pending || 0) + '・running ' + (ob.running || 0) + '・確認中の op ' + pend);
        next('b_reconcile', '後始末 0'); break;
      }
      case 'b_truth': {   // 戻し⑥
        var tl = _lbS3Post('/resv/truth', { to: 'ledger' });
        if (tl && tl.http === 200 && tl.body && tl.body.success === true) { _LB_RESV_TRUTH_SEEN = null; next('b_done', 'truth=ledger にしました'); break; }
        rec.step = 'b_pickup';
        return retry('truth を ledger にできない（' + String((tl && tl.body && (tl.body.guard || tl.body.code)) || 'unknown').slice(0, 30) + '）');
      }
      case 'b_done': {   // 戻し⑦：受付を再開する（台帳が正本）
        rec = { dir: 'ledger', step: 'done', frozenAt: rec.frozenAt, truthAt: rec.truthAt, openedAt: Date.now(), drill: rec.drill, log: rec.log };
        _lbCutLog(rec, 'b_done', t, 'ok'); _lbCutSave(ctx, rec);
        if (!_lbCutMode('ledger')) { _lbCutMode('freeze'); L.push('ledger を書いたが読み直しが合わない（freeze に戻しました）'); return _lbCutOut('stopped', 'ledger', rec.drill, L); }
        L.push('受付を再開しました（予約の正本は台帳）');
        return _lbCutOut('done', 'ledger', rec.drill, L);
      }
      default: return stop('知らない段');
    }
  }
  return _lbCutOut('stopped', rec.dir, rec.drill, L.concat(['段の数の上限']));
}
//   結果の文。1行目は機械が読む。止めたら何が残るか・戻し方を必ず書く
function _lbCutOut(state, dir, drill, lines) {
  var rec = null, truth = null, mode = '?';
  try { rec = _lbCutRead(); } catch (e) { rec = null; }
  try { truth = _lbCutTruth(); } catch (e2) { truth = null; }
  try { mode = _lbResvMode(); } catch (e3) { mode = '?'; }
  var step = rec ? rec.step : '-', d = rec ? rec.dir : (dir || '-');
  var fz = rec && rec.frozenAt ? Math.round(((rec.step === 'done' && rec.openedAt ? rec.openedAt : Date.now()) - rec.frozenAt) / 60000) : 0;
  var next = '-';
  if (state === 'continue') next = JSON.stringify({ resv: 'cutover', to: d === 'ledger' ? 'ledger' : 'd1', drill: !!(rec && rec.drill), confirm: 'cutover' });
  var out = ['CUTOVER state=' + state + ' dir=' + d + ' step=' + step + ' truth=' + truth + ' mode=' + mode + ' frozen_min=' + fz + ' next=' + next];
  out = out.concat(lines || []);
  if (rec && rec.log) out.push('段の記録: ' + rec.log.map(function (x) { return x.s + '=' + x.r + '(' + x.sec + 's)'; }).join(' '));
  if (state === 'continue') out.push('残っているもの：受付は止まったまま（freeze）。同じ依頼（next）を出すと続きから進みます');
  if (state === 'stopped' || state === 'continue') {
    if (truth === 'ledger') out.push('戻し方：{"resv":"cutover","to":"ledger","confirm":"cutover"}＝取りやめ（正本は台帳のまま・何も失われない・1回で受付を再開）');
    else if (truth === 'd1') out.push('戻し方：{"resv":"cutover","to":"ledger","confirm":"cutover"}（照合が通れば台帳に戻して再開）／続ける：原因を直して {"resv":"cutover","to":"d1","confirm":"cutover"}');
    else out.push('Worker の truth が読めません。受付は止まったまま。CTO に連絡');
  }
  return out.join('\n');
}
//   設計105 改訂8：受付を止めたまま（切り替えの記録の frozenAt から）90分を超えたらオーナーへメール（pushToEdgeLight の15分ごとに相乗り・6時間に1通まで）。
//   ★戻さない・開けない（知らせるだけ）。記録の無い freeze（食い違いで倒れた）は _lbResvMismatch が既にメールしている
var LB_CUT_WATCH = { AFTER_MS: 90 * 60000, CACHE_S: 6 * 3600 };
function lbResvFreezeWatch(nowMs) {
  var now = nowMs || Date.now();
  if (_lbResvMode() !== 'freeze') return 'not_frozen';
  var rec = null; try { rec = _lbCutRead(); } catch (e) { rec = null; }
  if (!rec || !rec.frozenAt) return 'no_record';
  var min = Math.round((now - Number(rec.frozenAt)) / 60000);
  if (now - Number(rec.frozenAt) <= LB_CUT_WATCH.AFTER_MS) return 'young';
  var cache = null;
  //   送るのは「90分を超えてから6時間ごと」の先頭の15分（pushToEdgeLight の1回分）だけ。キャッシュ（取れない・書けない）に頼らず15分ごとに送り続けない（関門② 中）。
  //   同じ15分の中の2回目はキャッシュの印で止める
  //   窓は (90分, 90分+15分]・(90分+6時間, …] のように終わりを含む＝15分ごとの実行が時計に揃っても必ず1回は窓に入る（関門② 再々）
  var after = now - Number(rec.frozenAt) - LB_CUT_WATCH.AFTER_MS - 1;
  if (after % (LB_CUT_WATCH.CACHE_S * 1000) >= 15 * 60000) return 'wait';
  var key = 'lb_frz_' + String(rec.frozenAt) + '_' + Math.floor(after / (LB_CUT_WATCH.CACHE_S * 1000));   // 6時間の回ごとの印
  try { cache = CacheService.getScriptCache(); if (cache.get(key)) return 'sent'; } catch (eC) { cache = null; }
  var ok = typeof _lbHealMail === 'function' && _lbHealMail('【要対応】予約の受付が止まったままです（' + min + '分）',
    '予約の正本の切り替え（設計105）の途中で、会員・トレーナー・LP の予約・キャンセル・変更を止めたまま ' + min + '分たちました。\n'
    + '段：' + String(rec.dir) + '/' + String(rec.step) + '\n'
    + '受付を再開するには、Mac で次を実行してください（台帳に戻して再開）：\n'
    + 'bash ~/.cache/gh-tools/gh-as.sh tokowakafitness-dev zsh ~/.cache/claude-runs/rel-cutover.zsh abort');
  if (ok && cache) { try { cache.put(key, '1', 20 * 60); } catch (eP) {} }
  return ok ? 'mailed' : 'mail_fail';
}
// ▲設計105 改訂7 切り替えのコマンドここまで
// ===== RESVTRUTH:END =====

// ===== NUMBERSFWD:BEGIN =====
// 設計84 段1：billing（請求管理 SS）が書いた2枚のシートを読み、担当名を trainer_id に置き換えて Worker へ送る（2026-12-05）
//   numbers_counts … 退避用の件数（billing が1時間ごと）→ /numbers/counts（中身の指紋が同じなら Worker は印だけ進める）
//   numbers_closed … 締めた月の明細（billing の締めの最後・numbersExportClosed）→ /numbers/closed（同じ回は送らない）
//   ★warmupCache の末尾に相乗り（トリガーを増やさない）。開始から3分を過ぎていたら見送る。例外を外へ出さない
//   ★送るのは担当（trainer_id か '?'）・種別・件数・金額・予定 ID だけ。シートに氏名の列は無い（billing が書かない）
//   ★止める：Script Property NUMBERS_SRC_SS_ID を消す（次の10分から送らない）
var LB_NUMBERS = { SRC_PROP: 'NUMBERS_SRC_SS_ID', SENT_PROP: 'LB_NUMBERS_SENT', STAT_PROP: 'LB_NUMBERS_STAT', BUDGET_MS: 3 * 60 * 1000, KEEP_DAYS: 3,
  COUNTS_SHEET: 'numbers_counts', CLOSED_SHEET: 'numbers_closed' };

/** オーナーが1回押す：請求管理 SS（＝契約の SS）を送る元として登録する。値は実行ログに末尾4文字だけ */
function lbNumbersSetSource() {
  var id = LINE_BOOKING.CONTRACT_SS_ID;
  PropertiesService.getScriptProperties().setProperty(LB_NUMBERS.SRC_PROP, id);
  Logger.log('数値の送り元を登録しました（末尾 ' + String(id).slice(-4) + '）。止めるときは lbNumbersClearSource()');
}
function lbNumbersClearSource() { PropertiesService.getScriptProperties().deleteProperty(LB_NUMBERS.SRC_PROP); Logger.log('数値の送り元を消しました'); }

/** billing の担当名（予定名の担当＝トレーナー名の最初の語）→ trainer_id。完全一致だけ・同じ名前が2人なら当てない */
function _lbNumbersTrainerMap(trainers) {
  var map = {}, dup = {};
  for (var i = 0; i < trainers.length; i++) {
    var k = String(trainers[i].name || '').split(' ')[0];
    if (!k) continue;
    if (map.hasOwnProperty(k)) dup[k] = true;
    map[k] = String(trainers[i].id);
  }
  for (var d in dup) delete map[d];
  return map;
}
function _lbNumbersTid(map, name) { var k = String(name == null ? '' : name).trim(); return map.hasOwnProperty(k) ? map[k] : '?'; }

function _lbNumbersPost(path, body) {
  var url = _edgeProp('EDGE_URL'), secret = _edgeProp('EDGE_SECRET');
  if (!url || !secret) throw new Error('EDGE_URL / EDGE_SECRET が未設定です');
  var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + path, {
    method: 'post', contentType: 'application/json', headers: { 'X-Ingest-Secret': secret }, payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), text = res.getContentText();
  var j = null; try { j = JSON.parse(text); } catch (e) { j = null; }
  if (code !== 200) throw new Error(path + ' が失敗（HTTP ' + code + '）' + (j && j.code ? '：' + j.code : ''));
  return j || {};
}
function _lbNumbersFp(rows) {
  var raw = JSON.stringify(rows.map(function (r) { return [r.mk, r.t, r.ty, r.d, r.u, r.sd].join('|'); }).sort());
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  return b.map(function (v) { var h = ((v < 0 ? v + 256 : v)).toString(16); return h.length < 2 ? '0' + h : h; }).join('');
}
/** シートの月の欄を 'YYYY-MM' に。★billing が書いた '2026-12' はスプレッドシートが日付に変えて返す（2026-12-15・12/9 から中継が毎回 BAD_ROW／BAD_HEAD で失敗していた）。
 *  日付なら日本時間の年月に・それ以外は文字のまま（形の検査は Worker が行う） */
function _lbNumbersMonthKey(v) {
  if (v && typeof v.getTime === 'function') return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM');
  return v == null ? '' : String(v);
}
/** 件数の行：担当を置き換えてから同じ (月・担当・種別) を足し合わせる（当たらない担当は '?' にまとまる） */
function _lbNumbersCountRows(vals, map) {
  var by = {}, out = [];
  for (var i = 0; i < vals.length; i++) {
    var v = vals[i]; if (!v[0]) continue;
    var r = { mk: _lbNumbersMonthKey(v[0]), t: _lbNumbersTid(map, v[1]), ty: String(v[2]), d: Number(v[3]) || 0, u: Number(v[4]) || 0, sd: Number(v[5]) || 0 };
    var k = r.mk + '|' + r.t + '|' + r.ty;
    if (by[k]) { by[k].d += r.d; by[k].u += r.u; by[k].sd += r.sd; } else { by[k] = r; out.push(r); }
  }
  return out;
}
function _lbNumbersClosedRows(vals, map) {
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var v = vals[i];
    var rk = String(v[0]);
    out.push({ n: i + 1, rk: rk, kk: String(v[1] || ''), k: String(v[2] || ''), sa: (v[3] === '' || v[3] == null) ? null : Number(v[3]),
      t: rk === 's' ? '?' : _lbNumbersTid(map, v[4]), ty: String(v[5]), a: Number(v[6]) || 1, s: Number(v[7]) || 0, rw: Number(v[8]) || 0 });
  }
  return out;
}
function _lbNumbersStat(kind) {
  try {
    var p = PropertiesService.getScriptProperties();
    var o = null; try { o = JSON.parse(p.getProperty(LB_NUMBERS.STAT_PROP) || 'null'); } catch (e) { o = null; }
    if (!o || typeof o !== 'object' || !o.d) o = { d: {} };
    var day = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    var y = o.d[day] || (o.d[day] = {});
    y[kind] = (y[kind] || 0) + 1;
    var days = Object.keys(o.d).sort(); while (days.length > LB_NUMBERS.KEEP_DAYS) delete o.d[days.shift()];
    o.at = Date.now();
    p.setProperty(LB_NUMBERS.STAT_PROP, JSON.stringify(o));
  } catch (e) {}
}

/** warmupCache の末尾から。返り値は記録の語（off／skip／done） */
function _lbNumbersForward_(startMs) {
  var id = _edgeProp(LB_NUMBERS.SRC_PROP);
  if (!id) return 'off';
  if (startMs && Date.now() - startMs > LB_NUMBERS.BUDGET_MS) { _lbNumbersStat('skip'); return 'skip'; }
  var props = PropertiesService.getScriptProperties();
  var sent = {}; try { sent = JSON.parse(props.getProperty(LB_NUMBERS.SENT_PROP) || '{}') || {}; } catch (e) { sent = {}; }
  var ss = SpreadsheetApp.openById(id);
  var map = _lbNumbersTrainerMap(CALENDAR_IDS.TRAINERS);
  // ---- 件数 ----
  try {
    var cs = ss.getSheetByName(LB_NUMBERS.COUNTS_SHEET);
    if (cs && cs.getLastRow() >= 2) {
      var h = cs.getRange(1, 1, 1, 4).getValues()[0];
      var at = Number(h[1]);
      if (String(h[0]) === 'numbers_counts' && at > 0 && String(at) !== String(sent.counts || '')) {
        var n = cs.getLastRow() - 2;
        var rows = _lbNumbersCountRows(n > 0 ? cs.getRange(3, 1, n, 6).getValues() : [], map);
        var r = _lbNumbersPost('/numbers/counts', { batchId: at, fp: _lbNumbersFp(rows), rows: rows });
        sent.counts = at;
        _lbNumbersStat(r.reused ? 'counts_reused' : (r.ignored ? 'counts_ignored' : 'counts_sent'));
      }
    }
  } catch (e) { _lbNumbersStat('counts_fail'); Logger.log('数値の件数の送信で例外: ' + String((e && e.name) || 'Error')); }
  // ---- 締めた月の明細 ----
  try {
    var ch = ss.getSheetByName(LB_NUMBERS.CLOSED_SHEET);
    if (ch && ch.getLastRow() >= 2) {
      var hd = ch.getRange(1, 1, 1, 9).getValues()[0];
      var mark = _lbNumbersMonthKey(hd[1]) + '|' + String(hd[2]);
      if (String(hd[0]) === 'numbers_closed' && Number(hd[2]) > 0 && mark !== String(sent.closed || '')) {
        var want = Number(hd[7]), m = ch.getLastRow() - 2;
        if (m !== want) { _lbNumbersStat('closed_partial'); }   // 書きかけ（行の数が1行目と違う）＝次の回にもう一度読む
        else {
          var crow = _lbNumbersClosedRows(m > 0 ? ch.getRange(3, 1, m, 9).getValues() : [], map);
          _lbNumbersPost('/numbers/closed', { monthKey: _lbNumbersMonthKey(hd[1]), batchId: Number(hd[2]), billingVersion: String(hd[3]), cutover: _lbNumbersMonthKey(hd[4] || ''),
            apply: Number(hd[5]) === 1 ? 1 : 0, closeId: String(hd[6] || ''), source: String(hd[8]) === 'export' ? 'export' : 'close', rows: crow });
          sent.closed = mark;
          _lbNumbersStat('closed_sent');
        }
      }
    }
  } catch (e2) { _lbNumbersStat('closed_fail'); Logger.log('数値の締めの送信で例外: ' + String((e2 && e2.name) || 'Error')); }
  try { props.setProperty(LB_NUMBERS.SENT_PROP, JSON.stringify(sent)); } catch (e3) {}
  return 'done';
}

/**
 * 日次点検の「数値」の段（dailyHealthCheck から）。st＝/quota/status?numbers=1 の応答・get＝Script Property の読み手
 *   返り値 [{ key, severity, count, detail }]（数と時刻だけ・名前なし）
 */
function lbNumbersDailyCheck(st, nowMs, get) {
  var out = [];
  var on = !!get(LB_NUMBERS.SRC_PROP);
  var s = (st && st.stat) || {};
  var sum = function (re) { var n = 0; for (var k in s) if (re.test(k)) n += Number(s[k] || 0); return n; };
  var all = sum(/^n_/), stale = sum(/^n_(mine|store):(stale|none)/), fb = sum(/\+fb/);
  out.push({ key: 'numbers_ok', severity: 'info', count: 1, detail: '数値：昨日 開いた ' + all + ' 回・件数が古い/無い ' + stale + ' 回・billing へ倒れた ' + fb + ' 回' });
  //   ★billing の numbersTick は1時間ごと（オーナーがエディタのトリガー画面で置く）。2時間より古い＝トリガーが無い・止まった・中継が止まった
  if (on && (!st.counts || st.counts.ageMin > 120)) out.push({ key: 'numbers_stale', severity: 'warn', count: 1, detail: '数値の件数が ' + (st.counts ? st.counts.ageMin + ' 分' : '一度も') + ' 届いていません（billing のトリガー画面の numbersTick・送り元の登録）' });
  var bad = (st.reconcile || []).filter(function (r) { return r.blocked > 0; });
  for (var i = 0; i < bad.length; i++) {
    var r = bad[i];
    out.push({ key: 'numbers_reconcile_diff', severity: 'warn', count: r.blocked, detail: Number(r.month.split('-')[1]) + '月 ' + (r.kind === 'reward' ? '報酬' : '売上') + 'の差：' + r.blocked + ' 件の区分・合計 ' + r.yen + '円・行 ' + r.rows + '件' });
  }
  if (st.countDiff && (st.countDiff.done !== 0 || st.countDiff.upcoming !== 0)) out.push({ key: 'numbers_count_diff', severity: 'warn', count: 1, detail: '件数の差（D1−billing）：済み ' + st.countDiff.done + '・予約済み ' + st.countDiff.upcoming });
  if (st.writeCapHit > 0) out.push({ key: 'numbers_write_cap', severity: 'warn', count: st.writeCapHit, detail: '数値の書き込みが1日の上限に当たり ' + st.writeCapHit + ' 回書きませんでした' });
  if (st.statFailAtLeast > 0) out.push({ key: 'numbers_stat_fail', severity: 'warn', count: st.statFailAtLeast, detail: '統計の書き込みの失敗 少なくとも ' + st.statFailAtLeast + ' 回＝その日の数は不完全' });
  if ((st.capped || []).length) out.push({ key: 'numbers_stat_capped', severity: 'info', count: st.capped.length, detail: '統計は不完全（上限）：' + st.capped.length + ' 個の数' });
  var raw = get(LB_NUMBERS.STAT_PROP), o = null; try { o = JSON.parse(raw || 'null'); } catch (e) { o = null; }
  var y = (o && o.d && o.d[Utilities.formatDate(new Date(nowMs - 86400000), 'Asia/Tokyo', 'yyyy-MM-dd')]) || {};
  var fails = Number(y.counts_fail || 0) + Number(y.closed_fail || 0);
  if (fails > 0) out.push({ key: 'numbers_fwd_fail', severity: 'warn', count: fails, detail: '数値の送信の失敗：件数 ' + Number(y.counts_fail || 0) + '・締め ' + Number(y.closed_fail || 0) + '・見送り ' + Number(y.skip || 0) });
  return out;
}
// ===== NUMBERSFWD:END =====
