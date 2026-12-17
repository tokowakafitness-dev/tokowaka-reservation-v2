// 設計91 会員カルテの種目ごとの推移（LIFF）を入口から通す検査
//   実行: node worker/test/liff-member-exercise-history.test.js
//   本番の liff/index.html を jsdom で丸ごと走らせ（身代わりは LINE の SDK・api・fetchBoot・fetch だけ）、本番の liff/karte.js も同じ窓で走らせる（部位の判定 exPartKey）
//   トレーニングのタブを押して、推移のカードを見る：準備中／3つの値・★・推定の点線と「約」・t の書式／すべて＝全身＋直近の回／部位のチップと合計／
//   自重・実施のみ／畳む開く・最後の1行／期間／壊れた history を描かない／注記／4言語／お客様の見え方と同じ DOM

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const KSRC = readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
function eq(name, got, want) { ok(name, JSON.stringify(got) === JSON.stringify(want), 'got : ' + JSON.stringify(got) + '\n   want: ' + JSON.stringify(want)); }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }

const STYLE = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>'));
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.indexOf('<script'));
const S0 = HTML.indexOf('<script>\n') + 9;
let SRC = HTML.slice(S0, HTML.indexOf('</script>', S0));
const API_HEAD = '  function api(params){\n';
const BOOT_HEAD = '  function fetchBoot(){\n';
ok('0-1 本番のスクリプトから api と fetchBoot の入口が1つずつ見つかる', SRC.split(API_HEAD).length === 2 && SRC.split(BOOT_HEAD).length === 2);
SRC = SRC.replace(API_HEAD, '  function api(params){ return window.__api(params); }\n  function __realApi(params){\n')
         .replace(BOOT_HEAD, '  function fetchBoot(){ return window.__boot(); }\n  function __realBoot(){\n');

const EVIL = '<img src=x onerror="window.pwned=1">';
const HOME = { success: true, verified: true, name: '会員', defaultTrainerId: 'T1', home: { type: 'monthly', quota: 8, carryover: 0, thisMonth: 3, monthlyRemaining: 5 }, transferCredits: { available: 1, nextExpireLabel: '11/30' } };
const RESV = { success: true, reservations: [], history: [] };
const ymd = (n) => new Date(Date.now() + 9 * 3600000 + n * 86400000).toISOString().slice(0, 10);
const mdOf = (d) => { const p = d.split('-'); return (+p[1]) + '/' + (+p[2]); };
const A = ymd(-100), B = ymd(-50), C = ymd(-20), D = ymd(-5);
const HIST = { series: [
  { d: A, exercise: 'スクワット', w: 60, r: 8, vol: 1440, e1rm: 76 },
  { d: B, exercise: 'スクワット', w: 70, r: 5, vol: 1100, e1rm: 81.7 }, { d: B, exercise: 'ベンチプレス', w: 40, r: 10, vol: 400, e1rm: 53.3 },
  { d: C, exercise: 'レッグカール', w: 30, r: 15, vol: 450, e1rm: null },
  { d: D, exercise: 'スクワット', w: 65, r: 6, vol: 780, e1rm: 78 }, { d: D, exercise: 'ベンチプレス', w: 45, r: 8, vol: 700, e1rm: 57 }, { d: D, exercise: 'レッグカール', w: 30, r: 15, vol: 450, e1rm: null },
  { d: D, exercise: '腕立て伏せ', w: 0, r: 15, vol: 0, e1rm: 0 }, { d: D, exercise: EVIL + '謎', w: 10, r: 10, vol: 100, e1rm: 13.3 }],
  from: A, state: 'ok', done: [{ d: C, exercise: 'プランク' }, { d: D, exercise: 'プランク' }], parts: { [EVIL + '謎']: 'arm', 'スクワット': 'legs' } };
const KARTE = { success: true, goal: { targetWeight: null, deadline: null }, body: { latest: null, prev: null, series: [], recent: [], goalLine: null },
  training: { sessions: [{ date: D, items: [{ exercise: 'スクワット', sets: [{ setNo: 1, weight: 65, reps: 6 }] }], tags: [] }],
    best: [{ exercise: 'スクワット', weight: 70, reps: 5, date: B }, { exercise: 'ベンチプレス', weight: 45, reps: 8, date: D }, { exercise: '腕立て伏せ', weight: 0, reps: 15, date: D }],
    bestState: 'ok', history: HIST }, notes: null, contract: null };
