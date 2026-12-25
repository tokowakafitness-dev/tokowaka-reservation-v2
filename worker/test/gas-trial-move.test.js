// 設計119：招待の体験の日時を変える（trialInviteMove）を入口から通す検査
//   実行: node worker/test/gas-trial-move.test.js
//   I-TRI25（2つの予定をその場で動かす・ID と trial_id と紹介者とお客様は変えない・読み直し・元へ戻す）
//   I-TRI26（open と used だけ・権限・日時の規則・自分の B1 を除いた重なり・3時間前・D1 の間は断る）
//   I-TRI27（お客様への LINE は used だけ1通・同じ時刻は SAME・押した本人に送らない・届かなければ担当へ・スイッチ）
//   ★値は架空
import { world, makeInvite, counter, jst, H, MIN, TR, USER, NAME, LINE_OF } from './_trial-harness.mjs';
import { contractCounts } from '../src/lib/trainer-rates.js';

const { ok, done } = counter();
const PII = /甲野 太郎|太郎|090-0000-0000|09000000000|U00000000000000000000000000000u0/;
const ISO = (ms) => new Date(ms).toISOString();
const S0 = jst(2026, 12, 9, 14, 0);   // makeInvite の既定の開始（今＝12/7 10:00）
const OWNER_LINE = 'U00000000000000000000000000000own';
const DAYMS = 86400000;
//   本番と同じ体験の表示（開始＋75分・設計92）。押さえる90分は TRIAL_SESSION_MINUTES のまま
const W = (o) => { const w = world(o); w.ctx.SETTINGS.TRIAL_SHOWN_MINUTES = 75; return w; };
function confirmed(o = {}) {
  const w = W(o.world);
  w.on('LB_TRIAL_MOVE', o.move || 'on');
  const m = makeInvite(w, o.invite || {});
  const c = w.ctx.trialInviteConfirm(USER, { inv: m.inv, ...NAME });
  if (!c.success) throw new Error('確定できない ' + JSON.stringify(c));
  w.fetches.length = 0; w.pushes.length = 0;
  return { w, m, tk: w.tickets()[0] };
}
function opened(o = {}) {
  const w = W(o.world);
  w.on('LB_TRIAL_MOVE', o.move || 'on');
  const m = makeInvite(w, o.invite || {});
  w.fetches.length = 0;
  return { w, m, tk: w.tickets()[0] };
}
const toUser = (w) => w.fetches.filter((f) => f.to === USER);

