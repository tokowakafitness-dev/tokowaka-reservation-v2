// 設計120 段A-1（土台）：広い題の読み・経路の規則・秘密の鍵と HMAC・遡りの上限の検め・作る処理の失敗の数え・日次点検の4つの key
//   実行: node worker/test/gas-trial-120a.test.js
//   W 広い題の読みは billing の _parseEventTitle と同じ（写し fixtures/billing-parse-title.js.txt と比べる。会社 repo がある手元では実物とも比べる）
//   C 経路（channel）の規則 §4-2 の7段 ／ K 秘密の鍵の5つの状態・初期化は上書きしない・HMAC ／ U 遡りの上限の検め（丸めない）
//   R 作る処理の失敗を経路と理由の鍵で数える（I-TRU43）・呼び出し元の catch も数える ／ D 日次点検の4つの key
//   ★値は架空
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import vm from 'node:vm';
import { world, counter, jst, MIN, DAY, ROOT, LB, CODE } from './_trial-harness.mjs';

const { ok, done } = counter();

// ================= W 広い題の読み =================
console.log('=== W 広い題の読み（billing と同じ） ===');
{
  const FIX = readFileSync(join(ROOT, 'worker/test/fixtures/billing-parse-title.js.txt'), 'utf8');
  const real = [process.env.BILLING_GS, join(ROOT, '..', 'gas-deploy', 'billing', 'billing.gs')].find((p) => p && existsSync(p));
  if (real) {
    const R = readFileSync(real, 'utf8');
    const fn = (R.match(/\nfunction _parseEventTitle\(title\) \{[\s\S]*?\n\}/) || [''])[0].trim();
    ok('W0 写しが billing.gs の実物と同じ（手元に会社 repo があるとき）', FIX.indexOf(fn) >= 0 && fn.length > 100);
  } else console.log('   （会社 repo の billing.gs が無いので、写しとの一致だけを見る）');
  const b = {}; vm.createContext(b); vm.runInContext(FIX, b);
  const w = world();
  const titles = ['[RESERVED] 体験_仮名_甲野 花子様', '体験_仮名_甲野様', '[消化] HPB体験_仮名_乙川様', '【振替】通常_仮名_丙様', '通常_仮名_丁様', '[TEST] 体験_仮名_戊様',
    '[RESERVED] HPB体験_未定_己様', 'ブロック_招待の仮押さえ', 'カウンセリング_見本_庚様', '[MIGRATED] 体験_テスト_辛様', '［HPB体験］_仮名_壬様', '[RESERVED] 体験_仮名_丁原様_line', '【消化】体験_見本_己島様'];
  const got = titles.map((t) => w.ctx._lbTrialParseTitleWide(t));
  ok('W1 [RESERVED] 体験 → [RESERVED]体験・担当 C・名前から様を外す', got[0] && got[0].contentType === '[RESERVED]体験' && got[0].trainerId === 'C' && got[0].name === '甲野 花子', JSON.stringify(got[0]));
  ok('W2 [RESERVED] の無い手入力の 体験 → 体験', got[1] && got[1].contentType === '体験' && got[1].kind === '体験');
  ok('W3 [消化] HPB体験 → HPB体験・消化・hpb', got[2] && got[2].hpb && got[2].consumed);
  ok('W4 振替・通常・[TEST]・ブロック は読まない', got[3] === null && got[4] === null && got[5] === null && got[7] === null);
  ok('W5 担当「未定」は trainerId 空', got[6] && got[6].hpb && got[6].trainerId === '' && got[6].sur === '未定');
  ok('W6 カウンセリング → kind カウンセリング・担当 B', got[8] && got[8].kind === 'カウンセリング' && got[8].trainerId === 'B');
  ok('W7 [MIGRATED] は外して 体験・括弧の種別は外す・_line は名前から外す', got[9] && got[9].contentType === '体験' && got[10] && got[10].contentType === 'HPB体験' && got[11] && got[11].name === '丁原');
  //   billing の読みと種別が一致（billing が ok で体験の種別のものは同じ・billing が読まない／体験でないものは null）
  const KINDS = { '体験': 1, '[RESERVED]体験': 1, 'HPB体験': 1, 'カウンセリング': 1 };
  const agree = titles.filter((t) => !/^\[TEST\]/.test(t)).every((t) => {
    const p = b._parseEventTitle(t), q = w.ctx._lbTrialParseTitleWide(t);
    const want = p.ok && KINDS[p.contentType] ? p.contentType : null;
    return (q ? q.contentType : null) === want;
  });
  ok('W8 ★billing の _parseEventTitle と種別が一致（[TEST] を除く全部の題）', agree, titles.map((t) => { const p = b._parseEventTitle(t), q = w.ctx._lbTrialParseTitleWide(t); return t + '→' + (p.ok ? p.contentType : 'x') + '/' + (q ? q.contentType : 'null'); }).join(' | '));
}

