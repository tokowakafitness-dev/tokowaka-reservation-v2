/* トレーナーの「数値」（設計84 段1）
 *   予約 LIFF（index.html）の全体の変数を使う：idToken・EDGE_URL・state（_isOwner）・liff
 *   ★Worker の NUMBERS が 'on' でなければ n_* は 503＝入口の行も出さない（既定で誰にも出ない）。トレーナーは NUMBERS_TRAINER も要る
 *   ★見込みと確定は、位置・枠（点線／実線）・札の色・記号（〜／✓）の4つで分ける（同じ部品で描かない・I-NUM3）
 *   ★言葉は固定（決定0299 追記 2026-12-17）：見出し「担当会員の契約の枠」「報酬」「担当したセッション（全種別）」。¥ には必ず「報酬」か「売上」。「見込み」単独は使わない
 *   ★注意の色（コーラル）は未予約と種別の分からない予定だけ。確認中は淡い紺の札・頻度の未記入と休会はゴールドの札
 *   ★「項目名 … 数字」を1行に1つ（num-kv）。言葉の途中で折り返さない（white-space:nowrap・名前の側だけ省略記号で縮む）
 *   ★古い・無い欄は数字を出さず「—」と最終の時刻だけ（I-NUM2）
 *   ★説明文を書かない・押す場所は 44px 以上・名前は textContent で入れる
 *   ★後からタブを足すときは TABS に足すだけ（オーナーだけのタブは owner:true・設計84 §10-3）
 */
