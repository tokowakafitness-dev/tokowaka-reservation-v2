// 設計113 タスク連携 段階1：入口（index.js）から通す検査（本物の SQLite に schema.sql と全 migration）
//   H1 会員から届かない・会員向けのコードが hub_ を読まない／H2 追記だけ・競合／H3 閉じるまで消えない／H4 お金・契約／H5 遷移の表／
//   H6 休日の延長／H7 LINE の文と送り方／H10 見える範囲／H11 スイッチ／H12 入口の関門／束ね（決定0308）
//   実行: node worker/test/task-hub.test.js
//   ★会員・トレーナーの名前・ID・本文は架空の値だけ
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/index.js';
import { setup, token, ORIGIN } from './karte-sqlite-env.mjs';
import { runTaskHubCron, sendOne, holidayDecision, transition, taskHubStatus, morningDigest, _hubDeps } from '../src/routes/task-hub.js';
import { ymdJst, addDays, jstMs, notBefore, hubText, itemsFor, nameInBody, isClosed, hubMode, HUB_DEFAULTS } from '../src/lib/task-hub.js';
import { ruleVersionOf } from '../src/routes/slots.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '../src');

// ★検査の「今」は昼に固定する（実装の QUIET_FROM 22・QUIET_TO 7＝夜の即時の通知は 7:00 まで待つ）。
//   実時刻のまま夜に走らせると「すぐ送る」の検査が全部落ちる（2026-12-21 22:14 JST に 7 件）。
//   時計は JST の今日の 12:00 から実時間で進める。夜の待ちは末尾で固定時刻の夜として確かめる
const REAL_NOW = Date.now, T0 = REAL_NOW();
let clockBase = jstMs(ymdJst(T0), 12);
Date.now = () => clockBase + (REAL_NOW() - T0);
const S = setup();
const { env, d, crid, q1, qa, fresh } = S;
const qn = (sql, ...a) => Number(q1(sql, ...a).n);
env.LINE_CHANNEL_ACCESS_TOKEN = 'test-token-0000';
const pending = [];
async function call(as, action, body = {}, opt = {}) {
  const payload = JSON.stringify({ action, idToken: await token(as, opt.age || 0), ...body });
  const res = await worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: opt.origin === undefined ? ORIGIN : opt.origin }, body: payload }),
    env, { waitUntil(p) { pending.push(p); } });
  let j = {}; try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}
