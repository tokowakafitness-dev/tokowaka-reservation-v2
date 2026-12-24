// 会員に見せるカルテを組み立てる（設計35 会員画面 C2・改訂1〜3）・2026-11-06
//
//   ★会員本人（c_myKarte）と、トレーナーの「お客様の見え方」（k_memberPreview）は**この関数だけ**を通る
//     （I-M7＝見え方が食い違わない）。呼ぶ側で項目を足したり削ったりしない。
//
//   ★返す項目は「足す一覧（allowlist）」で作る（I-M2）。k_ の応答を流用して落とす（redact）形にしない。
//     SQL の段階で列を選ぶ（改訂1-8）。全部の列を取る書き方をしない。
//     このファイルには社内メモ・健康情報・同意・セットのメモ・金額の表名や列名を**書かない**
//     （member-karte.test.js がソースを文字列で検査する。説明のコメントにも書かない）。
//
//   ★倒れる向き（設計35 §1）：判定できないものは null／空配列。推測で埋めない。
//     体の記録は verified の凍結＋d1 だけ（I51）。契約は計算の材料がそろって新しいときだけ（I53）。
//
//   customerId は呼ぶ側が確定させたもの（会員なら who.customerId、トレーナーなら共有の範囲を通した顧客）。

import { synthesizeBody, compareRows, sourceTag } from './body-series.js';
import { readCalcInputStatus } from './remain-read-on.js';
import { attachMemberSetNotes, memberSetNoteSince } from './member-set-remark.js';

export const MEMBER_LIMITS = {
  SERIES: 500,      // 推移（古い→新しい）。会員の画面の期間の切替（1か月／3か月／全期間）に全期間を渡す（2026-12-01 オーナー決定・1日1点）
  RECENT: 10,       // 最近の記録（新しい→古い）
  SESSIONS: 20,     // トレーニング（新しい→古い）
  BEST: 200,        // 自己ベストの種目数（トレーナーの bestAll と同じ上限・上限+1 を読んで bestState・設計91）
  SERIES_SESSIONS: 1000,  // 種目ごとの推移を作る回の上限（トレーナーの PAST_LIMITS.SERIES_SESSIONS と同じ・設計91）
  SERIES_POINTS: 4000,    // 会員の応答に載せる推移の点の上限（超えたら古い日から日ごと外して truncated・設計91 関門① 中7）
  NOTES: 20,        // 「お客様へ」の履歴（新しい→古い）
};

const DAY_MS = 86400000;

