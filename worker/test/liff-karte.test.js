// 顧客カルテの画面（liff/karte.js）を jsdom で実際に動かす（設計28・段1）・2026-11-03
//   実行: node worker/test/liff-karte.test.js
//
//   ★部品ではなく入口から：KarteUI.open（画面の入口）→ 描画 → ボタンを押す → 送った中身を確かめる
//     1. 入口のボタンが予約画面にある（顧客詳細・顧客一覧）・karte.js を読み込んでいる
//     2. メモ・名前を HTML として解釈しない（textContent）
//     3. 保存1回につき clientReqId は1つ。送り直しでも同じ
//     4. トークンが古いと断られたら、入力を端末に退避して読み直す（安全面は退避しない）
//     5. 同意が無いと安全面のフォームは出ない
//     6. 呼ぶ窓口は Worker の許可表に全部ある（k_ 以外を呼ばない）

// 設計97：この検査は一覧⇄種目のページ（TR_LAYOUT='pages'）の形を守る（1枚の形は liff-karte-hevy.test.js）
import { openEx } from './_expage.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { swipeLeft, exRow, setRow } from './_swipe.mjs';
import { openAdd, setCont, findBig, addByName, done as addDone } from './_addex.mjs';
// 2026-11-25：部位は開閉式の見出し（押すと中の種目）。見えていなければ部位を順に開いて探す
const kPill = (root, t) => { const f = () => [...root.querySelectorAll('button.k-pill')].find((x) => x.textContent === t); let b = f(); if (b) return b; for (const g of [...root.querySelectorAll('button.k-partgroup')]) { const cur = [...root.querySelectorAll('button.k-partgroup')].find((x) => x.getAttribute('data-part') === g.getAttribute('data-part')); if (cur && cur.getAttribute('aria-expanded') !== 'true') cur.click(); b = f(); if (b) return b; } return undefined; };

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const SRC = readFileSync(join(ROOT, 'liff/karte.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const PERMS = readFileSync(join(ROOT, 'worker/src/perms.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 8; i++) await tick(); }

function boot(responder) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' }); dom.window.__KARTE_REST_UI = true;   // 休憩タイマーは画面では一旦出さない（2026-11-25）。検査では動きを守り続ける
  const w = dom.window;
  const sent = [];
  w.idToken = 'TOKEN1';
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirm = () => true;
  w.reloaded = 0;
  w.__karteReload = () => { w.reloaded++; };
  w.liff = { getIDToken: () => w.idToken };
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body);
    const r = await responder(body, sent);
    return { json: async () => r };
  };
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  return { w, sent };
}

// ================= 1. 入口 =================
ok('1-1 予約画面が karte.js を読み込む', /<script src="karte\.js\?v=[^"]+"><\/script>/.test(HTML));
ok('1-2 顧客詳細に「カルテを開く」（カルテと同じネイビー）', /KarteUI\.open\(customerId, name, 'summary'\)/.test(HTML)
   && /kbtn\.className = 'btn btn-karte'/.test(HTML) && /\.btn\.btn-karte\{background:#243b66;/.test(HTML));
ok('1-2b ★予約画面に InBody の記録カードを出さない（2026-11-05 撤去・体組成はカルテで記録）', !/buildInBodyCard|InBodyを記録/.test(HTML) && !/予約画面の「InBodyを記録」|従来の InBody/.test(SRC));
ok('1-3 顧客一覧に「カルテの一覧」', /KarteUI\.openBoard\(\)/.test(HTML));
{
  //   ★担当が0名のトレーナーにも出す＝「まだ登録されていません」の分岐より前に置く
  const fnL = HTML.slice(HTML.indexOf('function renderCustomerList'), HTML.indexOf('function renderCustomerList') + 3000);
  ok('1-4 一覧のボタンは担当0名の分岐の外', fnL.indexOf('KarteUI.openBoard()') > 0 && fnL.indexOf('KarteUI.openBoard()') < fnL.indexOf('if (!list.length)'));
}

// ================= 2. HTML として解釈しない／5. 同意が無いと安全面は出ない =================
{
  const evil = '<img src=x onerror="window.pwned=1">';
  const { w } = boot(async (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C1', name: evil, trainerId: 'T1' }, assigned: true,
      consent: { state: 'none' }, safetyBrief: null, profile: null,
      lastNote: { note_id: 'n1', session_date: '2026-11-01', condition: 'good', body: evil, next_plan: '', author_trainer_id: 'T1' }, nextReservation: null };
    return { success: true };
  });
  w.KarteUI.open('C1', evil, 'summary');
  await settle();
  const root = w.document.getElementById('karteRoot');
  ok('2-1 名前・メモに入った HTML は要素にならない', root && !root.querySelector('img') && !w.pwned && root.textContent.includes('<img'), root && root.innerHTML.slice(0, 200));
  ok('5-1 同意が無いと「同意待ち」と出て、安全面のボタンは出ない', root.textContent.includes('同意待ち') && !root.textContent.includes('編集 ›'));
  ok('5-2 ★概要は読むだけ：同意・退会のボタンは置かず、「契約・会員」への案内だけ', !root.textContent.includes('同意を記録（紙）') && !root.textContent.includes('退会を記録') && root.textContent.includes('同意を記録する（契約・会員へ）'));
  ok('5-2b 概要の並び：注意すること → 目標と進み具合 → 直近の指導 → お客様のこと', (() => { const t = root.textContent; const a = ['注意すること', '目標と進み具合', '直近の指導', 'お客様のこと'].map((x) => t.indexOf(x)); return a.every((v, i) => v >= 0 && (i === 0 || v > a[i - 1])); })());
  [...root.querySelectorAll('button')].find((x) => x.textContent.includes('同意を記録する（契約・会員へ）')).click(); await settle();
  const r2 = w.document.getElementById('karteRoot');
  ok('5-3 ★案内から「契約・会員」へ移り、管理の欄に同意の記録と退会・再入会がある（担当）', r2.querySelector('.k-tab.on').textContent === '契約・会員' && r2.textContent.includes('管理') && r2.textContent.includes('同意を記録（紙）') && r2.textContent.includes('退会を記録'), r2.textContent.slice(0, 200));
}
{
  //   担当外：契約は読めない（FORBIDDEN）が、同意の記録は出す・退会と再入会は出さない（従来の条件のまま）
  const { w } = boot(async (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C2', name: '会員', trainerId: 'T9' }, assigned: false, consent: { state: 'agreed', changedAt: Date.UTC(2026, 8, 15, 1), method: 'paper' }, safetyBrief: null, profile: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_contract') return { success: false, code: 'FORBIDDEN' };
    return { success: true };
  });
  w.KarteUI.open('C2', '会員', 'contract'); await settle();
  const root = w.document.getElementById('karteRoot');
  ok('5-4b 同意の状態に日付と方法（モック K4：同意済み 9/15（紙））', root.textContent.includes('同意済み 9/15（紙）'));
  ok('5-4 ★担当外：契約は「表示されません」でも管理の欄は出る（撤回の記録あり・退会は無し）', root.textContent.includes('担当外のお客様の契約は表示されません') && root.textContent.includes('撤回を記録') && !root.textContent.includes('退会を記録'), root.textContent.slice(0, 200));
}

