// 体重・体脂肪率の LINE の文面と入力カード（設計72 6-5）。純関数・通信なし
//   ★値（送る文の数・文・記録の値・前回比・タップの postback）は gas/MealAi.js の d1 の経路と同じ（I-LW5）。line-webhook.test.js W4 が GAS の元のコードと突き合わせる
//   ★見た目（色・形・日付の M/D・記録の返事のカード）は Worker だけの新しい版（2026-12-02 オーナー決定・会員ページの配色）。
//     記録の返事はカードにし、altText に今の文をそのまま入れる（通知の見出しで読める・W4 は altText を今の文と突き合わせる）
//   移植元：maParseWeight_・maParsePercent_・MA_TRIGGER・MA_C・maNumberGrid_・maInputBubble_・maAskFatBubble_・
//           maBuildWeightReply_・maWeightReplyFromLive_・maAvg_・maLogFat_（d1 の経路の文）・定型文

export const MA_TRIGGER = /^(体重|体重記録|たいじゅう|記録)$/;

//   会員ページ（liff/index.html の :root）と同じ色。LINE の中では常に明るく出る
export const MA_C = { navy: '#243b66', pale: '#edf2fb', border: '#dde3ea', line: '#e7ebf0',
  ink: '#1c2321', sub: '#5b6661', near: '#2f7d5b', away: '#8a6f5c', white: '#FFFFFF', headSub: '#FFFFFFD9' };

//   カルテ（会員ページ）の体組成のタブ
export const KARTE_BODY_URI = 'https://liff.line.me/2010827953-QgBQFzh9?tab=body';

//   定型文（MealAi.js の該当行と同じ）
export const TXT = {
  msgError: '記録できませんでした。少し時間をおいて、もう一度お送りください。',
  tapError: '記録できませんでした。もう一度お試しください。',
  needWeight: '先に体重を記録してください。',
  done: '記録しました。今日もおつかれさまでした。',
  manualF: '体脂肪率を数値で送ってください（例：19.9）',
  manualW: '体重を数値で送ってください（例：68.4）',
  badF: '体脂肪率として読み取れませんでした（3〜60の範囲の数値で送ってください）。\nやり直す場合は「体重」と送ってください。',
  badW: '体重として読み取れませんでした（20〜250の範囲の数値で送ってください）。\nやり直す場合は「体重」と送ってください。',
};

export function maParseWeight_(text) {
  const t = text.replace(/[０-９．，]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/,/g, '.').replace(/\s/g, '');
  const m = /^(\d{2,3}(?:\.\d{1,2})?)(?:kg|ｷﾛ|キロ)?$/i.exec(t);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (!(v >= 20 && v <= 250)) return null;
  return Math.round(v * 10) / 10;
}

export function maParsePercent_(text) {
  const t = String(text).replace(/[０-９．，％]/g, (c) => (c === '％' ? '%' : String.fromCharCode(c.charCodeAt(0) - 0xFEE0)))
    .replace(/,/g, '.').replace(/\s/g, '');
  const m = /^(\d{1,2}(?:\.\d{1,2})?)%?$/.exec(t);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (!(v >= 3 && v <= 60)) return null;
  return Math.round(v * 10) / 10;
}

export function maAvg_(arr) {
  if (!arr || arr.length < 4) return null;
  let s = 0; for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

export function textMsg(t) { return { type: 'text', text: t }; }
export function flexMsg(alt, bubble) { return { type: 'flex', altText: alt, contents: bubble }; }

//   yyyy-MM-dd → M/D（形が違えばそのまま）
export function md(d) {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(d));
  return m ? Number(m[1]) + '/' + Number(m[2]) : String(d);
}

//   カードの枠（白・枠線・角14px）。中身は子の箱（角で切り取られる）
function frame(contents, pad) {
  return {
    type: 'bubble', size: 'kilo',
    body: { type: 'box', layout: 'vertical', paddingAll: pad || '0px', backgroundColor: MA_C.white,
      borderWidth: '1px', borderColor: MA_C.border, cornerRadius: '14px', contents },
  };
}
function solidBtn(label, action, opt) {
  return { type: 'box', layout: 'vertical', flex: 1, height: '42px', justifyContent: 'center',
    backgroundColor: MA_C.navy, cornerRadius: '10px', ...(opt || {}), action,
    contents: [{ type: 'text', text: label, size: 'xs', align: 'center', color: MA_C.white, weight: 'bold' }] };
}
function lineBtn(label, action, opt) {
  return { type: 'box', layout: 'vertical', flex: 1, height: '42px', justifyContent: 'center',
    borderColor: MA_C.navy, borderWidth: '1.5px', cornerRadius: '10px', ...(opt || {}), action,
    contents: [{ type: 'text', text: label, size: 'xs', align: 'center', color: MA_C.navy, weight: 'bold' }] };
}

