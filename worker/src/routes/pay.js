// 設計75 段A：支払いの記録と、オーナー→トレーナーの顧客ごとの毎月のやること
//
//   ★p_ はトレーナーとオーナーだけ（perms.js）。customer・guest には何も載せない（I-PAY6）
//   ★入口（index.js）で：停止スイッチ PAY（'on' でなければ 503）・トレーナー向けは PAY_TRAINER（'on' でなければオーナー以外 503）・
//     役割の写しの鮮度・書き込みの Origin とトークンの新しさ
//   ★応答は役割ごとに組み立てる（DB の行をそのまま返さない）。金額は payAmount・やることの本文は todoBody・シートの支払い方は methodRaw
//     （customer・guest の REDACT でも落ちる＝二重の守り）
//   ★ログ・エラーに氏名・やることの本文を出さない（I-PAY8）
import { canSeeCustomer } from '../perms.js';
import { safeEqual } from '../lib/safe-equal.js';
import {
  payLinesFor, payGate, decideStates, reduceMarks, monthKeyJst, isMonthKey, addMonths, PAY_GATE_KEYS,
} from '../lib/pay-due.js';

const err = (code, status, detail) => ({ _error: code, _status: status, detail });
const TRAINER_UNDO_MS = 10 * 60 * 1000;
const STORE_METHODS = ['cash', 'paypay'];
const OWNER_METHODS = ['card', 'transfer', 'cash', 'paypay', 'other'];
const MERGED_STATUS = '統合済み';
const WITHDRAWN_STATUS = '退会';
const REQ_RE = /^[A-Za-z0-9_-]{8,64}$/;

function newId() { return crypto.randomUUID().replace(/-/g, ''); }
function reqOf(body) { const r = String(body.clientReqId || ''); return REQ_RE.test(r) ? r : null; }
function byIdOf(who) { return String(who.trainerId || ''); }

// ---------------------------------------------------------------- 読む（1か月ぶん・全会員）
//   ★設計75 §16：写しの行が入っている回（データの回）。中身が同じ回は paySnapshot の印だけ進めるので、印の回と行の回が違うことがある
const PAY_DATA_KEY = 'paySnapshotData';
async function loadSyncs(env) {
  const keys = PAY_GATE_KEYS.concat([PAY_DATA_KEY]);
  const ph = keys.map(() => '?').join(',');
  const r = await env.DB.prepare(`SELECT key, synced_at FROM sync_state WHERE key IN (${ph})`).bind(...keys).all();
  const out = {};
  for (const x of (r.results || [])) out[x.key] = Number(x.synced_at);
  return out;
}
/** 写しの行を引く回：paySnapshotData（§16）。無い・壊れている・印より新しいときは門の回（今までどおり） */
export function payDataBatch(syncs, gateBatchId) {
  const d = syncs ? syncs[PAY_DATA_KEY] : null;
  return (Number.isSafeInteger(d) && d > 0 && d <= gateBatchId) ? d : gateBatchId;
}

/**
 * ある月の材料を読み、状態まで決める。
 *   opts.skipCoverage：一括の範囲の確かめ（その会員の行があるかだけを見る）でだけ使う
 */
export async function computeMonth(env, mk, nowMs, opts = {}) {
  const syncs = await loadSyncs(env);
  const gate = payGate(syncs, nowMs);
  const dataBatch = gate.ok ? payDataBatch(syncs, gate.batchId) : null;
  const monthReasons = [];
  if (!gate.ok) monthReasons.push(gate.reason);
  const metaRow = await env.DB.prepare(`SELECT payload FROM calc_meta WHERE key = 'contract_cols'`).first();
  let meta = null;
  try { meta = metaRow ? JSON.parse(metaRow.payload) : null; } catch (_) { meta = null; }
  if (!meta || !meta.cols) monthReasons.push('no_meta');

  const [crs, custs, marks, holds] = await Promise.all([
    env.DB.prepare('SELECT row_key, customer_id, row_json, start_ms, end_ms FROM calc_contract_rows').all(),
    env.DB.prepare('SELECT customer_id, name, default_trainer_id, contract_status FROM customers').all(),
    env.DB.prepare('SELECT * FROM pay_marks WHERE month_key = ?').bind(mk).all(),
    env.DB.prepare(`SELECT from_id, to_id, state, at FROM pay_merge_holds WHERE state = 'pending'`).all(),
  ]);
  let snapRows = null, snapMembers = null, cover = null;
  if (gate.ok) {
    const [sr, sm, sx] = await Promise.all([
      env.DB.prepare('SELECT customer_id, row_key FROM pay_snapshot_rows WHERE batch_id = ?').bind(dataBatch).all(),
      env.DB.prepare('SELECT customer_id, row_count FROM pay_snapshot_members WHERE batch_id = ?').bind(dataBatch).all(),
      env.DB.prepare('SELECT total_rows, unlinked_rows FROM pay_snapshot_meta WHERE batch_id = ? AND month_key = ?').bind(dataBatch, mk).first(),
    ]);
    snapRows = new Set((sr.results || []).map((x) => x.customer_id + '\u0000' + x.row_key));
    snapMembers = new Map((sm.results || []).map((x) => [x.customer_id, Number(x.row_count)]));
    cover = sx || null;
    if (!cover && !opts.skipCoverage) monthReasons.push('coverage_unknown');
  }

  const byCust = new Map();
  for (const r of (crs.results || [])) {
    if (!byCust.has(r.customer_id)) byCust.set(r.customer_id, []);
    byCust.get(r.customer_id).push(r);
  }
  const custMap = new Map((custs.results || []).map((c) => [c.customer_id, c]));
  const merged = new Set((custs.results || []).filter((c) => String(c.contract_status || '') === MERGED_STATUS).map((c) => c.customer_id));
  const want = new Set([...byCust.keys(), ...(snapMembers ? [...snapMembers.keys()].filter((k) => snapMembers.get(k) > 0) : [])]);
  for (const m of (marks.results || [])) { want.add(m.customer_id); if (m.target_customer_id) want.add(m.target_customer_id); }

  const perCustomer = {};
  let extraMonthReasons = [];
  for (const cid of want) {
    const all = byCust.get(cid) || [];
    const rowReasons = [];
    let use = all;
    if (snapRows) {
      use = all.filter((r) => snapRows.has(cid + '\u0000' + r.row_key));
      const n = snapMembers.has(cid) ? snapMembers.get(cid) : null;
      if (n == null ? all.length > 0 : n !== use.length) rowReasons.push('snapshot_mismatch');
    }
    const rows = [];
    for (const r of use) {
      let row;
      try { row = JSON.parse(r.row_json); } catch (_) { row = null; }
      if (!Array.isArray(row)) { rowReasons.push('snapshot_mismatch'); continue; }
      rows.push({ row_key: r.row_key, row, start_ms: r.start_ms, end_ms: r.end_ms });
    }
    const cu0 = custMap.get(cid);
    const withdrawn = !!cu0 && String(cu0.contract_status || '') === WITHDRAWN_STATUS;   // 退会（終わりの無い行は確認が要る）
    const res = meta && meta.cols ? await payLinesFor(rows, meta, mk, undefined, { withdrawn }) : { lines: [], monthReasons: [] };
    extraMonthReasons = extraMonthReasons.concat(res.monthReasons);
    //   ★写しが合わない会員に行が1つも無いと、一覧から消えて「払うものが無い」と読める＝確認の行を1つ置く
    if (rowReasons.length && !res.lines.length) res.lines.push({ kind: 'unknown', fp: 'none', lineKey: mk + '|unknown|none', amount: null, base: 'check', reasons: [], method: null, methodRaw: '', anchor: mk });
    perCustomer[cid] = { lines: res.lines, rowReasons: [...new Set(rowReasons)] };
  }
  const mr = [...new Set(monthReasons.concat(extraMonthReasons))];
  const decided = decideStates({ mk, nowMs, perCustomer, monthReasons: mr, marks: marks.results || [], holds: holds.results || [], merged });
  return { mk, gate, monthReasons: mr, cover, decided, marks: marks.results || [], holds: holds.results || [], custMap, merged };
}

