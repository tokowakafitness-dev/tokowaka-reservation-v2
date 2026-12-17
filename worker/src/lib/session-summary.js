// 今日のまとめを公式 LINE に1通（設計111・2026-12-17 オーナー決定・Hevy 案4）
//
//   入口は k_addTraining の新しい書き込みだけ（karte.js の addTraining が応答の後に waitUntil で呼ぶ）。
//   ★1人1日1通：台帳 karte_summary_sends の主キー (customer_id, session_date)。行を取った1回だけが push する（I-SS2）
//   ★スイッチ：KARTE_SESSION_SUMMARY と MEMBER_KARTE_TRAINING が厳密に "on" のときだけ。off なら台帳にも LINE にも何もしない（I-SS3）
//   ★中身：本セットだけ（回数0・ドロップ・無理やり・重さ0 を使わない）・下がった数字・体の注意・社内メモ・セット／種目のメモを入れない（I-SS4）
//   ★回数：今月の回数・点・契約の残りのような減る数字は出さない。通算は節目の日だけ祝う一言（I-SS7・2026-12-17 オーナー決定）
//   ★失敗は必ず台帳に state と理由（静かに落とさない・I-SS6）。ログは固定の語だけ（文面・LINE ID・顧客ID を出さない）
import { memberTrainingOn, memberNotesOn } from './member-karte.js';
import { setNoteMemberNow } from './member-set-remark.js';
import { lineBodyStatusOk } from './line-body-status.js';
import { oneClosed } from './write-covers.js';

export const SUMMARY_BUILD = '2026-12-18a 設計111 改訂5 たとえを今月（JST の暦月）の合計で（段の表 LIKE_TIERS 1本・今月の合計 ＝ 段のたとえ・次の段まであと X kg・今日で段に上がったら「○○に到達！」・一番重い段の後は次を出さない・節目の日だけ通い始めてからの合計・KARTE_SUMMARY_LIKE をやめた）／2026-12-17b 設計111 改訂3 続けている回数をやめ、通算の節目（10・25・50・100、以後50ごと）だけ祝う一言（今月の回数・点を出さない）／2026-12-17a 今日のまとめ（自己ベスト・総挙上量とたとえ・前回からの伸び・続けている回数・お客様へ・次回・カルテへ）';
export const SUMMARY_URI = 'https://liff.line.me/2010827953-QgBQFzh9?tab=training';
export const SUMMARY_ALT = '今日のトレーニングのまとめが届きました';
const PUSH_URL = 'https://api.line.me/v2/bot/message/push';
export const SUMMARY_LIMITS = { PR_MAX: 3, UP_MAX: 3, TODO_MAX: 3, STALE_MS: 10 * 60 * 1000, KEEP_DAYS: 180, PUSH_TIMEOUT_MS: 10000 };

//   たとえの段（設計111 改訂5・2026-12-17 オーナー決定）：動物と物を混ぜた1本の表だけ。[名前, 絵, 代表の重さ kg, 数え方]。軽い順。
//   ★定義はここ1か所。オーナーが後で直す前提＝検査は表の中身ではなく、段の選び方・あと何 kg・到達の判定を見る
export const LIKE_TIERS = [
  ['ウマ', '🐎', 500, '頭'], ['軽自動車', '🚙', 850, '台'], ['キリン', '🦒', 1000, '頭'], ['乗用車', '🚗', 1500, '台'],
  ['シロサイ', '🦏', 2300, '頭'], ['ヘリコプター', '🚁', 3000, '機'], ['アフリカゾウ', '🐘', 5000, '頭'], ['ティラノサウルス', '🦖', 8000, '体'],
  ['路線バス', '🚌', 11000, '台'], ['ジンベエザメ', '🦈', 20000, '匹'], ['ザトウクジラ', '🐳', 30000, '頭'], ['新幹線1両', '🚄', 45000, '両'],
  ['蒸気機関車', '🚂', 80000, '両'], ['ジャンボジェット', '✈️', 180000, '機'], ['自由の女神', '🗽', 225000, '体'], ['東京タワー', '🗼', 4000000, '本'],
];