console.log('=== M 確定済み（used）を動かす ===');
{
  const { w, tk } = confirmed();
  const b1 = w.live('B1')[0], ta = w.live('calA')[0];
  const before = { ...w.log()[0] }, b1t = b1._t, b1d = b1._d, tat = ta._t, tad = ta._d;
  const NS = jst(2026, 12, 10, 11, 0);
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(NS) });
  ok('M1 変えられた（status=used・新しい日時の表示）', r.success === true && r.status === 'used' && r.startLabel === '12/10（木）11:00〜12:15', JSON.stringify(r));
  ok('M2 ★同じ予定をその場で動かした：ID・題・説明欄が同じ・時刻は新しい90分', w.live('B1').length === 1 && w.live('B1')[0] === b1 && b1._s === NS && b1._e === NS + 90 * MIN && b1._t === b1t && b1._d === b1d
     && w.live('calA').length === 1 && w.live('calA')[0] === ta && ta._s === NS && ta._t === tat && ta._d === tad);
  const t2 = w.tickets()[0], lg = w.log();
  ok('M3 券の時刻が新しい・予定の ID は券に保存したまま', t2.start_at === NS && t2.end_at === NS + 90 * MIN && t2.hold_b1_id === b1._id && t2.hold_tr_id === ta._id && t2.status === 'used');
  ok('M4 ★記録は1行のまま・trial_id＝B1 の予定 ID のまま・時刻だけ新しい・rev+1', lg.length === 1 && lg[0].trial_id === before.trial_id && lg[0].trial_id === b1._id && lg[0].start_at === NS && lg[0].end_at === NS + 90 * MIN && Number(lg[0].rev) === Number(before.rev) + 1);
  ok('M5 ★紹介者・担当・お客様（名前・電話・LINE ID・person_key）・流入元は変えない',
    ['route', 'referrer_id', 'trainer_id', 'source', 'medium', 'campaign', 'name', 'phone', 'line_user_id', 'person_key', 'created_at'].every((k) => String(lg[0][k]) === String(before[k])));
  ok('N1 ★お客様へ変更の LINE を1通（確定の文の形・新しい日時・料金を書かない）', toUser(w).length === 1
     && toUser(w)[0].text === '甲野 太郎 様\n\n体験のご予約の日時を変更しました。\n\n日時：12/10（木）11:00〜12:15\n担当：テスト 一郎\n場所：パーソナルジムTOKOWAKA 吉祥寺\nhttps://maps.google.com/?cid=242651090825663109\n\nご都合が変わった場合は、このトークでご連絡ください。'
     && !/円|料金/.test(toUser(w)[0].text), JSON.stringify(toUser(w)));
  ok('N2 ★押した本人（担当＝作った人）には送らない', w.fetches.filter((f) => f.to === LINE_OF.A).length === 0 && r.notice === 'sent');
  ok('O1 ★応答の鍵は許可リスト・名前と電話が応答と Logger に出ない', Object.keys(r).every((k) => ['success', 'code', 'message', 'status', 'startLabel', 'expiresLabel', 'notice'].includes(k)) && !PII.test(JSON.stringify(r)) && !w.logs.some((l) => PII.test(l)));
  ok('O2 空き枠の写しを作り直す', w.calsync >= 1);
  //   見回り（LB_TRIAL_LOG on）・掃除は動かした後の予定を正しいものとして扱う
  w.on('LB_TRIAL_LOG');
  const rc = w.ctx._lbTrialReconcile();
  ok('M6 ★見回りは行を足さない・直さない（二重にしない）', w.log().length === 1 && rc && rc.added === 0 && rc.fixed === 0, JSON.stringify(rc));
  w.ctx.lbTrialSweepTick();
  ok('M7 ★掃除は直し中にしない', w.tickets()[0].status === 'used');
  const again = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(NS) });
  ok('N3 ★同じ時刻への2回目（二度押し・送り直し）は SAME・何も書かず送らない', again.success === false && again.code === 'SAME' && toUser(w).length === 1 && Number(w.log()[0].rev) === Number(before.rev) + 1);
  //   数値（契約率）：動かした予定と記録は同じ鍵で結べる＝1件のまま
  const lr = w.log()[0];
  const by = contractCounts([], [{ trial_id: lr.trial_id, trainer_id: 'A', start_at: lr.start_at, attended: 'yes', outcome: 'joined', route: 'invite', kind: String(lr.kind), repair: String(lr.repair || '') }], NS - DAYMS, NS + DAYMS,
    { rows: [{ key: b1._id, key_kind: 'ev', trainer_key: 'A', start_at: b1._s, type: '[RESERVED]体験' }], bookingIds: [] });
  const a = by.get('A');
  ok('D1 ★数値の体験は1件のまま（記録が母集団・来店1・入会1・明細と同じ鍵で結べる＝記録に無い体験0・未入力0・設計84 §30-1c）', a && a.came === 1 && a.joined === 1 && a.notInLog === 0 && a.unentered === 0 && a.typeUnknown === 0, JSON.stringify(a));
}