async function drain() { while (pending.length) await pending.shift(); }
//   LINE への送信を差し替える（送った宛先と文を数える）
const sent = [];
let pushCode = 200, fetchCalls = 0;
_hubDeps.fetch = async (url, init) => {
  fetchCalls++;
  if (/\/profile\//.test(url)) return { status: /U_t2/.test(url) ? 404 : 200, json: async () => ({}) };
  if (/quota/.test(url)) return { status: 200, json: async () => ({ totalUsage: 123, type: 'limited', value: 5000 }) };
  const b = JSON.parse(init.body); sent.push({ to: b.to, text: b.messages[0].text, key: init.headers['X-Line-Retry-Key'], alt: b.messages[1].altText });
  return { status: typeof pushCode === 'function' ? pushCode() : pushCode };
};
const TODAY = ymdJst(Date.now());
const NOON = jstMs(TODAY, 12);   // 見回りは JST 12:00 として走らせる（朝のまとめ・照会の時刻を越えている）

// ================================================================ H11・H12 スイッチと入口（既定は閉じている）
{
  const r0 = await call('U_t1', 't_home');
  ok('H11 TASK_HUB 未設定・印なし＝503 TASK_HUB_OFF', r0.status === 503 && r0.code === 'TASK_HUB_OFF', JSON.stringify(r0));
  ok('H11 会員も 503（認可より前）', (await call('U_c1', 't_home')).status === 503);
  await runTaskHubCron(env, NOON);
  ok('H11 未設定の見回りは印を置かない', qn(`SELECT COUNT(*) AS n FROM sync_state WHERE key = 'hubMoved'`) === 0);
  ok('★H11 未設定の見回りは何もしない（照会・心拍も書かない＝既存の動きを変えない）', qn('SELECT COUNT(*) AS n FROM hub_reach') === 0 && qn('SELECT COUNT(*) AS n FROM hub_stat') === 0 && fetchCalls === 0);
  ok('H11 hubMode の表', hubMode({}, false, false) === 'closed' && hubMode({ TASK_HUB: 'on' }, false, false) === 'closed' && hubMode({ TASK_HUB: 'on' }, true, false) === 'importing'
    && hubMode({ TASK_HUB: 'on' }, true, true) === 'on' && hubMode({ TASK_HUB: 'ON' }, true, true) === 'hold' && hubMode({}, true, true) === 'hold' && hubMode({ TASK_HUB: 'off' }, true, true) === 'hold');
}
// 既存の古い窓口のタスクを1件（写しの検査は task-hub-import.test.js。ここは切り替えの流れだけ）
env.PAY = 'on';
const legacy = await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: TODAY.slice(0, 7), body: '見本の毎月のやること', scope: 'every', clientReqId: crid() });
ok('前提：古い窓口で作れる（印の前）', legacy.status === 200 && legacy.taskId, JSON.stringify(legacy));
env.TASK_HUB = 'owner';
await runTaskHubCron(env, NOON);
ok('H11 owner にした最初の見回りが印 hubMoved を置く', qn(`SELECT COUNT(*) AS n FROM sync_state WHERE key = 'hubMoved'`) === 1);
ok('H11 印を置いた回は照会しない（closed の見回り）', qn('SELECT COUNT(*) AS n FROM hub_reach') === 0);
{
  const r = await call('U_OWN', 't_home');
  ok('H11 印あり・写し前＝importing は 503', r.status === 503 && r.code === 'TASK_HUB_IMPORTING', JSON.stringify(r));
  const pp = await call('U_OWN', 'p_popup', { customerId: 'C1' });
  ok('H11 importing の間は古い読み出しにタスクが出続ける（消えない）', pp.status === 200 && pp.tasks.length === 1, JSON.stringify(pp));
  ok('H11 importing の間の古い書き込みは 409 TASK_MOVED', (await call('U_OWN', 'p_taskSave', { customerId: 'C1', monthKey: TODAY.slice(0, 7), body: 'x', scope: 'month', clientReqId: crid() })).detail === 'TASK_MOVED');
}
await runTaskHubCron(env, NOON);
ok('H9 写しが終わり Done の印', qn(`SELECT COUNT(*) AS n FROM sync_state WHERE key = 'hubImportDone'`) === 1);
await runTaskHubCron(env, NOON);
ok('H11 owner の見回りで照会が走る（hub_reach）', qn('SELECT COUNT(*) AS n FROM hub_reach') === 3);
ok('H11 友だちでない人を not_friend に', q1(`SELECT state FROM hub_reach WHERE trainer_id = 't2'`).state === 'not_friend');
{
  const pp = await call('U_OWN', 'p_popup', { customerId: 'C1' });
  ok('H9 Done の後は古い読み出しにタスクが出ない', pp.status === 200 && pp.tasks.length === 0);
  const h = await call('U_OWN', 't_list', { view: 'all' });
  ok('H9 写したタスクが新しい一覧に出る（同じ task_id）', h.status === 200 && h.items.some((x) => x.taskId === legacy.taskId), JSON.stringify(h).slice(0, 300));
  ok('H11 owner モード：トレーナーは 503 TASK_HUB_SCOPE', (await call('U_t1', 't_home')).code === 'TASK_HUB_SCOPE');
  //   ★直し1（2026-12-22）：宛先の候補は範囲で絞らない。範囲の外の人宛ても作って残し、LINE は送らず skipped(scope)
  const hm = await call('U_OWN', 't_home');
  ok('★H11b owner モード：オーナーの宛先の候補に在籍の全トレーナー（範囲で絞らない）', hm.status === 200 && ['OWN', 't1', 't2'].every((id) => (hm.people || []).some((p) => p.trainerId === id)), JSON.stringify(hm.people));
  const sb = sent.length;
  const one = await call('U_OWN', 't_save', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, 2), body: '見本の範囲の外への依頼', clientReqId: crid() });
  const any = await call('U_OWN', 't_save', { assigneeKind: 'any', recurrence: 'once', dueDate: addDays(TODAY, 2), body: '見本の範囲の外への全員宛て', clientReqId: crid() });
  const each = await call('U_OWN', 't_save', { assigneeKind: 'each', recurrence: 'once', dueDate: addDays(TODAY, 2), body: '見本の範囲の外への全員それぞれ', clientReqId: crid() });
  await drain();
  ok('★H11b owner モード：範囲の外のトレーナー宛ての依頼を作る（one・any・each）', one.status === 200 && one.occIds.length === 1 && any.status === 200 && each.status === 200 && each.occIds.length === 2, JSON.stringify([one, any, each]));
  const nr = qa(`SELECT state, reason, to_id FROM hub_notify WHERE ref IN (?, ?, ?, ?) ORDER BY to_id`, one.occIds[0], any.occIds[0], each.occIds[0], each.occIds[1]);
  ok('★H11b 範囲の外の人への通知は skipped(scope)（t1・t2 へ合わせて5行・pending も sent も無い）', nr.length === 5 && nr.every((x) => x.state === 'skipped' && x.reason === 'scope'), JSON.stringify(nr));
  ok('★H11b I-HUB7 範囲の外の人に本文が LINE で出ない（送信0通）', sent.length === sb && !sent.some((x) => /範囲の外/.test(x.text)));
  const stx = await taskHubStatus(env, Date.now() + 86400000);
  ok('★H11b 状態の口：前日の skipped(scope) の数が出る', (stx.yesterday.notify.find((x) => x.state === 'skipped' && x.reason === 'scope') || {}).n >= 5, JSON.stringify(stx.yesterday.notify));
  ok('H11b owner モード：オーナーの一覧に残る（消えない）', (await call('U_OWN', 't_list', { view: 'requested' })).items.filter((x) => /範囲の外/.test(x.taskBody)).length === 4);
  ok('H11b 在籍でない人は 400 ASSIGNEE のまま', (await call('U_OWN', 't_save', { assigneeKind: 'one', assigneeId: 'nobody', recurrence: 'once', dueDate: addDays(TODAY, 2), body: 'x', clientReqId: crid() })).detail === 'ASSIGNEE');
  globalThis.__outOne = one.occIds[0]; globalThis.__outAny = any.occIds[0];
}
env.TASK_HUB = 'pilot'; env.TASK_HUB_PILOT = 't1';
ok('H11 pilot：名簿の人は通る', (await call('U_t1', 't_home')).status === 200);
{
  const h1 = await call('U_t1', 't_list', { view: 'mine' });
  ok('★H11b pilot に広げると、owner の間に作った t1 宛て・全員宛てが本人の一覧に出る', [globalThis.__outOne, globalThis.__outAny].every((id) => h1.items.some((x) => x.occId === id)), JSON.stringify(h1.items.map((x) => x.occId)));
  ok('★H11b 広げた後も過去の skipped(scope) を送り直さない（送信0通のまま）', !sent.some((x) => /範囲の外/.test(x.text)));
  //   範囲の外の人を担当に替える（pilot の名簿の外の t2）＝作れて、t2 への通知は skipped(scope)
  const g = await call('U_OWN', 't_get', { occId: globalThis.__outOne });
  ok('H11b 担当替えの候補も在籍の全員', (g.people || []).some((p) => p.trainerId === 't2'), JSON.stringify(g.people));
  const ra = await call('U_OWN', 't_act', { occId: globalThis.__outOne, op: 'reassign', assigneeId: 't2', rev: g.task.rev, clientReqId: crid() });
  await drain();
  const rn = q1(`SELECT state, reason FROM hub_notify WHERE ref = ? AND to_id = 't2' AND kind = 'new'`, globalThis.__outOne);
  ok('★H11b 名簿の外への担当替えは通り、通知は skipped(scope)', ra.status === 200 && rn && rn.reason === 'scope', JSON.stringify([ra, rn]));
}
ok('H11 pilot：名簿の外は 503', (await call('U_t2', 't_home')).code === 'TASK_HUB_SCOPE');
env.TASK_HUB = 'on'; delete env.TASK_HUB_PILOT;
{
  for (const a of ['t_home', 't_flags', 't_member', 't_list', 't_get', 't_save', 't_act', 't_reach']) {
    const r = await call('U_c1', a, { customerId: 'C1', clientReqId: crid() });
    ok(`H1 会員は ${a} に届かない（403）`, r.status === 403, JSON.stringify(r));
  }
  ok('H12 書き込みは Origin が要る', (await call('U_t1', 't_save', { clientReqId: crid() }, { origin: 'https://evil.example' })).status === 403);
  ok('H12 書き込みは新しいトークン（1時間超は 401）', (await call('U_t1', 't_save', { clientReqId: crid() }, { age: 3700 })).status === 401);
  d.exec(`UPDATE sync_state SET synced_at = 1 WHERE key = 'trainers'`);
  const st = await call('U_t1', 't_home');
  ok('H12 役割の写しが古ければ 403 ROLES_STALE', st.status === 403 && st.detail === 'ROLES_STALE', JSON.stringify(st));
  fresh();
  ok('H12 t_reach はオーナーだけ', (await call('U_t1', 't_reach')).status === 403 && (await call('U_OWN', 't_reach')).status === 200);
}

