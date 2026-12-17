// ============================================================
// 予約タイトルの分類（純粋関数・Node検証可能）— 決定0045 / 運用モデル確定 2026-08-05 / Codexレビュー反映
//   カレンダーの予約1件を「B1容量を占有するか / 担当トレーナーを占有するか / 会員残数に計上するか」に分類する。
//   運用実態（オーナー確認 2026-08-05）：
//     - 予約はB1施設calに集約・形式 `種別_担当姓_顧客`（顧客名に_が含まれてもよい＝残りを結合）。担当はタイトルparts[1](姓)。
//     - B1＝同時1セッションの単一共有容量（B1の予約は全トレーナーを弾く）。
//     - オンライン＝1Fcalに記録（種別「オンライン」明示 or 1F＋契約会員）。B1容量は占有せず・担当は占有・残数計上。
//     - レンタル＝B1利用・担当あり・場所貸し（残数計上せず＝別売上）。体験/カウンセリング＝非会員・非計上。
//     - チケットは残数モデル(pack)側で処理。カレンダー種別としても会員セッション扱い。
//   fail-closed 方針（Codex #5,#6）：
//     - B1に載っている予約は種別を問わず occupiesB1=true（誤配置オンラインでも施設を塞ぐ＝二重予約を防ぐ）。
//     - オンライン判定は会員のみ。非会員の1Fセッション種別・未知種別は mode=other＋anomaly で要確認に落とす。
//   ※純粋関数・副作用なし。呼出側は anomaly / trainerId 空 を fail-closed に扱うこと（担当不明はエンジンで安全側=停止/全員busy）。
// ============================================================
function _lbClassifyBooking(title, calId, opts) {
  opts = opts || {};
  var b1Id = opts.b1Id, oneFId = opts.oneFId;
  var surToId = opts.surToId || {};
  var isMember = opts.isMember || function () { return false; };
  var SESSION_KINDS = { '通常': 1, 'モニター': 1, 'オンライン': 1, 'チケット': 1, '振替': 1 };   // 残数を消化する会員セッション種別
  var NONSESSION = { 'レンタル': 'rental', '体験': 'trial', 'カウンセリング': 'consultation' };     // 席/担当は使うが残数非計上
  var res = { parsed: false, kind: '', sur: '', cname: '', trainerId: '', occupiesB1: false, blocksTrainer: false, isSessionKind: false, isMemberSession: false, mode: 'other', anomaly: '' };
  var t = String(title == null ? '' : title);
  if (t.indexOf('[消化]') === 0) return res;   // 消化済み＝過去実績。未来予約の分類対象外（openingと二重計上しない）
  var body = t.replace(/^\[RESERVED\]\s*/, '').replace(/^✅\s*/, '');
  var parts = body.split('_');
  if (parts.length < 3) return res;             // 種別_担当姓_顧客… 最低3分割（出勤シフト・休憩・2分割等は対象外）
  var kind = _lbNormTok(parts[0]), sur = _lbNormTok(parts[1]);
  var cname = String(parts.slice(2).join('_')).replace(/_line$/, '').replace(/^\s+|\s+$/g, '');   // 末尾の予約マーカー_lineを顧客名から除去（照合キーへの混入で二重同期を招くのを防ぐ）。顧客名内の_は保持
  res.parsed = true; res.kind = kind; res.sur = sur; res.cname = cname;
  res.trainerId = surToId[sur] || '';
  res.blocksTrainer = !!res.trainerId;          // 担当姓→trainerIdが引ければそのトレーナーを占有。空=表記ゆれ→呼出側でfail-closed
  var onB1 = !!(b1Id && calId === b1Id), onOneF = !!(oneFId && calId === oneFId);
  res.occupiesB1 = onB1;                         // B1配置は種別を問わず施設容量を占有（fail-closed・Codex#5）
  res.isSessionKind = !!SESSION_KINDS[kind];
  var mem = !!isMember(cname);
  res.isMemberSession = mem && res.isSessionKind;   // レンタル/体験/カウンセリング/未知は会員でも非計上
  // mode（表示・監査用）
  if (NONSESSION[kind]) res.mode = NONSESSION[kind];
  else if (!res.isSessionKind) res.mode = 'other';                       // 未知種別
  else if (kind === 'オンライン' || onOneF) res.mode = mem ? 'online' : 'other';   // オンラインは会員限定（Codex#6）
  else res.mode = 'inperson';
  // anomaly（要確認サイン・優先順）
  if (kind === 'オンライン' && onB1) res.anomaly = 'online_on_b1';        // オンラインなのにB1→容量占有させ要確認
  else if (res.isSessionKind && !res.trainerId) res.anomaly = 'unknown_trainer';   // 担当姓不明
  else if (onOneF && res.isSessionKind && !mem) res.anomaly = 'onef_nonmember';    // 1Fのセッション種別だが非会員
  else if (!res.isSessionKind && !NONSESSION[kind]) res.anomaly = 'unknown_kind';  // 未知種別
  return res;
}
function _lbNormTok(s) { return String(s == null ? '' : s).replace(/　/g, ' ').replace(/^\s+|\s+$/g, ''); }   // 全角空白→半角・トリム

