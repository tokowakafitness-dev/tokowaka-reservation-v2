// 設計90 段1〜3：見回り（期限切れの掃除・予定と行の突き合わせ）と結果の知らせ（trial_notices）を入口から通す検査
//   実行: node worker/test/gas-trial-sweep.test.js
//   I-TRI1（1つの予定に1行・見回りが足す）・I-TRI4（off でも掃除）・I-TRI11（ロックが取れなければ飛ばす）・
//   I-TRI15・I-TRI19・I-TRI20（知らせの正本・2回まで＋確かめ直し・stuck は送らない・dead・30日が先）・止まった検知（日次点検）・
//   段1〜3 は HPB に行を作らない
//   ★値は架空
import { world, makeInvite, counter, jst, H, MIN, DAY, TR, USER, NAME, LINE_OF } from './_trial-harness.mjs';

const { ok, done } = counter();

console.log('=== I-TRI4 期限切れの掃除（スイッチが off でも動く） ===');
{
  const w = world();
  const { res } = makeInvite(w);
  w.props.delete('LB_TRIAL_INVITE');   // 招待のスイッチを off に戻しても
  w.now = res.expiresAt + MIN;
  const r = w.ctx.lbTrialSweepTick(w.now);
  ok('W1 ★off でも期限を過ぎた押さえを外す・券 expired', r === 'done' && w.live('B1').length === 0 && w.live('calA').length === 0 && w.tickets()[0].status === 'expired');
  ok('W2 作ったトレーナーへ1回だけ知らせる', w.fetches.filter((f) => f.to === LINE_OF.A).length === 1);
  w.now += 10 * MIN; w.ctx.lbTrialSweepTick(w.now);
  ok('W3 2回目の見回りで知らせない', w.fetches.filter((f) => f.to === LINE_OF.A).length === 1);
  const st = JSON.parse(w.props.get('LB_TRIAL_SWEEP')).sweep;
  ok('W4 LB_TRIAL_SWEEP に最後に走った時刻と数', st.at === w.now && st.open === 0, JSON.stringify(st));
}
{
  const w = world();
  const { res } = makeInvite(w);
  w.now = res.expiresAt - MIN;
  w.ctx.lbTrialSweepTick(w.now);
  ok('W5 期限の前は外さない', w.live('B1').length === 1 && w.tickets()[0].status === 'open');
  w.now = res.expiresAt + MIN;
  w.fail.del = () => true;
  w.ctx.lbTrialSweepTick(w.now);
  ok('W6 消せなければ open のまま・失敗を数える', w.tickets()[0].status === 'open' && JSON.parse(w.props.get('LB_TRIAL_SWEEP')).sweep.delFail === 1);
  w.fail.del = null; w.lockBusy = true;
  ok('W7 ロックが取れなければその回を飛ばす（何も書かない）', w.ctx.lbTrialSweepTick(w.now) === 'lock_miss' && w.tickets()[0].status === 'open');
  w.lockBusy = false;
  ok('W8 開始から3分を過ぎた warmupCache の回は見送る', w.ctx.lbTrialSweepTick(w.now - 4 * MIN) === 'skip' && w.tickets()[0].status === 'open');
}

console.log('=== 読むだけの処理はシートを作らない ===');
{
  const w = world();
  w.ctx.lbTrialSweepTick(w.now);
  w.ctx.lbTrialDailyCheck(w.now, () => null, null, { tickets: w.ctx._lbTrialTicketT().rows, notices: w.ctx._lbTrialNoticeT().rows, log: w.ctx._lbTrialLogT().rows });
  w.ctx.trialInviteList(TR.A); w.ctx.lbTrialRemindTomorrow(w.now);
  ok('Z1 ★掃除・日次点検・一覧・リマインドは本番のブックにシートを足さない（最初に書くときに作る）', w.ss.sheets.size === 0, [...w.ss.sheets.keys()].join(','));
  const wz = world();
  ok('Z2 招待を一度も作っていなければ掃除はロックも取らず Script Property も書かない', wz.ctx.lbTrialSweepTick(wz.now) === 'no_sheet' && !wz.lockCount && !wz.props.has('LB_TRIAL_SWEEP'));
}

