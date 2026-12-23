// 設計69 S2 ⑤：台帳（GAS）→ D1 の bookings への順変換（★1か所だけ）
//
//   ★照合はこの変換を使わない（B-6）。照合は resv-input.js の逆変換（bookings → 台帳の形）で台帳の生のセルと比べる。
//     同じ変換を両側に使うと、変換の誤りが両側に同じく入り、食い違い0と出る（設計69 §2-3）。
//   ★変換できない行は書かずに理由のコードを返す。既定値で埋めない（I64 と同じ）。
//   ★会員の氏名（col1）・LINE ID（col3）・トレーナー名（col5）は使わない（GAS も空で送る）。
//     未登録客（customer_id が空の行）の表示名だけ guest_name に入れる（設計69 §3-7）。
//   ★手で書いた備考は写さない（機械の文の形に合わなければ '?other'）。

import { overlaps } from './calclass.js';
import { _lbResvLenOf } from '../light-len.js';   // 設計92：台帳の16列目の読み方（GAS と同じ写し）

// 12/1 00:00 JST。これより前の行は過去の記録として重なりを数えない（設計69 §3-1）。定数は二度と動かさない
export const OVERLAP_FROM_MS = 1796050800000;

// 台帳の状態 → D1 の語彙（MODEL §4・_edgeReservations と同じ表）
export const STATUS_TO_D1 = { confirmed: 'booked', consumed: 'consumed', cancelled: 'cancelled', changed: 'changed' };

// 備考の '|' 以降の機械の文（LineBooking.js の取消・変更・重複解消が書くものだけ）
//   |無料取消 |当日消化取消 |無料取消（オーナー権限 yyyy/MM/dd HH:mm）
//   |→<resId>|無料変更 |→<resId>|当日消化変更 |→<resId>|無料変更（オーナー権限 …）  |重複解消
export const NOTE_SUFFIX_RE = /^\|(?:→([A-Za-z0-9_-]{1,64})\|)?(?:無料取消|当日消化取消|無料変更|当日消化変更|重複解消|無料(?:取消|変更)（オーナー権限 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}）)$/;

const B32HEX = '0123456789ABCDEFGHIJKLMNOPQRSTUV';
function base32hex(bytes) {
  let out = '', bits = 0, val = 0;
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32HEX[(val >>> (bits - 5)) & 31]; bits -= 5; }
    val &= 0xff;   // 上位の使い終わったビットを捨てる（ビット数が溢れない）
  }
  if (bits > 0) out += B32HEX[(val << (5 - bits)) & 31];
  return out;
}
/** 'N'/'C' + base32hex(SHA-256(text)) の先頭26字（行番号に依らない移行用の ID・設計69 §3-2）。GAS の _lbResvMigId と同じ値 */
export async function migrationId(prefix, text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return prefix + base32hex(new Uint8Array(d)).slice(0, 26);
}

const trim = (v) => String(v == null ? '' : v).replace(/^\s+|\s+$/g, '');
const isMsInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v > 0;

/** 台帳の行の予約ID（col8 の '|' より前 → col11 → 'N'+ハッシュ）。照合（GAS の _lbResvRowId）と同じ規則 */
export async function ledgerRowId(cells) {
  const rid8 = trim(String(cells[8] == null ? '' : cells[8]).split('|')[0]);
  if (rid8) return rid8;
  const sid = trim(cells[11]);
  if (sid) return sid;
  const start = isMsInt(cells[0]) ? String(cells[0]) : '';
  return migrationId('N', [trim(cells[2]), start, trim(cells[4]), trim(cells[6]), String(cells[10] == null ? '' : cells[10])].join('|'));
}

/**
 * 台帳の1行 → bookings の行。
 *   cells：15列か16列（col0 は GAS が _lbParseResvDate で直したミリ秒・col10 は文字・col15＝session_min・設計92）
 *     ★15要素の行（古い GAS から来た）は16列目が空欄と同じ＝今と同じ長さ
 *   ctx：{ nowMs, sessionMin, trialMin, runId, at }
 *   返り値：{ ok: true, b } ／ { ok: false, code, rid }
 */
