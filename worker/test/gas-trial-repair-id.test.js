// 設計121：確定済みの招待の予定を見回りが作り直したとき、体験の記録の鍵（trial_id）を新しい B1 の予定 ID にそろえる（_lbTrialRekey）を入口から通す検査
//   実行: node worker/test/gas-trial-repair-id.test.js
//   ①数値の体験が1件のまま（GAS の写し → 本物の Worker の /trial/rows と n_trial・契約率の材料・経営の書き出しの SQL）
//   ②「来なかった」で作り直した予定が見つかって消える ③見回りが行を足さない／途中の失敗で元のまま・2回走っても同じ
//   ★値は架空
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { world, makeInvite, counter, jst, MIN, TR, USER, NAME } from './_trial-harness.mjs';
import { contractCounts } from '../src/lib/trainer-rates.js';
import worker from '../src/index.js';
import { setup } from './karte-sqlite-env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CALC = readFileSync(join(HERE, '../src/lib/calc-inputs.js'), 'utf8');
const MGMT = readFileSync(join(HERE, '../src/routes/mgmt-export.js'), 'utf8');
const { ok, done } = counter();
const S0 = jst(2026, 12, 9, 14, 0);
const CLOSE = (m) => ['numbers_closed', m, 1765000000000, 'billing-v1', '', 0, 'close-1', 0, 'close'];
function broken(o = {}) {
  const w = world({ closed: CLOSE('2026-11'), ...(o.world || {}) });
  w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
  const m = makeInvite(w);
  const c = w.ctx.trialInviteConfirm(USER, { inv: m.inv, ...NAME });
  if (!c.success) throw new Error('確定できない');
  const oldId = w.tickets()[0].trial_id;
  w.live('B1')[0]._deleted = true; w.live('calA')[0]._deleted = true;   // 外から2つとも消えた
  return { w, oldId };
}
const by = (w, id) => w.log().find((r) => r.trial_id === id);

