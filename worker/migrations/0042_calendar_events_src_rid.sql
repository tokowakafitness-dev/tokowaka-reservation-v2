-- 設計69 S2 ⑥：自分が書いた予定の印（予定のタグ lbResId の値）。NULL＝印なし＝人の予定として扱う（埋まりのまま）
--   ★既定値を入れない（MODEL §8）。NULL が安全側。
--   ★0041 と分ける：ALTER は再実行で「列が既にある」で落ちる。落ちても 0041 の表は残る。
--     適用はワークフローが1ファイルずつ schema_migrations に記録してから次へ進む（worker-deploy.yml）。
ALTER TABLE calendar_events ADD COLUMN src_rid TEXT;
