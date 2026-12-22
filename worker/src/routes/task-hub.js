// 設計113 タスク連携（トレーナー⇄オーナー）段階1 — 窓口（t_*）・見回り・状態の口・W0 の数え
//
//   ★t_ はトレーナーとオーナーだけ（perms.js）。customer・guest には何も載せない（I-HUB1）
//   ★入口（index.js）で：hubMode（closed・importing は 503）・書き込みの Origin とトークンの新しさ・役割の写しの鮮度・範囲（I-HUB12）
//   ★状態を変える書き込みは transition() の1つだけ（events＋occ＋通知を1つの batch・last_event_id で競合を断る・I-HUB2）
//   ★応答の本文は taskBody・コメントは taskNote（REDACT の customer・guest でも落ちる二重の守り）
//   ★ログ・エラーに本文・名前を出さない
import { canSeeCustomer } from '../perms.js';
import { readCalendar } from '../lib/calread.js';
import { CAL_ROLE, EV_KIND } from '../lib/calclass.js';
import { ruleVersionOf, flag1fOf } from './slots.js';
import {
  hubLimits, hubMode, readMarks, inScope, switchWantsOpen, isClosed, CLOSED_SQL, ymdJst, hourJst, isRealYmd, addDays, jstMs,
  effDue, notBefore, bundles, horizonOf, occsBetween, nameInBody, itemsFor, hubText, lineMessages, checkOp, OPS, LIFF_TASK_URL, domDate, nextMonth,
} from '../lib/task-hub.js';

const err = (code, status, detail) => ({ _error: code, _status: status, detail });
const REQ_RE = /^[A-Za-z0-9_-]{8,64}$/;
function newId() { return crypto.randomUUID().replace(/-/g, ''); }
function reqOf(b) { const r = String((b && b.clientReqId) || ''); return REQ_RE.test(r) ? r : null; }
function textOf(v, max = 200) { const s = typeof v === 'string' ? v.trim() : ''; return s.length >= 1 && Array.from(s).length <= max ? s : null; }
const PUSH_URL = 'https://api.line.me/v2/bot/message/push';
export const _hubDeps = { fetch: (...a) => fetch(...a), now: () => Date.now() };

// ================================================================ 共通の読み
async function trainersMap(env) {
  const r = await env.DB.prepare('SELECT trainer_id, name, role, active FROM trainers').all();
  const m = new Map();
  for (const t of (r.results || [])) m.set(String(t.trainer_id), { id: String(t.trainer_id), name: String(t.name || ''), role: t.role === 'owner' ? 'owner' : 'trainer', active: Number(t.active) === 1 });
  return m;
}
/** 在籍のトレーナー（role trainer）。オーナーは「トレーナー全員」に入れない。
 *  ★範囲（TASK_HUB の owner・pilot）で絞らない（2026-12-22 決定・設計113 §13 直し1）：範囲の外の人宛ての依頼・回も作って残す。
 *    その人への LINE は sendOne が skipped(scope) にし、範囲が広がったとき（pilot・on）に本人の画面に出る */
function activeTrainers(tm) {
  return [...tm.values()].filter((t) => t.active && t.role === 'trainer');
}
/** 依頼を作る・担当替えの宛先の候補（在籍の全員・表示名だけ）。範囲で絞らない（同上） */
function peopleOf(tm) {
  return [...tm.values()].filter((t) => t.active).map((t) => ({ trainerId: t.id, name: t.name, owner: t.role === 'owner' }));
}
const OCC_COLS = `o.occ_id, o.task_id, o.occ_key, o.slot, o.assignee_id, o.customer_id, o.needs_confirm, o.due_base, o.due_eff, o.due_basis, o.state, o.prev_state,
  o.snooze_until, o.snooze_count, o.return_count, o.merged_into, o.gap_n, o.last_event_id, o.rev, o.created_at, o.closed_at,
  t.requester_id, t.requester_role, t.assignee_kind, t.body, t.recurrence, t.rec_dow, t.rec_dom, t.ended_at`;
async function loadOcc(env, occId) {
  return env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE o.occ_id = ?`).bind(String(occId || '')).first();
}
/** 回を見てよいか（I-HUB10）。会員の名前を出してよいかは canSeeCustomer（別の問い） */
async function canSeeTask(env, who, o, mode, cache) {
  if (who.role === 'owner') return true;
  const me = String(who.trainerId || '');
  if (String(o.assignee_id || '') === me || String(o.requester_id || '') === me) return true;
  if (o.assignee_kind === 'any' && o.assignee_id == null && inScope(env, mode, 'trainer', me)) return true;
  if (o.customer_id) return canSeeName(env, who, o.customer_id, cache);
  return false;
}
async function canSeeName(env, who, cid, cache) {
  if (!cid) return false;
  if (cache && cache.has(cid)) return cache.get(cid);
  const v = await canSeeCustomer(env, who, cid);
  if (cache) cache.set(cid, v);
  return v;
}
async function bundleN(env, o) {
  if (!(o.recurrence === 'daily' || o.recurrence === 'weekly')) return 1;
  const r = await env.DB.prepare(`WITH RECURSIVE m(id, g) AS (SELECT occ_id, gap_n FROM hub_occ WHERE merged_into = ?
      UNION ALL SELECT x.occ_id, x.gap_n FROM hub_occ x JOIN m ON x.merged_into = m.id) SELECT COUNT(*) AS n, COALESCE(SUM(g), 0) AS g FROM m`).bind(o.occ_id).first();
  return 1 + Number((r && r.n) || 0) + Number((r && r.g) || 0) + Number(o.gap_n || 0);
}
/** 応答の1件（DB の行をそのまま返さない） */
async function view(env, who, o, tm, nameCache, custNames, today) {
  const due = effDue(o);
  const showName = o.customer_id ? await canSeeName(env, who, o.customer_id, nameCache) : false;
  const v = {
    occId: o.occ_id, taskId: o.task_id, rev: Number(o.rev), state: o.state, taskBody: o.body, due, dueBase: o.due_base,
    holiday: o.due_basis === 'holiday', money: Number(o.needs_confirm) === 1, overdue: !isClosed(o) && ['open', 'doing'].includes(o.state) && due < today,
    snoozeUntil: o.snooze_until || null, snoozeCount: Number(o.snooze_count || 0), returnCount: Number(o.return_count || 0),
    recurrence: o.recurrence, recDow: o.rec_dow, recDom: o.rec_dom, kind: o.assignee_kind,
    assigneeId: o.assignee_id || null, assigneeName: o.assignee_id && tm.get(String(o.assignee_id)) ? tm.get(String(o.assignee_id)).name : null,
    assigneeActive: !!(o.assignee_id && tm.get(String(o.assignee_id)) && tm.get(String(o.assignee_id)).active),
    requesterId: o.requester_id, requesterName: tm.get(String(o.requester_id)) ? tm.get(String(o.requester_id)).name : null,
    customerId: o.customer_id || null, closed: isClosed(o), createdAt: Number(o.created_at), closedAt: o.closed_at ? Number(o.closed_at) : null,
    n: await bundleN(env, o),
  };
  if (showName && custNames && custNames.has(o.customer_id)) v.customerName = custNames.get(o.customer_id);
  return v;
}
async function customerNames(env, ids) {
  const m = new Map();
  for (const id of new Set(ids.filter(Boolean))) {
    const r = await env.DB.prepare('SELECT name FROM customers WHERE customer_id = ?').bind(id).first();
    if (r) m.set(id, String(r.name || ''));
  }
  return m;
}
async function modeOf(env) { const m = await readMarks(env); return hubMode(env, m.moved, m.importDone); }
function unassigned(o, tm) {
  if (o.assignee_kind === 'any' && o.assignee_id == null) return false;
  if (o.assignee_id == null) return true;
  const t = tm.get(String(o.assignee_id));
  return !t || !t.active;
}

// ================================================================ 状態を変える書き込み（I-HUB2・§3-3）
/**
 * o：今の回（loadOcc の行）・patch：hub_occ に書く列・ev：{ kind, reason, snooze_until, new_assignee, new_due, by_role, by_id, req }
 * extra：[{ sql, args }]（UPDATE の後・通知より前）・notifs：[{ to, kind }]
 * 返す：{ ok:true, eventId, notifyIds } ／ { stale:true } ／ { replay:true, eventId }
 */
const PATCH_COLS = ['state', 'prev_state', 'snooze_until', 'snooze_count', 'return_count', 'assignee_id', 'due_base', 'due_eff', 'due_basis', 'closed_at', 'merged_into'];
export async function transition(env, o, patch, ev, extra = [], notifs = [], mode = 'on', now = Date.now()) {
  const evId = newId();
  const to = patch.state || o.state;
  const sets = []; const vals = [];
  for (const k of PATCH_COLS) if (Object.prototype.hasOwnProperty.call(patch, k)) { sets.push(`${k} = ?`); vals.push(patch[k]); }
  const stmts = [
    env.DB.prepare(`INSERT INTO hub_events (id, occ_id, task_id, kind, from_state, to_state, by_role, by_id, reason, snooze_until, new_assignee, new_due, at, req_id)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM hub_occ WHERE occ_id = ? AND rev = ? AND state = ?)`)
      .bind(evId, o.occ_id, o.task_id, ev.kind, o.state, to, ev.by_role, ev.by_id, ev.reason || null, ev.snooze_until || null, ev.new_assignee || null, ev.new_due || null, now, ev.req,
        o.occ_id, Number(o.rev), o.state),
    env.DB.prepare(`UPDATE hub_occ SET ${sets.length ? sets.join(', ') + ', ' : ''}rev = rev + 1, last_event_id = ? WHERE occ_id = ? AND rev = ? AND state = ?`)
      .bind(...vals, evId, o.occ_id, Number(o.rev), o.state),
  ];
  //   ★関門② 重1：後に続く文（他の宛先の消し込み・通知）は全部「この遷移が状態を変えたとき」だけ効く（last_event_id が自分の event）。
  //     先頭の履歴の INSERT も同じ条件（rev と state が一致するときだけ）＝競合で UPDATE が0行なら、履歴・消し込み・通知のどれも残らない
  const mine = ` AND (SELECT last_event_id FROM hub_occ WHERE occ_id = ?) = ?`;
  for (const x of extra) stmts.push(env.DB.prepare(x.sql + mine).bind(...x.args, o.occ_id, evId));
  const ids = [];
  for (const n of notifs) {
    const id = newId(); ids.push(id);
    const held = mode === 'hold';
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO hub_notify (id, to_id, kind, ref, event_id, not_before, state, reason, tries, retry_key, retry_deadline, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ? WHERE (SELECT last_event_id FROM hub_occ WHERE occ_id = ?) = ?`)
      .bind(id, n.to, n.kind, o.occ_id, evId, notBefore(now), held ? 'skipped' : 'pending', held ? 'mode' : null, crypto.randomUUID(), notBefore(now) + hubLimits(env).RETRY_WINDOW_MS, now, o.occ_id, evId));   // 期限は送ってよい時刻から数える（夜に作った通知が 7:00 前に切れない）
  }
  let res;
  try { res = await env.DB.batch(stmts); }
  catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) {
      const p = await env.DB.prepare('SELECT id FROM hub_events WHERE by_id = ? AND req_id = ?').bind(ev.by_id, ev.req).first();
      if (p) return { replay: true, eventId: p.id };
      return { stale: true };
    }
    throw e;
  }
  const ev1 = Number((res[0] && res[0].meta && res[0].meta.changes) || 0);
  const ch = Number((res[1] && res[1].meta && res[1].meta.changes) || 0);
  if (ch !== 1 || ev1 !== 1) return { stale: true };
  return { ok: true, eventId: evId, notifyIds: ids };
}
function skipOthersSql(occId, keepTo) {
  return keepTo
    ? { sql: `UPDATE hub_notify SET state = 'skipped', reason = 'changed' WHERE ref = ? AND state = 'pending' AND kind IN ('new', 'returned') AND to_id <> ?`, args: [occId, keepTo] }
    : { sql: `UPDATE hub_notify SET state = 'skipped', reason = 'changed' WHERE ref = ? AND state = 'pending' AND kind IN ('new', 'returned')`, args: [occId] };
}
function later(c, env, ids) {
  if (!ids || !ids.length || !c.ctx || typeof c.ctx.waitUntil !== 'function') return;
  c.ctx.waitUntil((async () => { for (const id of ids) { try { await sendOne(env, id, _hubDeps.now()); } catch (_) { console.error('t_notify', 'SEND_ERROR'); } } })());
}

