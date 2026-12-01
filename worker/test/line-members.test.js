// 設計72 段C（改訂10〜24）：公式 LINE の体重を会員全員へ・2026-12-01
//   実行: node worker/test/line-members.test.js
//
//   入口（worker.fetch の /line/webhook・runLineCron）から通す。D1 は本物の SQLite（全 migration）。LINE と GAS は fetch の身代わり
//   M1 振り分けの表（§23-2）／M2 待ちの規則（決定0230・§23-4）／M3 混ざった要求（§23-3）／M4 書く瞬間の見張り（I-LW11）／
//   M5 処理落ちの知らせ（§28〜§30）／M6 スイッチ（SCOPE が無ければ段A のまま・edge を付けない）／M7 機密の目印
//   ★会員・LINE ID・鍵はすべて架空の値
import worker from '../src/index.js';
import { _deps, runLineCron, LOST_NOTIFY_TEXT, looksIntentional } from '../src/routes/line-webhook.js';
import { makeEnv, seed, makeNet, postWebhook, msg, tap, jstMs } from './_line-harness.mjs';

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }

const clock = { t: jstMs('2026-12-01', 9) };
_deps.now = () => clock.t;
_deps.sleep = async (ms) => { clock.t += ms; };
const net = makeNet(clock);
const logs = [];
for (const k of ['log', 'warn', 'error']) { const orig = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(' ')); if (k === 'log') orig(...a); }; }

const OWN = 'U_TESTER_0001', M = 'U_MEMBER_0002', EXP = 'U_EXPIRED_0003', BLANK = 'U_BLANK_0004', NEW = 'U_NEWLINE_0005';
function fresh(vars = {}) {
  const env = makeEnv({ vars: { LINE_BODY_WORKER_SCOPE: 'members', ...vars } });
  seed(env._db);
  env._db.exec(`UPDATE customers SET contract_status = 'active' WHERE customer_id = 'C2'`);   // C1＝オーナー（contract_status は空のまま）
  env._db.exec(`INSERT INTO customers (customer_id, name, line_user_id, contract_status, created_at, updated_at) VALUES
    ('C3', '見本会員三', '${EXP}', 'expired', 1, 1), ('C4', '見本会員四', '${BLANK}', '', 1, 1), ('C5', '見本会員五', NULL, 'active', 1, 1)`);
  for (const k of ['reply', 'push', 'gas', 'gasRaw', 'gasBytes', 'gasHeaders', 'gasUrls', 'other']) net[k].length = 0;
  net.replyStatus = () => 200; net.pushStatus = () => 200; net.gasFn = () => ({ status: 200, body: '{"success":true}' }); net.hang = null;
  return env;
}
const send = async (env, events) => { const r = await postWebhook(worker, env, { destination: 'x', events }); await r.done; return r; };
const rows = (env, cid) => env._db.prepare(`SELECT weight_kg AS w, body_fat_pct AS f FROM body_measurements WHERE customer_id = ? AND origin = 'd1' ORDER BY id`).all(cid).map((r) => ({ ...r }));
const awaitOf = (env, cid) => { const r = env._db.prepare(`SELECT v, expires_at FROM line_body_state WHERE k = ?`).get('await:' + cid); return r ? r.v : null; };
const lastText = () => { const r = net.reply[net.reply.length - 1]; return r ? r.messages.map((m) => m.text || m.altText || '').join('|') : ''; };
//   止めた文に届くまで待ってから、届いた処理を捨てる（waitUntil が落ちたのと同じ）
async function dropBlocked(env) { for (let i = 0; i < 500 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x)); const n = env._blocked.length; env._blocked.splice(0); env._blockRe = null; return n; }
const edgeFwd = () => net.gasUrls.length > 0 && net.gasUrls.every((u) => /&edge=members$/.test(u));