{
  const { w, tk } = confirmed();
  const NS = S0 + 30 * MIN;   // 今の時刻（14:00〜15:30）と重なる 14:30
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(NS) });
  ok('M8 ★今の時刻と重なる移動もできる（自分の B1 の予定は重なりに数えない）', r.success === true && w.live('B1')[0]._s === NS, JSON.stringify(r));
}
{
  //   オーナーが沖さん（C）の枠に作った招待：オーナーが動かす → C に知らせ・オーナー（押した本人）には送らない
  const { w, tk } = confirmed({ invite: { by: TR.O, trainerId: 'C' } });
  const r = w.ctx.trialInviteMove(TR.O, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 9, 17, 0)) });
  const toC = w.fetches.filter((f) => f.to === LINE_OF.C);
  ok('N4 ★担当（C）へ1通（確定の知らせと同じ形・変更前・名前・一覧の入口）・押した本人（A）には0通', r.success && toC.length === 1 && w.fetches.filter((f) => f.to === LINE_OF.A).length === 0
     && toC[0].text.startsWith('【招待の体験の日時を変更しました】\n日時：12/9（水）17:00〜18:15\n変更前：12/9（水）14:00〜15:15\n担当：仮名 三郎\nお名前：甲野 太郎 様\n') && /tab=invite/.test(toC[0].text) && toC[0].n === 1, JSON.stringify(toC));
  ok('N4b 紹介者は担当と別の列のまま（紹介者 A・担当 C）', w.log()[0].referrer_id === 'A' && w.log()[0].trainer_id === 'C');
}
{
  //   お客様に届かない（400番台）→ 担当へ2通目・画面へ failed
  const { w, tk } = confirmed({ invite: { by: TR.O, trainerId: 'C' } });
  w.pushCode = (to) => (to === USER ? 400 : 200);
  const r = w.ctx.trialInviteMove(TR.O, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 9, 17, 0)) });
  const toC = w.fetches.filter((f) => f.to === LINE_OF.C);
  ok('N5 ★届かない → notice=failed・担当への知らせに「届いていません」の2通目', r.success && r.notice === 'failed' && toC.length === 1 && toC[0].n === 2, JSON.stringify(r) + JSON.stringify(toC));
  ok('N5b 予定と記録は変えたまま', w.log()[0].start_at === jst(2026, 12, 9, 17, 0) && w.live('B1')[0]._s === jst(2026, 12, 9, 17, 0));
}
{
  const { w, tk } = confirmed({ invite: { by: TR.O, trainerId: 'C' } });
  w.pushCode = (to) => (to === USER ? 0 : 200);
  const r = w.ctx.trialInviteMove(TR.O, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 9, 17, 0)) });
  ok('N6 届いたか分からない → notice=unknown・担当への2通目は付けない', r.success && r.notice === 'unknown' && w.fetches.filter((f) => f.to === LINE_OF.C)[0].n === 1, JSON.stringify(r));
}
{
  //   後から別の変更があった：古い日時の知らせを後から送らない
  const { w, tk } = confirmed();
  const n = w.ctx._lbTrialMoveNotify({ st: 'used', ticket_id: tk.ticket_id, start: jst(2026, 12, 9, 16, 0), old: S0, trainer_id: 'A', created_by: 'A', line: USER, name: '甲野 太郎' }, 'B');
  ok('N7 ★券の開始が自分の書いた時刻でなければ送らない（お客様にも担当にも）', n === '' && w.fetches.length === 0, JSON.stringify(w.fetches));
}

