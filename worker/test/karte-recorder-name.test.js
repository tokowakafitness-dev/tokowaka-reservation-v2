// 記録者の表示名（2026-12-04 本番の不具合「トレーナーのカルテの記録者がすべて『トレーナー』」）を、本物の SQLite に全 migration を流し、入口（index.js）から通す
//   実行: node worker/test/karte-recorder-name.test.js
//   ★原因：画面の名簿（state._allTrainers）はカルテを開いた時点で読まれていない。表示名はサーバーが author_name で返す
//   ★画面側（名簿を読んでいない状態で名前が出る）は liff-karte-recorder.test.js の R5
//   ★名前・ID は架空の値だけ
import { setup, jstDay } from './karte-sqlite-env.mjs';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

const { d, call } = setup();
const NOW = Date.now();
const day = (k) => jstDay(NOW - k * 86400000);
//   回：t2 が記録・t1 が記録・名簿に無い人（TX）・空。会員 C1 の担当は t1
const S = [['S1', day(1), 't2', 4], ['S2', day(2), 't1', 3], ['S3', day(3), 'TX', 2], ['S4', day(4), '', 1]];
for (const [sid, dt, a, cr] of S) d.prepare(`INSERT INTO karte_tr_sessions (session_id, customer_id, session_date, author_trainer_id, rev, created_at) VALUES (?, 'C1', ?, ?, 1, ?)`).run(sid, dt, a, cr);
const N = [['N1', day(1), 't2', 4], ['N2', day(2), 't1', 3], ['N3', day(3), 'TX', 2]];
for (const [id, dt, a, cr] of N) d.prepare(`INSERT INTO karte_notes (note_id, customer_id, session_date, body, author_trainer_id, rev, created_at) VALUES (?, 'C1', ?, '見本のメモ', ?, 1, ?)`).run(id, dt, a, cr);
const by = (arr, key) => Object.fromEntries((arr || []).map((x) => [x[key], x.author_name]));

// ================= N1 k_training：各回に author_name（回の author_trainer_id の名簿の表示名） =================
{
  const r = await call('U_t1', 'k_training', { customerId: 'C1' });
  const m = by(r.sessions, 'session_id');
  ok('N1-1 前提：4回', r.status === 200 && (r.sessions || []).length === 4, JSON.stringify(r).slice(0, 300));
  ok('N1-2 ★author_name＝記録した人の表示名（会員の担当ではない）', m.S1 === '見本二郎' && m.S2 === '見本一郎', JSON.stringify(m));
  ok('N1-3 ★名簿に無い・空は null（ID の文字を名前に使わない）', m.S3 === null && m.S4 === null, JSON.stringify(m));
  ok('N1-4 author_trainer_id は今までどおり返す（直す・消すの判定に使う）', r.sessions.find((x) => x.session_id === 'S1').author_trainer_id === 't2');
  const one = await call('U_t1', 'k_training', { customerId: 'C1', sessionId: 'S1' });
  ok('N1-5 ★1件の読み直し（［編集］）にも author_name', one.status === 200 && one.extra && one.extra.author_name === '見本二郎', JSON.stringify(one).slice(0, 300));
  const ow = await call('U_OWN', 'k_training', { customerId: 'C1' });
  ok('N1-6 オーナーが開いても同じ名前', by(ow.sessions, 'session_id').S1 === '見本二郎');
}

// ================= N2 k_notes：各枚に author_name =================
{
  const r = await call('U_t1', 'k_notes', { customerId: 'C1' });
  const m = by(r.notes, 'note_id');
  ok('N2-1 ★指導の履歴の各枚に author_name・名簿に無ければ null', r.status === 200 && m.N1 === '見本二郎' && m.N2 === '見本一郎' && m.N3 === null, JSON.stringify(m));
}

// ================= N3 k_summary：直近の指導に author_name =================
{
  const r = await call('U_t1', 'k_summary', { customerId: 'C1', nextUnknownOk: true });
  ok('N3-1 ★直近の指導（lastNote）に author_name', r.status === 200 && r.lastNote && r.lastNote.note_id === 'N1' && r.lastNote.author_name === '見本二郎', JSON.stringify(r.lastNote));
}

// ================= N4 k_summary：担当（customers.default_trainer_id）の表示名 customer.trainerName（2026-12-04b） =================
{
  const r = await call('U_t1', 'k_summary', { customerId: 'C1', nextUnknownOk: true });
  ok('N4-1 ★担当の表示名（C1 の担当 t1＝見本一郎）・ID も今までどおり', r.customer && r.customer.trainerName === '見本一郎' && r.customer.trainerId === 't1', JSON.stringify(r.customer));
  const r3 = await call('U_OWN', 'k_summary', { customerId: 'C3', nextUnknownOk: true });
  ok('N4-2 担当なしは trainerName も null', r3.status === 200 && r3.customer.trainerId === null && r3.customer.trainerName === null, JSON.stringify(r3.customer));
  d.prepare(`UPDATE customers SET default_trainer_id = 'TX' WHERE customer_id = 'C3'`).run();
  const r4 = await call('U_OWN', 'k_summary', { customerId: 'C3', nextUnknownOk: true });
  ok('N4-3 ★名簿に無い担当は trainerName が null（ID の文字を名前に使わない）', r4.customer.trainerId === 'TX' && r4.customer.trainerName === null, JSON.stringify(r4.customer));
}

// ================= N5 k_safety：取り込んだ体の注意の書いた人の表示名 healthNotes[].byName =================
{
  d.prepare(`INSERT INTO karte_consent (customer_id, kind, state, changed_at, method, recorded_by) VALUES ('C1', 'health', 'agreed', 1, 'paper', 't1')`).run();
  d.prepare(`INSERT INTO karte_health_notes (hnote_id, customer_id, note_date, body, origin, created_by, created_at) VALUES ('H1', 'C1', ?, '見本の体の注意', 'import', 't2', 2), ('H2', 'C1', ?, '見本の体の注意二', 'import', 'TX', 1)`).run(day(1), day(2));
  const r = await call('U_t1', 'k_safety', { customerId: 'C1' });
  const m = Object.fromEntries((r.healthNotes || []).map((x) => [x.id, x]));
  ok('N5-1 ★byName＝書いた人の表示名・by は今までどおり（削除の判定に使う）', m.H1 && m.H1.byName === '見本二郎' && m.H1.by === 't2', JSON.stringify(r.healthNotes));
  ok('N5-2 名簿に無ければ byName は null', m.H2 && m.H2.byName === null, JSON.stringify(m.H2));
}

console.log(`\n${fail === 0 ? '✅' : '❌'} karte-recorder-name: ${pass} 合格 / ${fail} 不合格`);
process.exit(fail === 0 ? 0 : 1);
