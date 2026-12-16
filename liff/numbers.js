/* トレーナーの「数値」（設計84 段1）
 *   予約 LIFF（index.html）の全体の変数を使う：idToken・EDGE_URL・state（_isOwner）・liff
 *   ★Worker の NUMBERS が 'on' でなければ n_* は 503＝入口の行も出さない（既定で誰にも出ない）。トレーナーは NUMBERS_TRAINER も要る
 *   ★見込みと確定は、位置・枠（点線／実線）・札の色・記号（〜／✓）の4つで分ける（同じ部品で描かない・I-NUM3）
 *   ★古い・無い欄は数字を出さず「—」と最終の時刻だけ（I-NUM2）
 *   ★説明文を書かない・押す場所は 44px 以上・名前は textContent で入れる
 *   ★後からタブを足すときは TABS に足すだけ（オーナーだけのタブは owner:true・設計84 §10-3）
 */
(function () {
  'use strict';
  var NUMBERS_BUILD = '2026-12-17a';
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
  //     名前 17・主の数字 24・数字 16・補足 12・見出し 14。太字は主の数字と名前だけ。押す場所 44px 以上
  var css = [
    '.num-entry{display:flex;align-items:center;gap:10px;width:100%;min-height:48px;padding:0 14px;margin:0 0 10px;border-radius:12px;border:1px solid #dde3ea;background:#fff;font-size:14px;color:#1c2321;text-align:left;font-family:inherit}',
    '.num-entry b{font-size:16px;font-weight:400}.num-entry .sp{flex:1}',
    '.num-root{position:fixed;inset:0;background:#fafbfc;z-index:60;overflow:auto;-webkit-overflow-scrolling:touch;color:#1c2321}',
    '.num-wrap{max-width:560px;margin:0 auto;padding:8px 14px 96px}',
    '.num-head{display:flex;align-items:center;gap:8px;position:sticky;top:0;background:#fafbfc;padding:8px 0;z-index:1}',
    '.num-head b{flex:1;font-size:16px;font-weight:400}.num-upd{font-size:12px;color:#5b6661}',
    '.num-back{min-height:44px;min-width:44px;border-radius:10px;border:1px solid #8692a6;background:#fff;font-size:16px;color:#1c2321}',
    '.num-tabs{display:flex;gap:6px;margin:4px 0 10px}',
    '.num-tab{flex:1;min-height:44px;border-radius:10px;border:1px solid #8692a6;background:#fff;font-size:14px;color:#1c2321}',
    '.num-tab.on{background:#243b66;color:#fff;border-color:#243b66}',
    '.num-card{background:#fff;border-radius:12px;padding:12px 14px;margin-bottom:10px;border:1px solid #dde3ea;box-shadow:0 1px 2px rgba(28,35,33,.05)}',
    '.num-h{font-size:14px;color:#1c2321;margin-bottom:6px;display:flex;align-items:center;gap:6px}',
    '.num-big{font-size:24px;font-weight:700;line-height:1.2;color:#1c2321}.num-unit{font-size:12px;margin:0 12px 0 4px;color:#5b6661}',
    '.num-sub{font-size:12px;color:#5b6661;margin-top:6px}',
    '.num-est{border:1.5px dashed #8692a6;background:#fff}',
    '.num-est .num-tag{background:#edf2fb;color:#243b66}',
    '.num-est.num-chk{border-color:#bb4630;background:#fff0ea}',
    '.num-est.num-chk .num-tag{background:#fff0ea;color:#bb4630;border:1px solid #bb4630}',
    '.num-amtrow{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}',
    '.num-excl{font-size:12px;color:#bb4630}',
    '.num-esttxt.num-chk{background:#fff0ea;color:#bb4630;border-radius:6px;padding:0 6px}',
    '.num-fix{border:1.5px solid #243b66}',
    '.num-fix .num-tag{background:#243b66;color:#fff}',
    '.num-tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px}',
    '.num-gold{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#f3ecdc;color:#6b5427;margin:6px 6px 0 0}',
    '.num-warnchip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#fff0ea;color:#bb4630;margin:6px 6px 0 0}',
    '.num-amt{font-size:24px;font-weight:700;color:#1c2321}',
    '.num-q{min-height:44px;min-width:44px;border:0;background:transparent;color:#243b66;font-size:14px}',
    '.num-row{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;padding:8px 0;border-top:1px solid #e7ebf0;font-size:14px}',
    '.num-row:first-of-type{border-top:0}.num-row .nm{font-weight:700;font-size:17px;min-width:72px}',
    '.num-warn{color:#bb4630}',
    '.num-ub{color:#bb4630}',
    '.num-bar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:#edf2fb;margin:8px 0 4px}',
    '.num-bar i{display:block;height:100%}.num-bar .d{background:#243b66}.num-bar .u{background:#3f5b8f}',
    '.num-more{display:flex;align-items:center;justify-content:flex-end;width:100%;min-height:44px;border:0;background:transparent;color:#243b66;font-size:14px;font-family:inherit;padding:0}',
    '.num-link{width:100%;text-align:left;font-family:inherit;cursor:pointer}',
    '.num-mrow{padding:10px 0;border-top:1px solid #e7ebf0}.num-mrow:first-of-type{border-top:0}',
    '.num-mrow .nm{font-weight:700;font-size:17px}',
    '.num-rowinfo{display:block;font-size:12px;color:#5b6661;font-weight:400;margin-top:2px}',
    '.num-nmwrap{flex:1;min-width:0}',
  ].join('');
  function ensureCss() { if (document.getElementById('numCss')) return; var s = el('style'); s.id = 'numCss'; s.textContent = css; document.head.appendChild(s); }

  // ================================================================ 入口（トレーナー画面の一覧の最上段）
  //   ★n_mine の応答に target が無い（NUMBERS_TARGET が off）なら、今までどおりの1行（済・予約）。描く中身を変えない
  //   ★target があれば「今月のセッション」のカード（あるべき・済・予約・棒・未予約）＋「数値を詳しく ›」（設計84 §23・モック⑨）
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
  function bar(tg) {
    var b = el('div', 'num-bar'); b.setAttribute('aria-hidden', 'true');
    var tot = Math.max(1, Number(tg.target) || 0);
    [['d', tg.done], ['u', tg.upcoming]].forEach(function (x) { var i = el('i', x[0]); i.style.width = Math.min(100, Math.round(Number(x[1] || 0) * 100 / tot)) + '%'; b.appendChild(i); });
    return b;
  }
  /** あるべきの段（回数）＋印（休会・未記入・確認中・超過）。金額は yen があるときだけ（本人とオーナー） */
  function targetBody(c, tg) {
    var line = el('div');
    line.appendChild(el('span', 'num-unit', '未予約')); line.appendChild(el('span', 'num-big num-ub', tg.unbooked)); line.appendChild(el('span', 'num-unit', '回'));
    var ub = line.childNodes[1]; ub.setAttribute('data-num', 'unbooked');
    c.appendChild(line);
    c.appendChild(bar(tg));
    c.appendChild(el('div', 'num-sub', 'あるべき ' + tg.target + ' ・ 予約済み ' + tg.booked + '（済 ' + tg.done + ' ・ 予定 ' + tg.upcoming + '）'));
    if (tg.yen) {
      var y = el('div', 'num-sub', 'あるべき ' + yen(tg.yen.target) + ' ・ 予約済み ' + yen(tg.yen.booked) + ' ・ 未予約 ' + yen(tg.yen.unbooked)); y.setAttribute('data-num', 'target-yen');
      c.appendChild(y);
      if (tg.yenExcluded > 0) c.appendChild(el('span', 'num-warnchip', '確認中 ' + tg.yenExcluded + '人は金額に含まず'));
    }
    if (tg.freqMissing > 0) c.appendChild(el('span', 'num-gold', '頻度の未記入 ' + tg.freqMissing + '人'));
    if (tg.checking > 0) c.appendChild(el('span', 'num-warnchip', '確認中 ' + tg.checking + '人は含まず'));
    if (tg.paused > 0) c.appendChild(el('span', 'num-gold', '休会 ' + tg.paused + '人'));
    if (tg.over > 0) c.appendChild(el('span', 'num-warnchip', '超過 ' + tg.over + '回'));
  }
  function monthCard(r, tg) {
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'month'); c.setAttribute('data-num-entry', '1');
    c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'のセッション'));
    targetBody(c, tg);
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
          wrap.appendChild(memberInfo(m, 'num-rowinfo'));
        }
      });
    });
  }
  function kindLabel(m) { return m.kind === 'ticket' ? '回数券' : (m.kind === 'monthly' ? '月額' : '契約なし'); }
  /** 会員1人の今月（未予約・次回・契約・済・予約）。次回が無ければ注意の色 */
  function memberInfo(m, cls) {
    var d = el('span', cls); d.setAttribute('data-num-member', m.customerId);
    var nx = CTX.next[m.customerId];
    var parts = [];
    if (m.state === 'ok') parts.push(el('span', m.unbooked > 0 ? 'num-ub' : '', '未予約 ' + m.unbooked));
    else if (m.state === 'freq_missing') parts.push(el('span', '', '頻度の未記入'));
    else if (m.state === 'checking') parts.push(el('span', '', '確認中'));
    else if (m.state === 'paused') parts.push(el('span', '', '休会'));
    parts.push(el('span', nx ? '' : 'num-ub', nx ? '次回 ' + nx.label : '次回なし'));
    parts.push(el('span', '', kindLabel(m)));
    if (m.state === 'ok') { parts.push(el('span', '', '済 ' + m.done)); parts.push(el('span', '', '予約 ' + m.upcoming)); }
    parts.forEach(function (p, i) { if (i) d.appendChild(document.createTextNode(' ・ ')); d.appendChild(p); });
    return d;
  }

  // ================================================================ 数値の画面
  var V = { root: null, tab: 'mine', cache: {} };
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
    var back = el('button', 'num-back', '←'); back.type = 'button'; back.setAttribute('aria-label', '戻る'); back.onclick = V.tab === 'members' ? function () { show('mine'); } : close; hd.appendChild(back);
    hd.appendChild(el('b', '', '数値'));
    var upd = r && r.sessions && r.sessions.updatedAt ? r.sessions.updatedAt : (r && r.now);
    hd.appendChild(el('span', 'num-upd', '最終 ' + hm(upd)));
    w.appendChild(hd);
    var tabs = el('div', 'num-tabs');
    TABS.forEach(function (t) {
      if ((t.owner && !isOwner()) || t.hidden) return;
      var b = el('button', 'num-tab' + (t.id === 'mine' && V.tab === 'members' ? ' on' : '') + (t.id === V.tab ? ' on' : ''), t.label); b.type = 'button'; b.setAttribute('data-num-tab', t.id);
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

  function sessionsCard(w, mk, s) {
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'sessions');
    c.appendChild(el('div', 'num-h', monthLabel(mk) + 'のセッション'));
    var line = el('div');
    if (s && s.state === 'ok') {
      line.appendChild(el('span', 'num-big', s.done)); line.appendChild(el('span', 'num-unit', '済'));
      line.appendChild(el('span', 'num-big', s.upcoming)); line.appendChild(el('span', 'num-unit', '予約'));
      c.appendChild(line);
      if (typeof s.prevSameDay === 'number') {
        var dlt = s.done - s.prevSameDay;
        c.appendChild(el('div', 'num-sub', '前月同日 ' + s.prevSameDay + '  (' + (dlt >= 0 ? '+' : '') + dlt + ')'));
      }
      var g = {}; Object.keys(s.byType || {}).forEach(function (k) { var x = GROUP[k] || 'その他'; g[x] = (g[x] || 0) + Number(s.byType[k] || 0); });
      var parts = GROUP_ORDER.filter(function (k) { return g[k]; }).map(function (k) { return k + ' ' + g[k]; });
      if (parts.length) c.appendChild(el('div', 'num-sub', parts.join(' ・ ')));
    } else {
      line.appendChild(el('span', 'num-big', '—')); c.appendChild(line);
      c.appendChild(el('div', 'num-sub', '最終 ' + hm(s && s.updatedAt)));
    }
    w.appendChild(c);
  }
  // 見込み：点線の枠・灰色の札・「〜」
  function estimateCard(w, mk, e) {
    if (!e || e.state === 'hidden') return;
    var chk = e.state === 'ok' && e.unresolved > 0;
    var c = el('div', 'num-card num-est' + (chk ? ' num-chk' : '')); c.setAttribute('data-num', 'estimate');
    var h = el('div', 'num-h'); h.appendChild(el('span', '', monthLabel(mk))); h.appendChild(el('span', 'num-tag', '見込み')); c.appendChild(h);
    if (e.state === 'ok') {
      //   ★確認中があるときは金額の同じ行に「確認中 N件は含まず」・札も確認中の色（抜けた金額をふつうの見込みと同じ見た目で出さない・関門② 高1）
      var ar = el('div', 'num-amtrow'); ar.setAttribute('data-num', 'amount');
      ar.appendChild(el('span', 'num-amt', '〜' + yen(e.amount)));
      if (chk) ar.appendChild(el('span', 'num-excl', '確認中 ' + e.unresolved + '件は含まず'));
      if (e.transferProvisional > 0) ar.appendChild(el('span', 'num-excl', '暫定の振替 ' + e.transferProvisional + '件'));
      c.appendChild(ar);
      c.appendChild(el('div', 'num-sub', 'うち済み ' + yen(e.doneAmount)));
    } else c.appendChild(el('div', 'num-amt', '—'));
    w.appendChild(c);
  }
  // 確定：実線の枠・紺の札・「✓」・締めた日
  function closedCard(w, cl) {
    if (!cl) return;
    var c = el('div', 'num-card num-fix'); c.setAttribute('data-num', 'closed');
    var h = el('div', 'num-h'); h.appendChild(el('span', '', monthLabel(cl.month))); h.appendChild(el('span', 'num-tag', '確定 ✓')); c.appendChild(h);
    if (cl.state === 'ok') { c.appendChild(el('div', 'num-amt', yen(cl.amount))); c.appendChild(el('div', 'num-sub', md(cl.closedAt) + ' 締め')); }
    else c.appendChild(el('div', 'num-sub', '締め待ち'));
    w.appendChild(c);
  }
  function membersCard(w, m, label) {
    if (!m) return;
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'members');
    var line = el('div', 'num-h', label || '担当会員');
    c.appendChild(line);
    var v = el('div'); v.appendChild(el('span', 'num-big', m.count)); v.appendChild(el('span', 'num-unit', '人'));
    v.appendChild(el('span', 'num-sub', m.state === 'ok' ? '今月 +' + m.plus + ' / −' + m.minus : '今月 —'));
    c.appendChild(v);
    w.appendChild(c);
  }
  function targetCard(w, r, tg, clickable) {
    if (!tg) return;
    var c = el(clickable ? 'button' : 'div', 'num-card' + (clickable ? ' num-link' : '')); c.setAttribute('data-num', 'target');
    if (clickable) { c.type = 'button'; c.onclick = function () { V.cache.members = r; show('members'); }; }
    var h = el('div', 'num-h'); h.appendChild(el('span', '', '担当会員の枠')); if (clickable) { h.appendChild(el('span', 'sp')); h.lastChild.style.flex = '1'; h.appendChild(el('span', '', '›')); }
    c.appendChild(h);
    if (tg.state !== 'ok') c.appendChild(el('div', 'num-big', '—'));
    else targetBody(c, tg);
    w.appendChild(c);
  }
  function mine(w, r) { targetCard(w, r, r.target, !!(r.target && r.target.state === 'ok' && r.target.rows)); sessionsCard(w, r.month, r.sessions); estimateCard(w, r.month, r.estimate); closedCard(w, r.closed); membersCard(w, r.members); }
  function store(w, r) {
    sessionsCard(w, r.month, r.sessions); membersCard(w, r.members, '店舗の会員');
    var tg = r.target;
    if (!tg) return;
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'store-target');
    c.appendChild(el('div', 'num-h', '担当ごとの枠'));
    if (tg.state !== 'ok') c.appendChild(el('div', 'num-big', '—'));
    else (tg.trainers || []).forEach(function (t) {
      var row = el('div', 'num-row'); row.setAttribute('data-tid', t.trainerId);
      row.appendChild(el('span', 'nm', t.trainerId === '?' ? '担当不明' : t.name));
      row.appendChild(el('span', 'num-ub', '未予約 ' + t.unbooked));
      row.appendChild(el('span', '', '予約済み ' + t.booked + '／あるべき ' + t.target));
      if (t.freqMissing > 0) row.appendChild(el('span', 'num-gold', '未記入 ' + t.freqMissing));
      if (t.checking > 0) row.appendChild(el('span', 'num-warnchip', '確認中 ' + t.checking));
      c.appendChild(row);
    });
    w.appendChild(c);
  }
  // 担当会員（モック⑧）：概要と会員ごとの今月（未予約の多い順）。推移の段は後半（n_trend）ができるまで出さない
  function members(w, r) {
    var tg = r && r.target;
    if (!tg || tg.state !== 'ok' || !tg.rows) { w.appendChild(el('div', 'num-card', '—')); return; }
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'members-summary');
    c.appendChild(el('div', 'num-h', monthLabel(r.month) + 'の担当会員'));
    var v = el('div'); v.appendChild(el('span', 'num-big', tg.members)); v.appendChild(el('span', 'num-unit', '人'));
    var mm = r.members || {};
    v.appendChild(el('span', 'num-sub', mm.state === 'ok' ? '入会 +' + mm.plus + ' ・ 退会 −' + mm.minus + ' ・ 休会 ' + tg.paused : '休会 ' + tg.paused));
    c.appendChild(v);
    c.appendChild(el('div', 'num-sub', '月額 ' + tg.monthly + ' ・ 回数券 ' + tg.ticket + (tg.freqMissing ? ' ・ 頻度の未記入 ' + tg.freqMissing : '')));
    var rate = tg.target > 0 ? Math.round(tg.booked * 100 / tg.target) + '%' : '—';
    var okRows = tg.rows.filter(function (m) { return m.state === 'ok'; });
    var yn = 0, yd = 0; okRows.forEach(function (m) { if (m.unit != null) { yn += m.target * m.unit; yd += m.target; } });
    var stats = el('div', 'num-sub'); stats.setAttribute('data-num', 'members-stats');
    stats.textContent = '消化率 ' + rate + ' ・ 平均単価 ' + (yd > 0 ? yen(Math.round(yn / yd)) : '—') + ' ・ 1人あたりの実施 ' + (okRows.length ? (Math.round(tg.done * 10 / okRows.length) / 10) + '回' : '—');
    c.appendChild(stats);
    w.appendChild(c);
    var l = el('div', 'num-card'); l.setAttribute('data-num', 'members-list');
    l.appendChild(el('div', 'num-h', '会員ごとの今月'));
    tg.rows.forEach(function (m) {
      var row = el('div', 'num-mrow');
      row.appendChild(el('div', 'nm', CTX.names[m.customerId] ? CTX.names[m.customerId] + ' 様' : '—'));
      var meta = el('div', 'num-sub', kindLabel(m) + (m.unit != null ? ' ・ ' + yen(m.unit) + '/回' : '') + (m.state === 'ok' ? ' ・ あるべき ' + m.target + ' ・ 済 ' + m.done + ' ・ 予約 ' + m.upcoming : ''));
      row.appendChild(meta);
      row.appendChild(memberInfo(m, 'num-sub'));
      l.appendChild(row);
    });
    w.appendChild(l);
  }
  //   全員タブの一番上：店舗の合計（件数・見込み・確定・会員・あるべき）。NUMBERS_TARGET が off なら鍵が無い＝出さない（設計84 §23-3）
  function storeTotal(w, st) {
    if (!st || !st.target) return;
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'store-total');
    c.appendChild(el('div', 'num-h', '店舗の合計'));
    var s = st.sessions || {};
    var v = el('div');
    if (s.state === 'ok') { v.appendChild(el('span', 'num-big', s.done)); v.appendChild(el('span', 'num-unit', '済')); v.appendChild(el('span', 'num-big', s.upcoming)); v.appendChild(el('span', 'num-unit', '予約')); }
    else v.appendChild(el('span', 'num-big', '—'));
    c.appendChild(v);
    var e = st.estimate || {}, f = st.closed || {};
    var amt = el('div', 'num-sub'); amt.setAttribute('data-num', 'store-amount');
    amt.textContent = '見込み ' + (e.state === 'ok' ? '〜' + yen(e.amount) : '—') + (e.state === 'ok' && e.unresolved > 0 ? '（確認中 ' + e.unresolved + '件は含まず）' : '')
      + ' ・ ' + monthLabel(f.month) + ' 確定 ' + (f.state === 'ok' ? '✓' + yen(f.amount) : '締め待ち') + ' ・ 会員 ' + ((st.members || {}).count != null ? st.members.count : '—');
    c.appendChild(amt);
    if (st.target.state === 'ok') targetBody(c, st.target);
    w.appendChild(c);
  }
  function all(w, r) {
    storeTotal(w, r.store);
    var c = el('div', 'num-card'); c.setAttribute('data-num', 'all');
    (r.trainers || []).forEach(function (t) {
      var row = el('div', 'num-row'); row.setAttribute('data-tid', t.trainerId);
      row.appendChild(el('span', 'nm', t.trainerId === '?' ? '担当不明' : t.name));
      var s = t.sessions || {};
      row.appendChild(el('span', '', s.state === 'ok' ? '済 ' + s.done + ' ・ 予約 ' + s.upcoming : '—'));
      if (t.estimate && t.estimate.state === 'ok') {
        //   ★確認中があれば同じ場所に「確認中 N件は含まず」・確認中の色（トレーナーの見込みと同じ区別）
        var es = el('span', 'num-esttxt' + (t.estimate.unresolved > 0 ? ' num-chk' : ''), '見込み 〜' + yen(t.estimate.amount));
        es.setAttribute('data-num', 'est-row');
        if (t.estimate.unresolved > 0) es.appendChild(el('span', 'num-excl', ' 確認中 ' + t.estimate.unresolved + '件は含まず'));
        if (t.estimate.transferProvisional > 0) es.appendChild(el('span', 'num-excl', ' 暫定の振替 ' + t.estimate.transferProvisional + '件'));
        row.appendChild(es);
      }
      if (t.closed && t.closed.state === 'ok') row.appendChild(el('span', '', '確定 ✓' + yen(t.closed.amount)));
      if (t.members) row.appendChild(el('span', '', '会員 ' + t.members.count));
      if (t.target && t.target.state === 'ok') { var tt = el('span', '', '未予約 ' + t.target.unbooked + '／あるべき ' + t.target.target + (t.target.yen ? ' ' + yen(t.target.yen.unbooked) : '')); tt.setAttribute('data-num', 'tr-target'); row.appendChild(tt); }
      c.appendChild(row);
    });
    w.appendChild(c);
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