//   会員ページの配色（line-body.js の MA_C と同じネイビー）＋見本の金・緑
const C = { navy: '#243b66', pale: '#edf2fb', border: '#dde3ea', line: '#e7ebf0', ink: '#1c2321', sub: '#5b6661',
  gold: '#f6efe0', up: '#2e7d4f', upPale: '#e7f6ec', white: '#FFFFFF' };

/** KARTE_SESSION_SUMMARY：'on'（全員）／'owner'（オーナー本人の会員だけ・試し）／それ以外は ''（送らない） */
export function summaryMode(env) { const v = String((env && env.KARTE_SESSION_SUMMARY) || ''); return v === 'on' || v === 'owner' ? v : ''; }
export function summaryOn(env) { return summaryMode(env) !== ''; }
/**
 * このお客様に送ってよいか（スイッチ・トレーニングの公開・owner のときは本人の会員か）。
 *   owner：会員の LINE の userId が、トレーナー台帳で role='owner'・在籍（active=1）の人の LINE の userId と一致するときだけ
 *   （trainers.line_user_id・customers.line_user_id はどちらも UNIQUE）。ID はコードにも設定にも書かない。読めない・空＝偽（送らない側）
 */
export async function summaryAllowed(env, cid) {
  const m = summaryMode(env);
  if (!m || !memberTrainingOn(env)) return false;
  if (m === 'on') return true;
  try {
    const r = await env.DB.prepare(
      `SELECT 1 AS ok FROM customers c JOIN trainers t ON t.line_user_id = c.line_user_id
        WHERE c.customer_id = ? AND c.line_user_id IS NOT NULL AND c.line_user_id <> '' AND t.role = 'owner' AND t.active = 1 LIMIT 1`).bind(String(cid || '')).first();
    return !!(r && Number(r.ok) === 1);
  } catch (_) { return false; }
}
/** 画面に切り替えを出してよいか（k_training の頭の sessionSummary） */
export function summaryReady(env) { return summaryOn(env) && memberTrainingOn(env); }
/** お客様への文（お客様へ・次回までに）を出してよいか：MEMBER_KARTE_NOTES が on かつ MEMBER_SET_NOTE_SINCE が有効で以後（設計111 改訂1） */
export function memberTextOk(env, nowMs) { return memberNotesOn(env) && setNoteMemberNow(env, nowMs); }

export function jstDay(ms) { return new Date(ms + 9 * 3600000).toISOString().slice(0, 10); }
export function fmtKg(v) {
  const n = Number(v);
  const r = Math.round(n * 100) / 100;
  return r.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
const WD = ['日', '月', '火', '水', '木', '金', '土'];
export function mdw(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd));
  if (!m) return String(ymd);
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return Number(m[2]) + '月' + Number(m[3]) + '日（' + WD[dt.getUTCDay()] + '）';
}
function hhmm(ms) { const d = new Date(ms + 9 * 3600000); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); }

/** 通算の節目（10・25・50・100、以後 50 ごと）なら その数、節目でなければ null（I-SS7） */
export function milestoneOf(total) {
  const n = Number(total);
  if (!Number.isInteger(n) || n < 10) return null;
  if (n === 10 || n === 25 || n === 50 || n === 100) return n;
  return n > 100 && n % 50 === 0 ? n : null;
}

/** kg がいる段の番号（その重さ以下で一番重い段）。一番軽い段より軽い・0以下は -1 */
export function tierIndex(kg, tiers = LIKE_TIERS) {
  const v = Number(kg);
  let k = -1;
  if (!(v > 0)) return -1;
  for (let i = 0; i < tiers.length; i++) if (tiers[i][2] <= v) k = i;
  return k;
}
/** kg のたとえ（いる段と何つ分）。段が無ければ null。{name, em, w, unit, n} */
export function tierOf(kg, tiers = LIKE_TIERS) {
  const k = tierIndex(kg, tiers);
  if (k < 0) return null;
  const t = tiers[k];
  return { name: t[0], em: t[1], w: t[2], unit: t[3], n: Number(kg) / t[2] };
}
/** 次の段と、そこまであと何 kg。一番重い段を超えたら null。{name, em, w, rest} */
export function nextTier(kg, tiers = LIKE_TIERS) {
  const t = tiers[tierIndex(kg, tiers) + 1];
  return t ? { name: t[0], em: t[1], w: t[2], rest: Math.max(0, Math.round(t[2] - Number(kg > 0 ? kg : 0))) } : null;
}
/** 今月の合計で段が上がったか（前回までの今月の合計では届かず、今日で届いた） */
export function reachedTier(prevKg, nowKg, tiers = LIKE_TIERS) { return tierIndex(nowKg, tiers) > tierIndex(prevKg, tiers); }
/** 「🐎 ウマ 約1.5頭分」（小数1桁・.0 は付けない） */
export function likeEq(x) {
  const r = Math.round(x.n * 10) / 10;
  return x.em + ' ' + x.name + ' 約' + (r % 1 === 0 ? r.toFixed(0) : String(r)) + x.unit + '分';
}

