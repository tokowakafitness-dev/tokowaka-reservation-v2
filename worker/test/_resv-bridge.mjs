// 設計69 S2 の検査の土台：主スレッドから同期で D1（別スレッド）を呼ぶ。GAS の vm から UrlFetchApp として使う
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
export async function startD1(vars) {
  const sab = new SharedArrayBuffer(8 + 16 * 1024 * 1024);
  const flag = new Int32Array(sab, 0, 2);
  const data = new Uint8Array(sab, 8);
  const w = new Worker(join(HERE, '_resv-d1-thread.mjs'), { workerData: { sab, vars } });
  await new Promise((res, rej) => { w.once('message', res); w.once('error', rej); });
  function call(msg) {
    Atomics.store(flag, 0, 0);
    w.postMessage(msg);
    const r = Atomics.wait(flag, 0, 0, 60000);
    if (r === 'timed-out') throw new Error('bridge timeout');
    const out = JSON.parse(new TextDecoder().decode(data.slice(0, flag[1])));
    if (out.error) throw new Error('thread: ' + out.error);
    return out;
  }
  const sent = [];
  return {
    sent,
    fetch(path, body, headers) {
      const b = typeof body === 'string' ? body : JSON.stringify(body);
      sent.push({ path, body: b });
      return call({ op: 'fetch', path, body: b, headers: Object.assign({ 'X-Ingest-Secret': 'test-secret' }, headers || {}) });
    },
    post(path, body, headers) { const r = this.fetch(path, body, headers); let j = null; try { j = JSON.parse(r.text); } catch (_) {} return Object.assign({ _status: r.status, _cors: r.hasCors }, j || {}); },
    q(sql, ...args) { return call({ op: 'sql', q: sql, args }).rows; },
    run(sql, ...args) { return call({ op: 'sql', q: sql, args, run: true }).rows[0]; },
    exec(sql) { return call({ op: 'exec', q: sql }); },
    logs() { return call({ op: 'logs' }).logs; },
    setEnv(vars) { return call({ op: 'env', vars }); },
    seedS3() { return call({ op: 'seedS3' }); },
    // GAS の UrlFetchApp の身代わり（同期）
    urlFetchApp() {
      const self = this;
      return { fetch(url, opt) {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '');
        const r = self.fetch(path, opt.payload, opt.headers);
        return { getResponseCode: () => r.status, getContentText: () => r.text };
      } };
    },
    close() { return w.terminate(); },
  };
}
