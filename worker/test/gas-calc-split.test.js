// 設計116：計算入力の段（step_calc）が ScriptLock を長く持たない（契約を段の頭で1回だけ読む・3つの段に分ける）
//   実行: node worker/test/gas-calc-split.test.js
//
//   入口 pushToEdgeAll から通す。_edgeCalcContracts・_edgeWithContractPreload・_lbContractRowsAll・_lbContractPreloadRead・
//   _lbContractCols は本物のソースから取り出す（写しを持たない）。請求ブックを開くたびに時計を進める（実測の型：開き直しが主因）。
//
//   S1 ★契約は1回の押し出しで1回だけ開く（5分のキャッシュに入らない＝100KB 超えでも）
//   S2 ★送る行は今と同じ（契約の行・row_json・開始と終了・calcMeta の見出し）
//   S3 ★各段の「読み→送り」はロックの中・途中で放さない。段の間で放す（スイッチ オン）
//   S4 ★契約の段の保持は10秒未満（会員40名・1回開くのに0.8秒）。オフでも契約は1回だけ
//   S5 予約か棚卸しの段が失敗したら、支払いの写しは送らない（契約は送る）
//   S6 契約が読めなければ今の経路（会員ごとの読み）・元の _LB_CONTRACT_PRELOAD に戻す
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

