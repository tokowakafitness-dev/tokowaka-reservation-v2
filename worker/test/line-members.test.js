// 設計72 段C（改訂10〜24）：公式 LINE の体重を会員全員へ・2026-12-01
//   実行: node worker/test/line-members.test.js
//
//   入口（worker.fetch の /line/webhook・runLineCron）から通す。D1 は本物の SQLite（全 migration）。LINE と GAS は fetch の身代わり
//   M1 振り分けの表（§23-2）／M2 待ちの規則（決定0230・§23-4）／M3 混ざった要求（§23-3）／M4 書く瞬間の見張り（I-LW11）／
//   M5 処理落ちの知らせ（§28〜§30）／M6 スイッチ（SCOPE が無ければ段A のまま・edge を付けない）／M7 機密の目印／M8 契約の状態ごと（2026-12-15）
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
  //   2026-12-15 オーナー決定：会員登録が済んでいれば契約の状態を問わない（退会・統合済みだけ断る＝M8）
  for (const [uid, cid, label] of [[EXP, 'C3', 'expired（契約終了）'], [BLANK, 'C4', '契約の状態が空']]) {
    net.reply.length = 0;
    r = await send(env, [msg(uid, '68.5')]);
    ok(`M1-4 ★${label} の会員も Worker が記録して reply（GAS へ送らない）`, JSON.stringify(rows(env, cid)) === '[{"w":68.5,"f":null}]' && net.reply.length === 1 && net.gas.length === 0, JSON.stringify([rows(env, cid), net.reply.length, net.gas.length]));
    net.gas.length = 0; net.gasUrls.length = 0;
  }
  net.reply.length = 0;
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
  ok('M2-2 ★待ちの間の「30」は 30kg として記録・待ち w は消える（問いの待ち a に替わる）', JSON.stringify(rows(env, 'C2')) === '[{"w":30,"f":null}]' && awaitOf(env, 'C2') === 'a' && net.reply.length === 1);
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
  ok('M2-6 ★カードのタップで記録したら待ち w を消す（問いの待ち a に替わる）', rows(env, 'C2').length === 2 && awaitOf(env, 'C2') === 'a');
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

