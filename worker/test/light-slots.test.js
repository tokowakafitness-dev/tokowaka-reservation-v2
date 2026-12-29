// 設計92 ライトコース：60分の会員に30分の枠を出さない（I-LIGHT1）
//   A. GAS の buildAvailableSlots（コード.js のまま動かす）：60分の組はスイッチに依らず1件も変わらない／30分の組は別の項目 slots30 にだけ・同じ吸着
//   B. 写しの payload（_edgeSlotsPayloadText）：大きすぎれば slots30 だけ落とす・slots は切り詰めない・数える
//   C. GAS の選び分け（_lbLightPickSlots）：日ごとに組を選ぶ・30分の日に slots30 が無ければ missing
//   D. Worker の会員の入口（compatTrainerSlots・本物の SQLite に全 migration）：60分の会員に30分が1件も出ない／ライトの会員は日ごと／
//      代行の forCustomerId／見られない会員／slots30 が無い・壊れた・落とした／写しが古い／契約が読めない → どれも答えない（0件にしない）／off は今と同じ
//   ★会員・トレーナーは架空の値だけ
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { makeEnv } from './karte-sqlite-env.mjs';
import { compatTrainerSlots } from '../src/routes/compat.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const BR_SRC = readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8');
const CODE = readFileSync(join(ROOT, 'gas/コード.js'), 'utf8');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const J = (x) => JSON.stringify(x);
const pluck = (src, name) => { const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('無い: ' + name); return m[0]; };
const region = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b); if (i < 0 || j < i) throw new Error('区切りが無い'); return src.slice(i, j); };
const LIGHT_GAS = region(LB, '// ==== 設計92 ライトコース（GAS の入口） 始まり ====', '// ==== 設計92 ライトコース（GAS の入口） 終わり ====') + pluck(LB, '_lbUtf8Bytes');

