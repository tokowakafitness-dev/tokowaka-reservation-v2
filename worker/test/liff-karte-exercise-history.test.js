// 設計90 種目ごとの推移（1行1種目・3つの値・まとめ・部位の合計）：本番の liff/karte.js を jsdom で開き、入口（KarteUI.open → トレーニングのタブ）から通す・2026-12-07
//   実行: node worker/test/liff-karte-exercise-history.test.js
//   ★この検査が守ること
//     E1 すべて＝全身の合計＋直近の回（最後の日の全 session）の種目だけ　E2 並び（日数→最後の日→名前）　E3 実施のみは線なし・畳んだ帯だけ
//     E4 最大重量：点の上「60×10」・★自己ベストの日　E5 全身の合計（自重・実施のみを入れない・t の書式）
//     E6 推定1RM：点線・単位「kg・推定」・13回以上（e1rm:null）の日は点にしない・推定値だけを印字　E7 総挙上量：t（1t 未満は小数2桁）・部位の合計の行
//     E8 左の自己ベストはどの値でも最大重量の規則　E9 自重は回数・合計に入れない　E10 部位のチップは行った部位だけ・部位不明は「その他」
//     E11 期間　E12 畳む・開く（最後の1行は畳めない）　E13 なぞる（全部の行・記録の無い行は—）　E14 覚える値の壊れ（投げる・変な値）
//     E15 印字は最大8・34px 以上　E16 古い Worker（w の無い点）は読んだ回から「直近N回の中」・無理やり・ドロップ・補助の数え方
//     E17 打ち切りの注記　E18 すべては最大8行まで開く・部位は4
//     E19 総挙上量の書式の境目（310kg・999kg・999.6→1,000kg・5,840kg・12,345kg・t は使わない・千の位にカンマ）＝本番の ehT を取り出して当てる（設計96・2026-12-09）
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。名前・記録はすべて架空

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
const FIX = Date.parse('2026-12-05T10:00:00+09:00');
const MODE_KEY = 'karte_exhist_mode_v1';

// ---------------------------------------------------------------- 架空の記録（Worker の新しい seriesAll の形）
const D1 = '2026-09-01', D2 = '2026-10-01', D3 = '2026-11-10', D4 = '2026-11-25', D5 = '2026-12-03';
const p = (d, exercise, w, r, vol, e1rm) => ({ d, exercise, w, r, vol, e1rm });
const SERIES = [
  p(D1, 'ベンチプレス', 50, 10, 1500, 66.7), p(D3, 'ベンチプレス', 60, 8, 1440, 76), p(D5, 'ベンチプレス', 60, 10, 1800, 80),
  p(D2, 'ダンベルフライ', 10, 12, 240, 14), p(D4, 'ダンベルフライ', 12, 15, 360, null),
  p(D2, 'スクワット', 70, 8, 1680, 88.7), p(D4, 'スクワット', 80, 6, 1440, 96), p(D5, 'スクワット', 80, 8, 1920, 101.3),
  p(D3, '懸垂', 0, 5, 0, 0), p(D5, '懸垂', 0, 7, 0, 0),
  p(D1, 'レッグカール', 30, 12, 360, 42), p(D4, 'ナゾの種目X', 16, 15, 480, null)];
const DONE = [{ d: D3, exercise: 'プランク' }, { d: D5, exercise: 'プランク' }];
const BEST = [{ exercise: 'ベンチプレス', w: 60, r: 10, d: D5 }, { exercise: 'スクワット', w: 80, r: 8, d: D5 }, { exercise: '懸垂', w: 0, r: 7, d: D5 },
  { exercise: 'ダンベルフライ', w: 12, r: 15, d: D4 }, { exercise: 'レッグカール', w: 30, r: 12, d: D1 }, { exercise: 'ナゾの種目X', w: 16, r: 15, d: D4 }];