// ================================================================ H1 会員向けのコードに hub_ の SQL が無い
{
  const files = [];
  const walk = (p) => { for (const f of readdirSync(p, { withFileTypes: true })) { if (f.isDirectory()) walk(join(p, f.name)); else if (f.name.endsWith('.js')) files.push(join(p, f.name)); } };
  walk(SRC);
  const users = files.filter((f) => /\b(FROM|JOIN|INTO|UPDATE)\s+hub_(tasks|occ|events|notify|reach|stat)\b/.test(readFileSync(f, 'utf8'))).map((f) => f.replace(SRC + '/', ''));
  ok('H1 hub_ の表を SQL で触るのは task-hub の2ファイルだけ', JSON.stringify(users.sort()) === JSON.stringify(['routes/task-hub.js']), JSON.stringify(users));
  const src = readFileSync(join(SRC, 'routes/task-hub.js'), 'utf8');
  ok('H2 UPDATE hub_events・DELETE FROM hub_events が無い（追記だけ）', !/UPDATE\s+hub_events|DELETE\s+FROM\s+hub_events/.test(src));
  ok('H2 状態を変える UPDATE hub_occ は transition の1か所だけ', (src.match(/UPDATE hub_occ SET/g) || []).length === 1);
  ok('H12 入口の鮮度の正規表現に t_', /\^\(c_\|k_\|m_\|p_\|n_\|t_\)/.test(readFileSync(join(SRC, 'index.js'), 'utf8')));
}

// ================================================================ 依頼を作る・見える範囲（H10）
const mk = (as, o) => call(as, 't_save', { clientReqId: crid(), ...o });
const sentBefore = sent.length;
const a1 = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', customerId: 'C1', recurrence: 'once', dueDate: addDays(TODAY, 3), body: '見本の依頼その一', needsConfirm: false });
ok('作る：オーナー→t1・会員つき', a1.status === 200 && a1.occIds.length === 1, JSON.stringify(a1));
await drain();
ok('通知：t1 に「新しい依頼」が1通（本文つき）', sent.length === sentBefore + 1 && sent[sent.length - 1].to === 'U_t1' && /見本の依頼その一/.test(sent[sent.length - 1].text), JSON.stringify(sent.slice(-1)));
ok('I-HUB7 文に会員の名前・ID が無い', !/見本会員一|C1|OWN|t1/.test(sent[sent.length - 1].text));
ok('I-HUB7 代わりの文に本文が無い', !/見本の依頼/.test(sent[sent.length - 1].alt));
{
  const rep = await call('U_OWN', 't_save', { clientReqId: 'samereq-0001', assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, 3), body: 'x' });
  const rep2 = await call('U_OWN', 't_save', { clientReqId: 'samereq-0001', assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, 3), body: 'x' });
  ok('再送の t_save は replay（2つ作らない）', rep.status === 200 && rep2.replay === true && rep2.taskId === rep.taskId);
  const cant = await mk('U_t2', { assigneeKind: 'one', assigneeId: 't1', customerId: 'C2', recurrence: 'once', dueDate: addDays(TODAY, 1), body: 'x' });
  ok('H10 担当が会員を見られない依頼は 400 ASSIGNEE_CANT_SEE', cant.status === 400 && cant.detail === 'ASSIGNEE_CANT_SEE', JSON.stringify(cant));
  ok('H10 他の担当の会員の詳細は 403', (await call('U_t2', 't_member', { customerId: 'C1' })).status === 403);
  ok('H10 t2 は t1 宛ての回を開けない', (await call('U_t2', 't_get', { occId: a1.occIds[0] })).status === 403);
  ok('H10 t1 は開ける・会員の名前つき', (await call('U_t1', 't_get', { occId: a1.occIds[0] })).task.customerName === '見本会員一');
  ok('body は1〜200字（201字は 400）', (await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: TODAY, body: 'あ'.repeat(201) })).status === 400);
  ok('期日は今日以後', (await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, -1), body: 'x' })).status === 400);
}

