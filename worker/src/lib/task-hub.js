// 設計113 タスク連携 段階1 — 純粋な部品と、全部の窓口が使う1か所の判定
//
//   ★状態の正本は hub_occ.state。閉じたかは isClosed（JS）と CLOSED_SQL（SQL）の1つの式だけで決める（I-HUB3）
//   ★スイッチの読み方は hubMode の1つだけ（I-HUB11）
//   ★LINE の文は hubText だけが作る。中身は itemsFor が選んだ「宛先が担当か依頼者の回」の本文と期日だけ（I-HUB7・決定0308）
//   ★名前の判定は nameInBody の1つの規則（画面 liff/tasks.js も同じ規則・H13）

// ---------------------------------------------------------------- 上限（W0 の実数で wrangler.toml の [vars] から入れる）
export const HUB_DEFAULTS = {
  LINE_PER_MONTH: 1000,         // 月の枠 C（TASK_HUB_LINE_PER_MONTH）。W0 の実数で「余力の半分以下」に置き直す
  LINE_IMMEDIATE_SHARE: 0.7,    // 即時に使ってよい割合（残りは朝のまとめ用）
  GEN_PER_DAY: 2000,            // 1日に作る回の行数の上限（TASK_HUB_GEN_PER_DAY）
  GEN_PER_RUN: 500,             // 1回の見回りで作る回の上限
  GEN_PER_TASK_RUN: 31,         // 1回の見回りで1定義に作る回の上限
  SEND_PER_RUN: 30,             // 1回の見回りで送る通知の上限
  SEND_BUDGET_MS: 20000,        // 1回の見回りで送るのに使う時間
  SENDING_STALE_MS: 10 * 60000, // sending のまま10分超は pending に戻す（同じ再送キー）
  RETRY_WINDOW_MS: 6 * 3600000, // 送り直しの期限（LINE の再送キーの24時間より十分短い）
  TRIES_MAX: 3,
  UNDO_DONE_MS: 10 * 60000,     // お金・契約でない済の取り消しの幅
  HOLIDAY_MAX_DAYS: 14,
  BODY_MAX_TEXT: 60,            // LINE に載せる本文の字数
  ITEMS_MAX_TEXT: 5,            // 朝のまとめに本文を載せる件数
  MSG_MAX: 1000,                // 1通の字数（超えたら件数だけ）
  MORNING_HOUR: 8,              // 朝のまとめ（JST）
  QUIET_FROM: 22, QUIET_TO: 7,  // 即時の通知を待たせる夜（JST）
  REACH_HOUR: 6,                // 届くかの照会（JST）
  HISTORY_DAYS: 90,
  KEEP_NOTIFY_DAYS: 180,
  PUSH_TIMEOUT_MS: 8000,
};
export function hubLimits(env) {
  const n = (k, d) => { const v = Number(env && env[k]); return Number.isFinite(v) && v > 0 ? Math.floor(v) : d; };
  return { ...HUB_DEFAULTS, LINE_PER_MONTH: n('TASK_HUB_LINE_PER_MONTH', HUB_DEFAULTS.LINE_PER_MONTH), GEN_PER_DAY: n('TASK_HUB_GEN_PER_DAY', HUB_DEFAULTS.GEN_PER_DAY) };
}

export const LIFF_TASK_URL = 'https://liff.line.me/2010827953-QgBQFzh9';

// ---------------------------------------------------------------- スイッチ（I-HUB11）
export const OPEN_MODES = ['owner', 'pilot', 'on'];
/** 値と D1 の印2つから今のモードを1つ返す：closed／importing／owner／pilot／on／hold */
export function hubMode(env, moved, importDone) {
  const v = String((env && env.TASK_HUB) || '');
  if (!moved) return 'closed';
  if (!importDone) return 'importing';
  return OPEN_MODES.includes(v) ? v : 'hold';
}
export function switchWantsOpen(env) { return OPEN_MODES.includes(String((env && env.TASK_HUB) || '')); }
export function pilotIds(env) {
  return String((env && env.TASK_HUB_PILOT) || '').split(',').map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_-]{1,40}$/.test(s));
}
/** 範囲の中か（hold は読み出しは全員・書き込みは owner＝入口で別に見る） */
export function inScope(env, mode, role, trainerId) {
  if (mode === 'on' || mode === 'hold') return true;
  if (role === 'owner') return mode === 'owner' || mode === 'pilot';
  if (mode === 'pilot') return pilotIds(env).includes(String(trainerId || ''));
  return false;
}
/** D1 の印を読む（読めなければ投げる＝入口は 503） */
export async function readMarks(env) {
  const r = await env.DB.prepare(`SELECT key FROM sync_state WHERE key IN ('hubMoved', 'hubImportDone')`).all();
  const ks = new Set(((r && r.results) || []).map((x) => x.key));
  return { moved: ks.has('hubMoved'), importDone: ks.has('hubImportDone') };
}
export async function currentMode(env) { const m = await readMarks(env); return hubMode(env, m.moved, m.importDone); }

