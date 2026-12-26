// 設計90 段2：結果の入力（trialResultList・Save・Undo）・締めの状態（_lbTrialMonthState）・日次（30日・契約との照合）を入口から通す検査
//   実行: node worker/test/gas-trial-result.test.js
//   I-TRI8（自動で変えるのは2つだけ・前の値を残す）・I-TRI9・I-TRI18（来なかった体験の予定を消すのは OPEN だけ）・I-TRI10（person_key をそろえる）
//   ★値は架空
import { world, counter, jst, H, MIN, DAY, TR } from './_trial-harness.mjs';

const { ok, done } = counter();

function seed(w, o = {}) {
  w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
  const start = o.start || jst(2026, 12, 7, 10, 0);
  const ev = w.cals.B1._make('[RESERVED] 体験_テスト_甲野 花子様', start, start + 90 * MIN, '担当：x');
  const t = w.ctx._lbTrialLogT();
  w.ctx._lbTrialRowPut(t, { trial_id: ev._id, route: o.route || 'web', kind: '体験', start_at: start, end_at: start + 90 * MIN, trainer_id: o.trainer || 'A', referrer_id: '', source: 'instagram', medium: '', campaign: '',
    name: '甲野 花子', phone: o.phone || '090-0000-0001', line_user_id: o.line || '', attended: o.attended || '', outcome: o.outcome || '' });
  return { ev, id: ev._id };
}
const CUR_CLOSE = (m, src = 'close') => ['numbers_closed', m, 1765000000000, 'billing-v1', '', 0, 'close-1', 0, src];

console.log('=== 一覧 ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  const a = seed(w);
  seed(w, { start: jst(2026, 12, 7, 15, 0) });   // まだ先
  seed(w, { trainer: 'B' });
  const l = JSON.parse(JSON.stringify(w.ctx.trialResultList(TR.A)));
  ok('L1 自分が担当で開始を過ぎた未入力だけ', l.success && l.items.length === 1 && l.items[0].trialId === a.id && l.items[0].name === '甲野 花子');
  ok('L2 見送りの理由は7つ（決定0253）', l.reasons.map((x) => x.label).join('／') === '料金／時間・距離／日程／効果に不安／他を検討／家族と相談／その他');
  ok('L3 オーナーは全員の分', w.ctx.trialResultList(TR.O).items.length === 2);
  w.props.delete('LB_TRIAL_RESULT');
  ok('L4 LB_TRIAL_RESULT が off なら NOT_OPEN', w.ctx.trialResultList(TR.A).code === 'NOT_OPEN');
}

console.log('=== 3タップの組み合わせ ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0), closed: CUR_CLOSE('2026-11') });
  const a = seed(w);
  const r1 = w.ctx.trialResultSave(TR.A, { trialId: a.id, attended: 'yes', outcome: 'joined' });
  const x = w.log()[0];
  ok('S1 来た→入会', r1.success && x.attended === 'yes' && x.outcome === 'joined' && x.outcome_by === 'trainer' && Number(x.result_at) === w.now);
  ok('S2 応答の鍵は許可リストだけ', Object.keys(r1).every((k) => ['success', 'code', 'rev', 'undoable', 'recheckOn', 'kept'].includes(k)));
  const b = seed(w);
  w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reason: 'price' });
  ok('S3 来た→見送り→理由', w.log()[1].outcome === 'declined' && w.log()[1].decline_reason === 'price');
  ok('S4 見送りの理由が鍵に無ければ断る', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reason: 'cheap' }).code === 'BAD_REQUEST');
  ok('S5 来なかったに結果は付けない', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'no', outcome: 'joined' }).code === 'BAD_REQUEST');
  ok('S6 担当でないトレーナーは入れられない', w.ctx.trialResultSave(TR.B, { trialId: b.id, attended: 'yes', outcome: 'joined' }).code === 'FORBIDDEN');
  const c = seed(w, { start: jst(2026, 12, 7, 15, 0) });
  ok('S7 開始の前は入れられない', w.ctx.trialResultSave(TR.A, { trialId: c.id, attended: 'yes', outcome: 'joined' }).code === 'NOT_YET');
  ok('S8 古い rev で保存しようとしたら OUTCOME_CHANGED', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'joined', rev: 1 }).code === 'OUTCOME_CHANGED');
}

