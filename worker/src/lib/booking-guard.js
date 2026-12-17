// 設計69 S2：見張り（booking_guard）の SQL を1か所に置く
//
//   ★見張りの表には行が1つも入らない。条件に反した瞬間に INSERT し、名前つき CHECK で batch 全体を戻す（karte_guard と同じ作法）。
//     D1 の batch は「条件に合わず0行」を失敗にしないので、確かめたいことは見張りで失敗にする。
//   ★S2 で本番が使うのは取り込み（借りる印・truth=ledger）・検査の保存・truth の切り替えの文だけ。
//     確定の batch の文（confirm*）は S3 の契約（設計69 §3-4・§10-4）として形だけ置き、本物の SQLite で検査する（bookings-guard.test.js）。

import { freshSqlFor } from './fresh.js';

export const LEASE_MS = 15 * 60000;            // 取り込みの借りる印（GAS の6分の実行の2回分＋余裕）
export const TRUTH_MAX_AGE_MS = 60 * 60000;    // truth を d1 に変えてよいのは最新の回の final から60分以内

/** 見張りの1文。col は booking_guard の列（rev/facility/trainer/state/alloc/quota/truth/ledger/ready/run/fresh/pending〔0055〕） */
export function guard(col, cond) {
  if (!/^(rev|facility|trainer|state|alloc|quota|truth|ledger|ready|run|fresh|pending)$/.test(col)) throw new Error('GUARD_COL');
  return `INSERT INTO booking_guard (${col}) SELECT 1 WHERE ${cond}`;
}

/** SQL のエラーから見張りの名前だけを取り出す（例外の文・値は返さない） */
export function guardNameOf(e) {
  const m = String((e && e.message) || '').match(/BOOKING_GUARD_([A-Z]+)/);
  return m ? m[1] : null;
}
/** UNIQUE／CHECK の失敗から、索引・列の名前だけを取り出す（行の値は出さない） */
export function constraintNameOf(e) {
  const s = String((e && e.message) || '');
  const g = guardNameOf(e);
  if (g) return 'BOOKING_GUARD_' + g;
  let m = s.match(/UNIQUE constraint failed: ([A-Za-z0-9_.]+)/);
  if (m) return 'UNIQUE:' + m[1].replace(/[^A-Za-z0-9_.]/g, '');
  if (/CHECK constraint failed/.test(s)) return 'CHECK';
  if (/NOT NULL constraint failed/.test(s)) return 'NOT_NULL';
  return 'SQL';
}

// ---- 取り込み（§3-5）----------------------------------------------------------
export const SQL_LEDGER = guard('ledger', `(SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'ledger'`);
//   O：この回が有効な印を持っていなければ戻す（?1=runId ?2=now）
export const SQL_HOLD = guard('run', `(SELECT active_run FROM booking_meta WHERE id = 1) IS NOT ?1 OR (SELECT active_until FROM booking_meta WHERE id = 1) < ?2`);
export const SQL_TAKE = `UPDATE booking_meta SET active_run = ?1, active_until = ?2 + ${LEASE_MS}
  WHERE id = 1 AND (active_run IS NULL OR active_until < ?2)`;
export const SQL_EXTEND = `UPDATE booking_meta SET active_until = ?2 + ${LEASE_MS}, data_rev = data_rev + 1
  WHERE id = 1 AND active_run = ?1 AND active_until >= ?2`;
export const SQL_RELEASE = `UPDATE booking_meta SET active_run = NULL, active_until = NULL WHERE id = 1 AND active_run = ?1`;
//   reset：有効な印があれば同じ runId でも断る（進行中の回を壊さない・関門① 5回目）
export const SQL_RESET_BUSY = guard('run', `(SELECT active_run FROM booking_meta WHERE id = 1) IS NOT NULL AND (SELECT active_until FROM booking_meta WHERE id = 1) >= ?2`);
export const SQL_DATA_REV_BUMP = `UPDATE booking_meta SET data_rev = data_rev + 1 WHERE id = 1`;

// ---- 検査の保存（§5）----------------------------------------------------------
//   ?1=run_id ?2=data_rev（検査を始めたとき）
export const SQL_CHECK_READY = guard('ready', `
  (SELECT finished_at FROM booking_import_runs WHERE run_id = ?1) IS NULL
  OR ?1 IS NOT (SELECT run_id FROM booking_import_runs ORDER BY started_at DESC, run_id DESC LIMIT 1)
  OR (SELECT active_run FROM booking_meta WHERE id = 1) IS NOT NULL
  OR (SELECT data_rev FROM booking_meta WHERE id = 1) IS NOT ?2`);

