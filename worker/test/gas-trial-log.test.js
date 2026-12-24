// 設計90 段1：体験の記録（trial_log）を4つの経路（招待・枠を作る・Web・見回り）から入口で通す検査
//   実行: node worker/test/gas-trial-log.test.js
//   I-TRI1（1つの予定に1行）・I-TRI5（紹介者と担当は別の列・自動で付けるのは作った人と utm の tr_ だけ）・I-TRI10（person_key は乱数・電話から作らない）・
//   basis（段1〜3 は全部 none・引数で通さない）・tr_<slug> の対応が紹介 URL の唯一の定義と同じ
//   ★値は架空
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { world, makeInvite, counter, jst, MIN, DAY, TR, USER, NAME, ROOT, LB, CODE, pluck, TRIAL_SRC } from './_trial-harness.mjs';

const { ok, done } = counter();

console.log('=== 枠を作る（makeAdminBooking を本物で） ===');
{
  const w = world();
  w.run(pluck(LB, 'makeAdminBooking'));
  w.run(`var LB_ADMIN_KINDS = { '体験':1, '通常':1, 'モニター':1, 'レンタル':1 };`);
  const start = new Date(jst(2026, 12, 9, 14, 0)).toISOString();
  const off = w.ctx.makeAdminBooking(TR.B, { trainerId: 'B', startISO: start, customerName: '甲野 花子', kind: '体験' });
  ok('A1 LB_TRIAL_LOG が off なら記録しない・説明欄も今のまま', off.success && w.log().length === 0 && !/紹介：/.test(w.live('B1')[0]._d));
  w.on('LB_TRIAL_LOG');
  const r = w.ctx.makeAdminBooking(TR.O, { trainerId: 'C', startISO: new Date(jst(2026, 12, 9, 17, 0)).toISOString(), customerName: '丙田 花子', kind: '体験' });
  const ev = w.live('B1').find((e) => /丙田 花子/.test(e._t));
  const lg = w.log();
  ok('A2 体験の枠を作ると1行（route=admin・鍵は B1 の予定 ID）', r.success && lg.length === 1 && lg[0].trial_id === ev._id && lg[0].route === 'admin');
  ok('A3 ★紹介者＝作った人（A）・担当＝C（別の列）・source＝作った人の tr_<slug>', lg[0].referrer_id === 'A' && lg[0].trainer_id === 'C' && lg[0].source === 'tr_nakano' && lg[0].medium === 'referral_trainer' && lg[0].campaign === 'admin_hold');
  ok('A4 説明欄に 紹介：<trainer_id>', /紹介：A/.test(ev._d));
  ok('A5 押さえる時間は90分', Number(lg[0].end_at) - Number(lg[0].start_at) === 90 * MIN);
  w.ctx.makeAdminBooking(TR.A, { trainerId: 'A', startISO: new Date(jst(2026, 12, 10, 10, 0)).toISOString(), customerName: '会員 一', kind: '通常' });
  ok('A6 通常の枠は記録しない', w.log().length === 1);
}

