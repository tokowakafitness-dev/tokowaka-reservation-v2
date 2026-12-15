// 設計90 §9-2：体験の数（純粋関数 trialNumbers・窓口 n_trial）の検査
//   実行: node worker/test/trial-numbers.test.js
//   I-TRI6（未入力・未結合・unknown を推定せずに数える・母数）・担当か紹介者の行だけ（トレーナー）・オーナーは全部・写しが古い／無いときは数を出さない
//   ★値は架空
import worker from '../src/index.js';
import { setup } from './karte-sqlite-env.mjs';
import { trialNumbers } from '../src/lib/trial-numbers.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const NOW = Date.UTC(2026, 11, 20, 3, 0);   // 2026-12-20 12:00 JST
const D = (d, h = 10) => Date.UTC(2026, 11, d, h - 9, 0);
const R = (o) => Object.assign({ trial_id: 'X', route: 'web', basis: 'none', start_at: D(5), trainer_id: 't1', referrer_id: '', source: 'instagram', attended: '', outcome: '', decline_reason: '', link_state: '', person_key: 'P1' }, o);

console.log('=== 純粋関数 ===');
{
  const rows = [
    R({ trial_id: 'a', attended: 'yes', outcome: 'joined', person_key: 'P1' }),
    R({ trial_id: 'b', attended: 'yes', outcome: 'considering', person_key: 'P2' }),
    R({ trial_id: 'c', attended: 'yes', outcome: 'declined', decline_reason: 'price', person_key: 'P3' }),
    R({ trial_id: 'd', attended: 'yes', outcome: '', person_key: 'P4' }),
    R({ trial_id: 'e', attended: 'no', person_key: 'P5' }),
    R({ trial_id: 'f', attended: '', person_key: 'P6' }),                              // 過去・未入力
    R({ trial_id: 'g', attended: '', start_at: D(28), person_key: 'P7' }),              // まだ先
    R({ trial_id: 'h', attended: 'cancelled', person_key: 'P8' }),
    R({ trial_id: 'i', attended: 'yes', outcome: 'joined', link_state: 'ambiguous', person_key: 'P1', source: 'tr_nakano', referrer_id: 't2' }),
    R({ trial_id: 'j', route: 'sweep', source: 'unknown', attended: '', person_key: 'P9' }),
    R({ trial_id: 'k', start_at: Date.UTC(2026, 10, 30, 14, 59), attended: 'yes', outcome: 'joined' }),   // 11/30 23:59 JST＝前月
  ];
  const t = trialNumbers(rows, '2026-12', NOW).total;
  ok('N1 母数＝取り消しを除いた行（JST の月）', t.trials === 9 && t.cancelled === 1, JSON.stringify(t));
  ok('N2 来た・来なかった・未入力・まだ先を分ける', t.came === 5 && t.noshow === 1 && t.unentered === 2 && t.upcoming === 1);
  ok('N3 ★来たけれど結果が空は「結果の未入力」（推定しない）', t.outcomeUnentered === 1 && t.joined === 2 && t.considering === 1 && t.declined === 1);
  ok('N4 見送りの理由別', t.reasons.price === 1);
  //   2026-12-15 オーナー決定：理由は複数。1件が2つ選べば両方に1ずつ（重ねて数える）・母数（見送りの件数）は1件のまま
  const m = trialNumbers([
    R({ trial_id: 'm1', attended: 'yes', outcome: 'declined', decline_reason: 'price,other' }),
    R({ trial_id: 'm2', attended: 'yes', outcome: 'declined', decline_reason: 'price' }),
    R({ trial_id: 'm3', attended: 'yes', outcome: 'declined', decline_reason: '' }),
    R({ trial_id: 'm4', attended: 'yes', outcome: 'declined', decline_reason: 'schedule,schedule' }),
  ], '2026-12', NOW).total;
  ok('N4b ★複数の理由は各理由に1ずつ・見送りの件数は行の数', m.declined === 4 && m.reasons.price === 2 && m.reasons.other === 1 && m.reasons['?'] === 1 && m.reasons.schedule === 1, JSON.stringify(m.reasons));
  ok('N5 ★未結合（候補が2つ以上）を数える', t.unlinked === 1);
  ok('N6 人で数える（person_key）', t.persons === 8);
  ok('N7 basis の内訳（段1〜3 は none だけ）', t.basis.none === 9 && Object.keys(t.basis).length === 1);
  const by = trialNumbers(rows, '2026-12', NOW).by;
  ok('N8 ★経路の分からない行は unknown のまま（推定しない）', by.source.unknown && by.source.unknown.trials === 1 && by.source.unknown.unentered === 1);
  ok('N9 紹介者の切り方（無い行は -）', by.referrer.t2.trials === 1 && by.referrer['-'].trials === 8);
  ok('N10 前月の行は今月に入れない', trialNumbers(rows, '2026-11', NOW).total.trials === 1);
}

console.log('=== 窓口 n_trial ===');
{
  const S = setup();
  const { env, d, call } = S;
  env.NUMBERS = 'on';
  const now = Date.now();
  ok('W1 NUMBERS が on でも写しが一度も無ければ none', (await call('U_OWN', 'n_trial')).state === 'none');
  const ins = d.prepare(`INSERT INTO trial_log (trial_id, route, start_at, trainer_id, referrer_id, source, attended, outcome, rev, person_key, received_at) VALUES (?, 'web', ?, ?, ?, ?, ?, ?, 1, ?, 1)`);
  ins.run('m1', now - 3600000, 't1', '', 'instagram', 'yes', 'joined', 'P1');
  ins.run('m2', now - 3600000, 't2', 't1', 'tr_nakano', '', '', 'P2');
  ins.run('m3', now - 3600000, 't2', '', 'google', 'no', '', 'P3');
  ok('W2 ★心拍が無ければ stale（数を出さない）', (await call('U_OWN', 'n_trial')).state === 'stale');
  env._kv['trial:hb'] = String(now - 46 * 60000);
  const st = await call('U_OWN', 'n_trial');
  ok('W3 ★心拍が45分より古ければ stale・送った時刻だけ', st.state === 'stale' && st.sentAt === now - 46 * 60000 && !st.months);
  env._kv['trial:hb'] = String(now - 60000);
  const own = await call('U_OWN', 'n_trial');
  ok('W4 オーナーは全部', own.state === 'ok' && own.scope === 'all' && own.months[0].total.trials === 3, JSON.stringify(own.months && own.months[0].total));
  const n0 = await call('U_t1', 'n_trial');
  ok('W5 NUMBERS_TRAINER が off ならトレーナーは 503', n0.status === 503);
  env.NUMBERS_TRAINER = 'on';
  const t1 = await call('U_t1', 'n_trial');
  ok('W6 ★トレーナーは担当か紹介者の行だけ（t1＝m1 担当・m2 紹介）', t1.state === 'ok' && t1.scope === 'mine' && t1.months[0].total.trials === 2 && !JSON.stringify(t1).includes('google'), JSON.stringify(t1.months && t1.months[0].by.source));
  const t2 = await call('U_t2', 'n_trial');
  ok('W7 t2 は担当の2行だけ', t2.months[0].total.trials === 2);
  ok('W8 会員は使えない', (await call('U_c1', 'n_trial')).status === 403);
  ok('W9 応答に氏名・電話の欄が無い', !/name|phone|line_user/.test(JSON.stringify(own)));
}

console.log(`${fail ? '❌' : '✅'} 設計90 体験の数: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
