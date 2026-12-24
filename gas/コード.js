// ============================================================
// TOKOWAKA 予約システム - code.gs ※JSONP対応版
// アカウント: tokowaka.fitness@gmail.com
// ============================================================

var CALENDAR_IDS = {
  CAPACITY_B1: '8b94ca044fc753d8be315cdbb318ae52f9aae985a518d0a852aa9e111aca403a@group.calendar.google.com',
  CAPACITY_1F: 'c9ba13caaee9973847a6768762582f1fc8e540aa74f648289d6e525eaae3612f@group.calendar.google.com',
  TRAINERS: [
    { id:'A', name:'中野 龍之介',  sheetName:'slots_nakano', email:'75199d0479652a61f08e044d8fab405a5e125640fcea65bdbf0fa62b8ef2a819@group.calendar.google.com', hidden:true },   // オーナー＝顧客のトレーナー選択には出さない
    { id:'B', name:'鈴木 神海感留', sheetName:'slots_suzuki', email:'4a3cfdf07eff0e3abe3b8dc32748eaa2f269ca91d0cacd45265df3e1a1f19e4a@group.calendar.google.com' },
    { id:'C', name:'沖 孟',        sheetName:'slots_oki',    email:'8549b7e79a39bf109f41a0ae75c275257ca8ae000566efb839ec89d44974a358@group.calendar.google.com' }
  ]
};

var SETTINGS = {
  SESSION_MINUTES:  60,           // 会員セッションの長さ／顧客への表示（体験も表示はこれ）
  TRIAL_SESSION_MINUTES: 90,      // 新規体験で実際に押さえる時間。カウンセリング・案内を含むため表示より長く確保する（2026-09-25 オーナー指示）
  TRIAL_SHOWN_MINUTES: 75,        // 体験をお客様・スタッフに見せる長さ（開始＋75分を目安・2026-12-08 オーナー決定・設計92）。★表示だけ：押さえる時間・枠・カレンダー・台帳には使わない。モニター（/monitor/）は時間割が60分なので今のまま
  INTERVAL_MINUTES: 60,   // 9月1日以降の刻み（毎時ちょうど・7:00,8:00…）※吸着統合で未使用
  PICKER_STEP_MINUTES: 15,   // 空きブロック内の開始時刻の刻み（顧客が任意の開始を選べる・15分単位）
  HOURLY_FROM: '2026/09/01',   // この日以降の予約枠は毎時ちょうど。それ以前（移行期＝8月中）は15分刻み（既存の任意時刻予約に噛み合わせる）
  BOOKING_LEAD_MINUTES: 180,   // 当日予約は開始3時間前で締め切る（直前予約の防止）
  MORNING_UNTIL_HOUR: 12,          // 「午前枠」の定義＝この時刻より前に始まる枠（12＝正午前が午前扱い）
  MORNING_PREV_DEADLINE_HOUR: 22,  // 午前枠は前日この時刻で締め切る。トレーナーが前夜に翌日の朝を確定できるようにするため（0で無効化＝従来の3時間前のみ）
  BUSINESS_START:   7,
  BUSINESS_END:     24,
  SYNC_DAYS:        30,
  WORKING_DAYS:     [0,1,2,3,4,5,6],
  TIMEZONE:         'Asia/Tokyo',
  GYM_NAME:         'パーソナルジムTOKOWAKA 吉祥寺',
  GYM_ADDRESS:      '東京都武蔵野市吉祥寺東町2丁目17-7 VILLA BUONAMICO 103',
  /* 公式LINE。2026-10-16 に旧 @448ftsdc から差し替え（オーナー確認済み） */
  LINE_URL:         'https://lin.ee/U8oLJPT',
  GYM_PHONE:        '070-3549-8168',
  CACHE_KEY:        'available_slots_v1',
  CACHE_SECONDS:    660,
  SPREADSHEET_ID:   '1X3I2Q2ICd02yC8kxuEYKlbTGTWyoKIvsv87NL2bYol0',
  SHEET_NAME:       'slots'
};

// ── LINE設定 ──
var LINE_CONFIG = {
  TOKEN:    PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN'),
  GROUP_ID: 'Cf9c97e22f3e375940a96e80d5f53623c'
};

// ── APIエントリーポイント（JSONP対応）──
function doGet(e) {
  var params    = e && e.parameter ? e.parameter : {};
  var action    = params.action   || '';
  var trainerId = params.trainer  || '';
  var callback  = params.callback || ''; // JSONP用

  // ── LINE予約LIFF（会員向けミニアプリ）── ※既存の web体験予約(action系)には影響しない
  if (params.view === 'liff') {
    var tpl = HtmlService.createTemplateFromFile('LiffApp');
    tpl.liffId = PropertiesService.getScriptProperties().getProperty('LINE_LIFF_ID') || '';
    return tpl.evaluate()
      .setTitle('TOKOWAKA予約')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  var result;
  try {
    if      (action === 'ping')            { result = { ok:true, ts:new Date().getTime() }; }
    else if (action === 'getSlots')        { result = getCachedSlots(trainerId); }
    else if (action === 'makeReservation') { result = makeReservation(JSON.parse(params.params || '{}')); }
    else if (action.indexOf('line_') === 0){ result = handleLineGet(params); }  // LINE予約(LIFF)のJSONP窓口 → LineBooking.js
    else if (action.indexOf('ma_') === 0)  { result = maHandleGet(params); }    // meal-ai グラフLIFF の窓口 → MealAi.js
    else                                   { result = { error: 'unknown action' }; }
  } catch(err) {
    result = { error: err.message };
  }
  var json = JSON.stringify(result);
  // callbackがある場合はJSONP形式（インアプリブラウザ対応）
  if (callback) {
    return ContentService.createTextOutput(callback + '(' + json + ')')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json)
    .setMimeType(ContentService.MimeType.TEXT);
}

// ── 空き枠専用の「公開SS」を自動作成（個人情報なし）──
// オーナーがGASエディタで1回だけ実行する。作成後、IDが Script Properties に登録される。
function setupPublicSlotsSpreadsheet() {
  var props = PropertiesService.getScriptProperties();
  var existing = props.getProperty('PUBLIC_SLOTS_SPREADSHEET_ID');
  if (existing) {
    Logger.log('既に作成済みです。ID: ' + existing);
    return existing;
  }
  var ss = SpreadsheetApp.create('TOKOWAKA予約_空き枠公開用（個人情報なし）');
  ss.getSheets()[0].setName('slots');
  var id = ss.getId();
  props.setProperty('PUBLIC_SLOTS_SPREADSHEET_ID', id);
  Logger.log('✅ 公開用・空き枠SSを作成しました（個人情報は一切含みません）');
  Logger.log('ID : ' + id);
  Logger.log('URL: ' + ss.getUrl());
  Logger.log('次の手順：①このSSを「リンクを知る全員（閲覧者）」に共有 → ②warmupCache を1回実行して空き枠を書き込む → ③予約フロントの SS_ID をこのIDに差し替え');
  return id;
}

// ── スプレッドシートに空き枠を書き込む ──
function writeToSpreadsheet(slots) {
  try {
    // 空き枠は「公開SS（PUBLIC_SLOTS_SPREADSHEET_ID）」へ。未設定なら従来のSSへフォールバック
    var slotsSsId = PropertiesService.getScriptProperties().getProperty('PUBLIC_SLOTS_SPREADSHEET_ID') || SETTINGS.SPREADSHEET_ID;
    var ss = SpreadsheetApp.openById(slotsSsId);
    var sheet = ss.getSheetByName(SETTINGS.SHEET_NAME);
    if (!sheet) { sheet = ss.insertSheet(SETTINGS.SHEET_NAME); }
    sheet.clearContents();
    // 9列目 trial_ok＝体験90分を確保できる枠か（2026-09-25）。既存8列の並びは変えない＝フロントの列参照を壊さない。
    sheet.getRange(1,1,1,9).setValues([['date','dayOfWeek','startTime','endTime','startISO','endISO','trainerName','trainerId','trial_ok']]);
    if (slots.length > 0) {
      var rows = slots.map(function(s){
        return [s.date, s.dayOfWeek, s.startTime, s.endTime, s.startISO, s.endISO, s.trainerName||'', s.trainerId||'', (s.trialOk === false ? 'no' : 'yes')];
      });
      sheet.getRange(2,1,rows.length,9).setValues(rows);
    }
    for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) {
      var trainer = CALENDAR_IDS.TRAINERS[t];
      var trainerSlots = slots.filter(function(s){ return s.trainerId === trainer.id; });
      var tSheet = ss.getSheetByName(trainer.sheetName);
      if (!tSheet) { tSheet = ss.insertSheet(trainer.sheetName); }
      tSheet.clearContents();
      tSheet.getRange(1,1,1,9).setValues([['date','dayOfWeek','startTime','endTime','startISO','endISO','trainerName','trainerId','trial_ok']]);
      if (trainerSlots.length > 0) {
        var tRows = trainerSlots.map(function(s){
          return [s.date, s.dayOfWeek, s.startTime, s.endTime, s.startISO, s.endISO, s.trainerName||'', s.trainerId||'', (s.trialOk === false ? 'no' : 'yes')];
        });
        tSheet.getRange(2,1,tRows.length,9).setValues(tRows);
      }
      Logger.log(trainer.name + 'シート書き込み: ' + trainerSlots.length + '件');
    }
    var metaSheet = ss.getSheetByName('meta');
    if (!metaSheet) metaSheet = ss.insertSheet('meta');
    metaSheet.getRange('A1').setValue(new Date().toISOString());
    Logger.log('スプレッドシート書き込み完了: ' + slots.length + '件');
  } catch(e) {
    Logger.log('スプレッドシート書き込みエラー: ' + e.message);
  }
}

// 締切を過ぎた枠をいま時点で落とす（2026-09-25 Codexレビュー指摘）。
//   枠はwarmupCache(10分毎)で作るため、生成時に除外しただけでは 22:00 直後の最大10分間、
//   朝の枠がキャッシュに残って見えてしまう。読み出しのたびに現在時刻で再判定する。
function _lbDropClosedSlots(slots) {
  if (!slots || !slots.length) return slots || [];
  var nowMs = new Date().getTime(), cfg = _lbBookingCfg(SETTINGS);
  return slots.filter(function (s) {
    var t = new Date(s.startISO).getTime();
    return isNaN(t) ? true : _lbBookingOpen(t, nowMs, cfg);   // 日時を解釈できない行は落とさない（従来どおり出す）
  });
}

// ── キャッシュ管理 ──
function getCachedSlots(trainerId) {
  var cache  = CacheService.getScriptCache();
  // トレーナー指定時はトレーナー別キャッシュ（全SYNC_DAYS期間・各1/3で軽い）→15-28日先も出る。
  if (trainerId) {
    // 未知trainerIdは即空返し（毎回全構築の高負荷/DoSを防ぐ）
    var _known = CALENDAR_IDS.TRAINERS.some(function (tt) { return String(tt.id) === String(trainerId); });
    if (!_known) { Logger.log('未知trainerId: ' + trainerId + ' → 空返し'); return []; }
    var tc = cache.get(SETTINGS.CACHE_KEY + '_t_' + trainerId);
    if (tc) { var ts = _lbDropClosedSlots(JSON.parse(tc)); Logger.log('トレーナー別キャッシュヒット: ' + ts.length + '件（締切済みを除外後）'); return ts; }
    Logger.log('トレーナー別キャッシュミス → 1回構築して絞る');
    var built = buildAndCacheSlots();   // 全構築は1回だけ。結果から絞る（二重構築しない）
    return _lbDropClosedSlots(built.filter(function (s) { return String(s.trainerId) === String(trainerId); }));
  }
  var cached = cache.get(SETTINGS.CACHE_KEY);
  if (cached) { var slots = _lbDropClosedSlots(JSON.parse(cached)); Logger.log('キャッシュヒット: ' + slots.length + '件（締切済みを除外後）'); return slots; }
  Logger.log('キャッシュミス → 取得');
  return buildAndCacheSlots();
}

// 枠を「いつカレンダーから読んだか」を残す鍵（2026-10-11）。
//   ★なぜ要るのか
//     D1の slots に入る computed_at は**押し出した時刻**であって、
//     カレンダーを読んだ時刻ではない。だから 20分前のデータも「たったいま」に見える。
//     トレーナーが「カレンダーを直したのに反映されない」と言ったとき、
//     **何分遅れているのかを答える手段が無かった**（2026-10-11 実際に答えられなかった）。
var LB_SLOTS_BUILT_AT_PROP = 'LB_SLOTS_BUILT_AT';

//   ★この実行で枠を作った時刻（2026-10-11・関門②の指摘）。
//     Script Properties は実行をまたいで共有されるので、読み直すと
//     **別の実行（warmupCache 等）が作った時刻**を自分のものと取り違える。
//     GASの実行は独立しているので、この変数は「自分の実行だけ」の値になる。
var LB_SLOTS_BUILT_AT_LOCAL = 0;
//   ★この実行でカレンダーを読み始めた時刻（設計43 B）。書き込みの後の写しかどうかは「読み始め」で比べる
//     （読み終えの時刻では、書き込みより前に読み始めて後に読み終えた枠を新しいと取り違える）
var LB_SLOTS_READ_START_LOCAL = 0;

