// 設計84 I-NUM11：報酬と売上の入力は calcInputs の1か所からだけ（純粋関数は D1 を直接読まない）
//   実行: node worker/test/calc-inputs.test.js
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv } from './karte-sqlite-env.mjs';
import { calcInputs } from '../src/lib/calc-inputs.js';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const src = (f) => readFileSync(join(HERE, '../src/lib', f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
for (const f of ['reward.js', 'sales.js', 'numbers-line.js', 'contract-pick.js', 'countable.js']) {
  ok(f + ' は D1・時計・環境を読まない（I-NUM5・I-NUM11）', !/env\.|\.DB\b|Date\.now\(|new Date\(\)/.test(src(f)));
}
ok('calc-inputs.js だけが bookings と calc_contract_rows を読む', /FROM bookings/.test(src('calc-inputs.js')) && /FROM calc_contract_rows/.test(src('calc-inputs.js')));

const env = makeEnv(); const d = env._db;
const NOW = Date.UTC(2026, 10, 20, 3, 0);
d.exec(`INSERT INTO calc_meta (key, payload, synced_at) VALUES ('contract_cols', '${JSON.stringify({ cols: {}, headers: ['お客様名', '種別', '単価', '開始日'] })}', 1)`);
d.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms, synced_at) VALUES (?, ?, ?, ?, NULL, NULL, 1)').run('C1#2', 'C1', 2, JSON.stringify(['テスト 太郎', '通常', 5500, '2026/11/01']));
for (const k of ['calcContracts', 'calcMeta', 'calcReservations', 'opening']) d.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1)').run(k, NOW - 60000);
const ins = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
  occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, origin, created_at, updated_at)
  VALUES (?, NULL, ?, 'C1', 't1', ?, ?, 'normal', '通常', 1, 'booked', 1, 1, 1, 'unknown', 1, 'line', '', '', '', 'ledger', 1, 1)`);
ins.run('R1', 'R1', Date.UTC(2026, 9, 31, 15, 0), Date.UTC(2026, 9, 31, 16, 0));   // 11/1 0:00 JST（11月に入る）
ins.run('R0', 'R0', Date.UTC(2026, 9, 31, 14, 59), Date.UTC(2026, 9, 31, 16, 0));  // 10/31 23:59 JST（入らない）
ins.run('R2', 'R2', Date.UTC(2026, 10, 30, 14, 59), Date.UTC(2026, 10, 30, 16, 0)); // 11/30 23:59 JST（入る）
ins.run('R3', 'R3', Date.UTC(2026, 10, 30, 15, 0), Date.UTC(2026, 10, 30, 16, 0));  // 12/1 0:00 JST（入らない）
const I = await calcInputs(env, '2026-11', NOW);
ok('月の範囲は JST', I.bookings.state === 'ok' && I.bookings.rows.map((r) => r.reservation_id).join(',') === 'R1,R2', JSON.stringify(I.bookings.rows.map((r) => r.reservation_id)));
ok('truth を返す（既定 ledger）', I.truth === 'ledger');
ok('契約の写し：行と見出し・鮮度 ok', I.contracts.state === 'ok' && I.contracts.rows.length === 1 && I.contracts.rows[0].row[1] === '通常' && I.contracts.headers.length === 4);
{
  //   ★設計84 §23：あるべきの入力（targetInputs）は customers から担当・状態・ID だけを読む（氏名・読み・電話・メールの列を読まない）
  const sels = [...src('calc-inputs.js').matchAll(/SELECT ([^`]*?) FROM customers/g)].map((m) => m[1]);
  ok('氏名の列を読まない（customers から引くのは customer_id・担当・状態だけ）', sels.length > 0 && sels.every((c) => c.replace(/COALESCE\((\w+),\s*''\)/g, '$1').split(',').map((x) => x.trim().replace(/\s+AS\s+\w+$/, '')).every((x) => ['customer_id', 'default_trainer_id', 'contract_status'].includes(x))), JSON.stringify(sels));
}
{
  const I2 = await calcInputs(env, '2026-11', NOW + 46 * 60000);
  ok('契約の写しが45分以上前なら state は I53 の理由', I2.contracts.state === 'calc_input_stale', I2.contracts.state);
}
console.log(`calc-inputs: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
