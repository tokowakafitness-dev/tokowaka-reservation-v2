# 設計69 S2 D1 を予約の正本にできる形にする（新しい表・全履歴の移行・照合）

> 2026-11-27・CTO（CEO玄から受けた）。**設計だけ。コードは書いていない。関門①（Codex・read-only）11回目で「実装に進んでよい」**（末尾の関門の記録）。
> 基準：origin/main **55ff57d**（2026-11-27）。計画書 `46-write-path-to-d1-plan.md` 改訂1 の §4 **S2 行**。
> 段取り：決定0217（S1・S2・S3 の実装を並行・S3 の切り替え 12/14 前後・14日照合 12/28 頃）。
> 読んだもの：MODEL.md（§0・§1・§2・§3 I1〜I9・I15・I28・I30・I31・I53・I65・I74・I75・I79・I81〜I85・§4・§5・§7・§8）、ROADMAP（11/24）、設計04 §5・§6・§8・§10・§11、設計46、設計54。
> 行番号は 55ff57d のもの。

---

## 0. 要約

- **目的（1行）**：S3 で「Worker が D1 に書いた予約が正本」に切り替えられるよう、**正本の形の表・全履歴の写し・照合の道具を先に揃える**。この段では**会員にもトレーナーにも何も見えない**（新しい表を読む画面・判定は1つも無い）。
- 作るもの：①新しい予約の表 `bookings`（既存の `reservations` に ALTER しない）②操作ID `booking_ops`・会員ごとの版 `booking_member_rev`・後始末 `booking_outbox`・見張り `booking_guard`・切り替えの印 `booking_meta` ③振替権 `booking_transfer_credits`・キャンセルの記録 `booking_cancel_notes` ④作り直しの予約の入力を `bookings` から作る関数（既定は使わない・比べるだけ）⑤全履歴の取り込み（GAS→Worker）と1件ずつの照合（GAS が台帳を読み、Worker の逆変換と突き合わせる）⑥カレンダー同期で「自分が書いた予定の印」を運び、読む側の1つの関数で外す（配線するが、顧客・トレーナーの経路からは呼ばず、比べる窓口で数えるだけ）。
- **計画書との違い（正直に）**：計画書 §4 は S2 の「オーナー操作＝なし」と書いたが、**⑤（台帳の全行・全状態を読む）と⑥（予定の印を読む）は GAS のコードが要る＝GAS 反映が1回要る**。§11 Q-D で時期を選んでもらう。
- S3 が S2 に依存する点は §10 に一覧（表の形・ID の作り方・操作ID・版・見張りの名前・outbox の種類・切り替えの印・④の関数・⑥の印・照合の道具）。**S3 の実装はこの §10 を契約として並行で始めてよい**。

---

## 1. いまの事実（55ff57d・コードで確かめた）

| 事実 | 根拠 |
|---|---|
| 台帳 `line_reservations` は15列：0 予約日時／1 顧客名／2 customer_id／3 line_user_id／4 trainer_id／5 トレーナー名／6 status／7 payment_flag／8 備考（resId＋`|`以降に機械の追記）／9 channel／10 記録日時／11 session_id／12 calendar_event_id（**B1 の予定IDだけ**）／13 book_type／14 attendee_count | `_lbEnsureResvSchema`・`recordReservationLine`（gas/LineBooking.js:8320〜8367） |
| 備考の `|` 以降は機械の文だけ：`|無料取消`・`|当日消化取消`・`|無料取消（オーナー権限 日時）`・`|→新resId|無料変更`等・`|重複解消` | LineBooking.js:10155・10841・5002 |
| D1 の `reservations` は GAS の写し。過去730日〜未来180日だけ・**calendar_event_id は常に null**・trainer が無ければ `'unknown'`・created_at は開始時刻・会員ぶんを世代で入れ替える | `_edgeReservations`（gas/PushToEdge.js:340〜395）・MODEL §2-1 |
| 0009 で `reservations` に占有2軸・consumes_quota・payment_status を ALTER で足したが、**CHECK は無い**（SQLite は後から付けられない）。重なりの索引は普通の索引 | worker/migrations/0009_booking_allocations.sql:150〜171 |
| `op_log`（0009）は作ったが**どこからも使っていない** | `grep -rn op_log worker/src gas` が0件 |
| 残数の計算の予約の入力 `calc_reservation_rows` は台帳の**行をそのまま JSON**（col0 だけミリ秒に直す）。confirmed／consumed かつ customer_id ありの行だけ・**全期間**。鍵は `session_id || resId || cid#i` | `_edgeCalcReservations`（PushToEdge.js:861〜883） |
| 割当器が予約の行から読む列は 0・2・6・8（`|`の前）・9・10・11・13・14 だけ | `_lbResvValsToSessions`（worker/src/allocate.js:551〜582） |
| 未登録客の仮押さえ `makeAdminBooking` とブロック `makeBlock` は**カレンダーにだけ書き、台帳に行を作らない**（仮押さえは後で同期が台帳に取り込む） | LineBooking.js:8040〜8063・8157〜（createEvent の2行） |
| 振替権はシート `transfer_credits` の6列（customer_id, granted_at, expires_at, used_at, source_reservation_id, note）。付与は source_reservation_id で冪等。使ったときは used_at だけ（**どの予約に使ったかは残らない**） | LineBooking.js:7795〜7840 |
| キャンセルの記録 `cancel_notes` は14列・1予約1行・ひとことは1年・識別子は2年で空 | MODEL §2-3c |
| カレンダー同期の分類 `_calsyncClassify` はタイトルだけで決める。GAS が書いた `[RESERVED]`（B1 は room_busy／room）・`✅`（トレーナーは busy／reserved）は**人が入れた予定と区別せず**`calendar_events` に入る。予定の拡張プロパティ（タグ）は読んでいない | PushToEdge.js:2163〜2194・2286〜2331（`getTag` は gas/ 全体で0件） |
| `calendar_events` の列は generation・calendar_id・event_id・role・trainer_id・effect・reason・start_at・end_at・all_day。読む側（calread.js）は列を名前で選ぶ | worker/schema.sql:322〜338・worker/src/lib/calread.js:95〜101 |
| 見張りの作法：行が入らない表に名前つき CHECK、条件に反したら INSERT して batch ごと巻き戻す | `karte_guard`（0025_karte.sql:232〜241） |

---

## 2. 比べた手段

### 2-1. 新しい予約の表をどう作るか（①）
| 手段 | 変える面積 | 戻せるか | 判定 |
|---|---|---|---|
| A 既存の `reservations` に ALTER で列と索引を足す | 小 | 戻しにくい（列は消せない）。**CHECK を付けられない**（0009 で確認済み）。GAS の押し出しが `scope:'customer'` で会員ぶんを入れ替える表なので、正本の行が押し出しで消える（計画書 B1） | **不可** |
| B 新しい表 `bookings` を CREATE IF NOT EXISTS で作り、取り込みで埋める | 中 | 読む人がいないので、使わなければ無害。migration は新しい表を作るだけ（I65 と同じ作法） | **採用** |
| C `reservations` を作り直して入れ替える（RENAME） | 大 | 今の読み手（boot・compat・当月の件数）が同時に変わる＝S2 で会員に見える | 不可 |

### 2-2. 全履歴をどこから入れるか（⑤）
| 手段 | 判定 |
|---|---|
| A D1 にある写し（`reservations`＋`calc_reservation_rows`）から Worker の中で作る（GAS の反映なし） | **不可**。`reservations` は730日より前の取消・変更が無く、calendar_event_id が null、trainer の欠けを `'unknown'` に化かしている。写しを写すと、写しの欠けがそのまま正本になる（MODEL §8「値を別の場所から作り直すとき」） |
| B GAS が台帳の**全行・全状態**とシート2枚・カレンダーにだけある予定を読み、Worker の取り込みの窓口へ送る | **採用**。正本（台帳）から直接。GAS の反映1回が要る |
| C 人が台帳を CSV で書き出して入れる | 不可（オーナーの手が要る・個人情報が手元のファイルに出る） |

### 2-3. 照合をどう組むか（⑤）
| 手段 | 判定 |
|---|---|
| A 取り込みと同じ変換で「台帳→D1 の形」に直して比べる | **不可**。変換の誤りが両側に同じく入り、食い違い0と出る |
| B **逆向き**に比べる：Worker は `bookings` の行を「台帳の形」に戻す関数（④と同じ関数）で返し、GAS が台帳の生のセルと突き合わせる | **採用**。取り込み（順変換）と照合（逆変換）が別のコードになる。逆変換は④で割当器に渡すものと同じ＝照合が通れば④の入力も正しい |

### 2-4. 「自分が書いた予定」をどう見分けるか（⑥）
| 手段 | 判定 |
|---|---|
| A 説明欄に予約IDを焼き込む（設計04 §6 の初案） | 不可。説明欄は人が直せる。計画書 B5 が拡張プロパティに改めた |
| B 拡張プロパティ（GAS の `CalendarEvent.setTag/getTag`＝private extendedProperties）に予約IDを持たせ、**GAS の同期は印を読んで運ぶだけ**、外すかどうかは読む側（Worker）が `bookings` と突き合わせて決める | **採用**。外す判断を「印がある」だけで下さない（§3-6 の条件）。GAS の同期は外さない＝S1 の比較（設計54）の材料を変えない |
| C GAS の同期の段で印つきの予定を送らない | 不可。`bookings` に行が無い・時間が違う印つきの予定まで消え、空いていると誤る（§0 に反する） |
| D 予定IDを `bookings` に持ち、`calendar_events.event_id` と照らす | 補助として採用（既存の予定は印が無いため）。ただしトレーナーの予定IDは台帳に無い（col12 は B1 だけ）ので単独では足りない |

---

## 3. 形

### 3-1. migration 0041（新しい表を作るだけ）＋ 0042（calendar_events に1列）

**0041 は `CREATE TABLE IF NOT EXISTS`／`CREATE INDEX IF NOT EXISTS` だけ**（既存の表に ALTER しない・途中で落ちても同じファイルがそのまま通る＝I65 と同じ）。

```sql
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
-- 最後の砦（同じ開始時刻だけを止める。主たる守りは §3-4 の見張り）。
--   ★1796050800000 = 2026-12-01 00:00 JST。これより前の行は過去の記録として免除する
--     （過去に人が解消済みの重なりが残っていても取り込みを止めない）。定数は二度と動かさない。
CREATE UNIQUE INDEX IF NOT EXISTS ux_bk_trainer_slot  ON bookings(trainer_id, start_at)
  WHERE status = 'booked' AND occupies_trainer = 1 AND start_at >= 1796050800000;
CREATE UNIQUE INDEX IF NOT EXISTS ux_bk_facility_slot ON bookings(start_at)
  WHERE status = 'booked' AND occupies_facility = 1 AND start_at >= 1796050800000;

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
```

**★追記（2026-11-27・実装・決定0218 Q-C）**：上の `ux_bk_trainer_slot`・`ux_bk_facility_slot`（12/1 以降は同じ枠を一意）は **0041 では作らない**。オーナー回答は「わざとの重なり（ペアの2行・部屋が違う等）なら両方残す」で、この索引は両方を入れられない。取り込みの読むだけの段で `overlap_future` の**件数と形**（`trainer|facility` × `same_slot|partial` × `same_customer|other`・作業依頼の結果に出る）を数えてから、形（例：部屋の違う行を外す部分索引・わざとの形を規則として登録）を決め、**別の migration** で入れる。それまで S2 の取り込みは重なる行を全部書かずに行番号を出す（読むだけの段の判定・T6-10）。S3 の確定の重なりの守りは §3-4 (7) の見張り（変えた行が関わる重なりだけ）のまま（一意の索引に頼らない）。

0042（**別ファイル**・ALTER は1文だけ・`calendar_events` は世代で作り直す表）：
```sql
ALTER TABLE calendar_events ADD COLUMN src_rid TEXT;   -- 予定のタグ lbResId の値。NULL＝印なし（＝人の予定として扱う）
```
- ★既定値を入れない（MODEL §8）。NULL は「印が無い＝埋まり」で、安全側。
- 0042 は再実行で「列が既にある」で落ちる。migration の適用記録（wrangler の d1_migrations）に頼る。0041 と分けるのは、0042 が落ちても 0041 の表が残るようにするため。**本番の migration の適用が「1ファイルずつ記録される」かは未確認**（§13）。

### 3-2. 予約IDと session_id の作り方
| 行 | reservation_id | session_id |
|---|---|---|
| 台帳の行 | col8 の最初の `|` より前（前後の空白を落とす）＝今の GAS の取消・変更が行を探す鍵と同じ（PushToEdge.js:369〜372 の注記） | col11 |
| 台帳の行で col8 が空 | col11（session_id）。台帳の他の経路（`_edgeReservations`）と同じ順 | col11 |
| 台帳の行で両方が空 | `'N'` + base32hex(SHA-256(customer_id + '|' + start_ms + '|' + trainer_id + '|' + status + '|' + col10 の文字)) の先頭26字（行番号に依らない移行用の ID）。同じ値が2行に出たら `dup_id`（どちらも書かず数える）。**全状態で0件を合格の条件にしない代わりに、dup_id は全状態で0件を必須**（関門① 指摘8） | NULL |
| カレンダーにだけある予定（未登録客の仮押さえ・ブロック） | `'C'` + base32hex(SHA-256(calendar_id + '|' + event_uid)) の先頭26字 | NULL |
| 外部の予定（S3 の取込から） | 同上（kind=external・source_calendar_id／external_event_id で一意） | NULL |
| **S3 以降に Worker が作る予約** | `'W'` + 開始の JST `yyyyMMddHHmmss` + `'_'` + trainer_id + `'_'` + UUID の先頭8字（GAS の `'L'…` と同じ形＝台帳の col8 にそのまま入り、GAS の照合が完全一致で動く） | `'S'` + UUID（GAS と同じ） |

