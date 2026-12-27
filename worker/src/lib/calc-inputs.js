// 設計84 §3-1・設計85 §2-2：報酬（reward.js）と売上（sales.js）の入力を組み立てる1か所（I-NUM11）
//   ★契約の移行（決定0158）の後は、この関数の中だけを契約の正本の表へ差し替える（段3）
//   ★新しい写しは作らない。残数の計算のために既にある calc_contract_rows／calc_meta を読むだけ（決定0246 に響かない）
//   ★契約の写しの鮮度は I53 と同じ判定（材料4つの回が揃い45分未満）＝readCalcInputStatus を使う（書き直さない）
import { readCalcInputStatus } from './remain-read-on.js';
import { monthStartMs, addMonths } from './pay-due.js';
import { FRESH_SQL } from './fresh.js';
import { masterCols, masterByCustomer, findHeader, cellNum, cellDate } from './contract-pick.js';
import { TARGET_RULES, memberTarget, unitRewardOf } from './target.js';
import { trialSchemaOk } from './trial-schema.js';
import { assembleCalcInput } from '../calc.js';
import { vhNextOf } from './visit-history.js';

const BOOKING_COLS = 'reservation_id, session_id, customer_id, trainer_id, start_at, kind, book_type, attendee_count, status, b1_event_id, external_event_id, origin';

/**
 * opts { trainerId }（任意）
 * 返り値 {
 *   monthKey, from, to,
 *   truth: 'ledger'|'d1'|null,                 booking_meta.truth（読めなければ null）
 *   bookings: { state: 'ok'|'none', rows },    その月（JST）の bookings の行（読めなければ none）
 *   contracts: { state: 'ok'|<I53 の理由>|'none', rows: [{customer_id, idx, row}], headers }
 * }
 */
export async function calcInputs(env, monthKey, nowMs, opts) {
  //   opts.trainerId を渡すと bookings を SQL で担当に絞る（トレーナーの窓口は他の担当の行を引かない・I-NUM1）
  const tid = opts && opts.trainerId != null ? String(opts.trainerId) : null;
  const from = monthStartMs(monthKey), to = monthStartMs(addMonths(monthKey, 1));
  const out = { monthKey, from, to, truth: null, bookings: { state: 'none', rows: [] }, contracts: { state: 'none', rows: [], headers: [] } };
  try {
    const m = await env.DB.prepare('SELECT truth FROM booking_meta WHERE id = 1').first();
    out.truth = m ? String(m.truth) : null;
    const r = tid != null
      ? await env.DB.prepare(`SELECT ${BOOKING_COLS} FROM bookings WHERE start_at >= ? AND start_at < ? AND trainer_id = ? ORDER BY start_at, reservation_id`).bind(from, to, tid).all()
      : await env.DB.prepare(`SELECT ${BOOKING_COLS} FROM bookings WHERE start_at >= ? AND start_at < ? ORDER BY start_at, reservation_id`).bind(from, to).all();
    out.bookings = { state: 'ok', rows: (r && r.results) || [] };
  } catch (_) { out.bookings = { state: 'none', rows: [] }; }
  try {
    const st = await readCalcInputStatus(env, nowMs);
    const meta = await env.DB.prepare(`SELECT payload FROM calc_meta WHERE key = 'contract_cols'`).first();
    let headers = null;
    try { const p = meta ? JSON.parse(meta.payload) : null; headers = p && Array.isArray(p.headers) ? p.headers : null; } catch (_) { headers = null; }
    if (!headers) { out.contracts = { state: 'none', rows: [], headers: [] }; return out; }
    const r = await env.DB.prepare('SELECT customer_id, idx, row_json FROM calc_contract_rows ORDER BY idx, customer_id').all();
    const rows = [];
    for (const x of ((r && r.results) || [])) {
      let row = null; try { row = JSON.parse(x.row_json); } catch (_) { row = null; }
      if (Array.isArray(row)) rows.push({ customer_id: x.customer_id, idx: Number(x.idx), row });
    }
    out.contracts = { state: st, rows, headers };
  } catch (_) { out.contracts = { state: 'none', rows: [], headers: [] }; }
  return out;
}

// ================================================================ 設計84 §23：あるべきセッションの入力（I-NUM11 の1か所・I-NUM18）
//   ★読むだけ（monthly_quota・reservation_allocations・ticket_packs に書かない＝0009 の「used を触るのはトリガーだけ」）
//   ★opts.trainerId を渡すと、どの表も SQL で担当の会員に絞る（customers.default_trainer_id = ?・I-NUM1）。顧客の氏名は読まない
//   ★新しさは fresh.js の FRESH_SQL（会員の残数と同じ門）。複製しない