// ---- truth を d1 に変える（§5-2）---------------------------------------------
//   ?1=now
export const SQL_TRUTH_REAP = `UPDATE booking_meta SET active_run = NULL, active_until = NULL WHERE id = 1 AND active_until < ?1`;
const LATEST = `(SELECT run_id FROM booking_import_runs ORDER BY started_at DESC, run_id DESC LIMIT 1)`;
function checkOk(kind) {
  return `EXISTS (SELECT 1 FROM booking_checks c JOIN booking_import_runs r ON r.run_id = c.run_id
     WHERE c.run_id = ${LATEST} AND c.kind = '${kind}' AND c.ok = 1
       AND c.data_rev = (SELECT data_rev FROM booking_meta WHERE id = 1)
       AND c.src_seq_start = c.src_seq_end
       AND c.src_fp_start = r.src_fp AND c.src_fp_end = r.src_fp AND r.src_fp IS NOT NULL
       ${kind === 'owncopy' ? 'AND c.cal_gen IS (SELECT generation FROM calendar_active WHERE id = 1) AND c.cal_gen IS NOT NULL' : ''})`;
}
export const SQL_TRUTH_READY = guard('ready', `
  (SELECT active_run FROM booking_meta WHERE id = 1) IS NOT NULL
  OR ${LATEST} IS NULL
  OR (SELECT finished_at FROM booking_import_runs WHERE run_id = ${LATEST}) IS NULL
  OR (SELECT finished_at FROM booking_import_runs WHERE run_id = ${LATEST}) < ?1 - ${TRUTH_MAX_AGE_MS}
  OR NOT ${checkOk('reconcile')} OR NOT ${checkOk('compare')} OR NOT ${checkOk('owncopy')}`);
export const SQL_TRUTH_SET = `UPDATE booking_meta SET truth = 'd1', changed_at = ?1 WHERE id = 1 AND truth = 'ledger' AND active_run IS NULL`;
export const SQL_TRUTH_AFTER = guard('ready', `(SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'd1'`);

// ============================================================
// 確定の batch（S3 の契約・設計69 §3-4）。S2 では本番から呼ばない
// ============================================================
/** (1) 頭：印・版・鮮度。p = { cid, rev, now, srcVer } */
export function confirmHead(p) {
  return [
    [guard('truth', `(SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'd1'`), []],
    ['INSERT INTO booking_member_rev (customer_id, rev, updated_at) VALUES (?1, 0, ?2) ON CONFLICT(customer_id) DO NOTHING', [p.cid, p.now]],
    //   ★見張りは UPDATE の前に「今の版＝読んだ版」を見る（設計69 §3-4 (1) の原案は UPDATE の後に「rev IS NOT ?rev+1」で、
    //     読んだ版が古く他の要求が既に +1 していると rev = 読んだ版+1 になり素通りした・2026-11-27 T4-1 で発見）。
    //     batch は1つのトランザクションで直列＝見てから進めるまでの間に割り込まれない
    [guard('rev', `(SELECT rev FROM booking_member_rev WHERE customer_id = ?1) IS NOT ?2`), [p.cid, p.rev]],
    ['UPDATE booking_member_rev SET rev = rev + 1, updated_at = ?2 WHERE customer_id = ?1 AND rev = ?3', [p.cid, p.now, p.rev]],
    [guard('fresh', `NOT EXISTS (SELECT 1 FROM customer_sync_version
        WHERE customer_id = ?1 AND source_version = ?2 AND built_version = ?2 AND ${freshSqlFor('')})`), [p.cid, p.srcVer]],
  ];
}
/**
 * 確認中の会員（設計105 §4-1）：同じ会員の別の op が confirmed／needs_owner のまま残っていれば戻す（PREVIOUS_PENDING）。
 *   ★会員の予約・引当を読むか変える全部の op の頭に置く（拾い役の commit／void・void の窓口は通らない）。cids＝見る会員（move_customer は2人）
 */
