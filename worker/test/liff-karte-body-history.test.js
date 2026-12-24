// 設計87 カルテの体組成の「推移」を体成分の履歴の形に（案E・2026-12-06 オーナー決定）：本番の liff/karte.js を jsdom で開き、入口（KarteUI.open → 体組成のタブ）から通す
//   実行: node worker/test/liff-karte-body-history.test.js
//   ★この検査が守ること
//     H1 既定の4行（体重・骨格筋量・体脂肪量・体脂肪率）を開く・ウエストは畳む・並びは固定　H2 行の名前で畳む・開く（設計89 案2・畳んだ帯は最新の値と日付・最後の1つは畳めない）
//     H3 印字の間引き（InBody の日を優先・34px 以上・最大8回・漏れなく）　H4 なぞると全部の行が同じ日・記録の無い行は「—」（補間しない）
//     H5 体脂肪量の注記と「・計算」　H6 目標線は体重の行だけ（null・1点では出さない）　H7 ●本人（塗り）／○InBody（白抜き）
//     H8 記録の無い行は「—」と「この期間の記録はありません」　H9 体脂肪量と体脂肪率は色も線も違う　H10 名前のボタンは 44px・チップは無い
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。名前・体の記録はすべて架空

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + String(detail).slice(0, 600) : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 16; i++) await tick(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const FIX = Date.parse('2026-11-30T10:00:00+09:00');
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const md = (d) => { const p = d.split('-'); return (+p[1]) + '/' + (+p[2]); };
const r1 = (x) => Math.round(x * 10) / 10;

// ---------------------------------------------------------------- 架空の記録（Worker の synthesizeBody と同じ形）
const INBODY = ['2026-09-07', '2026-10-05', '2026-11-02', '2026-11-28'];
function makeRows() {
  const out = {};
  INBODY.forEach((d, i) => { const w = 72 - i, pbf = 25 - i * 0.8; out[d] = { d, w, pbf, smm: 29 + i * 0.2, waist: 88 - i, fat: r1(w * pbf / 100), s: { w: 'i', pbf: 'i', smm: 'i', waist: 'i', fat: 'i' } }; });
  let k = 0;
  for (let t = Date.parse('2026-09-03'); t <= Date.parse('2026-11-26'); t += 3 * DAY, k++) {
    const d = iso(t); if (out[d]) continue;
    const r = { d, w: r1(72.5 - k * 0.1), s: { w: 's' } };
    if (k % 2 === 0) { r.pbf = r1(25.5 - k * 0.05); r.s.pbf = 's'; r.fat = r1(r.w * r.pbf / 100); r.s.fat = 's'; }
    out[d] = r;
  }
  out['2026-11-29'] = { d: '2026-11-29', w: 69.0 };   // ★s の無い行（古い形）でも落ちない＝本人の記録として扱う
  return Object.keys(out).sort().map((d) => out[d]);
}
const ROWS = makeRows();
const GOAL = { kind: 'line', points: [{ d: '2026-08-01', v: 73 }, { d: '2027-01-31', v: 66 }] };

function boot(opt) {
  const o = opt || {};
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  const RealDate = w.Date;
  class FDate extends RealDate { constructor(...a) { super(...(a.length ? a : [FIX])); } static now() { return FIX; } }
  w.Date = FDate;
  try { if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: globalThis.crypto, configurable: true }); } catch (e) {}
  if (!w.TextEncoder) w.TextEncoder = TextEncoder;
  if (o.cw) Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return o.cw; } });
  //   SVG の大きさ：viewBox の幅のまま置いた（1px＝1単位）とみなす＝なぞる位置を viewBox の x で渡せる
  w.SVGElement.prototype.getBoundingClientRect = function () { const vb = (this.getAttribute('viewBox') || '0 0 0 0').split(' ').map(Number); return { left: 0, top: 0, width: vb[2], height: vb[3], right: vb[2], bottom: vb[3] }; };
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true;
  w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.fetch = async (url, op) => {
    const body = JSON.parse(op.body);
    let r;
    if (body.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: 'テスト 太郎', trainerId: 'T1' }, profile: { hearing: { purposes: [] } }, consent: { state: 'none' } };
    else if (body.action === 'k_body') r = { success: true, ready: true, rows: o.rows || ROWS, goal: o.goal === undefined ? GOAL : o.goal, raw: [] };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.eval(SRC);
  return w;
}
const R = (w) => w.document.getElementById('karteRoot');
async function openBody(o) { const w = boot(o); w.KarteUI.open('C1', 'テスト 太郎', 'body'); await settle(); return w; }
const rowKeys = (w) => [...R(w).querySelectorAll('.k-bhrow:not(.shut)')].map((x) => x.getAttribute('data-k'));   // 開いた行
const allKeys = (w) => [...R(w).querySelectorAll('.k-bhrow')].map((x) => x.getAttribute('data-k'));
const row = (w, k) => R(w).querySelector('.k-bhrow[data-k="' + k + '"]');
const chip = (w, k) => R(w).querySelector('.k-bhrow[data-k="' + k + '"] button.k-bhlab');   // 設計89：行の名前＝畳む・開くのボタン
const hv = (w, k) => [...row(w, k).querySelector('.k-bhhv').children].map((x) => x.textContent).join(' ');   // 左の列は2行（日付／値）
const labs = (w, k) => [...row(w, k || 'w').querySelectorAll('line[data-lab]')].map((x) => ({ d: x.getAttribute('data-lab'), x: Number(x.getAttribute('x1')) }));
function pointer(w, target, type, clientX, pointerType) {
  const ev = new w.MouseEvent(type, { bubbles: true, clientX: clientX || 0 });
  Object.defineProperty(ev, 'pointerType', { value: pointerType || 'touch' });
  target.dispatchEvent(ev);
}
const since90 = iso(FIX + 9 * 3600000 - 90 * DAY);
const inP = ROWS.filter((r) => r.d >= since90);

