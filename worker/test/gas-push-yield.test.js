// 設計100 段A：押し出しが段ごとに ScriptLock を放す（LB_PUSH_YIELD）・残数の計算はロックの外
//   実行: node worker/test/gas-push-yield.test.js
//
//   Y1 スイッチオフ：今と同じ（取る1回・放す1回・段の間で放さない）
//   Y2 オン：段の間で放す。★各段の読みと送りはロックの中（読み→送りの間に放さない）
//   Y3 放している間に書き込み（別の実行）がロックを取れる
//   Y4 取り直せないと残りの段を送らず、放さない・yieldLost
//   Y5 残数：読み（キャッシュへ）・送信はロックの中・計算はロックの外。封の後のキャッシュに無い読みはロックの中
//   Y6 世代：古い世代は送らない・カーソルを動かさない
//   Y7 入れ子（作業依頼の中）は放さない
//   Y8 記録：holdMax は途切れない保持の最長・step_*・yields
//   Y9 ★計算の間に材料が変わった会員の行は送らない（dirty の印に頼らない・関門① 高2）
//   Y10 名簿は放した後、使う段の保持の中で読み直す
//   Y11 契約：計算の間に変わったら送らない・読めなければ計算しない（関門②）
//   Y12 ロックを失った後は次の段（支払いの写し）も走らせない（関門②）
//   Y13 本体の開始から4分半を過ぎたら放さずに止める（6分の上限・関門③）
//   ★LockService の身代わりは再入を許さない（同じ実行で持っているのに tryLock を呼ぶと例外）
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAS = process.env.GAS_DIR || join(ROOT, 'gas');
const PE = readFileSync(join(GAS, 'PushToEdge.js'), 'utf8');
const LB = readFileSync(join(GAS, 'LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

function sheet(st, name, data) {
  return {
    name, data,
    getLastRow() { return this.data.length; },
    getLastColumn() { return this.data.length ? this.data[0].length : 0; },
    getRange(r, c, nr, nc) {
      const self = this;
      return { getValues() { st.reads.push({ name, locked: st.owner === 'me' }); return self.data.slice(r - 1, r - 1 + (nr || 1)).map((row) => row.slice(c - 1, c - 1 + (nc || 1))); } };
    },
    getSheetValues() { st.reads.push({ name: name + ':pass', locked: st.owner === 'me' }); return []; },
  };
}

function world(opt = {}) {
  let nowMs = 1795000000000;
  class FD extends Date { constructor(...a) { if (a.length === 0) super(nowMs); else super(...a); } static now() { return nowMs; } }
  const st = { owner: null, cur: 'me', order: [], reads: [], posts: [], props: Object.assign({}, opt.props || {}), writerGot: 0, customersCalls: 0, reentrant: 0 };
  const lockObj = () => ({
    hasLock: () => st.owner === st.cur,
    tryLock: () => {
      if (st.owner === st.cur) { st.reentrant++; throw new Error('REENTRANT_TRY'); }
      if (opt.reacqFail && st.cur === 'me' && st.order.includes('release')) return false;
      if (st.owner) return false;
      st.owner = st.cur; st.order.push('lock:' + st.cur); return true;
    },
    releaseLock: () => { if (st.owner === st.cur) { st.owner = null; st.order.push(st.cur === 'me' ? 'release' : 'release:writer'); } },
  });
  const sheets = {
    line_reservations: sheet(st, 'line_reservations', [['h0', 'h1', 'cid', 'h3'], ['2026-12-20', 'x', 'C1', 'confirmed'], ['2026-12-21', 'x', 'C2', 'confirmed']]),
    customer_line_map: sheet(st, 'customer_line_map', [['cid', 'name'], ['C1', 'テスト 太郎'], ['C2', 'テスト 花子']]),
    transfer_credits: sheet(st, 'transfer_credits', [['cid', 'g']]),
    migration_balance: sheet(st, 'migration_balance', [['cid', 'm']]),
    other_sheet: sheet(st, 'other_sheet', [['a'], ['b']]),
  };
  const locked = () => st.owner === 'me';
  const out = {
    String, Number, JSON, Math, Object, Array, RegExp, Error, isFinite, Date: FD, console, Proxy,
    Logger: { log: () => {} },
    LockService: { getScriptLock: lockObj },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in st.props ? st.props[k] : null),
      setProperty: (k, v) => { st.props[k] = String(v); },
    }) },
    Utilities: {
      formatDate: (d) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10),
      //   ★段の間（ロックを放している間）に書き込みが来る
      sleep: (ms) => { nowMs += ms; const prev = st.cur; st.cur = 'writer'; const l = lockObj(); if (l.tryLock(10000)) { st.writerGot++; if (opt.writeDuringGap) opt.writeDuringGap(sheets); l.releaseLock(); } st.cur = prev; },
    },
    LINE_BOOKING: { RESV_SHEET: 'line_reservations', MAP_SHEET: 'customer_line_map' },
    MAP_COL: { CUSTOMER_ID: 1 },
    LB_TCREDIT_SHEET: 'transfer_credits', LB_MIGBAL_SHEET: 'migration_balance',
    EDGE: { CHUNK: 300, BUDGET_MS: 240000 },
    _lbSheet: (n) => sheets[n] || null,
    _edgeEnabled: () => true,
    _edgeProp: (k) => (k in st.props ? st.props[k] : ''),
    _edgeCoversSeqNow: () => 7,
    _lbResvSessions: () => [], _lbResvValsToSessions: () => [], _lbParseResvDate: () => null,
    _lbContractPreloadRead: () => { st.reads.push({ name: 'contract', locked: locked() }); if (st.contractNull) return null; return { cols: { name: 1 }, vals: st.contractVals || [['C1', new FD(1795000000000)]] }; },
    _edgeCustomers: () => { st.customersCalls++; st.order.push('read:customers:' + (locked() ? 'L' : 'U')); return [{ customer_id: 'C1', name: 'テスト 太郎' }, { customer_id: 'C2', name: 'テスト 花子' }]; },
    _edgeCustomersForPush: (c) => c,
    _edgeTrainers: () => { st.order.push('read:trainers:' + (locked() ? 'L' : 'U')); return [{ id: 't' }]; },
    _edgeReservations: () => { st.order.push('read:reservations:' + (locked() ? 'L' : 'U')); return []; },
    _edgeCoveredCustomers: () => [],
    _edgeRecurring: () => { st.order.push('read:recurring:' + (locked() ? 'L' : 'U')); return []; },
    _edgeBodyRows: () => { st.order.push('read:body:' + (locked() ? 'L' : 'U')); return []; },
    _edgeCalcContracts: () => { st.order.push('read:calc:' + (locked() ? 'L' : 'U')); if (opt.loseInCalc) { vm.runInContext('_EDGE_LCTX.lost = true; _EDGE_LCTX.held = false;', ctx); st.owner = null; st.order.push('release'); } return []; },
    _edgeCalcReservations: () => { st.order.push('read:calcResv:' + (locked() ? 'L' : 'U')); return []; },
    _edgeOpening: () => { st.order.push('read:calcOpen:' + (locked() ? 'L' : 'U')); return []; },
    _edgePushPaySnapshot: () => { st.order.push('send:pay:' + (locked() ? 'L' : 'U')); return 'ok'; },
    _edgePayStat: () => {},
    _edgePushRowsF: (kind) => { st.order.push('send:' + kind + ':' + (locked() ? 'L' : 'U')); nowMs += (opt.sendMs || 1000); return 'ok'; },
    _edgePushRows: (kind, rows, batchId, opts) => { st.posts.push({ kind, rows: rows.map((r) => r.customer_id), opts, locked: locked() }); st.order.push('send:' + kind + ':' + (locked() ? 'L' : 'U')); return 'ok'; },
    //   残数の計算（身代わり）：ロックの状態を記録し、キャッシュ越しに台帳を読み、封の後の読みを1回する
    _edgeHomeRows: (ids) => {
      st.order.push('compute:' + (locked() ? 'L' : 'U'));
      nowMs += 60000;
      const sh = out._lbSheet('line_reservations'); sh.getRange(1, 1, sh.getLastRow(), 4).getValues();
      if (opt.missRead) { const o = out._lbSheet('other_sheet'); o.getRange(1, 1, 2, 1).getValues(); o.getSheetValues(); }
      if (opt.duringCompute) opt.duringCompute(sheets, st);
      return ids.map((x) => ({ customer_id: x.id, payload: '{}', computed_at: 1 }));
    },
    adv: (ms) => { nowMs += ms; },
  };
  const ctx = new Proxy(out, {
    has: () => true,
    get: (t, k) => {
      if (k in t) return t[k];
      if (typeof k === 'symbol' || k in globalThis) return globalThis[k];
      const f = function () { return undefined; }; t[k] = f; return f;
    },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  vm.createContext(ctx);
  let src = "var LB_EDGE_SKIP_PROP = 'LB_EDGE_LOCK_SKIPS';\nvar _EJ_IN_RUN = false;\n";
  src += pluckVar(LB, 'LB_LC') + 'var _LB_LOCK_TALLY = null;\nvar _LB_CONTRACT_PRELOAD = null;\n'
    + ['_lbUtf8Bytes', '_lbLcDay', '_lbLcMerge'].map((n) => pluckFn(LB, n)).join('\n')
    + pluckVar(PE, 'LB_EDGE_KINDS') + 'var _EDGE_PUSH_TALLY = null;\n'
    + pluckVar(PE, 'LB_PUSH_YIELD') + pluckVar(PE, '_EDGE_LCTX') + pluckVar(PE, 'LB_PUSH_YIELD_EX')
    + ['_edgeKindOf', '_edgeNestedPrefix', '_edgeTallyKey', '_edgeTallyRun', '_edgeTallySkip', '_edgePushFlush', '_edgeRecordLockSkip',
       '_edgeYieldOn', '_edgeSegClose', '_edgeUnlockedRun', '_edgeYield', '_edgeLockedRead', '_edgeStepTally', '_edgeTallyYieldRun', '_edgeLocked',
       'pushToEdgeAll', 'pushToEdgeHome', '_pushToEdgeHomeImpl', '_pushToEdgeAllImpl', '_edgePushHome', '_edgeHomeSend', '_edgeHomeGenNext', '_edgeHomeGenStale',
       '_edgeHomeSheetList', '_edgeHomePrewarm', '_edgeContractSame', '_edgeHomeFp', '_edgeHomeChanged', '_edgeWithSheetCache', '_edgeWithResvCache', '_edgeWithContractPreload'].map((n) => pluckFn(PE, n)).join('\n');
  vm.runInContext(src, ctx);
  const rec = () => { try { const o = JSON.parse(st.props.LB_EDGE_PUSH_COUNT || '{}'); const k = Object.keys(o).sort(); return k.length ? o[k[k.length - 1]] : {}; } catch (e) { return null; } };
  return { ctx, st, rec, sheets };
}
const releases = (o) => o.filter((x) => x === 'release').length;

console.log('=== Y1 スイッチオフ：今と同じ ===');
{
  const w = world();
  w.ctx.pushToEdgeAll(false);
  ok('Y1-1 取るのは1回・放すのは1回（段の間で放さない）', w.st.order.filter((x) => x === 'lock:me').length === 1 && releases(w.st.order) === 1, w.st.order.join(','));
  ok('Y1-2 すべての読みと送りがロックの中', w.st.order.filter((x) => /^(read|send):/.test(x)).every((x) => /:L$/.test(x)), w.st.order.join(','));
  ok('Y1-3 書き込みは押し出しの間にロックを取れない（今と同じ）', w.st.writerGot === 0);
  const h = world();
  h.ctx.pushToEdgeHome();
  ok('Y1-4 残数：計算もロックの中（今と同じ）', h.st.order.includes('compute:L') && !h.st.order.includes('compute:U'), h.st.order.join(','));
  ok('Y1-5 オフでも世代は進む', h.st.props.EDGE_HOME_GEN === '1' && h.st.props.EDGE_HOME_SENT_GEN === '1', JSON.stringify(h.st.props));
}

console.log('=== Y2・Y3 オン：段の間で放す ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' } });
  w.ctx.pushToEdgeAll(false);
  const o = w.st.order;
  ok('Y2-1 ★すべての読みと送りはロックの中', o.filter((x) => /^(read|send):/.test(x)).every((x) => /:L$/.test(x)), o.join(','));
  //   段ごと：読み(read:X) と送り(send:X) の間に release が無い
  const pairs = [['trainers', 'trainers'], ['reservations', 'reservations'], ['recurring', 'recurring'], ['body', 'body'], ['calcResv', 'calcReservations'], ['calcOpen', 'opening'], ['calc', 'calcContracts']];
  let bad = '';
  for (const [r, s] of pairs) { const a = o.indexOf('read:' + r + ':L'), b = o.indexOf('send:' + s + ':L'); if (a < 0 || b < a || o.slice(a, b).includes('release')) bad += r + ' '; }
  ok('Y2-2 ★段の中（読み→送り）で放さない', bad === '', bad + ' / ' + o.join(','));
  ok('Y2-3 段の間で放す（8段＝7回＋最後の1回・設計116 計算入力は3段）', releases(o) === 8, String(releases(o)) + ' ' + o.join(','));
  const ic = o.indexOf('send:calcContracts:L'), ip = o.indexOf('send:pay:L');
  ok('Y2-4 契約の段と支払いの写しは同じ保持（間で放さない）', ip > ic && !o.slice(ic, ip).includes('release'), o.join(','));
  ok('Y3-1 ★放している間に書き込みがロックを取れた', w.st.writerGot === 7, String(w.st.writerGot));
  ok('Y3-2 再入しない', w.st.reentrant === 0);
}