function jstDate(ms) {
  const d = new Date(Number(ms) + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
/** 有限の数だけ数として返す（文字の数は数に直す）。それ以外は null */
function numOrNull(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}
/**
 * 契約の種別・コースはオーナーが手で書く自由な文字。値段が混ざっていたら丸ごと伏せる（null）（2026-12-01 決定0230「金額は見せない」）
 *   値段に見えるもの：円・¥・$・税込／税抜・数字（半角・全角・漢数字）の後の万・千・k・3桁区切りの数字・4桁以上の数字（「2026年」の年は除く）。迷うものは伏せる側（関門③ Codex）
 */
const PRICE_LIKE = /[円¥￥$＄]|税込|税抜|[\d０-９一二三四五六七八九十百千][.．]?\s*[万千kKｋＫ]|[\d０-９]{1,3}(?:[,，][\d０-９]{3})+|(?<![\d０-９])[\d０-９]{4,}(?![\d０-９]|年)/;
function noPriceOrNull(v) {
  const t = strOrNull(v);
  return t != null && PRICE_LIKE.test(t) ? null : t;
}
function strOrNull(v) {
  if (v == null) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
}
/** 文字の配列の JSON 列 → 配列（壊れていれば空） */
function strArray(s) {
  if (s == null) return [];
  try {
    const a = JSON.parse(String(s));
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x !== '') : [];
  } catch (_) { return []; }
}

// ---------------------------------------------------------------- 目標
async function readGoal(db, cid) {
  //   ★ヒアリングは目標体重の1項目だけを SQL で取り出す（JSON 全体を読まない・改訂1-8）
  const r = await db.prepare(
    `SELECT goal_deadline, json_extract(hearing_json, '$.targetWeight') AS target_weight
       FROM karte_profile WHERE customer_id = ?`
  ).bind(cid).first();
  return {
    targetWeight: r ? numOrNull(r.target_weight) : null,
    deadline: r && isYmd(r.goal_deadline) ? r.goal_deadline : null,
  };
}

// ---------------------------------------------------------------- 体の記録（I51）
async function readBody(db, cid, lbmOn) {
  const empty = { latest: null, prev: null, series: [], recent: [], goalLine: null };
  const fz = await db.prepare(
    `SELECT freeze_id FROM body_freeze WHERE state = 'verified' ORDER BY started_at DESC LIMIT 1`
  ).first();
  if (!fz) return empty;   // ★切り替えが確かめられていない＝何も見せない
  const like = String(fz.freeze_id) + ':%';
  const [rows, goals] = await Promise.all([
    //   並べ替え（後勝ち）に要る id・origin・sheet_order、店舗／ご自身を分ける source_raw（値そのものは返さない）と、見せる3項目だけ
    db.prepare(
      `SELECT id, origin, sheet_order, source_raw, measured_date, weight_kg, body_fat_pct, skeletal_muscle_kg
         FROM body_measurements
        WHERE customer_id = ? AND deleted_at IS NULL
          AND (origin = 'd1' OR (origin = 'sheet' AND origin_key LIKE ?))`
    ).bind(cid, like).all(),
    db.prepare(
      `SELECT id, origin, sheet_order, kind, start_date, end_date, start_weight, target_weight
         FROM body_goals
        WHERE customer_id = ? AND deleted_at IS NULL AND kind = 'meal_goal'
          AND (origin = 'd1' OR (origin = 'sheet' AND origin_key LIKE ?))`
    ).bind(cid, like).all(),
  ]);
  //   1日1点（同じ日は項目ごとに後勝ち・空欄で上書きしない＝k_body と同じ合成）
  //   ★店舗／ご自身（2026-12-01 オーナー決定・線を2本に）：出所の振り分けは body-series.js の sourceTag だけ（'inbody' を含めば店舗）
  //     混ぜた値（weight）は今までどおり。それとは別に、出所ごとに同じ合成をかけた体重を weightStore／weightSelf に載せる
  //     weightSource＝混ぜた体重がどちらの行から来たか（合成の s.w をそのまま使う＝weight と必ず一致する）
  const all = (rows && rows.results) || [];
  const has = (p) => p.weight != null || p.fat != null || p.muscle != null;
  const point = (r) => ({ date: r.d, weight: numOrNull(r.w), fat: numOrNull(r.pbf), muscle: numOrNull(r.smm) });
  //   除脂肪体重（MEMBER_KARTE_LBM が on のときだけ鍵を足す・off なら鍵ごと無い）。値は synthesizeBody の lbm だけ（同じ日・同じ出所・トレーナーの k_body と同じ関数）
  const withLbm = (p, r) => { if (lbmOn) { p.lbm = numOrNull(r.lbm); p.lbmSource = p.lbm == null ? null : (r.s && r.s.lbm === 'i' ? 'store' : 'self'); } return p; };
  const bySrc = { store: synthesizeBody(all.filter((r) => sourceTag(r.source_raw) === 'i')),
                  self: synthesizeBody(all.filter((r) => sourceTag(r.source_raw) !== 'i')) };
  const wOf = {};
  for (const k of ['store', 'self']) { wOf[k] = {}; for (const r of bySrc[k]) wOf[k][r.d] = numOrNull(r.w); }
  const days = synthesizeBody(all)
    .map((r) => {
      const p = withLbm(point(r), r);
      p.weightSource = p.weight == null ? null : (r.s && r.s.w === 'i' ? 'store' : 'self');
      p.weightStore = wOf.store[r.d] == null ? null : wOf.store[r.d];
      p.weightSelf = wOf.self[r.d] == null ? null : wOf.self[r.d];
      return p;
    })
    .filter(has);
  const series = days.slice(-MEMBER_LIMITS.SERIES);
  //   最近の記録：日×出所の行（同じ日に両方あれば2行・店舗を先に）。体脂肪率・骨格筋量はその出所の行に付いた値だけ
  const recent = [];
  for (const k of ['store', 'self']) {
    for (const r of bySrc[k]) { const p = withLbm(point(r), r); if (has(p)) { p.source = k; recent.push(p); } }
  }
  recent.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.source === b.source ? 0 : (a.source === 'store' ? -1 : 1))));
  recent.length = Math.min(recent.length, MEMBER_LIMITS.RECENT);
  //   目標線：meal_goal の最後の行。4つ揃わなければ出さない（期の線は会員画面では使わない）
  const gl = ((goals && goals.results) || []).slice().sort(compareRows);
  const g = gl.length ? gl[gl.length - 1] : null;
  let goalLine = null;
  if (g && isYmd(g.start_date) && isYmd(g.end_date) && numOrNull(g.start_weight) != null && numOrNull(g.target_weight) != null) {
    goalLine = { startDate: g.start_date, endDate: g.end_date, startWeight: numOrNull(g.start_weight), targetWeight: numOrNull(g.target_weight) };
  }
  return {
    latest: days.length ? days[days.length - 1] : null,
    prev: days.length > 1 ? days[days.length - 2] : null,
    series, recent, goalLine,
  };
}