const JST_MS = 9 * 3600000;
function ymdJst(ms) { const d = new Date(ms + JST_MS); return d.getUTCFullYear() + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0'); }

/**
 * 返り値 { state: 'ok'|'none', monthKey, rows: [{ customerId, trainerKey, ...memberTarget }] }
 *   contracts：calcInputs の contracts（同じ回の写しを使い回す）。state が ok でなければ単価は全員 null（金額だけ外す）
 */
export async function targetInputs(env, monthKey, nowMs, opts, contracts) {
  const tid = opts && opts.trainerId != null ? String(opts.trainerId) : null;
  const from = monthStartMs(monthKey), to = monthStartMs(addMonths(monthKey, 1));
  const ex = TARGET_RULES.excludedStatuses;
  const scope = tid != null
    ? { sql: `customer_id IN (SELECT customer_id FROM customers WHERE default_trainer_id = ? AND COALESCE(contract_status, '') NOT IN (${ex.map(() => '?').join(', ')}))`, args: [tid, ...ex] }
    : { sql: `customer_id IN (SELECT customer_id FROM customers WHERE COALESCE(contract_status, '') NOT IN (${ex.map(() => '?').join(', ')}))`, args: [...ex] };
  let cs, qs, fs, ps, as;
  try {
    [cs, qs, fs, ps, as] = await Promise.all([
      env.DB.prepare(`SELECT customer_id, COALESCE(default_trainer_id, '') AS t, COALESCE(contract_status, '') AS st FROM customers WHERE ${scope.sql}`).bind(...scope.args).all(),
      env.DB.prepare(`SELECT customer_id, quota, used, lent, coverage, as_of_month FROM monthly_quota WHERE month_key = ? AND ${scope.sql}`).bind(monthKey, ...scope.args).all(),
      env.DB.prepare(`SELECT customer_id, CASE WHEN ${FRESH_SQL} THEN 1 ELSE 0 END AS f FROM customer_sync_version WHERE ${scope.sql}`).bind(...scope.args).all(),
      env.DB.prepare(`SELECT customer_id, COUNT(*) AS n, MAX(valid_from) AS vf, total FROM ticket_packs WHERE valid_from < ? AND valid_to >= ? AND ${scope.sql} GROUP BY customer_id`).bind(to, from, ...scope.args).all(),
      env.DB.prepare(`SELECT a.customer_id, a.source, (SELECT MIN(b.start_at) FROM bookings b WHERE b.alloc_key = a.reservation_id) AS start_at
          FROM reservation_allocations a
         WHERE ((a.source = 'monthly' AND a.month_key = ?) OR (a.source IN ('ticket', 'pair', 'transfer') AND a.resv_month = ?)) AND a.${scope.sql}`).bind(monthKey, monthKey, ...scope.args).all(),
    ]);
  } catch (_) { return { state: 'none', monthKey, rows: [] }; }
  const res = (x) => ((x && x.results) || []);
  const quota = new Map(res(qs).map((r) => [r.customer_id, r]));
  const fresh = new Map(res(fs).map((r) => [r.customer_id, Number(r.f) === 1]));
  const packs = new Map(res(ps).map((r) => [r.customer_id, Number(r.n)]));
  const packRow = new Map(res(ps).map((r) => [r.customer_id, r]));
  const al = new Map();
  for (const a of res(as)) {
    const o = al.get(a.customer_id) || { monthlyDone: 0, ticketUsed: 0, ticketDone: 0, transfer: 0 };
    const past = a.start_at != null && Number(a.start_at) < nowMs;   // 時刻の分からない引当は済みに数えない（予定に入る）
    if (a.source === 'monthly') { if (past) o.monthlyDone++; }
    else if (a.source === 'transfer') o.transfer++;
    else { o.ticketUsed++; if (past) o.ticketDone++; }
    al.set(a.customer_id, o);
  }
  // 契約の写し → 単価（1回あたりの報酬）と理想の来店頻度（Q4）
  const C = contracts || { state: 'none', rows: [], headers: [] };
  const mc = C.state === 'ok' ? masterCols(C.headers) : { ok: false };
  const byCust = mc.ok ? masterByCustomer(C.rows, mc.cols) : new Map();
  const fCol = C.headers && C.headers.length ? findHeader(C.headers, TARGET_RULES.idealFreqHeaders) : -1;
  const sCol = mc.ok ? mc.cols.start : -1, tCol = mc.ok ? mc.cols.type : -1;
  const first = ymdJst(from), last = ymdJst(to - 1), today = ymdJst(nowMs);
  const dates = (today >= first && today <= last) ? [today, last, first] : [last, first];
  //   ★一度書いたら、書き直すまで使う（オーナー 2026-12-25）：その月までに始まった行のうち、記入のある行でいちばん新しい開始のもの。
  //     契約の終わりは見ない（チケットを足すと新しい行は空欄＝前の行の期限が切れても前の記入を使う）。翌月以降に始まる行はその月まで使わない
  //   ★読めない記入（「4回」等）は前の行へ戻らず null＝頻度の未記入に出す（書き間違いを隠さない）
  function idealFreqOf(cid) {
    if (fCol < 0) return null;
    let best = null;
    for (const x of (C.rows || [])) {
      if (x.customer_id !== cid || !Array.isArray(x.row)) continue;
      if (tCol >= 0 && !TARGET_RULES.idealFreqTypes.includes(String(x.row[tCol] == null ? '' : x.row[tCol]).trim())) continue;
      const s = sCol >= 0 ? cellDate(x.row[sCol], false) : '';
      if (s && s > last) continue;
      const raw = x.row[fCol];
      if (raw === '' || raw == null) continue;
      const v = cellNum(raw);
      if (!best || s > best.s) best = { s, v };
    }
    return best ? best.v : null;
  }
  const rows = [];
  for (const c of res(cs)) {
    const cid = c.customer_id;
    const a = al.get(cid) || { monthlyDone: 0, ticketUsed: 0, ticketDone: 0, transfer: 0 };
    const m = { customerId: cid, status: c.st, quota: quota.get(cid) || null, fresh: fresh.get(cid) === true, hasTicket: (packs.get(cid) || 0) > 0,
      monthlyDone: a.monthlyDone, ticketUsed: a.ticketUsed, ticketDone: a.ticketDone, transfer: a.transfer, idealFreq: idealFreqOf(cid), unit: null };
    const pre = memberTarget(m, monthKeyOfMs(nowMs));
    let unitWhy = '';
    if (pre.kind && pre.state === 'ok') {
      if (C.state !== 'ok' || !mc.ok) unitWhy = C.state !== 'ok' ? 'contracts_stale' : 'schema';
      else { const u = unitRewardOf(byCust.get(cid) || [], pre.kind, dates); m.unit = u.unit; unitWhy = u.unit == null ? u.reason : ''; }
    }
    const r = m.unit == null ? pre : memberTarget(m, monthKeyOfMs(nowMs));
    //   会員の一覧（札を押す）の理由：単価が決まらない理由・回数券の契約（いちばん新しい有効なパックの開始と回数）。氏名は持たない
    if (unitWhy) r.unitWhy = unitWhy;
    if (r.state === 'freq_missing') { const pk = packRow.get(cid); if (pk) r.pack = { from: Number(pk.vf), total: Number(pk.total) }; }
    rows.push({ customerId: cid, trainerKey: c.t || '?', ...r });
  }
  return { state: 'ok', monthKey, rows };
}
function monthKeyOfMs(ms) { const d = new Date(ms + JST_MS); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); }

