// 固定枠の自動予約を25日0時台に・お知らせは8時にまとめて（2026-12-24 オーナー決定）
//   実行: node worker/test/gas-autobook-midnight.test.js
//
//   入口から：トリガーの3つの入口（0時台 autoBookRecurringPatterns／6時台 refreshPaceBoard／8時台 checkLineQuota）を本物のソースから取り出して呼ぶ。
//   身代わりは台帳・予約の芯・お知らせの送り手（_lbNotifyAutoBook）・時計だけ。時刻は JST の絶対時刻で作る（TZ=UTC でも同じ答え）
//   ① 0時の回：取る・冪等の印・お知らせは送らずにためる（ためる中身は顧客IDと時刻と理由の符号だけ）
//   ② 6時の回（refreshPaceBoard）：0時に取れた会員は取り直さない・0時に保留の会員だけ取る・お知らせはためる
//   ③ 7時台：送らない／日次点検は鳴らない
//   ④ 8時の回（checkLineQuota）：ためた全員へ1回ずつ送る・2回目の8時の回で二重に送らない
//   ⑤ 送れなかったもの：例外は残して翌日・3回でやめて数える・時間切れは残す・日次点検に出る
//   ⑥ 8時より後の人の再実行はその場で送る／ためられなければ送らずに数える
//   ⑦ 同時に2本走らない／6時の予備は25日の6〜7時台だけ
//   ⑧ トリガーの付け直し（setupRecurringTriggers）：古いものを消して1本ずつ・0時・結果を Logger に
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(process.env.GAS_DIR || join(ROOT, 'gas'), 'LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }
const RP_COL = { PATTERN_ID: 1, CUSTOMER_ID: 2, WEEKDAY: 3, TIME: 4, TRAINER_ID: 5, ACTIVE: 6, SOURCE: 7, CREATED_AT: 8, LAST_MONTH: 9, NOTE: 10 };
//   JST の時刻を絶対時刻（ms）で
const J = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h - 9, mi);
const jstParts = (ms) => { const x = new Date(ms + 9 * 3600000); return { y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes() }; };
const pad = (n) => ('0' + n).slice(-2);
const SRC = [
  'var _LB_RECUR_TZ = null;', pluckFn(LB, '_lbRecurTz'), pluckFn(LB, '_lbRecurTime'), pluckFn(LB, '_lbRecurMonthKeyOf'), pluckFn(LB, '_lbRecurPatsUniq'), pluckFn(LB, '_lbDatesOfWeekdayInMonth'),
  pluckVar(LB, 'LB_AUTOBOOK_RUNNING_PROP'), pluckFn(LB, '_lbAbRunClaim'), pluckFn(LB, '_lbAbRunRelease'),
  pluckFn(LB, 'autoBookRecurringPatterns'),
  pluckVar(LB, 'LB_AUTOBOOK_HELD_PROP'), pluckFn(LB, '_lbAutoBookHeldNote'), pluckFn(LB, 'lbAutoBookHeldDailyCheck'),
  pluckVar(LB, 'LB_ABNQ'), pluckFn(LB, '_lbAbHourNow'), pluckFn(LB, '_lbAbStatEdit'), pluckFn(LB, '_lbAbStatBump'),
  pluckFn(LB, '_lbAbNoticeEnqueue'), pluckFn(LB, 'lbAutoBookNoticeFlush'), pluckFn(LB, '_lbAutoBookBackupRun'), pluckFn(LB, 'lbAutoBookNoticeDailyCheck'),
  pluckFn(LB, 'refreshPaceBoard'), pluckFn(LB, 'checkLineQuota'), pluckFn(LB, 'setupRecurringTriggers'),
].join('\n');

