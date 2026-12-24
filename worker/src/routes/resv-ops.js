// 設計105 S3：/resv/confirm の op の残り（§4-1 の表・§4-2 の表）。窓口と再送・墓標・batch の実行は resv-confirm.js の confirmRoute
//
//   change（旧→changed＋新1行）／undo_sdc（consumed→cancelled・振替権の無効化）／reassign（担当だけ）
//   admin_hold・block・trial_hold・trial（customer NULL の新1行）／release・trial_release・trial_noshow（customer NULL の行→cancelled）
//   link・cal_session（既にある予定を会員の予約にする）／move_customer（2人の行の customer_id）
//
//   ★どの op も1つの batch・入口で同じ op_id の行を見る（confirmRoute）・最後に booking_ops（confirmOpsInsert・primary_rid はこの batch が書いた行）
//   ★会員を読む・変える op は頭に PENDING（同じ会員の別の op が確認中なら戻す・§4-1）。customer NULL の op は会員が無い＝版も PENDING も無い
//   ★引当を作り直す op（change・undo_sdc・link・cal_session・move_customer）は quotaStatements（全部の入れ替え・見張り ALLOC／QUOTA）を通る（T15）
//   ★void を受けるのは reserve 系・change・reassign・customer NULL の新1行の op だけ（§4-1 の表「void で戻すもの」）。他は NOT_VOIDABLE
//   ★応答・ログに氏名・自由な文を出さない（guest_name は D1 に入れるだけで応答に返さない）

import {
  refuse, sha256hex, jstStamp, jstMonthKey, readBuild, quotaStatements, newBookingRow, checkNewAllocs, cancelOutcomeAt,
  INSERT_BOOKING_SQL, CONFIRM_LEASE_MS, ACTORS, ID_RE, RID_RE, CHANNEL_RE, SESSION_MIN, DAY,
} from './resv-confirm.js';
import { readSyncVersion } from '../lib/sync-version.js';
import { confirmHead, confirmPendingGuard, confirmStateChange, confirmOverlapGuards, confirmOpsInsert, guard } from '../lib/booking-guard.js';
import { OP_ID_RE } from '../lib/resv-op.js';
import { BOOKING_COLS } from '../lib/booking-import.js';

const EV_ID_RE = /^[A-Za-z0-9@._:-]{1,200}$/;
const MAX_HOLD_MS = 12 * 3600000;
export const MOVE_MAX = 2000;   // move_customer の1回の行数の上限（1人の予約の全部・十分に大きい）
const isInt = (v) => typeof v === 'number' && Number.isSafeInteger(v);
function bookTypeOk(s) { return s.length <= 24 && !/[|\n\r]/.test(s) && s.indexOf('オンライン') < 0; }
function jstMin(ms) {
  const j = new Date(Number(ms) + 9 * 3600000), p = (x) => String(x).padStart(2, '0');
  return j.getUTCFullYear() + '/' + p(j.getUTCMonth() + 1) + '/' + p(j.getUTCDate()) + ' ' + p(j.getUTCHours()) + ':' + p(j.getUTCMinutes());
}
const hashOf = (n) => sha256hex(JSON.stringify(n));   // n は normalize が鍵の並びを固定して作る

/** outbox の job（同期の経路が持っている＝running・token は op_id:sync・job_id は op_id:reservation_id:kind）。list＝[{ rid, kind, extra }] */
export function outboxStatements(opId, now, list) {
  const token = opId + ':sync';
  const stmts = [], jobs = [];
  for (const x of list) {
    const jobId = opId + ':' + x.rid + ':' + x.kind;
    jobs.push({ jobId, kind: x.kind, reservationId: x.rid });
    stmts.push([`INSERT INTO booking_outbox (job_id, op_id, reservation_id, kind, payload_json, status, attempts, next_at, lease_until, lease_token, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, 'running', 0, ?6, ?7, ?8, ?6)`,
      [jobId, opId, x.rid, x.kind, JSON.stringify(Object.assign({ rid: x.rid, k: x.kind }, x.extra || {})), now, now + CONFIRM_LEASE_MS, token]]);
  }
  return { stmts, jobs, token };
}
const kinds3 = (rid) => ['cal_b1', 'cal_trainer', 'ledger'].map((kind) => ({ rid, kind }));

async function truthIsD1(env) {
  const meta = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
  return !!(meta && meta.truth === 'd1');
}
async function readRev(env, cid) {
  const r = await env.DB.prepare('SELECT rev FROM booking_member_rev WHERE customer_id = ?').bind(cid).first();
  return r ? Number(r.rev) : 0;
}
/** 会員の頭の材料（版と世代）。新しくなければ { response } */
async function memberVer(env, cid) {
  const ver = await readSyncVersion(env, cid);
  const srcVer = Number(ver.sourceVersion || 0);
  if (!(srcVer > 0) || Number(ver.builtVersion || 0) !== srcVer) return { response: refuse('NOT_FRESH') };
  return { rev: await readRev(env, cid), srcVer };
}
/** 鮮度を見ない頭（reassign：引当を作り直さない＝版だけ進める） */
function revHead(cid, rev, now) {
  return [
    [guard('truth', `(SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'd1'`), []],
    ['INSERT INTO booking_member_rev (customer_id, rev, updated_at) VALUES (?1, 0, ?2) ON CONFLICT(customer_id) DO NOTHING', [cid, now]],
    [guard('rev', `(SELECT rev FROM booking_member_rev WHERE customer_id = ?1) IS NOT ?2`), [cid, rev]],
    ['UPDATE booking_member_rev SET rev = rev + 1, updated_at = ?2 WHERE customer_id = ?1 AND rev = ?3', [cid, now, rev]],
  ];
}
const truthGuard = () => [guard('truth', `(SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'd1'`), []];
const insertRow = (b) => [INSERT_BOOKING_SQL, BOOKING_COLS.map((k) => (b[k] === undefined ? null : b[k]))];
async function readRow(env, rid) {
  return env.DB.prepare(`SELECT ${BOOKING_COLS.join(', ')} FROM bookings WHERE reservation_id = ?`).bind(rid).first();
}
function done(n, kind, cid, primaryRid, hash, now, stmts, reply, prev) {
  const result = { phase: 'confirmed', code: 'OK', op: kind, at: now, reply, prev };
  stmts.push(confirmOpsInsert({ op: n.opId, kind, actor: n.actor, cid, primaryRid, hash, result: JSON.stringify(result), now }));
  return { stmts, okBody: Object.assign({ success: true, code: 'OK', phase: 'confirmed' }, reply) };
}
function baseOf(body, actors) {
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return { code: 'BAD_OP_ID' };
  const actor = String(body.actor || '');
  if (!actors[actor]) return { code: 'BAD_ACTOR' };
  return { opId, actor };
}
function cidOf(v) { const s = String(v || ''); return ID_RE.test(s) ? s : null; }
function ridOf(v) { const s = String(v || ''); return RID_RE.test(s) ? s : null; }