// ================================================================ 窓口：読む
async function home(c) {
  const env = c.env, who = c.who, now = Date.now(), today = ymdJst(now), mode = await modeOf(env);
  const me = String(who.trainerId || '');
  const tm = await trainersMap(env);
  const r = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id
      WHERE NOT ${CLOSED_SQL('o')} AND (o.assignee_id = ? OR t.requester_id = ? OR (t.assignee_kind = 'any' AND o.assignee_id IS NULL)) ORDER BY o.due_base, o.created_at LIMIT 300`).bind(me, me).all();
  const cache = new Map(); const rows = [];
  for (const o of (r.results || [])) if (await canSeeTask(env, who, o, mode, cache)) rows.push(o);
  const names = await customerNames(env, rows.map((o) => o.customer_id));
  const items = [];
  for (const o of rows) {
    const mine = String(o.assignee_id || '') === me || (o.assignee_kind === 'any' && o.assignee_id == null);
    const due = effDue(o);
    let section = null;
    if (mine && ['open', 'doing'].includes(o.state) && due < today) section = 'overdue';
    else if (mine && ['open', 'doing'].includes(o.state) && due === today) section = 'today';
    else if (mine && o.state === 'open' && Number(o.return_count) > 0) section = 'returned';
    else if (mine && o.state === 'open' && now - Number(o.created_at) <= 86400000) section = 'new';
    else if (String(o.requester_id) === me && o.state === 'done' && Number(o.needs_confirm) === 1) section = 'waiting';
    if (!section) continue;
    items.push({ section, ...(await view(env, who, o, tm, cache, names, today)) });
  }
  //   依頼を作る画面の宛先（在籍の全員・表示名だけ・範囲で絞らない）
  const people = peopleOf(tm);
  return { today, me, items, people };
}
async function flags(c) {
  const env = c.env, who = c.who, now = Date.now(), today = ymdJst(now), mode = await modeOf(env);
  const r = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE o.customer_id IS NOT NULL AND NOT ${CLOSED_SQL('o')}`).all();
  const counts = {}, overdue = {}; const cache = new Map();
  for (const o of (r.results || [])) {
    if (!(await canSeeName(env, who, o.customer_id, cache))) continue;   // ★一覧の印は会員を見られる人にだけ（名前と並ぶため）
    if (!(await canSeeTask(env, who, o, mode, cache))) continue;
    counts[o.customer_id] = (counts[o.customer_id] || 0) + 1;
    if (['open', 'doing'].includes(o.state) && effDue(o) < today) overdue[o.customer_id] = true;
  }
  return { counts, overdue };   // ★数と印だけ（本文なし）
}
async function member(c) {
  const env = c.env, who = c.who, now = Date.now(), today = ymdJst(now), mode = await modeOf(env);
  const cid = String(c.body.customerId || '');
  if (!(await canSeeCustomer(env, who, cid))) return err('FORBIDDEN', 403);
  const tm = await trainersMap(env); const cache = new Map([[cid, true]]); const names = await customerNames(env, [cid]);
  const open = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE o.customer_id = ? AND NOT ${CLOSED_SQL('o')} ORDER BY o.due_base`).bind(cid).all();
  const before = Number.isSafeInteger(c.body.before) ? c.body.before : now + 1;
  const since = now - hubLimits(env).HISTORY_DAYS * 86400000;
  const more = c.body.more === true;
  const hist = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id
      WHERE o.customer_id = ? AND ${CLOSED_SQL('o')} AND o.state <> 'merged' AND o.closed_at < ? ${more ? '' : 'AND o.closed_at >= ?'} ORDER BY o.closed_at DESC LIMIT 30`)
    .bind(...(more ? [cid, before] : [cid, before, since])).all();
  const out = { tasks: [], history: [] };
  for (const o of (open.results || [])) if (await canSeeTask(env, who, o, mode, cache)) out.tasks.push(await view(env, who, o, tm, cache, names, today));
  for (const o of (hist.results || [])) if (await canSeeTask(env, who, o, mode, cache)) out.history.push(await view(env, who, o, tm, cache, names, today));
  return out;
}
async function list(c) {
  const env = c.env, who = c.who, now = Date.now(), today = ymdJst(now), mode = await modeOf(env);
  const me = String(who.trainerId || '');
  const v = ['mine', 'requested', 'all'].includes(c.body.view) ? c.body.view : 'mine';
  if (v === 'all' && who.role !== 'owner') return err('FORBIDDEN', 403);
  const tm = await trainersMap(env);
  let q = `SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE NOT ${CLOSED_SQL('o')}`; const args = [];
  if (v === 'mine') { q += ` AND (o.assignee_id = ? OR (t.assignee_kind = 'any' AND o.assignee_id IS NULL))`; args.push(me); }
  if (v === 'requested') { q += ' AND t.requester_id = ?'; args.push(me); }
  const r = await env.DB.prepare(q + ' ORDER BY o.due_base, o.created_at LIMIT 500').bind(...args).all();
  const cache = new Map(); const rows = [];
  for (const o of (r.results || [])) if (await canSeeTask(env, who, o, mode, cache)) rows.push(o);
  const names = await customerNames(env, rows.map((o) => o.customer_id));
  const items = [];
  for (const o of rows) items.push({ ...(await view(env, who, o, tm, cache, names, today)), unassigned: unassigned(o, tm), snooze3: Number(o.snooze_count) >= 3 });
  const out = { view: v, today, items };
  if (v === 'all') {
    const rr = await env.DB.prepare(`SELECT trainer_id, state FROM hub_reach WHERE state <> 'ok'`).all();
    out.unreachable = (rr.results || []).filter((x) => tm.get(String(x.trainer_id)) && tm.get(String(x.trainer_id)).active)
      .map((x) => ({ trainerId: x.trainer_id, name: tm.get(String(x.trainer_id)).name, state: x.state }));
  }
  return out;
}
async function getOne(c) {
  const env = c.env, who = c.who, now = Date.now(), today = ymdJst(now), mode = await modeOf(env);
  const o = await loadOcc(env, c.body.occId);
  if (!o) return err('NOT_FOUND', 404);
  const cache = new Map();
  if (!(await canSeeTask(env, who, o, mode, cache))) return err('FORBIDDEN', 403);
  const tm = await trainersMap(env); const names = await customerNames(env, [o.customer_id]);
  const ev = await env.DB.prepare('SELECT id, kind, from_state, to_state, by_role, by_id, reason, snooze_until, new_assignee, new_due, at FROM hub_events WHERE occ_id = ? ORDER BY at DESC, id DESC LIMIT 100').bind(o.occ_id).all();
  const ctx = await opCtx(env, who, o, tm, mode, now);
  const can = OPS.filter((op) => !checkOp(op, o, o, ctx));
  return {
    task: await view(env, who, o, tm, cache, names, today), can,
    events: (ev.results || []).map((e) => ({ kind: e.kind, from: e.from_state, to: e.to_state, byName: e.by_role === 'auto' ? null : (tm.get(String(e.by_id)) || {}).name || null,
      taskNote: e.reason || null, snoozeUntil: e.snooze_until || null, newAssigneeName: e.new_assignee ? (tm.get(String(e.new_assignee)) || {}).name || null : null, newDue: e.new_due || null, at: Number(e.at) })),
    people: who.role === 'owner' || String(o.requester_id) === String(who.trainerId)
      ? peopleOf(tm) : undefined,
  };
}
async function opCtx(env, who, o, tm, mode, now) {
  const req = tm.get(String(o.requester_id)); const asg = o.assignee_id ? tm.get(String(o.assignee_id)) : null;
  let doneAt = null;
  if (o.state === 'done') {
    const d = await env.DB.prepare(`SELECT at FROM hub_events WHERE occ_id = ? AND kind = 'done' ORDER BY at DESC LIMIT 1`).bind(o.occ_id).first();
    doneAt = d ? Number(d.at) : null;
  }
  return { me: String(who.trainerId || ''), role: who.role, inScope: inScope(env, mode, who.role, who.trainerId), requesterInactive: !req || !req.active,
           assigneeInactive: !!o.assignee_id && (!asg || !asg.active), doneAt, now };
}
async function reach(c) {
  const tm = await trainersMap(c.env);
  const r = await c.env.DB.prepare('SELECT trainer_id, state, checked_at FROM hub_reach').all();
  return { people: (r.results || []).filter((x) => tm.get(String(x.trainer_id))).map((x) => ({ trainerId: x.trainer_id, name: tm.get(String(x.trainer_id)).name, state: x.state, checkedAt: Number(x.checked_at) })) };
}