console.log('=== Y4 取り直せない ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, reacqFail: true });
  const r = w.ctx.pushToEdgeAll(false);
  const o = w.st.order;
  ok('Y4-1 残りの段は送らない（trainers だけ）', o.includes('send:trainers:L') && !o.some((x) => /^send:(customers|reservations|recurring|body|calcContracts|calcReservations|opening)/.test(x)), o.join(','));
  ok('Y4-2 放すのは1回だけ（持っていないロックを放さない）', releases(o) === 1, o.join(','));
  ok('Y4-3 記録 yieldLost=1', (w.rec().all || {}).yieldLost === 1, JSON.stringify(w.rec()));
  ok('Y4-4 見送りを結果に書く', /見送り/.test(String(r)), String(r));
}

console.log('=== Y5 残数：計算はロックの外 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, missRead: true });
  w.ctx.pushToEdgeHome();
  const o = w.st.order;
  ok('Y5-1 ★計算はロックの外', o.includes('compute:U') && !o.includes('compute:L'), o.join(','));
  ok('Y5-2 ★送信はロックの中', w.st.posts.length === 1 && w.st.posts[0].locked === true, JSON.stringify(w.st.posts));
  const rd = w.st.reads;
  ok('Y5-3 ★4枚のシートと契約はロックの中で読む', ['line_reservations', 'customer_line_map', 'transfer_credits', 'migration_balance', 'contract'].every((n) => rd.some((x) => x.name === n && x.locked)), JSON.stringify(rd));
  ok('Y5-4 ★封の後のキャッシュに無い読み・本物への素通しもロックの中', rd.filter((x) => /^other_sheet/.test(x.name)).length === 2 && rd.filter((x) => /^other_sheet/.test(x.name)).every((x) => x.locked), JSON.stringify(rd));
  ok('Y5-5 ★ロックの外の読みは1つも無い', rd.every((x) => x.locked), JSON.stringify(rd.filter((x) => !x.locked)));
  ok('Y5-6 記録 homeMiss=2', (w.rec().home || {}).homeMiss === 2, JSON.stringify(w.rec()));
  ok('Y5-7 送信に covers（読む前の番号）が載る', w.st.posts[0].opts.coversSeq === 7);
}