- 同じ reservation_id の台帳の行が2つ以上あれば `dup_id`（どちらも取り込まず数える・**合格には0件が必須**）。session_id の重複は `ux_bk_session` が止める（`dup_session` と数える）。
- ★予約IDに氏名・電話は入らない（trainer_id と時刻と乱数だけ）。

### 3-3. 操作ID
- 会員・トレーナーの画面：押した1回ごとに画面が UUID v4 を作り、**再送は同じ値**（S3 の画面・S4 で使う）。GAS の入口から Worker を呼ぶとき（S3）は GAS が `'G'` + UUID を作り、結果が分からなければ同じ値で照会する（計画書 §4-2）。
- 同じ op_id で request_hash が違う要求は **`OP_REUSED`（409）**。元の結果を返さない（別の操作の結果を成功と誤認しない・設計04 §5「別顧客を成功と誤認」の再発防止）。
- 同時に同じ op_id が2回来て主キーで衝突したら、`booking_ops` を読み直して1件目の結果を返す（設計04 §5）。
- まとめて予約は1件ずつ `op_id + '#' + 連番`。

### 3-4. 版と見張り（S3 の確定の batch が使う形。S2 は表と、本物の SQLite で通す検査だけ）
**原則：引当と枠の書き方は新しく書かない。** 今の作り直し（/quota/rebuild・I30）が使っている組み立てをそのまま使う：
`clearGenerationStatements`（quota-build.js:277・世代の印を外す）→ `quotaUpsertStatements`（同 221・枠とパックを世代 `?gen` で UPSERT・used に触れない）→ `allocationInsertStatements`（alloc-build.js:161・**削除の範囲は `recordsFrom`〜max(toMonth, maxResvMonth)**＝alloc-build.js:60〜64 の取り残し対策をそのまま）→ 支払い待ちの記録（`built_overage_json`・I44）→ **`markBuiltStatement`（sync-version.js:68〜・自分が読んだ source が今も同じなら built を進め、違えば 0 に倒す）**。並びも /quota/rebuild（routes/quota-rebuild.js:97〜143）と同じ。期間・範囲を確定の側で独自に作らない（関門① 2回目 指摘2）。
`?changed` は「この操作で状態を変えた・作った予約IDの集合」（予約＝1件・取消＝1件・変更＝旧と新の2件）。`?op` は op_id（`booking_ops` の主キー＝一意）。

```sql
-- (1) 頭：印と版と鮮度
INSERT INTO booking_guard (truth) SELECT 1 WHERE (SELECT truth FROM booking_meta WHERE id = 1) IS NOT 'd1';
INSERT INTO booking_member_rev (customer_id, rev, updated_at) VALUES (?cid, 0, ?now) ON CONFLICT(customer_id) DO NOTHING;
UPDATE booking_member_rev SET rev = rev + 1, updated_at = ?now WHERE customer_id = ?cid AND rev = ?rev;
INSERT INTO booking_guard (rev) SELECT 1 WHERE (SELECT rev FROM booking_member_rev WHERE customer_id = ?cid) IS NOT (?rev + 1);
--   契約の入力が新しいか（I31・Q9）。fresh.js の freshSqlFor と同じ3条件＋計算に使った世代と同じ（読んでから書くまでに押し出しが来た・作り直しが倒れた、を通さない）
INSERT INTO booking_guard (fresh) SELECT 1 WHERE NOT EXISTS (
  SELECT 1 FROM customer_sync_version
   WHERE customer_id = ?cid AND source_version = ?srcVer AND built_version = ?srcVer
     AND <freshSqlFor('')>);

-- (2) 状態の変更（取消・変更の旧）：期待の状態・顧客・時刻を条件にし、直後に同じ条件で確かめる（changes=0 は失敗にならない・設計04 §5）
UPDATE bookings SET status = ?newStatus, note_suffix = ?suffix, changed_to = ?toRid, updated_at = ?now, write_token = ?op
 WHERE reservation_id = ?oldRid AND status = 'booked' AND customer_id = ?cid AND start_at = ?expectStart;
INSERT INTO booking_guard (state) SELECT 1 WHERE NOT EXISTS (
  SELECT 1 FROM bookings WHERE reservation_id = ?oldRid AND status = ?newStatus AND write_token = ?op
     AND customer_id = ?cid AND start_at = ?expectStart);
--   会員の操作は ?cid が NULL でないことを入口で確かめる（customer_id = NULL は常に偽）。
--   未登録客の仮押さえ・ブロックの取消は別の条件（customer_id IS NULL AND kind = ?kind AND trainer_id = ?tid）で書く（S3 で入口ごとに固定）。

-- (3) 新しい予約（予約・変更の新）。write_token = ?op
INSERT INTO bookings (..., write_token) VALUES (..., ?op);   -- 主キー衝突・CHECK 違反・ux_bk_*_slot 違反は SQL のエラー＝batch ごと戻る

-- (4) 引当と枠（上の既存の組み立て・世代 ?gen）。used はトリガーだけ（I1）

-- (5) 見張り：引当
--   (a) 引当の行の相手が正しいか（source ごと・関門① 2回目 指摘1）
INSERT INTO booking_guard (alloc) SELECT 1 FROM reservation_allocations a
  LEFT JOIN bookings b ON b.alloc_key = a.reservation_id AND b.customer_id = a.customer_id   -- ★alloc_key は一意＝当たるのは0行か1行
 WHERE a.customer_id = ?cid AND a.resv_month BETWEEN ?delFrom AND ?delTo
   AND (b.reservation_id IS NULL OR b.status NOT IN ('booked','consumed')
        OR (a.source IN ('monthly','ticket','pair') AND b.consumes_quota <> 1)
        OR (a.source = 'transfer' AND NOT (b.kind = 'transfer' AND b.consumes_quota = 0))) LIMIT 1;
--   (b) 引当の集合が割当器の答え（allocationInsertStatements に渡したもの）と同じか
INSERT INTO booking_guard (alloc) SELECT 1
 WHERE (SELECT group_concat(k, ',') FROM (
          SELECT reservation_id || ':' || source || ':' || IFNULL(month_key,'') || ':' || IFNULL(pack_id,'') || ':' || units AS k
            FROM reservation_allocations WHERE customer_id = ?cid AND resv_month BETWEEN ?delFrom AND ?delTo ORDER BY k))
       IS NOT ?expectAllocDigest;
--   (c) paid の新しい予約で残数を使うものは、引当が必ずある（割当器が unallocated と答えた paid の予約を通さない）
INSERT INTO booking_guard (alloc) SELECT 1 FROM bookings b
 WHERE b.reservation_id IN (?changed) AND b.status = 'booked' AND b.consumes_quota = 1 AND b.payment_status = 'paid'
   AND NOT EXISTS (SELECT 1 FROM reservation_allocations a
                    WHERE a.reservation_id = b.alloc_key AND a.customer_id = b.customer_id AND a.source IN ('monthly','ticket','pair')) LIMIT 1;

-- (6) 見張り：枠（いまの世代の行だけを比べる・lent と支払い待ちも）
INSERT INTO booking_guard (quota) SELECT 1 FROM (<期待の行：month_key, used, lent, overage>) e
  LEFT JOIN monthly_quota q ON q.customer_id = ?cid AND q.month_key = e.month_key AND q.built_version = ?gen
 WHERE q.customer_id IS NULL OR q.used IS NOT e.used OR q.lent IS NOT e.lent OR q.overage IS NOT e.overage LIMIT 1;
INSERT INTO booking_guard (quota) SELECT 1 FROM (<期待の行：pack_id, used>) e
  LEFT JOIN ticket_packs p ON p.pack_id = e.pack_id AND p.built_version = ?gen
 WHERE p.pack_id IS NULL OR p.used IS NOT e.used OR p.opening_used IS NOT e.opening_used LIMIT 1;
INSERT INTO booking_guard (quota) SELECT 1 WHERE
  (SELECT COUNT(*) FROM monthly_quota WHERE customer_id = ?cid AND built_version = ?gen) IS NOT ?expectQuotaRows
  OR (SELECT COUNT(*) FROM ticket_packs WHERE customer_id = ?cid AND built_version = ?gen) IS NOT ?expectPackRows;

-- (7) 見張り：重なり（変えた・作った行が関わる重なりだけ）
INSERT INTO booking_guard (facility) SELECT 1 FROM bookings a JOIN bookings b
  ON a.reservation_id <> b.reservation_id AND a.start_at < b.end_at AND b.start_at < a.end_at
 WHERE a.reservation_id IN (?changed) AND a.status = 'booked' AND b.status = 'booked'
   AND a.occupies_facility = 1 AND b.occupies_facility = 1 LIMIT 1;
INSERT INTO booking_guard (trainer) SELECT 1 FROM bookings a JOIN bookings b
  ON a.reservation_id <> b.reservation_id AND a.trainer_id = b.trainer_id AND a.start_at < b.end_at AND b.start_at < a.end_at
 WHERE a.reservation_id IN (?changed) AND a.status = 'booked' AND b.status = 'booked'
   AND a.occupies_trainer = 1 AND b.occupies_trainer = 1 LIMIT 1;

-- (8) outbox（1件ずつ・job_id は op_id:kind）と、最後の砦
INSERT INTO booking_ops (op_id, op_kind, actor, customer_id, primary_rid, request_hash, result_json, created_at)
VALUES (?op, ?k, ?actor, ?cid,
        (SELECT reservation_id FROM bookings WHERE reservation_id = ?primaryRid AND write_token = ?op),   -- ★この batch で書いた行でなければ NULL＝戻る
        ?hash, ?result, ?now);
```
- **期待の値**（`?expectAllocDigest`・期待の枠の行・行数）は、(4) に渡したのと**同じ build の結果**（`buildQuotaForCustomer`・`buildAllocationsForCustomer` の戻り）から1か所の関数 `allocExpect(built)` で作る。期待の used は「その月／パックを指す引当の units の合計」（トリガー 0009:89〜127 が足す量と同じ定義）。★**ticket_packs.used は引当の units だけで、opening_used（移行前の使用・0011）を含めない**。opening_used は build の値と別に比べる（(6) の pack の比較に `p.opening_used IS NOT e.opening_used` を足す）。★トリガーの結果・範囲の取り違え・世代の取り違え・割り込みを見る見張りで、割当器そのものの誤りは見ない（それは割当器の単一ソース＝allocate-drift.test.js と S1 の比較が守る）。
- **残数の超過**：会員の通常の予約（paid）は、割当器がその予約を unallocated と答えたら batch を作らずに `NO_REMAIN`（今の GAS と同じ判定・I85）。作ってしまっても (5)(c) で戻る。
- **支払い前の仮押さえ（unpaid）**（関門① 2回目 指摘4）：割当器が割り当てたら通常の引当（used に入る）、超過なら**引当なし・used に入らず**、その月の overage が1増える（alloc-build.js:96〜110・決定0068）。(6) は overage も期待と比べる。`built_overage_json`（I44）の書き方は今の作り直しと同じ（S3 の batch に同じ文を入れる）。
- 最後の砦と状態の確認は `write_token = ?op`（op_id は `booking_ops` の主キー＝一意。時刻では見分けない・関門① 2回目 指摘5）。同じIDの古い行が在るだけでは通らない。
- **世代の契約（S3 はこのとおりに作る・関門① 3回目 指摘2・3）**：
  - `?gen = ?srcVer`＝確定の前に読んだ source_version。(1) で「今も同じ・新しい」を確かめ、(4) の最後の `markBuiltStatement(?srcVer)` で built を進める（同じ世代の使い回しは `clearGenerationStatements` が今と同じく扱う・I6）。
  - **予約の変更は source_version を進めない**（source は GAS が押し出す契約の入力の世代のまま）。予約の入力（bookings）の同時の書き込みは**会員ごとの版**（booking_member_rev）が守る。
  - したがって truth=d1 の後は、**/quota/rebuild（I30）も会員ごとの版を同じ形で進めて見張る**。形（関門① 4回目 指摘2）：rebuild は計算の前に `booking_member_rev.rev` を読み（行が無ければ 0）、batch の頭（今の入力の入れ替え・source の bump の前）に確定と同じ3文（行を作る・`WHERE rev=?readRev` で進める・`rev IS NOT ?readRev+1` なら見張り rev）。**truth='d1' のときだけ**行う（ledger の間は今の rebuild を1文字も変えない）。REV で戻った側は、版と入力を読み直して計算し直し、1回だけやり直す（確定は `REV_CONFLICT` を返す前に1回・rebuild は修復の巡回が次に拾う）。D1 の batch は直列なので、読み直した側は通る（同じ会員への書き込みが続く限り遅れるだけで、毎回戻る循環にはならない）。予約の入力の出どころは RESV_CALC_SOURCE=d1（§4）。
  - 写しの印（dirty_seq・covers・I79）は今のまま（S3 は GAS がカレンダー・台帳を書くので写しの経路が残る）。(1) は freshSqlFor をそのまま使い、covers が dirty を覆っていなければ `NOT_FRESH`。
  - 支払い待ち（built_overage_json）・行数（built_quota_rows／built_pack_rows）・範囲（built_from/to_month）は /quota/rebuild と同じ文で同じ batch に書く。