const clone = (x) => JSON.parse(JSON.stringify(x));
function boot(opts) {
  const o = opts || {};
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: o.url || 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.sent = []; w.fetched = []; w.gasScripts = []; w.alerts = [];
  w.Element.prototype.getClientRects = function () { for (let n = this; n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return []; } return [{}]; };
  w.confirm = o.confirm || (() => true); w.alert = (m) => w.alerts.push(String(m));
  const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
  try { w.localStorage.setItem('tkw_lang', o.lang || 'ja'); } catch (e) {}
  //   GAS へ送ると _rawApi が <script src=GAS_URL> を足す＝それを数える
  const ap = w.document.head.appendChild.bind(w.document.head);
  w.document.head.appendChild = (n) => { if (n && n.tagName === 'SCRIPT' && /script\.google\.com/.test(n.src || '')) w.gasScripts.push(n.src); return ap(n); };
  const H = Object.assign({ line_getMyReservations: RESV, line_setLang: { success: true }, line_getMemberStatus: o.bootRes || HOME }, o.handlers || {});
  w.__api = (p) => { w.sent.push(JSON.parse(JSON.stringify(p))); const h = H[p.action]; const v = typeof h === 'function' ? h(p) : (h === undefined ? { success: true } : h); return (v && typeof v.then === 'function') ? v : Promise.resolve(JSON.parse(JSON.stringify(v))); };
  w.__boot = () => Promise.resolve(JSON.parse(JSON.stringify(o.bootRes || HOME)));
  w.fetch = async (url, opt) => {
    const b = JSON.parse(opt.body); w.fetched.push(b);
    const f = o.fetch || (() => KARTE);
    const r = await f(b);
    if (r instanceof Error) throw r;
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'tok', getAppLanguage: () => o.lang || 'ja', getLanguage: () => o.lang || 'ja', closeWindow() {}, isInClient: () => true };
  w.eval(SRC + '\n;window.__g = { state: state, setLang: setLang, I18N: I18N, loadHome: loadHome };');
  if (!o.noKarte) w.eval(KSRC);
  return w;
}
const $ = (w, id) => w.document.getElementById(id);
const cur = (w) => [...w.document.querySelectorAll('.screen')].filter((s) => !s.hidden).map((s) => s.id).join(',');
const tab = (w, k) => w.document.querySelector('#mkTabs [data-mk="' + k + '"]');
const myKarteCalls = (w) => w.fetched.filter((b) => b.action === 'c_myKarte').length;
const KON = Object.assign({}, HOME, { memberKarte: true });

async function openTr(data, opts) {
  const w = boot(Object.assign({ bootRes: KON, fetch: () => data }, opts || {})); await settle();
  tab(w, 'training').click(); await settle();
  return w;
}
const EH = (w) => $(w, 'mkBody').querySelector('.mk-eh');
const row = (w, k) => [...EH(w).querySelectorAll('.mk-bhrow')].find((r) => r.getAttribute('data-ex') === k);
const click = async (el) => { el.click(); await settle(); };
const btnOf = (w, sel, label) => [...EH(w).querySelectorAll(sel)].find((b) => b.textContent === label);

// ================= 1. 出す条件 =================
{
  const w = await openTr(Object.assign(clone(KARTE), { training: null }));
  ok('1-1 ★training が null（スイッチ off）なら「現在準備中です」だけ・推移のカードを出さない', $(w, 'mkBody').textContent.trim() === '現在準備中です' && !EH(w), $(w, 'mkBody').textContent);
  const w2 = await openTr(KARTE);
  ok('1-2 on（history がある）なら推移のカード（種目ごとの推移）', !!EH(w2) && $(w2, 'mkBody').textContent.includes('種目ごとの推移'));
  ok('1-3 ★種目名は文字として（要素にならない）', !$(w2, 'mkBody').querySelector('img') && !w2.pwned && $(w2, 'mkBody').textContent.includes(EVIL + '謎'));
}