const AGG = () => ({ success: true, agg: { best: 'ok', series: 'ok', dates: 'ok', months: 'ok', done: 'ok' }, bestAll: BEST, seriesAll: SERIES, seriesFrom: D1, doneAll: DONE, allDates: [], monthsAll: [] });
const set = (sid, ex, no, w, r, x) => Object.assign({ session_id: sid, exercise: ex, set_no: no, weight_kg: w, reps: r, note: null }, x || {});
const LAST = () => ({ session_id: 'S5', session_date: D5, created_at: 500, author_trainer_id: 'T1', rev: 1, sets: [set('S5', 'ベンチプレス', 1, 60, 10), set('S5', 'スクワット', 1, 80, 8)] });

function boot(o) {
  o = o || {};
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  const RealDate = w.Date;
  class FDate extends RealDate { constructor(...a) { super(...(a.length ? a : [FIX])); } static now() { return FIX; } }
  w.Date = FDate;
  try { if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: globalThis.crypto, configurable: true }); } catch (e) {}
  Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 358; } });
  w.SVGElement.prototype.getBoundingClientRect = function () { const vb = (this.getAttribute('viewBox') || '0 0 0 0').split(' ').map(Number); return { left: 0, top: 0, width: vb[2], height: vb[3], right: vb[2], bottom: vb[3] }; };
  if (o.store !== undefined) w.localStorage.setItem(MODE_KEY, o.store);
  if (o.getThrows) { const g = w.Storage.prototype.getItem; w.Storage.prototype.getItem = function (k) { if (k === MODE_KEY) throw new Error('blocked'); return g.call(this, k); }; }
  if (o.setThrows) { const s = w.Storage.prototype.setItem; w.Storage.prototype.setItem = function (k, v) { if (k === MODE_KEY) throw new Error('blocked'); return s.call(this, k, v); }; }
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alert = () => {}; w.confirm = () => true;
  w.__karteReload = () => {};
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.fetch = async (url, op) => {
    const b = JSON.parse(op.body);
    let r;
    if (b.action === 'k_trainingAll') r = o.all === undefined ? AGG() : o.all;
    else if (b.action === 'k_training' && b.cursor) r = o.page || { success: false };
    else if (b.action === 'k_training') r = o.first ||{ success: true, karteSchema: 33, aiDraft: false, trainingEdit: true, sessions: o.sessions || [LAST()], best: [], boundary: '2026-09-01', more: false, older: false };
    else if (b.action === 'k_summary') r = { success: true, karteSchema: 33, customer: { name: 'テスト 太郎', trainerId: 'T1' }, hearing: null, consent: { state: 'agreed' } };
    else if (b.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [], truncated: false };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.eval(SRC);
  return w;
}
const R = (w) => w.document.getElementById('karteRoot');
async function openTab(w) { w.KarteUI.open('C1', 'テスト 太郎', 'training'); await settle(); }
const EH = (w) => R(w).querySelector('.k-eh');
const rows = (w) => [...EH(w).querySelectorAll('.k-bhrow')];
const names = (w) => rows(w).map((r) => r.getAttribute('data-ex'));
const row = (w, n) => rows(w).find((r) => r.getAttribute('data-ex') === n);
const isOpen = (r) => !!r && !r.classList.contains('shut');
const hv = (r) => r.querySelector('.k-bhhv').textContent;
const labs = (r) => Object.fromEntries([...r.querySelectorAll('text.k-ehlab')].map((t) => [t.getAttribute('data-d'), t.textContent]));
const ptDays = (r) => [...r.querySelectorAll('[data-d].k-ehpt, [data-d].k-ehstarpt')].map((x) => x.getAttribute('data-d'));
const unitOf = (r) => r.querySelector('.k-bhlab').children[1].textContent;
async function clickText(w, sel, t) { const b = [...EH(w).querySelectorAll(sel)].find((x) => x.textContent === t); if (b) { b.click(); await settle(); } return !!b; }
const mode = (w, t) => clickText(w, '.k-ehmseg button', t);
const part = (w, t) => clickText(w, '.k-ehpart', t);
const period = (w, t) => clickText(w, '.k-ehseg:not(.k-ehmseg) button', t);