//   ★この実行で buildAvailableSlots が読んだ出勤とカレンダーが読めなかったトレーナー（設計57）。
//     日次点検の「翌月の空き枠の見張り」が、同じ読みを使い回して出勤の日数を数えるためだけに持つ（顧客へ出す値には使わない）。
var LB_SLOTS_READ_LOCAL = null;

function buildAndCacheSlots() {
  var _readStart = Date.now();
  var slots = buildAvailableSlots();
  LB_SLOTS_READ_START_LOCAL = _readStart;   // 読み終えてから入れる（途中で落ちたら前の値が残るが、呼ぶ側は builtSlots が無ければ使わない）
  //   ★カレンダーを読み終えた**直後**の時刻を残す（キャッシュ・公開シートを書く前）。
  //     あとで残すと「カレンダーを読んだ時刻」ではなくなる。
  LB_SLOTS_BUILT_AT_LOCAL = Date.now();
  try { PropertiesService.getScriptProperties().setProperty(LB_SLOTS_BUILT_AT_PROP, String(LB_SLOTS_BUILT_AT_LOCAL)); }
  catch (e) { Logger.log('枠を作った時刻を残せませんでした: ' + (e && e.message)); }
  //   ★読み始めた時刻も残す（設計37 改訂5 §5-24）。空き枠のお知らせが「キャンセルより後に読んだ枠か」を比べる。
  //     他の読み手は無い（LB_SLOTS_BUILT_AT の意味は変えない）。書けなければお知らせが slots_not_fresh で送らない側に倒れる
  try { PropertiesService.getScriptProperties().setProperty('LB_SLOTS_READ_START', String(_readStart)); }
  catch (e) { Logger.log('枠を読み始めた時刻を残せませんでした: ' + (e && e.message)); }
  var cache = CacheService.getScriptCache();

  // 共有キャッシュ（trainer未指定のfallback用）は直近14日のみ（100KB上限対策）
  var cacheDeadline = new Date();
  cacheDeadline.setDate(cacheDeadline.getDate() + 14);
  var cacheSlots = slots.filter(function(s) { return new Date(s.startISO) <= cacheDeadline; })
    .map(function(s) {   // trialOk は体験サイト専用（SS経由）。キャッシュ(100KB上限)には載せない
      return { date: s.date, dayOfWeek: s.dayOfWeek, startTime: s.startTime, endTime: s.endTime,
               startISO: s.startISO, endISO: s.endISO, trainerName: s.trainerName, trainerId: s.trainerId };
    });
  try {
    var json = JSON.stringify(cacheSlots);
    cache.put(SETTINGS.CACHE_KEY, json, SETTINGS.CACHE_SECONDS);
    Logger.log('共有キャッシュ保存: ' + cacheSlots.length + '件 / ' + Math.round(json.length/1024) + 'KB');
  } catch(e) { Logger.log('共有キャッシュ保存エラー: ' + e.message); }

  // トレーナー別キャッシュ＝各トレーナーの全SYNC_DAYS期間（各1/3で軽い→15-28日先も予約可）。
  //   全トレーナーを毎回上書き（0件は空配列・95KB超はkey削除）＝古いkeyを残さない（stale防止・Codex）。
  var byT = {};
  for (var i = 0; i < slots.length; i++) { var t = String(slots[i].trainerId || ''); if (!t) continue; if (!byT[t]) byT[t] = []; byT[t].push(slots[i]); }
  var allTids = CALENDAR_IDS.TRAINERS.map(function (tt) { return String(tt.id); });
  //   設計92：30分の組もトレーナー別に置く（slots30 が無い＝off なら鍵を消す＝古い30分の組を残さない）
  var byT30 = null;
  if (slots.slots30) { byT30 = {}; for (var i3 = 0; i3 < slots.slots30.length; i3++) { var t3 = String(slots.slots30[i3].trainerId || ''); if (!t3) continue; (byT30[t3] = byT30[t3] || []).push(slots.slots30[i3]); } }
  for (var a3 = 0; a3 < allTids.length; a3++) {
    var key3 = SETTINGS.CACHE_KEY + '_t30_' + allTids[a3];
    try {
      if (!byT30) { cache.remove(key3); continue; }
      var tj3 = JSON.stringify(byT30[allTids[a3]] || []);
      if (tj3.length < 95000) cache.put(key3, tj3, SETTINGS.CACHE_SECONDS); else cache.remove(key3);
    } catch (e3) { try { cache.remove(key3); } catch (e4) {} }
  }
  for (var a = 0; a < allTids.length; a++) {
    var tid = allTids[a], key = SETTINGS.CACHE_KEY + '_t_' + tid, arr = byT[tid] || [];
    try {
      var tj = JSON.stringify(arr);
      if (tj.length < 95000) cache.put(key, tj, SETTINGS.CACHE_SECONDS);
      else { cache.remove(key); Logger.log('⚠️ トレーナー' + tid + 'のキャッシュ95KB超→key削除（miss時に構築+絞る）'); }
    } catch (e2) { cache.remove(key); Logger.log('トレーナー別キャッシュ保存エラー(' + tid + ')→key削除: ' + e2.message); }
  }
  writeToSpreadsheet(slots);
  return slots;
}

function invalidateCache() {
  CacheService.getScriptCache().remove(SETTINGS.CACHE_KEY);
  Logger.log('キャッシュ破棄 → 再構築');
  buildAndCacheSlots();
}

function warmupCache() {
  var _wcStart = Date.now();
  try { _warmupCacheBody(); }
  finally {
    //   ★届かなかったLINE通知の送り直し（2026-10-13・設計17）。
    //     新しいトリガーは作れない（18/20）。この関数は10分ごとに必ず動き、スイッチで止まらないので相乗りする
    //     （edgeJobPoll 等はスイッチを切ると止まる＝送り直しが黙って止まる）。
    //     ★枠の温め直しを先に終える。送り直しは開始から3分を過ぎていたら見送る（中で判定）。
    //     ★例外を外へ出さない（枠の温め直しの結果を変えない）。
    try { lbNotifyRetryTick(_wcStart); } catch (eNq) { Logger.log('通知の送り直しで例外: ' + eNq.message); }
    //   ★設計45b：後ろへ回した LINE 通知の2つ目の受け皿（5分より古いもの）。この関数はスイッチで止まらない
    try { _lbNotifyDeferDrain('WARM', LB_NOTIFY_DEFER.BUDGET_MS, LB_NOTIFY_DEFER.WARM_MIN_AGE_MS); } catch (eNd) {}
    //   ★空き枠のお知らせ（設計37 改訂5）。新しいトリガーは作らずここに相乗り。LB_VACANCY_MODE が list/on のときだけ動く。例外を外へ出さない
    try { lbVacancyTick(_wcStart); } catch (eVac) { Logger.log('空き枠のお知らせで例外: ' + String((eVac && eVac.name) || 'Error')); }
    try { if (typeof _lbLightStatFlush === 'function') _lbLightStatFlush(); } catch (eLs) {}   // 設計92：お知らせ・枠の数（resv:vacancy:*・slots:*）を書く
    //   ★トレーナーの数値（設計84）：billing の2枚のシートを読んで Worker へ。送り元が未登録なら何もしない。開始から3分を過ぎたら見送る。例外を外へ出さない
    try { _lbNumbersForward_(_wcStart); } catch (eNum) { Logger.log('数値の送信で例外: ' + String((eNum && eNum.name) || 'Error')); }
    //   ★設計90：招待の仮押さえの期限切れの掃除・直し中の直し。スイッチが off でも動く（I-TRI4）。開始から3分を過ぎたら見送る。例外を外へ出さない
    try { lbTrialSweepTick(_wcStart); } catch (eTrial) { Logger.log('招待の掃除で例外: ' + String((eTrial && eTrial.name) || 'Error')); }
    //   ★設計120 段C：遡り（LB_TRIAL_BACKFILL_ON が on で、始めた回があり、予約の正本が ledger のときだけ・45秒）。例外を外へ出さない
    try { if (typeof lbTrialBackfillTick === 'function') lbTrialBackfillTick(_wcStart); } catch (eBf) { Logger.log('遡りで例外: ' + String((eBf && eBf.name) || 'Error')); }
  }
}

function _warmupCacheBody() {
  //   ★作りたてなら作り直さない（2026-10-11・関門②の指摘）。
  //
  //     枠の押し出し（pushToEdgeSlots・10分ごと）が、押し出す前に自分で作り直すように
  //     なった。この関数も10分ごとに同じことをするので、**二重になる**。
  //     施設と全トレーナーのカレンダーを読み、キャッシュを書き、公開シートまで
  //     書き直す処理を2本走らせると、
  //       ・実行時間・Calendar API・Spreadsheet API を倍に使う（6分の制限に近づく）
  //       ・同時に走ると、同じキャッシュと同じ公開シートを取り合う
  //     どちらも避けたい。
  //
  //     ★この関数を消さない理由：押し出しが止まっている（EDGE_PUSH_ON が 0・
  //       作り直しが失敗し続ける）ときに、**画面の速さを保つ最後の砦**になる。
  //       消すとそのとき画面が遅くなる。だから「要らないときだけ省く」形にする。
  //   ★60秒まで（2026-10-11・関門②の指摘で 5分 から縮めた）。
  //     キャッシュの寿命は660秒＝11分、この関数は10分ごと。
  //     5分省くと「最後に作ってから15分」まで作り直されない窓ができ、
  //     11分で切れたキャッシュのぶん（最大4分）画面が全構築に入って遅くなる。
  //     省く目的は「同時に2本走らせない」ことなので、60秒で足りる。
  var FRESH_MS = 30 * 1000;   // 660-600=60秒ぴったりでは余裕が無いので半分にする
  var builtAt = 0;
  try { builtAt = Number(PropertiesService.getScriptProperties().getProperty(LB_SLOTS_BUILT_AT_PROP) || 0); }
  catch (e) { builtAt = 0; }   // 読めなければ作り直す（安全側＝画面が遅くならない側）
  var age = builtAt ? (Date.now() - builtAt) : -1;
  if (builtAt && age >= 0 && age < FRESH_MS) {
    Logger.log('=== ウォームアップ省略（' + Math.round(age / 1000) + '秒前に作ってある）===');
    return;
  }
  Logger.log('=== ウォームアップ開始 ' + new Date()
             + (builtAt ? '（前回は' + Math.round(age / 60000) + '分前）' : '（記録なし）') + ' ===');
  buildAndCacheSlots();
  Logger.log('=== ウォームアップ完了 ===');
}

// ── 「埋まり」として扱うタイトルか判定（2026-10-02）──
//   予約・実施済みに加えて、休憩とブロックも席を塞ぐ。
//   表示（buildAvailableSlots）と確定（checkTrainerAvailable / _lbCheckTrainerAvailable）で
//   条件がずれると、画面に出ない枠が確定できたり、その逆が起きる。だから1か所で決める。
function _lbIsBusyTitle(title) {
  var t = String(title || '');
  return t.indexOf('[RESERVED]') === 0
      || t.indexOf('✅') === 0
      || t.indexOf('休憩') >= 0
      || t.indexOf('ブロック') >= 0;
}

// ── 「実際のセッション」のタイトルか判定（2026-10-02）──
//   埋まり（_lbIsBusyTitle）とは目的が違う。
//   埋まり＝席を塞ぐか（休憩・ブロックも塞ぐので含む）。
//   セッション＝トレーナーが実際に施術しているか（休憩・ブロックは含まない）。
//   連続セッションを数えるときは、休憩を挟めば質は回復するので「区切り」として扱う。
//   ここを混ぜると「休んでいる日の前後の枠まで落ちる」制限になってしまう。
function _lbIsSessionTitle(title) {
  var t = String(title || '');
  if (t.indexOf('休憩') >= 0 || t.indexOf('ブロック') >= 0) return false;   // 施術ではない
  return t.indexOf('[RESERVED]') === 0 || t.indexOf('✅') === 0;
}

// ── 「出勤可能」系タイトルか判定 ──
function isShiftEvent(title) {
  var keywords = ['出勤可能', '出勤', 'シフト', 'available', 'AVAILABLE'];
  for (var i = 0; i < keywords.length; i++) {
    if (title.indexOf(keywords[i]) !== -1) return true;
  }
  return false;
}

