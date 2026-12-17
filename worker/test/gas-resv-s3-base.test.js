// 設計105 S3 の GAS 側の土台（gas/LineBooking.js の末尾の節 ▼設計105 S3 の土台〜▲）：モード・ledger の truth の確かめ・R の断り・確定の窓口への送り直し
//   実行: node worker/test/gas-resv-s3-base.test.js
//   その節を vm で動かし、外の世界（プロパティ・UrlFetch・メール）だけ身代わりにする
//   M1 モードの判定（§2-2）：知らない値・読めない・記録と合わない＝freeze／ledger は記録が無いか戻しが完了したときだけ
//   M2 ledger で書く前に Worker の truth を1回読む（§2-2 ⑥）：d1 → freeze に倒してメール・書かない／読めない → BUSY・数える
//   M3 R の断り
//   M4 確定の窓口：断り（4xx の success:false＋code）は送り直さない／分からない（5xx・例外）は送り直し、尽きたら OUTCOME_PENDING
//   M5 回数の表が Worker の RESV_RETRY と同じ
//   M6 lbResvModeSet
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { RESV_RETRY } from '../src/routes/resv-outbox.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const SRC = (LB.match(/\n\/\/ ▼設計105 S3 の土台[\s\S]*?\n\/\/ ▲設計105 S3 の土台ここまで/) || [''])[0];
if (!SRC) { console.log('❌ LineBooking.js に設計105 S3 の土台の節が無い'); process.exit(1); }
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