//   C1：火曜 9:00／C2：木曜 9:00／C3：水曜 9:00（busy で保留にする役）
const ROWS = () => [['P-1', 'C1', 2, '09:00', 'B', true, '', '', '', ''], ['P-2', 'C2', 4, '09:00', 'B', true, '', '', '', ''], ['P-3', 'C3', 3, '09:00', 'B', true, '', '', '', '']];
function world({ rows = ROWS(), startMs = J(2026, 12, 25, 0, 10), props = {}, triggers = [], autoDate = false } = {}) {
  let nowMs = startMs;
  const st = { rows: rows.map((r) => r.slice()), ledger: {}, calls: [], notices: [], props: Object.assign({}, props), logs: [], busy: () => false,
    notifyThrows: () => false, notifyCostMs: 0, setFails: () => false, triggers: triggers.slice(), created: [], deleted: 0 };
  class FD extends Date { constructor(...a) { if (a.length === 0) super(nowMs); else super(...a); } static now() { return nowMs; } }
  const ctx = {
    String, Number, isNaN, isFinite, Math, JSON, Object, Array, RegExp, Date: FD, RP_COL,
    SETTINGS: { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60 },
    Utilities: {
      formatDate: (d, tz, f) => { const p = jstParts(d.getTime()); return f === 'H' ? String(p.h) : f === 'd' ? String(p.d) : f === 'yyyy-MM' ? p.y + '-' + pad(p.mo) : f === 'HH:mm' ? pad(p.h) + ':' + pad(p.mi) : String(d); },
      sleep: (ms) => { nowMs += ms; },
    },
    _lbSs: () => ({ getSpreadsheetTimeZone: () => 'Asia/Tokyo', getSheetByName: () => ({ appendRow: () => {} }) }),
    Logger: { log: (s) => st.logs.push(String(s)) },
    _lbTruthy: (v) => v === true, LB_AUTOBOOK_RESULT_PREFIX: 'LB_AUTOBOOK_RESULT_',
    //   autoDate：本物のシートの「自動」の書式＝'2027-01' を書くと日付に変わる（書式を文字 '@' にした範囲は変わらない）。2026-12-25 本番の再現
    _lbRecurSheet: () => ({ getLastRow: () => st.rows.length + 1, getRange: (r, c) => { let fmt = null; const rg = { getValues: () => st.rows.map((x) => x.slice()),
      setNumberFormat: (f) => { fmt = f; return rg; },
      setValue: (v) => { const m = String(v).match(/^(\d{4})-(\d{2})$/); st.rows[r - 2][c - 1] = (autoDate && fmt !== '@' && m) ? new FD(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1) - 9 * 3600000) : v; return rg; } }; return rg; } }),
    _lbResvSessions: (cid) => (st.ledger[cid] || []).map((ms) => ({ startAt: ms, channel: 'line' })),
    _lbCustInfoById: (cid) => ({ customerId: cid, customerName: 'テスト', contractType: '', lineUserId: 'Uxx' + cid }), _lbPickBalancedTrainer: () => 'B',
    getBookableRemaining: () => ({ ok: true, monthlyRem: null }),
    _lbReserveCore: (ci, body) => {
      st.calls.push(ci.customerId + '|' + body.startISO); nowMs += 10;
      if (st.busy(ci.customerId)) { nowMs += 10000; return { success: false, code: 'BUSY' }; }
      const t = new Date(body.startISO).getTime();
      if ((st.ledger[ci.customerId] || []).includes(t)) return { success: false, code: 'SLOT_TAKEN' };
      (st.ledger[ci.customerId] = st.ledger[ci.customerId] || []).push(t);
      return { success: true };
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in st.props ? st.props[k] : null),
      setProperty: (k, v) => { if (st.setFails(k)) throw new Error('quota'); st.props[k] = String(v); },
      deleteProperty: (k) => { delete st.props[k]; }, getKeys: () => Object.keys(st.props) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => st.triggers.map((h) => ({ h, getHandlerFunction: () => h })),
      deleteTrigger: (t) => { const i = st.triggers.indexOf(t.h); if (i >= 0) st.triggers.splice(i, 1); st.deleted++; },
      newTrigger: (h) => { const rec = { h }; return { timeBased: () => ({ onMonthDay: (d) => { rec.day = d; return { atHour: (hr) => { rec.hour = hr; return { inTimezone: () => ({ create: () => { st.created.push(rec); st.triggers.push(h); } }) }; } }; } }) }; },
    },
    _lbDwMarkDirty: () => {}, lbDwEnqueue: () => 1,
    _lbNotifyAutoBook: (c, b, s) => {
      nowMs += st.notifyCostMs;
      if (st.notifyThrows(c)) throw new Error('boom');
      st.notices.push({ c, at: nowMs, b: b.map((x) => ({ ms: x.start.getTime(), already: !!x.already })), s: s.map((x) => x.code) });
    },
    //   6時台の入口（refreshPaceBoard）の残り：ペース表は身代わりで止める（止まる前に予備の回が走ったかを見る）
    _lbCollectPace: () => { throw new Error('PACE_STUB'); },
    //   8時台の入口（checkLineQuota）の残り
    _lbQuotaFetch: () => ({ ok: false }), estimateLineUsage: () => ({ byPurpose: {} }), LB_QUOTA_SHEET: 'quota', _lbProp: (k) => (k in st.props ? st.props[k] : null),
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, st, at: (ms) => { nowMs = ms; }, now: () => nowMs };
}
//   トリガーの回は第1引数にイベントのオブジェクトが来る（日次点検・人の実行は引数なし）
const runPace = (w) => { try { w.ctx.refreshPaceBoard({ triggerUid: 't1' }); return 'done'; } catch (e) { return e.message; } };
const runPaceNoArg = (w) => { try { w.ctx.refreshPaceBoard(); return 'done'; } catch (e) { return e.message; } };   // 日次点検（dailyHealthCheck）の呼び方
const qKeys = (w) => Object.keys(w.st.props).filter((k) => /^LB_ABNQ_\d{6}_/.test(k)).sort();
const daily = (w) => w.ctx.lbAutoBookNoticeDailyCheck((k) => (k in w.st.props ? w.st.props[k] : null), Object.keys(w.st.props), w.now());
const janDates = (wd) => { const out = []; for (let d = 1; d <= 31; d++) { const x = new Date(2027, 0, d, 9); if (x.getDay() === wd) out.push(x.getTime()); } return out; };