// ================= A. buildAvailableSlots =================
console.log('=== A. GAS の枠の作り（buildAvailableSlots）===');
const M = 60000, H = 60 * M;
const DAY = new Date(2026, 9, 20, 0, 0, 0).getTime();
const NOW = new Date(2026, 9, 17, 9, 0, 0).getTime();
const at = (hhmm, d = 0) => { const [h, m] = hhmm.split(':').map(Number); return DAY + d * 24 * H + (h * 60 + m) * M; };
const pad = (n) => String(n).padStart(2, '0');
const fmt = (d, pat) => pat.replace('yyyy', d.getFullYear()).replace('MM', pad(d.getMonth() + 1)).replace('dd', pad(d.getDate())).replace('HH', pad(d.getHours())).replace('mm', pad(d.getMinutes()));
const TRAINERS = [{ id: 'T1', name: '鈴木 一郎', email: 'a@cal' }, { id: 'T2', name: '沖 二郎', email: 'b@cal' }];
function buildEnv(cals, light, consec) {
  const ev = (e) => ({ getTitle: () => e.title, getStartTime: () => new Date(e.start), getEndTime: () => new Date(e.end) });
  const ctx = {
    Date, Math, JSON, String, Number, isFinite, Object, Array, console, Logger: { log: () => {} },
    Utilities: { formatDate: (d, tz, p) => fmt(d, p) },
    CalendarApp: { getCalendarById: (id) => ({ getEvents: (s, e) => (cals[id] || []).filter((x) => x.start < e.getTime() && x.end > s.getTime()).map(ev) }) },
    CALENDAR_IDS: { CAPACITY_B1: 'b1@cal', TRAINERS },
    SETTINGS: { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90, PICKER_STEP_MINUTES: 15, MORNING_UNTIL_HOUR: 12, MORNING_PREV_DEADLINE_HOUR: 22 },
    _lbBookingHorizonEnd: () => new Date(DAY + 3 * 24 * H), _lbOwnerSlotWindow: () => null, _lbInOwnerWindow: () => true,
    _lbConsecMode: () => (consec || 'off'),
  };
  if (light !== undefined) ctx._lbLightAny = () => light;
  vm.createContext(ctx);
  vm.runInContext(BR_SRC.replace(/if \(typeof module[\s\S]*$/, ''), ctx);
  for (const n of ['buildAvailableSlots', '_lbSubtractIntervals', '_lbIsBusyTitle', '_lbIsSessionTitle', 'isShiftEvent', '_lbMakeSlot', '_lbApplyConsecToSlots']) vm.runInContext(pluck('\n' + CODE, n), ctx);
  return ctx;
}
const shift = (a, b, d = 0) => ({ title: '出勤可能', start: at(a, d), end: at(b, d) });
const sess = (a, b, d = 0) => ({ title: '✅ Aさま｜セッション_line', start: at(a, d), end: at(b, d) });
const key = (s) => `${s.trainerId}|${s.startISO}|${s.endISO}|${s.trialOk}|${s.consecOk}`;
{
  let seed = 9091, diffs = 0, total = 0, mixed = 0, n30 = 0;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let k = 0; k < 300; k++) {
    const cals = { 'b1@cal': [] };
    for (const tr of TRAINERS) {
      const list = [];
      for (let d = 0; d < 3; d++) {
        const sh = 7 + rnd(3), eh = 20 + rnd(4);
        list.push(shift(`${sh}:00`, `${eh}:00`, d));
        let t = sh * 60 + rnd(4) * 15;
        while (t < eh * 60 - 60) {
          if (rnd(3) === 0) { const len = [30, 60, 90][rnd(3)]; list.push(sess(`${Math.floor(t / 60)}:${pad(t % 60)}`, `${Math.floor((t + len) / 60)}:${pad((t + len) % 60)}`, d)); }
          t += 60 + rnd(3) * 15;
        }
      }
      cals[tr.email] = list;
    }
    const off = buildEnv(cals, false).buildAvailableSlots(undefined, NOW);
    const on = buildEnv(cals, true).buildAvailableSlots(undefined, NOW);
    const none = buildEnv(cals, undefined).buildAvailableSlots(undefined, NOW);
    total += off.length;
    if (J(off.map(key)) !== J(on.map(key)) || J(off.map(key)) !== J(none.map(key))) diffs++;
    if (on.some((s) => (new Date(s.endISO) - new Date(s.startISO)) !== 60 * M)) mixed++;
    if (!Array.isArray(on.slots30) || on.slots30.some((s) => (new Date(s.endISO) - new Date(s.startISO)) !== 30 * M)) mixed++;
    n30 += on.slots30 ? on.slots30.length : 0;
    if (off.slots30 !== undefined || none.slots30 !== undefined) mixed++;
  }
  ok('A-1 ★60分の組はスイッチ off・on・関数なしで1件も変わらない（300通り）', diffs === 0 && total > 1000, `diffs=${diffs} total=${total}`);
  ok('A-2 ★60分の配列に30分の枠が混ざらない／slots30 は全部30分／off なら slots30 が無い', mixed === 0 && n30 > 1000, `mixed=${mixed} n30=${n30}`);
}
{
  //   吸着：端から30分刻み・残りが60分を切ったら15分刻み（オーナー確定）
  const cals = { 'b1@cal': [], 'a@cal': [shift('10:00', '11:15')], 'b@cal': [] };
  const r = buildEnv(cals, true).buildAvailableSlots(undefined, NOW);
  ok('A-3 吸着：10:00〜11:15 の空き → 30分の開始 10:00・10:30・10:45（残り60分未満は15分刻み）', J(r.slots30.map((s) => s.startTime)) === J(['10:00', '10:30', '10:45']), J(r.slots30.map((s) => s.startTime)));
  ok('A-4 60分の組は今どおり 10:00・10:15', J(r.map((s) => s.startTime)) === J(['10:00', '10:15']), J(r.map((s) => s.startTime)));
  const c2 = { 'b1@cal': [], 'a@cal': [shift('10:00', '13:00')], 'b@cal': [] };
  const r2 = buildEnv(c2, true).buildAvailableSlots(undefined, NOW);
  ok('A-5 3時間の空き → 30分の開始 10:00〜12:30 の30分刻み6件', J(r2.slots30.map((s) => s.startTime)) === J(['10:00', '10:30', '11:00', '11:30', '12:00', '12:30']), J(r2.slots30.map((s) => s.startTime)));
  ok('A-6 30分の枠の終わりは開始＋30（endTime）', r2.slots30.every((s) => (new Date(s.endISO) - new Date(s.startISO)) === 30 * M));
  const r3 = buildEnv(c2, true, 'on').buildAvailableSlots(undefined, NOW);
  ok('A-7 連続ルールが on なら30分の組にも consecOk（真偽値）', Array.isArray(r3.slots30) && r3.slots30.length > 0 && r3.slots30.every((s) => typeof s.consecOk === 'boolean'));
}