// ================================================================ H1 既定の4行と並び
{
  const w = await openBody();
  const card = [...R(w).querySelectorAll('.k-card')].find((c) => c.firstElementChild && c.firstElementChild.textContent === '推移');
  ok('H1a 推移のカードの中に体成分の履歴', !!card && !!card.querySelector('.k-bh'));
  ok('H1b ★既定は 体重→骨格筋量→体脂肪量→体脂肪率', JSON.stringify(rowKeys(w)) === JSON.stringify(['w', 'smm', 'fat', 'pbf']), rowKeys(w));
  ok('H1c ★行は5つ（並びは固定・畳んだ行も残る）', JSON.stringify(allKeys(w)) === JSON.stringify(['w', 'smm', 'fat', 'pbf', 'waist']), allKeys(w));
  ok('H1d ★既定の4つは開いて▾・ウエストは畳んで▸（aria-expanded）', ['w', 'smm', 'fat', 'pbf'].every((k) => chip(w, k).getAttribute('aria-expanded') === 'true' && chip(w, k).querySelector('.k-bhchev').textContent === '▾')
     && chip(w, 'waist').getAttribute('aria-expanded') === 'false' && chip(w, 'waist').querySelector('.k-bhchev').textContent === '▸' && row(w, 'waist').classList.contains('shut'));
  ok('H1h ★畳んだウエストの帯：名前・最新の値と単位・日付だけ（グラフもなぞる場所も無い）', row(w, 'waist').querySelector('.k-bhshut').textContent === '85.0 cm最新 11/28' && !row(w, 'waist').querySelector('svg:not([aria-hidden]), .k-bhcw, .k-bhhv') && row(w, 'waist').textContent.startsWith('ウエスト'), row(w, 'waist').textContent);
  ok('H1i ★チップ（.k-bhchip）は無い', !R(w).querySelector('.k-bhchip, .k-bhchips') && !/k-bhchip/.test(SRC));
  ok('H1e 一番下に日付の行', R(w).querySelectorAll('.k-bhdates text').length === labs(w).length && labs(w).length > 0);
  ok('H1f 各行の左に最新値（体重＝11/29 69.0 ●）', hv(w, 'w') === '最新 11/29 69.0 ●', hv(w, 'w'));
  ok('H1g 骨格筋量の最新は InBody の ○', hv(w, 'smm') === '最新 11/28 29.6 ○', hv(w, 'smm'));
}

