// 統合のときの体の記録の付け替え（設計72 段C 改訂12〜24・I-LW14）・2026-12-01
//
//   POST /body/reassign（X-Ingest-Secret・GAS の統合の関数からだけ）
//     積む   { kind:'link'|'members', from, to, lineUserId }   ← 統合の関数が「シートを書き換える前」に呼ぶ
//     取消し { cancel:true, from, to }                         ← 積んだ後に統合が止まったとき
//   runReassignCron … 5分ごとの見回りの1段。条件を同じ batch の見張りで確かめてから移す
//
//   ★積めるのは統合の関数だけ・行き先はその関数自身の引数（予約の付け替えと同じ・§31）
//   ★移すのは body_measurements・body_goals の origin='d1' だけ（凍結の写し＝sheet の行は動かさない）
//   ★LINE ID は置かない。lineUserId は D1 の from の LINE ID と完全一致を確かめ、印（HMAC）だけを残す（§35・I-LW8）

import { requireSecret } from './quota.js';
import { CUSTOMER_ID_RE } from '../lib/write-covers.js';
import { lineMac } from '../lib/line-mac.js';
import { lineBodyStatusSql } from '../lib/line-body-status.js';

const S = (sql, ...args) => ({ sql, args });
const rowsOf = (r) => (r && Array.isArray(r.results) ? r.results : []);
const changesOf = (r) => Number((r && r.meta && r.meta.changes) || 0);
export const REASSIGN_STUCK_MS = 3600 * 1000;
const CHAIN_MAX = 50;
const CRON_MAX = 20;
//   検査が時計と番号を差し替えるための口
export const _rdeps = { now: () => Date.now(), uuid: () => crypto.randomUUID() };

function out(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
async function batch(env, stmts) { return env.DB.batch(stmts.map((x) => env.DB.prepare(x.sql).bind(...x.args))); }
const isGuardLine = (e) => String((e && e.message) || e || '').indexOf('KARTE_GUARD_LINE') >= 0;

// ================================================================ 積む・取り消す
export async function handleBodyReassign(request, env) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const deny = requireSecret(request, env);
  if (deny) return deny;
  let b;
  try {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > 4096) return out({ ok: false, code: 'TOO_LARGE' }, 413);
    b = JSON.parse(new TextDecoder().decode(buf));
  } catch (_) { return out({ ok: false, code: 'BAD_JSON' }, 400); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return out({ ok: false, code: 'BAD_JSON' }, 400);
  const from = String(b.from || ''), to = String(b.to || '');
  if (!CUSTOMER_ID_RE.test(from) || !CUSTOMER_ID_RE.test(to) || from === to) return out({ ok: false, code: 'BAD_IDS' }, 400);
  const now = _rdeps.now();
  try {
    if (b.cancel === true) {
      const r = await env.DB.prepare(`UPDATE body_reassign_queue SET state = 'cancelled', done_at = ? WHERE from_cid = ? AND to_cid = ? AND mode = 'all' AND state = 'open'`)
        .bind(now, from, to).run();
      return out({ ok: true, cancelled: changesOf(r) });
    }
    return out(await enqueue(env, b, from, to, now));
  } catch (_) {
    try { console.error('[body-reassign] failed'); } catch (_) {}
    return out({ ok: false, code: 'DB_UNAVAILABLE' }, 503);
  }
}