console.log('=== 見送りの理由を複数・［その他］のときだけひとこと（2026-12-15 オーナー決定・I-TRI22） ===');
{
  const NOTE = '近所に引っ越す予定のため（架空）';
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  const a = seed(w);
  //   JSONP は配列を 'a,b' の文字で送る。並びは REASONS の順に直る
  const r1 = w.ctx.trialResultSave(TR.A, { trialId: a.id, attended: 'yes', outcome: 'declined', reasons: 'other,price', reasonNote: '  ' + NOTE + '　' });
  const x = w.log()[0];
  ok('MR1 ★複数選んで保存→シートに鍵をカンマ区切り（REASONS の順）・ひとことは trial_log の reason_note に', r1.success && x.outcome === 'declined' && x.decline_reason === 'price,other' && x.reason_note === NOTE, JSON.stringify({ r1, d: x.decline_reason, n: x.reason_note }));
  ok('MR2 応答にひとことを出さない', !JSON.stringify(r1).includes(NOTE));
  w.ctx.lbTrialPushRows();
  const sent = w.posts.filter((p) => p.body.rows.length).map((p) => p.body.rows).flat().find((r) => r.trial_id === a.id);
  ok('MR3 ★D1 の写し：decline_reason は許す鍵の並びだけ・reason_note の欄は無い・ひとことの文はどこにも無い', sent && sent.decline_reason === 'price,other' && !('reason_note' in sent) && !JSON.stringify(w.posts).includes(NOTE) && !JSON.stringify(w.posts).includes('近所'), JSON.stringify(sent));
  ok('MR4 Logger にひとことを出さない', !w.logs.some((l) => l.includes('近所')));
  ok('MR4b 一覧の応答にもひとことを出さない', !JSON.stringify(w.ctx.trialResultList(TR.O)).includes('近所'));
  const b = seed(w);
  const before = JSON.stringify(w.log().find((r) => r.trial_id === b.id));
  ok('MR5 ★0個のまま見送りは保存できない', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reasons: '' }).code === 'BAD_REQUEST'
    && w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reasons: ' , ' }).code === 'BAD_REQUEST');
  ok('MR6 ★許さない値が1つでも混じれば断る（他の鍵も書かない）', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reasons: 'price,cheap' }).code === 'BAD_REQUEST'
    && w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reasons: ['price', 'price;drop'] }).code === 'BAD_REQUEST');
  ok('MR7 ★上限（100字）を超えるひとことは断る', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reasons: 'other', reasonNote: 'あ'.repeat(101) }).code === 'NOTE_TOO_LONG');
  ok('MR8 ひとことは［その他］のときだけ（無いのに文が来たら断る）', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reasons: 'price', reasonNote: 'x' }).code === 'BAD_REQUEST');
  ok('MR9 理由は見送りのときだけ', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'joined', reasons: 'price' }).code === 'BAD_REQUEST');
  ok('MR10 断った要求は行を変えない', JSON.stringify(w.log().find((r) => r.trial_id === b.id)) === before);
  ok('MR11 100字ちょうど（絵文字は1字）は通る', w.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'declined', reasons: 'other', reasonNote: '😀' + 'あ'.repeat(99) }).success === true);
  const c = seed(w);
  w.ctx.trialResultSave(TR.A, { trialId: c.id, attended: 'yes', outcome: 'declined', reasons: 'other', reasonNote: ' 　 ' });
  ok('MR12 空白だけのひとことは空', w.log().find((r) => r.trial_id === c.id).reason_note === '');
  const d = seed(w);
  w.ctx.trialResultSave(TR.A, { trialId: d.id, attended: 'yes', outcome: 'declined', reasons: 'other', reasonNote: '=HYPERLINK("x")' });
  ok('MR13 式にならない（先頭に \' を付けて書く）', w.log().find((r) => r.trial_id === d.id).reason_note === "'=HYPERLINK(\"x\")");
  const e = seed(w);
  w.ctx.trialResultSave(TR.A, { trialId: e.id, attended: 'yes', outcome: 'declined', reason: 'schedule' });
  ok('MR14 古い画面の reason（1つ）も受ける', w.log().find((r) => r.trial_id === e.id).decline_reason === 'schedule');
  const g = seed(w);
  w.ctx.trialResultSave(TR.A, { trialId: g.id, attended: 'yes', outcome: 'declined', reasons: 'price,schedule,other', reason: 'price', reasonNote: 'x' });
  ok('MR19 ★新しい画面は reasons と reason（1つ目）を両方送る→新しい GAS は reasons を正にして全部保存', w.log().find((r) => r.trial_id === g.id).decline_reason === 'price,schedule,other');
  //   元に戻す・rev
  const f = seed(w);
  const s1 = w.ctx.trialResultSave(TR.A, { trialId: f.id, attended: 'yes', outcome: 'declined', reasons: 'price,other', reasonNote: NOTE });
  ok('MR15 古い rev では保存できない', w.ctx.trialResultSave(TR.A, { trialId: f.id, attended: 'yes', outcome: 'declined', reasons: 'price', rev: s1.rev - 1 }).code === 'OUTCOME_CHANGED');
  const s2 = w.ctx.trialResultSave(TR.A, { trialId: f.id, attended: 'yes', outcome: 'joined', rev: s1.rev });
  const F = () => w.log().find((r) => r.trial_id === f.id);
  ok('MR16 見送りから入会に変えると理由とひとことは空', s2.success && F().decline_reason === '' && F().reason_note === '');
  const u = w.ctx.trialResultUndo(TR.A, { trialId: f.id, rev: s2.rev });
  ok('MR17 ★［元に戻す］で理由（複数）とひとことが前の値に戻る', u.success && F().outcome === 'declined' && F().decline_reason === 'price,other' && F().reason_note === NOTE, JSON.stringify(F()));
  ok('MR18 元に戻す・保存の応答の鍵は許可リストだけ', Object.keys(u).every((k) => ['success', 'code', 'rev'].includes(k)));
}

