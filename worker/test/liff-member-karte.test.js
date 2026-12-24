// 会員画面 C2（設計35）：会員が自分のカルテを読む画面と、トレーナーの「お客様に見える欄」「お客様の見え方」を入口から通す検査
//   実行: node worker/test/liff-member-karte.test.js
//
//   ★部品ではなく入口から：本番の liff/index.html のスクリプトを丸ごと jsdom で走らせ（身代わりは LINE の SDK・api・fetchBoot・fetch だけ）、
//     ボタンを click で押す。トレーナーの欄は本番の liff/karte.js を同じ窓で走らせる
//     1. memberKarte が true のときだけホームの追加部分と下のタブ（無い・false・GAS の応答＝出さない）
//     2. 各タブの値は文字として入る（<img> 等が要素にならない）・値が無いときの表示
//     3. c_myKarte は Worker にだけ・起動ごとに1回（タブ・言語を切り替えても増えない）・失敗/503 で GAS へ送らず「いまは表示できません」
//     4. 言語切替で描き直る・4言語の辞書が新しい鍵を自分で持つ
//     5. タブの切り替えで履歴が増えない・タブの画面の data-back は概要へ
//     6. トレーナー：k_addTraining に member（空なら付けない）・セット無しは k_saveMemberNote・応答に mnoteId が無ければ欄を残す・下書きの消える時点
//     7. お客様の見え方：同じ部品で描く・直す/消すは本人かオーナーだけ・編集は最上位の鍵（タグは触ったときだけ）
//     8. タグだけの枚は会員の「指導の履歴」「直近の指導」に出さない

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
const iso = (daysAhead, h) => { const d = new Date(Date.now() + daysAhead * 86400000); d.setUTCHours(h - 9, 0, 0, 0); return d.toISOString(); };
const RESV = { success: true, reservations: [
  { reservationId: 'R1', startISO: iso(2, 10), dateLabel: 'x', trainerName: EVIL + '一郎', freeCancel: true },
  { reservationId: 'R2', startISO: iso(9, 10), dateLabel: 'y', trainerName: '一郎', freeCancel: true },
  { reservationId: 'R3', startISO: iso(16, 10), dateLabel: 'z', trainerName: '一郎', freeCancel: true }], history: [] };
const KARTE = {
  success: true,
  goal: { targetWeight: 66, deadline: '2027-03-31' },
  body: {
    latest: { date: '2026-11-01', weight: 70.3, fat: 27.8, muscle: 24.1 }, prev: { date: '2026-10-18', weight: 70.9, fat: 28.2, muscle: 24.0 },
    series: [{ date: '2026-09-15', weight: 72.4, fat: 29.5, muscle: 23.9 }, { date: '2026-10-18', weight: 70.9, fat: 28.2, muscle: 24.0 }, { date: '2026-11-01', weight: 70.3, fat: 27.8, muscle: 24.1 }],
    recent: [{ date: '2026-11-01', weight: 70.3, fat: 27.8, muscle: 24.1 }, { date: '2026-10-18', weight: 70.9, fat: 28.2, muscle: 24.0 }],
    goalLine: { startDate: '2026-09-15', endDate: '2027-03-31', startWeight: 72.4, targetWeight: 66 } },
  training: {
    sessions: [
      { date: '2026-10-25', items: [{ exercise: 'スクワット', sets: [{ setNo: 1, weight: 40, reps: 10 }] }], tags: ['下半身'] },
      { date: '2026-11-01', items: [{ exercise: EVIL + 'スクワット', sets: [{ setNo: 1, weight: 50, reps: 10 }, { setNo: 2, weight: 50, reps: 8 }] }, { exercise: 'ラットプルダウン', sets: [{ setNo: 1, weight: 30, reps: 12 }] }], tags: ['全身', EVIL + '背中'] }],
    best: [{ exercise: 'スクワット', weight: 40, reps: 10, date: '2026-10-25' }],
    //   設計91：種目ごとの推移の材料（Worker の history・トレーナーの seriesAll と同じ関数）
    history: { series: [{ d: '2026-10-25', exercise: 'スクワット', w: 40, r: 10, vol: 400, e1rm: 53.3 }, { d: '2026-11-01', exercise: EVIL + 'スクワット', w: 50, r: 10, vol: 900, e1rm: 66.7 }, { d: '2026-11-01', exercise: 'ラットプルダウン', w: 30, r: 12, vol: 360, e1rm: 42 }],
      from: '2026-10-25', state: 'ok', done: [], parts: {} } },
  notes: [
    { date: '2026-11-02', message: null, todo: [], trainerName: '一郎' },   // タグだけの枚（会員には出さない）
    { date: '2026-11-01', message: EVIL + 'しゃがめていました', todo: ['ストレッチ 2分', EVIL + '7000歩'], trainerName: EVIL + '一郎' },
    { date: '2026-10-25', message: '背中の種目', todo: [], trainerName: '一郎' }],
  contract: { type: '月額', course: EVIL + 'フル', freq: 8, trainerName: '一郎', startDate: '2026-10-01', endDate: '2027-03-31', tickets: null },
};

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
  return w;
}
const $ = (w, id) => w.document.getElementById(id);
const cur = (w) => [...w.document.querySelectorAll('.screen')].filter((s) => !s.hidden).map((s) => s.id).join(',');
const tab = (w, k) => w.document.querySelector('#mkTabs [data-mk="' + k + '"]');
const myKarteCalls = (w) => w.fetched.filter((b) => b.action === 'c_myKarte').length;
const KON = Object.assign({}, HOME, { memberKarte: true });