console.log('=== M 招待中（open）を動かす ===');
{
  const { w, m, tk } = opened();
  const NS = jst(2026, 12, 9, 16, 0);
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(NS) });
  const t2 = w.tickets()[0];
  ok('M9 変えられた（status=open・期限の表示）', r.success && r.status === 'open' && r.expiresLabel === '12/8（火）10:00', JSON.stringify(r));
  ok('M10 ★仮押さえの2つをその場で動かした（題・説明欄は仮押さえのまま）', w.live('B1').length === 1 && w.live('B1')[0]._s === NS && w.live('B1')[0]._t === 'ブロック_招待の仮押さえ' && /channel：invite_hold/.test(w.live('B1')[0]._d) && w.live('calA')[0]._s === NS);
  ok('M11 券の時刻と期限（作った時刻から24時間を超えない）・記録は作らない', t2.start_at === NS && t2.expires_at === jst(2026, 12, 8, 10, 0) && w.log().length === 0);
  ok('N8 ★招待中はお客様に送らない・押した本人にも送らない', w.fetches.length === 0 && (r.notice || '') === '');
  const o = w.ctx.trialInviteOpen(USER, m.inv);
  ok('M12 同じ URL を開くと新しい日時', o.state === 'open' && o.startLabel === '12/9（水）16:00〜17:15', JSON.stringify(o));
  const c = w.ctx.trialInviteConfirm(USER, { inv: m.inv, ...NAME });
  ok('M13 ★動かした後も確定できる・記録の時刻は新しい', c.success && w.log()[0].start_at === NS && w.log()[0].trial_id === w.live('B1')[0]._id, JSON.stringify(c));
}
{
  //   3時間前の境目（今 12/7 10:00・開始 12/7 20:00 の招待を作る＝期限 12/7 17:00）
  const { w, tk } = opened({ invite: { start: jst(2026, 12, 7, 20, 0) } });
  const late = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 7, 12, 45)) });
  ok('S1 ★招待中を3時間を切る時刻へは TOO_LATE（何も動かさない）', late.code === 'TOO_LATE' && w.live('B1')[0]._s === jst(2026, 12, 7, 20, 0));
  const just = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 7, 13, 0)) });
  ok('S2 ★ちょうど3時間前は通す（期限＝今）', just.success === true && w.tickets()[0].expires_at === jst(2026, 12, 7, 10, 0), JSON.stringify(just));
}