console.log('=== 反映の順の両立：古い GAS（main 7380f50 の実物）が新しい画面の送る形を受ける ===');
{
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const HERE = dirname(fileURLToPath(import.meta.url));
  const OLD = readFileSync(join(HERE, 'fixtures/old-trial-result-save-7380f50.js.txt'), 'utf8');
  //   写しが実物と同じか（git に 7380f50 が在るときだけ見る＝浅い取得の環境では飛ばす）
  let real = null; try { real = execFileSync('git', ['show', '7380f50:gas/LineBooking.js'], { cwd: HERE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }); } catch (e) { real = null; }
  const fn = (src) => src.match(/\nfunction trialResultSave\([^)]*\) \{[\s\S]*?\n\}/)[0];
  const cs = (src) => src.match(/\n *case 'line_trialResultSave':.*\n/)[0];
  if (real) ok('OG0 写しは main 7380f50 の実物と同じ（trialResultSave・振り分け）', fn(real) === fn(OLD) && cs(real) === cs(OLD));
  //   新しい画面が送る値（liff/trial.js の save の形）
  const params = { action: 'line_trialResultSave', attended: 'yes', outcome: 'declined', reasons: 'price,schedule,other', reason: 'price', reasonNote: '架空のひとこと', recheckDays: '', rev: '' };
  //   古い振り分けの行が渡す鍵だけで body を作る（実物の行から読む）
  const oldBody = (p) => { const b = {}; for (const m of cs(OLD).matchAll(/(\w+): params\.(\w+)/g)) b[m[1]] = p[m[2]]; return b; };
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  const a = seed(w);
  w.run(fn(OLD).replace('function trialResultSave(', 'function oldTrialResultSave('));
  const r = w.ctx.oldTrialResultSave(TR.A, Object.assign(oldBody(params), { trialId: a.id }));
  const x = w.log().find((q) => q.trial_id === a.id);
  ok('OG1 ★古い GAS の実物：新しい画面の送る形でも断らず、1つ目（price）を保存', r.success === true && x.outcome === 'declined' && x.decline_reason === 'price', JSON.stringify({ r, d: x.decline_reason }));
  const b = seed(w);
  const r2 = w.ctx.trialResultSave(TR.A, Object.assign({}, params, { trialId: b.id }));
  const y = w.log().find((q) => q.trial_id === b.id);
  ok('OG2 新しい GAS：同じ形で全部（reasons を正）とひとことを保存', r2.success === true && y.decline_reason === 'price,schedule,other' && y.reason_note === '架空のひとこと');
  //   画面が実際に reason（1つ目）を送っているか（送らなければ古い GAS は BAD_REQUEST）
  const UI = readFileSync(join(HERE, '../../liff/trial.js'), 'utf8');
  ok('OG3 画面は reasons と一緒に reason＝1つ目を送る', /reasons: ks\.join\(','\), reason: ks\[0\]/.test(UI) && /reason: v\.reason \|\| ''/.test(UI));
  const r3 = w.ctx.oldTrialResultSave(TR.A, Object.assign(oldBody(Object.assign({}, params, { reason: '' })), { trialId: seed(w).id }));
  ok('OG4 reason を送らないと古い GAS は断る（この検査が両立を見ている証拠）', r3.code === 'BAD_REQUEST');
}