// ================= C 経路の規則 =================
console.log('=== C 経路（channel）の規則 ===');
{
  const w = world(), ch = (t, d) => w.ctx._lbTrialChannelOf(t, d);
  ok('C1 HPB体験＋HPB の印 → hpb', ch('[RESERVED] HPB体験_仮名_甲様', '予約番号: BF00000000\n※ホットペッパー経由の予約。HPB予約メール連携により').channel === 'hpb');
  const c2 = ch('HPB体験_仮名_乙様', '');
  ok('C2 HPB体験で印なし（9/12 より前の手入力）→ hpb・hpb_manual', c2.channel === 'hpb' && c2.flag === 'hpb_manual');
  ok('C3 招待の印 → referral', ch('[RESERVED] 体験_仮名_丙様_line', '担当：仮名 三郎\nchannel：trial_invite\n券：T00000000000000abcdef').channel === 'referral');
  ok('C4 枠を作る（admin_hold・_line）→ manual', ch('[RESERVED] 体験_仮名_丁様_line', 'channel：admin_hold').channel === 'manual' && ch('[RESERVED] 体験_仮名_丁様_line', '').channel === 'manual');
  ok('C5 TEL：と Email：の行 → lp', ch('[RESERVED] 体験_仮名_戊様', '担当：仮名 三郎\nTEL：00000000000\nEmail：x@example.invalid').channel === 'lp');
  ok('C6 どれでもない体験 → calendar', ch('体験_仮名_己様', 'メモ').channel === 'calendar');
  ok('C7 体験でない題 → unknown', ch('通常_仮名_庚様', '').channel === 'unknown');
  ok('C8 TEL：だけ（Email：が無い）は lp にしない', ch('[RESERVED] 体験_仮名_戊様', 'TEL：0000').channel === 'calendar');
}