// ============================================================
// change（§4-1 の表）：旧 booked → changed（changed_to＝新）＋新1行（同じ担当・同じ人数・channel='change'）。同じ batch で引当を作り直す
//   ★変更は無料（前日17時より前）かオーナーの無料だけ（GAS の changeReservationLine は当日を SAME_DAY で断る）。
//     Worker も同じ写しで判定し、当日なら OUTCOME_CHANGED {outcome:'consumed'}・GAS の値と違えば OUTCOME_CHANGED（何も書かない）
//   ★担当と人数は旧の行から（変更は日時だけ・GAS が旧の行から引き継ぐのと同じ）。book_type と長さは GAS が決めた値（月をまたぐと変わりうる）
//   ★void：新の行を cancelled・旧の行を元の状態（booked・元の備考・changed_to）へ
// ============================================================
const CHANGE_ACTORS = { customer: 1, trainer: 1, owner: 1 };
export function normalizeChange(body, now) {
  const b = baseOf(body, CHANGE_ACTORS); if (b.code) return b;
  const cid = cidOf(body.customerId); if (!cid) return { code: 'BAD_CUSTOMER' };
  const rid = ridOf(body.reservationId); if (!rid) return { code: 'BAD_RESERVATION' };
  if (!isInt(body.expectStart)) return { code: 'BAD_START' };
  const outcome = String(body.outcome || '');
  if (!(outcome === 'free' || outcome === 'owner_free')) return { code: 'BAD_OUTCOME' };
  if (outcome === 'owner_free' && b.actor !== 'owner') return { code: 'BAD_OUTCOME' };
  const it = body.item || {};
  if (!isInt(it.startAt) || it.startAt <= now || it.startAt > now + 400 * DAY) return { code: 'BAD_START' };
  if (!SESSION_MIN[Number(it.sessionMin)]) return { code: 'BAD_LENGTH' };
  const bookType = String(it.bookType == null ? '' : it.bookType);
  if (!bookTypeOk(bookType)) return { code: 'BAD_BOOK_TYPE' };
  return { op: 'change', opId: b.opId, actor: b.actor, cid, rid, expectStart: body.expectStart, outcome,
    item: { startAt: it.startAt, sessionMin: Number(it.sessionMin), bookType } };
}
export function changeSuffix(newRid, outcome, now) {
  return '|→' + newRid + (outcome === 'owner_free' ? '|無料変更（オーナー権限 ' + jstMin(now) + '）' : '|無料変更');
}
async function buildChange(env, n, hash, now, uuid) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  const old = await readRow(env, n.rid);
  if (!old || old.status !== 'booked' || String(old.customer_id) !== n.cid || Number(old.start_at) !== n.expectStart) return { response: refuse('STATE_CONFLICT') };
  if (!(Number(old.start_at) > now)) return { response: refuse('STATE_CONFLICT', { why: 'past' }) };
  if (String(old.channel) === 'transfer' || old.kind === 'transfer') return { response: refuse('STATE_CONFLICT', { why: 'transfer' }) };
  if (!old.trainer_id || Number(old.occupies_trainer) !== 1) return { response: refuse('STATE_CONFLICT', { why: 'trainer' }) };
  const outcome = cancelOutcomeAt(Number(old.start_at), now, n.outcome);
  if (outcome !== n.outcome) return { response: refuse('OUTCOME_CHANGED', { outcome }) };
  const mv = await memberVer(env, n.cid); if (mv.response) return mv;

  const nb = newBookingRow({ cid: n.cid }, { trainerId: String(old.trainer_id), startAt: n.item.startAt, sessionMin: n.item.sessionMin,
    bookType: n.item.bookType, attendeeCount: Number(old.attendee_count) === 2 ? 2 : 1, channel: 'change' }, n.opId, now, uuid());
  const suffix = changeSuffix(nb.reservation_id, outcome, now);
  const rb = await readBuild(env, n.cid, now, { addBookings: [nb], patchBookings: { [n.rid]: { status: 'changed', note_suffix: suffix, changed_to: nb.reservation_id } } });
  if (rb.response) return rb;
  const chk = checkNewAllocs([nb], rb.cb.al);
  if (chk.noRemain.length) return { response: refuse('NO_REMAIN', { items: chk.noRemain }) };
  if (chk.diff.length) return { response: refuse('REMAIN_DIFF', { items: chk.diff }) };

  const stmts = [];
  stmts.push(...confirmHead({ cid: n.cid, rev: mv.rev, now, srcVer: mv.srcVer }));
  stmts.push(...confirmPendingGuard([n.cid], n.opId));
  stmts.push(...confirmStateChange({ oldRid: n.rid, newStatus: 'changed', suffix, toRid: nb.reservation_id, now, op: n.opId, cid: n.cid, expectStart: n.expectStart }));
  stmts.push(insertRow(nb));
  stmts.push(...quotaStatements(n.cid, rb.cb, rb.range, rb.ex, mv.srcVer, now, [n.rid, nb.reservation_id]));
  stmts.push(...confirmOverlapGuards([nb.reservation_id]));
  const ob = outboxStatements(n.opId, now, kinds3(n.rid).concat(kinds3(nb.reservation_id)));
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token, outcome, oldNoteSuffix: suffix,
    reservation: { reservationId: nb.reservation_id, sessionId: nb.session_id, startAt: nb.start_at, endAt: nb.end_at, kind: nb.kind, alloc: chk.src[0],
      recordedAt: Number(nb.recorded_at_raw) },   // GAS が台帳の記録日時（11列目）に同じ値を書く（#25 と同じ）
    jobs: ob.jobs };
  return done(n, 'change', n.cid, nb.reservation_id, hash, now, stmts, reply,
    { created: [nb.reservation_id], changed: [{ rid: n.rid, status: 'booked', note_suffix: String(old.note_suffix || ''), changed_to: old.changed_to == null ? null : String(old.changed_to), from: 'changed' }] });
}

