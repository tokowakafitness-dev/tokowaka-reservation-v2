-- 設計120（2026-12-25 オーナー決定）：体験報酬を払わない体験を契約率から外す印（scope）
--   ''＝対象（今まで通り）／'excluded'＝対象外（体験報酬なし）。D1 へは GAS の写し（lbTrialPushRows）が許可した列として送る
--   ★ALTER TABLE … ADD COLUMN は表の末尾（received_at の後）に付く＝trialSchemaOk の TRIAL_SCHEMA も末尾に足す
--   ★CHECK は ADD COLUMN でも CREATE 文に入る（trialSchemaOk が TRIAL_CHECKS で見る・trial-rows.test.js が本物の SQLite で確かめる）
ALTER TABLE trial_log ADD COLUMN scope TEXT NOT NULL DEFAULT '' CHECK (scope IN ('', 'excluded'));