async function enqueue(env, b, from, to, now) {
  const kind = String(b.kind || '');
  if (kind !== 'link' && kind !== 'members') return { ok: false, code: 'BAD_KIND' };
  const sheetLine = typeof b.lineUserId === 'string' ? b.lineUserId : '';
  if (sheetLine.length > 64) return { ok: false, code: 'BAD_LINE' };
  //   to は名簿に在ること
  const toRow = await env.DB.prepare(`SELECT 1 AS x FROM customers WHERE customer_id = ?`).bind(to).first();
  if (!toRow) return { ok: false, code: 'TO_NOT_FOUND' };
  //   ★シートの drop の LINE ID と D1 の from の LINE ID の完全一致（§35）。違えば D1 が遅れている＝積まない
  const fr = await env.DB.prepare(`SELECT COALESCE(line_user_id, '') AS u FROM customers WHERE customer_id = ?`).bind(from).first();
  const d1Line = fr ? String(fr.u || '') : '';
  if (d1Line !== sheetLine) return { ok: false, code: 'D1_LAG' };
  let mac = '';
  if (sheetLine) {
    mac = await lineMac(env, sheetLine);
    if (!mac) return { ok: false, code: 'NO_SECRET' };
  } else if (kind === 'link') {
    return { ok: true, skip: true };     // LINE の無い行同士の mergeMemberLink：Worker が from に書く経路が無い（§34）
  }
  //   ★枝分かれを作らせない：同じ from を別の行き先へ統合する依頼（open・done）が在れば1文の中で拒む（§28）
  const ins = await env.DB.prepare(
    `INSERT INTO body_reassign_queue (from_cid, to_cid, mode, kind, line_mac, state, created_at)
     SELECT ?, ?, 'all', ?, ?, 'open', ?
      WHERE NOT EXISTS (SELECT 1 FROM body_reassign_queue WHERE from_cid = ? AND mode = 'all' AND to_cid <> ? AND state IN ('open', 'done'))
     ON CONFLICT DO NOTHING`
  ).bind(from, to, kind, mac, now, from, to).run();
  if (changesOf(ins) === 1) return { ok: true, queued: true };
  //   開いた行と重なった：kind と line_mac が同じときだけ合流（§37）
  const open = await env.DB.prepare(`SELECT kind, line_mac FROM body_reassign_queue WHERE from_cid = ? AND to_cid = ? AND mode = 'all' AND state = 'open'`)
    .bind(from, to).first();
  if (open && open.kind === kind && String(open.line_mac) === mac) return { ok: true, merged: true };
  return { ok: false, code: 'CONFLICT' };
}

// ================================================================ 見回り（5分ごと）
//   返り値 { moved, stuck, waiting }（件数だけ）
export async function runReassignCron(env, nowArg) {
  const now = nowArg == null ? _rdeps.now() : nowArg;
  const res = { moved: 0, stuck: 0, waiting: 0 };
  const rows = rowsOf(await env.DB.prepare(
    `SELECT id, from_cid, to_cid, kind, line_mac, created_at FROM body_reassign_queue WHERE state = 'open' ORDER BY id LIMIT ${CRON_MAX}`).all());
  for (const r of rows) {
    const old = now - Number(r.created_at) >= REASSIGN_STUCK_MS;
    const done = await moveOne(env, r, now);
    if (done === 'moved') res.moved++;
    else if (old || done === 'stuck') res.stuck++;
    else res.waiting++;
  }
  return res;
}

//   行き先＝done の mode='all' を to から終わりまで辿った先。輪・枝分かれ・上限は null（移さない）
//   返り値 { term, path }（path＝to から終わりまでの節。link の証拠はこの中のどこかに LINE が在ればよい＝連鎖した統合でも収束する・関門②）
async function terminalOf(env, from, to) {
  const seen = new Set([from]);
  const path = [];
  let t = to;
  for (let i = 0; ; i++) {
    if (seen.has(t)) return null;
    seen.add(t);
    path.push(t);
    const nx = rowsOf(await env.DB.prepare(`SELECT DISTINCT to_cid AS t FROM body_reassign_queue WHERE from_cid = ? AND mode = 'all' AND state = 'done'`).bind(t).all());
    if (!nx.length) return { term: t, path };
    if (nx.length > 1 || i >= CHAIN_MAX) return null;
    t = String(nx[0].t);
  }
}