// ================= E1〜E5・E8〜E10 既定（全部・すべて・最大重量） =================
{
  const w = boot(); await openTab(w);
  ok('E0 カードの見出しと値の切り替え（最大重量が既定で on）', !!EH(w) && EH(w).textContent.includes('種目ごとの推移') && EH(w).querySelector('.k-ehmseg button.on').textContent === '最大重量');
  ok('E1 ★すべて＝全身の合計＋直近の回（12/3）の種目だけ（ダンベルフライ・レッグカールは出ない）', JSON.stringify(names(w)) === JSON.stringify(['全身', 'スクワット', 'ベンチプレス', 'プランク', '懸垂']), JSON.stringify(names(w)));
  ok('E1 区切りの見出し「全身（その日の総挙上量）」「直近の回（12/3）の種目」', [...EH(w).querySelectorAll('.k-ehsec')].map((x) => x.textContent).join('|') === '全身（その日の総挙上量）|直近の回（12/3）の種目');
  ok('E2 ★並び：日数（3・3・2・2）→最後の日→名前', names(w).slice(1).join(',') === 'スクワット,ベンチプレス,プランク,懸垂');
  const pl = row(w, 'プランク');
  ok('E3 ★実施のみ：線なし・畳んだ帯「実施のみ・2回」・押せない（ボタンでない）', !isOpen(pl) && pl.textContent.includes('実施のみ・2回') && pl.textContent.includes('最後 12/3') && !pl.querySelector('svg') && !pl.querySelector('button'), pl.outerHTML.slice(0, 300));
  ok('E3 すべては直近の回の種目を全部開く（実施のみは除く）', ['全身', 'スクワット', 'ベンチプレス', '懸垂'].every((n) => isOpen(row(w, n))));
  const bp = row(w, 'ベンチプレス');
  ok('E4 ★最大重量：点の上「60×10」・単位 kg・最新の値', labs(bp)[D5] === '60×10' && labs(bp)[D3] === '60×8' && unitOf(bp) === 'kg' && hv(bp) === '最新 12/360×10', JSON.stringify([labs(bp), unitOf(bp), hv(bp)]));
  ok('E4 ★自己ベストの日（12/3）は★の印・他の日は点', bp.querySelector(`text.k-ehstarpt[data-d="${D5}"]`) && bp.querySelector(`circle.k-ehpt[data-d="${D3}"]`) && !bp.querySelector(`circle.k-ehpt[data-d="${D5}"]`));
  ok('E4 実線（推定ではない）', bp.querySelector('polyline.k-ehline').getAttribute('stroke-dasharray') === 'none');
  const all = row(w, '全身');
  ok('E5 ★全身の合計（12/3）＝ベンチ1800＋スクワット1920＝3,720kg（懸垂・プランクは入らない）・単位「総挙上量・合計」', hv(all) === '最新 12/33,720kg' && unitOf(all) === '総挙上量・合計', hv(all));
  ok('E5 全身の点は日ごとの和（9/1＝ベンチ1500＋レッグカール360＝1,860kg・10/1＝1680＋240＝1,920kg・11/25＝1440＋360＋480＝2,280kg）', (() => { const m = {}; [...all.querySelectorAll('circle.k-ehpt')].forEach((c) => { m[c.getAttribute('data-d')] = 1; }); return Object.keys(m).sort().join(',') === [D1, D2, D3, D4, D5].join(','); })() && all.textContent.includes('最大 3,720kg（12/3）'), all.textContent);
  ok('E8 左の自己ベスト（最大重量の規則・全期間）', bp.querySelector('.k-trbest').textContent === '自己ベスト 60×10（12/3）');
  const pu = row(w, '懸垂');
  ok('E9 ★自重：単位「回・自重」・点の上「×7」・自己ベスト「×7」', unitOf(pu) === '回・自重' && labs(pu)[D5] === '×7' && pu.querySelector('.k-trbest').textContent === '自己ベスト ×7（12/3）', JSON.stringify([unitOf(pu), labs(pu)]));
  ok('E10 ★部位のチップは行った部位だけ（PART_KEYS の順）・部位不明は「その他」', [...EH(w).querySelectorAll('.k-ehpart')].map((x) => x.textContent).join(',') === 'すべて,胸,脚・尻,背中,体幹,その他', [...EH(w).querySelectorAll('.k-ehpart')].map((x) => x.textContent).join(','));
  ok('E10 期間は全部が既定', EH(w).querySelector('.k-ehseg:not(.k-ehmseg) button.on').textContent === '全部');
  ok('E0 凡例は短く（説明は ? に畳む）', EH(w).querySelector('.k-ehlegend').textContent.includes('★ 自己ベストの日') && !!EH(w).querySelector('.k-ehmwrap button.k-q'));
  ok('E0 根に .k-bh（左右スワイプの除外の一覧に入る）', EH(w).classList.contains('k-bh'));
  ok('E0 押せる高さ：行の名前は button.k-bhlab（44px の CSS）', rows(w).filter(isOpen).every((r) => r.querySelector('button.k-bhlab')) && /\.k-bhlab\{[^}]*min-height:44px/.test(SRC) && /\.k-ehseg button\{[^}]*min-height:44px/.test(SRC));

  // ---- E6 推定1RM
  await mode(w, '推定1RM');
  const bp2 = row(w, 'ベンチプレス');
  ok('E6 ★推定1RM：単位「kg・推定」・点線・点の上は推定値だけ（80）', unitOf(bp2) === 'kg・推定' && bp2.querySelector('polyline.k-ehline').getAttribute('stroke-dasharray') === '4 3' && labs(bp2)[D5] === '80' && !bp2.querySelector('text.k-ehstarpt'), JSON.stringify([unitOf(bp2), labs(bp2)]));
  ok('E6 値は端末に覚える', w.localStorage.getItem(MODE_KEY) === 'b');
  ok('E8 ★推定1RM でも左の自己ベストは最大重量の規則', bp2.querySelector('.k-trbest').textContent === '自己ベスト 60×10（12/3）');
  ok('E6 全身の合計はどの値でも出る', isOpen(row(w, '全身')) && hv(row(w, '全身')).endsWith('3,720kg'));
  await part(w, '胸');
  const df = row(w, 'ダンベルフライ');
  ok('E6 ★13回以上（e1rm:null）の日は点にしない（ダンベルフライ 11/25 が抜ける）', JSON.stringify(ptDays(df)) === JSON.stringify([D2]), JSON.stringify(ptDays(df)));
  ok('E10 部位（胸・推定1RM）：その部位の全種目・合計の行は出ない（総挙上量のときだけ）', JSON.stringify(names(w)) === JSON.stringify(['ベンチプレス', 'ダンベルフライ']), JSON.stringify(names(w)));

  // ---- E7 総挙上量
  await mode(w, '総挙上量');
  ok('E7 ★総挙上量・部位（胸）：先頭に「胸」の合計の行・区切り「その日の合計」「種目ごと」', JSON.stringify(names(w)) === JSON.stringify(['胸', 'ベンチプレス', 'ダンベルフライ']) && [...EH(w).querySelectorAll('.k-ehsec')].map((x) => x.textContent).join('|') === 'その日の合計|種目ごと', JSON.stringify(names(w)));
  const df3 = row(w, 'ダンベルフライ');
  ok('E7 ★1,000kg 未満は kg の整数（240kg・360kg）・単位「総挙上量」', labs(df3)[D2] === '240kg' && hv(df3) === '最新 11/25360kg' && unitOf(df3) === '総挙上量', JSON.stringify(labs(df3)));
  ok('E7 胸の合計（12/3）＝1,800kg（ベンチだけ）', hv(row(w, '胸')) === '最新 12/31,800kg', hv(row(w, '胸')));
  //   設計96：5桁＋kg の印字が描く幅の中（左右とも切れない）＝置き場所の関数が画面の配線に入っている
  const inBox = (scope, sel) => [...scope.querySelectorAll(sel)].every((t) => { const vb = t.ownerSVGElement.getAttribute('viewBox').split(' ').map(Number), x = Number(t.getAttribute('x')), wd = [...t.textContent].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 10 : 6.2), 0); return x - wd / 2 >= 0 && x + wd / 2 <= vb[2]; });
  ok('E7 ★設計96：点の上の数字（1,800kg 等）は描く幅の中・左右の端で切れない', EH(w).querySelectorAll('text.k-ehlab').length > 0 && inBox(EH(w), 'text.k-ehlab'), [...EH(w).querySelectorAll('text.k-ehlab')].map((t) => t.getAttribute('x') + ':' + t.textContent).join(' '));
  ok('E8 ★総挙上量でも左の自己ベストは最大重量の規則', row(w, 'ベンチプレス').querySelector('.k-trbest').textContent === '自己ベスト 60×10（12/3）');
  await part(w, '背中');
  ok('E9 ★自重だけの部位（背中）：合計の行は出ない・懸垂は総挙上量でも回数', JSON.stringify(names(w)) === JSON.stringify(['懸垂']) && labs(row(w, '懸垂'))[D5] === '×7' && unitOf(row(w, '懸垂')) === '回・自重', JSON.stringify(names(w)));
  ok('E12 ★最後の1行は畳めない', (() => { const r = row(w, '懸垂'); r.querySelector('button.k-bhlab').click(); return true; })());
  await settle();
  ok('E12 ★最後の1行は畳めない（押しても開いたまま）', isOpen(row(w, '懸垂')));
  await part(w, 'その他');
  ok('E10 部位不明の種目は「その他」に入る', JSON.stringify(names(w)) === JSON.stringify(['その他', 'ナゾの種目X']), JSON.stringify(names(w)));

  // ---- E12 畳む・開く・E13 なぞる・E11 期間
  await mode(w, '最大重量');
  await part(w, 'すべて');
  ok('E12 部位を替えたら既定の開き方に戻る（すべて＝直近の回を全部開く）', ['全身', 'スクワット', 'ベンチプレス', '懸垂'].every((n) => isOpen(row(w, n))));
  row(w, 'スクワット').querySelector('button.k-bhlab').click(); await settle();
  const sq = row(w, 'スクワット');
  ok('E12 ★名前を押すと畳む：帯に最新の値・最新の日・★自己ベスト・aria-expanded=false', !isOpen(sq) && sq.querySelector('button.k-bhlab').getAttribute('aria-expanded') === 'false' && sq.textContent.includes('80×8') && sq.textContent.includes('最新 12/3') && sq.textContent.includes('★80×8'), sq.textContent);
  sq.querySelector('button.k-bhlab').click(); await settle();
  ok('E12 もう一度押すと開く', isOpen(row(w, 'スクワット')));
  const wrap = row(w, 'ベンチプレス').querySelector('.k-bhcw');
  const svg = wrap.querySelector('svg');
  //   なぞる：11/10 の点の x を読んで、そこを押す
  const x3 = Number(row(w, 'ベンチプレス').querySelector(`circle.k-ehpt[data-d="${D3}"]`).getAttribute('cx'));
  const ev = new w.Event('pointerdown'); ev.clientX = x3; ev.pointerType = 'touch'; wrap.dispatchEvent(ev); await settle();
  ok('E13 ★なぞると全部の開いた行に同じ日・記録の無い行は「—」（補間しない）', hv(row(w, 'ベンチプレス')) === '11/1060×8' && hv(row(w, 'スクワット')) === '11/10—' && hv(row(w, '懸垂')) === '11/10×5' && hv(row(w, '全身')) === '11/101,440kg',
     JSON.stringify(['ベンチプレス', 'スクワット', '懸垂', '全身'].map((n) => hv(row(w, n)))));
  ok('E13 縦線が出る', svg.querySelector('line.k-bhhl').getAttribute('opacity') === '0.5');
  await period(w, '1ヶ月');
  ok('E11 ★1ヶ月（11/5 以後）：レッグカールの日が外れ、ベンチの点は 11/10・12/3 だけ', JSON.stringify(ptDays(row(w, 'ベンチプレス'))) === JSON.stringify([D3, D5]), JSON.stringify(ptDays(row(w, 'ベンチプレス'))));
  ok('E11 印字した日はどの行でも同じ', JSON.stringify(Object.keys(labs(row(w, 'ベンチプレス'))).filter((d) => ptDays(row(w, '全身')).includes(d))) === JSON.stringify(Object.keys(labs(row(w, 'ベンチプレス')))));
}

