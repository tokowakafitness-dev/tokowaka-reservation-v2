// 契約から「枠」を作り、D1へ書く（段階3-a の土台）
//
//   設計：ops/design/04-booking-to-d1.md 第3版 第3節
//
//   ★何をするところか
//     monthly_quota（会員×月）と ticket_packs（買った単位）の**行を用意する**。
//     引当のINSERTはこの行を親として見るので、行が無い月は予約が作れない（fail-closed）。
//
//   ★何をしないところか
//     `used`（使った数）には触れない。動かすのはトリガーだけ、が設計の不変条件。
//     残数の計算もしない。既存の allocate.js の結果を読み替えるだけ。
//
//   ★まだ誰も使わない
//     この段階では、作った枠を読む処理は無い。GASが正本のまま動いている。
//     ここで作るのは「本番の実データで、枠が正しく作れるか」を確かめるための土台。

import { loadCalcInput, calcSourceNow } from '../calc.js';
import { buildQuotaForCustomer, quotaUpsertStatements, clearGenerationStatements } from '../lib/quota-build.js';
import { buildAllocationsForCustomer, allocationInsertStatements } from '../lib/alloc-build.js';
import { readSyncVersion, markBuiltStatement, overageJson } from '../lib/sync-version.js';
import { FRESH_SQL, NOT_FRESH_SQL, freshSqlFor } from '../lib/fresh.js';   // ★新しさの定義は1か所（設計20）
import { _lbPackPrefix } from '../allocate.js';
import { closedSqlFor } from '../lib/write-covers.js';
import { guard } from '../lib/booking-guard.js';   // 設計45・I79（見張り）

