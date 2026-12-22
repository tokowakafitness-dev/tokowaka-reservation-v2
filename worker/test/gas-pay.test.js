// 設計75 段A の GAS 側：支払いの写し（/pay/snapshot）と会員の統合の伝達（/pay/merge）
//   実行: node worker/test/gas-pay.test.js
//   G1 名簿の全員を row_count で明示（0行も）・行の鍵だけを送る（氏名・行の中身を送らない）
//   G2 かたまり：最初に期待の件数・最後だけ final・月の数は最後に
//   G3 Worker の PAY が off（503 PAY_OFF）なら静かに見送り、それ以上送らない
//   G4 名簿に無い行の数（空の行は数えない・期間が読めない行はどの月にも数える）
//   G5 押し出しの段：支払いの写しは計算入力の4つが送れた回だけ・独立の段・同じ batchId
//   G6 統合：prepare が失敗したらシートを書き換えない／prepare → 書き換え → commit の順／PAY off なら統合は進める
//   G7 設計75 §16：最初のかたまりに指紋（並びに依らない・月の数が変われば変わる）／Worker が印だけ進めたら残りを送らない／数と時刻の記録・日次点検の1行
//   ★値は架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAS = process.env.GAS_DIR || join(ROOT, 'gas');
const PE = readFileSync(join(GAS, 'PushToEdge.js'), 'utf8');
const MM = readFileSync(join(GAS, 'MemberMerge.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

function payWorld(opt = {}) {
  const posts = [];
  const ctx = {
    EDGE: { CHUNK: opt.chunk || 3 },
    _edgeProp: (k) => (k === 'EDGE_URL' ? 'https://w.example' : 'sec'),
    UrlFetchApp: { fetch: (url, o) => { const body = JSON.parse(o.payload); posts.push({ url, body });
      const code = opt.code ? opt.code(body, posts.length) : 200;
      const resp = code === 503 ? { code: 'PAY_OFF' } : (opt.reuse && body.expect ? { success: true, final: true, reused: true, stamped: body.batchId } : (body.final ? { success: true, stamped: body.batchId } : { success: true }));
      return { getResponseCode: () => code, getContentText: () => JSON.stringify(resp) }; } },
    CacheService: { getScriptCache: () => ({ get: () => (opt.cache === null ? null : JSON.stringify(opt.cache || { cols: { start: 1, end: 2 }, vals: [] })) }) },   // ★§16 で月の数を最初に作るので既定は空の契約シート
    _lbContractSheet: () => null,
    _lbContractCols: () => ({ start: 1, end: 2 }),
    _lbParseResvDate: (v) => (v ? new Date(v + 'T00:00:00+09:00') : null),   // GAS と同じく日本時間の0時
    Date,
    Utilities: { computeDigest: (_a, raw) => [...createHash('sha256').update(raw, 'utf8').digest()].map((v) => (v > 127 ? v - 256 : v)),
      DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
      formatDate: (d) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props[k] == null ? null : props[k]), setProperty: (k, v) => { props[k] = String(v); } }) },
  };
  const props = opt.props || {};
  vm.createContext(ctx);
  vm.runInContext(pluckVar(PE, 'LB_PAY_SNAP') + '\n' + ['_edgePayPost', '_edgePayMonthKeys', '_edgePaySnapshotRows', '_edgePayCoverage', '_edgePushPaySnapshot',
    '_edgePayFingerprint', '_edgePayStat', 'lbPaySnapDailyCheck'].map((n) => pluckFn(PE, n)).join('\n'), ctx);
  return { ctx, posts, props };
}
const CUSTS = [{ customer_id: 'C1', name: 'テスト 太郎' }, { customer_id: 'C2', name: 'テスト 花子' }, { customer_id: 'C3', name: 'テスト 次郎' }];
const CR = [{ row_key: 'C1#0', customer_id: 'C1', idx: 0, row_json: '["テスト 太郎"]' }, { row_key: 'C1#2', customer_id: 'C1', idx: 2 }, { row_key: 'C2#1', customer_id: 'C2', idx: 1 }];