console.log('=== Y6 世代 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1', EDGE_HOME_CURSOR: '1' }, duringCompute: (sh, st) => { st.props.EDGE_HOME_SENT_GEN = '99'; } });
  w.ctx.pushToEdgeHome();
  ok('Y6-1 ★新しい世代が先に送っていたら送らない', w.st.posts.length === 0, JSON.stringify(w.st.posts));
  ok('Y6-2 カーソルを動かさない・SENT_GEN を下げない', w.st.props.EDGE_HOME_CURSOR === '1' && w.st.props.EDGE_HOME_SENT_GEN === '99', JSON.stringify(w.st.props));
  ok('Y6-3 記録 homeStale=1', (w.rec().home || {}).homeStale === 1, JSON.stringify(w.rec()));
}

console.log('=== Y7 入れ子は放さない ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' } });
  w.st.owner = 'me';   // 作業依頼がロックを持っている
  w.ctx.pushToEdgeAll(true);
  ok('Y7-1 放さない・取り直さない・計算もロックの中', releases(w.st.order) === 0 && w.st.reentrant === 0 && w.st.order.includes('compute:L'), w.st.order.join(','));
  ok('Y7-2 外側はまだ持っている', w.st.owner === 'me');
}

console.log('=== Y8 記録 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, sendMs: 3000 });
  w.ctx.pushToEdgeAll(false);
  const a = w.rec().all || {};
  ok('Y8-1 holdMax は途切れない保持の最長（本体の時間ではない）', a.holdMax > 0 && a.holdMax < a.runMax, JSON.stringify(a));
  ok('Y8-2 yields=7・over10Sum=0（どの保持も10秒未満）', a.yields === 7 && a.over10Sum === 0, JSON.stringify(a));
  ok('Y8-3 段ごとの最長 step_*（固定の名前）', ['step_trainers', 'step_customers', 'step_reservations', 'step_recurring', 'step_body', 'step_calc_resv', 'step_calc_open', 'step_calc', 'step_pay'].every((k) => (w.rec()[k] || {}).holdMax >= 0 && (w.rec()[k] || {}).n === 1), JSON.stringify(Object.keys(w.rec())));
  ok('Y8-4 記録は数と固定の名前だけ（氏名・ID が無い）', !/テスト|C1|C2/.test(w.st.props.LB_EDGE_PUSH_COUNT || ''), w.st.props.LB_EDGE_PUSH_COUNT);
  const h = world({ props: { LB_PUSH_YIELD: '1' } });
  h.ctx.pushToEdgeHome();
  ok('Y8-5 残数：home_read・home_send が付き、holdMax は計算の60秒を含まない', (h.rec().step_home_read || {}).n === 1 && (h.rec().step_home_send || {}).n === 1 && (h.rec().home || {}).holdMax < 60000 && (h.rec().home || {}).runMax >= 60000, JSON.stringify(h.rec()));
}