console.log('=== 後から足した列 reason_note（今のシートは35列の見出し） ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
  const OLD = w.ctx.LB_TRIAL.LOG_HEAD.slice(0, 35);
  //   設計120 で末尾に3列（channel・backfill_run・bf_state）を足した＝後から足した列は reason_note から4列
  ok('H0 後から足したのは末尾の10列（reason_note・設計120 の channel・backfill_run・bf_state・scope・scope_by・scope_at・tag・tag_by・tag_at）', JSON.stringify(w.ctx.LB_TRIAL.LOG_HEAD.slice(35)) === JSON.stringify(['reason_note', 'channel', 'backfill_run', 'bf_state', 'scope', 'scope_by', 'scope_at', 'tag', 'tag_by', 'tag_at']) && JSON.stringify(w.ctx.LB_TRIAL.LOG_LATE) === JSON.stringify(['reason_note', 'channel', 'backfill_run', 'bf_state', 'scope', 'scope_by', 'scope_at', 'tag', 'tag_by', 'tag_at']) && !w.ctx.LB_TRIAL.D1_COLS.includes('reason_note') && !w.ctx.LB_TRIAL.D1_COLS.includes('backfill_run'));
  const sh = w.ss.insertSheet('trial_log');
  sh.data.push(OLD.slice());
  const oldRow = OLD.map((h) => ({ trial_id: 'EVOLD', route: 'web', basis: 'none', kind: '体験', start_at: jst(2026, 12, 7, 10, 0), end_at: jst(2026, 12, 7, 11, 30), trainer_id: 'A', name: '甲野 花子', phone: '090-0000-0001', rev: 1, sent_rev: 1, person_key: 'P1', created_at: 1 }[h] ?? ''));
  sh.data.push(oldRow);
  //   本物のシートは列の数に上限がある（35列）。足りなければ列を足してから見出しを書く
  let maxCols = 35, inserted = 0;
  sh.getMaxColumns = () => maxCols;
  sh.insertColumnsAfter = (after, n) => { inserted += n; maxCols += n; };
  let t;
  ok('H1 ★35列の見出しのシートも読める（reason_note は空）', (() => { try { t = w.ctx._lbTrialLogT(); return t.rows.length === 1 && t.rows[0].reason_note === '' && t.headShort === true; } catch (e) { return false; } })());
  const r = w.ctx.trialResultSave(TR.A, { trialId: 'EVOLD', attended: 'yes', outcome: 'declined', reasons: 'other', reasonNote: '架空のひとこと' });
  ok('H2 ★最初に書くときに列を足して見出しを書く', r.success && inserted === 10 && sh.data[0][35] === 'reason_note' && sh.data[0][44] === 'tag_at' && sh.data[1][35] === '架空のひとこと', JSON.stringify({ r, inserted, h: sh.data[0][35] }));
  ok('H3 次からは45列の見出しで読める', w.ctx._lbTrialLogT().headShort === false);
  ok('H3b reason_note まで在る36列のシートも読める（設計120 の3列は空）', (() => { const w4 = world(); const s4 = w4.ss.insertSheet('trial_log'); s4.data.push(w4.ctx.LB_TRIAL.LOG_HEAD.slice(0, 36)); try { const t4 = w4.ctx._lbTrialLogT(); return t4.headShort === true; } catch (e) { return false; } })());
  const w2 = world();
  const sh2 = w2.ss.insertSheet('trial_log');
  const bad = OLD.slice(); bad[3] = 'x';
  sh2.data.push(bad);
  ok('H4 途中の列が違えば今までどおり読まない（TRIAL_BAD_HEAD）', (() => { try { w2.ctx._lbTrialLogT(); return false; } catch (e) { return /TRIAL_BAD_HEAD/.test(e.message); } })());
  const w3 = world();
  const sh3 = w3.ss.insertSheet('trial_log');
  const odd = w3.ctx.LB_TRIAL.LOG_HEAD.slice(); odd[34] = '';
  sh3.data.push(odd);
  ok('H5 元からの列の見出しが空なら読まない（空を許すのは後から足した列だけ）', (() => { try { w3.ctx._lbTrialLogT(); return false; } catch (e) { return /TRIAL_BAD_HEAD/.test(e.message); } })());
}

