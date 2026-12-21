// 設計112b：空き枠の写し（pushToEdgeSlots）が届かなくても黙らない（2026-12-21 夜 18:13〜20:55 の再発防止）
//   実行: node worker/test/gas-edge-slots-watch.test.js
//
//   S1 入口 pushToEdgeSlots(イベント)：送れた／ロック見送り／作り直しの例外（UNKNOWN）／送信の例外（ERROR）／STALE／RECORD_FAILED を種類ごとに数える
//   S2 引数なし（手・設計42・切り替え）は tick と OPEN に触らない
//   S3 前の10分の回の OPEN が残っていれば unfinished・自分の値でなければ消さない
//   S4 ロックを持ったまま呼ばれたら書かない（溜めるだけ）
//   S5 見張り lbEdgeSlotsWatch：25分で1通・同じ古い状態は1通・1日3通・スイッチ・元栓・記録なし・失敗は次の回・役割の写しと別の通数
//   S6 日次点検 slots_push_fail／slots_tick_low／slots_push_stale・slotsOut は保持の集計に入れない
//   E  入口から：10分ごとの回が見送り続け、15分ごとの light でメールが1通
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { writeLockSrc, pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAS = process.env.GAS_DIR || join(ROOT, 'gas');
const LB = readFileSync(join(GAS, 'LineBooking.js'), 'utf8');
const PE = readFileSync(join(GAS, 'PushToEdge.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

const T0 = Date.UTC(2026, 11, 21, 9, 13);   // JST 12/21 18:13
const jst = (ms) => new Date(ms + 9 * 3600000);
function fmt(d, tz, f) {
  const j = jst(d.getTime()), p = (n) => String(n).padStart(2, '0');
  if (f === 'yyyy-MM-dd') return j.getUTCFullYear() + '-' + p(j.getUTCMonth() + 1) + '-' + p(j.getUTCDate());
  if (f === 'M/d HH:mm') return (j.getUTCMonth() + 1) + '/' + j.getUTCDate() + ' ' + p(j.getUTCHours()) + ':' + p(j.getUTCMinutes());
  return j.toISOString();
}
const EV = { triggerUid: '9999', authMode: 'FULL' };

function world(opt = {}) {
  const st = { now: T0, owner: null, freeAt: Infinity, cur: 'me', tryCalls: [], props: Object.assign({ }, opt.props || {}), order: [], mails: [] };
  class FD extends Date { constructor(...a) { if (a.length === 0) super(st.now); else super(...a); } static now() { return st.now; } }
  const lockObj = () => ({
    hasLock: () => st.owner === st.cur,
    tryLock: (ms) => {
      st.tryCalls.push(ms);
      if (st.owner === st.cur) throw new Error('REENTRANT_TRY');
      if (st.owner && st.freeAt > st.now + ms) { st.now += ms; return false; }
      if (st.owner) { st.now = Math.max(st.now, st.freeAt); st.owner = null; }
      st.owner = st.cur; st.order.push('lock'); return true;
    },
    waitLock: () => { throw new Error('not used'); },
    releaseLock: () => { if (st.owner === st.cur) { st.owner = null; st.order.push('release'); } },
  });
  const out = {
    String, Number, JSON, Math, Object, Array, RegExp, Error, isFinite, Date: FD, console,
    Logger: { log: () => {} },
    LockService: { getScriptLock: lockObj },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in st.props ? st.props[k] : null),
      setProperty: (k, v) => { st.order.push('set:' + k + (st.owner === st.cur ? ':LOCKED' : '')); st.props[k] = String(v); },
      deleteProperty: (k) => { st.order.push('del:' + k); delete st.props[k]; },
    }) },
    Utilities: { formatDate: fmt, sleep: (ms) => { st.now += ms; } },
    GmailApp: { sendEmail: (to, sub, body) => { if (opt.mailThrow) throw new Error('mail boom'); st.mails.push({ to, sub, body, at: st.now }); } },
    _lbAlertEmail: () => 'owner@example.invalid',
    _edgeEnabled: () => opt.edgeOff ? false : true,
    _edgeProp: () => null,
    buildAndCacheSlots: () => { st.now += opt.buildMs == null ? 50000 : opt.buildMs; if (opt.buildThrow) throw new Error('Calendar boom'); out.LB_SLOTS_BUILT_AT_LOCAL = st.now; return [{ trainerId: 't1' }]; },
    LB_SLOTS_BUILT_AT_LOCAL: 0, LB_SLOTS_READ_START_LOCAL: 0,
    _pushToEdgeSlotsImpl: () => { st.now += 2000; st.order.push('body:slots'); if (opt.implThrow) throw new Error('impl boom'); return opt.implRes === undefined ? '3件中3件を書込' : opt.implRes; },
    _lbContractStatusUpgrade: () => {}, _edgeHealJobTrigger: () => {}, lbDwPullBehind: () => {}, lbDualWriteDrain: () => {},
    lbSquadBeat: () => {}, lbTrialPushRows: () => {}, pushToEdgeAll: () => {}, lbEdgeRolesWatch: () => 'fresh',
  };
  const ctx = new Proxy(out, {
    has: () => true,
    get: (t, k) => {
      if (k in t) return t[k];
      if (typeof k === 'symbol' || k in globalThis) return globalThis[k];
      const f = function () { return undefined; }; t[k] = f; return f;
    },
  });
  vm.createContext(ctx);
  let src = "var LB_EDGE_SKIP_PROP = 'LB_EDGE_LOCK_SKIPS';\nvar LB_EDGE_BUILD = '2026-12-21m テスト';\nvar _EDGE_PUSH_TALLY = null;\nvar _EJ_IN_RUN = false;\nvar _EDGE_LCTX = null;\n";
  src += writeLockSrc(LB) + pluckFn(LB, 'lbLockCountDailyCheck');
  src += ['LB_EDGE_KINDS', 'LB_PUSH_YIELD', 'LB_PUSH_YIELD_EX', 'LB_EDGE_RETRY_MS', 'LB_EDGE_ROLES'].map((n) => pluckVar(PE, n)).join('');
  src += (PE.match(/\nvar LB_SLOTS_PUSHED_AT_PROP = '[A-Z_]+';/) || [''])[0] + '\n';
  try { src += pluckVar(PE, 'LB_SLOTS_OUT'); } catch (e) { /* 反映前の版（赤を確かめるとき） */ }
  const fns = ['_edgeKindOf', '_edgeNestedPrefix', '_edgeTallyKey', '_edgeTallyRun', '_edgeTallySkip', '_edgePushFlush', '_edgeRecordLockSkip',
    '_edgeYieldOn', '_edgeSegClose', '_edgeTallyYieldRun', '_edgeTallyRetry', '_edgeLocked', 'pushToEdgeSlots', 'pushToEdgeLight',
    '_edgeSlotsOutcome', '_edgeSlotsTickOpen', '_edgeSlotsNoteOut', 'lbEdgeSlotsWatch'];
  for (const n of fns) { try { src += pluckFn(PE, n) + '\n'; } catch (e) { /* 無い関数は身代わり */ } }
  vm.runInContext(src, ctx);
  const run = (fn) => { try { return { r: fn() }; } catch (e) { return { e }; } };
  const rec = () => { try { const o = JSON.parse(st.props.LB_EDGE_PUSH_COUNT || '{}'); return o[Object.keys(o).sort().pop()] || {}; } catch (e) { return null; } };
  const other = (holdMs) => { st.owner = 'other'; st.freeAt = st.now + holdMs; };
  return { ctx, st, run, rec, other };
}