// ---------------- M1 振り分けの表（§23-2）
{
  const env = fresh();
  let r = await send(env, [msg(M, '68.5')]);
  ok('M1-1 ★active の会員の「68.5」は Worker が記録して reply（GAS へ送らない）', r.status === 200 && net.gas.length === 0 && JSON.stringify(rows(env, 'C2')) === '[{"w":68.5,"f":null}]' && net.reply.length === 1, JSON.stringify([rows(env, 'C2'), net.gas.length]));
  net.reply.length = 0;
  r = await send(env, [msg(M, '69kg')]);
  ok('M1-2 kg 付きも記録', rows(env, 'C2').length === 2 && net.reply.length === 1);
  net.reply.length = 0;
  r = await send(env, [msg(M, '30')]);
  ok('M1-3 ★待ちなしの「30」は記録せず GAS へ edge=members 付きで（Worker は返事をしない）', r.status === 200 && rows(env, 'C2').length === 2 && net.reply.length === 0 && net.gas.length === 1 && edgeFwd(), JSON.stringify(net.gasUrls));
  net.gas.length = 0; net.gasUrls.length = 0;
  for (const [uid, cid, label] of [[EXP, 'C3', 'expired（退会・失効）'], [BLANK, 'C4', '契約の状態が空']]) {
    r = await send(env, [msg(uid, '68.5')]);
    ok(`M1-4 ★${label} の会員は対象外（記録しない・返事しない・GAS へ edge 付き）`, rows(env, cid).length === 0 && net.reply.length === 0 && edgeFwd());
    net.gas.length = 0; net.gasUrls.length = 0;
  }
  r = await send(env, [msg('U_NOBODY_9999', '68.5')]);
  ok('M1-5 名簿に無い人は対象外', net.reply.length === 0 && net.gas.length === 1 && edgeFwd());
  net.gas.length = 0; net.gasUrls.length = 0;
  r = await send(env, [msg(OWN, '30')]);
  ok('M1-6 オーナー（ONLY・契約の状態は問わない）も会員と同じ規則（待ちなしの「30」は取らない）', rows(env, 'C1').length === 0 && net.gas.length === 1);
  net.gas.length = 0; net.gasUrls.length = 0;
  r = await send(env, [msg(OWN, '72.4')]);
  ok('M1-7 ★オーナーは契約の状態が空でも Worker が記録', JSON.stringify(rows(env, 'C1')) === '[{"w":72.4,"f":null}]' && net.reply.length === 1);
  ok('M1-8 小数・kg の判定', looksIntentional('68.5') && looksIntentional('６８．５') && looksIntentional('68kg') && looksIntentional('68キロ') && !looksIntentional('30') && !looksIntentional('１００'));
}

// ---------------- M2 待ちの規則（決定0230）
{
  const env = fresh();
  await send(env, [msg(M, '体重')]);
  ok('M2-1 ★「体重」でカードを返し、待ち w を立てる', net.reply.length === 1 && awaitOf(env, 'C2') === 'w' && net.gas.length === 0);
  net.reply.length = 0;
  await send(env, [msg(M, '30')]);
  ok('M2-2 ★待ちの間の「30」は 30kg として記録・待ちは消える', JSON.stringify(rows(env, 'C2')) === '[{"w":30,"f":null}]' && awaitOf(env, 'C2') === null && net.reply.length === 1);
  net.reply.length = 0;
  await send(env, [msg(M, '30')]);
  ok('M2-3 記録の後の「30」は待ちなし＝取らない', rows(env, 'C2').length === 1 && net.reply.length === 0 && net.gas.length === 1);
  net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '体重')]);
  net.reply.length = 0;
  await send(env, [msg(M, '明日の10時を11時に変えたいです')]);
  ok('M2-4 ★待ちの間でも体重に読めない文は GAS へ（edge 付き）・Worker は返事をしない・待ちは消える', net.reply.length === 0 && net.gas.length === 1 && edgeFwd() && awaitOf(env, 'C2') === null);
  net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '30')]);
  ok('M2-5 その後の「30」は取らない', rows(env, 'C2').length === 1 && net.gas.length === 1);
  net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '体重')]);
  await send(env, [tap(M, 'ma=w&v=68.4')]);
  ok('M2-6 ★カードのタップで記録したら待ちを消す', rows(env, 'C2').length === 2 && awaitOf(env, 'C2') === null);
  net.reply.length = 0;
  await send(env, [msg(M, '30')]);
  ok('M2-7 タップで記録した後の「30」は取らない', rows(env, 'C2').length === 2 && net.reply.length === 0);
  net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '体重')]);
  clock.t += 301 * 1000;
  net.reply.length = 0;
  await send(env, [msg(M, '30')]);
  ok('M2-8 ★待ちが切れた（5分）後の「30」は取らない', rows(env, 'C2').length === 2 && net.reply.length === 0 && net.gas.length === 1);
  net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '体重')]);
  net.reply.length = 0;
  await send(env, [msg(M, '300')]);
  ok('M2-9 待ちの間でも 20〜250 の外は取らない（GAS へ）', rows(env, 'C2').length === 2 && net.reply.length === 0 && net.gas.length === 1);
  net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '体重')]);
  await send(env, [tap(M, 'ma=done')]);
  ok('M2-10 「完了」で待ちを消す', awaitOf(env, 'C2') === null);
}

