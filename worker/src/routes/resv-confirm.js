// 設計105 S3：予約の確定 /resv/confirm（GAS の合言葉だけ・I15）
//
//   ★GAS はロックの中で「カレンダーを読まない判定」を通した後にここを呼ぶ。Worker は D1 の不変条件（版・重なり・残数・鮮度・状態・確認中）だけを守る。
//     締め切り・受付の関門・出勤・連続ルールは判定しない（GAS が判定し、通ったものだけを送る・§2-1 A）。
//   ★1つの batch（設計69 §3-4 の並び）：
//     confirmHead（印・版・鮮度）→ PENDING → 予約の INSERT（write_token＝op_id）→（振替権の使用）→ clearGenerationStatements
//     → quotaUpsertStatements(gen=srcVer) → 引当（今の作り直しと同じ全部の入れ替え）→ markBuiltStatement(srcVer)
//     → confirmAllocGuards・confirmQuotaGuards・confirmOverlapGuards → outbox（running・token＝op_id:sync）→ confirmOpsInsert（phase:'confirmed'）
//   ★世代の契約：予約の変更は source_version を進めない。?gen＝読んだ source_version（頭の FRESH が「今も同じ・built も同じ」を確かめる）。
//     同じ世代の使い回しは clearGenerationStatements（印を全部外してから付け直す）と markBuiltStatement（source が同じなら built は同じ値のまま・行数を書き直す）が扱う
//   ★応答・ログに氏名・自由な文を出さない。予約ID は GAS（合言葉）にだけ返す
//
//   op：reserve（1件）／reserve_many（同じ会員の n 件・25日の自動予約・まとめて予約）。どちらも同じ経路（reserve は n=1）

import { computeCustomerBuild } from './quota.js';
import { loadCalcInput } from '../calc.js';
import { readSyncVersion, markBuiltStatement, overageJson } from '../lib/sync-version.js';
import { quotaUpsertStatements, clearGenerationStatements } from '../lib/quota-build.js';
import {
  confirmHead, confirmPendingGuard, confirmStateChange, confirmAllocGuards, confirmQuotaGuards, confirmOverlapGuards, confirmOpsInsert,
  allocExpect, guard, guardNameOf, constraintNameOf, GUARD_TO_CODE,
} from '../lib/booking-guard.js';
import { OP_ID_RE, readOp, entryVerdict, phaseOf } from '../lib/resv-op.js';
import { BOOKING_COLS } from '../lib/booking-import.js';
import { LB_RESV_RULES_VER, _lbIsFreeCancelWindowAt, _lbTransferExpiryAt } from '../booking-rules.js';
import { OP_SPECS, voidPlanOf } from './resv-ops.js';

export const RESV_RULES_VER = LB_RESV_RULES_VER;   // 規則の版（§4-1「規則の版」）。GAS と同じ写し（booking-rules.js・違えば RULES_MISMATCH）
export const CONFIRM_LEASE_MS = 10 * 60000;   // 同期の経路が持つリース（§4-1 ack とリース）
export const MONTHS_AHEAD = 2;            // 作り直しの範囲の先（GAS の LB_DW.MONTHS_AHEAD と同じ・PushToEdge.js:4491）
export const MANY_MAX = 20;               // reserve_many の1回の件数の上限（固定枠の月の回数×ペアの余裕）
export const TRANSFER_PAYMENT_FLAG = '振替5500(手動請求)';   // 台帳 col7（recordReservationLine と同じ値）
export const SESSION_MIN = { 30: 1, 60: 1, 90: 1 };
export const ACTORS = { customer: 1, trainer: 1, owner: 1, system: 1 };
export const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const RID_RE = /^[A-Za-z0-9_-]{1,80}$/;
export const CHANNEL_RE = /^[a-z_]{1,24}$/;
export const DAY = 86400000;