/**
 * 目標体重（会員カルテの体組成と同じ選び方・liff の target）：ヒアリングの目標体重 → 無ければ目標線（meal_goal の最後の行・4つ揃うときだけ）の目標体重。
 *   公式 LINE の記録のカードが前回比の色（近づいた・離れた）にだけ使う。読めなければ null（＝中立の色・返事は止めない）
 */
export async function readTargetWeight(db, cid) {
  const g = await readGoal(db, cid);
  if (g.targetWeight != null) return g.targetWeight;
  const fz = await db.prepare(`SELECT freeze_id FROM body_freeze WHERE state = 'verified' ORDER BY started_at DESC LIMIT 1`).first();
  if (!fz) return null;
  const r = await db.prepare(
    `SELECT id, origin, sheet_order, kind, start_date, end_date, start_weight, target_weight
       FROM body_goals
      WHERE customer_id = ? AND deleted_at IS NULL AND kind = 'meal_goal'
        AND (origin = 'd1' OR (origin = 'sheet' AND origin_key LIKE ?))`
  ).bind(cid, String(fz.freeze_id) + ':%').all();
  const gl = ((r && r.results) || []).slice().sort(compareRows);
  const x = gl.length ? gl[gl.length - 1] : null;
  if (x && isYmd(x.start_date) && isYmd(x.end_date) && numOrNull(x.start_weight) != null && numOrNull(x.target_weight) != null) return numOrNull(x.target_weight);
  return null;
}

// ---------------------------------------------------------------- トレーニング
/**
 * 自己ベスト（生きた記録すべて・種目ごと）を読む文。★会員の画面（c_myKarte・k_memberPreview）と
 *   トレーナーの画面（k_training の bestAll・設計62）が同じこの1つを使う（I66・I94）
 *   規則：本セットだけ（ドロップは別の表）・無理やりを除く・重さ最大→同じなら回数最大→同じなら**早い日**（初めて出した日）
 *   limit：返す種目の数（名前の順）。上限を超えたか知りたいときは limit+1 を渡して数える
 */
export function bestAllQuery(db, cid, limit) {
  const n = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 1)));
  return db.prepare(
    `SELECT exercise, weight_kg, reps, session_date FROM (
       SELECT t.exercise, t.weight_kg, t.reps, s.session_date,
              ROW_NUMBER() OVER (PARTITION BY t.exercise ORDER BY t.weight_kg DESC, t.reps DESC, s.session_date ASC) AS rn
         FROM karte_tr_sets t JOIN karte_tr_sessions s ON s.session_id = t.session_id
         LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
        WHERE s.customer_id = ? AND s.deleted_at IS NULL AND e.forced IS NULL)
      WHERE rn = 1 ORDER BY exercise LIMIT ${n}`
  ).bind(cid);
}

/** 推定1RM（Epley）。回数1は重量そのもの・13回以上は出さない・重量0は0。★式はここ1か所（トレーナーの routes/karte.js もこれを使う・設計91） */
export function e1rm(weight, reps) {
  const w = Number(weight), r = Number(reps);
  if (!(w >= 0) || !(r >= 1)) return null;
  if (r > 12) return null;
  if (r === 1) return Math.round(w * 100) / 100;   // 設計103 (a)：重さは小数第2位まで（1.25 を 1.3 にしない）
  return Math.round(w * (1 + r / 30) * 10) / 10;
}

/**
 * 種目ごとの推移の材料（設計90・設計91）。★トレーナーの k_trainingAll（seriesAll）と会員の history が同じこの関数を通る（I-M13）
 *   回を LIMIT N+1 で選び、打ち切りは日の境（N件目と N+1件目が同じ日ならその日を丸ごと外す）。採る日が決まってからセットを読む
 *   点 {d, exercise, e1rm, w, r, vol}：本セットだけ（ドロップは別の表）・無理やりを除く（印は条件にだけ書く）・同じ重さ×回数のセットを潰さない（I-EH4）
 *     w・r＝重さ最大→同じなら回数最大／vol＝Σ重さ×回数（小数1桁）／e1rm＝その日の最大（13回以上は null・点は返す）。補助の回数は足さない
 *   返す {series, from, truncated}。読む列は日付・種目名・重さ・回数だけ
 */
