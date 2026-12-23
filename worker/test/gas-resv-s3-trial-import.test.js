// 設計105 改訂5 V-2：切り替えの取り込みが未来の招待の体験を kind=trial・origin=calendar で入れる（§3-3 ★・§5-2 ③）
//   実行: node worker/test/gas-resv-s3-trial-import.test.js
//   GAS は本物のソース（PushToEdge.js の _lbResvCalendarOnly・LineBooking.js の招待と S3 の W）を vm で・Worker は本物の SQLite（_resv-bridge.mjs）
//   I1 招待3つ（仮押さえ・確定済み・直し中）が item の kind 'trial' 3つ・券 ID で B1 と担当の予定を1組
//   I2 同じ時刻の2人の招待：券ごとに正しく組む（時刻で組まない）
//   I3 ★取り込んだ行で、切り替えの前の券（resv_id が空）を d1 の取り消し（trial_release・b1EventId）で当てる
//   I4 B1 の無い体験は trial_no_b1・券 ID の無い予定は trial_no_ticket・担当の時刻が違えば no_trainer_future（どれも書かない）
//   I5 照合は trial_skipped を出さない・NEUTRAL に trial_skipped を足していない
//   I6 照合の結果に段ごとの所要（秒）
//   ★値は架空
import { startD1 } from './_resv-bridge.mjs';
import { world, counter, TR, PE, pluck, jst, H } from './_trial-harness.mjs';
import { calendarToBooking, BOOKING_COLS } from '../src/lib/booking-import.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { ok, done } = counter();
const RESV_SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes', 'resv.js'), 'utf8');
const PE_FNS = ['_lbResvTrim', '_lbResvNormEv', '_lbResvToday0', '_lbResvCalendarOnly', '_lbResvTimer'];
const loadPE = (w) => { w.run(PE_FNS.map((f) => pluck(PE, f)).join('\n')); w.run('function _lbResvStartMs(v){ return null; }'); };
const items = (w) => w.ctx._lbResvCalendarOnly([], { b1: w.live('B1'), trainers: { A: w.live('calA'), B: w.live('calB'), C: w.live('calC') } }, new w.FakeDate());
const T1 = 'T20261207100000aaaaa1', T2 = 'T20261207100000bbbbb2';
const desc = (who, tk, mark) => '担当：' + who + '\n' + (mark || 'channel：invite_hold') + '\n券：' + tk + '\n作成：x';

