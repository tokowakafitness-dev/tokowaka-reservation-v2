-- 設計98：録音・AI の同意を、トレーナーが口頭で確かめて記録する（2026-12-10）
--   ★CREATE … IF NOT EXISTS だけ。ALTER しない（I-CS3・設計44 改訂1 重大1）
--   ★口頭の同意の証拠（追記だけ）：誰が（trainer_id）・いつ（at）・どの版（doc_ver）・取り方（how）・確かめ（confirm）
--     いまの状態は karte_consent_rec（正本は動かさない）・状態の変化は karte_consent_log（method 'staff_verbal'）
--     karte_consent_answers（会員が会員画面で答えた内容）には書かない＝その表の意味を変えない
--   ★中身（氏名・文面・LINE の ID）は持たない
CREATE TABLE IF NOT EXISTS karte_consent_staff (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('rec_ai')),
  how         TEXT NOT NULL CHECK (how IN ('staff_verbal')),
  confirm     TEXT NOT NULL CHECK (confirm IN ('read_aloud')),
  doc_ver     TEXT NOT NULL,
  trainer_id  TEXT NOT NULL,
  at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_karte_consent_staff_cust ON karte_consent_staff (customer_id, at);
