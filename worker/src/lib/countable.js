// 設計84 §18-2・§19-3：計上対象の規則（billing と Worker で1つ）
//
//   countable(row)                       … D1 の bookings の1行を分類する（純粋）
//   reconcileCountable(calRows, d1Rows)  … billing の明細（カレンダー・締めの記録）と D1 の行を鍵で突き合わせる（純粋）
//
//   ★仕様の表は worker/test/fixtures/countable-cases.json（正）。billing の写しと中身のハッシュで一致を確かめる（§20-3・§21-4）
//   ★時刻と担当では結ばない（I-NUM13）。鍵＝カレンダーの予定 ID（b1_event_id／external_event_id）か session_id だけ
//   ★判定できない行は 'unknown'（計上するとも、しないとも言わない）＝その月の金額を確定に使わない（I-NUM12）

// billing の CONTENT_TYPES と同じ並び（'[RESERVED]体験' は '体験' に寄せる）
export const COUNT_TYPES = ['通常', 'モニター', 'チケット', 'ペア', '振替', 'レンタル', '招待', '体験', 'HPB体験'];

const trim = (v) => String(v == null ? '' : v).replace(/^[\s　]+|[\s　]+$/g, '');

/** 1行の種別（COUNT_TYPES のどれか）／分からなければ '' */
export function countType(row) {
  const r = row || {};
  if (r.kind === 'transfer') return '振替';
  const bt = trim(r.book_type).replace(/^\[RESERVED\]\s*/, '');
  if (bt.indexOf('体験') >= 0) return /HPB/i.test(bt) ? 'HPB体験' : '体験';
  if (r.kind === 'trial') return '体験';
  return COUNT_TYPES.indexOf(bt) >= 0 ? bt : '';
}

/**
 * D1 の1行を分類する。
 *   返り値 { verdict: 'count'|'skip'|'unknown', type, reason }
 *   count   … 計上する（booked＝予約どおり／consumed＝当日キャンセルの消化）
 *   skip    … 計上しない（取消・変更・ブロック）
 *   unknown … 判定できない（種別が読めない・状態が知らない値）
 */
export function countable(row) {
  const r = row || {};
  const st = String(r.status || '');
  if (st === 'cancelled' || st === 'changed') return { verdict: 'skip', type: '', reason: 'cancelled' };
  if (r.kind === 'block') return { verdict: 'skip', type: '', reason: 'block' };
  if (st !== 'booked' && st !== 'consumed') return { verdict: 'unknown', type: '', reason: 'bad_status' };
  const type = countType(r);
  if (!type) return { verdict: 'unknown', type: '', reason: 'type_unknown' };
  return { verdict: 'count', type, reason: '' };
}

/** D1 の行が持つ鍵（予定 ID・session_id）の一覧 */
function keysOf(b) {
  const out = [];
  if (b.b1_event_id) out.push('ev:' + b.b1_event_id);
  if (b.external_event_id) out.push('ev:' + b.external_event_id);
  if (b.session_id) out.push('sid:' + b.session_id);
  return out;
}

/**
 * billing の明細（calRows：{ id, key_kind: 'ev'|'sid'|'', key }）と D1 の行（d1Rows）を突き合わせる。
 *   ★calRows は billing が計上した行だけ（billing は計上しない行を明細に書かない）
 *   ★d1Rows はその月の範囲の行（呼ぶ側が start_at で絞る）
 *   返り値 { match: [[cal, d1]], calendar_only: [cal], ledger_only: [d1], not_imported: [cal], no_key: [cal], unknown: [cal] }
 */
export function reconcileCountable(calRows, d1Rows) {
  const idx = new Map();
  for (const b of (d1Rows || [])) for (const k of keysOf(b)) if (!idx.has(k)) idx.set(k, b);
  const used = new Set();
  const out = { match: [], calendar_only: [], ledger_only: [], not_imported: [], no_key: [], unknown: [] };
  for (const c of (calRows || [])) {
    const kk = c && (c.key_kind === 'ev' || c.key_kind === 'sid') && trim(c.key) ? c.key_kind + ':' + trim(c.key) : '';
    if (!kk) { out.no_key.push(c); continue; }
    const b = idx.get(kk);
    if (!b) { out.not_imported.push(c); continue; }
    if (used.has(b)) { out.not_imported.push(c); continue; }   // 同じ D1 の行に2つ目の明細は結ばない（重複した明細）
    used.add(b);
    const v = countable(b).verdict;
    if (v === 'count') out.match.push([c, b]);
    else if (v === 'skip') out.calendar_only.push(c);
    else out.unknown.push(c);
  }
  for (const b of (d1Rows || [])) {
    if (used.has(b)) continue;
    if (countable(b).verdict === 'count') out.ledger_only.push(b);
  }
  return out;
}
