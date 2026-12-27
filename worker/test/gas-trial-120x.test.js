// 設計120（2026-12-25 オーナー決定）：体験報酬なしの体験を契約率の対象外にする（scope）を入口から通す
//   実行: node worker/test/gas-trial-120x.test.js
//   ★設計120（12-26）でタグに置き換えた GAS・画面の検査は gas-trial-120t.test.js（ここは Worker の scope と calc-inputs・体験タブ）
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

console.log('=== W Worker ===');
{
  const S = setup(); const { env, d } = S; env.SHARED_SECRET = 'test-secret-0000';
  ok('W1 ★migration で作った表は trialSchemaOk に合う（scope の CHECK も CREATE 文に入る）', (await trialSchemaOk(env)).ok === true && /CHECK\s*\(\s*scope IN \('', 'excluded'\)\)/.test(d.prepare("SELECT sql FROM sqlite_master WHERE name='trial_log'").get().sql));
  ok('W2 ★本物の SQLite で scope に許さない値は入らない', (() => { try { d.exec("INSERT INTO trial_log (trial_id, route, start_at, rev, received_at, scope) VALUES ('Z', 'web', 1, 1, 1, 'cancelled')"); return false; } catch (e) { return /CHECK/.test(e.message); } })());
  const base = { trial_id: 'EV9', route: 'web', basis: 'none', kind: '体験', start_at: 1, end_at: 2, trainer_id: 't1', referrer_id: '', source: '', medium: '', campaign: '', attended: '', outcome: '', decline_reason: '', outcome_by: '', prev_outcome: '', customer_id: '', link_state: '',
    result_at: null, nudged_at: null, nudged2_at: null, recheck_on: '', recheck_nudged_at: null, recheck_nudged_for: '', rev: 1, person_key: 'P1', repair: '', created_at: 1 };
  const post = async (rows) => { const res = await worker.fetch(new Request('https://w.example/trial/rows', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': 'test-secret-0000' }, body: JSON.stringify({ rows }) }), env, { waitUntil() {} }); return res.status; };
  //   2026-12-27：移り変わりを閉じた（I-TRU52）＝scope・tag・channel の無い行は 400
  ok('W3 ★移り変わりを閉じた後は scope の無い行（古い GAS の形）を断る（400・書かない）', (await post([base])) === 400 && !d.prepare("SELECT 1 FROM trial_log WHERE trial_id='EV9'").get());
  ok('W4 scope=excluded の行を受ける（tag・channel も付けた今の形）', (await post([Object.assign({}, base, { rev: 2, scope: 'excluded', tag: 'referral', channel: '' })])) === 200 && d.prepare("SELECT scope FROM trial_log WHERE trial_id='EV9'").get().scope === 'excluded');
  ok('W5 scope に許さない値・余分な欄は丸ごと断る', (await post([Object.assign({}, base, { rev: 3, scope: 'x', tag: '', channel: '' })])) === 400 && (await post([Object.assign({}, base, { rev: 3, scope: '', tag: '', channel: '', phone: '0' })])) === 400);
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
  ok('R10 n_trial の SQL が scope を読む', /const sel = 'SELECT [^']*\bscope, tag FROM trial_log/.test(TRS));
  const TN = readFileSync(join(HERE, '../src/lib/trial-numbers.js'), 'utf8').replace("    if (String(r.scope || '') === 'excluded') { excluded++; continue; }\n", '');
  const m2 = await import('data:text/javascript,' + encodeURIComponent(TN));
  ok('R11 壊す：外す行を消すと対象外が体験に入る', m2.trialNumbers(rs, '2026-12', NOW).total.trials === 2);
}


done('設計120 対象外（体験報酬なし）');