const N = 40;   // 架空の会員の数
function world(opt = {}) {
  let nowMs = 1795000000000;
  class FD extends Date { constructor(...a) { if (a.length === 0) super(nowMs); else super(...a); } static now() { return nowMs; } }
  const st = { owner: null, cur: 'me', order: [], opens: 0, posts: [], props: Object.assign({}, opt.props || {}), cache: {} };
  const locked = () => st.owner === 'me';
  const lockObj = () => ({
    hasLock: () => st.owner === st.cur,
    tryLock: () => { if (st.owner === st.cur) throw new Error('REENTRANT_TRY'); if (st.owner) return false; st.owner = st.cur; st.order.push('lock:' + st.cur); return true; },
    releaseLock: () => { if (st.owner === st.cur) { st.owner = null; st.order.push(st.cur === 'me' ? 'release' : 'release:writer'); } },
  });
  //   請求ブック（架空）：見出し＋会員ごとに1行。1回開くたびに 0.8秒
  const head = ['タイムスタンプ', 'お客様名', '電話', '種別', 'チケット枚数', '開始日', '契約終了日'];
  const crows = [];
  for (let i = 0; i < N; i++) crows.push([new FD(1790000000000), 'テスト' + i, '0900000' + String(1000 + i), 'チケット', 8, new FD(1790000000000 + i * 86400000), '']);
  const contractSheet = () => {
    st.opens++; nowMs += 800; st.order.push('open:contract:' + (locked() ? 'L' : 'U'));
    if (opt.contractUnreadable) return null;
    const data = [head].concat(crows);
    return {
      getLastRow: () => data.length, getLastColumn: () => head.length,
      getRange: (r, c, nr, nc) => ({ getValues: () => data.slice(r - 1, r - 1 + (nr || 1)).map((row) => row.slice(c - 1, c - 1 + (nc || 1))) }),
    };
  };
  const map = [['cid', 'h', 'name', 'phone']];
  for (let i = 0; i < N; i++) map.push(['C' + i, '', 'テスト' + i, '0900000' + String(1000 + i)]);
  const mkSheet = (name, data) => ({
    getLastRow: () => data.length, getLastColumn: () => data[0].length,
    getRange: (r, c, nr, nc) => ({ getValues: () => { st.order.push('read:' + name + ':' + (locked() ? 'L' : 'U')); return data.slice(r - 1, r - 1 + (nr || 1)).map((row) => row.slice(c - 1, c - 1 + (nc || 1))); } }),
  });
  const sheets = { customer_line_map: mkSheet('map', map), line_reservations: mkSheet('resv', [['h'], ['x']]), migration_balance: mkSheet('migbal', [['h']]) };
  const customers = map.slice(1).map((r) => ({ customer_id: r[0], name: r[2] }));
  const out = {
    String, Number, JSON, Math, Object, Array, RegExp, Error, isFinite, isNaN, Date: FD, console, Proxy,
    Logger: { log: () => {} },
    LockService: { getScriptLock: lockObj },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in st.props ? st.props[k] : null), setProperty: (k, v) => { st.props[k] = String(v); } }) },
    //   ★5分のキャッシュは 100KB を超えると入らない（put が例外）＝実測の型。opt.cacheWorks で入る場合も見る
    CacheService: { getScriptCache: () => ({
      get: (k) => (opt.cacheWorks ? (st.cache[k] || null) : null),
      put: (k, v) => { if (!opt.cacheWorks) throw new Error('Argument too large'); st.cache[k] = v; },
    }) },
    Utilities: { formatDate: (d) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10), sleep: (ms) => { nowMs += ms; } },
    LINE_BOOKING: { RESV_SHEET: 'line_reservations', MAP_SHEET: 'customer_line_map' },
    MAP_COL: { CUSTOMER_ID: 1, PHONE: 4, NOTE: 4, AUTH_STATE: 4 },
    EDGE: { CHUNK: 300, BUDGET_MS: 240000 },
    _lbSheet: (n) => sheets[n] || null,
    _lbContractSheet: contractSheet,
    _edgeEnabled: () => true,
    _edgeProp: (k) => (k in st.props ? st.props[k] : ''),
    _edgeCustomers: () => customers,
    _edgeCustomersForPush: (c) => c,
    _edgeTrainers: () => [], _edgeReservations: () => [], _edgeCoveredCustomers: () => [], _edgeRecurring: () => [], _edgeBodyRows: () => [],
    _edgeCoversSeqNow: () => null,
    _edgeCalcReservations: () => { if (opt.resvThrows) throw new Error('予約が読めない'); sheets.line_reservations.getRange(1, 1, 2, 1).getValues(); return []; },
    _edgeOpening: () => { sheets.migration_balance.getRange(1, 1, 1, 1).getValues(); return []; },
    _edgePushPaySnapshot: (b, c, cr) => { st.order.push('send:pay:' + (locked() ? 'L' : 'U')); st.payRows = cr.length; return 'ok'; },
    _edgePayStat: (k) => { st.payStat = k; },
    _edgePushRowsF: (kind, rows) => {
      if (rows == null) throw new Error(kind + ' の元データが読めませんでした');
      st.posts.push({ kind, rows }); st.order.push('send:' + kind + ':' + (locked() ? 'L' : 'U')); nowMs += 500; return rows.length + '件';
    },
  };
  const ctx = new Proxy(out, {
    has: () => true,
    get: (t, k) => { if (k in t) return t[k]; if (typeof k === 'symbol' || k in globalThis) return globalThis[k]; const f = function () { return undefined; }; t[k] = f; return f; },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  vm.createContext(ctx);
  let src = "var LB_EDGE_SKIP_PROP = 'LB_EDGE_LOCK_SKIPS';\nvar _EJ_IN_RUN = false;\n";
  src += pluckVar(LB, 'LB_LC') + 'var _LB_LOCK_TALLY = null;\nvar _LB_CONTRACT_PRELOAD = null;\n'
    + ['_lbUtf8Bytes', '_lbLcDay', '_lbLcMerge', '_lbContractPreloadRead', '_lbContractRowsAll', '_lbContractCols', '_lbStrictIdMode', '_lbParseResvDate', '_lbPhoneByCustomerId', '_lbMapWidth'].map((n) => pluckFn(LB, n)).join('\n')
    + '\n' + LB.match(/\nfunction _lbNormName\(s\) \{[^\n]*/)[0] + '\n' + LB.match(/\nfunction _lbNormPhone\(s\) \{[^\n]*/)[0] + '\n'
    + pluckVar(PE, 'LB_EDGE_KINDS') + 'var _EDGE_PUSH_TALLY = null;\n'
    + pluckVar(PE, 'LB_PUSH_YIELD') + pluckVar(PE, '_EDGE_LCTX') + pluckVar(PE, 'LB_PUSH_YIELD_EX')
    + ['_edgeKindOf', '_edgeNestedPrefix', '_edgeTallyKey', '_edgeTallyRun', '_edgeTallySkip', '_edgePushFlush', '_edgeRecordLockSkip',
       '_edgeYieldOn', '_edgeSegClose', '_edgeUnlockedRun', '_edgeYield', '_edgeLockedRead', '_edgeStepTally', '_edgeTallyYieldRun', '_edgeLocked',
       'pushToEdgeAll', '_pushToEdgeAllImpl', '_edgeWithSheetCache', '_edgeWithContractPreload', '_edgeCalcContracts'].map((n) => pluckFn(PE, n)).join('\n');
  vm.runInContext(src, ctx);
  const rec = () => { try { const o = JSON.parse(st.props.LB_EDGE_PUSH_COUNT || '{}'); const k = Object.keys(o).sort(); return k.length ? o[k[k.length - 1]] : {}; } catch (e) { return null; } };
  return { ctx, st, rec, customers };
}
const post = (w, kind) => w.st.posts.find((p) => p.kind === kind);

console.log('=== S1 契約は1回だけ開く ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' } });
  w.ctx.pushToEdgeAll(false);
  ok('S1-1 ★キャッシュに入らなくても請求ブックを開くのは1回', w.st.opens === 1, 'opens=' + w.st.opens);
  ok('S1-2 契約の行は全員ぶん送る', (post(w, 'calcContracts') || { rows: [] }).rows.length === N, JSON.stringify((post(w, 'calcContracts') || {}).rows || null).slice(0, 80));
  ok('S1-3 段のあとは元に戻す（_LB_CONTRACT_PRELOAD が null）', vm.runInContext('_LB_CONTRACT_PRELOAD', w.ctx) === null);
}

