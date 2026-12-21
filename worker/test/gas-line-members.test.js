// 設計72 段C の GAS 側（edge=members・統合の関数で付け替えを積む・I-LW12・I-LW14）・2026-12-01
//   実行: node worker/test/gas-line-members.test.js
//   gas/*.js の元の関数を vm で動かし、外の世界（シート・プロパティ・UrlFetch・ロック）だけ身代わりにする
//   G1 handleLineWebhook：edge=members の要求では meal-ai（体重）を呼ばない・follow／vac は今どおり・印が無ければ今どおり
//   G2 mergeMemberLink：シートを書き換える前に積む・積めなければ何も書き換えない・シートの LINE ID を渡す
//   G3 mergeMembers：支払いの保留より前に積む・積めなければ何も書き換えない・支払いの保留が失敗したら取り消す
//   G4 _edgeBodyReassign：答えのある拒否は送り直さない・通信の失敗は2回まで
//   ★氏名・LINE ID・会員番号は架空の値だけ
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LBK = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const MM = readFileSync(join(ROOT, 'gas/MemberMerge.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }
const pluck = (src, name) => { const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('見つからない ' + name); return m[0]; };
const MAP_COL_DEF = LBK.match(/var MAP_COL = \{[\s\S]*?\n\};/)[0];

// ---------------- G1 handleLineWebhook
function hook(param) {
  const calls = [];
  const ctx = { JSON, String, Logger: { log() {} },
    _lbProp: (k) => (k === 'LINE_WEBHOOK_TOKEN' ? 'WH' : ''), _lbJson: (o) => o,
    _lbUpsertFollower: () => calls.push('follow'), _maHandleMessage: () => calls.push('meal_msg'), _maHandlePostback: () => calls.push('meal_pb'),
    _lbVacIsPostbackSafe: (ev) => String(ev.postback.data).indexOf('vac=') === 0, _lbVacPostback: () => calls.push('vac') };
  vm.createContext(ctx);
  vm.runInContext(pluck(LBK, 'handleLineWebhook'), ctx);
  const events = [{ type: 'follow', source: { userId: 'U1' } }, { type: 'message', source: { userId: 'U2' }, message: { type: 'text', text: '68.5' } },
    { type: 'postback', source: { userId: 'U2' }, postback: { data: 'ma=w&v=68' } }, { type: 'postback', source: { userId: 'U3' }, postback: { data: 'vac=off' } }];
  const r = ctx.handleLineWebhook({ parameter: { whToken: 'WH', ...param }, postData: { contents: JSON.stringify({ events }) } });
  return { r, calls };
}
{
  const a = hook({ edge: 'members' });
  ok('G1-1 ★edge=members の要求では meal-ai（体重の message・postback）を呼ばない・follow と vac は今どおり', a.r.success === true && JSON.stringify(a.calls) === '["follow","vac"]', JSON.stringify(a.calls));
  const b = hook({});
  ok('G1-2 印が無ければ今どおり meal-ai を呼ぶ（段A・URL を GAS へ戻した直結）', JSON.stringify(b.calls) === '["follow","meal_msg","meal_pb","vac"]', JSON.stringify(b.calls));
  const c = hook({ edge: 'Members' });
  ok('G1-3 印は厳密に members だけ', c.calls.includes('meal_msg'));
}

// ---------------- 共通の身代わり（シート・ロック・Worker）
function sheetOf(rows, log) {
  return {
    getLastRow: () => rows.length + 1, getLastColumn: () => rows[0] ? rows[0].length : 16,
    getRange: (r, c, n, w) => ({
      getValues: () => rows.slice(r - 2, r - 2 + (n || 1)).map((x) => x.slice(c - 1, c - 1 + (w || 1))),
      setValue: (v) => { log.push('write'); rows[r - 2][c - 1] = v; },
    }),
  };
}
const mapRow = (lid, cid, name, auth) => { const r = new Array(16).fill(''); r[0] = lid; r[1] = cid; r[2] = name; r[7] = auth; return r; };
function worldMerge(reassignAns, opt = {}) {
  const log = [], sent = [];
  const MAP = [mapRow('', 'CK01', 'テスト 太郎', 'verified'), mapRow('U_FAKE_D02', 'CD02', 'テスト 太郎', 'verified')];
  const RESV = [['', '', 'CD02', 'U_FAKE_D02', '', '', 'confirmed', '', '', '', '', '']];
  const ctx = {
    JSON, String, Number, Math, Date, Logger: { log() {} },
    LINE_BOOKING: { MAP_SHEET: 'map', RESV_SHEET: 'resv' },
    _lbSheet: (n) => (n === 'map' ? sheetOf(MAP, log) : sheetOf(RESV, log)),
    _lbTakeWriteLock: () => ({ got: true, owned: false, lock: { releaseLock() {} } }), _lbResvRefuseUnlessLedger: () => null,   // 設計105 R の断り（ledger で通す。断りそのものは gas-resv-s3-base が見る）
    _lbWlFlush: () => {}, _lbSetIfBlank: () => {},
    _lbNormName: (s) => String(s).replace(/\s/g, ''),
    _edgeBodyReassign: (o) => { sent.push(o); log.push(o.cancel ? 'cancel' : 'reassign'); return typeof reassignAns === 'function' ? reassignAns(o) : reassignAns; },
    _edgePushCustomersNow: () => { log.push('push'); return { ok: true }; },
    _mmPayReqId: () => 'mg-x', _mmPayMerge: (b) => { log.push('pay_' + b.stage); return b.stage === 'prepare' && opt.payFail ? { ok: false, why: 'X' } : { ok: true }; },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { flush() {} }, CacheService: { getScriptCache: () => ({ remove() {} }) },
    Utilities: { formatDate: () => '2026/12/01' }, SETTINGS: { TIMEZONE: 'Asia/Tokyo' },
  };
  vm.createContext(ctx);
  ctx._lbResvGate = () => ({ mode: 'ledger' });   // 設計105 S3：ledger の経路
  vm.runInContext(MAP_COL_DEF + '\n' + pluck(LBK, 'mergeMemberLink') + '\n' + pluck(MM, 'mergeMembers'), ctx);
  return { ctx, log, sent, MAP, RESV };
}

// ---------------- G2 mergeMemberLink
{
  const w = worldMerge({ ok: true, queued: true });
  const r = w.ctx.mergeMemberLink('CK01', 'CD02');
  ok('G2-1 ★シートを書き換える前に積む（drop→keep・シートの drop の LINE ID を渡す）', r.ok === true && w.log[0] === 'reassign' && w.log.indexOf('write') > 0
     && JSON.stringify(w.sent[0]) === JSON.stringify({ kind: 'link', from: 'CD02', to: 'CK01', lineUserId: 'U_FAKE_D02' }), JSON.stringify([w.log, w.sent]));
  ok('G2-2 書き換えた後に名簿の写しを今すぐ送る', w.log[w.log.length - 1] === 'push' && r.bodyReassign === 'queued' && r.customersPushed === true);
  ok('G2-3 予約の行き先と体の記録の行き先が同じ（CK01）', w.RESV[0][2] === 'CK01' && w.sent[0].to === 'CK01');
}
for (const code of ['D1_LAG', 'CONFLICT', 'FETCH_FAILED']) {
  const w = worldMerge({ ok: false, code });
  const r = w.ctx.mergeMemberLink('CK01', 'CD02');
  ok(`G2-4 ★積めなければ（${code}）何も書き換えずに止める`, r.ok === false && r.code === 'REASSIGN_' + code && !w.log.includes('write') && w.MAP[1][0] === 'U_FAKE_D02' && w.RESV[0][2] === 'CD02', JSON.stringify([r, w.log]));
}

// ---------------- G3 mergeMembers
{
  const w = worldMerge({ ok: true, queued: true });
  w.ctx.mergeMembers('CK01', 'CD02', true);
  const iR = w.log.indexOf('reassign'), iP = w.log.indexOf('pay_prepare'), iW = w.log.indexOf('write');
  ok('G3-1 ★支払いの保留より前に積む → 支払いの保留 → 書き換え', iR === 0 && iR < iP && iP < iW && JSON.stringify(w.sent[0]) === JSON.stringify({ kind: 'members', from: 'CD02', to: 'CK01', lineUserId: 'U_FAKE_D02' }), JSON.stringify(w.log));
  ok('G3-2 drop を統合済みにする（移す見張りの証拠）', w.MAP[1][6] === '統合済み');
}
{
  const w = worldMerge({ ok: false, code: 'D1_LAG' });
  w.ctx.mergeMembers('CK01', 'CD02', true);
  ok('G3-3 ★積めなければ支払いの保留も書き換えもしない', JSON.stringify(w.log) === '["reassign"]' && w.MAP[1][6] === '' && w.RESV[0][2] === 'CD02', JSON.stringify(w.log));
}
{
  const w = worldMerge({ ok: true, queued: true }, { payFail: true });
  w.ctx.mergeMembers('CK01', 'CD02', true);
  ok('G3-4 ★支払いの保留が失敗したら積んだ付け替えを取り消し、書き換えない', JSON.stringify(w.log) === '["reassign","pay_prepare","cancel"]' && JSON.stringify(w.sent[1]) === JSON.stringify({ cancel: true, from: 'CD02', to: 'CK01' }), JSON.stringify(w.log));
}
{
  const w = worldMerge({ ok: true, queued: true });
  w.ctx.mergeMembers('CK01', 'CD02', false);
  ok('G3-5 下見（apply なし）では積まない', w.log.length === 0);
}

// ---------------- G4 _edgeBodyReassign
function worldPost(responses) {
  const sent = [];
  const props = { EDGE_PUSH_ON: '1', EDGE_URL: 'https://edge.example/', EDGE_SECRET: 'S-FAKE' };
  let k = 0;
  const ctx = { JSON, String, Number,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (x) => props[x] || null }) },
    UrlFetchApp: { fetch: (url, o) => { sent.push({ url, o }); const r = responses[Math.min(k++, responses.length - 1)]; if (r === 'throw') throw new Error('x');
      return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.body) }; } } };
  vm.createContext(ctx);
  vm.runInContext(pluck(PE, '_edgeProp') + '\n' + pluck(PE, '_edgeEnabled') + '\n' + pluck(PE, '_edgeBodyReassign'), ctx);
  return { ctx, sent };
}
{
  const a = worldPost([{ code: 200, body: { ok: false, code: 'D1_LAG' } }]);
  const r = a.ctx._edgeBodyReassign({ kind: 'link', from: 'A', to: 'B', lineUserId: '' });
  ok('G4-1 答えのある拒否は送り直さない', r.ok === false && r.code === 'D1_LAG' && a.sent.length === 1 && a.sent[0].url === 'https://edge.example/body/reassign' && a.sent[0].o.headers['X-Ingest-Secret'] === 'S-FAKE');
  const b = worldPost(['throw', { code: 200, body: { ok: true, queued: true } }]);
  const r2 = b.ctx._edgeBodyReassign({ kind: 'link', from: 'A', to: 'B', lineUserId: '' });
  ok('G4-2 通信の失敗は2回まで試す', r2.ok === true && b.sent.length === 2);
  const off = worldPost([{ code: 200, body: { ok: true } }]);
  off.ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (x) => (x === 'EDGE_PUSH_ON' ? '0' : 'v') }) };
  const ro = off.ctx._edgeBodyReassign({ kind: 'link', from: 'A', to: 'B', lineUserId: '' });
  ok('G4-4 ★写しが止まっている（EDGE_PUSH_ON が 1 でない）なら積めない＝統合を止める（黙って通さない）', ro.ok === false && ro.code === 'EDGE_OFF' && off.sent.length === 0);
  const c = worldPost(['throw', 'throw', 'throw']);
  ok('G4-3 2回とも失敗なら FETCH_FAILED（統合を止める）', c.ctx._edgeBodyReassign({}).code === 'FETCH_FAILED' && c.sent.length === 2);
}

console.log(`\n${fail ? '❌' : '✅'} 段C GAS 側（edge=members・統合の付け替え） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
