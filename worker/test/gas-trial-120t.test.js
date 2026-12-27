// 設計120（2026-12-26 オーナー決定）：体験の種別のタグ（tag）を入口から通す
//   実行: node worker/test/gas-trial-120t.test.js
//   T 持ち方：タグが正本・scope はタグから作る（書くのは _lbTrialTagPut だけ・印の無い呼び手の tag・scope は断る）・鍵のそろえ直しは写す
//   G 推定：新しい行（作る処理・遡り）は推定のタグ・カウンセリングは新しい行にも・lbTrialTagAutoDry／Write（引数なし・オーナーの手が勝つ・#177 の対象外はタグ未選択）
//   O オーナーだけ trialTagSave・一覧にタグ・報酬なしのタグは一覧に残る（結果を入れられる）・体験ではない／タグ未選択は一覧・知らせ・リマインド・入会の自動・結果の入力から外す
//   D D1：migration 0061 の CHECK（本物の SQLite）・trialSchemaOk・受け口の移り変わり（tag・channel の無い行）・体験タブの「体験ではない」
//   U 遡った LP の行に Reservation シートの流入元（読むだけ・一意のときだけ・上書きしない）
//   L 画面：オーナーだけタグの印・下から出る選択（2段）・体験ではないで消えて5秒の［元に戻す］・対象外の畳みからも選び直す
//   ★値は架空
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { world, counter, jst, MIN, DAY, TR, LB } from './_trial-harness.mjs';
import worker from '../src/index.js';
import { setup } from './karte-sqlite-env.mjs';
import { trialSchemaOk, TRIAL_D1_COLS } from '../src/lib/trial-schema.js';
import { trialNumbers } from '../src/lib/trial-numbers.js';

const { ok, done } = counter();
const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = jst(2026, 12, 26, 12, 0);
function mkw(o = {}) { const w = world(Object.assign({ now: NOW }, o)); w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT'); return w; }
function seed(w, o) {
  const t = w.ctx._lbTrialLogT();
  w.ctx._lbTrialRowPut(t, Object.assign({ route: 'web', kind: '体験', end_at: o.start_at + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'x', medium: '', campaign: '', name: '甲野' }, o));
}
const row = (w, id) => w.log().find((r) => r.trial_id === id);
//   #177 でオーナーが［対象外］を押したまま（タグなし）の行を作る（今は印つきでしか書けない）
function legacyExcluded(w, id) { const t = w.ctx._lbTrialLogT(); w.ctx._lbTrialRowPut(t, { trial_id: id, tag: '', tag_by: '', tag_at: '', scope: 'excluded', scope_by: 'owner', scope_at: 1, [w.ctx.LB_TRIAL_TAG.TOKEN]: 1 }); }

console.log('=== T 持ち方 ===');
{
  const w = mkw();
  seed(w, { trial_id: 'EV1', start_at: NOW - DAY });
  ok('T1 ★新しい行（Web）は推定のタグ lp・tag_by=auto・scope は空（報酬あり）', row(w, 'EV1').tag === 'lp' && row(w, 'EV1').tag_by === 'auto' && row(w, 'EV1').scope === '' && row(w, 'EV1').scope_by === 'tag');
  const before = JSON.stringify(row(w, 'EV1'));
  ok('T2 ★印の無い呼び手が tag・scope を渡すと書かない（guard.badTag）', w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: 'EV1', scope: 'excluded' }) === null && w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: 'EV1', tag: 'referral' }) === null && JSON.stringify(row(w, 'EV1')) === before && JSON.parse(w.props.get('LB_TRIAL_SWEEP')).guard.badTag === 2);
  const t = w.ctx._lbTrialLogT();
  w.ctx._lbTrialTagPut(t, 'EV1', 'referral', 'owner');
  ok('T3 ★_lbTrialTagPut：報酬なしのタグ → scope=excluded・channel=referral を同じ書き込みで', row(w, 'EV1').tag === 'referral' && row(w, 'EV1').tag_by === 'owner' && row(w, 'EV1').scope === 'excluded' && row(w, 'EV1').channel === 'referral');
  w.ctx._lbTrialTagPut(t, 'EV1', 'other', 'owner');
  ok('T4 報酬ありへ戻すと scope は空・channel はそのまま（その他は流入元を決めない）', row(w, 'EV1').scope === '' && row(w, 'EV1').channel === 'referral');
  ok('T5 7つ以外のタグ・auto／owner 以外は書かない', w.ctx._lbTrialTagPut(t, 'EV1', 'x', 'owner') === null && w.ctx._lbTrialTagPut(t, 'EV1', 'lp', 'trainer') === null);
  const keys = (LB.match(/function _lbTrialRowPutOk[\s\S]*?\n\}/) || [''])[0];
  const bad = LB.replace("  if (!tagOk && ['tag', 'tag_by', 'tag_at', 'scope', 'scope_by', 'scope_at'].some(function (k) { return fields.hasOwnProperty(k); })) { _lbTrialStatAdd('guard', 'badTag'); return false; }\n", '');
  const w2 = mkw(); w2.run(bad.match(/\nfunction _lbTrialRowPutOk\([^)]*\) \{[\s\S]*?\n\}/)[0]); seed(w2, { trial_id: 'EV1', start_at: NOW - DAY });
  ok('T6 壊す：守りを外すと印の無い呼び手が scope を書けてしまう（落ちる）', bad !== LB && !!keys && w2.ctx._lbTrialRowPut(w2.ctx._lbTrialLogT(), { trial_id: 'EV1', scope: 'excluded' }) !== null && row(w2, 'EV1').scope === 'excluded');
}