// ================= 2. 壊れた history は描かない（I-M14） =================
{
  const bad = [
    ['history が無い', (k) => { delete k.training.history; }],
    ['history が null', (k) => { k.training.history = null; }],
    ['点の w が文字', (k) => { k.training.history.series[0].w = '60'; }],
    ['点の vol が負', (k) => { k.training.history.series[0].vol = -1; }],
    ['点の r が 0', (k) => { k.training.history.series[0].r = 0; }],
    ['点の e1rm が文字', (k) => { k.training.history.series[0].e1rm = '76'; }],
    ['点の日付が実在しない', (k) => { k.training.history.series[0].d = '2026-02-30'; }],
    ['点の種目名が空', (k) => { k.training.history.series[0].exercise = ''; }],
    ['state が知らない値', (k) => { k.training.history.state = 'partial'; }],
    ['from が日付でない', (k) => { k.training.history.from = 'x'; }],
    ['done が文字', (k) => { k.training.history.done = 'x'; }],
    ['done の日付が崩れている', (k) => { k.training.history.done[0].d = '2026/1/1'; }],
    ['parts が配列', (k) => { k.training.history.parts = []; }],
  ];
  for (const [label, f] of bad) {
    const k = clone(KARTE); f(k);
    const w = await openTr(k);
    ok('2-1 ★' + label + '：推移を描かず「いまは表示できません」（日別の記録は出る）', !EH(w) && $(w, 'mkBody').textContent.includes('種目ごとの推移はいまは表示できません') && $(w, 'mkBody').textContent.includes('日別の記録'), $(w, 'mkBody').textContent.slice(0, 200));
  }
}

// ================= 3. すべて（既定）・最大重量 =================
const w = await openTr(KARTE);
{
  const names = [...EH(w).querySelectorAll('.mk-bhrow')].map((r) => r.getAttribute('data-ex'));
  ok('3-1 ★すべて＝全身の行＋直近の回（' + mdOf(D) + '）の種目。並びは行った日数→最後の日→名前', JSON.stringify(names) === JSON.stringify(['*body', 'スクワット', 'プランク', 'ベンチプレス', 'レッグカール', EVIL + '謎', '腕立て伏せ']), JSON.stringify(names));
  ok('3-2 見出し「全身（その日の総挙上量）」「直近の回（m/d）の種目」', EH(w).textContent.includes('全身（その日の総挙上量）') && EH(w).textContent.includes('直近の回（' + mdOf(D) + '）の種目'));
  const body = row(w, '*body');
  ok('3-3 ★全身の合計＝自重・実施のみを除く vol の和（' + mdOf(D) + '：780+700+450+100＝2,030kg・' + mdOf(C) + '：450kg）・最大 2,030kg・単位「総挙上量・合計」', body.textContent.includes('2,030kg') && body.querySelector('.mk-ehunit').textContent === '総挙上量・合計' && body.textContent.includes('最大 2,030kg（' + mdOf(D) + '）') && body.querySelectorAll('circle.mk-ehpt').length === 4, body.textContent);
  const sq = row(w, 'スクワット');
  ok('3-4 最大重量：最新「65×6」・自己ベスト 70×5（B）・単位 kg', sq.textContent.includes('65×6') && sq.textContent.includes('自己ベスト 70×5（' + mdOf(B) + '）') && sq.querySelector('.mk-ehunit').textContent === 'kg', sq.textContent);
  ok('3-5 ★自己ベストの日に★（点の代わり）・線は実線', !!sq.querySelector('.mk-ehstarpt[data-d="' + B + '"]') && !sq.querySelector('circle[data-d="' + B + '"]') && !sq.querySelector('polyline').hasAttribute('stroke-dasharray'));
  const pl = row(w, 'プランク');
  ok('3-6 実施のみ：帯「実施のみ・2回・最後 m/d」・開かない（ボタンでない・線なし）', pl.classList.contains('shut') && pl.textContent.includes('実施のみ・2回') && pl.textContent.includes('最後 ' + mdOf(D)) && !pl.querySelector('button') && !pl.querySelector('svg'), pl.textContent);
  const pu = row(w, '腕立て伏せ');
  ok('3-7 自重：回数（×15）・単位「回・自重」・0kg と出さない', pu.textContent.includes('×15') && pu.querySelector('.mk-ehunit').textContent === '回・自重' && !/(^|[^0-9.])0kg/.test(pu.textContent) && !/(^|[^0-9.])0×/.test(pu.textContent), pu.textContent);
  ok('3-8 凡例（最大重量）：● その日の値・★ 自己ベストの日・— 記録なし（推定は出さない）', EH(w).querySelector('.mk-ehlegend').textContent === '● その日の値　★ 自己ベストの日　— 記録なし');
  ok('3-9 印字の日付は一番下に（全部の行で同じ横軸）', [...EH(w).querySelectorAll('.mk-xd')].map((x) => x.textContent).includes(mdOf(D)));
  ok('3-10 押す場所は44px（行の名前・値・部位・期間・?）', /\.mk-bhlab \{[^}]*min-height:44px/.test(STYLE) && /\.mk-pill \{[^}]*min-height:44px/.test(STYLE) && /\.mk-ehq \{[^}]*min-height:44px/.test(STYLE));
}

