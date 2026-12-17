// 設計111 今日のまとめの LINE の日次点検（GAS dailyHealthCheck「まとめのLINE」・lbSummaryDailyCheck）
//   実行: node worker/test/gas-summary-check.test.js
//   G1 前日の failed・lost を数える　G2 0件・今日の分・skipped／sent は数えない　G3 読めない形は投げる（呼ぶ側が summary_check_fail）
//   G4 dailyHealthCheck の段が ?summary=1 を読み、summary_send_fail／summary_check_fail を add する（本物のソース）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const pluck = (src, name) => { const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('無い: ' + name); return m[0]; };
const ctx = vm.createContext({ JSON, Math, String, Number, Object, Array, Date, Error });
vm.runInContext(pluck(LB, 'lbSummaryDailyCheck'), ctx);
const f = ctx.lbSummaryDailyCheck;
const NOW = Date.UTC(2026, 11, 17, 1, 0, 0);   // JST 2026-12-17 10:00
const Y = '2026-12-16', T = '2026-12-17';

const r1 = f({ ok: true, days: { [Y]: { 'failed:http': 2, 'lost:stale': 1, 'sent': 9, 'skipped:no_line': 3 } } }, NOW);
ok('G1-1 ★前日の failed・lost を数える（3件）', r1.length === 1 && r1[0].count === 3 && /failed:http 2/.test(r1[0].detail) && /lost:stale 1/.test(r1[0].detail), JSON.stringify(r1));
ok('G1-2 詳細に顧客ID・LINE ID が無い（数と理由だけ）', !/C\d|U_/.test(r1[0].detail));
ok('G2-1 0件は何も返さない', f({ ok: true, days: {} }, NOW).length === 0);
ok('G2-2 今日の分・sent・skipped は数えない', f({ ok: true, days: { [T]: { 'failed:http': 5 }, [Y]: { sent: 3, 'skipped:trainer_off': 2 } } }, NOW).length === 0);
let threw = false; try { f({ ok: false }, NOW); } catch (_) { threw = true; }
ok('G3-1 ★読めない形は投げる（0件と言わない）', threw);
//   G4 段の配線
const seg = LB.slice(LB.indexOf("_step('まとめのLINE');"), LB.indexOf("_done('まとめのLINE');"));
ok('G4-1 ★段が ?summary=1 を読み lbSummaryDailyCheck に渡す', /_edgeQuotaStatus\('\?summary=1'\)/.test(seg) && /lbSummaryDailyCheck\(/.test(seg));
ok('G4-2 段が summary_send_fail と summary_check_fail を add する', /add\('summary_send_fail', 'まとめのLINE'/.test(seg) && /add\('summary_check_fail', 'まとめのLINE'/.test(seg));
ok('G4-3 段は dailyHealthCheck の中（ライトの段の後）', LB.indexOf("_done('ライト');") > 0 && LB.indexOf("_step('まとめのLINE');") > LB.indexOf("_done('ライト');"));
console.log(`${fail ? '❌' : '✅'} 今日のまとめの LINE の日次点検（設計111・GAS） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