console.log('=== 鍵をそろえる ===');
{
  const { w, oldId } = broken();
  const before = { ...by(w, oldId) };
  w.ctx.lbTrialSweepTick(w.now);
  const tk = w.tickets()[0], b1 = w.live('B1')[0], neu = by(w, b1._id), old = by(w, oldId);
  ok('K1 ★券は used・trial_id＝hold_b1_id＝置き直した B1 の予定 ID（古い ID と違う）', tk.status === 'used' && tk.trial_id === b1._id && tk.hold_b1_id === b1._id && b1._id !== oldId, JSON.stringify(tk));
  ok('K2 ★新しい鍵の行は古い行の中身のまま（経路・紹介者・お客様・person_key・作った時刻・開始）', !!neu && ['route', 'referrer_id', 'trainer_id', 'source', 'medium', 'campaign', 'name', 'phone', 'line_user_id', 'person_key', 'created_at', 'start_at', 'end_at', 'basis']
     .every((k) => String(neu[k]) === String(before[k])) && neu.attended === '' && neu.repair === '', JSON.stringify(neu));
  ok('K3 ★古い行は消さずに1行残す（attended=cancelled・repair=rekeyed）・行は2つ', old && old.attended === 'cancelled' && old.repair === 'rekeyed' && w.log().length === 2);
  //   ③ 見回り
  const rc = w.ctx._lbTrialReconcile();
  ok('K4 ★見回りは行を足さない（route=sweep を作らない）', rc && rc.added === 0 && w.log().length === 2 && !w.log().some((r) => r.route === 'sweep'), JSON.stringify(rc));
  //   2回走っても同じ
  const snap = JSON.stringify(w.log().map((r) => [r.trial_id, r.rev, r.attended, r.repair])) + JSON.stringify(w.tickets());
  w.ctx.lbTrialSweepTick(w.now);
  ok('K5 ★もう一度走っても同じ（行・rev・券が変わらない）', JSON.stringify(w.log().map((r) => [r.trial_id, r.rev, r.attended, r.repair])) + JSON.stringify(w.tickets()) === snap);
  const t2 = { ...w.tickets()[0] };
  ok('K6 そろった券に _lbTrialRekey を呼んでも same', w.ctx._lbTrialRekey(t2, w.now, 'ledger') === 'same');

  //   ① 数値：写しを本物の Worker の /trial/rows に入れ、n_trial・契約率の材料・経営の書き出しで1件
  const S = setup(); const { env, d, call } = S;
  env.SHARED_SECRET = 'test-secret-0000'; env.NUMBERS = 'on';
  //   鍵をそろえる前の写し（古い行が生きた状態）と、そろえた後の写し（古い行は rev が大きい rekeyed）を順に送る
  //   明日へずらす。月の末日は明日が翌月になり窓から外れるので昨日へ（2026-12-31 に落ちた）
  const jm = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 7), nw = Date.now();
  const shift = (jm(nw + 86400000) === jm(nw) ? nw + 86400000 : nw - 86400000) - S0;   // 月の窓（今月）に入れるため開始をずらす（2つの行を同じだけ）
  const D1COL = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, (k === 'start_at' || k === 'end_at') && v != null ? Number(v) + shift : v]));
  const post = async (rows) => (await worker.fetch(new Request('https://w.example/trial/rows', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': 'test-secret-0000' }, body: JSON.stringify({ rows: rows.map(D1COL) }) }), env, { waitUntil() {} })).json();
  //   設計120（12-26）：招待の行は推定のタグが「招待」（体験報酬なし）＝契約率・体験タブから外れる。ここは鍵のそろえ直しを見るので、オーナーが「その他の体験」（報酬あり）を選んだ形で送る
  const rw = (r) => Object.assign(w.ctx._lbTrialD1Row(r), { tag: 'other', scope: '' });
  const pre = rw({ ...before }), now1 = w.log().map((r) => rw(r));
  await post([JSON.parse(JSON.stringify(pre))]);
  const pr = await post(JSON.parse(JSON.stringify(now1)));
  ok('D0 写しは受け取られた（2行）', pr.success === true && d.prepare('SELECT COUNT(*) AS n FROM trial_log').get().n === 2, JSON.stringify(pr));
  env._kv['trial:hb'] = String(Date.now() - 60000);
  const own = await call('U_OWN', 'n_trial');
  const tot = own.months && own.months[0].total;
  ok('D1 ★n_trial：体験は1件・取り消しは0（rekeyed の行を数えない）', own.state === 'ok' && tot.trials === 1 && tot.cancelled === 0, JSON.stringify(tot));
  //   設計84 §30-1c：契約率の記録の読み（calc-inputs の SQL）は rekeyed の行も読み（鍵が在るかの判定）、母集団から外すのは contractCounts
  const tq = CALC.match(/const TC = '([^']+)';\s*const r = await env\.DB\.prepare\(`([\s\S]*?)`\)\.bind\(win\.from, win\.to, win\.from, win\.to\)/);
  const calcSql = tq ? tq[2].replace(/\$\{TC\}/g, tq[1]) : 'SELECT 1 WHERE 0';
  const trials = d.prepare(calcSql).all(0, 9e15, 0, 9e15);
  ok('D2 ★契約率の材料（calc-inputs の SQL）は古い行（rekeyed）と新しい鍵の行の2行・古い行は rekeyed のまま', !!tq && trials.length === 2 && trials.some((t) => t.trial_id === b1._id && t.repair !== 'rekeyed') && trials.some((t) => t.trial_id === oldId && t.repair === 'rekeyed'), JSON.stringify(trials));
  const cc = contractCounts([], trials, 0, 9e15, { rows: [{ key: b1._id, key_kind: 'ev', trainer_key: 'A', start_at: trials[0].start_at, type: '[RESERVED]体験' }, { key: oldId, key_kind: 'ev', trainer_key: 'A', start_at: trials[0].start_at, type: '[RESERVED]体験' }], bookingIds: [] }).get('A');
  ok('D3 ★契約率：母集団は新しい鍵の1行（結果の未入力1）・rekeyed の行は数えない・明細の新旧の鍵はどちらも記録に在る＝記録に無い体験0', cc && cc.unentered === 1 && cc.came === 0 && cc.notInLog === 0 && cc.mismatch === 0, JSON.stringify(cc));
  const s4 = MGMT.match(/const SQL_S4 = `([\s\S]*?)`;/)[1].replace('${CH_TRIAL}', "'x'");
  const m4 = d.prepare(s4).all({ 4: 9e15, 5: 0 }).reduce((a, r) => a + Number(r.booked), 0);
  //   経営の書き出し（SQL_S4）は会社側の設計書の文と一字一句同じ契約（mgmt-export.test.js X25）＝今回は変えない。rekeyed の行は「予約1・取り消し1」として出る（設計121 §7）
  ok('D4 経営の書き出し（SQL_S4・今回は変えない）：予約2・うち取り消し1＝取り消しを除けば1件', m4 === 2, String(m4));

  //   ② 来なかった：作り直した予定が見つかって消える
  w.now = S0 + 120 * MIN;
  const rs = w.ctx.trialResultSave(TR.A, { trialId: b1._id, attended: 'no' });
  ok('N1 ★「来なかった」で作り直した B1 の予定が消える（noshow_kept が付かない）', rs.success === true && !w.live('B1').some((e) => e._id === b1._id) && !by(w, b1._id).noshow_kept && by(w, b1._id).attended === 'no', JSON.stringify(rs));
  ok('N2 古い行はそのまま（rekeyed のまま）', by(w, oldId).repair === 'rekeyed' && by(w, oldId).attended === 'cancelled');
}

console.log('=== 送り直しを待つ確定の知らせは新しい鍵へ ===');
{
  const { w, oldId } = broken();
  const nt = w.sheet('trial_notices').data, ki = nt[0].indexOf('kind'), si = nt[0].indexOf('status');
  const cu = nt.findIndex((r, i) => i > 0 && r[ki] === 'c_cust'); nt[cu][si] = 'pending';
  w.ctx.lbTrialSweepTick(w.now);
  const n = w.notices().find((x) => x.kind === 'c_cust');
  ok('Q1 ★pending の確定の知らせの trial_id は新しい鍵（鍵の文字列は元のまま）・送った分も新しい鍵', n.trial_id === w.tickets()[0].trial_id && n.trial_id !== oldId && String(n.notice_key).startsWith(oldId + '|') && w.notices().filter((x) => /^c_/.test(x.kind)).every((x) => x.trial_id === w.tickets()[0].trial_id), JSON.stringify(n));
}

{
  //   そろえた後に確定の知らせの作業を置き直しても、同じ宛先の作業を2つ作らない（古い鍵の文字列の行が新しい trial_id を持つ）
  const { w } = broken();
  w.ctx.lbTrialSweepTick(w.now);
  const tk = w.tickets()[0], n0 = w.notices().length;
  const r = w.run('(function (tk) { var nt = _lbTrialNoticeT(); return _lbTrialConfirmReserve(nt, tk, ' + w.now + ", 'pending').length; })")(tk);
  ok('Q2 ★そろえた後に作業を置き直しても0件（二重に知らせない）', r === 0 && w.notices().length === n0, String(r));
}
{
  //   D1 の間に「来なかった」：券の予定を使うなら、D1 にも同じ予定（券の予約 ID か hold_b1_id）を指す
  const { w, oldId } = broken();
  const td = w.sheet('entry_tickets').data; td[1][td[0].indexOf('status')] = 'repair_required';
  w.now = S0 + 10 * MIN; w.ctx.lbTrialSweepTick(w.now);   // 開始の後に直した＝鍵はそろえない
  const refs = [];
  w.ctx._lbResvGate = () => ({ mode: 'd1' });
  w.ctx._lbS3ReleaseConfirm = (op, id, actor, ref) => { refs.push(ref); return { ok: true, opId: id, jobs: [], leaseToken: 'x' }; };
  w.ctx._lbS3ReleaseApply = () => true;
  w.now = S0 + 120 * MIN;
  w.ctx.trialResultSave(TR.A, { trialId: oldId, attended: 'no' });
  ok('P5 ★D1 の trial_noshow は古い鍵（D1 の b1_event_id は作り直しで変わらない）・券の作り直した予定は消える・済みに理由を残さない', refs.length === 1 && refs[0].b1EventId === oldId && w.live('B1').length === 0 && !by(w, oldId).noshow_kept, JSON.stringify(refs));
}
{
  //   X-9 の1：D1 の間に、作り直した予定が券と合わない（消せない）→ D1 は取り消せても「済み」と黙らず B1_LEFT を残す
  const { w, oldId } = broken();
  const td = w.sheet('entry_tickets').data; td[1][td[0].indexOf('status')] = 'repair_required';
  w.now = S0 + 10 * MIN; w.ctx.lbTrialSweepTick(w.now);
  w.live('B1')[0]._d = w.live('B1')[0]._d.replace('channel：trial_invite', 'channel：x');   // 券の印と合わない＝消さない
  const acks = [];
  w.ctx._lbResvGate = () => ({ mode: 'd1' });
  w.ctx._lbS3ReleaseConfirm = (op, id) => ({ ok: true, opId: id, jobs: [], leaseToken: 'x' });
  w.ctx._lbS3ReleaseApply = (cf, o) => { acks.push(o); return true; };
  w.now = S0 + 120 * MIN;
  const rs = w.ctx.trialResultSave(TR.A, { trialId: oldId, attended: 'no' });
  ok('P6 ★X-9：作り直した予定が残る → noshow_kept=B1_LEFT（黙って済みにしない）・B1 の job は拾い役へ（cal_b1:false）', rs.success && rs.kept === true && /^B1_LEFT\|/.test(by(w, oldId).noshow_kept) && w.live('B1').length === 1 && acks.length === 1 && acks[0].cal_b1 === false, JSON.stringify([rs, by(w, oldId).noshow_kept, acks]));
}

console.log('=== そろえない場合（今のまま・数える） ===');
{
  const { w, oldId } = broken();
  const td = w.sheet('entry_tickets').data; td[1][td[0].indexOf('status')] = 'repair_required';   // 開始の前に直し中になったまま
  w.now = S0 + 10 * MIN;   // 開始の後に直せた
  w.ctx.lbTrialSweepTick(w.now);
  const tk = w.tickets()[0];
  ok('P1 ★開始を過ぎた体験は鍵をそろえない（結果と結果の知らせが古い鍵に付く）・数える', tk.trial_id === oldId && tk.hold_b1_id !== oldId && w.log().length === 1 && (JSON.parse(w.props.get('LB_TRIAL_SWEEP')).rekey || {}).skipPast >= 1);
  ok('P2 見回りは券の印のある予定に行を足さない', w.ctx._lbTrialReconcile().added === 0 && w.log().length === 1);
  //   予定から拾う行（route=sweep）を書く共通の入口：作り直した招待の予定（券の hold_b1_id・鍵をそろえていない）には作らない（遡り lbTrialBackfillTick も同じ入口を通る）
  const hold = w.tickets()[0].hold_b1_id;
  const put = w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: hold, route: 'sweep', kind: '体験', start_at: S0, end_at: S0 + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'unknown', medium: '', campaign: '', name: 'x' });
  ok('P2b ★作り直した招待の予定に route=sweep の行を作らない（_lbTrialRowPut の守り・数える）', put === null && w.log().length === 1 && (JSON.parse(w.props.get('LB_TRIAL_SWEEP')).guard || {}).inviteOwned >= 1);
  const other = w.ctx._lbTrialRowPut(w.ctx._lbTrialLogT(), { trial_id: 'EVother@B1', route: 'sweep', kind: '体験', start_at: S0, end_at: S0 + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'unknown', medium: '', campaign: '', name: 'x' });
  ok('P2c 招待でない予定には今どおり作る', !!other && w.log().length === 2);
  w.now = S0 + 120 * MIN;
  const rs = w.ctx.trialResultSave(TR.A, { trialId: oldId, attended: 'no' });
  ok('P3 ★「来なかった」は券に保存した B1 の予定を印で確かめて消す', rs.success && w.live('B1').length === 0 && !by(w, oldId).noshow_kept, JSON.stringify(rs));
}
{
  const { w, oldId } = broken();
  const rk = w.ctx._lbTrialRekey({ ...w.tickets()[0], hold_b1_id: 'EVnew@B1' }, w.now, 'd1');
  ok('P4 ★予約の正本が D1 の間はそろえない（skip）', rk === 'skip' && w.log().length === 1 && by(w, oldId));
}

