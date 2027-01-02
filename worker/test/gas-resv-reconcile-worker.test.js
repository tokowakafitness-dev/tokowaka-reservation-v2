// 設計105 改訂8：照合は Worker が作った予約（origin=worker）も台帳と比べる＝受付を d1 で再開した後でも §5-3 の戻しが通る
//   実行: node worker/test/gas-resv-reconcile-worker.test.js
//   GAS は本物のソース（予約・取消は S3 の W の節・照合は RESVTRUTH の節）・Worker は本物の SQLite（別スレッド）
//   RW1 取り込み（ledger の間）→ truth=d1 → d1 で予約（Worker が作る行）→ 照合 ok（match に数える・missing_in_d1 0）
//   RW2 同じ予約を d1 で無料の取消 → 照合 ok（キャンセルの記録も Worker の行と比べる）
//   RW3 ★台帳を手で変える（担当・状態・記録日時）と field: で ok=0（数えずに素通りしない）
//   RW4 ★台帳に無い Worker の予約（同期の経路で書けなかった）は d1_only・Worker の記録だけのキャンセルは cn_d1_only
//   RW5 戻し：照合の後に /resv/truth {to:'ledger'} が通る（取り直す前は NOT_READY）
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, B1 } = await import('./_gas-s3-world.mjs');
const { jst, NOW } = await import('./_resv-s3-fixture.mjs');
const { makeGas, ev, B1: B1G } = await import('./_resv-gas.mjs');

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
//   共通の土台の契約は来月1日から。予約の日（下の DAY）が今月になる日もあるので、この検査の M001 だけ今月1日からにする
{ const t = new Date(NOW + 9 * 3600000); d1.run("UPDATE calc_contract_rows SET start_ms = ? WHERE customer_id = 'M001'", jst(t.getUTCFullYear(), t.getUTCMonth() + 1, 1, 0)); }
const LUID = 'U' + '0'.repeat(32);
const cust = { customerId: 'M001', customerName: 'テスト 太郎', contractType: '通常', lineUserId: LUID };
const iso = (ms) => new Date(ms).toISOString();
//   予約の日＝今日（JST）の3日後。照合はカレンダーを「今日〜_lbBookingHorizonEnd（24日までは今月末・25日からは来月末）」しか読まない。
//   ★来月3日に置いていたときは、毎月1〜24日は範囲の外＝予定が読めず prop:end_mismatch で落ちていた（2027-01-02）。
//   3日後は、今日が24日以前なら今月の27日以前・25日以降なら来月の3日以前＝どの日に走らせても範囲の内側
const DAY = (() => { const d = new Date(NOW + 9 * 3600000 + 3 * 86400000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; })();
const at = (h) => jst(DAY.y, DAY.m, DAY.d, h);

// 1. ledger の間に取り込み（台帳は空）→ 完了した回
d1.run("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
const g0 = makeGas({ ledger: [], tc: [], cn: [], cals: { [B1G]: [] }, seq: 1 }, d1);
const ex = g0.ctx.lbResvExport({});
ok('RW0 取り込みが完了', /完了/.test(ex), ex);
// 2. 切り替えた（truth=d1・切り替えの時刻は今）
d1.run("UPDATE booking_meta SET truth = 'd1', changed_at = ? WHERE id = 1", Date.now());

const w = makeWorld({ d1 });
shift(w.st, 'tcalB', at(7), at(23));
//   照合の世界：S3 の世界の台帳・振替権・キャンセルの記録・B1 の予定をそのまま見る
function gasOf(mut) {
  const toEv = (calId) => w.st.live(calId).map((e) => ev({ id: e.id, title: e.title, desc: e.desc, s: e.s, e: e.e, tags: e.tags }));
  const ledger = w.st.ledger.map((r) => r.slice());
  if (mut) mut(ledger);
  return makeGas({ ledger, tc: w.st.tc.map((r) => r.slice()), cn: w.st.cn.map((r) => r.slice()), cals: { [B1G]: toEv(B1), tcalA: toEv('tcalA'), tcalB: toEv('tcalB') }, seq: 1 }, d1);
}
function reconcile(mut) { const g = gasOf(mut); const out = g.ctx.lbResvReconcile({}); return { out, last: g.ctx._LB_RESV_LAST }; }

// RW1
const r = w.ctx._lbReserveCoreImpl(cust, { trainerId: 'B', startISO: iso(at(10)) }, 'line');
ok('RW1-0 d1 で予約できた（Worker の行）', r.success === true && d1.q('SELECT origin FROM bookings WHERE reservation_id = ?', r.reservationId)[0].origin === 'worker', JSON.stringify(r));
const c1 = reconcile();
ok('RW1-1 ★Worker が作った予約も照合で一致に数える（ok=1）', c1.last.ok === 1 && /match=1/.test(c1.out) && !/missing_in_d1=[1-9]/.test(c1.out), c1.out);
// RW3（予約のある状態で）
ok('RW3-1 ★台帳の担当を手で変えると ok=0', reconcile((L) => { L[0][4] = 'A'; }).last.ok === 0);
ok('RW3-2 ★台帳の状態を手で変えると ok=0', reconcile((L) => { L[0][6] = 'cancelled'; }).last.ok === 0);
ok('RW3-3 ★台帳の記録日時を手で変えると ok=0', reconcile((L) => { L[0][10] = '2000/01/01 00:00'; }).last.ok === 0);
ok('RW4-1 ★台帳に無い Worker の予約は d1_only で ok=0', (() => { const x = reconcile((L) => { L.length = 0; }); return x.last.ok === 0 && /d1_only=1/.test(x.out); })());
// RW2
const cx = w.ctx.cancelReservationLine(LUID, r.reservationId, { cxl: { expect: 'free', reason: 'work', note: 'テストのひとこと' } });
ok('RW2-0 d1 で無料の取消', cx.success === true && w.st.cn.length === 1, JSON.stringify(cx));
const c2 = reconcile();
ok('RW2-1 ★取消の後も照合 ok（台帳の cancelled・キャンセルの記録が Worker の行と一致）', c2.last.ok === 1 && /cn_match=1/.test(c2.out), c2.out);
ok('RW4-2 ★Worker の記録だけにあるキャンセル（シートに無い）は cn_d1_only で ok=0', (() => {
  const g = gasOf(); g.ctx._lbSheet = ((orig) => (n) => (n === 'cancel_notes' ? { getLastRow: () => 1, getLastColumn: () => 14, getRange: () => ({ getValues: () => [] }) } : orig(n)))(g.ctx._lbSheet);
  const out = g.ctx.lbResvReconcile({}); return g.ctx._LB_RESV_LAST.ok === 0 && /cn_d1_only=1/.test(out); })());
// RW5：最後の照合（ok）を取り直してから戻す
d1.run("UPDATE booking_meta SET changed_at = ? WHERE id = 1", Date.now());
const back0 = d1.post('/resv/truth', { to: 'ledger' });
ok('RW5-1 照合を取り直す前の戻しは NOT_READY', back0.code === 'NOT_READY', JSON.stringify(back0));
const c3 = reconcile();
const back = d1.post('/resv/truth', { to: 'ledger' });
ok('RW5-2 ★Worker の予約と取消がある状態でも、照合の後なら台帳に戻せる', c3.last.ok === 1 && back.success === true, JSON.stringify([c3.out, back]));

// RW6 カレンダーだけの予定（枠・ブロック・体験）：d1 の間に Worker が作った行は予定 ID と時刻で当てる
{
  const g = makeGas({ ledger: [], tc: [], cn: [], cals: {}, seq: 1 }, null).ctx;
  const T = Date.now() + 86400000, H = 3600000;
  const item = (o) => Object.assign({ kind: 'admin_hold', calendarId: B1G, eventUid: o.b1 + '#' + T, trainerId: 'B', startAt: T, endAt: T + H, b1EventId: o.b1, trainerEventId: '' }, o);
  const wrow = (o) => Object.assign({ origin: 'worker', kind: 'admin_hold', row: [T, '', '', '', 'B', '', 'confirmed', '', '', o && o.ch ? o.ch : 'admin_hold'], end: T + H, b1: 'ev1', te: null }, o);
  const run = (items, rows) => { const c = {}; g._lbResvCalCompare(items, rows, 0, (k) => { c[k] = (c[k] || 0) + 1; }); return c; };
  const c1 = run([item({ b1: 'ev1' })], { W1: wrow({}) });
  ok('RW6-1 ★Worker の枠を B1 の予定 ID と時刻で当てる（cal_match）', c1.cal_match === 1 && !c1.cal_missing && !c1.cal_d1_only, JSON.stringify(c1));
  const c2 = run([], { W1: wrow({}) });
  ok('RW6-2 ★予定が無い Worker の枠は cal_d1_only', c2.cal_d1_only === 1, JSON.stringify(c2));
  const c3 = run([item({ b1: 'ev1', endAt: T + 2 * H })], { W1: wrow({}) });
  ok('RW6-3 ★時刻が違えば当てない（cal_missing と cal_d1_only）', c3.cal_missing === 1 && c3.cal_d1_only === 1, JSON.stringify(c3));
  const c4 = run([], { W2: wrow({ kind: 'trial', ch: 'trial' }) });
  ok('RW6-4 LP の体験（channel trial・予定に印が無い）は数えない', !c4.cal_d1_only, JSON.stringify(c4));
  const c4b = run([], { W2: wrow({ kind: 'trial', ch: 'trial_hold' }) });
  ok('RW6-4b ★招待の体験（channel trial_hold）の予定が消えていれば cal_d1_only（関門① 重）', c4b.cal_d1_only === 1, JSON.stringify(c4b));
  const c4c = run([item({ kind: 'trial', b1: 'ev9', ticket: 'T20270101000000abcdef' })], { W3: wrow({ kind: 'trial', ch: 'trial_hold', b1: 'ev9' }) });
  ok('RW6-4c 招待の体験は予定 ID と時刻で当たる', c4c.cal_match === 1 && !c4c.cal_d1_only, JSON.stringify(c4c));
  const c7 = run([item({ b1: 'ev1', trainerEventId: 'tev2' })], { W1: wrow({ end: T + 2 * H }), W2: wrow({ b1: 'evZ', te: 'tev2' }) });
  ok('RW6-7 ★B1 の予定 ID の行が時刻違いでも、担当の予定 ID の行を試す（関門① 中）', c7.cal_match === 1 && c7.cal_d1_only === 1, JSON.stringify(c7));
  const c9 = run([item({ b1: 'ev1', kind: 'block' })], { W1: wrow({}) });
  ok('RW6-9 ★予定と行の種類が違えば当てない（block の予定に admin_hold の行）', c9.cal_missing === 1 && c9.cal_d1_only === 1 && !c9.cal_match, JSON.stringify(c9));
  const c10 = run([item({ kind: 'trial', b1: 'ev9', ticket: 'T20270101000000abcdef' })], { W3: wrow({ kind: 'trial', ch: 'trial', b1: 'ev9' }) });
  ok('RW6-10 ★招待の体験の予定に LP の体験の行は当てない', c10.cal_missing === 1 && !c10.cal_match, JSON.stringify(c10));
  const c8 = run([item({ b1: 'ev1' })], { W1: wrow({}), W2: wrow({}) });
  ok('RW6-8 ★同じ予定 ID の Worker の行が2つなら、余った1つは cal_d1_only', c8.cal_match === 1 && c8.cal_d1_only === 1, JSON.stringify(c8));
  const c5 = run([item({ b1: 'evX', trainerEventId: 'tev1' })], { W1: wrow({ b1: null, te: 'tev1' }) });
  ok('RW6-5 担当の予定 ID でも当てる', c5.cal_match === 1, JSON.stringify(c5));
  const c6 = run([item({ b1: 'ev1' }), item({ b1: 'ev1', eventUid: 'dup#' + T })], { W1: wrow({}) });
  ok('RW6-6 ★1つの Worker の行に2つの予定は当てない（1つは cal_missing）', c6.cal_match === 1 && c6.cal_missing === 1, JSON.stringify(c6));
}

await d1.close();
console.log(`${fail ? '❌' : '✅'} gas-resv-reconcile-worker: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