// G1
{
  const { ctx } = payWorld();
  const s = ctx._edgePaySnapshotRows(CUSTS, CR);
  const m = Object.fromEntries(s.members.map((x) => [x.c, x.n]));
  ok('G1 名簿の全員を明示（0行の会員も row_count=0）', m.C1 === 2 && m.C2 === 1 && m.C3 === 0, JSON.stringify(m));
  ok('G1 行は customer_id と行の鍵だけ', s.rows.every((r) => Object.keys(r).sort().join(',') === 'c,k,t') && s.rows.length === 3);
  ok('G1 氏名・行の中身を送らない', !JSON.stringify(s).includes('テスト'));
}
// G2・G4
{
  const now = Date.UTC(2026, 10, 15);
  const months = (() => { const { ctx } = payWorld(); return ctx._edgePayMonthKeys(now); })();
  ok('G2 月のキーは前月・当月・翌月（JST）', JSON.stringify(months) === '["2026-10","2026-11","2026-12"]', JSON.stringify(months));
  const vals = [
    ['テスト 太郎', '2026-11-01', '2027-03-31'],   // idx0 linked
    ['テスト 花子', '2026-10-01', '2026-10-31'],   // idx1 linked（10月だけ）
    ['名簿に無い人', '2026-11-01', '2026-11-30'],  // idx2 unlinked ※CR では C1#2 として linked にしている→下で外す
    ['', '', ''],                                  // 空の行は数えない
    ['期間なし', '', ''],                          // どの月にも数える
  ];
  const { ctx, posts } = payWorld({ cache: { cols: { start: 1, end: 2 }, vals } });
  const cr2 = CR.filter((r) => r.idx !== 2);
  const res = ctx._edgePushPaySnapshot(1234, CUSTS, cr2);
  const fin = posts[posts.length - 1].body;
  ok('G2 最初のかたまりに期待の件数・final でない', posts[0].body.expect && posts[0].body.final === false && posts[0].body.expect.x === 3, JSON.stringify(posts[0].body));
  ok('G2 最後だけ final・月の数は最後に', fin.final === true && fin.rows.every((r) => r.t === 'x') && posts.slice(0, -1).every((p) => p.body.final === false));
  ok('G2 期待の件数＝送った件数', (() => { const e = posts[0].body.expect; const all = posts.flatMap((p) => p.body.rows); return all.filter((r) => r.t === 'm').length === e.m && all.filter((r) => r.t === 'r').length === e.r && all.filter((r) => r.t === 'x').length === e.x; })());
  ok('G2 同じ batchId', posts.every((p) => p.body.batchId === 1234));
  ok('G2 送り先は /pay/snapshot', posts.every((p) => /\/pay\/snapshot$/.test(p.url)));
  const nov = fin.rows.find((r) => r.mk === months[1]) || {};
  const cov = ctx._edgePayCoverage(cr2, ['2026-11']);
  ok('G4 11月：期間がかかる行と名簿に無い行（空の行は数えない・期間なしは数える）', cov[0].tot === 3 && cov[0].un === 2, JSON.stringify(cov));
  ok('G4 10月は花子の行も数える', ctx._edgePayCoverage(cr2, ['2026-10'])[0].tot === 2);
  ok('戻り値に版の印のような数', /会員3 \/ 行2/.test(res), res);
}
// G3
{
  const { ctx, posts } = payWorld({ code: () => 503 });
  const r = ctx._edgePushPaySnapshot(1, CUSTS, CR);
  ok('G3 PAY off なら見送り・それ以上送らない', r === '見送り（PAY off）' && posts.length === 1, r);
  const w = payWorld({ code: (b, n) => (n === 2 ? 500 : 200) });
  let threw = false; try { w.ctx._edgePushPaySnapshot(1, CUSTS, CR); } catch (_) { threw = true; }
  ok('G3 途中の失敗は例外（final を送らない）', threw && !w.posts.some((p) => p.body.final));
}
// G5（段の並び）
{
  const impl = pluckFn(PE, '_pushToEdgeAllImpl');
  const iCalc = impl.indexOf("step('計算入力（"), iPay = impl.indexOf("step('支払いの写し'"), iSet = impl.indexOf('_payCr = cr;'), iOpen = impl.indexOf("_edgePushRowsF('opening'");
  ok('G5 支払いの写しは計算入力の後の独立の段', iCalc > 0 && iPay > iCalc && !impl.slice(iCalc, iPay).includes('_edgePushPaySnapshot'));
  ok('G5 _payCr は4つ目（棚卸し）を送った後にだけ入る', iSet > iOpen && iOpen > 0);
  ok('G5 送れなかった回は見送る（§16：見送りも数える）', /if \(!_payCr\) \{ _edgePayStat\('noInput'\); return '見送り/.test(impl));
  ok('G5 同じ batchId を渡す', /_edgePushPaySnapshot\(batchId, customers, _payCr\)/.test(impl));
}
// G6（統合）
function mergeWorld(payCode) {
  const calls = [];
  const sheet = (name, data) => ({
    getLastRow: () => data.length + 1, getLastColumn: () => 14,
    getRange: (r, c, nr, nc) => ({ getValues: () => data.map((x) => x.slice()), setValue: (v) => calls.push(['set', name, r, c]) }),
  });
  const map = [['C1', 'テスト 太郎'], ['C2', 'テスト 太郎']].map(([id, nm]) => { const r = new Array(14).fill(''); r[0] = id; r[1] = nm; return r; });
  const resv = [['2026-11-01', '', 'C2', '', '', '', 'confirmed', '', '', '', '', '']];
  const ctx = {
    LINE_BOOKING: { MAP_SHEET: 'map', RESV_SHEET: 'resv' }, MAP_COL: { CUSTOMER_ID: 1, NAME: 2, CONTRACT_STAT: 9, AUTH_STATE: 10, NOTE: 14 },
    SETTINGS: { TIMEZONE: 'Asia/Tokyo' }, Logger: { log: () => {} },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    _lbSheet: (n) => (n === 'map' ? sheet('map', map) : sheet('resv', resv)), _lbNormName: (s) => String(s).replace(/\s+/g, ''),
    SpreadsheetApp: { flush: () => calls.push(['flush']) }, CacheService: { getScriptCache: () => ({ remove: () => {} }) },
    Utilities: { formatDate: () => '2026/12/01', computeDigest: () => new Array(32).fill(7), DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 } },
    _edgeProp: (k) => (k === 'EDGE_URL' ? 'https://w.example' : 'sec'),
    //   設計72 段C：体の記録の付け替え（積む）と名簿の写しは別の検査（gas-line-members）。ここでは通す
    _edgeBodyReassign: () => ({ ok: true, queued: true }), _edgePushCustomersNow: () => ({ ok: true }),
    _lbResvGate: () => ({ mode: 'ledger' }),   // 設計105 S3：ledger の経路（d1 は gas-resv-s3-merge.test.js）
    UrlFetchApp: { fetch: (url, o) => { const b = JSON.parse(o.payload); calls.push(['pay', b.stage]); const code = payCode(b.stage);
      return { getResponseCode: () => code, getContentText: () => JSON.stringify(code === 200 ? { success: true } : { code: code === 503 ? 'PAY_OFF' : 'X' }) }; } },
    Date,
  };
  vm.createContext(ctx);
  vm.runInContext(['mergeMembers', '_mmPayReqId', '_mmPayMerge', 'mergeMembersCommitPay'].map((n) => pluckFn(MM, n)).join('\n'), ctx);
  return { ctx, calls };
}
{
  const a = mergeWorld(() => 500);
  a.ctx.mergeMembers('C1', 'C2', true);
  ok('G6 prepare が失敗したらシートを書き換えない', a.calls.filter((c) => c[0] === 'set').length === 0 && a.calls.some((c) => c[0] === 'pay' && c[1] === 'prepare'), JSON.stringify(a.calls));
  const b = mergeWorld(() => 200);
  b.ctx.mergeMembers('C1', 'C2', true);
  const order = b.calls.map((c) => (c[0] === 'pay' ? 'pay:' + c[1] : c[0]));
  const iP = order.indexOf('pay:prepare'), iS = order.indexOf('set'), iF = order.indexOf('flush'), iC = order.indexOf('pay:commit');
  ok('G6 prepare → 書き換え → commit の順', iP >= 0 && iP < iS && iS < iF && iF < iC, JSON.stringify(order));
  const c = mergeWorld(() => 503);
  c.ctx.mergeMembers('C1', 'C2', true);
  ok('G6 PAY off なら統合は進め、commit は送らない', c.calls.some((x) => x[0] === 'set') && !c.calls.some((x) => x[1] === 'commit'));
  const dsim = mergeWorld((st) => (st === 'commit' ? 500 : 200));
  dsim.ctx.mergeMembers('C1', 'C2', true);
  ok('G6 commit が失敗してもシートは書き換え済み（保留が残る＝Worker 側で確認が要る）', dsim.calls.some((x) => x[0] === 'set'));
  const e = mergeWorld(() => 200);
  ok('G6 下見（apply なし）では支払いへ送らない', (e.ctx.mergeMembers('C1', 'C2', false), !e.calls.some((x) => x[0] === 'pay')));
  ok('G6 番号は同じ2人なら同じ・形', (() => { const x = e.ctx._mmPayReqId('C1', 'C2'); return x === e.ctx._mmPayReqId('C1', 'C2') && /^mg-[0-9a-f]{40}$/.test(x); })());
  ok('G6 取り消しの関数は無い', !/stage: 'cancel'/.test(MM) && !/function cancelMemberMergeHold/.test(MM));
}

// G7 設計75 §16
{
  const nb = payWorld({ cache: null });
  let threw0 = false; try { nb.ctx._edgePushPaySnapshot(9, CUSTS, CR); } catch (_) { threw0 = true; }
  ok('G7 契約シートが読めなければ何も送らずに失敗（途中まで送った回を作らない）・失敗を数える', threw0 && nb.posts.length === 0 && Object.values(JSON.parse(nb.props.LB_PAY_SNAP_STAT).d)[0].fail === 1);
}
{
  const { ctx, posts, props } = payWorld({ chunk: 2 });
  ctx._edgePushPaySnapshot(10, CUSTS, CR);
  const fp = posts[0].body.fp;
  ok('G7 最初のかたまりに指紋（16進64字）・2つ目以降には無い', /^[0-9a-f]{64}$/.test(fp) && posts.slice(1).every((p) => p.body.fp === undefined), JSON.stringify(posts[0].body));
  const s = ctx._edgePaySnapshotRows(CUSTS, CR);
  const fpRev = ctx._edgePayFingerprint({ members: s.members.slice().reverse(), rows: s.rows.slice().reverse() }, [{ mk: '2026-11', tot: 1, un: 0 }]);
  const fpFwd = ctx._edgePayFingerprint(s, [{ mk: '2026-11', tot: 1, un: 0 }]);
  ok('G7 指紋は並びに依らない', fpRev === fpFwd);
  ok('G7 月の数（名簿に無い行）が変われば指紋が変わる', fpFwd !== ctx._edgePayFingerprint(s, [{ mk: '2026-11', tot: 1, un: 1 }]));
  ok('G7 行の鍵が変われば指紋が変わる', fpFwd !== ctx._edgePayFingerprint({ members: s.members, rows: s.rows.map((r, i) => (i ? r : { ...r, k: 'C1#9' })) }, [{ mk: '2026-11', tot: 1, un: 0 }]));
  ok('G7 指紋に氏名が入らない（入力に名前があっても会員IDと鍵だけ）', !JSON.stringify(posts[0].body).includes('テスト'));
  const st = JSON.parse(props.LB_PAY_SNAP_STAT);
  const day = Object.keys(st.d)[0];
  ok('G7 送った回を数える・時刻を残す', st.d[day].sent === 1 && st.lastSentAt > 0, props.LB_PAY_SNAP_STAT);
}
{
  const w = payWorld({ chunk: 2, reuse: true });
  const r = w.ctx._edgePushPaySnapshot(11, CUSTS, CR);
  const st = JSON.parse(w.props.LB_PAY_SNAP_STAT);
  ok('G7 Worker が印だけ進めたら残りのかたまりと final を送らない', w.posts.length === 1 && /印だけ/.test(r), r + ' ' + w.posts.length);
  ok('G7 印だけの回を数える', Object.values(st.d)[0].reused === 1 && st.lastReusedAt > 0);
}
{
  const w = payWorld({ chunk: 2, code: (b, n) => (n === 2 ? 503 : 200) });
  const r = w.ctx._edgePushPaySnapshot(12, CUSTS, CR);
  ok('G7 途中で PAY off になったら見送り・final を送らない', /見送り/.test(r) && !w.posts.some((p) => p.body.final), r);
  ok('G7 途中の PAY off も数える', Object.values(JSON.parse(w.props.LB_PAY_SNAP_STAT).d)[0].off === 1);
  const f = payWorld({ chunk: 2, code: (b, n) => (n === 2 ? 500 : 200) });
  try { f.ctx._edgePushPaySnapshot(13, CUSTS, CR); } catch (_) {}
  ok('G7 失敗を数える', Object.values(JSON.parse(f.props.LB_PAY_SNAP_STAT).d)[0].fail === 1);
}
{
  const { ctx } = payWorld();
  const now = Date.UTC(2026, 11, 5, 3);   // JST 12/5 12時 → 昨日＝12/4
  const get = (o) => (k) => (k === 'LB_PAY_SNAP_STAT' ? (typeof o === 'string' ? o : JSON.stringify(o)) : null);
  const one = (o) => ctx.lbPaySnapDailyCheck(now, get(o));
  ok('G7 点検：昨日送った・印だけがあれば ok（info の1行の材料）', (() => { const r = one({ d: { '2026-12-04': { sent: 1, reused: 95 } } }); return r.state === 'ok' && /印だけ 95/.test(r.line); })());
  ok('G7 点検：PAY off でないのに0回なら quiet（静かに止まっていない）', one({ d: { '2026-12-03': { sent: 3 } } }).state === 'quiet');
  ok('G7 点検：PAY off の日は quiet にしない', one({ d: { '2026-12-04': { off: 97 } } }).state === 'ok');
  ok('G7 点検：失敗があれば fail（数は失敗＋切り替えなし）', (() => { const r = one({ d: { '2026-12-04': { reused: 90, fail: 2, notStamped: 1 } } }); return r.state === 'fail' && r.n === 3; })());
  ok('G7 点検：記録が壊れていれば broken', one('{oops').state === 'broken');
  ok('G7 点検：計算入力なしで見送った日は quiet でなく fail（原因が分かる）', (() => { const r = one({ d: { '2026-12-04': { noInput: 96 } } }); return r.state === 'fail' && r.n === 96 && /計算入力なしで見送り 96/.test(r.line); })());
  ok('G7 点検：記録が無ければ none（何も出さない）', ctx.lbPaySnapDailyCheck(now, () => null).state === 'none');
  const LBsrc = readFileSync(join(GAS, 'LineBooking.js'), 'utf8');
  ok('G7 日次点検が4つの状態を key にして add する（段「支払いの写し」）', ['pay_snap_stat_broken', 'pay_snap_quiet', 'pay_snap_fail', 'pay_snap_ok'].every((k) => LBsrc.includes("add('" + k + "', '支払いの写し'")));
  ok('G7 点検は日次点検から呼ばれる（段の名前「支払いの写し」）', /lbPaySnapDailyCheck\(Date\.now\(\), function \(k\) \{ return _lbProp\(k\); \}\)/.test(LBsrc));
}

console.log(`${fail ? '❌' : '✅'} GAS 支払いの写しと統合（設計75） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
