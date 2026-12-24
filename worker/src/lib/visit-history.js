// 来店の履歴（2026-12-22 オーナー決定・設計117）。トレーナー・オーナーの「お客様の詳細」のいちばん下。
//   ★読むだけ。数え方の決まりはこのファイルの1か所（GAS の写し gas/LineBooking.js の _lbVh* は1文字も違わない形で同じ規則＝visit-history.test.js が突き合わせる）。
//
//   来店      … D1 の写し status 'booked'（台帳 confirmed）で、開始が今より前
//   当日取消  … status 'consumed'（台帳 consumed＝前日17時以降の取消・消化あり）。回数には数えず一覧に「当日取消」で出す
//   出さない  … 'cancelled'（無料の取消）・'changed'（変更前の予約）
//   ★会員本人の「これまでの記録」（compatMyReservations・GAS getMyReservations）と同じ分け方（MODEL §4）
//
//   月は日本時間。回数は今月・先月・先々月の3つ。一覧は「3か月前の同じ日（その月に無ければ月末）の0時」から。
//   当日取消を数えるかの既定（数えない）は VH_COUNT_SAMEDAY の1か所で変える。

export const VH_COUNT_SAMEDAY = false;   // オーナー未回答の既定（CEO の勧め）：当日取消は回数に入れない
export const VH_MAX_ITEMS = 200;          // 3か月で週3回でも約40件。壊れた写しで応答が膨らまない上限
const JST = 9 * 3600 * 1000;

const p2 = (n) => String(n).padStart(2, '0');

/** 今の時刻から、数える3か月の鍵（新しい順）と一覧の下限（epoch ms）を決める。TZ に依らない */
export function vhBounds(nowMs) {
  const d = new Date(nowMs + JST);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  const months = [];
  for (let k = 0; k < 3; k++) {
    const t = new Date(Date.UTC(y, m - k, 1));
    months.push(t.getUTCFullYear() + '-' + p2(t.getUTCMonth() + 1));
  }
  const last = new Date(Date.UTC(y, m - 2, 0)).getUTCDate();   // 3か月前の月の日数
  const fromMs = Date.UTC(y, m - 3, Math.min(day, last)) - JST;
  return { months, fromMs };
}

/** epoch ms → 日本時間の 'YYYY-MM' */
export function vhMonthKey(ms) {
  const d = new Date(ms + JST);
  return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1);
}

/** D1 の status → 'visit' | 'sameday' | null（出さない） */
export function vhKind(status, startMs, nowMs) {
  if (status === 'booked') return startMs < nowMs ? 'visit' : null;
  if (status === 'consumed') return 'sameday';
  return null;
}

/** 名簿の表示名から姓（最初の空白の前）。空白が無ければ全体 */
export function vhSurname(name) {
  const s = String(name || '').replace(/^[\s　]+|[\s　]+$/g, '');
  return s.split(/[\s　]+/)[0] || '';
}

/**
 * rows: [{ start_at, status, trainer_id }]（その会員の行だけ）
 * nameOf: trainer_id → 表示名
 * label: (ms) => 'M月d日(曜) HH:mm'
 * 返す形：{ counts: [{ month, n }]×3（今月→先々月）, items: [{ dateLabel, trainerName, kind }]（新しい順）, more }
 *   ★顧客の氏名・予約 ID・会員 ID を返さない
 */
export function buildVisitHistory(rows, nameOf, nowMs, label) {
  const { months, fromMs } = vhBounds(nowMs);
  const n = {};
  months.forEach((k) => { n[k] = 0; });
  const all = [];
  for (const r of rows || []) {
    const s = Number(r.start_at);
    if (!Number.isFinite(s) || s < fromMs) continue;
    const kind = vhKind(String(r.status || ''), s, nowMs);
    if (!kind) continue;
    if (kind === 'visit' || VH_COUNT_SAMEDAY) {
      const k = vhMonthKey(s);
      if (k in n) n[k]++;
    }
    all.push({ s, kind, tid: String(r.trainer_id || '') });
  }
  all.sort((a, b) => b.s - a.s);
  const items = all.slice(0, VH_MAX_ITEMS).map((x) => ({
    dateLabel: label(x.s),
    trainerName: vhSurname(nameOf[x.tid] || ''),
    kind: x.kind,
  }));
  return { counts: months.map((k) => ({ month: k, n: n[k] })), items, more: all.length > VH_MAX_ITEMS };
}
