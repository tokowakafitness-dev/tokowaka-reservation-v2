// 契約の再開・新規登録の契約状況を、15分ごとの押し出しの先頭で active に上げる（設計88）を入口から通す検査
//   実行: node worker/test/contract-status-upgrade.test.js
//
// ★なぜ要るのか（2026-12-07 オーナー決定）
//   契約を再開した会員が「体重」を送っても無言だった。契約状況（customer_line_map G列）は毎朝3時の
//   syncContractStatus まで expired のまま、Worker は D1 の contract_status が 'active' の会員だけ体重を受ける（I-LW10）。
//   新規登録も3時まで空欄。→ pushToEdgeLight（15分ごと）の先頭で「上げるだけ」の同期を走らせ、同じ実行の customers 段で D1 へ送る。
//
//   ① 入口 pushToEdgeLight（本物）→ G列が active になってから pushToEdgeAll が呼ばれる・_edgeCustomers（本物）の contract_status も active
//   ② expired・空欄 → active。active・suspended・統合済み → 触らない。終わった契約だけ → 下げない（expired のまま・書かない）
//   ③ verified でない行・同じ顧客IDの verified 行が2つ・移行ギャップ・契約シートが読めない → 書かない
//   ④ 書く直前に読み直し、値が変わっていたら書かない
//   ⑤ 上げる前に契約の写し（lb_contract_all）を捨てる
//   ⑥ 3時の syncContractStatus と同じ判定（_lbContractWantStat を共有）
//   ⑦ 例外が出ても押し出しは止まらない・記録 LB_CSTAT_UP_LAST
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }
function pluck(src, name) {
  const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
const MAP_COL_SRC = LB.match(/var MAP_COL = \{[\s\S]*?\n\};/)[0];
const UP_PROP_SRC = LB.match(/^var LB_CSTAT_UP_PROP = [^\n]+$/m)[0];

const NOW = Date.UTC(2026, 11, 7, 3, 0, 0);   // 2026-12-07 12:00 JST
const d = (y, m, dd) => new Date(Date.UTC(y, m - 1, dd, -9));
const row = (start, end) => ({ start, end });
// 名簿の1行（A〜Q）
const mapRow = (cid, stat, auth = 'verified', phone = '0900000' + cid.slice(-4)) => {
  const r = new Array(17).fill('');
  r[0] = 'U' + cid; r[1] = cid; r[2] = 'テスト ' + cid; r[3] = phone; r[5] = '月4回'; r[6] = stat; r[7] = auth; r[8] = new Date(NOW - 86400000);
  return r;
};

function world(members, contractsByCid, o = {}) {
  const writes = [], order = [], props = new Map(), cacheRemoved = [], rowsCalls = [];
  const sheet = {
    getLastRow: () => members.length + 1,
    getLastColumn: () => 17,
    getRange: (r, c, nr, nc) => (nr === undefined
      ? { getValue: () => { if (o.changeBeforeWrite && o.changeBeforeWrite(r)) members[r - 2][c - 1] = o.changeBeforeWrite(r); return members[r - 2][c - 1]; },
          setValue: (v) => { writes.push({ row: r, col: c, v }); members[r - 2][c - 1] = v; } }
      : { getValues: () => (r === 1 ? [new Array(nc).fill('h')] : members.map((m) => m.slice(0, nc))) }),
  };
  const ctx = {
    JSON, Math, Number, String, Array, Object, RegExp,
    Date: class extends Date { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } },
    Logger: { log: () => {} }, LINE_BOOKING: { MAP_SHEET: 'customer_line_map' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)) }) },
    CacheService: { getScriptCache: () => ({ remove: (k) => { cacheRemoved.push({ k, beforeRows: rowsCalls.length }); } }) },
    _lbSheet: () => sheet,
    _lbContractSheet: () => (o.noContractSheet ? null : { getLastRow: () => (o.emptyContract ? 1 : 10) }),
    _lbPhoneByCustomerId: (cid) => { const m = members.find((x) => x[1] === cid); return m ? m[3] : ''; },
    _lbContractRowsAll: (name, phone, fresh, cid) => { rowsCalls.push({ name, phone, fresh, cid }); if (o.rowsThrow) throw new Error('x'); return contractsByCid[cid] || []; },
    _lbCustKanaCol: () => -1, _edgeTrainerKana: () => '',
    pushToEdgeAll: () => { order.push('push:' + members.map((m) => m[6]).join(',')); ctx._lastCustomers = ctx._edgeCustomers(); },
    _edgeHealJobTrigger: () => {}, lbDwPullBehind: () => {}, lbDualWriteDrain: () => {}, lbSquadBeat: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext([MAP_COL_SRC, UP_PROP_SRC, pluck(LB, '_lbContractEndOfDayMs'), pluck(LB, '_lbContractWantStat'), pluck(LB, 'syncContractStatus'),
    pluck(LB, '_lbContractStatusUpgrade'), pluck(PE, '_edgeIdOrNull'), pluck(PE, '_edgeVerifiedLineByRow'), pluck(PE, '_edgeCustomers'),
    pluck(PE, 'pushToEdgeLight')].join('\n'), ctx);
  return { ctx, members, writes, order, props, cacheRemoved, rowsCalls, last: () => JSON.parse(props.get('LB_CSTAT_UP_LAST') || 'null') };
}