// ---------------------------------------------------------------- オーナー：一覧
async function ownerList(c) {
  const now = Date.now();
  const mk = isMonthKey(c.body.monthKey) ? c.body.monthKey : monthKeyJst(now);
  const M = await computeMonth(c.env, mk, now);
  const todoBy = new Map();
  for (const t of await trainerTasks(c.env, mk, null)) {
    if (!todoBy.has(t.customer_id)) todoBy.set(t.customer_id, []);
    todoBy.get(t.customer_id).push({ taskId: t.task_id, todoBody: t.body, rev: t.rev, done: t.done, every: t.valid_to == null });
  }
  const orphanBy = new Map();
  for (const o of M.decided.orphans) {
    if (!orphanBy.has(o.cid)) orphanBy.set(o.cid, []);
    orphanBy.get(o.cid).push({ markId: o.mark.id, action: o.mark.action, payAmount: o.mark.amount, kind: o.kind, merged: M.merged.has(o.mark.customer_id) });
  }
  const histBy = new Map();
  for (const m of M.marks) {
    if (!histBy.has(m.customer_id)) histBy.set(m.customer_id, []);
    histBy.get(m.customer_id).push({ id: m.id, action: m.action, method: m.method, payAmount: m.amount, byRole: m.by_role, at: m.at,
      lineKey: m.line_key || m.target_line_key || null, groupId: m.group_id || null, targetMarkId: m.target_mark_id || null });
  }
  const ids = new Set([...Object.keys(M.decided.rows), ...todoBy.keys(), ...orphanBy.keys()]);
  const customers = [];
  let dueCustomers = 0;
  for (const cid of ids) {
    const lines = (M.decided.rows[cid] || []).map((l) => ({ lineKey: l.lineKey, kind: l.kind, payAmount: l.amount, state: l.state,
      reasons: l.reasons, methodRaw: l.methodRaw || '', markId: l.markId, markMethod: l.markMethod }));
    if (lines.some((l) => l.state !== 'none')) dueCustomers++;
    const cu = M.custMap.get(cid);
    customers.push({ customerId: cid, name: cu ? String(cu.name || '') : '', lines, orphans: orphanBy.get(cid) || [],
      tasks: todoBy.get(cid) || [], history: histBy.get(cid) || [] });
  }
  const oldest = M.holds.length ? Math.min(...M.holds.map((h) => Number(h.at))) : null;
  return {
    monthKey: mk, gate: { ok: M.gate.ok, reason: M.gate.ok ? null : M.gate.reason }, monthReasons: M.monthReasons,
    header: { ...M.decided.counts, dueCustomers, unlinkedRows: M.cover ? M.cover.unlinked_rows : null, totalRows: M.cover ? M.cover.total_rows : null,
              holdsPending: M.holds.length, holdsOldestDays: oldest == null ? null : Math.floor((Date.now() - oldest) / 86400000) },
    customers,
  };
}

// ---------------------------------------------------------------- トレーナー：ポップアップと印
async function trainerItems(env, who, cids, now) {
  const mk = monthKeyJst(now);
  const months = [mk, addMonths(mk, -1)];
  const out = new Map();
  for (const m of months) {
    const M = await computeMonth(env, m, now);
    for (const cid of cids) {
      for (const l of (M.decided.rows[cid] || [])) {
        if (l.state !== 'unpaid') continue;   // ★トレーナーには unpaid だけ（check・open・candidate・済は出さない）
        if (!out.has(cid)) out.set(cid, []);
        out.get(cid).push({ monthKey: m, lineKey: l.lineKey, kind: l.kind, payAmount: l.amount });
      }
    }
  }
  return out;
}
async function popup(c) {
  const cid = String(c.body.customerId || '');
  if (!(await canSeeCustomer(c.env, c.who, cid))) return err('FORBIDDEN', 403);
  const now = Date.now();
  const items = (await trainerItems(c.env, c.who, [cid], now)).get(cid) || [];
  const tasks = (await trainerTasks(c.env, monthKeyJst(now), [cid])).filter((x) => !x.done);
  return { items, tasks: tasks.map((x) => ({ taskId: x.task_id, todoBody: x.body, rev: x.rev })) };
}
async function flags(c) {
  const now = Date.now();
  const all = await c.env.DB.prepare('SELECT customer_id FROM customers').all();
  const cids = [];
  for (const r of (all.results || [])) if (await canSeeCustomer(c.env, c.who, r.customer_id)) cids.push(r.customer_id);
  const items = await trainerItems(c.env, c.who, cids, now);
  const n = {};
  for (const [cid, list] of items) n[cid] = (n[cid] || 0) + list.length;
  //   ★p_popup と同じ関数・同じ条件（宛先 trainer・both・当月の回・済でない）の数
  for (const t of await trainerTasks(c.env, monthKeyJst(now), cids)) if (!t.done) n[t.customer_id] = (n[t.customer_id] || 0) + 1;
  return { counts: n };   // ★数だけ（額・中身なし）
}

