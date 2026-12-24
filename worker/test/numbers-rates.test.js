// 設計84 §30：トレーナーごとの契約率・継続率（決定0313）を入口（index.js）から通す検査（本物の SQLite に schema.sql と全 migration）
//   実行: node worker/test/numbers-rates.test.js
//   1. 分母は予約の表（bookings）の体験：入口ごと（LINE・代行・Web・招待・S3 の枠を作る）に1件ずつ入れて全部が数わる・取消は入らない・90日の境
//   2. 結果は trial_log（鍵＝b1_event_id）：来なかった体験は分母に入れない・結べない／未入力は「結果の未入力」・取り消しの食い違い
//   3. 未統合：カレンダーだけの体験（trial_log にだけある）・HPB（billing の件数）は分母に入れず別に数える・種別の分からない予定は別に数える
//   4. 分母10未満はデータ不足・3未満は件数も出さない・担当ごとに混ざらない
//   5. 月の退会率：分母は月初の在籍（写しの担当）・休会は分母に入れない・今月は途中・3か月の平均は締まった月だけ
//   6. 見せる範囲：担当なし（?）はオーナーにだけ・n_mine は自分だけ・会員の名前を返さない・スイッチ off なら鍵が無い
//   ★会員・トレーナーの名前・ID は架空（会員A/B）
import { setup } from './karte-sqlite-env.mjs';
import { readFileSync } from 'node:fs';
import { monthKeyJst, addMonths } from '../src/lib/pay-due.js';
import { contractCounts, rateOf, churnCounts, churnView } from '../src/lib/trainer-rates.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const NOW = Date.now(), DAY = 86400000;
const CUR = monthKeyJst(NOW), PREV = addMonths(CUR, -1), PREV2 = addMonths(CUR, -2);
const S = setup();
const { env, d, call } = S;
env.NUMBERS = 'on'; env.NUMBERS_TRAINER = 'on'; env.NUMBERS_CACHE_MS = '0';

