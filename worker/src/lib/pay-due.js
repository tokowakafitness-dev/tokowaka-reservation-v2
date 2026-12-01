// 設計75 段A：払われるはずの行と、その状態の決め方（純粋な関数だけ・D1 を読まない）
//
//   ★払われるはずの額は保存しない。契約の写しの行（calc_contract_rows の row_json）から毎回出す（I-PAY3）
//   ★判定できないときは「未払い（unpaid）」と言わず「確認が要る（check）」に倒す（I-PAY1・I-PAY2）
//   ★unpaid は状態の決め方の表（設計75 §4-4）の最後の段にしか無い
//   ★氏名・自由文をここで扱わない（customer_id と数と固定の語だけ）

// ---------------------------------------------------------------- 支払い方の許可の一覧（P1 で COO が決める）
//   ★P1（2026-12-01 作業依頼で実際の値を数えた）とオーナーの決定。完全一致の語だけ（設計75 §4-3b）
//     「支払い済み」「初回支払い済」・空欄は入れない＝確認が要る（オーナーが確かめて一括を付ける）
//     「口座振替」「振込」は今0件。オーナーが空欄を埋めるときに使う値として先に入れる
export const PAY_METHOD_AUTO = Object.freeze(['クレジット継続', '口座振替']);   // 自動の継続決済＝毎月17日
export const PAY_METHOD_MANUAL = Object.freeze(['クレジット単発', 'クレジット単発（次回）', 'ペイペイ', '現金', '振込']);   // 振込・その他＝毎月25日
export const DUE_DAY = Object.freeze({ auto: 17, manual: 25 });
//   ★先払い（決定0226）：M月分の月額の締めは前の月（M-1）の DUE_DAY。自動は17日に失敗すると27日に再び引き落とす
//     ＝18日 0:00〜27日 23:59 は「再引き落とし待ち」（retry_wait・オーナーだけ）・28日 0:00 から unpaid。
//     その他（都度）は26日 0:00〜末日 23:59 が「確認待ち」（owner_check・オーナーだけ・決定0228）・翌月1日 0:00 から unpaid
export const RETRY_DAY = 27;
//   検査だけが差し替える（本番のコードからは呼ばない・wrangler の値では変えられない）
let ALLOW = { auto: PAY_METHOD_AUTO, manual: PAY_METHOD_MANUAL };
export function _setPayAllowForTest(a) { ALLOW = a ? { auto: a.auto || [], manual: a.manual || [] } : { auto: PAY_METHOD_AUTO, manual: PAY_METHOD_MANUAL }; }

// 3つの写しが同じ回で揃っている上限（既存の門 remain-read-on.js の CALC_INPUT_MAX_AGE_MS と同じ考え方）
export const PAY_GATE_MAX_AGE_MS = 45 * 60 * 1000;
export const PAY_GATE_FUTURE_MS = 5 * 60 * 1000;
export const PAY_GATE_KEYS = Object.freeze(['calcContracts', 'calcMeta', 'paySnapshot']);

// 月全体を check にする理由（§4-2）・行の材料の理由（§4-4 順2）・済の方が勝つ理由（順4）
export const MONTH_REASONS = Object.freeze(['stale', 'split', 'no_meta', 'coverage_unknown', 'schema']);
export const ROW_REASONS = Object.freeze(['amount_unreadable', 'no_period', 'method_unknown', 'kind_unknown',
  'pair_unknown', 'monthly_mid_start', 'overlap', 'duplicate_row', 'snapshot_mismatch']);
export const SOFT_REASONS = Object.freeze(['changed_after_mark', 'merge_pending', 'merged_unknown', 'reverted', 'withdrawn']);

const DAY = 86400000;
const JST = 9 * 3600000;

// ---------------------------------------------------------------- 月と日（日本時間）
export function monthKeyJst(ms) {
  const d = new Date(ms + JST);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}
export function isMonthKey(s) {
  return typeof s === 'string' && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(s);
}
/** その月の1日 0:00（JST）の ms */
export function monthStartMs(mk) {
  const [y, m] = mk.split('-').map(Number);
  return Date.UTC(y, m - 1, 1) - JST;
}
export function addMonths(mk, n) {
  const [y, m] = mk.split('-').map(Number);
  const t = (y * 12 + (m - 1)) + n;
  return Math.floor(t / 12) + '-' + String((t % 12) + 1).padStart(2, '0');
}
function dayOfMonthJst(ms) { return new Date(ms + JST).getUTCDate(); }
/** その月の d 日の翌日 0:00（JST）＝この時刻から unpaid */
export function overdueFromMs(mk, d) {
  const [y, m] = mk.split('-').map(Number);
  return Date.UTC(y, m - 1, d + 1) - JST;
}

