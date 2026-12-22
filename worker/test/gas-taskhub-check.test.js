// 設計113 I-HUB8：タスク連携の日次点検（GAS dailyHealthCheck「タスク」・lbTaskHubDailyCheck）
//   実行: node worker/test/gas-taskhub-check.test.js
//   G1 閉じている（既定）は何も言わない　G2 見回りが30分超止まった・hold・importing 30分超・前日の failed・届かない人・遅れ・上限を warn
//   G3 直すと消える（正常な値で0件）　G4 読めない形は投げる　G5 段の配線（本物のソース）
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
vm.runInContext(pluck(LB, 'lbTaskHubDailyCheck'), ctx);
const f = (st, now) => JSON.parse(JSON.stringify(ctx.lbTaskHubDailyCheck(st, now)));
const NOW = Date.UTC(2026, 11, 21, 1, 0, 0);
const GOOD = { ok: true, mode: 'on', modeSince: NOW - 86400000, movedAt: NOW - 5 * 86400000, lastCronAt: NOW - 4 * 60000, genLag: 0,
  yesterday: { notify: [{ state: 'sent', reason: '', n: 12 }, { state: 'skipped', reason: 'changed', n: 1 }], lineCap: 0, lineCapFull: 0, writeCap: 0 },
  today: { morning: true, lineCap: 0, lineCapFull: 0, writeCap: 0 }, reach: { ok: 4 }, live: { total: 3 } };

ok('G1 閉じている（既定）は何も言わない', f({ ok: true, mode: 'closed' }, NOW).length === 0);
ok('G3 正常な値は0件', f(GOOD, NOW).length === 0, JSON.stringify(f(GOOD, NOW)));
const w = (o) => f({ ...GOOD, ...o }, NOW);
ok('G2-1 ★見回りが31分止まった', w({ lastCronAt: NOW - 31 * 60000 }).some((x) => /見回りが止まっている（最後に走ってから 31分）/.test(x.detail)));
ok('G2-1b 見回りの記録が無い', w({ lastCronAt: null }).some((x) => /記録なし/.test(x.detail)));
ok('G2-2 ★hold は日数つきで warn（静かに止めない）', w({ mode: 'hold', modeSince: NOW - 3 * 86400000 }).some((x) => /保留中.*3日目/.test(x.detail)));
ok('G2-3 importing が31分', w({ mode: 'importing', movedAt: NOW - 31 * 60000 }).some((x) => /写しが終わっていない（31分）/.test(x.detail)));
ok('G2-3b importing が10分は言わない', !w({ mode: 'importing', movedAt: NOW - 10 * 60000 }).some((x) => /写し/.test(x.detail)));
const fl = w({ yesterday: { ...GOOD.yesterday, notify: [{ state: 'failed', reason: 'http_401', n: 3 }, { state: 'failed', reason: 'expired', n: 1 }] } });
ok('G2-4 ★前日の failed を理由別に（4件）', fl.some((x) => x.count === 4 && /http_401 3/.test(x.detail) && /expired 1/.test(x.detail)), JSON.stringify(fl));
ok('G2-5 届かない人', w({ reach: { ok: 2, not_friend: 1, no_line_id: 1 } }).some((x) => x.count === 2 && /届かない人 2人/.test(x.detail)));
ok('G2-6 回の作成の遅れ（2日）', w({ genLag: 2 }).some((x) => /2日遅れ/.test(x.detail)));
ok('G2-7 即時の上限', w({ today: { ...GOOD.today, lineCap: 2 } }).some((x) => /即時の上限/.test(x.detail)));
ok('G2-8 ★枠を使い切った', w({ yesterday: { ...GOOD.yesterday, lineCapFull: 1 } }).some((x) => /月の枠を使い切った/.test(x.detail)));
ok('G2-9 書き込みの上限', w({ today: { ...GOOD.today, writeCap: 1 } }).some((x) => /1日の上限/.test(x.detail)));
const sc = w({ mode: 'owner', yesterday: { ...GOOD.yesterday, notify: [{ state: 'skipped', reason: 'scope', n: 3 }, { state: 'skipped', reason: 'changed', n: 2 }] } });
ok('G2-11 ★前日の skipped(scope) を数で出す（changed は数えない）', sc.some((x) => x.count === 3 && /範囲の外の人宛て.*3件.*owner/.test(x.detail)), JSON.stringify(sc));
ok('G2-10 詳細に名前・ID が無い（数と理由だけ）', !/U_|C\d|t1/.test(JSON.stringify(fl)));
let threw = false; try { f({ ok: false }, NOW); } catch (_) { threw = true; }
ok('G4 ★読めない形は投げる（0件と言わない）', threw);
const seg = LB.slice(LB.indexOf("_step('タスク');"), LB.indexOf("_done('タスク');"));
ok('G5-1 段が ?taskhub=1 を読み lbTaskHubDailyCheck に渡す', /_edgeQuotaStatus\('\?taskhub=1'\)/.test(seg) && /lbTaskHubDailyCheck\(/.test(seg));
ok('G5-2 段が taskhub_warn と taskhub_check_fail を add する', /add\('taskhub_warn', 'タスク'/.test(seg) && /add\('taskhub_check_fail', 'タスク'/.test(seg));
ok('G5-3 段はまとめの LINE の段の後', LB.indexOf("_step('タスク');") > LB.indexOf("_done('まとめのLINE');"));
console.log(`${fail ? '❌' : '✅'} タスク連携の日次点検（設計113・GAS） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
