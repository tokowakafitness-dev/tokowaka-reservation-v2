// 設計105 S3 §4-3・§4-4：後始末（outbox）の窓口（GAS の合言葉だけ・I15）
//
//   /resv/outbox         拾い役：期限の来た pending と、リースの切れた running を借りる（新しい lease_token）。当てる関数に要る行を D1 の今の行から添える
//   /resv/member-lag     会員1人の ledger の job：dead とリースの切れた running を pending に戻し、pending・running の数を返す（GAS の残数が NG のときだけ）
//   /resv/op-detail      op の行・その op の予約の行・段・job の状態（resolve の手順の①）
//   /resv/resolve        オーナーの解決：needs_owner → committed／voided（void は確定と同じ契約の batch で行を戻す）
//   /resv/outbox-retry   日次：dead を pending に戻す（attempts を0に・戻した回数を payload の retries に）
//   /resv/truth-ledger   戻し（{to:'ledger'} は resv.js の truthRoute から呼ぶ）
//
//   ★回数の表（設計105 §4-1「回数の表」・ここだけが Worker 側の正）＝RESV_RETRY
//   ★応答は合言葉の GAS にだけ。作業依頼の結果・ログに行の中身を出さない（I-BK8 の /resv/rows と同じ扱い）
//   ★添える行の氏名は admin_hold の guest_name だけ（会員の氏名は GAS が customer_id から名簿で引く）

import { json, refuse, bad, voidCore } from './resv-confirm.js';
import { OP_ID_RE, readOp, phaseOf } from '../lib/resv-op.js';
import { guard, guardNameOf, constraintNameOf, GUARD_TO_CODE } from '../lib/booking-guard.js';

export const RESV_RETRY = {
  SYNC_RESEND: 2,                 // 同期の経路の Worker への送り直し（GAS 側）
  DECIDE_LEASE_MS: 10 * 60000,    // confirmed の op を決める（拾い役）：リース
  DECIDE_MAX: 6,                  //   上限 → needs_owner（拾い役が /resv/ack {needsOwner:true}）
  APPLY_LEASE_MS: 5 * 60000,      // committed の後の job を当てる（拾い役）：5分ごとの回
  APPLY_MAX: 3,                   //   上限 → dead
  LONG_RETRIES: 7,                // dead のやり直しが7回以上＝長期化（別の見出し）
};
export const OUTBOX_MAX = 20;
const ROW_COLS = ['reservation_id', 'session_id', 'customer_id', 'guest_name', 'trainer_id', 'start_at', 'end_at', 'session_min', 'kind', 'book_type',
  'attendee_count', 'status', 'channel', 'payment_flag', 'note_suffix', 'changed_to', 'b1_event_id', 'trainer_event_id', 'recorded_at_raw'];
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const RESOLVE_REASONS = { customer_confirmed: 1, calendar_fixed: 1, other: 1 };
const run = (env, stmts) => env.DB.batch(stmts.map(([q, a]) => env.DB.prepare(q).bind(...(a || []))));
const all = async (env, q, ...a) => ((await env.DB.prepare(q).bind(...a).all()).results || []);
function guardRefuse(e, tag) {
  const g = guardNameOf(e);
  if (g) return refuse(GUARD_TO_CODE[g] || 'GUARD', { guard: g });
  console.error(tag, 'WRITE_FAILED', constraintNameOf(e));   // ★名前だけ
  return refuse('INTERNAL_MISMATCH', { why: 'write' });
}
function parseRes(row) { try { return JSON.parse(row.result_json); } catch (_) { return {}; } }
function rowOut(b) {
  const o = {};
  for (const k of ROW_COLS) o[k] = b[k] === undefined ? null : b[k];
  if (o.customer_id != null) o.guest_name = null;   // 念のため（CHECK で入らない）
  return o;
}

