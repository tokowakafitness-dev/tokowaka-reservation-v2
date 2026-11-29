// 設計72：公式 LINE の webhook（受け口）を Worker へ（段A）・2026-11-28
//   実行: node worker/test/line-webhook.test.js
//
//   入口（worker.fetch の /line/webhook・scheduled 相当の runLineCron・/line/testers・/quota/status?linewh=1）から通す。
//   D1 は本物の SQLite（全 migration）。LINE と GAS は fetch の身代わり。waitUntil は捕まえて待つ（途中で止めることもできる）
//   W1 署名／W2 受付の確定と重複／W2b D1 が使えない／W2c 途中で落ちた／W3 振り分け表／W4 GAS と文面の突き合わせ（GAS の元のコードを vm で）／
//   W4b 前回値の出所／W4c 同時の二度押し・待ちの境界／W4d 書き込みと返信の失敗／W5 転送／W5b 送信権／W6 計測／W7 機密の目印／
//   W8 スイッチ／W9 警報／W10 /line/testers
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import worker from '../src/index.js';
import { _deps, runLineCron, claimOutbox, classify } from '../src/routes/line-webhook.js';
import { makeEnv, seed, makeNet, postWebhook, msg, tap, follow, evId, jstMs, applySchema } from './_line-harness.mjs';
import { makeSyncBody } from './_line-sync-body.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const clock = { t: jstMs('2026-12-01', 9) };
_deps.now = () => clock.t;
_deps.sleep = async (ms) => { clock.t += ms; };
const net = makeNet(clock);
const logs = [];
for (const k of ['log', 'warn', 'error']) { const orig = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(' ')); if (k === 'log') orig(...a); }; }
const T = 'U_TESTER_0001', M = 'U_MEMBER_0002';

function fresh(opt = {}) {
  const env = makeEnv(opt);
  seed(env._db, opt);
  net.reply.length = 0; net.push.length = 0; net.gas.length = 0; net.gasRaw.length = 0;
  net.replyStatus = () => 200; net.pushStatus = () => 200; net.gasFn = () => ({ status: 200, body: '{"success":true}' }); net.hang = null;
  return env;
}
const q1 = (env, sql, ...a) => { const r = env._db.prepare(sql).get(...a); return r ? Object.assign({}, r) : null; };
const qa = (env, sql, ...a) => env._db.prepare(sql).all(...a).map((r) => Object.assign({}, r));
const qn = (env, sql, ...a) => Number(Object.values(q1(env, sql, ...a))[0]);
const stat = (env, key) => qn(env, `SELECT COALESCE(SUM(n), 0) AS n FROM line_wh_stat WHERE key = ?`, key);
async function send(env, events, opt) { const r = await postWebhook(worker, env, { destination: 'Udest', events }, opt); await r.done; return r; }
const replyTexts = () => net.reply.map((p) => p.messages.map((m) => (m.type === 'text' ? m.text : '[flex:' + m.altText + ']')).join(' / '));

// ============================================================ W1 署名
{
  let env = fresh();
  const body = { destination: 'x', events: [msg(T, '70.1')] };
  let r = await postWebhook(worker, env, body);
  await r.done;
  ok('W1-1 正しい署名 → 200', r.status === 200);

  for (const [name, opt] of [['欠落', { sig: null }], ['不一致', { secret: 'other-secret' }], ['壊れた base64', { sig: '%%%%' }], ['長さ違い', { sig: Buffer.from('abc').toString('base64') }]]) {
    env = fresh(); env._calls = 0;
    r = await postWebhook(worker, env, body, opt);
    await r.done;
    ok(`W1-2 署名の${name} → 401・D1 に0回・返信も転送も0`, r.status === 401 && env._calls === 0 && net.reply.length === 0 && net.gas.length === 0, `status=${r.status} calls=${env._calls}`);
  }
  env = fresh({ vars: { LINE_CHANNEL_SECRET: '' } }); env._calls = 0;
  r = await postWebhook(worker, env, body, { secret: 'x' });
  ok('W1-3 鍵なし → 503・D1 に0回', r.status === 503 && env._calls === 0);
  env = fresh(); env._calls = 0;
  r = await postWebhook(worker, env, { destination: 'x', events: [] });
  ok('W1-4 空の events（検証）→ 200・D1 に0回・転送0', r.status === 200 && env._calls === 0 && net.gas.length === 0);
  env = fresh(); env._calls = 0;
  r = await postWebhook(worker, env, '{not json');
  ok('W1-5 JSON でない → 400・D1 に0回', r.status === 400 && env._calls === 0);
  r = await postWebhook(worker, env, { events: 'x' });
  ok('W1-6 events が配列でない → 400', r.status === 400 && env._calls === 0);
  r = await postWebhook(worker, env, body, { method: 'GET' });
  ok('W1-7 POST 以外 → 405', r.status === 405);
  r = await postWebhook(worker, env, { destination: 'x', events: [msg(T, 'x'.repeat(1024 * 1024))] });
  ok('W1-8 1MB 超 → 413・D1 に0回', r.status === 413 && env._calls === 0);
  //   ★署名は生のバイト列で見る（空白を1つ足した本文に元の署名 → 401）
  env = fresh();
  const s = JSON.stringify(body);
  const { sign } = await import('./_line-harness.mjs');
  const sig = await sign(env.LINE_CHANNEL_SECRET, s);
  r = await postWebhook(worker, env, s + ' ', { sig });
  ok('W1-9 本文を1バイト変える → 401', r.status === 401);
}

// ============================================================ W2 受付の確定と重複
{
  const env = fresh();
  const ev = msg(T, '70.4');
  const r = await postWebhook(worker, env, { destination: 'x', events: [ev] });
  const atResponse = qn(env, `SELECT COUNT(*) FROM line_wh_seen WHERE event_id = ?`, ev.webhookEventId);
  await r.done;
  ok('W2-1 ★応答を見た時点で受付の行がある', r.status === 200 && atResponse === 1, `rows=${atResponse}`);
  ok('W2-2 体重を記録して返信1回', net.reply.length === 1 && qn(env, `SELECT COUNT(*) FROM body_measurements WHERE customer_id = 'C1'`) === 1);
  await send(env, [ev]);
  ok('W2-3 同じ eventId をもう一度 → 返信も転送も記録も増えない・dup を数える', net.reply.length === 1 && net.gas.length === 0
    && qn(env, `SELECT COUNT(*) FROM body_measurements WHERE customer_id = 'C1'`) === 1 && stat(env, 'dup') === 1);
  //   同じ要求の中に同じ eventId が2つ
  const env2 = fresh();
  const e2 = msg(M, 'こんにちは');
  await send(env2, [e2, { ...e2 }]);
  ok('W2-4 1つの要求に同じ eventId が2つ → 転送の束に1つだけ', net.gas.length === 1 && net.gas[0].events.length === 1 && stat(env2, 'dup') === 1);
  //   webhookEventId なし → 受付に入れず転送・no_event_id
  const env3 = fresh();
  await send(env3, [msg(T, '70.0', { id: '' })]);
  ok('W2-5 webhookEventId なし → Worker は処理せず転送・no_event_id', net.reply.length === 0 && net.gas.length === 1 && stat(env3, 'no_event_id') === 1);
}