// ================= B. 写しの payload =================
console.log('=== B. 写しの payload の大きさの守り ===');
function payloadEnv() {
  const stat = {};
  const ctx = { JSON, Math, String, Number, Object, isFinite, _lbLightStatAdd: (k) => { stat[k] = (stat[k] || 0) + 1; } };
  vm.createContext(ctx);
  vm.runInContext(pluck(LB, '_lbUtf8Bytes') + pluck(PE, '_edgeSlotsPayloadText'), ctx);
  return { ctx, stat };
}
{
  const sl = (i) => ({ startMs: i, startISO: 'x', endISO: 'y', date: '2026/10/20', startTime: '10:00', endTime: '11:00', trainerId: 'T1', trainerName: '名前', trialOk: true });
  const p0 = { trainerId: 'T1', slots: [sl(1), sl(2)], slots30: [sl(3)], rules: {}, builtAt: 1 };
  const e = payloadEnv();
  const s1 = JSON.parse(e.ctx._edgeSlotsPayloadText(JSON.parse(J(p0)), 100000));
  ok('B-1 上限の内なら slots30 をそのまま送る', Array.isArray(s1.slots30) && s1.slots30.length === 1 && s1.slots.length === 2 && !s1.slots30Omitted && !e.stat['slots:omitted']);
  const lim = Buffer.byteLength(J(Object.assign({}, p0, { slots30: undefined, slots30Omitted: 'too_big' })), 'utf8') + 5;
  const s2 = JSON.parse(e.ctx._edgeSlotsPayloadText(JSON.parse(J(p0)), lim));
  ok('B-2 ★上限を超えたら slots30 だけ落とし slots30Omitted・slots は全部届く', !('slots30' in s2) && s2.slots30Omitted === 'too_big' && s2.slots.length === 2 && e.stat['slots:omitted'] === 1 && !e.stat['slots:too_big_base'], J(s2) + J(e.stat));
  const e2 = payloadEnv();
  const s3 = JSON.parse(e2.ctx._edgeSlotsPayloadText(JSON.parse(J(p0)), 20));
  ok('B-3 ★slots だけでも上限を超えたら切り詰めずに送り slots:too_big_base を数える', s3.slots.length === 2 && e2.stat['slots:too_big_base'] === 1 && e2.stat['slots:omitted'] === 1, J(e2.stat));
  const e3 = payloadEnv();
  const s4 = JSON.parse(e3.ctx._edgeSlotsPayloadText({ trainerId: 'T1', slots: [sl(1)], rules: {} }, 100000));
  ok('B-4 slots30 が無い（off）なら形は今と同じ（slots30・slots30Omitted が無い）', !('slots30' in s4) && !('slots30Omitted' in s4) && Object.keys(e3.stat).length === 0);
  ok('B-5 配線：_edgeSlotRows は _edgeSlotsPayloadText で文字にする・slots30 は _lbLightAny のときだけ', /_edgeSlotsPayloadText\(entries\[k\]\._payload\)/.test(PE) && /var _light = \(typeof _lbLightAny === 'function'\) && _lbLightAny\(\);/.test(pluck(PE, '_edgeSlotRows')));
}

