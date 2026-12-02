// 日次点検の重い2段を軽くした（2026-11-29）ことを、時間ではなく**呼び出しの回数**で固定する。
//   実行: node worker/test/health-fast.test.js
//
// 実測（11/29 07:52・版 2026-11-28a の LB_HEALTH_STEP）：会員データ=1216 予約データ=125753 カレンダー=cut
//   ＝「会員データ」の段（refreshPaceBoard → _lbCollectPace）が 124.5 秒、「予約データ」の段（debugDataHealth）が 124.6 秒。
//   カレンダーの段は 4 分の打ち切りで**始まってもいない**（_step('カレンダー') が打ち切りを投げた）。
//   原因はどちらも同じ：全会員の _lbBuildHome を1人ずつ回し、1人ごとに顧客マスタ・棚卸し・予約台帳を丸ごと読み直す。
//     F1 会員データ … 走査を _edgeWithSheetCache＋_edgeWithResvCache で包む（残数の押し出しと同じ包み）＝シートは1枚1回
//     F2 予約データ … 点検は②（全会員の残数）の結果を使っていない＝点検からは飛ばす（手で回す診断は今のまま）
//     F3 カレンダー … 予定の題・開始を1件1回だけ取る
//   ★本物の gas/*.js から関数を取り出して動かす。値はすべて架空（個人情報を書かない）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { pluckFnFrom as pluckFn, pluckVarFrom as pluckVar } from './_gas-lock-src.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAS = process.env.GAS_DIR || join(ROOT, 'gas');
const LB = readFileSync(join(GAS, 'LineBooking.js'), 'utf8');
const PE = readFileSync(join(GAS, 'PushToEdge.js'), 'utf8');
const ALLOC = readFileSync(join(GAS, 'Allocate.js'), 'utf8');
const BR = createRequire(import.meta.url)(join(GAS, 'BookingRules.js'));

let pass = 0, fail = 0;
function ok(name, cond, why) {
  if (cond) { pass++; return; }
  fail++; console.log(`❌ ${name}`); if (why !== undefined) console.log(`   ${why}`);
}

const JST = 9 * 3600000, DAY = 86400000;
const pad = (n) => ('0' + n).slice(-2);
function fmt(d, tz, f) {
  const j = new Date(d.getTime() + JST);
  return f.replace('yyyy', j.getUTCFullYear()).replace('MM', pad(j.getUTCMonth() + 1)).replace('dd', pad(j.getUTCDate()))
    .replace('HH', pad(j.getUTCHours())).replace('mm', pad(j.getUTCMinutes()))
    .replace(/\bM\b/, j.getUTCMonth() + 1).replace(/\bd\b/, j.getUTCDate());
}

// ---------- 本番に近い件数の身代わり ----------
const N_MEMBERS = 70, N_RESV = 840;
function makeData() {
  const now = Date.now();
  const map = [['line', 'cid', 'name', 'phone', 'tr', 'type', 'stat', 'auth', 'linked', '', '', '', 'note']];
  for (let i = 0; i < N_MEMBERS; i++) {
    map.push(['U' + i, 'C' + (1000 + i), '会員' + i + ' 架空', '0900000' + pad(i % 100), 'T' + (i % 3), '', 'active', 'verified',
      new Date(now - 90 * DAY), '', '', '', '']);
  }
  const resv = [['date', 'name', 'cid', 'x', 'trid', 'trname', 'status', 'x', 'x', 'channel', 'x', 'sid', 'evid', 'x', 'att']];
  for (let i = 0; i < N_RESV; i++) {
    const m = i % N_MEMBERS;
    const d = new Date(now + (i % 60 - 30) * DAY + (i % 10) * 3600000);
    resv.push([d, '会員' + m + ' 架空', 'C' + (1000 + m), '', 'T' + (m % 3), '担当' + (m % 3), i % 7 === 0 ? 'cancelled' : 'confirmed',
      '', '', i % 50 === 0 ? 'transfer' : 'line', '', 'S' + i, 'EV' + i, '', 1]);
  }
  const mig = [['customer_id', 'cutover', 'carry', 'packs', '基準日', '承認者', '承認日']];
  for (let i = 0; i < 10; i++) mig.push(['C' + (1000 + i), '2026-09', 1, '{}', '', 'x', 'x']);
  const contract = [['お客様名', '種別', 'コース', '頻度', '開始日', '契約終了日', '電話', '残数方式', 'チケット枚数']];
  for (let i = 0; i < N_MEMBERS; i++) {
    const tk = i % 4 === 0;
    contract.push(['会員' + i + ' 架空', tk ? 'チケット' : '通常', '', tk ? '' : 4, new Date(now - 200 * DAY), tk ? new Date(now + 200 * DAY) : '',
      '0900000' + pad(i % 100), tk ? 'チケット' : '月額', tk ? 10 : '']);
  }
  return { map, resv, mig, contract };
}