// ================= 1. 出す条件 =================
for (const [label, res] of [['無い', HOME], ['false', Object.assign({}, HOME, { memberKarte: false })], ['"true"（文字）', Object.assign({}, HOME, { memberKarte: 'true' })]]) {
  const w = boot({ bootRes: res }); await settle();
  ok('1-1 ★memberKarte が' + label + 'ならタブも追加部分も出さず、c_myKarte も呼ばない', cur(w) === 's-home' && $(w, 'mkTabs').hidden && !w.document.getElementById('homeKarte') && myKarteCalls(w) === 0 && !w.document.body.classList.contains('mk-on'), cur(w) + ' calls=' + myKarteCalls(w));
  ok('1-2 次回のご予約は memberKarte に関係なく出る（' + label + '）', !$(w, 'homeNext').hidden && $(w, 'homeNext').textContent.includes('次回のご予約'));
}
{
  const w = boot({ bootRes: KON }); await settle();
  ok('1-3 ★memberKarte:true でタブが出る', !$(w, 'mkTabs').hidden && w.document.body.classList.contains('mk-on'));
  ok('1-4 ★ホームに会員カルテの欄（目標と進み具合・直近の指導）を出さない（2026-12-01 オーナー決定・目標は体組成のタブだけ）', !$(w, 's-home').querySelector('.mk-card:not(#homeNext), .mk-ring, svg[aria-label^="目標まで"]') && !$(w, 's-home').textContent.includes('目標と進み具合') && !$(w, 's-home').textContent.includes('直近の指導') && !w.document.getElementById('homeKarte'), $(w, 's-home').textContent.slice(0, 300));
  ok('1-5 ★それでもホームを開いた時点で c_myKarte を取りにいく（体組成のタブを開いたときに待たない）', myKarteCalls(w) === 1 && w.__g.state.mk && w.__g.state.mk.st === 'ok');
  ok('1-6 ★ホームの値は文字として（img が作られない）', !$(w, 's-home').querySelector('img') && !w.pwned);
  const nx = $(w, 'homeNext').textContent;
  ok('1-7 次回のご予約：先頭の日時・担当・このあとの2日', nx.includes('担当 ' + EVIL + '一郎') && nx.includes('このあと') && nx.includes('にもご予約があります') && /\d+\/\d+\(.\) 10:00/.test(nx), nx);
  ok('1-8 タブの「概要」に印', tab(w, 'home').classList.contains('on') && tab(w, 'home').getAttribute('aria-current') === 'page');
  ok('1-9 c_myKarte は Worker に1回（GAS へは送らない）', myKarteCalls(w) === 1 && !w.sent.some((p) => /karte/i.test(p.action)) && w.gasScripts.length === 0);
  eq('1-10 送る中身は action・idToken・lang だけ（顧客を指す値を送らない）', Object.keys(w.fetched.find((b) => b.action === 'c_myKarte')).sort(), ['action', 'idToken', 'lang']);

  // ================= 2. タブ =================
  tab(w, 'body').click(); await settle();
  const len0 = w.history.length;
  ok('2-1 体組成のタブ', cur(w) === 's-mk' && $(w, 'mkTitle').textContent === '体組成' && tab(w, 'body').classList.contains('on'), cur(w));
  const bt = $(w, 'mkBody').textContent;
  ok('2-2 体組成：目標まで・あと・達成・入会から・前回比・推移・最近の記録（案B）', ['目標までの進み具合', '目標 66.0kg まで', 'あと 4.3kg', '33% 達成', '入会から −2.1kg', '▼ 0.6 前回比', '▲ 0.1 前回比', '推移', '入会 9/15 から', '最近の記録', '測定日', '10/18'].every((x) => bt.includes(x)), bt);
  ok('2-3 ★前回比の色：体重が目標に近づいた＝緑（mk-near）・体脂肪率と骨格筋量は目標が無い＝中立', [...$(w, 'mkBody').querySelectorAll('.mk-stat .mk-near')].length === 1 && $(w, 'mkBody').querySelectorAll('.mk-stat .mk-away, .mk-stat .mk-good, .mk-stat .mk-bad').length === 0);
  ok('2-4 推移は3つの行（体重・体脂肪率・骨格筋量）の SVG・目標の線は体重の行だけ（設計89）', ['weight', 'fat', 'muscle'].every((k) => !!$(w, 'mkBody').querySelector('.mk-bhrow[data-k="' + k + '"] svg polyline')) && $(w, 'mkBody').querySelectorAll('line.mk-goalline').length === 1 && !!$(w, 'mkBody').querySelector('.mk-bhrow[data-k="weight"] line.mk-goalline') && $(w, 'mkBody').textContent.includes('目標（66.0kg）'));
  $(w, 'mkBody').querySelector('.mk-bhrow[data-k="fat"] button.mk-bhlab').click(); await settle();
  ok('2-5 体脂肪率の行を名前で畳む（帯に最新の値）', $(w, 'mkBody').querySelector('.mk-bhrow[data-k="fat"]').classList.contains('shut') && $(w, 'mkBody').querySelector('.mk-bhrow[data-k="fat"] .mk-bhshut').textContent.startsWith('27.8 %'));
  tab(w, 'training').click(); await settle();
  const tt = $(w, 'mkBody').textContent;
  ok('2-6 トレーニング：前回（新しい日）・種目数とセット数・重さ×回数・種目ごとの推移・日別', tt.includes('前回（11/1）') && tt.includes('2種目・3セット') && tt.includes('50kg × 10・8') && tt.includes('種目ごとの推移') && tt.includes('日別の記録'), tt);
  const ehc = $(w, 'mkBody').querySelector('.mk-eh');
  ok('2-6b 種目ごとの推移は history から1行1種目（設計91）：すべて＝全身の行＋直近の回（11/1）の2種目', !!ehc && !!ehc.querySelector('.mk-bhrow.agg[data-ex="*body"]') && !!ehc.querySelector('.mk-bhrow[data-ex="ラットプルダウン"]') && !!ehc.querySelector('.mk-bhrow[data-ex="' + EVIL.replace(/"/g, '\\"') + 'スクワット"]') && !ehc.querySelector('.mk-bhrow[data-ex="スクワット"]'), ehc && ehc.textContent);
  ok('2-7 ★種目名・タグは文字として', !$(w, 'mkBody').querySelector('img') && tt.includes(EVIL + 'スクワット') && tt.includes(EVIL + '背中') && !w.pwned);
  const day = $(w, 'mkBody').querySelectorAll('.mk-day');
  ok('2-8 日別の行は押すと開く（最初は閉じている・44px）', day.length === 2 && day[0].getAttribute('aria-expanded') === 'false' && /\.mk-day \{[^}]*min-height:44px/.test(STYLE));
  day[1].click(); await settle();
  ok('2-9 押した日の中身が出る', $(w, 'mkBody').querySelectorAll('.mk-day')[1].getAttribute('aria-expanded') === 'true' && $(w, 'mkBody').textContent.includes('40kg × 10'));
  tab(w, 'notes').click(); await settle();
  const nt = $(w, 'mkBody').textContent;
  ok('2-10 指導の履歴：次回までに（最新の枚の todo・✓なし）・痛みの案内・履歴', nt.includes('次回までに') && nt.includes('ストレッチ 2分') && nt.includes(EVIL + '7000歩') && nt.includes('痛みが出たら無理をせず') && !$(w, 'mkBody').querySelector('input[type=checkbox]'), nt);
  ok('2-11 ★タグだけの枚（11/2）は指導の履歴に出さない', !nt.includes('11/2(') && $(w, 'mkBody').querySelectorAll('.mk-text').length === 2, nt);
  tab(w, 'contract').click(); await settle();
  const ct = $(w, 'mkBody').textContent;
  ok('2-12 契約：残り回数（今のホームの情報）・振替・契約・規定・相談', ct.includes('残り回数') && ct.includes('今月の残り') && ct.includes('振替可能') && ct.includes('月額・' + EVIL + 'フル') && ct.includes('2026/10/1 〜 2027/3/31') && ct.includes('月8回') && ct.includes('前日17時まで無料') && ct.includes('担当トレーナーへ'), ct);
  ok('2-13 ★タブの値はどれも要素にならない', !w.document.querySelector('#app img') && !w.pwned);
  ok('2-14 ★タブを何度切り替えても履歴は増えない', w.history.length === len0, w.history.length + ' vs ' + len0);
  ok('2-15 ★タブを何度切り替えても c_myKarte は1回', myKarteCalls(w) === 1);

  // ================= 4. 言語 =================
  w.__g.setLang('en'); await settle();
  ok('4-1 ★言語を切り替えると、いまのタブを今の言語で描き直す（再通信しない）', cur(w) === 's-mk' && $(w, 'mkTitle').textContent === 'Plan' && $(w, 'mkBody').textContent.includes('Sessions left') && tab(w, 'body').textContent === 'Body' && myKarteCalls(w) === 1);
  w.__g.setLang('ja'); await settle();

  // ================= 5. 戻る =================
  ok('5-1 タブの画面の「←」は data-back で帯の中', $(w, 'mkBack').hasAttribute('data-back') && $(w, 'mkBack').parentNode.className === 'mhead');
  w.rsvBack(); await settle();
  ok('5-2 ★端末の戻る・横スワイプ（rsvBack）＝概要へ', cur(w) === 's-home' && tab(w, 'home').classList.contains('on'), cur(w));
  w.rsvBack(); await settle();
  ok('5-3 概要では何もしない（LIFF を閉じない・C1 のまま）', cur(w) === 's-home');
  w.__g.setLang('en'); await settle();
  ok('5-4 ★概要に戻った後の言語切替は概要を描き直す（別の画面へ飛ばない）', cur(w) === 's-home' && $(w, 's-home').textContent.includes('Book') && !$(w, 's-home').textContent.includes('Goal') && myKarteCalls(w) === 1, $(w, 's-home').textContent.slice(0, 200));
  ok('5-5 予約の流れに入るとタブは隠れる', (() => { w.__g.state._repaint = null; w.show('s-trainer'); return $(w, 'mkTabs').hidden; })());
}
{
  //   ★Worker の約束（3）：memberKarte の無い応答（GAS・写しの無い起動）＝false。予約の後のホームでも同じ
  let res2 = HOME;
  const w = boot({ bootRes: KON, handlers: { line_getMemberStatus: () => res2 } }); await settle();
  w.__g.loadHome(); await settle();
  ok('1-11 ★後から memberKarte の無い応答が来たら出さない（無い＝false）', $(w, 'mkTabs').hidden && !w.document.getElementById('homeKarte'));
  ok('1-12 予約の後のホームでは次回のご予約を取り直す', w.sent.filter((p) => p.action === 'line_getMyReservations').length === 2);
}

// ================= 3. 失敗・503 =================
for (const [label, f] of [['503（MEMBER_KARTE_OFF）', () => ({ success: false, code: 'MEMBER_KARTE_OFF' })], ['通信できない', () => new Error('net')], ['FALLBACK', () => ({ success: false, code: 'FALLBACK' })]]) {
  const w = boot({ bootRes: KON, fetch: f }); await settle();
  ok('3-1 ★' + label + '：ホームには何も足さない（失敗の文もホームに出さない）', !$(w, 's-home').textContent.includes('いまは表示できません') && cur(w) === 's-home');
  tab(w, 'notes').click(); await settle();
  tab(w, 'body').click(); await settle();
  ok('3-2 ★' + label + '：タブも「いまは表示できません」で空のまま', $(w, 'mkBody').textContent.includes('いまは表示できません') && !$(w, 'mkBody').querySelector('svg'));
  ok('3-3 ★' + label + '：GAS へ送らない・取り直さない（c_myKarte は1回）', w.gasScripts.length === 0 && !w.sent.some((p) => /karte/i.test(p.action)) && myKarteCalls(w) === 1, JSON.stringify(w.sent.map((p) => p.action)) + ' gas=' + w.gasScripts.length + ' calls=' + myKarteCalls(w));
}

// ================= 2b. 値が無いとき =================
{
  const EMPTY = { success: true, goal: { targetWeight: null, deadline: null }, body: { latest: null, prev: null, series: [], recent: [], goalLine: null }, training: { sessions: [], best: [] }, notes: [{ date: '2026-11-02', message: null, todo: [], trainerName: 'x' }], contract: null };
  const w = boot({ bootRes: KON, fetch: () => EMPTY, handlers: { line_getMyReservations: { success: true, reservations: [], history: [] } } }); await settle();
  ok('2b-1 予約が無ければ次回のご予約は出さない', $(w, 'homeNext').hidden);
  ok('2b-2 ホームには目標の欄を出さない（目標が無くても）', !$(w, 's-home').textContent.includes('目標はまだ決まっていません'));
  tab(w, 'body').click(); await settle();
  ok('2b-3 体組成：記録なし・目標は未設定の文のまま（リング・期日は出さない）', $(w, 'mkBody').textContent.includes('体組成の記録はまだありません') && $(w, 'mkBody').textContent.includes('目標はまだ決まっていません') && !$(w, 'mkBody').querySelector('svg[aria-label^="目標まで"], .mk-goalrow'));
  tab(w, 'training').click(); await settle();
  ok('2b-4 トレーニング：記録なし', $(w, 'mkBody').textContent.includes('トレーニングの記録はまだありません'));
  tab(w, 'notes').click(); await settle();
  ok('2b-5 指導の履歴：次回までのことは無い・記録なし', $(w, 'mkBody').textContent.includes('次回までのことは、まだありません') && $(w, 'mkBody').textContent.includes('指導の記録はまだありません'));
  tab(w, 'contract').click(); await settle();
  ok('2b-6 ★契約が null なら「担当トレーナーにお尋ねください」', $(w, 'mkBody').textContent.includes('契約の内容は担当トレーナーにお尋ねください'));
}

// ================= 4b. 辞書・見た目 =================
{
  const w = boot(); await settle();
  const I = w.__g.I18N;
  const keys = Object.keys(I.ja).filter((k) => /^mk_/.test(k));
  const miss = [];
  ['en', 'zh', 'zh-Hant'].forEach((l) => keys.forEach((k) => { if (!Object.prototype.hasOwnProperty.call(I[l], k) || !String(I[l][k]).trim()) miss.push(l + ':' + k); }));
  ok('4b-1 ★4言語の辞書が新しい鍵を自分で持つ', keys.length >= 60 && miss.length === 0, keys.length + ' ' + miss.join(' '));
  const usedT = [...new Set([...HTML.matchAll(/t\('(mk_[a-z_]+)'[,)]/g)].map((m) => m[1]))];
  const missT = usedT.filter((k) => !keys.includes(k));
  ok('4b-2 画面で使う mk_ の鍵はすべて辞書にある', missT.length === 0, missT.join(' '));
  ok('4b-3 下のタブは56px・11px（2026-12-01 トレーナーのタブと同じに・17-5）', /\.mk-tab \{[^}]*min-height:56px;[^}]*font-size:11px;/.test(STYLE));
  ok('4b-4 選ぶボタン・見出しのリンクは44px以上', /\.mk-pill \{[^}]*min-height:44px/.test(STYLE) && /\.mk-link \{[^}]*min-height:44px/.test(STYLE));
  ok('4b-5 会員の既定に important を足していない', !/\.mk-[^{]*\{[^}]*!important/.test(STYLE));
  ok('4b-6 予約ページの viewport は変えていない', HTML.includes('<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">'));
  //   ★画面の版は後の変更でも上がる（設計36 で 2026-11-06g）。設計35 の版以降であることだけを見る
  ok('4b-7 版の印を上げた', /var LIFF_BUILD = '2026-(11-(06[f-z]|0[7-9]|[1-3]\d)|1[2-9]-\d\d)/.test(HTML) && /karte\.js\?v=2026-(11-(06[b-z]|0[7-9]|[1-3]\d)|1[2-9]-\d\d)/.test(HTML) && /KARTE_BUILD = '2026-(11-(06[b-z]|0[7-9]|[1-3]\d)|1[2-9]-\d\d)/.test(KSRC));
}

// ================= 6. トレーナー：お客様に見える欄（karte.js だけで動かす） =================
function kboot(responder) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' });
  const w = dom.window; const sent = [];
  w.idToken = 'TOKEN1'; w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m)); w.confirm = () => true;
  w.__karteReload = () => {}; w.liff = { getIDToken: () => w.idToken };
  w.fetch = async (url, opt) => { const b = JSON.parse(opt.body); sent.push(b); const r = await responder(b); return { json: async () => r }; };
  w.eval(KSRC);
  return { w, sent };
}
const TR_HIST = [{ session_id: 'S3', session_date: '2026-11-01', created_at: 300, author_trainer_id: 'T1', rev: 1, sets: [{ exercise: 'スクワット', set_no: 1, weight_kg: 40, reps: 10 }] }];
const kbtn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
const draftOf = (w) => JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1') || 'null');
const pop = () => new Promise((r) => setTimeout(r, 40));
async function openForm(w) {
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  kbtn(root, '＋ 今日の記録').click(); await settle();
  return root;
}
async function withSet(w, root) {
  root.querySelector('button.k-pickgo').click(); await settle();
  kbtn(root, '重量・回数ごと写す').click(); await pop(); await settle();
  // 設計78：✓ はやめた（写したセットは回数があれば保存の対象）
}
function fillMember(w, root, msg, todo, tags) {
  const ta = root.querySelector('textarea[aria-label="お客様へ"]'); ta.value = msg; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  (todo || []).forEach((v, i) => { const x = root.querySelector('input[aria-label="次回までに ' + (i + 1) + 'つ目"]'); x.value = v; x.dispatchEvent(new w.Event('input', { bubbles: true })); });
  (tags || []).forEach((tg) => [...root.querySelectorAll('.k-member .k-pill')].find((b) => b.textContent === tg).click());
}
{
  //   ★古い Worker（版 31）には、トレーニングもお客様の欄も1回も送らない（Codex 関門②：版を上げても保存の経路が見ていなかった）
  const { w, sent } = kboot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 31, sessions: TR_HIST, best: [] } : { success: true, sessionId: 'N1', rev: 1 }));
  let root = await openForm(w);
  await withSet(w, root);
  fillMember(w, root, '古い版', ['歩く'], []);
  kbtn(root, '保存する').click(); await settle();
  ok('6-0a ★版31：セット＋お客様の欄を保存しても k_addTraining を送らない・案内を出す', !sent.some((x) => x.action === 'k_addTraining') && w.alerts.some((m) => m.includes('システムの更新中')), JSON.stringify(w.alerts));
}
{
  const { w, sent } = kboot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 31, sessions: TR_HIST, best: [] } : { success: true, mnoteId: 'M9', rev: 1 }));
  const root = await openForm(w);
  fillMember(w, root, '欄だけ', [], []);
  kbtn(root, '保存する').click(); await settle();
  ok('6-0b ★版31：お客様の欄だけでも k_saveMemberNote を送らない', !sent.some((x) => x.action === 'k_saveMemberNote' || x.action === 'k_addTraining') && w.alerts.some((m) => m.includes('システムの更新中')));
}
{
  let addResp = { success: true, sessionId: 'N1', rev: 1, mnoteId: 'M1', mnoteRev: 1 };
  const { w, sent } = kboot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') return addResp;
    return { success: true };
  });
  let root = await openForm(w);
  const mc = root.querySelector('.k-member'), ic = root.querySelector('.k-internal');
  ok('6-1 ★お客様に見える欄：タブ「お客様へ（見えます）」の中身（aria-label も同じ・設計83）・ネイビーの淡・社内メモは灰で分ける', !!mc && mc.getAttribute('aria-label') === 'お客様へ（見えます）' && root.querySelector('.k-mtab[data-tab="mem"]').textContent.indexOf('お客様へ（見えます）') === 0 && /#edf2fb|237, 242, 251/.test(mc.style.background) && !!ic && /#f0f3f7|240, 243, 247/.test(ic.style.background));
  ok('6-2 お客様へ（400字）・次回までに3行・日のタグ12個', root.querySelector('textarea[aria-label="お客様へ"]').maxLength === 400 && root.querySelectorAll('input[aria-label^="次回までに"]').length === 3 && mc.querySelectorAll('.k-daytags .k-pill').length === 12);
  ok('6-3 押す場所は44px（入力・タグ）', /min-height: ?44px/.test(root.querySelector('input[aria-label^="次回までに"]').style.cssText) && /\.k-pill\{min-height:44px/.test(KSRC));
  //   セットだけ＝member を付けない
  await withSet(w, root);
  kbtn(root, '保存する').click(); await settle();
  let p = sent.filter((x) => x.action === 'k_addTraining').pop();
  ok('6-4 ★お客様の欄が空なら member を送らない（今までと同じ形）', !!p && !('member' in p) && !draftOf(w), JSON.stringify(p));
  //   セット＋お客様の欄
  root = await openForm(w);
  await withSet(w, root);
  fillMember(w, root, '  深くしゃがめていました  ', ['ストレッチ', '', '7000歩'], ['全身', '脚']);
  ok('6-5 書きかけのお客様の欄は下書きに残る', draftOf(w).member.message.includes('深くしゃがめて') && draftOf(w).member.tags.join() === '全身,脚');
  kbtn(root, '保存する').click(); await settle();
  p = sent.filter((x) => x.action === 'k_addTraining').pop();
  eq('6-6 ★k_addTraining の member（前後の空白を落とす・空の行を落とす）', p.member, { message: '深くしゃがめていました', todo: ['ストレッチ', '7000歩'], tags: ['全身', '脚'] });
  ok('6-7 ★成功（mnoteId あり）でセットとお客様の欄を下書きから消す・完了に「お客様に見える欄も保存しました」', !draftOf(w) && root.textContent.includes('お客様に見える欄も保存しました'));
  //   ★Worker の約束（2）：古い Worker は member を黙って捨てる＝mnoteId が無い
  addResp = { success: true, sessionId: 'N2', rev: 1 };
  root = await openForm(w);
  await withSet(w, root);
  fillMember(w, root, '残したい', [], []);
  kbtn(root, '保存する').click(); await settle();
  const d = draftOf(w);
  ok('6-8 ★応答に mnoteId が無い＝「お客様の欄は保存されていません」・欄は下書きに残す・セットは保存済み', w.alerts.some((a) => a.includes('お客様の欄は保存されていません')) && !!d && d.member && d.member.message === '残したい' && d.items.length === 0 && !d.pending && !root.textContent.includes('お客様に見える欄も保存しました'), JSON.stringify(d));
  //   日のタグは6つまで
  root = await openForm(w);
  const pills = [...root.querySelectorAll('.k-member .k-daytags .k-pill')];
  pills.slice(0, 7).forEach((b) => b.click());
  ok('6-9 日のタグは6つまで（7つ目は知らせて選ばない）', root.querySelectorAll('.k-member .k-daytags .k-pill.on').length === 6 && w.alerts.some((a) => a.includes('6つまで')));
  w.KarteUI.close && w.KarteUI.close();
}
{
  //   セット無し・お客様の欄だけ＝k_saveMemberNote（新規・トレーニングなし）。結果が分からなければ同じ送信番号で送り直す
  let resp = { success: false, code: 'BAD_RESPONSE' };
  const { w, sent } = kboot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_saveMemberNote') return resp;
    if (b.action === 'k_addNote') return { success: true, noteId: 'n1', rev: 1 };
    return { success: true };
  });
  try { w.localStorage.removeItem('karte_tr_draft_v1:T1:C1'); } catch (e) {}
  let root = await openForm(w);
  fillMember(w, root, 'お客様だけ', ['歩く'], ['有酸素']);
  const memo = root.querySelector('textarea[aria-label="社内メモ"]'); memo.value = '社内のこと'; memo.dispatchEvent(new w.Event('input', { bubbles: true }));
  kbtn(root, '保存する').click(); await settle(); await pop(); await settle();
  const s1 = sent.filter((x) => x.action === 'k_saveMemberNote');
  ok('6-10 ★セット無しでお客様の欄だけ＝k_saveMemberNote（k_addTraining は送らない）', s1.length === 1 && !sent.some((x) => x.action === 'k_addTraining'));
  const b1 = Object.assign({}, s1[0]); delete b1.idToken; delete b1.clientReqId;
  eq('6-11 ★新規・トレーニングなしの形（最上位に置く・sessionId と mnoteId は送らない）', b1, { action: 'k_saveMemberNote', rev: 0, customerId: 'C1', sessionDate: b1.sessionDate, message: 'お客様だけ', todo: ['歩く'], tags: ['有酸素'] });
  ok('6-12 ★結果が分からない＝送り直しの画面（編集させない・社内メモは下書きに残る）', !!kbtn(root, '同じ内容で送り直す') && root.textContent.includes('お客様に見える欄の保存の結果を確かめられませんでした') && !root.querySelector('textarea[aria-label="お客様へ"]') && draftOf(w).mpending && draftOf(w).memo === '社内のこと');
  resp = { success: true, mnoteId: 'M9', rev: 1 };
  kbtn(root, '同じ内容で送り直す').click(); await settle(); await pop(); await settle();
  const s2 = sent.filter((x) => x.action === 'k_saveMemberNote');
  ok('6-13 ★送り直しは同じ送信番号・同じ中身', s2.length === 2 && s2[0].clientReqId === s2[1].clientReqId && s2[1].message === 'お客様だけ');
  ok('6-14 成功したらお客様の欄を消し、社内メモを続けて送る（成功で下書きを消す）', sent.filter((x) => x.action === 'k_addNote').length === 1 && sent.find((x) => x.action === 'k_addNote').body === '社内のこと' && !draftOf(w) && root.textContent.includes('お客様に見える欄も保存しました') && root.textContent.includes('指導メモも保存しました'), root.textContent.slice(0, 200));
  w.KarteUI.close && w.KarteUI.close();
}
{
  //   トレーニングの結果が分からない：member も控えに入り、送り直しで同じ中身
  let n = 0;
  const { w, sent } = kboot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') return ++n === 1 ? { success: false, code: 'BAD_RESPONSE' } : { success: true, sessionId: 'N1', mnoteId: 'M1', mnoteRev: 1 };
    return { success: true };
  });
  try { w.localStorage.removeItem('karte_tr_draft_v1:T1:C1'); } catch (e) {}
  let root = await openForm(w);
  await withSet(w, root);
  fillMember(w, root, 'いっしょに', [], []);
  kbtn(root, '保存する').click(); await settle(); await pop(); await settle();
  root = w.document.getElementById('karteRoot');
  ok('6-15 ★結果が分からないときもお客様の欄は控えに残り、画面に「一緒に送ります」', draftOf(w).pending.payload.member.message === 'いっしょに' && root.textContent.includes('お客様に見える欄も一緒に送ります'));
  kbtn(root, '同じ内容で送り直す').click(); await settle();
  const s = sent.filter((x) => x.action === 'k_addTraining');
  ok('6-16 送り直しは同じ送信番号・同じ member', s.length === 2 && s[0].clientReqId === s[1].clientReqId && JSON.stringify(s[0].member) === JSON.stringify(s[1].member) && !draftOf(w));
  w.KarteUI.close && w.KarteUI.close();
}