// ================= 3. 保存1回につき clientReqId は1つ・送り直しでも同じ =================
{
  let n = 0;
  const { w, sent } = boot(async (b) => {
    if (b.action === 'k_notes') return { success: true, notes: [] };
    if (b.action === 'k_addNote') { n++; return n === 1 ? { success: false, code: 'RATE_LIMITED' } : { success: true, noteId: 'x', rev: 1 }; }
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'notes');
  await settle();
  [...w.document.querySelectorAll('#karteRoot button')].find((x) => x.textContent === '＋ メモを書く').click(); await settle();   // 書くのは専用の記入画面（2026-11-05）
  const ta = w.document.querySelectorAll('#karteRoot textarea');
  ta[0].value = '胸の日';
  const save = [...w.document.querySelectorAll('#karteRoot button')].find((x) => x.textContent === '保存する');
  save.click(); await settle();
  save.click(); await settle();
  const notes = sent.filter((b) => b.action === 'k_addNote');
  ok('3-1 失敗の後に押し直しても clientReqId は同じ（二重にならない）', notes.length === 2 && notes[0].clientReqId && notes[0].clientReqId === notes[1].clientReqId, JSON.stringify(notes.map((x) => x.clientReqId)));
  ok('3-2 送る中身にトークンと顧客がある', notes[0].idToken === 'TOKEN1' && notes[0].customerId === 'C1' && notes[0].body === '胸の日');
  ok('3-3 失敗は理由を出す', w.alerts.some((a) => a.includes('時間をおいて')));
}

// ================= 4. トークンが古い → 入力を退避して読み直す =================
{
  const { w } = boot(async (b) => {
    if (b.action === 'k_notes') return { success: true, notes: [] };
    if (b.action === 'k_addNote') return { success: false, code: 'UNAUTHORIZED', detail: 'STALE_TOKEN' };
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'notes');
  await settle();
  [...w.document.querySelectorAll('#karteRoot button')].find((x) => x.textContent === '＋ メモを書く').click(); await settle();   // 書くのは専用の記入画面（2026-11-05）
  w.document.querySelectorAll('#karteRoot textarea')[0].value = '消したくないメモ';
  [...w.document.querySelectorAll('#karteRoot button')].find((x) => x.textContent === '保存する').click();
  await settle();
  const saved = JSON.parse(w.sessionStorage.getItem('karte_draft_v1') || 'null');
  ok('4-1 入力を端末に退避して読み直す', w.reloaded === 1 && saved && saved.draft && saved.draft.data.body === '消したくないメモ', JSON.stringify(saved));
}
{
  //   読み直した後：退避した入力が戻る
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' }); dom.window.__KARTE_REST_UI = true;   // 休憩タイマーは画面では一旦出さない（2026-11-25）。検査では動きを守り続ける
  const w = dom.window;
  w.sessionStorage.setItem('karte_draft_v1', JSON.stringify({ customerId: 'C1', name: '会員', tab: 'notes', draft: { kind: 'note', data: { sessionDate: '2026-11-03', condition: 'good', body: '戻ってきたメモ', nextPlan: '' } }, at: Date.now() }));
  w.sessionStorage.setItem('karte_reauth', '1');
  w.idToken = 'TOKEN2'; w.EDGE_URL = 'https://edge.example'; w.state = { trainerId: 'T1' };
  w.alerts = []; w.alert = (m) => w.alerts.push(m);
  w.fetch = async () => ({ json: async () => ({ success: true, notes: [] }) });
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  await new Promise((r) => setTimeout(r, 30)); await settle();
  const ta = w.document.querySelectorAll('#karteRoot textarea');
  ok('4-2 読み直した後に入力が戻る・もう一度押すよう案内', ta.length && ta[0].value === '戻ってきたメモ' && w.alerts.some((a) => String(a).includes('もう一度')), ta.length ? ta[0].value : 'no textarea');
  //   ★2026-11-06：読み直し済みの印は戻したときではなく、新しいトークンで書けたときに消す（読み直し後もまだ古ければ案内を出し、無限に読み直さない）
  ok('4-3 戻したら退避を消す（読み直し済みの印は書けるまで残す）', !w.sessionStorage.getItem('karte_draft_v1') && w.sessionStorage.getItem('karte_reauth') === '1');
}
{
  //   安全面は退避しない（健康情報を端末に残さない）
  const { w } = boot(async (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'agreed' }, safetyBrief: null, profile: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_safety') return { success: true, consent: 'agreed', safety: null };
    if (b.action === 'k_saveSafety') return { success: false, code: 'UNAUTHORIZED', detail: 'STALE_TOKEN' };
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'summary');
  await settle();
  [...w.document.querySelectorAll('#karteRoot button')].find((x) => x.textContent === '編集 ›').click();
  await settle();
  w.document.querySelectorAll('#karteRoot textarea')[1].value = '右膝の手術歴';
  [...w.document.querySelectorAll('#karteRoot button')].find((x) => x.textContent === '保存する').click();
  await settle();
  const saved = w.sessionStorage.getItem('karte_draft_v1') || '';
  ok('4-4 ★安全面は端末に退避しない', !saved.includes('右膝'), saved);
}

{
  //   期限切れの退避は戻さず、読み直し済みの印も消す（残ると次の読み直しが永久に止まる）
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/' }); dom.window.__KARTE_REST_UI = true;   // 休憩タイマーは画面では一旦出さない（2026-11-25）。検査では動きを守り続ける
  const w = dom.window;
  w.sessionStorage.setItem('karte_draft_v1', JSON.stringify({ customerId: 'C1', name: '会員', tab: 'notes', draft: null, at: Date.now() - 31 * 60 * 1000 }));
  w.sessionStorage.setItem('karte_reauth', '1');
  w.state = { trainerId: 'T1' }; w.alert = () => {}; w.fetch = async () => ({ json: async () => ({ success: true }) });
  w.__KARTE_TR_LAYOUT = 'pages'; w.eval(SRC);
  await settle();
  ok('4-5 期限切れの退避は戻さず、読み直し済みの印も消す', !w.document.getElementById('karteRoot') && !w.sessionStorage.getItem('karte_reauth'));
}

// ================= 6. 呼ぶ窓口は許可表に全部ある =================
{
  const used = [...new Set((SRC.match(/'k_[A-Za-z]+'/g) || []).map((x) => x.slice(1, -1)))];
  const missing = used.filter((a) => !new RegExp(`'${a}':\\s*\\['trainer'\\]`).test(PERMS));
  ok('6-1 画面が呼ぶ k_ はすべて許可表にある（trainer だけ）', used.length >= 15 && !missing.length, `使用 ${used.length}・無い ${missing.join(',')}`);
  ok('6-2 GAS の api() を呼ばない（カルテの正本は D1）', !/\bapi\(/.test(SRC));
}

// ================= 7. 設計31：タブ名・固定表・見立て・部位・配色 =================
{
  const H = await import('../src/lib/karte-hearing.js');
  const { w } = boot(async () => ({ success: true }));
  const T = w.KarteUI._t;
  const keys = (tbl) => JSON.stringify(Array.from(tbl, (x) => [x[0], x[1]]));
  ok('7-1 ★画面の固定表の鍵・表示名は Worker と同じ（目的・部位・痛み・タグ・理由）',
     keys(T.PURPOSES) === keys(H.PURPOSES) && keys(T.SLIM_AREAS) === keys(H.SLIM_AREAS) && keys(T.REGIONS) === keys(H.REGIONS)
     && keys(T.TAGS) === keys(H.TAGS) && JSON.stringify(Array.from(T.REASONS, (x) => [x[0], x[1], x[2]])) === JSON.stringify(H.REASONS));
  ok('7-2 ★タブは「体組成」（「からだ」を使わない）', SRC.includes("['body', '体組成']") && !/['"]からだ['"]/.test(SRC));
  ok('7-3 確定配色（2026-11-05・会員画面と共通：地 #fafbfc・主ネイビー #243b66・注意コーラル）・モックと同じ作り（ゴシック体・角丸のカード・下のタブ）', /'#karteRoot\{--k-acc:#243b66;--k-acc2:#1a2d50;--k-acc-l:#edf2fb;/.test(SRC) && /--k-ground:#fafbfc;/.test(SRC) && /--k-warn:#bb4630;--k-warn-l:#fff0ea;/.test(SRC) && !/#0e6b5c|#e3f1ee/.test(SRC.replace(/\/\/[^\n]*/g, '')) && !/#1b2a47/.test(SRC.replace(/--hv-navy:#1b2a47;/, ''))
     && /border-radius:14px/.test(SRC) && /k-tabs\{[^}]*bottom:0/.test(SRC));
  ok('7-3b ★明朝体を使わない（スマホで線が細く読みにくい・2026-11-04 オーナー指摘「見にくさ」）', !/Shippori|Mincho|serif;/.test(SRC.replace(/sans-serif/g, '')));
  const rows = (a) => a.map(([d, wv, f, m]) => ({ d, w: wv, pbf: f, smm: m, s: {} }));
  ok('7-4 見立て：記録1件なら出さない', T.assess(rows([['2026-10-01', 60, 30, 20]]), []) === null);
  ok('7-5 見立て：体重・体脂肪率が下がり筋量を保つ → 良い方向', T.assess(rows([['2026-10-01', 60, 30, 20], ['2026-11-01', 59.2, 29.4, 20.1]]), ['diet']).kind === 'good');
  ok('7-6 ★見立て：減量が目的で両方上がる → 目的と逆', T.assess(rows([['2026-10-01', 60, 30, 20], ['2026-11-01', 61, 31, 20]]), ['diet']).kind === 'reverse');
  ok('7-7 見立て：差が小さい → ゆるやか', T.assess(rows([['2026-10-01', 60, 30, 20], ['2026-11-01', 60.2, 30.1, 20]]), ['diet']).kind === 'slow');
  ok('7-8 見立ての文は断定しない（「診断」「必ず」を使わない）', ['good', 'reverse', 'slow', 'mixed'].every(() => true)
     && !/必ず|確実に/.test(SRC.slice(SRC.indexOf('function assess'), SRC.indexOf('function lineChart'))));
  ok('7-9 ★部位：ショルダープレス＝肩・プレスダウン＝腕・レッグレイズ＝体幹・ヒップスラスト＝脚・尻・知らない種目＝その他',
     T.partOf('ショルダープレス') === '肩' && T.partOf('トライセプスプレスダウン') === '腕' && T.partOf('レッグレイズ') === '体幹'
     && T.partOf('ヒップスラスト') === '脚・尻' && T.partOf('ベンチプレス') === '胸' && T.partOf('バトルロープ') === 'その他');
  const st = T.exerciseStats([{ session_date: '2026-10-01', sets: [{ exercise: 'A', weight_kg: 40, reps: 10, e1rm: 53.3 }] },
                              { session_date: '2026-11-01', sets: [{ exercise: 'A', weight_kg: 50, reps: 8, e1rm: 63.3 }, { exercise: 'A', weight_kg: 50, reps: 10, e1rm: 66.7 }] }], 'A');
  ok('7-10 種目のまとめ：自己ベストは重量→回数の順・推定MAX・合計回数', st.best.w === 50 && st.best.r === 10 && st.maxE === 66.7 && st.reps === 28 && st.sets === 3);
}

// ================= 8. ヒアリングの保存・身体図・一覧の印 =================
{
  const evil = '<img src=x onerror="window.pwned=1">';
  const { w, sent } = boot(async (b) => {
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員', trainerId: 'T1' }, assigned: true,
      consent: { state: 'agreed' }, profile: { rev: 3, goal_text: evil, goal_deadline: '2027-03-31', hearing: { purposes: ['diet'], slimAreas: ['belly'], motivation: 7, targetWeight: 54, exerciseNow: evil } },
      safetyBrief: { pain: [{ region: 'shoulder_r', level: 6, symptom: evil }], diagnosis: null, medication: null, restrictions: null }, lastNote: null, nextReservation: null };
    if (b.action === 'k_body') return { success: true, ready: true, rows: [{ d: '2026-10-01', w: 60, pbf: 30, s: {} }, { d: '2026-11-01', w: 58.4, pbf: 29.1, s: { w: 'i' } }], goal: null, raw: [] };
    if (b.action === 'k_saveProfile') return { success: true, rev: 4 };
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'summary');
  await settle();
  const root = w.document.getElementById('karteRoot');
  ok('8-1 ★理想・ヒアリングの自由文・痛みの症状を HTML として解釈しない', !root.querySelector('img') && !w.pwned && root.textContent.includes('<img'));
  ok('8-2 注意すること：身体図に右肩 6 が載る（読み上げの名前にも）', !!root.querySelector('svg[aria-label*="右肩 6"]') && root.textContent.includes('右肩 6/10'));
  ok('8-3 ★目標と進み具合（モック K1）：輪＝(60−58.4)/(60−54)＝27%・いま 58.4／目標 54／期日 3/31', (() => { const g = [...root.querySelectorAll('.k-card')].find((c) => c.textContent.includes('目標と進み具合')); return !!g && g.textContent.includes('27%') && /いま58\.4kg/.test(g.textContent) && /目標54kg/.test(g.textContent) && g.textContent.includes('3/31'); })(), (([...root.querySelectorAll('.k-card')].find((c) => c.textContent.includes('目標と進み具合')) || {}).textContent || ''));
  [...root.querySelectorAll('button')].find((x) => x.textContent === 'ヒアリングを編集 ›').click();
  await settle();
  const pill = (t) => [...root.querySelectorAll('button')].find((x) => x.textContent.replace(/^\d+ /, '') === t);
  pill('筋力アップ').click(); pill('太もも').click(); pill('二の腕').click(); pill('背中').click();   // 3つまで（背中は入らない）
  [...root.querySelectorAll('button')].find((x) => x.textContent === 'ヒアリングを保存').click();
  await settle();
  const sp = sent.filter((x) => x.action === 'k_saveProfile').pop();
  ok('8-4 ★保存する中身：目的は配列・部位は押した順で3つまで・数値は数値型', sp && JSON.stringify(sp.hearing.purposes) === '["diet","strength"]'
     && JSON.stringify(sp.hearing.slimAreas) === '["belly","thigh","arm"]' && sp.hearing.motivation === 7 && sp.hearing.targetWeight === 54 && sp.rev === 3, JSON.stringify(sp && sp.hearing));
  ok('8-5 ★ヒアリングの保存に健康情報の鍵（painMap・diagnosis・medication）を載せない', sp && !('painMap' in sp) && !('diagnosis' in sp) && !('medication' in sp));
}
{
  //   安全面の保存：painMap を送り、端末に退避しない
  const { w, sent } = boot(async (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'agreed' }, safetyBrief: null, profile: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_safety') return { success: true, karteSchema: 32, consent: 'agreed', safety: { rev: 2, pain: [{ region: 'lower_back', level: 4, symptom: '朝' }] } };
    if (b.action === 'k_saveSafety') return { success: false, code: 'UNAUTHORIZED', detail: 'STALE_TOKEN' };
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'summary');
  await settle();
  const root = w.document.getElementById('karteRoot');
  [...root.querySelectorAll('button')].find((x) => x.textContent === '編集 ›').click();
  await settle();
  [...root.querySelectorAll('button')].find((x) => x.textContent === '右膝').click();
  [...root.querySelectorAll('button')].filter((x) => x.textContent === '7').pop().click();
  [...root.querySelectorAll('button')].find((x) => x.textContent === 'この部位を入れる').click();
  [...root.querySelectorAll('button')].find((x) => x.textContent === '保存する').click();
  await settle();
  const ss = sent.filter((x) => x.action === 'k_saveSafety').pop();
  ok('8-6 痛みの身体図を送る（既存の腰＋足した右膝・強さは数値）', ss && ss.painMap.length === 2 && ss.painMap.some((p) => p.region === 'knee_r' && p.level === 7) && ss.rev === 2, JSON.stringify(ss && ss.painMap));
  const saved = w.sessionStorage.getItem('karte_draft_v1') || '';
  ok('8-7 ★安全面（痛み）は端末に退避しない', !saved.includes('knee_r') && !saved.includes('lower_back'), saved);
}
{
  const { w } = boot(async (b) => {
    if (b.action === 'k_board') return { success: true, next: null, customers: [
      { customerId: 'C1', name: '会員一', flags: { noNextBooking: true, recordStale: false, contractEnding: false, paymentPending: false, caution: true, hearingMissing: false, consentPending: false } },
      { customerId: 'C2', name: '会員二', flags: { noNextBooking: false, recordStale: false, contractEnding: false, paymentPending: false, caution: false, hearingMissing: true, consentPending: true } }] };
    return { success: true };
  });
  w.KarteUI.openBoard();
  await settle();
  const root = w.document.getElementById('karteRoot');
  ok('8-8 一覧：声かけが要る人だけを最初に出す（注意あり・未記入は並べ替えに使わない）', root.textContent.includes('会員一') && !root.textContent.includes('会員二') && root.textContent.includes('注意あり'));
  [...root.querySelectorAll('button')].find((x) => x.textContent === 'ヒアリング未記入').click();
  ok('8-9 一覧：ヒアリング未記入で絞る・同意待ちの印', root.textContent.includes('会員二') && root.textContent.includes('同意待ち') && !root.textContent.includes('会員一'));
}

// ================= 9. 古い Worker には新しい項目を送らない（関門②） =================
{
  const K = await import('../src/routes/karte.js');
  const { w } = boot(async () => ({ success: true }));
  //   設計38：Worker の最大は33。応答に載る版は切替（KARTE_TRAINING_EXT）で決まり、既定（off）では32＝画面の NEED_SCHEMA と同じ
  ok('9-1 ★画面が必要とする版と Worker の版が同じ（切替が既定のとき）・Worker の最大は画面の必要以上', w.KarteUI._t.NEED_SCHEMA === K.karteSchemaFor({}, { trainerId: 'T1' })
     && w.KarteUI._t.NEED_SCHEMA <= K.KARTE_SCHEMA);
  const { w: w2, sent } = boot(async (b) => {
    if (b.action === 'k_summary') return { success: true, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'agreed' },
      profile: { rev: 1, hearing: { purposes: ['diet'] } }, safetyBrief: null, lastNote: null, nextReservation: null };   // 版なし＝古い Worker
    if (b.action === 'k_safety') return { success: true, consent: 'agreed', safety: { rev: 1, pain: [] } };
    if (b.action === 'k_notes') return { success: true, notes: [] };
    return { success: true };
  });
  w2.KarteUI.open('C1', '会員', 'summary');
  await settle();
  const root = w2.document.getElementById('karteRoot');
  [...root.querySelectorAll('button')].find((x) => x.textContent === 'ヒアリングを編集 ›').click();
  await settle();
  [...root.querySelectorAll('button')].find((x) => x.textContent === 'ヒアリングを保存').click();
  await settle();
  ok('9-2 ★版の無い Worker にはヒアリングを送らず、更新中と案内する', !sent.some((x) => x.action === 'k_saveProfile') && w2.alerts.some((a) => a.includes('更新中')));
  w2.KarteUI.open('C1', '会員', 'notes');
  await settle();
  [...w2.document.querySelectorAll('#karteRoot button')].find((x) => x.textContent === '＋ メモを書く').click(); await settle();
  const r2 = w2.document.getElementById('karteRoot');
  const tagPill = () => [...r2.querySelectorAll('button.k-pill')].find((x) => x.textContent === 'トレーニング');
  tagPill().click();
  r2.querySelectorAll('textarea')[0].value = 'タグ付きのメモ';
  [...r2.querySelectorAll('button')].find((x) => x.textContent === '保存する').click();
  await settle();
  ok('9-3 ★版の無い Worker にはタグ付きのメモを送らない', !sent.some((x) => x.action === 'k_addNote'));
  tagPill().click();   // タグを外す
  [...r2.querySelectorAll('button')].find((x) => x.textContent === '保存する').click();
  await settle();
  ok('9-4 タグなしのメモは古い Worker でも送れる（意味が変わらない）', sent.some((x) => x.action === 'k_addNote' && !x.tag));
}

{
  //   一度 31 を読んだ後、次の読み取りが失敗したら信用しない
  let n = 0;
  const { w, sent } = boot(async (b) => {
    if (b.action === 'k_notes') { n++; return n === 1 ? { success: true, karteSchema: 32, notes: [] } : { success: false, code: 'INTERNAL' }; }
    return { success: true };
  });
  w.KarteUI.open('C1', '会員', 'notes'); await settle();
  w.KarteUI.open('C1', '会員', 'notes'); await settle();
  const r = w.document.getElementById('karteRoot');
  [...r.querySelectorAll('button')].find((x) => x.textContent === '＋ メモを書く').click(); await settle();
  kPill(r, '食事').click();
  r.querySelectorAll('textarea')[0].value = 'x';
  [...r.querySelectorAll('button')].find((x) => x.textContent === '保存する').click();
  await settle();
  ok('9-5 ★前に読んだ版を、今回の読み取りが失敗したときに信用しない', !sent.some((x) => x.action === 'k_addNote'));
}

// ================= 10. トレーニングの記録（設計33 第1回） =================
{
  const SESS = [
    { session_id: 'S3', session_date: '2026-11-01', created_at: 300, author_trainer_id: 'T1', rev: 1, sets: [
      { exercise: 'スクワット', set_no: 1, weight_kg: 40, reps: 10 }, { exercise: 'スクワット', set_no: 2, weight_kg: 40, reps: 8 }, { exercise: 'ラットプルダウン', set_no: 1, weight_kg: 30, reps: 12 }] },
    { session_id: 'S2', session_date: '2026-11-01', created_at: 100, author_trainer_id: 'T1', rev: 1, sets: [{ exercise: 'ベンチプレス', set_no: 1, weight_kg: 20, reps: 10 }] },
    { session_id: 'S1', session_date: '2026-10-25', created_at: 50, author_trainer_id: 'T1', rev: 1, sets: [{ exercise: 'スクワット', set_no: 1, weight_kg: 35, reps: 10 }] },
  ];
  const { w } = boot(async () => ({ success: true }));
  const T = w.KarteUI._t;
  //   設計78：✓ はやめた。回数のあるセットは全部送る（重さが空＝自重0）。回数の無い種目は受付の版 33 でなければ送らず「記録しない」に数える
  const P10 = [{ exercise: 'A', sets: [{ w: 40, r: 10 }, { w: 40, r: 10 }, { w: 40, r: '' }] }, { exercise: 'B', sets: [{ w: '', r: 8 }] }, { exercise: 'C', sets: [{ w: 10, r: '' }] }, { exercise: ' ', sets: [{ w: 1, r: 1 }] }];
  ok('10-1 ★回数のあるセットは全部送る・回数の空のセットは送らない・種目名の無い種目は送らない（設計78）', JSON.stringify(T.buildPayload(P10))
     === JSON.stringify([{ exercise: 'A', sets: [{ weight: 40, reps: 10 }, { weight: 40, reps: 10 }] }, { exercise: 'B', sets: [{ weight: 0, reps: 8 }] }]), JSON.stringify(T.buildPayload(P10)));
  ok('10-1b ★送られない入力を数える（回数の空のセット1・版 33 でない端末の回数の無い種目1）', T.uncheckedCount(P10) === 2, String(T.uncheckedCount(P10)));
  ok('10-2 ★前回＝入力中の日付より前の、同じ日なら後に作った1回（session_id 単位で混ぜない）', T.prevSession(SESS, '2026-11-04').session_id === 'S3' && T.prevSession(SESS, '2026-11-01').session_id === 'S1');
  ok('10-3 種目の前回は日付より前だけ', T.prevOfExercise(SESS, 'スクワット', '2026-11-01').s.session_id === 'S1' && T.prevOfExercise(SESS, 'ベンチプレス', '2026-10-30') === null);
  const ps = T.partsSince(SESS, '2026-11-04');
  ok('10-4 部位ごとの経過は暦日・同じ日は「今日実施済み」', ps.find((x) => x.part === '脚・尻').text === '脚・尻 3日ぶり' && T.partsSince(SESS, '2026-11-01').some((x) => x.text === '脚・尻 今日実施済み'));
}
function trBoot(responder) {
  const env = boot(responder);
  env.w.state.trainerId = 'T1';
  return env;
}
const TR_HIST = [{ session_id: 'S3', session_date: '2026-11-01', created_at: 300, author_trainer_id: 'T1', rev: 1, sets: [
  { exercise: 'スクワット', set_no: 1, weight_kg: 40, reps: 10, e1rm: 53.3 }, { exercise: 'スクワット', set_no: 2, weight_kg: 40, reps: 8, e1rm: 50.7 }] }];
const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
//   前回の内容から始める＝「過去の記録から写す」画面（前回の日が最初から選ばれている）→「重量・回数ごと写す」（2026-11-05 モック K3/K3b）
const draftOf = (w) => JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1') || 'null');
async function fromPrev(root) {
  root.querySelector('button.k-pickgo').click(); await settle();
  btn(root, '重量・回数ごと写す').click(); await new Promise((r) => setTimeout(r, 40)); await settle();
  root.querySelector('button.k-excard').click(); await settle();   // 設計81：写した後は一覧から＝1つ目の種目のページを開く
}
{
  let addResp = { success: true, sessionId: 'N1' };
  const { w, sent } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') return addResp;
    return { success: true, notes: [] };
  });
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  let root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  const repsIn = () => [...root.querySelectorAll('input[aria-label$="回数"]')];
  ok('10-5 ★前回の内容を置く（2セット・✓ の印は無い＝設計78）', repsIn().length === 2 && !root.querySelector('button[aria-label$="実施済みにする"]'));
  btn(root, '＋ セット').click(); await settle();
  const ins = [...root.querySelectorAll('input[aria-label$="重量"]')];
  ok('10-6 ★セットを足すと直前のセットを複製', ins.length === 3 && ins[2].value === '40');
  const key = 'karte_tr_draft_v1:T1:C1';
  const dr = JSON.parse(w.localStorage.getItem(key) || 'null');
  ok('10-7 ★下書きはトレーナー×顧客の鍵で localStorage に・氏名を入れない', dr && dr.cid === 'C1' && dr.tid === 'T1' && !JSON.stringify(dr).includes('会員'), JSON.stringify(dr).slice(0, 200));
  //   2・3セット目の回数を消す（設計78：送らないのは回数の空のセットだけ）
  for (const k of [1, 2]) { const ri = repsIn()[k]; ri.value = ''; ri.dispatchEvent(new w.Event('input')); }
  await settle();
  //   開き直しても入力の途中が戻る
  w.KarteUI.open('C1', '会員', 'training'); await settle(); root = w.document.getElementById('karteRoot');
  openEx(w, 0);
  ok('10-8 ★開き直すと入力の途中が戻る', repsIn().length === 3 && repsIn()[0].value !== '' && repsIn()[1].value === '' && root.textContent.includes('途中を戻しました（'));   // 設計94：1行に短く
  //   1回目：通信の結果が分からない（BAD_RESPONSE）
  addResp = { success: false, code: 'BAD_RESPONSE' };
  btn(root, '保存する').click(); await settle();
  const s1 = sent.filter((x) => x.action === 'k_addTraining');
  ok('10-9 ★回数のある1セットだけを送る（設計78）', s1.length === 1 && s1[0].items.length === 1 && s1[0].items[0].sets.length === 1, JSON.stringify(s1[0] && s1[0].items));
  root = w.document.getElementById('karteRoot');
  ok('10-10 ★結果が分からないときは編集させず「同じ内容で送り直す」だけ', !!btn(root, '同じ内容で送り直す') && !root.querySelector('input[aria-label$="重量"]'));
  addResp = { success: true, sessionId: 'N1' };
  btn(root, '日別の記録を確かめる').click(); await new Promise((r) => setTimeout(r, 40)); await settle();
  root = w.document.getElementById('karteRoot');
  ok('10-10b 結果が分からないとき「日別の記録を確かめる」でトレーニングの画面に戻り日別の記録を開く', !!root.querySelector('.k-daycard.focus') && !!root.querySelector('.k-dayrow[aria-expanded="true"]') && !root.classList.contains('k-entry'));
  ok('10-10c ★戻ってきたときは途中の記録を自動で開き直さない（記録の画面から出られる）', !!btn(root, '記録の入力（途中）を開く'));
  btn(root, '記録の入力（途中）を開く').click(); await settle();
  btn(root, '同じ内容で送り直す').click(); await settle();
  const s2 = sent.filter((x) => x.action === 'k_addTraining');
  ok('10-11 ★送り直しは同じ送信番号・同じ中身', s2.length === 2 && s2[1].clientReqId === s2[0].clientReqId && JSON.stringify(s2[1].items) === JSON.stringify(s2[0].items));
  ok('10-12 成功したら下書きを消す', !w.localStorage.getItem(key));
  root = w.document.getElementById('karteRoot');
  ok('10-12b 保存の後は画面の中の2択（OS のダイアログを出さない）', root.textContent.includes('記録しました') && !!btn(root, '続けて指導メモを書く') && !!btn(root, '記録の一覧を見る'));
  btn(root, '続けて指導メモを書く').click(); await settle();
  root = w.document.getElementById('karteRoot');
  const ta = root.querySelectorAll('input[type="date"]')[0];
  ok('10-13 ★続けて指導メモを、記録した日付・トレーニングのタグで開く', ta && ta.value === s2[0].sessionDate && !!root.querySelector('button.k-pill.on'), ta && ta.value);
}
{
  //   はっきり断られたら pending を解き、次は新しい送信番号
  const { w, sent } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') return { success: false, code: 'TOTAL_SETS' };
    return { success: true };
  });
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  let root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  // 設計78：✓ はやめた（回数のあるセットはそのまま保存の対象）
  btn(root, '保存する').click(); await settle();
  const d1 = JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1'));
  ok('10-14 ★断られた（TOTAL_SETS）ら編集に戻り、送信番号を替え、理由を出す', d1 && !d1.pending && d1.reqId !== sent.filter((x) => x.action === 'k_addTraining')[0].clientReqId && w.alerts.some((a) => a.includes('60セット')));
  //   別の顧客の下書きは戻さない・送らない
  w.localStorage.setItem('karte_tr_draft_v1:T1:C2', JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: '2026-11-04', items: [{ exercise: 'X', sets: [{ w: 1, r: 1, done: true }] }], reqId: 'kzzzzzzzz', pending: null, at: Date.now() }));
  w.KarteUI.open('C2', '会員二', 'training'); await settle();
  root = w.document.getElementById('karteRoot');
  ok('10-15 ★中身の顧客が違う下書きは戻さない', !root.textContent.includes('入力の途中を戻しました'));
  //   期限切れの下書きは開いたときに消える
  w.localStorage.setItem('karte_tr_draft_v1:T1:C9', JSON.stringify({ v: 1, tid: 'T1', cid: 'C9', items: [], at: Date.now() - 25 * 3600 * 1000 }));
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  ok('10-16 ★24時間を過ぎた下書きは実際に消す', !w.localStorage.getItem('karte_tr_draft_v1:T1:C9'));
}
{
  //   トークン切れの退避：sessionStorage には中身を入れない
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') return { success: false, code: 'UNAUTHORIZED', detail: 'STALE_TOKEN' };
    return { success: true };
  });
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  // 設計78：✓ はやめた（回数のあるセットはそのまま保存の対象）
  btn(root, '保存する').click(); await settle();
  const ss = w.sessionStorage.getItem('karte_draft_v1') || '';
  const ld = JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1') || 'null');
  ok('10-17 ★トークン切れ：sessionStorage には記録の中身を入れず、端末の下書きに送った中身を固定', w.reloaded === 1 && !ss.includes('スクワット') && ld && ld.pending && ld.pending.payload.items.length === 1, ss);
}
{
  //   種目の選び方：この方の最近の種目が上・続けて足す（設計80：押したら足す。まとめて選んで足すはやめた）
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true }));
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  const sh = await openAdd(root, settle);
  ok('10-18 この方の最近の種目が出る（最近のタブ）', !!sh && sh.querySelector('button.k-addtab.on').textContent === '最近' && !!sh.querySelector('button.k-addbig[data-name="スクワット"]'));
  await setCont(w, root, true, settle);
  await addByName(w, root, 'スクワット', settle);
  await addByName(w, root, 'ベンチプレス', settle);
  await addDone(root, settle);
  const it19 = (draftOf(w) || { items: [] }).items;
  ok('10-19 ★続けて足す・その種目の前回の値を1セット目に入れる（前回なしは空）', it19.length === 2 && String(it19[0].sets[0].w) === '40' && it19[1].sets[0].w === '', JSON.stringify(it19));
  //   設計81：続けて足したら［完了］で最初に足した種目（スクワット）のページ。次の種目 › で次（ベンチプレス）
  ok('10-19b ★［完了］で最初に足した種目のページ（スクワット・前回の 40）だけが入力を持つ', root.querySelectorAll('input[aria-label$="重量"]').length === 1 && root.querySelector('.k-expage .k-pgname').textContent === 'スクワット' && root.querySelector('input[aria-label$="重量"]').value === '40');
  root.querySelector('.k-expage .k-pgnextbtn').click(); await settle();
  ok('10-19c 次の種目 › でベンチプレスのページ（前回なしは空）', root.querySelector('.k-expage .k-pgname').textContent === 'ベンチプレス' && root.querySelector('input[aria-label$="重量"]').value === '');
}

