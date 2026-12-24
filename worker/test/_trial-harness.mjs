// 設計90 段1〜3 の検査の共通の土台：本物の GAS のソース（LineBooking.js の TRIAL_BEGIN〜TRIAL_END と、使う部品）を vm で動かし、
//   シート・カレンダー・LINE・時計・ロック・Script Property・キャッシュだけを身代わりにする
//   ★値は架空（名前・電話・LINE ID・カレンダー ID）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { writeLockSrc } from './_gas-lock-src.js';

process.env.TZ = 'Asia/Tokyo';
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
export const CODE = readFileSync(join(ROOT, 'gas/コード.js'), 'utf8');
export const RULES = readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8');
export const NUDGE = readFileSync(join(ROOT, 'gas/Nudge.js'), 'utf8');
export const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');

export function pluck(src, name) {
  const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
export function pluckVar(src, name) {
  const m = src.match(new RegExp('\\nvar ' + name + ' = [\\s\\S]*?;\\n'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
export const TRIAL_SRC = (() => {
  const m = LB.match(/\/\/ ===== TRIAL_BEGIN =====[\s\S]*?\/\/ ===== TRIAL_END =====/);
  if (!m) throw new Error('TRIAL の区画が見つからない');
  return m[0];
})();

export const H = 3600000, MIN = 60000, DAY = 86400000;
export const jst = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - 9 * H;

// ---------------------------------------------------------------- 身代わり
function makeSheet(name, rows, w) {
  const data = rows.map((r) => r.slice());
  const sh = {
    name, data,
    getLastRow: () => data.length,
    getLastColumn: () => data.reduce((a, r) => Math.max(a, r.length), 0),
    getRange(r, c, nr = 1, nc = 1) {
      return {
        getValues: () => { if (w.fail.sheetRead) throw new Error('read failed'); const out = []; for (let i = 0; i < nr; i++) { const row = data[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); } return out; },
        setValues: (v) => { if (w.fail.sheetWrite) throw new Error('write failed'); for (let i = 0; i < nr; i++) { if (!data[r - 1 + i]) data[r - 1 + i] = []; for (let j = 0; j < nc; j++) data[r - 1 + i][c - 1 + j] = v[i][j]; } },
      };
    },
    appendRow: (row) => { if (w.fail.sheetWrite) throw new Error('write failed'); data.push(row.slice()); },
    setFrozenRows: () => {},
  };
  return sh;
}
let EVSEQ = 0;
function makeCal(id, w) {
  const evs = [];
  const cal = {
    id, evs,
    createEvent(title, s, e, opt) {
      if (w.fail.create && w.fail.create(id, title)) throw new Error('create failed');
      const ev = makeEv(cal, title, s.getTime(), e.getTime(), (opt && opt.description) || ''); evs.push(ev); return ev;
    },
    getEvents(s, e) { return evs.filter((x) => !x._deleted && x._s < e.getTime() && x._e > s.getTime()); },
    getEventById(eid) { return evs.find((x) => !x._deleted && x._id === String(eid)) || null; },
  };
  function makeEv(c, title, s, e, desc) {
    const ev = {
      _id: 'EV' + (++EVSEQ) + '@' + id, _t: title, _d: desc, _s: s, _e: e, _deleted: false, _tags: {},
      getTag: (k) => (k in ev._tags ? ev._tags[k] : null), setTag: (k, v) => { ev._tags[k] = String(v); },
      getId: () => ev._id, getTitle: () => ev._t, getDescription: () => ev._d,
      getStartTime: () => new w.FakeDate(ev._s), getEndTime: () => new w.FakeDate(ev._e),
      setTitle: (t) => { if (w.fail.set && w.fail.set(id, 'title', ev)) throw new Error('set failed'); ev._t = t; },
      setDescription: (d) => { if (w.fail.set && w.fail.set(id, 'desc', ev)) throw new Error('set failed'); ev._d = d; },
      //   設計119：その場で動かす（予定 ID は変わらない）。w.fail.setTime(id, ev, s, e) が 'throw' なら例外・'noop' なら黙って動かない
      setTime: (s, e) => { const f = w.fail.setTime && w.fail.setTime(id, ev, s.getTime(), e.getTime()); if (f === 'throw' || f === true) throw new Error('setTime failed'); if (f === 'noop') return ev; ev._s = s.getTime(); ev._e = e.getTime(); return ev; },
      deleteEvent: () => { if (w.fail.del && w.fail.del(id, ev)) throw new Error('delete failed'); ev._deleted = true; },
    };
    return ev;
  }
  cal._make = (title, s, e, desc) => { const ev = makeEv(cal, title, s, e, desc || ''); evs.push(ev); return ev; };
  return cal;
}

export const TRAINERS = [
  { id: 'A', name: 'テスト 一郎', email: 'calA', sheetName: 'slots_a' },
  { id: 'B', name: '見本 二郎', email: 'calB', sheetName: 'slots_b' },
  { id: 'C', name: '仮名 三郎', email: 'calC', sheetName: 'slots_c' },
];
export const TR = {
  A: { trainerId: 'A', name: 'テスト 一郎', role: 'trainer' },
  B: { trainerId: 'B', name: '見本 二郎', role: 'trainer' },
  C: { trainerId: 'C', name: '仮名 三郎', role: 'trainer' },
  O: { trainerId: 'A', name: 'テスト 一郎', role: 'owner' },
};
export const LINE_OF = { A: 'U0000000000000000000000000000000a', B: 'U0000000000000000000000000000000b', C: 'U0000000000000000000000000000000c' };

/** 世界を作る。o.now（ms）・o.props・o.members（[{line, cid, phone, stat}]） */
export function world(o = {}) {
  const w = { resv: [], now: o.now || jst(2026, 12, 7, 10, 0), props: new Map(Object.entries(Object.assign({ LINE_MESSAGING_TOKEN: 'tok-test' }, o.props || {}))), cache: new Map(), fail: {}, logs: [], pushes: [], fetches: [], lockBusy: false, held: false, calsync: 0, posts: [] };
  w.FakeDate = class extends Date { constructor(...a) { if (a.length) super(...a); else super(w.now); } static now() { return w.now; } };
  w.ss = { sheets: new Map(), getSheetByName(n) { return this.sheets.get(n) || null; }, insertSheet(n) { const s = makeSheet(n, [], w); this.sheets.set(n, s); return s; } };
  w.cals = { B1: makeCal('B1', w), calA: makeCal('calA', w), calB: makeCal('calB', w), calC: makeCal('calC', w), F1: makeCal('F1', w) };
  w.closed = o.closed === undefined ? null : o.closed;   // billing の numbers_closed の1行目（null＝シートが無い）
  w.contractSs = { getSheetByName: (n) => (n === 'numbers_closed' && w.closed ? { getRange: () => ({ getValues: () => [w.closed] }) } : null) };
  const members = (o.members || []).map((m) => { const r = new Array(14).fill(''); r[0] = m.line || ''; r[1] = m.cid; r[2] = 'テスト 会員'; r[3] = m.phone || ''; r[6] = m.stat || 'active'; r[7] = m.auth || 'verified'; return r; });
  w.mapSheet = makeSheet('customer_line_map', [new Array(14).fill('h')].concat(members), w);   // 1行目は見出し
  w.pushCode = () => 200;

  const ctx = {
    console, JSON, Math, Object, Array, String, Number, RegExp, Error, isNaN, isFinite, parseInt, Boolean,
    Date: w.FakeDate,
    Logger: { log: (s) => w.logs.push(String(s)) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (w.props.has(k) ? w.props.get(k) : null), setProperty: (k, v) => { w.props.set(k, String(v)); }, deleteProperty: (k) => { w.props.delete(k); } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (w.cache.has(k) ? w.cache.get(k) : null), put: (k, v) => { w.cache.set(k, String(v)); }, remove: (k) => w.cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ hasLock: () => w.held, tryLock: () => { if (w.lockBusy) return false; w.held = true; w.lockCount = (w.lockCount || 0) + 1; return true; }, releaseLock: () => { w.held = false; }, waitLock: () => { w.held = true; } }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => Array.from(createHash('sha256').update(String(s), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      getUuid: () => randomUUID(),
      computeHmacSha256Signature: (v, k) => Array.from(createHmac('sha256', String(k)).update(String(v), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      formatDate: (d, tz, pat) => { const x = new Date(d.getTime() + 9 * H); const p = (n) => String(n).padStart(2, '0'); return pat.replace('yyyy', x.getUTCFullYear()).replace('MM', p(x.getUTCMonth() + 1)).replace('dd', p(x.getUTCDate())).replace('HH', p(x.getUTCHours())).replace('mm', p(x.getUTCMinutes())).replace('ss', p(x.getUTCSeconds())); },
      sleep: () => {},
    },
    CalendarApp: { getCalendarById: (id) => w.cals[id] || null },
    SpreadsheetApp: { openById: (id) => { if (w.fail.contractOpen) throw new Error('open failed'); return w.contractSs; } },
    UrlFetchApp: { fetch: (url, opt) => { if (o.d1 && /\/resv\//.test(String(url))) { w.resv.push(String(url).replace(/^https?:\/\/[^/]+/, '')); if (w.fail.resv && w.fail.resv(String(url), JSON.parse(opt.payload))) throw new Error('net'); return o.d1.urlFetchApp().fetch(url, opt); }
      const b = JSON.parse(opt.payload); w.fetches.push({ url, to: b.to, text: (b.messages && b.messages[0] && b.messages[0].text) || '', n: (b.messages || []).length }); const c = w.pushCode(b.to); return { getResponseCode: () => c, getContentText: () => (c === 200 ? '{}' : '{"message":"x"}') }; } },
    SETTINGS: { SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90, TIMEZONE: 'Asia/Tokyo', GYM_NAME: 'テストジム', GYM_ADDRESS: '架空の住所1-2-3' },
    CALENDAR_IDS: { CAPACITY_B1: 'B1', CAPACITY_1F: 'F1', TRAINERS },
    LINE_CONFIG: { TOKEN: 'tok-legacy', GROUP_ID: 'Cgroup0000' },
    _lbSs: () => w.ss,
    _lbSheet: (n) => (n === 'customer_line_map' ? w.mapSheet : w.ss.getSheetByName(n)),
    _lbIsStaging: () => false,
    _lbScheduleCalSync: () => { w.calsync++; return true; },
    getTrainerLineId: (id) => LINE_OF[id] || '',
    _lbHealOwnerIds: () => ({ ok: true, ids: ['U00000000000000000000000000000own'] }),
    _lbPush: (to, text, purpose) => { const r = ctx._lbPushOnce(to, text, { purpose }); w.pushes.push({ to, text, purpose, ok: r.ok }); return r.ok; },
    _lbNumbersPost: (path, body) => { w.posts.push({ path, body }); if (w.fail.post) throw new Error('post failed'); return w.postReply ? w.postReply(body) : { success: true, accepted: body.rows.map((r) => ({ id: r.trial_id, rev: r.rev })) }; },
    getCustomerByLine: (line) => { const r = members.find((m) => m[0] === line); return r ? { row: 2, data: r } : null; },
    _lbResvGate: () => ({ mode: 'ledger' }),   // 設計105 S3：ledger の経路（d1 は gas-resv-s3-*.test.js）
    _lbResvCount: () => {},   // 設計105 S3 の数（o.d1 のときは本物で置き換わる）
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const parts = [
    pluckVar(LB, 'LINE_BOOKING'), pluckVar(LB, 'MAP_COL'), pluckVar(LB, '_LB_PUSH_LAST_MS'), pluckVar(LB, 'LB_PUSH_MIN_GAP_MS'), pluckVar(LB, 'LB_ADMIN_TAKEN'),
    writeLockSrc(LB),
    ...['_lbProp', '_lbNormPhone', '_lbWithSama', '_lbStripSama', '_lbTrainerById', '_lbIsOwnerRole', '_lbAdminSlotGuard', '_lbAdminB1Busy', '_lbAdminSlotKind', '_lbPushOnce', '_lbPushCode', '_lbPushBody', '_lbAdminSanitize'].map((n) => pluck(LB, n)),
    ...['_lbJstParts', '_lbJstMs', '_lbNormTok', '_lbOverlaps', '_lbEventOverlaps', '_lbClassifyBooking'].map((n) => pluck(RULES, n)),
    pluck(CODE, 'sanitizeCell'), pluck(CODE, '_lbIsBusyTitle'), pluck(LB, '_lbResvRefuseUnlessLedger'),
    pluck(NUDGE, '_lbNudgeLiffUrl'),
    TRIAL_SRC,
  ];
  vm.runInContext(parts.join('\n'), ctx);
  //   設計105 S3：o.d1（_resv-bridge.mjs の startD1）を渡すと、本物の S3 の土台と W の部品を読み、/resv/* を本物の Worker（SQLite）へ送る
  if (o.d1) {
    const sec = (a, b) => { const i = LB.indexOf(a), j = LB.indexOf(b); return LB.slice(i, j + b.length); };
    for (const [k, v] of Object.entries({ EDGE_URL: 'https://edge.example', EDGE_SECRET: 'test-secret', LB_RESV_MODE: o.resvMode || 'd1',
      LB_RESV_CUTOVER: o.resvMode === 'ledger' ? '' : JSON.stringify({ dir: 'd1', step: 'done' }) })) if (!w.props.has(k)) w.props.set(k, v);
    delete ctx._lbResvGate;
    vm.runInContext([pluckVar(RULES, 'LB_RESV_RULES_VER'), '_lbHealMail = function () { return true; };',
      sec('// ▼設計105 S3 の土台', '// ▲設計105 S3 の土台ここまで'), sec('// ▼設計105 S3 の W', '// ▲設計105 S3 の W ここまで'), 'LB_RESV_D1_READY = true;'].join('\n'), ctx);
  }
  w.ctx = ctx;
  w.run = (src) => vm.runInContext(src, ctx);
  w.on = (k, v) => w.props.set(k, v == null ? 'on' : v);
  w.sheet = (n) => w.ss.getSheetByName(n);
  w.rows = (n) => { const s = w.sheet(n); if (!s) return []; const head = s.data[0]; return s.data.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]]))); };
  w.log = () => w.rows('trial_log');
  w.tickets = () => w.rows('entry_tickets');
  w.notices = () => w.rows('trial_notices');
  w.live = (cal) => w.cals[cal].evs.filter((e) => !e._deleted);
  return w;
}

/** 招待を作って鍵（URL の inv）を返す。開始は既定で翌々日の 14:00 */
export function makeInvite(w, o = {}) {
  w.on('LB_TRIAL_INVITE', o.mode || 'on');
  const start = o.start || jst(2026, 12, 9, 14, 0);
  const res = w.ctx.trialInviteCreate(o.by || TR.A, { trainerId: o.trainerId || 'A', startISO: new Date(start).toISOString() });
  const inv = res && res.url ? String(res.url).split('?inv=')[1] : '';
  return { res, inv, start };
}
export const USER = 'U00000000000000000000000000000u01', USER2 = 'U00000000000000000000000000000u02';
export const NAME = { lastName: '甲野', firstName: '太郎', phone: '090-0000-0000' };

export function counter() {
  let pass = 0, fail = 0;
  const ok = (name, cond, why) => { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } };
  const done = (label) => { console.log(`${fail ? '❌' : '✅'} ${label}: ${pass} passed / ${fail} failed`); if (fail) process.exit(1); };
  return { ok, done };
}
