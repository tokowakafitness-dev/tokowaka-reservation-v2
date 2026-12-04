// 設計81 記録の画面は「一覧 ⇄ 種目のページ」。検査から種目のページを開く小道具（カードを押す＝本番の入口）
//   name：種目名（文字）・何番目（数・0 から）・省略＝1つ目
export const pgRoot = (w) => w.document.getElementById('karteRoot');
export const cards = (w) => [...pgRoot(w).querySelectorAll('button.k-excard')];
export function openEx(w, name) {
  const cs = cards(w);
  const b = name == null ? cs[0] : (typeof name === 'number' ? cs[name] : cs.find((c) => (c.querySelector('.k-exname') || {}).textContent === name));
  if (!b) throw new Error('openEx: 種目のカードが無い ' + name + '（' + cs.map((c) => c.querySelector('.k-exname').textContent).join('・') + '）');
  b.click();
  return b;
}
export const onPage = (w) => !!pgRoot(w).querySelector('.k-trform.k-pgmode .k-expage .k-pghead');
export const pageName = (w) => { const n = pgRoot(w).querySelector('.k-expage .k-pgname'); return n ? n.textContent : null; };
export function backToList(w) { const b = pgRoot(w).querySelector('.k-expage .k-pgback'); if (b) b.click(); }
//   全部の種目のページを順に開き、sel に当たる要素の写し（cloneNode）を集める。終わったら一覧に戻す（「どこかの種目に印がある」を確かめる）
//   ★戻るは history.back（popstate は後から届く）＝届くまで待ってから次を押す（届く前の押下は本番でも積まない）
export const waitPop = () => new Promise((r) => setTimeout(r, 30));
export async function collectPages(w, sel) {
  const out = [], n = cards(w).length;
  for (let i = 0; i < n; i++) { openEx(w, i); out.push(...[...pgRoot(w).querySelectorAll('.k-expage ' + sel)].map((x) => x.cloneNode(true))); backToList(w); await waitPop(); }
  return out;
}
//   アコーディオンの頃の検査は「開いている種目＝最後の種目」の欄を触っていた（直す画面・下書きの openEi 無しは最後を開いた）。
//   欄が見つからなければ最後の種目のページを開いてから探す（同じ種目の同じ欄を触る）
export function inputOf(w, label) {
  const q = () => pgRoot(w).querySelector('input[aria-label="' + label + '"]');
  let i = q(); if (i) return i;
  const cs = cards(w); if (cs.length) { cs[cs.length - 1].click(); i = q(); }
  return i;
}