console.log('=== §5-2 確定済みの予定が外から消えた ===');
{
  const w = world();
  const { inv, start } = makeInvite(w);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.live('B1')[0]._deleted = true; w.live('calA')[0]._deleted = true;
  w.ctx.lbTrialSweepTick(w.now);
  const tk = w.tickets()[0];
  ok('G1 ★両方消えた確定済み→見回りが体験の題で B1 と担当の cal に置き直す（券は used に戻る）', tk.status === 'used' && w.live('B1').length === 1 && /^\[RESERVED\] 体験_/.test(w.live('B1')[0]._t) && w.live('calA').length === 1 && w.live('B1')[0]._s === start);
  //   設計121：作り直した B1 の予定 ID に記録の鍵をそろえる（古い行は rekeyed で残る）
  const lg2 = w.log(), nw = lg2.find((r) => r.trial_id === w.live('B1')[0]._id);
  ok('G2 置き直した予定の ID を券に残す・鍵をそろえた行の repair は空・券の trial_id も新しい ID', tk.hold_b1_id === w.live('B1')[0]._id && tk.trial_id === w.live('B1')[0]._id && nw && nw.repair === '' && lg2.length === 2 && lg2[0].repair === 'rekeyed');
  const w2 = world();
  const m2 = makeInvite(w2);
  w2.ctx.trialInviteConfirm(USER, { inv: m2.inv, ...NAME });
  w2.live('B1')[0]._deleted = true; w2.live('calA')[0]._deleted = true;
  w2.cals.B1._make('[RESERVED] 通常_見本_会員二様', m2.start, m2.start + 60 * MIN, '');
  w2.ctx.lbTrialSweepTick(w2.now);
  ok('G3 ★他の予約が既に入っていたら置かずにオーナーへ「重なりの恐れ」（予定は消さない）', w2.tickets()[0].status === 'repair_required' && w2.live('B1').length === 1 && w2.fetches.some((f) => f.to === 'U00000000000000000000000000000own' && /重なっている恐れ/.test(f.text)));
  w2.ctx.lbTrialSweepTick(w2.now + 10 * MIN);
  ok('G4 重なりの知らせは1回だけ', w2.fetches.filter((f) => /重なっている恐れ/.test(f.text)).length === 1);
}

console.log('=== 関門② 高3 確定済みで両方在っても券と合わなければ直す ===');
{
  const w = world();
  const { inv } = makeInvite(w);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.live('calA')[0]._t = 'ブロック_誰かが書き換えた'; w.live('calA')[0]._d = '担当：x';
  w.ctx.lbTrialSweepTick(w.now);
  ok('G5 ★担当の cal の題・説明が変えられていたら直し中にして券を正として直す', w.tickets()[0].status === 'used' && /体験_line$/.test(w.live('calA')[0]._t) && /channel：trial_invite/.test(w.live('calA')[0]._d));
  const w2 = world();
  const m2 = makeInvite(w2);
  w2.ctx.trialInviteConfirm(USER, { inv: m2.inv, ...NAME });
  w2.live('B1')[0]._s += 30 * MIN; w2.live('B1')[0]._e += 30 * MIN;
  w2.ctx.lbTrialSweepTick(w2.now);
  ok('G6 ★時刻が動かされていたら repair_required（勝手に動かし戻さない・期限でオーナーへ）', w2.tickets()[0].status === 'repair_required' && w2.log()[0].repair === 'cal_pair');
}

console.log('=== 関門② 中4 記録が off でも0行の心拍 ===');
{
  const w = world();
  ok('M1 ★LB_TRIAL_LOG が off：0行の心拍だけ送る（行は送らない）', w.ctx.lbTrialPushRows() === 'heartbeat' && w.posts.length === 1 && w.posts[0].path === '/trial/rows' && w.posts[0].body.rows.length === 0);
  w.on('LB_TRIAL_LOG');
  w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: 'R1', route: 'web', start_at: 1 });
  w.ctx.lbTrialPushRows();
  ok('M2 on なら行を送り sent_rev を進める', w.posts[1].body.rows.length === 1 && Number(w.log()[0].sent_rev) === 1);
  ok('M3 送る列に氏名・電話・LINE ID が無い', !/"(name|phone|line_user_id)"/.test(JSON.stringify(w.posts[1].body)));
}

