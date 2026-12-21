// 設計105 改訂3：reserve_many（まとめて予約 _lbBatchReserve・25日の自動予約 autoBookRecurringPatterns）を入口から通す
//   GAS は本物のソースを vm で・Worker は本物の SQLite（_resv-bridge.mjs）。会員・トレーナーは架空の値だけ
//   実行: node worker/test/gas-resv-s3-many.test.js
//   M1 3件（別の日）が1つの op（confirm は1回）・committed・予定は B1・担当に3つずつ・台帳3行（Worker の ID）
//   M2 ★2件目以降の判定に前の件が仮の予約として入る（台帳の読みの数・book_type が今の1件ずつと同じ）
//   M3 Worker の NO_REMAIN（items）→ 外して同じ op_id で送り直す（OP_REUSED にならない）
//   M4 2回目の読みで1件が重なる → 全部の予定を消して void → 残りを '#2' で取り直す
//   M5 ★同じ日の2件 → 回が2つ（op が2つ）
//   M6 同じ op_id を前の実行が使っていれば（OP_REUSED）'#2'
//   M7 commit が届かない → まとめて予約は OUTCOME_PENDING（created に入れない・お知らせなし）
//   M8 ledger：今のまま（reserve_many を呼ばない・台帳の ID は 'L'…）
//   M9 items の無い SLOT_TAKEN → 1件ずつに戻す
//   A1 自動予約（d1）：会員ごとに1つの op（'A'+yyyyMM+'_'+会員）・冪等の印・お知らせ
//   A2 自動予約で commit が届かない → 保留（冪等の印なし・お知らせなし）／その会員のまとめて予約は PREVIOUS_PENDING
process.env.TZ = 'Asia/Tokyo';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startD1 } from './_resv-bridge.mjs';
import { makeWorld, B1 } from './_gas-s3-world.mjs';
import { jst, nm } from './_resv-s3-fixture.mjs';
import { pluckFnFrom as pluckFn } from './_gas-lock-src.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ALLOC = readFileSync(join(process.env.GAS_DIR || join(HERE, '../../gas'), 'Allocate.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const atM = (k, d, h = 10) => jst(nm.y, nm.m + k, d, h);   // 来月から k か月先の d 日 h 時（JST）
const iso = (ms) => new Date(ms).toISOString();
const phase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const cust = (cid) => ({ customerId: cid, customerName: 'テスト 太郎', contractType: '通常', lineUserId: 'U' + '0'.repeat(32) });
const real = (w) => w.st.live(B1).filter((e) => e.title.indexOf('[RESERVED]') >= 0);
const confirms = (w) => w.st.fetched.filter((f) => f.path === '/resv/confirm');

function world(o = {}) {
  const st0 = { notices: [], rows: o.rows || [] };
  const w = makeWorld(Object.assign({ d1, fns: ['_lbResvSessions', '_lbBatchReserve', '_lbS3BatchMany', 'autoBookRecurringPatterns', '_lbDatesOfWeekdayInMonth', '_lbRecurTime'],
    extra: {
      LB_BATCH_MAX: 12, LB_AUTOBOOK_RESULT_PREFIX: 'LB_AUTOBOOK_RESULT_',
      RP_COL: { PATTERN_ID: 1, CUSTOMER_ID: 2, WEEKDAY: 3, TIME: 4, TRAINER_ID: 5, ACTIVE: 6, SOURCE: 7, CREATED_AT: 8, LAST_MONTH: 9, NOTE: 10 },
      _lbTruthy: (v) => v === true,
      _lbRecurSheet: () => ({ getLastRow: () => st0.rows.length + 1, getRange: (r, c) => ({ getValues: () => st0.rows.map((x) => x.slice()), setValue: (v) => { st0.rows[r - 2][c - 1] = v; } }) }),
      _lbCustInfoById: (cid) => cust(cid),
      _lbResvSessionsWithLen: () => null,
      _lbNotifyAutoBook: (c, b, s) => st0.notices.push({ c, b: b.length, s: s.map((x) => x.code) }),
      _lbNotifyBatch: (ci, cr, sk) => st0.notices.push({ c: ci.customerId, b: cr.length, s: sk.map((x) => x.code) }),
    } }, o.w || {}));
  vm.runInContext(pluckFn(ALLOC, '_lbResvValsToSessions'), w.ctx);
  w.st0 = st0;
  //   担当 B は月をまたいで出勤（判定の空きを通す）
  w.st.addEvent('tcalB', '出勤', atM(0, 1, 0), atM(12, 1, 0));
  return w;
}
const batch = (w, cid, starts, opId) => w.ctx._lbBatchReserve(cust(cid), starts.map((ms) => ({ trainerId: 'B', startISO: iso(ms) })), 'line', opId);