export const json = (b, s = 200) => new Response(JSON.stringify(b), {
  status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
export const refuse = (code, extra) => json(Object.assign({ success: false, code }, extra || {}), 409);
export const bad = (code) => json({ success: false, code }, 400);

// ---- 純粋な部品（検査から直接も呼ぶ）-----------------------------------------------

/** JST の 'YYYY-MM' */
export function jstMonthKey(ms) {
  const d = new Date(Number(ms) + 9 * 3600000);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}
function monthAhead(nowMs, n) {
  const d = new Date(Number(nowMs) + 9 * 3600000);
  let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1 + n;
  y += Math.floor((m - 1) / 12); m = ((m - 1) % 12) + 1;
  return y + '-' + String(m).padStart(2, '0');
}
/**
 * 作り直しの範囲（GAS の _edgeRebuildOne と同じ規則・PushToEdge.js:5017〜5027）。
 *   from＝棚卸しの記録開始月（無ければ null＝範囲が決まらない＝書かない）／to＝当月＋2 と、その会員の全部の予約（状態を問わない）の最も先の月の広いほう
 */
export function rebuildRange(opening, bookings, nowMs) {
  const from = opening && opening.recordsFrom ? String(opening.recordsFrom) : null;
  if (!from || !/^\d{4}-\d{2}$/.test(from)) return null;
  let to = monthAhead(nowMs, MONTHS_AHEAD);
  for (const b of bookings || []) { const mk = jstMonthKey(b.start_at); if (mk > to) to = mk; }
  if (from > to) to = from;
  return { from, to };
}
/** 台帳の行の種類と同じ規則（booking-import.js ledgerToBooking：体験＞振替＞通常） */
export function kindOf(bookType, channel) {
  if (String(bookType).indexOf('体験') >= 0) return 'trial';
  return channel === 'transfer' ? 'transfer' : 'normal';
}
export function jstStamp(ms) {
  const d = new Date(Number(ms) + 9 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds());
}
export async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 要求を検査して正規の形にする。ダメなら { code } */
export function normalizeReserve(body, nowMs) {
  const op = String(body.op || '');
  if (op !== 'reserve' && op !== 'reserve_many') return { code: 'BAD_OP' };
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return { code: 'BAD_OP_ID' };
  const actor = String(body.actor || '');
  if (!ACTORS[actor]) return { code: 'BAD_ACTOR' };
  const cid = String(body.customerId || '');
  if (!ID_RE.test(cid)) return { code: 'BAD_CUSTOMER' };
  const raw = op === 'reserve' ? [body] : body.items;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MANY_MAX || (op === 'reserve' && raw.length !== 1)) return { code: 'BAD_ITEMS' };
  const items = [];
  for (const it of raw) {
    if (!it || typeof it !== 'object') return { code: 'BAD_ITEMS' };
    const tid = String(it.trainerId || '');
    if (!ID_RE.test(tid)) return { code: 'BAD_TRAINER' };
    const startAt = it.startAt;
    if (!(typeof startAt === 'number' && Number.isSafeInteger(startAt))) return { code: 'BAD_START' };
    if (startAt <= nowMs || startAt > nowMs + 400 * DAY) return { code: 'BAD_START' };   // 過去・遠すぎる未来（GAS と同じ 400日）
    const min = Number(it.sessionMin);
    if (!SESSION_MIN[min]) return { code: 'BAD_LENGTH' };
    const bookType = String(it.bookType == null ? '' : it.bookType);
    if (bookType.length > 24 || /[|\n\r]/.test(bookType) || bookType.indexOf('オンライン') >= 0) return { code: 'BAD_BOOK_TYPE' };
    const att = Number(it.attendeeCount == null ? 1 : it.attendeeCount);
    if (att !== 1 && att !== 2) return { code: 'BAD_ATTENDEE' };
    const channel = String(it.channel || '');
    if (!CHANNEL_RE.test(channel)) return { code: 'BAD_CHANNEL' };
    items.push({ trainerId: tid, startAt, sessionMin: min, bookType, attendeeCount: att, channel });
  }
  if (items.filter((x) => x.channel === 'transfer').length > 1) return { code: 'BAD_ITEMS' };   // 振替権は1回の確定で1枚まで
  return { op, opId, actor, cid, items };
}
/** 要求の指紋（同じ op_id で中身が違えば OP_REUSED・§3-3）。鍵の並びを固定した JSON の SHA-256 */
export async function requestHash(n) {
  return sha256hex(JSON.stringify({ op: n.op, actor: n.actor, cid: n.cid,
    items: n.items.map((x) => [x.trainerId, x.startAt, x.sessionMin, x.bookType, x.attendeeCount, x.channel]) }));
}

/** 書く予約の行（Worker が作る行・origin='worker'）。uuid は検査で固定できるよう引数 */
export function newBookingRow(n, it, opId, nowMs, uuid) {
  const rid = 'W' + jstStamp(it.startAt) + '_' + it.trainerId + '_' + uuid.slice(0, 8);
  const sid = 'S' + uuid;
  const kind = kindOf(it.bookType, it.channel);
  return {
    reservation_id: rid, session_id: sid, alloc_key: sid, customer_id: n.cid, guest_name: null,
    trainer_id: it.trainerId, start_at: it.startAt, end_at: it.startAt + it.sessionMin * 60000, session_min: it.sessionMin,
    kind, book_type: it.bookType, attendee_count: it.attendeeCount, status: 'booked',
    occupies_facility: 1, occupies_trainer: 1,
    consumes_quota: it.channel === 'transfer' ? 0 : 1,              // 台帳の規則と同じ（振替は残数を使わない）
    payment_status: 'paid', legacy_derived: 0, channel: it.channel,
    payment_flag: it.channel === 'transfer' ? TRANSFER_PAYMENT_FLAG : '',
    note_suffix: '', changed_to: null,
    recorded_at_raw: String(Math.floor(nowMs / 60000) * 60000),     // 台帳の記録日時は分まで（シートに書いて読み直しても同じ値）
    b1_event_id: null, trainer_event_id: null, source_calendar_id: null, external_event_id: null,
    origin: 'worker', import_run: null, created_at: nowMs, updated_at: nowMs, write_token: opId,
  };
}
export const INSERT_BOOKING_SQL = `INSERT INTO bookings (${BOOKING_COLS.join(', ')}) VALUES (${BOOKING_COLS.map(() => '?').join(', ')})`;
export const OUTBOX_KINDS_RESERVE = ['cal_b1', 'cal_trainer', 'ledger'];

/**
 * 新しい予約の引当を確かめる（§4-1・設計69 §3-4「残数の超過」）。
 *   ★残数を使う予約（consumes_quota=1・paid）に monthly／ticket／pair の引当が無ければ NO_REMAIN（何も書かない）。
 *   ★book_type がペアなら引当もペア（GAS が決めた消化先と割当器の答えが違えば書かない＝REMAIN_DIFF）
 *   返す：{ ok, noRemain:[i], diff:[i], src:[{source, monthKey, packId}] }
 */
export function checkNewAllocs(rows, al) {
  const by = {};
  for (const r of (al && al.rows) || []) by[r.reservationId] = r;
  const out = { noRemain: [], diff: [], src: [] };
  rows.forEach((b, i) => {
    const a = by[b.alloc_key];
    out.src.push(a ? { source: a.source, monthKey: a.monthKey || null, packId: a.packId || null } : null);
    if (b.consumes_quota === 1) {
      if (!a || !(a.source === 'monthly' || a.source === 'ticket' || a.source === 'pair')) { out.noRemain.push(i); return; }
      if ((String(b.book_type).indexOf('ペア') >= 0) !== (a.source === 'pair')) out.diff.push(i);
    } else if (b.kind === 'transfer' && (!a || a.source !== 'transfer')) out.diff.push(i);
  });
  out.ok = !out.noRemain.length && !out.diff.length;
  return out;
}

// ---- 窓口 -------------------------------------------------------------------------

export async function confirmRoute(env, body, now, deps) {
  const uuid = (deps && deps.uuid) || (() => crypto.randomUUID());
  if (Number(body.rulesVer) !== RESV_RULES_VER) return refuse('RULES_MISMATCH');
  const spec = opSpecOf(String(body.op || ''));
  if (!spec) return bad('BAD_OP');
  const n = spec.normalize(body, now);
  if (n.code) return bad(n.code);
  const hash = await spec.hash(n);

  for (let attempt = 0; attempt < 2; attempt++) {
    // ---- 入口：同じ op_id の行（墓標を含む）----
    const prev = await readOp(env, n.opId);
    const v = entryVerdict(prev, hash);
    if (v === 'reused') return refuse('OP_REUSED');
    if (v === 'same') return replay(prev);

    const r = await spec.build(env, n, hash, now, uuid);
    if (r.response) return r.response;
    try {
      await env.DB.batch(r.stmts.map(([q, a]) => env.DB.prepare(q).bind(...(a || []))));
    } catch (e) {
      const g = guardNameOf(e);
      if (g === 'REV' && attempt === 0) continue;                 // 版が動いた＝読み直して1回だけやり直す
      if (g) return refuse(GUARD_TO_CODE[g] || 'GUARD', { guard: g });
      if (constraintNameOf(e) === 'UNIQUE:booking_ops.op_id') {   // 同じ op_id が同時に通った・墓標がすれ違った＝読み直す
        const again = await readOp(env, n.opId);
        const v2 = entryVerdict(again, hash);
        return v2 === 'same' ? replay(again) : refuse('OP_REUSED');
      }
      console.error('resv-confirm', 'WRITE_FAILED', constraintNameOf(e));   // ★名前だけ（行の値を出さない）
      return refuse('INTERNAL_MISMATCH', { why: 'write' });
    }
    if (r.after) await r.after();   // batch の後の別の文（キャンセルの記録・計画書 B4b）。失敗しても確定は成功のまま
    return json(r.okBody);
  }
  return refuse('REV_CONFLICT');
}

/** op の名前 → 検査・指紋・組み立て（reserve 系と cancel はこのファイル・他は resv-ops.js） */
function opSpecOf(op) {
  if (op === 'reserve' || op === 'reserve_many') return { normalize: normalizeReserve, hash: requestHash, build: buildPlan };
  if (op === 'cancel') return { normalize: (b) => normalizeCancel(b), hash: cancelHash, build: (env, n, h, now) => buildCancelPlan(env, n, h, now) };
  return Object.prototype.hasOwnProperty.call(OP_SPECS, op) ? OP_SPECS[op] : null;
}

function replay(row) {
  let res = {};
  try { res = JSON.parse(row.result_json); } catch (_) { res = {}; }
  const ph = phaseOf(row.result_json);
  if (ph === 'voided') return refuse('VOIDED');
  return json(Object.assign({}, res.reply || {}, { success: true, code: 'OK', phase: ph, replay: true }));
}

/** 読む → 計算する → 文を組み立てる。返す：{ response }（書かずに返す）か { stmts, okBody } */
async function buildPlan(env, n, hash, now, uuid) {
  // ---- 読む（版・世代・印は batch の見張りが確かめ直す）----
  const meta = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
  if (!meta || meta.truth !== 'd1') return { response: refuse('NOT_READY', { why: 'truth' }) };
  const revRow = await env.DB.prepare('SELECT rev FROM booking_member_rev WHERE customer_id = ?').bind(n.cid).first();
  const rev = revRow ? Number(revRow.rev) : 0;
  const ver = await readSyncVersion(env, n.cid);
  const srcVer = Number(ver.sourceVersion || 0);
  if (!(srcVer > 0) || Number(ver.builtVersion || 0) !== srcVer) return { response: refuse('NOT_FRESH') };

  const rows = n.items.map((it) => newBookingRow(n, it, n.opId, now, uuid()));
  const rb = await readBuild(env, n.cid, now, { addBookings: rows });
  if (rb.response) return rb;
  const { cb, range, ex } = rb;
  const chk = checkNewAllocs(rows, cb.al);
  if (chk.noRemain.length) return { response: refuse('NO_REMAIN', { items: chk.noRemain }) };
  if (chk.diff.length) return { response: refuse('REMAIN_DIFF', { items: chk.diff }) };

  // ---- 振替権（振替の予約は D1 の権利を同じ batch で used に・_lbUseTransferCredit と同じ「最短失効」）----
  const stmts = [];
  const tIdx = rows.findIndex((b) => b.channel === 'transfer');
  let creditId = null;
  if (tIdx >= 0) {
    const c = await env.DB.prepare(`SELECT credit_id FROM booking_transfer_credits
        WHERE customer_id = ? AND used_at IS NULL AND expires_at >= ? ORDER BY expires_at, credit_id LIMIT 1`).bind(n.cid, now).first();
    if (!c) return { response: refuse('NO_TRANSFER_CREDIT') };
    creditId = String(c.credit_id);
  }

  // ---- 文を組み立てる（設計69 §3-4 の並び）----
  stmts.push(...confirmHead({ cid: n.cid, rev, now, srcVer }));
  stmts.push(...confirmPendingGuard([n.cid], n.opId));
  for (const b of rows) stmts.push([INSERT_BOOKING_SQL, BOOKING_COLS.map((k) => (b[k] === undefined ? null : b[k]))]);
  if (creditId) {
    const rid = rows[tIdx].reservation_id;
    stmts.push(['UPDATE booking_transfer_credits SET used_at = ?2, used_by_rid = ?3 WHERE credit_id = ?1 AND used_at IS NULL AND expires_at >= ?2', [creditId, now, rid]]);
    stmts.push([guard('state', 'NOT EXISTS (SELECT 1 FROM booking_transfer_credits WHERE credit_id = ?1 AND used_by_rid = ?2 AND used_at = ?3)'), [creditId, rid, now]]);
  }
  const changed = rows.map((b) => b.reservation_id);
  stmts.push(...quotaStatements(n.cid, cb, range, ex, srcVer, now, changed));
  stmts.push(...confirmOverlapGuards(changed));

  // ---- outbox（同期の経路が持っている＝running・token は op_id:sync）----
  const token = n.opId + ':sync';
  const jobs = [];
  for (const b of rows) {
    for (const k of OUTBOX_KINDS_RESERVE) {
      const jobId = n.opId + ':' + b.reservation_id + ':' + k;
      jobs.push({ jobId, kind: k, reservationId: b.reservation_id });
      stmts.push([`INSERT INTO booking_outbox (job_id, op_id, reservation_id, kind, payload_json, status, attempts, next_at, lease_until, lease_token, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, 'running', 0, ?6, ?7, ?8, ?6)`,
        [jobId, n.opId, b.reservation_id, k, JSON.stringify({ rid: b.reservation_id, k }), now, now + CONFIRM_LEASE_MS, token]]);
    }
  }
  if (creditId) {
    const jobId = n.opId + ':' + rows[tIdx].reservation_id + ':transfer_credit';
    jobs.push({ jobId, kind: 'transfer_credit', reservationId: rows[tIdx].reservation_id });
    stmts.push([`INSERT INTO booking_outbox (job_id, op_id, reservation_id, kind, payload_json, status, attempts, next_at, lease_until, lease_token, created_at)
      VALUES (?1, ?2, ?3, 'transfer_credit', ?4, 'running', 0, ?5, ?6, ?7, ?5)`,
      [jobId, n.opId, rows[tIdx].reservation_id, JSON.stringify({ rid: rows[tIdx].reservation_id, k: 'transfer_credit', credit: creditId }), now, now + CONFIRM_LEASE_MS, token]]);
  }

  // ---- 最後の砦と結果（再送に返す応答・元の状態の控え）----
  const reply = {
    opId: n.opId, leaseToken: token,
    reservations: rows.map((b, i) => ({ reservationId: b.reservation_id, sessionId: b.session_id, startAt: b.start_at, endAt: b.end_at,
      kind: b.kind, alloc: chk.src[i], recordedAt: Number(b.recorded_at_raw) })),   // recordedAt：GAS が台帳の記録日時（11列目）に同じ値を書く
    jobs,
  };
  const result = { phase: 'confirmed', code: 'OK', op: n.op, at: now, reply,
    prev: { created: changed, credit: creditId } };   // void で戻すための控え（作った行・使った振替権）
  stmts.push(confirmOpsInsert({ op: n.opId, kind: n.op, actor: n.actor, cid: n.cid, primaryRid: rows[0].reservation_id,
    hash, result: JSON.stringify(result), now }));
  return { stmts, okBody: Object.assign({ success: true, code: 'OK', phase: 'confirmed' }, reply) };
}

/**
 * 引当と枠を作り直す材料を読んで計算する（確定と void で同じ・★範囲・計算・期待の値を1か所で作る）。
 *   opts.addBookings（これから書く行）・opts.patchBookings（batch で変える状態）を当てた入力で計算する
 *   返す：{ response }（書かずに返す）か { cb, range, ex }
 */
export async function readBuild(env, cid, now, opts) {
  const input = await loadCalcInput(env, cid, Object.assign({ source: 'd1', withBookings: true }, opts || {}));
  if (!input.ok) return { response: refuse('NOT_READY', { why: 'input' }) };
  const range = rebuildRange(input.opening, input.bookings, now);
  if (!range) return { response: refuse('NOT_READY', { why: 'range' }) };
  let cb;
  try { cb = computeCustomerBuild(cid, input, { from: range.from, to: range.to, now, carryRate: 1 / 3, withAlloc: true }); }
  catch (_) { return { response: refuse('NOT_READY', { why: 'calc' }) }; }
  if (cb.built.issues.length || cb.allocIssues.length || !cb.al || cb.al.computed !== true) return { response: refuse('NOT_READY', { why: 'calc' }) };
  const ex = allocExpect(cb, range);
  if (!ex) return { response: refuse('NOT_READY', { why: 'calc' }) };
  return { cb, range, ex };
}
/** 引当と枠の文と、その見張り（設計69 §3-4 (4)〜(6)）。世代は読んだ source_version（進めない） */
export function quotaStatements(cid, cb, range, ex, srcVer, now, changed) {
  const out = [];
  for (const g of clearGenerationStatements(cid)) out.push([g.sql, g.args || []]);
  for (const g of quotaUpsertStatements(cb.built, now, srcVer)) out.push([g.sql, g.args || []]);
  for (const g of cb.allocStmts) out.push([g.sql, g.args || []]);
  const mk = markBuiltStatement(cid, srcVer, now, {
    quotaRows: cb.built.monthly.length, packRows: cb.built.packs.length, fromMonth: range.from, toMonth: range.to,
    overageJson: overageJson(cb.al, jstMonthKey(now), range.from, range.to),
  });
  out.push([mk.sql, mk.args]);
  out.push(...confirmAllocGuards({ cid, delFrom: ex.delFrom, delTo: ex.delTo, expectAllocDigest: ex.digest, changed }));
  out.push(...confirmQuotaGuards({ cid, gen: srcVer, months: ex.months, packs: ex.packs, quotaRows: ex.quotaRows, packRows: ex.packRows }));
  return out;
}

// ============================================================
// /resv/void（§4-1）：確定と同じ契約の batch で、confirmed の op を取り消す（GAS のカレンダーの判定が NG・拾い役）
//   ★FRESH は見ない（voidHead）。TRUTH・REV・STATE（op が confirmed・その op の全部の行が write_token=op のまま booked）・ALLOC・QUOTA
//   ★全部か無か：控えの行の数と、今も op の書いたままの行の数が違えば batch ごと戻す（STATE_CONFLICT）
//   ★void の後に同じ op の確定が再送されても VOIDED（booking_ops の行がそのまま答える）。void の再送も VOIDED（冪等）
// ============================================================
export async function voidRoute(env, body, now) {
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return bad('BAD_OP_ID');
  return voidCore(env, opId, now, null);
}
/**
 * void の本体。resolved＝null（GAS・拾い役の void：confirmed のときだけ）か
 *   { reason, at }（オーナーの解決 /resv/resolve {to:'void'}：needs_owner のときだけ・result_json に resolved を足す）
 */
export async function voidCore(env, opId, now, resolved) {
  const fromPhase = resolved ? 'needs_owner' : 'confirmed';
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await readOp(env, opId);
    if (!row) return refuse('NO_OP');
    const ph = phaseOf(row.result_json);
    if (ph === 'voided' && !resolved) return json({ success: true, code: 'VOIDED', replay: true });
    if (ph !== fromPhase) return refuse(resolved ? 'NOT_NEEDS_OWNER' : 'STATE_CONFLICT', { phase: ph });
    let res;
    try { res = JSON.parse(row.result_json); } catch (_) { return refuse('INTERNAL_MISMATCH', { why: 'result' }); }
    //   op ごとの「戻すもの」（resv-ops.js voidPlanOf・控え prev から作る）。void を受けない op は NOT_VOIDABLE
    const vp = voidPlanOf(res, row);
    if (vp.code) return refuse(vp.code, vp.why ? { why: vp.why } : undefined);
    const cid = vp.cid;

    const meta = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
    if (!meta || meta.truth !== 'd1') return refuse('NOT_READY', { why: 'truth' });
    let rev = 0, srcVer = 0, rb = null;
    if (cid) {
      const revRow = await env.DB.prepare('SELECT rev FROM booking_member_rev WHERE customer_id = ?').bind(cid).first();
      rev = revRow ? Number(revRow.rev) : 0;
    }
    if (cid && vp.rebuild) {
      const ver = await readSyncVersion(env, cid);
      srcVer = Number(ver.sourceVersion || 0);
      if (!(srcVer > 0)) return refuse('NOT_READY', { why: 'version' });
      const patch = {};
      for (const rid of vp.created) patch[rid] = { status: 'cancelled' };
      for (const x of vp.restore) patch[x.rid] = { status: x.status, note_suffix: x.note_suffix, changed_to: x.changed_to };
      rb = await readBuild(env, cid, now, { patchBookings: patch });
      if (rb.response) return rb.response;
    }

    const stmts = [[guard('truth', `(SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'd1'`), []]];
    if (cid) {
      stmts.push(['INSERT INTO booking_member_rev (customer_id, rev, updated_at) VALUES (?1, 0, ?2) ON CONFLICT(customer_id) DO NOTHING', [cid, now]]);
      stmts.push([guard('rev', `(SELECT rev FROM booking_member_rev WHERE customer_id = ?1) IS NOT ?2`), [cid, rev]]);
      stmts.push(['UPDATE booking_member_rev SET rev = rev + 1, updated_at = ?2 WHERE customer_id = ?1 AND rev = ?3', [cid, now, rev]]);
    }
    stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM booking_ops WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = ?2)`), [opId, fromPhase]]);
    //   全部か無か：控えの全部の行が今も op の書いたまま（作った行＝booked・状態を変えた行＝changed・担当を替えた行＝新しい担当）
    if (vp.created.length) {
      const inList = vp.created.map((_, i) => '?' + (i + 3)).join(',');
      stmts.push([guard('state', `(SELECT COUNT(*) FROM bookings WHERE reservation_id IN (${inList}) AND write_token = ?1 AND status = 'booked' AND customer_id IS ?2) IS NOT ${vp.created.length}`),
        [opId, cid, ...vp.created]]);
      stmts.push([`UPDATE bookings SET status = 'cancelled', updated_at = ?2 WHERE reservation_id IN (${inList}) AND write_token = ?1 AND status = 'booked'`,
        [opId, now, ...vp.created]]);
    }
    for (const x of vp.restore) {
      stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND write_token = ?2 AND status = ?3 AND customer_id IS ?4)`),
        [x.rid, opId, x.from, cid]]);
      stmts.push([`UPDATE bookings SET status = ?3, note_suffix = ?4, changed_to = ?5, updated_at = ?6 WHERE reservation_id = ?1 AND write_token = ?2 AND status = ?7`,
        [x.rid, opId, x.status, x.note_suffix, x.changed_to, now, x.from]]);
    }
    if (vp.reassign) {
      const a = vp.reassign;
      stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND write_token = ?2 AND status = 'booked' AND trainer_id = ?3)`),
        [a.rid, opId, a.to]]);
      stmts.push([`UPDATE bookings SET trainer_id = ?3, trainer_event_id = ?4, updated_at = ?5 WHERE reservation_id = ?1 AND write_token = ?2 AND trainer_id = ?6 AND status = 'booked'`,
        [a.rid, opId, a.trainer_id, a.trainer_event_id, now, a.to]]);
    }
    if (vp.trialMove) {   // 設計105 改訂6：元の時刻へ。元の時刻が他の行で埋まっていれば見張り FACILITY・TRAINER で戻す（op は confirmed のまま）
      const a = vp.trialMove;
      stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND write_token = ?2 AND status = 'booked' AND customer_id IS NULL)`), [a.rid, opId]]);
      stmts.push([`UPDATE bookings SET start_at = ?3, end_at = ?4, session_min = ?5, updated_at = ?6 WHERE reservation_id = ?1 AND write_token = ?2 AND status = 'booked'`,
        [a.rid, opId, a.start_at, a.end_at, a.session_min, now]]);
      stmts.push(...confirmOverlapGuards([a.rid]));
    }
    if (vp.credit && vp.created.length) {
      stmts.push(['UPDATE booking_transfer_credits SET used_at = NULL, used_by_rid = NULL WHERE credit_id = ?1 AND used_by_rid IN (' + vp.created.map((_, i) => '?' + (i + 2)).join(',') + ')', [vp.credit, ...vp.created]]);
      stmts.push([guard('state', 'EXISTS (SELECT 1 FROM booking_transfer_credits WHERE credit_id = ?1 AND (used_at IS NOT NULL OR used_by_rid IS NOT NULL))'), [vp.credit]]);
    }
    if (rb) stmts.push(...quotaStatements(cid, rb.cb, rb.range, rb.ex, srcVer, now, vp.created.concat(vp.restore.map((x) => x.rid))));
    stmts.push(["UPDATE booking_outbox SET status = 'done', last_code = 'voided', done_at = ?2, lease_until = NULL WHERE op_id = ?1 AND status IN ('pending','running')", [opId, now]]);
    stmts.push([`UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'voided', '$.voided', json_object('at', ?2))
      WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = ?3`, [opId, now, fromPhase]]);
    if (resolved) {
      stmts.push([`UPDATE booking_ops SET result_json = json_set(result_json, '$.resolved', json_object('to', 'void', 'by', 'owner', 'reason', ?2, 'at', ?3))
        WHERE op_id = ?1`, [opId, resolved.reason, now]]);
    }
    try {
      await env.DB.batch(stmts.map(([q, a]) => env.DB.prepare(q).bind(...(a || []))));
    } catch (e) {
      const g = guardNameOf(e);
      if (g === 'REV' && attempt === 0) continue;
      if (g) return refuse(GUARD_TO_CODE[g] || 'GUARD', { guard: g });
      console.error('resv-void', 'WRITE_FAILED', constraintNameOf(e));
      return refuse('INTERNAL_MISMATCH', { why: 'write' });
    }
    return json({ success: true, code: 'VOIDED' });
  }
  return refuse('REV_CONFLICT');
}

