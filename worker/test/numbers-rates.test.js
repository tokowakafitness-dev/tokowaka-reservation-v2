// 設計84 §30：トレーナーごとの契約率・継続率（決定0313）を入口（index.js）から通す検査（本物の SQLite に schema.sql と全 migration）
//   実行: node worker/test/numbers-rates.test.js
//   1. 母集団は体験の記録（trial_log・設計84 §30-1c）：予約の表に無い記録の行も・遡った行（route=sweep）も数える・取り消し／rekeyed／カウンセリングは入れない・全期間の境（記録の最初の行〔取り消しの行も〕から今まで・今より先は入れない・設計84 §30-1d）
//   2. 担当は記録の trainer_id（予約の担当・紹介者では数えない）・来なかった体験は分母に入れない・結果が空は「結果の未入力」・食い違い（予約が取消でも記録が来店なら分母に入れて数える）
//   3. 記録に無い体験：予約の表・締めの明細にあって記録に同じ鍵の行が無いもの＝件数だけ（分母に入れない）・HPB（billing の件数）は参考で別に・種別の分からない予定は別に数える
//   4. 分母10未満はデータ不足・3未満は件数も出さない・担当ごとに混ざらない
//   5. 月の退会率：分母は月初の在籍（写しの担当）・休会は分母に入れない・今月は途中・3か月の平均は締まった月だけ
//   6. 見せる範囲：担当なし（?）はオーナーにだけ・n_mine は自分だけ・会員の名前を返さない・スイッチ off なら鍵が無い
//   ★会員・トレーナーの名前・ID は架空（会員A/B）
import { setup } from './karte-sqlite-env.mjs';
import { readFileSync } from 'node:fs';
import { monthKeyJst, addMonths } from '../src/lib/pay-due.js';
import { contractCounts, rateOf, churnCounts, churnView, rateWindow } from '../src/lib/trainer-rates.js';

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
  return o.ev === undefined ? 'E' + n : o.ev;
}
const TL = d.prepare(`INSERT INTO trial_log (trial_id, route, basis, kind, start_at, trainer_id, referrer_id, attended, outcome, repair, rev, received_at) VALUES (?, ?, 'none', ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
const tl = (id, tid, at, attended, outcome = '', route = 'admin', o = {}) => TL.run(id, route, o.kind == null ? '体験' : o.kind, at, tid, o.ref || '', attended, outcome, o.repair || '', NOW);
const t0 = NOW - 10 * DAY;
tl(bk('t1', t0, { channel: 'line' }), 't1', t0, 'yes', 'joined');                                       // LINE の予約
tl(bk('t1', t0 + 1000, { channel: 'admin' }), 't1', t0 + 1000, 'yes', 'declined');                      // 代行
tl(bk('t1', t0 + 2000, { channel: 'web' }), 't1', t0 + 2000, 'no');                                     // Web（来なかった＝分母に入れない）
tl(bk('t1', t0 + 3000, { origin: 'calendar', channel: 'trial_hold' }), 't1', t0 + 3000, 'yes', 'considering', 'invite');   // 招待
tl(bk('t1', t0 + 4000, { origin: 'worker', kind: 'admin_hold', channel: 'admin_hold' }), 't1', t0 + 4000, '');          // S3 の枠を作る（結果の未入力）
const E_NOLOG = bk('t1', t0 + 5000, { channel: 'line' });                                                 // 記録に無い体験（件数だけ）
tl(bk('t1', t0 + 6000, { status: 'cancelled' }), 't1', t0 + 6000, 'yes', 'joined');                      // 予約は取消なのに記録は来店＝記録を正として分母に・食い違い
tl(bk('t1', t0 + 7000), 't1', t0 + 7000, 'cancelled');                                                   // 予約は生きているのに記録は取り消し＝食い違い（分母に入らない）
bk('t1', t0 + 8000, { kind: 'normal', bt: '' });                                                          // 種別の分からない予定（記録に無い）
tl('EMANUAL', 't1', t0 + 9000, 'yes', 'joined', 'sweep');                                                // 人がカレンダーに入れた体験（予約の表に無い記録だけ）
tl(bk('t1', NOW - 90 * DAY - 60000), 't1', NOW - 90 * DAY - 60000, 'yes', 'joined');                     // 90日より前＝全期間なので入れる（設計84 §30-1d）
tl(bk('t1', NOW - 90 * DAY + 60000), 't1', NOW - 90 * DAY + 60000, 'yes', 'joined');                     // 90日の内＝入れる
tl(bk('t1', NOW + DAY), 't1', NOW + DAY, '');                                                             // まだ先＝入れない
tl('ESAMETIME', 't1', t0 + 1000, 'no');                                                                   // 記録だけ（来なかった）
tl('EBF', 't1', t0 + 11000, '', '', 'sweep');                                                             // 遡った行（結果が空＝結果の未入力）
tl(bk('t2', t0 + 12000), 't1', t0 + 12000, 'yes', 'joined');                                             // 予約の担当は t2・記録の担当は t1＝t1 に数える
tl('ECOUN', 't1', t0 + 13000, 'yes', 'joined', 'sweep', { kind: 'カウンセリング' });                      // 体験でない＝入れない
tl(bk('t1', t0 + 14000, { ev: 'EREK' }), 't1', t0 + 14000, 'cancelled', '', 'sweep', { repair: 'rekeyed' });   // 設計121：鍵をそろえた古い行（予約の表は古い鍵のまま）
tl('ENEW', 't1', t0 + 14000, 'yes', 'declined', 'sweep');                                                 //   その新しい鍵の行
tl('EKU', 't1', t0 + 15000, 'yes', 'joined', 'sweep', { kind: '' });                                      // 種別の読めない記録＝判定できない予定
tl('EREF', 't9', t0 + 16000, 'yes', 'joined', 'web', { ref: 't1' });                                      // 紹介者が t1・担当は t9＝t1 に数えない
for (let i = 0; i < 10; i++) tl(bk('t2', t0 + i * 60000), 't2', t0 + i * 60000, 'yes', i < 3 ? 'joined' : 'declined');   // 担当2：来店10・入会3
for (let i = 0; i < 2; i++) tl(bk('OWN', t0 + i * 60000), 'OWN', t0 + i * 60000, 'yes', 'joined');                     // 店主：来店2＝件数も出さない
tl(bk('', t0 + 99000), '', t0 + 99000, 'yes', 'joined');                                                  // 担当なし
tl('EOLD', 't1', NOW + 10 * DAY, 'yes', 'joined', 'sweep');                                             // 記録は今より先（数えない）・明細の鍵で引いて「在る」
tl(bk('t1', t0 + 17000, { ev: 'EMOV' }), 't1', NOW + 5 * DAY, 'yes', 'joined');                       // 予約は過去・記録は今より先へ動いた（記録が母集団＝数えない・予約の鍵で引いて記録に無いにも数えない）
// ---- 全期間の始まり（設計84 §30-1d）：記録の最初の行＝取り消しの行（NOW−300日）。それより前の予約の表の体験は照らさない
const T_FIRST = NOW - 300 * DAY;
tl('EFIRST', 't2', T_FIRST, 'cancelled', '', 'sweep');                                                    // 最初の行（取り消し＝母集団に入らないが、始まりは決める）
bk('t2', T_FIRST - 60000);                                                                                // 始まりより前の予約だけの体験＝記録に無い体験に数えない
bk('t2', T_FIRST + 50 * DAY);                                                                             // 始まりより後の予約だけの体験＝記録に無い体験 1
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
  ok('1 母集団は記録・全期間：来店9（LINE・代行・招待・取消の予約に来店の記録・人が入れた記録・90日より前と内・予約の担当が違う記録・鍵をそろえた新しい行）・入会6・来なかった2・取消とまだ先は入れない', c.state === 'thin' && c.den === 9 && c.num === 6 && c.noshow === 2, JSON.stringify(c));
  ok('2 結果の未入力＝S3 の枠を作るの未入力1・遡った行の結果が空1（来店にも未来店にも数えない）', c.unentered === 2, JSON.stringify(c));
  ok('3 食い違い2（予約は生きているのに記録は取り消し・予約は取消なのに記録は来店）・rekeyed の古い行は食い違いに数えない', c.mismatch === 2, String(c.mismatch));
  ok('4 種別の分からない予定（予約の表の1・記録の種別が読めない1）は別に数える', c.typeUnknown === 2, String(c.typeUnknown));
  ok('5 記録に無い体験（予約の表にだけある体験）＝1（分母に入れない）・rekeyed の鍵の予約は数えない', c.notInLog === 1 && !('outside' in c) && !('hpb' in c) && !('manual' in c), JSON.stringify(c));
  ok('6 HPB の体験は billing の件数（今月・前月）で別に（参考）', T(st, 't1').hpb === 5 && st.rates.hpbKnown === true);
  const c2 = T(st, 't2').contract;
  ok('7 分母10以上で率（担当2：入会3／来店10）・担当ごとに混ざらない', c2.state === 'ok' && c2.num === 3 && c2.den === 10 && Math.abs(c2.rate - 0.3) < 1e-9 && c2.unentered === 0 && c2.typeUnknown === 0, JSON.stringify(c2));
  const c3 = T(st, 'OWN').contract;
  ok('8 分母が3未満は件数も出さない（来店2）', c3.state === 'suppressed' && !('num' in c3) && !('den' in c3) && !('rate' in c3), JSON.stringify(c3));
  ok('41 締めた月がまだ無い：closedState none（読めなかった error と分ける・関門③ 条件2）', st.rates.closedState === 'none' && st.rates.calMonths.length === 0, JSON.stringify([st.rates.closedState, st.rates.calMonths]));
  ok('9 期間は全期間：始まり＝記録の最初の行（取り消しの行も）・終わり＝今・days を返さない', st.rates.window.all === true && st.rates.window.from === T_FIRST && st.rates.window.to >= NOW && st.rates.window.to <= Date.now() && st.rates.window.days === Math.ceil((st.rates.window.to - st.rates.window.from) / DAY), JSON.stringify(st.rates.window));
  //   移り変わり：端末に残る古い画面（main da566c1 の liff/numbers.js のまま凍結した表記の式）に新しい Worker の答えを渡しても undefined・null・NaN を出さない
  const OLD_LABEL = (R) => '契約率（直近' + R.window.days + '日）';
  const OLD_RULE = (days) => '契約率は直近' + (days || 90) + '日・来店した体験が分母';
  const oldTxt = OLD_LABEL(st.rates) + OLD_RULE(st.rates.window.days);
  ok('53 古い画面の表記に新しい答えを渡しても数字で出る（直近N日＝全期間の日数・undefined を出さない）', /^契約率（直近\d+日）契約率は直近\d+日/.test(oldTxt) && !/undefined|null|NaN/.test(oldTxt) && oldTxt.indexOf('直近' + Math.ceil(300 + (st.rates.window.to - NOW) / DAY) + '日') >= 0, oldTxt);
  const c2b = T(st, 't2').contract;
  ok('50 全期間の境：始まりより前の予約は照らさない・後は記録に無い体験（担当2：1）', c2b.notInLog === 1, JSON.stringify(c2b));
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
  ok('18 n_mine は自分の分だけ（同じ数）', m.rates.trainers.length === 1 && m.rates.trainers[0].trainerId === 't1' && m.rates.trainers[0].contract.den === 9 && m.rates.trainers[0].contract.notInLog === 1, JSON.stringify(m.rates));
  ok('46 担当不明の体験の件数＝母集団で担当が空の記録（1）', st.rates.unassigned === 1, String(st.rates.unassigned));
}
// ================================================================ 締めの明細で記録に無い体験を見つける（設計84 §30-1c・母集団には足さない）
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
  CR.run(PREV, B, 8, E_NOLOG, t0 + 5000, 't1', '体験');     // 予約の表にもあって記録に無い＝記録に無い体験は1件のまま
  CR.run(PREV, B, 9, 'EOLD', t0, 't1', '体験');             // 記録の行は期間の外にある＝鍵で引いて「在る」（記録に無いに数えない）
  CR.run(PREV, B, 10, 'EBF', t0 + 11000, 't1', 'HPB体験');  // 遡った HPB の行（記録に在る）
  const r = await call('U_t1', 'n_store');
  const c = T(r, 't1').contract;
  ok('23 明細は母集団に足さない（来店9・入会6のまま）', c.den === 9 && c.num === 6, JSON.stringify(c));
  ok('24 記録にも予約の表にも無い明細（HPB 1）を記録に無い体験に（1→2）・予約の表と明細の両方にある予定は1件・記録に在る鍵（今より先の記録も）は数えない', c.notInLog === 2, JSON.stringify(c));
  ok('25 記録に在る遡った HPB の行は母集団で数わり、結果が空＝結果の未入力のまま（2）', c.unentered === 2, String(c.unentered));
  ok('26 担当が決まらない明細は「?」の記録に無い体験＝トレーナーの率に混ぜない・担当不明の件数は母集団の「?」だけ', r.rates.unassigned === 1 && !r.rates.trainers.some((x) => x.trainerId === '?') && T(r, 't2').contract.den === 10);
  ok('27 締めた月の明細を読み、締めていない月だけ HPB の件数（今月の 2）', T(r, 't1').hpb === 2 && r.rates.calMonths.includes(PREV) && r.rates.uncovered.includes(CUR), JSON.stringify([T(r, 't1').hpb, r.rates.calMonths, r.rates.uncovered]));
  ok('29 結べない明細（鍵が空・予定 ID の形でない）は「結べない明細」に数える（関門② 高2）', c.unlinkable === 2 && c.den === 9, JSON.stringify(c));
  const m = await call('U_t1', 'n_mine');
  ok('28 n_mine も同じ数', m.rates.trainers[0].contract.den === 9 && m.rates.trainers[0].contract.notInLog === 2, JSON.stringify(m.rates.trainers[0].contract));
  const o2 = await call('U_OWN', 'n_store');
  ok('47 オーナーの「担当なし」の行に担当の決まらない明細の記録に無い体験（1）', T(o2, '?') && T(o2, '?').contract.notInLog === 1, JSON.stringify(T(o2, '?')));
  ok('42 締めた月がある：closedState ok', r.rates.closedState === 'ok' && m.rates.closedState === 'ok', JSON.stringify([r.rates.closedState, m.rates.closedState]));
  // ---- 関門③ 条件2：締めの明細を読めなかった（表が読めない）＝closedState error。「まだ締めた月が無い」と同じにしない
  d.exec('ALTER TABLE numbers_closed_rows RENAME TO numbers_closed_rows_x');
  //   （n_mine は報酬の確定の読みも同じ表を使う＝表ごと消すと別の理由で 500。率の読みは n_store と同じ ratesInputs）
  let e1;
  try { e1 = await call('U_t1', 'n_store'); } finally { d.exec('ALTER TABLE numbers_closed_rows_x RENAME TO numbers_closed_rows'); }
  const ce = T(e1, 't1');
  ok('43 明細を読めない：closedState error・締めた月を言わない', e1.status === 200 && e1.rates.closedState === 'error' && e1.rates.calMonths.length === 0, JSON.stringify([e1.status, e1.rates && e1.rates.closedState, e1.rates && e1.rates.calMonths]));
  ok('44 明細を読めない：母集団は変わらない（来店9）・予約の表の分の記録に無い体験は出す（1）・窓の月を全部締めていない月として HPB を件数で（前月3＋今月2）', ce.contract.den === 9 && ce.contract.notInLog === 1 && ce.hpb === 5 && e1.rates.uncovered.includes(PREV) && e1.rates.uncovered.includes(CUR), JSON.stringify([ce.contract, ce.hpb, e1.rates.uncovered]));
  const back = await call('U_t1', 'n_store');
  ok('45 表が戻れば ok に戻る', back.rates.closedState === 'ok' && T(back, 't1').contract.notInLog === 2);
}

// ================================================================ 作り置き（I-NUM23）の世代に trial_log
{
  env.NUMBERS_CACHE_MS = '300000';
  const a = await call('U_t1', 'n_store');
  d.prepare(`UPDATE trial_log SET attended = 'yes', outcome = 'joined', received_at = ? WHERE trial_id = 'E5'`).run(NOW + 5000);
  const b = await call('U_t1', 'n_store');
  ok('22 体験の結果（trial_log）が届いたら作り置きを作り直す（来店 9→10）', T(a, 't1').contract.den === 9 && T(b, 't1').contract.den === 10 && b.builtAt > a.builtAt - 1, `${T(a, 't1').contract.den}→${T(b, 't1').contract.den}`);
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
  ok('30 同じ予定（b1_event_id）の2行は1つとして数える（来店 9→10・入会 6→7）・採らなかった行を数える', c.den === 10 && c.num === 7 && c.dupRows === 1 && c.mismatch === 2, JSON.stringify(c));
  d.prepare(`UPDATE bookings SET status = 'cancelled' WHERE reservation_id = 'RDUPb'`).run();
  const c2 = T(await call('U_t1', 'n_store'), 't1').contract;
  ok('31 採るのは updated_at の新しい行＝新しい行が取消で記録が来店なら、記録を正として分母のまま食い違いに数える（2→3）', c2.den === 10 && c2.dupRows === 1 && c2.mismatch === 3, JSON.stringify(c2));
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
  ok('33 記録が母集団：別の担当の新しい予約が取消でも、記録（担当1・来店・入会）で数える・食い違いは記録の担当に（n_store）', s1.den === 12 && s1.num === 9 && s1.mismatch === 4 && s2.mismatch === 0, JSON.stringify([s1, s2]));
  ok('34 n_mine（担当1）も n_store と同じ結論（来店・入会・重なった行）', mine1.den === s1.den && mine1.num === s1.num && mine1.dupRows === s1.dupRows && mine1.unentered === s1.unentered, JSON.stringify([mine1, s1]));
  ok('35 n_mine（担当2）も n_store と同じ結論（取消なのに来店＝食い違い）', mine2.mismatch === s2.mismatch && mine2.den === s2.den, JSON.stringify([mine2, s2]));
  ok('36 新しい行が期間の外へ動いた予定は、期間の中の古い行を重なった行に数える（記録は期間の中で1件）', s1.dupRows === 3, String(s1.dupRows));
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
  //   設計84 §30-1d：全期間の始まりは1件引き（索引 idx_trial_log_start・全表を読まない）。本物のソースの文で確かめる
  const fq = (src.match(/prepare\('(SELECT MIN\(start_at\) AS m FROM trial_log)'\)/) || [])[1];
  const fplan = fq ? d.prepare('EXPLAIN QUERY PLAN ' + fq).all().map((r) => r.detail).join(' / ') : '';
  ok('52 全期間の始まり（MIN(start_at)）は索引で引く', !!fq && /idx_trial_log_start/.test(fplan) && !/SCAN trial_log$/.test(fplan), fplan);
}

// ================================================================ 純粋関数の境
{
  ok('19 rateOf：分母3未満＝suppressed・10未満＝thin・10以上＝ok', rateOf(1, 2).state === 'suppressed' && rateOf(1, 3).state === 'thin' && rateOf(1, 9).state === 'thin' && rateOf(1, 10).state === 'ok');
  const by = contractCounts([{ trainer_id: 'a', start_at: 5, kind: 'trial', book_type: '体験', status: 'booked', b1_event_id: 'x' }], [{ trial_id: 'x', trainer_id: 'b', referrer_id: 'a', start_at: 5, attended: 'yes', outcome: 'joined', kind: '体験' }], 0, 10);
  ok('20 担当は記録の担当（予約の担当・紹介者が a でも b に付く）', (by.get('b') || {}).came === 1 && (by.get('b') || {}).joined === 1 && !(by.get('a') && by.get('a').came));
  const b2 = contractCounts([], [{ trial_id: 'y', trainer_id: 'b', start_at: 50, attended: 'yes', outcome: 'joined', kind: '体験' }, { trial_id: 'z', trainer_id: 'b', start_at: 5, attended: 'cancelled', kind: '体験' }], 0, 10);
  ok('48 期間の外の記録と取り消しの記録は母集団に入らない', !b2.has('b'));
  const wn = rateWindow(1000, null), wf = rateWindow(1000, 1001), we = rateWindow(1000, 1000), wo = rateWindow(1000, 10), wb = rateWindow(1000, 'x');
  ok('51 rateWindow：記録が無い・読めない・最初の行が今かそれより先＝from＝to（何も数えない）・前なら from＝最初の行', wn.from === 1000 && wf.from === 1000 && we.from === 1000 && wb.from === 1000 && wo.from === 10 && wo.to === 1000 && wo.all === true, JSON.stringify([wn, wf, we, wo, wb]));
  ok('51b rateWindow の days は全期間の日数の切り上げ（記録が無ければ 0）', rateWindow(10 * DAY + 1, 0).days === 11 && rateWindow(10 * DAY, 0).days === 10 && wn.days === 0, JSON.stringify([rateWindow(10 * DAY + 1, 0), wn]));
  const b3 = contractCounts([], [], 0, 10, { rows: [{ key_kind: 'ev', key: 'q', trainer_key: 'a', start_at: 5, type: '体験' }, { key_kind: 'ev', key: 'q', trainer_key: 'a', start_at: 5, type: '体験' }], bookingIds: [] });
  ok('49 同じ鍵の明細が2行でも記録に無い体験は1件', b3.get('a').notInLog === 1 && b3.get('a').came === 0);
  const cv = churnView(churnCounts([{ month: '2026-10', day: '2026-10-01', rows: [{ customer_id: 'x', trainer_id: 'a', status: '' }] }], [], '2026-12').get('a'), '2026-12');
  const gap = churnCounts([{ month: '2026-10', day: '2026-10-01', rows: [{ customer_id: 'x', trainer_id: 'a', status: '' }] }, { month: '2026-12', day: '2026-12-01', rows: [{ customer_id: 'x', trainer_id: 'a', status: '退会' }] }], [{ customer_id: 'x', trainer_id: 'a', status: '退会' }], '2026-12').get('a');
  ok('32 次の写しがちょうど次の月でなければその月は数えない（10月の次が12月だけ＝10月は「—」・関門② 高1）', !gap || !gap.some((m) => m.month === '2026-10'), JSON.stringify(gap));
  ok('21 次の月の写しが無い月は数えない（—）', !cv || cv.months.length === 0, JSON.stringify(cv));
}
console.log(`numbers-rates: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
