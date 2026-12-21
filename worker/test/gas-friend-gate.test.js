// 設計108 友だちの関門（GAS 側・2026-12-15）
//   実行: node worker/test/gas-friend-gate.test.js
//   gas/LineBooking.js の末尾の節（▼設計108〜▲）と入口（_lbDispatch・liffApi・doPost）を vm で動かし、外の世界（プロパティ・キャッシュ・UrlFetch）だけ身代わりにする
//   F1 スイッチ：off／未設定／それ以外の値は LINE へ問い合わせない・何も止めない
//   F2 log：数えるだけ（404 でも止めない）
//   F3 on：404 だけ NOT_FRIEND・200 は通して1時間控える・控えがあれば問い合わせない・404 は控えない
//   F4 確かめられない（500・例外・トークンなし・ID の形が違う）は通して unknown に数える（MODEL E-FRIEND1）
//   F5 対象の操作だけ（取消・変更・代行は問い合わせない）
//   F6 数に LINE ID を書かない・直近7日だけ
//   W1〜W3 配線：_lbDispatch・liffApi・doPost の入口で断り、予約の関数を呼ばない
//   W4 LB_WP_CODES に NOT_FRIEND
//   ★LINE ID は架空の値だけ
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const FG = (LB.match(/\n\/\/ ▼設計108 友だちの関門[\s\S]*?\n\/\/ ▲設計108 友だちの関門ここまで/) || [''])[0];
if (!FG) { console.log('❌ LineBooking.js に設計108 の節が無い'); process.exit(1); }
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }
const pluck = (src, name) => { const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('見つからない ' + name); return m[0]; };

const UID = 'U' + '0'.repeat(31) + 'a';
const UID2 = 'U' + '0'.repeat(31) + 'b';

function world(opt) {
  const o = opt || {};
  const props = Object.assign({ LINE_MESSAGING_TOKEN: 'TK' }, o.props || {});
  const cache = {}; const fetched = []; const calls = [];
  const ctx = {
    JSON, String, Number, Object, Date, Math, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v, s) => { cache[k] = v; cache['ttl:' + k] = s; } }) },
    UrlFetchApp: { fetch: (url, p) => { fetched.push({ url, auth: p.headers.Authorization, mute: p.muteHttpExceptions });
      if (o.throws) throw new Error('net');
      return { getResponseCode: () => (typeof o.code === 'function' ? o.code(url) : (o.code || 200)) }; } },
    Utilities: { formatDate: () => o.day || '2026-12-15' },
  };
  vm.createContext(ctx);
  vm.runInContext(FG, ctx);
  return { ctx, props, cache, fetched, calls };
}
const stat = (w) => { try { return JSON.parse(w.props.LB_FRIEND_STAT || '{}'); } catch (e) { return null; } };

