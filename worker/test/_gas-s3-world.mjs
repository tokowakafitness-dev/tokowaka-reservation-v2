// 設計105 S3 の W の検査の土台：GAS の書く関数を本物のソースから取り出して vm で動かし、Worker は本物（別スレッドの SQLite・_resv-bridge.mjs）
//   ★*.test.js ではない（run-all は直接走らせない）。会員・トレーナーの名前・ID は架空の値だけ
//   世界：カレンダー（B1・担当）・台帳のシート・Script Properties・ScriptLock の身代わり。知らない名前は「何も返さない関数」
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { randomUUID, createHash } from 'node:crypto';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar, writeLockSrc } from './_gas-lock-src.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const GAS = process.env.GAS_DIR || join(HERE, '../../gas');
export const LB = readFileSync(join(GAS, 'LineBooking.js'), 'utf8');
export const BR = readFileSync(join(GAS, 'BookingRules.js'), 'utf8');
export const CODE = readFileSync(join(GAS, 'コード.js'), 'utf8');
const section = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b); if (i < 0 || j < 0) throw new Error('節が無い: ' + a); return src.slice(i, j + b.length); };
export const S3_BASE = section(LB, '// ▼設計105 S3 の土台', '// ▲設計105 S3 の土台ここまで');
export const S3_W = section(LB, '// ▼設計105 S3 の W', '// ▲設計105 S3 の W ここまで');

//   1行の関数（function f() { … }）は1行だけ取り出す（pluckFn は次の「\n}」まで読む＝後ろの関数まで取り込んで身代わりを上書きする）
function pluck1(src, name) {
  const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[^\\n]*'));
  if (!m) throw new Error('見つからない: ' + name);
  const line = m[0].replace(/\/\/.*$/, '');
  return (line.split('{').length === line.split('}').length) ? m[0] : pluckFn(src, name);
}
export const B1 = 'b1cal';
export const TR = { B: { id: 'B', name: 'テスト 二郎', email: 'tcalB' }, A: { id: 'A', name: 'テスト 一郎', email: 'tcalA' } };
const jstFmt = (d, f) => {
  const j = new Date(d.getTime() + 9 * 3600000), p = (x) => String(x).padStart(2, '0');
  const Y = j.getUTCFullYear(), M = p(j.getUTCMonth() + 1), D = p(j.getUTCDate()), h = p(j.getUTCHours()), m = p(j.getUTCMinutes()), s = p(j.getUTCSeconds());
  if (f === 'yyyyMMddHHmmss') return `${Y}${M}${D}${h}${m}${s}`;
  if (f === 'yyyy/MM/dd HH:mm') return `${Y}/${M}/${D} ${h}:${m}`;
  if (f === 'yyyyMMddHHmm') return `${Y}${M}${D}${h}${m}`;
  return `${Y}-${M}-${D}`;
};

/**
 * o = { d1（startD1 の戻り）, props, remain（getBookableRemaining の戻り）, onCreate(calId, ev, world), ledgerThrows, fns:[足す関数名] }
 */