export async function exerciseSeries(db, cid, N) {
  const ss = await db.prepare(
    `SELECT session_date FROM karte_tr_sessions WHERE customer_id = ? AND deleted_at IS NULL
      ORDER BY session_date DESC, created_at DESC, session_id DESC LIMIT ${N + 1}`
  ).bind(cid).all();
  const rows = (ss && ss.results) || [];
  let fromDay = null, truncated = false;
  if (rows.length > N) {
    truncated = true;
    const cut = rows[N - 1].session_date;
    if (rows[N].session_date === cut) {
      const kept = rows.slice(0, N).filter((x) => x.session_date !== cut);
      fromDay = kept.length ? kept[kept.length - 1].session_date : null;
    } else fromDay = cut;
  } else fromDay = rows.length ? rows[rows.length - 1].session_date : null;
  const series = [];
  if (fromDay) {
    const st = await db.prepare(
      `SELECT s.session_date, t.exercise, t.weight_kg, t.reps
         FROM karte_tr_sets t JOIN karte_tr_sessions s ON s.session_id = t.session_id
         LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
        WHERE s.customer_id = ? AND s.deleted_at IS NULL AND e.forced IS NULL AND s.session_date >= ?`
    ).bind(cid, fromDay).all();
    const day = new Map();
    for (const x of ((st && st.results) || [])) {
      const w = Number(x.weight_kg), r = Number(x.reps);
      if (!(w >= 0) || !(r >= 1)) continue;
      const v = e1rm(w, r);
      const k = x.session_date + '\u0000' + x.exercise;
      let p = day.get(k);
      if (!p) { p = { d: x.session_date, exercise: x.exercise, e1rm: null, w, r, vol: 0 }; day.set(k, p); }
      if (v != null && (p.e1rm == null || v > p.e1rm)) p.e1rm = v;
      if (w > p.w || (w === p.w && r > p.r)) { p.w = w; p.r = r; }
      p.vol += w * r;
    }
    for (const v of day.values()) { v.vol = Math.round(v.vol * 10) / 10; series.push(v); }
    series.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : (a.exercise < b.exercise ? -1 : a.exercise > b.exercise ? 1 : 0)));
  }
  return { series, from: fromDay, truncated };
}

/** 数字の無い種目（実施のみ）の日 [{d, exercise}]。範囲は exerciseSeries の from 以後（日単位）。日×種目で1つ。読む列は日付と種目名だけ（設計90・91） */
export async function exerciseDoneDays(db, cid, fromDay) {
  const r = await db.prepare(
    `SELECT DISTINCT s.session_date AS d, x.exercise AS exercise
       FROM karte_tr_exercises x JOIN karte_tr_sessions s ON s.session_id = x.session_id
      WHERE s.customer_id = ? AND s.deleted_at IS NULL AND x.done_only = 1 AND s.session_date >= ?
      ORDER BY s.session_date, x.exercise`
  ).bind(cid, fromDay).all();
  return ((r && r.results) || []).map((x) => ({ d: x.d, exercise: x.exercise }));
}

/**
 * 会員に返す推移（設計91）。★readTraining の中からだけ呼ぶ＝MEMBER_KARTE_TRAINING が on のときだけ（I-M9）
 *   series が読めなければ null（画面は「いまは表示できません」）。done だけ読めなければ done:null。parts だけ読めなければ {}（画面は固定の表と名前の推定）
 *   点が SERIES_POINTS を超えたら古い日から日ごと丸ごと外し、state:'truncated'・from を残した最古の日に
 *   parts：共有の種目の一覧（名前と部位だけ・上限 500＝トレーナーの k_exercises と同じ範囲）のうち、この会員の点・実施のみに出る名前だけ（他の会員の種目名を返さない）
 */
