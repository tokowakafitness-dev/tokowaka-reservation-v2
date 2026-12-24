// 設計92：体験の表示は75分を目安（開始＋75分・2026-12-08 オーナー決定）。押さえる90分・枠・台帳は変えない
//   実行: node worker/test/trial-shown-75.test.js
//         node worker/test/trial-shown-75.test.js --live   本番のページ（reservation.tokowaka-gym.com）も見る
//
//   ① 体験の Web 予約ページ（本番の HTML を jsdom で入口から）：枠を選ぶ→確認の帯・予約完了の日時＝13:00〜14:15・
//      送る startISO/endISO は枠のまま・所要時間の文言＝75分。モニター（/monitor/）は60分のまま（時間割が60分）
//   ② 体験のメール（コード.js を本物のまま）：通常の予約完了・前日＝「所要時間：75分」／モニターの文面は60分のまま（時間割も）
//   ③ 体験の招待の知らせ（_lbTrialWhenRange）＝開始＋75分・分数が読めなければ60分
//   ④ 押さえる時間・台帳は変えない（makeReservation の end・endShown・recordReservation の引数）
//   ★値は架空（個人情報を書かない）
process.env.TZ = 'Asia/Tokyo';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const LIVE = process.argv.includes('--live');
const LIVE_BASE = 'https://reservation.tokowaka-gym.com/';
const CODE = readFileSync(join(ROOT, 'gas/コード.js'), 'utf8');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const BR = readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${String(why).slice(0, 300)}`); } }
function pluckFn(src, name) {
  const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}

// ================= ① ページ =================
console.log('=== ① 体験の Web 予約ページ ===');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const PAGES = [
  ['index.html', 75], ['nakano.html', 75], ['oki.html', 75], ['oki_anon.html', 75],
  ['suzuki.html', 75], ['preview.html', 75], ['monitor/index.html', 60],
];
function pageHtml(path) {
  if (!LIVE) return readFileSync(join(ROOT, path), 'utf8');
  const url = LIVE_BASE + path.replace(/index\.html$/, '');
  return execFileSync('curl', ['-fsS', url], { encoding: 'utf8', maxBuffer: 8 << 20 });
}
for (const [path, mins] of PAGES) {
  const html = pageHtml(path);
  const mS = /<script>\n(?=(?:var [^\n]*\n){0,4}var GAS_URL)/.exec(html), S0 = mS ? mS.index : -1;
  ok(`①-0 ${path}：本体のスクリプトがある`, S0 >= 0);
  if (S0 < 0) continue;
  const SRC = html.slice(S0 + 9, html.indexOf('</script>', S0));
  const BODY = html.slice(html.indexOf('<body'), html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<noscript[\s\S]*?<\/noscript>/g, '');
  const dom = new JSDOM('<!DOCTYPE html><html>' + BODY + '</html>', { runScripts: 'outside-only', url: 'https://example.invalid/' + path });
  const w = dom.window;
  w.fetch = () => Promise.reject(new Error('テストでは取りに行かない'));
  w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setTimeout = () => 0;
  try { w.eval(SRC); } catch (e) { ok(`①-0b ${path}：スクリプトが走る`, false, e.message); continue; }
  const st = new Date(2099, 0, 5, 13, 0), en = new Date(st.getTime() + 60 * 60000);   // 公開シートの枠は60分の endTime
  w.eval(`allSlots = [{ date:'2099/01/05', dayOfWeek:'月', startTime:'13:00', endTime:'14:00', startISO:'${st.toISOString()}', endISO:'${en.toISOString()}', trainerName:'', trainerId:'' }];`);
  w.eval('pickSlot(0)');
  const endTxt = mins === 75 ? '14:15' : '14:00';
  const banner = w.document.getElementById('selBannerMain').textContent, sc = w.document.getElementById('scMain').textContent;
  ok(`①-1 ${path}：枠を選ぶと 13:00 〜 ${endTxt}（確認の帯・選択の確認）`, banner.indexOf('13:00 〜 ' + endTxt) >= 0 && sc.indexOf('13:00 〜 ' + endTxt) >= 0, banner + ' / ' + sc);
  // 送る中身と完了の表示
  const sent = [];
  w.eval('gasCall = function(a, p, ok){ window.__sent.push({ a: a, p: p }); ok({ success: true }); };');
  w.__sent = sent;
  const set = (id, v) => { const el = w.document.getElementById(id); if (el) el.value = v; };
  set('fLastName', '試験'); set('fFirstName', '太郎'); set('fE', 'test@example.invalid'); set('fP', '09000000000');
  try { w.eval('doSubmit()'); } catch (e) { ok(`①-2 ${path}：送信が走る`, false, e.message); }
  const p = sent[0] && sent[0].p;
  ok(`①-2 ${path}：送る startISO・endISO は枠のまま（表示の終了を送らない）`, !!p && p.startISO === st.toISOString() && p.endISO === en.toISOString(), JSON.stringify(p));
  const dd = w.document.getElementById('dDate').textContent;
  ok(`①-3 ${path}：予約完了の日時 13:00〜${endTxt}`, dd.indexOf('13:00〜' + endTxt) >= 0, dd);
  // 表示の関数の端
  const se = (s, e) => w.eval(`shownEnd({ startTime: ${JSON.stringify(s)}, endTime: ${JSON.stringify(e)} })`);
  if (mins === 75) ok(`①-4 ${path}：22:00→23:15・9:30→10:45・日をまたぐ／形が違えば endTime`, se('22:00', 'E') === '23:15' && se('9:30', 'E') === '10:45' && se('23:00', 'E') === 'E' && se('x', 'E') === 'E' && se('25:00', 'E') === 'E' && se('', 'E') === 'E');
  // 文言
  const txt = w.document.body.textContent;
  if (mins === 75) ok(`①-5 ${path}：所要時間の文言は75分（60分の文言が残っていない）`, (txt.match(/75分/g) || []).length === 3 && !/60分/.test(txt), (txt.match(/.{0,12}60分.{0,12}/g) || []).join(' | '));
  else ok(`①-5 ${path}：モニターは「60分を予定」のまま（時間割が60分）・75分の文言は無い`, (txt.match(/60分を予定/g) || []).length === 3 && !/75分/.test(txt));
}

// ================= ② メール =================
console.log('=== ② 体験のメール ===');
const SETM = { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90, TRIAL_SHOWN_MINUTES: 75, GYM_NAME: 'ジム', GYM_ADDRESS: '住所', GYM_PHONE: '000', LINE_URL: 'https://example.invalid/line', SPREADSHEET_ID: 'SS' };
function fmtJ(d, tz, f) {
  const j = new Date(new Date(d).getTime() + 9 * 3600000), p = (n) => ('0' + n).slice(-2);
  return f.replace('yyyy', j.getUTCFullYear()).replace('MM', p(j.getUTCMonth() + 1)).replace('dd', p(j.getUTCDate())).replace('（E）', '（月）').replace('HH', p(j.getUTCHours())).replace('mm', p(j.getUTCMinutes()));
}
function mailWorld(extra) {
  const mails = [];
  const ctx = Object.assign({ Date, String, Number, isFinite, isNaN, Logger: { log() {} }, SETTINGS: SETM,
    Utilities: { formatDate: fmtJ }, GmailApp: { sendEmail: (to, subj, body) => mails.push({ to, subj, body }) } }, extra || {});
  vm.createContext(ctx);
  vm.runInContext(['sendCustomerMail', 'isMonitor_', 'monitorCustomerBody_', 'monitorDayFlowText_', 'monitorBringText_', 'placeText_', 'monitorReminderBody_', 'sendReminderMails', 'reminderMail_', 'trialShownMinutes_', 'trialMailMinutes_'].map((n) => pluckFn(CODE, n)).join('\n') + '\nvar MONITOR_HOMEWORK_FROM = new Date(2026, 9, 16);', ctx);
  return { ctx, mails };
}
{
  const st = new Date(2026, 11, 7, 13), en60 = new Date(st.getTime() + 60 * 60000);
  const a = mailWorld();
  a.ctx.sendCustomerMail({ customerName: '試験 太郎', customerEmail: 'a@example.invalid', utmMedium: 'none' }, { name: '担当' }, st, en60);
  ok('②-1 通常の予約完了：所要時間：75分（60分は無い）', a.mails.length === 1 && /13:00〜 所要時間：75分\n/.test(a.mails[0].body) && !/60分/.test(a.mails[0].body), a.mails[0] && a.mails[0].body.slice(0, 300));
  const m = mailWorld();
  m.ctx.sendCustomerMail({ customerName: '試験 太郎', customerEmail: 'a@example.invalid', utmMedium: 'monitor' }, { name: '担当' }, st, en60);
  ok('②-2 モニターの予約完了：13:00 〜 14:00・当日の60分（時間割）のまま・75分は無い', m.mails.length === 1 && /13:00 〜 14:00\n/.test(m.mails[0].body) && /■ 当日の60分/.test(m.mails[0].body) && !/75分/.test(m.mails[0].body), m.mails[0] && m.mails[0].body.slice(0, 300));
  // 前日（本物の sendReminderMails・シートは架空）
  const tm = new Date(); tm.setDate(tm.getDate() + 1); tm.setHours(13, 0, 0, 0);
  const rows = [['h'], [tm, '試験 太郎', 'a@example.invalid', '', '担当', '', '', '', 'none'], [tm, '試験 花子', 'b@example.invalid', '', '担当', '', '', '', 'monitor']];
  const r = mailWorld({ SpreadsheetApp: { openById: () => ({ getSheetByName: () => ({ getDataRange: () => ({ getValues: () => rows }) }) }) } });
  r.ctx.sendReminderMails();
  const nrm = r.mails.find((x) => x.to === 'a@example.invalid'), mon = r.mails.find((x) => x.to === 'b@example.invalid');
  ok('②-3 通常の前日：所要時間：75分', !!nrm && /13:00〜 所要時間：75分\n/.test(nrm.body) && !/60分/.test(nrm.body), nrm && nrm.body.slice(0, 300));
  ok('②-4 モニターの前日：当日の60分のまま・75分は無い', !!mon && /■ 当日の60分/.test(mon.body) && !/75分/.test(mon.body), mon && mon.body.slice(0, 300));
  ok('②-5 「所要時間：60分」の固定の文がコード.js に残っていない', !/所要時間：60分/.test(CODE));
  const u = mailWorld({ SETTINGS: Object.assign({}, SETM, { TRIAL_SHOWN_MINUTES: undefined }) });
  u.ctx.sendCustomerMail({ customerName: '試験 太郎', customerEmail: 'a@example.invalid', utmMedium: 'none' }, { name: '担当' }, st, en60);
  ok('②-6 分数が読めなければ「所要時間：60分」（undefined分を出さない）', u.mails.length === 1 && /所要時間：60分\n/.test(u.mails[0].body) && !/undefined/.test(u.mails[0].body), u.mails[0] && u.mails[0].body.slice(0, 200));
}

// ================= ③ 招待の知らせ =================
console.log('=== ③ 体験の招待の知らせ ===');
{
  const SRC3 = pluckFn(BR, '_lbJstParts') + pluckFn(BR, '_lbJstMs') + pluckFn(LB, '_lbTrialWhen') + pluckFn(LB, '_lbTrialWhenRange');
  const mk = (S) => { const c = { Date, Number, isFinite, SETTINGS: S }; vm.createContext(c); vm.runInContext(SRC3, c); return c; };
  const st = new Date(2026, 11, 7, 13).getTime();
  ok('③-1 開始＋75分（12/7（月）13:00〜14:15）', mk(SETM)._lbTrialWhenRange(st) === '12/7（月）13:00〜14:15', mk(SETM)._lbTrialWhenRange(st));
  ok('③-2 分数が読めなければ60分（13:00〜14:00）', mk(Object.assign({}, SETM, { TRIAL_SHOWN_MINUTES: undefined }))._lbTrialWhenRange(st) === '12/7（月）13:00〜14:00');
}

// ================= ④ 押さえる時間・台帳 =================
console.log('=== ④ 押さえる時間・台帳は変えない ===');
{
  const mk = pluckFn(CODE, 'makeReservation');
  ok('④-1 押さえる終了は TRIAL_SESSION_MINUTES（90分）・endShown は SESSION_MINUTES（60分）のまま', /var end      = new Date\(start\.getTime\(\) \+ SETTINGS\.TRIAL_SESSION_MINUTES \* 60000\);/.test(mk) && /var endShown = new Date\(start\.getTime\(\) \+ SETTINGS\.SESSION_MINUTES \* 60000\);/.test(mk));
  ok('④-2 台帳は endShown（60分）のまま・TRIAL_SHOWN_MINUTES を流さない', /recordReservation\(params, assigned, start, endShown\);/.test(mk) && !/TRIAL_SHOWN_MINUTES/.test(mk));
  ok('④-3 TRIAL_SHOWN_MINUTES は75・SESSION 60・TRIAL 90', /TRIAL_SHOWN_MINUTES: 75,/.test(CODE) && /SESSION_MINUTES:\s+60,/.test(CODE) && /TRIAL_SESSION_MINUTES: 90,/.test(CODE));
  const nC = (CODE.match(/SETTINGS\.TRIAL_SHOWN_MINUTES/g) || []).length, nL = (LB.match(/SETTINGS\.TRIAL_SHOWN_MINUTES\s*[;:]/g) || []).length;
  ok('④-4 TRIAL_SHOWN_MINUTES を読むのは表示だけ（コード.js＝スタッフ通知の分数・メールの分数／LineBooking.js＝_lbShownEndMs・_lbTrialWhenRange）', nC === 2 && nL === 2, 'CODE=' + nC + ' LB=' + nL);
}

console.log(`trial-shown-75: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