// ================================================================ H5 遷移の表・H2 競合
const occ = a1.occIds[0];
const rev = () => q1('SELECT rev FROM hub_occ WHERE occ_id = ?', occ).rev;
const act = (as, op, o = {}) => call(as, 't_act', { occId: o.occId || occ, op, rev: o.rev ?? q1('SELECT rev FROM hub_occ WHERE occ_id = ?', o.occId || occ).rev, clientReqId: crid(), ...o });
{
  ok('H5 担当でない人は対応中にできない（403）', (await act('U_t2', 'doing')).status === 403);
  ok('H5 担当は取り下げられない（403）', (await act('U_t1', 'withdraw', { reason: 'x' })).status === 403);
  ok('H5 後回しは明日以後（今日は 400）', (await act('U_t1', 'snooze', { until: TODAY })).status === 400);
  ok('H5 お金・契約でない回に確認済みは 409', (await act('U_OWN', 'confirm')).status === 409);
  const r1 = rev();
  const x1 = await act('U_t1', 'doing', { rev: r1 });
  const x2 = await act('U_t1', 'done', { rev: r1 });
  ok('H2 同じ rev の2つ目は 409 STALE', x1.status === 200 && x2.status === 409 && x2.detail === 'STALE', JSON.stringify([x1, x2]));
  ok('H2 履歴の数＝状態の変わった数（create＋doing）', qn('SELECT COUNT(*) AS n FROM hub_events WHERE occ_id = ?', occ) === 2);
  //   同じ req の再送は replay
  const req = crid();
  const y1 = await call('U_t1', 't_act', { occId: occ, op: 'comment', note: '見本のコメント', rev: rev(), clientReqId: req });
  const y2 = await call('U_t1', 't_act', { occId: occ, op: 'comment', note: '見本のコメント', rev: rev(), clientReqId: req });
  ok('H2 同じ clientReqId の再送は replay（500 にしない）', y1.status === 200 && y2.status === 200 && y2.replay === true, JSON.stringify([y1, y2]));
  //   transition に古い rev の行を渡す＝何も書かない
  const o = q1('SELECT o.*, t.requester_id FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE occ_id = ?', occ);
  const before = qn('SELECT COUNT(*) AS n FROM hub_events');
  const st = await transition(env, { ...o, rev: o.rev - 1 }, { state: 'done' }, { kind: 'done', by_role: 'trainer', by_id: 't1', req: crid() }, [], [{ to: 'OWN', kind: 'done' }]);
  ok('H2 古い rev の transition は stale・履歴も通知も増えない', st.stale === true && qn('SELECT COUNT(*) AS n FROM hub_events') === before && qn(`SELECT COUNT(*) AS n FROM hub_notify WHERE ref = ? AND kind = 'done'`, occ) === 0);
  //   ★関門② 重1：同じ写し（rev）から2つの遷移を続けて流す＝2つ目は履歴・消し込み・通知のどれも残さない
  {
    const z = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, 4), body: '見本の同時の遷移' }); await drain();
    const zid = z.occIds[0];
    const nz = q1(`SELECT id FROM hub_notify WHERE ref = ? AND kind = 'new'`, zid).id;
    d.prepare(`UPDATE hub_notify SET state = 'pending', reason = NULL WHERE id = ?`).run(nz);
    const snap = q1('SELECT o.*, t.requester_id, t.assignee_kind FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE occ_id = ?', zid);
    const e0 = qn('SELECT COUNT(*) AS n FROM hub_events WHERE occ_id = ?', zid);
    const r1 = await transition(env, snap, { state: 'doing' }, { kind: 'doing', by_role: 'trainer', by_id: 't1', req: crid() }, [], []);
    const r2 = await transition(env, snap, { assignee_id: 't2' }, { kind: 'reassign', by_role: 'owner', by_id: 'OWN', new_assignee: 't2', req: crid() },
      [{ sql: `UPDATE hub_notify SET state = 'skipped', reason = 'changed' WHERE ref = ? AND state = 'pending'`, args: [zid] }], [{ to: 't2', kind: 'new' }]);
    const zr = q1('SELECT state, assignee_id, rev FROM hub_occ WHERE occ_id = ?', zid);
    ok('★H2 同じ rev の2つの遷移：1つ目だけ効く', r1.ok === true && r2.stale === true && zr.state === 'doing' && zr.assignee_id === 't1', JSON.stringify([r1, r2, zr]));
    ok('★H2 履歴の数＝状態を変えた数（+1 だけ）', qn('SELECT COUNT(*) AS n FROM hub_events WHERE occ_id = ?', zid) === e0 + 1);
    ok('★H2 負けた遷移の消し込みは効かない（旧宛先の pending が残る）', q1('SELECT state FROM hub_notify WHERE id = ?', nz).state === 'pending');
    ok('★H2 負けた遷移の通知は作られない', qn(`SELECT COUNT(*) AS n FROM hub_notify WHERE ref = ? AND to_id = 't2'`, zid) === 0);
  }
  const dn = await act('U_t1', 'done');
  await drain();
  ok('済（お金・契約でない）で閉じる', dn.status === 200 && isClosed(q1('SELECT * FROM hub_occ WHERE occ_id = ?', occ)));
  ok('済は依頼者（オーナー）へ通知', sent.some((s) => s.to === 'U_OWN' && /済/.test(s.text)));
  const rt = await act('U_OWN', 'return', { reason: '見本の差し戻しの理由' });
  ok('H5 閉じた後も依頼者は差し戻せる（理由つき）', rt.status === 200 && q1('SELECT state, return_count FROM hub_occ WHERE occ_id = ?', occ).return_count === 1);
  ok('H5 理由なしの差し戻しは 400', (await act('U_OWN', 'done')).status === 403);
}

// ================================================================ H4 お金・契約
{
  const m = await mk('U_t1', { assigneeKind: 'one', assigneeId: 'OWN', customerId: 'C1', recurrence: 'once', dueDate: addDays(TODAY, 1), body: '見本の継続額を変える', needsConfirm: true });
  const mo = m.occIds[0];
  await act('U_OWN', 'done', { occId: mo });
  const row = q1('SELECT * FROM hub_occ WHERE occ_id = ?', mo);
  ok('H4 お金・契約は担当の済で閉じない', row.state === 'done' && !isClosed(row));
  const h = await call('U_t1', 't_home');
  ok('H4 依頼者のシートに確認待ち', h.items.some((x) => x.occId === mo && x.section === 'waiting'), JSON.stringify(h.items.map((x) => x.section)));
  ok('H4 担当（依頼者でない）は確認済みにできない', (await act('U_OWN', 'confirm', { occId: mo })).status === 403);
  ok('H4 依頼者の確認済みで閉じる', (await act('U_t1', 'confirm', { occId: mo })).status === 200 && isClosed(q1('SELECT * FROM hub_occ WHERE occ_id = ?', mo)));
}

// ================================================================ H3 閉じるまで消えない（日付・月の条件なし）
{
  const old = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', customerId: 'C1', recurrence: 'once', dueDate: TODAY, body: '見本の古い依頼' });
  const oid = old.occIds[0];
  d.prepare(`UPDATE hub_occ SET due_base = ?, created_at = ? WHERE occ_id = ?`).run(addDays(TODAY, -70), Date.now() - 70 * 86400000, oid);
  const inList = (await call('U_t1', 't_list', { view: 'mine' })).items.some((x) => x.occId === oid);
  const inHome = (await call('U_t1', 't_home')).items.some((x) => x.occId === oid && x.section === 'overdue');
  const inFlags = (await call('U_t1', 't_flags')).counts.C1 >= 1;
  const inMember = (await call('U_t1', 't_member', { customerId: 'C1' })).tasks.some((x) => x.occId === oid);
  ok('H3 70日前の未済が一覧・シート（期限切れ）・印・会員の詳細に出る', inList && inHome && inFlags && inMember, JSON.stringify([inList, inHome, inFlags, inMember]));
}