// ============================================================
// /resv/outbox {limit?, token}：借りる
//   ★借りる条件は1つの条件つきの文（pending かつ next_at が来た／running かつ lease_until を過ぎた）・同じ時の別の拾い役と取り合っても
//     token が先に入った方だけが持つ（後から借りた行は新しい token で上書き＝前の拾い役の ack は token が違うので何も変えない）
//   ★op が confirmed（GAS の判定が分からない）の job は決めるためのリース（10分）・committed の job は当てるリース（5分）
//   ★committed の job で attempts が上限に届いたものは借りずに dead（last_code 'max_attempts'）
//   ★voided の op の job は void が done にしている。needs_owner の op の job は借りない（オーナーが決める）
// ============================================================
export async function outboxRoute(env, body, now, deps) {
  //   ★token は Worker が毎回作る（呼び手の値を使わない＝同じ token の使い回しで古い ack が今のリースに当たらない・関門② 指摘4）
  const token = 'P' + ((deps && deps.uuid) || (() => crypto.randomUUID()))();
  const limit = Math.min(OUTBOX_MAX, Math.max(1, Number(body.limit) || OUTBOX_MAX));
  const due = `(status = 'pending' AND next_at <= ?1) OR (status = 'running' AND lease_until < ?1)`;
  //   ① 上限に届いた committed の job を dead に
  //   ② 借りる（op の段で長さを分ける）
  const pick = `job_id IN (SELECT o.job_id FROM booking_outbox o JOIN booking_ops p ON p.op_id = o.op_id
      WHERE (${due.replace(/status/g, 'o.status').replace(/next_at/g, 'o.next_at').replace(/lease_until/g, 'o.lease_until')})
        AND json_extract(p.result_json, '$.phase') IN ('confirmed','committed')
        AND NOT (json_extract(p.result_json, '$.phase') = 'committed' AND o.attempts >= ${RESV_RETRY.APPLY_MAX})
      ORDER BY o.n LIMIT ${limit})`;
  try {
    await run(env, [
      [`UPDATE booking_outbox SET status = 'dead', last_code = 'max_attempts', lease_until = NULL, lease_token = NULL
         WHERE (${due}) AND attempts >= ${RESV_RETRY.APPLY_MAX}
           AND op_id IN (SELECT op_id FROM booking_ops WHERE json_extract(result_json, '$.phase') = 'committed')`, [now]],
      [`UPDATE booking_outbox SET status = 'running', attempts = attempts + 1, lease_token = ?2,
           lease_until = ?1 + CASE WHEN (SELECT json_extract(result_json, '$.phase') FROM booking_ops p WHERE p.op_id = booking_outbox.op_id) = 'confirmed'
                                   THEN ${RESV_RETRY.DECIDE_LEASE_MS} ELSE ${RESV_RETRY.APPLY_LEASE_MS} END
         WHERE ${pick}`, [now, token]],
    ]);
  } catch (e) { return guardRefuse(e, 'resv-outbox'); }
  const jobs = await all(env, `SELECT o.job_id, o.op_id, o.reservation_id, o.kind, o.payload_json, o.attempts, o.lease_until, o.created_at
      FROM booking_outbox o WHERE o.lease_token = ? AND o.status = 'running' ORDER BY o.n`, token);
  const opIds = [...new Set(jobs.map((j) => j.op_id))];
  const ops = {};
  for (const id of opIds) {
    const r = await readOp(env, id);
    if (!r) continue;
    const res = parseRes(r);
    ops[id] = { opId: id, kind: r.op_kind, phase: phaseOf(r.result_json), primaryRid: r.primary_rid, createdAt: Number(r.created_at),
      decideAttempts: null, reassigned: (res.prev && res.prev.reassigned) || null, released: (res.prev && res.prev.released) || null, trialMoved: (res.prev && res.prev.trialMoved) || null };   // released＝改訂5 V-4 ③・trialMoved＝改訂6
  }
  const rids = [...new Set(jobs.map((j) => j.reservation_id))];
  const rows = {};
  for (const rid of rids) {
    const b = await env.DB.prepare(`SELECT ${ROW_COLS.join(', ')} FROM bookings WHERE reservation_id = ?`).bind(rid).first();
    if (b) rows[rid] = rowOut(b);
  }
  const out = jobs.map((j) => {
    let p = {}; try { p = JSON.parse(j.payload_json); } catch (_) { p = {}; }
    return { jobId: j.job_id, opId: j.op_id, reservationId: j.reservation_id, kind: j.kind, attempts: Number(j.attempts), leaseToken: token,
      leaseUntil: Number(j.lease_until), credit: p.credit || null };
  });
  for (const id of opIds) if (ops[id]) ops[id].decideAttempts = Math.max(...out.filter((j) => j.opId === id).map((j) => j.attempts));
  //   振替権・キャンセルの記録の行
  const credits = {}, notes = {};
  for (const j of out) {
    if (j.kind === 'transfer_credit' && j.credit && !credits[j.credit]) {
      const c = await env.DB.prepare('SELECT credit_id, customer_id, granted_at, expires_at, used_at, used_by_rid, source_reservation_id, note FROM booking_transfer_credits WHERE credit_id = ?').bind(j.credit).first();
      if (c) credits[j.credit] = c;
    }
    if (j.kind === 'cancel_note' && !notes[j.reservationId]) {
      const c = await env.DB.prepare(`SELECT res_id, cancelled_at, start_at, trainer_id, customer_id, actor, outcome, transfer, reason_key, trainer_reason, note,
          note_purged_at, notified, ids_purged_at FROM booking_cancel_notes WHERE res_id = ?`).bind(j.reservationId).first();
      if (c) notes[j.reservationId] = c;
    }
  }
  return json({ success: true, jobs: out, ops: Object.values(ops), rows, credits, cancelNotes: notes, decideMax: RESV_RETRY.DECIDE_MAX });
}

