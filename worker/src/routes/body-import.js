// 過去の体重の取り込み（設計77・2026-12-02）
//   作業依頼 bodyImport / bodyImportUndo を Worker が自分で実行する（GAS には渡さない）。
//   入口は jobs.js の handleJobRun（読み取りの鍵＋表のハッシュ）だけ。
//
//   ★表（会員ID＋体重）は公開リポジトリに載せない。job.json に載るのは塩つきハッシュ（args.dh）だけ。
//   ★表の中身・体重の値・日付・フルの会員ID を、結果・console・エラー文に出さない（入れた行そのものだけが D1 に残る）
//   ★commit は D1 の batch 1つ＝全部か無か（I49）。行は1つの JSON にまとめて json_each(?) の1文で入れる
//   ★判定の「その日の行」の範囲は読み手（karte.js bodyRows・member-karte・bodyLive）と同じ：
//     いちばん新しい verified の凍結の sheet 行＋削除されていない d1 の行

import { readMeasureValues, isPastOrToday, isRealDate, guardOf } from './karte.js';

export const IMPORT_LIMITS = { ROWS: 300, BYTES: 64 * 1024, MIN_DATE: '2015-01-01', DETAIL: 200 };
const SOURCES = { self: 'import:self', inbody: 'import:inbody' };
const S = (sql, ...args) => ({ sql, args });
//   4字以下の ID は下4桁が全部になる＝何も出さない（関門②）
const mask = (cid) => (String(cid).length <= 4 ? '*' : '*' + String(cid).slice(-4));
const crPrefix = (rid) => `imp:${rid}:`;

const LATEST_VERIFIED = `SELECT freeze_id FROM body_freeze WHERE state = 'verified' ORDER BY started_at DESC LIMIT 1`;
//   書く瞬間の見張り（karte_guard の CHECK 違反で batch 全体を巻き戻す）
const G_JOB = (rid, claimedAt) => S(`INSERT INTO karte_guard (state) SELECT 1 WHERE NOT EXISTS (
    SELECT 1 FROM jobs WHERE request_id = ? AND status = 'running' AND claimed_at = ?)`, rid, claimedAt);
const G_FREEZE = (fz) => S(`INSERT INTO karte_guard (ready) SELECT 1 WHERE COALESCE((${LATEST_VERIFIED}), '') <> ?`, fz);
const G_MEMBERS = (js) => S(`INSERT INTO karte_guard (target) SELECT 1 WHERE EXISTS (
    SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (
      SELECT 1 FROM customers c WHERE c.customer_id = json_extract(j.value, '$.c') AND COALESCE(c.contract_status, '') <> '統合済み'))`, js);
const G_SAME_DAY = (js, fz) => S(`INSERT INTO karte_guard (rev) SELECT 1 WHERE EXISTS (
    SELECT 1 FROM json_each(?) j WHERE EXISTS (
      SELECT 1 FROM body_measurements m WHERE m.customer_id = json_extract(j.value, '$.c') AND m.measured_date = json_extract(j.value, '$.d')
        AND m.deleted_at IS NULL AND (m.origin = 'd1' OR (m.origin = 'sheet' AND m.origin_key LIKE ?))))`, js, fz + ':%');

/** 本文（表のファイル）を読む。外側は {v,salt,rows} だけ。違えば null */
export function parseImportFile(text) {
  let b;
  try { b = JSON.parse(text); } catch (_) { return null; }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const keys = Object.keys(b).sort().join(',');
  if (keys !== 'rows,salt,v') return null;
  if (b.v !== 1) return null;
  if (typeof b.salt !== 'string' || !/^[0-9a-f]{32,128}$/.test(b.salt)) return null;
  if (!Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > IMPORT_LIMITS.ROWS) return null;
  return b;
}