/** 1つの種目のセットの最高（重さ→回数）。重さ0・無理やりは入れない。無ければ null */
export function topSet(sets) {
  let b = null;
  for (const s of sets) {
    const w = Number(s.w), r = Number(s.r);
    if (s.forced || !(w > 0) || !(r >= 1)) continue;
    if (!b || w > b.w || (w === b.w && r > b.r)) b = { w, r };
  }
  return b;
}
function better(a, b) { return a.w > b.w || (a.w === b.w && a.r > b.r); }

/**
 * 中身を組む（純関数）。in = {
 *   date, exercises:[名前（ord 順）], sets:[{ex, w, r, forced}]（この回の本セット）,
 *   bestPrev: {種目: {w, r}}（他の生きた回の最高・重さ>0・forced 除く）, lastPrev: {種目: {w, r}}（直前の回の最高）,
 *   total（記録の通算・節目の判定だけに使う）, member:{message, todo[]}|null, next:{startAt, trainer}|null,
 *   monthPrevKg（この回より前の今月の合計・同じ数え方）, lifePrevKg（この回より前の通い始めてからの合計・節目の日だけ読む。無ければ null） }
 */
export function buildSummary(inp) {
  const byEx = new Map();
  for (const s of inp.sets) { if (!byEx.has(s.ex)) byEx.set(s.ex, []); byEx.get(s.ex).push(s); }
  const order = [];
  for (const e of inp.exercises) if (!order.includes(e)) order.push(e);
  for (const e of byEx.keys()) if (!order.includes(e)) order.push(e);
  const prs = [], ups = [];
  for (const ex of order) {
    const t = topSet(byEx.get(ex) || []);
    if (!t) continue;
    const pb = inp.bestPrev[ex];
    if (pb && better(t, pb)) { if (prs.length < SUMMARY_LIMITS.PR_MAX) prs.push({ ex, w: t.w, r: t.r, pw: pb.w, pr: pb.r }); continue; }
    const lp = inp.lastPrev[ex];
    if (lp && better(t, lp) && ups.length < SUMMARY_LIMITS.UP_MAX) ups.push({ ex, w: t.w, r: t.r, pw: lp.w, pr: lp.r });
  }
  let vol = 0;
  for (const s of inp.sets) { const w = Number(s.w), r = Number(s.r); if (!s.forced && w > 0 && r >= 1) vol += w * r; }
  const volRaw = vol;
  vol = Math.round(vol);   // 表示は整数 kg（設計111 §2-3）。★今月・通い始めの合計は丸める前の値で足してから丸める（関門② 中：丸めのずれを重ねない）
  //   設計111 改訂5：たとえは今月（JST の暦月）の合計で。今日の合計は今までどおり大きく。減った数字・先月との比較は持たない
  const monthPrevRaw = Math.max(0, Number(inp.monthPrevKg) || 0);
  const monthKg = Math.round(monthPrevRaw + volRaw);
  const month = vol > 0 ? { kg: monthKg, tier: tierOf(monthKg), reached: reachedTier(Math.round(monthPrevRaw), monthKg), next: nextTier(monthKg) } : null;
  const milestone = milestoneOf(inp.total);
  const lifeKg = milestone && inp.lifePrevKg != null ? Math.round(Math.max(0, Number(inp.lifePrevKg) || 0) + volRaw) : null;
  return {
    date: inp.date, prs, ups, vol, monthLike: month,
    nEx: order.length, nSets: inp.sets.length,
    milestone, life: lifeKg != null && lifeKg > 0 ? { kg: lifeKg, tier: tierOf(lifeKg) } : null,
    member: inp.member, next: inp.next,
  };
}