function makeSheet(name, rows, counter) {
  const s = { data: rows };
  s.getName = () => name;
  s.getLastRow = () => s.data.length;
  s.getLastColumn = () => s.data.reduce((m, r) => Math.max(m, r.length), 0);
  s.getRange = (r, c, nr = 1, nc = 1) => ({
    getValues() {
      counter[name] = (counter[name] || 0) + 1;   // ★本物のシートへの読み込みを数える
      const out = [];
      for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) { const v = (s.data[r - 1 + i] || [])[c - 1 + j]; row.push(v === undefined ? '' : v); } out.push(row); }
      return out;
    },
    getValue() { return this.getValues()[0][0]; },
  });
  return s;
}

// カレンダーの身代わり：題・開始・説明の取り出しを1回ずつ数える
function makeEvent(title, startMs, desc, cnt) {
  return {
    _s: startMs,   // 本物の getEvents と同じく期間で絞るため（数えない）
    getTitle() { cnt.getTitle++; return title; },
    getStartTime() { cnt.getStartTime++; return new Date(startMs); },
    getEndTime() { cnt.getEndTime++; return new Date(startMs + 3600000); },
    getDescription() { cnt.getDescription++; return desc; },
  };
}

function makeCtx(opts = {}) {
  const data = makeData();
  const reads = {};
  const sheets = {
    customer_line_map: makeSheet('customer_line_map', data.map.slice(), reads),
    line_reservations: makeSheet('line_reservations', data.resv.slice(), reads),
    migration_balance: makeSheet('migration_balance', data.mig.slice(), reads),
    line_unlinked: makeSheet('line_unlinked', [['date', 'name', 'tr', 'x', 'x', 'x', 'note']], reads),
  };
  const contractSheet = makeSheet('contract', data.contract.slice(), reads);
  const cacheStore = {};
  const calls = { buildHome: 0 };
  const evCnt = { getTitle: 0, getStartTime: 0, getEndTime: 0, getDescription: 0, getEvents: 0, returned: 0 };
  const ctx = {
    String, Number, JSON, Object, Array, Math, Date, isFinite, isNaN, parseInt, parseFloat, RegExp, Error, Proxy,
    Logger: { log: () => {} },
    SETTINGS: { TIMEZONE: 'Asia/Tokyo' },
    Utilities: { formatDate: fmt },
    CacheService: { getScriptCache: () => ({
      get: (k) => (k in cacheStore ? cacheStore[k] : null),
      put: (k, v) => { cacheStore[k] = v; },
      remove: (k) => { delete cacheStore[k]; },
    }) },
    _lbProp: () => '',
    _lbStrictIdMode: () => false,
    _lbSheet: (n) => sheets[n] || null,
    _lbContractSheet: () => contractSheet,
    _lbClassifyBooking: BR._lbClassifyBooking,
    _lbNormTok: BR._lbNormTok,
  };
  vm.createContext(ctx);
  vm.runInContext(ALLOC, ctx);
  const LB_FNS = ['_lbCollectPace', '_lbBuildHome', '_lbContractRowsAll', '_lbPhoneByCustomerId', '_lbSplitRemaining', '_lbResvSessions',
    '_lbMemberOpening', '_lbMemberOpeningWithFloor', '_lbLinkedAtMonth', '_lbCountReservations', '_lbOverageOf', '_lbNormName', '_lbNormPhone',
    '_lbParseResvDate', '_lbContractCols', '_lbFmtDateOnly', '_lbMonthKeyCell', '_lbMapWidth', '_lbMonthlyPace', '_lbTicketPace',
    '_lbEndOfJstDayMs', '_lbNormLang', 'debugDataHealth', 'debugOrphanEvents', '_lbBookingHorizonEnd', '_lbFmtWhenJa'];
  let src = pluckVar(LB, 'LINE_BOOKING') + pluckVar(LB, 'MAP_COL') + pluckVar(LB, 'LB_OVERAGE_REASONS') + 'var _LB_DATA_HEALTH_TEXT = "";\nvar LB_MIGBAL_SHEET = "migration_balance";\n'
    + LB_FNS.map((n) => pluckFn(LB, n)).join('\n');
  if (opts.withCache !== false) src += pluckFn(PE, '_edgeWithSheetCache') + pluckFn(PE, '_edgeWithResvCache');
  vm.runInContext(src, ctx);
  // _lbBuildHome を呼んだ回数を数える（中身は本物のまま）
  const realBuild = ctx._lbBuildHome;
  ctx._lbBuildHome = function () { calls.buildHome++; return realBuild.apply(this, arguments); };
  // カレンダー：B1・1F・担当3名。予約窓のあいだに、予約・出勤・ブロック・[消化]・台帳に無い予定を混ぜる
  const now = Date.now();
  const cals = {};
  const mk = (id) => (cals[id] = []);
  mk('B1'); mk('1F'); mk('t0@x'); mk('t1@x'); mk('t2@x');
  const resvRows = data.resv.slice(1).filter((r) => r[6] === 'confirmed' && r[0].getTime() > now && r[0].getTime() < now + 30 * DAY);
  for (const r of resvRows) {
    cals.B1.push(makeEvent('通常_担当_' + r[1] + '様', r[0].getTime(), 'channel：line', evCnt));
    cals['t' + r[4].slice(1) + '@x'].push(makeEvent('✅ ' + r[1] + '様｜_line', r[0].getTime(), 'channel：line', evCnt));
  }
  for (let d = 0; d < 30; d++) {
    for (const t of ['t0@x', 't1@x', 't2@x']) cals[t].push(makeEvent('出勤', now + d * DAY + 3600000, '', evCnt));
    cals.B1.push(makeEvent('ブロック', now + d * DAY + 7200000, '', evCnt));
    cals['1F'].push(makeEvent('[消化] 会員0', now + d * DAY + 5400000, '', evCnt));
  }
  ctx.CALENDAR_IDS = { CAPACITY_B1: 'B1', CAPACITY_1F: '1F',
    TRAINERS: [{ id: 'T0', name: '担当0 x', email: 't0@x' }, { id: 'T1', name: '担当1 x', email: 't1@x' }, { id: 'T2', name: '担当2 x', email: 't2@x' }] };
  // 本物の Calendar と同じく [a, b) に重なる予定だけ返す（2026-12-02：受付期間の末日を越える予約がある日に誤報で落ちていた）
  ctx.CalendarApp = { getCalendarById: (id) => (cals[id] ? { getEvents: (a, b) => { evCnt.getEvents++; const r = cals[id].filter((e) => e._s < b.getTime() && e._s + 3600000 > a.getTime()); evCnt.returned += r.length; return r; } } : null) };
  const nEvents = Object.values(cals).reduce((s, a) => s + a.length, 0);
  return { ctx, reads, calls, evCnt, nEvents, sheets };
}

