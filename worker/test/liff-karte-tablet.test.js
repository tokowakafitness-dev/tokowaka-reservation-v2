// カルテのタブレット対応（設計74）：本番の liff/karte.js を jsdom で動かし、入口（KarteUI.open）から通して確かめる
//   実行: node worker/test/liff-karte-tablet.test.js
//   写しを採り直す（★実装より前の main でだけ・別のコミットで）: node worker/test/liff-karte-tablet.test.js --write
//   ★jsdom は並び（レイアウト）を計算しない＝ここで見るのは「CSS の行」「DOM の形」「回転で同じ要素が残るか」。見た目は本物のブラウザで（設計74 §8）
//   ★名前・ID・体の記録はすべて架空

// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');
const FX_CSS = join(HERE, 'fixtures/karte-css-phone.txt');
const FX_DOM = join(HERE, 'fixtures/karte-dom-phone.json');
//   ★写しの SHA-256（実装より前の main で採った）。写しを同じ変更で書き換えて追認できないよう、ここに定数で持つ（関門①）
const FX_CSS_SHA = '90a8607b48ab585be1b16795b2bf3027c11cb312cb6dcd091c736157cf01b3e7';
const FX_DOM_SHA = '18f568cf375b27d07e66acdae0f6e25c3844c2ed33c3ed2a7f68c2bb0883d603';
const WRITE = process.argv.includes('--write');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + String(detail).slice(0, 600) : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 16; i++) await tick(); }
const sha = (s) => createHash('sha256').update(s).digest('hex');
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const NAME = '甲野一郎', NAME2 = '乙川二郎';
const FIX = Date.parse('2026-11-30T10:00:00+09:00');

// ---------------------------------------------------------------- CSS の行（ソースの配列から取り出す）
function cssRules(src) {
  const a = src.indexOf('var CSS = ['), b = src.indexOf("].join('\\n');", a);
  return new Function('return [' + src.slice(a + 'var CSS = ['.length, b) + '];')();
}
//   §4-1：足してよい行＝768px 以上の @media の中／768px 未満では作られない新しいクラスだけを指す行
const NEW_CLASS = /\.k-(side|col|2col|wide)\b/;
const isNewRule = (r) => /^@media \(min-width:768px\)/.test(r) || (NEW_CLASS.test(r) && !/^@media/.test(r) && r.split('{')[0].split(',').every((sel) => NEW_CLASS.test(sel)));
//   ★設計74 より後に、別の設計で足した新しいクラスだけを指す行（トレーニングログの更新 D6：長押しの行 .k-lprow）
//   設計79（段3）の新しいクラス（.k-sw 包み・.k-swbtn/.k-swmark ⇄・.k-exrest 見出しの右・.k-undo 画面の下・.k-sheet 切り替えの検索・.k-sugin）も後から足した新しい行
const isLaterRule = (r) => !/^@media/.test(r) && r.split('{')[0].split(',').every((sel) => /\.k-(lprow|sw|swdel|swfg|swbtn|swmark|exrest|undo|undotext|undogo|undoon|pgsum|sheet|sheetbox|sheetx|sugin|sheeton|addhead|addtitle|addtog|adddone|addx|addlimit|addpk|addsearch|addback|addtabs|addtab|addlist|addgrid|addbig|sugline|sugmore|expage|pgmode|excard|exwarn|excardtop|go|setcnt|pghead|pgback|pgtitle|pgname|pgno|pginfo|pgprev|pgbest|pgnav|pgprevbtn|pgnextbtn|pgend|extone|mtabs|mtab|mtabdot|impin|impside|impread|bh|bhchips|bhchip|bhrow|bhlab|bhnm|bhhv|bhval|bhcw|bhdates|bhnote|bhchev|bhshut|eh[a-z]*|kpdock|kprest|kp|kpkey|kpf|kpp|kpclose|kpform|sumbar|prevc|prevh|pgmini|pgminit|setpen|resttime|restmid|restprog|restbtn|undotop|kpcur|kpv|quiet|hv[a-z0-9]*|press|nq|nndot|nmtap|nmedit|nmin|nmcand|fuda[a-z]*|fghost|fedit|fuin|fz[a-z]*|fbins?|fcust|sumsend|sumdone|sumask|sumaskq)\b/.test(sel));   // 設計111 改訂4：保存の前の一言（.k-sumask）   // 設計111：［お客様に送る］（.k-sumsend）   // 設計104：札と置き場（.k-fuda・.k-fz*・.k-fbin*）   // 設計103：未確認の印（.k-nq）   // 設計97：1枚の形（.k-hv*）・押した瞬間の色（.k-press）   // 設計95：メモのカードを控えめに（.k-quiet）・一覧の合計の帯（.k-sumbar の新しい行）   // 2026-12-08e：［次へ］の打つ先の印（.k-kpcur・.k-kpv）   // 設計93：自前のキーパッド・合計の帯・前回の列・休憩の帯の中身   // 設計90：種目ごとの推移（.k-eh*）   // 設計83：メモのタブ・取り込みの欄の右・読み取るの文字のリンク   // 設計80：種目を足すのシート・設計81：一覧のカードと種目のページ