// ================= E14 覚える値の壊れ =================
{
  const a = boot({ store: 'c' }); await openTab(a);
  ok('E14 覚えた値（総挙上量）で開く', EH(a).querySelector('.k-ehmseg button.on').textContent === '総挙上量' && unitOf(row(a, 'ベンチプレス')) === '総挙上量');
  const b = boot({ store: 'zzz' }); await openTab(b);
  ok('E14 ★知らない値は最大重量', EH(b).querySelector('.k-ehmseg button.on').textContent === '最大重量');
  const c = boot({ getThrows: true }); await openTab(c);
  ok('E14 ★読むと投げる端末でも最大重量で描く（落ちない）', !!EH(c) && EH(c).querySelector('.k-ehmseg button.on').textContent === '最大重量' && rows(c).length === 5);
  const d = boot({ setThrows: true }); await openTab(d);
  await mode(d, '推定1RM');
  ok('E14 ★書くと投げる端末でも切り替わる', EH(d).querySelector('.k-ehmseg button.on').textContent === '推定1RM' && unitOf(row(d, 'ベンチプレス')) === 'kg・推定');
}

// ================= E15 印字は最大8・34px 以上 =================
{
  const many = []; for (let i = 0; i < 40; i++) { const d = new Date(Date.parse('2026-06-01') + i * 4 * 86400000).toISOString().slice(0, 10); many.push(p(d, 'ベンチプレス', 40 + i, 10, (40 + i) * 10, null)); }
  const last = many[many.length - 1].d;
  const w = boot({ all: Object.assign(AGG(), { seriesAll: many, doneAll: [], bestAll: [{ exercise: 'ベンチプレス', w: 79, r: 10, d: last }] }) }); await openTab(w);
  const r = row(w, 'ベンチプレス');
  const xs = [...r.querySelectorAll('text.k-ehlab')].map((t) => Number(t.getAttribute('x'))).sort((a, b) => a - b);
  ok('E15 ★印字は8以下・隣と34px 以上・新しい日を含む（スマホ幅＝右の欄 254px には7つ）', xs.length >= 6 && xs.length <= 8 && xs.every((x, i) => i === 0 || x - xs[i - 1] >= 34) && labs(r)[last] === '79×10', JSON.stringify(xs));
  ok('E15 一番下の日付も同じ数', EH(w).querySelectorAll('.k-bhdates text').length === xs.length);
}

