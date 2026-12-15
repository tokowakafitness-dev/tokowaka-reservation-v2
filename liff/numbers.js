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
  var NUMBERS_BUILD = '2026-12-15a';
  var TABS = [
    { id: 'mine', label: '自分', action: 'n_mine' },
    { id: 'store', label: '店舗', action: 'n_store' },
    { id: 'all', label: '全員', action: 'n_all', owner: true },
    { id: 'trial', label: '体験', action: 'n_trial' },   // 設計90 §9-2：招待・枠を作る・Web の体験（HPB は段4）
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

  var css = [
    '.num-entry{display:flex;align-items:center;gap:10px;width:100%;min-height:48px;padding:0 14px;margin:0 0 10px;border-radius:12px;border:1px solid #c9d1de;background:#fff;font-size:15px;text-align:left}',
    '.num-entry b{font-size:18px}.num-entry .sp{flex:1}',
    '.num-root{position:fixed;inset:0;background:#f6f7f9;z-index:60;overflow:auto;-webkit-overflow-scrolling:touch}',
    '.num-wrap{max-width:560px;margin:0 auto;padding:8px 12px 96px}',
    '.num-head{display:flex;align-items:center;gap:8px;position:sticky;top:0;background:#f6f7f9;padding:8px 0;z-index:1}',
    '.num-head b{flex:1;font-size:17px}.num-upd{font-size:12px;color:#667}',
    '.num-back{min-height:44px;min-width:44px;border-radius:10px;border:1px solid #c9d1de;background:#fff;font-size:18px}',
    '.num-tabs{display:flex;gap:6px;margin:4px 0 10px}',
    '.num-tab{flex:1;min-height:44px;border-radius:10px;border:1px solid #c9d1de;background:#fff;font-size:15px}',
    '.num-tab.on{background:#243b66;color:#fff;border-color:#243b66}',
    '.num-card{background:#fff;border-radius:12px;padding:12px 14px;margin-bottom:10px;border:1px solid transparent}',
    '.num-h{font-size:13px;color:#556;margin-bottom:6px;display:flex;align-items:center;gap:6px}',
    '.num-big{font-size:40px;font-weight:700;line-height:1.1}.num-unit{font-size:14px;margin:0 14px 0 4px;color:#556}',
    '.num-sub{font-size:13px;color:#556;margin-top:6px}',
    '.num-est{border:2px dashed #b9c0cc;background:#fbfbfc}',
    '.num-est .num-tag{background:#e6e8ec;color:#4a5160}',
    '.num-est.num-chk{border-color:#d9a400;background:#fffaf0}',
    '.num-est.num-chk .num-tag{background:#fff1cc;color:#6b4e00}',
    '.num-amtrow{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}',
    '.num-excl{font-size:15px;font-weight:700;color:#6b4e00}',
    '.num-esttxt.num-chk{background:#fff1cc;color:#6b4e00;border-radius:6px;padding:0 6px}',
    '.num-fix{border:2px solid #243b66}',
    '.num-fix .num-tag{background:#243b66;color:#fff}',
    '.num-tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700}',
    '.num-amt{font-size:28px;font-weight:700}',
    '.num-q{min-height:44px;min-width:44px;border:0;background:transparent;color:#243b66;font-size:15px}',
    '.num-row{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;padding:8px 0;border-top:1px solid #eef0f4;font-size:14px}',
    '.num-row:first-of-type{border-top:0}.num-row .nm{font-weight:700;min-width:72px}',
    '.num-warn{color:#8a1c1c}',
  ].join('');
  function ensureCss() { if (document.getElementById('numCss')) return; var s = el('style'); s.id = 'numCss'; s.textContent = css; document.head.appendChild(s); }

  // ================================================================ 入口（トレーナー画面の一覧の最上段）
  function entry(container) {
    if (!container) return;
    post('n_mine').then(function (r) {
      if (!r || !r.success) return;   // NUMBERS・NUMBERS_TRAINER が off（503）・権限なし＝何も出さない
      ensureCss();
      var b = el('button', 'num-entry'); b.type = 'button'; b.setAttribute('data-num-entry', '1');
      var s = r.sessions || {};
      b.appendChild(el('span', '', '今月'));
      if (s.state === 'ok') { b.appendChild(el('span', '', '済')); b.appendChild(el('b', '', s.done)); b.appendChild(el('span', '', '・ 予約')); b.appendChild(el('b', '', s.upcoming)); }
      else b.appendChild(el('b', '', '—'));
      b.appendChild(el('span', 'sp'));
      b.appendChild(el('span', '', '›'));
      b.onclick = function () { open('mine', r); };
      container.insertBefore(b, container.firstChild);
    });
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
    var back = el('button', 'num-back', '←'); back.type = 'button'; back.setAttribute('aria-label', '戻る'); back.onclick = close; hd.appendChild(back);
    hd.appendChild(el('b', '', '数値'));
    var upd = r && r.sessions && r.sessions.updatedAt ? r.sessions.updatedAt : (r && r.now);
    hd.appendChild(el('span', 'num-upd', '最終 ' + hm(upd)));
    w.appendChild(hd);
    var tabs = el('div', 'num-tabs');
    TABS.forEach(function (t) {
      if (t.owner && !isOwner()) return;
      var b = el('button', 'num-tab' + (t.id === V.tab ? ' on' : ''), t.label); b.type = 'button'; b.setAttribute('data-num-tab', t.id);
      b.onclick = function () { show(t.id); };
      tabs.appendChild(b);
    });
    w.appendChild(tabs);
    if (!r) w.appendChild(el('div', 'num-card', '…'));
    else if (!r.success) w.appendChild(el('div', 'num-card num-warn', '読めませんでした'));
    else if (V.tab === 'mine') mine(w, r);
    else if (V.tab === 'store') store(w, r);
    else if (V.tab === 'trial') trial(w, r);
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
  function mine(w, r) { sessionsCard(w, r.month, r.sessions); estimateCard(w, r.month, r.estimate); closedCard(w, r.closed); membersCard(w, r.members); }
  function store(w, r) { sessionsCard(w, r.month, r.sessions); membersCard(w, r.members, '店舗の会員'); }
  function all(w, r) {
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

  window.NumbersUI = { entry: entry, open: open, close: close, tabs: TABS, build: NUMBERS_BUILD };
})();