let WORLD_SEQ = 0;
export function makeWorld(o = {}) {
  const st = { owner: null, seq: (WORLD_SEQ += 1000),   // 予定 ID は世界をまたいで重ねない（同じ D1 を使い回す検査で b1_event_id がぶつからない）
    cals: { [B1]: [], tcalB: [], tcalA: [], '1fcal': [] }, ledger: [], fetched: [], notified: 0, cn: [], tc: [] };
  const props = Object.assign({ EDGE_URL: 'https://edge.example', EDGE_SECRET: 'test-secret', LB_RESV_MODE: 'd1',
    LB_RESV_CUTOVER: JSON.stringify({ dir: 'd1', step: 'done' }) }, o.props || {});
  const wrap = (calId, e) => ({
    getId: () => e.id, getTitle: () => e.title, getDescription: () => e.desc,
    getStartTime: () => new Date(e.s), getEndTime: () => new Date(e.e), isAllDayEvent: () => false,
    getTag: (k) => (k in e.tags ? e.tags[k] : null), setTag: (k, v) => { e.tags[k] = String(v); }, deleteTag: (k) => { delete e.tags[k]; },
    setDescription: (d) => { e.desc = String(d); }, setTitle: (t) => { e.title = String(t); }, setTime: (a, b) => { e.s = a.getTime(); e.e = b.getTime(); },
    deleteEvent: () => { if (o.deleteThrows) throw new Error('delete'); e.deleted = true; },
  });
  const cal = (id) => (st.cals[id] ? {
    getEvents: (f, t) => st.cals[id].filter((e) => !e.deleted && e.s < t.getTime() && e.e > f.getTime()).map((e) => wrap(id, e)),
    getEventById: (eid) => { const e = st.cals[id].find((x) => x.id === eid && !x.deleted); return e ? wrap(id, e) : null; },
    createEvent: (title, s, e, opt) => {
      const ev = { id: id + '_ev' + (++st.seq), title: String(title), s: s.getTime(), e: e.getTime(), desc: String((opt && opt.description) || ''), tags: {} };
      st.cals[id].push(ev);
      if (o.onCreate) o.onCreate(id, ev, st);
      return wrap(id, ev);
    },
  } : null);
  st.addEvent = (id, title, s, e, extra) => { const ev = Object.assign({ id: id + '_x' + (++st.seq), title, s, e, desc: '', tags: {} }, extra || {}); st.cals[id].push(ev); return ev; };
  st.live = (id) => st.cals[id].filter((e) => !e.deleted);
  const ledgerSheet = {
    getLastRow: () => st.ledger.length + 1, getLastColumn: () => 16,
    getRange: (r, c, nr, nc) => ({
      getValues: () => st.ledger.slice(r - 2, r - 2 + nr).map((row) => { const x = row.slice(c - 1, c - 1 + nc); while (x.length < nc) x.push(''); return x; }),
      getValue: () => (st.ledger[r - 2] || [])[c - 1],
      setValue: (v) => { st.ledger[r - 2][c - 1] = v; },
      setValues: (vs) => { if (o.ledgerThrows) throw new Error('ledger'); vs.forEach((row, i) => { if (!st.ledger[r - 2 + i]) st.ledger[r - 2 + i] = []; row.forEach((v, j) => { st.ledger[r - 2 + i][c - 1 + j] = v; }); }); },
    }),
    appendRow: (row) => { if (o.ledgerThrows) throw new Error('ledger'); st.ledger.push(row.slice()); },
  };
  const tcSheet = {
    getLastRow: () => st.tc.length + 1,
    getRange: (r, c, nr, nc) => ({
      getValues: () => st.tc.slice(r - 2, r - 2 + nr).map((row) => { const x = row.slice(c - 1, c - 1 + nc); while (x.length < nc) x.push(''); return x; }),
      setValues: (vs) => { if (o.tcThrows) throw new Error('tc'); vs.forEach((row, i) => row.forEach((v, j) => { st.tc[r - 2 + i][c - 1 + j] = v; })); },
      setValue: (v) => { if (o.tcThrows) throw new Error('tc'); st.tc[r - 2][c - 1] = v; },
    }),
    appendRow: (row) => { st.tc.push(row.slice()); },
  };
  const out = {
    String, Number, JSON, Math, Object, Array, Date, RegExp, Error, isFinite, isNaN, parseInt, parseFloat, console,
    Logger: { log: () => {} },
    LockService: { getScriptLock: () => ({ hasLock: () => st.owner === 'me', tryLock: () => { if (st.owner) return false; st.owner = 'me'; return true; },
      waitLock: () => { if (st.owner) throw new Error('timeout'); st.owner = 'me'; }, releaseLock: () => { if (st.owner === 'me') st.owner = null; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    Utilities: { formatDate: (d, tz, f) => jstFmt(d, f), getUuid: () => randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => Array.from(createHash('sha256').update(String(s), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)) },
    UrlFetchApp: { fetch: (url, opt) => {
      const path = String(url).replace(/^https?:\/\/[^/]+/, '');
      st.fetched.push({ path, body: JSON.parse(opt.payload) });
      if (o.fetchHook) { const h = o.fetchHook(path, JSON.parse(opt.payload), st); if (h) { if (h.throw) throw new Error('net'); return h; } }
      return o.d1.urlFetchApp().fetch(url, opt);
    } },
    CalendarApp: { getCalendarById: cal },
    CALENDAR_IDS: { CAPACITY_B1: B1, CAPACITY_1F: '1fcal', TRAINERS: [TR.A, TR.B] },
    SETTINGS: { SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90, TIMEZONE: 'Asia/Tokyo', GYM_NAME: 'テストジム' },
    LINE_BOOKING: { RESV_SHEET: 'line_reservations' },
    _lbProp: (k) => (k in props ? props[k] : null),
    _lbSheet: (n) => (n === 'line_reservations' ? ledgerSheet : n === 'transfer_credits' ? tcSheet : null),
    _lbEnsureResvSchema: () => ledgerSheet,
    _lbTrainerById: (id) => TR[id] || null,
    _lbBookingGate: () => ({ ok: true }), _lbBookingOpen: () => true, _lbBookingCfg: () => ({}), _lbHorizonGate: () => null,
    getBookableRemaining: () => (o.remain || { ok: true, packKind: 'normal', consumeType: 'monthly', monthlyType: '通常' }),
    _lbStripSama: (s) => String(s || '').replace(/様$/, ''),
    sanitizeCell: (v) => v,
    _lbNotifyReservation: () => { st.notified++; },
    _lbIsStaging: () => false,
    _lbHealMail: () => true,
    //   取消（cancelReservationLine）の外まわり：会員本人・記録のシート・ロックの後の付け足しは何もしない
    getCustomerByLine: (luid) => ({ row: 2, data: (() => { const d = new Array(30).fill(''); d[0] = 'verified'; return d; })() }),
    getTrainerByLine: () => (o.actorTrainer || null),
    _lbIsOwnerRole: (t) => !!(t && t.role === 'owner'),
    _lbCnReady: () => ({ ok: true, sheet: { appendRow: (row) => { st.cn.push(row.slice()); } } }),
    _lbCxlAfter: () => ({ relayed: false }),
    _lbResvLenCounted: () => 60,
    _lbTcreditSheet: () => ({ getLastRow: () => st.tc.length + 1, getRange: (r, c, nr, nc) => ({ getValues: () => st.tc.slice(r - 2, r - 2 + nr).map((x) => x.slice(c - 1, c - 1 + nc)) }),
      appendRow: (row) => { st.tc.push(row.slice()); } }),
  };
  out.SpreadsheetApp = { flush: () => {} };
  out._lbShownEndMs = (e) => e;
  out._lbTrainerMaySeeCustomer = () => true;
  out.MAP_COL = { AUTH_STATE: 1, CUSTOMER_ID: 2, NAME: 3, CONTRACT_STAT: 4, CONTRACT_TYPE: 5 };
  Object.assign(out, o.extra || {});
  const ctx = new Proxy(out, {
    has: () => true,
    get: (t, k) => {
      if (k in t) return t[k];
      if (typeof k === 'symbol' || k in globalThis) return globalThis[k];
      const f = function () { return undefined; };
      t[k] = f; return f;
    },
  });
  vm.createContext(ctx);
  const LB_FNS = ['_lbReserveCoreImpl', '_lbRsvJudgeCal', '_lbRsvTypePrefix', '_lbRsvTitles', '_lbRsvDesc', 'recordReservationLine', '_lbRecordLenCell',
    '_lbCheckTrainerAvailable', '_lbWithSama',
    'cancelReservationLine', '_lbCxlExpect', '_lbCxlNormalize', '_lbCxlNormText', '_lbCnRow', '_lbParseResvDate', '_lbIsFreeCancelWindow',
    '_lbDeleteReservationEvents', '_lbConsumeReservationEvents', '_lbGrantTransferCredit', 'changeReservationLine', '_lbReserveCore',
    'undoSameDayCancel', '_lbSdcVerdict', '_lbSdcCreditRows', '_lbResIdOfNote', '_lbSdcDeleteConsumedEvent', '_lbNormName'].concat(o.fns || []);
  let src = 'var _LB_WS = null;\nvar _LB_WRITE_CUST = null;\n' + writeLockSrc(LB) + pluckVar(BR, 'LB_RESV_RULES_VER') + pluckVar(LB, 'LB_CN')
    + pluckVar(LB, 'LB_CXL_KEYS') + pluckVar(LB, 'LB_CXL_TRAINER_KEYS') + pluckVar(LB, 'LB_CXL_NOTE_MAX') + pluckVar(LB, 'LB_TRANSFER_GRACE_DAYS') + pluckVar(LB, 'LB_TCREDIT_SHEET') + pluckVar(LB, 'LB_SDC_TAG') + pluckVar(LB, 'LB_SDC_MSG')
    + ['_lbBookTypePrefix', '_lbOverlaps', '_lbEventOverlaps'].map((n) => pluckFn(BR, n)).join('\n')
    + ['_lbIsBusyTitle', 'isShiftEvent'].map((n) => pluckFn(CODE, n)).join('\n')
    + LB_FNS.concat(['_lbCnCol']).map((n) => pluck1(LB, n)).join('\n') + '\n' + S3_BASE + '\n' + S3_W + '\n';
  vm.runInContext(src, ctx);
  ctx.LB_RESV_D1_READY = true;   // 検査では d1 にしてよい（本番は W・R の全部の配線まで偽＝gas-resv-inventory T1-7）
  return { ctx, st, props, out };
}
export const shift = (st, calId, s, e) => st.addEvent(calId, '出勤', s, e);
export const statOf = (props) => { try { const o = JSON.parse(props.LB_RESV_STAT || '{}'); const k = Object.keys(o).sort().pop(); return o[k] || {}; } catch (e) { return {}; } };
