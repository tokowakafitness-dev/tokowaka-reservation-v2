// 設計84 W3：予約 GAS の中継（_lbNumbersForward_）と日次点検の段「数値」を vm で通す
//   実行: node worker/test/gas-numbers-forward.test.js
//   F1 担当名 → trainer_id は完全一致だけ（部分一致にしない・同じ名前が2人なら当てない）
//   F2 件数：同じ印（計算した時刻）なら送らない・指紋は並びに依らない・当たらない担当は '?' にまとめて足す
//   F3 締め：同じ回は送らない・行の数が1行目と違えば（書きかけ）送らない・まとめの行は担当 '?'
//   F4 送り元が未登録なら何もしない・開始から3分を過ぎたら見送り（数える）・失敗は数えて外へ出さない
//   F5 warmupCache の末尾から呼ぶ（トリガーを増やさない）・日次点検の段（key と数）
//   F6 シートの月の欄が日付で返っても 'YYYY-MM' で送る（billing の '2026-12' をスプレッドシートが日付に変える・2026-12-15 本番で毎回失敗）
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAS = process.env.GAS_DIR || join(ROOT, 'gas');
const PE = readFileSync(join(GAS, 'PushToEdge.js'), 'utf8');
const CODE = readFileSync(join(GAS, 'コード.js'), 'utf8');
const LB = readFileSync(join(GAS, 'LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

function sheet(rows) {
  return { getLastRow: () => rows.length, getRange: (r, c, nr, nc) => ({ getValues: () => rows.slice(r - 1, r - 1 + nr).map((x) => { const o = x.slice(c - 1, c - 1 + nc); while (o.length < nc) o.push(''); return o; }) }) };
}
function world(opt = {}) {
  const posts = [], props = Object.assign({ NUMBERS_SRC_SS_ID: 'SS1' }, opt.props || {});
  const sheets = opt.sheets || {};
  const ctx = {
    CALENDAR_IDS: { TRAINERS: opt.trainers || [{ id: 'A', name: 'テスト甲 一' }, { id: 'B', name: 'テスト乙 二' }] },
    LINE_BOOKING: { CONTRACT_SS_ID: 'SS1' },
    _edgeProp: (k) => (k === 'EDGE_URL' ? 'https://w.example' : (k === 'EDGE_SECRET' ? 'sec' : (props[k] == null ? null : props[k]))),
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => sheets[n] || null }) },
    UrlFetchApp: { fetch: (url, o) => { const body = JSON.parse(o.payload); posts.push({ url, body }); const code = opt.code ? opt.code(url) : 200;
      return { getResponseCode: () => code, getContentText: () => JSON.stringify(code === 200 ? (opt.reply ? opt.reply(url, body) : { success: true }) : { success: false, code: 'X' }) }; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props[k] == null ? null : props[k]), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    Utilities: { computeDigest: (_a, raw) => [...createHash('sha256').update(raw, 'utf8').digest()].map((v) => (v > 127 ? v - 256 : v)),
      DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, formatDate: (d, _tz, f) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, f === 'yyyy-MM' ? 7 : 10) },
    Logger: { log: () => {} }, Date, JSON,
  };
  vm.createContext(ctx);
  vm.runInContext(pluckVar(PE, 'LB_NUMBERS') + '\n' + ['lbNumbersSetSource', '_lbNumbersTrainerMap', '_lbNumbersTid', '_lbNumbersMonthKey', '_lbNumbersPost', '_lbNumbersFp', '_lbNumbersCountRows',
    '_lbNumbersClosedRows', '_lbNumbersStat', '_lbNumbersForward_', 'lbNumbersDailyCheck'].map((n) => pluckFn(PE, n)).join('\n'), ctx);
  return { ctx, posts, props };
}
const COUNTS = [['numbers_counts', 1000, 'v1', ''], ['month_key', 'trainer', 'type', 'done', 'upcoming', 'same_day'],
  ['2026-12', 'テスト甲', '通常', 3, 1, 3], ['2026-12', 'テスト乙', '体験', 1, 0, 1], ['2026-12', 'テスト丙', '通常', 2, 0, 2], ['2026-12', 'テスト丁', '通常', 1, 0, 1]];
const CLOSED = [['numbers_closed', '2026-11', 5000, 'v1', '', 0, '', 3, 'close'], ['row_kind', 'key_kind', 'key', 'start_ms', 'trainer', 'type', 'attendees', 'sale', 'reward'],
  ['d', 'ev', 'EV1', 1, 'テスト甲', '通常', 1, 5000, 2000], ['d', 'ev', 'EV2', 2, 'テスト甲株', '通常', 1, 5000, 2000], ['s', '', '', '', '', 'total', 1, 10000, 0]];

