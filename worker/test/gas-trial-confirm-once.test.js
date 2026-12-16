// 設計90 §15：招待の確定の知らせ（本人・担当と紹介者・スタッフグループ）は宛先ごとに最大1回（I-TRI23）
//   実行: node worker/test/gas-trial-confirm-once.test.js
//   入口（trialInviteConfirm・lbTrialSweepTick・lbTrialNoticeResendStuck・lbTrialNoticeStage・lbTrialDailyCheck）から通す
//   ★値は架空
import { world, makeInvite, counter, MIN, TR, USER, NAME, LINE_OF } from './_trial-harness.mjs';

const { ok, done } = counter();
const GROUP = 'Cgroup0000';
const cnt = (w, to) => w.fetches.filter((f) => f.to === to).length;
const conf = (w) => w.notices().filter((n) => /^c_/.test(n.kind));
const byKind = (w, k) => conf(w).filter((n) => n.kind === k);
const sweep = (w) => w.ctx.lbTrialSweepTick(w.now);

console.log('=== 基本：宛先ごとに作業が1行・sent ===');
{
  const w = world();
  const { inv } = makeInvite(w);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  const c = conf(w);
  ok('A1 本人・担当（＝作った人・1行）・グループの3行・全部 sent', c.length === 3 && c.every((n) => n.status === 'sent') && byKind(w, 'c_staff').length === 1 && byKind(w, 'c_staff')[0].trainer_id === 'A', JSON.stringify(c.map((n) => [n.notice_key.replace(/^[^|]*/, ''), n.status])));
  ok('A2 送ったのは1通ずつ', cnt(w, USER) === 1 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1);
  ok('A3 券の notified_at が書かれる', !!w.tickets()[0].notified_at);
  ok('A4 鍵＝<trial_id>|c_cust|日（作業の鍵に名前・電話・LINE ID を入れない）', c.every((n) => !/甲野|太郎|090|U0000/.test(n.notice_key)) && /\|c_cust\|2026-12-09$/.test(byKind(w, 'c_cust')[0].notice_key));
}

console.log('=== ★送った直後に落ちた（結果を書けない）→ 2通目を出さない ===');
{
  const w = world();
  const { inv } = makeInvite(w);
  //   グループへ送った瞬間からロックが取れない＝結果の印を書く前に落ちたのと同じ
  w.pushCode = (to) => { if (to === GROUP) w.lockBusy = true; return 200; };
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.lockBusy = false; w.pushCode = () => 200;
  ok('B1 結果を書けない＝3行とも sending のまま', conf(w).length === 3 && conf(w).every((n) => n.status === 'sending'), JSON.stringify(conf(w).map((n) => n.status)));
  //   旧い作りの穴：notified_at が空のまま→直しの経路がもう一度送った。空にしても送らないこと
  w.sheet('entry_tickets').data[1][w.sheet('entry_tickets').data[0].indexOf('notified_at')] = '';
  const tk = w.tickets()[0];
  w.ctx._lbTrialSendConfirm(tk, '甲野 太郎', USER);
  ok('B2 ★もう一度呼ばれても送らない（鍵が在る）', cnt(w, USER) === 1 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1, JSON.stringify(w.fetches.map((f) => f.to)));
  sweep(w);
  ok('B3 10分たつ前の見回りも送らない（sending は送り直しの対象でない）', cnt(w, USER) === 1 && cnt(w, GROUP) === 1);
  w.now += 11 * MIN; sweep(w);
  ok('B4 ★10分を過ぎたら stuck・送らない', conf(w).every((n) => n.status === 'stuck') && cnt(w, USER) === 1 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1, JSON.stringify(conf(w).map((n) => n.status)));
  //   確定済みの予定が外から消えた→直しの経路（_lbTrialRepairOne）→確定の LINE を送る経路を通っても送らない
  w.sheet('entry_tickets').data[1][w.sheet('entry_tickets').data[0].indexOf('notified_at')] = '';   // 直しの経路が送る条件（notified_at が空）を作る
  w.live('calA')[0]._deleted = true;
  sweep(w);
  ok('B5 ★直しの経路を通っても2通目を出さない', w.tickets()[0].status === 'used' && cnt(w, USER) === 1 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1, w.tickets()[0].status + ' ' + JSON.stringify(w.fetches.map((f) => f.to)));
  const chk = w.ctx.lbTrialDailyCheck(w.now, (k) => (w.props.has(k) ? w.props.get(k) : null), null, { tickets: w.tickets(), notices: w.notices(), log: w.log() });
  const it = chk.find((x) => x.key === 'trial_confirm_stuck');
  ok('B6 日次点検 trial_confirm_stuck が数える（3件）', it && it.count === 3 && it.severity === 'warn', JSON.stringify(chk.map((x) => x.key)));
  const key = byKind(w, 'c_cust')[0].notice_key;
  const rs = w.ctx.lbTrialNoticeResendStuck(key, 'owner');
  sweep(w);
  ok('B7 手の送り直し（<元>|resend）は1回だけ送る', rs.ok && cnt(w, USER) === 2 && w.notices().find((n) => n.notice_key === key + '|resend').status === 'sent');
  sweep(w); w.now += 11 * MIN; sweep(w);
  ok('B8 送り直しの後の見回りも送らない', cnt(w, USER) === 2 && w.ctx.lbTrialNoticeResendStuck(key, 'owner').ok === false);
}

