-- 設計113 タスク連携（トレーナー⇄オーナー）段階1・2026-12-21
--   ★CREATE IF NOT EXISTS だけ（既存の表に ALTER しない・何度流しても同じ）。shared_tasks・shared_task_marks は変えない
--   ★氏名・LINE ID・電話を置かない。会員は customer_id、人は trainer_id。本文は依頼者が書く業務の文（決定0308 で LINE にも載る）
--   ★状態の正本は hub_occ.state の1か所。変えるたびに同じ batch で hub_events に1行（追記だけ・I-HUB2）

-- 依頼の定義
CREATE TABLE IF NOT EXISTS hub_tasks (
  task_id        TEXT PRIMARY KEY,
  requester_id   TEXT NOT NULL,
  requester_role TEXT NOT NULL CHECK (requester_role IN ('owner', 'trainer', 'auto')),
  assignee_kind  TEXT NOT NULL CHECK (assignee_kind IN ('one', 'any', 'each', 'member_trainer')),
  assignee_id    TEXT,
  customer_id    TEXT,
  body           TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 200 AND body = trim(body)),
  needs_confirm  INTEGER NOT NULL CHECK (needs_confirm IN (0, 1)),
  recurrence     TEXT NOT NULL CHECK (recurrence IN ('once', 'daily', 'weekly', 'monthly')),
  rec_dow        INTEGER CHECK (rec_dow IS NULL OR (rec_dow BETWEEN 0 AND 6)),
  rec_dom        INTEGER CHECK (rec_dom IS NULL OR (rec_dom BETWEEN 1 AND 31)),
  due_date       TEXT CHECK (due_date IS NULL OR (length(due_date) = 10 AND due_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]')),
  valid_from     TEXT NOT NULL CHECK (length(valid_from) = 10 AND valid_from GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  valid_to       TEXT CHECK (valid_to IS NULL OR (length(valid_to) = 10 AND valid_to >= valid_from)),
  legacy_ref     TEXT,
  gen_through    TEXT,
  rev            INTEGER NOT NULL CHECK (rev >= 1),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  ended_at       INTEGER,
  ended_by       TEXT,
  end_reason     TEXT,
  req_id         TEXT NOT NULL,
  UNIQUE (requester_id, req_id),
  CHECK ((assignee_kind = 'one') = (assignee_id IS NOT NULL)),
  CHECK ((recurrence = 'weekly') = (rec_dow IS NOT NULL)),
  CHECK ((recurrence = 'monthly') = (rec_dom IS NOT NULL)),
  CHECK ((recurrence = 'once') = (due_date IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_hub_tasks_live ON hub_tasks(ended_at, recurrence);

-- 回（状態の正本）。slot は作った後に変えない（each だけ trainer_id・ほかは '-'）
CREATE TABLE IF NOT EXISTS hub_occ (
  occ_id        TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL,
  occ_key       TEXT NOT NULL,
  slot          TEXT NOT NULL,
  assignee_id   TEXT,
  customer_id   TEXT,
  needs_confirm INTEGER NOT NULL CHECK (needs_confirm IN (0, 1)),
  due_base      TEXT NOT NULL CHECK (length(due_base) = 10),
  due_eff       TEXT CHECK (due_eff IS NULL OR length(due_eff) = 10),
  due_basis     TEXT CHECK (due_basis IS NULL OR due_basis IN ('base', 'holiday', 'unknown')),
  state         TEXT NOT NULL CHECK (state IN ('open', 'doing', 'snoozed', 'done', 'confirmed', 'withdrawn', 'merged')),
  prev_state    TEXT,
  snooze_until  TEXT,
  snooze_count  INTEGER NOT NULL DEFAULT 0 CHECK (snooze_count >= 0),
  return_count  INTEGER NOT NULL DEFAULT 0 CHECK (return_count >= 0),
  merged_into   TEXT,
  gap_n         INTEGER NOT NULL DEFAULT 0 CHECK (gap_n >= 0),
  last_event_id TEXT NOT NULL,
  rev           INTEGER NOT NULL CHECK (rev >= 1),
  created_at    INTEGER NOT NULL,
  closed_at     INTEGER,
  UNIQUE (task_id, occ_key, slot),
  CHECK ((state = 'snoozed') = (snooze_until IS NOT NULL)),
  CHECK ((state = 'merged') = (merged_into IS NOT NULL)),
  CHECK (state <> 'merged' OR needs_confirm = 0),
  CHECK ((state IN ('confirmed', 'withdrawn', 'merged') OR (state = 'done' AND needs_confirm = 0)) = (closed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_hub_occ_state ON hub_occ(state, assignee_id);
CREATE INDEX IF NOT EXISTS idx_hub_occ_cust ON hub_occ(customer_id, state);
CREATE INDEX IF NOT EXISTS idx_hub_occ_task ON hub_occ(task_id, occ_key);
CREATE INDEX IF NOT EXISTS idx_hub_occ_merged ON hub_occ(merged_into);

-- 履歴（追記だけ。UPDATE・DELETE しない）
CREATE TABLE IF NOT EXISTS hub_events (
  id           TEXT PRIMARY KEY,
  occ_id       TEXT NOT NULL,
  task_id      TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('create', 'claim', 'doing', 'done', 'undo_done', 'confirm', 'return', 'snooze', 'wake',
                                             'withdraw', 'reassign', 'comment', 'edit_due', 'import', 'extend', 'merge')),
  from_state   TEXT,
  to_state     TEXT,
  by_role      TEXT NOT NULL CHECK (by_role IN ('owner', 'trainer', 'auto')),
  by_id        TEXT NOT NULL,
  reason       TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 200),
  snooze_until TEXT,
  new_assignee TEXT,
  new_due      TEXT,
  at           INTEGER NOT NULL,
  req_id       TEXT NOT NULL,
  UNIQUE (by_id, req_id),
  CHECK (kind NOT IN ('return', 'withdraw', 'comment') OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_hub_events_occ ON hub_events(occ_id, at);

-- 通知の台帳（文面は保存しない・LINE ID を置かない）
CREATE TABLE IF NOT EXISTS hub_notify (
  id             TEXT PRIMARY KEY,
  to_id          TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('new', 'done', 'returned', 'withdrawn', 'morning')),
  ref            TEXT NOT NULL,
  event_id       TEXT NOT NULL DEFAULT '',
  not_before     INTEGER NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  reason         TEXT,
  http           INTEGER,
  tries          INTEGER NOT NULL DEFAULT 0 CHECK (tries >= 0),
  retry_key      TEXT NOT NULL,
  retry_deadline INTEGER NOT NULL,
  sending_at     INTEGER,
  created_at     INTEGER NOT NULL,
  sent_at        INTEGER,
  UNIQUE (to_id, kind, ref, event_id)
);
CREATE INDEX IF NOT EXISTS idx_hub_notify_state ON hub_notify(state, not_before);
CREATE INDEX IF NOT EXISTS idx_hub_notify_ref ON hub_notify(ref, state);

-- LINE が届くか（1日1回の照会）
CREATE TABLE IF NOT EXISTS hub_reach (
  trainer_id TEXT PRIMARY KEY,
  state      TEXT NOT NULL CHECK (state IN ('ok', 'no_line_id', 'not_friend', 'unknown')),
  http       INTEGER,
  checked_at INTEGER NOT NULL
);

-- 数え（見回りの心拍・朝のまとめ・倒れた数）。数と鍵だけ
CREATE TABLE IF NOT EXISTS hub_stat (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  n   INTEGER NOT NULL DEFAULT 0,
  at  INTEGER NOT NULL,
  PRIMARY KEY (day, key)
);