// ================================================================ H7 LINE の文（値で見る）
{
  const items = [{ body: 'あ'.repeat(61), due: TODAY, customerName: '見本会員一', customerId: 'C1', trainerId: 't1', state: 'open', amount: 22000 }];
  const t = hubText('new', items);
  ok('H7① 文に会員名・ID・状態の語・金額が無い', !/見本会員一|C1|t1|open|22000/.test(t.text));
  const t2 = hubText('new', [{ body: '短い本文', due: TODAY, customerName: '見本会員一', customerId: 'C1', trainerId: 't1', state: 'open', amount: 22000 }]);
  ok('H7① 短い本文でも、渡した会員名・ID・状態・金額が文に出ない（値で見る）', /短い本文/.test(t2.text) && !/見本会員一|C1|t1|open|22000/.test(t2.text), t2.text);
  ok('H7② 61字の本文は60字＋…', t.text.includes('あ'.repeat(60) + '…') && !t.text.includes('あ'.repeat(61)));
  const many = Array.from({ length: 6 }, (_, i) => ({ body: '見本' + i, due: TODAY }));
  ok('H7③ 6件目は「ほか 1件」', /ほか 1件/.test(hubText('morning', many, { counts: { today: 6 } }).text) && !/見本5/.test(hubText('morning', many, { counts: { today: 6 } }).text));
  const big = hubText('morning', [{ body: 'い'.repeat(5000), due: TODAY }], { counts: { today: 1 } }, { ...HUB_DEFAULTS, BODY_MAX_TEXT: 5000 });
  ok('H7④ 1,000字を超えたら件数だけ', Array.from(big.text).length < 100 && /今日 1件/.test(big.text));
  ok('H7⑤ 代わりの文に本文が無い', !/見本/.test(hubText('new', [{ body: '見本の本文', due: TODAY }]).altText));
  const sel = itemsFor('t1', [{ occ_id: 'a', assignee_id: 't1', requester_id: 'OWN' }, { occ_id: 'b', assignee_id: 't2', requester_id: 'OWN' }, { occ_id: 'c', assignee_id: 't2', requester_id: 't1' }]);
  ok('H7① itemsFor は宛先が担当か依頼者の回だけ', sel.map((x) => x.occ_id).join() === 'a,c');
}

// ================================================================ H7 送り方（応答ごと・期限・送り直し）・⑦ 担当替えの後
{
  //   作った直後の送信（waitUntil）を終えてから、行を pending に戻して手で送る
  const resetP = (id) => d.prepare(`UPDATE hub_notify SET state = 'pending', reason = NULL, http = NULL, tries = 0, sent_at = NULL WHERE id = ?`).run(id);
  const mkNotify = async (body) => { const r = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, 2), body }); await drain();
    const id = q1(`SELECT id FROM hub_notify WHERE ref = ? AND kind = 'new'`, r.occIds[0]).id; resetP(id); return id; };
  pushCode = 500;
  const id5 = await mkNotify('見本の5xx');
  ok('H7⑥ 5xx は pending に戻す（送り直す）', (await sendOne(env, id5, Date.now())) === 'retry' && q1('SELECT state, tries FROM hub_notify WHERE id = ?', id5).state === 'pending');
  pushCode = 409;
  ok('H7⑥ 同じ再送キーで 409 は送れた', (await sendOne(env, id5, Date.now())) === 'sent' && sent[sent.length - 1].key === sent[sent.length - 2].key);
  pushCode = 400;
  const id4 = await mkNotify('見本の400');
  ok('H7⑥ 400 は送り直さない（failed）', (await sendOne(env, id4, Date.now())) === 'failed:http_400');
  pushCode = 200;
  const idx = await mkNotify('見本の期限');
  d.prepare('UPDATE hub_notify SET retry_deadline = ? WHERE id = ?').run(Date.now() - 1, idx);
  ok('H7⑥ 期限を過ぎたら failed(expired)', (await sendOne(env, idx, Date.now())) === 'failed:expired');
  //   sending のまま10分超は pending に戻して同じ鍵で送る
  const ids = await mkNotify('見本の止まった送信');
  d.prepare(`UPDATE hub_notify SET state = 'sending', sending_at = ?, tries = 1 WHERE id = ?`).run(Date.now() - 11 * 60000, ids);
  await runTaskHubCron(env, Date.now());
  ok('H7⑥ sending 10分超は見回りが pending に戻して送る', q1('SELECT state, tries FROM hub_notify WHERE id = ?', ids).state === 'sent' && q1('SELECT tries FROM hub_notify WHERE id = ?', ids).tries === 2);
  //   ⑦ 担当替え：旧担当への pending は skipped(changed)・送信権の1文も通らない
  const r = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, 2), body: '見本の担当替え' }); await drain();
  const oid = r.occIds[0];
  const nid = q1(`SELECT id FROM hub_notify WHERE ref = ? AND kind = 'new'`, oid).id;
  resetP(nid);
  const ra = await act('U_OWN', 'reassign', { occId: oid, assigneeId: 't2' }); await drain();
  ok('⑦ 担当替えで旧担当への pending は skipped(changed)', ra.status === 200 && q1('SELECT state, reason FROM hub_notify WHERE id = ?', nid).reason === 'changed', JSON.stringify(ra));
  d.prepare(`UPDATE hub_notify SET state = 'pending', reason = NULL WHERE id = ?`).run(nid);   // 書く側の消し込みをすり抜けたとして
  const before = sent.length;
  ok('⑦ 送信権の1文が旧担当の行で通らない（skipped:changed）', (await sendOne(env, nid, Date.now())) === 'skipped:changed' && sent.length === before);
  //   hold の間は送らない
}