function world(o = {}) {
  const props = Object.assign({ EDGE_URL: 'https://edge.example', EDGE_SECRET: 'S' }, o.props || {});
  const fetched = [], mails = [];
  let n = 0;
  const ctx = {
    JSON, String, Number, Object, Date, Math, Error, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => {
      if (o.propThrows) throw new Error('prop');
      return { getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { if (o.setThrows) throw new Error('set'); props[k] = String(v); } };
    } },
    UrlFetchApp: { fetch: (url, p) => {
      fetched.push({ url, body: JSON.parse(p.payload), secret: p.headers['X-Ingest-Secret'] });
      const r = typeof o.reply === 'function' ? o.reply(url, n++) : o.reply;
      if (!r || r.throw) throw new Error('net');
      return { getResponseCode: () => r.http, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
    } },
    Utilities: { formatDate: () => '2026-12-17' },
    _lbProp: (k) => (k in props ? props[k] : null),
    _lbHealMail: (s, b) => { mails.push(s); return true; },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  if (o.ready) ctx.LB_RESV_D1_READY = true;
  return { ctx, props, fetched, mails };
}
const stat = (w) => JSON.parse(w.props.LB_RESV_STAT || '{}')['2026-12-17'] || {};
const truthIs = (t) => ({ http: 200, body: { success: true, truth: t } });

// M1
{
  const w = world();
  const M = w.ctx._lbResvModeOf;
  const D1 = JSON.stringify({ dir: 'd1', step: 'done' }), LD = JSON.stringify({ dir: 'ledger', step: 'done' }), LH = JSON.stringify({ dir: 'ledger', step: 'truth' });
  ok('M1-1 記録なし・値なし＝ledger', M(null, null) === 'ledger' && M('ledger', null) === 'ledger' && M(null, '') === 'ledger');
  ok('M1-2 ★知らない値＝freeze', M('LEDGER', null) === 'freeze' && M(' ledger', null) === 'freeze' && M('on', null) === 'freeze');
  ok('M1-3 ★記録が d1 なのに値が ledger／空＝freeze（手で書き換えた・消えた）', M('ledger', D1) === 'freeze' && M(null, D1) === 'freeze');
  ok('M1-4 戻しが完了した記録なら ledger・途中なら freeze', M('ledger', LD) === 'ledger' && M('ledger', LH) === 'freeze');
  w.ctx.LB_RESV_D1_READY = false;   // 2026-12-17 W・R の配線が済み本物は true（gas-resv-inventory T1-7）。偽のときの倒れ方はここで確かめ続ける
  ok('M1-5a ★LB_RESV_D1_READY が偽なら d1 にならない', M('d1', D1) === 'freeze');
  w.ctx.LB_RESV_D1_READY = true;
  ok('M1-5 ★d1 は記録が dir=d1 のときだけ', M('d1', D1) === 'd1' && M('d1', null) === 'freeze' && M('d1', LD) === 'freeze');
  ok('M1-6 ★記録が読めない・形が違う＝freeze', M('ledger', '{壊れ') === 'freeze' && M(null, '{"dir":"x"}') === 'freeze' && M(null, 'null') === 'freeze');
  ok('M1-7 freeze は freeze', M('freeze', null) === 'freeze' && M('freeze', D1) === 'freeze');
  const w2 = world({ propThrows: true });
  ok('M1-8 ★プロパティが読めない＝freeze', w2.ctx._lbResvMode() === 'freeze');
}
// M2
{
  const w = world({ reply: truthIs('ledger') });
  ok('M2-1 ledger で Worker も ledger＝進めてよい・軽い版を読む', w.ctx._lbResvGate().mode === 'ledger' && w.fetched.length === 1
     && /\/resv\/status$/.test(w.fetched[0].url) && w.fetched[0].body.light === true);
  w.ctx._lbResvGate();
  ok('M2-2 1回の実行で読むのは1回だけ', w.fetched.length === 1);
}
{
  const w = world({ reply: truthIs('d1') });
  const g = w.ctx._lbResvGate();
  ok('M2-3 ★ledger なのに Worker が d1＝書かない・freeze に倒す・メール・数える', g.refuse && g.refuse.code === 'RESV_FROZEN'
     && w.props.LB_RESV_MODE === 'freeze' && w.mails.length === 1 && stat(w).resv_mode_mismatch === 1);
  ok('M2-3b 次の書き込みは Worker を読まずに freeze', w.ctx._lbResvGate().refuse.code === 'RESV_FROZEN' && w.fetched.length === 1);
}
{
  const w = world({ reply: truthIs('d1'), setThrows: true });
  const g1 = w.ctx._lbResvGate(), g2 = w.ctx._lbResvGate();
  ok('M2-3c ★freeze を書けなくても同じ実行の中では書かない・メールは1回', g1.refuse.code === 'RESV_FROZEN' && g2.refuse.code === 'RESV_FROZEN'
     && !w.props.LB_RESV_MODE && w.fetched.length === 1 && w.mails.length === 1);
}
for (const [nm, rep] of [['5xx', { http: 500, body: 'x' }], ['例外', { throw: true }], ['truth が null', truthIs(null)], ['success でない', { http: 200, body: { success: false } }]]) {
  const w = world({ reply: rep });
  const g = w.ctx._lbResvGate();
  ok(`M2-4 ★truth が読めない（${nm}）＝書かない（BUSY）・数える・freeze にはしない`, g.refuse && g.refuse.code === 'BUSY' && stat(w).ledger_truth_unknown === 1 && !w.props.LB_RESV_MODE);
  ok(`M2-4b 同じ実行の2回目は Worker を読まずに BUSY（${nm}）`, w.ctx._lbResvGate().refuse.code === 'BUSY' && w.fetched.length === 1);
}
{
  const w = world({ props: { LB_RESV_MODE: 'freeze' }, reply: truthIs('ledger') });
  ok('M2-5 freeze は Worker を読まずに RESV_FROZEN', w.ctx._lbResvGate().refuse.code === 'RESV_FROZEN' && w.fetched.length === 0 && stat(w).frozen === 1);
  const w2 = world({ ready: true, props: { LB_RESV_MODE: 'd1', LB_RESV_CUTOVER: JSON.stringify({ dir: 'd1', step: 'done' }) } });
  ok('M2-6 d1 は ledger の確かめをしない', w2.ctx._lbResvGate().mode === 'd1' && w2.fetched.length === 0);
}
// M3
{
  const w = world({ reply: truthIs('ledger') });
  ok('M3-1 ledger なら R は通す', w.ctx._lbResvRefuseUnlessLedger() === null);
  const w2 = world({ ready: true, props: { LB_RESV_MODE: 'd1', LB_RESV_CUTOVER: JSON.stringify({ dir: 'd1', step: 'done' }) } });
  ok('M3-2 ★d1 なら R は TRUTH_D1・数える', w2.ctx._lbResvRefuseUnlessLedger().code === 'TRUTH_D1' && stat(w2).refused_r === 1);
  const w3 = world({ props: { LB_RESV_MODE: 'freeze' } });
  ok('M3-3 freeze なら R は RESV_FROZEN', w3.ctx._lbResvRefuseUnlessLedger().code === 'RESV_FROZEN');
  let threw = '';
  try { w2.ctx._lbResvRequireLedger('runX'); } catch (e) { threw = e.message; }
  ok('M3-4 例外の版は関数名とコードを出して止める', /runX/.test(threw) && /TRUTH_D1/.test(threw));
}
// M4
{
  const w = world({ reply: { http: 409, body: { success: false, code: 'SLOT_TAKEN' } } });
  const r = w.ctx._lbResvConfirm({ opId: 'G1' });
  ok('M4-1 ★断りは送り直さない・コードを返す', r.ok === false && r.code === 'SLOT_TAKEN' && w.fetched.length === 1 && /\/resv\/confirm$/.test(w.fetched[0].url));
  const w2 = world({ reply: { http: 200, body: { success: true, code: 'OK', reservations: [] } } });
  ok('M4-2 OK は body を返す', w2.ctx._lbResvConfirm({ opId: 'G1' }).ok === true && w2.fetched.length === 1);
  const w3 = world({ reply: (u, i) => (i < 2 ? { http: 502, body: 'bad gateway' } : { http: 200, body: { success: true } }) });
  ok('M4-3 ★分からない（5xx）は同じ要求で送り直す', w3.ctx._lbResvConfirm({ opId: 'G1' }).ok === true && w3.fetched.length === 3
     && w3.fetched.every((f) => f.body.opId === 'G1'));
  const w4 = world({ reply: { throw: true } });
  const r4 = w4.ctx._lbResvConfirm({ opId: 'G1' });
  ok('M4-4 ★送り直しが尽きたら OUTCOME_PENDING・1＋SYNC_RESEND 回まで・数える', r4.code === 'OUTCOME_PENDING' && w4.fetched.length === 1 + RESV_RETRY.SYNC_RESEND && stat(w4).outcome_pending === 1);
  const w5 = world({ reply: { http: 500, body: { success: false, code: 'INTERNAL' } } });
  ok('M4-5 ★5xx の success:false は断りでなく分からない（送り直す）', w5.ctx._lbResvConfirm({ opId: 'G1' }).code === 'OUTCOME_PENDING' && w5.fetched.length === 3);
  const w6 = world({ props: { EDGE_URL: null } });
  ok('M4-6 送り先が無い＝分からない（書かない側）', w6.ctx._lbResvConfirm({ opId: 'G1' }).code === 'OUTCOME_PENDING');
  const w7 = world({ reply: { http: 200, body: { success: true } } });
  w7.ctx._lbResvVoid('G9');
  ok('M4-7 void は /resv/void に opId', /\/resv\/void$/.test(w7.fetched[0].url) && w7.fetched[0].body.opId === 'G9');
}
// M5
{
  const w = world();
  const R = w.ctx.LB_RESV_RETRY;
  ok('M5-1 ★回数の表が Worker の RESV_RETRY と同じ', R.SYNC_RESEND === RESV_RETRY.SYNC_RESEND && R.DECIDE_LEASE_MS === RESV_RETRY.DECIDE_LEASE_MS
     && R.DECIDE_MAX === RESV_RETRY.DECIDE_MAX && R.APPLY_LEASE_MS === RESV_RETRY.APPLY_LEASE_MS && R.APPLY_MAX === RESV_RETRY.APPLY_MAX
     && R.LONG_RETRIES === RESV_RETRY.LONG_RETRIES, JSON.stringify(R));
}
// M6
{
  const w = world({ reply: truthIs('ledger') });
  ok('M6-1 freeze はいつでも', w.ctx.lbResvModeSet('freeze').success === true && w.props.LB_RESV_MODE === 'freeze');
  ok('M6-2 ledger は Worker が ledger で記録が許すとき', w.ctx.lbResvModeSet('ledger').success === true && w.props.LB_RESV_MODE === 'ledger');
  ok('M6-3 ★d1 は Worker が ledger なら断る', w.ctx.lbResvModeSet('d1').code === 'TRUTH_DIFFERS' && w.props.LB_RESV_MODE === 'ledger');
  const w2 = world({ reply: truthIs('ledger'), props: { LB_RESV_MODE: 'freeze', LB_RESV_CUTOVER: JSON.stringify({ dir: 'd1', step: 'done' }) } });
  ok('M6-4 ★記録が d1 なら ledger に戻せない（戻しは手順だけ）', w2.ctx.lbResvModeSet('ledger').code === 'CUTOVER_RECORD' && w2.props.LB_RESV_MODE === 'freeze');
  ok('M6-5 知らない値は BAD_MODE', w.ctx.lbResvModeSet('on').code === 'BAD_MODE');
}
// M7 数に個人情報を書かない（コードの名前と件数だけ）
{
  const w = world({ reply: { throw: true } });
  w.ctx._lbResvConfirm({ opId: 'G1', customerId: 'C9999' });
  ok('M7-1 数はコードと件数だけ', !/C9999|G1/.test(w.props.LB_RESV_STAT || ''));
}

// M8 GAS の全ファイルで、関数・大文字の変数の名前が重ならない（GAS は1つの大域＝後に読まれた方が黙って勝つ。2026-12-17 _lbResvPost が S2 の同名と重なった）
{
  const { readdirSync } = await import('node:fs');
  const seen = {}, dup = [];
  for (const f of readdirSync(join(ROOT, 'gas')).filter((x) => x.endsWith('.js'))) {
    for (const m of readFileSync(join(ROOT, 'gas', f), 'utf8').matchAll(/^(?:function\s+([\w$]+)\s*\(|var\s+([A-Z_][A-Z0-9_]*)\s*=)/gm)) {
      const n = m[1] || m[2];
      if (seen[n]) dup.push(n + '@' + seen[n] + '/' + f); else seen[n] = f;
    }
  }
  ok('M8-1 ★gas/ の大域の名前が重ならない', dup.length === 0, dup.join(', '));
}
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 S3 GAS の土台 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
