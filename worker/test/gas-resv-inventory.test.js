// 設計105 S3 T1：予約の枠・台帳・振替権・キャンセルの記録を書く GAS の関数の棚卸し（I-BK15）
//   GAS の全関数を走査し、①台帳（RESV_SHEET）への書き込み ②カレンダーの予定の書き込み
//   ③振替権・キャンセルの記録のシートへの書き込み のどれかがある関数の集合が、
//   設計105 §3 の表（下の TABLE）と**同じ**であることを確かめる。
//   ★表に無い関数が書き始めたら落ちる＝新しい書き手が S3 の振り分け（W／R／—）を通らずに増えない。
//   ★W の関数が Worker の確定を先に呼ぶこと・R の関数が頭で断ることは、実装が入った経路から
//     WIRED に足して確かめる（S3 の切り替えの前に、W・R の全部が WIRED に入っていること＝切り替えのコマンドの前提）。
//   実行: node worker/test/gas-resv-inventory.test.js
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GAS = process.env.GAS_DIR || join(HERE, '../../gas');   // GAS_DIR＝他の枝の gas/ を当てて確かめるとき
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

// W＝Worker の確定を先に呼ぶ／R＝D1 が正本の間は断る／H＝W の関数からだけ呼ばれる部品／—＝枠・予約を変えない
export const TABLE = {
  // 3-1 画面の入口
  _lbReserveCoreImpl: 'W', cancelReservationLine: 'W', changeReservationLine: 'W', undoSameDayCancel: 'W',
  _lbReassignCore: 'W', makeAdminBooking: 'W', makeBlock: 'W', deleteAdminSlot: 'W',
  // 3-2 トリガー・日次
  syncExistingReservations: 'W',
  // 3-3 体験
  trialInviteCreate: 'W', trialInviteConfirm: '—', _lbTrialRepairOne: 'W', trialResultSave: 'W', makeReservation: 'W',
  // 3-4 保守
  mergeMembers: 'W', linkUnlinkedReservation: 'W',
  mergeMemberLink: 'R', runMergeDuplicates: 'R', runDedupeReservations: 'R', runSetCustomerTrainer: 'R',
  repairReservationLineIds: 'R', backfillCalendarEventIds: 'R', backfillSessionIds: 'R',
  convertRecurringBookingsToSingles: 'R', deleteFutureRecurringOccurrences: 'R',
  renameSurnameTitlesToFullName: 'R', fixDoubleSamaTitles: 'R', seedShadowTest: 'R', migrateParkfitReservations: 'R',
  //   設計82 §14（枝 claude/reassign-hardening・2026-12-17）：日次で元の担当の予定を消し B1 の説明欄を直す。断るのは呼び手 lbReassignDailyCheck の頭
  _lbRaFixOne: 'R',
  //   設計82 改訂2（2026-12-20）：未登録客の枠の担当替え。admin_hold には D1 の op が無い＝D1 の間は頭で断る（R）
  _lbReassignHoldCore: 'R',
  //   設計119（2026-12-24）：招待の体験の日時を変える（2つの予定を setTime）。設計105 改訂6：D1 の間は Worker の trial_move を先に通す（W）
  trialInviteMove: 'W', _lbTrialMoveBack: 'H',
  //   設計82 関門②（2026-12-21）：題を元へ戻す部品（_lbReassignCore〔W〕・_lbReassignHoldCore〔R〕のロックの中からだけ呼ぶ）
  _lbRaRestoreTitle: 'H',
  //   設計115（2026-12-22）：開始後のオーナーの無料取消で B1 の1件・トレーナーの予定を消して読み直す部品（cancelReservationLine〔W〕の ledger の経路からだけ呼ぶ。d1 は _lbS3CancelEvents）
  _lbOcaDeleteEvents: 'H',
  // 部品（W の関数からだけ呼ばれる）
  recordReservationLine: 'H', _lbGrantTransferCredit: 'H', _lbUseTransferCredit: 'H', _lbRevertTransferCredit: 'H',
  _lbDeleteReservationEvents: 'H', _lbConsumeReservationEvents: 'H', _lbSdcDeleteConsumedEvent: 'H', _lbTrialDeletePair: 'H',
  //   設計105 S3 の W の部品（gas/LineBooking.js の節 ▼設計105 S3 の W。同期の経路と拾い役が同じ部品を呼ぶ）
  _lbS3EnsureEvent: 'H', _lbS3DeleteMine: 'H', _lbS3ReserveApply: 'H', _lbS3CancelEvents: 'H', _lbS3CancelLegacy: 'H', _lbS3UndoSdc: 'H', _lbS3Reassign: 'H', _lbS3Link: 'H', _lbS3MoveCredits: 'H',
  _lbS3RetagOne: 'H',   // 設計105 改訂5 V-4 ③：閉じた仮押さえの予定の印の付け替え（_lbS3CalSessions・_lbS3Link の中）
  _lbS3ManyApply: 'H',   // 設計105 改訂3：reserve_many の当てる（_lbBatchReserve・autoBookRecurringPatterns が芯の判定の後に呼ぶ）
  //   設計105 改訂4：拾い役（_lbS3Pickup・d1 のときだけ・書き込みのロックの中）が D1 の行に外を合わせる部品
  _lbS3LedgerConverge: 'H', _lbS3CalConverge: 'H', _lbS3PickReassignB1: 'H', _lbS3PickReassignOld: 'H', _lbS3CreditConverge: 'H',
  // 3-5 対象外
  closeAllocationMonth: '—', setupLineBookingSheets: '—', _lbEnsureResvSchema: '—', lbResvTagBackfill: '—',
  setupMetricsProtection: '—', doGet: '—', dailyHealthCheck: '—', _lbSelfHealRun: '—', setupCancelNotesSheet: '—',
  _lbTcreditSheet: '—',
};
// 他の枝で足されて、この枝の gas/ にはまだ無い書き手（main に入ったら消す）。表には先に載せておく
const FUTURE = new Set([]);   // _lbRaFixOne は claude/reassign-hardening で入った（2026-12-17）
// 実装が入って「確定を先に呼ぶ／頭で断る」を確かめられるようになった関数（S3 の実装の PR ごとに足す）
const WIRED = new Set([
  // W（設計105 §4-1。gas-resv-s3-*.test.js が入口から通す）
  '_lbReserveCoreImpl', 'cancelReservationLine', 'changeReservationLine', 'undoSameDayCancel', '_lbReassignCore', 'makeAdminBooking', 'makeBlock', 'deleteAdminSlot',
  'trialInviteCreate', '_lbTrialRepairOne', 'trialResultSave', 'makeReservation', 'syncExistingReservations', 'linkUnlinkedReservation', 'mergeMembers',
  // R（2026-12-17・gas/LineBooking.js の _lbResvRefuseUnlessLedger を頭で。ロックを取る関数はロックの後の try の中）
  'mergeMemberLink', 'runMergeDuplicates', 'runDedupeReservations', 'runSetCustomerTrainer', 'repairReservationLineIds',
  'backfillCalendarEventIds', 'backfillSessionIds', 'convertRecurringBookingsToSingles', 'deleteFutureRecurringOccurrences',
  'renameSurnameTitlesToFullName', 'fixDoubleSamaTitles', 'seedShadowTest', 'migrateParkfitReservations',
  //   設計82 §14（main の S3 の上に載せ直し・2026-12-21）：日次の直し直しの1件。D1 の間は retry（記録を残して次の日）
  '_lbRaFixOne', '_lbReassignHoldCore',
  //   設計119（2026-12-24）：招待の日時を変える（設計105 改訂6 で W：ロックの後にモードを読み trial_move を先に）
  'trialInviteMove',
]);

