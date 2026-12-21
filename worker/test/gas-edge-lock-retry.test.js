// 設計112：写しの押し出しがロックで見送られ続けても黙らない（2026-12-21 本番の障害の再発防止）
//   実行: node worker/test/gas-edge-lock-retry.test.js
//
//   R1 5秒では空かず取り直しの間に空いた → 本体が走る・retry/retryGot・見送りに数えない（all・fullSync は55秒・home は25秒）
//   R2 取り直しでも空かない → 見送り・skip・retry。2回目の tryLock の例外も見送りで数える
//   R3 役割の写しの時刻 LB_EDGE_ROLES_AT：trainers と customers が両方送れた回だけ・ロックを持つ間に・新しいときだけ・lost は書かない・入れ子も書く・fullSync も
//   R4 見張り lbEdgeRolesWatch：25分で1通・同じ古い状態は1通・1日3通・止めるスイッチ・記録なし・メールの失敗は次の回に
//   R5 入れ子は取り直さない・slots は取り直さない
//   R6 設計100 の文脈の runT0 は待ち始め
//   R7 日次点検 push_lock_skip／push_roles_stale／push_roles_never／light_run_long／write_lock_hold_long
//   R8 書き込みの保持：取って放すまで・入れ子は包まない・2回放しても1回・hasLock は本物・pickup は放した直後に書く
//   E  入口から：pushToEdgeLight で 12/21 の形（2回続けて見送り）を通すとメールが1通出る
//   ★LockService の身代わりは時刻を進める：tryLock(ms) は持ち主が freeAt までに放すなら、その時刻まで進めて取る。放さなければ ms 進めて偽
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

const T0 = Date.UTC(2026, 11, 21, 4, 29);   // JST 12/21 13:29
const jst = (ms) => new Date(ms + 9 * 3600000);
function fmt(d, tz, f) {
  const j = jst(d.getTime()), p = (n) => String(n).padStart(2, '0');
  if (f === 'yyyy-MM-dd') return j.getUTCFullYear() + '-' + p(j.getUTCMonth() + 1) + '-' + p(j.getUTCDate());
  if (f === 'M/d HH:mm') return (j.getUTCMonth() + 1) + '/' + j.getUTCDate() + ' ' + p(j.getUTCHours()) + ':' + p(j.getUTCMinutes());
  return j.toISOString();
}

