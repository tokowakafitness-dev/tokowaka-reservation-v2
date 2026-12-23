// 設計90 §3-4・§3-5（統合）：招待の予定（仮押さえ・確定済み・直し中）を既存の処理がどう扱うかを固定する
//   実行: node worker/test/gas-trial-contract.test.js
//   空き枠（GAS・Worker）・分類・管理枠の一覧と削除（I-TRI13）・/resv の取り込み（I-TRI17）・Worker の calendarToBooking・計上（countable・reward）
//   ★値は架空
import { world, makeInvite, counter, jst, MIN, TR, USER, NAME, PE, LB, pluck } from './_trial-harness.mjs';
import { isBusyTitle } from '../src/lib/calclass.js';
import { calendarToBooking } from '../src/lib/booking-import.js';
import { countable } from '../src/lib/countable.js';

const { ok, done } = counter();

//   3つの時点の予定を作る：仮押さえ（券1）・確定済み（券2）・直し中（券3＝確定済みの担当の cal だけ仮押さえのまま）
const w = world();
const m1 = makeInvite(w, { start: jst(2026, 12, 9, 10, 0) });
const m2 = makeInvite(w, { start: jst(2026, 12, 9, 13, 0) });
const m3 = makeInvite(w, { start: jst(2026, 12, 9, 16, 0) });
w.ctx.trialInviteConfirm(USER, { inv: m2.inv, ...NAME });
let n = 0;
w.fail.set = (cal) => { if (cal === 'calA') return true; if (cal === 'B1') { n++; return n > 2; } return false; };
w.ctx.trialInviteConfirm('U00000000000000000000000000000u09', { inv: m3.inv, ...NAME });
w.fail.set = null;
const st = w.tickets().map((t) => t.status);
ok('Z0 3つの時点がそろった（open・used・repair_required）', JSON.stringify(st) === '["open","used","repair_required"]', JSON.stringify(st));
const b1 = w.live('B1'), ta = w.live('calA');

console.log('=== 空き枠・分類（§3-4） ===');
ok('K1 ★残っている予定は全部 GAS・Worker の両方で埋まり', [...b1, ...ta].every((e) => w.ctx._lbIsBusyTitle(e._t) && isBusyTitle(e._t)), [...b1, ...ta].map((e) => e._t).join(' / '));
const cls = (t) => w.ctx._lbClassifyBooking(t, 'B1', { b1Id: 'B1' });
ok('K2 仮押さえは parsed=false（_ が3未満＝billing も数えない）', cls('ブロック_招待の仮押さえ').parsed === false);
ok('K3 確定済みは mode=trial・会員のセッションにしない（残数に数えない・台帳に取り込まない）', cls(b1[1]._t).mode === 'trial' && cls(b1[1]._t).isSessionKind === false && cls(b1[1]._t).isMemberSession === false);
ok('K4 ★管理枠の一覧・削除の種類にならない（3つとも・I-TRI13）', [...b1, ...ta].every((e) => w.ctx._lbAdminSlotKind(e._d) === ''));
w.run(pluck(LB, 'deleteAdminSlot'));
w.ctx.requireTrainer = () => TR.O;
const del = w.ctx.deleteAdminSlot('Uowner', b1[1]._id);
ok('K5 ★deleteAdminSlot は確定済みの招待を消せない（NOT_ADMIN_SLOT）', del.code === 'NOT_ADMIN_SLOT' && !b1[1]._deleted);
ok('K6 deleteAdminSlot は仮押さえも消せない', w.ctx.deleteAdminSlot('Uowner', b1[0]._id).code === 'NOT_ADMIN_SLOT' && !b1[0]._deleted);

console.log('=== /resv の取り込み（§3-5・I-TRI17） ===');
w.run(['_lbResvTrim', '_lbResvNormEv', '_lbResvToday0', '_lbResvCalendarOnly'].map((f) => pluck(PE, f)).join('\n'));
w.run('function _lbResvStartMs(v){ return null; }');
const items = w.ctx._lbResvCalendarOnly([], { b1: w.live('B1'), trainers: { A: w.live('calA') } }, new w.FakeDate());
ok('R1 ★設計105 改訂5：招待の予定（仮押さえ・確定済み・直し中）は券ごとに kind trial の item 3つ（B1 と担当の予定の1組）', items.length === 3 && items.every((x) => x.kind === 'trial' && x.b1EventId && x.trainerEventId && /^T\d{14}[0-9a-f]{6}$/.test(x.ticket)), JSON.stringify(items));
ok('R2 ★送った体験の数を出す（trialCount 3・trial_skipped は無い）', items.trialCount === 3 && items.trialSkipped === undefined, String(items.trialCount));
ok('R3 照合の counts に trial_skipped を入れない（ok を妨げない鍵にも足さない＝gas-resv-s3-trial-import I5）', !/counts\.trial_skipped\s*=/.test(PE));
const adm = w.cals.B1._make('[RESERVED] 体験_テスト_甲野 様_line', jst(2026, 12, 10, 10, 0), jst(2026, 12, 10, 11, 30), '担当：テスト 一郎\nchannel：admin_hold\n作成：x(A)');
const items2 = w.ctx._lbResvCalendarOnly([], { b1: w.live('B1'), trainers: { A: w.live('calA') } }, new w.FakeDate());
ok('R4 今の未登録客の仮押さえ（admin_hold）は今までどおり取り込む', items2.length === 4 && items2.filter((x) => x.kind === 'admin_hold').length === 1);
const cb = await calendarToBooking({ kind: 'trial_invite', calendarId: 'B1', eventUid: 'x#1', trainerId: 'A', startAt: 1, endAt: 2 }, {});
ok('R5 ★Worker の calendarToBooking に trial_invite を渡すと cal_bad（二重の守り）', cb.ok === false && cb.code === 'cal_bad');

console.log('=== 計上（billing・reward と同じ規則） ===');
ok('V1 ブロック（仮押さえ）は計上しない', countable({ kind: 'block', status: 'booked', book_type: '' }).verdict === 'skip');
ok('V2 確定済みの招待は体験として数える（今の未登録客の体験と同じ題）', countable({ kind: 'trial', status: 'booked', book_type: '[RESERVED]体験' }).type === '体験');

console.log('=== 取り消しの後 ===');
const tk2 = w.tickets()[1];
w.ctx.trialInviteRevoke(TR.A, tk2.ticket_id);
ok('X1 取り消したら2つとも消える・台帳は触らない（line_reservations のシートを作らない）', !w.live('B1').some((e) => e._id === b1[1]._id) && !w.sheet('line_reservations'));

done('設計90 既存の処理での扱い');
