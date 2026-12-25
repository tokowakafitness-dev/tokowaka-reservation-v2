// 設計84 §31：翌月のあるべき（NUMBERS_NEXT）を入口（index.js）から通す検査（本物の SQLite に schema.sql と全 migration）
//   実行: node worker/test/numbers-next.test.js
//   付与だけ（繰越を入れない）・退会は契約の写しの終了日・休会は頻度0の行・契約の空白／写しの欠け／枠の行の食い違い・月の初めは確認中・
//   今月の状態の順（checking → paused → none → excluded）・回数券が切れても減らさない・専用の形（金額・会員の鍵が無い）・担当なしはオーナーだけ・作り置きの世代
//   ★会員・トレーナーの名前・ID は架空の値だけ
import worker from '../src/index.js';
import { setup } from './karte-sqlite-env.mjs';
import { monthKeyJst, addMonths, monthStartMs } from '../src/lib/pay-due.js';
import { numbersGen } from '../src/routes/numbers.js';
import { memberNext } from '../src/lib/target.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const NOW = Date.now();
const CUR = monthKeyJst(NOW), NXT = addMonths(CUR, 1), PRV = addMonths(CUR, -1), N2 = addMonths(CUR, 2);
const M0 = monthStartMs(CUR), M1 = monthStartMs(NXT), M2 = monthStartMs(N2);
const ymd = (ms) => { const d = new Date(ms + 9 * 3600000); return d.getUTCFullYear() + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0'); };
const S = setup();
const { env, d, call } = S;
env.NUMBERS = 'on'; env.NUMBERS_TRAINER = 'on'; env.NUMBERS_TARGET = 'on'; env.NUMBERS_CACHE_MS = '0';
void worker;

// ---- 契約の写し（GAS の contract_cols と同じ形の列・見出しは masterCols と理想の来店頻度が読める形）----
const COLS = { name: 1, type: 2, course: 5, ticket: 6, freq: 8, start: 10, end: 11, method: 16 };
const H = ['', '氏名', '種別', '', '', 'コース', 'チケット枚数', '', '頻度', '単価', '開始日', '契約終了日', '理想の来店頻度', '', '', '', '支払い方法'];
d.prepare(`INSERT OR REPLACE INTO calc_meta (key, payload, synced_at) VALUES ('contract_cols', ?, 1)`).run(JSON.stringify({ cols: COLS, headers: H }));
const calcFresh = (at) => d.exec(`INSERT OR REPLACE INTO sync_state (key, synced_at, rows, ok) VALUES ('calcContracts', ${at}, 1, 1), ('calcMeta', ${at}, 1, 1), ('calcReservations', ${at}, 1, 1), ('opening', ${at}, 1, 1)`);
calcFresh(NOW - 60000);
let seq = 0;
//   start／end：ミリ秒（GAS の _lbParseResvDate の結果）と、シートのセルの文字（idealFreqOf が cellDate で読む）の両方を入れる
function putC(cid, kind, freq, startMs, endMs, o = {}) {
  seq++;
  const r = new Array(17).fill('');
  r[1] = '架空 会員'; r[2] = kind === 'ticket' ? 'チケット' : '通常'; r[16] = kind === 'ticket' ? 'チケット' : '月額';
  r[8] = kind === 'ticket' ? '' : freq; r[6] = kind === 'ticket' ? (o.qty || 8) : ''; r[9] = 5000;
  r[10] = startMs == null ? '' : ymd(startMs); r[11] = o.endCell != null ? o.endCell : (endMs == null ? '' : ymd(endMs)); r[12] = o.ideal == null ? '' : o.ideal;
  d.prepare('INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms, synced_at) VALUES (?, ?, ?, ?, ?, ?, 1)').run(cid + '#' + seq, cid, seq, JSON.stringify(r), startMs, endMs);
}
const OLD = Date.UTC(2020, 0, 1) - 9 * 3600000;
const EOM = M1 - 1;   // 今月末 23:59:59.999（日付型のセル）
//   ★月だけの終了日（関門① 3周目の条件）：シートの「2026/12」は GAS の _lbParseResvDate が new Date('2026/12')＝その月の1日 0時（日本時間）にする
const MONTH_ONLY_END = M0;

const CU = d.prepare(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, contract_status, created_at, updated_at) VALUES (?, '見本会員', NULL, ?, ?, 1, 1)`);
const V = d.prepare(`INSERT INTO customer_sync_version (customer_id, source_version, built_version, dirty_seq, built_covers_seq) VALUES (?, ?, ?, 0, 0)`);
const Q = d.prepare(`INSERT INTO monthly_quota (customer_id, month_key, quota, used, updated_at, coverage, base_freq, lent, as_of_month, built_version) VALUES (?, ?, ?, ?, 1, ?, ?, 0, ?, ?)`);
//   今月の行（あるべき＝quota − lent）と翌月の行（★quota には繰越の見込み 3 を足す＝翌月は base_freq だけで数えることを確かめる）
function member(cid, tid, st, curBase, next, o = {}) {
  CU.run(cid, tid, st);
  V.run(cid, o.src || 1, o.svBv || 1);
  if (curBase != null) Q.run(cid, CUR, curBase, 0, 'limited', curBase, CUR, 1);
  if (next) Q.run(cid, NXT, (next.base || 0) + 3, next.used || 0, next.cov || 'limited', next.base, next.asOf || CUR, next.bv == null ? 1 : next.bv);
}
// ---- 担当 t1 ----
member('A1', 't1', '', 4, { base: 4, used: 1 }); putC('A1', 'monthly', 4, OLD, null);                                 // 続く
member('A2', 't1', '', 4, { base: 0, cov: 'uncovered' }); putC('A2', 'monthly', 4, OLD, MONTH_ONLY_END, { endCell: CUR.replace('-', '/') });   // 退会（月だけの終了日）
member('A3', 't1', '', 4, { base: 0, cov: 'uncovered' }); putC('A3', 'monthly', 4, OLD, EOM);                         // 退会（日付の終了日）
member('A4', 't1', '', 4, { base: 0 }); putC('A4', 'monthly', 4, OLD, EOM); putC('A4', 'monthly', 0, M1, null);       // 休会（翌月から頻度0の行）
member('A5', 't1', '', 4, { base: 0, cov: 'uncovered' }); putC('A5', 'monthly', 4, OLD, EOM); putC('A5', 'monthly', 4, M2, null);   // 契約の空白＝確認中
member('A6', 't1', '', 4, { base: 4 }); putC('A6', 'monthly', 4, OLD, EOM); putC('A6', 'monthly', 4, M1, null);       // 更新済み＝減らない
member('A7', 't1', '', 4, { base: 0, cov: 'uncovered' });                                                             // 写しにこの会員の行が無い（写し全体は ok）＝確認中
member('A8', 't1', '', 4, { base: 4, asOf: PRV }); putC('A8', 'monthly', 4, OLD, null);                               // 翌月の行が前の月に作られた（月の初め）＝確認中
member('A9', 't1', '', 4, { base: 4, bv: 1 }, { src: 2, svBv: 2 }); putC('A9', 'monthly', 4, OLD, null);              // 行の世代が会員と違う＝確認中（会員は新しい）
member('A10', 't1', '', 4, { base: 6 }); putC('A10', 'monthly', 4, OLD, null);                                        // 枠の付与と写しの頻度が違う＝確認中
member('A11', 't1', '', 4, { base: 0, cov: 'uncovered' }, { src: 2, svBv: 1 }); putC('A11', 'monthly', 4, OLD, EOM);  // 今月が checking（写しが新しくない）＝退会でも減らさない
member('A12', 't1', '休会', 4, { base: 0, cov: 'uncovered' }); putC('A12', 'monthly', 4, OLD, EOM);                   // 今月が paused＝減らさない
member('A13', 't1', '', null, { base: 2 }); putC('A13', 'monthly', 2, M1, null);                                       // 今月は none・翌月から月額＝その他の増減 +2
member('A14', 't1', '退会', 4, { base: 0, cov: 'uncovered' }); putC('A14', 'monthly', 4, OLD, EOM);                   // excluded＝数えない
member('A15', 't1', '', 4, null); putC('A15', 'monthly', 4, OLD, EOM); putC('A15', 'monthly', 0, M1, null);       // ★関門② 高：休会の形だが翌月の枠の行が無い＝確認中（減らさない）
member('A16', 't1', '', 4, { base: 0, cov: 'uncovered', asOf: PRV }); putC('A16', 'monthly', 4, OLD, EOM);            // ★関門② 高：退会の形だが翌月の枠の行が前の月に作られた＝確認中（減らさない）
member('K1', 't1', '', null, null); putC('K1', 'ticket', null, OLD, M2 + 86400000 * 60, { ideal: 3 });               // 回数券・続く
member('K2', 't1', '', null, null); putC('K2', 'ticket', null, OLD, EOM, { ideal: 2 });                               // 回数券が今月で切れる＝減らさない
const P = d.prepare(`INSERT INTO ticket_packs (pack_id, customer_id, kind, total, used, valid_from, valid_to, updated_at) VALUES (?, ?, 'normal', 8, 0, ?, ?, 1)`);
P.run('PK1', 'K1', OLD, M2 + 86400000 * 60); P.run('PK2', 'K2', OLD, EOM);
const BK = d.prepare(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
  occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, b1_event_id, origin, created_at, updated_at)
  VALUES (?, ?, ?, ?, 't1', ?, ?, 'normal', '通常', 1, 'booked', 1, 1, 1, 'unknown', 1, 'line', '', '', '', NULL, 'ledger', 1, 1)`);
