// 設計77 過去の体重の取り込み（作業依頼 bodyImport / bodyImportUndo）を入口から通す。
//   本物の SQLite（node:sqlite）に schema＋migrations を流し、worker.fetch で
//   POST /jobs（登録・Actions の役）→ POST /jobs/<id>/run（CEO の役）を通す。表は tools/body-import.mjs で作る。
//   ★値はすべて架空（会員 C0001〜・体重は作り物）
//   実行: node worker/test/body-import.test.js
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';
import { bodyLive } from '../src/routes/body.js';
import { buildFile, newKey, newRid, jobFor, parseTsv, assertOutsideRepo } from '../../tools/body-import.mjs';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');
const SECRET = 'TEST-SECRET';
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const sha = (b) => createHash('sha256').update(b).digest('hex');

function makeEnv({ verified = true } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
  for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
  }
  const exec = (q, args, how) => {
    const st = db.prepare(q);
    if (how === 'first') { const r = st.get(...args); return r === undefined ? null : Object.assign({}, r); }
    if (how === 'all') return { results: st.all(...args).map((r) => Object.assign({}, r)) };
    const r = st.run(...args); return { meta: { changes: Number(r.changes) } };
  };
  const env = { SHARED_SECRET: SECRET, _db: db, _beforeBatch: null };
  env.DB = { prepare(q) { return { _q: q, _args: [], bind(...a) { this._args = a; return this; }, async run() { return exec(q, this._args, 'run'); },
                                   async first() { return exec(q, this._args, 'first'); }, async all() { return exec(q, this._args, 'all'); } }; },
             async batch(stmts) { if (env._beforeBatch) env._beforeBatch(); db.exec('BEGIN'); try { const o = stmts.map((s) => exec(s._q, s._args, 'run')); db.exec('COMMIT'); return o; } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; } } };
  db.exec(`INSERT INTO customers (customer_id, name, contract_status, created_at, updated_at) VALUES
           ('C0001', 'テスト 太郎', 'active', 1, 1), ('C0002', 'テスト 花子', 'expired', 1, 1), ('C0003', 'テスト 次郎', '統合済み', 1, 1)`);
  if (verified) db.exec(`INSERT INTO body_freeze (freeze_id, state, counts_json, hashes_json, started_at) VALUES ('fz20261201', 'verified', '{}', '{}', 100)`);
  db.exec(`INSERT INTO body_freeze (freeze_id, state, counts_json, hashes_json, started_at) VALUES ('fzold0001', 'failed', '{}', '{}', 50)`);
  //   今の凍結の sheet 行（2025-05-01 70.0）・古い凍結の sheet 行（2025-05-02・読み手に見えない）・d1 の行（2025-05-03 71.0）
  db.exec(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, origin_key, sheet_order, weight_kg, created_at, updated_at)
           VALUES ('C0001', '2025-05-01', 'self', 'sheet', 'fz20261201:body_log:0', 0, 70, 1, 1),
                  ('C0001', '2025-05-02', 'self', 'sheet', 'fzold0001:body_log:0', 0, 69, 1, 1)`);
  db.exec(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, weight_kg, entered_by, created_at, updated_at)
           VALUES ('C0001', '2025-05-03', 'self', 'd1', 71, 'line', 1, 1)`);
  return env;
}
const q1 = (env, sql, ...a) => { const r = env._db.prepare(sql).get(...a); return r ? Object.assign({}, r) : null; };
const nImport = (env, live = true) => q1(env, `SELECT COUNT(*) n FROM body_measurements WHERE entered_by = 'import'${live ? ' AND deleted_at IS NULL' : ''}`).n;

