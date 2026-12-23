// 設計69 S2：予約の正本を D1 へ移す前の窓口（取り込み・照合の材料・比較・自分の予定の数・検査の保存・truth の切り替え）
//
//   ★GAS の合言葉（X-Ingest-Secret）だけ。ブラウザからは呼ばせない（CORS を返さない）。呼ぶのは作業依頼の中の GAS だけ。
//   ★S2 では会員にもトレーナーにも何も見えない。ここで書く表（bookings ほか）を読む画面・判定は1つも無い。
//   ★応答・例外・ログに要求の本文・氏名・自由な文を出さない（B-8・T12）。400／500 も固定のコードだけ。
//     例外：/resv/rows は照合の GAS に予約ID と逆変換した行を渡す（設計69 §5 の2）。GAS は件数と行番号だけを作業依頼の結果に出す。
//
//   POST /resv/import   {start}｜{part}｜{final}｜{reset}
//   POST /resv/rows     {what:'bookings'|'skips'|'tcredit'|'cnote', part}
//   POST /resv/compare-calc {offset, limit}
//   POST /resv/owncopy-status {}
//   POST /resv/check    {kind, runId, dataRev, seqStart, seqEnd, fpStart, fpEnd, calGen, nTotal, counts, mm}
//   POST /resv/truth    {to:'d1'}
//   POST /resv/status   {}
//   POST /resv/op       {opId, settle?}（設計105）
//   POST /resv/confirm  {op:'reserve'|'reserve_many', opId, actor, customerId, rulesVer, …}（設計105 S3・resv-confirm.js）
//   POST /resv/void     {opId}（設計105 §4-1・confirmed の op だけ）
//   POST /resv/ack      {opId, done, release, commit, needsOwner, events}（設計105 §4-1・全部か無か）
//   POST /resv/outbox・/resv/member-lag・/resv/op-detail・/resv/resolve・/resv/outbox-retry（設計105 §4-3・resv-outbox.js）

import { OP_ID_RE, opStateOf, settleStatement, readOp } from '../lib/resv-op.js';
import { confirmRoute, voidRoute, ackRoute } from './resv-confirm.js';
import { outboxRoute, memberLagRoute, opDetailRoute, resolveRoute, outboxRetryRoute, truthLedgerRoute, outboxStatus } from './resv-outbox.js';
import { safeEqual } from '../lib/safe-equal.js';
import {
  ledgerToBooking, calendarToBooking, tcreditToRow, cnoteToRow, findFutureOverlaps, OVERLAP_FROM_MS,
  BOOKING_COLS, BOOKING_UPSERT_SQL, TC_COLS, TC_UPSERT_SQL, CN_COLS, CN_UPSERT_SQL,
} from '../lib/booking-import.js';
import { ledgerRowFromBooking, stableSessionKey } from '../lib/resv-input.js';
import { readCalendarWithoutOwn } from '../lib/own-copy.js';
import {
  SQL_LEDGER, SQL_HOLD, SQL_TAKE, SQL_EXTEND, SQL_RELEASE, SQL_RESET_BUSY, SQL_DATA_REV_BUMP,
  SQL_CHECK_READY, SQL_TRUTH_REAP, SQL_TRUTH_READY, SQL_TRUTH_SET, SQL_TRUTH_AFTER,
  guardNameOf, constraintNameOf, GUARD_TO_CODE,
} from '../lib/booking-guard.js';
import { loadCalcInput } from '../calc.js';
import { _lbComputeRemaining, _lbResvValsToSessions } from '../allocate.js';
import { ruleVersionOf, flag1fOf } from './slots.js';

export const RESV_BUILD = '2026-12-23a 設計105 改訂5 体験の取り込み／前版 2026-12-17c 設計105 S3（status に s3・/resv/op）／2026-12-15a 設計69 S2（status に回の ID・受けた行の数・印の持ち主）';
const MAX_ROWS = 500;            // 1 part の行数の上限（D1 の1回の batch の文の数に合わせて GAS が決める・§13）
const MAX_BODY = 1600000;        // 本文の上限（500行×16列×1セル平均200バイトの見積もり・設計92で16列目 session_min を足した。実寸の最大は未確認）
const MAX_ROWNO_LIST = 50;       // 応答に出す行番号の上限（理由ごと）
const RUN_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CALC_FRESH_MS = 45 * 60000;   // 比べる側の材料（calc の3入力）の鮮度（I53 と同じ45分）

