// 設計98 録音・AI の同意をトレーナーが口頭で確かめて記録する：本番の liff/karte.js を jsdom で動かし、契約・会員タブから click で通す・2026-12-10
//   実行: node worker/test/liff-consent-verbal.test.js
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。文面は Worker の consent-docs.js をそのまま渡す（画面に文を持たない）

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { CONSENT_DOCS } from '../src/lib/consent-docs.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = process.env.KARTE_SRC ? readFileSync(process.env.KARTE_SRC, 'utf8') : readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 12; i++) await tick(); }
async function nav() { await new Promise((r) => setTimeout(r, 60)); await settle(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const D = CONSENT_DOCS.rec_ai;
const RV = { ver: D.ver, title: D.title, paragraphs: D.paragraphs.slice(), check: D.check };
const SUM = (rc, rv) => Object.assign({ success: true, karteSchema: 33, customer: { customerId: 'C1', name: '会員', trainerId: 'T1' }, assigned: false, profile: null,
  consent: { state: 'none' }, recConsent: rc, safetyBrief: null, lastNote: null, nextReservation: null }, rv ? { recVerbal: rv } : {});

function boot(summary, saveReply) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  const sent = [];
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirms = 0; w.confirm = () => { w.confirms++; return true; };
  w.logs = [];
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = (...a) => w.logs.push(a.map(String).join(' ')); });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body);
    let r;
    if (body.action === 'k_summary') r = summary;
    else if (body.action === 'k_contract') r = { success: true, contracts: [] };
    else if (body.action === 'k_saveConsent') r = saveReply ? saveReply(body) : { success: true, state: 'agreed' };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.eval(SRC);
  return { w, sent };
}
const R = (w) => w.document.getElementById('karteRoot');
const row = (w) => R(w).querySelector('.k-reccons');
const btnT = (el, t) => el && [...el.querySelectorAll('button')].find((b) => b.textContent.indexOf(t) === 0);

// C1 スイッチ off（recVerbal なし）：今と同じ
for (const rc of [{ state: 'none' }, { state: 'revoked', changedAt: 1 }]) {
  const a = boot(SUM(rc));
  a.w.KarteUI.open('C1', '会員', 'contract'); await settle();
  ok('C1 recVerbal が無ければ ' + rc.state + ' でもボタンを出さない（今と同じ）', !!row(a.w) && row(a.w).querySelectorAll('button').length === 0);
}

// C2 未回答 → 開く → 文面 → チェック前は押せない → 記録
{
  const a = boot(SUM({ state: 'none' }, RV));
  a.w.KarteUI.open('C1', '会員', 'contract'); await settle();
  const ob = btnT(row(a.w), '口頭で同意を得て記録');
  ok('C2 ★recVerbal があり未回答なら［口頭で同意を得て記録］（高さ44px の k-btn small）', !!ob && /\bk-btn\b/.test(ob.className) && /\bsmall\b/.test(ob.className));
  ob.click(); await settle();
  const doc = row(a.w).querySelector('.k-recverbal-doc');
  const txt = doc ? doc.textContent : '';
  ok('C2b ★文面は会員画面と同じ（題名・全段落・** は太字で記号は出さない）', txt.includes(D.title) && D.paragraphs.every((p) => txt.includes(p.replace(/\*\*/g, ''))) && !txt.includes('**') && doc.querySelectorAll('b').length > 0, txt.slice(0, 200));
  const go = btnT(row(a.w), '記録する');
  go.click(); await settle();
  ok('C2c ★チェック前は押せない・送らない', go.disabled === true && a.sent.filter((x) => x.action === 'k_saveConsent').length === 0);
  const lab = row(a.w).querySelector('.k-recverbal-ok');
  ok('C2d チェックは行全体が押せる・高さ44px・文言', !!lab && lab.tagName === 'LABEL' && /min-height:\s*44px/.test(lab.getAttribute('style')) && lab.textContent.includes('読み上げ') && lab.textContent.includes('口頭で同意を得ました'));
  lab.querySelector('input').click(); await settle();
  ok('C2e チェックで押せる', go.disabled === false);
  go.click(); await nav();
  const sv = a.sent.filter((x) => x.action === 'k_saveConsent');
  ok('C2f ★送る本文：kind rec_ai・state agreed・method staff_verbal・docVer＝表示した版・readAloud true・window.confirm は使わない', sv.length === 1 && sv[0].kind === 'rec_ai' && sv[0].state === 'agreed' && sv[0].method === 'staff_verbal' && sv[0].docVer === D.ver && sv[0].readAloud === true && a.w.confirms === 0, JSON.stringify(sv));
  ok('C2g 記録の後は開き直す（k_summary をもう一度読む）', a.sent.filter((x) => x.action === 'k_summary').length >= 2);
  ok('C2h console に何も出さない', a.w.logs.length === 0, a.w.logs.join(' | '));
}