// ================================================================ H2 行の名前で畳む・開く（設計89 案2）
{
  const w = await openBody();
  chip(w, 'waist').click();
  ok('H2a ★ウエストを開くと一番下（並びは固定）', JSON.stringify(rowKeys(w)) === JSON.stringify(['w', 'smm', 'fat', 'pbf', 'waist']), rowKeys(w));
  chip(w, 'smm').click();
  ok('H2b ★骨格筋量を畳むと開いた行から外れ、帯で残る（▸）', JSON.stringify(rowKeys(w)) === JSON.stringify(['w', 'fat', 'pbf', 'waist']) && JSON.stringify(allKeys(w)) === JSON.stringify(['w', 'smm', 'fat', 'pbf', 'waist'])
     && row(w, 'smm').querySelector('.k-bhshut').textContent === '29.6 kg最新 11/28' && chip(w, 'smm').getAttribute('aria-expanded') === 'false', rowKeys(w));
  chip(w, 'smm').click();
  ok('H2c 戻すと元の位置（2行目）', JSON.stringify(rowKeys(w)) === JSON.stringify(['w', 'smm', 'fat', 'pbf', 'waist']), rowKeys(w));
  ['w', 'smm', 'fat', 'pbf'].forEach((k) => chip(w, k).click());
  ok('H2d 4つ畳むとウエストだけ開く', JSON.stringify(rowKeys(w)) === JSON.stringify(['waist']), rowKeys(w));
  chip(w, 'waist').click();
  ok('H2e ★最後の1つは畳めない', JSON.stringify(rowKeys(w)) === JSON.stringify(['waist']) && chip(w, 'waist').getAttribute('aria-expanded') === 'true', rowKeys(w));
  ok('H2f 畳んだ行に印字の点線も値も無い（日付・印字は開いた行だけで）', ['w', 'smm', 'fat', 'pbf'].every((k) => !row(w, k).querySelector('line[data-lab], text[data-d]')));
  ['w', 'smm', 'fat', 'pbf'].forEach((k) => chip(w, k).click()); chip(w, 'waist').click();   // 他のテストのために既定へ戻す（開いている間は覚える）
}

// ================================================================ H3 印字の間引き
async function labelCheck(tag, o) {
  const w = await openBody(o);
  const L = labs(w), dates = [...new Set(inP.map((r) => r.d))].sort();
  const pos = {}; L.forEach((l) => { pos[l.d] = l.x; });
  //   全部の日の x：体重の行の点（体重は全部の日にある）から取る
  const wx = [...row(w, 'w').querySelectorAll('[data-src]')].map((m) => Number(m.getAttribute('cx') || 0));
  ok('H3a ' + tag + ' 体重の点の数＝期間の日数', wx.length === dates.length, wx.length + ' vs ' + dates.length);
  ok('H3b ' + tag + ' ★最大8回', L.length >= 1 && L.length <= 8, L.length);
  ok('H3c ' + tag + ' ★印字した日どうしは 34px 以上', L.every((a, i) => L.every((b, j) => i === j || Math.abs(a.x - b.x) >= 34 - 0.15)), JSON.stringify(L));
  const inbodyIn = INBODY.filter((d) => d >= since90);
  if (L.length < 8) {
    ok('H3d ' + tag + ' ★InBody の日は全部印字（28日おき＝十分離れている）', inbodyIn.every((d) => pos[d] != null), JSON.stringify(L));
    ok('H3e ' + tag + ' ★漏れなし：印字していない日は、どれかの印字した日から 34px 未満', dates.every((d, i) => pos[d] != null || L.some((l) => Math.abs(l.x - wx[i]) < 34)), JSON.stringify(L));
  }
  ok('H3f ' + tag + ' ★11/29（本人）は 11/28（InBody）と近い＝InBody を優先して 11/29 は印字しない', pos['2026-11-28'] != null && pos['2026-11-29'] == null, JSON.stringify(L));
  ok('H3g ' + tag + ' 数値の印字は印字した日だけ（全部の行で）', [...R(w).querySelectorAll('.k-bhrow text[data-d]')].every((t) => pos[t.getAttribute('data-d')] != null));
  ok('H3h ' + tag + ' 縦の点線は全部の行で同じ日', rowKeys(w).every((k) => JSON.stringify(labs(w, k).map((l) => l.d)) === JSON.stringify(L.map((l) => l.d))));
  const note = [...R(w).querySelectorAll('.k-bhnote')].map((x) => x.textContent).join('|');
  ok('H3i ' + tag + ' 「数値は n 回分だけ印字（全 m 回）」', note.includes('数値は' + L.length + '回分だけ印字（全' + dates.length + '回）'), note);
  return { w, L };
}
await labelCheck('スマホ幅');
{
  const { L } = await labelCheck('広い幅（1000px）', { cw: 1000 });
  ok('H3j 広い幅では候補が多い＝ちょうど8回で止まる', L.length === 8, L.length);
  const four = INBODY.filter((d) => d >= since90);
  ok('H3k 広い幅でも InBody の日が先に選ばれる', four.every((d) => L.some((l) => l.d === d)), JSON.stringify(L.map((l) => l.d)));
}