console.log('=== 設計120 の遡り（lbTrialBackfillTick）と合わせて ===');
{
  //   作り直して鍵をそろえなかった招待（開始の後に直した）：遡りが作り直した予定に route=sweep の2行目を作らない
  const { w, oldId } = broken();
  const td = w.sheet('entry_tickets').data; td[1][td[0].indexOf('status')] = 'repair_required';
  w.now = S0 + 10 * MIN; w.ctx.lbTrialSweepTick(w.now);
  w.ctx._lbResvMode = () => 'ledger';
  w.on('LB_TRIAL_BACKFILL_ON');
  w.now = jst(2026, 12, 24, 12, 0);
  w.props.set('LB_TRIAL_BF_UNTIL', '2026-12-20T10:00:00+09:00');
  const st = w.ctx.lbTrialBackfillStart(false, '2026-12');
  let r = ''; for (let i = 0; i < 5; i++) { r = w.ctx.lbTrialBackfillTick(w.now); if (r === 'done') break; }
  ok('BF1 ★遡りは作り直した招待の予定に行を足さない（体験は古い鍵の1行のまま）', st === 'STARTED' && r === 'done' && w.log().length === 1 && w.log()[0].trial_id === oldId && !w.log().some((x) => x.backfill_run), JSON.stringify(w.log().map((x) => [x.route, x.backfill_run])));
  //   鍵をそろえた招待（開始の前に直した）：遡りは新しい鍵の行を「既にある」として扱う
  const b = broken(); b.w.ctx.lbTrialSweepTick(b.w.now);
  b.w.ctx._lbResvMode = () => 'ledger'; b.w.on('LB_TRIAL_BACKFILL_ON');
  b.w.now = jst(2026, 12, 24, 12, 0); b.w.props.set('LB_TRIAL_BF_UNTIL', '2026-12-20T10:00:00+09:00');
  b.w.ctx.lbTrialBackfillStart(false, '2026-12'); for (let i = 0; i < 5; i++) { if (b.w.ctx.lbTrialBackfillTick(b.w.now) === 'done') break; }
  ok('BF2 ★鍵をそろえた招待：遡りの後も行は2つ（新しい鍵＋rekeyed）・遡りの行を作らない', b.w.log().length === 2 && !b.w.log().some((x) => x.backfill_run) && b.w.log().some((x) => x.repair === 'rekeyed'));
}

