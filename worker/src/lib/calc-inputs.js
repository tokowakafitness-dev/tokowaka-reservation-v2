// 設計84 §3-1・設計85 §2-2：報酬（reward.js）と売上（sales.js）の入力を組み立てる1か所（I-NUM11）
//   ★契約の移行（決定0158）の後は、この関数の中だけを契約の正本の表へ差し替える（段3）
//   ★新しい写しは作らない。残数の計算のために既にある calc_contract_rows／calc_meta を読むだけ（決定0246 に響かない）
//   ★契約の写しの鮮度は I53 と同じ判定（材料4つの回が揃い45分未満）＝readCalcInputStatus を使う（書き直さない）
import { readCalcInputStatus } from './remain-read-on.js';
import { monthStartMs, addMonths } from './pay-due.js';

const BOOKING_COLS = 'reservation_id, session_id, customer_id, trainer_id, start_at, kind, book_type, attendee_count, status, b1_event_id, external_event_id, origin';

/**
 * opts { trainerId }（任意）
 * 返り値 {
 *   monthKey, from, to,
 *   truth: 'ledger'|'d1'|null,                 booking_meta.truth（読めなければ null）
 *   bookings: { state: 'ok'|'none', rows },    その月（JST）の bookings の行（読めなければ none）
 *   contracts: { state: 'ok'|<I53 の理由>|'none', rows: [{customer_id, idx, row}], headers }
 * }
 */
export async function calcInputs(env, monthKey, nowMs, opts) {
  //   opts.trainerId を渡すと bookings を SQL で担当に絞る（トレーナーの窓口は他の担当の行を引かない・I-NUM1）
  const tid = opts && opts.trainerId != null ? String(opts.trainerId) : null;
  const from = monthStartMs(monthKey), to = monthStartMs(addMonths(monthKey, 1));
  const out = { monthKey, from, to, truth: null, bookings: { state: 'none', rows: [] }, contracts: { state: 'none', rows: [], headers: [] } };
  try {
    const m = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
    out.truth = m ? String(m.truth) : null;
    const r = tid != null
      ? await env.DB.prepare(`SELECT ${BOOKING_COLS} FROM bookings WHERE start_at >= ? AND start_at < ? AND trainer_id = ? ORDER BY start_at, reservation_id`).bind(from, to, tid).all()
      : await env.DB.prepare(`SELECT ${BOOKING_COLS} FROM bookings WHERE start_at >= ? AND start_at < ? ORDER BY start_at, reservation_id`).bind(from, to).all();
    out.bookings = { state: 'ok', rows: (r && r.results) || [] };
  } catch (_) { out.bookings = { state: 'none', rows: [] }; }
  try {
    const st = await readCalcInputStatus(env, nowMs);
    const meta = await env.DB.prepare(`SELECT payload FROM calc_meta WHERE key = 'contract_cols'`).first();
    let headers = null;
    try { const p = meta ? JSON.parse(meta.payload) : null; headers = p && Array.isArray(p.headers) ? p.headers : null; } catch (_) { headers = null; }
    if (!headers) { out.contracts = { state: 'none', rows: [], headers: [] }; return out; }
    const r = await env.DB.prepare('SELECT customer_id, idx, row_json FROM calc_contract_rows ORDER BY idx, customer_id').all();
    const rows = [];
    for (const x of ((r && r.results) || [])) {
      let row = null; try { row = JSON.parse(x.row_json); } catch (_) { row = null; }
      if (Array.isArray(row)) rows.push({ customer_id: x.customer_id, idx: Number(x.idx), row });
    }
    out.contracts = { state: st, rows, headers };
  } catch (_) { out.contracts = { state: 'none', rows: [], headers: [] }; }
  return out;
}