// ================= C. GAS の選び分け =================
console.log('=== C. GAS の選び分け（_lbLightPickSlots）===');
{
  const ctx = { JSON, Math, String, Number, Object, Array, Date, isFinite, RegExp };
  vm.createContext(ctx);
  vm.runInContext(region(BR_SRC, '// ==== 設計92 ライトの長さ 始まり ====', '// ==== 設計92 ライトの長さ 終わり ====') + LIGHT_GAS, ctx);
  const iso = (ymd, hm) => new Date(ymd + 'T' + hm + ':00+09:00').toISOString();
  const s60 = [{ startISO: iso('2026-11-30', '10:00') }, { startISO: iso('2026-12-01', '10:00') }];
  const s30 = [{ startISO: iso('2026-11-30', '10:00'), m: 30 }, { startISO: iso('2026-12-01', '10:00'), m: 30 }, { startISO: iso('2026-12-01', '10:30'), m: 30 }];
  const lenOf = (d) => (d >= '2026-12-01' ? 30 : 60);
  const p = ctx._lbLightPickSlots(s60, s30, lenOf);
  ok('C-1 11/30 は60分の組・12/1 は30分の組', p.slots.length === 3 && !p.slots[0].m && p.slots[1].m === 30 && p.slots[2].m === 30, J(p));
  ok('C-2 30分の日があるのに slots30 が無い＝missing（60分の組で代わりに答えない）', ctx._lbLightPickSlots(s60, null, lenOf).missing === true);
  ok('C-3 全部60分の日なら slots30 が無くても答える', ctx._lbLightPickSlots(s60, null, () => 60).slots.length === 2);
  const gts = pluck(LB, 'getTrainerSlots');
  ok('C-4 配線：getTrainerSlots は会員の長さで選び、見られない会員は FORBIDDEN・作り直しても無ければ SLOTS_UNAVAILABLE', /_lbLightSlotCust\(body, lineUserId\)/.test(gts) && /code: 'FORBIDDEN'/.test(gts) && /_pk\.missing\) return \{ success: false, code: 'SLOTS_UNAVAILABLE'/.test(gts));
  ok('C-6 ★60分の枠が0件の日でも、期間の日（rangeDays）で30分の日を見つけ、slots30 が無ければ missing', ctx._lbLightPickSlots([], null, () => 30, ['2026-12-10']).missing === true);
  const p7 = ctx._lbLightPickSlots([], [{ startISO: iso('2026-12-10', '10:00'), m: 30 }], () => 30, ['2026-12-10', '2026-12-11']);
  ok('C-7 60分0件・30分あり＝30分の枠を返す', p7.slots && p7.slots.length === 1 && p7.slots[0].m === 30, J(p7));
  ok('C-8 配線：getTrainerSlots は問い合わせの期間の日（_lbLightRangeDays）を渡す', (gts.match(/_lenOf, _rgDays\)/g) || []).length === 2 && /_lenOf, _lbLightRangeDays\(Date\.now\(\)\)\)/.test(gts));
  ok('C-5 off（_lbLightAny が偽）なら _lbLightSlotCust は何も読まない', /if \(!_lbLightAny\(\)\) return \{\};/.test(pluck(LB, '_lbLightSlotCust')));
}