// ---- 予約の表の体験（入口ごと）----
const BK = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
  occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, origin, created_at, updated_at)
  VALUES (?, NULL, ?, NULL, ?, ?, ?, ?, ?, 1, ?, 1, ?, 0, ?, ?, ?, '', '', '', ?, ?, 1, 1)`);
let n = 0;
function bk(tid, at, o = {}) {
  const rid = 'R' + (++n), origin = o.origin || 'ledger';
  BK.run(rid, rid, tid, at, at + 3600000, o.kind || 'trial', o.bt == null ? '体験' : o.bt, o.status || 'booked', tid ? 1 : 0, origin === 'worker' ? 'unpaid' : 'unknown', origin === 'worker' ? 0 : 1, o.channel || 'line', o.ev === undefined ? 'E' + n : o.ev, origin);
  return 'E' + n;
}
const TL = d.prepare(`INSERT INTO trial_log (trial_id, route, basis, kind, start_at, trainer_id, attended, outcome, rev, received_at) VALUES (?, ?, 'none', '体験', ?, ?, ?, ?, 1, ?)`);
const tl = (id, tid, at, attended, outcome = '', route = 'admin') => TL.run(id, route, at, tid, attended, outcome, NOW);
const t0 = NOW - 10 * DAY;
tl(bk('t1', t0, { channel: 'line' }), 't1', t0, 'yes', 'joined');                                       // LINE の予約
tl(bk('t1', t0 + 1000, { channel: 'admin' }), 't1', t0 + 1000, 'yes', 'declined');                      // 代行
tl(bk('t1', t0 + 2000, { channel: 'web' }), 't1', t0 + 2000, 'no');                                     // Web（来なかった＝分母に入れない）
tl(bk('t1', t0 + 3000, { origin: 'calendar', channel: 'trial_hold' }), 't1', t0 + 3000, 'yes', 'considering', 'invite');   // 招待
tl(bk('t1', t0 + 4000, { origin: 'worker', kind: 'admin_hold', channel: 'admin_hold' }), 't1', t0 + 4000, '');          // S3 の枠を作る（結果の未入力）
bk('t1', t0 + 5000, { channel: 'line' });                                                                 // trial_log に結べない（結果の未入力）
tl(bk('t1', t0 + 6000, { status: 'cancelled' }), 't1', t0 + 6000, 'yes', 'joined');                      // 取消＝分母に入れない
tl(bk('t1', t0 + 7000), 't1', t0 + 7000, 'cancelled');                                                   // 予約は生きているのに結果は取り消し＝食い違い
bk('t1', t0 + 8000, { kind: 'normal', bt: '' });                                                          // 種別の分からない予定
tl('EMANUAL', 't1', t0 + 9000, 'yes', 'joined', 'sweep');                                                // 人がカレンダーに入れた体験（予約の表に無い）
tl(bk('t1', NOW - 90 * DAY - 60000), 't1', NOW - 90 * DAY - 60000, 'yes', 'joined');                     // 90日より前＝入れない
tl(bk('t1', NOW - 90 * DAY + 60000), 't1', NOW - 90 * DAY + 60000, 'yes', 'joined');                     // 90日の内＝入れる
tl(bk('t1', NOW + DAY), 't1', NOW + DAY, '');                                                             // まだ先＝入れない
tl('ESAMETIME', 't1', t0 + 1000, 'no');                                                                   // 同じ時刻・同じ担当でも鍵が違えば結ばない（予約の表に無い体験に数わる）
for (let i = 0; i < 10; i++) tl(bk('t2', t0 + i * 60000), 't2', t0 + i * 60000, 'yes', i < 3 ? 'joined' : 'declined');   // 担当2：来店10・入会3
for (let i = 0; i < 2; i++) tl(bk('OWN', t0 + i * 60000), 'OWN', t0 + i * 60000, 'yes', 'joined');                     // 店主：来店2＝件数も出さない
tl(bk('', t0 + 99000), '', t0 + 99000, 'yes', 'joined');                                                  // 担当なし
// HPB の体験（予約の表にも trial_log にも無い＝billing の件数）
d.prepare(`INSERT INTO numbers_counts_meta (id, batch_id, fp, computed_at, received_at, rows) VALUES (1, 7, 'f', ?, ?, 2)`).run(NOW - 60000, NOW - 60000);
d.prepare(`INSERT INTO numbers_counts (batch_id, month_key, trainer_key, type, done, upcoming, same_day) VALUES (7, ?, 't1', 'HPB体験', 1, 1, 0), (7, ?, 't1', 'HPB体験', 3, 0, 0)`).run(CUR, PREV);

// ---- 名簿の写し（各月の最初の写し）と今の名簿 ----
const CU = d.prepare(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, 1, 1)`);
const SN = d.prepare(`INSERT INTO numbers_member_snap (day, customer_id, trainer_id, status) VALUES (?, ?, ?, ?)`);
for (let i = 0; i < 12; i++) {
  const cid = 'M' + i, nm = '会員' + String.fromCharCode(65 + i);
  const tPrev = i === 0 ? 't1' : 't2';                             // M0 は前月初めは担当1・今月から担当2（担当が替わった）
  SN.run(PREV2 + '-01', cid, 't2', i === 11 ? '休会' : '');        // 前々月：M11 は休会＝分母に入れない
  SN.run(PREV + '-01', cid, tPrev, '');
  const left = i === 0 || i === 1 || i === 2;                       // 前月のうちに M0・M1・M2 が退会
  SN.run(CUR + '-03', cid, 't2', left ? '退会' : '');
  CU.run(cid, nm, 't2', left ? '退会' : (i === 3 ? '退会' : ''));   // 今月：M3 が退会（途中）
}

