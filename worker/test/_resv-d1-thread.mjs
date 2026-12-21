// 設計69 S2 の検査の土台：本物の SQLite（schema.sql＋全 migration）と Worker の入口を別のスレッドで持つ。
//   GAS の UrlFetchApp.fetch は同期なので、主スレッドは Atomics.wait で応答を待つ（_resv-bridge.mjs）。
//   ★*.test.js ではない（run-all は直接走らせない）
import { parentPort, workerData } from 'node:worker_threads';
import { makeEnv } from './karte-sqlite-env.mjs';
import worker from '../src/index.js';

const env = makeEnv();
env.SHARED_SECRET = 'test-secret';
Object.assign(env, workerData.vars || {});
const flag = new Int32Array(workerData.sab, 0, 2);
const data = new Uint8Array(workerData.sab, 8);
const logs = [];
const origErr = console.error, origWarn = console.warn, origLog = console.log;
console.error = (...a) => logs.push(a.map(String).join(' '));
console.warn = (...a) => logs.push(a.map(String).join(' '));

function reply(obj) {
  const b = new TextEncoder().encode(JSON.stringify(obj));
  if (b.length > data.length) throw new Error('bridge buffer too small');
  data.set(b);
  flag[1] = b.length;
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}
parentPort.on('message', async (m) => {
  try {
    if (m.op === 'fetch') {
      const res = await worker.fetch(new Request('https://w.example' + m.path, {
        method: m.method || 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, m.headers || {}),
        body: m.method === 'GET' ? undefined : m.body }), env, { waitUntil() {} });
      reply({ status: res.status, text: await res.text(), hasCors: res.headers.has('Access-Control-Allow-Origin') });
    } else if (m.op === 'sql') {
      const st = env._db.prepare(m.q);
      reply({ rows: m.run ? [Object.assign({}, st.run(...(m.args || [])))] : st.all(...(m.args || [])).map((r) => Object.assign({}, r)) });
    } else if (m.op === 'exec') { env._db.exec(m.q); reply({ ok: true }); }
    else if (m.op === 'logs') reply({ logs: logs.splice(0) });
    else if (m.op === 'env') { Object.assign(env, m.vars || {}); reply({ ok: true }); }
    else if (m.op === 'seedS3') { (await import('./_resv-s3-fixture.mjs')).seedS3(env); reply({ ok: true }); }   // 設計105 S3 の GAS の検査（会員3人・truth=d1）
  } catch (e) { reply({ error: String(e && e.message) }); }
});
parentPort.postMessage('ready');
