// 会員に見せるセットのメモ・種目のメモ（設計78・2026-12-03 オーナー回答 Q1）
//
//   ★会員カルテ（buildMemberKarte＝本人とお客様の見え方の両方・I-M7）のメモはこのファイルだけが読む。
//     member-karte.js 本体はメモの列を読まない（member-karte.test.js 5-2）。
//   ★倒れる向き：出すのは karte_tr_note_at に時刻があり、その時刻が MEMBER_SET_NOTE_SINCE 以後の文だけ。
//     切り替えの日時が未設定・形が不正＝null＝1件も出さない（SQL も出さない）。
//     時刻の行が無い文（切り替え前に書いた・過去分の取り込み・古い画面から送った）は出さない。
//   ★SQL は必ず karte_tr_note_at と INNER JOIN し、written_at >= ? を付ける（member-set-remark.test.js がソースを見る）。

//   受ける形は日本時間を明示したものだけ（タイムゾーンの取り違えで早く開かない）
const SINCE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?\+09:00$/;

/** MEMBER_SET_NOTE_SINCE → ミリ秒。未設定・形が違う・実在しない日時は null（＝出さない） */
export function memberSetNoteSince(env) {
  const raw = String((env && env.MEMBER_SET_NOTE_SINCE) || '').trim();
  const m = SINCE_RE.exec(raw);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] || '00'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h - 9, mi, s);
  const back = new Date(ms + 9 * 3600 * 1000);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;   // 2/30 等
  return ms;
}

/** いま書いたメモが（公開されたら）会員に見えるか＝トレーナー画面の「お客様に見えます」と、保存の時刻を付けるかの判定 */
export function setNoteMemberNow(env, nowMs) {
  const since = memberSetNoteSince(env);
  return since != null && Number(nowMs) >= since;
}

/**
 * 会員に出してよいメモを refs の obj.remark に付ける。refs：[{ sid, ord, setNo（0＝種目のメモ）, obj }]
 *   出さないときは鍵を付けない（null も付けない）
 *   ★鍵の名前は remark（note にしない）：会員への応答は perms.js の redact が 'note' の鍵を落とす（他人の連絡先の守り）。その守りは弱めない
 */
export async function attachMemberSetNotes(db, env, refs) {
  const since = memberSetNoteSince(env);
  if (since == null || !refs || !refs.length) return;
  const ids = [...new Set(refs.map((r) => r.sid))];
  const ph = ids.map(() => '?').join(',');
  const r = await db.prepare(
    `SELECT a.session_id, a.ord, a.set_no, t.note AS txt
       FROM karte_tr_note_at a
       JOIN karte_tr_set_ext e ON e.session_id = a.session_id AND e.ord = a.ord
       JOIN karte_tr_sets t ON t.set_id = e.set_id AND t.session_id = a.session_id AND t.set_no = a.set_no
      WHERE a.session_id IN (${ph}) AND a.set_no >= 1 AND a.written_at >= ? AND t.note IS NOT NULL
     UNION ALL
     SELECT a.session_id, a.ord, a.set_no, f.note AS txt
       FROM karte_tr_note_at a
       JOIN karte_tr_fails f ON f.session_id = a.session_id AND f.ord = a.ord AND f.set_no = a.set_no
      WHERE a.session_id IN (${ph}) AND a.set_no >= 1 AND a.written_at >= ? AND f.note IS NOT NULL
     UNION ALL
     SELECT a.session_id, a.ord, a.set_no, n.note AS txt
       FROM karte_tr_note_at a
       JOIN karte_tr_ex_notes n ON n.session_id = a.session_id AND n.ord = a.ord
      WHERE a.session_id IN (${ph}) AND a.set_no = 0 AND a.written_at >= ?`
  ).bind(...ids, since, ...ids, since, ...ids, since).all();   // 設計105：挙がらなかったセットの文（karte_tr_fails）も本セットと同じ扱い
  const by = {};
  for (const x of ((r && r.results) || [])) {
    const t = x.txt == null ? '' : String(x.txt).trim();
    if (t) by[`${x.session_id}\u0000${x.ord}\u0000${x.set_no}`] = t;
  }
  for (const ref of refs) {
    const t = by[`${ref.sid}\u0000${ref.ord}\u0000${ref.setNo}`];
    if (t) ref.obj.remark = t;
  }
}

/**
 * 設計103：直す画面のための、その回でいまお客様に出ている文の位置（"ord:set_no"・0＝種目のメモ）。
 *   切り替えの日時が無効なら空の配列（＝どの文も出ていない）。中身（文）は返さない＝トレーナーの k_training がもう返している
 */
export async function shownNoteKeys(db, env, sid) {
  const since = memberSetNoteSince(env);
  if (since == null) return [];
  const r = await db.prepare(`SELECT ord, set_no FROM karte_tr_note_at WHERE session_id = ? AND written_at >= ?`).bind(String(sid), since).all();
  return ((r && r.results) || []).map((x) => `${Number(x.ord)}:${Number(x.set_no)}`).sort();
}