// ---------------------------------------------------------------- 架空の応答
const set = (sid, ex, no, w, r, ord) => ({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null, ord });
const SESS = () => ({ session_id: 'S1', session_date: '2026-11-27', created_at: 100, author_trainer_id: 'T1', rev: 1,
  exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'スクワット', doneOnly: false }],
  sets: [set('S1', 'ベンチプレス', 1, 50, 10, 1), set('S1', 'ベンチプレス', 2, 50, 8, 1), set('S1', 'スクワット', 1, 60, 8, 2)] });
const SUMMARY = (name, agreed) => ({ success: true, karteSchema: 33, customer: { name, trainerId: 'T1', age: 40 },
  profile: { hearing: { purposes: [], motivation: 7 } }, consent: { state: agreed ? 'agreed' : 'none' },
  safetyBrief: agreed ? { pain: [{ region: 'lower_back', level: 3, symptom: '張り' }], restrictions: name === NAME2 ? '片脚の着地に注意' : '前屈は浅く', diagnosis: '', medication: '' } : null,
  lastNote: { session_date: '2026-11-27', tag: 'training', body: 'フォームの確認を続ける', next_plan: '下半身' },
  nextReservation: null });
const BODY = { success: true, ready: true, rows: [{ d: '2026-11-01', w: 70.2, pbf: 20.1, smm: 30.1, waist: 80, lean: 55 }, { d: '2026-11-27', w: 69.5, pbf: 19.6, smm: 30.3, waist: 79, lean: 55.2 }] };