const total = (o) => Object.values(o).reduce((s, n) => s + n, 0);

console.log('=== F1 会員データ（_lbCollectPace）：シートは1枚1回 ===');
{
  const w = makeCtx();
  const r = w.ctx._lbCollectPace(true);
  ok('F1-1 会員は全員見ている（_lbBuildHome は会員数ぶん＝1人1回）', w.calls.buildHome === N_MEMBERS, String(w.calls.buildHome));
  ok('F1-2 ★予約台帳の読み込みは1回（包む前は会員数×2以上）', (w.reads.line_reservations || 0) === 1, JSON.stringify(w.reads));
  ok('F1-3 ★顧客マスタの読み込みは1回', (w.reads.customer_line_map || 0) === 1, JSON.stringify(w.reads));
  ok('F1-4 ★棚卸しの読み込みは1回', (w.reads.migration_balance || 0) <= 1, JSON.stringify(w.reads));
  ok('F1-5 シートの読み込みは会員数に比例しない（合計6回以下）', total(w.reads) <= 6, JSON.stringify(w.reads));
  //   包みの無い版（今までの読み方）と答えが同じ
  const w0 = makeCtx({ withCache: false });
  const r0 = w0.ctx._lbCollectPace(true);
  ok('F1-6 ★包んでも答えは同じ（monthly・ticket・broken・noContract・pendingPay）',
     JSON.stringify(r) === JSON.stringify(r0), JSON.stringify(r).slice(0, 200) + '\n   ' + JSON.stringify(r0).slice(0, 200));
  ok('F1-7 身代わりが本番に近い（残数を出せた会員が多数・壊れた会員0）', r.checked >= N_MEMBERS - 5 && r.broken.length === 0, JSON.stringify({ checked: r.checked, broken: r.broken.length, nc: r.noContract.length }));
  ok('F1-8 包みの無い版は会員数に比例して読む（この検査が数を見分けられる証拠）', total(w0.reads) >= N_MEMBERS * 3, JSON.stringify(w0.reads));
  ok('F1-9 走査の後は _lbSheet が元に戻っている', w.ctx._lbSheet('line_reservations') === w.sheets.line_reservations);
}