async function call(env, path, { method = 'POST', headers = {}, body, duplex } = {}) {
  const init = { method, headers, body }; if (duplex) init.duplex = duplex;
  const res = await worker.fetch(new Request('https://w.example' + path, init), env, {});
  const text = await res.text();
  let j = {}; try { j = JSON.parse(text); } catch (_) {}
  return { status: res.status, text, ...j };
}
async function enqueue(env, op, args, key, rid = newRid()) {
  const job = jobFor(op, rid, args, key);
  const r = await call(env, '/jobs', { headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': SECRET },
    body: JSON.stringify({ action: 'enqueue', op: job.op, requestId: job.requestId, args: job.args }) });
  return { rid, r };
}
const run = (env, rid, key, file, commit) => call(env, `/jobs/${rid}/run${commit ? '?commit=1' : ''}`,
  { headers: { 'X-Job-Read-Key': key, 'Content-Type': 'application/json' }, body: file });
async function prepared(env, rows, write = true) {
  const key = newKey(), file = buildFile(rows);
  const args = { dh: sha(file) }; if (write) args.write = true;
  const { rid, r } = await enqueue(env, 'bodyImport', args, key);
  return { rid, key, file, enq: r };
}

const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const FUTURE = new Date(Date.now() + 9 * 3600000 + 3 * 86400000).toISOString().slice(0, 10);