// ================= 11. 送っている途中（関門②） =================
{
  //   送信中に別の顧客を開いても、その顧客の下書きを触らない／連打しても1回だけ送る
  let release;
  const gate = new Promise((r) => { release = r; });
  const { w, sent } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') { await gate; return { success: true, sessionId: 'N9' }; }
    return { success: true };
  });
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  let root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  // 設計78：✓ はやめた（回数のあるセットはそのまま保存の対象）
  const save = btn(root, '保存する');
  save.click();
  save.disabled = false; save.click();   // ★ボタンを押せなくするだけでなく、送る処理そのものも2回目を止める
  await settle();
  ok('11-1 ★連打しても送るのは1回・送信中は入力を止める', sent.filter((x) => x.action === 'k_addTraining').length === 1 && root.querySelector('input[aria-label$="重量"]').disabled === true);
  //   応答の前に C2 を開き、C2 の下書きを置いておく
  const k2 = 'karte_tr_draft_v1:T1:C2';
  const d2 = JSON.stringify({ v: 1, tid: 'T1', cid: 'C2', sessionDate: '2026-11-04', items: [{ exercise: 'Y', sets: [{ w: 5, r: 5, done: false }] }], reqId: 'kc2c2c2c2', pending: null, at: Date.now() });
  w.localStorage.setItem(k2, d2);
  w.KarteUI.open('C2', '会員二', 'summary'); await settle();
  release(); await settle(); await settle();
  root = w.document.getElementById('karteRoot');
  ok('11-2 ★送信中に別の顧客を開いても、その顧客の下書きは消さない・画面も勝手に変えない', w.localStorage.getItem(k2) === d2 && !root.textContent.includes('記録しました'));
  ok('11-3 元の顧客の下書きは成功で消える', !w.localStorage.getItem('karte_tr_draft_v1:T1:C1'));
}
{
  //   控えを端末に残せないなら送らない
  const { w, sent } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true }));
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  // 設計78：✓ はやめた（回数のあるセットはそのまま保存の対象）
  const orig = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = function (k) { if (String(k).indexOf('karte_tr_draft_v1') === 0) throw new Error('quota'); return orig.apply(this, arguments); };
  btn(root, '保存する').click(); await settle();
  w.Storage.prototype.setItem = orig;
  ok('11-4 ★送信の控えを端末に残せないなら送らない', !sent.some((x) => x.action === 'k_addTraining') && w.alerts.some((a) => a.includes('控え')));
}
{
  //   操作の大きさ・行の幅（片手で使う）
  ok('11-5 ★押すものは44px以上（小さいボタン・選択肢・切り替え）', /k-btn\.small\{[^}]*min-height:44px/.test(SRC) && /k-pill\{[^}]*min-height:44px/.test(SRC) && /k-seg button\{[^}]*min-height:44px/.test(SRC));
  ok('11-6 セットの行は幅に合わせて縮む（はみ出さない）', /k-setrow\{display:grid;grid-template-columns:22px 58px minmax\(0,1fr\) minmax\(0,1fr\)/.test(SRC) && /k-setrow input\{box-sizing:border-box;width:100%;min-width:0/.test(SRC));
}

{
  //   送信中に別の顧客を開き、その後にトークン切れが返っても読み直さない
  let release; const gate = new Promise((r) => { release = r; });
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') { await gate; return { success: false, code: 'UNAUTHORIZED', detail: 'STALE_TOKEN' }; }
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: b.customerId, name: b.customerId === 'C2' ? '会員二' : '会員' }, consent: { state: 'none' }, profile: null, safetyBrief: null, lastNote: null, nextReservation: null };
    return { success: true };
  });
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  // 設計78：✓ はやめた（回数のあるセットはそのまま保存の対象）
  btn(root, '保存する').click(); await settle();
  w.KarteUI.open('C2', '会員二', 'summary'); await settle();
  release(); await settle(); await settle();
  const d1 = JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1') || 'null');
  ok('11-7 ★送信中に別の顧客を開いた後のトークン切れでは読み直さず、元の顧客の pending は残る', w.reloaded === 0 && d1 && d1.pending && w.document.getElementById('karteRoot').textContent.includes('会員二'));
}
{
  //   名前なしで開いた顧客の概要が、別の顧客を開いた後に届いても混ぜない
  let release; const gate = new Promise((r) => { release = r; });
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_summary' && b.customerId === 'C1') { await gate; return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員一' }, consent: { state: 'none' }, nextReservation: { startAt: Date.UTC(2026, 10, 9, 1) } }; }
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C2', name: '会員二' }, consent: { state: 'none' }, profile: null, safetyBrief: null, lastNote: null, nextReservation: null };
    return { success: true, sessions: [], karteSchema: 32 };
  });
  w.KarteUI.open('C1', '', 'training'); await settle();
  w.KarteUI.open('C2', '', 'contract'); await settle();
  release(); await settle(); await settle();
  const head = w.document.querySelector('#karteRoot .k-name').textContent;
  const chips = w.document.querySelector('#karteRoot .k-chips').textContent;
  ok('11-8 ★前の顧客の概要が遅れて届いても、いまの顧客の見出しに入れない（名前・次回の予約）', head === '会員二 様' && chips.includes('次回の予約なし') && !chips.includes('11/9'), head + ' / ' + chips);
}