// ============================================================ W2b D1 が使えない
{
  for (const [name, gasFn, want] of [['GAS が success:true', () => ({ status: 200, body: '{"success":true}' }), 200],
    ['GAS が success:false', () => ({ status: 200, body: '{"success":false,"code":"UNAUTHORIZED"}' }), 500],
    ['GAS が打ち切り', () => ({ throwName: 'TimeoutError' }), 500]]) {
    const env = fresh();
    env._failRe = /INSERT INTO line_wh_seen/;
    net.gasFn = gasFn;
    const payload = { destination: 'x', events: [msg(T, '70.5'), follow('U_NEW_0009')] };
    const r = await postWebhook(worker, env, payload);
    await r.done;
    ok(`W2b-1 受付の batch が例外・${name} → ${want}・Worker は返信も記録もしない`, r.status === want && net.reply.length === 0
      && qn(env, `SELECT COUNT(*) FROM body_measurements`) === 0, `status=${r.status}`);
    ok(`W2b-2 ${name}：元の本文をそのまま1回だけ同期で転送`, net.gasRaw.length === 1 && net.gasRaw[0] === JSON.stringify(payload));
  }
  const env = fresh({ vars: { GAS_WEBHOOK_URL: '' } });
  env._failRe = /INSERT INTO line_wh_seen/;
  const r = await postWebhook(worker, env, { destination: 'x', events: [msg(T, '70.5')] });
  ok('W2b-3 D1 が使えず URL も無い → 500', r.status === 500 && net.gas.length === 0);
  ok('W2b-4 console は固定の語だけ（d1_down）', logs.some((l) => l === 'line_wh d1_down'));
}

// ============================================================ W2c 途中で落ちた（waitUntil を捨てる）
{
  //   体重の処理が開始の前で止まる → 2分後の見回りが lost を数えて警報 → 止めていた処理が動いても副作用0回
  const env = fresh();
  env._blockRe = /SET state = 'processing'/;
  const ev = msg(T, '70.6');
  const r = await postWebhook(worker, env, { destination: 'x', events: [ev, msg(M, 'こんにちは')] });
  ok('W2c-1 応答は 200（受付は確定済み）', r.status === 200);
  await new Promise((res) => setTimeout(res, 20));
  clock.t += 2 * 60000 + 1000;
  const blocked = env._blocked.splice(0); env._blockRe = null;
  await runLineCron(env, clock.t);
  ok('W2c-2 見回りが worker_lost と fwd_lost_msg を数える', stat(env, 'worker_lost') === 1 && stat(env, 'fwd_lost_msg') === 1, `wl=${stat(env, 'worker_lost')} fl=${stat(env, 'fwd_lost_msg')}`);
  ok('W2c-3 オーナーへ警報が1通（固定の文）', net.push.filter((p) => /失敗があります/.test(p.messages[0].text)).length === 1);
  blocked.forEach((f) => f());
  await r.done;
  ok('W2c-4 ★lost の後に遅れて始まった処理は記録・返信・転送が0回', net.reply.length === 0 && net.gas.length === 0
    && qn(env, `SELECT COUNT(*) FROM body_measurements`) === 0 && stat(env, 'late_start') === 2);
  ok('W2c-5 受付は lost のまま', qa(env, `SELECT state FROM line_wh_seen`).every((x) => x.state === 'lost'));

  //   処理中（processing）に止まる → lost の後の完了は上書きしない（late_done）
  const env2 = fresh();
  net.hang = null;
  env2._blockRe = /SET state = \?, reason = \?, done_at = \?/;
  const ev2 = msg(T, '70.7');
  const r2 = await postWebhook(worker, env2, { destination: 'x', events: [ev2] });
  await new Promise((res) => setTimeout(res, 50));
  clock.t += 2 * 60000 + 1000;
  const b2 = env2._blocked.splice(0); env2._blockRe = null;
  await runLineCron(env2, clock.t);
  b2.forEach((f) => f());
  await r2.done;
  ok('W2c-6 ★lost の後の完了の更新は上書きしない（late_done）', q1(env2, `SELECT state FROM line_wh_seen WHERE event_id = ?`, ev2.webhookEventId).state === 'lost'
    && stat(env2, 'late_done') === 1);

  //   follow・vac=off は outbox から見回りが届ける（即時の送信権を取る前に止まった）
  const env3 = fresh();
  env3._blockRe = /UPDATE line_wh_outbox SET lease_until/;
  const fv = follow('U_NEW_0010');
  const vo = tap('U_MEMBER_0002', 'vac=off');
  const r3 = await postWebhook(worker, env3, { destination: 'x', events: [fv, vo] });
  await new Promise((res) => setTimeout(res, 20));
  const b3 = env3._blocked.splice(0); env3._blockRe = null;
  await runLineCron(env3, clock.t);
  ok('W2c-7 follow・vac=off は見回りが送り直して届く（replyToken なし）', net.gas.length === 2 && net.gas.every((g) => g.events.length === 1 && !('replyToken' in g.events[0]))
    && qn(env3, `SELECT COUNT(*) FROM line_wh_outbox`) === 0 && stat(env3, 'fwd_retry_ok') === 2);
  b3.forEach((f) => f());
  await r3.done;
  ok('W2c-8 止めていた即時の送信は送信権を取れず送らない（二重に届かない）', net.gas.length === 2);
  ok('W2c-9 route=outbox の受付は持ち主が done にし、lost に数えない', qa(env3, `SELECT state FROM line_wh_seen`).every((x) => x.state === 'done') && stat(env3, 'fwd_lost_msg') === 0);
}