export async function ledgerToBooking(cells, ctx) {
  const c = Array.isArray(cells) ? cells : [];
  const rid = await ledgerRowId(c);
  const st = STATUS_TO_D1[trim(c[6])];
  if (!st) return { ok: false, code: 'bad_status', rid };
  const start = c[0];
  if (!isMsInt(start)) return { ok: false, code: 'bad_date', rid };
  const bt = String(c[13] == null ? '' : c[13]);
  const ch = String(c[9] == null ? '' : c[9]);
  const trial = bt.indexOf('体験') >= 0;
  const kind = trial ? 'trial' : (ch === 'transfer' ? 'transfer' : 'normal');
  //   設計92：長さは台帳の16列目（_lbResvLenOf）。空欄は今と同じ（体験＝ctx.trialMin・他＝ctx.sessionMin）、30/60/90 以外は書かない
  const raw15 = c.length > 15 ? c[15] : '';
  const blank15 = raw15 === '' || raw15 == null || String(raw15).trim() === '';
  let sessionMinCol = null, lenMin;
  if (blank15) lenMin = trial ? ctx.trialMin : ctx.sessionMin;
  else {
    const L = _lbResvLenOf(c);
    if (L === null) return { ok: false, code: 'bad_duration', rid };
    lenMin = L; sessionMinCol = L;
  }
  const end = start + lenMin * 60000;
  const attRaw = c[14];
  const att = (attRaw === '' || attRaw == null) ? 1 : Number(attRaw);
  if (att !== 1 && att !== 2) return { ok: false, code: 'bad_attendee', rid };
  const cid = trim(c[2]) || null;
  const tid = trim(c[4]);
  const past = start < ctx.nowMs;
  let occF, occT;
  if (!tid) {
    if (!past) return { ok: false, code: 'no_trainer_future', rid };
    occF = 1; occT = 0;                                   // 担当の無い過去の行＝記録として残す（トレーナーを塞がない）
  } else if (bt.indexOf('オンライン') >= 0) {
    if (!past) return { ok: false, code: 'unknown_occupancy', rid };   // Q5：オンラインの占有は別に設計する＝推測で埋めない
    occF = 0; occT = 1;                                   // 今の GAS：1F に置いてトレーナーだけ塞ぐ
  } else { occF = 1; occT = 1; }
  const raw8 = String(c[8] == null ? '' : c[8]);
  const bar = raw8.indexOf('|');
  let suffix = bar >= 0 ? raw8.slice(bar) : '';
  let changedTo = null, noteOther = false;
  if (suffix) {
    const m = suffix.match(NOTE_SUFFIX_RE);
    if (m) changedTo = m[1] || null;
    else { suffix = '?other'; noteOther = true; }
  }
  const sid = trim(c[11]) || null;
  const s6 = trim(c[6]);
  const b = {
    reservation_id: rid,
    session_id: sid,
    alloc_key: sid || rid,
    customer_id: cid,
    guest_name: cid ? null : (trim(c[1]) || null),
    trainer_id: occT ? tid : '',
    start_at: start,
    end_at: end,
    session_min: sessionMinCol,
    kind,
    book_type: bt,
    attendee_count: att,
    status: st,
    occupies_facility: occF,
    occupies_trainer: occT,
    consumes_quota: (cid && (s6 === 'confirmed' || s6 === 'consumed') && ch !== 'transfer') ? 1 : 0,
    payment_status: 'unknown',
    legacy_derived: 1,
    channel: ch,
    payment_flag: String(c[7] == null ? '' : c[7]),
    note_suffix: suffix,
    changed_to: changedTo,
    recorded_at_raw: String(c[10] == null ? '' : c[10]),
    b1_event_id: trim(c[12]) || null,
    trainer_event_id: null,
    source_calendar_id: null,
    external_event_id: null,
    origin: 'ledger',
    import_run: ctx.runId,
    created_at: ctx.at,
    updated_at: ctx.at,
    write_token: 'import:' + ctx.runId,
  };
  // 担当を塞がない行（過去の担当なし）には予定ID を持たせない
  return { ok: true, b, noteOther };
}

/**
 * カレンダーにだけある予定（未登録客の仮押さえ・ブロック）→ bookings の行（origin='calendar'）。
 *   item：{ kind:'admin_hold'|'block'|'trial', ticket?, calendarId, eventUid, trainerId, startAt, endAt, b1EventId, trainerEventId }
 *   ★タイトル（氏名）は送られてこない＝guest_name は入れない（S3 で決める）
 */