console.log('=== 検討中・確かめ直す日（§8-3） ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  const a = seed(w);
  const r = w.ctx.trialResultSave(TR.A, { trialId: a.id, attended: 'yes', outcome: 'considering' });
  ok('C1 検討中を押すと1週間後で保存', r.success && r.recheckOn === '2026-12-14' && w.log()[0].recheck_on === '2026-12-14');
  w.ctx.trialResultSave(TR.A, { trialId: a.id, attended: 'yes', outcome: 'considering', recheckDays: 3 });
  ok('C2 チップで選び直し（3日後）', w.log()[0].recheck_on === '2026-12-10');
  const w2 = world({ now: jst(2026, 12, 30, 12, 0) });
  const b = seed(w2, { start: jst(2026, 12, 7, 10, 0) });   // 体験の日＋29日＝2027-01-05
  const l = JSON.parse(JSON.stringify(w2.ctx.trialResultList(TR.A)));
  ok('C3 ★最初の体験の日から30日を超える選択肢は出さない', l.items[0].choices.map((x) => x.days).join(',') === '3', JSON.stringify(l.items[0].choices));
  w2.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'yes', outcome: 'considering', recheckDays: 7 });
  ok('C4 超える日を選んでも確かめ直す日は空（30日の自動に任せる）', w2.log()[0].recheck_on === '' && w2.log()[0].outcome === 'considering');
}