// ============================================================
// /resv/ack（§4-1「ack とリース」・§4-3）：書けた job を done に・書けなかった job を pending に戻す・カレンダーの判定を通した op を committed に
//   {opId, done:[{jobId, leaseToken}], release:[{jobId, leaseToken}], commit:true|false, events:[{reservationId, b1EventId, trainerEventId}]}
//   ★done と commit は全部か無か：done の全部の job が「running かつ token が一致（済みなら同じ token で done）」で、
//     commit なら op が confirmed（済みなら committed）でなければ、1つも変えない（STATE_CONFLICT）
//     ＝void の後・拾い役が新しい token で借りた後に届いた古い ack は何も変えない
//   ★release は書けなかった job を次の拾い役へすぐ渡すだけ（token が合うものだけ・合わなければ何もしない）
//   ★events：GAS が作った予定の ID を、その op が書いた行（write_token=op）にだけ書く（台帳の col12 と照合が合うように・引当には効かない）
// ============================================================
const JOB_ID_RE = /^[A-Za-z0-9:#_-]{8,200}$/;
const EV_ID_RE = /^[A-Za-z0-9@._:-]{1,200}$/;
export const ACK_MAX = 60;
function pairList(v) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > ACK_MAX) return null;
  const out = [];
  for (const x of v) {
    if (!x || !JOB_ID_RE.test(String(x.jobId || '')) || !JOB_ID_RE.test(String(x.leaseToken || ''))) return null;
    out.push({ jobId: String(x.jobId), token: String(x.leaseToken) });
  }
  return out;
}
export async function ackRoute(env, body, now) {
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return bad('BAD_OP_ID');
  const done = pairList(body.done), rel = pairList(body.release);
  if (!done || !rel) return bad('BAD_JOBS');
  const commit = body.commit === true;
  const needsOwner = body.needsOwner === true;   // 拾い役が回数の上限（RESV_RETRY.DECIDE_MAX）で決められなかった op（confirmed → needs_owner）
  if (commit && needsOwner) return bad('BAD_PHASE');
  const events = Array.isArray(body.events) ? body.events : [];
  if (events.length > ACK_MAX) return bad('BAD_EVENTS');
  for (const e of events) {
    if (!e || !/^[A-Za-z0-9_-]{1,80}$/.test(String(e.reservationId || ''))) return bad('BAD_EVENTS');
    for (const k of ['b1EventId', 'trainerEventId']) if (e[k] != null && e[k] !== '' && !EV_ID_RE.test(String(e[k]))) return bad('BAD_EVENTS');
  }
  if (!done.length && !rel.length && !commit && !needsOwner && !events.length) return bad('EMPTY');

  const stmts = [];
  for (const j of done) {
    stmts.push([guard('state', 'NOT EXISTS (SELECT 1 FROM booking_outbox WHERE job_id = ?1 AND op_id = ?3 AND lease_token = ?2 AND (status = \'running\' OR (status = \'done\' AND last_code = \'ok\')))'), [j.jobId, j.token, opId]]);
    stmts.push(["UPDATE booking_outbox SET status = 'done', done_at = ?3, lease_until = NULL, last_code = 'ok' WHERE job_id = ?1 AND status = 'running' AND lease_token = ?2", [j.jobId, j.token, now]]);
  }
  if (commit) {
    stmts.push([`UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed', '$.committed', json_object('at', ?2))
      WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = 'confirmed'`, [opId, now]]);
    stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM booking_ops WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = 'committed')`), [opId]]);
  }
  if (needsOwner) {
    stmts.push([`UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'needs_owner', '$.needsOwner', json_object('at', ?2))
      WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = 'confirmed'`, [opId, now]]);
    stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM booking_ops WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = 'needs_owner')`), [opId]]);
  }
  for (const e of events) {
    stmts.push([`UPDATE bookings SET b1_event_id = COALESCE(?3, b1_event_id), trainer_event_id = COALESCE(?4, trainer_event_id), updated_at = ?5
      WHERE reservation_id = ?1 AND write_token = ?2`,
      [String(e.reservationId), opId, e.b1EventId ? String(e.b1EventId) : null, e.trainerEventId ? String(e.trainerEventId) : null, now]]);
  }
  for (const j of rel) {
    stmts.push(["UPDATE booking_outbox SET status = 'pending', lease_until = NULL, lease_token = NULL, next_at = ?3, last_code = 'released' WHERE job_id = ?1 AND status = 'running' AND lease_token = ?2 AND op_id = ?4",
      [j.jobId, j.token, now, opId]]);
  }
  try {
    await env.DB.batch(stmts.map(([q, a]) => env.DB.prepare(q).bind(...(a || []))));
  } catch (e) {
    const g = guardNameOf(e);
    if (g) return refuse(GUARD_TO_CODE[g] || 'GUARD', { guard: g });
    console.error('resv-ack', 'WRITE_FAILED', constraintNameOf(e));
    return refuse('INTERNAL_MISMATCH', { why: 'write' });
  }
  return json({ success: true, code: 'OK', done: done.length, released: rel.length, committed: commit, needsOwner });
}