const json = (b, s = 200) => new Response(JSON.stringify(b), {
  status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const fail = (code, s = 400, extra) => json(Object.assign({ success: false, code }, extra || {}), s);
const changes = (r) => Number((r && r.meta && r.meta.changes) || 0);
const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;

async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function handleResv(request, env, path) {
  try {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    const secret = env.SHARED_SECRET || '';
    if (!secret) return fail('SECRET_NOT_SET', 503);
    if (!safeEqual(request.headers.get('X-Ingest-Secret') || '', secret)) return fail('FORBIDDEN', 403);
    if (Number(request.headers.get('Content-Length') || 0) > MAX_BODY) return fail('TOO_LARGE', 413);
    let body;
    try {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > MAX_BODY) return fail('TOO_LARGE', 413);
      body = JSON.parse(new TextDecoder().decode(buf));
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('x');
    } catch (_) { return fail('BAD_JSON'); }
    const now = Date.now();
    switch (path) {
      case '/resv/import': return await importRoute(env, body, now);
      case '/resv/rows': return await rowsRoute(env, body);
      case '/resv/compare-calc': return await compareRoute(env, body, now);
      case '/resv/owncopy-status': return await owncopyRoute(env, now);
      case '/resv/check': return await checkRoute(env, body, now);
      case '/resv/truth': return await truthRoute(env, body, now);
      case '/resv/status': return body.light === true ? await lightStatusRoute(env) : await statusRoute(env, now);
      case '/resv/op': return await opRoute(env, body, now);
      case '/resv/confirm': return await confirmRoute(env, body, now);
      case '/resv/void': return await voidRoute(env, body, now);
      case '/resv/ack': return await ackRoute(env, body, now);
      case '/resv/outbox': return await outboxRoute(env, body, now, null);
      case '/resv/member-lag': return await memberLagRoute(env, body, now);
      case '/resv/op-detail': return await opDetailRoute(env, body);
      case '/resv/resolve': return await resolveRoute(env, body, now);
      case '/resv/outbox-retry': return await outboxRetryRoute(env, now);
      default: return fail('NOT_FOUND', 404);
    }
  } catch (e) {
    console.error('resv', 'INTERNAL');            // ★例外の文を出さない（行の値が入りうる）
    return fail('INTERNAL', 500);
  }
}

// 見張り（名前つき CHECK）で戻った batch を固定のコードにする
function guardFail(e) {
  const g = guardNameOf(e);
  if (!g) return null;
  return fail(GUARD_TO_CODE[g] || 'GUARD', 409, { guard: g });
}
async function runBatch(env, list) {
  return env.DB.batch(list.map(([q, a]) => env.DB.prepare(q).bind(...(a || []))));
}

// ============================================================
// /resv/import（§3-5）
// ============================================================
async function importRoute(env, body, now) {
  if (body.reset === true) return importReset(env, now);
  const runId = String(body.runId || '');
  if (!RUN_ID_RE.test(runId)) return fail('BAD_RUN_ID');
  if (body.start === true) return importStart(env, runId, now);
  if (body.final === true) return importFinal(env, runId, body, now);
  if (body.release === true) return importRelease(env, runId, now);
  return importPart(env, runId, body, now);
}

async function importStart(env, runId, now) {
  try {
    await runBatch(env, [
      [SQL_LEDGER, []],
      [SQL_TAKE, [runId, now]],
      [SQL_HOLD, [runId, now]],
      ['INSERT INTO booking_import_runs (run_id, started_at) VALUES (?1, ?2) ON CONFLICT(run_id) DO NOTHING', [runId, now]],
      //   同じ回の作業の記録だけ残す（前の回の行の記録は消す＝表を増やし続けない）
      ['DELETE FROM booking_import_rows WHERE run_id <> ?1', [runId]],
    ]);
  } catch (e) { const g = guardFail(e); if (g) return g; throw e; }
  const m = await env.DB.prepare('SELECT data_rev FROM booking_meta WHERE id = 1').first();
  return json({ success: true, started: true, dataRev: Number(m && m.data_rev) });
}

function addCount(obj, k, n = 1) { obj[k] = (obj[k] || 0) + n; }

async function importPart(env, runId, body, now) {
  const kind = String(body.kind || '');
  if (!['ledger', 'calendar', 'tcredit', 'cnote'].includes(kind)) return fail('BAD_KIND');
  const rows = body.rows;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return fail('BAD_ROWS');
  const ctxIn = body.ctx || {};
  const sessionMin = Number(ctxIn.sessionMin), trialMin = Number(ctxIn.trialMin);
  if (!(isInt(sessionMin) && sessionMin > 0 && sessionMin <= 600 && isInt(trialMin) && trialMin > 0 && trialMin <= 600)) return fail('BAD_CTX');
  const ctx = { nowMs: now, sessionMin, trialMin, runId, at: now };
  for (const r of rows) {
    if (!r || typeof r !== 'object' || !isInt(r.rowNo) || r.rowNo < 1) return fail('BAD_ROWS');
  }

  const skipped = {}, skipRows = {}, overlapShapes = {};
  const seen = [];          // [row_no, rid, code]（booking_import_rows に残す）
  const skip = (rowNo, rid, code) => {
    addCount(skipped, code);
    (skipRows[code] = skipRows[code] || []).length < MAX_ROWNO_LIST && skipRows[code].push(rowNo);
    seen.push([rowNo, rid || null, code]);
  };

  // ---- 読むだけの段：順変換 ----
  const cand = [];          // [{ rowNo, b|r, key }]
  let noteOther = 0, noSource = 0;
  for (const r of rows) {
    let t;
    if (kind === 'ledger') t = await ledgerToBooking(r.cells, ctx);
    else if (kind === 'calendar') t = await calendarToBooking(r.item, ctx);
    else if (kind === 'tcredit') t = tcreditToRow(r.cells, r.rowNo, ctx);
    else t = cnoteToRow(r.cells, r.rowNo, ctx);
    if (!t.ok) { skip(r.rowNo, t.rid, t.code); continue; }
    //   トレーナーの予定ID（GAS の _lbResvMatchEvents が拾えたものだけ・今日以降の生きた行）。拾えなければ NULL＝その予定は印があっても外さない
    if (kind === 'ledger' && t.b.occupies_trainer === 1 && typeof r.trainerEventId === 'string' && /^[A-Za-z0-9_@.#-]{1,256}$/.test(r.trainerEventId)) {
      t.b.trainer_event_id = r.trainerEventId;
    }
    if (t.noteOther) noteOther++;
    if (t.noSource) noSource++;   // 書くが数える（行番号の ID＝行の挿入でずれる・照合で必ず見る）
    const key = t.b ? t.b.reservation_id : (t.r.credit_id || t.r.res_id);
    cand.push({ rowNo: r.rowNo, b: t.b, r: t.r, key });
  }

  // ---- 同じ回の中の重複（part の中・前の part）----
  //   ★前の part で同じ行番号を書いた（応答が届かず GAS が送り直した）は重複ではない
  const prev = new Map();   // key -> row_no（この回で既に書いた／数えた行）
  const keys = [...new Set(cand.map((x) => x.key))];
  for (let i = 0; i < keys.length; i += 80) {
    const part = keys.slice(i, i + 80);
    const r = await env.DB.prepare(
      `SELECT reservation_id, row_no FROM booking_import_rows WHERE run_id = ? AND kind = ? AND reservation_id IN (${part.map(() => '?').join(',')})`
    ).bind(runId, kind, ...part).all();
    for (const x of (r && r.results) || []) prev.set(String(x.reservation_id), Number(x.row_no));
  }
  const dupCode = kind === 'tcredit' ? 'tc_dup' : (kind === 'cnote' ? 'cn_dup' : 'dup_id');
  const byKey = new Map();
  for (const x of cand) { const a = byKey.get(x.key) || []; a.push(x); byKey.set(x.key, a); }
  const drop = new Set();         // 書かない（このpartの）行
  const undo = [];                // 前の part で書いた同じ ID の行（消す）
  for (const [k, list] of byKey) {
    const p = prev.get(k);
    const crossDup = p != null && !list.some((x) => x.rowNo === p);
    if (list.length > 1 || crossDup) {
      for (const x of list) drop.add(x);
      if (crossDup) undo.push([k, p]);
    }
  }
  for (const x of drop) skip(x.rowNo, x.key, dupCode);
  let live = cand.filter((x) => !drop.has(x));

  // ---- bookings だけ：origin の衝突・session／alloc_key の重複・未来の重なり ----
  if (kind === 'ledger' || kind === 'calendar') {
    const rids = live.map((x) => x.b.reservation_id);
    const sids = live.map((x) => x.b.session_id).filter((s) => s != null);
    const aks = live.map((x) => x.b.alloc_key);
    const existing = new Map(), bySid = new Map(), byAk = new Map();
    const q = async (col, list, fn) => {
      for (let i = 0; i < list.length; i += 80) {
        const part = list.slice(i, i + 80);
        if (!part.length) continue;
        const r = await env.DB.prepare(
          `SELECT reservation_id, session_id, alloc_key, origin FROM bookings WHERE ${col} IN (${part.map(() => '?').join(',')})`
        ).bind(...part).all();
        for (const x of (r && r.results) || []) fn(x);
      }
    };
    await q('reservation_id', rids, (x) => existing.set(String(x.reservation_id), x));
    await q('session_id', sids, (x) => bySid.set(String(x.session_id), String(x.reservation_id)));
    await q('alloc_key', aks, (x) => byAk.set(String(x.alloc_key), String(x.reservation_id)));
    //   origin の違う同じ ID があれば、その part を丸ごと書かない（関門① 指摘14）
    const collide = live.filter((x) => { const e = existing.get(x.b.reservation_id); return e && e.origin !== x.b.origin; });
    if (collide.length) {
      return json({ success: false, code: 'ORIGIN_COLLISION', part: body.part, rejected: rows.length,
                    rows: collide.slice(0, MAX_ROWNO_LIST).map((x) => x.rowNo) }, 409);
    }
    //   session_id・alloc_key の一意（part の中と D1 の別の予約）
    const sidSeen = new Map(), akSeen = new Map();
    for (const x of live) {
      if (x.b.session_id != null) sidSeen.set(x.b.session_id, (sidSeen.get(x.b.session_id) || 0) + 1);
      akSeen.set(x.b.alloc_key, (akSeen.get(x.b.alloc_key) || 0) + 1);
    }
    const bad2 = new Set();
    for (const x of live) {
      const s = x.b.session_id;
      if (s != null && (sidSeen.get(s) > 1 || (bySid.has(s) && bySid.get(s) !== x.b.reservation_id))) { bad2.add(x); skip(x.rowNo, x.key, 'dup_session'); continue; }
      const ak = x.b.alloc_key;
      if (akSeen.get(ak) > 1 || (byAk.has(ak) && byAk.get(ak) !== x.b.reservation_id)) { bad2.add(x); skip(x.rowNo, x.key, 'dup_alloc_key'); }
    }
    live = live.filter((x) => !bad2.has(x));
    //   未来の重なり（12/1 以降の booked）。D1 に既にある行は、この part の時間の範囲だけ読む
    const fut = live.filter((x) => x.b.status === 'booked' && x.b.start_at >= OVERLAP_FROM_MS);
    let exist = [];
    if (fut.length) {
      const lo = Math.min(...fut.map((x) => x.b.start_at)), hi = Math.max(...fut.map((x) => x.b.end_at));
      const r = await env.DB.prepare(
        `SELECT reservation_id, customer_id, trainer_id, start_at, end_at, status, occupies_facility, occupies_trainer
           FROM bookings WHERE status = 'booked' AND start_at >= ? AND start_at < ? AND end_at > ?`
      ).bind(OVERLAP_FROM_MS, hi, lo).all();
      exist = (r && r.results) || [];
    }
    const ov = findFutureOverlaps(live, exist);
    for (const k of Object.keys(ov.shapes)) addCount(overlapShapes, k, ov.shapes[k]);
    live = live.filter((x) => { if (ov.bad.has(x.b.reservation_id)) { skip(x.rowNo, x.key, 'overlap_future'); return false; } return true; });
  }

  // ---- 書く段：1つの batch（頭に印の見張り）。落ちたら part を丸ごと書かない ----
  const st = [[SQL_LEDGER, []], [SQL_HOLD, [runId, now]], [SQL_EXTEND, [runId, now]], [SQL_HOLD, [runId, now]]];
  for (const [k, p] of undo) {
    if (kind === 'ledger' || kind === 'calendar') st.push(['DELETE FROM bookings WHERE reservation_id = ?1 AND import_run = ?2 AND origin = ?3', [k, runId, kind]]);
    else if (kind === 'tcredit') st.push(["DELETE FROM booking_transfer_credits WHERE credit_id = ?1 AND import_run = ?2 AND origin = 'sheet'", [k, runId]]);
    else st.push(["DELETE FROM booking_cancel_notes WHERE res_id = ?1 AND import_run = ?2 AND origin = 'sheet'", [k, runId]]);
    st.push(['UPDATE booking_import_rows SET code = ?4 WHERE run_id = ?1 AND kind = ?2 AND row_no = ?3', [runId, kind, p, dupCode]]);
  }
  for (const x of live) {
    if (x.b) st.push([BOOKING_UPSERT_SQL, BOOKING_COLS.map((c) => x.b[c])]);
    else if (kind === 'tcredit') st.push([TC_UPSERT_SQL, TC_COLS.map((c) => x.r[c])]);
    else st.push([CN_UPSERT_SQL, CN_COLS.map((c) => x.r[c])]);
    seen.push([x.rowNo, x.key, null]);
  }
  for (const [rowNo, rid, code] of seen) {
    st.push([`INSERT INTO booking_import_rows (run_id, kind, row_no, reservation_id, code) VALUES (?1, ?2, ?3, ?4, ?5)
              ON CONFLICT(run_id, kind, row_no) DO UPDATE SET reservation_id = excluded.reservation_id, code = excluded.code`,
             [runId, kind, rowNo, rid, code]]);
  }
  try {
    await runBatch(env, st);
  } catch (e) {
    const g = guardNameOf(e);
    if (g === 'LEDGER' || g === 'RUN') return guardFail(e);
    return json({ success: false, code: 'PART_REJECTED', part: body.part, rejected: rows.length, constraint: constraintNameOf(e) }, 409);
  }
  return json({ success: true, part: body.part, kind, received: rows.length, written: live.length,
                skipped, skipRows, overlapShapes, noteOther, noSource });
}

async function importFinal(env, runId, body, now) {
  const srcFp = String(body.srcFp || '');
  if (!/^[0-9a-f]{64}$/.test(srcFp)) return fail('BAD_FP');
  const ledgerRows = Number(body.ledgerRows);
  if (!(isInt(ledgerRows) && ledgerRows >= 0)) return fail('BAD_COUNTS');
  //   ★GAS の件数は数だけを受け直す（任意の文を保存しない）
  const gas = {};
  for (const [k, v] of Object.entries(body.counts || {})) if (/^[a-z_:0-9]{1,40}$/.test(k) && isInt(v)) gas[k] = v;
  const agg = await env.DB.prepare(
    `SELECT kind, IFNULL(code, 'written') AS code, COUNT(*) AS n FROM booking_import_rows WHERE run_id = ? GROUP BY kind, code`
  ).bind(runId).all();
  const worker = {};
  for (const x of (agg && agg.results) || []) worker[x.kind + ':' + x.code] = Number(x.n);
  const stale = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM bookings WHERE origin IN ('ledger','calendar') AND (import_run IS NULL OR import_run <> ?)"
  ).bind(runId).first();
  const counts = { gas, worker, stale_d1_only: Number(stale && stale.n) };
  try {
    await runBatch(env, [
      [SQL_LEDGER, []],
      [SQL_HOLD, [runId, now]],
      ['UPDATE booking_import_runs SET finished_at = ?2, ledger_rows = ?3, src_fp = ?4, counts_json = ?5 WHERE run_id = ?1',
       [runId, now, ledgerRows, srcFp, JSON.stringify(counts)]],
      [SQL_RELEASE, [runId]],
    ]);
  } catch (e) { const g = guardFail(e); if (g) return g; throw e; }
  return json({ success: true, final: true, counts });
}

//   途中で止めた回が印を放す（データに触らない。続きは同じ runId の start で取り直す）。他の回の印は放さない
async function importRelease(env, runId, now) {
  try {
    await runBatch(env, [[SQL_HOLD, [runId, now]], [SQL_RELEASE, [runId]]]);
  } catch (e) { const g = guardFail(e); if (g) return g; throw e; }
  return json({ success: true, released: true });
}

async function importReset(env, now) {
  const resetId = 'reset:' + crypto.randomUUID();
  try {
    await runBatch(env, [
      [SQL_LEDGER, []],
      [SQL_RESET_BUSY, [null, now]],
      [SQL_TAKE, [resetId, now]],
      [SQL_HOLD, [resetId, now]],
      ["DELETE FROM bookings WHERE origin IN ('ledger','calendar')", []],
      ["DELETE FROM booking_transfer_credits WHERE origin = 'sheet'", []],
      ["DELETE FROM booking_cancel_notes WHERE origin = 'sheet'", []],
      ['DELETE FROM booking_import_rows', []],
      [SQL_DATA_REV_BUMP, []],
      [SQL_RELEASE, [resetId]],
    ]);
  } catch (e) { const g = guardFail(e); if (g) return g; throw e; }
  return json({ success: true, reset: true });
}

// ============================================================
// /resv/rows（§5 の2・照合の材料。GAS だけが読む）
// ============================================================
async function rowsRoute(env, body) {
  const what = String(body.what || 'bookings');
  const part = Number(body.part || 0);
  if (!(isInt(part) && part >= 0)) return fail('BAD_PART');
  const off = part * MAX_ROWS;
  const meta = await env.DB.prepare('SELECT truth, data_rev, active_run FROM booking_meta WHERE id = 1').first();
  const lr = await env.DB.prepare('SELECT run_id, finished_at FROM booking_import_runs ORDER BY started_at DESC, run_id DESC LIMIT 1').first();
  const head = { dataRev: Number(meta && meta.data_rev), truth: meta && meta.truth, busy: !!(meta && meta.active_run),
                 runId: lr ? lr.run_id : null, runFinished: !!(lr && lr.finished_at != null) };
  if (what === 'bookings') {
    const r = await env.DB.prepare(
      `SELECT * FROM bookings ORDER BY reservation_id LIMIT ${MAX_ROWS} OFFSET ?`).bind(off).all();
    const rows = ((r && r.results) || []).map((b) => ({
      rid: b.reservation_id, origin: b.origin, kind: b.kind, row: ledgerRowFromBooking(b),
      end: Number(b.end_at), b1: b.b1_event_id, te: b.trainer_event_id,
      occF: Number(b.occupies_facility), occT: Number(b.occupies_trainer), cq: Number(b.consumes_quota),
      ps: b.payment_status, noteOther: b.note_suffix === '?other' ? 1 : 0,
    }));
    //   導出した列 consumes_quota の性質（引当の集合と一致するか・順変換の JS とは別の SQL・設計69 §5）。part 0 だけ
    let props;
    if (part === 0) {
      const one = async (q) => Number(((await env.DB.prepare(q).first()) || {}).n || 0);
      props = {
        cq_no_alloc: await one(`SELECT COUNT(*) AS n FROM bookings b WHERE b.consumes_quota = 1 AND b.status IN ('booked','consumed')
          AND NOT EXISTS (SELECT 1 FROM reservation_allocations a WHERE a.reservation_id = b.alloc_key AND a.customer_id = b.customer_id AND a.source IN ('monthly','ticket','pair'))`),
        alloc_no_cq: await one(`SELECT COUNT(*) AS n FROM reservation_allocations a WHERE a.source IN ('monthly','ticket','pair')
          AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.alloc_key = a.reservation_id AND b.customer_id = a.customer_id AND b.consumes_quota = 1 AND b.status IN ('booked','consumed'))`),
        tr_no_alloc: await one(`SELECT COUNT(*) AS n FROM bookings b WHERE b.kind = 'transfer' AND b.consumes_quota = 0 AND b.customer_id IS NOT NULL AND b.status IN ('booked','consumed')
          AND NOT EXISTS (SELECT 1 FROM reservation_allocations a WHERE a.reservation_id = b.alloc_key AND a.customer_id = b.customer_id AND a.source = 'transfer')`),
        alloc_no_tr: await one(`SELECT COUNT(*) AS n FROM reservation_allocations a WHERE a.source = 'transfer'
          AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.alloc_key = a.reservation_id AND b.customer_id = a.customer_id AND b.kind = 'transfer' AND b.status IN ('booked','consumed'))`),
      };
    }
    return json({ success: true, ...head, what, part, rows, props, more: rows.length === MAX_ROWS });
  }
  if (what === 'skips') {
    const r = await env.DB.prepare(
      `SELECT kind, reservation_id, code FROM booking_import_rows WHERE run_id = ? AND code IS NOT NULL AND reservation_id IS NOT NULL
        ORDER BY kind, row_no LIMIT ${MAX_ROWS} OFFSET ?`).bind(lr ? lr.run_id : '', off).all();
    const rows = ((r && r.results) || []).map((x) => ({ kind: x.kind, rid: x.reservation_id, code: x.code }));
    return json({ success: true, ...head, what, part, rows, more: rows.length === MAX_ROWS });
  }
  if (what === 'tcredit') {
    const r = await env.DB.prepare(`SELECT * FROM booking_transfer_credits ORDER BY credit_id LIMIT ${MAX_ROWS} OFFSET ?`).bind(off).all();
    const rows = ((r && r.results) || []).map((t) => ({ id: t.credit_id, origin: t.origin,
      row: [t.customer_id, Number(t.granted_at), Number(t.expires_at), t.used_at == null ? '' : Number(t.used_at),
            t.source_reservation_id == null ? '' : t.source_reservation_id, t.note] }));
    return json({ success: true, ...head, what, part, rows, more: rows.length === MAX_ROWS });
  }
  if (what === 'cnote') {
    const r = await env.DB.prepare(`SELECT * FROM booking_cancel_notes ORDER BY res_id LIMIT ${MAX_ROWS} OFFSET ?`).bind(off).all();
    const rows = ((r && r.results) || []).map((c) => ({ id: c.res_id, origin: c.origin,
      row: [c.res_id, Number(c.cancelled_at), c.start_at == null ? '' : Number(c.start_at), c.trainer_id || '', c.customer_id || '',
            c.actor, c.outcome, c.transfer, c.reason_key, c.trainer_reason, c.note == null ? '' : c.note, c.note_purged_at,
            c.notified, c.ids_purged_at] }));
    return json({ success: true, ...head, what, part, rows, more: rows.length === MAX_ROWS });
  }
  return fail('BAD_WHAT');
}

// ============================================================
// /resv/compare-calc（§4）：今の入力（calc_reservation_rows）と bookings からの入力で割当器を回して比べる
// ============================================================
function monthKeyJst(ms) {
  const d = new Date(ms + 9 * 3600000);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}
// 割当器に渡る1行ずつの形を、鍵を stableSessionKey にそろえて並べる（行の順・'row'+i に依らない）
async function normSessionsFromRows(rows, cid) {
  const out = [];
  for (const r of rows || []) {
    const s = _lbResvValsToSessions([r], cid, (v) => (v == null ? null : new Date(Number(v))));
    if (!s.length) continue;
    const x = s[0];
    out.push([await stableSessionKey(r), x.startAt, x.channel, x.attendeeCount, x.packKind, x.bookType].join('|'));
  }
  out.sort();
  return out;
}
function normRemain(a) {
  return JSON.stringify({ ok: a.ok, monthlyRem: a.monthlyRem, ticketRem: a.ticketRem, ticketTotal: a.ticketTotal,
    ticketPacks: a.ticketPacks, ticketRemPair: a.ticketRemPair, ticketRemNormal: a.ticketRemNormal, pairPackMax: a.pairPackMax,
    freq: a.freq, avail: a.avail, lent: a.lent, issues: (a.issues || []).map((x) => x && x.code).sort() });
}
async function compareRoute(env, body, now) {
  const offset = Number(body.offset || 0), limit = Math.min(Number(body.limit || 20), 50);
  if (!(isInt(offset) && offset >= 0 && isInt(limit) && limit > 0)) return fail('BAD_PAGE');
  const meta = await env.DB.prepare('SELECT data_rev, active_run FROM booking_meta WHERE id = 1').first();
  const latest = await env.DB.prepare('SELECT run_id, finished_at FROM booking_import_runs ORDER BY started_at DESC, run_id DESC LIMIT 1').first();
  const sync = await env.DB.prepare("SELECT key, synced_at FROM sync_state WHERE key IN ('calcContracts','calcReservations','opening')").all();
  const syncOk = ((sync && sync.results) || []).length === 3
    && ((sync && sync.results) || []).every((x) => now - Number(x.synced_at || 0) < CALC_FRESH_MS);
  const ready = !!(latest && latest.finished_at != null) && !(meta && meta.active_run) && syncOk;
  const ids = await env.DB.prepare(
    `SELECT customer_id FROM (SELECT customer_id FROM calc_reservation_rows UNION SELECT customer_id FROM bookings WHERE customer_id IS NOT NULL)
      ORDER BY customer_id`).all();
  const all = ((ids && ids.results) || []).map((x) => String(x.customer_id));
  const page = all.slice(offset, offset + limit);
  const counts = { match: 0, not_compared: 0, diff: 0 };
  const mm = {};
  const nowKey = monthKeyJst(now);
  for (const cid of page) {
    if (!ready) { counts.not_compared++; continue; }
    const a = await loadCalcInputWithRows(env, cid, 'ledger');
    const b = await loadCalcInputWithRows(env, cid, 'd1');
    if (!a.ok || !b.ok) { counts.not_compared++; continue; }
    const sa = await normSessionsFromRows(a._resvRows, cid);
    const sb = await normSessionsFromRows(b._resvRows, cid);
    const ra = normRemain(_lbComputeRemaining(cid, a.rows, a.sessions, nowKey, now, 1 / 3, a.opening));
    const rb = normRemain(_lbComputeRemaining(cid, b.rows, b.sessions, nowKey, now, 1 / 3, b.opening));
    const da = JSON.stringify(sa) + ra, db = JSON.stringify(sb) + rb;
    if (da === db) { counts.match++; continue; }
    counts.diff++;
    mm[(await sha256hex('cid:' + cid)).slice(0, 24)] = (await sha256hex(da + '\u0000' + db)).slice(0, 24);
  }
  return json({ success: true, nTotal: all.length, offset, next: offset + page.length < all.length ? offset + page.length : null,
                counts, mm, dataRev: Number(meta && meta.data_rev), runId: latest ? latest.run_id : null, ready });
}
async function loadCalcInputWithRows(env, cid, source) {
  const x = await loadCalcInput(env, cid, { source });
  if (!x.ok) return x;
  // stableSessionKey に渡す元の行（台帳の形）を読み直す
  let rows = [];
  if (source === 'd1') {
    const r = await env.DB.prepare('SELECT * FROM bookings WHERE customer_id = ?').bind(cid).all();
    rows = ((r && r.results) || []).map(ledgerRowFromBooking);
  } else {
    const r = await env.DB.prepare('SELECT row_json FROM calc_reservation_rows WHERE customer_id = ?').bind(cid).all();
    for (const y of (r && r.results) || []) { try { rows.push(JSON.parse(y.row_json)); } catch (_) {} }
  }
  return Object.assign({}, x, { _resvRows: rows });
}

// ============================================================
// /resv/owncopy-status（§3-6）：自分が書いた予定を外した数・外せなかった数（件数だけ）
// ============================================================
async function owncopyRoute(env, now) {
  const meta = await env.DB.prepare('SELECT data_rev FROM booking_meta WHERE id = 1').first();
  const snap = await env.DB.prepare(
    `SELECT a.generation AS generation, s.horizon_start AS hs, s.horizon_end AS he, s.calendars AS calendars
       FROM calendar_active a LEFT JOIN calendar_snapshot s ON s.generation = a.generation WHERE a.id = 1`).first();
  const lr = await env.DB.prepare('SELECT run_id FROM booking_import_runs ORDER BY started_at DESC, run_id DESC LIMIT 1').first();
  const base = { success: true, dataRev: Number(meta && meta.data_rev), runId: lr ? lr.run_id : null };
  if (!snap || snap.generation == null || snap.hs == null) return json(Object.assign(base, { usable: false, reason: 'missing', calGen: null, counts: { not_compared: 1 }, nTotal: 0 }));
  let required = [];
  try { required = JSON.parse(snap.calendars).map((c) => ({ calendarId: c.calendar_id, role: c.role, trainerId: c.trainer_id })); } catch (_) { required = []; }
  if (!required.length) return json(Object.assign(base, { usable: false, reason: 'calendars', calGen: Number(snap.generation), counts: { not_compared: 1 }, nTotal: 0 }));
  const r = await readCalendarWithoutOwn(env, { fromMs: Number(snap.hs), toMs: Number(snap.he), ruleVersion: ruleVersionOf(env),
    flag1f: flag1fOf(env), requiredCalendars: required, nowMs: now });
  if (!r.usable) return json(Object.assign(base, { usable: false, reason: String(r.reason || 'unknown'), calGen: r.generation == null ? null : Number(r.generation), counts: { not_compared: 1 }, nTotal: 0 }));
  const c = r.counts;
  return json(Object.assign(base, { usable: true, calGen: Number(r.generation), nTotal: r.events.length + c.own,
    counts: { own: c.own, none: c.none, own_unknown: c.own_unknown, own_mismatch: c.own_mismatch, own_bad: c.own_bad, untagged_reserved: c.untagged_reserved } }));
}

// ============================================================
// /resv/check（§5）：検査の結果を1つの batch で残す
// ============================================================
//   ok に数えない（0でなくてよい）鍵。これ以外の鍵は全部0でなければ ok=0（知らない鍵は ok にしない）
const NEUTRAL = {
  reconcile: new Set(['match', 'note_other', 'tc_match', 'cn_match', 'cal_match', 'tc_no_source', 'overage_diff']),
  compare: new Set(['match']),
  owncopy: new Set(['own', 'none', 'untagged_reserved']),
};
async function checkRoute(env, body, now) {
  const kind = String(body.kind || '');
  if (!NEUTRAL[kind]) return fail('BAD_KIND');
  const runId = String(body.runId || '');
  if (!RUN_ID_RE.test(runId)) return fail('BAD_RUN_ID');
  const dataRev = body.dataRev, seqS = body.seqStart, seqE = body.seqEnd, nTotal = body.nTotal;
  if (![dataRev, seqS, seqE, nTotal].every((v) => isInt(v) && v >= 0)) return fail('BAD_COUNTS');
  const fpS = String(body.fpStart || ''), fpE = String(body.fpEnd || '');
  if (!/^[0-9a-f]{64}$/.test(fpS) || !/^[0-9a-f]{64}$/.test(fpE)) return fail('BAD_FP');
  const calGen = body.calGen == null ? null : Number(body.calGen);
  if (kind === 'owncopy' && !isInt(calGen)) return fail('BAD_CAL_GEN');
  const counts = {};
  for (const [k, v] of Object.entries(body.counts || {})) {
    if (!/^[a-z_:0-9]{1,40}$/.test(k) || !isInt(v) || v < 0) return fail('BAD_COUNTS');
    counts[k] = v;
  }
  if (kind === 'compare') {
    //   差は2回続けて同じときだけ mismatch、1回だけは moved（一致とは数えない・§4 鮮度）
    const prev = await env.DB.prepare("SELECT counts_json FROM booking_checks WHERE kind = 'compare' ORDER BY at DESC LIMIT 1").first();
    let pm = {};
    try { pm = (JSON.parse((prev && prev.counts_json) || '{}')._mm) || {}; } catch (_) { pm = {}; }
    const mm = {};
    for (const [k, v] of Object.entries(body.mm || {})) if (/^[0-9a-f]{24}$/.test(k) && /^[0-9a-f]{24}$/.test(String(v))) mm[k] = String(v);
    delete counts.diff;
    counts.mismatch = 0; counts.moved = 0;
    for (const [k, v] of Object.entries(mm)) { if (pm[k] === v) counts.mismatch++; else counts.moved++; }
    counts._mm = mm;
  }
  const bad = Object.entries(counts).some(([k, v]) => k !== '_mm' && !NEUTRAL[kind].has(k) && v !== 0);
  const ok = (nTotal > 0 && !bad && seqS === seqE && fpS === fpE) ? 1 : 0;
  try {
    await runBatch(env, [
      [SQL_CHECK_READY, [runId, dataRev]],
      [`INSERT INTO booking_checks (check_id, run_id, kind, ok, data_rev, src_seq_start, src_seq_end, src_fp_start, src_fp_end, cal_gen, n_total, counts_json, at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
        ON CONFLICT(check_id) DO UPDATE SET ok = excluded.ok, data_rev = excluded.data_rev, src_seq_start = excluded.src_seq_start,
          src_seq_end = excluded.src_seq_end, src_fp_start = excluded.src_fp_start, src_fp_end = excluded.src_fp_end,
          cal_gen = excluded.cal_gen, n_total = excluded.n_total, counts_json = excluded.counts_json, at = excluded.at`,
       [kind + ':' + runId, runId, kind, ok, dataRev, seqS, seqE, fpS, fpE, calGen, nTotal, JSON.stringify(counts), now]],
    ]);
  } catch (e) {
    if (guardNameOf(e) === 'READY') return fail('CHECK_STALE', 409);
    throw e;
  }
  const outCounts = Object.assign({}, counts); delete outCounts._mm;
  return json({ success: true, kind, ok, counts: outCounts });
}

// ============================================================
// /resv/truth（§5-2）
// ============================================================
async function truthRoute(env, body, now) {
  const to = String(body.to || '');
  if (to === 'ledger') return truthLedgerRoute(env, now);   // 戻し（設計105 §5-3 ⑥・resv-outbox.js）
  if (to !== 'd1') return fail('BAD_TO');
  try {
    await runBatch(env, [
      [SQL_TRUTH_REAP, [now]],
      [SQL_TRUTH_READY, [now]],
      [SQL_TRUTH_SET, [now]],
      [SQL_TRUTH_AFTER, []],
    ]);
  } catch (e) { const g = guardFail(e); if (g) return g; throw e; }
  return json({ success: true, truth: 'd1' });
}

//   GAS が作る回の ID の形（'R'+時刻14桁+'_'+UUID の先頭8字・gas/PushToEdge.js の lbResvExport）だけをそのまま返す。
//   それ以外の形（手で付けた runId 等）は中身を返さない（関門② 2026-12-15：任意の文字列を status に出さない）
function safeRunId(v) {
  if (v == null || v === '') return null;
  return /^R\d{14}_[0-9a-f]{8}$/.test(String(v)) ? String(v) : '(form)';
}
// 軽い版（設計105 §2-2 ⑥）：S3 の GAS が ledger で書く前に1回だけ truth を読む。booking_meta の1行だけ・件数も行も返さない
async function lightStatusRoute(env) {
  const m = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
  return json({ success: true, build: RESV_BUILD, truth: m && m.truth != null ? String(m.truth) : null });
}

async function statusRoute(env, now) {
  const m = await env.DB.prepare('SELECT truth, changed_at, active_run, active_until, data_rev FROM booking_meta WHERE id = 1').first();
  const latest = await env.DB.prepare('SELECT run_id, started_at, finished_at, ledger_rows, counts_json FROM booking_import_runs ORDER BY started_at DESC, run_id DESC LIMIT 1').first();
  let checks = [];
  if (latest) {
    const r = await env.DB.prepare('SELECT kind, ok, data_rev, n_total, counts_json, at FROM booking_checks WHERE run_id = ?').bind(latest.run_id).all();
    checks = ((r && r.results) || []).map((c) => {
      let counts = {}; try { counts = JSON.parse(c.counts_json); delete counts._mm; } catch (_) {}
      return { kind: c.kind, ok: Number(c.ok), dataRev: Number(c.data_rev), nTotal: Number(c.n_total), counts, at: Number(c.at) };
    });
  }
  const n = await env.DB.prepare('SELECT origin, status, COUNT(*) AS n FROM bookings GROUP BY origin, status').all();
  let counts = null; try { counts = latest && latest.counts_json ? JSON.parse(latest.counts_json) : null; } catch (_) {}
  //   ★途中で止まった回を続きから流せるように（2026-12-15）：回の ID と、この回で Worker が受けた行の数（種類ごと）。
  //     GAS の part は ledger→calendar→tcredit→cnote の順に400行ずつなので、種類ごとの数から続きの fromPart が出せる。
  //     ID は乱数と時刻だけ（個人情報なし）。行の中身は返さない
  let received = null;
  if (latest) {
    const rr = await env.DB.prepare('SELECT kind, COUNT(*) AS n FROM booking_import_rows WHERE run_id = ? GROUP BY kind').bind(latest.run_id).all();
    received = {};
    for (const x of (rr && rr.results) || []) received[x.kind] = Number(x.n);
  }
  return json({ success: true, build: RESV_BUILD, truth: m && m.truth, busy: !!(m && m.active_run && Number(m.active_until) >= now),
    activeRun: safeRunId(m && m.active_run), activeUntil: m && m.active_until != null ? Number(m.active_until) : null,
    dataRev: Number(m && m.data_rev), latest: latest ? { runId: safeRunId(latest.run_id), started_at: Number(latest.started_at), finished: latest.finished_at != null,
      ledgerRows: latest.ledger_rows == null ? null : Number(latest.ledger_rows), counts, received } : null,
    checks, bookings: ((n && n.results) || []).map((x) => ({ origin: x.origin, status: x.status, n: Number(x.n) })), s3: await outboxStatus(env, now) });
}

// ============================================================
// /resv/op（設計105 §2-3）：操作ID の照会と墓標。★いまは合言葉（GAS・作業依頼）だけ。画面から直接（LINE の ID トークン）は次の段で足す
//   返すのは状態だけ（done／not_done／pending／none／unknown）。予約ID・顧客ID・中身は返さない
// ============================================================
async function opRoute(env, body, now) {
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return fail('BAD_OP_ID');
  let row = await readOp(env, opId);
  if (!row && body.settle === true) {
    const [q, a] = settleStatement(opId, now);
    await env.DB.prepare(q).bind(...a).run();
    row = await readOp(env, opId);   // 置いた墓標か、すれ違って先に入った確定の行
  }
  return json({ success: true, state: opStateOf(row) });
}

export const _forTest = { NEUTRAL, MAX_ROWS };
