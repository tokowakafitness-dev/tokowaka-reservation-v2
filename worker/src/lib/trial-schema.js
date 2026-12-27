// 設計90 改訂7：D1 の trial_log の形を、決めた形と突き合わせる共通の関数（受け口・数値タブ・日次点検の3か所で同じものを呼ぶ）
//   ★CREATE TABLE IF NOT EXISTS は同じ名前の表が既にあると何もしない＝不完全な表が残っていても列も CHECK も足されない。
//     だから列の名前・型・NOT NULL・既定値・主キーを PRAGMA table_info で、CHECK を sqlite_master の CREATE 文で確かめる
//   ★結果は1回の要求の中だけ覚える（呼ぶ側が持つ）。要求をまたいで覚えない
//   ★D1 に送る列の許可リスト（TRIAL_D1_COLS）は GAS の LB_TRIAL.D1_COLS と同じ（trial-rows.test.js が一致を見る）

export const TRIAL_D1_COLS = ['trial_id', 'route', 'basis', 'kind', 'start_at', 'end_at', 'trainer_id', 'referrer_id', 'source', 'medium', 'campaign',
  'attended', 'outcome', 'decline_reason', 'outcome_by', 'prev_outcome', 'customer_id', 'link_state',
  'result_at', 'nudged_at', 'nudged2_at', 'recheck_on', 'recheck_nudged_at', 'recheck_nudged_for', 'rev', 'person_key', 'repair', 'created_at', 'scope', 'tag', 'channel'];
//   ★設計120：scope（#177・migration 0060）と tag・channel（#179・0061）を足したときの移り変わり（足りない列の行も受ける）は、2026-12-27 に閉じた。
//     本番の GAS（a3c7bce）は _lbTrialD1Row が LB_TRIAL.D1_COLS（scope・tag・channel を含む）の全部の欄を毎回作って送る＝古い形の行は来ない。
//     いまは列が TRIAL_D1_COLS と完全に一致する行だけを受ける（足りない・余分な欄は丸ごと 400＝I-TRI7・I-TRU52）

//   [名前, 型, NOT NULL, 既定値（PRAGMA の dflt_value の文字）, 主キー]
const T = 'TEXT', I = 'INTEGER', E = "''";
export const TRIAL_SCHEMA = [
  ['trial_id', T, 0, null, 1], ['route', T, 1, null, 0], ['basis', T, 1, "'none'", 0], ['kind', T, 1, E, 0],
  ['start_at', I, 1, null, 0], ['end_at', I, 0, null, 0], ['trainer_id', T, 1, E, 0], ['referrer_id', T, 1, E, 0],
  ['source', T, 1, E, 0], ['medium', T, 1, E, 0], ['campaign', T, 1, E, 0], ['attended', T, 1, E, 0], ['outcome', T, 1, E, 0],
  ['decline_reason', T, 1, E, 0], ['outcome_by', T, 1, E, 0], ['prev_outcome', T, 1, E, 0], ['customer_id', T, 1, E, 0], ['link_state', T, 1, E, 0],
  ['result_at', I, 0, null, 0], ['nudged_at', I, 0, null, 0], ['nudged2_at', I, 0, null, 0], ['recheck_on', T, 1, E, 0],
  ['recheck_nudged_at', I, 0, null, 0], ['recheck_nudged_for', T, 1, E, 0], ['rev', I, 1, null, 0], ['person_key', T, 1, E, 0],
  ['repair', T, 1, E, 0], ['created_at', I, 0, null, 0], ['received_at', I, 1, null, 0],
  ['scope', T, 1, E, 0],   // 設計120 migration 0060（ADD COLUMN は末尾）
  ['tag', T, 1, E, 0], ['channel', T, 1, E, 0],   // 設計120 migration 0061
];
//   CREATE 文に含まれていなければならない CHECK（空白を詰めて比べる）
export const TRIAL_CHECKS = [
  "CHECK(routeIN('invite','admin','web','hpb','sweep'))",
  "CHECK(basisIN('coupon','amount_only','none'))",
  "CHECK(attendedIN('','yes','no','cancelled'))",
  "CHECK(outcomeIN('','joined','considering','declined'))",
  "CHECK(outcome_byIN('','trainer','auto_30d','auto_contract'))",
  "CHECK(link_stateIN('','linked','ambiguous','none'))",
  "CHECK(scopeIN('','excluded'))",   // 設計120
  "CHECK(tagIN('','lp','hpb','other','referral','invite','counseling','not_trial'))",
  "CHECK(channelIN('','lp','hpb','referral','manual','calendar','unknown'))",
];

/** 形が合えば { ok:true }。合わない・読めないは { ok:false, why }（判定できない＝合わない側） */
export async function trialSchemaOk(env) {
  try {
    const info = ((await env.DB.prepare('PRAGMA table_info(trial_log)').all()) || {}).results || [];
    if (!info.length) return { ok: false, why: 'NO_TABLE' };
    if (info.length !== TRIAL_SCHEMA.length) return { ok: false, why: 'COLS' };
    for (let i = 0; i < TRIAL_SCHEMA.length; i++) {
      const [n, ty, nn, df, pk] = TRIAL_SCHEMA[i], c = info[i];
      if (c.name !== n || String(c.type).toUpperCase() !== ty || Number(c.notnull) !== nn || (c.dflt_value == null ? null : String(c.dflt_value)) !== df || Number(c.pk) !== pk) return { ok: false, why: 'COL:' + n };
    }
    const m = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'trial_log'").first();
    const sql = String((m && m.sql) || '').replace(/\s+/g, '');
    for (const c of TRIAL_CHECKS) if (sql.indexOf(c) < 0) return { ok: false, why: 'CHECK' };
    return { ok: true };
  } catch (_) { return { ok: false, why: 'READ_FAILED' }; }
}