// 振替権の残高判定（純粋・#9）。当日キャンセルで付与、6日有効、1件=1回。
//   rows: [{grantedMs, expiresMs, usedMs}]（usedMs>0で使用済み）。available=未使用かつ未失効の件数。nextExpiryMs=最短失効。
function _lbTransferCreditState(rows, nowMs) {
  var available = 0, nextExpiryMs = null;
  for (var i = 0; i < (rows || []).length; i++) {
    var r = rows[i];
    if (r.usedMs) continue;                       // 使用済み
    if (!(r.expiresMs >= nowMs)) continue;        // 失効（6日超）
    available++;
    if (nextExpiryMs === null || r.expiresMs < nextExpiryMs) nextExpiryMs = r.expiresMs;
  }
  return { available: available, nextExpiryMs: nextExpiryMs };
}

// #6 繰り返し予約：同曜日同時刻でN回分の開始ミリ秒を返す（everyDays=7・JSTはDST無しなので+7日で同曜日同時刻）。
//   count は 1..maxCount にクランプ。定期イベントは作らず、各回を独立予約として一括作成する土台。
function _lbRecurringStartMs(startMs, count, everyDays, maxCount) {
  everyDays = everyDays || 7; maxCount = maxCount || 8;
  var n = Math.floor(Number(count) || 1); if (n < 1) n = 1; if (n > maxCount) n = maxCount;
  var out = [];
  for (var k = 0; k < n; k++) out.push(startMs + k * everyDays * 86400000);
  return out;
}

// ペア/複数消化：セッション配列から「チケット消化数」を数える（通常=1・ペアは attendeeCount 分）。
//   s.attendeeCount>1 のセッションは人数ぶん消化。未指定は1。人数回モデルの残数計算の核（純粋）。
function _lbCountTicketConsumption(sessions) {
  var total = 0;
  for (var i = 0; i < (sessions || []).length; i++) {
    var a = Number(sessions[i].attendeeCount); if (!(a >= 1)) a = 1;
    total += a;
  }
  return total;
}

// 予約カレンダータイトルの種別プレフィックス決定（純粋・billingの計上種別を左右する）。
//   channel(transfer優先)＞packKind(pair)＞レンタル(0円pack消化時＝月額消化はレンタルにしない・Codex#3)＞
//   消化=ticket＞契約モニター/チケット＞通常。consumeType='monthly'/'ticket'/''。
function _lbBookTypePrefix(channel, packKind, contractType, consumeType, monthlyType, rentalPack) {
  var ct = String(contractType || ''), cons = String(consumeType || ''), mct = String(monthlyType || '');
  if (channel === 'transfer') return '振替_';
  if (packKind === 'pair') return 'ペア_';
  // ★チケット消化で「使ったpackがレンタルか」が分かっているときはそれで決める（2026-10-27）。
  //   contractType は最新の契約行の種別なので、レンタル→月額へ移る月は月額行（通常）になる。
  //   それで決めるとレンタル枠の消化が チケット_ になり、billing が月額単価で計上してレンタル料¥2,000が消える。
  //   逆にレンタル会員が有料の追加チケットを使ったときは チケット_（従来は レンタル_ に化けて売上が消えていた）。
  //   rentalPack が true/false 以外（旧経路・degraded）は従来の判定へ落ちる。
  if (cons === 'ticket' && rentalPack === true) return 'レンタル_';
  if (cons === 'ticket' && rentalPack === false) return 'チケット_';
  if (ct.indexOf('レンタル') >= 0 && cons !== 'monthly') return 'レンタル_';   // レンタル会員が0円pack(ticket)消化＝レンタル計上。月額消化はレンタルにしない
  if (cons === 'ticket') return 'チケット_';
  // ★月額枠を消化したときは月額として計上する（2026-10-05）。
  //   contractType は「開始日が最も新しい有効な契約行」から来る（_lbFindContract）。月額行と追加チケット行を
  //   並列に持つ運用にしたため、チケットを買った会員は contractType='チケット' になる。それをそのまま
  //   タイトルに出すと、月額枠を消化した予約が チケット_ に化け、billing がチケット行で計上して
  //   月額売上が立たない。消化方式が monthly と確定しているなら、月額契約の種別(monthlyType)を使う。
  //   monthlyType が取れない場合（degraded・旧経路）は従来のフォールバックへ落ちる＝後方互換。
  if (cons === 'monthly' && mct) return (mct.indexOf('モニター') >= 0) ? 'モニター_' : '通常_';
  if (ct.indexOf('モニター') >= 0) return 'モニター_';
  if (ct.indexOf('チケット') >= 0) return 'チケット_';
  return '通常_';
}