// ============================================================
// undo_sdc（§4-1 の表）：当日取消の訂正（オーナーだけ）。consumed（備考 '|当日消化取消'）→ cancelled・その予約の振替権を同じ batch で無効化
//   ★GAS の undoSameDayCancel と同じ形：備考 '|当日消化取消→無料取消（オーナー訂正 yyyy/MM/dd HH:mm）'・振替権は期限を1分前に（行は消さない）・
//     note に「無効化 <時刻>（オーナー訂正・元の期限 <元の期限>）」。使われた振替権がある → TRANSFER_USED（何も書かない）
//   ★過ぎた月は STATE（GAS の PAST_MONTH）。締めた月（manifest）は GAS が判定する
//   ★void は使わない（カレンダーで判定しない）
// ============================================================
export const SDC_SUFFIX = '|当日消化取消';
export function normalizeUndoSdc(body) {
  const b = baseOf(body, { owner: 1 }); if (b.code) return b;
  const cid = cidOf(body.customerId); if (!cid) return { code: 'BAD_CUSTOMER' };
  const rid = ridOf(body.reservationId); if (!rid) return { code: 'BAD_RESERVATION' };
  if (!isInt(body.expectStart)) return { code: 'BAD_START' };
  return { op: 'undo_sdc', opId: b.opId, actor: b.actor, cid, rid, expectStart: body.expectStart };
}
async function buildUndoSdc(env, n, hash, now) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  const r = await readRow(env, n.rid);
  if (!r || r.status !== 'consumed' || String(r.note_suffix) !== SDC_SUFFIX || String(r.customer_id) !== n.cid || Number(r.start_at) !== n.expectStart) {
    return { response: refuse('STATE_CONFLICT') };
  }
  if (jstMonthKey(Number(r.start_at)) < jstMonthKey(now)) return { response: refuse('STATE_CONFLICT', { why: 'past_month' }) };
  const credits = (await env.DB.prepare('SELECT credit_id, customer_id, granted_at, expires_at, used_at FROM booking_transfer_credits WHERE source_reservation_id = ?')
    .bind(n.rid).all()).results || [];
  for (const c of credits) {
    if (String(c.customer_id) !== n.cid) return { response: refuse('STATE_CONFLICT', { why: 'credit' }) };
    if (c.used_at != null) return { response: refuse('TRANSFER_USED') };
  }
  const mv = await memberVer(env, n.cid); if (mv.response) return mv;
  const stamp = jstMin(now);
  const suffix = SDC_SUFFIX + '→無料取消（オーナー訂正 ' + stamp + '）';
  const rb = await readBuild(env, n.cid, now, { patchBookings: { [n.rid]: { status: 'cancelled', note_suffix: suffix } } });
  if (rb.response) return rb;

  const stmts = [];
  stmts.push(...confirmHead({ cid: n.cid, rev: mv.rev, now, srcVer: mv.srcVer }));
  stmts.push(...confirmPendingGuard([n.cid], n.opId));
  stmts.push([`UPDATE bookings SET status = 'cancelled', note_suffix = ?2, updated_at = ?3, write_token = ?4
     WHERE reservation_id = ?1 AND status = 'consumed' AND note_suffix = ?5 AND customer_id = ?6 AND start_at = ?7`,
    [n.rid, suffix, now, n.opId, SDC_SUFFIX, n.cid, n.expectStart]]);
  stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND status = 'cancelled' AND write_token = ?2 AND customer_id = ?3)`),
    [n.rid, n.opId, n.cid]]);
  const revoked = [];
  for (const c of credits) {
    const note = '無効化 ' + stamp + '（オーナー訂正・元の期限 ' + jstMin(Number(c.expires_at)) + '）';
    //   期限は1分前（CHECK expires_at >= granted_at のため付与の時刻より前にはしない＝付与は取消の時刻の分の頭で、訂正より前）
    stmts.push([`UPDATE booking_transfer_credits SET expires_at = MAX(granted_at, ?2), note = ?3
       WHERE credit_id = ?1 AND used_at IS NULL AND customer_id = ?4 AND expires_at = ?5`, [c.credit_id, now - 60000, note, n.cid, Number(c.expires_at)]]);
    stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM booking_transfer_credits WHERE credit_id = ?1 AND note = ?2 AND used_at IS NULL AND expires_at < ?3)`),
      [c.credit_id, note, now]]);
    revoked.push({ creditId: String(c.credit_id), expiresAt: Number(c.expires_at) });
  }
  stmts.push(...quotaStatements(n.cid, rb.cb, rb.range, rb.ex, mv.srcVer, now, [n.rid]));
  const list = [{ rid: n.rid, kind: 'cal_b1' }, { rid: n.rid, kind: 'ledger' }];
  if (revoked.length) list.push({ rid: n.rid, kind: 'transfer_credit', extra: { credit: revoked[0].creditId } });   // 1つの予約の振替権は1つ（ux_tc_source）
  const ob = outboxStatements(n.opId, now, list);
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token, status: 'cancelled', noteSuffix: suffix, creditsRevoked: revoked.length, jobs: ob.jobs, at: now };   // at：GAS が振替権の無効化の文に同じ時刻を書く
  return done(n, 'undo_sdc', n.cid, n.rid, hash, now, stmts, reply,
    { changed: [{ rid: n.rid, status: 'consumed', note_suffix: SDC_SUFFIX, changed_to: null, from: 'cancelled' }], revoked });
}