console.log('=== Web（_lbTrialOnWeb・配線は コード.js の makeReservation） ===');
{
  const w = world();
  w.on('LB_TRIAL_LOG');
  const s = new Date(jst(2026, 12, 9, 14, 0)), e = new Date(s.getTime() + 90 * MIN);
  const ev1 = w.cals.B1._make('[RESERVED] 体験_見本_甲野 花子様', s.getTime(), e.getTime(), '');
  w.ctx._lbTrialOnWeb({ utmSource: 'tr_suzuki', utmMedium: 'referral_trainer', utmCampaign: 'trial_referral', customerName: '甲野 花子', customerPhone: '090-0000-0001' }, { id: 'C', name: '仮名 三郎' }, s, e, ev1);
  const ev2 = w.cals.B1._make('[RESERVED] 体験_見本_丙田 花子様', s.getTime() + DAY, e.getTime() + DAY, '');
  w.ctx._lbTrialOnWeb({ utmSource: 'instagram', customerName: '丙田 花子', customerPhone: '090-0000-0002' }, { id: 'B', name: '見本 二郎' }, s, e, ev2);
  const ev3 = w.cals.B1._make('[RESERVED] 体験_見本_丁原 花子様', s.getTime() + 2 * DAY, e.getTime() + 2 * DAY, '');
  w.ctx._lbTrialOnWeb({ utmSource: 'tr_unknown', customerName: '丁原 花子', customerPhone: '090-0000-0003' }, { id: 'B', name: '見本 二郎' }, s, e, ev3);
  const lg = w.log();
  ok('B1 Web の体験に1行（route=web・utm をそのまま）', lg.length === 3 && lg.every((x) => x.route === 'web') && lg[0].source === 'tr_suzuki' && lg[0].medium === 'referral_trainer');
  ok('B2 ★utm の tr_ で紹介者を引く・担当は割り当てたトレーナー（別の列）', lg[0].referrer_id === 'B' && lg[0].trainer_id === 'C');
  ok('B3 tr_ でなければ紹介者は空', lg[1].referrer_id === '' && lg[1].source === 'instagram');
  ok('B4 引けない tr_ は紹介者を空・source はそのまま・数える', lg[2].referrer_id === '' && lg[2].source === 'tr_unknown' && JSON.parse(w.props.get('LB_TRIAL_SWEEP')).route.refUnmatched === 1);
  w.ctx._lbTrialOnWeb({ utmSource: 'instagram', customerName: '丙田 花子', customerPhone: '090-0000-0002' }, { id: 'B', name: '見本 二郎' }, s, e, ev2);
  ok('B5 ★同じ予定で2行目を作らない', w.log().length === 3);
  ok('B6 配線：makeReservation が B1 の予定を受け、記録の後に _lbTrialOnWeb を呼ぶ（同じロックの中・try で囲む）',
     /_b1Ev = calB1\.createEvent\(reserveTitle, start, end, \{ description: reserveDesc \}\);/.test(CODE) && /_b1Ev = _lp\.b1Ev;/.test(CODE) &&   // 設計105 S3：d1 は _lbS3LpTrial の B1 の予定
     /recordReservation\(params, assigned, start, endShown\);[\s\S]{0,400}try \{ if \(typeof _lbTrialOnWeb === 'function'\) _lbTrialOnWeb\(params, assigned, start, end, _b1Ev\); \} catch \(eTrial\) \{ try \{ _lbTrialRouteCount\('web', 'outer'\); \} catch \(eTrial2\) \{\} \}/.test(pluck(CODE, 'makeReservation')));
  ok('B7 Web の画面・メールの文面は変えない（体験料金の表記に触れない）', /体験料金/.test(CODE) === /体験料金/.test(readFileSync(join(ROOT, 'gas/コード.js'), 'utf8')));
}

console.log('=== 招待・見回り（4経路の残り2つ） ===');
{
  const w = world();
  const { inv } = makeInvite(w);
  w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
  w.on('LB_TRIAL_LOG'); w.props.set('LB_TRIAL_SWEEP', JSON.stringify({ since: { at: w.now - DAY } }));
  w.cals.B1._make('[RESERVED] 体験_テスト_甲野 花子様', w.now + DAY, w.now + DAY + 90 * MIN, '');
  w.ctx._lbTrialReconcile();
  const lg = w.log();
  ok('C1 招待で1行・見回りで1行（招待の予定は確定済みの行があるので足さない）', lg.length === 2 && lg.filter((x) => x.route === 'invite').length === 1 && lg.filter((x) => x.route === 'sweep').length === 1);
  ok('C2 見回りの行は紹介者を付けない（推定しない）', lg.find((x) => x.route === 'sweep').referrer_id === '');
}

console.log('=== I-TRI10 person_key ===');
{
  const w = world();
  w.on('LB_TRIAL_LOG');
  const t = w.ctx._lbTrialLogT();
  const put = (id, phone, line) => w.ctx._lbTrialRowPut(t, { trial_id: id, route: 'web', kind: '体験', start_at: 1, end_at: 2, trainer_id: 'A', referrer_id: '', source: 'x', medium: '', campaign: '', name: '架空', phone, line_user_id: line || '' });
  put('E1', '090-0000-0001'); put('E2', '09000000001'); put('E3', '090-0000-0002'); put('E4', '', 'U0000000000000000000000000000l001'); put('E5', '090-0000-0005', 'U0000000000000000000000000000l001');
  const lg = w.log();
  const k = (id) => lg.find((x) => x.trial_id === id).person_key;
  ok('P1 同じ正規化した電話の行は同じ値', k('E1') === k('E2') && k('E1') !== k('E3'));
  ok('P2 同じ LINE ID の行は同じ値', k('E4') === k('E5'));
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  ok('P3 ★電話・そのハッシュから作らない（乱数）', lg.every((x) => /^P[0-9a-f]{32}$/.test(x.person_key) && !x.person_key.includes(sha('9000000001').slice(0, 16)) && !x.person_key.includes('9000000001')));
  ok('P4 ソース：person_key は Utilities.getUuid から作る', /return 'P' \+ String\(Utilities\.getUuid\(\)\)/.test(TRIAL_SRC));
}