// ============================================================
// /resv/member-lag {customerId}：1つの batch・条件つきの1文で、その会員の ledger の job の dead とリースの切れた running を pending に（リースの有効な running は触らない）
//   会員の job は「job の予約の今の customer_id」で決める（move_customer の後も今の会員に付く）
// ============================================================
export async function memberLagRoute(env, body, now) {
  const cid = String(body.customerId || '');
  if (!ID_RE.test(cid)) return bad('BAD_CUSTOMER');
  const mine = `kind = 'ledger' AND reservation_id IN (SELECT reservation_id FROM bookings WHERE customer_id = ?2)`;
  try {
    await run(env, [[`UPDATE booking_outbox SET status = 'pending', lease_until = NULL, lease_token = NULL, next_at = ?1, attempts = 0, last_code = 'lag'
        WHERE ${mine} AND (status = 'dead' OR (status = 'running' AND lease_until < ?1))`, [now, cid]]]);
  } catch (e) { return guardRefuse(e, 'resv-member-lag'); }
  const r = await env.DB.prepare(`SELECT SUM(status = 'pending') AS p, SUM(status = 'running') AS r FROM booking_outbox WHERE ${mine.replace('?2', '?1')}`).bind(cid).first();
  const pending = Number((r && r.p) || 0), running = Number((r && r.r) || 0);
  return json({ success: true, pending, running, lagging: pending + running > 0 });
}

// ============================================================
// /resv/op-detail {opId}：op の行・その op の予約の行（write_token が op のもの＋控えの行）・段・job の状態
// ============================================================
export async function opDetailRoute(env, body) {
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return bad('BAD_OP_ID');
  const row = await readOp(env, opId);
  if (!row) return refuse('NO_OP');
  const res = parseRes(row);
  const prev = res.prev || {};
  const rids = new Set();
  for (const x of prev.created || []) rids.add(String(x));
  for (const x of prev.changed || []) rids.add(String(x.rid));
  if (prev.reassigned) rids.add(String(prev.reassigned.rid));
  if (prev.released) rids.add(String(prev.released.rid));
  if (prev.trialMoved) rids.add(String(prev.trialMoved.rid));
  for (const x of (prev.moved && prev.moved.rids) || []) rids.add(String(x));
  if (row.primary_rid) rids.add(String(row.primary_rid));
  const rows = [];
  for (const rid of rids) {
    const b = await env.DB.prepare(`SELECT ${ROW_COLS.join(', ')}, write_token FROM bookings WHERE reservation_id = ?`).bind(rid).first();
    if (b) rows.push(Object.assign(rowOut(b), { writtenByOp: b.write_token === opId }));
  }
  const jobs = await all(env, 'SELECT job_id, reservation_id, kind, status, attempts, last_code FROM booking_outbox WHERE op_id = ? ORDER BY n', opId);
  return json({ success: true, op: { opId, kind: row.op_kind, phase: phaseOf(row.result_json), customerId: row.customer_id, primaryRid: row.primary_rid,
    createdAt: Number(row.created_at), resolved: res.resolved || null, reassigned: prev.reassigned || null, released: prev.released || null, trialMoved: prev.trialMoved || null },
    rows, jobs: jobs.map((j) => ({ jobId: j.job_id, reservationId: j.reservation_id, kind: j.kind, status: j.status, attempts: Number(j.attempts), lastCode: j.last_code })) });
}