console.log('=== ① 0時の回（autoBookRecurringPatterns・25日 0:10）===');
const w = world();
w.st.busy = (cid) => cid === 'C3';   // C3 は0時の回は混雑で取れない（保留）
const r0 = w.ctx.autoBookRecurringPatterns();
ok('①-1 C1・C2 の1月分を取った（火4回・木4回）', (w.st.ledger.C1 || []).length === janDates(2).length && (w.st.ledger.C2 || []).length === janDates(4).length, JSON.stringify(w.st.ledger));
ok('①-2 冪等の印は C1・C2 だけ（C3 は保留＝印なし）', w.st.rows[0][8] === '2027-01' && w.st.rows[1][8] === '2027-01' && w.st.rows[2][8] === '', JSON.stringify(w.st.rows));
ok('①-3 ★0時の回は誰にも送らない', w.st.notices.length === 0, JSON.stringify(w.st.notices));
ok('①-4 ★C1・C2 のお知らせをためた（C3 はためない）', JSON.stringify(qKeys(w)) === JSON.stringify(['LB_ABNQ_202701_C1', 'LB_ABNQ_202701_C2']), JSON.stringify(qKeys(w)));
{
  const it = JSON.parse(w.st.props.LB_ABNQ_202701_C1);
  ok('①-5 ★ためる中身は顧客ID・対象月・時刻・理由の符号・回数だけ（氏名・LINE の ID・文面を持たない）',
     JSON.stringify(Object.keys(it).sort()) === JSON.stringify(['at', 'b', 'c', 'm', 's', 't']) && !/テスト|Uxx/.test(w.st.props.LB_ABNQ_202701_C1) && it.c === 'C1' && it.m === '2027-01' && it.b.length === 4,
     w.st.props.LB_ABNQ_202701_C1);
}
ok('①-6 走っている印は終わったら外れている', !('LB_AUTOBOOK_RUNNING' in w.st.props) && r0.held === 1, JSON.stringify(r0));
ok('①-7 送る段は8時より前なので送らない（戻り値 early）', r0.notice && r0.notice.early === true, JSON.stringify(r0.notice));

