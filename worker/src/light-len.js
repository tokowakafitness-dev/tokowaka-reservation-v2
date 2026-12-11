// 設計92 ライトコース（30分）：予約の長さを決める純粋な関数（GAS と Worker で同じもの）
//
//   ★この行より下（書き出しの前まで）は gas/BookingRules.js の区切り「設計92 ライトの長さ」と1文字も違ってはいけない（コメント行を除く）。
//     worker/test/light-len-drift.test.js が毎回照合する（allocate-drift と同じ考え方）。
//   ★ここには「読む」も「書く」も無い。契約表・台帳の読み方は呼び手が持ち、ここは答えの表だけ。
//
//   _lbLightLenDecide(rows, dayYmd)
//     rows：その会員の契約行（期間で切らない）。1行＝{ type, method, course, start, end, startBad }
//       start / end：'YYYY-MM-DD'（JST の日）または ''（空）。startBad＝開始日のセルに値があるのに読めない
//     dayYmd：予約の開始日（JST）'YYYY-MM-DD'
//     返り値：{ min: 30|60|90|null, kind: 'light'|'standard'|'trial'|null, src: 'monthly'|'ticket'|'none', why }
//       min=null は「判定できない」（呼び手が倒す：Worker は答えない・GAS は60に倒して数える）
//   _lbResvLenOf(row)：台帳の1行（0始まり・16列目＝index 15・種別＝index 13）→ 30|60|90|null
//
//   設計92 §5 の手順（上で決まったらそこで終わる）
//     1 D に掛かる行が無い → 60（no_row）
//     2 D に掛かるライトの月額の行で、開始日が月の1日でない（空・読めないを含む）→ 判定できない（light_mid_month）
//       （コースにペアとライトの両方を含む行 → 判定できない（course_split））
//     3 月額の行を先に見る。開始日の最も新しい行が主。同じ開始日でコースが割れたら course_split
//     4 主の行があるとき、D に掛かるチケット行のコースが1つでも主と違えば course_mixed
//     5 主の行が無い：チケットのコースが割れたら course_split、ライトだけなら light_ticket_bridge
//     6 ライト → 30、ライトでない → 体験（種別に「体験」）90・他60
//   ★コースは「ライトか・ライトでないか」の2つで比べる（ペアのチケットを持つ60分の会員を食い違いにしない）

var LB_LIGHT_COURSE_WORD = 'ライト';

function _lbLightCourseClass(course) {
  var c = String(course == null ? '' : course).replace(/^[\s　]+|[\s　]+$/g, '');
  var light = c.indexOf(LB_LIGHT_COURSE_WORD) >= 0, pair = c.indexOf('ペア') >= 0;
  if (light && pair) return 'bad';
  return light ? 'light' : 'other';
}

function _lbLightIsTicket(r) {
  return String(r.type == null ? '' : r.type).indexOf('チケット') >= 0 || String(r.method == null ? '' : r.method).indexOf('チケット') >= 0;
}

function _lbLightCovers(r, d) {
  var s = String(r.start || ''), e = String(r.end || '');
  if (s && d < s) return false;
  if (e && d > e) return false;
  return true;
}