// ================= 4. 推定1RM（お客様に実際の記録と誤解されない） =================
{
  await click(btnOf(w, '.mk-ehmseg .mk-pill', '推定1RM'));
  const sq = row(w, 'スクワット');
  ok('4-1 ★推定1RM：線は点線・単位「kg・推定」・値は「約78」', sq.querySelector('polyline').getAttribute('stroke-dasharray') === '4 3' && sq.querySelector('.mk-ehunit').textContent === 'kg・推定' && sq.querySelector('.mk-bhhv').textContent.includes('約78'), sq.textContent);
  const labs = [...EH(w).querySelectorAll('.mk-bhrow:not(.agg) .mk-ehlab')].filter((t) => !t.closest('[data-ex="腕立て伏せ"]'));
  ok('4-2 ★推定のときの点の上の数字はすべて「約」で始まる', labs.length > 0 && labs.every((t) => t.textContent.startsWith('約')), labs.map((t) => t.textContent).join(','));
  ok('4-3 ★推定のときは★を付けない・点の上に重さ×回数を出さない', !EH(w).querySelector('.mk-ehstarpt') && !labs.some((t) => /×/.test(t.textContent)));
  ok('4-4 凡例に「┅ 推定」', EH(w).querySelector('.mk-ehlegend').textContent.includes('┅ 推定') && !EH(w).querySelector('.mk-ehlegend').textContent.includes('★'));
  const lc = row(w, 'レッグカール');
  ok('4-5 13回以上だけの種目は推定の点が無い（「この期間の点はありません」・—）', !lc.querySelector('circle.mk-ehpt') && lc.textContent.includes('この期間の点はありません'), lc.textContent);
  ok('4-6 左の自己ベストは実際の記録（70×5）のまま', sq.textContent.includes('自己ベスト 70×5'));
  await click(row(w, 'スクワット').querySelector('button.mk-bhlab'));
  const shut = row(w, 'スクワット');
  ok('4-7 ★畳んだ帯も推定は「約78」・★の重さ×回数を出さない', shut.classList.contains('shut') && shut.querySelector('.mk-bhval').textContent === '約78' && !shut.querySelector('.mk-ehstar'), shut.textContent);
  await click(row(w, 'スクワット').querySelector('button.mk-bhlab'));
  ok('4-8 ? を押すと説明が開く（実際に挙げた重さではない）', (await (async () => { await click(EH(w).querySelector('.mk-ehq')); return EH(w).querySelector('.mk-ehhelp'); })()) && EH(w).querySelector('.mk-ehhelp').textContent.includes('実際に挙げた重さではありません') && EH(w).querySelector('.mk-ehq').getAttribute('aria-expanded') === 'true');
  await click(EH(w).querySelector('.mk-ehq'));
  ok('4-9 もう一度押すと閉じる', !EH(w).querySelector('.mk-ehhelp'));
}