console.log('=== I-TRI1 予定と行の突き合わせ（lbCalSyncTick の最後） ===');
function trialEv(w, title, s, cal = 'B1') { return w.cals[cal]._make(title, s, s + 90 * MIN, '担当：x'); }
{
  const w = world();
  ok('Y0 LB_TRIAL_LOG が off なら何もしない', w.ctx._lbTrialReconcile() === 'off');
  w.on('LB_TRIAL_LOG');
  w.props.set('LB_TRIAL_SWEEP', JSON.stringify({ since: { at: w.now - DAY } }));
  const s1 = w.now + 2 * DAY, old = w.now - 3 * DAY;
  const e1 = trialEv(w, '[RESERVED] 体験_テスト_甲野 花子様', s1);
  const e2 = trialEv(w, '[RESERVED] カウンセリング_見本_乙川 二郎様', s1 + 3 * H);
  trialEv(w, '[RESERVED] HPB体験_見本_戊井 花子様', s1 + 6 * H);
  trialEv(w, '[RESERVED] 通常_テスト_会員二様', s1 + 9 * H);
  trialEv(w, '[RESERVED] 体験_テスト_古い 客様', old);
  const r = JSON.parse(JSON.stringify(w.ctx._lbTrialReconcile()));
  const lg = w.log();
  ok('Y1 ★行の無い体験・カウンセリングに route=sweep・source=unknown で1行ずつ', lg.length === 2 && lg.every((x) => x.route === 'sweep' && x.source === 'unknown' && x.basis === 'none') && lg.some((x) => x.trial_id === e1._id && x.trainer_id === 'A') && lg.some((x) => x.trial_id === e2._id && x.kind === 'カウンセリング' && x.trainer_id === 'B'), JSON.stringify(lg.map((x) => [x.trial_id, x.kind, x.trainer_id])));
  ok('Y2 ★HPB の予定は行を作らない（段4）・数は hpbSkipped だけ', r.hpbSkipped === 1 && !lg.some((x) => /HPB/.test(x.name)));
  ok('Y2b ★題の判定の関数も HPB体験 を体験と見なさない（種別は完全一致・2つ目の守り）', w.ctx._lbTrialParseTitle('[RESERVED] HPB体験_見本_戊井 花子様') === null && w.ctx._lbTrialParseTitle('[RESERVED] 体験_見本_戊井 花子様').kind === '体験');
  ok('Y3 記録を始める前に始まる予定は作らない', !lg.some((x) => x.name === '古い 客'));
  ok('Y4 足した数を数える（作る処理が落とした数）', r.added === 2);
  w.ctx._lbTrialReconcile();
  ok('Y5 ★2回目で2行目を作らない', w.log().length === 2);
  e1._s += H; e1._e += H;
  w.ctx._lbTrialReconcile();
  const x1 = w.log().find((x) => x.trial_id === e1._id);
  ok('Y6 予定が動けば行の start_at・end_at を直す（rev+1）', Number(x1.start_at) === e1._s && Number(x1.end_at) === e1._e && Number(x1.rev) === 2);
  e2._deleted = true;
  w.ctx._lbTrialReconcile();
  ok('Y7 体験の前に予定が消えたら attended=cancelled', w.log().find((x) => x.trial_id === e2._id).attended === 'cancelled');
  ok('Y7b 前の段が3分を超えた回は入らない（time_skip）', w.ctx._lbTrialReconcile(w.now - 181000) === 'time_skip');
}
{
  const w = world();
  w.on('LB_TRIAL_LOG');
  w.props.set('LB_TRIAL_SWEEP', JSON.stringify({ since: { at: w.now - 10 * DAY } }));
  const e = trialEv(w, '[RESERVED] 体験_テスト_甲野 花子様', w.now - 2 * DAY);
  w.ctx._lbTrialReconcile();
  e._deleted = true;
  w.ctx._lbTrialReconcile();
  ok('Y8 体験の後で予定が無くなっても何もしない（来なかったの入力と見分ける）', w.log()[0].attended === '');
  w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: 'INV1', route: 'invite', kind: '体験', start_at: w.now + DAY, end_at: w.now + DAY + 90 * MIN, trainer_id: 'A', referrer_id: 'A', source: 'tr_nakano', medium: '', campaign: '', name: '架空' });
  w.ctx._lbTrialReconcile();
  ok('Y8b ★招待の行は予定が見つからなくても cancelled にしない（券が持ち主）', w.log().find((x) => x.trial_id === 'INV1').attended === '');
  const many = []; for (let i = 0; i < 25; i++) many.push(trialEv(w, '[RESERVED] 体験_テスト_架空 ' + i + '様', w.now + DAY + i * 2 * H));
  const r = JSON.parse(JSON.stringify(w.ctx._lbTrialReconcile()));
  ok('Y9 1回に足すのは最大20件・残りは次の回', r.added === 20 && r.more === 5);
  w.ctx._lbTrialReconcile();
  ok('Y10 次の回で残りを足す', w.log().length === 27);
}