// ---------------------------------------------------------------- 値の読み方（設計75 §4-1 型の表）
/** 0 以上の安全な整数だけを受ける。それ以外は null（amount_unreadable） */
export function parseAmount(v) {
  if (typeof v === 'number') return (Number.isSafeInteger(v) && v >= 0) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/[,¥円]/g, '');
  if (!/^[0-9]+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}
function str(v) { return v == null ? '' : String(v); }
//   前後の空白を落とし全角・半角をそろえる（NFKC）。★途中の空白は残す＝別の値（設計75 §4-3b・推測で畳まない）
function normMethod(v) { return str(v).normalize('NFKC').trim(); }

/** 支払い方の分類：'auto'／'manual'／null（判定できない）。完全一致だけ（部分一致・推測をしない） */
export function methodClass(raw, allow) {
  const a = allow || ALLOW;
  const v = normMethod(raw);
  if (!v) return null;
  const inA = a.auto.map(normMethod).includes(v);
  const inM = a.manual.map(normMethod).includes(v);
  if (inA === inM) return null;   // どちらにも無い・両方にある＝判定できない
  return inA ? 'auto' : 'manual';
}

// ---------------------------------------------------------------- 見出しから列を探す（cols に無いもの）
function findCols(headers, test) {
  const out = [];
  (headers || []).forEach((h, i) => { if (test(String(h))) out.push(i); });
  return out;
}
export function payColumns(meta) {
  const headers = (meta && meta.headers) || [];
  return {
    join: findCols(headers, (h) => h.indexOf('入会金') >= 0),
    method: findCols(headers, (h) => h.indexOf('支払') >= 0),
    //   月額の単価＝「単価」を含み「1名来店」「チケット」を含まない列（ちょうど1つのときだけ）
    monthlyPrice: findCols(headers, (h) => h.indexOf('単価') >= 0 && h.indexOf('1名来店') < 0 && h.indexOf('チケット') < 0),
  };
}

// ---------------------------------------------------------------- 指紋（行の位置と customer_id を入れない）
export async function fingerprint(parts) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/**
 * 1人の会員の、ある月の払われるはずの行を作る。
 *   rows     [{ row_key, row: 配列, start_ms, end_ms }]（スナップショットにある行だけを渡す）
 *   meta     { cols, headers }
 *   mk       'YYYY-MM'
 *   allow    支払い方の許可の一覧（省略で定数）
 *   opts     { withdrawn: 名簿の contract_status が「退会」 }
 * 返り値 { lines: [...], monthReasons: [...] }
 *   line = { kind: 'monthly'|'ticket'|'join'|'unknown', fp, lineKey, amount: 整数|null, base: 'due'|'none'|'check',
 *            reasons: [...], method: 'auto'|'manual'|null, methodRaw, anchor: 'YYYY-MM'（締めの月） }
 */