// ================= E16 古い Worker（点に w が無い）＝読んだ回から・「直近N回の中」 =================
{
  const old = { success: true, agg: { best: 'ok', series: 'ok', dates: 'ok' }, bestAll: [{ exercise: 'ベンチプレス', w: 60, r: 10, d: D5 }], seriesAll: [{ d: D5, exercise: 'ベンチプレス', e1rm: 80 }], seriesFrom: D5, allDates: [] };
  const S = [
    { session_id: 'A', session_date: D5, created_at: 3, author_trainer_id: 'T1', rev: 1,
      exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }, { ord: 2, exercise: 'プランク', doneOnly: true }],
      sets: [set('A', 'ベンチプレス', 1, 60, 10, { ord: 1 }), set('A', 'ベンチプレス', 2, 60, 10, { ord: 1, drops: [{ weight_kg: 40, reps: 8 }] }), set('A', 'ベンチプレス', 3, 50, 8, { ord: 1, assist_reps: 3 }), set('A', 'ベンチプレス', 4, 90, 2, { ord: 1, forced: true })] },
    { session_id: 'B', session_date: D5, created_at: 2, author_trainer_id: 'T1', rev: 1, exercises: [{ ord: 1, exercise: 'スクワット', doneOnly: false }], sets: [set('B', 'スクワット', 1, 70, 8, { ord: 1 })] },
    { session_id: 'C', session_date: D3, created_at: 1, author_trainer_id: 'T1', rev: 1, exercises: [{ ord: 1, exercise: 'ベンチプレス', doneOnly: false }], sets: [set('C', 'ベンチプレス', 1, 55, 10, { ord: 1 })] }];
  const w = boot({ all: old, sessions: S }); await openTab(w);
  ok('E16 ★古い Worker の点（w 無し）は使わず「推移は直近3回の中」', EH(w).textContent.includes('推移は直近3回の中'), EH(w).textContent.slice(-200));
  ok('E16 ★直近の回＝同じ日の2つの session の和集合（スクワットも出る）・実施のみも出る', ['スクワット', 'ベンチプレス', 'プランク'].every((n) => !!row(w, n)), JSON.stringify(names(w)));
  const bp = row(w, 'ベンチプレス');
  ok('E16 ★無理やり（90×2）は点にしない：12/3 の最大は 60×10', labs(bp)[D5] === '60×10', JSON.stringify(labs(bp)));
  ok('E16 自己ベストは bestAll（全期間）に載っていればそれ', bp.querySelector('.k-trbest').textContent === '自己ベスト 60×10（12/3）');
  await mode(w, '総挙上量');
  ok('E16 ★総挙上量：ドロップの段・補助の回数・無理やりを入れない（600＋600＋400＝1,600kg）', labs(row(w, 'ベンチプレス'))[D5] === '1,600kg', JSON.stringify(labs(row(w, 'ベンチプレス'))));
  ok('E16 全身（12/3）＝1600＋560＝2,160kg', hv(row(w, '全身')) === '最新 12/32,160kg', hv(row(w, '全身')));
  const sq = row(w, 'スクワット');
  ok('E16 bestAll が ok で載っていない種目は自己ベストを出さない（数えるセットが無い・作らない）', !sq.querySelector('.k-trbest'));
  //   集計の窓口が無い（古い Worker）：自己ベストも読んだ回から「直近N回の中」
  const w2 = boot({ all: { success: false, code: 'BAD_REQUEST' }, sessions: S }); await openTab(w2);
  ok('E16 ★集計が読めない：自己ベストは読んだ回から「・直近3回の中」', row(w2, 'ベンチプレス').querySelector('.k-trbest').textContent === '自己ベスト 60×10（12/3・直近3回の中）', row(w2, 'ベンチプレス').textContent);
  //   bestAll が truncated で載っていない種目は読んだ回から（関門① 重1）
  const w3 = boot({ all: Object.assign(AGG(), { agg: { best: 'truncated', series: 'ok', dates: 'ok', done: 'ok' }, bestAll: [{ exercise: 'ベンチプレス', w: 60, r: 10, d: D5 }] }), sessions: S }); await openTab(w3);
  ok('E16 ★bestAll が truncated で載っていない種目は「・直近N回の中」（全期間と言わない）', row(w3, 'スクワット').querySelector('.k-trbest').textContent === '自己ベスト 70×8（12/3・直近3回の中）', row(w3, 'スクワット').textContent);
}