console.log('=== S 断り ===');
{
  const { w, tk } = confirmed();
  w.now = S0 + MIN;
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('S3 ★開始を過ぎた確定済みは PAST（動かさない・送らない）', r.code === 'PAST' && w.live('B1')[0]._s === S0 && w.fetches.length === 0);
}
{
  const { w, tk } = opened();
  w.now = Number(tk.expires_at) + 1;
  ok('S4 期限を過ぎた招待中は EXPIRED', w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) }).code === 'EXPIRED' && w.live('B1')[0]._s === S0);
}
{
  const { w, tk } = opened();
  w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  ok('S5 ★取り消した招待（revoked）は ALREADY', w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) }).code === 'ALREADY');
  const c2 = confirmed();
  c2.w.ctx.trialInviteRevoke(TR.A, c2.tk.ticket_id); c2.w.fetches.length = 0;
  const r2 = c2.w.ctx.trialInviteMove(TR.A, { ticketId: c2.tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('S6 ★取り消した確定済み（cancelled）も ALREADY・お客様に送らない', r2.code === 'ALREADY' && c2.w.fetches.length === 0);
}
{
  const { w, tk } = confirmed();
  const row = w.sheet('entry_tickets').data; const si = row[0].indexOf('status'); row[1][si] = 'repair_required';
  ok('S7 直し中は REPAIR_REQUIRED', w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) }).code === 'REPAIR_REQUIRED');
}
{
  const { w, tk } = confirmed();
  const r = w.ctx.trialInviteMove(TR.B, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('S8 ★作った人でも担当でもないトレーナーは FORBIDDEN（動かさない）', r.code === 'FORBIDDEN' && w.live('B1')[0]._s === S0 && w.fetches.length === 0);
  const c = confirmed({ invite: { by: TR.O, trainerId: 'C' } });
  const r2 = c.w.ctx.trialInviteMove(TR.A, { ticketId: c.tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('S9 ★一般のトレーナー（作った人の ID でも）は他の担当の枠を動かせない（招待を作るときと同じ規則）', r2.code === 'FORBIDDEN' && c.w.live('B1')[0]._s === S0);
  ok('S10 券が無い → NOT_FOUND', w.ctx.trialInviteMove(TR.A, { ticketId: 'Tnone', startISO: ISO(jst(2026, 12, 10, 11, 0)) }).code === 'NOT_FOUND');
  ok('S11 日時が読めない → BAD_REQUEST・過去 → PAST_TIME', w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: 'x' }).code === 'BAD_REQUEST'
     && w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 7, 9, 0)) }).code === 'PAST_TIME');
}
{
  const { w, tk } = confirmed();
  const NS = jst(2026, 12, 10, 11, 0);
  w.cals.B1._make('[RESERVED] 通常_見本_会員様_line', NS + 30 * MIN, NS + 90 * MIN, '');
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(NS) });
  ok('S12 ★新しい時刻の B1 に別の予定 → SLOT_TAKEN（動かさない・記録も変えない・送らない）', r.code === 'SLOT_TAKEN' && w.live('B1').find((e) => e._id === tk.hold_b1_id)._s === S0 && w.log()[0].start_at === S0 && w.fetches.length === 0, JSON.stringify(r));
  const w2 = confirmed(); const NS2 = jst(2026, 12, 10, 11, 0);
  w2.w.cals.B1._make('[消化] 通常_見本_会員様_line', NS2, NS2 + 60 * MIN, '');
  ok('S13 [消化] は席を空ける＝動かせる', w2.w.ctx.trialInviteMove(TR.A, { ticketId: w2.tk.ticket_id, startISO: ISO(NS2) }).success === true);
}
{
  const { w, tk } = confirmed();
  w.live('calA')[0]._deleted = true;
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('S14 予定の片方が無い → CAL_MISMATCH（B1 も動かさない・券の状態は変えない）', r.code === 'CAL_MISMATCH' && w.live('B1')[0]._s === S0 && w.tickets()[0].status === 'used');
}
{
  const { w, tk } = confirmed();
  //   設計105 改訂6：D1 の間は Worker の trial_move を先に通す（本物の Worker で通す検査は gas-resv-s3-trial-move.test.js）。断られたら動かさない
  w.ctx._lbResvGate = () => ({ mode: 'd1' });
  let called = 0;
  w.ctx._lbS3TrialMoveConfirm = () => { called++; return { ok: false, res: { success: false, code: 'STATE_CONFLICT' } }; };
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('S15 ★予約の正本が D1 の間は Worker の確定を先に呼び、断られたら動かさない', called === 1 && r.code === 'STATE_CONFLICT' && w.live('B1')[0]._s === S0 && w.tickets()[0].start_at === S0, JSON.stringify(r));
  w.ctx._lbResvGate = () => ({ refuse: { success: false, code: 'RESV_FROZEN' } });
  ok('S16 freeze も断る', w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) }).code === 'RESV_FROZEN');
}
{
  const { w, tk } = confirmed();
  w.props.delete('LB_TRIAL_MOVE');
  ok('S17 ★スイッチ off（既定）→ NOT_OPEN・一覧の move は偽', w.ctx.trialInviteMove(TR.O, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) }).code === 'NOT_OPEN' && w.ctx.trialInviteList(TR.O).move === false && w.live('B1')[0]._s === S0);
  w.ctx.lbTrialMoveSetOwner();
  ok('S18 owner：一般のトレーナーは NOT_OPEN・オーナーは動かせる・一覧の move も同じ', w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) }).code === 'NOT_OPEN'
     && w.ctx.trialInviteList(TR.A).move === false && w.ctx.trialInviteList(TR.O).move === true
     && w.ctx.trialInviteMove(TR.O, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) }).success === true);
  w.ctx.lbTrialMoveSetOn();
  ok('S19 on：一般のトレーナーの一覧も move', w.ctx.trialInviteList(TR.A).move === true);
  w.ctx.lbTrialMoveSetOff();
  ok('S20 off に戻せる', !w.props.has('LB_TRIAL_MOVE'));
  w.lockBusy = true; w.ctx.lbTrialMoveSetOn();
  ok('S21 ロックが取れなければ BUSY（何も書かない）', w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 11, 11, 0)) }).code === 'BUSY' && w.live('B1')[0]._s !== jst(2026, 12, 11, 11, 0));
}

