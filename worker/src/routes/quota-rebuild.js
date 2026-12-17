// POST /quota/rebuild ― 1名の計算入力を受け取り、入れ替え・作り直し・記録を1つの batch で行う（設計20・決定0091）
//
// ★なぜ要るのか
//   二重書きの後追い処理は、予約の入力だけを送って作り直していた。契約（チケット追加）は15分ごとの
//   定期送信でしか届かないので、**古い契約のまま作り直して「新しい」と名乗っていた**（10/18 の食い違い）。
//   入力を種類ごとに別の送信で届けると、途中の混ざった状態を「新しい」と名乗れる（関門①2回目）。
//   だから1回の送信で全部受け取り、**入力の入れ替え・作り直し・記録を同じ batch に入れる。** 途中の状態が存在しない。
//
// ★通し番号（seq）
//   GAS が「台帳を読む前に」読んだ書き込みの通し番号。作り直しが成功したら built_covers_seq を MAX で進める。
//   新しいと名乗るのは built_covers_seq >= dirty_seq のときだけ（fresh.js）。
//   走っている後追い処理が古い台帳で作り直しても、その後の書き込みの番号に届かないので名乗らない。
//
// ★世代（§7-1）
//   開始時に ver0 を読み、batch の中で source を +1 する＝期待する世代は ver0+1。
//   枠・パックの行も ver0+1 で書き、markBuilt は「いまの source が ver0+1」のときだけ built を進める。
//   途中で別の入力（定期送信・calcMeta）が来て source が進んでいれば built=0（名乗らない）。
//
// ★個人情報（§7-4）
//   本文の契約行には氏名・電話が入る。エラー応答は { code, kind, count } だけ。本文・行・例外を応答にもログにも出さない。
//   計算の issue は code だけに縮める（detail・予約ID・pack_id・row_json を返さない）。

import { noteFreshDelay } from '../lib/write-shadow.js';
import { requireSecret, mask, computeCustomerBuild } from './quota.js';
import { assembleCalcInput, bookingsToResvIn, D1_BOOKINGS_FOR_CALC_SQL } from '../calc.js';
import { guard } from '../lib/booking-guard.js';
import { customerReplaceStatements } from './ingest.js';
import { readSyncVersion, markBuiltStatement, bumpSourceStatement, overageJson } from '../lib/sync-version.js';
import { quotaUpsertStatements, clearGenerationStatements } from '../lib/quota-build.js';

//   ★大きさの上限（§7-3）。いまの最大の会員（契約4行・予約30件前後）の十倍以上の余裕を取る
export const REBUILD_LIMITS = {
  BODY_BYTES: 256 * 1024,
  CONTRACT_ROWS: 60,
  RESV_ROWS: 500,
  STATEMENTS: 1500,   // 計算した後・書く前に数える（1予約から複数の文ができるため）
};

const MONTH_RE = /^\d{4}-\d{2}$/;