function world(opt = {}) {
  const st = { now: T0, owner: null, freeAt: Infinity, cur: 'me', tryCalls: [], props: Object.assign({}, opt.props || {}), order: [], mails: [], pushed: [], ctxSeen: null };
  class FD extends Date { constructor(...a) { if (a.length === 0) super(st.now); else super(...a); } static now() { return st.now; } }
  const lockObj = () => ({
    __raw: true,
    hasLock: () => st.owner === st.cur,
    tryLock: (ms) => {
      st.tryCalls.push(ms);
      if (opt.tryThrowAt === st.tryCalls.length) throw new Error('Lock service boom');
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
      deleteProperty: (k) => { delete st.props[k]; },
    }) },
    Utilities: { formatDate: fmt, sleep: (ms) => { st.now += ms; } },
    GmailApp: { sendEmail: (to, sub, body) => { if (opt.mailThrow) throw new Error('mail boom'); st.mails.push({ to, sub, body, at: st.now }); } },
    _lbAlertEmail: () => 'owner@example.invalid',
    _edgeEnabled: () => true,
    _edgeProp: (k) => (k === 'LB_PUSH_YIELD' ? (opt.yieldOn ? '1' : null) : null),
    _edgePushRowsF: (kind) => {
      st.now += opt.stepMs == null ? 3000 : opt.stepMs;
      st.pushed.push(kind);
      if (opt.failKinds && opt.failKinds.includes(kind)) throw new Error('ingest ' + kind + ' が失敗（HTTP 503）');
      if (opt.loseAfter === kind && out._EDGE_LCTX_peek) out._EDGE_LCTX_peek();
      return '1件中1件を書込';
    },
    _edgeCustomers: () => [], _edgeTrainers: () => [], _edgeCustomersForPush: () => [], _edgeRecurring: () => [],
    _edgeWithSheetCache: (f) => f(), _edgeCalcContracts: () => [], _edgeCalcReservations: () => [], _edgeOpening: () => [],
    _edgePushPaySnapshot: () => 'x', _edgePayStat: () => {}, _edgeBodyRows: () => [],
    _pushToEdgeHomeImpl: () => { st.now += 2000; st.order.push('body:home'); return { ok: true, result: 1 }; },
    _pushToEdgeSlotsImpl: () => { st.now += 2000; st.order.push('body:slots'); return 1; },
    buildAndCacheSlots: () => [], _edgeMaybeShadowSweep: () => {},
    _lbContractStatusUpgrade: () => {}, _edgeHealJobTrigger: () => {}, lbDwPullBehind: () => {}, lbDualWriteDrain: () => {},
    lbSquadBeat: () => {}, lbTrialPushRows: () => {},
    adv: (ms) => { st.now += ms; },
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
  let src = "var LB_EDGE_SKIP_PROP = 'LB_EDGE_LOCK_SKIPS';\nvar LB_EDGE_BUILD = '2026-12-21k テスト';\nvar _EDGE_PUSH_TALLY = null;\nvar _EJ_IN_RUN = false;\nvar _EDGE_LCTX = null;\n";
  src += writeLockSrc(LB) + pluckFn(LB, 'lbLockCountDailyCheck');
  src += ['LB_EDGE_KINDS', 'LB_PUSH_YIELD', 'LB_PUSH_YIELD_EX'].map((n) => pluckVar(PE, n)).join('');
  try { src += ['LB_EDGE_RETRY_MS', 'LB_EDGE_ROLES'].map((n) => pluckVar(PE, n)).join(''); } catch (e) { /* 反映前の版（赤を確かめるとき） */ }
  const fns = ['_edgeKindOf', '_edgeNestedPrefix', '_edgeTallyKey', '_edgeTallyRun', '_edgeTallySkip', '_edgePushFlush', '_edgeRecordLockSkip',
    '_edgeYieldOn', '_edgeSegClose', '_edgeUnlockedRun', '_edgeYield', '_edgeStepTally', '_edgeTallyYieldRun',
    '_edgeTallyRetry', '_edgeRolesNote', 'lbEdgeRolesWatch', '_edgeLightRunNote',
    '_edgeLocked', 'pushToEdgeAll', 'pushToEdgeFullSync', 'pushToEdgeHome', 'pushToEdgeSlots', 'pushToEdgeLight', '_pushToEdgeAllImpl'];
  for (const n of fns) { try { src += pluckFn(PE, n) + '\n'; } catch (e) { /* 無い関数は身代わり（赤を確かめるとき） */ } }
  src += '\nfunction __ctx() { return _EDGE_LCTX; }\nfunction __loseLock() { if (_EDGE_LCTX) { _EDGE_LCTX.lost = true; _EDGE_LCTX.held = false; } }\n';
  vm.runInContext(src, ctx);
  out._EDGE_LCTX_peek = () => { ctx.__loseLock(); };
  const run = (fn) => { try { return { r: fn() }; } catch (e) { return { e }; } };
  const rec = (day) => { try { const o = JSON.parse(st.props.LB_EDGE_PUSH_COUNT || '{}'); const k = day || Object.keys(o).sort().pop(); return o[k] || {}; } catch (e) { return null; } };
  const other = (holdMs) => { st.owner = 'other'; st.freeAt = st.now + holdMs; };
  return { ctx, st, run, rec, other };
}

console.log('=== R1 取り直しで取れる ===');
{
  const w = world();
  w.other(20000);   // ほかが20秒握る
  const r = w.run(() => w.ctx.pushToEdgeAll(false));
  ok('R1-1 本体が走った（見送らない）', typeof r.r === 'string' && w.st.pushed.includes('trainers'), JSON.stringify(r) + w.st.order.join(','));
  ok('R1-2 ★1回目5秒・2回目55秒（all）', JSON.stringify(w.st.tryCalls) === '[5000,55000]', JSON.stringify(w.st.tryCalls));
  const a = w.rec().all || {};
  ok('R1-3 retry=1・retryGot=1・skip なし・n=1', a.retry === 1 && a.retryGot === 1 && !a.skip && a.n === 1, JSON.stringify(a));
  ok('R1-4 LB_EDGE_LOCK_SKIPS は増えない', !w.st.props.LB_EDGE_LOCK_SKIPS, w.st.props.LB_EDGE_LOCK_SKIPS);
  ok('R1-5 waitMax は2回の待ちの合計（20秒）', a.waitMax === 20000, JSON.stringify(a));
  const h = world(); h.other(20000);
  h.run(() => h.ctx.pushToEdgeHome());
  ok('R1-6 ★home は25秒で取り直す', JSON.stringify(h.st.tryCalls) === '[5000,25000]' && h.st.order.includes('body:home'), JSON.stringify(h.st.tryCalls));
  const f = world(); f.other(20000);
  f.run(() => f.ctx.pushToEdgeFullSync());
  ok('R1-7 fullSync も55秒', JSON.stringify(f.st.tryCalls) === '[5000,55000]' && (f.rec().fullSync || {}).retryGot === 1, JSON.stringify(f.st.tryCalls));
  const q = world(); q.other(3000);
  q.run(() => q.ctx.pushToEdgeAll(false));
  ok('R1-8 5秒の間に空けば取り直さない（retry なし）', JSON.stringify(q.st.tryCalls) === '[5000]' && !(q.rec().all || {}).retry, JSON.stringify(q.st.tryCalls));
}