export function maNumberGrid_(center, step, kind) {
  const vals = [];
  for (let i = -5; i <= 6; i++) vals.push(+(center + i * step).toFixed(1));
  const rows = [];
  for (let r = 0; r < 4; r++) {
    const cells = [];
    for (let c = 0; c < 3; c++) {
      const v = vals[r * 3 + c];
      const isPrev = Math.abs(v - center) < step / 2;
      cells.push({
        type: 'box', layout: 'vertical', flex: 1, height: '42px',
        backgroundColor: isPrev ? MA_C.navy : MA_C.pale, cornerRadius: '10px',
        justifyContent: 'center', margin: c ? '6px' : 'none',
        action: { type: 'postback', label: String(v), data: 'ma=' + kind + '&v=' + v,
          displayText: v.toFixed(1) + (kind === 'f' ? '%' : 'kg') },
        contents: [{ type: 'text', text: v.toFixed(1), size: 'sm', align: 'center',
          color: isPrev ? MA_C.white : MA_C.navy, weight: 'bold' }],
      });
    }
    rows.push({ type: 'box', layout: 'horizontal', margin: r ? '6px' : 'none', contents: cells });
  }
  return rows;
}

export function maInputBubble_(opts) {
  return frame([
    { type: 'box', layout: 'vertical', backgroundColor: MA_C.navy, paddingTop: '10px', paddingBottom: '10px',
      paddingStart: '14px', paddingEnd: '14px', contents: [
        { type: 'text', text: opts.title, size: 'md', weight: 'bold', color: MA_C.white },
        { type: 'text', text: opts.sub, size: 'xxs', color: MA_C.headSub, margin: 'xs' },
      ] },
    { type: 'box', layout: 'vertical', paddingTop: '12px', paddingBottom: '14px', paddingStart: '14px', paddingEnd: '14px', contents: [
      { type: 'box', layout: 'vertical', contents: maNumberGrid_(opts.center, opts.step, opts.kind) },
      lineBtn('別の数値を入力する', { type: 'postback', label: '直接入力', data: 'ma=manual&kind=' + opts.kind,
        displayText: '直接入力する' }, { flex: 0, height: '40px', margin: 'md' }),
    ] },
  ]);
}

export function maAskFatBubble_() {
  return frame([
    { type: 'text', text: '体脂肪率も記録しますか？', size: 'sm', weight: 'bold', color: MA_C.ink },
    { type: 'text', text: '任意です。測っていなければ飛ばして構いません', size: 'xxs', color: MA_C.sub, margin: 'xs', wrap: true },
    { type: 'box', layout: 'horizontal', margin: 'lg', contents: [
      solidBtn('記録する', { type: 'postback', label: '記録する', data: 'ma=askfat', displayText: '体脂肪率も記録する' }),
      lineBtn('今日はここまで', { type: 'postback', label: '今日はここまで', data: 'ma=done', displayText: '今日はここまで' }, { margin: '6px' }),
    ] },
  ], '14px');
}

//   体重の入力カード／体脂肪率の入力カード（prev は { v, date } か null）
export function weightCard(prev) {
  return flexMsg('体重の入力', maInputBubble_({ title: '今日の体重は？',
    sub: prev ? '前回 ' + prev.v.toFixed(1) + 'kg（' + md(prev.date) + '）' : '前回の記録がありません',
    center: prev ? prev.v : 65.0, step: 0.1, kind: 'w' }));
}
export function fatCard(prev) {
  return flexMsg('体脂肪率の入力', maInputBubble_({ title: '今日の体脂肪率は？',
    sub: prev ? '前回 ' + prev.v.toFixed(1) + '%（' + md(prev.date) + '）' : '前回の記録がありません',
    center: prev ? prev.v : 22.0, step: 0.1, kind: 'f' }));
}
export function askFatMsg() { return flexMsg('体脂肪率の確認', maAskFatBubble_()); }

//   記録のカードの部品：見出し・大きな数字・区切り線つきの1行
function bigNum(v, unit) {
  return { type: 'box', layout: 'baseline', margin: 'xs', contents: [
    { type: 'text', text: v, size: 'xl', weight: 'bold', color: MA_C.navy, flex: 0 },
    { type: 'text', text: unit, size: 'xs', weight: 'bold', color: MA_C.navy, flex: 0, margin: 'xs' },
  ] };
}
function kv(label, value, color) {
  return [
    { type: 'separator', margin: 'md', color: MA_C.line },
    { type: 'box', layout: 'horizontal', margin: 'md', contents: [
      { type: 'text', text: label, size: 'xs', color: MA_C.sub, flex: 0 },
      { type: 'text', text: value, size: 'xs', weight: 'bold', color: color || MA_C.ink, align: 'end', wrap: true, margin: 'md' },
    ] },
  ];
}
function note(t, margin) { return { type: 'text', text: t, size: 'xxs', color: MA_C.sub, wrap: true, margin: margin || 'none' }; }