console.log('=== ② 6時の回（refreshPaceBoard・25日 6:20）===');
w.at(J(2026, 12, 25, 6, 20)); w.st.busy = () => false; w.st.calls = [];
const pr = runPace(w);
ok('②-1 予備の回が走ってからペース表に進んだ', pr === 'PACE_STUB', pr);
ok('②-2 ★0時に取れた C1・C2 は取り直さない（予約の芯を呼ばない）', !w.st.calls.some((x) => /^C[12]\|/.test(x)), w.st.calls.join(','));
ok('②-3 C3 だけを取った（水曜4回）・印', (w.st.ledger.C3 || []).length === janDates(3).length && w.st.rows[2][8] === '2027-01', JSON.stringify(w.st.ledger.C3));
ok('②-4 台帳の C1・C2 は0時のまま（二重予約なし）', w.st.ledger.C1.length === 4 && w.st.ledger.C2.length === 4);
ok('②-5 ★6時の回も送らない・C3 をためる', w.st.notices.length === 0 && qKeys(w).length === 3, JSON.stringify(qKeys(w)));

console.log('=== ③ 7時台 ===');
w.at(J(2026, 12, 25, 7, 0));
ok('③-1 日次点検（7時）は鳴らない（ためて7時間）', daily(w).length === 0, JSON.stringify(daily(w)));
w.at(J(2026, 12, 25, 7, 59));
const e7 = w.ctx.lbAutoBookNoticeFlush();
ok('③-2 ★7時台に呼ばれても送らない（ためたまま）', e7.early === true && w.st.notices.length === 0 && qKeys(w).length === 3);

console.log('=== ④ 8時の回（checkLineQuota・25日 8:15）===');
w.at(J(2026, 12, 25, 8, 15));
w.ctx.checkLineQuota();
ok('④-1 ★C1・C2・C3 へ1回ずつ送った', JSON.stringify(w.st.notices.map((x) => x.c)) === JSON.stringify(['C1', 'C2', 'C3']), JSON.stringify(w.st.notices.map((x) => x.c)));
ok('④-2 送った中身は取れた日付そのもの（C3 は水曜4回・既にあったは無し）', JSON.stringify(w.st.notices[2].b.map((x) => x.ms)) === JSON.stringify(janDates(3)) && w.st.notices.every((n) => n.b.every((x) => !x.already) && n.s.length === 0));
ok('④-3 送ったものは消える・記録 last.sent=3', qKeys(w).length === 0 && JSON.parse(w.st.props.LB_ABNQ_STAT).last.sent === 3, w.st.props.LB_ABNQ_STAT);
ok('④-4 送った時刻はすべて8時台', w.st.notices.every((n) => jstParts(n.at).h === 8));
w.at(J(2026, 12, 25, 8, 40)); w.ctx.checkLineQuota();
ok('④-5 ★もう一度8時の回が来ても二重に送らない', w.st.notices.length === 3);
ok('④-6 日次点検は鳴らない', daily(w).length === 0, JSON.stringify(daily(w)));

console.log('=== ⑤ 送れなかったもの ===');
{
  const v = world();
  v.ctx.autoBookRecurringPatterns();
  v.st.notifyThrows = (c) => c === 'C2';
  v.at(J(2026, 12, 25, 8, 5)); v.ctx.checkLineQuota();
  ok('⑤-1 例外の C2 は消さずに残す（回数1）・ほかは送る', JSON.stringify(v.st.notices.map((x) => x.c)) === JSON.stringify(['C1', 'C3']) && JSON.parse(v.st.props.LB_ABNQ_202701_C2).t === 1, JSON.stringify(qKeys(v)));
  v.at(J(2026, 12, 26, 7, 0));
  const d1 = daily(v);
  ok('⑤-2 ★翌日7時の日次点検に「送れずに残っている 1 件」', d1.length === 1 && d1[0].key === 'autobook_notice_stale' && d1[0].count === 1 && d1[0].severity === 'warn', JSON.stringify(d1));
  v.at(J(2026, 12, 26, 8, 5)); v.ctx.checkLineQuota();
  v.at(J(2026, 12, 27, 8, 5)); v.ctx.checkLineQuota();
  const d3 = daily(v);
  ok('⑤-3 3回失敗したら送るのをやめ、数えて日次点検に出す（黙って消さない）', qKeys(v).length === 0 && d3.some((x) => x.key === 'autobook_notice_dropped' && x.count === 1), JSON.stringify(d3));
  v.st.notifyThrows = () => false;
  v.at(J(2027, 1, 5, 7, 0));
  ok('⑤-4 7日を過ぎたら鳴りやむ', daily(v).length === 0, JSON.stringify(daily(v)));
}
{
  //   時間切れ：1通に100秒かかる → 3分で2通目まで・残りは残す
  const v = world();
  v.ctx.autoBookRecurringPatterns();
  v.st.notifyCostMs = 100000;
  v.at(J(2026, 12, 25, 8, 5));
  const fr = v.ctx.lbAutoBookNoticeFlush();
  ok('⑤-5 ★時間切れの分は消さずに残す（left に数える）', fr.sent === 2 && fr.left === 1 && qKeys(v).length === 1, JSON.stringify(fr));
  v.st.notifyCostMs = 0; v.at(J(2026, 12, 26, 8, 5)); v.ctx.checkLineQuota();
  ok('⑤-6 翌日の8時の回で残りを送る', v.st.notices.length === 3 && qKeys(v).length === 0);
}