// ================================================================ 設計84 §31：翌月のあるべきの入力（読むだけ・I-NUM27）
//   ★母集団は customers の在籍の会員（targetInputs と同じ範囲）。行の有無から始めない（行が無い会員を数え落とさない）
//   ★翌月の枠の行（monthly_quota）：付与（base_freq）・覆い方・作った月・世代・引当の数。会員の写しの世代（built_version）と新しさ（FRESH_SQL）
//   ★契約の写し（calc_contract_rows）は会員ごとに割当器と同じ読み方（vhNextOf）＝退会・休会の内訳はここから決める（monthly_quota の coverage を見ない）
//   ★氏名は読まない。返すのは会員ごとの材料（Map）だけで、窓口は数と人数にしてから返す
/**
 * 返り値 { state: 'ok'|'none', curKey, nextKey, contractsOk, quota: Map(cid→{baseFreq, coverage, asOf, bv, used}), sv: Map(cid→{bv, fresh}), contract: Map(cid→vhNextOf の結果) }
 */
export async function nextInputs(env, curKey, nowMs, opts) {
  const tid = opts && opts.trainerId != null ? String(opts.trainerId) : null;
  const nextKey = addMonths(curKey, 1);
  const ex = TARGET_RULES.excludedStatuses;
  const scope = tid != null
    ? { sql: `customer_id IN (SELECT customer_id FROM customers WHERE default_trainer_id = ? AND COALESCE(contract_status, '') NOT IN (${ex.map(() => '?').join(', ')}))`, args: [tid, ...ex] }
    : { sql: `customer_id IN (SELECT customer_id FROM customers WHERE COALESCE(contract_status, '') NOT IN (${ex.map(() => '?').join(', ')}))`, args: [...ex] };
  const out = { state: 'none', curKey, nextKey, contractsOk: false, quota: new Map(), sv: new Map(), contract: new Map() };
  try {
    const [qs, vs, cr, meta, st] = await Promise.all([
      env.DB.prepare(`SELECT customer_id, base_freq, coverage, as_of_month, built_version, used FROM monthly_quota WHERE month_key = ? AND ${scope.sql}`).bind(nextKey, ...scope.args).all(),
      env.DB.prepare(`SELECT customer_id, built_version, CASE WHEN ${FRESH_SQL} THEN 1 ELSE 0 END AS f FROM customer_sync_version WHERE ${scope.sql}`).bind(...scope.args).all(),
      env.DB.prepare(`SELECT customer_id, idx, row_json, start_ms, end_ms FROM calc_contract_rows WHERE ${scope.sql} ORDER BY customer_id, idx`).bind(...scope.args).all(),
      env.DB.prepare("SELECT payload FROM calc_meta WHERE key = 'contract_cols'").first(),
      readCalcInputStatus(env, nowMs),
    ]);
    for (const r of ((qs && qs.results) || [])) out.quota.set(r.customer_id, { baseFreq: r.base_freq == null ? null : Number(r.base_freq), coverage: r.coverage == null ? null : String(r.coverage), asOf: r.as_of_month == null ? null : String(r.as_of_month), bv: r.built_version == null ? null : Number(r.built_version), used: Number(r.used || 0) });
    for (const r of ((vs && vs.results) || [])) out.sv.set(r.customer_id, { bv: r.built_version == null ? null : Number(r.built_version), fresh: Number(r.f) === 1 });
    let cols = null;
    try { cols = meta ? JSON.parse(meta.payload).cols : null; } catch (_) { cols = null; }
    //   列の形が読めない（loadCalcInput の BAD_META と同じ）・写しが古い（I53）＝契約の写しから何も決めない（全員 bad＝確認中に倒れる）
    out.contractsOk = st === 'ok' && !!cols && cols.name != null;
    const by = new Map();
    for (const r of ((cr && cr.results) || [])) { if (!by.has(r.customer_id)) by.set(r.customer_id, []); by.get(r.customer_id).push(r); }
    for (const [cid, list] of by) {
      if (!out.contractsOk) { out.contract.set(cid, { state: 'bad' }); continue; }
      const asm = assembleCalcInput(cid, cols, list, [], null);
      out.contract.set(cid, asm.ok ? vhNextOf(asm.rows, curKey, nextKey) : { state: 'bad' });
    }
    out.state = 'ok';
  } catch (_) { return { ...out, state: 'none' }; }
  return out;
}