async function moveOne(env, r, now) {
  const from = String(r.from_cid), to = String(r.to_cid);
  const tp = await terminalOf(env, from, to);
  if (!tp) return 'stuck';
  const term = tp.term;
  //   証拠（§30・§36）。link：to から終わりまでの節のどれかの LINE ID の印が line_mac と同じ（LINE が from から統合の先へ移った）
  let evidence;
  if (r.kind === 'link') {
    if (!r.line_mac) return 'waiting';
    let hit = null;
    for (const node of tp.path) {
      const tr = await env.DB.prepare(`SELECT COALESCE(line_user_id, '') AS u FROM customers WHERE customer_id = ?`).bind(node).first();
      const u = tr ? String(tr.u || '') : '';
      if (u && (await lineMac(env, u)) === String(r.line_mac)) { hit = { node, u }; break; }
    }
    if (!hit) return 'waiting';
    //   batch の中でもその節の LINE ID が読んだときのままか確かめる
    evidence = S(`INSERT INTO line_guard (line) SELECT 1 WHERE (SELECT COALESCE(line_user_id, '') FROM customers WHERE customer_id = ?) <> ?`, hit.node, hit.u);
  } else {
    //   members：from が '統合済み'（mergeMembers が書く値）かつ to が在って '統合済み' でない
    evidence = S(`INSERT INTO line_guard (line) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM customers WHERE customer_id = ? AND contract_status = '統合済み')
                    OR NOT EXISTS (SELECT 1 FROM customers WHERE customer_id = ? AND COALESCE(contract_status, '') <> '統合済み')`, from, to);
  }
  const token = _rdeps.uuid();
  const own = `EXISTS (SELECT 1 FROM body_reassign_queue WHERE id = ? AND token = ?)`;
  const stmts = [
    //   ① from に有効な LINE の紐付けが残っていれば巻き戻す（この後は書く瞬間の見張りで from に LINE の書き込みは着地しない・I-LW11）
    S(`INSERT INTO line_guard (line) SELECT 1 WHERE EXISTS (SELECT 1 FROM customers WHERE customer_id = ? AND COALESCE(line_user_id, '') <> '' AND ${lineBodyStatusSql('contract_status')})`, from),
    //   ② 辿った終わりが別の統合で先へ移っていれば巻き戻す（次の見回りで辿り直す）
    S(`INSERT INTO line_guard (line) SELECT 1 WHERE EXISTS (SELECT 1 FROM body_reassign_queue WHERE from_cid = ? AND mode = 'all' AND state = 'done')`, term),
    evidence,
    //   ③ 取る（open のときだけ token を書く）
    S(`UPDATE body_reassign_queue SET state = 'done', token = ?, done_at = ? WHERE id = ? AND state = 'open'`, token, now, r.id),
    //   ④ 件数（移す前に同じ条件で数える）
    S(`UPDATE body_reassign_queue SET moved = (SELECT COUNT(*) FROM body_measurements WHERE customer_id = ? AND origin = 'd1')
                                            + (SELECT COUNT(*) FROM body_goals WHERE customer_id = ? AND origin = 'd1')
        WHERE id = ? AND token = ?`, from, from, r.id, token),
    //   ⑤ 移す（取った見回りだけ）
    S(`UPDATE body_measurements SET customer_id = ?, updated_at = ? WHERE customer_id = ? AND origin = 'd1' AND ${own}`, term, now, from, r.id, token),
    S(`UPDATE body_goals SET customer_id = ?, updated_at = ? WHERE customer_id = ? AND origin = 'd1' AND ${own}`, term, now, from, r.id, token),
    //   ⑥ from の待ちを消す
    S(`DELETE FROM line_body_state WHERE k = ? AND ${own}`, 'await:' + from, r.id, token),
  ];
  try { await batch(env, stmts); }
  catch (e) {
    if (isGuardLine(e)) return 'waiting';
    throw e;
  }
  const got = await env.DB.prepare(`SELECT 1 AS x FROM body_reassign_queue WHERE id = ? AND token = ?`).bind(r.id, token).first();
  return got ? 'moved' : 'waiting';
}