console.log('=== ⑥ 8時より後の再実行・ためられないとき ===');
{
  const v = world();
  v.st.busy = (cid) => cid === 'C3';
  v.ctx.autoBookRecurringPatterns();
  v.at(J(2026, 12, 25, 8, 5)); v.ctx.checkLineQuota();
  v.st.busy = () => false; v.at(J(2026, 12, 25, 11, 0));
  v.ctx.autoBookRecurringPatterns();   // 人が GAS エディタで再実行（保留の C3）
  ok('⑥-1 8時より後の再実行はその場で送る（C3）', JSON.stringify(v.st.notices.map((x) => x.c)) === JSON.stringify(['C1', 'C2', 'C3']) && qKeys(v).length === 0, JSON.stringify(v.st.notices.map((x) => x.c)));
}
{
  const v = world();
  v.st.setFails = (k) => /^LB_ABNQ_\d/.test(k);
  v.ctx.autoBookRecurringPatterns();
  ok('⑥-2 ★ためられなくても0時に送らない', v.st.notices.length === 0);
  const d = daily(v);
  ok('⑥-3 ためられなかった数を日次点検に出す', d.some((x) => x.key === 'autobook_notice_enqueue_fail' && x.count === 3), JSON.stringify(d));
}

console.log('=== ⑦ 同時に2本走らない・予備の回の時刻 ===');
{
  const v = world({ props: { LB_AUTOBOOK_RUNNING: String(J(2026, 12, 25, 0, 8)) } });
  const rr = v.ctx.autoBookRecurringPatterns();
  ok('⑦-1 走っている印が新しければ見送る（何も取らない）', rr.busy === true && v.st.calls.length === 0 && v.st.props.LB_AUTOBOOK_RUNNING === String(J(2026, 12, 25, 0, 8)), JSON.stringify(rr));
  const v2 = world({ props: { LB_AUTOBOOK_RUNNING: String(J(2026, 12, 25, 0, 0)) } });
  const r2 = v2.ctx.autoBookRecurringPatterns();
  ok('⑦-2 7分より古い印（止められた実行の残り）は無視して走る', !r2.busy && (v2.st.ledger.C1 || []).length === 4, JSON.stringify(r2));
  for (const [label, ms] of [['25日10時（自己修理）', J(2026, 12, 25, 10, 0)], ['26日6時', J(2026, 12, 26, 6, 10)], ['25日5時', J(2026, 12, 25, 5, 50)]]) {
    const v3 = world({ startMs: ms });
    runPace(v3);
    ok('⑦-3 ' + label + ' の refreshPaceBoard は自動予約を走らせない', v3.st.calls.length === 0 && qKeys(v3).length === 0);
  }
  const v4 = world({ startMs: J(2026, 12, 25, 7, 40) });
  runPace(v4);
  ok('⑦-4 25日7時台の refreshPaceBoard（遅れた6時の回）は走る', (v4.st.ledger.C1 || []).length === 4 && v4.st.notices.length === 0);
}