- 見張りの重なりは**変えた行が関わる重なりだけ**を見る。12/1 より前の解消済みの重なりで関係の無い確定が落ちない。
- 制約の名前 → S3 の応答コード：`REV`→`REV_CONFLICT`（計算し直して1回だけ再試行）／`FACILITY`・`TRAINER`・UNIQUE `ux_bk_*_slot`→`SLOT_TAKEN`／`TRUTH`→`NOT_READY`（何も書いていない）／`STATE`→`STATE_CONFLICT`（もう取消・変更済み）／`ALLOC`・`QUOTA`→`INTERNAL_MISMATCH`（何も書いていない・日次点検へ数を出す）／`FRESH`→`NOT_FRESH`（「少し時間をおいて」・Q9・修復の巡回が作り直すのを待つ）。BUSY（GAS のロック・I81）とは別のコード。
- **見張りを1行外すと該当の検査が落ちることを本物の SQLite で確かめる**（§9 T3〜T5b）。D1 の身代わりは制約を再現しない（MODEL §8）。

### 3-5. 取り込み（⑤）：GAS → Worker `/resv/import`（合言葉 `EDGE_SECRET`・I15）
**GAS 側 `lbResvExport(runId)`**（作業依頼から呼ぶ。トリガーを作らない）：
1. 台帳の全行（2行目〜最終行・15列）を1回で読む。**全状態**（confirmed・consumed・cancelled・changed・それ以外）。
2. シート `transfer_credits`（6列）と `cancel_notes`（14列）を1回ずつ読む。
3. カレンダーにだけある予定：今日0時〜予約できる最終日（`_lbBookingHorizonEnd`）の B1 とトレーナー個人カレンダーで、
   - 説明欄に `channel：admin_hold` を含む予定＝未登録客の仮押さえ、`makeBlock` が書いた予定＝ブロック、を拾う（説明欄の固定の文で決める・タイトルの氏名は読まない）。
   - 台帳の行と重なるもの（B1 の予定ID＝col12 が一致、またはトレーナー・開始時刻が一致する生きた行）は取り込まない（二重にしない）。
   - それ以外の埋まり（HPB の予約・人が入れた休憩・ブロック）は **取り込まない**＝今までどおり `calendar_events` の埋まりのまま（S3 で取込の経路を設計する）。
4. 500行ずつ送る：`{runId, part, kind:'ledger'|'calendar'|'tcredit'|'cnote', rows:[{rowNo, cells:[…]}]}`。**台帳の行は生のセルのまま**（変換は Worker の1か所）。日付のセルは GAS が `getTime()` に直す（PushToEdge.js:875 と同じ）。col1（顧客名）・col3（LINE ID）・col5（トレーナー名）は**送らない**（空にして送る）。未登録客の仮押さえの表示名は guest_name のためにだけ送る。
4b. 今日以降の生きた台帳の行には、`_lbResvMatchEvents`（§3-6）で拾えたトレーナーの予定ID を `trainerEventId` として添える（拾えなければ空＝その予定は印があっても外さない）。
5. 最後に `{runId, final:true, counts}`（台帳の行数・状態ごとの数・シートの行数・拾えたトレーナーの予定ID の数）。

**Worker 側**：
- `booking_meta.truth` が `'ledger'` でなければ**全部断る**（`TRUTH_IS_D1`）。S3 の切り替え後に取り込みが正本を上書きしないため（§10-7）。判定は書く batch の頭の見張り（`INSERT INTO booking_guard (ledger) SELECT 1 WHERE (SELECT truth FROM booking_meta WHERE id=1) IS NOT 'ledger'`＝`BOOKING_GUARD_LEDGER`）で行う＝読んでから書くまでの間に切り替わっても書かない。
- 行ごとに順変換（下の表）→ `INSERT … ON CONFLICT(reservation_id) DO UPDATE … WHERE bookings.origin = excluded.origin AND bookings.origin IN ('ledger','calendar')`。**origin='worker' の行は上書きしない・origin の違う同じIDは上書きしない**（`origin_collision` と数え、その part を書かない・関門① 指摘14）。
- 変換できない行は書かず、**理由のコードと行番号だけ**を数えて返す（`no_id`・`dup_id`・`bad_date`・`bad_status`・`no_trainer_future`・`bad_attendee`・`overlap_future` 等）。黙って捨てない・黙って既定値にしない（I64 と同じ）。
- **1回の要求（part）は2段**（関門① 指摘3）：
  1. 読むだけの段：part の行を順変換し、12/1 以降の booked の行どうし（part の中・既に D1 にある行の両方）の施設・トレーナーの重なりを Worker のコードで数える（区間の比較は calclass.js の `overlaps`＝読めない値は「重なる」に倒す）。重なる行は**全部**書かない（`overlap_future`・どちらが正しいかは決めない）。
  2. 書く段：残りを1つの batch。頭に `BOOKING_GUARD_LEDGER` と **借りる印の見張り**（`INSERT INTO booking_guard (run) SELECT 1 WHERE (SELECT active_run FROM booking_meta WHERE id=1) IS NOT ?runId OR (SELECT active_until FROM booking_meta WHERE id=1) < ?now`）。`ux_bk_*_slot` 等で batch が落ちたら**その part を丸ごと書かず** `part_rejected` と理由の制約名を返す（部分的に書かない）。
  - 印の文は**要求の種類ごとに並びが違う**（関門① 4回目 指摘1。上の「頭に見張り run」は part と final のこと）。`O` は「`active_run IS NOT ?runId OR active_until < ?now` なら見張り run」：
    | 要求 | batch の並び |
    |---|---|
    | start | `LEDGER` → 取る `UPDATE booking_meta SET active_run=?runId, active_until=?now+900000 WHERE id=1 AND (active_run IS NULL OR active_until < ?now)` → `O`（取れなかった＝他の回が持っている）→ `booking_import_runs` に行 |
    | part | `LEDGER` → `O` → 延ばす `UPDATE … SET active_until=?now+900000, data_rev=data_rev+1 WHERE id=1 AND active_run=?runId AND active_until >= ?now` → `O` → 行の書き込み |
    | final | `LEDGER` → `O` → `booking_import_runs.finished_at` → 放す `UPDATE … SET active_run=NULL, active_until=NULL WHERE id=1 AND active_run=?runId` |
    | reset | `LEDGER` → **見張り run：`active_run IS NOT NULL AND active_until >= ?now`（有効な印があれば、同じ runId でも断る＝進行中の回を壊さない）** → 取る `UPDATE … SET active_run=?resetId, active_until=?now+900000 WHERE id=1 AND (active_run IS NULL OR active_until < ?now)`（`?resetId` は `'reset:'`＋UUID＝取り込みの runId と同じ値にならない）→ `active_run IS NOT ?resetId` なら見張り run → origin ledger／calendar の行を消す → `data_rev=data_rev+1` → 放す。truth が ledger のときだけ（reset の後は、取り込み→3つの検査をやり直すまで truth を変えられない＝§5-2 の data_rev） |
  - ★**作業依頼は同時に走りうる**（関門① 2回目 指摘6：`edgeJobPoll` は Worker が isWrite と答えた op だけ ScriptLock を取る・gas/EdgeJob.js:248〜280）。だから排他を D1 に置く：取り込みの最初の要求 `{start:true}` が `booking_meta.active_run` を1文の条件つき UPDATE（NULL か期限切れのときだけ自分の runId に）で取り、取れなければ `RUN_BUSY` で何もしない。part・final・reset・`/resv/truth` は全部この印を見る（truth の切り替えは active_run が NULL のときだけ）。final で放す。期限は15分（part ごとに延ばす）。
  - あわせて**取り込み・reset・照合・比較・owncopy の op は全部** Worker の書き込みの op の一覧（isWrite）に入れ、GAS 側でも ScriptLock を持って走る（台帳・カレンダーを読む間・指紋を作る間に GAS の書き込みと重ならない）。どれも台帳・シートは書かない。
  - 読むだけの段と書く段の間に入れるのは、印を持つこの回だけ。
  - 1 part の行数は D1 の1回の batch の文の上限に合わせて決める（500 は上限の仮置き・§13）。
- `final` で：この runId に一度も出てこなかった origin='ledger' の行を `stale_d1_only` として**数えるだけ**（消さない）。`booking_import_runs.finished_at` を入れる（途中の回は照合・比較・truth の切り替えに使わない）。

**順変換（台帳 → bookings）**
| bookings | 台帳 | 規則 |
|---|---|---|
| status | col6 | confirmed→booked・consumed→consumed・cancelled→cancelled・changed→changed（MODEL §4・`_edgeReservations` と同じ語彙表）。それ以外は `bad_status` |
| start_at | col0 | GAS が送ったミリ秒。数でなければ `bad_date` |
| end_at | col0・col13 | 体験（book_type に「体験」）は `TRIAL_SESSION_MINUTES`、それ以外は `SESSION_MINUTES`（`_edgeReservations` と同じ）。**分の値は GAS が final で送る**（Worker に複製しない） |
| kind | col13・col9 | 体験→trial・channel=transfer→transfer・それ以外 normal（同上） |
| trainer_id | col4 | 空のとき：開始が今より前なら `''` かつ occupies_trainer=0（過去の記録として残す）・**今以降なら `no_trainer_future` で書かない**（S3 の前にオーナーが台帳を直す・§11 Q-B） |
| occupies_facility / occupies_trainer | col13 | 通常の種別は 1／1。★**book_type に「オンライン」を含む行**は、今の GAS では 1F に置いてトレーナーだけを塞ぐ扱い（LineBooking.js:5716・PushToEdge.js:2172〜2184）。開始が今より前なら 0／1（記録）・**今以降なら `unknown_occupancy` で書かない**（Q5 でオンラインの占有は別に設計すると決まっている＝推測で埋めない。オーナーへ行番号）。trainer が `''` の過去行は 1／0。legacy_derived=1 |
| consumes_quota | col2・col6・col9 | 「割当器の入力に入る行か」と同じ条件（customer_id あり・confirmed/consumed）かつ channel ≠ transfer → 1。それ以外 0。★**§5 の性質検査で、引当がある行と consumes_quota=1 の行が一致することを別のコードで確かめる** |
| payment_status | — | **'unknown'**（台帳に支払いの状態の列が無い。col7 payment_flag は振替の手動請求の印で、支払いの状態ではない・LineBooking.js:8352）。割当器はこの列を読まない（allocate.js:551〜582）＝残数は変わらない。S3 以降に作る行だけ paid／unpaid（CHECK） |
| attendee_count | col14 | 空→1・1/2 以外は `bad_attendee` |
| note_suffix・changed_to | col8 | 最初の `|` から後ろが §1 の機械の文の形（`無料取消`・`当日消化取消`・`無料取消（オーナー権限 …）`・`→X|…`・`重複解消`）に合えばそのまま、合わなければ `'?other'`（`note_other` と数える）／`|→X` の X |
| recorded_at_raw | col10 | 文字にしたもの（日付型なら GAS が `getTime()` の文字） |
| b1_event_id | col12 | そのまま（空は NULL） |
| guest_name | col1 | **customer_id が空の行だけ** GAS が送る。会員の行の氏名は送らない |

- `overlap_future`：12/1 以降で booked どうしが重なる行は、`ux_bk_*_slot` か見張りで落ちる。**実際の二重予約がいま台帳にある**という意味なので、書かずに数え、台帳の行番号をオーナーへ（本番に出てはいけないもの＝勝手に直さずアラート・憲法 §8-4）。
- 振替権：`credit_id = 'TC' + source_reservation_id`。source が空の行は `'TC_ROW' + 行番号`（行の挿入で番号がずれるため、**source が空の行は照合で必ず数える**）。
- キャンセルの記録：14列をそのまま（日時は ms）。ひとこと（note）は**シートで既に消えていれば NULL**。

