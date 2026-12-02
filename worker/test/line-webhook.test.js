// 設計72：公式 LINE の webhook（受け口）を Worker へ（段A）・2026-11-29
//   実行: node worker/test/line-webhook.test.js
//
//   入口（worker.fetch の /line/webhook・scheduled 相当の runLineCron・/line/testers・/quota/status?linewh=1）から通す。
//   D1 は本物の SQLite（全 migration）。LINE と GAS は fetch の身代わり。waitUntil は捕まえて待つ（途中で止めることもできる）
//   ★オーナー以外に反映しない（2026-11-29 オーナー指示）：Worker が処理するのは名簿×ONLY の1人の体重だけ。
//     それ以外は本文を1バイトも変えず応答の前に GAS へ・GAS の結果で応答・Worker は LINE を呼ばない（W3・W5）
//   W1 署名／W2 受付の確定と重複／W2b D1 が使えない／W2c 途中で落ちた／W3 振り分け表（二重の絞り）／W4 GAS と文面の突き合わせ（GAS の元のコードを vm で）／
//   W4b 前回値の出所／W4c 同時の二度押し・待ちの境界／W4d 書き込みと返信の失敗／W5 転送／W6 計測／W7 機密の目印／
//   W4e 記録のカードの中身＝altText の値／W4f Flex の形（LINE の上限）／W4h カードの値＝altText（全場面・0.0 の境界）／W4g 前回比の色（目標体重）／
//   W8 スイッチ／W9 警報（宛先はオーナーだけ）／W10 /line/testers
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import worker from '../src/index.js';
import { _deps, runLineCron, classify, onlyHash } from '../src/routes/line-webhook.js';
import { makeEnv, seed, makeNet, postWebhook, msg, tap, follow, evId, jstMs, applySchema, ownerHash } from './_line-harness.mjs';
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
  net.reply.length = 0; net.push.length = 0; net.gas.length = 0; net.gasRaw.length = 0; net.gasBytes.length = 0; net.gasHeaders.length = 0; net.other.length = 0;
  net.replyStatus = () => 200; net.pushStatus = () => 200; net.gasFn = () => ({ status: 200, body: '{"success":true}' }); net.hang = null;
  return env;
}
const q1 = (env, sql, ...a) => { const r = env._db.prepare(sql).get(...a); return r ? Object.assign({}, r) : null; };
const qa = (env, sql, ...a) => env._db.prepare(sql).all(...a).map((r) => Object.assign({}, r));
const qn = (env, sql, ...a) => Number(Object.values(q1(env, sql, ...a))[0]);
const stat = (env, key) => qn(env, `SELECT COALESCE(SUM(n), 0) AS n FROM line_wh_stat WHERE key = ?`, key);
async function send(env, events, opt) { const r = await postWebhook(worker, env, { destination: 'Udest', events }, opt); await r.done; return r; }
//   記録の返事はカード（altText が今の文）。入力・確認のカードは [flex:…] で示す
const CARD_ALTS = ['体重の入力', '体脂肪率の入力', '体脂肪率の確認'];
const replyTexts = () => net.reply.map((p) => p.messages.map((m) => (m.type === 'text' ? m.text : (CARD_ALTS.includes(m.altText) ? '[flex:' + m.altText + ']' : m.altText))).join(' / '));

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

// ============================================================ W2 受付の確定と重複（オーナーの体重だけ）
{
  const env = fresh();
  const ev = msg(T, '70.4');
  const r = await postWebhook(worker, env, { destination: 'x', events: [ev] });
  const atResponse = qn(env, `SELECT COUNT(*) FROM line_wh_seen WHERE event_id = ?`, ev.webhookEventId);
  await r.done;
  ok('W2-1 ★応答を見た時点で受付の行がある', r.status === 200 && atResponse === 1, `rows=${atResponse}`);
  ok('W2-2 体重を記録して返信1回・GAS へは送らない', net.reply.length === 1 && net.gas.length === 0 && qn(env, `SELECT COUNT(*) FROM body_measurements WHERE customer_id = 'C1'`) === 1);
  await send(env, [ev]);
  ok('W2-3 同じ eventId をもう一度 → 返信も転送も記録も増えない・dup を数える', net.reply.length === 1 && net.gas.length === 0
    && qn(env, `SELECT COUNT(*) FROM body_measurements WHERE customer_id = 'C1'`) === 1 && stat(env, 'dup') === 1);
  const env2 = fresh();
  const e2 = msg(T, '70.2');
  await send(env2, [e2, { ...e2 }]);
  ok('W2-4 1つの要求に同じ eventId が2つ → 1回だけ処理', net.reply.length === 1 && stat(env2, 'dup') === 1);
  const env3 = fresh();
  const body3 = { destination: 'x', events: [msg(T, '70.0', { id: '' })] };
  const r3 = await postWebhook(worker, env3, body3); await r3.done;
  ok('W2-5 webhookEventId なし → Worker は処理せず本文そのまま転送', net.reply.length === 0 && net.gasRaw[0] === JSON.stringify(body3) && qn(env3, 'SELECT COUNT(*) FROM line_wh_seen') === 0);
}

// ============================================================ W2b D1 が使えない
{
  for (const [name, gasFn, want] of [['GAS が success:true', () => ({ status: 200, body: '{"success":true}' }), 200],
    ['GAS が success:false', () => ({ status: 200, body: '{"success":false,"code":"UNAUTHORIZED"}' }), 500],
    ['GAS が打ち切り', () => ({ throwName: 'TimeoutError' }), 500]]) {
    const env = fresh();
    env._failRe = /INSERT INTO line_wh_seen/;
    net.gasFn = gasFn;
    const payload = { destination: 'x', events: [msg(T, '70.5')] };
    const r = await postWebhook(worker, env, payload);
    await r.done;
    ok(`W2b-1 オーナーの体重で受付の batch が例外・${name} → ${want}・Worker は返信も記録もしない`, r.status === want && net.reply.length === 0
      && qn(env, `SELECT COUNT(*) FROM body_measurements`) === 0, `status=${r.status}`);
    ok(`W2b-2 ${name}：元の本文をそのまま同期で転送`, net.gasRaw[0] === JSON.stringify(payload));
  }
  //   オーナー以外の要求は D1 が全部落ちていても GAS へ届き、GAS の結果で応答する（D1 に先に触れない）
  const env = fresh();
  env._failRe = /./;
  const p2 = { destination: 'x', events: [msg(M, 'こんにちは'), follow('U_NEW_0009')] };
  const r2 = await postWebhook(worker, env, p2); await r2.done;
  ok('W2b-3 ★D1 が全部使えなくても、オーナー以外の要求は本文そのまま GAS へ・GAS の結果で 200', r2.status === 200 && net.gasRaw.length === 1 && net.gasRaw[0] === JSON.stringify(p2));
  ok('W2b-4 console は固定の語だけ（d1_down / resolve_fail / stat_fail）', logs.some((l) => l === 'line_wh d1_down'));
}