// F1
for (const v of [undefined, '', 'off', 'ON', ' on', 'true', '1']) {
  const w = world({ props: v === undefined ? {} : { LB_FRIEND_GATE: v }, code: 404 });
  const r = w.ctx._lbFriendGate('line_makeReservationLine', UID);
  ok(`F1 スイッチ ${JSON.stringify(v)} は何もしない（問い合わせない・数えない）`, r === null && w.fetched.length === 0 && !w.props.LB_FRIEND_STAT);
}
// F2
{
  const w = world({ props: { LB_FRIEND_GATE: 'log' }, code: 404 });
  const r = w.ctx._lbFriendGate('line_makeReservationLine', UID);
  const s = stat(w)['2026-12-15'];
  ok('F2-1 log は 404 でも止めない', r === null);
  ok('F2-2 log は not_friend を数え blocked は0', s && s.not_friend === 1 && s.blocked === 0, JSON.stringify(s));
  ok('F2-3 profile の URL・トークン・muteHttpExceptions', w.fetched[0].url === 'https://api.line.me/v2/bot/profile/' + UID && w.fetched[0].auth === 'Bearer TK' && w.fetched[0].mute === true);
}
// F3
{
  const w = world({ props: { LB_FRIEND_GATE: 'on' }, code: 404 });
  const r = w.ctx._lbFriendGate('line_selfRegister', UID);
  ok('F3-1 on＋404 は NOT_FRIEND', r && r.success === false && r.code === 'NOT_FRIEND' && /友だち追加/.test(r.message), JSON.stringify(r));
  ok('F3-2 blocked と not_friend を数える', stat(w)['2026-12-15'].blocked === 1 && stat(w)['2026-12-15'].not_friend === 1);
  ok('F3-3 404 は控えない（追加した直後に通る）', !('lbfg:' + UID in w.cache));
  w.ctx._lbFriendGate('line_selfRegister', UID);
  ok('F3-4 2回目も問い合わせる', w.fetched.length === 2);
}
{
  const w = world({ props: { LB_FRIEND_GATE: 'on' }, code: 200 });
  const r1 = w.ctx._lbFriendGate('line_makeReservationLine', UID);
  const r2 = w.ctx._lbFriendGate('line_makeBatchReservation', UID);
  ok('F3-5 on＋200 は通す', r1 === null && r2 === null);
  ok('F3-6 友だちの答えを1時間控え、2回目は問い合わせない', w.fetched.length === 1 && w.cache['lbfg:' + UID] === '1' && w.cache['ttl:lbfg:' + UID] === 3600);
  ok('F3-7 friend を2回数える', stat(w)['2026-12-15'].friend === 2);
  w.ctx._lbFriendGate('line_makeReservationLine', UID2);
  ok('F3-8 控えは人ごと（別の人は問い合わせる）', w.fetched.length === 2);
}
// F4
for (const [name, opt, uid] of [['500', { code: 500 }, UID], ['429', { code: 429 }, UID], ['例外', { throws: true }, UID],
  ['トークンなし', { props: { LINE_MESSAGING_TOKEN: '' } }, UID], ['ID の形が違う', { code: 404 }, 'U123'], ['ID が無い', { code: 404 }, '']]) {
  const props = Object.assign({ LB_FRIEND_GATE: 'on' }, opt.props || {});
  const w = world(Object.assign({}, opt, { props }));
  const r = w.ctx._lbFriendGate('line_makeReservationLine', uid);
  const s = stat(w)['2026-12-15'];
  ok(`F4 ${name} は通して unknown に数える`, r === null && s && s.unknown === 1 && s.blocked === 0, JSON.stringify(s));
}
{
  const w = world({ props: { LB_FRIEND_GATE: 'on', LINE_MESSAGING_TOKEN: '' } });
  w.ctx._lbFriendGate('line_makeReservationLine', 'U123');
  ok('F4-x 形が違う ID・トークンなしでは LINE へ問い合わせない', w.fetched.length === 0);
}
// F5
{
  const w = world({ props: { LB_FRIEND_GATE: 'on' }, code: 404 });
  const outs = ['line_cancelReservation', 'line_changeReservation', 'line_makeReservationLineProxy', 'line_makeBatchReservationProxy', 'line_makeAdminBooking', 'line_boot', 'line_ownerFreeChange', '']
    .map((a) => w.ctx._lbFriendGate(a, UID));
  ok('F5-1 取消・変更・代行・読み取りは問い合わせない・止めない', outs.every((x) => x === null) && w.fetched.length === 0);
  const ins = ['line_selfRegister', 'line_verifyMembership', 'line_makeReservationLine', 'line_makeRecurringReservation', 'line_makeBatchReservation', 'line_makeTransferReservation']
    .map((a) => w.ctx._lbFriendGate(a, UID));
  ok('F5-2 対象の6つは止める', ins.every((x) => x && x.code === 'NOT_FRIEND'));
}
// F6
{
  const w = world({ props: { LB_FRIEND_GATE: 'log', LB_FRIEND_STAT: JSON.stringify({ '2026-12-01': {}, '2026-12-02': {}, '2026-12-03': {}, '2026-12-04': {}, '2026-12-05': {}, '2026-12-06': {}, '2026-12-07': {}, '2026-12-08': {} }) }, code: 404 });
  w.ctx._lbFriendGate('line_makeReservationLine', UID);
  const keys = Object.keys(stat(w));
  ok('F6-1 直近7日だけ残す', keys.length === 7 && keys[keys.length - 1] === '2026-12-15' && !keys.includes('2026-12-01'), keys.join(','));
  ok('F6-2 数に LINE ID を書かない', w.props.LB_FRIEND_STAT.indexOf(UID) < 0);
  const w2 = world({ props: { LB_FRIEND_GATE: 'log', LB_FRIEND_STAT: '{壊れた' }, code: 200 });
  ok('F6-3 壊れた数でも止めない・書き直す', w2.ctx._lbFriendGate('line_makeReservationLine', UID) === null && stat(w2)['2026-12-15'].friend === 1);
  ok('F6-4 スイッチの関数', (() => { const w3 = world(); w3.ctx.lbFriendGateSetOn(); const a = w3.ctx._lbFriendMode(); w3.ctx.lbFriendGateSetLog(); const b = w3.ctx._lbFriendMode(); w3.ctx.lbFriendGateSetOff(); return a === 'on' && b === 'log' && w3.ctx._lbFriendMode() === 'off'; })());
}