// ============================================================
// reassign（§4-1 の表・改訂2）：担当だけを替える（trainer_id・trainer_event_id）。引当は変わらない（割当器は担当の列を読まない）＝版だけ進める
//   ★開始を過ぎた行は STATE（設計82 §14-4 の判定を Worker にも）。今の担当＝期待の担当でなければ STATE
//   ★新しい担当の重なりは見張り TRAINER（SLOT_TAKEN）
//   ★元の担当・元の担当の予定 ID は控え（prev.reassigned）に入れる＝/resv/outbox が cal_trainer の job に添える（拾い役が元の予定を消せる）
//   ★void：trainer_id・trainer_event_id を元へ
// ============================================================
export function normalizeReassign(body) {
  const b = baseOf(body, { trainer: 1, owner: 1 }); if (b.code) return b;
  const cid = cidOf(body.customerId); if (!cid) return { code: 'BAD_CUSTOMER' };
  const rid = ridOf(body.reservationId); if (!rid) return { code: 'BAD_RESERVATION' };
  if (!isInt(body.expectStart)) return { code: 'BAD_START' };
  const from = String(body.expectTrainerId || ''), to = String(body.newTrainerId || '');
  if (!ID_RE.test(from) || !ID_RE.test(to) || from === to) return { code: 'BAD_TRAINER' };
  const ev = body.oldTrainerEventId == null ? '' : String(body.oldTrainerEventId);
  if (ev !== '' && !EV_ID_RE.test(ev)) return { code: 'BAD_EVENT' };
  return { op: 'reassign', opId: b.opId, actor: b.actor, cid, rid, expectStart: body.expectStart, from, to, oldEv: ev };
}
async function buildReassign(env, n, hash, now) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  const r = await readRow(env, n.rid);
  if (!r || r.status !== 'booked' || String(r.customer_id) !== n.cid || Number(r.start_at) !== n.expectStart
      || String(r.trainer_id) !== n.from || Number(r.occupies_trainer) !== 1) return { response: refuse('STATE_CONFLICT') };
  if (!(Number(r.start_at) > now)) return { response: refuse('STATE_CONFLICT', { why: 'past' }) };
  const rev = await readRev(env, n.cid);
  const stmts = revHead(n.cid, rev, now);
  stmts.push(...confirmPendingGuard([n.cid], n.opId));
  stmts.push([`UPDATE bookings SET trainer_id = ?2, trainer_event_id = NULL, updated_at = ?3, write_token = ?4
     WHERE reservation_id = ?1 AND status = 'booked' AND trainer_id = ?5 AND customer_id = ?6 AND start_at = ?7 AND start_at > ?3`,
    [n.rid, n.to, now, n.opId, n.from, n.cid, n.expectStart]]);
  stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND trainer_id = ?2 AND write_token = ?3 AND status = 'booked')`),
    [n.rid, n.to, n.opId]]);
  stmts.push(...confirmOverlapGuards([n.rid]));
  const ob = outboxStatements(n.opId, now, [{ rid: n.rid, kind: 'cal_trainer' }, { rid: n.rid, kind: 'cal_b1' }, { rid: n.rid, kind: 'ledger' }]);
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token, reservationId: n.rid, trainerId: n.to, jobs: ob.jobs };
  return done(n, 'reassign', n.cid, n.rid, hash, now, stmts, reply,
    { reassigned: { rid: n.rid, trainer_id: n.from, trainer_event_id: r.trainer_event_id == null ? null : String(r.trainer_event_id),
      oldTrainerEventId: n.oldEv || (r.trainer_event_id == null ? null : String(r.trainer_event_id)), to: n.to } });
}

// ============================================================
// admin_hold・block・trial_hold・trial（§4-1 の表）：customer NULL の新1行（引当なし・consumes_quota=0・payment_status='unpaid'・占有2軸）
//   ★guest_name（未登録客の表示名）は admin_hold だけ。D1 に入れるだけで応答・ログに出さない
//   ★会員が無い＝版も PENDING も無い。重なりの見張り（FACILITY・TRAINER）だけが守る
//   ★void：新しい行を cancelled
// ============================================================
const HOLD_KIND = { admin_hold: 'admin_hold', block: 'block', trial_hold: 'trial', trial: 'trial' };
export function normalizeHold(body, now) {
  const op = String(body.op || '');
  if (!HOLD_KIND[op]) return { code: 'BAD_OP' };
  const b = baseOf(body, ACTORS); if (b.code) return b;
  const tid = String(body.trainerId || ''); if (!ID_RE.test(tid)) return { code: 'BAD_TRAINER' };
  if (!isInt(body.startAt) || body.startAt <= now || body.startAt > now + 400 * DAY) return { code: 'BAD_START' };
  if (!isInt(body.endAt) || body.endAt <= body.startAt || body.endAt - body.startAt > MAX_HOLD_MS) return { code: 'BAD_END' };
  const bookType = String(body.bookType == null ? '' : body.bookType);
  if (!bookTypeOk(bookType)) return { code: 'BAD_BOOK_TYPE' };
  const channel = String(body.channel || op);
  if (!CHANNEL_RE.test(channel)) return { code: 'BAD_CHANNEL' };
  let guest = null;
  if (body.guestName != null && body.guestName !== '') {
    if (op !== 'admin_hold') return { code: 'BAD_GUEST' };
    guest = String(body.guestName);
    if (guest.length > 40 || /[|\n\r\t]/.test(guest)) return { code: 'BAD_GUEST' };
  }
  return { op, opId: b.opId, actor: b.actor, trainerId: tid, startAt: body.startAt, endAt: body.endAt, bookType, channel, guest };
}
export function holdRow(n, now, uuid) {
  const lenMin = (n.endAt - n.startAt) / 60000;
  const rid = 'W' + jstStamp(n.startAt) + '_' + n.trainerId + '_' + uuid.slice(0, 8);
  return {
    reservation_id: rid, session_id: null, alloc_key: rid,
    customer_id: null, guest_name: n.guest, trainer_id: n.trainerId, start_at: n.startAt, end_at: n.endAt,
    session_min: SESSION_MIN[lenMin] ? lenMin : null, kind: HOLD_KIND[n.op], book_type: n.bookType, attendee_count: 1, status: 'booked',
    occupies_facility: 1, occupies_trainer: 1, consumes_quota: 0, payment_status: 'unpaid', legacy_derived: 0, channel: n.channel,
    payment_flag: '', note_suffix: '', changed_to: null, recorded_at_raw: String(Math.floor(now / 60000) * 60000),
    b1_event_id: null, trainer_event_id: null, source_calendar_id: null, external_event_id: null,
    origin: 'worker', import_run: null, created_at: now, updated_at: now, write_token: n.opId,
  };
}
async function buildHold(env, n, hash, now, uuid) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  const row = holdRow(n, now, uuid());
  const stmts = [truthGuard(), insertRow(row), ...confirmOverlapGuards([row.reservation_id])];
  const ob = outboxStatements(n.opId, now, [{ rid: row.reservation_id, kind: 'cal_b1' }, { rid: row.reservation_id, kind: 'cal_trainer' }]);
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token, reservationId: row.reservation_id, startAt: row.start_at, endAt: row.end_at, kind: row.kind, jobs: ob.jobs };
  return done(n, n.op, null, row.reservation_id, hash, now, stmts, reply, { created: [row.reservation_id] });
}

// ============================================================
// release・trial_release・trial_noshow（§4-1 の表）：customer NULL の行 → cancelled（会員の予約は対象外＝STATE）
//   release：admin_hold・block／trial_release：trial（開始の前後を問わない）／trial_noshow：trial（開始の後だけ）
//   行は reservationId か b1EventId のどちらか1つで指す（b1EventId は booked の customer NULL の行がちょうど1つのときだけ）
//   ★void は使わない
// ============================================================
const RELEASE_KINDS = { release: { admin_hold: 1, block: 1 }, trial_release: { trial: 1 }, trial_noshow: { trial: 1 } };
export function normalizeRelease(body) {
  const op = String(body.op || '');
  if (!RELEASE_KINDS[op]) return { code: 'BAD_OP' };
  const b = baseOf(body, { trainer: 1, owner: 1, system: 1 }); if (b.code) return b;
  const rid = body.reservationId == null || body.reservationId === '' ? null : ridOf(body.reservationId);
  const ev = body.b1EventId == null || body.b1EventId === '' ? null : String(body.b1EventId);
  if ((rid == null) === (ev == null)) return { code: 'BAD_RESERVATION' };
  if (body.reservationId != null && body.reservationId !== '' && !rid) return { code: 'BAD_RESERVATION' };
  if (ev != null && !EV_ID_RE.test(ev)) return { code: 'BAD_EVENT' };
  if (!isInt(body.expectStart)) return { code: 'BAD_START' };
  return { op, opId: b.opId, actor: b.actor, rid, ev, expectStart: body.expectStart };
}
async function buildRelease(env, n, hash, now) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  let r = null;
  if (n.rid) r = await readRow(env, n.rid);
  else {
    const hits = (await env.DB.prepare(`SELECT ${BOOKING_COLS.join(', ')} FROM bookings WHERE b1_event_id = ? AND status = 'booked' AND customer_id IS NULL`).bind(n.ev).all()).results || [];
    if (hits.length > 1) return { response: refuse('STATE_CONFLICT', { why: 'ambiguous' }) };
    r = hits[0] || null;
  }
  if (!r || r.status !== 'booked' || r.customer_id != null || !RELEASE_KINDS[n.op][r.kind] || Number(r.start_at) !== n.expectStart) return { response: refuse('STATE_CONFLICT') };
  if (n.op === 'trial_noshow' && !(Number(r.start_at) <= now)) return { response: refuse('STATE_CONFLICT', { why: 'future' }) };
  const rid = String(r.reservation_id);
  const stmts = [truthGuard()];
  stmts.push([`UPDATE bookings SET status = 'cancelled', updated_at = ?2, write_token = ?3
     WHERE reservation_id = ?1 AND status = 'booked' AND customer_id IS NULL AND start_at = ?4`, [rid, now, n.opId, n.expectStart]]);
  stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND status = 'cancelled' AND write_token = ?2)`), [rid, n.opId]]);
  const ob = outboxStatements(n.opId, now, [{ rid, kind: 'cal_b1' }, { rid, kind: 'cal_trainer' }]);
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token, reservationId: rid, status: 'cancelled', jobs: ob.jobs };
  return done(n, n.op, null, rid, hash, now, stmts, reply, { changed: [{ rid, status: 'booked', note_suffix: String(r.note_suffix || ''), changed_to: null, from: 'cancelled' }] });
}

