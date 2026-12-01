// LINE ID の印（設計72 改訂16・22・段C）・2026-12-01
//   LINE ID そのものを D1 の新しい行に置かないため、HMAC にして比べる（I-LW8）。
//   鍵：LINE_CHANNEL_SECRET から HKDF-SHA256（salt＝空・info＝line-body-mac-v1・32バイト）。二度押しの鍵（line-body-once-v1）とは info を変える
//   ★LINE ID は 33字のランダム＝この印から戻せない。印は D1 の中だけで使い、応答・console に出さない
const enc = (s) => new TextEncoder().encode(s);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function macKey(env) {
  const base = await crypto.subtle.importKey('raw', enc(String(env.LINE_CHANNEL_SECRET)), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc('line-body-mac-v1') }, base, 256);
  return crypto.subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
/** LINE ID の印（小文字16進64桁）。鍵が無い・LINE ID が空なら ''（＝比べられない） */
export async function lineMac(env, lineUserId) {
  if (!env || !env.LINE_CHANNEL_SECRET || !lineUserId) return '';
  return hex(await crypto.subtle.sign('HMAC', await macKey(env), enc(String(lineUserId))));
}
