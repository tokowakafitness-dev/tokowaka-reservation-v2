// 枠を作る窓口が、守られていることを固定する
//
//   ★なぜ要るのか
//     枠（monthly_quota / ticket_packs）は**すべての残数の土台**。
//     引当はこの行を親として見るので、枠を作り直せる人は残数そのものを壊せる。
//     お客様のブラウザからも、トレーナーの画面からも呼べてはならない。
//
//   ★既定が「書かない」であること
//     本番の実データで試す窓口なので、うっかり叩いただけで枠が書き換わると困る。
//     dry=0 を明示したときだけ書く。
//
//   実行: node worker/test/quota-route.test.js

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const ROUTE = readFileSync(join(ROOT, 'worker/src/routes/quota.js'), 'utf8');
const INDEX = readFileSync(join(ROOT, 'worker/src/index.js'), 'utf8');
const BUILD = readFileSync(join(ROOT, 'worker/src/lib/quota-build.js'), 'utf8');
const ALLOC = readFileSync(join(ROOT, 'worker/src/lib/alloc-build.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

// ---------- 1. 合言葉なしでは通らない ----------
ok('①両方の窓口が合言葉を確かめる',
  /export async function buildQuota\(request, env\) \{\s*\n\s*const deny = requireSecret\(request, env\);/.test(ROUTE)
  && /export async function quotaStatus\(request, env\) \{\s*\n\s*const deny = requireSecret\(request, env\);/.test(ROUTE),
  '枠を作り直せる人は、残数そのものを壊せる');
ok('①合言葉が未設定なら動かない', /if \(!secret\) return json\(\{ ok: false, reason: 'SECRET_NOT_SET' \}, 503\)/.test(ROUTE));
ok('①合わなければ403', /reason: 'FORBIDDEN' \}, 403\)/.test(ROUTE));
ok('①時間差の出ない比較をしている', /diff \|= \(x\[i\] \|\| 0\) \^ \(y\[i\] \|\| 0\)/.test(ROUTE),
  '素朴な === だと、合言葉を1文字ずつ当てられる');
ok('①ingest と同じヘッダ名を使う', /request\.headers\.get\('X-Ingest-Secret'\)/.test(ROUTE));

// ---------- 2. 既定は「書かない」 ----------
ok('②★dry が既定', /const dry = url\.searchParams\.get\('dry'\) !== '0';/.test(ROUTE),
  'うっかり叩いただけで枠が書き換わると、全員の残数が動く');
//   ★間の文字数で縛っている。3-bで世代の文を積む処理が間に入り、200では届かなくなった。
//     広げるのは妥協に見えるが、この検査が見たいのは「batch が if (!dry) の中にあること」で、
//     距離そのものではない。dry の外に出たら（＝条件が消えたら）通らない。
ok('②書くのは dry でないときだけ', /if \(!dry\) \{[\s\S]{0,1600}?env\.DB\.batch/.test(ROUTE));

// ---------- 3. 顧客の情報を出さない ----------
ok('③顧客IDは下4桁だけ', /function mask\(id\)/.test(ROUTE) && /'\*' \+ s\.slice\(-4\)/.test(ROUTE));
ok('③結果に生の顧客IDを入れない',
  /summary\.skipped\.push\(\{ customerId: mask\(cid\)/.test(ROUTE)
  && /summary\.issues\.push\(\{ \.\.\.is, customerId: mask\(is\.customerId\) \}\)/.test(ROUTE));
ok('③氏名を出す経路が無い', !/customer_name|\.name\b/.test(ROUTE));

// ---------- 4. ルーティングに繋がっている ----------
ok('④3つの道が通っている',
  /url\.pathname === '\/quota\/build'/.test(INDEX) && /url\.pathname === '\/quota\/status'/.test(INDEX)
  && /url\.pathname === '\/quota\/behind'/.test(INDEX));
ok('④読み込まれている', /import \{ buildQuota, quotaStatus, quotaBehind \} from '\.\/routes\/quota\.js';/.test(INDEX));

// ---------- 4-b. behind の窓口（設計16・2026-10-11） ----------
ok('④-b★合言葉が要る',
  /export async function quotaBehind\(request, env\) \{\s*\n\s*const deny = requireSecret\(request, env\);/.test(ROUTE),
  '顧客IDを返すため、お客様のブラウザからは呼ばせない');
ok('④-b★遅れている会員だけ返す（設計22：今の月の時点で作られていない月額行も・OR は括弧の中）',
  /WHERE source_version > 0 AND customer_id > \?\s*AND \( \$\{NOT_FRESH_SQL\}\s*OR EXISTS \(SELECT 1 FROM monthly_quota q[\s\S]{0,300}?q\.as_of_month IS NULL OR q\.as_of_month <> \?\)\) \)/.test(ROUTE));   // 2026-10-20 設計20
ok('④-b★customer_id 順（巡回できる）', /ORDER BY customer_id LIMIT \?/.test(ROUTE));
ok('④-b limit に上下限がある',
  /Math\.min\(50, Math\.max\(1, Math\.trunc\(rawLimit\)\)\)/.test(ROUTE),
  '渡し間違いで全員を引かせない');
ok('④-b★ここでは作り直さない',
  //   ★quotaBehind の本体だけを見る（2026-10-20：後ろに computeCustomerBuild を足したので、ファイルの末尾までを見ると誤る）
  !/buildQuotaForCustomer|computeCustomerBuild/.test((() => { const i = ROUTE.indexOf('export async function quotaBehind');
     const j = ROUTE.indexOf('\nexport ', i + 10); return ROUTE.slice(i, j < 0 ? undefined : j); })()),
  '古い入力に「最新」の印を付ける窓を作らないため、積むだけにする');
ok('④-b 読めなければ ok:false を返す（落とさない）',
  /code: 'READ_FAILED'/.test(ROUTE));
ok('④-b★末尾に到達したことを呼ぶ側へ伝える',
  /done: rows\.length < limit/.test(ROUTE),
  '栞を先頭へ戻す判断に使う');

// ---------- 5. ★used に触れない（設計の不変条件） ----------
ok('⑤★更新で used を書き換えない',
  !/DO UPDATE SET[\s\S]{0,300}?\bused\s*=/.test(BUILD),
  'opening_used（移行前に使った枚数）は更新してよい。used（引当が動かす数）に触れてはいけない');
//   列が増えても壊れないように、列の並びと「used の位置に 0 が直書き」をセットで見る
ok('⑤新しく作るときだけ used=0',
  /\(customer_id, month_key, quota, coverage, base_freq, overage, used, updated_at, built_version, lent, as_of_month\)/.test(BUILD)
  && /VALUES \(\?, \?, \?, \?, \?, \?, 0, \?, \?, \?, \?\)/.test(BUILD));

//   ★不変条件：**枠の used をアプリ側のSQLが書き換えてはいけない**（0009）。
//     2026-10-09 に「世代の印を外す」UPDATE を足したので、
//     『UPDATE monthly_quota という文字列が無いこと』では縛れなくなった。
//     **緩めたのではなく、意図のとおりに精密にする。**
//       守りたいのは「used を動かすのはトリガーだけ」。
//       built_version は used に触らない（行の見え方を決めるだけ）。
//     ★許す形を1つに固定する。ほかの列を書く UPDATE が入れば落ちる。
{
  const appUpdates = ((BUILD + '\n' + ROUTE).match(/UPDATE (?:monthly_quota|ticket_packs)[\s\S]{0,120}/g) || []);
  ok('⑤★枠の used をアプリ側のSQLが書き換えない',
     appUpdates.every((u) => !/\bused\b/.test(u)),
     `見つかった文: ${JSON.stringify(appUpdates)}`);
  ok('⑤★許されている UPDATE は「世代の印を外す」だけ',
     appUpdates.length > 0 && appUpdates.every((u) => /^UPDATE (?:monthly_quota|ticket_packs)\s+SET built_version = NULL WHERE customer_id = \?/.test(u)),
     `見つかった文: ${JSON.stringify(appUpdates)}`);
}

// ---------- 6. 計算入力が古ければ枠を作らない ----------
ok('⑥入力が揃わない会員は飛ばす', /if \(!input\.ok\) \{[\s\S]{0,300}?summary\.skipped\.push/.test(ROUTE),
  '古い契約で枠を作ると、そこから作られる引当も残数もずれる');

// ---------- 7. 範囲の指定が壊れていたら止まる ----------
ok('⑦月の形と前後関係を見る',
  /!\/\^\\d\{4\}-\\d\{2\}\$\/\.test\(from\) \|\| !\/\^\\d\{4\}-\\d\{2\}\$\/\.test\(to\) \|\| from > to/.test(ROUTE));

// ---------- 8. 一度に処理する人数を区切る ----------
//   ★会員1人につき loadCalcInput が5本のクエリを投げる。39名を一気に回すと200を超え、
//     Workerのサブリクエスト上限に当たる。しかも会員ごとに書くので、途中で止まると
//     **一部の会員だけ枠が書かれた状態**になる（2026-10-07 Codex関門②の指摘）。
ok('⑧区切りの指定がある', /const limit = Math\.max\(1, Math\.min\(Number\(url\.searchParams\.get\('limit'\) \|\| 5\) \|\| 5, 8\)\)/.test(ROUTE));
ok('⑧★上限は8（1+8×5+8=49でサブリクエスト上限50に収まる）', /, 8\)\)/.test(ROUTE),
  '最初は上限25にしていたが、10名で61回になり超過する。数え方を間違えていた');
ok('⑧失敗したときのやり直し位置を返す', /retryFrom: after,/.test(ROUTE),
  '失敗したページは next を返さないので、呼ぶ側が直前の after を覚えている必要がある');
ok('⑧★二度処理しても壊れないことを書いてある', /UPSERT なので、同じ会員を二度処理しても結果は変わらない/.test(ROUTE));
ok('⑧続きの位置を受け取る', /const after = \(url\.searchParams\.get\('after'\) \|\| ''\)\.trim\(\);/.test(ROUTE));
ok('⑧★問い合わせ自体を区切る',
  /WHERE customer_id > \? ORDER BY customer_id LIMIT \?/.test(ROUTE),
  '全件取ってから切ると、読み取りの量は減らない');
ok('⑧続きの印を返す', /summary\.next = \(ids\.length === limit\) \? ids\[ids\.length - 1\] : null;/.test(ROUTE));
ok('⑧終わったことが分かる', /summary\.done = \(summary\.next === null\);/.test(ROUTE));
ok('⑧1人を指定したときは区切らない', /} else \{\s*\n\s*summary\.done = true;/.test(ROUTE));

// ---------- 9. 引当を作るとき ----------
//   ★枠だけ作って引当を作らないと used が0のまま＝「誰も使っていない」ことになる。
//     逆に引当を二度入れると used が二重に増える＝残数が実際より減る。
ok('⑨引当は明示したときだけ作る', /const withAlloc = url\.searchParams\.get\('alloc'\) === '1';/.test(ROUTE),
  '枠だけ作り直したい場面があるので、別の指定にしておく');
ok('⑨★枠と引当を同じ書き込みで入れる',
  /\.concat\(quotaUpsertStatements\(built, now, ver0\.sourceVersion\)\)\n\s*\.concat\(allocStmts\)/.test(ROUTE),
  '枠が先・引当が後。引当のINSERTは枠の行を親として見る');
//   ★世代の印を外すのは**いちばん先**（設計13）
//     （設計105：その前に置いてよいのは truth の見張りの1文だけ＝何も書かない文）
ok('⑨★世代の印を外す文が先頭に来る',
  /const stmts = \[\{ sql: guard\('truth', [^\n]*\), args: \[\] \}\]\n\s*\.concat\(clearGenerationStatements\(cid\)\)\n\s*\.concat\(quotaUpsertStatements/.test(ROUTE),
  '同じ世代で作り直すと行が溜まり、件数の検査が永久に通らない');
ok('⑨★書くなら引当も作る（枠だけの書き込みを弾く）',
  /if \(!dry && !withAlloc\) \{/.test(ROUTE) && /ALLOC_REQUIRED/.test(ROUTE),
  '枠だけ作り直すと used が古いまま。その状態に「いまの世代」の印を付けてはいけない');
ok('⑨入れ直しは OR IGNORE にしない', /INSERT INTO reservation_allocations/.test(ALLOC) && !/INSERT OR IGNORE INTO reservation_allocations/.test(ALLOC),
  '全部消したあとなので衝突しない。OR IGNORE だと消し損ねたとき黙って古い行が残る');
ok('⑨★流し直すと正しくなる（対象期間を全部消して入れ直す）',
  /DELETE FROM reservation_allocations[\s\S]{0,160}?WHERE customer_id = \? AND resv_month >= \? AND resv_month <= \?/.test(ALLOC)
  && !/reservation_id NOT IN/.test(ALLOC)
  && /allocationInsertStatements\(al, now, \{ customerId: cid, fromMonth: from, toMonth: to \}\)/.test(ROUTE),
  'NOT IN で残すと、消化先が変わった予約の古い引当が消えず、INSERT OR IGNORE も無視する');
ok('⑨★期間外から移ってきた引当も消す（主キー衝突を防ぐ）',
  /WHERE customer_id = \? AND reservation_id IN/.test(ALLOC),
  '日付が期間の外から中へ変わると、古い引当が期間外に残り、同じ主キーのINSERTでバッチ全体が落ちる');
ok('⑨★引当の親（枠）が揃っているかを書く前に確かめる',
  /code: 'NO_QUOTA_ROW'/.test(ROUTE) && /code: 'NO_PACK_ROW'/.test(ROUTE),
  '枠を作る条件と引当を作る条件がずれると、外部キー違反でバッチごと落ちる。本番で実際に起きた');
ok('⑨★親が無ければその会員は書かない',
  /al\.rows = \[\];\s*\n\s*al\.computed = false;/.test(ROUTE),
  '中途半端に入れない。消しもしない');
ok('⑨★計算できなかった会員には何もしない',
  /if \(!built\.computed\) return \[\];/.test(ALLOC),
  'ok:false は「予約が0件」ではなく「計算できなかった」。消すと used が0になり、枠を超えて予約できてしまう');
ok('⑨★予約の月を別に持つ',
  /resvMonth: mk/.test(ALLOC) && /resv_month/.test(ALLOC),
  'month_key は月額専用。チケットや振替がどの月の予約かを持たないと、期間で絞れない');
//   ★2026-10-09：同じ分岐で月ごとの件数も数えるようにした（枠の行に書くため）。
//     「行を作らない」ことと「数える」ことを両方見る。
//   分岐の中身だけを切り出して見る（外側まで含めると、後ろの正常な push に反応する）
const unallocBlock = (() => {
  const i = ALLOC.indexOf("if (ps.alloc === 'unallocated') {");
  if (i < 0) return '';
  const rest = ALLOC.slice(i);
  const j = rest.indexOf('\n    }');
  return j < 0 ? rest : rest.slice(0, j);
})();
ok('⑨あふれた予約は行にしない',
  !!unallocBlock && /continue;/.test(unallocBlock) && !/out\.rows\.push/.test(unallocBlock),
  '超過は「防ぐのではなく見せる」（決定0068）。行を作ると超過が見えなくなる');
ok('⑨★あふれた件数を月ごとにも数える',
  /out\.overageByMonth\[mk\] = \(out\.overageByMonth\[mk\] \|\| 0\) \+ 1;/.test(ALLOC),
  '顧客の画面に出す「支払い待ち」は、引当の行が無いので枠の行に持たせるしかない');
ok('⑨あふれた件数を返す', /summary\.overflow \+= cb\.al\.skippedUnallocated;/.test(ROUTE));   // 2026-10-20 computeCustomerBuild に切り出し
ok('⑨計算が要確認なら引当を作らない', /code: 'REMAINING_NOT_OK'/.test(ALLOC));
ok('⑨★割り当て方を決め直していない',
  !/used\s*[<>+]/.test(ALLOC) && /_lbComputeRemaining/.test(ALLOC),
  'ここで決め直すと、GASの残数とD1の残数が実装の違いでずれる');

// ---------- 12. ★問題があれば、その会員は何も書かない ----------
//   Codex関門②の指摘（2026-10-07）。それまでは「問題として記録しつつ、そのまま書き込む」
//   作りだった。記録しても書いてしまえば、壊れた値が本番に入る：
//     OPENING_PACK_UNRESOLVED → opening_used が0のまま入り、使ったチケットが復活する
//     OPENING_OVER_TOTAL      → 実態と違う値が入る
//   **問題を見つけたら止める。報告だけして書くのは、見つけていないのと変わらない。**
ok('⑫★枠の問題でも引当の問題でも書かない',
  /if \(!dry && \(built\.issues\.length \|\| allocIssues\.length\)\) \{/.test(ROUTE));
ok('⑫飛ばした会員を数える', /summary\.blocked = \(summary\.blocked \|\| 0\) \+ 1;/.test(ROUTE));
ok('⑫★その会員は枠も引当も書かない', /continue;   \/\/ この会員は飛ばす（枠も引当も書かない）/.test(ROUTE));
ok('⑫引当側の問題も拾っている', /allocIssues = al\.issues;/.test(ROUTE));

console.log('');
console.log(`${fail ? '❌' : '✅'} 枠を作る窓口 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
