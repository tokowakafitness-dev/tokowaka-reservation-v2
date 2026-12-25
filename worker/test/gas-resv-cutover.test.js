// 設計105 改訂7 切り替えのコマンド（gas/PushToEdge.js ▼設計105 改訂7 切り替えのコマンド〜▲）を入口（lbResvJob の cutover）から通す
//   実行: node worker/test/gas-resv-cutover.test.js
//   GAS は本物のソース（S3 の土台の節・切り替えのコマンドの節・lbResvJob）。重い関数（取り込み・照合・比較・owncopy・同期・二重書き）と Worker は身代わり。
//   CT-1 訓練：freeze → … → truth=d1 → 戻し → ledger で再開（何回かに分けて出し直す）
//   CT-2 本番：d1 のまま再開
//   CT-3 止める条件（始める前の確かめ・照合 ok=0・取り込みの書かなかった行・owncopy の数が違う）と、止めたときの取りやめ
//   CT-4 sync の段の通し方（実行中の印と記録の段の両方）
//   CT-5 truth の case はコマンドの外から d1 にできない
//   CT-6 6分の内：重い段は経過の上限を超えたら始めない（continue と next）
//   CT-L 作業依頼のロックを持ったまま呼ぶ sync・二重書きはロックを放さない
//   CT-W 本物の Worker：truth=d1 の後に照合を取り直せば戻せる（取り直さなければ NOT_READY）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { pluckFnFrom } from './_gas-lock-src.js';
import { makeEnv } from './karte-sqlite-env.mjs';
import worker from '../src/index.js';
import { makeGas } from './_resv-gas.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
const BASE = (LB.match(/\n\/\/ ▼設計105 S3 の土台[\s\S]*?\n\/\/ ▲設計105 S3 の土台ここまで/) || [''])[0];
const CUT = (PE.match(/\n\/\/ ▼設計105 改訂7 切り替えのコマンド[\s\S]*?\n\/\/ ▲設計105 改訂7 切り替えのコマンドここまで/) || [''])[0];
if (!BASE || !CUT) { console.log('❌ 節が見つからない'); process.exit(1); }
const JOB = pluckFnFrom(PE, 'lbResvJob');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

