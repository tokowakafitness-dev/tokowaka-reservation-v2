// 会員画面 C2（設計35・改訂1〜3）を、本物の SQLite に全 migration を流し、**入口（index.js）から**通す。
//   実行: node worker/test/member-karte.test.js
//
// ★なぜ本物の SQLite か
//   karte_member_notes の部分 UNIQUE・CHECK と、karte_guard の見張りは D1 の身代わりでは再現しない。
// ★なぜ入口から通すか
//   停止スイッチ MEMBER_KARTE・許可表・body.customerId の検査は index.js にある（部品ではなく配線を検査する）。
// ★見本の値だけを使う（会員の氏名・フル ID を書かない・I38）

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { buildMemberKarte } from '../src/lib/member-karte.js';
import { compatMyKarte } from '../src/routes/member-karte.js';
import { normalizeMember } from '../src/routes/karte.js';
import { isAllowed } from '../src/perms.js';
import { lbmOf, synthesizeBody } from '../src/lib/body-series.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const W = join(HERE, '..');
const ROOT = join(W, '..');
const ORIGIN = 'https://reservation.tokowaka-gym.com';
const CHANNEL = '1234567890';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

// ---------------- D1 の身代わり（実物の SQLite・全 migration）----------------
//   env._log：実行した SQL を記録する／env._hook(q, args)：検査のために失敗させる・値を差し替える
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(readFileSync(join(W, 'schema.sql'), 'utf8'));
  for (const f of readdirSync(join(W, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    try { db.exec(readFileSync(join(W, 'migrations', f), 'utf8')); } catch (e) {
      if (!/duplicate column/.test(e.message)) throw e;
    }
  }
  db.exec('PRAGMA foreign_keys = ON');   // 0001 が切るので戻す（D1 は既定で有効）
  const env = { LINE_CHANNEL_ID: CHANNEL, MEMBER_KARTE_TRAINING: 'on', MEMBER_KARTE_NOTES: 'on', MEMBER_SET_NOTE_SINCE: '2026-01-01T00:00+09:00', _db: db, _kv: {}, _log: [], _hook: null };
  const exec = (q, args0, how) => {
    let args = args0;
    if (env._hook) { const r = env._hook(q, args); if (r) args = r; }
    env._log.push(q);
    const st = db.prepare(q);
    if (how === 'first') { const r = st.get(...args); return r === undefined ? null : Object.assign({}, r); }
    if (how === 'all') return { results: st.all(...args).map((r) => Object.assign({}, r)) };
    const r = st.run(...args);
    return { meta: { changes: Number(r.changes) } };
  };
  env.KV = { async get(k, t) { const v = env._kv[k]; return v == null ? null : (t === 'json' ? JSON.parse(v) : v); }, async put(k, v) { env._kv[k] = v; } };
  env.DB = {
    prepare(q) {
      return { _q: q, _args: [], bind(...a) { this._args = a; return this; },
               async run() { return exec(q, this._args, 'run'); }, async first() { return exec(q, this._args, 'first'); },
               async all() { return exec(q, this._args, 'all'); } };
    },
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => exec(s._q, s._args, 'run')); db.exec('COMMIT'); return out; }
      catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
    },
  };
  return env;
}
const q1 = (env, sql, ...a) => { const r = env._db.prepare(sql).get(...a); return r ? Object.assign({}, r) : null; };
const qn = (env, sql, ...a) => q1(env, sql, ...a).n;

// ---------------- トークン（ES256）----------------
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pubJwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'ES256' };
async function token(sub) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'k1', typ: 'JWT' }));
  const pl = b64u(JSON.stringify({ iss: 'https://access.line.me', aud: CHANNEL, sub, exp: now + 3600, iat: now }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(h + '.' + pl));
  return h + '.' + pl + '.' + b64u(sig);
}

// ---------------- 見本 ----------------
const env = makeEnv();
env._kv['jwks:line'] = JSON.stringify({ keys: [pubJwk] });
const NOW = Date.now();
const d = env._db;
const jstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const today = jstDay(NOW);
const dayOffset = (n) => jstDay(NOW + n * 86400000);
d.exec(`INSERT INTO trainers (trainer_id, name, line_user_id, role, active) VALUES
  ('T1', '一郎', 'U_T1', 'trainer', 1), ('T2', '二郎', 'U_T2', 'trainer', 1), ('OWN', '店主', 'U_OWN', 'owner', 1)`);
d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES
  ('C1', '見本一', 'U_C1', 'T1', 1, 1), ('C2', '見本二', 'U_C2', 'T2', 1, 1), ('C3', '見本三', NULL, NULL, 1, 1)`);
const fresh = () => d.exec(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES ('customers', ${Date.now()}, 3, 1), ('trainers', ${Date.now()}, 3, 1)
  ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`);
fresh();
const calcFresh = (at) => {
  for (const k of ['calcContracts', 'calcMeta', 'calcReservations', 'opening']) {
    d.prepare(`INSERT INTO sync_state (key, synced_at, rows, ok) VALUES (?, ?, 1, 1) ON CONFLICT(key) DO UPDATE SET synced_at = excluded.synced_at`).run(k, at);
  }
};
calcFresh(NOW - 60000);

let reqSeq = 0;
const crid = () => 'mreq-' + (++reqSeq).toString().padStart(6, '0');
async function call(as, action, body = {}) {
  const payload = JSON.stringify({ action, idToken: await token(as), ...body });
  const res = await worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: payload }), env, { waitUntil() {} });
  let j = {};
  try { j = await res.json(); } catch (_) {}
  return { status: res.status, ...j };
}
const clearRate = () => d.exec('DELETE FROM karte_rate');

//   社内・健康・金額の「漏れてはいけない文字」（見本）
const SECRETS = ['社内秘メモ本文', '次回計画秘', '確認秘', '右膝秘', '診断秘', '服薬秘', 'ヒアリング秘', 'セット秘メモ', '99999', '0.35', 'C2専用', '88.8'];

// 体の記録（I51）：verified の凍結 fzV ＋ d1。copying の fzX の写し・削除済みは出ない
d.exec(`INSERT INTO body_freeze (freeze_id, state, counts_json, hashes_json, copied_json, started_at) VALUES
  ('fzV', 'verified', '{}', '{}', '{}', ${NOW - 1000}), ('fzX', 'copying', '{}', '{}', '{}', ${NOW})`);