{
  //   関門②：走っている印のロックが取れなければ走らない（印を書かない）
  const v = world();
  v.ctx.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock: () => {} }) };
  const rr = v.ctx.autoBookRecurringPatterns();
  ok('⑦-5 ロックが取れなければ走らない・印を書かない', rr.busy === true && v.st.calls.length === 0 && !('LB_AUTOBOOK_RUNNING' in v.st.props), JSON.stringify(rr));
  const dc = daily(v);
  ok('⑦-5b ★黙って見送らない：日次点検に autobook_claim_busy（再実行の案内）', dc.some((x) => x.key === 'autobook_claim_busy' && x.count === 1 && /再実行/.test(x.detail)), JSON.stringify(dc));
}
{
  //   関門②：会員へ送った後の集計の段で例外が出ても、外へ出さない（ためたお知らせを送り直して会員に2通届かない）
  const pushes = [];
  const c2 = { String, Number, Object, Array, JSON, Date, Logger: { log: () => {} },
    _lbCustInfoById: () => ({ customerName: 'テスト', lineUserId: 'U0000' }), _lbMemberLang: () => 'ja', _lbNormLang: () => 'ja',
    _lbFmtResvLabel: () => '1/5 9:00', _lbPush: (to) => pushes.push(to), _lbCustTrainerId: () => 'B',
    getTrainerLineId: () => { throw new Error('trainer sheet'); }, _lbOwnerLineIds: () => [] };
  vm.createContext(c2);
  vm.runInContext([(LB.match(/var _LB_AUTOBOOK_NO_REMAIN = [^\n]*/) || [''])[0], (LB.match(/var _LB_AUTOBOOK_NEED_REVIEW = [^\n]*/) || [''])[0], pluckFn(LB, '_lbNotifyAutoBook'), pluckFn(LB, '_lbNotifyAutoBookStaff')].join('\n'), c2);
  let threw = false;
  try { c2._lbNotifyAutoBook('C1', [{ start: new Date(J(2027, 1, 5, 9)) }], []); } catch (e) { threw = true; }
  ok('⑦-6 集計の段の例外は外へ出さない（会員には1通）', !threw && pushes.length === 1 && pushes[0] === 'U0000', JSON.stringify({ threw, pushes }));
}