// ── 空き枠を構築 ──
// 区間 base(start/end) から busyList（重なる予約・施設埋まり）を引いて「空きブロック」の配列を返す。
//   吸着方式の中核：出勤シフトから予約を引いた連続空きを求め、各ブロックの端から60分刻みで枠を出す。
function _lbSubtractIntervals(base, busyList) {
  var bs = base.start.getTime(), be = base.end.getTime();
  var busies = [];
  for (var i = 0; i < busyList.length; i++) {
    var s = busyList[i].start.getTime(), e = busyList[i].end.getTime();
    if (s < be && e > bs) busies.push({ s: Math.max(s, bs), e: Math.min(e, be) });   // baseと重なる部分だけ
  }
  busies.sort(function(a, b){ return a.s - b.s; });
  var merged = [];
  for (var j = 0; j < busies.length; j++) {
    if (merged.length && busies[j].s <= merged[merged.length - 1].e) merged[merged.length - 1].e = Math.max(merged[merged.length - 1].e, busies[j].e);
    else merged.push({ s: busies[j].s, e: busies[j].e });
  }
  var free = [], cur = bs;
  for (var k = 0; k < merged.length; k++) {
    if (merged[k].s > cur) free.push({ start: new Date(cur), end: new Date(merged[k].s) });
    cur = Math.max(cur, merged[k].e);
  }
  if (cur < be) free.push({ start: new Date(cur), end: new Date(be) });
  return free;
}

//   nowMsOpt（省略可）… 「いま」を指定して計算する。突き合わせ専用。
//     D1の答えと比べるとき、時点をずらして「25日の解放」「月またぎ」「締め切りの境界」を
//     狙って踏むために使う。**省略時はこれまでどおり現在時刻**なので、既存の呼び出しは変わらない。
//     ★本番の空き枠生成からは渡さないこと（渡すと顧客に過去や未来の枠を見せる）。
function buildAvailableSlots(excludeStartMs, nowMsOpt) {
  var _wt = new Date().getTime();
  function _wlap(n){ Logger.log('[warmup] ' + n + ': ' + (new Date().getTime() - _wt) + 'ms'); }
  var now     = (nowMsOpt != null) ? new Date(nowMsOpt) : new Date();
  // 予約可能な窓＝【当月末まで／毎月25日以降は翌月末まで解禁】（20日シフト提出→25日翌月解禁の運用）。同期も同じ地平を共用。
  //   例：9/1〜9/24＝9月末まで／9/25〜＝10月末まで／10/25〜＝11月末まで。
  var endDate  = _lbBookingHorizonEnd(now);   // 共通ヘルパー（syncと単一ソース）
  var tz = SETTINGS.TIMEZONE;
  // 変更/振替時、自分の旧予定(同開始時刻)を空き判定から除外＝元の時間帯を振替枠として選べるように（問題2）
  function _notExcluded(ev){ return !(excludeStartMs && ev.getStartTime().getTime() === excludeStartMs); }

  var calB1    = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
  // [消化]は計上の証跡として残るが席は空き。施設キャパから除外（共通ルール）
  // 1-A/1-B：通常予約はB1のみ。1F(MT・体験用)は空き判定に使わない（無駄なAPI呼び出しも除去）
  var _b1raw   = calB1.getEvents(now, endDate);
  var eventsB1 = _b1raw.filter(function(ev){ return ev.getTitle().indexOf('[消化]') !== 0 && _notExcluded(ev); }).map(function(ev){ return { start:ev.getStartTime(), end:ev.getEndTime() }; });
  //   ★連続ルール（設計18）。on のときだけ使う。off では何も読まず、枠の作り方も今と同じ。
  //     体験の見分けに B1 のタイトルが要る（トレーナーのcalのタイトルには「体験」が入らない）。読み取りは増やさない
  var _consecOn = (typeof _lbConsecMode === 'function') && _lbConsecMode() === 'on';
  var b1Titled = _consecOn ? _b1raw.filter(function(ev){ return ev.getTitle().indexOf('[消化]') !== 0; })
    .map(function(ev){ return { title: ev.getTitle(), start: ev.getStartTime().getTime(), end: ev.getEndTime().getTime() }; }) : [];
  Logger.log('キャパシティ 地下=' + eventsB1.length + '件');
  // 1Fオンライン等はB1容量を使わないが担当トレーナーを塞ぐ→トレーナー別busyに合算（Codex#1）。担当姓不明はblockAll(全員)。
  //   フラグ LB_1F_TRAINER_BLOCK=on のときだけ適用（既定OFF＝現行挙動・staging無し環境で安全にデプロイ）。
  //   取得失敗時：表示は1F反映なしの楽観生成とし、確定側 _lbReserveCore が fail-closed で最終担保（表示の全面停止は避ける）。
  //   1F側は「自分の旧予定」除外をしない（LINE変更元はB1イベントのため・Codex#2）。
  var _use1F = (typeof _lb1FBlockEnabled === 'function') && _lb1FBlockEnabled();
  var f1busy = _use1F ? _lb1FTrainerBusy(now, endDate) : { ok: true, trainerBusy: {}, blockAll: [] };
  if (_use1F && !f1busy.ok) Logger.log('⚠️ 1F busy取得不可：空き枠は1F反映なしで生成（確定時に再検査でfail-closed）');
  var f1BlockAll = (f1busy.blockAll || []).map(function(iv){ return { start: iv.start, end: iv.end }; });
  _wlap('キャパgetEvents(2回)');

  var trainerShifts   = {};
  var trainerReserved = {};
  var trainerEvTitled = {};   // 連続ルール（on のときだけ）
  var _readUnread = [];       // 設計57：カレンダーが読めなかったトレーナー

  for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) {
    var tr  = CALENDAR_IDS.TRAINERS[t];
    var cal = CalendarApp.getCalendarById(tr.email);
    if (!cal) {
      _readUnread.push(String(tr.id));   // 設計57：読めなかった（0日とは数えない）
      Logger.log('カレンダー取得失敗: ' + tr.name);
      trainerShifts[tr.id]   = [];
      trainerReserved[tr.id] = [];
      continue;
    }
    var events   = cal.getEvents(now, endDate);
    var shifts   = [];
    var reserved = [];
    var evTitled = [];
    for (var j = 0; j < events.length; j++) {
      var ev    = events[j];
      var title = ev.getTitle();
      if (_consecOn) evTitled.push({ title: title, start: ev.getStartTime().getTime(), end: ev.getEndTime().getTime() });
      if (isShiftEvent(title)) {
        shifts.push({ start: ev.getStartTime(), end: ev.getEndTime() });
      } else if (_lbIsBusyTitle(title) && _notExcluded(ev)) {
        reserved.push({ start: ev.getStartTime(), end: ev.getEndTime() });   // 予約・実施済み・休憩・ブロックは「埋まり」＝空きブロックから除外（吸着で休憩後から詰まる）。変更/振替元は除外
      }
    }
    trainerShifts[tr.id]   = shifts;
    trainerReserved[tr.id] = reserved;
    trainerEvTitled[tr.id] = evTitled;
    Logger.log(tr.name + ': 出勤可能=' + shifts.length + '件 / 予約済=' + reserved.length + '件');
  }

  LB_SLOTS_READ_LOCAL = { shifts: trainerShifts, unread: _readUnread };   // 設計57：読んだものを渡すだけ（枠の計算は変えない）
  _wlap('トレーナーgetEvents(3名)');
  var allSlots  = [];
  var sessionMs = SETTINGS.SESSION_MINUTES * 60000;
  var trialMs   = (SETTINGS.TRIAL_SESSION_MINUTES || SETTINGS.SESSION_MINUTES) * 60000;   // 体験の実確保（表示より長い）
  var pickStep  = (SETTINGS.PICKER_STEP_MINUTES || 15) * 60000;   // 開始時刻の刻み（ブロック内で任意開始）
  var nowMs     = now.getTime();

  // 吸着方式：各トレーナーの出勤シフトから「予約＋施設埋まり」を引いた空きブロックを作り、
  //   各ブロックの端から60分刻みで枠を出す。既存予約(任意時刻)に自然に噛み合い、無駄は各ブロック端の最小値に限定。
  var ownerWin = _lbOwnerSlotWindow();   // 中野(hidden)の固定客向け枠を曜日×時間帯に絞る（未設定＝制限なし）
  var _surCount = _consecOn ? _lbConsecSurCount(CALENDAR_IDS.TRAINERS) : null;
  //   ★設計92：ライトのスイッチが誰かに効くときだけ、同じ空きブロックから30分の組も作る（カレンダーの読み取りは増えない）。
  //     30分の組は返す配列の別の項目 slots30 にだけ置き、60分の配列には混ぜない（I-LIGHT1）。off なら作らない＝今と同じ
  var _light = (typeof _lbLightAny === 'function') && _lbLightAny();
  var sessionMs30 = 30 * 60000;
  var allSlots30 = _light ? [] : null;
  for (var ti = 0; ti < CALENDAR_IDS.TRAINERS.length; ti++) {
    var trainer = CALENDAR_IDS.TRAINERS[ti];
    var shifts  = trainerShifts[trainer.id] || [];
    // B1施設(全員)＋自分のトレーナーcal予約＋1Fで自分に帰属する予約(オンライン等)＋1F帰属不能(全員)
    var f1mine  = ((f1busy.trainerBusy || {})[trainer.id] || []).map(function(iv){ return { start: iv.start, end: iv.end }; });
    var busy    = (trainerReserved[trainer.id] || []).concat(eventsB1).concat(f1mine).concat(f1BlockAll);   // 1FオンラインでそのトレーナーをブロックしB1二重予約を防ぐ（Codex#1）
    var tSlots  = [];          // このトレーナーの枠（off のときはそのまま allSlots へ。順番も今と同じ）
    var tSlots30 = [];         // 設計92：30分の組（_light のときだけ）
    var tBlocks = [];          // 空きブロック（on の追加の枠が収まるかを見る）
    for (var si = 0; si < shifts.length; si++) {
      var shiftEndMs = shifts[si].end.getTime();   // 退勤時刻。体験90分がここを超えるのは許す（下の trialOk）
      var freeBlocks = _lbSubtractIntervals(shifts[si], busy);
      for (var bi = 0; bi < freeBlocks.length; bi++) {
        var blk = freeBlocks[bi];
        // 残り時間で刻みを動的に切替：2枠以上残る区間は60分刻みで詰めて予約（断片化防止＝2枠確保）／
        //   最後の1枠になったら15分刻みで営業終了まで柔軟に選択（例 20:30-23:00→20:30/21:30/21:45/22:00）
        var blockEnd = blk.end.getTime();
        if (_consecOn) tBlocks.push({ s: blk.start.getTime(), e: blockEnd, shiftEndMs: shiftEndMs });
        for (var cur = blk.start.getTime(); cur + sessionMs <= blockEnd;
             cur += ((blockEnd - cur) >= 2 * sessionMs ? sessionMs : pickStep)) {
          var _sl = _lbMakeSlot(trainer, cur, blockEnd, shiftEndMs, sessionMs, trialMs, nowMs, ownerWin, tz);
          if (_sl) tSlots.push(_sl);
        }
        //   設計92：30分の組も60分と同じ吸着（端から30分刻み・残りが2枠（60分）を切ったら15分刻み・オーナー確定）
        if (_light) {
          for (var cur3 = blk.start.getTime(); cur3 + sessionMs30 <= blockEnd;
               cur3 += ((blockEnd - cur3) >= 2 * sessionMs30 ? sessionMs30 : pickStep)) {
            var _sl3 = _lbMakeSlot(trainer, cur3, blockEnd, shiftEndMs, sessionMs30, trialMs, nowMs, ownerWin, tz);
            if (_sl3) tSlots30.push(_sl3);
          }
        }
      }
    }
    //   ★連続ルール（on のときだけ・設計18 §3-3）。
    //     ① 3時間以上の連続の前後に、吸着では生まれない開始時刻（13:15・8:45・7:45）を足す
    //     ② 全部の枠に consecOk（顧客に見せてよいか）を付ける。枠は消さない（トレーナーには全部見える）
    if (_consecOn) _lbApplyConsecToSlots(tSlots, tBlocks, trainer, trainerEvTitled[trainer.id] || [], b1Titled, _surCount,
                                         excludeStartMs, sessionMs, trialMs, nowMs, ownerWin, tz);
    for (var _k = 0; _k < tSlots.length; _k++) allSlots.push(tSlots[_k]);
    if (_light) {
      if (_consecOn) _lbApplyConsecToSlots(tSlots30, tBlocks, trainer, trainerEvTitled[trainer.id] || [], b1Titled, _surCount,
                                           excludeStartMs, sessionMs30, trialMs, nowMs, ownerWin, tz);
      for (var _k3 = 0; _k3 < tSlots30.length; _k3++) allSlots30.push(tSlots30[_k3]);
    }
  }
  if (_light) allSlots.slots30 = allSlots30;   // 配列の別の項目（JSON にすると落ちる＝60分の読み手には見えない）
  _wlap('吸着枠計算');
  // 体験に出せる枠（90分確保できる枠）の割合をログに残す＝シフト終端や既存予約で体験枠が細っていないか監視する
  var _trialNg = 0;
  for (var _q = 0; _q < allSlots.length; _q++) if (allSlots[_q].trialOk === false) _trialNg++;
  Logger.log('空き枠構築完了: ' + allSlots.length + '件（うち体験に出せる枠: ' + (allSlots.length - _trialNg)
    + '件 / 90分取れず体験不可: ' + _trialNg + '件）');
  return allSlots;
}