console.log('=== R2 取り直しでも取れない ===');
{
  const w = world();
  w.other(120000);
  const r = w.run(() => w.ctx.pushToEdgeAll(false));
  ok('R2-1 見送り（undefined・本体は走らない）', r.r === undefined && !r.e && !w.st.pushed.length, JSON.stringify(r));
  const a = w.rec().all || {};
  ok('R2-2 skip=1・retry=1・retryGot なし', a.skip === 1 && a.retry === 1 && !a.retryGot && a.n === 0, JSON.stringify(a));
  ok('R2-3 LB_EDGE_LOCK_SKIPS が増える', /^1\|/.test(w.st.props.LB_EDGE_LOCK_SKIPS || ''));
  ok('R2-4 待ったのは60秒', w.st.now - T0 === 60000, String(w.st.now - T0));
  const x = world({ tryThrowAt: 2 }); x.other(120000);
  const rx = x.run(() => x.ctx.pushToEdgeAll(false));
  ok('R2-5 ★2回目の tryLock の例外は見送りで数える（例外を投げない）', rx.r === undefined && !rx.e && (x.rec().all || {}).skip === 1 && (x.rec().all || {}).retry === 1, JSON.stringify(rx) + JSON.stringify(x.rec()));
  const y = world({ tryThrowAt: 1 }); y.other(120000);
  const ry = y.run(() => y.ctx.pushToEdgeAll(false));
  ok('R2-6 1回目の例外は今までどおり投げる（設計47）', ry.e && /boom/.test(String(ry.e)), JSON.stringify(ry));
}

console.log('=== R3 役割の写しの時刻 ===');
{
  const w = world();
  w.run(() => w.ctx.pushToEdgeAll(false));
  const at = Number(w.st.props.LB_EDGE_ROLES_AT || 0);
  ok('R3-1 両方送れた回は書く（trainers を送り始めた時刻）', at === T0, String(at));
  ok('R3-2 ★ロックを持っている間に書く', w.st.order.includes('set:LB_EDGE_ROLES_AT:LOCKED') && w.st.order.indexOf('set:LB_EDGE_ROLES_AT:LOCKED') < w.st.order.lastIndexOf('release'), w.st.order.join(','));
  const f = world({ failKinds: ['customers'] });
  f.run(() => f.ctx.pushToEdgeAll(false));
  ok('R3-3 ★customers が失敗した回は書かない', !f.st.props.LB_EDGE_ROLES_AT, f.st.props.LB_EDGE_ROLES_AT);
  const g = world({ failKinds: ['trainers'] });
  g.run(() => g.ctx.pushToEdgeAll(false));
  ok('R3-4 trainers が失敗した回も書かない', !g.st.props.LB_EDGE_ROLES_AT);
  const n = world({ props: { LB_EDGE_ROLES_AT: String(T0 + 999999) } });
  n.run(() => n.ctx.pushToEdgeAll(false));
  ok('R3-5 今の値より古ければ上書きしない（巻き戻さない）', n.st.props.LB_EDGE_ROLES_AT === String(T0 + 999999));
  const s = world();
  s.run(() => s.ctx.pushToEdgeFullSync());
  ok('R3-6 fullSync でも書く', Number(s.st.props.LB_EDGE_ROLES_AT || 0) === T0);
  const j = world();
  j.st.owner = 'me';   // 作業依頼がロックを持つ（入れ子）
  j.run(() => j.ctx.pushToEdgeAll(false));
  ok('R3-7 入れ子（ロックの持ち主の中）でも書く・外側のロックは持ったまま', Number(j.st.props.LB_EDGE_ROLES_AT || 0) === T0 && j.st.owner === 'me');
  const l = world({ yieldOn: true, loseAfter: 'customers' });
  l.run(() => l.ctx.pushToEdgeAll(false));
  ok('R3-8 ★設計100 でロックを失った回は書かない', !l.st.props.LB_EDGE_ROLES_AT && l.st.pushed.includes('customers'), JSON.stringify(l.st.props) + l.st.pushed);
  const e = world();
  e.run(() => e.ctx._pushToEdgeAllImpl(false, false));   // ロックを持たずに直接（エディタ）
  ok('R3-9 ロックを持たない実行は書かない', !e.st.props.LB_EDGE_ROLES_AT);
}