### 3-6. 自分が書いた予定の印（⑥）
- **タグの名前は `lbResId`、値は reservation_id**（GAS の `CalendarEvent.setTag('lbResId', rid)`）。
- **S2 の GAS（カレンダー同期）**：`buildCalSyncPayload` で、effect が busy／room_busy の予定**だけ** `ev.getTag('lbResId')` を読み、あれば `srcRid` として送る（shift・休憩には読まない＝呼ぶ回数を絞る）。スイッチ `LB_CALSYNC_TAG`（既定 off・切替関数 `lbCalsyncTagSetOn/Off`）。on にすると `LB_CALSYNC_RULE_VERSION` を上げた扱い（世代を作り直す）。
- Worker の calsync：`src_rid` を受けて保存（1〜64字・`[A-Za-z0-9_]` だけ・それ以外は `BAD_SRC_RID` で**世代を公開しない**）。差分の比較 `EV_CMP` と GAS の `_calsyncHash` に `src_rid` を入れる（印だけが変わったときも反映する）。
  - ★いまの2つは項目が揃っていない（EV_CMP は role・trainer_id を見るが `_calsyncHash` は見ない・calsync.js:498・PushToEdge.js:2222）。unchanged の判定は content_hash だけでは決めない作り（calsync.js:371〜380）だが、**この変更で両方を同じ項目（calendarId・eventId・role・trainerId・effect・reason・startAt・endAt・allDay・srcRid）に揃える**。揃えたら `LB_CALSYNC_RULE_VERSION` を上げる（世代の作り直し1回）。
  - 出す順（関門① 2回目 指摘8）：① Worker と 0042（`srcRid` を任意の鍵として受ける・無ければ NULL）→ ② GAS の反映（項目を揃えた `_calsyncHash`・`LB_CALSYNC_RULE_VERSION` を上げる＝全件の新しい世代を1回作る）→ ③ 付け直し → ④ `LB_CALSYNC_TAG` on（規則の版の扱いでもう1回全件）。②と④を分けるのは、項目を揃えた影響と印の影響を別々に見るため。全件の作り直し1回の書き込みの行数（calendar_events の行数）を②の前に作業依頼で数える。0042 が当たっていない Worker に②の GAS が来ても、srcRid の鍵は④まで送らないので落ちない。T11 は EV の SQL・差分の SELECT／UPDATE／INSERT の全部に src_rid が入っていることを見る。
  - スイッチ off のとき：`getTag` を呼ばず、送る予定の形に `srcRid` の鍵を足さない。★ただしハッシュの項目を揃えるので**off でも content_hash は変わる**（中身が同じでも1回だけ作り直しになる）。「off で送り物が今と同じ」は**予定の配列の JSON** で検査する（T11）。
- `readCalendar`（calread.js）の返す予定の形に `srcRid` を足す（**全部の読み手がこの関数を通る**今の原則のまま・関門① 指摘11）。
- **外す判断は読む側の1つの関数** `worker/src/lib/own-copy.js` `ownCopyVerdict(ev, booking)`、それを `readCalendar` の結果と bookings に当てる関数 `readCalendarWithoutOwn(env, opts)`（★S2 で実際に配線する＝計画書 ⑥。ただし**顧客・トレーナーの経路からは呼ばない**。呼ぶのは比べる窓口 `/resv/owncopy-status` だけ＝外した数・own_unknown・own_mismatch・own_bad を件数で返し `booking_checks` に残す。bookings が読めない・D1 の読みが失敗したら calendar 全体を `usable:false` で返す＝外さない）：

| 予定（calendar_events） | bookings の行 | 判定 |
|---|---|---|
| src_rid が NULL | — | **埋まりのまま**（人の予定・印の無い古い予定） |
| src_rid あり・行が無い | — | **埋まりのまま**・`own_unknown` と数える |
| src_rid あり・行がある（状態は問わない） | **予定ID が行の保存した予定ID と一致**（role=capacity_b1 は `b1_event_id`、role=trainer は `trainer_event_id`。比べる前に両側を1か所の関数 `normEventId` に通す：calendar_events 側だけ末尾の `#開始ms` を外す・`@google.com` の有無をそろえる。繰り返し予定の別の回は同じ ID になりうるが、下の時刻の一致で区別する）**かつ** role=trainer は同じトレーナー・start/end 完全一致／role=capacity_b1 は start/end 完全一致・occupies_facility=1 | **外す**。booked なら予約は bookings の行で数える。cancelled／changed／consumed なら取り消した予約の残り（取消・変更しても bookings の start/end・trainer・予定ID は変えない） |
| src_rid あり・行がある | 予定ID が一致しない・行に予定ID が無い（取り込んだ古い行でトレーナーの予定ID を拾えなかった）・時間かトレーナーが違う | **埋まりのまま**・`own_mismatch`／`own_unknown`（印の複製・誤った印・別の予定を、予約の残りと取り違えない・関門① 2回目 指摘7） |
| 値が壊れている（src_rid の形・時刻が数でない） | — | **埋まりのまま**・`own_bad` |

- 既存の予定には印も、トレーナーの予定ID も無い。**S2 の GAS に照合の関数 `_lbResvMatchEvents`（1か所）**を置き、取り込み（`trainer_event_id` を送る）と印の付け直し `lbResvTagBackfill`（作業依頼から・dry 既定）の両方がこれを使う：今日以降の B1 の予定は col12 の予定IDが一致するものだけ、トレーナーの予定は「同じトレーナー・同じ開始・`✅` で始まる・台帳の生きた行がちょうど1件・その予定に別の印が無い」のときだけ。0件・複数は拾わない（＝埋まりのまま・安全側）。実行は S3 の切り替えの前（§10-9）。
- ★印を**書く**のは S3 から（GAS の書き込みの経路が Worker の確定の後にカレンダーを書くとき）。S2 は付け直しの作業依頼だけが書く。

### 3-7. 個人情報（どこに出て誰が読めるか）
| 場所 | 入るもの | 誰が読めるか |
|---|---|---|
| `bookings` | customer_id・trainer_id・時刻・状態・**未登録客の表示名（guest_name）だけ**。会員の氏名・LINE ID は入れない（今の `reservations` が持つ customer_name より狭い） | Cloudflare の管理者と Worker（今の D1 と同じ） |
| `booking_cancel_notes` | ★ひとこと（会員が書いた自由な文＝個人情報になりうる）。1年で NULL・ID は2年で NULL（シートと同じ規則。D1 側で消す処理は S3・§10-6） | 同 |
| `booking_transfer_credits` | customer_id・時刻・★note（人が書く無効化の履歴＝自由な文。個人情報になりうる） | 同 |
| 台帳の備考の手書きの部分 | **D1 に写さない**（機械の文の形に合わないものは `'?other'`） | — |
| `booking_outbox`・`booking_ops` | ID・時刻・種別・固定のコードだけ（payload に氏名・送り先を入れない・30日で payload を空に） | 同 |
| 取り込み・照合・④の比較の応答 | **件数・理由のコード・台帳の行番号だけ**。予約ID・顧客ID・氏名を返さない | 作業依頼の結果（読み取りの鍵・`_ejScrub`・I28） |
| GAS → Worker の送信 | 台帳のセルのうち col1・col3・col5 を空にしたもの（未登録客の表示名だけ例外）・シート2枚の行 | 通信路（HTTPS）と Worker |
| Worker の応答・例外・Cloudflare のログ | **要求の本文・自由な文・ID を出さない**（400／500 も固定のコードだけ。`console.*` に行の中身を渡さない・T12） | Cloudflare のアカウントでログを見られる人 |
| D1 を読める主体 | Cloudflare のアカウントの管理者・Worker・D1 の書き出し（Time Travel の復元を含む）を操作できる人・デプロイの鍵（GitHub Secrets `CLOUDFLARE_API_TOKEN`）を使えるワークフロー | （今の D1 と同じ範囲。新しく人が読める場所は作らない） |
| 公開リポジトリ | **本番の値を貼らない**。検査の固定値は架空（`テスト 太郎`・`U0000…`）。push 前の検査（I75） | 誰でも |

---

## 4. ④ 作り直しの予約の入力を bookings から作る

- 関数 `worker/src/lib/resv-input.js` `ledgerRowsFromBookings(rows)`：bookings の行 → 台帳の形の配列（長さ15）。
  - col0＝start_at（ミリ秒・`calc_reservation_rows` と同じ）・col2＝customer_id・col4＝trainer_id・col6＝逆の語彙（booked→confirmed）・col7＝payment_flag・col8＝reservation_id + note_suffix・col9＝channel・col10＝recorded_at_raw・col11＝session_id・col12＝b1_event_id・col13＝book_type・col14＝attendee_count。col1・col3・col5 は ''（割当器は読まない）。
  - 割当器に渡すのは今と同じ条件（confirmed／consumed かつ customer_id あり）。鍵は `session_id || reservation_id`（`_edgeCalcReservations` と同じ順）。
- `loadCalcInput`（worker/src/calc.js:24）に**入力の出どころを選ぶ引数**を足す：`source: 'ledger'`（既定・今と同じ）／`'d1'`（S3 から）。S2 では本番のどの経路も `'d1'` を渡さない。切替は `wrangler.toml` の `[vars] RESV_CALC_SOURCE`（**S2 では足さない**＝値が無い＝ledger。S3 の単独の PR で足す）。
- 比べる窓口 `/resv/compare-calc`（合言葉・作業依頼から）：会員ごとに「今の入力（calc_reservation_rows）」と「bookings から作った入力」で割当器を回し、**結果（月ごとの枠・パック・引当・問題）を正規化して比べ**、一致・不一致（理由のコード別）・比べられない（材料が無い・古い・世代が新しくない＝I31）を件数で返す。**比べられないを一致と数えない**。
- 読む値は `bookings` の origin・status に関係なく全行（割当器が confirmed／consumed で絞る）。
- ★ID の無い台帳の行：今の入力では割当器が `'row'+i`（行の位置）を鍵にし、bookings からの入力では `'N'…` になる。比べるときは両側の鍵を1か所の関数 `stableSessionKey(row)`（§3-2 の 'N' のハッシュと同じ計算・calc_reservation_rows の row_json から作れる）に通してから比べる（鍵の違いだけで不一致と数えない・本当の差は残す）。
- **鮮度（関門① 指摘9）**：比べるのは `booking_import_runs.finished_at` のある**最新の回**の後だけ。比べる側の材料（calc の3入力）は I53 と同じく同じ回・45分未満のときだけ。台帳はその間も動く（予約が入る）ので、**差が出た会員は次の回（取り込み→比較をもう一度）でも同じ差のときだけ `mismatch`**、1回だけの差は `moved` と数える（一致とは数えない）。取り込み→比較は作業依頼で夜（予約の少ない時間）に続けて流す。

---

## 5. 照合（⑤の合格の判定）

**GAS 側 `lbResvReconcile(runId)`**（作業依頼から。S3 の14日照合でも毎日使う＝§10-12）：
1. 台帳の全行を読む（取り込みと同じ範囲）。
2. Worker の `/resv/rows?part=N`（合言葉）から、bookings を**逆変換した台帳の形**（④の関数）と reservation_id・origin を500行ずつ受ける。col1・col3・col5 は返さない。
3. 行ごとに台帳の生のセルと比べる（col0・2・4・6・7・8・9・11・12・13・14 と、col10 は文字の一致）。
4. 結果は件数だけ：`match`／`missing_in_d1`（台帳にあって D1 に無い）／`d1_only`（D1 にあって台帳に無い・origin=ledger）／`field:<列番号>`（列ごと）／`skipped:<取り込みの理由コード>`。不一致の行は**台帳の行番号だけ**（最大50）を作業依頼の結果へ（`_ejScrub` を通す）。
5. 振替権・キャンセルの記録も同じ形で（行数と列ごとの不一致）。
6. カレンダーにだけある予定：`kind IN ('admin_hold','block')` の件数と、カレンダーで拾った件数を比べる。

**導出した列の性質検査（逆変換では台帳に戻せない列を、別のコードで確かめる・関門① 指摘7）**
- end_at：今日以降の行は、B1 の予定（col12 の予定ID）の終わりの時刻と一致するか（GAS の `lbResvReconcile` がカレンダーを読む）。予定が無い・違う → `end_mismatch`。
- consumes_quota：「consumes_quota=1 かつ booked／consumed」の行の集合と、`reservation_allocations` の source が monthly／ticket／pair の予約の集合、「kind=transfer かつ booked／consumed」と source=transfer の集合、がそれぞれ一致するか（作り直しの後・Worker の SQL で。順変換の JS とは別）。★割当器が unallocated（超過）とした予約は引当が無いので、その件数（overage）を差として並べ、それ以外の差を0にする。
- kind・占有2軸：kind=trial ⇔ book_type に「体験」、kind=transfer ⇔ channel=transfer、occupies_facility=0 ⇔ オンラインの過去行、を SQL で数える（順変換の JS とは別）。
- payment_status：取り込んだ行は全部 unknown（それ以外があれば誤り）。