// ============================================================ W3 振り分け表（全セル）
{
  const kinds = [
    ['msg 体重', (u) => msg(u, '体重'), 'w'], ['msg 数値', (u) => msg(u, '68.2kg'), 'w'], ['msg 会話', (u) => msg(u, '明日9時に予約したい'), 'none'],
    ['msg 範囲外の数', (u) => msg(u, '300'), 'none'], ['msg 画像', (u) => ({ ...msg(u, ''), message: { type: 'image', id: 'i1' } }), 'none'],
    ['tap ma=w', (u) => tap(u, 'ma=w&v=70'), 'w'], ['tap ma=未知', (u) => tap(u, 'ma=zzz'), 'w'], ['tap vac=off', (u) => tap(u, 'vac=off'), 'outbox'],
    ['tap vac=test', (u) => tap(u, 'vac=test'), 'none'], ['tap その他', (u) => tap(u, 'act=book&x=1'), 'none'],
    ['follow', (u) => follow(u), 'outbox'], ['unfollow', (u) => ({ ...follow(u), type: 'unfollow' }), 'none'],
  ];
  const ctxs = [
    ['テスター・on・鍵', { who: T }, true], ['テスター外', { who: M }, false], ['スイッチ未設定', { who: T, vars: { LINE_BODY_WORKER: '' } }, false],
    ['トークンなし', { who: T, vars: { LINE_CHANNEL_ACCESS_TOKEN: '' } }, false], ['解決の SELECT が例外', { who: T, failRe: /JOIN line_body_testers/ }, false],
    ['テスター表が空', { who: T, testers: false }, false],
  ];
  let cells = 0, bad = [];
  for (const [kn, mk, cls] of kinds) {
    for (const [cn, c, workerOk] of ctxs) {
      const env = fresh({ vars: c.vars || {}, testers: c.testers });
      if (c.failRe) env._failRe = c.failRe;
      const before = msg(M, '前の会話'), after = msg(M, '後の会話');
      const ev = mk(c.who);
      await send(env, [before, ev, after]);
      const toWorker = cls === 'w' && workerOk;
      const fwdIds = (net.gas[0] ? net.gas[0].events : []).map((e) => e.webhookEventId);
      const want = toWorker ? [before.webhookEventId, after.webhookEventId] : [before.webhookEventId, ev.webhookEventId, after.webhookEventId];
      const route = q1(env, `SELECT route FROM line_wh_seen WHERE event_id = ?`, ev.webhookEventId);
      const wantRoute = toWorker ? 'worker' : (cls === 'outbox' ? 'outbox' : 'fwd');
      cells++;
      if (JSON.stringify(fwdIds) !== JSON.stringify(want) || !route || route.route !== wantRoute) bad.push(`${kn}×${cn} fwd=${fwdIds.length} route=${route && route.route}`);
    }
  }
  ok(`W3-1 ★振り分け表の全 ${cells} セル：Worker の担当は転送の束に入らず・元の順`, bad.length === 0, bad.slice(0, 5).join(' | '));
  //   直接入力の待ちがあるときの「ただの文」も Worker（待ちを消すのは Worker）
  const env = fresh();
  await send(env, [tap(T, 'ma=manual&kind=f')]);
  net.gas.length = 0;
  await send(env, [msg(T, 'abc')]);
  ok('W3-2 待ちがあるテスターの文は Worker（読み取れない旨を返す）', net.gas.length === 0 && /体脂肪率として読み取れませんでした/.test(replyTexts().pop()));
  ok('W3-3 classify は純関数（スイッチ off なら message は fwd）', classify(msg(T, '70'), { on: false, who: () => ({ cid: 'C1' }) }) === 'fwd');
}

