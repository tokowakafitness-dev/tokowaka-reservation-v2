// 設計122：2026-12-25 の自動予約の3回走りの後始末（結果の重なりの除去・お詫びを1人1通）
//   実行: node worker/test/gas-autobook-cleanup.test.js
//   入口から：GAS エディタで押す関数（lbAbResultDedupCheck/Apply・lbAbApologyPreview/Send）を本物のソースから取り出して呼ぶ。
//   ＋配線：7時の日次点検は refreshPaceBoard を引数なしで呼ぶ（予備はトリガーの回だけ・設計122）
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
const SRC = [pluckFn(LB, '_lbRecurPatsUniq'), pluckVar(LB, 'LB_ABNQ'), pluckVar(LB, 'LB_AB_FIX_MONTH'), pluckFn(LB, '_lbAbResultDedupOne'), pluckFn(LB, '_lbAbResultDedup'),
  pluckFn(LB, 'lbAbResultDedupCheck'), pluckFn(LB, 'lbAbResultDedupApply'), pluckVar(LB, 'LB_AB_APOLOGY'), pluckFn(LB, '_lbAbApologyTargets'), pluckFn(LB, '_lbAbApologySentMap'),
  pluckFn(LB, 'lbAbApologyPreview'), pluckFn(LB, 'lbAbApologySend'), pluckFn(LB, 'lbRemindOnRestore'), pluckFn(LB, 'lbAbFixCleanup')].join('\n');
const P3 = (w, t) => [{ w, t }, { w, t }, { w, t }];
function world(props, { pushFails = () => false, lines = {} } = {}) {
  const st = { props: Object.assign({}, props), pushes: [], logs: [] };
  const ctx = { String, Number, Object, Array, JSON, Math, Date, isFinite,
    LB_AUTOBOOK_RESULT_PREFIX: 'LB_AUTOBOOK_RESULT_', Logger: { log: (s) => st.logs.push(String(s)) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in st.props ? st.props[k] : null), setProperty: (k, v) => { st.props[k] = String(v); }, deleteProperty: (k) => { delete st.props[k]; }, getKeys: () => Object.keys(st.props) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    _lbCustInfoById: (cid) => ({ customerName: '架空' + cid, lineUserId: cid in lines ? lines[cid] : 'Uline' + cid }),
    _lbMemberLang: () => 'ja', _lbNormLang: (x) => x,
    _lbPush: (to, text, purpose) => { st.pushes.push({ to, text, purpose, sentMarkAt: st.props.LB_AB_APOLOGY_202701 }); return !pushFails(to); },
  };
  vm.createContext(ctx); vm.runInContext(SRC, ctx);
  return { ctx, st };
}
const RES = () => JSON.stringify({ C0001: { b: 24, s: 0, p: P3(2, '19:00') }, C0002: { b: 27, s: 3, p: [].concat(P3(2, '10:00'), P3(4, '10:00')) }, C0003: { b: 4, s: 0, p: [{ w: 1, t: '09:00' }] }, C0004: { b: 5, s: 0, p: P3(3, '09:00') } });