console.log('=== basis（段1〜3 は none だけ） ===');
{
  const w = world();
  const t = w.ctx._lbTrialLogT();
  const r = w.ctx._lbTrialRowPut(t, { trial_id: 'EB', basis: 'coupon', route: 'web', start_at: 1 });
  ok('Q1 ★basis を引数で渡したら書かない（数える）', r === null && w.log().length === 0 && JSON.parse(w.props.get('LB_TRIAL_SWEEP')).guard.badBasis === 1);
  w.ctx._lbTrialRowPut(t, { trial_id: 'EB', route: 'web', start_at: 1 });
  ok('Q2 作るときは none', w.log()[0].basis === 'none');
  const calls = [...TRIAL_SRC.matchAll(/_lbTrialRowPut\([^;]*?\{([^;]*?)\}\)/g)].map((m) => m[1]);
  ok('Q3 ★段1〜3 のコードに basis を渡す呼び出しが無い', calls.length >= 5 && calls.every((c) => !/\bbasis\s*:/.test(c)), String(calls.length));
}

console.log('=== tr_<slug> の対応（紹介 URL の唯一の定義と同じ） ===');
{
  const U = readFileSync(join(ROOT, 'worker/test/utm-referral.test.js'), 'utf8');
  const def = [...U.matchAll(/\{ id: '([A-Z])', slug: '(tr_[a-z]+)'/g)].map((m) => [m[1], m[2]]);
  const w = world();
  ok('S1 ★GAS の LB_TRIAL.SLUGS が utm-referral.test.js の定義と同じ', def.length === 3 && def.every(([id, s]) => w.ctx._lbTrialSlugOf(id) === s && w.ctx._lbTrialTrainerOfSlug(s) === id) && Object.keys(JSON.parse(JSON.stringify(w.run('LB_TRIAL.SLUGS')))).length === 3, JSON.stringify(def));
}

console.log('=== 配線（入口・トリガーの相乗り） ===');
{
  const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8'), NU = readFileSync(join(ROOT, 'gas/Nudge.js'), 'utf8');
  //   ★設計105 改訂4：拾い役（_lbS3Pickup）だけは知らせの後に置いてよい（知らせを遅らせない）
  ok('R1 lbCalSyncTick の最後に突き合わせ→知らせ（例外を外へ出さない）', /try \{ _lbTrialReconcile\(_wsT0\); \} catch \(eTr\) \{\}\n  try \{ lbTrialNoticeStage\(_wsT0\); \} catch \(eTn\) \{\}\n(  \/\/[^\n]*\n  try \{ if \(typeof _lbS3Pickup === 'function'\) _lbS3Pickup\(_wsT0\); \} catch \(eS3\) \{\}\n)?  return r;\n\}/.test(pluck(PE, 'lbCalSyncTick')));
  ok('R2 warmupCache の末尾に掃除（スイッチを見ない）', /try \{ lbTrialSweepTick\(_wcStart\); \}/.test(pluck(CODE, 'warmupCache')));
  ok('R3 pushToEdgeLight の最後に写し', /try \{ lbTrialPushRows\(\); \}/.test(pluck(PE, 'pushToEdgeLight')));
  ok('R4 lbNudgeDaily に日次（自己修理の前）', /try \{ lbTrialDaily\(ms\); \}[\s\S]{0,200}_lbNudgeThenSelfHeal\(_t0\);/.test(NU));
  ok('R5 sendLineReminders の末尾にリマインド', /try \{ lbTrialRemindTomorrow\(\); \}/.test(pluck(LB, 'sendLineReminders')));
  ok('R6 新しいトリガーを作らない（TRIAL の区画に newTrigger が無い）', !/newTrigger|ScriptApp/.test(TRIAL_SRC));
  const disp = pluck(LB, '_lbDispatch');
  ok('R7 招待の作成・一覧・取り消し・結果は requireTrainer を通る', ['trialHome', 'trialInviteCreate', 'trialInviteList', 'trialInviteRevoke', 'trialResultList', 'trialResultSave', 'trialResultUndo'].every((f) => new RegExp('return ' + f + '\\(requireTrainer\\(lineUserId\\)').test(disp)));
}

done('設計90 体験の記録');