// F1
{
  const { ctx } = world();
  const m = ctx._lbNumbersTrainerMap([{ id: 'A', name: 'テスト甲 一' }, { id: 'B', name: 'テスト乙 二' }, { id: 'C', name: 'テスト乙 三' }]);
  ok('F1 完全一致だけ（部分一致にしない）', ctx._lbNumbersTid(m, 'テスト甲') === 'A' && ctx._lbNumbersTid(m, 'テスト甲株') === '?' && ctx._lbNumbersTid(m, 'テスト') === '?');
  ok('F1 同じ名前が2人なら当てない', ctx._lbNumbersTid(m, 'テスト乙') === '?');
}
// F2
{
  const w = world({ sheets: { numbers_counts: sheet(COUNTS) } });
  w.ctx._lbNumbersForward_(Date.now());
  const p = w.posts.find((x) => x.url.endsWith('/numbers/counts'));
  ok('F2 件数を送る（印＝計算した時刻）', p && p.body.batchId === 1000 && /^[0-9a-f]{64}$/.test(p.body.fp));
  const q = p.body.rows.find((r) => r.t === '?');
  ok('F2 当たらない担当は ? にまとめて足す', q && q.d === 3 && p.body.rows.length === 3, JSON.stringify(p.body.rows));
  ok('F2 送る行は許可した6つの欄だけ（氏名なし）', p.body.rows.every((r) => Object.keys(r).sort().join(',') === 'd,mk,sd,t,ty,u'));
  w.ctx._lbNumbersForward_(Date.now());
  ok('F2 同じ印なら送らない', w.posts.filter((x) => x.url.endsWith('/numbers/counts')).length === 1);
  const a = w.ctx._lbNumbersFp([{ mk: 'm', t: 'A', ty: '通常', d: 1, u: 0, sd: 1 }, { mk: 'm', t: 'B', ty: '通常', d: 2, u: 0, sd: 2 }]);
  const b = w.ctx._lbNumbersFp([{ mk: 'm', t: 'B', ty: '通常', d: 2, u: 0, sd: 2 }, { mk: 'm', t: 'A', ty: '通常', d: 1, u: 0, sd: 1 }]);
  ok('F2 指紋は並びに依らない・中身が変われば変わる', a === b && a !== w.ctx._lbNumbersFp([{ mk: 'm', t: 'A', ty: '通常', d: 9, u: 0, sd: 1 }]));
}
// F3
{
  const w = world({ sheets: { numbers_closed: sheet(CLOSED) } });
  w.ctx._lbNumbersForward_(Date.now());
  const p = w.posts.find((x) => x.url.endsWith('/numbers/closed'));
  ok('F3 締めの明細を送る（月・回・出どころ）', p && p.body.monthKey === '2026-11' && p.body.batchId === 5000 && p.body.source === 'close' && p.body.rows.length === 3);
  ok('F3 担当は置き換え（当たらなければ ?）・まとめの行は ?', p.body.rows[0].t === 'A' && p.body.rows[1].t === '?' && p.body.rows[2].t === '?' && p.body.rows[2].rk === 's');
  ok('F3 行の欄は許可した10個だけ', p.body.rows.every((r) => Object.keys(r).sort().join(',') === 'a,k,kk,n,rk,rw,s,sa,t,ty'));
  w.ctx._lbNumbersForward_(Date.now());
  ok('F3 同じ回は送らない', w.posts.filter((x) => x.url.endsWith('/numbers/closed')).length === 1);
  const half = CLOSED.slice(0, 4);
  const w2 = world({ sheets: { numbers_closed: sheet(half) } });
  w2.ctx._lbNumbersForward_(Date.now());
  ok('F3 書きかけ（行の数が1行目と違う）は送らない・数える', w2.posts.length === 0 && /closed_partial/.test(w2.props.LB_NUMBERS_STAT || ''));
}
// F4
{
  const w = world({ props: { NUMBERS_SRC_SS_ID: null }, sheets: { numbers_counts: sheet(COUNTS) } });
  ok('F4 送り元が未登録なら何もしない', w.ctx._lbNumbersForward_(Date.now()) === 'off' && w.posts.length === 0);
  const w2 = world({ sheets: { numbers_counts: sheet(COUNTS) } });
  ok('F4 開始から3分を過ぎたら見送り（数える）', w2.ctx._lbNumbersForward_(Date.now() - 4 * 60000) === 'skip' && w2.posts.length === 0 && /"skip":1/.test(w2.props.LB_NUMBERS_STAT));
  const w3 = world({ sheets: { numbers_counts: sheet(COUNTS), numbers_closed: sheet(CLOSED) }, code: () => 503 });
  let threw = false; try { w3.ctx._lbNumbersForward_(Date.now()); } catch (e) { threw = true; }
  ok('F4 失敗しても外へ出さず数える・次の回にもう一度送る（印を進めない）', !threw && /counts_fail/.test(w3.props.LB_NUMBERS_STAT) && /closed_fail/.test(w3.props.LB_NUMBERS_STAT) && !/1000/.test(w3.props.LB_NUMBERS_SENT || ''));
  const w4 = world({ props: { NUMBERS_SRC_SS_ID: null } });
  w4.ctx.lbNumbersSetSource();
  ok('F4 lbNumbersSetSource は契約の SS を登録する（値を手で貼らない）', w4.props.NUMBERS_SRC_SS_ID === 'SS1');
}
// F5
{
  const wc = pluckFn(CODE, 'warmupCache');
  ok('F5 warmupCache の末尾（finally）から呼ぶ・例外を外へ出さない', /finally[\s\S]*try \{ _lbNumbersForward_\(_wcStart\); \} catch/.test(wc));
  ok('F5 新しいトリガーを作らない', !/newTrigger/.test(PE.slice(PE.indexOf('NUMBERSFWD:BEGIN'), PE.indexOf('NUMBERSFWD:END'))));
  const dh = pluckFn(LB, 'dailyHealthCheck');
  ok('F5 日次点検に段「数値」（?numbers=1 を読む）', /_step\('数値'\)/.test(dh) && /lbNumbersDailyCheck\(_edgeQuotaStatus\('\?numbers=1'\)/.test(dh));
  const { ctx } = world();
  const items = ctx.lbNumbersDailyCheck({ stat: { 'n_mine:ok:est_ok': 5, 'n_mine:stale:est_none': 2, 'n_store:ok+fb': 1 }, counts: { ageMin: 300 }, reconcile: [{ month: '2026-11', kind: 'reward', blocked: 2, yen: 1200, rows: 3 }],
    writeCapHit: 1, statFailAtLeast: 2, capped: ['n_store:ok'], countDiff: { done: 1, upcoming: 0 } }, Date.now(), (k) => (k === 'NUMBERS_SRC_SS_ID' ? 'SS1' : null));
  const keys = items.map((x) => x.key);
  ok('F5 日次点検の key（古い・差・件数の差・上限・統計の失敗・不完全）', ['numbers_ok', 'numbers_stale', 'numbers_reconcile_diff', 'numbers_count_diff', 'numbers_write_cap', 'numbers_stat_fail', 'numbers_stat_capped'].every((k) => keys.includes(k)), JSON.stringify(keys));
  ok('F5 答え合わせの差の文（月・円・行）', items.find((x) => x.key === 'numbers_reconcile_diff').detail === '11月 報酬の差：2 件の区分・合計 1200円・行 3件');
  ok('F5 統計の失敗は「少なくとも」', /少なくとも 2 回/.test(items.find((x) => x.key === 'numbers_stat_fail').detail));
  const st2 = (age) => ctx.lbNumbersDailyCheck({ stat: {}, counts: { ageMin: age }, reconcile: [] }, Date.now(), (k) => (k === 'NUMBERS_SRC_SS_ID' ? 'SS1' : null)).some((x) => x.key === 'numbers_stale');
  ok('F5 billing の件数が2時間より古ければ warn（numbersTick のトリガーが無い・止まった）・2時間以内なら出さない', st2(121) && !st2(120));
  ok('F5 一度も届いていなければ warn', ctx.lbNumbersDailyCheck({ stat: {}, counts: null, reconcile: [] }, Date.now(), (k) => (k === 'NUMBERS_SRC_SS_ID' ? 'SS1' : null)).some((x) => x.key === 'numbers_stale'));
  ok('F5 倒れた回数と母数を1行に', /開いた 8 回・件数が古い\/無い 2 回・billing へ倒れた 1 回/.test(items[0].detail), items[0].detail);
}
// F6
{
  const jst = (y, m) => new Date(Date.UTC(y, m - 1, 1) - 9 * 3600000);   // シートが返す日付＝日本時間のその月の1日 0:00
  const counts = COUNTS.map((r, i) => (i >= 2 ? [jst(2026, 12)].concat(r.slice(1)) : r));
  const closed = CLOSED.map((r, i) => (i === 0 ? [r[0], jst(2026, 11)].concat(r.slice(2)) : r));
  const { ctx, posts } = world({ sheets: { numbers_counts: sheet(counts), numbers_closed: sheet(closed) } });
  ctx._lbNumbersForward_(Date.now());
  const c = posts.find((p) => p.url.endsWith('/numbers/counts')), d = posts.find((p) => p.url.endsWith('/numbers/closed'));
  ok('F6 件数の月が日付でも YYYY-MM で送る', !!c && c.body.rows.length > 0 && c.body.rows.every((r) => r.mk === '2026-12'), c && JSON.stringify(c.body.rows.map((r) => r.mk)));
  ok('F6 締めの月が日付でも YYYY-MM で送る', !!d && d.body.monthKey === '2026-11' && d.body.cutover === '', d && JSON.stringify([d.body.monthKey, d.body.cutover]));
  ok('F6 文字の月はそのまま', ctx._lbNumbersMonthKey('2026-12') === '2026-12' && ctx._lbNumbersMonthKey('') === '' && ctx._lbNumbersMonthKey(null) === '');
}
console.log(`gas-numbers-forward: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