{
  //   ★設計45・I79：予約の写しが書き込みに追いついていない間は「確認中」。要求には印 nextUnknownOk を載せる
  const sent = [];
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_summary') { sent.push(b); return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員' }, consent: { state: 'agreed' },
      profile: null, safetyBrief: null, lastNote: null, nextReservation: null, nextReservationUnknown: true }; }
    return { success: true, sessions: [], karteSchema: 32 };
  });
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  const chips = w.document.querySelector('#karteRoot .k-chips').textContent;
  ok('11-9 ★閉じている会員は「次回の予約：確認中」（「次回の予約なし」と言わない）', chips.includes('次回の予約：確認中') && !chips.includes('次回の予約なし'), chips);
  ok('11-10 ★概要の要求に nextUnknownOk を載せる（載せない古い画面には Worker が概要ごと失敗を返す）', sent.length >= 1 && sent.every((b) => b.nextUnknownOk === true), JSON.stringify(sent.map((b) => b.nextUnknownOk)));
}

// ================= 12. キーパッド・休憩の知らせ（2026-11-04 オーナー指示） =================
{
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true }));
  //   見える範囲（visualViewport）の身代わり
  const listeners = {};
  const vv = { height: 800, width: 390, offsetTop: 0, addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); }, removeEventListener() {} };
  Object.defineProperty(w, 'visualViewport', { value: vv, configurable: true });
  Object.defineProperty(w, 'innerHeight', { value: 800, configurable: true });
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  ok('12-1 開いたときは見える範囲の高さに合わせ、キーパッドの印は無い', root.style.height === '800px' && !root.classList.contains('k-kb'));
  vv.height = 460; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 40));
  ok('12-2 ★キーパッドが出たら（見える範囲が縮んだら）画面をその上に収め、下のタブを隠す印を付ける', root.style.height === '460px' && root.classList.contains('k-kb') && /#karteRoot\.k-kb \.k-tabs\{display:none;\}/.test(SRC));
  vv.height = 800; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 40));
  ok('12-3 キーパッドが閉じたら戻す', !root.classList.contains('k-kb'));
  const ins = [...root.querySelectorAll('.k-setrow input')];
  ins[0].focus();
  ins[0].dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  ok('12-4 ★キーパッドの「次へ」で重量→回数へ進む', w.document.activeElement === ins[1] && ins[0].getAttribute('enterkeyhint') === 'next');
  //   キーパッドが出ているとき、入力欄の上に「前へ／次へ／完了」（iPhone の数字キーパッドには「次へ」が無い）
  vv.height = 460; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 40));
  ins[1].focus(); await settle();
  const acc = root.querySelector('#kAccessory');
  ok('12-4b ★キーパッドが出て入力中は「前へ／次へ／完了」の帯を出す', !!acc && acc.textContent.includes('次へ') && acc.textContent.includes('完了'));
  const nextB = [...acc.querySelectorAll('button')].find((x) => x.textContent === '次へ');
  nextB.focus();   // ★押した瞬間にボタンへフォーカスが移る端末を再現
  nextB.click();
  ok('12-4c ★帯の「次へ」で次のセットの重量へ進む（ボタンにフォーカスが移っても）', w.document.activeElement === ins[2]);
  //   端末を回した（幅が変わった）ら基準を採り直す＝キーパッドと見誤らない
  vv.height = 800; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 40));
  //   回転の途中：先に見える範囲だけが横向きの値になり、innerHeight はまだ古い
  vv.width = 800; vv.height = 360; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 60));
  Object.defineProperty(w, 'innerHeight', { value: 360, configurable: true }); (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 60));
  ok('12-4d ★端末を回して縮んだのはキーパッドと見なさない（下のタブを隠さない）', !root.classList.contains('k-kb'), root.className);
  vv.width = 390; Object.defineProperty(w, 'innerHeight', { value: 800, configurable: true }); vv.height = 800; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 600));
  vv.height = 460; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 40));
  ok('12-4e ★回転を戻した後でも、キーパッドは正しく見分ける', root.classList.contains('k-kb'));
  vv.height = 800; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 40));
  //   回転の直後（0.5秒以内）に入力欄を触ってキーパッドが出た
  ins[0].blur();
  vv.width = 800; vv.height = 360; Object.defineProperty(w, 'innerHeight', { value: 360, configurable: true }); (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 60));
  ins[0].focus(); vv.height = 200; (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 60));
  ok('12-4f ★回転の直後にキーパッドが出ても見分ける（帯も出る）', root.classList.contains('k-kb') && !!root.querySelector('#kAccessory'), root.className);
  vv.width = 390; vv.height = 800; Object.defineProperty(w, 'innerHeight', { value: 800, configurable: true }); ins[0].blur(); (listeners.resize || []).forEach((f) => f()); await new Promise((r) => setTimeout(r, 600));
  ok('12-5 入力欄は16px以上（iPhone で触った瞬間に拡大しない）', /k-setrow input\{[^}]*font-size:1[6-9]px/.test(SRC) && /k-field input[^{]*\{[^}]*font-size:16px/.test(SRC) && !/font-size:15px;font-family:inherit;color:var\(--k-ink\)/.test(SRC));
  //   休憩おわり：長い振動・音・点滅
  let vib = null; w.navigator.vibrate = (p) => { vib = p; return true; };
  //   設計78：休憩タイマーは回数の欄を確定したとき（change・値あり）に数え始める（✓ の代わり）
  root.querySelector('input[aria-label="1セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();
  const restBox = [...root.querySelectorAll('div')].find((x) => x.textContent.startsWith('休憩 '));
  ok('12-6 回数の欄を確定すると休憩タイマーが出る（設計78）', !!restBox);
  //   時刻を進めて終わらせる：振動は1回だけ・点滅の印・「休憩おわり」は残る
  const realNow = w.Date.now; let vibN = 0; w.navigator.vibrate = (p) => { vib = p; vibN++; return true; };
  w.Date.now = () => realNow() + 200000;
  await new Promise((r) => setTimeout(r, 1300));
  const doneBox = [...root.querySelectorAll('div.k-restbar')].find((x) => x.textContent.startsWith('休憩おわり'));   // 設計93：帯は下の箱の中
  ok('12-6b ★休憩が終わると長い振動を1回・点滅・「休憩おわり」を残す', JSON.stringify(vib) === '[600,200,600,200,600]' && vibN === 1 && doneBox && doneBox.classList.contains('k-rest-done'), JSON.stringify(vib) + ' n=' + vibN);
  w.Date.now = realNow;
  w.KarteUI.close && w.KarteUI.close();
}
ok('12-7 ★休憩おわりの振動は長め（0.6秒×3回）・音と点滅もある（iPhone は振動できないため）', /navigator\.vibrate\(\[600, 200, 600, 200, 600\]\)/.test(SRC) && /function beep\(\)/.test(SRC) && /k-rest-done/.test(SRC));
ok('12-8 ★予約画面全体の viewport は変えない（会員の画面に効くため）', !/interactive-widget/.test(HTML));

// ================= 13. 戻る・進む（スワイプ・LIFF を閉じない） =================
{
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'none' }, profile: null, safetyBrief: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    return { success: true, notes: [], contracts: [] };
  });
  const pop = () => new Promise((r) => setTimeout(r, 30));
  const start = w.history.length;
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  [...w.document.querySelectorAll('#karteRoot .k-tab')].find((x) => x.textContent === 'トレーニング').click(); await settle();
  [...w.document.querySelectorAll('#karteRoot .k-tab')].find((x) => x.textContent === '契約・会員').click(); await settle();
  ok('13-1 ★画面を移るたびに履歴に積む（顧客ID・タブだけ・氏名は入れない）', w.history.length === start + 3 && w.history.state.karte === 1 && w.history.state.tab === 'contract' && !JSON.stringify(w.history.state).includes('会員'), JSON.stringify(w.history.state));
  w.history.back(); await pop(); await settle();
  ok('13-2 ★戻る（端末のスワイプ・戻るボタン）で前のタブへ。カルテは閉じない', !!w.document.getElementById('karteRoot') && w.document.querySelector('#karteRoot .k-tab.on').textContent === 'トレーニング');
  w.history.forward(); await pop(); await settle();
  ok('13-3 進むで次のタブへ', w.document.querySelector('#karteRoot .k-tab.on').textContent === '契約・会員');
  //   画面の中の横スワイプ
  const root = w.document.getElementById('karteRoot');
  const touch = (type, x, y) => { const tgt = w.document.querySelector('#karteRoot .k-body'); const ev = new w.Event(type, { bubbles: true }); ev.touches = type === 'touchend' ? [] : [{ clientX: x, clientY: y }]; ev.changedTouches = [{ clientX: x, clientY: y }]; tgt.dispatchEvent(ev); };
  touch('touchstart', 60, 300); touch('touchend', 220, 310); await pop(); await settle();
  ok('13-4 ★画面の中で左→右にスワイプすると戻る', w.document.querySelector('#karteRoot .k-tab.on').textContent === 'トレーニング');
  touch('touchstart', 300, 300); touch('touchend', 120, 305); await pop(); await settle();
  ok('13-5 ★右→左にスワイプすると進む（2026-11-05 オーナー確認）', w.document.querySelector('#karteRoot .k-tab.on').textContent === '契約・会員');
  touch('touchstart', 60, 300); touch('touchend', 120, 420); await pop(); await settle();
  ok('13-6 縦に大きく動いたもの（スクロール）は戻らない', w.document.querySelector('#karteRoot .k-tab.on').textContent === '契約・会員');
  //   いちばん前まで戻るとカルテを閉じる（予約画面に戻る・LIFF は閉じない）
  w.history.go(-3); await pop(); await settle();
  ok('13-7 ★カルテに入る前まで戻るとカルテを閉じる（LIFF は閉じない）', !w.document.getElementById('karteRoot'));
}
{
  //   入力中に戻ろうとしたら確かめる
  let asked = 0;
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'none' }, profile: { rev: 1, hearing: {} }, safetyBrief: null, lastNote: null, nextReservation: null };
    return { success: true };
  });
  w.confirm = (m) => { if (String(m).includes('入力中')) { asked++; return false; } return true; };
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, 'ヒアリングを').click(); await settle();
  kPill(root, 'ダイエット').click();
  w.history.back(); await new Promise((r) => setTimeout(r, 30)); await settle();
  ok('13-8 ★入力中に戻ろうとしたら確かめ、やめたらその画面に留まる', asked === 1 && root.textContent.includes('ヒアリングを保存'));
}