//   倒れたことを見えるように（どの段か だけ・ID や中身は書かない＝I-M8）。Cloudflare のログで数える
function histWarn(stage) { try { console.warn('[member-karte] history fallback ' + stage); } catch (_) {} }
async function readExerciseHistory(db, cid) {
  let x;
  try { x = await exerciseSeries(db, cid, MEMBER_LIMITS.SERIES_SESSIONS); } catch (_) { histWarn('series'); return null; }
  let series = x.series, from = x.from, truncated = x.truncated;
  if (series.length > MEMBER_LIMITS.SERIES_POINTS) {
    const days = [...new Set(series.map((p) => p.d))].sort();   // 古い→新しい
    let n = series.length, i = 0;
    const cnt = {};
    for (const p of series) cnt[p.d] = (cnt[p.d] || 0) + 1;
    while (n > MEMBER_LIMITS.SERIES_POINTS && i < days.length) { n -= cnt[days[i]]; i++; }
    from = i < days.length ? days[i] : null;
    series = from ? series.filter((p) => p.d >= from) : [];
    truncated = true;
  }
  let done = null;
  try { done = from ? await exerciseDoneDays(db, cid, from) : []; } catch (_) { done = null; histWarn('done'); }
  const parts = {};
  try {
    const mine = new Set(series.map((p) => String(p.exercise)).concat((done || []).map((p) => String(p.exercise))));
    if (mine.size) {
      const r = await db.prepare(`SELECT name, part FROM karte_exercises WHERE deleted_at IS NULL ORDER BY name LIMIT 501`).all();
      for (const e of ((r && r.results) || []).slice(0, 500)) {
        const nm = String(e.name);
        if (mine.has(nm) && typeof e.part === 'string') parts[nm] = e.part;
      }
    }
  } catch (_) { for (const k of Object.keys(parts)) delete parts[k]; histWarn('parts'); }
  return { series, from, state: truncated ? 'truncated' : 'ok', done, parts };
}

