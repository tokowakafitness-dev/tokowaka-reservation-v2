// 設計90 段3：招待 URL を入口（trialInviteCreate・Open・Confirm・Revoke・Web）から通す検査
//   実行: node worker/test/gas-trial-invite.test.js
//   I-TRI2（鍵はハッシュだけ・確定は1回）・I-TRI3（押さえはブロックの題・同じ予定を書き換え）・I-TRI11（同じロック・BUSY）・
//   I-TRI12（2つで1組・戻す・直し中）・I-TRI13（説明欄の印・管理枠の削除で消せない）・I-TRI14（応答・Logger・通知に架空の名前と電話が出ない）・
//   I-TRI16（券に保存した ID の2件だけ消す）・§5 の期限の境目
//   ★値は架空
import { world, makeInvite, counter, jst, H, MIN, TR, USER, USER2, NAME, LINE_OF } from './_trial-harness.mjs';
import { isBusyTitle } from '../src/lib/calclass.js';

const { ok, done } = counter();
const PII = /甲野 太郎|太郎|090-0000-0000|09000000000|9000000000|U00000000000000000000000000000u0/;

console.log('=== §5 期限（_lbTrialInviteExpiry） ===');
{
  const w = world();
  const S = jst(2026, 12, 9, 14, 0), prev17 = jst(2026, 12, 8, 17, 0), lead = S - 3 * H;
  const ex = (c) => JSON.parse(JSON.stringify(w.ctx._lbTrialInviteExpiry(c, S)));
  ok('E1 前日16:59に作る→min(24時間, 前日17:00)＝前日17:00', ex(prev17 - MIN).expiresMs === prev17);
  ok('E2 前日17:00ちょうど→開始−3時間の規則（24時間より早い開始−3時間）', ex(prev17).expiresMs === lead);
  ok('E3 開始−3時間の1分前→作れる・期限＝開始−3時間', ex(lead - MIN).ok && ex(lead - MIN).expiresMs === lead);
  ok('E4 ★開始−3時間ちょうど→作れる（期限＝作った瞬間）', ex(lead).ok === true && ex(lead).expiresMs === lead);
  ok('E5 ★1ミリ秒後→TOO_LATE', ex(lead + 1).ok === false && ex(lead + 1).code === 'TOO_LATE');
  const early = jst(2026, 12, 7, 9, 0);
  ok('E6 作ってから24時間の方が早い', ex(early).expiresMs === early + 24 * H);
  const S2 = jst(2026, 12, 10, 0, 30), p17 = jst(2026, 12, 9, 17, 0);
  ok('E7 日付の境（JST の0時台の開始）→前日＝12/9 の17:00', JSON.parse(JSON.stringify(w.ctx._lbTrialInviteExpiry(p17 - H, S2))).expiresMs === p17);
}