export async function payLinesFor(rows, meta, mk, allow, opts) {
  const withdrawn = !!(opts && opts.withdrawn);
  const monthReasons = [];
  const cols = meta && meta.cols;
  if (!cols || cols.name == null) return { lines: [], monthReasons: ['no_meta'] };
  const pc = payColumns(meta);
  if (pc.join.length !== 1) monthReasons.push('schema');
  const ms0 = monthStartMs(mk), ms1 = monthStartMs(addMonths(mk, 1));
  const pick = (r, k) => (cols[k] != null && cols[k] >= 0 ? r[cols[k]] : null);
  const lines = [];
  //   ★終わりの無い行（終了日が空＝続いている契約・設計75 改訂19）。残数の計算（Allocate.js：月額は serviceTo 無しを正当とし、
  //     同じ月にかかる行のうち開始が最も新しい行が勝つ＝_lbMonthlyCoverage）と同じ読み方にそろえる：
  //     この月の1日 0:00 を覆う行のうち、開始が後の月額系の行（チケットでない・開始日が読める）があれば、この月は出さない。
  //     ★月ごとに決める（後の行が終わった月は、終わりの無い行へ戻る＝Allocate と同じ・Codex 関門②）
  //     後の行が月の途中から始まる月・開始が同じ行・終了日が書いてある行どうしは今までどおり両方出す＝overlap（推測しない）
  const numOrNull = (v) => (v == null ? null : Number(v));
  const isTicketRow = (x) => {
    const r = Array.isArray(x.row) ? x.row : [];
    return str(pick(r, 'method')).indexOf('チケット') >= 0 || str(pick(r, 'type')).indexOf('チケット') >= 0;
  };
  //   この月の1日 0:00 を覆っている月額系の行の開始日と、それが「単価が読めて0より大きい普通の月額」か
  //     ★普通の月額でない後の行（HPB・レンタル・ペア・0円・単価が読めない）では古い行を隠さず check にする（関門② 3周目）
  const coverStarts = rows.filter((x) => !isTicketRow(x)).map((x) => {
    const s = numOrNull(x.start_ms), e = numOrNull(x.end_ms);
    if (s == null || !Number.isFinite(s) || s > ms0) return null;
    if (e != null && !(Number.isFinite(e) && e + DAY - 1 >= ms0)) return null;
    const r = Array.isArray(x.row) ? x.row : [];
    const ty = str(pick(r, 'type')), co = str(pick(r, 'course'));
    const pr = pc.monthlyPrice.length === 1 ? parseAmount(r[pc.monthlyPrice[0]]) : null;
    const plain = ty.indexOf('HPB') < 0 && ty.indexOf('レンタル') < 0 && co.indexOf('ペア') < 0 && pr != null && pr > 0;
    return { x, s, plain };
  }).filter((v) => v != null);
  //   ★期間が読めない行（開始日が無い・終了日が読めない・終了日が開始日より前）が1つでもあれば、その会員の払う行は全部 check。
  //     どの行がこの月を覆うか・同じ購入の壊れた行か言えない（Allocate は終了日 < 開始日を INVALID_ENTITLEMENT で止める・関門② 2〜3周目）
  const badPeriod = rows.some((x) => {
    const s = numOrNull(x.start_ms), e = numOrNull(x.end_ms);
    return s == null || !Number.isFinite(s) || (e != null && (!Number.isFinite(e) || e < s));
  });
  for (const x of rows) {
    const r = Array.isArray(x.row) ? x.row : [];
    const type = str(pick(r, 'type')), course = str(pick(r, 'course')), method = str(pick(r, 'method'));
    const isT = method.indexOf('チケット') >= 0 || type.indexOf('チケット') >= 0;   // 残数の計算と同じ分類（allocate.js）
    const start = (x.start_ms == null) ? null : Number(x.start_ms);
    const end = (x.end_ms == null) ? null : Number(x.end_ms);
    const methodRaw = pc.method.length === 1 ? str(r[pc.method[0]]) : '';
    const mcls = pc.method.length === 1 ? methodClass(methodRaw, allow) : null;
    const fpParts = [start, end, type.trim(), course.trim(), method.trim(),
      str(pick(r, 'ticketPrice')).trim(), pc.monthlyPrice.length === 1 ? str(r[pc.monthlyPrice[0]]).trim() : '',
      str(pick(r, 'ticket')).trim(), str(pick(r, 'freq')).trim(), pc.join.length === 1 ? str(r[pc.join[0]]).trim() : '',
      cols.packId >= 0 ? str(r[cols.packId]).trim() : ''];
    const fp = await fingerprint(fpParts);
    let laterOdd = false;   // この月を覆う後の行が普通の月額でない（隠さず check）
    let reverted = false;   // 後の行が終わって、この終わりの無い行へ戻った月
    //   soft：付けた記録（済・免除）があればそちらが勝ち、無ければ check（decideStates 順4）。未払いとは言わない
    const mkLine = (kind, amount, base, reasons, anchor) => {
      const l = { kind, fp, lineKey: mk + '|' + kind + '|' + fp, amount, base, reasons: reasons.slice(), method: mcls, methodRaw, anchor: anchor || mk, soft: [] };
      if (laterOdd && kind === 'monthly' && base !== 'none') addReason(l, 'overlap');
      if (base !== 'none') {
        //   ★戻った月：残数の計算と同じ向き（古い行へ戻る）でも、支払いでは「戻ってよいか」を言えない＝確認が要る（確認係の指摘）
        if (reverted && kind === 'monthly') l.soft.push('reverted');
        //   ★退会の会員の終わりの無い行：いつ終わったか（最後の月）が分からない＝確認が要る。終了日が書いてある行は最後の月まで通常どおり
        if (withdrawn && end == null) l.soft.push('withdrawn');
      }
      return l;
    };
    const common = [];
    if (!mcls) common.push('method_unknown');

    if (start == null || !Number.isFinite(start) || (end != null && (!Number.isFinite(end) || end < start))) {
      //   開始日が分からない（または終了日が読めない値）＝どの月にかかるか言えない → この月に確認の行を1つ
      lines.push(mkLine('unknown', null, 'check', ['no_period']));
      continue;
    }
    let endInclusive;
    if (end != null) endInclusive = end + DAY - 1;   // 終了日は日本時間の終わりまで有効
    else {
      const later = isT ? [] : coverStarts.filter((v) => v.x !== x && v.s > start);
      //   開始が同じで普通の月額でない行（HPB・0円 等）も隠さず check（none の行は overlap の数に入らないため・関門② 4周目）
      const sameOdd = isT ? [] : coverStarts.filter((v) => v.x !== x && v.s === start && !v.plain);
      if (later.some((v) => v.plain)) endInclusive = -Infinity;   // この月は後の普通の月額が覆う
      else {
        endInclusive = Infinity; laterOdd = later.length > 0 || sameOdd.length > 0;   // 終わりの無い契約
        //   この月より前に始まって、この月の1日より前に終わった後の行がある＝その行から古い行へ戻った月
        reverted = !isT && rows.some((y) => {
          if (y === x || isTicketRow(y)) return false;
          const ys = numOrNull(y.start_ms), ye = numOrNull(y.end_ms);
          return ys != null && Number.isFinite(ys) && ys > start && ys < ms0 && ye != null && Number.isFinite(ye) && ye + DAY - 1 < ms0;
        });
      }
    }
    const overlaps = start < ms1 && endInclusive >= ms0;
    const startMk = monthKeyJst(start);
    // 締めの月：開始日がその月の締めの日より後なら翌月（チケット・入会金）
    const oneTimeAnchor = () => {
      if (!mcls) return startMk;
      return dayOfMonthJst(start) > DUE_DAY[mcls] ? addMonths(startMk, 1) : startMk;
    };

    // 入会金（開始日の月に1行）
    if (pc.join.length === 1 && startMk === mk) {
      const jv = r[pc.join[0]];
      if (!(jv == null || str(jv).trim() === '' || jv === 0)) {
        const ja = parseAmount(jv);
        if (ja == null) lines.push(mkLine('join', null, 'check', ['amount_unreadable']));
        else if (ja > 0) lines.push(mkLine('join', ja, common.length ? 'check' : 'due', common, oneTimeAnchor()));
      }
    }

    // R1 HPB
    if (type.indexOf('HPB') >= 0) {
      if ((isT && startMk === mk) || (!isT && overlaps)) lines.push(mkLine(isT ? 'ticket' : 'monthly', 0, 'none', []));
      continue;
    }
    // R2 レンタル・R3 ペア
    if (type.indexOf('レンタル') >= 0 || course.indexOf('ペア') >= 0) {
      if ((isT && startMk === mk) || (!isT && overlaps)) {
        lines.push(mkLine(isT ? 'ticket' : 'monthly', null, 'check', [type.indexOf('レンタル') >= 0 ? 'kind_unknown' : 'pair_unknown']));
      }
      continue;
    }
    // R4 チケット（開始日の月だけ・単価×枚数）
    if (isT) {
      if (startMk !== mk) continue;
      const p = parseAmount(pick(r, 'ticketPrice')), q = parseAmount(pick(r, 'ticket'));
      //   ★期限（終了日）の無いチケットは残数の計算が TICKET_NO_EXPIRY で載せない＝支払いも確認が要る（額は読めれば見せる）
      if (end == null) { const a0 = (p != null && q != null && Number.isSafeInteger(p * q)) ? p * q : null; lines.push(mkLine('ticket', a0, 'check', ['no_period'])); continue; }
      if (p == null || q == null) { lines.push(mkLine('ticket', null, 'check', ['amount_unreadable'])); continue; }
      const a = p * q;
      if (!Number.isSafeInteger(a)) { lines.push(mkLine('ticket', null, 'check', ['amount_unreadable'])); continue; }
      if (a === 0) { lines.push(mkLine('ticket', 0, 'none', [])); continue; }
      lines.push(mkLine('ticket', a, common.length ? 'check' : 'due', common, oneTimeAnchor()));
      continue;
    }
    // R5・R6 月額
    if (!overlaps) continue;
    if (dayOfMonthJst(start) !== 1) { lines.push(mkLine('monthly', null, 'check', ['monthly_mid_start'])); continue; }
    if (pc.monthlyPrice.length !== 1) { lines.push(mkLine('monthly', null, 'check', ['amount_unreadable'])); continue; }
    const a = parseAmount(r[pc.monthlyPrice[0]]);
    if (a == null) { lines.push(mkLine('monthly', null, 'check', ['amount_unreadable'])); continue; }
    if (a === 0) { lines.push(mkLine('monthly', 0, 'none', [])); continue; }
    lines.push(mkLine('monthly', a, common.length ? 'check' : 'due', common, addMonths(mk, -1)));   // ★先払い：締めは前の月
  }
  if (badPeriod) for (const l of lines) if (l.base !== 'none') addReason(l, 'no_period');
  // 同じ指紋が2つ以上（同じ会員・同じ鍵）→ 全部 check
  const byKey = {};
  for (const l of lines) byKey[l.lineKey] = (byKey[l.lineKey] || 0) + 1;
  for (const l of lines) if (byKey[l.lineKey] > 1) addReason(l, 'duplicate_row');
  // 同じ月に月額（対象外でない）が2つ以上 → 両方 check
  const monthly = lines.filter((l) => l.kind === 'monthly' && l.base !== 'none');
  if (monthly.length > 1) for (const l of monthly) addReason(l, 'overlap');
  return { lines, monthReasons };
}
function addReason(l, r) { if (!l.reasons.includes(r)) l.reasons.push(r); l.base = 'check'; }