**S2 の合格の線（S3 に入る条件の一部）**
```
□ 取り込みが final まで通る（理由のコードごとの件数を記録）
□ 照合：missing_in_d1 0・d1_only 0・field 0・性質検査 0・skipped は no_trainer_future 0・unknown_occupancy 0・overlap_future 0・dup_id 0・origin_collision 0・part_rejected 0（note_other は数を記録する）
□ ④の比較：全会員で一致（比べられない 0・不一致 0）
□ 振替権・キャンセルの記録の照合が一致
□ 見張りの検査（§9 T3〜T5）が本物の SQLite で通り、1行外すと落ちる
□ 取り込みを2回続けて流しても bookings が変わらない（冪等）
□ owncopy-status（付け直しの後に読む）：own_bad 0・own_mismatch 0・own_unknown 0（印は当社しか書かないので、行の無い印・合わない印は0のはず）。印の無い `[RESERVED]`／`✅`（付け直しで拾えなかった予定）は `untagged_reserved` として数を記録するだけ（埋まりのまま＝安全側。同じ時間の予約と重なるだけで枠は減らない）
```
照合・比較・owncopy の結果は `booking_checks` に1行ずつ残す（ok は母数 > 0 かつ不一致0・比べられない0 **かつ src_seq_start = src_seq_end** のときだけ 1。owncopy の「不一致」は own_bad・own_mismatch・own_unknown の合計。untagged_reserved は ok に入れない）。
- **カレンダーの世代**（関門① 9回目）：owncopy の検査は、読んだ公開中の世代（`calendar_active.generation`）を `booking_checks.cal_gen` に残す。truth の切り替えは owncopy の cal_gen が**今の公開中の世代と同じ**ことも見張る（合格の後にカレンダー同期が別の世代を公開したら owncopy をやり直す）。
- **保存は1つの batch**（関門① 7回目 指摘1）：頭で ①対象の回が finished・最新の回 ②`active_run IS NULL` ③今の `booking_meta.data_rev` が検査を始めたときの値と同じ、を見張り（外れたら見張り `ready`＝何も残さない＝`CHECK_STALE` を返す）→ `booking_checks` を UPSERT。
- **台帳の指紋**（関門① 8回目）：GAS は取り込みの final と、各検査の始めと終わりに、台帳の全セル（15列）・`transfer_credits`・`cancel_notes` の SHA-256（`_lbResvSourceFp`・1か所）を作る（中身は送らない）。★**ハッシュの前の符号化を固定する**（関門① 9・10回目）：すべての要素を同じ自己区切りの形 **`型の印1バイト ＋ 長さ4バイト（符号なし・ビッグエンディアン）＋ 値のバイト列（UTF-8）`** で並べる。要素の並びは、シートごとに「シート名（型 'S'）・行数（型 'R'・値は十進の文字）・列数（型 'C'）」、続けて行の順・列の順にセル（型 空 'E'・文字 'T'・数 'N'＝String()・日付 'D'＝getTime() の十進・真偽 'B'＝'1'/'0'）。シートの順は 台帳→transfer_credits→cancel_notes の固定。final と検査で同じ関数を使い、T5b で「隣り合うセルの境目だけが違う2つの台帳の指紋が違う」ことを確かめる。検査は始めと終わりの指紋が同じでなければ ok=0。truth の切り替えは**3つの検査の src_fp_start・src_fp_end がすべて最新の回の final の src_fp と同じ**ことも見張る（§5-2 ③）＝検査と検査の間に人がシートを直しても、別々の台帳の状態に対する合格を集めて切り替えられない。
- **台帳の側が検査の間に変わる**（関門① 7回目 指摘2）：GAS の照合 `lbResvReconcile` は始めと終わりに LB_DW_SEQ（予約・取消・変更の書き込みで進む通し番号・I32）を読んで送り、違えば ok=0。照合・比較・owncopy の op は（取り込み・reset と同じく）**書き込みの op として ScriptLock を持って走る**（§3-5 の一覧が唯一の定義）。★ScriptLock と通し番号が守れるのは GAS の書き込みの経路だけで、**人がシートを手で直す**ことは見えない。だから **truth を d1 に変える最後の取り込み→3つの検査→切り替えは、S3 の切り替えの手順の「受付を止めている間」に行う**（設計04 §11・S3 の手順に固定・§10-7）。

### 5-2. truth を d1 に変える操作（S3 の切り替えで使う。S2 で作る）
- 窓口 `/resv/truth`（合言葉・作業依頼から・`{to:'d1'|'ledger'}`）。**任意の UPDATE を手順にしない**（関門① 指摘14）。
- `to:'d1'` は1つの batch で：⓪期限切れの印を回収する（`UPDATE booking_meta SET active_run=NULL, active_until=NULL WHERE id=1 AND active_until < ?now`＝データには触らない・止まった回や reset の印が残っても待てば切り替えられる）①`active_run` が NULL（有効な取り込み・reset の最中でない）②最新の取り込みの回が finished ③その回の `booking_checks` の reconcile／compare／owncopy がすべて ok=1 **かつ data_rev が今の booking_meta.data_rev と同じ**（合格の後に reset・再取り込みがあれば古い合格は使えない・関門① 6回目 指摘1）**かつ src_fp_start = src_fp_end = 最新の回の final の src_fp**（関門① 8回目）**かつ owncopy の cal_gen が今の calendar_active.generation と同じ**（関門① 9回目）④その回の finished から60分以内、を SQL で確かめ、外れたら見張り `BOOKING_GUARD_READY` で戻す → `UPDATE booking_meta SET truth='d1', changed_at=?now WHERE id=1 AND truth='ledger' AND active_run IS NULL` → 直後に `truth IS NOT 'd1'` なら見張り ready（関門① 3回目 指摘4）。
- `to:'ledger'`（戻す）は設計04 §11 の手順（D1→台帳の反映と双方向の一致）の後だけ。S3 の設計で手順を1コマンドにする。S2 では窓口と検査だけ作り、本番では呼ばない。

---

## 6. 触る表と不変条件（MODEL の番号）

| 触るもの | どう | 守る不変条件 |
|---|---|---|
| 新しい表10（0041） | 作るだけ | I65 と同じ作法（CREATE IF NOT EXISTS だけ） |
| `calendar_events` | 列 `src_rid` を足す（0042）・calsync が書く | I74（unchanged の判定は src_rid を含めて正しく）・§0（NULL は埋まり） |
| `reservations`・`calc_reservation_rows`・`monthly_quota`・`ticket_packs`・`reservation_allocations` | **触らない** | I1〜I9・I30〜I33・B1 |
| `op_log`（0009） | 触らない（使わない） | — |
| GAS：`lbResvExport`・`lbResvReconcile`・`lbResvTagBackfill`（作業依頼の op に足す）・`buildCalSyncPayload`（スイッチの後ろでタグを読む） | 足す | I15・I28・I74・I75・I81（★取り込み・reset・照合・比較・owncopy の op は**書き込みの op として ScriptLock を持って走る**＝§3-5 の一覧が唯一の定義。台帳もシートも書かない。付け直しはカレンダーの予定のタグだけを書く）・I83（write-shadow の材料・答えを変えない） |
| Worker：`/resv/import`・`/resv/rows`・`/resv/compare-calc`・`/resv/owncopy-status`・`/resv/truth`・`own-copy.js`・`resv-input.js`・calread.js（`srcRid` を返す）・calsync の受け口 | 足す | I15・I31・I85（割当器は allocate.js をそのまま呼ぶ） |

**MODEL §3 に足す予定の不変条件**（実装の PR で検査と一緒に足す。番号は実装時の空き）：
- B-1 **`bookings` を書くのは S2 では取り込み（origin ledger／calendar）だけ。`booking_meta.truth = 'd1'` の後は取り込みは何も書かない**（見張り `truth`）。
- B-2 **取り込みは origin='worker' の行を上書きしない**。
- B-3 **確定の batch は「印・版・状態の変更と確認・予約・引当の入れ替え・見張り（引当・残数・施設・トレーナー）・outbox・操作ID」を全部か無か**（§3-4 の並び）。重なりの見張りは変えた行が関わる重なりだけ。最後の砦はこの batch で書いた行だけを指す。
- B-3b **残数を使う paid の予約は引当なしで booked にならない。D1 の used・引当は割当器の期待と一致しなければ書かない**（見張り alloc・quota）。
- B-4 **`trainer_id` は NOT NULL。'' は occupies_trainer=0 の行だけ**（重なりの検査をすり抜ける行を作らない）。
- B-5 **payment_status・consumes_quota・占有2軸は入口でサーバーが決める。要求から取らない**。
- B-6 **照合は逆変換（bookings→台帳の形）で台帳の生のセルと比べる**（順変換を使い回さない）。
- B-7 **自分が書いた予定を外すのは `ownCopyVerdict` だけ。印があるだけで外さない**（行が無い・時間かトレーナーが違う・値が壊れている→埋まりのまま。状態が取消でも一致しなければ外さない）。読む側は `readCalendar` を通す。
- B-10 **truth を d1 に変えるのは `/resv/truth` だけで、最新の完了した取り込みの回の照合・比較・owncopy が全部 ok のときだけ**（見張り ready）。
- B-11 **取り込みは origin が同じ行だけを更新し、part の中で重なる未来の行は全部書かない。batch が落ちたら part を丸ごと書かない**。
- B-8 **取り込み・照合・比較の応答は件数・理由のコード・行番号だけ**（予約ID・顧客ID・氏名を返さない）。
- B-9 **作り直しの予約の入力の出どころは `RESV_CALC_SOURCE` で決め、値が無い・知らない値は ledger**。

---

## 7. 判定できないとき何を返すか
- **会員・トレーナーへ**：何も変わらない（S2 は誰も新しい表を読まない）。
- 取り込み：変換できない行は**書かずに数える**（既定値で埋めない）。印が `'ledger'` でなければ全部断る。
- 照合・④の比較：読めない・古い・比べられないは `not_compared`（一致と数えない）。母数（比べた会員・行の数）を必ず並べる。
- `ownCopyVerdict`：判定できない（行が無い・時間が違う・値が壊れている）は**埋まりのまま**。

## 8. 戻し方
- Worker（main へのマージで出る）：新しい表は読む人がいない。窓口を止めるなら PR を戻す。表は消さない（消す必要がない）。`calendar_events.src_rid` は NULL のままなら誰も読まない。
- GAS：`lbResvExport`・`lbResvReconcile`・`lbResvTagBackfill` は作業依頼で呼んだときだけ動く。タグ読みは `lbCalsyncTagSetOff`。付け直したタグは誰も読まないうちは無害（消すなら `lbResvTagBackfill({clear:true})`）。
- 取り込んだ行を捨てて入れ直す：`/resv/import` の `{reset:true}`（truth が ledger のときだけ・origin が ledger／calendar の行だけを消す。S3 の切り替え前にだけ使う）。

## 9. 検査の案（入口から通す・壊して落ちることを確かめる）
| # | 何を | 壊して落ちることを確かめる箇所 |
|---|---|---|
| T1 | 0041・0042 を本物の SQLite に流し、2回目も 0041 が通る | CREATE を ALTER に変える |
| T2 | 列の CHECK：trainer_id NULL・occupies 両方0・consumes_quota=1 で customer NULL・guest_name と customer_id の両方・external の片側だけ が全部入らない | CHECK を1つ消す |
| T3 | 見張り：同じトレーナー 10:00-11:00 と 10:30-11:30（体験90分も）・施設も → `BOOKING_GUARD_TRAINER`／`FACILITY` で batch ごと戻り、引当・outbox・ops が1行も残らない | 見張りの1行を外す |
| T3b | 残数：残り0の月額の会員に paid の予約の batch を（割当器の答えを無視して）無理に作る → `ALLOC` か `QUOTA` で戻る。チケット（opening_used のあるパックを含む）・ペア・振替でも1件超えで戻る。振替の正しい引当は通る。unpaid は割り当たったものだけ used に入り、超過は overage だけが増えて通る。別の行の reservation_id と session_id が同じ値・別の会員の同じ鍵 → alloc_key の一意で入らない | (5)(6) の見張りを1つずつ外す |
| T3c | 状態：二重取消・取消と変更の同時・変更どうし → 2本目が `STATE` で戻る（changes=0 で黙って通らない） | (2) の確認を外す |
| T4 | 版：期待の rev が古い要求は `BOOKING_GUARD_REV` で戻る。行が無い会員の初回は通る。truth=d1 で「確定が先・rebuild が後」「rebuild が先・確定が後」の両方で後の方だけ戻り、読み直して1回やり直すと通る。truth=ledger の rebuild は版に触れない | rev の見張りを外す／rebuild の版の文を外す |
| T5 | 最後の砦：予約の INSERT が0行でも ops の NOT NULL で batch ごと戻る。**同じIDの古い行が在るだけ（この batch で書いていない）でも戻る** | primary_rid のサブクエリの `write_token = ?op` を外す |
| T5b | 検査の保存：確認と保存の間に part が来た・検査中に次の取り込みが start／part／final・照合の途中で台帳の通し番号が進んだ・**検査と検査の間に台帳を手で直した（指紋が final と違う）** → ok=1 が残らない／truth が READY で戻る。取り込みの印：空の状態から start が通る・同時の start は片方だけ通る・期限切れの印は start で取り直せる・**有効な印がある間の reset は同じ runId を渡しても断る・期限切れの回だけ reset が取れる・reset と part／final が同時なら片方しか通らない**・**合格の後に reset すると、取り込み→3つの検査の再合格まで truth は READY で戻る**・**期限切れの reset の印が残っていても、データを消さずに truth を切り替えられる**・**owncopy の合格の後にカレンダーの世代が進むと truth は READY で戻る**・指紋の符号化を固定のバイト列（型1バイト＋長さ4バイト BE＋値）の固定値で確かめる。truth の切り替え：取り込みの印を持つ回がある（期限切れでまだ NULL でないものも）・最新の回が途中・照合が ok でない・60分超 → `READY` で戻る。取り込みは truth=d1 で `LEDGER`、印を持たない・期限切れの古い回の part は `RUN` で戻る。鮮度：source が進んだ・built が倒れた・covers < dirty → `FRESH` | 見張りを外す |
| T6 | 取り込み（GAS の `lbResvExport` を vm で動かし、架空の台帳 → Worker の `/resv/import` の入口へ実際に通す）：語彙・体験の終了時刻・振替の consumes_quota=0・ID の無い行の移行用 ID・dup_id・no_trainer_future・unknown_occupancy（未来のオンライン）・**同じ part の2行が重なる／既に D1 にある行と part の2件目だけが重なる** → overlap_future・origin_collision・note_other・col1/3/5 を送らない | 語彙表の1行を外す／col1 を送る／重なりの段を外す |
| T7 | 冪等：同じ取り込みを2回 → 行が変わらない。origin='worker' の行が上書きされない。truth='d1' で全部断る | ON CONFLICT の WHERE を外す／truth の見張りを外す |
| T8 | 照合：逆変換で台帳の生のセルと一致。わざと1列ずらした行が `field:<列>` に出る。D1 だけの行が `d1_only` に出る | 逆変換の1列を落とす |
| T9 | ④：架空の会員20名（月額・チケット・ペア・振替・当日消化・繰越・前借り）で、calc_reservation_rows から と bookings から の割当器の結果が完全一致。材料が古いと `not_compared` | 逆変換の status を1つ変える |
| T10 | `ownCopyVerdict` の表の全行（印なし・行なし・booked 一致・時間違い・**取消済みで時間違い→外さない**・**予定ID 違い→外さない**・B1・壊れた値）・`normEventId`（`@google.com` の有無・単発・繰り返しの別の回＝同じ ID で開始が違う→外さない）と `readCalendarWithoutOwn`（bookings が読めない→usable:false） | 「行なし→外す」「取消なら外す」「ID を見ない」に変える |
| T11 | calsync：src_rid の形の検査・EV_CMP と GAS の `_calsyncHash` の項目が同じ（ソースから取り出して突き合わせる・I10 と同じ作法）・印だけ／role だけ／trainerId だけ変わっても更新・`LB_CALSYNC_TAG` off なら予定の配列の JSON が今と1文字も同じ・`getTag` を呼ばない | EV_CMP から外す |
| T12 | 応答・例外・`console.*` に予約ID・顧客ID・氏名・自由な文が出ない（取り込み・照合・比較・作業依頼の結果・400／500） | 応答に rid を足す／例外に本文を入れる |
| T13 | 公開リポジトリ：pii-detect（I73・I75） | — |