async function readTraining(env, db, cid) {
  //   担当（2026-12-03 オーナー「記録者の名前を載せて」）：回を最初に保存したトレーナー（author_trainer_id）を名簿の表示名に直して返す。
  //     ★ID は返さない。名簿に当たらなければ null（会員の画面は出さない）。同じ1本の文で引く（回の数だけ問い合わせない）
  const ss = await db.prepare(
    `SELECT s.session_id, s.session_date, tr.name AS trainer_name FROM karte_tr_sessions s
       LEFT JOIN trainers tr ON tr.trainer_id = s.author_trainer_id
      WHERE s.customer_id = ? AND s.deleted_at IS NULL
      ORDER BY s.session_date DESC, s.created_at DESC LIMIT ${MEMBER_LIMITS.SESSIONS}`
  ).bind(cid).all();
  const sessions = (ss && ss.results) || [];
  //   ★無理やりのセットは会員に出さない（設計38 §6-3・オーナー確定・I67）。出さない集合は SQL の WHERE で決める
  //     ＝日別・自己ベスト・推移が同じ集合から作られ、食い違わない。印の列は WHERE と JOIN の条件にだけ書き、SELECT 句には書かない
  //   自己ベスト：生きた記録すべてから、種目ごとに重さ最大→同じなら回数最大→同じなら早い日。本セットだけ（ドロップは別の表）
  const bestQ = bestAllQuery(db, cid, MEMBER_LIMITS.BEST + 1).all();
  if (!sessions.length) {
    await bestQ;
    return { sessions: [], best: [], bestState: 'ok', history: { series: [], from: null, state: 'ok', done: [], parts: {} } };
  }
  const ids = sessions.map((x) => x.session_id);
  const ph = ids.map(() => '?').join(',');
  const [st, xs, ds, tg, bs, history, fs] = await Promise.all([
    //   ★セットは種目・番号・重さ・回数・補助だけ（セットに付けた文は読まない）。
    //     新しい回（付加あり）は ord の順、古い回は ord が NULL＝今までどおり入力の順（set_id の順）
    db.prepare(
      `SELECT t.set_id, t.session_id, t.exercise, t.set_no, t.weight_kg, t.reps, e.ord, e.assist_reps
         FROM karte_tr_sets t LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
        WHERE t.session_id IN (${ph}) AND e.forced IS NULL ORDER BY t.session_id, e.ord, t.set_id`
    ).bind(...ids).all(),
    //   種目の並び（新しい形の回だけ行がある）
    db.prepare(
      `SELECT session_id, ord, exercise, done_only FROM karte_tr_exercises
        WHERE session_id IN (${ph}) ORDER BY session_id, ord`
    ).bind(...ids).all(),
    //   ドロップ：その段が無理やりでなく、親の本セットも無理やりでないものだけ
    db.prepare(
      `SELECT d.set_id, d.weight_kg, d.reps, d.assist_reps
         FROM karte_tr_drops d JOIN karte_tr_sets t ON t.set_id = d.set_id
         LEFT JOIN karte_tr_set_ext e ON e.set_id = d.set_id
        WHERE t.session_id IN (${ph}) AND d.forced IS NULL AND e.forced IS NULL ORDER BY d.set_id, d.drop_seq`
    ).bind(...ids).all(),
    //   日のタグ＝その session に付いた生きた枚の tags
    db.prepare(
      `SELECT session_id, tags_json FROM karte_member_notes
        WHERE customer_id = ? AND deleted_at IS NULL AND session_id IN (${ph})`
    ).bind(cid, ...ids).all(),
    bestQ,
    readExerciseHistory(db, cid).catch(() => { histWarn('build'); return null; }),   // 設計91：種目ごとの推移（トレーナーと同じ関数）。思わぬ失敗でも日別の回を巻き込まない（history:null・関門②）
    //   設計105：挙がらなかったセット（回数0）。種目・番号・重さ・補助だけ（文は読まない＝本セットと同じ）。自己ベスト・推移は karte_tr_sets だけから作る＝入らない
    db.prepare(
      `SELECT session_id, ord, set_no, weight_kg, assist_reps FROM karte_tr_fails WHERE session_id IN (${ph}) ORDER BY session_id, ord, set_no`
    ).bind(...ids).all(),
  ]);
  const setsBy = {};
  for (const s of ((st && st.results) || [])) (setsBy[s.session_id] = setsBy[s.session_id] || []).push(s);
  const exBy = {};
  for (const x of ((xs && xs.results) || [])) (exBy[x.session_id] = exBy[x.session_id] || []).push(x);
  const failsBy = {};
  for (const f of ((fs && fs.results) || [])) (failsBy[f.session_id] = failsBy[f.session_id] || []).push(f);
  const dropBy = {};
  for (const d of ((ds && ds.results) || [])) {
    (dropBy[d.set_id] = dropBy[d.set_id] || []).push({ weight: numOrNull(d.weight_kg), reps: numOrNull(d.reps), assist: numOrNull(d.assist_reps) });
  }
  //   セット { setNo, weight, reps, assist }。ドロップがあるときだけ drops（古い会員の画面はドロップが見えないだけ）
  const setOut = (s) => {
    const o = { setNo: numOrNull(s.set_no), weight: numOrNull(s.weight_kg), reps: numOrNull(s.reps), assist: numOrNull(s.assist_reps) };
    if (dropBy[s.set_id]) o.drops = dropBy[s.set_id];
    return o;
  };
  //   設計78：会員に出してよい文は member-set-remark.js が付ける（新しい形の回の (ord, set_no)・数字の無い種目は set_no 0）
  const refs = [];
  const tagsBy = {};
  for (const t of ((tg && tg.results) || [])) tagsBy[t.session_id] = strArray(t.tags_json);
  const out = sessions.map((se) => {
    const items = [];
    const xl = exBy[se.session_id];
    if (xl) {
      //   新しい形の回：ord の順。同じ名前の2つの種目は2行。数字の無い種目は「実施」
      //   ★本セットが全部出せない種目（全部無理やり）は、数字の無い種目でなければ種目ごと出さない（名前だけの空の行を出さない）
      const byOrd = {};
      for (const s of (setsBy[se.session_id] || [])) (byOrd[s.ord] = byOrd[s.ord] || []).push(s);
      //   設計105：回数0のセットを同じ ord に set_no の順で入れる（set_id は無い＝ドロップを引かない）
      const fl = failsBy[se.session_id];
      if (fl) {
        for (const f of fl) (byOrd[f.ord] = byOrd[f.ord] || []).push({ set_id: null, session_id: f.session_id, set_no: f.set_no, weight_kg: f.weight_kg, reps: 0, ord: f.ord, assist_reps: f.assist_reps });
        for (const k of Object.keys(byOrd)) byOrd[k].sort((a, b) => (Number(a.set_no) || 0) - (Number(b.set_no) || 0));
      }
      for (const x of xl) {
        if (x.done_only === 1) {
          const it = { exercise: String(x.exercise), sets: [], done: true };
          refs.push({ sid: se.session_id, ord: x.ord, setNo: 0, obj: it });
          items.push(it); continue;
        }
        const ss = byOrd[x.ord] || [];
        if (ss.length) {
          const it = { exercise: String(x.exercise), sets: ss.map((s) => {
            const o = setOut(s);
            refs.push({ sid: se.session_id, ord: x.ord, setNo: numOrNull(s.set_no), obj: o });
            return o;
          }) };
          refs.push({ sid: se.session_id, ord: x.ord, setNo: 0, obj: it });   // 設計104：数字のある種目の種目のメモ（set_no 0・I-M12 の決まりで remark）
          items.push(it);
        }
      }
    } else {
      const at = {};
      for (const s of (setsBy[se.session_id] || [])) {
        const ex = String(s.exercise);
        if (!(ex in at)) { at[ex] = items.length; items.push({ exercise: ex, sets: [] }); }
        items[at[ex]].sets.push(setOut(s));
      }
    }
    return { date: se.session_date, items, tags: tagsBy[se.session_id] || [], trainerName: strOrNull(se.trainer_name) };
  });
  await attachMemberSetNotes(db, env, refs);
  const bRows = (bs && bs.results) || [];
  const best = bRows.slice(0, MEMBER_LIMITS.BEST).map((b) => ({
    exercise: String(b.exercise), weight: numOrNull(b.weight_kg), reps: numOrNull(b.reps), date: b.session_date,
  }));
  return { sessions: out, best, bestState: bRows.length > MEMBER_LIMITS.BEST ? 'truncated' : 'ok', history };
}