/** 1行ずつの判定（dry-run と commit で同じ）。DB を読むのは会員と既存の行だけ */
export async function planImport(env, rid, rows, nowMs) {
  const fzRow = await env.DB.prepare(LATEST_VERIFIED).first();
  const freezeId = fzRow ? String(fzRow.freeze_id) : '';
  const res = { rows: rows.length, ok: 0, skipped: {}, errors: {}, detail: [], members: [] };
  const note = (bucket, code, i, cid) => {
    res[bucket][code] = (res[bucket][code] || 0) + 1;
    if (res.detail.length < IMPORT_LIMITS.DETAIL) res.detail.push({ i, m: cid ? mask(cid) : null, r: code });
  };
  if (!freezeId) return { freezeId: '', res: { ...res, fatal: 'BODY_NOT_VERIFIED' }, insert: [] };

  //   形・範囲・日付（DB を読まない）
  const parsed = rows.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { i, err: 'BAD_ROW' };
    const c = typeof r.c === 'string' ? r.c.trim() : '';
    const d = typeof r.d === 'string' ? r.d : '';
    if (!c || c.length > 64 || !isRealDate(d) || !Object.prototype.hasOwnProperty.call(SOURCES, r.s)
        || r.w == null || r.w === '' || typeof r.w === 'boolean' || typeof r.f === 'boolean') return { i, c, err: 'BAD_ROW' };
    let v;
    try { v = readMeasureValues({ weight_kg: r.w, body_fat_pct: r.f }); } catch (_) { return { i, c, err: 'OUT_OF_RANGE' }; }
    if (v.weight_kg == null) return { i, c, err: 'BAD_ROW' };
    if (d < IMPORT_LIMITS.MIN_DATE) return { i, c, err: 'TOO_OLD' };
    if (!isPastOrToday(d, nowMs)) return { i, c, err: 'FUTURE' };
    return { i, c, d, s: SOURCES[r.s], w: v.weight_kg, f: v.body_fat_pct, l: v.lean_kg };
  });

  //   会員と既存の行（会員ごとに1回ずつ読む）
  const cids = [...new Set(parsed.filter((p) => !p.err).map((p) => p.c))];
  const member = {}, existing = {};
  for (const cid of cids) {
    const m = await env.DB.prepare(`SELECT contract_status FROM customers WHERE customer_id = ?`).bind(cid).first();
    member[cid] = !m ? 'NO_MEMBER' : (String(m.contract_status || '') === '統合済み' ? 'MERGED' : 'OK');
    if (member[cid] !== 'OK') continue;
    const ex = await env.DB.prepare(
      `SELECT measured_date, weight_kg, body_fat_pct FROM body_measurements
        WHERE customer_id = ? AND deleted_at IS NULL AND (origin = 'd1' OR (origin = 'sheet' AND origin_key LIKE ?))`
    ).bind(cid, freezeId + ':%').all();
    existing[cid] = {};
    for (const x of (ex.results || [])) (existing[cid][x.measured_date] = existing[cid][x.measured_date] || []).push(x);
  }

  //   表の中の重複（同じ会員・同じ日）
  const seen = {};
  const conflictKeys = new Set();
  for (const p of parsed) {
    if (p.err) continue;
    const k = p.c + '|' + p.d;
    if (seen[k] && (seen[k].w !== p.w || seen[k].f !== p.f || seen[k].s !== p.s)) conflictKeys.add(k);
    if (!seen[k]) seen[k] = p;
  }

  const insert = [];
  const perMember = {};
  const firstOf = {};
  for (const p of parsed) {
    if (p.err) { note('errors', p.err, p.i, p.c); continue; }
    if (member[p.c] !== 'OK') { note('errors', member[p.c], p.i, p.c); continue; }
    const k = p.c + '|' + p.d;
    if (conflictKeys.has(k)) { note('errors', 'FILE_CONFLICT', p.i, p.c); continue; }
    if (firstOf[k] != null) { note('skipped', 'FILE_DUP', p.i, p.c); continue; }
    firstOf[k] = p.i;
    const ex = (existing[p.c] || {})[p.d];
    if (ex && ex.length) {
      const same = ex.some((x) => Number(x.weight_kg) === p.w && (p.f == null || Number(x.body_fat_pct) === p.f));
      note('skipped', same ? 'DUP' : 'SAME_DAY', p.i, p.c);
      continue;
    }
    res.ok++;
    perMember[p.c] = (perMember[p.c] || 0) + 1;
    insert.push({ c: p.c, d: p.d, s: p.s, w: p.w, f: p.f, l: p.l, k: crPrefix(rid) + p.i });
  }
  res.members = Object.keys(perMember).map((cid) => ({ m: mask(cid), n: perMember[cid] }));
  return { freezeId, res, insert };
}

