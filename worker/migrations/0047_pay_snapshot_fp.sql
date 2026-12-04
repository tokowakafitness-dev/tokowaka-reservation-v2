-- 設計75 §16（2026-12-04）：支払いの写しの中身の指紋。同じ中身なら行を入れ直さず印だけ進める（D1 の書き込み枠のため）
--   ★NULL 可。既存の回は NULL＝一致しない＝最初の1回は今までどおり入れ直す（指紋を消す手順は要らない）
ALTER TABLE pay_snapshot_batches ADD COLUMN fp TEXT;
