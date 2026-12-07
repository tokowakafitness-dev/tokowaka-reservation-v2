// 設計84 §3-2・設計85 §2-2：契約行の選び方・単価・報酬の決まり（報酬 reward.js と売上 sales.js が同じものを呼ぶ）
//
//   billing（会社 repo の billing.gs）の決まりを移したもの。行番号は 2026-12-05 時点：
//     findMaster 2123・_billTypeMatch 2114・_billUnitPriceFor 1946・_billTicketPrice 1953・_billRewardSpec 2026・
//     _billRewardAmount 2048・_billFindHeader 1923・formatStartDateFromCell 2175・formatEndDateFromCell 2185・_trialFeeFor 37
//   ★わざと変えたところ：顧客は customer_id で引く（billing は氏名の部分一致）。違いは答え合わせで「照合の違い」として数える
//   ★純粋関数（D1・時計・環境を読まない・I-NUM5）。金額の定数は店の規則（公開してよい）。実績の金額・氏名は置かない

export const RENTAL_FEE = 2000;          // billing RENTAL_FEE
export const TRIAL_FEE = 1000;           // 〜2026-07
export const TRIAL_FEE_2026_08 = 1500;   // 2026-08 から
export const HPB_TRIAL_PRICE = 3300;     // HPB 体験の店舗売上（総額）
export const TRANSFER_STORE_PRICE = 5500, TRANSFER_STORE_REWARD = 1000, TRANSFER_RENTAL_PRICE = 2000;

/** 体験の報酬（対象の月で決まる・過去の月を計算し直しても遡って増やさない） */
export function trialFeeFor(monthKey) {
  const [y, m] = String(monthKey).split('-').map(Number);
  return (y * 100 + m) >= 202608 ? TRIAL_FEE_2026_08 : TRIAL_FEE;
}

/** 見出しの位置（billing _billFindHeader と同じ：空白を除いた完全一致 → 接頭辞一致。複数一致は -2） */
export function findHeader(headers, candidates) {
  const norm = (headers || []).map((h) => String(h == null ? '' : h).replace(/[\s　]/g, ''));
  for (const c of candidates) {
    const hit = []; norm.forEach((h, i) => { if (h === c) hit.push(i); });
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) return -2;
  }
  for (const c of candidates) {
    const hit = []; norm.forEach((h, i) => { if (h.indexOf(c) === 0) hit.push(i); });
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) return -2;
  }
  return -1;
}

/**
 * 契約の写し（calc_meta の headers＝「フォームの回答 1」の見出し）から、billing の顧客マスタと同じ意味の列を探す。
 *   返り値 { ok, cols, bad: [欄の名前] }。種別・単価・開始日が無い／どれかが2つ以上ある → ok:false（計算しない）
 */
