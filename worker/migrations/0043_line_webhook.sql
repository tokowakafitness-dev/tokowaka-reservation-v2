-- 設計72：公式 LINE の webhook（受け口）を Worker へ（体重の返信を速くする）・2026-11-28
--   ★CREATE IF NOT EXISTS だけ（何度流しても同じ）
--   ★LINE ID・氏名・メッセージの本文・体重の値を置かない（I-LW8）。例外は line_wh_outbox の LINE ID（follow・vac=off・最長24時間）

-- 受付の記録（応答の前に確定・I-LW2）。webhookEventId ごとに1行。3日で消す
CREATE TABLE IF NOT EXISTS line_wh_seen (
  event_id  TEXT PRIMARY KEY,               -- LINE の webhookEventId（仮名の識別子）
  nonce     TEXT NOT NULL UNIQUE,           -- 受付番号（crypto.randomUUID）。この要求が入れた行かを見分ける
  route     TEXT NOT NULL CHECK (route IN ('worker', 'fwd', 'outbox')),
  state     TEXT NOT NULL CHECK (state IN ('open', 'processing', 'done', 'failed', 'lost')),
  reason    TEXT,                           -- 失敗の理由の鍵（固定の語だけ）
  at        INTEGER NOT NULL,               -- 受けた時刻（ms）
  done_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_line_wh_seen_state ON line_wh_seen(state, at);
CREATE INDEX IF NOT EXISTS idx_line_wh_seen_at ON line_wh_seen(at);

-- follow・vac=off の転送待ち（送信権つき・I-LW7）。replyToken は入れない
CREATE TABLE IF NOT EXISTS line_wh_outbox (
  event_id    TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('follow', 'vac_off')),
  ev_json     TEXT NOT NULL,                -- type・source.userId・postback.data・timestamp・webhookEventId だけ
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_at     INTEGER NOT NULL,
  lease_until INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_line_wh_outbox_next ON line_wh_outbox(next_at);

-- オーナーへの警報と開通の知らせ（種類ごとに1行・送信権と送信済みを分ける）
CREATE TABLE IF NOT EXISTS line_wh_alert (
  kind         TEXT PRIMARY KEY CHECK (kind IN ('fwd', 'worker', 'hello1', 'hello2')),
  lease_until  INTEGER,
  last_sent_at INTEGER,
  day          TEXT,
  n_day        INTEGER NOT NULL DEFAULT 0
);

-- 体重を Worker が処理するテスター（GAS が丸ごと入れ替えて送る・customer_id だけ）
CREATE TABLE IF NOT EXISTS line_body_testers (
  customer_id TEXT PRIMARY KEY,
  updated_at  INTEGER NOT NULL
);

-- 二度押し（once:<cid>:<HMAC>）と直接入力の待ち（await:<cid>）。測った値を鍵に置かない
CREATE TABLE IF NOT EXISTS line_body_state (
  k          TEXT PRIMARY KEY,
  v          TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_line_body_state_exp ON line_body_state(expires_at);

-- 日×鍵の数（30日）。時刻の鍵（last_recv_at・cron_last_at）は n に ms を入れる（大きい方を残す）
CREATE TABLE IF NOT EXISTS line_wh_stat (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  n   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
);

-- 速度の計測（GAS の maPerfReport と同じ印・30日）。ID・値を入れない
CREATE TABLE IF NOT EXISTS line_perf_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       INTEGER NOT NULL,
  tag      TEXT NOT NULL,
  start_ms INTEGER,
  marks    TEXT,
  total_ms INTEGER,
  reply_ok INTEGER,
  build    TEXT
);
CREATE INDEX IF NOT EXISTS idx_line_perf_at ON line_perf_log(at);
