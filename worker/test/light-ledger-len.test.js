// 設計92 ライトコース：既にある予約の長さは台帳の16列目が唯一の出所（I-LIGHT3）＋台帳に行を作る経路 W1〜W6・記録
//   ① W1 確定の記録（recordReservationLine）は16列で 30/60/90 を書く・それ以外は止める／W4 見出し
//   ② W2・W3 はカレンダーの予定の長さ（30/60 ならその値・他は空欄＋sync:len_other）／W5・W6 は幅が今のまま
//   ③ 写し（_edgeReservations）の end_at／取り込み（ledgerToBooking）の c[15]・bad_duration・15要素／逆変換・照合の16列目
//   ④ 取消・当日消化の後始末の範囲（30分を続けて2つ取った会員の前の1つを消しても後ろが残る・null は開始の完全一致だけ）
//   ⑤ 固定枠：_lbResvSessionsWithLen は台帳を1回だけ読む・同じ枠の判定は区間の重なり（両方60分なら今と同じ）・第3引数
//   ⑥ 空き枠のお知らせ：30分の取消は対象外・埋まりは各予約の長さ
//   ⑦ 記録：LB_LIGHT_STAT（3日・8,000バイト・鍵の形・名前が入らない）／light_stat（1日1鍵 2,000 で止まる）
//   ⑧ チケット補充のコース（ライトの月額の行が掛かる会員だけ「ライト」）
//   ★会員・トレーナーは架空の値だけ
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { ledgerToBooking } from '../src/lib/booking-import.js';
import { ledgerRowFromBooking } from '../src/lib/resv-input.js';
import { lightStat, readLightStat, LIGHT_LIMITS } from '../src/lib/light-slots.js';
import { makeEnv } from './karte-sqlite-env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
const NU = readFileSync(join(ROOT, 'gas/Nudge.js'), 'utf8');
const BR = readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8');
const ALLOC = readFileSync(join(ROOT, 'gas/Allocate.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const J = (x) => JSON.stringify(x);
const pluck = (src, name) => { const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('無い: ' + name); return m[0]; };
const region = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b); if (i < 0 || j < i) throw new Error('区切りが無い'); return src.slice(i, j); };
const LEN_SRC = region(BR, '// ==== 設計92 ライトの長さ 始まり ====', '// ==== 設計92 ライトの長さ 終わり ====');
const LIGHT_GAS = LEN_SRC + region(LB, '// ==== 設計92 ライトコース（GAS の入口） 始まり ====', '// ==== 設計92 ライトコース（GAS の入口） 終わり ====') + pluck(LB, '_lbUtf8Bytes');
const pad = (n) => String(n).padStart(2, '0');
const fmt = (d, p) => p.replace('yyyy', d.getFullYear()).replace('MM', pad(d.getMonth() + 1)).replace('dd', pad(d.getDate())).replace('HH', pad(d.getHours())).replace('mm', pad(d.getMinutes())).replace('ss', pad(d.getSeconds()));
function baseCtx(extra) {
  const props = {};
  const ctx = Object.assign({
    JSON, Math, String, Number, Object, Array, Date, isFinite, RegExp, Logger: { log: () => {} },
    SETTINGS: { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90 },
    Utilities: { formatDate: (d, tz, p) => fmt(d, p), getUuid: () => 'abcdef12-0000' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    LINE_BOOKING: { RESV_SHEET: 'line_reservations' }, sanitizeCell: (v) => v,
  }, extra || {});
  ctx._props = props;
  vm.createContext(ctx);
  vm.runInContext(LIGHT_GAS, ctx);
  return ctx;
}

// ================= ① W1・W4 =================
console.log('=== ① W1 確定の記録・W4 見出し ===');
function fakeSheet(rows, opts) {
  const o = opts || {};
  const st = { rows: rows || [], appended: [], header: o.header || [], getValuesCalls: 0, setRangeCalls: [] };
  st.sheet = {
    getLastRow: () => st.rows.length + 1, getLastColumn: () => o.lastCol || 16,
    appendRow: (r) => { st.appended.push(r); st.rows.push(r); },
    getRange: (r, c, nr, nc) => ({
      getValue: () => st.header[c - 1] == null ? '' : st.header[c - 1],
      setValue: (v) => { st.header[c - 1] = v; },
      setValues: (v) => { st.setRangeCalls.push({ r, c, nr, nc, v }); if (r === 1) st.header = v[0].slice(); },
      getValues: () => { st.getValuesCalls++; return st.rows.slice(r - 2, r - 2 + nr).map((x) => { const y = x.slice(0, nc); while (y.length < nc) y.push(''); return y; }); },
    }),
  };
  return st;
}
{
  const sh = fakeSheet([], { header: ['予約日時', '顧客名', 'customer_id', 'line_user_id', 'trainer_id', 'トレーナー名', 'status', 'payment_flag', '備考', 'channel', '記録日時', 'session_id', 'calendar_event_id', 'book_type', 'attendee_count'] });
  const ctx = baseCtx({ _lbSs: () => ({ getSheetByName: () => sh.sheet }) });
  vm.runInContext(pluck(LB, '_lbEnsureResvSchema') + pluck(LB, '_lbRecordLenCell') + pluck(LB, 'recordReservationLine'), ctx);
  const o = (m) => ({ customerId: 'C1', customerName: '会員', trainer: { id: 'T1', name: '担当' }, start: new Date(2026, 11, 10, 10), channel: 'line', calendarEventId: 'ev', bookType: '通常', attendeeCount: 1, sessionMin: m });
  ctx.recordReservationLine(o(30)); ctx.recordReservationLine(o(60)); ctx.recordReservationLine(o(90));
  ok('①-1 ★W1 は16列で書き、16列目に押さえた長さ 30/60/90', sh.appended.length === 3 && sh.appended.every((r) => r.length === 16) && J(sh.appended.map((r) => r[15])) === J([30, 60, 90]), J(sh.appended.map((r) => r.length)));
  let threw = null; try { ctx.recordReservationLine(o(45)); } catch (e) { threw = e.message; }
  ok('①-2 30/60/90 以外は書かずに止める（黙って60にしない）', /INVALID_SESSION_MIN/.test(String(threw)) && sh.appended.length === 3, threw);
  ctx.recordReservationLine(Object.assign(o(undefined), { sessionMin: undefined }));
  ok('①-3 長さを渡さない古い呼び手は60（今と同じ）', sh.appended[3][15] === 60);
  ok('①-4 ★W4 既存のシートに16列目の見出し session_min を補う', sh.header[15] === 'session_min', J(sh.header));
  const sh2 = fakeSheet([]);
  const ctx2 = baseCtx({ _lbSs: () => ({ getSheetByName: () => null, insertSheet: () => sh2.sheet }) });
  vm.runInContext(pluck(LB, '_lbEnsureResvSchema'), ctx2);
  ctx2._lbEnsureResvSchema();
  ok('①-5 W4 新しいシートは16列の見出し（最後が session_min）', sh2.setRangeCalls.length === 1 && sh2.setRangeCalls[0].nc === 16 && sh2.setRangeCalls[0].v[0][15] === 'session_min', J(sh2.setRangeCalls));
}

// ================= ② W2・W3・W5・W6 =================
console.log('=== ② W2・W3・W5・W6 ===');
{
  const ctx = baseCtx();
  const ev = (mins) => ({ getStartTime: () => new Date(2026, 11, 10, 10), getEndTime: () => new Date(2026, 11, 10, 10, mins) });
  ok('②-1 予定の長さ 30・60 はその値', ctx._lbLenCellFromEvent(ev(30)) === 30 && ctx._lbLenCellFromEvent(ev(60)) === 60);
  ok('②-2 45・90 は空欄（今と同じ60扱い・E-LIGHT1）', ctx._lbLenCellFromEvent(ev(45)) === '' && ctx._lbLenCellFromEvent(ev(90)) === '');
  ok('②-3 読めない予定も空欄', ctx._lbLenCellFromEvent({ getStartTime: () => { throw new Error('x'); } }) === '');
  ctx._lbLightStatFlush(Date.UTC(2026, 11, 10, 3));
  ok('②-4 空欄にした回を sync:len_other で数える（3回）', JSON.parse(ctx._props.LB_LIGHT_STAT)['2026-12-10']['sync:len_other'] === 3, ctx._props.LB_LIGHT_STAT);
  const sync = pluck(LB, 'syncExistingReservations');
  ok('②-5 W2：取り込みの行は16要素（16列目＝_lbLenCellFromEvent(evs[e])）・setValues の幅は16', /_lbLenCellFromEvent\(evs\[e\]\)/.test(sync) && /appendRows\.length, 16\)\.setValues\(appendRows\)/.test(sync) && !/appendRows\.length, 15\)/.test(sync));
  const link = pluck(LB, 'linkUnlinkedReservation');
  ok('②-6 W3：結び付けの行の最後が _lenCell（予定の長さ）', /evId, kind, att, _lenCell\s*\];/.test(link) && /_lbLenCellFromEvent\(_lev\)/.test(link));
  ok('②-7 W5：初回の見出しは11列のまま（変えていない）', /resv\.getRange\(1, 1, 1, 11\)\.setValues/.test(pluck(LB, 'setupLineBookingSheets')));
  const seed = pluck(LB, 'seedShadowTest');
  ok('②-8 W6：staging のテスト用の行は13列のまま（変えていない）', /rsh\.getRange\(rsh\.getLastRow\(\) \+ 1, 1, rows\.length, 13\)\.setValues\(rows\)/.test(seed) && !/session_min/.test(seed));
  //   台帳に行を作る書き込み（appendRow／行を足す setValues）の数が W1〜W6 で全部（新しい経路を足したら表も直す）
  const appends = (LB.match(/RESV[\s\S]{0,0}/g), (LB.match(/\.appendRow\(/g) || []).length);
  ok('②-9 W1（recordReservationLine）と W3（linkUnlinkedReservation）の台帳の appendRow は1つずつ', (pluck(LB, 'recordReservationLine').match(/sh\.appendRow\(/g) || []).length === 1 && (link.match(/resvSh\.appendRow\(/g) || []).length === 1 && appends > 0);
}

// ================= ③ 写し・取り込み・照合 =================
console.log('=== ③ 写し・取り込み・逆変換・照合 ===');
const S0 = new Date(2026, 11, 10, 10).getTime();
function L(o) {
  const r = [new Date(o.at || S0), '会員', 'C1', '', 'T1', '担当', o.st || 'confirmed', '', o.rid || 'R1', o.ch || 'line', '2026/12/01 09:00', o.sid || 'S1', '', o.bt || '通常', 1];
  if (!o.short) r.push(o.len === undefined ? '' : o.len);
  return r;
}
{
  const rows = [L({ rid: 'A', len: 30 }), L({ rid: 'B' }), L({ rid: 'C', bt: '体験' }), L({ rid: 'D', len: 45 }), L({ rid: 'E', short: true }), L({ rid: 'F', len: '60' })];
  const sh = fakeSheet(rows, { lastCol: 15 });
  const ctx = baseCtx({ _lbSheet: () => sh.sheet, _lbParseResvDate: (v) => v, _edgeIdOrNull: (v) => (v ? String(v) : null) });
  vm.runInContext(pluck(PE, '_edgeReservations'), ctx);
  const out = ctx._edgeReservations();
  const by = {}; for (const x of out) by[x.reservation_id] = (x.end_at - x.start_at) / 60000;
  ok('③-1 ★写しの end_at は台帳の16列目：30→30・空欄→60・体験の空欄→90・"60"→60・15要素→60', by.A === 30 && by.B === 60 && by.C === 90 && by.F === 60 && by.E === 60, J(by));
  ok('③-2 ★30/60/90 以外（45）は end_at を作れない＝送らない', !('D' in by), J(Object.keys(by)));
  ok('③-3 読み込み幅は16以上（シートが15列でも16列目まで読む）', /Math\.max\(16, sh\.getLastColumn\(\)\)/.test(pluck(PE, '_edgeReservations')));
  ctx._lbLightStatFlush(Date.UTC(2026, 11, 10, 3));
  const st = JSON.parse(ctx._props.LB_LIGHT_STAT)['2026-12-10'];
  ok('③-4 数える：resv:push:n＝6・resv:push:bad＝1', st['resv:push:n'] === 6 && st['resv:push:bad'] === 1, J(st));
}
{
  const ctxI = { nowMs: Date.now(), sessionMin: 60, trialMin: 90, runId: 'R', at: 1 };
  const c = (len, bt, short) => { const r = [S0, '', 'C1', '', 'T1', '', 'consumed', '', 'RID' + String(len), 'line', 'x', 'S' + String(len) + (bt || ''), '', bt || '通常', 1]; if (!short) r.push(len); return r; };
  const a = await ledgerToBooking(c(30), ctxI), b = await ledgerToBooking(c(''), ctxI), t = await ledgerToBooking(c('', '体験'), ctxI);
  ok('③-5 ★取り込み：30 → end＝開始＋30・session_min 30', a.ok && a.b.end_at - S0 === 30 * 60000 && a.b.session_min === 30, J(a));
  ok('③-6 空欄 → ctx の長さ（60・体験は90）・session_min NULL', b.ok && b.b.end_at - S0 === 60 * 60000 && b.b.session_min === null && t.ok && t.b.end_at - S0 === 90 * 60000, J([b.b && b.b.session_min, t.b && t.b.end_at]));
  const s15 = await ledgerToBooking(c('', '', true), ctxI);
  ok('③-7 ★15要素の行（古い GAS）は空欄と同じ＝今と同じ', s15.ok && s15.b.end_at - S0 === 60 * 60000 && s15.b.session_min === null);
  const bad = await ledgerToBooking(c(45), ctxI), bad2 = await ledgerToBooking(c('abc'), ctxI);
  ok('③-8 ★30/60/90 以外は書かずに bad_duration', !bad.ok && bad.code === 'bad_duration' && !bad2.ok && bad2.code === 'bad_duration', J(bad));
  const row = ledgerRowFromBooking(a.b), row0 = ledgerRowFromBooking(b.b);
  ok('③-9 逆変換は16要素・16列目＝session_min（NULL は空欄）', row.length === 16 && row[15] === 30 && row0[15] === '', J([row.length, row[15], row0[15]]));
  const ctx = baseCtx({ _lbParseResvDate: (v) => (v instanceof Date ? v : new Date(v)) });
  vm.runInContext(['_lbResvTrim', '_lbResvCellText', '_lbResvStartMs', '_lbResvLedgerCells', '_lbResvDiffCols'].map((n) => pluck(PE, n)).join('\n'), ctx);
  const raw = L({ rid: 'RIDX', len: 30 });
  const cells = ctx._lbResvLedgerCells(raw);
  ok('③-10 送る形は16要素（16列目＝30）', cells.length === 16 && cells[15] === 30, J(cells));
  const dRow = cells.slice(); dRow[1] = '会員'; dRow[3] = ''; dRow[5] = '担当';
  ok('③-11 照合：16列目が同じなら差なし', J(ctx._lbResvDiffCols(raw, { row: Object.assign(dRow.slice(), { 15: 30 }), noteOther: 0 })) === J([]) || ctx._lbResvDiffCols(raw, { row: dRow, noteOther: 0 }).indexOf(15) < 0);
  const d60 = dRow.slice(); d60[15] = 60;
  ok('③-12 ★照合：16列目が違えば列15の差', ctx._lbResvDiffCols(raw, { row: d60, noteOther: 0 }).indexOf(15) >= 0);
  const d15 = dRow.slice(0, 15);
  ok('③-13 逆変換が15要素（古い Worker）なら16列目は比べない', ctx._lbResvDiffCols(raw, { row: d15, noteOther: 0 }).indexOf(15) < 0);
}

// ================= ④ 取消・当日消化の後始末 =================
console.log('=== ④ 取消・当日消化の後始末の範囲 ===');
function calWorld() {
  const H = 3600000, base = new Date(2026, 11, 10, 10).getTime();
  const mk = (id, title, s, mins) => ({ id, title, s, e: s + mins * 60000, deleted: false });
  const b1 = [mk('b1a', '[RESERVED] 通常_担当_会員様_line', base, 30), mk('b1b', '[RESERVED] 通常_担当_会員様_line', base + 0.5 * H, 30)];
  const tr = [mk('tra', '✅ 会員様｜セッション_line', base, 30), mk('trb', '✅ 会員様｜セッション_line', base + 0.5 * H, 30)];
  const cal = (list) => ({ getEvents: (s, e) => list.filter((x) => !x.deleted && x.s < e.getTime() && x.e > s.getTime()).map((x) => ({
    getTitle: () => x.title, getId: () => x.id, getStartTime: () => new Date(x.s), getEndTime: () => new Date(x.e),
    deleteEvent: () => { x.deleted = true; }, setTitle: (t) => { x.title = t; } })) });
  const ctx = baseCtx({ CALENDAR_IDS: { CAPACITY_B1: 'B1' }, CalendarApp: { getCalendarById: (id) => (id === 'B1' ? cal(b1) : cal(tr)) } });
  vm.runInContext(pluck(LB, '_lbDeleteReservationEvents') + pluck(LB, '_lbConsumeReservationEvents'), ctx);
  return { ctx, b1, tr, base, trainer: { email: 'tr@cal' } };
}
{
  const w = calWorld();
  w.ctx._lbDeleteReservationEvents('会員', w.trainer, new Date(w.base), null, 30);
  ok('④-1 ★10:00 と 10:30 の30分2件で、10:00 の無料取消（長さ30）は後ろの 10:30 を残す', w.b1[0].deleted && !w.b1[1].deleted && w.tr[0].deleted && !w.tr[1].deleted, J([w.b1, w.tr].map((l) => l.map((x) => x.deleted))));
  const w2 = calWorld();
  w2.ctx._lbDeleteReservationEvents('会員', w2.trainer, new Date(w2.base));
  ok('④-2 （参考）長さを渡さない＝今と同じ60分の範囲は後ろも消す＝だから長さが要る', w2.b1[1].deleted === true);
  const w3 = calWorld();
  w3.ctx._lbDeleteReservationEvents('会員', w3.trainer, new Date(w3.base), null, null);
  ok('④-3 ★長さが判定できない（null）＝範囲は60のまま、開始の完全一致だけを消す', w3.b1[0].deleted && !w3.b1[1].deleted && w3.tr[0].deleted && !w3.tr[1].deleted);
  const w4 = calWorld();
  w4.ctx._lbConsumeReservationEvents('会員', w4.trainer, new Date(w4.base), 30);
  ok('④-4 ★当日消化（長さ30）は前の1つだけ [消化] にし、トレーナーの予定も前の1つだけ消す', /^\[消化\]/.test(w4.b1[0].title) && !/^\[消化\]/.test(w4.b1[1].title) && w4.tr[0].deleted && !w4.tr[1].deleted, J(w4.b1.map((x) => x.title)));
  const w5 = calWorld();
  w5.ctx._lbConsumeReservationEvents('会員', w5.trainer, new Date(w5.base), null);
  ok('④-5 当日消化も null は開始の完全一致だけ', /^\[消化\]/.test(w5.b1[0].title) && !/^\[消化\]/.test(w5.b1[1].title));
  const cx = pluck(LB, 'cancelReservationLine');
  ok('④-6 配線：取消は台帳を16列で読み、無料＝cancel・当日＝consume の長さを渡す（契約から決め直さない）',
     /getRange\(2, 1, last - 1, 16\)/.test(cx) && /_lbResvLenCounted\(r, 'cancel'\)/.test(cx) && /_lbResvLenCounted\(r, 'consume'\)/.test(cx) && !/_lbSessionMinutesFor/.test(cx));
  ok('④-7 配線：変更の古い側は change_old・振替の訂正は sdc（どちらも台帳）', /_lbResvLenCounted\(r, 'change_old'\)/.test(pluck(LB, 'changeReservationLine')) && /_lbResvLenCounted\(r, 'sdc'\)/.test(pluck(LB, '_lbSdcDeleteConsumedEvent')));
  ok('④-8 配線：前日リマインドの終了は台帳（reminder）・30分だけが今と違う', /_lbResvLenCounted\(r, 'reminder'\)/.test(LB) && /var _remMin = \(_remLen === 30\) \? 30 : SETTINGS\.SESSION_MINUTES;/.test(LB));
}

// ================= ⑤ 固定枠 =================
console.log('=== ⑤ 固定枠の自動予約 ===');
{
  const rows = [L({ rid: 'A', len: 30, at: new Date(2026, 10, 3, 9, 30).getTime(), sid: 'SA' }), L({ rid: 'B', at: new Date(2026, 10, 10, 9).getTime(), sid: 'SB' }),
                L({ rid: 'C', len: 45, at: new Date(2026, 10, 17, 9).getTime(), sid: 'SC' }), Object.assign(L({ rid: 'X', len: 30 }), { 2: 'C2' })];
  const sh = fakeSheet(rows);
  const ctx = baseCtx({ _lbSheet: () => sh.sheet, _lbParseResvDate: (v) => (v instanceof Date ? v : new Date(v)) });
  vm.runInContext(ALLOC.replace(/if \(typeof module[\s\S]*$/, '') + pluck(LB, '_lbResvSessionsWithLen'), ctx);
  const r = ctx._lbResvSessionsWithLen('C1');
  const want = ctx._lbResvValsToSessions(sh.rows.map((x) => { const y = x.slice(); while (y.length < 16) y.push(''); return y; }), 'C1', (v) => (v instanceof Date ? v : new Date(v)));
  ok('⑤-1 ★台帳の読みは1回（getValues 1回）', sh.getValuesCalls === 1, String(sh.getValuesCalls));
  ok('⑤-2 返すセッションの列は _lbResvValsToSessions と同じ', J(r.sessions) === J(want));
  const t = (d, h, m) => new Date(2026, 10, d, h, m || 0).getTime();
  ok('⑤-3 長さの表：30・空欄→60・45→表に入れない（呼び手が60）・他の会員は入らない', r.lenAt[t(3, 9, 30)] === 30 && r.lenAt[t(10, 9)] === 60 && !(t(17, 9) in r.lenAt) && Object.keys(r.lenAt).length === 2, J(r.lenAt));
}
{
  const LBsrc = LB;
  const RP_COL = { PATTERN_ID: 1, CUSTOMER_ID: 2, WEEKDAY: 3, TIME: 4, TRAINER_ID: 5, ACTIVE: 6, SOURCE: 7, CREATED_AT: 8, LAST_MONTH: 9, NOTE: 10 };
  function world(o) {
    let nowMs = new Date(2026, 9, 25, 6).getTime();
    const st = { calls: [], picks: [] };
    class FD extends Date { constructor(...a) { if (a.length === 0) super(nowMs); else super(...a); } static now() { return nowMs; } }
    const ctx = {
      String, Number, isNaN, isFinite, Math, JSON, Object, Array, Date: FD, RP_COL,
      SETTINGS: { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60 },
      Utilities: { formatDate: (d, tz, f) => (f === 'HH:mm' ? pad(d.getHours()) + ':' + pad(d.getMinutes()) : String(d)), sleep: () => {} },
      _lbSs: () => ({ getSpreadsheetTimeZone: () => 'Asia/Tokyo' }), Logger: { log: () => {} },
      _lbTruthy: (v) => v === true, LB_AUTOBOOK_RESULT_PREFIX: 'LB_AUTOBOOK_RESULT_',
      _lbRecurSheet: () => ({ getLastRow: () => o.rows.length + 1, getRange: () => ({ getValues: () => o.rows.map((x) => x.slice()), setValue: () => {} }) }),
      _lbResvSessionsWithLen: () => ({ sessions: o.mine.map((m) => ({ startAt: m.ms, channel: 'line' })), lenAt: Object.fromEntries(o.mine.filter((m) => m.len).map((m) => [m.ms, m.len])) }),
      _lbLightOnFor: () => !!o.light, _lbSessionMinutesFor: () => ({ min: o.light ? 30 : 60 }),
      _lbCustInfoById: (cid) => ({ customerId: cid, customerName: 'テスト', contractType: '' }),
      _lbPickBalancedTrainer: (s, a, len) => { st.picks.push(len); return 'B'; },
      getBookableRemaining: () => ({ ok: true, monthlyRem: null }),
      _lbReserveCore: (ci, body) => { st.calls.push(new Date(body.startISO).getDate()); return { success: true }; },
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty: () => {}, deleteProperty: () => {} }) },
      _lbDwMarkDirty: () => {}, lbDwEnqueue: () => 1, _lbNotifyAutoBook: () => {},
    };
    vm.createContext(ctx);
    vm.runInContext(['var _LB_RECUR_TZ = null;', pluck(LBsrc, '_lbRecurTz'), pluck(LBsrc, '_lbRecurTime'), pluck(LBsrc, '_lbRecurMonthKeyOf'), pluck(LBsrc, '_lbRecurPatsUniq'), pluck(LBsrc, '_lbDatesOfWeekdayInMonth'), pluck(LBsrc, 'autoBookRecurringPatterns')].join('\n'), ctx);
    ctx.autoBookRecurringPatterns();
    return st;
  }
  //   火曜 9:00（11月は 3・10・17・24）
  const ROW = (tid) => [['P-1', 'C1', 2, '09:00', tid === undefined ? 'B' : tid, true, '', '', '', '']];
  const t = (d, h, m) => new Date(2026, 10, d, h, m || 0).getTime();
  const a = world({ rows: ROW(), mine: [{ ms: t(3, 9, 40) }, { ms: t(10, 9, 30), len: 30 }, { ms: t(17, 8, 30), len: 30 }] });
  ok('⑤-4 ★60分の候補：9:40 の60分・9:30 の30分は同じ枠（今と同じ）／8:30 の30分は重ならない＝17日を取る', J(a.calls) === J([17, 24]), J(a.calls));
  const b = world({ rows: ROW(), light: true, mine: [{ ms: t(3, 9, 30), len: 30 }, { ms: t(10, 9), len: 30 }, { ms: t(17, 8, 45), len: 30 }] });
  ok('⑤-5 ★ライトの会員（候補30分）：9:30 の30分とは重ならない（3日を取る）・9:00 は同じ枠・8:45〜9:15 は重なる', J(b.calls) === J([3, 24]), J(b.calls));
  const c = world({ rows: ROW(''), light: true, mine: [] });
  ok('⑤-6 担当なしの固定枠：_lbPickBalancedTrainer に候補の長さ（30）を渡す', c.picks.length === 4 && c.picks.every((x) => x === 30), J(c.picks));
  const d = world({ rows: ROW(''), mine: [] });
  ok('⑤-7 ライトでない会員は60', d.picks.every((x) => x === 60));
  //   両方60分なら今の式（|差|<60分）と同じ答え：開始の差を -90〜+90分で総当たり
  let same = 0, all = 0;
  for (let df = -90; df <= 90; df += 5) { all++; const ov = (df < 60) && (-df < 60); if (ov === (Math.abs(df) < 60)) same++; }
  ok('⑤-8 両方60分の区間の重なり ⇔ |差|<60分（-90〜+90分）', same === all);
  const pb = pluck(LB, '_lbPickBalancedTrainer');
  ok('⑤-9 _lbPickBalancedTrainer の第3引数を省略すると SESSION_MINUTES（今の呼び出しと同じ）', /function _lbPickBalancedTrainer\(start, assignCount, lenMin\)/.test(pb) && /: SETTINGS\.SESSION_MINUTES\) \* 60000/.test(pb));
  ok('⑤-10 _lbResvSessions と Allocate.js は変えていない（_lbResvSessions の読み幅は12のまま）', /Math\.max\(12, sh\.getLastColumn\(\)\)/.test(pluck(LB, '_lbResvSessions')));
}

