// 設計120 段C（切り替えの前の遡り・B1 の予定だけ）と守り3つ：入口（lbTrialBackfillStart／lbTrialBackfillTick・lbTrialNoticeStage・trialResultSave・_lbTrialExpire30・trialResultList）から通す
//   実行: node worker/test/gas-trial-120c.test.js
//   B 遡り：ledger のときだけ／数えるだけの回は書かない／書く回は1予定1行・空の欄だけ埋める・HPB の予約番号で一意／上限は時刻で厳密に／時間切れは月の頭から続き
//   G 守り：①知らせを作らない・送らない ②来なかったで予定を消さない・noshow_kept を付けない ③30日の自動の見送りを当てない ／ O オーナーが先に見る
//   ★値は架空
import { world, counter, jst, MIN, DAY, TR, LB, CODE } from './_trial-harness.mjs';

const { ok, done } = counter();
const UNTIL = '2026-12-20T10:00:00+09:00', UNTIL_MS = jst(2026, 12, 20, 10, 0), NOW = jst(2026, 12, 24, 12, 0);

function mk(o = {}) {
  const w = world({ now: o.now || NOW, closed: o.closed });
  w.ctx._lbResvMode = () => (o.mode || 'ledger');
  w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
  if (o.on !== false) w.on('LB_TRIAL_BACKFILL_ON');
  if (o.until !== null) w.props.set('LB_TRIAL_BF_UNTIL', o.until || UNTIL);
  const E = {};
  const B1 = w.cals.B1;
  E.lp = B1._make('[RESERVED] 体験_仮名_甲野 花子様', jst(2026, 10, 3, 13, 0), jst(2026, 10, 3, 14, 30), '担当：仮名 三郎\nTEL：090-0000-0001\nEmail：a@example.invalid');
  E.man = B1._make('体験_見本_乙川様', jst(2026, 9, 5, 10, 0), jst(2026, 9, 5, 11, 30), 'メモ');
  E.hpbA = B1._make('[RESERVED] HPB体験_未定_丙田様', jst(2026, 11, 2, 18, 0), jst(2026, 11, 2, 19, 0), '予約番号: BF00000001\n※ホットペッパー経由の予約。HPB予約メール連携により自動生成されたイベントです。');
  E.hpbM = B1._make('HPB体験_テスト_丁原様', jst(2026, 8, 20, 11, 0), jst(2026, 8, 20, 12, 0), '');
  E.norm = B1._make('[RESERVED] 通常_仮名_戊様', jst(2026, 10, 4, 10, 0), jst(2026, 10, 4, 11, 0), '');
  E.test = B1._make('[TEST] 体験_仮名_己様', jst(2026, 10, 5, 10, 0), jst(2026, 10, 5, 11, 0), '');
  E.edge = B1._make('[RESERVED] 体験_仮名_庚様', UNTIL_MS - 1, UNTIL_MS + 90 * MIN, 'TEL：0\nEmail：x');          // 上限の1ミリ秒前に始まる＝入る
  E.after = B1._make('[RESERVED] 体験_仮名_辛様', UNTIL_MS, UNTIL_MS + 90 * MIN, 'TEL：0\nEmail：x');              // 上限ちょうど＝入らない
  //   今の処理が作った行（Web）：遡りは結果を変えず、空の欄だけ埋める
  E.web = B1._make('[RESERVED] 体験_仮名_壬様', jst(2026, 12, 10, 10, 0), jst(2026, 12, 10, 11, 30), 'TEL：090-0000-0009\nEmail：b@example.invalid');
  const t = w.ctx._lbTrialLogT();
  w.ctx._lbTrialRowPut(t, { trial_id: E.web._id, route: 'web', kind: '体験', start_at: E.web._s, end_at: E.web._e, trainer_id: 'C', referrer_id: '', source: 'instagram', medium: '', campaign: '', name: '壬', phone: '', attended: 'yes', outcome: 'joined' });
  return { w, E };
}
const runAll = (w, n = 20) => { let r = ''; for (let i = 0; i < n; i++) { r = w.ctx.lbTrialBackfillTick(w.now); if (r === 'done' || /^skip|off|idle/.test(r)) break; } return r; };
const bfRows = (w) => w.log().filter((r) => r.backfill_run);