`bash worker/test/run-all.sh` に入る名前（`bookings-*.test.js`）で置く。

## 10. S3 が S2 に依存する点（契約・S3 の実装はこれを前提に並行で始めてよい）
1. **`bookings` の列と CHECK**（§3-1）。status は D1 の語彙（booked…）・kind の6値・占有2軸と consumes_quota と payment_status は入口でサーバーが決める。
2. **予約IDと session_id の作り方**（§3-2）。Worker が作る `'W'…` は GAS の照合（col8 の完全一致）にそのまま乗る形。
3. **操作ID**（§3-3）：画面／GAS が作り、再送は同じ値。中身が違えば `OP_REUSED`。書いた行には `write_token = op_id`。`booking_ops.primary_rid`（この op が書いた行だけを指す）の NOT NULL が最後の砦。
4a. **世代の契約（§3-4 の「世代の契約」）**：?gen=?srcVer・予約の変更は source を進めない・truth=d1 の後は /quota/rebuild も会員ごとの版を進める・markBuilt を同じ batch に。
4. **確定の batch の並びと見張り（§3-4）**：印・版・状態の確認・引当の入れ替え・alloc／quota・重なり・最後の砦。応答コード `REV_CONFLICT`・`SLOT_TAKEN`・`NOT_READY`・`STATE_CONFLICT`・`INTERNAL_MISMATCH`・`NO_REMAIN`（BUSY＝I81 と別）。`allocExpect()` は S3 で割当器の答えから作る1か所の関数（S2 は形と検査だけ）。
5. **outbox の種類・job_id・payload に入れてよいもの**（§3-1・§3-7）。S3 では GAS が今までどおり同期で書いたあと、該当の job を done にする（ack の窓口は S3 で設計）。
6. **振替権・キャンセルの記録の表**（§3-1）。付与の冪等は source_reservation_id の一意。キャンセルの記録は確定の batch の外（計画書 B4b）。**消す規則（ひとこと1年・ID2年）の Worker 側の実装は S3 で**（D1 が正本になる前に）。
7. **切り替えの印 `booking_meta.truth`**：S3 の切り替えの手順の中で（**受付を止めている間に**）、最後の取り込み→照合・比較・owncopy が ok→`/resv/truth {to:'d1'}`（§5-2）。変えた後は取り込みが断る・確定は書ける。戻すときは `'ledger'` に戻す前に D1→台帳の反映と双方向の一致（設計04 §11）。
8. **④の関数と `RESV_CALC_SOURCE`**：S3 で値 `'d1'` を足す（単独の PR）。足す前に §5 の④の比較が全員一致。
9. **⑥の印**：タグの名前 `lbResId`・値は reservation_id。S3 の GAS の書き込み（カレンダーを書く全経路）が印を付ける。**S3 の切り替えの前に** `lbResvTagBackfill` を実行し、`LB_CALSYNC_TAG` を on。Worker の確定の重なりの判定は `readCalendarWithoutOwn`（S2 で配線済み）の予定（出勤・休憩・ブロック・外部）＋ `bookings`。
9b. **payment_status='unknown'・legacy_derived=1 の取り込んだ行**：S3 の判定はこの2列を残数・超過の判断に使わない（割当器と同じく読まない）。オンラインの未来の行は0件の前提（unknown_occupancy 0 が合格の条件）。
10. **カレンダーにだけある仮押さえ・ブロックも bookings に在る**（kind admin_hold／block・b1_event_id／trainer_event_id）。S3 の「枠の削除」「仮押さえの紐付け」はこの行を相手にする。
11. **外部予定（HPB・人の予定）は S2 では bookings に入れない**。S3 の確定は `calendar_events` の埋まりとして見る。取込を bookings に入れるか（設計04 §8）は S3 の設計で決める（表の形 external は用意済み）。
12. **照合の道具 `lbResvReconcile`** を S3 の14日照合で毎日使う（日次点検に相乗り・トリガーを作らない）。

## 11. オーナーへの質問（選べる形）
| # | 質問 | 選択肢（★推奨） | なぜ要るか |
|---|---|---|---|
| Q-A | HPB の「指名なし」（B1 にだけ入り担当が決まらない予約）を、正本の表でどう塞ぐか（S3 で取込を設計するときの前提） | ★施設だけ塞ぐ（トレーナーは塞がない）／施設と全トレーナーを塞ぐ／COO に実態を確かめてから | 担当の無い行をトレーナーの重なりに入れる方法が無い（B-4）。今は B1 の room_busy＝施設を塞ぐだけ |
| Q-B | 台帳で**これから先の予約なのに担当トレーナーが空**の行があったとき | ★取り込まずにオーナーへ行番号を知らせ、台帳を直してもらう（直るまで S3 に入らない）／取り込んでトレーナーを塞がない行にする | 担当の無い予約はトレーナーの重複の検査をすり抜ける（設計04 §5）。過去の行は記録として残す |
| Q-C | 取り込みで**いま台帳にある二重予約**（12/1 以降で同じトレーナー・施設が重なる生きた予約）が見つかったとき | ★取り込まずにオーナーへ行番号を知らせる（どちらを残すかは人が決める・S3 の前に0件にする）／先に入った方を取り込み、後の方を知らせる | 正本に二重予約を持ち込まない。どちらが正しいかは相手（会員）しか知らない（憲法 §8-4） |
| Q-D | S2 の GAS 部分（取り込み・照合・タグの付け直し・同期のタグ読み）の反映 | ★単独で先に（12/3〜4・反映1回）／S3 の反映とまとめる（反映は1回減るが、照合の着手が12/10頃に寄り、14日照合の前に直す時間がほぼ無い） | 計画書は S2 の反映を0回と見積もっていた（⑤⑥に GAS が要ると分かった） |

COO に確かめたい点：`makeBlock` 以外にトレーナー・オーナーが B1 に手で入れる予定があるか（設計04 §7 は運用上0とした）。あれば S3 の取込の設計に入れる。

### 11-1. オーナーの回答（2026-11-27・会社の決定0218）
- **Q-A**：施設だけ塞ぐ（トレーナーは塞がない）
- **Q-B**：取り込まずに行番号を知らせる。オーナーがカレンダー（または台帳）で担当を入れて直したら、次の取り込みで入る。★未確認：カレンダーで担当を直したとき、台帳の担当の列まで直るか（S3 の設計の前に確かめる）
- **Q-C**：取り込まずに行番号を知らせる。**わざとの重なり（ペアの2行・部屋が違う等）なら両方残す**＝人が決める。同じ形が繰り返すなら規則として登録する。★§3-1 の「12/1 以降は同じ枠を一意」の索引は、わざとの重なりがあると両方を入れられない。**取り込みの読むだけの段（§3-5）で overlap_future の件数と形を数えてから、索引の形を実装の前に確定する**（未決のまま実装に入らない）
- **Q-D**：単独で先に（12/3〜4・GAS 反映1回）
- 番号の付け直し（2026-11-27）：設計番号 68・migration 0040 は同じ日に main に入った保全部隊（68-squad-read.md・0040）と重なったため、**設計69・migration 0041（表）／0042（calendar_events に1列）**に付け直した。中身は変えていない

## 12. オーナーにしかできない操作
- main へのマージ（Worker と migration 0041・0042 が出る）。
- GAS の反映1回（Q-D の時期）。
- 作業依頼の承認（取り込み・照合・④の比較・タグの付け直しの dry と本番）。

## 13. 確かめていないこと
- 台帳の行数（全期間）と、1回の作業依頼（6分）で読み・送り切れるか。打ち切りと続きからの再開（runId・part）を前提に作る。
- `CalendarEvent.getTag` が予定ごとに追加の通信をするか（同期の所要時間が延びるか）。`LB_CALSYNC_TAG` を on にした前後で、同期の記録の所要時間を比べる。延びるなら busy の予定だけに絞った今の案で足りるか、付け直しの済んだ印だけを持つ別の読み方にするか。
- Google カレンダーの画面で予定を複製したとき、private の拡張プロパティが写るか（写るなら `own_mismatch` が出る。§3-6 の表で埋まりのまま＝安全側）。
- 本番の migration の適用が1ファイルずつ記録されるか（0042 の再実行の扱い）。
- D1 の1回の batch に入る文の数（500行＋見張り）の上限。実装時に本物の D1 で試すか、行数を減らす。
- D1（SQLite）が `(VALUES …) AS e(列名)` を受けるか（§3-4 (6)）。受けなければ `UNION ALL` で書く。
- `?now` を batch ごとに一意にする作り（ms と連番）で、同じ ms の2要求の最後の砦が混ざらないこと（T5 で確かめる）。
- 台帳の備考に手書きの文がどれだけあるか（note_other の件数で分かる）。
- LB_DW_SEQ が台帳を書き換える全部の経路（取込 `syncExistingReservations`・保守の関数を含む）で進むか。進まない経路があっても、切り替えの直前は受付停止の中なので害は無いが、S2 の日々の照合で「通し番号が同じなのに台帳が変わった」を見落としうる（照合の不一致として出る＝安全側）。
- `getId()` が返す ID の形（`@google.com` の有無・繰り返しの回の接尾辞）の実物。`normEventId` の固定値は実測で決める（違えば外せない側＝安全側だが、S3 で予約を断り続ける側に倒れる）。
- D1 が CHECK の中の COALESCE（alloc_key）と、名前つき CONSTRAINT の列の CHECK を受けるか（karte_guard と同じ書き方なので受ける見込み。ローカルの SQLite では 0041 の構文が通ることを関門① 9回目で Codex が確かめた。D1 本体は未確認）。
- 台帳の col10（記録日時）が日付型か文字か（両方ありうる。照合は「文字にしたもの」で比べ、割当器は診断にだけ使う）。

---