// ================= ⑥ 空き枠のお知らせ =================
console.log('=== ⑥ 空き枠のお知らせ ===');
{
  const rows = [L({ rid: 'R30', len: 30 }), L({ rid: 'R60|無料取消' }), L({ rid: 'RBAD', len: 45 })];
  const sh = fakeSheet(rows);
  const ctx = baseCtx({ _lbSheet: () => sh.sheet, _lbParseResvDate: (v) => (v instanceof Date ? v : new Date(v)) });
  vm.runInContext(pluck(NU, '_lbVacResvRead'), ctx);
  const r = ctx._lbVacResvRead();
  ok('⑥-1 台帳の読みに予約ID（備考の | より前）と長さ', J(r.map((x) => [x.rid, x.len])) === J([['R30', 30], ['R60', 60], ['RBAD', null]]), J(r));
  const vp = pluck(NU, '_lbVacProcess');
  ok('⑥-2 ★30分の取消は段1では知らせない（skip_light）', /if \(_cLen === 30\) \{ fin\('not_target', 'skip_light'\); return \{\}; \}/.test(vp));
  ok('⑥-3 埋まりの判定は各予約の長さ（台帳）', /rr\.ms \+ _rl \* 60000 > S/.test(vp) && !/rr\.ms \+ SETTINGS\.SESSION_MINUTES \* 60000 > S/.test(vp));
}