// 指名/シフト（シフト制顧客の自動割当・純粋）。ベースシフト表＝曜日×時間帯→優先トレーナー順。
//   schedule: [{dow:0-6(0=日), startMin, endMin, priority:[tid,...]}]（JST基準・分は0時からの分）。
//   startMs の曜日・時刻に一致する行の priority のうち、availableIds に含まれる最上位を割当。
//   一致行なし＝スケジュール外→null（呼出側で「出勤中の任意」にフォールバック）。一致行あるが誰も空いていない→null。
function _lbAssignTrainerByShift(schedule, startMs, availableIds) {
  var jst = startMs + 9 * 3600000;
  var dow = ((Math.floor(jst / 86400000) % 7) + 4) % 7;   // 1970-01-01(木=4)基準。0=日
  var minOfDay = Math.floor((jst % 86400000) / 60000);
  var avail = {}; for (var a = 0; a < (availableIds || []).length; a++) avail[String(availableIds[a])] = true;
  for (var i = 0; i < (schedule || []).length; i++) {
    var row = schedule[i];
    if (Number(row.dow) !== dow) continue;
    if (!(minOfDay >= Number(row.startMin) && minOfDay < Number(row.endMin))) continue;
    var pri = row.priority || [];
    for (var p = 0; p < pri.length; p++) { if (avail[String(pri[p])]) return String(pri[p]); }   // 最上位の出勤者
    return null;   // 一致行はあるが優先順の誰も空いていない
  }
  return null;   // スケジュール外の時間帯
}


// ───────────────────────────────────────────────────────────
// 予約の受付締め切り（2026-09-24 追加）
//   従来は「開始3時間前」の一本だった。朝7時の枠が当日4時まで予約でき、
//   トレーナーが前夜に翌日を確認しても朝の予約が増えてしまう（寝坊事故の原因）。
//   → 午前枠だけ「前日22時」で締め、トレーナーが前夜に翌日の朝を確定できるようにする。
//   時刻・午前の定義は SETTINGS（コード.js）で変更できる。コードを触らず運用で調整可能。
// 検証: node 30_projects/personal-training/line-booking/test/booking-deadline.test.js
// ───────────────────────────────────────────────────────────