// 枠を1つ作る（buildAvailableSlots の刻みの中身。連続ルールの追加の枠も同じ条件を通すために切り出した）。
//   締め切り済み・オーナー(hidden)の曜日×時間帯の外なら null。
function _lbMakeSlot(trainer, cur, blockEnd, shiftEndMs, sessionMs, trialMs, nowMs, ownerWin, tz) {
  if (!_lbBookingOpen(cur, nowMs, _lbBookingCfg(SETTINGS))) return null;   // 締め切り済みの枠は出さない（午前枠＝前日22時／他＝3時間前）
  var st = new Date(cur), en = new Date(cur + sessionMs);
  if (trainer.hidden && !_lbInOwnerWindow(st, ownerWin)) return null;   // 中野(hidden)は設定した曜日×時間帯の枠だけ固定客に見せる
  // 体験は90分押さえる。会員(LINE)は60分のまま全枠見えるので、ここでは除外せずフラグだけ持たせる。
  //   ただし「ブロックの終わりが退勤時刻」の場合は超過を許す（2026-09-25 オーナー判断）。
  //   22時台の枠が全滅していたのはシフト終端(23時)が理由で、他のお客様とぶつかるわけではないため。
  //   体験不可にするのは「後ろ90分に他の予約が入っている」ときだけにする。
  var trialOk = ((cur + trialMs) <= blockEnd)
    || ((blockEnd === shiftEndMs) && (cur + sessionMs) <= blockEnd);
  return {
    date:        Utilities.formatDate(st, tz, 'yyyy/MM/dd'),
    dayOfWeek:   ['日','月','火','水','木','金','土'][st.getDay()],
    startTime:   Utilities.formatDate(st, tz, 'HH:mm'),
    endTime:     Utilities.formatDate(en, tz, 'HH:mm'),
    startISO:    st.toISOString(),
    endISO:      en.toISOString(),
    trainerName: trainer.name,
    trainerId:   trainer.id,
    trialOk:     trialOk
  };
}

// 連続ルール（設計18）を1人分の枠に当てる。on のときだけ呼ばれる。
//   ★判定は BookingRules.js の _lbConsecVerdict（確定時と同じ関数）。
//   ★セッションが読めない（invalid）ときは、その人の枠を全部 consecOk:false＝顧客に出さない（答えない側）。
function _lbApplyConsecToSlots(tSlots, tBlocks, trainer, trEvents, b1Titled, surCount, excludeStartMs, sessionMs, trialMs, nowMs, ownerWin, tz) {
  var sur = String(trainer.name || '').split(' ')[0];
  var sessions = _lbConsecSessionsOf(trEvents, b1Titled, sur, surCount, _lbIsSessionTitle, excludeStartMs || null);
  var runs = _lbConsecLongRuns(sessions);
  function blockOf(st) {
    for (var b = 0; b < tBlocks.length; b++) if (st >= tBlocks[b].s && st + sessionMs <= tBlocks[b].e) return tBlocks[b];
    return null;
  }
  if (runs) {
    var have = {};
    for (var i = 0; i < tSlots.length; i++) have[new Date(tSlots[i].startISO).getTime()] = true;
    var extra = _lbConsecExtraStarts(runs, sessionMs / 60000, function (st) { return !!blockOf(st); });
    for (var x = 0; x < extra.length; x++) {
      if (have[extra[x]]) continue;
      var blk = blockOf(extra[x]);
      var sl = _lbMakeSlot(trainer, extra[x], blk.e, blk.shiftEndMs, sessionMs, trialMs, nowMs, ownerWin, tz);
      if (sl) { tSlots.push(sl); have[extra[x]] = true; }
    }
    tSlots.sort(function (a, b) { return a.startISO < b.startISO ? -1 : (a.startISO > b.startISO ? 1 : 0); });
  }
  for (var k = 0; k < tSlots.length; k++) {
    var s0 = new Date(tSlots[k].startISO).getTime();
    var v = runs ? _lbConsecVerdict(sessions, s0, s0 + sessionMs) : { ok: false };
    tSlots[k].consecOk = !!v.ok;
  }
}

// ── 入力検証＋レート制限（無認証エンドポイントの乱用・偽予約スパム対策）──
// しきい値は安全側の上限。実際の予約ボリュームに応じてオーナーが調整可。
function validateAndRateLimit(params) {
  params = params || {};
  var name  = String(params.customerName  || '').trim();
  var email = String(params.customerEmail || '').trim();
  var phone = toHalfWidth(String(params.customerPhone || '').trim()); // 全角数字入力の客を弾かない
  var note  = String(params.customerNote  || '').trim();

  if (!name || !email || !phone) return { ok:false, message:'お名前・メール・電話番号は必須です。' };
  if (name.length > 40 || email.length > 100 || phone.length > 20 || note.length > 500)
    return { ok:false, message:'入力内容が長すぎます。ご確認ください。' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return { ok:false, message:'メールアドレスの形式が正しくありません。' };
  if (!/^[0-9+\-()\s]{9,20}$/.test(phone))
    return { ok:false, message:'電話番号の形式が正しくありません。' };
  if (!params.startISO || isNaN(new Date(params.startISO).getTime()))
    return { ok:false, message:'予約時間が正しくありません。' };

  var cache = CacheService.getScriptCache();

  // ① 全体スロットリング：直近1時間で最大30件（通常運用を大きく超える安全上限）
  var gKey = 'rl_global';
  var gCnt = parseInt(cache.get(gKey) || '0', 10);
  if (gCnt >= 30)
    return { ok:false, message:'現在アクセスが集中しています。恐れ入りますが、しばらくしてからお試しください。' };
  cache.put(gKey, String(gCnt + 1), 3600);

  // ② 同一メール／電話：直近6時間で最大3件
  var eKey = 'rl_e_' + email.toLowerCase();
  var pKey = 'rl_p_' + phone.replace(/[^0-9]/g, '');
  if (parseInt(cache.get(eKey) || '0', 10) >= 3 || parseInt(cache.get(pKey) || '0', 10) >= 3)
    return { ok:false, message:'短時間に同じご連絡先での予約が続いています。恐れ入りますが、お電話（' + SETTINGS.GYM_PHONE + '）でご連絡ください。' };

  return { ok:true, cache:cache, eKey:eKey, pKey:pKey };
}

function markReservationSuccess(guard) {
  try {
    var c = guard.cache;
    c.put(guard.eKey, String(parseInt(c.get(guard.eKey) || '0', 10) + 1), 21600); // 6時間
    c.put(guard.pKey, String(parseInt(c.get(guard.pKey) || '0', 10) + 1), 21600);
  } catch (e) { Logger.log('レート制限カウンタ加算エラー: ' + e.message); }
}

// ── 全角英数記号→半角（電話番号などの表記ゆれ吸収）──
function toHalfWidth(s) {
  return String(s)
    .replace(/[０-９！-～]/g, function(c){ return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/　/g, ' ');
}

// ── シート書き込みの数式インジェクション無害化（= + - @ 始まりを無効化）──
function sanitizeCell(v) {
  v = String(v == null ? '' : v);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

// ── reCAPTCHA v3 検証（Secretは Script Properties: RECAPTCHA_SECRET）──
// 段階導入：Secret未設定なら素通し（レート制限が受け皿）。設定後に本発効。
function verifyRecaptcha(token) {
  var secret = PropertiesService.getScriptProperties().getProperty('RECAPTCHA_SECRET');
  if (!secret) return { ok:true };            // 未設定＝無効（デプロイしても予約は止まらない）
  if (!token)  return { ok:false, message:'認証に失敗しました。ページを再読み込みのうえ、もう一度お試しください。' };
  try {
    var res  = UrlFetchApp.fetch('https://www.google.com/recaptcha/api/siteverify', {
      method: 'post',
      payload: { secret: secret, response: token },
      muteHttpExceptions: true
    });
    var data = JSON.parse(res.getContentText());
    // 甘めの閾値0.3（レート制限との多層防御で正規客の誤ブロックを回避）
    if (data && data.success && (typeof data.score !== 'number' || data.score >= 0.3)) {
      return { ok:true, score:data.score };
    }
    return { ok:false, message:'自動送信の疑いがあり受け付けできませんでした。恐れ入りますが、お電話（' + SETTINGS.GYM_PHONE + '）でもご予約いただけます。' };
  } catch(e) {
    Logger.log('reCAPTCHA検証エラー: ' + e.message);
    return { ok:true, degraded:true };        // 検証系の障害時は予約を止めない（可用性優先）
  }
}

// ── 予約確定 ──
function makeReservation(params) {
  // ── reCAPTCHA（人間確認・ボット遮断の最終形）──
  var human = verifyRecaptcha(params.recaptchaToken);
  if (!human.ok) return { success:false, message: human.message };

  // ── 受付締め切り（午前枠＝前日22時／それ以外＝開始3時間前）──
  //   枠表示(buildAvailableSlots)と同じ _lbBookingOpen を使う。確定側に無いと、
  //   締切前に取得したCSVを開いたまま送信する／startISOを直接POSTする経路で成立してしまう
  //   （2026-09-25 Codexレビュー指摘。トレーナー就寝後に朝の予約が入る事故をここで止める）。
  var _bkStart = new Date(params.startISO);
  if (!isNaN(_bkStart.getTime())) {
    var _bkCfg = _lbBookingCfg(SETTINGS);
    if (!_lbBookingOpen(_bkStart.getTime(), new Date().getTime(), _bkCfg)) {
      return { success: false, message: _lbBookingDeadlineText(_bkStart.getTime(), _bkCfg) + '別のお時間をお選びください。' };
    }
  }

  // ── 入力検証＋レート制限（無認証エンドポイント乱用・偽予約スパム対策）──
  var guard = validateAndRateLimit(params);
  if (!guard.ok) return { success:false, message: guard.message };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    //   ★設計105 S3：モードを読む（ロックの後）。freeze・ledger の truth が合わない → 何も書かずに返す（文は §4-5）
    var _rg = _lbResvGate(); if (_rg.refuse) return { success: false, message: _lbS3LpMessage(_rg.refuse) };
    var start = new Date(params.startISO);
    // 体験は表示60分・確保90分（2026-09-25）。end＝実際に押さえる終了（カレンダー・空き照合・台帳）。
    //   endShown＝お客様にお伝えする終了（60分）。混同すると「90分と案内してしまう」ので変数を分ける。
    var end      = new Date(start.getTime() + SETTINGS.TRIAL_SESSION_MINUTES * 60000);
    var endShown = new Date(start.getTime() + SETTINGS.SESSION_MINUTES * 60000);
    var tz    = SETTINGS.TIMEZONE;

    var calB1      = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
    var cal1F      = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_1F);
    // [消化]は席が空くため施設キャパから除外（共通ルール）
    var _noConsumed = function(ev){ return ev.getTitle().indexOf('[消化]') !== 0; };
    // 境界で接するだけの予定は競合ではない（getEvents は end ちょうどに始まる予定も返す・2026-09-26）
    var _ovl = function (ev) { return _noConsumed(ev) && _lbEventOverlaps(ev, start.getTime(), end.getTime()); };
    var conflictB1 = calB1.getEvents(start, end).filter(_ovl);
    var conflict1F = cal1F.getEvents(start, end).filter(_ovl);
    if (conflictB1.length > 0 || conflict1F.length > 0) {
      return { success:false, message:'この時間帯はすでに予約が入りました。別の時間をお選びください。' };
    }

    var targetTrainerId = params.trainerId || '';
    var assigned = null;

    function checkTrainerAvailable(tr) {
      var cal = CalendarApp.getCalendarById(tr.email);
      if (!cal) return false;
      var evs    = cal.getEvents(start, end);
      var shifts = [], reserved = [];
      for (var j = 0; j < evs.length; j++) {
        var t = evs[j].getTitle();
        if (isShiftEvent(t)) {
          shifts.push({ start: evs[j].getStartTime(), end: evs[j].getEndTime() });
        } else if (_lbIsBusyTitle(t)) {
          // ★休憩・ブロックも「埋まり」（2026-10-02）。
          //   ここが [RESERVED]/✅ だけを見ていたため、トレーナーが自分のカレンダーに
          //   作ったブロックや休憩に新規体験が入ってしまっていた。
          //   空き枠の表示側（buildAvailableSlots）はブロックを除外しているのに、
          //   確定側の判定がそれより緩く、表示と確定が食い違っていた。
          //   判定は1か所（_lbIsBusyTitle）に寄せ、表示と確定でずれないようにする。
          reserved.push({ start: evs[j].getStartTime(), end: evs[j].getEndTime() });
        }
      }
      var s = start, e = end;
      // 出勤内かは表示どおりの60分で見る＝退勤時刻ぎりぎりの枠も体験を受けられる（90分の超過は許す・2026-09-25）。
      // 他のお客様の予約との重なりは、実際に押さえる90分で見る＝ぶつかる枠は確実に弾く。
      var onShift   = shifts.some(function(sh){ return s >= sh.start && endShown <= sh.end; });
      var notBooked = !reserved.some(function(r){ return s < r.end && e > r.start; });
      return onShift && notBooked;
    }

    if (targetTrainerId) {
      for (var t = 0; t < CALENDAR_IDS.TRAINERS.length; t++) {
        var tr = CALENDAR_IDS.TRAINERS[t];
        if (tr.id !== targetTrainerId) continue;
        if (checkTrainerAvailable(tr)) { assigned = tr; break; }
      }
    } else {
      // 優先順位：沖(C) > 中野(A) > 鈴木(B)
      var priorityOrder = ['C', 'A', 'B'];
      for (var p = 0; p < priorityOrder.length; p++) {
        var tr = CALENDAR_IDS.TRAINERS.filter(function(t){ return t.id === priorityOrder[p]; })[0];
        if (tr && checkTrainerAvailable(tr)) { assigned = tr; break; }
      }
    }

    if (!assigned) {
      return { success:false, message:'この時間帯は対応できるトレーナーがいません。別の時間をお選びください。' };
    }

    // ① キャパシティカレンダーに登録
    var reserveTitle = '[RESERVED] 体験_' + assigned.name.split(' ')[0] + '_' + _lbWithSama(params.customerName);   // 敬称は1つに畳む（2026-09-16）
    var reserveDesc  = '担当：' + assigned.name + '\nTEL：' + params.customerPhone + '\nEmail：' + params.customerEmail + (params.customerNote ? '\n備考：' + params.customerNote : '');
    var trTitle = '✅ ' + params.customerName + '様｜カウンセリング';
    var trDesc = '担当：' + assigned.name + '\nお客様：' + params.customerName + ' 様\nTEL：' + params.customerPhone + '\nEmail：' + params.customerEmail + (params.customerNote ? '\n備考：' + params.customerNote : '');
    var _b1Ev;
    if (_rg.mode === 'd1') {
      //   ★設計105 §4-1：Worker で trial を確定 → B1・担当に予定（lbrid・印）→ 2回目の読み（NG は自分の予定を消して void）→ ack commit。1F は今どおり（判定に使わない）
      var _lp = _lbS3LpTrial({ trainer: assigned, start: start, end: end, b1Title: reserveTitle, b1Desc: reserveDesc, trTitle: trTitle, trDesc: trDesc, opId: _lbScreenOpId(params.opId) });   // 画面の op_id は UUID v4 だけ（関門② 01a2838d）
      if (!_lp.ok) return { success: false, message: _lbS3LpMessage(_lp.res) };
      _b1Ev = _lp.b1Ev;
      try { cal1F.createEvent(reserveTitle, start, end, { description: _lbDescWithRid(reserveDesc, _lp.rid) }); } catch (e1F) { _lbResvCount('apply_fail'); }
    } else {
    _b1Ev = calB1.createEvent(reserveTitle, start, end, { description: reserveDesc });   // 設計90：B1 の予定 ID＝体験の記録の鍵
    cal1F.createEvent(reserveTitle, start, end, { description: reserveDesc });

    // ② トレーナーカレンダーに登録
    var trainerCal = CalendarApp.getCalendarById(assigned.email);
    if (trainerCal) {
      trainerCal.createEvent(trTitle, start, end, { description: trDesc });
    }
    }

    // ③ スタッフLINEグループへ通知
    sendLineReservationNotice(params, assigned, start, end);

    // ④ お客様へ確認メール送信
    sendCustomerMail(params, assigned, start, endShown);   // end はモニターの文面の「〜終了」だけで使う＝60分（時間割が60分）。通常の文面は「所要時間：75分」（設計92）

    // ⑤ スプレッドシートに記録
    recordReservation(params, assigned, start, endShown);   // 台帳は表示と同じ60分（実際の確保90分はカレンダー側が持つ）

    // ⑤-2 体験の記録（設計90・LB_TRIAL_LOG が on のときだけ・同じロックの中）。失敗しても予約の結果は変えない
    try { if (typeof _lbTrialOnWeb === 'function') _lbTrialOnWeb(params, assigned, start, end, _b1Ev); } catch (eTrial) { try { _lbTrialRouteCount('web', 'outer'); } catch (eTrial2) {} }   // 設計120 I-TRU43：握りつぶさず数える

    // ⑥ キャッシュ更新
    invalidateCache();

    // ⑦ レート制限カウンタ加算（予約成立時のみ）
    markReservationSuccess(guard);

    return { success:true, trainerName: assigned.name, trainerId: assigned.id };

  } catch(e) {
    return { success:false, message: e.message };
  } finally {
    lock.releaseLock();
  }
}

// ── スタッフLINEグループへ予約通知 ──
function sendLineReservationNotice(params, trainer, start, end) {
  var tz  = SETTINGS.TIMEZONE;
  var dow = ['日','月','火','水','木','金','土'][start.getDay()];
  var s   = Utilities.formatDate(start, tz, 'yyyy年MM月dd日') + '（' + dow + '）' + Utilities.formatDate(start, tz, 'HH:mm');
  //   設計92：見せる終了＝開始＋75分（押さえる90分の終了ではない・2026-12-08 オーナー決定）。モニターはお客様への案内が60分なので60分。
  //     分数が読めなければ今の表示（押さえる終了）のまま
  var _shownMin = trialShownMinutes_(params);
  var e   = Utilities.formatDate((typeof _shownMin === 'number' && isFinite(_shownMin)) ? new Date(start.getTime() + _shownMin * 60000) : end, tz, 'HH:mm');

  var utmSource   = params.utmSource   || 'direct';
  var utmMedium   = params.utmMedium   || 'none';
  var utmCampaign = params.utmCampaign || 'none';

  var text =
    '【新規体験予約】\n\n' +
    'お名前：' + params.customerName + ' 様\n' +
    '日時：' + s + '〜' + e + '\n' +
    '担当：' + trainer.name + '\n' +
    '電話：' + params.customerPhone + '\n' +
    (params.customerNote ? '備考：' + params.customerNote + '\n' : '') +
    '\n流入元\n' +
    'ソース：' + utmSource + '\n' +
    'メディア：' + utmMedium + '\n' +
    'キャンペーン：' + utmCampaign + '\n' +
    (params.utmContent ? '広告CR：' + params.utmContent + '\n' : '') +
    (params.diagId     ? '診断ID：' + params.diagId     + '\n' : '') +
    (params.refDomain  ? '参照元：' + params.refDomain  + '\n' : '') +
    (params.gclid      ? '※Google広告クリック\n'                  : '') +
    '\nよろしくお願いします🙏';

  //   ★結果を見る（2026-10-13・設計17）。それまで応答コードを見ておらず、失敗しても誰も気づけなかった。
  //     体験予約は通知が台帳記録より先なので、成立を確かめて送り直すことができない。
  //     → 送り直さず、オーナーへメールで知らせる（notify_retry に alert で積む）。
  var _code = 0, _body = '';
  try {
    var _res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + LINE_CONFIG.TOKEN },
      payload: JSON.stringify({
        to: LINE_CONFIG.GROUP_ID,
        messages: [{ type: 'text', text: text }]
      }),
      muteHttpExceptions: true
    });
    try { _code = Number(_res.getResponseCode()); } catch (eC) { _code = 0; }
    if (_code === 200) { Logger.log('LINE通知送信完了'); return; }
    try { _body = String(_res.getContentText()).slice(0, 200); } catch (eB) {}
    Logger.log('LINE通知失敗 HTTP' + _code + ': ' + _body);
  } catch(err) {
    _code = 'EXCEPTION'; _body = 'delivery_unknown: ' + String(err.message).slice(0, 180);
    Logger.log('LINE通知エラー: ' + err.message);
  }
  try { _lbLogNotifyFail(typeof _code === 'number' ? 'HTTP_' + _code : String(_code), 'trial_staff', _body); } catch (eL) {}
  try { _lbNqRecordAlert('trial_staff', 'legacy', LINE_CONFIG.GROUP_ID, text, _code, _body); } catch (eQ) { Logger.log('通知の記録に失敗: ' + eQ.message); }
}