console.log('=== G 推定 ===');
{
  const g = (o, title) => { const w = mkw(); return w.ctx._lbTrialTagGuess(Object.assign({ route: 'web', kind: '体験' }, o), title == null ? null : title); };
  ok('G1 ★カウンセリングは新しい行にも counseling（12/26 裁定）', g({ kind: 'カウンセリング' }) === 'counseling');
  ok('G2 招待（route invite・channel referral）→ invite', g({ route: 'invite' }) === 'invite' && g({ route: 'sweep', channel: 'referral' }) === 'invite');
  ok('G3 HPB → hpb・Web（tr_ の紹介 URL の LP も）→ lp・枠を作る・手入力 → other', g({ route: 'sweep', channel: 'hpb' }) === 'hpb' && g({ route: 'web', source: 'tr_suzuki' }) === 'lp' && g({ route: 'admin' }) === 'other' && g({ route: 'sweep', channel: 'calendar' }) === 'other');
  ok('G4 遡った行で今の題が招待 → invite／通常 → not_trial／体験 → 他の規則', g({ route: 'sweep', backfill_run: 'BF1' }, '招待_見本_甲野様') === 'invite' && g({ route: 'sweep', backfill_run: 'BF1' }, '通常_見本_甲野様') === 'not_trial' && g({ route: 'sweep', backfill_run: 'BF1', channel: 'lp' }, '[RESERVED] 体験_見本_甲野様') === 'lp');
  ok('G5 遡っていない行は題を見ない', g({ route: 'sweep', channel: 'calendar' }, '通常_見本_甲野様') === 'other');
  //   作る処理の配線：枠を作る・招待・遡りのカウンセリング
  const w = mkw(); w.ctx._lbResvMode = () => 'ledger'; w.on('LB_TRIAL_BACKFILL_ON'); w.props.set('LB_TRIAL_BF_UNTIL', '2026-12-20T10:00:00+09:00');
  const c = w.cals.B1._make('カウンセリング_見本_乙川様', jst(2026, 11, 5, 10, 0), jst(2026, 11, 5, 11, 0), '');
  w.ctx.lbTrialBackfillStart(false, '2026-11'); for (let i = 0; i < 10; i++) if (w.ctx.lbTrialBackfillTick(w.now) === 'done') break;
  ok('G6 ★遡ったカウンセリングは counseling（auto）・scope=excluded', row(w, c._id).tag === 'counseling' && row(w, c._id).tag_by === 'auto' && row(w, c._id).scope === 'excluded');
}
{
  //   lbTrialTagAutoDry／Write（引数なし）
  const mk = () => {
    const w = mkw(); const B = w.cals.B1;
    const E = { inv: B._make('招待_見本_甲野様', jst(2026, 11, 2, 10, 0), jst(2026, 11, 2, 11, 0), ''), ok: B._make('[RESERVED] 体験_見本_乙川様', jst(2026, 11, 3, 10, 0), jst(2026, 11, 3, 11, 30), '') };
    seed(w, { trial_id: E.inv._id, start_at: E.inv._s, route: 'sweep', backfill_run: 'BF1', bf_state: 'owner' });
    seed(w, { trial_id: E.ok._id, start_at: E.ok._s, route: 'sweep', backfill_run: 'BF1', bf_state: 'owner', channel: 'lp' });
    seed(w, { trial_id: 'EVOWN', start_at: jst(2026, 11, 4, 10, 0) });
    w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), 'EVOWN', 'counseling', 'owner');
    seed(w, { trial_id: 'EVLEG', start_at: jst(2026, 11, 5, 10, 0) }); legacyExcluded(w, 'EVLEG');
    seed(w, { trial_id: 'EVOLD', start_at: jst(2026, 11, 6, 10, 0) });
    const t = w.ctx._lbTrialLogT(); w.ctx._lbTrialRowPut(t, { trial_id: 'EVOLD', tag: '', tag_by: '', [w.ctx.LB_TRIAL_TAG.TOKEN]: 1 });   // 推定のタグの無い古い行（反映の前に作られた行）
    return { w, E };
  };
  const { w, E } = mk();
  const b0 = JSON.stringify(w.log());
  const dry = w.ctx.lbTrialTagAutoDry();
  ok('G7 数えるだけ（引数なし）は書かない', JSON.stringify(w.log()) === b0 && /数えるだけ/.test(dry), dry);
  const line = w.ctx.lbTrialTagAutoWrite();
  ok('G8 ★遡った行の今の題が招待 → invite（auto）・古い行に推定 lp', row(w, E.inv._id).tag === 'invite' && row(w, E.inv._id).scope === 'excluded' && row(w, 'EVOLD').tag === 'lp' && row(w, E.ok._id).tag === 'lp', line);
  ok('G9 ★オーナーが選んだ行は変えない', row(w, 'EVOWN').tag === 'counseling' && row(w, 'EVOWN').tag_by === 'owner');
  ok('G10 ★#177 でオーナーが［対象外］を押した行は推測しない（タグ未選択のまま・scope=excluded）', row(w, 'EVLEG').tag === '' && row(w, 'EVLEG').scope === 'excluded' && /タグ未選択（オーナーが対象外を押した行） 1/.test(line), line);
  const revs = w.log().map((r) => r.rev).join(',');
  w.ctx.lbTrialTagAutoWrite();
  ok('G11 何度走らせても同じ（rev が同じ）', w.log().map((r) => r.rev).join(',') === revs);
  ok('G12 #177 の名前（lbTrialScopeAutoDry）も引数なしで数えるだけ', (() => { const x = mk().w, b = JSON.stringify(x.log()), m = x.ctx.lbTrialScopeAutoDry(); return JSON.stringify(x.log()) === b && /数えるだけ/.test(m); })());
  const bad = LB.replace("    if (String(r.tag_by || '') === 'owner') { s.owner++; continue; }\n", '').replace("        if (!row || String(row.tag_by || '') === 'owner') { s.owner++; continue; }   // ★読み直して、オーナーが先に選んでいたら触らない\n", '        if (!row) continue;\n');
  const x = mk().w; x.run(bad.match(/\nfunction _lbTrialTagAuto\([^)]*\) \{[\s\S]*?\n\}/)[0]); x.ctx.lbTrialTagAutoWrite();
  ok('G13 壊す：オーナーの手の守りを外すとオーナーが選んだ行を自動で変える（落ちる）', bad !== LB && row(x, 'EVOWN').tag !== 'counseling');
  const bad2 = LB.replace("    if (!r.tag && String(r.scope_by || '') === 'owner' && _lbTrialExcluded(r)) { s.untagged++; continue; }", '');
  const y = mk().w; y.run(bad2.match(/\nfunction _lbTrialTagAuto\([^)]*\) \{[\s\S]*?\n\}/)[0]); y.ctx.lbTrialTagAutoWrite();
  ok('G14 壊す：タグ未選択の守りを外すと #177 の対象外を推測で戻す（落ちる）', bad2 !== LB && row(y, 'EVLEG').tag === 'lp');
}

