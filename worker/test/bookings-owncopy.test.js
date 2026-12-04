// 設計69 S2 T10・T11：自分が書いた予定の印（ownCopyVerdict・normEventId・readCalendarWithoutOwn）と、カレンダー同期の印（src_rid）
//   ★本物の SQLite。会員・トレーナーの ID は架空の値だけ
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { makeEnv } from './karte-sqlite-env.mjs';
import worker from '../src/index.js';
import { ownCopyVerdict, normEventId, readCalendarWithoutOwn } from '../src/lib/own-copy.js';
import { _forTest as CS } from '../src/routes/calsync.js';
import { pluckFnFrom as pluckFn } from './_gas-lock-src.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PE = readFileSync(join(HERE, '../../gas/PushToEdge.js'), 'utf8');
const SLOTS = readFileSync(join(HERE, '../src/routes/slots.js'), 'utf8');
const COMPAT = readFileSync(join(HERE, '../src/routes/compat.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

const H = 3600000, T0 = Date.UTC(2026, 11, 10, 1);
const B = (o) => Object.assign({ reservation_id: 'L1', trainer_id: 'B', start_at: T0, end_at: T0 + H, occupies_facility: 1, occupies_trainer: 1,
  b1_event_id: 'evb1@google.com', trainer_event_id: 'evtr@google.com', status: 'booked' }, o);
const E = (o) => Object.assign({ calendarId: 'tcalB', eventId: 'evtr@google.com#' + T0, role: 'trainer', trainerId: 'B', effect: 'busy', reason: 'reserved', startAt: T0, endAt: T0 + H, allDay: 0, srcRid: 'L1' }, o);

// ---------- T10 判定の表 ----------
{
  ok('T10-1 印なしは埋まりのまま', ownCopyVerdict(E({ srcRid: null }), B()).drop === false && ownCopyVerdict(E({ srcRid: null }), B()).why === 'none');
  ok('T10-2 ★印あり・行なしは埋まりのまま（own_unknown）', ownCopyVerdict(E(), null).drop === false && ownCopyVerdict(E(), null).why === 'own_unknown');
  ok('T10-3 booked・予定ID・時刻・トレーナーが一致なら外す', ownCopyVerdict(E(), B()).drop === true);
  ok('T10-4 時間違いは外さない', ownCopyVerdict(E({ endAt: T0 + 2 * H }), B()).why === 'own_mismatch');
  ok('T10-5 ★取消済みでも時間違いなら外さない', ownCopyVerdict(E({ startAt: T0 + H, endAt: T0 + 2 * H }), B({ status: 'cancelled' })).drop === false);
  ok('T10-5b 取消済みで全部一致なら外す（取り消した予約の残り）', ownCopyVerdict(E(), B({ status: 'cancelled' })).drop === true);
  ok('T10-6 ★予定ID が違えば外さない（印の複製・誤った印）', ownCopyVerdict(E({ eventId: 'evOTHER@google.com#' + T0 }), B()).why === 'own_mismatch');
  ok('T10-7 トレーナーが違えば外さない', ownCopyVerdict(E({ trainerId: 'C' }), B()).why === 'own_mismatch');
  ok('T10-8 B1 は b1_event_id と比べ、施設を塞ぐ行だけ外す', ownCopyVerdict(E({ role: 'capacity_b1', calendarId: 'b1', trainerId: null, effect: 'room_busy', eventId: 'evb1@google.com#' + T0 }), B()).drop === true
     && ownCopyVerdict(E({ role: 'capacity_b1', calendarId: 'b1', trainerId: null, effect: 'room_busy', eventId: 'evb1@google.com#' + T0 }), B({ occupies_facility: 0 })).drop === false);
  ok('T10-9 行に予定ID が無い（取り込んだ古い行）は外さない（own_unknown）', ownCopyVerdict(E(), B({ trainer_event_id: null })).why === 'own_unknown');
  ok('T10-10 壊れた値（印の形・時刻が数でない）は own_bad', ownCopyVerdict(E({ srcRid: 'L 1;' }), B()).why === 'own_bad' && ownCopyVerdict(E({ startAt: 'x' }), B()).why === 'own_bad');
  ok('T10-11 normEventId：@google.com の有無をそろえる', normEventId('abc@google.com', false) === 'abc' && normEventId('abc', false) === 'abc' && normEventId('abc@google.com#123', true) === 'abc');
  ok('T10-12 ★繰り返しの別の回（同じ ID・開始が違う）は外さない', ownCopyVerdict(E({ eventId: 'evtr@google.com#' + (T0 + 7 * 24 * H), startAt: T0 + 7 * 24 * H, endAt: T0 + 7 * 24 * H + H }), B()).drop === false);
  ok('T10-13 1F は当社の印の対象外（外さない）', ownCopyVerdict(E({ role: 'capacity_1f' }), B()).drop === false);
}

// ---------- T10 readCalendarWithoutOwn（本物の SQLite）----------
function seedCal(env, now, events) {
  const db = env._db;
  const cals = [{ calendar_id: 'b1', role: 'capacity_b1', trainer_id: null }, { calendar_id: 'tcalB', role: 'trainer', trainer_id: 'B' }];
  db.prepare(`INSERT INTO calendar_snapshot (generation, status, horizon_start, horizon_end, calendars, rule_version, flag_1f, content_hash, built_at, created_at)
    VALUES (7, 'ready', ?, ?, ?, 1, 'off', ?, ?, ?)`).run(now - 24 * H, now + 60 * 24 * H, JSON.stringify(cals), 'f'.repeat(64), now, now);
  db.prepare('INSERT OR REPLACE INTO calendar_active (id, generation, checked_at) VALUES (1, 7, ?)').run(now);
  for (const e of events) {
    db.prepare(`INSERT INTO calendar_events (generation, calendar_id, event_id, role, trainer_id, effect, reason, start_at, end_at, all_day, src_rid) VALUES (7,?,?,?,?,?,?,?,?,0,?)`)
      .run(e.calendarId, e.eventId, e.role, e.trainerId, e.effect, e.reason, e.startAt, e.endAt, e.srcRid);
  }
}
function insBooking(db, b) {
  db.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, trainer_event_id, origin, created_at, updated_at)
    VALUES (?, NULL, ?, 'C1', ?, ?, ?, 'normal', '', 1, ?, ?, ?, 1, 'unknown', 1, 'line', '', '', '', ?, ?, 'ledger', 1, 1)`)
    .run(b.reservation_id, b.reservation_id, b.trainer_id, b.start_at, b.end_at, b.status, b.occupies_facility, b.occupies_trainer, b.b1_event_id, b.trainer_event_id);
}
{
  const env = makeEnv(); const now = Date.now(); const t = now + 3 * 24 * H;
  seedCal(env, now, [
    E({ startAt: t, endAt: t + H, eventId: 'evtr@google.com#' + t }),                                  // 一致 → 外す
    E({ startAt: t, endAt: t + H, eventId: 'evb1@google.com#' + t, calendarId: 'b1', role: 'capacity_b1', trainerId: null, effect: 'room_busy', reason: 'room' }),   // B1 一致 → 外す
    E({ startAt: t + 2 * H, endAt: t + 3 * H, eventId: 'evX@google.com#' + (t + 2 * H), srcRid: 'LNONE' }),   // 行なし
    E({ startAt: t + 4 * H, endAt: t + 5 * H, eventId: 'evHUMAN#' + (t + 4 * H), srcRid: null, reason: 'break' }),   // 人の予定
  ]);
  insBooking(env._db, B({ start_at: t, end_at: t + H }));
  const opts = { fromMs: now, toMs: now + 30 * 24 * H, ruleVersion: 1, flag1f: 'off', requiredCalendars: ['b1', 'tcalB'], nowMs: now };
  const r = await readCalendarWithoutOwn(env, opts);
  ok('T10-14 一致した自分の予定2件だけ外し、残り2件は埋まりのまま', r.usable && r.dropped === 2 && r.events.length === 2 && r.counts.own_unknown === 1, JSON.stringify(r.counts));
  env._failRe = /FROM bookings/;
  const r2 = await readCalendarWithoutOwn(env, opts);
  ok('T10-15 ★bookings が読めなければ usable:false（外さない・空きにしない）', r2.usable === false && r2.events === undefined, JSON.stringify(r2));
  env._failRe = null;
  //   窓口 /resv/owncopy-status
  env.SHARED_SECRET = 's';
  const res = await worker.fetch(new Request('https://w.example/resv/owncopy-status', { method: 'POST', headers: { 'X-Ingest-Secret': 's' }, body: '{}' }), env, {});
  const j = await res.json();
  ok('T10-16 owncopy-status は件数と世代だけ返す', j.success && j.calGen === 7 && j.counts.own === 2 && j.counts.own_unknown === 1 && JSON.stringify(j).indexOf('L1') < 0, JSON.stringify(j));
}
{
  //   ★顧客・トレーナーの経路から呼ばない（S2）
  ok('T10-17 ★空き枠・GAS 互換の窓口は readCalendarWithoutOwn を使わない（S2 は比べる窓口だけ）',
     !/readCalendarWithoutOwn|own-copy/.test(SLOTS) && !/readCalendarWithoutOwn|own-copy/.test(COMPAT));
}

// ---------- T11 カレンダー同期の印 ----------
{
  //   EV_CMP と GAS の _calsyncHash の項目が同じ（ソースから取り出して突き合わせる・I10 と同じ作法）
  const hashSrc = pluckFn(PE, '_calsyncHash');
  const m = hashSrc.match(/keys\.push\(\[([\s\S]*?)\]\.join\('\|'\)\)/);
  const gasFields = m ? m[1].split(',').map((x) => x.trim().replace(/^\(?r\.(\w+).*$/, '$1')).filter(Boolean) : [];
  const toSnake = { calendarId: 'calendar_id', eventId: 'event_id', role: 'role', trainerId: 'trainer_id', effect: 'effect', reason: 'reason', startAt: 'start_at', endAt: 'end_at', allDay: 'all_day', srcRid: 'src_rid' };
  const gasSnake = gasFields.map((f) => toSnake[f] || f).filter((f) => f !== 'calendar_id' && f !== 'event_id').sort();
  ok('T11-1 ★EV_CMP と GAS の _calsyncHash の項目が同じ（鍵の calendarId・eventId を除く）', JSON.stringify(gasSnake) === JSON.stringify(CS.EV_CMP.slice().sort()), JSON.stringify([gasSnake, CS.EV_CMP]));
  ok('T11-2 ★GAS の規則の版は上げていない（Worker の CAL_RULE_VERSION と食い違うと全員の空き枠が GAS へ落ちる）', /var LB_CALSYNC_RULE_VERSION = 1;/.test(PE));
  //   off なら getTag を呼ばず、送る予定の形に srcRid が無い・on なら busy／room_busy だけ読む
  const run = (on, tagVal) => {
    let calls = 0;
    const mk = (title, id) => ({ getTitle: () => title, getStartTime: () => new Date(Date.now() + 24 * H), getEndTime: () => new Date(Date.now() + 25 * H),
      getId: () => id, isAllDayEvent: () => false, getTag: () => { calls++; return tagVal; }, getLastUpdated: () => new Date() });
    const c = { Date, Math, String, Number, isFinite, Object, Array, JSON,
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
      CalendarApp: { getCalendarById: () => ({ getEvents: () => [mk('出勤', 's1'), mk('[RESERVED] x', 'r1')] }) },
      _lbBookingHorizonEnd: () => new Date(Date.now() + 30 * 24 * H),
      _calsyncCalendars: () => [{ calendarId: 'tcal', role: 'trainer', trainerId: 'T1' }],
      _calsyncClassify: (role, t) => (t === '出勤' ? { effect: 'shift', reason: 'shift' } : { effect: 'busy', reason: 'reserved' }),
      _calsyncUse1F: () => false, _lbOwnerSlotWindow: () => null, LB_CALSYNC_RULE_VERSION: 1, _calsyncHash: () => 'h',
      _lbCalsyncTagOn: () => on };
    vm.createContext(c);
    vm.runInContext(pluckFn(PE, 'buildCalSyncPayload'), c);
    const out = c.buildCalSyncPayload(1796000000000);
    return { calls, events: out.events };
  };
  const off = run(false, 'L1');
  ok('T11-3 ★LB_CALSYNC_TAG が off なら getTag を1回も呼ばない・srcRid の鍵が無い', off.calls === 0 && off.events.every((e) => !('srcRid' in e)), JSON.stringify(off));
  const on = run(true, 'L1');
  ok('T11-4 on なら埋まりの予定だけ読み srcRid を載せる（出勤には読まない）', on.calls === 1 && on.events.find((e) => e.reason === 'reserved').srcRid === 'L1' && !('srcRid' in on.events.find((e) => e.reason === 'shift')), JSON.stringify(on));
  const badTag = run(true, 'L 1;drop');
  ok('T11-5 形の違うタグは送らない（印なし＝埋まりのまま）', badTag.events.every((e) => !('srcRid' in e)));
  //   GAS の中身の印：srcRid・role・trainerId だけが違っても印が変わる
  const ctx = { Utilities: { DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, computeDigest: (a, s) => Array.from(createHash('sha256').update(s).digest()) } };
  vm.createContext(ctx); vm.runInContext(hashSrc, ctx);
  const base = { calendarId: 'c', eventId: 'e#1', role: 'trainer', trainerId: 'B', effect: 'busy', reason: 'reserved', startAt: 1, endAt: 2, allDay: 0 };
  const h0 = ctx._calsyncHash([base]);
  ok('T11-6 印・role・trainerId だけが違っても中身の印が変わる', h0 !== ctx._calsyncHash([Object.assign({ srcRid: 'L1' }, base)])
     && h0 !== ctx._calsyncHash([Object.assign({}, base, { role: 'capacity_1f' })]) && h0 !== ctx._calsyncHash([Object.assign({}, base, { trainerId: 'C' })]));
}
//   Worker の calsync：印だけ変わっても差分で反映・壊れた印は世代を公開しない
{
  const env = makeEnv(); env.SHARED_SECRET = 's';
  const now = Date.now();
  const hs = now - H, he = now + 40 * 24 * H;
  const cals = [{ calendarId: 'b1', role: 'capacity_b1' }, { calendarId: 'tA', role: 'trainer', trainerId: 'A' }, { calendarId: 'tB', role: 'trainer', trainerId: 'B' }, { calendarId: 'tC', role: 'trainer', trainerId: 'C' }];
  const evs = (rid) => ['A', 'B', 'C'].map((t) => ({ calendarId: 't' + t, eventId: 'sh' + t + '#1', role: 'trainer', trainerId: t, effect: 'shift', reason: 'shift', startAt: now + H, endAt: now + 9 * H, allDay: 0 }))
    .concat([Object.assign({ calendarId: 'tB', eventId: 'r1#2', role: 'trainer', trainerId: 'B', effect: 'busy', reason: 'reserved', startAt: now + 2 * H, endAt: now + 3 * H, allDay: 0 }, rid === undefined ? {} : { srcRid: rid })]);
  const push = async (rid, hash) => {
    const res = await worker.fetch(new Request('https://w.example/calsync', { method: 'POST', headers: { 'X-Ingest-Secret': 's' },
      body: JSON.stringify({ horizonStart: hs, horizonEnd: he, ruleVersion: 1, flag1f: 'off', contentHash: hash, calendars: cals, events: evs(rid) }) }), env, {});
    return res.json();
  };
  const p1 = await push(undefined, '1'.repeat(64));
  ok('T11-7 印の無い押し出し（古い GAS）も公開される・src_rid は NULL', p1.success && env._db.prepare("SELECT src_rid FROM calendar_events WHERE event_id = 'r1#2'").get().src_rid === null, JSON.stringify(p1));
  const p2 = await push('L1', '2'.repeat(64));
  ok('T11-8 ★印だけが変わっても差分で反映する（EV_CMP に src_rid）', p2.success && p2.mode === 'patched' && p2.updated === 1
     && env._db.prepare("SELECT src_rid FROM calendar_events WHERE event_id = 'r1#2'").get().src_rid === 'L1', JSON.stringify(p2));
  const p3 = await push('L 1;', '3'.repeat(64));
  ok('T11-9 ★壊れた印は BAD_SRC_RID で世代を公開しない', p3.success === false && JSON.stringify(p3.reasons || []).indexOf('BAD_SRC_RID') >= 0, JSON.stringify(p3).slice(0, 300));
  const CSRC = readFileSync(join(HERE, '../src/routes/calsync.js'), 'utf8');
  ok('T11-10 差分の SELECT／UPDATE／INSERT と新しい世代の INSERT の全部に src_rid', /all_day, src_rid\s*\n\s*FROM calendar_events WHERE generation = \?/.test(CSRC)
     && /all_day = \?, src_rid = \?/.test(CSRC) && /'all_day', 'src_rid'\]/.test(CSRC) && /SELECT \?, \?, \?, \?, \?, \?, \?, \?, \?, \?, \? WHERE/.test(CSRC));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計69 自分の予定の印 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