/** 伸びの1行の右側（下がった数字を書かない） */
export function upText(u) {
  if (u.w > u.pw) {
    const d = '＋' + fmtKg(u.w - u.pw) + 'kg';
    return u.r >= u.pr
      ? { from: fmtKg(u.pw) + 'kg × ' + u.pr, to: fmtKg(u.w) + 'kg × ' + u.r, d }
      : { from: fmtKg(u.pw) + 'kg', to: fmtKg(u.w) + 'kg', d };
  }
  return { from: fmtKg(u.pw) + 'kg × ' + u.pr, to: fmtKg(u.w) + 'kg × ' + u.r, d: '＋' + (u.r - u.pr) + '回' };
}

const T = (text, o) => ({ type: 'text', text: String(text), wrap: true, ...(o || {}) });
const box = (layout, contents, o) => ({ type: 'box', layout, contents, ...(o || {}) });
const lab = (t) => T(t, { size: 'xxs', color: C.sub });
const sep = () => ({ type: 'separator', color: C.line });

/** Flex の1通（bubble 1つ）。altText は中身を入れない固定の文 */
export function buildFlex(s) {
  const body = [];
  if (s.prs.length) {
    body.push(box('vertical', s.prs.map((p) => box('horizontal', [
      T('🏆', { flex: 0, size: 'xl' }),
      box('vertical', [
        T('自己ベスト更新：' + p.ex + ' ' + fmtKg(p.w) + 'kg × ' + p.r + '回', { size: 'sm', weight: 'bold', color: C.ink }),
        T('これまでの最高 ' + fmtKg(p.pw) + 'kg × ' + p.pr + '回', { size: 'xs', color: C.sub }),
      ], { flex: 1, margin: 'md' }),
    ], { margin: 'sm' })), { paddingAll: '14px', backgroundColor: C.gold }));
  }
  const vb = [];
  if (s.vol > 0) {
    vb.push(lab('今日、持ち上げた重さの合計'));
    vb.push(box('baseline', [T(fmtKg(s.vol), { flex: 0, size: '3xl', weight: 'bold', color: C.ink }), T('kg', { flex: 0, size: 'sm', color: C.sub, margin: 'sm' })]));
    const m = s.monthLike;
    if (m) {
      const mb = [];
      //   段に上がった日は祝う形・それ以外は「今月の合計 M kg ＝ 絵 名前 約n○分」・一番軽い段の前は「次の…」だけ
      if (m.tier && m.reached) {
        mb.push(box('horizontal', [T(m.tier.em, { flex: 0, size: '3xl' }), box('vertical', [T(m.tier.name + 'に到達！', { size: 'md', weight: 'bold', color: C.ink }), T('今月の合計 ' + fmtKg(m.kg) + 'kg', { size: 'xs', color: C.sub })], { flex: 1, margin: 'md', justifyContent: 'center' })]));
      } else if (m.tier) {
        mb.push(T('今月の合計 ' + fmtKg(m.kg) + 'kg ＝ ' + likeEq(m.tier), { size: 'sm', weight: 'bold', color: C.ink }));
      }
      if (m.next) mb.push(T('次の ' + m.next.name + ' まで あと ' + fmtKg(m.next.rest) + 'kg', { size: 'xs', color: C.sub, margin: 'sm' }));
      if (mb.length) vb.push(box('vertical', mb, { margin: 'md', paddingAll: '10px', backgroundColor: C.pale, cornerRadius: '12px' }));   // 関門② 軽：空の contents を作らない
    }
  }
  vb.push(box('horizontal', [
    box('vertical', [T(String(s.nEx), { size: 'lg', weight: 'bold', align: 'center', color: C.ink }), T('種目', { size: 'xxs', align: 'center', color: C.sub })]),
    box('vertical', [T(String(s.nSets), { size: 'lg', weight: 'bold', align: 'center', color: C.ink }), T('セット', { size: 'xxs', align: 'center', color: C.sub })]),
  ], { margin: 'md' }));
  body.push(box('vertical', vb, { paddingAll: '14px' }));
  if (s.ups.length) {
    body.push(sep());
    body.push(box('vertical', [lab('前回からの伸び')].concat(s.ups.map((u) => {
      const t = upText(u);
      return box('vertical', [
        T(u.ex, { size: 'sm', color: C.ink }),
        box('horizontal', [T(t.from + ' → ' + t.to, { size: 'sm', color: C.ink, flex: 1 }), T(t.d, { flex: 0, size: 'xs', weight: 'bold', color: C.up })]),
      ], { margin: 'sm' });
    })), { paddingAll: '14px' }));
  }
  //   通算の節目の日だけ祝う一言（今月の回数・点・節目でない日の回数は出さない・I-SS7）
  if (s.milestone) {
    body.push(sep());
    body.push(box('horizontal', [
      T('🎉', { flex: 0, size: 'xl' }),
      box('vertical', [T('通算 ' + s.milestone + ' 回目です！', { size: 'md', weight: 'bold', color: C.ink })].concat(s.life
        ? [T('通い始めてからの合計 ' + fmtKg(s.life.kg) + 'kg' + (s.life.tier ? ' ＝ ' + likeEq(s.life.tier) : ''), { size: 'xs', color: C.sub, margin: 'sm' })] : []),
      { flex: 1, margin: 'md', justifyContent: 'center' }),
    ], { paddingAll: '14px' }));
  }
  if (s.member && s.member.message) {
    body.push(sep());
    body.push(box('vertical', [lab('トレーナーから'), box('vertical', [T(s.member.message, { size: 'sm', color: C.ink })], { margin: 'sm', paddingAll: '10px', backgroundColor: C.pale, cornerRadius: '10px' })], { paddingAll: '14px' }));
  }
  const todo = (s.member && s.member.todo) || [];
  if (s.next || todo.length) {
    const nb = [lab('次回')];
    if (s.next) nb.push(T(mdw(jstDay(s.next.startAt)) + ' ' + hhmm(s.next.startAt) + '〜' + (s.next.trainer ? '　担当 ' + s.next.trainer : ''), { size: 'sm', color: C.ink }));
    if (todo.length) nb.push(T('次回までに：' + todo.join('／'), { size: 'sm', color: C.ink, margin: 'sm' }));
    body.push(sep());
    body.push(box('vertical', nb, { paddingAll: '14px' }));
  }
  return {
    type: 'flex', altText: SUMMARY_ALT,
    contents: {
      type: 'bubble', size: 'mega',
      header: box('vertical', [T(mdw(s.date) + 'のトレーニング', { size: 'xs', color: '#FFFFFFCC' }), T('今日もおつかれさまでした！', { size: 'lg', weight: 'bold', color: C.white })], { backgroundColor: C.navy, paddingAll: '14px' }),
      body: box('vertical', body, { paddingAll: '0px' }),
      footer: box('vertical', [{ type: 'button', style: 'primary', color: C.navy, height: 'md', action: { type: 'uri', label: 'カルテで今日の記録を見る', uri: SUMMARY_URI } }], { paddingAll: '12px' }),
    },
  };
}