/** 取り込み。commit=false は判定だけ。返り値 { status, body } */
export async function runBodyImport(env, job, rows, commit, nowMs) {
  const { freezeId, res, insert } = await planImport(env, job.request_id, rows, nowMs);
  res.mode = commit ? 'commit' : 'dry';
  const errN = Object.values(res.errors).reduce((a, b) => a + b, 0);
  if (!commit) return dryOut(await saveDryResult(env, job, res), res);
  if (res.fatal) return { status: 409, body: { ok: false, code: res.fatal, result: res } };
  if (errN > 0) return { status: 422, body: { ok: false, code: 'HAS_ERRORS', result: res } };
  res.inserted = insert.length;
  const js = JSON.stringify(insert);
  const stmts = [
    G_FREEZE(freezeId),
    G_MEMBERS(js),
    G_SAME_DAY(js, freezeId),
    S(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, weight_kg, body_fat_pct, lean_kg,
                                      entered_by, client_req_id, created_at, updated_at, rev)
       SELECT json_extract(j.value, '$.c'), json_extract(j.value, '$.d'), json_extract(j.value, '$.s'), 'd1',
              json_extract(j.value, '$.w'), json_extract(j.value, '$.f'), json_extract(j.value, '$.l'),
              'import', json_extract(j.value, '$.k'), ?, ?, 1
         FROM json_each(?) j`, nowMs, nowMs, js),
  ];
  return commitWithJob(env, job, stmts, res, nowMs);
}

/** 取り消し：entered_by='import' かつ client_req_id が imp:<batch>: で始まる生きている d1 の行だけ */
export async function runBodyImportUndo(env, job, args, commit, nowMs) {
  const batch = String(args.batch || '');
  const pre = crPrefix(batch);
  const where = `entered_by = 'import' AND origin = 'd1' AND deleted_at IS NULL AND substr(client_req_id, 1, ?) = ?`;
  const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM body_measurements WHERE ${where}`).bind(pre.length, pre).first();
  const res = { mode: commit ? 'commit' : 'dry', target: Number((n && n.n) || 0) };
  if (!commit) return dryOut(await saveDryResult(env, job, res), res);
  res.undone = res.target;
  const stmts = [S(`UPDATE body_measurements SET deleted_at = ?, deleted_by = 'import-undo', rev = rev + 1, updated_at = ? WHERE ${where}`,
                   nowMs, nowMs, pre.length, pre)];
  return commitWithJob(env, job, stmts, res, nowMs);
}

//   write の無い依頼は commit できない＝dry-run で閉じる（待機の枠「同じ作業2つまで」を24時間ふさがない・関門②）。
//   write つきの依頼は commit のために pending のまま（結果の記録の失敗で判定の答えは変えない）。
//   ★閉じる更新が失敗・0件なら成功と言わない（関門② 再確認：枠をふさいだまま 200 を返さない）。返り値 true＝問題なし
async function saveDryResult(env, job, res) {
  let a = {};
  try { a = job.args ? JSON.parse(job.args) : {}; } catch (_) {}
  if (a && a.write === true) {
    try { await env.DB.prepare(`UPDATE jobs SET result = ? WHERE request_id = ? AND status = 'pending'`).bind(JSON.stringify(res), job.request_id).run(); } catch (_) {}
    return true;
  }
  try {
    const u = await env.DB.prepare(`UPDATE jobs SET status = 'done', finished_at = ?, result = ? WHERE request_id = ? AND status = 'pending'`)
      .bind(Date.now(), JSON.stringify(res), job.request_id).run();
    return !!(u && u.meta && u.meta.changes === 1);
  } catch (_) { return false; }
}
const dryOut = (closed, res) => (closed ? { status: 200, body: { ok: true, result: res } }
                                        : { status: 500, body: { ok: false, code: 'JOB_CLOSE_FAILED', result: res } });

//   pending → running を条件つきで取り、見張り（依頼をまだ自分が持っているか）＋本体＋完了を1つの batch で
async function commitWithJob(env, job, stmts, res, nowMs) {
  const rid = job.request_id;
  const claimedAt = nowMs;
  const upd = await env.DB.prepare(`UPDATE jobs SET status = 'running', claimed_at = ? WHERE request_id = ? AND status = 'pending'`)
    .bind(claimedAt, rid).run();
  if (!upd.meta || upd.meta.changes !== 1) return { status: 409, body: { ok: false, code: 'BUSY' } };
  const all = [G_JOB(rid, claimedAt), ...stmts,
    S(`UPDATE jobs SET status = 'done', finished_at = ?, result = ? WHERE request_id = ? AND status = 'running' AND claimed_at = ?`,
      nowMs, JSON.stringify(res), rid, claimedAt)];
  try {
    await env.DB.batch(all.map((x) => env.DB.prepare(x.sql).bind(...x.args)));
  } catch (e) {
    const g = guardOf(e);
    const code = !g ? 'INTERNAL'
      : g.code === 'BAD_STATE' ? 'JOB_LOST'
      : g.code === 'BODY_NOT_READY' ? 'BODY_NOT_VERIFIED'
      : g.code === 'NOT_FOUND' ? 'NO_MEMBER'
      : g.code === 'CONFLICT' ? 'SAME_DAY_RACE' : g.code;
    try {
      await env.DB.prepare(`UPDATE jobs SET status = 'pending', claimed_at = NULL, result = ? WHERE request_id = ? AND status = 'running' AND claimed_at = ?`)
        .bind(JSON.stringify({ mode: res.mode, rolledBack: code }), rid, claimedAt).run();
    } catch (_) {}
    try { console.error('[body-import] rolled back', code); } catch (_) {}
    return { status: g ? 409 : 500, body: { ok: false, code } };
  }
  return { status: 200, body: { ok: true, result: res } };
}
