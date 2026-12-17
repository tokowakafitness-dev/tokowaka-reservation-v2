// 設計86：予約の時間の範囲を「終了−5分」で見せる（13:00〜13:55）。押さえる60分は変えない・体験は今のまま
//   実行: node worker/test/booking-shown-end.test.js
//
//   ① 表示の関数（GAS _lbShownEndMs・LIFF shownEnd）
//   ② 予約確定の通知（_lbNotifyReservation を本物のまま）：お客様・トレーナー・振替＝13:55／体験＝開始＋75分（設計92）／配線（体験の判定は押さえる時間と同じ）
//   ③ 予約変更（changeReservationLine を本物のまま）：お客様・トレーナー＝13:55／体験の契約＝14:15（設計92）／新しい予約に渡す契約種別は今のまま
//   ④ 前日リマインド（sendLineReminders を本物のまま）：お客様・トレーナーの集約＝13:55／体験の契約＝開始＋75分（設計92）／契約が読めなくても送る
//   ⑤ スタッフグループの体験予約の通知（コード.js）：開始＋75分（設計92）・モニターは60分・分数が読めなければ押さえる終了のまま
//   ⑥ 押さえる時間は変えない：カレンダーの予定・台帳・重なり判定に表示の終了を流さない
//   ⑦ LIFF（本番の liff/index.html を jsdom で）：開始時刻の選択・確認・完了・照合で入っていた＝〜13:55・送る中身は今と同じ
//   ★値は架空（個人情報を書かない）
process.env.TZ = 'Asia/Tokyo';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import vm from 'node:vm';
import { writeLockSrc, reserveCoreText } from './_gas-lock-src.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const CODE = readFileSync(join(ROOT, 'gas/コード.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }
function pluckFn(src, name) {
  const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
function pluckVar(src, name) {
  const m = src.match(new RegExp('\\nvar ' + name + ' = [\\s\\S]*?;\\n'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
const SHOWN = pluckVar(LB, 'LB_SHOWN_END_TRIM_MIN') + pluckFn(LB, '_lbShownEndMs');
// JST の書式（使う形だけ）
function fmt(d, tz, f) {
  const j = new Date(new Date(d).getTime() + 9 * 3600000);
  const p = (n) => ('0' + n).slice(-2);
  const Y = j.getUTCFullYear(), M = j.getUTCMonth() + 1, D = j.getUTCDate(), h = j.getUTCHours(), mi = j.getUTCMinutes();
  return f.replace('yyyy', Y).replace('MM', p(M)).replace('dd', p(D)).replace('HH', p(h)).replace('mm', p(mi)).replace('M/d', M + '/' + D);
}
const SET = { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90, TRIAL_SHOWN_MINUTES: 75, GYM_NAME: 'ジム' };

// ================= ① =================
console.log('=== ① 表示の関数 ===');
{
  const c = { Number, isFinite, SETTINGS: SET }; vm.createContext(c); vm.runInContext(SHOWN, c);
  const s = new Date(2026, 11, 7, 13).getTime();
  ok('①-1 60分の終了 → 55分', c._lbShownEndMs(s + 3600000, false) === s + 55 * 60000);
  ok('①-2 体験は開始＋75分（設計92）', c._lbShownEndMs(s + 90 * 60000, true, s) === s + 75 * 60000);
  ok('①-2b 体験で開始が無い・数でないときは押さえる終了のまま', c._lbShownEndMs(s + 90 * 60000, true) === s + 90 * 60000 && c._lbShownEndMs(s + 90 * 60000, true, NaN) === s + 90 * 60000);
  const c2 = { Number, isFinite }; vm.createContext(c2); vm.runInContext(SHOWN, c2);
  const c3 = { Number, isFinite, SETTINGS: { TRIAL_SHOWN_MINUTES: '75' } }; vm.createContext(c3); vm.runInContext(SHOWN, c3);
  ok('①-2c 分数が読めない（SETTINGS が無い・数でない）ときは押さえる終了のまま', c2._lbShownEndMs(s + 90 * 60000, true, s) === s + 90 * 60000 && c3._lbShownEndMs(s + 90 * 60000, true, s) === s + 90 * 60000);
  ok('①-3 数でなければそのまま', c._lbShownEndMs(undefined, false) === undefined && Number.isNaN(c._lbShownEndMs(NaN, false)));
  const liffFn = HTML.match(/\n  var SHOWN_END_TRIM_MIN = 5;\n  function shownEnd\(hhmm\)\{[\s\S]*?\n  \}/);
  ok('①-4 LIFF の shownEnd がある', !!liffFn);
  const l = {}; vm.createContext(l); vm.runInContext(liffFn ? liffFn[0] : '', l);
  ok('①-5 LIFF：14:00→13:55・10:00→09:55・00:00→23:55・9:30→09:25', l.shownEnd('14:00') === '13:55' && l.shownEnd('10:00') === '09:55' && l.shownEnd('00:00') === '23:55' && l.shownEnd('9:30') === '09:25');
  ok('①-6 LIFF：形が違えばそのまま', l.shownEnd('') === '' && l.shownEnd(undefined) === undefined && l.shownEnd('abc') === 'abc' && l.shownEnd('24:00') === '24:00' && l.shownEnd('9:99') === '9:99');
}

// ================= ② =================
console.log('=== ② 予約確定の通知 ===');
function notifyWorld() {
  const sent = [];
  const ctx = { Date, String, Number, isFinite, Math, Logger: { log() {} }, SETTINGS: SET,
    Utilities: { formatDate: fmt },
    _lbPushOrHold: (to, text, kind) => sent.push({ to, text, kind }),
    getTrainerLineId: () => 'U' + 't'.repeat(32), _lbWpMark: () => {},
    _lbTrainerRemainText: () => '' };
  vm.createContext(ctx);
  vm.runInContext(SHOWN + pluckFn(LB, '_lbNotifyReservation'), ctx);
  return { ctx, sent };
}
{
  const st = new Date(2026, 11, 7, 13), en60 = new Date(st.getTime() + 3600000), en90 = new Date(st.getTime() + 90 * 60000);
  const tr = { id: 'T1', name: '担当 一郎' };
  const a = notifyWorld();
  a.ctx._lbNotifyReservation('U' + 'c'.repeat(32), tr, st, en60, 'テスト 太郎', 'line', 'C1', 'R1', false);
  const cus = a.sent.find((x) => x.kind === 'booking_customer'), trn = a.sent.find((x) => x.kind === 'booking_trainer');
  ok('②-1 お客様：13:00〜13:55', cus && /13:00〜13:55\n/.test(cus.text), cus && cus.text);
  ok('②-2 トレーナー：13:00〜13:55', trn && /13:00〜13:55/.test(trn.text) && !/14:00/.test(trn.text), trn && trn.text);
  const b = notifyWorld();
  b.ctx._lbNotifyReservation('U' + 'c'.repeat(32), tr, st, en60, 'テスト 太郎', 'transfer', 'C1', 'R1', false);
  ok('②-3 振替も 13:55（お客様・トレーナー）', b.sent.length === 2 && b.sent.every((x) => /13:00〜13:55/.test(x.text)), JSON.stringify(b.sent));
  const c = notifyWorld();
  c.ctx._lbNotifyReservation('U' + 'c'.repeat(32), tr, st, en90, 'テスト 太郎', 'line', 'C1', 'R1', true);
  ok('②-4 ★体験の契約は開始＋75分（14:15・設計92）', c.sent.length === 2 && c.sent.every((x) => /13:00〜14:15/.test(x.text)), JSON.stringify(c.sent));
  const d = notifyWorld();
  d.ctx._lbNotifyReservation('U' + 'c'.repeat(32), tr, st, en60, 'テスト 太郎', 'line', 'C1', 'R1');
  ok('②-5 体験の印が無い呼び方は −5分', d.sent.every((x) => /13:55/.test(x.text)));
  const core = pluckFn(LB, '_lbReserveCoreImpl');
  ok('②-6 ★配線（設計92 I-LIGHT4）：確定は体験の印を押さえる長さを決めた同じ答えの kind（_isTrial）から渡す・長さから推し量らない',
     /_lbNotifyReservation\(custInfo\.lineUserId, trainer, start, end, custInfo\.customerName, channel, custInfo\.customerId, resId, _isTrial\)/.test(core)
     && /var _isTrial = \(_len\.kind === 'trial'\);/.test(core) && !/_sessMins !== SETTINGS\.SESSION_MINUTES/.test(LB) && !/_chMins !== SETTINGS\.SESSION_MINUTES/.test(LB));
  //   設計105 S3：d1 の確定の後（gas/LineBooking.js の節 ▼設計105 S3 の W の _lbS3ReserveApply）にもう1か所。どちらも同じ kind（o.isTrial＝_isTrial）を渡す
  const _w = LB.slice(LB.indexOf('// ▼設計105 S3 の W'), LB.indexOf('// ▲設計105 S3 の W ここまで'));
  ok('②-7 _lbNotifyReservation の呼び出しは確定の1か所（ledger）と d1 の確定の後の1か所だけ', (LB.match(/_lbNotifyReservation\(/g) || []).length === 3
     && (_w.match(/_lbNotifyReservation\(/g) || []).length === 1 && /_lbNotifyReservation\([^\n]*o\.isTrial\)/.test(_w) && /isTrial: _isTrial/.test(core));
}

// ================= ③ =================
console.log('=== ③ 予約変更 ===');
function changeWorld(ctype, made) {
  let lockHeld = false;
  const start = new Date(2026, 11, 8, 18);
  const row = [start, '会員', 'C1', 'U' + 'c'.repeat(32), 'T1', '', 'confirmed', '', 'R1', 'line', ''];
  const log = { push: [], core: [] };
  const sheet = {
    getLastRow: () => 2, getLastColumn: () => 15,
    getRange: (r, c, nr, nc) => (nr === undefined
      ? { setValue: (v) => { row[c - 1] = v; }, getValue: () => row[c - 1] }
      : { getValues: () => [row.slice(0, Math.max(nc, 11))] }),
  };
  const ctx = {
    Date: class extends Date { constructor(...a) { if (a.length === 0) super(new Date(2026, 11, 1, 10).getTime()); else super(...a); } static now() { return new Date(2026, 11, 1, 10).getTime(); } },
    Math, String, Number, isNaN, isFinite, JSON, Array, Object, Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty: () => {} }) },
    SETTINGS: SET, LINE_BOOKING: { RESV_SHEET: 'r' }, MAP_COL: { AUTH_STATE: 8 },
    Utilities: { formatDate: fmt },
    getCustomerByLine: () => null,
    getTrainerByLine: () => ({ trainerId: 'T1', role: 'trainer' }),
    _lbSheet: () => sheet,
    LockService: { getScriptLock: () => ({ waitLock: () => {}, tryLock: () => { lockHeld = true; return true; }, releaseLock: () => { lockHeld = false; }, hasLock: () => lockHeld }) },
    _lbResvGate: () => ({ mode: 'ledger' }),   // 設計105 S3：ledger のまま（d1 の経路は gas-resv-s3-*.test.js）
    SpreadsheetApp: { flush: () => {} },
    _lbParseResvDate: (v) => v,
    _lbTrainerById: () => ({ id: 'T1', name: '担当' }),
    _lbDeleteReservationEvents: () => {},
    _lbFmtResvLabel: (d) => fmt(d, '', 'MM/dd HH:mm'), _lbMemberLang: () => 'ja',
    _lbSt: (lang, key, p) => '[' + key + ']' + (p ? JSON.stringify(p) : ''),
    _lbPush: (to, text, kind) => { log.push.push({ to, text, kind }); },
    _lbNotifyDeferFlushRes: () => {},
    getTrainerLineId: () => 'U' + 't'.repeat(32), _lbTrainerNameLang: () => '担当',
    _lbTrainerMaySeeCustomer: () => true, _lbCustOwnerOf: () => 'T1',
    _lbContractTypeOf: () => ctype,
    _lbBuildHome: () => ({ type: 'ticket', remaining: 3, expire: '' }),
    //   設計92：本物の芯と同じく押さえた長さと体験か（kind）を返す。made を渡せば上書き（_chType と食い違う返り値を作る）
    _lbReserveCore: (ci, body) => { log.core.push({ ci: JSON.parse(JSON.stringify(ci)), body });
      const tr = String(ci.contractType || '').indexOf('体験') >= 0;
      return Object.assign({ success: true, reservationId: 'R2', calendarEventId: '', trainerEventId: '', sessionMin: tr ? 90 : 60, isTrial: tr }, made || {}); },
    _lbWpMark: () => {}, _lbWpStart: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(writeLockSrc(LB) + SHOWN + ['_lbIsOwnerRole', '_lbIsFreeCancelWindow', 'changeReservationLine', '_lbTrainerRemainText'].map((n) => pluckFn(LB, n)).join('\n'), ctx);
  return { ctx, log };
}
{
  const newISO = new Date(2026, 11, 9, 13).toISOString();
  const w = changeWorld('通常');
  const r = w.ctx.changeReservationLine('U' + 't'.repeat(32), 'R1', newISO);
  const cus = w.log.push.find((x) => x.kind === 'change_customer'), trn = w.log.push.find((x) => x.kind === 'change_trainer');
  ok('③-0 変更は成功する', r.success === true && w.log.core.length === 1, JSON.stringify(r));
  ok('③-1 お客様：変更後 〜13:55', cus && /13:00〜13:55/.test(cus.text) && !/〜14:00/.test(cus.text), cus && cus.text);
  ok('③-2 トレーナー：変更後 〜13:55', trn && /変更後：12\/09 13:00〜13:55/.test(trn.text), trn && trn.text);
  ok('③-3 新しい予約は今と同じ開始・契約種別で作る（表示の終了を渡さない）', w.log.core[0].body.startISO === newISO && w.log.core[0].ci.contractType === '通常' && !('endISO' in w.log.core[0].body));
  const t = changeWorld('体験');
  t.ctx.changeReservationLine('U' + 't'.repeat(32), 'R1', newISO);
  ok('③-4 ★体験の契約は開始＋75分（〜14:15・お客様もトレーナーも・設計92）', t.log.push.filter((x) => /change_/.test(x.kind)).length === 2 && t.log.push.filter((x) => /change_/.test(x.kind)).every((x) => /13:00〜14:15/.test(x.text)), JSON.stringify(t.log.push));
  ok('③-5 体験の契約は新しい予約にも体験のまま渡る', t.log.core[0].ci.contractType === '体験');
  //   設計92（I-LIGHT4）：通知の終了と体験は芯の返り値（made.sessionMin・made.isTrial）から作る。_chType（今日の契約）から出さない
  const l = changeWorld('通常', { sessionMin: 30, isTrial: false });
  l.ctx.changeReservationLine('U' + 't'.repeat(32), 'R1', newISO);
  ok('③-6 ★設計92：芯が30分で押さえたら通知も 13:00〜13:25（お客様もトレーナーも）', l.log.push.filter((x) => /change_/.test(x.kind)).length === 2 && l.log.push.filter((x) => /change_/.test(x.kind)).every((x) => /13:00〜13:25/.test(x.text)), JSON.stringify(l.log.push));
  const x = changeWorld('体験', { sessionMin: 30, isTrial: false });
  x.ctx.changeReservationLine('U' + 't'.repeat(32), 'R1', newISO);
  ok('③-7 ★設計92：今日の契約が体験でも、芯が体験でない30分を返したら 13:25（_chType から長さ・体験を出さない）', x.log.push.filter((y) => /change_/.test(y.kind)).every((y) => /13:00〜13:25/.test(y.text)) && x.log.push.filter((y) => /change_/.test(y.kind)).length === 2, JSON.stringify(x.log.push));
  const y2 = changeWorld('通常', { sessionMin: 90, isTrial: true });
  y2.ctx.changeReservationLine('U' + 't'.repeat(32), 'R1', newISO);
  ok('③-8 ★設計92：今日の契約が通常でも、芯が体験を返したら体験の 14:15', y2.log.push.filter((y) => /change_/.test(y.kind)).every((y) => /13:00〜14:15/.test(y.text)), JSON.stringify(y2.log.push));
}

// ================= ④ =================
console.log('=== ④ 前日リマインド ===');
function remWorld(rows, ctypeOf) {
  const pushes = [];
  const sheet = { getLastRow: () => rows.length + 1, getRange: () => ({ getValues: () => rows.map((r) => r.slice()) }) };
  const ctx = { Date, String, Number, isFinite, Math, JSON, Logger: { log() {} }, SETTINGS: SET, LINE_BOOKING: { RESV_SHEET: 'r' },
    Utilities: { formatDate: fmt, sleep: () => {} },
    _lbSheet: () => sheet, _lbParseResvDate: (v) => v, _lbTrainerEnMap: () => ({}),
    _lbBuildHome: () => null, _lbMemberLang: () => 'ja', _lbFmtDateShort: (d) => fmt(d, '', 'MM/dd'),
    _lbSt: (l, k) => '[' + k + ']', _lbStripSama: (s) => s, _lbTrainerNameLang: () => '担当',
    _lbPush: (to, text, kind) => { pushes.push({ to, text, kind }); return true; },
    getTrainerLineId: () => 'U' + 't'.repeat(32), _lbLogReminderStatus: () => {},
    _lbContractTypeOf: ctypeOf };
  vm.createContext(ctx);
  vm.runInContext(SHOWN + pluckFn(LB, 'sendLineReminders'), ctx);
  return { ctx, pushes };
}
{
  const tm = new Date(); tm.setDate(tm.getDate() + 1); tm.setHours(13, 0, 0, 0);
  const tm2 = new Date(tm.getTime() + 2 * 3600000);
  const row = (dt, name) => [dt, name, 'C-' + name, 'U' + 'c'.repeat(32), 'T1', '担当', 'confirmed', '', 'R-' + name, 'line', ''];
  const w = remWorld([row(tm, 'テスト 太郎'), row(tm2, 'テスト 花子')], (n) => (n === 'テスト 花子' ? '体験' : '通常'));
  const r = w.ctx.sendLineReminders();
  const cus = w.pushes.filter((x) => x.kind === 'reminder_customer'), trn = w.pushes.find((x) => x.kind === 'reminder_trainer');
  ok('④-0 2件とも送る', r.sent === 2 && cus.length === 2, JSON.stringify(r));
  ok('④-1 お客様：13:00〜13:55', /13:00〜13:55/.test(cus[0].text), cus[0] && cus[0].text);
  ok('④-2 ★体験の契約のお客様は開始＋75分（15:00〜16:15・設計92）', /15:00〜16:15/.test(cus[1].text), cus[1] && cus[1].text);
  ok('④-3 トレーナーの集約：13:00〜13:55 と 15:00〜16:15', trn && /1\. 13:00〜13:55/.test(trn.text) && /2\. 15:00〜16:15/.test(trn.text), trn && trn.text);
  const e = remWorld([row(tm, 'テスト 太郎')], () => { throw new Error('契約が読めない'); });
  const re = e.ctx.sendLineReminders();
  ok('④-4 ★契約が読めなくてもリマインドは送る（体験でない側＝13:55）', re.sent === 1 && re.rowErrors.length === 0 && /13:00〜13:55/.test(e.pushes[0].text), JSON.stringify(re));
}

// ================= ⑤ =================
console.log('=== ⑤ スタッフグループの体験予約の通知 ===');
{
  const fetched = [];
  const ctx = { Date, String, Number, isFinite, JSON, Logger: { log() {} }, SETTINGS: SET, LINE_CONFIG: { TOKEN: 'x', GROUP_ID: 'G' },
    Utilities: { formatDate: fmt },
    UrlFetchApp: { fetch: (u, o) => { fetched.push(JSON.parse(o.payload)); return { getResponseCode: () => 200, getContentText: () => '' }; } },
    _lbNqOnFail: () => {}, _lbLogNotifyFail: () => {} };
  vm.createContext(ctx);
  vm.runInContext(SHOWN + pluckFn(CODE, 'sendLineReservationNotice') + pluckFn(CODE, 'isMonitor_') + pluckFn(CODE, 'trialShownMinutes_'), ctx);
  const st = new Date(2026, 11, 7, 13), en90 = new Date(st.getTime() + 90 * 60000);
  const send = (p) => { fetched.length = 0; try { ctx.sendLineReservationNotice(Object.assign({ customerName: 'テスト', customerPhone: '090-0000-0000' }, p), { name: '担当' }, st, en90); } catch (e) { /* 結果の記録の部品が無くても文は作られている */ } return fetched.length ? JSON.stringify(fetched[0]) : ''; };
  const txt = send({});
  ok('⑤-1 ★体験は開始＋75分（13:00〜14:15・押さえる90分の終了ではない・設計92）', /13:00〜14:15/.test(txt) && !/14:30/.test(txt), txt.slice(0, 200));
  const mon = send({ utmMedium: 'monitor' });
  ok('⑤-2 モニターは60分（13:00〜14:00・時間割が60分）', /13:00〜14:00/.test(mon) && !/14:15/.test(mon), mon.slice(0, 200));
  const save = SET.TRIAL_SHOWN_MINUTES; SET.TRIAL_SHOWN_MINUTES = undefined;
  const unk = send({});
  SET.TRIAL_SHOWN_MINUTES = save;
  ok('⑤-3 分数が読めなければ今の表示（押さえる終了 14:30）', /13:00〜14:30/.test(unk), unk.slice(0, 200));
}

// ================= ⑥ =================
console.log('=== ⑥ 押さえる時間は変えない ===');
{
  const core = reserveCoreText(LB, pluckFn);   // 設計105 S3：題と説明欄は _lbRsvTitles・_lbRsvDesc
  ok('⑥-1 押さえる終了は長さを決める関数の答え（設計92・off は SESSION_MINUTES／TRIAL_SESSION_MINUTES のまま）', /var end = new Date\(start\.getTime\(\) \+ _sessMins \* 60000\);/.test(core) && /var _sessMins = _len\.min;/.test(core) && /TRIAL_SESSION_MINUTES \|\| SETTINGS\.SESSION_MINUTES, kind: 'trial' \} : \{ min: SETTINGS\.SESSION_MINUTES, kind: 'standard' \}/.test(core));
  ok('⑥-2 カレンダーの予定は start, end（表示の終了ではない）', /calB1\.createEvent\(capTitle, start, end,/.test(core) && /createEvent\(_lbRsvTitles\(custInfo, trainer, typePrefix\)\.tr, start, end,/.test(core) && /tr: _testPfx \+ '✅ '/.test(core));
  ok('⑥-3 _lbShownEndMs は定義＋表示の3か所だけ（確定・変更・リマインド）・体験のスタッフ通知（コード.js）では使わない', (LB.match(/_lbShownEndMs\(/g) || []).length === 4 && (CODE.match(/_lbShownEndMs\(/g) || []).length === 0);
  ok('⑥-4 SESSION_MINUTES は60・TRIAL は90のまま', /SESSION_MINUTES:\s+60,/.test(CODE) && /TRIAL_SESSION_MINUTES: 90,/.test(CODE));
  ok('⑥-5 LIFF の shownEnd は定義＋表示の4か所だけ（送る中身・枠の比較に使わない）', (HTML.match(/shownEnd\(/g) || []).length === 5);
}

// ================= ⑦ LIFF =================
console.log('=== ⑦ LIFF ===');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 12; i++) await tick(); }
const STYLE = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>'));
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.indexOf('<script'));
const S0 = HTML.indexOf('<script>\n') + 9;
let SRC = HTML.slice(S0, HTML.indexOf('</script>', S0));
SRC = SRC.replace('  function api(params){\n', '  function api(params){ return window.__api(params); }\n  function __realApi(params){\n')
         .replace('  function fetchBoot(){\n', '  function fetchBoot(){ return window.__boot(); }\n  function __realBoot(){\n');
const pad = (n) => ('0' + n).slice(-2);
const TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);
const DATE = TODAY.getFullYear() + '/' + pad(TODAY.getMonth() + 1) + '/' + pad(TODAY.getDate());
const ISO = (h, m) => new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate(), h, m).toISOString();
const SLOT = { date: DATE, startTime: '13:00', endTime: '14:00', startISO: ISO(13, 0) };
const HOME = { success: true, verified: true, name: 'テスト 太郎', defaultTrainerId: 'T1', isPair: false, hasNormalRoute: true, home: { type: null } };
function boot(handlers) {
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window; w.sent = [];
  w.Element.prototype.getClientRects = function () { for (let n = this; n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return []; } return [{}]; };
  w.confirm = () => true; w.alert = () => {};
  const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
  try { w.localStorage.setItem('tkw_lang', 'ja'); } catch (e) {}
  const H = Object.assign({
    line_getTrainers: { success: true, trainers: [{ id: 'T1', name: '一郎' }] },
    line_getTrainerSlots: { success: true, slots: [SLOT] },
    line_getBookingOptions: { success: true, pairRemaining: 0, pairPackMax: 0, hasNormalRoute: true },
    line_makeReservationLine: { success: true },
    line_getMyReservations: { success: true, reservations: [], history: [] },
    line_setLang: { success: true },
  }, handlers || {});
  w.__api = (p) => { w.sent.push(JSON.parse(JSON.stringify(p))); const h = H[p.action]; if (h === undefined) return Promise.resolve({ success: true }); const v = typeof h === 'function' ? h(p) : h; return (v && typeof v.then === 'function') ? v : Promise.resolve(JSON.parse(JSON.stringify(v))); };
  w.__boot = () => Promise.resolve(HOME);
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'tok', getAppLanguage: () => 'ja', getLanguage: () => 'ja', closeWindow() {}, isInClient: () => true };
  w.eval(SRC + '\n;window.__g = { state: state, setLang: setLang, chooseStartTime: chooseStartTime };');
  return w;
}
const $ = (w, id) => w.document.getElementById(id);
const cur = (w) => [...w.document.querySelectorAll('.screen')].filter((s) => !s.hidden).map((s) => s.id).join(',');
{
  const w = boot(); await settle();
  $(w, 'homeReserve').click(); await settle();
  if (cur(w) === 's-trainer') { w.document.querySelector('#trainerList .trainer').click(); await settle(); }
  w.document.querySelector('#gridWrap .cell-open').click(); await settle();
  ok('⑦-1 確認画面：13:00〜13:55', cur(w) === 's-confirm' && /13:00〜13:55/.test($(w, 'cfDatetime').textContent), $(w, 'cfDatetime').textContent);
  w.__g.setLang('en'); await settle();
  ok('⑦-2 確認画面は英語でも 13:00〜13:55', /13:00〜13:55/.test($(w, 'cfDatetime').textContent), $(w, 'cfDatetime').textContent);
  w.__g.setLang('ja'); await settle();
  $(w, 'confirmBtn').click(); await settle();
  const mk = w.sent.filter((p) => p.action === 'line_makeReservationLine');
  ok('⑦-3 送る中身は今と同じ（開始の startISO だけ・終了は送らない）', mk.length === 1 && mk[0].startISO === SLOT.startISO && !('endTime' in mk[0]) && !('endISO' in mk[0]), JSON.stringify(mk));
  ok('⑦-4 完了画面：13:00〜13:55', cur(w) === 's-done' && /13:00〜13:55/.test($(w, 'doneDetail').textContent) && !/14:00/.test($(w, 'doneDetail').textContent), $(w, 'doneDetail').textContent);
}
{
  // 15分刻みの日：同じ時間帯に複数の開始時刻 → 選ぶボタン
  const w = boot(); await settle();
  $(w, 'homeReserve').click(); await settle();
  w.__g.chooseStartTime([{ date: DATE, startTime: '13:00', endTime: '14:00', startISO: ISO(13, 0) }, { date: DATE, startTime: '13:15', endTime: '14:15', startISO: ISO(13, 15) }]);
  const btns = [...w.document.querySelectorAll('#startPicker button')].map((b) => b.textContent);
  ok('⑦-5 開始時刻の選択ボタン：13:00〜13:55・13:15〜14:10', btns.join('|') === '13:00〜13:55|13:15〜14:10', btns.join('|'));
}
{
  // 確定の応答が来ず、照合で「入っていた」とき
  const w = boot({
    line_makeReservationLine: () => Promise.reject(new Error('サーバー応答がタイムアウトしました')),
    line_getMyReservations: { success: true, reservations: [{ startISO: SLOT.startISO, trainerId: 'T1', reservationId: 'R1', status: 'confirmed' }], history: [] },
  }); await settle();
  $(w, 'homeReserve').click(); await settle();
  if (cur(w) === 's-trainer') { w.document.querySelector('#trainerList .trainer').click(); await settle(); }
  w.document.querySelector('#gridWrap .cell-open').click(); await settle();
  $(w, 'confirmBtn').click(); await settle(); await settle(); await settle();
  ok('⑦-6 照合で入っていた完了画面も 13:00〜13:55', cur(w) === 's-done' && /13:00〜13:55/.test($(w, 'doneDetail').textContent), cur(w) + ' / ' + $(w, 'doneDetail').textContent);
}

console.log(`booking-shown-end: ${pass} 合格 / ${fail} 不合格`);
if (fail) process.exit(1);