// ================================================================ 窓口：書く（依頼を作る・直す・終える）
async function save(c) {
  const env = c.env, who = c.who, b = c.body || {}, now = Date.now(), today = ymdJst(now), mode = await modeOf(env);
  const req = reqOf(b); if (!req) return err('BAD_REQUEST', 400, 'REQ');
  const me = String(who.trainerId || '');
  if (b.taskId) return saveEdit(c, req, mode, now);
  const prev = await env.DB.prepare('SELECT task_id FROM hub_tasks WHERE requester_id = ? AND req_id = ?').bind(me, req).first();
  if (prev) return { taskId: prev.task_id, replay: true };
  const body = textOf(b.body); if (!body) return err('BAD_REQUEST', 400, 'BODY');
  const kind = ['one', 'any', 'each'].includes(b.assigneeKind) ? b.assigneeKind : null; if (!kind) return err('BAD_REQUEST', 400, 'ASSIGNEE');
  const tm = await trainersMap(env);
  let assigneeId = null;
  if (kind === 'one') {
    assigneeId = String(b.assigneeId || '');
    const a = tm.get(assigneeId);
    if (!a || !a.active) return err('BAD_REQUEST', 400, 'ASSIGNEE');
  }
  const rec = ['once', 'daily', 'weekly', 'monthly'].includes(b.recurrence) ? b.recurrence : null; if (!rec) return err('BAD_REQUEST', 400, 'RECURRENCE');
  const dow = rec === 'weekly' ? Number(b.recDow) : null, dom = rec === 'monthly' ? Number(b.recDom) : null;
  if (rec === 'weekly' && !(Number.isInteger(dow) && dow >= 0 && dow <= 6)) return err('BAD_REQUEST', 400, 'DOW');
  if (rec === 'monthly' && !(Number.isInteger(dom) && dom >= 1 && dom <= 31)) return err('BAD_REQUEST', 400, 'DOM');
  const dueDate = rec === 'once' ? String(b.dueDate || '') : null;
  if (rec === 'once' && (!isRealYmd(dueDate) || dueDate < today)) return err('BAD_REQUEST', 400, 'DUE');
  const validFrom = b.validFrom == null ? today : String(b.validFrom);
  if (!isRealYmd(validFrom) || validFrom < today) return err('BAD_REQUEST', 400, 'VALID_FROM');
  const validTo = b.validTo == null ? null : String(b.validTo);
  if (validTo != null && (!isRealYmd(validTo) || validTo < validFrom)) return err('BAD_REQUEST', 400, 'VALID_TO');
  const money = b.needsConfirm === true ? 1 : 0;
  let cid = null, cname = null;
  if (b.customerId != null && b.customerId !== '') {
    cid = String(b.customerId);
    const cu = await env.DB.prepare('SELECT name FROM customers WHERE customer_id = ?').bind(cid).first();
    if (!cu) return err('NOT_FOUND', 404, 'CUSTOMER');
    if (!(await canSeeCustomer(env, who, cid))) return err('FORBIDDEN', 403);
    if (kind === 'one' && tm.get(assigneeId).role !== 'owner' && !(await canSeeCustomer(env, { role: 'trainer', trainerId: assigneeId }, cid))) return err('BAD_REQUEST', 400, 'ASSIGNEE_CANT_SEE');
    cname = String(cu.name || '');
  }
  const t = { task_id: newId(), recurrence: rec, rec_dow: dow, rec_dom: dom, due_date: dueDate, valid_from: validFrom, valid_to: validTo, needs_confirm: money };
  //   最初の回：単発は期日・くり返しは期間の中で今日以後の最初の回
  const first = rec === 'once' ? { key: 'once', due: dueDate } : occsBetween(t, validFrom > today ? validFrom : today, addDays(validFrom > today ? validFrom : today, 400), 1)[0];
  if (!first) return err('BAD_REQUEST', 400, 'NO_OCCURRENCE');
  const slots = kind === 'each' ? activeTrainers(tm).map((x) => ({ slot: x.id, assignee: x.id })) : [{ slot: '-', assignee: kind === 'one' ? assigneeId : null }];
  if (!slots.length) return err('BAD_REQUEST', 400, 'NO_ASSIGNEE');
  const role = who.role === 'owner' ? 'owner' : 'trainer';
  const stmts = [env.DB.prepare(`INSERT INTO hub_tasks (task_id, requester_id, requester_role, assignee_kind, assignee_id, customer_id, body, needs_confirm, recurrence, rec_dow, rec_dom,
      due_date, valid_from, valid_to, gen_through, rev, created_at, updated_at, req_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
    .bind(t.task_id, me, role, kind, assigneeId, cid, body, money, rec, dow, dom, dueDate, validFrom, validTo, first.due, now, now, req)];
  const notifyIds = []; const occIds = []; const held = mode === 'hold';
  //   宛先：one は担当・any は在籍のトレーナー全員（個別に1通ずつ）・each は人ごとの回の担当。自分には送らない
  //   ★範囲の外の人の行も pending で作り、送る瞬間に sendOne が skipped(scope) にする（本文は LINE に出ない・数は状態の口と日次点検に出る）
  const tos = kind === 'any' ? activeTrainers(tm).map((x) => x.id) : null;
  for (const s of slots) {
    const occId = newId(), evId = newId(); occIds.push(occId);
    stmts.push(env.DB.prepare(`INSERT INTO hub_occ (occ_id, task_id, occ_key, slot, assignee_id, customer_id, needs_confirm, due_base, state, last_event_id, rev, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, 1, ?)`).bind(occId, t.task_id, first.key, s.slot, s.assignee, cid, money, first.due, evId, now));
    stmts.push(env.DB.prepare(`INSERT INTO hub_events (id, occ_id, task_id, kind, from_state, to_state, by_role, by_id, at, req_id) VALUES (?, ?, ?, 'create', NULL, 'open', ?, ?, ?, ?)`)
      .bind(evId, occId, t.task_id, role, me, now, req + ':' + occIds.length));
    for (const to of (tos || [s.assignee]).filter((x) => x && x !== me)) {
      const id = newId(); notifyIds.push(id);
      stmts.push(env.DB.prepare(`INSERT INTO hub_notify (id, to_id, kind, ref, event_id, not_before, state, reason, tries, retry_key, retry_deadline, created_at)
          VALUES (?, ?, 'new', ?, ?, ?, ?, ?, 0, ?, ?, ?)`).bind(id, to, occId, evId, notBefore(now), held ? 'skipped' : 'pending', held ? 'mode' : null, crypto.randomUUID(), notBefore(now) + hubLimits(env).RETRY_WINDOW_MS, now));
    }
  }
  if (cid && nameInBody(body, cname)) stmts.push(statStmt(env, today, 'name_in_body', now));
  if (cid) stmts.push(statStmt(env, today, 'with_customer', now));
  try { await env.DB.batch(stmts); }
  catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) {
      const p = await env.DB.prepare('SELECT task_id FROM hub_tasks WHERE requester_id = ? AND req_id = ?').bind(me, req).first();
      if (p) return { taskId: p.task_id, replay: true };
      return err('CONFLICT', 409, 'STALE');
    }
    throw e;
  }
  if (!held) later(c, env, notifyIds);
  return { taskId: t.task_id, occIds };
}
async function saveEdit(c, req, mode, now) {
  const env = c.env, who = c.who, b = c.body;
  const t = await env.DB.prepare('SELECT * FROM hub_tasks WHERE task_id = ?').bind(String(b.taskId)).first();
  if (!t) return err('NOT_FOUND', 404);
  if (!(who.role === 'owner' || String(t.requester_id) === String(who.trainerId))) return err('FORBIDDEN', 403);
  if (t.ended_at != null) return err('CONFLICT', 409, 'ENDED');
  if (!Number.isSafeInteger(b.rev)) return err('BAD_REQUEST', 400, 'REV');
  if (b.end === true) {
    const reason = textOf(b.reason); if (!reason) return err('BAD_REQUEST', 400, 'REASON');
    const r = await env.DB.prepare('UPDATE hub_tasks SET ended_at = ?, ended_by = ?, end_reason = ?, rev = rev + 1, updated_at = ? WHERE task_id = ? AND rev = ? AND ended_at IS NULL')
      .bind(now, String(who.trainerId), reason, now, t.task_id, b.rev).run();
    return r.meta && r.meta.changes ? { ok: true } : err('CONFLICT', 409, 'STALE');
  }
  //   直せるのは本文・期間の終わり・（one の）担当だけ。既にある回は変えない（次に作る回から効く）
  const body = b.body == null ? t.body : textOf(b.body); if (!body) return err('BAD_REQUEST', 400, 'BODY');
  let vto = t.valid_to;
  if (b.validTo !== undefined) { vto = b.validTo === null ? null : String(b.validTo); if (vto != null && (!isRealYmd(vto) || vto < t.valid_from)) return err('BAD_REQUEST', 400, 'VALID_TO'); }
  let asg = t.assignee_id;
  if (b.assigneeId !== undefined) {
    if (t.assignee_kind !== 'one') return err('BAD_REQUEST', 400, 'ASSIGNEE');
    const tm = await trainersMap(env); const a = tm.get(String(b.assigneeId));
    if (!a || !a.active) return err('BAD_REQUEST', 400, 'ASSIGNEE');
    asg = a.id;
  }
  const r = await env.DB.prepare('UPDATE hub_tasks SET body = ?, valid_to = ?, assignee_id = ?, rev = rev + 1, updated_at = ? WHERE task_id = ? AND rev = ? AND ended_at IS NULL')
    .bind(body, vto, asg, now, t.task_id, b.rev).run();
  return r.meta && r.meta.changes ? { ok: true } : err('CONFLICT', 409, 'STALE');
}

// ================================================================ 窓口：書く（回への操作・§5-1）
async function act(c) {
  const env = c.env, who = c.who, b = c.body || {}, now = Date.now(), today = ymdJst(now), mode = await modeOf(env);
  const req = reqOf(b); if (!req) return err('BAD_REQUEST', 400, 'REQ');
  const me = String(who.trainerId || '');
  const dup = await env.DB.prepare('SELECT id FROM hub_events WHERE by_id = ? AND req_id = ?').bind(me, req).first();
  if (dup) return { replay: true, eventId: dup.id };
  const op = String(b.op || ''); if (!OPS.includes(op)) return err('BAD_REQUEST', 400, 'OP');
  const o = await loadOcc(env, b.occId); if (!o) return err('NOT_FOUND', 404);
  if (!(await canSeeTask(env, who, o, mode, new Map()))) return err('FORBIDDEN', 403);
  if (!Number.isSafeInteger(b.rev)) return err('BAD_REQUEST', 400, 'REV');
  if (Number(b.rev) !== Number(o.rev)) return err('CONFLICT', 409, 'STALE');
  const tm = await trainersMap(env);
  const ctx = await opCtx(env, who, o, tm, mode, now);
  const why = checkOp(op, o, o, ctx);
  if (why === 'WHO') return err('FORBIDDEN', 403, 'TASK_WHO');
  if (why) return err('CONFLICT', 409, 'TASK_TRANSITION');
  const role = who.role === 'owner' ? 'owner' : 'trainer';
  const ev = { kind: op, by_role: role, by_id: me, req };
  const patch = {}; const extra = []; const notifs = [];
  const claim = o.assignee_kind === 'any' && o.assignee_id == null && (op === 'doing' || op === 'done');
  if (claim) { patch.assignee_id = me; extra.push(skipOthersSql(o.occ_id, me)); if (op === 'doing') ev.kind = 'claim'; }
  switch (op) {
    case 'doing': patch.state = 'doing'; patch.snooze_until = null; break;
    case 'done':
      patch.state = 'done'; patch.prev_state = o.state === 'snoozed' ? 'open' : o.state; patch.snooze_until = null;
      patch.closed_at = Number(o.needs_confirm) === 1 ? null : now;
      if (String(o.requester_id) !== me) notifs.push({ to: String(o.requester_id), kind: 'done' });
      break;
    case 'undo_done': patch.state = o.prev_state === 'doing' ? 'doing' : 'open'; patch.closed_at = null; break;
    case 'snooze': {
      const until = String(b.until || '');
      if (!isRealYmd(until) || until <= today) return err('BAD_REQUEST', 400, 'UNTIL');
      patch.state = 'snoozed'; patch.snooze_until = until; patch.snooze_count = Number(o.snooze_count || 0) + 1; patch.prev_state = o.state; ev.snooze_until = until;
      break;
    }
    case 'confirm': patch.state = 'confirmed'; patch.closed_at = now; break;
    case 'return': {
      const reason = textOf(b.reason); if (!reason) return err('BAD_REQUEST', 400, 'REASON');
      patch.state = 'open'; patch.closed_at = null; patch.return_count = Number(o.return_count || 0) + 1; ev.reason = reason;
      if (o.assignee_id && String(o.assignee_id) !== me) notifs.push({ to: String(o.assignee_id), kind: 'returned' });
      break;
    }
    case 'withdraw': {
      const reason = textOf(b.reason); if (!reason) return err('BAD_REQUEST', 400, 'REASON');
      patch.state = 'withdrawn'; patch.closed_at = now; patch.snooze_until = null; ev.reason = reason;
      extra.push(skipOthersSql(o.occ_id, null));
      if (o.assignee_id && String(o.assignee_id) !== me) notifs.push({ to: String(o.assignee_id), kind: 'withdrawn' });
      break;
    }
    case 'reassign': {
      const a = tm.get(String(b.assigneeId || ''));
      if (!a || !a.active) return err('BAD_REQUEST', 400, 'ASSIGNEE');
      if (String(a.id) === String(o.assignee_id || '')) return err('BAD_REQUEST', 400, 'SAME');
      if (o.customer_id && a.role !== 'owner' && !(await canSeeCustomer(env, { role: 'trainer', trainerId: a.id }, o.customer_id))) return err('BAD_REQUEST', 400, 'ASSIGNEE_CANT_SEE');
      patch.assignee_id = a.id; ev.new_assignee = a.id;
      extra.push(skipOthersSql(o.occ_id, a.id));
      if (a.id !== me) notifs.push({ to: a.id, kind: 'new' });
      break;
    }
    case 'comment': { const note = textOf(b.note); if (!note) return err('BAD_REQUEST', 400, 'NOTE'); ev.reason = note; break; }
    case 'edit_due': {
      const due = String(b.due || ''); if (!isRealYmd(due)) return err('BAD_REQUEST', 400, 'DUE');
      patch.due_base = due; patch.due_eff = null; patch.due_basis = null; ev.new_due = due; break;
    }
    default: return err('BAD_REQUEST', 400, 'OP');
  }
  const r = await transition(env, o, patch, ev, extra, notifs, mode, now);
  if (r.replay) return { replay: true, eventId: r.eventId };
  if (r.stale) return err('CONFLICT', 409, 'STALE');
  if (mode !== 'hold') later(c, env, r.notifyIds);
  return { ok: true, eventId: r.eventId };
}

export const TASK_HANDLERS = { t_home: home, t_flags: flags, t_member: member, t_list: list, t_get: getOne, t_save: save, t_act: act, t_reach: reach };
export function isTaskWrite(action) { return action === 't_save' || action === 't_act'; }

// ================================================================ 送る（I-HUB7・§6-3）
function monthStartMs(now) { const mk = ymdJst(now).slice(0, 7); return jstMs(mk + '-01', 0); }
async function quotaLeft(env, kind, now) {
  const L = hubLimits(env);
  const r = await env.DB.prepare(`SELECT SUM(CASE WHEN kind = 'morning' THEN 0 ELSE 1 END) AS imm, COUNT(*) AS n FROM hub_notify WHERE state = 'sent' AND sent_at >= ?`).bind(monthStartMs(now)).first();
  const imm = Number((r && r.imm) || 0), all = Number((r && r.n) || 0);
  if (all >= L.LINE_PER_MONTH) return { ok: kind === 'morning:owner', full: true };
  if (kind !== 'morning' && kind !== 'morning:owner' && imm >= Math.floor(L.LINE_PER_MONTH * L.LINE_IMMEDIATE_SHARE)) return { ok: false, full: false };
  return { ok: true };
}
/** 送信権を取る1文（宛先が今もその回の宛先かを同じ文の条件で確かめる・改訂3 重1） */
const CLAIM_SQL = `UPDATE hub_notify SET state = 'sending', sending_at = ?, tries = tries + 1
  WHERE id = ? AND state = 'pending' AND not_before <= ? AND tries < ? AND ? < retry_deadline
    AND ( kind = 'morning'
       OR EXISTS (SELECT 1 FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE o.occ_id = hub_notify.ref AND (
            (hub_notify.kind IN ('new', 'returned') AND NOT ${CLOSED_SQL('o')}
               AND (o.assignee_id = hub_notify.to_id OR (t.assignee_kind = 'any' AND o.assignee_id IS NULL)))
         OR (hub_notify.kind = 'withdrawn' AND o.state = 'withdrawn' AND o.assignee_id = hub_notify.to_id)
         OR (hub_notify.kind = 'done' AND t.requester_id = hub_notify.to_id))))`;
async function fin(env, id, state, reason, http, now) {
  await env.DB.prepare(`UPDATE hub_notify SET state = ?, reason = ?, http = ?, sent_at = ? WHERE id = ?`).bind(state, reason, http, state === 'sent' ? now : null, id).run();
  return state + (reason ? ':' + reason : '');
}
/** 1通を送る。返す：検査のための結果の語 */
export async function sendOne(env, id, now) {
  const L = hubLimits(env);
  const n = await env.DB.prepare('SELECT * FROM hub_notify WHERE id = ?').bind(id).first();
  if (!n || n.state !== 'pending') return 'not_pending';
  const marks = await readMarks(env); const mode = hubMode(env, marks.moved, marks.importDone);
  if (!['owner', 'pilot', 'on'].includes(mode)) return fin(env, id, 'skipped', 'mode', null, now);
  if (now >= Number(n.retry_deadline)) return fin(env, id, 'failed', 'expired', null, now);
  if (Number(n.tries) >= L.TRIES_MAX) return fin(env, id, 'failed', 'tries_out', null, now);
  const tr = await env.DB.prepare('SELECT trainer_id, role, active, line_user_id FROM trainers WHERE trainer_id = ?').bind(n.to_id).first();
  if (!tr || Number(tr.active) !== 1) return fin(env, id, 'skipped', 'inactive', null, now);
  //   ★範囲の外（owner モードのトレーナー・pilot の名簿の外）には送らない＝skipped(scope)。回は残り、範囲が広がれば本人の画面に出る
  if (!inScope(env, mode, tr.role === 'owner' ? 'owner' : 'trainer', tr.trainer_id)) return fin(env, id, 'skipped', 'scope', null, now);
  if (!tr.line_user_id) return fin(env, id, 'skipped', 'no_line_id', null, now);
  const q = await quotaLeft(env, n.kind === 'morning' ? (tr.role === 'owner' ? 'morning:owner' : 'morning') : 'immediate', now);
  if (!q.ok) { await statInc(env, ymdJst(now), q.full ? 'line_cap_full' : 'line_cap', now); return fin(env, id, 'skipped', 'quota', null, now); }
  const cl = await env.DB.prepare(CLAIM_SQL).bind(now, id, now, L.TRIES_MAX, now).run();
  if (!cl.meta || Number(cl.meta.changes) !== 1) {
    const again = await env.DB.prepare('SELECT state FROM hub_notify WHERE id = ?').bind(id).first();
    if (again && again.state === 'pending' && Number(n.not_before) <= now) return fin(env, id, 'skipped', 'changed', null, now);
    return 'not_claimed';
  }
  if (!env.LINE_CHANNEL_ACCESS_TOKEN) return fin(env, id, 'failed', 'no_token', null, now);
  const msg = await buildMessage(env, n, mode, now);
  if (!msg) return fin(env, id, 'skipped', 'empty', null, now);
  let code = 0;
  try {
    const res = await _hubDeps.fetch(PUSH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN, 'X-Line-Retry-Key': n.retry_key },
      body: JSON.stringify({ to: tr.line_user_id, messages: lineMessages(msg) }), signal: AbortSignal.timeout(L.PUSH_TIMEOUT_MS) });
    code = res.status;
  } catch (_) { code = 0; }
  if (code === 200 || code === 409) return fin(env, id, 'sent', null, code, now);
  if (code === 0 || code >= 500) {
    await env.DB.prepare(`UPDATE hub_notify SET state = 'pending', http = ? WHERE id = ? AND state = 'sending'`).bind(code || null, id).run();
    return 'retry';
  }
  if (code === 404) await env.DB.prepare(`INSERT INTO hub_reach (trainer_id, state, http, checked_at) VALUES (?, 'not_friend', 404, ?) ON CONFLICT(trainer_id) DO UPDATE SET state = 'not_friend', http = 404, checked_at = excluded.checked_at`).bind(n.to_id, now).run();
  return fin(env, id, 'failed', 'http_' + code, code, now);
}
/** 送る瞬間の最新で文を作る（改訂2 軽6）。宛先の回だけ（itemsFor） */
async function buildMessage(env, n, mode, now) {
  const today = ymdJst(now);
  if (n.kind !== 'morning') {
    const o = await loadOcc(env, n.ref); if (!o) return null;
    const items = itemsFor(n.to_id, [{ ...o, requester_id: o.requester_id }]).length || (o.assignee_kind === 'any' && o.assignee_id == null)
      ? [{ body: o.body, due: effDue(o) }] : [];
    if (!items.length) return null;
    return hubText(n.kind, items, { recurrence: o.recurrence, recDow: o.rec_dow, recDom: o.rec_dom, link: LIFF_TASK_URL + '?task=' + encodeURIComponent(o.occ_id) });
  }
  const d = await morningDigest(env, n.to_id, mode, now);
  if (!d) return null;
  return hubText('morning', d.items, { counts: d.counts, owner: d.owner, link: LIFF_TASK_URL + '?tasks=1' });
}
/** 朝のまとめの中身（宛先が担当・依頼者の回だけ本文・オーナーの全体は件数だけ） */
export async function morningDigest(env, to, mode, now) {
  const today = ymdJst(now), tomorrow = addDays(today, 1);
  const tr = await env.DB.prepare('SELECT trainer_id, role FROM trainers WHERE trainer_id = ?').bind(to).first(); if (!tr) return null;
  const isOwner = tr.role === 'owner';
  const r = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE NOT ${CLOSED_SQL('o')}`).all();
  const all = r.results || [];
  const counts = { overdue: 0, today: 0, tomorrow: 0, woke: 0, waiting: 0, pool: 0 };
  const picked = [];
  const wokeIds = new Set(((await env.DB.prepare(`SELECT occ_id FROM hub_events WHERE kind = 'wake' AND at >= ?`).bind(jstMs(today, 0)).all()).results || []).map((x) => x.occ_id));
  for (const o of all) {
    const mineA = String(o.assignee_id || '') === to;
    const pool = o.assignee_kind === 'any' && o.assignee_id == null && inScope(env, mode, isOwner ? 'owner' : 'trainer', to) && !isOwner;
    const due = effDue(o);
    if ((mineA || pool) && ['open', 'doing'].includes(o.state)) {
      if (due < today) { counts.overdue++; picked.push(o); }
      else if (due === today) { counts.today++; picked.push(o); }
      else if (due === tomorrow) { counts.tomorrow++; picked.push(o); if (pool && o.state === 'open') counts.pool++; }
      if (wokeIds.has(o.occ_id)) counts.woke++;
    }
    if (String(o.requester_id) === to && o.state === 'done' && Number(o.needs_confirm) === 1) { counts.waiting++; picked.push(o); }
    if (String(o.requester_id) === to && ['open', 'doing'].includes(o.state) && due < today && !mineA) { counts.overdue++; picked.push(o); }
  }
  let owner = null;
  if (isOwner) {
    const tm = await trainersMap(env);
    const day0 = jstMs(addDays(today, -1), 0), day1 = jstMs(today, 0);
    const f = await env.DB.prepare(`SELECT COUNT(*) AS n FROM hub_notify WHERE state = 'failed' AND created_at >= ? AND created_at < ?`).bind(day0, day1).first();
    const ur = await env.DB.prepare(`SELECT COUNT(*) AS n FROM hub_reach WHERE state <> 'ok'`).first();
    owner = {
      unassigned: all.filter((o) => unassigned(o, tm)).length,
      snooze3: all.filter((o) => Number(o.snooze_count) >= 3).length,
      moneyOverdue: all.filter((o) => Number(o.needs_confirm) === 1 && ['open', 'doing', 'snoozed'].includes(o.state) && effDue(o) < today).length,
      failed: Number((f && f.n) || 0), unreachable: Number((ur && ur.n) || 0),
      pool: all.filter((o) => o.assignee_kind === 'any' && o.assignee_id == null && o.state === 'open' && effDue(o) <= tomorrow).length,
    };
  }
  //   ★本文が載るのは、宛先が担当か依頼者の回（itemsFor）と、トレーナーの「まだ誰も取っていない全員宛て」（担当の候補）だけ。
  //     オーナーの全体（担当なし・全員宛ての未着手 等）は件数だけ（関門② 中3）
  const poolMine = isOwner ? [] : picked.filter((o) => o.assignee_kind === 'any' && o.assignee_id == null && String(o.requester_id) !== to);
  const uniq = [...new Map(itemsFor(to, picked).concat(poolMine).map((o) => [o.occ_id, o])).values()];
  const any = Object.values(counts).some(Boolean) || (owner && Object.values(owner).some(Boolean));
  if (!any) return null;
  return { counts, owner, items: uniq.sort((a, b) => (effDue(a) < effDue(b) ? -1 : 1)).map((o) => ({ body: o.body, due: effDue(o) })) };
}

// ================================================================ 見回り（scheduled・5分ごと）
function statStmt(env, day, key, now, add = 1) {
  return env.DB.prepare(`INSERT INTO hub_stat (day, key, n, at) VALUES (?, ?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET n = n + excluded.n, at = excluded.at`).bind(day, key, add, now);
}
async function statInc(env, day, key, now, add = 1) { await statStmt(env, day, key, now, add).run(); }
async function claimDaily(env, day, key, now) {
  const r = await env.DB.prepare(`INSERT INTO hub_stat (day, key, n, at) VALUES (?, ?, 1, ?) ON CONFLICT(day, key) DO NOTHING RETURNING n`).bind(day, key, now).first();
  return !!r;
}
const MODE_CODE = { closed: 0, importing: 1, owner: 2, pilot: 3, on: 4, hold: 5 };
async function trackMode(env, mode, now) {
  const r = await env.DB.prepare(`SELECT rows FROM sync_state WHERE key = 'hubModeSeen'`).first();
  if (r && Number(r.rows) === MODE_CODE[mode]) return;
  await env.DB.prepare(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('hubModeSeen', ?, ?, 1) ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at, rows = excluded.rows`).bind(now, MODE_CODE[mode]).run();
}
export async function runTaskHubCron(env, now = Date.now()) {
  const L = hubLimits(env), today = ymdJst(now);
  let marks;
  try { marks = await readMarks(env); } catch (_) { return 'no_db'; }
  const mode = hubMode(env, marks.moved, marks.importDone);
  //   ★関門② 中2：closed（TASK_HUB 未設定・印なし）は何もしない（書かない・LINE に照会しない）。値が開いていれば印を置くだけ
  if (mode === 'closed') {
    if (!switchWantsOpen(env)) return 'closed';
    await env.DB.prepare(`INSERT OR IGNORE INTO sync_state (key, synced_at, rows, ok) VALUES ('hubMoved', ?, 0, 1)`).bind(now).run();
    return 'closed,moved';
  }
  try { await statInc(env, today, 'cron', now); await trackMode(env, mode, now); } catch (_) { return 'no_table'; }
  const out = [mode];
  //   届くかの照会は owner・pilot・on のときだけ（1日1回・送らない）
  if (['owner', 'pilot', 'on'].includes(mode) && hourJst(now) >= L.REACH_HOUR && await claimDaily(env, today, 'reach', now)) { await reachCheck(env, now); out.push('reach'); }
  if (mode === 'importing') { out.push('import:' + (await importLegacy(env, now))); return out.join(','); }
  if (mode !== 'hold') {
    out.push('gen:' + (await generate(env, now, mode)));
    out.push('wake:' + (await wake(env, now)));
    out.push('merge:' + (await mergeBundles(env, now)));
    out.push('due:' + (await decideDue(env, now)));
    if (hourJst(now) >= L.MORNING_HOUR && await claimDaily(env, today, 'morning', now)) out.push('morning:' + (await morning(env, now, mode)));
  }
  out.push('send:' + (await sendPending(env, now)));
  if (await claimDaily(env, today, 'cleanup', now)) {
    await env.DB.prepare(`DELETE FROM hub_notify WHERE created_at < ? AND state IN ('sent', 'skipped', 'failed')`).bind(now - L.KEEP_NOTIFY_DAYS * 86400000).run();
    await env.DB.prepare(`DELETE FROM hub_stat WHERE day < ? AND day <> '-'`).bind(addDays(today, -L.KEEP_NOTIFY_DAYS)).run();
  }
  return out.join(',');
}
async function sendPending(env, now) {
  const L = hubLimits(env);
  //   sending のまま10分超は pending に戻す（同じ再送キー＝先の1回が届いていれば LINE が 409 で断る）
  await env.DB.prepare(`UPDATE hub_notify SET state = 'pending' WHERE state = 'sending' AND sending_at < ?`).bind(now - L.SENDING_STALE_MS).run();
  await env.DB.prepare(`UPDATE hub_notify SET state = 'failed', reason = CASE WHEN tries >= ? THEN 'tries_out' ELSE 'expired' END WHERE state = 'pending' AND (tries >= ? OR retry_deadline <= ?)`).bind(L.TRIES_MAX, L.TRIES_MAX, now).run();
  const r = await env.DB.prepare(`SELECT id FROM hub_notify WHERE state = 'pending' AND not_before <= ? ORDER BY created_at LIMIT ?`).bind(now, L.SEND_PER_RUN).all();
  const t0 = _hubDeps.now(); let n = 0;
  for (const x of (r.results || [])) {
    if (_hubDeps.now() - t0 > L.SEND_BUDGET_MS) break;
    try { await sendOne(env, x.id, now); n++; } catch (_) { console.error('t_notify', 'SEND_ERROR'); }
  }
  return n;
}
async function reachCheck(env, now) {
  const r = await env.DB.prepare('SELECT trainer_id, line_user_id FROM trainers WHERE active = 1').all();
  for (const t of (r.results || [])) {
    let state = 'unknown', http = null;
    if (!t.line_user_id) state = 'no_line_id';
    else if (env.LINE_CHANNEL_ACCESS_TOKEN) {
      try {
        const res = await _hubDeps.fetch('https://api.line.me/v2/bot/profile/' + encodeURIComponent(t.line_user_id), { headers: { Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN }, signal: AbortSignal.timeout(5000) });
        http = res.status; state = res.status === 200 ? 'ok' : res.status === 404 ? 'not_friend' : 'unknown';
      } catch (_) { state = 'unknown'; }
    }
    await env.DB.prepare(`INSERT INTO hub_reach (trainer_id, state, http, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT(trainer_id) DO UPDATE SET state = excluded.state, http = excluded.http, checked_at = excluded.checked_at`)
      .bind(t.trainer_id, state, http, now).run();
  }
}
async function generate(env, now, mode) {
  const L = hubLimits(env), today = ymdJst(now);
  const used = await env.DB.prepare(`SELECT n FROM hub_stat WHERE day = ? AND key = 'gen_rows'`).bind(today).first();
  let budget = Math.min(L.GEN_PER_RUN, L.GEN_PER_DAY - Number((used && used.n) || 0));
  if (budget <= 0) { await statInc(env, today, 'write_cap', now); return 'cap'; }
  const r = await env.DB.prepare(`SELECT * FROM hub_tasks WHERE ended_at IS NULL AND recurrence <> 'once' AND (valid_to IS NULL OR gen_through IS NULL OR gen_through < valid_to) ORDER BY created_at LIMIT 500`).all();
  const tm = await trainersMap(env); let made = 0, capped = false;
  for (const t of (r.results || [])) {
    if (budget <= 0) { capped = true; break; }
    const from = t.gen_through ? addDays(t.gen_through, 1) : t.valid_from;
    const to = horizonOf(t, today);
    if (from > to) continue;
    let keys = occsBetween(t, from, to, 1000);
    let gapN = 0;
    if (bundles(t)) {
      //   束ねる定義（決定0308）：止まっていた日（今日より前）を1つずつ作らず、最後の過去（今日を含む）の回に「止まっていた n回分」を付ける
      const past = keys.filter((k) => k.due <= today);
      if (past.length > 1) { gapN = past.length - 1; keys = [past[past.length - 1], ...keys.filter((k) => k.due > today)]; }
    }
    if (!keys.length) continue;
    //   ★上限は行数で数える（関門② 中・2026-12-22）：1回に作る行＝回の数×slots（each は在籍のトレーナーの数）。
    //     残りの予算に1回分（slots 行）も入らなければ作らずに止め、次の見回りへ回す（write_cap に数える）
    const slots = await slotsFor(env, t, mode, tm);
    const perKey = Math.max(1, slots.length);
    const fit = Math.min(L.GEN_PER_TASK_RUN, Math.floor(budget / perKey));
    if (fit <= 0) { capped = true; break; }
    keys = keys.slice(0, fit);
    const stmts = []; let rows = 0;
    keys.forEach((k, i) => {
      for (const s of slots) {
        const occId = newId(), evId = newId();
        stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO hub_occ (occ_id, task_id, occ_key, slot, assignee_id, customer_id, needs_confirm, due_base, state, gap_n, last_event_id, rev, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, 1, ?)`).bind(occId, t.task_id, k.key, s.slot, s.assignee, t.customer_id, t.needs_confirm, k.due, i === 0 ? gapN : 0, evId, now));
        stmts.push(env.DB.prepare(`INSERT INTO hub_events (id, occ_id, task_id, kind, from_state, to_state, by_role, by_id, reason, at, req_id)
            SELECT ?, ?, ?, 'create', NULL, 'open', 'auto', 'auto', ?, ?, ? WHERE (SELECT last_event_id FROM hub_occ WHERE occ_id = ?) = ?`)
          .bind(evId, occId, t.task_id, i === 0 && gapN ? '止まっていた ' + gapN + '回分' : null, now, 'gen:' + evId, occId, evId));
        rows++;
      }
    });
    const last = keys[keys.length - 1].due;
    stmts.push(env.DB.prepare(`UPDATE hub_tasks SET gen_through = ? WHERE task_id = ? AND (gen_through IS NULL OR gen_through < ?)`).bind(last, t.task_id, last));
    stmts.push(statStmt(env, today, 'gen_rows', now, rows));
    await env.DB.batch(stmts);
    made += rows; budget -= rows;
  }
  if (capped) await statInc(env, today, 'write_cap', now);
  return made;
}
async function slotsFor(env, t, mode, tm) {
  if (t.assignee_kind === 'each') return activeTrainers(tm).map((x) => ({ slot: x.id, assignee: x.id }));
  if (t.assignee_kind === 'one') return [{ slot: '-', assignee: t.assignee_id }];
  if (t.assignee_kind === 'any') return [{ slot: '-', assignee: null }];
  const cu = t.customer_id ? await env.DB.prepare('SELECT default_trainer_id FROM customers WHERE customer_id = ?').bind(t.customer_id).first() : null;
  return [{ slot: '-', assignee: cu && cu.default_trainer_id ? String(cu.default_trainer_id) : null }];
}
async function wake(env, now) {
  const today = ymdJst(now);
  const r = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE o.state = 'snoozed' AND o.snooze_until <= ? LIMIT 200`).bind(today).all();
  let n = 0;
  for (const o of (r.results || [])) {
    const x = await transition(env, o, { state: 'open', snooze_until: null }, { kind: 'wake', by_role: 'auto', by_id: 'auto', req: 'wake:' + o.occ_id + ':' + o.rev }, [], [], 'on', now);
    if (x.ok) n++;
  }
  return n;
}
async function mergeBundles(env, now) {
  const today = ymdJst(now);
  const r = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id
      WHERE o.state IN ('open', 'doing') AND o.due_base <= ? AND t.recurrence IN ('daily', 'weekly') AND t.needs_confirm = 0 ORDER BY o.task_id, o.slot, o.due_base`).bind(today).all();
  const groups = new Map();
  for (const o of (r.results || [])) { const k = o.task_id + '|' + o.slot; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); }
  let n = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const latest = g[g.length - 1];
    for (const o of g.slice(0, -1)) {
      const x = await transition(env, o, { state: 'merged', merged_into: latest.occ_id, closed_at: now },
        { kind: 'merge', by_role: 'auto', by_id: 'auto', req: 'merge:' + o.occ_id + ':' + o.rev }, [skipOthersSql(o.occ_id, null)], [], 'on', now);
      if (x.ok) n++;
    }
  }
  return n;
}
async function decideDue(env, now) {
  const today = ymdJst(now), tomorrow = addDays(today, 1);
  const r = await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id
      WHERE o.state IN ('open', 'doing', 'snoozed') AND o.due_basis IS NULL AND o.due_base <= ? ORDER BY o.due_base LIMIT 50`).bind(tomorrow).all();
  let n = 0;
  for (const o of (r.results || [])) {
    if (now < jstMs(addDays(o.due_base, -1), 6)) continue;
    let d = await holidayDecision(env, o, now);
    if (!d) {
      if (now < jstMs(o.due_base, 9)) continue;
      d = { basis: 'unknown', eff: o.due_base, why: 'unreadable' };
    }
    if (d.basis === 'unknown') await statInc(env, today, 'holiday_unknown:' + (d.why || 'other'), now);
    const x = await transition(env, o, { due_eff: d.eff, due_basis: d.basis }, { kind: 'extend', by_role: 'auto', by_id: 'auto', new_due: d.eff, req: 'extend:' + o.occ_id + ':' + o.rev }, [], [], 'on', now);
    if (x.ok) n++;
  }
  return n;
}
/** 休日で期日を延ばすか（I-HUB6）。null＝今は決められない（次の見回りで再び） */
export async function holidayDecision(env, o, now) {
  const L = hubLimits(env);
  const base = { basis: 'base', eff: o.due_base };
  if (Number(o.needs_confirm) === 1) return base;
  if (!o.assignee_id) return { basis: 'unknown', eff: o.due_base, why: 'no_assignee' };
  const tr = await env.DB.prepare('SELECT trainer_id, role, active, calendar_id FROM trainers WHERE trainer_id = ?').bind(o.assignee_id).first();
  if (!tr || Number(tr.active) !== 1) return { basis: 'unknown', eff: o.due_base, why: 'inactive' };
  if (tr.role === 'owner') return base;
  if (!tr.calendar_id) return { basis: 'unknown', eff: o.due_base, why: 'no_calendar' };
  const opts = (fromMs, toMs) => ({ fromMs, toMs, ruleVersion: ruleVersionOf(env), flag1f: flag1fOf(env),
    requiredCalendars: [{ calendarId: String(tr.calendar_id), role: CAL_ROLE.TRAINER, trainerId: String(tr.trainer_id) }], nowMs: now });
  const shiftOf = (rd) => (rd.events || []).filter((e) => e.effect === EV_KIND.SHIFT && String(e.trainerId) === String(tr.trainer_id));
  let r1;
  try { r1 = await readCalendar(env, opts(jstMs(o.due_base, 0), jstMs(addDays(o.due_base, 1), 0))); } catch (_) { return null; }
  if (!r1 || !r1.usable) return null;                    // ★使えない写しの「予定0件」を休日と読まない
  if (shiftOf(r1).length) return base;
  const f2 = jstMs(addDays(o.due_base, 1), 0);
  let t2 = jstMs(addDays(o.due_base, 1 + L.HOLIDAY_MAX_DAYS), 0);
  let r2;
  try { r2 = await readCalendar(env, opts(f2, t2)); } catch (_) { return null; }
  if (r2 && !r2.usable && r2.reason === 'horizon' && r2.detail && Number(r2.detail.horizonEnd) > f2) {
    t2 = Number(r2.detail.horizonEnd);
    try { r2 = await readCalendar(env, opts(f2, t2)); } catch (_) { return null; }
  }
  if (!r2 || !r2.usable) return null;
  const s = shiftOf(r2).sort((a, b) => a.startAt - b.startAt)[0];
  if (!s) return { basis: 'unknown', eff: o.due_base, why: 'no_next_shift' };
  return { basis: 'holiday', eff: ymdJst(s.startAt) };
}
async function morning(env, now, mode) {
  const today = ymdJst(now);
  const tm = await trainersMap(env);
  const people = [...tm.values()].filter((t) => t.active && inScope(env, mode, t.role, t.id));
  let n = 0;
  for (const p of people) {
    const d = await morningDigest(env, p.id, mode, now);
    if (!d) continue;
    await env.DB.prepare(`INSERT OR IGNORE INTO hub_notify (id, to_id, kind, ref, event_id, not_before, state, tries, retry_key, retry_deadline, created_at)
        VALUES (?, ?, 'morning', ?, '', ?, 'pending', 0, ?, ?, ?)`).bind(newId(), p.id, today, now, crypto.randomUUID(), now + hubLimits(env).RETRY_WINDOW_MS, now).run();
    n++;
  }
  return n;
}

// ================================================================ 既存のタスクの写し（§8・I-HUB9）
export async function importLegacy(env, now) {
  const cur = ymdJst(now).slice(0, 7);
  const r = await env.DB.prepare(`SELECT * FROM shared_tasks WHERE deleted_at IS NULL`).all();
  const rows = r.results || [];
  let tasks = 0, occs = 0, skipped = 0;
  for (const s of rows) {
    if (!['trainer', 'both'].includes(s.audience)) { skipped++; continue; }
    if (s.recurrence !== 'monthly') { skipped++; continue; }
    const cu = await env.DB.prepare('SELECT default_trainer_id FROM customers WHERE customer_id = ?').bind(s.customer_id).first();
    const asg = cu && cu.default_trainer_id ? String(cu.default_trainer_id) : null;
    const stmts = [env.DB.prepare(`INSERT OR IGNORE INTO hub_tasks (task_id, requester_id, requester_role, assignee_kind, assignee_id, customer_id, body, needs_confirm, recurrence, rec_dom,
        valid_from, valid_to, legacy_ref, gen_through, rev, created_at, updated_at, req_id) VALUES (?, ?, ?, 'member_trainer', NULL, ?, ?, 0, 'monthly', 31, ?, ?, ?, ?, 1, ?, ?, ?)`)
      .bind(s.task_id, s.author_id, s.author_role === 'trainer' ? 'trainer' : 'owner', s.customer_id, s.body, s.valid_from, s.valid_to, s.task_id, domDate(cur, 31), Number(s.created_at), now, 'import:' + s.task_id)];
    const marks = (await env.DB.prepare('SELECT id, occ_key, action, target_mark_id, by_role, by_id, at FROM shared_task_marks WHERE task_id = ? ORDER BY at, id').bind(s.task_id).all()).results || [];
    const undone = new Set(marks.filter((m) => m.action === 'undo').map((m) => m.target_mark_id));
    const liveDone = new Map();
    for (const m of marks) if (m.action === 'done' && !undone.has(m.id)) liveDone.set(m.occ_key, m);
    const last = s.valid_to && s.valid_to.slice(0, 7) < cur ? s.valid_to.slice(0, 7) : cur;
    for (let mk = s.valid_from.slice(0, 7); mk <= last; mk = nextMonth(mk)) {
      const occId = 'imp_' + s.task_id + '_' + mk, evId = 'impev_' + s.task_id + '_' + mk;
      const d = liveDone.get(mk);
      stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO hub_occ (occ_id, task_id, occ_key, slot, assignee_id, customer_id, needs_confirm, due_base, state, prev_state, last_event_id, rev, created_at, closed_at)
          VALUES (?, ?, ?, '-', ?, ?, 0, ?, ?, ?, ?, 1, ?, ?)`).bind(occId, s.task_id, mk, asg, s.customer_id, domDate(mk, 31), d ? 'done' : 'open', d ? 'open' : null, evId, now, d ? Number(d.at) : null));
      stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO hub_events (id, occ_id, task_id, kind, from_state, to_state, by_role, by_id, at, req_id) VALUES (?, ?, ?, 'import', NULL, ?, ?, ?, ?, ?)`)
        .bind(evId, occId, s.task_id, d ? 'done' : 'open', d ? (d.by_role === 'owner' ? 'owner' : 'trainer') : 'auto', d ? String(d.by_id) : 'auto', d ? Number(d.at) : now, 'import:' + occId));
      occs++;
    }
    await env.DB.batch(stmts);
    tasks++;
  }
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO sync_state (key, synced_at, rows, ok, message) VALUES ('hubImportDone', ?, ?, 1, ?)`).bind(now, tasks, 'occs=' + occs + ' skipped=' + skipped),
    statStmt(env, ymdJst(now), 'import_tasks', now, tasks), statStmt(env, ymdJst(now), 'import_occs', now, occs), statStmt(env, ymdJst(now), 'import_skipped', now, skipped),
  ]);
  return tasks + '/' + occs + '/' + skipped;
}

