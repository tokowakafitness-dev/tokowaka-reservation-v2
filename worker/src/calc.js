// D1の写しから、残数計算の入力を組み立てる。
//
//   ★ここが一番壊れやすい。計算本体（allocate.js）はGASと1文字も同じだが、
//     入力の作り方がずれれば、同じ関数でも違う答えが出る。
//     GAS側（_lbSplitRemaining）が何を渡しているかと、1対1で対応させること。
//
//   GAS側:
//     rows     = _lbContractRowsAll(...)  … [{ row, cols, start:Date, end:Date, idx }]
//     sessions = _lbResvSessions(customerId) … _lbResvValsToSessions(台帳の値, id, 日付の解釈)
//     opening  = _lbMemberOpeningWithFloor(customerId)
//     → _lbComputeRemaining(customerId, rows, sessions, nowKey, tMs, 繰越率, opening)

import { _lbComputeRemaining, _lbResvValsToSessions } from './allocate.js';
import { ledgerRowsFromBookings } from './lib/resv-input.js';

const DAY = 86400000;

// GASと同じ「その月」の出し方（日本時間）
function monthKeyJst(ms) {
  const d = new Date(ms + 9 * 3600000);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

/**
 * 計算に必要な材料を、写しから読み出す。
 * 足りないもの・古すぎるものがあれば null を返す＝画面はGASに聞き直す。
 */
//   opts.source … 予約の入力の出どころ（設計69 §4・B-9）。'ledger'（既定・今と同じ＝calc_reservation_rows）／'d1'（bookings を逆変換）。
//     ★S2 では本番のどの経路も 'd1' を渡さない（比べる窓口 /resv/compare-calc だけ）。切替は S3 の RESV_CALC_SOURCE
/**
 * bookings の行 → 割当器の予約の入力（calc_reservation_rows と同じ形 { row_json }）。loadCalcInput（d1）と /quota/rebuild（truth=d1）が同じ関数を通る
 *   ★ID の列（col8・col11）が両方空だった取り込みの行（'N'…）は、割当器の鍵が 'row'+i になり、
 *     引当の reservation_id が bookings.alloc_key と結び付かない（確定の見張り ALLOC が永久に戻す）。
 *     割当器に渡すときだけ col11 に alloc_key を入れる（照合の逆変換 ledgerRowFromBooking は変えない）
 */
export function bookingsToResvIn(bks) {
  return ledgerRowsFromBookings(bks).map((r, i) => {
    if (r[11] === '' && String(r[8]).split('|')[0].trim() === '') r[11] = String(bks[i].alloc_key || bks[i].reservation_id);
    return { row_json: JSON.stringify(r) };
  });
}
/** /quota/rebuild（truth=d1）と同じ列で bookings を読む（並びも loadCalcInput と同じ） */
export const D1_BOOKINGS_FOR_CALC_SQL = `SELECT reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, status, payment_flag, note_suffix, channel,
                  recorded_at_raw, b1_event_id, book_type, attendee_count, origin, session_min
             FROM bookings WHERE customer_id = ? ORDER BY start_at, reservation_id`;

/** 予約の入力の出どころ（truth に従う）。'd1'／'ledger'／読めなければ null。会員ごとに回す呼び手は1回だけ読んで opts.source に渡す（問い合わせの数） */
export async function calcSourceNow(env) {
  try {
    const tm = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
    return tm && tm.truth === 'd1' ? 'd1' : 'ledger';
  } catch (_) { return null; }
}
export async function loadCalcInput(env, customerId, opts) {
  //   ★出どころの指定が無いときは truth に従う（設計105 §2-2：truth=d1 なら bookings。環境変数で ledger に戻す非常口は置かない）。
  //     truth が読めなければ答えない（TRUTH_UNKNOWN・呼び手は写しへ落ちる＝MODEL §0）
  let src = opts && opts.source;
  if (src == null) {
    src = await calcSourceNow(env);
    if (!src) return { ok: false, reason: 'TRUTH_UNKNOWN' };
  }
  const fromD1 = src === 'd1';
  const [meta, contractRows, resvRows, opening, sync] = await Promise.all([
    env.DB.prepare("SELECT payload FROM calc_meta WHERE key = 'contract_cols'").first(),
    env.DB.prepare(
      `SELECT idx, row_json, start_ms, end_ms FROM calc_contract_rows
        WHERE customer_id = ? ORDER BY idx`                      // ★行順が束の見分けに効く
    ).bind(customerId).all(),
    fromD1
      ? env.DB.prepare(D1_BOOKINGS_FOR_CALC_SQL).bind(customerId).all()
      : env.DB.prepare(
          'SELECT row_json FROM calc_reservation_rows WHERE customer_id = ?'
        ).bind(customerId).all(),
    env.DB.prepare('SELECT payload FROM member_opening WHERE customer_id = ?').bind(customerId).first(),
    env.DB.prepare("SELECT key, synced_at FROM sync_state WHERE key IN ('calcContracts','calcReservations','opening')").all(),
  ]);

  if (!meta) return { ok: false, reason: 'NO_META' };

  let cols;
  try { cols = JSON.parse(meta.payload).cols; } catch (_) { return { ok: false, reason: 'BAD_META' }; }
  if (!cols || cols.name == null) return { ok: false, reason: 'BAD_META' };

  // 3つとも新しくないと計算しない。契約だけ新しく予約が古い、の組み合わせで誤った残数を出さないため。
  const now = Date.now();
  const bykey = {};
  for (const r of (sync.results || [])) bykey[r.key] = Number(r.synced_at || 0);
  for (const k of (fromD1 ? ['calcContracts', 'opening'] : ['calcContracts', 'calcReservations', 'opening'])) {
    if (!bykey[k]) return { ok: false, reason: 'NOT_SYNCED:' + k };
    if (now - bykey[k] > 2 * 3600000) return { ok: false, reason: 'STALE:' + k };   // 2時間以上古い
  }

  //   設計105 S3：確定（/resv/confirm）は、これから書く予約の行（opts.addBookings）を足した入力で計算する。
  //     ★足す行も同じ並び（start_at → reservation_id）に入れる＝後で bookings から読み直したときと同じ入力になる
  //   opts.patchBookings＝{ reservation_id: { 列: 値 } }（void・取消が batch で変える状態を先に当てた入力で計算する）
  let bks = fromD1 ? (resvRows.results || []).map((b) => (opts && opts.patchBookings && opts.patchBookings[b.reservation_id])
    ? Object.assign({}, b, opts.patchBookings[b.reservation_id]) : b) : null;
  //   opts.dropBookings＝[reservation_id]（move_customer：この会員から外れる行を除いた入力で計算する）
  if (fromD1 && opts && Array.isArray(opts.dropBookings) && opts.dropBookings.length) {
    const drop = new Set(opts.dropBookings.map(String));
    bks = bks.filter((b) => !drop.has(String(b.reservation_id)));
  }
  if (fromD1 && opts && Array.isArray(opts.addBookings) && opts.addBookings.length) {
    bks = bks.concat(opts.addBookings).sort((x, y) => (Number(x.start_at) - Number(y.start_at))
      || (String(x.reservation_id) < String(y.reservation_id) ? -1 : String(x.reservation_id) > String(y.reservation_id) ? 1 : 0));
  }
  const resvIn = fromD1 ? bookingsToResvIn(bks) : (resvRows.results || []);
  const asm = assembleCalcInput(customerId, cols, contractRows.results || [], resvIn,
                                opening ? opening.payload : null);
  if (!asm.ok) return asm;
  const out = { ...asm, syncedAt: Math.min(...Object.values(bykey)) };
  if (fromD1 && opts && opts.withBookings) out.bookings = bks;
  return out;
}

/**
 * 計算入力の行（calc_contract_rows / calc_reservation_rows / member_opening の形）から、
 * 計算本体に渡す形を組み立てる。★D1 から読む（loadCalcInput）と、本文で受け取る（/quota/rebuild・設計20）の
 * **両方がこれを通る**＝同じ入力なら同じ答えになる。
 *   contractRows  [{ idx, row_json, start_ms, end_ms }]  ★idx の順に並べ直す（行順が束の見分けに効く）
 *   resvRows      [{ row_json }]
 *   openingPayload  文字列（JSON）か null
 */
export function assembleCalcInput(customerId, cols, contractRowsIn, resvRowsIn, openingPayload) {
  const contractRows = { results: contractRowsIn.slice().sort((x, y) => Number(x.idx) - Number(y.idx)) };
  const resvRows = { results: resvRowsIn };
  const rows = [];
  for (const r of (contractRows.results || [])) {
    let vals;
    try { vals = JSON.parse(r.row_json); } catch (_) { return { ok: false, reason: 'BAD_CONTRACT_ROW' }; }
    rows.push({
      row: vals,
      cols,
      start: (r.start_ms == null) ? null : new Date(Number(r.start_ms)),
      end:   (r.end_ms   == null) ? null : new Date(Number(r.end_ms)),
      idx: Number(r.idx),
    });
  }

  // 予約は「台帳の行の並び」をそのまま渡す。GASと同じ関数で組み立てる。
  //   日付欄はGASが解釈したミリ秒で入っているので、そのまま Date にする。
  const vals = [];
  for (const r of (resvRows.results || [])) {
    try { vals.push(JSON.parse(r.row_json)); } catch (_) { return { ok: false, reason: 'BAD_RESV_ROW' }; }
  }
  const sessions = _lbResvValsToSessions(vals, customerId, (v) => (v == null ? null : new Date(Number(v))));

  let openingObj = null;
  if (openingPayload != null) { try { openingObj = JSON.parse(openingPayload); } catch (_) { openingObj = null; } }

  return { ok: true, rows, sessions, opening: openingObj };
}

/**
 * GASの _lbSplitRemaining と同じものを返す。
 *   targetMs を渡すと「その日時に予約するとき」の残数になる（月をまたぐ判定に効く）。
 */
export async function splitRemaining(env, customerId, targetMs, carryRate) {
  const input = await loadCalcInput(env, customerId);
  if (!input.ok) return { _unavailable: input.reason };

  const now = Date.now();
  const nowKey = monthKeyJst(now);
  const tMs = (typeof targetMs === 'number' && isFinite(targetMs)) ? targetMs : now;
  const rate = (typeof carryRate === 'number' && carryRate > 0) ? carryRate : 1 / 3;

  const a = _lbComputeRemaining(customerId, input.rows, input.sessions, nowKey, tMs, rate, input.opening);

  return {
    hasMonthly: a.hasMonthly, hasTicket: a.hasTicket, monthlyRow: null, _sessions: input.sessions,
    monthlyRem: a.monthlyRem, ticketTotal: a.ticketTotal, ticketRem: a.ticketRem,
    ticketPacks: a.ticketPacks || [],
    ticketRemPair: a.ticketRemPair || 0, ticketRemNormal: a.ticketRemNormal || 0,
    pairPackMax: a.pairPackMax || 0,
    freq: a.freq, avail: a.avail, _ok: a.ok, _issues: a.issues,
    _raw: a,                                 // 突合のために計算結果そのものも返す
    _syncedAt: input.syncedAt,
  };
}

export const _forTest = { monthKeyJst, DAY };