console.log('=== X 途中の失敗で元のまま ===');
{
  const { w, tk } = confirmed();
  const rev0 = Number(w.log()[0].rev);
  w.fail.setTime = (cal) => (cal === 'calA' ? 'throw' : false);
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('X1 ★担当の予定が動かせない → B1 も元の時刻へ・BUSY・券と記録は元のまま・お客様に送らない', r.code === 'BUSY' && w.live('B1')[0]._s === S0 && w.live('calA')[0]._s === S0
     && w.tickets()[0].start_at === S0 && w.tickets()[0].status === 'used' && w.log()[0].start_at === S0 && Number(w.log()[0].rev) === rev0 && w.fetches.length === 0, JSON.stringify(r));
  ok('X1b 戻した回を数える', (JSON.parse(w.props.get('LB_TRIAL_SWEEP')).move || {}).rollback === 1);
}
{
  const { w, tk } = confirmed();
  w.fail.setTime = (cal, ev, s) => (cal === 'calA' && s !== S0 ? 'noop' : false);   // 担当の予定が黙って動かない＝読み直しが合わない
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('X2 ★読み直しが合わない → 元の時刻へ戻して BUSY', r.code === 'BUSY' && w.live('B1')[0]._s === S0 && w.live('calA')[0]._s === S0 && w.tickets()[0].start_at === S0 && w.fetches.length === 0);
}
{
  const { w, tk } = confirmed();
  let n = 0;
  w.fail.setTime = (cal) => { if (cal === 'calA') return 'throw'; n++; return n >= 2 ? 'throw' : false; };   // B1 は動くが戻せない
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('X3 ★戻しも失敗 → REPAIR_REQUIRED・券は直し中（券の時刻は元＝券が正）・記録に cal_pair', r.code === 'REPAIR_REQUIRED' && w.tickets()[0].status === 'repair_required' && w.tickets()[0].start_at === S0 && w.log()[0].repair === 'cal_pair' && w.log()[0].start_at === S0, JSON.stringify(r));
  ok('X3b ★お客様には送らない・オーナーと担当へ直しの知らせ', w.fetches.filter((f) => f.to === USER).length === 0 && w.pushes.some((p) => p.to === OWNER_LINE && /直しが必要/.test(p.text)) && w.pushes.some((p) => p.to === LINE_OF.A && /直しが必要/.test(p.text)), JSON.stringify(w.pushes.map((p) => p.to)));
}
{
  //   券の保存が1回だけ失敗 → 予定を元へ・券の時刻を元に書き直して BUSY
  const { w, tk } = confirmed();
  let left = 0, armed = false;
  w.fail.setTime = (cal) => { if (cal === 'calA' && !armed) { armed = true; left = 1; } return false; };
  Object.defineProperty(w.fail, 'sheetWrite', { get() { if (left > 0) { left--; return true; } return false; }, configurable: true });
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('X4 ★券を書けない → 予定は元の時刻・券も元・BUSY・送らない', r.code === 'BUSY' && w.live('B1')[0]._s === S0 && w.live('calA')[0]._s === S0 && w.tickets()[0].start_at === S0 && w.tickets()[0].status === 'used' && w.fetches.length === 0, JSON.stringify(r));
}
{
  //   券を書けないまま（書き直しも失敗）→ 直し中を書こうとし、知らせる
  const { w, tk } = confirmed();
  let on = false;
  w.fail.setTime = (cal) => { if (cal === 'calA') on = true; return false; };
  Object.defineProperty(w.fail, 'sheetWrite', { get() { return on; }, configurable: true });
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('X5 ★券の書き直しも失敗 → REPAIR_REQUIRED・予定は元の時刻へ戻す・お客様に送らない・オーナーへ（券を書けなかったと書く）', r.code === 'REPAIR_REQUIRED' && w.live('B1')[0]._s === S0 && w.live('calA')[0]._s === S0 && w.fetches.filter((f) => f.to === USER).length === 0 && w.pushes.some((p) => p.to === OWNER_LINE && /券を書けませんでした/.test(p.text)), JSON.stringify(r) + JSON.stringify(w.pushes));
}