console.log('=== ⑨ 設計122：2026-12-25 本番の再現（印が日付に変わる・0時／6時／7時の3回）===');
{
  //   本番：0時（月次トリガー）→6時（refreshPaceBoard のトリガー）→7時（dailyHealthCheck の中の refreshPaceBoard()・引数なし）→8時に送る
  const v = world({ autoDate: true });
  v.ctx.autoBookRecurringPatterns();
  ok('⑨-1 印は文字 2027-01 のまま（書式を文字にしてから書く）', v.st.rows.every((r) => r[8] === '2027-01'), JSON.stringify(v.st.rows.map((r) => r[8])));
  v.at(J(2026, 12, 25, 6, 20)); v.st.calls = []; runPace(v);
  ok('⑨-2 6時の予備は全員の印を見て何もしない', v.st.calls.length === 0, v.st.calls.join(','));
  v.at(J(2026, 12, 25, 7, 5)); runPaceNoArg(v);
  ok('⑨-3 ★7時の日次点検（引数なしの refreshPaceBoard）は自動予約を走らせない', v.st.calls.length === 0, v.st.calls.join(','));
  v.at(J(2026, 12, 25, 8, 10)); v.ctx.checkLineQuota();
  const n1 = v.st.notices.find((x) => x.c === 'C1');
  ok('⑨-4 ★会員への文は1回分（C1：火曜4回・同じ日時が並ばない）', v.st.notices.length === 3 && n1 && n1.b.length === 4 && new Set(n1.b.map((x) => x.ms)).size === 4, JSON.stringify(v.st.notices.map((x) => [x.c, x.b.length])));
  const ab = JSON.parse(v.st.props['LB_AUTOBOOK_RESULT_2027-01']);
  ok('⑨-5 ★結果は1回分（b=4・s=0・固定枠のラベル1つ）', ab.C1.b === 4 && ab.C1.s === 0 && ab.C1.p.length === 1, JSON.stringify(ab));
}
{
  //   保留の会員が残っていても、7時の日次点検（引数なし）は取りに行かない（予備はトリガーの回だけ）
  const v = world();
  v.st.busy = (cid) => cid === 'C3';
  v.ctx.autoBookRecurringPatterns();
  v.at(J(2026, 12, 25, 7, 5)); v.st.calls = []; runPaceNoArg(v);
  ok('⑨-3b ★7時の日次点検は保留の C3 も取りに行かない', v.st.calls.length === 0, v.st.calls.join(','));
  v.at(J(2026, 12, 25, 7, 10)); v.st.busy = () => false; runPace(v);
  ok('⑨-3c 遅れたトリガーの回（7時台・イベントあり）は C3 を取る', (v.st.ledger.C3 || []).length === 4);
}
{
  //   印が既に日付になっている（今朝の本番の状態）とき：同じ月なら一致＝誰もやり直さない
  const rows = ROWS().map((r) => { r[8] = new Date(Date.UTC(2027, 0, 1) - 9 * 3600000); return r; });
  const v = world({ rows, autoDate: true });
  v.ctx.autoBookRecurringPatterns();
  ok('⑨-6 ★印が日付（2027-01-01）でも同じ月＝誰も処理しない・何もためない', v.st.calls.length === 0 && qKeys(v).length === 0, v.st.calls.join(','));
  const rows2 = ROWS().map((r) => { r[8] = new Date(Date.UTC(2026, 11, 1) - 9 * 3600000); return r; });
  const v2 = world({ rows: rows2, autoDate: true });
  v2.ctx.autoBookRecurringPatterns();
  ok('⑨-7 前の月（2026-12 の日付）の印は印なし扱い＝取る', (v2.st.ledger.C1 || []).length === 4);
  ok('⑨-8 文字の揺れ（\'2027-01・2027/1）も同じ月', v2.ctx._lbRecurMonthKeyOf("'2027-01") === '2027-01' && v2.ctx._lbRecurMonthKeyOf('2027/1') === '2027-01' && v2.ctx._lbRecurMonthKeyOf('') === '' && v2.ctx._lbRecurMonthKeyOf(new Date(NaN)) === '');
}
{
  //   印が効かない最悪の場合（古い版の印が残る・人が3回再実行）でも、会員への文と結果は1回分
  const v = world();
  v.ctx.autoBookRecurringPatterns();
  for (let k = 0; k < 2; k++) { v.st.rows.forEach((r) => { r[8] = ''; }); v.at(v.now() + 3600000); v.ctx.autoBookRecurringPatterns(); }
  const it = JSON.parse(v.st.props.LB_ABNQ_202701_C1);
  ok('⑨-9 ★3回ためても日時ごとに1つ・最初の回に取れた日時は「新しく取れた」のまま', it.b.length === 4 && it.b.every((x) => x[1] === 0), v.st.props.LB_ABNQ_202701_C1);
  const ab = JSON.parse(v.st.props['LB_AUTOBOOK_RESULT_2027-01']);
  ok('⑨-10 ★結果も3回足さない（全部の行を処理した回は置き換え）', ab.C1.b === 4 && ab.C1.p.length === 1, JSON.stringify(ab.C1));
  v.at(J(2026, 12, 25, 8, 10)); v.ctx.checkLineQuota();
  ok('⑨-11 ★8時の文は1人1通・各4回', v.st.notices.length === 3 && v.st.notices.every((n) => n.b.length === 4 && n.b.every((x) => !x.already)), JSON.stringify(v.st.notices.map((x) => x.b.length)));
}
{
  //   設計122 より前にためた（同じ日時が3回入った）分も、送る直前に1回分にする
  const t = janDates(2), raw = { c: 'C1', m: '2027-01', b: [].concat(t, t, t).map((ms, i) => [ms, i < 4 ? 0 : 1]), s: [[t[0] + 86400000, 'SLOT_TAKEN'], [t[0] + 86400000, 'SLOT_TAKEN'], [t[1], 'SLOT_TAKEN']], at: J(2026, 12, 25, 0, 10), t: 0 };
  const v = world({ startMs: J(2026, 12, 25, 8, 10), props: { LB_ABNQ_202701_C1: JSON.stringify(raw) } });
  v.ctx.lbAutoBookNoticeFlush();
  const n = v.st.notices[0];
  ok('⑨-12 ★古い形の重なりも送る直前に1回分（取れた4・取れなかった1・取れた日時は取れなかったに出さない）', n && n.b.length === 4 && n.b.every((x) => !x.already) && n.s.length === 1, JSON.stringify(n));
}
{
  //   固定枠を後から足した会員（一部の行だけ印なし）は今までどおり足す
  const rows = ROWS().concat([['P-4', 'C1', 5, '09:00', 'B', true, '', '', '', '']]);
  const v = world({ rows });
  v.ctx.autoBookRecurringPatterns();
  const before = JSON.parse(v.st.props['LB_AUTOBOOK_RESULT_2027-01']).C1;
  //   全部の行を処理した回 → C1 は火4＋金5
  v.st.rows[3][8] = ''; v.at(v.now() + 3600000); v.ctx.autoBookRecurringPatterns();
  const after = JSON.parse(v.st.props['LB_AUTOBOOK_RESULT_2027-01']).C1;
  ok('⑨-13 一部の行だけ処理した回は足す（火＋金の両方のラベル・件数は足し算）', before.p.length === 2 && after.p.length === 2 && after.b === before.b + janDates(5).length, JSON.stringify({ before, after }));
}