// ============================================================
// /resv/resolve {opId, to:'commit'|'void', startAt, trainerId, reason}（作業依頼の中から・オーナーだけが通せる）
//   ★needs_owner のときだけ。既に同じ to で終わっていれば同じ結果・違う to なら ALREADY_RESOLVED・他の段は NOT_NEEDS_OWNER
//   ★startAt・trainerId が op の主の行と違えば MISMATCH（別の op を取り違えない）
//   ★commit：段だけ（残りの job は拾い役が当てる）。void：確定と同じ契約の batch で行を戻す（voidCore・void を受けない op は NOT_VOIDABLE）
// ============================================================
export async function resolveRoute(env, body, now) {
  const opId = String(body.opId || '');
  if (!OP_ID_RE.test(opId)) return bad('BAD_OP_ID');
  const to = String(body.to || '');
  if (to !== 'commit' && to !== 'void') return bad('BAD_TO');
  const reason = String(body.reason || '');
  if (!RESOLVE_REASONS[reason]) return bad('BAD_REASON');
  if (!(typeof body.startAt === 'number' && Number.isSafeInteger(body.startAt))) return bad('BAD_START');
  const tid = String(body.trainerId || '');
  if (!ID_RE.test(tid)) return bad('BAD_TRAINER');
  const row = await readOp(env, opId);
  if (!row) return refuse('NO_OP');
  const res = parseRes(row);
  const ph = phaseOf(row.result_json);
  const doneTo = ph === 'committed' ? 'commit' : ph === 'voided' ? 'void' : null;
  if (doneTo && res.resolved) return doneTo === to ? json({ success: true, code: 'RESOLVED', to, replay: true }) : refuse('ALREADY_RESOLVED', { to: doneTo });
  if (ph !== 'needs_owner') return refuse('NOT_NEEDS_OWNER', { phase: ph });
  const b = await env.DB.prepare('SELECT start_at, trainer_id FROM bookings WHERE reservation_id = ?').bind(row.primary_rid).first();
  if (!b || Number(b.start_at) !== body.startAt || String(b.trainer_id) !== tid) return refuse('MISMATCH');
  if (to === 'void') {
    const r = await voidCore(env, opId, now, { reason });
    if (r.status !== 200) return r;
    return json({ success: true, code: 'RESOLVED', to });
  }
  try {
    await run(env, [
      [`UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed', '$.committed', json_object('at', ?2),
           '$.resolved', json_object('to', 'commit', 'by', 'owner', 'reason', ?3, 'at', ?2))
         WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = 'needs_owner'`, [opId, now, reason]],
      [guard('state', `NOT EXISTS (SELECT 1 FROM booking_ops WHERE op_id = ?1 AND json_extract(result_json, '$.phase') = 'committed')`), [opId]],
    ]);
  } catch (e) { return guardRefuse(e, 'resv-resolve'); }
  return json({ success: true, code: 'RESOLVED', to });
}