console.log('=== 作る→開く→確定（基本） ===');
{
  const w = world();
  const { res, inv, start } = makeInvite(w);
  ok('C1 作れた・URL は LIFF の ?inv=', res.success === true && /^https:\/\/liff\.line\.me\/[^?]+\?inv=[A-Za-z0-9_-]{30,64}$/.test(res.url), JSON.stringify(res));
  ok('C2 応答の鍵は許可リストだけ', Object.keys(res).every((k) => ['success', 'url', 'expiresAt', 'expiresLabel', 'startLabel', 'short'].includes(k)), Object.keys(res).join(','));
  const tk = w.tickets()[0];
  ok('C3 ★表には鍵を持たない（SHA-256 だけ）', tk && /^[0-9a-f]{64}$/.test(tk.token_hash) && !JSON.stringify(w.sheet('entry_tickets').data).includes(inv));
  const b1 = w.live('B1'), ta = w.live('calA');
  ok('C4 押さえは B1 と担当の cal に1つずつ・題はブロック', b1.length === 1 && ta.length === 1 && b1[0]._t === 'ブロック_招待の仮押さえ' && ta[0]._t === 'ブロック_招待の仮押さえ');
  ok('C5 押さえの題は GAS・Worker の両方で埋まり', w.ctx._lbIsBusyTitle(b1[0]._t) && isBusyTitle(b1[0]._t));
  ok('C6 押さえは90分', b1[0]._e - b1[0]._s === 90 * MIN);
  ok('C7 ★説明欄は invite_hold（admin_hold を入れない）・管理枠の種類にならない（I-TRI13）', /channel：invite_hold/.test(b1[0]._d) && !/admin_hold/.test(b1[0]._d) && w.ctx._lbAdminSlotKind(b1[0]._d) === '');
  ok('C8 Logger に鍵を出さない', !w.logs.some((l) => l.includes(inv)));
  const o = w.ctx.trialInviteOpen(USER, inv);
  ok('O1 開く：状態・日時・担当名だけ', o.success && o.state === 'open' && Object.keys(o).every((k) => ['success', 'state', 'startLabel', 'trainerName', 'place'].includes(k)), JSON.stringify(o));
  const c = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('F1 確定できた', c.success === true && !c.pending, JSON.stringify(c));
  ok('F2 ★同じ予定を書き換え（作り直さない）：B1 の ID が変わらない', w.live('B1').length === 1 && w.live('B1')[0]._id === b1[0]._id && /^\[RESERVED\] 体験_テスト_甲野 太郎様_line$/.test(w.live('B1')[0]._t), w.live('B1')[0]._t);
  ok('F3 担当の cal も書き換え', w.live('calA').length === 1 && w.live('calA')[0]._id === ta[0]._id && /体験_line$/.test(w.live('calA')[0]._t));
  ok('F4 ★確定済みは trial_invite（admin_hold を入れない）・管理枠の種類にならない', /channel：trial_invite/.test(w.live('B1')[0]._d) && !/admin_hold/.test(w.live('B1')[0]._d) && w.ctx._lbAdminSlotKind(w.live('B1')[0]._d) === '');
  ok('F5 分類は体験（残数に数えない）', w.ctx._lbClassifyBooking(w.live('B1')[0]._t, 'B1', { b1Id: 'B1' }).mode === 'trial');
  const t2 = w.tickets()[0];
  ok('F6 券 used・trial_id＝B1 の予定 ID', t2.status === 'used' && t2.trial_id === b1[0]._id && /^[0-9a-f]{64}$/.test(t2.used_line_hash));
  const lg = w.log();
  ok('F7 体験の記録に1行（route=invite・紹介者＝作った人・担当と別の列）', lg.length === 1 && lg[0].route === 'invite' && lg[0].referrer_id === 'A' && lg[0].trainer_id === 'A' && lg[0].basis === 'none' && lg[0].line_user_id === USER);
  ok('F8 LINE：本人・担当（作った人と同じ＝1通）・スタッフグループ', w.fetches.filter((f) => f.to === USER).length === 1 && w.fetches.filter((f) => f.to === LINE_OF.A).length === 1 && w.fetches.filter((f) => f.to === 'Cgroup0000').length === 1, JSON.stringify(w.fetches.map((f) => f.to)));
  ok('F9 本人への文面に料金を書かない', !/円|無料|料金/.test(w.fetches.find((f) => f.to === USER).text));
  // 2026-12-08 オーナー確認済みの文面：場所は固定の店名・住所の文字列は出さず地図のリンク（SETTINGS.GYM_NAME/GYM_ADDRESS を使わない）
  const PLACE = '場所：パーソナルジムTOKOWAKA 吉祥寺\nhttps://maps.google.com/?cid=242651090825663109\n';
  const ct = w.fetches.find((f) => f.to === USER).text;
  ok('F9b ★確定の文面：場所は店名と地図のリンク・設定のジム名と住所を出さない', ct.includes(PLACE) && !/テストジム|架空の住所/.test(ct), ct);
  const rm = w.ctx.lbTrialRemindTomorrow(jst(2026, 12, 8, 12, 0)), rt = (w.fetches.filter((f) => f.to === USER)[1] || {}).text || '';
  ok('F9c ★前日のリマインドも同じ場所の2行・設定のジム名と住所を出さない', rm.sent === 1 && /^甲野 太郎 様\n\n明日は体験のご予約日です。/.test(rt) && rt.includes(PLACE) && !/テストジム|架空の住所/.test(rt), JSON.stringify(rm) + ' ' + rt);
  ok('F10 ★応答・Logger に名前と電話が出ない', !PII.test(JSON.stringify(c)) && !w.logs.some((l) => PII.test(l)), w.logs.join('\n'));
  ok('F11 担当への知らせに［違う人なら取り消す］の入口', /tab=invite/.test(w.fetches.find((f) => f.to === LINE_OF.A).text));
  const again = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('F12 ★確定した本人の二度押し＝二重にしない（already）', again.success && again.already === true && w.log().length === 1 && w.live('B1').length === 1);
  ok('F13 確定した本人が開き直すと done', w.ctx.trialInviteOpen(USER, inv).state === 'done');
  const other = w.ctx.trialInviteConfirm(USER2, { inv, ...NAME });
  ok('F14 ★別の人は使えない（1回だけ）', other.success === false && other.code === 'INVALID' && w.log().length === 1);
  ok('F15 別の人が開くと invalid', w.ctx.trialInviteOpen(USER2, inv).state === 'invalid');
}