// ================= 7. お客様の見え方（予約ページ＋karte.js を同じ窓で） =================
async function previewEnv(owner, kresp) {
  const w = boot({ bootRes: HOME, fetch: kresp });
  await settle();
  w.__g.state.trainerId = 'T1'; w.__g.state._isOwner = owner; w.__g.state._allTrainers = [{ id: 'T1', name: '一郎' }];
  w.eval(KSRC);
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  const root = w.document.getElementById('karteRoot');
  kbtn(root, 'お客様の見え方').click(); await settle();
  return { w, root };
}
const PREV = Object.assign({}, KARTE, { notes: [
  { date: '2026-11-02', message: null, todo: [], trainerName: '一郎', mnoteId: 'M0', rev: 1, sessionId: 'S9', authorIsMe: true },
  { date: '2026-11-01', message: 'わたしの枚', todo: ['歩く'], trainerName: '一郎', mnoteId: 'M1', rev: 3, sessionId: 'S1', authorIsMe: true, tags: ['全身'] },
  { date: '2026-10-25', message: 'ほかの人の枚', todo: [], trainerName: '二郎', mnoteId: 'M2', rev: 1, sessionId: null, authorIsMe: false }] });
{
  const kfetch = (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C1', name: '会員', trainerId: 'T1' }, assigned: true, consent: { state: 'none' }, profile: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_body') return { success: true, ready: true, rows: [] };
    if (b.action === 'k_memberPreview') return PREV;
    if (b.action === 'k_saveMemberNote') return { success: true, mnoteId: 'M1', rev: 4 };
    if (b.action === 'k_deleteMemberNote') return { success: true, mnoteId: 'M1', deleted: true };
    return { success: true };
  };
  const { w, root } = await previewEnv(false, kfetch);
  const pv = w.fetched.filter((b) => b.action === 'k_memberPreview');
  ok('7-1 ★「お客様の見え方」で k_memberPreview を顧客を指定して読む', pv.length === 1 && pv[0].customerId === 'C1' && root.querySelector('.k-entrytitle').textContent === 'お客様の見え方');
  ok('7-2 ★お客様の見え方の概要もお客様のホームと同じ＝会員カルテの欄を出さず、注記の1行だけ', root.querySelector('.k-mpreview').textContent.trim() === 'お客様の概要には、予約とご利用状況だけが出ます（目標と進み具合は体組成のタブに出ます）。' && !root.querySelector('.k-mpreview .card'), root.querySelector('.k-mpreview').textContent);
  kbtn(root, '指導の履歴').click(); await settle();
  const cards = [...root.querySelectorAll('.k-mpreview .card')];
  const mine = cards.find((c) => c.textContent.includes('わたしの枚')), other = cards.find((c) => c.textContent.includes('ほかの人の枚'));
  ok('7-3 ★直す・消すは書いた本人の枚だけ（トレーナー）', !!kbtn(mine, '直す') && !!kbtn(mine, '消す') && !kbtn(other, '直す') && !kbtn(other, '消す'));
  ok('7-4 タグだけの枚は見え方の画面では出し、お客様には出ないと書く', root.textContent.includes('日のタグだけの枚・お客様の指導の履歴には出ません'));
  ok('7-5 直す・消すは44px・離して置く（消すは右端）', /\.k-btn\.small\{[^}]*min-height:44px/.test(KSRC) && kbtn(mine, '消す').style.marginLeft === 'auto');
  //   消す：確かめてやめたら送らない
  w.confirm = () => false;
  kbtn(mine, '消す').click(); await settle();
  ok('7-6 ★消すは確認を挟む（やめたら送らない）', !w.fetched.some((b) => b.action === 'k_deleteMemberNote'));
  w.confirm = () => true;
  kbtn(mine, '消す').click(); await settle();
  const del = w.fetched.filter((b) => b.action === 'k_deleteMemberNote');
  ok('7-7 消す＝k_deleteMemberNote {mnoteId, rev}', del.length === 1 && del[0].mnoteId === 'M1' && del[0].rev === 3 && !!del[0].clientReqId && w.fetched.filter((b) => b.action === 'k_memberPreview').length === 2);
  //   直す
  kbtn(root, '指導の履歴').click(); await settle();
  const mine2 = [...root.querySelectorAll('.k-mpreview .card')].find((c) => c.textContent.includes('わたしの枚'));
  kbtn(mine2, '直す').click(); await settle();
  const ta = root.querySelector('.k-mpreview textarea[aria-label="お客様へ"]');
  ok('7-8 直すと今の文と次回までにが入った欄になる', !!ta && ta.value === 'わたしの枚' && root.querySelector('.k-mpreview input[aria-label="次回までに 1つ目"]').value === '歩く');
  ta.value = '直した枚'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  kbtn(root, '保存する').click(); await settle();
  const sv = w.fetched.filter((b) => b.action === 'k_saveMemberNote').pop();
  const b2 = Object.assign({}, sv); delete b2.idToken; delete b2.clientReqId;
  eq('7-9 ★編集＝最上位に mnoteId・rev・message・todo（member で包まない・タグは触っていないので送らない）', b2, { action: 'k_saveMemberNote', mnoteId: 'M1', rev: 3, message: '直した枚', todo: ['歩く'] });
  //   全部を空にする編集は画面で止める
  kbtn(root, '指導の履歴').click(); await settle();
  const mine3 = [...root.querySelectorAll('.k-mpreview .card')].find((c) => c.textContent.includes('わたしの枚'));
  kbtn(mine3, '直す').click(); await settle();
  const ta3 = root.querySelector('.k-mpreview textarea[aria-label="お客様へ"]'); ta3.value = ''; ta3.dispatchEvent(new w.Event('input', { bubbles: true }));
  const t3 = root.querySelector('.k-mpreview input[aria-label="次回までに 1つ目"]'); t3.value = ''; t3.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok('7-9b 直す画面は、その枚のタグ（tags）を選んだ状態で出す', [...root.querySelectorAll('.k-mpreview .k-pill.on')].map((b) => b.textContent).includes('全身'));
  [...root.querySelectorAll('.k-mpreview .k-pill.on')].filter((b) => !['概要', '体組成', 'トレーニング', '指導の履歴', '契約'].includes(b.textContent)).forEach((b) => b.click());
  const nSave = w.fetched.filter((b) => b.action === 'k_saveMemberNote').length;
  kbtn(root, '保存する').click(); await settle();
  ok('7-10 ★全部を空にする編集は送らず「消す」を案内', w.fetched.filter((b) => b.action === 'k_saveMemberNote').length === nSave && w.alerts.some((a) => a.includes('「消す」')));
  ok('7-11 ★見え方の画面でも値は文字として', !root.querySelector('img') && !w.pwned);
  w.KarteUI.close && w.KarteUI.close();
}
{
  const { root } = await previewEnv(true, (b) => (b.action === 'k_memberPreview' ? PREV : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : { success: true, ready: true, rows: [] })));
  kbtn(root, '指導の履歴').click(); await settle();
  const other = [...root.querySelectorAll('.k-mpreview .card')].find((c) => c.textContent.includes('ほかの人の枚'));
  ok('7-12 ★オーナーは他の人の枚も直す・消すが出る', !!kbtn(other, '直す') && !!kbtn(other, '消す'));
}
{
  //   ★同じ日に2回トレーニングした枚は、それぞれ自分のタグだけ（日付から推測しない・Codex 関門②）
  const D0 = '2026-11-02';
  const nt = (id, msg, sid, tags) => Object.assign({ date: D0, message: msg, todo: [], trainerName: '一郎', mnoteId: id, rev: 1, sessionId: sid, authorIsMe: true }, tags ? { tags } : {});
  const P2 = Object.assign({}, PREV, { notes: [nt('MA', '朝の枚', 'S1', ['脚']), nt('MB', '夜の枚', 'S2', ['背中']), nt('MC', 'トレーニングなしの枚', null, ['胸']), nt('MD', 'タグ不明の枚', 'S3', null)] });
  const { w, root } = await previewEnv(false, (b) => (b.action === 'k_memberPreview' ? P2 : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : (b.action === 'k_saveMemberNote' ? { success: true, mnoteId: b.mnoteId, rev: 2 } : { success: true, ready: true, rows: [] }))));
  const DAYS = ['全身', '上半身', '下半身', '脚', '尻', '背中', '胸', '肩', '腕', '体幹', '有酸素', 'ストレッチ'];
  const pills = () => [...root.querySelectorAll('.k-mpreview .k-pill')].filter((b) => DAYS.includes(b.textContent));
  const onTags = () => pills().filter((b) => b.classList.contains('on')).map((b) => b.textContent);
  async function openEdit(text) { kbtn(root, '指導の履歴').click(); await settle(); const cd = [...root.querySelectorAll('.k-mpreview .card')].find((c) => c.textContent.includes(text)); kbtn(cd, '直す').click(); await settle(); }
  await openEdit('朝の枚');
  eq('7-12b ★同じ日の1回目の枚は自分のタグだけ', onTags(), ['脚']);
  //   本文だけ直す＝タグは送らない
  const ta = root.querySelector('.k-mpreview textarea[aria-label="お客様へ"]'); ta.value = '朝の枚（直した）'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  kbtn(root, '保存する').click(); await settle();
  const s1 = w.fetched.filter((b) => b.action === 'k_saveMemberNote').pop();
  ok('7-12c 本文だけ直したらタグは送らない', s1 && s1.mnoteId === 'MA' && !('tags' in s1), JSON.stringify(s1));
  await openEdit('夜の枚');
  eq('7-12d ★同じ日の2回目の枚は自分のタグだけ', onTags(), ['背中']);
  pills().find((b) => b.textContent === '胸').click();
  kbtn(root, '保存する').click(); await settle();
  const s2 = w.fetched.filter((b) => b.action === 'k_saveMemberNote').pop();
  eq('7-12e タグを1つ足すと、その枚のタグだけ送る', { id: s2.mnoteId, tags: s2.tags }, { id: 'MB', tags: ['背中', '胸'] });
  await openEdit('トレーニングなしの枚');
  ok('7-12f トレーニングの無い枚はタグを直させない（会員に出ないため）', pills().length === 0);
  await openEdit('タグ不明の枚');
  ok('7-12g ★タグが載っていない枚はタグを直させない（空から作って上書きしない）', pills().length === 0);
  w.KarteUI.close && w.KarteUI.close();
}
{
  //   Worker が全部空の編集を 409（BAD_STATE）で断ったら「消す」を案内（Worker の約束 1）
  const { w, root } = await previewEnv(false, (b) => (b.action === 'k_memberPreview' ? PREV : (b.action === 'k_saveMemberNote' ? { success: false, code: 'BAD_STATE' } : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : { success: true, ready: true, rows: [] }))));
  kbtn(root, '指導の履歴').click(); await settle();
  const mine = [...root.querySelectorAll('.k-mpreview .card')].find((c) => c.textContent.includes('わたしの枚'));
  kbtn(mine, '直す').click(); await settle();
  kbtn(root, '保存する').click(); await settle();
  ok('7-13 ★BAD_STATE（全部空）は「消す」を使うよう案内し、画面は編集のまま', w.alerts.some((a) => a.includes('全部を空にするときは「消す」')) && !!root.querySelector('.k-mpreview textarea[aria-label="お客様へ"]'));
}