// ---------------------------------------------------------------- 月全体の門（§4-2）
/** syncs: { calcContracts, calcMeta, paySnapshot }（sync_state.synced_at＝GAS の batchId）→ { ok, reason, batchId } */
export function payGate(syncs, nowMs) {
  let at = null;
  for (const k of PAY_GATE_KEYS) {
    const v = syncs ? syncs[k] : null;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return { ok: false, reason: 'stale' };
    if (at == null) at = v;
    else if (v !== at) return { ok: false, reason: 'split' };
  }
  if (at > nowMs + PAY_GATE_FUTURE_MS) return { ok: false, reason: 'stale' };
  if (nowMs - at >= PAY_GATE_MAX_AGE_MS) return { ok: false, reason: 'stale' };
  return { ok: true, batchId: at };
}

// ---------------------------------------------------------------- 付けた記録の還元（§3-1 規則1〜6）
const ROOT = ['paid', 'waive', 'confirm_card'];
/**
 * marks：その月の pay_marks の行（全会員）。返り値は判定に使う道具。
 *   valid(m)：生きていて、resolve・carry なら元まで有効（系列の根までたどる・循環は有効でない）
 *   rootOf(m)：系列の根の記録
 */
export function reduceMarks(marks) {
  const byId = new Map(marks.map((m) => [m.id, m]));
  const undone = new Set(marks.filter((m) => m.action === 'undo').map((m) => m.target_mark_id));
  const memo = new Map();
  function valid(m, seen) {
    if (!m || m.action === 'undo' || m.action === 'dismiss') return false;
    if (memo.has(m.id)) return memo.get(m.id);
    if (undone.has(m.id)) { memo.set(m.id, false); return false; }
    let v;
    if (ROOT.includes(m.action)) v = true;
    else if (m.action === 'resolve' || m.action === 'carry') {
      const s = seen || new Set();
      if (s.has(m.id)) v = false;
      else { s.add(m.id); const t = byId.get(m.target_mark_id); v = !!t && Number(t.at) <= Number(m.at) && valid(t, s); }
    } else v = false;
    memo.set(m.id, v);
    return v;
  }
  function rootOf(m) {
    let x = m, n = 0;
    while (x && (x.action === 'resolve' || x.action === 'carry') && n < 50) { x = byId.get(x.target_mark_id); n++; }
    return x || null;
  }
  // その記録が効かせる (会員, 行の鍵, 額)
  function claimOf(m) {
    if (ROOT.includes(m.action)) return { cid: m.customer_id, lineKey: m.line_key, amount: m.amount };
    if (m.action === 'resolve') return { cid: m.customer_id, lineKey: m.target_line_key, amount: m.amount };
    if (m.action === 'carry') {
      const r = rootOf(m);
      if (!r) return null;
      const rc = claimOf(r);
      if (!rc) return null;
      //   carry の元が resolve のときは、その resolve の付け替え先の行と額
      const src = byId.get(m.target_mark_id);
      const sc = src ? claimOf(src) : rc;
      return { cid: m.target_customer_id, lineKey: sc.lineKey, amount: sc.amount };
    }
    return null;
  }
  const dismissed = new Set(marks.filter((m) => m.action === 'dismiss' && !undone.has(m.id)).map((m) => m.target_mark_id));
  return { byId, valid: (m) => valid(m), rootOf, claimOf, dismissed, all: marks };
}