// ================= K 秘密の鍵 =================
console.log('=== K 秘密の鍵 ===');
{
  const w = world(), P = w.props;
  ok('K1 鍵も印も無い → NONE・鍵の指紋は作らない', w.ctx._lbTrialSecretState() === 'NONE' && w.ctx._lbTrialKeyOf('H', 'BF00000001').ok === false);
  ok('K2 初期化 → CREATED・鍵と印ができる', w.ctx.lbTrialKeySecretInit() === 'CREATED' && !!P.get('LB_TRIAL_KEY_SECRET') && JSON.parse(P.get('LB_TRIAL_KEY_SECRET_AT')).n === 1);
  const k0 = P.get('LB_TRIAL_KEY_SECRET');
  ok('K3 もう一度初期化 → ALREADY・鍵は同じ', w.ctx.lbTrialKeySecretInit() === 'ALREADY' && P.get('LB_TRIAL_KEY_SECRET') === k0);
  const h = w.ctx._lbTrialKeyOf('H', 'BF00000001');
  const want = 'H' + createHmac('sha256', k0).update('BF00000001', 'utf8').digest('hex').slice(0, 40);
  ok('K4 指紋＝prefix＋HMAC-SHA256(秘密, 材料) の先頭40桁（塩なしの SHA ではない）', h.ok && h.key === want && h.key.length === 41, h.key);
  ok('K5 秘密の値を実行ログに出さない', w.logs.every((l) => l.indexOf(k0) < 0));
  P.delete('LB_TRIAL_KEY_SECRET');
  ok('K6 鍵だけ消えた（印は在る）→ SECRET_LOST・初期化は断る・作らない', w.ctx._lbTrialSecretState() === 'SECRET_LOST' && w.ctx.lbTrialKeySecretInit() === 'SECRET_LOST' && !P.get('LB_TRIAL_KEY_SECRET'));
  ok('K7 オーナーの判断の後の作り直し → RECREATED・印の n が 2', w.ctx.lbTrialKeySecretRecreateAfterOwnerDecision() === 'RECREATED' && JSON.parse(P.get('LB_TRIAL_KEY_SECRET_AT')).n === 2 && P.get('LB_TRIAL_KEY_SECRET') !== k0);
  ok('K8 鍵がある状態で作り直しは ALREADY（回さない）', (() => { const k1 = P.get('LB_TRIAL_KEY_SECRET'); return w.ctx.lbTrialKeySecretRecreateAfterOwnerDecision() === 'ALREADY' && P.get('LB_TRIAL_KEY_SECRET') === k1; })());
  const k2 = P.get('LB_TRIAL_KEY_SECRET');
  P.delete('LB_TRIAL_KEY_SECRET_AT');
  ok('K9 ★鍵だけ在り印が無い → KEY_WITHOUT_MARK・初期化は断り鍵を上書きしない', w.ctx._lbTrialSecretState() === 'KEY_WITHOUT_MARK' && w.ctx.lbTrialKeySecretInit() === 'KEY_WITHOUT_MARK' && P.get('LB_TRIAL_KEY_SECRET') === k2 && w.ctx._lbTrialKeyOf('H', 'x').ok === false);
  ok('K10 印の付け直し → RESTORED・鍵はそのまま・OK に戻る', w.ctx.lbTrialKeyMarkRestoreAfterOwnerDecision() === 'RESTORED' && P.get('LB_TRIAL_KEY_SECRET') === k2 && w.ctx._lbTrialSecretState() === 'OK');
  const w2 = world();
  w2.ctx.PropertiesService = { getScriptProperties: () => { throw new Error('prop'); } };
  ok('K11 プロパティが読めない → UNREADABLE・初期化も UNREADABLE（作らない）', w2.ctx._lbTrialSecretState() === 'UNREADABLE' && w2.ctx.lbTrialKeySecretInit() === 'UNREADABLE');
  ok('K12 get が例外 → UNREADABLE（日次点検の読み手）', w.ctx._lbTrialSecretStateFrom(() => { throw new Error('x'); }) === 'UNREADABLE');
}

// ================= U 遡りの上限 =================
console.log('=== U 遡りの上限の検め ===');
{
  const w = world({ now: jst(2027, 1, 20, 10, 0) }), f = (v) => w.ctx._lbTrialBfUntilFrom(v, jst(2027, 1, 20, 10, 0));
  ok('U1 空 → empty', f('').why === 'empty' && f(null).why === 'empty');
  ok('U2 日付でない・時刻の無い日付・+09:00 でない → not_date', f('abc').why === 'not_date' && f('2027-01-12').why === 'not_date' && f('2027-01-12T22:00:00Z').why === 'not_date' && f('0').why === 'not_date' && f('-1').why === 'not_date');
  ok('U3 1970 より前 → nonpositive', f('1960-01-01T00:00:00+09:00').why === 'nonpositive');
  ok('U4 未来 → future（丸めない）', f('2027-01-21T00:00:00+09:00').why === 'future');
  const g = f('2027-01-12T22:00:00+09:00');
  ok('U5 正しい値 → ok・ミリ秒は値そのまま', g.ok && g.ms === jst(2027, 1, 12, 22, 0));
  ok('U6 入れるのは1回だけ（2回目は ALREADY）・おかしな値は入れない', w.ctx.lbTrialBfUntilSet('abc') === 'not_date' && !w.props.get('LB_TRIAL_BF_UNTIL') && w.ctx.lbTrialBfUntilSet('2027-01-12T22:00:00+09:00') === 'SET' && w.ctx.lbTrialBfUntilSet('2027-01-13T22:00:00+09:00') === 'ALREADY' && w.props.get('LB_TRIAL_BF_UNTIL') === '2027-01-12T22:00:00+09:00');
  ok('U7 オーナーの判断の後に消せる', w.ctx.lbTrialBfUntilClearAfterOwnerDecision() === 'CLEARED' && !w.props.get('LB_TRIAL_BF_UNTIL'));
}