// ============================================================
// op cancel（§4-1・§4-2）：booked → cancelled（無料・オーナーの無料）／consumed（当日）。前日17時は Worker も同じ写しで判定し、違えば OUTCOME_CHANGED
//   ★当日（consumed）で振替でない予約は振替権を同じ batch で付与（'TC'+予約ID＝取り込みと同じ ID・ux_tc_source で二重にならない）
//   ★キャンセルの記録は batch の後に別の文（失敗しても取消は成功のまま・応答の recordSaved）
//   ★カレンダーで判定しない＝void は使わない。GAS が後始末を書いて ack（commit）する
// ============================================================
const CN_REASON = { work: 1, family: 1, condition: 1, other: 1, '': 1 };
const CN_TR = { trainer_convenience: 1, customer_proxy: 1, '': 1 };
const CN_NOTIFIED = { slot: 1, 'slot+owner_trainer': 1, none: 1 };
const CN_NOTE_MAX = 200;
const CANCEL_ACTORS = { customer: 1, trainer: 1, owner: 1 };
export function normalizeCancel(body) {
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return { code: 'BAD_OP_ID' };
  const actor = String(body.actor || '');
  if (!CANCEL_ACTORS[actor]) return { code: 'BAD_ACTOR' };
  const cid = String(body.customerId || '');
  if (!ID_RE.test(cid)) return { code: 'BAD_CUSTOMER' };
  const rid = String(body.reservationId || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(rid)) return { code: 'BAD_RESERVATION' };
  const expectStart = body.expectStart;
  if (!(typeof expectStart === 'number' && Number.isSafeInteger(expectStart))) return { code: 'BAD_START' };
  const outcome = String(body.outcome || '');
  if (!(outcome === 'free' || outcome === 'consumed' || outcome === 'owner_free')) return { code: 'BAD_OUTCOME' };
  if (outcome === 'owner_free' && actor !== 'owner') return { code: 'BAD_OUTCOME' };
  //   設計115：開始後のオーナーの無料取消。true だけを受ける（他の値は今の取消＝開始前だけ）。オーナー・owner_free 以外が付けたら断る
  const afterStart = body.afterStart === true;
  if (body.afterStart != null && typeof body.afterStart !== 'boolean') return { code: 'BAD_AFTER_START' };
  if (afterStart && !(actor === 'owner' && outcome === 'owner_free')) return { code: 'BAD_AFTER_START' };
  const c = body.cancelNote || {};
  const note = { reasonKey: String(c.reasonKey == null ? '' : c.reasonKey), trainerReason: String(c.trainerReason == null ? '' : c.trainerReason),
    note: String(c.note == null ? '' : c.note), notified: String(c.notified == null ? 'none' : c.notified) };
  if (!CN_REASON[note.reasonKey] || !CN_TR[note.trainerReason] || !CN_NOTIFIED[note.notified] || note.note.length > CN_NOTE_MAX) return { code: 'BAD_CANCEL_NOTE' };
  return { op: 'cancel', opId, actor, cid, rid, expectStart, outcome, note, afterStart };
}
export async function cancelHash(n) {
  //   ★afterStart は真のときだけ指紋に入れる（今の取消の指紋を1文字も変えない＝反映をまたぐ再送が OP_REUSED にならない）
  const o = { op: 'cancel', actor: n.actor, cid: n.cid, rid: n.rid, start: n.expectStart, outcome: n.outcome,
    cn: [n.note.reasonKey, n.note.trainerReason, n.note.note, n.note.notified] };
  if (n.afterStart === true) o.afterStart = true;
  return sha256hex(JSON.stringify(o));
}
//   設計115：開始後の無料取消の期間（GAS の LB_OCA.DAYS と同じ・ちょうど7日は通す）
export const OWNER_AFTER_DAYS = 7;
const jstMonth = (ms) => { const d = new Date(Number(ms) + 9 * 3600000); return d.getUTCFullYear() * 100 + d.getUTCMonth(); };
/** 開始後の無料取消を受けてよいか（GAS の _lbOcaVerdict と同じ順・締めの月は GAS が判定する）。返す null＝よい／why */
export function ownerAfterRefusal(startMs, nowMs) {
  if (!(Number(startMs) < nowMs)) return 'not_started';
  if (nowMs - Number(startMs) > OWNER_AFTER_DAYS * 86400000) return 'too_old';
  if (jstMonth(startMs) < jstMonth(nowMs)) return 'past_month';
  return null;
}
/** 取消の結果（Worker の判定）。GAS の判定と違えば呼び手が OUTCOME_CHANGED */
export function cancelOutcomeAt(startMs, nowMs, requested) {
  const freeWin = _lbIsFreeCancelWindowAt(startMs, nowMs);
  if (freeWin) return 'free';
  return requested === 'owner_free' ? 'owner_free' : 'consumed';
}
/** 台帳の備考の機械の文（LineBooking.js の cancelReservationLine と同じ・NOTE_SUFFIX_RE に合う） */
export function cancelSuffix(outcome, nowMs) {
  if (outcome === 'free') return '|無料取消';
  if (outcome === 'consumed') return '|当日消化取消';
  const j = new Date(Number(nowMs) + 9 * 3600000), p = (x) => String(x).padStart(2, '0');
  return '|無料取消（オーナー権限 ' + j.getUTCFullYear() + '/' + p(j.getUTCMonth() + 1) + '/' + p(j.getUTCDate()) + ' ' + p(j.getUTCHours()) + ':' + p(j.getUTCMinutes()) + '）';
}