console.log('=== S2 送る行は今と同じ ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' } });
  w.ctx.pushToEdgeAll(false);
  //   今の経路（1回読みを立てない）で同じ会員から作った行
  const old = world({ cacheWorks: true });
  const oldRows = vm.runInContext('_edgeCalcContracts', old.ctx)(old.customers);
  const oldMeta = vm.runInContext('_edgeCalcContracts._meta', old.ctx);
  const a = JSON.stringify(post(w, 'calcContracts').rows), b = JSON.stringify(oldRows);
  ok('S2-1 ★契約の行（row_key・row_json・開始・終了）が今の経路と同じ', a === b, a.slice(0, 200) + '\n   ' + b.slice(0, 200));
  ok('S2-2 ★calcMeta（列の位置と見出し）が今の経路と同じ', JSON.stringify(post(w, 'calcMeta').rows) === JSON.stringify(oldMeta), JSON.stringify(post(w, 'calcMeta').rows));
  ok('S2-3 支払いの写しはこの回の契約の行を使う', w.st.payRows === N, String(w.st.payRows));
}

console.log('=== S3 各段はロックの中・段の間で放す ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' } });
  w.ctx.pushToEdgeAll(false);
  const o = w.st.order;
  ok('S3-1 ★読み・開く・送りはすべてロックの中', o.filter((x) => /^(read|open|send):/.test(x)).every((x) => /:L$/.test(x)), o.join(','));
  const seg = (from, to) => { const a = o.indexOf(from), b = o.indexOf(to); return a >= 0 && b > a && !o.slice(a, b).includes('release'); };
  ok('S3-2 ★予約の段：読み→送りの間で放さない', seg('read:resv:L', 'send:calcReservations:L'), o.join(','));
  ok('S3-3 ★棚卸しの段：読み→送りの間で放さない', seg('read:migbal:L', 'send:opening:L'), o.join(','));
  ok('S3-4 ★契約の段：開く→契約→見出し→支払いの写しの間で放さない', seg('open:contract:L', 'send:pay:L') && o.indexOf('send:calcContracts:L') > o.indexOf('open:contract:L') && o.indexOf('send:calcMeta:L') < o.indexOf('send:pay:L'), o.join(','));
  const r1 = o.indexOf('send:calcReservations:L'), r2 = o.indexOf('read:migbal:L'), r3 = o.indexOf('send:opening:L'), r4 = o.indexOf('open:contract:L');
  ok('S3-5 段の間で放す（予約→棚卸し・棚卸し→契約）', o.slice(r1, r2).includes('release') && o.slice(r3, r4).includes('release'), o.join(','));
}

console.log('=== S4 保持の長さ ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' } });
  w.ctx.pushToEdgeAll(false);
  const r = w.rec();
  ok('S4-1 ★契約の段の保持（step_calc）が10秒未満（会員40名・開くのに0.8秒）', (r.step_calc || {}).holdMax > 0 && r.step_calc.holdMax < 10000, JSON.stringify(r.step_calc));
  ok('S4-2 ★押し出し全体の途切れない保持の最長も10秒未満', (r.all || {}).holdMax > 0 && r.all.holdMax < 10000, JSON.stringify(r.all));
  ok('S4-3 段ごとの記録 step_calc_resv・step_calc_open がある', (r.step_calc_resv || {}).n === 1 && (r.step_calc_open || {}).n === 1, JSON.stringify(Object.keys(r)));
  const off = world();
  off.ctx.pushToEdgeAll(false);
  ok('S4-4 スイッチ オフ：段の間で放さない（取る1回・放す1回）・契約は1回だけ開く', off.st.order.filter((x) => x === 'release').length === 1 && off.st.opens === 1, off.st.order.join(','));
}

console.log('=== S5 段の失敗 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, resvThrows: true });
  const line = w.ctx.pushToEdgeAll(false);
  ok('S5-1 予約の段が失敗しても契約は送る', !!post(w, 'calcContracts') && !post(w, 'calcReservations'), JSON.stringify(w.st.posts.map((p) => p.kind)));
  ok('S5-2 ★支払いの写しは送らない（noInput と数える）', !w.st.order.some((x) => /^send:pay/.test(x)) && w.st.payStat === 'noInput', w.st.order.join(','));
  ok('S5-3 結果の行に失敗を書く', /❌ 計算入力（予約）/.test(String(line)), String(line));
}

console.log('=== S6 契約が読めない・入れ子 ===');
{
  const w = world({ props: { LB_PUSH_YIELD: '1' }, contractUnreadable: true });
  w.ctx.pushToEdgeAll(false);
  ok('S6-1 読めなければ契約は送らない（今の経路で null＝送信を中止）・支払いの写しも送らない', !post(w, 'calcContracts') && !w.st.order.some((x) => /^send:pay/.test(x)), w.st.order.join(','));
  const n = world();
  vm.runInContext('_LB_CONTRACT_PRELOAD = { cols: {}, vals: [], mark: "outer" };', n.ctx);
  const seen = vm.runInContext('_edgeWithContractPreload', n.ctx)(() => vm.runInContext('_LB_CONTRACT_PRELOAD.headers ? "inner" : "outer"', n.ctx));
  ok('S6-2 中では自分の読み・出たら外側の値に戻す', seen === 'inner' && vm.runInContext('_LB_CONTRACT_PRELOAD.mark', n.ctx) === 'outer', seen);
}

console.log(`\n${fail === 0 ? '✅' : '❌'} 設計116 計算入力の段を短く 検証: ${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