console.log('=== ① 入口 pushToEdgeLight → 押し出しより前に active ===');
{
  const w = world([mapRow('C0001', 'expired'), mapRow('C0002', '')], { C0001: [row(d(2026, 6, 1), d(2026, 11, 30)), row(d(2026, 12, 6), null)], C0002: [row(d(2026, 12, 10), null)] });
  w.ctx.pushToEdgeLight();
  ok('①-1 ★再開（expired＋新しい契約）→ active', w.members[0][6] === 'active', w.members[0][6]);
  ok('①-2 ★新規登録（空欄＋開始前の契約）→ active', w.members[1][6] === 'active', w.members[1][6]);
  ok('①-3 ★pushToEdgeAll が呼ばれた時点で既に active（同じ実行で D1 へ）', w.order[0] === 'push:active,active', JSON.stringify(w.order));
  const cs = w.ctx._lastCustomers;
  ok('①-4 ★_edgeCustomers（本物）の contract_status が active＝customers 段で送られる', cs && cs.length === 2 && cs.every((c) => c.contract_status === 'active'), JSON.stringify(cs && cs.map((c) => c.contract_status)));
  ok('①-5 記録 LB_CSTAT_UP_LAST（見た2・上げた2）', w.last() && w.last().checked === 2 && w.last().up === 2 && w.last().code === 'ok', JSON.stringify(w.last()));
}

console.log('=== ② 上げるだけ ===');
{
  const w = world([mapRow('C0001', 'active'), mapRow('C0002', 'suspended'), mapRow('C0003', '統合済み'), mapRow('C0004', 'expired'), mapRow('C0005', '')],
    { C0001: [], C0002: [row(d(2026, 1, 1), null)], C0003: [row(d(2026, 1, 1), null)], C0004: [row(d(2026, 1, 1), d(2026, 11, 30))], C0005: [] });
  w.ctx._lbContractStatusUpgrade();
  ok('②-1 ★active で契約が無くても下げない（降格は3時のまま）', w.members[0][6] === 'active');
  ok('②-2 suspended・統合済みは触らない', w.members[1][6] === 'suspended' && w.members[2][6] === '統合済み');
  ok('②-3 終わった契約だけの expired は expired のまま', w.members[3][6] === 'expired');
  ok('②-4 契約の無い空欄は空欄のまま（expired と書かない）', w.members[4][6] === '');
  ok('②-5 ★1つも書かない', w.writes.length === 0, JSON.stringify(w.writes));
  ok('②-6 見るのは空欄・expired の行だけ（active 等の契約は読まない）', w.rowsCalls.map((c) => c.cid).join(',') === 'C0004,C0005', JSON.stringify(w.rowsCalls));
  //   終了日の当日は終わりまで active（3時の同期と同じ）
  const w2 = world([mapRow('C0006', 'expired')], { C0006: [row(d(2026, 11, 1), d(2026, 12, 7))] });
  w2.ctx._lbContractStatusUpgrade();
  ok('②-7 終了日が今日 → active（その日の終わりまで有効）', w2.members[0][6] === 'active');
}

console.log('=== ③ 上げない ===');
{
  const w = world([mapRow('C0001', 'expired', 'pending'), mapRow('C0002', 'expired', 'rejected'), mapRow('C0003', 'expired'), mapRow('C0003', 'expired'), mapRow('C0004', 'expired')],
    { C0001: [row(d(2026, 1, 1), null)], C0002: [row(d(2026, 1, 1), null)], C0003: [row(d(2026, 1, 1), null)], C0004: Object.assign([row(d(2026, 12, 1), null)], { migrationGap: true }) });
  w.ctx._lbContractStatusUpgrade();
  ok('③-1 verified でない行は上げない', w.members[0][6] === 'expired' && w.members[1][6] === 'expired');
  ok('③-2 ★同じ顧客IDの verified 行が2つ → 上げない（dup）', w.members[2][6] === 'expired' && w.members[3][6] === 'expired' && w.last().dup === 2, JSON.stringify(w.last()));
  ok('③-3 移行ギャップ → 上げない（gap）', w.members[4][6] === 'expired' && w.last().gap === 1, JSON.stringify(w.last()));
  ok('③-4 書いていない', w.writes.length === 0);
  for (const [label, opt, code] of [['契約シートが無い', { noContractSheet: true }, 'no_contract_sheet'], ['契約シートが空', { emptyContract: true }, 'no_contract_sheet']]) {
    const w2 = world([mapRow('C0001', 'expired')], { C0001: [row(d(2026, 1, 1), null)] }, opt);
    w2.ctx._lbContractStatusUpgrade();
    ok(`③-5 ${label} → 書かない・記録に ${code}`, w2.writes.length === 0 && w2.last().code === code && w2.rowsCalls.length === 0, JSON.stringify(w2.last()));
  }
  const w3 = world([mapRow('C0001', 'active')], {});
  w3.ctx._lbContractStatusUpgrade();
  ok('③-6 対象が0なら契約シートを読まない・写しも捨てない', w3.cacheRemoved.length === 0 && w3.rowsCalls.length === 0 && w3.last().checked === 0);
}