// ================================================================ スイッチ off
{
  const r = await call('U_t1', 'n_store');
  ok('NUMBERS_RATES off：rates の鍵が無い', r.status === 200 && !('rates' in r));
}
env.NUMBERS_RATES = 'on';
const st = await call('U_t1', 'n_store');
const T = (r, k) => (r.rates.trainers || []).find((x) => x.trainerId === k);
{
  const c = T(st, 't1').contract;
  ok('1 分母＝予約の表の体験（LINE・代行・招待・90日の内＝来店4）・Web の来なかった体験は分母に入れない・取消と90日より前とまだ先は入れない', c.state === 'thin' && c.den === 4 && c.num === 2 && c.noshow === 1, JSON.stringify(c));
  ok('2 結果の未入力＝結べない予約1・S3 の枠を作るの未入力1（来店にも未来店にも数えない）', c.unentered === 2, JSON.stringify(c));
  ok('3 食い違い2（予約は生きているのに結果が取り消し・予約は取消なのに結果は来た）＝分母に入れない', c.mismatch === 2, String(c.mismatch));
  ok('4 種別の分からない予定は別に数える', c.typeUnknown === 1);
  ok('5 予約の表に無い体験（人がカレンダーに入れた・鍵の違う同じ時刻の行）＝未統合 2（分母に入れない）', c.outside === 2, String(c.outside));
  ok('6 HPB の体験は billing の件数（今月・前月）で別に（分母に入れない）', T(st, 't1').hpb === 5 && st.rates.hpbKnown === true);
  const c2 = T(st, 't2').contract;
  ok('7 分母10以上で率（担当2：入会3／来店10）・担当ごとに混ざらない', c2.state === 'ok' && c2.num === 3 && c2.den === 10 && Math.abs(c2.rate - 0.3) < 1e-9 && c2.unentered === 0 && c2.typeUnknown === 0, JSON.stringify(c2));
  const c3 = T(st, 'OWN').contract;
  ok('8 分母が3未満は件数も出さない（来店2）', c3.state === 'suppressed' && !('num' in c3) && !('den' in c3) && !('rate' in c3), JSON.stringify(c3));
  ok('41 締めた月がまだ無い：closedState none（読めなかった error と分ける・関門③ 条件2）', st.rates.closedState === 'none' && st.rates.calMonths.length === 0, JSON.stringify([st.rates.closedState, st.rates.calMonths]));
  ok('9 期間（直近90日）を返す', st.rates.window.days === 90 && st.rates.window.to - st.rates.window.from === 90 * DAY);
}
{
  const ch = T(st, 't2').churn;
  const pm = ch.months.find((m) => m.month === PREV), p2 = ch.months.find((m) => m.month === PREV2), cm = ch.months.find((m) => m.month === CUR);
  ok('10 月の退会率の分母は月初の在籍（写しの担当）：前月 担当2 は在籍11（M0 は担当1）・退会2', pm && pm.state === 'ok' && pm.den === 11 && pm.num === 2 && !pm.partial, JSON.stringify(pm));
  ok('11 担当が替わった会員は月初の担当に付く（前月 担当1：在籍1＝件数も出さない）', (T(st, 't1').churn.months.find((m) => m.month === PREV) || {}).state === 'suppressed');
  ok('12 休会は分母に入れない（前々月 担当2：在籍11・退会0）', p2 && p2.den === 11 && p2.num === 0, JSON.stringify(p2));
  ok('13 今月は途中（partial）・今の名簿で退会を数える（M3）', cm && cm.partial === true && cm.num === 1 && cm.den === 9, JSON.stringify(cm));
  ok('14 3か月の平均は締まった月（今月を除く・分母10以上）だけ', ch.avg.state === 'ok' && ch.avg.months === 2 && Math.abs(ch.avg.rate - (2 / 11 + 0) / 2) < 1e-9, JSON.stringify(ch.avg));
}
{
  ok('15 トレーナーには担当なし（?）の行が無い', !st.rates.trainers.some((x) => x.trainerId === '?'));
  const o = await call('U_OWN', 'n_store');
  ok('16 オーナーには担当なしの行', T(o, '?') && T(o, '?').contract.state === 'suppressed');
  ok('17 会員の名前・顧客の ID・予定の ID を返さない', !/会員|"M\d|"E\d|customer/.test(JSON.stringify(st.rates)));
  const m = await call('U_t1', 'n_mine');
  ok('18 n_mine は自分の分だけ（同じ数）', m.rates.trainers.length === 1 && m.rates.trainers[0].trainerId === 't1' && m.rates.trainers[0].contract.den === 4 && m.rates.trainers[0].contract.outside === 2, JSON.stringify(m.rates));
}
// ================================================================ カレンダーの体験（HPB・手入力）を分母の母集団に足す（設計84 §30-1b・billing の締めの明細）
{
  const B = NOW - 3000;
  d.prepare(`INSERT INTO numbers_closed_batches (month_key, batch_id, source, billing_version, cutover, switch_apply, close_id, expect_rows, complete, received_at) VALUES (?, ?, 'close', 'v', '', 0, '', 5, 1, ?)`).run(PREV, B, NOW);
  const CR = d.prepare(`INSERT INTO numbers_closed_rows (month_key, batch_id, n, row_kind, key_kind, key, start_at, trainer_key, type, attendees, sale, reward) VALUES (?, ?, ?, 'd', 'ev', ?, ?, ?, ?, 1, 0, 0)`);
  CR.run(PREV, B, 1, 'H1', t0, 't1', 'HPB体験');            // HPB の体験（予約の表にも trial_log にも無い）
  CR.run(PREV, B, 2, 'EMANUAL', t0 + 9000, 't1', '体験');   // 人がカレンダーに入れた体験（trial_log は来店・入会）
  CR.run(PREV, B, 3, 'E1', t0, 't1', '[RESERVED]体験');     // 予約の表にもある予定＝二重に数えない
  CR.run(PREV, B, 4, 'H2', t0, '?', 'HPB体験');             // 担当が決まらない＝率に混ぜない
  CR.run(PREV, B, 5, 'N1', t0, 't1', '通常');               // 体験でない
  d.prepare(`INSERT INTO numbers_closed_rows (month_key, batch_id, n, row_kind, key_kind, key, start_at, trainer_key, type, attendees, sale, reward) VALUES (?, ?, 6, 'd', '', '', ?, 't1', 'HPB体験', 1, 0, 0)`).run(PREV, B, t0);   // 鍵の無い明細
  CR.run(PREV, B, 7, 'E1#999', t0, 't1', '体験');           // 予定 ID の形でない鍵（#つき）＝予約の表の E1 と結べず二重に数えるおそれ
  const r = await call('U_t1', 'n_store');
  const c = T(r, 't1').contract;
  ok('23 手入力の体験を母集団に足す（trial_log の来店・入会＝来店 4→5・入会 2→3）・予約の表にもある予定は二重に数えない', c.den === 5 && c.num === 3 && c.manual === 1, JSON.stringify(c));
  ok('24 HPB の体験を母集団に足す（結果が無い＝結果の未入力 2→3・分母から黙って落とさない）', c.hpb === 1 && c.unentered === 3, JSON.stringify(c));
  ok('25 カレンダーの明細と結んだ手入力は「予約の表に無い体験（trial_log だけ）」から外れる（2→1）', c.outside === 1, String(c.outside));
  ok('26 担当が決まらない体験は率に混ぜず件数だけ（全員に）', r.rates.unassigned === 1 && !r.rates.trainers.some((x) => x.trainerId === '?') && T(r, 't2').contract.den === 10);
  ok('27 締めた月はカレンダーの明細で数え、締めていない月だけ HPB の件数（今月の 2）', T(r, 't1').hpb === 2 && r.rates.calMonths.includes(PREV) && r.rates.uncovered.includes(CUR), JSON.stringify([T(r, 't1').hpb, r.rates.calMonths, r.rates.uncovered]));
  ok('29 結べない明細（鍵が空・予定 ID の形でない）は母集団に足さず「結べない明細」に数える（関門② 高2）', c.unlinkable === 2 && c.hpb === 1 && c.manual === 1 && c.den === 5, JSON.stringify(c));
  const m = await call('U_t1', 'n_mine');
  ok('28 n_mine も同じ数（担当で絞っても重複を除く鍵は全部の予約から）', m.rates.trainers[0].contract.den === 5 && m.rates.trainers[0].contract.hpb === 1);
  ok('42 締めた月がある：closedState ok', r.rates.closedState === 'ok' && m.rates.closedState === 'ok', JSON.stringify([r.rates.closedState, m.rates.closedState]));
  // ---- 関門③ 条件2：締めの明細を読めなかった（表が読めない）＝closedState error。「まだ締めた月が無い」と同じにしない
  d.exec('ALTER TABLE numbers_closed_rows RENAME TO numbers_closed_rows_x');
  //   （n_mine は報酬の確定の読みも同じ表を使う＝表ごと消すと別の理由で 500。率の読みは n_store と同じ ratesInputs）
  let e1;
  try { e1 = await call('U_t1', 'n_store'); } finally { d.exec('ALTER TABLE numbers_closed_rows_x RENAME TO numbers_closed_rows'); }
  const ce = T(e1, 't1');
  ok('43 明細を読めない：closedState error・締めた月を言わない', e1.status === 200 && e1.rates.closedState === 'error' && e1.rates.calMonths.length === 0, JSON.stringify([e1.status, e1.rates && e1.rates.closedState, e1.rates && e1.rates.calMonths]));
  ok('44 明細を読めない：明細を率に足さない（来店 5→4）・窓の月を全部締めていない月として HPB を件数で（前月3＋今月2）', ce.contract.den === 4 && !ce.contract.hpb && !ce.contract.manual && ce.hpb === 5 && e1.rates.uncovered.includes(PREV) && e1.rates.uncovered.includes(CUR), JSON.stringify([ce.contract, ce.hpb, e1.rates.uncovered]));
  const back = await call('U_t1', 'n_store');
  ok('45 表が戻れば ok に戻る', back.rates.closedState === 'ok' && T(back, 't1').contract.den === 5);
}

