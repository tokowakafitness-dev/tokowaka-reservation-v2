// 設計105 S3 T7・T18（の cancel の分）：/resv/confirm {op:'cancel'} を index.js の fetch から本物の SQLite で通す
//   ★前日17時は Worker も同じ写しで判定し、GAS の値と違えば OUTCOME_CHANGED（何も書かない）
//   ★当日（consumed）で振替でなければ振替権を同じ batch で付与・キャンセルの記録は batch の後
//   実行: node worker/test/resv-cancel.test.js
import { fresh, post, reserve, q, n1, snap, at, NOW, newOp } from './_resv-s3-fixture.mjs';
import { RESV_RULES_VER, cancelSuffix, cancelOutcomeAt, cancelHash, normalizeCancel, ownerAfterRefusal, OWNER_AFTER_DAYS } from '../src/routes/resv-confirm.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const commitAll = (env) => env._db.prepare("UPDATE booking_ops SET result_json = json_set(result_json, '$.phase', 'committed') WHERE json_extract(result_json, '$.phase') = 'confirmed'").run();
const cancel = (o) => Object.assign({ op: 'cancel', opId: newOp(), actor: 'customer', customerId: 'M001', rulesVer: RESV_RULES_VER,
  outcome: 'free', cancelNote: { reasonKey: 'work', trainerReason: '', note: '', notified: 'slot' } }, o);

ok('P-1 備考の文（取り込みの NOTE_SUFFIX_RE に合う形）', cancelSuffix('free', 0) === '|無料取消' && cancelSuffix('consumed', 0) === '|当日消化取消'
   && /^\|無料取消（オーナー権限 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}）$/.test(cancelSuffix('owner_free', NOW)));
ok('P-2 前日17時より前は無料・後は当日（オーナーの無料はそのとき）', cancelOutcomeAt(NOW + 5 * 86400000, NOW, 'consumed') === 'free'
   && cancelOutcomeAt(NOW + 3600000, NOW, 'free') === 'consumed' && cancelOutcomeAt(NOW + 3600000, NOW, 'owner_free') === 'owner_free');

