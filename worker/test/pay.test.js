// 設計75 段A：支払いの記録を入口（index.js）から通す検査（本物の SQLite に schema.sql と全 migration）
//   T3・T3b・T3c（門とスナップショット）・T4（記録の効き方・一括・統合）・T5（許可表）・T6（入口から）・T7（CHECK）・T9（個人情報）
//   実行: node worker/test/pay.test.js
//   ★会員・トレーナーの名前・ID・やることの本文は架空の値だけ
import worker from '../src/index.js';
import { setup, ORIGIN } from './karte-sqlite-env.mjs';
import { _setPayAllowForTest, monthKeyJst, addMonths, monthStartMs, DUE_DAY } from '../src/lib/pay-due.js';
import { HEADERS, COLS, row } from './_pay-fixture.mjs';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

_setPayAllowForTest({ auto: ['カード継続'], manual: ['振込', '現金'] });
const NOW = Date.now();
const CUR = monthKeyJst(NOW), PREV = addMonths(CUR, -1), NEXT = addMonths(CUR, 1);
const day = (mk, d) => monthStartMs(mk) + (d - 1) * 86400000;
const SECRET = 'test-secret-0000';

const S = setup();
const { env, d, call, crid, q1, qa } = S;
env.PAY = 'on'; env.SHARED_SECRET = SECRET;
d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES
  ('C4', '見本会員四', NULL, 't1', 1, 1), ('C5', '見本会員五', NULL, 't1', 1, 1)`);

// 契約の写し（calc_meta と calc_contract_rows）
d.prepare(`INSERT INTO calc_meta (key, payload, synced_at) VALUES ('contract_cols', ?, 1)`).run(JSON.stringify({ cols: COLS, headers: HEADERS }));
const CR = d.prepare('INSERT OR REPLACE INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms, synced_at) VALUES (?, ?, ?, ?, ?, ?, 1)');
function putRow(key, cid, o) { CR.run(key, cid, Number(key.split('#')[1]), JSON.stringify(row(o)), o.start ?? day(PREV, 1), o.end ?? day(addMonths(CUR, 6), 28)); }
putRow('C1#1', 'C1', { freq: 4, price: 16500 });                                                     // t1・月額・カード継続
putRow('C2#2', 'C2', { method: 'チケット', ticket: 4, price: 5500, pay: '振込', start: day(PREV, 3), end: day(CUR, 28) });   // t2・チケット
putRow('C3#3', 'C3', { freq: 4, price: 16500, pay: '謎の払い方' });                                  // 担当なし・支払い方を判定できない
putRow('C4#4', 'C4', { freq: 4, price: 22000 });                                                     // t1・統合の検査
putRow('C5#5', 'C5', { freq: 4, price: 22000 });                                                     // t1・安全網の検査

let batch = 0;
function setSync(b) {
  d.prepare(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('calcContracts', ?, 1, 1), ('calcMeta', ?, 1, 1)
    ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`).run(b, b);
}
async function gas(path, body) {
  const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': SECRET }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  let j = {}; try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}
// GAS と同じ形でスナップショットを送る（かたまり2つ・最後だけ final）
async function snapshot(opts = {}) {
  batch = Date.now() + (++S._n || (S._n = 1));
  if (!opts.noCalcStamp) setSync(batch);
  const crs = qa('SELECT row_key, customer_id FROM calc_contract_rows').filter((r) => !(opts.drop || []).includes(r.row_key));
  const members = new Map();
  for (const r of crs) members.set(r.customer_id, (members.get(r.customer_id) || 0) + 1);
  for (const c of ['C1', 'C2', 'C3', 'C4', 'C5']) if (!members.has(c)) members.set(c, 0);
  const rows = [...[...members].map(([c, n]) => ({ t: 'm', c, n })), ...crs.map((r) => ({ t: 'r', c: r.customer_id, k: r.row_key })),
    ...[PREV, CUR, NEXT].map((mk) => ({ t: 'x', mk, tot: 5, un: opts.unlinked || 0 }))];
  const expect = { m: members.size, r: crs.length, x: 3 };
  if (opts.lieExpect) expect.r += 1;
  const half = Math.ceil(rows.length / 2);
  const a = await gas('/pay/snapshot', { batchId: batch, expect, ...(opts.fp ? { fp: opts.fp } : {}), rows: rows.slice(0, half), final: false });
  if (opts.stopMidway || a.reused) return a;
  return gas('/pay/snapshot', { batchId: batch, rows: rows.slice(half), final: true });
}
const lineOf = (list, cid, kind) => { const c = list.customers.find((x) => x.customerId === cid); return c ? c.lines.find((l) => !kind || l.kind === kind) : null; };
const owner = (b = {}) => call('U_OWN', 'p_ownerList', { monthKey: PREV, ...b });

// ---------------- 停止スイッチ ----------------
env.PAY = '';
ok('PAY 未設定：p_ownerList は 503', (await owner()).status === 503);
ok('PAY 未設定：/pay/snapshot は 503', (await gas('/pay/snapshot', { batchId: 1, rows: [], final: true })).status === 503);
env.PAY = 'on';

// ---------------- T5 許可表 ----------------
const ALL_P = ['p_ownerList', 'p_markOwner', 'p_undo', 'p_resolve', 'p_taskSave', 'p_taskDelete', 'p_popup', 'p_flags', 'p_markStore', 'p_undoOwn', 'p_taskDone'];
for (const a of ALL_P) {
  const r = await call('U_c1', a, { customerId: 'C1', clientReqId: crid() });
  ok('会員は ' + a + ' に届かない（403）', r.status === 403, JSON.stringify(r));
  const g = await call('U_guest0000', a, { clientReqId: crid() });
  ok('未登録は ' + a + ' に届かない（403）', g.status === 403);
}
for (const a of ['p_ownerList', 'p_markOwner', 'p_undo', 'p_resolve', 'p_taskSave', 'p_taskDelete'])
  ok('トレーナーは ' + a + ' に届かない', (await call('U_t1', a, { customerId: 'C1', clientReqId: crid() })).status === 403);
ok('書き込みは Origin が違えば 403', (await call('U_OWN', 'p_markOwner', { clientReqId: crid() }, { origin: 'https://evil.example' })).status === 403);

// ---------------- T3c スナップショット ----------------
{
  const r1 = await snapshot({ stopMidway: true });
  ok('途中のかたまりで止まった回は押されない', !q1(`SELECT 1 AS x FROM sync_state WHERE key = 'paySnapshot'`));
  const L = await owner();
  ok('スナップショットが無い月は全部 check（unpaid 0）', L.header.unpaid === 0 && L.gate.ok === false, JSON.stringify(L.header));
  const r2 = await snapshot({ lieExpect: true });
  ok('期待の件数と違えば押さない（409 INCOMPLETE）', r2.status === 409 && r2.code === 'INCOMPLETE');
  const r3 = await snapshot();
  ok('そろった回は押される', r3.success === true && r3.stamped === batch, JSON.stringify(r3));
  const again = await gas('/pay/snapshot', { batchId: batch, rows: [], final: true });
  ok('同じ回の final の再送は切り替えない（古い回扱い）', again.ignored === 'OLDER_BATCH');
  const old = await gas('/pay/snapshot', { batchId: batch - 5000, expect: { m: 0, r: 0, x: 0 }, rows: [], final: true });
  ok('古い回の final が後から来ても切り替わらない', old.ignored === 'OLDER_BATCH' && Number(q1(`SELECT synced_at FROM sync_state WHERE key = 'paySnapshot'`).synced_at) === batch);
}

// ---------------- T6 入口から：状態 ----------------
let L = await owner();
ok('門が通る', L.gate.ok === true, JSON.stringify(L.gate));
ok('C1 月額（自動・前月）は unpaid', lineOf(L, 'C1').state === 'unpaid' && lineOf(L, 'C1').payAmount === 16500, JSON.stringify(lineOf(L, 'C1')));
ok('C2 チケット（振込・前月）は unpaid・単価×枚数', lineOf(L, 'C2').state === 'unpaid' && lineOf(L, 'C2').payAmount === 22000);
ok('C3 支払い方を判定できない → check（method_unknown）', lineOf(L, 'C3').state === 'check' && lineOf(L, 'C3').reasons.includes('method_unknown'));
ok('見出しの数（未払い・確認が要る・支払い方が分からない）', L.header.unpaid === 4 && L.header.check === 1 && L.header.methodUnknown === 1, JSON.stringify(L.header));
{
  const N = await owner({ monthKey: NEXT });
  //   先払い（決定0226）：翌月の月額の締めは今月の DUE_DAY.auto（17日）。検査の日付で期待が変わる（2026-12-18 に main で落ちた）
  const dom = new Date(NOW + 9 * 3600 * 1000).getUTCDate();
  if (dom < DUE_DAY.auto) ok('翌月の月額は open（締めの日の前）', lineOf(N, 'C1').state === 'open', JSON.stringify(lineOf(N, 'C1')));
  else ok('翌月の月額は締めの日を過ぎたら open でない（先払い）', lineOf(N, 'C1').state !== 'open', JSON.stringify(lineOf(N, 'C1')));
}
_setPayAllowForTest({ auto: [], manual: [] });
ok('許可の一覧が空なら全部 check（今の本番）', (await owner()).header.unpaid === 0);
_setPayAllowForTest({ auto: ['カード継続'], manual: ['振込', '現金'] });

{
  const F = await owner({ monthKey: addMonths(CUR, 3) });
  ok('スナップショットの月の数が無い月は coverage_unknown・unpaid 0', F.gate.ok === true && F.monthReasons.includes('coverage_unknown') && F.header.unpaid === 0, JSON.stringify(F.monthReasons));
}
// ---------------- T3 門：回が違えば全部 check ----------------
setSync(batch + 1);
L = await owner();
ok('3つの写しの回が違えば split・unpaid 0', L.gate.reason === 'split' && L.header.unpaid === 0);
setSync(batch);

// ---------------- T3b 行の挿入（古い idx の行が残る） ----------------
CR.run('C1#0', 'C1', 0, JSON.stringify(row({ freq: 4, price: 16500 })), day(PREV, 1), day(addMonths(CUR, 6), 28));   // スナップショットに無い古い行
L = await owner();
ok('写しにだけ残った古い行は数えない（重なりにならない）', L.customers.find((c) => c.customerId === 'C1').lines.length === 1 && lineOf(L, 'C1').state === 'unpaid');
d.prepare(`DELETE FROM calc_contract_rows WHERE row_key = 'C1#0'`).run();
d.prepare(`DELETE FROM calc_contract_rows WHERE row_key = 'C1#1'`).run();
L = await owner();
ok('スナップショットにあるのに写しに無い → C1 は check（snapshot_mismatch）・一覧から消えない', !!lineOf(L, 'C1') && lineOf(L, 'C1').state === 'check' && lineOf(L, 'C1').reasons.includes('snapshot_mismatch'), JSON.stringify(lineOf(L, 'C1')));
ok('そのとき C1 は unpaid に数えない', L.header.unpaid === 3, JSON.stringify(L.header));
putRow('C1#1', 'C1', { freq: 4, price: 16500 });

// ---------------- T3d 設計75 §16：中身が同じなら印だけ進める（D1 の書き込み枠） ----------------
{
  const FA = 'a'.repeat(64), FB = 'b'.repeat(64);
  const cnt = () => q1('SELECT COUNT(*) AS n FROM pay_snapshot_rows').n;
  const st = (k) => { const r = q1(`SELECT synced_at FROM sync_state WHERE key = '${k}'`); return r ? Number(r.synced_at) : null; };
  const s1 = await snapshot({ fp: FA });
  const b1 = batch;
  ok('§16 指紋つきの最初の回は今までどおり入れて切り替える（データの回も同じ）', s1.final === true && !s1.reused && st('paySnapshot') === b1 && st('paySnapshotData') === b1, JSON.stringify(s1));
  const rowsBefore = cnt();
  const s2 = await snapshot({ fp: FA });
  const b2 = batch;
  ok('§16 同じ指紋の回は印だけ進める（行を入れない）', s2.reused === true && s2.data === b1 && st('paySnapshot') === b2 && st('paySnapshotData') === b1 && cnt() === rowsBefore, JSON.stringify(s2));
  L = await owner();
  ok('§16 印だけの回の後も門が通り・行はデータの回から読む（unpaid は前と同じ）', L.gate.ok === true && L.header.unpaid === 4 && lineOf(L, 'C1').state === 'unpaid', JSON.stringify({ g: L.gate, h: L.header }));
  const s3 = await snapshot({ fp: FB });
  const b3 = batch;
  ok('§16 指紋が違えば入れて切り替える', !s3.reused && s3.stamped === b3 && st('paySnapshotData') === b3);
  ok('§16 掃除は1つ前のデータの回（b1）を残す', q1('SELECT COUNT(*) AS n FROM pay_snapshot_batches WHERE batch_id = ?', b1).n === 1);
  const s4 = await snapshot({ fp: FB, lieExpect: true });
  ok('§16 指紋が同じでも期待の件数が違えば印だけにしない', !s4.reused, JSON.stringify(s4));
  // 古い回の final が遅れて届く：印もデータの回も巻き戻さない・何も消さない
  const nb = q1('SELECT COUNT(*) AS n FROM pay_snapshot_batches').n;
  const late = await gas('/pay/snapshot', { batchId: b2 - 1, expect: { m: 0, r: 0, x: 0 }, rows: [], final: true });
  ok('§16 古い回の final は切り替えない・消さない', late.ignored === 'OLDER_BATCH' && st('paySnapshotData') === b3 && q1('SELECT COUNT(*) AS n FROM pay_snapshot_batches WHERE batch_id IN (?, ?)', b1, b3).n === 2 && q1('SELECT COUNT(*) AS n FROM pay_snapshot_batches').n >= nb, JSON.stringify(late));
  // データの回の行が欠けている（件数が合わない）なら印だけにしない
  d.prepare('DELETE FROM pay_snapshot_rows WHERE batch_id = ? AND rowid IN (SELECT rowid FROM pay_snapshot_rows WHERE batch_id = ? LIMIT 1)').run(b3, b3);
  const s5 = await snapshot({ fp: FB });
  ok('§16 データの回の行が欠けていれば印だけにしない（入れ直す）', !s5.reused && s5.stamped === batch, JSON.stringify(s5));
  // データの回の印が無い（§16 の前の形）なら、指紋が同じでも印だけにしない（印を進める条件で弾く）
  const sp = await snapshot({ fp: 'c'.repeat(64) });
  d.prepare(`DELETE FROM sync_state WHERE key = 'paySnapshotData'`).run();
  const sq = await snapshot({ fp: 'c'.repeat(64) });
  ok('§16 データの回の印が無ければ印だけにしない（入れ直す）', sp.stamped && !sq.reused && sq.stamped === batch && st('paySnapshotData') === batch, JSON.stringify(sq));
  // final の競合（関門②）：データの回が既にこの回より新しい（同時に走った新しい回が先に勝った）→ 切り替えたと言わない・何も消さない
  {
    const B = Date.now() + (++S._n);
    setSync(B);
    d.prepare(`UPDATE sync_state SET synced_at = ? WHERE key = 'paySnapshotData'`).run(B + 10);
    const nAll = q1('SELECT COUNT(*) AS n FROM pay_snapshot_batches').n;
    await gas('/pay/snapshot', { batchId: B, expect: { m: 0, r: 0, x: 0 }, fp: 'd'.repeat(64), rows: [], final: false });
    const lr = await gas('/pay/snapshot', { batchId: B, rows: [], final: true });
    ok('§16 データの回を取れなかった final は LOST_RACE（stamped を返さない）・古い回を消さない', lr.ignored === 'LOST_RACE' && !lr.stamped && st('paySnapshotData') === B + 10 && q1('SELECT COUNT(*) AS n FROM pay_snapshot_batches').n === nAll + 1, JSON.stringify(lr));
    d.prepare(`DELETE FROM sync_state WHERE key = 'paySnapshotData'`).run();   // 後の検査のため印の無い形へ戻す
  }
  // 指紋の形が違うものは指紋として扱わない
  const s6 = await snapshot({ fp: 'XYZ' });
  ok('§16 形の違う指紋は無視（入れて切り替える）', !s6.reused && s6.stamped === batch);
  const s7 = await snapshot({ fp: 'XYZ' });
  ok('§16 指紋の無い回の後は印だけにならない', !s7.reused);
}

// ---------------- トレーナーのポップアップ（PAY_TRAINER） ----------------
//   ★PAY だけ on・PAY_TRAINER 未設定（2026-12-01 の本番の形）：トレーナー向けの5つは全部 503（オーナー以外に何も出ない）
for (const a of ['p_popup', 'p_flags', 'p_markStore', 'p_undoOwn', 'p_taskDone']) {
  const r = await call('U_t1', a, { customerId: 'C1', clientReqId: crid() });
  ok('PAY_TRAINER 未設定：トレーナーの ' + a + ' は 503', r.status === 503 && r.code === 'PAY_TRAINER_OFF', JSON.stringify(r));
}
let p = await call('U_t1', 'p_popup', { customerId: 'C1' });
ok('PAY_TRAINER 未設定：トレーナーは 503', p.status === 503 && p.code === 'PAY_TRAINER_OFF');
ok('PAY_TRAINER 未設定でもオーナーは p_popup を呼べる', (await call('U_OWN', 'p_popup', { customerId: 'C1' })).status === 200);
env.PAY_TRAINER = 'on';
p = await call('U_t1', 'p_popup', { customerId: 'C1' });
//   ★先払い（決定0226）：今月分の締めは先月＝今月分も先月分も未払い（どの日に走らせても同じ）
ok('担当に未払いの額を出す（今月分と先月分）', p.status === 200 && p.items.length === 2 && p.items.every((x) => x.payAmount === 16500) && p.items.map((x) => x.monthKey).sort().join() === [PREV, CUR].sort().join(), JSON.stringify(p));
ok('ほかの担当の会員は 403', (await call('U_t1', 'p_popup', { customerId: 'C2' })).status === 403);
const p3 = await call('U_t1', 'p_popup', { customerId: 'C3' });
ok('担当なしの会員は見られるが check は出さない', p3.status === 200 && p3.items.length === 0);
const fl = await call('U_t1', 'p_flags', {});
ok('p_flags は数だけ・見られる会員だけ', fl.status === 200 && fl.counts.C1 === 2 && fl.counts.C2 == null && !JSON.stringify(fl).includes('16500'), JSON.stringify(fl));

// ---------------- T4 トレーナーの店頭の済・取り消し ----------------
const C1KEY = lineOf(await owner(), 'C1').lineKey;
ok('トレーナーは振込を付けられない', (await call('U_t1', 'p_markStore', { customerId: 'C1', monthKey: PREV, lineKey: C1KEY, method: 'transfer', clientReqId: crid() })).status === 400);
const ms = await call('U_t1', 'p_markStore', { customerId: 'C1', monthKey: PREV, lineKey: C1KEY, method: 'cash', clientReqId: crid() });
ok('トレーナーは現金を付けられる', ms.status === 200 && !!ms.markId, JSON.stringify(ms));
ok('付けた月だけポップアップから消える', (await call('U_t1', 'p_popup', { customerId: 'C1' })).items.map((x) => x.monthKey).join() === CUR);
ok('オーナーの一覧で済', lineOf(await owner(), 'C1').state === 'paid');
ok('トレーナーはほかの担当の会員に付けられない', (await call('U_t1', 'p_markStore', { customerId: 'C2', monthKey: PREV, lineKey: 'x', method: 'cash', clientReqId: crid() })).status === 403);
const uo = await call('U_t1', 'p_undoOwn', { markId: ms.markId, clientReqId: crid() });
ok('自分の記録を10分以内なら取り消せる', uo.status === 200 && lineOf(await owner(), 'C1').state === 'unpaid');
const uu = q1(`SELECT id FROM pay_marks WHERE action = 'undo' AND target_mark_id = ?`, ms.markId);
ok('undo の undo はできない', (await call('U_OWN', 'p_undo', { markId: uu.id, clientReqId: crid() })).status === 400);
ok('同じ記録の2回目の取り消しは 409', (await call('U_OWN', 'p_undo', { markId: ms.markId, clientReqId: crid() })).status === 409);
const ms2 = await call('U_t1', 'p_markStore', { customerId: 'C1', monthKey: PREV, lineKey: C1KEY, method: 'paypay', clientReqId: crid() });
d.prepare('UPDATE pay_marks SET at = at - 11 * 60000 WHERE id = ?').run(ms2.markId);
ok('10分を過ぎたら取り消せない', (await call('U_t1', 'p_undoOwn', { markId: ms2.markId, clientReqId: crid() })).status === 409);
const rq = crid();
await call('U_OWN', 'p_undo', { markId: ms2.markId, clientReqId: rq });
const rep = await call('U_OWN', 'p_undo', { markId: ms2.markId, clientReqId: rq });
ok('同じ clientReqId の再送は二重にならない', rep.replay === true && qa(`SELECT id FROM pay_marks WHERE target_mark_id = ? AND action = 'undo'`, ms2.markId).length === 1);
ok('check の行にトレーナーは付けられない', (await call('U_t1', 'p_markStore', { customerId: 'C3', monthKey: PREV, lineKey: lineOf(await owner(), 'C3').lineKey, method: 'cash', clientReqId: crid() })).status === 409);
ok('オーナーも判定できない行（method_unknown）には付けられない', (await call('U_OWN', 'p_markOwner', { customerId: 'C3', monthKey: PREV, lineKey: lineOf(await owner(), 'C3').lineKey, kind: 'paid', method: 'cash', clientReqId: crid() })).status === 409);

// ---------------- T4 契約を直した後（孤児・resolve・dismiss） ----------------
{
  const m = await call('U_OWN', 'p_markOwner', { customerId: 'C1', monthKey: PREV, lineKey: C1KEY, kind: 'paid', method: 'transfer', clientReqId: crid() });
  ok('オーナーは振込を付けられる', m.status === 200);
  putRow('C1#1', 'C1', { freq: 6, price: 16500 });   // 同じ額・別の指紋
  let o = await owner();
  const c1 = o.customers.find((c) => c.customerId === 'C1');
  ok('指紋が変わったら仮の行（孤児）が出て、新しい行は check（unpaid にならない）', c1.orphans.length === 1 && c1.lines[0].state === 'check' && c1.lines[0].reasons.includes('changed_after_mark'), JSON.stringify(c1));
  const newKey = c1.lines[0].lineKey;
  const rs = await call('U_OWN', 'p_resolve', { markId: m.markId, mode: 'resolve', targetLineKey: newKey, clientReqId: crid() });
  ok('resolve で新しい行が済', rs.status === 200 && lineOf(await owner(), 'C1').state === 'paid', JSON.stringify(rs));
  putRow('C1#1', 'C1', { freq: 6, price: 17600 });   // 額も変わった
  o = await owner();
  const c1b = o.customers.find((c) => c.customerId === 'C1');
  ok('額が変わると resolve も効かず仮の行が戻る', c1b.orphans.length >= 1 && c1b.lines[0].state === 'check');
  const orphanId = c1b.orphans[0].markId;
  ok('額が違う行へは付け替えない（409）', (await call('U_OWN', 'p_resolve', { markId: orphanId, mode: 'resolve', targetLineKey: c1b.lines[0].lineKey, clientReqId: crid() })).status === 409);
  for (const x of c1b.orphans) await call('U_OWN', 'p_resolve', { markId: x.markId, mode: 'dismiss', clientReqId: crid() });
  ok('dismiss で仮の行が消え、新しい行は unpaid', lineOf(await owner(), 'C1').state === 'unpaid' && (await owner()).customers.find((c) => c.customerId === 'C1').orphans.length === 0);
  putRow('C1#1', 'C1', { freq: 4, price: 16500 });
}

// ---------------- T4 一括（月ごとの paid の束） ----------------
await snapshot();
{
  const k = lineOf(await owner(), 'C4').lineKey;
  const bad = await call('U_OWN', 'p_markOwner', { customerId: 'C4', monthKey: PREV, lineKey: k, kind: 'paid', method: 'transfer', throughMonth: addMonths(CUR, 12), total: 1, clientReqId: crid() });
  ok('契約より長い範囲の一括は 400', bad.status === 400, JSON.stringify(bad));
  ok('トレーナーは一括を付けられない', (await call('U_t1', 'p_markStore', { customerId: 'C4', monthKey: PREV, lineKey: k, method: 'cash', throughMonth: NEXT, total: 1, clientReqId: crid() })).status === 400);
  const g = await call('U_OWN', 'p_markOwner', { customerId: 'C4', monthKey: PREV, lineKey: k, kind: 'paid', method: 'transfer', throughMonth: NEXT, total: 50000, clientReqId: crid() });
  ok('一括は月ごとに paid が1行ずつ同じ束で入る', g.status === 200 && g.months === 3 && qa('SELECT id FROM pay_marks WHERE group_id = ?', g.groupId).length === 3, JSON.stringify(g));
  ok('束の控え（合計と月数）', q1('SELECT total, months FROM pay_groups WHERE group_id = ?', g.groupId).months === 3);
  ok('一括の範囲の月は済', lineOf(await owner(), 'C4').state === 'paid' && lineOf(await owner({ monthKey: CUR }), 'C4').state === 'paid' && lineOf(await owner({ monthKey: NEXT }), 'C4').state === 'paid');
  const gu = await call('U_OWN', 'p_undo', { groupId: g.groupId, clientReqId: crid() });
  ok('束の取り消しで全部戻る', gu.undone === 3 && lineOf(await owner(), 'C4').state === 'unpaid');
  //   書き込みの途中失敗で何も残らない
  env._failRe = /INSERT INTO pay_marks/;
  const before = qa('SELECT group_id FROM pay_groups').length;
  let threw = false;
  try { const r = await call('U_OWN', 'p_markOwner', { customerId: 'C4', monthKey: PREV, lineKey: k, kind: 'paid', method: 'transfer', throughMonth: NEXT, total: 50000, clientReqId: crid() }); threw = r.status === 500; } catch (_) { threw = true; }
  env._failRe = null;
  ok('一括の書き込みが失敗したら控えも残らない', threw && qa('SELECT group_id FROM pay_groups').length === before);
}

// ---------------- T4 会員の統合（prepare → commit・取り消しなし） ----------------
{
  const k4 = lineOf(await owner(), 'C4').lineKey;
  const pm = await call('U_OWN', 'p_markOwner', { customerId: 'C4', monthKey: PREV, lineKey: k4, kind: 'paid', method: 'transfer', clientReqId: crid() });
  ok('統合の前に C4 が済', pm.status === 200);
  //   同じ行に古い有効な記録（負けた免除）を置く：commit が運ぶのは効いている1つだけ
  d.prepare(`INSERT INTO pay_marks (id, customer_id, month_key, line_key, action, amount, by_role, by_id, at, req_id) VALUES ('oldwaive', 'C4', ?, ?, 'waive', 22000, 'owner', 'OWN', 1, 'old-waive-1')`).run(PREV, k4);
  ok('同じ今の行で負けた古い記録は孤児にしない', (await owner()).customers.find((c) => c.customerId === 'C4').orphans.every((o) => o.markId !== 'oldwaive'));
  const pr = await gas('/pay/merge', { stage: 'prepare', from: 'C4', to: 'C5', reqId: 'merge-req-0001' });
  ok('prepare で保留', pr.success && pr.state === 'pending');
  let o = await owner();
  ok('保留の間 C5 は check（merge_pending）・C4 の済は済', lineOf(o, 'C5').state === 'check' && lineOf(o, 'C5').reasons.includes('merge_pending') && lineOf(o, 'C4').state === 'paid');
  ok('見出しに保留の数', o.header.holdsPending === 1);
  ok('同じ from で違う to は 409', (await gas('/pay/merge', { stage: 'prepare', from: 'C4', to: 'C3', reqId: 'merge-req-0002' })).status === 409);
  ok('取り消しの段は無い', (await gas('/pay/merge', { stage: 'cancel', reqId: 'merge-req-0001' })).status === 400);
  //   シートの統合：C4 は「統合済み」・契約行は C5 へ（同じ中身＝同じ指紋）
  d.prepare(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'C4'`).run();
  d.prepare(`DELETE FROM calc_contract_rows WHERE row_key = 'C5#5'`).run();
  d.prepare(`UPDATE calc_contract_rows SET customer_id = 'C5', row_key = 'C5#4' WHERE row_key = 'C4#4'`).run();
  await snapshot();
  o = await owner();
  ok('行が消えた後も、同じ鍵で負けた古い記録は孤児にしない（孤児は最新の1つ）', o.customers.find((c) => c.customerId === 'C4').orphans.length === 1);
  ok('commit の前（シートの後）も C5 は unpaid にならない', lineOf(o, 'C5').state === 'check', JSON.stringify(lineOf(o, 'C5')));
  const cm = await gas('/pay/merge', { stage: 'commit', reqId: 'merge-req-0001' });
  ok('commit で carry', cm.success && cm.carried === 1, JSON.stringify(cm));
  o = await owner();
  ok('統合先 C5 が済', lineOf(o, 'C5').state === 'paid', JSON.stringify(lineOf(o, 'C5')));
  ok('commit の再送は何もしない', (await gas('/pay/merge', { stage: 'commit', reqId: 'merge-req-0001' })).replay === true);
  //   受け取った carry も次の統合で運ぶ（C5 → C8）
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('C8', '見本会員八', NULL, 't1', 1, 1)`);
  await gas('/pay/merge', { stage: 'prepare', from: 'C5', to: 'C8', reqId: 'merge-req-0003' });
  const cm2 = await gas('/pay/merge', { stage: 'commit', reqId: 'merge-req-0003' });
  ok('受け取った carry も次の統合で運ぶ（1つ）', cm2.success && cm2.carried === 1, JSON.stringify(cm2));
  d.prepare(`UPDATE pay_merge_holds SET state = 'done' WHERE req_id = 'merge-req-0003'`).run();
  //   元を取り消すと統合先も済でなくなる
  await call('U_OWN', 'p_undo', { markId: pm.markId, clientReqId: crid() });
  ok('元の済を取り消すと統合先も済でなくなる（残った古い免除が出てくるので確認が要る）', lineOf(await owner(), 'C5').state === 'check' && lineOf(await owner(), 'C5').reasons.includes('merged_unknown'));
  await call('U_OWN', 'p_undo', { markId: 'oldwaive', clientReqId: crid() });
  ok('古い免除も取り消すと統合先は unpaid', lineOf(await owner(), 'C5').state === 'unpaid');
}

// ---------------- 安全網（保留を通らない統合） ----------------
{
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('C6', '見本会員六', NULL, 't1', 1, 1), ('C7', '見本会員七', NULL, 't1', 1, 1)`);
  putRow('C6#6', 'C6', { freq: 8, price: 30000 });
  await snapshot();
  const k6 = lineOf(await owner(), 'C6').lineKey;
  await call('U_OWN', 'p_markOwner', { customerId: 'C6', monthKey: PREV, lineKey: k6, kind: 'paid', method: 'transfer', clientReqId: crid() });
  d.prepare(`UPDATE customers SET contract_status = '統合済み' WHERE customer_id = 'C6'`).run();
  d.prepare(`UPDATE calc_contract_rows SET customer_id = 'C7', row_key = 'C7#6' WHERE row_key = 'C6#6'`).run();
  await snapshot();
  const o = await owner();
  ok('保留を通らない統合：統合先の同じ鍵は check（merged_unknown）', lineOf(o, 'C7').state === 'check' && lineOf(o, 'C7').reasons.includes('merged_unknown'), JSON.stringify(lineOf(o, 'C7')));
  ok('見出しに安全網の数', o.header.safetyNet >= 1);
  const orphan = o.customers.find((c) => c.customerId === 'C6').orphans[0];
  const rs = await call('U_OWN', 'p_resolve', { markId: orphan.markId, mode: 'resolve', targetCustomerId: 'C7', targetLineKey: lineOf(o, 'C7').lineKey, clientReqId: crid() });
  ok('オーナーが付け替え先を選ぶと統合先が済・安全網が外れる', rs.status === 200 && lineOf(await owner(), 'C7').state === 'paid');
}

// ---------------- T-TASK 共通のタスク（改訂16・I-TASK1・I-TASK2） ----------------
{
  const ts = await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: '  見本のやること  ', scope: 'month', clientReqId: crid() });
  const row0 = q1('SELECT * FROM shared_tasks WHERE task_id = ?', ts.taskId);
  ok('オーナーが［今月だけ］を書く（前後の空白を落とす・宛先 trainer・毎月・期間はその月）', ts.status === 200 && row0.body === '見本のやること' && row0.audience === 'trainer' && row0.recurrence === 'monthly'
     && row0.valid_from === CUR + '-01' && row0.valid_to.startsWith(CUR) && row0.valid_to.length === 10, JSON.stringify(row0));
  const ev = await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: NEXT, body: '見本の毎月', scope: 'every', clientReqId: crid() });
  ok('［毎月］は作った月（JST）の1日から終わりなし', q1('SELECT valid_from, valid_to FROM shared_tasks WHERE task_id = ?', ev.taskId).valid_from === CUR + '-01' && q1('SELECT valid_to FROM shared_tasks WHERE task_id = ?', ev.taskId).valid_to === null);
  ok('201字は 400', (await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: 'あ'.repeat(201), scope: 'month', clientReqId: crid() })).status === 400);
  ok('宛先 member は書けない（400）', (await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: 'x', scope: 'month', audience: 'member', clientReqId: crid() })).status === 400);
  ok('くり返し daily は書けない（400）', (await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: CUR, body: 'x', scope: 'month', recurrence: 'daily', clientReqId: crid() })).status === 400);
  let pp = await call('U_t1', 'p_popup', { customerId: 'C1' });
  ok('ポップアップに当月のタスク（2つ）', pp.tasks.length === 2 && pp.tasks.some((t) => t.todoBody === '見本のやること'), JSON.stringify(pp.tasks));
  const fl0 = await call('U_t1', 'p_flags', {});
  ok('p_flags の数は p_popup と同じ（未払い0＋タスク2）', fl0.counts.C1 === pp.items.length + pp.tasks.length, JSON.stringify(fl0.counts));
  //   宛先 member の行（表に直接）は、トレーナーへの読み出しにも全部の書く窓口にも出ない
  d.prepare(`INSERT INTO shared_tasks (task_id, customer_id, audience, recurrence, author_role, author_id, body, valid_from, valid_to, rev, created_at, updated_at, req_id)
    VALUES ('tm1', 'C1', 'member', 'monthly', 'owner', 'OWN', '会員向けの見本', ?, NULL, 1, 1, 1, 'tm-req-1')`).run(CUR + '-01');
  pp = await call('U_t1', 'p_popup', { customerId: 'C1' });
  ok('宛先 member の行はポップアップに出ない', !JSON.stringify(pp).includes('会員向けの見本'));
  ok('宛先 member の行はオーナーの一覧にも出ない', !JSON.stringify(await owner({ monthKey: CUR })).includes('会員向けの見本'));
  ok('宛先 member の行は p_flags に数えない', (await call('U_t1', 'p_flags', {})).counts.C1 === fl0.counts.C1);
  for (const [a, b] of [['p_taskDone', { taskId: 'tm1', done: true }], ['p_taskDelete', { taskId: 'tm1', rev: 1 }], ['p_taskSave', { taskId: 'tm1', rev: 1, body: 'x' }]]) {
    const who = a === 'p_taskDone' ? 'U_t1' : 'U_OWN';
    const r = await call(who, a, { ...b, clientReqId: crid() });
    ok('宛先 member の行は ' + a + ' で触れない（403）', r.status === 403, JSON.stringify(r));
  }
  ok('member の行は変わっていない', q1(`SELECT rev, deleted_at FROM shared_tasks WHERE task_id = 'tm1'`).rev === 1 && q1(`SELECT deleted_at FROM shared_tasks WHERE task_id = 'tm1'`).deleted_at === null);
  //   済・取り消し
  ok('ほかの担当のトレーナーは済にできない', (await call('U_t2', 'p_taskDone', { taskId: ts.taskId, done: true, clientReqId: crid() })).status === 403);
  const dn = await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: true, clientReqId: crid() });
  ok('担当が済にする', dn.status === 200 && !!dn.markId);
  ok('済にしたら出ない', (await call('U_t1', 'p_popup', { customerId: 'C1' })).tasks.length === 1);
  ok('済にした後の p_flags は1つ減る（ポップアップと同じ結果）', (await call('U_t1', 'p_flags', {})).counts.C1 === fl0.counts.C1 - 1);
  ok('done の値が真偽値でなければ 400', (await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: 'true', clientReqId: crid() })).status === 400 && (await call('U_t1', 'p_taskDone', { taskId: ts.taskId, clientReqId: crid() })).status === 400);
  {
    //   同時に来た2つ目の済：読んだ後に別の済が入った状態を作る（1つの文の条件で断る）
    const hookOld = env._hook;
    let injected = false;
    env._hook = (q, args) => { if (!injected && /INSERT INTO shared_task_marks/.test(q) && /'done'/.test(q)) { injected = true;
      return [[`INSERT INTO shared_task_marks (id, task_id, occ_key, action, by_role, by_id, at, req_id) VALUES ('race1', ?, ?, 'done', 'trainer', 't9', 1, 'race-1')`, [ts.taskId, CUR]], [q, args]]; } return null; };
    await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: false, clientReqId: crid() });   // まず取り消して空にする
    const rr = await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: true, clientReqId: crid() });
    env._hook = hookOld;
    const liveN = qa(`SELECT d.id FROM shared_task_marks d WHERE d.task_id = ? AND d.occ_key = ? AND d.action = 'done' AND NOT EXISTS (SELECT 1 FROM shared_task_marks u WHERE u.action = 'undo' AND u.target_mark_id = d.id)`, ts.taskId, CUR).length;
    ok('同時に来た2つ目の済は入らない（生きた done は1つ）', injected && rr.status === 409 && liveN === 1, JSON.stringify({ rr, liveN }));
    const lv = q1(`SELECT id FROM shared_task_marks WHERE id = 'race1'`);
    d.prepare(`INSERT INTO shared_task_marks (id, task_id, occ_key, action, target_mark_id, by_role, by_id, at, req_id) VALUES ('race1u', ?, ?, 'undo', 'race1', 'owner', 'o', 2, 'race-1u')`).run(ts.taskId, CUR);
    await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: true, clientReqId: crid() });
  }
  ok('生きた済がある間の2つ目の済は 409', (await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: true, clientReqId: crid() })).status === 409);
  ok('取り消し', (await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: false, clientReqId: crid() })).status === 200 && (await call('U_t1', 'p_popup', { customerId: 'C1' })).tasks.length === 2);
  ok('済でない回の取り消しは 409', (await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: false, clientReqId: crid() })).status === 409);
  //   期間の外・消した task
  d.prepare(`UPDATE shared_tasks SET valid_from = ?, valid_to = ? WHERE task_id = ?`).run(PREV + '-01', PREV + '-28', ev.taskId);
  ok('期間の外の回には書けない（409）', (await call('U_t1', 'p_taskDone', { taskId: ev.taskId, done: true, clientReqId: crid() })).status === 409);
  ok('期間の外の task はポップアップに出ない', !(await call('U_t1', 'p_popup', { customerId: 'C1' })).tasks.some((t) => t.taskId === ev.taskId));
  const rv = q1('SELECT rev FROM shared_tasks WHERE task_id = ?', ts.taskId).rev;
  ok('直すのは期待の rev が要る（古い rev は 409）', (await call('U_OWN', 'p_taskSave', { taskId: ts.taskId, rev: rv - 1 + 5, body: 'y', clientReqId: crid() })).status === 409);
  ok('期間の終わりは実在する日だけ', (await call('U_OWN', 'p_taskSave', { taskId: ts.taskId, rev: rv, validTo: '2026-02-31', clientReqId: crid() })).status === 400);
  ok('直しても宛先は変わらない（audience を送っても無視）', (await call('U_OWN', 'p_taskSave', { taskId: ts.taskId, rev: rv, body: '見本のやること2', audience: 'member', clientReqId: crid() })).status === 200
     && q1('SELECT audience, body FROM shared_tasks WHERE task_id = ?', ts.taskId).audience === 'trainer');
  const rv2 = q1('SELECT rev FROM shared_tasks WHERE task_id = ?', ts.taskId).rev;
  ok('消す', (await call('U_OWN', 'p_taskDelete', { taskId: ts.taskId, rev: rv2, clientReqId: crid() })).status === 200);
  ok('消した task には済を書けない', (await call('U_t1', 'p_taskDone', { taskId: ts.taskId, done: true, clientReqId: crid() })).status === 404);
  ok('消した task は出ない', !(await call('U_t1', 'p_popup', { customerId: 'C1' })).tasks.some((t) => t.taskId === ts.taskId));
  const rq2 = crid();
  const a1 = await call('U_OWN', 'p_taskSave', { customerId: 'C2', monthKey: CUR, body: '見本二', scope: 'month', clientReqId: rq2 });
  const a2 = await call('U_OWN', 'p_taskSave', { customerId: 'C2', monthKey: CUR, body: '見本二', scope: 'month', clientReqId: rq2 });
  ok('作成の再送で2つ作らない', a2.replay === true && a2.taskId === a1.taskId && qa(`SELECT task_id FROM shared_tasks WHERE customer_id = 'C2'`).length === 1);
  ok('clientReqId の無い書き込みは 400', (await call('U_OWN', 'p_taskSave', { customerId: 'C2', monthKey: CUR, body: 'x', scope: 'month' })).status === 400);
  //   会員向けの窓口のコードは tasks を読まない（I-M3）
  const { readFileSync } = await import('node:fs');
  const memberSrc = ['worker/src/lib/member-karte.js', 'worker/src/routes/member-karte.js', 'worker/src/routes/member-consent.js', 'worker/src/routes/compat.js', 'worker/src/routes/boot.js']
    .map((f) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8')).join('\n');
  ok('会員向けの窓口のコードに shared_tasks・shared_task_marks の SQL が無い', !/\b(FROM|JOIN)\s+(shared_tasks|shared_task_marks|tasks|task_marks)\b/i.test(memberSrc));
}

// ---------------- T7 CHECK（本物の SQLite） ----------------
{
  const ins = (o) => { try { d.prepare(`INSERT INTO pay_marks (id, customer_id, month_key, line_key, action, method, amount, target_mark_id, target_line_key, target_customer_id, group_id, by_role, by_id, at, req_id)
    VALUES (?, 'C1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'x', 1, ?)`).run(o.id, o.mk || PREV, o.lk ?? 'k', o.action, o.method ?? null, o.amount ?? 1, o.t ?? null, o.tl ?? null, o.tc ?? null, o.g ?? null, o.role || 'owner', o.id); return true; } catch (_) { return false; } };
  ok('CHECK：知らない action は入らない', !ins({ id: 'z1', action: 'prepaid', method: 'cash' }));
  ok('CHECK：知らない method は入らない', !ins({ id: 'z2', action: 'paid', method: 'bitcoin' }));
  ok('CHECK：paid は method が要る', !ins({ id: 'z3', action: 'paid' }));
  ok('CHECK：undo は元が要る', !ins({ id: 'z4', action: 'undo', lk: null }));
  ok('CHECK：束は paid だけ', !ins({ id: 'z5', action: 'waive', g: 'g1' }));
  ok('CHECK：月のキーの形', !ins({ id: 'z6', action: 'paid', method: 'cash', mk: '2026-1' }));
  ok('CHECK：by_role', !ins({ id: 'z7', action: 'paid', method: 'cash', role: 'customer' }));
  ok('見本の正しい行は入る', ins({ id: 'z8', action: 'paid', method: 'cash' }));
  ok('同じ記録への2つ目の undo は表で断る', ins({ id: 'z9', action: 'undo', lk: null, t: 'z8', method: null, amount: null }) && !ins({ id: 'z10', action: 'undo', lk: null, t: 'z8', method: null, amount: null }));
  let held = true; try { d.prepare(`INSERT INTO pay_merge_holds (req_id, from_id, to_id, state, at) VALUES ('h-0000001', 'A', 'B', 'cancelled', 1)`).run(); held = false; } catch (_) {}
  ok('CHECK：保留の状態は pending／done だけ', held);
  const tIns = (o) => { try { d.prepare(`INSERT INTO shared_tasks (task_id, customer_id, audience, recurrence, author_role, author_id, body, valid_from, valid_to, rev, created_at, updated_at, req_id) VALUES (?, 'C1', ?, ?, 'owner', 'o', ?, ?, ?, 1, 1, 1, ?)`)
    .run(o.id, o.aud || 'trainer', o.rec || 'monthly', o.body || 'x', o.from || '2026-11-01', o.to ?? null, o.id); return true; } catch (_) { return false; } };
  ok('CHECK：タスクの前後の空白', !tIns({ id: 'tc1', body: ' x' }));
  ok('CHECK：知らない宛先', !tIns({ id: 'tc2', aud: 'all' }));
  ok('CHECK：知らないくり返し', !tIns({ id: 'tc3', rec: 'weekly' }));
  ok('CHECK：終わりが始まりより前', !tIns({ id: 'tc4', from: '2026-11-10', to: '2026-11-01' }));
  ok('CHECK：正しい行は入る（宛先 member も表には入る）', tIns({ id: 'tc5', aud: 'member' }));
  const mIns = (o) => { try { d.prepare(`INSERT INTO shared_task_marks (id, task_id, occ_key, action, target_mark_id, by_role, by_id, at, req_id) VALUES (?, 'tc5', ?, ?, ?, 'owner', 'o', 1, ?)`).run(o.id, o.occ || '2026-11', o.action || 'done', o.t ?? null, o.id); return true; } catch (_) { return false; } };
  ok('CHECK：回の鍵の形', !mIns({ id: 'k1', occ: '2026-1' }));
  ok('CHECK：undo は元が要る', !mIns({ id: 'k2', action: 'undo' }) && !mIns({ id: 'k3', t: 'x' }));
  ok('CHECK：2つ目の undo は表で断る', mIns({ id: 'k4' }) && mIns({ id: 'k5', action: 'undo', t: 'k4' }) && !mIns({ id: 'k6', action: 'undo', t: 'k4' }));
}

// ---------------- T9 個人情報 ----------------
{
  const logs = [];
  const orig = console.error; console.error = (...a) => logs.push(a.map(String).join(' '));
  env._failRe = /FROM shared_tasks/;
  await call('U_t1', 'p_popup', { customerId: 'C1' });
  env._failRe = null;
  console.error = orig;
  ok('失敗のログに中身を出さない（action と INTERNAL だけ）', logs.length >= 1 && logs.every((l) => /^p_popup INTERNAL$/.test(l)), JSON.stringify(logs));
  const pp = await call('U_t1', 'p_popup', { customerId: 'C1' });
  ok('ポップアップの応答の鍵は許可した形だけ', Object.keys(pp).sort().join(',') === 'items,status,success,tasks');
}

// ---------------- 退会の会員（入口から・2026-12-01 確認係の指摘） ----------------
{
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES
    ('CW1', '見本会員七', NULL, 't1', '退会', 1, 1), ('CW2', '見本会員八', NULL, 't1', '退会', 1, 1)`);
  CR.run('CW1#7', 'CW1', 7, JSON.stringify(row({ freq: 4, price: 16500 })), day(PREV, 1), null);              // 終了日が空のまま退会
  CR.run('CW2#8', 'CW2', 8, JSON.stringify(row({ freq: 4, price: 16500 })), day(PREV, 1), day(NEXT, 0) + 1);   // 今月末で終了を書いて退会
  await snapshot();
  const L = await owner({ monthKey: CUR });
  const w1 = lineOf(L, 'CW1', 'monthly'), w2 = lineOf(L, 'CW2', 'monthly');
  ok('★退会で終了日が空の行は「確認が要る」（withdrawn・未払いと言わない）', w1 && w1.state === 'check' && w1.reasons.includes('withdrawn'), JSON.stringify(w1));
  ok('退会でも終了日が書いてある最後の月は通常どおり（withdrawn を付けない）', w2 && w2.state !== 'check' && !w2.reasons.includes('withdrawn'), JSON.stringify(w2));
  d.exec(`DELETE FROM calc_contract_rows WHERE customer_id IN ('CW1', 'CW2')`); d.exec(`DELETE FROM customers WHERE customer_id IN ('CW1', 'CW2')`);
  await snapshot();
}

// ---------------- 本番の設定（2026-12-01：サーバーだけ on・トレーナーと画面は off） ----------------
{
  const { readFileSync } = await import('node:fs');
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../../liff/pay.js', import.meta.url), 'utf8');
  const live = (re) => toml.split('\n').filter((l) => !/^\s*#/.test(l) && re.test(l));
  //   ★2026-12-04 off に戻した（支払いの写しが D1 の1日の書き込み枠を食った）。on に戻すのは「変わったときだけ送る」を入れた後
  ok('wrangler.toml：PAY = "on" がちょうど1行（2026-12-04 §16 印だけ進める を入れてから戻す・設計75 §16-7 段2）', live(/^\s*PAY\s*=/).length === 1 && live(/^PAY = "on"$/).length === 1, JSON.stringify(live(/^\s*PAY\s*=/)));
  ok('wrangler.toml：PAY_TRAINER は書かない（オーナー以外は 503）', live(/^\s*PAY_TRAINER\s*=/).length === 0);
  ok('liff/pay.js：PAY_UI_ON は false のまま（?pay=1 の端末だけ）', /^\s*var PAY_UI_ON = false;\s*$/m.test(ui) && !/PAY_UI_ON\s*=\s*true/.test(ui));
}

_setPayAllowForTest(null);
console.log(`${fail ? '❌' : '✅'} 支払いの記録・入口から（設計75） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