//   ★設計105 改訂5 V-2：kind 'trial'＝招待の予定（券 ID で B1 と担当の予定を1組にしたもの）。行は S3 の trial_hold と同じ形（book_type '体験'・channel 'trial_hold'）
//     券 ID が無い＝trial_no_ticket・B1 の予定が無い＝trial_no_b1・担当が分からない＝no_trainer_future（どれも書かずに数える）
export const TRIAL_TICKET_RE = /^T\d{14}[0-9a-f]{6}$/;
export async function calendarToBooking(item, ctx) {
  const o = item || {};
  const kind = o.kind === 'admin_hold' || o.kind === 'block' || o.kind === 'trial' ? o.kind : null;
  const calId = trim(o.calendarId), uid = trim(o.eventUid);
  if (!kind || !calId || !uid) return { ok: false, code: 'cal_bad', rid: null };
  const rid = await migrationId('C', calId + '|' + uid);
  if (kind === 'trial' && !TRIAL_TICKET_RE.test(trim(o.ticket))) return { ok: false, code: 'trial_no_ticket', rid };
  if (!isMsInt(o.startAt) || !isMsInt(o.endAt) || !(o.endAt > o.startAt)) return { ok: false, code: 'bad_date', rid };
  if (kind === 'trial' && !trim(o.b1EventId)) return { ok: false, code: 'trial_no_b1', rid };
  const tid = trim(o.trainerId);
  if (!tid) return { ok: false, code: 'no_trainer_future', rid };
  const trial = kind === 'trial';
  return { ok: true, b: {
    reservation_id: rid, session_id: null, alloc_key: rid, customer_id: null, guest_name: null,
    trainer_id: tid, start_at: o.startAt, end_at: o.endAt, session_min: null, kind, book_type: trial ? '体験' : '', attendee_count: 1,
    status: 'booked', occupies_facility: 1, occupies_trainer: 1, consumes_quota: 0,
    payment_status: 'unknown', legacy_derived: 1, channel: trial ? 'trial_hold' : kind, payment_flag: '', note_suffix: '', changed_to: null,
    recorded_at_raw: '', b1_event_id: trim(o.b1EventId) || null, trainer_event_id: trim(o.trainerEventId) || null,
    source_calendar_id: null, external_event_id: null, origin: 'calendar', import_run: ctx.runId,
    created_at: ctx.at, updated_at: ctx.at, write_token: 'import:' + ctx.runId,
  } };
}

/** 振替権のシートの行（6列：customer_id, granted_at, expires_at, used_at, source_reservation_id, note）*/
export function tcreditToRow(cells, rowNo, ctx) {
  const c = Array.isArray(cells) ? cells : [];
  const cid = trim(c[0]);
  const src = trim(c[4]);
  const id = src ? 'TC' + src : 'TC_ROW' + rowNo;
  if (!cid || !isMsInt(c[1]) || !isMsInt(c[2]) || c[2] < c[1]) return { ok: false, code: 'tc_bad', rid: id };
  const used = (c[3] === '' || c[3] == null) ? null : (isMsInt(c[3]) ? c[3] : NaN);
  if (Number.isNaN(used)) return { ok: false, code: 'tc_bad', rid: id };
  return { ok: true, r: { credit_id: id, customer_id: cid, granted_at: c[1], expires_at: c[2], used_at: used,
    used_by_rid: null, source_reservation_id: src || null, note: String(c[5] == null ? '' : c[5]),
    origin: 'sheet', import_run: ctx.runId }, noSource: !src };
}

/** キャンセルの記録の行（14列・MODEL §2-3c の見出しの順）*/
const CN_ACTOR = new Set(['customer', 'trainer', 'owner']);
const CN_OUTCOME = new Set(['free', 'consumed', 'owner_free']);
const CN_REASON = new Set(['work', 'family', 'condition', 'other', '']);
const CN_TR = new Set(['trainer_convenience', 'customer_proxy', '']);
const CN_NOTIFIED = new Set(['slot', 'slot+owner_trainer', 'none']);
export function cnoteToRow(cells, rowNo, ctx) {
  const c = Array.isArray(cells) ? cells : [];
  const id = trim(c[0]);
  if (!id) return { ok: false, code: 'cn_no_id', rid: null };   // 2年で識別子を消した行（照合で数える）
  const s = (i) => String(c[i] == null ? '' : c[i]);
  const msOrNull = (v) => (v === '' || v == null) ? null : (isMsInt(v) ? v : NaN);
  const start = msOrNull(c[2]);
  if (!isMsInt(c[1]) || Number.isNaN(start) || !CN_ACTOR.has(s(5)) || !CN_OUTCOME.has(s(6)) || !CN_REASON.has(s(8))
      || !CN_TR.has(s(9)) || !CN_NOTIFIED.has(s(12))) return { ok: false, code: 'cn_bad', rid: id };
  return { ok: true, r: { res_id: id, cancelled_at: c[1], start_at: start, trainer_id: trim(c[3]) || null,
    customer_id: trim(c[4]) || null, actor: s(5), outcome: s(6), transfer: s(7), reason_key: s(8), trainer_reason: s(9),
    note: s(10) === '' ? null : s(10), note_purged_at: s(11), notified: s(12), ids_purged_at: s(13),
    origin: 'sheet', import_run: ctx.runId } };
}

/**
 * 12/1 以降の booked どうしの重なり（施設・トレーナー）を数える（設計69 §3-5 読むだけの段）。
 *   cand：この part の行 [{ b, rowNo }]／existing：D1 に既にある行（別の予約ID）
 *   返り値：{ bad: Set<予約ID>（part の中で書かない行）, shapes: {形: 件数} }
 *   ★どちらが正しいかは決めない＝重なる行は全部書かない（決定0218 Q-C：人が決める）
 *   ★区間の比較は calclass の overlaps（読めない値は「重なる」に倒す）
 */