// ================= E17 打ち切りの注記・E18 開く数 =================
{
  const w = boot({ all: Object.assign(AGG(), { agg: { best: 'ok', series: 'truncated', dates: 'ok', done: 'ok' } }) }); await openTab(w);
  ok('E17 推移を打ち切ったときは「推移は 9/1 から」', EH(w).textContent.includes('推移は 9/1 から'));
  const S = [], B = [];
  for (let i = 0; i < 10; i++) { S.push(p(D5, '種目' + i, 10 + i, 10, (10 + i) * 10, 13)); B.push({ exercise: '種目' + i, w: 10 + i, r: 10, d: D5 }); }
  const w2 = boot({ all: Object.assign(AGG(), { seriesAll: S, bestAll: B, doneAll: [] }) }); await openTab(w2);
  ok('E18 ★すべて：直近の回の種目は全部出し、開くのは8まで', rows(w2).filter((r) => r.getAttribute('data-ex') !== '全身').length === 10 && rows(w2).filter((r) => r.getAttribute('data-ex') !== '全身' && isOpen(r)).length === 8);
  await part(w2, 'その他');
  ok('E18 ★部位：開くのは上から4', rows(w2).filter(isOpen).length === 4 && rows(w2).length === 10, JSON.stringify(rows(w2).map((r) => [r.getAttribute('data-ex'), isOpen(r)])));
}