// ---------------------------------------------------------------- 書く：済・免除
function findLine(M, cid, lineKey) { return (M.decided.rows[cid] || []).find((l) => l.lineKey === lineKey) || null; }
const HARD = new Set(['stale', 'split', 'no_meta', 'coverage_unknown', 'schema', 'amount_unreadable', 'no_period', 'method_unknown',
  'kind_unknown', 'pair_unknown', 'monthly_mid_start', 'overlap', 'duplicate_row', 'snapshot_mismatch']);
function hardCheck(l) { return l.state === 'check' && l.reasons.some((r) => HARD.has(r)); }

async function insertMarks(env, rows, extra = []) {
  const sts = extra.slice();
  for (const m of rows) {
    sts.push(env.DB.prepare(`INSERT INTO pay_marks (id, customer_id, month_key, line_key, action, method, amount, fp, target_mark_id, target_line_key,
        target_customer_id, group_id, by_role, by_id, at, req_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(m.id, m.customer_id, m.month_key, m.line_key || null, m.action, m.method || null, m.amount == null ? null : m.amount, m.fp || null,
            m.target_mark_id || null, m.target_line_key || null, m.target_customer_id || null, m.group_id || null, m.by_role, m.by_id, m.at, m.req_id));
  }
  await env.DB.batch(sts);
}
async function replayed(env, who, req) {
  const r = await env.DB.prepare('SELECT id FROM pay_marks WHERE by_id = ? AND req_id = ?').bind(byIdOf(who), req).first();
  return r ? r.id : null;
}

async function markCommon(c, role) {
  const b = c.body, who = c.who;
  const req = reqOf(b); if (!req) return err('BAD_REQUEST', 400, 'REQ');
  const cid = String(b.customerId || ''), mk = String(b.monthKey || ''), lineKey = String(b.lineKey || '');
  if (!cid || !isMonthKey(mk) || !lineKey) return err('BAD_REQUEST', 400);
  if (!(await canSeeCustomer(c.env, who, cid))) return err('FORBIDDEN', 403);
  const dup = await replayed(c.env, who, req); if (dup) return { markId: dup, replay: true };
  const action = role === 'owner' ? String(b.kind || 'paid') : 'paid';
  if (!['paid', 'waive'].includes(action)) return err('BAD_REQUEST', 400);
  const method = action === 'waive' ? null : String(b.method || '');
  if (action === 'paid' && !(role === 'owner' ? OWNER_METHODS : STORE_METHODS).includes(method)) return err('BAD_REQUEST', 400, 'METHOD');
  const now = Date.now();
  const M = await computeMonth(c.env, mk, now);
  const l = findLine(M, cid, lineKey);
  if (!l) return err('NOT_FOUND', 404);
  if (l.state === 'paid' || l.state === 'waived') return err('CONFLICT', 409, 'ALREADY');
  if (l.state === 'none') return err('CONFLICT', 409, 'NOT_DUE');
  if (role === 'trainer' && !['unpaid', 'open'].includes(l.state)) return err('CONFLICT', 409, 'NOT_OPEN');   // ★トレーナーは店頭で受けた未払い・まだの行だけ
  if (role === 'owner' && (hardCheck(l) || l.amount == null)) return err('CONFLICT', 409, 'CHECK');
  // 一括（オーナー・月額・paid だけ）
  const through = b.throughMonth != null ? String(b.throughMonth) : null;
  if (through != null) {
    if (role !== 'owner' || action !== 'paid' || l.kind !== 'monthly') return err('BAD_REQUEST', 400, 'GROUP');
    if (!isMonthKey(through) || through < mk) return err('BAD_REQUEST', 400, 'GROUP_RANGE');
    const total = Number(b.total);
    if (!Number.isSafeInteger(total) || total < 0) return err('BAD_REQUEST', 400, 'GROUP_TOTAL');
    const months = [];
    for (let m = mk; m <= through; m = addMonths(m, 1)) { months.push(m); if (months.length > 24) return err('BAD_REQUEST', 400, 'GROUP_RANGE'); }
    const gid = newId();
    const rows = [];
    for (let i = 0; i < months.length; i++) {
      const Mi = i === 0 ? M : await computeMonth(c.env, months[i], now, { skipCoverage: true });
      const li = (Mi.decided.rows[cid] || []).find((x) => x.kind === 'monthly' && x.fp === l.fp) || null;
      //   ★範囲に入れられるのは、今その会員にその指紋の月額の行がある月だけ（行の無い月・額が決まらない月は受けない）
      if (!li || li.amount == null || hardCheck(li) || li.state === 'paid' || li.state === 'waived' || li.state === 'none') return err('BAD_REQUEST', 400, 'GROUP_MONTH:' + months[i]);
      rows.push({ id: newId(), customer_id: cid, month_key: months[i], line_key: li.lineKey, action: 'paid', method, amount: li.amount, fp: li.fp,
                  group_id: gid, by_role: 'owner', by_id: byIdOf(who), at: now, req_id: i === 0 ? req : req + '#' + i });
    }
    const g = c.env.DB.prepare('INSERT INTO pay_groups (group_id, customer_id, total, months, by_id, at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(gid, cid, total, rows.length, byIdOf(who), now);
    await insertMarks(c.env, rows, [g]);   // ★控えと月ごとの paid を同じ1つの batch で
    return { markId: rows[0].id, groupId: gid, months: rows.length };
  }
  const id = newId();
  await insertMarks(c.env, [{ id, customer_id: cid, month_key: mk, line_key: lineKey, action, method, amount: l.amount, fp: l.fp,
    by_role: role, by_id: byIdOf(who), at: now, req_id: req }]);
  return { markId: id };
}
const markOwner = (c) => markCommon(c, 'owner');
const markStore = (c) => markCommon(c, 'trainer');

// ---------------------------------------------------------------- 書く：取り消し
async function undoCommon(c, own) {
  const b = c.body, who = c.who;
  const req = reqOf(b); if (!req) return err('BAD_REQUEST', 400, 'REQ');
  const dup = await replayed(c.env, who, req); if (dup) return { markId: dup, replay: true };
  const now = Date.now();
  if (!own && b.groupId) {
    const g = await c.env.DB.prepare(`SELECT m.* FROM pay_marks m WHERE m.group_id = ? AND m.action = 'paid'
        AND NOT EXISTS (SELECT 1 FROM pay_marks u WHERE u.action = 'undo' AND u.target_mark_id = m.id) ORDER BY m.month_key`).bind(String(b.groupId)).all();
    const live = g.results || [];
    if (!live.length) return err('NOT_FOUND', 404);
    await insertMarks(c.env, live.map((m, i) => ({ id: newId(), customer_id: m.customer_id, month_key: m.month_key, action: 'undo', target_mark_id: m.id,
      by_role: 'owner', by_id: byIdOf(who), at: now, req_id: i === 0 ? req : req + '#' + i })));
    return { undone: live.length };
  }
  const t = await c.env.DB.prepare('SELECT * FROM pay_marks WHERE id = ?').bind(String(b.markId || '')).first();
  if (!t) return err('NOT_FOUND', 404);
  if (t.action === 'undo') return err('BAD_REQUEST', 400, 'UNDO_OF_UNDO');   // ★undo を undo しない（規則1）
  if (own) {
    if (t.action !== 'paid' || t.by_role !== 'trainer' || String(t.by_id) !== byIdOf(who)) return err('FORBIDDEN', 403);
    if (now - Number(t.at) > TRAINER_UNDO_MS) return err('CONFLICT', 409, 'TOO_LATE');
  }
  const done = await c.env.DB.prepare(`SELECT 1 AS x FROM pay_marks WHERE action = 'undo' AND target_mark_id = ?`).bind(t.id).first();
  if (done) return err('CONFLICT', 409, 'ALREADY_UNDONE');
  try {
    await insertMarks(c.env, [{ id: newId(), customer_id: t.customer_id, month_key: t.month_key, action: 'undo', target_mark_id: t.id,
      by_role: own ? 'trainer' : 'owner', by_id: byIdOf(who), at: now, req_id: req }]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return err('CONFLICT', 409, 'ALREADY_UNDONE');
    throw e;
  }
  return { ok: true };
}
const undoOwner = (c) => undoCommon(c, false);
const undoOwn = (c) => undoCommon(c, true);

// ---------------------------------------------------------------- 書く：孤児を解く（resolve・dismiss）
async function resolveOrphan(c) {
  const b = c.body, who = c.who;
  const req = reqOf(b); if (!req) return err('BAD_REQUEST', 400, 'REQ');
  const dup = await replayed(c.env, who, req); if (dup) return { markId: dup, replay: true };
  const t = await c.env.DB.prepare('SELECT * FROM pay_marks WHERE id = ?').bind(String(b.markId || '')).first();
  if (!t) return err('NOT_FOUND', 404);
  const now = Date.now();
  const M = await computeMonth(c.env, t.month_key, now);
  const o = M.decided.orphans.find((x) => x.mark.id === t.id);
  if (!o) return err('CONFLICT', 409, 'NOT_ORPHAN');
  const mode = String(b.mode || '');
  if (mode === 'dismiss') {
    await insertMarks(c.env, [{ id: newId(), customer_id: o.cid, month_key: t.month_key, action: 'dismiss', target_mark_id: t.id,
      by_role: 'owner', by_id: byIdOf(who), at: now, req_id: req }]);
    return { ok: true };
  }
  if (mode !== 'resolve') return err('BAD_REQUEST', 400);
  const tcid = String(b.targetCustomerId || o.cid), tlk = String(b.targetLineKey || '');
  const l = findLine(M, tcid, tlk);
  if (!l || l.amount == null || hardCheck(l)) return err('CONFLICT', 409, 'TARGET');
  if (l.state === 'paid' || l.state === 'waived') return err('CONFLICT', 409, 'ALREADY');
  const R = reduceMarks(M.marks);
  const claim = R.claimOf(t);
  if (!claim || Number(claim.amount) !== Number(l.amount)) return err('CONFLICT', 409, 'AMOUNT_DIFFERS');   // ★額が違えば付け替えない
  await insertMarks(c.env, [{ id: newId(), customer_id: tcid, month_key: t.month_key, line_key: tlk, action: 'resolve', amount: l.amount, fp: l.fp,
    target_mark_id: t.id, target_line_key: tlk, by_role: 'owner', by_id: byIdOf(who), at: now, req_id: req }]);
  return { ok: true };
}

// ---------------------------------------------------------------- 共通のタスク（改訂16）
//   ★今回扱うのは audience=trainer・recurrence=monthly・author=owner だけ。member・both・once・daily は表だけ
//   ★読み出しは1つの関数（trainerTasks）。書き込みは全部 task を読み直して確かめる（I-TASK1）
const TASK_AUD_READ = ['trainer', 'both'];   // トレーナーへの読み出し（member だけの項目は出さない）
function isRealYmd(s) {
  if (typeof s !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
function monthFirst(mk) { return mk + '-01'; }
function monthLast(mk) { const [y, m] = mk.split('-').map(Number); return mk + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0'); }
function activeInMonth(t, mk) { return t.valid_from <= monthLast(mk) && (t.valid_to == null || t.valid_to >= monthFirst(mk)); }
/** その月の回がある、宛先 trainer・both の生きた毎月の task と、その回が済か（cids=null で全員） */
export async function trainerTasks(env, mk, cids) {
  //   ★設計113 I-HUB9：タスク連携へ写し終えた（hubImportDone）後は、古い表のタスクを返さない（読み出しは hub_* の t_* だけ＝正本は1つ）。
  //     写しの途中（hubMoved だけ）の間は今どおり返す（書けないだけ）＝どの瞬間も、見えている正本は1つで消えない
  if (await hubFlag(env, 'hubImportDone')) return [];
  const ph = TASK_AUD_READ.map(() => '?').join(',');
  let q = `SELECT task_id, customer_id, body, rev, valid_from, valid_to, created_at FROM shared_tasks
            WHERE deleted_at IS NULL AND recurrence = 'monthly' AND audience IN (${ph})`;
  //   ★D1 の1文の引数は100まで＝会員・task の一覧を IN に並べない（読んでから絞る）
  const want = cids ? new Set(cids) : null;
  if (want && !want.size) return [];
  if (want && want.size === 1) { q += ' AND customer_id = ?'; }
  const args = [...TASK_AUD_READ, ...(want && want.size === 1 ? [...want] : [])];
  const r = await env.DB.prepare(q + ' ORDER BY created_at, task_id').bind(...args).all();
  const list = (r.results || []).filter((t) => (!want || want.has(t.customer_id)) && activeInMonth(t, mk));
  if (!list.length) return [];
  const ids = new Set(list.map((t) => t.task_id));
  const m0 = await env.DB.prepare('SELECT id, task_id, action, target_mark_id FROM shared_task_marks WHERE occ_key = ?').bind(mk).all();
  const m = { results: (m0.results || []).filter((x) => ids.has(x.task_id)) };
  const undone = new Set((m.results || []).filter((x) => x.action === 'undo').map((x) => x.target_mark_id));
  const doneBy = new Set((m.results || []).filter((x) => x.action === 'done' && !undone.has(x.id)).map((x) => x.task_id));
  return list.map((t) => ({ ...t, done: doneBy.has(t.task_id) }));
}
//   ★設計113 I-HUB9：タスク連携の写しの印。印の後は古い窓口の5つの書き込みが1行も入らない（同じ1文の中で印の無いことを確かめる）
const NOT_MOVED = "NOT EXISTS (SELECT 1 FROM sync_state WHERE key = 'hubMoved')";
async function hubFlag(env, key) {
  const r = await env.DB.prepare('SELECT 1 AS x FROM sync_state WHERE key = ?').bind(key).first();
  return !!r;
}
const MOVED = () => err('CONFLICT', 409, 'TASK_MOVED');
//   書く前の確かめ（全部の書き込みで同じ）
async function loadWritableTask(env, who, taskId) {
  const t = await env.DB.prepare('SELECT * FROM shared_tasks WHERE task_id = ?').bind(String(taskId || '')).first();
  if (!t || t.deleted_at != null) return { e: err('NOT_FOUND', 404) };
  if (t.audience !== 'trainer' || t.recurrence !== 'monthly' || t.author_role !== 'owner') return { e: err('FORBIDDEN', 403, 'TASK_KIND') };
  if (!(await canSeeCustomer(env, who, t.customer_id))) return { e: err('FORBIDDEN', 403) };
  return { t };
}
function bodyOf(v) { const s = typeof v === 'string' ? v.trim() : ''; return (s.length >= 1 && s.length <= 200) ? s : null; }
async function taskSave(c) {
  const b = c.body, who = c.who, now = Date.now();
  const req = reqOf(b); if (!req) return err('BAD_REQUEST', 400, 'REQ');
  if (await hubFlag(c.env, 'hubMoved')) return MOVED();
  if (b.taskId) {
    //   直せるのは本文と期間の終わりだけ（期待の rev が必須）。宛先・くり返し・会員・始まりは変えない
    const L = await loadWritableTask(c.env, who, b.taskId); if (L.e) return L.e;
    const text = b.body == null ? L.t.body : bodyOf(b.body); if (!text) return err('BAD_REQUEST', 400, 'BODY');
    let vto = L.t.valid_to;
    if (b.validTo !== undefined) { vto = b.validTo === null ? null : String(b.validTo); if (vto != null && (!isRealYmd(vto) || vto < L.t.valid_from)) return err('BAD_REQUEST', 400, 'VALID_TO'); }
    if (!Number.isSafeInteger(b.rev)) return err('BAD_REQUEST', 400, 'REV');
    const r = await c.env.DB.prepare(`UPDATE shared_tasks SET body = ?, valid_to = ?, rev = rev + 1, updated_at = ? WHERE task_id = ? AND rev = ? AND deleted_at IS NULL AND ${NOT_MOVED}`)
      .bind(text, vto, now, L.t.task_id, b.rev).run();
    if (!r.meta || !r.meta.changes) return (await hubFlag(c.env, 'hubMoved')) ? MOVED() : err('CONFLICT', 409);
    return { ok: true };
  }
  for (const k of ['audience', 'recurrence']) if (b[k] != null && b[k] !== { audience: 'trainer', recurrence: 'monthly' }[k]) return err('BAD_REQUEST', 400, 'TASK_KIND');   // ★今回は trainer・monthly だけ
  const text = bodyOf(b.body); if (!text) return err('BAD_REQUEST', 400, 'BODY');
  const prev = await c.env.DB.prepare('SELECT task_id FROM shared_tasks WHERE author_id = ? AND req_id = ?').bind(byIdOf(who), req).first();
  if (prev) return { taskId: prev.task_id, replay: true };   // ★再送で同じタスクを2つ作らない
  const cid = String(b.customerId || ''), mk = String(b.monthKey || '');
  if (!isMonthKey(mk) || !['month', 'every'].includes(b.scope)) return err('BAD_REQUEST', 400);
  if (!(await canSeeCustomer(c.env, who, cid))) return err('FORBIDDEN', 403);
  const ex = await c.env.DB.prepare('SELECT 1 AS x FROM customers WHERE customer_id = ?').bind(cid).first();
  if (!ex) return err('NOT_FOUND', 404);
  //   ［今月だけ］＝その月の1日〜末日／［毎月］＝作った月（JST）の1日〜終わりなし
  const from = b.scope === 'month' ? monthFirst(mk) : monthFirst(monthKeyJst(now));
  const to = b.scope === 'month' ? monthLast(mk) : null;
  const id = newId();
  const ins = await c.env.DB.prepare(`INSERT INTO shared_tasks (task_id, customer_id, audience, recurrence, author_role, author_id, body, valid_from, valid_to, rev, created_at, updated_at, req_id)
      SELECT ?, ?, 'trainer', 'monthly', 'owner', ?, ?, ?, ?, 1, ?, ?, ? WHERE ${NOT_MOVED}`).bind(id, cid, byIdOf(who), text, from, to, now, now, req).run();
  if (!ins.meta || !ins.meta.changes) return MOVED();
  return { taskId: id };
}
async function taskDelete(c) {
  if (!reqOf(c.body)) return err('BAD_REQUEST', 400, 'REQ');
  if (await hubFlag(c.env, 'hubMoved')) return MOVED();
  const L = await loadWritableTask(c.env, c.who, c.body.taskId); if (L.e) return L.e;
  if (!Number.isSafeInteger(c.body.rev)) return err('BAD_REQUEST', 400, 'REV');
  const now = Date.now();
  const r = await c.env.DB.prepare(`UPDATE shared_tasks SET deleted_at = ?, rev = rev + 1, updated_at = ? WHERE task_id = ? AND rev = ? AND deleted_at IS NULL AND ${NOT_MOVED}`)
    .bind(now, now, L.t.task_id, c.body.rev).run();
  if (!r.meta || !r.meta.changes) return (await hubFlag(c.env, 'hubMoved')) ? MOVED() : err('CONFLICT', 409);
  return { ok: true };
}
async function taskDone(c) {
  const b = c.body, who = c.who, now = Date.now();
  const req = reqOf(b); if (!req) return err('BAD_REQUEST', 400, 'REQ');
  const dup = await c.env.DB.prepare('SELECT id FROM shared_task_marks WHERE by_id = ? AND req_id = ?').bind(byIdOf(who), req).first();
  if (dup) return { markId: dup.id, replay: true };
  if (b.done !== true && b.done !== false) return err('BAD_REQUEST', 400, 'DONE');
  if (await hubFlag(c.env, 'hubMoved')) return MOVED();
  const L = await loadWritableTask(c.env, who, b.taskId); if (L.e) return L.e;
  //   回はいつも JST の当月（トレーナーの画面は今月のやることだけ）
  const occ = monthKeyJst(now);
  if (!activeInMonth(L.t, occ)) return err('CONFLICT', 409, 'OUT_OF_PERIOD');
  const ms = await c.env.DB.prepare('SELECT id, action, target_mark_id, at FROM shared_task_marks WHERE task_id = ? AND occ_key = ? ORDER BY at, id').bind(L.t.task_id, occ).all();
  const undone = new Set((ms.results || []).filter((x) => x.action === 'undo').map((x) => x.target_mark_id));
  const live = (ms.results || []).filter((x) => x.action === 'done' && !undone.has(x.id));
  const role = who.role === 'owner' ? 'owner' : 'trainer';
  if (b.done === true) {
    if (live.length) return err('CONFLICT', 409, 'ALREADY_DONE');   // ★1つの回に生きた done は最大1つ
    const id = newId();
    //   ★同時に来ても2つ目が入らないよう、確かめと書き込みを1つの文で（task が生きていて期間の中・生きた done が無いときだけ入る）
    const r = await c.env.DB.prepare(`INSERT INTO shared_task_marks (id, task_id, occ_key, action, by_role, by_id, at, req_id)
        SELECT ?, ?, ?, 'done', ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM shared_tasks t WHERE t.task_id = ? AND t.deleted_at IS NULL AND t.audience = 'trainer' AND t.recurrence = 'monthly'
                         AND t.valid_from <= ? AND (t.valid_to IS NULL OR t.valid_to >= ?))
           AND NOT EXISTS (SELECT 1 FROM shared_task_marks d WHERE d.task_id = ? AND d.occ_key = ? AND d.action = 'done'
                             AND NOT EXISTS (SELECT 1 FROM shared_task_marks u WHERE u.action = 'undo' AND u.target_mark_id = d.id))
           AND ${NOT_MOVED}`)
      .bind(id, L.t.task_id, occ, role, byIdOf(who), now, req, L.t.task_id, monthLast(occ), monthFirst(occ), L.t.task_id, occ).run();
    if (!r.meta || !r.meta.changes) return (await hubFlag(c.env, 'hubMoved')) ? MOVED() : err('CONFLICT', 409, 'ALREADY_DONE');
    return { markId: id };
  }
  if (!live.length) return err('CONFLICT', 409, 'NOT_DONE');
  try {
    const r = await c.env.DB.prepare(`INSERT INTO shared_task_marks (id, task_id, occ_key, action, target_mark_id, by_role, by_id, at, req_id)
        SELECT ?, ?, ?, 'undo', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM shared_tasks t WHERE t.task_id = ? AND t.deleted_at IS NULL AND t.audience = 'trainer') AND ${NOT_MOVED}`)
      .bind(newId(), L.t.task_id, occ, live[live.length - 1].id, role, byIdOf(who), now, req, L.t.task_id).run();
    if (!r.meta || !r.meta.changes) return (await hubFlag(c.env, 'hubMoved')) ? MOVED() : err('NOT_FOUND', 404);
  } catch (e) { if (/UNIQUE/i.test(String(e && e.message))) return err('CONFLICT', 409, 'ALREADY_UNDONE'); throw e; }
  return { ok: true };
}

export const PAY_HANDLERS = {
  p_ownerList: ownerList, p_markOwner: markOwner, p_undo: undoOwner, p_resolve: resolveOrphan,
  p_taskSave: taskSave, p_taskDelete: taskDelete,
  p_popup: popup, p_flags: flags, p_markStore: markStore, p_undoOwn: undoOwn, p_taskDone: taskDone,
};
//   トレーナー向け（PAY_TRAINER が 'on' でなければオーナー以外は 503）
export const PAY_TRAINER_ACTIONS = new Set(['p_popup', 'p_flags', 'p_markStore', 'p_undoOwn', 'p_taskDone']);
export function isPayWrite(action) { return /^p_(mark|undo|resolve|taskSave|taskDelete|taskDone)/.test(String(action || '')); }

// ================================================================ GAS からの窓口（合言葉 X-Ingest-Secret）
function jres(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
async function gasBody(request, env) {
  if (!env.SHARED_SECRET) return { res: jres({ success: false, code: 'SECRET_NOT_SET' }, 503) };
  if (!safeEqual(request.headers.get('X-Ingest-Secret') || '', env.SHARED_SECRET)) return { res: jres({ success: false, code: 'FORBIDDEN' }, 403) };
  try { const b = await request.json(); if (!b || typeof b !== 'object') throw 0; return { body: b }; }
  catch (_) { return { res: jres({ success: false, code: 'BAD_JSON' }, 400) }; }
}

/**
 * POST /pay/snapshot：いまのシートにある契約行（回ごとに丸ごと切り替える・設計75 §3-3）
 *   { batchId, expect?: {m, r, x}（最初のかたまり）, rows: [{t:'m',c,n}|{t:'r',c,k}|{t:'x',mk,tot,un}], final }
 *   ★final で期待の件数とすべて一致したときだけ、1つの batch で sync_state.paySnapshot を押す
 */
export async function handlePaySnapshot(request, env) {
  const g = await gasBody(request, env); if (g.res) return g.res;
  const b = g.body;
  const batchId = Number(b.batchId);
  if (!Number.isSafeInteger(batchId) || batchId <= 0) return jres({ success: false, code: 'NO_BATCH_ID' }, 400);
  const fp = (typeof b.fp === 'string' && /^[0-9a-f]{64}$/.test(b.fp)) ? b.fp : null;
  const sts = [];
  if (b.expect) {
    const e = b.expect;
    if (![e.m, e.r, e.x].every((v) => Number.isSafeInteger(v) && v >= 0)) return jres({ success: false, code: 'BAD_EXPECT' }, 400);
    //   ★設計75 §16：中身（指紋）が今のデータの回と同じなら、行を入れず印だけ進める（D1 の書き込み1行）
    if (fp) { const ru = await tryReuse(env, batchId, fp, e); if (ru) return ru; }
    sts.push(env.DB.prepare('INSERT OR IGNORE INTO pay_snapshot_batches (batch_id, exp_m, exp_r, exp_x, created_at, fp) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(batchId, e.m, e.r, e.x, Date.now(), fp));
  }
  for (const r of (Array.isArray(b.rows) ? b.rows : [])) {
    if (r.t === 'm' && r.c && Number.isSafeInteger(r.n) && r.n >= 0) sts.push(env.DB.prepare('INSERT OR IGNORE INTO pay_snapshot_members (batch_id, customer_id, row_count) VALUES (?, ?, ?)').bind(batchId, String(r.c), r.n));
    else if (r.t === 'r' && r.c && r.k) sts.push(env.DB.prepare('INSERT OR IGNORE INTO pay_snapshot_rows (batch_id, customer_id, row_key) VALUES (?, ?, ?)').bind(batchId, String(r.c), String(r.k)));
    else if (r.t === 'x' && isMonthKey(r.mk) && Number.isSafeInteger(r.tot) && Number.isSafeInteger(r.un)) sts.push(env.DB.prepare('INSERT OR IGNORE INTO pay_snapshot_meta (batch_id, month_key, total_rows, unlinked_rows) VALUES (?, ?, ?, ?)').bind(batchId, r.mk, r.tot, r.un));
    else return jres({ success: false, code: 'BAD_ROW' }, 400);
  }
  if (sts.length) await env.DB.batch(sts);
  if (b.final !== true) return jres({ success: true, final: false });

  const ex = await env.DB.prepare('SELECT exp_m, exp_r, exp_x FROM pay_snapshot_batches WHERE batch_id = ?').bind(batchId).first();
  const got = await countBatch(env, batchId);
  const [cur, curData] = await Promise.all([
    env.DB.prepare(`SELECT synced_at FROM sync_state WHERE key = 'paySnapshot'`).first(),
    env.DB.prepare(`SELECT synced_at FROM sync_state WHERE key = '${PAY_DATA_KEY}'`).first(),
  ]);
  if (!ex || got.m !== ex.exp_m || got.r !== ex.exp_r || got.x !== ex.exp_x) {
    return jres({ success: false, code: 'INCOMPLETE', got, expect: ex ? { m: ex.exp_m, r: ex.exp_r, x: ex.exp_x } : null }, 409);
  }
  const curId = cur ? Number(cur.synced_at) : 0;
  if (batchId <= curId) return jres({ success: true, ignored: 'OLDER_BATCH' });   // ★古い回の final が遅れて届いても切り替えない
  //   ★押すのと古い回の掃除を1つの batch で（今の回と1つ前のデータの回だけ残す）
  //   ★設計75 §16・関門①：印もデータの回も「今より新しいときだけ」進める（同時に走った古い回の final が巻き戻さない）。
  //     掃除は「この回がデータの回になったとき」だけ（負けた回は何も消さない）。keep は読んだ時点のデータの回（無ければ印の回）
  const keep = (curData && Number(curData.synced_at) > 0) ? Number(curData.synced_at) : (curId || batchId);
  const won = `EXISTS (SELECT 1 FROM sync_state WHERE key = '${PAY_DATA_KEY}' AND synced_at = ?)`;
  const rs = await env.DB.batch([
    env.DB.prepare(`INSERT INTO sync_state (key, synced_at, rows, ok, message) VALUES ('paySnapshot', ?, ?, 1, NULL)
      ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at, rows = excluded.rows, ok = 1, message = NULL
      WHERE excluded.synced_at > sync_state.synced_at`).bind(batchId, got.r),
    //   ★データの回は「この回が印も取ったとき」だけ進める（関門②：印だけの新しい回に負けた古い回の中身をデータの回にしない）
    env.DB.prepare(`INSERT INTO sync_state (key, synced_at, rows, ok, message)
      SELECT '${PAY_DATA_KEY}', ?, ?, 1, NULL WHERE EXISTS (SELECT 1 FROM sync_state WHERE key = 'paySnapshot' AND synced_at = ?)
      ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at, rows = excluded.rows, ok = 1, message = NULL
      WHERE excluded.synced_at > sync_state.synced_at`).bind(batchId, got.r, batchId),
    env.DB.prepare(`DELETE FROM pay_snapshot_rows WHERE batch_id < ? AND ${won}`).bind(keep, batchId),
    env.DB.prepare(`DELETE FROM pay_snapshot_members WHERE batch_id < ? AND ${won}`).bind(keep, batchId),
    env.DB.prepare(`DELETE FROM pay_snapshot_meta WHERE batch_id < ? AND ${won}`).bind(keep, batchId),
    env.DB.prepare(`DELETE FROM pay_snapshot_batches WHERE batch_id < ? AND ${won}`).bind(keep, batchId),
  ]);
  //   ★実際にデータの回になったときだけ stamped を返す（負けた回を「切り替えた」と数えない・関門②）
  const wonData = Number((rs && rs[1] && rs[1].meta && rs[1].meta.changes) || 0) === 1;
  if (!wonData) return jres({ success: true, ignored: 'LOST_RACE', got });
  return jres({ success: true, final: true, stamped: batchId, got });
}

async function countBatch(env, id) {
  const [m, r, x] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM pay_snapshot_members WHERE batch_id = ?').bind(id).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM pay_snapshot_rows WHERE batch_id = ?').bind(id).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM pay_snapshot_meta WHERE batch_id = ?').bind(id).first(),
  ]);
  return { m: Number(m.n), r: Number(r.n), x: Number(x.n) };
}

/**
 * 設計75 §16：中身が今のデータの回と同じなら、paySnapshot の印だけをこの回へ進める（行は入れない）。
 *   条件（全部）：データの回 D の指紋が同じ・D の期待の件数が今回の期待と同じ・D の行の数が期待どおり揃っている・
 *   この回が今の印より新しい。どれかが違えば null（呼ぶ側が今までどおり行を入れる）
 */
async function tryReuse(env, batchId, fp, e) {
  const syncs = await loadSyncs(env);
  const d = Number.isSafeInteger(syncs[PAY_DATA_KEY]) && syncs[PAY_DATA_KEY] > 0 ? syncs[PAY_DATA_KEY] : syncs.paySnapshot;
  if (!Number.isSafeInteger(d) || d <= 0) return null;
  const cur = Number.isSafeInteger(syncs.paySnapshot) ? syncs.paySnapshot : 0;
  if (batchId <= cur) return null;
  const bx = await env.DB.prepare('SELECT exp_m, exp_r, exp_x, fp FROM pay_snapshot_batches WHERE batch_id = ?').bind(d).first();
  if (!bx || bx.fp !== fp || bx.exp_m !== e.m || bx.exp_r !== e.r || bx.exp_x !== e.x) return null;
  const got = await countBatch(env, d);
  if (got.m !== bx.exp_m || got.r !== bx.exp_r || got.x !== bx.exp_x) return null;
  const res = await env.DB.prepare(`UPDATE sync_state SET synced_at = ?, ok = 1, message = NULL
      WHERE key = 'paySnapshot' AND synced_at < ?
        AND EXISTS (SELECT 1 FROM sync_state WHERE key = '${PAY_DATA_KEY}' AND synced_at = ?)`).bind(batchId, batchId, d).run();
  const changed = Number((res && res.meta && res.meta.changes) || 0);
  if (changed !== 1) return null;   // ★データの回が入れ替わった・誰かが先に進めた → 今までどおり入れる（安全側）
  return jres({ success: true, final: true, reused: true, stamped: batchId, data: d });
}

/**
 * POST /pay/merge：会員の統合（prepare→シート→commit・取り消しは無い＝設計75 §4-3）
 *   prepare {stage, from, to, reqId}：保留を作るだけ（両方の会員の全部の月が check）
 *   commit  {stage, reqId}         ：carry を足して保留を done に（1つの batch）
 */
export async function handlePayMerge(request, env) {
  const g = await gasBody(request, env); if (g.res) return g.res;
  const b = g.body, now = Date.now();
  const reqId = String(b.reqId || '');
  if (!REQ_RE.test(reqId)) return jres({ success: false, code: 'BAD_REQ' }, 400);
  if (b.stage === 'prepare') {
    const from = String(b.from || ''), to = String(b.to || '');
    if (!from || !to || from === to) return jres({ success: false, code: 'BAD_REQUEST' }, 400);
    const ex = await env.DB.prepare('SELECT req_id, to_id, state FROM pay_merge_holds WHERE from_id = ?').bind(from).first();
    if (ex) {
      if (ex.req_id === reqId && ex.to_id === to) return jres({ success: true, state: ex.state, replay: true });
      return jres({ success: false, code: 'CONFLICT', detail: ex.to_id === to ? 'OTHER_REQ' : 'OTHER_TO' }, 409);
    }
    await env.DB.prepare(`INSERT INTO pay_merge_holds (req_id, from_id, to_id, state, at) VALUES (?, ?, ?, 'pending', ?)`).bind(reqId, from, to, now).run();
    return jres({ success: true, state: 'pending' });
  }
  if (b.stage === 'commit') {
    const h = await env.DB.prepare('SELECT * FROM pay_merge_holds WHERE req_id = ?').bind(reqId).first();
    if (!h) return jres({ success: false, code: 'NOT_FOUND' }, 404);
    if (h.state === 'done') return jres({ success: true, state: 'done', replay: true });
    //   carry を足す対象＝還元の結果で決める（設計75 §4-3）：寄せた側に今効いている記録（受け取った carry を含む）＋寄せた側に出ている解けていない孤児。
    //   ★解かれた記録・同じ行で後の記録に負けた記録・制御の記録（undo・dismiss）は対象にしない。1つの記録は1回だけ
    const ms = await env.DB.prepare('SELECT DISTINCT month_key FROM pay_marks WHERE customer_id = ? OR target_customer_id = ?').bind(h.from_id, h.from_id).all();
    const rows = [], seenIds = new Set();
    let i = 0;
    for (const { month_key: mk } of (ms.results || [])) {
      const M = await computeMonth(env, mk, now, { skipCoverage: true });
      const R = reduceMarks(M.marks);
      const picks = [];
      for (const m of (M.decided.effective || [])) {
        const c = R.claimOf(m);
        if (c && c.cid === h.from_id) picks.push(m);
      }
      for (const o of M.decided.orphans) if (o.cid === h.from_id) picks.push(o.mark);
      for (const m of picks) {
        if (seenIds.has(m.id)) continue;
        seenIds.add(m.id);
        const cl = R.claimOf(m);
        rows.push({ id: newId(), customer_id: h.from_id, month_key: mk, line_key: cl ? cl.lineKey : null, action: 'carry', amount: cl ? cl.amount : null,
          target_mark_id: m.id, target_customer_id: h.to_id, by_role: 'auto', by_id: 'merge', at: now, req_id: reqId + '#' + (i++) });
      }
    }
    const upd = env.DB.prepare(`UPDATE pay_merge_holds SET state = 'done', done_at = ? WHERE req_id = ? AND state = 'pending'`).bind(now, reqId);
    await insertMarks(env, rows, [upd]);
    return jres({ success: true, state: 'done', carried: rows.length });
  }
  return jres({ success: false, code: 'BAD_STAGE' }, 400);
}