export function findFutureOverlaps(cand, existing) {
  const live = (b) => b.status === 'booked' && b.start_at >= OVERLAP_FROM_MS;
  const pool = [];
  for (const x of cand) if (live(x.b)) pool.push({ b: x.b, mine: true });
  const candIds = new Set(cand.map((x) => x.b.reservation_id));
  for (const b of existing || []) if (live(b) && !candIds.has(b.reservation_id)) pool.push({ b, mine: false });
  const bad = new Set(), shapes = {};
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i].b, b = pool[j].b;
      if (!pool[i].mine && !pool[j].mine) continue;           // D1 の中どうしは前の回で数え済み
      if (!overlaps(a.start_at, a.end_at, b.start_at, b.end_at)) continue;
      const tr = a.occupies_trainer === 1 && b.occupies_trainer === 1 && a.trainer_id === b.trainer_id;
      const fa = a.occupies_facility === 1 && b.occupies_facility === 1;
      if (!tr && !fa) continue;
      const same = a.start_at === b.start_at && a.end_at === b.end_at;
      const shape = (tr ? 'trainer' : 'facility') + ':' + (same ? 'same_slot' : 'partial')
        + ':' + (a.customer_id && a.customer_id === b.customer_id ? 'same_customer' : 'other')
        + (tr && !fa ? ':no_facility' : '');
      shapes[shape] = (shapes[shape] || 0) + 1;
      if (pool[i].mine) bad.add(a.reservation_id);
      if (pool[j].mine) bad.add(b.reservation_id);
    }
  }
  return { bad, shapes };
}

// bookings の列（INSERT の並び）。順変換が作る物の鍵と同じ
export const BOOKING_COLS = ['reservation_id', 'session_id', 'alloc_key', 'customer_id', 'guest_name', 'trainer_id',
  'start_at', 'end_at', 'session_min', 'kind', 'book_type', 'attendee_count', 'status', 'occupies_facility', 'occupies_trainer',
  'consumes_quota', 'payment_status', 'legacy_derived', 'channel', 'payment_flag', 'note_suffix', 'changed_to',
  'recorded_at_raw', 'b1_event_id', 'trainer_event_id', 'source_calendar_id', 'external_event_id', 'origin',
  'import_run', 'created_at', 'updated_at', 'write_token'];
const UPD_COLS = BOOKING_COLS.filter((k) => k !== 'reservation_id' && k !== 'created_at' && k !== 'origin');
/** ★origin が同じ取り込みの行だけを更新する（worker の行・origin の違う同じIDは上書きしない・B-2・B-11） */
export const BOOKING_UPSERT_SQL = `INSERT INTO bookings (${BOOKING_COLS.join(', ')}) VALUES (${BOOKING_COLS.map(() => '?').join(', ')})
  ON CONFLICT(reservation_id) DO UPDATE SET ${UPD_COLS.map((k) => `${k} = excluded.${k}`).join(', ')}
  WHERE bookings.origin = excluded.origin AND bookings.origin IN ('ledger', 'calendar')`;

export const TC_COLS = ['credit_id', 'customer_id', 'granted_at', 'expires_at', 'used_at', 'used_by_rid', 'source_reservation_id', 'note', 'origin', 'import_run'];
export const TC_UPSERT_SQL = `INSERT INTO booking_transfer_credits (${TC_COLS.join(', ')}) VALUES (${TC_COLS.map(() => '?').join(', ')})
  ON CONFLICT(credit_id) DO UPDATE SET ${TC_COLS.filter((k) => k !== 'credit_id' && k !== 'origin').map((k) => `${k} = excluded.${k}`).join(', ')}
  WHERE booking_transfer_credits.origin = 'sheet'`;
export const CN_COLS = ['res_id', 'cancelled_at', 'start_at', 'trainer_id', 'customer_id', 'actor', 'outcome', 'transfer', 'reason_key',
  'trainer_reason', 'note', 'note_purged_at', 'notified', 'ids_purged_at', 'origin', 'import_run'];
export const CN_UPSERT_SQL = `INSERT INTO booking_cancel_notes (${CN_COLS.join(', ')}) VALUES (${CN_COLS.map(() => '?').join(', ')})
  ON CONFLICT(res_id) DO UPDATE SET ${CN_COLS.filter((k) => k !== 'res_id' && k !== 'origin').map((k) => `${k} = excluded.${k}`).join(', ')}
  WHERE booking_cancel_notes.origin = 'sheet'`;

export const _forTest = { base32hex };
