// 設計120（2026-12-25 オーナー決定）：体験報酬なしの体験を契約率の対象外にする（scope）を入口から通す
//   実行: node worker/test/gas-trial-120x.test.js
//   S GAS：trialScopeSave（オーナーだけ・結果の欄を変えない・元に戻せる）・一覧から外しオーナーには対象外を別に・守り（知らせ・30日・遅れ）・遡りのカウンセリングは自動
//   A 自動の対象外 lbTrialScopeAutoRun（遡った行だけ・今の題が billing の報酬の種別でない＝auto_title・オーナーの手が勝つ・戻すのは自動の印だけ）
//   W Worker：受け口の移り変わり（scope の無い行も受ける・余分は断る）・本物の SQLite の CHECK・trialSchemaOk・契約率（母集団・未入力・記録に無い・食い違いから外す）
//   L 画面（liff/trial.js）：オーナーだけ［対象外（体験報酬なし）］・押すと消えて5秒の［元に戻す］・「対象外 n件」から［対象に戻す］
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
import { contractCounts } from '../src/lib/trainer-rates.js';

const { ok, done } = counter();
const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = jst(2026, 12, 26, 12, 0);

function seed(w, o) {
  const t = w.ctx._lbTrialLogT();
  w.ctx._lbTrialRowPut(t, Object.assign({ route: 'web', kind: '体験', end_at: o.start_at + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'x', medium: '', campaign: '', name: '甲野' }, o));
}
const row = (w, id) => w.log().find((r) => r.trial_id === id);