console.log('=== S1 結果を種類ごとに数える（10分の回） ===');
{
  const w = world();
  const r = w.run(() => w.ctx.pushToEdgeSlots(EV));
  const so = w.rec().slotsOut || {};
  ok('S1-1 送れた → sent=1・tick=1・戻り値はそのまま', r.r === '3件中3件を書込' && so.sent === 1 && so.tick === 1 && !so.unfinished, JSON.stringify(r) + JSON.stringify(w.rec()));
  ok('S1-2 最後の結果 LB_SLOTS_LAST_OUT＝sent|時刻|全体|作り直し', /^sent\|\d+\|52000\|50000$/.test(w.st.props.LB_SLOTS_LAST_OUT || ''), w.st.props.LB_SLOTS_LAST_OUT);
  ok('S1-3 作り直しの最長・全体の最長', so.buildMax === 50000 && so.runMax === 52000, JSON.stringify(so));
  ok('S1-4 OPEN は最後に消える', !('LB_SLOTS_TICK_OPEN' in w.st.props), JSON.stringify(w.st.props));
  ok('S1-5 書くのはロックを放した後', !w.st.order.includes('set:LB_EDGE_PUSH_COUNT:LOCKED'), w.st.order.join(','));

  const s = world(); s.other(10 * 60000);
  const rs = s.run(() => s.ctx.pushToEdgeSlots(EV));
  const sr = s.rec();
  ok('S1-6 ★ロック見送り → LOCK_SKIP・slots.skip=1・slotsOut の失敗の数は増やさない・LAST_OUT=skip', rs.r === 'LOCK_SKIP' && (sr.slots || {}).skip === 1 && !(sr.slotsOut || {}).sErr && (sr.slotsOut || {}).tick === 1 && /^skip\|/.test(s.st.props.LB_SLOTS_LAST_OUT || ''), JSON.stringify(sr) + s.st.props.LB_SLOTS_LAST_OUT);

  const b = world({ buildThrow: true, implRes: 'UNKNOWN_SNAPSHOT' });
  b.run(() => b.ctx.pushToEdgeSlots(EV));
  const bo = b.rec().slotsOut || {};
  ok('S1-7 ★作り直しの例外 → buildFail=1・sUnknown=1', bo.buildFail === 1 && bo.sUnknown === 1 && !bo.sent, JSON.stringify(bo));

  const e = world({ implRes: 'ERROR' });
  e.run(() => e.ctx.pushToEdgeSlots(EV));
  ok('S1-8 送信の失敗（ERROR）→ sErr=1', (e.rec().slotsOut || {}).sErr === 1, JSON.stringify(e.rec()));
  const t = world({ implRes: 'STALE_SNAPSHOT' });
  t.run(() => t.ctx.pushToEdgeSlots(EV));
  ok('S1-9 STALE → sStale（失敗には数えない）', (t.rec().slotsOut || {}).sStale === 1 && !(t.rec().slotsOut || {}).sErr);
  const f = world({ implRes: 'RECORD_FAILED' });
  f.run(() => f.ctx.pushToEdgeSlots(EV));
  ok('S1-10 RECORD_FAILED → sRecFail', (f.rec().slotsOut || {}).sRecFail === 1);
  const x = world({ implThrow: true });
  const rx = x.run(() => x.ctx.pushToEdgeSlots(EV));
  ok('S1-11 本体の例外も数える（sErr）・例外はそのまま外へ・OPEN は消える', rx.e && (x.rec().slotsOut || {}).sErr === 1 && !('LB_SLOTS_TICK_OPEN' in x.st.props), JSON.stringify(x.rec()));
  ok('S1-12 純粋な分類', w.ctx._edgeSlotsOutcome(12) === 'sent' && w.ctx._edgeSlotsOutcome('0件') === 'sent' && w.ctx._edgeSlotsOutcome(undefined) === 'skip' && w.ctx._edgeSlotsOutcome('なにか') === 'err');
}