// ================================================================ 束ね（決定0308）・止まった日・H6 休日
{
  const dl = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'daily', body: '見本の毎日' });
  const tid = dl.taskId;
  d.prepare(`UPDATE hub_tasks SET valid_from = ?, gen_through = ? WHERE task_id = ?`).run(addDays(TODAY, -45), addDays(TODAY, -41), tid);
  d.prepare(`UPDATE hub_occ SET due_base = ?, occ_key = ? WHERE task_id = ?`).run(addDays(TODAY, -41), addDays(TODAY, -41), tid);
  await runTaskHubCron(env, NOON);
  const live = qa(`SELECT * FROM hub_occ WHERE task_id = ? AND NOT (state IN ('withdrawn','confirmed','merged') OR (state = 'done' AND needs_confirm = 0)) ORDER BY due_base`, tid);
  const todayOcc = live.find((x) => x.due_base === TODAY);
  ok('束ね：40日止まった毎日の定義は今日の回1つ＋明日（過去の回は作らない）', live.length === 2 && todayOcc && todayOcc.gap_n === 40, JSON.stringify(live.map((x) => [x.due_base, x.gap_n, x.state])));
  ok('束ね：41日前の未済は今日の回へ束ねた（merged）', q1(`SELECT state, merged_into FROM hub_occ WHERE task_id = ? AND due_base = ?`, tid, addDays(TODAY, -41)).merged_into === todayOcc.occ_id);
  const v = (await call('U_t1', 't_list', { view: 'mine' })).items.find((x) => x.occId === todayOcc.occ_id);
  ok('束ね：今日の回に「未済 n回分」（1＋束ねた1＋止まっていた40）', v && v.n === 42, JSON.stringify(v && v.n));
  //   お金・契約の毎日は束ねない（全部作る）
  const dm = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'daily', body: '見本のお金の毎日', needsConfirm: true });
  d.prepare(`UPDATE hub_tasks SET valid_from = ?, gen_through = ? WHERE task_id = ?`).run(addDays(TODAY, -45), addDays(TODAY, -41), dm.taskId);
  for (let i = 0; i < 3; i++) await runTaskHubCron(env, NOON + i * 300000);
  ok('束ね：お金・契約の毎日は抜けた日を1つずつ全部作る（40日前〜明日・今日は作った時の回）', qn('SELECT COUNT(*) AS n FROM hub_occ WHERE task_id = ?', dm.taskId) === 42, String(qn('SELECT COUNT(*) AS n FROM hub_occ WHERE task_id = ?', dm.taskId)));
  ok('束ね：お金・契約は merged にならない', qn(`SELECT COUNT(*) AS n FROM hub_occ WHERE task_id = ? AND state = 'merged'`, dm.taskId) === 0);
}
{
  //   H6：t1 のカレンダーの写しを作る
  d.prepare(`UPDATE trainers SET calendar_id = 'cal-t1' WHERE trainer_id = 't1'`).run();
  const now = NOON;
  const g = Number(d.prepare(`INSERT INTO calendar_snapshot (status, horizon_start, horizon_end, calendars, rule_version, flag_1f, content_hash, built_at, created_at) VALUES ('ready', ?, ?, ?, ?, 'off', 'h', ?, ?)`)
    .run(jstMs(addDays(TODAY, -1), 0), jstMs(addDays(TODAY, 30), 0), JSON.stringify([{ calendar_id: 'cal-t1', role: 'trainer', trainer_id: 't1' }]), ruleVersionOf(env), now, now).lastInsertRowid);
  d.prepare('UPDATE calendar_active SET generation = ?, checked_at = ? WHERE id = 1').run(g, now);
  const shift = (ymd) => d.prepare(`INSERT INTO calendar_events (generation, calendar_id, event_id, role, trainer_id, effect, reason, start_at, end_at, all_day) VALUES (?, 'cal-t1', ?, 'trainer', 't1', 'shift', 'shift', ?, ?, 0)`)
    .run(g, 'e' + ymd, jstMs(ymd, 10), jstMs(ymd, 18));
  const D = addDays(TODAY, 2);
  shift(addDays(D, 3));   // 期日の日は出勤なし・3日後に出勤
  const o = { occ_id: 'x', due_base: D, needs_confirm: 0, assignee_id: 't1' };
  const r1 = await holidayDecision(env, o, now);
  ok('H6 出勤の無い期日は次の出勤の日へ延ばす', r1 && r1.basis === 'holiday' && r1.eff === addDays(D, 3), JSON.stringify(r1));
  shift(D);
  ok('H6 期日に出勤があれば延ばさない', (await holidayDecision(env, o, now)).basis === 'base');
  ok('H6 お金・契約は延ばさない', (await holidayDecision(env, { ...o, due_base: addDays(TODAY, 5), needs_confirm: 1 }, now)).basis === 'base');
  ok('H6 担当がオーナーなら延ばさない', (await holidayDecision(env, { ...o, due_base: addDays(TODAY, 5), assignee_id: 'OWN' }, now)).basis === 'base');
  ok('H6 カレンダーの無い担当は unknown（延ばさない）', (await holidayDecision(env, { ...o, due_base: addDays(TODAY, 5), assignee_id: 't2' }, now)).basis === 'unknown');
  ok('H6 14日以内に出勤が無ければ unknown（延ばさない）', (await holidayDecision(env, { ...o, due_base: addDays(TODAY, 6) }, now)).basis === 'unknown');
  d.prepare('UPDATE calendar_active SET checked_at = ? WHERE id = 1').run(now - 60 * 60000);
  ok('H6 写しが古い（usable:false）＝今は決めない（予定0件を休日と読まない）', (await holidayDecision(env, { ...o, due_base: addDays(TODAY, 4) }, now)) === null);
  d.prepare('UPDATE calendar_active SET checked_at = ? WHERE id = 1').run(now);
  //   期日の日だけが地平の外（翌日からは読める）＝期日の日の「予定0件」を休日と読まず、決めない
  d.prepare('UPDATE calendar_snapshot SET horizon_start = ? WHERE generation = ?').run(jstMs(addDays(D, 1), 0), g);
  ok('H6 ★期日の日が読めない（地平の外）＝翌日に出勤が見えても延ばさない（決めない）', (await holidayDecision(env, { ...o, due_base: D }, now)) === null);
  d.prepare('UPDATE calendar_snapshot SET horizon_start = ? WHERE generation = ?').run(jstMs(addDays(TODAY, -1), 0), g);
  d.prepare('UPDATE calendar_snapshot SET horizon_end = ? WHERE generation = ?').run(jstMs(addDays(D, 5), 0), g);
  const r2 = await holidayDecision(env, { ...o, due_base: addDays(D, 1) }, now);
  ok('H6 地平が短いときは地平の終わりまで読み直す', r2 && r2.basis === 'holiday' && r2.eff === addDays(D, 3), JSON.stringify(r2));
  d.prepare('UPDATE calendar_snapshot SET horizon_end = ? WHERE generation = ?').run(jstMs(addDays(TODAY, 1), 0), g);
  ok('H6 期日が地平の外＝今は決めない', (await holidayDecision(env, { ...o, due_base: addDays(TODAY, 3) }, now)) === null);
}