console.log('=== R4 見張り ===');
{
  const w = world({ props: { LB_EDGE_ROLES_AT: String(T0) } });
  const at = (min) => { w.st.now = T0 + min * 60000; return w.ctx.lbEdgeRolesWatch(); };
  ok('R4-1 24分は送らない', at(24) === 'fresh' && w.st.mails.length === 0);
  ok('R4-2 ★25分で1通', at(25) === 'sent' && w.st.mails.length === 1, JSON.stringify(w.st.mails));
  const m = w.st.mails[0] || {};
  ok('R4-3 宛先・件名・本文（最後の時刻・戻し方・版）', m.to === 'owner@example.invalid' && /25分/.test(m.sub) && /12\/21 13:29/.test(m.body) && /pushToEdgeFullSync/.test(m.body) && /権限がありません/.test(m.body) && /2026-12-21k/.test(m.body), JSON.stringify(m));
  ok('R4-4 同じ古い状態の2回目は送らない', at(40) === 'already' && w.st.mails.length === 1);
  w.st.props.LB_EDGE_ROLES_AT = String(T0 + 60 * 60000);   // 写しが戻った
  ok('R4-5 戻ったら鳴らない', at(70) === 'fresh');
  ok('R4-6 次の古い状態でまた1通', at(90) === 'sent' && w.st.mails.length === 2);
  w.st.props.LB_EDGE_ROLES_AT = String(T0 + 100 * 60000); at(130);
  w.st.props.LB_EDGE_ROLES_AT = String(T0 + 140 * 60000);
  ok('R4-7 ★1日3通まで', at(170) === 'capped' && w.st.mails.length === 3, String(w.st.mails.length));
  const off = world({ props: { LB_EDGE_ROLES_AT: String(T0), LB_EDGE_STALE_MAIL: '0' } });
  off.st.now = T0 + 30 * 60000;
  ok('R4-8 LB_EDGE_STALE_MAIL=0 なら送らない', off.ctx.lbEdgeRolesWatch() === 'off' && off.st.mails.length === 0);
  const none = world();
  ok('R4-9 記録が無ければ送らない', none.ctx.lbEdgeRolesWatch() === 'no_record' && none.st.mails.length === 0);
  const mf = world({ props: { LB_EDGE_ROLES_AT: String(T0) }, mailThrow: true });
  mf.st.now = T0 + 30 * 60000;
  ok('R4-10 メールが失敗したら印を書かない（次の回にもう一度）', mf.ctx.lbEdgeRolesWatch() === 'mail_fail' && !mf.st.props.LB_EDGE_ROLES_MAIL);
  const nd = world({ props: { LB_EDGE_ROLES_AT: String(T0), LB_EDGE_ROLES_MAIL: '1|2026-12-20|3' } });
  nd.st.now = T0 + 30 * 60000;
  ok('R4-11 前の日の3通は今日の数に入らない', nd.ctx.lbEdgeRolesWatch() === 'sent');
  const bad = world({ props: { LB_EDGE_ROLES_AT: String(T0), LB_EDGE_ROLES_MAIL: '1|2026-12-21|NaN' } });
  bad.st.now = T0 + 30 * 60000;
  ok('R4-13 ★壊れた通数の記録で黙らない（関門②）', bad.ctx.lbEdgeRolesWatch() === 'sent');
  ok('R4-12 メールに氏名・会員番号の欄が無い（数と時刻だけ）', !/C\d{3}|U[0-9a-f]{10}/.test(JSON.stringify(w.st.mails)));
}

