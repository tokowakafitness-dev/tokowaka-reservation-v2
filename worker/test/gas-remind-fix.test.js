// 設計119 R-9（X1）前日メールの直し：入口（sendReminderMails）から通す検査
//   実行: node worker/test/gas-remind-fix.test.js
//   ★本物の gas/コード.js の関数をそのまま読み込み、シート・カレンダー・Gmail・ロック・プロパティを架空の物に差し替える
//   ★値は架空（個人情報を書かない）
//   R1 取り消した方（B1 の予定が無い）に送らない ／ R2 二重に送らない（2回目の実行・送っている途中の鍵）
//   R3 10分を過ぎた sending は stuck・送る関数の例外は stuck・どちらも送り直さない ／ R4 同じ鍵の2行は dup で送らない
//   R5 実行ログ・オーナーへのメールに氏名・メール・電話が出ない ／ R6 判定できないとき（カレンダー・ロック）は送らない
//   R7 off（既定）は今の経路（予定を見ずに送る）・ログに個人情報を出さない ／ R8 壊して落ちることを確かめる
process.env.TZ = 'Asia/Tokyo';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const CODE0 = readFileSync(join(ROOT, 'gas/コード.js'), 'utf8');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${String(why).slice(0, 400)}`); } }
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
const FNS = ['sendReminderMails', 'reminderMail_', 'isMonitor_', 'monitorCustomerBody_', 'monitorDayFlowText_', 'monitorBringText_', 'placeText_', 'monitorReminderBody_',
  'trialShownMinutes_', 'trialMailMinutes_', 'remindFixOn_', 'remindDate_', 'remindKey_', 'remindLogSheet_', 'remindLogRead_', 'remindLogAppend_', 'remindLock_', 'remindMark_',
  'sendReminderMailsFixed_', 'remindFixReport_', 'remindLogApply_', 'remindLogTail_', 'remindTailGuard_', 'remindLogCur_', 'remindOverflowDays_', 'remindTomorrowJst_', 'remindLogPut_', 'remindMinute_', 'remindEventMap_'];
function build(code) {
  return FNS.map((n) => pluckFn(code, n)).join('\n') + pluckVar(code, 'LB_REMIND_BUILD') + pluckVar(code, 'REMIND_FIX')
    + pluckFn(LB, '_lbNormPhone') + '\nvar MONITOR_HOMEWORK_FROM = new Date(2026, 9, 16);\n';
}

// ---- 架空の世界 ----
const SET = { TIMEZONE: 'Asia/Tokyo', TRIAL_SHOWN_MINUTES: 75, GYM_NAME: 'ジム', GYM_ADDRESS: '住所', GYM_PHONE: '000', LINE_URL: 'https://example.invalid/line', SPREADSHEET_ID: 'SS' };
function fmtJ(d, tz, f) {
  const j = new Date(new Date(d).getTime() + 9 * 3600000), p = (n) => ('0' + n).slice(-2);
  return f.replace('yyyy', j.getUTCFullYear()).replace('MM', p(j.getUTCMonth() + 1)).replace('dd', p(j.getUTCDate())).replace('（E）', '（月）').replace('HH', p(j.getUTCHours())).replace('mm', p(j.getUTCMinutes()));
}
function sheetOf(rows) {
  const sh = {
    rows,
    getDataRange: () => ({ getValues: () => sh.rows.map((r) => r.slice()) }),
    getLastRow: () => sh.rows.length,
    getRange: (r, c, nr, nc) => ({
      getValues: () => { if (sh.onRead) sh.onRead(nr); const o = []; for (let i = 0; i < nr; i++) { const row = sh.rows[r - 1 + i] || []; const x = []; for (let k = 0; k < nc; k++) x.push(row[c - 1 + k] === undefined ? '' : row[c - 1 + k]); o.push(x); } return o; },
      setValues: (v) => { for (let i = 0; i < v.length; i++) { sh.rows[r - 1 + i] = sh.rows[r - 1 + i] || []; for (let k = 0; k < v[i].length; k++) sh.rows[r - 1 + i][c - 1 + k] = v[i][k]; } },
    }),
    appendRow: (a) => { if (sh.failState && a[1] === sh.failState) throw new Error('append'); sh.rows.push(a.slice()); },
  };
  return sh;
}
const T = new Date(); T.setDate(T.getDate() + 1); T.setHours(13, 0, 0, 0);          // 明日 13:00
const T2 = new Date(T.getTime() + 2 * 3600000);                                      // 明日 15:00
const REC = new Date(2026, 11, 1, 10, 0);
const REC2 = new Date(2026, 11, 2, 11, 0);
function resvRow(when, name, mail, tel, rec, medium) { return [when, name, mail, tel, '担当', 'C', '', 'direct', medium || 'none', 'none', rec, '', '', '', '']; }
function world(opt) {
  const o = Object.assign({ on: true }, opt || {});
  const mails = [], logs = [];
  const sheets = { reservations: sheetOf(o.rows), remind_log: o.log ? sheetOf(o.log) : null };
  o.lockReadMax = 0;
  if (sheets.remind_log) sheets.remind_log.onRead = (nr) => { if (o.held) o.lockReadMax = Math.max(o.lockReadMax, nr); };
  if (o.dataThrow) sheets.reservations.getDataRange = () => { throw new Error(o.dataThrow); };
  if (o.failState) { const ins = (n) => { sheets[n] = sheetOf([]); sheets[n].failState = o.failState; return sheets[n]; }; o._ins = ins; }
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (o._ins ? o._ins(n) : (sheets[n] = sheetOf([]))),
  };
  const props = Object.assign({ LB_REMIND_FIX: o.on ? 'on' : null }, o.props || {});
  const ctx = {
    Date: o.DateCls || Date, String, Number, Math, isFinite, isNaN, JSON, Object, RegExp, Error, Array,
    SETTINGS: SET, CALENDAR_IDS: { CAPACITY_B1: 'B1' },
    Logger: { log: (s) => logs.push(String(s)) },
    Utilities: { formatDate: fmtJ },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (o.noLock) return false; o.held = true; return true; }, releaseLock: () => { o.held = false; } }) },
    SpreadsheetApp: { openById: () => ss },
    CalendarApp: { getCalendarById: () => { if (o.calErr) throw new Error('cal'); return { getEvents: (a, b) => { o.calls = (o.calls || 0) + 1; if (o.throwAfter && o.calls > o.throwAfter) throw new Error('cal2'); const list = (o.vanishAfter && o.calls > o.vanishAfter) ? [] : (o.events || []);
      return list.filter((e) => e.start.getTime() >= a.getTime() && e.start.getTime() < b.getTime()).map((e) => ({ getDescription: () => e.desc, getStartTime: () => e.start })); } }; } },
    GmailApp: { sendEmail: (to, subj, body) => { if (o.sendThrow && to !== 'owner@example.invalid') throw new Error('gmail'); mails.push({ to, subj, body }); } },
    _lbAlertEmail: () => 'owner@example.invalid',
  };
  vm.createContext(ctx);
  vm.runInContext(build(o.code || CODE0), ctx);
  return { o, props, ctx, mails, logs, sheets, cust: () => mails.filter((m) => m.to !== 'owner@example.invalid'), owner: () => mails.filter((m) => m.to === 'owner@example.invalid') };
}
const evAt = (d, tel) => ({ start: d, desc: '担当：担当\nTEL：' + tel + '\nEmail：x@example.invalid' });
const PII = ['試験 太郎', '試験 花子', 'a@example.invalid', 'b@example.invalid', '09011112222', '09033334444'];
const hasPii = (s) => PII.some((p) => String(s).indexOf(p) >= 0);
const states = (w) => (w.sheets.remind_log ? w.sheets.remind_log.rows.slice(1).map((r) => r[1]) : []);

function scenarioCancelled(code) {
  //   太郎＝予定あり（送る）・花子＝予定が消えた（送らない）
  const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '090-1111-2222', REC), resvRow(T2, '試験 花子', 'b@example.invalid', '09033334444', REC2)],
    events: [evAt(T, '09011112222')] });
  w.ctx.sendReminderMails();
  return w;
}
function scenarioTwice(code) {
  const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')] });
  w.ctx.sendReminderMails(); w.ctx.sendReminderMails();
  return w;
}
function scenarioStuck(code) {
  const key = fmtJ(T, '', 'yyyy-MM-dd HH:mm') + '|' + fmtJ(REC, '', 'yyyy-MM-dd HH:mm');
  const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')],
    log: [['key', 'state', 'at', 'why', 'by'], [key, 'sending', Date.now() - 11 * 60000, '', 'auto']] });
  w.ctx.sendReminderMails();
  return w;
}

// ================= R1 取り消した方に送らない =================
console.log('=== R1 取り消した方に送らない ===');
{
  const w = scenarioCancelled();
  const c = w.cust();
  ok('R1-1 予定のある方にだけ送る（電話の表記ゆれ「-」は同じとみなす）', c.length === 1 && c[0].to === 'a@example.invalid', JSON.stringify(c.map((m) => m.to)));
  ok('R1-2 送った本文は今の文面（所要時間：75分）', c[0] && /所要時間：75分/.test(c[0].body));
  ok('R1-3 予定の無い方は skipped(no_event)・送った方は sending→sent', JSON.stringify(states(w).slice().sort()) === JSON.stringify(['sending', 'sent', 'skipped'].sort()), JSON.stringify(w.sheets.remind_log.rows));
  const ow = w.owner();
  ok('R1-4 オーナーへ件数のメールが1通（送った 1・送らない 1・予定なし 1）', ow.length === 1 && /送った 1・送らない 1/.test(ow[0].subj) && /予定なし 1/.test(ow[0].body), ow[0] && ow[0].subj + ' ' + ow[0].body);
  const w2 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T2, '09011112222')] });
  w2.ctx.sendReminderMails();
  ok('R1-5 同じ電話でも時刻が違う予定では送らない', w2.cust().length === 0);
  const w3 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '', REC)], events: [evAt(T, '09011112222')] });
  w3.ctx.sendReminderMails();
  ok('R1-6 台帳に電話が無ければ送らず数える（電話なし 1）', w3.cust().length === 0 && /電話なし 1/.test(w3.owner()[0].body));
}

// ================= R2 二重に送らない =================
console.log('=== R2 二重に送らない ===');
{
  const w = scenarioTwice();
  ok('R2-1 同じ日に2回走らせても1通', w.cust().length === 1, String(w.cust().length));
  ok('R2-2 2回目は送り済みとして数える', /送り済み 1/.test(w.owner()[1].body), w.owner()[1] && w.owner()[1].body);
  const key = fmtJ(T, '', 'yyyy-MM-dd HH:mm') + '|' + fmtJ(REC, '', 'yyyy-MM-dd HH:mm');
  const w2 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')],
    log: [['key', 'state', 'at', 'why', 'by'], [key, 'sending', Date.now() - 60000, '', 'auto']] });
  w2.ctx.sendReminderMails();
  ok('R2-3 ほかの実行が送っている途中（1分前の sending）の鍵には送らない', w2.cust().length === 0 && states(w2).indexOf('stuck') < 0);
  const w3 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')],
    log: [['key', 'state', 'at', 'why', 'by'], [key, 'skipped', Date.now() - 60000, 'no_event', 'auto']] });
  w3.ctx.sendReminderMails();
  ok('R2-4 skipped は止めない（予定が戻れば送る）', w3.cust().length === 1);
}

// ================= R3 stuck =================
console.log('=== R3 stuck ===');
{
  const w = scenarioStuck();
  ok('R3-1 10分を過ぎた sending は stuck（1行）・送り直さない', w.cust().length === 0 && states(w).filter((s) => s === 'stuck').length === 1, JSON.stringify(states(w)));
  ok('R3-2 オーナーへ「前の回の残り（stuck） 1」・件名に要確認', /前の回の残り（stuck） 1/.test(w.owner()[0].body) && /要確認/.test(w.owner()[0].subj));
  w.ctx.sendReminderMails();
  ok('R3-3 もう一度走らせても stuck を二度足さない', states(w).filter((s) => s === 'stuck').length === 1, JSON.stringify(states(w)));
  const w2 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], sendThrow: true });
  w2.ctx.sendReminderMails();
  ok('R3-4 送る関数が例外 → stuck（send_error）', JSON.stringify(states(w2)) === JSON.stringify(['sending', 'stuck']) && w2.sheets.remind_log.rows[2][3] === 'send_error', JSON.stringify(w2.sheets.remind_log.rows));
  const before = w2.mails.length;
  const w2b = world({ rows: w2.sheets.reservations.rows, events: [evAt(T, '09011112222')], log: w2.sheets.remind_log.rows });
  w2b.ctx.sendReminderMails();
  ok('R3-5 例外の後に走らせても送り直さない', w2b.cust().length === 0 && before >= 0);
  const w3 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], failState: 'sent' });
  w3.ctx.sendReminderMails();
  ok('R3-6 sent を記録できない → sending のまま・「記録できない 1」をオーナーへ', w3.cust().length === 1 && JSON.stringify(states(w3)) === JSON.stringify(['sending']) && /記録できない 1/.test(w3.owner()[0].body), JSON.stringify(states(w3)));
  w3.sheets.remind_log.failState = null;
  const w3b = world({ rows: w3.sheets.reservations.rows, events: [evAt(T, '09011112222')], log: w3.sheets.remind_log.rows.map((r, i) => (i === 1 ? [r[0], r[1], Date.now() - 11 * 60000, r[3], r[4]] : r)) });
  w3b.ctx.sendReminderMails();
  ok('R3-7 その sending が10分を過ぎた次の回 → stuck・送り直さない', w3b.cust().length === 0 && states(w3b).indexOf('stuck') >= 0, JSON.stringify(states(w3b)));
}

// ================= R4 dup =================
console.log('=== R4 同じ鍵 ===');
{
  const w = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC), resvRow(T, '試験 花子', 'b@example.invalid', '09033334444', REC)],
    events: [evAt(T, '09011112222'), evAt(T, '09033334444')] });
  w.ctx.sendReminderMails();
  ok('R4-1 同じ鍵（予約日時｜記録日時）の2行はどちらにも送らない', w.cust().length === 0);
  ok('R4-2 dup を1行だけ追記・オーナーへ「同じ鍵 2」', states(w).filter((s) => s === 'dup').length === 1 && /同じ鍵 2/.test(w.owner()[0].body) && /要確認/.test(w.owner()[0].subj));
}

// ================= R5 個人情報 =================
console.log('=== R5 個人情報 ===');
{
  const all = [scenarioCancelled(), scenarioTwice(), scenarioStuck()];
  ok('R5-1 実行ログに氏名・メール・電話が出ない', all.every((w) => w.logs.every((l) => !hasPii(l))), all.map((w) => w.logs.join(' / ')).join(' || '));
  ok('R5-2 オーナーへのメールに氏名・メール・電話が出ない', all.every((w) => w.owner().every((m) => !hasPii(m.subj) && !hasPii(m.body))));
  ok('R5-3 remind_log に氏名・メール・電話が出ない', all.every((w) => w.sheets.remind_log.rows.every((r) => !hasPii(r.join('|')))));
}

// ================= R6 判定できないとき =================
console.log('=== R6 判定できないとき ===');
{
  const w = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], calErr: true });
  w.ctx.sendReminderMails();
  ok('R6-1 カレンダーが読めない → 送らない・オーナーへ理由 calendar', w.cust().length === 0 && /止まった理由 calendar/.test(w.owner()[0].body));
  const w2 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], noLock: true });
  w2.ctx.sendReminderMails();
  ok('R6-2 ロックが取れない → 送らない・オーナーへ理由 lock', w2.cust().length === 0 && /止まった理由 lock/.test(w2.owner()[0].body));
  const w3 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], log: [['違う見出し']] });
  w3.ctx.sendReminderMails();
  ok('R6-3 remind_log の見出しが違う → 送らない', w3.cust().length === 0 && /止まった理由 exception/.test(w3.owner()[0].body));
  const w4 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', '')], events: [evAt(T, '09011112222')] });
  w4.ctx.sendReminderMails();
  ok('R6-4 記録日時が読めない → 鍵が作れず送らない（日時が読めない 1）', w4.cust().length === 0 && /日時が読めない 1/.test(w4.owner()[0].body));
  const w5 = world({ rows: [['h'], resvRow(new Date(T.getTime() + 86400000), '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [] });
  w5.ctx.sendReminderMails();
  ok('R6-5 明日の候補が無い日もオーナーへ件数のメール（候補 0）', w5.owner().length === 1 && /候補 0/.test(w5.owner()[0].body));
}

// ================= R7 off（既定）は今の経路 =================
console.log('=== R7 off ===');
{
  const w = world({ on: false, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC), resvRow(T2, '試験 花子', 'b@example.invalid', '09033334444', REC2)], events: [] });
  w.ctx.sendReminderMails();
  ok('R7-1 off は今の経路（予定を見ずに2通・remind_log を作らない・オーナーへのメールなし）', w.cust().length === 2 && !w.sheets.remind_log && w.owner().length === 0);
  ok('R7-2 off でも実行ログに氏名・メールを出さない（件数だけ）', w.logs.every((l) => !hasPii(l)) && w.logs.some((l) => /送信完了: 2件/.test(l)), w.logs.join(' / '));
  const w2 = world({ on: false, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)] });
  w2.ctx.PropertiesService.getScriptProperties = () => { throw new Error('prop'); };
  w2.ctx.sendReminderMails();
  ok('R7-3 スイッチが読めなければ off（今の経路）', w2.cust().length === 1);
  ok('R7-4 新しい経路の文面は今の経路と1文字も違わない', (() => {
    const a = world({ on: false, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC, 'monitor')] }); a.ctx.sendReminderMails();
    const b = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC, 'monitor')], events: [evAt(T, '09011112222')] }); b.ctx.sendReminderMails();
    const x = a.cust()[0], y = b.cust()[0];
    return x && y && x.subj === y.subj && x.body === y.body;
  })());
}

// ================= R8 壊して落ちることを確かめる =================
console.log('=== R8 壊すと落ちる ===');
{
  const brk = (from, to) => { if (CODE0.indexOf(from) < 0) throw new Error('壊す場所が見つからない: ' + from); return CODE0.replace(from, to); };
  const b1 = brk("if (!ev[evKey]) {", "if (false) {").replace('if (!still) {', 'if (false) {');   // 直前の確かめ（G2）も外す＝予定の確かめが全く無い形
  ok('R8-1 予定の確かめを外す → 取り消した方に送ってしまう（R1 が落ちる）', scenarioCancelled(b1).cust().length === 2);
  const b2 = brk('if (cur && REMIND_FIX.BLOCK[cur.state]) st.already++;', 'if (false) st.already++;');
  ok('R8-2 送り済みの確かめを外す → 2通になる（R2 が落ちる）', scenarioTwice(b2).cust().length === 2);
  const b3 = brk("remindLogPut_(log, L, olds[q], 'stuck', 'sending_timeout'); st.stuckSwept++;", 'st.stuckSwept += 0;');
  ok('R8-3 stuck にする行を外す → stuck が足されない（R3 が落ちる）', states(scenarioStuck(b3)).indexOf('stuck') < 0);
  const b4 = brk("      var mp = reminderMail_(row, reservedDate);\n", "      var mp = reminderMail_(row, reservedDate);\n      Logger.log('送信: ' + mp.to);\n");
  const w4 = world({ on: false, code: b4, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)] }); w4.ctx.sendReminderMails();
  ok('R8-4 ログにメールアドレスを出す形に戻す → R7-2 の判定が個人情報を見つける', w4.logs.some((l) => hasPii(l)));
  const b5 = brk('if (keyN[x.key] > 1) {', 'if (false) {');
  const w5 = world({ code: b5, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC), resvRow(T, '試験 花子', 'b@example.invalid', '09033334444', REC)],
    events: [evAt(T, '09011112222'), evAt(T, '09033334444')] }); w5.ctx.sendReminderMails();
  ok('R8-5 dup の確かめを外す → 同じ鍵の片方に送ってしまう（R4 が落ちる）', w5.cust().length >= 1);
}

// ================= G 関門②の指摘 =================
console.log('=== G1 時刻は JST の分で比べる ===');
function scenarioMinute(code, sheetWhen, evStart) {
  const w = world({ code, rows: [['h'], resvRow(sheetWhen, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(evStart, '09011112222')] });
  w.ctx.sendReminderMails();
  return w;
}
{
  const sec = new Date(T.getTime() + 30000);                  // 台帳が 13:00:30（秒の端数）
  ok('G1-1 台帳の予約日時に秒の端数がある（日付型）→ 送る', scenarioMinute(undefined, sec, T).cust().length === 1);
  const p2 = (n) => ('0' + n).slice(-2), str = T.getFullYear() + '/' + p2(T.getMonth() + 1) + '/' + p2(T.getDate()) + ' 13:00';
  ok('G1-2 台帳の予約日時が文字列（yyyy/MM/dd HH:mm）→ 送る', scenarioMinute(undefined, str, T).cust().length === 1);
  ok('G1-3 予定の開始に秒の端数がある → 送る', scenarioMinute(undefined, T, new Date(T.getTime() + 45000)).cust().length === 1);
  ok('G1-4 分が違えば送らない（13:01 の予定）', scenarioMinute(undefined, T, new Date(T.getTime() + 60000)).cust().length === 0);
  const bk = CODE0.replace("var evKey = remindMinute_(x.d) + '|' + ph;", "var evKey = x.d.getTime() + '|' + ph;").replace("if (ph0) ev[remindMinute_(evs[j].getStartTime()) + '|' + ph0] = 1;", "if (ph0) ev[evs[j].getStartTime().getTime() + '|' + ph0] = 1;");
  ok('G1-5 壊す：ミリ秒の一致に戻すと秒の端数で送らなくなる（G1-1 が落ちる）', bk !== CODE0 && scenarioMinute(bk, sec, T).cust().length === 0);
}
console.log('=== G2 送る直前に予定をもう一度 ===');
{
  const mk = (code) => { const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], vanishAfter: 1 }); w.ctx.sendReminderMails(); return w; };
  const w = mk();
  ok('G2-1 最初の確かめの後に予定が消えた → 送らない・skipped(gone_before_send)', w.cust().length === 0 && w.sheets.remind_log.rows.some((r) => r[1] === 'skipped' && r[3] === 'gone_before_send'), JSON.stringify(states(w)));
  ok('G2-2 オーナーへ「送る直前に予定なし 1」', /送る直前に予定なし 1/.test(w.owner()[0].body));
  const bk = CODE0.replace('if (!still) {', 'if (false) {');
  ok('G2-3 壊す：直前の確かめを外すと送ってしまう', bk !== CODE0 && mk(bk).cust().length === 1);
}
console.log('=== G3 remind_log の範囲が足りない ===');
{
  const mk = (code) => {
    const lg = [['key', 'state', 'at', 'why', 'by']];
    for (let i = 0; i < 3005; i++) lg.push(['k' + i, 'sent', Date.now() - 3600000, '', 'auto']);
    const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], log: lg });
    w.ctx.sendReminderMails(); return w;
  };
  const w = mk();
  ok('G3-1 末尾3000行がみな9日以内で、その前にも行がある → 送らずに止まる（log_overflow）', w.cust().length === 0 && /止まった理由 log_overflow/.test(w.owner()[0].body) && /要確認/.test(w.owner()[0].subj));
  const lg2 = [['key', 'state', 'at', 'why', 'by']];
  for (let i = 0; i < 3005; i++) lg2.push(['k' + i, 'sent', Date.now() - (i < 10 ? 20 : 0) * 86400000 - 3600000, '', 'auto']);
  const w2 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], log: lg2 });
  w2.ctx.sendReminderMails();
  ok('G3-2 3000行を超えても、読んだ範囲のいちばん古い行が9日より前なら送る', w2.cust().length === 1, w2.owner()[0] && w2.owner()[0].body);
  const bk = CODE0.replace('if (L.overflow) {', 'if (false) {');
  ok('G3-3 壊す：範囲の確かめを外すと送ってしまう', bk !== CODE0 && mk(bk).cust().length === 1);
}
console.log('=== G4 ロックの中は増えた行だけ読む ===');
{
  const mk = (code) => {
    const lg = [['key', 'state', 'at', 'why', 'by']];
    for (let i = 0; i < 2000; i++) lg.push(['k' + i, 'sent', Date.now() - 3600000, '', 'auto']);
    const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC), resvRow(T2, '試験 花子', 'b@example.invalid', '09033334444', REC2)],
      events: [evAt(T, '09011112222'), evAt(T2, '09033334444')], log: lg });
    w.ctx.sendReminderMails(); return w;
  };
  const w = mk();
  ok('G4-1 2000行の remind_log で、ロックの中の読みは末尾200行まで', w.cust().length === 2 && w.o.lockReadMax <= 200, String(w.o.lockReadMax));
  const bk = CODE0.replace('var n = Math.min(last - 1, size || REMIND_FIX.TAIL);', 'var n = last - 1;');
  ok('G4-2 壊す：ロックの中で全部を読む形にすると落ちる', bk !== CODE0 && mk(bk).o.lockReadMax > 1000);
  //   ほかの実行が回の途中で sending を足した鍵は、増えた行の読みで見える（二重に送らない）
  const key = fmtJ(T, '', 'yyyy-MM-dd HH:mm') + '|' + fmtJ(REC, '', 'yyyy-MM-dd HH:mm');
  const w3 = world({ rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], log: [['key', 'state', 'at', 'why', 'by']] });
  const realLock = w3.ctx.LockService.getScriptLock;
  let n = 0;
  w3.ctx.LockService.getScriptLock = () => { const l = realLock(); const t = l.tryLock; l.tryLock = (ms) => { n++; if (n === 2) w3.sheets.remind_log.rows.push([key, 'sending', Date.now(), '', 'auto']); return t(ms); }; return l; };
  w3.ctx.sendReminderMails();
  ok('G4-3 回の途中でほかの実行が同じ鍵を sending にした → 送らない（送り済み 1）', w3.cust().length === 0 && /送り済み 1/.test(w3.owner()[0].body), w3.owner()[0] && w3.owner()[0].body);
}
console.log('=== G6 行が消された後の追記を見落とさない ===');
{
  const key = fmtJ(T, '', 'yyyy-MM-dd HH:mm') + '|' + fmtJ(REC, '', 'yyyy-MM-dd HH:mm');
  const mk = (code) => {
    const lg = [['key', 'state', 'at', 'why', 'by']];
    for (let i = 0; i < 5; i++) lg.push(['k' + i, 'sent', Date.now() - 3600000, '', 'auto']);
    const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], log: lg });
    const realLock = w.ctx.LockService.getScriptLock;
    let n = 0;
    //   2回目のロックの直前に：人が途中の行を1つ消し（行番号が詰まる）、ほかの実行が同じ鍵を sending にした（行数は前と同じ）
    w.ctx.LockService.getScriptLock = () => { const l = realLock(); const t = l.tryLock; l.tryLock = (ms) => { n++; if (n === 2) { w.sheets.remind_log.rows.splice(2, 1); w.sheets.remind_log.rows.push([key, 'sending', Date.now(), '', 'auto']); } return t(ms); }; return l; };
    w.ctx.sendReminderMails();
    return w;
  };
  const w = mk();
  ok('G6-1 途中の行が消され、その後に同じ鍵の sending が足された → 送らない（送り済み 1）', w.cust().length === 0 && /送り済み 1/.test(w.owner()[0].body), w.owner()[0] && w.owner()[0].body);
  const bk = CODE0.replace('cur = tl ? remindLogCur_(tl, L, x.key) : null;', 'cur = tl ? remindLogCur_({}, L, x.key) : null;');
  ok('G6-2 壊す：末尾の読みを外す（回の最初の読みだけ）と送ってしまう', bk !== CODE0 && mk(bk).cust().length === 1);
}
console.log('=== G9 ほかの実行の記録が末尾から押し出される ===');
{
  const key = fmtJ(T, '', 'yyyy-MM-dd HH:mm') + '|' + fmtJ(REC, '', 'yyyy-MM-dd HH:mm');
  //   at＝何回目のロックの直前に足すか・n＝同じ鍵の sending の後に足す行の数
  const mk = (code, at, n) => {
    const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], log: [['key', 'state', 'at', 'why', 'by']] });
    const realLock = w.ctx.LockService.getScriptLock;
    let k = 0;
    w.ctx.LockService.getScriptLock = () => { const l = realLock(); const t = l.tryLock; l.tryLock = (ms) => { k++; if (k === at) { const r = w.sheets.remind_log.rows; r.push([key, 'sent', Date.now(), '', 'auto']); for (let i = 0; i < n; i++) r.push(['z' + i, 'sent', Date.now(), '', 'auto']); } return t(ms); }; return l; };
    w.ctx.sendReminderMails();
    return w;
  };
  const w = mk(undefined, 2, 200);
  ok('G9-1 ほかの実行が同じ鍵を sent にした後に200行（合わせて201行）→ 送らずに止まる（log_overflow）', w.cust().length === 0 && /止まった理由 log_overflow/.test(w.owner()[0].body) && /記録の押し出しで止めた 1/.test(w.owner()[0].body), w.owner()[0] && w.owner()[0].body);
  const w2 = mk(undefined, 2, 199);
  ok('G9-2 合わせて200行（末尾の読みに入る）→ 送り済みとして送らない・止めない', w2.cust().length === 0 && /送り済み 1/.test(w2.owner()[0].body) && !/止まった理由/.test(w2.owner()[0].body), w2.owner()[0] && w2.owner()[0].body);
  const w3 = mk(undefined, 1, 200);
  ok('G9-3 stuck の見回りのロックの前に201行 → その回は止まる', w3.cust().length === 0 && /止まった理由 log_overflow/.test(w3.owner()[0].body));
  const bk = CODE0.replace('  if (added - (st0.own || 0) > REMIND_FIX.TAIL) return null;', '');
  const w4 = bk !== CODE0 ? mk(bk, 2, 200) : null;
  //   改訂（4周目）：ロックの中は増えた行を全部読むので、見張りを外しても二度は送らない。見張りの役目は「ロックの中で読む行を 200＋自分の分 に抑え、超えたら止めて知らせる」こと
  ok('G9-4 壊す：見張りを外すと止まらない（log_overflow が出ない）＝G9-1 が落ちる', !!w4 && !/止まった理由 log_overflow/.test(w4.owner()[0].body) && w4.o.lockReadMax > 200, w4 && String(w4.o.lockReadMax));
}
console.log('=== G10 自分の追記では止まらない ===');
{
  const N = 110;   // 1件で sending と sent の2行＝自分の追記は約220行
  const mk = (code, otherAt) => {
    const rows = [['h']], events = [];
    for (let i = 0; i < N; i++) {
      const st = new Date(T.getTime() - 12 * 3600000 + i * 60000), tel = '090' + String(10000000 + i);
      rows.push(resvRow(st, '試験 ' + i, 'u' + i + '@example.invalid', tel, new Date(REC.getTime() + i * 60000)));
      events.push(evAt(st, tel));
    }
    const w = world({ code, rows, events, log: [['key', 'state', 'at', 'why', 'by']] });
    if (otherAt) {
      const lastKey = fmtJ(rows[N][0], '', 'yyyy-MM-dd HH:mm') + '|' + fmtJ(rows[N][10], '', 'yyyy-MM-dd HH:mm');
      const realLock = w.ctx.LockService.getScriptLock;
      let k = 0;
      w.ctx.LockService.getScriptLock = () => { const l = realLock(); const t = l.tryLock; l.tryLock = (ms) => { k++; if (k === otherAt) w.sheets.remind_log.rows.push([lastKey, 'sending', Date.now(), '', 'auto']); return t(ms); }; return l; };
    }
    w.ctx.sendReminderMails();
    return w;
  };
  const w = mk();
  ok('G10-1 候補 110 件（自分の追記が200行を超える）→ 全員に送る・止まらない', w.cust().length === N && !/止まった理由/.test(w.owner()[0].body), w.owner()[0] && w.owner()[0].body.slice(0, 200));
  const bk = CODE0.replace('  if (added - (st0.own || 0) > REMIND_FIX.TAIL) return null;', '  if (added > REMIND_FIX.TAIL) return null;');
  ok('G10-2 壊す：自分の追記を引かない形に戻すと後半に届かない', bk !== CODE0 && mk(bk).cust().length < N);
  const w3 = mk(undefined, 2);
  ok('G10-3 ほかの実行が最後の方の鍵を sending にし、その後に自分が200行超を足した → 最後の方には送らない（送り済み 1）', w3.cust().length === N - 1 && /送り済み 1/.test(w3.owner()[0].body), w3.cust().length + ' ' + (w3.owner()[0] && w3.owner()[0].body.slice(0, 160)));
  const bk2 = CODE0.replace('  return remindLogTail_(sh, Math.max(REMIND_FIX.TAIL, added));', '  return remindLogTail_(sh, REMIND_FIX.TAIL);');
  ok('G10-4 壊す：末尾の読みを200行に固定すると、自分の追記に押し出されて二度送ってしまう', bk2 !== CODE0 && mk(bk2, 2).cust().length === N);
}
console.log('=== G11 止まり続けている日数 ===');
{
  const J0 = fmtJ(new Date(), '', 'yyyy-MM-dd'), t = J0.split('-');
  const yd = new Date(Date.UTC(+t[0], +t[1] - 1, +t[2] - 1)), Y = yd.getUTCFullYear() + '-' + ('0' + (yd.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + yd.getUTCDate()).slice(-2);
  const fullLog = () => { const lg = [['key', 'state', 'at', 'why', 'by']]; for (let i = 0; i < 3005; i++) lg.push(['k' + i, 'sent', Date.now() - 3600000, '', 'auto']); return lg; };
  const mk = (code, props, log) => { const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], log: log || fullLog(), props }); w.ctx.sendReminderMails(); return w; };
  const w = mk(undefined, { LB_REMIND_OVERFLOW: JSON.stringify({ last: Y, n: 2 }) });
  ok('G11-1 昨日まで2日続けて止まっていた → 今日は「3 日連続」・件名にも出る', /止まり続けている（3 日連続）/.test(w.owner()[0].body) && /3日連続で止まっています/.test(w.owner()[0].subj), w.owner()[0] && w.owner()[0].subj);
  const w1 = mk(undefined, {});
  ok('G11-2 初めて止まった日は「1 日連続」', /止まり続けている（1 日連続）/.test(w1.owner()[0].body));
  const w2 = mk(undefined, { LB_REMIND_OVERFLOW: JSON.stringify({ last: J0, n: 3 }) });
  ok('G11-3 同じ日にもう一度止まっても日数は増えない（3）', /止まり続けている（3 日連続）/.test(w2.owner()[0].body));
  const w4 = mk(undefined, { LB_REMIND_OVERFLOW: JSON.stringify({ last: '2000-01-01', n: 9 }) });
  ok('G11-4 前に止まった日が昨日でない → 1 から数え直す', /止まり続けている（1 日連続）/.test(w4.owner()[0].body));
  const w5 = mk(undefined, { LB_REMIND_OVERFLOW: JSON.stringify({ last: Y, n: 2 }) }, [['key', 'state', 'at', 'why', 'by']]);
  ok('G11-5 止まらずに終えた日は数えを消す・メールに出さない', w5.cust().length === 1 && !w5.props.LB_REMIND_OVERFLOW && !/止まり続けている/.test(w5.owner()[0].body));
  const bk = CODE0.replace("    var n = (o && o.last === today) ? Number(o.n) || 1 : (o && o.last === yest) ? (Number(o.n) || 0) + 1 : 1;", '    var n = 1;');
  ok('G11-6 壊す：日数を数えない形にすると G11-1 が落ちる', bk !== CODE0 && !/3 日連続/.test(mk(bk, { LB_REMIND_OVERFLOW: JSON.stringify({ last: Y, n: 2 }) }).owner()[0].body));
}
console.log('=== G7 送る直前にカレンダーが読めない ===');
{
  const mk = (code) => { const w = world({ code, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)], events: [evAt(T, '09011112222')], throwAfter: 1 }); w.ctx.sendReminderMails(); return w; };
  const w = mk();
  const b = w.owner()[0] ? w.owner()[0].body : '';
  ok('G7-1 送らない・skipped(calendar_recheck_error)', w.cust().length === 0 && w.sheets.remind_log.rows.some((r) => r[1] === 'skipped' && r[3] === 'calendar_recheck_error'));
  ok('G7-2 オーナーへ分けて出す（読めない 1・予定なし 0・要確認）', /送る直前にカレンダーが読めない（calendar_recheck_error） 1/.test(b) && /送る直前に予定なし 0/.test(b) && /要確認/.test(w.owner()[0].subj), b);
  const bk = CODE0.replace('if (recheckErr) {', 'if (false) {');
  const b2 = bk !== CODE0 ? (mk(bk).owner()[0] || {}).body || '' : '';
  ok('G7-3 壊す：分ける行を外すと「予定なし」に混ざる', /送る直前に予定なし 1/.test(b2), b2);
}
console.log('=== G8 明日の境は JST を明示 ===');
{
  //   スクリプトのタイムゾーンが UTC の場合を作る（Date の「その土地の時刻」の関数を UTC で答える）
  const mkDate = (nowMs) => {
    class UD extends Date {
      constructor(...a) { if (a.length) super(...a); else super(nowMs); }
      static now() { return nowMs; }
      setHours(h, m, s2, ms) { return this.setUTCHours(h, m, s2, ms); }
      getHours() { return this.getUTCHours(); }
      setDate(d) { return this.setUTCDate(d); }
      getDate() { return this.getUTCDate(); }
      getMonth() { return this.getUTCMonth(); }
      getFullYear() { return this.getUTCFullYear(); }
      getDay() { return this.getUTCDay(); }
    }
    return UD;
  };
  const J = (y, mo, d, h, mi, s2) => new Date(Date.UTC(y, mo - 1, d, h - 9, mi, s2 || 0));   // JST の時刻
  const A = J(2027, 1, 11, 0, 0), Bx = J(2027, 1, 10, 23, 59), C = J(2027, 1, 12, 0, 0), Dd = J(2027, 1, 11, 23, 59);
  const rows = [['h'], resvRow(A, '試験 太郎', 'a@example.invalid', '09011112222', REC), resvRow(Bx, '試験 花子', 'b@example.invalid', '09033334444', REC),
    resvRow(C, '試験 次郎', 'c@example.invalid', '09055556666', REC), resvRow(Dd, '試験 三郎', 'd@example.invalid', '09077778888', REC)];
  const events = [evAt(A, '09011112222'), evAt(Bx, '09033334444'), evAt(C, '09055556666'), evAt(Dd, '09077778888')];
  const run = (code, nowMs) => { const w = world({ code, rows: rows.map((r) => r.slice()), events, DateCls: mkDate(nowMs) }); w.ctx.sendReminderMails(); return w.cust().map((m) => m.to).sort().join(','); };
  const n1 = J(2027, 1, 10, 23, 59, 59).getTime(), n2 = J(2027, 1, 11, 0, 0, 0).getTime();
  ok('G8-1 今が JST 1/10 23:59:59 → 明日＝1/11 の 00:00 と 23:59 だけ（1/10 23:59・1/12 00:00 は送らない）', run(undefined, n1) === 'a@example.invalid,d@example.invalid', run(undefined, n1));
  ok('G8-2 今が JST 1/11 00:00:00 → 明日＝1/12 の 00:00 だけ', run(undefined, n2) === 'c@example.invalid', run(undefined, n2));
  const bk = CODE0.replace("    var tb = remindTomorrowJst_(Date.now());\n    var tomorrowStart = tb.start, tomorrowEnd = tb.end;",
    "    var tomorrow = new Date();\n    tomorrow.setDate(tomorrow.getDate() + 1);\n    var tomorrowStart = new Date(tomorrow); tomorrowStart.setHours(0,0,0,0);\n    var tomorrowEnd   = new Date(tomorrow); tomorrowEnd.setHours(23,59,59,999);");
  ok('G8-3 壊す：setHours（スクリプトのタイムゾーン）に戻すと境がずれて落ちる', bk !== CODE0 && run(bk, n1) !== 'a@example.invalid,d@example.invalid', run(bk, n1));
}
console.log('=== G5 例外のログは理由の鍵だけ ===');
{
  const off = world({ on: false, rows: [['h']], dataThrow: '宛先 a@example.invalid が不正' });
  off.ctx.sendReminderMails();
  ok('G5-1 off の経路の例外：ログに例外の文（宛先）を出さない・理由の鍵は出す', off.logs.every((l) => !hasPii(l)) && off.logs.some((l) => /リマインドメールエラー（理由の鍵）: Error/.test(l)), off.logs.join(' / '));
  const on = world({ rows: [['h']], dataThrow: '宛先 a@example.invalid が不正' });
  on.ctx.sendReminderMails();
  ok('G5-2 新しい経路の例外：ログとオーナーへのメールに例外の文を出さない', on.logs.every((l) => !hasPii(l)) && on.owner().every((m) => !hasPii(m.body)) && /exception:Error/.test(on.owner()[0].body));
  const bk = CODE0.replace("Logger.log('リマインドメールエラー（理由の鍵）: ' + String((e && e.name) || 'Error'));", "Logger.log('リマインドメールエラー: ' + e.message);");
  const off2 = world({ on: false, code: bk, rows: [['h']], dataThrow: '宛先 a@example.invalid が不正' }); off2.ctx.sendReminderMails();
  ok('G5-3 壊す：e.message に戻すと個人情報を見つける', bk !== CODE0 && off2.logs.some((l) => hasPii(l)));
}

console.log(`\n${fail ? '❌' : '✅'} 設計119 R-9 X1 前日メールの直し: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