/** 'YYYY-MM' を1つ進める */
function nextMonthKey(monthKey) {
  const [y, m] = String(monthKey).split('-').map(Number);
  return m >= 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** いまの月（JST） */
//   ★前借り・作った時点の月の監視（設計22）。いまの世代かつ新しいと名乗れる会員の行だけを数える。
//     invariantBroken：used + lent > quota（計算上は起きない＝carryForward ≤ base − baseUsed。実装の誤り・手作業の破損を拾う目）
//     lent が NULL の行は lentMissing に入れ、算術の異常とは分ける。
export const LENT_ASOF_SQL = `SELECT
     SUM(CASE WHEN q.coverage = 'limited' AND q.lent IS NULL THEN 1 ELSE 0 END) AS lentMissing,
     SUM(CASE WHEN q.as_of_month IS NULL OR q.as_of_month <> ? THEN 1 ELSE 0 END) AS asOfStale,
     SUM(CASE WHEN q.lent IS NOT NULL AND q.used + q.lent > q.quota THEN 1 ELSE 0 END) AS invariantBroken,
     COUNT(*) AS n
     FROM monthly_quota q JOIN customer_sync_version v
       ON v.customer_id = q.customer_id AND q.built_version = v.built_version
    WHERE ${freshSqlFor('v')}`;

function nowMonthKeyJst(ms) {
  const d = new Date(ms + 9 * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * 枠を作る（または作れるかを試す）。
 *
 *   GET/POST /quota/build?dry=1&from=2026-10&to=2026-11&customer=C123
 *
 *   dry=1（既定）… **書かない。** 何件作られるか、どこで止まるかだけを返す
 *   dry=0        … 実際に D1 へ書く
 *
 *   customer を指定しなければ、計算入力に載っている全員を対象にする。
 */
export async function buildQuota(request, env) {
  const deny = requireSecret(request, env);
  if (deny) return deny;
  const url = new URL(request.url);
  const dry = url.searchParams.get('dry') !== '0';          // ★既定は書かない
  const only = (url.searchParams.get('customer') || '').trim();
  const now = Date.now();
  const from = (url.searchParams.get('from') || nowMonthKeyJst(now)).trim();
  const to = (url.searchParams.get('to') || nextMonthKey(from)).trim();
  const carryRate = Number(url.searchParams.get('rate') || '') || 1 / 3;
  // ★一度に処理する人数を区切る（2026-10-07・Codex関門②の指摘）。
  //   会員1人につき loadCalcInput が5本のクエリを投げる。全員を一気に回すと
  //   Workerのサブリクエスト上限（50）に当たる。
  //
  //   数え方：選択1 ＋ 会員数×5（読み取り）＋ 会員数（書き込み）
  //     5名 → 1 + 25 + 5 = 31   ← 既定。余裕がある
  //     8名 → 1 + 40 + 8 = 49   ← 上限。ここを超えさせない
  //   最初は既定10・上限25にしていたが、10名で61回になり超過する。数え間違いだった。
  //
  //   ★途中で止まったら、同じ after からもう一度呼ぶ。
  //     枠の書き込みは UPSERT なので、同じ会員を二度処理しても結果は変わらない
  //     （used には触れないので、使った数も壊れない）。
  //     失敗したページは next を返さないので、呼ぶ側は**直前に渡した after** を覚えておく。
  const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') || 5) || 5, 8));
  const after = (url.searchParams.get('after') || '').trim();
  // 引当も作るか。枠だけ作っても used は0のままなので、移行では両方要る。
  //   ただし「枠だけ作り直したい」場面もあるので、別の指定にしておく。
  const withAlloc = url.searchParams.get('alloc') === '1';
  //   ★書くなら引当も作る（2026-10-09・設計13・関門①の3周目）。
  //     枠だけ作り直すと used が古いまま。その状態に「いまの世代」の印を付けると、
  //     読む側が古い used で残数を出す＝顧客に誤った残数が出る。
  //     「枠だけ見たい」は dry-run で足りる。
  if (!dry && !withAlloc) {
    return json({ ok: false, code: 'ALLOC_REQUIRED',
                  detail: '書き込むときは alloc=1 も必要です（枠だけ作り直すと used が古いままになります）' }, 400);
  }

  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) {
    return json({ ok: false, reason: 'BAD_RANGE', from, to }, 400);
  }
  // ★範囲の決め方（2026-10-07・実測で分かったこと）
  //
  //   from は「予約台帳が記録を持ち始めた月」より前に広げてはいけない。
  //   計算側はその下限より前を数えない（棚卸しで引き継いでいる）ので**枠を作らない**。
  //   一方で割当器の perSession には、その月の予約が現れることがある。
  //   広げると「枠0行なのに引当1件」になり、親の無い引当として弾かれる。
  //     実測：2026-01〜08 を指定 → 枠0行・引当1件・超過4件
  //           2026-09〜12 を指定 → 枠74行・引当275件・超過2件（こちらが正しい）
  //
  //   to は「予約が入りうる先」まで。25日以降は翌月が開き、固定枠の自動予約も
  //   翌月ぶんを作るので、当月＋2か月ほど見ておく。
  //
  //   広すぎる範囲を指定しても、親の無い引当は NO_QUOTA_ROW で捕まり、
  //   その会員は書かずに報告される（黙って壊れることはない）。
  //   ただし**毎回その報告が出る**ので、範囲は根拠を持って指定すること。

  // 対象の会員を決める。計算入力（契約）に載っている人だけ。
  //   customer_id の順に並べ、limit 件ずつ。after より後ろから続ける。
  let ids;
  if (only) {
    ids = [only];
  } else {
    const r = await env.DB.prepare(
      `SELECT DISTINCT customer_id FROM calc_contract_rows
        WHERE customer_id > ? ORDER BY customer_id LIMIT ?`
    ).bind(after, limit).all();
    ids = (r.results || []).map((x) => String(x.customer_id)).filter(Boolean);
  }

  const summary = {
    ok: true, dry, from, to, customers: ids.length,
    // 続きがあるときだけ次の印を返す。呼ぶ側はこれが無くなるまで繰り返す。
    //   ★done になったあと、もう一周する。
    //     処理している間に customer_id が after より小さい会員が増えると取りこぼす
    //     （契約が新しく入るのは通常めったに無いが、取りこぼすと枠が無い＝予約できない）。
    //     after を空にしてもう一度流せば、UPSERT なので重複の害は無い。
    next: null, done: false,
    retryFrom: after,   // このページが失敗したら、ここからやり直す
    monthlyRows: 0, packRows: 0, allocRows: 0, overflow: 0, wrote: 0, blocked: 0, withAlloc,
    marked: 0,         // 世代を書こうとした会員の数（実際に印が残ったかは syncVersion で見る）
    skipped: [],       // 計算入力が揃っていない会員（理由つき）
    issues: [],        // 枠を作れなかった月・パック（理由つき）
  };

  //   ★設計105 §2-2：予約の入力は truth に従う。truth=d1 の間は書かない（書くのは版を進めて見張る /quota/rebuild と確定だけ・dry は通す）
  const calcSrc = await calcSourceNow(env);
  if (!calcSrc) return json({ ok: false, code: 'TRUTH_UNKNOWN' }, 503);
  if (calcSrc === 'd1' && !dry) return json({ ok: false, code: 'TRUTH_IS_D1' }, 409);
  for (const cid of ids) {
    // ★世代は**入力を読む前**に取る（2026-10-09・段階3-b 手順1）。
    //   読んだあと・書くまでの間に押し出しが来たら、source_version が進んで
    //   built_version が追いつかない＝「作り直しが古い」と正しく判定される。
    //   逆に読んだあとに取ると、途中で来た変更を取り込んだことにしてしまう。
    const ver0 = await readSyncVersion(env, cid);
    const input = await loadCalcInput(env, cid, { source: calcSrc });
    if (!input.ok) {
      // ★計算入力が揃っていなければ枠を作らない。
      //   古い契約で枠を作ると、そこから作られる引当も残数もずれる。
      summary.skipped.push({ customerId: mask(cid), reason: input.reason });
      continue;
    }

    //   ★1名分の計算は computeCustomerBuild に切り出した（2026-10-20・設計20）。
    //     /quota/rebuild も同じ関数を通る＝同じ入力なら同じ答え・同じ文になる。
    const cb = computeCustomerBuild(cid, input, { from, to, now, carryRate, withAlloc });
    const built = cb.built;
    const allocStmts = cb.allocStmts;
    const allocIssues = cb.allocIssues;
    summary.monthlyRows += built.monthly.length;
    summary.packRows += built.packs.length;
    for (const is of built.issues) summary.issues.push({ ...is, customerId: mask(is.customerId) });
    if (cb.al) {
      summary.allocRows += cb.al.rows.length;
      summary.overflow += cb.al.skippedUnallocated;
      for (const is of cb.al.issues) summary.issues.push({ ...is, customerId: mask(is.customerId), at: 'alloc' });
    }

    // ★問題が1件でもあれば、この会員は何も書かない（2026-10-07・Codex関門②）。
    //   それまでは「問題として記録しつつ、そのまま書き込む」作りだった。
    //   記録しても書いてしまえば、壊れた値が本番に入る。たとえば：
    //     OPENING_PACK_UNRESOLVED → opening_used が 0 のまま入る
    //       ＝移行前に使ったチケットが復活し、**使えないチケットが使えるようになる**
    //     OPENING_OVER_TOTAL      → 買った枚数で止めた値が入る（実態と違う）
    //   問題を見つけたら止める。報告だけして書くのは、見つけていないのと変わらない。
    //   枠の問題（棚卸しが解決できない等）も、引当の問題（親が無い等）も、どちらも止める。
    if (!dry && (built.issues.length || allocIssues.length)) {
      summary.blocked = (summary.blocked || 0) + 1;
      continue;   // この会員は飛ばす（枠も引当も書かない）
    }

    if (!dry) {
      //   ★この会員の「いまの世代の印」を先に外す（設計13）。
      //     built_version には source_version をそのまま使うので、入力が変わらないまま
      //     作り直すと同じ番号を使い回す。すると前回の範囲の行が「いまの世代」のまま
      //     残り、件数の検査が永久に通らない。
      //     行は消さない・used に触れない・外部キーにも影響しない。
      //     同じ batch なので、途中で失敗すれば印を外したことも無かったことになる。
      //   ★設計105 §2-2：読んだときの truth（ledger）のまま書く。切り替えが間に入れば batch ごと戻る（関門② 再レビュー 指摘1）
      const stmts = [{ sql: guard('truth', `IFNULL((SELECT truth FROM booking_meta WHERE id = 1), 'ledger') IS NOT 'ledger'`), args: [] }]
        .concat(clearGenerationStatements(cid))
        .concat(quotaUpsertStatements(built, now, ver0.sourceVersion))
        .concat(allocStmts);
      // ★作り直したことを世代に書く（2026-10-09・段階3-b 手順1）。
      //   枠と引当を**同じ呼び出しで**作ったときだけ書く。
      //   枠だけ作り直した状態（withAlloc=0）は used が古いので、
      //   これを「新しい」と記録するとD1から誤った残数を答える。
      //   ★行の書き込みと同じ batch に入れる。片方だけ通ることを無くす。
      if (withAlloc) {
        //   ★書いた行数も一緒に記録する（枠とパックを別々に）。
        //     読む側は、読めた行数がこれと一致しないときだけ答えない。
        //     行に世代を書き忘れたとき「契約なし」と答えてしまう穴を塞ぐ。
        const mk = markBuiltStatement(cid, ver0.sourceVersion, now, {
          quotaRows: built.monthly.length, packRows: built.packs.length,
          //   ★どの範囲で作ったかも残す。照合が主キーの集合を突き合わせるのに要る
          //     （範囲は会員ごと・実行ごとに違うので、あとから推測できない）。
          fromMonth: from, toMonth: to,
          //   ★支払い待ち（設計27）。チケットだけの会員は枠の行が無いので、ここにしか残らない
          overageJson: overageJson(cb.al, nowMonthKeyJst(now), from, to),
        });
        stmts.push({ sql: mk.sql, args: mk.args });
      }
      if (stmts.length) {
        try {
          await env.DB.batch(stmts.map((s) => env.DB.prepare(s.sql).bind(...s.args)));
          summary.wrote += stmts.length - 1;   // 頭の truth の見張り（何も書かない文）は数えない
          //   ★書けてから数える。失敗したら何も書かれていない（batchは原子的）ので、
          //     先に数えると「作り直した会員の数」が実際より多く見える。
          if (withAlloc) summary.marked = (summary.marked || 0) + 1;

          //   ★「作り直しが取り込んだ世代」が実際に印として残ったかは、ここでは分からない。
          //     markBuiltStatement が batch の中で判定して 0 に落とすこともある
          //     （自分が書いている間に入力が来た／古い方だった場合）。
          //     残った結果は quotaStatus の syncVersion（fresh/stale）で見る。
        } catch (e) {
          // ★どの会員で、何が起きたかを返す（2026-10-07）。
          //   ここで黙って500を返すと、呼ぶ側には「error code 1101」しか届かず、
          //   原因に辿り着けない。会員と理由を持って帰る。
          //   バッチは原子的なので、この会員ぶんは何も書かれていない。
          summary.ok = false;
          summary.failedAt = { customerId: mask(cid), after,
                               detail: String((e && e.message) || e).slice(0, 300) };
          summary.done = false;
          summary.next = null;
          return json(summary, 200);   // 200で返す。中身を読んでもらうため
        }
      }
    }
  }

  // 続きの印。1人指定のときは区切らない。
  if (!only) {
    summary.next = (ids.length === limit) ? ids[ids.length - 1] : null;
    summary.done = (summary.next === null);
  } else {
    summary.done = true;
  }

  // ★氏名は出さない。顧客IDも下4桁だけ。
  //   この窓口は合言葉で守るが、結果が記録に残る経路もあるため、出す側で絞る。
  return json(summary);
}

/** いま入っている枠を数えるだけ（確かめ用） */
export async function quotaStatus(request, env) {
  const deny = requireSecret(request, env);
  if (deny) return deny;

  //   ★shadow の心拍はここに相乗りさせる（新しいルートを足さない）。
  //     GAS側の許可一覧は私が編集できないので、既存の窓口へ寄せる方針に合わせる。
  const u = new URL(request.url);
  //   ★shadow を毎日まとめて取る（設計19）。GAS が写しを送った後に呼ぶ。合言葉で守られた内部の窓口
  if (u.searchParams.get('sweep') === '1') {
    const { runSweep } = await import('../lib/shadow-sweep.js');
    return json(await runSweep(env, {
      limit: u.searchParams.get('limit'), after: u.searchParams.get('after') || '',
      only: u.searchParams.get('only') || '', skip: u.searchParams.get('skip') || '',
    }));
  }
  //   ★保全部隊が最後に読んだ時刻（squad_quiet・会社の決定0208）。日次点検が1日1回読む。時刻と真偽だけ
  if (u.searchParams.get('squad') === '1') {
    const { squadQuietStatus } = await import('./squad.js');
    try { return json(await squadQuietStatus(env, Date.now())); }
    catch (_) { return json({ ok: false, reason: 'DB_UNAVAILABLE' }, 503); }
  }
  //   ★公式 LINE の受け口（設計72）の数と状態。日次点検（GAS dailyHealthCheck の line_webhook）が読む。数・真偽値・分単位の時刻だけ
  if (u.searchParams.get('linewh') === '1') {
    const { lineWhStatus } = await import('./line-webhook.js');
    try { return json(await lineWhStatus(env, Date.now())); }
    catch (_) { return json({ ok: false, reason: 'DB_UNAVAILABLE' }, 503); }
  }
  //   ★トレーナーの数値（設計84）の前日の数・件数の鮮度・答え合わせの差。日次点検（GAS dailyHealthCheck「数値」）が1日1回読む。数と時刻だけ・名前なし
  if (u.searchParams.get('numbers') === '1') {
    const { numbersStatus } = await import('./numbers.js');
    try { return json(await numbersStatus(env, Date.now())); }
    catch (_) { return json({ ok: false, reason: 'DB_UNAVAILABLE' }, 503); }
  }
  //   ★体験の記録の写し（設計90）：表の形・心拍・行の数。日次点検（GAS dailyHealthCheck「体験の記録」）が読む
  if (u.searchParams.get('trial') === '1') {
    const { trialStatus } = await import('./trial.js');
    try { return json(await trialStatus(env, Date.now())); }
    catch (_) { return json({ ok: false, reason: 'DB_UNAVAILABLE' }, 503); }
  }
  //   ★設計92 ライトコース：会員の枠の選び分けで倒れた回数と母数（light_stat）。日次点検（GAS dailyHealthCheck「ライト」）が読む。数と鍵だけ・名前なし
  if (u.searchParams.get('light') === '1') {
    const { readLightStat } = await import('../lib/light-slots.js');
    try { return json({ ok: true, days: await readLightStat(env, Date.now()) }); }
    catch (_) { return json({ ok: false, reason: 'DB_UNAVAILABLE' }, 503); }
  }
  //   ★設計111 今日のまとめの LINE：直近3日の state×reason の数（日次点検 GAS「まとめのLINE」が読む）。数と鍵だけ・顧客ID なし
  if (u.searchParams.get('summary') === '1') {
    const { summaryStatus } = await import('../lib/session-summary.js');
    try { return json(await summaryStatus(env, Date.now())); }
    catch (_) { return json({ ok: false, reason: 'DB_UNAVAILABLE' }, 503); }
  }
  //   ★設計113 タスク連携：モード・最後の見回り・前日の通知の state×reason・届かない人・担当なし等の数（日次点検 GAS「タスク」が読む）。数と鍵だけ・名前なし
  //     &w0=1 で上限を決めるための数（W0：在籍トレーナー数・既存のタスク数・LINE の今月の通数と枠）
  if (u.searchParams.get('taskhub') === '1') {
    const { taskHubStatus } = await import('./task-hub.js');
    try { return json(await taskHubStatus(env, Date.now(), { w0: u.searchParams.get('w0') === '1' })); }
    catch (_) { return json({ ok: false, reason: 'DB_UNAVAILABLE' }, 503); }
  }
  //   ★カルテの AI 振り分け（設計39）の前日の記録。日次点検（GAS dailyHealthCheck）が1日1回読む。数だけ・名前なし
  if (u.searchParams.get('karteai') === '1') {
    const { buildKarteAiHealth } = await import('../lib/karte-ai-health.js');
    return json(await buildKarteAiHealth(env, Date.now()));
  }
  const sh = u.searchParams.get('shadow');
  if (sh) {
    const { buildShadowStatus } = await import('../lib/shadow-status.js');
    return json(await buildShadowStatus(env, {
      day: u.searchParams.get('day') || undefined,
      from: u.searchParams.get('from') || undefined,
      preflightOnly: sh === 'preflight',
    }));
  }
  const [m, p, cov] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n, SUM(used) AS used FROM monthly_quota').first(),
    env.DB.prepare('SELECT COUNT(*) AS n, SUM(used) AS used FROM ticket_packs').first(),
    // ★契約の覆い方の内訳（2026-10-07）。unlimited が1件でもあれば、
    //   「頻度欄が空の月額契約」が実在するということ。オーナーの判断の材料になる。
    //   NULL（coverage が入っていない行）も数える＝作り直しの取り残しに気づける。
    env.DB.prepare(
      `SELECT COALESCE(coverage, '(未設定)') AS c, COUNT(*) AS n
         FROM monthly_quota GROUP BY COALESCE(coverage, '(未設定)')`
    ).all(),
  ]);
  const coverage = {};
  for (const r of (cov.results || [])) coverage[String(r.c)] = Number(r.n || 0);

  //   ★3-b で足した2列が入っているかを数える（2026-10-09）。
  //     base_freq が NULL の行は「まだ作り直していない」。その行から繰越を作ると
  //     quota 全部を繰越として見せてしまう。読み取りをD1へ向ける前に0件にする。
  //     overage は「支払い待ち」。合計を出して、画面に出す前に実数を確かめられるようにする。
  const b3 = await env.DB.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN base_freq IS NULL THEN 1 ELSE 0 END) AS noFreq,
            SUM(COALESCE(overage, 0)) AS ovSum,
            SUM(CASE WHEN COALESCE(overage, 0) > 0 THEN 1 ELSE 0 END) AS ovRows
       FROM monthly_quota`
  ).first();
  const stage3b = {
    rows: Number(b3?.n || 0),
    baseFreqMissing: Number(b3?.noFreq || 0),   // ★0でなければ作り直しが要る
    overageSessions: Number(b3?.ovSum || 0),    // 支払い待ちの件数（全月の合計）
    overageMonths: Number(b3?.ovRows || 0),     // それが出ている月の数
  };

  //   ★会員ごとの世代の入り具合（2026-10-09・段階3-b 手順1）。
  //     3-b で顧客に答えてよいかの判定に使う。表がまだ無い（migration 未適用）
  //     場合もあるので、読めなければ「無い」と返す（落とさない）。
  //       total   行がある会員の数
  //       fresh   source === built（D1から答えてよい）
  //       stale   source > built（作り直しが追いついていない＝写しへ落とす）
  //       ahead   built > source（★あってはならない。巻き戻しかバグの印）
  //       noBuilt built が 0（まだ一度も作り直していない）
  let syncVersion = { table: 'missing' };
  try {
    const sv = await env.DB.prepare(
      `SELECT COUNT(*) AS n,
              SUM(CASE WHEN ${FRESH_SQL} THEN 1 ELSE 0 END) AS fresh,
              SUM(CASE WHEN source_version > built_version THEN 1 ELSE 0 END) AS stale,
              SUM(CASE WHEN built_version > source_version THEN 1 ELSE 0 END) AS ahead,
              SUM(CASE WHEN built_version = 0 THEN 1 ELSE 0 END) AS noBuilt
         FROM customer_sync_version`
    ).first();
    syncVersion = {
      table: 'ok',
      total: Number(sv?.n || 0),
      fresh: Number(sv?.fresh || 0),
      stale: Number(sv?.stale || 0),
      ahead: Number(sv?.ahead || 0),
      noBuilt: Number(sv?.noBuilt || 0),
    };
    //   ★書き込みに追いついていない会員の滞留（設計20 §2-3）。
    //     source_at ではなく dirty_since（追いついていた状態から初めて外れた時刻）で見る。
    //     source_at は追加の書き込みのたびに新しくなり、居座りを見逃す（関門①の指摘）。
    //     ★dirty_since が無いのに追いついていない行は「判定できない」として別に数える（警告側へ倒す）
    const dw = await env.DB.prepare(
      `SELECT COUNT(*) AS n, MIN(dirty_since) AS oldest,
              SUM(CASE WHEN dirty_since IS NULL THEN 1 ELSE 0 END) AS noSince
         FROM customer_sync_version WHERE built_covers_seq < dirty_seq`
    ).first();
    syncVersion.writeBehind = Number(dw?.n || 0);
    syncVersion.writeBehindOldestSince = dw?.oldest == null ? null : Number(dw.oldest);
    syncVersion.writeBehindSinceMissing = Number(dw?.noSince || 0);
    if (syncVersion.stale) {
      const r = await env.DB.prepare(
        `SELECT customer_id, source_version, built_version FROM customer_sync_version
          WHERE source_version > built_version ORDER BY customer_id LIMIT 20`
      ).all();
      //   ★会員 ID は下4桁にして返す（2026-10-20・設計20 §2-3・関門①の指摘：フルの ID が出ていた）
      syncVersion.staleIds = (r.results || []).map((x) => `${mask(x.customer_id)} ${x.source_version}>${x.built_version}`);
    }

    //   ★「何件あるか」だけでは居座りを見つけられない（2026-10-11・設計16）。
    //
    //     前日 5名 → 本日 5名 → 翌日 5名 は、増えも減りもしないので
    //     「前日より増えた」では永久に鳴らない。だが同じ5名が居座っているのは
    //     まさに検知したい状態である。**滞留の長さ**を見る。
    //
    //   ★`source_at` は NULL を許し、既存データへ世代を後付けした migration 0017 は
    //     NULL で作っている。SQL の MIN() は NULL を無視するので、
    //     **全部 NULL だと滞留が判定できない**。それを別に数えて異常として扱う
    //     （「時刻が無いから新しい扱い」ではなく「判定できないから警告」へ倒す）。
    const st = await env.DB.prepare(
      `SELECT MIN(source_at) AS oldest,
              SUM(CASE WHEN source_at IS NULL THEN 1 ELSE 0 END) AS noAt
         FROM customer_sync_version
        WHERE source_version > built_version`
    ).first();
    syncVersion.behindOldestSourceAt = st?.oldest == null ? null : Number(st.oldest);
    syncVersion.behindSourceAtMissing = Number(st?.noAt || 0);

    //   ★設計45・I79：写しが書き込みの印を含んでいない（閉じている）会員の数と、閉じてからの最長（数だけ・IDを出さない）。
    //     退会の会員は数えない（定期の写しは退会の会員を作らないので home が閉じたままになるが、門は効いたまま＝GAS）。顧客表に無い会員も数えない（門と同じ範囲）。
    //     since が NULL の閉じた会員は「移行の残り」（migration 0034 の直後）として別に数える。
    //     列が無い（migration 前）なら table:'missing'（他の数は落とさない）
    try {
      const wc = await env.DB.prepare(
        `SELECT
            SUM(CASE WHEN ${closedSqlFor('home', 'v')} THEN 1 ELSE 0 END) AS homeClosed,
            SUM(CASE WHEN ${closedSqlFor('resv', 'v')} THEN 1 ELSE 0 END) AS resvClosed,
            SUM(CASE WHEN ${closedSqlFor('home', 'v')} AND v.home_blocked_since IS NULL THEN 1 ELSE 0 END) AS homeRemnant,
            SUM(CASE WHEN ${closedSqlFor('resv', 'v')} AND v.resv_blocked_since IS NULL THEN 1 ELSE 0 END) AS resvRemnant,
            MIN(CASE WHEN ${closedSqlFor('home', 'v')} THEN v.home_blocked_since END) AS homeOldest,
            MIN(CASE WHEN ${closedSqlFor('resv', 'v')} THEN v.resv_blocked_since END) AS resvOldest
           FROM customer_sync_version v
           JOIN customers c ON c.customer_id = v.customer_id
          WHERE c.contract_status IS NULL OR c.contract_status <> '退会'`
      ).first();
      syncVersion.writeCovers = {
        table: 'ok',
        homeClosed: Number(wc?.homeClosed || 0), resvClosed: Number(wc?.resvClosed || 0),
        homeRemnant: Number(wc?.homeRemnant || 0), resvRemnant: Number(wc?.resvRemnant || 0),
        homeOldestSince: wc?.homeOldest == null ? null : Number(wc.homeOldest),
        resvOldestSince: wc?.resvOldest == null ? null : Number(wc.resvOldest),
      };
    } catch (eC) {
      syncVersion.writeCovers = { table: 'missing' };
    }
  } catch (e) {
    syncVersion = { table: 'missing', detail: String((e && e.message) || e).slice(0, 120) };
  }

  //   ★世代の印の入り具合（2026-10-09・設計13）。
  //     古い行は**消さずに残す**方針なので、「印の無い行が0件」は合格条件にならない。
  //     増え方を見るために数えるだけ。
  //       current  いまの世代の行（顧客に出るのはこれだけ）
  //                ★「世代が追いついている会員」の行だけを数える。
  //                  source > built の会員は、世代が一致していても読み取りの対象外
  //                  （isFresh が false）。数に入れると「顧客に出る」と読み違える
  //       stale    別の世代の行（計算から消えた行＝読まれない）
  //       noMark   印が無い行（この列を足す前の行・または書き忘れ）
  let generation = { table: 'missing' };
  try {
    const [gq, gp, gr] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS n,
                SUM(CASE WHEN built_version IS NULL THEN 1 ELSE 0 END) AS noMark
           FROM monthly_quota`
      ).first(),
      env.DB.prepare(
        `SELECT COUNT(*) AS n,
                SUM(CASE WHEN built_version IS NULL THEN 1 ELSE 0 END) AS noMark
           FROM ticket_packs`
      ).first(),
      //   いまの世代と一致する行の数（会員ごとの built_version と突き合わせる）
      env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM monthly_quota q JOIN customer_sync_version v
              ON v.customer_id = q.customer_id AND q.built_version = v.built_version
            WHERE ${freshSqlFor('v')}) AS curQuota,
           (SELECT COUNT(*) FROM ticket_packs p JOIN customer_sync_version v
              ON v.customer_id = p.customer_id AND p.built_version = v.built_version
            WHERE ${freshSqlFor('v')}) AS curPacks`
      ).first(),
    ]);
    generation = {
      table: 'ok',
      quota: { rows: Number(gq?.n || 0), noMark: Number(gq?.noMark || 0),
               current: Number(gr?.curQuota || 0) },
      packs: { rows: Number(gp?.n || 0), noMark: Number(gp?.noMark || 0),
               current: Number(gr?.curPacks || 0) },
    };
    generation.quota.stale = generation.quota.rows - generation.quota.current - generation.quota.noMark;
    generation.packs.stale = generation.packs.rows - generation.packs.current - generation.packs.noMark;
  } catch (e) {
    generation = { table: 'missing', detail: String((e && e.message) || e).slice(0, 120) };
  }

  //   ★前借り（lent）と作った時点の月（as_of_month）が入っていない行（2026-10-27・設計22）。
  //     数えるのは**いまの世代かつ新しいと名乗れる会員の行だけ**（古い世代の行は読まれないので数えない・関門①）。
  //     0 になるまで全員切り替えをしない。
  let lentAsOf = { table: 'missing' };
  try {
    const r = await env.DB.prepare(LENT_ASOF_SQL).bind(nowMonthKeyJst(Date.now())).first();
    lentAsOf = { table: 'ok', rows: Number(r?.n || 0), lentMissing: Number(r?.lentMissing || 0), asOfStale: Number(r?.asOfStale || 0),
                 invariantBroken: Number(r?.invariantBroken || 0) };
  } catch (e) {
    lentAsOf = { table: 'missing', detail: String((e && e.message) || e).slice(0, 120) };
  }

  //   ★重複パック（設計20 §2-5・切り替えの合格条件 MODEL §4-2「同じ CT<開始>_<終了> の pack が複数ない」）
  //     合成 ID（CT<開始>_<終了>_<行番号>）は、末尾の行番号を除くと同じになる組があると、
  //     棚卸しの付け替えが一意に決まらない。数えるのは**いまの世代の行だけ**（古い世代の行は読まれない）。
  //     prefix の作り方は割当器と同じ関数（_lbPackPrefix）。PK・strict の明示 ID は対象外。
  //     ★返すのは組の数と会員の下4桁だけ。生の pack_id は返さない（個人情報ではないが、行番号から契約表の位置が分かる）
  let dupPackPrefix = { table: 'missing' };
  try {
    const r = await env.DB.prepare(
      `SELECT p.customer_id AS cid, p.pack_id AS pid
         FROM ticket_packs p JOIN customer_sync_version v
           ON v.customer_id = p.customer_id AND p.built_version = v.built_version
        WHERE ${freshSqlFor('v')} AND p.pack_id LIKE 'CT%'`   // ★顧客に答える会員の、いまの世代の行だけ（関門②）
    ).all();
    const groups = {};
    for (const x of (r.results || [])) {
      const pid = String(x.pid || '');
      if (!/^CT\d+_\d+_\d+$/.test(pid)) continue;
      const k = String(x.cid) + '|' + _lbPackPrefix(pid);
      groups[k] = (groups[k] || 0) + 1;
    }
    const dupKeys = Object.keys(groups).filter((k) => groups[k] >= 2);
    const who = {};
    for (const k of dupKeys) who[mask(k.split('|')[0])] = 1;
    dupPackPrefix = { table: 'ok', groups: dupKeys.length, customers: Object.keys(who).sort() };
  } catch (e) {
    dupPackPrefix = { table: 'missing', detail: 'READ_FAILED' };
  }

  //   ★shadow の表が入っているかも、ここで一緒に返す（2026-10-09）。
  //     作業依頼の結果は私から読めない（この環境では gh が TLS で落ちる）。
  //     オーナーに貼っていただく必要があるので、**1回の依頼で確かめる量を増やす。**
  const shadowTables = {};
  //   ★枠の表の実体は remain_shadow_slot2（0018）。返す名前は今までどおり
  const _phys = { remain_shadow_slot: 'remain_shadow_slot2' };
  for (const t of ['remain_shadow_slot', 'remain_shadow', 'remain_shadow_sample']) {
    try { await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${_phys[t] || t}`).first(); shadowTables[t] = true; }
    catch (_) { shadowTables[t] = false; }
  }

  // ★旧「上限なし」の行がどれかを返す（2026-10-08）。新しくは作られない。
  //   件数だけ分かっても直せない。どの会員のどの月かが分からないと、
  //   台帳のどの行を直すのかオーナーに伝えられない。
  //   氏名は出さない（この結果は合言葉なしで読める経路に載る）。
  //   同じ理由で、覆い方が入っていない行（作り直しの取り残し）も返す。
  const detail = {};
  if (coverage.unlimited) {
    const r = await env.DB.prepare(
      `SELECT customer_id, month_key FROM monthly_quota
        WHERE coverage = 'unlimited' ORDER BY customer_id, month_key LIMIT 20`
    ).all();
    detail.unlimited = (r.results || []).map((x) => `${mask(x.customer_id)} ${x.month_key}`);   // 2026-10-22 下4桁に（関門①）
  }
  if (coverage['(未設定)']) {
    const r = await env.DB.prepare(
      `SELECT customer_id, month_key FROM monthly_quota
        WHERE coverage IS NULL ORDER BY customer_id, month_key LIMIT 20`
    ).all();
    detail.notSet = (r.results || []).map((x) => `${mask(x.customer_id)} ${x.month_key}`);
  }
  return json({
    ok: true,
    monthly: { rows: Number(m?.n || 0), used: Number(m?.used || 0) },
    packs: { rows: Number(p?.n || 0), used: Number(p?.used || 0) },
    coverage,   // { limited: n, uncovered: n, unlimited: n, '(未設定)': n }
    coverageDetail: detail,   // { unlimited: ['顧客ID 月', …], notSet: [...] }（氏名は出さない）
    stage3b,   // 3-bで足した2列の入り具合（base_freq の抜け・支払い待ちの件数）
    syncVersion,   // 会員ごとの世代（fresh/stale/ahead・3-bの鮮度の判定に使う）
    generation,    // 行ごとの世代（いまの世代／古い行／印の無い行・設計13）
    dupPackPrefix, // 同じ CT<開始>_<終了> のパックが複数ある組（設計20 §2-5）
    lentAsOf,      // 前借り・作った時点の月が入っていない行（いまの世代・設計22）
    remainRead: await readRemainReadStatus(env),   // D1 から出す仕組みの状態（設計21）
    shadowTables,  // shadow の3表が入っているか（1回の依頼で確かめる量を増やすため）
  });
}