// ── 予約データ記録 ──
function recordReservation(params, trainer, start, end) {
  try {
    var ss = SpreadsheetApp.openById(SETTINGS.SPREADSHEET_ID);
    var sheet = ss.getSheetByName('reservations');
    // 末尾に列を追加する形にする（既存11列の位置は変えない＝過去データに影響しない）
    var RES_HEADERS = [
      '予約日時', 'お客様名', 'メール', '電話', '担当トレーナー', 'トレーナーID',
      '備考', 'utm_source', 'utm_medium', 'utm_campaign', '記録日時',
      '広告CR', '診断ID', 'gclid', '参照元'
    ];
    if (!sheet) {
      sheet = ss.insertSheet('reservations');
      sheet.getRange(1,1,1,RES_HEADERS.length).setValues([RES_HEADERS]);
    } else {
      // 列を増やした際に既存シートのヘッダーを補う（不足分を右端に足すだけ・既存列は触らない）
      var lastCol = sheet.getLastColumn();
      if (lastCol > 0 && lastCol < RES_HEADERS.length) {
        sheet.getRange(1, lastCol + 1, 1, RES_HEADERS.length - lastCol)
             .setValues([RES_HEADERS.slice(lastCol)]);
      }
    }
    var tz = SETTINGS.TIMEZONE;
    sheet.appendRow([
      Utilities.formatDate(start, tz, 'yyyy/MM/dd HH:mm'),
      sanitizeCell(params.customerName),
      sanitizeCell(params.customerEmail),
      sanitizeCell(params.customerPhone),
      trainer.name,
      trainer.id,
      sanitizeCell(params.customerNote || ''),
      sanitizeCell(params.utmSource   || 'direct'),
      sanitizeCell(params.utmMedium   || 'none'),
      sanitizeCell(params.utmCampaign || 'none'),
      Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd HH:mm'),
      sanitizeCell(params.utmContent || ''),   // 広告CR＝Metaの広告名（どのCR由来かの特定）
      sanitizeCell(params.diagId     || ''),   // 診断ID（診断ログと突合して行動を追う）
      sanitizeCell(params.gclid      || ''),   // Google広告のクリックID（オフラインCVインポート用）
      sanitizeCell(params.refDomain  || '')    // 参照元ドメイン（LPで捕捉した真の流入元）
    ]);
  } catch(e) {
    Logger.log('予約記録エラー: ' + e.message);
  }
}

// ── お客様への確認メール ──
/** モニター経由の予約か。台帳・通知・文面の分岐はすべてこの1箇所で決める */
function isMonitor_(medium) {
  return String(medium || '') === 'monitor';
}

/** 設計92：体験を見せる長さ（分）。モニターは時間割（当日の60分）に合わせて SESSION_MINUTES、それ以外は TRIAL_SHOWN_MINUTES */
function trialShownMinutes_(params) {
  return isMonitor_(params && params.utmMedium) ? SETTINGS.SESSION_MINUTES : SETTINGS.TRIAL_SHOWN_MINUTES;
}

/** 設計92：メールの「所要時間：◯分」の分数。TRIAL_SHOWN_MINUTES が数でなければ今までの60分（「undefined分」を出さない・関門③） */
function trialMailMinutes_() {
  var m = SETTINGS.TRIAL_SHOWN_MINUTES;
  return (typeof m === 'number' && isFinite(m) && m > 0) ? m : SETTINGS.SESSION_MINUTES;
}

/** 道案内。モニター用と通常用で同じものを使う（住所を変えたとき片方だけ古くなるのを防ぐ） */
function placeText_() {
  return '吉祥寺駅からサンロード商店街を通り抜け、住宅街をまっすぐお進みください。' +
         '後藤歯科医院の左横道に入り、右手に出てくる白いガラス張りの建物の奥にございます。' +
         '（吉祥寺駅より徒歩約10分）';
}

/**
 * モニター経由の予約完了メール。
 * 「無料体験」ではなく「適正・条件を確認する場」として伝える。
 * 当日の60分を分単位で示し、**最後の10分に費用の話をすることを先に書く**。
 * 何が起きるか分からない時間に向かうとき、人は最悪を想像するため。
 */
