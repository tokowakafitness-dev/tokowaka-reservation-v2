-- 設計120（2026-12-26 オーナー決定）：体験の種別のタグ（tag）と、お客様がどこから来たか（channel）を D1 へ
--   tag：''／lp／hpb／other（体験報酬あり）・referral／invite／counseling（なし）・not_trial（体験ではない）。scope はタグから作る値（0060）
--   channel：''／lp／hpb／referral／manual／calendar／unknown（設計120 段A-3 で後に回した分）
--   ★ADD COLUMN は表の末尾（scope の後）に付く＝trialSchemaOk の TRIAL_SCHEMA も末尾に足す
ALTER TABLE trial_log ADD COLUMN tag TEXT NOT NULL DEFAULT '' CHECK (tag IN ('', 'lp', 'hpb', 'other', 'referral', 'invite', 'counseling', 'not_trial'));
ALTER TABLE trial_log ADD COLUMN channel TEXT NOT NULL DEFAULT '' CHECK (channel IN ('', 'lp', 'hpb', 'referral', 'manual', 'calendar', 'unknown'));