// ================================================================ 状態の口（/quota/status?taskhub=1・I-HUB8）と W0 の数え（&w0=1）
export async function taskHubStatus(env, now = Date.now(), opts = {}) {
  const today = ymdJst(now), yday = addDays(today, -1);
  const marks = await readMarks(env); const mode = hubMode(env, marks.moved, marks.importDone);
  const seen = await env.DB.prepare(`SELECT synced_at FROM sync_state WHERE key = 'hubModeSeen'`).first();
  const moved = await env.DB.prepare(`SELECT synced_at FROM sync_state WHERE key = 'hubMoved'`).first();
  const cron = await env.DB.prepare(`SELECT MAX(at) AS at FROM hub_stat WHERE key = 'cron'`).first();
  const st = (await env.DB.prepare(`SELECT day, key, n FROM hub_stat WHERE day IN (?, ?)`).bind(today, yday).all()).results || [];
  const statOf = (d, k) => st.filter((x) => x.day === d && x.key === k).reduce((a, x) => a + Number(x.n), 0);
  const statPrefix = (d, p) => st.filter((x) => x.day === d && x.key.startsWith(p)).reduce((a, x) => a + Number(x.n), 0);
  const nf = (await env.DB.prepare(`SELECT state, COALESCE(reason, '') AS reason, COUNT(*) AS n FROM hub_notify WHERE created_at >= ? AND created_at < ? GROUP BY state, reason`).bind(jstMs(yday, 0), jstMs(today, 0)).all()).results || [];
  const reach = (await env.DB.prepare(`SELECT state, COUNT(*) AS n FROM hub_reach r JOIN trainers t ON t.trainer_id = r.trainer_id WHERE t.active = 1 GROUP BY state`).all()).results || [];
  const tm = await trainersMap(env);
  const live = (await env.DB.prepare(`SELECT ${OCC_COLS} FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE NOT ${CLOSED_SQL('o')}`).all()).results || [];
  const lag = await env.DB.prepare(`SELECT MIN(gen_through) AS g FROM hub_tasks WHERE ended_at IS NULL AND recurrence <> 'once' AND (valid_to IS NULL OR gen_through IS NULL OR gen_through < valid_to)`).first();
  const genLag = lag && lag.g ? Math.max(0, Math.round((jstMs(today, 0) - jstMs(lag.g, 0)) / 86400000)) : 0;
  const out = {
    ok: true, mode, modeSince: seen ? Number(seen.synced_at) : null, movedAt: moved ? Number(moved.synced_at) : null,
    lastCronAt: cron && cron.at ? Number(cron.at) : null, genLag,
    yesterday: { notify: nf.map((x) => ({ state: x.state, reason: x.reason, n: Number(x.n) })), lineCap: statOf(yday, 'line_cap'), lineCapFull: statOf(yday, 'line_cap_full'),
                 writeCap: statOf(yday, 'write_cap'), holidayUnknown: statPrefix(yday, 'holiday_unknown'), nameInBody: statOf(yday, 'name_in_body'), withCustomer: statOf(yday, 'with_customer') },
    today: { morning: statOf(today, 'morning') > 0, lineCap: statOf(today, 'line_cap'), lineCapFull: statOf(today, 'line_cap_full'), writeCap: statOf(today, 'write_cap') },
    reach: Object.fromEntries(reach.map((x) => [x.state, Number(x.n)])),
    live: { total: live.length, unassigned: live.filter((o) => unassigned(o, tm)).length, snooze3: live.filter((o) => Number(o.snooze_count) >= 3).length,
            moneyOverdue: live.filter((o) => Number(o.needs_confirm) === 1 && ['open', 'doing', 'snoozed'].includes(o.state) && effDue(o) < today).length },
  };
  if (opts.w0) out.w0 = await w0Counts(env, now);
  return out;
}
/** W0：上限を実数で決めるための数（件数だけ・名前なし） */
async function w0Counts(env, now) {
  const tr = (await env.DB.prepare(`SELECT role, active, CASE WHEN line_user_id IS NULL OR line_user_id = '' THEN 0 ELSE 1 END AS has_line,
      CASE WHEN calendar_id IS NULL OR calendar_id = '' THEN 0 ELSE 1 END AS has_cal, COUNT(*) AS n FROM trainers GROUP BY role, active, has_line, has_cal`).all()).results || [];
  const sh = (await env.DB.prepare(`SELECT audience, recurrence, CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END AS live, COUNT(*) AS n FROM shared_tasks GROUP BY audience, recurrence, live`).all()).results || [];
  const dn = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shared_task_marks d WHERE d.action = 'done' AND NOT EXISTS (SELECT 1 FROM shared_task_marks u WHERE u.action = 'undo' AND u.target_mark_id = d.id)`).first();
  let line = null;
  if (env.LINE_CHANNEL_ACCESS_TOKEN) {
    //   LINE の今月の通数と枠（公式の照会・数だけ）
    try {
      const h = { Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN };
      const a = await _hubDeps.fetch('https://api.line.me/v2/bot/message/quota/consumption', { headers: h, signal: AbortSignal.timeout(5000) });
      const b = await _hubDeps.fetch('https://api.line.me/v2/bot/message/quota', { headers: h, signal: AbortSignal.timeout(5000) });
      const ja = a.status === 200 ? await a.json() : null, jb = b.status === 200 ? await b.json() : null;
      line = { used: ja ? Number(ja.totalUsage) : null, quotaType: jb ? String(jb.type || '') : null, quota: jb && jb.value != null ? Number(jb.value) : null };
    } catch (_) { line = { used: null, quota: null }; }
  }
  return { trainers: tr.map((x) => ({ role: x.role, active: Number(x.active), hasLine: Number(x.has_line), hasCalendar: Number(x.has_cal), n: Number(x.n) })),
           sharedTasks: sh.map((x) => ({ audience: x.audience, recurrence: x.recurrence, live: Number(x.live), n: Number(x.n) })), liveDone: Number((dn && dn.n) || 0),
           line, d1WritesPerDay: null, d1Note: 'D1 の1日の書き込み行数は Worker の中から数えられない（Cloudflare の D1 の画面で読む）' };
}