function boot(opt) {
  const o = opt || {};
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  const RealDate = w.Date;
  class FDate extends RealDate { constructor(...a) { super(...(a.length ? a : [FIX])); } static now() { return FIX; } }
  w.Date = FDate;
  try { if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: globalThis.crypto, configurable: true }); } catch (e) {}
  if (!w.TextEncoder) w.TextEncoder = TextEncoder;
  //   matchMedia の身代わり（o.mm：'none'＝無い／'throw'＝例外／'old'＝addListener だけ／既定＝addEventListener）
  const mq = { wide: !!o.wide, listeners: [], adds: 0, removes: 0 };
  if (o.mm !== 'none') {
    w.matchMedia = (q) => {
      if (o.mm === 'throw') throw new Error('x');
      const m = { media: q, get matches() { return /min-width:768px/.test(q) ? mq.wide : false; } };
      if (o.mm === 'old') { m.addListener = (f) => { mq.adds++; mq.listeners.push(f); }; m.removeListener = (f) => { mq.removes++; mq.listeners = mq.listeners.filter((x) => x !== f); }; }
      else { m.addEventListener = (t, f) => { mq.adds++; mq.listeners.push(f); }; m.removeEventListener = (t, f) => { mq.removes++; mq.listeners = mq.listeners.filter((x) => x !== f); }; }
      return m;
    };
  } else { try { delete w.matchMedia; } catch (e) {} w.matchMedia = undefined; }
  mq.fire = (wide) => { mq.wide = wide; mq.listeners.slice().forEach((f) => f({ matches: wide, media: '(min-width:768px)' })); };
  const sent = [];
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true;
  w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  const hold = {};
  w.fetch = async (url, op) => {
    const body = JSON.parse(op.body);
    sent.push(body);
    let r;
    if (o.handle) r = o.handle(body);
    if (r === undefined) {
      if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
      else if (body.action === 'k_summary') r = SUMMARY(body.customerId === 'C2' ? NAME2 : NAME, o.agreed !== false);
      else if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: false, trainingEdit: false, sessions: body.customerId === 'C2' ? [] : [SESS()], best: [], boundary: '2026-09-01', more: false, older: false };
      else if (body.action === 'k_trainingAll') r = { success: false, code: 'BAD_REQUEST' };
      else if (body.action === 'k_body') r = BODY;
      else r = { success: true };
    }
    if (o.holdSummary && body.action === 'k_summary' && body.customerId === 'C1') { await new Promise((res) => { hold.release = res; }); }
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  if (o.draft) w.localStorage.setItem('karte_tr_draft_v1:T1:C1', JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: '2026-11-30', items: [{ exercise: 'ベンチプレス', sets: [{ w: '50', r: '10' }] }], openEi: 0, reqId: 'req-fixed', pending: null, at: FIX }));
  if (o.draft2) w.localStorage.setItem('karte_tr_draft_v1:T1:C2', JSON.stringify({ v: 1, tid: 'T1', cid: 'C2', sessionDate: '2026-11-30', items: [{ exercise: 'スクワット', sets: [{ w: '40', r: '10' }] }], openEi: 0, reqId: 'req-fixed2', pending: null, at: FIX }));
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  return { w, sent, mq, hold };
}
const R = (w) => w.document.getElementById('karteRoot');
async function openAt(w, tab, cid) { w.KarteUI.open(cid || 'C1', cid === 'C2' ? NAME2 : NAME, tab); await settle(); }