const PATS = {
  resvSheet: /RESV_SHEET/,
  sheetWrite: /\.(setValue|setValues|appendRow|deleteRow|deleteRows|insertRow|setNote|clearContent)\s*\(/,
  calWrite: /\.(createEvent|createAllDayEvent|deleteEvent|setTime|setTitle|setDescription|setTag|deleteTag|setColor)\s*\(/,
  record: /recordReservationLine\s*\(/,
  side: /LB_TCREDIT_SHEET|_lbTcreditSheet\s*\(|_lbSdcCreditRows|CANCEL_NOTES|cancel_notes|_lbCxlNote/,
};
export function scanWriters(dir) {
  const out = new Map();   // name -> file
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const lines = readFileSync(join(dir, f), 'utf8').split('\n');
    let cur = null, hits = {};
    const flush = () => {
      if (!cur) return;
      if (hits.calWrite || (hits.resvSheet && hits.sheetWrite) || hits.record || (hits.side && hits.sheetWrite)) out.set(cur, f);
    };
    for (const l of lines) {
      const m = l.match(/^function\s+([\w$]+)\s*\(/);
      if (m) { flush(); cur = m[1]; hits = {}; }
      if (!cur || /^\s*\/\//.test(l)) continue;
      const code = l.replace(/\/\/.*$/, '');
      for (const [k, p] of Object.entries(PATS)) if (p.test(code)) hits[k] = true;
    }
    flush();
  }
  return out;
}

const found = scanWriters(GAS);
const names = [...found.keys()];
const notInTable = names.filter((n) => !(n in TABLE) && n !== 'recordReservationLine');
ok('T1-1 ★書く関数は全部 §3 の表にある（表に無い新しい書き手が増えていない）', notInTable.length === 0,
   '表に無い: ' + notInTable.map((n) => n + '@' + found.get(n)).join(', '));
const gone = Object.keys(TABLE).filter((n) => !found.has(n) && !FUTURE.has(n));
ok('T1-2 表の関数は今も書いている（消えた・名前が変わった関数を表に残さない）', gone.length === 0, '書いていない: ' + gone.join(', '));
const stale = [...FUTURE].filter((n) => found.has(n));
ok('T1-2b ★FUTURE の関数が gas/ に入ったら FUTURE から消す（消し忘れで欠落を見逃さない）', stale.length === 0, 'FUTURE に残っている: ' + stale.join(', '));
ok('T1-3 振り分けは W・R・H・— のどれか', Object.values(TABLE).every((v) => ['W', 'R', 'H', '—'].includes(v)));
ok('T1-4 振り分けの数（設計105 §3：W は15＋改訂6 の trialInviteMove＝16・R は14＋設計82 改訂2 の _lbReassignHoldCore＝15）', Object.values(TABLE).filter((v) => v === 'W').length === 16
   && Object.values(TABLE).filter((v) => v === 'R').length === 15, JSON.stringify(Object.values(TABLE).reduce((a, v) => (a[v] = (a[v] || 0) + 1, a), {})));
//   WIRED に入った関数だけ、確定を先に呼ぶ（W）／頭で断る（R）を形で確かめる
const SRC = readdirSync(GAS).filter((x) => x.endsWith('.js')).map((f) => readFileSync(join(GAS, f), 'utf8')).join('\n');
for (const n of WIRED) {
  const i = SRC.search(new RegExp('^function ' + n + '\\s*\\(', 'm'));
  const body = SRC.slice(i, SRC.indexOf('\nfunction ', i + 10));
  //   W：ロックの後にモードを読み（_lbResvGate）、確定を呼ぶ（直接か、本文が _lbResvConfirm を呼ぶ _lbS3… を通して）
  if (TABLE[n] === 'W') {
    //   部品（_lbS3…・表の H）を2段までたどる（例：_lbTrialRepairOne → _lbTrialDeletePair（H）→ _lbS3ReleaseConfirm → _lbResvConfirm）
    const bodyOf = (h) => { const k = SRC.search(new RegExp('^function ' + h + '\\s*\\(', 'm')); return k < 0 ? '' : SRC.slice(k, SRC.indexOf('\nfunction ', k + 10)); };
    const callees = (src) => [...new Set([...src.matchAll(/(_lb\w+)\s*\(/g)].map((m) => m[1]))].filter((h) => /^_lbS3/.test(h) || TABLE[h] === 'H');
    const confirms = (h, depth) => { const b = bodyOf(h); return /_lbResvConfirm\s*\(/.test(b) || (depth > 0 && callees(b).some((x) => x !== h && confirms(x, depth - 1))); };
    const viaHelper = callees(body).some((h) => confirms(h, 1));
    //   変更は予約の芯（_lbReserveCore・配線済み）に旧の行（s3Change）を渡して op change で確定する
    const viaCore = /_lbReserveCore\s*\(/.test(body) && /s3Change:/.test(body) && WIRED.has('_lbReserveCoreImpl');
    ok(`T1-5 ${n} はモードを読み、書く前に確定を呼ぶ`, /_lbResvGate\(\)/.test(body) && (/_lbResvConfirm\s*\(/.test(body) || viaHelper || viaCore));
  }
  if (TABLE[n] === 'R') ok(`T1-6 ${n} は頭で断る（断りを返す）`, /var (\w+) = _lbResvRefuseUnlessLedger\(\); if \(\1\) \{[^}]*return \1; \}/.test(body.slice(0, 900)));
}

//   ★d1 にしてよい印（LB_RESV_D1_READY）は、W・R の全部が配線済みのときだけ真（関門② 重）
{
  const ready = /^var LB_RESV_D1_READY = true;/m.test(SRC);
  const need = Object.keys(TABLE).filter((n) => (TABLE[n] === 'W' || TABLE[n] === 'R') && !FUTURE.has(n));
  const missing = need.filter((n) => !WIRED.has(n));
  ok('T1-7 ★LB_RESV_D1_READY を真にするのは W・R の全部が配線済みのときだけ', /^var LB_RESV_D1_READY = (true|false);/m.test(SRC) && (!ready || missing.length === 0),
     '未配線: ' + missing.join(', '));
}
// T1-8 画面の入口（_lbDispatch の case）から op_id を渡す（§4-5・同じ op の送り直しで二重にしない）。壊し：どれか1つから opId を外すと落ちる
{
  const disp = SRC.slice(SRC.indexOf('function _lbDispatch('), SRC.indexOf('function _lbRequireAdmin('));
  const ACT = ['line_makeReservationLine', 'line_makeBatchReservation', 'line_makeBatchReservationProxy', 'line_makeTransferReservation', 'line_cancelReservation',
    'line_undoSameDayCancel', 'line_changeReservation', 'line_ownerFreeCancel', 'line_ownerFreeChange', 'line_reassignTrainer', 'line_makeReservationLineProxy',
    'line_makeAdminBooking', 'line_makeBlock', 'line_deleteAdminSlot', 'line_trialInviteCreate', 'line_ownerFreeCancelAfter'];
  const miss = ACT.filter((a) => {
    const i = disp.indexOf("case '" + a + "'");
    if (i < 0) return true;
    const j = disp.indexOf('\n    case ', i + 10);
    return !/opId: _lbScreenOpId\(params\.opId\)/.test(disp.slice(i, j < 0 ? undefined : j));
  });
  ok('T1-8 ★画面の入口の16の case が opId を渡す', miss.length === 0, '渡していない: ' + miss.join(', '));
}
// T1-10 旧い公開の入口（doPost・liffApi）も body.opId を _lbScreenOpId に通してから書く関数へ渡す
{
  const fnOf = (n) => { const i = SRC.indexOf('function ' + n + '('); return i < 0 ? '' : SRC.slice(i, SRC.indexOf('\n}', i)); };
  ok('T1-10 ★doPost・liffApi は body を読んだ直後に opId を正規化', ['doPost', 'liffApi'].every((n) => /JSON\.parse\([^\n]*\);\n\s*body\.opId = _lbScreenOpId\(body\.opId\);/.test(fnOf(n))));
}
// T1-11 LP の体験予約（コード.js makeReservation）も画面の opId を _lbScreenOpId に通す。生の params.opId を書く関数へ渡す所が gas/ に無い
{
  //   画面の値（doGet の params）を直に読むのは コード.js だけ。LineBooking.js の body.opId は _lbDispatch・doPost・liffApi が正規化した後の値（T1-8・T1-10）
  const CODE_JS = readFileSync(join(GAS, 'コード.js'), 'utf8');
  ok('T1-11 ★コード.js は生の params.opId を書く関数へ渡さない（_lbScreenOpId を通す）', /opId: _lbScreenOpId\(params\.opId\) \}\);/.test(CODE_JS)
     && !/params\.opId/.test(CODE_JS.replace(/_lbScreenOpId\(params\.opId\)/g, '')));
}
// T1-9 画面の op_id は UUID v4 だけ（短い・決まった値で他人の op を先取りして OP_REUSED にする妨害を防ぐ）
{
  const m = SRC.match(/function _lbScreenOpId\(v\) \{[\s\S]*?\n\}/);
  const f = m ? new Function(m[0] + '; return _lbScreenOpId;')() : null;
  ok('T1-9 ★UUID v4 は通す・短い値・決まった値・形の違う値は通さない', !!f && f('0f8fad5b-d9cb-469f-a165-70867728950e') === '0f8fad5b-d9cb-469f-a165-70867728950e'
     && f('aaaaaaaa') === undefined && f('Gtest-r1-0000000001') === undefined && f('0f8fad5b-d9cb-169f-a165-70867728950e') === undefined && f(null) === undefined && f('0f8fad5b-d9cb-469f-a165-70867728950e#2') === undefined);
}
console.log('');
console.log(`${fail ? '❌' : '✅'} 設計105 書き手の棚卸し 検証: ${pass} passed / ${fail} failed（確定の配線済み ${WIRED.size}／${Object.values(TABLE).filter((v) => v === 'W' || v === 'R').length}）`);
process.exit(fail ? 1 : 0);