// ---------------- 配線（W1〜W3）
function wired(opt) {
  const w = world(opt);
  const called = [];
  const stub = (n) => function () { called.push(n); return { success: true }; };
  Object.assign(w.ctx, {
    verifyLineIdToken: () => ({ ok: true, lineUserId: UID }),
    _lbJson: (o) => o, _lbWlFlush() {}, edgeAfterWrite() {},
    makeReservationLine: stub('makeReservationLine'), selfRegister: stub('selfRegister'), verifyMembership: stub('verifyMembership'),
    makeBatchReservationLine: stub('makeBatchReservationLine'), makeTransferReservationLine: stub('makeTransferReservationLine'),
    makeRecurringReservationLine: stub('makeRecurringReservationLine'), cancelReservationLine: stub('cancelReservationLine'),
    changeReservationLine: stub('changeReservationLine'), getMemberStatus: stub('getMemberStatus'),
    _lbParseItems: () => [], _LB_LOCK_TALLY: null,
  });
  vm.runInContext(pluck(LB, '_lbDispatch') + pluck(LB, '_lbScreenOpId') + pluck(LB, 'liffApi') + pluck(LB, 'doPost'), w.ctx);
  return { w, called };
}
{
  const { w, called } = wired({ props: { LB_FRIEND_GATE: 'on' }, code: 404 });
  const r = w.ctx._lbDispatch({ trainerId: 'A', startISO: 'x' }, 'line_makeReservationLine', UID, {});
  ok('W1-1 _lbDispatch：友だちでなければ予約の関数を呼ばずに NOT_FRIEND', r.code === 'NOT_FRIEND' && !called.includes('makeReservationLine'));
  const r2 = w.ctx._lbDispatch({}, 'line_selfRegister', UID, {});
  ok('W1-2 _lbDispatch：登録も同じ', r2.code === 'NOT_FRIEND' && !called.includes('selfRegister'));
  const r3 = w.ctx._lbDispatch({ reservationId: 'R1' }, 'line_cancelReservation', UID, {});
  ok('W1-3 _lbDispatch：取消は止めない', called.includes('cancelReservationLine') && r3.success === true);
  const r4 = JSON.parse(w.ctx.liffApi(JSON.stringify({ action: 'makeReservationLine', idToken: 'x' })));
  ok('W2 liffApi（旧経路）も入口で断る', r4.code === 'NOT_FRIEND' && called.filter((x) => x === 'makeReservationLine').length === 0);
  const r5 = w.ctx.doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: 'verifyMembership', idToken: 'x', code: '1' }) } });
  ok('W3 doPost（旧経路）も入口で断る', r5.code === 'NOT_FRIEND' && !called.includes('verifyMembership'));
}
{
  const { w, called } = wired({ props: { LB_FRIEND_GATE: 'on' }, code: 200 });
  w.ctx._lbDispatch({}, 'line_makeReservationLine', UID, {});
  ok('W1-4 友だちなら今どおり予約の関数を呼ぶ', called.includes('makeReservationLine'));
}
{
  const { w, called } = wired({});
  w.ctx._lbDispatch({}, 'line_makeReservationLine', UID, {});
  ok('W1-5 スイッチ off なら今どおり（問い合わせない）', called.includes('makeReservationLine') && w.fetched.length === 0);
}
ok('W4 LB_WP_CODES に NOT_FRIEND', /var LB_WP_CODES = \{[^}]*\bNOT_FRIEND: 1/.test(LB));

console.log(`gas-friend-gate: ${pass} 通過 / ${fail} 失敗`);
if (fail) process.exit(1);