function res(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
const fail = (code, status, extra) => res(Object.assign({ ok: false, code }, extra || {}), status);

export async function quotaRebuild(request, env) {
  const deny = requireSecret(request, env);
  if (deny) return deny;
  const t0 = Date.now();

  // ---- 本文（大きさ → JSON）----
  const len = Number(request.headers.get('content-length') || 0);
  if (len > REBUILD_LIMITS.BODY_BYTES) return fail('TOO_LARGE', 413, { kind: 'body' });
  let text;
  try { text = await request.text(); } catch (_) { return fail('BAD_BODY', 400); }
  //   ★文字数ではなく UTF-8 のバイト数で測る（契約行は日本語。String.length は UTF-16 の単位・関門②）
  if (new TextEncoder().encode(text).byteLength > REBUILD_LIMITS.BODY_BYTES) return fail('TOO_LARGE', 413, { kind: 'body' });
  let body;
  try { body = JSON.parse(text); } catch (_) { return fail('BAD_JSON', 400); }   // ★本文を返さない
  if (!body || typeof body !== 'object') return fail('BAD_JSON', 400);

  // ---- 入力の検査（§7-4 の12）----
  const cid = String(body.customerId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(cid)) return fail('BAD_CUSTOMER', 400);
  const seq = body.seq;
  if (!Number.isSafeInteger(seq) || seq <= 0) return fail('BAD_SEQ', 400);
  const from = String(body.from || ''), to = String(body.to || '');
  if (!MONTH_RE.test(from) || !MONTH_RE.test(to) || from > to) return fail('BAD_RANGE', 400);
  const carryRate = (typeof body.carryRate === 'number' && body.carryRate > 0 && body.carryRate <= 1) ? body.carryRate : 1 / 3;

  const contracts = body.contracts, reservations = body.reservations;
  if (!Array.isArray(contracts) || !Array.isArray(reservations)) return fail('BAD_INPUT', 400);
  if (contracts.length > REBUILD_LIMITS.CONTRACT_ROWS) return fail('TOO_LARGE', 413, { kind: 'contracts', count: contracts.length });
  if (reservations.length > REBUILD_LIMITS.RESV_ROWS) return fail('TOO_LARGE', 413, { kind: 'reservations', count: reservations.length });
  //   ★1行でも他の会員の行があれば全体を断る（混ざった行だけ捨てない）
  const idxSeen = new Set();
  for (const r of contracts) {
    if (!r || typeof r !== 'object' || String(r.customer_id) !== cid) return fail('CUSTOMER_MISMATCH', 400, { kind: 'contracts' });
    if (!r.row_key || typeof r.row_json !== 'string') return fail('BAD_INPUT', 400, { kind: 'contracts' });
    if (!Number.isSafeInteger(r.idx) || r.idx < 0 || idxSeen.has(r.idx)) return fail('BAD_INPUT', 400, { kind: 'contracts' });
    idxSeen.add(r.idx);
  }
  for (const r of reservations) {
    if (!r || typeof r !== 'object' || String(r.customer_id) !== cid) return fail('CUSTOMER_MISMATCH', 400, { kind: 'reservations' });
    if (!r.row_key || typeof r.row_json !== 'string') return fail('BAD_INPUT', 400, { kind: 'reservations' });
  }
  let openingRows = [];
  if (body.opening != null) {
    const o = body.opening;
    if (typeof o !== 'object' || String(o.customer_id) !== cid || typeof o.payload !== 'string') {
      return fail('CUSTOMER_MISMATCH', 400, { kind: 'opening' });
    }
    openingRows = [o];
  }

  //   ★設計105 §2-2・§4-7：GAS のモード（resvMode：'d1' か、無い＝ledger）。truth=d1 なのに ledger の押し出しが来たら何も書かない（RESV_MODE_MISMATCH）
  const resvMode = body.resvMode === 'd1' ? 'd1' : (body.resvMode == null || body.resvMode === 'ledger' ? 'ledger' : null);
  if (!resvMode) return fail('BAD_MODE', 400);

  // ---- 読む（列の並び・いまの世代・truth・会員の版）----
  let meta, ver0, truth, rev0 = 0, bks = null;
  try {
    meta = await env.DB.prepare("SELECT payload FROM calc_meta WHERE key = 'contract_cols'").first();
    ver0 = await readSyncVersion(env, cid);
    const tm = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
    truth = tm ? String(tm.truth) : 'ledger';
    if (truth === 'd1') {
      //   ★版を先に読み、予約の入力を bookings から（確定と同じ並び・同じ関数）。batch の頭で版を進めて見張る（設計69 §3-4「世代の契約」）
      const rv = await env.DB.prepare('SELECT rev FROM booking_member_rev WHERE customer_id = ?').bind(cid).first();
      rev0 = rv ? Number(rv.rev) : 0;
      bks = ((await env.DB.prepare(D1_BOOKINGS_FOR_CALC_SQL).bind(cid).all()).results) || [];
    }
  } catch (_) { return fail('READ_FAILED', 503); }
  if (truth === 'd1' && resvMode !== 'd1') {
    console.error('quota-rebuild', 'RESV_MODE_MISMATCH');   // ★固定の語だけ（GAS は受けたら freeze に倒して知らせる・§2-2 ③）
    return fail('RESV_MODE_MISMATCH', 409);
  }
  //   ★列の並びが読めない・壊れているなら何も書かない（§7-1 の6）
  if (!meta) return fail('NO_META', 409);
  let cols;
  try { cols = JSON.parse(meta.payload).cols; } catch (_) { return fail('BAD_META', 409); }
  if (!cols || cols.name == null) return fail('BAD_META', 409);

  // ---- 計算（/quota/build と同じ関数）----
  //   ★truth=d1：予約の入力は bookings（本文の reservations は calc_reservation_rows の写しとして入れ替えるだけ・計算には使わない）
  const input = assembleCalcInput(cid, cols, contracts, truth === 'd1' ? bookingsToResvIn(bks) : reservations, openingRows.length ? openingRows[0].payload : null);
  if (!input.ok) return fail(String(input.reason || 'BAD_INPUT'), 400);
  const now = Date.now();
  let cb;
  try { cb = computeCustomerBuild(cid, input, { from, to, now, carryRate, withAlloc: true }); }
  catch (_) { return fail('BUILD_FAILED', 500); }
  const built = cb.built;
  const blocked = !!(built.issues.length || cb.allocIssues.length);

  // ---- 文を組み立てる（§7-1 の2 の順番）----
  const batchId = now;
  const expected = Number(ver0.sourceVersion || 0) + 1;
  const stmts = [];
  //   ★truth の見張り（読んだ truth のまま）：切り替えの瞬間に、ledger の入力で作った引当を d1 の後に書かない（逆も）。
  //     行が無い＝ledger（読みと同じ扱い・関門② 指摘2）。truth=d1 なら会員の版を確定と同じ3文で進めて見張る（間に確定が入れば REV で戻る＝修復の巡回が次に拾う）
  stmts.push(env.DB.prepare(guard('truth', `IFNULL((SELECT truth FROM booking_meta WHERE id = 1), 'ledger') IS NOT ?1`)).bind(truth));
  if (truth === 'd1') {
    stmts.push(env.DB.prepare('INSERT INTO booking_member_rev (customer_id, rev, updated_at) VALUES (?1, 0, ?2) ON CONFLICT(customer_id) DO NOTHING').bind(cid, now));
    stmts.push(env.DB.prepare(guard('rev', `(SELECT rev FROM booking_member_rev WHERE customer_id = ?1) IS NOT ?2`)).bind(cid, rev0));
    stmts.push(env.DB.prepare('UPDATE booking_member_rev SET rev = rev + 1, updated_at = ?2 WHERE customer_id = ?1 AND rev = ?3').bind(cid, now, rev0));
  }
  try {
    stmts.push(...customerReplaceStatements(env, 'calcContracts', cid, contracts, batchId));
    stmts.push(...customerReplaceStatements(env, 'calcReservations', cid, reservations, batchId));
    stmts.push(...customerReplaceStatements(env, 'opening', cid, openingRows, batchId));
  } catch (_) { return fail('BUILD_FAILED', 500); }
  const bump = bumpSourceStatement(cid, now);
  stmts.push(env.DB.prepare(bump.sql).bind(...bump.args));
  const inputStmtCount = stmts.length;

  //   ★問題があれば入力だけ入れ替えて世代を進める（作り直しの記録はしない＝名乗らない）。
  //     いまの /quota/build も問題のある会員は書かない（I5）。入力は新しくしておく（定期送信と同じ状態）
  if (!blocked) {
    const gen = clearGenerationStatements(cid)
      .concat(quotaUpsertStatements(built, now, expected))
      .concat(cb.allocStmts);
    for (const g of gen) stmts.push(env.DB.prepare(g.sql).bind(...(g.args || [])));
    const mk = markBuiltStatement(cid, expected, now, {
      quotaRows: built.monthly.length, packRows: built.packs.length, fromMonth: from, toMonth: to,
      overageJson: overageJson(cb.al, jstMonthKeyOf(now), from, to),   // 設計27
    }, { coversSeq: seq });
    stmts.push(env.DB.prepare(mk.sql).bind(...mk.args));
  }

  //   ★書く前に文の数を数える（§7-3 の9）
  if (stmts.length > REBUILD_LIMITS.STATEMENTS) {
    return fail('TOO_LARGE', 413, { kind: 'statements', count: stmts.length });
  }

  try {
    await env.DB.batch(stmts);
  } catch (e) {
    //   ★元の例外を出さない（行の中身が入りうる）。batch は全部か無しか
    const m = String((e && e.message) || '').match(/BOOKING_GUARD_(REV|TRUTH)/);
    if (m) return fail(m[1] === 'REV' ? 'REV_CONFLICT' : 'TRUTH_CHANGED', 409);
    return fail('WRITE_FAILED', 503);
  }

  //   書いた後の状態（名乗れるか）を返す。★読み直しに失敗しても書き込みは済んでいる
  let after = null;
  try { after = await readSyncVersion(env, cid); } catch (_) { after = null; }
  //   ★設計54 M3：新しくない状態から戻った長さを残す（WRITE_SHADOW が on のときだけ・失敗しても結果は変えない）
  if (after && !blocked) await noteFreshDelay(env, ver0, after, now);
  return res({
    ok: true,
    customer: mask(cid),
    blocked,
    //   ★issue は code だけ（§7-4 の13）
    issues: blocked ? built.issues.map((x) => ({ code: x.code })).concat(cb.allocIssues.map((x) => ({ code: x.code, at: 'alloc' }))) : [],
    statements: stmts.length,
    inputRows: inputStmtCount,
    quotaRows: built.monthly.length,
    packRows: built.packs.length,
    allocRows: cb.al ? cb.al.rows.length : 0,
    overflow: cb.al ? cb.al.skippedUnallocated : 0,
    expected,
    truth,
    builtVersion: after ? after.builtVersion : null,
    coversSeq: after ? after.coversSeq : null,
    dirtySeq: after ? after.dirtySeq : null,
    ms: Date.now() - t0,
  });
}

//   今の月（JST）。quota.js の nowMonthKeyJst と同じ（輪を作らないためここに置く）
function jstMonthKeyOf(ms) {
  const d = new Date(Number(ms) + 9 * 3600 * 1000);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}