// ================================================================ D1 から材料を読む
const rows = (r) => (r && Array.isArray(r.results) ? r.results : []);

/** この回の材料を読む。回が消えていれば null */
export async function collectSummary(env, cid, sid, nowMs) {
  const db = env.DB;
  const ses = await db.prepare(`SELECT session_id, session_date, created_at FROM karte_tr_sessions WHERE session_id = ? AND customer_id = ? AND deleted_at IS NULL`).bind(sid, cid).first();
  if (!ses) return null;
  const date = String(ses.session_date), created = Number(ses.created_at);
  const exs = rows(await db.prepare(`SELECT exercise FROM karte_tr_exercises WHERE session_id = ? ORDER BY ord`).bind(sid).all()).map((x) => String(x.exercise));
  const sets = rows(await db.prepare(
    `SELECT t.exercise AS ex, t.weight_kg AS w, t.reps AS r, e.forced AS forced FROM karte_tr_sets t LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
      WHERE t.session_id = ? ORDER BY t.set_id`).bind(sid).all()).map((x) => ({ ex: String(x.ex), w: Number(x.w), r: Number(x.r), forced: x.forced === 1 }));
  const names = [...new Set(sets.map((s) => s.ex))];
  const bestPrev = {}, lastPrev = {};
  if (names.length) {
    const ph = names.map(() => '?').join(',');
    //   他の生きた回の最高（重さ>0・無理やりを除く・この回を除く・この回より後の日付を除く）
    const prior = `s.customer_id = ? AND s.deleted_at IS NULL AND s.session_id <> ? AND (s.session_date < ? OR (s.session_date = ? AND (s.created_at < ? OR (s.created_at = ? AND s.session_id < ?))))`;
    const pb = rows(await db.prepare(
      `SELECT t.exercise AS ex, t.weight_kg AS w, t.reps AS r FROM karte_tr_sets t JOIN karte_tr_sessions s ON s.session_id = t.session_id
         LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
        WHERE ${prior} AND e.forced IS NULL AND t.weight_kg > 0 AND t.exercise IN (${ph})`).bind(cid, sid, date, date, created, created, sid, ...names).all());
    for (const x of pb) { const c = { w: Number(x.w), r: Number(x.r) }; const o = bestPrev[x.ex]; if (!o || better(c, o)) bestPrev[x.ex] = c; }
    //   直前の回（その種目の重さ>0 の本セットがある回のうち、日付→作った時刻→ID が一番新しい回）の最高
    const lp = rows(await db.prepare(
      `SELECT t.exercise AS ex, t.weight_kg AS w, t.reps AS r, s.session_date AS d, s.created_at AS c, s.session_id AS sid FROM karte_tr_sets t JOIN karte_tr_sessions s ON s.session_id = t.session_id
         LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
        WHERE ${prior} AND e.forced IS NULL AND t.weight_kg > 0 AND t.exercise IN (${ph})`).bind(cid, sid, date, date, created, created, sid, ...names).all());
    const latest = {};
    for (const x of lp) {
      const k = [String(x.d), String(x.c).padStart(16, '0'), String(x.sid)].join('|');
      if (!latest[x.ex] || k > latest[x.ex]) latest[x.ex] = k;
    }
    for (const x of lp) {
      const k = [String(x.d), String(x.c).padStart(16, '0'), String(x.sid)].join('|');
      if (k !== latest[x.ex]) continue;
      const c = { w: Number(x.w), r: Number(x.r) }; const o = lastPrev[x.ex]; if (!o || better(c, o)) lastPrev[x.ex] = c;
    }
  }
  //   通算（記録の生きた回の日の数・その日まで）。節目の判定だけに使う（I-SS7）
  const cnt = await db.prepare(
    `SELECT COUNT(DISTINCT session_date) AS total FROM karte_tr_sessions WHERE customer_id = ? AND deleted_at IS NULL AND session_date <= ?`).bind(cid, date).first();
  //   設計111 改訂5：この回より前の今月（JST の暦月・その日まで）の合計／節目の日だけ通い始めてからの合計。数え方は今日の合計と同じ（本セット・重さ>0・回数≥1・無理やり除く・削除した回を除く）
  const volSql = `SELECT COALESCE(SUM(t.weight_kg * t.reps), 0) AS kg FROM karte_tr_sets t JOIN karte_tr_sessions s ON s.session_id = t.session_id
      LEFT JOIN karte_tr_set_ext e ON e.set_id = t.set_id
     WHERE s.customer_id = ? AND s.deleted_at IS NULL AND s.session_id <> ? AND (s.session_date < ? OR (s.session_date = ? AND (s.created_at < ? OR (s.created_at = ? AND s.session_id < ?))))
       AND e.forced IS NULL AND t.weight_kg > 0 AND t.reps >= 1`;
  const mp = await db.prepare(volSql + ` AND s.session_date >= ?`).bind(cid, sid, date, date, created, created, sid, date.slice(0, 8) + '01').first();
  const total = Number((cnt && cnt.total) || 0);
  let lifePrevKg = null;
  if (milestoneOf(total)) { const lp0 = await db.prepare(volSql).bind(cid, sid, date, date, created, created, sid).first(); lifePrevKg = Number((lp0 && lp0.kg) || 0); }
  let member = null;
  if (memberTextOk(env, nowMs)) {
    const mn = await db.prepare(`SELECT message, todo_json FROM karte_member_notes WHERE session_id = ? AND customer_id = ? AND deleted_at IS NULL`).bind(sid, cid).first();
    if (mn) {
      let todo = [];
      try { const t = mn.todo_json ? JSON.parse(mn.todo_json) : []; if (Array.isArray(t)) todo = t.filter((x) => typeof x === 'string' && x.trim()).slice(0, SUMMARY_LIMITS.TODO_MAX); } catch (_) { todo = []; }
      const message = typeof mn.message === 'string' && mn.message.trim() ? mn.message.trim() : null;
      if (message || todo.length) member = { message, todo };
    }
  }
  //   次回：会員ホームと同じ読み・★写しが書き込みの印を含まなければ出さない（I79・I-SS5）。読めなければ出さない
  let next = null;
  try {
    const nr = await db.prepare(
      `SELECT r.start_at AS s, (SELECT name FROM trainers WHERE trainer_id = r.trainer_id) AS tn FROM reservations r
        WHERE r.customer_id = ? AND r.start_at >= ? AND r.status = 'booked' ORDER BY r.start_at LIMIT 1`).bind(cid, nowMs).first();
    if (nr && Number(nr.s) > 0 && !(await oneClosed(env, cid, 'resv'))) next = { startAt: Number(nr.s), trainer: nr.tn ? String(nr.tn) : '' };
  } catch (_) { next = null; }
  return {
    date, sessionCreated: created,
    input: { date, exercises: exs, sets, bestPrev, lastPrev, total, member, next, monthPrevKg: Number((mp && mp.kg) || 0), lifePrevKg },
  };
}