console.log('=== O 画面の裏（オーナーだけ・一覧・守り） ===');
{
  const w = mkw();
  seed(w, { trial_id: 'EV1', start_at: NOW - 3 * DAY, attended: 'yes' });
  seed(w, { trial_id: 'EV2', start_at: NOW - 2 * DAY });
  ok('O1 ★トレーナーはタグを選べない（FORBIDDEN）', w.ctx.trialTagSave(TR.A, { trialId: 'EV1', tag: 'referral' }).code === 'FORBIDDEN' && row(w, 'EV1').tag === 'lp');
  const r = w.ctx.trialTagSave(TR.O, { trialId: 'EV1', tag: 'referral' });
  ok('O2 オーナーが選ぶ → tag_by=owner・scope=excluded・結果の欄はそのまま・一覧に残る（報酬なしでも結果を入れられる）', r.success && r.excluded === true && r.hidden === false && row(w, 'EV1').attended === 'yes' && w.ctx.trialResultList(TR.O).items.some((x) => x.trialId === 'EV1' && x.tag === 'referral'));
  ok('O3 値は7つの鍵だけ・古い rev は OUTCOME_CHANGED', w.ctx.trialTagSave(TR.O, { trialId: 'EV1', tag: 'excluded' }).code === 'BAD_REQUEST' && w.ctx.trialTagSave(TR.O, { trialId: 'EV1', tag: 'lp', rev: 1 }).code === 'OUTCOME_CHANGED');
  const lo = w.ctx.trialResultList(TR.O), la = w.ctx.trialResultList(TR.A);
  ok('O4 オーナーの一覧に7つのタグの一覧（報酬の有無つき）・トレーナーには出さない', lo.tags.length === 7 && lo.tags.filter((x) => x.reward).map((x) => x.key).join(',') === 'lp,hpb,other' && la.tags === undefined && la.owner === undefined);
  const h = w.ctx.trialTagSave(TR.O, { trialId: 'EV2', tag: 'not_trial' });
  ok('O5 ★体験ではない → 一覧から消え、オーナーには対象外として別に返す', h.hidden === true && !w.ctx.trialResultList(TR.O).items.some((x) => x.trialId === 'EV2') && w.ctx.trialResultList(TR.O).excluded.some((x) => x.trialId === 'EV2' && x.tag === 'not_trial'));
  ok('O6 #177 の［対象外］の口は USE_TAG で断る', w.ctx.trialScopeSave(TR.O, { trialId: 'EV1', scope: 'excluded' }).code === 'USE_TAG');
  seed(w, { trial_id: 'EVL', start_at: NOW - DAY }); legacyExcluded(w, 'EVL');
  ok('O7 タグ未選択（#177 の対象外）は対象外の一覧の先頭', w.ctx.trialResultList(TR.O).excluded[0].trialId === 'EVL' && w.ctx.trialResultList(TR.O).excluded[0].tag === '');
}
{
  //   守り：体験ではない・タグ未選択は結果の入力・入会の自動・知らせ・30日・遅れ・リマインドから外す／報酬なしのタグ（招待）はお客様のリマインドも結果の知らせも今まで通り
  const mk = (code) => {
    const w = mkw({ members: [{ line: '', cid: 'C301', phone: '09000000021' }, { line: '', cid: 'C302', phone: '09000000022' }] });
    if (code) w.run(code);
    seed(w, { trial_id: 'EVN', start_at: NOW - 2 * DAY, attended: 'yes', outcome: '', phone: '090-0000-0021' }); w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), 'EVN', 'not_trial', 'owner');
    seed(w, { trial_id: 'EVI', start_at: NOW - 2 * DAY, attended: 'yes', outcome: '', phone: '090-0000-0022' }); w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), 'EVI', 'invite', 'owner');
    seed(w, { trial_id: 'EVR1', route: 'invite', start_at: jst(2026, 12, 27, 14, 0), line_user_id: 'U0000000000000000000000000000r001' });   // 招待（推定 invite＝報酬なし）
    seed(w, { trial_id: 'EVR2', route: 'invite', start_at: jst(2026, 12, 27, 15, 0), line_user_id: 'U0000000000000000000000000000r002' }); w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), 'EVR2', 'not_trial', 'owner');
    seed(w, { trial_id: 'EVW', start_at: NOW - 2 * DAY }); legacyExcluded(w, 'EVW');
    w.ctx.lbTrialDaily(w.now);
    const rem = w.ctx.lbTrialRemindTomorrow(w.now);
    w.ctx.lbTrialNoticeStage(w.now);
    return { w, rem };
  };
  const { w, rem } = mk();
  ok('O8 ★体験ではないは入会の自動でも結果を変えない・報酬なしのタグ（招待）は入会の自動が当たる', !row(w, 'EVN').outcome && row(w, 'EVI').outcome === 'joined');
  ok('O9 ★体験ではない・タグ未選択は結果の入力を SCOPE_EXCLUDED で断る・招待は入れられる', w.ctx.trialResultSave(TR.A, { trialId: 'EVN', attended: 'no' }).code === 'SCOPE_EXCLUDED' && w.ctx.trialResultSave(TR.O, { trialId: 'EVW', attended: 'no' }).code === 'SCOPE_EXCLUDED' && w.ctx.trialResultSave(TR.A, { trialId: 'EVI', attended: 'yes', outcome: 'declined', reasons: 'price' }).success);
  ok('O10 ★前日のリマインドは招待（報酬なし）にも体験ではないにも送る（お客様への知らせはタグに依らない）', rem.sent === 2 && w.fetches.some((f) => f.to === 'U0000000000000000000000000000r001') && w.fetches.some((f) => f.to === 'U0000000000000000000000000000r002'));
  ok('O11 結果の知らせは体験ではない・タグ未選択に作らない', !w.notices().some((n) => n.trial_id === 'EVN' || n.trial_id === 'EVW'));
  const bad = LB.replace("function _lbTrialHidden(r) { return !!r && (String(r.tag || '') === 'not_trial' || (!r.tag && _lbTrialExcluded(r))); }", 'function _lbTrialHidden(r) { return _lbTrialExcluded(r); }');
  const b = mk(bad.match(/\nfunction _lbTrialHidden\([^)]*\) \{[\s\S]*?\n\}/)[0]);
  ok('O12 壊す：一覧から外す判定を scope に戻すと、報酬なし（招待）の行が入会の自動から外れる（落ちる）', bad !== LB && !row(b.w, 'EVI').outcome);
}
{
  //   鍵のそろえ直し（設計121）はタグも写す
  const w = mkw();
  seed(w, { trial_id: 'OLD', start_at: NOW + 2 * DAY, route: 'invite' }); w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), 'OLD', 'other', 'owner');
  const r = w.ctx._lbTrialRekey({ hold_b1_id: 'NEW', trial_id: 'OLD', start_at: NOW + 2 * DAY }, NOW, 'ledger', w.ctx._lbTrialLogT());
  ok('O13 ★鍵をそろえた新しい行にオーナーのタグを写す（推定で上書きしない）', r !== 'fail' && row(w, 'NEW') && row(w, 'NEW').tag === 'other' && row(w, 'NEW').tag_by === 'owner' && row(w, 'NEW').scope === '');
}