console.log('=== S 対象外（オーナーだけ） ===');
{
  const w = world({ now: NOW }); w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
  seed(w, { trial_id: 'EV1', start_at: NOW - 3 * DAY, attended: 'yes', outcome: '' });
  seed(w, { trial_id: 'EV2', start_at: NOW - 2 * DAY });
  const r = w.ctx.trialScopeSave(TR.O, { trialId: 'EV1', scope: 'excluded' });
  ok('S1 オーナーが押すと scope=excluded・scope_by=owner・結果の欄はそのまま', r.success && row(w, 'EV1').scope === 'excluded' && row(w, 'EV1').scope_by === 'owner' && row(w, 'EV1').attended === 'yes' && !row(w, 'EV1').outcome);
  ok('S2 ★トレーナーは押せない（FORBIDDEN・変わらない）', w.ctx.trialScopeSave(TR.A, { trialId: 'EV2', scope: 'excluded' }).code === 'FORBIDDEN' && !row(w, 'EV2').scope);
  ok('S3 値は excluded と空だけ', w.ctx.trialScopeSave(TR.O, { trialId: 'EV2', scope: 'cancelled' }).code === 'BAD_REQUEST');
  const lo = w.ctx.trialResultList(TR.O), la = w.ctx.trialResultList(TR.A);
  ok('S4 一覧から消える・オーナーには対象外を別に返す（owner:true）', lo.items.every((x) => x.trialId !== 'EV1') && lo.owner === true && lo.excluded.length === 1 && lo.excluded[0].trialId === 'EV1' && lo.excluded[0].by === 'owner');
  ok('S5 トレーナーの一覧にも出ない・対象外の欄も owner も返さない', la.items.every((x) => x.trialId !== 'EV1') && la.excluded === undefined && la.owner === undefined);
  ok('S6 ホームの件数にも入らない', w.ctx.trialHome(TR.O).results === 1);
  const back = w.ctx.trialScopeSave(TR.O, { trialId: 'EV1', scope: '' });
  ok('S7 ★元に戻すと一覧に戻り、前の結果（来た）のまま', back.success && row(w, 'EV1').scope === '' && w.ctx.trialResultList(TR.O).items.some((x) => x.trialId === 'EV1' && x.attended === 'yes'));
  ok('S8 古い rev で押すと OUTCOME_CHANGED', w.ctx.trialScopeSave(TR.O, { trialId: 'EV1', scope: 'excluded', rev: 1 }).code === 'OUTCOME_CHANGED');
  ok('S9 ★D1 へ送る行に scope が入る（scope_by・scope_at は入らない）', TRIAL_D1_COLS.includes('scope') && !TRIAL_D1_COLS.includes('scope_by') && w.ctx._lbTrialD1Row(row(w, 'EV1')).scope === '');
  ok('S10 cancelled を使わない（予定は消えない・attended は変えない）', w.live('B1').length === 0 && row(w, 'EV1').attended === 'yes');
}
{
  //   守り：対象外の行に知らせ・30日・遅れを当てない
  const mk = (code) => {
    const w = world({ now: NOW }); w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
    if (code) w.run(code);
    seed(w, { trial_id: 'EVX', start_at: NOW - 2 * DAY, scope: 'excluded', scope_by: 'owner' });
    seed(w, { trial_id: 'EVK', start_at: jst(2026, 10, 1, 10, 0), attended: 'yes', outcome: 'considering', scope: 'excluded', scope_by: 'owner' });
    w.ctx.lbTrialNoticeStage(w.now);
    w.ctx._lbTrialExpire30(w.ctx._lbTrialLogT(), w.now);
    return w;
  };
  const w = mk();
  ok('S11 ★対象外の行に結果の知らせを作らない', !w.notices().some((n) => n.trial_id === 'EVX'));
  ok('S12 ★対象外の検討中を30日で自動の見送りにしない', row(w, 'EVK').outcome === 'considering');
  const chk = w.ctx.lbTrialDailyCheck(w.now, (k) => (w.props.has(k) ? w.props.get(k) : null), null, { notices: w.notices(), tickets: [], log: w.log() });
  ok('S13 知らせの遅れ（trial_notice_late）に数えない', !chk.some((x) => x.key === 'trial_notice_late'));
  const bad = LB.replace("if (!r || r.backfill_run || String(r.scope || '') === 'excluded') return false;", 'if (!r || r.backfill_run) return false;').replace("if (!r.trial_id || String(r.attended) === 'cancelled' || r.backfill_run || String(r.scope || '') === 'excluded') continue;", "if (!r.trial_id || String(r.attended) === 'cancelled' || r.backfill_run) continue;");
  const fS = bad.match(/\nfunction lbTrialNoticeStage\([^)]*\) \{[\s\S]*?\n\}/)[0], fT = bad.match(/\nfunction _lbTrialNoticeTarget\([^)]*\) \{[\s\S]*?\n\}/)[0];
  ok('S14 壊す：知らせの守りを外すと対象外の行に知らせを作る', bad !== LB && mk(fS + fT).notices().some((n) => n.trial_id === 'EVX'));
}
{
  //   遡りのカウンセリングは自動で対象外
  const w = world({ now: NOW }); w.ctx._lbResvMode = () => 'ledger';
  w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT'); w.on('LB_TRIAL_BACKFILL_ON'); w.props.set('LB_TRIAL_BF_UNTIL', '2026-12-20T10:00:00+09:00');
  const c = w.cals.B1._make('カウンセリング_見本_乙川様', jst(2026, 11, 5, 10, 0), jst(2026, 11, 5, 11, 0), '');
  const e = w.cals.B1._make('体験_見本_丙田様', jst(2026, 11, 6, 10, 0), jst(2026, 11, 6, 11, 30), '');
  w.ctx.lbTrialBackfillStart(false, '2026-11'); for (let i = 0; i < 10; i++) if (w.ctx.lbTrialBackfillTick(w.now) === 'done') break;
  ok('S15 ★遡ったカウンセリングは scope=excluded・scope_by=auto_kind／体験は対象のまま', row(w, c._id).scope === 'excluded' && row(w, c._id).scope_by === 'auto_kind' && !row(w, e._id).scope);
}

