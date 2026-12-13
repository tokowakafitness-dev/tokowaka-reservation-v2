-- 経営ダッシュボードの集計の口の記録（会社の設計 mgmt-dashboard/DESIGN.md §3-2-1・§3-2-6・2026-12-11）
--   ★時刻・道（rpc／http）・本当の理由・行数・時間だけ。鍵・範囲の値・エラーの文・SQL・個人情報は書かない
--   ★鍵が通った後の呼び出しだけを書く（鍵の前の off・unavailable・denied は D1 に触らない＝外から書き込みを増やさせない）
--   ★reason に CHECK を付けない（新しい値を弾いて記録が落ちるのを避ける・0022 と同じ考え）。語はコードの MX_REASONS＋'ok'
CREATE TABLE IF NOT EXISTS mgmt_export_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         INTEGER NOT NULL,
  via        TEXT NOT NULL,
  reason     TEXT NOT NULL,
  rows       INTEGER,
  d1_ms      INTEGER,
  elapsed_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mgmt_export_log_at ON mgmt_export_log (at);