console.log('=== 担当と紹介者が違う：宛先ごとに1回 ===');
{
  const w = world();
  const o = makeInvite(w, { by: TR.O, trainerId: 'C' });
  w.ctx.trialInviteConfirm(USER, { inv: o.inv, ...NAME });
  ok('R1 担当 C・紹介者 A・本人・グループに1通ずつ・作業は4行', cnt(w, LINE_OF.A) === 1 && cnt(w, LINE_OF.C) === 1 && cnt(w, USER) === 1 && cnt(w, GROUP) === 1 && conf(w).length === 4);
  w.ctx._lbTrialSendConfirm(w.tickets()[0], '甲野 太郎', USER);
  w.now += 11 * MIN; sweep(w);
  ok('R2 ★もう一度呼ばれても・見回りでも増えない', cnt(w, LINE_OF.A) === 1 && cnt(w, LINE_OF.C) === 1 && cnt(w, USER) === 1 && cnt(w, GROUP) === 1 && conf(w).length === 4);
}

console.log('=== 送れなかった（failed→3回で dead・400番台は dead・届いたか分からないは stuck） ===');
{
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (to) => (to === USER ? 500 : 200);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  const c1 = byKind(w, 'c_cust')[0];
  ok('F1 500 は failed・attempts 1・他の宛先は sent（他を巻き込まない）', c1.status === 'failed' && Number(c1.attempts) === 1 && byKind(w, 'c_staff')[0].status === 'sent' && byKind(w, 'c_group')[0].status === 'sent');
  sweep(w);
  ok('F2 見回りが送り直す（2回目）', cnt(w, USER) === 2 && byKind(w, 'c_cust')[0].status === 'failed' && Number(byKind(w, 'c_cust')[0].attempts) === 2 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1);
  sweep(w);
  ok('F3 ★3回で dead', cnt(w, USER) === 3 && byKind(w, 'c_cust')[0].status === 'dead');
  sweep(w); sweep(w);
  ok('F4 dead は送らない', cnt(w, USER) === 3);
  w.pushCode = () => 200;
  const chk = w.ctx.lbTrialDailyCheck(w.now, (k) => (w.props.has(k) ? w.props.get(k) : null), null, { tickets: w.tickets(), notices: w.notices(), log: w.log() });
  ok('F5 日次点検 trial_confirm_stuck が dead を数える（1件）', (chk.find((x) => x.key === 'trial_confirm_stuck') || {}).count === 1);
  w.on('LB_TRIAL_RESULT');
  const chk2 = w.ctx.lbTrialDailyCheck(w.now, (k) => (w.props.has(k) ? w.props.get(k) : null), null, { tickets: w.tickets(), notices: w.notices(), log: w.log() });
  ok('F6 結果の知らせの trial_notice_stuck には混ぜない（二重に数えない）', !chk2.some((x) => x.key === 'trial_notice_stuck') && (chk2.find((x) => x.key === 'trial_confirm_stuck') || {}).count === 1);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (to) => (to === USER ? 403 : 200);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  const staff = w.fetches.find((f) => f.to === LINE_OF.A);
  ok('F7 403 は dead（送り直さない）・行に line_ng・担当へは同じ1通に「届いていない」を添える', byKind(w, 'c_cust')[0].status === 'dead' && w.log()[0].line_ng === 'line_ng' && cnt(w, LINE_OF.A) === 1 && staff.n === 2);
  sweep(w); sweep(w);
  ok('F8 見回りでも本人へ送らない', cnt(w, USER) === 1);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (to) => (to === USER ? 0 : 200);   // 応答が読めない＝届いたか分からない
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('F9 ★届いたか分からないは stuck（送り直さない）', byKind(w, 'c_cust')[0].status === 'stuck');
  sweep(w); w.now += 11 * MIN; sweep(w);
  ok('F10 見回りでも送らない', cnt(w, USER) === 1);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (to) => (to === USER ? 500 : 200);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.on('LB_TRIAL_RESULT');
  w.ctx.lbTrialNoticeStage(w.now);
  ok('F11 ★結果の知らせの段は確定の作業に触らない（failed のまま・skipped にしない・送らない）', byKind(w, 'c_cust')[0].status === 'failed' && cnt(w, USER) === 1);
  const tk = w.tickets()[0];
  w.ctx.trialInviteRevoke(TR.A, tk.ticket_id);
  const before = cnt(w, USER);
  sweep(w);
  ok('F12 取り消した体験の failed は送らず skipped（not_target）', byKind(w, 'c_cust')[0].status === 'skipped' && byKind(w, 'c_cust')[0].last_code === 'not_target' && cnt(w, USER) === before);
}