// ================================================================ H4 なぞる
{
  const w = await openBody();
  const wrap = row(w, 'fat').querySelector('.k-bhcw');
  const ptsW = [...row(w, 'w').querySelectorAll('[data-src]')];
  const dates = [...new Set(inP.map((r) => r.d))].sort();
  //   InBody の日（全部ある）
  const iI = dates.indexOf('2026-11-02'), xI = Number(ptsW[iI].getAttribute('cx'));
  pointer(w, wrap, 'pointerdown', xI + 1);
  ok('H4a ★InBody の日をなぞると全部の行がその日の値（○）', hv(w, 'w') === '11/2 70.0 ○' && hv(w, 'smm') === '11/2 29.4 ○' && hv(w, 'fat') === '11/2 ' + r1(70 * 23.4 / 100).toFixed(1) + ' ○' && hv(w, 'pbf') === '11/2 23.4 ○', [hv(w, 'w'), hv(w, 'smm'), hv(w, 'fat'), hv(w, 'pbf')].join(' / '));
  ok('H4b 全部の行に縦線', rowKeys(w).every((k) => row(w, k).querySelector('.k-bhhl').getAttribute('opacity') === '0.5'));
  //   本人の体重だけの日
  const dS = dates.find((d) => { const r = inP.find((x) => x.d === d); return r.s && r.s.w === 's' && r.pbf == null; });
  const xS = Number(ptsW[dates.indexOf(dS)].getAttribute('cx'));
  pointer(w, wrap, 'pointermove', xS);
  const rS = inP.find((x) => x.d === dS);
  ok('H4c ★記録の無い行は「—」（間を補間しない）', hv(w, 'w') === md(dS) + ' ' + rS.w.toFixed(1) + ' ●' && hv(w, 'smm') === md(dS) + ' —' && hv(w, 'fat') === md(dS) + ' —' && hv(w, 'pbf') === md(dS) + ' —', [hv(w, 'w'), hv(w, 'smm'), hv(w, 'fat'), hv(w, 'pbf')].join(' / '));
  pointer(w, wrap, 'pointerleave', xS, 'touch');
  ok('H4d 指を離しても値は残る（片手で読める）', hv(w, 'w').startsWith(md(dS) + ' '));
  pointer(w, wrap, 'pointerleave', xS, 'mouse');
  ok('H4e マウスが離れたら最新値に戻る・縦線は消える', hv(w, 'w') === '最新 11/29 69.0 ●' && row(w, 'w').querySelector('.k-bhhl').getAttribute('opacity') === '0');
  pointer(w, wrap, 'pointerdown', xI);
  pointer(w, wrap, 'pointercancel', xI);
  ok('H4f 縦にスクロールした（pointercancel）ら戻る', hv(w, 'w') === '最新 11/29 69.0 ●');
  ok('H4g なぞる場所は縦のスクロールを止めない（touch-action:pan-y）', /\.k-bhcw\{[^}]*touch-action:pan-y/.test(SRC));
}

