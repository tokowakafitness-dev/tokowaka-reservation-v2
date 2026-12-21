// 設計113 §8・I-HUB9：既存の共通タスク（shared_tasks）の写しと、古い窓口の切り替え（入口から・本物の SQLite）
//   ・写しは何度流しても同じ・行の数が合う・member の行は写さず数える・前月の未済が open で戻る
//   ・印 hubMoved の後は古い窓口の5つの書き込みが1行も入らない（印の確かめが同じ1文の中＝割り込みでも入らない）
//   ・写しの途中で止まっても古い読み出しに出続ける（importing）
//   実行: node worker/test/task-hub-import.test.js
import { setup } from './karte-sqlite-env.mjs';
import { runTaskHubCron, importLegacy } from '../src/routes/task-hub.js';
import { ymdJst, jstMs } from '../src/lib/task-hub.js';
import { monthKeyJst, addMonths } from '../src/lib/pay-due.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const S = setup();
const { env, d, call, crid, q1, qa } = S;
const qn = (sql, ...a) => Number(q1(sql, ...a).n);
env.PAY = 'on'; env.PAY_TRAINER = 'on';
const NOW = Date.now(), CUR = monthKeyJst(NOW), PREV = addMonths(CUR, -1);
const NOON = jstMs(ymdJst(NOW), 12);

// ---- 古い窓口で作る（印の前）
const a = await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: '見本の毎月その一', scope: 'every', clientReqId: crid() });
const b = await call('U_OWN', 'p_taskSave', { customerId: 'C2', monthKey: CUR, body: '見本の今月だけ', scope: 'month', clientReqId: crid() });
const del = await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: '見本の消すもの', scope: 'month', clientReqId: crid() });
await call('U_OWN', 'p_taskDelete', { taskId: del.taskId, rev: 1, clientReqId: crid() });
//   a は前月から（前月は済にしていない＝今の欠点で見えなくなっていた回）・今月は済
d.prepare('UPDATE shared_tasks SET valid_from = ? WHERE task_id = ?').run(PREV + '-01', a.taskId);
ok('前提：今月の済', (await call('U_t1', 'p_taskDone', { taskId: a.taskId, done: true, clientReqId: crid() })).status === 200);
d.prepare(`INSERT INTO shared_tasks (task_id, customer_id, audience, recurrence, author_role, author_id, body, valid_from, valid_to, rev, created_at, updated_at, req_id)
  VALUES ('tm1', 'C1', 'member', 'monthly', 'owner', 'OWN', '見本の会員向け', ?, NULL, 1, 1, 1, 'r-tm1')`).run(CUR + '-01');

// ---- 印を置く（TASK_HUB=on の最初の見回り）→ importing
env.TASK_HUB = 'on';
await runTaskHubCron(env, NOON);
ok('印 hubMoved を置いた・まだ写していない', qn(`SELECT COUNT(*) AS n FROM sync_state WHERE key = 'hubMoved'`) === 1 && qn('SELECT COUNT(*) AS n FROM hub_tasks') === 0);
ok('importing：b は古い読み出しに出る（消えない）', (await call('U_t2', 'p_popup', { customerId: 'C2' })).tasks.some((t) => t.taskId === b.taskId));
ok('importing：t_* は 503', (await call('U_OWN', 't_home')).code === 'TASK_HUB_IMPORTING');

// ---- 写しを途中で止めた形（関数を直接・Done を置く前に例外）
{
  const real = env.DB.batch.bind(env.DB);
  let n = 0;
  env.DB.batch = async (st) => { if (++n === 2) throw new Error('D1_ERROR'); return real(st); };
  let threw = false;
  try { await importLegacy(env, NOON); } catch (_) { threw = true; }
  env.DB.batch = real;
  ok('途中で止まると Done は置かれない', threw && qn(`SELECT COUNT(*) AS n FROM sync_state WHERE key = 'hubImportDone'`) === 0);
  ok('途中で止まっても古い読み出しに出続ける', (await call('U_t2', 'p_popup', { customerId: 'C2' })).tasks.some((t) => t.taskId === b.taskId));
}
await runTaskHubCron(env, NOON);
const n1 = { t: qn('SELECT COUNT(*) AS n FROM hub_tasks'), o: qn('SELECT COUNT(*) AS n FROM hub_occ'), e: qn('SELECT COUNT(*) AS n FROM hub_events') };
await importLegacy(env, NOON);   // 2回目
const n2 = { t: qn('SELECT COUNT(*) AS n FROM hub_tasks'), o: qn('SELECT COUNT(*) AS n FROM hub_occ'), e: qn('SELECT COUNT(*) AS n FROM hub_events') };
ok('写しは何度流しても同じ', JSON.stringify(n1) === JSON.stringify(n2), JSON.stringify([n1, n2]));
ok('生きた行（trainer）だけ写す：a・b の2件（消した・member は写さない）', n1.t === 2 && qn(`SELECT COUNT(*) AS n FROM hub_tasks WHERE task_id IN (?, ?)`, a.taskId, b.taskId) === 2);
ok('member の行は数える（import_skipped）', qn(`SELECT COALESCE(SUM(n), 0) AS n FROM hub_stat WHERE key = 'import_skipped'`) >= 1);
ok('a の回：前月と今月の2つ', qn('SELECT COUNT(*) AS n FROM hub_occ WHERE task_id = ?', a.taskId) === 2);
ok('★前月の未済が open で戻る（月をまたいでも消えない）', q1(`SELECT state FROM hub_occ WHERE task_id = ? AND occ_key = ?`, a.taskId, PREV).state === 'open');
ok('今月の生きた済は done（閉じている）で写る', q1(`SELECT state, closed_at FROM hub_occ WHERE task_id = ? AND occ_key = ?`, a.taskId, CUR).state === 'done');
ok('担当は会員の今の担当', q1(`SELECT assignee_id FROM hub_occ WHERE task_id = ? AND occ_key = ?`, a.taskId, PREV).assignee_id === 't1');
ok('Done の後：古い読み出しにタスクが出ない', (await call('U_t2', 'p_popup', { customerId: 'C2' })).tasks.length === 0);
const h = await call('U_t1', 't_list', { view: 'mine' });
ok('Done の後：前月の回が t1 の一覧に出る', h.status === 200 && h.items.some((x) => x.taskId === a.taskId && x.state === 'open'), JSON.stringify(h).slice(0, 300));