// ================= 8b. お客様の見え方の編集中にトークンを取り直しても、同じカードで入力が戻る（2026-11-06 関門② 高1） =================
{
  const b64u = (x) => Buffer.from(x).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const jwt = (ageS) => b64u('{"alg":"ES256"}') + '.' + b64u(JSON.stringify({ sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS })) + '.sig';
  const kfetch = (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C1', name: '会員', trainerId: 'T1' }, assigned: true, consent: { state: 'none' }, profile: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_memberPreview') return PREV;
    if (b.action === 'k_saveMemberNote') return { success: true, mnoteId: 'M1', rev: 4 };
    return { success: true, ready: true, rows: [] };
  };
  const { w, root } = await previewEnv(false, kfetch);
  w.reloaded = 0; w.__karteReload = () => { w.reloaded++; }; w.logouts = 0; w.liff.logout = () => { w.logouts++; };
  const old = jwt(61 * 60); w.liff.getIDToken = () => old;
  kbtn(root, '指導の履歴').click(); await settle();
  kbtn([...root.querySelectorAll('.k-mpreview .card')].find((c) => c.textContent.includes('わたしの枚')), '直す').click(); await settle();
  const ta = root.querySelector('.k-mpreview textarea[aria-label="お客様へ"]'); ta.value = '読み直しの前に直した文'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  const t2 = root.querySelector('.k-mpreview input[aria-label="次回までに 2つ目"]'); t2.value = '水を飲む'; t2.dispatchEvent(new w.Event('input', { bubbles: true }));
  [...root.querySelectorAll('.k-mpreview .k-pill')].find((b) => b.textContent === '脚').click(); await settle();
  const nSave = w.fetched.filter((b) => b.action === 'k_saveMemberNote').length;
  kbtn(root, '保存する').click(); await settle();
  const ss = JSON.parse(w.sessionStorage.getItem('karte_draft_v1') || 'null');
  ok('8b-1 ★古いトークンでは送らず、直していた入力（文・次回までに・触ったタグ・送信番号）を退避して読み直し（アプリの中は logout しない）', w.fetched.filter((b) => b.action === 'k_saveMemberNote').length === nSave && w.reloaded === 1 && w.logouts === 0
     && ss && ss.draft && ss.draft.sub === 'mpreview' && ss.draft.cid === 'C1' && ss.draft.edit.mnoteId === 'M1' && ss.draft.edit.message === '読み直しの前に直した文' && ss.draft.edit.todo[1] === '水を飲む' && ss.draft.edit.tagsTouched === true && !!ss.draft.edit.reqId, JSON.stringify(ss));
  ok('8b-2 ★退避に氏名を残さない', ss && ss.name === '' && !JSON.stringify(ss).includes('会員'), JSON.stringify(ss));
  //   読み直した後（新しいトークン）
  async function after(stash, fetchFn) {
    const w2 = boot({ bootRes: HOME, fetch: fetchFn || kfetch }); await settle();
    for (const [k, v] of Object.entries(stash)) w2.sessionStorage.setItem(k, v);
    w2.__g.state.trainerId = 'T1'; w2.__g.state._isOwner = false; w2.__g.state._allTrainers = [{ id: 'T1', name: '一郎' }];
    w2.eval(KSRC);
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 5));
    return w2;
  }
  const stash = { karte_draft_v1: w.sessionStorage.getItem('karte_draft_v1'), karte_reauth: w.sessionStorage.getItem('karte_reauth') };
  const w2 = await after(stash);
  const r2 = w2.document.getElementById('karteRoot');
  const ta2 = r2 && r2.querySelector('.k-mpreview textarea[aria-label="お客様へ"]');
  ok('8b-3 ★読み直した後、お客様の見え方の同じ枚の編集が開き、入力が戻る', !!ta2 && ta2.value === '読み直しの前に直した文' && r2.querySelector('.k-mpreview input[aria-label="次回までに 2つ目"]').value === '水を飲む'
     && [...r2.querySelectorAll('.k-mpreview .k-pill.on')].map((b) => b.textContent).includes('脚'), r2 ? r2.textContent.slice(0, 200) : 'no root');
  kbtn(r2, '保存する').click(); await settle();
  const sv = w2.fetched.filter((b) => b.action === 'k_saveMemberNote').pop();
  ok('8b-4 保存すると同じ送信番号・戻した中身で送る（タグも）・書けたら印を消す', sv && sv.clientReqId === ss.draft.edit.reqId && sv.message === '読み直しの前に直した文' && Array.isArray(sv.tags) && sv.tags.includes('脚') && !w2.sessionStorage.getItem('karte_reauth'), JSON.stringify(sv));
  //   枚がその間に更新されていた（rev が違う）→ 戻さずに知らせる
  const PREV2 = Object.assign({}, PREV, { notes: PREV.notes.map((n) => (n.mnoteId === 'M1' ? Object.assign({}, n, { rev: 4 }) : n)) });
  const w3 = await after(stash, (b) => (b.action === 'k_memberPreview' ? PREV2 : kfetch(b)));
  const r3 = w3.document.getElementById('karteRoot');
  const ta3 = r3 && r3.querySelector('.k-mpreview textarea[aria-label="お客様へ"]');
  ok('8b-5 ★その間に枚が更新されていたら（rev 違い）古い入力で上書きしない・知らせる', !!ta3 && ta3.value === 'わたしの枚' && w3.alerts.some((a) => a.includes('戻せませんでした')));
  //   顧客が違う退避は戻さない
  const bad = JSON.parse(stash.karte_draft_v1); bad.draft.cid = 'C2';
  const w4 = await after({ karte_draft_v1: JSON.stringify(bad), karte_reauth: stash.karte_reauth });
  const r4 = w4.document.getElementById('karteRoot');
  ok('8b-6 ★退避の顧客と開く顧客が違えば、入力を戻さない', !!r4 && !r4.querySelector('.k-mpreview textarea[aria-label="お客様へ"]'));
}

// ================= 9. 自重（重量0）は「自重」と出す（2026-11-06） =================
{
  const BW = JSON.parse(JSON.stringify(KARTE));
  BW.training = { sessions: [{ date: '2026-11-01', items: [{ exercise: 'ディップス', sets: [{ setNo: 1, weight: 0, reps: 12 }, { setNo: 2, weight: 0, reps: 10 }] }, { exercise: 'チンニング', sets: [{ setNo: 1, weight: 0, reps: 8 }, { setNo: 2, weight: 5, reps: 6 }] }], tags: [] }],
    best: [{ exercise: 'ディップス', weight: 0, reps: 12, date: '2026-11-01' }],
    history: { series: [{ d: '2026-11-01', exercise: 'ディップス', w: 0, r: 12, vol: 0, e1rm: 0 }, { d: '2026-11-01', exercise: 'チンニング', w: 5, r: 6, vol: 30, e1rm: 6 }], from: '2026-11-01', state: 'ok', done: [], parts: {} } };
  for (const [lang, word] of [['ja', '自重'], ['en', 'Bodyweight']]) {
    const w = boot({ bootRes: KON, lang, fetch: () => BW }); await settle();
    tab(w, 'training').click(); await settle();
    const tt = $(w, 'mkBody').textContent;
    ok('9-1 ★会員のトレーニング：重量0は「' + word + '」（前回・混ざるときも）・0kg と出さない（' + lang + '）', tt.includes(word + ' × 12・10') && tt.includes(word + '×8・5kg×6') && !/(^|[^0-9.])0kg/.test(tt), tt.slice(0, 300));   // 0kg の前が数字なら総挙上量（30kg 等・2026-12-08）
    const dip = $(w, 'mkBody').querySelector('.mk-eh .mk-bhrow[data-ex="ディップス"]');
    ok('9-2 自重だけの種目の推移は回数（×12・' + (lang === 'en' ? 'reps (bodyweight)' : '回・自重') + '）・0kg と出さない（設計91）（' + lang + '）', !!dip && dip.textContent.includes('×12') && dip.textContent.includes(lang === 'en' ? 'reps (bodyweight)' : '回・自重') && !/(^|[^0-9.])0kg/.test(dip.textContent), dip && dip.textContent);
  }
}

// ================= 14. 補助・ドロップ・数字の無い種目（設計38 §6-2）。無理やりのセットは応答に無い（Worker の SQL で外す＝I67） =================
{
  //   Worker（lib/member-karte.js）の本物の形：セットは assist を必ず持つ（印なしは null）・drops は見せる段があるときだけ・数字の無い種目は { sets: [], done: true }
  const X = JSON.parse(JSON.stringify(KARTE));
  X.training = { sessions: [
    { date: '2026-10-25', items: [{ exercise: 'スクワット', sets: [{ setNo: 1, weight: 55, reps: 10, assist: null }] }], tags: [] },
    { date: '2026-11-03', items: [
      { exercise: 'ヒップリフト', sets: [{ setNo: 1, weight: 50, reps: 10, assist: 5 }] },
      { exercise: 'フロアアブ', sets: [{ setNo: 1, weight: 10, reps: 10, assist: null, drops: [{ weight: 0, reps: 10, assist: null }] }] },
      { exercise: '腸腰筋ストレッチ', sets: [], done: true },
      { exercise: 'スクワット', sets: [{ setNo: 1, weight: 60, reps: 10, assist: null }] },
      { exercise: 'スクワット', sets: [{ setNo: 1, weight: 50, reps: 8, assist: null }] }], tags: [] }],
    best: [{ exercise: 'スクワット', weight: 60, reps: 10, date: '2026-11-03' }],
    history: { series: [{ d: '2026-10-25', exercise: 'スクワット', w: 55, r: 10, vol: 550, e1rm: 73.3 }, { d: '2026-11-03', exercise: 'スクワット', w: 60, r: 10, vol: 1000, e1rm: 80 },
      { d: '2026-11-03', exercise: 'ヒップリフト', w: 50, r: 10, vol: 500, e1rm: 66.7 }, { d: '2026-11-03', exercise: 'フロアアブ', w: 10, r: 10, vol: 100, e1rm: 13.3 }],
      from: '2026-10-25', state: 'ok', done: [{ d: '2026-11-03', exercise: '腸腰筋ストレッチ' }], parts: {} } };
  const L = { ja: ['+補助5回', 'ドロップ', '実施', '5種目・4セット'], en: ['+5 assisted', 'Drop set', 'Done', '5 exercises · 4 sets'], zh: ['+辅助5次', '递减组', '已完成', '5个动作・4组'], 'zh-Hant': ['+輔助5次', '遞減組', '已完成', '5個動作・4組'] };
  for (const [lang, [as, dr, dn, cnt]] of Object.entries(L)) {
    const w = boot({ bootRes: KON, lang, fetch: () => X }); await settle();
    tab(w, 'training').click(); await settle();
    const body = $(w, 'mkBody');
    const lastCard = body.querySelector('.mk-card');
    const rows = [...lastCard.querySelectorAll('.mk-exrow')];
    const rowOf = (n) => rows.filter((r) => r.firstChild.firstChild.textContent === n);
    const bw = lang === 'en' ? 'Bodyweight' : '自重';
    ok('14-1 ★補助：「50kg×10 ' + as + '」（' + lang + '）', rowOf('ヒップリフト')[0] && rowOf('ヒップリフト')[0].lastChild.textContent === '50kg×10 ' + as, rows.map((r) => r.textContent).join(' | '));
    ok('14-2 ★ドロップ：「10kg×10 → ' + bw + '×10」・その行にだけ「' + dr + '」のチップ（' + lang + '）', rowOf('フロアアブ')[0] && rowOf('フロアアブ')[0].lastChild.textContent === '10kg×10 → ' + bw + '×10' && rowOf('フロアアブ')[0].querySelector('.mk-dropchip').textContent === dr && lastCard.querySelectorAll('.mk-dropchip').length === 1);
    ok('14-3 ★数字の無い種目は名前の右に「' + dn + '」（' + lang + '）', rowOf('腸腰筋ストレッチ')[0] && rowOf('腸腰筋ストレッチ')[0].lastChild.textContent === dn);
    ok('14-4 ★同じ名前の2つの種目は2行（応答の items の順）・mk_counts は種目5（数字の無い種目を含む）・セット4（ドロップは数えない）（' + lang + '）', rowOf('スクワット').length === 2 && rowOf('スクワット')[0].lastChild.textContent === '60kg × 10' && rowOf('スクワット')[1].lastChild.textContent === '50kg × 8' && lastCard.textContent.includes(cnt), lastCard.textContent);
    ok('14-5 値は文字として（要素を作らない）（' + lang + '）', !body.querySelector('img') && !w.pwned);
  }
  //   日別・自己ベスト・推移が同じ集合から作られて一致する（スクワット：日別の最大 60・自己ベスト 60×10・推移 55→60）
  const w = boot({ bootRes: KON, lang: 'ja', fetch: () => X }); await settle();
  tab(w, 'training').click(); await settle();
  const body = $(w, 'mkBody');
  const eh = body.querySelector('.mk-eh');
  const st = eh.querySelector('.mk-bhrow[data-ex="腸腰筋ストレッチ"]');
  ok('14-6 数字の無い種目は推移で「実施のみ・1回」の帯だけ（開くボタンにしない・線なし）（設計91）', !!st && st.classList.contains('shut') && st.textContent.includes('実施のみ・1回') && !st.querySelector('button') && !st.querySelector('svg'), st && st.textContent);
  const sq = eh.querySelector('.mk-bhrow[data-ex="スクワット"]');
  ok('14-7 ★日別・自己ベスト・推移が一致（推移の最新＝60×10・自己ベスト 60×10（11/3）・自己ベストの日に★）', !!sq && sq.textContent.includes('60×10') && sq.textContent.includes('自己ベスト 60×10（11/3）') && !!sq.querySelector('.mk-ehstarpt[data-d="2026-11-03"]'), sq && sq.textContent);
}