// ================================================================ H5 体脂肪量の注記
{
  const w = await openBody();
  const note = () => [...R(w).querySelectorAll('.k-bhnote')].map((x) => x.textContent).join('|');
  ok('H5a ★体脂肪量の注記', note().includes('体脂肪量＝体重×体脂肪率（計算値）。体重と体脂肪率が同じ日に両方ある回だけ点を打ちます。'), note());
  ok('H5b 体脂肪量の行の単位に「・計算」', row(w, 'fat').querySelector('.k-bhlab').textContent.includes('kg・計算') && !row(w, 'w').querySelector('.k-bhlab').textContent.includes('計算'));
  const nFat = inP.filter((r) => r.fat != null).length;
  ok('H5c 体脂肪量の点は Worker の fat がある日だけ（画面で計算しない）', row(w, 'fat').querySelectorAll('[data-src]').length === nFat, row(w, 'fat').querySelectorAll('[data-src]').length + ' vs ' + nFat);
  chip(w, 'fat').click();
  ok('H5d 体脂肪量を畳むと注記も消える', !note().includes('計算値'));
  chip(w, 'fat').click();
}

// ================================================================ H6 目標線
{
  const w = await openBody();
  ok('H6a ★目標線は体重の行だけ', row(w, 'w').querySelectorAll('.k-bhgoal').length === 1 && R(w).querySelectorAll('.k-bhgoal').length === 1);
  const pts = row(w, 'w').querySelector('.k-bhgoal').getAttribute('points').split(' ');
  const firstX = Number(pts[0].split(',')[0]), lastX = Number(pts[pts.length - 1].split(',')[0]);
  const lx = labs(w).map((l) => l.x), ptx = [...row(w, 'w').querySelectorAll('[data-src]')].map((m) => Number(m.getAttribute('cx')));
  ok('H6b 目標線は横軸の範囲（測った日の最初〜最後）で切る', Math.abs(firstX - Math.min(...ptx)) < 0.15 && Math.abs(lastX - Math.max(...ptx)) < 0.15, firstX + '..' + lastX + ' vs ' + Math.min(...ptx) + '..' + Math.max(...ptx) + ' ' + lx);
  ok('H6c 凡例に「点線＝体重の目標線」', R(w).querySelector('.k-bh').textContent.includes('点線＝体重の目標線'));
  for (const [tag, goal] of [['null', null], ['期間の外', { kind: 'phases', points: [{ d: '2025-01-01', v: 80 }, { d: '2025-06-01', v: 75 }] }]]) {
    const w2 = await openBody({ goal });
    ok('H6d 目標が' + tag + 'なら線を出さない（1点は Worker の pickGoalLine が返さない＝既存の目標の欄が2点を前提にしている）', R(w2).querySelectorAll('.k-bhgoal').length === 0);
  }
  const w3 = await openBody({ goal: { kind: 'phases', points: [{ d: '2026-09-01', v: 72 }, { d: '2026-10-15', v: 70 }, { d: '2026-12-31', v: 67 }] } });
  const gp = row(w3, 'w').querySelector('.k-bhgoal').getAttribute('points').split(' ');
  ok('H6e 期の線（3点）は範囲の中の折れ点を残す', gp.length === 3, gp.join(' '));
}

// ================================================================ H7 ●○
{
  const w = await openBody();
  const ms = [...row(w, 'w').querySelectorAll('[data-src]')];
  const iCnt = inP.filter((r) => r.s && r.s.w === 'i').length;
  ok('H7a ★InBody の日は白抜き（○）', ms.filter((m) => m.getAttribute('data-src') === 'i').length === iCnt && ms.filter((m) => m.getAttribute('data-src') === 'i').every((m) => m.getAttribute('fill') === '#ffffff'));
  ok('H7b 本人の記録は塗り（●）・s の無い行も本人', ms.filter((m) => m.getAttribute('data-src') === 's').length === ms.length - iCnt && ms.filter((m) => m.getAttribute('data-src') === 's').every((m) => m.getAttribute('fill') !== '#ffffff'));
  ok('H7c 凡例に「● 本人の記録　○ InBody」', R(w).querySelector('.k-bh').textContent.includes('● 本人の記録　○ InBody'));
}