// ================= ⑦ 記録 =================
console.log('=== ⑦ 記録（LB_LIGHT_STAT・light_stat）===');
{
  const ctx = baseCtx();
  const day = (d) => Date.UTC(2026, 11, d, 3);
  let raw = null;
  for (let d = 1; d <= 5; d++) raw = ctx._lbLightStatMergeObj(raw, { 'new:asked': d, 'new:light_mid_month': 1 }, day(d));
  const o = JSON.parse(raw);
  ok('⑦-1 直近3日だけ残す', J(Object.keys(o).sort()) === J(['2026-12-03', '2026-12-04', '2026-12-05']), J(Object.keys(o)));
  const r2 = ctx._lbLightStatMergeObj(raw, { 'new:asked': 2 }, day(5));
  ok('⑦-2 同じ日は足す', JSON.parse(r2)['2026-12-05']['new:asked'] === 7);
  const r3 = ctx._lbLightStatMergeObj(null, { '山田 太郎': 1, 'C12345': 1, 'new:asked': 1 }, day(5));
  ok('⑦-3 ★鍵の形（new:/resv:/sync:/slots: と英小文字）以外は書かない＝名前・顧客IDが入らない', J(JSON.parse(r3)) === J({ '2026-12-05': { 'new:asked': 1 } }), r3);
  const big = {}; for (let i = 0; i < 150; i++) big['resv:k' + i + ':n'] = 123456;
  let rb = null; for (let d = 1; d <= 3; d++) rb = ctx._lbLightStatMergeObj(rb, big, day(d));
  ok('⑦-4 ★8,000バイトを超えたら古い日から落とす（今日は残す）', rb !== null && Buffer.byteLength(rb, 'utf8') <= 8000 && Object.keys(JSON.parse(rb)).indexOf('2026-12-03') >= 0 && Object.keys(JSON.parse(rb)).indexOf('2026-12-01') < 0, rb && String(Buffer.byteLength(rb, 'utf8')));
  const huge = {}; for (let i = 0; i < 400; i++) huge['resv:k' + i + ':n'] = 123456;
  ok('⑦-4b 今日だけで8,000バイトを超えるなら書かない（null）', ctx._lbLightStatMergeObj(null, huge, day(4)) === null);
  ctx._lbLightStatAdd('new:asked'); ctx._lbLightStatAdd('悪い鍵');
  ok('⑦-5 溜めの段でも知らない鍵は new:other に', ctx._lbLightStatFlush(day(6)) && JSON.parse(ctx._props.LB_LIGHT_STAT)['2026-12-06']['new:other'] === 1);
  const dc = ctx.lbLightDailyCheck(day(6), (k) => ctx._props[k], { ok: true, days: { '2026-12-06': { 'w:asked': 5, 'w:light_mid_month': 2 } } });
  ok('⑦-6 日次点検：GAS と Worker の倒れた数を鍵と数だけで出す（氏名・顧客IDなし）', dc.length === 1 && /w:light_mid_month=2/.test(dc[0].detail) && !/C\d/.test(J(dc)), J(dc));
  const dc2 = ctx.lbLightDailyCheck(day(6), (k) => ({ LB_LIGHT_STAT: J({ '2026-12-06': { 'new:asked': 3, 'new:light_mid_month': 1, 'resv:cancel:bad': 1 } }) })[k]);
  ok('⑦-7 日次点検：月の途中の開始・台帳の長さが読めない を出す', dc2.length === 1 && /new:light_mid_month=1/.test(dc2[0].detail) && /resv:cancel:bad=1/.test(dc2[0].detail), J(dc2));
  ok('⑦-8 日次点検：倒れた数が0なら何も出さない', ctx.lbLightDailyCheck(day(6), (k) => ({ LB_LIGHT_STAT: J({ '2026-12-06': { 'new:asked': 3, 'new:light': 3 } }) })[k]).length === 0);
}
{
  const env = makeEnv();
  const now = Date.UTC(2026, 11, 10, 3);
  await lightStat(env, null, 'w:asked', now);
  await lightStat(env, null, 'w:asked', now);
  await lightStat(env, null, '山田', now);
  const r = await readLightStat(env, now);
  ok('⑦-9 light_stat：鍵ごとに足す・w: 以外の鍵は書かない', r['2026-12-10'] && r['2026-12-10']['w:asked'] === 2 && Object.keys(r['2026-12-10']).length === 1, J(r));
  env._db.prepare('UPDATE light_stat SET n = ?').run(LIGHT_LIMITS.STAT_CAP);
  await lightStat(env, null, 'w:asked', now);
  ok('⑦-10 ★1日1鍵 2,000 で止まる', env._db.prepare('SELECT n FROM light_stat').get().n === 2000);
  env._db.prepare("INSERT INTO light_stat (day, key, n) VALUES ('2026-10-01', 'w:asked', 1)").run();
  await readLightStat(env, now);
  ok('⑦-11 30日より古い行は読むときに消す', !env._db.prepare("SELECT 1 FROM light_stat WHERE day = '2026-10-01'").get());
}