// ================================================================ 作り置き（I-NUM23）の世代に trial_log
{
  env.NUMBERS_CACHE_MS = '300000';
  const a = await call('U_t1', 'n_store');
  d.prepare(`UPDATE trial_log SET attended = 'yes', outcome = 'joined', received_at = ? WHERE trial_id = 'E5'`).run(NOW + 5000);
  const b = await call('U_t1', 'n_store');
  ok('22 体験の結果（trial_log）が届いたら作り置きを作り直す（来店 5→6）', T(a, 't1').contract.den === 5 && T(b, 't1').contract.den === 6 && b.builtAt > a.builtAt - 1, `${T(a, 't1').contract.den}→${T(b, 't1').contract.den}`);
  d.prepare(`UPDATE trial_log SET attended = '', outcome = '', received_at = ? WHERE trial_id = 'E5'`).run(NOW + 6000);
  env.NUMBERS_CACHE_MS = '0';
}
// ================================================================ 関門② 中3：予約の表に同じ b1_event_id の行が2つ
{
  const ins = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, origin, created_at, updated_at)
    VALUES (?, NULL, ?, NULL, 't1', ?, ?, 'trial', '体験', 1, ?, 1, 1, 0, 'unknown', 1, 'line', '', '', '', 'EDUP', 'ledger', 1, ?)`);
  ins.run('RDUPa', 'RDUPa', t0 + 50000, t0 + 50000 + 3600000, 'booked', 10);
  ins.run('RDUPb', 'RDUPb', t0 + 50000, t0 + 50000 + 3600000, 'booked', 20);
  tl('EDUP', 't1', t0 + 50000, 'yes', 'joined');
  const r = await call('U_t1', 'n_store');
  const c = T(r, 't1').contract;
  ok('30 同じ予定（b1_event_id）の2行は1つとして数える（来店 5→6・入会 3→4）・採らなかった行を数える', c.den === 6 && c.num === 4 && c.dupRows === 1, JSON.stringify(c));
  d.prepare(`UPDATE bookings SET status = 'cancelled' WHERE reservation_id = 'RDUPb'`).run();
  const c2 = T(await call('U_t1', 'n_store'), 't1').contract;
  ok('31 採るのは updated_at の新しい行＝新しい行が取消なら数えない（古い booked の行で数えない）', c2.den === 5 && c2.dupRows === 1, JSON.stringify(c2));
}

// ================================================================ 関門② 再確認：同じ予定の行が別の担当にあっても n_mine と n_store が同じ結論
{
  const ins = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, origin, created_at, updated_at)
    VALUES (?, NULL, ?, NULL, ?, ?, ?, 'trial', '体験', 1, ?, 1, 1, 0, 'unknown', 1, 'line', '', '', '', ?, 'ledger', 1, ?)`);
  ins.run('RX1', 'RX1', 't1', t0 + 70000, t0 + 70000 + 3600000, 'booked', 'EX', 10);       // 古い行：担当1・booked
  ins.run('RX2', 'RX2', 't2', t0 + 70000, t0 + 70000 + 3600000, 'cancelled', 'EX', 20);    // 新しい行：担当2・取消
  tl('EX', 't1', t0 + 70000, 'yes', 'joined');
  ins.run('RY1', 'RY1', 't1', t0 + 80000, t0 + 80000 + 3600000, 'booked', 'EY', 10);       // 古い行：期間の中
  ins.run('RY2', 'RY2', 't1', NOW + 5 * DAY, NOW + 5 * DAY + 3600000, 'booked', 'EY', 20); // 新しい行：時刻を期間の外（先）へ動かした
  tl('EY', 't1', t0 + 80000, 'yes', 'joined');
  const st2 = await call('U_t1', 'n_store');
  const mine1 = (await call('U_t1', 'n_mine')).rates.trainers[0].contract;
  const mine2 = (await call('U_t2', 'n_mine')).rates.trainers[0].contract;
  const s1 = T(st2, 't1').contract, s2 = T(st2, 't2').contract;
  ok('33 別の担当の新しい行が取消なら、担当1 の古い booked の行を来店・入会に数えない（n_store）', s1.den === 5 && s1.num === 3, JSON.stringify(s1));
  ok('34 n_mine（担当1）も n_store と同じ結論（来店・入会・重なった行）', mine1.den === s1.den && mine1.num === s1.num && mine1.dupRows === s1.dupRows && mine1.unentered === s1.unentered, JSON.stringify([mine1, s1]));
  ok('35 n_mine（担当2）も n_store と同じ結論（取消なのに来店＝食い違い）', mine2.mismatch === s2.mismatch && mine2.den === s2.den, JSON.stringify([mine2, s2]));
  ok('36 新しい行が期間の外へ動いた予定は、期間の中の古い行で数えない', s1.dupRows >= 2, String(s1.dupRows));
}

