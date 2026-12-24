-- 0059：予約の表（bookings）の b1_event_id に索引（設計84 §30・関門② 再々確認・2026-12-24）
--
--   ★契約率の入力（worker/src/lib/calc-inputs.js ratesInputs）が「期間の中の行と同じ b1_event_id を持つ行」を読み、
--     重複を除く鍵の読み（同じ関数の cal.bookingIds）も b1_event_id で引く。0041 の索引（ux_bk_session・ux_bk_alloc_key・
--     ux_bk_external・idx_bk_customer・idx_bk_trainer_win・idx_bk_facility_win）には b1_event_id だけのものが無く、全表を読んでいた
--   ★一意にはしない：同じ予定の行が2つ以上ありうる（変更・取消の古い行。契約率は updated_at の新しい1行だけを数える＝I-NUM26）
--   ★何度流しても同じ（IF NOT EXISTS）。bookings は schema.sql に無い表なので索引はここだけに置く
CREATE INDEX IF NOT EXISTS idx_bk_b1_event ON bookings(b1_event_id);