// ============================================================ W2c 途中で落ちた（waitUntil を捨てる）
{
  const env = fresh();
  env._blockRe = /SET state = 'processing'/;
  const r = await postWebhook(worker, env, { destination: 'x', events: [msg(T, '70.6')] });
  ok('W2c-1 応答は 200（受付は確定済み）', r.status === 200);
  await new Promise((res) => setTimeout(res, 20));
  clock.t += 2 * 60000 + 1000;
  const blocked = env._blocked.splice(0); env._blockRe = null;
  await runLineCron(env, clock.t);
  ok('W2c-2 見回りが worker_lost を数える', stat(env, 'worker_lost') === 1);
  ok('W2c-3 オーナーへ警報が1通（固定の文・宛先はオーナー）', net.push.filter((p) => /失敗があります/.test(p.messages[0].text) && p.to === T).length === 1);
  blocked.forEach((f) => f());
  await r.done;
  ok('W2c-4 ★lost の後に遅れて始まった処理は記録・返信・転送が0回', net.reply.length === 0 && net.gas.length === 0
    && qn(env, `SELECT COUNT(*) FROM body_measurements`) === 0 && stat(env, 'late_start') === 1);
  ok('W2c-5 受付は lost のまま', qa(env, `SELECT state FROM line_wh_seen`).every((x) => x.state === 'lost'));
  const env2 = fresh();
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
}

// ============================================================ W3 振り分け表（全セル）・★オーナー以外は本文そのまま GAS へ・Worker は LINE を呼ばない
{
  const kinds = [
    ['msg 体重', (u) => msg(u, '体重'), 'w'], ['msg 数値', (u) => msg(u, '68.2kg'), 'w'], ['msg 会話', (u) => msg(u, '明日9時に予約したい'), 'none'],
    ['msg 範囲外の数', (u) => msg(u, '300'), 'none'], ['msg 画像', (u) => ({ ...msg(u, ''), message: { type: 'image', id: 'i1' } }), 'none'],
    ['tap ma=w', (u) => tap(u, 'ma=w&v=70'), 'w'], ['tap ma=未知', (u) => tap(u, 'ma=zzz'), 'w'], ['tap vac=off', (u) => tap(u, 'vac=off'), 'none'],
    ['tap vac=test', (u) => tap(u, 'vac=test'), 'none'], ['tap その他', (u) => tap(u, 'act=book&x=1'), 'none'],
    ['follow', (u) => follow(u), 'none'], ['unfollow', (u) => ({ ...follow(u), type: 'unfollow' }), 'none'],
    ['userId なし', () => ({ ...msg('', '70'), source: { type: 'group', groupId: 'G0000' } }), 'none'],
  ];
  const ctxs = [
    ['オーナー（名簿×ONLY）', { who: T }, true],
    ['テスター外の会員', { who: M }, false],
    ['名簿にいるが ONLY が別人', { who: T, vars: { LINE_BODY_WORKER_ONLY: ownerHash('C2') } }, false],
    ['ONLY は本人だが名簿にいない', { who: T, testers: false }, false],
    ['名簿と ONLY が別の会員（C2 を両方）', { who: M, c2: true, vars: { LINE_BODY_WORKER_ONLY: ownerHash('C2') }, onlyC2Tester: true }, true],
    ['ONLY 未設定', { who: T, vars: { LINE_BODY_WORKER_ONLY: '' } }, false],
    ['ONLY の形が違う（大文字）', { who: T, vars: { LINE_BODY_WORKER_ONLY: ownerHash('C1').toUpperCase() } }, false],
    ['ONLY が customer_id そのもの', { who: T, vars: { LINE_BODY_WORKER_ONLY: 'C1' } }, false],
    ['スイッチ未設定', { who: T, vars: { LINE_BODY_WORKER: '' } }, false],
    ['トークンなし', { who: T, vars: { LINE_CHANNEL_ACCESS_TOKEN: '' } }, false],
    ['解決の SELECT が例外', { who: T, failRe: /JOIN line_body_testers/ }, false],
  ];
  let cells = 0; const bad = [];
  for (const [kn, mk, cls] of kinds) {
    for (const [cn, c, ownerOk] of ctxs) {
      const env = fresh({ vars: c.vars || {}, testers: c.testers });
      if (c.onlyC2Tester) env._db.exec(`DELETE FROM line_body_testers; INSERT INTO line_body_testers (customer_id, updated_at) VALUES ('C2', 1)`);
      if (c.failRe) env._failRe = c.failRe;
      const ev = mk(c.who);
      const bodyStr = JSON.stringify({ destination: 'Udest', events: [ev] });
      const r = await postWebhook(worker, env, bodyStr); await r.done;
      const toWorker = cls === 'w' && ownerOk;
      cells++;
      if (toWorker) {
        if (net.gas.length !== 0) bad.push(`${kn}×${cn}: Worker の担当なのに GAS へ`);
      } else {
        const sent = net.gasBytes[0];
        const sameBytes = sent && Buffer.compare(sent, Buffer.from(bodyStr, 'utf8')) === 0;
        const h = net.gasHeaders[0] || {};
        if (net.gas.length !== 1 || !sameBytes) bad.push(`${kn}×${cn}: 本文が同一でない gas=${net.gas.length}`);
        if (net.reply.length || net.push.length) bad.push(`${kn}×${cn}: ★Worker が LINE を呼んだ reply=${net.reply.length} push=${net.push.length}`);
        if (!h['X-Line-Signature'] || h['Content-Type'] !== 'application/json; charset=utf-8') bad.push(`${kn}×${cn}: ヘッダが LINE のまま転送されていない`);
        if (r.status !== 200) bad.push(`${kn}×${cn}: status=${r.status}`);
        if (qn(env, 'SELECT COUNT(*) FROM line_wh_seen') !== 0 || qn(env, 'SELECT COUNT(*) FROM body_measurements') !== 0) bad.push(`${kn}×${cn}: D1 に受付・記録が残った`);
      }
    }
  }
  ok(`W3-1 ★振り分け表の全 ${cells} セル：オーナー以外は本文を1バイトも変えず GAS へ・ヘッダも同じ・Worker は reply/push 0回・D1 に受付も体の記録も置かない（数えと時間だけ＝W7）`, bad.length === 0, bad.slice(0, 6).join(' | '));
  //   要求にオーナー以外のイベントが1つでも混ざれば、オーナーの体重も含めて本文そのまま GAS へ（Worker は処理しない）
  const env = fresh();
  const mixed = JSON.stringify({ destination: 'x', events: [msg(T, '70.1'), msg(M, 'こんにちは')] });
  await postWebhook(worker, env, mixed).then((r) => r.done);
  ok('W3-2 ★混ざった要求は丸ごと本文そのまま GAS へ・Worker は処理しない', net.gasRaw.length === 1 && net.gasRaw[0] === mixed && net.reply.length === 0 && qn(env, 'SELECT COUNT(*) FROM line_wh_seen') === 0);
  //   本文の書き方（空白・\u エスケープ・キーの順）もそのまま
  const env2 = fresh();
  const odd = '{ "events" : [ {"type":"message","message":{"type":"text","text":"\\u3053\\u3093\\u306b\\u3061\\u306f","id":"1"},"webhookEventId":"01ODD","source":{"userId":"U_MEMBER_0002","type":"user"},"timestamp":1,"replyToken":"r"} ], "destination":"x" }\n';
  await postWebhook(worker, env2, odd).then((r) => r.done);
  ok('W3-3 ★空白・エスケープ・キーの順も含めて同じバイト列', net.gasBytes.length === 1 && Buffer.compare(net.gasBytes[0], Buffer.from(odd, 'utf8')) === 0);
  const envCT = fresh();
  const reqCT = new Request('https://w.example/', { method: 'POST', body: 'x' }).headers.get('Content-Type');
  const rq = await postWebhook(worker, envCT, JSON.stringify({ destination: 'x', events: [msg(M, 'ct')] }), { noCT: true }); await rq.done;
  ok('W3-3b ★Content-Type は届いたものをそのまま（補わない・書き換えない）', net.gasHeaders.length === 1 && net.gasHeaders[0]['Content-Type'] === reqCT && reqCT !== 'application/json; charset=utf-8', `${net.gasHeaders[0] && net.gasHeaders[0]['Content-Type']} / ${reqCT}`);
  const env3 = fresh();
  await send(env3, [tap(T, 'ma=manual&kind=f')]);
  net.gas.length = 0; net.reply.length = 0;
  await send(env3, [msg(T, 'abc')]);
  ok('W3-4 待ちがあるオーナーの文は Worker（読み取れない旨を返す）', net.gas.length === 0 && /体脂肪率として読み取れませんでした/.test(replyTexts().pop() || ''));
  ok('W3-5 classify は純関数（スイッチ off なら fwd）', classify(msg(T, '70'), { on: false, who: () => ({ cid: 'C1' }) }) === 'fwd');
  ok('W3-6 onlyHash は小文字16進64桁だけ', onlyHash({ LINE_BODY_WORKER_ONLY: ownerHash('C1') }) === ownerHash('C1') && onlyHash({ LINE_BODY_WORKER_ONLY: ownerHash('C1') + '0' }) === '' && onlyHash({}) === '');
}