console.log('=== I-TRI15・I-TRI19・I-TRI20 結果の知らせ ===');
function seedRow(w, o = {}) {
  w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
  const t = w.ctx._lbTrialLogT();
  const start = o.start || jst(2026, 12, 7, 10, 0);
  w.ctx._lbTrialRowPut(t, { trial_id: o.id || 'EVX', route: 'admin', kind: '体験', start_at: start, end_at: start + 90 * MIN, trainer_id: o.trainer || 'A', referrer_id: 'A', source: 'tr_nakano', medium: '', campaign: '', name: o.name || '甲野 花子', attended: o.attended || '', outcome: o.outcome || '', recheck_on: o.recheck || '' });
  return start;
}
const nudges = (w) => w.fetches.filter((f) => /結果を入れてください/.test(f.text));
{
  const w = world({ now: jst(2026, 12, 7, 11, 29) });
  const s = seedRow(w);
  const tick = () => w.ctx.lbTrialNoticeStage(w.now);
  tick();
  ok('N1 ★終わりの時刻の1分前は送らない', nudges(w).length === 0 && w.notices().length === 0);
  w.now = s + 90 * MIN; tick();
  ok('N2 ★終わりの時刻を過ぎたら1回（担当へ）', nudges(w).length === 1 && nudges(w)[0].to === LINE_OF.A && /甲野 花子/.test(nudges(w)[0].text) && /tab=trial/.test(nudges(w)[0].text));
  ok('N3 trial_notices に r1 が sent・trial_log の nudged_at は写し', w.notices()[0].notice_key === 'EVX|r1|2026-12-07' && w.notices()[0].status === 'sent' && Number(w.log()[0].nudged_at) === w.now);
  w.now += 5 * MIN; tick();
  ok('N4 ★次の回で2通目を送らない', nudges(w).length === 1);
  w.now = jst(2026, 12, 8, 8, 59); tick();
  ok('N5 翌朝 9:00 の前は2回目を送らない', nudges(w).length === 1);
  w.now = jst(2026, 12, 8, 9, 0); tick();
  ok('N6 ★翌朝 9:00 を過ぎたら2回目を1回', nudges(w).length === 2 && w.notices().some((n) => n.notice_key === 'EVX|r2|2026-12-07' && n.status === 'sent') && Number(w.log()[0].nudged2_at) === w.now);
  w.now = jst(2026, 12, 9, 9, 30); tick();
  ok('N7 ★3回目は送らない', nudges(w).length === 2);
}
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  seedRow(w, { attended: 'yes', outcome: 'joined' });
  seedRow(w, { id: 'EVC', attended: 'cancelled' });
  w.ctx.lbTrialNoticeStage(w.now);
  ok('N8 入力済み・取り消しは送らない', nudges(w).length === 0);
  const w2 = world({ now: jst(2026, 12, 7, 12, 0) });
  seedRow(w2); w2.props.delete('LB_TRIAL_RESULT');
  ok('N9 LB_TRIAL_RESULT が off なら送らない', w2.ctx.lbTrialNoticeStage(w2.now) === 'off' && w2.fetches.length === 0);
}
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  seedRow(w); seedRow(w, { id: 'EVY', name: '丙田 花子', start: jst(2026, 12, 7, 9, 0) });
  w.pushCode = () => 500;
  w.ctx.lbTrialNoticeStage(w.now);
  ok('N10 同じ担当の2件は1通にまとめる', w.fetches.length === 1 && /甲野 花子/.test(w.fetches[0].text) && /丙田 花子/.test(w.fetches[0].text));
  ok('N11 LINE の失敗は failed（nudged_at を書かない）', w.notices().every((n) => n.status === 'failed' && Number(n.attempts) === 1) && !w.log()[0].nudged_at);
  w.now += 5 * MIN; w.ctx.lbTrialNoticeStage(w.now);
  w.now += 5 * MIN; w.ctx.lbTrialNoticeStage(w.now);
  ok('N12 3回失敗したら dead・それ以上送らない', w.notices().every((n) => n.status === 'dead') && w.fetches.length === 3);
  w.now += 5 * MIN; w.ctx.lbTrialNoticeStage(w.now);
  ok('N13 dead は送らない', w.fetches.length === 3);
  w.now = jst(2026, 12, 8, 9, 30); w.pushCode = () => 200; w.ctx.lbTrialNoticeStage(w.now);
  ok('N14 1回目が送れていなければ2回目も送らない', w.fetches.length === 3);
}
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  seedRow(w);
  //   送った後に印を書けない（2回目のロックが取れない）
  const real = w.ctx._lbTrialWithLock;
  let n = 0;
  w.ctx.LockService.getScriptLock = () => ({ hasLock: () => w.held, tryLock: () => { n++; if (n >= 2) return false; w.held = true; return true; }, releaseLock: () => { w.held = false; } });
  w.ctx.lbTrialNoticeStage(w.now);
  ok('T1 送った後に印を書けない→sending のまま', nudges(w).length === 1 && w.notices()[0].status === 'sending');
  w.ctx.LockService.getScriptLock = () => ({ hasLock: () => w.held, tryLock: () => { w.held = true; return true; }, releaseLock: () => { w.held = false; } });
  w.now += 5 * MIN; w.ctx.lbTrialNoticeStage(w.now);
  ok('T2 ★10分前の sending は送り直さない', nudges(w).length === 1 && w.notices()[0].status === 'sending');
  w.now += 6 * MIN; w.ctx.lbTrialNoticeStage(w.now);
  ok('T3 ★10分を過ぎたら stuck・送らない', nudges(w).length === 1 && w.notices()[0].status === 'stuck');
  const chk = w.ctx.lbTrialDailyCheck(w.now, (k) => (w.props.has(k) ? w.props.get(k) : null), null, { tickets: [], notices: w.notices(), log: w.log() });
  ok('T4 日次点検は stuck を warn', chk.some((x) => x.key === 'trial_notice_stuck' && x.severity === 'warn'));
  const rs = JSON.parse(JSON.stringify(w.ctx.lbTrialNoticeResendStuck('EVX|r1|2026-12-07', 'owner')));
  ok('T5 手で送り直す：鍵 <元>|resend の作業を1つ・元は stuck のまま', rs.ok && w.notices().length === 2 && w.notices()[0].status === 'stuck' && w.notices()[0].resend_key === 'EVX|r1|2026-12-07|resend');
  ok('T6 2回目は ALREADY・作業は1つのまま', w.ctx.lbTrialNoticeResendStuck('EVX|r1|2026-12-07', 'owner').code === 'ALREADY' && w.notices().length === 2);
  w.ctx.lbTrialNoticeStage(w.now);
  ok('T7 送り直しの作業はふつうの段で送られる', nudges(w).length === 2 && w.notices()[1].status === 'sent');
  ok('T8 stuck を pending に戻す書き換えがソースに無い', !/status = 'pending'[^;]*stuck|stuck[^\n]*status = 'pending'/.test(w.ctx.lbTrialNoticeClose.toString() + w.ctx.lbTrialNoticeStage.toString()));
  const w2 = world({ now: jst(2026, 12, 7, 12, 0) });
  seedRow(w2);
  w2.run(`(function(){ var nt = _lbTrialNoticeT(); _lbTrialSave(nt, { notice_key: 'EVX|r1|2026-12-07', trial_id: 'EVX', kind: 'r1', target_day: '2026-12-07', trainer_id: 'A', status: 'stuck', attempts: 0, created_at: 1 }); })()`);
  const cl = JSON.parse(JSON.stringify(w2.ctx.lbTrialNoticeClose('EVX|r1|2026-12-07', 'owner')));
  ok('T9 stuck を送らずに閉じる＝skipped・manual_close・閉じた人と時刻', cl.ok && w2.notices()[0].status === 'skipped' && w2.notices()[0].last_code === 'manual_close' && w2.notices()[0].closed_by === 'owner');
  ok('T10 stuck でないものは閉じない', w2.ctx.lbTrialNoticeClose('nokey', 'owner').ok === false);
}