// ================================================================ 設計84 §30：トレーナーごとの契約率・継続率の入力（読むだけ）
//   ★bookings（体験の分母）・trial_log（結果）・numbers_member_snap（各月の最初の写し）・customers（今の名簿）・numbers_counts（HPB の件数）
//   ★opts.trainerId を渡すと、予約の表以外は SQL で担当に絞る（予約の表は重複を除くために全担当分を読み、数えた後で本人の分だけを返す）。氏名は読まない
/** 契約率の全期間の始まり（設計84 §30-1d）：trial_log の最初の行の開始（MIN(start_at)・索引 idx_trial_log_start で1件引き）。
 *   表の形が違う・読めない・行が無い → null（rateWindow が from＝to にする＝何も数えない） */
export async function ratesFirstMs(env) {
  try {
    const sc = await trialSchemaOk(env);
    if (!sc.ok) return null;
    const r = await env.DB.prepare('SELECT MIN(start_at) AS m FROM trial_log').first();
    return r && r.m != null ? Number(r.m) : null;
  } catch (_) { return null; }
}

export async function ratesInputs(env, nowMs, win, opts) {
  const tid = opts && opts.trainerId != null ? String(opts.trainerId) : null;
  const out = { bookings: null, trials: null, trialState: 'ok', firsts: [], current: [], hpb: null, cal: null, calError: false, calMonths: [], uncovered: [] };
  const W = tid != null ? ' AND trainer_id = ?' : '';
  const A = tid != null ? [tid] : [];
  try {
    //   ★関門② 再確認（2026-12-24）：予約は担当で絞らずに読む。同じ b1_event_id の行が別の担当・期間の外（時刻を動かした新しい行）にあっても、
    //     最新の1行を選んでから担当ごとに数える（n_mine と n_store が同じ予定について同じ結論になる）。返すのは本人の担当の数だけ（publicRates）
    //   ★2つに分けて UNION（OR だと外側が全表を読む）：期間の中の行 ＋ その b1_event_id を持つ行（索引 idx_bk_b1_event・migration 0059）
    const BC = 'reservation_id, trainer_id, start_at, kind, book_type, status, b1_event_id, updated_at';
    const r = await env.DB.prepare(`SELECT ${BC} FROM bookings WHERE start_at >= ? AND start_at < ?
       UNION
       SELECT ${BC} FROM bookings WHERE b1_event_id IN (SELECT b1_event_id FROM bookings WHERE start_at >= ? AND start_at < ? AND b1_event_id IS NOT NULL AND b1_event_id <> '')`).bind(win.from, win.to, win.from, win.to).all();
    out.bookings = (r && r.results) || [];
  } catch (_) { out.bookings = null; }
  try {
    const sc = await trialSchemaOk(env);
    if (!sc.ok) out.trialState = 'checking';
    else {
      //   ★母集団の正本（設計84 §30-1c）：期間の中の行 UNION 期間の中の予約の表の b1_event_id に当たる行（主キー・期間の外も・取り消し・rekeyed も＝鍵が在るかの判定に使う）。
      //     担当で絞らない（記録の担当と予約の担当が違うことがある）＝期間の行を全部読み、担当の分は関数の中で分ける。返すのは数だけ
      //   設計120：scope＝対象外（体験報酬なし）
      const TC = 'trial_id, trainer_id, start_at, attended, outcome, route, kind, repair, scope';
      const r = await env.DB.prepare(`SELECT ${TC} FROM trial_log WHERE start_at >= ? AND start_at < ?
         UNION
         SELECT ${TC} FROM trial_log WHERE trial_id IN (SELECT b1_event_id FROM bookings WHERE start_at >= ? AND start_at < ? AND b1_event_id IS NOT NULL AND b1_event_id <> '')`).bind(win.from, win.to, win.from, win.to).all();
      out.trials = (r && r.results) || [];
    }
  } catch (_) { out.trialState = 'none'; }
  try {
    const days = (((await env.DB.prepare(`SELECT MIN(day) AS d FROM numbers_member_snap GROUP BY substr(day, 1, 7) ORDER BY d DESC LIMIT 5`).all()) || {}).results || []).map((x) => String(x.d));
    for (const d of days) {
      const r = await env.DB.prepare(`SELECT customer_id, trainer_id, status FROM numbers_member_snap WHERE day = ?${W}`).bind(d, ...A).all();
      out.firsts.push({ month: d.slice(0, 7), day: d, rows: (r && r.results) || [] });
    }
    const cr = await env.DB.prepare(`SELECT customer_id, COALESCE(default_trainer_id, '') AS trainer_id, COALESCE(contract_status, '') AS status FROM customers`).all();
    out.current = (cr && cr.results) || [];
  } catch (_) { out.firsts = []; out.current = []; }
  //   ★締めの明細（設計84 §30-1b・§30-1c）：記録に無い体験を見つけるためだけに読む（母集団には足さない）。billing の締めの明細（numbers_closed_rows・source=close の最新の回）。
  //     billing が題名「種別_担当_顧客」（_parseEventTitle）で種別を決め、予約 GAS が担当名を trainer_id に完全一致で置き換えた行（当たらなければ '?'）。
  //     calendar_events は使えない：題名・種別の列が無い（schema.sql calendar_events）・B1 の行に担当が無い・今日より前の予定を持たない（PushToEdge.js horizonStart＝今日）
  //   ★全期間（設計84 §30-1d）：月の数が多くなる＝月ごとに回を引かず、締めた月の最新の回を1文で引く（締めた月の分だけ明細を読む）
  const months = [];
  if (win.to > win.from) for (let m = monthKeyOfMs(win.from); m <= monthKeyOfMs(win.to - 1); m = addMonths(m, 1)) months.push(m);
  try {
    const rows = [];
    const bts = months.length ? ((((await env.DB.prepare(`SELECT month_key, MAX(batch_id) AS batch_id FROM numbers_closed_batches WHERE source = 'close' AND complete = 1 AND month_key >= ? AND month_key <= ? GROUP BY month_key`).bind(months[0], months[months.length - 1]).all()) || {}).results) || []) : [];
    const btOf = new Map(bts.map((x) => [String(x.month_key), x.batch_id]));
    for (const m of months) {
      if (!btOf.has(m)) { out.uncovered.push(m); continue; }
      out.calMonths.push(m);
      //   ★鍵の無い明細（key_kind が ev でない）も読む＝結べない明細として数える（黙って消さない・関門② 高2）
      const r = await env.DB.prepare(`SELECT key_kind, key, trainer_key, start_at, type FROM numbers_closed_rows WHERE month_key = ? AND batch_id = ? AND row_kind = 'd' AND type IN ('体験', '[RESERVED]体験', 'HPB体験')${tid != null ? ' AND trainer_key = ?' : ''}`).bind(m, btOf.get(m), ...A).all();
      for (const x of ((r && r.results) || [])) rows.push(x);
    }
    //   重複を除く鍵：予約の表の b1_event_id（担当で絞らない＝担当が違っても同じ予定なら二重に数えない）
    const bi = await env.DB.prepare(`SELECT b1_event_id FROM bookings WHERE start_at >= ? AND start_at < ? AND b1_event_id IS NOT NULL AND b1_event_id <> ''`).bind(win.from - 7 * 86400000, win.to + 86400000).all();
    out.cal = { rows, bookingIds: (((bi && bi.results) || [])).map((x) => String(x.b1_event_id)) };
    //   ★設計120：明細の鍵で引く行も scope を読む（読まないと対象外の行が契約率に残る＝関門② 高2）。列は期間の読みと同じ
    const TC_KEYS = 'trial_id, trainer_id, start_at, attended, outcome, route, kind, repair, scope';
    //   明細の鍵で、まだ読んでいない記録の行を主キーで引く（期間の外の記録も「在る」に数える・設計84 §30-1c）。読めなければ明細ごと読めなかった扱い（calError）
    if (out.trials) {
      const have = new Set(out.trials.map((t) => String(t.trial_id)));
      const need = [...new Set(rows.map((x) => String(x.key || '')).filter((k) => k && !have.has(k)))];
      for (let i = 0; i < need.length; i += 50) {
        const part = need.slice(i, i + 50);
        const q = await env.DB.prepare(`SELECT ${TC_KEYS} FROM trial_log WHERE trial_id IN (${part.map(() => '?').join(', ')})`).bind(...part).all();
        for (const x of ((q && q.results) || [])) out.trials.push(x);
      }
    }
  } catch (_) {
    //   ★読めなかった（関門③ 条件2・2026-12-24）：「まだ締めた月が無い」と同じにしない＝calError で分ける（画面は「確認中」）。
    //     明細を1件も率に足していないので、窓の月は全部「締めていない月」として HPB を件数で別に出す（途中まで読んだ月を締めた月に数えない）
    out.cal = null; out.calError = true; out.calMonths = []; out.uncovered = months.slice();
  }
  try {
    const meta = await env.DB.prepare('SELECT batch_id, computed_at FROM numbers_counts_meta WHERE id = 1').first();
    if (meta && nowMs - Number(meta.computed_at) <= 3 * 3600000) {
      //   締めていない月（明細の無い月）の HPB の体験だけを件数で（分母に入れない・締めた月は上の明細で数える）
      //   ★全期間（設計84 §30-1d）：締めていない月は多くなりうる＝IN の列にせず「期間の月の範囲で、締めた月でない」で引く（締めた月は少ない）
      const um = out.uncovered;
      const cm = out.calMonths.length ? out.calMonths : ['-'];
      const r = um.length ? await env.DB.prepare(`SELECT trainer_key, SUM(done + upcoming) AS n FROM numbers_counts WHERE batch_id = ? AND type = 'HPB体験' AND month_key >= ? AND month_key <= ? AND month_key NOT IN (${cm.map(() => '?').join(', ')})${tid != null ? ' AND trainer_key = ?' : ''} GROUP BY trainer_key`).bind(meta.batch_id, months[0], months[months.length - 1], ...cm, ...A).all() : { results: [] };
      out.hpb = Object.fromEntries((((r && r.results) || [])).map((x) => [String(x.trainer_key), Number(x.n)]));
    }
  } catch (_) { out.hpb = null; }
  return out;
}