console.log('=== S 結果とタグを1回で保存（12-27・手引き B20・I-TRU53） ===');
{
  const mk = () => { const w = mkw(); seed(w, { trial_id: 'E1', start_at: NOW - 2 * DAY }); seed(w, { trial_id: 'E2', start_at: NOW - 2 * DAY, attended: 'yes', outcome: 'joined' }); return w; };
  const w = mk();
  const r0 = row(w, 'E1').rev;
  const r = w.ctx.trialResultSave(TR.O, { trialId: 'E1', attended: 'no', tag: 'referral', rev: r0 });
  ok('S1 ★オーナー：結果とタグを1回で（attended=no・tag=referral・tag_by=owner・scope=excluded・tagSaved）', r.success && r.tagSaved === true && row(w, 'E1').attended === 'no' && row(w, 'E1').tag === 'referral' && row(w, 'E1').tag_by === 'owner' && row(w, 'E1').scope === 'excluded' && r.rev === row(w, 'E1').rev, JSON.stringify(r));
  const u = w.ctx.trialResultUndo(TR.O, { trialId: 'E1', rev: r.rev });
  ok('S2 ★元に戻すで結果もタグも前へ（attended 空・tag lp・auto）', u.success && !row(w, 'E1').attended && row(w, 'E1').tag === 'lp' && row(w, 'E1').tag_by === 'auto' && row(w, 'E1').scope === '');
  const b = JSON.stringify(row(w, 'E1'));
  ok('S3 ★トレーナーが tag を送ると FORBIDDEN・何も書かない', w.ctx.trialResultSave(TR.A, { trialId: 'E1', attended: 'no', tag: 'referral' }).code === 'FORBIDDEN' && JSON.stringify(row(w, 'E1')) === b);
  ok('S4 古い rev ならタグも書かない（OUTCOME_CHANGED）', w.ctx.trialResultSave(TR.O, { trialId: 'E1', attended: 'no', tag: 'referral', rev: 1 }).code === 'OUTCOME_CHANGED' && JSON.stringify(row(w, 'E1')) === b);
  const n = w.ctx.trialResultSave(TR.O, { trialId: 'E2', attended: 'no', tag: 'not_trial' });
  ok('S5 ★体験ではない：結果は書かずタグだけ（来た・入会のまま）・hidden・元に戻せる', n.success && n.tagSaved && n.hidden === true && n.undoable === true && row(w, 'E2').attended === 'yes' && row(w, 'E2').outcome === 'joined' && row(w, 'E2').tag === 'not_trial');
  ok('S6 元に戻すとタグが前に戻り一覧に戻る', w.ctx.trialResultUndo(TR.O, { trialId: 'E2', rev: n.rev }).success && row(w, 'E2').tag === 'lp' && w.ctx.trialResultList(TR.O).excluded.every((x) => x.trialId !== 'E2'));
  const t = w.ctx.trialResultSave(TR.O, { trialId: 'E1', tag: 'hpb' });
  ok('S7 結果なし（attended 空）でタグだけも1回で', t.success && t.tagSaved && row(w, 'E1').tag === 'hpb' && !row(w, 'E1').attended);
  seed(w, { trial_id: 'E3', start_at: NOW - 2 * DAY }); legacyExcluded(w, 'E3');
  ok('S8 タグ未選択の対象外でも、オーナーが報酬ありのタグと一緒なら結果を入れられる・タグなしなら今まで通り断る', w.ctx.trialResultSave(TR.A, { trialId: 'E3', attended: 'no' }).code === 'SCOPE_EXCLUDED' && w.ctx.trialResultSave(TR.O, { trialId: 'E3', attended: 'no', tag: 'other' }).success && row(w, 'E3').attended === 'no' && row(w, 'E3').tag === 'other');
  ok('S9 タグの値は7つの鍵だけ', w.ctx.trialResultSave(TR.O, { trialId: 'E1', attended: 'no', tag: 'excluded' }).code === 'BAD_REQUEST');
  const bad = LB.replace("  if (tag && !_lbIsOwnerRole(trainer)) return { success: false, code: 'FORBIDDEN' };\n", '');
  const x = mk(); x.run(bad.match(/\nfunction trialResultSave\([^)]*\) \{[\s\S]*?\n\}/)[0]);
  ok('S10 壊す：オーナーだけの判定を外すとトレーナーがタグを書ける（落ちる）', bad !== LB && x.ctx.trialResultSave(TR.A, { trialId: 'E1', attended: 'no', tag: 'referral' }).success && row(x, 'E1').tag === 'referral');
  const bad2 = LB.replace("    if (prev.hasOwnProperty('tag')) f[LB_TRIAL_TAG.TOKEN] = 1;   // 設計120（12-27）：結果と一緒に変えたタグも前の値へ（印つきで写す）\n", '');
  const y = mk(); y.run(bad2.match(/\nfunction trialResultUndo\([^)]*\) \{[\s\S]*?\n\}/)[0]);
  const ry = y.ctx.trialResultSave(TR.O, { trialId: 'E1', attended: 'no', tag: 'referral' }); y.ctx.trialResultUndo(TR.O, { trialId: 'E1', rev: ry.rev });
  ok('S11 壊す：元に戻すの印を外すとタグが戻らない（落ちる）', bad2 !== LB && row(y, 'E1').tag === 'referral');
  //   関門② 重大1：結果とタグは1回の書き込み（rev は1つだけ進む・途中で落ちてもタグだけが残らない）
  const z = mk(), z0 = Number(row(z, 'E1').rev); let puts = 0; const orig = z.ctx._lbTrialRowPut;
  z.ctx._lbTrialRowPut = function (t, f) { if (f.trial_id === 'E1') puts++; return orig(t, f); };
  const rz = z.ctx.trialResultSave(TR.O, { trialId: 'E1', attended: 'no', tag: 'invite' });
  ok('S12 ★結果とタグで書き込みは1回・rev は1つだけ進む・scope と channel もタグから同じ書き込みで', rz.success && puts === 1 && Number(row(z, 'E1').rev) === z0 + 1 && rz.rev === z0 + 1 && row(z, 'E1').attended === 'no' && row(z, 'E1').tag === 'invite' && row(z, 'E1').scope === 'excluded' && row(z, 'E1').scope_by === 'tag', 'puts=' + puts);
  const q = mk(); let n2 = 0; const o2 = q.ctx._lbTrialRowPut;
  q.ctx._lbTrialRowPut = function (t, f) { if (f.trial_id === 'E1' && f.attended) { n2++; return null; } return o2(t, f); };
  q.ctx.trialResultSave(TR.O, { trialId: 'E1', attended: 'no', tag: 'referral' });
  ok('S13 ★結果の書き込みが落ちたらタグも残らない（半分だけにならない）', n2 === 1 && row(q, 'E1').tag === 'lp' && !row(q, 'E1').attended);
  //   関門② 2周目 高：書けない行なら BUSY・予定を消さない・D1 を取り消さない・元に戻すの控えを作らない（結果だけ・結果とタグの両方）
  for (const [nm, extra] of [['結果だけ', {}], ['結果とタグ', { tag: 'referral' }]]) {
    const v = mk(); const before = JSON.stringify(row(v, 'E1'));
    const del = [], rel = [], cache = [];
    v.ctx._lbTrialRowPutOk = () => false;   // 書けない行（守りが断る）の身代わり
    v.ctx._lbTrialMonthState = () => ({ state: 'OPEN' }); v.ctx._lbResvGate = () => ({ mode: 'd1' }); v.ctx._lbS3ReleaseApply = () => true;   // 来なかったの予定を消す・D1 を取り消す道を開けておく
    v.ctx._lbTrialEv = () => ({ getId: () => 'E1', deleteEvent: () => del.push(1) });
    v.ctx._lbS3ReleaseConfirm = () => { rel.push(1); return { ok: true, res: {} }; };
    const c0 = v.ctx.CacheService.getScriptCache(), put0 = c0.put; c0.put = function (k, val, t) { cache.push(k); return put0 ? put0.call(c0, k, val, t) : undefined; };
    v.ctx.CacheService.getScriptCache = () => c0;
    const rv = v.ctx.trialResultSave(TR.O, Object.assign({ trialId: 'E1', attended: 'no' }, extra));
    ok('S16 ★書けないときは BUSY・行も変えない・予定を消さない・D1 を取り消さない・控えを作らない（' + nm + '）', rv.code === 'BUSY' && !rv.success && JSON.stringify(row(v, 'E1')) === before && del.length === 0 && rel.length === 0 && cache.length === 0, JSON.stringify({ rv, del: del.length, rel: rel.length, cache: cache.length }));
  }
  {
    const v = mk(); let cache = 0;
    const c0 = v.ctx.CacheService.getScriptCache(), put0 = c0.put; c0.put = function (k, val, t) { cache++; return put0 ? put0.call(c0, k, val, t) : undefined; };
    v.ctx.CacheService.getScriptCache = () => c0;
    v.ctx._lbTrialRowPut = () => null;   // 確かめを抜けた後に書けなかった（守りの2つ目）
    const rv = v.ctx.trialResultSave(TR.O, { trialId: 'E1', attended: 'no', tag: 'referral' });
    ok('S17 書き込みが null なら success・tagSaved を返さず控えも作らない', rv.code === 'BUSY' && !rv.tagSaved && cache === 0, JSON.stringify(rv));
  }
  //   関門② 高2：対象外（タグ未選択）の行に結果を入れられるのは報酬ありのタグと一緒のときだけ
  const h = mk(); seed(h, { trial_id: 'E4', start_at: NOW - 2 * DAY }); legacyExcluded(h, 'E4'); const hb = JSON.stringify(row(h, 'E4'));
  ok('S14 ★報酬なしのタグ（referral・invite・counseling）と結果の組は SCOPE_EXCLUDED・何も書かない', ['referral', 'invite', 'counseling'].every((g) => h.ctx.trialResultSave(TR.O, { trialId: 'E4', attended: 'no', tag: g }).code === 'SCOPE_EXCLUDED') && JSON.stringify(row(h, 'E4')) === hb);
  const hn = h.ctx.trialResultSave(TR.O, { trialId: 'E4', attended: 'yes', outcome: 'joined', tag: 'not_trial' });
  ok('S15 体験ではない＋結果はタグだけ（結果は書かない）・タグだけ（referral）なら選び直せる', hn.success && row(h, 'E4').tag === 'not_trial' && !row(h, 'E4').attended && h.ctx.trialResultSave(TR.O, { trialId: 'E4', tag: 'referral' }).success && row(h, 'E4').tag === 'referral' && !row(h, 'E4').attended);
}