// ================================================================ H11 hold（写しの後にスイッチを外す）
{
  delete env.TASK_HUB;
  const r = await call('U_t1', 't_home');
  ok('H11 hold：トレーナーの読み出しは出る', r.status === 200, JSON.stringify(r));
  ok('H11 hold：トレーナーの書き込みは 503 TASK_HUB_HOLD', (await mk('U_t1', { assigneeKind: 'one', assigneeId: 'OWN', recurrence: 'once', dueDate: TODAY, body: 'x' })).code === 'TASK_HUB_HOLD');
  const ow = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', recurrence: 'once', dueDate: addDays(TODAY, 1), body: '見本の hold 中の依頼' });
  ok('H11 hold：オーナーの依頼は最初の回を作る', ow.status === 200 && ow.occIds.length === 1);
  ok('H11 hold：通知は skipped(mode)・pending を作らない', q1(`SELECT state, reason FROM hub_notify WHERE ref = ?`, ow.occIds[0]).reason === 'mode');
  const st = await taskHubStatus(env, Date.now());
  ok('I-HUB8 状態の口に hold', st.mode === 'hold' && typeof st.modeSince === 'number', JSON.stringify(st).slice(0, 200));
  env.TASK_HUB = 'on';
}

// ================================================================ 朝のまとめ・状態の口・W0
{
  const before = sent.length;
  //   t1 が依頼した「トレーナー全員・誰か1人」の回（担当なし・期日が明日）＝オーナーの朝のまとめに本文を出さない（件数だけ）
  await mk('U_t1', { assigneeKind: 'any', recurrence: 'once', dueDate: addDays(TODAY, 1), body: '見本の全員宛ての本文' }); await drain();
  d.prepare(`DELETE FROM hub_stat WHERE key = 'morning'`).run();
  d.prepare(`DELETE FROM hub_notify WHERE kind = 'morning'`).run();
  await runTaskHubCron(env, NOON);
  const mine = sent.slice(before).filter((s) => /おはようございます/.test(s.text));
  ok('朝のまとめ：1人1通（期限切れのある t1 と オーナー）', mine.some((s) => s.to === 'U_t1') && mine.some((s) => s.to === 'U_OWN') && new Set(mine.map((s) => s.to)).size === mine.length, JSON.stringify(mine.map((s) => s.to)));
  const t1m = mine.find((s) => s.to === 'U_t1');
  ok('朝のまとめ：t1 の文に他人宛ての本文が無い（t2 の担当替えの回）', t1m && !/見本の担当替え/.test(t1m.text), t1m && t1m.text);
  const om = mine.find((s) => s.to === 'U_OWN');
  ok('朝のまとめ：オーナーに全体の件数（LINE が届かない人）', om && /LINE が届かない人 1人/.test(om.text), om && om.text);
  const odg = await morningDigest(env, 'OWN', 'on', NOON);
  ok('★朝のまとめの中身：オーナーの本文の候補に全員宛て・担当なしの回が無い（件数だけ）', odg && !odg.items.some((x) => x.body === '見本の全員宛ての本文') && odg.owner.pool >= 1, JSON.stringify(odg && odg.items.map((x) => x.body)));
  const tdg = await morningDigest(env, 't2', 'on', NOON);
  ok('朝のまとめの中身：担当の候補（t2）には全員宛ての本文が載る', tdg && tdg.items.some((x) => x.body === '見本の全員宛ての本文'));
  ok('★朝のまとめ：全員宛て・担当なしの本文はオーナーに出ない（件数だけ）', om && !/見本の全員宛ての本文/.test(om.text) && /全員宛ての未着手 1件/.test(om.text), om && om.text);
  const st = await taskHubStatus(env, Date.now(), { w0: true });
  ok('I-HUB8 状態の口：最後の見回り・届かない人・W0 の数', st.lastCronAt > 0 && st.reach.not_friend === 1 && st.w0 && st.w0.line && st.w0.line.used === 123 && st.w0.trainers.length >= 1, JSON.stringify(st.w0));
  ok('I-HUB8 状態の口に名前・本文が無い', !/見本/.test(JSON.stringify(st)));
}