// I1（ledger の世界で招待を3つ作る：仮押さえ・確定済み・直し中は gas-trial-contract と同じ作り方の一部）
{
  const w = world();
  loadPE(w);
  w.on('LB_TRIAL_INVITE');
  const s1 = jst(2026, 12, 9, 10, 0), s2 = jst(2026, 12, 9, 13, 0);
  w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: new Date(s1).toISOString() });
  w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: new Date(s2).toISOString() });
  const tk = w.tickets();
  const it = items(w);
  const byTk = (t) => it.find((x) => x.ticket === t.ticket_id) || {};
  ok('I1-1 ★招待2つ → kind trial の item 2つ・券 ID つき', it.length === 2 && it.every((x) => x.kind === 'trial') && tk.every((t) => byTk(t).ticket === t.ticket_id), JSON.stringify(it));
  ok('I1-2 ★b1EventId は券の hold_b1_id・trainerEventId は hold_tr_id・担当 A・時刻は B1', tk.every((t) => byTk(t).b1EventId === t.hold_b1_id && byTk(t).trainerEventId === t.hold_tr_id
     && byTk(t).trainerId === 'A' && byTk(t).startAt === Number(t.start_at) && byTk(t).endAt === Number(t.end_at)), JSON.stringify([tk, it]));
  ok('I1-3 trialSkipped は無い・trialCount は 2', it.trialSkipped === undefined && it.trialCount === 2, String(it.trialCount));
}
// I2 同じ時刻の2人（B1 の並びを担当の並びと逆に置く＝時刻で組むと取り違える）
{
  const w = world();
  loadPE(w);
  const s = jst(2026, 12, 10, 10, 0), e = s + 90 * 60000;
  const bC = w.cals.B1._make('ブロック_招待の仮押さえ', s, e, desc('仮名 三郎', T2));
  const bA = w.cals.B1._make('ブロック_招待の仮押さえ', s, e, desc('テスト 一郎', T1));
  const tA = w.cals.calA._make('ブロック_招待の仮押さえ', s, e, desc('テスト 一郎', T1));
  const tC = w.cals.calC._make('ブロック_招待の仮押さえ', s, e, desc('仮名 三郎', T2));
  const it = items(w), x1 = it.find((x) => x.ticket === T1) || {}, x2 = it.find((x) => x.ticket === T2) || {};
  ok('I2-1 ★券ごとに B1 と担当が組む（A＝券1・C＝券2）', it.length === 2 && x1.trainerId === 'A' && x1.b1EventId === bA._id && x1.trainerEventId === tA._id
     && x2.trainerId === 'C' && x2.b1EventId === bC._id && x2.trainerEventId === tC._id, JSON.stringify(it));
}
// I4 書かずに数える3つ（Worker の calendarToBooking）
{
  const w = world();
  loadPE(w);
  const s = jst(2026, 12, 11, 10, 0), e = s + 90 * 60000;
  w.cals.calA._make('ブロック_招待の仮押さえ', s, e, desc('テスト 一郎', T1));                             // B1 が無い
  w.cals.B1._make('ブロック_招待の仮押さえ', s + 3 * H, e + 3 * H, '担当：テスト 一郎\nchannel：invite_hold\n作成：x');   // 券 ID が無い
  w.cals.B1._make('ブロック_招待の仮押さえ', s + 6 * H, e + 6 * H, desc('テスト 一郎', T2));                // 担当の時刻が違う
  w.cals.calA._make('ブロック_招待の仮押さえ', s + 6 * H, e + 7 * H, desc('テスト 一郎', T2));
  const it = items(w);
  const codes = [];
  for (const x of it) { const t = await calendarToBooking(x, { runId: 'Rtest', at: 1 }); codes.push(t.ok ? 'ok' : t.code); }
  ok('I4-1 ★trial_no_b1・trial_no_ticket・no_trainer_future（どれも書かない）', codes.slice().sort().join(',') === 'no_trainer_future,trial_no_b1,trial_no_ticket', JSON.stringify([codes, it]));
}
// I3 本物の Worker：取り込んだ行で切り替えの前の券を d1 で取り消す
{
  const d1 = await startD1();
  d1.seedS3();
  const w = world({ d1, now: Date.now() });
  loadPE(w);
  w.on('LB_TRIAL_INVITE');
  const realGate = w.ctx._lbResvGate;
  w.ctx._lbResvGate = () => ({ mode: 'ledger' });   // 切り替えの前（ledger）に作った券＝D1 に行が無い・resv_id が空
  const d = new Date(Date.now() + 5 * 86400000); d.setHours(14, 0, 0, 0);
  const cr = w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: d.toISOString() });
  w.ctx._lbResvGate = realGate;
  const tk = w.tickets()[0] || {};
  ok('I3-0 準備：ledger で券ができた（resv_id は空・D1 に行なし）', cr && cr.success === true && !tk.resv_id && d1.q("SELECT COUNT(*) AS n FROM bookings WHERE kind = 'trial'")[0].n === 0, JSON.stringify([cr, tk]));
  //   取り込み（GAS の item → Worker の calendarToBooking → bookings）
  const it = items(w);
  for (const x of it) {
    const t = await calendarToBooking(x, { runId: 'Rtest_import', at: Date.now() });
    if (!t.ok) continue;
    d1.run(`INSERT INTO bookings (${BOOKING_COLS.join(', ')}) VALUES (${BOOKING_COLS.map(() => '?').join(', ')})`, ...BOOKING_COLS.map((k) => t.b[k] === undefined ? null : t.b[k]));
  }
  const row = d1.q("SELECT reservation_id, kind, origin, status, customer_id, b1_event_id, trainer_event_id, book_type, channel FROM bookings WHERE kind = 'trial'")[0] || {};
  ok('I3-1 ★取り込んだ行：kind trial・origin calendar・customer NULL・b1_event_id は券の hold_b1_id', row.origin === 'calendar' && row.status === 'booked' && row.customer_id === null
     && row.b1_event_id === tk.hold_b1_id && row.trainer_event_id === tk.hold_tr_id && row.book_type === '体験' && row.channel === 'trial_hold', JSON.stringify(row));
  const r = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  const after = d1.q('SELECT status FROM bookings WHERE reservation_id = ?', row.reservation_id)[0] || {};
  ok('I3-2 ★d1 の取り消し（trial_release・b1EventId）が取り込んだ行に当たる：cancelled・予定は消えた・券は revoked', r && r.success === true && after.status === 'cancelled'
     && w.live('B1').length === 0 && w.tickets()[0].status === 'revoked', JSON.stringify([r, after, w.tickets()[0].status]));
  await d1.close();
}
// I5・I6
{
  const rec = PE.slice(PE.indexOf('function _lbResvReconcileInner('), PE.indexOf('// ---- ④ 比較'));
  ok('I5-1 ★照合は trial_skipped を counts に入れない（代入の形で見る＝注釈に当たらない）', !/counts\.trial_skipped\s*=/.test(rec) && !/\.trialSkipped\s*=/.test(PE), '');
  const neutral = (RESV_SRC.match(/reconcile: new Set\(\[([^\]]*)\]\)/) || [])[1] || '';
  ok('I5-2 ★NEUTRAL（ok を妨げない鍵）に trial_skipped を足していない', neutral && !/trial/.test(neutral), neutral);
  ok('I5-3 取り込みの counts に cal_trial', /cal_trial: calItems\.trialCount \|\| 0/.test(PE));
  const w = world(); loadPE(w);
  const tm = w.ctx._lbResvTimer(); tm.mark('台帳'); tm.mark('カレンダー');
  ok('I6-1 段ごとの所要（秒）と今いる段', /^所要（秒）: 始め=\d+\.\d 台帳=\d+\.\d カレンダー=\d+\.\d・計 \d+\.\d・切れた段 カレンダー$/.test(tm.line('切れた段')), tm.line('切れた段'));
  ok('I6-2 ★成功・時間切れ・例外の3つとも所要を出す', (PE.match(/tm\.line\(/g) || []).length >= 3 && /照合: 時間切れ[^\n]*\\n' \+ tm\.line\('切れた段'\)/.test(PE), '');
}

done('設計105 改訂5 体験の取り込み');