// ================= 5. 総挙上量・部位 =================
{
  await click(btnOf(w, '.mk-ehmseg .mk-pill', '総挙上量'));
  const sq = row(w, 'スクワット');
  ok('5-1 総挙上量：kg の整数・千の位にカンマ「780kg」「1,440kg」（t は使わない・設計96）・単位「総挙上量」・実線', sq.querySelector('.mk-bhhv').textContent.includes('780kg') && [...sq.querySelectorAll('.mk-ehlab')].some((t) => /^\d{1,3}(,\d{3})+kg$/.test(t.textContent)) && sq.querySelector('.mk-ehunit').textContent === '総挙上量' && !sq.querySelector('polyline').hasAttribute('stroke-dasharray'), sq.textContent);
  //   設計96：5桁＋kg の印字が描く幅の中（左右とも切れない）＝置き場所の関数が画面の配線に入っている
  const inBox = (scope, sel) => [...scope.querySelectorAll(sel)].every((t) => { const vb = t.ownerSVGElement.getAttribute('viewBox').split(' ').map(Number), x = Number(t.getAttribute('x')), wd = [...t.textContent].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 10 : 6.2), 0); return x - wd / 2 >= 0 && x + wd / 2 <= vb[2]; });
  ok('5-1b ★設計96：点の上の数字（1,440kg 等）は描く幅の中・左右の端で切れない', EH(w).querySelectorAll('text.mk-ehlab').length > 0 && inBox(EH(w), 'text.mk-ehlab'), [...EH(w).querySelectorAll('text.mk-ehlab')].map((t) => t.getAttribute('x') + ':' + t.textContent).join(' '));
  const chips = [...EH(w).querySelectorAll('.mk-ehpart')].map((b) => b.textContent);
  ok('5-2 ★部位のチップ：すべて＋期間に行った部位だけ（固定の順・共有の一覧→固定の表→名前の推定）', JSON.stringify(chips) === JSON.stringify(['すべて', '胸', '脚・尻', '腕', '体幹']), JSON.stringify(chips));
  await click(btnOf(w, '.mk-ehpart', '脚・尻'));
  const names = [...EH(w).querySelectorAll('.mk-bhrow')].map((r) => r.getAttribute('data-ex'));
  ok('5-3 ★部位（総挙上量）＝先頭に部位の合計・その部位の全種目（期間の最後の日に行っていない種目も）', JSON.stringify(names) === JSON.stringify(['legs', 'スクワット', 'レッグカール']) && EH(w).textContent.includes('その日の合計') && EH(w).textContent.includes('種目ごと'), JSON.stringify(names));
  ok('5-4 部位の合計（' + mdOf(D) + '）＝780+450＝1,230kg', row(w, 'legs').querySelector('.mk-bhhv').textContent.includes('1,230kg'), row(w, 'legs').textContent);
  await click(btnOf(w, '.mk-ehmseg .mk-pill', '最大重量'));
  ok('5-5 部位で最大重量なら合計の行は出さない', !row(w, 'legs') && !!row(w, 'スクワット'));
  await click(btnOf(w, '.mk-ehpart', '腕'));
  const only = row(w, EVIL + '謎');
  ok('5-6 共有の一覧の部位（腕）を使う', !!only && EH(w).querySelectorAll('.mk-bhrow').length === 1);
  await click(only.querySelector('button.mk-bhlab'));
  ok('5-7 ★開いた行が最後の1つなら畳めない', !row(w, EVIL + '謎').classList.contains('shut'));
  await click(btnOf(w, '.mk-ehpart', 'すべて'));
}