{
  //   記録の行に書けない（_lbTrialRowPut が null＝basis が壊れた行）→ 予定と券を元へ戻して BUSY（記録と予定を食い違わせない）
  const { w, tk } = confirmed();
  const d = w.sheet('trial_log').data; d[1][d[0].indexOf('basis')] = 'bad';
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('X6 ★記録を書けない → 予定・券は元の時刻・BUSY・お客様に送らない', r.code === 'BUSY' && w.live('B1')[0]._s === S0 && w.live('calA')[0]._s === S0 && w.tickets()[0].start_at === S0 && w.fetches.length === 0, JSON.stringify(r));
}
{
  const { w, tk } = confirmed();
  w.sheet('trial_log').data.splice(1, 1);
  const r = w.ctx.trialInviteMove(TR.A, { ticketId: tk.ticket_id, startISO: ISO(jst(2026, 12, 10, 11, 0)) });
  ok('S22 ★確定済みで記録の行が無い → NO_RECORD（動かさない）', r.code === 'NO_RECORD' && w.live('B1')[0]._s === S0 && w.tickets()[0].start_at === S0);
}
{
  //   動かした直後に取り消された：変更の知らせは送らない（取り消しの知らせが届く）
  const { w, tk } = confirmed();
  const NS = jst(2026, 12, 10, 11, 0);
  const sh = w.sheet('entry_tickets').data; const si = sh[0].indexOf('status'), ss = sh[0].indexOf('start_at');
  sh[1][ss] = NS; sh[1][si] = 'cancelled';
  const n = w.ctx._lbTrialMoveNotify({ st: 'used', ticket_id: tk.ticket_id, start: NS, old: S0, trainer_id: 'A', created_by: 'A', line: USER, name: '甲野 太郎' }, 'B');
  ok('N9 ★券の状態が変わっていれば（取り消し）送らない', n === '' && w.fetches.length === 0);
}
{
  const { w, tk } = confirmed();
  w.ctx._lbTrialTicketT = () => { throw new Error('read'); };
  const n = w.ctx._lbTrialMoveNotify({ st: 'used', ticket_id: tk.ticket_id, start: jst(2026, 12, 10, 11, 0), old: S0, trainer_id: 'A', created_by: 'A', line: USER, name: '甲野 太郎' }, 'A');
  ok('N10 券が読めない（例外）ときは送る（届かない方が害が大きい）', n === 'sent' && toUser(w).length === 1);
}

console.log('=== 形（壊すと落ちる所） ===');
{
  const { TRIAL_SRC } = await import('./_trial-harness.mjs');
  const body = TRIAL_SRC.match(/function trialInviteMove[\s\S]*?\n\}/)[0];
  ok('B1 ★予定は作らない・消さない（その場で動かすだけ）', !/createEvent|deleteEvent|_lbTrialDeletePair/.test(body));
  ok('B2 記録へは時刻と直しの印だけを書く（trial_id・紹介者・お客様を渡さない）', [...body.matchAll(/_lbTrialRowPut\(\w+, \{([^}]*)\}\)/g)].every((m) => !/referrer_id|name|phone|line_user_id|person_key|route|source/.test(m[1])));
}

done('設計119 招待の日時を変える');