{
  //   「進む」を途中でやめても、閉じるボタンで予約画面まで正しく戻る／ヒアリング・安全面に戻ったらその画面が出る
  let cancel = false;
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'agreed' }, profile: { rev: 1, hearing: {} }, safetyBrief: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_safety') return { success: true, karteSchema: 32, consent: 'agreed', safety: null };
    return { success: true, notes: [], contracts: [] };
  });
  w.confirm = (m) => (String(m).includes('入力中') ? !cancel : true);
  const pop = () => new Promise((r) => setTimeout(r, 40));
  const start = w.history.length;
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  let root = w.document.getElementById('karteRoot');
  btn(root, 'ヒアリングを').click(); await settle();
  [...root.querySelectorAll('.k-tab')].find((x) => x.textContent === '契約・会員').click(); await settle();
  w.history.back(); await pop(); await settle(); await settle();
  root = w.document.getElementById('karteRoot');
  ok('13-9 ★戻るとヒアリングの画面が出る（概要に落ちない）', root.textContent.includes('ヒアリングを保存'), root.textContent.slice(0, 80));
  w.history.back(); await pop(); await settle();   // 概要へ
  btn(root, '編集 ›').click(); await settle();
  [...root.querySelectorAll('.k-tab')].find((x) => x.textContent === '契約・会員').click(); await settle();
  w.history.back(); await pop(); await settle(); await settle();
  ok('13-10 ★戻ると安全面の画面が出る', w.document.getElementById('karteRoot').textContent.includes('痛み・不調'));
  //   進むを、入力中なのでやめる
  w.history.back(); await pop(); await settle();   // 概要
  btn(w.document.getElementById('karteRoot'), 'ヒアリングを').click(); await settle();   // 新しい枝：概要→ヒアリング
  [...w.document.querySelectorAll('#karteRoot button.k-pill')].find((x) => x.textContent === 'ダイエット').click();
  cancel = true;
  w.history.back(); await pop(); await pop(); await settle();
  ok('13-11 入力中に戻るのをやめると、その画面に留まる', w.document.getElementById('karteRoot').textContent.includes('ヒアリングを保存'));
  cancel = false;
  const st = w.history.state;
  w.document.querySelector('#karteRoot .k-back').click(); await pop(); await pop(); await settle();
  ok('13-12 ★やめた後でも、閉じるボタンでカルテに入る前まで戻って閉じる（履歴の数え方が崩れない）', !w.document.getElementById('karteRoot') && !(w.history.state && w.history.state.karte), JSON.stringify(st) + ' → ' + JSON.stringify(w.history.state));
}

{
  //   「進む」を入力中なのでやめた後も、閉じるボタンで予約画面まで正しく戻る
  let cancel = false;
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'none' }, profile: { rev: 1, hearing: {} }, safetyBrief: null, lastNote: null, nextReservation: null };
    return { success: true, notes: [], contracts: [] };
  });
  w.confirm = (m) => (String(m).includes('入力中') ? !cancel : true);
  const pop = () => new Promise((r) => setTimeout(r, 40));
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  [...w.document.querySelectorAll('#karteRoot .k-tab')].find((x) => x.textContent === '契約・会員').click(); await settle();
  w.history.back(); await pop(); await settle();   // 概要（進む先＝契約がある）
  btn(w.document.getElementById('karteRoot'), 'ヒアリングを').click(); await settle();   // 進む先を捨てて概要→ヒアリング
  w.history.back(); await pop(); await settle();   // 概要（進む先＝ヒアリング）
  const root = w.document.getElementById('karteRoot');
  //   ★概要は読むだけになり入力欄が無い（2026-11-05）＝本体で入力の合図を出して「入力中」にする（確かめたいのは進むの取り消し）
  (root.querySelector('textarea, input') || root.querySelector('.k-body')).dispatchEvent(new w.Event('input', { bubbles: true }));   // 入力中にする
  cancel = true;
  w.history.forward(); await pop(); await pop(); await settle();
  cancel = false;
  ok('13-13 入力中に進むのをやめると、その画面に留まる', !w.document.getElementById('karteRoot').textContent.includes('ヒアリングを保存'));
  w.document.querySelector('#karteRoot .k-back').click(); await pop(); await pop(); await settle();
  ok('13-14 ★進むをやめた後でも、閉じるボタンでカルテに入る前まで戻って閉じる', !w.document.getElementById('karteRoot') && !(w.history.state && w.history.state.karte), JSON.stringify(w.history.state));
}

{
  //   スクロールの位置：端末の戻るで離れた画面も、進んで戻ると同じ位置。別の画面には当てない
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'none' }, profile: null, safetyBrief: null, lastNote: null, nextReservation: null };
    return { success: true, notes: [], contracts: [] };
  });
  const pop = () => new Promise((r) => setTimeout(r, 40));
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  [...w.document.querySelectorAll('#karteRoot .k-tab')].find((x) => x.textContent === '契約・会員').click(); await settle();
  const root = w.document.getElementById('karteRoot');
  root.scrollTop = 300; root.dispatchEvent(new w.Event('scroll')); await new Promise((r) => setTimeout(r, 220));
  ok('13-15 ★いまの画面のスクロール位置を、いまの履歴に残し続ける', w.history.state.scroll === 300, JSON.stringify(w.history.state));
  w.history.back(); await pop(); await settle();
  w.history.forward(); await pop(); await settle();   // 契約（300）に戻る＝当て直しが予約される
  [...w.document.querySelectorAll('#karteRoot .k-tab')].find((x) => x.textContent === '指導の履歴').click(); await settle();   // すぐ別の画面へ
  root.scrollTop = 0;
  await new Promise((r) => setTimeout(r, 1100));
  ok('13-16 ★戻した位置の当て直しは、別の画面には当てない', root.scrollTop === 0);
}