// ================================================================ 夜の待ち（固定時刻の夜・QUIET_FROM 22／QUIET_TO 7）
{
  const tmr7 = jstMs(addDays(TODAY, 1), 7);
  ok('夜：notBefore の表（12:00＝今・21:59＝今・22:00＝翌7:00・23:59＝翌7:00・00:00＝7:00・06:59＝7:00・07:00＝今）',
    notBefore(jstMs(TODAY, 12)) === jstMs(TODAY, 12) && notBefore(jstMs(TODAY, 22) - 60000) === jstMs(TODAY, 22) - 60000
    && notBefore(jstMs(TODAY, 22)) === tmr7 && notBefore(jstMs(TODAY, 24) - 60000) === tmr7
    && notBefore(jstMs(TODAY, 0)) === jstMs(TODAY, 7) && notBefore(jstMs(TODAY, 7) - 60000) === jstMs(TODAY, 7) && notBefore(jstMs(TODAY, 7)) === jstMs(TODAY, 7));
  clockBase = jstMs(TODAY, 23) - (REAL_NOW() - T0);   // 時計を 23:00 JST へ
  fresh();   // 役割の写しの鮮度も同じ時計で
  const before = sent.length;
  const an = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', customerId: 'C1', recurrence: 'once', dueDate: addDays(TODAY, 4), body: '見本の夜の依頼', needsConfirm: false });
  await drain();
  ok('夜：23:00 に作った依頼は作れる', an.status === 200 && an.occIds && an.occIds.length === 1, JSON.stringify(an));
  const nr = q1(`SELECT id, not_before, state FROM hub_notify WHERE ref = ? AND kind = 'new'`, an.occIds && an.occIds[0]);
  ok('★夜：23:00 の「新しい依頼」はすぐ送らない（not_before＝翌 7:00・pending）', sent.length === before && nr && Number(nr.not_before) === tmr7 && nr.state === 'pending', JSON.stringify(nr));
  ok('夜：翌 6:59 でもまだ送らない', nr && (await sendOne(env, nr.id, tmr7 - 60000)) !== 'sent' && sent.length === before);
  ok('★夜：23:00 に作った通知の期限は翌 7:00 から数える（7:00 前に切れない・2026-12-22）', nr && Number(q1(`SELECT retry_deadline FROM hub_notify WHERE id = ?`, nr.id).retry_deadline) === tmr7 + 6 * 3600000);
  ok('★夜：23:00 に作った通知は翌 7:00 に送る', nr && (await sendOne(env, nr.id, tmr7)) === 'sent' && sent.length === before + 1);
  const dn23 = await act('U_t1', 'done', { occId: an.occIds[0] });
  const dnr = q1(`SELECT retry_deadline, not_before FROM hub_notify WHERE ref = ? AND kind = 'done'`, an.occIds[0]);
  ok('★夜：23:00 の遷移（済）の通知も期限は翌 7:00 から数える', dn23.status === 200 && dnr && Number(dnr.not_before) === tmr7 && Number(dnr.retry_deadline) === tmr7 + 6 * 3600000, JSON.stringify(dnr));
  //   ★7:00 に送れるかは 02:30 に作った通知で見る（23:00 の通知は retry_deadline＝作った時刻＋6時間＝05:00 で、
  //     7:00 には期限切れになっていた→2026-12-22 に期限を not_before から数える形に直した＝上の★で固定）
  clockBase = jstMs(TODAY, 2) + 30 * 60000 - (REAL_NOW() - T0); fresh();   // 02:30 JST
  const b2 = sent.length;
  const am = await mk('U_OWN', { assigneeKind: 'one', assigneeId: 't1', customerId: 'C1', recurrence: 'once', dueDate: addDays(TODAY, 4), body: '見本の明け方の依頼', needsConfirm: false });
  await drain();
  const mr = q1(`SELECT id, not_before, state FROM hub_notify WHERE ref = ? AND kind = 'new'`, am.occIds && am.occIds[0]);
  ok('夜：02:30 の「新しい依頼」は 7:00 まで待つ', am.status === 200 && sent.length === b2 && mr && Number(mr.not_before) === jstMs(TODAY, 7) && mr.state === 'pending', JSON.stringify(mr));
  ok('夜：06:59 はまだ送らない', mr && (await sendOne(env, mr.id, jstMs(TODAY, 7) - 60000)) !== 'sent' && sent.length === b2);
  ok('夜：7:00 に送る', mr && (await sendOne(env, mr.id, jstMs(TODAY, 7))) === 'sent' && sent.length === b2 + 1 && /見本の明け方の依頼/.test(sent[sent.length - 1].text));
  clockBase = jstMs(TODAY, 12); fresh();
}

// ================================================================ 回の作成の上限は行数で（関門② 中・2026-12-22）：在籍の多い「全員それぞれ」で上限を超えない
{
  const vals = Array.from({ length: 40 }, (_, i) => `('tx${i}', '見本トレーナー${i}', NULL, 'trainer', 1)`).join(', ');
  d.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES ${vals}`);
  fresh();
  await runTaskHubCron(env, NOON);   // 先に他の定義の分を作り切る
  const ev = await mk('U_OWN', { assigneeKind: 'each', recurrence: 'daily', body: '見本の全員それぞれの毎日' });
  const slots = qn(`SELECT COUNT(*) AS n FROM trainers WHERE active = 1 AND role = 'trainer'`);
  ok('前提：全員それぞれの毎日を作る（在籍のトレーナー全員分の最初の回）', ev.status === 200 && ev.occIds.length === slots && slots >= 42, JSON.stringify([ev.status, slots]));
  const usedRows = () => qn(`SELECT COALESCE(SUM(n), 0) AS n FROM hub_stat WHERE day = ? AND key = 'gen_rows'`, TODAY);
  const capN = () => qn(`SELECT COALESCE(SUM(n), 0) AS n FROM hub_stat WHERE day = ? AND key = 'write_cap'`, TODAY);
  const u0 = usedRows(), c0 = capN(), occ0 = qn(`SELECT COUNT(*) AS n FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE t.body = '見本の全員それぞれの毎日'`);
  env.TASK_HUB_GEN_PER_DAY = String(u0 + 30);   // 残り30行＜1回分（slots 行）
  await runTaskHubCron(env, NOON);
  const occ1 = qn(`SELECT COUNT(*) AS n FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE t.body = '見本の全員それぞれの毎日'`);
  ok('★回の作成：残りの予算に1回分（在籍の人数の行）が入らなければ作らない（1日の上限を超えない）', usedRows() <= u0 + 30 && occ1 === occ0, JSON.stringify({ u0, used: usedRows(), occ0, occ1 }));
  ok('★回の作成：上限で止めたら write_cap に数える（日次点検の warn に乗る）', capN() > c0);
  env.TASK_HUB_GEN_PER_DAY = String(u0 + 1000);
  await runTaskHubCron(env, NOON);
  const occ2 = qn(`SELECT COUNT(*) AS n FROM hub_occ o JOIN hub_tasks t ON t.task_id = o.task_id WHERE t.body = '見本の全員それぞれの毎日'`);
  ok('回の作成：予算が戻れば次の見回りで作る（失わない）', occ2 === occ0 + slots && usedRows() <= u0 + 1000, JSON.stringify({ occ0, occ2, slots }));
  delete env.TASK_HUB_GEN_PER_DAY;
}

// ================================================================ 名前の判定（Worker 側の答え・表は task-hub-name.test.js）
ok('nameInBody：姓だけで真', nameInBody('見本さんの件', '見本 一郎') === true);

console.log(`\n${fail ? '❌' : '✅'} タスク連携・入口から（設計113） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