// ---- 印の後の古い窓口：5つの書き込みが1行も入らない（入口の早道を通り過ぎた後に印が入った割り込みでも）
//   印を一度外し、各書き込みの文の直前に印を差し込む（env._hook）＝同じ1文の中の確かめだけが守る
async function raced(label, fn, re) {
  d.exec(`DELETE FROM sync_state WHERE key IN ('hubMoved', 'hubImportDone')`);
  const before = { s: qn('SELECT COUNT(*) AS n FROM shared_tasks'), m: qn('SELECT COUNT(*) AS n FROM shared_task_marks'), rv: qn('SELECT SUM(rev) AS n FROM shared_tasks') };
  let hit = false;
  env._hook = (q, args) => { if (!hit && re.test(q)) { hit = true; return [[`INSERT OR IGNORE INTO sync_state (key, synced_at, rows, ok) VALUES ('hubMoved', 1, 0, 1)`, []], [q, args]]; } return null; };
  const r = await fn();
  env._hook = null;
  const after = { s: qn('SELECT COUNT(*) AS n FROM shared_tasks'), m: qn('SELECT COUNT(*) AS n FROM shared_task_marks'), rv: qn('SELECT SUM(rev) AS n FROM shared_tasks') };
  ok(`割り込み：${label} は 409 TASK_MOVED・何も書かない`, hit && r.status === 409 && r.detail === 'TASK_MOVED' && JSON.stringify(before) === JSON.stringify(after), JSON.stringify([hit, r, before, after]));
}
delete env.TASK_HUB;   // 写しの見回りを走らせない（印は検査が置く）
d.exec(`DELETE FROM sync_state WHERE key IN ('hubMoved', 'hubImportDone')`);
const c = await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: '見本の割り込み用', scope: 'month', clientReqId: crid() });
await raced('taskSave の INSERT', () => call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: 'x', scope: 'month', clientReqId: crid() }), /INSERT INTO shared_tasks/);
await raced('taskSave の UPDATE', () => call('U_OWN', 'p_taskSave', { taskId: c.taskId, rev: 1, body: 'y', clientReqId: crid() }), /UPDATE shared_tasks SET body/);
await raced('taskDone の done', () => call('U_t1', 'p_taskDone', { taskId: c.taskId, done: true, clientReqId: crid() }), /INSERT INTO shared_task_marks/);
d.exec(`DELETE FROM sync_state WHERE key IN ('hubMoved', 'hubImportDone')`);
ok('前提：済にしておく（取り消しの割り込みのため）', (await call('U_t1', 'p_taskDone', { taskId: c.taskId, done: true, clientReqId: crid() })).status === 200);
await raced('taskDone の undo', () => call('U_t1', 'p_taskDone', { taskId: c.taskId, done: false, clientReqId: crid() }), /INSERT INTO shared_task_marks/);
await raced('taskDelete の UPDATE', () => call('U_OWN', 'p_taskDelete', { taskId: c.taskId, rev: 1, clientReqId: crid() }), /UPDATE shared_tasks SET deleted_at/);
d.exec(`DELETE FROM sync_state WHERE key IN ('hubMoved', 'hubImportDone')`);
ok('印が無い間は古い窓口が今どおり動く（作る）', (await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: '見本の印なし', scope: 'month', clientReqId: crid() })).status === 200);

console.log(`\n${fail ? '❌' : '✅'} タスク連携・既存のタスクの写し（設計113 I-HUB9） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
