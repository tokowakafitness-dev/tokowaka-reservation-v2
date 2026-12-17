// 設計105 S3 の検査の共通の土台：会員3人（月額4回×2・ペアのチケット10枚）・truth=d1・世代は新しい（source=built=3・covers=dirty）
//   ★*.test.js ではない（run-all は直接走らせない）。会員・トレーナーの ID は架空の値だけ
import { makeEnv } from './karte-sqlite-env.mjs';
import worker from '../src/index.js';
import { RESV_RULES_VER } from '../src/routes/resv-confirm.js';

export const COLS = { name: 1, type: 2, course: 5, freq: 8, ticket: 6, start: 10, end: 11, carry: -1, carryCap: 20, phone: 15, method: 16, trainer: 3,
               custId: -1, ticketPrice: 19, packId: -1, normalPrice: 17 };
export const jst = (y, m, d, h = 12, mi = 0) => Date.UTC(y, m - 1, d, h - 9, mi);
function crow(o) {
  const r = new Array(23).fill('');
  r[COLS.name] = 'X'; r[COLS.type] = o.type || '通常'; r[COLS.method] = o.method || '月額';
  if (o.freq != null) r[COLS.freq] = o.freq;
  if (o.ticket != null) r[COLS.ticket] = o.ticket;
  return r;
}
export const NOW = Date.now();
// 来月（JST）の d 日 h 時
export const nm = (() => { const d = new Date(NOW + 9 * 3600000); let y = d.getUTCFullYear(), m = d.getUTCMonth() + 2; if (m > 12) { m = 1; y++; } return { y, m }; })();
export const at = (d, h = 12, mi = 0) => jst(nm.y, nm.m, d, h, mi);
export const thisMonth = (() => { const d = new Date(NOW + 9 * 3600000); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); })();

export function fresh() {
  const env = makeEnv(); env.SHARED_SECRET = 's';
  return seedS3(env);
}
/** 既にある env（_resv-d1-thread.mjs の別スレッドの D1 など）に同じ会員3人を入れる */
export function seedS3(env) {
  const db = env._db;
  db.prepare("INSERT INTO calc_meta (key, payload) VALUES ('contract_cols', ?)").run(JSON.stringify({ cols: COLS, headers: [] }));
  const contract = (cid, row) => db.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?,?,?,?,?,?)')
    .run(cid + '#0', cid, 2, JSON.stringify(row), jst(nm.y, nm.m, 1, 0), null);
  contract('M001', crow({ freq: 4 }));                                         // 月額 4回（来月から）
  contract('M002', crow({ freq: 4 }));
  db.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?,?,?,?,?,?)')
    .run('M003#0', 'M003', 2, JSON.stringify(crow({ method: 'チケット', type: 'ペア', ticket: 10 })), jst(nm.y, nm.m, 1, 0), jst(nm.y + 1, nm.m, 1, 0));
  for (const cid of ['M001', 'M002', 'M003']) {
    db.prepare('INSERT INTO member_opening (customer_id, payload, synced_at) VALUES (?, ?, ?)').run(cid, JSON.stringify({ recordsFrom: thisMonth }), NOW);
    db.prepare(`INSERT INTO customer_sync_version (customer_id, source_version, built_version, dirty_seq, built_covers_seq, built_rev)
      VALUES (?, 3, 3, 5, 5, 1)`).run(cid);
  }
  for (const k of ['calcContracts', 'calcReservations', 'opening']) db.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1)').run(k, NOW);
  db.exec("UPDATE booking_meta SET truth = 'd1', changed_at = 1 WHERE id = 1");
  return env;
}
export async function post(env, path, body, secret = 's') {
  const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { 'X-Ingest-Secret': secret }, body: JSON.stringify(body) }), env, {});
  const j = await res.json();
  return Object.assign({ _status: res.status }, j);
}
let opSeq = 0;
export const newOp = () => 'G0000000-0000-4000-8000-' + String(++opSeq).padStart(12, '0');
export function reserve(o = {}) {
  return Object.assign({ op: 'reserve', opId: newOp(), actor: 'customer', customerId: 'M001', rulesVer: RESV_RULES_VER,
    trainerId: 'B', startAt: at(5), sessionMin: 60, bookType: '通常', attendeeCount: 1, channel: 'line' }, o);
}
export const q = (env, sql, ...a) => env._db.prepare(sql).all(...a).map((r) => Object.assign({}, r));
export const n1 = (env, sql, ...a) => Number(Object.values(env._db.prepare(sql).get(...a))[0]);
export const snap = (env) => ['bookings', 'booking_ops', 'booking_outbox', 'reservation_allocations', 'monthly_quota', 'booking_transfer_credits']
  .map((t) => n1(env, `SELECT COUNT(*) FROM ${t}`)).join(',') + '|' + n1(env, 'SELECT IFNULL(SUM(used),0) FROM monthly_quota')
  + '|' + n1(env, 'SELECT rev FROM booking_member_rev WHERE customer_id = ? UNION ALL SELECT -1 LIMIT 1', 'M001');