// ================= E19 関門②：読んだ回が増えたら推移も描き直す・doneAll が読めないときの注記 =================
{
  const first = { success: true, karteSchema: 33, aiDraft: false, trainingEdit: true, sessions: [LAST()], best: [], boundary: '2026-09-01', more: true, nextCursor: 'R|x', older: false };
  const page = { success: true, sessions: [{ session_id: 'S9', session_date: '2026-09-02', created_at: 9, author_trainer_id: 'T1', rev: 1, sets: [set('S9', 'レッグカール', 1, 30, 12)] }], more: false, nextCursor: null };
  const w = boot({ all: { success: false, code: 'BAD_REQUEST' }, first, page }); await openTab(w);
  ok('E19 読み足す前は「推移は直近1回の中」', EH(w).textContent.includes('推移は直近1回の中'));
  await part(w, '脚・尻');
  const more = [...R(w).querySelectorAll('button')].find((x) => x.classList.contains('k-trmore'));
  if (more) { more.click(); await settle(); }
  ok('E19 ★もっと前を読み足したら（画面を触らなくても）推移も描き直す（直近2回の中・レッグカールの行）', !!more && EH(w).textContent.includes('推移は直近2回の中') && !!row(w, 'レッグカール'), JSON.stringify([!!more, names(w)]));
  ok('E19 ★読んだ回が増えたら既定の開き方に戻す（増えた種目も上から4つに入れば開く）', isOpen(row(w, 'レッグカール')) && isOpen(row(w, 'スクワット')));
  const w2 = boot({ all: Object.assign(AGG(), { doneAll: null, agg: { best: 'ok', series: 'ok', dates: 'ok', done: 'unavailable' } }) }); await openTab(w2);
  ok('E19 ★doneAll が読めない：数字の点は全期間のまま、「実施のみの回数は直近N回の中」と書く', EH(w2).textContent.includes('実施のみの回数は直近1回の中') && !row(w2, 'プランク'), EH(w2).textContent.slice(-160));
}