console.log('=== ★送る部品（UrlFetchApp.fetch）が例外を投げた：宛先ごとに stuck・2通目なし・日次点検・担当ならオーナーへ1回（関門②） ===');
const OWNER = 'U00000000000000000000000000000own';
const daily = (w) => w.ctx.lbTrialDailyCheck(w.now, (k) => (w.props.has(k) ? w.props.get(k) : null), null, { tickets: w.tickets(), notices: w.notices(), log: w.log() });
for (const [label, to, kind] of [['本人', USER, 'c_cust'], ['担当', LINE_OF.A, 'c_staff'], ['グループ', GROUP, 'c_group']]) {
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (t) => { if (t === to) throw new Error('fetch threw'); return 200; };
  const c = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.pushCode = () => 200;
  ok('X1 ' + label + '：fetch の例外でも確定は成功・その宛先は stuck・他は sent', c.success === true && byKind(w, kind)[0].status === 'stuck' && conf(w).filter((n) => n.kind !== kind).every((n) => n.status === 'sent'), JSON.stringify(conf(w).map((n) => [n.kind, n.status])));
  sweep(w); w.now += 11 * MIN; sweep(w); sweep(w);
  ok('X2 ' + label + '：★見回りを重ねても2通目を出さない', cnt(w, to) === 1, String(cnt(w, to)));
  const it = daily(w).find((x) => x.key === 'trial_confirm_stuck');
  ok('X3 ' + label + '：日次点検 trial_confirm_stuck に1件', it && it.count === 1);
  const own = w.fetches.filter((f) => f.to === OWNER);
  if (kind === 'c_staff') ok('X4 担当：★その時点でオーナーへ1回だけ（届いたか分からない・宛先の名前・お客様の名前は出さない）', own.length === 1 && /担当に届いたか分かりません/.test(own[0].text) && /テスト 一郎/.test(own[0].text) && !/甲野|太郎/.test(own[0].text) && !!byKind(w, 'c_staff')[0].alerted_at, JSON.stringify(own.map((f) => f.text)));
  else ok('X4 ' + label + '：オーナーへは知らせない（担当宛てだけ）', own.length === 0);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (t) => (t === LINE_OF.A ? 403 : 200);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.pushCode = () => 200;
  sweep(w); w.now += 11 * MIN; sweep(w);
  const own = w.fetches.filter((f) => f.to === OWNER);
  ok('X5 担当が 403＝dead：オーナーへ1回だけ（届きませんでした）・見回りで増えない', byKind(w, 'c_staff')[0].status === 'dead' && own.length === 1 && /担当に届きませんでした/.test(own[0].text) && cnt(w, LINE_OF.A) === 1, JSON.stringify(own.map((f) => f.text)));
}
{
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (t) => (t === LINE_OF.A ? 500 : 200);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  const own1 = w.fetches.filter((f) => f.to === OWNER).length;
  sweep(w); sweep(w); sweep(w); sweep(w);
  const own = w.fetches.filter((f) => f.to === OWNER);
  ok('X6 担当が 500 を3回＝dead になった時点でオーナーへ1回（failed の間は知らせない）', own1 === 0 && byKind(w, 'c_staff')[0].status === 'dead' && cnt(w, LINE_OF.A) === 3 && own.length === 1, own1 + ' ' + own.length);
}
{
  //   結果を書く保存が本当に失敗した（シートへの書き込みが例外）
  const w = world();
  const { inv } = makeInvite(w);
  w.pushCode = (t) => { if (t === GROUP) w.fail.sheetWrite = true; return 200; };
  const c = w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.fail.sheetWrite = false; w.pushCode = () => 200;
  ok('X7 ★結果の保存が失敗：確定は成功・3行とも sending のまま', c.success === true && conf(w).length === 3 && conf(w).every((n) => n.status === 'sending'), JSON.stringify(conf(w).map((n) => n.status)));
  sweep(w);
  ok('X8 10分前の見回りは送らない', cnt(w, USER) === 1 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1);
  w.now += 11 * MIN; sweep(w); sweep(w);
  const own = w.fetches.filter((f) => f.to === OWNER);
  ok('X9 ★10分後に stuck・2通目なし・担当の行だけオーナーへ1回・日次点検3件', conf(w).every((n) => n.status === 'stuck') && cnt(w, USER) === 1 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1 && own.length === 1 && (daily(w).find((x) => x.key === 'trial_confirm_stuck') || {}).count === 3, JSON.stringify({ st: conf(w).map((n) => n.status), own: own.length }));
}
{
  //   見出しに alerted_at の列が無い今の本番のシート（16列）でも読める・最初に書くときに見出しを足す
  const w = world();
  const sh = w.ss.insertSheet('trial_notices');
  sh.data.push(w.ctx.LB_TRIAL.NOTICE_HEAD.slice(0, -1));
  const { inv } = makeInvite(w);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  ok('X10 16列の見出しのシートでも送れる・見出しに alerted_at が足される', conf(w).length === 3 && conf(w).every((n) => n.status === 'sent') && sh.data[0][16] === 'alerted_at', JSON.stringify(sh.data[0]));
}

