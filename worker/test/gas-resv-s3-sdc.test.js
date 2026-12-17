// 設計105 S3 §4-1：当日取消の訂正（undoSameDayCancel）の W の配線を入口から通す
//   実行: node worker/test/gas-resv-s3-sdc.test.js
//   U1 d1：Worker の op undo_sdc（consumed → cancelled・振替権の無効化）→ 振替権のシート（Worker と同じ時刻の文）→ 台帳（Worker の備考）→ B1 の [消化] を消す → commit
//   U2 振替権が D1 で使われている → TRANSFER_USED・何も書かない
//   U3 B1 の [消化] が見つからない → 訂正は成立・cal_b1 の job は拾い役へ
process.env.TZ = 'Asia/Tokyo';
const { startD1 } = await import('./_resv-bridge.mjs');
const { makeWorld, shift, B1 } = await import('./_gas-s3-world.mjs');
const { at } = await import('./_resv-s3-fixture.mjs');

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }
const d1 = await startD1();
d1.seedS3();
const LUID = 'U' + '0'.repeat(32), OWNER = { trainerId: 'A', role: 'owner' };
const iso = (ms) => new Date(ms).toISOString();
const opPhase = (opId) => (d1.q("SELECT json_extract(result_json, '$.phase') AS p FROM booking_ops WHERE op_id = ?", opId)[0] || {}).p;
const fmt = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 16).replace(/-/g, '/').replace('T', ' ');
//   d1 で予約し、当日取消（consumed）の状態を D1・台帳・シート・カレンダーに作る
function consumed(w, cid, day, opt = {}) {
  shift(w.st, 'tcalB', at(day, 7), at(day, 23));
  const r = w.ctx._lbReserveCoreImpl({ customerId: cid, customerName: 'テスト 太郎', contractType: '通常', lineUserId: LUID }, { trainerId: 'B', startISO: iso(at(day, 10)) }, 'line');
  if (!r.success) throw new Error('準備に失敗 ' + JSON.stringify(r));
  const rid = r.reservationId, now = Date.now();
  d1.run("UPDATE bookings SET status = 'consumed', note_suffix = '|当日消化取消' WHERE reservation_id = ?", rid);
  d1.run(`INSERT INTO booking_transfer_credits (credit_id, customer_id, granted_at, expires_at, used_at, used_by_rid, source_reservation_id, note, origin, import_run)
    VALUES (?, ?, ?, ?, ?, NULL, ?, '', 'worker', NULL)`, 'TC' + rid, cid, Math.floor(now / 60000) * 60000, now + 6 * 86400000, opt.used ? now : null, rid);
  w.st.ledger[w.st.ledger.length - 1][6] = 'consumed';
  w.st.ledger[w.st.ledger.length - 1][8] = rid + '|当日消化取消';
  for (const e of w.st.live(B1)) if (e.tags.lbResId === rid) { if (opt.noEvent) e.deleted = true; else e.title = e.title.replace(/^\[RESERVED\] /, '[消化] '); }
  for (const e of w.st.live('tcalB')) if (e.tags.lbResId === rid) e.deleted = true;
  w.st.tc.push([cid, fmt(now), fmt(now + 6 * 86400000), '', rid, '']);
  return rid;
}

// U1
{
  const w = makeWorld({ d1, actorTrainer: OWNER });
  const rid = consumed(w, 'M001', 3);
  const r = w.ctx.undoSameDayCancel(LUID, rid, { opId: 'Gtest-u1-0000000001' });
  const b = d1.q('SELECT status, note_suffix FROM bookings WHERE reservation_id = ?', rid)[0];
  const c = d1.q('SELECT note FROM booking_transfer_credits WHERE credit_id = ?', 'TC' + rid)[0];
  ok('U1-1 成功・振替権1つ無効化・[消化] を消した', r.success === true && r.creditsRevoked === 1 && r.calendarDeleted === 1, JSON.stringify(r));
  ok('U1-2 ★D1 は cancelled・op は committed・job は全部 done', b.status === 'cancelled' && opPhase('Gtest-u1-0000000001') === 'committed'
     && d1.q("SELECT status FROM booking_outbox WHERE op_id = 'Gtest-u1-0000000001'").every((j) => j.status === 'done'), JSON.stringify(b));
  ok('U1-3 ★台帳の備考は Worker の値・振替権のシートの文は D1 と同じ時刻', w.st.ledger[0][6] === 'cancelled' && w.st.ledger[0][8] === rid + b.note_suffix
     && w.st.tc[0][5].slice(0, 22) === c.note.slice(0, 22), JSON.stringify([w.st.ledger[0], w.st.tc[0], c]));
  ok('U1-4 B1 の [消化] は無い', w.st.live(B1).length === 0);
}
// U2
{
  const w = makeWorld({ d1, actorTrainer: OWNER });
  const rid = consumed(w, 'M002', 4, { used: true });
  const before = JSON.stringify([w.st.ledger, w.st.tc]);
  const r = w.ctx.undoSameDayCancel(LUID, rid);
  ok('U2-1 ★D1 で振替権が使われている → TRANSFER_USED・何も書かない', r.success === false && r.code === 'TRANSFER_USED' && JSON.stringify([w.st.ledger, w.st.tc]) === before, JSON.stringify(r));
}
// U3
{
  const w = makeWorld({ d1, actorTrainer: OWNER });
  const rid = consumed(w, 'M001', 5, { noEvent: true });
  const r = w.ctx.undoSameDayCancel(LUID, rid, { opId: 'Gtest-u3-0000000001' });
  const jobs = d1.q("SELECT kind, status FROM booking_outbox WHERE op_id = 'Gtest-u3-0000000001'");
  ok('U3-1 ★[消化] が見つからない → 訂正は成立・cal_b1 は拾い役へ・他は done', r.success === true && r.calendarDeleted === 0
     && jobs.every((j) => j.status === (j.kind === 'cal_b1' ? 'pending' : 'done')), JSON.stringify([r, jobs]));
}
await d1.close();
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 当日取消の訂正の W 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