{
  const env = fresh();
  const r = await post(env, '/resv/confirm', reserve());
  const rid = r.reservations[0].reservationId, start = r.reservations[0].startAt;
  commitAll(env);
  const usedBefore = n1(env, "SELECT SUM(used) FROM monthly_quota WHERE customer_id = 'M001'");
  const s0 = snap(env);
  const ch = await post(env, '/resv/confirm', cancel({ reservationId: rid, expectStart: start, outcome: 'consumed' }));
  ok('T18-1 ★GAS が当日と送っても Worker の判定が無料なら OUTCOME_CHANGED・何も書かない', ch.code === 'OUTCOME_CHANGED' && ch.outcome === 'free' && snap(env) === s0, JSON.stringify(ch));
  ok('T7-20 期待の開始が違えば STATE_CONFLICT', (await post(env, '/resv/confirm', cancel({ reservationId: rid, expectStart: start + 60000 }))).code === 'STATE_CONFLICT' && snap(env) === s0);
  ok('T7-20b 別の会員の予約は STATE_CONFLICT', (await post(env, '/resv/confirm', cancel({ customerId: 'M002', reservationId: rid, expectStart: start }))).code === 'STATE_CONFLICT');
  ok('T7-20c オーナー以外のオーナーの無料は 400', (await post(env, '/resv/confirm', cancel({ reservationId: rid, expectStart: start, outcome: 'owner_free' })))._status === 400);
  const body = cancel({ reservationId: rid, expectStart: start, cancelNote: { reasonKey: 'work', trainerReason: '', note: 'テストのひとこと', notified: 'slot' } });
  const c1 = await post(env, '/resv/confirm', body);
  const b = q(env, 'SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
  ok('T7-21 ★無料の取消：cancelled・備考の文・write_token＝op・引当が消え used が1減る', c1.success && c1.outcome === 'free' && b.status === 'cancelled'
     && b.note_suffix === '|無料取消' && b.write_token === body.opId && n1(env, 'SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = ?', b.session_id) === 0
     && n1(env, "SELECT SUM(used) FROM monthly_quota WHERE customer_id = 'M001'") === usedBefore - 1, JSON.stringify(c1));
  ok('T7-22 振替権は付与しない（無料）・job は4つ（cal_b1・cal_trainer・ledger・cancel_note）', n1(env, 'SELECT COUNT(*) FROM booking_transfer_credits') === 0
     && q(env, 'SELECT kind FROM booking_outbox WHERE op_id = ? ORDER BY n', body.opId).map((x) => x.kind).join() === 'cal_b1,cal_trainer,ledger,cancel_note');
  const cn = q(env, 'SELECT * FROM booking_cancel_notes WHERE res_id = ?', rid)[0];
  ok('T7-23 キャンセルの記録（batch の後）：結果・誰が・理由・ひとこと・note_purged_at', c1.recordSaved === true && cn && cn.outcome === 'free' && cn.actor === 'customer'
     && cn.reason_key === 'work' && cn.note === 'テストのひとこと' && cn.note_purged_at === '' && cn.transfer === 'false' && cn.origin === 'worker', JSON.stringify(cn));
  ok('T14-3 ★応答にひとこと・顧客IDが出ない', !/テストのひとこと|M001/.test(JSON.stringify(c1)));
  const s1 = snap(env);
  ok('T16-5 同じ op の再送は元の結果・何も書かない', (await post(env, '/resv/confirm', body)).replay === true && snap(env) === s1);
  commitAll(env);
  ok('T7-24 ★もう取り消した予約の取消は STATE_CONFLICT', (await post(env, '/resv/confirm', cancel({ reservationId: rid, expectStart: start }))).code === 'STATE_CONFLICT' && snap(env) === s1);
}
{
  // 当日の取消：契約が今月から（M002）・開始は2〜5時間後（日をまたぐのは今が18時台より後のときだけ＝前日17時を必ず過ぎている）
  const env = fresh();
  env._db.prepare("UPDATE calc_contract_rows SET start_ms = ? WHERE customer_id = 'M002'").run(NOW - 40 * 86400000);
  const st = Math.ceil((NOW + 2 * 3600000) / 600000) * 600000;
  const r = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: st }));
  const rid = r.reservations && r.reservations[0].reservationId;
  commitAll(env);
  const body = cancel({ customerId: 'M002', reservationId: rid, expectStart: st, outcome: 'consumed', cancelNote: { reasonKey: '', trainerReason: '', note: '', notified: 'none' } });
  const c = await post(env, '/resv/confirm', body);
  const b = rid && q(env, 'SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
  const tc = q(env, 'SELECT * FROM booking_transfer_credits WHERE source_reservation_id = ?', rid)[0];
  ok('T7-25 ★当日の取消：consumed・備考の文・引当は残る（消化）', r.success && c.success && b.status === 'consumed' && b.note_suffix === '|当日消化取消'
     && n1(env, 'SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = ?', b.session_id) === 1, JSON.stringify([r.code, c]));
  ok('T7-26 ★振替権を同じ batch で付与（TC＋予約ID・6日後の23:59・job transfer_credit）', tc && tc.credit_id === 'TC' + rid && tc.origin === 'worker' && tc.used_at === null
     && tc.expires_at > NOW + 5 * 86400000 && tc.expires_at < NOW + 8 * 86400000 && n1(env, "SELECT COUNT(*) FROM booking_outbox WHERE kind = 'transfer_credit' AND op_id = ?", body.opId) === 1, JSON.stringify(tc));
  ok('T7-27 キャンセルの記録：ひとこと無し＝note_purged_at "-"', q(env, 'SELECT note_purged_at, note FROM booking_cancel_notes WHERE res_id = ?', rid).map((x) => x.note_purged_at + String(x.note)).join() === '-null');
  commitAll(env);
  // 振替の予約の当日取消には付与しない
  const r2 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: st + 1 * 3600000, channel: 'transfer', bookType: '振替' }));
  commitAll(env);
  const c2 = await post(env, '/resv/confirm', cancel({ customerId: 'M002', reservationId: r2.reservations[0].reservationId, expectStart: st + 1 * 3600000, outcome: 'consumed' }));
  ok('T7-28 ★振替の予約の当日取消には振替権を付与しない', c2.success && c2.credit === null && n1(env, 'SELECT COUNT(*) FROM booking_transfer_credits WHERE source_reservation_id = ?', r2.reservations[0].reservationId) === 0, JSON.stringify([r2.code, c2.code]));
  commitAll(env);
  // オーナーの無料（前日17時の後）
  const r3 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: st + 2 * 3600000 }));
  commitAll(env);
  const c3 = await post(env, '/resv/confirm', cancel({ actor: 'owner', customerId: 'M002', reservationId: r3.reservations[0].reservationId, expectStart: st + 2 * 3600000, outcome: 'owner_free' }));
  ok('T7-29 オーナーの無料：cancelled・オーナー権限の備考・振替権なし・記録は owner_free', c3.success && c3.status === 'cancelled' && /オーナー権限/.test(c3.noteSuffix)
     && q(env, 'SELECT outcome FROM booking_cancel_notes WHERE res_id = ?', r3.reservations[0].reservationId)[0].outcome === 'owner_free', JSON.stringify(c3));
  // 確認中の op がある会員の取消は PREVIOUS_PENDING
  commitAll(env);
  const r4 = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: st + 3 * 3600000 }));
  const s4 = snap(env);
  ok('T25-3 確認中の op がある会員の取消は PREVIOUS_PENDING', (await post(env, '/resv/confirm', cancel({ customerId: 'M002', reservationId: r4.reservations[0].reservationId, expectStart: st + 3 * 3600000, outcome: 'consumed' }))).code === 'PREVIOUS_PENDING' && snap(env) === s4);
}