// ============================================================ W4 GAS と文面の突き合わせ（GAS の元のコードを vm で）
{
  const MA = readFileSync(join(ROOT, 'gas/MealAi.js'), 'utf8');
  const pluck = (name) => { const m = MA.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('見つからない ' + name); return m[0]; };
  const vars = ['MA_TRIGGER', 'MA_C'].map((n) => MA.match(new RegExp('var ' + n + ' = [\\s\\S]*?;\\n'))[0]).join('\n');
  const fns = ['_maHandleMessageInner', '_maHandlePostbackInner', 'maParseWeight_', 'maParsePercent_', 'maLogWeight_', 'maLogFat_', 'maBuildWeightReply_',
    'maWeightReplyFromLive_', 'maAvg_', 'maNumberGrid_', 'maInputBubble_', 'maAskFatBubble_', 'maLastValue_', 'maReplyFlex_', 'maTextMsg_', 'maFlexMsg_', 'maBodyLive_'];
  const dir = mkdtempSync(join(tmpdir(), 'lw-w4-'));
  const gasFile = join(dir, 'gas.db');
  const gdb = new DatabaseSync(gasFile);
  applySchema(gdb); seed(gdb);
  gdb.close();
  const syncBody = makeSyncBody(gasFile);
  const gasOut = [];
  const awaitMap = {}, onceMap = {};
  const today = () => new Date(clock.t + 9 * 3600000).toISOString().slice(0, 10);
  const live = (cid) => syncBody('/body/series', { customerId: cid, days: 0 });
  const g = vm.createContext({
    JSON, Math, String, Number, Object, Array, parseFloat, decodeURIComponent, Date,
    Logger: { log() {} }, maMark_() {}, maIsTester_: (u) => u === T,
    maLookupCustomer_: (u) => (u === T ? { customerId: 'C1', name: 'x' } : null),
    _lbReply: (tok, text) => gasOut.push({ replyToken: tok, messages: [{ type: 'text', text }] }),
    maReply_: (tok, messages) => { gasOut.push({ replyToken: tok, messages }); return true; },
    maGetAwait_: (u) => { const a = awaitMap[u]; return a && a.exp > clock.t ? a.v : null; },
    maSetAwait_: (u, k) => { awaitMap[u] = { v: k, exp: clock.t + 300000 }; },
    maClearAwait_: (u) => { delete awaitMap[u]; },
    maOnce_: (u, k, sec) => { const kk = u + '_' + k; if (onceMap[kk] && onceMap[kk] > clock.t) return false; onceMap[kk] = clock.t + (sec || 90) * 1000; return true; },
    maOnceRelease_: (u, k) => { delete onceMap[u + '_' + k]; },
    maToday_: today,
    //   ★GAS の前回値（シートの写し）を D1 の答えを返す身代わりにする（出所の違いは W4b）
    maSnapGet_: (cid) => {
      const rows = (live(cid).rows || []);
      const lastOf = (k) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i][k]) return { v: rows[i][k], date: rows[i].d }; return null; };
      const tr = rows.filter((r) => r.d === today())[0];
      return { lastW: lastOf('w'), lastF: lastOf('pbf'), lastLean: lastOf('lean'), todayKg: tr && tr.w ? tr.w : null };
    },
    maBodyWithTarget_: () => ({ target: 'd1' }),
    maBodyPost_: (path, payload) => syncBody(path, payload),
  });
  vm.runInContext(vars + '\n' + fns.map(pluck).join('\n'), g);

  const env = fresh();
  //   場面の列（イベントと、その前に進める時間）
  const day0 = jstMs('2026-12-10', 8);
  const sc = [];
  const at = (ms, ev) => sc.push({ ms, ev });
  at(day0, msg(T, '体重'));
  at(day0 + 1000, tap(T, 'ma=w&v=70.2'));
  at(day0 + 2000, tap(T, 'ma=w&v=70.2'));                 // 二度押し
  at(day0 + 3000, tap(T, 'ma=askfat'));
  at(day0 + 4000, tap(T, 'ma=f&v=20.1'));
  at(day0 + 5000, tap(T, 'ma=done'));
  at(day0 + 6000, msg(T, '71'));                          // 同じ日の2回目
  at(day0 + 7000, tap(T, 'ma=manual&kind=f'));
  at(day0 + 8000, msg(T, '１９．９％'));
  at(day0 + 9000, tap(T, 'ma=manual&kind=w'));
  at(day0 + 10000, msg(T, '300'));                        // 範囲外（待ち w）
  at(day0 + 11000, tap(T, 'ma=manual&kind=f'));
  at(day0 + 12000, msg(T, '99'));                         // 範囲外（待ち f）
  at(day0 + 13000, tap(T, 'ma=manual&kind=w'));
  at(day0 + 14000, msg(T, '69.8kg'));                     // 待ち w → 体重＋確認
  at(day0 + 15000, tap(T, 'ma=zzz'));                     // 未知
  at(day0 + 16000, tap(T, 'ma=w'));                       // v 欠落
  at(day0 + 17000, tap(T, 'ma=w&v=abc'));                 // NaN
  at(day0 + 18000, tap(T, 'ma=w&v=999'));                 // 範囲外
  at(day0 + 19000, tap(T, 'ma=f&v=%E0%A4'));              // 壊れた符号
  at(day0 + 20000, tap(T, 'ma=f&v=2'));                   // 範囲外の体脂肪率
  for (let d = 1; d <= 8; d++) {
    const base = day0 + d * 86400000;
    at(base, msg(T, '体重'));
    at(base + 1000, msg(T, String(70 - d * 0.3)));
    if (d === 3) { at(base + 2000, tap(T, 'ma=askfat')); at(base + 3000, tap(T, 'ma=f&v=19.5')); }
  }
  const d9 = day0 + 9 * 86400000;
  at(d9, tap(T, 'ma=f&v=21'));                            // その日の体重なし → 先に体重を
  at(d9 + 1000, tap(T, 'ma=askfat'));
  at(d9 + 2000, msg(T, '記録'));

  let mism = 0, firstBad = '';
  for (const { ms, ev } of sc) {
    clock.t = ms;
    gasOut.length = 0;
    if (ev.type === 'message') g._maHandleMessageInner(ev); else g._maHandlePostbackInner(ev);
    net.reply.length = 0;
    const isWorker = classify(ev, { on: true, who: (u) => (u === T ? { cid: 'C1', aw: (awaitMap[T] && awaitMap[T].exp > clock.t) ? 'x' : null } : null) }) === 'worker';
    await send(env, [ev]);
    const a = JSON.stringify(gasOut), b = JSON.stringify(net.reply);
    if (a !== b) { mism++; if (!firstBad) firstBad = `${ev.type} ${ev.message ? ev.message.text : ev.postback.data} worker=${isWorker}\n   GAS   : ${a.slice(0, 400)}\n   Worker: ${b.slice(0, 400)}`; }
  }
  ok(`W4-1 ★GAS の元のコードと Worker の返信が JSON で完全一致（${sc.length} 場面）`, mism === 0, firstBad);
  const gasRows = (() => { const d = new DatabaseSync(gasFile); const r = d.prepare(`SELECT measured_date, weight_kg, body_fat_pct FROM body_measurements ORDER BY id`).all().map((x) => JSON.stringify(x)); d.close(); return r; })();
  const wRows = qa(env, `SELECT measured_date, weight_kg, body_fat_pct FROM body_measurements ORDER BY id`).map((x) => JSON.stringify(x));
  ok('W4-2 ★記録された行も同じ（日付・体重・体脂肪率）', JSON.stringify(gasRows) === JSON.stringify(wRows) && wRows.length > 5, `gas=${gasRows.length} worker=${wRows.length}`);
  syncBody.close();
  rmSync(dir, { recursive: true, force: true });
}