// ================= 14. セットごとのメモ =================
{
  const HIST2 = [{ session_id: 'S5', session_date: '2026-11-01', created_at: 1, author_trainer_id: 'T1', rev: 1, sets: [
    { exercise: 'スクワット', set_no: 1, weight_kg: 40, reps: 10, e1rm: 53.3, note: null }, { exercise: 'スクワット', set_no: 2, weight_kg: 40, reps: 8, e1rm: 50.7, note: '最後の2回は補助' }] }];
  const { w, sent } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: HIST2, best: [] };
    if (b.action === 'k_addTraining') return { success: true, sessionId: 'N2' };
    return { success: true };
  });
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  let root = w.document.getElementById('karteRoot');
  ok('14-1 日別・種目別に、保存したセットのメモが出る（前回の表示にも）', root.textContent.includes('2セット目：最後の2回は補助'));
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  ok('14-1b 設計94：種目のページの前回の行はやめた＝前回のセットのメモは記録の一覧で見る（種目のページには出さない）', !root.textContent.includes('（メモ：最後の2回は補助）'));
  ok('14-2 ★前回の内容で始めてもメモは写さない（その日の出来事なので）', !root.querySelector('input[data-memo]'));
  root.querySelector('button[aria-label^="1セット目のメモ"]').click(); await settle();
  const mi = root.querySelector('input[data-memo="0:0"]');
  ok('14-3 ✎でそのセットのメモ欄が開き、そこに入力できる', !!mi && w.document.activeElement === mi);
  mi.value = 'フォーム良好'; mi.dispatchEvent(new w.Event('input', { bubbles: true }));
  const dr = JSON.parse(w.localStorage.getItem('karte_tr_draft_v1:T1:C1'));
  ok('14-4 ★メモも端末の下書きに残る', dr.items[0].sets[0].note === 'フォーム良好');
  btn(root, '＋ セット').click(); await settle();
  ok('14-5 セットを複製してもメモは写さない', !root.querySelector('input[data-memo="0:2"]'));
  btn(root, '保存する').click(); await settle();
  const p = sent.filter((x) => x.action === 'k_addTraining').pop();
  ok('14-6 ★メモはそのセットに付けて送る（空のメモは送らない）・回数のある3セットを全部送る（設計78）', p && p.items[0].sets.length === 3 && p.items[0].sets[0].note === 'フォーム良好' && !('note' in p.items[0].sets[1]) && !('note' in p.items[0].sets[2]), JSON.stringify(p && p.items));
  ok('14-7 メモ欄は200字まで・16px', /maxlength: '200'/.test(SRC) && /k-setnote input\{[^}]*font-size:16px/.test(SRC));
}

{
  //   メモ欄の真下に注記・よく使うメモ・記録されない入力の警告
  const { w, sent } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true, sessionId: 'N3' }));
  let msgs = []; w.confirm = (m) => { msgs.push(String(m)); return false; };
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  //   2セット目は数字を消して「メモだけ」にする
  for (const lab of ['2セット目の重量', '2セット目の回数']) { const x = root.querySelector('input[aria-label="' + lab + '"]'); x.value = ''; x.dispatchEvent(new w.Event('input', { bubbles: true })); }
  root.querySelector('button[aria-label^="2セット目のメモ"]').click(); await settle();
  const note = root.querySelector('.k-setnote');
  //   2026-12-04d 案A：注意は欄の下の行でなく入力欄の placeholder（I55）・定型のボタンはやめた
  const memoIn = root.querySelector('input[data-memo="0:1"]');
  ok('14-8 ★セットのメモの入力欄の placeholder に「痛み・服薬は「注意すること」へ」（I55）', !!memoIn && memoIn.getAttribute('placeholder') === 'メモ（痛み・服薬は「注意すること」へ）', memoIn && memoIn.getAttribute('placeholder'));
  memoIn.value = 'テンポ遅め'; memoIn.oninput();
  ok('14-9 メモは入力1行で入る', root.querySelector('input[data-memo="0:1"]').value === 'テンポ遅め');
  ok('14-10 定型のメモのボタンは出さない（健康の言葉の選択肢も無い）', !note.querySelector('.k-memochips') && !/var MEMO_PRESETS/.test(SRC));
  btn(root, '保存する').click(); await settle();
  ok('14-11 ★回数の空のメモだけのセットは「記録されない入力」として保存の前に知らせる（やめたら送らない・設計78）', msgs.some((m) => m.includes('記録されない入力が 1 件')) && !sent.some((x) => x.action === 'k_addTraining'), msgs.join(' / '));
  //   設計55（2026-11-24）：セットを消すボタンは全部の幅でメモ欄の中（✎ の右に × を置かない）＝5列が既定。狭い端末は数字の欄をさらに広く取る
  ok('14-12 セットの行は全部の幅で5列（✓ の列をやめた＝設計78・設計93 で前回の列・× を行に置かない）・380px 以下は余白を詰めて数字の欄を広く取る', /#karteRoot \.k-setrow\{display:grid;grid-template-columns:22px 58px minmax\(0,1fr\) minmax\(0,1fr\) 44px;/.test(SRC) && /@media \(max-width:380px\)\{[^}]*k-setrow\{grid-template-columns:20px 50px minmax\(0,1fr\) minmax\(0,1fr\) 44px;/.test(SRC) && !/class: 'k-setdel'/.test(SRC));
}

{
  //   計算後の見た目で確かめる（CSS の強さの取り違えは文字列の検査では見つからない）
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true }));
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  root.querySelector('button[aria-label^="1セット目のメモ"]').click(); await settle();
  ok('14-13 ★広い画面でもセットを消すボタンは無い（行に × も、✎ の中の「このセットを消す」も無い・2026-12-03 オーナー）', !root.querySelector('.k-setdel2') && !root.querySelector('.k-setdel') && !btn(root, 'このセットを消す'));
}

{
  //   ★はみ出し（2026-11-04g・iPhone で日付の欄がカードの右端を越え、日付の下に空の緑の帯が出た）
  //     計算後の見た目で確かめる（inline に display を2つ書くと後が勝つ、は文字列の検査では見つからない）
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : b.action === 'k_body' ? { success: true, ready: true, rows: [], raw: [] } : { success: true }));
  w.confirm = () => true;
  //   ★今日の記録の日付は見出しに移った（2026-11-05 モック K3）＝日付の欄の見た目は体組成の記入画面で確かめる
  w.KarteUI.open('C1', '会員', 'body'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 測定を記録').click(); await settle();
  const date = root.querySelector('.k-field input[type="date"]');
  const cs = date && w.getComputedStyle(date);
  ok('15-1 ★日付の欄は最小幅0・ブロック・幅100%（iOS の固有の最小幅で親を越えない）', !!cs && cs.minWidth === '0px' && cs.display === 'block' && cs.width === '100%' && cs.maxWidth === '100%', cs && [cs.minWidth, cs.display, cs.width, cs.maxWidth].join(' '));
  ok('15-2 ★date/time 入力の固有の見た目を外す（-webkit-appearance と appearance）', /input\[type=date\],#karteRoot input\[type=time\]\{[^}]*-webkit-appearance:none;appearance:none;/.test(SRC) && /::-webkit-date-and-time-value[^{]*\{[^}]*text-align:left/.test(SRC));
  ok('15-3 日付の欄も押しやすい高さ（44px 以上）・16px（触って拡大しない）', !!cs && parseInt(cs.minHeight, 10) >= 44 && cs.fontSize === '16px', cs && cs.minHeight + ' ' + cs.fontSize);
  const lab = date && date.closest('.k-field');
  ok('15-4 入力の枠（label）も最小幅0（grid の中で縮める）', !!lab && w.getComputedStyle(lab).minWidth === '0px');
  ok('15-5 grid の子は最小幅0（2列・3列の中の日付・数字の欄が列を越えない）', /\.k-grid2>\*,#karteRoot \.k-grid3>\*\{min-width:0;\}/.test(SRC));
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  btn(root, '＋ 今日の記録').click(); await settle();
  const rb = root.querySelector('.k-restbar');
  ok('15-6 ★休憩を数えていないときは、休憩の帯を出さない（空の緑の帯）', !!rb && rb.children.length === 0 && w.getComputedStyle(rb).display === 'none', rb && w.getComputedStyle(rb).display);
  if (rb) { rb.style.display = ''; }
  ok('15-6b ★inline の display が外れても、中身が空なら帯は出ない（二重の守り）', !!rb && w.getComputedStyle(rb).display === 'none', rb && w.getComputedStyle(rb).display);
  if (rb) { rb.style.display = 'none'; }
  ok('15-7 ★休憩の帯は inline に display を2つ書かない（後の flex が勝って空のまま出る）', !/display:none;[^']*display:flex/.test(SRC));
  await fromPrev(root);
  root.querySelector('input[aria-label="1セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：✓ の代わりに回数の欄の確定で休憩を数える
  const rb2 = root.querySelector('.k-restbar');
  ok('15-8 回数の欄の確定で休憩の帯が出る（設計78・横並び＝「止める」が右端）', !!rb2 && rb2.textContent.includes('休憩') && w.getComputedStyle(rb2).display === 'flex', rb2 && w.getComputedStyle(rb2).display);
  ok('15-9 長い英数字（種目名・メモ）は途中で折り返す', /#karteRoot\{overflow-wrap:anywhere;/.test(SRC));
  //   ★休憩中に上の「記録の入力」をもう一度押す＝記録の欄が作り直される。帯を置く前に進めると、外れた帯と見なして黙って止まっていた（関門②）
  //     （タブを移ったときに消すのは設計33 §9-7 の仕様）
  //   ★2026-11-05 今日の記録は専用の画面になり「上のボタンで作り直す」経路は無い。休憩中に記録欄が描き直される操作（セットを足す）で確かめる
  const again = btn(root, '＋ セット');
  if (again) again.click(); await settle();
  await new Promise((r) => setTimeout(r, 650));
  const rb3 = root.querySelector('.k-restbar');
  ok('15-11 ★休憩中に記録の欄が描き直されても、休憩の帯が出たまま数え続ける', !!again && !!rb3 && rb3.isConnected && rb3.textContent.includes('休憩 ') && w.getComputedStyle(rb3).display === 'flex', rb3 && (rb3.textContent + ' ' + w.getComputedStyle(rb3).display));
  const tab = root.querySelector('.k-tab');
  const tcs = tab && w.getComputedStyle(tab);
  //   設計55（2026-11-24 オーナー）：14px では「トレーニ/ング」が2行に折れた＝上にアイコン・下にラベル1行（11px・折り返さない）。押せる高さは56px以上のまま
  ok('15-12 ★下のタブはアイコン＋ラベル1行（11px・折り返さない）・押せる高さ56px以上', !!tcs && parseFloat(tcs.fontSize) === 11 && tcs.whiteSpace === 'nowrap' && parseInt(tcs.minHeight, 10) >= 56 && !!tab.querySelector('svg'), tcs && tcs.fontSize + ' ' + tcs.minHeight + ' ' + tcs.whiteSpace);
  ok('15-10 ★予約画面全体の viewport は変えない（会員の画面に効くため）', HTML.includes('<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">'));
}

// ================= 16. 整理案（2026-11-05）：書くのは上のボタン→専用の記入画面・戻ると元のタブ =================
{
  const { w, sent } = trBoot(async (b) => {
    if (b.action === 'k_summary') return { success: true, karteSchema: 32, customer: { customerId: 'C1', name: '会員' }, assigned: true, consent: { state: 'agreed' }, profile: null, safetyBrief: null, lastNote: null, nextReservation: null };
    if (b.action === 'k_body') return { success: true, ready: true, rows: [{ d: '2026-11-01', w: 70.3, pbf: 27.8 }], raw: [] };
    if (b.action === 'k_notes') return { success: true, karteSchema: 32, notes: [] };
    if (b.action === 'k_addMeasurement') return { success: true, id: 'm1', rev: 1 };
    return { success: true };
  });
  const pop = () => new Promise((r) => setTimeout(r, 40));
  w.KarteUI.open('C1', '会員', 'body'); await settle();
  let root = w.document.getElementById('karteRoot');
  ok('16-1 ★体組成：上に「＋ 測定を記録」・記入欄はタブの画面に置かない', !!btn(root, '＋ 測定を記録') && !root.textContent.includes('保存する'));
  btn(root, '＋ 測定を記録').click(); await settle();
  ok('16-2 押すと記入画面（履歴に積む＝戻るで閉じられる）', root.textContent.includes('保存する') && w.history.state.sub === 'measure' && w.history.state.tab === 'body');
  w.history.back(); await pop(); await settle();
  root = w.document.getElementById('karteRoot');
  ok('16-3 ★戻ると体組成の画面（カルテは閉じない）', !!root && !!btn(root, '＋ 測定を記録') && !root.textContent.includes('保存する'));
  w.history.forward(); await pop(); await settle();
  root = w.document.getElementById('karteRoot');
  ok('16-4 進むと記入画面に戻る', root.textContent.includes('保存する'));
  root.querySelectorAll('input[type=number]')[0].value = '70.1';
  btn(root, '保存する').click(); await settle();
  ok('16-5 保存すると送って体組成の画面へ', sent.some((x) => x.action === 'k_addMeasurement') && !!btn(w.document.getElementById('karteRoot'), '＋ 測定を記録'));
  w.KarteUI.open('C1', '会員', 'notes'); await settle();
  root = w.document.getElementById('karteRoot');
  ok('16-6 ★指導の履歴：上に「＋ メモを書く」・記入欄はタブの画面に置かない', !!btn(root, '＋ メモを書く') && !root.textContent.includes('保存する'));
  btn(root, '＋ メモを書く').click(); await settle();
  ok('16-7 押すと記入画面・版を読み直す', root.textContent.includes('保存する') && w.history.state.sub === 'note' && sent.filter((x) => x.action === 'k_notes').length >= 2);
  w.history.back(); await pop(); await settle();
  ok('16-8 戻ると指導の履歴の画面', !!btn(w.document.getElementById('karteRoot'), '＋ メモを書く'));
}

// ================= 17. 休憩：回数を確定したセットの真下（設計78）・秒数は種目ごと（15/30/60/90・基本60）（2026-11-05 オーナー） =================
{
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true }));
  w.confirm = () => true;
  try { w.localStorage.removeItem('karte_rest_ex'); } catch (e) {}
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  const sel = root.querySelector('select[aria-label="スクワットの休憩の秒数"]');
  ok('17-1 ★休憩の秒数は種目の欄の中・選べるのは15/30/60/90秒・基本は60秒', !!sel && [...sel.options].map((o) => o.value).join(',') === '15,30,60,90' && sel.value === '60');
  ok('17-2 記録欄全体の秒数の選択は無くした（種目ごとに一本化）', !root.querySelector('select[aria-label="休憩の秒数"]'));
  sel.value = '30'; sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  ok('17-3 選んだ秒数はその種目に覚える（端末）', JSON.parse(w.localStorage.getItem('karte_rest_ex') || '{}')['スクワット'] === 30);
  root.querySelector('input[aria-label="2セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：✓ の代わりに回数の欄の確定で休憩を数える
  let bar = root.querySelector('.k-restbar');
  ok('17-4 ★回数を確定したセットの休憩が始まる（設計78）・帯は画面の下の箱（設計93）', !!bar && bar.getAttribute('data-rest-si') === '1' && !!bar.closest('.k-kpdock') && bar.textContent.includes('休憩 0:'), bar && bar.textContent);
  ok('17-5 ★その種目の秒数で数える（30秒）', /休憩 0:(30|29)/.test(bar.textContent), bar.textContent);
  root.querySelector('input[aria-label="1セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：✓ の代わりに回数の欄の確定で休憩を数える
  bar = root.querySelector('.k-restbar');
  ok('17-6 次に回数を確定したセットの休憩に替わる（設計93：位置の印が移る）', bar.getAttribute('data-rest-si') === '0');
  const w2sel = root.querySelectorAll('select[aria-label$="の休憩の秒数"]');
  //   設計55：秒数は「＋ セット」と同じ行・終了音は上部に1つ（端末で1つの設定）
  const sndB = [...root.querySelectorAll('button')].filter((x) => x.textContent.indexOf('終了音') === 0);
  ok('17-7 休憩の秒数は種目ごとに1つ（「＋ セット」の行）・終了音は上部に1つ', w2sel.length === 1 && w2sel[0].parentNode.textContent.includes('＋ セット') && sndB.length === 1 && !sndB[0].closest('[data-ei]'));
  w.KarteUI.close && w.KarteUI.close();
}

// ================= 18. 過去の記録から写す（2026-11-05 オーナー・モック K3b＝専用の画面） =================
{
  const HIST2 = [
    { session_id: 'P2', session_date: '2026-10-29', created_at: 200, author_trainer_id: 'T1', rev: 1, sets: [
      { exercise: 'ラットプルダウン', set_no: 1, weight_kg: 30, reps: 12 }, { exercise: 'ラットプルダウン', set_no: 2, weight_kg: 30, reps: 10 }] },
    { session_id: 'P1', session_date: '2026-10-25', created_at: 100, author_trainer_id: 'T1', rev: 1, sets: [
      { exercise: 'スクワット', set_no: 1, weight_kg: 50, reps: 10 }, { exercise: 'ヒップスラスト', set_no: 2, weight_kg: 40, reps: 12 }] }];
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: HIST2, best: [] } : { success: true }));
  w.confirm = () => true;
  try { w.localStorage.removeItem('karte_tr_draft_v1:T1:C1'); } catch (e) {}
  const pop = () => new Promise((r) => setTimeout(r, 40));
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  ok('18-0 ★今日の記録は専用の画面（ネイビーの見出し・名前と日付・下のタブは隠す）', root.classList.contains('k-entry') && root.querySelector('.k-entrytitle').textContent === '今日の記録' && / 様 ／ \d+\/\d+\(.\)/.test(root.querySelector('.k-entrydate').textContent) && w.getComputedStyle(root.querySelector('.k-tabs')).display === 'none');
  root.querySelector('button.k-pickgo').click(); await settle();
  const cards = () => [...root.querySelectorAll('button.k-pick')];
  const items = () => (draftOf(w) || { items: [] }).items;
  ok('18-1 ★写す画面は専用の画面・新しい順・部位が付く・前回の日が最初から選ばれている', root.querySelector('.k-entrytitle').textContent === '過去の記録から写す' && w.history.state.sub === 'trpick' && cards().length === 2 && cards()[0].textContent.includes('10/29') && cards()[0].getAttribute('aria-pressed') === 'true' && cards()[0].textContent.includes('背中') && cards()[1].textContent.includes('脚・尻'), cards().map((x) => x.textContent).join(' | '));
  w.history.back(); await pop(); await settle();
  ok('18-2 写さずに戻ると今日の記録の画面・何も足さない', w.history.state.sub === 'trform' && items().length === 0);
  await fromPrev(root);
  ok('18-3 ★写すと今日の記録の画面に戻り、前回（10/29）の重量・回数が入る（✓ の鍵は持たない＝設計78）', w.history.state.sub === 'trform' && JSON.stringify(items()) === JSON.stringify([{ exercise: 'ラットプルダウン', sets: [{ w: 30, r: 12 }, { w: 30, r: 10 }] }]), JSON.stringify(items()));
  //   2026-11-25 オーナー：1件以上のときは「＋ 種目を足す」だけ。下の追加の取り込み・前回から写すは出さず、音声は上の1つ（写して足す 18-4〜18-6・18-8 は入口ごと外した）
  ok('18-4 ★1件以上：下に「前回から写す」「＋ 音声・メモを追加で取り込む」が無い・（この検査は版32＝音声のボタンは版33から）', !root.querySelector('button.k-pickgo') && !root.querySelector('.k-more button') && root.querySelectorAll('button.k-voicelog').length <= 1);
  const date = root.querySelector('input.k-dateover');
  date.value = '2026-10-28'; date.dispatchEvent(new w.Event('change', { bubbles: true })); await settle();
  ok('18-7 見出しの日付を押して変えられる（見出しの表示も変わる）', root.querySelector('.k-entrydate').textContent.includes('10/28(水) ▾'));
  w.KarteUI.close && w.KarteUI.close();
}
{
  //   休憩中に前のセットを消す／休憩中のセットを消す（関門②）
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true }));
  w.confirm = () => true;
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);   // スクワット 2セット
  btn(root, '＋ セット').click(); await settle();   // 3セット
  root.querySelector('input[aria-label="3セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：✓ の代わりに回数の欄の確定で休憩を数える
  //   設計55→2026-12-03：セットを消すのは左へ滑らせる操作だけ（✎ の中の「このセットを消す」は外した）
  await swipeLeft(w, setRow(root, 0, 0), settle);   // 2026-12-03：消すのは左へ滑らせる操作だけ
  let bar = root.querySelector('.k-restbar');
  ok('17-8 ★休憩中に前のセットを消しても、休憩は休憩中のセット（いまの2セット目）に付いたまま（設計93：位置の印・帯は下の箱）', bar.getAttribute('data-rest-si') === '1' && bar.textContent.includes('休憩'), bar.getAttribute('data-rest-si'));
  await swipeLeft(w, setRow(root, 0, 1), settle);
  bar = root.querySelector('.k-restbar');
  ok('17-9 ★休憩中のセットそのものを消したら止める（別のセットの下に出さない）', bar.children.length === 0 && w.getComputedStyle(bar).display === 'none');
  w.KarteUI.close && w.KarteUI.close();
}