export function confirmPendingGuard(cids, op) {
  const list = (cids || []).filter((x) => x != null && x !== '');
  if (!list.length) return [];
  const inList = list.map((_, i) => '?' + (i + 2)).join(',');
  //   move_customer の op の行は customer_id が移す先。移す元は控え（$.prev.moved.from）で見る（設計105 §4-1「移す元と先の2人とも」）
  return [[guard('pending', `EXISTS (SELECT 1 FROM booking_ops WHERE op_id <> ?1
      AND json_extract(result_json, '$.phase') IN ('confirmed','needs_owner')
      AND (customer_id IN (${inList}) OR (op_kind = 'move_customer' AND json_extract(result_json, '$.prev.moved.from') IN (${inList}))))`), [op, ...list]]];
}
/** (2) 状態の変更と直後の確認。p = { oldRid, newStatus, suffix, toRid, now, op, cid, expectStart } */
export function confirmStateChange(p) {
  return [
    [`UPDATE bookings SET status = ?2, note_suffix = ?3, changed_to = ?4, updated_at = ?5, write_token = ?6
       WHERE reservation_id = ?1 AND status = 'booked' AND customer_id = ?7 AND start_at = ?8`,
     [p.oldRid, p.newStatus, p.suffix, p.toRid, p.now, p.op, p.cid, p.expectStart]],
    [guard('state', `NOT EXISTS (SELECT 1 FROM bookings WHERE reservation_id = ?1 AND status = ?2 AND write_token = ?3
        AND customer_id = ?4 AND start_at = ?5)`), [p.oldRid, p.newStatus, p.op, p.cid, p.expectStart]],
  ];
}
/** (5) 引当の見張り。p = { cid, delFrom, delTo, expectAllocDigest, changed:[rid] } */
export function confirmAllocGuards(p) {
  const ch = p.changed || [];
  const inList = ch.map((_, i) => '?' + (i + 2)).join(',') || 'NULL';
  return [
    [guard('alloc', `EXISTS (SELECT 1 FROM reservation_allocations a
        LEFT JOIN bookings b ON b.alloc_key = a.reservation_id AND b.customer_id = a.customer_id
       WHERE a.customer_id = ?1 AND a.resv_month BETWEEN ?2 AND ?3
         AND (b.reservation_id IS NULL OR b.status NOT IN ('booked','consumed')
              OR (a.source IN ('monthly','ticket','pair') AND b.consumes_quota <> 1)
              OR (a.source = 'transfer' AND NOT (b.kind = 'transfer' AND b.consumes_quota = 0))))`),
     [p.cid, p.delFrom, p.delTo]],
    [guard('alloc', `(SELECT group_concat(k, ',') FROM (
          SELECT reservation_id || ':' || source || ':' || IFNULL(month_key,'') || ':' || IFNULL(pack_id,'') || ':' || units AS k
            FROM reservation_allocations WHERE customer_id = ?1 AND resv_month BETWEEN ?2 AND ?3 ORDER BY k))
        IS NOT ?4`), [p.cid, p.delFrom, p.delTo, p.expectAllocDigest]],
    [guard('alloc', `EXISTS (SELECT 1 FROM bookings b
       WHERE b.reservation_id IN (${inList}) AND b.status = 'booked' AND b.consumes_quota = 1 AND b.payment_status = 'paid'
         AND NOT EXISTS (SELECT 1 FROM reservation_allocations a
                          WHERE a.reservation_id = b.alloc_key AND a.customer_id = b.customer_id AND a.source IN ('monthly','ticket','pair')))`),
     ch.length ? [p.cid, ...ch] : []],   // 変えた行が無い（move_customer の移す元）ときは引数なし（?1 を使わない文に渡すと bind が失敗する）
  ];
}
/** 期待の引当の要約（(5)(b) の ?4）。allocs = [{ reservationId, source, monthKey, packId, units }] */
export function allocDigest(allocs) {
  const ks = (allocs || []).map((a) => [a.reservationId, a.source, a.monthKey || '', a.packId || '', a.units].join(':'));
  ks.sort();
  return ks.length ? ks.join(',') : null;
}
/**
 * 見張り (5)(6) の期待の値を、引当と枠を書くのと**同じ build の結果**から作る（設計69 §3-4・★ここ1か所）。
 *   cb＝computeCustomerBuild の戻り（built・al）。range＝{ from, to }（作り直しの範囲）
 *   期待の used は「その月／パックを指す引当の units の合計」（トリガー 0009 が足す量と同じ定義）。
 *   ★ticket_packs.used は引当の units だけで opening_used を含めない（opening_used は build の値と別に比べる）
 *   返す：{ delFrom, delTo, digest, months, packs, quotaRows, packRows }。引当が計算できていなければ null（呼び手は書かない）
 */