console.log('=== S2 引数なしは tick と OPEN に触らない ===');
{
  const w = world();
  w.run(() => w.ctx.pushToEdgeSlots());
  const so = w.rec().slotsOut || {};
  ok('S2-1 手・設計42 の呼び出し → sent は数える・tick なし', so.sent === 1 && !so.tick, JSON.stringify(so));
  ok('S2-2 OPEN を書かない', !w.st.order.some((o) => /LB_SLOTS_TICK_OPEN/.test(o)), w.st.order.join(','));
  const v = world({ props: { LB_SLOTS_TICK_OPEN: String(T0 - 600000) } });
  v.run(() => v.ctx.pushToEdgeSlots({}));
  ok('S2-3 triggerUid の無いオブジェクトも10分の回にしない（OPEN を消さない）', v.st.props.LB_SLOTS_TICK_OPEN === String(T0 - 600000) && !(v.rec().slotsOut || {}).unfinished);
}

console.log('=== S3 終わらなかった10分の回 ===');
{
  const w = world({ props: { LB_SLOTS_TICK_OPEN: String(T0 - 600000) } });
  w.run(() => w.ctx.pushToEdgeSlots(EV));
  ok('S3-1 ★前の回の OPEN が残っていた → unfinished=1', (w.rec().slotsOut || {}).unfinished === 1, JSON.stringify(w.rec()));
  const z = world();
  z.ctx._pushToEdgeSlotsImpl = () => { z.st.props.LB_SLOTS_TICK_OPEN = String(T0 + 99999); return '1件'; };   // 途中で別の回が自分の印を書いた
  z.run(() => z.ctx.pushToEdgeSlots(EV));
  ok('S3-2 自分の値でなければ消さない', z.st.props.LB_SLOTS_TICK_OPEN === String(T0 + 99999), JSON.stringify(z.st.props));
}