function world(o = {}) {
  const props = Object.assign({ EDGE_URL: 'https://edge.example', EDGE_SECRET: 'S' }, o.props || {});
  const W = { truth: 'ledger', d1ready: true, ledgerReady: true, outbox: { pending: 0, running: 0, dead: 0 }, ops: [] };
  Object.assign(W, o.worker || {});
  const calls = [], clock = { now: 1798000000000, step: o.step || 1000 };
  const own = o.own || [{ own: 5, none: 2 }];
  let ownN = 0;
  const ctx = {
    JSON, String, Number, Object, Math, Error, Array,
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { clock.now += clock.step; return clock.now; } },
    Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    UrlFetchApp: { fetch: (url, p) => {
      const path = url.replace(/^https?:\/\/[^/]+/, ''), body = JSON.parse(p.payload);
      calls.push(path + (body.to ? ':' + body.to : ''));
      let r;
      if (path === '/resv/status') r = { success: true, truth: W.truth, s3: { outbox: W.outbox, ops: W.ops } };
      else if (path === '/resv/truth' && body.to === 'd1') r = W.d1ready && W.truth === 'ledger' ? (W.truth = 'd1', { success: true }) : { success: false, code: 'NOT_READY', guard: 'READY' };
      else if (path === '/resv/truth' && body.to === 'ledger') r = W.ledgerReady && W.truth === 'd1' ? (W.truth = 'ledger', { success: true }) : { success: false, code: 'NOT_READY' };
      else r = { success: false, code: 'X' };
      return { getResponseCode: () => (r.success === false ? 409 : 200), getContentText: () => JSON.stringify(r) };
    } },
    Utilities: { formatDate: () => '2026-12-25', getUuid: () => 'u' + Math.random().toString(16).slice(2, 10) },
    _lbProp: (k) => (k in props ? props[k] : null),
    mails: [], _cache: {},
    _lbHealMail: (sub) => { ctx.mails.push(sub); return true; },
    CacheService: { getScriptCache: () => ({ get: (k) => ctx._cache[k] || null, put: (k, v) => { ctx._cache[k] = v; } }) },
    _lbResvPost: (path, b) => { const r = ctx.UrlFetchApp.fetch('https://e' + path, { payload: JSON.stringify(b) }); return JSON.parse(r.getContentText()); },
    _lbResvErrName: () => 'Error',
    _LB_RESV_LAST: null,
    seen: [],
    syncExistingReservations: () => { const g = ctx._lbResvGate(); ctx.seen.push('sync:' + (g.refuse ? g.refuse.code : g.mode)); return g.refuse || (o.syncFail ? { success: false, code: 'DUP_EVENT_IN_WINDOW' } : { success: true, synced: 1, unlinked: 0 }); },
    _q: o.queue || {},
    _lbDwReadQueue: () => ctx._q,
    lbDualWriteDrain: () => { ctx._q = {}; return { done: 1, left: 0 }; },
    lbResvExport: (a) => { ctx.seen.push('export:' + JSON.stringify(a));
      const parts = o.exportParts || 1, from = a.fromPart || 0;
      ctx._LB_RESV_LAST = from + 1 >= parts ? { kind: 'export', done: true, runId: 'R1', skipped: o.skipped || 0, rejected: 0 } : { kind: 'export', done: false, runId: 'R1', fromPart: from + 1 };
      if (o.slowExport) clock.now += o.slowExport; return ''; },
    lbResvReconcile: () => { ctx.seen.push('reconcile:' + W.truth); const v = typeof o.recOk === 'function' ? o.recOk(W) : (o.recOk == null ? 1 : o.recOk);
      ctx._LB_RESV_LAST = v === 'timeout' ? { kind: 'reconcile', ok: null, timeout: true } : { kind: 'reconcile', ok: v, missing: v ? 0 : 1, d1only: 0 };
      if (o.slowRec) clock.now += o.slowRec; return ''; },
    lbResvCompare: () => { ctx.seen.push('compare'); ctx._LB_RESV_LAST = { kind: 'compare', ok: o.cmpOk == null ? 1 : o.cmpOk }; return ''; },
    lbResvOwncopy: () => { ctx.seen.push('owncopy'); ctx._LB_RESV_LAST = { kind: 'owncopy', ok: 1, counts: own[Math.min(ownN++, own.length - 1)] }; return ''; },
    _lbRaFixRead: () => (o.fix || []),
    _lbReassignHoldMode: () => (o.hold || 'off'),
    _lbS3PickupRun: () => { ctx.seen.push('pickup'); },
  };
  vm.createContext(ctx);
  vm.runInContext(BASE + CUT + JOB, ctx);
  const job = (args) => ctx.lbResvJob(Object.assign({ resv: 'cutover', confirm: 'cutover' }, args));
  const head = (out) => { const m = String(out).split('\n')[0].match(/^CUTOVER state=(\S+) dir=(\S+) step=(\S+) truth=(\S+) mode=(\S+) frozen_min=(\d+) next=(.*)$/); return m ? { state: m[1], dir: m[2], step: m[3], truth: m[4], mode: m[5], fz: +m[6], next: m[7] } : null; };
  //   台本と同じく next のとおりに出し直す
  const runAll = (args, max = 12) => { let a = args, h, out, n = 0; do { out = job(a); h = head(out); n++; if (!h) break; if (h.state === 'continue') a = JSON.parse(h.next); } while (h && h.state === 'continue' && n < max); return { h, out, n }; };
  return { ctx, props, W, calls, job, head, runAll, clock };
}