console.log('=== 確かめ直し・30日 ===');
{
  const start = jst(2026, 12, 1, 10, 0);
  const w = world({ now: jst(2026, 12, 8, 8, 0) });
  seedRow(w, { start, attended: 'yes', outcome: 'considering', recheck: '2026-12-08' });
  w.run(`(function(){ var nt=_lbTrialNoticeT(); ['r1','r2'].forEach(function(k){ _lbTrialSave(nt,{notice_key:'EVX|'+k+'|2026-12-01',trial_id:'EVX',kind:k,target_day:'2026-12-01',trainer_id:'A',status:'sent',attempts:0,created_at:1}); }); })()`);
  const rech = () => w.fetches.filter((f) => /確かめ直し/.test(f.text)).length;
  w.ctx.lbTrialNoticeStage(w.now);
  ok('K1 確かめ直しの日の 9:00 の前は送らない', rech() === 0);
  w.now = jst(2026, 12, 8, 9, 5); w.ctx.lbTrialNoticeStage(w.now);
  ok('K2 ★その日の朝を過ぎたら1回', rech() === 1 && w.log()[0].recheck_nudged_for === '2026-12-08');
  w.now += 5 * MIN; w.ctx.lbTrialNoticeStage(w.now);
  ok('K3 同じ recheck_on に2回送らない', rech() === 1);
  w.run(`(function(){ var t=_lbTrialLogT(); _lbTrialRowPut(t,{trial_id:'EVX',recheck_on:'2026-12-11'}); })()`);
  w.now = jst(2026, 12, 11, 9, 1); w.ctx.lbTrialNoticeStage(w.now);
  ok('K4 選び直したら新しい日にまた1回', rech() === 2);
}
{
  const start = jst(2026, 11, 1, 10, 0);   // 30日後の 0:00 ＝ 12/1 0:00
  const w = world({ now: jst(2026, 11, 30, 23, 59) });
  seedRow(w, { start, attended: 'yes', outcome: 'considering', recheck: '2026-11-30' });
  w.run(`(function(){ var nt=_lbTrialNoticeT(); ['r1','r2'].forEach(function(k){ _lbTrialSave(nt,{notice_key:'EVX|'+k+'|2026-11-01',trial_id:'EVX',kind:k,target_day:'2026-11-01',trainer_id:'A',status:'sent',attempts:0,created_at:1}); }); })()`);
  w.ctx.lbTrialNoticeStage(w.now);
  ok('K5 境目の直前は検討中のまま・確かめ直しを送る', w.log()[0].outcome === 'considering' && w.fetches.filter((f) => /確かめ直し/.test(f.text)).length === 1);
  const w2 = world({ now: jst(2026, 12, 1, 0, 0) });
  seedRow(w2, { start, attended: 'yes', outcome: 'considering', recheck: '2026-11-30' });
  w2.run(`(function(){ var nt=_lbTrialNoticeT(); _lbTrialSave(nt,{notice_key:'EVX|recheck|2026-11-30',trial_id:'EVX',kind:'recheck',target_day:'2026-11-30',trainer_id:'A',status:'pending',attempts:0,created_at:1}); })()`);
  w2.ctx.lbTrialNoticeStage(w2.now);
  const x = w2.log()[0], nn = w2.notices()[0];
  ok('K6 ★境目ちょうどの tick：30日の見送りが先（auto_30d・prev_outcome）・作った pending は送る前に skipped', x.outcome === 'declined' && x.outcome_by === 'auto_30d' && x.prev_outcome === 'considering' && nn.status === 'skipped' && w2.fetches.length === 0);
}

