-- 設計111 今日のまとめを公式 LINE に1通（2026-12-17）
--   1人1日1行（主キー）＝先に行を取った1回だけが push する（I-SS2）。
--   ★LINE ID・氏名・文面を入れない。顧客ID・回の ID・トレーナーID・状態・理由・HTTP の状態だけ。
--   state：sending（取った）→ sent／failed／skipped／lost（sending のまま10分超・読む口が付ける）
CREATE TABLE IF NOT EXISTS karte_summary_sends (
  customer_id  TEXT NOT NULL,
  session_date TEXT NOT NULL,
  session_id   TEXT NOT NULL,
  trainer_id   TEXT,
  state        TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'failed', 'skipped', 'lost')),
  reason       TEXT,
  http         INTEGER,
  retry_key    TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (customer_id, session_date)
);
CREATE INDEX IF NOT EXISTS idx_karte_summary_sends_created ON karte_summary_sends (created_at);
