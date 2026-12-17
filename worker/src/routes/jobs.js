// 作業の受け渡し（2026-09-29）
//
//   GASに新しい公開入口を作らずに、点検を実行してもらうための仕組み。
//   GASが1分ごとに「やることある？」と聞きに来る。こちらからGASは呼ばない。
//
//   登録・受け取り・報告 … 合言葉が要る（GASとGitHub Actionsだけ）
//   結果を読む            … ★読み取りの鍵（ヘッダ X-Job-Read-Key）が要る（2026-10-16）
//     それまでは「request_id を知っていること」が鍵だった。だが request_id を書く ops/job.json は
//     **一般公開のリポジトリ**にあり、誰でも番号が分かる。日次点検の結果には顧客の氏名が入る回があった。
//     いまは依頼のたびに CEO が手元で鍵を作り、公開するのは SHA-256（args._rk）だけ。
//     鍵の無い依頼の結果は返さない（状態だけ返す）。

import { runBodyImport, runBodyImportUndo, parseImportFile, IMPORT_LIMITS } from './body-import.js';

const OPS = new Set(['audit', 'verify', 'previewMerge', 'testConnection', 'pushAll', 'remaining', 'remainingAt', 'nudgePreview', 'quotaBuild',
                     'bodyImport', 'bodyImportUndo']);
//   Worker が自分で実行する作業（設計77）。GAS の claim には渡さない（GAS は知らない作業＝失敗で閉じてしまう）。
//   実行は POST /jobs/<id>/run（読み取りの鍵＋本文のハッシュ）だけ
const WORKER_OPS = new Set(['bodyImport', 'bodyImportUndo']);
const WORKER_OPS_SQL = [...WORKER_OPS].map((o) => `'${o}'`).join(', ');
// 写しを書き換える作業は点検と分ける（Codexの指摘）。二重起動も防ぐ。
// 書き込みを伴う作業。承認や記録の扱いが読み取り専用と変わる。
//   ★quotaBuild は args.write を付けたときだけ書く。付けなければ試すだけ。
//     「書くかもしれない」ものはここに入れておく（安全側）。
const WRITE_OPS = new Set(['pushAll', 'quotaBuild', 'bodyImport', 'bodyImportUndo']);
const WRITE_OPS_SQL = [...WRITE_OPS].map((o) => `'${o}'`).join(', ');

const MAX_RESULT = 60000;      // 返す文字数の上限。途中で切れたことが分かるようにする
const JOB_TTL_MS = 24 * 3600000;
const CLAIM_TIMEOUT_MS = 10 * 60000;   // 受け取ったまま10分報告が無ければ、落ちたとみなす

function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a || ''));
  const y = new TextEncoder().encode(String(b || ''));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