(function () {
  'use strict';
  var NUMBERS_BUILD = '2026-12-27b';
  //   ★下のタブ（決定0299 追記 2026-12-18）：お客様｜自分｜店舗｜体験｜経営（経営はオーナーだけ・右端）。会員カルテの下のタブ（.mk-tabs／.mk-tab）と同じ部品
  //     お客様＝今の一覧（数字の画面を閉じる）。切り替えは戻るの履歴に積まない
  var SVG = {
    cust: [['circle', { cx: 12, cy: 8, r: 4 }], ['path', { d: 'M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5' }]],
    task: [['rect', { x: 5, y: 4, width: 14, height: 17, rx: 2 }], ['path', { d: 'M9 4.5h6M8.5 11l2 2 4-4M8.5 17h7' }]],
    mine: [['circle', { cx: 8, cy: 7, r: 3 }], ['path', { d: 'M2.5 20c0-3.3 2.5-5.5 5.5-5.5' }], ['path', { d: 'M14 20v-4M18 20v-8M22 20v-12' }]],
    store: [['path', { d: 'M3 21h18' }], ['path', { d: 'M5 21V9l7-5 7 5v12' }], ['path', { d: 'M10 21v-5h4v5' }]],
    trial: [['path', { d: 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.5 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z' }]],
    all: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 3v9h9' }]],
  };
  /** 線のアイコン（会員カルテの下のタブと同じ 24px・線 1.8） */
  function icon(parts) {
    var NS = 'http://www.w3.org/2000/svg';
    var g = document.createElementNS(NS, 'svg');
    var A = { viewBox: '0 0 24 24', width: 24, height: 24, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
    Object.keys(A).forEach(function (k) { g.setAttribute(k, String(A[k])); });
    (parts || []).forEach(function (p) { var e = document.createElementNS(NS, p[0]); Object.keys(p[1]).forEach(function (k) { e.setAttribute(k, String(p[1][k])); }); g.appendChild(e); });
    return g;
  }
  var TABS = [
    { id: 'cust', label: 'お客様' },
    { id: 'task', label: 'タスク', ext: true },   // 設計113・決定0310：タスク連携（liff/tasks.js）。t_home が通ったときだけ出す
    { id: 'mine', label: '自分', action: 'n_mine' },
    { id: 'store', label: '店舗', action: 'n_store' },
    { id: 'trial', label: '体験', action: 'n_trial' },   // 設計90 §9-2：招待・枠を作る・Web の体験（HPB は段4）
    { id: 'all', label: '経営', action: 'n_all', owner: true },   // 窓口の名前（n_all）と権限は変えない
    { id: 'person', label: '担当', action: null, owner: true, hidden: true },   // 経営の「担当ごとの報酬」を押す＝その人の自分タブと同じ中身
  ];
  var GROUP = { '通常': '通常', 'モニター': '通常', 'チケット': '通常', '体験': '体験', 'HPB体験': '体験', '振替': '振替', 'ペア': 'ペア', '招待': 'その他', 'レンタル': 'その他' };
  var GROUP_ORDER = ['通常', '体験', '振替', 'ペア', 'その他'];

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function yen(n) { return '¥' + Number(n).toLocaleString('ja-JP'); }
  function isOwner() { return !!(typeof state !== 'undefined' && state && state._isOwner); }
  function fresh() { try { var f = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : ''; if (f) idToken = f; } catch (e) {} }
  function postBody(action, extra) {
    fresh();
    var b = { action: action, idToken: idToken }; Object.keys(extra || {}).forEach(function (k) { b[k] = extra[k]; });
    return fetch(EDGE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
      .then(function (r) { return r.json().catch(function () { return { success: false, code: 'BAD_RESPONSE' }; }); }, function () { return { success: false, code: 'NETWORK' }; });
  }
  function post(action) {
    fresh();
    return fetch(EDGE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: action, idToken: idToken }) })
      .then(function (r) { return r.json().catch(function () { return { success: false, code: 'BAD_RESPONSE' }; }); }, function () { return { success: false, code: 'NETWORK' }; });
  }
  function monthLabel(mk) { var p = String(mk || '').split('-'); return p.length === 2 ? Number(p[1]) + '月' : ''; }
  function hm(ms) { if (!ms) return '—'; var d = new Date(Number(ms) + 9 * 3600000); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + ('0' + d.getUTCHours()).slice(-2) + ':' + ('0' + d.getUTCMinutes()).slice(-2); }
  function md(ms) { var d = new Date(Number(ms) + 9 * 3600000); return (d.getUTCMonth() + 1) + '/' + ('0' + d.getUTCDate()).slice(-2); }

  //   ★配色と大きさは PT の確定ルール（会社 90_ops/manuals/app-ui.md §2-2・設計84 §23-8）：地 #fafbfc・カード #fff 枠 #dde3ea・文字 #1c2321／#5b6661・
  //     主 #243b66・中 #3f5b8f・淡 #edf2fb・ゴールド #f3ecdc／#6b5427・注意 #fff0ea／#bb4630・入力の枠 #8692a6。黄色系は使わない
  //     名前 17・主の数字 24・数字 16・補足 12・見出し 14。太字は見出し・名前・主の数字だけ。押す場所 44px 以上
  var css = [
    '.num-entry{display:flex;align-items:center;gap:10px;width:100%;min-height:48px;padding:0 14px;margin:0 0 10px;border-radius:12px;border:1px solid #dde3ea;background:#fff;font-size:14px;color:#1c2321;text-align:left;font-family:inherit}',
    '.num-entry b{font-size:16px;font-weight:400}.num-entry .sp{flex:1}',
    '.num-root{position:fixed;inset:0;background:#fafbfc;z-index:60;overflow:auto;-webkit-overflow-scrolling:touch;color:#1c2321}',
    '.num-wrap{max-width:560px;margin:0 auto;padding:8px 14px 96px}',
    '.num-head{display:flex;align-items:center;gap:8px;position:sticky;top:0;background:#fafbfc;padding:8px 0;z-index:1}',
    '.num-head b{flex:1;font-size:16px;font-weight:700}.num-upd{font-size:12px;color:#5b6661;white-space:nowrap}',
    '.num-back{min-height:44px;min-width:44px;border-radius:10px;border:1px solid #8692a6;background:#fff;font-size:16px;color:#1c2321}',
    '.num-tabs{display:flex;gap:6px;margin:4px 0 10px}',
    '.num-tab{flex:1;min-height:44px;border-radius:10px;border:1px solid #8692a6;background:#fff;font-size:14px;color:#1c2321;white-space:nowrap}',
    '.num-tab.on{background:#243b66;color:#fff;border-color:#243b66}',
    '.num-card{display:block;width:100%;box-sizing:border-box;text-align:left;font-family:inherit;color:#1c2321;background:#fff;border-radius:12px;padding:12px 14px;margin-bottom:10px;border:1px solid #dde3ea;box-shadow:0 1px 2px rgba(28,35,33,.05)}',
    '.num-h{font-size:14px;font-weight:700;color:#1c2321;margin-bottom:6px;display:flex;align-items:center;gap:6px;white-space:nowrap}',
    '.num-h2{font-size:14px;font-weight:700;color:#1c2321;margin:12px 0 4px;white-space:nowrap}',
    '.num-big{font-size:18px;font-weight:700;line-height:1.2;color:#1c2321}.num-unit{font-size:12px;margin:0 12px 0 4px;color:#5b6661}',
    '.num-sub{font-size:12px;color:#5b6661;margin-top:6px}',
    '.num-kv{display:flex;align-items:baseline;gap:8px;min-height:24px;font-size:14px}',
    '.num-kv .k{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#1c2321}',
    '.num-kv .v{flex:none;white-space:nowrap;font-size:16px}',
    '.num-kv.ind{padding-left:16px}.num-kv.ind .k{color:#5b6661}',
    '.num-kv.top .v{font-size:18px;font-weight:700}',
    '.num-band{display:flex;align-items:baseline;gap:8px;border-radius:10px;padding:8px 12px;margin:8px 0}',
    '.num-band .k{flex:1;min-width:0;white-space:nowrap;font-size:14px}.num-band .v{flex:none;white-space:nowrap;font-size:18px;font-weight:700}',
    '.num-band.ub{background:#fff0ea;color:#bb4630}',
    '.num-band.zero{background:#edf2fb;color:#243b66}',
    '.num-est{border:1.5px dashed #8692a6;background:#fff}',
    '.num-est .num-tag{background:#edf2fb;color:#243b66}',
    '.num-est.num-chk{border-color:#243b66;background:#edf2fb}',
    '.num-est.num-chk .num-tag{background:#fff;color:#243b66;border:1px solid #243b66}',
    '.num-amtrow{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}',
    '.num-excl{font-size:12px;color:#243b66;white-space:nowrap}',
    '.num-esttxt.num-chk{background:#edf2fb;color:#243b66;border-radius:6px;padding:0 6px}',
    '.num-fix{border:1.5px solid #243b66}',
    '.num-fix .num-tag{background:#243b66;color:#fff}',
    '.num-tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;white-space:nowrap}',
    '.num-gold{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#f3ecdc;color:#6b5427;margin:6px 6px 0 0;white-space:nowrap}',
    '.num-chip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#edf2fb;color:#243b66;margin:6px 6px 0 0;white-space:nowrap}',
    '.num-amt{font-size:18px;font-weight:700;color:#1c2321}',
    '.num-q{min-height:44px;min-width:44px;border:0;background:transparent;color:#243b66;font-size:14px}',
    '.num-qh{margin:-12px 0;padding:0;display:inline-flex;align-items:center;justify-content:center;font-family:inherit;font-weight:400}',
    '.num-note{margin-top:0}.num-rules{margin-bottom:4px}',
    '.num-next{margin-top:8px}',
    '.num-row{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline;padding:8px 0;border-top:1px solid #e7ebf0;font-size:14px}',
    '.num-row:first-of-type{border-top:0}.num-row .nm{font-weight:700;font-size:17px;min-width:72px}',
    '.num-row > span{white-space:nowrap}',
    '.num-warn{color:#bb4630}',
    '.num-ub{color:#bb4630}',
    '.num-bar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:#edf2fb;margin:8px 0 4px}',
    '.num-bar i{display:block;height:100%}.num-bar .d{background:#243b66}.num-bar .u{background:#3f5b8f}',
    '.num-more{display:flex;align-items:center;justify-content:flex-end;width:100%;min-height:44px;border:0;background:transparent;color:#243b66;font-size:14px;font-family:inherit;padding:0;white-space:nowrap}',
    '.num-link{cursor:pointer;min-height:44px}',
    '.num-go{display:flex;align-items:center;width:100%;min-height:44px;font-size:14px;font-weight:700}.num-go .k{flex:1;white-space:nowrap}',
    '.num-trow{display:block;width:100%;box-sizing:border-box;text-align:left;font-family:inherit;color:#1c2321;background:transparent;border:0;border-top:1px solid #e7ebf0;padding:10px 0;min-height:44px}',
    '.num-trow:first-of-type{border-top:0}',
    '.num-trow .hd{display:flex;align-items:baseline;gap:8px}.num-trow .nm{flex:1;min-width:0;font-weight:700;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.num-trow .n{flex:none;font-size:18px;font-weight:700;color:#bb4630;white-space:nowrap}.num-trow .n.zero{color:#243b66}',
    '.num-trow .meta{font-size:12px;color:#5b6661;display:flex;flex-wrap:wrap;gap:0 10px}.num-trow .meta span{white-space:nowrap}',
    '.num-mrow{padding:10px 0;border-top:1px solid #e7ebf0}.num-mrow:first-of-type{border-top:0}',
    '.num-mrow .nm{font-weight:700;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.num-rowinfo{display:block;font-size:12px;color:#5b6661;font-weight:400;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.num-nmwrap{flex:1;min-width:0}',
    '.num-chipbtn{display:inline-flex;align-items:center;border:0;font-family:inherit;min-height:44px;cursor:pointer}',
    '.num-kvbtn{width:100%;background:transparent;border:0;padding:0;font-family:inherit;color:#1c2321;text-align:left;min-height:44px;cursor:pointer}',
    '#numTabs{z-index:65}',
    'body.num-tabs-on #app{padding-bottom:calc(var(--num-tabs-h, calc(76px + env(safe-area-inset-bottom))) + 16px)}',
    '.num-root .num-wrap{padding-bottom:calc(var(--num-tabs-h, calc(76px + env(safe-area-inset-bottom))) + 16px)}',
    'button.num-mrow{display:block;width:100%;text-align:left;background:transparent;border:0;border-top:1px solid #e7ebf0;font-family:inherit;color:#1c2321;min-height:44px;cursor:pointer}',
    'button.num-mrow:first-of-type{border-top:0}',
    '.num-trow .v{flex:none;white-space:nowrap;font-size:16px}',
  ].join('');
  function ensureCss() { if (document.getElementById('numCss')) return; var s = el('style'); s.id = 'numCss'; s.textContent = css; document.head.appendChild(s); }

  // ---------------------------------------------------------------- 小さな部品
  /** 「項目名 … 数字」の1行（言葉の途中で折り返さない） */
  function kv(parent, k, v, cls, key) {
    var d = el('div', 'num-kv' + (cls ? ' ' + cls : '')); d.appendChild(el('span', 'k', k));
    var vv = el('span', 'v', v); d.appendChild(vv); if (key) d.setAttribute('data-num', key);
    parent.appendChild(d); return vv;
  }
  /** 未予約の帯：1以上は注意の色、0 は淡い紺の帯に紺の字で「0回 取り切り」（塗りの紺は強すぎる＝2026-12-18 オーナーの実機） */
  function unbookedBand(parent, n) {
    var z = !(Number(n) > 0);
    var b = el('div', 'num-band ' + (z ? 'zero' : 'ub')); b.setAttribute('data-num', 'unbooked-band');
    b.appendChild(el('span', 'k', '未予約'));
    var v = el('span', 'v', z ? '0回 取り切り' : n + '回'); v.setAttribute('data-num', 'unbooked'); b.appendChild(v);
    parent.appendChild(b);
  }
  function bar(tg) {
    var b = el('div', 'num-bar'); b.setAttribute('aria-hidden', 'true');
    var tot = Math.max(1, Number(tg.target) || 0);
    [['d', tg.done], ['u', tg.upcoming]].forEach(function (x) { var i = el('i', x[0]); i.style.width = Math.min(100, Math.round(Number(x[1] || 0) * 100 / tot)) + '%'; b.appendChild(i); });
    return b;
  }
  /** 印：確認中（淡い紺）・頻度の未記入と休会（ゴールド）・超過（淡い紺） */
  //   rows（会員ごとの行）を渡したときだけ札を押せる＝押すとその会員の一覧（名前と理由）。店舗タブ（全員が見る）は rows を渡さない＝押せない（2026-12-22）
  function chips(parent, tg, rows) {
    var box = rows ? el('div') : null;
    var add = function (cls, text, kind) {
      if (!rows) { parent.appendChild(el('span', cls, text)); return; }
      var b = el('button', cls + ' num-chipbtn', text); b.type = 'button'; b.setAttribute('data-num-chip', kind);
      b.onclick = function () { memberToggle(box, kind, rows); };
      parent.appendChild(b);
    };
    if (tg.checking > 0) add('num-chip', '確認中 ' + tg.checking + '人は含まない', 'checking');
    if (tg.freqMissing > 0) add('num-gold', '頻度の未記入 ' + tg.freqMissing + '人', 'freq_missing');
    if (tg.paused > 0) add('num-gold', '休会 ' + tg.paused + '人', 'paused');
    if (tg.over > 0) add('num-chip', '超過 ' + tg.over + '回', 'over');
    if (box) parent.appendChild(box);
    return box;
  }
  // ---------------------------------------------------------------- 札を押すと出る会員の一覧（名前は手元の名簿で置き換える・Worker は customer_id と理由の鍵だけ）
  var WHY_M = { not_fresh: '残数の計算が新しくない（作り直し待ち）', lent_missing: '前借りの数が無い（作り直し待ち）', coverage_missing: '契約の覆い方が無い（作り直し待ち）', as_of_stale: '今月の枠をまだ作っていない',
    unlimited: '頻度が未設定の古い枠', bad_numbers: '枠の数が読めない', no_contract: '契約の行が見つからない', no_reward_rate: '報酬割合が空', no_price: '単価が空', contracts_stale: '契約の写しが古い', schema: '契約の写しの見出しが読めない' };
  var M_FILTER = {
    checking: function (m) { return m.state === 'checking'; },
    freq_missing: function (m) { return m.state === 'freq_missing'; },
    paused: function (m) { return m.state === 'paused'; },
    over: function (m) { return m.over > 0; },
    yen: function (m) { return m.state === 'ok' && m.unit == null; },
  };
  function mReason(kind, m) {
    if (kind === 'checking') return WHY_M[m.why] || '判定できない';
    if (kind === 'freq_missing') return m.pack && m.pack.from ? '回数券（' + md(m.pack.from) + ' から・' + m.pack.total + '回）' : '回数券（パックが読めない）';
    if (kind === 'paused') return '休会';
    if (kind === 'over') return '枠を ' + m.over + '回超えて予約';
    return WHY_M[m.unitWhy] || '報酬を決められない';
  }
  function memberToggle(box, kind, rows) {
    if (!box) return;
    if (box.getAttribute('data-open') === kind) { box.innerHTML = ''; box.removeAttribute('data-open'); return; }
    box.innerHTML = ''; box.setAttribute('data-open', kind); box.setAttribute('data-num', 'member-list-' + kind);
    (rows || []).filter(M_FILTER[kind]).forEach(function (m) {
      var nm = CTX.names[m.customerId] || '';
      var row = el(nm && typeof CTX.open === 'function' ? 'button' : 'div', 'num-mrow'); row.setAttribute('data-num-who', m.customerId);
      if (row.tagName === 'BUTTON') { row.type = 'button'; row.onclick = function () { close(); CTX.open(m.customerId, nm); }; }
      row.appendChild(el('div', 'nm', nm ? nm + ' 様' : '名簿に無い会員'));
      row.appendChild(el('div', 'num-sub', mReason(kind, m)));
      box.appendChild(row);
    });
  }
  /** 担当会員の契約の枠：セッションの総数（24px）→ 棒 → 予約済み（実施済み・予約〔これから〕）→ 未予約の帯 */
  //   noHead：カードの見出しが既に「〇月の合計（担当会員）」だけのとき（最初のページ）は小見出しを重ねない（2026-12-18）
  function frameBody(c, tg, noHead, rows) {
    if (!noHead) c.appendChild(el('div', 'num-h2', '担当会員の契約の枠'));
    kv(c, 'セッションの総数（契約の枠）', tg.target + '回', 'top', 'target-total');
    c.appendChild(bar(tg));
    kv(c, '予約済み', tg.booked + '回', '', 'booked');
    kv(c, '実施済み', tg.done + '回', 'ind', 'done');
    kv(c, '予約（これから）', tg.upcoming + '回', 'ind', 'upcoming');
    unbookedBand(c, tg.unbooked);
    chips(c, tg, rows);
  }
  // ---------------------------------------------------------------- 翌月のあるべき（設計84 §31・NUMBERS_NEXT・回数だけ）
  //   ★今月のカードのいちばん下に1行（項目名 … 回数）と補足1行。0 の項目は出さない。決まりは題の隣の「?」に畳む（説明文を常に並べない）
  //   ★減る数に注意の色を使わない（注意の色は未予約と種別の分からない予定だけ）
  var NEXT_RULES = ['翌月の付与だけ（繰越は含みません）', '予約は入ってから数えます', '退会は契約終了日、休会は頻度0の契約から数えます。記録の無い方・確かめられない方は減らしません', '確認できない会員は合計・減る数に入れていません'];
  function nextParts(nx) {
    var p = ['予約済み ' + nx.booked];
    var dn = nx.down || {};
    if (dn.withdraw > 0) p.push('退会で −' + dn.withdraw);
    if (dn.pause > 0) p.push('休会で −' + dn.pause);
    if (dn.other) p.push('その他 ' + (dn.other > 0 ? '+' : '−') + Math.abs(dn.other));
    if (nx.checking > 0) p.push('確認中 ' + nx.checking + '人');
    if (nx.freqMissing > 0) p.push('頻度の未記入 ' + nx.freqMissing + '人');
    if (nx.ticketEnding > 0) p.push('回数券が今月で切れる ' + nx.ticketEnding + '人');
    return p;
  }
  function nextBlock(c, nx) {
    //   ★関門③ 条件：読めなかった（error）は消さずに「確認中（読めませんでした）」の1行。off・出すものが無い（none）は出さない
    if (nx && nx.state === 'error') { kv(c, '翌月（' + monthLabel(nx.month) + '）のあるべき', '確認中（読めませんでした）', 'num-next', 'next'); return; }
    if (!nx || nx.state !== 'ok') return;
    var d = el('div', 'num-kv num-next'); d.setAttribute('data-num', 'next');
    var k = el('span', 'k', '翌月（' + monthLabel(nx.month) + '）のあるべき'); d.appendChild(k);
    var q = el('button', 'num-q num-qh', '?'); q.type = 'button'; q.setAttribute('aria-label', '翌月の数え方'); q.setAttribute('aria-expanded', 'false'); q.setAttribute('data-num', 'next-q');
    d.appendChild(q);
    d.appendChild(el('span', 'v', nx.target + '回'));
    c.appendChild(d);
    var sub = el('div', 'num-sub', nextParts(nx).join(' ・ ')); sub.setAttribute('data-num', 'next-sub'); c.appendChild(sub);
    var box = el('div', 'num-rules'); box.setAttribute('data-num', 'next-rules'); box.hidden = true;
    NEXT_RULES.forEach(function (t) { box.appendChild(el('div', 'num-sub', t)); });
    c.appendChild(box);
    q.onclick = function () { box.hidden = !box.hidden; q.setAttribute('aria-expanded', box.hidden ? 'false' : 'true'); };
  }
  // ================================================================ 入口（トレーナー画面の一覧の最上段）
  //   ★n_mine の応答に target が無い（NUMBERS_TARGET が off）なら、今までどおりの1行（済・予約）。描く中身を変えない・下のタブも出さない
  //   ★target があれば「〇月の未予約（担当会員）」の1枚（未予約の帯・予約済み／あるべき・数字 ›）と下のタブ
  var MINE = null;   // 入口で読んだ n_mine（rows で一覧を並べ替えるのに使う・一覧を描くたびに読み直す）
  function entry(container) {
    if (!container) return;
    MINE = post('n_mine').then(function (r) {
      if (!r || !r.success) return null;   // NUMBERS・NUMBERS_TRAINER が off（503）・権限なし＝何も出さない
      ensureCss();
      NAV.ok = true;
      var tg = r.target && r.target.state === 'ok' ? r.target : null;
      if (tg) { NAV.list = true; navSync(); container.insertBefore(monthCard(r, tg), container.firstChild); return r; }
      var b = el('button', 'num-entry'); b.type = 'button'; b.setAttribute('data-num-entry', '1');
      var s = r.sessions || {};
      b.appendChild(el('span', '', '今月'));
      if (s.state === 'ok') { b.appendChild(el('span', '', '済')); b.appendChild(el('b', '', s.done)); b.appendChild(el('span', '', '・ 予約')); b.appendChild(el('b', '', s.upcoming)); }
      else b.appendChild(el('b', '', '—'));
      b.appendChild(el('span', 'sp'));
      b.appendChild(el('span', '', '›'));
      b.onclick = function () { open('mine', r); };
      container.insertBefore(b, container.firstChild);
      return r;
    });
    return MINE;
  }
  /** 最初のページの1枚：未予約だけ（棒・実施済み／予約の行・報酬は出さない） */
  function monthCard(r, tg) {
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'month'); c.setAttribute('data-num-entry', '1');
    c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'の未予約（担当会員）'));
    unbookedBand(c, tg.unbooked);
    kv(c, '予約済み ／ あるべき', tg.booked + ' ／ ' + tg.target, '', 'month-ratio');
    var m = el('button', 'num-more', '数字 ›'); m.type = 'button'; m.setAttribute('data-num-more', '1');
    m.onclick = function () { open('mine', r); };
    c.appendChild(m);
    return c;
  }

  // ================================================================ 下のタブ（会員カルテの .mk-tabs と同じ部品）
  //   出すのは：一覧（#s-tadmin が出ていて .sub でない）か数字の画面が開いているとき。カルテ・体験・支払いの画面・お客様の詳細などに入ったら隠す
  //   ★見張り（MutationObserver）で body と #s-tadmin の変化から出し分ける＝index.html の画面の切り替えを触らない。履歴（pushState）は使わない
  var NAV = { ok: false, list: false, el: null, obs: null };
  function navBuild() {
    if (NAV.el && NAV.el.isConnected) return NAV.el;
    var n = el('nav', 'mk-tabs'); n.id = 'numTabs'; n.setAttribute('aria-label', '数字のメニュー'); n.hidden = true;
    TABS.forEach(function (t) {
      if (t.hidden || (t.owner && !isOwner())) return;
      if (t.ext && !(window.TasksUI && TasksUI.enabled && TasksUI.enabled())) return;
      var b = el('button', 'mk-tab'); b.type = 'button'; b.setAttribute('data-num-tab', t.id);
      b.appendChild(icon(SVG[t.id]));
      b.appendChild(el('span', 'mk-tab-l', t.label));
      b.onclick = function () { go(t.id); };
      n.appendChild(b);
    });
    document.body.appendChild(n);
    NAV.el = n;
    if (!NAV.obs && typeof MutationObserver === 'function') {
      NAV.obs = new MutationObserver(function () { navSync(); });
      NAV.obs.observe(document.body, { childList: true });
      var sc = document.getElementById('s-tadmin'); if (sc) NAV.obs.observe(sc, { attributes: true, attributeFilter: ['class', 'hidden'] });
      NAV.obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      window.addEventListener('resize', function () { navSync(); });   // 回転・幅の変化で下のタブの高さが変わる
    }
    return n;
  }
  function listShown() {
    var sc = document.getElementById('s-tadmin');
    return !!(NAV.list && sc && !sc.hidden && !sc.classList.contains('sub') && document.body.classList.contains('staff'));
  }
  function otherOpen() {
    return document.documentElement.classList.contains('karte-open') || !!document.querySelector('#karteRoot, .tri-root, .pay-root');
  }
  function navSync() {
    if (!NAV.ok) return;
    var n = navBuild();
    var tasksOpen = !!(window.TasksUI && TasksUI.isOpen && TasksUI.isOpen());
    var on = (listShown() || !!(V.root && V.root.isConnected) || tasksOpen) && !otherOpen();
    if (n.hidden !== !on) n.hidden = !on;
    document.body.classList.toggle('num-tabs-on', on);
    //   ★下のタブの実際の高さ（safe-area・320px 級の折り返しを含む）だけ下を空ける（2026-12-18 オーナー「最後の行が隠れる」）
    if (on) { var h = Math.ceil(n.getBoundingClientRect().height || n.offsetHeight || 0); if (h >= 40 && document.body.style.getPropertyValue('--num-tabs-h') !== h + 'px') document.body.style.setProperty('--num-tabs-h', h + 'px'); }
    var cur = tasksOpen ? 'task' : V.root && V.root.isConnected ? (V.tab === 'person' ? 'all' : V.tab) : 'cust';
    Array.prototype.forEach.call(n.querySelectorAll('[data-num-tab]'), function (b) {
      var me = b.getAttribute('data-num-tab') === cur;
      var cls = 'mk-tab' + (me ? ' on' : '');
      if (b.className !== cls) b.className = cls;
      if (me) { if (b.getAttribute('aria-current') !== 'page') b.setAttribute('aria-current', 'page'); } else if (b.hasAttribute('aria-current')) b.removeAttribute('aria-current');
    });
  }
  /** 端末の戻る・戻るスワイプ（index.html の rsvBack から）：数字の画面が開いていれば一つ戻して true。経営の担当ごと→経営・他→一覧 */
  function back() {
    if (!(V.root && V.root.isConnected)) return false;
    if (V.tab === 'person') show('all'); else close();
    return true;
  }
  function go(id) {
    if (id === 'task') { close(true); if (window.TasksUI) TasksUI.openList('mine'); navSync(); return; }
    if (window.TasksUI && TasksUI.isOpen && TasksUI.isOpen()) TasksUI.close();
    if (id === 'cust') { close(); return; }
    if (V.root && V.root.isConnected) show(id); else open(id);
  }
  // ================================================================ 一覧の担当のお客様（モック⑨）
  //   index.html の renderCustomerList が描いた後に呼ぶ（一覧の表示を遅くしない）。target が無ければ何もしない＝一覧は今のまま
  //   cards：[{ cid, el }]・list：行の親・ctx：{ names: {cid: 名前}, resv: 担当予約の一覧 }
  var CTX = { names: {}, next: {} };
  function nextOf(resv) {
    var n = {};
    (resv || []).forEach(function (x) { var t = Date.parse(x.startISO); if (!x.customerId || !isFinite(t)) return; if (!n[x.customerId] || t < n[x.customerId].t) n[x.customerId] = { t: t, label: x.dateLabel || md(t) }; });
    return n;
  }
  function rows(cards, list, ctx) {
    if (!MINE || !cards || !list) return;
    CTX.names = (ctx && ctx.names) || {}; CTX.next = nextOf(ctx && ctx.resv); CTX.open = ctx && ctx.open;
    MINE.then(function (r) {
      var tg = r && r.target && r.target.state === 'ok' ? r.target : null;
      if (!tg || !tg.rows || !list.isConnected) return;
      var byCid = {}; cards.forEach(function (x) { byCid[x.cid] = x; });
      var mine = {}; tg.rows.forEach(function (m) { if (byCid[m.customerId]) mine[m.customerId] = 1; });
      //   ★担当の会員を未予約の多い順に先頭へ。それ以外（担当なし・予約だけの会員）は今の順のまま後ろ
      var rest = null; cards.forEach(function (x) { if (!rest && !mine[x.cid] && x.el && x.el.parentNode === list) rest = x.el; });
      tg.rows.forEach(function (m) {
        var x = byCid[m.customerId]; if (!x || !x.el) return;
        list.insertBefore(x.el, rest);
        var nm = x.el.querySelector('.nm');
        if (nm && !x.el.querySelector('.num-rowinfo')) {
          var wrap = el('span', 'num-nmwrap'); nm.parentNode.insertBefore(wrap, nm); wrap.appendChild(nm);
          memberLines(m).forEach(function (d) { d.className = 'num-rowinfo'; wrap.appendChild(d); });
        }
      });
    });
  }
  function kindLabel(m) { return m.kind === 'ticket' ? '回数券' : (m.kind === 'monthly' ? '月額' : '契約なし'); }
  /** 会員1人の今月を2行で：1行目＝未予約・契約・済・これから／2行目＝次回 */
  function memberLines(m) {
    var a = el('span'); a.setAttribute('data-num-member', m.customerId);
    var parts = [];
    if (m.state === 'ok') parts.push(el('span', m.unbooked > 0 ? 'num-ub' : '', '未予約 ' + m.unbooked));
    else if (m.state === 'freq_missing') parts.push(el('span', '', '頻度の未記入'));
    else if (m.state === 'checking') parts.push(el('span', '', '確認中'));
    else if (m.state === 'paused') parts.push(el('span', '', '休会'));
    parts.push(el('span', '', kindLabel(m)));
    if (m.state === 'ok' || m.state === 'freq_missing') { parts.push(el('span', '', '済 ' + m.done)); parts.push(el('span', '', 'これから ' + m.upcoming)); }
    parts.forEach(function (p, i) { if (i) a.appendChild(document.createTextNode(' ・ ')); a.appendChild(p); });
    var nx = CTX.next[m.customerId];
    var b = el('span', '', nx ? '次回 ' + nx.label : '次回 なし'); b.setAttribute('data-num-next', m.customerId);
    return [a, b];
  }

  // ================================================================ 数字の画面（下のタブの 自分・店舗・体験・経営）
  var V = { root: null, tab: 'mine', cache: {}, at: {}, pend: {} };
  function open(tab, first) {
    ensureCss();
    NAV.ok = true;   // 開ける＝n_mine が通った（入口から）
    close(true);
    V.root = el('div', 'num-root'); V.root.id = 'numRoot';
    document.body.appendChild(V.root);
    //   ★開いた時点で 自分・店舗（オーナーは経営も）を並行して先に読む。切り替えたら読んだ結果をすぐ描く（2026-12-18 オーナー「遅い」）
    //     開き直したら読み直す（閉じる前の結果は使わない＝古い数字を出さない。読み直しは Worker の作り置きで速い）
    V.cache = {}; V.at = {}; V.pend = {};
    if (first) { V.cache.mine = first; V.at.mine = Date.now(); }
    show(tab || 'mine');
    PREFETCH.forEach(function (id) { load(id); });
  }
  var PREFETCH = ['mine', 'store', 'all'];
  /** そのタブの応答を1回だけ読む（読み中は同じ約束を返す）。オーナーだけのタブはオーナーだけ */
  function load(tab) {
    var t = TABS.filter(function (x) { return x.id === tab; })[0];
    if (!t || !t.action || (t.owner && !isOwner())) return null;
    if (V.cache[tab]) return Promise.resolve(V.cache[tab]);
    if (V.pend[tab]) return V.pend[tab];
    V.pend[tab] = post(t.action).then(function (r) {
      delete V.pend[tab];
      if (r && r.success) { V.cache[tab] = r; V.at[tab] = Date.now(); if (r.month) V.month = r.month; }
      return r;
    });
    return V.pend[tab];
  }
  function close(keep) { if (V.root && V.root.parentNode) V.root.parentNode.removeChild(V.root); V.root = null; if (!keep) navSync(); }
  function show(tab) {
    var t = TABS.filter(function (x) { return x.id === tab; })[0];
    if (!t || (t.owner && !isOwner())) return;
    V.tab = tab;
    navSync();
    if (V.cache[tab]) return paint(V.cache[tab]);
    if (!t.action) return paint(null);
    paint(null);
    load(tab).then(function (r) { if (!V.root || V.tab !== tab) return; paint(r); });
  }
  function paint(r) {
    if (!V.root) return;
    var w = el('div', 'num-wrap');
    var hd = el('div', 'num-head');
    var back = el('button', 'num-back', '←'); back.type = 'button'; back.setAttribute('aria-label', '戻る');
    back.onclick = V.tab === 'person' ? function () { show('all'); } : function () { close(); };
    hd.appendChild(back);
    var mk = (r && r.month) || V.month || (V.cache.mine && V.cache.mine.month) || '';
    hd.appendChild(el('b', '', (monthLabel(mk) || '今月') + 'の数字'));
    var upd = r && r.sessions && r.sessions.updatedAt ? r.sessions.updatedAt : (r && r.now);
    hd.appendChild(el('span', 'num-upd', '最終 ' + hm(upd)));
    w.appendChild(hd);
    if (!r) w.appendChild(el('div', 'num-card', '…'));
    else if (!r.success) w.appendChild(el('div', 'num-card num-warn', '読めませんでした'));
    else if (V.tab === 'mine' || V.tab === 'person') mine(w, r);
    else if (V.tab === 'store') store(w, r);
    else if (V.tab === 'trial') trial(w, r);
    else all(w, r);
    V.root.innerHTML = ''; V.root.appendChild(w);
  }

  /** 担当したセッション（全種別）・店舗のセッション（全種別）：実施済み・これから・前月の同じ日まで（実施）・種別。種別の分からない予定は注意の色 */
  function sessionsCard(w, s, title) {
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'sessions');
    c.appendChild(el('div', 'num-h', title));
    if (s && s.state === 'ok') {
      kv(c, '実施済み', s.done + '回', '', 'ss-done');
      kv(c, 'これから', s.upcoming + '回', '', 'ss-upcoming');
      if (typeof s.prevSameDay === 'number') {
        var dlt = s.done - s.prevSameDay;
        kv(c, '前月の同じ日まで（実施）', s.prevSameDay + '回（' + (dlt >= 0 ? '+' : '') + dlt + '）', '', 'ss-prev');
      }
      var g = {}, unk = Number(s.unknown || 0);
      Object.keys(s.byType || {}).forEach(function (k) { var x = GROUP[k]; if (!x) { unk += Number(s.byType[k] || 0); return; } g[x] = (g[x] || 0) + Number(s.byType[k] || 0); });
      GROUP_ORDER.forEach(function (k) { if (g[k]) kv(c, k, g[k] + '回', 'ind'); });
      if (unk > 0) { var u = kv(c, '種別の分からない予定', unk + '件', 'ind', 'ss-unknown'); u.className += ' num-ub'; u.parentNode.querySelector('.k').className += ' num-ub'; }
    } else {
      kv(c, '実施済み', '—');
      c.appendChild(el('div', 'num-sub', '最終 ' + hm(s && s.updatedAt)));
    }
    w.appendChild(c);
  }
  // 報酬の見込み（担当したセッションの報酬・reward.js）：点線の枠・淡い紺の札・「〜」
  function estimateCard(w, mk, e) {
    if (!e || e.state === 'hidden') return;
    var chk = e.state === 'ok' && e.unresolved > 0;
    var c = el('div', 'num-card num-est' + (chk ? ' num-chk' : '')); c.setAttribute('data-num', 'estimate');
    var h = el('div', 'num-h'); h.appendChild(el('span', '', monthLabel(mk))); h.appendChild(el('span', 'num-tag', '報酬の見込み')); c.appendChild(h);
    if (e.state === 'ok') {
      //   ★確認中があるときは金額の同じ行に「確認中 N件は含まず」・札も確認中の色（抜けた金額をふつうの見込みと同じ見た目で出さない・関門② 高1）
      var ar = el('div', 'num-amtrow'); ar.setAttribute('data-num', 'amount');
      ar.appendChild(el('span', 'num-amt', '報酬 〜' + yen(e.amount)));
      if (chk) ar.appendChild(el('span', 'num-excl', '確認中 ' + e.unresolved + '件は含まず'));
      if (e.transferProvisional > 0) ar.appendChild(el('span', 'num-excl', '暫定の振替 ' + e.transferProvisional + '件'));
      c.appendChild(ar);
      kv(c, 'うち実施済み（報酬）', yen(e.doneAmount));
    } else c.appendChild(el('div', 'num-amt', '—'));
    w.appendChild(c);
  }
  // 報酬（確定）：実線の枠・紺の札・「✓」・締めた日
  function closedCard(w, cl) {
    if (!cl) return;
    var c = el('div', 'num-card num-fix'); c.setAttribute('data-num', 'closed');
    var h = el('div', 'num-h'); h.appendChild(el('span', '', monthLabel(cl.month) + 'の報酬')); h.appendChild(el('span', 'num-tag', '確定 ✓')); c.appendChild(h);
    if (cl.state === 'ok') { c.appendChild(el('div', 'num-amt', '報酬 ' + yen(cl.amount))); c.appendChild(el('div', 'num-sub', md(cl.closedAt) + ' 締め')); }
    else c.appendChild(el('div', 'num-sub', '締め待ち'));
    w.appendChild(c);
  }
  function membersCard(w, m, label) {
    if (!m) return;
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'members');
    c.appendChild(el('div', 'num-h', label || '担当会員'));
    var v = el('div'); v.appendChild(el('span', 'num-big', m.count)); v.appendChild(el('span', 'num-unit', '人'));
    v.appendChild(el('span', 'num-sub', m.state === 'ok' ? '今月 +' + m.plus + ' / −' + m.minus : '今月 —'));
    c.appendChild(v);
    w.appendChild(c);
  }
  /** 店舗の売上の見込み（店舗の合計だけ・月額／回数券／その他・確認中 N件）。出せないときは「—」（I-NUM2）・トレーナーに隠す回は行ごと出さない */
  function salesBody(c, sa, noHead) {
    if (!sa || sa.state === 'hidden') return;
    if (!noHead) c.appendChild(el('div', 'num-h2', '売上（店舗）'));
    var b = c.appendChild(el('div')); b.setAttribute('data-num', 'sales');
    if (sa.state !== 'ok') { kv(b, '売上の見込み（店舗）', '—'); return; }
    kv(b, '売上の見込み（店舗）', yen(sa.total));
    kv(b, '月額の売上', yen(sa.monthly), 'ind'); kv(b, '回数券の売上', yen(sa.ticket), 'ind'); kv(b, 'その他の売上', yen(sa.other), 'ind');
    if (sa.unresolved > 0) c.appendChild(el('span', 'num-chip', '確認中 ' + sa.unresolved + '件は売上に含まない'));
  }
  /** 担当ごとの未予約（多い順）：名前・未予約（24px・注意の色／0 は紺）・棒・あるべき・実施済み・予約・会員 N人。onPick があれば押せる（オーナー） */
  function trainerList(w, list, onPick) {
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'trainer-unbooked');
    c.appendChild(el('div', 'num-h', '担当ごとの未予約'));
    var xs = (list || []).filter(function (t) { return t && t.target && t.target.state === 'ok'; })
      .sort(function (a, b) { return (b.target.unbooked - a.target.unbooked) || String(a.trainerId).localeCompare(String(b.trainerId)); });
    xs.forEach(function (t) {
      var x = t.target;
      var row = el(onPick ? 'button' : 'div', 'num-trow'); row.setAttribute('data-tid', t.trainerId);
      if (onPick) { row.type = 'button'; row.onclick = function () { onPick(t); }; }
      var hd = el('div', 'hd'); hd.appendChild(el('span', 'nm', t.trainerId === '?' ? '担当なし' : t.name));
      hd.appendChild(el('span', 'n' + (x.unbooked > 0 ? '' : ' zero'), x.unbooked > 0 ? '未予約 ' + x.unbooked : '0 取り切り'));
      row.appendChild(hd);
      row.appendChild(bar(x));
      var meta = el('div', 'meta');
      ['あるべき ' + x.target, '実施済み ' + x.done, '予約 ' + x.upcoming, '会員 ' + x.members + '人'].forEach(function (s) { meta.appendChild(el('span', '', s)); });
      if (x.freqMissing > 0) meta.appendChild(el('span', '', '頻度の未記入 ' + x.freqMissing));
      if (x.checking > 0) meta.appendChild(el('span', '', '確認中 ' + x.checking));
      if (t.next) {
        var ns = el('span', '', '翌月 ' + t.next.target + '回'); ns.setAttribute('data-num', 'next-row'); meta.appendChild(ns);
        if (t.next.down && t.next.down.withdraw > 0) meta.appendChild(el('span', '', '退会 −' + t.next.down.withdraw));
        if (t.next.down && t.next.down.pause > 0) meta.appendChild(el('span', '', '休会 −' + t.next.down.pause));
      }
      row.appendChild(meta);
      c.appendChild(row);
    });
    w.appendChild(c);
  }

  // ---------------------------------------------------------------- 自分のタブ：自分の数字の全部（決定0299 追記 2026-12-18）
  //   担当会員の契約の枠 → 担当会員ごとの今月（押すと今と同じお客様の詳細）→ 報酬 → 担当したセッション（全種別）
  //   ★経営の「担当ごとの報酬」を押した画面（person）も同じ中身（オーナーだけ・n_all の担当の行から）
  function mine(w, r) {
    var tg = r.target && r.target.state === 'ok' ? r.target : null;
    var ml = monthLabel(r.month);
    if (!r.target) { sessionsCard(w, r.sessions, '担当したセッション（全種別）'); estimateCard(w, r.month, r.estimate); closedCard(w, r.closed); membersCard(w, r.members); return; }
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'target');
    c.appendChild(el('div', 'num-h', '担当会員の契約の枠（' + ml + '）' + (r.trainerName ? ' ' + r.trainerName : '')));
    if (!tg) c.appendChild(el('div', 'num-big', '—')); else { frameBody(c, tg, true, tg.rows || null); nextBlock(c, r.next); }
    w.appendChild(c);
    if (tg && tg.rows) memberList(w, r, tg);
    if (tg && tg.yen) {
      var rc = el('div', 'num-card'); rc.setAttribute('data-num', 'reward');
      rc.appendChild(el('div', 'num-h', '報酬（' + ml + '）'));
      kv(rc, '報酬の見込み', yen(tg.yen.booked), 'top', 'reward-est');
      kv(rc, '実施済みの報酬', yen(tg.yen.done), 'ind');
      kv(rc, '予約（これから）の報酬', yen(tg.yen.booked - tg.yen.done), 'ind');
      kv(rc, '未予約の分の報酬', yen(tg.yen.unbooked));
      if (tg.yenExcluded > 0) {
        if (tg.rows) { var yb = el('div'); var yc = el('button', 'num-chip num-chipbtn', '確認中 ' + tg.yenExcluded + '人は報酬に含まない'); yc.type = 'button'; yc.setAttribute('data-num-chip', 'yen'); yc.onclick = function () { memberToggle(yb, 'yen', tg.rows); }; rc.appendChild(yc); rc.appendChild(yb); }
        else rc.appendChild(el('span', 'num-chip', '確認中 ' + tg.yenExcluded + '人は報酬に含まない'));
      }
      var cl = r.closed || {};
      kv(rc, monthLabel(cl.month) + 'の報酬（確定）', cl.state === 'ok' ? '✓ ' + yen(cl.amount) : '締め待ち', '', 'reward-closed');
      w.appendChild(rc);
    } else closedCard(w, r.closed);
    sessionsCard(w, r.sessions, '担当したセッション（全種別）');
    ratesCard(w, r.rates, '契約率・継続率（自分）', 'mine');
  }
  /** 担当会員ごとの今月（未予約の多い順）。押すと今と同じお客様の詳細（index.html の renderCustomerDetail を ctx.open で） */
  function memberList(w, r, tg) {
    var l = el('div', 'num-card'); l.setAttribute('data-num', 'members-list');
    var shown = tg.rows.filter(function (m) { return m.state !== 'excluded'; });
    l.appendChild(el('div', 'num-h', '担当会員ごとの今月（' + shown.length + '人）'));
    var okRows = tg.rows.filter(function (m) { return m.state === 'ok'; });
    var st = el('div'); st.setAttribute('data-num', 'members-stats');
    kv(st, '消化率（予約済み÷あるべき）', tg.target > 0 ? Math.round(tg.booked * 100 / tg.target) + '%' : '—');
    kv(st, '1人あたりの実施', okRows.length ? (Math.round(tg.done * 10 / okRows.length) / 10) + '回' : '—');
    if (tg.yen) { var yn = 0, yd = 0; okRows.forEach(function (m) { if (m.unit != null) { yn += m.target * m.unit; yd += m.target; } }); kv(st, '平均単価（1回あたりの報酬）', yd > 0 ? yen(Math.round(yn / yd)) : '—'); }
    l.appendChild(st);
    shown.forEach(function (m) {
      var row = el('button', 'num-mrow'); row.type = 'button'; row.setAttribute('data-num-cust', m.customerId);
      var nm = CTX.names[m.customerId] || '';
      row.appendChild(el('div', 'nm', nm ? nm + ' 様' : '—'));
      var a = el('div', 'num-sub');
      var parts = [];
      if (m.state === 'ok') { parts.push(el('span', m.unbooked > 0 ? 'num-ub' : '', '未予約 ' + m.unbooked)); parts.push(el('span', '', 'あるべき ' + m.target)); }
      else parts.push(el('span', '', m.state === 'freq_missing' ? '頻度の未記入' : m.state === 'paused' ? '休会' : m.state === 'checking' ? '確認中' : '契約なし'));
      parts.push(el('span', '', '済 ' + m.done)); parts.push(el('span', '', 'これから ' + m.upcoming));
      parts.forEach(function (p, i) { if (i) a.appendChild(document.createTextNode(' ・ ')); a.appendChild(p); });
      row.appendChild(a);
      var nx = CTX.next[m.customerId];
      row.appendChild(el('div', 'num-sub', kindLabel(m) + (m.unit != null && tg.yen ? ' ・ 報酬 ' + yen(m.unit) + '/回' : '') + ' ・ ' + (nx ? '次回 ' + nx.label : '次回 なし')));
      if (nm && typeof CTX.open === 'function') row.onclick = function () { close(); CTX.open(m.customerId, nm); };
      l.appendChild(row);
    });
    w.appendChild(l);
  }
  // ---------------------------------------------------------------- 店舗のタブ（トレーナー全員）：店舗全体の回数と売上。金額は売上の店舗の合計だけ
  function store(w, r) {
    var ml = monthLabel(r.month);
    if (!r.target) { sessionsCard(w, r.sessions, '店舗のセッション（全種別）'); membersCard(w, r.members, '店舗の会員'); return; }
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'store-total');
    c.appendChild(el('div', 'num-h', '店舗の契約の枠（' + ml + '）'));
    if (r.target.state !== 'ok') c.appendChild(el('div', 'num-big', '—')); else { frameBody(c, r.target, true); nextBlock(c, r.next); }
    w.appendChild(c);
    //   ★担当なしの会員の行は出さない（経営タブの管理へ）。翌月は nextTrainers（数だけ）を担当の ID で引く
    var nxBy = {};
    (r.nextTrainers || []).forEach(function (x) { if (x && x.next && x.next.state === 'ok') nxBy[x.trainerId] = x.next; });
    trainerList(w, (r.target.trainers || []).filter(function (t) { return t.trainerId !== '?'; }).map(function (t) { return { trainerId: t.trainerId, name: t.name, target: t, next: nxBy[t.trainerId] || null }; }), null);
    if (r.sales && r.sales.state !== 'hidden') {
      var sc = el('div', 'num-card'); sc.setAttribute('data-num', 'store-sales');
      sc.appendChild(el('div', 'num-h', '店舗の売上（' + ml + '）'));
      salesBody(sc, r.sales, true);
      w.appendChild(sc);
    }
    sessionsCard(w, r.sessions, '店舗のセッション（全種別）');
    membersCard(w, r.members, '店舗の会員');
    ratesCard(w, r.rates, 'トレーナーごとの契約率・継続率', 'store');
  }
  // ---------------------------------------------------------------- 契約率・継続率（設計84 §30・決定0313）
  //   ★率だけを大きく出さない：分子・分母・期間を必ず添える。分母10未満＝データ不足（件数は出す）・3未満＝件数も出さない（Worker が数を返さない）
  //   ★色は中立（注意の色を使わない）。会員の名前・個別の行は出さない
  function pct(x) { return Math.round(x * 1000) / 10 + '%'; }
  function rateVal(v, dash) { return !v ? '—' : v.state === 'ok' ? pct(v.rate) : v.state === 'thin' ? 'データ不足' : v.state === 'suppressed' ? '件数が少ない' : (dash || '—'); }
  //   ★関門③ 条件1（2026-12-24）：カードの先頭に「暫定の集計」を常に1行。集計の決まりは題の隣の「?」に畳む（説明文を常に並べない・app-ui E1）
  //     母集団は体験の記録（trial_log・設計84 §30-1c）。12/8 より前は遡って入れた行
  //   ★期間（設計84 §30-1d・2026-12-27 オーナー）：全期間（window.all）。古い Worker（window.days）の間は「直近N日」のまま出す（反映の順で嘘を出さない）
  function rateSpan(W) { return W && W.all ? '全期間' : '直近' + ((W && W.days) || 90) + '日'; }
  var RATE_RULES = function (W) { return [
    W && W.all ? '契約率は全期間（体験の記録の最初の体験から今まで）・来店した体験が分母' : '契約率は' + rateSpan(W) + '・来店した体験が分母',
    '体験は体験の記録から数えます（12/8 より前は遡って入れた分）。結果が空の体験は結果の未入力として率に入れていません',
    '予約の表・締めの明細にあって体験の記録に無い体験は、件数だけ出して率に入れていません',
    '来店10件未満はデータ不足、3件未満は件数も出しません',
    '継続率は月初の名簿の写しがある月だけ・今月は途中'
  ]; };
  function ratesHead(c, R, title) {
    var h = el('div', 'num-h'); h.appendChild(el('span', '', title));
    var q = el('button', 'num-q num-qh', '?'); q.type = 'button'; q.setAttribute('aria-label', '集計の決まり'); q.setAttribute('aria-expanded', 'false'); q.setAttribute('data-num', 'rate-rules-q');
    h.appendChild(q); c.appendChild(h);
    var n = el('div', 'num-sub num-note', '暫定の集計です（評価の確定値ではありません）'); n.setAttribute('data-num', 'rate-caveat'); c.appendChild(n);
    var box = el('div', 'num-rules'); box.setAttribute('data-num', 'rate-rules'); box.hidden = true;
    RATE_RULES(R && R.window).forEach(function (t) { box.appendChild(el('div', 'num-sub', t)); });
    c.appendChild(box);
    q.onclick = function () { box.hidden = !box.hidden; q.setAttribute('aria-expanded', box.hidden ? 'false' : 'true'); };
  }
  function ratesCard(w, R, title, key) {
    if (!R) return;
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'rates-' + key);
    ratesHead(c, R, title);
    if (R.state !== 'ok') { c.appendChild(el('div', 'num-sub', '—')); w.appendChild(c); return; }
    //   全期間は年をまたぐ＝始まりの年が終わりと違えば年を添える
    var y0 = new Date(Number(R.window.from) + 9 * 3600000).getUTCFullYear(), y1 = new Date(Number(R.window.to) + 9 * 3600000).getUTCFullYear();
    var per = (y0 !== y1 ? y0 + '/' : '') + md(R.window.from) + '〜' + md(R.window.to);
    var curMk = new Date(Number(R.window.to) + 9 * 3600000).toISOString().slice(0, 7);
    //   記録に無い体験を照らした締めの明細の月と、担当が決まらない体験の件数（率に入れていない）
    var cm = (R.calMonths || []).map(monthLabel).join('・');
    //   ★関門③ 条件2：明細を読めなかった（closedState 'error'）は「まだ締めた月が無い」と分ける
    var head = el('div', 'num-sub', '記録に無い体験の照合：' + (R.closedState === 'error' ? '確認中（明細を読めませんでした）' : cm ? cm + 'の締めの明細と予約の表' : '予約の表だけ（まだ締めた月が無い）') + (R.unassigned ? ' ・ 担当不明の体験 ' + R.unassigned + '件（率に入れていない）' : ''));
    head.setAttribute('data-num', 'rate-cal'); c.appendChild(head);
    (R.trainers || []).forEach(function (t) {
      var row = el('div', 'num-mrow'); row.setAttribute('data-rate-tid', t.trainerId);
      if (key === 'store') row.appendChild(el('div', 'nm', t.trainerId === '?' ? '担当なし' : t.name));
      var ct = t.contract || {};
      kv(row, '契約率（' + rateSpan(R.window) + '）', rateVal(ct, ct.state === 'checking' ? '確認中' : '—'), '', 'rate-contract');
      if (ct.state === 'ok' || ct.state === 'thin') row.appendChild(el('div', 'num-sub', '入会 ' + ct.num + '／来店 ' + ct.den + '・' + per));
      var ex = [];
      if (ct.unentered) ex.push('結果の未入力 ' + ct.unentered + '件');
      if (ct.noshow) ex.push('来なかった ' + ct.noshow + '件');
      if (ct.mismatch) ex.push('予約と結果の食い違い ' + ct.mismatch + '件');
      if (ct.typeUnknown) ex.push('判定できない予定 ' + ct.typeUnknown + '件あり');
      if (ct.notInLog) ex.push('記録に無い体験 ' + ct.notInLog + '件（率に入れていない）');
      if (ct.excluded) ex.push('対象外（体験報酬なし・体験ではないを含む） ' + ct.excluded + '件（率に入れていない）');   // 設計120（12-26：契約率は体験ではないも scope=excluded で同じ数に入る）
      if (t.hpb) ex.push('締めていない月の HPB の予約 ' + t.hpb + '件（参考・記録に入った分は率に含む）');
      if (ct.unlinkable) ex.push('結べない明細 ' + ct.unlinkable + '件（率に入れていない）');
      if (ct.dupRows) ex.push('予約の表の重なった行 ' + ct.dupRows + '行（1つとして数えた）');
      if (ex.length) { var e = el('div', 'num-sub', ex.join(' ・ ')); e.setAttribute('data-num', 'rate-notes'); row.appendChild(e); }
      var ch = t.churn || { months: [], avg: { state: 'none' } };
      (ch.months || []).forEach(function (m) {
        var bd = Number(String(m.baseDay || '').slice(8, 10)), tags = [];
        if (bd > 1) tags.push(bd + '日から');
        if (m.month === curMk) tags.push('途中');
        var lab = monthLabel(m.month) + (tags.length ? '（' + tags.join('・') + '）' : '');
        kv(row, '退会率 ' + lab, rateVal(m), 'ind', 'rate-churn');
        if (m.state === 'ok' || m.state === 'thin') row.appendChild(el('div', 'num-sub', '退会 ' + m.num + '／在籍 ' + m.den + '・' + monthLabel(m.month) + (m.gone ? '・名簿から消えた ' + m.gone + '人' : '')));
      });
      if (!(ch.months || []).length) kv(row, '退会率', '—', 'ind', 'rate-churn');
      kv(row, '退会率（3か月の平均）', ch.avg && ch.avg.state === 'ok' ? pct(ch.avg.rate) + '（' + ch.avg.months + 'か月）' : '—', 'ind', 'rate-churn-avg');
      c.appendChild(row);
    });
    w.appendChild(c);
  }
  // ---------------------------------------------------------------- 経営のタブ（オーナーだけ）：お金と管理だけ（店舗タブと同じ回数の数字は出さない）
  function all(w, r) {
    var st = r.store || {};
    var ml = monthLabel(r.month);
    var e = st.estimate || {}, f = st.closed || {}, tg = st.target && st.target.state === 'ok' ? st.target : null;
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'store-reward');
    c.appendChild(el('div', 'num-h', '店舗の報酬の合計（' + ml + '・支払い）'));
    kv(c, '報酬の見込み', e.state === 'ok' ? yen(e.amount) : '—', 'top', 'store-reward-est');
    if (e.state === 'ok' && e.unresolved > 0) c.appendChild(el('span', 'num-chip', '確認中 ' + e.unresolved + '件は含まない'));
    if (tg && tg.yen) { kv(c, 'あるべき報酬', yen(tg.yen.target)); kv(c, '未予約の分の報酬', yen(tg.yen.unbooked)); }
    kv(c, monthLabel(f.month) + 'の報酬（確定）', f.state === 'ok' ? '✓ ' + yen(f.amount) : '締め待ち');
    w.appendChild(c);
    //   担当ごとの報酬（金額の多い順）。押すとその人の自分タブと同じ中身
    var c2 = el('div', 'num-card'); c2.setAttribute('data-num', 'all');
    c2.appendChild(el('div', 'num-h', '担当ごとの報酬'));
    var amt = function (t) { return t.estimate && t.estimate.state === 'ok' ? Number(t.estimate.amount) : -1; };
    (r.trainers || []).filter(function (t) { return t.trainerId !== '?'; }).slice().sort(function (a, b) { return (amt(b) - amt(a)) || String(a.trainerId).localeCompare(String(b.trainerId)); }).forEach(function (t) {
      var row = el('button', 'num-trow'); row.type = 'button'; row.setAttribute('data-tid', t.trainerId);
      var hd = el('div', 'hd'); hd.appendChild(el('span', 'nm', t.name));
      var es = t.estimate || {};
      var v = el('span', 'v', es.state === 'ok' ? '報酬 ' + yen(es.amount) : '報酬 —'); v.setAttribute('data-num', 'est-row'); hd.appendChild(v);
      row.appendChild(hd);
      var meta = el('div', 'meta');
      if (t.target && t.target.state === 'ok' && t.target.yen) meta.appendChild(el('span', '', '未予約の分の報酬 ' + yen(t.target.yen.unbooked)));
      if (es.state === 'ok' && es.unresolved > 0) meta.appendChild(el('span', 'num-chip', '確認中 ' + es.unresolved + '件は含まず'));
      if (es.state === 'ok' && es.transferProvisional > 0) meta.appendChild(el('span', '', '暫定の振替 ' + es.transferProvisional + '件'));
      if (t.closed && t.closed.state === 'ok') meta.appendChild(el('span', '', '確定の報酬 ✓' + yen(t.closed.amount)));
      row.appendChild(meta);
      row.onclick = function () {
        V.cache.person = { success: true, month: r.month, now: r.now, target: t.target, sessions: t.sessions, closed: t.closed, members: t.members, trainerName: t.name };
        show('person');
      };
      c2.appendChild(row);
    });
    w.appendChild(c2);
    //   管理：担当なしの会員・金額の確認中・頻度の未記入・答え合わせの差・売上の見込み（途中の値）
    var q = (r.trainers || []).filter(function (t) { return t.trainerId === '?'; })[0];
    var bad = (r.reconcile || []).filter(function (x) { return x.state === 'blocked'; });
    var m = el('div', 'num-card'); m.setAttribute('data-num', 'admin');
    m.appendChild(el('div', 'num-h', '管理'));
    var qu = q && q.target && q.target.state === 'ok' ? q.target.unbooked : null;
    if (qu != null) { var u = kv(m, '担当なしの会員（未予約）', qu + '回', '', 'admin-unassigned'); if (qu > 0) u.className += ' num-ub'; }
    if (tg) {
      //   オーナーだけ：押すと全員分の会員の一覧（担当ごとの行をまとめる・担当なしも）
      var allRows = []; (r.trainers || []).forEach(function (t) { if (t.target && t.target.rows) allRows = allRows.concat(t.target.rows); });
      var ab = el('div');
      [['yen', '金額の確認中の会員', tg.yenExcluded, 'admin-yen-checking'], ['checking', '確認中の会員', tg.checking, 'admin-checking'], ['freq_missing', '頻度の未記入', tg.freqMissing, 'admin-freq'], ['paused', '休会', tg.paused, 'admin-paused']].forEach(function (x) {
        if (!(x[2] > 0)) { kv(m, x[1], (x[2] || 0) + '人', '', x[3]); return; }
        var b = el('button', 'num-kv num-kvbtn'); b.type = 'button'; b.setAttribute('data-num', x[3]); b.setAttribute('data-num-chip', x[0]);
        b.appendChild(el('span', 'k', x[1])); b.appendChild(el('span', 'v', x[2] + '人 ›'));
        b.onclick = function () { memberToggle(ab, x[0], allRows); };
        m.appendChild(b);
      });
      m.appendChild(ab);
    }
    kv(m, '答え合わせの差', bad.length + '件', '', 'admin-reconcile');
    var sa = st.sales;
    if (sa) kv(m, '売上の見込み' + (sa.partial ? '（途中の値）' : '（店舗）'), sa.state === 'ok' ? yen(sa.total) : '—', '', 'admin-sales');
    w.appendChild(m);
    if (bad.length) reconCard(w, r, bad);
  }
  //   答え合わせの差（オーナーだけ）：行の内訳と理由を項目名つきで・担当は名前・差の向き（予約システム − billing）。押すと行ごとの明細（n_recon・氏名なし）
  var WHY = { not_truth: '正本がまだ台帳', ledger_only: '予約システムにだけ', calendar_only: 'billing にだけ（カレンダー）', not_imported: 'billing にだけ（取り込めていない）', unknown: 'billing にだけ（判定できない）',
    no_key: '結べない', amount_diff: '金額が違う', trainer_diff: '担当が違う', summary_missing: '店舗のまとめが無い', bookings_none: '予約の材料が無い', schema: '契約の写しの見出しが読めない' };
  function whyLabel(k) {
    if (WHY[k]) return WHY[k];
    if (/^summary:/.test(k)) return '店舗のまとめの違い（' + k.slice(8) + '）';
    if (/^unresolved:/.test(k)) return '金額を決められない（' + k.slice(11) + '）';
    if (/^contracts_/.test(k)) return '契約の写しが使えない（' + k.slice(10) + '）';
    return k;
  }
  function reconCard(w, r, bad) {
    var names = {}; (r.trainers || []).forEach(function (t) { names[t.trainerId] = t.name; });
    var d = el('div', 'num-card'); d.setAttribute('data-num', 'reconcile');
    d.appendChild(el('div', 'num-h', '答え合わせの差'));
    bad.forEach(function (x) {
      var who = x.trainer_key === '*' ? '店舗' : x.trainer_key === '?' ? '担当不明' : (names[x.trainer_key] || '担当不明');
      var money = x.kind === 'reward' ? '報酬' : '売上';
      var row = el('button', 'num-trow'); row.type = 'button'; row.setAttribute('data-recon', x.month_key + ':' + x.kind + ':' + x.trainer_key);
      var hd = el('div', 'hd'); hd.appendChild(el('span', 'nm', monthLabel(x.month_key) + ' ' + money + ' ' + who));
      hd.appendChild(el('span', 'v', '差 ' + money + ' ' + yen(x.diff_yen))); row.appendChild(hd);
      row.appendChild(el('div', 'num-sub', '差は 予約システム − billing'));
      var box = el('div'); box.setAttribute('data-num', 'recon-kinds');
      [['worker_only_n', '予約システムにだけ'], ['billing_only_n', 'billing にだけ'], ['amount_diff_n', '金額が違う'], ['no_key_n', '結べない']].forEach(function (k) { if (Number(x[k[0]]) > 0) kv(box, k[1], x[k[0]] + '行', 'ind'); });
      row.appendChild(box);
      var rs = (x.blocked && x.blocked.reasons) || {};
      var rb = el('div'); rb.setAttribute('data-num', 'recon-why');
      Object.keys(rs).forEach(function (k) { rb.appendChild(el('span', 'num-chip', whyLabel(k) + ' ' + rs[k] + '件')); });
      row.appendChild(rb);
      var det = el('div'); det.setAttribute('data-num', 'recon-lines');
      row.onclick = function () {
        if (det.childNodes.length) { det.innerHTML = ''; return; }
        det.appendChild(el('div', 'num-sub', '…'));
        postBody('n_recon', { month: x.month_key, kind: x.kind, trainer: x.trainer_key }).then(function (v) {
          det.innerHTML = '';
          if (!v || !v.success || v.state !== 'ok') { det.appendChild(el('div', 'num-sub', '明細を読めませんでした')); return; }
          var WHERE = { both: '両方', worker: '予約システムにだけ', billing: 'billing にだけ' };
          (v.lines || []).forEach(function (l) {
            var li = el('div', 'num-sub'); li.setAttribute('data-recon-line', '1');
            li.textContent = (l.at ? md(l.at) + ' ' + ('0' + new Date(l.at + 9 * 3600000).getUTCHours()).slice(-2) + ':' + ('0' + new Date(l.at + 9 * 3600000).getUTCMinutes()).slice(-2) : '日時なし') + ' ・ ' + (l.type || '種別なし')
              + ' ・ 予約システム ' + money + ' ' + (l.worker == null ? '—' : yen(l.worker)) + ' ・ billing ' + money + ' ' + (l.billing == null ? '—' : yen(l.billing)) + ' ・ ' + (WHERE[l.where] || l.where) + '（' + whyLabel(l.why) + '）';
            det.appendChild(li);
          });
          if (v.truncated) det.appendChild(el('div', 'num-sub', 'ほか ' + (v.total - v.lines.length) + '行'));
          if (!(v.lines || []).length) det.appendChild(el('div', 'num-sub', '行の違いはありません'));
        });
      };
      d.appendChild(row); d.appendChild(det);
    });
    w.appendChild(d);

  }

  // 体験（設計90）：判定できないときは数を出さない（確認中・—・まだ無い）。未入力・未結合は推定せずそのまま
  var REASON = { price: '料金', access: '時間・距離', schedule: '日程', effect: '効果に不安', other_gym: '他を検討', family: '家族と相談', other: 'その他' };
  function trial(w, r) {
    if (r.state !== 'ok') {
      var c0 = el('div', 'num-card'); c0.setAttribute('data-num', 'trial-state');
      c0.appendChild(el('div', 'num-h', '体験'));
      c0.appendChild(el('div', 'num-big', r.state === 'checking' ? '確認中' : (r.state === 'none' ? 'まだありません' : '—')));
      if (r.state === 'stale') c0.appendChild(el('div', 'num-sub', '最終 ' + hm(r.sentAt)));
      w.appendChild(c0); return;
    }
    (r.months || []).forEach(function (m) {
      var t = m.total, c = el('div', 'num-card'); c.setAttribute('data-num', 'trial'); c.setAttribute('data-month', m.month);
      c.appendChild(el('div', 'num-h', monthLabel(m.month) + 'の体験（HPB は含まない）'));
      var line = el('div');
      line.appendChild(el('span', 'num-big', t.trials)); line.appendChild(el('span', 'num-unit', '体験'));
      line.appendChild(el('span', 'num-big', t.came)); line.appendChild(el('span', 'num-unit', '来店'));
      line.appendChild(el('span', 'num-big', t.joined)); line.appendChild(el('span', 'num-unit', '入会'));
      c.appendChild(line);
      c.appendChild(el('div', 'num-sub', '検討中 ' + t.considering + ' ・ 見送り ' + t.declined + ' ・ 未入力 ' + (t.unentered + t.outcomeUnentered) + ' ・ 来なかった ' + t.noshow + ' ・ 予定 ' + t.upcoming));
      var rs = Object.keys(t.reasons || {}).map(function (k) { return (REASON[k] || k) + ' ' + t.reasons[k]; });
      //   理由は1件に複数ありうる＝各理由の数の合計は見送りの件数を超えうる。母数（見送りの件数）を並べる
      if (rs.length) c.appendChild(el('div', 'num-sub', '見送りの理由（見送り ' + t.declined + ' 件・重ねて数える） ' + rs.join(' ・ ')));
      if (t.unlinked) c.appendChild(el('div', 'num-sub num-warn', '未結合 ' + t.unlinked));
      if (m.excluded) { var exn = el('div', 'num-sub', '対象外（体験報酬なし） ' + m.excluded + '件（数えていない）'); exn.setAttribute('data-num', 'trial-excluded'); c.appendChild(exn); }   // 設計120
      if (m.notTrial) { var ntn = el('div', 'num-sub', '体験ではない ' + m.notTrial + '件（数えていない）'); ntn.setAttribute('data-num', 'trial-not'); c.appendChild(ntn); }   // 設計120（12-26）
      [['source', '流入元'], ['referrer', '紹介者']].forEach(function (d) {
        var o = (m.by || {})[d[0]] || {};
        Object.keys(o).sort().forEach(function (k) {
          var x = o[k], row = el('div', 'num-row');
          row.appendChild(el('span', 'nm', d[1] + ' ' + k));
          row.appendChild(el('span', '', '体験 ' + x.trials + ' ・ 来店 ' + x.came + ' ・ 入会 ' + x.joined + ' ・ 未入力 ' + (x.unentered + x.outcomeUnentered)));
          c.appendChild(row);
        });
      });
      w.appendChild(c);
    });
  }


  /** タスクのタブを足す・外すときに下のタブを作り直す（設計113） */
  function rebuild() { if (NAV.el && NAV.el.parentNode) NAV.el.parentNode.removeChild(NAV.el); NAV.el = null; navSync(); }
  window.NumbersUI = { rebuild: rebuild, entry: entry, rows: rows, open: open, close: close, go: go, back: back, sync: navSync, tabs: TABS, build: NUMBERS_BUILD };
})();