// ============================================================ W4 GAS と文面の突き合わせ（GAS の元のコードを vm で）
//   記録のカードの中の値が altText（従来の文）と同じかを、文から期待するカードの文字の列を作って比べる（関門② Codex 指摘）
//   対応：+X → ▲ X／−X → ▼ X／絶対値が 0.0 なら ±0.0（値は同じ 0.0・符号は丸める前の誤差なので見せない）／日付は M/D
const mdT = (d) => { const x = /^\d{4}-(\d{2})-(\d{2})$/.exec(d); return x ? Number(x[1]) + '/' + Number(x[2]) : d; };
function expectCardTexts(alt) {
  const L = alt.split('\n'); let x;
  if ((x = /^記録しました。([\d.]+)kg（(\d{4}-\d{2}-\d{2})）$/.exec(L[0]))) {
    const out = ['記録しました（' + mdT(x[2]) + '）', x[1], 'kg']; let i = 1;
    if (L[i] === '※本日2回目です。最新の値で見ます') { out.push(L[i]); i++; }
    if ((x = /^前回（(\d{4}-\d{2}-\d{2})）から ([+−])([\d.]+)kg$/.exec(L[i] || ''))) { out.push('前回 ' + mdT(x[1]) + ' から', x[3] === '0.0' ? '±0.0kg' : (x[2] === '+' ? '▲ ' : '▼ ') + x[3] + 'kg'); i++; }
    if ((x = /^直近7回の平均 ([\d.]+)kg$/.exec(L[i] || ''))) { out.push('直近7回の平均', x[1] + 'kg', L[i + 1]); i += 2; }
    else if ((x = /^あと(\d+)回記録すると、平均の線が出ます。$/.exec(L[i] || ''))) { out.push('直近7回の平均', 'あと' + x[1] + '回で表示'); i++; }
    return i === L.length ? out : null;
  }
  if ((x = /^体脂肪率 ([\d.]+)% を記録しました$/.exec(L[0])) && L.length === 3) {
    const f = /^体脂肪量 (.+)$/.exec(L[1]), l = /^除脂肪量 (.+)$/.exec(L[2]);
    return f && l ? ['体脂肪率を記録しました', x[1], '%', '体脂肪量', f[1], '除脂肪量', l[1], 'カルテで推移を見る'] : null;
  }
  return null;
}
const RECORD_BAD = [];
function checkRecordCard(m) {
  if (m.type !== 'flex' || ['体重の入力', '体脂肪率の入力', '体脂肪率の確認'].includes(m.altText)) return;
  const texts = []; (function w(x) { if (!x || typeof x !== 'object') return; if (x.type === 'text') texts.push(x.text); for (const k of ['contents', 'body']) { const v = x[k]; if (Array.isArray(v)) v.forEach(w); else if (v && typeof v === 'object') w(v); } })(m.contents);
  const exp = expectCardTexts(m.altText);
  if (!exp || JSON.stringify(exp) !== JSON.stringify(texts)) RECORD_BAD.push(m.altText.replace(/\n/g, '⏎') + ' ≠ ' + texts.join('|'));
}
const W4_ALL = [];   // W4 で Worker が返した全部（W4f で形を見る）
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

  //   ★値で突き合わせる（I-LW5・2026-12-02 見た目は Worker だけ新しい版）：送る文の数・文・タップの postback・入力カードの見出しと前回（日付は M/D に直して）。
  //     記録の返事は Worker ではカード＝altText が GAS の文と同じであること
  const walkCard = (root) => { const acts = [], texts = []; (function w(x) { if (!x || typeof x !== 'object') return; if (x.action) acts.push(x.action); if (x.type === 'text') texts.push(x.text);
    for (const k of ['contents', 'body', 'header']) { const v = x[k]; if (Array.isArray(v)) v.forEach(w); else if (v && typeof v === 'object') w(v); } })(root); return { acts, texts }; };
  //   記録の返事：GAS は文・Worker はカード。両方を REC に寄せる（Worker が文に戻ったら T と REC で食い違う＝関門② Codex 再指摘）
  const REC_RE = /^(記録しました。[\d.]+kg|体脂肪率 [\d.]+% を記録しました)/;
  const semantic = (m, side) => {
    if (m.type === 'text') return [side === 'gas' && REC_RE.test(m.text) ? 'REC' : 'T', m.text];
    const { acts, texts } = walkCard(m.contents);
    if (m.altText === '体重の入力' || m.altText === '体脂肪率の入力') return ['IN', m.altText, texts[0], String(texts[1]).replace(/（(\d{4})-(\d{2})-(\d{2})）/, (_, y, mo, d) => '（' + Number(mo) + '/' + Number(d) + '）'), acts];
    if (m.altText === '体脂肪率の確認') return ['ASK', acts];
    return ['REC', m.altText];
  };
  const proj = (out, side) => JSON.stringify(out.map((p) => ({ t: p.replyToken, m: p.messages.map((mm) => semantic(mm, side)) })));
  let mism = 0, firstBad = '', textRec = 0;
  for (const { ms, ev } of sc) {
    clock.t = ms;
    gasOut.length = 0;
    if (ev.type === 'message') g._maHandleMessageInner(ev); else g._maHandlePostbackInner(ev);
    net.reply.length = 0;
    const isWorker = classify(ev, { on: true, who: (u) => (u === T ? { cid: 'C1', aw: (awaitMap[T] && awaitMap[T].exp > clock.t) ? 'x' : null } : null) }) === 'worker';
    await send(env, [ev]);
    const a = proj(gasOut, 'gas'), b = proj(net.reply, 'worker');
    W4_ALL.push(...net.reply);
    net.reply.forEach((p) => p.messages.forEach(checkRecordCard));
    textRec += gasOut.filter((p) => p.messages.some((mm) => mm.type === 'text' && /^(記録しました。|体脂肪率 )/.test(mm.text))).length;
    if (a !== b) { mism++; if (!firstBad) firstBad = `${ev.type} ${ev.message ? ev.message.text : ev.postback.data} worker=${isWorker}\n   GAS   : ${a.slice(0, 400)}\n   Worker: ${b.slice(0, 400)}`; }
  }
  ok(`W4-1 ★GAS の元のコードと Worker の返信が値で一致（送る文の数・文・postback・前回／${sc.length} 場面）`, mism === 0, firstBad);
  ok('W4-1b 記録の返事の場面が十分にある（突き合わせが空回りしない）', textRec >= 10, String(textRec));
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
  const subOf = (m) => m.contents.body.contents[0].contents[1].text;
  const sub = subOf(net.reply[0].messages[0]);
  ok('W4b-1 入力カードの前回は D1 のいちばん新しい日の値（日付は M/D）', sub === '前回 72.3kg（11/30）', sub);
  await send(env, [msg(T, '71.9')]);
  net.reply.length = 0;
  await send(env, [msg(T, '体重')]);
  ok('W4b-2 今日の値も前回に入る（lastW と同じく日付で除かない）', subOf(net.reply[0].messages[0]) === '前回 71.9kg（12/1）', subOf(net.reply[0].messages[0]));
}