// ---------------------------------------------------------------- 閉じたか（I-HUB3・1つの式）
export function isClosed(o) {
  return o.state === 'withdrawn' || o.state === 'confirmed' || o.state === 'merged' || (o.state === 'done' && Number(o.needs_confirm) === 0);
}
export const CLOSED_SQL = (a) => `(${a}.state IN ('withdrawn', 'confirmed', 'merged') OR (${a}.state = 'done' AND ${a}.needs_confirm = 0))`;

// ---------------------------------------------------------------- 日付（JST）
export function ymdJst(ms) { return new Date(ms + 9 * 3600000).toISOString().slice(0, 10); }
export function hourJst(ms) { return new Date(ms + 9 * 3600000).getUTCHours(); }
export function isRealYmd(s) {
  if (typeof s !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
export function addDays(ymd, n) { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
export function dowOf(ymd) { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
export function monthOf(ymd) { return ymd.slice(0, 7); }
export function monthLastDay(mk) { const [y, m] = mk.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
export function domDate(mk, dom) { return mk + '-' + String(Math.min(dom, monthLastDay(mk))).padStart(2, '0'); }
export function nextMonth(mk) { const [y, m] = mk.split('-').map(Number); return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7); }
/** JST の ymd の h 時の epoch ms */
export function jstMs(ymd, h = 0) { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d, h) - 9 * 3600000; }
export function effDue(o) { return o.due_eff || o.due_base; }
/** 夜（22:00〜7:00）に生まれた即時の通知は 7:00 まで待たせる */
export function notBefore(now, L = HUB_DEFAULTS) {
  const h = hourJst(now);
  if (h >= L.QUIET_FROM) return jstMs(addDays(ymdJst(now), 1), L.QUIET_TO);
  if (h < L.QUIET_TO) return jstMs(ymdJst(now), L.QUIET_TO);
  return now;
}

// ---------------------------------------------------------------- 回の鍵と期日
/** 定義が「束ねる」か（決定0308：毎日・毎週でお金・契約でない） */
export function bundles(t) { return (t.recurrence === 'daily' || t.recurrence === 'weekly') && Number(t.needs_confirm) === 0; }
/** どの日（JST）までの回を作るか：毎日＝翌日・毎週＝7日後・毎月＝翌日の月の末日 */
export function horizonOf(t, today) {
  if (t.recurrence === 'daily') return addDays(today, 1);
  if (t.recurrence === 'weekly') return addDays(today, 7);
  if (t.recurrence === 'monthly') { const mk = monthOf(addDays(today, 1)); return domDate(mk, 31); }
  return t.due_date;
}
/** from（含む）から to（含む）までの回 [{ key, due }]（期間の中だけ・最大 max 件） */
export function occsBetween(t, from, to, max = 400) {
  const out = [];
  const vf = t.valid_from, vt = t.valid_to || '9999-12-31';
  const lo = from > vf ? from : vf, hi = to < vt ? to : vt;
  if (lo > hi) return out;
  if (t.recurrence === 'once') { if (t.due_date >= lo && t.due_date <= hi) out.push({ key: 'once', due: t.due_date }); return out; }
  if (t.recurrence === 'daily') { for (let d = lo; d <= hi && out.length < max; d = addDays(d, 1)) out.push({ key: d, due: d }); return out; }
  if (t.recurrence === 'weekly') {
    let d = lo; while (dowOf(d) !== Number(t.rec_dow)) d = addDays(d, 1);
    for (; d <= hi && out.length < max; d = addDays(d, 7)) out.push({ key: d, due: d });
    return out;
  }
  // monthly：その月の ◯日（無い日は末日）が範囲の中の月
  for (let mk = monthOf(lo); mk <= monthOf(hi) && out.length < max; mk = nextMonth(mk)) {
    const due = domDate(mk, Number(t.rec_dom));
    if (due >= lo && due <= hi) out.push({ key: mk, due });
  }
  return out;
}

// ---------------------------------------------------------------- 名前の判定（決定0308 の手当て・H13）
const WS = /[\s　]+/g;
/** 本文に会員の氏名全体か姓（どちらも2字以上）が入っているか。名だけ・読み（かな）は照らさない */
export function nameInBody(body, name) {
  if (typeof body !== 'string' || typeof name !== 'string') return false;
  const nm = name.normalize('NFKC').trim();
  if (!nm) return false;
  const sp = nm.search(/\s/);
  const family = sp > 0 ? nm.slice(0, sp).replace(WS, '') : '';
  const full = nm.replace(WS, '');
  const b = body.normalize('NFKC').replace(WS, '');
  const words = [full, family].filter((w) => w.length >= 2);
  return words.some((w) => b.indexOf(w) >= 0);
}

// ---------------------------------------------------------------- LINE の文（I-HUB7）
/** 宛先 recipientId が担当か依頼者である回だけを選ぶ（他人宛ての本文を混ぜない） */
export function itemsFor(recipientId, occs) {
  const me = String(recipientId || '');
  return (occs || []).filter((o) => o && me && (String(o.assignee_id || '') === me || String(o.requester_id || '') === me));
}
function cut(s, n) { const a = Array.from(String(s || '')); return a.length > n ? a.slice(0, n).join('') + '…' : a.join(''); }
function md(ymd) { if (!isRealYmd(ymd)) return ''; const [, m, d] = ymd.split('-').map(Number); return m + '/' + d; }
const REC = (r) => (r.recurrence === 'daily' ? '毎日' : r.recurrence === 'weekly' ? '毎週' + '日月火水木金土'[Number(r.recDow)] + '曜' : r.recurrence === 'monthly' ? '毎月' + (Number(r.recDom) >= 31 ? '末日' : r.recDom + '日') : '');
/**
 * 文を作る。kind：new／done／returned／withdrawn／morning。
 *   items：[{ body, due }] だけを読む（他の鍵は捨てる）。opts：{ counts:{overdue,today,tomorrow,…}, owner:{…件数}, recurrence, recDow, recDom, link }
 *   返す：{ text, altText }。altText は本文を含まない固定の文
 */
export function hubText(kind, items, opts = {}, L = HUB_DEFAULTS) {
  const safe = (items || []).map((x) => ({ body: String((x && x.body) || ''), due: String((x && x.due) || '') }));
  const link = String(opts.link || LIFF_TASK_URL);
  const head = { new: '新しい依頼があります', done: '依頼が済になりました', returned: '依頼が差し戻されました', withdrawn: '依頼が取り下げられました', morning: 'おはようございます' }[kind] || 'タスクのお知らせ';
  const lines = [];
  if (kind === 'morning') {
    const c = opts.counts || {};
    const parts = [];
    if (c.overdue) parts.push('期限切れ ' + c.overdue + '件');
    if (c.today) parts.push('今日 ' + c.today + '件');
    if (c.tomorrow) parts.push('明日 ' + c.tomorrow + '件');
    if (c.woke) parts.push('後回しから戻った ' + c.woke + '件');
    if (c.waiting) parts.push('確認待ち ' + c.waiting + '件');
    if (c.pool) parts.push('全員宛ての未着手 ' + c.pool + '件');
    lines.push(head + '。' + (parts.length ? parts.join('・') : 'タスクがあります'));
    const o = opts.owner;
    if (o) {
      const op = [];
      if (o.unassigned) op.push('担当なし ' + o.unassigned + '件');
      if (o.snooze3) op.push('後回し3回以上 ' + o.snooze3 + '件');
      if (o.moneyOverdue) op.push('お金・契約の期限切れ ' + o.moneyOverdue + '件');
      if (o.failed) op.push('届かなかった通知 ' + o.failed + '件');
      if (o.unreachable) op.push('LINE が届かない人 ' + o.unreachable + '人');
      if (o.pool) op.push('全員宛ての未着手 ' + o.pool + '件');
      if (op.length) lines.push('全体：' + op.join('・'));
    }
  } else {
    const due = safe[0] && md(safe[0].due);
    const rec = REC(opts);
    lines.push(head + (due || rec ? '（' + [rec, due ? '期日 ' + due : ''].filter(Boolean).join('・') + '）' : ''));
  }
  const shown = safe.slice(0, L.ITEMS_MAX_TEXT);
  for (const x of shown) lines.push((kind === 'morning' ? '・' + (md(x.due) ? md(x.due) + ' ' : '') : '') + cut(x.body, L.BODY_MAX_TEXT));
  if (safe.length > shown.length) lines.push('ほか ' + (safe.length - shown.length) + '件');
  let text = lines.join('\n');
  if (Array.from(text).length > L.MSG_MAX) text = lines[0] + (lines[1] && kind === 'morning' && opts.owner ? '\n' + lines[1] : '');
  const altText = { new: '新しい依頼があります', done: '依頼が済になりました', returned: '依頼が差し戻されました', withdrawn: '依頼が取り下げられました', morning: 'タスクのお知らせ' }[kind] || 'タスクのお知らせ';
  return { text, altText, link };
}
/** LINE の push の messages（全文は文字の吹き出し・ボタンは固定の短い文） */
export function lineMessages(t) {
  //   ★ボタンの枠の文は160字まで（LINE の上限）。全文は文字の吹き出しで送り、ボタンは固定の短い文に
  return [{ type: 'text', text: t.text }, { type: 'template', altText: t.altText, template: { type: 'buttons', text: '開いて確かめる', actions: [{ type: 'uri', label: '開く', uri: t.link }] } }];
}

// ---------------------------------------------------------------- 遷移の表（§5-1・I-HUB5）
//   返す：null（許す）／'TRANSITION'（今の状態では出来ない）／'WHO'（この人には出来ない）
export const OPS = ['doing', 'done', 'undo_done', 'snooze', 'confirm', 'return', 'withdraw', 'reassign', 'comment', 'edit_due'];
export function checkOp(op, o, t, ctx) {
  const me = String(ctx.me || ''), owner = ctx.role === 'owner';
  const isAssignee = o.assignee_id != null && String(o.assignee_id) === me;
  const poolFree = t.assignee_kind === 'any' && o.assignee_id == null && ctx.inScope;
  const isReq = String(t.requester_id) === me || (owner && ctx.requesterInactive);
  const closed = isClosed(o);
  switch (op) {
    case 'doing':
      if (!['open', 'snoozed'].includes(o.state)) return 'TRANSITION';
      return isAssignee || poolFree ? null : 'WHO';
    case 'done':
      if (!['open', 'doing', 'snoozed'].includes(o.state)) return 'TRANSITION';
      return isAssignee || poolFree ? null : 'WHO';
    case 'undo_done':
      if (o.state !== 'done') return 'TRANSITION';
      if (Number(o.needs_confirm) === 0 && !(ctx.doneAt && ctx.now - ctx.doneAt <= HUB_DEFAULTS.UNDO_DONE_MS)) return 'TRANSITION';
      return isAssignee ? null : 'WHO';
    case 'snooze':
      if (!['open', 'doing'].includes(o.state)) return 'TRANSITION';
      return isAssignee ? null : 'WHO';
    case 'confirm':
      if (!(o.state === 'done' && Number(o.needs_confirm) === 1)) return 'TRANSITION';
      return isReq ? null : 'WHO';
    case 'return':
      if (o.state !== 'done') return 'TRANSITION';
      return isReq ? null : 'WHO';
    case 'withdraw':
      if (closed) return 'TRANSITION';
      return isReq || (owner && ctx.assigneeInactive) ? null : 'WHO';
    case 'reassign':
    case 'edit_due':
      if (closed) return 'TRANSITION';
      return isReq || owner ? null : 'WHO';
    case 'comment':
      return null;
    default:
      return 'TRANSITION';
  }
}
