// 設計69 S2 T1〜T5b：表の形（0041・0042）・CHECK・見張り（確定の batch の契約）・取り込みの借りる印・検査の保存・truth の切り替え
//   ★D1 の身代わりは制約を再現しない（MODEL §8）＝本物の SQLite（node:sqlite）に schema.sql と全 migration を流して通す
//   ★会員・トレーナーの ID は架空の値だけ
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { makeEnv } from './karte-sqlite-env.mjs';
import worker from '../src/index.js';
import {
  confirmHead, confirmStateChange, confirmAllocGuards, confirmQuotaGuards, confirmOverlapGuards, confirmOpsInsert, allocDigest, guardNameOf,
} from '../src/lib/booking-guard.js';
import { makeGas } from './_resv-gas.mjs';
import { BOOKING_UPSERT_SQL, BOOKING_COLS } from '../src/lib/booking-import.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIG = (f) => readFileSync(join(HERE, '../migrations', f), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

const H = 3600000;
const T0 = Date.UTC(2026, 11, 10, 1);   // 2026-12-10 10:00 JST
function bk(o) {
  return Object.assign({ reservation_id: 'R1', session_id: null, customer_id: 'C1', guest_name: null, trainer_id: 'B', start_at: T0, end_at: T0 + H, session_min: null,
    kind: 'normal', book_type: '', attendee_count: 1, status: 'booked', occupies_facility: 1, occupies_trainer: 1, consumes_quota: 1,
    payment_status: 'paid', legacy_derived: 0, channel: 'line', payment_flag: '', note_suffix: '', changed_to: null, recorded_at_raw: '',
    b1_event_id: null, trainer_event_id: null, source_calendar_id: null, external_event_id: null, origin: 'worker', import_run: null,
    created_at: 1, updated_at: 1, write_token: 'op0' }, o);
}
const COLS = Object.keys(bk({}));
function insSql(b) {
  const x = Object.assign({ alloc_key: b.session_id || b.reservation_id }, b);
  const cols = COLS.concat(['alloc_key']);
  return [`INSERT INTO bookings (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => x[c])];
}
function tryRun(db, sql, args) { try { db.prepare(sql).run(...(args || [])); return null; } catch (e) { return String(e.message); } }
async function batch(env, list) {
  try { await env.DB.batch(list.map(([q, a]) => env.DB.prepare(q).bind(...(a || [])))); return null; }
  catch (e) { return guardNameOf(e) || String(e.message); }
}
const n = (db, q, ...a) => Number(db.prepare(q).get(...a).n);

// ---------- T1 migration ----------
{
  const s41 = MIG('0041_booking_truth.sql'), s42 = MIG('0042_calendar_events_src_rid.sql');
  const stmts = s41.replace(/--[^\n]*/g, '').split(';').map((x) => x.trim()).filter(Boolean);
  ok('T1-1 ★0041 は CREATE … IF NOT EXISTS と INSERT OR IGNORE だけ（既存の表に ALTER しない）',
     stmts.every((x) => /^(CREATE (TABLE|UNIQUE INDEX|INDEX) IF NOT EXISTS|INSERT OR IGNORE INTO booking_meta)/.test(x)), stmts.filter((x) => !/^(CREATE|INSERT OR IGNORE)/.test(x)).join(' / ').slice(0, 200));
  ok('T1-2 0042 は calendar_events に1列を足す ALTER 1文だけ', /^ALTER TABLE calendar_events ADD COLUMN src_rid TEXT$/.test(s42.replace(/--[^\n]*/g, '').trim().replace(/;$/, '')));
  ok('T1-3 ★12/1 以降の同じ枠を一意にする索引は今回作らない（決定0218 Q-C・別の migration で形を確定）', !/ux_bk_trainer_slot|ux_bk_facility_slot/.test(s41.replace(/--[^\n]*/g, '')));
  const env = makeEnv();
  let e2 = null; try { env._db.exec(s41); } catch (e) { e2 = e.message; }
  ok('T1-4 0041 は2回流しても通る', e2 === null, e2);
  const m = env._db.prepare('SELECT * FROM booking_meta').all();
  ok('T1-5 切り替えの印は1行・ledger・data_rev 0', m.length === 1 && m[0].truth === 'ledger' && m[0].data_rev === 0);
  ok('T1-6 ★0009 の op_log には触れない', !/op_log/.test(s41.replace(/--[^\n]*/g, '')));
}

// ---------- T2 列の CHECK ----------
{
  const env = makeEnv(); const db = env._db;
  const bad = [
    ['trainer_id NULL', { trainer_id: null }],
    ['占有が両方0', { occupies_facility: 0, occupies_trainer: 0, trainer_id: '' }],
    ['残数を使うのに顧客が無い', { customer_id: null, consumes_quota: 1 }],
    ['表示名と顧客IDの両方', { guest_name: 'テスト 花子' }],
    ['external の片側だけ', { kind: 'external', external_event_id: 'e1' }],
    ['worker の行で payment_status unknown', { payment_status: 'unknown' }],
    ['worker の行で legacy_derived 1', { legacy_derived: 1 }],
    ['トレーナーを塞ぐのに trainer_id 空', { trainer_id: '' }],
    ['人数3', { attendee_count: 3 }],
    ['終わりが始まり以前', { end_at: T0 }],
    ['知らない状態', { status: 'confirmed' }],
  ];
  for (const [name, o] of bad) {
    const [q, a] = insSql(bk(Object.assign({ reservation_id: 'X' + name.length + Math.random().toString(36).slice(2, 6) }, o)));
    ok('T2 ' + name + ' は入らない', tryRun(db, q, a) !== null);
  }
  const [q0, a0] = insSql(bk({ reservation_id: 'GOOD' }));
  ok('T2 正しい行は入る', tryRun(db, q0, a0) === null);
  ok('T2 alloc_key は COALESCE(session_id, reservation_id) でなければ入らない',
     tryRun(db, `INSERT INTO bookings (${COLS.join(',')},alloc_key) VALUES (${COLS.map(() => '?').join(',')},?)`, COLS.map((c) => bk({ reservation_id: 'AK1', session_id: 'S9' })[c]).concat(['AK1'])) !== null);
  const [q1, a1] = insSql(bk({ reservation_id: 'AK2', session_id: 'GOOD' }));
  ok('T3b-x 別の行の reservation_id と session_id が同じ値なら alloc_key の一意で入らない', tryRun(db, q1, a1) !== null);
}

// ---------- T7 取り込みの UPSERT は origin が同じ行だけを更新する（B-2・B-11）----------
{
  const env = makeEnv(); const db = env._db;
  const [q, a] = insSql(bk({ reservation_id: 'W1', status: 'booked', payment_status: 'paid' })); db.prepare(q).run(...a);
  const imp = Object.assign(bk({ reservation_id: 'W1', status: 'cancelled', payment_status: 'unknown', legacy_derived: 1, origin: 'ledger', import_run: 'R', write_token: 'import:R' }), { alloc_key: 'W1' });
  db.prepare(BOOKING_UPSERT_SQL).run(...BOOKING_COLS.map((c) => imp[c]));
  const w = db.prepare("SELECT status, origin, payment_status FROM bookings WHERE reservation_id = 'W1'").get();
  ok('T7-6 ★取り込みの UPSERT は origin=worker の行を上書きしない（SQL の条件そのもの）', w.status === 'booked' && w.origin === 'worker' && w.payment_status === 'paid', JSON.stringify(w));
  const cal = Object.assign({}, imp, { reservation_id: 'L2', alloc_key: 'L2' });
  db.prepare(BOOKING_UPSERT_SQL).run(...BOOKING_COLS.map((c) => cal[c]));
  const cal2 = Object.assign({}, cal, { origin: 'calendar', status: 'booked' });
  db.prepare(BOOKING_UPSERT_SQL).run(...BOOKING_COLS.map((c) => cal2[c]));
  ok('T7-7 origin の違う同じ ID（ledger ⇔ calendar）は互いに上書きしない', db.prepare("SELECT origin, status FROM bookings WHERE reservation_id = 'L2'").get().origin === 'ledger');
}

// ---------- T3 見張り：重なり ----------
async function overlapCase(o) {
  const env = makeEnv(); const db = env._db;
  const [q, a] = insSql(bk({ reservation_id: 'A', write_token: 'opA' }));
  db.prepare(q).run(...a);
  const nb = bk(Object.assign({ reservation_id: 'NEW', write_token: 'opN' }, o));
  const why = await batch(env, [insSql(nb), ...confirmOverlapGuards(['NEW']),
    confirmOpsInsert({ op: 'opN', kind: 'reserve', actor: 'customer', cid: nb.customer_id, primaryRid: 'NEW', hash: 'h', result: '{}', now: 2 })]);
  return { why, left: n(db, "SELECT COUNT(*) AS n FROM bookings WHERE reservation_id = 'NEW'") + n(db, 'SELECT COUNT(*) AS n FROM booking_ops') };
}
{
  const t = await overlapCase({ start_at: T0 + H / 2, end_at: T0 + H * 1.5, occupies_facility: 0, customer_id: 'C2' });
  ok('T3-1 ★同じトレーナー 10:00-11:00 と 10:30-11:30 は TRAINER で batch ごと戻る（予約・ops が残らない）', t.why === 'TRAINER' && t.left === 0, JSON.stringify(t));
  const f = await overlapCase({ trainer_id: 'C', start_at: T0 + H / 2, end_at: T0 + H * 1.5, customer_id: 'C2' });
  ok('T3-2 ★別のトレーナーでも施設が重なれば FACILITY で戻る', f.why === 'FACILITY' && f.left === 0, JSON.stringify(f));
  const tr = await overlapCase({ trainer_id: 'C', start_at: T0 - H / 2, end_at: T0 + H, kind: 'trial', occupies_facility: 0, customer_id: 'C2' });
  ok('T3-3 体験90分の後ろ半分と重なれば戻る（施設を塞がない行でもトレーナーが違えば通る＝ここは通る）', tr.why === null, JSON.stringify(tr));
  const tr2 = await overlapCase({ start_at: T0 - H / 2, end_at: T0 + H, kind: 'trial', occupies_facility: 0, customer_id: 'C2' });
  ok('T3-3b 同じトレーナーの体験90分が後ろで重なれば TRAINER', tr2.why === 'TRAINER', JSON.stringify(tr2));
  const touch = await overlapCase({ start_at: T0 + H, end_at: T0 + 2 * H, customer_id: 'C2' });
  ok('T3-4 接するだけは重ならない（通る）', touch.why === null, JSON.stringify(touch));
}

// ---------- T3b 見張り：引当・残数 ----------
function quotaWorld() {
  const env = makeEnv(); const db = env._db;
  db.prepare(`INSERT INTO customer_sync_version (customer_id, source_version, built_version, dirty_seq, built_covers_seq) VALUES ('C1', 5, 5, 0, 0)`).run();
  db.prepare(`INSERT INTO monthly_quota (customer_id, month_key, quota, used, updated_at, built_version, overage, lent) VALUES ('C1', '2026-12', 1, 0, 1, 5, 0, 0)`).run();
  db.prepare(`INSERT INTO ticket_packs (pack_id, customer_id, kind, total, used, valid_from, valid_to, updated_at, built_version, opening_used) VALUES ('P1', 'C1', 'normal', 5, 0, 1, 9e12, 1, 5, 2)`).run();
  return { env, db };
}
async function confirmCase(opt) {
  const { env, db } = quotaWorld();
  const b = bk({ reservation_id: 'NEW', write_token: 'opN' }, opt.b || {});
  Object.assign(b, opt.b || {});
  const alloc = opt.alloc === undefined ? { reservationId: 'NEW', source: 'monthly', monthKey: '2026-12', packId: null, units: 1 } : opt.alloc;
  const list = [...confirmHead({ cid: 'C1', rev: 0, now: 2, srcVer: 5 }), insSql(b)];
  if (alloc) list.push([`INSERT INTO reservation_allocations (reservation_id, customer_id, source, month_key, pack_id, units, decided_at, resv_month) VALUES (?,?,?,?,?,?,?,?)`,
    [alloc.reservationId, 'C1', alloc.source, alloc.monthKey, alloc.packId, alloc.units, 2, '2026-12']]);
  const expectAllocs = opt.expectAllocs || (alloc ? [alloc] : []);
  list.push(...confirmAllocGuards({ cid: 'C1', delFrom: '2026-12', delTo: '2026-12', expectAllocDigest: allocDigest(expectAllocs), changed: ['NEW'] }));
  list.push(...confirmQuotaGuards({ cid: 'C1', gen: 5, months: [Object.assign({ month_key: '2026-12', used: alloc && alloc.source === 'monthly' ? 1 : 0, lent: 0, overage: 0 }, opt.month || {})],
    packs: [Object.assign({ pack_id: 'P1', used: alloc && alloc.source === 'ticket' ? 1 : 0, opening_used: 2 }, opt.pack || {})], quotaRows: 1, packRows: 1 }));
  list.push(...confirmOverlapGuards(['NEW']));
  list.push(confirmOpsInsert({ op: 'opN', kind: 'reserve', actor: 'customer', cid: 'C1', primaryRid: 'NEW', hash: 'h', result: '{}', now: 2 }));
  if (opt.before) opt.before(db);
  const why = await batch(env, list);
  const left = n(db, 'SELECT COUNT(*) AS n FROM booking_ops') + n(db, "SELECT COUNT(*) AS n FROM reservation_allocations") + n(db, "SELECT COUNT(*) AS n FROM bookings WHERE reservation_id='NEW'");
  return { why, left, rev: (db.prepare("SELECT rev FROM booking_member_rev WHERE customer_id='C1'").get() || {}).rev };
}
{
  const setD1 = (db) => db.prepare("UPDATE booking_meta SET truth = 'd1'").run();
  const good = await confirmCase({ before: setD1 });
  ok('T3b-0 正しい確定（月額の引当1・used の期待1）は通る・版が1つ進む', good.why === null && good.rev === 1, JSON.stringify(good));
  const noAlloc = await confirmCase({ before: setD1, alloc: null });
  ok('T3b-1 ★paid の残数を使う予約に引当が無ければ ALLOC で戻る（何も残らない）', noAlloc.why === 'ALLOC' && noAlloc.left === 0, JSON.stringify(noAlloc));
  const over = await confirmCase({ before: (db) => { setD1(db); db.prepare("UPDATE monthly_quota SET used = 1").run(); } });
  ok('T3b-2 ★残り0の月額に無理に引当を作ると used が期待と違い QUOTA で戻る', over.why === 'QUOTA' && over.left === 0, JSON.stringify(over));
  const tk = await confirmCase({ before: setD1, alloc: { reservationId: 'NEW', source: 'ticket', monthKey: null, packId: 'P1', units: 1 }, pack: { used: 0 } });
  ok('T3b-3 チケットの used が期待（opening_used を含めない）と違えば QUOTA', tk.why === 'QUOTA', JSON.stringify(tk));
  const tkOk = await confirmCase({ before: setD1, alloc: { reservationId: 'NEW', source: 'ticket', monthKey: null, packId: 'P1', units: 1 } });
  ok('T3b-3b チケットの正しい引当は通る（opening_used は別に比べる）', tkOk.why === null, JSON.stringify(tkOk));
  const tf = await confirmCase({ before: setD1, b: { kind: 'transfer', consumes_quota: 0 }, alloc: { reservationId: 'NEW', source: 'transfer', monthKey: null, packId: null, units: 1 } });
  ok('T3b-4 振替の正しい引当（kind=transfer・consumes_quota=0）は通る', tf.why === null, JSON.stringify(tf));
  const tfBad = await confirmCase({ before: setD1, alloc: { reservationId: 'NEW', source: 'transfer', monthKey: null, packId: null, units: 1 } });
  ok('T3b-5 通常の予約に振替の引当は ALLOC', tfBad.why === 'ALLOC', JSON.stringify(tfBad));
  const dig = await confirmCase({ before: setD1, expectAllocs: [] });
  ok('T3b-6 引当の集合が割当器の答えと違えば ALLOC', dig.why === 'ALLOC', JSON.stringify(dig));
  const unpaid = await confirmCase({ before: setD1, b: { payment_status: 'unpaid' }, alloc: null, month: { used: 0 } });
  ok('T3b-7 unpaid の超過（引当なし）は通る（used は増えない）', unpaid.why === null, JSON.stringify(unpaid));
  const ledgerTruth = await confirmCase({});
  ok('T4-0 truth が ledger のあいだ確定は TRUTH で戻る', ledgerTruth.why === 'TRUTH', JSON.stringify(ledgerTruth));
  const stale = await confirmCase({ before: (db) => { setD1(db); db.prepare("UPDATE customer_sync_version SET dirty_seq = 3").run(); } });
  ok('T5b-f 鮮度：covers < dirty なら FRESH', stale.why === 'FRESH', JSON.stringify(stale));
  const src = await confirmCase({ before: (db) => { setD1(db); db.prepare("UPDATE customer_sync_version SET source_version = 6").run(); } });
  ok('T5b-f2 鮮度：source が進んでいたら FRESH', src.why === 'FRESH', JSON.stringify(src));
}

// ---------- T3c 状態・T4 版・T5 最後の砦 ----------
{
  const env = makeEnv(); const db = env._db;
  db.prepare("UPDATE booking_meta SET truth = 'd1'").run();
  db.prepare(`INSERT INTO customer_sync_version (customer_id, source_version, built_version, dirty_seq, built_covers_seq) VALUES ('C1', 5, 5, 0, 0)`).run();
  const [q, a] = insSql(bk({ reservation_id: 'OLD', write_token: 'op0' })); db.prepare(q).run(...a);
  const cancel = (op, rev) => batch(env, [...confirmHead({ cid: 'C1', rev, now: 3, srcVer: 5 }),
    ...confirmStateChange({ oldRid: 'OLD', newStatus: 'cancelled', suffix: '|無料取消', toRid: null, now: 3, op, cid: 'C1', expectStart: T0 }),
    confirmOpsInsert({ op, kind: 'cancel', actor: 'customer', cid: 'C1', primaryRid: 'OLD', hash: 'h', result: '{}', now: 3 })]);
  ok('T3c-1 1本目の取消は通る（初回は版の行が無くても通る）', (await cancel('opC1', 0)) === null);
  ok('T3c-2 ★2本目の取消は STATE で戻る（changes=0 で黙って通らない）', (await cancel('opC2', 1)) === 'STATE');
  ok('T4-1 ★期待の版が古い要求は REV で戻る', (await cancel('opC3', 0)) === 'REV');
  ok('T4-2 戻った要求は版を進めていない', db.prepare("SELECT rev FROM booking_member_rev WHERE customer_id='C1'").get().rev === 1);
  //   最後の砦：この batch で書いていない古い行が在るだけでは通らない
  const why = await batch(env, [...confirmHead({ cid: 'C1', rev: 1, now: 4, srcVer: 5 }),
    confirmOpsInsert({ op: 'opX', kind: 'reserve', actor: 'customer', cid: 'C1', primaryRid: 'OLD', hash: 'h', result: '{}', now: 4 })]);
  ok('T5-1 ★同じIDの古い行が在るだけ（この batch で書いていない）なら ops の NOT NULL で戻る', /NOT NULL/.test(String(why)), why);
  ok('T5-2 戻った batch は版も進めない', db.prepare("SELECT rev FROM booking_member_rev WHERE customer_id='C1'").get().rev === 1);
}

// ---------- T5b 取り込みの借りる印・検査の保存・truth の切り替え（入口から）----------
async function post(env, path, body, now) {
  const real = Date.now; if (now) Date.now = () => now;
  try {
    const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': 's' }, body: JSON.stringify(body) }), env, {});
    return Object.assign({ _status: res.status }, await res.json());
  } finally { Date.now = real; }
}
{
  const env = makeEnv(); env.SHARED_SECRET = 's'; const db = env._db;
  const now = Date.now();
  ok('T5b-1 空の状態から start が通る', (await post(env, '/resv/import', { runId: 'RUNAAAAA', start: true }, now)).success);
  ok('T5b-2 ★同時の start は片方だけ（RUN_BUSY）', (await post(env, '/resv/import', { runId: 'RUNBBBBB', start: true }, now + 1)).code === 'RUN_BUSY');
  ok('T5b-3 ★有効な印がある間の reset は断る', (await post(env, '/resv/import', { reset: true }, now + 2)).code === 'RUN_BUSY');
  const later = now + 16 * 60000;
  ok('T5b-4 期限切れの古い回の part は RUN で戻る', (await post(env, '/resv/import', { runId: 'RUNAAAAA', part: 0, kind: 'ledger', rows: [], ctx: { sessionMin: 60, trialMin: 90 } }, later)).code === 'RUN_BUSY');
  ok('T5b-5 期限切れの印は start で取り直せる', (await post(env, '/resv/import', { runId: 'RUNBBBBB', start: true }, later)).success);
  const fp = 'a'.repeat(64);
  const fin = await post(env, '/resv/import', { runId: 'RUNBBBBB', final: true, srcFp: fp, ledgerRows: 0, counts: {} }, later + 1);
  ok('T5b-6 final で印を放す', fin.success && db.prepare('SELECT active_run FROM booking_meta').get().active_run === null, JSON.stringify(fin));
  const rev = db.prepare('SELECT data_rev FROM booking_meta').get().data_rev;
  const chk = (kind, o) => post(env, '/resv/check', Object.assign({ kind, runId: 'RUNBBBBB', dataRev: rev, seqStart: 1, seqEnd: 1, fpStart: fp, fpEnd: fp, nTotal: 3, counts: { match: 3 } }, o || {}), later + 2);
  db.prepare("INSERT OR REPLACE INTO calendar_active (id, generation, checked_at) VALUES (1, 42, 1)").run();
  ok('T5b-7 照合の結果を ok=1 で残せる', (await chk('reconcile')).ok === 1);
  ok('T5b-7b 比較も（初回の差なし）', (await chk('compare')).ok === 1);
  ok('T5b-7c owncopy（cal_gen つき）', (await chk('owncopy', { calGen: 42, counts: { own: 2, none: 1 } })).ok === 1);
  ok('T5b-8 通し番号が進んでいたら ok=0', (await chk('reconcile', { seqEnd: 2 })).ok === 0);
  await chk('reconcile');
  ok('T5b-9 知らない鍵が0でなければ ok=0（fail-closed）', (await chk('reconcile', { counts: { match: 3, field_9: 1 } })).ok === 0);
  await chk('reconcile');
  ok('T5b-10 data_rev が始めと違えば CHECK_STALE（何も残さない）', (await chk('reconcile', { dataRev: rev + 99 })).code === 'CHECK_STALE');
  ok('T5b-11 truth の切り替えが通る（3つの検査 ok・指紋・世代・60分以内）', (await post(env, '/resv/truth', { to: 'd1' }, later + 3)).success);
  ok('T5b-11b 切り替えたら取り込みは断る（TRUTH_IS_D1）', (await post(env, '/resv/import', { runId: 'RUNCCCCC', start: true }, later + 4)).code === 'TRUTH_IS_D1');
  ok('T5b-11c 戻す（ledger）は、照合が切り替えより前なら NOT_READY（設計105 §5-3）', (await post(env, '/resv/truth', { to: 'ledger' }, later + 5)).code === 'NOT_READY');
}
async function truthWorld(mut) {
  const env = makeEnv(); env.SHARED_SECRET = 's'; const db = env._db;
  const now = Date.now(), fp = 'b'.repeat(64);
  await post(env, '/resv/import', { runId: 'RUNDDDDD', start: true }, now);
  await post(env, '/resv/import', { runId: 'RUNDDDDD', final: true, srcFp: fp, ledgerRows: 0, counts: {} }, now + 1);
  db.prepare("INSERT OR REPLACE INTO calendar_active (id, generation, checked_at) VALUES (1, 42, 1)").run();
  const rev = () => db.prepare('SELECT data_rev FROM booking_meta').get().data_rev;
  for (const k of ['reconcile', 'compare', 'owncopy']) {
    await post(env, '/resv/check', { kind: k, runId: 'RUNDDDDD', dataRev: rev(), seqStart: 1, seqEnd: 1, fpStart: fp, fpEnd: fp, calGen: 42, nTotal: 3,
      counts: k === 'owncopy' ? { own: 1 } : { match: 3 } }, now + 2);
  }
  const at = await mut(env, db, now);
  const r = await post(env, '/resv/truth', { to: 'd1' }, at || now + 3);
  return r.success ? 'ok' : (r.guard || r.code);
}
{
  ok('T5b-12 3つの検査が揃えば切り替わる（土台）', (await truthWorld(async () => null)) === 'ok');
  ok('T5b-13 ★合格の後に reset すると READY で戻る', (await truthWorld(async (env, db, now) => { await post(env, '/resv/import', { reset: true }, now + 3); return now + 4; })) === 'READY');
  ok('T5b-14 ★owncopy の後にカレンダーの世代が進むと READY', (await truthWorld(async (env, db) => { db.prepare('UPDATE calendar_active SET generation = 43').run(); })) === 'READY');
  ok('T5b-15 ★検査の指紋が final と違う（検査と検査の間に台帳を手で直した）と READY', (await truthWorld(async (env, db) => { db.prepare("UPDATE booking_checks SET src_fp_start = '" + 'c'.repeat(64) + "' WHERE kind = 'compare'").run(); })) === 'READY');
  ok('T5b-16 60分を超えたら READY', (await truthWorld(async (env, db, now) => now + 61 * 60000)) === 'READY');
  ok('T5b-17 照合が ok でなければ READY', (await truthWorld(async (env, db) => { db.prepare("UPDATE booking_checks SET ok = 0 WHERE kind = 'reconcile'").run(); })) === 'READY');
  ok('T5b-18 取り込みの印を持つ回がある間は READY', (await truthWorld(async (env, db, now) => { await post(env, '/resv/import', { runId: 'RUNEEEEE', start: true }, now + 3); return now + 4; })) === 'READY');
  ok('T5b-19 ★期限切れの reset の印が残っていても、データを消さずに切り替えられる（回収）',
     (await truthWorld(async (env, db, now) => { db.prepare("UPDATE booking_meta SET active_run = 'reset:x', active_until = ?").run(now - 1); return now + 3; })) === 'ok');
  ok('T5b-20 最新の回が途中なら READY', (await truthWorld(async (env, db, now) => {
    db.prepare("INSERT INTO booking_import_runs (run_id, started_at) VALUES ('RUNZZZZZ', ?)").run(now + 5); return now + 6; })) === 'READY');
}
// reset と part が同時なら片方しか通らない（D1 の batch は直列＝印で決まる）
{
  const env = makeEnv(); env.SHARED_SECRET = 's';
  const now = Date.now();
  await post(env, '/resv/import', { runId: 'RUNFFFFF', start: true }, now);
  const [a, b] = await Promise.all([post(env, '/resv/import', { reset: true }, now + 1),
    post(env, '/resv/import', { runId: 'RUNFFFFF', part: 0, kind: 'ledger', rows: [], ctx: { sessionMin: 60, trialMin: 90 } }, now + 1)]);
  ok('T5b-21 reset と進行中の part は同時に通らない（part が通り reset は RUN_BUSY）', b.success && a.code === 'RUN_BUSY', JSON.stringify([a, b]));
}

// ---------- 指紋の符号化（固定のバイト列）----------
{
  const g = makeGas({ ledger: [['a']], tc: [], cn: null }, null).ctx;
  const bytes = Array.from(g._lbResvFpBytes({ ledger: [['ab', 12, '', true]], tc: [], cn: null }).slice(0, 5 + 17));
  //   'S' + 長さ17（'line_reservations'）の BE 4バイト
  ok('T5b-22 ★指紋は「型1バイト＋長さ4バイト BE＋値」', bytes[0] === 0x53 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0 && bytes[4] === 17, JSON.stringify(bytes.slice(0, 5)));
  const all = Array.from(g._lbResvFpBytes({ ledger: [['ab']], tc: null, cn: null })).join(',');
  ok('T5b-22b 文字のセル "ab" は T・00000002・61 62 で並ぶ', (',' + all + ',').indexOf(',84,0,0,0,2,97,98,') >= 0);
  ok('T5b-22c 空のセルは E・長さ0', (',' + all + ',').indexOf(',69,0,0,0,0,') >= 0);
  const f1 = g._lbResvSourceFp({ ledger: [['ab', 'c']], tc: [], cn: [] });
  const f2 = g._lbResvSourceFp({ ledger: [['a', 'bc']], tc: [], cn: [] });
  ok('T5b-23 ★隣り合うセルの境目だけが違う2つの台帳の指紋は違う', f1 !== f2 && /^[0-9a-f]{64}$/.test(f1));
  ok('T5b-24 日付と数と文字を区別する', g._lbResvSourceFp({ ledger: [[5]], tc: [], cn: [] }) !== g._lbResvSourceFp({ ledger: [['5']], tc: [], cn: [] }));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計69 表・見張り・印 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