const bm = d.prepare(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, origin_key, sheet_order, weight_kg, body_fat_pct, skeletal_muscle_kg, waist_cm, created_at, updated_at, deleted_at)
  VALUES (?, ?, 'inbody', ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`);
bm.run('C1', dayOffset(-30), 'sheet', 'fzV:body_log:0', 0, 70, 25, 28, null, null);
bm.run('C1', dayOffset(-10), 'd1', null, null, 69, 24, null, null, null);
bm.run('C1', dayOffset(-1), 'd1', null, null, 68.5, null, 29, null, null);
bm.run('C1', dayOffset(-5), 'sheet', 'fzX:body_log:0', 0, 99, null, null, null, null);   // 未確認の写し
bm.run('C1', dayOffset(-3), 'd1', null, null, 55, null, null, null, NOW);                // 削除済み
bm.run('C1', dayOffset(-2), 'd1', null, null, null, null, null, 80, null);               // 3項目が空の日
bm.run('C2', dayOffset(-1), 'd1', null, null, 88.8, null, null, null, null);
d.prepare(`INSERT INTO body_goals (customer_id, kind, start_date, end_date, start_weight, target_weight, origin, updated_at) VALUES (?, 'meal_goal', ?, ?, ?, ?, 'd1', 1)`)
  .run('C1', dayOffset(-30), dayOffset(60), 70, 65);
d.prepare(`INSERT INTO karte_profile (customer_id, goal_deadline, hearing_json, goal_text, motive, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, 'T1', 1)`)
  .run('C1', '2027-03-31', JSON.stringify({ targetWeight: 65, exerciseNow: 'ヒアリング秘' }), 'ヒアリング秘の理想', 'ヒアリング秘の動機');
d.prepare(`INSERT INTO karte_profile (customer_id, goal_deadline, hearing_json, updated_by, updated_at) VALUES ('C2', '2027-01-01', '{"targetWeight":80}', 'T2', 1)`).run();
//   社内メモ・健康情報（会員には出ない）
d.prepare(`INSERT INTO karte_notes (note_id, customer_id, session_date, body, next_plan, next_check, reasons_json, author_trainer_id, created_at) VALUES ('N1', 'C1', ?, '社内秘メモ本文', '次回計画秘', '確認秘', '["snack_down"]', 'T1', 1)`).run(today);
d.exec(`INSERT INTO karte_consent (customer_id, kind, state, changed_at, method, recorded_by) VALUES ('C1', 'health', 'agreed', 1, 'paper', 'T1')`);
d.exec(`INSERT INTO karte_safety (customer_id, injuries, diagnosis, medication, pain_json, updated_by, updated_at) VALUES ('C1', '右膝秘', '診断秘', '服薬秘', '[{"region":"knee_r","level":3}]', 'T1', 1)`);
//   契約（金額の列・報酬の列を含む行）
d.prepare(`INSERT INTO calc_meta (key, payload) VALUES ('contract_cols', ?)`).run(JSON.stringify({ cols: { name: 1, type: 2, reward: 4, course: 5, ticket: 6, freq: 8, start: 10, end: 11, trainer: 3, method: 16, ticketPrice: 19 } }));
const crow = new Array(23).fill('');
crow[1] = '見本一'; crow[2] = '月額'; crow[3] = '一郎'; crow[4] = 0.35; crow[5] = 'ベーシック'; crow[6] = 8; crow[8] = 4; crow[19] = 99999;
d.prepare(`INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?)`)
  .run('C1#1', 'C1', 1, JSON.stringify(crow), NOW - 10 * 86400000, NOW + 50 * 86400000);
const crow2 = crow.slice(); crow2[1] = '見本二'; crow2[3] = '二郎'; crow2[2] = 'C2専用チケット';
d.prepare(`INSERT INTO calc_contract_rows (row_key, customer_id, idx, row_json, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?)`)
  .run('C2#1', 'C2', 1, JSON.stringify(crow2), NOW - 10 * 86400000, NOW + 50 * 86400000);

// トレーニング（入口から書く）
const tr1 = await call('U_T1', 'k_addTraining', { customerId: 'C1', sessionDate: dayOffset(-7), clientReqId: crid(),
  items: [{ exercise: 'スクワット', sets: [{ weight: 40, reps: 10, note: 'セット秘メモ' }, { weight: 50, reps: 8 }] }, { exercise: 'ベンチプレス', sets: [{ weight: 30, reps: 10 }] }],
  member: { message: '  よく頑張りました  ', todo: ['水を2L', '', '  '], tags: ['脚', '全身'] } });
const tr2 = await call('U_T1', 'k_addTraining', { customerId: 'C1', sessionDate: dayOffset(-2), clientReqId: crid(),
  items: [{ exercise: 'スクワット', sets: [{ weight: 50, reps: 10 }] }] });
const tr3 = await call('U_T2', 'k_addTraining', { customerId: 'C2', sessionDate: dayOffset(-2), clientReqId: crid(),
  items: [{ exercise: 'C2専用種目', sets: [{ weight: 77, reps: 7 }] }], member: { message: 'C2専用メッセージ', todo: ['C2専用の宿題'], tags: ['C2専用'] } });
ok('0-1 見本のトレーニングが書けた（お客様の欄つき）', tr1.status === 200 && tr1.mnoteId && tr1.mnoteRev === 1 && tr2.status === 200 && !('mnoteId' in tr2) && tr3.status === 200,
   JSON.stringify([tr1, tr2, tr3]));

// ================= 1. 停止スイッチ（I-M5）と許可（I-M1） =================
{
  delete env.MEMBER_KARTE;
  const a = await call('U_C1', 'c_myKarte', {});
  ok('1-1 MEMBER_KARTE が無ければ c_myKarte は 503', a.status === 503 && a.code === 'MEMBER_KARTE_OFF', JSON.stringify(a));
  for (const v of ['off', 'ON', 'true', '1', ' on']) {
    env.MEMBER_KARTE = v;
    const r = await call('U_C1', 'c_myKarte', {});
    ok(`1-2 MEMBER_KARTE="${v}" でも 503（厳密に 'on' だけ開く）`, r.status === 503 && r.code === 'MEMBER_KARTE_OFF');
  }
  env.MEMBER_KARTE = 'off';
  const raw = await worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ action: 'c_myKarte', idToken: 'not-a-token' }) }), env, { waitUntil() {} });
  ok('1-2b ★入口が認証より前に止める（壊れたトークンでも 401 でなく 503）', raw.status === 503);
  const direct = await compatMyKarte({ env, who: { role: 'customer', customerId: 'C1' }, body: {} });
  ok('1-3 ★窓口を直接呼んでも off なら 503（入口の分岐が外れても止まる）', direct._error === 'MEMBER_KARTE_OFF' && direct._status === 503);
  const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
  ok('1-4 ★off でも k_memberPreview は動く', pv.status === 200 && pv.success && pv.goal && pv.training, JSON.stringify(pv).slice(0, 200));
  const sv = await call('U_T1', 'k_saveMemberNote', { rev: 0, customerId: 'C1', sessionDate: today, message: 'off でも書ける', clientReqId: crid() });
  ok('1-5 off でも k_saveMemberNote は動く', sv.status === 200 && sv.mnoteId, JSON.stringify(sv));
  env.KARTE = 'off';
  const pvk = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
  ok('1-6 KARTE=off なら k_memberPreview は止まる（KARTE の守りは受ける）', pvk.status === 503 && pvk.code === 'KARTE_OFF');
  delete env.KARTE;

  env.MEMBER_KARTE = 'on';
  const t = await call('U_T1', 'c_myKarte', {});
  ok('1-7 トレーナーは c_myKarte を叩けない（customer だけ）', t.status === 403);
  const g = await call('U_GUEST', 'c_myKarte', {});
  ok('1-8 未登録（guest）も叩けない', g.status === 403);
  const cpv = await call('U_C1', 'k_memberPreview', { customerId: 'C1' });
  ok('1-9 会員は k_memberPreview を叩けない', cpv.status === 403);
  const csv = await call('U_C1', 'k_saveMemberNote', { rev: 0, customerId: 'C1', sessionDate: today, message: 'x', clientReqId: crid() });
  ok('1-10 会員は k_saveMemberNote を叩けない', csv.status === 403);
  const other = await call('U_C1', 'c_myKarte', { customerId: 'C2' });
  ok('1-11 body に他人の customerId を入れると入口で 403（他人の中身は返らない）', other.status === 403 && !JSON.stringify(other).includes('C2専用'));
  //   ★窓口は body を一切読まない：直接呼びで body に他人の値を入れても本人の中身だけ
  const evil = await compatMyKarte({ env, who: { role: 'customer', customerId: 'C1' },
    body: { customerId: 'C2', mnoteId: 'x', sessionId: tr3.sessionId, noteId: 'N1' } });
  ok('1-12 ★body の customerId・sessionId・noteId を無視する（本人＝who.customerId だけ）',
     evil.training && evil.training.sessions.length === 2 && !JSON.stringify(evil).includes('C2専用'), JSON.stringify(evil).slice(0, 300));
  const noCid = await compatMyKarte({ env, who: { role: 'customer', customerId: '' }, body: { customerId: 'C1' } });
  ok('1-13 who.customerId が無ければ 403（body で補わない）', noCid._error === 'FORBIDDEN');
  const trDirect = await compatMyKarte({ env, who: { role: 'trainer', trainerId: 'T1', customerId: 'C1' }, body: {} });
  ok('1-14 窓口の中でも customer 以外は 403', trDirect._error === 'FORBIDDEN');
  //   LINE の ID が入っていない行（未承認で押し出し側が null にした行）は customer にならない
  const pend = await call('U_C3', 'c_myKarte', {});
  ok('1-15 line_user_id の無い会員は guest 扱い＝届かない', pend.status === 403);
  ok('1-16 許可表：c_myKarte は customer だけ／k_ の3つは trainer（owner は継承）', isAllowed('c_myKarte', 'customer') && !isAllowed('c_myKarte', 'trainer')
     && !isAllowed('c_myKarte', 'owner') && !isAllowed('c_myKarte', 'guest')
     && ['k_memberPreview', 'k_saveMemberNote', 'k_deleteMemberNote'].every((a) => isAllowed(a, 'trainer') && isAllowed(a, 'owner') && !isAllowed(a, 'customer') && !isAllowed(a, 'guest')));
}

// ================= 2. 中身（allowlist・混ざらない・I-M2・I-M3） =================
let mine;
{
  env.MEMBER_KARTE = 'on';
  mine = await call('U_C1', 'c_myKarte', {});
  const s = JSON.stringify(mine);
  ok('2-1 会員は自分のカルテを読める', mine.status === 200 && mine.success === true, s.slice(0, 300));
  const leaked = SECRETS.filter((x) => s.includes(x));
  ok('2-2 ★応答 JSON 全体に社内メモ・次回の計画・確かめること・健康情報・ヒアリングの自由文・セットのメモ・金額・他人の値が無い', leaked.length === 0, '漏れ: ' + leaked.join(','));
  ok('2-3 ★作成者の ID・顧客 ID・枚の ID を返さない', !/"T1"|"T2"|"OWN"|"C1"|author|mnoteId|sessionId|customer_id/.test(s), s.slice(0, 400));
  ok('2-4 最上位の鍵は決めた形だけ', JSON.stringify(Object.keys(mine).filter((k) => k !== 'status').sort()) === JSON.stringify(['body', 'contract', 'goal', 'notes', 'success', 'training']), Object.keys(mine).join(','));
  ok('2-5 目標：目標体重（数）と期日', mine.goal.targetWeight === 65 && mine.goal.deadline === '2027-03-31', JSON.stringify(mine.goal));
  const b = mine.body;
  ok('2-6 ★体の記録は verified の凍結＋d1 だけ（未確認の写し・削除済み・3項目が空の日は出ない）',
     b.series.length === 3 && b.series.map((x) => x.weight).join(',') === '70,69,68.5', JSON.stringify(b.series));
  ok('2-7 最新と前回・数は数のまま', b.latest.date === dayOffset(-1) && b.latest.weight === 68.5 && b.latest.fat === null && b.latest.muscle === 29
     && b.prev.date === dayOffset(-10) && b.prev.fat === 24, JSON.stringify([b.latest, b.prev]));
  ok('2-8 recent は新しい→古い', b.recent.map((x) => x.date).join(',') === [dayOffset(-1), dayOffset(-10), dayOffset(-30)].join(','));
  ok('2-9 目標線', b.goalLine && b.goalLine.startWeight === 70 && b.goalLine.targetWeight === 65 && b.goalLine.endDate === dayOffset(60), JSON.stringify(b.goalLine));
  const tr = mine.training;
  ok('2-10 トレーニングは新しい→古い・自分の分だけ', tr.sessions.length === 2 && tr.sessions[0].date === dayOffset(-2) && tr.sessions[1].date === dayOffset(-7));
  const s7 = tr.sessions[1];
  //   設計38 から補助（assist）が足された。印が無ければ null（ドロップは在るときだけ drops）
  ok('2-11 種目は入力の順・セットは {setNo,weight,reps,assist} の数だけ', s7.items.map((x) => x.exercise).join(',') === 'スクワット,ベンチプレス'
     && JSON.stringify(s7.items[0].sets) === JSON.stringify([{ setNo: 1, weight: 40, reps: 10, assist: null }, { setNo: 2, weight: 50, reps: 8, assist: null }]), JSON.stringify(s7));
  ok('2-12 日のタグはその session の枚の tags（無ければ空配列）', JSON.stringify(s7.tags) === '["脚","全身"]' && JSON.stringify(tr.sessions[0].tags) === '[]');
  const sq = tr.best.find((x) => x.exercise === 'スクワット');
  ok('2-13 自己ベスト：重さ最大→回数最大→日付', sq && sq.weight === 50 && sq.reps === 10 && sq.date === dayOffset(-2), JSON.stringify(tr.best));
  const n7 = mine.notes.find((x) => x.date === dayOffset(-7));
  ok('2-14 「お客様へ」：前後の空白を落とし・空の宿題を捨て・担当は表示名', n7 && n7.message === 'よく頑張りました' && JSON.stringify(n7.todo) === '["水を2L"]' && n7.trainerName === '一郎', JSON.stringify(mine.notes));
  ok('2-15 notes は新しい→古い', mine.notes.length >= 2 && mine.notes[0].date >= mine.notes[mine.notes.length - 1].date);
  const c = mine.contract;
  ok('2-16 契約：種類・コース・回数・担当（名簿の表示名）・期間・枚数だけ', c && c.type === '月額' && c.course === 'ベーシック' && c.freq === 4 && c.tickets === 8
     && c.trainerName === '一郎' && c.startDate === jstDay(NOW - 10 * 86400000) && c.endDate === jstDay(NOW + 50 * 86400000)
     && JSON.stringify(Object.keys(c).sort()) === JSON.stringify(['course', 'endDate', 'freq', 'startDate', 'tickets', 'trainerName', 'type']), JSON.stringify(c));
  const m2 = await call('U_C2', 'c_myKarte', {});
  const s2 = JSON.stringify(m2);
  ok('2-17 ★2人目で読むと2人目の分だけ（1人目の値が混ざらない）', m2.status === 200 && m2.training.sessions.length === 1 && m2.training.sessions[0].items[0].exercise === 'C2専用種目'
     && !s2.includes('よく頑張りました') && !s2.includes('スクワット') && m2.goal.targetWeight === 80 && m2.body.latest.weight === 88.8 && m2.body.series.length === 1 && m2.contract.type === 'C2専用チケット', s2.slice(0, 300));
  const log = q1(env, `SELECT trainer_id, role, customer_id, section, action, result, req_id FROM karte_access_log WHERE action = 'c_myKarte' ORDER BY id DESC LIMIT 1`);
  ok('2-18 ★読んだ記録：trainer_id=NULL・role=customer・section=member_karte・中身なし（I-M8）', log && log.trainer_id === null && log.role === 'customer'
     && log.customer_id === 'C2' && log.section === 'member_karte' && log.result === 'ok' && log.req_id === null, JSON.stringify(log));
}

// ================= 3. 契約の鮮度（I53）・列が無いとき =================
{
  calcFresh(NOW - 46 * 60000);
  const a = await call('U_C1', 'c_myKarte', {});
  ok('3-1 ★計算の材料が45分以上前なら契約は null', a.status === 200 && a.contract === null);
  calcFresh(NOW - 60000);
  d.exec(`UPDATE sync_state SET synced_at = synced_at - 1 WHERE key = 'opening'`);
  const b = await call('U_C1', 'c_myKarte', {});
  ok('3-2 ★材料4つの回がそろわなければ null', b.contract === null);
  calcFresh(NOW - 60000);
  const meta0 = q1(env, `SELECT payload FROM calc_meta WHERE key = 'contract_cols'`).payload;
  const m = JSON.parse(meta0); delete m.cols.start; delete m.cols.end;
  d.prepare(`UPDATE calc_meta SET payload = ? WHERE key = 'contract_cols'`).run(JSON.stringify(m));
  const c = await call('U_C1', 'c_myKarte', {});
  ok('3-3 ★期間の列が契約表に無ければ推定せず null', c.contract && c.contract.startDate === null && c.contract.endDate === null && c.contract.tickets === 8, JSON.stringify(c.contract));
  d.prepare(`UPDATE calc_meta SET payload = ? WHERE key = 'contract_cols'`).run(meta0);
  const r0 = q1(env, `SELECT row_json FROM calc_contract_rows WHERE row_key = 'C1#1'`).row_json;
  const rr = JSON.parse(r0); rr[3] = '自由に書いた担当名';
  d.prepare(`UPDATE calc_contract_rows SET row_json = ? WHERE row_key = 'C1#1'`).run(JSON.stringify(rr));
  const e = await call('U_C1', 'c_myKarte', {});
  ok('3-4 ★担当が名簿に当たらなければ null（行の文字をそのまま出さない）', e.contract && e.contract.trainerName === null && !JSON.stringify(e).includes('自由に書いた'), JSON.stringify(e.contract));
  d.prepare(`UPDATE calc_contract_rows SET row_json = ? WHERE row_key = 'C1#1'`).run(r0);
  //   種別・コースに値段が混ざっていたら丸ごと伏せる（決定0230「金額は見せない」）
  for (const [ty, co, wantTy, wantCo] of [
    ['月額 33,000円', 'ベーシック', null, 'ベーシック'], ['月額', '月8回 ¥29800', '月額', null], ['チケット', '10回 55000', 'チケット', null],
    ['月額', '3万コース', '月額', null], ['月額', '月8回', '月額', '月8回'], ['ペア（２名）', '週1回・60分', 'ペア（２名）', '週1回・60分'], ['月額', '１２０００', '月額', null],
    ['月額33k', '税込3300', null, null], ['３．３万', '三万', null, null], ['三千', '$33', null, null], ['33千', '税込3.3万', null, null],
    ['月額', '2026年度コース', '月額', '2026年度コース'], ['月額', '60分', '月額', '60分']]) {
    const r2 = JSON.parse(r0); r2[2] = ty; r2[5] = co;
    d.prepare(`UPDATE calc_contract_rows SET row_json = ? WHERE row_key = 'C1#1'`).run(JSON.stringify(r2));
    const x = await call('U_C1', 'c_myKarte', {});
    ok(`3-5 ★種別「${ty}」・コース「${co}」→ 値段に見えるものは null`, x.contract && x.contract.type === wantTy && x.contract.course === wantCo, JSON.stringify(x.contract));
  }
  d.prepare(`UPDATE calc_contract_rows SET row_json = ? WHERE row_key = 'C1#1'`).run(r0);
}

// ================= 4. includeContract=false は契約の SQL を1本も出さない（改訂2-3） =================
{
  env._log = [];
  await buildMemberKarte(env, 'C1', { includeContract: false, includeIds: false });
  const bad = env._log.filter((q) => /calc_contract_rows|calc_meta|sync_state|FROM trainers/.test(q));
  ok('4-1 ★includeContract=false：calc_contract_rows・calc_meta・sync_state・担当名の問い合わせが無い', bad.length === 0, bad.join('\n'));
  env._log = [];
  await buildMemberKarte(env, 'C1', { includeContract: true });
  ok('4-2 （記録が効いている証拠）true なら契約の SQL が走る', env._log.some((q) => /calc_contract_rows/.test(q)) && env._log.some((q) => /sync_state/.test(q)));
  env._log = [];
  await buildMemberKarte(env, 'C1', {});
  ok('4-3 opts を省くと契約は読まない（既定は読まない側）', !env._log.some((q) => /calc_contract_rows/.test(q)));
}

// ================= 5. ソースの検査（I-M3・I-M7） =================
{
  const SRC = readFileSync(join(W, 'src/lib/member-karte.js'), 'utf8');
  const FORBID = ['karte_notes', 'karte_safety', 'karte_consent', 'pain', 'diagnosis', 'next_plan', 'next_check', 'reasons_json',
                  'price', 'amount', 'reward', 'medication', 'injuries', 'restrictions', 'conditions', 'phone', 'email', 'line_user_id', 'goal_text', 'motive'];
  const hit = FORBID.filter((w) => SRC.includes(w));
  ok('5-1 ★buildMemberKarte のソースに禁止の表名・列名が無い', hit.length === 0, hit.join(','));
  ok('5-2 ★セットのメモの列（note）を読まない', !/\bnote\b/.test(SRC));
  ok('5-3 全部の列を取る書き方（SELECT *・t.*）が無い', !/SELECT\s+\*|\w\.\*/.test(SRC));
  const hj = SRC.match(/hearing_json/g) || [];
  ok('5-4 ★ヒアリングは json_extract の目標体重だけ', hj.length === 1 && /json_extract\(hearing_json, '\$\.targetWeight'\)/.test(SRC));
  ok('5-5 契約の判定は I53 の関数をそのまま使う（45分を書き直さない）', /import \{ readCalcInputStatus \} from '\.\/remain-read-on\.js'/.test(SRC) && !/45 \* 60/.test(SRC));
  const RT = readFileSync(join(W, 'src/routes/member-karte.js'), 'utf8');
  const KA = readFileSync(join(W, 'src/routes/karte.js'), 'utf8');
  const pvSrc = KA.slice(KA.indexOf('async function memberPreview'), KA.indexOf('async function mnoteRow'));
  ok('5-6 ★本人と見え方は同じ組み立て関数を通る（配線）', /buildMemberKarte\(env, cid, \{ includeContract: true, includeIds: false \}\)/.test(RT)
     && /buildMemberKarte\(c\.env, cid, \{ includeContract: contractAllowed === true, includeIds: true/.test(pvSrc));
  ok('5-7 ★c_myKarte の窓口は body を読まない', !/body/.test(RT.slice(RT.indexOf('export async function compatMyKarte'))));
}

// ================= 6. お客様の見え方（k_memberPreview） =================
{
  const p2 = await call('U_T2', 'k_memberPreview', { customerId: 'C1' });
  ok('6-1 担当外のトレーナーも見え方を開ける（共有の範囲）・契約は null', p2.status === 200 && p2.contract === null && p2.training.sessions.length === 2, JSON.stringify(p2).slice(0, 200));
  const p1 = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
  ok('6-2 担当は契約も見える', p1.status === 200 && p1.contract && p1.contract.tickets === 8);
  const n = p1.notes.find((x) => x.date === dayOffset(-7));
  ok('6-3 見え方の notes には mnoteId・rev・sessionId・authorIsMe', n && n.mnoteId === tr1.mnoteId && n.rev === 1 && n.sessionId === tr1.sessionId && n.authorIsMe === true, JSON.stringify(n));
  ok('6-4 担当外から見ると authorIsMe=false', p2.notes.find((x) => x.date === dayOffset(-7)).authorIsMe === false);
  ok('6-4b ★見え方の notes にはその枚のタグ（直す画面で日付から推測させない・Codex 関門②）', Array.isArray(n.tags));
  const me0 = await call('U_C1', 'c_myKarte', {});
  ok('6-4c 会員本人の notes にはタグも ID も載せない', me0.notes.every((x) => !('tags' in x) && !('mnoteId' in x) && !('sessionId' in x)));
  const strip = (o) => JSON.parse(JSON.stringify({ goal: o.goal, body: o.body, training: o.training, contract: o.contract,
    notes: o.notes.map((x) => ({ date: x.date, message: x.message, todo: x.todo, trainerName: x.trainerName })) }));
  const me = await call('U_C1', 'c_myKarte', {});
  ok('6-5 ★見え方（ID を除く）と会員本人の応答が一致する', JSON.stringify(strip(p1)) === JSON.stringify(strip(me)));
  ok('6-6 見え方にも社内メモ・健康情報・金額が無い', SECRETS.filter((x) => x !== 'C2専用' && x !== '88.8').every((x) => !JSON.stringify(p1).includes(x)));
  const nf = await call('U_T1', 'k_memberPreview', { customerId: 'NOPE' });
  ok('6-7 存在しない顧客は 403', nf.status === 403);
  ok('6-8 見え方を開いた記録が残る', qn(env, `SELECT COUNT(*) n FROM karte_access_log WHERE action = 'k_memberPreview' AND result = 'ok'`) >= 2);
}

// ================= 7. k_addTraining の member（正規化・冪等の4組・改訂2-5） =================
{
  clearRate();
  const base = { customerId: 'C1', sessionDate: dayOffset(-1), items: [{ exercise: 'デッドリフト', sets: [{ weight: 60, reps: 5 }] }] };
  const M = { message: '腰を立てて', todo: ['ストレッチ'], tags: ['背中'] };
  const k1 = crid();
  const a = await call('U_T1', 'k_addTraining', { ...base, member: M, clientReqId: k1 });
  const a2 = await call('U_T1', 'k_addTraining', { ...base, member: { message: '  腰を立てて ', todo: ['ストレッチ', ''], tags: ['背中'] }, clientReqId: k1 });
  ok('7-1 ★あり→同じ内容（正規化後）の再送＝同じ sessionId・mnoteId', a.status === 200 && a2.status === 200 && a2.replayed && a2.sessionId === a.sessionId && a2.mnoteId === a.mnoteId
     && qn(env, `SELECT COUNT(*) n FROM karte_member_notes WHERE session_id = ?`, a.sessionId) === 1, JSON.stringify([a, a2]));
  const a3 = await call('U_T1', 'k_addTraining', { ...base, clientReqId: k1 });
  ok('7-2 ★あり→なし＝REQ_REUSED', a3.status === 409 && a3.code === 'REQ_REUSED');
  const k2 = crid();
  const b = await call('U_T1', 'k_addTraining', { ...base, clientReqId: k2 });
  const b2 = await call('U_T1', 'k_addTraining', { ...base, member: M, clientReqId: k2 });
  ok('7-3 ★なし→あり＝REQ_REUSED（後から足さない）', b.status === 200 && b2.status === 409 && b2.code === 'REQ_REUSED'
     && qn(env, `SELECT COUNT(*) n FROM karte_member_notes WHERE session_id = ?`, b.sessionId) === 0);
  const a4 = await call('U_T1', 'k_addTraining', { ...base, member: { ...M, todo: ['別の宿題'] }, clientReqId: k1 });
  const a5 = await call('U_T1', 'k_addTraining', { ...base, member: { ...M, tags: ['脚'] }, clientReqId: k1 });
  ok('7-4 ★todo・tags だけの変更＝REQ_REUSED', a4.status === 409 && a4.code === 'REQ_REUSED' && a5.status === 409 && a5.code === 'REQ_REUSED');
  const k3 = crid();
  const c = await call('U_T1', 'k_addTraining', { ...base, clientReqId: k3 });
  const c2 = await call('U_T1', 'k_addTraining', { ...base, member: { message: '   ', todo: [], tags: [''] }, clientReqId: k3 });
  ok('7-5 中身が全部空の member は「無い」と同じ（同じ鍵の再送が通る・枚は作らない）', c2.status === 200 && c2.replayed && c2.sessionId === c.sessionId
     && qn(env, `SELECT COUNT(*) n FROM karte_member_notes WHERE session_id = ?`, c.sessionId) === 0);
  const before = qn(env, `SELECT COUNT(*) n FROM karte_tr_sessions`);
  const badCases = [
    { message: 'あ'.repeat(401) }, { todo: ['a', 'b', 'c', 'd'] }, { todo: ['あ'.repeat(61)] }, { tags: ['1', '2', '3', '4', '5', '6', '7'] },
    { tags: ['あ'.repeat(13)] }, { todo: 'ひとつ' }, { todo: [3] }, { message: 5 }, { extra: 'x' }, ['x'], 'x',
  ];
  let allBad = true, which = '';
  for (const bc of badCases) {
    const r = await call('U_T1', 'k_addTraining', { ...base, member: bc, clientReqId: crid() });
    if (r.status !== 400) { allBad = false; which = JSON.stringify(bc).slice(0, 60) + ' → ' + r.status; break; }
  }
  ok('7-6 ★上限超え・型違い・知らない鍵は 400', allBad, which);
  ok('7-7 400 のときトレーニングも書かれない（全部か無か）', qn(env, `SELECT COUNT(*) n FROM karte_tr_sessions`) === before);
  const edge = normalizeMember({ message: 'あ'.repeat(400), todo: ['い'.repeat(60), 'b', 'c'], tags: ['う'.repeat(12), '2', '3', '4', '5', '6'] });
  ok('7-8 ちょうど上限は通る', edge && JSON.parse(edge.todo_json).length === 3 && JSON.parse(edge.tags_json).length === 6);
  ok('7-9 正規化：無い→null・空→null', normalizeMember(null) === null && normalizeMember({}) === null && normalizeMember({ message: '' }) === null);
}

// ================= 8. k_saveMemberNote の3つの形と 400（改訂3-1） =================
let dayNote, addNote;
{
  clearRate();
  const before = () => qn(env, `SELECT COUNT(*) n FROM karte_member_notes`);
  const n0 = before();
  const shapes = [
    ['rev が無い', { customerId: 'C1', sessionDate: today, message: 'x' }],
    ['rev が負', { rev: -1, customerId: 'C1', sessionDate: today, message: 'x' }],
    ['rev が文字', { rev: '0', customerId: 'C1', sessionDate: today, message: 'x' }],
    ['新規で mnoteId', { rev: 0, mnoteId: 'm', customerId: 'C1', sessionDate: today, message: 'x' }],
    ['新規で sessionId と customerId の両方', { rev: 0, sessionId: tr2.sessionId, customerId: 'C1', message: 'x' }],
    ['新規でどちらも無い', { rev: 0, sessionDate: today, message: 'x' }],
    ['既存の session への追加で sessionDate', { rev: 0, sessionId: tr2.sessionId, sessionDate: dayOffset(-2), message: 'x' }],
    ['トレーニングなしで sessionDate が無い', { rev: 0, customerId: 'C1', message: 'x' }],
    ['トレーニングなしで未来の日付', { rev: 0, customerId: 'C1', sessionDate: dayOffset(2), message: 'x' }],
    ['中身が空', { rev: 0, customerId: 'C1', sessionDate: today, message: '  ' }],
    ['中身の鍵が無い', { rev: 0, customerId: 'C1', sessionDate: today }],
    ['編集で mnoteId が無い', { rev: 1, message: 'x' }],
    ['編集で sessionId', { rev: 1, mnoteId: tr1.mnoteId, sessionId: tr1.sessionId, message: 'x' }],
    ['編集で customerId', { rev: 1, mnoteId: tr1.mnoteId, customerId: 'C1', message: 'x' }],
    ['編集で sessionDate', { rev: 1, mnoteId: tr1.mnoteId, sessionDate: today, message: 'x' }],
  ];
  for (const [name, body] of shapes) {
    const r = await call('U_T1', 'k_saveMemberNote', { ...body, clientReqId: crid() });
    ok(`8-0 ★曖昧な形は 400：${name}`, r.status === 400, JSON.stringify(r));
  }
  ok('8-0b 400 のとき行は作られない', before() === n0);
  ok('8-0c 400 のとき既存の枚は変わらない', q1(env, `SELECT rev, message FROM karte_member_notes WHERE mnote_id = ?`, tr1.mnoteId).rev === 1);

  //   ① トレーニングなし
  const a = await call('U_T2', 'k_saveMemberNote', { rev: 0, customerId: 'C1', sessionDate: dayOffset(-3), message: '食事を記録しましょう', todo: ['朝食の写真'], clientReqId: crid() });
  dayNote = a.mnoteId;
  const row = q1(env, `SELECT customer_id, session_id, session_date, author_trainer_id FROM karte_member_notes WHERE mnote_id = ?`, a.mnoteId);
  ok('8-1 ① トレーニングなしの枚（session_id=NULL・作成者は送ったトレーナー）', a.status === 200 && a.rev === 1 && row.session_id === null && row.customer_id === 'C1'
     && row.session_date === dayOffset(-3) && row.author_trainer_id === 'T2', JSON.stringify([a, row]));
  const nf = await call('U_T1', 'k_saveMemberNote', { rev: 0, customerId: 'NOPE', sessionDate: today, message: 'x', clientReqId: crid() });
  ok('8-2 ① 存在しない顧客は 404', nf.status === 404);
  const n8 = qn(env, `SELECT COUNT(*) n FROM karte_member_notes`);
  const tg = await call('U_T1', 'k_saveMemberNote', { rev: 0, customerId: 'C1', sessionDate: today, tags: ['胸'], clientReqId: crid() });
  ok('8-2b ★トレーニングの無い枚はタグだけでは作れない（会員のどこにも出ない）＝400・行は作られない', tg.status === 400 && tg.code === 'BAD_REQUEST' && qn(env, `SELECT COUNT(*) n FROM karte_member_notes`) === n8, JSON.stringify(tg));
  const tg2 = await call('U_T2', 'k_saveMemberNote', { rev: 1, mnoteId: a.mnoteId, message: '', todo: [], tags: ['胸'], clientReqId: crid() });
  ok('8-2c ★トレーニングの無い枚を、編集でタグだけにはできない（409・中身は変わらない）', tg2.status === 409 && q1(env, `SELECT message, rev FROM karte_member_notes WHERE mnote_id = ?`, a.mnoteId).rev === 1, JSON.stringify(tg2));

  //   ② 既存のトレーニング（member なしで作った session）に後から1枚
  const b = await call('U_T1', 'k_saveMemberNote', { rev: 0, sessionId: tr2.sessionId, message: 'フォームが安定', tags: ['脚'], clientReqId: crid() });
  addNote = b.mnoteId;
  const brow = q1(env, `SELECT customer_id, session_date FROM karte_member_notes WHERE mnote_id = ?`, b.mnoteId);
  ok('8-3 ② member なしで作った session に後から足せる・顧客と日付は session から', b.status === 200 && brow.customer_id === 'C1' && brow.session_date === dayOffset(-2), JSON.stringify([b, brow]));
  const b2 = await call('U_T1', 'k_saveMemberNote', { rev: 0, sessionId: tr2.sessionId, message: '二枚目', clientReqId: crid() });
  ok('8-4 ② 生きた枚がある session への新規は 409', b2.status === 409 && b2.code === 'CONFLICT');
  const b3 = await call('U_T1', 'k_saveMemberNote', { rev: 0, sessionId: 'no-such-session', message: 'x', clientReqId: crid() });
  ok('8-5 ② session が無ければ 404', b3.status === 404);
  const tags = await call('U_C1', 'c_myKarte', {});
  const s2d = tags.training.sessions.find((x) => x.date === dayOffset(-2));
  ok('8-6 後から足した枚のタグがその日のトレーニングに出る', s2d && JSON.stringify(s2d.tags) === '["脚"]', JSON.stringify(s2d));

  //   ③ 編集
  const e1 = await call('U_T2', 'k_saveMemberNote', { rev: 1, mnoteId: tr1.mnoteId, message: '他人が直す', clientReqId: crid() });
  ok('8-7 ③ 書いた本人以外のトレーナーは編集できない', e1.status === 403 && e1.code === 'FORBIDDEN');
  const e2 = await call('U_T1', 'k_saveMemberNote', { rev: 1, mnoteId: tr1.mnoteId, message: '直しました', clientReqId: crid() });
  const er = q1(env, `SELECT message, todo_json, tags_json, rev FROM karte_member_notes WHERE mnote_id = ?`, tr1.mnoteId);
  ok('8-8 ③ 本人は編集できる・鍵の無い項目（todo・tags）はそのまま', e2.status === 200 && e2.rev === 2 && er.message === '直しました' && er.todo_json === '["水を2L"]' && er.tags_json === '["脚","全身"]', JSON.stringify(er));
  const e3 = await call('U_T1', 'k_saveMemberNote', { rev: 1, mnoteId: tr1.mnoteId, message: '古い rev', clientReqId: crid() });
  ok('8-9 ③ 古い rev は 409', e3.status === 409 && e3.code === 'CONFLICT');
  const e4 = await call('U_OWN', 'k_saveMemberNote', { rev: 2, mnoteId: tr1.mnoteId, todo: ['水を2L', '早寝'], clientReqId: crid() });
  const ol = q1(env, `SELECT section, action FROM karte_access_log WHERE action = 'k_saveMemberNote' ORDER BY id DESC LIMIT 1`);
  ok('8-10 ③ owner は他人の枚を直せる・記録は section=member_note_owner_override・action は操作名', e4.status === 200 && e4.rev === 3
     && ol.section === 'member_note_owner_override' && ol.action === 'k_saveMemberNote', JSON.stringify([e4, ol]));
  const e5 = await call('U_T1', 'k_saveMemberNote', { rev: 3, mnoteId: tr1.mnoteId, message: null, todo: [], tags: null, clientReqId: crid() });
  ok('8-11 ③ 編集で全部空にはできない（409・中身は変わらない）', e5.status === 409 && q1(env, `SELECT rev FROM karte_member_notes WHERE mnote_id = ?`, tr1.mnoteId).rev === 3, JSON.stringify(e5));
  const e5b = await call('U_T1', 'k_saveMemberNote', { rev: 3, mnoteId: tr1.mnoteId, message: null, clientReqId: crid() });
  const r5b = q1(env, `SELECT message, todo_json, rev FROM karte_member_notes WHERE mnote_id = ?`, tr1.mnoteId);
  ok('8-11b ③ 1項目だけ消せる（message だけ null・宿題は残る）', e5b.status === 200 && r5b.message === null && r5b.todo_json === '["水を2L","早寝"]' && r5b.rev === 4, JSON.stringify([e5b, r5b]));
  const k = crid();
  const e6 = await call('U_T1', 'k_saveMemberNote', { rev: 4, mnoteId: tr1.mnoteId, message: '再送の確認', clientReqId: k });
  const e7 = await call('U_T1', 'k_saveMemberNote', { rev: 4, mnoteId: tr1.mnoteId, message: '再送の確認', clientReqId: k });
  const e8 = await call('U_T1', 'k_saveMemberNote', { rev: 4, mnoteId: tr1.mnoteId, message: '中身が違う', clientReqId: k });
  ok('8-12 ③ 同じ鍵・同じ中身の再送は保存した結果／中身が違えば REQ_REUSED', e6.rev === 5 && e7.replayed && e7.rev === 5 && e8.status === 409 && e8.code === 'REQ_REUSED', JSON.stringify([e6, e7, e8]));
}

// ================= 9. 一致の見張り（改訂2-4）：別の顧客や日付の違う session は書けない =================
{
  clearRate();
  const s0 = qn(env, `SELECT COUNT(*) n FROM karte_tr_sessions`);
  const m0 = qn(env, `SELECT COUNT(*) n FROM karte_member_notes`);
  //   枚を書く文の値だけを差し替えて、見張りが batch 全体を戻すかを確かめる（身代わりで本物の SQL に当てる）
  for (const [name, idx, val] of [['顧客', 1, 'C2'], ['日付', 3, dayOffset(-9)]]) {
    env._hook = (q, args) => (/INSERT INTO karte_member_notes/.test(q) ? args.map((x, i) => (i === idx ? val : x)) : null);
    const r = await call('U_T1', 'k_addTraining', { customerId: 'C1', sessionDate: dayOffset(-4), clientReqId: crid(),
      items: [{ exercise: 'x', sets: [{ weight: 1, reps: 1 }] }], member: { message: 'ずらした' } });
    env._hook = null;
    ok(`9-1 ★枚の${name}が session と違えば 404 で batch 全体が戻る（トレーニングも残らない）`, r.status === 404
       && qn(env, `SELECT COUNT(*) n FROM karte_tr_sessions`) === s0 && qn(env, `SELECT COUNT(*) n FROM karte_member_notes`) === m0, JSON.stringify(r));
  }
  //   別の顧客の session（担当外のトレーナーでも共有の範囲で見えるが、顧客は session から引く＝C2 の枚になる）
  const x = await call('U_T1', 'k_saveMemberNote', { rev: 0, sessionId: tr3.sessionId, message: 'C1 に付けたつもり', clientReqId: crid() });
  ok('9-2 ② 他の顧客の session（生きた枚あり）は 409・C1 に枚はできない', x.status === 409
     && !q1(env, `SELECT 1 x FROM karte_member_notes WHERE customer_id = 'C1' AND message = 'C1 に付けたつもり'`));
}

// ================= 10. 削除の連動と作り直し（改訂2-1・3-1） =================
{
  clearRate();
  const d1 = await call('U_T2', 'k_deleteMemberNote', { mnoteId: addNote, rev: 1, clientReqId: crid() });
  ok('10-1 書いた本人以外は消せない', d1.status === 403);
  const d0 = await call('U_T1', 'k_deleteMemberNote', { mnoteId: addNote, clientReqId: crid() });
  ok('10-2 rev が無ければ 400', d0.status === 400);
  const d2 = await call('U_T1', 'k_deleteMemberNote', { mnoteId: addNote, rev: 1, clientReqId: crid() });
  ok('10-3 本人は消せる（論理削除）', d2.status === 200 && d2.deleted && q1(env, `SELECT deleted_at FROM karte_member_notes WHERE mnote_id = ?`, addNote).deleted_at > 0);
  const re = await call('U_T1', 'k_saveMemberNote', { rev: 0, sessionId: tr2.sessionId, message: '作り直し', clientReqId: crid() });
  ok('10-4 ★枚を消した後、同じ session に新しい reqId で作り直せる', re.status === 200 && re.mnoteId && re.mnoteId !== addNote, JSON.stringify(re));
  const od = await call('U_OWN', 'k_deleteMemberNote', { mnoteId: dayNote, rev: 1, clientReqId: crid() });
  const ol = q1(env, `SELECT section, action FROM karte_access_log WHERE action = 'k_deleteMemberNote' ORDER BY id DESC LIMIT 1`);
  ok('10-5 owner は他人の枚を消せる・section=member_note_owner_override', od.status === 200 && ol.section === 'member_note_owner_override');
  const me = await call('U_C1', 'c_myKarte', {});
  ok('10-6 消した枚は会員に出ない', !JSON.stringify(me).includes('食事を記録しましょう') && JSON.stringify(me).includes('作り直し'));

  //   トレーニングを消すと同じ session の枚も消える
  const t = await call('U_T1', 'k_addTraining', { customerId: 'C1', sessionDate: dayOffset(-6), clientReqId: crid(),
    items: [{ exercise: 'ランジ', sets: [{ weight: 10, reps: 10 }] }], member: { message: '消える枚' } });
  //   ★片方を失敗させると batch 全体が戻る（トレーニングも消えない）
  env._hook = (q) => { if (/UPDATE karte_member_notes SET deleted_at/.test(q)) throw new Error('injected'); return null; };
  const f = await call('U_T1', 'k_deleteTraining', { sessionId: t.sessionId, rev: 1, clientReqId: crid() });
  env._hook = null;
  ok('10-7 ★枚の削除が失敗すると、トレーニングの削除も戻る', f.status === 500
     && q1(env, `SELECT deleted_at FROM karte_tr_sessions WHERE session_id = ?`, t.sessionId).deleted_at === null
     && q1(env, `SELECT deleted_at FROM karte_member_notes WHERE mnote_id = ?`, t.mnoteId).deleted_at === null);
  const g = await call('U_T1', 'k_deleteTraining', { sessionId: t.sessionId, rev: 1, clientReqId: crid() });
  ok('10-8 ★トレーニングの削除で同じ session の生きた枚も同じ batch で消える', g.status === 200
     && q1(env, `SELECT deleted_at FROM karte_tr_sessions WHERE session_id = ?`, t.sessionId).deleted_at > 0
     && q1(env, `SELECT deleted_at, rev FROM karte_member_notes WHERE mnote_id = ?`, t.mnoteId).deleted_at > 0);
  const gone = await call('U_T1', 'k_saveMemberNote', { rev: 0, sessionId: t.sessionId, message: '消えた session', clientReqId: crid() });
  ok('10-9 消えた session への新規は 404', gone.status === 404);
  //   ★二重の守り：消し忘れ（session だけ消えて枚が生きている）でも会員に出ない
  const t2 = await call('U_T1', 'k_addTraining', { customerId: 'C1', sessionDate: dayOffset(-8), clientReqId: crid(),
    items: [{ exercise: 'プランク', sets: [{ weight: 0, reps: 1 }] }], member: { message: '消し忘れの枚' } });
  d.prepare(`UPDATE karte_tr_sessions SET deleted_at = 1 WHERE session_id = ?`).run(t2.sessionId);
  const me2 = await call('U_C1', 'c_myKarte', {});
  ok('10-10 ★session が消えた枚は、枚が生きていても会員に出ない（JOIN の守り）', !JSON.stringify(me2).includes('消し忘れの枚') && !JSON.stringify(me2).includes('プランク'));
}

// ================= 11. 表の制約（本物の SQLite・0027） =================
{
  const ins = d.prepare(`INSERT INTO karte_member_notes (mnote_id, customer_id, session_id, session_date, message, todo_json, tags_json, author_trainer_id, created_at, updated_at, deleted_at)
                         VALUES (?, 'C2', ?, ?, ?, ?, ?, 'T2', 1, 1, ?)`);
  const throws = (fn) => { try { fn(); return false; } catch (_) { return true; } };
  const sd = q1(env, `SELECT session_date FROM karte_tr_sessions WHERE session_id = ?`, tr3.sessionId).session_date;
  ok('11-1 ★部分 UNIQUE：同じ session に生きた枚は2枚入らない', throws(() => ins.run('dupA', tr3.sessionId, sd, 'x', null, null, null)));
  ok('11-2 消した枚は数えない（消した枚は何枚でも残せる）', !throws(() => ins.run('dupB', tr3.sessionId, sd, 'x', null, null, 5)) && !throws(() => ins.run('dupC', tr3.sessionId, sd, 'x', null, null, 6)));
  ok('11-3 session の無い枚は同じ日に何枚でも', !throws(() => ins.run('nsA', null, today, 'x', null, null, null)) && !throws(() => ins.run('nsB', null, today, 'y', null, null, null)));
  ok('11-4 CHECK：401字は入らない', throws(() => ins.run('c1', null, today, 'あ'.repeat(401), null, null, null)));
  ok('11-5 CHECK：空文字は入らない（空は NULL）', throws(() => ins.run('c2', null, today, '', null, null, null)));
  ok('11-6 CHECK：todo は配列で1〜3件', throws(() => ins.run('c3', null, today, null, '["a","b","c","d"]', null, null))
     && throws(() => ins.run('c4', null, today, null, '"a"', null, null)) && throws(() => ins.run('c5', null, today, null, '[]', null, null)));
  ok('11-7 CHECK：tags は配列で1〜6件', throws(() => ins.run('c6', null, today, null, null, '["1","2","3","4","5","6","7"]', null)));
  ok('11-8 外部キー：無い session は参照できない', throws(() => ins.run('fk1', 'no-such', today, 'x', null, null, null)));
  const cols = d.prepare(`SELECT name FROM pragma_table_info('karte_member_notes')`).all().map((x) => x.name);
  ok('11-9 req_id 列は持たない（冪等の正本は karte_requests）', !cols.includes('req_id'));
  const trg = d.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'karte_member_notes'`).get().n;
  ok('11-10 トリガーを足していない（トリガーは引当の4本だけ）', trg === 0);
}