// ============================================================
// trial_move（設計105 改訂6 X-3）：招待の体験（kind trial・customer NULL・channel trial_hold）の開始・終了を動かす。担当は変えない
//   行は reservationId か b1EventId のどちらか1つで指す（b1EventId は booked の trial の行がちょうど1つのときだけ）
//   ★期待の開始・終了・担当のままでなければ STATE。開始を過ぎた行は STATE。新しい時刻の重なりは見張り FACILITY・TRAINER（SLOT_TAKEN）
//   ★控えは prev.trialMoved（元の値）。prev.moved は move_customer が使う
//   ★void：元の開始・終了へ（重なりの見張りも通す）
// ============================================================
const TICKET_RE = /^T\d{14}[0-9a-f]{6}$/;
export function normalizeTrialMove(body, now) {
  const b = baseOf(body, { trainer: 1, owner: 1 }); if (b.code) return b;
  const rid = body.reservationId == null || body.reservationId === '' ? null : ridOf(body.reservationId);
  const ev = body.b1EventId == null || body.b1EventId === '' ? null : String(body.b1EventId);
  if ((rid == null) === (ev == null)) return { code: 'BAD_RESERVATION' };
  if (body.reservationId != null && body.reservationId !== '' && !rid) return { code: 'BAD_RESERVATION' };
  if (ev != null && !EV_ID_RE.test(ev)) return { code: 'BAD_EVENT' };
  const ticket = String(body.ticketId || ''); if (!TICKET_RE.test(ticket)) return { code: 'BAD_TICKET' };
  const tid = String(body.expectTrainerId || ''); if (!ID_RE.test(tid)) return { code: 'BAD_TRAINER' };
  if (!isInt(body.expectStart) || !isInt(body.expectEnd)) return { code: 'BAD_START' };
  if (!isInt(body.startAt) || body.startAt <= now || body.startAt > now + 400 * DAY) return { code: 'BAD_START' };
  if (!isInt(body.endAt) || body.endAt <= body.startAt || body.endAt - body.startAt > MAX_HOLD_MS) return { code: 'BAD_END' };
  if (body.startAt === body.expectStart && body.endAt === body.expectEnd) return { code: 'BAD_START' };
  return { op: 'trial_move', opId: b.opId, actor: b.actor, rid, ev, ticket, trainerId: tid, expectStart: body.expectStart, expectEnd: body.expectEnd, startAt: body.startAt, endAt: body.endAt };
}
const lenOf = (s, e) => { const m = (e - s) / 60000; return SESSION_MIN[m] ? m : null; };
async function buildTrialMove(env, n, hash, now) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  let r = null;
  if (n.rid) r = await readRow(env, n.rid);
  else {
    const hits = (await env.DB.prepare(`SELECT ${BOOKING_COLS.join(', ')} FROM bookings WHERE b1_event_id = ? AND status = 'booked' AND customer_id IS NULL AND kind = 'trial'`).bind(n.ev).all()).results || [];
    if (hits.length > 1) return { response: refuse('STATE_CONFLICT', { why: 'ambiguous' }) };
    r = hits[0] || null;
  }
  if (!r || r.status !== 'booked' || r.customer_id != null || r.kind !== 'trial' || String(r.channel) !== 'trial_hold'
      || Number(r.start_at) !== n.expectStart || Number(r.end_at) !== n.expectEnd || String(r.trainer_id) !== n.trainerId) return { response: refuse('STATE_CONFLICT') };
  if (!(Number(r.start_at) > now)) return { response: refuse('STATE_CONFLICT', { why: 'past' }) };
  const rid = String(r.reservation_id);
  const stmts = [truthGuard()];
  stmts.push([`UPDATE bookings SET start_at = ?2, end_at = ?3, session_min = ?4, updated_at = ?5, write_token = ?6
     WHERE reservation_id = ?1 AND status = 'booked' AND customer_id IS NULL AND kind = 'trial' AND start_at = ?7 AND end_at = ?8 AND trainer_id = ?9 AND start_at > ?5`,
    [rid, n.startAt, n.endAt, lenOf(n.startAt, n.endAt), now, n.opId, n.expectStart, n.expectEnd, n.trainerId]]);
  stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND start_at = ?2 AND end_at = ?3 AND write_token = ?4 AND status = 'booked')`),
    [rid, n.startAt, n.endAt, n.opId]]);
  stmts.push(...confirmOverlapGuards([rid]));
  const ob = outboxStatements(n.opId, now, [{ rid, kind: 'cal_b1' }, { rid, kind: 'cal_trainer' }]);
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token, reservationId: rid, startAt: n.startAt, endAt: n.endAt, jobs: ob.jobs };
  return done(n, 'trial_move', null, rid, hash, now, stmts, reply,
    { trialMoved: { rid, ticket: n.ticket, start_at: Number(r.start_at), end_at: Number(r.end_at), session_min: r.session_min == null ? null : Number(r.session_min) } });
}

// ============================================================
// link・cal_session（§3-1・§3-2）：カレンダーに既にある会員の予定を会員の予約にする（新1行・引当を作り直す）
//   cal_session：日次の取り込み（channel calendar_sync／transfer・op_id は GAS が予定 ID から決める＝毎日の再実行で同じ op＝再送）
//   link：未紐付けの予定を会員に紐付ける（channel manual_link）。D1 に同じ予定の customer NULL の仮押さえ（admin_hold・trial）があれば同じ batch で cancelled
//   ★同じ予定 ID の会員の予約（booked／consumed）が既にあれば ALREADY_LINKED（何も書かない・見張りでも）
//   ★開始は過去でもよい（取り込みは過ぎた予定も拾う）。長さは予定の長さ（endAt）、台帳の16列目（sessionMin）は 30/60/90 か空（null）
//   ★void は使わない（確定の後にカレンダーを読まない）
// ============================================================
const LINK_CH = { cal_session: { calendar_sync: 1, transfer: 1 }, link: { manual_link: 1 } };
export function normalizeLink(body, now) {
  const op = String(body.op || '');
  if (!LINK_CH[op]) return { code: 'BAD_OP' };
  const b = baseOf(body, op === 'cal_session' ? { system: 1, owner: 1 } : { trainer: 1, owner: 1 }); if (b.code) return b;
  const cid = cidOf(body.customerId); if (!cid) return { code: 'BAD_CUSTOMER' };
  const it = body.item || {};
  const tid = String(it.trainerId || ''); if (!ID_RE.test(tid)) return { code: 'BAD_TRAINER' };
  if (!isInt(it.startAt) || Math.abs(it.startAt - now) > 400 * DAY) return { code: 'BAD_START' };
  if (!isInt(it.endAt) || it.endAt <= it.startAt || it.endAt - it.startAt > MAX_HOLD_MS) return { code: 'BAD_END' };
  const sm = it.sessionMin == null || it.sessionMin === '' ? null : Number(it.sessionMin);
  if (sm != null && (!SESSION_MIN[sm] || it.endAt - it.startAt !== sm * 60000)) return { code: 'BAD_LENGTH' };
  const bookType = String(it.bookType == null ? '' : it.bookType);
  if (!bookTypeOk(bookType)) return { code: 'BAD_BOOK_TYPE' };
  const att = Number(it.attendeeCount == null ? 1 : it.attendeeCount);
  if (att !== 1 && att !== 2) return { code: 'BAD_ATTENDEE' };
  const channel = String(it.channel || '');
  if (!LINK_CH[op][channel]) return { code: 'BAD_CHANNEL' };
  const ev = String(it.b1EventId || ''); if (!EV_ID_RE.test(ev)) return { code: 'BAD_EVENT' };
  return { op, opId: b.opId, actor: b.actor, cid,
    item: { trainerId: tid, startAt: it.startAt, endAt: it.endAt, sessionMin: sm, bookType, attendeeCount: att, channel, b1EventId: ev } };
}
async function buildLink(env, n, hash, now, uuid) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  const it = n.item;
  const dup = await env.DB.prepare(`SELECT COUNT(*) AS c FROM bookings WHERE b1_event_id = ? AND customer_id IS NOT NULL AND status IN ('booked','consumed')`).bind(it.b1EventId).first();
  if (dup && Number(dup.c) > 0) return { response: refuse('ALREADY_LINKED') };
  //   ★設計105 改訂5 V-4 ②：cal_session も link と同じく、同じ B1 の予定の仮押さえ（customer NULL・booked）を同じ batch で閉じる
  //     （残すと新しい会員の行と施設・担当が重なり、確定の重なりの見張りで cal_session が断られる＝会員のセッションが D1 に入らない）
  let hold = null;
  {
    const hs = (await env.DB.prepare(`SELECT reservation_id, start_at, end_at, trainer_id, b1_event_id, trainer_event_id, note_suffix FROM bookings WHERE b1_event_id = ? AND customer_id IS NULL AND status = 'booked' AND kind IN ('admin_hold','trial')`)
      .bind(it.b1EventId).all()).results || [];
    if (hs.length > 1) return { response: refuse('STATE_CONFLICT', { why: 'ambiguous' }) };
    hold = hs[0] || null;
  }
  const mv = await memberVer(env, n.cid); if (mv.response) return mv;
  const nb = newBookingRow({ cid: n.cid }, { trainerId: it.trainerId, startAt: it.startAt, sessionMin: 60, bookType: it.bookType,
    attendeeCount: it.attendeeCount, channel: it.channel }, n.opId, now, uuid());
  nb.end_at = it.endAt; nb.session_min = it.sessionMin; nb.b1_event_id = it.b1EventId;
  //   閉じた仮押さえの担当が同じなら、担当の予定 ID を引き継ぐ（その予定の印を新しい予約 ID に付け替える＝cal_trainer の job）
  const sameTr = !!(hold && hold.trainer_event_id != null && String(hold.trainer_event_id) !== '' && String(hold.trainer_id) === String(it.trainerId));
  if (sameTr) nb.trainer_event_id = String(hold.trainer_event_id);
  const released = hold ? { rid: String(hold.reservation_id), trainer_id: String(hold.trainer_id || ''), start_at: Number(hold.start_at), end_at: Number(hold.end_at),
    b1_event_id: hold.b1_event_id == null ? null : String(hold.b1_event_id), trainer_event_id: hold.trainer_event_id == null ? null : String(hold.trainer_event_id) } : null;
  const patch = hold ? { [hold.reservation_id]: { status: 'cancelled' } } : undefined;
  const rb = await readBuild(env, n.cid, now, { addBookings: [nb], patchBookings: patch });
  if (rb.response) return rb;
  const chk = checkNewAllocs([nb], rb.cb.al);
  if (chk.noRemain.length) return { response: refuse('NO_REMAIN', { items: chk.noRemain }) };
  if (chk.diff.length) return { response: refuse('REMAIN_DIFF', { items: chk.diff }) };

  const stmts = [];
  stmts.push(...confirmHead({ cid: n.cid, rev: mv.rev, now, srcVer: mv.srcVer }));
  stmts.push(...confirmPendingGuard([n.cid], n.opId));
  stmts.push([guard('state', `EXISTS (SELECT 1 FROM bookings WHERE b1_event_id = ?1 AND customer_id IS NOT NULL AND status IN ('booked','consumed'))`), [it.b1EventId]]);
  if (hold) {
    stmts.push([`UPDATE bookings SET status = 'cancelled', updated_at = ?2, write_token = ?3 WHERE reservation_id = ?1 AND status = 'booked' AND customer_id IS NULL AND b1_event_id = ?4`,
      [hold.reservation_id, now, n.opId, it.b1EventId]]);
    stmts.push([guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND status = 'cancelled' AND write_token = ?2)`), [hold.reservation_id, n.opId]]);
  }
  stmts.push(insertRow(nb));
  stmts.push(...quotaStatements(n.cid, rb.cb, rb.range, rb.ex, mv.srcVer, now, [nb.reservation_id]));
  stmts.push(...confirmOverlapGuards([nb.reservation_id]));
  //   job：link は今の cal_b1・ledger。cal_session は ledger に、仮押さえを閉じたときだけ cal_b1（印の付け替え）を足す。
  //   どちらも閉じた仮押さえの担当が同じで予定 ID があるときだけ cal_trainer（印の付け替え・改訂5 関門① 3回目 中1）
  const list = n.op === 'link' || hold ? [{ rid: nb.reservation_id, kind: 'cal_b1' }, { rid: nb.reservation_id, kind: 'ledger' }] : [{ rid: nb.reservation_id, kind: 'ledger' }];
  if (sameTr) list.push({ rid: nb.reservation_id, kind: 'cal_trainer' });
  const ob = outboxStatements(n.opId, now, list);
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token,
    reservation: { reservationId: nb.reservation_id, sessionId: nb.session_id, startAt: nb.start_at, endAt: nb.end_at, kind: nb.kind, alloc: chk.src[0],
      recordedAt: Number(nb.recorded_at_raw) },   // GAS が台帳の記録日時（11列目）に同じ値を書く（#25 と同じ）
    releasedHold: hold ? String(hold.reservation_id) : null, released, jobs: ob.jobs };
  return done(n, n.op, n.cid, nb.reservation_id, hash, now, stmts, reply,
    { created: [nb.reservation_id], changed: hold ? [{ rid: String(hold.reservation_id), status: 'booked', note_suffix: String(hold.note_suffix || ''), changed_to: null, from: 'cancelled' }] : [],
      released });
}