// ================= 6. 期間 =================
{
  await click(btnOf(w, '.mk-ehrange .mk-pill', '1か月'));
  const sq = row(w, 'スクワット');
  ok('6-1 1か月：期間の外の点は出さない（スクワットは ' + mdOf(D) + ' の1点）・全身も期間の中だけ', sq.querySelectorAll('circle.mk-ehpt, .mk-ehstarpt').length === 1 && row(w, '*body').querySelectorAll('circle.mk-ehpt').length === 2, sq.innerHTML.slice(0, 200));
  ok('6-2 ★自己ベストは期間に関係なく全期間（70×5）', sq.textContent.includes('自己ベスト 70×5'));
  await click(btnOf(w, '.mk-ehrange .mk-pill', '全期間'));
  ok('6-3 全期間に戻す', row(w, 'スクワット').querySelectorAll('circle.mk-ehpt, .mk-ehstarpt').length === 3);
  //   関門②：期間を替えて開いていた行が消えても、開いた行が0にならない
  await click(btnOf(w, '.mk-ehpart', '胸'));
  await click(row(w, 'ベンチプレス').querySelector('button.mk-bhlab'));   // 2つ開いている（ベンチ・腕立て）の片方を畳む
  ok('6-4 胸：ベンチプレスを畳み、腕立て伏せだけ開いている', row(w, 'ベンチプレス').classList.contains('shut') && !row(w, '腕立て伏せ').classList.contains('shut'));
  const wk = await openTr((() => { const k = clone(KARTE); k.training.history.series.push({ d: ymd(-60), exercise: 'ダンベルフライ', w: 10, r: 10, vol: 100, e1rm: 13.3 }); k.training.history.parts['ダンベルフライ'] = 'chest'; return k; })());
  await click(btnOf(wk, '.mk-ehpart', '胸'));
  for (const n of ['ベンチプレス', '腕立て伏せ']) await click(row(wk, n).querySelector('button.mk-bhlab'));
  ok('6-5 （準備）胸でダンベルフライだけ開いている', !row(wk, 'ダンベルフライ').classList.contains('shut') && row(wk, 'ベンチプレス').classList.contains('shut') && row(wk, '腕立て伏せ').classList.contains('shut'), [...EH(wk).querySelectorAll('.mk-bhrow')].map((r) => r.getAttribute('data-ex') + r.className).join(','));
  await click(btnOf(wk, '.mk-ehrange .mk-pill', '1か月'));
  const open1 = [...EH(wk).querySelectorAll('.mk-bhrow:not(.shut)')].map((r) => r.getAttribute('data-ex'));
  ok('6-6 ★1か月にしてダンベルフライが消えても、開いた行が0にならない（既定の開き方に戻る）', open1.length >= 1 && !open1.includes('ダンベルフライ'), JSON.stringify(open1));
  await click(btnOf(w, '.mk-ehpart', 'すべて'));
}
//   関門③：重さ0の日がある種目（自重でない）の推定は「約0」を出さない
{
  const k = clone(KARTE); k.training.history.series.push({ d: ymd(-2), exercise: 'スクワット', w: 0, r: 10, vol: 0, e1rm: 0 });
  const w5 = await openTr(k);
  await click(btnOf(w5, '.mk-ehmseg .mk-pill', '推定1RM'));
  ok('6-7 ★重さ0の日は推定の点を出さない（約0 が無い）', !row(w5, 'スクワット').textContent.includes('約0') && !row(w5, 'スクワット').querySelector('[data-d="' + ymd(-2) + '"]'), row(w5, 'スクワット').textContent);
}
//   関門②：トレーニングのタブを描き直しても幅の見張りは1つ
{
  let made = 0, live = 0;
  const w6 = boot({ bootRes: KON, fetch: () => KARTE });
  w6.ResizeObserver = class { constructor() { made++; live++; this.on = true; } observe() {} disconnect() { if (this.on) { this.on = false; live--; } } };
  await settle(); tab(w6, 'training').click(); await settle();
  const before = live;
  for (let i = 0; i < 3; i++) { $(w6, 'mkBody').querySelector('.mk-day').click(); await settle(); }
  ok('6-8 ★描き直しで推移の幅の見張りが増えない', live === before && made > before, JSON.stringify({ made, live, before }));
}

// ================= 7. 注記 =================
{
  const k = clone(KARTE); k.training.history.state = 'truncated'; k.training.history.from = B;
  const w1 = await openTr(k);
  ok('7-1 打ち切り：「推移は m/d から」', EH(w1).textContent.includes('推移は ' + mdOf(B) + ' から'));
  const k2 = clone(KARTE); k2.training.history.done = null;
  const w2 = await openTr(k2);
  ok('7-2 実施のみが読めない：注記・実施のみの行を出さない（推移は出る）', EH(w2).textContent.includes('実施のみの記録はいまは表示できません') && !row(w2, 'プランク') && !!row(w2, 'スクワット'));
  const k3 = clone(KARTE); k3.training.best = [];
  const w3 = await openTr(k3);
  ok('7-3 自己ベストが載っていない種目は出さない（推測しない）・★も付けない', !EH(w3).querySelector('.mk-ehbest, .mk-ehstar, .mk-ehstarpt'));
  const w4 = await openTr(KARTE, { noKarte: true });
  ok('7-4 karte.js が無くても共有の一覧の部位だけで描く（残りはその他）', JSON.stringify([...EH(w4).querySelectorAll('.mk-ehpart')].map((b) => b.textContent)) === JSON.stringify(['すべて', '脚・尻', '腕', 'その他']));
}