// ================================================================ 台帳と送る
async function mark(env, cid, date, state, reason, http, now) {
  try {
    await env.DB.prepare(`UPDATE karte_summary_sends SET state = ?, reason = ?, http = ?, updated_at = ? WHERE customer_id = ? AND session_date = ? AND state = 'sending'`)
      .bind(state, reason, http, now, cid, date).run();
  } catch (_) { try { console.error('summary MARK_FAIL'); } catch (__) {} }
}
async function claim(env, a, state, reason, now) {
  const r = await env.DB.prepare(
    `INSERT INTO karte_summary_sends (customer_id, session_date, session_id, trainer_id, state, reason, http, retry_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?) ON CONFLICT(customer_id, session_date) DO NOTHING`)
    .bind(a.cid, a.date, a.sid, a.tid || null, state, reason, state === 'sending' ? crypto.randomUUID() : null, now, now).run();
  return Number((r && r.meta && r.meta.changes) || 0) === 1;
}

//   検査が fetch と時計を差し替える口
export const _sumDeps = { fetch: (...a) => fetch(...a), now: () => Date.now() };

async function pushOnce(env, to, msg, key) {
  try {
    const res = await _sumDeps.fetch(PUSH_URL, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN, 'X-Line-Retry-Key': key },
      body: JSON.stringify({ to, messages: [msg] }), signal: AbortSignal.timeout(SUMMARY_LIMITS.PUSH_TIMEOUT_MS) });
    return res.status;
  } catch (_) { return 0; }
}