console.log('=== R5 入れ子・slots ===');
{
  const j = world();
  j.st.owner = 'me';
  j.run(() => j.ctx.pushToEdgeAll(false));
  ok('R5-1 入れ子は tryLock を呼ばない', j.st.tryCalls.length === 0);
  const s = world(); s.other(120000);
  const r = s.run(() => s.ctx.pushToEdgeSlots());
  ok('R5-2 slots は取り直さない（90秒の1回・LOCK_SKIP）', JSON.stringify(s.st.tryCalls) === '[90000]' && r.r === 'LOCK_SKIP', JSON.stringify(s.st.tryCalls) + JSON.stringify(r));
}

console.log('=== R6 設計100 の打ち切りは待ち始めから ===');
{
  const w = world({ yieldOn: true });
  w.other(20000);
  let seen = null;
  w.ctx._edgePushRowsF = (kind) => { if (!seen) seen = w.ctx.__ctx(); w.st.pushed.push(kind); return '1件'; };
  w.run(() => w.ctx.pushToEdgeAll(false));
  ok('R6-1 ★runT0＝待ち始め（取れたのは20秒後・本体はそれより後）', seen && seen.runT0 === T0 && seen.segT0 >= T0 + 20000 && JSON.stringify(w.st.tryCalls.slice(0, 2)) === '[5000,55000]', JSON.stringify(seen && { runT0: seen.runT0, segT0: seen.segT0 }));
}

console.log('=== R7 日次点検 ===');
{
  const NOW = Date.UTC(2026, 11, 22, 1, 0);   // JST 12/22 10:00
  const Y = '2026-12-21';
  const w = world();
  const chk = (props) => w.ctx.lbLockCountDailyCheck(NOW, (k) => (k in props ? props[k] : null));
  const keyOf = (r) => r.map((x) => x.key + ':' + x.severity).sort().join(',');
  const pc = (o) => JSON.stringify({ [Y]: o });
  const a = chk({ LB_EDGE_PUSH_COUNT: pc({ all: { n: 80, skip: 12, retry: 15, retryGot: 3, holdMax: 45000 }, home: { n: 40 }, lightRun: { n: 90, runMax: 310000 } }), LB_EDGE_ROLES_AT: String(NOW - 60000) });
  const sk = a.find((x) => x.key === 'push_lock_skip');
  ok('R7-1 ★昨日の見送り → push_lock_skip（warn・12回・取り直し15・取れた3）', sk && sk.severity === 'warn' && sk.count === 12 && /all 見送り12回（取り直し15回・うち取れた3回）/.test(sk.detail), JSON.stringify(a));
  ok('R7-2 light の全体が5分超 → light_run_long', a.some((x) => x.key === 'light_run_long' && x.severity === 'warn'));
  ok('R7-3 lightRun は押し出しの保持の一覧に入れない', !a.some((x) => /lightRun/.test(x.detail)), JSON.stringify(a));
  const b = chk({ LB_EDGE_PUSH_COUNT: pc({ all: { n: 80 } }), LB_EDGE_ROLES_AT: String(NOW - 31 * 60000) });
  ok('R7-4 ★役割の写しが31分前 → push_roles_stale（high）', keyOf(b) === 'push_roles_stale:high', keyOf(b));
  ok('R7-5 30分ちょうどは鳴らさない', keyOf(chk({ LB_EDGE_PUSH_COUNT: pc({ all: { n: 80 } }), LB_EDGE_ROLES_AT: String(NOW - 30 * 60000) })) === '');
  ok('R7-6 昨日 all が走ったのに記録が無い → push_roles_never（warn）', keyOf(chk({ LB_EDGE_PUSH_COUNT: pc({ all: { n: 80 } }) })) === 'push_roles_never:warn');
  ok('R7-7 押し出しの記録も無い（反映前）は never を鳴らさない', !chk({}).some((x) => x.key === 'push_roles_never'));
  const c = chk({ LB_WRITE_LOCK_COUNT: pc({ reserve: { n: 9, busy: 0, holdMax: 12500 }, cancel: { n: 3, busy: 0, holdMax: 900 } }), LB_EDGE_PUSH_COUNT: pc({ slots: { n: 1 } }) });
  const wh = c.find((x) => x.key === 'write_lock_hold_long');
  ok('R7-8 ★書き込みの保持 10秒超 → write_lock_hold_long（op と秒数）', wh && wh.severity === 'warn' && /reserve 最長13秒/.test(wh.detail) && !/cancel/.test(wh.detail), JSON.stringify(c));
  ok('R7-9 何も起きていなければ空', keyOf(chk({ LB_EDGE_PUSH_COUNT: pc({ all: { n: 90, holdMax: 40000 }, lightRun: { n: 90, runMax: 120000 } }), LB_EDGE_ROLES_AT: String(NOW - 600000) })) === '');
}