console.log('=== B 遡り ===');
{
  const { w, E } = mk();
  ok('B0 上限が無い／未来なら始めない', (() => { const x = mk({ until: null }).w; const y = mk({ until: '2026-12-25T00:00:00+09:00' }).w; return x.ctx.lbTrialBackfillStart(true) === 'until_empty' && y.ctx.lbTrialBackfillStart(true) === 'until_future'; })());
  ok('B1 数えるだけで始める', w.ctx.lbTrialBackfillStart(true, '2026-08') === 'STARTED');
  const before = w.log().length;
  ok('B2 数えるだけの回は最後まで進み、trial_log を書かない', runAll(w) === 'done' && w.log().length === before, String(w.log().length));
  const rep = w.ctx.lbTrialBackfillReport();
  ok('B3 結果：LP 2（上限の1ミリ秒前を含む）・HPB 2・手入力 1・既にある 1（通常・[TEST]・上限ちょうどは入れない）', /LP 2・HPB 2・招待 0・枠を作る 0・手入力 1・不明 0・既にある 1/.test(rep), rep);
  ok('B4 結果の文に氏名・電話を出さない', !/甲野|乙川|丙田|090-0000/.test(rep) && w.logs.every((l) => !/甲野|乙川|丙田|090-0000/.test(l)));
  ok('B5 書く回を始める（数えるだけの回が done の後）', w.ctx.lbTrialBackfillStart(false, '2026-08') === 'STARTED');
  runAll(w);
  const b = bfRows(w), by = (ev) => w.log().find((r) => r.trial_id === ev._id);
  ok('B6 ★1予定1行：5行（LP 2・HPB 2・手入力 1）・route=sweep・遡りの印・オーナーが先に見る', b.length === 5 && b.every((r) => r.route === 'sweep' && /^BF\d{12}$/.test(r.backfill_run) && r.bf_state === 'owner' && r.basis === 'none' && !r.attended), JSON.stringify(b.map((r) => [r.channel, r.bf_state])));
  ok('B7 channel：LP＝lp・手入力＝calendar・HPB（自動）＝hpb・HPB（手入力）＝hpb', by(E.lp).channel === 'lp' && by(E.man).channel === 'calendar' && by(E.hpbA).channel === 'hpb' && by(E.hpbM).channel === 'hpb');
  ok('B8 LP の行に説明欄の電話（シートだけ）・HPB の行に予約番号・指名なしは担当が空', by(E.lp).phone === '090-0000-0001' && by(E.hpbA).hpb_id === 'BF00000001' && by(E.hpbA).trainer_id === '' && by(E.man).trainer_id === 'B');
  ok('B9 上限ちょうどの予定・通常・[TEST] は行を作らない', !by(E.after) && !by(E.norm) && !by(E.test) && !!by(E.edge));
  const web = by(E.web);
  ok('B10 ★今の処理が作った行は結果・担当を変えず、空の欄（channel・電話）だけ埋める・遡りの印を付けない', web.attended === 'yes' && web.outcome === 'joined' && web.trainer_id === 'C' && web.channel === 'lp' && web.phone === '090-0000-0009' && !web.backfill_run);
  const revs = w.log().map((r) => r.trial_id + ':' + r.rev).join(',');
  w.ctx.lbTrialBackfillStart(false, '2026-08'); runAll(w);
  ok('B11 ★もう一度走らせても行が増えず、どの行も書き換えない（rev が同じ）', w.log().length === before + 5 && w.log().map((r) => r.trial_id + ':' + r.rev).join(',') === revs);
  ok('B12 D1 へ送る列に遡りの列・電話・予約番号を入れない', !w.ctx.LB_TRIAL.D1_COLS.includes('backfill_run') && !w.ctx.LB_TRIAL.D1_COLS.includes('phone') && !w.ctx.LB_TRIAL.D1_COLS.includes('hpb_id'));
  ok('B13 予定を作らない・消さない（B1 の予定の数が同じ）', w.live('B1').length === 9);
}
{
  //   HPB の予約番号で一意：同じ予約番号の予定が2つ（同期の重複）→ 2つ目を作らない
  const { w, E } = mk();
  w.cals.B1._make('[RESERVED] HPB体験_未定_丙田様', jst(2026, 11, 2, 18, 0), jst(2026, 11, 2, 19, 0), '予約番号: BF00000001\nHPB予約メール連携');
  w.ctx.lbTrialBackfillStart(false, '2026-08'); runAll(w);
  ok('B14 ★同じ予約番号の予定が2つ → 行は1つ・飛ばした数に hpbDup', w.log().filter((r) => r.hpb_id === 'BF00000001').length === 1 && /hpbDup/.test(w.ctx.lbTrialBackfillReport()));
}
console.log('=== B 走る条件 ===');
{
  const a = mk({ mode: 'd1' }).w; a.ctx.lbTrialBackfillStart(false, '2026-08');
  ok('B20 ★予約の正本が d1 なら走らない（書かない）', a.ctx.lbTrialBackfillTick(a.now) === 'skip:mode' && bfRows(a).length === 0);
  const b = mk({ mode: 'freeze' }).w; b.ctx.lbTrialBackfillStart(false, '2026-08');
  ok('B21 ★freeze（読めない・切り替えの途中）なら走らない', b.ctx.lbTrialBackfillTick(b.now) === 'skip:mode' && bfRows(b).length === 0);
  const c = mk().w; c.ctx.lbTrialBackfillStart(false, '2026-08'); delete c.ctx._lbResvMode;
  ok('B22 モードを読む関数が無ければ走らない', c.ctx.lbTrialBackfillTick(c.now) === 'skip:mode');
  const d = mk({ on: false }).w; d.ctx.lbTrialBackfillStart(false, '2026-08');
  ok('B23 スイッチが off なら何もしない', d.ctx.lbTrialBackfillTick(d.now) === 'off' && bfRows(d).length === 0);
  const e = mk().w; e.ctx.lbTrialBackfillStart(false, '2026-08'); e.props.set('LB_TRIAL_BF_UNTIL', '2026-12-21T10:00:00+09:00');
  ok('B24 走っている途中で上限が変わったら止める（書かない）', e.ctx.lbTrialBackfillTick(e.now) === 'skip:until' && JSON.parse(e.props.get('LB_TRIAL_BACKFILL')).state === 'stopped' && bfRows(e).length === 0);
  const f = mk().w; f.ctx.lbTrialBackfillStart(false, '2026-08');
  let n = 0; f.ctx._lbResvMode = () => (++n > 1 ? 'd1' : 'ledger');   // 入口は ledger・ロックの中で d1 に変わった
  ok('B25 ★ロックの中で ledger でなくなったら書かない', f.ctx.lbTrialBackfillTick(f.now) === 'ran' && bfRows(f).length === 0);
  const g = mk().w; g.ctx.lbTrialBackfillStart(false, '2026-08');
  ok('B26 tick の開始から3分を過ぎていたら入らない', g.ctx.lbTrialBackfillTick(g.now - 4 * MIN) === 'skip:time');
}
console.log('=== B 続きから ===');
{
  //   カレンダーを読むたびに時計が30秒進む＝1回に2か月で時間切れ → 次の回に続き。結果は1回で走らせたときと同じ
  const { w } = mk();
  const real = w.cals.B1.getEvents.bind(w.cals.B1);
  w.cals.B1.getEvents = (a, b) => { w.now += 30000; return real(a, b); };
  w.ctx.lbTrialBackfillStart(false, '2026-08');
  const first = w.ctx.lbTrialBackfillTick(w.now);
  const st1 = JSON.parse(w.props.get('LB_TRIAL_BACKFILL'));
  ok('B30 1回目は途中で止まり、続きの印（月）が進んでいる', first === 'ran' && st1.state === 'running' && st1.month > '2026-08' && st1.month <= '2026-12', st1.month);
  runAll(w);
  ok('B31 ★続きから最後まで → 1回で走らせたのと同じ5行', bfRows(w).length === 5 && JSON.parse(w.props.get('LB_TRIAL_BACKFILL')).state === 'done');
  //   書いた後・印を進める前に落ちた：印の保存が1回失敗 → 次の回にその月を最初から → 行は増えない
  const z = mk().w;
  z.ctx.lbTrialBackfillStart(false, '2026-08');
  const ps = z.ctx.PropertiesService.getScriptProperties; let failOnce = true;
  z.ctx.PropertiesService = { getScriptProperties: () => { const p = ps(); const set = p.setProperty; return Object.assign({}, p, { setProperty: (k, v) => { if (k === 'LB_TRIAL_BACKFILL' && failOnce && /"month":"2026-09"/.test(v)) { failOnce = false; throw new Error('save'); } return set(k, v); } }); } };
  try { z.ctx.lbTrialBackfillTick(z.now); } catch (e) {}
  z.ctx.PropertiesService = { getScriptProperties: ps };
  runAll(z);
  ok('B32 ★書いた後に印を保存できずに落ちても、次の回に同じ月を見直して行は増えない', bfRows(z).length === 5, String(bfRows(z).length));
  //   遡りの途中で今の処理（Web）が同じ予定の行を作った
  const y = mk();
  y.w.ctx.lbTrialBackfillStart(false, '2026-08');
  y.w.ctx._lbTrialOnWeb({ utmSource: 'instagram', customerName: '甲野 花子', customerPhone: '090-0000-0001' }, { id: 'C', name: '仮名 三郎' }, new Date(y.E.lp._s), new Date(y.E.lp._e), y.E.lp);
  runAll(y.w);
  ok('B33 遡りより先に今の処理が作った行は1行のまま・遡りの印を付けない', y.w.log().filter((r) => r.trial_id === y.E.lp._id).length === 1 && !y.w.log().find((r) => r.trial_id === y.E.lp._id).backfill_run);
}