// ---------------- M3 混ざった要求（§23-3）
{
  const env = fresh();
  const r = await send(env, [msg(M, '68.5'), msg(EXP, 'こんにちは')]);
  ok('M3-1 ★体重と体重以外が混ざった要求：Worker が体重を1回記録・reply、本文は丸ごと edge 付きで GAS へ、GAS の結果で応答', r.status === 200 && rows(env, 'C2').length === 1 && net.reply.length === 1 && net.gas.length === 1 && edgeFwd() && net.gas[0].events.length === 2);
  net.gasFn = () => ({ status: 500, body: '' });
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  const e1 = msg(M, '70.1'), e2 = msg(EXP, 'こんにちは');
  const r2 = await send(env, [e1, e2]);
  ok('M3-2 GAS が失敗なら 500（LINE の再送に任せる）', r2.status === 500 && rows(env, 'C2').length === 2);
  net.gasFn = () => ({ status: 200, body: '{"success":true}' });
  net.reply.length = 0;
  const r3 = await send(env, [e1, e2]);
  ok('M3-3 ★同じイベントの再送で体重は二度記録しない・二度返事しない', r3.status === 200 && rows(env, 'C2').length === 2 && net.reply.length === 0);
}

// ---------------- M4 書く瞬間の見張り（I-LW11）
{
  const env = fresh();
  env._blockRe = /INSERT INTO body_requests/;
  const p = postWebhook(worker, env, { destination: 'x', events: [msg(M, '68.5')] });
  const r = await p;
  for (let i = 0; i < 50 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x));
  //   書く直前に紐付けが変わった（統合・付け替えの押し出しが先に入った）
  env._db.exec(`UPDATE customers SET line_user_id = NULL WHERE customer_id = 'C2'`);
  env._db.exec(`UPDATE customers SET line_user_id = '${M}' WHERE customer_id = 'C5'`);
  env._unblock();
  await r.done;
  ok('M4-1 ★書く瞬間に LINE の紐付けが変わっていたら記録しない（古い customer_id に書かない）・失敗の文を返す', rows(env, 'C2').length === 0 && rows(env, 'C5').length === 0 && /記録できませんでした/.test(lastText()), lastText());
  net.reply.length = 0;
  await send(env, [msg(M, '68.5')]);
  ok('M4-2 送り直せば新しい customer_id に記録', JSON.stringify(rows(env, 'C5')) === '[{"w":68.5,"f":null}]');
  env._db.exec(`UPDATE customers SET contract_status = 'expired' WHERE customer_id = 'C5'`);
  env._blockRe = /INSERT INTO body_requests/;
  const r2 = await postWebhook(worker, env, { destination: 'x', events: [msg(M, '69.5')] });
  for (let i = 0; i < 50 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x));
  env._unblock();
  await r2.done;
  ok('M4-3 解決の後に退会（expired）になったら書かない（見張りは contract_status も見る）', rows(env, 'C5').length === 1, JSON.stringify(rows(env, 'C5')));
}

