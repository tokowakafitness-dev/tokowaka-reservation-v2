-- 設計78：セットのメモ・種目のメモを書いた（直した）時刻（2026-12-03）
--   ★会員に出すのは written_at >= MEMBER_SET_NOTE_SINCE の文だけ。行が無い文（切り替え前・取り込み・古い画面から）は出さない
--   ★既存の表に ALTER しない。CREATE … IF NOT EXISTS だけ＝何度流しても同じ結果（0029・0039 と同じ）
--   ★set_no = 0 は種目のメモ（karte_tr_ex_notes）。1〜10 はセットのメモ（karte_tr_sets.note・新しい形の回の (ord, set_no)）
--   ★書くのは Worker の trainingRows だけ（k_addTraining・k_editTraining。k_importDay は書かない）
--   ★読むのは member-set-note.js だけ（会員カルテ・お客様の見え方）
CREATE TABLE IF NOT EXISTS karte_tr_note_at (
  session_id TEXT NOT NULL,
  ord        INTEGER NOT NULL CHECK (ord BETWEEN 1 AND 20),
  set_no     INTEGER NOT NULL CHECK (set_no BETWEEN 0 AND 10),
  written_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, ord, set_no)
);