// ================= E20 期間を替えて開いていた行が消えても、開いた行が0にならない（設計91 関門② と同じ直し方） =================
{
  const w = boot(); await openTab(w);
  await part(w, '脚・尻');
  row(w, 'スクワット').querySelector('button.k-bhlab').click(); await settle();
  ok('E20 （準備）脚・尻でレッグカールだけ開いている', !isOpen(row(w, 'スクワット')) && isOpen(row(w, 'レッグカール')), JSON.stringify(rows(w).map((r) => [r.getAttribute('data-ex'), isOpen(r)])));
  await period(w, '3ヶ月');
  const op = rows(w).filter(isOpen).map((r) => r.getAttribute('data-ex'));
  ok('E20 ★3ヶ月にしてレッグカール（9/1 だけ）が消えても、開いた行が0にならない（既定の開き方に戻る）', !row(w, 'レッグカール') && op.length >= 1 && op.includes('スクワット'), JSON.stringify(op));
  row(w, 'スクワット').querySelector('button.k-bhlab').click(); await settle();
  ok('E20 その1行は最後の1行として畳めない', isOpen(row(w, 'スクワット')));
}

// ---------------------------------------------------------------- E19 総挙上量の書式の境目（本番の ehT をそのまま取り出す）
{
  const m = SRC.match(/function ehT\(kg\) \{[^\n]*\}/);
  ok('E19 ehT が本番の karte.js にある', !!m);
  if (m) {
    const ehT = new Function(m[0] + '; return ehT;')();
    const C = [[310, '310kg'], [999, '999kg'], [999.4, '999kg'], [999.6, '1,000kg'], [1000, '1,000kg'], [5400, '5,400kg'], [5840, '5,840kg'], [1440, '1,440kg'], [1200, '1,200kg'], [484, '484kg'], [0.4, '<1kg'], [0, '0kg'], [12345, '12,345kg'], [123456, '123,456kg']];
    C.forEach(([v, want]) => ok('E19 ★' + v + 'kg → ' + want, ehT(v) === want, ehT(v)));
    ok('E19 ★t を使わない（どの値も kg で終わる）', [999.6, 1000, 5840, 12345, 99999].every((v) => /kg$/.test(ehT(v)) && !/t$/.test(ehT(v))));
  }
}

console.log(`${fail ? '❌' : '✅'} 種目ごとの推移（設計90・画面） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