// ============================================================
// move_customer（§4-8）：二重登録の会員の統合。移す元（from）の全部の予約と振替権の customer_id を移す先（to）へ
//   ★2人とも版を進め（REV）、2人とも PENDING・鮮度を見て、2人の引当を同じ batch で作り直す（先に from＝引当の主キーがぶつからない）
//   ★移す行の数は GAS が台帳で数えた値（expectCount）と同じでなければ STATE（台帳と D1 が食い違う統合をしない）
//   ★job は移した行ごとに ledger・移した振替権ごとに transfer_credit。void は使わない
// ============================================================
export function normalizeMove(body) {
  const b = baseOf(body, { owner: 1 }); if (b.code) return b;
  const from = cidOf(body.fromCustomerId), to = cidOf(body.toCustomerId);
  if (!from || !to || from === to) return { code: 'BAD_CUSTOMER' };
  const cnt = body.expectCount;
  if (!isInt(cnt) || cnt < 1 || cnt > MOVE_MAX) return { code: 'BAD_COUNT' };
  return { op: 'move_customer', opId: b.opId, actor: b.actor, from, to, expectCount: cnt };
}
async function buildMove(env, n, hash, now) {
  if (!await truthIsD1(env)) return { response: refuse('NOT_READY', { why: 'truth' }) };
  const rows = (await env.DB.prepare(`SELECT ${BOOKING_COLS.join(', ')} FROM bookings WHERE customer_id = ? ORDER BY start_at, reservation_id`).bind(n.from).all()).results || [];
  if (rows.length !== n.expectCount) return { response: refuse('STATE_CONFLICT', { why: 'count', count: rows.length }) };
  const credits = (await env.DB.prepare('SELECT credit_id, source_reservation_id FROM booking_transfer_credits WHERE customer_id = ? ORDER BY credit_id').bind(n.from).all()).results || [];
  const mf = await memberVer(env, n.from); if (mf.response) return mf;
  const mt = await memberVer(env, n.to); if (mt.response) return mt;
  const rids = rows.map((r) => String(r.reservation_id));
  const rbF = await readBuild(env, n.from, now, { dropBookings: rids });
  if (rbF.response) return rbF;
  const rbT = await readBuild(env, n.to, now, { addBookings: rows.map((r) => Object.assign({}, r, { customer_id: n.to })) });
  if (rbT.response) return rbT;

  const stmts = [];
  stmts.push(...confirmHead({ cid: n.from, rev: mf.rev, now, srcVer: mf.srcVer }));
  stmts.push(...confirmHead({ cid: n.to, rev: mt.rev, now, srcVer: mt.srcVer }).slice(1));   // 印の見張りは1つで足りる
  stmts.push(...confirmPendingGuard([n.from, n.to], n.opId));
  stmts.push([`UPDATE bookings SET customer_id = ?2, updated_at = ?3, write_token = ?4 WHERE customer_id = ?1`, [n.from, n.to, now, n.opId]]);
  //   全部か無か：元の会員に行が残っていない・移した数が期待どおり
  stmts.push([guard('state', `EXISTS (SELECT 1 FROM bookings WHERE customer_id = ?1)
      OR (SELECT COUNT(*) FROM bookings WHERE customer_id = ?2 AND write_token = ?3) IS NOT ?4`), [n.from, n.to, n.opId, rows.length]]);
  if (credits.length) {
    stmts.push(['UPDATE booking_transfer_credits SET customer_id = ?2 WHERE customer_id = ?1', [n.from, n.to]]);
    stmts.push([guard('state', 'EXISTS (SELECT 1 FROM booking_transfer_credits WHERE customer_id = ?1)'), [n.from]]);
  }
  stmts.push(...quotaStatements(n.from, rbF.cb, rbF.range, rbF.ex, mf.srcVer, now, []));
  stmts.push(...quotaStatements(n.to, rbT.cb, rbT.range, rbT.ex, mt.srcVer, now, rids));
  const list = rids.map((rid) => ({ rid, kind: 'ledger' }));
  for (const c of credits) list.push({ rid: String(c.source_reservation_id || c.credit_id), kind: 'transfer_credit', extra: { credit: String(c.credit_id) } });
  const ob = outboxStatements(n.opId, now, list);
  stmts.push(...ob.stmts);
  const reply = { opId: n.opId, leaseToken: ob.token, moved: rids.length, creditsMoved: credits.length, jobs: ob.jobs };
  //   ★booking_ops の customer_id は移す先（PENDING は from と to の両方を見るので、移す元は控えに持つ）
  return done(n, 'move_customer', n.to, rids[0], hash, now, stmts, reply,
    { moved: { from: n.from, to: n.to, rids, credits: credits.map((c) => String(c.credit_id)) } });
}

