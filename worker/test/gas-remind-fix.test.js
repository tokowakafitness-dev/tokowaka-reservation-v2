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
  'sendReminderMailsFixed_', 'remindFixReport_'];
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
      getValues: () => { const o = []; for (let i = 0; i < nr; i++) { const row = sh.rows[r - 1 + i] || []; const x = []; for (let k = 0; k < nc; k++) x.push(row[c - 1 + k] === undefined ? '' : row[c - 1 + k]); o.push(x); } return o; },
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
  if (o.failState) { const ins = (n) => { sheets[n] = sheetOf([]); sheets[n].failState = o.failState; return sheets[n]; }; o._ins = ins; }
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (o._ins ? o._ins(n) : (sheets[n] = sheetOf([]))),
  };
  const props = { LB_REMIND_FIX: o.on ? 'on' : null };
  const ctx = {
    Date, String, Number, Math, isFinite, isNaN, JSON, Object, RegExp, Error, Array,
    SETTINGS: SET, CALENDAR_IDS: { CAPACITY_B1: 'B1' },
    Logger: { log: (s) => logs.push(String(s)) },
    Utilities: { formatDate: fmtJ },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !o.noLock, releaseLock: () => {} }) },
    SpreadsheetApp: { openById: () => ss },
    CalendarApp: { getCalendarById: () => { if (o.calErr) throw new Error('cal'); return { getEvents: () => (o.events || []).map((e) => ({ getDescription: () => e.desc, getStartTime: () => e.start })) }; } },
    GmailApp: { sendEmail: (to, subj, body) => { if (o.sendThrow && to !== 'owner@example.invalid') throw new Error('gmail'); mails.push({ to, subj, body }); } },
    _lbAlertEmail: () => 'owner@example.invalid',
  };
  vm.createContext(ctx);
  vm.runInContext(build(o.code || CODE0), ctx);
  return { ctx, mails, logs, sheets, cust: () => mails.filter((m) => m.to !== 'owner@example.invalid'), owner: () => mails.filter((m) => m.to === 'owner@example.invalid') };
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
  const b1 = brk("if (!ev[x.d.getTime() + '|' + ph]) {", "if (false) {");
  ok('R8-1 予定の確かめを外す → 取り消した方に送ってしまう（R1 が落ちる）', scenarioCancelled(b1).cust().length === 2);
  const b2 = brk('if (cur && REMIND_FIX.BLOCK[cur.state]) st.already++;', 'if (false) st.already++;');
  ok('R8-2 送り済みの確かめを外す → 2通になる（R2 が落ちる）', scenarioTwice(b2).cust().length === 2);
  const b3 = brk("remindLogAppend_(log, k0, 'stuck', 'sending_timeout'); st.stuckSwept++;", 'st.stuckSwept += 0;');
  ok('R8-3 stuck にする行を外す → stuck が足されない（R3 が落ちる）', states(scenarioStuck(b3)).indexOf('stuck') < 0);
  const b4 = brk("      var mp = reminderMail_(row, reservedDate);\n", "      var mp = reminderMail_(row, reservedDate);\n      Logger.log('送信: ' + mp.to);\n");
  const w4 = world({ on: false, code: b4, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC)] }); w4.ctx.sendReminderMails();
  ok('R8-4 ログにメールアドレスを出す形に戻す → R7-2 の判定が個人情報を見つける', w4.logs.some((l) => hasPii(l)));
  const b5 = brk('if (keyN[x.key] > 1) {', 'if (false) {');
  const w5 = world({ code: b5, rows: [['h'], resvRow(T, '試験 太郎', 'a@example.invalid', '09011112222', REC), resvRow(T, '試験 花子', 'b@example.invalid', '09033334444', REC)],
    events: [evAt(T, '09011112222'), evAt(T, '09033334444')] }); w5.ctx.sendReminderMails();
  ok('R8-5 dup の確かめを外す → 同じ鍵の片方に送ってしまう（R4 が落ちる）', w5.cust().length >= 1);
}

console.log(`\n${fail ? '❌' : '✅'} 設計119 R-9 X1 前日メールの直し: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
