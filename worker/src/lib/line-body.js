// 体重・体脂肪率の LINE の文面と入力カード（設計72 6-5）。純関数・通信なし
//   ★gas/MealAi.js の d1 の経路と一字一句同じにする（I-LW5）。line-webhook.test.js W4 が GAS の元のコードと JSON で突き合わせる
//   移植元：maParseWeight_・maParsePercent_・MA_TRIGGER・MA_C・maNumberGrid_・maInputBubble_・maAskFatBubble_・
//           maBuildWeightReply_・maWeightReplyFromLive_・maAvg_・maLogFat_（d1 の経路の文）・定型文

export const MA_TRIGGER = /^(体重|体重記録|たいじゅう|記録)$/;

export const MA_C = { navy: '#1B2A47', gold: '#B8965A', cream: '#FAF5EB',
  stone: '#E6DDCD', ink: '#22201C', soft: '#5D574E', faint: '#8F887C', white: '#FFFFFF' };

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
        type: 'box', layout: 'vertical', flex: 1, height: '38px',
        backgroundColor: isPrev ? MA_C.white : MA_C.cream,
        borderColor: isPrev ? MA_C.gold : MA_C.stone, borderWidth: '1px', cornerRadius: '3px',
        justifyContent: 'center', margin: c ? '4px' : 'none',
        action: { type: 'postback', label: String(v), data: 'ma=' + kind + '&v=' + v,
          displayText: v.toFixed(1) + (kind === 'f' ? '%' : 'kg') },
        contents: [{ type: 'text', text: v.toFixed(1), size: 'sm', align: 'center',
          color: isPrev ? MA_C.navy : MA_C.ink, weight: 'bold' }],
      });
    }
    rows.push({ type: 'box', layout: 'horizontal', margin: r ? '4px' : 'none', contents: cells });
  }
  return rows;
}

export function maInputBubble_(opts) {
  const body = [
    { type: 'text', text: opts.title, size: 'md', weight: 'bold', color: MA_C.navy },
    { type: 'text', text: opts.sub, size: 'xxs', color: MA_C.faint, margin: 'xs' },
    { type: 'box', layout: 'vertical', margin: 'lg', contents: maNumberGrid_(opts.center, opts.step, opts.kind) },
    { type: 'box', layout: 'vertical', margin: 'md', height: '34px', justifyContent: 'center',
      borderColor: MA_C.stone, borderWidth: '1px', cornerRadius: '3px',
      action: { type: 'postback', label: '直接入力', data: 'ma=manual&kind=' + opts.kind,
        displayText: '直接入力する' },
      contents: [{ type: 'text', text: '別の数値を入力する', size: 'xxs', align: 'center', color: MA_C.soft }] },
  ];
  return {
    type: 'bubble', size: 'kilo',
    body: { type: 'box', layout: 'vertical', paddingAll: '14px', backgroundColor: MA_C.white,
      borderWidth: '2px', borderColor: MA_C.gold, cornerRadius: '3px', contents: body },
  };
}

export function maAskFatBubble_() {
  return {
    type: 'bubble', size: 'kilo',
    body: { type: 'box', layout: 'vertical', paddingAll: '14px', backgroundColor: MA_C.white,
      borderWidth: '2px', borderColor: MA_C.gold, cornerRadius: '3px', contents: [
        { type: 'text', text: '体脂肪率も記録しますか？', size: 'sm', weight: 'bold', color: MA_C.navy },
        { type: 'text', text: '任意です。測っていなければ飛ばして構いません', size: 'xxs', color: MA_C.faint, margin: 'xs', wrap: true },
        { type: 'box', layout: 'horizontal', margin: 'lg', contents: [
          { type: 'box', layout: 'vertical', flex: 1, height: '36px', justifyContent: 'center',
            backgroundColor: MA_C.gold, cornerRadius: '3px',
            action: { type: 'postback', label: '記録する', data: 'ma=askfat', displayText: '体脂肪率も記録する' },
            contents: [{ type: 'text', text: '記録する', size: 'xs', align: 'center', color: MA_C.white, weight: 'bold' }] },
          { type: 'box', layout: 'vertical', flex: 1, height: '36px', justifyContent: 'center', margin: 'sm',
            borderColor: MA_C.stone, borderWidth: '1px', cornerRadius: '3px',
            action: { type: 'postback', label: '今日はここまで', data: 'ma=done', displayText: '今日はここまで' },
            contents: [{ type: 'text', text: '今日はここまで', size: 'xs', align: 'center', color: MA_C.soft }] },
        ] },
      ] },
  };
}

//   体重の入力カード／体脂肪率の入力カード（prev は { v, date } か null）
export function weightCard(prev) {
  return flexMsg('体重の入力', maInputBubble_({ title: '今日の体重は？',
    sub: prev ? '前回 ' + prev.v.toFixed(1) + 'kg（' + prev.date + '）' : '前回の記録がありません',
    center: prev ? prev.v : 65.0, step: 0.1, kind: 'w' }));
}
export function fatCard(prev) {
  return flexMsg('体脂肪率の入力', maInputBubble_({ title: '今日の体脂肪率は？',
    sub: prev ? '前回 ' + prev.v.toFixed(1) + '%（' + prev.date + '）' : '前回の記録がありません',
    center: prev ? prev.v : 22.0, step: 0.1, kind: 'f' }));
}
export function askFatMsg() { return flexMsg('体脂肪率の確認', maAskFatBubble_()); }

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

//   前回値（§6-4）：D1 の今の答えのうち、いちばん新しい日の値（今日を含む）。無ければ null
export function lastOf(live, key) {
  const rows = (live && live.rows) || [];
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i][key]) return { v: Number(rows[i][key]), date: rows[i].d };
  return null;
}

//   JST の今日（maToday_ と同じ yyyy-MM-dd）
export function jstToday(ms) { return new Date(ms + 9 * 3600000).toISOString().slice(0, 10); }
