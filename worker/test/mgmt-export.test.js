// 経営ダッシュボードの集計の口（/mgmt/export・RPC MgmtExport.exportCounts）を本物の SQLite で通す（2026-12-11・X1〜X25・I-MX1〜I-MX25）
//   実行: node worker/test/mgmt-export.test.js
//   ★値はすべて架空。鍵は検査のための固定値（本番の鍵ではない）
//   ★SQL の完成文は fixtures/mgmt-export-sql/*.sql（設計書 §3-2-5 の文字どおりの写し）と一字一句比べる（X25）
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import worker from '../src/index.js';
import { makeDb } from './karte-sqlite-env.mjs';
import { mgmtExport, MX_STMTS, MX_VERSIONS, MX_LIMITS, CHANNELS } from '../src/routes/mgmt-export.js';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } };
const J = (x) => JSON.stringify(x);

const H = 3600000, MIN = 60000;
const jst = (y, m, d, hh = 0, mi = 0, ss = 0, ms = 0) => Date.UTC(y, m - 1, d, hh - 9, mi, ss, ms);
let NOW = jst(2026, 12, 11, 12, 0);          // 2026-12-11 12:00 JST → as_of 2026-12-10
Date.now = () => NOW;
const KEY = 'mx-test-key-' + 'ab'.repeat(16);

// ---- 替え玉の D1（本物の SQLite・batch は D1 と同じく results と meta.duration を返す）----
function mkEnv(o = {}) {
  const db = makeDb();
  const env = { MGMT_EXPORT: 'on', MGMT_EXPORT_KEY: KEY, _db: db, _kv: {}, _prep: [], _batch: [], _failRe: null };
  const wrap = (q) => {
    env._prep.push(q);
    const st = { _q: q, _a: [], bind(...a) { this._a = a; return this; },
      async first() { if (env._failRe && env._failRe.test(q)) throw new Error('D1_ERROR secret-sql-detail'); const r = db.prepare(q).get(...this._a); return r === undefined ? null : Object.assign({}, r); },
      async all() { if (env._failRe && env._failRe.test(q)) throw new Error('D1_ERROR secret-sql-detail'); return { results: db.prepare(q).all(...this._a).map((r) => Object.assign({}, r)), meta: { duration: 1 } }; },
      async run() { if (env._failRe && env._failRe.test(q)) throw new Error('D1_ERROR secret-sql-detail'); const r = db.prepare(q).run(...this._a); return { meta: { changes: Number(r.changes), duration: 1 } }; } };
    return st;
  };
  env.DB = {
    prepare: wrap,
    async batch(sts) {
      env._batch.push(sts.length);
      return sts.map((s) => { if (env._failRe && env._failRe.test(s._q)) throw new Error('D1_ERROR secret-sql-detail');
        return { results: db.prepare(s._q).all(...s._a).map((r) => Object.assign({}, r)), meta: { duration: 2 } }; });
    },
  };
  env.KV = { async get(k) { return env._kv[k] == null ? null : env._kv[k]; }, async put(k, v) { env._kv[k] = v; } };
  // 既定：契約の同期は1時間前・ok=1、体験の心拍は5分前
  const cAge = o.contractsAgeMs == null ? H : o.contractsAgeMs;
  if (o.contractsRow !== false) db.prepare('INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, ?, ?)').run('contracts', NOW - cAge, 0, o.contractsOk == null ? 1 : o.contractsOk);
  if (o.hb !== false) env._kv['trial:hb'] = String(NOW - (o.hbAgeMs == null ? 5 * MIN : o.hbAgeMs));
  for (const k of ['MGMT_EXPORT', 'MGMT_EXPORT_KEY']) if (k in o) { if (o[k] === undefined) delete env[k]; else env[k] = o[k]; }
  return env;
}
let cseq = 0;
function addC(env, cust, start, end, o = {}) {
  env._db.prepare(`INSERT INTO contracts (contract_id, customer_id, course, mode, unit_price, rental, start_date, end_date, status, created_by, created_at)
    VALUES (?, ?, ?, ?, 5000, ?, ?, ?, ?, 'T', 1)`).run(o.id || ('K' + (++cseq)), cust, o.course == null ? '通常' : o.course, o.mode == null ? 'monthly' : o.mode,
    o.rental || 0, start, end, o.status || 'active');
}
let tseq = 0;
function addT(env, startAt, o = {}) {
  env._db.prepare(`INSERT INTO trial_log (trial_id, route, start_at, source, medium, campaign, attended, outcome, customer_id, link_state, rev, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`).run('TR' + (++tseq), o.route || 'web', startAt, o.source == null ? 'direct' : o.source, o.medium || '', o.campaign || '',
    o.attended || '', o.outcome || '', o.customer_id || '', o.link_state || '', o.received_at || (NOW - 10 * MIN));
}
function addP(env, hourKey, source, campaign, content, hits = 1, page = 'lp') {
  env._db.prepare('INSERT INTO page_hits (hour_key, page, source, campaign, content, hits) VALUES (?, ?, ?, ?, ?, ?)').run(hourKey, page, source, campaign, content, hits);
}
const call = (env, from = '2026-10', to = '2026-12', key = KEY) => mgmtExport(env, { key, from, to });
const sumBy = (rows, f, k) => rows.filter(f).reduce((a, r) => a + r[k], 0);
const mem = (r, month) => r.members.find((x) => x.month === month) || {};
async function http(env, path, { method = 'GET', key } = {}) {
  const headers = {}; if (key !== undefined) headers['X-Mgmt-Key'] = key;
  const res = await worker.fetch(new Request('https://w.example' + path, { method, headers }), env, { waitUntil() {} });
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch (_) {}
  return { status: res.status, text, j, headers: res.headers };
}
const aggCount = (env) => env._prep.filter((q) => MX_STMTS.some((s) => s.sql === q)).length;