// ============================================================ W4b 前回値の出所（D1 の今の答え）
{
  const env = fresh();
  env._db.exec(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, weight_kg, created_at, updated_at, rev) VALUES ('C1', '2026-11-30', 'self', 'd1', 72.3, 1, 1, 1)`);
  clock.t = jstMs('2026-12-01', 9);
  await send(env, [msg(T, '体重')]);
  const sub = net.reply[0].messages[0].contents.body.contents[1].text;
  ok('W4b-1 入力カードの前回は D1 のいちばん新しい日の値', sub === '前回 72.3kg（2026-11-30）', sub);
  await send(env, [msg(T, '71.9')]);
  net.reply.length = 0;
  await send(env, [msg(T, '体重')]);
  ok('W4b-2 今日の値も前回に入る（lastW と同じく日付で除かない）', net.reply[0].messages[0].contents.body.contents[1].text === '前回 71.9kg（2026-12-01）');
}

// ============================================================ W4c 同時の二度押し・待ちの境界
{
  const env = fresh();
  clock.t = jstMs('2026-12-02', 9);
  const a = postWebhook(worker, env, { destination: 'x', events: [tap(T, 'ma=w&v=70')] });
  const b = postWebhook(worker, env, { destination: 'x', events: [tap(T, 'ma=w&v=70')] });
  const [ra, rb] = await Promise.all([a, b]);
  await Promise.all([ra.done, rb.done]);
  ok('W4c-1 ★同時の二度押し → 保存1回・返信1回', qn(env, `SELECT COUNT(*) FROM body_measurements`) === 1 && net.reply.length === 1, `rows=${qn(env, 'SELECT COUNT(*) FROM body_measurements')} reply=${net.reply.length}`);
  const keys = qa(env, `SELECT k FROM line_body_state`).map((x) => x.k);
  ok('W4c-2 二度押しの鍵に値を置かない（once:<cid>:<HMAC 32桁>）', keys.length === 1 && /^once:C1:[0-9a-f]{32}$/.test(keys[0]) && !keys[0].includes('70'), keys.join(','));

  const env2 = fresh();
  clock.t = jstMs('2026-12-02', 10);
  await send(env2, [tap(T, 'ma=manual&kind=f')]);
  clock.t += 299000;
  net.reply.length = 0;
  await send(env2, [msg(T, '19.9')]);
  ok('W4c-3 待ちの 299秒後 → 体脂肪率として扱う', /体脂肪率として|先に体重/.test(replyTexts()[0] || ''), replyTexts()[0]);
  await send(env2, [tap(T, 'ma=manual&kind=f')]);
  clock.t += 301000;
  net.reply.length = 0; net.gas.length = 0;
  await send(env2, [msg(T, '19.9')]);
  ok('W4c-4 待ちの 301秒後 → 待ちは切れている（体重でもない＝GAS へ転送）', net.reply.length === 0 && net.gas.length === 1);
  //   切り替え直後（Worker に待ちが無い）の数値は体重
  net.reply.length = 0;
  await send(env2, [msg(T, '65.5')]);
  ok('W4c-5 待ちが無い数値は体重として記録', /^記録しました。65\.5kg/.test(replyTexts()[0] || ''));
}

// ============================================================ W4d 書き込みと返信の失敗
{
  const env = fresh();
  clock.t = jstMs('2026-12-03', 9);
  env._failRe = /INSERT INTO body_requests/;
  await send(env, [tap(T, 'ma=w&v=70.1')]);
  ok('W4d-1 書き込みの失敗 → 失敗の文・write_fail', replyTexts()[0] === '記録できませんでした。もう一度お試しください。' && stat(env, 'write_fail') === 1);
  env._failRe = null;
  net.reply.length = 0;
  await send(env, [tap(T, 'ma=w&v=70.1')]);
  ok('W4d-2 失敗したら二度押しの印を外す（同じタップを次は記録できる）', /^記録しました。70\.1kg/.test(replyTexts()[0] || ''), replyTexts()[0]);
  //   REQ_REUSED
  const env2 = fresh();
  const ev = msg(T, '70.2');
  env2._db.prepare(`INSERT INTO body_requests (channel, client_req_id, payload_hash, http_status, result_code, result_json, done_at) VALUES ('line', ?, 'other', 200, 'OK', NULL, 1)`).run(ev.webhookEventId + ':w');
  await send(env2, [ev]);
  ok('W4d-3 REQ_REUSED → 失敗の文（成功と言わない）', replyTexts()[0] === '記録できませんでした。少し時間をおいて、もう一度お送りください。' && stat(env2, 'write_fail') === 1);
  //   返信 5xx → 1回送り直し・400 → 送り直さない
  const env3 = fresh();
  net.replyStatus = () => 503;
  await send(env3, [tap(T, 'ma=done')]);
  ok('W4d-4 返信 5xx → 同じ token で1回だけ送り直す・reply_fail', net.reply.length === 2 && net.reply[0].replyToken === net.reply[1].replyToken && stat(env3, 'reply_fail') === 1);
  net.reply.length = 0; net.replyStatus = () => 400;
  await send(env3, [tap(T, 'ma=done')]);
  ok('W4d-5 返信 400 → 送り直さない', net.reply.length === 1 && stat(env3, 'reply_fail') === 2);
  ok('W4d-6 返信に失敗しても記録は済んでいる（受付は failed・reply_fail）', q1(env3, `SELECT COUNT(*) AS n FROM line_wh_seen WHERE state = 'failed' AND reason = 'reply_fail'`).n === 2);
}

// ============================================================ W4e 会員どうしは並行（関門② 中3）
{
  const env = fresh();
  env._db.exec(`INSERT INTO line_body_testers (customer_id, updated_at) VALUES ('C2', 1)`);
  clock.t = jstMs('2026-12-03', 12);
  //   C1 の返信が詰まっている間も C2 は返る
  let release;
  const gate = new Promise((r) => { release = r; });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/reply') && JSON.parse(init.body).replyToken === 'rt-hold') await gate;
    return origFetch(url, init);
  };
  const e1 = { ...tap(T, 'ma=done'), replyToken: 'rt-hold' };
  const e2 = tap(M, 'ma=done');
  const r = await postWebhook(worker, env, { destination: 'x', events: [e1, e2] });
  await new Promise((res) => setTimeout(res, 50));
  const c2Replied = net.reply.some((p) => p.replyToken === e2.replyToken);
  release();
  await r.done;
  globalThis.fetch = origFetch;
  ok('W4e-1 ★1人の返信が詰まっても別の会員の処理は待たない', c2Replied && net.reply.length === 2);
}

// ============================================================ W5 転送
{
  const cases = [
    ['200+success:true', () => ({ status: 200, body: '{"success":true}' }), 'fwd_ok', 1],
    ['200+success:false', () => ({ status: 200, body: '{"success":false,"code":"UNAUTHORIZED"}' }), 'fwd_gas_false', 2],
    ['502', () => ({ status: 502, body: 'bad' }), 'fwd_http', 2],
    ['HTML', () => ({ status: 200, body: '<html>error</html>' }), 'fwd_http', 2],
    ['打ち切り', () => ({ throwName: 'TimeoutError' }), 'fwd_timeout', 1],
  ];
  for (const [name, fn, key, calls] of cases) {
    const env = fresh();
    net.gasFn = fn;
    await send(env, [msg(M, 'こんにちは')]);
    ok(`W5-1 ${name} → ${key}・送信 ${calls} 回`, stat(env, key) === 1 && net.gas.length === calls, `n=${stat(env, key)} calls=${net.gas.length}`);
    if (key !== 'fwd_ok' && key !== 'fwd_timeout') ok(`W5-2 ${name}：message の取りこぼしを fwd_lost_msg に数える・outbox に入れない`, stat(env, 'fwd_lost_msg') === 1 && qn(env, 'SELECT COUNT(*) FROM line_wh_outbox') === 0);
  }
  //   1回目が 12秒以上かかって失敗 → 送り直さない／11秒なら送り直して全体 26秒以内
  let env = fresh();
  net.gasFn = () => ({ status: 502, body: 'x', delayMs: 12500 });
  await send(env, [msg(M, 'x')]);
  ok('W5-3 1回目に12秒以上かかった失敗は送り直さない', net.gas.length === 1);
  env = fresh();
  const t0 = clock.t;
  net.gasFn = () => ({ status: 502, body: 'x', delayMs: 11000 });
  await send(env, [msg(M, 'x')]);
  ok('W5-4 送り直しを含めて26秒以内（11＋2＋11）', net.gas.length === 2 && clock.t - t0 <= 26000, `elapsed=${clock.t - t0}`);
  //   URL なし
  env = fresh({ vars: { GAS_WEBHOOK_URL: 'https://example.com/exec?type=webhook&whToken=x' } });
  await send(env, [msg(M, 'x'), follow('U_NEW_0011')]);
  ok('W5-5 URL が無い・形が違う → fwd_unconfigured・follow は outbox に残る', stat(env, 'fwd_unconfigured') === 1 && qn(env, 'SELECT COUNT(*) FROM line_wh_outbox') === 1 && net.gas.length === 0);
  const ob = q1(env, `SELECT ev_json FROM line_wh_outbox`);
  ok('W5-6 outbox に replyToken を入れない', !/replyToken|rt-/.test(ob.ev_json));
  //   鍵の入れ忘れは24時間残す → 鍵を入れれば次の見回りで届く
  for (let i = 0; i < 10; i++) { clock.t += 5 * 60000; await runLineCron(env, clock.t); }
  ok('W5-7 URL なしは6回を超えても24時間は諦めない', qn(env, 'SELECT COUNT(*) FROM line_wh_outbox') === 1 && stat(env, 'fwd_gave_up') === 0);
  env.GAS_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfyTEST000/exec?type=webhook&whToken=WHTOKEN-MARK-0000';
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  ok('W5-8 鍵を入れた次の見回りで届く', qn(env, 'SELECT COUNT(*) FROM line_wh_outbox') === 0 && stat(env, 'fwd_retry_ok') === 1);
  //   6回で諦める
  env = fresh();
  net.gasFn = () => ({ status: 502, body: 'x' });
  await send(env, [tap(M, 'vac=off')]);
  for (let i = 0; i < 40 && qn(env, 'SELECT COUNT(*) FROM line_wh_outbox'); i++) { clock.t += 90 * 60000; await runLineCron(env, clock.t); }
  ok('W5-9 vac=off は届かなければ6回で諦めて消す（fwd_gave_up・受付は failed）', qn(env, 'SELECT COUNT(*) FROM line_wh_outbox') === 0 && stat(env, 'fwd_gave_up') === 1
    && q1(env, `SELECT state FROM line_wh_seen`).state === 'failed');
  //   message・vac=test は outbox に入らない
  env = fresh();
  net.gasFn = () => ({ status: 502, body: 'x' });
  await send(env, [msg(M, 'x'), tap(M, 'vac=test')]);
  ok('W5-10 message・vac=test は outbox に入らない', qn(env, 'SELECT COUNT(*) FROM line_wh_outbox') === 0 && stat(env, 'fwd_lost_msg') === 2);
}

// ============================================================ W5b 送信権
{
  const env = fresh();
  env._db.prepare(`INSERT INTO line_wh_outbox (event_id, kind, ev_json, attempts, next_at, lease_until, created_at) VALUES ('E1', 'follow', '{}', 0, 0, NULL, 0)`).run();
  const [a, b] = await Promise.all([claimOutbox(env, 'E1', clock.t), claimOutbox(env, 'E1', clock.t)]);
  ok('W5b-1 同じ行を同時に claim → 取れるのは1つ', (a ? 1 : 0) + (b ? 1 : 0) === 1);
  ok('W5b-2 期限内の lease は取り直せない', (await claimOutbox(env, 'E1', clock.t + 1000)) === null);
  ok('W5b-3 期限の切れた lease は取り直せる', (await claimOutbox(env, 'E1', clock.t + 41000)) !== null);
  //   重複の受付で outbox が増えない
  const env2 = fresh();
  net.gasFn = () => ({ status: 502, body: 'x' });
  const fv = follow('U_NEW_0012');
  await send(env2, [fv]);
  env2._db.exec(`DELETE FROM line_wh_outbox`);
  await send(env2, [fv]);
  ok('W5b-4 受付が既にある eventId では outbox が復活しない', qn(env2, 'SELECT COUNT(*) FROM line_wh_outbox') === 0);
  //   nonce の衝突：例外にならず・転送も副作用も0回
  const env3 = fresh();
  await send(env3, [msg(M, 'x')]);
  const existing = q1(env3, `SELECT nonce FROM line_wh_seen`).nonce;
  const orig = crypto.randomUUID;
  crypto.randomUUID = () => existing;
  net.gas.length = 0; net.reply.length = 0;
  const r = await send(env3, [msg(T, '70.9'), follow('U_NEW_0013')]);
  crypto.randomUUID = orig;
  ok('W5b-5 ★nonce が既存の行と同じ → 例外にならず 200・転送も返信も記録も outbox も0', r.status === 200 && net.gas.length === 0 && net.reply.length === 0
    && qn(env3, 'SELECT COUNT(*) FROM body_measurements') === 0 && qn(env3, 'SELECT COUNT(*) FROM line_wh_outbox') === 0);
  //   初回の vac=off は replyToken つき（GAS が返信できる）・見回りの再送は replyToken なし
  const env4 = fresh();
  const vo = tap(M, 'vac=off');
  net.gasFn = (bd, n) => (n === 1 ? { status: 200, body: '{"success":true}' } : { status: 200, body: '{"success":true}' });
  await send(env4, [vo]);
  ok('W5b-6 初回の vac=off の転送は元のイベント（replyToken つき）', net.gas[0].events[0].replyToken === vo.replyToken && qn(env4, 'SELECT COUNT(*) FROM line_wh_outbox') === 0
    && q1(env4, 'SELECT state FROM line_wh_seen').state === 'done');
  const env5 = fresh();
  net.gasFn = (bd, n) => (n <= 2 ? { status: 502, body: 'x' } : { status: 200, body: '{"success":true}' });
  await send(env5, [tap(M, 'vac=off')]);
  ok('W5b-7 即時が失敗しても受付は open のまま（持ち主が動かす）', q1(env5, 'SELECT state FROM line_wh_seen').state === 'open');
  clock.t += 6 * 60000;
  await runLineCron(env5, clock.t);
  ok('W5b-8 見回りの再送は replyToken なし・届いたら受付を done', !('replyToken' in net.gas[2].events[0]) && q1(env5, 'SELECT state FROM line_wh_seen').state === 'done'
    && stat(env5, 'fwd_lost_msg') === 0);
}

// ============================================================ W6 計測
{
  const env = fresh();
  clock.t = jstMs('2026-12-04', 9);
  await send(env, [tap(T, 'ma=w&v=70.3', { ts: clock.t - 150 })]);
  const p = q1(env, `SELECT * FROM line_perf_log WHERE tag = 'タップ'`);
  ok('W6-1 起動まで・保存・返信・合計の印が入る', p && p.start_ms === 150 && /起動まで:150/.test(p.marks) && /保存:/.test(p.marks) && /返信:/.test(p.marks) && /\[コード内 合計:\d+\]/.test(p.marks), p && p.marks);
  ok('W6-2 転送も 転送 のタグで残る', qn(env, `SELECT COUNT(*) FROM line_perf_log WHERE tag = '転送'`) === 0);
  await send(env, [msg(M, 'x')]);
  ok('W6-3 転送のタグ', qn(env, `SELECT COUNT(*) FROM line_perf_log WHERE tag = '転送'`) === 1);
}

// ============================================================ W7 機密の目印
{
  const MARK_UID = 'U_SECRETMARK_LINEID_77';
  const MARK_TEXT = '秘密の会話MARKTEXT';
  const env = fresh();
  env._db.exec(`INSERT INTO customers (customer_id, name, line_user_id, created_at, updated_at) VALUES ('CMARK99', '目印', '${MARK_UID}', 1, 1)`);
  env._db.exec(`INSERT INTO line_body_testers (customer_id, updated_at) VALUES ('CMARK99', 1)`);
  logs.length = 0;
  const outs = [];
  const r1 = await send(env, [msg(MARK_UID, '73.7'), msg(MARK_UID, MARK_TEXT), tap(MARK_UID, 'ma=manual&kind=w'), follow(MARK_UID)]);
  outs.push(await r1.res.text());
  net.gasFn = () => ({ status: 502, body: 'x' });
  await send(env, [msg(MARK_UID, MARK_TEXT)]);
  env.LINE_CHANNEL_SECRET && (await send(env, [msg(MARK_UID, MARK_TEXT)], { secret: 'wrong' }));
  clock.t += 3 * 60000;
  await runLineCron(env, clock.t);
  const st = await worker.fetch(new Request('https://w.example/quota/status?linewh=1', { headers: { 'X-Ingest-Secret': 'TEST-INGEST' } }), env, { waitUntil() {} });
  outs.push(await st.text());
  const dump = [];
  for (const t of ['line_wh_seen', 'line_wh_alert', 'line_wh_stat', 'line_perf_log']) dump.push(JSON.stringify(qa(env, `SELECT * FROM ${t}`)));
  const obRows = JSON.stringify(qa(env, `SELECT kind, attempts FROM line_wh_outbox`));
  const hay = [...outs, ...logs, ...dump, obRows, ...net.push.map((p) => JSON.stringify(p.messages))].join('\n');
  const marks = { LINEID: MARK_UID, TEXT: MARK_TEXT, WEIGHT: '73.7', CID: 'CMARK99', WHTOKEN: 'WHTOKEN-MARK', SECRET: 'test-channel-secret', TOKEN: 'test-access-token' };
  const found = Object.entries(marks).filter(([, v]) => hay.includes(v)).map(([k]) => k);
  ok('W7-1 ★応答・console・新しい表（outbox の LINE ID を除く）・警報・状態の口に、LINE ID・本文・体重・customer_id・whToken・鍵が出ない', found.length === 0, found.join(','));
  ok('W7-2 console は固定の語だけ', logs.every((l) => /^line_wh [a-z_0-9]+$/.test(l) || l.startsWith('❌')), logs.filter((l) => !/^line_wh /.test(l)).slice(0, 3).join(' | '));
  const stj = JSON.parse(outs[1]);
  ok('W7-3 状態の口：鍵は真偽値だけ・tester_n・版の印', stj.keys && stj.keys.secret === true && stj.keys.gasUrl === true && stj.tester_n === 2 && /設計72/.test(stj.build));
}

// ============================================================ W8 スイッチ
{
  for (const v of [undefined, 'On', '1', 'true', ' on']) {
    const env = fresh({ vars: { LINE_BODY_WORKER: v } });
    await send(env, [msg(T, '70.0'), tap(T, 'ma=w&v=70')]);
    ok(`W8-1 LINE_BODY_WORKER=${JSON.stringify(v)} → 全部転送・Worker は処理しない`, net.reply.length === 0 && net.gas.length === 1 && net.gas[0].events.length === 2
      && qn(env, 'SELECT COUNT(*) FROM body_measurements') === 0);
  }
}

// ============================================================ W9 警報
{
  const fail1 = (env) => env._db.prepare(`INSERT INTO line_wh_stat (day, key, n) VALUES (?, 'write_fail', 1) ON CONFLICT(day, key) DO UPDATE SET n = n + 1`).run(new Date(clock.t + 9 * 3600000).toISOString().slice(0, 10));
  let env = fresh();
  clock.t = jstMs('2026-12-05', 1);
  fail1(env);
  await Promise.all([runLineCron(env, clock.t), runLineCron(env, clock.t)]);
  const alerts = () => net.push.filter((p) => /失敗があります/.test(p.messages[0].text));
  ok('W9-1 失敗の鍵が1以上 → オーナーへ1通（同時の見回り2本でも1通・初回は INSERT で送る）', alerts().length === 1 && alerts()[0].to === 'U_OWNER_0001');
  ok('W9-2 文は固定の形', /^【予約システム】LINE の受け口で失敗があります（転送 \d+件・返信 \d+件・記録 \d+件）。CEO に伝えてください。$/.test(alerts()[0].messages[0].text));
  clock.t += 5 * 3600000; await runLineCron(env, clock.t);
  ok('W9-3 6時間以内は送らない', alerts().length === 1);
  for (let i = 0; i < 6; i++) { clock.t += 6 * 3600000 + 60000; if (new Date(clock.t + 9 * 3600000).toISOString().slice(0, 10) !== '2026-12-05') break; await runLineCron(env, clock.t); }
  ok('W9-4 1日4通まで', alerts().length <= 4);
  clock.t = jstMs('2026-12-06', 1); fail1(env); await runLineCron(env, clock.t);
  ok('W9-5 日をまたぐと数え直す', alerts().length >= 2);
  //   宛先0人 → alert_fail・2人 → 2通
  env = fresh(); clock.t = jstMs('2026-12-07', 1);
  env._db.exec(`UPDATE trainers SET role = 'trainer' WHERE trainer_id = 'OWN'`);
  fail1(env); net.push.length = 0; await runLineCron(env, clock.t);
  ok('W9-6 宛先0人 → 送らず alert_fail', net.push.length === 0 && stat(env, 'alert_fail') >= 1);
  env = fresh(); clock.t = jstMs('2026-12-07', 2);
  env._db.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('OWN2', '見本店主二', 'U_OWNER_0002', 'owner', 1)`);
  fail1(env); net.push.length = 0; await runLineCron(env, clock.t);
  ok('W9-7 宛先2人 → 2通（1人ずつ）', alerts().length === 2 && new Set(alerts().map((p) => p.to)).size === 2);
  //   push の失敗 → 間引きを消費せず次回に送り直す
  env = fresh(); clock.t = jstMs('2026-12-08', 1);
  fail1(env); net.push.length = 0; net.pushStatus = () => 500;
  await runLineCron(env, clock.t);
  ok('W9-8 push の失敗 → alert_fail・last_sent_at は進まない', stat(env, 'alert_fail') >= 1 && q1(env, `SELECT last_sent_at FROM line_wh_alert WHERE kind = 'worker'`).last_sent_at === null);
  net.pushStatus = () => 200; net.push.length = 0; clock.t += 5 * 60000;
  await runLineCron(env, clock.t);
  ok('W9-9 次の見回りで同じ種類を送り直す', alerts().length === 1);
  //   開通の知らせ：初回失敗 → 次回成功 → 以後0通
  env = fresh(); clock.t = jstMs('2026-12-09', 1); net.push.length = 0;
  net.pushStatus = (p) => (/準備ができました/.test(p.messages[0].text) && net.push.length === 1 ? 500 : 200);
  await runLineCron(env, clock.t);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  const hello = net.push.filter((p) => /準備ができました/.test(p.messages[0].text));
  ok('W9-10 開通の知らせ①は 初回失敗→次回成功→以後0通', hello.length === 2);
  net.pushStatus = () => 200;
  await send(env, [msg(M, 'こんにちは')]);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  const h2 = net.push.filter((p) => /動き始めました/.test(p.messages[0].text));
  ok('W9-11 開通の知らせ②は受信の後に1通だけ（受信・転送成功・失敗の数）', h2.length === 1 && /受信 1・転送成功 1・失敗 0/.test(h2[0].messages[0].text), h2[0] && h2[0].messages[0].text);
  //   トークンが無い → 開通の知らせを送らない（警報は alert_fail）
  env = fresh({ vars: { LINE_CHANNEL_ACCESS_TOKEN: '' } }); net.push.length = 0;
  fail1(env); await runLineCron(env, clock.t);
  ok('W9-12 トークンなし → push しない・alert_fail', net.push.length === 0 && stat(env, 'alert_fail') >= 1);
  //   outbox の滞留30分超 → fwd の警報
  env = fresh(); clock.t = jstMs('2026-12-11', 1); net.push.length = 0;
  env._db.prepare(`INSERT INTO line_wh_outbox (event_id, kind, ev_json, attempts, next_at, lease_until, created_at) VALUES ('E9', 'follow', '{}', 1, ?, NULL, ?)`).run(clock.t + 3600000, clock.t - 31 * 60000);
  await runLineCron(env, clock.t);
  ok('W9-13 outbox の最古が30分超 → 転送の警報', alerts().length === 1);
  ok('W9-14 見回りの心拍（cron_last_at）', stat(env, 'cron_last_at') === clock.t);
  //   掃除
  env = fresh();
  env._db.prepare(`INSERT INTO line_wh_seen (event_id, nonce, route, state, at) VALUES ('OLD', 'n-old', 'fwd', 'done', ?)`).run(clock.t - 4 * 86400000);
  env._db.prepare(`INSERT INTO line_body_state (k, v, expires_at) VALUES ('await:C1', 'w', ?)`).run(clock.t - 1);
  await runLineCron(env, clock.t);
  ok('W9-15 掃除：3日より古い受付・期限切れの待ち', qn(env, `SELECT COUNT(*) FROM line_wh_seen`) === 0 && qn(env, `SELECT COUNT(*) FROM line_body_state`) === 0);
}