// ================= C2. LIFF：代行のときだけ会員の ID を添える =================
{
  const LIFF = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
  const m = LIFF.match(/function slotsReq\(tid, ex\)\{[\s\S]*?\n  \}/);
  ok('C2-0 slotsReq がある', !!m);
  const c = { state: { proxyMode: false, proxyCustomerId: '' }, String };
  vm.createContext(c); vm.runInContext(m[0], c);
  ok('C2-1 会員本人の画面は forCustomerId を送らない（長さは画面で決めない）', J(c.slotsReq('t1', '')) === J({ action: 'line_getTrainerSlots', trainerId: 't1', excludeStartISO: '' }));
  c.state.proxyMode = true; c.state.proxyCustomerId = 'CL';
  ok('C2-2 ★代行のときだけ forCustomerId（会員の ID）', c.slotsReq('t1', 'x').forCustomerId === 'CL');
  ok('C2-3 loadSlots・refreshSlotsQuietly の2か所が slotsReq を使う（直接 line_getTrainerSlots を組まない）', (LIFF.match(/api\(slotsReq\(/g) || []).length === 1 && /req = slotsReq\(tid, ex\)/.test(LIFF) && (LIFF.match(/action:'line_getTrainerSlots'/g) || []).length === 1);
}

// ================= D. Worker の会員の入口 =================
console.log('=== D. Worker の会員の入口（compatTrainerSlots）===');
const JST = 9 * H;
const ymdMs = (ymd, hm) => new Date(ymd + 'T' + (hm || '00:00') + ':00+09:00').getTime();
const today = (() => { const j = new Date(Date.now() + JST); return Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()) - JST; })();
const D2 = today + 2 * 86400000, D3 = today + 3 * 86400000;   // 2日後・3日後（締め切りに当たらない）
const ymdOf = (ms) => { const d = new Date(ms + JST); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); };
const slot = (ms, mins) => ({ startMs: ms, startISO: new Date(ms).toISOString(), endISO: new Date(ms + mins * M).toISOString(), date: 'd', dayOfWeek: 'x', startTime: 's', endTime: 'e', trainerId: 't1', trainerName: '見本', trialOk: true });
function dEnv(o) {
  const env = makeEnv();
  const d = env._db;
  if (o.light !== undefined) env.LIGHT_COURSE = o.light;
  d.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('t1', '見本一郎', 'U_t1', 'trainer', 1), ('t2', '見本二郎', 'U_t2', 'trainer', 1)`);
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('CL', '見本ライト', NULL, 't1', 1, 1), ('C6', '見本六十', NULL, 't1', 1, 1)`);
  const now = Date.now();
  const pl = { slots: o.slots60 || [slot(D2 + 10 * H, 60), slot(D3 + 10 * H, 60)], rules: null };
  if (o.slots30 !== null) pl.slots30 = o.slots30 || [slot(D2 + 10 * H, 30), slot(D2 + 10.5 * H, 30), slot(D3 + 10 * H, 30)];
  if (o.omitted) pl.slots30Omitted = 'too_big';
  d.prepare('INSERT INTO slots_cache (trainer_id, payload, computed_at) VALUES (?, ?, ?)').run('t1', o.rawPayload || J(pl), o.computedAt || now - 60000);
  const syncAt = o.syncAt || now - 60000;
  for (const k of ['calcContracts', 'calcMeta', 'calcReservations', 'opening']) d.prepare('INSERT INTO sync_state (key, synced_at) VALUES (?, ?)').run(k, syncAt);
  d.prepare("INSERT INTO calc_meta (key, payload) VALUES ('contract_cols', ?)").run(J({ cols: { name: 0, type: 1, course: 2, start: 3, end: 4, method: 5 } }));
  const ins = d.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?)');
  //   ライトの会員：3日後の月の1日からライト（D3 の月初）／それより前は60分
  const lightFrom = o.lightFrom || ymdOf(D3).slice(0, 8) + '01';
  const before = new Date(ymdMs(lightFrom) - 86400000);
  ins.run('CL0', 'CL', 0, J(['見本ライト', '通常', '', '2026-01-01', '', '']), ymdMs('2026-01-01'), ymdMs(ymdOf(before.getTime())));
  ins.run('CL1', 'CL', 1, J(['見本ライト', '通常', o.lightCourse || 'ライト', lightFrom, '', '']), ymdMs(lightFrom), null);
  ins.run('C60', 'C6', 0, J(['見本六十', '通常', '', '2026-01-01', '', '']), ymdMs('2026-01-01'), null);
  return env;
}
const cust = (cid) => ({ role: 'customer', customerId: cid });
const trainer = (tid) => ({ role: 'trainer', trainerId: tid });
const ctx0 = { waitUntil: () => {} };
const lens = (r) => (r.slots || []).map((s) => (new Date(s.endISO) - new Date(s.startISO)) / M);
const statOf = (env) => { const o = {}; for (const x of env._db.prepare('SELECT key, n FROM light_stat').all()) o[x.key] = x.n; return o; };
//   D3 を 30分の日・D2 を60分の日にする（D2 と D3 が同じ月なら D2 も30分になる＝月初をまたぐ日は別に見る）
const sameMonth = ymdOf(D2).slice(0, 7) === ymdOf(D3).slice(0, 7);
{
  const env = dEnv({ light: 'on' });
  const r60 = await compatTrainerSlots({ env, body: { trainerId: 't1' }, who: cust('C6'), ctx: ctx0 });
  ok('D-1 ★I-LIGHT1 60分の会員に30分の枠が1件も出ない（スイッチ on でも）', !r60._fallback && lens(r60).length === 2 && lens(r60).every((x) => x === 60), J(r60));
  const rl = await compatTrainerSlots({ env, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  const want = sameMonth ? [30, 30, 30] : [60, 30];
  ok('D-2 ★ライトの会員は日ごとの組（ライトの月の日は30分の組だけ）', !rl._fallback && J(lens(rl)) === J(want), J(lens(rl)) + ' want ' + J(want));
  ok('D-3 返す形は今と同じ（date/startTime/endTime/startISO/endISO/trainerName/trainerId/trialOk だけ）', (rl.slots || []).every((s) => J(Object.keys(s).sort()) === J(['date', 'dayOfWeek', 'endISO', 'endTime', 'startISO', 'startTime', 'trainerId', 'trainerName', 'trialOk'])));
  const st = statOf(env);
  ok('D-4 数える：w:asked＝2（on は全員の会員）・w:light＝1（30分を答えたライトの会員だけ）', st['w:asked'] === 2 && st['w:light'] === 1, J(st));
  const tl = await compatTrainerSlots({ env, body: { trainerId: 't1' }, who: trainer('t1'), ctx: ctx0 });
  ok('D-5 トレーナーが一覧を見るだけ（forCustomerId なし）は60分の組だけ', lens(tl).every((x) => x === 60) && lens(tl).length === 2, J(lens(tl)));
  const tp = await compatTrainerSlots({ env, body: { trainerId: 't1', forCustomerId: 'CL' }, who: trainer('t1'), ctx: ctx0 });
  ok('D-6 ★代行（forCustomerId＝ライトの会員）は会員と同じ選び方', J(lens(tp)) === J(want), J(lens(tp)));
  const tx = await compatTrainerSlots({ env, body: { trainerId: 't1', forCustomerId: 'CL' }, who: trainer('t2'), ctx: ctx0 });
  ok('D-7 ★見られない会員の forCustomerId は答えない（GAS が拒否する）', tx && tx._fallback === true, J(tx));
}
{
  const env = dEnv({});
  const r = await compatTrainerSlots({ env, body: { trainerId: 't1', forCustomerId: 'CL' }, who: cust('CL'), ctx: ctx0 });
  ok('D-8 ★T13 スイッチ未設定（off）はライトの会員にも60分の組だけ・何も数えない', !r._fallback && lens(r).every((x) => x === 60) && Object.keys(statOf(env)).length === 0, J(lens(r)));
  const env2 = dEnv({ light: 'list:C9' });
  const r2 = await compatTrainerSlots({ env: env2, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-9 名簿に無い会員は off と同じ', lens(r2).every((x) => x === 60));
  const env3 = dEnv({ light: 'list:CL' });
  const r3 = await compatTrainerSlots({ env: env3, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-10 名簿の会員は日ごとの組', lens(r3).some((x) => x === 30));
}
for (const [id, o, why] of [
  ['D-11', { light: 'on', slots30: null }, 'w:slots30_missing'],
  ['D-12', { light: 'on', slots30: null, omitted: true }, 'w:slots30_missing'],
  ['D-13', { light: 'on', slots30: 'こわれた' }, 'w:slots30_missing'],
  ['D-14', { light: 'on', syncAt: Date.now() - 50 * M }, 'w:contract_stale'],
]) {
  const env = dEnv(o);
  const r = await compatTrainerSlots({ env, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok(`${id} ★答えない（_fallback・0件にしない）：${why}`, r && r._fallback === true, J(r));
  ok(`${id} ${why} を数える`, statOf(env)[why] === 1, J(statOf(env)));
  const r6 = await compatTrainerSlots({ env, body: { trainerId: 't1' }, who: cust('C6'), ctx: ctx0 });
  ok(`${id} 60分の会員は${why === 'w:contract_stale' ? '写しが古ければ答えない' : '今どおり答える'}`, why === 'w:contract_stale' ? r6._fallback === true : (!r6._fallback && lens(r6).length === 2), J(r6));
}
{
  //   月の途中から始まるライトの行（入力の誤り）＝答えない
  const mid = ymdOf(D3).slice(0, 8) + '15';
  const env = dEnv({ light: 'on', lightFrom: mid });
  const r = await compatTrainerSlots({ env, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  //   ★判定は枠のある日だけでなく、問い合わせの期間の全部の日を見る（compat.js の slotsRange）＝期間の終わりまでに mid が入れば掛かる。
  //     D2・D3 だけで予想すると、3日後が月の1〜14日の日（毎月およそ半分）に落ちていた（2026-12-29）
  const { slotsRange } = await import('../src/routes/slots.js');
  const covers = ymdOf(slotsRange(Date.now()).toMs - 1) >= mid;
  ok('D-16 月の途中から始まるライトの行が掛かる日があれば答えない（light_mid_month）', covers ? (r._fallback === true && statOf(env)['w:light_mid_month'] === 1) : !r._fallback, J(r) + J(statOf(env)));
  const envP = dEnv({ light: 'on', lightCourse: 'ペア・ライト' });
  const rp = await compatTrainerSlots({ env: envP, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-17 T14 ペアとライトを両方含むコース＝答えない（course_split）', rp._fallback === true && statOf(envP)['w:course_split'] === 1, J(statOf(envP)));
  const envO = dEnv({ light: 'on', computedAt: Date.now() - 25 * M });
  const ro = await compatTrainerSlots({ env: envO, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-18 写しの computed_at が20分より古い＝今どおり答えない', ro._fallback === true);
}

{
  //   関門② 中1：'off' は未設定と同じく完全に今の経路（権限の確認も走らせない）
  const firstOfThisMonth = ymdOf(Date.now()).slice(0, 8) + '01';
  const cases = [[cust('CL'), {}], [cust('C6'), {}], [trainer('t1'), { forCustomerId: 'CL' }], [trainer('t2'), { forCustomerId: 'CL' }], [trainer('t2'), { forCustomerId: 'NOPE' }]];
  let same = 0;
  for (const [who, extra] of cases) {
    const a = await compatTrainerSlots({ env: dEnv({}), body: Object.assign({ trainerId: 't1' }, extra), who, ctx: ctx0 });
    const b = await compatTrainerSlots({ env: dEnv({ light: 'off' }), body: Object.assign({ trainerId: 't1' }, extra), who, ctx: ctx0 });
    const strip = (x) => J(Object.assign({}, x, { computedAt: 0, ageMs: 0 }));
    if (strip(a) === strip(b) && !b._fallback) same++;
  }
  ok('D-19 ★LIGHT_COURSE=off と未設定で答えが同一（見られない会員の forCustomerId でも今どおり60分の組・_fallback にしない）', same === cases.length, `${same}/${cases.length}`);
  const envOffStat = dEnv({ light: 'off' });
  await compatTrainerSlots({ env: envOffStat, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-20 off は何も数えない', Object.keys(statOf(envOffStat)).length === 0);
  //   関門② 中2：日は問い合わせの期間から作る（枠の有無に依らない）
  const e1 = dEnv({ light: 'on', lightFrom: firstOfThisMonth, slots60: [], slots30: null });
  const r1 = await compatTrainerSlots({ env: e1, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-21 ★60分0件・slots30 欠落（ライトの月）＝答えない（「空きなし」にしない）', r1 && r1._fallback === true && statOf(e1)['w:slots30_missing'] === 1, J(r1) + J(statOf(e1)));
  const e1b = dEnv({ light: 'on', lightFrom: firstOfThisMonth, slots60: [], slots30: null, omitted: true });
  const r1b = await compatTrainerSlots({ env: e1b, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-22 60分0件・slots30 を大きすぎて落とした（slots30Omitted）＝答えない', r1b && r1b._fallback === true, J(r1b));
  const e2 = dEnv({ light: 'on', lightFrom: firstOfThisMonth, slots60: [], slots30: [slot(D2 + 10 * H, 30)] });
  const r2 = await compatTrainerSlots({ env: e2, body: { trainerId: 't1' }, who: cust('CL'), ctx: ctx0 });
  ok('D-23 ★60分0件・30分あり＝30分の枠を返す', !r2._fallback && J(lens(r2)) === J([30]), J(r2));
}

console.log(`${fail ? '❌' : '✅'} 設計92 60分の会員に30分の枠を出さない（I-LIGHT1）: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