console.log('=== A 自動の対象外（遡った行だけ） ===');
{
  const mk = () => {
    const w = world({ now: NOW }); w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
    const B = w.cals.B1, mkEv = (title, d) => B._make(title, jst(2026, 11, d, 10, 0), jst(2026, 11, d, 11, 30), '');
    const E = { inv: mkEv('招待_見本_甲野様', 2), ok: mkEv('[RESERVED] 体験_見本_乙川様', 3), hpb: mkEv('HPB体験_未定_丙田様', 4), cons: mkEv('[消化] 体験_見本_丁原様', 5), norm: mkEv('通常_見本_戊井様', 6), own: mkEv('招待_見本_己島様', 7), back: mkEv('[RESERVED] 体験_見本_甲野様', 8) };
    const bf = { backfill_run: 'BF1', bf_state: 'owner', route: 'sweep' };
    for (const k of Object.keys(E)) seed(w, Object.assign({ trial_id: E[k]._id, start_at: E[k]._s }, bf));
    seed(w, Object.assign({ trial_id: 'EVGONE', start_at: jst(2026, 11, 9, 10, 0) }, bf));
    seed(w, Object.assign({ trial_id: 'EVCOUN', start_at: jst(2026, 11, 10, 10, 0), kind: 'カウンセリング' }, bf));
    seed(w, { trial_id: E.norm._id + 'X', start_at: E.norm._s });   // 遡っていない行（今の処理が作った）は触らない
    w.ctx.trialScopeSave(TR.O, { trialId: E.own._id, scope: '' });   // オーナーが「対象」と決めた（題は招待でも）
    w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: E.own._id, scope_by: 'owner' });
    w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: E.back._id, scope: 'excluded', scope_by: 'auto_title' });   // 前に自動で外したが、今は体験の題
    return { w, E };
  };
  const { w, E } = mk();
  const before = JSON.stringify(w.log());
  const dry = w.ctx.lbTrialScopeAutoRun(true);
  ok('A1 数えるだけの回は書かない', JSON.stringify(w.log()) === before && /数えるだけ/.test(dry), dry);
  const line = w.ctx.lbTrialScopeAutoRun(false);
  ok('A2 ★今の題が報酬の種別でない（招待・通常）→ auto_title', row(w, E.inv._id).scope === 'excluded' && row(w, E.inv._id).scope_by === 'auto_title' && row(w, E.norm._id).scope === 'excluded');
  ok('A3 体験・HPB体験・[消化] 体験は対象のまま', !row(w, E.ok._id).scope && !row(w, E.hpb._id).scope && !row(w, E.cons._id).scope);
  ok('A4 ★オーナーが決めた行は題が招待でも触らない', !row(w, E.own._id).scope && row(w, E.own._id).scope_by === 'owner');
  ok('A5 自動で外した行は、今の題が体験なら戻す（自動の印だけ）', row(w, E.back._id).scope === '' && row(w, E.back._id).scope_by === '');
  ok('A6 予定が見つからない行は変えず数える・カウンセリングは auto_kind', !row(w, 'EVGONE').scope && /予定が見つからない 1/.test(line) && row(w, 'EVCOUN').scope_by === 'auto_kind', line);
  ok('A7 遡っていない行は触らない', !row(w, E.norm._id + 'X').scope);
  const revs = w.log().map((r) => r.rev).join(',');
  w.ctx.lbTrialScopeAutoRun(false);
  ok('A8 もう一度走らせても変わらない（rev が同じ）', w.log().map((r) => r.rev).join(',') === revs);
  //   ★エディタの「実行」は引数を渡せない・トリガーはイベントを渡す＝厳密に false のときだけ書く
  for (const [nm, fn] of [['引数なし', (c) => c.lbTrialScopeAutoRun()], ['undefined', (c) => c.lbTrialScopeAutoRun(undefined)], ['イベントのオブジェクト', (c) => c.lbTrialScopeAutoRun({ authMode: 'FULL', triggerUid: '1' })], ['0', (c) => c.lbTrialScopeAutoRun(0)], ['lbTrialScopeAutoDry', (c) => c.lbTrialScopeAutoDry()]]) {
    const x = mk().w, b0 = JSON.stringify(x.log()), msg = fn(x.ctx);
    ok('A12 ' + nm + ' では書かない（数えるだけ）', JSON.stringify(x.log()) === b0 && /数えるだけ/.test(msg), msg);
  }
  { const x = mk().w; const msg = x.ctx.lbTrialScopeAutoWrite(); ok('A13 lbTrialScopeAutoWrite は書く', /書いた/.test(msg) && x.log().some((r) => r.scope_by === 'auto_title')); }
  { const bad = LB.replace('  var dry = dryArg !== false;\n', '  var dry = !!dryArg;\n'); const x = mk().w; x.run(bad.match(/\nfunction lbTrialScopeAutoRun\([^)]*\) \{[\s\S]*?\n\}/)[0]); const b0 = JSON.stringify(x.log()); x.ctx.lbTrialScopeAutoRun(); ok('A14 壊す：!!dry に戻すと引数なしで書いてしまう（落ちる）', bad !== LB && JSON.stringify(x.log()) !== b0); }
  ok('A9 結果の文に氏名を出さない', !/甲野|乙川|丙田|丁原|戊井|己島/.test(line) && w.logs.every((l) => !/甲野|乙川|丙田|丁原|戊井|己島/.test(l)));
  const bad = LB.replace("    if (String(r.scope_by || '') === 'owner') { s.owner++; continue; }\n", '');
  const w2 = mk().w; w2.run(bad.match(/\nfunction lbTrialScopeAutoRun\([^)]*\) \{[\s\S]*?\n\}/)[0]);
  const id2 = w2.log().find((r) => r.scope_by === 'owner').trial_id;
  w2.ctx.lbTrialScopeAutoRun(false);
  ok('A10 壊す：オーナーの手を先に見る行を外すと、オーナーが決めた行も自動で外す…が読み直しの守りで止まる（2重）', bad !== LB && !row(w2, id2).scope);
  const bad2 = bad.replace("        if (!row || String(row.scope_by || '') === 'owner') { s.owner++; continue; }   // ★読み直して、オーナーが先に押していたら触らない\n", "        if (!row) continue;\n");
  const w3 = mk().w; w3.run(bad2.match(/\nfunction lbTrialScopeAutoRun\([^)]*\) \{[\s\S]*?\n\}/)[0]);
  const id3 = w3.log().find((r) => r.scope_by === 'owner').trial_id;
  w3.ctx.lbTrialScopeAutoRun(false);
  ok('A11 壊す：両方の守りを外すとオーナーが決めた行を自動で外す（落ちる）', bad2 !== bad && row(w3, id3).scope === 'excluded');
}