// CT-1 訓練
{
  const w = world({ exportParts: 2 });
  const { h, out, n } = w.runAll({ to: 'd1', drill: true });
  ok('CT-1-1 訓練は ledger で終わる・受付は ledger', h && h.state === 'done' && h.dir === 'ledger' && h.mode === 'ledger' && h.truth === 'ledger', out);
  ok('CT-1-2 truth は一度 d1 になってから ledger（Worker への順）', w.calls.filter((c) => c.startsWith('/resv/truth')).join(',') === '/resv/truth:d1,/resv/truth:ledger', w.calls.join(','));
  ok('CT-1-3 ★戻す前に、truth=d1 のまま照合を取り直す', w.ctx.seen.includes('reconcile:d1') && w.ctx.seen.indexOf('reconcile:d1') > w.ctx.seen.indexOf('owncopy'), w.ctx.seen.join(','));
  ok('CT-1-4 sync は ledger として通った（印と段）', w.ctx.seen.includes('sync:ledger'), w.ctx.seen.join(','));
  ok('CT-1-5 取り込みは2回目で続きの part から', w.ctx.seen.includes('export:{"runId":"R1","fromPart":1}') && n >= 2, w.ctx.seen.join(','));
  ok('CT-1-6 記録は戻し済み（dir=ledger・done）', JSON.parse(w.props.LB_RESV_CUTOVER).step === 'done' && JSON.parse(w.props.LB_RESV_CUTOVER).dir === 'ledger');
  ok('CT-1-7 終わった後のモードは ledger（_lbResvModeOf が許す）', w.ctx._lbResvMode() === 'ledger');
}
// CT-2 本番
{
  const w = world();
  const { h, out } = w.runAll({ to: 'd1' });
  ok('CT-2-1 本番は d1 で再開', h && h.state === 'done' && h.dir === 'd1' && h.mode === 'd1' && h.truth === 'd1', out);
  ok('CT-2-2 もう一度出しても何もしない（既に切り替え済み）', w.head(w.job({ to: 'd1' })).state === 'done' && w.calls.filter((c) => c === '/resv/truth:d1').length === 1);
  ok('CT-2-3 再開の後の戻しは b_start から（freeze → 後始末 → 照合 → ledger）', (() => { const r = w.runAll({ to: 'ledger' }); return r.h.state === 'done' && r.h.mode === 'ledger' && w.ctx.seen.includes('pickup'); })());
}
// CT-3 止める条件
{
  const w = world({ worker: { truth: 'd1' } });
  const h = w.head(w.job({ to: 'd1' }));
  ok('CT-3-1 Worker が d1 なら始めない（何も書かない）', h.state === 'refused' && !('LB_RESV_CUTOVER' in w.props) && !('LB_RESV_MODE' in w.props));
  const w2 = world({ hold: 'owner' });
  ok('CT-3-2 LB_REASSIGN_HOLD が off でなければ始めない', w2.head(w2.job({ to: 'd1' })).state === 'refused' && !('LB_RESV_MODE' in w2.props));
  const w3 = world({ recOk: 0 });
  const r3 = w3.runAll({ to: 'd1', drill: true });
  ok('CT-3-3 ★照合 ok=0 で止まる・freeze のまま・truth は ledger・取りやめの案内', r3.h.state === 'stopped' && r3.h.mode === 'freeze' && r3.h.truth === 'ledger' && /取りやめ/.test(r3.out), r3.out);
  const ab = w3.runAll({ to: 'ledger' });
  ok('CT-3-4 取りやめ（to:ledger）は1回で受付を再開・truth に触れない', ab.n === 1 && ab.h.state === 'done' && ab.h.mode === 'ledger' && !w3.calls.some((c) => c === '/resv/truth:ledger'), ab.out);
  const w4 = world({ skipped: 2 });
  ok('CT-3-5 取り込みで書かなかった行があれば止まる', w4.runAll({ to: 'd1' }).h.step === 'export');
  const w5 = world({ own: [{ own: 5 }, { own: 4 }] });
  const r5 = w5.runAll({ to: 'd1' });
  ok('CT-3-6 ★⑥の直前と⑦で数が違えば truth=d1・freeze のまま止まり、戻し方を出す', r5.h.state === 'stopped' && r5.h.truth === 'd1' && r5.h.mode === 'freeze' && /照合が通れば台帳に戻して再開/.test(r5.out), r5.out);
  ok('CT-3-7 その状態から戻せる', w5.runAll({ to: 'ledger' }).h.mode === 'ledger' && w5.W.truth === 'ledger');
  const w6 = world({ fix: [{ a: 1 }] });
  ok('CT-3-8 担当替えの直し直しの記録が残れば truth に進まない', w6.runAll({ to: 'd1' }).h.step === 'truth' && w6.W.truth === 'ledger');
  const w7 = world({ worker: { outbox: { pending: 0, running: 0, dead: 1 } } });
  w7.runAll({ to: 'd1' });
  ok('CT-3-9 戻しは後始末の dead があれば止まる（truth は d1 のまま）', (() => { const r = w7.runAll({ to: 'ledger' }); return r.h.state === 'stopped' && r.h.step === 'b_pickup' && w7.W.truth === 'd1'; })());
  const w8 = world({ recOk: (W) => (W.truth === 'd1' ? 0 : 1) });
  ok('CT-3-10 ★戻しの照合が ok=0 なら truth を ledger にしない', (() => { const r = w8.runAll({ to: 'd1', drill: true }); return r.h.state === 'stopped' && r.h.step === 'b_reconcile' && w8.W.truth === 'd1' && /受付は止めたまま/.test(r.out); })());
  const w9 = world({ recOk: 'timeout' });
  ok('CT-3-11 照合の時間切れは3回まで出し直してから止まる', (() => { const r = w9.runAll({ to: 'd1' }); return r.h.state === 'stopped' && w9.ctx.seen.filter((s) => s.startsWith('reconcile')).length === 3; })());
}
// CT-4 sync の段の通し方
{
  const w = world();
  w.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'sync' }); w.props.LB_RESV_MODE = 'freeze';
  ok('CT-4-1 印が無ければ freeze で断る（画面・トリガー）', w.ctx._lbResvGate().refuse.code === 'RESV_FROZEN');
  w.ctx._LB_CUTOVER_PASS = 'sync';
  ok('CT-4-2 印と段が合えば ledger', w.ctx._lbResvGate().mode === 'ledger');
  w.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'export' });
  ok('CT-4-3 ★段が sync でなければ印があっても断る', !!w.ctx._lbResvGate().refuse);
  w.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'sync' }); w.W.truth = 'd1'; w.ctx._LB_RESV_TRUTH_SEEN = null;
  ok('CT-4-4 ★Worker が d1 なら印があっても書かない', !!w.ctx._lbResvGate().refuse);
  const w2 = world();
  w2.runAll({ to: 'd1' });
  ok('CT-4-5 コマンドの後に印は残らない', w2.ctx._LB_CUTOVER_PASS === null);
}
// CT-5 truth の case
{
  const w = world();
  const out = w.ctx.lbResvJob({ resv: 'truth', confirm: 'd1' });
  ok('CT-5-1 ★truth の case は d1 にしない（Worker を呼ばない）', /断りました/.test(out) && w.W.truth === 'ledger' && !w.calls.some((c) => c.startsWith('/resv/truth')));
  ok('CT-5-2 confirm が無ければ何もしない', w.head(w.ctx.lbResvJob({ resv: 'cutover', to: 'd1' })).state === 'refused' && !('LB_RESV_MODE' in w.props));
}
// CT-6 6分の内
{
  const w = world({ slowRec: 200000 });
  const h1 = w.head(w.job({ to: 'd1' }));
  ok('CT-6-1 ★照合が200秒かかったら、比較（上限180秒）を同じ実行で始めず continue と next を返す', h1.state === 'continue' && h1.step === 'compare' && JSON.parse(h1.next).to === 'd1', JSON.stringify(h1));
  const r = w.runAll(JSON.parse(h1.next));
  ok('CT-6-2 next で出し直すと比較から続けて d1 で再開', r.h.state === 'done' && r.h.mode === 'd1' && w.ctx.seen.filter((x) => x.startsWith('reconcile')).length === 1, r.out);
  //   1回の実行で使った時間：身代わりの時計で、どの実行も 6 分（360秒）未満
  const w2 = world({ slowRec: 210000, slowExport: 200000 });
  let maxRun = 0, a = { to: 'd1', drill: true }, hh;
  for (let i = 0; i < 15; i++) { const s = w2.clock.now; const o = w2.job(a); hh = w2.head(o); maxRun = Math.max(maxRun, w2.clock.now - s); if (hh.state !== 'continue') break; a = JSON.parse(hh.next); }
  ok('CT-6-3 ★重い段が遅くても、どの実行も6分未満', maxRun < 360000 && hh.state === 'done', 'max=' + maxRun + ' ' + JSON.stringify(hh));
  const w3 = world();
  w3.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'reconcile', tok: 'zzz' });
  w3.props.LB_RESV_MODE = 'freeze';
  const origSet = w3.ctx.PropertiesService.getScriptProperties;
  //   別の実行が途中で記録を進めた（印が変わった）＝止まる
  let first = true;
  w3.ctx.lbResvReconcile = () => { if (first) { first = false; w3.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'compare', tok: 'other' }); } w3.ctx._LB_RESV_LAST = { kind: 'reconcile', ok: 1 }; return ''; };
  ok('CT-6-4 ★記録の印が別の実行に変わっていたら進めない', w3.head(w3.job({ to: 'd1' })).state === 'stopped' && JSON.parse(w3.props.LB_RESV_CUTOVER).tok === 'other');
  void origSet;
}
// CT-8 止めたままの見張り
{
  const w = world();
  const T = 1798000000000;
  ok('CT-8-1 止めていなければ何もしない', w.ctx.lbResvFreezeWatch(T) === 'not_frozen' && w.ctx.mails.length === 0);
  w.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'reconcile', frozenAt: T }); w.props.LB_RESV_MODE = 'freeze';
  ok('CT-8-2 90分までは知らせない', w.ctx.lbResvFreezeWatch(T + 90 * 60000) === 'young' && w.ctx.mails.length === 0);
  ok('CT-8-3 ★90分を超えたらメール（abort の1本を添える）', w.ctx.lbResvFreezeWatch(T + 91 * 60000) === 'mailed' && w.ctx.mails.length === 1 && /91分/.test(w.ctx.mails[0]));
  ok('CT-8-4 同じ15分の2回目はキャッシュで止め、その後は6時間まで送らない', w.ctx.lbResvFreezeWatch(T + 95 * 60000) === 'sent' && w.ctx.lbResvFreezeWatch(T + 106 * 60000) === 'wait' && w.ctx.lbResvFreezeWatch(T + 300 * 60000) === 'wait' && w.ctx.mails.length === 1);
  ok('CT-8-4b 6時間後にもう1通', w.ctx.lbResvFreezeWatch(T + (90 + 360 + 1) * 60000) === 'mailed' && w.ctx.mails.length === 2);
  ok('CT-8-5 ★見張りはモードも記録も変えない', w.props.LB_RESV_MODE === 'freeze' && JSON.parse(w.props.LB_RESV_CUTOVER).step === 'reconcile');
  const w2 = world();
  w2.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'reconcile', frozenAt: T }); w2.props.LB_RESV_MODE = 'freeze';
  w2.ctx.CacheService = { getScriptCache: () => { throw new Error('cache'); } };
  ok('CT-8-7 ★キャッシュが使えなくても、90分を超えた最初の15分に1通だけ', w2.ctx.lbResvFreezeWatch(T + 95 * 60000) === 'mailed' && w2.ctx.lbResvFreezeWatch(T + 110 * 60000) === 'wait' && w2.ctx.mails.length === 1);
  const w4 = world();
  w4.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'reconcile', frozenAt: T }); w4.props.LB_RESV_MODE = 'freeze';
  w4.ctx.CacheService = { getScriptCache: () => ({ get: () => null, put: () => { throw new Error('put'); } }) };
  ok('CT-8-9 ★キャッシュに書けなくても15分ごとには送らない（関門② 再）', w4.ctx.lbResvFreezeWatch(T + 92 * 60000) === 'mailed' && ['wait', 'mailed'].includes(w4.ctx.lbResvFreezeWatch(T + 104 * 60000)) && w4.ctx.lbResvFreezeWatch(T + 108 * 60000) === 'wait' && w4.ctx.lbResvFreezeWatch(T + 200 * 60000) === 'wait' && w4.ctx.mails.length <= 2);
  const w3 = world();
  w3.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'reconcile', frozenAt: T }); w3.props.LB_RESV_MODE = 'freeze';
  w3.ctx._lbHealMail = () => false;
  ok('CT-8-8 メールが送れなくても例外にしない（mail_fail）', w3.ctx.lbResvFreezeWatch(T + 95 * 60000) === 'mail_fail');
  const w5 = world();
  w5.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'reconcile', frozenAt: T }); w5.props.LB_RESV_MODE = 'freeze';
  ok('CT-8-10 ★15分ごとの実行が時計に揃っても（90分ちょうど→105分）窓を逃さない', w5.ctx.lbResvFreezeWatch(T + 90 * 60000) === 'young' && w5.ctx.lbResvFreezeWatch(T + 105 * 60000) === 'mailed'
     && w5.ctx.lbResvFreezeWatch(T + 120 * 60000) === 'wait' && w5.ctx.lbResvFreezeWatch(T + (90 + 360 + 15) * 60000) === 'mailed' && w5.ctx.mails.length === 2);
  ok('CT-8-6 pushToEdgeLight が見張りを呼ぶ', /\n  try \{ lbResvFreezeWatch\(\); \}/.test(pluckFnFrom(PE, 'pushToEdgeLight')));
}
// CT-L ロックを放さない
{
  const mk = (held) => {
    const log = [];
    const lock = { hasLock: () => held, tryLock: () => { log.push('try'); return true; }, releaseLock: () => log.push('release') };
    const c = { LockService: { getScriptLock: () => lock }, LB_DW: { LOCK_WAIT_MS: 1 }, SETTINGS: { TIMEZONE: 'Asia/Tokyo' }, _lbResvGate: () => ({ refuse: { success: false, code: 'RESV_FROZEN' } }) };
    vm.createContext(c);
    vm.runInContext(pluckFnFrom(PE, '_lbDwLocked') + pluckFnFrom(LB, 'syncExistingReservations'), c);
    return { c, log };
  };
  const a = mk(true); a.c._lbDwLocked(() => 1); a.c.syncExistingReservations();
  ok('CT-L-1 ★持っているときは取らず・放さない（二重書き・同期）', a.log.length === 0, a.log.join(','));
  const b = mk(false); b.c._lbDwLocked(() => 1); b.c.syncExistingReservations();
  ok('CT-L-2 持っていなければ今までどおり取って放す', b.log.join(',') === 'try,release,try,release', b.log.join(','));
}
// CT-W 本物の Worker
async function post(env, path, body, now) {
  const real = Date.now; if (now) Date.now = () => now;
  try {
    const res = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': 's' }, body: JSON.stringify(body) }), env, {});
    return Object.assign({ _status: res.status }, await res.json());
  } finally { Date.now = real; }
}
{
  const env = makeEnv(); env.SHARED_SECRET = 's'; const db = env._db;
  const now = Date.now(), fp = 'b'.repeat(64);
  await post(env, '/resv/import', { runId: 'RUNDDDDD', start: true }, now);
  await post(env, '/resv/import', { runId: 'RUNDDDDD', final: true, srcFp: fp, ledgerRows: 0, counts: {} }, now + 1);
  db.prepare('INSERT OR REPLACE INTO calendar_active (id, generation, checked_at) VALUES (1, 42, 1)').run();
  const rev = () => db.prepare('SELECT data_rev FROM booking_meta').get().data_rev;
  const chk = (k, at) => post(env, '/resv/check', { kind: k, runId: 'RUNDDDDD', dataRev: rev(), seqStart: 1, seqEnd: 1, fpStart: fp, fpEnd: fp, calGen: 42, nTotal: 3, counts: k === 'owncopy' ? { own: 1 } : { match: 3 } }, at);
  for (const k of ['reconcile', 'compare', 'owncopy']) await chk(k, now + 2);
  ok('CT-W-1 truth=d1', (await post(env, '/resv/truth', { to: 'd1' }, now + 3)).success);
  ok('CT-W-2 照合を取り直す前の戻しは NOT_READY', (await post(env, '/resv/truth', { to: 'ledger' }, now + 4)).code === 'NOT_READY');
  const c2 = await chk('reconcile', now + 5);
  ok('CT-W-3 ★truth=d1 の間も照合を保存できる（SQL_CHECK_READY は truth を見ない）', c2.success && c2.ok === 1, JSON.stringify(c2));
  ok('CT-W-4 ★取り直した後は戻せる', (await post(env, '/resv/truth', { to: 'ledger' }, now + 6)).success);
  ok('CT-W-5 戻した後は取り込みを受ける（次の切り替えの取り込み）', (await post(env, '/resv/import', { runId: 'RUNEEEEE', start: true }, now + 7)).success);
}

