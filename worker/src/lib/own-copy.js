// 設計69 S2 ⑥：自分が書いた予定（GAS が予約のために書いた [RESERVED]／✅）を、カレンダーの埋まりから外すかの判定
//
//   ★外す判断はここだけ（B-7）。印（src_rid）があるだけでは外さない。
//     予約の行（bookings）があり、保存した予定ID・時刻・トレーナーが全部一致したときだけ外す。
//     判定できない（行が無い・ID が違う・時間が違う・値が壊れている）は「埋まりのまま」＝安全側（MODEL §0）。
//   ★S2 では顧客・トレーナーの経路から呼ばない。呼ぶのは比べる窓口 /resv/owncopy-status だけ（件数を数える）。
//     S3 の確定の重なりの判定がこれを使う（設計69 §10-9）。

import { readCalendar } from './calread.js';
import { CAL_ROLE } from './calclass.js';

export const SRC_RID_RE = /^[A-Za-z0-9_]{1,64}$/;

/** 予定ID の表現をそろえる（calendar_events 側だけ末尾の '#開始ms' を外す・'@google.com' の有無をそろえる） */
export function normEventId(id, fromCalendarEvents) {
  if (id == null) return '';
  let s = String(id).trim();
  if (fromCalendarEvents) s = s.replace(/#\d+$/, '');
  s = s.replace(/@google\.com$/, '');
  return s;
}

const isMs = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;

/**
 * ev：readCalendar の予定（srcRid つき）／booking：bookings の行（src_rid と同じ reservation_id・無ければ null）
 * 返り値：{ drop: boolean, why: 'none'|'own'|'own_unknown'|'own_mismatch'|'own_bad' }
 */
export function ownCopyVerdict(ev, booking) {
  const e = ev || {};
  if (e.srcRid == null) return { drop: false, why: 'none' };                       // 印なし＝人の予定・古い予定
  if (!SRC_RID_RE.test(String(e.srcRid)) || !isMs(e.startAt) || !isMs(e.endAt)) return { drop: false, why: 'own_bad' };
  if (!booking) return { drop: false, why: 'own_unknown' };
  const b = booking;
  if (String(b.reservation_id) !== String(e.srcRid)) return { drop: false, why: 'own_mismatch' };
  let saved = null;
  if (e.role === CAL_ROLE.CAPACITY_B1) saved = b.b1_event_id;
  else if (e.role === CAL_ROLE.TRAINER) saved = b.trainer_event_id;
  else return { drop: false, why: 'own_mismatch' };                                   // 1F 等は当社の印の対象外
  if (saved == null || String(saved) === '') return { drop: false, why: 'own_unknown' };   // 取り込んだ古い行で予定ID を拾えなかった
  if (normEventId(e.eventId, true) !== normEventId(saved, false)) return { drop: false, why: 'own_mismatch' };
  if (Number(b.start_at) !== e.startAt || Number(b.end_at) !== e.endAt) return { drop: false, why: 'own_mismatch' };
  if (e.role === CAL_ROLE.TRAINER) {
    if (Number(b.occupies_trainer) !== 1 || String(b.trainer_id) !== String(e.trainerId == null ? '' : e.trainerId)) return { drop: false, why: 'own_mismatch' };
  } else if (Number(b.occupies_facility) !== 1) return { drop: false, why: 'own_mismatch' };
  return { drop: true, why: 'own' };
}

/**
 * readCalendar の結果から、自分が書いた予定を外して返す（全部の読み手が readCalendar を通る原則のまま）。
 *   ★bookings が読めない・D1 の読みが失敗したら usable:false（外さない・「分からない」を「空き」にしない）
 *   返り値：readCalendar の形 ＋ { dropped, counts }
 */
export async function readCalendarWithoutOwn(env, opts) {
  const cal = await readCalendar(env, opts);
  if (!cal.usable) return cal;
  const ids = [...new Set(cal.events.filter((e) => e.srcRid != null && SRC_RID_RE.test(String(e.srcRid))).map((e) => String(e.srcRid)))];
  const byId = new Map();
  try {
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      const r = await env.DB.prepare(
        `SELECT reservation_id, trainer_id, start_at, end_at, occupies_facility, occupies_trainer, b1_event_id, trainer_event_id, status
           FROM bookings WHERE reservation_id IN (${part.map(() => '?').join(',')})`
      ).bind(...part).all();
      for (const b of (r && r.results) || []) byId.set(String(b.reservation_id), b);
    }
  } catch (_) {
    return { usable: false, reason: 'own_read_failed', generation: cal.generation };
  }
  const counts = { own: 0, none: 0, own_unknown: 0, own_mismatch: 0, own_bad: 0, untagged_reserved: 0 };
  const events = [];
  for (const e of cal.events) {
    const v = ownCopyVerdict(e, e.srcRid == null ? null : (byId.get(String(e.srcRid)) || null));
    counts[v.why]++;
    if (v.why === 'none' && (e.reason === 'reserved' || e.reason === 'room')) counts.untagged_reserved++;
    if (!v.drop) events.push(e);
  }
  return Object.assign({}, cal, { events, dropped: counts.own, counts });
}
