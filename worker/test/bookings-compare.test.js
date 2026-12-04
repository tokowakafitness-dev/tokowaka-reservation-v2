// 設計69 S2 T9：作り直しの予約の入力を bookings から作る（④）。今の入力（calc_reservation_rows）と割当器の結果が一致するか
//   ★本物の SQLite。会員の名前・ID は架空の値だけ
import { makeEnv } from './karte-sqlite-env.mjs';
import worker from '../src/index.js';
import { loadCalcInput } from '../src/calc.js';
import { resvCalcSource, ledgerRowFromBooking } from '../src/lib/resv-input.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

const COLS = { name: 1, type: 2, course: 5, freq: 8, ticket: 6, start: 10, end: 11, carry: -1, carryCap: 20, phone: 15, method: 16, trainer: 3,
               custId: -1, ticketPrice: 19, packId: -1, normalPrice: 17 };
const jst = (y, m, d, h = 12) => Date.UTC(y, m - 1, d, h - 9);
function crow(o) {
  const r = new Array(23).fill('');
  r[COLS.name] = 'X'; r[COLS.type] = o.type || '通常'; r[COLS.method] = o.method || '月額';
  if (o.freq != null) r[COLS.freq] = o.freq;
  if (o.ticket != null) r[COLS.ticket] = o.ticket;
  return r;
}
// 台帳の形（col0 は ms・col10 は calc_reservation_rows と同じく Date の JSON＝ISO の文字）
function rrow(o) {
  const r = new Array(15).fill('');
  r[0] = o.ms; r[1] = ''; r[2] = o.cid; r[3] = 'U' + '0'.repeat(32); r[4] = o.tid || 'B'; r[5] = 'テスト 二郎';
  r[6] = o.st || 'consumed'; r[8] = o.rid == null ? '' : o.rid; r[9] = o.ch || 'line'; r[10] = new Date(jst(2026, 9, 1)).toISOString();
  r[11] = o.sid == null ? '' : o.sid; r[13] = o.bt || ''; r[14] = o.att == null ? '' : o.att;
  return r;
}
const members = {
  M001: { c: [{ row: crow({ freq: 4 }), s: jst(2026, 9, 1), e: null }],
          r: [1, 2, 3, 4, 5].map((d) => rrow({ ms: jst(2026, 10, d), cid: 'M001', rid: 'LM001_' + d, sid: 'SM001_' + d }))
            .concat([rrow({ ms: jst(2026, 10, 20), cid: 'M001', rid: 'LM001_c|当日消化取消', sid: 'SM001_c', st: 'consumed' })]) },
  M002: { c: [{ row: crow({ method: 'チケット', type: 'チケット', ticket: 5 }), s: jst(2026, 9, 1), e: jst(2027, 3, 1) }],
          r: [rrow({ ms: jst(2026, 10, 3), cid: 'M002', rid: 'LM002_1', sid: 'SM002_1' }), rrow({ ms: jst(2026, 11, 3), cid: 'M002', rid: 'LM002_2', sid: 'SM002_2' })] },
  M003: { c: [{ row: crow({ method: 'チケット', type: 'ペア', ticket: 10 }), s: jst(2026, 9, 1), e: jst(2027, 3, 1) }],
          r: [rrow({ ms: jst(2026, 10, 4), cid: 'M003', rid: 'LM003_1', sid: 'SM003_1', bt: 'ペア', att: 2 })] },
  M004: { c: [{ row: crow({ freq: 2 }), s: jst(2026, 9, 1), e: null }],
          r: [rrow({ ms: jst(2026, 10, 5), cid: 'M004', rid: 'LM004_1', sid: 'SM004_1' }), rrow({ ms: jst(2026, 10, 6), cid: 'M004', rid: 'LM004_t', sid: 'SM004_t', ch: 'transfer' })] },
  M005: { c: [{ row: crow({ freq: 4 }), s: jst(2026, 9, 1), e: null }],
          r: [rrow({ ms: jst(2026, 10, 7), cid: 'M005', rid: '', sid: 'SM005_only' }), rrow({ ms: jst(2026, 10, 8), cid: 'M005', rid: '', sid: '' })] },   // ID の無い行
  M006: { c: [{ row: crow({ freq: 4 }), s: jst(2026, 9, 1), e: null }],
          r: [rrow({ ms: jst(2026, 12, 2, 10), cid: 'M006', rid: 'LM006_f', sid: 'SM006_f', st: 'confirmed' }), rrow({ ms: jst(2026, 10, 9), cid: 'M006', rid: 'LM006_x|無料取消', sid: 'SM006_x', st: 'cancelled' })] },
};

