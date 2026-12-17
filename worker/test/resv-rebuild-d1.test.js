// 設計105 §2-2・§4-7・設計69 §3-4「世代の契約」：truth=d1 の /quota/rebuild（予約の入力は bookings・会員の版を進めて見張る・ledger の押し出しは断る）
//   index.js の fetch から本物の SQLite で通す。実行: node worker/test/resv-rebuild-d1.test.js
import { fresh, post, reserve, q, n1, at, NOW } from './_resv-s3-fixture.mjs';
import worker from '../src/index.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const commitAll = (env) => env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed') WHERE json_extract(result_json, '$.phase') = 'confirmed'").run();
const rev = (env, cid) => n1(env, 'SELECT IFNULL((SELECT rev FROM booking_member_rev WHERE customer_id = ?), 0)', cid);
const used = (env, cid) => n1(env, 'SELECT IFNULL(SUM(used),0) FROM monthly_quota WHERE customer_id = ?', cid);
const ver = (env, cid) => q(env, 'SELECT source_version AS s, built_version AS b FROM customer_sync_version WHERE customer_id = ?', cid)[0];
function body(env, cid, o) {
  const contracts = q(env, 'SELECT row_key, customer_id, idx, row_json, start_ms, end_ms FROM calc_contract_rows WHERE customer_id = ?', cid);
  const op = q(env, 'SELECT customer_id, payload FROM member_opening WHERE customer_id = ?', cid)[0];
  const d = new Date(NOW + 9 * 3600000);
  const ym = (k) => { let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1 + k; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12) + 1; return y + '-' + String(m).padStart(2, '0'); };
  return Object.assign({ customerId: cid, seq: 6, from: ym(0), to: ym(2), contracts, reservations: [], opening: op }, o || {});
}
async function rebuild(env, b) {
  const r = await worker.fetch(new Request('https://w.example/quota/rebuild', { method: 'POST', headers: { 'X-Ingest-Secret': 's' }, body: JSON.stringify(b) }), env, {});
  return Object.assign({ _status: r.status }, await r.json());
}