// ================= 12. 起動の印（compatMemberStatus・c_boot） =================
{
  d.prepare(`INSERT INTO member_home (customer_id, payload, computed_at) VALUES ('C1', ?, ?)`)
    .run(JSON.stringify({ currentMonth: today.slice(0, 7), current: { type: null } }), Date.now());
  env.MEMBER_KARTE = 'on';
  const on = await call('U_C1', 'c_memberStatus', {});
  ok('12-1 MEMBER_KARTE=on で memberKarte=true（真偽値）', on.status === 200 && on.memberKarte === true, JSON.stringify(on).slice(0, 200));
  env.MEMBER_KARTE = 'off';
  const off = await call('U_C1', 'c_memberStatus', {});
  ok('12-2 off で memberKarte=false（真偽値）', off.memberKarte === false);
  env.MEMBER_KARTE = 'on';
  const boot = await call('U_C1', 'c_boot', {});
  ok('12-3 c_boot の memberStatus にもそのまま乗る', boot.status === 200 && boot.parts && boot.parts.memberStatus && boot.parts.memberStatus.memberKarte === true, JSON.stringify(boot).slice(0, 200));
  const COMPAT = readFileSync(join(W, 'src/routes/compat.js'), 'utf8');
  ok('12-4 印は D1 を読まずに env だけで決める', /memberKarte: String\(\(env && env\.MEMBER_KARTE\) \|\| ''\) === 'on'/.test(COMPAT));
}