console.log('=== Y9 計算の間に変わった会員は送らない ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, duringCompute: (sh) => { sh.line_reservations.data[2] = ['2026-12-21', 'x', 'C2', 'cancelled']; } });
  w.ctx.pushToEdgeHome();
  ok('Y9-1 ★C2（計算の間に台帳が変わった）は送らず、C1 は送る', w.st.posts.length === 1 && JSON.stringify(w.st.posts[0].rows) === '["C1"]', JSON.stringify(w.st.posts));
  ok('Y9-2 全員ぶんではない＝partial・消さない', w.st.posts[0].opts.scope === 'partial' && w.st.posts[0].opts.deleteStale === false, JSON.stringify(w.st.posts[0].opts));
  ok('Y9-3 記録 homeRaced=1', (w.rec().home || {}).homeRaced === 1, JSON.stringify(w.rec()));
  const m = world({ props: { LB_PUSH_YIELD: '1' }, duringCompute: (sh) => { sh.customer_line_map.data.push(['C3', 'テスト 次郎']); } });
  m.ctx.pushToEdgeHome();
  ok('Y9-4 名簿に会員が増えても、変わっていない会員は送る', m.st.posts.length === 1 && m.st.posts[0].rows.length === 2, JSON.stringify(m.st.posts));
  const c = world({ props: { LB_PUSH_YIELD: '1' }, duringCompute: (sh) => { sh.migration_balance.data[0].push('extra'); } });
  c.ctx.pushToEdgeHome();
  ok('Y9-5 列が変わって比べられない＝送らない', c.st.posts.length === 0, JSON.stringify(c.st.posts));
  const n = world({ props: { LB_PUSH_YIELD: '1' } });
  n.ctx.pushToEdgeHome();
  ok('Y9-6 何も変わらなければ全員を送る（all）', n.st.posts.length === 1 && n.st.posts[0].rows.length === 2 && n.st.posts[0].opts.scope === 'all', JSON.stringify(n.st.posts));
}