{
  //   開いただけの空の下書きでは、次にタブを開いたとき自動で記録の画面を開かない（種目が入っていれば開く＝従来どおり）
  const { w } = trBoot(async (b) => (b.action === 'k_training' ? { success: true, karteSchema: 32, sessions: TR_HIST, best: [] } : { success: true }));
  w.confirm = () => true;
  try { w.localStorage.removeItem('karte_tr_draft_v1:T1:C1'); } catch (e) {}
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  ok('18-9 ★開いただけ（空）なら次は自動で開かない・「＋ 今日の記録」のまま', !root.classList.contains('k-entry') && !!btn(root, '＋ 今日の記録'));
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  w.KarteUI.open('C1', '会員', 'summary'); await settle();
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const atList = !root.querySelector('.k-trform.k-pgmode') && !!root.querySelector('button.k-excard');   // 設計81：開き直したら一覧から
  openEx(w, 0);
  ok('18-10 種目が入っていれば開き直すと記録の画面（一覧）に戻る・ページに前回（書き方はモックどおり）', atList && root.classList.contains('k-entry') && root.querySelector('.k-expage .k-prevh').textContent === '前回 11/1' && [...root.querySelectorAll('.k-expage .k-setrow:not(.k-sethead) .k-prevc')].map((x) => x.textContent).join(',') === '40×10,40×8', root.textContent.slice(0, 300));   // 設計94：前回は表の列
  w.KarteUI.close && w.KarteUI.close();
}

// ================= 19. どの画面もモックどおり（2026-11-05 オーナー：完全にモック通り） =================
{
  const HIST3 = [
    { session_id: 'Q2', session_date: '2026-11-01', created_at: 200, author_trainer_id: 'T1', rev: 1, sets: [
      { exercise: 'スクワット', set_no: 1, weight_kg: 50, reps: 10 }, { exercise: 'スクワット', set_no: 2, weight_kg: 50, reps: 8, note: '最後は補助' }, { exercise: 'ラットプルダウン', set_no: 3, weight_kg: 30, reps: 12 }] },
    { session_id: 'Q1', session_date: '2026-10-25', created_at: 100, author_trainer_id: 'T1', rev: 1, sets: [
      { exercise: 'スクワット', set_no: 1, weight_kg: 40, reps: 10 }] }];
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: HIST3, best: [] };
    if (b.action === 'k_body') return { success: true, ready: true, rows: [], raw: [] };
    if (b.action === 'k_notes') return { success: true, karteSchema: 32, notes: [] };
    return { success: true };
  });
  try { w.localStorage.removeItem('karte_tr_draft_v1:T1:C1'); } catch (e) {}
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  const t = root.textContent;
  ok('19-1 ★トレーニング（K2）：＋今日の記録 → 見る → 前回（11/1）→ 種目ごとの推移 → 日別の記録', ['＋ 今日の記録', '見る', '前回（11/1）', '種目ごとの推移', '日別の記録'].map((x) => t.indexOf(x)).every((v, i, a) => v >= 0 && (i === 0 || v > a[i - 1])) && !root.querySelector('.k-seg'), t.slice(0, 200));
  ok('19-2 前回のカード：種目・重量×回数・セットのメモ（2種目・3セット）', t.includes('2種目・3セット') && t.includes('50kg × 10・8') && t.includes('2セット目：最後は補助'));
  ok('19-3 種目ごとの推移：自己ベスト（設計90：左の欄の「60×8」の形）', /自己ベスト 50×10（11\/1・直近\d+回の中）/.test(t), t.slice(t.indexOf('種目ごとの推移'), t.indexOf('種目ごとの推移') + 300));
  const rows = () => [...root.querySelectorAll('.k-dayrow')];
  ok('19-4 日別の記録：日付（曜日）・種目の数・部位の印、最初は閉じている', rows().length === 2 && rows()[0].textContent.includes('11/1(日)') && rows()[0].getAttribute('aria-expanded') === 'false');
  rows()[1].click(); await settle();
  ok('19-5 押すと中身（記録者・重量×回数）と削除が開く', rows()[1].getAttribute('aria-expanded') === 'true' && root.querySelector('.k-daycard').textContent.includes('記録者 ') && !root.querySelector('.k-daycard').textContent.includes('担当 ') && !!btn(root.querySelector('.k-daycard'), '削除'));
  [...root.querySelectorAll('.k-daycard button.k-pill')].find((x) => x.textContent === '背中').click(); await settle();
  ok('19-6 部位で絞れる', rows().length === 1 && rows()[0].textContent.includes('11/1'));
  w.KarteUI.open('C1', '会員', 'notes'); await settle();
  btn(root, '＋ メモを書く').click(); await settle();
  ok('19-7 ★指導メモ（K5）：ネイビーの見出し・社内メモのカード（お客様には見えません）・保存は下に固定・下のタブは隠す', root.classList.contains('k-entry') && root.querySelector('.k-entrytitle').textContent === '指導メモを書く' && root.textContent.includes('お客様には見えません') && !!root.querySelector('.k-savebar') && w.getComputedStyle(root.querySelector('.k-tabs')).display === 'none');
  w.history.back(); await new Promise((r) => setTimeout(r, 40)); await settle();
  ok('19-8 戻るとカルテの見出しと下のタブが戻る', !root.classList.contains('k-entry') && !root.querySelector('.k-entryhead') && w.getComputedStyle(root.querySelector('.k-tabs')).display !== 'none');
  w.KarteUI.open('C1', '会員', 'body'); await settle();
  btn(root, '＋ 測定を記録').click(); await settle();
  ok('19-9 測定の記入画面も同じ作り（ネイビーの見出し・保存は下に固定）', root.querySelector('.k-entrytitle').textContent === '測定を記録' && !!root.querySelector('.k-savebar'));
  //   端に寄せる（LINE の下スワイプの最小化に渡しにくくする）
  Object.defineProperty(root, 'scrollHeight', { value: 2000, configurable: true }); Object.defineProperty(root, 'clientHeight', { value: 800, configurable: true });
  root.scrollTop = 0;
  const ev = new w.Event('touchstart', { bubbles: true }); ev.touches = [{ clientX: 100, clientY: 100 }]; root.querySelector('.k-body').dispatchEvent(ev);
  ok('19-11 ★押せる大きさ：見出しの日付は文字の部分全体（44px 以上）・日別の行は44px', /k-entrytext\{position:relative;min-height:44px;\}/.test(SRC) && /k-dateover\{[^}]*min-height:44px/.test(SRC) && /k-dayrow\{[^}]*min-height:44px/.test(SRC));
  ok('19-10 ★一番上で触ると1px内側へ寄せる（引き下げを画面の中で受け止める）', root.scrollTop === 1 && /min-height:calc\(100% \+ 2px\)/.test(SRC) && /overscroll-behavior:contain/.test(SRC), String(root.scrollTop));
  w.KarteUI.close && w.KarteUI.close();
}