// ================= 13. 設定と地図 =================
{
  const TOML = readFileSync(join(W, 'wrangler.toml'), 'utf8');
  const vars = TOML.slice(TOML.indexOf('[vars]'), TOML.indexOf('[[d1_databases]]'));
  //   2026-12-01 オーナー決定で on。値は "on"／"off" のどちらかを明示（書き忘れで開いたり閉じたりしない）
  ok('13-1 wrangler.toml の [vars] に MEMBER_KARTE を "on" か "off" で明示', /^MEMBER_KARTE = "(on|off)"$/m.test(vars));
  ok('13-1b ★MEMBER_KARTE_TRAINING は [vars] に "on" で明示（2026-12-12 オーナー決定：12/13 にお客様へ公開）・セットのメモは 2026-12-13 0時（日本時間）から',
     /^MEMBER_KARTE_TRAINING = "on"$/m.test(vars) && /^MEMBER_SET_NOTE_SINCE = "2026-12-17T00:00\+09:00"$/m.test(vars));
  ok('13-1c ★MEMBER_KARTE_NOTES は [vars] に "on" で明示（2026-12-17 オーナー決定：指導の履歴をカルテにも）', /^MEMBER_KARTE_NOTES = "on"$/m.test(vars));
  ok('13-1d ★MEMBER_KARTE_LBM は [vars] に書かない（既定 off・出すのはオーナー承認と関門③の後・単独の PR）', !/^MEMBER_KARTE_LBM\s*=/m.test(vars));
  const DOC = readFileSync(join(ROOT, 'ops/MODEL.md'), 'utf8');
  const rows = DOC.split('\n').filter((l) => /^\| I-M\d+ \|/.test(l));
  ok('13-2 地図の §3 に I-M1〜I-M15', rows.length === 15 && [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].every((i) => rows.some((l) => l.startsWith(`| I-M${i} |`))), rows.length + '件');
  const have = new Set(readdirSync(HERE));
  const bad = rows.filter((l) => {
    const files = (l.match(/`([a-z0-9-]+\.test\.js)`/g) || []).map((x) => x.replace(/`/g, ''));
    return !files.length || files.some((f) => !have.has(f));
  });
  ok('13-3 ★I-M の各行に守る検査が紐付き、そのファイルが実在する', bad.length === 0, bad.map((l) => l.slice(0, 12)).join(' / '));
  ok('13-4 地図の §2 に karte_member_notes・§6 に c_myKarte', /\| `karte_member_notes` \|/.test(DOC) && /\| `c_myKarte`/.test(DOC));
}

// ================= 14. 契約は行の全体を読まない（改訂1-8・Codex 関門②） =================
{
  env.MEMBER_KARTE = 'on';
  env._log = [];
  const r = await call('U_C1', 'c_myKarte', {});
  const qs = env._log.filter((q) => /FROM\s+calc_contract_rows/.test(q));
  ok('14-1 ★契約の SQL は row_json の全体を SELECT しない（必要な列だけ json_extract）', r.status === 200 && qs.length >= 1 && qs.every((q) => /json_extract\(row_json/.test(q) && !/row_json/.test(q.replace(/json_extract\(row_json/g, ''))), qs.join(' | ').slice(0, 300));
  ok('14-2 契約の中身はこれまでどおり返る', r.contract && r.contract.tickets === 8, JSON.stringify(r.contract));
}

// ================= 15. 設計38：無理やりのセットは会員に出さない・補助・ドロップ・数字の無い種目（I66・I67） =================
//   設計38 §12-2 の「member-karte 14-1〜14-6」（この検査の 14 は既に使っているので 38-14-x の名前で置く）
{
  clearRate();
  env.KARTE_TRAINING_EXT = 'on';
  const tr = await call('U_T1', 'k_addTraining', { customerId: 'C3', sessionDate: dayOffset(-3), clientReqId: crid(), items: [
    { exercise: 'ヒップリフト', sets: [{ weight: 60, reps: 10, assist: 5 }, { weight: 80, reps: 5, forced: true, drops: [{ weight: 40, reps: 10 }] },
                                     { weight: 50, reps: 10, drops: [{ weight: 30, reps: 10 }, { weight: 20, reps: 10, forced: true }] }] },
    { exercise: 'フロアアブ', sets: [{ weight: 10, reps: 10, drops: [{ weight: 0, reps: 10, assist: 3 }] }] },
    { exercise: '腸腰筋ストレッチ', sets: [], doneOnly: true },
    { exercise: 'デッドリフト', sets: [{ weight: 100, reps: 1, forced: true }] },
    { exercise: 'ヒップリフト', sets: [{ weight: 70, reps: 8 }] },
  ] });
  delete env.KARTE_TRAINING_EXT;
  const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C3' });
  const t = pv.training || {};
  const s0 = (t.sessions || [])[0] || { items: [] };
  const hb = (t.best || []).find((x) => x.exercise === 'ヒップリフト');
  ok('38-14-1 ★会員の自己ベストに無理やりが入らない（80×5 でなく 70×8）', tr.status === 200 && hb && hb.weight === 70 && hb.reps === 8, JSON.stringify([tr, t.best]));
  ok('38-14-2 ★全部が無理やりの種目は自己ベストにも日別にも出ない', !(t.best || []).some((x) => x.exercise === 'デッドリフト') && !s0.items.some((x) => x.exercise === 'デッドリフト'));
  ok('38-14-3 ★種目は ord の順・同じ名前の2つの種目は2行・数字の無い種目は {exercise, sets:[], done:true}',
     same38(s0.items.map((x) => x.exercise), ['ヒップリフト', 'フロアアブ', '腸腰筋ストレッチ', 'ヒップリフト'])
     && same38(s0.items[2], { exercise: '腸腰筋ストレッチ', sets: [], done: true }), JSON.stringify(s0.items));
  ok('38-14-3b セットは {setNo, weight, reps, assist}・ドロップは本セットの下（無理やりの本セットの下のドロップ・無理やりの段は出さない）',
     same38(s0.items[0].sets, [{ setNo: 1, weight: 60, reps: 10, assist: 5 }, { setNo: 3, weight: 50, reps: 10, assist: null, drops: [{ weight: 30, reps: 10, assist: null }] }])
     && same38(s0.items[1].sets, [{ setNo: 1, weight: 10, reps: 10, assist: null, drops: [{ weight: 0, reps: 10, assist: 3 }] }]), JSON.stringify(s0.items));
  const js = JSON.stringify(pv);
  ok('38-14-4 ★応答の JSON 全体に forced の鍵が無い', !/forced/.test(js));
  ok('38-14-5 ★80kg の無理やりのセット・その下のドロップ（40kg）・無理やりの段（20kg）・100kg がどこにも無い', !/"weight":80\b/.test(js) && !/"weight":40\b/.test(js) && !/"weight":20\b/.test(js) && !/"weight":100\b/.test(js), js.slice(0, 400));
  const SRC = readFileSync(join(W, 'src/lib/member-karte.js'), 'utf8');
  const sqls = SRC.match(/`[^`]*\bSELECT\b[^`]*`/g) || [];
  const selects = [];
  for (const q of sqls) { const re = /\bSELECT\b([\s\S]*?)\bFROM\b/g; let m; while ((m = re.exec(q))) selects.push(m[1]); }
  ok('38-14-6 ★ソースの SELECT 句に forced が無い（WHERE と JOIN の条件にだけ出る）・条件は日別・自己ベスト・ドロップの段・ドロップの親の4つ', selects.length >= 5 && selects.every((x) => !/forced/.test(x))
     && (SRC.match(/forced IS NULL/g) || []).length >= 4, selects.filter((x) => /forced/.test(x)).join(' | '));
  const direct = await buildMemberKarte(env, 'C3', { includeContract: false, includeIds: false });
  ok('38-14-6b 見え方も同じ（buildMemberKarte を直接呼んだ結果とトレーニングが一致）', JSON.stringify(direct.training) === JSON.stringify(t));
  //   古い回（3つの表に行が無い）は今までどおり入力の順・名前でまとめる
  const s7 = (await call('U_T1', 'k_memberPreview', { customerId: 'C1' })).training.sessions.find((x) => x.date === dayOffset(-7));
  ok('38-14-7 古い形の要求で作った回も同じ形（補助 null・drops なし）で返る', s7 && s7.items.every((it) => it.sets.every((x) => x.assist === null && !('drops' in x))), JSON.stringify(s7));
}
function same38(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// ================= 16. トレーニングの記録を会員に見せない（MEMBER_KARTE_TRAINING・2026-12-01 オーナー決定） =================
//   入口（index.js）から c_myKarte と k_memberPreview を通す。トレーニングは C1 に2回・C3 に1回ある（上で作った）
{
  env.MEMBER_KARTE = 'on';
  for (const v of [undefined, '', 'off', 'ON', ' on', 'true']) {
    if (v === undefined) delete env.MEMBER_KARTE_TRAINING; else env.MEMBER_KARTE_TRAINING = v;
    env._log = [];
    const me = await call('U_C1', 'c_myKarte', {});
    const trQ = env._log.filter((q) => /karte_tr_/.test(q) && !/FROM karte_member_notes/.test(q));   // 「お客様へ」は生きた回かを確かめるだけ（中身は読まない）
    ok(`16-1 ★MEMBER_KARTE_TRAINING=${JSON.stringify(v)} で会員の training は null・トレーニングの表に SQL を出さない`,
       me.status === 200 && me.success === true && me.training === null && trQ.length === 0, JSON.stringify({ t: me.training, n: trQ.length }));
    if (v === undefined) {
      const js = JSON.stringify(me);
      ok('16-2 ★応答のどこにも種目名・自己ベストが無い（体・目標・指導の履歴・契約はいつもどおり）',
         !/C1専用|exercise|"best"|"sessions"/.test(js) && me.body && me.body.latest && Array.isArray(me.notes) && me.goal, js.slice(0, 300));
      const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
      ok('16-3 ★トレーナーの「お客様の見え方」も同じ（training は null＝お客様の画面と食い違わない・I-M7）', pv.status === 200 && pv.training === null && Array.isArray(pv.notes));
      const kt = await call('U_T1', 'k_training', { customerId: 'C1' });
      ok('16-4 トレーナーのカルテのトレーニング（k_training）はこの切替に止められない', kt.status === 200 && kt.success === true, JSON.stringify(kt).slice(0, 160));
    }
  }
  env.MEMBER_KARTE_TRAINING = 'on';
  const on = await call('U_C1', 'c_myKarte', {});
  ok('16-5 厳密に "on" のときだけ training が載る', on.status === 200 && on.training && on.training.sessions.length >= 2, JSON.stringify(on).slice(0, 200));
}

// ================= 17. 指導の履歴（お客様へ）を会員に見せない（MEMBER_KARTE_NOTES・2026-12-01 オーナー決定） =================
{
  env.MEMBER_KARTE = 'on';
  for (const v of [undefined, '', 'off', 'ON', 'true']) {
    if (v === undefined) delete env.MEMBER_KARTE_NOTES; else env.MEMBER_KARTE_NOTES = v;
    env._log = [];
    const me = await call('U_C1', 'c_myKarte', {});
    ok(`17-1 ★MEMBER_KARTE_NOTES=${JSON.stringify(v)} で会員の notes は null・「お客様へ」の本文を読む SQL を出さない（日のタグはトレーニングの切替の側）`,
       me.status === 200 && me.notes === null && !env._log.some((q) => /m\.message/.test(q)), JSON.stringify({ n: me.notes }));
  }
  delete env.MEMBER_KARTE_NOTES;
  const me = await call('U_C1', 'c_myKarte', {});
  ok('17-2 ★応答のどこにも「お客様へ」の文・次回までに・担当名の枚が無い（体・目標・契約はいつもどおり）', !/"message"|"todo"|直しました|水を2L/.test(JSON.stringify(me)) && me.body && me.goal, JSON.stringify(me).slice(0, 300));
  const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
  ok('17-3 ★トレーナーの「お客様の見え方」も notes は null（食い違わない・I-M7）', pv.status === 200 && pv.notes === null);
  env.MEMBER_KARTE_NOTES = 'on';
  const on = await call('U_C1', 'c_myKarte', {});
  ok('17-4 厳密に "on" のときだけ notes が載る', on.status === 200 && Array.isArray(on.notes) && on.notes.length >= 1);
}

// ================= 17b. 「お客様へ」は書いた時刻が MEMBER_SET_NOTE_SINCE 以後の枚だけ（I-M10・2026-12-17 オーナー了承） =================
{
  env.MEMBER_KARTE = 'on'; env.MEMBER_KARTE_NOTES = 'on';
  const saveSince = env.MEMBER_SET_NOTE_SINCE;
  //   見えている枚（文あり）から選ぶ（消した回に付いた枚は元から出ない＝前提を混ぜない）
  env.MEMBER_SET_NOTE_SINCE = '2026-01-01T00:00+09:00';
  const vis = ((await call('U_T1', 'k_memberPreview', { customerId: 'C1' })).notes || []).filter((n) => n.message).map((n) => n.mnoteId);
  const rows0 = d.prepare(`SELECT mnote_id, created_at, updated_at, message FROM karte_member_notes WHERE customer_id = 'C1' AND deleted_at IS NULL ORDER BY mnote_id`).all().map((r) => Object.assign({}, r)).filter((r) => vis.includes(r.mnote_id));
  const S = Date.UTC(2026, 11, 16, 15, 0, 0);   // 2026-12-17T00:00+09:00
  env.MEMBER_SET_NOTE_SINCE = '2026-12-17T00:00+09:00';
  const [nA, nB, nC] = rows0;
  //   A＝SINCE ちょうどに書いた・B＝1ms 前に書いた・C＝前に書いて後で直した（updated_at は後）
  const setT = d.prepare(`UPDATE karte_member_notes SET created_at = ?, updated_at = ? WHERE mnote_id = ?`);
  for (const r of rows0) setT.run(S - 86400000, S - 86400000, r.mnote_id);
  if (nA) setT.run(S, S, nA.mnote_id);
  if (nB) setT.run(S - 1, S - 1, nB.mnote_id);
  if (nC) setT.run(S - 5000, S + 5000, nC.mnote_id);
  const me = await call('U_C1', 'c_myKarte', {});
  const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
  const ids = (pv.notes || []).map((n) => n.mnoteId);
  ok('17b-0 前提：C1 に文のある枚が3枚以上', rows0.length >= 3, String(rows0.length));
  ok('17b-1 ★SINCE 以後に書いた枚は出る・前に書いた枚は出ない（会員本人）', me.status === 200 && Array.isArray(me.notes) && me.notes.length === 1 && me.notes[0].message === nA.message.trim(), JSON.stringify(me.notes));
  ok('17b-2 ★お客様の見え方も同じ枚だけ（I-M7）', pv.status === 200 && ids.length === 1 && ids[0] === nA.mnote_id, JSON.stringify(ids));
  ok('17b-3 ★前に書いて後で直した枚（updated_at が後）は出ない', !ids.includes(nC.mnote_id) && !ids.includes(nB.mnote_id));
  for (const [nm, v] of [['未設定', undefined], ['空', ''], ['形が違う', '2026-12-17 00:00'], ['実在しない日', '2026-02-30T00:00+09:00']]) {
    if (v === undefined) delete env.MEMBER_SET_NOTE_SINCE; else env.MEMBER_SET_NOTE_SINCE = v;
    env._log = [];
    const m2 = await call('U_C1', 'c_myKarte', {});
    const p2 = await call('U_T1', 'k_memberPreview', { customerId: 'C1' });
    ok(`17b-4 ★SINCE が${nm}なら1枚も出さない（会員・見え方とも・本文を読む SQL を出さない）`, m2.status === 200 && Array.isArray(m2.notes) && m2.notes.length === 0 && p2.status === 200 && Array.isArray(p2.notes) && p2.notes.length === 0 && !env._log.some((q) => /\bmessage\b|todo_json/.test(q) && /karte_member_notes/.test(q)), JSON.stringify({ m: m2.notes, p: p2.notes }));   // 関門② 軽：本文（message・todo_json）を読む文を出さない
  }
  for (const r of rows0) setT.run(r.created_at, r.updated_at, r.mnote_id);
  env.MEMBER_SET_NOTE_SINCE = saveSince;
}

// ================= 18. 体重の出所：店舗／ご自身（2026-12-01 オーナー決定・線を2本に） =================
//   規則（body-series.js sourceTag・MealAi.js 1327 と同じ）：測定元に 'inbody' を含めば店舗、それ以外はご自身
{
  env.MEMBER_KARTE = 'on';
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('C4', '見本四', 'U_C4', 'T1', 1, 1)`);
  fresh();
  const ins = d.prepare(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, origin_key, sheet_order, weight_kg, body_fat_pct, skeletal_muscle_kg, created_at, updated_at)
    VALUES ('C4', ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`);
  ins.run(dayOffset(-40), 'inbody570', 'sheet', 'fzV:body_log:40', 1, 75, 30, 27);        // シートの「inbody を含む文字」＝店舗
  ins.run(dayOffset(-35), 'self', 'sheet', 'fzV:body_log:41', 2, 74.6, null, null);         // シートの自己申告＝ご自身
  ins.run(dayOffset(-20), '', 'sheet', 'fzV:body_log:42', 3, 74.1, null, null);             // 測定元が空＝ご自身（店舗に倒さない・既存の規則）
  ins.run(dayOffset(-10), 'trainer:inbody', 'd1', null, null, 73.2, 28.5, 27.4);            // トレーナーの入力＝店舗
  ins.run(dayOffset(-10), 'self', 'd1', null, null, 73.8, null, null);                      // 同じ日に公式 LINE（後に書かれた＝混ぜた値はこちら）
  ins.run(dayOffset(-3), 'self', 'd1', null, null, 72.9, null, null);                       // 公式 LINE だけの日
  ins.run(dayOffset(-3), 'self', 'd1', null, null, 72.7, null, null);                       // 同じ日・同じ出所が2つ＝後勝ち
  const me = await call('U_C4', 'c_myKarte', {});
  const b = me.body || {};
  const at = (dd) => (b.series || []).find((x) => x.date === dd) || {};
  ok('18-1 ★出所の振り分け：inbody570（シート）・trainer:inbody は店舗、self・空はご自身',
     at(dayOffset(-40)).weightStore === 75 && at(dayOffset(-40)).weightSelf === null
     && at(dayOffset(-35)).weightSelf === 74.6 && at(dayOffset(-35)).weightStore === null
     && at(dayOffset(-20)).weightSelf === 74.1 && at(dayOffset(-20)).weightStore === null, JSON.stringify(b.series));
  const both = at(dayOffset(-10));
  ok('18-2 ★同じ日に両方：店舗 73.2・ご自身 73.8 を別々に持つ・混ぜた値（weight）は今までどおり後勝ち＝73.8・その出所は self',
     both.weightStore === 73.2 && both.weightSelf === 73.8 && both.weight === 73.8 && both.weightSource === 'self' && both.fat === 28.5 && both.muscle === 27.4, JSON.stringify(both));
  const selfOnly = at(dayOffset(-3));
  ok('18-3 ★片方だけの日：ご自身だけ（同じ出所が2つなら後勝ち 72.7）・店舗は null', selfOnly.weightSelf === 72.7 && selfOnly.weightStore === null && selfOnly.weight === 72.7 && selfOnly.weightSource === 'self', JSON.stringify(selfOnly));
  ok('18-4 ★店舗だけの日：weightSource は store・weight と weightStore は同じ', at(dayOffset(-40)).weightSource === 'store' && at(dayOffset(-40)).weight === 75);
  ok('18-5 ★互換：混ぜた weight の並びは今までと同じ（日ごと1点）', (b.series || []).map((x) => x.weight).join(',') === '75,74.6,74.1,73.8,72.7', JSON.stringify((b.series || []).map((x) => x.weight)));
  ok('18-6 ★どの点も weight が在れば weightSource が指す側の値と一致する（取り違えの検出）',
     (b.series || []).every((x) => x.weight == null || (x.weightSource === 'store' ? x.weightStore === x.weight : x.weightSelf === x.weight)));
  const rc = b.recent || [];
  ok('18-7 ★最近の記録は日×出所の行（同じ日に両方なら2行・店舗が先）・新しい→古い',
     JSON.stringify(rc.map((r) => [r.date, r.source, r.weight])) === JSON.stringify([[dayOffset(-3), 'self', 72.7], [dayOffset(-10), 'store', 73.2], [dayOffset(-10), 'self', 73.8], [dayOffset(-20), 'self', 74.1], [dayOffset(-35), 'self', 74.6], [dayOffset(-40), 'store', 75]]), JSON.stringify(rc));
  ok('18-8 ★体脂肪率・骨格筋量は店舗の行に付く（ご自身の行に店舗の値を混ぜない）', rc[1].fat === 28.5 && rc[1].muscle === 27.4 && rc[2].fat === null && rc[2].muscle === null, JSON.stringify(rc.slice(1, 3)));
  ok('18-9 最新はご自身の 72.7（weightSource=self）・前回は混ぜた 73.8', b.latest && b.latest.weight === 72.7 && b.latest.weightSource === 'self' && b.prev && b.prev.weight === 73.8);
  ok('18-10 ★測定元の文字そのものは返さない', !/inbody570|trainer:inbody|source_raw/.test(JSON.stringify(me)));
  const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C4' });
  ok('18-11 ★お客様の見え方も同じ体の記録（食い違わない・I-M7）', pv.status === 200 && JSON.stringify(pv.body) === JSON.stringify(b), JSON.stringify(pv.body).slice(0, 200));
  //   体重の無い店舗の行（体脂肪率だけ）は weightStore を作らない
  ins.run(dayOffset(-1), 'inbody', 'd1', null, null, null, 27.9, null);
  const me2 = await call('U_C4', 'c_myKarte', {});
  const f1 = (me2.body.series || []).find((x) => x.date === dayOffset(-1)) || {};
  ok('18-12 体脂肪率だけの店舗の日：weight・weightStore・weightSelf・weightSource は null・最近の記録は店舗の行', f1.weight === null && f1.weightStore === null && f1.weightSelf === null && f1.weightSource === null && f1.fat === 27.9
     && me2.body.recent[0].source === 'store' && me2.body.recent[0].weight === null, JSON.stringify(f1));
}

// ================= 19. 担当（2026-12-03 オーナー「記録者の名前を載せて」）：回を最初に保存したトレーナーの表示名・ID は返さない =================
{
  env.MEMBER_KARTE = 'on';
  env._log = [];
  const me = await call('U_C1', 'c_myKarte', {});
  const s = JSON.stringify(me);
  ok('19-1 ★各回に trainerName＝回の author_trainer_id（T1）の名簿の表示名', me.training.sessions.length >= 2 && me.training.sessions.every((x) => x.trainerName === '一郎'), JSON.stringify(me.training.sessions.map((x) => x.trainerName)));
  ok('19-2 ★作成者の ID・列名を返さない（名前だけ）', !/"T1"|"T2"|"OWN"|author|trainer_id|trainerId/.test(s), s.slice(0, 300));
  const trQ = env._log.filter((q) => /FROM karte_tr_sessions s\s+LEFT JOIN trainers/.test(q));
  const byId = env._log.filter((q) => /FROM trainers WHERE trainer_id = \?/.test(q) && !/OR name/.test(q));
  ok('19-3 ★名前は回の一覧と同じ1本の文で引く（回ごとに名簿を問い合わせない）', trQ.length === 1 && byId.length === 0, JSON.stringify(env._log.filter((q) => /trainers/.test(q))));
  //   名簿に無い人（辞めたトレーナー等）＝null（推測で埋めない・会員の画面は出さない）
  const sid = tr2.sessionId;
  const orig = q1(env, `SELECT author_trainer_id a FROM karte_tr_sessions WHERE session_id = ?`, sid).a;
  d.prepare(`UPDATE karte_tr_sessions SET author_trainer_id = 'TX' WHERE session_id = ?`).run(sid);
  const me2 = await call('U_C1', 'c_myKarte', {});
  const x2 = me2.training.sessions.find((x) => x.date === dayOffset(-2));
  ok('19-4 ★名簿に当たらなければ trainerName は null（ID の文字をそのまま出さない）', x2 && x2.trainerName === null && !JSON.stringify(me2).includes('TX'), JSON.stringify(x2));
  d.prepare(`UPDATE karte_tr_sessions SET author_trainer_id = ? WHERE session_id = ?`).run(orig, sid);
  //   他の会員の回の担当（T2＝二郎）は C1 に出ない
  ok('19-5 他の会員の回の担当は混ざらない', !JSON.stringify(me).includes('二郎'));
  const p1 = await call('U_T2', 'k_memberPreview', { customerId: 'C1' });
  ok('19-6 ★お客様の見え方も同じ trainerName（同じ組み立て関数）', JSON.stringify(p1.training.sessions.map((x) => x.trainerName)) === JSON.stringify(me.training.sessions.map((x) => x.trainerName)));
}

// ================= 20. 除脂肪体重（2026-12-24 オーナー要望）：同じ日・同じ出所の体重と体脂肪率が両方あるときだけ・計算は lbmOf の1か所 =================
//   トレーナーの k_body（rows の lbm）と会員の c_myKarte／k_memberPreview（MEMBER_KARTE_LBM が on のときだけ）が同じ synthesizeBody を通る
{
  ok('20-1 ★lbmOf：体脂肪率は % の数（70kg・20% → 56.0）・小数第1位（68.4kg・22.5% → 53.0）', lbmOf(70, 20) === 56 && lbmOf(68.4, 22.5) === 53 && lbmOf(67.5, 21) === 53.3, [lbmOf(70, 20), lbmOf(68.4, 22.5), lbmOf(67.5, 21)].join(','));
  ok('20-2 ★lbmOf：0〜1 の割合の形（0.2）・範囲の外（2・61）・片方が無い・数でない＝null（推測で埋めない）',
     [lbmOf(70, 0.2), lbmOf(70, 2), lbmOf(70, 61), lbmOf(null, 20), lbmOf(70, null), lbmOf(0, 20), lbmOf('x', 20), lbmOf(70, NaN)].every((v) => v === null));
  env.MEMBER_KARTE = 'on';
  d.exec(`INSERT INTO customers (customer_id, name, line_user_id, default_trainer_id, created_at, updated_at) VALUES ('C5', '見本五', 'U_C5', 'T1', 1, 1)`);
  fresh();
  const ins = d.prepare(`INSERT INTO body_measurements (customer_id, measured_date, source_raw, origin, origin_key, sheet_order, weight_kg, body_fat_pct, created_at, updated_at)
    VALUES ('C5', ?, ?, ?, ?, ?, ?, ?, 1, 1)`);
  const D = { a: dayOffset(-30), b: dayOffset(-25), c: dayOffset(-20), e: dayOffset(-15), f: dayOffset(-10), g: dayOffset(-5) };
  ins.run(D.a, 'inbody570', 'sheet', 'fzV:body_log:50', 1, 70, 20);          // 店舗で両方 → 56.0（店舗）
  ins.run(D.b, 'trainer:inbody', 'd1', null, null, 69, null);               // 店舗の体重だけ
  ins.run(D.b, 'self', 'd1', null, null, null, 25);                         //   ＋ご自身の体脂肪率だけ＝出所をまたぐ → 出さない
  ins.run(D.c, 'self', 'd1', null, null, 68.4, 22.5);                       // ご自身で両方 → 53.0（ご自身）
  ins.run(D.e, 'self', 'd1', null, null, 68, null);                         // 体重だけ → 出さない
  ins.run(D.f, 'trainer:inbody', 'd1', null, null, 67.5, 21);               // 両方の出所で出せる日 → 店舗 53.3
  ins.run(D.f, 'self', 'd1', null, null, 68, 24);                           //   （混ぜた体重・体脂肪率はこちらが後勝ち）
  ins.run(D.g, 'self', 'd1', null, null, 67, 20);                           // 同じ出所の後勝ち：体脂肪率は後の 22 → 52.3
  ins.run(D.g, 'self', 'd1', null, null, null, 22);
  const EXP = { [D.a]: [56, 'i'], [D.c]: [53, 's'], [D.f]: [53.3, 'i'], [D.g]: [52.3, 's'] };
  const okRows = (rows, get, src) => [D.a, D.b, D.c, D.e, D.f, D.g].every((dd) => { const r = rows.find((x) => x.date === dd || x.d === dd) || {}; const e = EXP[dd]; return e ? (get(r) === e[0] && src(r) === e[1]) : (get(r) == null); });
  //   トレーナーのカルテ（入口から）
  const kb = await call('U_T1', 'k_body', { customerId: 'C5' });
  const kr = kb.rows || [];
  ok('20-3 ★k_body：同じ日・同じ出所で両方ある日だけ lbm（店舗 56.0／ご自身 53.0・52.3／両方なら店舗 53.3）', kb.success && kb.ready && okRows(kr, (r) => r.lbm, (r) => r.s && r.s.lbm), JSON.stringify(kr.map((r) => [r.d, r.lbm, r.s && r.s.lbm])));
  const kB = kr.find((r) => r.d === D.b) || {};
  ok('20-4 ★出所をまたぐ組み合わせ（店舗の体重×ご自身の体脂肪率）は混ぜない：lbm は無い（混ぜた体重・体脂肪率は在る）', kB.w === 69 && kB.pbf === 25 && kB.lbm === undefined, JSON.stringify(kB));
  ok('20-5 片方だけの日（体重だけ）は lbm が無い', (kr.find((r) => r.d === D.e) || {}).lbm === undefined);
  //   会員のカルテ：既定（書かない）・on 以外は鍵ごと無い
  for (const v of [undefined, 'off', 'ON', ' on']) {
    if (v === undefined) delete env.MEMBER_KARTE_LBM; else env.MEMBER_KARTE_LBM = v;
    const me = await call('U_C5', 'c_myKarte', {});
    const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C5' });
    ok(`20-6 ★MEMBER_KARTE_LBM が ${JSON.stringify(v)} なら会員にも見え方にも lbm を載せない`, me.status === 200 && pv.status === 200 && !/lbm/i.test(JSON.stringify(me.body)) && !/lbm/i.test(JSON.stringify(pv.body)) && (me.body.series || []).length === 6, JSON.stringify(me.body).slice(0, 200));
  }
  env.MEMBER_KARTE_LBM = 'on';
  const me = await call('U_C5', 'c_myKarte', {});
  const b = me.body || {};
  const SRC = { i: 'store', s: 'self' };
  ok('20-7 ★on：series の lbm／lbmSource はトレーナーの k_body と同じ値（同じ関数）', okRows(b.series || [], (r) => r.lbm, (r) => ({ store: 'i', self: 's' })[r.lbmSource]), JSON.stringify((b.series || []).map((r) => [r.date, r.lbm, r.lbmSource])));
  ok('20-8 ★on：材料の無い日は lbm も lbmSource も null（鍵はある）', (b.series || []).filter((r) => r.date === D.b || r.date === D.e).every((r) => r.lbm === null && r.lbmSource === null && 'lbm' in r));
  ok('20-9 on：最新（latest）は 52.3（ご自身）・前回（prev）は店舗の 53.3', b.latest && b.latest.lbm === 52.3 && b.latest.lbmSource === 'self' && b.prev && b.prev.lbm === 53.3 && b.prev.lbmSource === 'store', JSON.stringify([b.latest, b.prev]));
  const rcF = (b.recent || []).filter((r) => r.date === D.f);
  ok('20-10 on：最近の記録は出所の行ごとにその出所の値（店舗 53.3・ご自身 51.7＝68×0.76）', rcF.length === 2 && rcF[0].source === 'store' && rcF[0].lbm === 53.3 && rcF[1].source === 'self' && rcF[1].lbm === 51.7, JSON.stringify(rcF));
  const pv = await call('U_T1', 'k_memberPreview', { customerId: 'C5' });
  ok('20-11 ★on：お客様の見え方も同じ体の記録（I-M7）', pv.status === 200 && JSON.stringify(pv.body) === JSON.stringify(b));
  ok('20-12 synthesizeBody を直接：sheet と d1 の後勝ちの順（d1 が後）でも出所ごと', (() => { const r = synthesizeBody([
    { id: 2, origin: 'd1', source_raw: 'self', measured_date: '2026-01-01', weight_kg: null, body_fat_pct: 30 },
    { origin: 'sheet', sheet_order: 1, source_raw: 'self', measured_date: '2026-01-01', weight_kg: 60, body_fat_pct: 20 }])[0]; return r.lbm === 42 && r.s.lbm === 's'; })());
  delete env.MEMBER_KARTE_LBM;
}

console.log(`\n${fail ? '❌' : '✅'} 会員画面 C2（入口から） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