export function allocExpect(cb, range) {
  const built = cb && cb.built, al = cb && cb.al;
  if (!built || !al || al.computed !== true) return null;
  const rows = al.rows || [];
  const usedM = {}, usedP = {};
  for (const r of rows) {
    if (r.source === 'monthly') usedM[r.monthKey] = (usedM[r.monthKey] || 0) + Number(r.units);
    else if (r.source === 'ticket' || r.source === 'pair') usedP[r.packId] = (usedP[r.packId] || 0) + Number(r.units);
  }
  //   削除の範囲（allocationInsertStatements と同じ：上端は範囲の終わりと予約の最も先の月の広いほう）。
  //   ★下端は範囲の始め。確定の範囲の始め＝記録開始月（rebuildRange）なので、それより前の引当は同じ batch で消える
  const delTo = (al.maxResvMonth && al.maxResvMonth > range.to) ? al.maxResvMonth : range.to;
  const delFrom = range.from;
  return {
    delFrom, delTo,
    digest: allocDigest(rows),
    months: built.monthly.map((m) => ({ month_key: m.monthKey, used: usedM[m.monthKey] || 0,
      lent: m.lent == null ? null : Number(m.lent), overage: Number(m.overage || 0) })),
    packs: built.packs.map((p) => ({ pack_id: p.packId, used: usedP[p.packId] || 0, opening_used: p.openingUsed })),
    quotaRows: built.monthly.length, packRows: built.packs.length,
  };
}
/** (6) 枠の見張り。p = { cid, gen, months:[{month_key, used, lent, overage}], packs:[{pack_id, used, opening_used}], quotaRows, packRows } */
export function confirmQuotaGuards(p) {
  const out = [];
  for (const m of p.months || []) {
    out.push([guard('quota', `NOT EXISTS (SELECT 1 FROM monthly_quota WHERE customer_id = ?1 AND month_key = ?2 AND built_version = ?3
        AND used IS ?4 AND lent IS ?5 AND overage IS ?6)`), [p.cid, m.month_key, p.gen, m.used, m.lent, m.overage]]);
  }
  for (const k of p.packs || []) {
    out.push([guard('quota', `NOT EXISTS (SELECT 1 FROM ticket_packs WHERE pack_id = ?1 AND built_version = ?2
        AND used IS ?3 AND opening_used IS ?4)`), [k.pack_id, p.gen, k.used, k.opening_used]]);
  }
  out.push([guard('quota', `(SELECT COUNT(*) FROM monthly_quota WHERE customer_id = ?1 AND built_version = ?2) IS NOT ?3
      OR (SELECT COUNT(*) FROM ticket_packs WHERE customer_id = ?1 AND built_version = ?2) IS NOT ?4`),
    [p.cid, p.gen, p.quotaRows, p.packRows]]);
  return out;
}
/** (7) 重なりの見張り（変えた・作った行が関わる重なりだけ）。changed = [rid] */
export function confirmOverlapGuards(changed) {
  const inList = changed.map((_, i) => '?' + (i + 1)).join(',') || 'NULL';
  return [
    [guard('facility', `EXISTS (SELECT 1 FROM bookings a JOIN bookings b
        ON a.reservation_id <> b.reservation_id AND a.start_at < b.end_at AND b.start_at < a.end_at
       WHERE a.reservation_id IN (${inList}) AND a.status = 'booked' AND b.status = 'booked'
         AND a.occupies_facility = 1 AND b.occupies_facility = 1)`), changed],
    [guard('trainer', `EXISTS (SELECT 1 FROM bookings a JOIN bookings b
        ON a.reservation_id <> b.reservation_id AND a.trainer_id = b.trainer_id AND a.start_at < b.end_at AND b.start_at < a.end_at
       WHERE a.reservation_id IN (${inList}) AND a.status = 'booked' AND b.status = 'booked'
         AND a.occupies_trainer = 1 AND b.occupies_trainer = 1)`), changed],
  ];
}
/** (8) 操作ID と最後の砦（この batch で書いた行でなければ primary_rid が NULL＝NOT NULL で戻る） */
export function confirmOpsInsert(p) {
  return [`INSERT INTO booking_ops (op_id, op_kind, actor, customer_id, primary_rid, request_hash, result_json, created_at)
    VALUES (?1, ?2, ?3, ?4, (SELECT reservation_id FROM bookings WHERE reservation_id = ?5 AND write_token = ?1), ?6, ?7, ?8)`,
    [p.op, p.kind, p.actor, p.cid, p.primaryRid, p.hash, p.result, p.now]];
}

// 制約の名前 → S3 の応答コード（設計69 §3-4）
export const GUARD_TO_CODE = {
  REV: 'REV_CONFLICT', FACILITY: 'SLOT_TAKEN', TRAINER: 'SLOT_TAKEN', TRUTH: 'NOT_READY', STATE: 'STATE_CONFLICT',
  ALLOC: 'INTERNAL_MISMATCH', QUOTA: 'INTERNAL_MISMATCH', FRESH: 'NOT_FRESH',
  LEDGER: 'TRUTH_IS_D1', RUN: 'RUN_BUSY', READY: 'NOT_READY', PENDING: 'PREVIOUS_PENDING',
};