// ============================================================ W10 /line/testers
{
  const call = (env, body, secret = 'TEST-INGEST') => worker.fetch(new Request('https://w.example/line/testers', { method: 'POST',
    headers: secret ? { 'X-Ingest-Secret': secret, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  const env = fresh();
  let r = await call(env, { customerIds: ['C2'] }, '');
  ok('W10-1 合言葉なし → 403 か 401・何も変えない', (r.status === 401 || r.status === 403) && qn(env, `SELECT COUNT(*) FROM line_body_testers`) === 1);
  r = await call(env, { customerIds: ['C2', 'bad id!'] });
  ok('W10-2 形の違う ID → 400・何も変えない', r.status === 400 && q1(env, `SELECT customer_id FROM line_body_testers`).customer_id === 'C1');
  r = await call(env, { customerIds: Array.from({ length: 51 }, (_, i) => 'C' + i) });
  ok('W10-3 51件 → 400', r.status === 400);
  r = await call(env, { customerIds: ['C2', 'C3'] });
  ok('W10-4 入れ替え（全部消して入れ直す）', r.status === 200 && JSON.stringify(qa(env, `SELECT customer_id FROM line_body_testers ORDER BY 1`).map((x) => x.customer_id)) === '["C2","C3"]');
  env._failRe = /INSERT INTO line_body_testers/;
  r = await call(env, { customerIds: ['C9'] });
  env._failRe = null;
  ok('W10-5 ★入れ替えは1つの batch（途中で落ちたら前のまま）', r.status === 503 && qn(env, `SELECT COUNT(*) FROM line_body_testers`) === 2);
  r = await call(env, { clear: true });
  ok('W10-6 clear → 空（＝Worker は誰も処理しない）', r.status === 200 && qn(env, `SELECT COUNT(*) FROM line_body_testers`) === 0);
}

console.log(`\n${fail === 0 ? '✅' : '❌'} 設計72 公式 LINE の受け口 検証: ${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
