/* タスク連携（設計113 段階1・決定0310 の画面案）
 *   予約 LIFF（index.html）の全体の変数を使う：idToken・EDGE_URL・state（_isOwner）・liff
 *   ★Worker の TASK_HUB が開いていなければ t_* は 503＝何も出さない（既定で誰にも出ない）
 *   ★入口：下のタブ（お客様｜タスク｜自分｜店舗｜体験・numbers.js の TABS）／ホームのシートは1日1回（中身が変われば再び）
 *   ★説明文を書かない・押す場所は 44px 以上・確認のダイアログを出さず［元に戻す］5秒（済の後）・名前と本文は textContent
 *   ★本文に選んだ会員の名前が入っていたら［送る］の1回目で名前を塗り［このまま送る］に（止めない・nameInBody は Worker と同じ規則・H13）
 *   ★端末に保存するのはハッシュと日付だけ
 *   2026-12-22a 直し1：宛先の候補は在籍の全員（範囲で絞らない・Worker の people）・トレーナーの既定はオーナー・宛先なしの［送る］は宛先の題を注意の色に／
 *     お金・契約はスイッチ（モック）・「?」は題のすぐ右の丸／ボタンの列は収まらなければ折り返す（はみ出さない）／失敗の知らせは消さない（押すと消える）／
 *     10秒で「時間がかかっています」＋［もう一度］／文字を打つ間は下のタブを隠す（app-ui B3）
 *   2026-12-22b 関門②：「?」の押せる範囲を題名に重ねない（題名の直後から右へ 44px・丸は左に 6px 空けて置く）
 */
