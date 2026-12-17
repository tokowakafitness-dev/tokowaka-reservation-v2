// 設計105 S3：操作ID（booking_ops）の段と照会・墓標（§2-3・§4-1「op の段」）
//   ★booking_ops の1行が1つの op。result_json の phase が段：
//     confirmed（確定の batch が通った・GAS のカレンダーの判定はまだ）→ committed（顧客に「取れた」と出してよい）
//     confirmed → voided（GAS か拾い役が取り消した）／confirmed → needs_owner（拾い役が決められない）
//     settled（墓標：画面が「取れていない」を確定させるために置いた行。確定の行ではない）
//   ★段の遷移は confirmed からだけ（committed・voided・settled からはどこへも行かない）
//   ★ここは読み書きの SQL と判定だけ。窓口は routes/resv.js

export const PHASES = ['confirmed', 'committed', 'voided', 'needs_owner', 'settled'];
export const OP_ID_RE = /^[A-Za-z0-9:#_-]{8,80}$/;   // 画面の UUID v4・GAS の 'G'+UUID・自動予約の 'A'… を含む

/** result_json から段を読む。読めない・知らない段は null（＝判定できない） */
export function phaseOf(resultJson) {
  try {
    const p = JSON.parse(String(resultJson)).phase;
    return PHASES.includes(p) ? p : null;
  } catch (_) { return null; }
}

/**
 * 画面への照会の答え（§2-3・§4-5）。row＝booking_ops の行か null
 *   done＝committed だけ／not_done＝行が無い・voided・settled／pending＝confirmed・needs_owner／unknown＝段が読めない
 *   ★行が無いことを not_done と答えるのは、settle を置いた後だけ（呼び手が置く）。置く前の「無い」は none
 */
export function opStateOf(row) {
  if (!row) return 'none';
  const ph = phaseOf(row.result_json);
  if (ph === 'committed') return 'done';
  if (ph === 'voided' || ph === 'settled') return 'not_done';
  if (ph === 'confirmed' || ph === 'needs_owner') return 'pending';
  return 'unknown';
}

/** 墓標を置く文（行が無いときだけ入る）。後から来た確定は主キーで当たり batch ごと戻る＝OP_REUSED
 *  ★truth が d1 のときだけ入る（同じ1文の中で見る＝読んだ後の切り替えとすれ違わない）。ledger の間は何も書かない（2026-12-17・Worker を先に出す条件） */
export function settleStatement(opId, now) {
  return ['INSERT OR IGNORE INTO booking_ops (op_id, op_kind, actor, customer_id, primary_rid, request_hash, result_json, created_at) '
        + "SELECT ?1, 'settle', 'customer', NULL, '', 'settle', ?2, ?3 WHERE (SELECT truth FROM booking_meta WHERE id = 1) = 'd1'",
          [opId, JSON.stringify({ code: 'SETTLED', phase: 'settled' }), now]];
}

/**
 * 確定の入口の判定（§2-3「墓標と確定がすれ違わないこと」）。row＝読んだ booking_ops の行か null
 *   none＝batch を作ってよい／same＝同じ中身の再送＝元の結果を返す／reused＝中身が違う（墓標を含む）＝OP_REUSED
 */
export function entryVerdict(row, requestHash) {
  if (!row) return 'none';
  return String(row.request_hash) === String(requestHash) ? 'same' : 'reused';
}

/** 1行を読む */
export async function readOp(env, opId) {
  return env.DB.prepare('SELECT op_id, op_kind, customer_id, primary_rid, request_hash, result_json, created_at FROM booking_ops WHERE op_id = ?')
    .bind(opId).first();
}