// ================= 15. トレーニングのタブは出し、中身は「現在準備中です」（MEMBER_KARTE_TRAINING・2026-12-01 オーナー決定） =================
//   Worker は切替が "on" でなければ training: null を返す（中身は応答に無い）。画面はタブを出し、押すと準備中の1行だけ
{
  const NOTR = Object.assign({}, KARTE, { training: null });
  const w = boot({ bootRes: KON, fetch: () => NOTR }); await settle();
  ok('15-1 ★トレーニングのタブは出る（5つ）', !$(w, 'mkTabs').hidden && ['home', 'body', 'training', 'notes', 'contract'].every((k) => !tab(w, k).hidden));
  tab(w, 'training').click(); await settle();
  const tb = $(w, 'mkBody').textContent.trim();
  ok('15-2 ★training が null なら押すと「現在準備中です」の1行だけ（種目名・説明は出ない）', cur(w) === 's-mk' && tb === '現在準備中です' && !w.document.body.textContent.includes('スクワット') && tab(w, 'training').classList.contains('on'), JSON.stringify(tb));
  ok('15-3 下のタブは列の数を決め打ちしない', /\.mk-tabs \{[^}]*grid-auto-flow:column/.test(STYLE) && !/\.mk-tabs \{[^}]*repeat\(5/.test(STYLE));
  for (const lang of ['en', 'zh', 'tw']) {
    if (!w.__g.I18N[lang]) continue;
    ok('15-4 準備中の文は4言語の辞書が自分で持つ（' + lang + '）', typeof w.__g.I18N[lang].mk_training_soon === 'string' && w.__g.I18N[lang].mk_training_soon !== '');
  }
  ok('15-4b 日本語は「現在準備中です」', w.__g.I18N.ja.mk_training_soon === '現在準備中です');
  tab(w, 'body').click(); await settle();
  ok('15-5 体組成のタブはいつもどおり', cur(w) === 's-mk' && $(w, 'mkBody').textContent.includes('推移'));
  ok('15-6 ★送った要求に training を求める値が無い（中身はサーバーが返さない＝画面からは取れない）', w.fetched.filter((b) => b.action === 'c_myKarte').every((b) => JSON.stringify(Object.keys(b).sort()) === JSON.stringify(['action', 'idToken', 'lang'])));
}
{
  const w = boot({ bootRes: KON }); await settle();
  tab(w, 'training').click(); await settle();
  ok('15-7 training が載っていれば中身を出す（切替が "on" のとき）', $(w, 'mkBody').textContent.includes('前回（11/1）') && !$(w, 'mkBody').textContent.includes('現在準備中です'));
}
{
  const { root } = await previewEnv(false, (b) => (b.action === 'k_memberPreview' ? Object.assign({}, PREV, { training: null }) : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : { success: true, ready: true, rows: [] })));
  const labels = [...root.querySelectorAll('[role="tab"].k-pill')].map((b) => b.textContent);
  ok('15-8 ★お客様の見え方もトレーニングのタブを出す', JSON.stringify(labels) === JSON.stringify(['概要', '体組成', 'トレーニング', '指導の履歴', '契約']), JSON.stringify(labels));
  [...root.querySelectorAll('[role="tab"].k-pill')].find((b) => b.textContent === 'トレーニング').click(); await settle();
  const area = root.querySelector('.k-mpreview').textContent.trim();
  ok('15-9 ★お客様の見え方も「現在準備中です」の1行だけ（お客様の画面と同じ）', area === '現在準備中です', JSON.stringify(area));
}

// ================= 16. 体組成の推移（設計89・案E＋案2・2026-12-07 オーナー決定）＋目標までの進み具合（案B・2026-12-01） =================
//   推移：体重→体脂肪率→骨格筋量を同じ日付で縦に並べる・行の名前（44px のボタン）で畳む・開く・最後の1つは畳めない
//   ★置き換えた検査が守っていたこと（設計89）：期間の起点は最新の測定日（_mkInRange）・実在しない日付を捨てる・値は小数1桁・目標線は体重だけ・極端な値でも要素が増えない／座標が壊れない・値の文字が重ならない・文字は10〜11px・お客様の見え方も同じ部品
const BHrow = (scope, k) => scope.querySelector('.mk-bhrow[data-k="' + k + '"]');
const BHopen = (scope) => [...scope.querySelectorAll('.mk-bhrow:not(.shut)')].map((r) => r.getAttribute('data-k'));
const BHall = (scope) => [...scope.querySelectorAll('.mk-bhrow')].map((r) => r.getAttribute('data-k'));
const BHbtn = (scope, k) => BHrow(scope, k).querySelector('button.mk-bhlab');
const BHval = (scope, k) => { const v = BHrow(scope, k).querySelector('button.mk-bhlab .mk-bhval'); return v ? v.textContent : null; };
const BHpts = (scope, k, src) => BHrow(scope, k).querySelectorAll('.mk-pt' + (src ? '[data-src="' + src + '"]' : '')).length;
const BHlabs = (scope, k) => [...BHrow(scope, k).querySelectorAll('line[data-lab]')].map((x) => ({ d: x.getAttribute('data-lab'), x: Number(x.getAttribute('x1')) }));
const BHbad = (scope) => [...scope.querySelectorAll('.mk-bharea svg *')].some((e) => [...e.attributes].some((a) => /NaN|Infinity/.test(a.value)));
{
  const ymd = (base, k) => { const d = new Date(Date.UTC(2026, 10, 30) + k * 86400000); return d.toISOString().slice(0, 10); };
  const SER = [[-120, 72.4, 29.5, null], [-60, 71.0, 28.4, 24.0], [-20, 69, 27.9, null], [-5, 69.4, 27.6, 24.3], [0, 68.6, 27.2, null]].map(([k, w, f, m]) => ({ date: ymd(0, k), weight: w, fat: f, muscle: m }));
  const mk = (over) => Object.assign({}, KARTE, { training: null, body: Object.assign({ latest: { date: ymd(0, 0), weight: 68.6, fat: 27.2, muscle: null }, prev: { date: ymd(0, -5), weight: 69.4, fat: 27.6, muscle: 24.3 },
    series: SER, recent: SER.slice().reverse(), goalLine: { startDate: ymd(0, -120), endDate: '2027-03-31', startWeight: 72.4, targetWeight: 66 } }, over || {}) });
  const open = async (karte) => { const w = boot({ bootRes: KON, fetch: () => karte }); await settle(); tab(w, 'body').click(); await settle(); return w; };
  const pill = (w, label) => [...$(w, 'mkBody').querySelectorAll('.mk-pill')].find((b) => b.textContent === label);
  const B = (w) => $(w, 'mkBody');

  let w = await open(mk());
  let bt = B(w).textContent;
  ok('16-1 ★目標あり：「目標 66.0kg まで」「あと 2.6kg」・達成%・進み具合のバー・入会から', bt.includes('目標 66.0kg まで') && bt.includes('あと 2.6kg') && bt.includes('59% 達成') && bt.includes('入会から −3.8kg')
     && B(w).querySelector('.mk-gfill').style.width === '59%', bt.slice(0, 200));
  ok('16-2 ★測っていない値は「未測定」（「—」を出さない・単位を付けない）', bt.includes('未測定') && !bt.includes('—') && [...B(w).querySelectorAll('.mk-stat')][2].textContent === '骨格筋量未測定', [...B(w).querySelectorAll('.mk-stat')][2].textContent);
  ok('16-3 ★値は小数1桁でそろえる（69 を 69.0 と出す・グラフの値も）', bt.includes('69.0') && !/(^|[^0-9.])69kg/.test(bt) && B(w).querySelectorAll('svg text.mk-pv').length > 0 && [...B(w).querySelectorAll('svg text.mk-pv')].every((x) => /^\d+\.\d$/.test(x.textContent)));
  ok('16-3b ★3つの行（体重→体脂肪率→骨格筋量）を既定で開く・▾・aria-expanded・指標の切り替えは無い', JSON.stringify(BHall(B(w))) === JSON.stringify(['weight', 'fat', 'muscle']) && JSON.stringify(BHopen(B(w))) === JSON.stringify(['weight', 'fat', 'muscle'])
     && ['weight', 'fat', 'muscle'].every((k) => BHbtn(B(w), k).getAttribute('aria-expanded') === 'true' && BHbtn(B(w), k).querySelector('.mk-bhchev').textContent === '▾') && !pill(w, '体脂肪率') && !pill(w, '体重'), BHall(B(w)));
  ok('16-4 ★期間の切替：既定は3か月（最新の測定日から92日＝120日前の点は入らない）', pill(w, '3か月').classList.contains('on') && BHpts(B(w), 'weight') === 4, String(BHpts(B(w), 'weight')));
  ok('16-4b 行の左：名前・単位・「最新 11/30」・値（出所の分からない値に○●を付けない）', BHval(B(w), 'weight') === '68.6' && BHval(B(w), 'fat') === '27.2' && BHval(B(w), 'muscle') === '24.3' && BHbtn(B(w), 'weight').textContent.includes('最新 11/30') && BHbtn(B(w), 'muscle').textContent.includes('最新 11/25') && BHpts(B(w), 'weight', 'store') + BHpts(B(w), 'weight', 'self') === 0);
  pill(w, '1か月').click(); await settle();
  ok('16-5 1か月＝最新から31日（3点）', pill(w, '1か月').classList.contains('on') && BHpts(B(w), 'weight') === 3, String(BHpts(B(w), 'weight')));
  pill(w, '全期間').click(); await settle();
  const L = BHlabs(B(w), 'weight');
  ok('16-6 全期間＝5点・印字は8回まで・34px 以上・全部の行で同じ日・一番下の日付も同じ日', BHpts(B(w), 'weight') === 5 && L.length >= 1 && L.length <= 8 && L.every((a, i) => L.every((b, j) => i === j || Math.abs(a.x - b.x) >= 34 - 0.15))
     && BHopen(B(w)).every((k) => JSON.stringify(BHlabs(B(w), k).map((l) => l.d)) === JSON.stringify(L.map((l) => l.d))) && B(w).querySelectorAll('.mk-bhdates text.mk-xd').length === L.length, JSON.stringify(L));
  ok('16-6b ★値の印字は印字した日だけ', [...B(w).querySelectorAll('text.mk-pv')].every((x) => L.some((l) => l.d === x.getAttribute('data-d'))));
  ok('16-7 ★目標線（金の点線）は体重の行だけ・注記「体重の金色の点線は目標（66.0kg）」', BHrow(B(w), 'weight').querySelectorAll('line.mk-goalline').length === 1 && B(w).querySelectorAll('line.mk-goalline').length === 1 && B(w).textContent.includes('体重の金色の点線は目標（66.0kg）'));
  ok('16-9 ★グラフの文字は10〜11px・大きい数字は18〜20px', B(w).querySelectorAll('.mk-bharea svg text').length > 0 && [...B(w).querySelectorAll('.mk-bharea svg text')].every((x) => ['10', '11'].includes(x.getAttribute('font-size')))
     && /\.mk-gbig \{[^}]*font-size:(18|19|20)px/.test(STYLE) && /\.mk-statv \{[^}]*font-size:(18|19|20)px/.test(STYLE));
  ok('16-9b ★名前のボタンは44px以上・畳んだ行も44px', /\.mk-bhlab \{[^}]*min-height:44px/.test(STYLE) && /\.mk-bhrow\.shut \{[^}]*min-height:44px/.test(STYLE) && BHbtn(B(w), 'weight').type === 'button');
  BHbtn(B(w), 'weight').click(); await settle();
  ok('16-8 ★体重を畳むと細い帯（名前・最新の値・日付）・▸・目標線と注記は消える・期間はそのまま', BHrow(B(w), 'weight').classList.contains('shut') && BHrow(B(w), 'weight').querySelector('.mk-bhshut').textContent === '68.6 kg最新 11/30'
     && BHbtn(B(w), 'weight').querySelector('.mk-bhchev').textContent === '▸' && BHbtn(B(w), 'weight').getAttribute('aria-expanded') === 'false'
     && !B(w).querySelector('line.mk-goalline') && !B(w).textContent.includes('金色の点線') && pill(w, '全期間').classList.contains('on') && !BHrow(B(w), 'weight').querySelector('svg.mk-bhsvg'), BHrow(B(w), 'weight').textContent);
  pill(w, '3か月').click(); await settle();
  ok('16-8b 期間を替えても畳んだ行はそのまま（開いている間は覚える）', BHrow(B(w), 'weight').classList.contains('shut') && JSON.stringify(BHopen(B(w))) === JSON.stringify(['fat', 'muscle']));
  BHbtn(B(w), 'fat').click(); await settle();
  BHbtn(B(w), 'muscle').click(); await settle();
  ok('16-8c ★最後の1つは畳めない', JSON.stringify(BHopen(B(w))) === JSON.stringify(['muscle']) && BHbtn(B(w), 'muscle').getAttribute('aria-expanded') === 'true', BHopen(B(w)));
  BHbtn(B(w), 'weight').click(); await settle();
  ok('16-8d 畳んだ行を押すと元の位置に開く（並びは固定）', JSON.stringify(BHopen(B(w))) === JSON.stringify(['weight', 'muscle']) && JSON.stringify(BHall(B(w))) === JSON.stringify(['weight', 'fat', 'muscle']));
  tab(w, 'home').click(); await settle(); tab(w, 'body').click(); await settle();
  ok('16-8e タブを替えて戻っても開き方を覚える', JSON.stringify(BHopen(B(w))) === JSON.stringify(['weight', 'muscle']));

  {
    //   関門②：描き直す（期間を替える）たびに前の幅の見張りを外す・同じ箱に生きた見張りは1つだけ
    const w2 = boot({ bootRes: KON, fetch: () => mk() }); await settle();
    const ros = []; w2.ResizeObserver = class { constructor(cb) { this.cb = cb; this.on = false; ros.push(this); } observe() { this.on = true; } disconnect() { this.on = false; } };
    tab(w2, 'body').click(); await settle();
    [...$(w2, 'mkBody').querySelectorAll('.mk-pill')].find((b) => b.textContent === '1か月').click(); await settle();
    [...$(w2, 'mkBody').querySelectorAll('.mk-pill')].find((b) => b.textContent === '全期間').click(); await settle();
    ok('16-20 ★描き直すたびに前の幅の見張りを外す（生きた見張りは1つ）', ros.length === 3 && ros.filter((r) => r.on).length === 1 && ros[2].on, ros.map((r) => r.on).join(','));
  }
  ok('16-1b ★目標までの進み具合の1枚に、ホームにあったリング（%）・いま・目標・期日・あと何日', (() => { const c = B(w).querySelector('.mk-card'); const tx = c.textContent;
    return !!c.querySelector('svg[aria-label="目標まで59%"]') && !!c.querySelector('.mk-goalrow') && tx.includes('いま68.6kg') && tx.includes('目標66.0kg') && tx.includes('期日3/31') && /あと\d+日/.test(tx) && tx.includes('あと 2.6kg') && tx.includes('59% 達成'); })(), B(w).querySelector('.mk-card').textContent);
  w = await open(mk({ prev: { date: ymd(0, -5), weight: 67.9, fat: 27.6, muscle: 24.3 } }));
  ok('16-10 ★体重が目標から離れたら落ち着いた色（mk-away・赤ではない）', B(w).querySelectorAll('.mk-stat .mk-away').length === 1 && B(w).querySelectorAll('.mk-stat .mk-near, .mk-stat .mk-bad').length === 0 && /\.mk-away \{[^}]*color:#8a6f5c/.test(STYLE));

  //   関門③：期間の起点は「どの項目でも最新の測定日」・壊れた日付は捨てる・極端な値でも要素が増えない・距離が同じなら中立
  const fatOld = mk({ series: [{ date: ymd(0, -120), weight: 72.4, fat: 29.5, muscle: null }, { date: ymd(0, -40), weight: 70, fat: 28, muscle: null }, { date: ymd(0, -35), weight: 69.8, fat: 27.8, muscle: null }, { date: ymd(0, 0), weight: 68.6, fat: null, muscle: null }, { date: '2026-02-30', weight: 99, fat: 10, muscle: null }, { date: ymd(0, -1) + 'x', weight: 98, fat: 11, muscle: null }] });
  w = await open(fatOld);
  pill(w, '1か月').click(); await settle();
  ok('16-15 ★期間の起点は最新の測定日（体脂肪率の最後の日ではない）＝1か月に体脂肪率の点は無い・「この期間の記録はありません」「未測定」', BHpts(B(w), 'fat') === 0 && BHrow(B(w), 'fat').textContent.includes('この期間の記録はありません') && BHrow(B(w), 'fat').textContent.includes('未測定') && BHpts(B(w), 'weight') === 1, BHrow(B(w), 'fat').textContent);
  pill(w, '全期間').click(); await settle();
  ok('16-16 ★実在しない日付（2026-02-30）・形の崩れた日付（末尾に文字）の点は捨てる', BHpts(B(w), 'weight') === 4 && BHpts(B(w), 'fat') === 3 && !B(w).textContent.includes('2/30') && !B(w).textContent.includes('99.0') && !B(w).textContent.includes('98.0'), String(BHpts(B(w), 'weight')));
  for (const [tag, a, b] of [['極端な値', 68, 250], ['ありえない大きな値', 1, 1e15], ['同じ値', 70, 70], ['丸めで幅が付かない値', 1e308, 1e308]]) {
    const kx = mk(Object.assign({ series: [{ date: ymd(0, -10), weight: a, fat: null, muscle: null }, { date: ymd(0, 0), weight: b, fat: null, muscle: null }], latest: { date: ymd(0, 0), weight: b, fat: null, muscle: null } }, a === b ? { goalLine: null } : {}));
    if (a === b) kx.goal = { targetWeight: null, deadline: null };   // 同じ値＝目標の値で幅が付かないように目標なしで
    w = await open(kx);
    ok('16-17 ★' + tag + 'でも座標が壊れない（NaN・Infinity なし）・縦の点線は8本まで・目盛りの線は作らない', !BHbad(B(w)) && BHlabs(B(w), 'weight').length <= 8 && (a === 1e308 ? (BHpts(B(w), 'weight') === 0 && BHrow(B(w), 'weight').textContent.includes('この期間の記録はありません')) : BHpts(B(w), 'weight') === 2) && BHrow(B(w), 'weight').querySelectorAll('svg.mk-bhsvg line:not([data-lab]):not(.mk-goalline)').length === 0);
  }
  w = await open(mk({ latest: { date: ymd(0, 0), weight: 67.0, fat: 27.2, muscle: null }, prev: { date: ymd(0, -5), weight: 65.0, fat: 27.6, muscle: 24.3 } }));
  ok('16-18 目標からの距離が同じなら中立（66→ 67.0 と 65.0）', B(w).querySelectorAll('.mk-stat .mk-near, .mk-stat .mk-away').length === 0);
  w = await open(mk({ series: [], recent: [], latest: { date: ymd(0, 0), weight: 68, fat: null, muscle: null } }));
  ok('16-19 推移の記録が1件も無ければ「体組成の記録はまだありません。」（行を出さない）', !B(w).querySelector('.mk-bhrow') && B(w).textContent.includes('体組成の記録はまだありません'));

  const noGoal = mk({ goalLine: null }); noGoal.goal = { targetWeight: null, deadline: null };
  w = await open(noGoal);
  bt = B(w).textContent;
  ok('16-11 ★目標なし：今の文のまま・バー・あと・達成%・目標の線と注記は出さない・前回比は中立', bt.includes('目標はまだ決まっていません') && !B(w).querySelector('.mk-gbar, .mk-gtrack') && !bt.includes('あと') && !bt.includes('% 達成')
     && !B(w).querySelector('line.mk-goalline') && !bt.includes('金色の点線') && B(w).querySelectorAll('.mk-stat .mk-near, .mk-stat .mk-away').length === 0);

  const gain = mk({ latest: { date: ymd(0, 0), weight: 61.2, fat: 20, muscle: 26 }, prev: { date: ymd(0, -5), weight: 60.8, fat: 20, muscle: 26 }, goalLine: { startDate: ymd(0, -120), endDate: '2027-03-31', startWeight: 58.0, targetWeight: 62.0 },
    series: [{ date: ymd(0, -120), weight: 58.0, fat: 21, muscle: 25 }, { date: ymd(0, 0), weight: 61.2, fat: 20, muscle: 26 }] }); gain.goal = { targetWeight: 62, deadline: null };
  w = await open(gain);
  bt = B(w).textContent;
  ok('16-12 増量が目標：増えて近づいたら緑・「あと 0.8kg」', bt.includes('あと 0.8kg') && B(w).querySelectorAll('.mk-stat .mk-near').length === 1);
  const done = mk({ latest: { date: ymd(0, 0), weight: 65.8, fat: 20, muscle: 26 } });
  w = await open(done);
  ok('16-13 目標を越えたら「目標達成」（あと −0.2kg と出さない）', B(w).textContent.includes('目標達成') && !B(w).textContent.includes('あと -') && !B(w).textContent.includes('あと −'));
}
{
  const { root } = await previewEnv(false, (b) => (b.action === 'k_memberPreview' ? PREV : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : { success: true, ready: true, rows: [] })));
  [...root.querySelectorAll('[role="tab"].k-pill')].find((b) => b.textContent === '体組成').click(); await settle();
  const sc = root.querySelector('.k-mpreview');
  ok('16-14 ★お客様の見え方も同じ部品（目標まで・期間の切替・3つの行・畳むボタン・目標線）', root.textContent.includes('目標 66.0kg まで') && [...sc.querySelectorAll('.mk-pill')].some((b) => b.textContent === '3か月')
     && JSON.stringify(BHall(sc)) === JSON.stringify(['weight', 'fat', 'muscle']) && !!BHbtn(sc, 'fat') && sc.querySelectorAll('line.mk-goalline').length === 1);
  BHbtn(sc, 'fat').click(); await settle();
  ok('16-14b お客様の見え方でも名前で畳める', BHrow(sc, 'fat').classList.contains('shut'));
}