## 14. 実装で設計から変えたこと（2026-11-27・claude/plan46-s2）
| # | 設計 | 実装 | 理由 |
|---|---|---|---|
| 1 | §3-4 (1) 版の見張りは UPDATE の**後**に `rev IS NOT (?rev + 1)` | UPDATE の**前**に `rev IS NOT ?rev`（今の版＝読んだ版） | 原案は、読んだ版が古く他の要求が既に +1 していると「今の版＝読んだ版+1」で素通りする（T4-1 を書いて走らせて発見）。batch は直列のトランザクションなので見てから進めるまで割り込まれない |
| 2 | §3-1 一意の索引 ux_bk_*_slot | 作らない（上の追記） | 決定0218 Q-C |
| 3 | §3-6 `_calsyncHash` を揃えたら `LB_CALSYNC_RULE_VERSION` を上げる | **上げない** | Worker の readCalendar は `CAL_RULE_VERSION`（既定1）と世代の rule_version が違えば使わない＝上げると全員の空き枠が GAS へ落ちる（遅いが正しいが、Worker の vars も同時に変える必要がある）。中身の印が変わるので反映後の最初の同期が差分（変わる行0）として1回書き直す。印を付けた行は EV_CMP の差分で反映される（T11-8） |
| 4 | §5 照合が skipped:<理由> を分ける | 表 `booking_import_rows`（run・kind・行番号・予約ID・理由）を 0041 に足した | 照合（GAS）が missing_in_d1 と skipped を分ける材料・同じ回の前の part との重複（dup_id）と送り直し（同じ行番号）を見分ける材料。新しい回の start で前の回の行を消す |
| 5 | §3-5 カレンダーにだけある未登録客の仮押さえの表示名を guest_name に | **入れない（NULL）** | 表示名は予定のタイトルにしか無く、§3-5 の「タイトルの氏名は読まない」と両立しない。S3 で決める |
| 6 | §5-2 `to:'ledger'` の窓口 | 501 `NOT_IMPLEMENTED_S3` | 戻す手順（D1→台帳の反映と双方向の一致）は S3 で作る。S2 で窓口だけあると誤って呼べる |
| 7 | §3-5 新しい op | 作業依頼 `quotaBuild {resv:'export'|'reconcile'|'compare'|'owncopy'|'backfill'|'status'|'reset'|'truth'}` | quotaBuild は既に書き込みの op（isWrite＝ScriptLock）。新しい op は許可一覧3か所（ワークフローはオーナーしか直せない）を変える。reset・truth は確かめの語（confirm）が要る |
| 8 | §4 ④ の比較の正規化 | 1行ずつ割当器の session の形にして鍵を stableSessionKey にそろえた並び＋`_lbComputeRemaining` の結果（月の残り・パック・lent・issues の code） | 行の順・'row'+i に依らない。会員は SHA-256 の先頭24桁の鍵（mm）で2回の差を突き合わせる |
| 9 | §3-5 reset の印 | `'reset:'`＋UUID は Worker が作る | 要求から runId を取らない＝同じ runId で進行中の回を壊す経路が無い（RESET_BUSY の見張りは残す・二重の守り） |
| 10 | §5 照合の consumes_quota の性質検査 | `/resv/rows`（part 0）の `props`（Worker の SQL）→ 照合の counts に `overage_diff`（月額・チケットの引当の無い行＝超過・ok に数えない）と `prop:*`（0 が必須） | 順変換の JS とは別のコード |
| 11 | §9 T4 の「truth=d1 で /quota/rebuild も版を進める」 | 作っていない（S3） | rebuild の変更は S3 の切り替えと同じ PR にする（truth=ledger の間は今の rebuild を1文字も変えない） |
| 12 | §9 T9 の会員20名 | 6名（月額・チケット・ペア・振替・当日消化取消・ID の無い行・未来の予約・取消） | 形の網羅を優先。人数を増やしても経路は増えない |

## 関門の記録

### 関門① 1回目（Codex・read-only・スレッド 01a21b98・2026-11-27）判定：差し戻し（高10・中5）
該当行で裏を取って次のとおり直した。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 版は残数の上限を保証しない。0009 のトリガーは無条件に used を増やし、quota の CHECK も `used >= 0` だけ（0009:18〜28・89〜107） | 認める。§3-4 に見張り alloc（引当の集合・予約の無い引当・paid の予約に引当が無い）と quota（used が割当器の期待と一致）を足した。通常の予約は割当器が残りなしなら batch を作らない（NO_REMAIN） |
| 高2 | 最後の砦が「同じIDの行が在る」しか見ない | 認める。primary_rid のサブクエリを「この batch で書いた（updated_at = ?now）行」に限定。T5 に古い行だけ在る場合を足した |
| 高3 | 重なりの見張りが1件の ?rid 用で、500行の取り込みと矛盾（落ちれば500行全部が戻るのに「失敗した行だけ書かない」と書いていた） | 認める。取り込みは2段（読むだけの段で part の中と既存の両方の重なりを数えて重なる行を全部外す→書く段は1 batch・落ちたら part を丸ごと書かない）。見張りは `?changed` の集合で書いた |
| 高4 | STATE の見張りが宣言だけ | 認める。§3-4 (2) に条件つき UPDATE と直後の確認を書いた。T3c |
| 高5 | オンラインを 1／1 にしたのは既存の分類と矛盾（1F はトレーナーだけを塞ぐ・PushToEdge.js:2172〜2184） | 認める。オンラインの過去行は 0／1、未来の行は unknown_occupancy で書かずオーナーへ（Q5 で占有は別に設計と決まっている） |
| 中6 | payment_status を全部 paid は事実でない | 認める。取り込んだ行は 'unknown'（CHECK で worker の行には許さない）・legacy_derived の印。S3 は読まない（§10-9b） |
| 高7 | 逆変換では end_at・kind・占有・consumes_quota・payment_status の誤りが見えない | 認める。§5 に導出列の性質検査（B1 の予定の終わり・引当の集合・SQL での規則の数え直し）を足し、合格の線に入れた |
| 中8 | ID の無い行を落とすのは「全履歴」と矛盾し、④でも見えない場合がある | 認める。行番号に依らない移行用の ID（'N'+ハッシュ）を採番。dup_id 0 を必須に |
| 中9 | ④の比較の鮮度の契約が足りない | 認める。`booking_import_runs` を足し、完了した最新の回の後だけ比べる・差は2回続けて同じときだけ mismatch（1回だけは moved） |
| 高10 | ownCopyVerdict が取消済みを無条件に外す | 認める。状態に関係なく時間・トレーナーの一致を必須にした（取消・変更で bookings の時刻を変えないので、残った予定は一致する） |
| 高11 | calread.js が src_rid を返さない | 認める。`readCalendar` に srcRid を足し、`readCalendarWithoutOwn` を1つだけ置く |
| 中12 | EV_CMP と `_calsyncHash` は今も項目が揃っていない | 認める（calsync.js:498・PushToEdge.js:2222 で確認）。両方を同じ項目に揃え、ソースから取り出して突き合わせる検査（T11）。off でも content_hash が変わることを明記 |
| 高13 | ⑥が計画書の範囲（外す）まで届いていない | 認める。`readCalendarWithoutOwn` まで S2 で配線し、比べる窓口 `/resv/owncopy-status` で数える（顧客・トレーナーの経路からは呼ばない） |
| 中14 | ledger と calendar の行が互いに上書きできる・truth の切り替えの操作が未定義 | 認める。更新は origin が同じときだけ（違えば origin_collision で part を書かない）。§5-2 に `/resv/truth` と見張り ready |
| 中15 | 自由な文（振替権の note・ひとこと・備考の手書き）とログの経路 | 認める。§3-7 に個人情報になりうると明記・備考の手書きは写さない（'?other'）・応答・例外・ログに本文を出さない（T12）・D1 を読める主体を列挙 |

### 関門① 2回目（Codex・read-only・スレッド 01a21b9f・2026-11-27）判定：差し戻し（高7・中1）
1回目の対処のうち 高5・中6・中8・中14・高11・高13 は「成り立つ」、中9・中12・高4 は条件付き。新しく出た穴を該当行で確かめて直した。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 見張り alloc が振替の正しい引当を拒む（割当器は振替にも source='transfer' の行を作る・alloc-build.js:113） | 認める。(5)(a) を source ごとに（monthly/ticket/pair は consumes_quota=1、transfer は kind=transfer かつ 0）。§5 の集合の検査も分けた。引当の reservation_id は sessionId（sid‖rid）なので session_id とも突き合わせる |
| 高2 | 入れ替えの範囲が今の作り直しの範囲（recordsFrom〜maxResvMonth・alloc-build.js:60〜64）と違う | 認める。確定の側で範囲を作らず、今の組み立て（clearGenerationStatements・quotaUpsertStatements・allocationInsertStatements）をそのまま使うと §3-4 の頭に固定 |
| 高3 | 見張り quota が世代・lent を見ない（旧世代の行が残る・quota-build.js:264） | 認める。(6) は built_version = ?gen の行だけ・used／lent／overage と行数を比べる。(1) に契約の入力の鮮度（source_version が計算に使った値と同じ）を足した。予約の入力が bookings になったときの世代の進め方は S3 の設計の宿題と明記 |
| 高4 | unpaid の超過は引当なし・used に入らず overage に入る（alloc-build.js:96〜110）のに「期待 used に含める」と書いた | 認める。説明を直し、(6) で overage も比べる |
| 高5 | updated_at = ?now は一意でない | 認める。bookings に write_token（op_id＝booking_ops の主キー）を足し、最後の砦と状態の確認はこれで見る。状態の確認は customer・start も同じ条件で。会員の操作は customer_id = ?cid（NULL でないことを入口で） |
| 高6 | 作業依頼は同時に走りうる（edgeJobPoll は isWrite の op だけロック・gas/EdgeJob.js:248〜280） | 認める（行で確認）。D1 に借りる印（booking_meta.active_run／active_until・見張り run）を置き、取り込みの op を書き込みの op に入れて ScriptLock も持つ。truth の切り替えは印が空のときだけ |
| 高7 | 時間が一致するだけで取消済みの予約の残りと断定すると、誤った印の別予定を消す | 認める。予定ID（b1_event_id／trainer_event_id）の一致を主条件にし、時間・トレーナーの一致と両方を要る形に。古い行で予定ID が無ければ外さない。トレーナーの予定ID は取り込みが1か所の照合関数で拾う |
| 中8 | 規則の版を上げると全件の作り直し・出す順が未定 | 認める。出す順（Worker と 0042 → GAS の項目合わせ → 付け直し → 印 on）と、作り直しの行数を先に数えることを §3-6 に書いた |

### 関門① 3回目（Codex・read-only・スレッド 01a21ba3・2026-11-27）判定：差し戻し（高4・中4）
2回目の対処のうち 高2・高4・高5・中8 は「成り立つ」、高7 は基本形が成り立つ。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 引当と予約の OR の結合が別の行・別の会員に当たりうる（reservation_id と session_id の名前空間が交差する） | 認める。bookings に `alloc_key`（=COALESCE(session_id, reservation_id)・CHECK・一意の索引）を足し、結合は alloc_key と customer_id だけ |
| 高2 | 鮮度の見張りが fresh.js の定義（source=built・built>0・covers>=dirty）より弱い | 認める。見張り `FRESH` を分け、freshSqlFor の3条件＋source=built=?srcVer |
| 高3 | 確定の batch に markBuilt が無く、世代の進め方を S3 へ先送りしていた | 認める。「世代の契約」を §3-4 に固定（?gen=?srcVer・予約の変更は source を進めない・markBuilt を同じ batch・truth=d1 後は /quota/rebuild も版を進める） |
| 高4 | truth の切り替えの SQL に active_run が無い | 認める。§5-2 に①active_run が NULL を足し、UPDATE にも条件・直後の確認 |
| 中 | T5 の壊し方が古い | 直した（write_token を外す） |
| 中 | opening_used を期待の used に含めないことを明記 | 直した（(6) で opening_used を別に比べる・T3b） |
| 中 | 借りる印の延長・放す文と CHECK | 直した（3つの文・active_run と active_until は両方 NULL か両方値） |
| 中 | 予定ID の表現差（`@google.com`・繰り返し） | 直した（`normEventId` を1か所・T10・§13 に実測の宿題）。外せない側に倒れるので高ではない |

### 関門① 4回目（Codex・read-only・スレッド 01a21ba7・2026-11-27）判定：差し戻し（高1・中1）
3回目の対処は 高1〜4・中3件が「成り立つ」。世代の使い回し（clear→upsert→markBuilt が同じ batch・読み手は built_rev・範囲・行数で前後を比べる・remain-from-d1.js:376〜390）で、確定の直後に古い値と新しい値を混ぜる穴は無いと確認された。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 借りる印の見張りを取る文より先に置いたので、start が必ず落ちる | 認める。要求の種類（start／part／final／reset）ごとの並びの表に直した。T5b に start が通る・同時の start は片方だけ |
| 中2 | rebuild の版の連動の順序と競合の検査が固定されていない | 認める。rebuild が版を読む時・batch の位置・truth=d1 のときだけ・戻った側は読み直して1回やり直す、を固定。T4 に両方の順序 |

### 関門① 5回目（Codex・read-only・スレッド 01a21ba9・2026-11-27）判定：差し戻し（高1）
4回目の対処は成り立つ（start の直後の見張りは同じ ?now で落ちない・rebuild の版の3文は quota-rebuild.js の文の先頭に置ける＝97〜124 の並びと両立）。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | reset が進行中の回と同じ runId を渡すと、取る文が0件でも見張りを通って行を消せる | 認める。reset は「有効な印があれば同じ runId でも断る」見張りを頭に置き、取るときは専用の `'reset:'`＋UUID の印に付け替えて確かめてから消す。T5b に reset と進行中の回の競合 |