console.log('=== F2 予約データ（debugDataHealth）：点検からは②を飛ばす ===');
{
  const w = makeCtx();
  const dh = w.ctx.debugDataHealth({ skipMembers: true });
  ok('F2-1 ★点検の呼び方では _lbBuildHome を1回も呼ばない（前は会員数ぶん）', w.calls.buildHome === 0, String(w.calls.buildHome));
  ok('F2-2 ★シートの読み込みは台帳1回・未紐付け1回だけ', (w.reads.line_reservations || 0) === 1 && !w.reads.customer_line_map && !w.reads.contract, JSON.stringify(w.reads));
  ok('F2-3 印 membersSkipped が立つ', dh.membersSkipped === true);
  const w2 = makeCtx();
  const dh2 = w2.ctx.debugDataHealth();
  ok('F2-4 手で回す診断（引数なし）は今のまま全会員を見る', w2.calls.buildHome === N_MEMBERS && dh2.checked === N_MEMBERS && dh2.membersSkipped === false, String(w2.calls.buildHome));
  ok('F2-5 ★点検が使う値（dupEv・dupSlot・unlinked・future・transfer）は飛ばしても同じ',
     JSON.stringify([dh.dupEv, dh.dupSlot, dh.unlinked, dh.unlinkedList, dh.future, dh.transferAll, dh.transferThisMonth])
     === JSON.stringify([dh2.dupEv, dh2.dupSlot, dh2.unlinked, dh2.unlinkedList, dh2.future, dh2.transferAll, dh2.transferThisMonth]));
  ok('F2-6 身代わりの台帳に検出の材料がある（振替あり）', dh.transferAll > 0, String(dh.transferAll));
  const w3 = makeCtx();
  w3.ctx.debugDataHealth({ skipMembers: 'true' });
  w3.ctx.debugDataHealth({});
  ok('F2-7 ★真偽値の true 以外（文字列・空）では飛ばさない（=== true だけ）', w3.calls.buildHome === N_MEMBERS * 2, String(w3.calls.buildHome));
  //   点検の本体が skipMembers で呼んでいる（呼び出しの形を固定）
  const dhc = pluckFn(LB, 'dailyHealthCheck');
  ok('F2-8 ★dailyHealthCheck は debugDataHealth({ skipMembers: true }) で呼ぶ', /var dh = debugDataHealth\(\{ skipMembers: true \}\);/.test(dhc));
  ok('F2-9 ★dailyHealthCheck は ②の値（dh.broken / dh.noContract / dh.checked）を読まない＝飛ばしても判定は変わらない',
     !/dh\.(broken|noContract|checked)\b/.test(dhc));
  ok('F2-10 点検の member_broken は会員データの段（LB_PACE_META）から読む', /add\('member_broken'[^\n]*meta\.brokenCount/.test(dhc));
}

console.log('=== F3 カレンダー（debugOrphanEvents）：題と開始は1件1回 ===');
{
  const w = makeCtx();
  const oe = w.ctx.debugOrphanEvents();
  ok('F3-1 予定は全部見ている（getEvents は施設2＋担当3）', w.evCnt.getEvents === 5, String(w.evCnt.getEvents));
  ok('F3-2 ★getStartTime は1件につき1回以下', w.evCnt.getStartTime <= w.evCnt.returned, w.evCnt.getStartTime + ' / ' + w.evCnt.returned);
  ok('F3-3 ★getTitle は1件につき1回', w.evCnt.getTitle === w.evCnt.returned, w.evCnt.getTitle + ' / ' + w.evCnt.returned);
  ok('F3-4 説明欄は台帳に無いものだけ（この身代わりでは0回）', w.evCnt.getDescription === 0, String(w.evCnt.getDescription));
  ok('F3-5 身代わりの予定が台帳と一致している（誤報0）', oe.orphanB1.length === 0 && oe.missingB1.length === 0 && oe.orphanTrainer.length === 0 && oe.missingTrainer.length === 0,
     JSON.stringify({ o: oe.orphanB1.length, m: oe.missingB1.length, ot: oe.orphanTrainer.length, mt: oe.missingTrainer.length }));
  ok('F3-6 身代わりが本番に近い（期間内の予定150件以上・受付期間が最短の24日でも）', w.evCnt.returned >= 150, String(w.evCnt.returned));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 日次点検の重い段 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
