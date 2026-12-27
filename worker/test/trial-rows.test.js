// 設計90 段1：体験の記録の写し（/trial/rows）を入口（index.js）から本物の SQLite で通す検査
//   実行: node worker/test/trial-rows.test.js
//   I-TRI7（D1 に氏名・電話・LINE ID を持たない・余分な欄の要求は丸ごと断る）・rev が大きい行だけ・basis の守り（NOT NULL・CHECK・受け口）・
//   表の形（trialSchemaOk を受け口・数値タブ・日次点検の3か所で）・GAS の列の許可リストと同じ
//   ★値は架空
import worker from '../src/index.js';
import { setup } from './karte-sqlite-env.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRIAL_D1_COLS, trialSchemaOk } from '../src/lib/trial-schema.js';
import { trialStatus } from '../src/routes/trial.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LB = readFileSync(join(HERE, '../../gas/LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const SECRET = 'test-secret-0000';

function row(o = {}) {
  const r = { trial_id: 'EV1', route: 'web', basis: 'none', kind: '体験', start_at: Date.now() - 3600000, end_at: Date.now() + 1800000, trainer_id: 't1', referrer_id: '', source: 'instagram', medium: '', campaign: '',
    attended: '', outcome: '', decline_reason: '', outcome_by: '', prev_outcome: '', customer_id: '', link_state: '', result_at: null, nudged_at: null, nudged2_at: null,
    recheck_on: '', recheck_nudged_at: null, recheck_nudged_for: '', rev: 1, person_key: 'P0001', repair: '', created_at: 1, scope: '', tag: '', channel: '' };   // 設計120：移り変わりを閉じた＝全部の列が要る
  return Object.assign(r, o);
}
async function post(env, body, secret = SECRET) {
  const res = await worker.fetch(new Request('https://w.example/trial/rows', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Ingest-Secret': secret } : {}) }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  let j = {}; try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}

{
  const S = setup();
  const { env, d, call, q1 } = S;
  env.SHARED_SECRET = SECRET;
  console.log('=== 表の形と列 ===');
  const cols = d.prepare('PRAGMA table_info(trial_log)').all().map((c) => c.name);
  ok('T1 ★D1 の列に氏名・電話・LINE ID・HPB の予約番号が無い', cols.length > 0 && !cols.some((c) => /^(name|phone|line_user_id|hpb_id)$|phone|^name/.test(c)), cols.join(','));
  ok('T2 ★GAS の LB_TRIAL.D1_COLS と Worker の TRIAL_D1_COLS が同じ', (() => { const m = LB.match(/D1_COLS: \[([\s\S]*?)\]/); const g = m ? [...m[1].matchAll(/'([a-z_0-9]+)'/g)].map((x) => x[1]) : []; return JSON.stringify(g) === JSON.stringify(TRIAL_D1_COLS); })());
  ok('T3 trialSchemaOk：migration で作った表は合う', (await trialSchemaOk(env)).ok === true);
  let threw = false; try { d.prepare(`INSERT INTO trial_log (trial_id, route, basis, start_at, rev, received_at) VALUES ('x', 'web', NULL, 1, 1, 1)`).run(); } catch (_) { threw = true; }
  ok('T4 ★basis に NULL は入らない（NOT NULL）', threw);
  threw = false; try { d.prepare(`INSERT INTO trial_log (trial_id, route, basis, start_at, rev, received_at) VALUES ('x', 'web', 'other', 1, 1, 1)`).run(); } catch (_) { threw = true; }
  ok('T5 ★basis に3つ以外は入らない（CHECK）', threw);
  d.prepare(`INSERT INTO trial_log (trial_id, route, start_at, rev, received_at) VALUES ('xdef', 'web', 1, 1, 1)`).run();
  ok('T6 既定は none', q1(`SELECT basis FROM trial_log WHERE trial_id = 'xdef'`).basis === 'none');
  d.prepare(`DELETE FROM trial_log`).run();

  console.log('=== 受け口 ===');
  ok('U1 合言葉なしは 403', (await post(env, { rows: [row()] }, '')).status === 403);
  ok('U2 合言葉違いは 403', (await post(env, { rows: [row()] }, 'wrong')).status === 403);
  const r1 = await post(env, { rows: [row()] });
  ok('U3 受けて書く・accepted を返す', r1.status === 200 && r1.success && r1.accepted.length === 1 && r1.accepted[0].rev === 1 && q1(`SELECT COUNT(*) AS n FROM trial_log`).n === 1, JSON.stringify(r1));
  await post(env, { rows: [row({ rev: 3, attended: 'yes' })] });
  ok('U4 rev が大きければ上書き', q1(`SELECT rev, attended FROM trial_log WHERE trial_id = 'EV1'`).rev === 3);
  const r5 = await post(env, { rows: [row({ rev: 2, attended: 'no' })] });
  const x = q1(`SELECT rev, attended FROM trial_log WHERE trial_id = 'EV1'`);
  ok('U5 ★rev が古い行は何もしない（accepted には今の rev）', x.rev === 3 && x.attended === 'yes' && r5.accepted[0].rev === 3);
  await post(env, { rows: [row({ rev: 3, attended: 'no' })] });
  ok('U6 ★同じ rev も何もしない', q1(`SELECT attended FROM trial_log WHERE trial_id = 'EV1'`).attended === 'yes');
  const bad = await post(env, { rows: [{ ...row({ trial_id: 'EV2' }), name: '甲野 太郎' }] });
  ok('U7 ★氏名の欄が付いた要求は丸ごと 400（書かない）', bad.status === 400 && bad.code === 'BAD_ROW' && !q1(`SELECT 1 AS k FROM trial_log WHERE trial_id = 'EV2'`));
  const bad2 = await post(env, { rows: [{ ...row({ trial_id: 'EV2' }), phone: '090-0000-0000' }] });
  ok('U8 電話の欄も 400', bad2.status === 400);
  const missing = row({ trial_id: 'EV2' }); delete missing.person_key;
  ok('U9 欄が足りない行も 400', (await post(env, { rows: [missing] })).status === 400);
  const bb = await post(env, { rows: [row({ trial_id: 'EV3', basis: 'other' }), row({ trial_id: 'EV4' })] });
  ok('U10 ★basis が3つ以外の行は書かずに数える・他は書く', bb.status === 200 && bb.badBasis === 1 && !q1(`SELECT 1 AS k FROM trial_log WHERE trial_id = 'EV3'`) && !!q1(`SELECT 1 AS k FROM trial_log WHERE trial_id = 'EV4'`));
  ok('U11 attended が知らない値は 400', (await post(env, { rows: [row({ trial_id: 'EV5', attended: 'maybe' })] })).status === 400);
  const many = []; for (let i = 0; i < 51; i++) many.push(row({ trial_id: 'M' + i }));
  ok('U12 1回51行は 400（50行まで）', (await post(env, { rows: many })).status === 400);
  const hb = await post(env, { rows: [] });
  ok('U13 0行＝心拍（KV に時刻）', hb.status === 200 && Number(env._kv['trial:hb']) > 0);
  const stt = await trialStatus(env, Date.now());
  ok('U14 日次点検：表の形は合う・行の数・心拍の分', stt.schemaOk === true && stt.rows === 2 && stt.hbAgeMin === 0);
}

console.log('=== 不完全な同名の表（改訂7） ===');
{
  const S = setup();
  const { env, d, call } = S;
  env.SHARED_SECRET = SECRET; env.NUMBERS = 'on';
  //   本番に既に同じ名前の表があった（列が違う）場合を作る：migration の表を消して古い形で作り直す
  d.exec(`DROP TABLE trial_log; CREATE TABLE trial_log (trial_id TEXT PRIMARY KEY, route TEXT, basis TEXT, start_at INTEGER, rev INTEGER, received_at INTEGER)`);
  const r = await post(env, { rows: [row()] });
  ok('G1 ★受け口は 503・何も書かない', r.status === 503 && r.code === 'SCHEMA_BAD' && d.prepare('SELECT COUNT(*) AS n FROM trial_log').get().n === 0);
  const n = await call('U_OWN', 'n_trial');
  ok('G2 ★数値タブの体験は「確認中」（数を出さない）', n.status === 200 && n.state === 'checking' && !n.months, JSON.stringify(n));
  const st = await trialStatus(env, Date.now());
  ok('G3 ★日次点検は schemaOk=false', st.schemaOk === false);
  d.exec(`DROP TABLE trial_log; CREATE TABLE trial_log (trial_id TEXT PRIMARY KEY)`);
  ok('G4 列の数が違っても合わない', (await trialSchemaOk(env)).ok === false);
  d.exec(`DROP TABLE trial_log`);
  ok('G5 表が無ければ合わない', (await trialSchemaOk(env)).ok === false && (await trialSchemaOk(env)).why === 'NO_TABLE');
}

console.log(`${fail ? '❌' : '✅'} 設計90 体験の記録の写し: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