// ================= 16b. 体重の出所：店舗／ご自身の2本の線（2026-12-01 オーナー決定・設計89 で体重の行に） =================
{
  const ymd = (k) => new Date(Date.UTC(2026, 10, 30) + k * 86400000).toISOString().slice(0, 10);
  const P = (k, w, st, se, src, f) => ({ date: ymd(k), weight: w, fat: f == null ? null : f, muscle: null, weightSource: src, weightStore: st, weightSelf: se });
  //   店舗の日・ご自身の日・同じ日に両方（-10）
  const SER = [P(-40, 75, 75, null, 'store', 30), P(-35, 74.6, null, 74.6, 'self'), P(-10, 73.8, 73.2, 73.8, 'self', 28.5), P(-3, 72.7, null, 72.7, 'self')];
  const REC = [{ date: ymd(-3), weight: 72.7, fat: null, muscle: null, source: 'self' }, { date: ymd(-10), weight: 73.2, fat: 28.5, muscle: 27.4, source: 'store' },
               { date: ymd(-10), weight: 73.8, fat: null, muscle: null, source: 'self' }, { date: ymd(-35), weight: 74.6, fat: null, muscle: null, source: 'self' }, { date: ymd(-40), weight: 75, fat: 30, muscle: 27, source: 'store' }];
  const mk = (series, recent, latest) => Object.assign({}, KARTE, { training: null, body: { latest: latest || series[series.length - 1], prev: series[series.length - 2] || null, series, recent: recent || [], goalLine: { startDate: ymd(-40), endDate: '2027-03-31', startWeight: 75, targetWeight: 70 } }, goal: { targetWeight: 70, deadline: null } });
  const open = async (karte) => { const w = boot({ bootRes: KON, fetch: () => karte }); await settle(); tab(w, 'body').click(); await settle(); return w; };
  const ln = (w, k) => $(w, 'mkBody').querySelector('.mk-bhrow[data-k="weight"] svg polyline.mk-line-' + k);
  const npts = (p) => (p ? p.getAttribute('points').trim().split(/\s+/).length : 0);
  const legend = (w) => [...$(w, 'mkBody').querySelectorAll('.mk-legend > span')].map((x) => x.textContent);
  const pill = (w, label) => [...$(w, 'mkBody').querySelectorAll('.mk-pill')].find((b) => b.textContent === label);
  const B = (w) => $(w, 'mkBody');

  let w = await open(mk(SER, REC));
  ok('16b-1 ★体重は2本：店舗＝紺の実線（2点・白抜き○）・ご自身＝薄い紺の破線（3点・塗り●・同じ日の両方は別々の点）', npts(ln(w, 'store')) === 2 && npts(ln(w, 'self')) === 3
     && ln(w, 'store').getAttribute('stroke') === '#243b66' && !ln(w, 'store').getAttribute('stroke-dasharray')
     && ln(w, 'self').getAttribute('stroke') === '#8692a6' && !!ln(w, 'self').getAttribute('stroke-dasharray') && !ln(w, 'main')
     && BHpts(B(w), 'weight', 'store') === 2 && [...BHrow(B(w), 'weight').querySelectorAll('.mk-pt[data-src="store"]')].every((m) => m.getAttribute('fill') === '#ffffff')
     && BHpts(B(w), 'weight', 'self') === 3 && [...BHrow(B(w), 'weight').querySelectorAll('.mk-pt[data-src="self"]')].every((m) => m.getAttribute('fill') === '#8692a6'), [npts(ln(w, 'store')), npts(ln(w, 'self'))].join(','));
  ok('16b-2 ★同じ日の店舗とご自身は同じ横位置（横軸は日付）', (() => { const a = ln(w, 'store').getAttribute('points').split(/\s+/)[1].split(',')[0]; const b = ln(w, 'self').getAttribute('points').split(/\s+/)[1].split(',')[0]; return a === b; })());
  ok('16b-3 ★凡例「店舗で測定」（白抜き）「ご自身で記録」（塗り）・目標の線はそのまま', JSON.stringify(legend(w)) === JSON.stringify(['店舗で測定', 'ご自身で記録'])
     && B(w).querySelector('.mk-lg-store .mk-keypt').getAttribute('fill') === '#ffffff' && B(w).querySelector('.mk-lg-self .mk-keypt').getAttribute('fill') === '#8692a6' && !!B(w).querySelector('line.mk-goalline'), JSON.stringify(legend(w)));
  ok('16b-4 ★印字する日は店舗の日を優先（10/26 は 10/21 の店舗に近い＝印字しない）', JSON.stringify([...B(w).querySelectorAll('.mk-bhdates text.mk-xd')].map((x) => x.textContent)) === JSON.stringify(['10/21', '11/20', '11/27']), JSON.stringify([...B(w).querySelectorAll('.mk-bhdates text.mk-xd')].map((x) => x.textContent)));
  ok('16b-5 ★体重の数字は混ぜた最新（72.7）のまま・その下に「ご自身で記録」', [...B(w).querySelectorAll('.mk-stat')][0].textContent.startsWith('体重72.7kgご自身で記録') && B(w).querySelectorAll('.mk-stat .mk-src').length === 1, [...B(w).querySelectorAll('.mk-stat')][0].textContent);
  ok('16b-5b ★体重の行の左は「72.7 ●」（weightSource＝self）・体脂肪率に○●を付けない（出所を Worker が返さない）', BHval(B(w), 'weight') === '72.7 ●' && BHval(B(w), 'fat') === '28.5' && BHpts(B(w), 'fat', 'store') + BHpts(B(w), 'fat', 'self') === 0, BHval(B(w), 'weight') + ' / ' + BHval(B(w), 'fat'));
  const rows = [...B(w).querySelectorAll('.mk-trow:not(.head)')];
  ok('16b-6 ★最近の記録：行ごとに「店舗」「ご自身」の印・同じ日（11/20）は2行', rows.length === 5 && JSON.stringify(rows.map((r) => r.querySelector('.mk-stag') && r.querySelector('.mk-stag').textContent)) === JSON.stringify(['ご自身', '店舗', 'ご自身', 'ご自身', '店舗'])
     && rows.filter((r) => r.firstChild.textContent.startsWith('11/20')).length === 2, rows.map((r) => r.textContent).join(' | '));
  ok('16b-7 体脂肪率の行は1本（出所を分けない）・凡例は体重を開いているときだけ', !!BHrow(B(w), 'fat').querySelector('polyline.mk-line-main') && !BHrow(B(w), 'fat').querySelector('.mk-line-self') && (BHbtn(B(w), 'weight').click(), true) && (await settle(), true) && legend(w).length === 0);

  w = await open(mk(SER.filter((p) => p.weightStore == null).map((p) => Object.assign({}, p, { weightStore: null })), REC.filter((r) => r.source === 'self')));
  ok('16b-8 ★ご自身だけ：破線1本・凡例は「ご自身で記録」だけ', !ln(w, 'store') && npts(ln(w, 'self')) === 2 && JSON.stringify(legend(w)) === JSON.stringify(['ご自身で記録']), JSON.stringify(legend(w)));
  const storeOnly = [P(-40, 75, 75, null, 'store', 30), P(-10, 73.2, 73.2, null, 'store', 28.5)];
  w = await open(mk(storeOnly, [], storeOnly[1]));
  ok('16b-9 ★店舗だけ：実線1本・凡例は「店舗で測定」だけ・体重の下は「店舗で測定」・左は ○', npts(ln(w, 'store')) === 2 && !ln(w, 'self') && JSON.stringify(legend(w)) === JSON.stringify(['店舗で測定']) && B(w).querySelector('.mk-stat .mk-src').textContent === '店舗で測定' && BHval(B(w), 'weight') === '73.2 ○');
  //   期間で片方が消える：1か月にすると店舗の点（-40）が外れる→ご自身だけ
  w = await open(mk([P(-40, 75, 75, null, 'store', 30), P(-20, 74, null, 74, 'self'), P(-3, 72.7, null, 72.7, 'self')], []));
  const before = legend(w).length;
  pill(w, '1か月').click(); await settle();
  ok('16b-10 ★期間で片方の点が無くなれば（1か月で店舗の -40 日が外れる）、その線と凡例も出さない', before === 2 && !ln(w, 'store') && npts(ln(w, 'self')) === 2 && JSON.stringify(legend(w)) === JSON.stringify(['ご自身で記録']), before + ' ' + JSON.stringify(legend(w)));
  ok('16b-11 古い応答（weightStore／weightSelf が無い）は1本・凡例なし・印なし・○●なし', await (async () => { const old = mk(SER.map((p) => ({ date: p.date, weight: p.weight, fat: p.fat, muscle: null })), REC.map((r) => ({ date: r.date, weight: r.weight, fat: r.fat, muscle: r.muscle }))); const w2 = await open(old); return !!ln(w2, 'main') && !ln(w2, 'store') && legend(w2).length === 0 && !w2.document.querySelector('.mk-stag') && !w2.document.querySelector('.mk-src') && BHval($(w2, 'mkBody'), 'weight') === '72.7' && !$(w2, 'mkBody').querySelector('.mk-pt[data-src]'); })());
  w = await open(mk([P(-10, 73, 73, null, 'store'), P(-3, 72.5, 72.5, 72.9, null)], []));
  ok('16b-11b ★出所（weightSource）が分からない点には○●を付けない（値が2つあるだけでは付けない）', BHval(B(w), 'weight') === '72.5', BHval(B(w), 'weight'));
  //   ご自身の最新の値が店舗の最新より少し上（差をずらして試す）：点の上も下も店舗の文字に当たる位置がある＝重ねずに出さない
  const overlaps = [];
  for (let k = 1; k <= 30; k++) {
    const dlt = Math.round(k * 0.05 * 100) / 100;
    w = await open(mk([P(-1, 71, 71, null, 'store'), P(0, 69, 69, Math.round((69 + dlt) * 100) / 100, 'store')], []));
    const pv = [...BHrow(B(w), 'weight').querySelectorAll('text.mk-pv')].map((x) => [Number(x.getAttribute('x')), Number(x.getAttribute('y'))]);
    if (!pv.length || !pv.every((a, i) => pv.every((b, j) => i === j || Math.abs(a[0] - b[0]) >= 30 || Math.abs(a[1] - b[1]) >= 13))) overlaps.push(dlt);
  }
  ok('16b-15 ★値の文字どうしが重ならない（重なる位置にしか置けない値は出さない）', overlaps.length === 0, JSON.stringify(overlaps));
  ok('16b-12 ★4言語の辞書が出所と推移の言葉を持つ', Object.keys(w.__g.I18N).every((l) => ['mk_src_store', 'mk_src_self', 'mk_tag_store', 'mk_tag_self', 'mk_latest_d', 'mk_no_period', 'mk_goal_note', 'mk_hist_aria'].every((k) => typeof w.__g.I18N[l][k] === 'string' && w.__g.I18N[l][k])) && Object.keys(w.__g.I18N).length >= 4, Object.keys(w.__g.I18N).join(','));
  ok('16b-13 版の印を上げた（設計89）', /var LIFF_BUILD = '2026-12-(07[b-z]|0[89][a-z]|[1-3]\d[a-z]) /.test(HTML));
}
{
  const ymd = (k) => new Date(Date.UTC(2026, 10, 30) + k * 86400000).toISOString().slice(0, 10);
  const SER = [{ date: ymd(-10), weight: 73.8, fat: 28.5, muscle: null, weightSource: 'self', weightStore: 73.2, weightSelf: 73.8 }, { date: ymd(-3), weight: 72.7, fat: null, muscle: null, weightSource: 'self', weightStore: null, weightSelf: 72.7 }];
  const P2 = Object.assign({}, PREV, { body: Object.assign({}, PREV.body, { series: SER, latest: SER[1], prev: SER[0], recent: [{ date: ymd(-3), weight: 72.7, fat: null, muscle: null, source: 'self' }] }) });
  const { root } = await previewEnv(false, (b) => (b.action === 'k_memberPreview' ? P2 : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : { success: true, ready: true, rows: [] })));
  [...root.querySelectorAll('[role="tab"].k-pill')].find((b) => b.textContent === '体組成').click(); await settle();
  ok('16b-14 ★お客様の見え方も同じ部品（店舗の点は白抜き）', !!root.querySelector('.k-mpreview .mk-bhrow[data-k="weight"] .mk-pt[data-src="store"][fill="#ffffff"]'));
  ok('16b-14b 同じ（ご自身の線・凡例2つ・最近の記録の印）', !!root.querySelector('.k-mpreview .mk-bhrow[data-k="weight"] polyline.mk-line-self')
     && root.querySelectorAll('.k-mpreview .mk-legend > span').length === 2 && root.querySelector('.k-mpreview .mk-stag').textContent === 'ご自身');
}