console.log('=== G 守り ===');
{
  //   ① 知らせ：上限の直前（今から4日前）に終わった遡りの行は、7日の範囲の中でも知らせを作らない
  const mkN = (code) => {
    const w = world({ now: NOW }); w.ctx._lbResvMode = () => 'ledger';
    if (code) w.run(code);
    w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
    const t = w.ctx._lbTrialLogT(), s = NOW - 4 * DAY;
    w.ctx._lbTrialRowPut(t, { trial_id: 'EVBF', route: 'sweep', kind: '体験', start_at: s, end_at: s + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'unknown', medium: '', campaign: '', name: '甲野', backfill_run: 'BF202612240000', bf_state: 'owner' });
    w.ctx._lbTrialRowPut(t, { trial_id: 'EVNOW', route: 'web', kind: '体験', start_at: s, end_at: s + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'x', medium: '', campaign: '', name: '乙' });
    w.ctx.lbTrialNoticeStage(w.now);
    return w;
  };
  const w = mkN();
  const keys = w.notices().map((n) => n.trial_id);
  ok('G1 ★守り①：遡った行に知らせを作らない（今の行には作る）', keys.indexOf('EVBF') < 0 && keys.indexOf('EVNOW') >= 0, JSON.stringify(keys));
  const bad = LB.replace("if (!r.trial_id || String(r.attended) === 'cancelled' || r.backfill_run || String(r.scope || '') === 'excluded') continue;", "if (!r.trial_id || String(r.attended) === 'cancelled' || String(r.scope || '') === 'excluded') continue;").replace("if (!r || r.backfill_run || String(r.scope || '') === 'excluded') return false;", "if (!r || String(r.scope || '') === 'excluded') return false;");
  const fnS = bad.match(/\nfunction lbTrialNoticeStage\([^)]*\) \{[\s\S]*?\n\}/)[0], fnT = bad.match(/\nfunction _lbTrialNoticeTarget\([^)]*\) \{[\s\S]*?\n\}/)[0];
  ok('G2 壊す：守り①を外すと遡った行に知らせを作る', bad !== LB && mkN(fnS + fnT).notices().some((n) => n.trial_id === 'EVBF'));
  const chk = w.ctx.lbTrialDailyCheck(w.now, (k) => (w.props.has(k) ? w.props.get(k) : null), null, { notices: w.notices(), tickets: [], log: w.log() });
  ok('G3 遡った行は「知らせの遅れ」（trial_notice_late）に数えない', !chk.some((x) => x.key === 'trial_notice_late' && x.count > 1));
}
{
  //   ② 来なかった：今の月（OPEN）の遡った行でも予定を消さない・noshow_kept を付けない（締めた月でも付けない＝毎日の trial_late_noshow を鳴らさない）
  const CLOSE = (m) => ['numbers_closed', m, 1765000000000, 'billing-v1', '', 0, 'close-1', 0, 'close'];
  const mkR = (code, start) => {
    const w = world({ now: NOW, closed: CLOSE('2026-11') }); w.ctx._lbResvMode = () => 'ledger';
    if (code) w.run(code);
    w.on('LB_TRIAL_LOG'); w.on('LB_TRIAL_RESULT');
    const ev = w.cals.B1._make('[RESERVED] 体験_テスト_甲野様', start, start + 90 * MIN, '');
    const t = w.ctx._lbTrialLogT();
    w.ctx._lbTrialRowPut(t, { trial_id: ev._id, route: 'sweep', kind: '体験', start_at: start, end_at: start + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'unknown', medium: '', campaign: '', name: '甲野', backfill_run: 'BF1', bf_state: 'owner' });
    const r = w.ctx.trialResultSave(TR.O, { trialId: ev._id, attended: 'no' });
    return { w, ev, r };
  };
  const a = mkR(null, jst(2026, 12, 3, 10, 0));
  ok('G4 ★守り②：今の月（OPEN）でも予定を消さない・noshow_kept なし・記録は来なかった', a.r.success && !a.ev._deleted && a.w.log()[0].attended === 'no' && !a.w.log()[0].noshow_kept, JSON.stringify(a.r));
  const b = mkR(null, jst(2026, 10, 3, 10, 0));
  ok('G5 締めた月でも noshow_kept を付けない（報酬の調整を毎日鳴らさない）', b.r.success && !b.w.log()[0].noshow_kept && !b.ev._deleted);
  ok('G6 D1 の取り消しを呼ばない（作業の送信なし）', a.w.resv.length === 0);
  const bad = LB.replace("if (att === 'no' && String(row.attended) !== 'no' && !row.backfill_run) {", "if (att === 'no' && String(row.attended) !== 'no') {");
  const c = mkR(bad.match(/\nfunction trialResultSave\([^)]*\) \{[\s\S]*?\n\}/)[0], jst(2026, 12, 3, 10, 0));
  ok('G7 壊す：守り②を外すと予定を消す', bad !== LB && c.ev._deleted === true);
}
{
  //   ③ 30日の自動の見送り：遡った行の検討中は残す（今の行は見送りになる）
  const mkE = (code) => {
    const w = world({ now: NOW });
    if (code) w.run(code);
    const t = w.ctx._lbTrialLogT(), s = jst(2026, 10, 1, 10, 0);
    w.ctx._lbTrialRowPut(t, { trial_id: 'EVBF', route: 'sweep', kind: '体験', start_at: s, end_at: s + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'unknown', medium: '', campaign: '', name: '甲', attended: 'yes', outcome: 'considering', backfill_run: 'BF1', bf_state: 'owner' });
    w.ctx._lbTrialRowPut(t, { trial_id: 'EVNOW', route: 'web', kind: '体験', start_at: s, end_at: s + 90 * MIN, trainer_id: 'A', referrer_id: '', source: 'x', medium: '', campaign: '', name: '乙', attended: 'yes', outcome: 'considering' });
    w.ctx._lbTrialExpire30(t, w.now);
    return w;
  };
  const w = mkE(), o = (w2, id) => w2.log().find((r) => r.trial_id === id).outcome;
  ok('G8 ★守り③：遡った行の検討中は自動で見送りにしない（今の行は見送り）', o(w, 'EVBF') === 'considering' && o(w, 'EVNOW') === 'declined');
  const bad = LB.replace("if (String(r.outcome) !== 'considering' || r.backfill_run || String(r.scope || '') === 'excluded') continue;", "if (String(r.outcome) !== 'considering' || String(r.scope || '') === 'excluded') continue;");
  ok('G9 壊す：守り③を外すと遡った行も見送りになる', bad !== LB && o(mkE(bad.match(/\nfunction _lbTrialExpire30\([^)]*\) \{[\s\S]*?\n\}/)[0]), 'EVBF') === 'declined');
}
console.log('=== O オーナーが先に見る ===');
{
  const { w } = mk();
  w.ctx.lbTrialBackfillStart(false, '2026-08'); runAll(w);
  const t = w.ctx._lbTrialLogT(), s = NOW - 2 * DAY;
  w.ctx._lbTrialRowPut(t, { trial_id: 'EVRECENT', route: 'web', kind: '体験', start_at: s, end_at: s + 90 * MIN, trainer_id: 'B', referrer_id: '', source: 'x', medium: '', campaign: '', name: '近' });
  const own = w.ctx.trialResultList(TR.O).items, trB = w.ctx.trialResultList(TR.B).items;
  ok('O1 ★トレーナーには遡った行を出さない（自分が担当の行でも）', trB.length === 1 && trB[0].trialId === 'EVRECENT', JSON.stringify(trB.map((x) => x.trialId)));
  ok('O2 オーナーには全部・今の行が先・遡った行は新しい順・backfill の印', own[0].trialId === 'EVRECENT' && own.slice(1).every((x) => x.backfill) && own.slice(1).every((x, i, a) => i === 0 || a[i - 1].startAt >= x.startAt) && own.length === 6, JSON.stringify(own.map((x) => [x.trialId.slice(0, 6), x.backfill])));
  ok('O3 トレーナーは遡った行の結果を入れられない（FORBIDDEN）', w.ctx.trialResultSave(TR.B, { trialId: own[own.length - 1].trialId, attended: 'yes' }).code === 'FORBIDDEN');
  const h = w.ctx.trialHome(TR.O);
  ok('O4 ホームの件数に遡り分を別に出す（bfResults）', h.results === 6 && h.bfResults === 5, JSON.stringify(h));
  const bad = LB.replace("  if (String(row.bf_state || '') === 'owner') return false;   // ★設計120：遡った行はオーナーが先に見る（トレーナーには出さない）\n", '');
  const w2 = mk().w; w2.run(bad.match(/\nfunction _lbTrialMayResult\([^)]*\) \{[\s\S]*?\n\}/)[0]); w2.ctx.lbTrialBackfillStart(false, '2026-08'); runAll(w2);
  ok('O5 壊す：オーナーが先に見る行を外すとトレーナーに出る', bad !== LB && w2.ctx.trialResultList(TR.B).items.length > 0);
}
console.log('=== L 実行ログ ===');
{
  const mkL = (code) => {
    const w = world({ now: NOW });
    w.run(code || (LB.match(/\nfunction makeAdminBooking\([^)]*\) \{[\s\S]*?\n\}/) || [''])[0]);
    w.run(`var LB_ADMIN_KINDS = { '体験':1, '通常':1, 'モニター':1, 'レンタル':1 };`);
    const r = w.ctx.makeAdminBooking(TR.O, { trainerId: 'C', startISO: new Date(jst(2026, 12, 28, 17, 0)).toISOString(), customerName: '丙田 花子', kind: '体験' });
    return { w, r };
  };
  const a = mkL();
  ok('L1 ★枠を作るの実行ログに氏名（予定の題）を出さない', a.r.success && a.w.logs.some((l) => /makeAdminBooking：枠を作った（種別 体験）/.test(l)) && a.w.logs.every((l) => !/丙田/.test(l)), a.w.logs.join(' / '));
  const bad = (LB.match(/\nfunction makeAdminBooking\([^)]*\) \{[\s\S]*?\n\}/) || [''])[0].replace("Logger.log('makeAdminBooking：枠を作った（種別 ' + String(kind) + '）');", "Logger.log('makeAdminBooking: ' + capTitle);");
  ok('L2 壊す：題を出す形に戻すと氏名を見つける', mkL(bad).w.logs.some((l) => /丙田/.test(l)));
}
console.log('=== 配線 ===');
{
  ok('W1 warmupCache の末尾（招待の掃除の後）で lbTrialBackfillTick を呼ぶ・例外を外へ出さない', /lbTrialSweepTick\(_wcStart\);[^\n]*\n[^\n]*\n\s*try \{ if \(typeof lbTrialBackfillTick === 'function'\) lbTrialBackfillTick\(_wcStart\); \} catch \(eBf\)/.test(CODE));
  ok('W2 遡りは Script Property を自分で読んでモードを決めない（_lbResvMode だけ）', !/LB_RESV_MODE|LB_RESV_CUTOVER/.test(LB.slice(LB.indexOf('var LB_TRIAL_BF = '), LB.indexOf('function lbTrialBackfillTick')) + (LB.match(/\nfunction lbTrialBackfillTick\([^)]*\) \{[\s\S]*?\n\}/) || [''])[0]));
}

done('設計120 段C 遡りと守り');