//   前回比の色：目標体重に近づいた＝緑・離れた＝落ち着いた色・目標が無い／距離が同じ／±0.0＝中立（会員カルテの mk-near・mk-away と同じ判定）
export function deltaColor(kg, lastKg, target) {
  if (typeof target !== 'number' || !Number.isFinite(target)) return null;
  if (Math.abs(kg - lastKg).toFixed(1) === '0.0') return null;
  const dn = Math.abs(kg - target), dp = Math.abs(lastKg - target);
  if (Math.abs(dn - dp) <= 1e-9) return null;
  return dn < dp ? MA_C.near : MA_C.away;
}

//   体重の記録のカード（文は maBuildWeightReply_ と同じ値・altText はその文そのもの）
export function weightReplyMsg(kg, res, target) {
  const c = [note('記録しました（' + md(res.today) + '）'), bigNum(kg.toFixed(1), 'kg')];
  if (res.isRepeat) c.push(note('※本日2回目です。最新の値で見ます', 'xs'));
  if (res.last) {
    //   値は文と同じ（絶対値の小数1桁）。符号だけ ▲／▼ に置き換え、絶対値が 0.0 なら ±0.0（文は丸める前の符号で +0.0／−0.0）
    const d = kg - res.last.kg, a = Math.abs(d).toFixed(1);
    const v = a === '0.0' ? '±0.0kg' : (d > 0 ? '▲ ' : '▼ ') + a + 'kg';
    c.push(...kv('前回 ' + md(res.last.date) + ' から', v, deltaColor(kg, res.last.kg, target)));
  }
  if (res.avg7 !== null) {
    c.push(...kv('直近7回の平均', res.avg7.toFixed(1) + 'kg'));
    c.push(note('体重は水分で1〜2kg動きます。日々の増減より平均の傾きを見てください。', 'sm'));
  } else if (res.count < 4) {
    c.push(...kv('直近7回の平均', 'あと' + (4 - res.count) + '回で表示'));
  }
  return flexMsg(maBuildWeightReply_(kg, res), frame(c, '14px'));
}

export function maBuildWeightReply_(kg, res) {
  const lines = ['記録しました。' + kg.toFixed(1) + 'kg（' + res.today + '）'];
  if (res.isRepeat) lines[0] += '\n※本日2回目です。最新の値で見ます';
  if (res.last) {
    const d = kg - res.last.kg;
    lines.push('前回（' + res.last.date + '）から ' + (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(1) + 'kg');
  }
  if (res.avg7 !== null) {
    lines.push('直近7回の平均 ' + res.avg7.toFixed(1) + 'kg');
    lines.push('体重は水分で1〜2kg動きます。日々の増減より平均の傾きを見てください。');
  } else if (res.count < 4) {
    lines.push('あと' + (4 - res.count) + '回記録すると、平均の線が出ます。');
  }
  return lines.join('\n');
}

export function maWeightReplyFromLive_(live, today, kg, wasToday) {
  const rows = (live && live.rows) || [];
  const prev = rows.filter((r) => r.d !== today && r.w).sort((a, b) => (a.d < b.d ? 1 : -1));
  return { today, isRepeat: !!wasToday, last: prev.length ? { date: prev[0].d, kg: prev[0].w } : null,
    avg7: maAvg_(prev.slice(0, 7).map((r) => r.w)), count: prev.length + 1 };
}

//   体脂肪率を記録した後の文（maLogFat_ の d1 の経路）
export function fatReplyText(pct, kg, lean, prevLeanRow) {
  const fatKg = kg * pct / 100;
  return ['体脂肪率 ' + pct.toFixed(1) + '% を記録しました',
    '体脂肪量 ' + fatKg.toFixed(1) + 'kg',
    '除脂肪量 ' + lean.toFixed(1) + 'kg' + (prevLeanRow ? '（前回 ' + Number(prevLeanRow.lean).toFixed(1) + 'kg）' : '')].join('\n');
}

//   体脂肪率の記録のカード（最後のカード・カルテへのボタンつき）。altText は fatReplyText の文そのもの
export function fatReplyMsg(pct, kg, lean, prevLeanRow) {
  const fatKg = kg * pct / 100;
  const c = [note('体脂肪率を記録しました'), bigNum(pct.toFixed(1), '%'),
    ...kv('体脂肪量', fatKg.toFixed(1) + 'kg'),
    ...kv('除脂肪量', lean.toFixed(1) + 'kg' + (prevLeanRow ? '（前回 ' + Number(prevLeanRow.lean).toFixed(1) + 'kg）' : '')),
    lineBtn('カルテで推移を見る', { type: 'uri', label: 'カルテで推移を見る', uri: KARTE_BODY_URI }, { flex: 0, height: '40px', margin: 'lg' })];
  return flexMsg(fatReplyText(pct, kg, lean, prevLeanRow), frame(c, '14px'));
}

//   前回値（§6-4）：D1 の今の答えのうち、いちばん新しい日の値（今日を含む）。無ければ null
export function lastOf(live, key) {
  const rows = (live && live.rows) || [];
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i][key]) return { v: Number(rows[i][key]), date: rows[i].d };
  return null;
}

//   JST の今日（maToday_ と同じ yyyy-MM-dd）
export function jstToday(ms) { return new Date(ms + 9 * 3600000).toISOString().slice(0, 10); }