// M1
{
  const w = world();
  const r = batch(w, 'M001', [atM(2, 3), atM(2, 4), atM(2, 5)], 'Gmany-m1-000000001');
  ok('M1-1 3件取れた', r.success === true && r.createdCount === 3 && r.skippedCount === 0, JSON.stringify(r));
  ok('M1-2 ★Worker への確定は1回・op は reserve_many・3件', confirms(w).length === 1 && confirms(w)[0].body.op === 'reserve_many' && confirms(w)[0].body.items.length === 3, JSON.stringify(confirms(w).map((f) => f.body.op)));
  ok('M1-3 op は committed', phase('Gmany-m1-000000001') === 'committed');
  ok('M1-4 予定は B1・担当に3つずつ（lbrid）・台帳3行（Worker の ID）', real(w).length === 3 && w.st.live('tcalB').filter((e) => e.title !== '出勤').length === 3
     && w.st.ledger.length === 3 && w.st.ledger.every((x) => /^W/.test(x[8])) && real(w).every((e) => /lbrid：W/.test(e.desc)), JSON.stringify(w.st.ledger.map((x) => x[8])));
  ok('M1-5 job は全部 done・お知らせ1通', d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gmany-m1-000000001'").every((x) => x.status === 'done') && w.st0.notices.length === 1);
}
// M2
{
  const w = world();
  const seen = [];
  w.ctx.getBookableRemaining = (cid) => {
    const n = w.ctx._lbResvSessions(cid).length;
    seen.push(n);
    return n >= 1 ? { ok: true, packKind: 'normal', consumeType: 'ticket', consumeRental: false } : { ok: true, packKind: 'normal', consumeType: 'monthly', monthlyType: '通常' };
  };
  const r = batch(w, 'M001', [atM(3, 3), atM(3, 4), atM(3, 5)], 'Gmany-m2-000000001');
  ok('M2-1 3件取れた', r.createdCount === 3, JSON.stringify(r));
  ok('M2-2 ★判定の台帳の読みに前の件が入る（0・1・2）', JSON.stringify(seen) === '[0,1,2]', JSON.stringify(seen));
  ok('M2-3 ★book_type は今の1件ずつと同じ（1件目は月額・2件目以降はチケット）', JSON.stringify(w.st.ledger.map((x) => x[13])) === '["通常","チケット","チケット"]', JSON.stringify(w.st.ledger.map((x) => x[13])));
  ok('M2-4 判定が終われば仮の予約は消える', w.ctx._lbResvSessions('M001').length === 3 && w.ctx._LB_S3_PEND === null);
}
// M3（M002：月4回＋繰越。6件のうち後ろの件は Worker が残数で断る）
{
  const w = world();
  const r = batch(w, 'M002', [3, 4, 5, 6, 7, 8].map((d) => atM(9, d)), 'Gmany-m3-000000001');
  ok('M3-1 前の件が取れて後ろの件は NO_REMAINING', r.createdCount >= 4 && r.skippedCount >= 1 && r.createdCount + r.skippedCount === 6 && r.skipped.every((x) => x.code === 'NO_REMAINING'), JSON.stringify(r));
  ok('M3-2 ★同じ op_id で送り直した（2回・OP_REUSED にならない）', confirms(w).length === 2 && confirms(w).every((f) => f.body.opId === 'Gmany-m3-000000001')
     && confirms(w)[1].body.items.length === r.createdCount, JSON.stringify(confirms(w).map((f) => [f.body.opId, f.body.items.length])));
  ok('M3-3 committed・予定と台帳は取れた件だけ', phase('Gmany-m3-000000001') === 'committed' && real(w).length === r.createdCount && w.st.ledger.length === r.createdCount);
}
// M4（2回目の読みで1件が重なる）
{
  let added = false;
  const w = world({ w: { onCreate: (id, ev, st) => { if (id === B1 && !added && ev.s === atM(4, 4)) { added = true; st.addEvent(B1, '手で入れた予定', atM(4, 4), atM(4, 4, 11)); } } } });
  const r = batch(w, 'M001', [atM(4, 3), atM(4, 4), atM(4, 5)], 'Gmany-m4-000000001');
  ok('M4-1 2件取れて1件は SLOT_TAKEN', r.createdCount === 2 && r.skippedCount === 1 && r.skipped[0].code === 'SLOT_TAKEN', JSON.stringify(r));
  ok('M4-2 ★1つ目の op は void・2つ目（#2）が committed', phase('Gmany-m4-000000001') === 'voided' && phase('Gmany-m4-000000001#2') === 'committed');
  ok('M4-3 予定は取れた2件と手の予定だけ・台帳2行', real(w).length === 2 && w.st.live(B1).length === 3 && w.st.ledger.length === 2, JSON.stringify(w.st.live(B1).map((e) => e.title)));
}
// M5（同じ日の2件）
{
  const w = world();
  const r = batch(w, 'M001', [atM(5, 3, 10), atM(5, 3, 14), atM(5, 4, 10)], 'Gmany-m5-000000001');
  ok('M5-1 3件取れた', r.createdCount === 3, JSON.stringify(r));
  ok('M5-2 ★回が2つ（同じ日の2件目は2つ目の op）', confirms(w).length === 2 && confirms(w)[0].body.items.length === 2 && confirms(w)[1].body.items.length === 1
     && confirms(w)[1].body.opId === 'Gmany-m5-000000001#2' && phase('Gmany-m5-000000001#2') === 'committed', JSON.stringify(confirms(w).map((f) => [f.body.opId, f.body.items.length])));
  const p = w.st.fetched.map((f) => f.path).join(',');
  ok('M5-3 1つ目の回の commit の後に2つ目の判定・確定', p.indexOf('/resv/confirm,/resv/ack,/resv/confirm,/resv/ack') >= 0, p);
}
// M6（前の実行が同じ op_id を使った）
{
  const w = world();
  batch(w, 'M001', [atM(6, 3)], 'Gmany-m6-000000001');
  const w2 = world();
  const r = batch(w2, 'M001', [atM(6, 10)], 'Gmany-m6-000000001');
  ok('M6-1 ★OP_REUSED → #2 で取れた', r.createdCount === 1 && phase('Gmany-m6-000000001#2') === 'committed'
     && confirms(w2).map((f) => f.body.opId).join(',') === 'Gmany-m6-000000001,Gmany-m6-000000001#2', JSON.stringify(confirms(w2).map((f) => f.body.opId)));
}
// M9（D1 にあってカレンダーに無い予約と重なる：新しい世界は M1 の予定を持たない）
{
  const w = world();
  const r = batch(w, 'M001', [atM(2, 3), atM(2, 20)], 'Gmany-m9-000000001');
  ok('M9-1 ★1件ずつに戻して、重なった1件だけ SLOT_TAKEN・もう1件は取れた', r.createdCount === 1 && r.skippedCount === 1 && r.skipped[0].code === 'SLOT_TAKEN', JSON.stringify(r));
  ok('M9-2 1件ずつの op は親+#n+s+k', confirms(w).some((f) => f.body.op === 'reserve' && /^Gmany-m9-000000001#1s[12]$/.test(f.body.opId)), JSON.stringify(confirms(w).map((f) => [f.body.op, f.body.opId])));
}
// M7（M003：ペアのチケット・commit が届かない）
{
  const w = world({ w: { remain: { ok: true, packKind: 'pair', consumeType: 'ticket' }, fetchHook: (path, body) => (path === '/resv/ack' && body.commit === true ? { getResponseCode: () => 500, getContentText: () => '' } : null) } });
  const r = batch(w, 'M003', [atM(1, 3), atM(1, 4)], 'Gmany-m7-000000001');
  ok('M7-1 ★OUTCOME_PENDING・created に入れない・確かめる op を返す', r.success === false && r.code === 'OUTCOME_PENDING' && r.createdCount === 0 && r.pendingCount === 2 && r.opId === 'Gmany-m7-000000001', JSON.stringify(r));
  ok('M7-2 D1 は confirmed のまま・お知らせなし', phase('Gmany-m7-000000001') === 'confirmed' && w.st0.notices.length === 0);
}
// M7b 同じ日の2件目（次の回へ回した件）は、前の回が分からないまま止まったら取れなかった件として返す（どの欄にも出ない件を作らない）
{
  const w = world({ w: { fetchHook: (path, body) => (path === '/resv/ack' && body.commit === true ? { getResponseCode: () => 500, getContentText: () => '' } : null) } });
  const r = batch(w, 'M002', [atM(10, 6), atM(10, 6, 15)], 'Gmany-m7b-00000001');
  ok('M7b-1 ★1件目は確かめる op・同じ日の2件目は PREVIOUS_PENDING で取れなかった（送っていない）', r.code === 'OUTCOME_PENDING' && r.pendingCount === 1 && r.skippedCount === 1
     && r.skipped[0].code === 'PREVIOUS_PENDING' && confirms(w).length === 1, JSON.stringify(r));
  d1.post('/resv/void', { opId: 'Gmany-m7b-00000001' });   // 後の検査（同じ会員の自動予約）を PREVIOUS_PENDING にしないよう片づける
}
// M8（ledger）
{
  const w = world({ w: { props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: null }, fetchHook: (path) => (path === '/resv/status' ? { getResponseCode: () => 200, getContentText: () => JSON.stringify({ success: true, truth: 'ledger' }) } : null) } });
  delete w.props.LB_RESV_CUTOVER;
  const r = batch(w, 'M001', [atM(7, 3), atM(7, 4)], 'Gmany-m8-000000001');
  ok('M8-1 ledger は今のまま：確定を呼ばない・台帳の ID は L…', r.createdCount === 2 && confirms(w).length === 0 && w.st.ledger.every((x) => /^L/.test(x[8])), JSON.stringify([r, w.st.ledger.map((x) => x[8])]));
}
// A1（自動予約・M001 の来月：曜日の固定枠）
const wd = new Date(atM(0, 3)).getDay();
const rowFor = (cid, h) => ['P-' + cid, cid, wd, (h < 10 ? '0' : '') + h + ':00', 'B', true, '', '', '', ''];
const tk = nm.y + '-' + String(nm.m).padStart(2, '0');
{
  const w = world({ rows: [rowFor('M001', 16)] });
  const r = w.ctx.autoBookRecurringPatterns();
  const base = 'A' + tk.replace('-', '') + '_M001';
  const n = w.ctx._lbDatesOfWeekdayInMonth(nm.y, nm.m, wd, '16:00').filter((d) => d.getTime() > Date.now()).length;
  ok('A1-1 ★会員ごとに1つの op（A+yyyyMM+_会員）・committed', phase(base) === 'committed' && confirms(w)[0].body.opId === base && confirms(w)[0].body.actor === 'system', JSON.stringify(confirms(w).map((f) => f.body.opId)));
  ok('A1-2 取れた件は月4回まで（5件目は Worker の残数で取れなかった）・お知らせ1通・冪等の印', w.st0.notices.length === 1 && w.st0.notices[0].b === Math.min(4, n)
     && w.st0.rows[0][8] === tk && r.held === 0, JSON.stringify([w.st0.notices, n, w.st0.rows[0][8], r]));
}
// A2（M002 の来月：commit が届かない → 保留）
{
  const w = world({ rows: [rowFor('M002', 17)], w: { fetchHook: (path, body) => (path === '/resv/ack' && body.commit === true ? { getResponseCode: () => 500, getContentText: () => '' } : null) } });
  const r = w.ctx.autoBookRecurringPatterns();
  const base = 'A' + tk.replace('-', '') + '_M002';
  ok('A2-1 ★保留：冪等の印なし・お知らせなし・D1 は confirmed', r.held === 1 && w.st0.rows[0][8] === '' && w.st0.notices.length === 0 && phase(base) === 'confirmed', JSON.stringify([r, w.st0.rows[0], w.st0.notices, phase(base)]));
  const w2 = world();
  const r2 = batch(w2, 'M002', [atM(8, 3)], 'Gmany-a2-000000001');
  ok('A2-2 確認中の会員のまとめて予約は PREVIOUS_PENDING（何も書かない）', r2.createdCount === 0 && r2.skipped.length === 1 && r2.skipped[0].code === 'PREVIOUS_PENDING' && w2.st.ledger.length === 0, JSON.stringify(r2));
}

await d1.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
