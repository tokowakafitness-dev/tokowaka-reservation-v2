// 設計80 種目を足す（全画面のシート・案B）を検査から操作する小道具。2026-12-03：複数選んで［選んだ種目を足す］はやめた＝押したら足す
//   続けて足すを ON にしてから押すと、開いたまま足していける（［完了］で閉じる）
export const addSheet = (root) => root.querySelector('.k-addsheet');
const vis = (b) => b && b.style.display !== 'none';
export async function openAdd(root, settle) {
  const b = [...root.querySelectorAll('button.k-addopen, button.k-manualgo')].find(vis);
  if (!b) throw new Error('openAdd: ［＋ 種目を足す］／［手動で入れる］が無い');
  b.click(); if (settle) await settle();
  return addSheet(root);
}
export async function setCont(w, root, on, settle) {
  const cb = addSheet(root).querySelector('input.k-addcont'); cb.checked = !!on; cb.dispatchEvent(new w.Event('change')); if (settle) await settle();
}
//   大きなボタン（タブを順に見て探す）
export async function findBig(root, name, settle) {
  const sh = addSheet(root);
  const f = () => [...sh.querySelectorAll('button.k-addbig')].find((b) => b.getAttribute('data-name') === name);
  let b = f(); if (b) return b;
  for (const t of [...sh.querySelectorAll('button.k-addtab')].map((x) => x.getAttribute('data-tab'))) {
    sh.querySelector('button.k-addtab[data-tab="' + t + '"]').click(); if (settle) await settle();
    b = f(); if (b) return b;
  }
  return undefined;
}
export async function search(w, root, text, settle) {
  const q = addSheet(root).querySelector('input[aria-label="種目を探す"]');
  q.dispatchEvent(new w.Event('focus')); if (settle) await settle();
  q.value = text; q.dispatchEvent(new w.Event('input')); if (settle) await settle();
  return [...addSheet(root).querySelectorAll('.k-sugline button.k-sugrow')];
}
export const rowNamed = (root, name) => [...addSheet(root).querySelectorAll('.k-sugline button.k-sugrow:not(.k-sugnew)')].find((b) => (b.querySelector('.k-sugname') || {}).textContent === name);
//   名前で足す（大きなボタン→無ければ検索の候補）。続けて足す ON のときはシートが開いたまま
export async function addByName(w, root, name, settle) {
  if (!addSheet(root)) await openAdd(root, settle);
  let b = await findBig(root, name, settle);
  if (!b) { await search(w, root, name, settle); b = rowNamed(root, name); }
  if (!b) throw new Error('addByName: 「' + name + '」が見つからない');
  b.click(); if (settle) await settle();
}
export async function done(root, settle) { const d = addSheet(root) && addSheet(root).querySelector('.k-adddone'); if (d && d.style.display !== 'none') d.click(); else if (addSheet(root)) addSheet(root).querySelector('.k-addx').click(); if (settle) await settle(); }