async function buildCancelPlan(env, n, hash, now) {
  const meta = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
  if (!meta || meta.truth !== 'd1') return { response: refuse('NOT_READY', { why: 'truth' }) };
  const b = await env.DB.prepare('SELECT reservation_id, customer_id, trainer_id, start_at, status, channel, kind FROM bookings WHERE reservation_id = ?').bind(n.rid).first();
  if (!b || b.status !== 'booked' || String(b.customer_id) !== n.cid || Number(b.start_at) !== n.expectStart) return { response: refuse('STATE_CONFLICT') };
  if (n.afterStart) {
    const why = ownerAfterRefusal(Number(b.start_at), now);
    if (why) return { response: refuse('STATE_CONFLICT', { why }) };
  } else if (!(Number(b.start_at) > now)) return { response: refuse('STATE_CONFLICT', { why: 'past' }) };
  const outcome = cancelOutcomeAt(Number(b.start_at), now, n.outcome);
  if (outcome !== n.outcome) return { response: refuse('OUTCOME_CHANGED', { outcome }) };
  const revRow = await env.DB.prepare('SELECT rev FROM booking_member_rev WHERE customer_id = ?').bind(n.cid).first();
  const rev = revRow ? Number(revRow.rev) : 0;
  const ver = await readSyncVersion(env, n.cid);
  const srcVer = Number(ver.sourceVersion || 0);
  if (!(srcVer > 0) || Number(ver.builtVersion || 0) !== srcVer) return { response: refuse('NOT_FRESH') };
  const newStatus = outcome === 'consumed' ? 'consumed' : 'cancelled';
  const suffix = cancelSuffix(outcome, now);
  const rb = await readBuild(env, n.cid, now, { patchBookings: { [n.rid]: { status: newStatus, note_suffix: suffix } } });
  if (rb.response) return rb;
  const grant = outcome === 'consumed' && String(b.channel) !== 'transfer';
  const creditId = grant ? 'TC' + n.rid : null;

  const stmts = [];
  stmts.push(...confirmHead({ cid: n.cid, rev, now, srcVer }));
  stmts.push(...confirmPendingGuard([n.cid], n.opId));
  stmts.push(...confirmStateChange({ oldRid: n.rid, newStatus, suffix, toRid: null, now, op: n.opId, cid: n.cid, expectStart: n.expectStart }));
  if (grant) {
    stmts.push([`INSERT INTO booking_transfer_credits (credit_id, customer_id, granted_at, expires_at, used_at, used_by_rid, source_reservation_id, note, origin, import_run)
      VALUES (?1, ?2, ?3, ?4, NULL, NULL, ?5, '', 'worker', NULL)`, [creditId, n.cid, Math.floor(now / 60000) * 60000, _lbTransferExpiryAt(now), n.rid]]);
  }
  stmts.push(...quotaStatements(n.cid, rb.cb, rb.range, rb.ex, srcVer, now, [n.rid]));
  const token = n.opId + ':sync';
  const kinds = ['cal_b1', 'cal_trainer', 'ledger'].concat(grant ? ['transfer_credit'] : [], ['cancel_note']);
  const jobs = [];
  for (const k of kinds) {
    const jobId = n.opId + ':' + n.rid + ':' + k;
    jobs.push({ jobId, kind: k, reservationId: n.rid });
    stmts.push([`INSERT INTO booking_outbox (job_id, op_id, reservation_id, kind, payload_json, status, attempts, next_at, lease_until, lease_token, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, 'running', 0, ?6, ?7, ?8, ?6)`,
      [jobId, n.opId, n.rid, k, JSON.stringify(Object.assign({ rid: n.rid, k }, k === 'transfer_credit' ? { credit: creditId } : {})), now, now + CONFIRM_LEASE_MS, token]]);
  }
  const reply = { opId: n.opId, leaseToken: token, outcome, status: newStatus, noteSuffix: suffix, at: now,   // at：GAS がキャンセルの記録・振替権に同じ時刻を書く
    credit: creditId ? { creditId, grantedAt: Math.floor(now / 60000) * 60000, expiresAt: _lbTransferExpiryAt(now) } : null, jobs };
  const result = { phase: 'confirmed', code: 'OK', op: 'cancel', at: now, reply,
    prev: { changed: [{ rid: n.rid, status: 'booked', note_suffix: '', changed_to: null }], granted: creditId } };
  stmts.push(confirmOpsInsert({ op: n.opId, kind: 'cancel', actor: n.actor, cid: n.cid, primaryRid: n.rid, hash, result: JSON.stringify(result), now }));
  const okBody = Object.assign({ success: true, code: 'OK', phase: 'confirmed' }, reply);
  const after = async () => {
    try {
      const r = await env.DB.prepare(`INSERT INTO booking_cancel_notes (res_id, cancelled_at, start_at, trainer_id, customer_id, actor, outcome, transfer, reason_key,
          trainer_reason, note, note_purged_at, notified, ids_purged_at, origin, import_run)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, '', 'worker', NULL) ON CONFLICT(res_id) DO NOTHING`)
        .bind(n.rid, now, Number(b.start_at), String(b.trainer_id || ''), n.cid, n.actor, outcome, String(String(b.channel) === 'transfer'),
          n.note.reasonKey, n.note.trainerReason, n.note.note || null, n.note.note ? '' : '-', n.note.notified).run();
      okBody.recordSaved = true;
      void r;
    } catch (_) { okBody.recordSaved = false; }
  };
  return { stmts, okBody, after };
}