{
  //   d1：予約 ID の無い券で、古い鍵では D1 に行が無い（日時の変更の commit で b1_event_id が hold_b1_id になった後）→ hold_b1_id でもう一度
  const { w, oldId } = broken();
  const td = w.sheet('entry_tickets').data; td[1][td[0].indexOf('status')] = 'repair_required';
  w.now = S0 + 10 * MIN; w.ctx.lbTrialSweepTick(w.now);
  const hold = w.tickets()[0].hold_b1_id, refs = [];
  w.ctx._lbResvGate = () => ({ mode: 'd1' });
  w.ctx._lbS3ReleaseConfirm = (op, id, actor, ref) => { refs.push(ref); return ref.b1EventId === hold ? { ok: true, opId: id, jobs: [], leaseToken: 'x' } : { ok: false, res: { success: false, code: 'STATE_CONFLICT' } }; };
  w.ctx._lbS3ReleaseApply = () => true;
  w.now = S0 + 120 * MIN;
  const rs = w.ctx.trialResultSave(TR.A, { trialId: oldId, attended: 'no' });
  ok('P7 ★古い鍵で STATE_CONFLICT → hold_b1_id でもう一度・予定を消し理由を残さない', rs.success && refs.length === 2 && refs[0].b1EventId === oldId && refs[1].b1EventId === hold && w.live('B1').length === 0 && !by(w, oldId).noshow_kept, JSON.stringify(refs));
}
{
  //   d1：D1 は取り消せたが予定を消しておらず、ack も分からない → D1_OUTCOME_PENDING を残す（黙って済みにしない）
  const { w, oldId } = broken();
  const td = w.sheet('entry_tickets').data; td[1][td[0].indexOf('status')] = 'repair_required';
  w.now = S0 + 10 * MIN; w.ctx.lbTrialSweepTick(w.now);
  w.live('B1')[0]._d = w.live('B1')[0]._d.replace('channel：trial_invite', 'channel：x');
  w.ctx._lbResvGate = () => ({ mode: 'd1' });
  w.ctx._lbS3ReleaseConfirm = (op, id) => ({ ok: true, opId: id, jobs: [], leaseToken: 'x' });
  w.ctx._lbS3ReleaseApply = () => false;
  w.now = S0 + 120 * MIN;
  w.ctx.trialResultSave(TR.A, { trialId: oldId, attended: 'no' });
  ok('P8 ★D1 は取り消したが予定は残り ack も分からない → noshow_kept=D1_OUTCOME_PENDING', /^D1_OUTCOME_PENDING\|/.test(by(w, oldId).noshow_kept || ''), String(by(w, oldId).noshow_kept));
}