console.log('=== ④ 書く直前に読み直す ===');
{
  const w = world([mapRow('C0001', 'expired'), mapRow('C0002', 'expired')], { C0001: [row(d(2026, 1, 1), null)], C0002: [row(d(2026, 1, 1), null)] },
    { changeBeforeWrite: (r) => (r === 2 ? '統合済み' : null) });
  w.ctx._lbContractStatusUpgrade();
  ok('④-1 ★間に統合済みになった行は上書きしない', w.members[0][6] === '統合済み');
  ok('④-2 他の行は上げる', w.members[1][6] === 'active' && w.writes.length === 1 && w.writes[0].row === 3 && w.writes[0].col === 7, JSON.stringify(w.writes));
}

console.log('=== ⑤ 契約の写しを捨ててから読む・電話は顧客IDで最初の行 ===');
{
  const w = world([mapRow('C0001', 'expired', 'verified', '0901111'), mapRow('C0002', 'expired')], { C0001: [row(d(2026, 1, 1), null)] });
  w.ctx._lbContractStatusUpgrade();
  ok('⑤-1 ★契約を読む前に lb_contract_all を捨てる（1回だけ）', w.cacheRemoved.length === 1 && w.cacheRemoved[0].k === 'lb_contract_all' && w.cacheRemoved[0].beforeRows === 0, JSON.stringify(w.cacheRemoved));
  ok('⑤-2 契約は氏名・電話・顧客IDで引く（写しは使う＝fresh=false）', w.rowsCalls[0].cid === 'C0001' && w.rowsCalls[0].phone === '0901111' && w.rowsCalls[0].fresh === false && w.rowsCalls[0].name === 'テスト C0001', JSON.stringify(w.rowsCalls[0]));
  //   電話は _lbPhoneByCustomerId と同じ選び方（顧客IDで最初の行・認証を問わない）
  const w2 = world([mapRow('C0003', '', 'pending', '0902222'), mapRow('C0003', '', 'verified', '0903333')], { C0003: [row(d(2026, 1, 1), null)] });
  w2.ctx._lbContractStatusUpgrade();
  ok('⑤-3 電話は顧客IDで最初の行（3時の同期の _lbPhoneByCustomerId と同じ）', w2.rowsCalls[0] && w2.rowsCalls[0].phone === w2.ctx._lbPhoneByCustomerId('C0003'), JSON.stringify(w2.rowsCalls));
}

console.log('=== ⑥ 3時の同期と同じ判定 ===');
{
  const cases = [[], [row(d(2026, 1, 1), d(2026, 12, 6))], [row(d(2026, 1, 1), d(2026, 12, 7))], [row(d(2027, 1, 1), null)], [row(null, d(2026, 11, 1))], [row(d(2026, 1, 1), null)]];
  for (let i = 0; i < cases.length; i++) {
    const a = world([mapRow('C0001', 'expired')], { C0001: cases[i] });
    a.ctx._lbContractStatusUpgrade();
    const b = world([mapRow('C0001', 'expired')], { C0001: cases[i] });
    b.ctx.syncContractStatus();
    ok(`⑥-${i + 1} 上げる側と3時の同期の結果が同じ（expired から）`, a.members[0][6] === b.members[0][6], a.members[0][6] + ' vs ' + b.members[0][6]);
  }
  ok('⑥-7 ★判定は1か所（syncContractStatus と _lbContractStatusUpgrade の両方が _lbContractWantStat を呼ぶ）',
    /_lbContractWantStat\(/.test(pluck(LB, 'syncContractStatus')) && /_lbContractWantStat\(/.test(pluck(LB, '_lbContractStatusUpgrade')));
}

console.log('=== ⑦ 例外でも押し出しは止まらない ===');
{
  const w = world([mapRow('C0001', 'expired')], { C0001: [row(d(2026, 1, 1), null)] }, { rowsThrow: true });
  let threw = false;
  try { w.ctx.pushToEdgeLight(); } catch (e) { threw = true; }
  ok('⑦-1 引き上げで例外 → pushToEdgeLight は外へ投げず、押し出しは走る', !threw && w.order.length === 1 && w.members[0][6] === 'expired', JSON.stringify(w.order));
  ok('⑦-2 ★新しいトリガーを作らない（引き上げの関数に ScriptApp が無い）', !/ScriptApp/.test(pluck(LB, '_lbContractStatusUpgrade')));
  const light = pluck(PE, 'pushToEdgeLight');
  ok('⑦-3 ★配線：pushToEdgeLight の中で pushToEdgeAll より前に呼ぶ', light.indexOf('_lbContractStatusUpgrade()') > 0 && light.indexOf('_lbContractStatusUpgrade()') < light.indexOf('pushToEdgeAll('));
}

console.log(`\n契約状況の引き上げ（設計88）: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