{
  //   古い月の結果の鍵を消す（前の月は残す）
  const v = world({ props: { 'LB_AUTOBOOK_RESULT_2026-10': '{}', 'LB_AUTOBOOK_RESULT_2026-11': '{}', 'LB_AUTOBOOK_RESULT_2026-12': '{}', LB_REMIND_ON: '1' } });
  v.ctx.autoBookRecurringPatterns();
  const ks = Object.keys(v.st.props).filter((k) => /^LB_AUTOBOOK_RESULT_/.test(k)).sort();
  ok('⑨-14 結果の鍵は前の月と対象月だけ残る（月ごとに増え続けない）・ほかの鍵は触らない', JSON.stringify(ks) === JSON.stringify(['LB_AUTOBOOK_RESULT_2026-12', 'LB_AUTOBOOK_RESULT_2027-01']) && v.st.props.LB_REMIND_ON === '1', JSON.stringify(ks));
}
console.log('=== ⑧ トリガーの付け直し（setupRecurringTriggers）===');
{
  const v = world({ triggers: ['autoBookRecurringPatterns', 'autoBookRecurringPatterns', 'sendShiftReminders', 'refreshPaceBoard', 'checkLineQuota', 'edgeJobPoll'] });
  const res = v.ctx.setupRecurringTriggers();
  const ab = v.st.created.filter((x) => x.h === 'autoBookRecurringPatterns');
  ok('⑧-1 ★自動予約は1本・毎月25日・0時', ab.length === 1 && ab[0].day === 25 && ab[0].hour === 0, JSON.stringify(v.st.created));
  ok('⑧-2 重複していた古いもの（2本）は消えて1本に（全部で1本減る）・ほかのトリガーは触らない', v.st.triggers.filter((h) => h === 'autoBookRecurringPatterns').length === 1 && v.st.triggers.includes('edgeJobPoll') && v.st.triggers.length === 5, JSON.stringify(v.st.triggers));
  ok('⑧-3 結果を Logger に（そろっている）・戻り値に本数', v.st.logs.some((s) => /25日0時台/.test(s)) && v.st.logs.some((s) => /✅ そろっています/.test(s)) && res.autoBook === 1 && res.all === 5, v.st.logs.join(' | '));
  const v2 = world({ triggers: ['sendShiftReminders'] });
  v2.ctx.setupRecurringTriggers();
  ok('⑧-4 6時・8時の相乗り先が無ければ 🚨 を出す', v2.st.logs.some((s) => /🚨/.test(s)), v2.st.logs.join(' | '));
}

console.log(`\n${fail ? '❌' : '✅'} 自動予約0時・お知らせ8時 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
