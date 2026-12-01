-- 設計75 段A：支払いの記録（顧客×月）とオーナー→トレーナーの毎月のやること・2026-12-01
--   ★CREATE IF NOT EXISTS だけ（既存の表に ALTER しない・何度流しても同じ）
--   ★払われるはずの額は表に保存しない（契約の写し calc_contract_rows から毎回計算する＝I-PAY3）
--   ★氏名・LINE ID・カード番号を置かない。customer_id と金額と固定の語だけ（やることの本文はオーナーが書く業務の文）

-- 付けた記録（追記だけ・上書きと削除をしない＝I-PAY3）。いまの状態は還元の規則（設計75 §3-1）で毎回出す
CREATE TABLE IF NOT EXISTS pay_marks (
  id                 TEXT PRIMARY KEY,
  customer_id        TEXT NOT NULL,
  month_key          TEXT NOT NULL CHECK (length(month_key) = 7 AND month_key GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  line_key           TEXT,
  action             TEXT NOT NULL CHECK (action IN ('paid', 'waive', 'undo', 'confirm_card', 'resolve', 'dismiss', 'carry')),
  method             TEXT CHECK (method IS NULL OR method IN ('card', 'transfer', 'cash', 'paypay', 'other')),
  amount             INTEGER CHECK (amount IS NULL OR amount >= 0),
  fp                 TEXT,
  target_mark_id     TEXT,
  target_line_key    TEXT,
  target_customer_id TEXT,
  group_id           TEXT,
  by_role            TEXT NOT NULL CHECK (by_role IN ('owner', 'trainer', 'auto')),
  by_id              TEXT NOT NULL,
  at                 INTEGER NOT NULL,
  req_id             TEXT NOT NULL,
  UNIQUE (by_id, req_id),
  -- 形の見張り：undo・dismiss・resolve・carry は元を指す／paid・waive は行を持つ
  CHECK ((action IN ('undo', 'dismiss', 'resolve', 'carry')) = (target_mark_id IS NOT NULL)),
  CHECK ((action = 'resolve') = (target_line_key IS NOT NULL)),
  CHECK ((action = 'carry') = (target_customer_id IS NOT NULL)),
  CHECK (action NOT IN ('paid', 'waive', 'confirm_card') OR line_key IS NOT NULL),
  CHECK (action <> 'paid' OR method IS NOT NULL),
  CHECK (group_id IS NULL OR action = 'paid')
);
CREATE INDEX IF NOT EXISTS idx_pay_marks_month ON pay_marks(month_key, customer_id);
CREATE INDEX IF NOT EXISTS idx_pay_marks_target ON pay_marks(target_mark_id);
CREATE INDEX IF NOT EXISTS idx_pay_marks_group ON pay_marks(group_id);
-- ★同じ記録への2つ目の undo を表で断る（還元の規則1）
CREATE UNIQUE INDEX IF NOT EXISTS idx_pay_marks_one_undo ON pay_marks(target_mark_id) WHERE action = 'undo';

-- 一括（月ごとの paid の束）の控え。paid と同じ1つの batch で書く
CREATE TABLE IF NOT EXISTS pay_groups (
  group_id     TEXT PRIMARY KEY,
  customer_id  TEXT NOT NULL,
  total        INTEGER NOT NULL CHECK (total >= 0),
  months       INTEGER NOT NULL CHECK (months >= 1 AND months <= 24),
  by_id        TEXT NOT NULL,
  at           INTEGER NOT NULL
);

-- 共通のタスク（改訂16・オーナー決定 2026-12-01：会員に結び付くやることを1つの表で）
--   ★今回使うのはオーナー→トレーナー・毎月だけ。宛先 member・both・くり返し once・daily・書いた人 trainer は表と CHECK だけ
--   ★宛先 member の行は会員の画面・会員向けの窓口・トレーナーへの読み出しのどこからも読まない（I-TASK1・I-M3）
--   ★作った後に変えない：customer_id・audience・recurrence・valid_from・author（直せるのは body と valid_to だけ）
CREATE TABLE IF NOT EXISTS shared_tasks (
  task_id      TEXT PRIMARY KEY,
  customer_id  TEXT NOT NULL,
  audience     TEXT NOT NULL CHECK (audience IN ('trainer', 'member', 'both')),
  recurrence   TEXT NOT NULL CHECK (recurrence IN ('once', 'daily', 'monthly')),
  author_role  TEXT NOT NULL CHECK (author_role IN ('owner', 'trainer')),
  author_id    TEXT NOT NULL,
  body         TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 200 AND body = trim(body)),
  valid_from   TEXT NOT NULL CHECK (length(valid_from) = 10 AND valid_from GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  valid_to     TEXT CHECK (valid_to IS NULL OR (length(valid_to) = 10 AND valid_to GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND valid_to >= valid_from)),
  source_ref   TEXT,
  rev          INTEGER NOT NULL CHECK (rev >= 1),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  req_id       TEXT NOT NULL,
  UNIQUE (author_id, req_id)
);
CREATE INDEX IF NOT EXISTS idx_shared_tasks_cust ON shared_tasks(customer_id, audience);

-- 回の済（追記だけ）。1つの回に生きた done は最大1つ（Worker が 409・undo は表で1つ）
CREATE TABLE IF NOT EXISTS shared_task_marks (
  id             TEXT PRIMARY KEY,
  task_id        TEXT NOT NULL,
  occ_key        TEXT NOT NULL CHECK (occ_key = 'once'
                   OR (length(occ_key) = 7 AND occ_key GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]')
                   OR (length(occ_key) = 10 AND occ_key GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]')),
  action         TEXT NOT NULL CHECK (action IN ('done', 'undo')),
  target_mark_id TEXT,
  by_role        TEXT NOT NULL CHECK (by_role IN ('owner', 'trainer')),
  by_id          TEXT NOT NULL,
  at             INTEGER NOT NULL,
  req_id         TEXT NOT NULL,
  UNIQUE (by_id, req_id),
  CHECK ((action = 'undo') = (target_mark_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_shared_task_marks_task ON shared_task_marks(task_id, occ_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shared_task_marks_one_undo ON shared_task_marks(target_mark_id) WHERE action = 'undo';

-- いまのシートにある契約行（回ごとに丸ごと切り替える・設計75 §3-3）
--   受けた回（batch_id）の期待の件数。final で全部そろったときだけ sync_state.paySnapshot を押す
CREATE TABLE IF NOT EXISTS pay_snapshot_batches (
  batch_id     INTEGER PRIMARY KEY,
  exp_m        INTEGER NOT NULL CHECK (exp_m >= 0),
  exp_r        INTEGER NOT NULL CHECK (exp_r >= 0),
  exp_x        INTEGER NOT NULL CHECK (exp_x >= 0),
  created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pay_snapshot_members (
  batch_id     INTEGER NOT NULL,
  customer_id  TEXT NOT NULL,
  row_count    INTEGER NOT NULL CHECK (row_count >= 0),
  PRIMARY KEY (batch_id, customer_id)
);
CREATE TABLE IF NOT EXISTS pay_snapshot_rows (
  batch_id     INTEGER NOT NULL,
  customer_id  TEXT NOT NULL,
  row_key      TEXT NOT NULL,
  PRIMARY KEY (batch_id, customer_id, row_key)
);
CREATE TABLE IF NOT EXISTS pay_snapshot_meta (
  batch_id      INTEGER NOT NULL,
  month_key     TEXT NOT NULL,
  total_rows    INTEGER NOT NULL CHECK (total_rows >= 0),
  unlinked_rows INTEGER NOT NULL CHECK (unlinked_rows >= 0 AND unlinked_rows <= total_rows),
  PRIMARY KEY (batch_id, month_key)
);

-- 会員の統合の保留（prepare→シート→commit・取り消しは無い＝設計75 §4-3）
CREATE TABLE IF NOT EXISTS pay_merge_holds (
  req_id       TEXT PRIMARY KEY,
  from_id      TEXT NOT NULL,
  to_id        TEXT NOT NULL CHECK (to_id <> from_id),
  state        TEXT NOT NULL CHECK (state IN ('pending', 'done')),
  at           INTEGER NOT NULL,
  done_at      INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pay_merge_from ON pay_merge_holds(from_id);