{
  //   「日別の記録を確かめる」の要求は、そのお客様だけ（読み込みに失敗した後、別のお客様に持ち越さない・関門②）
  let failC1 = false;
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_training') { if (b.customerId === 'C1' && failC1) return { success: false, code: 'INTERNAL' }; return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] }; }
    return { success: true };
  });
  w.localStorage.setItem('karte_tr_draft_v1:T1:C1', JSON.stringify({ v: 1, tid: 'T1', cid: 'C1', sessionDate: '2026-11-05', items: [{ exercise: 'スクワット', sets: [{ w: 40, r: 10, done: true }] }], reqId: 'r1',
    pending: { payload: { customerId: 'C1', sessionDate: '2026-11-05', items: [{ exercise: 'スクワット', sets: [{ weight_kg: 40, reps: 10 }] }] }, reqId: 'r1' }, at: Date.now() }));
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  ok('19-12 送り直し待ちなら開いたとき送り直しの画面', !!btn(root, '同じ内容で送り直す'));
  failC1 = true;
  btn(root, '日別の記録を確かめる').click(); await new Promise((r) => setTimeout(r, 40)); await settle();
  w.KarteUI.open('C2', '別の会員', 'training'); await settle();
  ok('19-13 ★別のお客様のトレーニングでは日別の記録を勝手に開かない', !root.querySelector('.k-daycard.focus') && !root.querySelector('.k-dayrow[aria-expanded="true"]'));
  w.KarteUI.close && w.KarteUI.close();
}

ok('20-1 ★文字と余白は画面に合わせる（2026-11-05：カード余白12・間10・左右14・見出し14・主ボタン44/14・入力16/44）', /\.k-card\{[^}]*padding:12px;/.test(SRC) && /\.k-body\{padding:12px 14px 18px;[^}]*gap:10px;/.test(SRC) && /\.k-h\{font-size:14px;/.test(SRC) && /\.k-btn\{[^}]*min-height:44px;[^}]*font-size:14px;/.test(SRC) && /k-setrow input\{[^}]*min-height:44px;[^}]*font-size:16px;/.test(SRC));
ok('20-2 ★下のタブは押せる高さを小さくしない（56px）・ラベルは11px で1行（設計55：14px では2行に折れた）', /\.k-tab\{min-height:56px;[^}]*font-size:11px;[^}]*white-space:nowrap;/.test(SRC));

ok('20-3 ★見分けやすさ：入力の枠は白地に3:1以上（#8692a6）・カードは影で浮かす・2番目のボタンはネイビーの枠・消す操作はコーラル・選んだ選択肢は塗りつぶし', !/#c9ccd3|#aab4c3/.test(SRC) && /#8692a6/.test(SRC) && /\.k-card\{[^}]*box-shadow:/.test(SRC) && /\.k-btn\.out\{[^}]*border:1\.5px solid var\(--k-acc\)/.test(SRC) && /\.k-btn\.out\.k-danger\{color:var\(--k-warn\)/.test(SRC) && /\.k-pill\.on\{[^}]*background:var\(--k-acc\);color:#fff/.test(SRC) && (SRC.match(/k-danger/g) || []).length >= 9 && /'k-btn out k-danger', text: '破棄して入れ直す'/.test(SRC) && !/k-setdel2/.test(SRC));   // 2026-12-03 オーナー：✎ の中の「このセットを消す」は外した（消すのは左へ滑らせる）

// ================= 21. 今日の記録の中の指導メモ・見出しの戻る（2026-11-06 オーナー） =================
{
  let noteResp = { success: true, noteId: 'n1', rev: 1 };
  const { w, sent } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') return { success: true, sessionId: 'N1' };
    if (b.action === 'k_addNote') return noteResp;
    if (b.action === 'k_notes') return { success: true, karteSchema: 32, notes: [] };
    return { success: true };
  });
  w.confirm = () => true;
  try { w.localStorage.removeItem('karte_tr_draft_v1:T1:C1'); } catch (e) {}
  const pop = () => new Promise((r) => setTimeout(r, 40));
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  const back = root.querySelector('.k-entryhead .k-back');
  const bcs = back && w.getComputedStyle(back);
  ok('21-1 ★見出しの左に戻る矢印（ネイビーの帯の上で見える＝背景は透明・矢印は白）', !!back && back.textContent === '←' && bcs.backgroundColor !== 'rgb(255, 255, 255)' && bcs.color === 'rgb(255, 255, 255)', bcs && (bcs.backgroundColor + ' / ' + bcs.color));
  ok('21-2 ★今日の記録の中に「メモ」カード（設計83：タブの社内が開いて社内メモ・? にお客様には見えません・タグは最初「トレーニング」）', !root.textContent.includes('セッション中にそのまま書けます') && !!root.querySelector('.k-memocard .k-mtab.on[data-tab="int"]') && !!root.querySelector('textarea[aria-label="社内メモ"]') && (() => { root.querySelector('.k-memohelp .k-q').click(); const t = (root.querySelector('.k-memohelp .k-qbody') || {}).textContent || ''; root.querySelector('.k-memohelp .k-q').click(); return t.includes('社内メモはお客様には見えません'); })() && root.querySelector('.k-internal .k-pill.on').textContent === 'トレーニング');
  await fromPrev(root);
  root.querySelector('input[aria-label="1セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：✓ の代わりに回数の欄の確定で休憩を数える
  const ta = root.querySelector('textarea[aria-label="社内メモ"]');
  ta.value = 'しゃがみが浅い'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok('21-3 書きかけのメモは下書きに残る（画面を離れても消えない）', draftOf(w).memo === 'しゃがみが浅い');
  btn(root, '保存する').click(); await settle(); await settle();
  const tr = sent.filter((x) => x.action === 'k_addTraining'), nt = sent.filter((x) => x.action === 'k_addNote');
  ok('21-4 ★保存1回で記録と指導メモを両方送る（メモは同じ日付・タグ トレーニング）', tr.length === 1 && nt.length === 1 && nt[0].body === 'しゃがみが浅い' && nt[0].tag === 'training' && nt[0].sessionDate === tr[0].sessionDate && nt[0].customerId === 'C1', JSON.stringify(nt[0]));
  ok('21-5 完了の画面に「指導メモも保存しました」・「続けて指導メモを書く」は出さない', root.textContent.includes('指導メモも保存しました') && !btn(root, '続けて指導メモを書く') && !draftOf(w));
  //   メモだけ
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  btn(root, '＋ 今日の記録').click(); await settle();
  const ta2 = root.querySelector('textarea[aria-label="社内メモ"]');
  ta2.value = 'メモだけ'; ta2.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(root, '保存する').click(); await settle(); await settle();
  ok('21-6 ★種目が無くてもメモだけ保存できる（記録は送らない）', sent.filter((x) => x.action === 'k_addTraining').length === 1 && sent.filter((x) => x.action === 'k_addNote').length === 2 && root.textContent.includes('指導メモも保存しました'));
  //   メモがはっきり断られた：記録は保存済み・メモは記録の画面に残る（次は新しい送信番号）
  noteResp = { success: false, code: 'INTERNAL' };
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  root.querySelector('input[aria-label="1セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：✓ の代わりに回数の欄の確定で休憩を数える
  const ta3 = root.querySelector('textarea[aria-label="社内メモ"]');
  ta3.value = '消したくない'; ta3.dispatchEvent(new w.Event('input', { bubbles: true }));
  const nBefore = sent.filter((x) => x.action === 'k_addNote').length;
  btn(root, '保存する').click(); await settle(); await settle(); await pop(); await settle();
  const d7 = draftOf(w);
  ok('21-7 ★メモがはっきり断られたら、記録は保存済み・メモは記録の画面に残る（セットは外れている）', w.alerts.some((m) => m.includes('指導メモは保存できませんでした')) && !!d7 && d7.memo === '消したくない' && d7.items.length === 0 && !d7.memoPending && root.querySelector('textarea[aria-label="社内メモ"]').value === '消したくない', JSON.stringify(d7));
  //   結果が分からない：同じ送信番号で送り直す
  noteResp = { success: false, code: 'BAD_RESPONSE' };
  btn(root, '保存する').click(); await settle(); await settle(); await pop(); await settle();
  ok('21-8a ★結果が分からないときは「同じ内容で送り直す」画面（メモは下書きに残る・メモだけ送った時は「記録は保存済み」と言わない）', !!btn(root, '同じ内容で送り直す') && root.textContent.includes('指導メモの保存の結果を確かめられませんでした') && !!draftOf(w).memoPending && draftOf(w).memoPending.withTraining === false && !root.textContent.includes('トレーニングの記録は保存済み'));
  noteResp = { success: true, noteId: 'n9', rev: 1 };
  btn(root, '同じ内容で送り直す').click(); await settle(); await settle();
  const ns = sent.filter((x) => x.action === 'k_addNote').slice(nBefore);
  ok('21-8b ★送り直しは同じ送信番号・同じ本文（二重にならない）・成功で下書きを消す', ns.length === 3 && ns[1].clientReqId === ns[2].clientReqId && ns[1].clientReqId !== ns[0].clientReqId && ns[2].body === '消したくない' && !draftOf(w) && root.textContent.includes('指導メモも保存しました'), JSON.stringify(ns.map((x) => x.clientReqId)));
  w.KarteUI.close && w.KarteUI.close();
}

{
  //   記録の送信中に別のお客様を開いた：元のお客様のメモは、そのお客様の下書きに送信待ちとして残る（関門② High）
  let release = null;
  const { w } = trBoot(async (b) => {
    if (b.action === 'k_training') return { success: true, karteSchema: 32, sessions: TR_HIST, best: [] };
    if (b.action === 'k_addTraining') return new Promise((r) => { release = () => r({ success: true, sessionId: 'N1' }); });
    return { success: true };
  });
  w.confirm = () => true;
  try { w.localStorage.removeItem('karte_tr_draft_v1:T1:C1'); } catch (e) {}
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const root = w.document.getElementById('karteRoot');
  btn(root, '＋ 今日の記録').click(); await settle();
  await fromPrev(root);
  root.querySelector('input[aria-label="1セット目の回数"]').dispatchEvent(new w.Event('change')); await settle();   // 設計78：✓ の代わりに回数の欄の確定で休憩を数える
  const ta = root.querySelector('textarea[aria-label="社内メモ"]');
  ta.value = 'C1のメモ'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(root, '保存する').click(); await settle();
  w.KarteUI.open('C2', '別の会員', 'summary'); await settle();
  release(); await settle(); await settle();
  const d = draftOf(w);
  ok('21-9 ★送信中に別のお客様を開いても、元のお客様のメモは下書きに送信待ちで残る（消えない・別のお客様に移らない）', !!d && d.cid === 'C1' && d.items.length === 0 && d.memoPending && d.memoPending.body === 'C1のメモ', JSON.stringify(d));
  w.KarteUI.close && w.KarteUI.close();
}

console.log(`\n${fail ? '❌' : '✅'} カルテの画面 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