// ---------------------------------------------------------------- 「お客様へ」
async function readMemberNotes(db, cid, opts) {
  //   ★書いた時刻（created_at）が MEMBER_SET_NOTE_SINCE 以後の枚だけ（2026-12-17 オーナー了承「載るのは 12/17 以後に書いた文だけ」・I-M10）。
  //     SINCE が未設定・形が違う＝1枚も返さない（SQL も出さない・答えない側）。直した時刻（updated_at）では開かない＝前に書いた枚を後から直しても出ない
  const since = opts ? opts.sinceMs : null;
  if (since == null || !Number.isFinite(since)) return [];
  //   ★session のある枚は、生きた session（同じ顧客）があるときだけ（改訂2-1＝消し忘れがあっても会員に出ない）
  //   ★担当は名簿の表示名に直す。ID は返さない
  const r = await db.prepare(
    `SELECT m.mnote_id, m.session_id, m.session_date, m.message, m.todo_json, m.tags_json, m.author_trainer_id, m.rev,
            tr.name AS trainer_name
       FROM karte_member_notes m
       LEFT JOIN karte_tr_sessions s ON s.session_id = m.session_id AND s.deleted_at IS NULL AND s.customer_id = m.customer_id
       LEFT JOIN trainers tr ON tr.trainer_id = m.author_trainer_id
      WHERE m.customer_id = ? AND m.deleted_at IS NULL AND m.created_at >= ?
        AND (m.session_id IS NULL OR s.session_id IS NOT NULL)
      ORDER BY m.session_date DESC, m.created_at DESC LIMIT ${MEMBER_LIMITS.NOTES}`
  ).bind(cid, since).all();
  const me = String((opts && opts.viewerTrainerId) || '');
  return ((r && r.results) || []).map((n) => {
    const o = { date: n.session_date, message: strOrNull(n.message), todo: strArray(n.todo_json), trainerName: strOrNull(n.trainer_name) };
    if (opts && opts.includeIds) {
      o.mnoteId = n.mnote_id;
      o.rev = numOrNull(n.rev);
      o.sessionId = n.session_id || null;
      o.authorIsMe = me !== '' && String(n.author_trainer_id || '') === me;
      o.tags = strArray(n.tags_json);   // 「直す」でその枚のタグを出す（日付から推測しない＝同じ日に2回でも取り違えない・Codex 関門②）
    }
    return o;
  });
}

// ---------------------------------------------------------------- 契約（I53 を満たすときだけ）
async function readContract(env, cid, nowMs) {
  const db = env.DB;
  //   ★計算の材料4つが同じ回で45分未満でなければ答えない（I53 の判定をそのまま使う）
  if ((await readCalcInputStatus(env, nowMs)) !== 'ok') return null;
  const meta = await db.prepare(`SELECT payload FROM calc_meta WHERE key = 'contract_cols'`).first();
  if (!meta) return null;
  let cols = null;
  try { cols = JSON.parse(meta.payload).cols; } catch (_) { cols = null; }
  if (!cols || typeof cols !== 'object') return null;
  const idx = (k) => (Number.isInteger(cols[k]) && cols[k] >= 0 ? cols[k] : -1);
  //   ★行の全体（金額・支払いを含む）を読まない。会員に見せる列だけを SQL で取り出す（改訂1-8・Codex 関門②）
  const KEYS = ['type', 'course', 'freq', 'trainer', 'ticket'];
  const sel = KEYS.map((k) => (idx(k) >= 0 ? `json_extract(row_json, '$[${idx(k)}]') AS c_${k}` : `NULL AS c_${k}`)).join(', ');
  //   契約期間内で開始が最新の行（GAS の _lbFindContract と同じ選び方）。終了日はその日の終わりまで有効
  const row = await db.prepare(
    `SELECT ${sel}, start_ms, end_ms FROM calc_contract_rows
      WHERE customer_id = ? AND start_ms IS NOT NULL AND start_ms <= ?
        AND (end_ms IS NULL OR end_ms + ${DAY_MS} > ?)
      ORDER BY start_ms DESC LIMIT 1`
  ).bind(cid, nowMs, nowMs).first();
  if (!row) return null;
  const pick = (k) => (row['c_' + k] === undefined ? null : row['c_' + k]);
  //   担当：行の文字を名簿の表示名に直す（ID か表示名がちょうど1人に当たるときだけ）。行の文字はそのまま出さない
  let trainerName = null;
  const raw = strOrNull(pick('trainer'));
  if (raw) {
    const t = await db.prepare(`SELECT name FROM trainers WHERE trainer_id = ? OR name = ? LIMIT 2`).bind(raw, raw).all();
    const hit = (t && t.results) || [];
    if (hit.length === 1) trainerName = strOrNull(hit[0].name);
  }
  const freqRaw = pick('freq');
  return {
    type: noPriceOrNull(pick('type')),
    course: noPriceOrNull(pick('course')),
    freq: numOrNull(freqRaw) != null ? numOrNull(freqRaw) : strOrNull(freqRaw),
    trainerName,
    //   ★期間の列が契約表に無ければ推定しない（改訂1-5）。値は GAS が解釈したミリ秒から日本時間の日付へ
    startDate: idx('start') >= 0 && row.start_ms != null ? jstDate(row.start_ms) : null,
    endDate: idx('end') >= 0 && row.end_ms != null ? jstDate(row.end_ms) : null,
    tickets: numOrNull(pick('ticket')),
  };
}