// ================================================================ H8 記録の無い行
{
  const rows = ROWS.map((r) => { const c = JSON.parse(JSON.stringify(r)); delete c.waist; if (c.s) delete c.s.waist; return c; }).concat([]);
  rows.unshift({ d: '2026-06-01', w: 74, waist: 90, s: { w: 'i', waist: 'i' } });   // 期間（3ヶ月）の外にだけウエスト
  const w = await openBody({ rows });
  chip(w, 'waist').click();
  ok('H8a ★記録の無い行の左は「—」', hv(w, 'waist') === '—', hv(w, 'waist'));
  chip(w, 'waist').click();
  ok('H8a2 記録の無い行を畳むと帯は「—」', row(w, 'waist').querySelector('.k-bhshut').textContent === '—', row(w, 'waist').textContent);
  chip(w, 'waist').click();
  ok('H8b 「この期間の記録はありません」', row(w, 'waist').textContent.includes('この期間の記録はありません'));
  ok('H8c 線も点も描かない', row(w, 'waist').querySelectorAll('[data-src], .k-bhline').length === 0);
  const seg = [...R(w).querySelectorAll('.k-bh .k-seg button')].find((b) => b.textContent === '全部');
  seg.click();
  ok('H8d 「全部」にすると6/1 のウエストが出る', hv(w, 'waist') === '最新 6/1 90.0 ○', hv(w, 'waist'));
  chip(w, 'waist').click();
  [...R(w).querySelectorAll('.k-bh .k-seg button')].find((b) => b.textContent === '3ヶ月').click();
  const w0 = await openBody({ rows: [] });
  ok('H8e 記録が1件も無くても落ちない（全部の行が「—」）', rowKeys(w0).length === 4 && rowKeys(w0).every((k) => hv(w0, k) === '—') && row(w0, 'waist').querySelector('.k-bhshut').textContent === '—');
}

// ================================================================ H9 体脂肪量と体脂肪率の見分け
{
  const w = await openBody();
  const lf = row(w, 'fat').querySelector('.k-bhline'), lp = row(w, 'pbf').querySelector('.k-bhline');
  ok('H9a ★線の色が違う', lf.getAttribute('stroke') !== lp.getAttribute('stroke'), lf.getAttribute('stroke') + ' / ' + lp.getAttribute('stroke'));
  ok('H9b ★線の形が違う', lf.getAttribute('stroke-dasharray') !== lp.getAttribute('stroke-dasharray'));
  ok('H9c 点の形が違う（体脂肪量＝多角形・体脂肪率＝四角）', row(w, 'fat').querySelector('[data-src]').tagName === 'polygon' && row(w, 'pbf').querySelector('[data-src]').tagName === 'rect');
}

// ================================================================ H10 片手：名前のボタンの高さ
{
  { const w = await openBody(); ok('H10a ★名前のボタンは 44px 以上（開いた行・畳んだ行・描いた要素の計算した値）・畳んだ帯も 44px', ['w', 'waist'].every((k) => w.getComputedStyle(chip(w, k)).minHeight === '44px' && chip(w, k).tagName === 'BUTTON' && chip(w, k).type === 'button') && w.getComputedStyle(row(w, 'waist')).minHeight === '44px', w.getComputedStyle(chip(w, 'w')).minHeight); }
  { const w = await openBody(); ok('H10c ★左の値は2行（日付／値）＝80px の列に収まる', row(w, 'w').querySelector('.k-bhhv').children.length === 2 && row(w, 'w').querySelector('.k-bhval').textContent === '69.0 ●'); }
  {
    //   右→左のスワイプ（karte.js の onTouchStart/onTouchEnd・history.forward）を、左の値の列と、比べるために履歴の外（見立てのカード）から通す
    const w = await openBody(); let fw = 0; w.history.forward = () => { fw++; };
    const swipeOn = (t) => {
      const st = new w.Event('touchstart', { bubbles: true }); st.touches = [{ clientX: 200, clientY: 300 }]; t.dispatchEvent(st);
      const en = new w.Event('touchend', { bubbles: true }); en.changedTouches = [{ clientX: 60, clientY: 302 }]; t.dispatchEvent(en);
    };
    swipeOn(row(w, 'w').querySelector('.k-bhlab'));
    const onLab = fw;
    swipeOn(R(w).querySelector('.k-bh').closest('.k-card').previousElementSibling || R(w).querySelector('.k-sub'));
    ok('H10d ★履歴の左の列から横になぞっても画面は進まない・戻らない（外では進む＝検査が飾りでない）', onLab === 0 && fw === 1, onLab + ' / ' + fw);
  }
  ok('H10b 期間の切り替えは既存の 44px の k-seg', !!(await openBody()).document.querySelector('.k-bh .k-seg'));
}

