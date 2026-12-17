-- 設計105 S3：予約の正本を D1 へ切り替えるための列（2026-12-17）
--   ★ALTER の ADD COLUMN を1文ずつ・既定値なし（既存の行は NULL＝今と同じ）。schema_migrations で1回だけ流れる
--   ★表は新しく作らない（墓標は booking_ops の行・設計105 §7）
--
-- ① 見張り PENDING：同じ会員の別の op が confirmed／needs_owner のまま残っていれば確定の batch を戻す（§4-1「確認中の会員は次の確定を受けない」）
--     行は1つも入らない（他の見張りの列と同じ作法）。応答のコードは PREVIOUS_PENDING
ALTER TABLE booking_guard ADD COLUMN pending INTEGER CONSTRAINT BOOKING_GUARD_PENDING CHECK (pending IS NULL);
-- ② 切り替えの回（§2-2 ⑤）。切り替えのコマンドが①で登録し、/resv/truth {to:'d1'} は同じ回の要求だけを受ける。NULL＝登録されていない
ALTER TABLE booking_meta ADD COLUMN cutover_run TEXT;
-- ★体験の券（設計90 の entry_tickets）は GAS のシートで D1 の表ではない＝D1 の reservation_id の列は GAS のシート側に足す（設計105 §3-3・§7 の訂正）