const json = (b, s = 200) => new Response(JSON.stringify(b), {
  status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const authed = (request, env) =>
  !!env.SHARED_SECRET && safeEqual(request.headers.get('X-Ingest-Secret') || '', env.SHARED_SECRET);

async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** GET /jobs/<request_id>（ヘッダ X-Job-Read-Key: <読み取りの鍵>）… 結果を読む
 *   ★鍵は URL に載せない（アクセスの記録・シェルの履歴に残る）。鍵は乱数24バイトの16進＝48桁だけ受け付ける */
export async function handleJobRead(request, env, requestId) {
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(requestId)) return json({ success: false, code: 'BAD_ID' }, 400);
  //   ★鍵の形を D1 より前に見る（2026-11-27・会社の決定0208 の別件）。鍵の無い・形の違う要求で D1 を読ませない
  //     （それまでは状態だけ返していたが、状態を読むにも D1 を1回引く＝外から無制限に D1 の読み取り枠を使えた）
  const k = request.headers.get('X-Job-Read-Key') || '';
  if (!/^[0-9a-f]{48}$/.test(k)) return json({ success: false, code: 'NO_READ_KEY' }, 403);
  const row = await env.DB.prepare(
    'SELECT request_id, op, status, enqueued_at, claimed_at, finished_at, result, error, read_key_hash FROM jobs WHERE request_id = ?'
  ).bind(requestId).first();
  if (!row) return json({ success: false, code: 'NOT_FOUND' }, 404);
  //   ★鍵が合うときだけ結果を返す。鍵の無い依頼（古い形）・鍵が違う・鍵が無いは、状態だけ（結果と理由は返さない）
  const okKey = !!row.read_key_hash && /^[0-9a-f]{64}$/.test(row.read_key_hash)
    && safeEqual(await sha256hex(k), row.read_key_hash);
  const job = { request_id: row.request_id, op: row.op, status: row.status, enqueued_at: row.enqueued_at,
                claimed_at: row.claimed_at, finished_at: row.finished_at,
                result: okKey ? row.result : null, error: okKey ? row.error : null };
  if (!okKey) job.withheld = row.read_key_hash ? 'BAD_KEY' : 'NO_READ_KEY';
  return json({ success: true, job });
}

/** POST /jobs … 合言葉が要る。登録・受け取り・報告 */
export async function handleJobs(request, env) {
  try {
    if (!env.SHARED_SECRET) return json({ success: false, code: 'SECRET_NOT_SET' }, 503);
    if (!authed(request, env)) return json({ success: false, code: 'FORBIDDEN' }, 403);

    let body;
    try { body = await request.json(); } catch (_) { return json({ success: false, code: 'BAD_JSON' }, 400); }
    const action = String(body.action || '');

    // ---- 登録（GitHub Actions が行う）----
    if (action === 'enqueue') {
      const id = String(body.requestId || '');
      if (!/^[A-Za-z0-9_-]{24,64}$/.test(id)) return json({ success: false, code: 'BAD_ID' }, 400);
      const op = String(body.op || '');
      if (!OPS.has(op)) return json({ success: false, code: 'UNKNOWN_OP' }, 400);
      //   ★読み取りの鍵のハッシュ（args._rk）を取り出して別の列に置き、GAS に渡す args からは外す
      //   ★鍵の無い依頼は受け付けない（関門②・Codex）。受け付けると実行はされるのに結果を誰も読めず、
      //     依頼した側は「結果は読めます」の表示のまま待つ＝黙って失敗する。断れば Actions が赤くなる
      let a0 = body.args;
      const rk = (a0 && typeof a0 === 'object' && !Array.isArray(a0) && typeof a0._rk === 'string'
                  && /^[0-9a-f]{64}$/.test(a0._rk)) ? a0._rk : null;
      if (!rk) return json({ success: false, code: 'NO_READ_KEY' }, 400);
      a0 = Object.assign({}, a0); delete a0._rk;
      //   Worker の作業は args の形を登録で確かめる（形が違えば Actions が赤くなる）。write は真偽値だけ
      if (WORKER_OPS.has(op)) {
        const keys = Object.keys(a0).sort().join(',');
        const wOk = a0.write === undefined || typeof a0.write === 'boolean';
        const okShape = op === 'bodyImport'
          ? (/^[0-9a-f]{64}$/.test(String(a0.dh || '')) && (keys === 'dh' || keys === 'dh,write'))
          : (/^[A-Za-z0-9_-]{24,64}$/.test(String(a0.batch || '')) && (keys === 'batch' || keys === 'batch,write'));
        if (!okShape || !wOk) return json({ success: false, code: 'BAD_ARGS' }, 400);
      }
      const args = a0 == null ? null : JSON.stringify(a0).slice(0, 2000);

      // 同じ作業が待機中なら増やさない（押し過ぎで詰まらせない）
      const pending = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM jobs WHERE op = ? AND status IN ('pending','running')"
      ).bind(op).first();
      if (pending && pending.n >= 2) return json({ success: false, code: 'TOO_MANY_PENDING' }, 429);

      await env.DB.prepare(
        `INSERT INTO jobs (request_id, op, args, status, enqueued_at, read_key_hash) VALUES (?, ?, ?, 'pending', ?, ?)
         ON CONFLICT(request_id) DO NOTHING`
      ).bind(id, op, args, Date.now(), rk).run();
      return json({ success: true, requestId: id, op });
    }

    // ---- 疎通の確認だけ（仕事は取らない）----
    //   設定が正しいかを確かめるために使う。claim を使うと仕事を1つ取って
    //   捨ててしまう（2026-09-29 実際にやってしまった）。
    if (action === 'ping') return json({ success: true, pong: true });

    // ---- 受け取り（GASが1分ごとに聞きに来る）----
    if (action === 'claim') {
      const now = Date.now();
      // 受け取ったまま落ちた作業を戻す
      //   ★書き込みを伴う作業（WRITE_OPS）は戻さず失敗で閉じる（2026-12-15）。
      //     GAS の実行が切れた（または10分を超えてまだ動いている）作業をもう一度渡すと、
      //     ①まだ動いている1回目と2回目が同時に書く ②2回目の結果（例：取り込みの RUN_BUSY）が
      //     1回目の結果を上書きし、続きの手がかりが消える（2026-12-14 の quotaBuild {resv:export} で起きた）。
      //     書き込みの作業はやり直すかを人が決める（同じ依頼を出し直す）。読み取りの作業は今どおり戻す。
      await env.DB.prepare(
        `UPDATE jobs SET status = 'failed', finished_at = ?, error = 'CLAIM_TIMEOUT'
          WHERE status = 'running' AND claimed_at < ? AND op IN (${WRITE_OPS_SQL})`
      ).bind(now, now - CLAIM_TIMEOUT_MS).run();
      await env.DB.prepare(
        `UPDATE jobs SET status = 'pending', claimed_at = NULL WHERE status = 'running' AND claimed_at < ? AND op NOT IN (${WRITE_OPS_SQL})`
      ).bind(now - CLAIM_TIMEOUT_MS).run();

      const row = await env.DB.prepare(
        `SELECT request_id, op, args FROM jobs WHERE op NOT IN (${WORKER_OPS_SQL}) AND status = 'pending' ORDER BY enqueued_at LIMIT 1`
      ).first();
      if (!row) return json({ success: true, job: null });

      // 取り合いにならないよう、pendingのままのものだけを running にする
      const upd = await env.DB.prepare(
        "UPDATE jobs SET status = 'running', claimed_at = ? WHERE request_id = ? AND status = 'pending'"
      ).bind(now, row.request_id).run();
      if (!upd.meta || upd.meta.changes !== 1) return json({ success: true, job: null });

      return json({ success: true, job: {
        requestId: row.request_id, op: row.op,
        args: row.args ? JSON.parse(row.args) : null,
        isWrite: WRITE_OPS.has(row.op),
      } });
    }

    // ---- 報告（GASが結果を返す）----
    if (action === 'report') {
      const id = String(body.requestId || '');
      if (!/^[A-Za-z0-9_-]{24,64}$/.test(id)) return json({ success: false, code: 'BAD_ID' }, 400);
      const okFlag = body.ok === true;
      let result = String(body.result == null ? '' : body.result);
      let truncated = false;
      if (result.length > MAX_RESULT) { result = result.slice(0, MAX_RESULT); truncated = true; }
      const err = body.error == null ? null : String(body.error).slice(0, 1000);
      //   ★10分を超えて動いていた書き込みの作業（CLAIM_TIMEOUT で閉じたもの）の報告も受ける（2026-12-15）。
      //     やり直してはいないので、遅れて届いた1回目の結果が唯一の結果（続きの手がかりを失わない）

      await env.DB.prepare(
        `UPDATE jobs SET status = ?, finished_at = ?, result = ?, error = ?
          WHERE request_id = ? AND (status = 'running' OR (status = 'failed' AND error = 'CLAIM_TIMEOUT' AND result IS NULL))`
      ).bind(okFlag ? 'done' : 'failed', Date.now(),
             result + (truncated ? '\n…（長すぎるため途中で切りました）' : ''), err, id).run();
      return json({ success: true, truncated });
    }

    // ---- 片付け ----
    if (action === 'cleanup') {
      const del = await env.DB.prepare('DELETE FROM jobs WHERE enqueued_at < ?')
        .bind(Date.now() - JOB_TTL_MS).run();
      return json({ success: true, removed: (del.meta && del.meta.changes) || 0 });
    }

    return json({ success: false, code: 'UNKNOWN_ACTION' }, 400);
  } catch (e) {
    return json({ success: false, code: 'INTERNAL', detail: String((e && e.message) || e).slice(0, 300) }, 500);
  }
}