async function post(env, path, body) {
  const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { 'X-Ingest-Secret': 's' }, body: JSON.stringify(body) }), env, {});
  return res.json();
}
function seed(env, now) {
  const db = env._db;
  db.prepare("INSERT INTO calc_meta (key, payload) VALUES ('contract_cols', ?)").run(JSON.stringify({ cols: COLS, headers: [] }));
  for (const [cid, m] of Object.entries(members)) {
    m.c.forEach((c, i) => db.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?,?,?,?,?,?)')
      .run(cid + '#' + i, cid, i + 2, JSON.stringify(c.row), c.s, c.e));
    m.r.forEach((r, i) => { if (r[6] === 'confirmed' || r[6] === 'consumed') db.prepare('INSERT INTO calc_reservation_rows (row_key, customer_id, row_json) VALUES (?,?,?)').run(cid + '#' + i, cid, JSON.stringify(r)); });
  }
  for (const k of ['calcContracts', 'calcReservations', 'opening']) db.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1) ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at').run(k, now);
}
// GAS の _lbResvLedgerCells と同じ形（col1/3/5 を空・col10 は getTime の文字）
function cells(r) {
  const c = r.slice(); c[1] = ''; c[3] = ''; c[5] = ''; c[10] = String(Date.parse(r[10]));
  return c;
}
const env = makeEnv(); env.SHARED_SECRET = 's';
const now = Date.now();
seed(env, now);
await post(env, '/resv/import', { runId: 'RCMP00001', start: true });
let rowNo = 2;
const rows = [];
for (const m of Object.values(members)) for (const r of m.r) rows.push({ rowNo: rowNo++, cells: cells(r) });
const imp = await post(env, '/resv/import', { runId: 'RCMP00001', part: 0, kind: 'ledger', rows, ctx: { sessionMin: 60, trialMin: 90 } });
ok('T9-0 取り込みが全部書ける', imp.success && imp.written === rows.length, JSON.stringify(imp));
await post(env, '/resv/import', { runId: 'RCMP00001', final: true, srcFp: 'd'.repeat(64), ledgerRows: rows.length, counts: {} });

const c1 = await post(env, '/resv/compare-calc', { offset: 0, limit: 50 });
ok('T9-1 ★calc_reservation_rows から と bookings から の割当器の結果が全員一致（ID の無い行・振替・ペア・チケット・当日消化を含む）',
   c1.success && c1.counts.match === 6 && c1.counts.diff === 0 && c1.counts.not_compared === 0, JSON.stringify(c1));
ok('T9-1b ★応答に顧客ID・予約IDが出ない', !/M00\d|LM00/.test(JSON.stringify(c1)));
const a = await loadCalcInput(env, 'M001', { source: 'ledger' }), b = await loadCalcInput(env, 'M001', { source: 'd1' });
ok('T9-2 d1 の入力も同じ数の session を割当器に渡す', a.ok && b.ok && a.sessions.length === b.sessions.length && a.sessions.length === 6, JSON.stringify([a.sessions && a.sessions.length, b.sessions && b.sessions.length]));
//   逆変換の status を1つ変える → 不一致
env._db.prepare("UPDATE bookings SET status = 'cancelled' WHERE reservation_id = 'LM001_3'").run();
const c2 = await post(env, '/resv/compare-calc', { offset: 0, limit: 50 });
ok('T9-3 1件の状態が違えば diff に出る（会員は伏せた鍵）', c2.counts.diff === 1 && Object.keys(c2.mm).length === 1, JSON.stringify(c2));
const save = (mm) => post(env, '/resv/check', { kind: 'compare', runId: 'RCMP00001', dataRev: c2.dataRev, seqStart: 1, seqEnd: 1, fpStart: 'd'.repeat(64), fpEnd: 'd'.repeat(64), nTotal: 6,
  counts: { match: 5, not_compared: 0, diff: 1 }, mm });
const s1 = await save(c2.mm);
ok('T9-4 1回だけの差は moved（一致と数えない・ok=0）', s1.ok === 0 && s1.counts.moved === 1 && s1.counts.mismatch === 0, JSON.stringify(s1));
const s2 = await save(c2.mm);
ok('T9-5 2回続けて同じ差なら mismatch', s2.ok === 0 && s2.counts.mismatch === 1, JSON.stringify(s2));
//   材料が古いと比べない
env._db.prepare("UPDATE sync_state SET synced_at = ? WHERE key = 'calcReservations'").run(now - 50 * 60000);
const c3 = await post(env, '/resv/compare-calc', { offset: 0, limit: 50 });
ok('T9-6 ★材料が45分より古いと not_compared（一致と数えない）', c3.counts.not_compared === 6 && c3.counts.match === 0, JSON.stringify(c3.counts));
//   B-9：出どころの切替
ok('T9-7 B-9 RESV_CALC_SOURCE が無い・知らない値は ledger、d1 のときだけ d1', resvCalcSource({}) === 'ledger' && resvCalcSource({ RESV_CALC_SOURCE: 'D1' }) === 'ledger' && resvCalcSource({ RESV_CALC_SOURCE: 'd1' }) === 'd1');
ok('T9-8 手書きの備考は |?other に戻し、割当器は予約IDを今と同じに読む', ledgerRowFromBooking({ reservation_id: 'LX', session_id: null, note_suffix: '?other', origin: 'ledger', status: 'consumed', start_at: 1, attendee_count: 1 })[8] === 'LX|?other');

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計69 ④ 比較 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