/**
 * トレーニングの記録を会員に見せるか（wrangler.toml の MEMBER_KARTE_TRAINING・2026-12-01 オーナー決定「会員には見せない」）
 *   ★厳密に "on" のときだけ見せる。書かない・打ち間違い＝見せない側に倒れる
 *   ★見せないときは training を null にし、トレーニングの表に SQL を1本も出さない（応答に載らない＝画面を覗いても無い）
 *   ★会員本人（c_myKarte）とトレーナーの「お客様の見え方」（k_memberPreview）の両方がここを通る＝見え方が食い違わない（I-M7）
 */
export function memberTrainingOn(env) {
  return String((env && env.MEMBER_KARTE_TRAINING) || '') === 'on';
}

/**
 * 「お客様へ」（指導の履歴）を会員に見せるか（wrangler.toml の MEMBER_KARTE_NOTES・2026-12-01 オーナー決定「準備中」）
 *   ★厳密に "on" のときだけ。それ以外は notes を null にし、karte_member_notes に SQL を出さない（応答に載らない）
 *   ★会員本人とトレーナーの「お客様の見え方」の両方がここを通る（I-M7）
 */
export function memberNotesOn(env) {
  return String((env && env.MEMBER_KARTE_NOTES) || '') === 'on';
}

/**
 * 除脂肪体重を会員に見せるか（wrangler.toml の MEMBER_KARTE_LBM・2026-12-24 オーナー要望・既定は書かない＝見せない）
 *   ★厳密に "on" のときだけ body.latest／prev／series／recent に lbm・lbmSource を載せる。それ以外は鍵ごと載せない
 *   ★会員本人とトレーナーの「お客様の見え方」の両方がここを通る（I-M7）
 */
export function memberLbmOn(env) {
  return String((env && env.MEMBER_KARTE_LBM) || '') === 'on';
}

/**
 * 会員に見せるカルテ（設計35 の応答の形）
 *   opts.includeContract  true のときだけ契約の表を問い合わせる（false なら SQL を1本も出さない・改訂2-3）
 *   opts.includeIds       k_memberPreview のときだけ true（notes に mnoteId・rev・sessionId・authorIsMe）
 *   opts.viewerTrainerId  authorIsMe の判定に使う（includeIds のときだけ）
 */
export async function buildMemberKarte(env, customerId, opts) {
  const o = opts || {};
  const cid = String(customerId || '');
  const db = env.DB;
  const now = typeof o.nowMs === 'number' ? o.nowMs : Date.now();
  const [goal, body, training, notes, contract] = await Promise.all([
    readGoal(db, cid),
    readBody(db, cid, memberLbmOn(env)),
    memberTrainingOn(env) ? readTraining(env, db, cid) : Promise.resolve(null),
    memberNotesOn(env) ? readMemberNotes(db, cid, { includeIds: o.includeIds === true, viewerTrainerId: o.viewerTrainerId, sinceMs: memberSetNoteSince(env) }) : Promise.resolve(null),   // I-M10：SINCE 以後に書いた枚だけ（会員本人とお客様の見え方が同じ線＝I-M7）
    o.includeContract === true ? readContract(env, cid, now) : Promise.resolve(null),
  ]);
  return { goal, body, training, notes, contract };
}
