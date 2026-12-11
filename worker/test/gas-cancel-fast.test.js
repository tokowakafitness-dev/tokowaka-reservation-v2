// 設計100 段B・段C：取消の付け足しを削る（LB_CXL_FAST）・その枠のトレーナー宛も後ろへ（LB_CXL_SLOT_DEFER）
//   実行: node worker/test/gas-cancel-fast.test.js
//
//   F1 LB_CXL_FAST オン：取消（_lbCxlAfter）で cancel_notes の掃除を呼ばない／オフで呼ぶ
//   F2 日次点検は スイッチに関係なく掃除を呼ぶ（試し実行・印を失ったときは呼ばない）・残りがあれば warn
//   F3 openById の使い回し：取消の要求でスイッチがオンのときだけ・ID が違えば開き直す・次の要求で空にする
//   S1 LB_CXL_SLOT_DEFER オン＋保留中：その枠のトレーナー宛は held（応答の前に _lbPush を呼ばない）
//   S2 オン＋保留できない：今どおり直接（時間予算で notify_retry に回さない）
//   S3 オフ：今どおり直接
//   S4 順序：取消の前の【新規予約】を捨てる処理（flush）が slot より先・relayed/notified は held を「送った」と数える
//   ★値は架空
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAS = process.env.GAS_DIR || join(ROOT, 'gas');
const LB = readFileSync(join(GAS, 'LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }

function world(opt = {}) {
  const st = { props: Object.assign({}, opt.props || {}), calls: [], opened: 0 };
  const out = {
    String, Number, JSON, Math, Object, Array, RegExp, Error, isFinite, Date, console,
    Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in st.props ? st.props[k] : null), setProperty: (k, v) => { st.props[k] = String(v); } }) },
    SpreadsheetApp: { openById: (id) => { st.opened++; return { id, n: st.opened }; } },
    SETTINGS: { SPREADSHEET_ID: 'SS_MAIN' },
    _lbProp: (k) => (k in st.props ? st.props[k] : ''),
    _lbNotifyDeferFlushRes: () => { st.calls.push('flush'); },
    getTrainerLineId: () => 'Utrainer0000',
    _lbPush: (to, text, purpose) => { st.calls.push('push:' + purpose); return true; },
    _lbNqDefer: (to, text, purpose) => { st.calls.push('nqdefer:' + purpose); return true; },
    _lbCustTrainerId: () => '',
    _lbMemberLang: () => 'ja', _lbTrainerNameLang: () => 'トレーナー', _lbSt: () => 'x', _lbFmtResvLabel: () => '12/20 10:00',
    _lbCnMark: () => { st.calls.push('mark'); return 0; },
    _lbCnReady: () => ({ ok: true, sheet: {} }),
    _lbCnMaintain: () => { st.calls.push('maintain'); return { note: 0, ids: 0 }; },
    _lbLogOutcome: () => {},
  };
  const ctx = new Proxy(out, {
    has: () => true,
    get: (t, k) => { if (k in t) return t[k]; if (typeof k === 'symbol' || k in globalThis) return globalThis[k]; const f = function () { return undefined; }; t[k] = f; return f; },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  vm.createContext(ctx);
  const src = 'var _LB_NOTIFY_HOLD = null;\n' + pluckVar(LB, 'LB_CXL_KEYS') + pluckVar(LB, 'LB_CXL_BUDGET') + pluckVar(LB, '_LB_SS_MEMO') + pluckVar(LB, 'LB_SS_MEMO_OPS')
    + ['_lbCxlAfter', '_lbCxlFastOn', '_lbCxlSlotDeferOn', '_lbNotifyHolding', '_lbPushOrHold', '_lbSs'].map((n) => pluckFn(LB, n)).join('\n');
  vm.runInContext(src, ctx);
  if (opt.holding) vm.runInContext('_LB_NOTIFY_HOLD = [];', ctx);
  const d = { resId: 'R1', customerId: 'C1', customerLineId: 'Ucust0000', customerName: 'テスト 太郎', slotTrainerId: 'T1', trainer: { id: 'T1', name: 'トレーナー' },
    start: new Date(Date.now() + 86400000 * 3), rawStart: '2026/12/20 10:00', free: true, ownerApplied: false, actor: 'customer', key: '', note: '', saved: true, dropped: '', keyDropped: false, cnOk: true, cnWhy: '' };
  const run = () => ctx._lbCxlAfter(d, Date.now());
  const held = () => vm.runInContext('JSON.stringify((_LB_NOTIFY_HOLD || []).map(function (h) { return h.p; }))', ctx);
  return { ctx, st, run, held };
}

console.log('=== F1 掃除 ===');
{
  const on = world({ props: { LB_CXL_FAST: '1' } }); on.run();
  ok('F1-1 オン：要求の中で掃除しない', !on.st.calls.includes('maintain'), on.st.calls.join(','));
  const off = world(); off.run();
  ok('F1-2 オフ：今どおり掃除する', off.st.calls.includes('maintain'), off.st.calls.join(','));
  ok('F1-3 オンでも notified の印は今どおり', on.st.calls.includes('mark'), on.st.calls.join(','));
}

console.log('=== F2 日次点検の掃除（配線の確かめ） ===');
{
  const hc = LB.slice(LB.indexOf('\nfunction dailyHealthCheck('));
  const body = hc.slice(0, hc.indexOf('\n}\n'));
  const seg = body.slice(body.indexOf("_step('キャンセル理由')"), body.indexOf("_done('キャンセル理由')"));
  ok('F2-1 日次点検の「キャンセル理由」の段で _lbCnMaintain を呼ぶ', /_lbCnMaintain\(cnr\.sheet/.test(seg), seg.slice(0, 200));
  ok('F2-2 試し実行と印を失ったときは呼ばない（!dryRun && _hcAlive()）', /if \(!dryRun && _hcAlive\(\)\)[\s\S]*_lbCnMaintain/.test(seg));
  ok('F2-3 スイッチを条件にしない（毎日する）', !/_lbCxlFastOn/.test(seg));
  ok('F2-4 5回目も上限まで触ったら warn（cancel_notes_purge_backlog）', /cni < 5/.test(seg) && /cancel_notes_purge_backlog/.test(seg));
}

console.log('=== F3 openById の使い回し ===');
{
  const w = world({ props: { LB_CXL_FAST: '1' } });
  w.ctx._lbSs(); w.ctx._lbSs();
  ok('F3-1 使い回しの印が無ければ毎回開く（今と同じ）', w.st.opened === 2, String(w.st.opened));
  vm.runInContext("_LB_SS_MEMO = { on: true, id: '', ss: null };", w.ctx);
  const a = w.ctx._lbSs(), b = w.ctx._lbSs();
  ok('F3-2 印があれば1回だけ開く', w.st.opened === 3 && a === b, String(w.st.opened));
  w.st.props.STAGING_SPREADSHEET_ID = 'SS_STG';
  const c = w.ctx._lbSs();
  ok('F3-3 ID が違えば開き直す', w.st.opened === 4 && c.id === 'SS_STG', JSON.stringify(c));
  //   入口：handleLineGet が要求ごとに空にし、取消でスイッチがオンのときだけ立てる
  const hl = pluckFn(LB, 'handleLineGet');
  ok('F3-4 入口で空にし、取消の操作でスイッチがオンのときだけ立てる', /_LB_SS_MEMO = null;/.test(hl) && /LB_SS_MEMO_OPS\[action\] && typeof _lbCxlFastOn === 'function' && _lbCxlFastOn\(\)\) _LB_SS_MEMO = \{ on: true/.test(hl));
  ok('F3-5 対象は取消とオーナーの無料取消だけ', /var LB_SS_MEMO_OPS = \{ line_cancelReservation: 1, line_ownerFreeCancel: 1 \};/.test(LB));
}

console.log('=== S1〜S4 その枠のトレーナー宛 ===');
{
  const s1 = world({ props: { LB_CXL_SLOT_DEFER: '1' }, holding: true });
  const r1 = s1.run();
  ok('S1-1 ★オン＋保留中：応答の前に _lbPush を呼ばない', !s1.st.calls.some((x) => /^push:/.test(x)), s1.st.calls.join(','));
  ok('S1-2 slot は held（待ちに入る文は cancel_trainer と cancel_customer）', r1.slot === 'held' && s1.held() === '["cancel_trainer","cancel_customer"]', JSON.stringify(r1) + s1.held());
  const s2 = world({ props: { LB_CXL_SLOT_DEFER: '1' } });
  const r2 = s2.run();
  ok('S2-1 オン＋保留できない：今どおり直接（notify_retry に回さない）', r2.slot === 'attempted' && s2.st.calls.includes('push:cancel_trainer') && !s2.st.calls.includes('nqdefer:cancel_trainer'), s2.st.calls.join(','));
  const s3 = world({ holding: true });
  const r3 = s3.run();
  ok('S3-1 オフ：保留中でも slot は直接（今と同じ）', r3.slot === 'attempted' && s3.st.calls.includes('push:cancel_trainer') && s3.held() === '["cancel_customer"]', s3.st.calls.join(',') + s3.held());
  ok('S4-1 flush が slot より先', s1.st.calls[0] === 'flush');
  const s4 = world({ props: { LB_CXL_SLOT_DEFER: '1' }, holding: true });
  const rr = s4.ctx._lbCxlAfter({ resId: 'R2', customerId: 'C1', customerLineId: 'Ucust0000', customerName: 'x', slotTrainerId: 'T1', trainer: { id: 'T1', name: 'x' },
    start: new Date(), rawStart: '', free: true, ownerApplied: false, actor: 'customer', key: '', note: 'ひとこと', saved: true, dropped: '', keyDropped: false, cnOk: true, cnWhy: '' }, Date.now());
  ok('S4-3 relayed は真（slot が held でも誰かに積んだ）', rr.relayed === true, JSON.stringify(rr));
}

console.log(`\n${fail ? '❌' : '✅'} 設計100 取消の付け足し 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