BK.run('RK1', 'SK1', 'SK1', 'K1', M1 + 86400000 * 3, M1 + 86400000 * 3 + 3600000);
d.prepare(`INSERT INTO reservation_allocations (reservation_id, customer_id, source, month_key, pack_id, units, resv_month, decided_at) VALUES ('SK1', 'K1', 'ticket', NULL, 'PK1', 1, ?, 1)`).run(NXT);
// ---- 担当 t2 と担当なし ----
member('B1', 't2', '', 4, { base: 4 }); putC('B1', 'monthly', 4, OLD, null);
member('U1', null, '', 2, { base: 2 }); putC('U1', 'monthly', 2, OLD, null);

// ================================================================ スイッチ off
{
  const m = await call('U_t1', 'n_mine'), s = await call('U_t1', 'n_store');
  ok('N0 NUMBERS_NEXT off：next の鍵が無い（今と同じ応答）', m.status === 200 && !('next' in m) && !('next' in s) && !('nextTrainers' in s), JSON.stringify([Object.keys(m), Object.keys(s)]));
}
env.NUMBERS_NEXT = 'on';
const m = await call('U_t1', 'n_mine');
const nx = m.next || {};
{
  ok('N1 翌月の月（今月の次）と state ok', nx.state === 'ok' && nx.month === NXT, JSON.stringify(nx));
  //   A1 4・A6 4・A13 2・K1 3・K2 2（減らさない）＝15。退会 A2・A3 で 0、休会 A4 で 0
  ok('N2 ★翌月のあるべきは付与だけ（繰越の見込み 3 を入れない）＝15', nx.target === 15, String(nx.target));
  ok('N3 予約済み（翌月の引当・頭打ち）＝A1 の 1＋K1 の 1・未予約＝13', nx.booked === 2 && nx.unbooked === 13, JSON.stringify([nx.booked, nx.unbooked]));
  ok('N4 ★退会で減る＝A2（月だけの終了日）4＋A3（日付の終了日）4＝8', nx.down && nx.down.withdraw === 8, JSON.stringify(nx.down));
  ok('N5 ★休会で減る＝A4（翌月を覆う頻度0の行）4', nx.down && nx.down.pause === 4, JSON.stringify(nx.down));
  ok('N6 その他の増減＝A13（翌月から月額）+2・A6（更新済み）は 0', nx.down && nx.down.other === 2, JSON.stringify(nx.down));
  //   確認中：A5（空白）A7（写しの行なし）A8（作った月が前の月）A9（世代違い）A10（付与と頻度の食い違い）A11（今月が checking）
  ok('N7 ★確認中 8人（空白・写しの欠け・月の初め・世代違い・食い違い・今月が確認中・枠の行の無い休会・古い枠の行の退会）＝合計にも減る数にも入れない', nx.checking === 8, String(nx.checking));
  ok('N8 今月が休会（paused）は減らさず休会に数える・退会（excluded）は数えない', nx.paused === 1 && nx.members === 18, JSON.stringify([nx.paused, nx.members]));
  ok('N9 回数券が今月で切れる 1人（減らさない）', nx.ticketEnding === 1, String(nx.ticketEnding));
  ok('N10 契約なし（C1）1人', nx.noContract === 1, String(nx.noContract));
}
// ---- 形（関門① 条件5）：数と人数だけ ----
const BAD = ['rows', 'customerId', 'name', 'yen', 'unit', 'yenExcluded'];
function badKeys(o, path = '') { const out = []; if (o && typeof o === 'object') for (const k of Object.keys(o)) { if (BAD.includes(k)) out.push(path + k); out.push(...badKeys(o[k], path + k + '.')); } return out; }
ok('N11 ★next に rows・customerId・name・yen・unit・yenExcluded の鍵が無い（再帰）・会員の ID も載らない', badKeys(nx).length === 0 && !/A\d|K\d|B1|U1|見本/.test(JSON.stringify(nx)), JSON.stringify(badKeys(nx)));
ok('N12 鍵は決まった形だけ', Object.keys(nx).sort().join(',') === 'booked,checking,down,freqMissing,members,month,noContract,paused,state,target,ticketEnding,unbooked', Object.keys(nx).sort().join(','));
// ---- 店舗 ----
{
  const s = await call('U_t1', 'n_store');
  const tr = (r, k) => ((r.nextTrainers || []).find((x) => x.trainerId === k) || {}).next;
  //   店舗は今の店舗の target と同じく契約の写しを渡さない＝回数券は「頻度の未記入」（今月と同じ扱い）
  ok('N13 店舗の合計＝t1（回数券を除く 10）＋t2 の 4＋担当なしの 2＝16', s.next && s.next.target === 16 && s.next.down.withdraw === 8 && s.next.down.pause === 4, JSON.stringify(s.next));
  ok('N14 担当ごと（t1・t2）・トレーナーには担当なしの行が無い', tr(s, 't1') && tr(s, 't1').target === 10 && tr(s, 't2').target === 4 && !tr(s, '?'), JSON.stringify(s.nextTrainers));
  ok('N15 担当ごとの next にも金額・会員の鍵が無い', badKeys(s.next).length === 0 && (s.nextTrainers || []).every((x) => badKeys(x.next).length === 0 && Object.keys(x).sort().join(',') === 'next,trainerId'));
  const o = await call('U_OWN', 'n_store');
  ok('N16 オーナーには担当なし（?）の行', tr(o, '?') && tr(o, '?').target === 2, JSON.stringify(o.nextTrainers));
  const m2 = await call('U_t2', 'n_mine');
  ok('N17 n_mine は本人の担当の数だけ（t2 は 4）', m2.next && m2.next.target === 4 && m2.next.members === 2 && m2.next.noContract === 1, JSON.stringify(m2.next));
}
// ---- 写し全体が古い（I53）＝月額の会員は全員確認中（減らさない）----
{
  calcFresh(NOW - 46 * 60000);
  const r = await call('U_t1', 'n_mine');
  ok('N18 契約の写しが古い：退会・休会で減らさない（月額は確認中）', r.next && r.next.down.withdraw === 0 && r.next.down.pause === 0 && r.next.checking >= 14, JSON.stringify(r.next));
  calcFresh(NOW - 60000);
}
// ---- 純粋関数の境：今月の状態の順 ----
{
  const ctW = { state: 'ok', cur: 4, next: null, later: false };
  const q = { baseFreq: 0, coverage: 'uncovered', asOf: CUR, bv: 1, used: 0 }, sv = { bv: 1, fresh: true };
  const st = (s1) => memberNext({ state: s1, kind: 'monthly', target: 4 }, { state: 'none', kind: null }, q, sv, ctW, true, CUR);
  ok('N19 今月 checking → 確認中（減らさない）', st('checking').state === 'checking' && st('checking').withdraw === 0);
  ok('N20 今月 paused → 休会（減らさない）', st('paused').state === 'paused' && st('paused').withdraw === 0);
  ok('N21 今月 none → 減らさない', st('none').withdraw === 0);
  ok('N22 今月 excluded → 数えない', st('excluded').state === 'excluded' && st('excluded').withdraw === 0);
  ok('N23 今月 ok → 退会で今月の頻度だけ減る', st('ok').state === 'ok' && st('ok').withdraw === 4 && st('ok').target === 0);
  ok('N24 写しが要確認（bad）・写しの行なし（missing）・写し全体が古い → 確認中', memberNext({ state: 'ok', kind: 'monthly', target: 4 }, null, q, sv, { state: 'bad' }, true, CUR).state === 'checking'
    && memberNext({ state: 'ok', kind: 'monthly', target: 4 }, null, q, sv, null, true, CUR).state === 'checking'
    && memberNext({ state: 'ok', kind: 'monthly', target: 4 }, null, q, sv, ctW, false, CUR).state === 'checking');
}
// ---- 関門② 高：休会・退会も翌月の枠の行が使えるときだけ減らす（行が無い・古い・世代が違う・写しが新しくない＝確認中）----
{
  const c1 = { state: 'ok', kind: 'monthly', target: 4 };
  const PAUSE = { state: 'ok', cur: 4, next: 0, later: false }, LEAVE = { state: 'ok', cur: 4, next: null, later: false };
  const qP = { baseFreq: 0, coverage: 'limited', asOf: CUR, bv: 1, used: 0 }, qL = { baseFreq: 0, coverage: 'uncovered', asOf: CUR, bv: 1, used: 0 }, sv = { bv: 1, fresh: true };
  const run = (ct, q, s2) => memberNext(c1, null, q, s2, ct, true, CUR);
  ok('N27 休会：枠の行が使える → 休会で減る', run(PAUSE, qP, sv).pause === 4 && run(PAUSE, qP, sv).state === 'ok');
  ok('N28 退会：枠の行が使える → 退会で減る', run(LEAVE, qL, sv).withdraw === 4 && run(LEAVE, qL, sv).state === 'ok');
  for (const [nm, ct, q] of [['休会', PAUSE, qP], ['退会', LEAVE, qL]]) {
    const cases = [['行が無い', null, sv], ['作った月が前の月', { ...q, asOf: PRV }, sv], ['世代が違う', { ...q, bv: 2 }, sv], ['写しが新しくない', q, { bv: 1, fresh: false }], ['世代が NULL', { ...q, bv: null }, sv]];
    for (const [cn, qq, ss] of cases) { const r = run(ct, qq, ss); ok('N29 ' + nm + '：' + cn + ' → 確認中（減らさない）', r.state === 'checking' && r.pause === 0 && r.withdraw === 0, JSON.stringify(r)); }
  }
  ok('N30 休会なのに枠の行の付与が0でない・退会なのに枠の行が limited → 確認中', run(PAUSE, { ...qP, baseFreq: 4 }, sv).state === 'checking' && run(LEAVE, { ...qL, coverage: 'limited', baseFreq: 4 }, sv).state === 'checking');
}
// ---- 関門② 中：NUMBERS_NEXT が off のとき作り置きの鍵が今と同じ（on のときだけ ':n' を足す）----
{
  const src = (await import('node:fs')).readFileSync(new URL('../src/routes/numbers.js', import.meta.url), 'utf8');
  ok('N31 作り置きの鍵は on のときだけ ":n"（off は今の鍵のまま）', (src.match(/\+ \(nOn \? ':n' : ''\)/g) || []).length === 2 && !/nOn \? 'n' : '-'/.test(src));
}
// ---- 作り置きの世代（関門① 条件4）：1項目だけ変えても世代が変わる ----
{
  const g = async () => numbersGen(env);
  const steps = [
    ['base_freq', `UPDATE monthly_quota SET base_freq = base_freq + 1 WHERE customer_id = 'A1' AND month_key = '${NXT}'`],
    ['base_freq の NULL', `UPDATE monthly_quota SET base_freq = NULL WHERE customer_id = 'A1' AND month_key = '${NXT}'`],
    ['coverage', `UPDATE monthly_quota SET coverage = 'uncovered' WHERE customer_id = 'A6' AND month_key = '${NXT}'`],
    ['lent の NULL', `UPDATE monthly_quota SET lent = NULL WHERE customer_id = 'A6' AND month_key = '${CUR}'`],
    ['as_of_month', `UPDATE monthly_quota SET as_of_month = '${PRV}' WHERE customer_id = 'A1' AND month_key = '${CUR}'`],
    ['built_version の NULL', `UPDATE monthly_quota SET built_version = NULL WHERE customer_id = 'B1' AND month_key = '${NXT}'`],
    ['回数券の valid_to', `UPDATE ticket_packs SET valid_to = valid_to + 1 WHERE pack_id = 'PK2'`],
    ['回数券の total', `UPDATE ticket_packs SET total = total + 1 WHERE pack_id = 'PK2'`],
    ['契約の写しの1会員の end_ms', `UPDATE calc_contract_rows SET end_ms = end_ms + 1 WHERE customer_id = 'A3'`],
    ['契約の写しの1会員の行を消す', `DELETE FROM calc_contract_rows WHERE customer_id = 'B1'`],
  ];
  for (const [nm, sql] of steps) { const a = await g(); d.exec(sql); const b = await g(); ok('N25 世代：' + nm + ' だけを変えても世代が変わる', a && b && a !== b, nm); }
  //   作り置きを長くしても、付与だけの変更で翌月の値が変わる（入口から）
  env.NUMBERS_CACHE_MS = '600000';
  d.exec(`UPDATE monthly_quota SET base_freq = 4, as_of_month = '${CUR}' WHERE customer_id = 'A1'`);
  d.exec(`UPDATE monthly_quota SET built_version = 1 WHERE customer_id = 'B1'`);   // 上の世代の段で外した印を戻す（B1 の写しの行は消したまま）
  const r1 = await call('U_t2', 'n_mine');
  const before = r1.next && r1.next.checking;
  d.exec(`INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms, synced_at) SELECT 'B1#x', 'B1', 999, row_json, start_ms, end_ms, 2 FROM calc_contract_rows WHERE customer_id = 'A1' LIMIT 1`);
  const r2 = await call('U_t2', 'n_mine');
  ok('N26 作り置きの中でも、契約の写しの1会員の変化で翌月の値が作り直される（B1 の写しの行が戻る＝確認中→付与 4）', before === 1 && r2.next && r2.next.checking === 0 && r2.next.target === 4, JSON.stringify([r1.next, r2.next]));
  env.NUMBERS_CACHE_MS = '0';
}
// ---- 関門③ 条件：翌月の読みの失敗は error（出すものが無い none と分ける）----
{
  const own = await call('U_OWN', 'n_mine');
  ok('N32 出すものが無い（担当会員のいないオーナーの n_mine）＝none', own.next && own.next.state === 'none' && own.next.month === NXT, JSON.stringify(own.next));
  d.exec('ALTER TABLE monthly_quota RENAME COLUMN base_freq TO base_freq_x');
  let em, es;
  try { em = await call('U_t1', 'n_mine'); es = await call('U_t1', 'n_store'); } finally { d.exec('ALTER TABLE monthly_quota RENAME COLUMN base_freq_x TO base_freq'); }
  ok('N33 ★翌月の材料が読めない：n_mine の next は error（今月の target はそのまま）', em.status === 200 && em.next && em.next.state === 'error' && em.next.month === NXT && Object.keys(em.next).sort().join(',') === 'month,state' && em.target && em.target.state === 'ok', JSON.stringify([em.status, em.next, em.target && em.target.state]));
  ok('N34 ★n_store の next も error・担当ごとは空', es.status === 200 && es.next && es.next.state === 'error' && Array.isArray(es.nextTrainers) && es.nextTrainers.length === 0, JSON.stringify([es.next, es.nextTrainers]));
  const back = await call('U_t1', 'n_mine');
  ok('N35 表が戻れば ok', back.next && back.next.state === 'ok');
}
{
  const toml = (await import('node:fs')).readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const live = toml.split('\n').filter((l) => /^\s*NUMBERS_NEXT\s*=/.test(l));
  ok('N36 wrangler.toml：NUMBERS_NEXT は "on" の1行だけ（2026-12-25・関門③ 条件つき・戻すときはこの行を消す）', live.length === 1 && /^\s*NUMBERS_NEXT\s*=\s*"on"\s*$/.test(live[0]) && /関門③/.test(toml) && /この行を消して/.test(toml), JSON.stringify(live));
}
console.log(`numbers-next: ${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