function monitorCustomerBody_(name, s, e, mapUrl) {
  return name + ' 様\n\n' +
    'モニターの体験予約を承りました。\n' +
    '当日は適正・条件等が合うか確認させていただきます。\n' +
    'お会いできるのを楽しみにしております。\n\n' +
    '--------------------------------\n' +
    '■ 日時\n' +
    '　' + s + ' 〜 ' + e + '\n' +
    '　お時間ちょうど〜5分前頃にお越しください。\n\n' +
    '■ 場所\n' +
    '　' + SETTINGS.GYM_ADDRESS + '\n' +
    '　' + placeText_() + '\n' +
    '　' + mapUrl + '\n\n' +
    monitorDayFlowText_() +
    '--------------------------------\n' +
    '■ 当日までにご用意ください\n\n' +
    '　直近3日ぶんのお食事の記録\n\n' +
    '　写真でも、メモでも構いません。\n' +
    '　思い出せる範囲で結構です。\n\n' +
    '　バルクアップは、トレーニングだけでは進みません。\n' +
    '　いま何をどれだけ食べているかが分かって、はじめて設計ができます。\n\n' +
    monitorBringText_() +
    '--------------------------------\n\n' +
    'ご都合が変わった場合は、このメールにご返信いただくか、\n' +
    '公式LINEへご連絡ください。\n\n' +
    '　' + SETTINGS.LINE_URL + '\n\n' +
    '--------------------------------\n' +
    'パーソナルジム TOKOWAKA 吉祥寺\n' +
    '店主　中野\n' +
    SETTINGS.GYM_ADDRESS + '\n' +
    'https://tokowaka-gym.com/\n';
}

/** 当日の流れ。予約完了メールと、宿題を知らない方への前日メールで使う */
function monitorDayFlowText_() {
  return '--------------------------------\n' +
         '■ 当日の60分\n\n' +
         '　はじめの20分　いまのお身体と、これまでの経緯を伺います\n' +
         '　つぎの30分　　実際に動きを確認させていただきます\n' +
         '　最後の10分　　目指せる変化と、そこまでの道筋をご説明します\n' +
         '　　　　　　　　モニターとしてお進みいただける場合の進め方と\n' +
         '　　　　　　　　費用も、このときにお伝えします\n\n';
}

/** 持ち物。同上 */
function monitorBringText_() {
  return '--------------------------------\n' +
         '■ 持ち物\n\n' +
         '　ウェア・シューズ・お水はご用意しています。\n' +
         '　そのままお越しください。\n' +
         '　ご自身のものをお持ちいただいても構いません。\n\n';
}

/**
 * 食事の記録（宿題）を案内し始めた日。
 * ★これより前のご予約は、宿題を受け取っていない。前日メールで宿題の話をすると
 *   「何の話か分からない」ものが届く。日付で切って出し分ける。
 */
var MONITOR_HOMEWORK_FROM = new Date(2026, 9, 16);   // 2026-10-16

/** モニター経由の前日メール。完了メールの再送にしない。新しい情報だけを置く */
function monitorReminderBody_(name, s, trainer, bookedAt) {
  /* ★前日は「再送を避ける」より「準備ができる」を優先する（2026-10-16 オーナー指示）。
     当日やることと持ち物は、予約完了メールで一度お伝えしているが、
     人が実際に準備するのは前日。ここで改めて出す。
     宿題（食事の記録）だけは、案内した方にだけ出す。 */
  var gotHomework = (bookedAt instanceof Date && bookedAt >= MONITOR_HOMEWORK_FROM);

  return name + ' 様\n\n' +
    '明日、' + s + ' にお待ちしております。\n' +
    '担当は ' + (trainer || '当店トレーナー') + ' です。\n\n' +
    'バルクアッププログラム モニターへのお申し込み、ありがとうございます。\n' +
    '明日は、下記の流れで進めさせていただきます。\n\n' +

    monitorDayFlowText_() +

    (gotHomework
      ? ('--------------------------------\n' +
         '■ お食事の記録\n\n' +
         '　完璧でなくて大丈夫です。\n' +
         '　思い出せる範囲のメモでも、写真が数枚でも構いません。\n' +
         '　「記録が取れなかった」という場合も、正直にお伝えください。\n\n')
      : '') +

    monitorBringText_() +

    '--------------------------------\n' +
    '■ 場所\n\n' +
    '　' + SETTINGS.GYM_ADDRESS + '\n' +
    '　' + placeText_() + '\n\n' +
    '　迷われた場合は、公式LINEへご連絡ください。\n' +
    '　' + SETTINGS.LINE_URL + '\n\n' +
    '--------------------------------\n\n' +
    '明日お会いしましょう。\n\n' +
    'パーソナルジム TOKOWAKA 吉祥寺\n' +
    (trainer || '') + '\n';
}

function sendCustomerMail(params, trainer, start, end) {
  var s      = Utilities.formatDate(start, SETTINGS.TIMEZONE, 'yyyy年MM月dd日（E）HH:mm');
  var e      = Utilities.formatDate(end,   SETTINGS.TIMEZONE, 'HH:mm');
  var mapUrl = 'https://share.google/WT75kEhN0OnW3SFd9';

  /* モニター経由（/monitor/ から取られた予約）だけ、専用の文面を送る。
     ★印が無い・違うときは、必ず下の通常の文面に落ちる。
       間違える向きを、害の小さい側（通常のお客様に通常の文面）に固定している。 */
  if (isMonitor_(params.utmMedium)) {
    GmailApp.sendEmail(
      params.customerEmail,
      '【ご予約を承りました】バルクアッププログラム モニター 体験予約',
      monitorCustomerBody_(params.customerName, s, e, mapUrl),
      { name: SETTINGS.GYM_NAME }
    );
    return;
  }

  var body =
    params.customerName + ' 様\n\n' +
    'お世話になります。\n' +
    SETTINGS.GYM_NAME + 'の中野と申します。\n\n' +
    'この度は体験トレーニングのご予約をいただき、\n' +
    '誠にありがとうございます！\n\n' +
    '当日の詳細をお送りいたします。\n\n' +
    '◼️ 日時\n' +
    s + '〜 所要時間：' + trialMailMinutes_() + '分\n' +   // 設計92：体験は75分を目安（通常の文面だけ・モニターは別の文面）
    'お時間ちょうど〜5分前頃にお越しください。\n\n' +
    '◼️ 場所\n' +
    SETTINGS.GYM_ADDRESS + '\n' +
    mapUrl + '\n\n' +
    '吉祥寺駅からサンロード商店街を通り抜け、住宅街をまっすぐお進みください。' +
    '後藤歯科医院の左横道に入り、右手に出てくる白いガラス張りの建物の奥にございます。' +
    '（吉祥寺駅より徒歩約10分）\n\n' +
    '◼️ 持ち物\n' +
    '手ぶらでOKです。\n' +
    'ウォーターサーバー・上下ウェア・シューズの貸し出しをご用意しておりますので、' +
    'お気軽にご利用ください。ご自身のものをお持ちいただいても構いません。\n\n' +
    '◼️ 体験料金\n' +
    '無料\n' +
    '※ 時期のキャンペーンにより条件が異なります。\n\n' +
    '◼️ 事前カウンセリングフォームのご記入のお願い\n' +
    '当日、より充実したセッションをご提供するために、\n' +
    '事前にお客様のお身体の状態やご要望をお聞かせいただけますと幸いです。\n' +
    'お時間のある際に、当日までにご回答いただけますと大変助かります。\n\n' +
    '▼ カウンセリングフォーム（所要3〜5分）\n' +
    'https://forms.gle/2FgagsPeXwwyVZf49\n\n' +
    'キャンセルやお時間の変更等がございましたら、\n' +
    '必ず事前にご連絡ください。\n\n' +
    '当日を楽しみにお待ちしております。\n' +
    'どうぞよろしくお願いいたします。\n\n' +
    '━━━━━━━━━━━━━━━\n' +
    SETTINGS.GYM_NAME + '\n' +
    'Tel : ' + SETTINGS.GYM_PHONE + '\n' +
    SETTINGS.GYM_ADDRESS + '\n' +
    '━━━━━━━━━━━━━━━';

  GmailApp.sendEmail(
    params.customerEmail,
    '【ご予約確認】体験トレーニングのご予約ありがとうございます | ' + SETTINGS.GYM_NAME,
    body,
    { name: SETTINGS.GYM_NAME }
  );
}

// 前日メールの宛先・件名・本文（設計119 R-9：今の文面を1文字も変えずに関数へ移した。今の経路と X1 の経路の両方が使う）
//   row＝reservations の1行・reservedDate＝その行の予約日時（Date）
function reminderMail_(row, reservedDate) {
  var tz            = SETTINGS.TIMEZONE;
  var customerName  = row[1] || '';
  var customerEmail = row[2] || '';
  var trainerName   = row[4] || '';
  var utmMedium     = row[8] || '';   // 9列目＝utm_medium。モニター判別はこれだけ
  var dow = ['日','月','火','水','木','金','土'][reservedDate.getDay()];
  var dateLabel = (reservedDate.getMonth()+1) + '月' + reservedDate.getDate() + '日（' + dow + '）' +
                  Utilities.formatDate(reservedDate, tz, 'HH:mm');
  var mapUrl = 'https://share.google/WT75kEhN0OnW3SFd9';

  var body =
    customerName + ' 様\n\n' +
    'お世話になります。\n' +
    SETTINGS.GYM_NAME + 'の中野と申します。\n\n' +
    '明日のご予約についてご確認のご連絡です。\n\n' +
    '◼️ 日時\n' +
    dateLabel + '〜 所要時間：' + trialMailMinutes_() + '分\n' +   // 設計92
    'お時間ちょうど〜5分前頃にお越しください。\n\n' +
    '◼️ 担当トレーナー\n' +
    trainerName + '\n\n' +
    '◼️ 場所\n' +
    SETTINGS.GYM_ADDRESS + '\n' +
    mapUrl + '\n\n' +
    '吉祥寺駅からサンロード商店街を通り抜け、住宅街をまっすぐお進みください。' +
    '後藤歯科医院の左横道に入り、右手に出てくる白いガラス張りの建物の奥にございます。' +
    '（吉祥寺駅より徒歩約10分）\n\n' +
    '◼️ 持ち物\n' +
    '手ぶらでOKです。\n' +
    'ウォーターサーバー・上下ウェア・シューズの貸し出しをご用意しておりますので、' +
    'お気軽にご利用ください。ご自身のものをお持ちいただいても構いません。\n\n' +
    '◼️ 体験料金\n' +
    '無料\n' +
    '※ 時期のキャンペーンにより条件が異なります。\n\n' +
    '◼️ 事前カウンセリングフォームについて\n' +
    'まだご回答いただいていない方は、カウンセリング時までにご回答いただけますと幸いです。\n' +
    'お客様のお身体の状態やご要望をあらかじめ把握することで、\n' +
    '当日のセッションをよりお客様に合った内容でご提供できます。\n\n' +
    '▼ カウンセリングフォーム（所要3〜5分）\n' +
    'https://forms.gle/2FgagsPeXwwyVZf49\n\n' +
    'キャンセルやお時間の変更等がございましたら、\n' +
    '必ず事前にご連絡ください。\n\n' +
    '明日お会いできることを楽しみにしております。\n' +
    'どうぞよろしくお願いいたします。\n\n' +
    '━━━━━━━━━━━━━━━\n' +
    SETTINGS.GYM_NAME + '\n' +
    'Tel : ' + SETTINGS.GYM_PHONE + '\n' +
    SETTINGS.GYM_ADDRESS + '\n' +
    '━━━━━━━━━━━━━━━';

  /* モニター経由だけ差し替える。印が無ければ通常の文面のまま */
  var isM = isMonitor_(utmMedium);
  return {
    to: customerEmail,
    subject: isM ? ('【明日】バルクアッププログラム モニター 体験予約')
                 : ('【明日のご予約確認】体験トレーニングのご予約について | ' + SETTINGS.GYM_NAME),
    body: isM ? monitorReminderBody_(customerName, dateLabel, trainerName,
                                     (row[10] instanceof Date ? row[10] : null)) : body
  };
}

// ── 前日リマインドメール送信 ──
//   ★設計119 R-9（X1）：スイッチ LB_REMIND_FIX が 'on' のときだけ新しい経路（sendReminderMailsFixed_）。既定（off）は今の経路のまま
//     今の経路も、実行ログに氏名・メールアドレスを出さない（件数だけ）
function sendReminderMails() {
  if (typeof remindFixOn_ === 'function' && remindFixOn_()) return sendReminderMailsFixed_();
  try {
    var ss    = SpreadsheetApp.openById(SETTINGS.SPREADSHEET_ID);
    var sheet = ss.getSheetByName('reservations');
    if (!sheet) { Logger.log('reservationsシートが存在しません'); return; }

    var tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);

    var data = sheet.getDataRange().getValues();
    var sent = 0;

    var tomorrowStart = new Date(tomorrow); tomorrowStart.setHours(0,0,0,0);
    var tomorrowEnd   = new Date(tomorrow); tomorrowEnd.setHours(23,59,59,999);

    for (var i = 1; i < data.length; i++) {
      var row           = data[i];
      var reservedAt    = row[0];
      var customerEmail = row[2] || '';

      if (!customerEmail) continue;

      var reservedDate;
      if (reservedAt instanceof Date) {
        reservedDate = reservedAt;
      } else {
        reservedDate = new Date(reservedAt);
      }
      if (isNaN(reservedDate.getTime())) continue;
      if (reservedDate < tomorrowStart || reservedDate > tomorrowEnd) continue;

      var mp = reminderMail_(row, reservedDate);
      GmailApp.sendEmail(mp.to, mp.subject, mp.body, { name: SETTINGS.GYM_NAME });
      sent++;
    }
    Logger.log('リマインドメール送信完了: ' + sent + '件');
  } catch(e) {
    Logger.log('リマインドメールエラー（理由の鍵）: ' + String((e && e.name) || 'Error'));   // e.message は宛先などを含みうる＝出さない
  }
}