// ---------------- M8 体脂肪率のカード・問いの間の数字（2026-12-02 本番の不具合：体脂肪率のつもりの 21.4 が体重 72.2 を上書きした）
{
  const env = fresh();
  //   本番の手順そのまま：「体重」→「別の数値を入力する」→「72.2」→［記録する］→ カードを押さず「21.4」
  await send(env, [msg(M, '体重')]);
  await send(env, [tap(M, 'ma=manual&kind=w')]);
  await send(env, [msg(M, '72.2')]);
  ok('M8-0 72.2kg を記録・問いの待ち a', JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]' && awaitOf(env, 'C2') === 'a', JSON.stringify([rows(env, 'C2'), awaitOf(env, 'C2')]));
  await send(env, [tap(M, 'ma=askfat')]);
  ok('M8-1 ★［記録する］で体脂肪率のカードを返し、待ち f を立てる', awaitOf(env, 'C2') === 'f' && /体脂肪率/.test(lastText()), lastText());
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '21.4')]);
  ok('M8-2 ★★カードを押さずに打った「21.4」は体脂肪率 21.4%・体重 72.2 は残る（GAS へ送らない）',
    JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":21.4}]' && net.gas.length === 0 && net.reply.length === 1 && awaitOf(env, 'C2') === null,
    JSON.stringify([rows(env, 'C2'), net.gas.length, lastText()]));
}
{
  //   ボタンで押した場合は今と同じ
  const env = fresh();
  await send(env, [msg(M, '体重')]);
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  await send(env, [tap(M, 'ma=askfat')]);
  net.reply.length = 0;
  await send(env, [tap(M, 'ma=f&v=21.4')]);
  ok('M8-3 カードのボタンで 21.4% を押した場合は今と同じ（体重 72.2・体脂肪率 21.4・待ちは消える）',
    JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":21.4}]' && net.reply.length === 1 && awaitOf(env, 'C2') === null, JSON.stringify(rows(env, 'C2')));
  net.reply.length = 0; net.gas.length = 0;
  await send(env, [msg(M, '30')]);
  ok('M8-4 その後の「30」は取らない（今と同じ）', rows(env, 'C2').length === 1 && net.reply.length === 0 && net.gas.length === 1);
}
{
  //   体脂肪率のカードの間に範囲外（3〜60 の外）を打った＝体脂肪率の待ちの今の扱い（書かない・GAS へ・待ちは消える）
  const env = fresh();
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  await send(env, [tap(M, 'ma=askfat')]);
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '72.5')]);
  ok('M8-5 体脂肪率のカードの間の「72.5」（範囲外）は体重にも体脂肪率にもしない・GAS へ edge 付き・待ち f は残す（再送で体重に落ちない）',
    JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]' && net.reply.length === 0 && edgeFwd() && awaitOf(env, 'C2') === 'f', JSON.stringify(rows(env, 'C2')));
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, 'ありがとう')]);
  ok('M8-5b その後の数字でない文は今と同じく GAS へ・待ちは消える', awaitOf(env, 'C2') === null && edgeFwd() && rows(env, 'C2').length === 1);
}
{
  //   待ち f が5分で切れた後：待ちなしの規則（決定0230）に戻る＝小数は体重（今と同じ）。整数は取らない
  const env = fresh();
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  await send(env, [tap(M, 'ma=askfat')]);
  clock.t += 301 * 1000;
  net.reply.length = 0; net.gas.length = 0;
  await send(env, [msg(M, '21')]);
  ok('M8-6 待ち f が切れた後の「21」は取らない', JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]' && net.reply.length === 0 && net.gas.length === 1);
  net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '体重')]);   // 同じ日の2回目の記録（手での上書き）が今と同じく通ること
  await send(env, [msg(M, '72.0')]);
  ok('M8-7 待ちが切れた後でも「体重」からの記録は今と同じ', rows(env, 'C2').some((r) => r.w === 72), JSON.stringify(rows(env, 'C2')));
}
{
  //   「体脂肪率も記録しますか？」の問いの間（待ち a）：体脂肪率にも読める数字は体重にしない。体重にしか読めない数字・kg 付きは体重
  const env = fresh();
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(M, '21.4')]);
  const sk = env._db.prepare(`SELECT SUM(n) AS n FROM line_wh_stat WHERE key = 'num_hold'`).get();
  ok('M8-8 ★問いの間に打った「21.4」は体重にしない（GAS へ edge 付き・書かない・数える）・待ち a は残す（再送で体重に落ちない）',
    JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]' && net.reply.length === 0 && edgeFwd() && Number(sk.n) === 1 && awaitOf(env, 'C2') === 'a',
    JSON.stringify([rows(env, 'C2'), sk, awaitOf(env, 'C2')]));
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  net.reply.length = 0;
  await send(env, [msg(M, '72.6')]);
  ok('M8-9 問いの間の「72.6」（体脂肪率には読めない）は体重の打ち直しとして記録（今と同じ）', rows(env, 'C2').some((r) => r.w === 72.6) && net.reply.length === 1, JSON.stringify(rows(env, 'C2')));
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  await send(env, [msg(M, '45.5kg')]);
  ok('M8-10 問いの間でも kg 付きは体重', rows(env, 'C2').some((r) => r.w === 45.5), JSON.stringify(rows(env, 'C2')));
  await send(env, [msg(M, '体重')]);
  await send(env, [msg(M, '72.3')]);
  ok('M8-11 手で入れた体重の後も待ち a', awaitOf(env, 'C2') === 'a');
  await send(env, [tap(M, 'ma=done')]);
  ok('M8-12 「今日はここまで」で待ち a を消す', awaitOf(env, 'C2') === null);
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  clock.t += 301 * 1000;
  net.reply.length = 0;
  await send(env, [msg(M, '45.5')]);
  ok('M8-13 待ち a が切れた後の小数は待ちなしの規則（体重・決定0230＝今と同じ）', rows(env, 'C2').some((r) => r.w === 45.5) && net.reply.length === 1);
}