// ================================================================ L 除脂肪体重（2026-12-24）：Worker の lbm だけ・値のある日が無ければ行を出さない
{
  const LR = ROWS.map((r) => Object.assign({}, r, { s: Object.assign({}, r.s || {}) }));
  const withL = LR.filter((r) => r.d >= since90 && r.pbf != null).slice(-3);
  withL.forEach((r, i) => { r.lbm = r1(50 + i * 0.4); r.s.lbm = i === 2 ? 'i' : 's'; r.lean = 99.9; });   // lean は別の値＝画面が lean を使えば落ちる
  const last = withL[withL.length - 1];
  const w = await openBody({ rows: LR });
  ok('L1 ★除脂肪体重の行は体脂肪率の下・既定で開く', JSON.stringify(rowKeys(w)) === JSON.stringify(['w', 'smm', 'fat', 'pbf', 'lbm']) && JSON.stringify(allKeys(w)) === JSON.stringify(['w', 'smm', 'fat', 'pbf', 'lbm', 'waist']), allKeys(w));
  ok('L2 ★点は lbm のある日だけ（画面で体重×体脂肪率を計算しない）', row(w, 'lbm').querySelectorAll('[data-src]').length === withL.length, row(w, 'lbm').querySelectorAll('[data-src]').length);
  ok('L3 最新の値と出所（店舗＝○）・名前と「kg・計算」', hv(w, 'lbm') === '最新 ' + md(last.d) + ' ' + last.lbm.toFixed(1) + ' ○' && /除脂肪体重/.test(row(w, 'lbm').textContent) && /kg・計算/.test(row(w, 'lbm').textContent), hv(w, 'lbm'));
  const smallCard = [...R(w).querySelectorAll('.k-grid3 .k-card')].find((c) => c.firstElementChild && c.firstElementChild.textContent === '除脂肪体重');
  ok('L4 ★小さな欄は「除脂肪体重」で lbm の最新（lean ではない）・「除脂肪量」の欄は無い', !!smallCard && smallCard.textContent.indexOf(String(last.lbm) + 'kg') >= 0 && !/99\.9/.test(smallCard.textContent)
     && ![...R(w).querySelectorAll('.k-grid3 .k-card')].some((c) => c.firstElementChild && c.firstElementChild.textContent === '除脂肪量'), smallCard && smallCard.textContent);
  chip(w, 'lbm').click();
  ok('L5 畳める（帯に最新の値）', row(w, 'lbm').classList.contains('shut') && row(w, 'lbm').querySelector('.k-bhshut').textContent === last.lbm.toFixed(1) + ' kg最新 ' + md(last.d), row(w, 'lbm').textContent);
  const w2 = await openBody();   // 既定の ROWS（lbm が無い・w と pbf はある）
  ok('L6 ★lbm の無い応答（古い Worker・材料の無いお客様）は行を出さない', !row(w2, 'lbm') && JSON.stringify(rowKeys(w2)) === JSON.stringify(['w', 'smm', 'fat', 'pbf']));
  const w3 = await openBody({ rows: ROWS.map((r) => Object.assign({}, r, { s: Object.assign({}, r.s || {}) })) });
  ['w', 'smm', 'fat'].forEach((k) => chip(w3, k).click());
  chip(w3, 'pbf').click();
  ok('L7 lbm の行が無いとき、見えている最後の1行は畳めない（隠れた lbm を数えない）', JSON.stringify(rowKeys(w3)) === JSON.stringify(['pbf']), rowKeys(w3));
}

console.log(fail ? `❌ liff-karte-body-history ${fail} 件失敗（${pass} 件は通過）` : `✅ liff-karte-body-history ${pass} 件すべて通った`);
process.exit(fail ? 1 : 0);