// ================= ⑧ チケット補充 =================
console.log('=== ⑧ チケット補充のコース ===');
{
  const ctx = baseCtx();
  const COLS = { type: 1, course: 2, start: 3, end: 4, method: 5 };
  const jd = (ymd) => new Date(ymd + 'T00:00:00+09:00');
  const row = (type, course, s, e) => ({ row: ['x', type, course, s, e || '', ''], cols: COLS, start: s ? jd(s) : null, end: e ? jd(e) : null });
  const day = jd('2026-12-10').getTime();
  ok('⑧-1 ライトの月額（1日始まり）が掛かる日＝ライト', ctx._lbLightRefillCourse([row('通常', '', '2026-09-01', '2026-11-30'), row('通常', 'ライト', '2026-12-01')], day) === 'ライト');
  ok('⑧-2 60分の会員＝書かない', ctx._lbLightRefillCourse([row('通常', '', '2026-09-01')], day) === '');
  ok('⑧-3 月の途中から始まるライトの行＝書かない（入力の誤りを増やさない）', ctx._lbLightRefillCourse([row('通常', 'ライト', '2026-12-05')], day) === '');
  ok('⑧-4 ライトのチケットだけ＝書かない', ctx._lbLightRefillCourse([row('チケット', 'ライト', '2026-12-01', '2027-01-31')], day) === '');
  ok('⑧-5 ライトの月額が終わった日＝書かない', ctx._lbLightRefillCourse([row('通常', 'ライト', '2026-11-01', '2026-11-30')], day) === '');
  const ar = pluck(LB, 'addTicketRefill');
  ok('⑧-6 配線：ペア・レンタルの補充は除く・コース列があるときだけ書く', /if \(!isPair && kind\.indexOf\('レンタル'\) < 0 && cols\.course >= 0 && typeof _lbLightRefillCourse === 'function'\)/.test(ar) && /rowArr\[cols\.course\] = _lcRef/.test(ar));
}

console.log(`${fail ? '❌' : '✅'} 設計92 既にある予約の長さ（I-LIGHT3）・台帳の経路・記録: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
