// 設計105 S3 §4-1：取消（cancelReservationLine）の W の配線を入口から通す（GAS は本物のソースを vm で・Worker は本物の SQLite）
//   実行: node worker/test/gas-resv-s3-cancel.test.js
//   C1 d1 で無料の取消：Worker で確定 → 自分の予定（lbrid）を消す → 台帳の状態と備考（Worker の機械の文）→ キャンセルの記録（Worker と同じ時刻）→ ack commit
//   C2 D1 で既に取り消されている（台帳は confirmed のまま）→ ALREADY・何も書かない
//   C3 Worker に届かない → OUTCOME_PENDING・何も書かない（D1 の結果は分からない）
//   C4 予定が消せない → 取消は成功・cal の job は拾い役へ（pending）
//   C5 ledger のまま：確定を呼ばない・今どおり
process.env.TZ = 'Asia/Tokyo';   // 台帳の日時の文字（JST）を GAS と同じく読む
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, B1 } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const d1 = await startD1();
d1.seedS3();
const LUID = 'U' + '0'.repeat(32);
const cust = { customerId: 'M001', customerName: 'テスト 太郎', contractType: '通常', lineUserId: LUID };
const SAMA = '\u69d8';   // 題の「様」（実名の検査が名前と読まないよう分ける）
const iso = (ms) => new Date(ms).toISOString();
const opPhase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
function booked(w, day, h) {
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  const r = w.ctx._lbReserveCoreImpl(cust, { trainerId: 'B', startISO: iso(at(day, h)) }, 'line');
  if (!r.success) throw new Error('予約の準備に失敗: ' + JSON.stringify(r));
  return r.reservationId;
}