console.log('=== S4 ロックを持ったまま呼ばれたら書かない ===');
{
  const w = world();
  w.st.owner = 'me';
  w.run(() => w.ctx.pushToEdgeSlots(EV));
  ok('S4-1 押し出しの記録を書かない（外側が書く）', !('LB_EDGE_PUSH_COUNT' in w.st.props), JSON.stringify(w.st.props));
  ok('S4-2 ロックの中で何も書かない（LAST_OUT も）', !w.st.order.some((o) => /:LOCKED$/.test(o) && /LB_SLOTS_LAST_OUT|LB_SLOTS_TICK_OPEN|LB_EDGE_PUSH_COUNT/.test(o)) && !('LB_SLOTS_LAST_OUT' in w.st.props), w.st.order.join(','));
}

console.log('=== S5 見張り lbEdgeSlotsWatch ===');
{
  const base = { LB_SLOTS_PUSHED_AT: String(T0), LB_SLOTS_LAST_OUT: 'skip|' + (T0 + 20 * 60000) + '|140000|50000' };
  const w = world({ props: base });
  ok('S5-1 24分は送らない', w.ctx.lbEdgeSlotsWatch(T0 + 24 * 60000) === 'fresh' && !w.st.mails.length);
  const r = w.ctx.lbEdgeSlotsWatch(T0 + 25 * 60000);
  const m = w.st.mails[0] || {};
  ok('S5-2 ★25分で1通（宛先・件名・本文：最後の時刻・結果・戻し方・版）', r === 'sent' && m.to === 'owner@example.invalid' && /空き時間の写しが 25分/.test(m.sub)
    && /12\/21 18:13/.test(m.body) && /最後の回の結果: skip/.test(m.body) && /pushToEdgeSlots を1回/.test(m.body) && /2026-12-21m/.test(m.body), JSON.stringify(m));
  ok('S5-3 同じ古い状態の2通目は送らない', w.ctx.lbEdgeSlotsWatch(T0 + 40 * 60000) === 'already' && w.st.mails.length === 1);
  w.st.props.LB_SLOTS_PUSHED_AT = String(T0 + 50 * 60000);
  ok('S5-4 送れて（印が進んで）また古くなれば次の1通', w.ctx.lbEdgeSlotsWatch(T0 + 80 * 60000) === 'sent' && w.st.mails.length === 2);
  const c = world({ props: Object.assign({}, base, { LB_EDGE_SLOTS_MAIL: '1|2026-12-21|3' }) });
  ok('S5-5 1日3通まで', c.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000) === 'capped' && !c.st.mails.length);
  const bad = world({ props: Object.assign({}, base, { LB_EDGE_SLOTS_MAIL: '1|2026-12-21|xx' }) });
  ok('S5-6 壊れた通数の記録で黙らない', bad.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000) === 'sent');
  const r2 = world({ props: Object.assign({}, base, { LB_EDGE_ROLES_MAIL: '1|2026-12-21|3' }) });
  ok('S5-7 ★役割の写しが上限でも空き枠は送る（別の通数）', r2.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000) === 'sent');
  const off = world({ props: Object.assign({}, base, { LB_EDGE_STALE_MAIL: '0' }) });
  ok('S5-8 共通のスイッチ 0 で送らない', off.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000) === 'off' && !off.st.mails.length);
  const eo = world({ props: base, edgeOff: true });
  ok('S5-9 元栓が閉じていれば送らない', eo.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000) === 'edge_off');
  const nr = world();
  ok('S5-10 記録が無ければ送らない', nr.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000) === 'no_record');
  const mf = world({ props: base, mailThrow: true });
  ok('S5-11 メールが失敗したら記録しない（次の回にもう一度）', mf.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000) === 'mail_fail' && !mf.st.props.LB_EDGE_SLOTS_MAIL);
  const op = world({ props: Object.assign({}, base, { LB_SLOTS_TICK_OPEN: '5' }) });
  op.ctx.lbEdgeSlotsWatch(T0 + 30 * 60000);
  ok('S5-12 終わっていない回があれば本文に出す', /最後まで終わっていない回/.test((op.st.mails[0] || {}).body || ''));
}