function _lbLightLenDecide(rows, dayYmd) {
  var d = String(dayYmd || '');
  var hit = [];
  for (var i = 0; i < (rows || []).length; i++) { var r = rows[i]; if (r && _lbLightCovers(r, d)) hit.push(r); }
  if (!hit.length) return { min: 60, kind: 'standard', src: 'none', why: 'no_row' };
  var monthly = [], tickets = [];
  for (var j = 0; j < hit.length; j++) {
    var cls = _lbLightCourseClass(hit[j].course), isT = _lbLightIsTicket(hit[j]);
    if (cls === 'bad') return { min: null, kind: null, src: isT ? 'ticket' : 'monthly', why: 'course_split' };
    if (isT) tickets.push(hit[j]);
    else {
      if (cls === 'light') {
        var st = String(hit[j].start || '');
        if (hit[j].startBad || !/^\d{4}-\d{2}-01$/.test(st)) return { min: null, kind: null, src: 'monthly', why: 'light_mid_month' };
      }
      monthly.push(hit[j]);
    }
  }
  var top = null, cls0 = null;
  if (monthly.length) {
    var best = null;
    for (var k = 0; k < monthly.length; k++) { var s = String(monthly[k].start || ''); if (best === null || s > best) best = s; }
    var topRows = [];
    for (var m = 0; m < monthly.length; m++) if (String(monthly[m].start || '') === best) topRows.push(monthly[m]);
    cls0 = _lbLightCourseClass(topRows[0].course);
    for (var n = 1; n < topRows.length; n++) if (_lbLightCourseClass(topRows[n].course) !== cls0) return { min: null, kind: null, src: 'monthly', why: 'course_split' };
    top = topRows[0];
    for (var t = 0; t < tickets.length; t++) if (_lbLightCourseClass(tickets[t].course) !== cls0) return { min: null, kind: null, src: 'monthly', why: 'course_mixed' };
  } else {
    cls0 = _lbLightCourseClass(tickets[0].course);
    for (var u = 1; u < tickets.length; u++) if (_lbLightCourseClass(tickets[u].course) !== cls0) return { min: null, kind: null, src: 'ticket', why: 'course_split' };
    if (cls0 === 'light') return { min: null, kind: null, src: 'ticket', why: 'light_ticket_bridge' };
    top = tickets[0];
  }
  var src = monthly.length ? 'monthly' : 'ticket';
  if (cls0 === 'light') return { min: 30, kind: 'light', src: src, why: 'ok' };
  var trial = false;
  var pool = monthly.length ? monthly : tickets;
  for (var v = 0; v < pool.length; v++) if (String(pool[v].type == null ? '' : pool[v].type).indexOf('体験') >= 0) trial = true;
  return trial ? { min: 90, kind: 'trial', src: src, why: 'ok' } : { min: 60, kind: 'standard', src: src, why: 'ok' };
}

// 台帳の1行の長さ（設計92 §6-4）。16列目が空なら今と同じ（体験90・他60）、30/60/90 以外は判定できない（null）
function _lbResvLenOf(row) {
  var r = row || [];
  var v = r.length > 15 ? r[15] : '';
  if (v === '' || v == null) return (String(r[13] == null ? '' : r[13]).indexOf('体験') >= 0) ? 90 : 60;
  var s = String(v).replace(/^[\s　]+|[\s　]+$/g, '');
  if (s === '') return (String(r[13] == null ? '' : r[13]).indexOf('体験') >= 0) ? 90 : 60;
  if (s === '30' || s === '60' || s === '90') return Number(s);
  return null;
}

// 予約の開始（ミリ秒）→ JST の日 'YYYY-MM-DD'
function _lbLightDayYmd(ms) {
  var d = new Date(Number(ms) + 9 * 3600000);
  var mo = d.getUTCMonth() + 1, da = d.getUTCDate();
  return d.getUTCFullYear() + '-' + (mo < 10 ? '0' : '') + mo + '-' + (da < 10 ? '0' : '') + da;
}

// スイッチ（GAS の LB_LIGHT_COURSE・Worker の LIGHT_COURSE）の値 → その会員に効くか
//   '' / 無い → 効かない。'on' → 全員。'list:<id,id>' → 名簿の会員だけ。他の値 → 効かない（読めない値で on にしない）
function _lbLightSwitchFor(raw, customerId) {
  var s = String(raw == null ? '' : raw).replace(/^\s+|\s+$/g, '');
  if (s === 'on') return true;
  if (s.indexOf('list:') === 0) {
    var cid = String(customerId == null ? '' : customerId).replace(/^\s+|\s+$/g, '');
    if (!cid) return false;
    var ids = s.slice(5).split(',');
    for (var i = 0; i < ids.length; i++) if (ids[i].replace(/^\s+|\s+$/g, '') === cid) return true;
  }
  return false;
}
// スイッチが「誰かには効く」状態か（枠の30分の組を作るか）
function _lbLightSwitchAny(raw) {
  var s = String(raw == null ? '' : raw).replace(/^\s+|\s+$/g, '');
  return s === 'on' || (s.indexOf('list:') === 0 && s.slice(5).replace(/[\s,]/g, '') !== '');
}

// ============================================================
// ここから下は Workers 用の書き出し（gas/BookingRules.js の module.exports の代わり）。
//   ★この行より上は gas/BookingRules.js の区切りと1文字も違ってはいけない（worker/test/light-len-drift.test.js）。
// ============================================================
export { _lbLightLenDecide, _lbResvLenOf, _lbLightDayYmd, _lbLightSwitchFor, _lbLightSwitchAny, _lbLightCourseClass };