// ================= 16L. 除脂肪体重（2026-12-24）：Worker が lbm の鍵を載せたとき（MEMBER_KARTE_LBM が on）だけ・値は Worker の lbm だけ =================
{
  const ymd = (k) => new Date(Date.UTC(2026, 10, 30) + k * 86400000).toISOString().slice(0, 10);
  const P = (k, w, f, lbm, ls) => ({ date: ymd(k), weight: w, fat: f, muscle: null, weightSource: 'self', weightStore: null, weightSelf: w, lbm, lbmSource: ls });
  const SER = [P(-30, 70, 20, 56, 'store'), P(-20, 69, 25, null, null), P(-10, 68.4, 22.5, 53, 'self'), P(-3, 68, null, null, null), P(0, 67, 22, 52.3, 'self')];
  const strip = (r) => { const o = Object.assign({}, r); delete o.lbm; delete o.lbmSource; return o; };
  const mk = (series) => Object.assign({}, KARTE, { training: null, body: { latest: series[series.length - 1], prev: series[series.length - 2], series, recent: [], goalLine: null }, goal: { targetWeight: null, deadline: null } });
  const open = async (karte) => { const w = boot({ bootRes: KON, fetch: () => karte }); await settle(); tab(w, 'body').click(); await settle(); return w; };
  let w = await open(mk(SER));
  const B = $(w, 'mkBody');
  ok('16L-1 ★on：推移に除脂肪体重の行（骨格筋量の下・既定で開く）', JSON.stringify(BHall(B)) === JSON.stringify(['weight', 'fat', 'muscle', 'lbm']) && BHopen(B).indexOf('lbm') >= 0, JSON.stringify(BHall(B)));
  ok('16L-2 ★点は lbm のある日だけ（体重と体脂肪率がある -20 日にも打たない＝画面で計算しない）・最新 52.3', BHpts(B, 'lbm') === 3 && BHval(B, 'lbm') === '52.3', BHpts(B, 'lbm') + ' ' + BHval(B, 'lbm'));
  const stats = [...B.querySelectorAll('.mk-stat')];
  ok('16L-3 ★最新の値の欄：4つ目に除脂肪体重 52.3kg・前回（prev）に lbm が無ければ前回比を出さない（他の項目と同じ）・2列×2段', stats.length === 4 && stats[3].textContent === '除脂肪体重52.3kg' && B.querySelector('.mk-grid3.mk-g4'), stats.map((x) => x.textContent).join(' | '));
  const kP = mk(SER); kP.body.prev = SER[2];
  const wP = await open(kP);
  ok('16L-3b 前回に lbm があれば前回比（53.0 → 52.3 ▼ 0.7）', /^除脂肪体重52\.3kg▼ 0\.7/.test([...$(wP, 'mkBody').querySelectorAll('.mk-stat')][3].textContent), [...$(wP, 'mkBody').querySelectorAll('.mk-stat')][3].textContent);
  ok('16L-4 4言語の辞書に mk_lbm', Object.keys(w.__g.I18N).every((l) => typeof w.__g.I18N[l].mk_lbm === 'string' && w.__g.I18N[l].mk_lbm));
  w = await open(mk(SER.map(strip)));
  const B2 = $(w, 'mkBody');
  ok('16L-5 ★off（lbm の鍵が無い応答）：行も欄も出ない・3列のまま', JSON.stringify(BHall(B2)) === JSON.stringify(['weight', 'fat', 'muscle']) && B2.querySelectorAll('.mk-stat').length === 3 && !B2.querySelector('.mk-g4') && !/除脂肪/.test(B2.textContent), JSON.stringify(BHall(B2)));
  w = await open(mk(SER.map((r) => Object.assign({}, r, { lbm: null, lbmSource: null }))));
  const B3 = $(w, 'mkBody');
  ok('16L-6 on でも材料の無いお客様：欄は「未測定」・行は未測定（推測で埋めない）', [...B3.querySelectorAll('.mk-stat')][3].textContent.indexOf('未測定') >= 0 && BHpts(B3, 'lbm') === 0);
}

// ================= 16d. 推移の文字の大きさ（2026-12-02 不具合2：iPad・PC の「お客様の見え方」で大きすぎた・設計89 で描く幅を中身の幅に） =================
//   jsdom は幅を持たない＝カード（.mk-card）の clientWidth を身代わりで与え、「画面に出る文字の px」＝font-size × 出る幅 ÷ viewBox の幅 を計算して確かめる
//   出る幅＝カードの中身の幅（padding を引く）−左の欄 80px と max-width の小さい方（svg は width:100%）
{
  const ymd = (k) => new Date(Date.UTC(2026, 10, 30) + k * 86400000).toISOString().slice(0, 10);
  const stubW = (w, px) => { w.__cw = px; Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.classList && this.classList.contains('mk-card') ? w.__cw : 0; } }); };
  const measure = (w, scope) => {
    const svgs = [...scope.querySelectorAll('.mk-bharea svg.mk-chart')]; if (!svgs.length) return null;
    const card = scope.querySelector('.mk-bharea').parentElement, cs = w.getComputedStyle(card);
    const inner = w.__cw - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - 80;
    const out = { vbW: [], px: [], inside: true, pv: [] };
    svgs.forEach((svg) => {
      const vbW = Number(svg.getAttribute('viewBox').split(/\s+/)[2]), mx = parseFloat(svg.style.maxWidth) || Infinity;
      const k = Math.min(inner, mx) / vbW; out.vbW.push(vbW);
      [...svg.querySelectorAll('text')].forEach((x) => { out.px.push(Math.round(Number(x.getAttribute('font-size')) * k * 100) / 100); const xx = Number(x.getAttribute('x')); if (!(xx >= 0 && xx <= vbW)) out.inside = false; });
      out.pv.push([...svg.querySelectorAll('text.mk-pv')].map((x) => [Number(x.getAttribute('x')), Number(x.getAttribute('y'))]));
    });
    return out;
  };
  const noOverlap = (pv) => pv.every((a, i) => pv.every((b, j) => i === j || Math.abs(a[0] - b[0]) >= 30 || Math.abs(a[1] - b[1]) >= 13));
  const SER3 = [{ date: ymd(-60), weight: 71.0, fat: 28.4, muscle: 24.0 }, { date: ymd(-5), weight: 69.4, fat: 27.6, muscle: 24.3 }, { date: ymd(0), weight: 68.6, fat: 27.2, muscle: 24.4 }];
  const SER1 = [{ date: ymd(0), weight: 68.6, fat: 27.2, muscle: 24.4 }];
  const SER2L = [{ date: ymd(-20), weight: 70.2, fat: 28, muscle: null, weightSource: 'store', weightStore: 70.2, weightSelf: null }, { date: ymd(-10), weight: 69.9, fat: null, muscle: null, weightSource: 'self', weightStore: null, weightSelf: 69.9 }, { date: ymd(-1), weight: 69.1, fat: 27.5, muscle: null, weightSource: 'store', weightStore: 69.1, weightSelf: 69.3 }];
  const KB = (series) => Object.assign({}, KARTE, { training: null, body: { latest: series[series.length - 1], prev: series[series.length - 2] || null, series, recent: [], goalLine: { startDate: series[0].date, endDate: '2027-03-31', startWeight: 72, targetWeight: 66 } } });
  const cases = [['3点', SER3], ['1点だけ', SER1], ['2本の線', SER2L]];
  {
    const w = boot({ bootRes: KON, fetch: () => KB(SER3) }); await settle(); tab(w, 'body').click(); await settle();
    const vb = [...$(w, 'mkBody').querySelectorAll('.mk-bharea svg.mk-chart')].map((s) => s.getAttribute('viewBox').split(' ')[2]);
    ok('16d-0 幅が測れない（0）ときは 330−80＝250 で描く', vb.length > 0 && vb.every((x) => x === '250'), JSON.stringify(vb));
  }
  //   会員の画面（スマホ 343・398 の中身・#app の上限 480px）とお客様の見え方（iPad 680・PC 1100）：どれも文字は書いたとおりの 10〜11px・描く範囲の中・重ならない
  for (const [label, ser] of cases) {
    for (const cw of [343 + 28, 398 + 28, 480]) {
      const w = boot({ bootRes: KON, fetch: () => KB(ser) }); await settle();
      stubW(w, cw); tab(w, 'body').click(); await settle();
      const m = measure(w, $(w, 'mkBody'));
      ok('16d-1 ★会員の画面（カード ' + cw + 'px・' + label + '）のグラフの文字は 10〜11px・描く範囲の中・重ならない', m && m.px.length > 0 && m.px.every((x) => x >= 10 && x <= 11) && m.inside && m.pv.every(noOverlap), JSON.stringify(m));
    }
    for (const cw of [680, 1100]) {
      const { w, root } = await previewEnv(false, (b) => (b.action === 'k_memberPreview' ? Object.assign({}, PREV, KB(ser), { notes: PREV.notes }) : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : { success: true, ready: true, rows: [] })));
      stubW(w, cw);
      [...root.querySelectorAll('[role="tab"].k-pill')].find((b) => b.textContent === '体組成').click(); await settle();
      const m = measure(w, root.querySelector('.k-mpreview'));
      ok('16d-2 ★お客様の見え方（カード ' + cw + 'px・' + label + '）のグラフの文字は 10〜11px', m && m.px.length > 0 && m.px.every((x) => x >= 10 && x <= 11), JSON.stringify(m && m.px));
      ok('16d-3 ★同じ（' + cw + 'px・' + label + '）：文字は描く範囲の中・値の文字どうしが重ならない', m && m.inside && m.pv.every(noOverlap), JSON.stringify(m && m.pv));
      if (cw === 680) { w.__cw = 1400; const m2 = measure(w, root.querySelector('.k-mpreview')); ok('16d-3b ★描いた後に置く場所が広がっても（680→1400・' + label + '）文字は 11px を越えない（max-width）', m2 && m2.px.every((x) => x <= 11), JSON.stringify(m2 && m2.px)); }
      if (ser === SER2L) ok('16d-4 2本の線も（' + cw + 'px）実線と点の両方を描く', !!root.querySelector('.k-mpreview .mk-bhrow[data-k="weight"] .mk-pt[data-src="store"]') && !!root.querySelector('.k-mpreview .mk-bhrow[data-k="weight"] polyline.mk-line-store'));
    }
  }
  ok('16d-5 ★大きい数字は 19px（体組成の3つの数字・目標までの数字）', /\.mk-statv \{[^}]*font-size:19px/.test(STYLE) && /\.mk-gbig \{[^}]*font-size:19px/.test(STYLE));
}

