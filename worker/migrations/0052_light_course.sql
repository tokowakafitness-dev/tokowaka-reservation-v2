-- 設計92 ライトコース（30分）（2026-12-11）
--   ① bookings.session_min：台帳 line_reservations の16列目（押さえた長さ 30/60/90）。NULL＝台帳が空欄（列を足す前の行＝今と同じ60・体験90）
--     ★0047 と同じく ALTER の ADD COLUMN（NULL 可・既定なし＝既存の行は NULL＝今と同じ）。schema_migrations で1回だけ流れる
--     ★書くのは取り込み（/resv/import の ledgerToBooking）だけ。読むのは逆変換 ledgerRowFromBooking（照合・作り直しの入力）
--   ② light_stat：会員の枠の選び分けで倒れた回数と母数（numbers_stat と同じ形・1日1鍵 2,000 で止まる・30日で消す）
--     ★鍵は固定の語（w:*）と数だけ。氏名・顧客ID を持たない
ALTER TABLE bookings ADD COLUMN session_min INTEGER;
CREATE TABLE IF NOT EXISTS light_stat (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  n   INTEGER NOT NULL,
  PRIMARY KEY (day, key)
);
