// 設計84 §18-2・§19-3・§20-3・§21-4：計上対象の規則（countable・reconcileCountable）を仕様の表（fixture）で通す
//   実行: node worker/test/countable.test.js
//   ★fixture は billing（会社 repo）と同じ中身。ハッシュを記録と比べる（片方だけ変えると落ちる）
//   ★I-NUM15：fixture は架空の値だけ（名前の形は「テスト…」だけ）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { countable, reconcileCountable } from '../src/lib/countable.js';
import { isFakeName, ALLOW_NAMES } from './pii-detect.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RAW = readFileSync(join(HERE, 'fixtures/countable-cases.json'));
const F = JSON.parse(RAW.toString('utf8'));
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

// ---- ハッシュ（§20-3）----
const want = readFileSync(join(HERE, 'fixtures/countable-cases.sha256'), 'utf8').trim();
ok('fixture のハッシュが記録（countable-cases.sha256）と一致', createHash('sha256').update(RAW).digest('hex') === want);

// ---- countable（D1 の形）----
let nD1 = 0;
for (const c of F.countable) {
  if (!c.d1) continue;
  nD1++;
  const v = countable(c.d1);
  ok('countable：' + c.name, v.verdict === c.expect && (c.expect !== 'count' || v.type === c.type), JSON.stringify(v));
}
ok('D1 の形の場合が10以上ある', nD1 >= 10, String(nD1));

// ---- reconcileCountable ----
const ids = (a) => a.map((x) => x.id || x.reservation_id);
for (const c of F.reconcile) {
  const r = reconcileCountable(c.cal, c.d1);
  const got = { match: r.match.map(([a, b]) => [a.id, b.reservation_id]).sort(), calendar_only: ids(r.calendar_only), ledger_only: ids(r.ledger_only),
    not_imported: ids(r.not_imported), no_key: ids(r.no_key), unknown: ids(r.unknown) };
  const exp = { ...c.expect, match: [...c.expect.match].sort() };
  ok('reconcile：' + c.name, JSON.stringify(got) === JSON.stringify(exp), JSON.stringify(got));
}

// ---- I-NUM15：架空の値だけ ----
{
  const titles = F.countable.filter((c) => c.cal).map((c) => c.cal.title);
  const bad = titles.filter((t) => { const p = t.replace(/^.*?\]\s*/, '').split('_'); return p.length >= 3 && !(ALLOW_NAMES.has(p[1]) && isFakeName(p[2].replace(/様$/, ''))); });
  ok('I-NUM15 予定名の担当は許可リストの架空の姓・顧客は架空名の形（十干十二支）だけ', bad.length === 0, JSON.stringify(bad));
  const s = RAW.toString('utf8');
  ok('I-NUM15 電話・LINE ID・メールの形が無い', !/0\d{1,4}-\d{1,4}-\d{3,4}|U[0-9a-f]{32}|@[a-z0-9.-]+\.[a-z]{2,}/i.test(s));
}

console.log(`countable: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