console.log('=== R8 書き込みの保持 ===');
{
  const w = world();
  const wl = w.ctx._lbTakeWriteLock('reserve');
  w.ctx.adv(4200);
  ok('R8-1 包みの hasLock は本物と同じ', wl.lock.hasLock() === true && wl.owned === true);
  wl.lock.releaseLock();
  wl.lock.releaseLock();   // 2回目は数えない
  w.ctx._lbWlFlush();
  const o = JSON.parse(w.st.props.LB_WRITE_LOCK_COUNT || '{}');
  const r = o[Object.keys(o).pop()] && o[Object.keys(o).pop()].reserve;
  ok('R8-2 ★取って放すまで（4.2秒）を holdMax・holdSum に（2回放しても1回分）', r && r.holdMax === 4200 && r.holdSum === 4200 && r.n === 1, JSON.stringify(o));
  ok('R8-3 放した後に書く', w.st.order.indexOf('set:LB_WRITE_LOCK_COUNT') > w.st.order.indexOf('release') && !w.st.order.includes('set:LB_WRITE_LOCK_COUNT:LOCKED'), w.st.order.join(','));
  const n = world();
  n.st.owner = 'me';
  const wn = n.ctx._lbTakeWriteLock('reserve');
  ok('R8-4 入れ子は包まない（本物のまま・owned=false）', wn.owned === false && wn.lock.__raw === true, JSON.stringify(Object.keys(wn.lock)));
  ok('R8-4b 自分で取ったときは包む', wl.lock.__raw !== true);
  const p = world();
  const wp = p.ctx._lbTakeWriteLock('pickup');
  p.ctx.adv(15000);
  wp.lock.releaseLock();
  const op = JSON.parse(p.st.props.LB_WRITE_LOCK_COUNT || '{}');
  const pr = op[Object.keys(op).pop()] && op[Object.keys(op).pop()].pickup;
  ok('R8-5 ★pickup は放した直後に書く（出口が無い経路）', pr && pr.holdMax === 15000 && pr.over10Sum === 5000, JSON.stringify(op));
  const q = world();
  const wq = q.ctx._lbTakeWriteLock('cancel');
  wq.lock.releaseLock();
  ok('R8-6 pickup 以外は放しただけでは書かない（要求の出口で書く）', !q.st.props.LB_WRITE_LOCK_COUNT);
}

console.log('=== E 入口から：12/21 の形 ===');
{
  const w = world({ props: { LB_EDGE_ROLES_AT: String(T0 - 15 * 60000) } });   // 13:14 に送れていた
  w.other(10 * 3600000);   // ほかが握り続ける
  w.run(() => w.ctx.pushToEdgeLight());   // 13:29 見送り（約14分前に送れた → まだ鳴らさない）
  ok('E-1 1回目の見送りでは鳴らさない', w.st.mails.length === 0, String(w.st.mails.length));
  w.st.now = T0 + 15 * 60000;
  w.run(() => w.ctx.pushToEdgeLight());   // 13:44 見送り（30分）
  ok('E-2 ★2回続けて見送った回でオーナーへ1通', w.st.mails.length === 1, String(w.st.mails.length));
  w.st.now = T0 + 30 * 60000;
  w.run(() => w.ctx.pushToEdgeLight());
  ok('E-3 3回目は送らない（同じ古い状態）', w.st.mails.length === 1);
  const a = w.rec().all || {};
  ok('E-4 見送り3回・取り直し3回が記録に', a.skip === 3 && a.retry === 3, JSON.stringify(w.rec()));
  ok('E-5 light の全体の長さが記録に', (w.rec().lightRun || {}).n === 3, JSON.stringify(w.rec()));
  w.st.owner = null; w.st.freeAt = Infinity;
  w.st.now = T0 + 45 * 60000;
  w.run(() => w.ctx.pushToEdgeLight());
  ok('E-6 ロックが空いたら書けて、印が進む', Number(w.st.props.LB_EDGE_ROLES_AT) === T0 + 45 * 60000 && w.st.mails.length === 1, w.st.props.LB_EDGE_ROLES_AT);
}

console.log(`\n${fail ? '❌' : '✅'} 設計112 写しの見送り 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