{
  const env = fresh();
  const r = await post(env, '/resv/confirm', reserve({ startAt: at(5, 10) }));
  commitAll(env);
  const u0 = used(env, 'M001'), rv0 = rev(env, 'M001'), v0 = ver(env, 'M001');
  const m = await rebuild(env, body(env, 'M001'));
  ok('RB-1 ★truth=d1 に ledger の押し出し（resvMode 無し）は RESV_MODE_MISMATCH・何も書かない', m._status === 409 && m.code === 'RESV_MODE_MISMATCH'
     && rev(env, 'M001') === rv0 && ver(env, 'M001').s === v0.s, JSON.stringify(m));
  ok('RB-1b 知らない resvMode は 400', (await rebuild(env, body(env, 'M001', { resvMode: 'x' })))._status === 400);
  const d = await rebuild(env, body(env, 'M001', { resvMode: 'd1' }));
  const sid = q(env, 'SELECT session_id FROM bookings WHERE reservation_id = ?', r.reservations[0].reservationId)[0].session_id;
  ok('RB-2 ★truth=d1：本文の予約が空でも bookings から作る（引当・used は残る）・版が1進む・built が新しい', d.ok && d.truth === 'd1' && !d.blocked
     && used(env, 'M001') === u0 && n1(env, 'SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = ?', sid) === 1
     && rev(env, 'M001') === rv0 + 1 && ver(env, 'M001').b === ver(env, 'M001').s && ver(env, 'M001').s === v0.s + 1, JSON.stringify(d));
  // 確定は作り直しの後も通る（FRESH と版を読み直す）
  ok('RB-3 作り直しの後の確定は通る', (await post(env, '/resv/confirm', reserve({ startAt: at(6, 10) }))).success === true);
  commitAll(env);
  // 読んでから書くまでに確定が入った（版が進んだ）→ REV_CONFLICT・何も書かない
  const orig = env.DB.batch.bind(env.DB);
  env.DB.batch = async (st) => { env.DB.batch = orig; env._db.prepare('UPDATE booking_member_rev SET rev = rev + 1 WHERE customer_id = ?').run('M001'); return orig(st); };
  const v1 = ver(env, 'M001');
  const c = await rebuild(env, body(env, 'M001', { resvMode: 'd1' }));
  ok('RB-4 ★読んでから書くまでに版が進めば REV_CONFLICT・入力も世代も変えない', c._status === 409 && c.code === 'REV_CONFLICT' && ver(env, 'M001').s === v1.s, JSON.stringify(c));
  // 読んでから書くまでに truth が変わった → TRUTH_CHANGED
  env.DB.batch = async (st) => { env.DB.batch = orig; env._db.exec("UPDATE booking_meta SET truth = 'ledger'"); return orig(st); };
  const t = await rebuild(env, body(env, 'M001', { resvMode: 'd1' }));
  ok('RB-5 ★読んでから書くまでに truth が変われば TRUTH_CHANGED・何も書かない', t._status === 409 && t.code === 'TRUTH_CHANGED' && ver(env, 'M001').s === v1.s, JSON.stringify(t));
}
{
  // 設計105 §2-2：入力の出どころは truth に従う（/quota/build の dry は bookings から計算・truth=d1 の間は書かない）
  const env = fresh();
  await post(env, '/resv/confirm', reserve({ startAt: at(5, 10) }));
  commitAll(env);
  const qb = async (dry) => { const r = await worker.fetch(new Request(`https://w.example/quota/build?dry=${dry}&alloc=1&customer=M001`, { headers: { 'X-Ingest-Secret': 's' } }), env, {}); return Object.assign({ _status: r.status }, await r.json()); };
  const d = await qb(1);
  ok('RB-7 ★truth=d1 の /quota/build（dry）は bookings から計算する（calc_reservation_rows は空）', d.ok && d.allocRows === 1, JSON.stringify(d));
  const w = await qb(0);
  ok('RB-8 ★truth=d1 の /quota/build（書く）は TRUTH_IS_D1・何も書かない', w._status === 409 && w.code === 'TRUTH_IS_D1', JSON.stringify(w));
  // ledger と読んだ後・書く前に d1 へ切り替わった → 書かない（見張り TRUTH）
  env._db.exec("UPDATE booking_meta SET truth = 'ledger'");
  const orig = env.DB.batch.bind(env.DB);
  env.DB.batch = async (st) => { env.DB.batch = orig; env._db.exec("UPDATE booking_meta SET truth = 'd1'"); return orig(st); };
  const ver1 = q(env, "SELECT built_at FROM customer_sync_version WHERE customer_id = 'M001'")[0];
  const w2 = await qb(0);
  ok('RB-10 ★/quota/build：ledger と読んだ後に d1 へ切り替われば書かない', w2.ok === false && /BOOKING_GUARD_TRUTH/.test(String(w2.failedAt && w2.failedAt.detail))
     && JSON.stringify(q(env, "SELECT built_at FROM customer_sync_version WHERE customer_id = 'M001'")[0]) === JSON.stringify(ver1), JSON.stringify(w2).slice(0, 300));
  // booking_meta の行が無い環境の作り直しは今と同じ（ledger）
  env._db.exec('DELETE FROM booking_meta');
  const r0 = await rebuild(env, body(env, 'M001'));
  ok('RB-9 booking_meta の行が無いときは ledger として通る', r0.ok && r0.truth === 'ledger', JSON.stringify(r0));
}
{
  // truth=ledger：今の作り直しのまま（本文の予約から作る・版は進めない）
  const env = fresh();
  env._db.exec("UPDATE booking_meta SET truth = 'ledger'");
  const rv0 = rev(env, 'M001');
  const d = await rebuild(env, body(env, 'M001', { resvMode: 'd1' }));
  ok('RB-6 truth=ledger は本文の予約から作る（空なら引当0）・会員の版は進めない', d.ok && d.truth === 'ledger' && d.allocRows === 0 && rev(env, 'M001') === rv0, JSON.stringify(d));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 truth=d1 の /quota/rebuild 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