console.log('=== 確定の後に知らせの作業を置けなかった→見回りが置いて1回だけ送る ===');
{
  const w = world();
  const { inv } = makeInvite(w);
  const orig = w.ctx._lbTrialSendConfirm;
  w.ctx._lbTrialSendConfirm = () => {};   // 確定は済んだが、知らせの段に入る前に落ちた
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.ctx._lbTrialSendConfirm = orig;
  ok('V1 まだ何も送っていない・作業も無い', cnt(w, USER) === 0 && conf(w).length === 0 && !w.tickets()[0].notified_at);
  w.now += 5 * MIN; sweep(w);
  ok('V2 ★見回りが3行置いて1通ずつ送る・notified_at', cnt(w, USER) === 1 && cnt(w, LINE_OF.A) === 1 && cnt(w, GROUP) === 1 && conf(w).every((n) => n.status === 'sent') && !!w.tickets()[0].notified_at);
  sweep(w); w.now += 11 * MIN; sweep(w);
  ok('V3 次の見回りは送らない', cnt(w, USER) === 1 && cnt(w, GROUP) === 1);
}
{
  const w = world();
  const { inv } = makeInvite(w);
  const orig = w.ctx._lbTrialSendConfirm;
  w.ctx._lbTrialSendConfirm = () => {};
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.ctx._lbTrialSendConfirm = orig;
  w.now += 31 * MIN; sweep(w);
  ok('V4 確定から30分を過ぎた券は拾わない（届いたか分からない古い券に送らない）', cnt(w, USER) === 0 && conf(w).length === 0);
}

console.log('=== 壊すと落ちること（ソースの形） ===');
{
  const { TRIAL_SRC } = await import('./_trial-harness.mjs');
  const fn = TRIAL_SRC.match(/function _lbTrialSendConfirm[\s\S]*?\n\}/)[0];
  ok('S1 送る前に作業を置く（_lbTrialConfirmReserve が _lbTrialConfirmDeliver より前）', fn.indexOf('_lbTrialConfirmReserve') >= 0 && fn.indexOf('_lbTrialConfirmReserve') < fn.indexOf('_lbTrialConfirmDeliver'));
}

done('設計90 §15 確定の知らせは宛先ごとに1回');