/** POST /jobs/<request_id>/run（設計77）… Worker が自分で実行する作業（bodyImport・bodyImportUndo）
 *   ヘッダ X-Job-Read-Key（登録した _rk の元の鍵）。本文＝表のファイル（bodyImport）・空（Undo）。?commit=1 のときだけ書く
 *   ★順序：ID の形 → 本文の大きさ → 鍵の形 → ここで初めて D1 → 鍵のハッシュ（定数時間）→ 本文のハッシュ */
export async function handleJobRun(request, env, requestId) {
  try {
    if (!/^[A-Za-z0-9_-]{24,64}$/.test(requestId)) return json({ success: false, code: 'BAD_ID' }, 400);
    const cl = request.headers.get('Content-Length');
    if (cl != null && !(/^\d+$/.test(cl) && Number(cl) <= IMPORT_LIMITS.BYTES)) return json({ success: false, code: 'TOO_LARGE' }, 413);
    const k = request.headers.get('X-Job-Read-Key') || '';
    if (!/^[0-9a-f]{48}$/.test(k)) return json({ success: false, code: 'NO_READ_KEY' }, 403);
    const row = await env.DB.prepare('SELECT request_id, op, args, status, result, read_key_hash FROM jobs WHERE request_id = ?').bind(requestId).first();
    //   無い・鍵が違う・Worker の作業でない は同じ答え（どれなのかを外に教えない）
    if (!row || !WORKER_OPS.has(row.op) || !row.read_key_hash || !/^[0-9a-f]{64}$/.test(row.read_key_hash)
        || !safeEqual(await sha256hex(k), row.read_key_hash)) return json({ success: false, code: 'FORBIDDEN' }, 403);
    //   本文は上限つきで読む（Content-Length が無い・偽りでも 64KB を超えたら読むのをやめる・関門②）
    const buf = await readCapped(request, IMPORT_LIMITS.BYTES);
    if (!buf) return json({ success: false, code: 'TOO_LARGE' }, 413);
    let args;
    try { args = row.args ? JSON.parse(row.args) : {}; } catch (_) { args = null; }
    if (!args || typeof args !== 'object') return json({ success: false, code: 'BAD_ARGS' }, 400);
    const commit = new URL(request.url).searchParams.get('commit') === '1';
    if (commit && args.write !== true) return json({ success: false, code: 'WRITE_NOT_ALLOWED' }, 403);
    if (row.status === 'done') return json({ success: false, code: 'ALREADY_DONE', result: safeJson(row.result) }, 409);
    if (row.status !== 'pending') return json({ success: false, code: 'BUSY' }, 409);
    const now = Date.now();
    let r;
    if (row.op === 'bodyImport') {
      //   本文のバイト列そのもののハッシュ＝オーナーがマージした job.json の dh と同じ表だけを受ける
      const bytes = new Uint8Array(buf);
      const d = await crypto.subtle.digest('SHA-256', bytes);
      const dh = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
      if (!safeEqual(dh, String(args.dh || ''))) return json({ success: false, code: 'HASH_MISMATCH' }, 403);
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (_) { return json({ success: false, code: 'BAD_FILE' }, 400); }
      const file = parseImportFile(text);
      if (!file) return json({ success: false, code: 'BAD_FILE' }, 400);
      r = await runBodyImport(env, row, file.rows, commit, now);
    } else {
      if (buf.byteLength !== 0) return json({ success: false, code: 'BAD_FILE' }, 400);
      r = await runBodyImportUndo(env, row, args, commit, now);
    }
    return json({ success: r.body.ok === true, ...r.body }, r.status);
  } catch (e) {
    //   ★例外の文に表の中身が混ざりうる＝固定の語だけ返す
    try { console.error('[jobs/run] failed'); } catch (_) {}
    return json({ success: false, code: 'INTERNAL' }, 500);
  }
}
async function readCapped(request, max) {
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { await reader.cancel(); } catch (_) {} return null; }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out.buffer;
}
function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } }

export const _forTest = { OPS, WRITE_OPS, WORKER_OPS, MAX_RESULT };