// ★合言葉で守る（ingest と同じ鍵・同じヘッダ）。
//   お客様のブラウザからは呼ばせない。枠はすべての残数の土台なので、
//   作り直しが外から叩けると、残数そのものを壊せてしまう。
export function requireSecret(request, env) {
  const secret = env.SHARED_SECRET || '';
  if (!secret) return json({ ok: false, reason: 'SECRET_NOT_SET' }, 503);
  const given = request.headers.get('X-Ingest-Secret') || '';
  // 長さと中身の両方で時間差が出ない比較（合言葉の推測を助けない）
  const x = new TextEncoder().encode(given);
  const y = new TextEncoder().encode(secret);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  if (diff !== 0) return json({ ok: false, reason: 'FORBIDDEN' }, 403);
  return null;
}

export function mask(id) {
  const s = String(id || '');
  return s ? '*' + s.slice(-4) : '';
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status, headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * GET /quota/behind … 作り直しが追いついていない会員のIDを返す（2026-10-11・設計16）
 *
 *   ★読み取りだけ。ここでは作り直さない。
 *     呼ぶ側（GAS）はこのIDを**待ち行列に積むだけ**で、
 *     作り直しは既存の drain が行う（台帳を読む → 計算入力を送る → 正しい範囲で作り直す）。
 *     自分で作り直そうとすると、入力がまだ届いていない窓で
 *     **古い入力に「最新」の印を付ける**（＝顧客の残数が1回多く見える）。
 *
 *   ★巡回できるようにする。`after` より大きいIDを customer_id 順で返す。
 *     先頭の会員がいつも失敗しても、1周すれば後ろの会員に届く（飢えない）。
 *
 *   ★除外しない。契約入力が無くなった会員や、何度やっても作り直せない会員も返す。
 *     除外すると本当の異常を隠す。
 *
 *   合言葉が要る。顧客IDを返すため、お客様のブラウザからは呼ばせない。
 */
export async function quotaBehind(request, env) {
  const deny = requireSecret(request, env);
  if (deny) return deny;
  const url = new URL(request.url);

  //   上限と下限を固定する。渡し間違いで全員を引かせない。
  const rawLimit = Number(url.searchParams.get('limit') || 5);
  const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 5;
  const after = (url.searchParams.get('after') || '').trim();

  try {
    const r = await env.DB.prepare(
      //   ★条件は「新しいと名乗れない」（fresh.js の否定）。2026-10-20 まで source > built だけで、
      //     世代は一致しているが書き込みに追いついていない会員（covers < dirty）を永久に拾わなかった（設計20 §7-5）。
      //     source_version > 0：一度も計算入力が来ていない会員（書き込みの印だけの 0/0 行）は拾わない
      //   ★今の月の時点で作られていない月額行（as_of_month が今の月でない・NULL）を持つ会員も拾う（2026-10-27・設計22）。
      //     計算は今の月で消化順と前借りが変わるので、予約が無くても月が替われば作り直しが要る。
      //     月額行の無いチケットだけの会員は拾わない（チケットの残りは今の月に依らない）。
      //     ★OR は括弧で囲む。囲まないと source_version > 0 と栞（customer_id > ?）を迂回して同じ会員を返し続ける（関門①）
      `SELECT customer_id, source_version, built_version, source_at
         FROM customer_sync_version
        WHERE source_version > 0 AND customer_id > ?
          AND ( ${NOT_FRESH_SQL}
                OR EXISTS (SELECT 1 FROM monthly_quota q
                            WHERE q.customer_id = customer_sync_version.customer_id
                              AND q.built_version = customer_sync_version.built_version
                              AND (q.as_of_month IS NULL OR q.as_of_month <> ?)) )
        ORDER BY customer_id LIMIT ?`
    ).bind(after, nowMonthKeyJst(Date.now()), limit).all();
    const rows = r.results || [];
    return json({
      ok: true,
      after,
      limit,
      // 呼ぶ側はこれを積む。IDの順に並んでいる
      customerIds: rows.map((x) => String(x.customer_id)),
      // 栞を進める先。返りが limit 未満なら末尾に到達した＝呼ぶ側は栞を空へ戻す
      next: rows.length ? String(rows[rows.length - 1].customer_id) : '',
      done: rows.length < limit,
      // 滞留の判断に使う（時刻が無い行もあるので null をそのまま返す）
      oldestSourceAt: rows.reduce((m, x) => {
        const v = x.source_at == null ? null : Number(x.source_at);
        if (v == null) return m;
        return m == null ? v : Math.min(m, v);
      }, null),
    });
  } catch (e) {
    //   表が無い（migration 未適用）場合もここに来る。落とさず「読めなかった」と返す。
    //   ★呼ぶ側は栞を進めない（進めると、その区間が1周するまで飛ばされる）。
    return json({ ok: false, code: 'READ_FAILED', detail: String((e && e.message) || e).slice(0, 200) });
  }
}

/**
 * 1名分の枠・パック・引当を、計算入力から組み立てる（書き込みはしない）。
 *   ★/quota/build（D1 の入力から）と /quota/rebuild（本文の入力から・設計20）の両方がこれを通る。
 *   返す：built（枠とパック）・allocStmts（引当の文）・allocIssues・al（引当の結果。withAlloc のときだけ）
 */
export function computeCustomerBuild(cid, input, o) {
  const { from, to, now, carryRate, withAlloc } = o;
  const built = buildQuotaForCustomer(cid, input.rows, input.sessions, input.opening, {
    fromMonth: from, toMonth: to, nowKey: nowMonthKeyJst(now), carryRate,
  });


  // ★引当も同じ呼び出しで作る（withAlloc=1 のときだけ）。
  //   枠だけ作って引当を作らないと、used が0のまま＝「誰も使っていない」ことになる。
  //   枠と引当は対で意味を持つので、作る順序を間違えないよう同じ場所で扱う。
  //   （枠が先・引当が後。引当のINSERTは枠の行を親として見る）
  let allocStmts = [];
  let allocIssues = [];
  let alOut = null;
  if (withAlloc) {
    const al = buildAllocationsForCustomer(cid, input.rows, input.sessions, input.opening, {
      fromMonth: from, toMonth: to, nowKey: nowMonthKeyJst(now),
      targetDateMs: now, carryRate,
    });
    // ★引当の親（枠）が揃っているかを、書く前に確かめる（2026-10-07）。
    //   枠を作る条件と引当を作る条件がずれていると、親の無い引当ができて
    //   外部キー違反でバッチごと落ちる。本番で実際に起きた。
    //   落ちてから原因を探すより、**ここで名指しで止める**。
    const haveMonths = new Set(built.monthly.map((m) => m.monthKey));
    const havePacks = new Set(built.packs.map((p) => p.packId));
    for (const r of al.rows) {
      if (r.source === 'monthly' && !haveMonths.has(r.monthKey)) {
        al.issues.push({ customerId: cid, code: 'NO_QUOTA_ROW', detail: `${r.monthKey} の枠が無いのに月額の引当` });
      }
      if ((r.source === 'ticket' || r.source === 'pair') && !havePacks.has(r.packId)) {
        al.issues.push({ customerId: cid, code: 'NO_PACK_ROW', detail: `${r.packId} が無いのにチケットの引当` });
      }
    }
    //   1つでも親が無ければ、この会員は書かない（中途半端に入れない）
    if (al.issues.some((x) => x.code === 'NO_QUOTA_ROW' || x.code === 'NO_PACK_ROW')) {
      al.rows = [];
      al.computed = false;   // 消しもしない
    }

    allocIssues = al.issues;
    alOut = al;
    //   ★引当の結果（月ごとの支払い待ち件数）を枠の行へ移す（2026-10-09・設計10）。
    //     未割当の予約は引当の行が作られないので、D1の3表に現れない。
    //     顧客の画面に出す「支払い待ち」は、枠の行に持たせるしかない。
    //   ★順序が要点：枠の文を組み立てる**前**に入れる。
    //     あとから UPDATE にすると、引当を作らなかった会員（問題があって止めた人）の
    //     枠だけが更新される経路ができる。
    for (const m of built.monthly) {
      m.overage = Number((al.overageByMonth || {})[m.monthKey] || 0);
    }
    // ★「消してから入れる」。流し直したとき、消化先が変わっていれば古い引当を落とす。
    //   INSERT OR IGNORE だけだと壊れはしないが正しくもならない（枠は新しく used は古い）。
    allocStmts = allocationInsertStatements(al, now, { customerId: cid, fromMonth: from, toMonth: to });
  }
  return { built, allocStmts, allocIssues, al: alOut };
}

/**
 * D1 から出す仕組みの状態（設計21・I39）。mode・許可表（下4桁と人数）・今日と昨日の出どころの回数。
 *   ★許可表が読めなければ read_failed と出す（読み取りの経路では「選ばれていない」に倒れて隠れるため）
 */
async function readRemainReadStatus(env) {
  const out = { mode: String((env && env.LB_D1_REMAIN_MODE) || 'off'), all: String((env && env.LB_D1_REMAIN_ALL) || '') === '1' };
  try {
    const r = await env.DB.prepare('SELECT customer_id FROM remain_d1_allow ORDER BY customer_id').all();
    const ids = (r.results || []).map((x) => mask(x.customer_id));
    out.allow = { table: 'ok', count: ids.length, customers: ids };
  } catch (_) { out.allow = { table: 'read_failed' }; }
  try {
    const now = Date.now();
    const day = (ms) => { const d = new Date(ms + 9 * 3600000); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0'); };
    const today = day(now), yesterday = day(now - 86400000);
    const r = await env.DB.prepare(
      'SELECT day, entry, source, n FROM remain_source_daily WHERE day IN (?, ?) ORDER BY day, entry, source'
    ).bind(today, yesterday).all();
    const pick = (d) => (r.results || []).filter((x) => x.day === d).map((x) => ({ entry: x.entry, source: x.source, n: Number(x.n || 0) }));
    out.sources = { today: { day: today, rows: pick(today) }, yesterday: { day: yesterday, rows: pick(yesterday) } };
  } catch (_) { out.sources = { table: 'read_failed' }; }
  return out;
}