// ============================================================
// /resv/outbox-retry {}：dead を全部 pending に（attempts 0・next_at 今・payload の retries を +1）。期限なし
//   返す：戻した数・長期化（retries が7以上）の数
// ============================================================
export async function outboxRetryRoute(env, now) {
  //   ★数えるのはこの回の印（payload の rtok＝毎回作る値）が付いた行だけ（同じ時刻の別の更新と混ざらない・関門② 指摘5）
  const rtok = 'R' + crypto.randomUUID();
  try {
    await run(env, [[`UPDATE booking_outbox SET status = 'pending', attempts = 0, next_at = ?1, lease_until = NULL, lease_token = NULL,
        payload_json = json_set(payload_json, '$.retries', IFNULL(json_extract(payload_json, '$.retries'), 0) + 1, '$.rtok', ?2),
        last_code = 'retry:' || (IFNULL(json_extract(payload_json, '$.retries'), 0) + 1)
        WHERE status = 'dead'`, [now, rtok]]]);
  } catch (e) { return guardRefuse(e, 'resv-outbox-retry'); }
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(json_extract(payload_json, '$.retries') >= ${RESV_RETRY.LONG_RETRIES}), 0) AS longn
      FROM booking_outbox WHERE json_extract(payload_json, '$.rtok') = ?`).bind(rtok).first() || {};
  return json({ success: true, retried: Number(r.n || 0), longTerm: Number(r.longn || 0) });
}

// ============================================================
// 戻し（/resv/truth {to:'ledger'}・設計105 §5-3 ⑥）：1つの batch で、次が全部そろうときだけ truth を ledger に
//   ・outbox に pending・running・dead が無い（外が D1 に追いついている）
//   ・確認中（confirmed・needs_owner）の op が無い
//   ・最新の照合（reconcile）が ok（同じ時刻に ok=0 が無い）で、その時刻が D1 の予約の最後の変更・キャンセルの記録・op の最後の確定と
//     truth を d1 にした時刻より後。★振替権の表には時刻の列が無いが、d1 の間に振替権を書くのは op（cancel・undo_sdc・move_customer・reserve）だけで、
//     どれも同じ batch で予約の行を書く（updated_at と booking_ops.created_at が同じ時刻）＝予約と op の時刻で覆う（関門② 指摘6）。
//     data_rev は取り込み（S2）の数で d1 の間は進まない＝ここでは見ない（関門② 指摘8 の却下理由）
// ============================================================
export const SQL_LEDGER_BACK_READY = guard('ready', `
  EXISTS (SELECT 1 FROM booking_outbox WHERE status IN ('pending','running','dead'))
  OR EXISTS (SELECT 1 FROM booking_ops WHERE json_extract(result_json, '$.phase') IN ('confirmed','needs_owner'))
  OR NOT EXISTS (SELECT 1 FROM booking_checks c WHERE c.kind = 'reconcile' AND c.ok = 1
       AND c.at = (SELECT MAX(at) FROM booking_checks WHERE kind = 'reconcile')
       AND c.at > IFNULL((SELECT MAX(updated_at) FROM bookings), 0)
       AND c.at > IFNULL((SELECT MAX(cancelled_at) FROM booking_cancel_notes), 0)
       AND c.at > IFNULL((SELECT MAX(created_at) FROM booking_ops), 0)
       AND c.at > (SELECT changed_at FROM booking_meta WHERE id = 1))
  OR EXISTS (SELECT 1 FROM booking_checks WHERE kind = 'reconcile' AND ok = 0
       AND at = (SELECT MAX(at) FROM booking_checks WHERE kind = 'reconcile'))
  OR (SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'd1'`);
export async function truthLedgerRoute(env, now) {
  try {
    await run(env, [
      [SQL_LEDGER_BACK_READY, []],
      ["UPDATE booking_meta SET truth = 'ledger', changed_at = ?1 WHERE id = 1 AND truth = 'd1'", [now]],
      [guard('ready', `(SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'ledger'`), []],
    ]);
  } catch (e) { return guardRefuse(e, 'resv-truth-ledger'); }
  return json({ success: true, truth: 'ledger' });
}

// /resv/status に足す件数（件数だけ）
export async function outboxStatus(env, now) {
  const ob = await all(env, `SELECT status, COUNT(*) AS n, MIN(created_at) AS oldest FROM booking_outbox WHERE status IN ('pending','running','dead') GROUP BY status`);
  const ops = await all(env, `SELECT op_kind, json_extract(result_json, '$.phase') AS phase, COUNT(*) AS n FROM booking_ops GROUP BY op_kind, phase`);
  const outbox = { pending: 0, running: 0, dead: 0, oldestAgeMs: null };
  for (const r of ob) {
    outbox[r.status] = Number(r.n);
    if (r.oldest != null) outbox.oldestAgeMs = Math.max(outbox.oldestAgeMs || 0, now - Number(r.oldest));
  }
  return { outbox, ops: ops.map((r) => ({ kind: r.op_kind, phase: r.phase, n: Number(r.n) })) };
}