//   ★写しを採った後に、別の設計で意図して足したものだけを外してから比べる（写しは採り直さない＝SHA は今のまま）
//     トレーニングログの更新 段1（2026-12-03）：D1 記録の画面のいちばん下の「この回の入力を捨てる」・D10 記録の画面の題名・D6 長押しの行の印（.k-lprow）
function intendedOut(root) {
  const c = root.cloneNode(true);
  c.querySelectorAll('.k-trdiscard').forEach((x) => x.remove());
  c.querySelectorAll('.k-lprow').forEach((x) => { x.classList.remove('k-lprow'); if (!x.getAttribute('class')) x.removeAttribute('class'); });   // D6
  //   設計79（段3）：左へ滑らせて消す包み（.k-sw）を外して中身へ戻す・セットの行の背景・見出しの ⇄ と分けた部位・⌄ のボタンを1つに戻す
  c.querySelectorAll('.k-sw').forEach((x) => {
    const fg = [...x.children].find((y) => y.classList.contains('k-swfg'));
    fg.classList.remove('k-swfg'); if (!fg.getAttribute('class')) fg.removeAttribute('class');
    if (x.hasAttribute('data-ei')) fg.setAttribute('data-ei', x.getAttribute('data-ei'));
    x.replaceWith(fg);
  });
  c.querySelectorAll('.k-setrow').forEach((x) => { if (/^background: /.test(x.getAttribute('style') || '')) x.removeAttribute('style'); });
  c.querySelectorAll('button.k-exrest').forEach((x) => {
    const h = x.parentElement.querySelector('button.k-exhead');
    h.removeAttribute('style'); [...x.childNodes].forEach((n) => h.appendChild(n)); x.remove();
  });
  c.querySelectorAll('.k-swbtn').forEach((x) => x.remove());
  //   D10：記録の画面の題名を選んだ日に（写しを採ったときは「今日の記録を入れる」の固定）
  c.querySelectorAll('.k-entrytitle').forEach((x) => { if (/^(今日の記録|\d{1,2}\/\d{1,2} の記録)$/.test(x.textContent)) x.textContent = '今日の記録を入れる'; });
  return c;
}
//   設計78（2026-12-03 ✓ をやめた）：写しを採った後のわざとの変更。比べる前に今までの写しと今の両方から同じ所を落として揃える
//     ・✓ のボタン・全部✓・✓ 実施した・セットの見出しの「実施」・畳んだ行の「（✓n）」「実施（✓）」・種目の枠の色（保存されない色の決まりが変わった）
const STEP2_CSS = (r) => r.replace(/(k-setrow\{(?:display:grid;)?grid-template-columns:2[02]px minmax\(0,1fr\) minmax\(0,1fr\) 44px) 44px;/g, '$1;')
  //   設計93：前回の列を足した（22px→22px 58px・380px 以下 20px→20px 50px）・休憩の帯は下の箱へ（見た目を替えた）・ページの間も合計の帯は出す
  .replace(/k-setrow\{display:grid;grid-template-columns:22px minmax/, 'k-setrow{display:grid;grid-template-columns:22px 58px minmax').replace(/k-setrow\{grid-template-columns:20px minmax/, 'k-setrow{grid-template-columns:20px 50px minmax')
  .replace(/^#karteRoot \.k-restbar\{background:var\(--k-acc-l\).*$/, '#karteRoot .k-restbar{background:#f3ecdc;border-top:1px solid var(--k-line);padding:6px 8px;display:flex;align-items:center;gap:6px;margin:0;}');
//   設計96：ページの間も合計の帯を出す（設計93 の :not(.k-sumbar)）をやめ、元の行に戻した＝写しの側の差し替えも外した
function step2Dom(html) {
  const d = new JSDOM('<div id="x"></div>').window.document;
  const x = d.getElementById('x'); x.innerHTML = html;
  x.querySelectorAll('button[aria-label$="実施済みにする"], .k-allchk, .k-donechk').forEach((e) => e.remove());
  //   2026-12-03 オーナー：種目の［外す］と ✎ の「このセットを消す」を外した（消すのは左へ滑らせる操作だけ）＝写しの側からも落として揃える
  x.querySelectorAll('button[aria-label$="を外す"], .k-setdel2').forEach((e) => e.remove());
  //   設計80：画面の中の種目の欄（.k-picker）と下の帯（.k-pickbar）をやめ、全画面のシートに（［＋ 種目を足す］に k-addopen）＝写しの側からも落として揃える
  x.querySelectorAll('.k-picker, .k-pickbar').forEach((e) => e.remove());
  x.querySelectorAll('.k-addopen').forEach((e) => e.classList.remove('k-addopen'));
  x.querySelectorAll('.k-trform.k-pickpad').forEach((e) => e.classList.remove('k-pickpad'));
  x.querySelectorAll('.k-sethead > span').forEach((e) => { if (e.textContent === '実施') e.remove(); });
  x.querySelectorAll('.k-excol .k-sub').forEach((e) => { e.textContent = e.textContent.replace(/（✓\d+）/, '').replace(/^実施（✓）/, '実施').replace(/^数字なし/, '実施'); });
  x.querySelectorAll('.k-exline').forEach((e) => { if (e.children.length === 1) e.replaceWith(e.firstElementChild); });
  x.querySelectorAll('[data-ei]').forEach((e) => { if (/border-radius: 12px; padding: 10px/.test(e.getAttribute('style') || '')) e.removeAttribute('style'); });
  return x.innerHTML;
}
//   スマホの DOM の写し：要素の順・タグ・全部の属性・文字（カルテの中身すべて）
async function phoneDom(mm) {
  const out = {};
  //   2026-12-03（記録者の名前・オーナー）：畳んだ日別の記録・直近の指導に足した「記録者 ◯◯」（.k-recorder）は写しの後のわざとの追加＝外して比べる
  const recOut = (root) => { const c = root.cloneNode(true); c.querySelectorAll('.k-recorder').forEach((x) => x.remove()); return c.innerHTML; };
  for (const tab of ['summary', 'training', 'body', 'notes', 'contract']) { const { w } = boot({ mm }); await openAt(w, tab); out[tab] = WRITE ? R(w).innerHTML : recOut(R(w)); }
  { const { w } = boot({ mm, draft: true }); await openAt(w, 'training'); out.entry = intendedOut(R(w)).innerHTML; }   // 下書きあり＝記録の画面が開く（種目を開いた状態）
  return out;
}

// ================================================================ 写しを採る（実装より前）
if (WRITE) {
  const css = cssRules(SRC).join('\n');
  writeFileSync(FX_CSS, css);
  const dom = JSON.stringify(await phoneDom(), null, 1);
  writeFileSync(FX_DOM, dom);
  console.log('写しを書いた css=' + sha(css) + ' dom=' + sha(dom));
  process.exit(0);
}

// ================================================================ T1 スマホの CSS
{
  const fx = readFileSync(FX_CSS, 'utf8');
  ok('T1a 写しは採ったときのまま（SHA-256）', sha(fx) === FX_CSS_SHA, sha(fx));
  const now = cssRules(SRC);
  const kept = now.filter((r) => !isNewRule(r) && !isLaterRule(r));
  const old = fx.split('\n').map(STEP2_CSS).filter((r) => !/\.k-pickbar|\.k-pickpad|\.k-memochips|\.k-exchip/.test(r));   // 設計90：種目のチップ（.k-exchip）をやめた   // 2026-12-04d 案A：定型のメモのボタンをやめた   // 設計80：下の帯［選んだ種目を足す］とフォームの余白をやめた   // 設計78：セットの行の ✓ の列（44px）をやめた分だけ揃える
  const diff = old.map((r, i) => (r === kept[i] ? null : i + ': ' + r + '\n   → ' + kept[i])).filter(Boolean);
  ok('T1b ★既存の CSS の行が1文字も変わっていない（足したのは 768px 以上の @media か新しいクラスだけ）', kept.length === old.length && diff.length === 0, 'old=' + old.length + ' kept=' + kept.length + '\n' + diff.slice(0, 3).join('\n'));
  ok('T1c 足した行がある（2列の CSS）', now.some((r) => /^@media \(min-width:768px\)/.test(r)));
}

// ================================================================ T2 スマホの DOM（狭い・matchMedia が無い・例外）
{
  const fxs = readFileSync(FX_DOM, 'utf8');
  ok('T2a 写しは採ったときのまま（SHA-256）', sha(fxs) === FX_DOM_SHA, sha(fxs));
  const fx = JSON.parse(fxs);
  for (const mm of [undefined, 'none', 'throw', 'old']) {
    const now = await phoneDom(mm);
    for (const k of Object.keys(fx)) {
      if (k === 'entry') continue;   // 設計81（2026-12-04 オーナー承認）：記録の画面はアコーディオン→一覧⇄種目のページに作り替えた＝写しと比べない（スマホの記録の画面は liff-karte-expage の P12 で見る）
      const a = k === 'entry' ? step2Dom(fx[k]) : dropTrend(k, fx[k]), b = k === 'entry' ? step2Dom(now[k]) : dropTrend(k, now[k]);   // 設計78：✓ をやめた分だけ揃える
      let at = -1; for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { at = i; break; }
      ok('T2 ★狭い画面の DOM が今と同じ：' + k + '（matchMedia=' + (mm || '狭い') + '）', at < 0, at < 0 ? '' : 'pos ' + at + '\n   今まで: ' + a.slice(Math.max(0, at - 80), at + 120) + '\n   いま　: ' + b.slice(Math.max(0, at - 80), at + 120));
    }
  }
}

// ================================================================ T3 広いときの並び
const cols = (box) => [...box.querySelectorAll(':scope > .k-col')];
const heads = (n) => [...n.querySelectorAll('.k-h')].map((x) => x.textContent);
{
  //   記録の画面
  const { w } = boot({ wide: true, draft: true });
  await openAt(w, 'training');
  const box = R(w).querySelector('.k-body');
  const kids = [...box.children].map((x) => x.className.split(' ')[0]);
  ok('T3a ★記録の画面：.k-body.k-2col の中が 参照の欄 → 入力の順', box.classList.contains('k-2col') && kids[0] === 'k-side' && kids[1] === 'k-trform', JSON.stringify(kids));
  const side = box.querySelector('.k-side');
  const hs = side ? heads(side) : [];
  ok('T3b 参照の欄：注意すること・前回・直近の指導', hs[0] === '注意すること' && /^前回（11\/27）/.test(hs[1] || '') && /^直近の指導（11\/27）/.test(hs[2] || ''), JSON.stringify(hs));
  ok('T3c ★参照の欄に画面を移るボタンが無い（「?」の説明だけ許す）', side && [...side.querySelectorAll('button')].every((b) => b.classList.contains('k-q')), side && [...side.querySelectorAll('button')].map((b) => b.textContent).join('|'));
  ok('T3d 参照の欄に注意の中身（同意あり）', side && side.textContent.includes('前屈は浅く'));
  ok('T3e カルテの枠に k-wide', R(w).querySelector('.k-wrap').classList.contains('k-wide'));
}
{
  const { w } = boot({ wide: true, draft: true, agreed: false });
  await openAt(w, 'training');
  const side = R(w).querySelector('.k-side');
  ok('T3f ★同意なし：参照の欄に注意することを出さない', side && !heads(side).includes('注意すること') && !side.textContent.includes('同意'), side && heads(side).join('|'));
}
//   設計87（2026-12-06 オーナー決定）：体組成の「推移」カードを体成分の履歴（案E）に作り替えた＝写しと今の両方からそのカードだけ外して比べる（中身は liff-karte-body-history で見る）
function dropTrend(k, html) {
  if (k === 'training') {   // 設計90（2026-12-07 オーナー承認）：種目ごとの推移を1行1種目の部品に作り替えた＝写しと比べない（liff-karte-exercise-history で見る）
    const d = new JSDOM('<div id="x"></div>').window.document;
    const x = d.getElementById('x'); x.innerHTML = html;
    x.querySelectorAll('.k-card').forEach((c) => { const h = c.firstElementChild; if (c.classList.contains('k-ehcard') || (h && h.classList.contains('k-h') && h.textContent === '種目ごとの推移')) c.remove(); });
    return x.innerHTML;
  }
  if (k !== 'body') return html;
  const d = new JSDOM('<div id="x"></div>').window.document;
  const x = d.getElementById('x'); x.innerHTML = html;
  x.querySelectorAll('.k-card').forEach((c) => { const h = c.firstElementChild; if (h && h.classList.contains('k-h') && h.textContent === '推移') c.remove(); });
  //   2026-12-24（オーナー要望）：小さな欄の「除脂肪量」（lean）を「除脂肪体重」（Worker の lbm）に替えた＝その1枚だけ写しと比べない（liff-karte-body-history の L4 で見る）
  x.querySelectorAll('.k-grid3 > .k-card').forEach((c) => { const h = c.firstElementChild; if (h && (h.textContent === '除脂肪量' || h.textContent === '除脂肪体重')) c.remove(); });
  return x.innerHTML;
}
async function splitCheck(tab, leftFirst, rightFirst) {
  const n = boot({}); await openAt(n.w, tab);
  const phone = [...R(n.w).querySelector('.k-body').children];
  const phoneSig = phone.map((x) => x.outerHTML);
  const { w } = boot({ wide: true }); await openAt(w, tab);
  const box = R(w).querySelector('.k-body'), cs = cols(box);
  const joined = cs.flatMap((c) => [...c.children]).map((x) => x.outerHTML);
  ok('T3g ' + tab + '：左右2つの入れ物', box.classList.contains('k-2col') && cs.length === 2, box.className + ' ' + cs.length);
  ok('T3h ★' + tab + '：左＋右をつなげた順＝スマホの順（入れ替えない）', JSON.stringify(joined) === JSON.stringify(phoneSig), joined.length + ' vs ' + phoneSig.length);
  ok('T3i ' + tab + '：左の先頭・右の先頭', cs.length === 2 && leftFirst(cs[0].children[0]) && rightFirst(cs[1].children[0]), cs.length === 2 && cs[0].children[0].textContent.slice(0, 20) + ' / ' + (cs[1].children[0] || {}).textContent);
  return { w };
}
await splitCheck('summary', (x) => x.textContent.startsWith('注意すること'), (x) => x.textContent.startsWith('直近の指導'));
await splitCheck('training', (x) => x.textContent.includes('今日の記録'), (x) => x.classList.contains('k-daycard'));
await splitCheck('body', (x) => x.textContent.includes('測定を記録'), (x) => x.textContent.startsWith('推移'));
{
  for (const tab of ['notes', 'contract']) {
    const { w } = boot({ wide: true }); await openAt(w, tab);
    const box = R(w).querySelector('.k-body');
    ok('T3j ' + tab + '：1列（2列にしない）', !box.classList.contains('k-2col') && !cols(box).length);
  }
}

// ================================================================ T4 回転
{
  const { w, mq, sent } = boot({ draft: true });
  await openAt(w, 'training');
  R(w).querySelector('button.k-excard').click(); await settle();   // 設計81：種目のページ
  const inp = R(w).querySelector('.k-setrow input');
  inp.focus(); inp.value = '52'; inp.dispatchEvent(new w.Event('input', { bubbles: true }));
  const form = R(w).querySelector('.k-trform');
  const nReads = sent.filter((b) => /^k_training/.test(b.action)).length;
  const openHead = () => !!R(w).querySelector('.k-trform.k-pgmode .k-expage .k-pghead');   // 設計81：種目のページが開いたまま
  ok('T4a 前提：狭い・参照の欄なし・種目が開いている', !R(w).querySelector('.k-side') && openHead() && w.document.activeElement === inp);
  mq.fire(true); await settle();
  ok('T4b ★狭い→広い：同じ入力欄・値・フォーカス・開いた種目が残る', R(w).querySelector('.k-setrow input') === inp && inp.value === '52' && w.document.activeElement === inp && openHead() && R(w).querySelector('.k-trform') === form);
  ok('T4c 広くなったら参照の欄が入力の前に差し込まれる', R(w).querySelector('.k-body').firstElementChild.classList.contains('k-side'));
  mq.fire(false); await settle();
  ok('T4d ★広い→狭い：同じ入力欄・値・フォーカスが残る', R(w).querySelector('.k-setrow input') === inp && inp.value === '52' && w.document.activeElement === inp && openHead());
  ok('T4e 狭くなったら k-wide を外す（参照の欄は CSS で隠れる）', !R(w).querySelector('.k-wrap').classList.contains('k-wide'));
  ok('T4f ★回転で記録を読み直さない', sent.filter((b) => /^k_training/.test(b.action)).length === nReads);
  const dr = JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1'));
  ok('T4g 下書きの中身・開いた種目が残る', dr && dr.items[0].sets[0].w === '52' && dr.openEi === 0, JSON.stringify(dr && dr.items));
}
{
  //   読み取り専用のタブ：要素は作り直さず移すだけ
  const { w, mq } = boot({});
  await openAt(w, 'summary');
  const box = R(w).querySelector('.k-body');
  const before = [...box.children];
  mq.fire(true); await settle();
  const moved = cols(box).flatMap((c) => [...c.children]);
  ok('T4h ★概要：広くなったら同じ要素を左右へ移す（作り直さない）', moved.length === before.length && moved.every((x, i) => x === before[i]));
  mq.fire(false); await settle();
  const back = [...box.children];
  ok('T4i ★概要：狭くなったら元の順で .k-body の直下へ戻す・入れ物と k-2col を外す', back.length === before.length && back.every((x, i) => x === before[i]) && !box.classList.contains('k-2col'));
}

// ================================================================ T5 44px（目安）
{
  const add = cssRules(SRC).filter(isNewRule).join('\n');
  const small = [...add.matchAll(/(min-height|height|max-height)\s*:\s*(\d+)px/g)].filter((m) => Number(m[2]) < 44);
  ok('T5 広い CSS に 44px 未満の高さを置かない', small.length === 0, small.map((m) => m[0]).join(','));
}

// ================================================================ T6 外れ：カルテの一覧
{
  const { w } = boot({ wide: true });
  w.KarteUI.openBoard(); await settle();
  ok('T6 カルテの一覧には k-wide を付けない（520px のまま）', R(w) && !R(w).querySelector('.k-wide'));
}

// ================================================================ T7 回転の受け口（古い Safari・戻る）
for (const mm of [undefined, 'old']) {
  const { w, mq } = boot({ mm });
  await openAt(w, 'summary');
  ok('T7a 受け口は1本（' + (mm || 'addEventListener') + '）', mq.listeners.length === 1, mq.listeners.length);
  await openAt(w, 'training');
  ok('T7b タブを移っても増えない', mq.listeners.length === 1, mq.listeners.length);
  w.dispatchEvent(new w.PopStateEvent('popstate', { state: null }));   // 戻る（カルテの外へ）
  await settle();
  ok('T7c ★戻るでカルテを閉じたら外す（' + (mm || 'addEventListener') + '）', !R(w) && mq.listeners.length === 0, 'root=' + !!R(w) + ' n=' + mq.listeners.length);
}

// ================================================================ T8 別のお客様
{
  const { w, hold } = boot({ wide: true, draft: true, draft2: true, holdSummary: true });
  w.KarteUI.open('C1', NAME, 'training'); await settle();   // 記録の画面・k_summary を待たせる
  w.KarteUI.open('C2', NAME2, 'training'); await settle();   // 別のお客様へ
  const side0 = R(w).querySelector('.k-side');
  ok('T8a 前提：別のお客様の記録の画面に参照の欄があり、そのお客様の注意が出ている', side0 && side0.textContent.includes('片脚の着地に注意'), side0 && side0.textContent.slice(0, 120));
  if (hold.release) hold.release(); await settle();
  const side = R(w).querySelector('.k-side');
  ok('T8 ★遅れて返った前のお客様の注意を、いまのお客様の参照の欄に描かない', side && !side.textContent.includes('前屈は浅く') && side.querySelectorAll('.k-caution').length === 1, side && side.textContent.slice(0, 200));
}

// ================================================================ 版の印
{
  const html = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
  const v = (html.match(/karte\.js\?v=([^"]+)"/) || [])[1];
  const b = (SRC.match(/var KARTE_BUILD = '([^ ]+)/) || [])[1];
  ok('版の印：index.html の karte.js?v= と KARTE_BUILD の先頭が同じ', v && v === b, v + ' / ' + b);
  ok('版の印：設計74 の版', /設計74/.test(SRC.split('\n').find((l) => l.includes('var KARTE_BUILD')) || ''));
}

console.log(fail ? `❌ ${fail} 件落ちた（${pass} 件通った）` : `✅ liff-karte-tablet ${pass} 件すべて通った`);
process.exit(fail ? 1 : 0);
