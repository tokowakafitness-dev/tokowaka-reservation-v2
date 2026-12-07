-- 設計90 段1〜3 体験の記録の写し（2026-12-07）
--   ★正本は GAS のシート trial_log。ここは個人情報を外した写し（氏名・電話・LINE ID・HPB の予約番号の列を持たない＝I-TRI7）
--   ★CREATE … IF NOT EXISTS だけ。同じ名前の表が既にあると何もしない＝Worker の trialSchemaOk が形を突き合わせ、
--     合わなければ受け口は 503・数値タブは「確認中」・日次点検は warn（改訂7）
--   ★basis は NULL を通さない（段1〜3 は全部 'none'）
CREATE TABLE IF NOT EXISTS trial_log (
  trial_id           TEXT PRIMARY KEY,                 -- B1 の予定 ID
  route              TEXT NOT NULL CHECK (route IN ('invite','admin','web','hpb','sweep')),
  basis              TEXT NOT NULL DEFAULT 'none' CHECK (basis IN ('coupon','amount_only','none')),
  kind               TEXT NOT NULL DEFAULT '',
  start_at           INTEGER NOT NULL,
  end_at             INTEGER,
  trainer_id         TEXT NOT NULL DEFAULT '',          -- 担当
  referrer_id        TEXT NOT NULL DEFAULT '',          -- 紹介したトレーナー（担当と混ぜない）
  source             TEXT NOT NULL DEFAULT '',
  medium             TEXT NOT NULL DEFAULT '',
  campaign           TEXT NOT NULL DEFAULT '',
  attended           TEXT NOT NULL DEFAULT '' CHECK (attended IN ('','yes','no','cancelled')),
  outcome            TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('','joined','considering','declined')),
  decline_reason     TEXT NOT NULL DEFAULT '',
  outcome_by         TEXT NOT NULL DEFAULT '' CHECK (outcome_by IN ('','trainer','auto_30d','auto_contract')),
  prev_outcome       TEXT NOT NULL DEFAULT '',
  customer_id        TEXT NOT NULL DEFAULT '',
  link_state         TEXT NOT NULL DEFAULT '' CHECK (link_state IN ('','linked','ambiguous','none')),
  result_at          INTEGER,
  nudged_at          INTEGER,
  nudged2_at         INTEGER,
  recheck_on         TEXT NOT NULL DEFAULT '',
  recheck_nudged_at  INTEGER,
  recheck_nudged_for TEXT NOT NULL DEFAULT '',
  rev                INTEGER NOT NULL,
  person_key         TEXT NOT NULL DEFAULT '',          -- 同じ人の行に同じ乱数（電話から作らない）
  repair             TEXT NOT NULL DEFAULT '',
  created_at         INTEGER,
  received_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trial_log_start ON trial_log (start_at);
CREATE INDEX IF NOT EXISTS idx_trial_log_ref ON trial_log (referrer_id, start_at);