// ---- 窓口の表（confirmRoute が引く）---------------------------------------------------
const spec = (normalize, build) => ({ normalize, hash: hashOf, build });
export const OP_SPECS = {
  change: spec(normalizeChange, buildChange),
  undo_sdc: spec(normalizeUndoSdc, buildUndoSdc),
  reassign: spec(normalizeReassign, buildReassign),
  admin_hold: spec(normalizeHold, buildHold), block: spec(normalizeHold, buildHold),
  trial_hold: spec(normalizeHold, buildHold), trial: spec(normalizeHold, buildHold),
  release: spec(normalizeRelease, buildRelease), trial_release: spec(normalizeRelease, buildRelease), trial_noshow: spec(normalizeRelease, buildRelease),
  link: spec(normalizeLink, buildLink), cal_session: spec(normalizeLink, buildLink),
  move_customer: spec(normalizeMove, buildMove),
  trial_move: spec(normalizeTrialMove, buildTrialMove),   // 設計105 改訂6
};

/**
 * void で戻すもの（§4-1 の表の最後の列）。res＝booking_ops の result_json・row＝その行
 *   返す：{ cid, created:[rid], restore:[{rid, status, note_suffix, changed_to, from}], reassign, trialMove, credit, rebuild } か { code }
 */
const VOIDABLE = { reserve: 1, reserve_many: 1, change: 1, reassign: 1, admin_hold: 1, block: 1, trial_hold: 1, trial: 1, trial_move: 1 };
export function voidPlanOf(res, row) {
  if (!res || !VOIDABLE[res.op]) return { code: 'NOT_VOIDABLE' };
  const prev = res.prev || {};
  const cid = row.customer_id == null ? null : String(row.customer_id);
  const created = Array.isArray(prev.created) ? prev.created.map(String) : [];
  const out = { cid, created, restore: [], reassign: null, trialMove: null, credit: prev.credit ? String(prev.credit) : null, rebuild: false };
  const bad = { code: 'INTERNAL_MISMATCH', why: 'result' };
  if (res.op === 'reserve' || res.op === 'reserve_many') {
    if (!created.length || !cid) return bad;
    out.rebuild = true;
  } else if (res.op === 'change') {
    const ch = Array.isArray(prev.changed) ? prev.changed : [];
    if (created.length !== 1 || ch.length !== 1 || !cid) return bad;
    out.restore = ch.map((x) => ({ rid: String(x.rid), status: String(x.status), note_suffix: String(x.note_suffix == null ? '' : x.note_suffix),
      changed_to: x.changed_to == null ? null : String(x.changed_to), from: String(x.from || 'changed') }));
    out.rebuild = true;
  } else if (res.op === 'reassign') {
    const a = prev.reassigned;
    if (!a || !a.rid || !a.trainer_id || !a.to || !cid) return bad;
    out.reassign = { rid: String(a.rid), trainer_id: String(a.trainer_id), trainer_event_id: a.trainer_event_id == null ? null : String(a.trainer_event_id), to: String(a.to) };
  } else if (res.op === 'trial_move') {   // 設計105 改訂6：元の開始・終了へ
    const a = prev.trialMoved;
    if (!a || !a.rid || !isInt(a.start_at) || !isInt(a.end_at) || cid) return bad;
    out.trialMove = { rid: String(a.rid), start_at: a.start_at, end_at: a.end_at, session_min: a.session_min == null ? null : Number(a.session_min) };
  } else {
    if (created.length !== 1 || cid) return bad;   // customer NULL の新1行
  }
  return out;
}