console.log('=== 紹介者と担当が違うとき・別の担当の枠 ===');
{
  const w = world();
  const o = makeInvite(w, { by: TR.O, trainerId: 'C' });
  ok('R1 オーナーは他の担当の枠に作れる', o.res.success === true);
  w.ctx.trialInviteConfirm(USER, { inv: o.inv, ...NAME });
  const lg = w.log()[0];
  ok('R2 ★紹介者＝作った人（A）・担当＝C（混ぜない）', lg.referrer_id === 'A' && lg.trainer_id === 'C' && lg.source === 'tr_nakano');
  ok('R3 担当と紹介者が違えば2人に1通ずつ', w.fetches.filter((f) => f.to === LINE_OF.A).length === 1 && w.fetches.filter((f) => f.to === LINE_OF.C).length === 1);
  const w2 = world();
  w2.on('LB_TRIAL_INVITE');
  const bad = w2.ctx.trialInviteCreate(TR.B, { trainerId: 'C', startISO: new Date(jst(2026, 12, 9, 14, 0)).toISOString() });
  ok('R4 一般のトレーナーは他の担当の枠に作れない（水平越権）', bad.success === false && bad.code === 'FORBIDDEN' && w2.live('B1').length === 0);
}

console.log('=== スイッチ・期限・押さえが無い・会員 ===');
{
  const w = world();
  const r0 = w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: new Date(jst(2026, 12, 9, 14, 0)).toISOString() });
  ok('S1 LB_TRIAL_INVITE 未設定＝NOT_OPEN・何も置かない', r0.code === 'NOT_OPEN' && w.live('B1').length === 0);
  w.on('LB_TRIAL_INVITE', 'list:C');
  ok('S2 list:C のとき A は作れない', w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: new Date(jst(2026, 12, 9, 14, 0)).toISOString() }).code === 'NOT_OPEN');
  ok('S3 list:C のとき C は作れる', w.ctx.trialInviteCreate(TR.C, { trainerId: 'C', startISO: new Date(jst(2026, 12, 9, 15, 0)).toISOString() }).success === true);
  const tl = w.ctx.trialInviteCreate(TR.C, { trainerId: 'C', startISO: new Date(w.now + 2 * H).toISOString() });
  ok('S4 開始まで3時間を切ったら TOO_LATE・押さえを置かない', tl.code === 'TOO_LATE' && w.live('B1').length === 1);
}
{
  //   段3：エディタから引数なしで押す lbTrialInviteSetOki（スクリプト プロパティの画面が読み取り専用のため）
  const w = world();
  w.props.delete('LB_TRIAL_INVITE');
  w.ctx.lbTrialInviteSetOki();
  ok('S5 lbTrialInviteSetOki で LB_TRIAL_INVITE＝list:C・C は沖さん（tr_oki）', w.props.get('LB_TRIAL_INVITE') === 'list:C' && w.ctx.LB_TRIAL.SLUGS.C === 'tr_oki', String(w.props.get('LB_TRIAL_INVITE')));
}
{
  //   段3（2026-12-15 オーナー指示）：オーナー（A）だけ → オーナー＋沖さん（A,C）→ 全員（on）。どれもエディタから引数なしで押す
  const w = world();
  w.props.delete('LB_TRIAL_INVITE');
  w.ctx.lbTrialInviteSetOwner();
  ok('S6 lbTrialInviteSetOwner で LB_TRIAL_INVITE＝list:A・A はオーナー（tr_nakano）', w.props.get('LB_TRIAL_INVITE') === 'list:A' && w.ctx.LB_TRIAL.SLUGS.A === 'tr_nakano', String(w.props.get('LB_TRIAL_INVITE')));
  ok('S6b list:A のとき A は作れる・C は作れない', w.ctx._lbTrialInviteAllowed('A') === true && w.ctx._lbTrialInviteAllowed('C') === false);
  w.ctx.lbTrialInviteSetOwnerOki();
  ok('S7 lbTrialInviteSetOwnerOki で LB_TRIAL_INVITE＝list:A,C', w.props.get('LB_TRIAL_INVITE') === 'list:A,C', String(w.props.get('LB_TRIAL_INVITE')));
  ok('S7b list:A,C のとき A と C は作れる・B は作れない', w.ctx._lbTrialInviteAllowed('A') === true && w.ctx._lbTrialInviteAllowed('C') === true && w.ctx._lbTrialInviteAllowed('B') === false);
}
{
  const w = world();
  const { inv, res } = makeInvite(w);
  w.now = res.expiresAt;
  ok('X1 ★確定は期限ちょうどまで通る', w.ctx.trialInviteConfirm(USER, { inv, ...NAME }).success === true);
  const w2 = world();
  const m2 = makeInvite(w2);
  w2.now = m2.res.expiresAt + 1;
  const x = w2.ctx.trialInviteConfirm(USER, { inv: m2.inv, ...NAME });
  ok('X2 ★1ミリ秒後は EXPIRED・何も書かない', x.code === 'EXPIRED' && w2.log().length === 0 && w2.live('B1')[0]._t === 'ブロック_招待の仮押さえ');
  ok('X3 期限を過ぎたら開いても invalid', w2.ctx.trialInviteOpen(USER, m2.inv).state === 'invalid');
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.live('B1')[0]._deleted = true; w.live('calA')[0]._deleted = true;
  const x = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('M1 押さえが2つとも消えていたら EXPIRED・券は expired', x.code === 'EXPIRED' && w.tickets()[0].status === 'expired' && w.log().length === 0);
  const w2 = world();
  const m2 = makeInvite(w2);
  w2.live('B1')[0]._s += 15 * MIN;
  ok('M2 押さえの時刻が券と違えば確定させない', w2.ctx.trialInviteConfirm(USER, { inv: m2.inv, ...NAME }).code === 'EXPIRED' && w2.log().length === 0);
}
{
  const w = world({ members: [{ line: USER, cid: 'C900', phone: '09000000001' }] });
  const { inv } = makeInvite(w);
  ok('K1 会員が開くと member（券は open のまま）', w.ctx.trialInviteOpen(USER, inv).state === 'member' && w.tickets()[0].status === 'open');
  const x = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('K2 会員は確定させない・担当へ知らせる（1回）', x.code === 'MEMBER' && w.tickets()[0].status === 'open' && w.fetches.filter((f) => f.to === LINE_OF.A).length === 1);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('K3 担当への知らせは2回目を送らない', w.fetches.filter((f) => f.to === LINE_OF.A).length === 1);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  ok('V1 名前が空は BAD_NAME', w.ctx.trialInviteConfirm(USER, { inv, lastName: '', firstName: '太郎', phone: '09000000000' }).code === 'BAD_NAME');
  ok('V2 電話が短いは BAD_PHONE', w.ctx.trialInviteConfirm(USER, { inv, lastName: '甲野', firstName: '太郎', phone: '0900' }).code === 'BAD_PHONE');
  ok('V3 鍵の形が違えば invalid', w.ctx.trialInviteOpen(USER, 'short').state === 'invalid');
}