console.log('=== ① 結果の重なりを除く ===');
{
  const w = world({ 'LB_AUTOBOOK_RESULT_2027-01': RES() });
  const before = w.st.props['LB_AUTOBOOK_RESULT_2027-01'];
  const c = w.ctx.lbAbResultDedupCheck();
  ok('①-1 Check は書かない', w.st.props['LB_AUTOBOOK_RESULT_2027-01'] === before && c.fixed === 2 && c.left === 1, JSON.stringify(c));
  ok('①-2 ログに氏名を出さない（下4桁だけ）', !w.st.logs.join('\n').includes('架空') && /会員#0001/.test(w.st.logs.join('\n')));
  w.ctx.lbAbResultDedupApply();
  const a = JSON.parse(w.st.props['LB_AUTOBOOK_RESULT_2027-01']);
  ok('①-3 ★3回分 → 1回分（b 8・ラベル1つ／b 9・s 1・ラベル2つ）', a.C0001.b === 8 && a.C0001.s === 0 && a.C0001.p.length === 1 && a.C0002.b === 9 && a.C0002.s === 1 && a.C0002.p.length === 2, JSON.stringify(a));
  ok('①-4 重なっていない会員と割り切れない会員は触らない', JSON.stringify(a.C0003) === JSON.stringify({ b: 4, s: 0, p: [{ w: 1, t: '09:00' }] }) && a.C0004.b === 5 && a.C0004.p.length === 3, JSON.stringify(a));
  ok('①-5 元の値を残す', w.st.props['LB_AUTOBOOK_RESULT_2027-01_BAK1225'] === before);
  w.ctx.lbAbResultDedupApply();
  ok('①-6 2回押しても変わらない', JSON.stringify(JSON.parse(w.st.props['LB_AUTOBOOK_RESULT_2027-01'])) === JSON.stringify(a));
}

console.log('=== ② お詫びは1人1通 ===');
{
  //   C0003 はお知らせがためたまま（まだ送っていない）＝お詫びの相手ではない／C0004 は LINE 未連携
  const w = world({ 'LB_AUTOBOOK_RESULT_2027-01': RES(), LB_ABNQ_202701_C0003: '{}' }, { lines: { C0004: '' }, pushFails: (to) => to === 'UlineC0002' });
  const pv = w.ctx.lbAbApologyPreview();
  ok('②-1 Preview は送らない・相手2・ためたまま1・未連携1', w.st.pushes.length === 0 && pv.targets === 2 && pv.pending === 1 && pv.noLine === 1, JSON.stringify(pv));
  ok('②-2 Preview のログに氏名・LINE の ID を出さない', !/架空|Uline/.test(w.st.logs.join('\n')), w.st.logs.join('\n'));
  const r1 = w.ctx.lbAbApologySend();
  ok('②-3 ★相手の2人へ決まった文面を1通ずつ', w.st.pushes.length === 2 && w.st.pushes.every((p) => p.text === w.ctx.LB_AB_APOLOGY.TEXT && p.purpose === 'autobook_apology') && JSON.stringify(w.st.pushes.map((p) => p.to)) === JSON.stringify(['UlineC0001', 'UlineC0002']), JSON.stringify(w.st.pushes.map((p) => p.to)));
  ok('②-4 ★送る前に印を書いている', w.st.pushes.every((p) => p.sentMarkAt && JSON.parse(p.sentMarkAt)[p.to.replace('Uline', '')]));
  ok('②-5 送れなかった数を残す', r1.sent === 1 && r1.failed === 1 && JSON.parse(w.st.props.LB_AB_APOLOGY_202701)._st.failed === 1 && Object.keys(w.st.props).filter((k) => /APOLOGY/.test(k)).length === 1, JSON.stringify(r1));
  const r2 = w.ctx.lbAbApologySend();
  ok('②-6 ★2回押しても二重に送らない（送れなかった人も送り直さない）', w.st.pushes.length === 2 && r2.sent === 0 && r2.skipped === 2, JSON.stringify(r2));
  ok('②-7 文面に日時を書かない・画面の名前は実物（予約の確認・変更）', !/\d{1,2}[:：]\d{2}|\d+月\d+日/.test(w.ctx.LB_AB_APOLOGY.TEXT) && w.ctx.LB_AB_APOLOGY.TEXT.includes('予約の確認・変更'));
  const w2 = world({});
  ok('②-8 結果が読めなければ何も送らない', w2.ctx.lbAbApologySend().code === 'UNREADABLE' && w2.st.pushes.length === 0);
}

console.log('=== ②b 声かけを戻す・後始末の鍵を消す ===');
{
  const w = world({ LB_REMIND_ON: '0', 'LB_AUTOBOOK_RESULT_2027-01_BAK1225': '{}', LB_AB_APOLOGY_202701: '{}', 'LB_AUTOBOOK_RESULT_2027-01': '{}' });
  w.ctx.lbRemindOnRestore();
  ok('②b-1 LB_REMIND_ON=1', w.st.props.LB_REMIND_ON === '1');
  const c = w.ctx.lbAbFixCleanup();
  ok('②b-2 直しの元の値とお詫びの印だけ消す（結果そのものは残す）', c.deleted.length === 2 && !('LB_AB_APOLOGY_202701' in w.st.props) && ('LB_AUTOBOOK_RESULT_2027-01' in w.st.props), JSON.stringify(c));
}

console.log('=== ②c 10時の分の送り直しは月の解放を含む一覧（範囲なし）===');
{
  const calls = [];
  const c = { JSON, Date, Logger: { log: () => {} }, LB_NUDGE_LOCK_WAIT_MS: 30000,
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    lbNudgePlanAll: (...a) => { calls.push(a.length); return { code: 'OK' }; }, _lbNudgeSend: (plan, ms, locked) => ({ success: true, sent: 1, locked }),
    lbNudgePreview: (ms) => { calls.push('preview:' + typeof ms); return ''; } };
  vm.createContext(c); vm.runInContext([pluckFn(LB, 'lbNudgeRedoTodayCheck'), pluckFn(LB, 'lbNudgeRedoTodaySend')].join('\n'), c);
  const r = c.lbNudgeRedoTodaySend(); c.lbNudgeRedoTodayCheck();
  ok('②c-1 ★一覧は範囲なし（追いかけの範囲を渡すと月の解放が外れる）・ロックを持って送る', calls[0] === 1 && r.locked === true && calls[1] === 'preview:number', JSON.stringify(calls));
}

console.log('=== ③ 配線：7時の日次点検は refreshPaceBoard を引数なしで呼ぶ ===');
{
  const body = pluckFn(LB, 'dailyHealthCheck');
  const calls = body.match(/refreshPaceBoard\(([^)]*)\)/g) || [];
  ok('③-1 日次点検の中の refreshPaceBoard はすべて引数なし（予備の自動予約はイベントのオブジェクトがあるときだけ）', calls.length >= 1 && calls.every((c) => c === 'refreshPaceBoard()'), JSON.stringify(calls));
  const liff = readFileSync(join(ROOT, 'liff', 'index.html'), 'utf8');
  ok('③-2 お詫びの文の画面名がLIFFの実物にある', /home_myres:'予約の確認・変更'/.test(liff));
}

console.log(`\n${fail ? '❌' : '✅'} 自動予約の後始末 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
