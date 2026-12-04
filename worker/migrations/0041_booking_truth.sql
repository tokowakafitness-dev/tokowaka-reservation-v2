-- 設計69 S2：予約の正本を D1 へ移す前の表（2026-11-27・決定0217／0218）
--   ★CREATE … IF NOT EXISTS と INSERT OR IGNORE だけ＝何度流しても同じ結果。既存の表に触れない（I65 と同じ作法）
--   ★S2 では誰も読まない（会員・トレーナーの経路から参照しない）。書くのは取り込み（/resv/import）と検査の保存だけ
--   ★0009 の op_log は使わない（触らない・消さない）

-- 予約の正本の形（S3 から Worker だけが書く。S2 は取り込みだけが書く）
CREATE TABLE IF NOT EXISTS bookings (
  reservation_id   TEXT PRIMARY KEY,         -- 台帳 col8 の '|' より前（resId）。§3-2
  session_id       TEXT,                     -- 台帳 col11（締めの鍵・不変）。カレンダーにだけある行は NULL
  alloc_key        TEXT NOT NULL,            -- ★割当器の sessionId と同じ鍵＝COALESCE(session_id, reservation_id)（allocate.js:565〜580 の sid||rid）。引当（reservation_allocations.reservation_id）との突き合わせはこの列だけで行う
  customer_id      TEXT,                     -- 未紐付け・未登録客・ブロックは NULL
  guest_name       TEXT,                     -- ★customer_id が NULL のときだけ（未登録客の仮押さえの表示名）
  trainer_id       TEXT NOT NULL,            -- ★NULL を許さない（設計04 §5）。'' は「トレーナーを塞がない行」だけ
  start_at         INTEGER NOT NULL,         -- epoch ms
  end_at           INTEGER NOT NULL,
  kind             TEXT NOT NULL,            -- normal / trial / transfer / admin_hold / block / external
  book_type        TEXT NOT NULL,            -- 台帳 col13 そのまま（空も '' で明示）
  attendee_count   INTEGER NOT NULL,
  status           TEXT NOT NULL,            -- booked / consumed / cancelled / changed（D1 の語彙・MODEL §4）
  occupies_facility INTEGER NOT NULL,
  occupies_trainer  INTEGER NOT NULL,
  consumes_quota    INTEGER NOT NULL,
  payment_status    TEXT NOT NULL,           -- ★入口でサーバーが決める（要求から取らない・設計04 §5）。取り込んだ行は 'unknown'（台帳に根拠の列が無い）
  legacy_derived    INTEGER NOT NULL,        -- 1＝取り込んだ行で、占有2軸・consumes_quota・end_at を台帳の規則から導いた（§3-5）。worker の行は 0
  channel          TEXT NOT NULL,            -- 台帳 col9 の元の値（line / proxy / transfer / admin_hold …）
  payment_flag     TEXT NOT NULL,            -- 台帳 col7 そのまま（'' を含む）
  note_suffix      TEXT NOT NULL,            -- 台帳 col8 の最初の '|' から後ろ。★§1 の機械の文の形に合うときだけそのまま、合わなければ '?other'（手で書いた文を D1 に写さない・§3-7）。無ければ ''
  changed_to       TEXT,                     -- note_suffix の '|→X' の X（変更先）。無ければ NULL
  recorded_at_raw  TEXT NOT NULL,            -- 台帳 col10 のセルを文字にしたもの（割当器は診断にだけ使う・§3-5）
  b1_event_id      TEXT,                     -- 台帳 col12（B1 の予定ID）・カレンダーにだけある行は取込で
  trainer_event_id TEXT,                     -- トレーナー個人の予定ID。既存の行は取り込みが `_lbResvMatchEvents` で拾えたものだけ（今日以降）・S3 以降は書いたときに入れる
  source_calendar_id TEXT,                   -- kind=external のときだけ（外部予定の出所）
  external_event_id  TEXT,
  origin           TEXT NOT NULL,            -- ledger（台帳から取込）/ calendar（カレンダーにだけある予定）/ worker（S3〜）
  import_run       TEXT,                     -- 取り込みの回（origin が ledger/calendar のとき）
  created_at       INTEGER NOT NULL,         -- この行を D1 に作った時刻
  updated_at       INTEGER NOT NULL,
  write_token      TEXT,                     -- 最後に書いた操作の op_id（S3〜）／取り込みは 'import:'+run_id。★最後の砦と状態の確認はこの値で「この batch が書いた行」を見分ける（時刻では見分けない）
  CHECK (end_at > start_at),
  CHECK (kind IN ('normal','trial','transfer','admin_hold','block','external')),
  CHECK (status IN ('booked','consumed','cancelled','changed')),
  CHECK (attendee_count IN (1,2)),
  CHECK (occupies_facility IN (0,1)),
  CHECK (occupies_trainer IN (0,1)),
  CHECK (consumes_quota IN (0,1)),
  CHECK (payment_status IN ('paid','unpaid','unknown')),
  CHECK (payment_status <> 'unknown' OR origin <> 'worker'),     -- S3 以降に作る行は必ず paid／unpaid
  CHECK (legacy_derived IN (0,1)),
  CHECK (legacy_derived = 0 OR origin <> 'worker'),
  CHECK (origin IN ('ledger','calendar','worker')),
  CHECK (occupies_facility = 1 OR occupies_trainer = 1),         -- 何も塞がない予約は無い
  CHECK (consumes_quota = 0 OR customer_id IS NOT NULL),         -- 残数を使うなら顧客が決まっている
  CHECK ((occupies_trainer = 1 AND trainer_id <> '') OR (occupies_trainer = 0 AND trainer_id = '')),
  CHECK (guest_name IS NULL OR customer_id IS NULL),             -- 氏名は未紐付けの行にだけ
  CHECK ((kind = 'external') = (external_event_id IS NOT NULL AND source_calendar_id IS NOT NULL)),
  CHECK (alloc_key = COALESCE(session_id, reservation_id))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_bk_session  ON bookings(session_id) WHERE session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_bk_alloc_key ON bookings(alloc_key);   -- 別の行の reservation_id と session_id が同じ値でも、引当の相手は1行に決まる
CREATE UNIQUE INDEX IF NOT EXISTS ux_bk_external ON bookings(source_calendar_id, external_event_id) WHERE external_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bk_customer ON bookings(customer_id, start_at);
CREATE INDEX IF NOT EXISTS idx_bk_trainer_win  ON bookings(trainer_id, start_at, end_at) WHERE status = 'booked' AND occupies_trainer = 1;
CREATE INDEX IF NOT EXISTS idx_bk_facility_win ON bookings(start_at, end_at) WHERE status = 'booked' AND occupies_facility = 1;
-- ★「12/1 以降は同じ枠を一意」の索引（ux_bk_trainer_slot・ux_bk_facility_slot）はここで作らない（設計69 §3-1 追記・決定0218 Q-C）。
--   わざとの重なり（ペアの2行・部屋が違う等）は両方残す回答のため、取り込みの読むだけの段で
--   overlap_future の件数と形を数えてから、別の migration で形を確定する。

-- 操作ID（再送に同じ結果を返す）。★0009 の op_log は使わない（触らない・消さない）
CREATE TABLE IF NOT EXISTS booking_ops (
  op_id          TEXT PRIMARY KEY,           -- §3-3
  op_kind        TEXT NOT NULL,              -- reserve / cancel / change / admin_hold / block / unblock / link / import_ext …（S3 で固定の一覧）
  actor          TEXT NOT NULL,              -- customer / trainer / owner / system
  customer_id    TEXT,
  primary_rid    TEXT NOT NULL,              -- ★NOT NULL＝予約が作れていなければ batch ごと戻る（設計04 §5 の最後の砦と同じ役目）
  request_hash   TEXT NOT NULL,              -- 要求の中身（正規化した JSON の SHA-256）。同じ op_id で中身が違えば OP_REUSED
  result_json    TEXT NOT NULL,              -- 再送に返す応答（氏名を入れない・ID と時刻と code だけ）
  created_at     INTEGER NOT NULL
);

-- 会員ごとの版（同じ会員の残数に同時2件を通さない・計画書 §2-1）
CREATE TABLE IF NOT EXISTS booking_member_rev (
  customer_id TEXT PRIMARY KEY,
  rev         INTEGER NOT NULL CHECK (rev >= 0),
  updated_at  INTEGER NOT NULL
);

-- 見張り（行は1つも入らない。入ろうとした瞬間に名前つき CHECK で batch 全体が戻る）
CREATE TABLE IF NOT EXISTS booking_guard (
  rev       INTEGER CONSTRAINT BOOKING_GUARD_REV       CHECK (rev IS NULL),
  facility  INTEGER CONSTRAINT BOOKING_GUARD_FACILITY  CHECK (facility IS NULL),
  trainer   INTEGER CONSTRAINT BOOKING_GUARD_TRAINER   CHECK (trainer IS NULL),
  state     INTEGER CONSTRAINT BOOKING_GUARD_STATE     CHECK (state IS NULL),
  alloc     INTEGER CONSTRAINT BOOKING_GUARD_ALLOC     CHECK (alloc IS NULL),     -- 引当の集合が割当器の答えと違う／予約の無い引当
  quota     INTEGER CONSTRAINT BOOKING_GUARD_QUOTA     CHECK (quota IS NULL),     -- used が割当器の期待値と違う（トリガーの結果を確かめる）
  truth     INTEGER CONSTRAINT BOOKING_GUARD_TRUTH     CHECK (truth IS NULL),    -- 確定（S3〜）：印が d1 でない
  ledger    INTEGER CONSTRAINT BOOKING_GUARD_LEDGER    CHECK (ledger IS NULL),   -- 取り込み（S2）：印が ledger でない
  ready     INTEGER CONSTRAINT BOOKING_GUARD_READY     CHECK (ready IS NULL),    -- truth を d1 に変える条件が揃っていない（§5-2）
  run       INTEGER CONSTRAINT BOOKING_GUARD_RUN       CHECK (run IS NULL),      -- 取り込みの借りる印を持っていない
  fresh     INTEGER CONSTRAINT BOOKING_GUARD_FRESH     CHECK (fresh IS NULL)     -- 契約の入力が新しくない（I31）・計算に使った世代と違う
);

-- 後始末（ID と時刻と種別だけ・計画書 §4-0）
CREATE TABLE IF NOT EXISTS booking_outbox (
  n              INTEGER PRIMARY KEY AUTOINCREMENT,   -- 積んだ順（同じ予約の中はこの順に処理する）
  job_id         TEXT NOT NULL UNIQUE,                -- op_id + ':' + kind（同じ操作の再送で二重に積まない）
  op_id          TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  kind           TEXT NOT NULL,      -- cal_b1 / cal_trainer / ledger / transfer_credit / cancel_note / notify_customer / notify_trainer
  payload_json   TEXT NOT NULL,      -- ★ID・時刻・種別だけ（§3-7）
  status         TEXT NOT NULL,      -- pending / running / done / dead
  attempts       INTEGER NOT NULL,
  next_at        INTEGER NOT NULL,
  lease_until    INTEGER,
  lease_token    TEXT,
  last_code      TEXT,               -- 固定のコードだけ（例外の文・応答本文を入れない）
  created_at     INTEGER NOT NULL,
  done_at        INTEGER,
  purged_at      INTEGER,            -- done/dead の payload を空にした時刻（30日）
  CHECK (kind IN ('cal_b1','cal_trainer','ledger','transfer_credit','cancel_note','notify_customer','notify_trainer')),
  CHECK (status IN ('pending','running','done','dead')),
  CHECK (attempts >= 0)
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON booking_outbox(status, next_at);
CREATE INDEX IF NOT EXISTS idx_outbox_resv ON booking_outbox(reservation_id, n);

-- 切り替えの印（1行だけ）。S2 では 'ledger' のまま
CREATE TABLE IF NOT EXISTS booking_meta (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  truth       TEXT NOT NULL CHECK (truth IN ('ledger','d1')),   -- ledger＝台帳が正本（取り込みが書ける）／d1＝D1 が正本（取り込みは断る）
  changed_at  INTEGER NOT NULL,
  active_run  TEXT,                        -- 取り込みの借りる印（同時に1回だけ・§3-5）。NULL＝誰も取り込んでいない
  active_until INTEGER,                    -- 借りる印の期限（15分・GAS の6分の実行の2回分＋余裕）
  data_rev    INTEGER NOT NULL,            -- bookings・振替権・キャンセルの記録を取り込み／reset が書き換えるたびに +1（同じ batch）。検査の結果はこの値に結び付ける（§5-2）
  CHECK ((active_run IS NULL) = (active_until IS NULL))
);
INSERT OR IGNORE INTO booking_meta (id, truth, changed_at, active_run, active_until, data_rev) VALUES (1, 'ledger', 0, NULL, NULL, 0);

-- 取り込みの回と、照合・比較の結果（truth を d1 に変えてよいかを D1 の中で確かめるため・§3-8）
CREATE TABLE IF NOT EXISTS booking_import_runs (
  run_id       TEXT PRIMARY KEY,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,                    -- final を受けた時刻。NULL＝途中（読む側は使わない）
  ledger_rows  INTEGER,                    -- GAS が final で送った台帳の行数
  src_fp       TEXT,                       -- final のときの台帳とシート2枚の指紋（SHA-256・中身は送らない）
  counts_json  TEXT                        -- 理由のコードごとの件数だけ
);
CREATE TABLE IF NOT EXISTS booking_checks (
  check_id     TEXT PRIMARY KEY,           -- 'reconcile:'+run / 'compare:'+run / 'owncopy:'+run
  run_id       TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('reconcile','compare','owncopy')),
  ok           INTEGER NOT NULL CHECK (ok IN (0,1)),   -- 母数 > 0 かつ不一致0・比べられない0 のときだけ 1
  data_rev     INTEGER NOT NULL,                       -- 検査を始めたときの booking_meta.data_rev（保存の batch で今の値と同じことを見張る・§5-2）
  src_seq_start INTEGER NOT NULL,                      -- 検査を始めたときの GAS の書き込みの通し番号 LB_DW_SEQ（I32）
  src_seq_end   INTEGER NOT NULL,                      -- 終えたときの同じ番号。違えば ok=0（検査の間に台帳が書き換わった）
  src_fp_start  TEXT NOT NULL,                         -- 検査の始めに GAS が作った台帳とシート2枚の指紋（§5「台帳の指紋」）
  src_fp_end    TEXT NOT NULL,                         -- 終わりの指紋。start と違えば ok=0（Worker の保存の batch でも見張る）
  cal_gen       INTEGER,                               -- owncopy の検査が読んだ calendar_active.generation（他の検査は NULL）
  n_total      INTEGER NOT NULL,
  counts_json  TEXT NOT NULL,
  at           INTEGER NOT NULL
);

-- 振替権（計画書 B4・Q7）
CREATE TABLE IF NOT EXISTS booking_transfer_credits (
  credit_id     TEXT PRIMARY KEY,           -- 取込：'TC' + source_reservation_id（無ければ §3-5）／S3〜：Worker が作る
  customer_id   TEXT NOT NULL,
  granted_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  used_at       INTEGER,
  used_by_rid   TEXT,                       -- S3〜だけ入る（シートには無い＝取込の行は NULL）
  source_reservation_id TEXT,               -- ★付与の冪等の鍵（同じ取消で二重に付与しない）
  note          TEXT NOT NULL,              -- シートの note（無効化の履歴・設計24）そのまま。'' を含む
  origin        TEXT NOT NULL CHECK (origin IN ('sheet','worker')),
  import_run    TEXT,
  CHECK (expires_at >= granted_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_tc_source ON booking_transfer_credits(source_reservation_id) WHERE source_reservation_id IS NOT NULL AND source_reservation_id <> '';
CREATE INDEX IF NOT EXISTS idx_tc_customer ON booking_transfer_credits(customer_id, expires_at);

-- キャンセルの記録（設計36 の14列と同じ意味・計画書 B4b・Q7）
CREATE TABLE IF NOT EXISTS booking_cancel_notes (
  res_id         TEXT PRIMARY KEY,
  cancelled_at   INTEGER NOT NULL,
  start_at       INTEGER,
  trainer_id     TEXT,                      -- 2年で NULL（ids_purged_at）
  customer_id    TEXT,                      -- 同
  actor          TEXT NOT NULL CHECK (actor IN ('customer','trainer','owner')),
  outcome        TEXT NOT NULL CHECK (outcome IN ('free','consumed','owner_free')),
  transfer       TEXT NOT NULL,             -- シートの値そのまま
  reason_key     TEXT NOT NULL CHECK (reason_key IN ('work','family','condition','other','')),
  trainer_reason TEXT NOT NULL CHECK (trainer_reason IN ('trainer_convenience','customer_proxy','')),
  note           TEXT,                      -- ひとこと。1年で NULL
  note_purged_at TEXT NOT NULL,             -- シートと同じ意味（ひとことが無い行は '-'）
  notified       TEXT NOT NULL CHECK (notified IN ('slot','slot+owner_trainer','none')),
  ids_purged_at  TEXT NOT NULL,             -- 同（'' を含む）
  origin         TEXT NOT NULL CHECK (origin IN ('sheet','worker')),
  import_run     TEXT
);

-- 取り込みの回が見た行（書いた行は code が NULL・書かなかった行は理由のコード）。設計69 §5 の照合が missing_in_d1 と skipped:<理由> を分けるため、
--   また同じ回の中で前の part と同じ ID が出たか（dup_id）と、応答が届かず GAS が同じ part を送り直したか（同じ行番号＝重複ではない）を見分けるため
--   ★行番号と理由のコードと予約IDだけ。応答には予約IDを出さない（照合の GAS にだけ /resv/rows で渡す）。新しい回の start で前の回の行は消す
CREATE TABLE IF NOT EXISTS booking_import_rows (
  run_id         TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('ledger','calendar','tcredit','cnote')),
  row_no         INTEGER NOT NULL,
  reservation_id TEXT,                     -- 作れたときだけ（no_id・cn_no_id 等は NULL）
  code           TEXT,                     -- NULL＝書いた
  PRIMARY KEY (run_id, kind, row_no)
);
CREATE INDEX IF NOT EXISTS idx_bir_rid ON booking_import_rows(run_id, kind, reservation_id);