{
  //   関門② 重大1：問いの間の「21.4」を GAS へ転送して失敗（500）→ LINE が同じイベントを再送しても体重にしない
  const env = fresh();
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  net.gasFn = () => ({ status: 500, body: '' });
  const e = msg(M, '21.4');
  const r1 = await send(env, [e]);
  net.gasFn = () => ({ status: 200, body: '{"success":true}' });
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  const r2 = await send(env, [e]);
  ok('M8-14 ★転送が失敗（500）して再送されても「21.4」は体重にしない（再送も GAS へ）',
    r1.status === 500 && r2.status === 200 && JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]' && net.reply.length === 0 && edgeFwd(),
    JSON.stringify([r1.status, r2.status, rows(env, 'C2')]));
}
{
  //   関門② 重大2：振り分けの後・処理の前に待ちが消えた（別の要求が先に取った）＝待ち f のつもりの「21.4」を体重にしない
  const env = fresh();
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  await send(env, [tap(M, 'ma=askfat')]);
  env._blockRe = /SET state = 'processing'/;
  const p = await postWebhook(worker, env, { destination: 'x', events: [msg(M, '21.4')] });
  for (let i = 0; i < 200 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x));
  env._db.exec(`DELETE FROM line_body_state WHERE k = 'await:C2'`);   // 別の要求の処理が待ちを取った
  net.reply.length = 0;
  env._unblock();
  await p.done;
  ok('M8-15 ★振り分けで待ち f・処理のときは待ちなし＝書かない・失敗の文（送り直してもらう）',
    JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]' && /記録できませんでした/.test(lastText()), JSON.stringify([rows(env, 'C2'), lastText()]));
  //   逆向き：振り分けは待ちなし（体重の小数）・処理の前に［記録する］が待ち f を立てた＝体脂肪率にもしない・待ち f は戻す
  env._db.exec(`DELETE FROM line_body_state WHERE k = 'await:C2'`);
  env._blockRe = /SET state = 'processing'/;
  const p2 = await postWebhook(worker, env, { destination: 'x', events: [msg(M, '45.5')] });
  for (let i = 0; i < 200 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x));
  env._db.prepare(`INSERT INTO line_body_state (k, v, expires_at) VALUES ('await:C2', 'f', ?)`).run(clock.t + 300000);
  net.reply.length = 0;
  env._unblock();
  await p2.done;
  ok('M8-16 ★振り分けで待ちなし・処理のときは待ち f＝体重にも体脂肪率にもしない・待ち f は戻す',
    JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]' && /記録できませんでした/.test(lastText()) && awaitOf(env, 'C2') === 'f', JSON.stringify([rows(env, 'C2'), awaitOf(env, 'C2')]));
}
{
  //   関門② 中：問いの待ち a を立てられなければ「体脂肪率も記録しますか？」を出さない（体重の記録の返事は出す）
  const env = fresh();
  env._failRe = /INSERT INTO line_body_state \(k, v, expires_at\) VALUES \(\?, \?, \?\)/;
  net.reply.length = 0;
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  env._failRe = null;
  const ms = (net.reply[0] && net.reply[0].messages) || [];
  ok('M8-17 待ち a を立てられないときは問いを出さない・記録の返事は出す', rows(env, 'C2').length === 1 && ms.length === 1 && ms[0].altText !== '体脂肪率の確認' && awaitOf(env, 'C2') === null,
    JSON.stringify(ms.map((m) => m.altText || m.text)));
  net.reply.length = 0;
  await send(env, [msg(M, '体重')]);
  await send(env, [tap(M, 'ma=w&v=72.3')]);
  ok('M8-18 立てられたときは問いを出す（2通目が体脂肪率の確認）', ((net.reply[1] && net.reply[1].messages) || []).some((m) => m.altText === '体脂肪率の確認'));
}