// ================= X1 未認証では D1 に触らない・詳細を返さない（HTTP）=================
{
  const cases = [['鍵なし', {}, undefined], ['違う鍵', {}, 'wrong'], ['鍵未登録', { MGMT_EXPORT_KEY: undefined }, KEY], ['スイッチ未設定', { MGMT_EXPORT: undefined }, KEY], ['スイッチ打ち間違い', { MGMT_EXPORT: 'ON' }, KEY]];
  for (const [n, o, k] of cases) {
    const env = mkEnv(o);
    const r = await http(env, '/mgmt/export?from=2026-10&to=2026-12', { key: k });
    ok(`X1 HTTP ${n} → 403 {"ok":false,"reason":"denied"}`, r.status === 403 && r.text === '{"ok":false,"reason":"denied"}', `${r.status} ${r.text}`);
    ok(`X1 HTTP ${n} → D1 の呼び出し0`, env._prep.length === 0 && env._batch.length === 0, `prepare=${env._prep.length}`);
  }
  const env = mkEnv(); env._failRe = /trial_log|sync_state/;
  const r = await http(env, '/mgmt/export?from=2026-10&to=2026-12', { key: KEY });
  ok('X1 HTTP 想定外の例外 → 500 {"ok":false,"reason":"internal"}', r.status === 500 && r.text === '{"ok":false,"reason":"internal"}', `${r.status} ${r.text}`);
}
// ================= X1・X3 RPC の失敗の語・例外を内側で捕まえる =================
{
  let e = mkEnv({ MGMT_EXPORT: undefined }); let r = await call(e);
  ok('X3 RPC スイッチ未設定 → off', J(r) === '{"ok":false,"reason":"off"}' && e._prep.length === 0, J(r));
  e = mkEnv(); r = await mgmtExport(e, { from: '2026-10', to: '2026-12' });
  ok('X3 RPC 鍵なし → denied', J(r) === '{"ok":false,"reason":"denied"}' && e._prep.length === 0, J(r));
  e = mkEnv(); r = await call(e, '2026-10', '2026-12', 'wrong');
  ok('X3 RPC 違う鍵 → denied', J(r) === '{"ok":false,"reason":"denied"}' && e._prep.length === 0, J(r));
  e = mkEnv({ MGMT_EXPORT_KEY: undefined }); r = await call(e);
  ok('X3 RPC 鍵未登録 → unavailable', J(r) === '{"ok":false,"reason":"unavailable"}' && e._prep.length === 0, J(r));
  e = mkEnv(); r = await mgmtExport(e, null);
  ok('X3 RPC 引数が null → denied（例外を投げない）', J(r) === '{"ok":false,"reason":"denied"}', J(r));
  e = mkEnv(); e._failRe = /FROM contracts/;
  let threw = false; try { r = await call(e); } catch (_) { threw = true; }
  ok('X3 RPC D1 の例外 → {ok:false, reason:internal}・投げない・メッセージ/SQL を返さない', !threw && J(r) === '{"ok":false,"reason":"internal"}', J(r));
  const log = e._db.prepare('SELECT reason, via FROM mgmt_export_log').all();
  ok('X3 想定外の例外は mgmt_export_log に internal で残る（メッセージは残さない）', log.length === 1 && log[0].reason === 'internal' && log[0].via === 'rpc', J(log));
  const cols = e._db.prepare('PRAGMA table_info(mgmt_export_log)').all().map((c) => c.name).sort().join(',');
  ok('X3 mgmt_export_log の列は時刻・道・理由・行数・時間だけ', cols === 'at,d1_ms,elapsed_ms,id,reason,rows,via', cols);
}
// ================= X3 src/main.js の RPC 入口（cloudflare:workers は node では替え玉）=================
{
  registerHooks({ resolve(spec, ctx, next) {
    if (spec === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true };
    return next(spec, ctx);
  } });
  const main = await import(pathToFileURL(join(HERE, '../src/main.js')).href);
  ok('X3 main.js の default は index.js の default そのもの（fetch・scheduled を変えない）', main.default === worker && main.default.fetch === worker.fetch && main.default.scheduled === worker.scheduled);
  ok('X3 main.js が名前つきの入口 MgmtExport を出す', typeof main.MgmtExport === 'function' && typeof main.MgmtExport.prototype.exportCounts === 'function');
  let e = mkEnv({ MGMT_EXPORT: undefined }); let r = await new main.MgmtExport({}, e).exportCounts({ key: KEY, from: '2026-10', to: '2026-12' });
  ok('X3 MgmtExport.exportCounts スイッチ未設定 → off', J(r) === '{"ok":false,"reason":"off"}', J(r));
  e = mkEnv(); r = await new main.MgmtExport({}, e).exportCounts({ from: '2026-10', to: '2026-12' });
  ok('X3 MgmtExport.exportCounts 鍵なし → denied', J(r) === '{"ok":false,"reason":"denied"}', J(r));
  e = mkEnv({ MGMT_EXPORT_KEY: undefined }); r = await new main.MgmtExport({}, e).exportCounts({ key: KEY, from: '2026-10', to: '2026-12' });
  ok('X3 MgmtExport.exportCounts 鍵未登録 → unavailable', J(r) === '{"ok":false,"reason":"unavailable"}', J(r));
  e = mkEnv(); e._failRe = /FROM contracts/; r = await new main.MgmtExport({}, e).exportCounts({ key: KEY, from: '2026-10', to: '2026-12' });
  ok('X3 MgmtExport.exportCounts D1 の例外 → internal', J(r) === '{"ok":false,"reason":"internal"}', J(r));
  e = mkEnv(); r = await new main.MgmtExport({}, e).exportCounts({ key: KEY, from: '2026-10', to: '2026-12' });
  ok('X3 MgmtExport.exportCounts 正しい鍵 → ok:true', r.ok === true, J(r).slice(0, 200));
  const toml = readFileSync(join(HERE, '../wrangler.toml'), 'utf8');
  ok('X3 wrangler.toml の main は src/main.js', /^main = "src\/main\.js"(\s+#.*)?$/m.test(toml));
  ok('X3 wrangler.toml に MGMT_EXPORT は書かない（既定 off）', !/^\s*MGMT_EXPORT\s*=/m.test(toml));
  ok('X3 wrangler.toml に鍵の値を書かない', !/^\s*MGMT_EXPORT_KEY\s*=/m.test(toml));
}
// ================= X2 完全一致・GET だけ・POST 一般処理より前 =================
{
  for (const p of ['/mgmt/export/', '/mgmt/exportx', '/MGMT/export', '/mgmt/export/x']) {
    const env = mkEnv();
    const r = await http(env, p + '?from=2026-10&to=2026-12', { key: KEY });
    ok(`X2 ${p} は口に入らない（一般処理の 405・ok の形でない）`, r.status === 405 && r.j && r.j.ok === undefined && env._prep.length === 0, `${r.status} ${r.text}`);
  }
  for (const m of ['POST', 'PUT', 'DELETE']) {
    const env = mkEnv();
    const r = await http(env, '/mgmt/export?from=2026-10&to=2026-12', { method: m, key: KEY });
    ok(`X2 ${m} /mgmt/export → 405・本文なし・D1 に触らない`, r.status === 405 && r.text === '' && env._prep.length === 0, `${r.status} ${r.text}`);
  }
  const env = mkEnv();
  const r = await http(env, '/mgmt/export?from=2026-10&to=2026-12', { key: KEY });
  ok('X2 GET /mgmt/export（正しい鍵）は POST の判定より前で 200 ok:true', r.status === 200 && r.j && r.j.ok === true, `${r.status} ${r.text.slice(0, 200)}`);
  ok('X2 応答に CORS を付けない・保存させない', r.headers.get('Access-Control-Allow-Origin') === null && r.headers.get('Cache-Control') === 'no-store', J([...r.headers]));
  const r2 = await http(mkEnv(), '/mgmt/export?from=2026-12-01&to=2026-12', { key: KEY });
  ok('X2 HTTP bad_range → 400 {"ok":false,"reason":"bad_range"}', r2.status === 400 && r2.text === '{"ok":false,"reason":"bad_range"}', `${r2.status} ${r2.text}`);
  const r3 = await http(mkEnv({ contractsOk: 0 }), '/mgmt/export?from=2026-10&to=2026-12', { key: KEY });
  ok('X2 HTTP not_ready → 200 {"ok":false,"reason":"not_ready"}', r3.status === 200 && r3.text === '{"ok":false,"reason":"not_ready"}', `${r3.status} ${r3.text}`);
}
// ================= X4 キーの許可リスト・X20 版の印の形 =================
{
  const env = mkEnv();
  addC(env, 'C1', '2026-10-01', '2026-12-31');
  addT(env, jst(2026, 11, 2, 10), { customer_id: 'C1', link_state: 'linked', source: 'instagram', medium: 'paid_social', attended: 'yes' });
  addP(env, '2026-11-02T10', 'instagram', 'meta1', 'cr1', 3);
  const r = await call(env);
  const keys = (o) => Object.keys(o).sort().join(',');
  ok('X4 最上位のキー', keys(r) === 'joins,limits,lp_campaign,lp_daily,members,ok,range,renewal,versions,watermarks,funnel'.split(',').sort().join(','), keys(r));
  ok('X4 members の要素', r.members.length === 3 && r.members.every((x) => keys(x) === 'ended_final,ended_provisional,join_monitor,join_normal,join_rental,join_unknown_class,month,rejoin,roster_as_of,roster_end,roster_prev_end'), J(r.members[0]));
  ok('X4 joins の要素', r.joins.length > 0 && r.joins.every((x) => keys(x) === 'channel,month,n'), J(r.joins));
  ok('X4 funnel の要素', r.funnel.length > 0 && r.funnel.every((x) => keys(x) === 'att_undecided,booked,cancelled,channel,month,no_show,outcome_undecided,visited'), J(r.funnel));
  ok('X4 lp_daily の要素', r.lp_daily.length > 0 && r.lp_daily.every((x) => keys(x) === 'channel,day,hits'), J(r.lp_daily));
  ok('X4 lp_campaign の要素', r.lp_campaign.length > 0 && r.lp_campaign.every((x) => keys(x) === 'campaign,channel,hits,month'), J(r.lp_campaign));
  ok('X4 range・limits', keys(r.range) === 'from,to' && keys(r.limits) === 'bytes,d1_ms,elapsed_ms,rows', J(r.range) + J(r.limits));
  const e2 = mkEnv(); addC(e2, 'C1', '2026-09-01', '2026-10-31'); addC(e2, 'C1', '2026-11-01', '2026-12-31');
  const r2 = await call(e2);
  ok('X4 renewal の要素', r2.renewal.length > 0 && r2.renewal.every((x) => keys(x) === 'due,mode,renewed,undecided'), J(r2.renewal));
  ok('X20 versions は code・spec の2つだけ', keys(r.versions) === 'code,spec' && r.versions.code === MX_VERSIONS.code && r.versions.spec === MX_VERSIONS.spec, J(r.versions));
  ok('X20 watermarks に as_of・contracts・trial・page_hits', keys(r.watermarks) === 'as_of,contracts,page_hits,trial'
     && keys(r.watermarks.contracts) === 'ok,synced_at' && keys(r.watermarks.trial) === 'hb_at,max_received_at' && keys(r.watermarks.page_hits) === 'max_hour_key', J(r.watermarks));
  ok('X20 as_of は契約の同期・心拍の前日と to の末日の小さい方', r.watermarks.as_of === '2026-12-10' && r.watermarks.page_hits.max_hour_key === '2026-11-02T10', J(r.watermarks));
  ok('X4 応答に customer_id を出さない', !J(r).includes('C1') && !J(r2).includes('C1'));
  ok('X19 limits に数値（行・大きさ・D1 の時間・経過時間）', [r.limits.rows, r.limits.bytes, r.limits.d1_ms, r.limits.elapsed_ms].every((x) => Number.isFinite(x)) && r.limits.d1_ms > 0 && r.limits.bytes > 0, J(r.limits));
}
// ================= X5 媒体は14語だけ・表A・表B の各行・slug を返さない =================
{
  ok('X5 媒体は14語', CHANNELS.length === 14 && new Set(CHANNELS).size === 14, J(CHANNELS));
  const TA = [
    [{ route: 'hpb', source: 'instagram' }, 'hpb'],
    [{ source: 'tr_nakano', medium: 'referral_trainer' }, 'referral'],
    [{ source: 'Instagram ', medium: 'paid_social' }, 'meta_ads'],
    [{ source: 'instagram', campaign: 'meta_2026_cr4' }, 'meta_ads'],
    [{ source: 'instagram', medium: 'organic_social' }, 'instagram_organic'],
    [{ source: 'instagram', medium: 'organic' }, 'instagram_organic'],
    [{ source: 'instagram', medium: 'story' }, 'instagram_unknown'],
    [{ source: 'facebook' }, 'facebook'],
    [{ source: 'google', medium: 'cpc' }, 'google_ads'],
    [{ source: 'google', campaign: 'google_brand' }, 'google_ads'],
    [{ source: 'google', medium: 'organic' }, 'google_organic'],
    [{ source: 'google', medium: '' }, 'google_unknown'],
    [{ source: 'line_ads' }, 'line_ads'],
    [{ source: 'line', medium: 'paid_social' }, 'line_ads'],
    [{ source: 'line', medium: 'message' }, 'line_official'],
    [{ source: 'mail' }, 'mail'],
    [{ source: 'none' }, 'direct'],
    [{ source: '' }, 'direct'],
    [{ source: 'unknown' }, 'unknown'],
    [{ source: 'tr_x' }, 'unknown'],                       // 英小文字1字は tr_ の形でない
    [{ source: 'tr_nakano1' }, 'unknown'],                 // 数字入り
    [{ source: 'tr_abcdefghijklm' }, 'unknown'],           // 13字（長さ 5〜15 を超える）
    [{ source: '山田太郎' }, 'unknown'],
  ];
  const env = mkEnv();
  for (const [o, want] of TA) {
    env._db.exec('DELETE FROM trial_log');
    addT(env, jst(2026, 11, 3, 10), o);
    const r = await call(env);
    const got = r.funnel.map((x) => x.channel).join(',');
    ok(`X5 表A ${J(o)} → ${want}`, got === want, got);
  }
  const TB = [
    [['tr_nakano', 'none', 'none'], 'referral'],
    [['instagram', 'meta_1201', 'cr2'], 'meta_ads'],
    [['instagram', 'none', 'ig_bio'], 'instagram_organic'],
    [['instagram', 'none', 'highlight'], 'instagram_organic'],
    [['instagram', 'none', 'cr3'], 'instagram_unknown'],
    [['facebook', 'none', 'none'], 'facebook'],
    [['google', 'google_brand', 'none'], 'google_ads'],
    [['google', 'none', 'none'], 'google_unknown'],
    [['line_ads', 'line_1', 'none'], 'line_ads'],
    [['line', 'none', 'none'], 'line_official'],
    [['mail', 'mail_1', 'mail'], 'mail'],
    [['direct', 'none', 'none'], 'direct'],
    [['none', 'none', 'none'], 'direct'],
    [['other', 'other', 'none'], 'unknown'],
  ];
  for (const [[s, c, ct], want] of TB) {
    env._db.exec('DELETE FROM page_hits');
    addP(env, '2026-11-03T10', s, c, ct, 2);
    const r = await call(env);
    const got = r.lp_daily.map((x) => x.channel).join(',');
    ok(`X5 表B ${s}/${c}/${ct} → ${want}`, got === want && r.lp_daily[0].hits === 2, got);
  }
  //   slug を返さない：体験・入会・LP の全部に tr_nakano・tr_suzuki
  const e2 = mkEnv();
  addC(e2, 'C1', '2026-11-10', '2026-12-31');
  addT(e2, jst(2026, 11, 3, 10), { source: 'tr_nakano', customer_id: 'C1', link_state: 'linked' });
  addT(e2, jst(2026, 11, 4, 10), { source: 'tr_suzuki' });
  addP(e2, '2026-11-03T10', 'tr_suzuki', 'tr_suzuki', 'none');
  const r = await call(e2);
  const s = J(r);
  ok('X5 tr_* は referral に数える（体験・入会・LP）', sumBy(r.funnel, (x) => x.channel === 'referral', 'booked') === 2
     && sumBy(r.joins, (x) => x.channel === 'referral', 'n') === 1 && sumBy(r.lp_daily, (x) => x.channel === 'referral', 'hits') === 1, s.slice(0, 600));
  ok('X5 応答の文字列に slug（nakano・suzuki）が現れない', !/nakano|suzuki/.test(s), s.match(/.{20}(nakano|suzuki).{20}/)?.[0]);
}
// ================= X6 体験の campaign は返さない・LP の campaign は直した値か other =================
{
  const env = mkEnv();
  for (const c of ['山田太郎', '090-1234-5678', 'meta_yamadataro']) addT(env, jst(2026, 11, 5, 10), { source: 'instagram', campaign: c });
  addP(env, '2026-11-05T10', 'instagram', 'meta_ok1', 'cr1');
  addP(env, '2026-11-05T11', 'instagram', 'yamada-taro', 'cr1', 2);   // 書く時点の正規化を通っていない値（替え玉で直接入れた）
  addP(env, '2026-11-05T12', 'instagram', '09012345678', 'cr1', 3);
  addP(env, '2026-11-05T13', 'instagram', 'other', 'cr1', 4);
  const r = await call(env);
  const s = J(r);
  ok('X6 体験の campaign（氏名・電話・自由文）は応答に現れない', !/山田|090-1234|yamadataro/.test(s), s.slice(0, 400));
  const camps = r.lp_campaign.map((x) => x.campaign).sort();
  ok('X6 LP の campaign は CAMPAIGN_RE の形か other だけ（外れた値は other にまとめる）', J(camps) === J(['meta_ok1', 'other']) && !/yamada|09012345678/.test(s), J(r.lp_campaign));
  ok('X6 other にまとめた hits は足し合わせ', (r.lp_campaign.find((x) => x.campaign === 'other') || {}).hits === 9, J(r.lp_campaign));
}
// ================= X7 契約2行（月途中の入会）は1人 =================
{
  const env = mkEnv();
  addC(env, 'C1', '2026-10-15', '2026-10-31', { mode: 'ticket' });
  addC(env, 'C1', '2026-11-01', '2026-12-31', { mode: 'monthly' });
  const r = await call(env);
  ok('X7 入会1（10月）', mem(r, '2026-10').join_normal === 1 && sumBy(r.members, () => true, 'join_normal') === 1, J(r.members));
  ok('X7 在籍1', mem(r, '2026-12').roster_as_of === 1 && mem(r, '2026-11').roster_end === 1, J(r.members));
  ok('X7 入会月のチケット行は更新の候補に入らない', sumBy(r.renewal, () => true, 'due') === 0, J(r.renewal));
}
// ================= X8 60日以内の切り替えは終了にしない（59・60・61日）=================
{
  const run = async (gapStart) => {
    const env = mkEnv();
    addC(env, 'C1', '2026-06-01', '2026-08-31');
    addC(env, 'C1', gapStart, '2026-12-31');
    return call(env, '2026-08', '2026-10');
  };
  const r59 = await run('2026-10-29'), r60 = await run('2026-10-30'), r61 = await run('2026-10-31');
  const ended = (r) => sumBy(r.members, () => true, 'ended_final') + sumBy(r.members, () => true, 'ended_provisional');
  const rejoin = (r) => sumBy(r.members, () => true, 'rejoin');
  ok('X8 59日後に開始 → 同じ続き・終了0・復帰0', ended(r59) === 0 && rejoin(r59) === 0, J(r59.members));
  ok('X8 60日ちょうど → 同じ続き・終了0・復帰0', ended(r60) === 0 && rejoin(r60) === 0, J(r60.members));
  ok('X8 61日後 → 8月に終了（確定）1・10月に復帰1', mem(r61, '2026-08').ended_final === 1 && mem(r61, '2026-10').rejoin === 1 && ended(r61) === 1, J(r61.members));
}
// ================= X9 終了は60日を過ぎるまで暫定 =================
{
  const save = NOW;
  NOW = jst(2026, 12, 30, 12);                 // as_of 2026-12-29＝10/31 の59日後
  let env = mkEnv(); addC(env, 'C1', '2026-08-01', '2026-10-31');
  let r = await call(env);
  ok('X9 as_of が月末＋59日 → 暫定1・確定0', r.watermarks.as_of === '2026-12-29' && mem(r, '2026-10').ended_provisional === 1 && mem(r, '2026-10').ended_final === 0, J(r.members) + r.watermarks.as_of);
  NOW = jst(2026, 12, 31, 12);                 // as_of 2026-12-30＝60日後
  env = mkEnv(); addC(env, 'C1', '2026-08-01', '2026-10-31');
  r = await call(env);
  ok('X9 as_of が月末＋60日 → 確定1・暫定0', mem(r, '2026-10').ended_final === 1 && mem(r, '2026-10').ended_provisional === 0, J(r.members));
  NOW = save;
}
// ================= X10 在籍は contracts.status だけで決まる =================
{
  const mk = async (withCustomers) => {
    const env = mkEnv();
    ['active', 'ended', 'pending_approval', 'rejected'].forEach((st, i) => addC(env, 'C' + i, '2026-11-01', '2026-12-31', { status: st }));
    if (withCustomers) for (let i = 0; i < 4; i++) env._db.prepare("INSERT INTO customers (customer_id, name, contract_status, created_at, updated_at) VALUES (?, '架空', '退会', 1, 1)").run('C' + i);
    return call(env);
  };
  const a = await mk(false), b = await mk(true);
  ok('X10 在籍は active と ended だけ（2人）', mem(a, '2026-12').roster_as_of === 2 && mem(a, '2026-11').join_normal === 2, J(a.members));
  ok('X10 customers.contract_status を全員「退会」にしても変わらない', J(a.members) === J(b.members) && J(a.joins) === J(b.joins));
}
// ================= X11 開始前の契約は在籍に入らない =================
{
  const env = mkEnv(); addC(env, 'C1', '2026-11-05', '2026-12-31');
  const r = await call(env);
  ok('X11 開始日が月末より後 → その月の在籍0', mem(r, '2026-10').roster_end === 0 && mem(r, '2026-11').roster_prev_end === 0 && mem(r, '2026-11').roster_end === 1, J(r.members));
}
// ================= X12・X22 区分と mode の許可リスト =================
{
  const env = mkEnv();
  addC(env, 'N1', '2026-11-01', '2026-12-31', { course: '通常' });
  addC(env, 'N2', '2026-11-01', '2026-12-31', { course: 'フルサポート' });
  addC(env, 'R1', '2026-11-01', '2026-12-31', { course: 'レンタル' });
  addC(env, 'R2', '2026-11-01', '2026-12-31', { course: '通常', rental: 1 });
  addC(env, 'M1', '2026-11-01', '2026-12-31', { course: 'モニター' });
  addC(env, 'U1', '2026-11-01', '2026-12-31', { course: 'ライト' });
  addC(env, 'U2', '2026-11-01', '2026-12-31', { course: '' });
  addC(env, 'U3', '2026-11-01', '2026-12-31', { course: 'xyz' });
  const m = mem(await call(env), '2026-11');
  ok('X12/X22 通常・フルサポート→normal 2／レンタル・rental=1→rental 2／モニター→monitor 1／ライト・空・見知らぬ語→unknown_class 3',
     m.join_normal === 2 && m.join_rental === 2 && m.join_monitor === 1 && m.join_unknown_class === 3, J(m));
  const e2 = mkEnv();
  addC(e2, 'W1', '2026-09-01', '2026-10-31', { mode: 'weird' });
  addC(e2, 'W2', '2026-10-05', '2026-10-31', { mode: '' });
  addC(e2, 'W2', '2026-11-01', '2026-12-31', { mode: 'monthly' });
  const r2 = await call(e2);
  const u = r2.renewal.find((x) => x.mode === 'unknown') || {};
  ok('X22 mode weird・空 → unknown の行（入会月のチケット行の除外に当たらない）', u.due === 2 && u.renewed === 1 && u.undecided === 1 && r2.renewal.every((x) => ['monthly', 'ticket', 'unknown'].includes(x.mode)), J(r2.renewal));
}
// ================= X13〜X15 結び付けと経路不明 =================
{
  const env = mkEnv();
  addC(env, 'C1', '2026-11-10', '2026-12-31');
  const t = jst(2026, 11, 2, 10);
  addT(env, t, { customer_id: 'C1', link_state: 'linked', source: 'instagram', medium: 'paid_social' });
  for (const ls of ['', 'ambiguous', 'none']) addT(env, t, { customer_id: 'C1', link_state: ls, source: 'google', medium: 'organic' });
  addT(env, t, { customer_id: '', link_state: 'linked', source: 'google', medium: 'organic' });
  addT(env, t, { customer_id: 'C2', link_state: 'linked', source: 'google', medium: 'organic' });
  addT(env, jst(2026, 11, 11, 0), { customer_id: 'C1', link_state: 'linked', source: 'google', medium: 'organic' });   // 入会の翌日 00:00 JST＝入会より後
  const r = await call(env);
  ok('X13 linked かつ同じ customer_id・入会の日まで の行だけが入会の媒体', J(r.joins) === J([{ month: '2026-11', channel: 'meta_ads', n: 1 }]), J(r.joins));
  const e2 = mkEnv();
  addC(e2, 'A', '2026-11-10', '2026-12-31'); addC(e2, 'B', '2026-11-10', '2026-12-31'); addC(e2, 'D', '2026-11-10', '2026-12-31');
  addT(e2, t, { customer_id: 'A', link_state: 'linked', source: 'instagram', medium: 'paid_social' });
  addT(e2, t, { customer_id: 'A', link_state: 'linked', source: 'google', medium: 'organic' });
  addT(e2, t, { customer_id: 'B', link_state: 'linked', source: 'threads' });
  addT(e2, t, { customer_id: 'B', link_state: 'linked', source: 'instagram', medium: 'paid_social' });
  const r2 = await call(e2);
  const n = (ch) => sumBy(r2.joins, (x) => x.channel === ch, 'n');
  ok('X14 媒体が2つ → unk:multi 1・どちらの媒体にも0', n('unk:multi') === 1 && n('meta_ads') === 0 && n('google_organic') === 0, J(r2.joins));
  ok('X15 許可外の source → unk:bad_value 1', n('unk:bad_value') === 1, J(r2.joins));
  ok('X13 体験の行が無い入会 → unk:no_link 1', n('unk:no_link') === 1, J(r2.joins));
  ok('X13 入会の媒体の語は14語＋unk:3つだけ', r2.joins.every((x) => CHANNELS.includes(x.channel) || ['unk:no_link', 'unk:multi', 'unk:bad_value'].includes(x.channel)));
}
// ================= X16 更新は顧客単位・次の契約は1件・月額とチケットは別の行 =================
{
  const env = mkEnv();
  addC(env, 'R', '2026-09-01', '2026-10-31'); addC(env, 'R', '2026-11-01', '2026-11-30');
  addC(env, 'R', '2026-12-01', '2026-12-31'); addC(env, 'R', '2026-12-01', '2027-01-31');
  addC(env, 'T', '2026-08-01', '2026-08-31'); addC(env, 'T', '2026-09-01', '2026-10-31', { mode: 'ticket' }); addC(env, 'T', '2026-11-01', '2026-12-31', { mode: 'ticket' });
  const r = await call(env);
  const mo = r.renewal.find((x) => x.mode === 'monthly') || {}, ti = r.renewal.find((x) => x.mode === 'ticket') || {};
  ok('X16 月額：候補2行・次2行でも分母1・分子1', mo.due === 1 && mo.renewed === 1 && mo.undecided === 0, J(r.renewal));
  ok('X16 チケットは別の行：分母1・分子1', ti.due === 1 && ti.renewed === 1, J(r.renewal));
}
// ================= X17 範囲は暦の月だけ・月の境目 =================
{
  for (const [f, t] of [['2026-12-01', '2026-12'], ['2026-13', '2026-12'], ['2026-1', '2026-12'], ['2026-12', '2026-11'], ['2026-09', '2026-12'], ['2026-12', '2027-01'], ['', ''], [202610, 202612]]) {
    const env = mkEnv();
    const r = await mgmtExport(env, { key: KEY, from: f, to: t });
    ok(`X17 ${J(f)}〜${J(t)} → bad_range（D1 に触らない）`, J(r) === '{"ok":false,"reason":"bad_range"}' && env._prep.filter((q) => !/mgmt_export_log/.test(q)).length === 0, J(r));
  }
  for (const [f, t] of [['2026-10', '2026-12'], ['2026-12', '2026-12']]) {
    const r = await mgmtExport(mkEnv(), { key: KEY, from: f, to: t });
    ok(`X17 ${f}〜${t} は通る`, r.ok === true, J(r).slice(0, 100));
  }
  const env = mkEnv();
  addT(env, jst(2026, 9, 30, 23, 59, 59, 999));
  addT(env, jst(2026, 10, 1, 0, 0));
  addT(env, jst(2026, 10, 31, 23, 59, 59, 999));
  addT(env, jst(2026, 11, 1, 0, 0));
  addT(env, jst(2026, 11, 30, 23, 59, 59, 999));
  addT(env, jst(2026, 12, 1, 0, 0));
  const r = await call(env, '2026-10', '2026-11');
  const b = (m) => sumBy(r.funnel, (x) => x.month === m, 'booked');
  ok('X17 月初 00:00 JST・末日 23:59:59.999 JST は正しい月、範囲外（前月末・翌月1日 00:00）は入らない', b('2026-10') === 2 && b('2026-11') === 2 && r.funnel.length === 2 && r.watermarks.as_of === '2026-11-30', J(r.funnel));
}
// ================= X18・X24 同期が古ければ答えない（watermark の組み合わせ）=================
{
  const nr = '{"ok":false,"reason":"not_ready"}';
  const cases = [
    ['契約の同期が27時間前', { contractsAgeMs: 27 * H }],
    ['契約の同期 ok=0', { contractsOk: 0 }],
    ['契約の同期の行なし', { contractsRow: false }],
    ['体験の心拍が46分前', { hbAgeMs: 46 * MIN }],
    ['体験の心拍なし', { hb: false }],
    ['X24 契約が新しく体験が古い', { contractsAgeMs: H, hbAgeMs: 2 * H }],
    ['X24 契約が古く体験が新しい', { contractsAgeMs: 30 * H, hbAgeMs: MIN }],
  ];
  for (const [n, o] of cases) {
    const env = mkEnv(o); addC(env, 'C1', '2026-11-01', '2026-12-31');
    const r = await call(env);
    ok(`X18 ${n} → not_ready（何も返さない）`, J(r) === nr && !env._batch.includes(6), J(r).slice(0, 120));
  }
  const ok26 = await call(mkEnv({ contractsAgeMs: 26 * H, hbAgeMs: 45 * MIN }));
  ok('X18 26時間ちょうど・45分ちょうどは答える', ok26.ok === true, J(ok26).slice(0, 120));
  //   体験の表の形が違う → not_ready
  const e3 = mkEnv(); e3._db.exec('ALTER TABLE trial_log ADD COLUMN extra TEXT');
  const r3 = await call(e3);
  ok('X18 体験の表の形が違う → not_ready', J(r3) === nr, J(r3));
  //   page_hits だけ古い → ok:true で古い max_hour_key
  const e4 = mkEnv(); addP(e4, '2026-10-01T09', 'direct', 'none', 'none');
  const r4 = await call(e4);
  ok('X24 page_hits だけ古い → ok:true・max_hour_key は古い値', r4.ok === true && r4.watermarks.page_hits.max_hour_key === '2026-10-01T09', J(r4.watermarks));
  //   as_of より後の体験は数えない
  const e5 = mkEnv(); addT(e5, jst(2026, 12, 10, 23, 59)); addT(e5, jst(2026, 12, 11, 0, 0));
  const r5 = await call(e5);
  ok('X18 as_of（12/10）より後の体験は数えない', sumBy(r5.funnel, () => true, 'booked') === 1, J(r5.funnel));
}
// ================= X21 as_of より後に始まる契約 =================
{
  const env = mkEnv();
  addC(env, 'F1', '2026-12-11', '2027-01-31');                                   // as_of の翌日に開始
  addC(env, 'F2', '2026-09-01', '2026-11-30'); addC(env, 'F2', '2026-12-30', '2027-01-31');   // 最後の続きの終了から30日後の未来の契約
  addC(env, 'F3', '2026-10-01', '2026-12-31');                                   // as_of より後に終わる
  const r = await call(env);
  const all = (k) => sumBy(r.members, () => true, k);
  ok('X21 as_of の翌日に始まる契約 → 入会0・在籍0（F1。入会は範囲内の F3 だけ）', all('join_normal') === 1 && mem(r, '2026-12').roster_as_of === 1, J(r.members));
  ok('X21 未来の契約がある続きは終了0・as_of より後に終わる契約も終了0', all('ended_final') === 0 && all('ended_provisional') === 0, J(r.members));
  const mo = r.renewal.find((x) => x.mode === 'monthly') || {};
  ok('X21 未来の契約は更新の分子に入る', mo.due === 1 && mo.renewed === 1, J(r.renewal));
}
// ================= X23 更新は同じ続きの中だけ・復帰は更新にしない =================
{
  let env = mkEnv(); addC(env, 'U1', '2026-09-01', '2026-10-31'); addC(env, 'U1', '2026-11-01', '2026-12-31');
  let r = await call(env);
  let mo = r.renewal.find((x) => x.mode === 'monthly') || {};
  ok('X23 終了の翌日に次 → 更新1・復帰0', mo.renewed === 1 && sumBy(r.members, () => true, 'rejoin') === 0, J(r.renewal));
  env = mkEnv(); addC(env, 'U2', '2026-09-01', '2026-10-08'); addC(env, 'U2', '2026-12-08', '2026-12-31');
  r = await call(env);
  mo = r.renewal.find((x) => x.mode === 'monthly') || {};
  ok('X23 終了から61日後に次 → 更新0（決着済み）・12月に復帰1', mo.due === 1 && mo.renewed === 0 && mo.undecided === 0 && mem(r, '2026-12').rejoin === 1, J(r.renewal) + J(r.members));
}
// ================= X19 負荷の上限（2,001行で止める・合計2,000行・D1 の文の数）=================
{
  //   S6 だけで2,001行 → too_large（S5 は 日×媒体＝最大 92日×12語＝1,104行 で 2,001 に届かない。だから S6 で確かめる）
  const env = mkEnv();
  for (let i = 0; i < 2001; i++) addP(env, '2026-11-0' + (1 + (i % 9)) + 'T10', 'mail', 'mail' + i, 'mail');
  const r = await call(env);
  ok('X19 1つの文が2,001行 → too_large（JSON を作らない）', J(r) === '{"ok":false,"reason":"too_large"}', J(r).slice(0, 120));
  const log = env._db.prepare('SELECT reason, rows FROM mgmt_export_log').all();
  ok('X19 too_large は mgmt_export_log に残る', log.length === 1 && log[0].reason === 'too_large', J(log));
  //   各文は2,000行以下だが合計が2,001行 → too_large
  const e2 = mkEnv();
  const days = []; for (let d = new Date(Date.UTC(2026, 9, 1)); d <= new Date(Date.UTC(2026, 11, 10)); d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  const SRC = [['tr_ab', 'none', 'none'], ['instagram', 'meta1', 'cr1'], ['instagram', 'none', 'bio'], ['instagram', 'none', 'cr1'], ['facebook', 'none', 'none'], ['google', 'google1', 'none'],
               ['google', 'none', 'none'], ['line_ads', 'none', 'none'], ['line', 'none', 'none'], ['mail', 'none', 'mail'], ['direct', 'none', 'none'], ['other', 'other', 'none']];
  const ins = e2._db.prepare('INSERT INTO page_hits (hour_key, page, source, campaign, content, hits) VALUES (?, ?, ?, ?, ?, ?)');
  e2._db.exec('BEGIN'); for (const d of days) for (const [s, c, ct] of SRC) ins.run(d + 'T10', 'lp', s, c, ct, 1); e2._db.exec('COMMIT');
  const base = await call(e2);
  ok('X19 基準：S5 は 71日×12語＝852行', base.ok === true && base.lp_daily.length === 852, base.ok ? String(base.lp_daily.length) : J(base));
  const baseRows = base.limits.rows;
  const extra = MX_LIMITS.MAX_ROWS - baseRows;                      // ちょうど2,000行にする
  e2._db.exec('BEGIN'); for (let i = 0; i < extra; i++) ins.run('2026-10-02T11', 'lp', 'mail', 'bulkup' + String(i).padStart(30, 'x').slice(0, 30), 'mail', 1); e2._db.exec('COMMIT');
  const atMax = await call(e2);
  const bytes = atMax.ok ? Buffer.byteLength(J(atMax)) : -1;
  ok('X19 合計ちょうど2,000行は返す・大きさは256KB 以下', atMax.ok === true && atMax.limits.rows === 2000 && bytes <= 256 * 1024, `rows=${atMax.limits && atMax.limits.rows} bytes=${bytes}`);
  console.log(`   実測：2,000行（S5 ${atMax.lp_daily.length}行＋S6 ${atMax.lp_campaign.length}行・campaign は最長36字）の応答 = ${bytes} バイト（limits.bytes=${atMax.limits && atMax.limits.bytes}）`);
  ins.run('2026-10-02T12', 'lp', 'mail', 'bulkupzz', 'mail', 1);
  const over = await call(e2);
  ok('X19 各文は2,000行以下でも合計2,001行 → too_large', J(over) === '{"ok":false,"reason":"too_large"}', J(over).slice(0, 120));
  //   D1 の文の数：集計は W＋batch 6本＝7本（他に表の形の確かめ2本・記録1本）
  const e3 = mkEnv();
  const r3 = await call(e3);
  ok('X19 集計の文は7本（W 1本＋batch 1回に6本）', r3.ok === true && aggCount(e3) === 7 && e3._batch.length === 2 && e3._batch[0] === 6, `agg=${aggCount(e3)} batch=${J(e3._batch)}`);
  ok('X19 記録は書く・古い行を消すの2本を1回の batch で', J(e3._batch) === '[6,2]', J(e3._batch));
  ok('X19 D1 の文は全部で11本（集計7・表の形の確かめ2・記録2）', e3._prep.length === 11, `prepare=${e3._prep.length} ${J(e3._prep.map((q) => q.slice(0, 30)))}`);
}
// ================= X19 大きさの上限（256KB）を判定する =================
{
  ok('X19 大きさの上限は 256KB', MX_LIMITS.MAX_BYTES === 256 * 1024, String(MX_LIMITS.MAX_BYTES));
  const save = MX_LIMITS.MAX_BYTES;
  const env = mkEnv(); for (let i = 0; i < 40; i++) addP(env, '2026-11-02T10', 'mail', 'mail' + i, 'mail');
  const big = await call(env);
  ok('X19 基準：上限の内なら返す', big.ok === true && big.limits.bytes > 2000, J(big.limits));
  MX_LIMITS.MAX_BYTES = big.limits.bytes - 1;                // 2,000行では 256KB に届かないので、上限の側を下げて超えた日を今作る
  const r = await call(env);
  MX_LIMITS.MAX_BYTES = save;
  ok('X19 大きさが上限を超えたら JSON を返さず too_large', J(r) === '{"ok":false,"reason":"too_large"}', J(r).slice(0, 120));
  const log = env._db.prepare('SELECT reason FROM mgmt_export_log ORDER BY id').all().map((x) => x.reason);
  ok('X19 大きさの超過は記録にも too_large', J(log) === '["ok","too_large"]', J(log));
}
// ================= X26 記録は180日より古い行を消す =================
{
  const env = mkEnv();
  const ins = env._db.prepare("INSERT INTO mgmt_export_log (at, via, reason) VALUES (?, 'rpc', 'ok')");
  ins.run(NOW - 181 * 86400000); ins.run(NOW - 179 * 86400000);
  const r = await call(env);
  const ats = env._db.prepare('SELECT at FROM mgmt_export_log ORDER BY at').all().map((x) => x.at);
  ok('X26 記録を書くとき181日前の行は消え・179日前の行と今回の行は残る', r.ok === true && J(ats) === J([NOW - 179 * 86400000, NOW]), J(ats));
  ok('X26 保持は180日', MX_LIMITS.LOG_KEEP_MS === 180 * 86400000);
  const e2 = mkEnv(); e2._db.prepare("INSERT INTO mgmt_export_log (at, via, reason) VALUES (?, 'rpc', 'ok')").run(NOW - 400 * 86400000);
  await mgmtExport(e2, { key: KEY, from: '2026-13', to: '2026-12' });
  ok('X26 失敗（bad_range）の記録でも古い行を消す', e2._db.prepare('SELECT COUNT(*) AS n FROM mgmt_export_log WHERE at < ?').get(NOW - 180 * 86400000).n === 0);
}
// ================= X25 本物の SQLite で完成文が流れる・設計書の文と一字一句同じ =================
{
  const names = ['W', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
  const nParams = { W: 0, S1: 3, S2: 4, S3: 3, S4: 5, S5: 3, S6: 3 };
  ok('X25 文は W・S1〜S6 の7本', J(MX_STMTS.map((s) => s.name)) === J(names), J(MX_STMTS.map((s) => s.name)));
  for (const s of MX_STMTS) {
    const want = readFileSync(join(HERE, 'fixtures/mgmt-export-sql', s.name + '.sql'), 'utf8').replace(/\n$/, '');
    ok(`X25 ${s.name} は設計書の完成文と一字一句同じ（表A・表B の CASE を組み立てた後）`, s.sql === want, firstDiff(s.sql, want));
    ok(`X25 ${s.name} に渡す値の数は ${nParams[s.name]}`, s.n === nParams[s.name], String(s.n));
  }
  //   渡す値が1つ多いと SQLite が断る（文ごとに数を合わせる決まりの根拠）
  const db = makeDb();
  const s2 = MX_STMTS.find((s) => s.name === 'S2');
  let threw = false; try { db.prepare(s2.sql).all('2026-12-10', '2026-10-01', '2026-12-31', 1, 2); } catch (_) { threw = true; }
  ok('X25 値が1つ多いと SQLite が断る', threw);
  //   sqlite3 CLI（設計で確かめた 3.43 系）でも同じ結果になる。node:sqlite と版が違うので2つの版で流す
  const cli = spawnSync('sqlite3', ['-version'], { encoding: 'utf8' });
  if (cli.status !== 0) { ok('X25 sqlite3 CLI がある（ops/cloud-setup.sh が入れる）', false, 'sqlite3 が見つからない'); }
  else {
    const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'mx-'));
    const file = join(dir, 'd.db');
    const fdb = new DatabaseSync(file);
    fdb.exec(readFileSync(join(HERE, '../schema.sql'), 'utf8'));
    for (const f of (await import('node:fs')).readdirSync(join(HERE, '../migrations')).filter((x) => x.endsWith('.sql')).sort()) {
      try { fdb.exec(readFileSync(join(HERE, '../migrations', f), 'utf8')); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
    }
    const fake = { _db: fdb };
    addC(fake, 'C1', '2026-10-15', '2026-10-31', { mode: 'ticket' }); addC(fake, 'C1', '2026-11-01', '2026-11-30');
    addC(fake, 'C2', '2026-06-01', '2026-08-31'); addC(fake, 'C2', '2026-10-31', '2026-12-31');
    addC(fake, 'C3', '2026-09-01', '2026-10-31', { course: 'ライト', mode: 'weird' });
    addT(fake, jst(2026, 10, 2, 10), { customer_id: 'C1', link_state: 'linked', source: 'instagram', medium: 'paid_social', attended: 'yes', outcome: 'joined' });
    addT(fake, jst(2026, 11, 2, 10), { source: 'tr_nakano', attended: 'no' });
    addP(fake, '2026-11-02T10', 'instagram', 'meta1', 'cr1', 3);
    fdb.close();
    const P = ['2026-12-10', '2026-10-01', '2026-12-31', jst(2026, 12, 10, 23, 59, 59, 999), jst(2026, 10, 1)];
    const ndb = new DatabaseSync(file);
    let same = 0;
    for (const s of MX_STMTS) {
      const args = P.slice(0, s.n);
      const viaNode = ndb.prepare(s.sql).all(...args).map((r) => Object.assign({}, r));
      const script = '.mode json\n.param init\n' + args.map((v, i) => `.param set ?${i + 1} ${typeof v === 'number' ? v : '"\'' + v + '\'"'}`).join('\n') + '\n' + s.sql + ';\n';
      const out = spawnSync('sqlite3', [file], { input: script, encoding: 'utf8' });
      let viaCli = null; try { viaCli = out.stdout.trim() ? JSON.parse(out.stdout) : []; } catch (_) {}
      const eq = viaCli && J(viaCli) === J(viaNode);
      if (eq) same++;
      ok(`X25 ${s.name} が sqlite3 CLI（${cli.stdout.split(' ')[0]}）と node:sqlite で同じ結果`, eq, `cli=${(out.stderr || out.stdout).slice(0, 200)} node=${J(viaNode).slice(0, 200)}`);
    }
    ndb.close();
    rmSync(dir, { recursive: true, force: true });
    ok('X25 7本とも結果の行がある文を含む（空振りで通っていない）', same === 7);
  }
}
function firstDiff(a, b) {
  const n = Math.min(a.length, b.length); let i = 0; while (i < n && a[i] === b[i]) i++;
  return i === n && a.length === b.length ? '' : `位置 ${i}: 実装=${J(a.slice(i, i + 40))} 設計=${J(b.slice(i, i + 40))}`;
}

console.log(fail ? `mgmt-export: ${fail} 失敗 / ${pass} 通過` : `mgmt-export: 全部通過（${pass}）`);
process.exit(fail ? 1 : 0);