console.log('=== S6 日次点検 ===');
{
  const NOW = Date.UTC(2026, 11, 22, 1, 0);   // JST 12/22 10:00
  const w = world();
  const chk = (props) => w.ctx.lbLockCountDailyCheck(NOW, (k) => (k in props ? props[k] : null));
  const keyOf = (r) => r.map((x) => x.key + ':' + x.severity).sort().join(',');
  const pc = (o, older) => JSON.stringify(Object.assign(older ? { '2026-12-20': { slotsOut: { tick: 144 } } } : {}, { '2026-12-21': o }));
  const a = chk({ LB_EDGE_PUSH_COUNT: pc({ slots: { n: 130, skip: 9, holdMax: 2000 }, slotsOut: { sent: 125, sUnknown: 4, buildFail: 4, sErr: 1, tick: 140, unfinished: 1, buildMax: 61000, runMax: 150000, holdMax: 400000, over10Sum: 900000, thrown: 2 } }, true) });
  const f = a.find((x) => x.key === 'slots_push_fail');
  ok('S6-1 ★slots_push_fail（warn・見送り9＋分からない4＋失敗1＋終わらない1＝15）', f && f.severity === 'warn' && f.count === 15 && /ロック見送り9/.test(f.detail) && /作り直しの例外4/.test(f.detail), JSON.stringify(a));
  ok('S6-2 ★slotsOut は保持の集計に入れない（holdMax・over10Sum・thrown を入れても push_lock_over10／push_hold_long／push_thrown にならない）', !a.some((x) => /slotsOut/.test(x.detail) || /^push_(lock_over10|hold_long|thrown)$/.test(x.key)), JSON.stringify(a));
  ok('S6-3 1〜2回は info', (chk({ LB_EDGE_PUSH_COUNT: pc({ slots: { n: 143, skip: 1 }, slotsOut: { sent: 143, tick: 144 } }, true) }).find((x) => x.key === 'slots_push_fail') || {}).severity === 'info');
  const low = chk({ LB_EDGE_PUSH_COUNT: pc({ slots: { n: 100 }, slotsOut: { sent: 100, tick: 100 } }, true) });
  ok('S6-4 ★10分の回が120未満 → slots_tick_low（前の日の記録があるとき）', keyOf(low) === 'slots_tick_low:warn', keyOf(low));
  ok('S6-5 反映した日（前の日の記録なし）は鳴らさない', keyOf(chk({ LB_EDGE_PUSH_COUNT: pc({ slots: { n: 50 }, slotsOut: { sent: 50, tick: 50 } }, false) })) === '');
  const st = chk({ EDGE_PUSH_ON: '1', LB_SLOTS_PUSHED_AT: String(NOW - 26 * 60000) });
  ok('S6-6 ★いま26分古い → slots_push_stale（high）', st.some((x) => x.key === 'slots_push_stale' && x.severity === 'high' && x.count === 26), JSON.stringify(st));
  ok('S6-7 元栓が閉じていれば鳴らさない・25分以内は鳴らさない', !chk({ LB_SLOTS_PUSHED_AT: String(NOW - 60 * 60000) }).some((x) => x.key === 'slots_push_stale')
    && !chk({ EDGE_PUSH_ON: '1', LB_SLOTS_PUSHED_AT: String(NOW - 20 * 60000) }).some((x) => x.key === 'slots_push_stale'));
  ok('S6-8 何も起きていなければ空', keyOf(chk({ EDGE_PUSH_ON: '1', LB_SLOTS_PUSHED_AT: String(NOW - 60000), LB_EDGE_PUSH_COUNT: pc({ slots: { n: 144, holdMax: 2000 }, slotsOut: { sent: 144, tick: 144 } }, true) })) === '');
}

console.log('=== E 入口から：10分の回が見送り続ける → light でメール1通 ===');
{
  const w = world({ props: { LB_SLOTS_PUSHED_AT: String(T0) } });
  w.other(10 * 3600000);   // ほかが握り続ける
  for (let i = 1; i <= 6; i++) {
    w.st.now = T0 + i * 10 * 60000;
    w.run(() => w.ctx.pushToEdgeSlots(EV));
    if (i % 2 === 0) { w.st.now = T0 + i * 10 * 60000 + 5 * 60000; w.run(() => w.ctx.pushToEdgeLight()); }
  }
  ok('E-1 ★メールは1通（25分を超えた最初の light）', w.st.mails.length === 1, String(w.st.mails.length));
  ok('E-2 見送りは slots.skip に6回', (w.rec().slots || {}).skip === 6, JSON.stringify(w.rec()));
  ok('E-3 本文の最後の結果は skip', /最後の回の結果: skip/.test((w.st.mails[0] || {}).body || ''));
}

console.log(`\n${fail ? '❌' : '✅'} 設計112b 空き枠の写しの見張り 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