/**
 * 送る（k_addTraining の応答の後・waitUntil）。a = { cid, sid, tid, date, notify }（notify: true／false／undefined＝古い画面）
 *   返り値は検査のための結果の語（本番では使わない）
 */
export async function sendSessionSummary(env, a) {
  if (!summaryOn(env) || !memberTrainingOn(env)) return 'off';   // I-SS3：何もしない
  if (!(await summaryAllowed(env, a.cid))) return 'not_owner';   // owner の試し：本人の会員でなければ台帳にも書かない（I-SS3）
  const now = _sumDeps.now();
  const skip0 = a.notify === undefined ? 'old_client' : a.notify !== true ? 'trainer_off' : a.date !== jstDay(now) ? 'not_today' : null;
  let got;
  try { got = await claim(env, a, skip0 ? 'skipped' : 'sending', skip0, now); }
  catch (_) { try { console.error('summary CLAIM_FAIL'); } catch (__) {} return 'claim_fail'; }
  if (!got) return 'dup';
  if (skip0) return skip0;
  const fin = async (state, reason, http) => { await mark(env, a.cid, a.date, state, reason, http, _sumDeps.now()); return reason || state; };
  try {
    const cust = await env.DB.prepare(`SELECT COALESCE(line_user_id, '') AS u, contract_status AS cs FROM customers WHERE customer_id = ?`).bind(a.cid).first();
    const to = cust ? String(cust.u || '') : '';
    if (!to) return fin('skipped', 'no_line', null);
    if (!lineBodyStatusOk(cust.cs)) return fin('skipped', 'status', null);
    //   ★customers.line_user_id は UNIQUE（schema）＝同じ LINE ID の会員は1行だけ（統合の途中で2人に届くことはない）
    if (!env.LINE_CHANNEL_ACCESS_TOKEN) return fin('skipped', 'no_token', null);
    let col;
    try { col = await collectSummary(env, a.cid, a.sid, now); } catch (_) { return fin('failed', 'read', null); }
    if (!col) return fin('skipped', 'gone', null);
    if (!col.input.sets.length) return fin('skipped', 'empty', null);
    const msg = buildFlex(buildSummary(col.input));
    //   ★送る直前にもう一度、回が生きているか（直す画面の置き換え・削除の後に古い数字を送らない）・宛先と契約の状態が変わっていないか（統合・退会・付け替え・関門② 重2）
    const live = await env.DB.prepare(`SELECT 1 AS x FROM karte_tr_sessions WHERE session_id = ? AND deleted_at IS NULL`).bind(a.sid).first();
    if (!live) return fin('skipped', 'gone', null);
    const c2 = await env.DB.prepare(`SELECT COALESCE(line_user_id, '') AS u, contract_status AS cs FROM customers WHERE customer_id = ?`).bind(a.cid).first();
    if (!c2 || String(c2.u || '') !== to || !lineBodyStatusOk(c2.cs)) return fin('skipped', 'changed', null);
    //   改訂6 関門② 重：owner の試しは、送る直前にもう一度本人の会員か（オーナーの在籍・役割・LINE が変わったら送らない）。'on' は読まない
    if (!(await summaryAllowed(env, a.cid))) return fin('skipped', 'changed', null);
    const kr = await env.DB.prepare(`SELECT retry_key AS k FROM karte_summary_sends WHERE customer_id = ? AND session_date = ?`).bind(a.cid, a.date).first();
    const key = String((kr && kr.k) || '');
    let code = await pushOnce(env, to, msg, key);
    if (code === 0 || code >= 500) code = await pushOnce(env, to, msg, key);   // 同じ鍵で1回だけ（LINE が2回目を 409 で断る）
    if (code === 200 || code === 409) return fin('sent', null, code);
    return fin('failed', 'http', code);
  } catch (_) {
    try { console.error('summary SEND_ERROR'); } catch (__) {}
    return fin('failed', 'error', null);
  }
}