(function () {
  'use strict';
  var TASKS_BUILD = '2026-12-22b';
  var SEEN_KEY = 'tasks_seen_v1';
  var STATE = { open: '未着手', doing: '対応中', snoozed: '後回し', done: '確認待ち', confirmed: '確認済み', withdrawn: '取り下げ', merged: '束ねた' };
  var STATE_CLS = { open: 'c-open', doing: 'c-doing', snoozed: 'c-snz', done: 'c-wait', confirmed: 'c-done', withdrawn: 'c-done', merged: 'c-done' };
  var SECTION = { overdue: '期限切れ', today: '今日', new: '新しい依頼', returned: '差し戻し', waiting: '確認待ち（依頼した）' };
  var SEC_ORDER = ['overdue', 'today', 'new', 'returned', 'waiting'];
  var OPS = { doing: '対応中', snooze: '後回し', done: '済', confirm: '確認済み', 'return': '差し戻し', withdraw: '取り下げ', reassign: '担当替え', edit_due: '期日', comment: 'コメント', undo_done: '済を取り消す' };
  var DOW = '日月火水木金土';

  // ---------------------------------------------------------------- 名前の判定（Worker の lib/task-hub.js nameInBody と同じ規則・H13 が同じ表で両方を検査）
  function nameInBody(body, name) {
    if (typeof body !== 'string' || typeof name !== 'string') return false;
    var nm = name.normalize('NFKC').trim();
    if (!nm) return false;
    var sp = nm.search(/\s/);
    var family = sp > 0 ? nm.slice(0, sp).replace(/[\s　]+/g, '') : '';
    var full = nm.replace(/[\s　]+/g, '');
    var b = body.normalize('NFKC').replace(/[\s　]+/g, '');
    var words = [full, family].filter(function (w) { return w.length >= 2; });
    return words.some(function (w) { return b.indexOf(w) >= 0; });
  }
  //   本文の中で名前（氏名・姓）の当たる範囲（塗るため）。空白の違いは許す
  function nameRanges(body, name) {
    var nm = String(name || '').normalize('NFKC').trim(); if (!nm) return [];
    var sp = nm.search(/\s/);
    var words = [nm.replace(/[\s　]+/g, ''), sp > 0 ? nm.slice(0, sp) : ''].filter(function (w) { return w.length >= 2; });
    var src = String(body || '').normalize('NFKC'), out = [];
    words.forEach(function (w) {
      var re = new RegExp(Array.from(w).map(function (ch) { return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('[\\s\\u3000]*'), 'g'), m;
      while ((m = re.exec(src))) { out.push([m.index, m.index + m[0].length]); if (!m[0].length) re.lastIndex++; }
    });
    return out.sort(function (a, b) { return a[0] - b[0]; });
  }

  //   検索の照合だけに使う（ひらがな・カタカナ・空白の有無をそろえる）
  function norm(s) { return String(s || '').normalize('NFKC').replace(/[\s\u3000]+/g, '').replace(/[\u30a1-\u30f6]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0x60); }).toLowerCase(); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function btn(text, cls, fn) { var b = el('button', cls || 'tk-btn', text); b.type = 'button'; if (fn) b.onclick = fn; return b; }
  function isOwner() { return !!(typeof state !== 'undefined' && state && state._isOwner); }
  function reqId() { var a = new Uint8Array(12); (window.crypto || window.msCrypto).getRandomValues(a); return 't' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function fresh() { try { var f = (window.liff && liff.getIDToken) ? (liff.getIDToken() || '') : ''; if (f) idToken = f; } catch (e) {} }
  function post(action, params) {
    fresh();
    var body = { action: action, idToken: idToken };
    for (var k in (params || {})) if (Object.prototype.hasOwnProperty.call(params, k)) body[k] = params[k];
    return fetch(EDGE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return { success: false, code: 'BAD_RESPONSE' }; }); }, function () { return { success: false, code: 'NETWORK' }; });
  }
  function write(action, params) { var p = {}; for (var k in params) p[k] = params[k]; p.clientReqId = reqId(); return post(action, p); }
  function md(ymd) { var p = String(ymd || '').split('-'); return p.length === 3 ? Number(p[1]) + '/' + Number(p[2]) : ''; }
  function todayJst() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
  function addDays(ymd, n) { var p = ymd.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10); }
  function hash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
  function seen() { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function markSeen(h) { try { var s = {}; s[h] = todayJst(); localStorage.setItem(SEEN_KEY, JSON.stringify(s)); } catch (e) {} }

  var css = [
    '.tk-root{position:fixed;inset:0;background:#fafbfc;z-index:58;overflow:auto;-webkit-overflow-scrolling:touch;font-family:inherit;color:#1c2321}',
    '.num-tabs-on .tk-root{bottom:56px}',
    '.tk-wrap{max-width:560px;margin:0 auto;padding:0 14px 96px}',
    '.tk-head{display:flex;align-items:center;gap:10px;position:sticky;top:0;background:#fff;border-bottom:1px solid #e7ebf0;margin:0 -14px 12px;padding:10px 14px;z-index:1}',
    '.tk-head .tt{flex:1;min-width:0;font-size:17px;font-weight:700;white-space:nowrap;overflow:hidden}',
    '.tk-back{width:44px;height:44px;flex:none;border:1px solid #e7ebf0;border-radius:12px;background:#fff;font-size:18px;color:#1c2321;font-family:inherit}',
    '.tk-btn{min-height:44px;padding:0 14px;border-radius:10px;border:1.5px solid #243b66;background:#fff;color:#243b66;font:inherit;font-size:14px;font-weight:700;white-space:nowrap}',
    '.tk-btn.pri{background:#243b66;color:#fff}.tk-btn.del{border:1px solid #e09a86;color:#bb4630;font-weight:500}',
    '.tk-tabs{display:flex;background:#fff;border-bottom:1px solid #e7ebf0;margin:-12px -14px 12px}',
    '.tk-tabs button{flex:1;min-height:44px;border:0;border-bottom:2px solid transparent;background:none;font:inherit;font-size:14px;color:#5b6661;white-space:nowrap}',
    '.tk-tabs button.on{color:#243b66;font-weight:700;border-bottom-color:#243b66}',
    '.tk-sec{font-size:14px;font-weight:700;margin:16px 2px 8px;display:flex;align-items:center;gap:6px}',
    '.tk-card{background:#fff;border:1px solid #dde3ea;border-radius:14px;padding:2px 12px;margin-bottom:10px;box-shadow:0 1px 3px rgba(28,35,33,.07)}',
    '.tk-row{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-bottom:1px solid #e7ebf0;min-height:44px;cursor:pointer;width:100%;background:none;border-left:0;border-right:0;border-top:0;text-align:left;font:inherit;color:inherit}',
    '.tk-row:last-child{border-bottom:0}.tk-row .bd{flex:1;min-width:0}',
    '.tk-row .b{font-size:14px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
    '.tk-row .m{font-size:12px;color:#5b6661;margin-top:3px;display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center}',
    '.tk-od{color:#bb4630;font-weight:700}',
    '.tk-chip{display:inline-block;border-radius:999px;padding:3px 9px;font-size:12px;font-weight:700;white-space:nowrap;flex:none}',
    '.c-open{background:#fff;color:#1c2321;border:1px solid #8692a6}.c-doing{background:#edf2fb;color:#243b66}.c-snz{background:#f0f3f7;color:#5b6661}',
    '.c-wait{background:#f3ecdc;color:#6b5427}.c-ret{background:#fff0ea;color:#bb4630}.c-done{background:#f0f3f7;color:#6f7875;font-weight:500}',
    '.tk-money{border-radius:6px;padding:1px 6px;font-size:11px;font-weight:700;background:#f3ecdc;color:#6b5427}',
    '.tk-hol{border-radius:6px;padding:1px 6px;font-size:11px;background:#f0f3f7;color:#5b6661}',
    '.tk-bun{border-radius:6px;padding:1px 6px;font-size:11px;font-weight:700;background:#fff0ea;color:#bb4630}',
    '.tk-cnt{border-radius:999px;padding:2px 9px;font-size:12px;font-weight:700;white-space:nowrap;margin-left:6px}',
    '.tk-cnt.t{background:#edf2fb;color:#243b66}.tk-cnt.o{background:#fff0ea;color:#bb4630}',
    '.tk-dim{position:fixed;inset:0;background:rgba(17,22,31,.38);z-index:69}',
    '.tk-sheet{position:fixed;left:0;right:0;bottom:0;max-height:72vh;overflow:auto;background:#fff;border-radius:16px 16px 0 0;box-shadow:0 -6px 24px rgba(0,0,0,.18);z-index:70;padding:8px 14px 16px}',
    '.tk-grab{width:36px;height:4px;border-radius:2px;background:#d3d9e1;margin:2px auto 8px}',
    '.tk-gh{font-size:12px;color:#5b6661;margin:10px 0 0;font-weight:700}.tk-gh.o{color:#bb4630}',
    '.tk-btns{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.tk-btns .tk-btn{flex:1 0 auto}',
    '.tk-fld{margin-bottom:14px}.tk-k{font-size:13px;color:#5b6661;margin-bottom:6px}',
    '.tk-pills{display:flex;gap:6px;flex-wrap:wrap}.tk-pills.dow{gap:3px;flex-wrap:nowrap}',
    '.tk-pill{min-height:44px;padding:0 14px;border-radius:999px;border:1px solid #8692a6;background:#fff;font:inherit;font-size:14px;white-space:nowrap;color:#1c2321}',
    '.tk-pills.dow .tk-pill{padding:0;width:44px}',
    '.tk-pill.on{background:#243b66;border-color:#243b66;color:#fff;font-weight:700}',
    '.tk-inp{width:100%;min-height:44px;border:1px solid #8692a6;border-radius:10px;background:#fff;font:inherit;font-size:16px;padding:10px;box-sizing:border-box;color:#1c2321}',
    '.tk-ta{min-height:96px;line-height:1.6;white-space:pre-wrap}',
    '.tk-mark{background:#fff0ea;color:#bb4630;font-weight:700;border-radius:3px}',
    '.tk-marked{border:1px solid #e09a86;border-radius:10px;padding:10px;font-size:16px;line-height:1.6;margin-top:6px;white-space:pre-wrap}',
    '.tk-sw{display:flex;align-items:center;justify-content:space-between;min-height:44px}',
    '.tk-sw .tk-k{display:flex;align-items:center;gap:0;margin:0}',
    '.tk-q{width:44px;height:44px;border:0;background:none;color:#5b6661;font:inherit;font-size:13px}',
    '.tk-help{width:44px;height:44px;margin:-12px 0;flex:none;border:0;background:none;padding:0 0 0 6px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:flex-start;font:inherit}',
    '.tk-help span{width:20px;height:20px;border-radius:10px;border:1px solid #8692a6;color:#5b6661;font-size:12px;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box}',
    '.tk-tg{position:relative;width:50px;height:44px;flex:none;border:0;background:none;padding:0}',
    '.tk-tg::before{content:"";position:absolute;left:0;top:7px;width:50px;height:30px;border-radius:15px;background:#cfd6df}',
    '.tk-tg::after{content:"";position:absolute;left:3px;top:10px;width:24px;height:24px;border-radius:12px;background:#fff;transition:left .15s}',
    '.tk-tg.on::before{background:#243b66}.tk-tg.on::after{left:23px}',
    '.tk-need>.tk-fld>.tk-k{color:#bb4630;font-weight:700}',
    'body.tk-kb #numTabs{display:none!important}body.tk-kb .tk-root{bottom:0!important}',
    '.tk-hist{border-left:2px solid #e7ebf0;margin-left:6px;padding-left:12px}.tk-hist div{font-size:13px;padding:6px 0}.tk-hist small{display:block;color:#5b6661;font-size:12px}',
    '.tk-toast{position:fixed;left:14px;right:14px;bottom:70px;background:#1c2321;color:#fff;border-radius:10px;min-height:44px;display:flex;align-items:center;justify-content:space-between;padding:0 6px 0 14px;font-size:14px;z-index:80}',
    '.tk-toast button{min-height:44px;padding:0 10px;border:0;background:none;color:#ffd9cc;font:inherit;font-weight:700}',
    '.tk-empty{color:#5b6661;font-size:13px;text-align:center;padding:18px 0}.tk-err{color:#bb4630;font-size:14px;text-align:center;padding:18px 0 8px}',
    '.tk-spin{width:30px;height:30px;border-radius:50%;border:3px solid #edf2fb;border-top-color:#243b66;margin:40px auto 14px;animation:tkspin .8s linear infinite}@keyframes tkspin{to{transform:rotate(360deg)}}',
    '.tk-badge{display:inline-block;border-radius:999px;padding:2px 9px;font-size:12px;font-weight:700;margin-left:6px;white-space:nowrap}',
  ].join('');
  function ensureCss() { if (document.getElementById('tkCss')) return; var s = el('style'); s.id = 'tkCss'; s.textContent = css; document.head.appendChild(s); kbWatch(); }
  //   文字を打つ間（タスクの画面の文字の欄に入っている間）は下のタブを隠す（app-ui B3）。日付・選ぶ欄は端末のキーボードを出さないので数えない
  function isTextField(t) { return !!(t && t.closest && t.closest('#tkRoot') && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && /^(text|search)$/.test(t.type)))); }
  function kbWatch() {
    document.addEventListener('focusin', function (e) { if (isTextField(e.target)) document.body.classList.add('tk-kb'); });
    document.addEventListener('focusout', function (e) { if (isTextField(e.target)) document.body.classList.remove('tk-kb'); });
  }

  var T = { on: false, root: null, view: 'mine', me: null };
  function enabled() { return T.on; }

  // ---------------------------------------------------------------- 1件の行
  function row(x, onOpen) {
    var r = el('button', 'tk-row'); r.type = 'button'; r.setAttribute('data-occ', x.occId);
    var bd = el('div', 'bd');
    bd.appendChild(el('div', 'b', x.taskBody));
    var m = el('div', 'm');
    m.appendChild(el('span', x.overdue ? 'tk-od' : '', md(x.due)));
    if (x.holiday) m.appendChild(el('span', 'tk-hol', '休み明け'));
    if (x.money) m.appendChild(el('span', 'tk-money', 'お金・契約'));
    if (x.n > 1) m.appendChild(el('span', 'tk-bun', '未済 ' + x.n + '回分'));
    if (x.state === 'snoozed' && x.snoozeUntil) m.appendChild(el('span', '', md(x.snoozeUntil) + ' に再表示'));
    if (x.customerName) m.appendChild(el('span', '', x.customerName + ' 様'));
    if (x.unassigned) m.appendChild(el('span', '', '担当なし'));
    else if (x.assigneeName && T.view !== 'mine') m.appendChild(el('span', '', x.assigneeName));
    bd.appendChild(m);
    r.appendChild(bd);
    var st = x.state === 'open' && x.returnCount > 0 && x.section === 'returned' ? ['差し戻し', 'c-ret'] : [STATE[x.state] || '', STATE_CLS[x.state] || 'c-open'];
    r.appendChild(el('span', 'tk-chip ' + st[1], st[0]));
    r.onclick = function () { onOpen ? onOpen(x) : openOne(x.occId); };
    return r;
  }

  // ---------------------------------------------------------------- ホームを開いた瞬間のシート（1日1回・中身が変われば再び）
  /** 一覧（ホーム）を描いた後に呼ぶ。t_home が通れば有効＝下のタブにタスクが出る */
  function home() {
    return post('t_home', {}).then(function (r) {
      if (!r || r.success !== true) return null;   // TASK_HUB が閉じている（503）・範囲の外＝何も出さない
      ensureCss();
      var was = T.on; T.on = true; T.people = r.people || []; T.me = r.me || null;
      if (!was && window.NumbersUI && NumbersUI.rebuild) NumbersUI.rebuild();
      var items = r.items || [];
      deepLink();
      if (!items.length) return r;
      var h = hash(JSON.stringify(items.map(function (x) { return x.occId + '.' + x.rev + '.' + x.section; })));
      if (seen()[h] === todayJst()) return r;
      markSeen(h);
      showSheet(items);
      return r;
    });
  }
  function closeSheet() { ['tkSheet', 'tkDim'].forEach(function (id) { var e = document.getElementById(id); if (e) e.remove(); }); }
  function showSheet(items) {
    ensureCss(); closeSheet();
    var dim = el('div', 'tk-dim'); dim.id = 'tkDim'; dim.onclick = closeSheet;
    var s = el('div', 'tk-sheet'); s.id = 'tkSheet'; s.setAttribute('role', 'dialog');
    s.appendChild(el('div', 'tk-grab'));
    var t = el('div', 'tk-sec', 'タスク'); t.style.marginTop = '2px';
    var od = items.filter(function (x) { return x.section === 'overdue'; }).length;
    if (od) t.appendChild(el('span', 'tk-cnt o', '期限切れ ' + od));
    s.appendChild(t);
    SEC_ORDER.forEach(function (sec) {
      var xs = items.filter(function (x) { return x.section === sec; }); if (!xs.length) return;
      s.appendChild(el('div', 'tk-gh' + (sec === 'overdue' ? ' o' : ''), SECTION[sec]));
      xs.forEach(function (x) { s.appendChild(row(x, function () { closeSheet(); openOne(x.occId); })); });
    });
    var bs = el('div', 'tk-btns');
    bs.appendChild(btn('閉じる', 'tk-btn', closeSheet));
    bs.appendChild(btn('一覧を開く', 'tk-btn pri', function () { closeSheet(); openList('mine'); }));
    s.appendChild(bs);
    document.body.appendChild(dim); document.body.appendChild(s);
  }

  // ---------------------------------------------------------------- お客様の一覧：タスクのある方を上に・件数の印
  /** cards：[{ cid, el }]・list：行の親。数だけ受け取る（本文なし） */
  function flags(cards, list) {
    if (!T.on || !cards || !list) return;
    post('t_flags', {}).then(function (r) {
      if (!r || r.success !== true || !list.isConnected) return;
      var c = r.counts || {}, od = r.overdue || {};
      var withTask = cards.filter(function (x) { return c[x.cid] && x.el && x.el.parentNode === list; });
      var first = list.firstChild;
      withTask.forEach(function (x) { list.insertBefore(x.el, first); });   // 安定：中の順は今のまま
      withTask.forEach(function (x) {
        var old = x.el.querySelector('[data-tk-badge]'); if (old) old.remove();
        var b = el('span', 'tk-badge tk-cnt ' + (od[x.cid] ? 'o' : 't'), 'タスク ' + c[x.cid]); b.setAttribute('data-tk-badge', '');
        var nm = x.el.querySelector('.nm'); (nm || x.el).appendChild(b);
      });
    });
  }

  // ---------------------------------------------------------------- お客様の詳細：タスク欄と履歴
  function member(customerId, name, box) {
    if (!T.on || !box) return;
    post('t_member', { customerId: customerId }).then(function (r) {
      if (!r || r.success !== true || !box.isConnected) return;
      ensureCss();
      var old = box.querySelector('[data-tk-member]'); if (old) old.remove();
      var w = el('div'); w.setAttribute('data-tk-member', '');
      var h = el('div', 'tk-sec', 'タスク');
      if ((r.tasks || []).length) h.appendChild(el('span', 'tk-cnt ' + (r.tasks.some(function (x) { return x.overdue; }) ? 'o' : 't'), String(r.tasks.length)));
      var sp = el('span'); sp.style.flex = '1'; h.appendChild(sp);
      h.appendChild(btn('＋ 依頼', 'tk-btn', function () { openCreate({ customerId: customerId, customerName: name }); }));
      w.appendChild(h);
      var c = el('div', 'tk-card');
      if (!(r.tasks || []).length) c.appendChild(el('div', 'tk-empty', 'タスクはありません'));
      (r.tasks || []).forEach(function (x) { c.appendChild(row(x)); });
      w.appendChild(c);
      if ((r.history || []).length) {
        var hh = el('div', 'tk-sec', '履歴'); hh.appendChild(el('span', '', '直近3か月')).style.cssText = 'font-weight:400;color:#5b6661;font-size:12px';
        w.appendChild(hh);
        var hc = el('div', 'tk-card');
        r.history.forEach(function (x) { hc.appendChild(row(x)); });
        w.appendChild(hc);
        var more = btn('もっと見る', 'tk-btn', function () {
          var last = r.history[r.history.length - 1];
          post('t_member', { customerId: customerId, more: true, before: last.closedAt }).then(function (r2) {
            if (!r2 || !r2.success) return;
            (r2.history || []).forEach(function (x) { hc.appendChild(row(x)); });
            if (!(r2.history || []).length) more.remove();
          });
        });
        more.style.width = '100%';
        w.appendChild(more);
      }
      box.appendChild(w);
    });
  }

  // ---------------------------------------------------------------- タスクの一覧（自分宛て・依頼した・オーナーは全員）
  function rootOpen(title, action) {
    ensureCss(); closeRoot(true);
    T.root = el('div', 'tk-root'); T.root.id = 'tkRoot';
    var w = el('div', 'tk-wrap');
    var hd = el('div', 'tk-head');
    hd.appendChild(btn('←', 'tk-back', function () { back(); }));
    hd.appendChild(el('div', 'tt', title));
    if (action) hd.appendChild(action);
    w.appendChild(hd);
    T.root.appendChild(w);
    document.body.appendChild(T.root);
    if (window.NumbersUI && NumbersUI.sync) NumbersUI.sync();
    return w;
  }
  function closeRoot(keep) { document.body.classList.remove('tk-kb'); if (T.root && T.root.parentNode) T.root.parentNode.removeChild(T.root); T.root = null; T.stack = keep ? T.stack : []; if (!keep && window.NumbersUI && NumbersUI.sync) NumbersUI.sync(); }
  function isOpen() { return !!(T.root && T.root.isConnected); }
  function back() {
    if (!isOpen()) return false;
    var prev = (T.stack || []).pop();
    if (prev) { T.stack.pop(); prev(); } else closeRoot();
    return true;
  }
  function push(fn) { T.stack = T.stack || []; T.stack.push(fn); }
  function loading(w, again) {
    var sp = el('div', 'tk-spin'); sp.hidden = true; w.appendChild(sp);
    var slow = null;
    var t1 = setTimeout(function () { sp.hidden = false; }, 300);
    var t2 = setTimeout(function () {
      if (!sp.isConnected) return;
      slow = el('div'); slow.style.textAlign = 'center';
      slow.appendChild(el('div', 'tk-empty', '時間がかかっています'));
      if (again) slow.appendChild(btn('もう一度', 'tk-btn', again));
      w.appendChild(slow);
    }, 10000);
    return function () { clearTimeout(t1); clearTimeout(t2); sp.remove(); if (slow) slow.remove(); };
  }
  function failed(w, again) { w.appendChild(el('div', 'tk-err', '読み込めませんでした')); var b = btn('もう一度', 'tk-btn', again); var d = el('div'); d.style.textAlign = 'center'; d.appendChild(b); w.appendChild(d); }
  function openList(view) {
    T.view = view || T.view || 'mine';
    var w = rootOpen('タスク', btn('＋ 依頼', 'tk-btn pri', function () { openCreate({}); }));
    push(function () { openList(T.view); });
    var tabs = el('div', 'tk-tabs');
    [['mine', '自分宛て'], ['requested', '依頼した']].concat(isOwner() ? [['all', '全員']] : []).forEach(function (t) {
      var b = btn(t[1], t[0] === T.view ? 'on' : '', function () { T.stack = []; openList(t[0]); }); tabs.appendChild(b);
    });
    w.appendChild(tabs);
    var done = loading(w, function () { T.stack = []; openList(T.view); });
    post('t_list', { view: T.view }).then(function (r) {
      done();
      if (!T.root) return;
      if (!r || r.success !== true) return failed(w, function () { T.stack = []; openList(T.view); });
      var items = r.items || [];
      if (T.view === 'all') {
        var groups = [['担当なし', function (x) { return x.unassigned; }, 'o'], ['期限切れ', function (x) { return x.overdue; }, 'o'], ['後回し3回以上', function (x) { return x.snooze3; }, 't']];
        var used = {};
        groups.forEach(function (g) {
          var xs = items.filter(function (x) { return !used[x.occId] && g[1](x); }); if (!xs.length) return;
          xs.forEach(function (x) { used[x.occId] = 1; });
          var h = el('div', 'tk-sec', g[0]); h.appendChild(el('span', 'tk-cnt ' + g[2], String(xs.length))); w.appendChild(h);
          var c = el('div', 'tk-card'); xs.forEach(function (x) { c.appendChild(row(x)); }); w.appendChild(c);
        });
        if ((r.unreachable || []).length) {
          var h2 = el('div', 'tk-sec', 'LINE が届かない'); h2.appendChild(el('span', 'tk-cnt o', String(r.unreachable.length))); w.appendChild(h2);
          var c2 = el('div', 'tk-card');
          r.unreachable.forEach(function (p) { var rr = el('div', 'tk-row'); rr.appendChild(el('div', 'bd', p.name)); rr.appendChild(el('span', 'tk-chip c-snz', p.state === 'not_friend' ? '友だち追加なし' : p.state === 'no_line_id' ? 'LINE 未連携' : '確かめられない')); c2.appendChild(rr); });
          w.appendChild(c2);
        }
        var rest = items.filter(function (x) { return !used[x.occId]; });
        if (rest.length) { var h3 = el('div', 'tk-sec', 'ほか'); h3.appendChild(el('span', 'tk-cnt t', String(rest.length))); w.appendChild(h3); var c3 = el('div', 'tk-card'); rest.forEach(function (x) { c3.appendChild(row(x)); }); w.appendChild(c3); }
        if (!items.length && !(r.unreachable || []).length) w.appendChild(el('div', 'tk-empty', 'タスクはありません'));
        return;
      }
      if (!items.length) { w.appendChild(el('div', 'tk-empty', 'タスクはありません')); return; }
      var c = el('div', 'tk-card'); items.forEach(function (x) { c.appendChild(row(x)); }); w.appendChild(c);
    });
  }

  // ---------------------------------------------------------------- 1件
  function openOne(occId) {
    var w = rootOpen('タスク');
    push(function () { openOne(occId); });
    var done = loading(w, function () { T.stack.pop(); openOne(occId); });
    post('t_get', { occId: occId }).then(function (r) {
      done();
      if (!T.root) return;
      if (!r || r.success !== true) return failed(w, function () { T.stack.pop(); openOne(occId); });
      var x = r.task, can = r.can || [];
      var card = el('div', 'tk-card'); card.style.padding = '12px';
      var top = el('div'); top.style.cssText = 'display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap';
      top.appendChild(el('span', 'tk-chip ' + (STATE_CLS[x.state] || 'c-open'), STATE[x.state] || ''));
      if (x.money) top.appendChild(el('span', 'tk-money', 'お金・契約'));
      if (x.n > 1) top.appendChild(el('span', 'tk-bun', '未済 ' + x.n + '回分'));
      card.appendChild(top);
      var b = el('div', '', x.taskBody); b.style.cssText = 'font-size:16px;font-weight:700;line-height:1.5;white-space:pre-wrap'; card.appendChild(b);
      var m = el('div'); m.style.cssText = 'font-size:12px;color:#5b6661;margin-top:8px;display:flex;gap:10px;flex-wrap:wrap';
      m.appendChild(el('span', x.overdue ? 'tk-od' : '', '期日 ' + md(x.due)));
      if (x.holiday) m.appendChild(el('span', 'tk-hol', '休み明け'));
      if (x.recurrence !== 'once') m.appendChild(el('span', '', x.recurrence === 'daily' ? '毎日' : x.recurrence === 'weekly' ? '毎週' + DOW[x.recDow] + '曜' : '毎月' + (x.recDom >= 31 ? '末日' : x.recDom + '日')));
      if (x.assigneeName) m.appendChild(el('span', '', '担当 ' + x.assigneeName));
      if (x.requesterName) m.appendChild(el('span', '', '依頼 ' + x.requesterName));
      if (x.customerName) m.appendChild(el('span', '', x.customerName + ' 様'));
      card.appendChild(m);
      w.appendChild(card);
      var main = ['doing', 'snooze', 'done', 'return', 'confirm'].filter(function (op) { return can.indexOf(op) >= 0; });
      if (main.length) {
        var bs = el('div', 'tk-btns');
        main.forEach(function (op) { bs.appendChild(btn(OPS[op], 'tk-btn' + (op === 'done' || op === 'confirm' ? ' pri' : ''), function () { doOp(x, op, r); })); });
        w.appendChild(bs);
      }
      var sub = ['reassign', 'edit_due', 'comment', 'withdraw', 'undo_done'].filter(function (op) { return can.indexOf(op) >= 0; });
      if (sub.length) {
        var bs2 = el('div', 'tk-btns');
        sub.forEach(function (op) { bs2.appendChild(btn(OPS[op], 'tk-btn' + (op === 'withdraw' ? ' del' : ''), function () { doOp(x, op, r); })); });
        w.appendChild(bs2);
      }
      w.appendChild(el('div', 'tk-sec', '履歴'));
      var hl = el('div', 'tk-hist');
      (r.events || []).forEach(function (e) {
        var d = el('div', '', evText(e));
        if (e.taskNote) d.appendChild(el('div', '', '「' + e.taskNote + '」'));
        d.appendChild(el('small', '', when(e.at) + (e.byName ? ' ' + e.byName : '')));
        hl.appendChild(d);
      });
      w.appendChild(hl);
    });
  }
  function when(ms) { var d = new Date(Number(ms) + 9 * 3600000); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + d.getUTCHours() + ':' + ('0' + d.getUTCMinutes()).slice(-2); }
  function evText(e) {
    return ({ create: '依頼', claim: '引き受けた', doing: '対応中', done: '済', undo_done: '済を取り消した', confirm: '確認済み', 'return': '差し戻し', snooze: '後回し（' + md(e.snoozeUntil) + ' に再表示）',
      wake: '後回しから戻った', withdraw: '取り下げ', reassign: '担当替え' + (e.newAssigneeName ? '（' + e.newAssigneeName + '）' : ''), comment: 'コメント', edit_due: '期日を ' + md(e.newDue) + ' に',
      'import': '前のタスクから移した', extend: e.newDue ? '期日 ' + md(e.newDue) : '期日', merge: '次の回に束ねた' })[e.kind] || '';
  }
  /** 知らせ。成功は数秒で消える・失敗（bad）は消さず、押すと消える（app-ui F3） */
  function toast(text, undo, bad) {
    var old = document.getElementById('tkToast'); if (old) old.remove();
    var t = el('div', 'tk-toast'); t.id = 'tkToast'; t.appendChild(el('span', '', text));
    if (undo) t.appendChild(btn('元に戻す', '', function () { t.remove(); undo(); }));
    document.body.appendChild(t);
    if (bad) { t.setAttribute('data-bad', ''); t.onclick = function () { t.remove(); }; return; }
    setTimeout(function () { if (t.isConnected) t.remove(); }, undo ? 5000 : 3000);
  }
  /** 理由・日付・担当を1つだけ聞く小さなシート（説明文なし） */
  function ask(kind, r, cb) {
    ensureCss(); closeSheet();
    var dim = el('div', 'tk-dim'); dim.id = 'tkDim'; dim.onclick = closeSheet;
    var s = el('div', 'tk-sheet'); s.id = 'tkSheet';
    s.appendChild(el('div', 'tk-grab'));
    var inp;
    if (kind === 'date') { inp = el('input', 'tk-inp'); inp.type = 'date'; inp.min = addDays(todayJst(), 1); inp.value = addDays(todayJst(), 1); }
    else if (kind === 'due') { inp = el('input', 'tk-inp'); inp.type = 'date'; inp.value = r.task.dueBase; }
    else if (kind === 'person') {
      inp = el('div', 'tk-pills'); inp.value = '';
      (r.people || []).forEach(function (p) { var b = btn(p.name, 'tk-pill', function () { inp.value = p.trainerId; Array.prototype.forEach.call(inp.children, function (c) { c.className = 'tk-pill' + (c === b ? ' on' : ''); }); }); inp.appendChild(b); });
    } else { inp = el('textarea', 'tk-inp tk-ta'); inp.maxLength = 200; }
    s.appendChild(inp);
    var bs = el('div', 'tk-btns');
    bs.appendChild(btn('やめる', 'tk-btn', closeSheet));
    bs.appendChild(btn('決める', 'tk-btn pri', function () { var v = String(inp.value || '').trim(); if (!v) { if (inp.focus) inp.focus(); return; } closeSheet(); cb(v); }));
    s.appendChild(bs);
    document.body.appendChild(dim); document.body.appendChild(s);
  }
  function doOp(x, op, r) {
    var send = function (extra) {
      var p = { occId: x.occId, op: op, rev: x.rev }; for (var k in extra) p[k] = extra[k];
      write('t_act', p).then(function (res) {
        if (!res || res.success !== true) { toast('できませんでした' + (res && res.code === 'CONFLICT' ? '（他の操作が先に入りました）' : ''), null, true); T.stack.pop(); openOne(x.occId); return; }
        T.stack.pop();
        if (op === 'done') {
          toast('済にしました', function () { post('t_get', { occId: x.occId }).then(function (g) { if (g && g.success) write('t_act', { occId: x.occId, op: 'undo_done', rev: g.task.rev }).then(function () { if (isOpen()) openOne(x.occId); }); }); });
        }
        openOne(x.occId);
      });
    };
    if (op === 'snooze') return ask('date', r, function (v) { send({ until: v }); });
    if (op === 'return' || op === 'withdraw') return ask('text', r, function (v) { send({ reason: v }); });
    if (op === 'comment') return ask('text', r, function (v) { send({ note: v }); });
    if (op === 'edit_due') return ask('due', r, function (v) { send({ due: v }); });
    if (op === 'reassign') return ask('person', r, function (v) { send({ assigneeId: v }); });
    send({});
  }

  // ---------------------------------------------------------------- 依頼を作る
  function openCreate(pre) {
    pre = pre || {};
    var f = { kind: 'one', assigneeId: null, rec: 'once', dow: null, dom: null, due: addDays(todayJst(), 3), money: false, customerId: pre.customerId || null, customerName: pre.customerName || '', warned: false };
    var sendBtn = btn('送る', 'tk-btn pri', function () { submit(); });
    var w = rootOpen('依頼', sendBtn);
    push(function () { openCreate(pre); });
    var people = [];
    var ta = el('textarea', 'tk-inp tk-ta'); ta.maxLength = 200;
    var marked = el('div', 'tk-marked'); marked.hidden = true;
    ta.oninput = function () { if (f.warned) { f.warned = false; sendBtn.textContent = '送る'; marked.hidden = true; } };
    function pills(opts, cur, cls, on) {
      var p = el('div', 'tk-pills' + (cls ? ' ' + cls : ''));
      opts.forEach(function (o) { var b = btn(o[1], 'tk-pill' + (o[0] === cur ? ' on' : ''), function () { on(o[0]); Array.prototype.forEach.call(p.children, function (c) { c.className = 'tk-pill' + (c === b ? ' on' : ''); }); }); p.appendChild(b); });
      return p;
    }
    function fld(label, node) { var d = el('div', 'tk-fld'); if (label) d.appendChild(el('div', 'tk-k', label)); d.appendChild(node); return d; }
    var whoBox = el('div'); var recBox = el('div'); var dueBox = el('div');
    function drawWho() {
      whoBox.textContent = ''; whoBox.className = f.need ? 'tk-need' : '';
      var opts = people.map(function (p) { return ['one:' + p.trainerId, p.name]; }).concat([['any', 'トレーナー全員']]);
      whoBox.appendChild(fld('宛先', pills(opts, f.kind === 'one' ? 'one:' + f.assigneeId : (f.kind === 'any' || f.kind === 'each') ? 'any' : '', '', function (v) {
        if (v === 'any') { f.kind = f.kind === 'each' ? 'each' : 'any'; f.assigneeId = null; } else { f.kind = 'one'; f.assigneeId = v.slice(4); }
        f.need = false; drawWho();
      })));
      if (f.kind === 'any' || f.kind === 'each') whoBox.appendChild(fld('', pills([['any', '誰か1人'], ['each', '全員それぞれ']], f.kind, '', function (v) { f.kind = v; })));
    }
    function drawRec() {
      recBox.textContent = ''; dueBox.textContent = '';
      recBox.appendChild(fld('くり返し', pills([['once', '単発'], ['daily', '毎日'], ['weekly', '毎週'], ['monthly', '毎月']], f.rec, '', function (v) { f.rec = v; drawRec(); })));
      if (f.rec === 'once') { var d = el('input', 'tk-inp'); d.type = 'date'; d.min = todayJst(); d.value = f.due; d.onchange = function () { f.due = d.value; }; dueBox.appendChild(fld('期日', d)); }
      if (f.rec === 'weekly') dueBox.appendChild(fld('', pills('月火水木金土日'.split('').map(function (c) { return [DOW.indexOf(c), c]; }), f.dow, 'dow', function (v) { f.dow = v; })));
      if (f.rec === 'monthly') {
        var s = el('select', 'tk-inp');
        for (var i = 1; i <= 31; i++) { var o = el('option', '', i === 31 ? '末日' : i + '日'); o.value = String(i); s.appendChild(o); }
        s.value = String(f.dom || 1); f.dom = Number(s.value); s.onchange = function () { f.dom = Number(s.value); };
        dueBox.appendChild(fld('', s));
      }
    }
    var custBox = el('div');
    function drawCust() {
      custBox.textContent = '';
      if (f.customerId) {
        var inp = el('div', 'tk-inp'); inp.style.display = 'flex'; inp.style.alignItems = 'center';
        inp.appendChild(el('span', '', f.customerName + ' 様'));
        var sp = el('span'); sp.style.flex = '1'; inp.appendChild(sp);
        inp.appendChild(btn('×', 'tk-q', function () { f.customerId = null; f.customerName = ''; drawCust(); }));
        custBox.appendChild(fld('お客様', inp));
        return;
      }
      //   🔍 の1本の欄（名簿の検索と同じ：ひらがな・カタカナ・空白の有無）。名簿は一覧が既に持っている見られる会員だけ
      var q = el('input', 'tk-inp'); q.type = 'search'; q.placeholder = '🔍 選ばない';
      var res = el('div', 'tk-card'); res.hidden = true;
      q.oninput = function () {
        res.textContent = '';
        var k = norm(q.value); if (!k) { res.hidden = true; return; }
        var hits = (T.customers || []).filter(function (c) { return norm(c.name).indexOf(k) >= 0 || norm(c.kana).indexOf(k) >= 0; }).slice(0, 8);
        hits.forEach(function (c) { var r = btn(c.name + ' 様', 'tk-row', function () { f.customerId = c.customerId; f.customerName = c.name; drawCust(); }); res.appendChild(r); });
        res.hidden = !hits.length;
      };
      var d = fld('お客様', q); d.appendChild(res); custBox.appendChild(d);
    }
    //   お金・契約：題＋すぐ右の「?」・右端にスイッチ（モックの .tg）
    var money = el('div', 'tk-sw');
    var ml = el('div', 'tk-k', 'お金・契約');
    var q = btn('', 'tk-help', function () { toast('依頼した人の確認まで閉じない・期日を延ばさない'); }); q.setAttribute('aria-label', 'お金・契約とは'); q.appendChild(el('span', '', '?')); ml.appendChild(q);
    money.appendChild(ml);
    var tg = btn('', 'tk-tg', function () { f.money = !f.money; tg.className = 'tk-tg' + (f.money ? ' on' : ''); tg.setAttribute('aria-checked', f.money ? 'true' : 'false'); });
    tg.setAttribute('role', 'switch'); tg.setAttribute('aria-checked', 'false'); tg.setAttribute('aria-label', 'お金・契約');
    money.appendChild(tg);
    w.appendChild(whoBox); w.appendChild(custBox); w.appendChild(recBox); w.appendChild(dueBox); w.appendChild(fld('', money));
    var tf = fld('内容', ta); tf.appendChild(marked); w.appendChild(tf);
    drawCust(); drawRec(); drawWho();
    //   宛先の候補：在籍の全員から自分を除く（Worker が範囲で絞らずに返す）・オーナーを先頭に（モック）。トレーナーの既定はオーナー
    people = (T.people || []).filter(function (p) { return p.trainerId !== T.me; });
    people = people.filter(function (p) { return p.owner; }).concat(people.filter(function (p) { return !p.owner; }));
    if (f.kind === 'one' && !f.assigneeId && !isOwner() && people.length && people[0].owner) f.assigneeId = people[0].trainerId;
    drawWho();
    function submit() {
      var body = String(ta.value || '').trim();
      if (!body) { ta.focus(); return; }
      if (f.kind === 'one' && !f.assigneeId) { f.need = true; drawWho(); if (whoBox.scrollIntoView) whoBox.scrollIntoView({ block: 'center' }); return; }
      if (f.rec === 'weekly' && f.dow == null) return;
      if (f.customerId && !f.warned && nameInBody(body, f.customerName)) {
        f.warned = true; sendBtn.textContent = 'このまま送る';
        marked.textContent = ''; var src = body.normalize('NFKC'), pos = 0;
        nameRanges(body, f.customerName).forEach(function (rg) { if (rg[0] < pos) return; marked.appendChild(document.createTextNode(src.slice(pos, rg[0]))); marked.appendChild(el('span', 'tk-mark', src.slice(rg[0], rg[1]))); pos = rg[1]; });
        marked.appendChild(document.createTextNode(src.slice(pos))); marked.hidden = false;
        return;
      }
      var p = { assigneeKind: f.kind, body: body, recurrence: f.rec, needsConfirm: f.money };
      if (f.kind === 'one') p.assigneeId = f.assigneeId;
      if (f.customerId) p.customerId = f.customerId;
      if (f.rec === 'once') p.dueDate = f.due;
      if (f.rec === 'weekly') p.recDow = f.dow;
      if (f.rec === 'monthly') p.recDom = f.dom;
      sendBtn.disabled = true;
      write('t_save', p).then(function (r) {
        sendBtn.disabled = false;
        if (!r || r.success !== true) { toast('送れませんでした', null, true); return; }
        toast('依頼しました'); T.stack = []; openList(T.view || 'requested');
      });
    }
  }

  // ---------------------------------------------------------------- リンク（?task=<occ>・?tasks=1）
  var linked = false;
  function deepLink() {
    if (linked) return; linked = true;
    var q = String(location.search || '');
    var m = /[?&]task=([A-Za-z0-9_-]{6,80})/.exec(q);
    if (m) { openOne(m[1]); return; }
    if (/[?&]tasks=1(&|$)/.test(q)) openList('mine');
  }

  /** index.html の一覧が持っている見られる会員（依頼を作る画面の検索だけに使う・端末に保存しない） */
  function customers(list) { T.customers = (list || []).map(function (c) { return { customerId: c.customerId, name: String(c.name || ''), kana: String(c.kana || '') }; }); }
  window.TasksUI = { customers: customers, home: home, flags: flags, member: member, openList: openList, openOne: openOne, openCreate: openCreate, close: function () { closeRoot(); }, back: back,
    isOpen: isOpen, enabled: enabled, nameInBody: nameInBody, build: TASKS_BUILD };
})();