// ================= 8. お客様の見え方（同じ部品・I-M7） =================
{
  const w1 = await openTr(KARTE);
  const box = w1.document.createElement('div'); box.className = 'screen'; w1.document.body.appendChild(box);
  w1.MemberKarteView.tab(box, clone(KARTE), 'training', { ui: {} });
  await settle();
  ok('8-1 ★お客様の見え方（MemberKarteView.tab）でも同じ推移の DOM', !!box.querySelector('.mk-eh') && box.querySelector('.mk-eh').innerHTML === EH(w1).innerHTML);
}

// ================= 9. 4言語 =================
{
  const ja = w.__g.I18N.ja;
  const keys = Object.keys(ja).filter((k) => /^mk_eh_|^mk_part_/.test(k));
  ok('9-0 新しい鍵（mk_eh_*・mk_part_*）が日本語の辞書にある', keys.length >= 40, keys.length);
  const L = { en: ['Top weight', 'Est. 1RM', 'Total volume', 'Legs & glutes', '≈78'], zh: ['最大重量', '推算1RM', '总训练量', '腿・臀', '约78'], 'zh-Hant': ['最大重量', '推算1RM', '總訓練量', '腿・臀', '約78'] };
  for (const [lang, [a, b, c, legs, est]] of Object.entries(L)) {
    const miss = keys.filter((k) => typeof w.__g.I18N[lang][k] !== 'string' || w.__g.I18N[lang][k] === '');
    ok('9-1 ★' + lang + ' の辞書が新しい鍵を全部自分で持つ', miss.length === 0, miss.join(','));
    const wl = await openTr(KARTE, { lang });
    const t0 = EH(wl).textContent;
    ok('9-2 ' + lang + '：値の切り替えと部位の表示名', [a, b, c, legs].every((x) => t0.includes(x)) && !t0.includes('最大重量') === (lang === 'en'), t0.slice(0, 200));
    await click(btnOf(wl, '.mk-ehmseg .mk-pill', b));
    ok('9-3 ★' + lang + '：推定の値に「' + est.replace('78', '') + '」', row(wl, 'スクワット').querySelector('.mk-bhhv').textContent.includes(est), row(wl, 'スクワット').textContent);
  }
}

// ---------------------------------------------------------------- 6-x 総挙上量の書式の境目（本番の _mkEhT をそのまま取り出す・2026-12-08）
{
  const m = HTML.match(/function _mkEhT\(kg\)\{[^\n]*\}/);
  ok('6-x _mkEhT が本番の index.html にある', !!m);
  if (m) {
    const f = new Function(m[0] + '; return _mkEhT;')();
    [[310, '310kg'], [999, '999kg'], [999.6, '1,000kg'], [1000, '1,000kg'], [5400, '5,400kg'], [5840, '5,840kg'], [12345, '12,345kg'], [450, '450kg'], [0.3, '<1kg'], [0, '0kg']].forEach(([v, want]) => ok('6-x ★' + v + 'kg → ' + want, f(v) === want, f(v)));
    const km = KSRC.match(/function ehT\(kg\) \{[^\n]*\}/), g = km && new Function(km[0] + '; return ehT;')();
    ok('6-x ★トレーナー側 ehT と同じ書式（境目の前後で一致）', !!g && [0, 1, 310, 999, 999.5, 1000, 1049, 1050, 5840, 99999].every((v) => f(v) === g(v)));
  }
}

console.log(`${fail ? '❌' : '✅'} 会員の種目ごとの推移（設計91・LIFF） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