{
  //   関門② 再：同じ要求に同じ会員の続いたイベント（「体重」→「72.5」・［記録する］→「21.4」）は、前のイベントが立てた待ちで正しく扱う（失敗にしない）
  const env = fresh();
  net.reply.length = 0;
  await send(env, [msg(M, '体重'), msg(M, '72.5')]);
  ok('M8-19 同じ要求の「体重」→「72.5」は 72.5kg（失敗の文を出さない）', JSON.stringify(rows(env, 'C2')) === '[{"w":72.5,"f":null}]' && !/記録できませんでした/.test(JSON.stringify(net.reply)), JSON.stringify(rows(env, 'C2')));
  //   問いの待ち a の間に同じ要求で［記録する］→「21.4」：振り分けは応答の前の待ち a で見る＝書かない側（体重にはしない）
  await send(env, [tap(M, 'ma=askfat'), msg(M, '21.4')]);
  ok('M8-20a 待ち a の間の同じ要求の［記録する］→「21.4」は体重にしない（書かない側）', JSON.stringify(rows(env, 'C2')) === '[{"w":72.5,"f":null}]', JSON.stringify(rows(env, 'C2')));
  await send(env, [tap(M, 'ma=done')]);
  net.reply.length = 0;
  await send(env, [tap(M, 'ma=askfat'), msg(M, '21.4')]);
  ok('M8-20 待ちなしで同じ要求の［記録する］→「21.4」は体脂肪率', JSON.stringify(rows(env, 'C2')) === '[{"w":72.5,"f":21.4}]' && !/記録できませんでした/.test(JSON.stringify(net.reply)), JSON.stringify(rows(env, 'C2')));
}
{
  //   関門② 3周目：待ち f の間に同じ要求で数字が2件／タップの後に数字＝2件目を体重にしない
  const env2 = fresh();
  await send(env2, [tap(M, 'ma=w&v=72.2')]);
  await send(env2, [tap(M, 'ma=askfat')]);
  net.reply.length = 0;
  await send(env2, [msg(M, '21.4'), msg(M, '22.1')]);
  ok('M8-22 ★待ち f の同じ要求の「21.4」「22.1」：1件目は体脂肪率・2件目は体重にしない', JSON.stringify(rows(env2, 'C2')) === '[{"w":72.2,"f":21.4}]', JSON.stringify(rows(env2, 'C2')));
  await send(env2, [tap(M, 'ma=askfat')]);
  clock.t += 30 * 1000;
  await send(env2, [tap(M, 'ma=askfat')]);
  await send(env2, [tap(M, 'ma=done'), msg(M, '23.4')]);
  ok('M8-23 ★待ち f の同じ要求の「今日はここまで」→「23.4」は体重にしない', JSON.stringify(rows(env2, 'C2')) === '[{"w":72.2,"f":21.4}]', JSON.stringify(rows(env2, 'C2')));
}
{
  //   転送が失敗した後の再送（待ち f の範囲外）も体重にしない
  const env = fresh();
  await send(env, [tap(M, 'ma=w&v=72.2')]);
  await send(env, [tap(M, 'ma=askfat')]);
  net.gasFn = () => ({ status: 500, body: '' });
  const e = msg(M, '72.5');
  await send(env, [e]);
  net.gasFn = () => ({ status: 200, body: '{"success":true}' });
  await send(env, [e]);
  ok('M8-21 ★待ち f の範囲外「72.5」を転送失敗の後に再送されても体重にしない', JSON.stringify(rows(env, 'C2')) === '[{"w":72.2,"f":null}]', JSON.stringify(rows(env, 'C2')));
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
  //   ★解決（応答の前）の後・書く直前に状態が変わった：退会・統合済みは書かない／expired（契約終了）は書く（2026-12-15）
  for (const [cs, want, label] of [['退会', 1, 'M4-3 ★解決の後に「退会」になったら書かない（見張りは contract_status も見る）'],
                                   ['退会（12月）', 1, 'M4-3b ★解決の後に「退会」を含む値になっても書かない'],
                                   ['休会', 2, 'M4-5b 解決の後に休会になっても書く'],
                                   ['統合済み', 1, 'M4-4 ★解決の後に「統合済み」になったら書かない'],
                                   ['expired', 2, 'M4-5 解決の後に expired（契約終了）になっても書く']]) {
    env._db.exec(`UPDATE customers SET contract_status = 'active' WHERE customer_id = 'C5'`);
    env._db.exec(`DELETE FROM body_measurements WHERE customer_id = 'C5' AND weight_kg <> 68.5`);
    env._blockRe = /INSERT INTO body_requests/;
    const r2 = await postWebhook(worker, env, { destination: 'x', events: [msg(M, '69.5')] });
    for (let i = 0; i < 50 && !env._blocked.length; i++) await new Promise((x) => setImmediate(x));
    env._db.exec(`UPDATE customers SET contract_status = '${cs}' WHERE customer_id = 'C5'`);
    env._unblock();
    await r2.done;
    ok(label, rows(env, 'C5').length === want, JSON.stringify(rows(env, 'C5')));
  }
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
for (const [cs, want, label] of [['退会', 0, 'M5-4b ★処理が落ちた後に退会になったら知らせない・数える（2026-12-15）'], ['統合済み', 0, 'M5-4c 統合済みになっても知らせない'], ['休会', 1, 'M5-4d 休会になっても知らせる（受け付ける会員）']]) {
  const env = fresh();
  net.push.length = 0;
  env._blockRe = /SET state = 'processing'/;
  await postWebhook(worker, env, { destination: 'x', events: [msg(M, '68.5')] });
  ok('止めた所まで届いた', (await dropBlocked(env)) === 1);
  env._db.exec(`UPDATE customers SET contract_status = '${cs}' WHERE customer_id = 'C2'`);
  clock.t += 3 * 60 * 1000;
  await runLineCron(env, clock.t);
  const st = env._db.prepare(`SELECT SUM(n) AS n FROM line_wh_stat WHERE key = 'lost_notify_skip'`).get();
  ok(label, net.push.filter((p) => p.to === M).length === want && (want === 1 || Number(st.n) === 1), JSON.stringify([net.push.length, st.n]));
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

// ---------------- M8 契約の状態ごと（2026-12-15 オーナー決定：会員登録が済んでいれば記録・退会と統合済みだけ断る）
{
  const env = fresh();
  const cases = [['U_PAUSE_0006', 'C6', '休会', true], ['U_SUSP_0007', 'C7', 'suspended', true], ['U_NULL_0008', 'C8', null, true],
                 ['U_WD_0009', 'C9', '退会', false], ['U_MRG_0010', 'C10', '統合済み', false], ['U_WD2_0011', 'C11', '退会（12月）', false]];
  for (const [u, c, cs] of cases) env._db.prepare(`INSERT INTO customers (customer_id, name, line_user_id, contract_status, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`).run(c, '見本' + c, u, cs);
  for (const [u, c, cs, want] of cases) {
    net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
    await send(env, [msg(u, '68.5')]);
    if (want) ok(`M8-1 ★契約の状態「${cs}」の会員の「68.5」は記録して reply`, JSON.stringify(rows(env, c)) === '[{"w":68.5,"f":null}]' && net.reply.length === 1 && net.gas.length === 0, JSON.stringify([rows(env, c), net.reply.length, net.gas.length]));
    else ok(`M8-2 ★契約の状態「${cs}」の会員は記録しない・返事しない・GAS へ edge 付き（今まで通り）`, rows(env, c).length === 0 && net.reply.length === 0 && edgeFwd(), JSON.stringify([rows(env, c), net.reply.length, net.gasUrls]));
  }
  //   「体重」の待ち・タップも同じ（退会は Worker が受けない）
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg('U_WD_0009', '体重')]);
  ok('M8-3 退会の会員の「体重」は Worker が受けない（GAS へ edge 付き・待ちを立てない）', net.reply.length === 0 && edgeFwd() && awaitOf(env, 'C9') === null);
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg('U_PAUSE_0006', '体重')]);
  ok('M8-4 休会の会員の「体重」は Worker が受ける（待ち w）', net.reply.length === 1 && net.gas.length === 0 && awaitOf(env, 'C6') === 'w');
  //   オーナーは「退会」でも今どおり記録（ONLY のオーナーは状態を問わない）
  env._db.exec(`UPDATE customers SET contract_status = '退会' WHERE customer_id = 'C1'`);
  net.reply.length = 0;
  await send(env, [msg(OWN, '72.4')]);
  ok('M8-5 オーナーは契約の状態が「退会」でも記録（今どおり）', JSON.stringify(rows(env, 'C1')) === '[{"w":72.4,"f":null}]' && net.reply.length === 1);
}
{
  //   LINE ID が2行に当たる：本番の D1 は UNIQUE だが、解決は「ちょうど1行」を自分でも確かめる（今どおり断る）。検査のために UNIQUE を外した表で通す
  const env = fresh();
  const d = env._db;
  const sql = d.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'customers'`).get().sql;
  const noUnique = sql.replace(/line_user_id(\s+)TEXT UNIQUE/, 'line_user_id$1TEXT');
  ok('M8-6 前提：UNIQUE を外せた', noUnique !== sql, sql.slice(0, 200));
  d.exec(`PRAGMA foreign_keys = OFF; ALTER TABLE customers RENAME TO customers_old;`);
  d.exec(noUnique);
  d.exec(`INSERT INTO customers SELECT * FROM customers_old; DROP TABLE customers_old;`);
  d.prepare(`INSERT INTO customers (customer_id, name, line_user_id, contract_status, created_at, updated_at) VALUES ('C12', '見本C12', ?, 'expired', 1, 1)`).run(EXP);
  net.reply.length = 0; net.gas.length = 0; net.gasUrls.length = 0;
  await send(env, [msg(EXP, '68.5')]);
  ok('M8-7 ★LINE ID が2行に当たれば（契約終了どうしでも）記録しない・返事しない・GAS へ', rows(env, 'C3').length === 0 && rows(env, 'C12').length === 0 && net.reply.length === 0 && edgeFwd(), JSON.stringify([rows(env, 'C3'), rows(env, 'C12'), net.reply.length]));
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