console.log('=== C お客様への知らせはタグに依らない（I-TRU51） ===');
{
  //   前日のリマインド：体験ではない・報酬なし（紹介）・タグ未選択（#177 の対象外）でも、取り消しでなければ送る。取り消しは送らない
  const mk = (code) => {
    const w = mkw(); if (code) w.run(code);
    const s1 = jst(2026, 12, 27, 14, 0);
    const ids = { N: 'U0000000000000000000000000000k001', R: 'U0000000000000000000000000000k002', L: 'U0000000000000000000000000000k003', X: 'U0000000000000000000000000000k004' };
    seed(w, { trial_id: 'CN', route: 'invite', start_at: s1, line_user_id: ids.N }); w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), 'CN', 'not_trial', 'owner');
    seed(w, { trial_id: 'CR', route: 'invite', start_at: s1, line_user_id: ids.R }); w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), 'CR', 'referral', 'owner');
    seed(w, { trial_id: 'CL', route: 'invite', start_at: s1, line_user_id: ids.L }); legacyExcluded(w, 'CL');
    seed(w, { trial_id: 'CX', route: 'invite', start_at: s1, line_user_id: ids.X, attended: 'cancelled' });
    const r = w.ctx.lbTrialRemindTomorrow(w.now);
    return { w, r, ids };
  };
  const a = mk();
  ok('C1 ★体験ではない・報酬なし・タグ未選択のどれにも前日のリマインドを送る・取り消しには送らない', a.r.sent === 3 && [a.ids.N, a.ids.R, a.ids.L].every((u) => a.w.fetches.some((f) => f.to === u)) && !a.w.fetches.some((f) => f.to === a.ids.X), JSON.stringify(a.r));
  const bad = LB.replace("    if (String(r.route) !== 'invite' || !r.line_user_id || r.attended) continue;", "    if (String(r.route) !== 'invite' || !r.line_user_id || r.attended || _lbTrialHidden(r)) continue;");
  ok('C2 壊す：タグで止める形に戻すと体験ではない・タグ未選択に届かない（落ちる）', bad !== LB && mk(bad.match(/\nfunction lbTrialRemindTomorrow\([^)]*\) \{[\s\S]*?\n\}/)[0]).r.sent === 1);
  //   確定の知らせ：送れなかった確定を、体験ではないにした後に見回りが送り直す
  const { makeInvite, USER, NAME } = await import('./_trial-harness.mjs');
  const mkc = (code) => {
    const w = world(); if (code) w.run(code);
    const { inv } = makeInvite(w);
    w.pushCode = (to) => (to === USER ? 500 : 200);
    w.ctx.trialInviteConfirm(USER, { inv, ...NAME });
    const id = w.log()[0].trial_id;
    w.ctx._lbTrialTagPut(w.ctx._lbTrialLogT(), id, 'not_trial', 'owner');
    w.pushCode = () => 200;
    w.ctx.lbTrialSweepTick(w.now);
    return { w, sent: w.fetches.filter((f) => f.to === USER).length };
  };
  const c = mkc();
  ok('C3 ★確定の知らせは体験ではないにした後でも送り直す（お客様に届く）', c.sent === 2 && c.w.notices().some((n) => n.kind === 'c_cust' && n.status === 'sent'), String(c.sent));
  const SRCS = ['_lbTrialSendConfirm', 'lbTrialConfirmRetry', 'lbTrialRemindTomorrow'].map((n) => (LB.match(new RegExp('\\nfunction ' + n + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')) || [''])[0]);
  ok('C4 お客様に送る3つの関数はタグ・scope・_lbTrialHidden・_lbTrialExcluded を見ない', SRCS.every((x) => x.length > 50 && !/_lbTrialHidden|_lbTrialExcluded|\.scope\b|\.tag\b/.test(x)));
}

console.log('=== D D1 ===');
{
  const S = setup(); const { env, d } = S; env.SHARED_SECRET = 'test-secret-0000';
  ok('D1 ★migration で作った表は trialSchemaOk に合う（tag・channel の CHECK）', (await trialSchemaOk(env)).ok === true && /CHECK\s*\(\s*tag IN/.test(d.prepare("SELECT sql FROM sqlite_master WHERE name='trial_log'").get().sql));
  ok('D2 ★本物の SQLite で tag・channel に許さない値は入らない', ['tag', 'channel'].every((c) => { try { d.exec(`INSERT INTO trial_log (trial_id, route, start_at, rev, received_at, ${c}) VALUES ('Z${c}', 'web', 1, 1, 1, 'x')`); return false; } catch (e) { return /CHECK/.test(e.message); } }));
  ok('D3 D1 へ送る列に tag・channel（tag_by・tag_at は送らない）', TRIAL_D1_COLS.includes('tag') && TRIAL_D1_COLS.includes('channel') && !TRIAL_D1_COLS.includes('tag_by'));
  const base = { trial_id: 'EV9', route: 'web', basis: 'none', kind: '体験', start_at: 1, end_at: 2, trainer_id: 't1', referrer_id: '', source: '', medium: '', campaign: '', attended: '', outcome: '', decline_reason: '', outcome_by: '', prev_outcome: '', customer_id: '', link_state: '',
    result_at: null, nudged_at: null, nudged2_at: null, recheck_on: '', recheck_nudged_at: null, recheck_nudged_for: '', rev: 1, person_key: 'P1', repair: '', created_at: 1 };
  const post = async (rows) => (await worker.fetch(new Request('https://w.example/trial/rows', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': 'test-secret-0000' }, body: JSON.stringify({ rows }) }), env, { waitUntil() {} })).status;
  //   2026-12-27：移り変わりを閉じた（I-TRU52）。本番の GAS（a3c7bce）は _lbTrialD1Row が D1_COLS の全部の欄を作る＝古い形は来ない
  ok('D4 ★閉じた後は tag・channel の無い行（#177 の GAS の形）も scope も無い行（その前）も 400・書かない', (await post([Object.assign({}, base, { scope: 'excluded' })])) === 400 && (await post([Object.assign({}, base, { trial_id: 'EV8' })])) === 400 && !d.prepare("SELECT 1 FROM trial_log WHERE trial_id IN ('EV9','EV8')").get());
  ok('D4b GAS が作る行（_lbTrialD1Row）は D1_COLS の全部の欄を持つ＝閉じても受ける', (() => { const w = mkw(); seed(w, { trial_id: 'EVG', start_at: NOW - DAY }); const r = w.ctx._lbTrialD1Row(row(w, 'EVG')); return Object.keys(r).sort().join(',') === [...TRIAL_D1_COLS].sort().join(','); })());
  ok('D5 tag・channel の付いた行を受ける・許さない値と余分な欄は断る', (await post([Object.assign({}, base, { rev: 2, scope: '', tag: 'lp', channel: 'lp' })])) === 200 && d.prepare("SELECT tag FROM trial_log WHERE trial_id='EV9'").get().tag === 'lp'
    && (await post([Object.assign({}, base, { rev: 3, scope: '', tag: 'x', channel: 'lp' })])) === 400 && (await post([Object.assign({}, base, { rev: 3, scope: '', tag: 'lp', channel: 'lp', tag_by: 'owner' })])) === 400);
  const s0 = jst(2026, 12, 5, 10, 0);
  const rs = [{ trial_id: 'a', start_at: s0, attended: 'yes', outcome: 'joined', trainer_id: 'A', referrer_id: '', source: 'x', person_key: 'P1', scope: '', tag: 'lp' },
    { trial_id: 'b', start_at: s0, attended: 'yes', outcome: 'joined', trainer_id: 'A', referrer_id: '', source: 'x', person_key: 'P2', scope: 'excluded', tag: 'invite' },
    { trial_id: 'c', start_at: s0, attended: 'yes', outcome: '', trainer_id: 'A', referrer_id: '', source: 'x', person_key: 'P3', scope: 'excluded', tag: 'not_trial' }];
  const tn = trialNumbers(rs, '2026-12', NOW);
  ok('D6 ★体験タブ：報酬なしは対象外に・体験ではないは別に数え、どちらも体験の数字に入れない', tn.total.trials === 1 && tn.excluded === 1 && tn.notTrial === 1);
}

console.log('=== U 遡った LP の流入元 ===');
{
  const mk = (rows) => {
    const w = mkw();
    const s1 = jst(2026, 10, 3, 13, 0), s2 = jst(2026, 10, 4, 13, 0), s3 = jst(2026, 10, 5, 13, 0);
    seed(w, { trial_id: 'L1', start_at: s1, route: 'sweep', channel: 'lp', source: 'unknown', phone: '090-0000-0031', backfill_run: 'BF1', bf_state: 'owner' });
    seed(w, { trial_id: 'L2', start_at: s2, route: 'sweep', channel: 'lp', source: 'unknown', phone: '090-0000-0032', backfill_run: 'BF1', bf_state: 'owner' });
    seed(w, { trial_id: 'L3', start_at: s3, route: 'sweep', channel: 'lp', source: 'unknown', phone: '090-0000-0033', backfill_run: 'BF1', bf_state: 'owner' });
    seed(w, { trial_id: 'L4', start_at: s1, route: 'sweep', channel: 'lp', source: 'instagram', phone: '090-0000-0031', backfill_run: 'BF1', bf_state: 'owner' });   // もう値がある
    const sheet = [['h']].concat(rows || [
      [new Date(s1), '甲野', 'a@example.invalid', '090-0000-0031', '担当', 'C', '', 'meta', 'paid', 'cr1'],
      [new Date(s2), '乙川', 'b@example.invalid', '09000000032', '担当', 'C', '', 'google', 'cpc', 'g1'],
      [new Date(s2), '乙川', 'b@example.invalid', '09000000032', '担当', 'C', '', 'google', 'cpc', 'g2']]);
    w.ctx.SpreadsheetApp = { openById: () => ({ getSheetByName: (n) => (n === 'reservations' ? { getDataRange: () => ({ getValues: () => sheet }) } : null) }) };
    return w;
  };
  const w = mk(), b0 = JSON.stringify(w.log());
  const dry = w.ctx.lbTrialUtmFillDry();
  ok('U1 数えるだけ（引数なし）は書かない・対象3・入れる1・2行以上1・シートに無い1', JSON.stringify(w.log()) === b0 && /対象 3・入れる 1・シートに無い 1・シートで2行以上 1/.test(dry), dry);
  const line = w.ctx.lbTrialUtmFillWrite();
  ok('U2 ★一意に当たった行だけ utm を入れる（開始の分＋電話）', row(w, 'L1').source === 'meta' && row(w, 'L1').medium === 'paid' && row(w, 'L1').campaign === 'cr1' && row(w, 'L2').source === 'unknown' && row(w, 'L3').source === 'unknown');
  ok('U3 既に値のある行は上書きしない・シートを書かない・結果に氏名と電話を出さない', row(w, 'L4').source === 'instagram' && !/甲野|乙川|090/.test(line) && w.logs.every((l) => !/甲野|乙川|090-0000/.test(l)));
  const bad = LB.replace("    if (hit.length > 1) { s.ambiguous++; continue; }\n", '');
  const x = mk(); x.run(bad.match(/\nfunction _lbTrialUtmFill\([^)]*\) \{[\s\S]*?\n\}/)[0]); x.ctx.lbTrialUtmFillWrite();
  ok('U4 壊す：2行以上の守りを外すと当て推量で入れる（落ちる）', bad !== LB && row(x, 'L2').source === 'google');
}

console.log('=== L 画面 ===');
{
  const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
  const { JSDOM } = require('jsdom');
  const SRC = readFileSync(join(HERE, '../../liff/trial.js'), 'utf8');
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
  const TAGS = [['lp', 'LPの体験', true], ['hpb', 'HPB体験', true], ['other', 'その他の体験', true], ['referral', '紹介の体験', false], ['invite', '招待', false], ['counseling', 'カウンセリング', false], ['not_trial', '体験ではない', false]].map(([key, label, reward]) => ({ key, label, reward }));
  const mk = async (owner) => {
    const dom = new JSDOM('<!doctype html><html><body><div id="box"></div></body></html>', { runScripts: 'outside-only', url: 'https://reservation.example/liff/' });
    const w = dom.window, calls = [];
    w.eval(`var state = { trainerId: 'A' }; var liff = { isApiAvailable: function(){ return false; } };`);
    w.api = (p) => { calls.push(p); if (p.action === 'line_trialResultList') return Promise.resolve(Object.assign({ success: true, items: [{ trialId: 'EV1', name: '甲野 花子', startLabel: '12/7（月）10:00', attended: '', outcome: '', rev: 3, choices: [], tag: 'lp', tagBy: 'auto' }], reasons: [] }, owner ? { owner: true, tags: TAGS, excluded: [{ trialId: 'EV2', name: '乙川', startLabel: '11/2（月）10:00', rev: 5, tag: '' }] } : {}));
      if (p.action === 'line_trialTagSave') return Promise.resolve({ success: true, rev: (p.rev || 0) + 1, tag: p.tag, hidden: p.tag === 'not_trial', excluded: !['lp', 'hpb', 'other'].includes(p.tag) });
      if (p.action === 'line_trialResultSave') return Promise.resolve({ success: true, rev: (p.rev || 0) + 1, tagSaved: !!p.tag, hidden: p.tag === 'not_trial', undoable: true });
      if (p.action === 'line_trialResultUndo') return Promise.resolve({ success: true, rev: (p.rev || 0) + 1 });
      return Promise.resolve({ success: true }); };
    w.alert = () => {};
    w.eval(SRC);
    w.TrialUI.openResults(); await settle();
    return { w, doc: w.document, calls };
  };
  const a = await mk(true);
  const chip = a.doc.querySelector('[data-tri-item="EV1"] [data-tri="tag"]');
  ok('L1 ★オーナーにだけ今のタグの印（LPの体験）', !!chip && chip.textContent === 'LPの体験');
  chip.click();
  const pick = a.doc.querySelector('[data-tri="tag-pick"]');
  ok('L2 押すと下から選択：報酬ありの3つ・報酬なし・数えないの4つの2段・今の値が選ばれた形', !!pick && pick.querySelectorAll('.row')[0].querySelectorAll('button').length === 3 && pick.querySelectorAll('.row')[1].querySelectorAll('button').length === 4 && pick.querySelector('[data-tag="lp"]').className === 'on');
  ok('L3 押す場所は 44px 以上（CSS）', /\.tri-pick button\{min-height:44px/.test(SRC) && /\.tri-tag\{min-height:44px/.test(SRC));
  pick.querySelector('[data-tag="referral"]').click(); await settle();
  ok('L4 ★選んでも送らない（手元で選ぶだけ）・印は変わる・［保存］が押せる', !a.calls.some((c) => c.action === 'line_trialTagSave' || c.action === 'line_trialResultSave') && chip.textContent === '紹介の体験' && a.doc.querySelector('[data-tri-item="EV1"] [data-tri="save"]').disabled === false);
  a.doc.querySelector('[data-tri-item="EV1"] [data-tri="save"]').click(); await settle();
  const sv = a.calls.filter((c) => c.action === 'line_trialResultSave').pop();
  ok('L4b ［保存］の1回で trialResultSave に tag と rev（タグだけ）・報酬なしでもカードは残る', !!sv && sv.tag === 'referral' && sv.rev === 3 && !sv.attended && a.calls.filter((c) => c.action === 'line_trialResultSave').length === 1 && a.doc.querySelector('[data-tri-item="EV1"]').style.display === '');
  chip.click(); a.doc.querySelector('[data-tri="tag-pick"] [data-tag="not_trial"]').click(); await settle();
  ok('L5a 体験ではないを選ぶと結果の欄が隠れる', a.doc.querySelector('[data-tri-item="EV1"] [data-tri="result-body"]').style.display === 'none');
  a.doc.querySelector('[data-tri-item="EV1"] [data-tri="save"]').click(); await settle();
  ok('L5 ★体験ではない → ［保存］でカードが消え5秒の［元に戻す］', a.doc.querySelector('[data-tri-item="EV1"]').style.display === 'none' && /元に戻す/.test(a.doc.getElementById('triUndo').textContent));
  Array.from(a.doc.getElementById('triUndo').querySelectorAll('button')).find((b) => b.textContent === '元に戻す').click(); await settle();
  ok('L6 ［元に戻す］で trialResultUndo を送りカードが戻る・印は前のタグ（紹介の体験）', a.calls.some((c) => c.action === 'line_trialResultUndo') && a.doc.querySelector('[data-tri-item="EV1"]').style.display === '' && chip.textContent === '紹介の体験');
  const ex = a.doc.querySelector('[data-tri-excl="EV2"] [data-tri="tag"]');
  ok('L7 対象外の畳みの行にも印（タグ未選択）', !!ex && ex.textContent === 'タグ未選択');
  ex.click(); a.doc.querySelector('[data-tri="tag-pick"] [data-tag="other"]').click(); await settle();
  ok('L8 対象外の行で報酬ありを選ぶと畳みから消える', !a.doc.querySelector('[data-tri-excl="EV2"]') && a.calls.filter((c) => c.action === 'line_trialTagSave').pop().trialId === 'EV2');
  const b = await mk(false);
  ok('L9 ★トレーナーには印も選択も畳みも出ない', !b.doc.querySelector('[data-tri="tag"]') && !b.doc.querySelector('[data-tri="excluded"]'));
  ok('L10 #177 の［対象外（体験報酬なし）］のボタンは無い', !/対象外（体験報酬なし）'/.test(SRC) && !/line_trialScopeSave/.test(SRC));
}

done('設計120 体験の種別のタグ');