// JST(UTC+9)の壁時計を読む（UTC内部値を+9してUTCゲッターで読む＝Allocate.js と同じ手法）
function _lbJstParts(ms) {
  var d = new Date(ms + 9 * 3600 * 1000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
// JSTの壁時計(mo=0起点) → epoch ms。d に 0 や -1 を渡しても Date.UTC が月跨ぎ・年跨ぎを正規化する。
function _lbJstMs(y, mo, d, h, mi) {
  return Date.UTC(y, mo, d, h, mi) - 9 * 3600 * 1000;
}

// 設定の既定値（SETTINGSに項目が無い場合のフォールバック＝従来動作を壊さない）
var LB_BOOKING_DEFAULTS = { leadMinutes: 180, morningUntilHour: 12, prevDeadlineHour: 22 };

// SETTINGS から cfg を作る（呼び出し側を1行にするため）
function _lbBookingCfg(s) {
  s = s || {};
  return {
    leadMinutes: (s.BOOKING_LEAD_MINUTES != null) ? s.BOOKING_LEAD_MINUTES : LB_BOOKING_DEFAULTS.leadMinutes,
    morningUntilHour: (s.MORNING_UNTIL_HOUR != null) ? s.MORNING_UNTIL_HOUR : LB_BOOKING_DEFAULTS.morningUntilHour,
    prevDeadlineHour: (s.MORNING_PREV_DEADLINE_HOUR != null) ? s.MORNING_PREV_DEADLINE_HOUR : LB_BOOKING_DEFAULTS.prevDeadlineHour
  };
}

// この枠が午前枠（前日締め切りの対象）か
// 前日締め切りの設定が使える値か（判定と案内文で同じ基準を使う＝食い違わせない）
function _lbPrevDeadlineHourOf(cfg) {
  var h = Number((cfg || LB_BOOKING_DEFAULTS).prevDeadlineHour);
  return (isFinite(h) && h >= 0 && h <= 23) ? h : null;
}

function _lbIsMorningSlot(startMs, cfg) {
  var c = cfg || LB_BOOKING_DEFAULTS;
  var mUntil = Number(c.morningUntilHour);
  //   24以上は「全枠が午前」になってしまうので不正扱い（0/未設定/不正＝午前ルールを使わない）
  if (!(isFinite(mUntil) && mUntil > 0 && mUntil <= 23)) return false;
  if (_lbPrevDeadlineHourOf(c) == null) return false;   // 締め切り時刻が不正なら午前ルール自体を使わない
  return _lbJstParts(startMs).h < mUntil;
}

// 予約の受付締め切り時刻(ms)。この時刻**以降**はその枠を予約できない。
//   ・午前枠＝前日 prevDeadlineHour 時。
//   ・それ以外＝開始の leadMinutes 前。
//   ・午前枠では両者の「早いほう」を採る（前日22時前でも、開始3時間前は必ず守る）。
function _lbBookingDeadlineMs(startMs, cfg) {
  var c = cfg || LB_BOOKING_DEFAULTS;
  var lead = Number(c.leadMinutes);
  if (!(isFinite(lead) && lead >= 0)) lead = LB_BOOKING_DEFAULTS.leadMinutes;
  var byLead = startMs - lead * 60000;
  if (!_lbIsMorningSlot(startMs, c)) return byLead;
  var pHour = _lbPrevDeadlineHourOf(c);
  if (pHour == null) return byLead;   // 不正設定＝従来動作にフォールバック（_lbIsMorningSlot で弾かれるので通常ここには来ない）
  var p = _lbJstParts(startMs);
  var byPrev = _lbJstMs(p.y, p.mo, p.d - 1, pHour, 0);
  return Math.min(byLead, byPrev);
}

// いま(nowMs)この枠を予約できるか。false＝締め切り済み。
function _lbBookingOpen(startMs, nowMs, cfg) {
  return nowMs < _lbBookingDeadlineMs(startMs, cfg);
}

// 締め切りの案内文（エラーと事前案内で同じ文言を使う＝顧客が混乱しない）
function _lbBookingDeadlineText(startMs, cfg) {
  var c = cfg || LB_BOOKING_DEFAULTS;
  if (_lbIsMorningSlot(startMs, c)) {
    return '午前のご予約は前日' + _lbPrevDeadlineHourOf(c) + '時までに承っております。';   // 不正値なら上で午前扱いにならない＝NaNは出ない
  }
  var m = Number(c.leadMinutes);
  var hh = (m % 60 === 0) ? (m / 60) + '時間' : m + '分';
  return 'ご予約は開始の' + hh + '前まで承っております。';
}

// 2つの時間帯が実際に重なるか（接するだけは重ならない）。2026-09-26。
//   CalendarApp.getEvents(start, end) は境界で接するだけの予定（end ちょうどに始まる予定）も返すため、
//   返り値をそのまま「競合あり」と扱うと、19:30開始の予約があるだけで 18:30〜19:30 が取れなくなる。
//   実例：[RESERVED] 体験_鈴木_会員F様_line（19:30〜20:30）で 18:30 の枠が予約できなかった。
function _lbOverlaps(aStartMs, aEndMs, bStartMs, bEndMs) {
  return aStartMs < bEndMs && aEndMs > bStartMs;
}

// カレンダーの予定が [start, end) と実際に重なるか（接するだけは除外）
function _lbEventOverlaps(ev, startMs, endMs) {
  if (!ev || typeof ev.getStartTime !== 'function') return true;   // 判定できないものは安全側で「重なる」
  var s = ev.getStartTime(), e = ev.getEndTime();
  if (!s || !e) return true;
  return _lbOverlaps(s.getTime(), e.getTime(), startMs, endMs);
}

// ============================================================
// 自動休憩：休憩の区間を決める（純粋関数・Node検証可能）— 決定0063 / 設計 ops/design/03-auto-break.md
// ============================================================
//
//   ★ここに置く理由
//     「カレンダーを読まないと確認できない形にしない」（設計§6-9）。
//     塊の終わり・休憩の長さ・次の埋まりの開始・シフトの終わりだけを受け取り、
//     書くべき区間を返す。カレンダーには一切触れない。
//
//   ★なぜ「切る」必要があるのか
//     1. 次の埋まりに重ならないため。いまは 休憩15分 ≦ 隙間15分 なので必ず収まるが、
//        この不変条件は設定で壊せる（休憩を30分にすると隙間15分の次の予定に重なる）。
//        設定で壊れたときに黙って重ねない。
//     2. シフトの終わりを越えないため。塊が退勤ちょうどに終わると休憩がシフト外に出る。
//        空き枠は無いので実害は無いが、トレーナーのカレンダーに意味のない予定が増える。
//
//   ★掃除バッチも**この同じ関数を通す**（設計§6-11）。
//     「塊の終わり＋15分」で比べると、シフト終わりで10分に切られた休憩を
//     毎日「違う」と判断して消してしまう。切った後の区間どうしで比べる。

var LB_AUTO_BREAK_DEFAULTS = { limitMin: 180, breakMin: 15, gapMin: 15 };

// 時刻として読めるか。
//   ★`Number(null)` は 0 で `isFinite` が真になる。この取り違えを何度も踏んでいる
//     （欠損が1970年扱いになり、巨大な埋まり区間ができて枠が全部消えた）。
//     欠けている値を 1970-01-01 として扱わないため、null・undefined・空文字は先に弾く。
//   ★文字列の数値は通す。設定（Script Properties）は文字列で来るため。
function _lbMsOk(v) {
  if (v == null || v === '') return false;
  var n = Number(v);
  return isFinite(n);
}

// 設定が不変条件を満たすか。満たさないなら③そのものを無効にする（黙って壊れた状態で動かさない）。
//   休憩の長さ > 隙間 だと、休憩が次のセッションに重なる（設計§6-9）。
function _lbAutoBreakCfgCheck(cfg) {
  var c = cfg || {};
  var limit = Number(c.limitMin), brk = Number(c.breakMin), gap = Number(c.gapMin);
  if (!isFinite(limit) || limit <= 0) return { ok: false, reason: 'bad_limit' };
  if (!isFinite(brk) || brk <= 0) return { ok: false, reason: 'bad_break' };
  if (!isFinite(gap) || gap < 0) return { ok: false, reason: 'bad_gap' };
  if (brk > gap) return { ok: false, reason: 'break_longer_than_gap' };
  return { ok: true, limitMin: limit, breakMin: brk, gapMin: gap };
}

// 塊が「休憩を入れるべき長さ」に達しているか。
//   ★`>=` で判定する。`>` だと 10:00-13:00（ちょうど180分）の3連続で入らない。
//     実測の「180分以上 6件」はこの数え方。数え方を2通りにしない（設計§5）。
function _lbAutoBreakNeeded(spanMinutes, limitMin) {
  var span = Number(spanMinutes);
  var limit = Number(limitMin);
  if (!isFinite(span) || !isFinite(limit)) return false;
  return span >= limit;
}

// 休憩の区間を決める。入れられないなら理由を返す。
//   opts: { runEndMs, breakMin, nextBusyMs（無ければ null）, shiftEndMs（無ければ null）}
//   返り: { ok:true, startMs, endMs, minutes, clipped } ／ { ok:false, reason }
function _lbAutoBreakClip(opts) {
  var o = opts || {};
  if (!_lbMsOk(o.runEndMs) || !_lbMsOk(o.breakMin)) return { ok: false, reason: 'bad_input' };
  var start = Number(o.runEndMs);
  var brkMs = Number(o.breakMin) * 60000;
  if (brkMs <= 0) return { ok: false, reason: 'bad_input' };

  var end = start + brkMs;
  var clipped = false;

  // シフトの外に出さない。**先に見る**（外に出ているなら理由はこちら）。
  if (_lbMsOk(o.shiftEndMs)) {
    var shift = Number(o.shiftEndMs);
    if (shift <= start) return { ok: false, reason: 'skip_outside_shift' };
    if (shift < end) { end = shift; clipped = true; }
  }

  // 次の埋まりに重ねない
  if (_lbMsOk(o.nextBusyMs)) {
    var next = Number(o.nextBusyMs);
    if (next <= start) return { ok: false, reason: 'skip_no_room' };
    if (next < end) { end = next; clipped = true; }
  }

  if (end <= start) return { ok: false, reason: 'skip_no_room' };
  return { ok: true, startMs: start, endMs: end,
           minutes: Math.round((end - start) / 60000), clipped: clipped };
}

// 冪等キー。同じ塊に対して休憩を二重に入れないための印。
//   ★塊の終わりを含める。同じ日に2回3連続が起きる実績があるため（設計§6-2）、
//     トレーナーIDと日付だけで作ると2つ目が入らない。
//   ★予約IDは使わない。振替や変更で予約が入れ替わっても、塊の終わりが同じなら同じ休憩である。
function _lbAutoBreakKey(trainerId, runEndMs) {
  var t = String(trainerId == null ? '' : trainerId);
  if (!t || !_lbMsOk(runEndMs)) return '';     // 欠けた時刻を 0（1970年）のキーにしない
  return t + '#' + Number(runEndMs);
}

// 2つの休憩区間が「同じもの」か。掃除バッチが消してよいかの判定に使う。
//   ★切った後どうしで比べる（設計§6-11）。分単位の丸めは入れない。
function _lbAutoBreakSame(a, b) {
  if (!a || !b) return false;
  // ★欠けた時刻どうしを「同じ」と判定しない。Number(null) は 0 なので、
  //   null 同士が 0===0 で一致してしまう。これは**誤って消す**側の事故になる。
  if (!_lbMsOk(a.startMs) || !_lbMsOk(a.endMs)) return false;
  if (!_lbMsOk(b.startMs) || !_lbMsOk(b.endMs)) return false;
  return Number(a.startMs) === Number(b.startMs) && Number(a.endMs) === Number(b.endMs);
}

// ============================================================
// 同じトレーナーの連続を3時間で区切る（設計18・2026-10-13 オーナー確定）
//
//   ルール：
//     1. すでに3時間続いている予約のすぐ前・すぐ後は15分あける（3時間を超える伸ばし方は不可）
//     2. すき間を埋める予約は、つながっても5時間まで可（1より優先）
//     3. どんな場合も連続5時間を超えない
//   「連続」＝同じトレーナーのセッションどうしの間が15分未満。ちょうど15分あいたら別の連続。
//   体験は数えない（呼び出し側が sessions から外して渡す）。顧客が自分で取る予約だけに効かせる。
//
//   ★判定の正本はこの1つ。画面に枠を出すときも、予約を確定するときも、これを呼ぶ
//     （2か所に書くと「画面に出るのに取れない」が起きる）。
// ============================================================
var LB_CONSEC_DEFAULTS = {
  GAP_MIN: 15,              // これ未満の隙間は同じ連続
  ONE_SIDE_MAX_MIN: 180,    // 片側に伸ばすとき、伸ばしたあとの上限
  BOTH_SIDES_MAX_MIN: 300,  // すき間埋め（両側につながる）の上限
  // 片側の判定方式。'result_max_180'＝伸ばしたあとが180以下（2026-10-13 オーナー確定）
  //               'existing_run_under_180'＝伸ばす前の連続が180未満なら300まで（字面どおり・不採用）
  ONE_SIDE_MODE: 'result_max_180'
};

// sessions を読める形にそろえる。1つでも読めなければ null（＝判定できない＝答えない側）
function _lbConsecNorm(sessions) {
  var out = [];
  for (var i = 0; i < (sessions || []).length; i++) {
    var x = sessions[i];
    var s = Number(x && x.start), e = Number(x && x.end);
    if (!isFinite(s) || !isFinite(e) || e <= s) return null;
    out.push({ start: s, end: e });
  }
  out.sort(function (a, b) { return (a.start - b.start) || (a.end - b.end); });
  return out;
}

// [cs, ce) から始めて、間が gap 未満でつながるセッションを全部取り込んだ幅を返す
function _lbConsecChain(list, cs, ce, gapMs, skipIdx) {
  var used = {}, changed = true;
  if (skipIdx != null) used[skipIdx] = true;
  while (changed) {
    changed = false;
    for (var i = 0; i < list.length; i++) {
      if (used[i]) continue;
      if (list[i].start < ce + gapMs && list[i].end > cs - gapMs) {   // 重なり・接する・間が gap 未満
        used[i] = true; changed = true;
        if (list[i].start < cs) cs = list[i].start;
        if (list[i].end > ce) ce = list[i].end;
      }
    }
  }
  return { start: cs, end: ce };
}

// 判定。返り値 { ok, lengthMin, existingMin, side, invalid }
//   side: 'none'（どこにもつながらない）／'one'（片側だけ＝端を伸ばす）／'both'（すき間埋め）
//   existingMin: none→0 ／ one→伸ばす前につながる片側の連続の幅 ／ both→null
function _lbConsecVerdict(sessions, slotStart, slotEnd, opt) {
  opt = opt || {};
  var D = LB_CONSEC_DEFAULTS;
  var gapMs = Number(opt.gapMin != null ? opt.gapMin : D.GAP_MIN) * 60000;
  var oneMax = Number(opt.oneSideMaxMin != null ? opt.oneSideMaxMin : D.ONE_SIDE_MAX_MIN) * 60000;
  var bothMax = Number(opt.bothSidesMaxMin != null ? opt.bothSidesMaxMin : D.BOTH_SIDES_MAX_MIN) * 60000;
  var mode = opt.oneSideMode || D.ONE_SIDE_MODE;
  var s = Number(slotStart), e = Number(slotEnd);
  var bad = { ok: false, lengthMin: null, existingMin: null, side: 'none', invalid: true };
  if (!isFinite(s) || !isFinite(e) || e <= s) return bad;
  if (mode !== 'result_max_180' && mode !== 'existing_run_under_180') return bad;
  var list = _lbConsecNorm(sessions);
  if (!list) return bad;
  // 左右に直接つながるセッション
  var leftIdx = -1, rightIdx = -1;
  for (var i = 0; i < list.length; i++) {
    if (list[i].start < s && list[i].end > s - gapMs) leftIdx = (leftIdx < 0 || list[i].end > list[leftIdx].end) ? i : leftIdx;
    if (list[i].end > e && list[i].start < e + gapMs) rightIdx = (rightIdx < 0 || list[i].start < list[rightIdx].start) ? i : rightIdx;
  }
  var chain = _lbConsecChain(list, s, e, gapMs, null);
  var L = chain.end - chain.start;
  var out = { ok: true, lengthMin: L / 60000, existingMin: 0, side: 'none', invalid: false };
  if (leftIdx < 0 && rightIdx < 0) return out;
  if (leftIdx >= 0 && rightIdx >= 0) {
    out.side = 'both'; out.existingMin = null; out.ok = (L <= bothMax);
    return out;
  }
  out.side = 'one';
  var adj = (leftIdx >= 0) ? leftIdx : rightIdx;
  var ex = _lbConsecChain(list, list[adj].start, list[adj].end, gapMs, adj);
  out.existingMin = (ex.end - ex.start) / 60000;
  if (mode === 'result_max_180') out.ok = (L <= oneMax);
  else out.ok = ((ex.end - ex.start) < oneMax) && (L <= bothMax);
  return out;
}

// 3時間以上の連続（体験を除いたセッションで数える）。[{start,end}]
function _lbConsecLongRuns(sessions, opt) {
  opt = opt || {};
  var D = LB_CONSEC_DEFAULTS;
  var gapMs = Number(opt.gapMin != null ? opt.gapMin : D.GAP_MIN) * 60000;
  var minMs = Number(opt.oneSideMaxMin != null ? opt.oneSideMaxMin : D.ONE_SIDE_MAX_MIN) * 60000;
  var list = _lbConsecNorm(sessions);
  if (!list) return null;
  var runs = [];
  for (var i = 0; i < list.length; i++) {
    var cur = runs.length ? runs[runs.length - 1] : null;
    if (cur && list[i].start < cur.end + gapMs) { if (list[i].end > cur.end) cur.end = list[i].end; }
    else runs.push({ start: list[i].start, end: list[i].end });
  }
  return runs.filter(function (r) { return (r.end - r.start) >= minMs; });
}

// 追加の枠の開始時刻（on のときだけ使う・設計18 §3-3）。
//   吸着は空きブロックの先頭から刻むので、判定で落とすだけでは 13:15 も 8:45・7:45 も生まれない。
//   3時間以上の連続 R ごとに：後ろ R.end+15 ／前 R.start−15−60×k（k=1,2,…）。
//   fits(startMs) が false になったところで前への列挙を止める（空きブロックの先頭を割らない・
//   別のブロックへ飛び越えない）。枠として出すかの条件（締め切り等）は呼び出し側が通常と同じものを通す。
function _lbConsecExtraStarts(longRuns, sessionMin, fits) {
  var D = LB_CONSEC_DEFAULTS, buf = D.GAP_MIN * 60000, len = Number(sessionMin) * 60000, out = [];
  for (var i = 0; i < (longRuns || []).length; i++) {
    var r = longRuns[i];
    var after = r.end + buf;
    if (fits(after)) out.push(after);
    for (var k = 1; k <= 24; k++) {
      var st = r.start - buf - len * k;
      if (!fits(st)) break;
      out.push(st);
    }
  }
  return out;
}

// B1 の予定が「このトレーナーの体験」か。
//   B1 のタイトルはどの経路でも `[RESERVED] <種別>_<担当の姓>_<顧客名>様`（hpb-mail-to-calendar/gas/sync.js も同じ）。
//   ★時刻の重なりだけで決めない：B1 で A の体験、1F で B の通常が同じ時刻になりうる（設計18 §3-2）。
//   ★同じ姓が2人いたら曖昧＝体験とみなさない（数える側に倒す）。[消化] は見ない。
function _lbConsecIsTrialFor(b1Title, trainerSur, surCount) {
  var t = String(b1Title == null ? '' : b1Title).replace(/^\[TEST\]\s*/, '');
  if (t.indexOf('[RESERVED]') !== 0) return false;   // [消化] や手で作った予定は体験と判定しない
  var parts = t.replace(/^\[RESERVED\]\s*/, '').split('_');
  if (parts.length < 3) return false;
  var kind = _lbNormTok(parts[0]), sur = _lbNormTok(parts[1]);
  if (kind.indexOf('体験') < 0) return false;          // ★_lbClassifyBooking は完全一致の「体験」だけ。HPB体験 も拾うため「含む」
  if (!sur || sur !== _lbNormTok(trainerSur)) return false;
  return !!(surCount && surCount[sur] === 1);
}

// トレーナーのセッション（体験を除く）。trainerEvents/b1Events: [{title,start,end}]（ms）
//   isSession(title) … セッションか（コード.js の _lbIsSessionTitle を渡す）
//   excludeStartMs   … 変更のとき自分の旧予定を外す（既存と同じ「開始時刻の一致」）
function _lbConsecSessionsOf(trainerEvents, b1Events, trainerSur, surCount, isSession, excludeStartMs) {
  var out = [];
  for (var i = 0; i < (trainerEvents || []).length; i++) {
    var ev = trainerEvents[i];
    if (!isSession(ev.title)) continue;
    if (_lbConsecIsExcluded(ev.start, excludeStartMs)) continue;
    var trial = false;
    for (var j = 0; j < (b1Events || []).length; j++) {
      var b = b1Events[j];
      if (Number(b.start) < Number(ev.end) && Number(b.end) > Number(ev.start) && _lbConsecIsTrialFor(b.title, trainerSur, surCount)) { trial = true; break; }
    }
    if (!trial) out.push({ start: Number(ev.start), end: Number(ev.end) });
  }
  return out;
}

// 除外する開始時刻（数でも配列でも受ける。dry の後判定は「旧予定」と「いま作った予約」の2つを外す）
function _lbConsecIsExcluded(startMs, ex) {
  if (ex == null || ex === '') return false;
  var list = (Object.prototype.toString.call(ex) === '[object Array]') ? ex : [ex];
  for (var i = 0; i < list.length; i++) if (list[i] && Number(list[i]) === Number(startMs)) return true;
  return false;
}

// 姓 → 人数（同じ姓が2人いたら曖昧にするため）
function _lbConsecSurCount(trainers) {
  var c = {};
  for (var i = 0; i < (trainers || []).length; i++) {
    var sur = _lbNormTok(String((trainers[i] && trainers[i].name) || '').split(' ')[0]);
    if (sur) c[sur] = (c[sur] || 0) + 1;
  }
  return c;
}

// ==== 設計92 ライトの長さ 始まり ====
// 設計92 ライトコース（30分）：予約の長さを決める純粋な関数（GAS と Worker で同じもの）
//
//   ★この区切り（設計92 ライトの長さ 始まり〜終わり）は worker/src/light-len.js と1文字も違ってはいけない（コメント行を除く）。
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
// ==== 設計92 ライトの長さ 終わり ====

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { _lbClassifyBooking: _lbClassifyBooking, _lbNormTok: _lbNormTok, _lbTransferCreditState: _lbTransferCreditState,
    _lbRecurringStartMs: _lbRecurringStartMs, _lbCountTicketConsumption: _lbCountTicketConsumption, _lbBookTypePrefix: _lbBookTypePrefix,
    _lbAssignTrainerByShift: _lbAssignTrainerByShift,
    LB_BOOKING_DEFAULTS: LB_BOOKING_DEFAULTS, _lbJstParts: _lbJstParts, _lbJstMs: _lbJstMs,
    _lbBookingCfg: _lbBookingCfg, _lbIsMorningSlot: _lbIsMorningSlot, _lbPrevDeadlineHourOf: _lbPrevDeadlineHourOf,
    _lbBookingDeadlineMs: _lbBookingDeadlineMs, _lbBookingOpen: _lbBookingOpen,
    _lbBookingDeadlineText: _lbBookingDeadlineText,
    _lbOverlaps: _lbOverlaps, _lbEventOverlaps: _lbEventOverlaps,
    LB_AUTO_BREAK_DEFAULTS: LB_AUTO_BREAK_DEFAULTS, _lbAutoBreakCfgCheck: _lbAutoBreakCfgCheck,
    _lbAutoBreakNeeded: _lbAutoBreakNeeded, _lbAutoBreakClip: _lbAutoBreakClip,
    _lbAutoBreakSame: _lbAutoBreakSame, _lbAutoBreakKey: _lbAutoBreakKey, _lbMsOk: _lbMsOk,
    LB_CONSEC_DEFAULTS: LB_CONSEC_DEFAULTS, _lbConsecVerdict: _lbConsecVerdict, _lbConsecLongRuns: _lbConsecLongRuns,
    _lbConsecExtraStarts: _lbConsecExtraStarts, _lbConsecIsTrialFor: _lbConsecIsTrialFor,
    _lbConsecSessionsOf: _lbConsecSessionsOf, _lbConsecSurCount: _lbConsecSurCount,
    _lbLightLenDecide: _lbLightLenDecide, _lbResvLenOf: _lbResvLenOf, _lbLightDayYmd: _lbLightDayYmd,
    _lbLightSwitchFor: _lbLightSwitchFor, _lbLightSwitchAny: _lbLightSwitchAny, _lbLightCourseClass: _lbLightCourseClass };
}

// ==== 設計105 S3 規則の写し（ここから・gas/BookingRules.js と worker/src/booking-rules.js で1文字も同じ・booking-rules-drift.test.js）====
//   ★規則を変えたら LB_RESV_RULES_VER を上げる（片方だけ反映された間は Worker が RULES_MISMATCH で書かない側に倒れる）
var LB_RESV_RULES_VER = 1;
var LB_TRANSFER_GRACE_DAYS_RULE = 6;
// 前日17時（日本時間）より前なら無料取消（_lbIsFreeCancelWindow と同じ答え・時刻は呼び手が渡す）
function _lbIsFreeCancelWindowAt(startMs, nowMs) {
  var j = new Date(Number(startMs) + 9 * 3600000);
  var deadline = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - 1, 17, 0, 0) - 9 * 3600000;
  return Number(nowMs) < deadline;
}
// 振替権の期限：付与した日（日本時間）の6日後の 23:59（シートに分で書く値と同じ・_lbGrantTransferCredit と同じ日）
function _lbTransferExpiryAt(nowMs) {
  var j = new Date(Number(nowMs) + 9 * 3600000);
  return Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() + LB_TRANSFER_GRACE_DAYS_RULE, 23, 59, 0) - 9 * 3600000;
}
// ==== 設計105 S3 規則の写し（ここまで）====
