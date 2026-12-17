// 設計72 段C：統合のときの体の記録の付け替え（/body/reassign・見回り・I-LW14）・2026-12-01
//   実行: node worker/test/body-reassign.test.js
//   D1 は本物の SQLite（全 migration）。入口（worker.fetch の /body/reassign）と見回り（runReassignCron）から通す
//   ★会員・LINE ID・鍵はすべて架空の値
import worker from '../src/index.js';
import { runReassignCron, _rdeps, REASSIGN_STUCK_MS } from '../src/routes/body-reassign.js';
import { makeEnv } from './_line-harness.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const W = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }
let T = 1796083200000;
_rdeps.now = () => T;

function fresh() {
  const env = makeEnv();
  const d = env._db;
  const cust = (id, line, cs) => d.prepare(`INSERT INTO customers (customer_id, name, line_user_id, contract_status, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`).run(id, '見本' + id, line, cs);
  cust('A', 'U_LINE_A', 'active'); cust('B', null, 'active'); cust('C', null, 'active'); cust('D', null, 'active'); cust('X', 'U_LINE_X', 'active');
  return env;
}
const meas = (env, cid, origin, n = 1) => { for (let i = 0; i < n; i++) env._db.prepare(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, origin_key, sheet_order, weight_kg, entered_by, created_at, updated_at, rev) VALUES (?, '2026-11-30', 'self', ?, ?, ?, 70, 'line', 1, 1, 1)`).run(cid, origin, origin === 'sheet' ? 'fz:' + cid + ':' + i + ':' + Math.random() : null, origin === 'sheet' ? i : null); };
const goal = (env, cid) => env._db.prepare(`INSERT INTO body_goals (customer_id, kind, origin, updated_at) VALUES (?, 'meal_goal', 'd1', 1)`).run(cid);
const cnt = (env, cid, origin = 'd1') => env._db.prepare(`SELECT COUNT(*) AS n FROM body_measurements WHERE customer_id = ? AND origin = ?`).get(cid, origin).n;
const q = (env) => env._db.prepare(`SELECT id, from_cid AS f, to_cid AS t, kind, state, moved, line_mac FROM body_reassign_queue ORDER BY id`).all().map((r) => ({ ...r }));
async function call(env, body, secret = 'TEST-INGEST') {
  const res = await worker.fetch(new Request('https://w.example/body/reassign', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': secret }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  let j = null; try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...(j || {}) };
}

// ---------------- R1 積む
{
  const env = fresh();
  ok('R1-1 合言葉が違えば 403', (await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: 'U_LINE_A' }, 'nope')).status === 403);
  const lag = await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: 'U_LINE_OTHER' });
  ok('R1-2 ★シートの LINE と D1 の from の LINE が違えば積まない（D1_LAG）', lag.ok === false && lag.code === 'D1_LAG' && q(env).length === 0);
  const lag2 = await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: '' });
  ok('R1-3 ★シートは空・D1 には LINE が残る（逆向きの遅れ）も D1_LAG', lag2.code === 'D1_LAG' && q(env).length === 0);
  const sk = await call(env, { kind: 'link', from: 'B', to: 'C', lineUserId: '' });
  ok('R1-4 LINE の無い行同士の link は積まない（skip）', sk.ok === true && sk.skip === true && q(env).length === 0);
  const mm = await call(env, { kind: 'members', from: 'B', to: 'C', lineUserId: '' });
  ok('R1-5 ★LINE の無い mergeMembers は空の印で積む', mm.ok === true && mm.queued === true && q(env).length === 1 && q(env)[0].line_mac === '');
  const ok1 = await call(env, { kind: 'link', from: 'A', to: 'D', lineUserId: 'U_LINE_A' });
  const row = q(env).find((r) => r.f === 'A');
  ok('R1-6 一致したら積み、LINE ID は置かず印（64桁）だけ', ok1.queued === true && /^[0-9a-f]{64}$/.test(row.line_mac) && !JSON.stringify(q(env)).includes('U_LINE_A'));
  const dup = await call(env, { kind: 'link', from: 'A', to: 'D', lineUserId: 'U_LINE_A' });
  ok('R1-7 同じ依頼は開いた行に合流（1行のまま）', dup.ok === true && dup.merged === true && q(env).filter((r) => r.f === 'A').length === 1);
  const br = await call(env, { kind: 'link', from: 'A', to: 'C', lineUserId: 'U_LINE_A' });
  ok('R1-8 ★同じ from を別の行き先へ統合する依頼は拒む（枝分かれ）', br.ok === false && br.code === 'CONFLICT' && q(env).filter((r) => r.f === 'A').length === 1);
  const kc = await call(env, { kind: 'members', from: 'A', to: 'D', lineUserId: 'U_LINE_A' });
  ok('R1-9 ★種類の違う依頼は合流しない（CONFLICT）', kc.ok === false && kc.code === 'CONFLICT');
  const nf = await call(env, { kind: 'members', from: 'B', to: 'NOPE', lineUserId: '' });
  ok('R1-10 行き先が名簿に無ければ積まない', nf.code === 'TO_NOT_FOUND');
  const cx = await call(env, { cancel: true, from: 'A', to: 'D' });
  ok('R1-11 取り消し（open のときだけ cancelled）', cx.ok === true && cx.cancelled === 1 && q(env).find((r) => r.f === 'A').state === 'cancelled');
  const re = await call(env, { kind: 'link', from: 'A', to: 'C', lineUserId: 'U_LINE_A' });
  ok('R1-12 取り消した後は別の行き先も積める（cancelled は枝分かれに数えない）', re.queued === true);
  ok('R1-13 形の違う ID・同じ ID は 400', (await call(env, { kind: 'link', from: 'A A', to: 'B', lineUserId: '' })).status === 400 && (await call(env, { kind: 'link', from: 'A', to: 'A', lineUserId: '' })).status === 400);
}

// ---------------- R2 見回りが移す（link）
{
  const env = fresh();
  meas(env, 'A', 'd1', 2); meas(env, 'A', 'sheet', 1); goal(env, 'A');
  env._db.prepare(`INSERT INTO line_body_state (k, v, expires_at) VALUES ('await:A', 'w', ?)`).run(T + 99999);
  await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: 'U_LINE_A' });
  let r = await runReassignCron(env, T);
  ok('R2-1 ★押し出しの前（D1 の A にまだ LINE）は移さない', r.moved === 0 && cnt(env, 'A') === 2 && q(env)[0].state === 'open');
  //   押し出しで LINE が A から B へ移った
  env._db.exec(`UPDATE customers SET line_user_id = NULL WHERE customer_id = 'A'`);
  env._db.exec(`UPDATE customers SET line_user_id = 'U_LINE_A' WHERE customer_id = 'B'`);
  r = await runReassignCron(env, T);
  ok('R2-2 ★LINE が移った後に移す：d1 の行と目標だけ・sheet の行は動かさない・件数を同じ batch で', r.moved === 1 && cnt(env, 'A') === 0 && cnt(env, 'B') === 2 && cnt(env, 'A', 'sheet') === 1
     && env._db.prepare(`SELECT COUNT(*) AS n FROM body_goals WHERE customer_id = 'B'`).get().n === 1 && q(env)[0].state === 'done' && q(env)[0].moved === 3, JSON.stringify(q(env)));
  ok('R2-3 from の待ちを消す', !env._db.prepare(`SELECT 1 FROM line_body_state WHERE k = 'await:A'`).get());
  r = await runReassignCron(env, T);
  ok('R2-4 2回目は何もしない（done）', r.moved === 0 && cnt(env, 'B') === 2);
}
{
  const env = fresh();
  meas(env, 'A', 'd1', 1);
  await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: 'U_LINE_A' });
  //   LINE は A から外れたが、移った先が B ではない（取り違え）
  env._db.exec(`UPDATE customers SET line_user_id = NULL WHERE customer_id = 'A'`);
  env._db.exec(`UPDATE customers SET line_user_id = 'U_LINE_A' WHERE customer_id = 'C'`);
  let r = await runReassignCron(env, T);
  ok('R2-5 ★to の LINE が積んだときの印と違えば移さない', r.moved === 0 && cnt(env, 'A') === 1);
  T += REASSIGN_STUCK_MS + 1;
  r = await runReassignCron(env, T);
  ok('R2-6 1時間たっても移せなければ stuck を数える', r.stuck === 1);
  T -= REASSIGN_STUCK_MS + 1;
}

// ---------------- R3 見回りが移す（members）
{
  const env = fresh();
  meas(env, 'B', 'd1', 2);
  await call(env, { kind: 'members', from: 'B', to: 'C', lineUserId: '' });
  let r = await runReassignCron(env, T);
  ok('R3-1 ★from が統合済みになる前は移さない', r.moved === 0 && cnt(env, 'B') === 2);
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'B'`);
  r = await runReassignCron(env, T);
  ok('R3-2 from が統合済み・to が在れば移す', r.moved === 1 && cnt(env, 'C') === 2 && cnt(env, 'B') === 0);
}
{
  const env = fresh();
  meas(env, 'A', 'd1', 1);
  await call(env, { kind: 'members', from: 'A', to: 'C', lineUserId: 'U_LINE_A' });
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'A'`);
  env._db.exec(`UPDATE customers SET contract_status = 'active', line_user_id = 'U_LINE_A2' WHERE customer_id = 'A'`);
  const r = await runReassignCron(env, T);
  ok('R3-3 ★from に有効な LINE の紐付けが残っていれば移さない（同じ batch の見張り）', r.moved === 0 && cnt(env, 'A') === 1);
}

{
  const env = fresh();
  meas(env, 'A', 'd1', 1);
  await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: 'U_LINE_A' });
  //   LINE は B へ移った（証拠は満たす）が、A に別の LINE が紐付いて active のまま
  env._db.exec(`UPDATE customers SET line_user_id = 'U_LINE_A2' WHERE customer_id = 'A'`);
  env._db.exec(`UPDATE customers SET line_user_id = 'U_LINE_A' WHERE customer_id = 'B'`);
  const r = await runReassignCron(env, T);
  ok('R3-4 ★証拠を満たしても from に有効な LINE が紐付いていれば移さない（見張り①）', r.moved === 0 && cnt(env, 'A') === 1);
}
for (const [cs, want, label] of [['expired', 0, 'R3-5 ★from が契約終了（expired）でも LINE が紐付いていれば移さない（2026-12-15 から契約終了の会員にも LINE の書き込みが着地する）'],
                                 ['休会', 0, 'R3-6 from が休会でも同じく移さない'],
                                 ['退会', 1, 'R3-7 from が退会なら LINE の書き込みは着地しない＝移す']]) {
  const env = fresh();
  meas(env, 'A', 'd1', 1);
  await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: 'U_LINE_A' });
  env._db.exec(`UPDATE customers SET line_user_id = 'U_LINE_A2', contract_status = '${cs}' WHERE customer_id = 'A'`);
  env._db.exec(`UPDATE customers SET line_user_id = 'U_LINE_A' WHERE customer_id = 'B'`);
  const r = await runReassignCron(env, T);
  ok(label, r.moved === want, JSON.stringify(r));
}

// ---------------- R4 並行・連鎖
{
  const env = fresh();
  meas(env, 'B', 'd1', 3);
  await call(env, { kind: 'members', from: 'B', to: 'C', lineUserId: '' });
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'B'`);
  const [a, b] = await Promise.all([runReassignCron(env, T), runReassignCron(env, T)]);
  ok('R4-1 ★同時に2本の見回り：移すのは1本だけ・件数は上書きされない', a.moved + b.moved === 1 && cnt(env, 'C') === 3 && q(env)[0].moved === 3, JSON.stringify([a, b, q(env)]));
}
{
  const env = fresh();
  for (const id of ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7']) env._db.prepare(`INSERT INTO customers (customer_id, name, contract_status, created_at, updated_at) VALUES (?, ?, 'active', 1, 1)`).run(id, id);
  //   過去の統合 B→E1→…→E7（7段・すべて done）
  const chain = ['B', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7'];
  for (let i = 0; i < chain.length - 1; i++) env._db.prepare(`INSERT INTO body_reassign_queue (from_cid, to_cid, mode, kind, line_mac, state, created_at) VALUES (?, ?, 'all', 'members', '', 'done', 1)`).run(chain[i], chain[i + 1]);
  meas(env, 'D', 'd1', 1);
  await call(env, { kind: 'members', from: 'D', to: 'B', lineUserId: '' });
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'D'`);
  const r = await runReassignCron(env, T);
  ok('R4-2 ★行き先は done の統合を終わりまで辿る（7段の先 E7 へ）', r.moved === 1 && cnt(env, 'E7') === 1 && cnt(env, 'D') === 0);
}
{
  const env = fresh();
  env._db.prepare(`INSERT INTO body_reassign_queue (from_cid, to_cid, mode, kind, line_mac, state, created_at) VALUES ('B', 'C', 'all', 'members', '', 'done', 1), ('C', 'B', 'all', 'members', '', 'done', 1)`).run();
  meas(env, 'D', 'd1', 1);
  await call(env, { kind: 'members', from: 'D', to: 'B', lineUserId: '' });
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'D'`);
  const r = await runReassignCron(env, T);
  ok('R4-3 ★輪は移さない（stuck）', r.moved === 0 && r.stuck === 1 && cnt(env, 'D') === 1);
}
{
  const env = fresh();
  meas(env, 'B', 'd1', 1);
  await call(env, { kind: 'members', from: 'B', to: 'C', lineUserId: '' });
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'B'`);
  //   辿った後・移す batch の前に、終わり C が別の統合で D へ移った
  env._blockRe = /INSERT INTO line_guard/;
  const p = runReassignCron(env, T);
  for (let i = 0; i < 500 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x));
  env._db.prepare(`INSERT INTO body_reassign_queue (from_cid, to_cid, mode, kind, line_mac, state, created_at) VALUES ('C', 'D', 'all', 'members', '', 'done', 1)`).run();
  env._unblock();
  const r = await p;
  ok('R4-4 ★辿った後に終わりが統合されたら巻き戻す（移さない）', r.moved === 0 && cnt(env, 'B') === 1 && q(env)[0].state === 'open');
  const r2 = await runReassignCron(env, T);
  ok('R4-5 次の見回りで正しい終わり（D）へ', r2.moved === 1 && cnt(env, 'D') === 1);
}
{
  const env = fresh();
  env._db.exec(`INSERT INTO customers (customer_id, name, line_user_id, contract_status, created_at, updated_at) VALUES ('Y', 'Y', '', 'active', 1, 1)`);
  meas(env, 'Y', 'd1', 1);
  await call(env, { kind: 'members', from: 'Y', to: 'C', lineUserId: '' });
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'Y'`);
  const r = await runReassignCron(env, T);
  ok('R4-6 空文字の LINE ID は「紐付け無し」と扱う', r.moved === 1 && cnt(env, 'C') === 1);
}