// ================= 1. 登録と認可 =================
{
  const env = makeEnv();
  const key = newKey();
  const bad = await enqueue(env, 'bodyImport', { dh: 'a'.repeat(64), rows: [] }, key);
  ok('1-1 bodyImport の args に表（rows 等）を載せた登録は断る', bad.r.status === 400 && bad.r.code === 'BAD_ARGS', bad.r.text);
  const bad2 = await enqueue(env, 'bodyImport', { dh: 'a'.repeat(64), write: 'yes' }, key);
  ok('1-2 write が真偽値でない登録は断る', bad2.r.status === 400);
  const bad3 = await enqueue(env, 'bodyImportUndo', { batch: 'x' }, key);
  ok('1-3 取り消しの batch の形が違えば断る', bad3.r.status === 400);

  const rows = [{ c: 'C0001', d: '2025-06-01', w: 70.4, f: 21.5, s: 'inbody' }];
  const p = await prepared(env, rows);
  ok('1-4 正しい形は登録できる', p.enq.status === 200, p.enq.text);
  const r0 = await run(env, p.rid, 'zz', p.file);
  ok('1-5 鍵の形が違えば 403 NO_READ_KEY', r0.status === 403 && r0.code === 'NO_READ_KEY');
  const r1 = await run(env, p.rid, newKey(), p.file);
  ok('1-6 鍵が違えば 403 FORBIDDEN', r1.status === 403 && r1.code === 'FORBIDDEN');
  const tampered = buildFile([{ c: 'C0001', d: '2025-06-01', w: 99, f: null, s: 'self' }]);
  const r2 = await run(env, p.rid, p.key, tampered);
  ok('1-7 ★マージした job.json のハッシュと違う表は 403 HASH_MISMATCH（鍵が正しくても）', r2.status === 403 && r2.code === 'HASH_MISMATCH');
  ok('1-8 ここまで1行も入っていない', nImport(env) === 0);
  const r3 = await call(env, `/jobs/${p.rid}/run`, { method: 'GET', headers: { 'X-Job-Read-Key': p.key } });
  ok('1-9 GET は 405', r3.status === 405);
  //   GAS の claim には渡さない
  const c1 = await call(env, '/jobs', { headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': SECRET }, body: JSON.stringify({ action: 'claim' }) });
  ok('1-10 ★GAS の claim は Worker の作業を受け取らない', c1.status === 200 && c1.job === null, c1.text);
  await enqueue(env, 'audit', {}, newKey());
  const c2 = await call(env, '/jobs', { headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': SECRET }, body: JSON.stringify({ action: 'claim' }) });
  ok('1-11 ほかの作業は今までどおり受け取れる', c2.job && c2.job.op === 'audit', c2.text);
  //   write の無い依頼は dry-run だけ
  const nw = await prepared(env, rows, false);
  const w0 = await run(env, nw.rid, nw.key, nw.file, true);
  ok('1-12 ★write の無い依頼の commit は 403 WRITE_NOT_ALLOWED', w0.status === 403 && w0.code === 'WRITE_NOT_ALLOWED');
  const w1 = await run(env, nw.rid, nw.key, nw.file, false);
  ok('1-13 write の無い依頼でも dry-run はできる', w1.status === 200 && w1.result.ok === 1 && nImport(env) === 0, w1.text);
  ok('1-14 ★write の無い依頼は dry-run で閉じる（待機の枠をふさがない）', q1(env, `SELECT status FROM jobs WHERE request_id = ?`, nw.rid).status === 'done');
  const g14 = await call(env, `/jobs/${nw.rid}`, { method: 'GET', headers: { 'X-Job-Read-Key': nw.key } });
  ok('1-14b 閉じた dry-run の結果は鍵つきの GET で読める', g14.job && g14.job.status === 'done' && JSON.parse(g14.job.result).ok === 1, g14.text);
  const again14 = await run(env, nw.rid, nw.key, nw.file);
  ok('1-14c 閉じた依頼の2回目は ALREADY_DONE', again14.status === 409 && again14.code === 'ALREADY_DONE');
  //   閉じる更新が失敗したら成功と言わない
  const nwF = await prepared(env, rows, false);
  const realPrep = env.DB.prepare;
  env.DB.prepare = function (q) { if (/SET status = 'done', finished_at = \?, result = \? WHERE request_id = \? AND status = 'pending'/.test(q)) throw new Error('D1 down'); return realPrep.call(this, q); };
  const f14 = await run(env, nwF.rid, nwF.key, nwF.file);
  env.DB.prepare = realPrep;
  ok('1-14d ★閉じる更新が失敗したら 500 JOB_CLOSE_FAILED（200 を返さない）', f14.status === 500 && f14.code === 'JOB_CLOSE_FAILED', f14.text);
  env._db.exec(`UPDATE jobs SET status = 'done' WHERE request_id = '${nwF.rid}'`);
  const nw2 = await prepared(env, rows, false); await run(env, nw2.rid, nw2.key, nw2.file);
  const nw3 = await prepared(env, rows, false);
  ok('1-15 dry-run だけの依頼を何度出しても登録できる', nw3.enq.status === 200, nw3.enq.text);
  //   本文の上限（Content-Length が無い・偽り・形が違う）
  const big = Buffer.alloc(70 * 1024, 0x20);
  const b1 = await call(env, `/jobs/${p.rid}/run`, { headers: { 'X-Job-Read-Key': p.key }, body: new ReadableStream({ start(c) { c.enqueue(big); c.close(); } }), duplex: 'half' });
  ok('1-16 ★Content-Length の無い 64KB 超の本文は 413（読むのをやめる）', b1.status === 413 && b1.code === 'TOO_LARGE', b1.text);
  const b2 = await call(env, `/jobs/${p.rid}/run`, { headers: { 'X-Job-Read-Key': p.key, 'Content-Length': 'abc' }, body: p.file });
  ok('1-17 Content-Length の形が違えば 413', b2.status === 413, b2.text);
  ok('1-18 上限の検査の後も依頼は pending のまま', q1(env, `SELECT status FROM jobs WHERE request_id = ?`, p.rid).status === 'pending');
}

// ================= 2. 本文の形 =================
{
  const env = makeEnv();
  const mk = async (obj) => { const key = newKey(), file = Buffer.from(JSON.stringify(obj)); const { rid, r } = await enqueue(env, 'bodyImport', { dh: sha(file), write: true }, key);
    if (r.status !== 200) return { code: 'ENQ_' + r.code };
    const o = await run(env, rid, key, file);
    env._db.exec(`UPDATE jobs SET status = 'done' WHERE request_id = '${rid}'`);   // 同じ作業の待機は2つまで＝片付けてから次へ
    return o; };
  const row = { c: 'C0001', d: '2025-06-01', w: 70, f: null, s: 'self' };
  ok('2-1 ★塩が短い表は BAD_FILE（公開のハッシュから総当たりで戻させない）', (await mk({ v: 1, salt: 'abcd', rows: [row] })).code === 'BAD_FILE');
  ok('2-2 塩が無い表は BAD_FILE', (await mk({ v: 1, rows: [row] })).code === 'BAD_FILE');
  ok('2-3 外側に知らない鍵があれば BAD_FILE', (await mk({ v: 1, salt: 'a'.repeat(32), rows: [row], x: 1 })).code === 'BAD_FILE');
  ok('2-4 300行を超えたら BAD_FILE', (await mk({ v: 1, salt: 'a'.repeat(32), rows: new Array(301).fill(row) })).code === 'BAD_FILE');
  ok('2-5 0行は BAD_FILE', (await mk({ v: 1, salt: 'a'.repeat(32), rows: [] })).code === 'BAD_FILE');
  const f = buildFile([row]);
  ok('2-6 道具の塩は32桁の16進', /^[0-9a-f]{32}$/.test(JSON.parse(f.toString()).salt));
  ok('2-7 TSV を読む（体脂肪率は空可）', JSON.stringify(parseTsv('C0001\t2025-06-01\t70.2\t\tself\n')) === JSON.stringify([{ c: 'C0001', d: '2025-06-01', w: 70.2, f: null, s: 'self' }]));
}

// ================= 3. 判定・dry-run・commit・冪等 =================
{
  const env = makeEnv();
  const rows = [
    { c: 'C0001', d: '2025-05-01', w: 70, f: null, s: 'self' },     // 0 DUP（今の凍結の sheet と同じ値）
    { c: 'C0001', d: '2025-05-03', w: 72, f: null, s: 'self' },     // 1 SAME_DAY（d1 の行があり値が違う）
    { c: 'C0001', d: '2025-05-02', w: 68.5, f: 20, s: 'inbody' },   // 2 OK（古い凍結の行は読み手に見えない＝飛ばさない）
    { c: 'C0001', d: '2025-05-02', w: 68.5, f: 20, s: 'inbody' },   // 3 FILE_DUP
    { c: 'C0002', d: '2025-04-01', w: 55, f: null, s: 'self' },     // 4 OK（退会した会員の過去も入れられる）
    { c: 'C0003', d: '2025-04-01', w: 60, f: null, s: 'self' },     // 5 MERGED
    { c: 'C9999', d: '2025-04-01', w: 60, f: null, s: 'self' },     // 6 NO_MEMBER
    { c: 'C0001', d: FUTURE, w: 60, f: null, s: 'self' },           // 7 FUTURE
    { c: 'C0001', d: '2014-12-31', w: 60, f: null, s: 'self' },     // 8 TOO_OLD
    { c: 'C0001', d: '2025-04-05', w: 300, f: null, s: 'self' },    // 9 OUT_OF_RANGE
    { c: 'C0001', d: '2025-02-30', w: 60, f: null, s: 'self' },     // 10 BAD_ROW（実在しない日）
    { c: 'C0001', d: '2025-04-06', w: null, f: 20, s: 'self' },     // 11 BAD_ROW（体重なし）
    { c: 'C0001', d: '2025-04-07', w: 60, f: null, s: 'other' },    // 12 BAD_ROW（測定元）
    { c: 'C0002', d: '2025-04-02', w: 55, f: null, s: 'self' },     // 13 FILE_CONFLICT
    { c: 'C0002', d: '2025-04-02', w: 56, f: null, s: 'self' },     // 14 FILE_CONFLICT
    { c: 'C0001', d: TODAY, w: 70.1, f: null, s: 'self' },          // 15 OK（今日）
  ];
  const p = await prepared(env, rows);
  const d = await run(env, p.rid, p.key, p.file);
  const r = d.result || {};
  ok('3-1 dry-run は 200 で何も書かない', d.status === 200 && r.mode === 'dry' && nImport(env) === 0, d.text);
  const codeOf = (i) => (r.detail.find((x) => x.i === i) || {}).r;
  ok('3-2 判定：DUP・SAME_DAY・FILE_DUP', codeOf(0) === 'DUP' && codeOf(1) === 'SAME_DAY' && codeOf(3) === 'FILE_DUP', JSON.stringify(r.detail));
  ok('3-3 判定：MERGED・NO_MEMBER・FUTURE・TOO_OLD・OUT_OF_RANGE', codeOf(5) === 'MERGED' && codeOf(6) === 'NO_MEMBER' && codeOf(7) === 'FUTURE' && codeOf(8) === 'TOO_OLD' && codeOf(9) === 'OUT_OF_RANGE');
  ok('3-4 判定：BAD_ROW（日付・体重なし・測定元）・FILE_CONFLICT', codeOf(10) === 'BAD_ROW' && codeOf(11) === 'BAD_ROW' && codeOf(12) === 'BAD_ROW' && codeOf(13) === 'FILE_CONFLICT' && codeOf(14) === 'FILE_CONFLICT');
  ok('3-5 ★古い凍結の sheet 行（読み手に見えない）では飛ばさない・今日は入れられる', r.ok === 3 && codeOf(2) === undefined && codeOf(15) === undefined, JSON.stringify(r));
  const c = await run(env, p.rid, p.key, p.file, true);
  ok('3-6 ★誤りが1件でもあれば commit は 422 で1行も書かない', c.status === 422 && c.code === 'HAS_ERRORS' && nImport(env) === 0);
  //   結果に氏名・フル ID・体重・日付を出さない
  const all = d.text + c.text;
  ok('3-7 ★結果に氏名・フルの会員ID・体重・日付が無い（下4桁だけ）', !/テスト|C0001|C0002|70\.1|68\.5|2025-|2014-/.test(all) && /\*0001/.test(all), all.slice(0, 300));

  //   誤りを除いた表で書く
  const good = [rows[0], rows[1], rows[2], rows[3], rows[4], rows[15]];
  const g = await prepared(env, good);
  const g1 = await run(env, g.rid, g.key, g.file, true);
  ok('3-8 commit で OK の行だけ入る（3行）', g1.status === 200 && g1.result.inserted === 3 && nImport(env) === 3, g1.text);
  const row = q1(env, `SELECT * FROM body_measurements WHERE entered_by = 'import' AND measured_date = '2025-05-02'`);
  ok('3-9 入れた行の印：origin=d1・source_raw=import:inbody・client_req_id=imp:<依頼>:<行>・除脂肪を計算', row.origin === 'd1' && row.source_raw === 'import:inbody'
     && row.client_req_id === `imp:${g.rid}:2` && row.lean_kg === 54.8 && row.body_fat_pct === 20, JSON.stringify(row));
  const g2 = await run(env, g.rid, g.key, g.file, true);
  ok('3-10 同じ依頼の2回目は ALREADY_DONE（増えない）', g2.status === 409 && g2.code === 'ALREADY_DONE' && nImport(env) === 3);
  const again = await prepared(env, good);
  const a1 = await run(env, again.rid, again.key, again.file, true);
  ok('3-11 ★同じ表を別の依頼で流しても増えない（全部 DUP / SAME_DAY / FILE_DUP）', a1.status === 200 && a1.result.inserted === 0 && nImport(env) === 3, a1.text);
  //   読み手に届く（会員カルテ・LINE の前回と同じ今の答え）
  const live = await bodyLive(env, 'C0001', 0);
  const p0502 = live.rows.find((x) => x.d === '2025-05-02');
  ok('3-12 入れた行は今の答え（bodyLive）に出る・InBody の出所', p0502 && p0502.w === 68.5 && p0502.s.w === 'i', JSON.stringify(p0502));
  const p0501 = live.rows.find((x) => x.d === '2025-05-01');
  ok('3-13 既存の日（sheet）の値は変わらない', p0501 && p0501.w === 70);
}

// ================= 4. 書く瞬間の見張り（全部か無か） =================
{
  const env = makeEnv();
  const rows = [{ c: 'C0001', d: '2025-07-01', w: 70, f: null, s: 'self' }, { c: 'C0001', d: '2025-07-02', w: 70.2, f: null, s: 'self' }];
  const p = await prepared(env, rows);
  ok('4-0 dry-run は2行 OK', (await run(env, p.rid, p.key, p.file)).result.ok === 2);
  //   dry-run の後、commit の判定の後・batch の前に LINE から同じ日の行が入った
  env._beforeBatch = () => { env._beforeBatch = null; env._db.exec(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, weight_kg, created_at, updated_at) VALUES ('C0001', '2025-07-02', 'self', 'd1', 71, 1, 1)`); };
  const c = await run(env, p.rid, p.key, p.file, true);
  ok('4-1 ★書く瞬間に同じ日の行があれば全部巻き戻す（SAME_DAY_RACE・1行も入らない）', c.status === 409 && c.code === 'SAME_DAY_RACE' && nImport(env) === 0, c.text);
  ok('4-2 巻き戻したら依頼は pending に戻る（やり直せる）', q1(env, `SELECT status FROM jobs WHERE request_id = ?`, p.rid).status === 'pending');
  const d2 = await run(env, p.rid, p.key, p.file);
  ok('4-3 やり直しの dry-run では SAME_DAY として見える', d2.result.ok === 1 && d2.result.skipped.SAME_DAY === 1);
  //   依頼を取り直された（10分の巻き戻し・片付けで消えた）
  env._beforeBatch = () => { env._beforeBatch = null; env._db.exec(`UPDATE jobs SET claimed_at = 1 WHERE request_id = '${p.rid}'`); };
  const c2 = await run(env, p.rid, p.key, p.file, true);
  ok('4-4 ★依頼をもう自分が持っていなければ書かない（JOB_LOST）', c2.status === 409 && c2.code === 'JOB_LOST' && nImport(env) === 0, c2.text);
  env._db.exec(`UPDATE jobs SET status = 'pending', claimed_at = NULL WHERE request_id = '${p.rid}'`);
  //   会員が統合済みになった
  env._beforeBatch = () => { env._beforeBatch = null; env._db.exec(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'C0001'`); };
  const c3 = await run(env, p.rid, p.key, p.file, true);
  ok('4-5 書く瞬間に会員が統合済みなら書かない（NO_MEMBER）', c3.status === 409 && c3.code === 'NO_MEMBER' && nImport(env) === 0, c3.text);
  env._db.exec(`UPDATE customers SET contract_status = 'active' WHERE customer_id = 'C0001'`);
  //   凍結が変わった
  env._beforeBatch = () => { env._beforeBatch = null; env._db.exec(`INSERT INTO body_freeze (freeze_id, state, counts_json, hashes_json, started_at) VALUES ('fz20261202', 'verified', '{}', '{}', 200)`); };
  const c4 = await run(env, p.rid, p.key, p.file, true);
  ok('4-6 書く瞬間に verified の凍結が変わっていれば書かない（BODY_NOT_VERIFIED）', c4.status === 409 && c4.code === 'BODY_NOT_VERIFIED' && nImport(env) === 0, c4.text);
}
{
  const env = makeEnv({ verified: false });
  const p = await prepared(env, [{ c: 'C0001', d: '2025-07-01', w: 70, f: null, s: 'self' }]);
  const d = await run(env, p.rid, p.key, p.file);
  const c = await run(env, p.rid, p.key, p.file, true);
  ok('4-7 ★verified の凍結が無ければ取り込まない（読み手が答えない状態）', d.result.fatal === 'BODY_NOT_VERIFIED' && c.status === 409 && c.code === 'BODY_NOT_VERIFIED' && nImport(env) === 0, c.text);
}

// ================= 5. 取り消し =================
{
  const env = makeEnv();
  const a = await prepared(env, [{ c: 'C0001', d: '2025-08-01', w: 70, f: null, s: 'self' }, { c: 'C0002', d: '2025-08-01', w: 55, f: null, s: 'self' }]);
  await run(env, a.rid, a.key, a.file, true);
  const b = await prepared(env, [{ c: 'C0001', d: '2025-08-02', w: 70, f: null, s: 'self' }]);
  await run(env, b.rid, b.key, b.file, true);
  ok('5-0 2つの取り込みで3行', nImport(env) === 3);
  //   同じ接頭辞に見える手入力の行（entered_by が import でない）は対象外
  env._db.exec(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, weight_kg, entered_by, client_req_id, created_at, updated_at)
                VALUES ('C0001', '2025-08-03', 'self', 'd1', 70, 'line', 'imp:${a.rid}:9', 1, 1)`);
  const key = newKey();
  const { rid } = await enqueue(env, 'bodyImportUndo', { batch: a.rid, write: true }, key);
  const d = await run(env, rid, key, Buffer.alloc(0));
  ok('5-1 取り消しの dry-run は件数だけ・消さない', d.status === 200 && d.result.target === 2 && nImport(env) === 3, d.text);
  const bad = await run(env, rid, key, Buffer.from('{}'));
  ok('5-2 取り消しに本文があれば BAD_FILE', bad.code === 'BAD_FILE');
  const c = await run(env, rid, key, Buffer.alloc(0), true);
  ok('5-3 ★取り消しはその取り込みの印の行だけ（別の取り込み・手入力は残る）', c.status === 200 && nImport(env) === 1
     && q1(env, `SELECT COUNT(*) n FROM body_measurements WHERE entered_by = 'line' AND deleted_at IS NULL AND measured_date = '2025-08-03'`).n === 1, c.text);
  ok('5-4 消した印（deleted_by=import-undo・rev が進む）', q1(env, `SELECT deleted_by, rev FROM body_measurements WHERE client_req_id = ?`, `imp:${a.rid}:0`).deleted_by === 'import-undo');
  const key2 = newKey();
  const u2 = await enqueue(env, 'bodyImportUndo', { batch: a.rid, write: true }, key2);
  const c2 = await run(env, u2.rid, key2, Buffer.alloc(0), true);
  ok('5-5 2回目の取り消しは0件（冪等）', c2.status === 200 && c2.result.undone === 0 && nImport(env) === 1);
  const again = await prepared(env, [{ c: 'C0001', d: '2025-08-01', w: 70, f: null, s: 'self' }]);
  const r = await run(env, again.rid, again.key, again.file, true);
  ok('5-6 取り消した日は入れ直せる（削除済みは数えない）', r.status === 200 && r.result.inserted === 1, r.text);
}

// ================= 5b. 短い ID は何も出さない =================
{
  const env = makeEnv();
  const p = await prepared(env, [{ c: 'ABC', d: '2025-06-01', w: 70, f: null, s: 'self' }]);
  const d = await run(env, p.rid, p.key, p.file);
  ok('5b-1 ★4字以下の会員ID は結果に出さない（* だけ）', d.result.detail[0].m === '*' && !/ABC/.test(d.text), d.text);
}

// ================= 5c. 道具：表と鍵を git の作業ツリーに置かない =================
{
  let threw = false;
  process.chdir(join(W, '..'));   // 相対パスの基準をリポジトリの根に固定する
  try { assertOutsideRepo('scratch-in-repo'); } catch (_) { threw = true; }
  ok('5c-1 ★相対パスでもリポジトリの中の作業フォルダは止める', threw);
  let threw2 = false;
  try { assertOutsideRepo(join(W, '..', 'ops', 'x', '..', 'y')); } catch (_) { threw2 = true; }
  ok('5c-2 .. を含むリポジトリの中も止める', threw2);
  let threw3 = false;
  try { assertOutsideRepo(join(tmpdir(), 'body-import-test-' + process.pid)); } catch (e) { threw3 = String(e.message); }
  ok('5c-3 リポジトリの外（一時フォルダ）は通す', threw3 === false, String(threw3));
}

// ================= 6. 配線（ワークフローの許可一覧） =================
{
  const root = join(W, '..');
  const wf = readFileSync(join(root, 'ops/workflows/edge-job.yml'), 'utf8');
  ok('6-1 ops/workflows/edge-job.yml の許可一覧に bodyImport・bodyImportUndo がある', /\|bodyImport\|bodyImportUndo\) : ;;/.test(wf));
}

console.log(`\n体重の取り込み（設計77）：${pass} 通過 / ${fail} 失敗`);
if (fail) process.exit(1);
