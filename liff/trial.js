/* 設計90 段1〜3 の画面：招待 URL（トレーナーが作る・お客様が開く）と体験の結果の入力
 *   予約 LIFF（index.html）の全体の変数を使う：api・show・state・liff
 *   ★GAS がスイッチ off なら NOT_OPEN＝トレーナーの行もボタンも出さない（既定で誰にも出ない）。お客様の招待の画面は券の状態だけで出し分ける
 *   ★説明文を書かない・押す場所は 44px 以上・確認ダイアログを足さない（例外は確定済みの招待の［取り消す］だけ＝2026-12-16 オーナー決定）・名前は textContent で入れる
 *   ★金額は書かない（決定0253）。招待の画面に「料金は担当に確認」の1行だけ（2026-12-16 オーナー決定・確定の LINE には足さない）
 *   ★設計120（12-27・手引き B20）：結果のカードの上の操作は手元で選ぶだけ・最後の［保存］1回で結果とタグをまとめて送る・保存中はそのカードだけ止める
 *   ★設計120（12-26）：体験の結果のカードにオーナーだけ種別のタグの印（GAS の一覧が owner:true と tags を返したときだけ）→ 押すと下から選択（報酬あり／報酬なし・数えないの2段）→ 選ぶとすぐ保存。
 *     体験ではないを選んで一覧から消えるときだけ5秒の［元に戻す］・下に畳んだ「対象外 n件」（体験ではない・タグ未選択）でも同じ印から選び直す
 *   ★設計119：招待の一覧に［日時を変える］（GAS の一覧が move:true のときだけ・招待中と確定だけ）→ 日付と時刻 → 確認の1段（変更前 → 変更後）→ 送る。日時は日本時間で組む
 */