/**
 * ある月の全会員の行に状態を付ける（§4-4 の決め方の表）。
 *   input = {
 *     mk, nowMs,
 *     perCustomer: { [cid]: { lines, rowReasons? } },  payLinesFor の結果（スナップショットに合わない会員は rowReasons=['snapshot_mismatch']）
 *     monthReasons: [...],                               門・列の地図・スナップショット
 *     marks: [...],                                       その月の pay_marks
 *     holds: [{ from_id, to_id, state }],                 会員の統合の保留
 *     merged: Set(customer_id)                            名簿の contract_status が「統合済み」
 *   }
 * 返り値 { rows: { [cid]: [line+state] }, orphans: [{ cid（出す側）, mark }], counts }
 */
export function decideStates(input) {
  const { mk, nowMs, perCustomer, monthReasons, marks, holds, merged } = input;
  const R = reduceMarks(marks || []);
  const pending = new Set();
  for (const h of (holds || [])) if (h.state === 'pending') { pending.add(h.from_id); pending.add(h.to_id); }

  // 今ある行の索引（会員|行の鍵 → 行）
  const lineAt = new Map();
  for (const [cid, pc] of Object.entries(perCustomer)) for (const l of pc.lines) lineAt.set(cid + '|' + l.lineKey, l);
  const amountKnown = (l) => l && l.amount != null;

  // 規則3：行に効く有効な記録（時刻の最も新しい1つ）
  const effective = new Map();   // 'cid|lineKey' → mark
  const effectiveIds = new Set();
  for (const m of R.all) {
    if (!['paid', 'waive', 'confirm_card', 'resolve', 'carry'].includes(m.action)) continue;
    if (!R.valid(m)) continue;
    const c = R.claimOf(m);
    if (!c || !c.lineKey) continue;
    const l = lineAt.get(c.cid + '|' + c.lineKey);
    if (!amountKnown(l) || Number(c.amount) !== Number(l.amount)) continue;   // 額が違えば効かない（§4-3）
    const k = c.cid + '|' + c.lineKey;
    const cur = effective.get(k);
    if (!cur || Number(m.at) > Number(cur.at) || (Number(m.at) === Number(cur.at) && m.id > cur.id)) effective.set(k, m);
  }
  for (const m of effective.values()) effectiveIds.add(m.id);
  // 系列の根が効いている記録（carry・resolve を通して効いているものも含む）
  const effRoots = new Set();
  for (const m of effective.values()) { effRoots.add(m.id); const r = R.rootOf(m); if (r) effRoots.add(r.id); let x = m; let n = 0; while (x && (x.action === 'resolve' || x.action === 'carry') && n < 50) { x = R.byId.get(x.target_mark_id); if (x) effRoots.add(x.id); n++; } }

  // 規則4：孤児（有効な paid／waive／confirm_card／resolve で効いていない・解かれていない）
  const orphans = [];
  for (const m of R.all) {
    if (!['paid', 'waive', 'confirm_card', 'resolve'].includes(m.action)) continue;
    if (!R.valid(m)) continue;
    if (effectiveIds.has(m.id)) continue;
    //   ★今の行に同じ鍵・同じ額で残っている記録は孤児でない（同じ行に後から別の記録が付いただけ）
    const cm = R.claimOf(m);
    if (cm && cm.lineKey) { const lm = lineAt.get(cm.cid + '|' + cm.lineKey); if (amountKnown(lm) && Number(cm.amount) === Number(lm.amount)) continue; }
    //   有効な resolve に指されている・生きている dismiss に指されている
    const resolvedBy = R.all.some((x) => x.action === 'resolve' && x.target_mark_id === m.id && R.valid(x));
    if (resolvedBy || R.dismissed.has(m.id)) continue;
    //   有効な carry に指されていて、その carry が効いている → 孤児でない
    const carries = R.all.filter((x) => x.action === 'carry' && x.target_mark_id === m.id && R.valid(x));
    if (carries.some((x) => effectiveIds.has(x.id))) continue;
    //   carry されたが効いていない → 引き継ぎ先の側に出す
    const showCid = carries.length ? carries[carries.length - 1].target_customer_id : m.customer_id;
    if (effRoots.has(m.id)) continue;   // 派生の記録を通して効いている
    orphans.push({ cid: showCid, mark: m, kind: kindOfKey(R.claimOf(m) && R.claimOf(m).lineKey) });
  }
  //   ★同じ（会員, 行の鍵）の孤児は最新の1つだけ（後の記録に負けた古い記録は孤児でない＝統合で運ばない）
  const latest = new Map();
  for (const o of orphans) {
    const c = R.claimOf(o.mark), k = (c ? c.cid : o.mark.customer_id) + '|' + (c ? c.lineKey : '');
    const cur = latest.get(k);
    if (!cur || Number(o.mark.at) > Number(cur.mark.at) || (Number(o.mark.at) === Number(cur.mark.at) && o.mark.id > cur.mark.id)) latest.set(k, o);
  }
  orphans.splice(0, orphans.length, ...latest.values());
  const orphanKinds = new Set(orphans.map((o) => o.cid + '|' + o.kind));

  // 統合の安全網：統合済みの会員の解けていない記録（＝孤児）と同じ行の鍵を持つ、ほかの会員の行
  const netKeys = new Set();
  for (const o of orphans) {
    if (!merged || !merged.has(o.mark.customer_id)) continue;
    const c = R.claimOf(o.mark);
    if (c && c.lineKey) netKeys.add(c.lineKey);
  }

  const out = {};
  const counts = { lines: 0, paid: 0, waived: 0, check: 0, candidate: 0, none: 0, open: 0, retry_wait: 0, owner_check: 0, unpaid: 0, safetyNet: 0, methodUnknown: 0 };
  for (const [cid, pc] of Object.entries(perCustomer)) {
    out[cid] = pc.lines.map((l0) => {
      const l = { ...l0, reasons: l0.reasons.slice() };
      const k = cid + '|' + l.lineKey;
      let state, by = null;
      const rowR = (pc.rowReasons || []);
      if ((monthReasons || []).length) { state = 'check'; l.reasons = l.reasons.concat(monthReasons); }                    // 順1
      else if (rowR.length || l.base === 'check') { state = 'check'; l.reasons = l.reasons.concat(rowR); }                  // 順2
      else if (effective.has(k)) { const m = effective.get(k); state = m.action === 'waive' ? 'waived' : 'paid'; by = m; } // 順3
      else {
        const soft = [];
        if (orphanKinds.has(cid + '|' + l.kind)) soft.push('changed_after_mark');
        if (pending.has(cid)) soft.push('merge_pending');
        for (const r of (l.soft || [])) if (!soft.includes(r)) soft.push(r);   // 戻った月・退会（payLinesFor）
        if (netKeys.has(l.lineKey) && !(merged && merged.has(cid))) soft.push('merged_unknown');
        if (soft.length) { state = 'check'; l.reasons = l.reasons.concat(soft); if (soft.includes('merged_unknown')) counts.safetyNet++; } // 順4
        else if (l.base === 'none') state = 'none';                                                                       // 順6
        else {
          const anchor = l.anchor || mk;
          const due = overdueFromMs(anchor, DUE_DAY[l.method]);
          if (nowMs < due) state = 'open';                                                                                // 順7
          else if (l.method === 'auto' && nowMs < overdueFromMs(anchor, RETRY_DAY)) state = 'retry_wait';                  // 順7：再引き落とし待ち
          else if (l.method === 'manual' && nowMs < monthStartMs(addMonths(anchor, 1))) state = 'owner_check';             // 順7：確認待ち（都度）
          else state = 'unpaid';
        }
      }
      if (l.reasons.includes('method_unknown')) counts.methodUnknown++;
      counts.lines++; counts[state]++;
      return { ...l, state, markId: by ? by.id : null, markMethod: by ? (by.method || null) : null, markRole: by ? by.by_role : null };
    });
  }
  return { rows: out, orphans, counts, effective: [...effective.values()] };
}
function kindOfKey(lineKey) { const p = String(lineKey || '').split('|'); return p[1] || ''; }