// ================= 16c. 会員ホームの並びと間隔（2026-12-01 オーナー指示） =================
for (const [label, res] of [['カルテあり', KON], ['カルテなし', HOME]]) {
  const w = boot({ bootRes: res }); await settle();
  const ids = [...$(w, 's-home').children].map((e) => e.id || (e.classList.contains('sect-h') ? 'sect-h' : '')).filter((x) => x && x !== 'opPrevBar');   // 設計105 §4-5 の確かめる間だけの帯は数えない
  eq('16c-1 ★ホームの並び：予約する→次回のご予約→予約の確認・変更→同意→ご利用状況だけ（目標と進み具合は出さない・' + label + '）', ids, ['homeReserve', 'homeNext', 'homeMyRes', 'homeConsent', 'sect-h', 'homeInfo']);
  ok('16c-1b ★ホームに目標と進み具合の欄が無い（' + label + '）', !$(w, 's-home').querySelector('.mk-card:not(#homeNext), .mk-ring, svg[aria-label^="目標まで"]') && !$(w, 's-home').textContent.includes('目標と進み具合'));
  const mt = w.getComputedStyle($(w, 'homeNext')).marginTop;
  ok('16c-2 ★「予約する」と「次回のご予約」の間を空ける（margin-top 12px・' + label + '）', mt === '12px' && !$(w, 'homeNext').hidden, mt);
}

// ================= 17. 指導の履歴も準備中・下のタブの見た目・?tab= で開く（2026-12-01 オーナー決定） =================
{
  const NON = Object.assign({}, KARTE, { training: null, notes: null });
  const w = boot({ bootRes: KON, fetch: () => NON }); await settle();
  const hk = $(w, 's-home').textContent;
  ok('17-1 ★notes が null でも概要に「直近の指導」「目標」の欄は出さない', !hk.includes('目標と進み具合') && !hk.includes('直近の指導') && !hk.includes('指導の履歴へ'), hk);
  tab(w, 'notes').click(); await settle();
  ok('17-2 ★指導の履歴のタブは「現在準備中です」の1行だけ', cur(w) === 's-mk' && $(w, 'mkBody').textContent.trim() === '現在準備中です', $(w, 'mkBody').textContent);
}
{
  const { root } = await previewEnv(false, (b) => (b.action === 'k_memberPreview' ? Object.assign({}, PREV, { training: null, notes: null }) : (b.action === 'k_summary' ? { success: true, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'none' }, profile: null } : { success: true, ready: true, rows: [] })));
  ok('17-3 お客様の見え方の概要にも直近の指導を出さない', !root.querySelector('.k-mpreview').textContent.includes('直近の指導'));
  [...root.querySelectorAll('[role="tab"].k-pill')].find((b) => b.textContent === '指導の履歴').click(); await settle();
  ok('17-4 ★お客様の見え方の指導の履歴も「現在準備中です」の1行だけ', root.querySelector('.k-mpreview').textContent.trim() === '現在準備中です');
}
{
  //   下のタブ：トレーナーのカルテの下のタブ（karte.js の .k-tab）と同じ見た目・同じアイコン
  const rule = (src, sel) => { const m = src.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}')); return m ? m[1].replace(/\s/g, '') : ''; };
  const K = (sel) => { const m = KSRC.match(new RegExp("'#karteRoot " + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "\\{([^}]*)\\}")); return m ? m[1].replace(/\s/g, '') : ''; };
  const decl = (r, k) => { const m = r.match(new RegExp('(?:^|;)' + k + ':([^;]+)')); return m ? m[1] : null; };
  const mt = rule(STYLE, '.mk-tab '), kt = K('.k-tab');
  ok('17-5 ★下のタブの大きさ・文字・並びがトレーナーのタブと同じ', ['min-height', 'padding', 'font-size', 'line-height', 'border-top', 'display', 'flex-direction', 'align-items', 'justify-content', 'gap'].every((k) => decl(mt, k) && decl(mt, k) === decl(kt, k)), mt + ' / ' + kt);
  ok('17-6 ★選択中の表示（色・太さ・上の線）とアイコンの大きさも同じ', decl(rule(STYLE, '.mk-tab.on'), 'font-weight') === decl(K('.k-tab.on'), 'font-weight') && /border-top-color:(var\(--pri\)|#243b66)/.test(rule(STYLE, '.mk-tab.on')) && decl(rule(STYLE, '.mk-tab svg'), 'width') === decl(K('.k-tab svg'), 'width'));
  ok('17-6b ★320px 級ではラベルを折り返す（「トレーニング」が隣へはみ出さない）', /@media \(max-width:360px\)\{[^@]*\.mk-tab-l \{[^}]*white-space:normal;[^}]*overflow-wrap:anywhere/.test(STYLE) && /@media \(max-width:360px\)\{[^@]*body\.mk-on #app \{ padding-bottom:calc\((9\d|1\d\d)px/.test(STYLE)
     && STYLE.indexOf('@media (max-width:360px){ .mk-tab') > STYLE.indexOf('body.mk-on #app { padding-bottom:calc(76px'));   // 後に書く＝狭い端末で勝つ
  const TI = KSRC.match(/var TAB_ICON = (\{[\s\S]*?\n  \});/)[1];
  const icons = (0, eval)('(' + TI + ')');
  const w = boot({ bootRes: KON }); await settle();
  const map = { home: 'summary', body: 'body', training: 'training', notes: 'notes', contract: 'contract' };
  const same = Object.keys(map).every((k) => {
    const svg = tab(w, k).querySelector('svg'); if (!svg) return false;
    const got = [...svg.children].map((c) => [c.tagName.toLowerCase(), Object.fromEntries([...c.attributes].map((x) => [x.name, x.value]))]);
    const want = icons[map[k]].map(([tg, at]) => [tg, Object.fromEntries(Object.entries(at).map(([a, v]) => [a, String(v)]))]);
    return JSON.stringify(got) === JSON.stringify(want);
  });
  ok('17-7 ★アイコンはトレーナーのタブと同じ形（karte.js の TAB_ICON と一致）・ラベルは今の言葉', same && tab(w, 'contract').textContent.trim() === '契約' && tab(w, 'home').textContent.trim() === '概要');
}
for (const [url, want, label] of [
  ['https://reservation.tokowaka-gym.com/liff/?tab=body', 'body', '?tab=body'],
  ['https://reservation.tokowaka-gym.com/liff/?tab=contract', 'contract', '?tab=contract'],
  ['https://reservation.tokowaka-gym.com/liff/?liff.state=%3Ftab%3Dbody', 'body', 'liff.state に包まれたまま（init が戻さなかったとき）'],
  ['https://reservation.tokowaka-gym.com/liff/#body', 'body', '#body（代わり）'],
  ['https://reservation.tokowaka-gym.com/liff/?tab=home', 'home', '?tab=home'],
  ['https://reservation.tokowaka-gym.com/liff/?tab=evil%3Cimg%3E', 'home', '不正な値'],
  ['https://reservation.tokowaka-gym.com/liff/?tab=__proto__', 'home', '__proto__'],
]) {
  const w = boot({ bootRes: KON, url }); await settle();
  const at = cur(w) === 's-home' ? 'home' : (cur(w) === 's-mk' ? w.__g.state.mkTab : cur(w));
  ok('17-8 ★' + label + ' で開くと最初から「' + want + '」', at === want, cur(w) + ' ' + w.__g.state.mkTab);
}
{
  const w = boot({ bootRes: HOME, url: 'https://reservation.tokowaka-gym.com/liff/?tab=body' }); await settle();
  ok('17-9 会員カルテが閉じている（memberKarte が無い）ときは ?tab= を無視して概要', cur(w) === 's-home' && $(w, 'mkTabs').hidden);
  const w2 = boot({ bootRes: KON, url: 'https://reservation.tokowaka-gym.com/liff/?tab=body' }); await settle();
  tab(w2, 'home').click(); await settle();
  w2.__g.loadHome && w2.__g.loadHome(); await settle();
  ok('17-10 ★最初の1回だけ：概要に戻った後・読み直した後はタブへ飛ばない', cur(w2) === 's-home');
}

// ================= 16. トレーナーの文（remark・設計78）。Worker が「切り替えの日時より後に書いた文」だけを載せる =================
{
  const X = JSON.parse(JSON.stringify(KARTE));
  X.training = { sessions: [{ date: '2026-12-05', items: [
      { exercise: 'スクワット', sets: [{ setNo: 1, weight: 60, reps: 10, assist: null, remark: '膝が内に入らないよう<img src=x onerror="window.pwned=1">' }, { setNo: 2, weight: 60, reps: 8, assist: null }] },
      { exercise: 'ベンチプレス', sets: [{ setNo: 1, weight: 40, reps: 10, assist: null, remark: '肩甲骨を寄せて' }] },
      { exercise: 'ストレッチ', sets: [], done: true, remark: '股関節を中心に' },
      { exercise: 'ディップス', sets: [{ setNo: 1, weight: 0, reps: 10, assist: null }] }], tags: [] }], best: [] };
  const L = { ja: '2セット目', en: 'Set 1: ', zh: '第1组：', 'zh-Hant': '第1組：' };
  for (const [lang, head] of Object.entries(L)) {
    const w = boot({ bootRes: KON, lang, fetch: () => X }); await settle();
    tab(w, 'training').click(); await settle();
    const card = $(w, 'mkBody').querySelector('.mk-card');
    const rm = [...card.querySelectorAll('.mk-remark')].map((e) => e.textContent);
    ok('16-1 ★セットが2つ以上の種目は「nセット目：文」、1セット・数字の無い種目は文だけ・文の無い種目は出さない（' + lang + '）', rm.length === 3
       && rm[0].indexOf(lang === 'ja' ? '1セット目：' : head) === 0 && rm[0].endsWith('膝が内に入らないよう<img src=x onerror="window.pwned=1">') && rm[1] === '肩甲骨を寄せて' && rm[2] === '股関節を中心に', JSON.stringify(rm));
    ok('16-2 ★文は文字として（要素を作らない）（' + lang + '）', !card.querySelector('img') && !w.pwned);
    ok('16-3 文は種目の行の下（種目の行の右に混ぜない）（' + lang + '）', [...card.querySelectorAll('.mk-exrow')].every((r) => !r.textContent.includes('肩甲骨')) && card.querySelectorAll('.mk-remark')[1].previousSibling.textContent.indexOf('ベンチプレス') === 0);
  }
  //   remark が無い応答（今の Worker・切り替え前）は今と同じ
  const w0 = boot({ bootRes: KON, lang: 'ja', fetch: () => KARTE }); await settle();
  tab(w0, 'training').click(); await settle();
  ok('16-4 remark が無ければ文の行は1つも出ない', !$(w0, 'mkBody').querySelector('.mk-remark'));
  //   回数の無い値に「—」を出さない（表は回数必須だが、画面は値で決める）
  const Y = JSON.parse(JSON.stringify(KARTE));
  Y.training = { sessions: [{ date: '2026-12-05', items: [{ exercise: 'プランク', sets: [{ setNo: 1, weight: null, reps: null, assist: null }] }, { exercise: 'ケトルベル', sets: [{ setNo: 1, weight: 16, reps: null, assist: null }] }], tags: [] }], best: [] };
  const w1 = boot({ bootRes: KON, lang: 'ja', fetch: () => Y }); await settle();
  tab(w1, 'training').click(); await settle();
  const t1 = $(w1, 'mkBody').querySelector('.mk-card').textContent;
  ok('16-5 ★回数も重さも無い値は「実施」・重さだけは「16kg」・「—」を出さない', !t1.includes('—') && t1.includes('プランク実施') && t1.includes('ケトルベル16kg'), t1);
  for (const lang of ['ja', 'en', 'zh', 'zh-Hant']) {
    const w = boot({ bootRes: KON, lang, fetch: () => KARTE }); await settle();
    ok('16-6 文の頭（nセット目）は4言語の辞書が自分で持つ（' + lang + '）', typeof w.__g.I18N[lang].mk_set_remark === 'string' && /\{n\}/.test(w.__g.I18N[lang].mk_set_remark) && /\{t\}/.test(w.__g.I18N[lang].mk_set_remark));
  }
}

// ================= 17. 担当（2026-12-03 オーナー「記録者の名前を載せて」）：トレーニングの各日に「担当 ◯◯」・ID は無い・お客様の見え方も同じ =================
{
  const Z = JSON.parse(JSON.stringify(KARTE));
  Z.training.sessions[1].trainerName = EVIL + '二郎';   // 11/1（新しい日＝先頭）
  Z.training.sessions[0].trainerName = null;            // 10/25 名簿に無い＝出さない
  const w = boot({ bootRes: KON, lang: 'ja', fetch: () => Z }); await settle();
  tab(w, 'training').click(); await settle();
  const items = [...$(w, 'mkBody').querySelectorAll('.mk-dayitem')];
  const by0 = items[0] && items[0].querySelector('.mk-dayby'), by1 = items[1] && items[1].querySelector('.mk-dayby');
  ok('17-1 ★畳んだ日の行に「担当 ◯◯」（開かなくても見える・文字として）', items.length === 2 && items[0].querySelector('.mk-day').getAttribute('aria-expanded') === 'false'
     && !!by0 && by0.textContent === '担当 ' + EVIL + '二郎' && !items[0].querySelector('img') && !w.pwned, items[0] && items[0].outerHTML.slice(0, 300));
  ok('17-2 ★trainerName が無い日は担当の行を出さない（「不明」を会員に見せない）', items[1] && !by1 && !items[1].textContent.includes('担当'), items[1] && items[1].textContent);
  const w2 = boot({ bootRes: KON, lang: 'en', fetch: () => Z }); await settle();
  tab(w2, 'training').click(); await settle();
  const e0 = w2.document.querySelector('#mkBody .mk-dayitem .mk-dayby');
  ok('17-3 英語は辞書の文（with ◯◯）', !!e0 && e0.textContent === 'with ' + EVIL + '二郎', e0 && e0.textContent);
  //   お客様の見え方（トレーナーの画面）も同じ部品
  const kfetch = (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C1', name: '会員', trainerId: 'T1' }, assigned: true, consent: { state: 'none' }, profile: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_body') return { success: true, ready: true, rows: [] };
    if (b.action === 'k_memberPreview') return Object.assign({}, Z, { notes: [] });
    return { success: true };
  };
  const { root } = await previewEnv(false, kfetch);
  kbtn(root, 'トレーニング').click(); await settle();
  const pb = root.querySelector('.k-mpreview .mk-dayitem .mk-dayby');
  ok('17-4 ★お客様の見え方のトレーニングにも同じ「担当 ◯◯」', !!pb && pb.textContent === '担当 ' + EVIL + '二郎', root.querySelector('.k-mpreview') && root.querySelector('.k-mpreview').textContent.slice(0, 300));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 会員画面 C2（設計35） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
