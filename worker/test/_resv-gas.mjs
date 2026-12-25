// 設計69 S2 の検査の土台：gas/PushToEdge.js の RESVTRUTH の節を、本物のソースから取り出して vm で動かす
//   ★会員・トレーナーの名前・ID は架空の値だけ
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { createHash, randomUUID } from 'node:crypto';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
export const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
export const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
export const EJ = readFileSync(join(ROOT, 'gas/EdgeJob.js'), 'utf8');
export const SECTION = PE.slice(PE.indexOf('// ===== RESVTRUTH:BEGIN ====='), PE.indexOf('// ===== RESVTRUTH:END ====='));

const signed = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
export const B1 = 'b1cal@group.calendar.google.com';
export const TRAINERS = [{ id: 'A', name: 'テスト 一郎', email: 'tcalA' }, { id: 'B', name: 'テスト 二郎', email: 'tcalB' }];

/** 予定の身代わり */
export function ev(o) {
  const tags = Object.assign({}, o.tags || {});
  return { _o: o, _tags: tags,
    getId: () => o.id, getTitle: () => o.title || '', getDescription: () => o.desc || '',
    getStartTime: () => new Date(o.s), getEndTime: () => new Date(o.e), isAllDayEvent: () => false,
    getTag: (k) => (k in tags ? tags[k] : null), setTag: (k, v) => { tags[k] = String(v); }, deleteTag: (k) => { delete tags[k]; } };
}
function sheet(vals, cols) {
  return { getLastRow: () => (vals ? vals.length + 1 : 1), getLastColumn: () => cols,
    getRange: (r, c, nr, nc) => ({ getValues: () => vals.slice(r - 2, r - 2 + nr).map((row) => { const x = row.slice(c - 1, c - 1 + nc); while (x.length < nc) x.push(''); return x; }) }) };
}
/**
 * world = { ledger:[[15]], tc:[[6]]|null, cn:[[14]]|null, cals:{ [calId]: [ev] }, seq, props }
 * d1 = startD1() の戻り
 */
export function makeGas(world, d1) {
  const props = Object.assign({ EDGE_URL: 'https://edge.example', EDGE_SECRET: 'test-secret' }, world.props || {});
  const ctx = {
    Date, Math, String, Number, isFinite, isNaN, Object, Array, JSON, RegExp, Error,
    Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, v) => signed(createHash('sha256').update(typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.map((b) => (b + 256) % 256))).digest()),
      newBlob: (s) => ({ getBytes: () => signed(Buffer.from(String(s), 'utf8')) }),
      formatDate: (d, tz, f) => { const j = new Date(d.getTime() + 9 * 3600000).toISOString(); return f === 'yyyyMMddHHmmss' ? j.slice(0, 19).replace(/[-T:]/g, '')
        : f === 'yyyy/MM/dd HH:mm' ? j.slice(0, 16).replace(/-/g, '/').replace('T', ' ') : j; },
      getUuid: () => randomUUID(),
    },
    UrlFetchApp: d1 ? d1.urlFetchApp() : { fetch() { throw new Error('no d1'); } },
    CalendarApp: { getCalendarById: (id) => (world.cals && world.cals[id] ? { getEvents: (f, t) => world.cals[id].filter((e) => e._o.s < t.getTime() && e._o.e > f.getTime()) } : null) },
    CALENDAR_IDS: { CAPACITY_B1: B1, CAPACITY_1F: '1fcal', TRAINERS },
    SETTINGS: { SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90, TIMEZONE: 'Asia/Tokyo' },
    LINE_BOOKING: { RESV_SHEET: 'line_reservations' },
    LB_TCREDIT_SHEET: 'transfer_credits',
    _lbSheet: (n) => (n === 'line_reservations' ? (world.ledger ? sheet(world.ledger, 15) : null)
      : n === 'transfer_credits' ? (world.tc ? sheet(world.tc, 6) : null)
      : n === 'cancel_notes' ? (world.cn ? sheet(world.cn, 14) : null) : null),
    _edgeProp: (k) => (k in props ? props[k] : ''),
    _lbDwCurrentSeqInLock: () => (typeof world.seq === 'function' ? world.seq() : (world.seq || 0)),
  };
  vm.createContext(ctx);
  const src = pluckVar(LB, 'LB_CN') + pluckFn(LB, '_lbParseResvDate') + pluckFn(LB, '_lbBookingHorizonEnd') + SECTION;
  vm.runInContext(src, ctx);
  return { ctx, props };
}