// ================================================================ 索引（migration 0059）：b1_event_id で引く読みが全表を読まない
{
  const idx = d.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_bk_b1_event'`).get();
  ok('37 本物の SQLite に全 migration を流すと bookings(b1_event_id) の索引がある', idx && /ON bookings\s*\(\s*b1_event_id\s*\)/.test(idx.sql), JSON.stringify(idx));
  const src = readFileSync(new URL('../src/lib/calc-inputs.js', import.meta.url), 'utf8');
  const q = (src.match(/const BC = '([^']+)';\s*const r = await env\.DB\.prepare\(`([\s\S]*?)`\)\.bind\(win\.from, win\.to, win\.from, win\.to\)/) || []);
  ok('38-0 契約率の読みの SQL を本物のソースから取り出せる', q.length === 3, String(q.length));
  const realSql = q.length === 3 ? q[2].replace(/\$\{BC\}/g, q[1]) : 'SELECT 1';
  const plan = d.prepare('EXPLAIN QUERY PLAN ' + realSql).all(1, 2, 1, 2).map((r) => r.detail).join(' / ');
  ok('38 契約率の読み（同じ b1_event_id の行）が索引を使う', /idx_bk_b1_event/.test(plan), plan);
  const plan2 = d.prepare(`EXPLAIN QUERY PLAN SELECT reservation_id FROM bookings WHERE b1_event_id = ?`).all('x').map((r) => r.detail).join(' / ');
  ok('39 b1_event_id の1件引きが索引を使う（全表を読まない）', /idx_bk_b1_event/.test(plan2) && !/SCAN bookings$/.test(plan2), plan2);
  let again = true; try { d.exec(readFileSync(new URL('../migrations/0059_bookings_b1_event_idx.sql', import.meta.url), 'utf8')); } catch (e) { again = false; }
  ok('40 migration 0059 は二度流しても通る（IF NOT EXISTS）', again);
}