console.log('=== 途中の失敗で元のまま・次の回に収まる ===');
{
  const { w, oldId } = broken();
  //   新しい行の追加（appendRow）だけ失敗させる
  const sh = () => w.sheet('trial_log');
  let failAppend = true;
  const orig = sh().appendRow; sh().appendRow = (r) => { if (failAppend) throw new Error('append failed'); return orig(r); };
  w.ctx.lbTrialSweepTick(w.now);
  const tk = w.tickets()[0];
  ok('X1 ★新しい行を書けない → 券は直し中のまま・trial_id は古い ID・古い行は先に印（数えない側＝二重にしない）', tk.status === 'repair_required' && tk.trial_id === oldId && w.log().length === 1 && by(w, oldId).repair === 'rekeyed', JSON.stringify(tk));
  {
    //   その間に写しが押し出されても、Worker では二重に数えない（0件＝答えない側）
    const S2 = setup(); S2.env.SHARED_SECRET = 'test-secret-0000'; S2.env.NUMBERS = 'on';
    const sh0 = Date.now() + 86400000 - S0;
    const rows = w.log().map((r) => w.ctx._lbTrialD1Row(r)).map((r) => ({ ...r, start_at: r.start_at + sh0, end_at: r.end_at + sh0 }));
    await worker.fetch(new Request('https://w.example/trial/rows', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': 'test-secret-0000' }, body: JSON.stringify({ rows: JSON.parse(JSON.stringify(rows)) }) }), S2.env, { waitUntil() {} });
    S2.env._kv['trial:hb'] = String(Date.now() - 60000);
    const o2 = await S2.call('U_OWN', 'n_trial');
    ok('X1b ★途中の写しでも n_trial は二重にならない（0件）', o2.state === 'ok' && o2.months[0].total.trials === 0, JSON.stringify(o2.months && o2.months[0].total));
  }
  ok('X2 置き直した予定の ID は券に残る（次の回に同じ予定を使う）', tk.hold_b1_id === w.live('B1')[0]._id && w.live('B1').length === 1);
  failAppend = false;   // 見回りの書き込みは通す（落とすのは鍵をそろえる書き込みだけだった）
  ok('X3 ★その間（鍵をそろえる前の新しい予定）も見回りは行を足さない', w.ctx._lbTrialReconcile().added === 0 && w.log().length === 1);
  w.ctx.lbTrialSweepTick(w.now);
  const t2 = w.tickets()[0];
  ok('X4 ★次の回に収まる（予定は増やさない・鍵をそろえる）', t2.status === 'used' && t2.trial_id === w.live('B1')[0]._id && w.live('B1').length === 1 && w.log().length === 2 && by(w, oldId).repair === 'rekeyed');
}
{
  //   古い行の印（2つ目の書き込み）だけ失敗：新しい行は在る → 次の回に古い行だけ印を付ける（新しい行を2つ作らない）
  const { w, oldId } = broken();
  const sh = w.sheet('trial_log');
  let n = 0; const origGR = sh.getRange;
  sh.getRange = (r, c, nr, nc) => { const g = origGR(r, c, nr, nc); const sv = g.setValues; g.setValues = (v) => { if (r === 2 && v[0][sh.data[0].indexOf('repair')] === 'rekeyed' && n++ === 0) throw new Error('w'); return sv(v); }; return g; };
  w.ctx.lbTrialSweepTick(w.now);
  ok('X5 古い行に印を書けない → 直し中のまま・券は古い鍵・新しい行もまだ作らない（二重にしない）', w.tickets()[0].status === 'repair_required' && w.tickets()[0].trial_id === oldId && w.log().length === 1);
  w.ctx.lbTrialSweepTick(w.now);
  const ids = w.log().map((r) => r.trial_id);
  ok('X6 ★次の回に収まる・新しい鍵の行は1つだけ', w.tickets()[0].status === 'used' && ids.length === 2 && new Set(ids).size === 2 && by(w, oldId).repair === 'rekeyed' && w.tickets()[0].trial_id === w.live('B1')[0]._id, JSON.stringify(ids));
}

done('設計121 作り直した予定に記録の鍵をそろえる');