(function () {
  'use strict';
  var TRIAL_UI_BUILD = '2026-12-27a';
  var LINE_OA = 'https://lin.ee/U8oLJPT';   // gas/コード.js SETTINGS.LINE_URL と同じ
  var PRIVACY_URL = 'https://tokowaka-gym.com/privacy-policy.html';   // 正本は会社 repo の tokowaka-lp/legal/privacy-policy.html（決定0258/0259）
  var H = { home: null, homeAt: 0 };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function btn(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; if (fn) b.onclick = fn; return b; }
  function call(p) { return api(p).then(function (r) { return r || { success: false, code: 'NO_RESPONSE' }; }, function () { return { success: false, code: 'NETWORK' }; }); }

  var css = [
    '.tri-root{position:fixed;inset:0;background:#f6f7f9;z-index:61;overflow:auto;-webkit-overflow-scrolling:touch}',
    '.tri-wrap{max-width:560px;margin:0 auto;padding:12px 14px 96px}',
    '.tri-head{display:flex;align-items:center;gap:8px;margin-bottom:10px}.tri-head b{flex:1;font-size:17px}',
    '.tri-back{min-height:44px;min-width:44px;border-radius:10px;border:1px solid #c9d1de;background:#fff;font-size:18px}',
    '.tri-card{background:#fff;border-radius:12px;padding:14px;margin-bottom:10px}',
    '.tri-when{font-size:20px;font-weight:700}.tri-sub{font-size:13px;color:#556;margin-top:4px}',
    '.tri-in{width:100%;min-height:48px;border:1px solid #8692a6;border-radius:10px;font-size:16px;padding:0 12px;box-sizing:border-box;margin:6px 0 10px}',
    '.tri-row2{display:flex;gap:8px}.tri-row2 .tri-in{flex:1}',
    '.tri-main{width:100%;min-height:52px;border-radius:12px;border:0;background:#243b66;color:#fff;font-size:17px;font-weight:700}',
    '.tri-main[disabled]{opacity:.5}',
    '.tri-ghost{width:100%;min-height:44px;border-radius:12px;border:1px solid #c9d1de;background:#fff;font-size:15px;margin-top:8px}',
    '.tri-link{display:block;text-align:center;min-height:44px;line-height:44px;font-size:13px;color:#556;background:none;border:0;width:100%}',
    '.tri-seg{display:flex;gap:8px;margin-top:10px}.tri-seg button{flex:1;min-height:48px;border-radius:10px;border:1px solid #8692a6;background:#fff;font-size:16px}',
    '.tri-seg button.on{background:#243b66;color:#fff;border-color:#243b66}',
    '.tri-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.tri-chips button{min-height:44px;padding:0 14px;border-radius:999px;border:1px solid #8692a6;background:#fff;font-size:14px}',
    '.tri-chips button.on{background:#243b66;color:#fff;border-color:#243b66}',
    '.tri-tag{min-height:44px;padding:0 14px;border-radius:999px;border:0;background:#f3ecdc;color:#6b5427;font-size:14px;margin-top:8px}',
    '.tri-tag.none{background:#fff0ea;color:#bb4630}',
    '.tri-pick{position:fixed;left:0;right:0;bottom:0;z-index:63;background:#fff;border-radius:14px 14px 0 0;padding:12px 14px 18px;box-shadow:0 -2px 12px rgba(0,0,0,.15)}',
    '.tri-pick .gh{font-size:12px;color:#5b6661;margin:8px 0 2px}.tri-pick .row{display:flex;flex-wrap:wrap;gap:8px}',
    '.tri-pick button{min-height:44px;padding:0 14px;border-radius:10px;border:1px solid #8692a6;background:#fff;font-size:15px}.tri-pick button.on{background:#243b66;color:#fff;border-color:#243b66}',
    '.tri-reason-tail{margin-top:10px}.tri-reason-tail .tri-in{margin:0 0 8px}',
    '.tri-chip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700;background:#eef1f6}',
    '.tri-warn{color:#8a1c1c}',
    '.tri-undo{position:fixed;left:12px;right:12px;bottom:16px;z-index:62;display:flex;align-items:center;gap:10px;background:#1c2321;color:#fff;border-radius:12px;padding:8px 8px 8px 14px}',
    '.tri-undo span{flex:1}.tri-undo button{min-height:44px;padding:0 14px;border-radius:10px;border:0;background:#fff;color:#1c2321;font-weight:700}',
    '.tri-note{font-size:12px;color:#556;text-align:center;margin:4px 0 6px}.tri-note a{display:inline-block;min-height:44px;line-height:44px;color:#243b66}',
    '.tri-url{word-break:break-all;font-size:13px;background:#f2f4f7;border-radius:8px;padding:10px;margin:8px 0;-webkit-user-select:all;user-select:all}',
    '.tri-url.sel{outline:2px solid #243b66}',
    'button.tri-copied{background:#1f7a4d;border-color:#1f7a4d;color:#fff;font-weight:700}',
    '.tri-toast{position:fixed;left:12px;right:12px;bottom:16px;z-index:62;background:#1c2321;color:#fff;border-radius:12px;padding:12px 14px;text-align:center;font-size:15px}',
  ].join('');
  function ensureCss() { if (document.getElementById('triCss')) return; var s = el('style'); s.id = 'triCss'; s.textContent = css; document.head.appendChild(s); }
  function root(title, onBack) {
    ensureCss(); closeRoot();
    var r = el('div', 'tri-root'); r.id = 'triRoot';
    var w = el('div', 'tri-wrap'); r.appendChild(w);
    var hd = el('div', 'tri-head');
    if (onBack) { var b = btn('tri-back', '←', onBack); b.setAttribute('aria-label', '戻る'); hd.appendChild(b); }
    hd.appendChild(el('b', '', title)); w.appendChild(hd);
    document.body.appendChild(r);
    return w;
  }
  function closeRoot() { var r = document.getElementById('triRoot'); if (r && r.parentNode) r.parentNode.removeChild(r); }

  // ================================================================ URL の読み方（?inv=／liff.state に包まれた ?inv=）
  function q(name) {
    try {
      var s = new URLSearchParams(location.search || ''), v = s.get(name) || '';
      if (!v && s.get('liff.state')) { var st = String(s.get('liff.state')), qi = st.indexOf('?'); if (qi >= 0) v = new URLSearchParams(st.slice(qi + 1)).get(name) || ''; }
      return v;
    } catch (e) { return ''; }
  }
  function invParam() { var v = q('inv'); return /^[A-Za-z0-9_-]{30,64}$/.test(v) ? v : ''; }

  // ================================================================ お客様が開く（1画面）
  function openInvite(inv) {
    var w = root('体験のご予約', null);
    var card = el('div', 'tri-card', '…'); w.appendChild(card);
    return call({ action: 'line_trialInviteOpen', inv: inv }).then(function (r) {
      card.textContent = '';
      if (r.success && r.state === 'open') return inviteForm(w, card, inv, r);
      if (r.success && r.state === 'done') { card.appendChild(el('div', 'tri-when', r.startLabel || '')); card.appendChild(el('div', 'tri-sub', 'ご予約を承っています')); return; }
      if (r.success && r.state === 'member') {
        card.appendChild(el('div', '', '会員の方は通常のご予約からお申し込みください'));
        w.appendChild(btn('tri-main', '予約の画面へ', function () { location.href = location.pathname; }));
        return;
      }
      if (r.code === 'BUSY') { card.appendChild(el('div', 'tri-warn', '混み合っています。少し時間をおいて開き直してください')); return; }
      card.appendChild(el('div', '', 'この招待は使えません'));
      var a = el('a', 'tri-ghost', '公式 LINE で問い合わせる'); a.href = LINE_OA; a.target = '_blank'; a.rel = 'noopener'; a.style.display = 'block'; a.style.textAlign = 'center'; a.style.lineHeight = '44px'; a.style.textDecoration = 'none'; a.style.color = '#1c2321';
      w.appendChild(a);
    });
  }
  function inviteForm(w, card, inv, r) {
    card.appendChild(el('div', 'tri-when', r.startLabel || ''));
    card.appendChild(el('div', 'tri-sub', '担当 ' + (r.trainerName || '') + '　' + (r.place || '')));
    var fr = el('div'); fr.setAttribute('data-tri', 'friend'); w.appendChild(fr);
    try {
      if (window.liff && liff.getFriendship) liff.getFriendship().then(function (f) {
        if (f && f.friendFlag === false) { var a = el('a', 'tri-ghost', '友だち追加'); a.href = LINE_OA; a.target = '_blank'; a.rel = 'noopener'; a.style.display = 'block'; a.style.textAlign = 'center'; a.style.lineHeight = '44px'; a.style.color = '#06c755'; a.style.textDecoration = 'none'; fr.appendChild(a); }
      }, function () {});
    } catch (e) {}
    var f = el('div', 'tri-card');
    var row = el('div', 'tri-row2');
    var ln = el('input', 'tri-in'); ln.id = 'triLast'; ln.placeholder = '姓'; ln.autocomplete = 'family-name';
    var fn = el('input', 'tri-in'); fn.id = 'triFirst'; fn.placeholder = '名'; fn.autocomplete = 'given-name';
    row.appendChild(ln); row.appendChild(fn); f.appendChild(row);
    var ph = el('input', 'tri-in'); ph.id = 'triPhone'; ph.type = 'tel'; ph.placeholder = '電話番号'; ph.autocomplete = 'tel'; ph.inputMode = 'tel'; f.appendChild(ph);
    var err = el('div', 'tri-warn'); err.setAttribute('data-tri', 'err'); f.appendChild(err);
    w.appendChild(f);
    var go = btn('tri-main', 'この日時で予約する');
    go.setAttribute('data-tri', 'confirm');
    go.onclick = function () {
      var v = collect();
      var bad = check(v);
      if (bad) { err.textContent = bad; return; }
      err.textContent = ''; go.disabled = true; go.textContent = '送信中…';
      call({ action: 'line_trialInviteConfirm', inv: inv, lastName: v.lastName, firstName: v.firstName, phone: v.phone }).then(function (x) {
        if (x.success) { w.innerHTML = ''; var c = el('div', 'tri-card'); c.setAttribute('data-tri', 'done'); c.appendChild(el('div', 'tri-when', r.startLabel || '')); c.appendChild(el('div', 'tri-sub', x.pending ? '受け付けました。担当からご連絡します' : 'ご予約を承りました')); w.appendChild(c); return; }
        go.disabled = false; go.textContent = 'この日時で予約する';
        err.textContent = x.code === 'MEMBER' ? '会員の方は通常のご予約からお申し込みください' : (x.code === 'BUSY' ? '混み合っています。もう一度お試しください' : (x.code === 'BAD_PHONE' ? '電話番号をご確認ください' : (x.code === 'BAD_NAME' ? 'お名前をご確認ください' : 'この招待は使えません')));
      });
    };
    var fee = el('div', 'tri-note', '体験の料金は、担当トレーナーにご確認ください。'); fee.setAttribute('data-tri', 'fee'); w.appendChild(fee);
    w.appendChild(privacyNote());
    w.appendChild(go);
    w.appendChild(btn('tri-link', 'LINE を使わずに申し込む', function () {
      call({ action: 'line_trialInviteWeb', inv: inv }).then(function (x) { if (x.success && x.url) location.href = x.url; else err.textContent = 'この招待は使えません'; });
    }));
  }
  // 確定のボタンの直前に置く1行（決定0258 Q3：同意のチェックは付けない）。LINE の中では外のブラウザで開く
  function privacyNote() {
    var p = el('div', 'tri-note'); p.setAttribute('data-tri', 'privacy');
    p.appendChild(document.createTextNode('ご入力いただいた情報は、'));
    var a = el('a', '', 'プライバシーポリシー'); a.href = PRIVACY_URL; a.target = '_blank'; a.rel = 'noopener';
    a.onclick = function (ev) {
      try { if (window.liff && liff.isInClient && liff.isInClient() && liff.openWindow) { ev.preventDefault(); liff.openWindow({ url: PRIVACY_URL, external: true }); } } catch (e) {}
    };
    p.appendChild(a);
    p.appendChild(document.createTextNode('に従って取り扱います。'));
    return p;
  }
  //   ★入口から通す検査（liff-trial.test.js）が、送る値の鍵と入力の検証の鍵が同じことを確かめる（憲法 §8-3 の 10-14 の事故と同じ形を防ぐ）
  function collect() {
    var g = function (id) { var e = document.getElementById(id); return e ? String(e.value || '').replace(/^[\s　]+|[\s　]+$/g, '') : ''; };
    return { lastName: g('triLast'), firstName: g('triFirst'), phone: g('triPhone') };
  }
  function check(v) {
    if (!v.lastName) return '姓をご入力ください';
    if (!v.firstName) return '名をご入力ください';
    var d = String(v.phone).replace(/[^0-9０-９]/g, '');
    if (d.length < 10 || d.length > 11) return '電話番号をご確認ください';
    return '';
  }

  // ================================================================ トレーナー：一覧の行（招待中 n・体験の結果 n）
  function entry(box) {
    if (!box) return;
    var anchor = el('div'); anchor.setAttribute('data-tri-entry', '1'); box.insertBefore(anchor, box.firstChild ? box.firstChild.nextSibling : null);
    call({ action: 'line_trialHome' }).then(function (r) {
      if (!r.success) { if (anchor.parentNode) anchor.parentNode.removeChild(anchor); return; }
      H.home = r; H.homeAt = Date.now();
      ensureCss();
      if (r.invite) anchor.appendChild(rowBtn('招待中', r.inviting, openInviteList, 'invite'));
      if (r.result) anchor.appendChild(rowBtn('体験の結果', r.results, openResults, 'result'));
      var tab = q('tab');
      if (tab === 'trial' && r.result && !H.tabDone) { H.tabDone = true; openResults(); }
      else if (tab === 'invite' && r.invite && !H.tabDone) { H.tabDone = true; openInviteList(); }
    });
  }
  function rowBtn(label, n, fn, key) {
    var b = el('button', 'srow'); b.type = 'button'; b.setAttribute('data-tri-row', key);
    b.style.minHeight = '48px';
    b.appendChild(el('span', 'lb', label));
    var c = el('span', 'schip' + (n ? ' warn' : ''), String(n || 0)); b.appendChild(c);
    b.appendChild(el('span', 'go', '›'));
    b.onclick = fn;
    return b;
  }

  // ================================================================ トレーナー：枠を作るの画面に［招待URLを作る］（種別が体験のときだけ）
  function holdAddon(card, bar) {
    if (!card || !bar) return;
    var h = H.home;
    if (!h || !h.invite) return;
    var b = btn('btn', '招待URLを作る'); b.setAttribute('data-tri', 'invite-make');
    bar.insertBefore(b, bar.firstChild);
    function kind() { var k = document.getElementById('ahKind'); return k ? k.value : ''; }
    function sync() { b.style.display = kind() === '体験' ? '' : 'none'; }
    card.addEventListener('click', function () { setTimeout(sync, 0); });
    sync();
    b.onclick = function () {
      var iso = (typeof _adminBuildISO === 'function') ? _adminBuildISO((document.getElementById('ahDate') || {}).value, (document.getElementById('ahTime') || {}).value) : '';
      if (!iso) { window.alert('日付・時刻をご入力ください。'); return; }
      b.disabled = true; b.textContent = '作成中…';
      call({ action: 'line_trialInviteCreate', trainerId: ((document.getElementById('ahTrainer') || {}).value || state.trainerId), startISO: iso, opId: (typeof _opNew === 'function' ? _opNew() : undefined) }).then(function (r) {
        b.disabled = false; b.textContent = '招待URLを作る';
        if (!r.success) { window.alert(r.code === 'TOO_LATE' ? '開始まで3時間を切っています。［この内容で予約枠を作る］をお使いください。' : ('作成できませんでした（' + (r.code || '不明') + '）。' + (r.message ? '\n' + r.message : ''))); return; }
        showUrl(r);
      });
    };
  }
  function showUrl(r) {
    var w = root('招待URL', function () { closeRoot(); });
    var c = el('div', 'tri-card'); c.setAttribute('data-tri', 'url');
    c.appendChild(el('div', 'tri-when', r.startLabel || ''));
    c.appendChild(el('div', 'tri-sub', r.expiresLabel + ' まで'));
    if (r.short) c.appendChild(el('div', 'tri-sub tri-warn', '期限まで10分未満'));
    var u = el('div', 'tri-url', r.url); c.appendChild(u);
    w.appendChild(c);
    var canShare = false; try { canShare = !!(window.liff && liff.isApiAvailable && liff.isApiAvailable('shareTargetPicker')); } catch (e) {}
    if (canShare) w.appendChild(btn('tri-main', 'LINEで送る', function () {
      try { liff.shareTargetPicker([{ type: 'text', text: '体験のご予約はこちらから（' + r.expiresLabel + ' まで）\n' + r.url }]); } catch (e) {}
    }));
    var cb = btn(canShare ? 'tri-ghost' : 'tri-main', 'コピー'); cb.setAttribute('data-tri', 'copy');
    var timer = 0;
    cb.onclick = function () {
      copyText(r.url).then(function (ok) {
        clearTimeout(timer);
        if (ok) {
          var f = c.querySelector('[data-tri="copy-fail"]'); if (f) f.parentNode.removeChild(f);
          u.className = 'tri-url';
          cb.textContent = '✓ コピーしました'; cb.classList.add('tri-copied');
          toast('URLをコピーしました');
          timer = setTimeout(function () { cb.textContent = 'コピー'; cb.classList.remove('tri-copied'); }, COPY_MS);
          return;
        }
        // コピーできない（clipboard が無い・断られた）：URL を全部選んだ状態にして長押しを案内する
        selectAll(u); u.className = 'tri-url sel';
        if (!c.querySelector('[data-tri="copy-fail"]')) { var m = el('div', 'tri-sub tri-warn', '長押しでコピーしてください'); m.setAttribute('data-tri', 'copy-fail'); c.appendChild(m); }
      });
    };
    w.appendChild(cb);
  }
  var COPY_MS = 2000;
  // コピーの結果を true/false で返す。clipboard（LINE の中・外のブラウザ）→ 無い・断られたら execCommand('copy')
  function copyText(text) {
    function legacy() {
      var ok = false, t = null;
      try {
        t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', '');
        t.style.position = 'fixed'; t.style.top = '0'; t.style.left = '-9999px'; t.style.fontSize = '16px';
        document.body.appendChild(t); t.select(); try { t.setSelectionRange(0, text.length); } catch (e) {}
        ok = !!(document.execCommand && document.execCommand('copy'));
      } catch (e) { ok = false; }
      if (t && t.parentNode) t.parentNode.removeChild(t);
      return ok;
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return Promise.resolve(navigator.clipboard.writeText(text)).then(function () { return true; }, function () { return legacy(); });
      }
    } catch (e) {}
    return Promise.resolve(legacy());
  }
  function selectAll(node) {
    try { var g = window.getSelection(), rg = document.createRange(); rg.selectNodeContents(node); g.removeAllRanges(); g.addRange(rg); } catch (e) {}
  }
  function toast(text) {
    var old = document.getElementById('triToast'); if (old && old.parentNode) old.parentNode.removeChild(old);
    var t = el('div', 'tri-toast', text); t.id = 'triToast'; t.setAttribute('role', 'status');
    document.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, COPY_MS);
  }

  // ================================================================ トレーナー：招待の一覧（取り消し）
  //   確定済みの取り消しの確かめの文（名前はトレーナーの画面だけ・日時は開始の時刻まで）
  function revokeAsk(x) {
    var when = String(x.startLabel || '').split('〜')[0];
    return (x.name ? x.name + '様 ' : '') + when + ' の体験を取り消します。お客様に取り消しの LINE が届きます。';
  }
  function subFill(sub, x) {
    sub.textContent = '';
    sub.appendChild(el('span', 'tri-chip', x.status === 'open' ? '招待中' : (x.status === 'used' ? '確定' : '直し中')));
    sub.appendChild(document.createTextNode(' ' + (x.status === 'open' ? x.expiresLabel + ' まで' : (x.name ? x.name + ' 様' : '')) + '　担当 ' + x.trainerName));
  }

  // ================================================================ トレーナー：招待の日時を変える（設計119）
  //   ★時間は日本時間で組む（端末の時間帯に頼らない）。読み上げは未登録客の枠と同じ「12月28日(日) 午後3:00［15:00］」（午前・午後の取り違えの防止）
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function jstOf(ms) { var d = new Date(Number(ms) + 9 * 3600000); return { date: d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()), time: pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) }; }
  function moveISO(date, time) { return /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time) ? date + 'T' + time + ':00+09:00' : ''; }
  function weekdayOf(date) { var a = date.split('-'); return ['日', '月', '火', '水', '木', '金', '土'][new Date(Date.UTC(Number(a[0]), Number(a[1]) - 1, Number(a[2]))).getUTCDay()]; }
  function moveSay(date, time) {
    if (!moveISO(date, time)) return '';
    var a = date.split('-'), t = time.split(':'), h = Number(t[0]);
    return Number(a[1]) + '月' + Number(a[2]) + '日(' + weekdayOf(date) + ') ' + (h < 12 ? '午前' : '午後') + ((h % 12) || 12) + ':' + t[1] + '　［' + time + '］';
  }
  function moveShort(date, time) { var a = date.split('-'); return Number(a[1]) + '/' + Number(a[2]) + '（' + weekdayOf(date) + '）' + time; }
  var MOVE_NG = { SLOT_TAKEN: 'この時間は予定が入っています', TOO_LATE: '3時間を切る時間には変えられません', PAST: '開始を過ぎています', PAST_TIME: '過去の時間には変えられません',
    SAME: '今と同じ日時です', EXPIRED: '招待の期限が切れています', BUSY: '混み合っています。もう一度お試しください', TOO_FAR: '先すぎる日時です' };
  function moveEntry(c, x, sub) {
    var mv = btn('tri-ghost', '日時を変える'); mv.setAttribute('data-tri', 'move');
    var panel = el('div'); panel.setAttribute('data-tri', 'move-panel'); panel.style.display = 'none';
    var pick = jstOf(x.startAt);
    function close() { panel.style.display = 'none'; panel.textContent = ''; }
    function step1(errText) {
      panel.textContent = ''; panel.style.display = '';
      var d = el('input', 'tri-in'); d.type = 'date'; d.value = pick.date; d.setAttribute('data-tri', 'move-date');
      var t = el('input', 'tri-in'); t.type = 'time'; t.step = '900'; t.value = pick.time; t.setAttribute('data-tri', 'move-time');
      var say = el('div', 'tri-sub'); say.setAttribute('data-tri', 'move-say');
      var err = el('div', 'tri-warn', errText || ''); err.setAttribute('data-tri', 'move-err');
      var next = btn('tri-main', '次へ'); next.setAttribute('data-tri', 'move-next');
      function sync() { var iso = moveISO(d.value, t.value); say.textContent = iso ? '→ ' + moveSay(d.value, t.value) : ''; next.disabled = !iso; }
      d.addEventListener('input', sync); d.addEventListener('change', sync); t.addEventListener('input', sync); t.addEventListener('change', sync);
      next.onclick = function () { if (!moveISO(d.value, t.value)) return; pick = { date: d.value, time: t.value }; step2(); };
      panel.appendChild(d); panel.appendChild(t); panel.appendChild(say); panel.appendChild(err); panel.appendChild(next);
      panel.appendChild(btn('tri-link', 'やめる', close));
      sync();
    }
    function step2() {
      panel.textContent = '';
      var ask = el('div', 'tri-when', String(x.startLabel || '').split('〜')[0] + ' → ' + moveShort(pick.date, pick.time)); ask.setAttribute('data-tri', 'move-ask');
      var go = btn('tri-main', x.status === 'used' ? '変えてお客様に知らせる' : '変える'); go.setAttribute('data-tri', 'move-go');
      go.onclick = function () {
        go.disabled = true;
        call({ action: 'line_trialInviteMove', ticketId: x.ticketId, startISO: moveISO(pick.date, pick.time) }).then(function (y) {
          if (!y.success) { step1(MOVE_NG[y.code] || '変えられませんでした'); return; }
          x.startLabel = y.startLabel || x.startLabel; if (y.expiresLabel) x.expiresLabel = y.expiresLabel;
          x.startAt = Date.parse(moveISO(pick.date, pick.time)) || x.startAt;
          var wh = c.querySelector('.tri-when'); if (wh) wh.textContent = x.startLabel;
          subFill(sub, x); close();
          var old = c.querySelector('[data-tri="move-notice"]'); if (old) old.parentNode.removeChild(old);
          if (y.notice === 'failed' || y.notice === 'unknown') {
            var n = el('div', 'tri-sub tri-warn', y.notice === 'failed' ? 'お客様に届いていません' : 'お客様に届いたか分かりません'); n.setAttribute('data-tri', 'move-notice');
            c.insertBefore(n, panel);
          }
          toast('変えました');
        });
      };
      panel.appendChild(ask); panel.appendChild(go);
      panel.appendChild(btn('tri-link', 'やめる', close));
    }
    mv.onclick = function () { if (panel.style.display === 'none') step1(); else close(); };
    c.appendChild(mv); c.appendChild(panel);
  }

  function openInviteList() {
    var w = root('招待中', function () { closeRoot(); });
    var list = el('div', '', '…'); w.appendChild(list);
    call({ action: 'line_trialInviteList' }).then(function (r) {
      list.textContent = '';
      if (!r.success) { list.appendChild(el('div', 'tri-card tri-warn', '読めませんでした')); return; }
      if (!(r.invites || []).length) { list.appendChild(el('div', 'tri-card', '招待はありません')); return; }
      r.invites.forEach(function (x) {
        var c = el('div', 'tri-card'); c.setAttribute('data-tri-ticket', x.ticketId);
        c.appendChild(el('div', 'tri-when', x.startLabel));
        var sub = el('div', 'tri-sub');
        subFill(sub, x);
        c.appendChild(sub);
        if (r.move && (x.status === 'open' || x.status === 'used')) moveEntry(c, x, sub);
        if (x.status !== 'repair_required') {
          var del = btn('tri-ghost', '取り消す', function () {
            //   ★確定済みだけ、押す前に確かめる（お客様に取り消しの LINE が届くため・2026-12-16 オーナー決定）。確定前の招待は今どおり確かめない
            if (x.status === 'used' && !window.confirm(revokeAsk(x))) return;
            del.disabled = true;
            call({ action: 'line_trialInviteRevoke', ticketId: x.ticketId }).then(function (y) {
              if (y.success) { c.parentNode.removeChild(c); return; }
              del.disabled = false; window.alert('取り消せませんでした（' + (y.code || '不明') + '）。');
            });
          });
          c.appendChild(del);
        }
        list.appendChild(c);
      });
    });
  }

  // ================================================================ トレーナー：体験の結果（1件＝1枚・最大3タップ・保存後5秒の元に戻す）
  var R = { reasons: [] }, NOTE_MAX = 100, REASON_OTHER = 'other';   // GAS の LB_TRIAL.NOTE_MAX・REASON_OTHER と同じ（liff-trial.test.js が一致を見る）
  function openResults() {
    var w = root('体験の結果', function () { closeRoot(); });
    var list = el('div', '', '…'); w.appendChild(list);
    call({ action: 'line_trialResultList' }).then(function (r) {
      list.textContent = '';
      if (!r.success) { list.appendChild(el('div', 'tri-card tri-warn', '読めませんでした')); return; }
      R.reasons = r.reasons || [];
      if (!(r.items || []).length) list.appendChild(el('div', 'tri-card', '入れる結果はありません'));
      R.tags = r.owner ? (r.tags || []) : [];
      (r.items || []).forEach(function (it) { list.appendChild(resultCard(it, !!r.owner && R.tags.length)); });
      if (r.owner && R.tags.length && (r.excluded || []).length) list.appendChild(excludedBox(r.excluded));
    });
  }
  //   設計120（12-26）：種別のタグ。押せるのはオーナーだけ（GAS も断る）
  function tagLabel(k) { var t = (R.tags || []).filter(function (x) { return x.key === k; })[0]; return t ? t.label : 'タグ未選択'; }
  function saveTag(trialId, tag, rev, done, fail) {
    call({ action: 'line_trialTagSave', trialId: trialId, tag: tag, rev: rev }).then(function (r) {
      if (!r.success) { if (fail) fail(r); window.alert(r.code === 'OUTCOME_CHANGED' ? '他の人が先に入れました。開き直してください。' : ('保存できませんでした（' + (r.code || '不明') + '）。')); return; }
      done(r);
    });
  }
  //   下から出る選択（出し入れ式）：報酬ありの3つ／報酬なし・数えないの4つ。外を押すか選ぶと閉じる
  function openPick(cur, onPick) {
    var old = document.getElementById('triPick'); if (old && old.parentNode) old.parentNode.removeChild(old);
    var p = el('div', 'tri-pick'); p.id = 'triPick'; p.setAttribute('data-tri', 'tag-pick');
    [[true, '報酬あり'], [false, '報酬なし・数えない']].forEach(function (g) {
      p.appendChild(el('div', 'gh', g[1]));
      var row = el('div', 'row');
      (R.tags || []).filter(function (t) { return !!t.reward === g[0]; }).forEach(function (t) {
        var b = btn(t.key === cur ? 'on' : '', t.label, function () { if (p.parentNode) p.parentNode.removeChild(p); if (t.key !== cur) onPick(t.key); });
        b.setAttribute('data-tag', t.key); row.appendChild(b);
      });
      p.appendChild(row);
    });
    document.body.appendChild(p);
  }
  function tagChip(it, st, onSaved) {
    var b = btn(it.tag ? '' : 'none', tagLabel(it.tag)); b.className = 'tri-tag' + (it.tag ? '' : ' none'); b.setAttribute('data-tri', 'tag');
    //   選ぶ1つで入力がそろう操作＝その場で保存（B20 の「全部入れてから送る」に当たる）。送る間はそのチップだけ「保存中」（関門② 12-27）
    b.onclick = function () {
      if (st.busy) return;
      openPick(it.tag, function (k) {
        var prev = it.tag;
        st.busy = true; b.disabled = true; b.textContent = '保存中'; b.setAttribute('data-saving', '1');
        var back = function () { st.busy = false; b.disabled = false; b.removeAttribute('data-saving'); b.textContent = tagLabel(it.tag); };
        saveTag(it.trialId, k, st.rev, function (r) { st.rev = r.rev; it.tag = k; back(); b.className = 'tri-tag'; onSaved(r, prev); }, back);
      });
    };
    return b;
  }
  function excludedBox(rows) {
    var d = el('details', 'tri-card'); d.setAttribute('data-tri', 'excluded');
    d.appendChild(el('summary', '', '対象外 ' + rows.length + '件'));
    rows.forEach(function (it) {
      var row = el('div', 'tri-sub', (it.name ? it.name + ' 様　' : '') + it.startLabel + '　');
      row.setAttribute('data-tri-excl', it.trialId);
      var st = { rev: it.rev };
      row.appendChild(tagChip(it, st, function (r) { if (!r.hidden && row.parentNode) row.parentNode.removeChild(row); }));
      d.appendChild(row);
    });
    return d;
  }
  //   ★設計120（12-27 オーナー決定・手引き B20）：カードの上の操作は手元で選ぶだけ（サーバーを動かさない）。最後の［保存］1回で結果とタグをまとめて送る。
  //     送っている間はそのカードだけ「保存中」で止め、ほかのカード・画面は止めない。保存の後は5秒の［元に戻す］
  function resultCard(it, owner) {
    var c = el('div', 'tri-card'); c.setAttribute('data-tri-item', it.trialId);
    c.appendChild(el('div', 'tri-when', it.name ? it.name + ' 様' : '—'));
    c.appendChild(el('div', 'tri-sub', it.startLabel));
    //   st：手元で選んだ値（送るのは［保存］のときだけ）
    var st = { attended: it.attended === 'yes' ? 'yes' : '', outcome: '', picked: {}, days: 7, tag: it.tag || '', tag0: it.tag || '', rev: it.rev, busy: false };
    var chip = null;
    if (owner) {
      chip = btn(it.tag ? 'tri-tag' : 'tri-tag none', tagLabel(it.tag)); chip.className = 'tri-tag' + (it.tag ? '' : ' none'); chip.setAttribute('data-tri', 'tag');
      chip.onclick = function () { if (st.busy) return; openPick(st.tag, function (k) { st.tag = k; chip.textContent = tagLabel(k); chip.className = 'tri-tag'; sync(); }); };
      c.appendChild(chip);
    }
    var body = el('div'); body.setAttribute('data-tri', 'result-body'); c.appendChild(body);
    var seg1 = el('div', 'tri-seg'), seg2 = el('div', 'tri-seg'), chips = el('div', 'tri-chips'), rtail = el('div', 'tri-reason-tail'), rech = el('div', 'tri-chips');
    seg1.setAttribute('data-tri', 'attend'); seg2.setAttribute('data-tri', 'outcome'); chips.setAttribute('data-tri', 'reasons'); rech.setAttribute('data-tri', 'recheck');
    var yes = btn('', '来た'), no = btn('', '来なかった');
    seg1.appendChild(yes); seg1.appendChild(no);
    var j = btn('', '入会'), k = btn('', '検討中'), d = btn('', '見送り');
    seg2.appendChild(j); seg2.appendChild(k); seg2.appendChild(d);
    body.appendChild(seg1); body.appendChild(seg2); body.appendChild(chips); body.appendChild(rtail); body.appendChild(rech);
    var note = el('input', 'tri-in'); note.type = 'text'; note.maxLength = NOTE_MAX; note.placeholder = 'ひとこと（任意）'; note.setAttribute('data-tri', 'note');
    rtail.appendChild(note);
    R.reasons.forEach(function (rs) {
      var b = btn('', rs.label, function () { if (st.busy) return; st.picked[rs.key] = !st.picked[rs.key]; b.className = st.picked[rs.key] ? 'on' : ''; b.setAttribute('aria-pressed', st.picked[rs.key] ? 'true' : 'false'); sync(); });
      b.setAttribute('data-reason', rs.key); b.setAttribute('aria-pressed', 'false'); chips.appendChild(b);
    });
    (it.choices || []).forEach(function (ch) {
      var b = btn(ch.days === 7 ? 'on' : '', ch.days === 3 ? '3日後' : (ch.days === 7 ? '1週間後' : '2週間後'));
      b.setAttribute('data-days', ch.days);
      b.onclick = function () { if (st.busy) return; st.days = ch.days; Array.prototype.forEach.call(rech.children, function (x) { x.className = x === b ? 'on' : ''; }); sync(); };
      rech.appendChild(b);
    });
    if (!(it.choices || []).some(function (ch) { return ch.days === 7; }) && (it.choices || []).length) st.days = it.choices[0].days;
    var save = btn('tri-main', '保存'); save.setAttribute('data-tri', 'save');
    var status = el('div', 'tri-sub'); status.setAttribute('data-tri', 'status');
    c.appendChild(save); c.appendChild(status);
    function keys() { return R.reasons.filter(function (rs) { return st.picked[rs.key]; }).map(function (rs) { return rs.key; }); }
    function notTrial() { return st.tag === 'not_trial'; }
    function ready() {
      if (notTrial()) return st.tag !== st.tag0;                                   // 体験ではない＝タグだけを保存
      if (st.attended === 'no') return true;
      if (st.attended === 'yes') {
        if (st.outcome === 'joined' || st.outcome === 'considering') return true;
        if (st.outcome === 'declined') return keys().length > 0;
        return st.tag !== st.tag0 && it.attended === 'yes';                        // 結果が前のままでタグだけ変えた
      }
      return st.tag !== st.tag0;                                                   // タグだけ
    }
    function sync() {
      body.style.display = notTrial() ? 'none' : '';
      yes.className = st.attended === 'yes' ? 'on' : ''; no.className = st.attended === 'no' ? 'on' : '';
      seg2.style.display = st.attended === 'yes' ? '' : 'none';
      [[j, 'joined'], [k, 'considering'], [d, 'declined']].forEach(function (p) { p[0].className = st.outcome === p[1] ? 'on' : ''; });
      var dec = st.attended === 'yes' && st.outcome === 'declined';
      chips.style.display = dec ? '' : 'none'; rtail.style.display = dec ? '' : 'none';
      note.style.display = dec && st.picked[REASON_OTHER] ? '' : 'none';
      rech.style.display = st.attended === 'yes' && st.outcome === 'considering' && (it.choices || []).length ? '' : 'none';
      save.disabled = st.busy || !ready();
    }
    yes.onclick = function () { if (st.busy) return; st.attended = 'yes'; sync(); };
    no.onclick = function () { if (st.busy) return; st.attended = 'no'; st.outcome = ''; sync(); };
    j.onclick = function () { if (st.busy) return; st.outcome = 'joined'; sync(); };
    k.onclick = function () { if (st.busy) return; st.outcome = 'considering'; sync(); };
    d.onclick = function () { if (st.busy) return; st.outcome = 'declined'; sync(); };
    save.onclick = function () {
      if (st.busy || !ready()) return;
      var p = { action: 'line_trialResultSave', trialId: it.trialId, rev: st.rev };
      var resultToo = !notTrial() && st.attended && (st.attended === 'no' || st.outcome);
      if (resultToo) {
        p.attended = st.attended; p.outcome = st.attended === 'yes' ? st.outcome : '';
        var ks = st.outcome === 'declined' ? keys() : [];
        //   reason（1つ目）も送る：GAS の反映が LIFF より遅れる間、古い GAS は reason だけを読む
        p.reasons = ks.join(','); p.reason = ks[0] || ''; p.reasonNote = st.outcome === 'declined' && st.picked[REASON_OTHER] ? note.value : '';
        p.recheckDays = st.outcome === 'considering' ? st.days : '';
      }
      var tagSend = owner && st.tag && st.tag !== st.tag0;
      if (tagSend) p.tag = st.tag;
      st.prevTag = st.tag0;
      st.busy = true; sync(); status.textContent = '保存中'; c.setAttribute('data-saving', '1');
      var finish = function (r) {
        st.busy = false; status.textContent = ''; c.removeAttribute('data-saving');
        if (!r.success) {
          window.alert(r.code === 'OUTCOME_CHANGED' ? '他の人が先に入れました。開き直してください。' : (r.code === 'NOTE_TOO_LONG' ? 'ひとことは' + NOTE_MAX + '字までにしてください。' : ('保存できませんでした（' + (r.code || '不明') + '）。')));
          sync(); return;
        }
        if (r.tagFailed) { st.tag = st.tag0; if (chip) { chip.textContent = tagLabel(st.tag); chip.className = 'tri-tag' + (st.tag ? '' : ' none'); } }   // タグは前の値に戻して選び直せるように
        st.rev = r.rev; st.tag0 = st.tag;
        c.setAttribute('data-saved', notTrial() ? 'not_trial' : (p.outcome || p.attended || 'tag'));
        status.textContent = r.tagFailed ? '結果は保存しました。タグは保存できませんでした（もう一度選んでください）' : '保存しました';
        if (r.tagFailed) c.setAttribute('data-tag-failed', '1'); else c.removeAttribute('data-tag-failed');
        if (notTrial() || r.hidden) c.style.display = 'none';
        sync();
        if (r.undoable) undoBar(c, st);
      };
      //   いつも trialResultSave の1回（結果とタグを1つのロック・1回の rev で）。古い GAS に当たったとき：
      //     タグだけで断られた（BAD_REQUEST）・結果は書けたがタグを読んでいない（tagSaved なし）→ trialTagSave で2回目を送る
      var tagFallback = function (rev) { return call({ action: 'line_trialTagSave', trialId: it.trialId, tag: st.tag, rev: rev }).then(function (r2) { finish(r2.success ? { success: true, rev: r2.rev, hidden: r2.hidden, undoable: false } : r2); }); };
      call(p).then(function (r) {
        if (!r.success && !resultToo && tagSend && r.code === 'BAD_REQUEST') return tagFallback(st.rev);
        if (r.success && tagSend && !r.tagSaved) {
          //   ★関門② 高3：結果は1回目で保存済み。2回目（タグ）が落ちても「保存できませんでした」にしない＝結果は保存済み・タグだけ選び直す・結果の［元に戻す］は1回目の rev で効く
          return call({ action: 'line_trialTagSave', trialId: it.trialId, tag: st.tag, rev: r.rev }).then(function (r2) {
            finish(r2.success ? { success: true, rev: r2.rev, hidden: r2.hidden, undoable: false } : { success: true, rev: r.rev, undoable: r.undoable, hidden: false, tagFailed: true });
          });
        }
        finish(r);
      });
    };
    sync();
    return c;
  }
  var _undoTimer = null;
  function undoBar(card, st) {
    var old = document.getElementById('triUndo'); if (old && old.parentNode) old.parentNode.removeChild(old);
    var u = el('div', 'tri-undo'); u.id = 'triUndo';
    u.appendChild(el('span', '', '保存しました'));
    u.appendChild(btn('', '元に戻す', function () {
      call({ action: 'line_trialResultUndo', trialId: card.getAttribute('data-tri-item'), rev: st.rev }).then(function (r) {
        if (r.success) {
          st.rev = r.rev; card.style.display = ''; card.removeAttribute('data-saved'); var s = card.querySelector('[data-tri="status"]'); if (s) s.textContent = '';
          if (st.prevTag !== undefined) { st.tag = st.tag0 = st.prevTag; var ch = card.querySelector('[data-tri="tag"]'); if (ch) { ch.textContent = tagLabel(st.tag); ch.className = 'tri-tag' + (st.tag ? '' : ' none'); } }
        }
        if (u.parentNode) u.parentNode.removeChild(u);
      });
    }));
    document.body.appendChild(u);
    clearTimeout(_undoTimer); _undoTimer = setTimeout(function () { if (u.parentNode) u.parentNode.removeChild(u); }, 5000);
  }

  window.TrialUI = { build: TRIAL_UI_BUILD, invParam: invParam, openInvite: openInvite, entry: entry, holdAddon: holdAddon,
    openInviteList: openInviteList, openResults: openResults, _collect: collect, _check: check };
})();