// ================================================================ 純粋関数の境
{
  ok('19 rateOf：分母3未満＝suppressed・10未満＝thin・10以上＝ok', rateOf(1, 2).state === 'suppressed' && rateOf(1, 3).state === 'thin' && rateOf(1, 9).state === 'thin' && rateOf(1, 10).state === 'ok');
  const by = contractCounts([{ trainer_id: 'a', start_at: 5, kind: 'trial', book_type: '体験', status: 'booked', b1_event_id: 'x' }], [{ trial_id: 'x', trainer_id: 'b', start_at: 5, attended: 'yes', outcome: 'joined' }], 0, 10);
  ok('20 担当は予約の表の担当（結果の担当が違っても予約の側に付く）', by.get('a').came === 1 && !by.has('b'));
  const cv = churnView(churnCounts([{ month: '2026-10', day: '2026-10-01', rows: [{ customer_id: 'x', trainer_id: 'a', status: '' }] }], [], '2026-12').get('a'), '2026-12');
  const gap = churnCounts([{ month: '2026-10', day: '2026-10-01', rows: [{ customer_id: 'x', trainer_id: 'a', status: '' }] }, { month: '2026-12', day: '2026-12-01', rows: [{ customer_id: 'x', trainer_id: 'a', status: '退会' }] }], [{ customer_id: 'x', trainer_id: 'a', status: '退会' }], '2026-12').get('a');
  ok('32 次の写しがちょうど次の月でなければその月は数えない（10月の次が12月だけ＝10月は「—」・関門② 高1）', !gap || !gap.some((m) => m.month === '2026-10'), JSON.stringify(gap));
  ok('21 次の月の写しが無い月は数えない（—）', !cv || cv.months.length === 0, JSON.stringify(cv));
}
console.log(`numbers-rates: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
