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
  var NUMBERS_BUILD = '2026-12-18b';
  var TABS = [
    { id: 'mine', label: '自分', action: 'n_mine' },
    { id: 'store', label: '店舗', action: 'n_store' },
    { id: 'all', label: '全員', action: 'n_all', owner: true },
    { id: 'trial', label: '体験', action: 'n_trial' },   // 設計90 §9-2：招待・枠を作る・Web の体験（HPB は段4）
    { id: 'members', label: '担当会員', action: 'n_mine', hidden: true },   // 設計84 §23（モック⑧）：「担当会員の枠」から開く。タブの列には出さない
  ];
  var GROUP = { '通常': '通常', 'モニター': '通常', 'チケット': '通常', '体験': '体験', 'HPB体験': '体験', '振替': '振替', 'ペア': 'ペア', '招待': 'その他', 'レンタル': 'その他' };
  var GROUP_ORDER = ['通常', '体験', '振替', 'ペア', 'その他'];

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function yen(n) { return '¥' + Number(n).toLocaleString('ja-JP'); }
  function isOwner() { return !!(typeof state !== 'undefined' && state && state._isOwner); }
  function fresh() { try { var f = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : ''; if (f) idToken = f; } catch (e) {} }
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
    '.num-big{font-size:24px;font-weight:700;line-height:1.2;color:#1c2321}.num-unit{font-size:12px;margin:0 12px 0 4px;color:#5b6661}',
    '.num-sub{font-size:12px;color:#5b6661;margin-top:6px}',
    '.num-kv{display:flex;align-items:baseline;gap:8px;min-height:24px;font-size:14px}',
    '.num-kv .k{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#1c2321}',
    '.num-kv .v{flex:none;white-space:nowrap;font-size:16px}',
    '.num-kv.ind{padding-left:16px}.num-kv.ind .k{color:#5b6661}',
    '.num-kv.top .v{font-size:24px;font-weight:700}',
    '.num-band{display:flex;align-items:baseline;gap:8px;border-radius:10px;padding:8px 12px;margin:8px 0}',
    '.num-band .k{flex:1;min-width:0;white-space:nowrap;font-size:14px}.num-band .v{flex:none;white-space:nowrap;font-size:24px;font-weight:700}',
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
    '.num-amt{font-size:24px;font-weight:700;color:#1c2321}',
    '.num-q{min-height:44px;min-width:44px;border:0;background:transparent;color:#243b66;font-size:14px}',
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
    '.num-trow .n{flex:none;font-size:24px;font-weight:700;color:#bb4630;white-space:nowrap}.num-trow .n.zero{color:#243b66}',
    '.num-trow .meta{font-size:12px;color:#5b6661;display:flex;flex-wrap:wrap;gap:0 10px}.num-trow .meta span{white-space:nowrap}',
    '.num-mrow{padding:10px 0;border-top:1px solid #e7ebf0}.num-mrow:first-of-type{border-top:0}',
    '.num-mrow .nm{font-weight:700;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.num-rowinfo{display:block;font-size:12px;color:#5b6661;font-weight:400;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.num-nmwrap{flex:1;min-width:0}',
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
  function chips(parent, tg) {
    if (tg.checking > 0) parent.appendChild(el('span', 'num-chip', '確認中 ' + tg.checking + '人は含まない'));
    if (tg.freqMissing > 0) parent.appendChild(el('span', 'num-gold', '頻度の未記入 ' + tg.freqMissing + '人'));
    if (tg.paused > 0) parent.appendChild(el('span', 'num-gold', '休会 ' + tg.paused + '人'));
    if (tg.over > 0) parent.appendChild(el('span', 'num-chip', '超過 ' + tg.over + '回'));
  }
  /** 担当会員の契約の枠：セッションの総数（24px）→ 棒 → 予約済み（実施済み・予約〔これから〕）→ 未予約の帯 */
  //   noHead：カードの見出しが既に「〇月の合計（担当会員）」だけのとき（最初のページ）は小見出しを重ねない（2026-12-18）
  function frameBody(c, tg, noHead) {
    if (!noHead) c.appendChild(el('div', 'num-h2', '担当会員の契約の枠'));
    kv(c, 'セッションの総数（契約の枠）', tg.target + '回', 'top', 'target-total');
    c.appendChild(bar(tg));
    kv(c, '予約済み', tg.booked + '回', '', 'booked');
    kv(c, '実施済み', tg.done + '回', 'ind', 'done');
    kv(c, '予約（これから）', tg.upcoming + '回', 'ind', 'upcoming');
    unbookedBand(c, tg.unbooked);
    chips(c, tg);
  }
  /** 報酬（本人とオーナーだけ＝yen がある応答だけ） */
  function rewardBody(c, tg) {
    if (!tg.yen) return;
    c.appendChild(el('div', 'num-h2', '報酬'));
    var b = c.appendChild(el('div')); b.setAttribute('data-num', 'target-yen');
    kv(b, '報酬の見込み（実施済み＋予約）', yen(tg.yen.booked));
    kv(b, '実施済みの報酬', yen(tg.yen.done), 'ind');
    kv(b, '予約（これから）の報酬', yen(tg.yen.booked - tg.yen.done), 'ind');
    kv(b, '未予約の分の報酬', yen(tg.yen.unbooked));
    kv(b, 'あるべき報酬', yen(tg.yen.target));
    if (tg.yenExcluded > 0) c.appendChild(el('span', 'num-chip', '確認中 ' + tg.yenExcluded + '人は報酬に含まない'));
  }

  // ================================================================ 入口（トレーナー画面の一覧の最上段）
  //   ★n_mine の応答に target が無い（NUMBERS_TARGET が off）なら、今までどおりの1行（済・予約）。描く中身を変えない
  //   ★target があれば「今月の合計（担当会員）」のカード（総数・棒・予約済み・未予約）＋「数値を詳しく ›」（設計84 §23・モック⑨〜⑩）
  var MINE = null;   // 入口で読んだ n_mine（rows で一覧を並べ替えるのに使う・一覧を描くたびに読み直す）
  function entry(container) {
    if (!container) return;
    MINE = post('n_mine').then(function (r) {
      if (!r || !r.success) return null;   // NUMBERS・NUMBERS_TRAINER が off（503）・権限なし＝何も出さない
      ensureCss();
      var tg = r.target && r.target.state === 'ok' ? r.target : null;
      if (tg) { container.insertBefore(monthCard(r, tg), container.firstChild); return r; }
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
  function monthCard(r, tg) {
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'month'); c.setAttribute('data-num-entry', '1');
    c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'の合計（担当会員）'));
    frameBody(c, tg, true);
    var m = el('button', 'num-more', '数値を詳しく ›'); m.type = 'button'; m.setAttribute('data-num-more', '1');
    m.onclick = function () { open('mine', r); };
    c.appendChild(m);
    return c;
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
    CTX.names = (ctx && ctx.names) || {}; CTX.next = nextOf(ctx && ctx.resv);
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

  // ================================================================ 数値の画面
  var V = { root: null, tab: 'mine', cache: {}, back: 'mine' };
  function open(tab, first) {
    ensureCss();
    close();
    V.root = el('div', 'num-root'); V.root.id = 'numRoot';
    document.body.appendChild(V.root);
    V.cache = {}; if (first) V.cache.mine = first;
    show(tab || 'mine');
  }
  function close() { if (V.root && V.root.parentNode) V.root.parentNode.removeChild(V.root); V.root = null; }
  function show(tab) {
    V.tab = tab;
    var t = TABS.filter(function (x) { return x.id === tab; })[0];
    if (!t || (t.owner && !isOwner())) return;
    if (V.cache[tab]) return paint(V.cache[tab]);
    paint(null);
    post(t.action).then(function (r) { if (!V.root || V.tab !== tab) return; if (r && r.success) V.cache[tab] = r; paint(r); });
  }
  function paint(r) {
    var w = el('div', 'num-wrap');
    var hd = el('div', 'num-head');
    var back = el('button', 'num-back', '←'); back.type = 'button'; back.setAttribute('aria-label', '戻る'); back.onclick = V.tab === 'members' ? function () { show(V.back || 'mine'); } : close; hd.appendChild(back);
    hd.appendChild(el('b', '', '数値'));
    var upd = r && r.sessions && r.sessions.updatedAt ? r.sessions.updatedAt : (r && r.now);
    hd.appendChild(el('span', 'num-upd', '最終 ' + hm(upd)));
    w.appendChild(hd);
    var tabs = el('div', 'num-tabs');
    TABS.forEach(function (t) {
      if ((t.owner && !isOwner()) || t.hidden) return;
      var b = el('button', 'num-tab' + ((t.id === V.back && V.tab === 'members') || t.id === V.tab ? ' on' : ''), t.label); b.type = 'button'; b.setAttribute('data-num-tab', t.id);
      b.onclick = function () { show(t.id); };
      tabs.appendChild(b);
    });
    w.appendChild(tabs);
    if (!r) w.appendChild(el('div', 'num-card', '…'));
    else if (!r.success) w.appendChild(el('div', 'num-card num-warn', '読めませんでした'));
    else if (V.tab === 'mine') mine(w, r);
    else if (V.tab === 'store') store(w, r);
    else if (V.tab === 'trial') trial(w, r);
    else if (V.tab === 'members') members(w, r);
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
  function salesBody(c, sa) {
    if (!sa || sa.state === 'hidden') return;
    c.appendChild(el('div', 'num-h2', '売上（店舗）'));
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
      row.appendChild(meta);
      c.appendChild(row);
    });
    w.appendChild(c);
  }

  // ---------------------------------------------------------------- 自分のタブ（モック⑩）
  function mine(w, r) {
    var tg = r.target && r.target.state === 'ok' ? r.target : null;
    if (!r.target) { sessionsCard(w, r.sessions, '担当したセッション（全種別）'); estimateCard(w, r.month, r.estimate); closedCard(w, r.closed); membersCard(w, r.members); return; }
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'target');
    c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'の合計（担当会員）'));
    if (!tg) c.appendChild(el('div', 'num-big', '—'));
    else { frameBody(c, tg); rewardBody(c, tg); }
    w.appendChild(c);
    closedCard(w, r.closed);
    sessionsCard(w, r.sessions, '担当したセッション（全種別）');
    if (tg && tg.rows) {
      var go = el('button', 'num-card num-link num-go'); go.type = 'button'; go.setAttribute('data-num', 'members-go');
      go.appendChild(el('span', 'k', '担当会員 ' + tg.members + '人')); go.appendChild(el('span', '', '›'));
      go.onclick = function () { V.cache.members = r; V.back = 'mine'; show('members'); };
      w.appendChild(go);
    } else membersCard(w, r.members);
  }
  // ---------------------------------------------------------------- 店舗のタブ（トレーナー全員・モック⑫）：報酬の行・担当ごとの金額は出さない
  function store(w, r) {
    if (!r.target) { sessionsCard(w, r.sessions, '店舗のセッション（全種別）'); membersCard(w, r.members, '店舗の会員'); return; }
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'store-total');
    c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'の合計（店舗）'));
    if (r.target.state !== 'ok') c.appendChild(el('div', 'num-big', '—'));
    else frameBody(c, r.target);
    salesBody(c, r.sales);
    w.appendChild(c);
    trainerList(w, (r.target.trainers || []).map(function (t) { return { trainerId: t.trainerId, name: t.name, target: t }; }), null);
    sessionsCard(w, r.sessions, '店舗のセッション（全種別）');
    membersCard(w, r.members, '店舗の会員');
  }
  // 担当会員（モック⑧）：概要と会員ごとの今月（未予約の多い順）。推移の段は後半（n_trend）ができるまで出さない
  function members(w, r) {
    var tg = r && r.target;
    if (!tg || tg.state !== 'ok' || !tg.rows) { w.appendChild(el('div', 'num-card', '—')); return; }
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'members-summary');
    c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'の担当会員' + (r.trainerName ? '（' + r.trainerName + '）' : '')));
    kv(c, '会員', tg.members + '人', 'top');
    var mm = r.members || {};
    if (mm.state === 'ok') { kv(c, '入会', '+' + mm.plus + '人', 'ind'); kv(c, '退会', '−' + mm.minus + '人', 'ind'); }
    kv(c, '休会', tg.paused + '人', 'ind');
    kv(c, '月額', tg.monthly + '人', 'ind'); kv(c, '回数券', tg.ticket + '人', 'ind');
    if (tg.freqMissing) c.appendChild(el('span', 'num-gold', '頻度の未記入 ' + tg.freqMissing + '人'));
    var okRows = tg.rows.filter(function (m) { return m.state === 'ok'; });
    var yn = 0, yd = 0; okRows.forEach(function (m) { if (m.unit != null) { yn += m.target * m.unit; yd += m.target; } });
    var st = el('div'); st.setAttribute('data-num', 'members-stats');
    kv(st, '消化率（予約済み÷あるべき）', tg.target > 0 ? Math.round(tg.booked * 100 / tg.target) + '%' : '—');
    if (tg.yen) kv(st, '平均単価（1回あたりの報酬）', yd > 0 ? yen(Math.round(yn / yd)) : '—');
    kv(st, '1人あたりの実施', okRows.length ? (Math.round(tg.done * 10 / okRows.length) / 10) + '回' : '—');
    c.appendChild(st);
    w.appendChild(c);
    var l = el('div', 'num-card'); l.setAttribute('data-num', 'members-list');
    l.appendChild(el('div', 'num-h', '会員ごとの今月'));
    tg.rows.forEach(function (m) {
      var row = el('div', 'num-mrow');
      row.appendChild(el('div', 'nm', CTX.names[m.customerId] ? CTX.names[m.customerId] + ' 様' : '—'));
      if (m.unit != null) kv(row, '契約', kindLabel(m) + ' ・ 報酬 ' + yen(m.unit) + '/回'); else kv(row, '契約', kindLabel(m));
      if (m.state === 'ok') kv(row, 'あるべき', m.target + '回');
      memberLines(m).forEach(function (d) { d.className = 'num-sub'; d.style.display = 'block'; row.appendChild(d); });
      l.appendChild(row);
    });
    w.appendChild(l);
  }
  // ---------------------------------------------------------------- 全員のタブ（オーナー・モック⑪）
  function all(w, r) {
    var st = r.store || {};
    if (st.target) {
      var c = el('div', 'num-card'); c.setAttribute('data-num', 'store-total');
      c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'の合計（店舗）'));
      if (st.target.state !== 'ok') c.appendChild(el('div', 'num-big', '—'));
      else frameBody(c, st.target);
      salesBody(c, st.sales);
      c.appendChild(el('div', 'num-h2', '報酬'));
      var rb = c.appendChild(el('div')); rb.setAttribute('data-num', 'store-reward');
      var e = st.estimate || {};
      kv(rb, '報酬の見込み（支払い）', e.state === 'ok' ? yen(e.amount) : '—');
      if (st.target.state === 'ok' && st.target.yen) kv(rb, '未予約の分の報酬', yen(st.target.yen.unbooked));
      var f = st.closed || {};
      kv(rb, monthLabel(f.month) + 'の報酬（確定）', f.state === 'ok' ? '✓ ' + yen(f.amount) : '締め待ち');
      if (e.state === 'ok' && e.unresolved > 0) c.appendChild(el('span', 'num-chip', '確認中 ' + e.unresolved + '件は含まない'));
      if (st.members && st.members.count != null) kv(c, '店舗の会員', st.members.count + '人');
      w.appendChild(c);
      trainerList(w, r.trainers, function (t) {
        if (!t.target || !t.target.rows) return;
        V.cache.members = { success: true, month: r.month, now: r.now, target: t.target, members: t.members, trainerName: t.trainerId === '?' ? '担当なし' : t.name };
        V.back = 'all'; show('members');
      });
    }
    var c2 = el('div', 'num-card'); c2.setAttribute('data-num', 'all');
    c2.appendChild(el('div', 'num-h', '担当ごとの報酬'));
    (r.trainers || []).forEach(function (t) {
      var row = el('div', 'num-row'); row.setAttribute('data-tid', t.trainerId);
      row.appendChild(el('span', 'nm', t.trainerId === '?' ? '担当不明' : t.name));
      var s = t.sessions || {};
      row.appendChild(el('span', '', s.state === 'ok' ? '実施済み ' + s.done + ' ・ これから ' + s.upcoming : '—'));
      if (t.estimate && t.estimate.state === 'ok') {
        //   ★確認中があれば同じ場所に「確認中 N件は含まず」・確認中の色（淡い紺）
        var es = el('span', 'num-esttxt' + (t.estimate.unresolved > 0 ? ' num-chk' : ''), '報酬の見込み 〜' + yen(t.estimate.amount));
        es.setAttribute('data-num', 'est-row');
        if (t.estimate.unresolved > 0) es.appendChild(el('span', 'num-excl', ' 確認中 ' + t.estimate.unresolved + '件は含まず'));
        if (t.estimate.transferProvisional > 0) es.appendChild(el('span', 'num-excl', ' 暫定の振替 ' + t.estimate.transferProvisional + '件'));
        row.appendChild(es);
      }
      if (t.closed && t.closed.state === 'ok') row.appendChild(el('span', '', '報酬（確定） ✓' + yen(t.closed.amount)));
      if (t.members) row.appendChild(el('span', '', '会員 ' + t.members.count));
      c2.appendChild(row);
    });
    w.appendChild(c2);
    var bad = (r.reconcile || []).filter(function (x) { return x.state === 'blocked'; });
    if (bad.length) {
      var d = el('div', 'num-card'); d.setAttribute('data-num', 'reconcile');
      d.appendChild(el('div', 'num-h', '答え合わせの差'));
      bad.forEach(function (x) {
        d.appendChild(el('div', 'num-row', monthLabel(x.month_key) + ' ' + (x.kind === 'reward' ? '報酬' : '売上') + ' ' + (x.trainer_key === '*' ? '店舗' : x.trainer_key)
          + '  差 ' + yen(x.diff_yen) + '・行 ' + (x.amount_diff_n + x.worker_only_n + x.billing_only_n + x.no_key_n)));
      });
      w.appendChild(d);
    }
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


  window.NumbersUI = { entry: entry, rows: rows, open: open, close: close, tabs: TABS, build: NUMBERS_BUILD };
})();