// ============================================================ 設計119 R-9（X1）前日メールの直し（2026-12-24・既定 off）
//   スイッチ：Script Property LB_REMIND_FIX＝'on' のときだけ（remindFixSetOn／remindFixSetOff）。読めなければ off（今の経路）
//   ① 送る前に、同じ開始時刻で同じ電話（説明欄の TEL：）の B1 の予定があるかを見る。無ければ送らない（取り消した方に送らない）
//   ② 送った記録はシート remind_log（Reservation シートと同じブック）に追記だけ：sending → sent／stuck／failed。dup・skipped も追記
//      鍵＝「予約日時｜記録日時」（JST の yyyy-MM-dd HH:mm）。行番号は使わない。氏名・メール・電話は書かない
//   ③ 送る前にロックの中で鍵の最後の行を見て（remind_log は回の最初に1回だけ読み、ロックの中は末尾200行だけ）、sending／sent／stuck／failed／dup が在れば送らない（二重に送らない）
//      送る関数が例外＝stuck（送ったか分からない・送り直さない）。10分を過ぎた sending は次の回の最初に stuck（鍵ごとに1回）
//   ④ 同じ鍵の Reservation の行が2つ以上＝dup（どちらにも送らない）
//   ⑤ 実行ログは件数だけ。毎回オーナーへ件数のメール（送った・送らない・stuck・dup・版の印）
//   ★判定できないとき（カレンダーが読めない・ロックが取れない・remind_log の見出しが違う）は送らない側へ倒し、その数をオーナーへ出す
//   不変条件：ops/MODEL.md I-RM1〜I-RM5
var LB_REMIND_BUILD = '2026-12-24e 設計119 R-9 X1 関門② 4周目：押し出しの見張りは自分の追記の数を引く（候補が多くても自分の分で止まらない）・ロックの中はこの回に増えた行を全部読む（200行＋自分の分まで）・log_overflow が何日続いているかを数えてオーナーへ（LB_REMIND_OVERFLOW）／前版 2026-12-24d 設計119 R-9 X1 関門② 3周目：回の最初の読みの行数を覚え、ロックの中で増えた行が200（末尾の読みの幅）を超えたら送らずにその回を止める（log_overflow）／前版 2026-12-24c 設計119 R-9 X1 関門② 2周目：ロックの中は remind_log の末尾200行を読んで鍵の最後の行を見る（行番号に頼らない＝行が消されても見落とさない）・送る直前にカレンダーが読めないは calendar_recheck_error で分けて数える・明日の境は JST を明示して作る／前版 2026-12-24b 設計119 R-9 X1 関門②：時刻は JST の分で比べる・送る直前に予定をもう一度確かめる・remind_log は回の最初に1回だけ読み範囲が足りなければ止める（log_overflow）・ロックの中は増えた行だけ・例外のログは理由の鍵だけ／前版 2026-12-24a 設計119 R-9 X1 前日メール：B1 の予定（時刻と電話）が無ければ送らない・remind_log に追記（鍵＝予約日時｜記録日時）・二重に送らない・10分の sending は stuck・dup は送らない・ログは件数だけ・毎回オーナーへ件数（既定 off＝LB_REMIND_FIX）';
var REMIND_FIX = { PROP: 'LB_REMIND_FIX', SHEET: 'remind_log', HEAD: ['key', 'state', 'at', 'why', 'by'], STUCK_MS: 600000, READ_DAYS: 9, READ_MAX: 3000, TAIL: 200, LOCK_MS: 10000,
  BLOCK: { sending: 1, sent: 1, stuck: 1, failed: 1, dup: 1 } };

function remindFixOn_() {
  try { return String(PropertiesService.getScriptProperties().getProperty(REMIND_FIX.PROP) || '') === 'on'; } catch (e) { return false; }
}
function remindFixSetOn() { PropertiesService.getScriptProperties().setProperty(REMIND_FIX.PROP, 'on'); Logger.log('LB_REMIND_FIX=on'); }
function remindFixSetOff() { PropertiesService.getScriptProperties().deleteProperty(REMIND_FIX.PROP); Logger.log('LB_REMIND_FIX=off'); }

function remindDate_(v) {
  if (v === '' || v == null) return null;
  var d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? null : d;
}
/** 鍵＝予約日時｜記録日時（JST）。どちらかが読めなければ null */
function remindKey_(row) {
  var a = remindDate_(row[0]), b = remindDate_(row[10]);
  if (!a || !b) return null;
  return remindMinute_(a) + '|' + remindMinute_(b);
}
/** remind_log（無ければ見出しを書いて作る）。見出しが違えば例外＝送らない */
function remindLogSheet_(ss) {
  var sh = ss.getSheetByName(REMIND_FIX.SHEET);
  if (!sh) {
    sh = ss.insertSheet(REMIND_FIX.SHEET);
    sh.getRange(1, 1, 1, REMIND_FIX.HEAD.length).setValues([REMIND_FIX.HEAD]);
    return sh;
  }
  var h = sh.getRange(1, 1, 1, REMIND_FIX.HEAD.length).getValues()[0];
  for (var i = 0; i < REMIND_FIX.HEAD.length; i++) if (String(h[i]) !== REMIND_FIX.HEAD[i]) throw new Error('REMIND_LOG_BAD_HEAD');
  return sh;
}
/** 鍵ごとの最後の行を map に重ねる（rows＝[key, state, at, …] の並び・古い順）。直近 READ_DAYS 日だけ */
function remindLogApply_(map, rows, nowMs) {
  var from = nowMs - REMIND_FIX.READ_DAYS * 86400000;
  for (var i = 0; i < rows.length; i++) {
    var at = Number(rows[i][2]);
    if (!(at >= from)) continue;
    map[String(rows[i][0])] = { state: String(rows[i][1]), at: at };
  }
  return map;
}
/** 回の最初に1回だけ読む：末尾から READ_MAX 行。読んだ範囲のいちばん古い行が READ_DAYS 日より新しく、その前にも行がある＝範囲が足りない（overflow）
 *   返す：{ map: { 鍵: { state, at } }, overflow: true/false, lastAtStart: 読んだときの最後の行の番号（ロックの中の押し出しの見張りに使う） } */
function remindLogRead_(sh, nowMs) {
  var last = sh.getLastRow(), out = { map: {}, overflow: false, lastAtStart: last, own: 0 };
  if (last < 2) return out;
  var n = Math.min(last - 1, REMIND_FIX.READ_MAX);
  var v = sh.getRange(last - n + 1, 1, n, REMIND_FIX.HEAD.length).getValues();
  if (last - 1 > n && Number(v[0][2]) >= nowMs - REMIND_FIX.READ_DAYS * 86400000) out.overflow = true;
  remindLogApply_(out.map, v, nowMs);
  return out;
}
/** ロックの中：末尾から TAIL 行だけ読み、鍵ごとの最後の行を返す（行番号に頼らない＝途中の行が消されて詰まっても、
 *   ほかの実行がその後に足した行を見落とさない）。回の最初の読み（map）に無い鍵・古い状態はこちらを優先する */
function remindLogTail_(sh, size) {
  var last = sh.getLastRow(), out = {};
  if (last < 2) return out;
  var n = Math.min(last - 1, size || REMIND_FIX.TAIL);
  return remindLogApply_(out, sh.getRange(last - n + 1, 1, n, REMIND_FIX.HEAD.length).getValues(), Date.now());
}
/** ロックの中の末尾の読み。回の最初の読みの後に増えた行（自分の分も含む）が TAIL を超えたら null＝末尾から押し出された記録があるかもしれない
 *   ＝送らずにその回を止める（log_overflow）。★途中の行の削除と、200行を超える追記が同じ回に重なると差が小さく見えて気づけない（MODEL I-RM2 の限界） */
function remindTailGuard_(sh, st0) {
  var added = sh.getLastRow() - st0.lastAtStart;                 // この回の最初の読みの後に増えた行（自分の分も含む）
  if (added - (st0.own || 0) > REMIND_FIX.TAIL) return null;       // ほかの実行の追記が TAIL を超えた＝押し出しの恐れ
  return remindLogTail_(sh, Math.max(REMIND_FIX.TAIL, added));     // 増えた行は全部読む（多くても TAIL＋自分の分）
}
/** 鍵の今の状態：末尾の読み（tail）に在ればそれ、無ければ回の最初の読み（map） */
function remindLogCur_(tail, st0, key) { return tail[key] || st0.map[key] || null; }
/** 足して map にも写す（自分が足した行は読み直さない） */
function remindLogPut_(sh, st0, key, state, why) {
  remindLogAppend_(sh, key, state, why);
  st0.own = (st0.own || 0) + 1;   // この回で自分が足した行の数（押し出しの見張りで引く）
  st0.map[String(key)] = { state: state, at: Date.now() };
}
/** JST の明日の 00:00:00.000〜23:59:59.999（スクリプトのタイムゾーンに頼らない） */
function remindTomorrowJst_(nowMs) {
  var t = Utilities.formatDate(new Date(nowMs), 'Asia/Tokyo', 'yyyy-MM-dd').split('-');
  var startMs = Date.UTC(Number(t[0]), Number(t[1]) - 1, Number(t[2]) + 1) - 9 * 3600000;
  return { start: new Date(startMs), end: new Date(startMs + 86400000 - 1) };
}
/** 開始の分（JST・シートのタイムゾーンに頼らない） */
function remindMinute_(d) { return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm'); }
/** B1 の予定の一覧から {分｜電話: 1} を作る */
function remindEventMap_(evs) {
  var ev = {};
  for (var j = 0; j < evs.length; j++) {
    var m = /TEL：([^\n]*)/.exec(String(evs[j].getDescription() || ''));
    var ph0 = m ? _lbNormPhone(m[1]) : '';
    if (ph0) ev[remindMinute_(evs[j].getStartTime()) + '|' + ph0] = 1;
  }
  return ev;
}
function remindLogAppend_(sh, key, state, why) { sh.appendRow([String(key), state, Date.now(), why || '', 'auto']); }
function remindLock_() {
  var l = LockService.getScriptLock();
  try { if (l.tryLock(REMIND_FIX.LOCK_MS)) return l; } catch (e) {}
  return null;
}
/** ロックの中で1行足す。足せなければ false（sending のまま残る＝次の回が stuck にする） */
function remindMark_(sh, st0, key, state, why) {
  var l = remindLock_();
  if (!l) return false;
  try { remindLogPut_(sh, st0, key, state, why); return true; } catch (e) { return false; } finally { l.releaseLock(); }
}

function sendReminderMailsFixed_() {
  var st = { cand: 0, sent: 0, noEvent: 0, goneBeforeSend: 0, calRecheckErr: 0, overflowSkip: 0, noPhone: 0, badKey: 0, dup: 0, already: 0, busy: 0, stuck: 0, stuckSwept: 0, failed: 0, markFail: 0, notSent: 0, error: '' };
  try {
    var ss = SpreadsheetApp.openById(SETTINGS.SPREADSHEET_ID);
    var sheet = ss.getSheetByName('reservations');
    if (!sheet) { st.error = 'no_sheet'; return remindFixReport_(st); }
    var log = remindLogSheet_(ss);

    //   ① remind_log は回の最初に1回だけ読む（ロックの外）。範囲が足りなければ送らずに止める
    var L = remindLogRead_(log, Date.now());
    if (L.overflow) { st.error = 'log_overflow'; return remindFixReport_(st); }

    //   ② 10分を過ぎた sending を stuck に（ロックの中は末尾200行だけを読む・鍵ごとに1回）
    var l0 = remindLock_();
    if (!l0) { st.error = 'lock'; return remindFixReport_(st); }
    try {
      var tail0 = remindTailGuard_(log, L);
      if (!tail0) { st.error = 'log_overflow'; return remindFixReport_(st); }
      var nowMs = Date.now(), olds = [], seen0 = {};
      for (var k0 in L.map) seen0[k0] = 1;
      for (var k1 in tail0) seen0[k1] = 1;
      for (var k2 in seen0) { var c0 = remindLogCur_(tail0, L, k2); if (c0 && c0.state === 'sending' && nowMs - c0.at > REMIND_FIX.STUCK_MS) olds.push(k2); }
      for (var q = 0; q < olds.length; q++) { remindLogPut_(log, L, olds[q], 'stuck', 'sending_timeout'); st.stuckSwept++; }
    } finally { l0.releaseLock(); }

    //   ③ 明日の候補（今の経路と同じ選び方）
    var tb = remindTomorrowJst_(Date.now());
    var tomorrowStart = tb.start, tomorrowEnd = tb.end;
    var data = sheet.getDataRange().getValues();
    var cands = [], keyN = {};
    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      if (!(row[2] || '')) continue;
      var d = remindDate_(row[0]);
      if (!d || d < tomorrowStart || d > tomorrowEnd) continue;
      st.cand++;
      var key = remindKey_(row);
      if (!key) { st.badKey++; continue; }
      keyN[key] = (keyN[key] || 0) + 1;
      cands.push({ row: row, d: d, key: key });
    }

    //   ④ B1 の予定（JST の分｜正規化した電話）。読めなければ送らない
    var cal = null, ev = null;
    try {
      cal = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
      ev = remindEventMap_(cal.getEvents(tomorrowStart, new Date(tomorrowEnd.getTime() + 1)));
    } catch (eC) { ev = null; }
    if (!ev) { st.error = 'calendar'; st.notSent = cands.length; return remindFixReport_(st); }

    //   ⑤ 1件ずつ：dup → 予定 → ロックの中で鍵を sending で取る → 送る直前に予定をもう一度 → 送る → sent／stuck
    //     ★B1 の予定は人がカレンダーの画面で消す（ロックの外）＝ロックを持っても防げない。送る直前に確かめ直して窓を狭める（既知の限界は MODEL I-RM1）
    var dupDone = {};
    for (var c = 0; c < cands.length; c++) {
      var x = cands[c];
      if (keyN[x.key] > 1) {
        st.dup++;
        if (!dupDone[x.key]) { dupDone[x.key] = 1; remindMark_(log, L, x.key, 'dup', 'same_key'); }
        continue;
      }
      var ph = _lbNormPhone(x.row[3]);
      if (!ph) { st.noPhone++; remindMark_(log, L, x.key, 'skipped', 'no_phone'); continue; }
      var evKey = remindMinute_(x.d) + '|' + ph;
      if (!ev[evKey]) { st.noEvent++; remindMark_(log, L, x.key, 'skipped', 'no_event'); continue; }
      var l2 = remindLock_();
      if (!l2) { st.busy++; continue; }
      var claimed = false;
      try {
        var tl = remindTailGuard_(log, L), cur = tl ? remindLogCur_(tl, L, x.key) : null;
        if (!tl) { st.error = 'log_overflow'; st.overflowSkip = cands.length - c; }
        else if (cur && REMIND_FIX.BLOCK[cur.state]) st.already++;
        else { remindLogPut_(log, L, x.key, 'sending', ''); claimed = true; }
      } finally { l2.releaseLock(); }
      if (st.overflowSkip) break;   // その1件から後は送らない（数は overflowSkip）
      if (!claimed) continue;
      var still = false, recheckErr = false;
      var m0s = Math.floor(x.d.getTime() / 60000) * 60000;   // その分の頭から1分（秒の端数に頼らない）
      try { still = !!remindEventMap_(cal.getEvents(new Date(m0s), new Date(m0s + 60000)))[evKey]; } catch (eR) { still = false; recheckErr = true; }
      if (recheckErr) { st.calRecheckErr++; if (!remindMark_(log, L, x.key, 'skipped', 'calendar_recheck_error')) st.markFail++; continue; }
      if (!still) { st.goneBeforeSend++; if (!remindMark_(log, L, x.key, 'skipped', 'gone_before_send')) st.markFail++; continue; }
      var mp = reminderMail_(x.row, x.d);
      if (!/^[^@\s]+@[^@\s]+$/.test(String(mp.to))) { st.failed++; if (!remindMark_(log, L, x.key, 'failed', 'bad_email')) st.markFail++; continue; }
      var okSend = false;
      try { GmailApp.sendEmail(mp.to, mp.subject, mp.body, { name: SETTINGS.GYM_NAME }); okSend = true; } catch (eS) { okSend = false; }
      if (okSend) st.sent++; else st.stuck++;
      if (!remindMark_(log, L, x.key, okSend ? 'sent' : 'stuck', okSend ? '' : 'send_error')) st.markFail++;
    }
  } catch (e) { st.error = 'exception:' + String((e && e.name) || 'Error'); }
  return remindFixReport_(st);
}