/** 日次点検の口（/quota/status?summary=1）：直近3日の state×reason の数。読むときに 10分超の sending を lost・180日より古い行を消す */
export async function summaryStatus(env, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  try {
    await env.DB.prepare(`UPDATE karte_summary_sends SET state = 'lost', reason = 'stale', updated_at = ? WHERE state = 'sending' AND updated_at < ?`).bind(now, now - SUMMARY_LIMITS.STALE_MS).run();
    await env.DB.prepare(`DELETE FROM karte_summary_sends WHERE created_at < ?`).bind(now - SUMMARY_LIMITS.KEEP_DAYS * 86400000).run();
  } catch (_) {}
  const from = jstDay(now - 2 * 86400000);
  const r = rows(await env.DB.prepare(
    `SELECT strftime('%Y-%m-%d', (created_at + 32400000) / 1000, 'unixepoch') AS day, state, COALESCE(reason, '') AS reason, COUNT(*) AS n
       FROM karte_summary_sends GROUP BY day, state, reason HAVING day >= ? ORDER BY day, state, reason`).bind(from).all());
  const days = {};
  for (const x of r) { const k = x.state + (x.reason ? ':' + x.reason : ''); (days[x.day] = days[x.day] || {})[k] = Number(x.n); }
  return { ok: true, on: summaryOn(env), mode: summaryMode(env) || 'off', ready: summaryReady(env), days };
}