console.log('=== I-TRI9・I-TRI18 締めの状態と来なかった体験 ===');
{
  const S = jst(2026, 12, 7, 10, 0), NOW = jst(2026, 12, 7, 12, 0);
  const st = (closed, ym, now = NOW, opt = {}) => { const w = world({ now, closed }); if (opt.openFail) w.fail.contractOpen = true; return JSON.parse(JSON.stringify(w.ctx._lbTrialMonthState(ym, now))).state; };
  ok('M1 シートが無い→UNKNOWN（今の月でも）', st(null, '2026-12') === 'UNKNOWN');
  ok('M2 開けない（例外）→UNKNOWN', st(CUR_CLOSE('2026-11'), '2026-12', NOW, { openFail: true }) === 'UNKNOWN');
  ok('M3 1行目の形が違う→UNKNOWN（今の月でも）', st(['numbers_x', '2026-11', 1, 'v', '', 0, 'c', 0, 'close'], '2026-12') === 'UNKNOWN');
  ok('M4 その月まで締めた→CLOSED', st(CUR_CLOSE('2026-12'), '2026-12') === 'CLOSED' && st(CUR_CLOSE('2026-11'), '2026-10') === 'CLOSED');
  ok('M5 今の月で読めて締めていない→OPEN', st(CUR_CLOSE('2026-11'), '2026-12') === 'OPEN');
  ok('M6 前の月で締めていない・前の前の月の締めがある→OPEN', st(CUR_CLOSE('2026-10'), '2026-11') === 'OPEN');
  ok('M7 前の月で締めていない・前の前の月の締めも無い→UNKNOWN', st(CUR_CLOSE('2026-08'), '2026-11') === 'UNKNOWN');
  ok('M8 書き出し（export）しか無い→今の月は OPEN・前の月は UNKNOWN', st(CUR_CLOSE('2026-11', 'export'), '2026-12') === 'OPEN' && st(CUR_CLOSE('2026-11', 'export'), '2026-11') === 'UNKNOWN');
  ok('M9 2か月以上前で締めていない→UNKNOWN', st(CUR_CLOSE('2026-08'), '2026-09') === 'CLOSED' || st(CUR_CLOSE('2026-07'), '2026-09') === 'UNKNOWN');

  const w = world({ now: NOW, closed: CUR_CLOSE('2026-11') });
  const a = seed(w, { start: S });
  const r = w.ctx.trialResultSave(TR.A, { trialId: a.id, attended: 'no' });
  ok('N1 ★今の月（OPEN）で来なかった→B1 の予定を消す・元に戻すは出さない', r.success && a.ev._deleted === true && r.undoable === false && w.log()[0].attended === 'no' && !w.log()[0].noshow_kept);
  const w2 = world({ now: NOW, closed: null });
  const b = seed(w2, { start: S });
  const r2 = w2.ctx.trialResultSave(TR.A, { trialId: b.id, attended: 'no' });
  ok('N2 ★締めたか分からない（UNKNOWN）→予定を残す・記録だけ・調整が要るに数える', r2.success && b.ev._deleted === false && r2.kept === true && w2.log()[0].noshow_kept === 'UNKNOWN|2026-12');
  const w3 = world({ now: jst(2026, 12, 7, 12, 0), closed: CUR_CLOSE('2026-11') });
  const c = seed(w3, { start: jst(2026, 11, 30, 18, 0) });
  w3.ctx.trialResultSave(TR.A, { trialId: c.id, attended: 'no' });
  ok('N3 ★締めた月（CLOSED）の体験→予定を残す', c.ev._deleted === false && w3.log()[0].noshow_kept === 'CLOSED|2026-11');
  const chk = w3.ctx.lbTrialDailyCheck(w3.now, (k) => (w3.props.has(k) ? w3.props.get(k) : null), null, { tickets: [], notices: [], log: w3.log() });
  ok('N4 日次点検に「締めた月の報酬の調整が要る」を月つきで', chk.some((x) => x.key === 'trial_late_noshow' && /2026-11 1件/.test(x.detail)));
}

console.log('=== 元に戻す ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0) });
  const a = seed(w);
  const r = w.ctx.trialResultSave(TR.A, { trialId: a.id, attended: 'yes', outcome: 'joined' });
  const u = w.ctx.trialResultUndo(TR.A, { trialId: a.id, rev: r.rev });
  ok('U1 保存の直後の元に戻す＝前の値に戻る', u.success && w.log()[0].attended === '' && w.log()[0].outcome === '');
  ok('U2 同じ rev でもう一度は戻せない（rev が進んだ）', w.ctx.trialResultUndo(TR.A, { trialId: a.id, rev: r.rev }).code === 'OUTCOME_CHANGED');
}