/** log_overflow が何日続いているか（JST の日付・Script Property LB_REMIND_OVERFLOW＝{ last, n }）。止まった日は数え、止まらずに終えた日は消す。
 *   返す：続いている日数（止まっていなければ 0）。読めない・書けないときは 0 にしない（-1＝分からない） */
function remindOverflowDays_(overflow) {
  try {
    var p = PropertiesService.getScriptProperties();
    var today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    if (!overflow) { p.deleteProperty('LB_REMIND_OVERFLOW'); return 0; }
    var t = today.split('-'), y = new Date(Date.UTC(Number(t[0]), Number(t[1]) - 1, Number(t[2]) - 1));
    var yest = y.getUTCFullYear() + '-' + ('0' + (y.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + y.getUTCDate()).slice(-2);
    var o = null; try { o = JSON.parse(p.getProperty('LB_REMIND_OVERFLOW') || 'null'); } catch (e0) { o = null; }
    var n = (o && o.last === today) ? Number(o.n) || 1 : (o && o.last === yest) ? (Number(o.n) || 0) + 1 : 1;
    p.setProperty('LB_REMIND_OVERFLOW', JSON.stringify({ last: today, n: n }));
    return n;
  } catch (e) { return -1; }
}
/** 件数だけを実行ログとオーナーへ（氏名・メール・電話・鍵を出さない） */
function remindFixReport_(st) {
  var ovDays = remindOverflowDays_(st.error === 'log_overflow');
  st.notSent = st.notSent || (st.noEvent + st.goneBeforeSend + st.calRecheckErr + st.overflowSkip + st.noPhone + st.badKey + st.dup + st.already + st.busy + st.failed);
  var line = '前日メール（X1）：候補 ' + st.cand + '・送った（受け付け） ' + st.sent + '・送らない ' + st.notSent
    + '（予定なし ' + st.noEvent + '・送る直前に予定なし ' + st.goneBeforeSend + '・送る直前にカレンダーが読めない（calendar_recheck_error） ' + st.calRecheckErr + '・記録の押し出しで止めた ' + st.overflowSkip + '・電話なし ' + st.noPhone + '・日時が読めない ' + st.badKey + '・同じ鍵 ' + st.dup + '・送り済み ' + st.already + '・混雑 ' + st.busy + '・宛先の形 ' + st.failed + '）'
    + '・送ったか分からない（stuck） ' + st.stuck + '・前の回の残り（stuck） ' + st.stuckSwept + '・記録できない ' + st.markFail + (st.error ? '・止まった理由 ' + st.error : '')
    + (ovDays > 0 ? '・止まり続けている（' + ovDays + ' 日連続）' : ovDays < 0 ? '・止まり続けている日数は分からない' : '');
  Logger.log(line + '／版 ' + LB_REMIND_BUILD.slice(0, 10));
  try {
    var to = typeof _lbAlertEmail === 'function' ? _lbAlertEmail() : '';
    var warn = st.stuck || st.stuckSwept || st.dup || st.markFail || st.calRecheckErr || st.error;
    if (to) GmailApp.sendEmail(to, '【前日メール】送った ' + st.sent + '・送らない ' + st.notSent + (warn ? '・要確認' : '') + (ovDays > 1 ? '・' + ovDays + '日連続で止まっています' : ''),
      line + '\n\n送ったか分からない（stuck）は送り直していません。同じ鍵（dup）はどちらにも送っていません。\n版：' + LB_REMIND_BUILD);
  } catch (eM) { Logger.log('前日メールの件数をオーナーへ送れませんでした（理由の鍵）: ' + String((eM && eM.name) || 'Error')); }
  return st;
}

// ── parkfit予約一括移行（手動実行・1回のみ）──
function migrateParkfitReservations() {
  var _lbRng = _lbResvRefuseUnlessLedger(); if (_lbRng) { Logger.log('設計105 R：' + _lbRng.code); return _lbRng; }   // 設計105 §3 の R：D1 が正本の間（・切り替えの途中）は何もしない
  var PARKFIT_CALENDAR_ID = 'parkfit.kichijoji@gmail.com';
  var START_DATE = new Date('2026-02-01T00:00:00+09:00');
  var END_DATE   = new Date('2026-03-30T23:59:59+09:00');
  var tz = SETTINGS.TIMEZONE;
  try {
    var parkfitCal = CalendarApp.getCalendarById(PARKFIT_CALENDAR_ID);
    if (!parkfitCal) { Logger.log('parkfitカレンダーが取得できません。'); return; }
    var calB1 = CalendarApp.getCalendarById(CALENDAR_IDS.CAPACITY_B1);
    if (!calB1) { Logger.log('地下キャパシティカレンダーが取得できません。'); return; }
    var events = parkfitCal.getEvents(START_DATE, END_DATE);
    Logger.log('parkfitイベント取得: ' + events.length + '件');
    var migrated = 0, skipped = 0;
    for (var i = 0; i < events.length; i++) {
      var ev    = events[i];
      var title = ev.getTitle();
      var start = ev.getStartTime();
      var end   = ev.getEndTime();
      var existing = calB1.getEvents(start, end);
      if (existing.length > 0) { skipped++; continue; }
      calB1.createEvent('[MIGRATED] ' + title, start, end, { description: 'parkfitから移行 / 元タイトル：' + title });
      migrated++;
    }
    Logger.log('移行: ' + migrated + '件 / スキップ: ' + skipped + '件');
  } catch(e) {
    Logger.log('移行エラー: ' + e.message);
  }
}

// ── トリガーセットアップ ──
//
//   ★★この関数は**実行してはいけない**（2026-10-09・Codex関門①で発覚）。
//     作られた当時はトリガーが3本しか無かった。いまは18本ある。
//     `getProjectTriggers()` を**名前で絞らずに全部消し、3本しか戻さない。**
//     実行すると次が丸ごと止まる：
//       押し出し（写しの更新・二重書き）／作業依頼／カレンダー同期／
//       予約のうながし／固定枠の自動予約／シフト連絡／日次点検／完全同期
//     ＝顧客の残数が固まり、リマインドが届かず、予約が自動で作られない。
//
//   ★しかも日次点検が「setupTriggers を実行し直すと戻ります」と案内していた
//     （2026-10-09 に修正）。**案内どおりに実行すると大事故になる。**
//
//   残す理由：消すと「昔の記録に出てくる関数が無い」ことになり、
//   調べる人が混乱する。**実行を拒否する形で残す。**
function setupTriggers() {
  var msg = '🚨 この関数は実行できません。'
    + '名前で絞らずに全部のトリガーを消し、3本しか戻さないためです'
    + '（いま18本あります）。'
    + '必要な定期処理を入れ直すには、用途ごとの関数を使ってください：'
    + 'setupEdgeTrigger（押し出し）／setupEdgeJobTrigger（作業依頼）／'
    + 'setupCalSyncTrigger（カレンダー同期）／setupNudgeTrigger（うながし）／'
    + 'setupRecurringTriggers（固定枠・シフト）／setupLineTriggers（その他）。';
  Logger.log(msg);
  throw new Error(msg);
}

//   昔の3本だけを入れ直したいとき用（★全部消さない）。
//   名前で絞って、その3つだけを作り直す。
function setupBasicTriggersOnly() {
  var names = { warmupCache: 1, sendReminderMails: 1, sendLineReminders: 1 };
  var all = ScriptApp.getProjectTriggers(), removed = 0;
  for (var i = 0; i < all.length; i++) {
    if (names[all[i].getHandlerFunction()]) { ScriptApp.deleteTrigger(all[i]); removed++; }
  }
  ScriptApp.newTrigger('warmupCache').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('sendReminderMails').timeBased().everyDays(1).atHour(9).inTimezone(SETTINGS.TIMEZONE).create();
  ScriptApp.newTrigger('sendLineReminders').timeBased().everyDays(1).atHour(12).inTimezone(SETTINGS.TIMEZONE).create();
  var line = '基本の3本を入れ直しました（消した ' + removed + ' 本・ほかのトリガーには触っていません）';
  Logger.log(line);
  return line;
}

function testLineNotice() {
  var start = new Date();
  var end   = new Date(start.getTime() + 75 * 60000);
  var params = { customerName: 'テスト', customerPhone: '090-0000-0000', customerNote: '' };
  var trainer = CALENDAR_IDS.TRAINERS[1];
  sendLineReservationNotice(params, trainer, start, end);
}

function testCustomerMail() {
  var start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(11, 0, 0, 0);
  var end = new Date(start.getTime() + SETTINGS.SESSION_MINUTES * 60000);

  var params = {
    customerName:  'テスト 太郎',
    customerEmail: 'tokowaka.fitness@gmail.com',  // 送信先（必要に応じて変更）
    customerPhone: '090-0000-0000',
    customerNote:  'テスト送信です'
  };
  var trainer = CALENDAR_IDS.TRAINERS[1]; // 鈴木
  sendCustomerMail(params, trainer, start, end);
  Logger.log('テストメール送信完了: tokowaka.fitness@gmail.com');
}

function authorizeAll() {
  UrlFetchApp.fetch('https://www.google.com');
}