// ============================================================ W4e 記録のカードの中身＝altText の値（2026-12-02 見た目の新しい版）
const cardOf = (m) => { const acts = [], texts = [], nodes = []; (function w(x) { if (!x || typeof x !== 'object') return; nodes.push(x); if (x.action) acts.push(x.action); if (x.type === 'text') texts.push(x.text);
  for (const k of ['contents', 'body', 'header']) { const v = x[k]; if (Array.isArray(v)) v.forEach(w); else if (v && typeof v === 'object') w(v); } })(m.contents); return { acts, texts, nodes }; };
const KARTE_URI = 'https://liff.line.me/2010827953-QgBQFzh9?tab=body';
const addW = (env, d, kg, lean) => env._db.prepare(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, weight_kg, lean_kg, created_at, updated_at, rev) VALUES ('C1', ?, 'self', 'd1', ?, ?, 1, 1, 1)`).run(d, kg, lean == null ? null : lean);
{
  //   前回の記録が無い：入力カードは「前回の記録がありません」・65.0 を紺で塗る／記録のカードに前回の行が無い・平均は「あと3回で表示」
  let env = fresh();
  clock.t = jstMs('2026-12-03', 9);
  await send(env, [msg(T, '体重')]);
  let m = net.reply[0].messages[0], c = cardOf(m);
  const navyCells = c.nodes.filter((x) => x.backgroundColor === '#243b66' && x.action && x.action.type === 'postback');
  ok('W4e-1 前回なしの入力カード：前回の記録がありません・65.0 だけ紺・数値は12個', c.texts[1] === '前回の記録がありません' && navyCells.length === 1 && navyCells[0].action.data === 'ma=w&v=65'
    && c.acts.filter((a) => /^ma=w&v=/.test(a.data)).length === 12, JSON.stringify(c.texts.slice(0, 3)));
  net.reply.length = 0;
  await send(env, [tap(T, 'ma=w&v=70.1')]);
  W4_ALL.push(...net.reply);
  m = net.reply[0].messages[0]; c = cardOf(m);
  ok('W4e-2 前回なしの記録のカード：送るのは2通（記録・確認）・altText は今の文・前回の行なし', net.reply[0].messages.length === 2 && m.type === 'flex'
    && m.altText === '記録しました。70.1kg（2026-12-03）\nあと3回記録すると、平均の線が出ます。'
    && c.texts.join('|') === '記録しました（12/3）|70.1|kg|直近7回の平均|あと3回で表示' && c.acts.length === 0, c.texts.join('|'));
  //   前回あり・平均あり・本日2回目
  env = fresh();
  ['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'].forEach((d, i) => addW(env, d, 70 + i * 0.1, 55));
  clock.t = jstMs('2026-12-02', 9);
  net.reply.length = 0;
  await send(env, [msg(T, '69.8')]);
  W4_ALL.push(...net.reply);
  m = net.reply[0].messages[0]; c = cardOf(m);
  const alt = m.altText.split('\n');
  ok('W4e-3 前回・平均ありの記録のカード：1通・altText と同じ値（前回 11/29 から ▼ 0.6kg・平均 70.2kg）', net.reply[0].messages.length === 1
    && alt[0] === '記録しました。69.8kg（2026-12-02）' && alt[1] === '前回（2026-11-29）から −0.6kg' && alt[2] === '直近7回の平均 70.2kg'
    && c.texts.slice(0, 7).join('|') === '記録しました（12/2）|69.8|kg|前回 11/29 から|▼ 0.6kg|直近7回の平均|70.2kg' && /水分で1〜2kg/.test(c.texts[7] || ''), c.texts.join('|'));
  net.reply.length = 0;
  await send(env, [msg(T, '69.9')]);
  W4_ALL.push(...net.reply);
  c = cardOf(net.reply[0].messages[0]);
  ok('W4e-4 本日2回目の注記・前回比は前の日と（▼ 0.5kg）', /本日2回目/.test(net.reply[0].messages[0].altText) && c.texts.includes('※本日2回目です。最新の値で見ます') && c.texts.includes('▼ 0.5kg'), c.texts.join('|'));
  //   体脂肪率：最後のカード（体脂肪量・除脂肪量（前回）・カルテへのボタン）
  net.reply.length = 0;
  await send(env, [tap(T, 'ma=askfat')]);
  W4_ALL.push(...net.reply);
  const fc = cardOf(net.reply[0].messages[0]);
  ok('W4e-5 体脂肪率の入力カード：前回が無ければ「前回の記録がありません」・22.0 を紺', fc.texts[1] === '前回の記録がありません' && fc.nodes.some((x) => x.backgroundColor === '#243b66' && x.action && x.action.data === 'ma=f&v=22'));
  net.reply.length = 0;
  await send(env, [tap(T, 'ma=f&v=20.0')]);
  W4_ALL.push(...net.reply);
  m = net.reply[0].messages[0]; c = cardOf(m);
  const fa = m.altText.split('\n');
  const val = (label) => c.texts[c.texts.indexOf(label) + 1];
  ok('W4e-6 体脂肪率の記録のカード：1通・altText は今の文・体脂肪量と除脂肪量（前回）が altText と同じ値', net.reply[0].messages.length === 1 && m.type === 'flex'
    && fa[0] === '体脂肪率 20.0% を記録しました' && fa[1] === '体脂肪量 ' + val('体脂肪量') && fa[2] === '除脂肪量 ' + val('除脂肪量') && /（前回 55\.0kg）$/.test(fa[2])
    && c.texts.slice(0, 3).join('|') === '体脂肪率を記録しました|20.0|%', m.altText + ' / ' + c.texts.join('|'));
  ok('W4e-7 最後のカードに「カルテで推移を見る」（uri＝会員カルテの体組成）だけ', c.acts.length === 1 && c.acts[0].type === 'uri' && c.acts[0].uri === KARTE_URI && c.texts.includes('カルテで推移を見る'));
  //   今日はここまで・先に体重を・失敗の文は今までどおり文
  net.reply.length = 0;
  await send(env, [tap(T, 'ma=done')]);
  ok('W4e-8 今日はここまでは文のまま', net.reply[0].messages.length === 1 && net.reply[0].messages[0].type === 'text');
}

// ============================================================ W4f Flex の形（LINE の上限に当たると返信ごと 400＝会員に届かない）
{
  const PX = /^\d+(\.\d+)?px$/, SP = ['none', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl'], COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
  const TSIZE = ['xxs', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl', '3xl', '4xl', '5xl'], BW = ['none', 'light', 'normal', 'medium', 'semi-bold', 'bold'];
  const KEYS = {
    bubble: ['type', 'size', 'body', 'header', 'hero', 'footer', 'styles', 'action', 'direction'],
    box: ['type', 'layout', 'contents', 'flex', 'spacing', 'margin', 'paddingAll', 'paddingTop', 'paddingBottom', 'paddingStart', 'paddingEnd', 'backgroundColor',
      'borderColor', 'borderWidth', 'cornerRadius', 'width', 'height', 'maxWidth', 'maxHeight', 'justifyContent', 'alignItems', 'action'],
    text: ['type', 'text', 'size', 'weight', 'color', 'align', 'gravity', 'wrap', 'margin', 'flex', 'action', 'maxLines'],
    separator: ['type', 'margin', 'color'],
  };
  const bad = [];
  const chk = (x, path, parentLayout) => {
    const k = KEYS[x.type]; if (!k) { bad.push(path + ' 種類 ' + x.type); return; }
    for (const key of Object.keys(x)) if (!k.includes(key)) bad.push(path + ' 知らない項目 ' + key);
    for (const key of ['color', 'backgroundColor', 'borderColor']) if (key in x && !COLOR.test(x[key])) bad.push(path + ' 色 ' + x[key]);
    for (const key of ['margin', 'spacing', 'paddingAll', 'paddingTop', 'paddingBottom', 'paddingStart', 'paddingEnd']) if (key in x && !(SP.includes(x[key]) || PX.test(x[key]))) bad.push(path + ' ' + key + ' ' + x[key]);
    if ('cornerRadius' in x && !(SP.includes(x.cornerRadius) || PX.test(x.cornerRadius))) bad.push(path + ' cornerRadius');
    if ('borderWidth' in x && !(BW.includes(x.borderWidth) || PX.test(x.borderWidth))) bad.push(path + ' borderWidth');
    if ('height' in x && !PX.test(x.height)) bad.push(path + ' height');
    if (x.type === 'text') {
      if (typeof x.text !== 'string' || x.text === '' || /undefined|null|NaN/.test(x.text)) bad.push(path + ' 文 ' + JSON.stringify(x.text));
      if ('size' in x && !TSIZE.includes(x.size)) bad.push(path + ' size');
    }
    if (parentLayout === 'baseline' && !['text'].includes(x.type)) bad.push(path + ' baseline の子');
    if (x.action) {
      const a = x.action;
      if (a.type === 'postback') { if (!(a.data && a.data.length <= 300) || (a.label && a.label.length > 20) || (a.displayText && a.displayText.length > 300)) bad.push(path + ' postback'); }
      else if (a.type === 'uri') { if (!/^https:\/\//.test(a.uri) || a.uri.length > 1000 || !a.label || a.label.length > 20) bad.push(path + ' uri'); }
      else bad.push(path + ' action ' + a.type);
    }
    if (x.type === 'box') {
      if (!['horizontal', 'vertical', 'baseline'].includes(x.layout)) bad.push(path + ' layout');
      if (!Array.isArray(x.contents) || !x.contents.length) bad.push(path + ' 空の箱');
      (x.contents || []).forEach((y, i) => chk(y, path + '.' + i, x.layout));
    }
  };
  let flex = 0, maxBytes = 0, maxAlt = 0;
  for (const p of W4_ALL) {
    if (!(p.messages.length >= 1 && p.messages.length <= 5)) bad.push('通数 ' + p.messages.length);
    for (const m of p.messages) {
      if (m.type === 'text') { if (!m.text || m.text.length > 5000) bad.push('文'); continue; }
      flex++;
      if (m.type !== 'flex' || typeof m.altText !== 'string' || !m.altText.length || m.altText.length > 400) bad.push('altText ' + (m.altText || '').length);
      maxAlt = Math.max(maxAlt, (m.altText || '').length);
      const b = m.contents;
      if (!b || b.type !== 'bubble' || !['nano', 'micro', 'deca', 'hecto', 'kilo', 'mega', 'giga'].includes(b.size)) bad.push('bubble');
      for (const key of Object.keys(b)) if (!KEYS.bubble.includes(key)) bad.push('bubble 知らない項目 ' + key);
      const bytes = Buffer.byteLength(JSON.stringify(b)); maxBytes = Math.max(maxBytes, bytes);
      if (bytes > 10000) bad.push('bubble ' + bytes + 'B');
      chk(b.body, m.altText.slice(0, 8), null);
    }
  }
  ok(`W4f ★Worker が返す Flex は全部 LINE の形と上限の内（${flex} 枚・最大 ${maxBytes}B・altText 最大 ${maxAlt}字）`, bad.length === 0 && flex >= 30, bad.slice(0, 5).join(' / ') + ` flex=${flex}`);
}

// ============================================================ W4h 記録のカードの値＝altText（全場面）と 0.0 の境界（関門② Codex 指摘）
{
  let env = fresh(); addW(env, '2026-11-30', 70.04);
  clock.t = jstMs('2026-12-01', 9); net.reply.length = 0;
  await send(env, [msg(T, '70.0')]);
  W4_ALL.push(...net.reply);
  const m = net.reply[0].messages[0];
  ok('W4h-1 前回 70.04→70.0：文は −0.0kg・カードは ±0.0kg（同じ 0.0・色は中立）', /から −0\.0kg/.test(m.altText) && cardOf(m).texts.includes('±0.0kg'), m.altText);
  env = fresh(); addW(env, '2026-11-30', 69.96);
  net.reply.length = 0;
  await send(env, [msg(T, '70.0')]);
  W4_ALL.push(...net.reply);
  ok('W4h-2 前回 69.96→70.0：文は +0.0kg・カードは ±0.0kg', /から \+0\.0kg/.test(net.reply[0].messages[0].altText) && cardOf(net.reply[0].messages[0]).texts.includes('±0.0kg'));
  W4_ALL.forEach((p) => p.messages.forEach(checkRecordCard));
  const n = W4_ALL.reduce((a, p) => a + p.messages.filter((mm) => mm.type === 'flex' && !CARD_ALTS.includes(mm.altText)).length, 0);
  ok(`W4h-3 ★記録のカードの中の文字の列は、altText（従来の文）から作った期待と全部同じ（${n} 枚）`, RECORD_BAD.length === 0 && n >= 15, RECORD_BAD.slice(0, 3).join('\n   '));
}

// ============================================================ W4g 前回比の色（会員カルテと同じ：目標体重に近づいた＝緑・離れた＝落ち着いた色・判定できない＝中立）
{
  const deltaNode = () => cardOf(net.reply[net.reply.length - 1].messages[0]).nodes.find((x) => x.type === 'text' && /^[▲▼±]/.test(x.text));
  const run = async (env, day, kg) => { clock.t = jstMs(day, 9); net.reply.length = 0; await send(env, [msg(T, String(kg))]); return deltaNode(); };
  let env = fresh();
  env._db.prepare(`INSERT INTO karte_profile (customer_id, hearing_json, updated_by, updated_at) VALUES ('C1', '{"targetWeight":65}', 't', 1)`).run();
  addW(env, '2026-11-30', 72.0);
  let d = await run(env, '2026-12-01', '71.0');
  ok('W4g-1 目標 65・72.0→71.0 は近づいた＝緑', d && d.text === '▼ 1.0kg' && d.color === '#2f7d5b', JSON.stringify(d));
  d = await run(env, '2026-12-02', '71.5');
  ok('W4g-2 71.0→71.5 は離れた＝落ち着いた色（#8a6f5c）', d && d.text === '▲ 0.5kg' && d.color === '#8a6f5c', JSON.stringify(d));
  d = await run(env, '2026-12-03', '71.5');
  ok('W4g-3 差が 0.0 は中立（±0.0kg）', d && d.text === '±0.0kg' && d.color === '#1c2321', JSON.stringify(d));
  //   目標なし → 中立
  env = fresh(); addW(env, '2026-11-30', 72.0);
  d = await run(env, '2026-12-01', '71.0');
  ok('W4g-4 目標が無い＝中立の色', d && d.color === '#1c2321', JSON.stringify(d));
  //   目標線（ヒアリングが無いとき・確かめ済みの凍結の meal_goal の最後の行）
  env._db.prepare(`INSERT INTO body_goals (customer_id, kind, start_date, end_date, start_weight, target_weight, origin, origin_key, sheet_order, updated_at) VALUES ('C1', 'meal_goal', '2026-11-01', '2027-01-31', 75, 80, 'd1', NULL, NULL, 1)`).run();
  d = await run(env, '2026-12-02', '71.5');
  ok('W4g-5 目標線の目標体重 80 で判定（71.0→71.5 は近づいた＝緑）', d && d.color === '#2f7d5b', JSON.stringify(d));
  //   目標の読み取りが落ちても返事は届く（中立）
  env = fresh(); addW(env, '2026-11-30', 72.0);
  env._failRe = /karte_profile/;
  d = await run(env, '2026-12-01', '71.0');
  ok('W4g-6 目標が読めない → 返事は届く・中立・target_read_fail を記録', d && d.color === '#1c2321' && net.reply[0].messages[0].altText.startsWith('記録しました。71.0kg') && logs.some((l) => /target_read_fail/.test(l)), JSON.stringify(d));
  env._failRe = null;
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

// ============================================================ W5 転送（本文そのまま・応答の前・GAS の結果で応答）
{
  const cases = [
    ['200+success:true', () => ({ status: 200, body: '{"success":true}' }), 'fwd_ok', 1, 200],
    ['200+success:false', () => ({ status: 200, body: '{"success":false,"code":"UNAUTHORIZED"}' }), 'fwd_gas_false', 2, 500],
    ['502', () => ({ status: 502, body: 'bad' }), 'fwd_http', 2, 500],
    ['HTML', () => ({ status: 200, body: '<html>error</html>' }), 'fwd_http', 2, 500],
    ['打ち切り', () => ({ throwName: 'TimeoutError' }), 'fwd_timeout', 1, 500],
  ];
  for (const [name, fn, key, calls, status] of cases) {
    const env = fresh();
    net.gasFn = fn;
    const bodyStr = JSON.stringify({ destination: 'x', events: [msg(M, 'こんにちは')] });
    const r = await postWebhook(worker, env, bodyStr); await r.done;
    ok(`W5-1 ${name} → LINE へ ${status}・${key}・送信 ${calls} 回（同じバイト列）`, r.status === status && stat(env, key) === 1 && net.gas.length === calls
      && net.gasRaw.every((x) => x === bodyStr) && net.reply.length === 0 && net.push.length === 0, `status=${r.status} n=${stat(env, key)} calls=${net.gas.length}`);
    if (status === 500) ok(`W5-2 ${name}：500 を数える（fwd_500）`, stat(env, 'fwd_500') === 1);
  }
  let env = fresh();
  net.gasFn = () => ({ status: 502, body: 'x', delayMs: 12500 });
  await send(env, [msg(M, 'x')]);
  ok('W5-3 1回目に12秒以上かかった失敗は送り直さない', net.gas.length === 1);
  env = fresh();
  const t0 = clock.t;
  net.gasFn = () => ({ status: 502, body: 'x', delayMs: 11000 });
  await send(env, [msg(M, 'x')]);
  ok('W5-4 送り直しを含めて26秒以内（11＋2＋11）', net.gas.length === 2 && clock.t - t0 <= 26000, `elapsed=${clock.t - t0}`);
  env = fresh({ vars: { GAS_WEBHOOK_URL: 'https://example.com/exec?type=webhook&whToken=x' } });
  const r5 = await send(env, [msg(M, 'x')]);
  ok('W5-5 URL が無い・形が違う → 500（LINE の再送に任せる）・fwd_unconfigured・どこにも送らない', r5.status === 500 && stat(env, 'fwd_unconfigured') === 1 && net.gas.length === 0 && net.other.length === 0);
  //   ★GAS が落ちていた要求を LINE が再送したら、もう一度そのまま届く（受付で弾かない）
  env = fresh();
  const bodyStr = JSON.stringify({ destination: 'x', events: [msg(M, '予約の相談です'), follow('U_NEW_0011')] });
  net.gasFn = () => ({ status: 502, body: 'x' });
  const ra = await postWebhook(worker, env, bodyStr); await ra.done;
  net.gasFn = () => ({ status: 200, body: '{"success":true}' });
  const rb = await postWebhook(worker, env, bodyStr); await rb.done;
  ok('W5-6 ★GAS が落ちていた → 500 → LINE の再送 → 同じ本文が GAS に届いて 200（オーナー以外は落ちない）', ra.status === 500 && rb.status === 200 && net.gasRaw.length === 3 && net.gasRaw.every((x) => x === bodyStr));
  //   転送の往復の時間を残す（Worker を通る分の遅れの見積もり）
  env = fresh();
  net.gasFn = () => ({ status: 200, body: '{"success":true}', delayMs: 3200 });
  await send(env, [msg(M, 'x')]);
  const pf = q1(env, `SELECT total_ms, marks FROM line_perf_log WHERE tag = '転送'`);
  ok('W5-7 転送の往復の時間を perf に残す（転送 のタグ・中身は印だけ）', pf && pf.total_ms === 3200 && /^転送  転送:3200/.test(pf.marks), pf && pf.marks);
}

// ============================================================ W6 計測（オーナーの体重）
{
  const env = fresh();
  clock.t = jstMs('2026-12-04', 9);
  await send(env, [tap(T, 'ma=w&v=70.3', { ts: clock.t - 150 })]);
  const p = q1(env, `SELECT * FROM line_perf_log WHERE tag = 'タップ'`);
  ok('W6-1 起動まで・保存・返信・合計の印が入る', p && p.start_ms === 150 && /起動まで:150/.test(p.marks) && /保存:/.test(p.marks) && /返信:/.test(p.marks) && /\[コード内 合計:\d+\]/.test(p.marks), p && p.marks);
  ok('W6-2 オーナーの体重の処理は GAS へ転送しない', qn(env, `SELECT COUNT(*) FROM line_perf_log WHERE tag = '転送'`) === 0 && net.gas.length === 0);
}

// ============================================================ W7 機密の目印
{
  const MARK_UID = 'U_SECRETMARK_LINEID_77';
  const MARK_TEXT = '秘密の会話MARKTEXT';
  const env = fresh({ vars: { LINE_BODY_WORKER_ONLY: ownerHash('CMARK99') } });
  env._db.exec(`INSERT INTO customers (customer_id, name, line_user_id, created_at, updated_at) VALUES ('CMARK99', '目印', '${MARK_UID}', 1, 1)`);
  env._db.exec(`INSERT INTO line_body_testers (customer_id, updated_at) VALUES ('CMARK99', 1)`);
  logs.length = 0;
  const outs = [];
  const r1 = await send(env, [msg(MARK_UID, '73.7')]);
  outs.push(await r1.res.text());
  await send(env, [tap(MARK_UID, 'ma=manual&kind=w')]);
  const r2 = await send(env, [msg(MARK_UID, MARK_TEXT), msg('U_OTHER_MARK_88', MARK_TEXT)]);
  outs.push(await r2.res.text());
  net.gasFn = () => ({ status: 502, body: 'x' });
  await send(env, [msg(MARK_UID, MARK_TEXT)]);
  await send(env, [msg(MARK_UID, MARK_TEXT)], { secret: 'wrong' });
  clock.t += 3 * 60000;
  await runLineCron(env, clock.t);
  const st = await worker.fetch(new Request('https://w.example/quota/status?linewh=1', { headers: { 'X-Ingest-Secret': 'TEST-INGEST' } }), env, { waitUntil() {} });
  outs.push(await st.text());
  const dump = [];
  for (const t of ['line_wh_seen', 'line_wh_alert', 'line_wh_stat', 'line_perf_log']) dump.push(JSON.stringify(qa(env, `SELECT * FROM ${t}`)));
  const hay = [...outs, ...logs, ...dump, ...net.push.map((p) => JSON.stringify(p.messages))].join('\n');
  const marks = { LINEID: MARK_UID, TEXT: MARK_TEXT, WEIGHT: '73.7', CID: 'CMARK99', ONLY: ownerHash('CMARK99'), WHTOKEN: 'WHTOKEN-MARK', SECRET: 'test-channel-secret', TOKEN: 'test-access-token' };
  const found = Object.entries(marks).filter(([, v]) => hay.includes(v)).map(([k]) => k);
  ok('W7-1 ★応答・console・新しい表・警報・状態の口に、LINE ID・本文・体重・customer_id・ONLY・whToken・鍵が出ない', found.length === 0, found.join(','));
  ok('W7-2 console は固定の語だけ', logs.every((l) => /^line_wh [a-z_0-9]+$/.test(l) || l.startsWith('❌')), logs.filter((l) => !/^line_wh /.test(l)).slice(0, 3).join(' | '));
  const stj = JSON.parse(outs[2]);
  ok('W7-3 状態の口：鍵は真偽値だけ・tester_n・版の印・転送の往復の中央値', stj.keys && stj.keys.secret === true && stj.keys.only === true && stj.owner_resolved === true
    && stj.tester_n === 2 && /設計72/.test(stj.build) && stj.fwd_perf && typeof stj.fwd_perf.n === 'number');
}

// ============================================================ W8 スイッチ
{
  for (const v of [undefined, 'On', '1', 'true', ' on']) {
    const env = fresh({ vars: { LINE_BODY_WORKER: v } });
    await send(env, [msg(T, '70.0'), tap(T, 'ma=w&v=70')]);
    ok(`W8-1 LINE_BODY_WORKER=${JSON.stringify(v)} → 全部転送・Worker は処理しない`, net.reply.length === 0 && net.push.length === 0 && net.gas.length === 1 && net.gas[0].events.length === 2
      && qn(env, 'SELECT COUNT(*) FROM body_measurements') === 0);
  }
}

// ============================================================ W9 警報（★宛先はオーナー1人だけ）
{
  const today = () => new Date(clock.t + 9 * 3600000).toISOString().slice(0, 10);
  const fail1 = (env, k = 'write_fail') => env._db.prepare(`INSERT INTO line_wh_stat (day, key, n) VALUES (?, ?, 1) ON CONFLICT(day, key) DO UPDATE SET n = n + 1`).run(today(), k);
  const alerts = () => net.push.filter((p) => /失敗があります/.test(p.messages[0].text));
  let env = fresh();
  //   オーナーのトレーナー行が複数あっても宛先は ONLY の1人だけ
  env._db.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ('OWN2', '見本店主二', 'U_OWNER_0002', 'owner', 1)`);
  clock.t = jstMs('2026-12-05', 1);
  fail1(env);
  await Promise.all([runLineCron(env, clock.t), runLineCron(env, clock.t)]);
  ok('W9-1 ★失敗 → 警報は1通・宛先は ONLY の会員の LINE だけ（同時の見回り2本でも1通）', alerts().length === 1 && alerts()[0].to === T);
  ok('W9-1b ★push の宛先は全部オーナー（開通の知らせも含む）', net.push.length >= 1 && net.push.every((p) => p.to === T));
  ok('W9-2 文は固定の形', /^【予約システム】LINE の受け口で失敗があります（転送 \d+件・返信 \d+件・記録 \d+件）。CEO に伝えてください。$/.test(alerts()[0].messages[0].text));
  clock.t += 5 * 3600000; await runLineCron(env, clock.t);
  ok('W9-3 6時間以内は送らない', alerts().length === 1);
  for (let i = 0; i < 6; i++) { clock.t += 6 * 3600000 + 60000; if (today() !== '2026-12-05') break; await runLineCron(env, clock.t); }
  ok('W9-4 1日4通まで', alerts().length <= 4);
  clock.t = jstMs('2026-12-06', 1); fail1(env); await runLineCron(env, clock.t);
  ok('W9-5 日をまたぐと数え直す', alerts().length >= 2);
  for (const [name, vars] of [['ONLY 未設定', { LINE_BODY_WORKER_ONLY: '' }], ['ONLY がどの会員にも当たらない', { LINE_BODY_WORKER_ONLY: ownerHash('CX') }]]) {
    env = fresh({ vars }); clock.t = jstMs('2026-12-07', 1); net.push.length = 0;
    fail1(env); await runLineCron(env, clock.t);
    ok(`W9-6 ${name} → 誰にも送らない（トレーナーのオーナー行にも）・alert_fail`, net.push.length === 0 && stat(env, 'alert_fail') >= 1);
  }
  env = fresh(); clock.t = jstMs('2026-12-08', 1);
  fail1(env); net.push.length = 0; net.pushStatus = () => 500;
  await runLineCron(env, clock.t);
  ok('W9-8 push の失敗 → alert_fail・last_sent_at は進まない', stat(env, 'alert_fail') >= 1 && q1(env, `SELECT last_sent_at FROM line_wh_alert WHERE kind = 'worker'`).last_sent_at === null);
  net.pushStatus = () => 200; net.push.length = 0; clock.t += 5 * 60000;
  await runLineCron(env, clock.t);
  ok('W9-9 次の見回りで同じ種類を送り直す', alerts().length === 1);
  env = fresh(); clock.t = jstMs('2026-12-09', 1); net.push.length = 0;
  net.pushStatus = (p) => (/準備ができました/.test(p.messages[0].text) && net.push.length === 1 ? 500 : 200);
  await runLineCron(env, clock.t);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  ok('W9-10 開通の知らせ①は 初回失敗→次回成功→以後0通', net.push.filter((p) => /準備ができました/.test(p.messages[0].text)).length === 2);
  net.pushStatus = () => 200;
  await send(env, [msg(M, 'こんにちは')]);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  clock.t += 5 * 60000; await runLineCron(env, clock.t);
  const h2 = net.push.filter((p) => /動き始めました/.test(p.messages[0].text));
  ok('W9-11 開通の知らせ②は受信の後に1通だけ', h2.length === 1 && /受信 1・転送成功 1・失敗 0/.test(h2[0].messages[0].text), h2[0] && h2[0].messages[0].text);
  env = fresh({ vars: { LINE_CHANNEL_ACCESS_TOKEN: '' } }); net.push.length = 0;
  fail1(env); await runLineCron(env, clock.t);
  ok('W9-12 トークンなし → push しない・alert_fail', net.push.length === 0 && stat(env, 'alert_fail') >= 1);
  env = fresh(); clock.t = jstMs('2026-12-11', 1); net.push.length = 0;
  fail1(env, 'fwd_http'); await runLineCron(env, clock.t);
  ok('W9-13 転送の失敗 → 転送の警報', alerts().length === 1);
  ok('W9-14 見回りの心拍（cron_last_at）', stat(env, 'cron_last_at') === clock.t);
  env = fresh();
  env._db.prepare(`INSERT INTO line_wh_seen (event_id, nonce, route, state, at) VALUES ('OLD', 'n-old', 'worker', 'done', ?)`).run(clock.t - 4 * 86400000);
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
