/* 支払いの記録・オーナー→トレーナーの毎月のやること（設計75 段A）
 *   予約 LIFF（index.html）の全体の変数を使う：idToken・EDGE_URL・state（_isOwner）・liff
 *   ★Worker の PAY が 'on' でなければ p_* は 503＝この画面は何も出さない（既定で誰にも出ない）
 *   ★トレーナー向けは PAY_TRAINER が 'on' のときだけ（503 なら何も出さない）
 *   ★説明文を書かない・ボタンは 44px 以上・確認ダイアログは出さず［元に戻す］を5秒
 *   ★名前・本文は textContent で入れる（HTML にしない）。端末に保存するのはハッシュと日付だけ
 */
(function () {
  'use strict';
  var PAY_BUILD = '2026-12-01c';
  var KIND = { monthly: '月額', ticket: 'チケット', join: '入会金', unknown: '契約' };
  var STATE = { unpaid: '未払い', open: 'まだ', retry_wait: '再引き落とし待ち', owner_check: '確認待ち', check: '確認が要る', paid: '済', waived: '免除', none: '対象外', candidate: 'カードの候補' };
  var REASON = { stale: '写しが古い', split: '写しが揃っていない', no_meta: '列の地図が無い', coverage_unknown: '名簿の数が分からない', schema: '列が足りない',
    amount_unreadable: '額が読めない', no_period: '期間が無い', method_unknown: '支払い方が分からない', kind_unknown: '種別', pair_unknown: 'ペア',
    monthly_mid_start: '月途中の月額', overlap: '重なり', duplicate_row: '同じ行が2つ', snapshot_mismatch: '写しが合わない',
    changed_after_mark: '契約が変わった', merge_pending: '統合の途中', merged_unknown: '統合先が分からない', reverted: '前の契約に戻った', withdrawn: '退会' };
  //   付けた記録が勝つ理由（Worker の pay-due.js SOFT_REASONS と同じ並び・検査で固定）＝確認が要るでも［済］［免除］を出す
  var SOFT = ['changed_after_mark', 'merge_pending', 'merged_unknown', 'reverted', 'withdrawn'];
  var METHODS = [['transfer', '振込'], ['card', 'カード'], ['cash', '現金'], ['paypay', 'PayPay'], ['other', 'その他']];
  var SEEN_KEY = 'pay_seen_v1';
  //   ★画面の公開の印（既定 off）。off の間は p_* を呼びもしない（Worker の PAY が on でも出ない）。
  //     on にするのは単独の PR。確かめるときだけ URL に ?pay=1 を付けた端末で出る
  var PAY_UI_ON = false;
  function uiOn() { try { return PAY_UI_ON || /[?&]pay=1(&|$)/.test(String(location.search || '')); } catch (e) { return PAY_UI_ON; } }

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function yen(n) { return n == null ? '¥—' : '¥' + Number(n).toLocaleString('ja-JP'); }
  function reqId() { var a = new Uint8Array(12); (window.crypto || window.msCrypto).getRandomValues(a); return 'p' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function fresh() { try { var f = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : ''; if (f) idToken = f; } catch (e) {} }
  function post(action, params) {
    fresh();
    var body = { action: action, idToken: idToken };
    for (var k in params) if (Object.prototype.hasOwnProperty.call(params, k)) body[k] = params[k];
    return fetch(EDGE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return { success: false, code: 'BAD_RESPONSE' }; }); }, function () { return { success: false, code: 'NETWORK' }; });
  }
  function write(action, params) { var p = {}; for (var k in params) p[k] = params[k]; p.clientReqId = reqId(); return post(action, p); }
  function monthLabel(mk) { var p = String(mk || '').split('-'); return p.length === 2 ? Number(p[1]) + '月' : ''; }
  function addMonth(mk, n) { var p = mk.split('-'); var t = Number(p[0]) * 12 + Number(p[1]) - 1 + n; return Math.floor(t / 12) + '-' + ('0' + (t % 12 + 1)).slice(-2); }
  function nowMonth() { var d = new Date(Date.now() + 9 * 3600000); return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2); }
  function todayJst() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
  function hash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

  var css = [
    '.pay-root{position:fixed;inset:0;background:#f6f7f9;z-index:60;overflow:auto;-webkit-overflow-scrolling:touch}',
    '.pay-wrap{max-width:560px;margin:0 auto;padding:12px 12px 96px}',
    '.pay-head{display:flex;align-items:center;gap:8px;position:sticky;top:0;background:#f6f7f9;padding:8px 0;z-index:1}',
    '.pay-head b{flex:1;text-align:center;font-size:17px}',
    '.pay-btn{min-height:44px;min-width:44px;padding:0 14px;border-radius:10px;border:1px solid #c9d1de;background:#fff;font-size:15px}',
    '.pay-btn.pri{background:#243b66;color:#fff;border-color:#243b66}',
    '.pay-sum{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}',
    '.pay-chip{display:inline-block;padding:4px 10px;border-radius:999px;background:#e8ecf3;font-size:13px}',
    '.pay-chip.warn{background:#fde2e2;color:#8a1c1c}.pay-chip.ok{background:#e3f3e8;color:#1d5b33}.pay-chip.chk{background:#fff1cc;color:#6b4e00}',
    '.pay-sec{font-weight:700;margin:14px 0 6px;font-size:14px;color:#556}',
    '.pay-card{background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:8px}',
    '.pay-name{font-weight:700;font-size:15px;margin-bottom:4px}',
    '.pay-line{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 0;border-top:1px solid #eef0f4}',
    '.pay-line:first-of-type{border-top:0}.pay-line .amt{font-weight:700;min-width:84px}.pay-line .sp{flex:1}',
    '.pay-small{font-size:12px;color:#667}',
    '.pay-sheet{position:fixed;left:0;right:0;bottom:0;max-height:55vh;overflow:auto;background:#fff;border-radius:16px 16px 0 0;box-shadow:0 -6px 24px rgba(0,0,0,.18);z-index:70;padding:12px 14px 20px}',
    '.pay-sheet .pay-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 0;border-top:1px solid #eef0f4}',
    '.pay-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:18px;background:#243b66;color:#fff;border-radius:12px;padding:6px 8px 6px 14px;display:flex;gap:10px;align-items:center;z-index:80}',
    '.pay-toast .pay-btn{background:transparent;color:#fff;border-color:rgba(255,255,255,.5)}',
    '.pay-badge{margin-left:6px;padding:2px 8px;border-radius:999px;background:#fde2e2;color:#8a1c1c;font-size:12px}',
    'textarea.pay-ta{width:100%;min-height:64px;font-size:15px;border-radius:10px;border:1px solid #c9d1de;padding:8px}',
  ].join('');
  function ensureCss() { if (document.getElementById('payCss')) return; var s = el('style'); s.id = 'payCss'; s.textContent = css; document.head.appendChild(s); }

  function toast(label, undo) {
    var t = el('div', 'pay-toast'); t.appendChild(el('span', '', label));
    if (undo) { var b = el('button', 'pay-btn', '元に戻す'); b.type = 'button'; b.onclick = function () { t.remove(); undo(); }; t.appendChild(b); }
    document.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.remove(); }, 5000);
  }

  // ================================================================ オーナー：支払い
  var O = { mk: null, root: null, data: null };
  function ownerEntry(container) {
    if (!uiOn()) return;
    if (!(typeof state !== 'undefined' && state && state._isOwner)) return;
    post('p_ownerList', { monthKey: nowMonth() }).then(function (r) {
      if (!r || r.success !== true) return;   // PAY が off（503）なら何も出さない
      ensureCss();
      var b = el('button', 'srow'); b.type = 'button'; b.setAttribute('data-pay-entry', '');
      b.appendChild(el('span', 'lb', '支払い'));
      var h = r.header || {};
      if (h.unpaid) b.appendChild(el('span', 'schip warn', '未払い ' + h.unpaid));
      if (h.check) b.appendChild(el('span', 'schip', '確認 ' + h.check));
      b.appendChild(el('span', 'go', '›'));
      b.onclick = function () { openOwner(nowMonth()); };
      container.appendChild(b);
    });
  }
  function openOwner(mk) {
    ensureCss();
    O.mk = mk;
    if (!O.root) { O.root = el('div', 'pay-root'); O.root.id = 'payRoot'; document.body.appendChild(O.root); }
    O.root.hidden = false;
    O.root.textContent = '';
    O.root.appendChild(el('div', 'pay-wrap', '読み込み中…'));
    post('p_ownerList', { monthKey: mk }).then(function (r) { O.data = r; renderOwner(); });
  }
  function closeOwner() { if (O.root) { O.root.hidden = true; O.root.textContent = ''; } }
  function renderOwner() {
    var r = O.data, w = el('div', 'pay-wrap');
    O.root.textContent = ''; O.root.appendChild(w);
    var hd = el('div', 'pay-head');
    var prev = el('button', 'pay-btn', '‹'); prev.type = 'button'; prev.setAttribute('aria-label', '前の月'); prev.onclick = function () { openOwner(addMonth(O.mk, -1)); };
    var next = el('button', 'pay-btn', '›'); next.type = 'button'; next.setAttribute('aria-label', '次の月'); next.onclick = function () { openOwner(addMonth(O.mk, 1)); };
    var close = el('button', 'pay-btn', '×'); close.type = 'button'; close.setAttribute('aria-label', '閉じる'); close.onclick = closeOwner;
    hd.appendChild(prev); hd.appendChild(el('b', '', '支払い ' + monthLabel(O.mk))); hd.appendChild(next); hd.appendChild(close);
    w.appendChild(hd);
    if (!r || r.success !== true) { w.appendChild(el('p', 'pay-small', '読み込めませんでした（' + ((r && r.code) || '不明') + '）')); return; }
    var h = r.header || {}, sum = el('div', 'pay-sum');
    function chip(t, cls) { sum.appendChild(el('span', 'pay-chip' + (cls ? ' ' + cls : ''), t)); }
    chip((h.unlinkedRows ? '名簿にいる ' : '払われるはず ') + h.dueCustomers + '名');
    chip('済 ' + (h.paid + h.waived), 'ok'); chip('未払い ' + h.unpaid, 'warn'); chip('確認が要る ' + h.check, 'chk');
    if (h.retry_wait) chip('再引き落とし待ち ' + h.retry_wait, 'chk');
    if (h.owner_check) chip('確認待ち ' + h.owner_check, 'chk');
    if (h.unlinkedRows) chip('名簿に無い契約 ' + h.unlinkedRows + '行', 'warn');
    if (h.holdsPending) chip('統合の途中 ' + h.holdsPending + '件・' + h.holdsOldestDays + '日', 'chk');
    if (h.safetyNet) chip('統合先が分からない ' + h.safetyNet, 'chk');
    if (h.methodUnknown) chip('支払い方が分からない ' + h.methodUnknown, 'chk');
    if (r.gate && !r.gate.ok) chip(REASON[r.gate.reason] || r.gate.reason, 'chk');
    w.appendChild(sum);
    var groups = { check: [], unpaid: [], retry_wait: [], owner_check: [], open: [], paid: [] };
    (r.customers || []).forEach(function (c) {
      var st = c.lines.map(function (l) { return l.state; });
      var g = (c.orphans.length || st.indexOf('check') >= 0) ? 'check' : st.indexOf('unpaid') >= 0 ? 'unpaid' : st.indexOf('retry_wait') >= 0 ? 'retry_wait' : st.indexOf('owner_check') >= 0 ? 'owner_check' : st.indexOf('open') >= 0 ? 'open' : 'paid';
      groups[g].push(c);
    });
    [['check', '確認が要る'], ['unpaid', '未払い'], ['retry_wait', '再引き落とし待ち'], ['owner_check', '確認待ち'], ['open', 'まだ'], ['paid', '済・対象外']].forEach(function (s) {
      var list = groups[s[0]];
      if (!list.length) return;
      var sec = el('div', 'pay-sec', s[1] + '（' + list.length + '）');
      w.appendChild(sec);
      var box = el('div');
      if (s[0] === 'paid') { box.hidden = true; sec.style.cursor = 'pointer'; sec.onclick = function () { box.hidden = !box.hidden; }; }
      list.forEach(function (c) { box.appendChild(customerCard(c)); });
      w.appendChild(box);
    });
  }
  function customerCard(c) {
    var card = el('div', 'pay-card'); card.setAttribute('data-cid', c.customerId);
    card.appendChild(el('div', 'pay-name', (c.name || '') + ' 様'));
    c.lines.forEach(function (l) {
      var row = el('div', 'pay-line');
      row.appendChild(el('span', 'pay-chip', KIND[l.kind] || l.kind));
      row.appendChild(el('span', 'amt', yen(l.payAmount)));
      row.appendChild(el('span', 'pay-chip ' + (l.state === 'unpaid' ? 'warn' : l.state === 'check' ? 'chk' : (l.state === 'paid' || l.state === 'waived') ? 'ok' : ''), STATE[l.state] || l.state));
      if (l.state === 'check') row.appendChild(el('span', 'pay-small', l.reasons.map(function (x) { return REASON[x] || x; }).join('・')));
      if (l.methodRaw) row.appendChild(el('span', 'pay-small', l.methodRaw));
      row.appendChild(el('span', 'sp'));
      var hard = l.reasons.some(function (x) { return SOFT.indexOf(x) < 0; });
      if ((l.state === 'unpaid' || l.state === 'open' || l.state === 'retry_wait' || l.state === 'owner_check' || (l.state === 'check' && !hard)) && l.payAmount != null) {
        var pay = el('button', 'pay-btn pri', '済 ▾'); pay.type = 'button'; pay.onclick = function () { methodSheet(c, l, false); }; row.appendChild(pay);
        if (l.kind === 'monthly') { var g = el('button', 'pay-btn', '一括'); g.type = 'button'; g.onclick = function () { groupSheet(c, l); }; row.appendChild(g); }
        var wv = el('button', 'pay-btn', '免除'); wv.type = 'button';
        wv.onclick = function () { write('p_markOwner', { customerId: c.customerId, monthKey: O.mk, lineKey: l.lineKey, kind: 'waive' }).then(afterMark); };
        row.appendChild(wv);
      }
      if ((l.state === 'paid' || l.state === 'waived') && l.markId) {
        var hist = (c.history || []).filter(function (x) { return x.id === l.markId; })[0];
        var un = el('button', 'pay-btn', hist && hist.groupId ? '一括を取り消す' : '取り消す'); un.type = 'button';
        un.onclick = function () { write('p_undo', hist && hist.groupId ? { groupId: hist.groupId } : { markId: l.markId }).then(reloadOwner); };
        row.appendChild(un);
      }
      card.appendChild(row);
    });
    (c.orphans || []).forEach(function (o) {
      var row = el('div', 'pay-line');
      row.appendChild(el('span', 'pay-chip chk', o.merged ? '統合前の記録' : '契約が変わった'));
      row.appendChild(el('span', 'amt', yen(o.payAmount)));
      row.appendChild(el('span', 'sp'));
      c.lines.filter(function (l) { return l.kind === o.kind && l.payAmount === o.payAmount && l.state !== 'paid'; }).forEach(function (l) {
        var b = el('button', 'pay-btn pri', 'この行に付け替える'); b.type = 'button';
        b.onclick = function () { write('p_resolve', { markId: o.markId, mode: 'resolve', targetCustomerId: c.customerId, targetLineKey: l.lineKey }).then(reloadOwner); };
        row.appendChild(b);
      });
      var d = el('button', 'pay-btn', '解決済み'); d.type = 'button';
      d.onclick = function () { write('p_resolve', { markId: o.markId, mode: 'dismiss' }).then(reloadOwner); };
      row.appendChild(d);
      card.appendChild(row);
    });
    // やること
    (c.tasks || []).forEach(function (t) {
      var row = el('div', 'pay-line');
      row.appendChild(el('span', 'pay-chip' + (t.done ? ' ok' : ''), t.done ? '済' : (t.every ? '毎月' : 'やること')));
      row.appendChild(el('span', 'sp', t.todoBody));
      var del = el('button', 'pay-btn', '消す'); del.type = 'button';
      del.onclick = function () { write('p_taskDelete', { taskId: t.taskId, rev: t.rev }).then(reloadOwner); };
      row.appendChild(del);
      card.appendChild(row);
    });
    var add = el('button', 'pay-btn', '＋ やること'); add.type = 'button';
    add.onclick = function () {
      add.hidden = true;
      var ta = el('textarea', 'pay-ta'); ta.maxLength = 200; ta.setAttribute('aria-label', 'やること');
      card.appendChild(ta);
      [['month', '今月だけ'], ['every', '毎月']].forEach(function (sc) {
        var sv = el('button', 'pay-btn pri', sc[1]); sv.type = 'button'; sv.style.margin = '4px';
        sv.onclick = function () { var v = ta.value.trim(); if (!v) { ta.focus(); return; } write('p_taskSave', { customerId: c.customerId, monthKey: O.mk, body: v, scope: sc[0] }).then(reloadOwner); };
        card.appendChild(sv);
      });
      ta.focus();
    };
    card.appendChild(add);
    return card;
  }
  function reloadOwner(r) { if (r && r.success === false) toast('できませんでした（' + (r.detail || r.code) + '）'); openOwner(O.mk); }
  function afterMark(r) {
    if (r && r.success && r.markId) { var id = r.markId, gid = r.groupId; openOwner(O.mk); toast(gid ? '一括で済にしました' : '済にしました', function () { write('p_undo', gid ? { groupId: gid } : { markId: id }).then(reloadOwner); }); }
    else reloadOwner(r);
  }
  function sheet() { var s = el('div', 'pay-sheet'); document.body.appendChild(s); var x = el('button', 'pay-btn', '×'); x.type = 'button'; x.setAttribute('aria-label', '閉じる'); x.style.float = 'right'; x.onclick = function () { s.remove(); }; s.appendChild(x); return s; }
  function methodSheet(c, l) {
    var s = sheet();
    s.appendChild(el('div', 'pay-name', (c.name || '') + ' 様 ' + (KIND[l.kind] || '') + ' ' + yen(l.payAmount)));
    METHODS.forEach(function (m) {
      var b = el('button', 'pay-btn', m[1]); b.type = 'button'; b.style.margin = '4px';
      b.onclick = function () { s.remove(); write('p_markOwner', { customerId: c.customerId, monthKey: O.mk, lineKey: l.lineKey, kind: 'paid', method: m[0] }).then(afterMark); };
      s.appendChild(b);
    });
  }
  function groupSheet(c, l) {
    var s = sheet();
    s.appendChild(el('div', 'pay-name', (c.name || '') + ' 様 一括'));
    var sel = el('select'); sel.setAttribute('aria-label', '何月まで'); sel.style.cssText = 'min-height:44px;font-size:15px;margin:4px';
    for (var i = 1; i <= 11; i++) { var mk = addMonth(O.mk, i); var op = el('option', '', monthLabel(mk) + 'まで'); op.value = mk; sel.appendChild(op); }
    var amt = el('input'); amt.type = 'number'; amt.inputMode = 'numeric'; amt.placeholder = '受けた合計'; amt.setAttribute('aria-label', '受けた合計'); amt.style.cssText = 'min-height:44px;font-size:15px;margin:4px;width:10em';
    s.appendChild(sel); s.appendChild(amt);
    METHODS.forEach(function (m) {
      var b = el('button', 'pay-btn', m[1]); b.type = 'button'; b.style.margin = '4px';
      b.onclick = function () {
        var total = Number(amt.value); if (!(total >= 0) || String(amt.value).trim() === '') { amt.focus(); return; }
        s.remove();
        write('p_markOwner', { customerId: c.customerId, monthKey: O.mk, lineKey: l.lineKey, kind: 'paid', method: m[0], throughMonth: sel.value, total: Math.floor(total) }).then(afterMark);
      };
      s.appendChild(b);
    });
  }

  // ================================================================ トレーナー：印とポップアップ
  var T = { counts: null, at: 0 };
  /** 一覧を描くとき1回（5分は受け皿）。cb(counts) は数だけ（額・中身なし） */
  function flags(cb) {
    if (!uiOn()) return;
    if (T.counts && Date.now() - T.at < 5 * 60000) { cb(T.counts); return; }
    post('p_flags', {}).then(function (r) { if (r && r.success) { T.counts = r.counts || {}; T.at = Date.now(); cb(T.counts); } });
  }
  function badge(target, n) {
    if (!target || !n) return;
    var old = target.querySelector('.pay-badge'); if (old) old.remove();
    ensureCss();
    var b = el('span', 'pay-badge', '要対応 ' + n); b.setAttribute('data-pay-badge', '');
    target.appendChild(b);
  }
  function seen() { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function markSeen(k) { try { var s = seen(), d = todayJst(); for (var x in s) if (s[x] !== d) delete s[x]; s[k] = d; localStorage.setItem(SEEN_KEY, JSON.stringify(s)); } catch (e) {} }
  /** 顧客の詳細を開いたとき。同じ中身なら1日1回だけ自動で出す。閉じた後は見出しの印から開き直せる */
  function onCustomerOpen(customerId, name, headEl) {
    if (!uiOn()) return;
    post('p_popup', { customerId: customerId }).then(function (r) {
      if (!r || r.success !== true) return;   // PAY・PAY_TRAINER が off なら何も出さない
      var n = (r.items || []).length + (r.tasks || []).length;
      if (!n) return;
      var key = customerId + ':' + hash(JSON.stringify([r.items.map(function (x) { return x.lineKey; }), r.tasks.map(function (x) { return x.taskId + '.' + x.rev; })]));
      if (headEl) {
        badge(headEl, n);
        var bd = headEl.querySelector('[data-pay-badge]');
        if (bd) { bd.style.cursor = 'pointer'; bd.setAttribute('role', 'button'); bd.onclick = function () { showPopup(customerId, name, r); }; }
      }
      if (seen()[key] === todayJst()) return;
      markSeen(key);
      showPopup(customerId, name, r);
    });
  }
  function showPopup(customerId, name, r) {
    ensureCss();
    var old = document.getElementById('paySheet'); if (old) old.remove();
    var s = sheet(); s.id = 'paySheet';
    s.appendChild(el('div', 'pay-name', (name || '') + ' 様'));
    (r.items || []).forEach(function (it) {
      var row = el('div', 'pay-row');
      row.appendChild(el('span', 'pay-chip warn', '未払い'));
      row.appendChild(el('span', '', monthLabel(it.monthKey) + '分 ' + (KIND[it.kind] || '') + ' ' + yen(it.payAmount)));
      [['cash', '現金で受け取った'], ['paypay', 'PayPayで受け取った']].forEach(function (m) {
        var b = el('button', 'pay-btn pri', m[1]); b.type = 'button';
        b.onclick = function () {
          write('p_markStore', { customerId: customerId, monthKey: it.monthKey, lineKey: it.lineKey, method: m[0] }).then(function (res) {
            if (res && res.success) { row.remove(); T.counts = null; toast('受け取りました', function () { write('p_undoOwn', { markId: res.markId }).then(function () { T.counts = null; onCustomerOpen(customerId, name, null); }); }); }
            else toast('できませんでした（' + ((res && (res.detail || res.code)) || '不明') + '）');
          });
        };
        row.appendChild(b);
      });
      s.appendChild(row);
    });
    (r.tasks || []).forEach(function (t) {
      var row = el('div', 'pay-row');
      row.appendChild(el('span', 'pay-chip', 'やること'));
      row.appendChild(el('span', '', t.todoBody));
      var b = el('button', 'pay-btn pri', '済'); b.type = 'button';
      b.onclick = function () { write('p_taskDone', { taskId: t.taskId, done: true }).then(function (res) { if (res && res.success) { row.remove(); T.counts = null; } else toast('できませんでした'); }); };
      row.appendChild(b);
      s.appendChild(row);
    });
  }

  window.PayUI = { build: PAY_BUILD, ownerEntry: ownerEntry, openOwner: openOwner, flags: flags, badge: badge, onCustomerOpen: onCustomerOpen };
})();