// C1
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 3, 10);
  const r = w.ctx.cancelReservationLine(LUID, rid, { opId: 'Gtest-c1-0000000001', cxl: { expect: 'free', reason: 'work', note: 'テストのひとこと' } });
  ok('C1-1 成功・無料', r.success === true && r.penalty === false, JSON.stringify(r));
  const b = d1.q('SELECT status, note_suffix FROM bookings WHERE reservation_id = ?', rid)[0];
  ok('C1-2 ★D1 は cancelled・op は committed・job は全部 done', b.status === 'cancelled' && opPhase('Gtest-c1-0000000001') === 'committed'
     && d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gtest-c1-0000000001'").every((j) => j.status === 'done'), JSON.stringify(b));
  ok('C1-3 ★自分の予定（B1・担当）を消した', w.st.live(B1).length === 0 && w.st.live('tcalB').filter((e) => e.title !== '出勤').length === 0);
  ok('C1-4 ★台帳の状態と備考は Worker の値', w.st.ledger[0][6] === 'cancelled' && w.st.ledger[0][8] === rid + b.note_suffix && b.note_suffix === '|無料取消', JSON.stringify(w.st.ledger[0]));
  const cn = d1.q('SELECT cancelled_at, reason_key, note FROM booking_cancel_notes WHERE res_id = ?', rid)[0];
  ok('C1-5 ★キャンセルの記録は1行・取消の時刻は D1 と同じ・理由とひとことも同じ', w.st.cn.length === 1 && w.st.cn[0][0] === rid && w.st.cn[0][1] === cn.cancelled_at
     && cn.reason_key === 'work' && w.st.cn[0][8] === 'work' && cn.note === 'テストのひとこと', JSON.stringify([w.st.cn[0], cn]));
  ok('C1-6 ロックは放してある', w.st.owner === null);
}
// C2
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 4, 10);
  d1.run("UPDATE bookings SET status = 'cancelled' WHERE reservation_id = ?", rid);
  const before = JSON.stringify(w.st.ledger) + w.st.live(B1).length;
  const r = w.ctx.cancelReservationLine(LUID, rid, { cxl: { expect: 'free' } });
  ok('C2-1 ★D1 で既に取消 → ALREADY・台帳も予定も変えない', r.success === false && r.code === 'ALREADY' && JSON.stringify(w.st.ledger) + w.st.live(B1).length === before && w.st.cn.length === 0, JSON.stringify(r));
}
// C3
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 5, 10);
  w.out.UrlFetchApp = { fetch: (url, opt) => { if (/\/resv\/confirm$/.test(url)) throw new Error('net'); return null; } };
  const before = JSON.stringify(w.st.ledger) + w.st.live(B1).length;
  const r = w.ctx.cancelReservationLine(LUID, rid, { cxl: { expect: 'free' } });
  ok('C3-1 ★Worker に届かない → OUTCOME_PENDING・何も書かない', r.success === false && r.code === 'OUTCOME_PENDING' && JSON.stringify(w.st.ledger) + w.st.live(B1).length === before, JSON.stringify(r));
}
// C4
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 6, 10);
  w.out.CalendarApp = { getCalendarById: () => { throw new Error('cal'); } };
  const r = w.ctx.cancelReservationLine(LUID, rid, { opId: 'Gtest-c4-0000000001', cxl: { expect: 'free' } });
  const jobs = d1.q("SELECT kind, status FROM booking_outbox WHERE op_id = 'Gtest-c4-0000000001' ORDER BY kind");
  ok('C4-1 ★予定が消せなくても取消は成功（D1 で確定済み）・cal の job は pending・残りは done', r.success === true
     && jobs.filter((j) => /^cal_/.test(j.kind)).every((j) => j.status === 'pending') && jobs.filter((j) => !/^cal_/.test(j.kind)).every((j) => j.status === 'done')
     && opPhase('Gtest-c4-0000000001') === 'committed' && w.st.ledger[0][6] === 'cancelled', JSON.stringify([r, jobs]));
}
// C6〜C8 印の無い予定（切り替えの前に作られたもの）：名前の照合は候補がちょうど1つのときだけ・別の予約の印の予定は触らない
const strip = (w) => { for (const id of [B1, 'tcalB']) for (const e of w.st.live(id)) { if (e.title === '出勤') continue; e.tags = {}; e.desc = e.desc.replace(/\nlbrid：.*$/, ''); } };
{
  const w = makeWorld({ d1, props: {} });
  const rid = booked(w, 8, 10);
  strip(w);
  w.st.addEvent(B1, '[RESERVED] 通常_テスト_テスト 太郎' + SAMA + '_line', at(8, 10), at(8, 11), { tags: { lbResId: 'Wother' } });   // 別の予約（印あり）
  const r = w.ctx.cancelReservationLine(LUID, rid, { opId: 'Gtest-c6-0000000001', cxl: { expect: 'free' } });
  const left = w.st.live(B1);
  ok('C6-1 ★印の無い自分の予定は名前の照合で消す・別の予約の印の予定は残す', r.success === true && left.length === 1 && left[0].tags.lbResId === 'Wother'
     && w.st.live('tcalB').filter((e) => e.title !== '出勤').length === 0
     && d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gtest-c6-0000000001'").every((j) => j.status === 'done'), JSON.stringify([r, left]));
}
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 9, 10);
  strip(w);
  w.st.addEvent(B1, '[RESERVED] 通常_テスト_テスト 太郎' + SAMA + '_line', at(9, 10), at(9, 11));   // 印の無い同じ名前の予定がもう1つ
  const r = w.ctx.cancelReservationLine(LUID, rid, { opId: 'Gtest-c7-0000000001', cxl: { expect: 'free' } });
  const jobs = d1.q("SELECT kind, status FROM booking_outbox WHERE op_id = 'Gtest-c7-0000000001'");
  ok('C7-1 ★候補が2つ（ambiguous）→ 予定は触らない・cal の job は拾い役へ・取消は成功', r.success === true && w.st.live(B1).length === 2
     && w.st.live('tcalB').filter((e) => e.title !== '出勤').length === 1
     && jobs.filter((j) => /^cal_/.test(j.kind)).every((j) => j.status === 'pending'), JSON.stringify([r, jobs]));
}
// C8 commit の ack が届かない → OUTCOME_PENDING（D1 は取消済み・段は confirmed のまま＝拾い役が決める）
{
  const w = makeWorld({ d1 });
  const rid = booked(w, 18, 10);
  const real = w.out.UrlFetchApp;
  w.out.UrlFetchApp = { fetch: (url, opt) => { if (/\/resv\/ack$/.test(url) && JSON.parse(opt.payload).commit === true) throw new Error('net'); return real.fetch(url, opt); } };
  const r = w.ctx.cancelReservationLine(LUID, rid, { opId: 'Gtest-c8-0000000001', cxl: { expect: 'free' } });
  ok('C8-1 ★commit が届かない → OUTCOME_PENDING・段は confirmed', r.success === false && r.code === 'OUTCOME_PENDING' && opPhase('Gtest-c8-0000000001') === 'confirmed', JSON.stringify(r));
}
// C5
{
  d1.exec("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  const w = makeWorld({ d1, props: { LB_RESV_MODE: 'ledger', LB_RESV_CUTOVER: '' } });
  const rid = booked(w, 7, 10);
  const r = w.ctx.cancelReservationLine(LUID, rid, { cxl: { expect: 'free' } });
  ok('C5-1 ★ledger：確定を呼ばずに今どおり', r.success === true && !w.st.fetched.some((f) => f.path === '/resv/confirm') && w.st.ledger[0][6] === 'cancelled'
     && w.st.ledger[0][8] === rid + '|無料取消' && w.st.live(B1).length === 0, JSON.stringify([r, w.st.fetched.map((f) => f.path)]));
  d1.exec("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
}

await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 取消の W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
