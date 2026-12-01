// 設計75 の検査の見本の契約行（架空の値だけ）。*.test.js ではない＝run-all は直接走らせない
export const HEADERS = ['タイムスタンプ', 'お客様名', '種別', '担当トレーナー', '報酬割合', 'コース', 'チケット枚数', '入会金', '頻度/月', '単価',
  '開始日', '契約終了日', 'お支払い方法', '残数方式', '繰越率', '電話'];
export const COLS = { name: 1, type: 2, trainer: 3, reward: 4, course: 5, ticket: 6, freq: 8, ticketPrice: 9, start: 10, end: 11, method: 13, carry: 14, carryCap: -1, phone: 15, custId: -1, packId: -1, normalPrice: -1 };
export function row(o) {
  const r = new Array(HEADERS.length).fill('');
  r[1] = 'テスト 太郎'; r[2] = o.type || '通常'; r[5] = o.course || ''; r[6] = o.ticket ?? ''; r[7] = o.join ?? ''; r[8] = o.freq ?? '';
  r[9] = o.price ?? ''; r[12] = o.pay ?? 'カード継続'; r[13] = o.method || '月額';
  return r;
}
