// GAS の元のコード（同期）から、Worker の bodyWrite／bodyLive（非同期）を同期で呼ぶための補助（設計72 W4）
//   別のスレッドが同じ SQLite のファイルを開いて処理し、結果を共有メモリに書く。呼ぶ側は Atomics.wait で待つ
//   ★*.test.js ではない
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const SIZE = 1 << 20;

if (!isMainThread && workerData && workerData.__lineSyncBody) {
  const { DatabaseSync } = await import('node:sqlite');
  const { makeEnv } = await import('./_line-harness.mjs');
  const { bodyWrite, bodyLive } = await import('../src/routes/body.js');
  const db = new DatabaseSync(workerData.file);
  const env = makeEnv({ db, noSchema: true });
  const i32 = new Int32Array(workerData.sab, 0, 2);
  const u8 = new Uint8Array(workerData.sab, 8);
  parentPort.on('message', async ({ path, payload }) => {
    let out;
    try {
      if (path === '/body/write') out = (await bodyWrite(env, payload)).body;
      else out = await bodyLive(env, payload.customerId, payload.days);
    } catch (e) { out = { ok: false, code: 'THREW' }; }
    const bytes = new TextEncoder().encode(JSON.stringify(out));
    u8.set(bytes.subarray(0, SIZE - 8));
    i32[1] = bytes.length;
    Atomics.store(i32, 0, 1);
    Atomics.notify(i32, 0);
  });
}

export function makeSyncBody(file) {
  const sab = new SharedArrayBuffer(SIZE);
  const i32 = new Int32Array(sab, 0, 2);
  const u8 = new Uint8Array(sab, 8);
  const w = new Worker(fileURLToPath(import.meta.url), { workerData: { __lineSyncBody: true, file, sab } });
  w.unref();
  const call = (path, payload) => {
    Atomics.store(i32, 0, 0);
    w.postMessage({ path, payload: JSON.parse(JSON.stringify(payload)) });
    const r = Atomics.wait(i32, 0, 0, 20000);
    if (r === 'timed-out') throw new Error('sync body timed out');
    return JSON.parse(new TextDecoder().decode(u8.slice(0, i32[1])));
  };
  call.close = () => w.terminate();
  return call;
}