### 関門① 6回目（Codex・read-only・スレッド 01a21baa・2026-11-27）判定：差し戻し（高2）
5回目の対処は成り立つ（final が reset の印を放さない・reset と final の競合も整合）。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | reset の後も古い合格の結果で truth を d1 にできる | 認める。booking_meta に `data_rev`（取り込みの part・reset が同じ batch で +1）を足し、検査の結果に data_rev を残し、truth の切り替えは今の data_rev と同じ結果だけを使う |
| 高2 | 期限切れの reset の印が残ると truth の切り替えが待っても通らない | 認める。truth の切り替えの batch の頭で期限切れの印を回収（データに触らない）。T5b |

### 関門① 7回目（Codex・read-only・スレッド 01a21bab・2026-11-27）判定：差し戻し（高2）
6回目の対処は成り立つ（期限切れの印の回収・古い回の part は RUN で戻る）。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 検査の結果の保存が原子的でなく、確認と保存の間に part が入りうる | 認める。保存を1つの batch（回が finished・最新・印が空・data_rev が始めと同じを見張ってから UPSERT）に。外れたら CHECK_STALE で何も残さない |
| 高2 | 台帳が検査の間に変わっても data_rev では見えない | 認める。照合の始めと終わりの LB_DW_SEQ（I32）を booking_checks に残し、違えば ok=0。照合・比較の op は ScriptLock を持つ。手で直すシートは見えないので、切り替えの直前の取り込み→検査→切り替えは S3 の受付停止の中で行うと固定 |

### 関門① 8回目（Codex・read-only・スレッド 01a21bad・2026-11-27）判定：差し戻し（高3）
7回目の対処のうち、保存の原子性は成り立つ。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | `booking_checks` の DDL のカンマ抜け | 直した |
| 高2 | §6 が照合の op を「ロックを取らない」と書いていて、§5 と矛盾 | 直した（§6 を「書き込みの op として ScriptLock を持つ」に） |
| 高3 | 受付停止は人の手での直しを止めない。3つの検査が別々の台帳の状態に対する合格になりうる | 認める。台帳とシート2枚の指紋（`_lbResvSourceFp`）を final と各検査の始めと終わりで作り、検査は始めと終わりが同じ・truth は3つの検査の指紋が final と同じことを見張る |

### 関門① 9回目（Codex・read-only・スレッド 01a21baf・2026-11-27）判定：差し戻し（高3）
8回目の DDL は SQLite で構文が通ることを確認（exit 0）。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | §3-5 に「照合・比較・owncopy は読むだけの op」が残り、§5・§6 と矛盾 | 直した（取り込み・reset・照合・比較・owncopy を全部 isWrite・ScriptLock に一本化） |
| 高2 | 指紋のハッシュの前の符号化が曖昧（境目の違いが同じ文字列になる） | 認める。シート名・行数・列数・セルごとの型の印・バイト長・値で符号化と固定。T5b に境目だけ違う2つの台帳 |
| 高3 | owncopy の合格がカレンダーの世代に結び付いていない | 認める。booking_checks.cal_gen を足し、truth は今の公開中の世代と同じことを見張る |
| 中 | 指紋の始めと終わりを別に残す | 直した（src_fp_start／src_fp_end） |
| 低 | §13 の DDL の未確認 | 直した（SQLite は確認済み・D1 本体は未確認） |

### 関門① 10回目（Codex・read-only・スレッド 01a21bb0・2026-11-27）判定：差し戻し（高3）
9回目の高3（カレンダーの世代）と中・低は成り立つ。0041 は SQLite で通る（exit 0）。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | ロックの分類が §5・§6 でまた一部の op だけを列挙 | 直した（§3-5 の一覧を唯一の定義とし、§5・§6 はそれを指す） |
| 高2 | 指紋の長さ自体の符号化が未定 | 直した（型1バイト＋長さ4バイト BE＋値の自己区切りの形に固定・シートの見出しも同じ形） |
| 高3 | owncopy の合格の線（数を記録するだけ）と ok の定義が矛盾 | 直した（own_bad・own_mismatch・own_unknown は0が合格・印の無い予定は untagged_reserved として記録だけ） |
| 中 | カレンダーの世代が進んだ後の古い owncopy の合格が断られる検査 | T5b に足した |

### 関門① 11回目（Codex・read-only・スレッド 01a21bb2・2026-11-27）判定：**実装に進んでよい（可）**
10回目の高3は全部塞がれた（ロックの分類は §3-5 の一覧だけ・指紋は自己区切りの形・owncopy の合格の線と ok が一致）。新しい高・残る高は無し。
- 中（残し・実装で入れる）：長さ4バイト BE の表現そのものを固定のバイト列で確かめる検査 → T5b に足した。
- 低：関門の記録の古い記述（「読むだけ」等）は履歴として残す（本文と矛盾しない）。

### 関門② 1回目（Codex・read-only・スレッド 01a21c34・2026-11-27）判定：直してから（高1・中2）
確認された点：importPart は1つの batch（部分的に書かない）／版の見張りを UPDATE の前に移したのは正しい／番号つきの引数に位置ずれなし／逆変換・`_lbResvRowId`・`_lbResvDiffCols` は整合／LB_CALSYNC_TAG が off なら src_rid は NULL のまま・中身の印は初回だけ変わり差分0件／`/resv/` は既存の経路を覆わない／個人情報の新しい経路なし。

| # | 指摘 | 対処 |
|---|---|---|
| 高1 | 空の D1 への新規デプロイで、schema.sql が src_rid を持つため 0042 の ALTER が duplicate column で止まる | **却下（この変更が持ち込んだものではない）**。空の D1 では既に 0002（body.synced_at）・0003・0004・0008（owner_window）・0031 が同じ理由で止まる（schema.sql に列を足し migration でも ALTER する作法・ローカルの sqlite3 で確かめた）。本番の既存 D1 では schema.sql の CREATE は飛ばされ 0042 が1回だけ当たる。新しい環境の作り方（schema.sql を流したら既存の migration を適用済みに記録する）は別件としてオーナーへの依頼に挙げる（ワークフローは CTO が変えられない） |
| 中2 | lbResvExport の時間の判定が送るループの中だけで、読み取り・照らし合わせの間に6分で切られると runId を失う | 認める。送る前の段（台帳・カレンダー・照らし合わせ）の各段の後に予算（2.5分）を見て、超えたら何も送らず続きの依頼を返す。回（runId・fromPart）を Script Property `LB_RESV_LAST_RUN` に先に残す。T6-22 |
| 中3 | lbResvReconcile に時間の予算が無い（最大800回の取得） | 認める。読み取りの各ページと比べた後に予算（3.5分）を見て、超えたら保存せずに止める（ok を残さない＝安全側）。T8-5。行数が増えたら分けて照らす作りに直す（今の規模の見積もりは §13 の未確認のまま） |

### 関門② 2回目（Codex・read-only・スレッド 01a21c37・2026-11-27）判定：直してから（中4・低3）
高1 の却下は妥当と確認された（schema.sql に列を持ち migration でも ALTER する作法は 0002・0003・0004・0008・0031 から）。

| # | 指摘 | 対処 |
|---|---|---|
| 中 | 送る前の段で止めると D1 の借りる印が15分残る | 認める。`/resv/import {runId, release:true}`（自分の印だけ放す・データに触らない）を足し、途中で止める全部の経路で呼ぶ。T6-23・T6-25b |
| 中 | 回を残す Script Property の失敗を握りつぶしている | 認める。最初に残せなければ始めない。T6-24 |
| 中 | 残す fromPart が進みに追いつかない | 認める。part を送り終えるたびに残す。T6-26 |
| 低〜中 | fromPart を検証していない | 認める。0以上の整数・part の数以下だけ（超えたら何も送らず印を放す）。T6-25 |
| 中 | 照合の予算が読み取り・比べるループを覆っていない | 認める。台帳を読んだ後・指紋の後・カレンダーの後・台帳の200行ごと・カレンダーだけの予定の前・終わりの読み取りの前後で見る。T8-6（ページを読んだ後で予算を超える） |
| 低 | 時間切れ以外の例外をそのまま投げる | 認める。取り込み・照合とも例外は種類（name）だけを返す。T6-27 |
| 低 | T8-5 は最初の判定しか試していない | T8-6 を足した。台帳の200行ごとの判定は架空の台帳（19行）では届かない（後ろの判定が拾うので保存はしない＝安全側。確かめていない） |

### 関門② 3回目（Codex・read-only・スレッド 01a21c3a・2026-11-27）判定：直してから（高1・中2）
release は他の回・reset の印を放せない（SQL_HOLD の完全一致・runId に ':' を許さない）・final／truth との競合も batch の直列で安全側、と確認された。

| # | 指摘 | 対処 |
|---|---|---|
| 高 | 丸ごと書かなかった part の後に別の part が通ると、残す fromPart が飛び越え、final で不完全な回を完了にする | 認める。丸ごと書かなかった part が出たらそこで止める（final を送らない・fromPart はその part・印を放す）。T7-2c |
| 中 | start の後の止まり方（台帳が読めない・例外・final の失敗）で印を放さない | 認める。台帳が読めないは cont を通す／外側の catch で start 済みなら release／final が失敗したら release。T6-28・T6-29 |
| 中 | part ごとの進みの保存の失敗を握りつぶしている | 認める。残せなければ止めて印を放す。T6-30 |

### 関門② 4回目（Codex・read-only・スレッド 01a21c3c・2026-11-27）判定：直してから（高2）
3回目の対処（丸ごと書かなかった part で止める・台帳が読めない・例外・進みの保存の失敗で印を放す）は成り立つ、と確認された。

| # | 指摘 | 対処 |
|---|---|---|
| 高 | part が TRUTH_IS_D1／RUN_BUSY のとき cont を通らず印を放さない | 認める。両方とも cont（進みを残す・放す）を通す。T6-31（start の後に truth が d1 に変わる） |
| 高 | final が失敗したときの release の結果を見ずに held.runId を消す | 認める。放す処理を1か所（release）にし、結果を文に出す（放せなければ「15分で切れる」）。T6-32・T6-33 |

### 関門② 5回目（Codex・read-only・スレッド 01a21c3d・2026-11-27）判定：直してから（1件）
4回目の対処は主要経路で成り立ち、この修正が持ち込んだ退行は無いと確認された。

| # | 指摘 | 対処 |
|---|---|---|
| — | fromPart が part の数より大きいとき、cont の結果（放したか）を捨てて別の文を返す | 認める。`return cont(…)` にした。T6-25 で「印を放した」が文に出ることを見る。start の後に直接 return する経路は他に無い（残る直接の return は start の前＝印を持っていない） |

### 関門② 6回目（Codex・read-only・スレッド 01a21c3f・2026-11-27）判定：**push してよい**
5回目の対処は成り立ち、この修正が持ち込んだ不具合は無い。start の後のすべての経路（途中終了＝cont→release／final の失敗＝release／final の成功＝Worker が放す／例外＝外側の catch）で印を放す。1〜5回目の指摘で残るものは無い。

### 最新 main への載せ直し（2026-12-04・claude/plan46-s2-main）
元の枝 claude/plan46-s2 は main から155コミット遅れていた。S2 の実装（5d7686d〜3974971）を1つの差分として origin/main da774b8 の上に当て直した。衝突は版の印・PushToEdge の末尾（設計75 の支払いの写しと RESVTRUTH の両方を残す）・index.js の import・MODEL の表と語彙・expected-builds。版の印は GAS 2026-12-04a（LB_EDGE_BUILD・LB_JOB_BUILD）・Worker 2026-12-04c。gas-pay-p1 の版の印の検査を先頭固定から「payP1 の版を含む」に。S2 の枝の 78ead56（保護の権限不足）は設計54 の直し（claude/ws-protect-fix）として先に入れた。run-all 206本合格。壊して確かめた：own-copy.js の時刻の一致・booking-guard.js の write_token の条件・保護の canEdit をそれぞれ外すと落ちる。

#### 関門②（Codex・read-only・スレッド 01a23efa・2026-12-04）判定：重0
main 側の後から入った変更（同期・quotaBuild の body・payP1・/pay /line /squad /jobs/<id>/run）と意味の衝突なし。LB_CALSYNC_TAG・RESV_CALC_SOURCE が既定のとき顧客の答えは変わらない。GAS の反映後の最初の同期は中身の印が変わるので差分の経路に入るが、行の値が同じなら更新0件で世代を作り直さない。
| # | 指摘 | 対処 |
|---|---|---|
| 中（却下） | 新しい D1 への初回の反映では schema.sql が src_rid を作った後に 0042 の ALTER が「列が既にある」で落ちる | 却下：0002〜0013 の列追加（例 0004 の book_type）と同じ既存の作法で、本番の D1 では schema.sql の CREATE TABLE IF NOT EXISTS が既存の表を変えず 0042 が1回だけ通る。新しい D1 を作り直す経路は今は無い（作るときはこの作法全体を直す） |

#### 関門③の要否
S2 が main に入っても、既定（LB_CALSYNC_TAG off・RESV_CALC_SOURCE 未設定・truth は ledger）では会員・トレーナーの画面・予約・空き枠の答えは変わらない（自分の予定の印を読むのは /resv/* だけ）。**関門③は S2 では要らない。S3 の切り替え（truth を D1 へ・RESV_CALC_SOURCE=d1）の前に通す。**