console.log('=== Y10 名簿の読み直し ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' } });
  w.ctx.pushToEdgeAll(false);
  ok('Y10-1 放した後、名簿を使う段（customers・reservations・calc_open・calc）の保持の中で読み直す', w.st.customersCalls === 5 && w.st.order.filter((x) => /^read:customers:/.test(x)).every((x) => /:L$/.test(x)), String(w.st.customersCalls));
  const off = world();
  off.ctx.pushToEdgeAll(false);
  ok('Y10-2 オフは今どおり1回', off.st.customersCalls === 1, String(off.st.customersCalls));
}

console.log('=== Y11 契約 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, duringCompute: (sh, st) => { st.contractVals = [['C1', new Date(1795000000000)], ['C2', 'x']]; } });
  w.ctx.pushToEdgeHome();
  ok('Y11-1 ★計算の間に契約が変わったら送らない', w.st.posts.length === 0 && (w.rec().home || {}).homeContract === 1, JSON.stringify(w.st.posts) + JSON.stringify(w.rec()));
  ok('Y11-2 契約の読み直しもロックの中', w.st.reads.filter((x) => x.name === 'contract').length === 2 && w.st.reads.filter((x) => x.name === 'contract').every((x) => x.locked));
  const n = world({ props: { LB_PUSH_YIELD: '1' } });
  n.st.contractNull = true;
  n.ctx.pushToEdgeHome();
  ok('Y11-3 ★契約が読めなければ計算も送信もしない（ロックの外で読み直さない）', n.st.posts.length === 0 && !n.st.order.some((x) => /^compute:/.test(x)), n.st.order.join(','));
}

console.log('=== Y12 ロックを失った後 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, loseInCalc: true });
  w.ctx.pushToEdgeAll(false);
  ok('Y12-1 ★持っていないまま支払いの写しを送らない', !w.st.order.some((x) => /^send:pay/.test(x)), w.st.order.join(','));
}

console.log('=== Y13 実行時間の上限 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, sendMs: 100000 });
  w.ctx.pushToEdgeAll(false);
  const o = w.st.order;
  ok('Y13-1 ★4分半を過ぎたら次の段へ進まない（trainers・customers・reservations まで）', o.includes('send:reservations:L') && !o.some((x) => /^send:(recurring|body|calcContracts)/.test(x)), o.join(','));
  ok('Y13-2 止めるときは持ったまま（最後に1回だけ放す・取れない取り直しをしない）', o[o.length - 1] === 'release' && (w.rec().all || {}).runStop === 1 && (w.rec().all || {}).yieldLost === undefined, JSON.stringify(w.rec().all));
}

console.log(`\n${fail ? '❌' : '✅'} 設計100 押し出しを段ごとに放す 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