console.log('=== W Worker ===');
{
  const S = setup(); const { env, d } = S; env.SHARED_SECRET = 'test-secret-0000';
  ok('W1 ★migration で作った表は trialSchemaOk に合う（scope の CHECK も CREATE 文に入る）', (await trialSchemaOk(env)).ok === true && /CHECK\s*\(\s*scope IN \('', 'excluded'\)\)/.test(d.prepare("SELECT sql FROM sqlite_master WHERE name='trial_log'").get().sql));
  ok('W2 ★本物の SQLite で scope に許さない値は入らない', (() => { try { d.exec("INSERT INTO trial_log (trial_id, route, start_at, rev, received_at, scope) VALUES ('Z', 'web', 1, 1, 1, 'cancelled')"); return false; } catch (e) { return /CHECK/.test(e.message); } })());
  const base = { trial_id: 'EV9', route: 'web', basis: 'none', kind: '体験', start_at: 1, end_at: 2, trainer_id: 't1', referrer_id: '', source: '', medium: '', campaign: '', attended: '', outcome: '', decline_reason: '', outcome_by: '', prev_outcome: '', customer_id: '', link_state: '',
    result_at: null, nudged_at: null, nudged2_at: null, recheck_on: '', recheck_nudged_at: null, recheck_nudged_for: '', rev: 1, person_key: 'P1', repair: '', created_at: 1 };
  const post = async (rows) => { const res = await worker.fetch(new Request('https://w.example/trial/rows', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': 'test-secret-0000' }, body: JSON.stringify({ rows }) }), env, { waitUntil() {} }); return res.status; };
  ok('W3 ★移り変わり：scope の無い行（古い GAS）も受けて scope=""', (await post([base])) === 200 && d.prepare("SELECT scope FROM trial_log WHERE trial_id='EV9'").get().scope === '');
  ok('W4 scope=excluded の行を受ける', (await post([Object.assign({}, base, { rev: 2, scope: 'excluded' })])) === 200 && d.prepare("SELECT scope FROM trial_log WHERE trial_id='EV9'").get().scope === 'excluded');
  ok('W5 scope に許さない値・余分な欄は丸ごと断る', (await post([Object.assign({}, base, { rev: 3, scope: 'x' })])) === 400 && (await post([Object.assign({}, base, { rev: 3, scope: '', phone: '0' })])) === 400);
}
{
  const F = jst(2026, 10, 1, 0, 0), T = jst(2026, 12, 31, 0, 0), s = jst(2026, 11, 1, 10, 0);
  const trials = [
    { trial_id: 'a', trainer_id: 'A', start_at: s, attended: 'yes', outcome: 'joined', route: 'web', kind: '体験', repair: '', scope: '' },
    { trial_id: 'b', trainer_id: 'A', start_at: s, attended: 'yes', outcome: 'joined', route: 'web', kind: '体験', repair: '', scope: 'excluded' },
    { trial_id: 'c', trainer_id: 'A', start_at: s, attended: '', outcome: '', route: 'sweep', kind: '体験', repair: '', scope: 'excluded' },
    { trial_id: 'd', trainer_id: 'A', start_at: s, attended: 'yes', outcome: '', route: 'web', kind: '体験', repair: '', scope: 'excluded' },
  ];
  const bookings = [{ reservation_id: 'R1', trainer_id: 'A', start_at: s, kind: 'trial', book_type: '体験', status: 'cancelled', b1_event_id: 'd', updated_at: 1 }];
  const cal = { rows: [{ key_kind: 'ev', key: 'c', trainer_key: 'A', start_at: s, type: '体験' }], bookingIds: [] };
  const o = contractCounts(bookings, trials, F, T, cal).get('A');
  ok('W6 ★契約率：対象外は来店・入会・未入力に入らず excluded に数える', o.came === 1 && o.joined === 1 && o.unentered === 0 && o.excluded === 3, JSON.stringify(o));
  ok('W7 対象外は「記録に無い体験」「食い違い」にも入らない', o.notInLog === 0 && o.mismatch === 0);
  const src = readFileSync(join(HERE, '../src/lib/trainer-rates.js'), 'utf8');
  const bad = src.replace("    if (isEx(t)) { o.excluded++; continue; }\n", '');
  const m = await import('data:text/javascript,' + encodeURIComponent(bad.replace("import { countable, countType } from './countable.js';", "import { countable, countType } from '" + new URL('../src/lib/countable.js', import.meta.url).href + "';")));
  const o2 = m.contractCounts(bookings, trials, F, T, cal).get('A');
  ok('W8 壊す：母集団の守りを外すと対象外が来店に入る（落ちる）', o2.came > 1);
}

console.log('=== R 関門② の4点 ===');
{
  //   1a 自動の入会：対象外の行は契約と結べても結果を変えない（対象の行は今まで通り）
  const mk = (code) => {
    const w = world({ now: NOW, members: [{ line: '', cid: 'C201', phone: '09000000011' }, { line: '', cid: 'C202', phone: '09000000012' }] });
    w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
    if (code) w.run(code);
    seed(w, { trial_id: 'EVX', start_at: NOW - 3 * DAY, attended: 'yes', outcome: '', phone: '090-0000-0011', scope: 'excluded', scope_by: 'owner' });
    seed(w, { trial_id: 'EVY', start_at: NOW - 3 * DAY, attended: 'yes', outcome: '', phone: '090-0000-0012' });
    w.ctx.lbTrialDaily(w.now);
    return w;
  };
  const w = mk();
  ok('R1 ★対象外の行は自動の入会（auto_contract）で結果を変えない・対象の行は入会になる', !row(w, 'EVX').outcome && row(w, 'EVX').link_state !== 'linked' && row(w, 'EVY').outcome === 'joined' && row(w, 'EVY').outcome_by === 'auto_contract');
  const bad = LB.replace("      if (_lbTrialExcluded(r)) continue;   // ★設計120：対象外（体験報酬なし）の行は自動の入会でも結果を変えない\n", '');
  ok('R2 壊す：その行を外すと対象外の行も入会になる', bad !== LB && row(mk(bad.match(/\nfunction lbTrialDaily\([^)]*\) \{[\s\S]*?\n\}/)[0]), 'EVX').outcome === 'joined');
}
{
  //   1b 結果の入力：対象外の行は SCOPE_EXCLUDED で断る（オーナーも担当も）・対象に戻せば今まで通り
  const mk = (code) => {
    const w = world({ now: NOW }); w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
    if (code) w.run(code);
    seed(w, { trial_id: 'EVX', start_at: NOW - 3 * DAY, scope: 'excluded', scope_by: 'owner' });
    return w;
  };
  const w = mk();
  const ra = w.ctx.trialResultSave(TR.A, { trialId: 'EVX', attended: 'yes', outcome: 'joined' }), ro = w.ctx.trialResultSave(TR.O, { trialId: 'EVX', attended: 'no' });
  ok('R3 ★対象外の行は担当もオーナーも結果を変えられない（SCOPE_EXCLUDED）', ra.code === 'SCOPE_EXCLUDED' && ro.code === 'SCOPE_EXCLUDED' && !row(w, 'EVX').attended);
  w.ctx.trialScopeSave(TR.O, { trialId: 'EVX', scope: '' });
  ok('R4 対象に戻した後は今まで通り入れられる', w.ctx.trialResultSave(TR.A, { trialId: 'EVX', attended: 'yes', outcome: 'joined' }).success && row(w, 'EVX').outcome === 'joined');
  const bad = LB.replace("    if (_lbTrialExcluded(row)) return { success: false, code: 'SCOPE_EXCLUDED' };   // ★設計120：対象外の行の結果は変えない（対象に戻せば今まで通り）\n", '');
  const w2 = mk(bad.match(/\nfunction trialResultSave\([^)]*\) \{[\s\S]*?\n\}/)[0]);
  ok('R5 壊す：その行を外すと対象外の行の結果が変わる', bad !== LB && w2.ctx.trialResultSave(TR.A, { trialId: 'EVX', attended: 'yes', outcome: 'joined' }).success && row(w2, 'EVX').outcome === 'joined');
}
{
  //   2 明細の鍵で引く行も scope を読む：calc-inputs の SQL を本物の SQLite で
  const CALC = readFileSync(join(HERE, '../src/lib/calc-inputs.js'), 'utf8');
  const m = CALC.match(/const TC_KEYS = '([^']+)';[\s\S]*?const q = await env\.DB\.prepare\(`([^`]*)`\)/);
  ok('R6 ★明細の鍵で引く読みが scope を SELECT する', !!m && /\bscope\b/.test(m[1]) && /\$\{TC_KEYS\}/.test(m[2]));
  const S = setup(); const { d } = S;
  d.exec("INSERT INTO trial_log (trial_id, route, start_at, rev, received_at, kind, attended, outcome, trainer_id, scope) VALUES ('K1', 'sweep', 1, 1, 1, '体験', 'yes', 'joined', 'A', 'excluded')");
  const rows = m ? d.prepare(m[2].replace('${TC_KEYS}', m[1]).replace(/\$\{part\.map\(\(\) => '\?'\)\.join\(', '\)\}/, '?')).all('K1') : [];
  const F = jst(2026, 10, 1, 0, 0), T = jst(2026, 12, 31, 0, 0);
  const cc = contractCounts([], rows.map((x) => Object.assign({}, x, { start_at: jst(2026, 11, 1, 10, 0) })), F, T, { rows: [{ key_kind: 'ev', key: 'K1', trainer_key: 'A', start_at: jst(2026, 11, 1, 10, 0), type: '体験' }], bookingIds: [] }).get('A') || {};
  ok('R7 ★明細の鍵で引いた対象外の行は来店・入会に入らない（excluded に数える）', rows.length === 1 && rows[0].scope === 'excluded' && !cc.came && cc.excluded === 1, JSON.stringify({ rows, cc }));
  const badSql = m ? m[1].replace(', scope', '') : '';
  const rows2 = m ? d.prepare(m[2].replace('${TC_KEYS}', badSql).replace(/\$\{part\.map\(\(\) => '\?'\)\.join\(', '\)\}/, '?')).all('K1') : [];
  const cc2 = contractCounts([], rows2.map((x) => Object.assign({}, x, { start_at: jst(2026, 11, 1, 10, 0) })), F, T, { rows: [{ key_kind: 'ev', key: 'K1', trainer_key: 'A', start_at: jst(2026, 11, 1, 10, 0), type: '体験' }], bookingIds: [] }).get('A') || {};
  ok('R8 壊す：scope を読まない形にすると対象外の行が来店に残る', cc2.came === 1);
}
{
  //   3 体験タブ（n_trial）：対象外は体験の数字に入れず excluded の件数だけ
  const { trialNumbers } = await import('../src/lib/trial-numbers.js');
  const s0 = jst(2026, 12, 5, 10, 0);
  const rs = [{ trial_id: 'a', start_at: s0, attended: 'yes', outcome: 'joined', trainer_id: 'A', referrer_id: '', source: 'x', person_key: 'P1', scope: '' },
    { trial_id: 'b', start_at: s0, attended: 'yes', outcome: 'joined', trainer_id: 'A', referrer_id: '', source: 'x', person_key: 'P2', scope: 'excluded' }];
  const tn = trialNumbers(rs, '2026-12', NOW);
  ok('R9 ★体験タブの数字に対象外を入れない・excluded=1', tn.total.trials === 1 && tn.total.joined === 1 && tn.excluded === 1 && tn.total.persons === 1);
  const TRS = readFileSync(join(HERE, '../src/routes/trial.js'), 'utf8');
  ok('R10 n_trial の SQL が scope を読む', /const sel = 'SELECT [^']*\bscope FROM trial_log/.test(TRS));
  const TN = readFileSync(join(HERE, '../src/lib/trial-numbers.js'), 'utf8').replace("    if (String(r.scope || '') === 'excluded') { excluded++; continue; }\n", '');
  const m2 = await import('data:text/javascript,' + encodeURIComponent(TN));
  ok('R11 壊す：外す行を消すと対象外が体験に入る', m2.trialNumbers(rs, '2026-12', NOW).total.trials === 2);
}
{
  //   4 前日のリマインド：対象外の行には送らない
  const mk = (code) => {
    const w = world({ now: NOW }); w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
    if (code) w.run(code);
    const s1 = jst(2026, 12, 27, 14, 0);
    seed(w, { trial_id: 'EVX', route: 'invite', start_at: s1, line_user_id: 'U0000000000000000000000000000x001', scope: 'excluded', scope_by: 'owner' });
    seed(w, { trial_id: 'EVY', route: 'invite', start_at: s1, line_user_id: 'U0000000000000000000000000000y001' });
    const r = w.ctx.lbTrialRemindTomorrow(w.now);
    return { w, r };
  };
  const a = mk();
  ok('R12 ★前日のリマインドは対象外の行に送らない（対象の行には送る）', a.r.sent === 1 && a.w.fetches.every((f) => f.to !== 'U0000000000000000000000000000x001') && a.w.fetches.some((f) => f.to === 'U0000000000000000000000000000y001'));
  const bad = LB.replace("    if (String(r.route) !== 'invite' || !r.line_user_id || r.attended || _lbTrialExcluded(r)) continue;", "    if (String(r.route) !== 'invite' || !r.line_user_id || r.attended) continue;");
  ok('R13 壊す：その条件を外すと対象外の行にも送る', bad !== LB && mk(bad.match(/\nfunction lbTrialRemindTomorrow\([^)]*\) \{[\s\S]*?\n\}/)[0]).r.sent === 2);
}