console.log('=== I-TRI8 自動で変えるのは2つだけ（30日・契約） ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0), members: [{ line: 'U0000000000000000000000000000m001', cid: 'C101', phone: '09000000001' }, { line: '', cid: 'C102', phone: '09000000002' }, { line: '', cid: 'C103', phone: '09000000002' }] });
  const a = seed(w, { attended: 'yes', outcome: 'considering', phone: '090-0000-0001' });
  const b = seed(w, { attended: 'yes', outcome: '', phone: '090-0000-0002' });
  const c = seed(w, { attended: 'yes', outcome: 'declined', phone: '090-0000-0009' });
  const old = seed(w, { start: jst(2026, 11, 1, 10, 0), attended: 'yes', outcome: 'considering', phone: '090-0000-0008' });
  const d = JSON.parse(JSON.stringify(w.ctx.lbTrialDaily(w.now)));
  const L = (id) => w.log().find((x) => x.trial_id === id);
  ok('A1 ★契約と1件に結べた→入会（auto_contract）・前の値を prev_outcome に', L(a.id).outcome === 'joined' && L(a.id).outcome_by === 'auto_contract' && L(a.id).prev_outcome === 'considering' && L(a.id).customer_id === 'C101' && L(a.id).link_state === 'linked');
  ok('A2 ★候補が2つ以上→結ばない（ambiguous）・結果は変えない', L(b.id).link_state === 'ambiguous' && L(b.id).outcome === '' && !L(b.id).customer_id);
  ok('A3 候補なし→none・結果は変えない', L(c.id).link_state === 'none' && L(c.id).outcome === 'declined');
  ok('A4 ★検討中が最初の体験の日の30日後の 0:00 を過ぎた→見送り（auto_30d）・prev_outcome', L(old.id).outcome === 'declined' && L(old.id).outcome_by === 'auto_30d' && L(old.id).prev_outcome === 'considering');
  ok('A5 数を返す', d.linked === 1 && d.ambiguous === 1 && d.expired === 1);
  ok('A6 ★情報は消さない（電話・名前が残る＝決定0253）', w.log().every((x) => x.name === '甲野 花子' && x.phone));
  ok('A7 LB_TRIAL_LOG が off なら何もしない', (() => { const w2 = world(); return w2.ctx.lbTrialDaily() === 'off'; })());
}

console.log('=== 関門② 高2 結果のスイッチが off なら日次は行を変えない ===');
{
  const w = world({ now: jst(2026, 12, 7, 12, 0), members: [{ line: '', cid: 'C101', phone: '09000000001' }] });
  const a = seed(w, { attended: 'yes', outcome: 'considering', phone: '090-0000-0001' });
  const old = seed(w, { start: jst(2026, 11, 1, 10, 0), attended: 'yes', outcome: 'considering', phone: '090-0000-0008' });
  w.props.delete('LB_TRIAL_RESULT');
  const before = JSON.stringify(w.log());
  ok('O1 ★LB_TRIAL_LOG だけ on（段1）：30日の自動も契約との照合もしない', w.ctx.lbTrialDaily(w.now) === 'off' && JSON.stringify(w.log()) === before);
}

console.log('=== 壊すと落ちること（ソースの形） ===');
{
  const { TRIAL_SRC } = await import('./_trial-harness.mjs');
  const f = TRIAL_SRC.match(/function trialResultSave[\s\S]*?\n\}/)[0];
  ok('B1 予定を消すのは monthState.state === OPEN のときだけ', /if \(monthState\.state === 'OPEN'\) \{\s*var ev = _lbTrialEv/.test(f) && (f.match(/deleteEvent\(/g) || []).length === 1);
}

done('設計90 結果の入力');