// ---------------- M5 処理落ちの知らせ（§28〜§30）
{
  const env = fresh();
  env._blockRe = /SET state = 'processing'/;     // 受付の後、処理が始まらない（waitUntil が落ちた）
  const r = await postWebhook(worker, env, { destination: 'x', events: [msg(M, '68.5')] });
  ok('M5-0 受付は 200', r.status === 200);
  clock.t += 3 * 60 * 1000;
  ok('止めた所まで届いた', (await dropBlocked(env)) === 1);
  await runLineCron(env, clock.t);
  const pm = net.push.filter((p) => p.to === M);
  ok('M5-1 ★処理が落ちたイベントの本人へ1回だけ push（固定の文・体重の値を含まない）', pm.length === 1 && pm[0].messages[0].text === LOST_NOTIFY_TEXT && !/68/.test(JSON.stringify(pm[0])), JSON.stringify(net.push));
  await runLineCron(env, clock.t + 6 * 60 * 1000);
  ok('M5-2 次の見回りでは送らない（二度送らない）', net.push.filter((p) => p.to === M).length === 1);
}
{
  const env = fresh();
  env._blockRe = /AND k LIKE 'ev:%'/;   // 書けて返事した後、処理の終わりの片づけの前に落ちた（書き込みの batch で消えていなければ知らせが出てしまう）
  const r = await postWebhook(worker, env, { destination: 'x', events: [msg(M, '68.5')] });
  ok('M5-3a 止めた所まで届いた', (await dropBlocked(env)) === 1);
  clock.t += 3 * 60 * 1000;
  await runLineCron(env, clock.t);
  ok('M5-3 ★記録できた後に落ちたら知らせない（知らせの印は書き込みと同じ batch で消えている）', rows(env, 'C2').length === 1 && net.push.filter((p) => p.to === M).length === 0, JSON.stringify(net.push));
}
{
  const env = fresh();
  env._blockRe = /SET state = 'processing'/;
  await postWebhook(worker, env, { destination: 'x', events: [msg(M, '68.5')] });
  ok('止めた所まで届いた', (await dropBlocked(env)) === 1);
  env._db.exec(`UPDATE customers SET line_user_id = '${NEW}' WHERE customer_id = 'C2'`);   // その間に別の LINE に紐付いた
  clock.t += 3 * 60 * 1000;
  await runLineCron(env, clock.t);
  const st = env._db.prepare(`SELECT SUM(n) AS n FROM line_wh_stat WHERE key = 'lost_notify_skip'`).get();
  ok('M5-4 ★紐付けが別の LINE に変わっていたら知らせない（別人へ送らない）・数える', net.push.filter((p) => p.to === NEW || p.to === M).length === 0 && Number(st.n) === 1, JSON.stringify(net.push));
}
{
  const env = fresh();
  env._blockRe = /SET state = 'processing'/;
  await postWebhook(worker, env, { destination: 'x', events: [msg(M, '体重')] });
  ok('止めた所まで届いた', (await dropBlocked(env)) === 1);
  clock.t += 3 * 60 * 1000;
  await runLineCron(env, clock.t);
  ok('M5-5 書き込みをしないイベント（「体重」のカード）が落ちても知らせない', net.push.filter((p) => p.to === M).length === 0);
}
{
  const env = fresh();
  env._blockRe = /SET state = 'processing'/;
  await postWebhook(worker, env, { destination: 'x', events: [msg(M, '68.5')] });
  ok('止めた所まで届いた', (await dropBlocked(env)) === 1);
  clock.t += 3 * 60 * 1000;
  net.pushStatus = () => 500;
  await runLineCron(env, clock.t);
  await runLineCron(env, clock.t + 60000);
  await runLineCron(env, clock.t + 120000);
  await runLineCron(env, clock.t + 180000);
  const st = env._db.prepare(`SELECT SUM(n) AS n FROM line_wh_stat WHERE key = 'lost_notify_fail'`).get();
  ok('M5-6 push が失敗し続けたら3回で止めて数える（警報に乗る）', net.push.filter((p) => p.to === M).length === 3 && Number(st.n) === 1, String(net.push.filter((p) => p.to === M).length) + ' ' + st.n);
}

// ---------------- M6 スイッチ
{
  const env = fresh({ LINE_BODY_WORKER_SCOPE: 'Members' });
  await send(env, [msg(M, '68.5')]);
  ok('M6-1 ★SCOPE が厳密に members でなければ段A（オーナーだけ）＝会員は GAS へ・edge を付けない', rows(env, 'C2').length === 0 && net.gas.length === 1 && !/edge=/.test(net.gasUrls[0]));
}
{
  const env = fresh({ LINE_BODY_WORKER_ONLY: '' });
  await send(env, [msg(M, '68.5')]);
  ok('M6-2 ONLY が無ければ誰も処理しない（今と同じ）', rows(env, 'C2').length === 0 && net.reply.length === 0);
}

// ---------------- M7 機密の目印
{
  const env = fresh();
  logs.length = 0;
  await send(env, [msg(M, '73.7')]);
  env._blockRe = /SET state = 'processing'/;
  await postWebhook(worker, env, { destination: 'x', events: [msg(M, '73.7')] });
  ok('止めた所まで届いた', (await dropBlocked(env)) === 1);
  const dump = JSON.stringify(env._db.prepare(`SELECT * FROM line_body_state`).all()) + JSON.stringify(env._db.prepare(`SELECT * FROM line_wh_seen`).all()) + logs.join('\n');
  ok('M7-1 ★知らせの印・受付・console に LINE ID・体重の値・本文が無い', !dump.includes(M) && !dump.includes('73.7'), dump.slice(0, 300));
}

console.log(`\n${fail ? '❌' : '✅'} 段C 会員全員（入口から） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
