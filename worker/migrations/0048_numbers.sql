-- 設計84 トレーナーの数値タブ・設計85 売上の答え合わせ（2026-12-05）
--   ★CREATE … IF NOT EXISTS だけ＝何度流しても同じ結果。既存の表に触れない（I65 と同じ作法）
--   ★顧客の氏名・LINE ID・顧客 ID の列を持たない（numbers_member_snap だけ customer_id＝増減を数えるため・画面に返さない）

-- 締めた月の明細（billing の numbers_closed のシート → 予約 GAS → /numbers/closed）。1回の POST が1つの回（batch）
CREATE TABLE IF NOT EXISTS numbers_closed_batches (
  month_key       TEXT NOT NULL,             -- 'YYYY-MM'
  batch_id        INTEGER NOT NULL,          -- billing が書いた時刻（ms）＝回の印
  source          TEXT NOT NULL CHECK (source IN ('close','export')),   -- close＝締めの最後に書いた／export＝numbersExportClosed で過去の月を書き出した（確定には使わない）
  billing_version TEXT NOT NULL,
  cutover         TEXT NOT NULL,             -- billing の LB_CUTOVER_MONTH の値（空＝未設定）
  switch_apply    INTEGER NOT NULL CHECK (switch_apply IN (0,1)),   -- LINE 載せ替え（CLOSED の注入）を使ったか
  close_id        TEXT NOT NULL,
  expect_rows     INTEGER NOT NULL,
  complete        INTEGER NOT NULL DEFAULT 0 CHECK (complete IN (0,1)),
  received_at     INTEGER NOT NULL,
  PRIMARY KEY (month_key, batch_id)
);
CREATE TABLE IF NOT EXISTS numbers_closed_rows (
  month_key   TEXT NOT NULL,
  batch_id    INTEGER NOT NULL,
  n           INTEGER NOT NULL,              -- 回の中の並び
  row_kind    TEXT NOT NULL CHECK (row_kind IN ('d','s','r')),   -- d＝明細／s＝店舗のまとめ（type＝normal 等）／r＝紹介報酬（担当ごとの合計）
  key_kind    TEXT NOT NULL CHECK (key_kind IN ('ev','sid','')),  -- 照合の鍵（設計84 §18-5）：ev＝カレンダーの予定 ID／sid＝CLOSED の注入の session_id／''＝鍵なし
  key         TEXT NOT NULL,
  start_at    INTEGER,
  trainer_key TEXT NOT NULL,                 -- 予約 GAS が担当名を trainer_id に置き換えたもの（当たらなければ '?'）
  type        TEXT NOT NULL,
  attendees   INTEGER NOT NULL,
  sale        INTEGER NOT NULL,              -- 明細の単価（売上）・まとめの行は金額
  reward      INTEGER NOT NULL,
  PRIMARY KEY (month_key, batch_id, n)
);

-- 退避用の件数（billing が1時間ごとにカレンダーから数える → 予約 GAS → /numbers/counts）。中身が同じなら印だけ進める
CREATE TABLE IF NOT EXISTS numbers_counts_meta (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  batch_id    INTEGER NOT NULL,              -- 行が入っている回
  fp          TEXT NOT NULL,                 -- 中身の指紋（SHA-256）
  computed_at INTEGER NOT NULL,              -- billing が数えた時刻（印だけのときも進む）
  received_at INTEGER NOT NULL,
  rows        INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS numbers_counts (
  batch_id    INTEGER NOT NULL,
  month_key   TEXT NOT NULL,
  trainer_key TEXT NOT NULL,
  type        TEXT NOT NULL,
  done        INTEGER NOT NULL,
  upcoming    INTEGER NOT NULL,
  same_day    INTEGER NOT NULL,              -- その月の「数えた時刻と同じ日・時刻まで」の済み（前月同日比）
  PRIMARY KEY (batch_id, month_key, trainer_key, type)
);

-- 答え合わせ（締めた月の明細 × reward.js／sales.js）。月×種類（報酬／売上）×担当（'*'＝店舗）
CREATE TABLE IF NOT EXISTS numbers_reconcile (
  month_key        TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('reward','sales')),
  trainer_key      TEXT NOT NULL,
  batch_id         INTEGER NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('ok','blocked')),
  match_n          INTEGER NOT NULL,
  worker_only_n    INTEGER NOT NULL,
  billing_only_n   INTEGER NOT NULL,
  amount_diff_n    INTEGER NOT NULL,
  no_key_n         INTEGER NOT NULL,
  worker_yen       INTEGER NOT NULL,
  billing_yen      INTEGER NOT NULL,
  diff_yen         INTEGER NOT NULL,
  blocked_json     TEXT NOT NULL,            -- 止めている理由と件数（氏名なし）
  first_blocked_at INTEGER,
  last_checked_at  INTEGER NOT NULL,
  resolved_at      INTEGER,
  check_run        TEXT NOT NULL,
  PRIMARY KEY (month_key, kind, trainer_key)
);

-- 担当会員の増減（1日1回の写し）。月初以外は30日で消す
CREATE TABLE IF NOT EXISTS numbers_member_snap (
  day         TEXT NOT NULL,                 -- JST 'YYYY-MM-DD'
  customer_id TEXT NOT NULL,
  trainer_id  TEXT NOT NULL,
  status      TEXT NOT NULL,
  PRIMARY KEY (day, customer_id)
);

-- 倒れた回数と母数（n_* の応答の後に1文の条件付き UPSERT・2,000 で止まる）・書き込みの数（1日の上限）
CREATE TABLE IF NOT EXISTS numbers_stat (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  n   INTEGER NOT NULL,
  PRIMARY KEY (day, key)
);