console.log('=== L 画面 ===');
{
  const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
  const { JSDOM } = require('jsdom');
  const SRC = readFileSync(join(HERE, '../../liff/trial.js'), 'utf8');
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
  const mk = async (owner) => {
    const dom = new JSDOM('<!doctype html><html><body><div id="box"></div></body></html>', { runScripts: 'outside-only', url: 'https://reservation.example/liff/' });
    const w = dom.window, calls = [];
    w.eval(`var state = { trainerId: 'A' }; var liff = { isApiAvailable: function(){ return false; } };`);
    w.api = (p) => { calls.push(p); if (p.action === 'line_trialResultList') return Promise.resolve(Object.assign({ success: true, items: [{ trialId: 'EV1', name: '甲野 花子', startLabel: '12/7（月）10:00', attended: '', outcome: '', rev: 3, choices: [] }], reasons: [] }, owner ? { owner: true, excluded: [{ trialId: 'EV2', name: '乙川', startLabel: '11/2（月）10:00', rev: 5, by: 'auto_title' }] } : {})); return Promise.resolve({ success: true, rev: (p.rev || 0) + 1 }); };
    w.alert = () => {};
    w.eval(SRC);
    w.TrialUI.openResults(); await settle();
    return { w, doc: w.document, calls };
  };
  const a = await mk(true);
  const ex = a.doc.querySelector('[data-tri-item="EV1"] [data-tri="exclude"]');
  ok('L1 オーナーにだけ［対象外（体験報酬なし）］', !!ex && ex.textContent === '対象外（体験報酬なし）');
  ex.click(); await settle();
  const sv = a.calls.find((c) => c.action === 'line_trialScopeSave');
  ok('L2 押すと scope=excluded と rev を送り、カードが消えて［元に戻す］', sv && sv.scope === 'excluded' && sv.rev === 3 && a.doc.querySelector('[data-tri-item="EV1"]').style.display === 'none' && /対象外にしました/.test(a.doc.getElementById('triUndo').textContent));
  Array.from(a.doc.getElementById('triUndo').querySelectorAll('button')).find((b) => b.textContent === '元に戻す').click(); await settle();
  ok('L3 ［元に戻す］で scope="" を送りカードが戻る', a.calls.filter((c) => c.action === 'line_trialScopeSave').pop().scope === '' && a.doc.querySelector('[data-tri-item="EV1"]').style.display === '');
  const box = a.doc.querySelector('[data-tri="excluded"]');
  ok('L4 下に畳んだ「対象外 1件」・［対象に戻す］で scope="" を送る', !!box && /対象外 1件/.test(box.textContent) && (() => { box.querySelector('[data-tri-excl="EV2"] button').click(); return true; })());
  await settle();
  ok('L5 ［対象に戻す］の送る値', a.calls.filter((c) => c.action === 'line_trialScopeSave').pop().trialId === 'EV2' && a.calls.filter((c) => c.action === 'line_trialScopeSave').pop().scope === '');
  const b = await mk(false);
  ok('L6 ★トレーナーには［対象外］も「対象外」の欄も出ない', !b.doc.querySelector('[data-tri="exclude"]') && !b.doc.querySelector('[data-tri="excluded"]'));
}

done('設計120 対象外（体験報酬なし）');
