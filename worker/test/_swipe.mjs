// 左へ滑らせて消す（設計79）を jsdom で指の動き（pointer）として起こす小道具。
//   2026-12-03 オーナー：［外す］と ✎ の「このセットを消す」を外した＝消すのはこの操作だけ。各検査が同じ動きを使う
//   x は画面の左からの位置（端 20px を避けるため既定は 300）
export function pe(w, el0, type, x, y) {
  const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(ev, 'pointerId', { value: 7 });
  el0.dispatchEvent(ev);
  return ev;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function swipeLeft(w, el0, settle) {
  if (!el0) throw new Error('swipeLeft: 滑らせる行が無い');
  pe(w, el0, 'pointerdown', 300, 100);
  pe(w, el0, 'pointermove', 200, 100);
  el0.dispatchEvent(new w.Event('touchmove', { bubbles: true, cancelable: true }));
  pe(w, el0, 'pointermove', 100, 100);
  pe(w, el0, 'pointerup', 100, 100);
  await wait(400); if (settle) await settle();   // 消すまで 0.17 秒・離した直後の click を捨てる窓 0.35 秒の後
}
//   種目（記録の画面の一覧のカードの包み [data-ei]。一覧が先に並ぶので最初に当たる）・セット（その中の .k-setsw[data-si]）
export const exRow = (root, ei) => root.querySelector('.k-trform [data-ei="' + ei + '"]') || root.querySelector('[data-ei="' + ei + '"]');
//   設計81：セットは種目のページの中（.k-expage の .k-setsw が data-ei・data-si を持つ）。ページが ei を開いていなければ無い
export const setRow = (root, ei, si) => root.querySelector('.k-expage .k-setsw[data-ei="' + ei + '"][data-si="' + si + '"]') || (() => { const r = exRow(root, ei); return r && r.querySelector('.k-setsw[data-si="' + si + '"]'); })();