console.log('=== 関門② 高1 招待のスイッチを off にしたら既にある URL も使えない ===');
{
  const w = world();
  const { inv } = makeInvite(w);
  w.props.delete('LB_TRIAL_INVITE');
  const o = w.ctx.trialInviteOpen(USER, inv), c = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('Q1 ★off にしたら開くも確定も NOT_OPEN・何も書かない', o.code === 'NOT_OPEN' && c.code === 'NOT_OPEN' && w.log().length === 0 && w.tickets()[0].status === 'open' && w.live('B1')[0]._t === 'ブロック_招待の仮押さえ');
  w.on('LB_TRIAL_INVITE', 'list:C');
  ok('Q2 list:C のとき A が作った URL は NOT_OPEN', w.ctx.trialInviteConfirm(USER, { inv, ...NAME }).code === 'NOT_OPEN' && w.log().length === 0);
  w.on('LB_TRIAL_INVITE', 'list:A');
  ok('Q3 作った人に開いていれば確定できる', w.ctx.trialInviteConfirm(USER, { inv, ...NAME }).success === true);
}

console.log('=== I-TRI11 ロック・叩きすぎ ===');
{
  const w = world();
  w.on('LB_TRIAL_INVITE');
  w.lockBusy = true;
  const r = w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: new Date(jst(2026, 12, 9, 14, 0)).toISOString() });
  ok('L1 ★ロックが取れなければ BUSY・何も置かない・券も書かない', r.code === 'BUSY' && w.live('B1').length === 0 && w.tickets().length === 0);
  w.lockBusy = false;
  const { inv } = makeInvite(w);
  w.lockBusy = true;
  const c = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('L2 ★確定もロックが取れなければ BUSY・何も書かない', c.code === 'BUSY' && w.tickets()[0].status === 'open' && w.log().length === 0 && w.live('B1')[0]._t === 'ブロック_招待の仮押さえ');
  w.lockBusy = false;
  let last = null; for (let i = 0; i < 21; i++) last = w.ctx.trialInviteOpen(USER2, inv);
  ok('L3 開く・確定は1人10分で20回まで（21回目は BUSY）', last.code === 'BUSY');
}

