-- 設計105 挙がらなかったセット（回数0・「100×0」）（2026-12-15）
--   ★karte_tr_sets（回数 1〜100 の CHECK）には置かない＝自己ベスト・推移・推定1RM・総挙上量・月の1行は karte_tr_sets だけを読む＝触らずに外れる（I-Z1）
--   ★CREATE IF NOT EXISTS だけ（何度流しても同じ・F11）。既存の表に ALTER しない
--   ★set_no は同じ (session_id, ord) の本セットと同じ番号の並び（合わせて1からの連続＝trShape の set_no_seq・I-Z3）
--   ★書くのは Worker の trainingRows だけ（k_addTraining・k_editTraining・k_importDay）。読むのは k_training（loadSessions）・buildMemberKarte（生きた session の id を通してだけ）
--   ★無理やり・ドロップは付かない（I-Z2・Worker が 400）
CREATE TABLE IF NOT EXISTS karte_tr_fails (
  session_id  TEXT NOT NULL REFERENCES karte_tr_sessions(session_id),
  ord         INTEGER NOT NULL CHECK (ord BETWEEN 1 AND 20),
  set_no      INTEGER NOT NULL CHECK (set_no BETWEEN 1 AND 10),
  exercise    TEXT NOT NULL,
  weight_kg   REAL NOT NULL CHECK (weight_kg >= 0 AND weight_kg <= 500),
  assist_reps INTEGER CHECK (assist_reps IS NULL OR (assist_reps BETWEEN 1 AND 100)),
  note        TEXT,
  PRIMARY KEY (session_id, ord, set_no)
);
