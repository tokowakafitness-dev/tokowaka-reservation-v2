// 設計90 §9-2：体験の数（純粋関数・D1・時計・環境を読まない）
//   月 × 切り方（流入元｜担当｜紹介者）で：体験・来た・来なかった・未入力・予定（まだ先）・入会・検討中・見送り（理由別・1件に複数あれば各理由に1ずつ）・結果の未入力・未結合・人数
//   ★判定できないものは推定で埋めない（I-TRI6）：未入力は「未入力」、結べない契約は「未結合」、経路の分からない行は source='unknown' のまま
//   ★体験の母数＝取り消し（attended='cancelled'）を除いた行。取り消しは別に数える
//   ★basis ごとの内訳も返す（段1〜3 は全部 'none'）

const JST = 9 * 3600000;
export const monthOf = (ms) => new Date(Number(ms) + JST).toISOString().slice(0, 7);

function blank() {
  return { trials: 0, came: 0, noshow: 0, unentered: 0, upcoming: 0, cancelled: 0, joined: 0, considering: 0, declined: 0,
    outcomeUnentered: 0, unlinked: 0, persons: 0, reasons: {}, basis: {} };
}

/**
 * rows：D1 の trial_log の行（必要な列だけ）・monthKey：'YYYY-MM'・nowMs：今（未入力と予定を分けるため）
 *   返り値 { month, total, by: { source: {値: 数}, trainer: {...}, referrer: {...} } }
 */
export function trialNumbers(rows, monthKey, nowMs) {
  const total = blank(), by = { source: {}, trainer: {}, referrer: {} }, persons = { total: new Set() };
  let excluded = 0, notTrial = 0;   // 設計120：対象外（体験報酬なし）＝体験の数字に入れず件数だけ・体験ではない（タグ not_trial）は別に数える
  const add = (o, r) => {
    if (r.attended === 'cancelled') { o.cancelled++; return; }
    o.trials++;
    o.basis[r.basis || 'none'] = (o.basis[r.basis || 'none'] || 0) + 1;
    if (r.attended === 'yes') {
      o.came++;
      if (r.outcome === 'joined') o.joined++;
      else if (r.outcome === 'considering') o.considering++;
      else if (r.outcome === 'declined') {
        o.declined++;
        //   理由は複数（'price,other'）。1件が2つ選べば両方に1ずつ＝理由の合計は見送りの件数より多くなりうる（画面は「見送り n 件・重ねて数える」）
        const ks = [...new Set(String(r.decline_reason || '').split(',').map((x) => x.trim()).filter(Boolean))];
        if (!ks.length) ks.push('?');
        for (const k of ks) o.reasons[k] = (o.reasons[k] || 0) + 1;
      }
      else o.outcomeUnentered++;
    } else if (r.attended === 'no') o.noshow++;
    else if (Number(r.start_at) > nowMs) o.upcoming++;
    else o.unentered++;
    if (r.link_state === 'ambiguous') o.unlinked++;
  };
  for (const r of rows || []) {
    if (monthOf(r.start_at) !== monthKey) continue;
    if (String(r.tag || '') === 'not_trial') { notTrial++; continue; }
    if (String(r.scope || '') === 'excluded') { excluded++; continue; }
    add(total, r);
    if (r.attended !== 'cancelled' && r.person_key) persons.total.add(r.person_key);
    for (const [dim, col] of [['source', 'source'], ['trainer', 'trainer_id'], ['referrer', 'referrer_id']]) {
      const k = String(r[col] || '') || (dim === 'referrer' ? '-' : '?');
      const o = by[dim][k] || (by[dim][k] = blank());
      add(o, r);
      const pk = dim + '|' + k;
      if (!persons[pk]) persons[pk] = new Set();
      if (r.attended !== 'cancelled' && r.person_key) persons[pk].add(r.person_key);
    }
  }
  total.persons = persons.total.size;
  for (const dim of Object.keys(by)) for (const k of Object.keys(by[dim])) by[dim][k].persons = (persons[dim + '|' + k] || new Set()).size;
  return { month: monthKey, total, by, excluded, notTrial };
}