// ============================================================
// 設計115：開始後のオーナーの無料取消（afterStart）。時計を進めて「開始を過ぎた」予約を作る
// ============================================================
{
  const env = fresh();
  env._db.prepare("UPDATE calc_contract_rows SET start_ms = ? WHERE customer_id = 'M002'").run(NOW - 40 * 86400000);
  const st = Math.ceil((NOW + 2 * 3600000) / 600000) * 600000;
  const r = await post(env, '/resv/confirm', reserve({ customerId: 'M002', startAt: st }));
  const rid = r.reservations && r.reservations[0].reservationId;
  commitAll(env);
  const b0 = q(env, 'SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
  const usedBefore = n1(env, "SELECT SUM(used) FROM monthly_quota WHERE customer_id = 'M002'");
  const realNow = Date.now;
  const jm = (ms) => { const d = new Date(ms + 9 * 3600000); return d.getUTCFullYear() * 100 + d.getUTCMonth(); };
  //   開始の1時間後（月をまたぐ時刻なら1分後）
  const later = jm(st + 3600000) === jm(st) ? st + 3600000 : st + 60000;
  const ownerAfter = (o) => cancel(Object.assign({ actor: 'owner', customerId: 'M002', reservationId: rid, expectStart: st, outcome: 'owner_free', afterStart: true,
    cancelNote: { reasonKey: '', trainerReason: '', note: '', notified: 'slot' } }, o));
  try {
    Date.now = () => later;
    const s0 = snap(env);
    ok('A-1 ★afterStart なしの開始後は今どおり STATE_CONFLICT（何も書かない）', (await post(env, '/resv/confirm', ownerAfter({ afterStart: undefined }))).code === 'STATE_CONFLICT' && snap(env) === s0);
    ok('A-2 ★オーナー以外・owner_free 以外の afterStart は 400', (await post(env, '/resv/confirm', ownerAfter({ actor: 'trainer' })))._status === 400
       && (await post(env, '/resv/confirm', ownerAfter({ outcome: 'free' })))._status === 400 && (await post(env, '/resv/confirm', ownerAfter({ afterStart: 'true' })))._status === 400 && snap(env) === s0);
    Date.now = () => st + (OWNER_AFTER_DAYS * 86400000) + 60000;
    ok('A-3 ★7日を超えた afterStart は STATE_CONFLICT（何も書かない）', (await post(env, '/resv/confirm', ownerAfter({}))).code === 'STATE_CONFLICT' && snap(env) === s0);
    Date.now = () => later;
    env._db.prepare('UPDATE sync_state SET synced_at = ?').run(later);   // 写しの鮮度（2時間）は時計を進めた分だけ新しくする
    const body = ownerAfter({});
    const c = await post(env, '/resv/confirm', body);
    const b = q(env, 'SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
    ok('A-4 ★開始後＋afterStart：cancelled・オーナー権限の備考・引当が消え used が1戻る・振替権なし', r.success && c.success && c.outcome === 'owner_free' && b.status === 'cancelled'
       && /^\|無料取消（オーナー権限 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}）$/.test(b.note_suffix) && n1(env, 'SELECT COUNT(*) FROM reservation_allocations WHERE reservation_id = ?', b0.session_id) === 0
       && n1(env, "SELECT SUM(used) FROM monthly_quota WHERE customer_id = 'M002'") === usedBefore - 1 && n1(env, 'SELECT COUNT(*) FROM booking_transfer_credits WHERE source_reservation_id = ?', rid) === 0, JSON.stringify([r.code, c]));
    ok('A-5 キャンセルの記録：owner・owner_free・cancelled_at > start_at', q(env, 'SELECT actor, outcome, cancelled_at, start_at FROM booking_cancel_notes WHERE res_id = ?', rid).map((x) => x.actor + x.outcome + (x.cancelled_at > x.start_at)).join() === 'ownerowner_freetrue');
    const s1 = snap(env);
    ok('A-6 ★同じ op の再送は元の結果・何も書かない／別の op は STATE_CONFLICT', (await post(env, '/resv/confirm', body)).replay === true && snap(env) === s1
       && (await post(env, '/resv/confirm', ownerAfter({}))).code === 'STATE_CONFLICT' && snap(env) === s1);
  } finally { Date.now = realNow; }
  //   指紋：afterStart が無い／偽は今の指紋と同じ・真だけ変わる
  const base = { opId: newOp(), actor: 'owner', customerId: 'M002', reservationId: 'R1', expectStart: 1, outcome: 'owner_free', cancelNote: {} };
  const h0 = await cancelHash(normalizeCancel(base)), hF = await cancelHash(normalizeCancel(Object.assign({}, base, { afterStart: false }))), hT = await cancelHash(normalizeCancel(Object.assign({}, base, { afterStart: true })));
  //   今の取消の指紋（設計105 の形のまま）を手で作って比べる
  const legacy = await (async () => { const n = normalizeCancel(base); const t = JSON.stringify({ op: 'cancel', actor: n.actor, cid: n.cid, rid: n.rid, start: n.expectStart, outcome: n.outcome,
    cn: [n.note.reasonKey, n.note.trainerReason, n.note.note, n.note.notified] }); const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join(''); })();
  ok('A-7 ★指紋：afterStart なし・偽は今の指紋と1文字も同じ・真だけ違う（反映をまたぐ再送を OP_REUSED にしない）', h0 === legacy && hF === legacy && hT !== legacy);
  const J = (y, m, d, h) => Date.UTC(y, m - 1, d, h - 9);
  ok('A-8 期間の判定（開始ちょうど・7日ちょうど・7日超・先月・JST の月初）', ownerAfterRefusal(J(2026, 12, 20, 12), J(2026, 12, 20, 12)) === 'not_started'
     && ownerAfterRefusal(J(2026, 12, 13, 12), J(2026, 12, 20, 12)) === null && ownerAfterRefusal(J(2026, 12, 13, 12) - 1, J(2026, 12, 20, 12)) === 'too_old'
     && ownerAfterRefusal(J(2026, 11, 30, 18), J(2026, 12, 2, 12)) === 'past_month' && ownerAfterRefusal(J(2026, 12, 1, 8), J(2026, 12, 3, 12)) === null);
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 /resv/confirm（cancel）検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
