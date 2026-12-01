-- 設計72 段C（改訂10〜24）：公式 LINE の体重を会員全員へ・2026-12-01
--   ★LINE ID・氏名・本文・体重の値を置かない（I-LW8）。LINE ID は HMAC の印（line_mac）だけ

-- 統合のときの体の記録の付け替え（I-LW14）。統合の関数が書き換えの前に積み、5分ごとの見回りが条件を確かめてから移す
CREATE TABLE IF NOT EXISTS body_reassign_queue (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  from_cid   TEXT NOT NULL,
  to_cid     TEXT NOT NULL,
  mode       TEXT NOT NULL DEFAULT 'all' CHECK (mode = 'all'),
  kind       TEXT NOT NULL CHECK (kind IN ('link', 'members')),
  line_mac   TEXT NOT NULL DEFAULT '',
  state      TEXT NOT NULL CHECK (state IN ('open', 'done', 'cancelled')),
  token      TEXT,
  moved      INTEGER,
  created_at INTEGER NOT NULL,
  done_at    INTEGER,
  CHECK (from_cid <> to_cid)
);
-- 開いている依頼は (from, to, mode) で1行だけ（done の後の依頼は新しい行・§26）
CREATE UNIQUE INDEX IF NOT EXISTS uq_body_reassign_open ON body_reassign_queue (from_cid, to_cid, mode) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS idx_body_reassign_from ON body_reassign_queue (from_cid, mode, state);
CREATE INDEX IF NOT EXISTS idx_body_reassign_state ON body_reassign_queue (state, id);

-- 書く瞬間の紐付けの見張り（I-LW11）と付け替えの見張り（I-LW14）。1行入ると batch ごと巻き戻る（karte_guard と同じ仕組み）
--   ★既存の表に ALTER しない（何度流しても同じ）
CREATE TABLE IF NOT EXISTS line_guard (
  line INTEGER CONSTRAINT KARTE_GUARD_LINE CHECK (line IS NULL)
);
