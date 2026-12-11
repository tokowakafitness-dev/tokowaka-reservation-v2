// 設計69 S2 ④：bookings → 台帳の形（逆変換・★1か所だけ）
//
//   使うところは2つ：
//     1. 照合（/resv/rows → GAS の lbResvReconcile が台帳の生のセルと比べる・B-6）
//     2. 作り直しの予約の入力（loadCalcInput の source='d1'・S3 から。S2 は比べる窓口 /resv/compare-calc だけ）
//   ★照合が通れば、割当器に渡す入力も正しい（同じ関数）。
//   ★順変換（booking-import.js）を使い回さない。

import { migrationId } from './booking-import.js';

const D1_TO_LEDGER = { booked: 'confirmed', consumed: 'consumed', cancelled: 'cancelled', changed: 'changed' };

// 台帳の col8 に予約IDが書いてあった行か。
//   col8 が空の行は reservation_id を col11（session_id）か 'N'+ハッシュから作った（booking-import.js ledgerRowId）。
//   その行の col8 は note_suffix だけ（'' か '|…'）に戻す。
//   ★GAS の予約IDは 'L'…・session_id は 'S'… で、同じ値にならない（LineBooking.js:8454）。
export function idWasInCol8(b) {
  const rid = String(b.reservation_id);
  if (b.session_id != null && rid === String(b.session_id)) return false;
  if (b.origin === 'ledger' && b.session_id == null && /^N[0-9A-V]{26}$/.test(rid)) return false;
  return true;
}

/** bookings の1行 → 台帳の形（長さ15）。col1・col3・col5 は ''（割当器は読まない・氏名を返さない） */
export function ledgerRowFromBooking(b) {
  const row = new Array(16).fill('');   // 設計92：16列目＝session_min
  row[0] = Number(b.start_at);
  row[2] = b.customer_id == null ? '' : String(b.customer_id);
  row[4] = String(b.trainer_id == null ? '' : b.trainer_id);
  row[6] = D1_TO_LEDGER[String(b.status)] || '';
  row[7] = String(b.payment_flag == null ? '' : b.payment_flag);
  //   ★手書きの備考（'?other'）は '|?other' に戻す（'|' より前＝予約IDを割当器が今と同じに読む）
  const suf = String(b.note_suffix == null ? '' : b.note_suffix);
  row[8] = (idWasInCol8(b) ? String(b.reservation_id) : '') + (suf === '?other' ? '|?other' : suf);
  row[9] = String(b.channel == null ? '' : b.channel);
  row[10] = String(b.recorded_at_raw == null ? '' : b.recorded_at_raw);
  row[11] = b.session_id == null ? '' : String(b.session_id);
  row[12] = b.b1_event_id == null ? '' : String(b.b1_event_id);
  row[13] = String(b.book_type == null ? '' : b.book_type);
  row[14] = Number(b.attendee_count);
  row[15] = (b.session_min == null || b.session_min === '') ? '' : Number(b.session_min);   // NULL＝台帳が空欄
  return row;
}

export function ledgerRowsFromBookings(rows) {
  return (rows || []).map(ledgerRowFromBooking);
}

// 記録日時（col10）を文字にそろえる。calc_reservation_rows は Date を JSON にした ISO の文字、取り込みは getTime() の文字
function recordedText(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') return String(v);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(s)) { const t = Date.parse(s); if (isFinite(t)) return String(t); }
  return s;
}

/**
 * 割当器の session の鍵を、入力の出どころに依らずそろえる（設計69 §4）。
 *   今の入力（calc_reservation_rows）は ID の無い行で 'row'+i、bookings からの入力は 'N'…になる。
 *   比べるときは両側をこれに通す（鍵の違いだけで不一致と数えない・本当の差は残す）
 */
export async function stableSessionKey(row) {
  const r = row || [];
  const sid = String(r[11] == null ? '' : r[11]).trim();
  if (sid) return sid;
  const rid = String(r[8] == null ? '' : r[8]).split('|')[0].trim();
  if (rid) return rid;
  const start = (typeof r[0] === 'number' && isFinite(r[0])) ? String(r[0]) : '';
  return migrationId('N', [String(r[2] == null ? '' : r[2]).trim(), start, String(r[4] == null ? '' : r[4]).trim(),
    String(r[6] == null ? '' : r[6]).trim(), recordedText(r[10])].join('|'));
}

/** 作り直しの予約の入力の出どころ（B-9）。'd1' のときだけ d1。値が無い・知らない値は ledger */
export function resvCalcSource(env) {
  return String((env && env.RESV_CALC_SOURCE) || '') === 'd1' ? 'd1' : 'ledger';
}

export const _forTest = { recordedText };