console.log('=== §8-5 時間の予算 ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  seedRow(w);
  ok('Q1 ★tick の開始から3分30秒を過ぎていたら入らない（time_skip）', w.ctx.lbTrialNoticeStage(w.now - 211000) === 'time_skip' && w.fetches.length === 0 && JSON.parse(w.props.get('LB_TRIAL_SWEEP')).notice.timeSkip === 1);
  ok('Q2 3分30秒ちょうどまでは入る', w.ctx.lbTrialNoticeStage(w.now - 210000) === 'done' && nudges(w).length === 1);
}
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  for (let i = 0; i < 25; i++) seedRow(w, { id: 'EV' + i, trainer: ['A', 'B', 'C'][i % 3], start: jst(2026, 12, 7, 9, 0) - i * MIN });
  w.ctx.lbTrialNoticeStage(w.now);
  ok('Q3 1回最大20件・残りは pending のまま次の回', w.notices().filter((n) => n.status === 'sent').length === 20 && w.notices().filter((n) => n.status === 'pending').length === 5);
  w.now += 5 * MIN; w.ctx.lbTrialNoticeStage(w.now);
  ok('Q4 次の回に残りを送る', w.notices().filter((n) => n.status === 'sent').length === 25);
}

console.log('=== 止まったら気づく（日次点検） ===');
{
  const w = world();
  makeInvite(w);
  const g = (k) => (w.props.has(k) ? w.props.get(k) : null);
  let c = w.ctx.lbTrialDailyCheck(w.now, g, null, { tickets: w.tickets(), notices: [], log: [] });
  ok('H1 掃除が一度も走っていない（券がある）→ warn', c.some((x) => x.key === 'trial_sweep_stale'));
  w.ctx.lbTrialSweepTick(w.now);
  c = w.ctx.lbTrialDailyCheck(w.now + 10 * MIN, g, null, { tickets: w.tickets(), notices: [], log: [] });
  ok('H2 走ったばかり→ warn しない', !c.some((x) => x.key === 'trial_sweep_stale'));
  c = w.ctx.lbTrialDailyCheck(w.now + 31 * MIN, g, null, { tickets: w.tickets(), notices: [], log: [] });
  ok('H3 ★30分より古い→ warn（時刻の比較）', c.some((x) => x.key === 'trial_sweep_stale'));
  const t = w.tickets(); t[0].expires_at = w.now - 31 * MIN;
  c = w.ctx.lbTrialDailyCheck(w.now, g, null, { tickets: t, notices: [], log: [] });
  ok('H4 期限を30分以上過ぎて残っている券 → warn', c.some((x) => x.key === 'trial_ticket_overdue' && x.count === 1));
  t[0].status = 'repair_required';
  c = w.ctx.lbTrialDailyCheck(w.now, g, null, { tickets: t, notices: [], log: [] });
  ok('H5 直し中 → warn', c.some((x) => x.key === 'trial_repair'));
  const w2 = world({ now: jst(2026, 12, 7, 12, 0) });
  seedRow(w2);
  const c2 = w2.ctx.lbTrialDailyCheck(w2.now, (k) => (w2.props.has(k) ? w2.props.get(k) : null), { schemaOk: false }, { tickets: [], notices: [], log: w2.log() });
  ok('H6 ★終わりから30分たっても r1 が sent でない → warn', c2.some((x) => x.key === 'trial_notice_late' && x.count === 1));
  ok('H7 D1 の表の形が違う → warn', c2.some((x) => x.key === 'trial_schema_bad'));
}

done('設計90 見回りと知らせ');