console.log('=== I-TRI12 2つのカレンダーを1組で ===');
{
  const w = world();
  w.on('LB_TRIAL_INVITE');
  w.fail.create = (cal) => cal === 'calA';
  const r = w.ctx.trialInviteCreate(TR.A, { trainerId: 'A', startISO: new Date(jst(2026, 12, 9, 14, 0)).toISOString() });
  ok('P1 担当の cal に置けなければ B1 も消す・券を書かない', r.success === false && w.live('B1').length === 0 && w.tickets().length === 0);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.fail.set = (cal, what, ev) => cal === 'calA';
  const c = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('P2 ★担当の cal の書き換えが失敗→B1 を元に戻す・確定は BUSY・何も済ませない', c.code === 'BUSY' && w.live('B1')[0]._t === 'ブロック_招待の仮押さえ' && /invite_hold/.test(w.live('B1')[0]._d) && w.tickets()[0].status === 'open' && w.log().length === 0);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  let n = 0;
  w.fail.set = (cal) => { if (cal === 'calA') return true; if (cal === 'B1') { n++; return n > 2; } return false; };   // B1 は書き換え2回（題・説明）は通り、戻すのが失敗
  const c = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  const tk = w.tickets()[0];
  ok('P3 ★戻すのも失敗→券 repair_required・行に repair=cal_pair・お客様には「受け付けました」', c.success === true && c.pending === true && tk.status === 'repair_required' && w.log()[0].repair === 'cal_pair', JSON.stringify(c) + ' ' + tk.status);
  ok('P4 直し中はオーナーと担当へ知らせる・本人へ確定の LINE はまだ送らない', w.fetches.some((f) => f.to === 'U00000000000000000000000000000own') && w.fetches.some((f) => f.to === LINE_OF.A) && !w.fetches.some((f) => f.to === USER));
  w.fail.set = null;
  w.ctx.lbTrialSweepTick(w.now);
  ok('P5 ★見回りが券を正として残りの片方を直す→used・行の repair を空・確定の LINE をそこで送る', w.tickets()[0].status === 'used' && w.log()[0].repair === '' && /体験_line$/.test(w.live('calA')[0]._t) && w.fetches.filter((f) => f.to === USER).length === 1);
}