{
  const env = fresh();
  meas(env, 'B', 'd1', 1);
  await call(env, { kind: 'members', from: 'B', to: 'C', lineUserId: '' });
  env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'B'`);
  env._blockRe = /INSERT INTO line_guard/;
  const p = runReassignCron(env, T);
  for (let i = 0; i < 500 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x));
  //   その間に別の見回りが取って移し終え、その後で B に d1 の行が1つ増えた
  env._db.exec(`UPDATE body_reassign_queue SET state = 'done', token = 'other', moved = 1 WHERE from_cid = 'B'`);
  env._db.exec(`UPDATE body_measurements SET customer_id = 'C' WHERE customer_id = 'B'`);
  meas(env, 'B', 'd1', 1);
  env._unblock();
  const r = await p;
  ok('R4-7 ★取れなかった見回りは何も動かさない（後から増えた行・件数・待ちに触らない）', r.moved === 0 && cnt(env, 'B') === 1 && q(env)[0].moved === 1, JSON.stringify(q(env)));
}

{
  const env = fresh();
  meas(env, 'A', 'd1', 1);
  await call(env, { kind: 'link', from: 'A', to: 'B', lineUserId: 'U_LINE_A' });
  //   A→B が開いている間に、B→C の統合（link）が先に終わった：LINE は A→B→C と移り、いまは C に在る
  env._db.prepare(`INSERT INTO body_reassign_queue (from_cid, to_cid, mode, kind, line_mac, state, created_at) VALUES ('B', 'C', 'all', 'link', 'x', 'done', 1)`).run();
  env._db.exec(`UPDATE customers SET line_user_id = NULL WHERE customer_id = 'A'`);
  env._db.exec(`UPDATE customers SET line_user_id = 'U_LINE_A' WHERE customer_id = 'C'`);
  const r = await runReassignCron(env, T);
  ok('R4-8 ★link の連鎖（A→B が開いている間に B→C が済んだ）でも、LINE の在る先を証拠にして終わり C へ移す', r.moved === 1 && cnt(env, 'C') === 1 && cnt(env, 'A') === 0, JSON.stringify(r));
}

// ---------------- R5 地図
{
  const MIG = readFileSync(join(W, 'migrations/0045_line_body_members.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('R5-1 0045 は CREATE … IF NOT EXISTS だけ（ALTER しない）', !/ALTER\s+TABLE/i.test(MIG) && (MIG.match(/CREATE (UNIQUE )?(TABLE|INDEX)/g) || []).length === (MIG.match(/CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS/g) || []).length);
  const DOC = readFileSync(join(W, '..', 'ops/MODEL.md'), 'utf8');
  ok('R5-2 地図に I-LW11〜I-LW14', ['I-LW11', 'I-LW12', 'I-LW13', 'I-LW14'].every((k) => DOC.includes('| ' + k + ' |')));
}

console.log(`\n${fail ? '❌' : '✅'} 段C 統合のときの体の記録の付け替え 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