// ================= R 作る処理の失敗の数え =================
console.log('=== R 作る処理の失敗の数え（I-TRU43） ===');
const rd = (w) => { const a = JSON.parse(w.props.get('LB_TRIAL_SWEEP') || '{}'); const m = a.routeDay || {}; return m[Object.keys(m).sort().pop()] || {}; };
{
  const s = new Date(jst(2026, 12, 9, 14, 0)), e = new Date(s.getTime() + 90 * MIN);
  const P = { utmSource: 'instagram', customerName: '甲野 花子', customerPhone: '090-0000-0001' }, AS = { id: 'C', name: '仮名 三郎' };
  const w = world();
  const ev = w.cals.B1._make('[RESERVED] 体験_仮名_甲野 花子様', s.getTime(), e.getTime(), '');
  w.ctx._lbTrialOnWeb(P, AS, s, e, ev);
  ok('R1 記録が off → off_web を数える（行は作らない）', rd(w).off_web === 1 && w.log().length === 0, JSON.stringify(rd(w)));
  w.on('LB_TRIAL_LOG');
  w.ctx._lbTrialOnWeb(P, AS, s, e, null);
  ok('R2 予定が無い → no_ev_web', rd(w).no_ev_web === 1);
  w.lockBusy = true; w.ctx._lbTrialOnWeb(P, AS, s, e, ev); w.lockBusy = false;
  ok('R3 ロックが取れない → busy_web・今までの合計 route.busy も', rd(w).busy_web === 1 && JSON.parse(w.props.get('LB_TRIAL_SWEEP')).route.busy === 1);
  w.fail.sheetWrite = true; w.ctx._lbTrialOnWeb(P, AS, s, e, ev); w.fail.sheetWrite = false;
  ok('R4 例外 → fail_web・route.fail も', rd(w).fail_web === 1 && JSON.parse(w.props.get('LB_TRIAL_SWEEP')).route.fail === 1);
  const g = { start: s, end: e, tr: { id: 'C' } };
  w.ctx._lbTrialOnAdmin({ trainerId: 'A' }, g, null, '乙');
  ok('R5 枠を作る：予定が無い → no_ev_admin', rd(w).no_ev_admin === 1);
  //   呼び出し元（コード.js makeReservation・LineBooking.js makeAdminBooking）の catch も数える：その行だけを本物のまま走らせる
  const lineW = (CODE.match(/\n\s*(try \{ if \(typeof _lbTrialOnWeb === 'function'\) _lbTrialOnWeb\([^\n]*)/) || [])[1];
  const lineA = (LB.match(/\n\s*(if \(_trialOn\) \{ try \{ _lbTrialOnAdmin\([^\n]*)/) || [])[1];
  ok('R6 呼び出し元の2行がある', !!lineW && !!lineA);
  w.run('var __thr = function () { throw new Error("x"); }; var params = {}, assigned = {}, start = null, end = null, _b1Ev = null, _trialOn = true, trainer = null, g = null, custName = "";');
  const keepW = w.ctx._lbTrialOnWeb, keepA = w.ctx._lbTrialOnAdmin;
  w.ctx._lbTrialOnWeb = w.ctx.__thr; w.ctx._lbTrialOnAdmin = w.ctx.__thr;
  w.run(lineW.replace(/\/\/.*$/, '')); w.run(lineA.replace(/\/\/.*$/, ''));
  w.ctx._lbTrialOnWeb = keepW; w.ctx._lbTrialOnAdmin = keepA;
  ok('R7 ★呼び出し元の catch が outer_web・outer_admin を数える（握りつぶさない）', rd(w).outer_web === 1 && rd(w).outer_admin === 1, JSON.stringify(rd(w)));
  //   日次点検：off は数えない・no_ev／busy／fail／outer の合計
  const all = JSON.parse(w.props.get('LB_TRIAL_SWEEP'));
  const out = w.ctx._lbTrial120DailyCheck(jst(2026, 12, 7, 10, 0), (k) => (w.props.has(k) ? w.props.get(k) : null), all);
  const rf = out.find((x) => x.key === 'trial_route_fail');
  ok('R8 日次点検 trial_route_fail＝no_ev 2＋busy 1＋fail 1＋outer 2＝6（off は入れない）', rf && rf.count === 6 && rf.severity === 'warn' && !/off_web/.test(rf.detail), rf && rf.detail);
  ok('R9 3日より古い日の数は消す', (() => { const w3 = world(); for (let i = 0; i < 5; i++) { w3.now = jst(2026, 12, 7 + i, 10, 0); w3.ctx._lbTrialRouteCount('web', 'fail'); } return Object.keys(JSON.parse(w3.props.get('LB_TRIAL_SWEEP')).routeDay).length === 3; })());
}

// ================= D 日次点検の4つの key =================
console.log('=== D 日次点検 ===');
{
  const run = (props, now) => { const w = world({ props }); const get = (k) => (w.props.has(k) ? w.props.get(k) : null); return w.ctx._lbTrial120DailyCheck(now || jst(2027, 1, 20, 10, 0), get, {}).map((x) => x.key).sort().join(','); };
  ok('D1 スイッチが off なら鍵・上限を見ない（鍵が無くても鳴らない）', run({}) === '');
  ok('D2 LB_TRIAL_HPB が on で鍵が無い → trial_key_secret_missing', run({ LB_TRIAL_HPB: 'on' }) === 'trial_key_secret_missing');
  ok('D3 鍵だけ（KEY_WITHOUT_MARK）→ trial_key_secret_bad', run({ LB_TRIAL_HPB: 'on', LB_TRIAL_KEY_SECRET: 'k' }) === 'trial_key_secret_bad');
  ok('D4 印だけ（SECRET_LOST）→ trial_key_secret_bad', run({ LB_TRIAL_HPB: 'on', LB_TRIAL_KEY_SECRET_AT: '{}' }) === 'trial_key_secret_bad');
  ok('D5 遡りが on で上限が未来 → trial_bf_until_bad（鍵があれば鍵は鳴らない）', run({ LB_TRIAL_BACKFILL_ON: 'on', LB_TRIAL_KEY_SECRET: 'k', LB_TRIAL_KEY_SECRET_AT: '{}', LB_TRIAL_BF_UNTIL: '2027-02-01T00:00:00+09:00' }) === 'trial_bf_until_bad');
  ok('D6 遡りが on で上限が正しい・鍵が OK → 何も鳴らない', run({ LB_TRIAL_BACKFILL_ON: 'on', LB_TRIAL_KEY_SECRET: 'k', LB_TRIAL_KEY_SECRET_AT: '{}', LB_TRIAL_BF_UNTIL: '2027-01-12T22:00:00+09:00' }) === '');
  //   日次点検の本体（lbTrialDailyCheck）から出る＝配線
  const w = world({ props: { LB_TRIAL_LOG: 'on', LB_TRIAL_HPB: 'on' } });
  const out = w.ctx.lbTrialDailyCheck(jst(2027, 1, 20, 10, 0), (k) => (w.props.has(k) ? w.props.get(k) : null), null, { notices: [], tickets: [], log: [] });
  ok('D7 ★lbTrialDailyCheck の結果に出る（配線）', out.some((x) => x.key === 'trial_key_secret_missing'));
  ok('D8 dailyHealthCheck が4つの key を add している（字で）', ['trial_key_secret_missing', 'trial_key_secret_bad', 'trial_bf_until_bad', 'trial_route_fail'].every((k) => LB.indexOf("add('" + k + "', '体験の記録', 'warn'") >= 0));
}

done('設計120 段A-1 土台');