export function masterCols(headers) {
  const cols = {
    type: findHeader(headers, ['種別']),
    reward: findHeader(headers, ['報酬割合(%)', '報酬割合', '報酬']),
    course: findHeader(headers, ['コース']),
    admission: findHeader(headers, ['入会金']),
    unitPrice: findHeader(headers, ['単価']),
    ticketPrice: findHeader(headers, ['チケット単価', 'チケット料金']),
    start: findHeader(headers, ['開始日']),
    end: findHeader(headers, ['契約終了日']),
  };
  const bad = Object.keys(cols).filter((k) => cols[k] === -2 || (['type', 'unitPrice', 'start'].includes(k) && cols[k] < 0));
  return { ok: bad.length === 0, cols, bad };
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const JST = 9 * 3600000;
const pad = (n) => String(n).padStart(2, '0');
function jstYmd(ms) { const d = new Date(ms + JST); return d.getUTCFullYear() + '/' + pad(d.getUTCMonth() + 1) + '/' + pad(d.getUTCDate()); }

/** 日付のセル → 'yyyy/MM/dd'（開始日は月だけなら1日・終了日は月だけなら末日）。billing formatStart/EndDateFromCell と同じ */
export function cellDate(v, isEnd) {
  if (v === '' || v == null || v === 0 || v === false) return '';
  const s = String(v).trim();
  if (ISO_RE.test(s)) { const ms = Date.parse(s); return Number.isFinite(ms) ? jstYmd(ms) : ''; }   // シートの日付は JSON で ISO（UTC）になる
  if (/^\d{4}[-/]\d{2}[-/]\d{2}/.test(s)) return s.substring(0, 10).replace(/-/g, '/');
  const m = s.match(/^(\d{4})[-/](\d{2})/);
  if (m) {
    if (!isEnd) return m[1] + '/' + m[2] + '/01';
    const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
    return m[1] + '/' + m[2] + '/' + pad(last);
  }
  return '';
}

/** 数のセル（billing safeNum と同じ：空は0・日付の書式の数はシリアル値へ戻す・読めなければ0） */
export function cellNum(v) {
  if (v === '' || v == null) return 0;
  if (typeof v === 'string' && ISO_RE.test(v.trim())) {
    const ms = Date.parse(v.trim());
    return Number.isFinite(ms) ? Math.round((ms + JST) / 86400000 - Date.UTC(1899, 11, 30) / 86400000) : 0;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
/** チケット単価（billing _billTicketPrice：日付は採らず0・負は0） */
export function cellTicketPrice(v) {
  if (v === '' || v == null) return 0;
  if (typeof v === 'string' && ISO_RE.test(v.trim())) return 0;
  const n = Number(v);
  return (!Number.isFinite(n) || n < 0) ? 0 : n;
}

/**
 * 契約の写しの行 → billing の顧客マスタの行と同じ形。
 *   rows：[{ customer_id, idx, row: 配列 }]（calc_contract_rows）／cols：masterCols の cols
 *   返り値 Map(customer_id → [行…]（シートの並び＝idx の小さい順）)
 */
export function masterByCustomer(rows, cols) {
  const by = new Map();
  const at = (r, c) => (c >= 0 ? r[c] : '');
  const list = [...(rows || [])].sort((a, b) => Number(a.idx) - Number(b.idx));
  for (const x of list) {
    const r = Array.isArray(x.row) ? x.row : [];
    const m = {
      idx: Number(x.idx),
      contentType: String(at(r, cols.type) == null ? '' : at(r, cols.type)).trim(),
      rewardRaw: String(at(r, cols.reward) == null ? '' : at(r, cols.reward)).trim(),
      admission: cellNum(at(r, cols.admission)),
      unitPrice: cellNum(at(r, cols.unitPrice)),
      ticketPrice: cellTicketPrice(at(r, cols.ticketPrice)),
      startDate: cellDate(at(r, cols.start), false),
      endDate: cellDate(at(r, cols.end), true),
    };
    if (!by.has(x.customer_id)) by.set(x.customer_id, []);
    by.get(x.customer_id).push(m);
  }
  return by;
}

const MONTHLY = ['通常', 'モニター'];
/** 予定の種別と契約の種別が照合できるか（billing _billTypeMatch） */
export function typeMatch(calType, masterType) {
  if (masterType === calType) return true;
  const a = MONTHLY.includes(calType), b = MONTHLY.includes(masterType);
  if (a && b) return true;               // 通常↔モニター
  if (calType === 'ペア' && b) return true;   // ペアは月額契約のコース
  return false;
}

/** 契約行を選ぶ（billing findMaster）：種別が照合でき・期間内（日単位）で・開始日が最も新しい行。同じ開始日はシートの並びが先 */
export function pickContract(masterRows, contentType, dateStr) {
  const target = String(dateStr || '').substring(0, 10);
  const hits = (masterRows || []).filter((m) => typeMatch(contentType, m.contentType)
    && (!m.startDate || target >= m.startDate) && (!m.endDate || target <= m.endDate));
  if (!hits.length) return null;
  return [...hits].sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''))[0];
}

/** この種別で使う単価（billing _billUnitPriceFor）。fallback＝チケットなのにチケット単価が空で単価の列を使った */
export function unitPriceFor(m, contentType) {
  if (!m) return { price: 0, fallback: false };
  if (contentType === 'チケット' && m.ticketPrice) return { price: m.ticketPrice, fallback: false };
  return { price: m.unitPrice || 0, fallback: contentType === 'チケット' };
}

/** 報酬割合の欄（billing _billRewardSpec：¥・円・100超は1名あたりの固定額・数だけは%・空や読めない値は none） */
export function rewardSpec(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return { kind: 'none', value: 0 };
  if (/[¥￥]|円/.test(t)) {
    const n = Number(t.replace(/[¥￥円,，\s　]/g, ''));
    return (Number.isFinite(n) && n > 0) ? { kind: 'fixed', value: Math.round(n) } : { kind: 'none', value: 0 };
  }
  const p = Number(t.replace(/[%％,，\s　]/g, ''));
  if (!Number.isFinite(p) || p <= 0) return { kind: 'none', value: 0 };
  if (p > 100) return { kind: 'fixed', value: Math.round(p) };
  return { kind: 'rate', value: p };
}

/** 1件の報酬（billing _billRewardAmount：単価は人数倍済み・固定額は人数を掛ける・%は切り捨て） */
export function rewardAmount(spec, unitPrice, attendees) {
  const n = (typeof attendees === 'number' && attendees > 0) ? attendees : 1;
  if (!spec || spec.kind === 'none') return 0;
  if (spec.kind === 'fixed') return spec.value * n;
  return Math.floor((Number(unitPrice) || 0) * spec.value / 100);
}

/** 予定の開始時刻（ms）→ billing の日時の文字 'yyyy/MM/dd HH:mm'（JST） */
export function dateStrJst(ms) {
  const d = new Date(Number(ms) + JST);
  return d.getUTCFullYear() + '/' + pad(d.getUTCMonth() + 1) + '/' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
}

/** 振替の顧客の種別（billing 585〜595：名前で最初に当たった行＝期間を見ない）。行が無ければ null */
export function transferMasterType(masterRows) {
  return (masterRows && masterRows.length) ? String(masterRows[0].contentType || '') : null;
}