// C3 撤回済み → 注記／やめる
{
  const a = boot(SUM({ state: 'revoked', changedAt: 1 }, RV));
  a.w.KarteUI.open('C1', '会員', 'contract'); await settle();
  btnT(row(a.w), '口頭で同意を得て記録').click(); await settle();
  ok('C3 撤回済みなら「以前に撤回の記録があります」', row(a.w).textContent.includes('以前に撤回の記録があります'));
  btnT(row(a.w), 'やめる').click(); await settle();
  ok('C3b やめる：文面を閉じ、ボタンに戻る・送らない', !row(a.w).querySelector('.k-recverbal-doc') && btnT(row(a.w), '口頭で同意を得て記録').style.display === '' && a.sent.filter((x) => x.action === 'k_saveConsent').length === 0);
}

// C4 同意済み（有効な版）は出さない・古い版は出す・読めないは出さない・表示
{
  const a = boot(SUM({ state: 'agreed', changedAt: 1, byMember: false, current: true, how: 'staff_verbal' }, RV));
  a.w.KarteUI.open('C1', '会員', 'contract'); await settle();
  ok('C4 有効な同意なら口頭のボタンは出さない・「（店頭・口頭）」と出す', !btnT(row(a.w), '口頭で同意を得て記録') && row(a.w).textContent.includes('（店頭・口頭）'));
  btnT(row(a.w), '撤回を記録').click(); await nav();
  ok('C4b recVerbal があるときの撤回の確かめは今どおり1回・撤回を送る・概要を読み直す（控えを捨てる）', a.w.confirms === 1 && a.sent.some((x) => x.action === 'k_saveConsent' && x.state === 'revoked') && a.sent.filter((x) => x.action === 'k_summary').length >= 2);
  const b = boot(SUM({ state: 'agreed', changedAt: 1, byMember: true, current: false }, RV));
  b.w.KarteUI.open('C1', '会員', 'contract'); await settle();
  ok('C4c 古い版の同意（current 偽）なら口頭のボタンを出す', !!btnT(row(b.w), '口頭で同意を得て記録'));
  const u = boot(SUM({ state: 'unknown' }, RV));
  u.w.KarteUI.open('C1', '会員', 'contract'); await settle();
  ok('C4d 読めない（unknown）なら出さない', row(u.w).querySelectorAll('button').length === 0);
}

// C5 版が変わった
{
  const a = boot(SUM({ state: 'none' }, RV), () => ({ success: false, code: 'DOC_CHANGED' }));
  a.w.KarteUI.open('C1', '会員', 'contract'); await settle();
  btnT(row(a.w), '口頭で同意を得て記録').click(); await settle();
  row(a.w).querySelector('.k-recverbal-ok input').click();
  btnT(row(a.w), '記録する').click(); await nav();
  ok('C5 DOC_CHANGED：知らせて開き直す', a.w.alerts.some((m) => m.includes('文面が更新されました')) && a.sent.filter((x) => x.action === 'k_summary').length >= 2);
}

// C6 版の印
{
  const LIFF = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
  ok('C6 版の印 2026-12-10b（KARTE_BUILD・LIFF_BUILD・karte.js?v=）', /var KARTE_BUILD = '2026-12-10b /.test(SRC) && /var LIFF_BUILD = '2026-12-(10[b-z]|1[1-9][a-z]|[23]\d[a-z]) /.test(LIFF) && LIFF.includes('karte.js?v=2026-12-10b'));
}

console.log(`liff-consent-verbal: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