// CT-7 関門② の直し
{
  const w = world();
  w.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'ledger', step: 'b_reconcile', drill: true, tok: null }); w.props.LB_RESV_MODE = 'freeze';
  const h = w.head(w.job({ to: 'd1', drill: true }));
  ok('CT-7-1 ★訓練の戻しの途中に to:d1 が来ても進めない（ledger で再開しない）', h.state === 'stopped' && w.props.LB_RESV_MODE === 'freeze' && !w.calls.some((c) => c.startsWith('/resv/truth')), JSON.stringify(h));
  const w2 = world();
  w2.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'sync', tok: null }); w2.props.LB_RESV_MODE = 'ledger';
  w2.runAll({ to: 'd1' });
  ok('CT-7-2 続きの実行は段を進める前にモードの値を freeze に書き直す', w2.ctx.seen[0] === 'sync:ledger' && w2.props.LB_RESV_MODE === 'd1');
  const sent = [];
  const fake = { urlFetchApp: () => ({ fetch: (url, opt) => { const path = url.replace(/^https?:\/\/[^/]+/, ''), b = JSON.parse(opt.payload); sent.push({ path, b });
    const r = path === '/resv/compare-calc' ? { success: true, runId: 'RUNX', dataRev: 1, nTotal: 99999, counts: { match: 20 }, next: b.offset + 20 }
      : path === '/resv/check' ? { success: true, ok: b.counts.not_compared ? 0 : 1, counts: b.counts } : { success: false, code: 'X' };
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify(r) }; } }) };
  const g = makeGas({ ledger: [], tc: [], cn: [], cals: {}, seq: 1 }, fake);
  g.ctx.lbResvCompare({});
  const chk = sent.find((x) => x.path === '/resv/check');
  const w3 = world({ worker: { truth: 'd1' } });
  w3.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'verify' }); w3.props.LB_RESV_MODE = 'freeze';
  ok('CT-7-4 ★⑦の前（verify の段）に lbResvModeSet で d1 を開けない', w3.ctx.lbResvModeSet('d1').code === 'CUTOVER_RECORD' && w3.props.LB_RESV_MODE === 'freeze');
  w3.props.LB_RESV_CUTOVER = JSON.stringify({ dir: 'd1', step: 'done' });
  ok('CT-7-5 終わった後なら開ける（食い違いで freeze に倒れた後の戻し）', w3.ctx.lbResvModeSet('d1').success === true);
  ok('CT-7-3 ★比較が上限（500回）で打ち切られたら ok にしない', chk && chk.b.counts.not_compared >= 1 && g.ctx._LB_RESV_LAST.ok === 0, JSON.stringify(chk && chk.b.counts));
}

console.log(`${fail ? '❌' : '✅'} gas-resv-cutover: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