console.log('=== I-TRI16 取り消しは券に保存した ID の2件だけ ===');
{
  const w = world();
  const { inv, start } = makeInvite(w);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  const other = w.cals.calA._make('✅ 別客様｜セッション_line', start, start + 60 * MIN, 'channel：admin_hold');
  const tk = w.tickets()[0];
  const r = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  ok('D1 ★確定の後の取り消し：2件だけ消える・同じ時刻の別の予約は残る', r.success && r.status === 'cancelled' && w.live('B1').length === 0 && w.live('calA').length === 1 && w.live('calA')[0] === other, JSON.stringify(r));
  ok('D2 行は attended=cancelled・本人へ LINE', w.log()[0].attended === 'cancelled' && w.fetches.filter((f) => f.to === USER).length === 2);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.live('calA')[0]._d = w.live('calA')[0]._d.replace('channel：invite_hold', 'channel：admin_hold');
  const tk = w.tickets()[0];
  const r = w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  ok('D3 ★片方の印が合わなければ何も消さず repair_required', r.success === false && w.live('B1').length === 1 && w.live('calA').length === 1 && w.tickets()[0].status === 'repair_required');
  const w2 = world();
  const m2 = makeInvite(w2);
  const r2 = w2.ctx.trialInviteRevoke(TR.B, w2.tickets()[0].ticket_id);
  ok('D4 作った人でも担当でもないトレーナーは取り消せない', r2.code === 'FORBIDDEN' && w2.live('B1').length === 1);
  const r3 = w2.ctx.trialInviteRevoke(TR.A, w2.tickets()[0].ticket_id);
  ok('D5 確定の前の取り消し＝押さえを外して revoked', r3.success && r3.status === 'revoked' && w2.live('B1').length === 0 && w2.live('calA').length === 0);
  ok('D6 取り消した招待は使えない', w2.ctx.trialInviteConfirm(USER, { inv: m2.inv, ...NAME }).code === 'INVALID');
}
{
  const w = world();
  const { inv } = makeInvite(w);
  const r = w.ctx.trialInviteWeb(USER, inv);
  ok('W1 LINE を使わない方：券を web・押さえを外し・作った人の紹介 URL', r.success && w.tickets()[0].status === 'web' && w.live('B1').length === 0 && /utm_source=tr_nakano&utm_medium=referral_trainer&utm_campaign=trial_referral/.test(r.url));
}

console.log('=== 一覧 ===');
{
  const w = world();
  makeInvite(w);
  const m2 = makeInvite(w, { start: jst(2026, 12, 9, 17, 0) });
  w.ctx.trialInviteConfirm(USER, { inv: m2.inv, ...NAME });
  const l = w.ctx.trialInviteList(TR.A);
  ok('I1 担当の一覧：招待中と確定（確定は名前）', l.success && l.invites.length === 2 && l.invites[0].status === 'open' && l.invites[1].status === 'used' && l.invites[1].name === '甲野 太郎');
  ok('I2 関係の無いトレーナーには出ない', w.ctx.trialInviteList(TR.B).invites.length === 0);
}

console.log('=== 壊すと落ちること（ソースの形） ===');
{
  const { TRIAL_SRC } = await import('./_trial-harness.mjs');
  ok('B1 確定の判定は now > expires_at（ちょうどは通す）', /if \(now > Number\(tk\.expires_at\)\) return \{ success: false, code: 'EXPIRED' \}/.test(TRIAL_SRC));
  ok('B2 取り消しは getEventById の2件（時刻で走査しない）', !/getEvents\(/.test(TRIAL_SRC.match(/function _lbTrialDeletePair[\s\S]*?\n\}/)[0]));
}

done('設計90 招待 URL');
