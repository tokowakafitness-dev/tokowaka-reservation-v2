// 設計83 記録の画面のメモを1枚に・取り込みの呼び名を1つに（案B・2026-12-04 オーナー決定）：本番の liff/karte.js を jsdom で開き、入口から click で通す
//   実行: node worker/test/liff-karte-memo-planb.test.js
//   ★この検査が守ること
//     ・「メモ」カード1枚・タブ［社内｜お客様へ（見えます）］・描くたびに社内から（お客様へを覚えない＝取り違えを起こさない側）
//     ・開いていないタブに中身があれば「入力あり」（お客様へは message・todo・tags のどれでも）
//     ・次回までには1欄＋［＋足す（あと n つ）］・中身のある2・3欄目は最初から出る・日のタグは［選ぶ ›］で畳む
//     ・保存の形は変えない（社内メモ＝k_addNote・お客様の欄＝k_addTraining の member に同梱）
//     ・取り込みの呼び名は1つ・AI の主ボタン1つ・読み取るは文字のリンク
//     ・I55：健康の言葉は欄の中（placeholder）と ?（帯は無い）
//   ★身代わりは fetch（Worker）・LINE の SDK だけ。値は架空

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
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 12; i++) await tick(); }
async function nav() { await new Promise((r) => setTimeout(r, 40)); await settle(); }
const b64u = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (ageS) => b64u(JSON.stringify({ alg: 'ES256' })) + '.' + b64u(JSON.stringify({ iss: 'https://access.line.me', sub: 'U_TEST', iat: Math.floor(Date.now() / 1000) - ageS, exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig';
const TODAY = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

function boot() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.idToken = jwt(30);
  w.EDGE_URL = 'https://edge.example';
  w.state = { trainerId: 'T1', _isOwner: false, _allTrainers: [{ id: 'T1', name: '一郎' }] };
  w.sent = []; w.alerts = []; w.alert = (m) => w.alerts.push(String(m));
  w.confirm = () => true;
  w.__karteReload = () => {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach((k) => { w.console[k] = () => {}; });
  w.liff = { getIDToken: () => w.idToken, logout: () => {} };
  w.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    w.sent.push(body);
    let r;
    if (body.action === 'k_training') r = { success: true, karteSchema: 33, aiDraft: !w.aiOff, aiConsent: w.consent || 'agreed', sessions: [], best: [] };
    else if (body.action === 'k_exercises') r = { success: true, karteSchema: 33, exercises: [{ name: 'ベンチプレス', part: 'chest' }], truncated: false };
    else if (body.action === 'k_addTraining') r = { success: true, sessionId: 'S9', rev: 1, mnoteId: body.member ? 'M9' : undefined };
    else if (body.action === 'k_addNote') r = { success: true, noteId: 'N9', rev: 1 };
    else if (body.action === 'k_aiDraft') r = { success: true, draft: (w.draftFn || DRAFT)(), model: 'x', build: 'x' };
    else r = { success: true };
    return { json: async () => JSON.parse(JSON.stringify(r)) };
  };
  w.eval(SRC);
  return w;
}
const R = (w) => w.document.getElementById('karteRoot');
const btn = (root, t) => [...root.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0);
const DKEY = 'karte_tr_draft_v1:T1:C1';
const draftOf = (w) => JSON.parse(w.localStorage.getItem(DKEY) || 'null');
function seed(w, items, extra) { w.localStorage.setItem(DKEY, JSON.stringify(Object.assign({ v: 1, tid: 'T1', cid: 'C1', sessionDate: TODAY, items, reqId: 'kreq1', pending: null, at: Date.now(), openEi: 0 }, extra || {}))); }
async function openRecord(w) {
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  const b0 = btn(R(w), '記録の入力（途中）を開く') || btn(R(w), '＋ 今日の記録');
  if (b0) { b0.click(); await settle(); }
}

const shown = (e) => !!e && !e.hidden && e.style.display !== 'none' && !(e.closest('[hidden]'));
const ITEM = () => [{ exercise: 'ベンチプレス', sets: [{ w: '50', r: '10' }] }];
const typeIn = (w, e, v) => { e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
const tab = (w, k) => R(w).querySelector('.k-memocard .k-mtab[data-tab="' + k + '"]');

// ---- B1 カード1枚・タブ2つ・既定は社内・見出し「指導メモ」と健康の帯が無い ----
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  const cards = R(w).querySelectorAll('.k-memocard');
  ok('B1-1 ★「メモ」カードが1枚・タブが2つ（社内｜お客様へ（見えます））', cards.length === 1 && cards[0].querySelectorAll('.k-mtab').length === 2 && tab(w, 'int').textContent === '社内' && tab(w, 'mem').textContent === 'お客様へ（見えます）', cards.length);
  ok('B1-2 ★既定は社内（社内メモが見え、お客様へは隠れている）', tab(w, 'int').getAttribute('aria-selected') === 'true' && shown(R(w).querySelector('textarea[aria-label="社内メモ"]')) && !shown(R(w).querySelector('textarea[aria-label="お客様へ"]')));
  ok('B1-3 見出し「指導メモ」・「お客様に見える欄」・帯（k-note-hint）がメモの節に無い', ![...R(w).querySelectorAll('.k-sub')].some((x) => x.textContent === '指導メモ') && !R(w).textContent.includes('お客様に見える欄') && !cards[0].querySelector('.k-note-hint'));
  ok('B1-4 タブはタップ領域 44px 以上', /\.k-mtab\{min-height:44px/.test(SRC));
}
// ---- B2 社内とお客様へに書く→保存の形は今と同じ・開いていないタブに「入力あり」 ----
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  typeIn(w, R(w).querySelector('textarea[aria-label="社内メモ"]'), '架空の社内メモ');
  ok('B2-1 社内に書いても、開いているタブには「入力あり」を出さない', !tab(w, 'int').querySelector('.k-mtabdot') && !tab(w, 'mem').querySelector('.k-mtabdot'));
  tab(w, 'mem').click();
  ok('B2-2 ★お客様へに切り替えるとお客様へが見え社内が隠れる・社内のタブに「入力あり」', shown(R(w).querySelector('textarea[aria-label="お客様へ"]')) && !shown(R(w).querySelector('textarea[aria-label="社内メモ"]')) && !!tab(w, 'int').querySelector('.k-mtabdot') && tab(w, 'mem').getAttribute('aria-selected') === 'true');
  typeIn(w, R(w).querySelector('textarea[aria-label="お客様へ"]'), '架空のお客様へ');
  tab(w, 'int').click();
  ok('B2-3 ★社内のタブに戻るとお客様へのタブに「入力あり」（見落とし防止）', tab(w, 'mem').querySelector('.k-mtabdot').textContent === '入力あり');
  btn(R(w), '保存する').click(); await settle(); await settle();
  const tr = w.sent.filter((b) => b.action === 'k_addTraining'), nt = w.sent.filter((b) => b.action === 'k_addNote');
  ok('B2-4 ★保存の形は今のまま：お客様へは k_addTraining の member・社内メモは k_addNote', tr.length === 1 && tr[0].member && tr[0].member.message === '架空のお客様へ' && nt.length === 1 && nt[0].body === '架空の社内メモ', JSON.stringify(w.sent.map((b) => b.action)));
}
// ---- B2b 次回までにだけ・日のタグだけでも「入力あり」 ----
for (const [label, mem] of [['次回までにの3つ目だけ', { message: '', todo: ['', '', '架空の宿題'], tags: [] }], ['日のタグだけ', { message: '', todo: ['', '', ''], tags: ['脚'] }]]) {
  const w = boot();
  seed(w, ITEM(), { member: mem });
  await openRecord(w);
  ok('B2b ★' + label + 'でも社内のタブを見ている間にお客様へのタブに「入力あり」', !!tab(w, 'mem').querySelector('.k-mtabdot'));
}
// ---- B3 次回までに：1欄＋足す・中身のある欄は最初から出る・3つとも保存に載る ----
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  tab(w, 'mem').click();
  const ins = [...R(w).querySelectorAll('input.k-todoin')], add = R(w).querySelector('button.k-todoadd');
  ok('B3-1 ★次回までには1欄だけ見える・［＋ 次回までにを足す（あと2つ）］', ins.length === 3 && shown(ins[0]) && !shown(ins[1]) && !shown(ins[2]) && shown(add) && add.textContent === '＋ 次回までにを足す（あと2つ）');
  add.click();
  ok('B3-2 押すと2欄目が出て focus・ボタンは（あと1つ）', shown(ins[1]) && w.document.activeElement === ins[1] && add.textContent === '＋ 次回までにを足す（あと1つ）');
  add.click();
  ok('B3-3 3つ出たらボタンが消える', shown(ins[2]) && !shown(add));
  ins.forEach((e, i) => typeIn(w, e, '架空の宿題' + (i + 1)));
  btn(R(w), '保存する').click(); await settle(); await settle();
  const tr = w.sent.filter((b) => b.action === 'k_addTraining');
  ok('B3-4 3つとも member.todo に載る', tr.length === 1 && JSON.stringify(tr[0].member.todo) === '["架空の宿題1","架空の宿題2","架空の宿題3"]', tr[0] && JSON.stringify(tr[0].member));
}
{
  const w = boot();
  seed(w, ITEM(), { member: { message: '', todo: ['', '', '架空の取り込んだ宿題'], tags: [] } });
  await openRecord(w);
  tab(w, 'mem').click();
  const ins = [...R(w).querySelectorAll('input.k-todoin')];
  ok('B3-5 ★3欄目に中身があれば（取り込みが末尾に足した等）描いた時点で3欄とも見える・足すボタンは無い', shown(ins[2]) && shown(ins[1]) && ins[2].value === '架空の取り込んだ宿題' && !shown(R(w).querySelector('button.k-todoadd')));
}
// ---- B4 日のタグは畳む ----
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  tab(w, 'mem').click();
  const tg = R(w).querySelector('button.k-daytog'), box = R(w).querySelector('.k-daytags');
  ok('B4-1 ★日のタグは畳まれ［選ぶ ›］', tg.textContent === '選ぶ ›' && !shown(box) && tg.getAttribute('aria-expanded') === 'false');
  tg.click();
  ok('B4-2 押すと12個が出て［閉じる］', shown(box) && box.querySelectorAll('button').length === 12 && tg.textContent === '閉じる');
  btn(box, '脚').click(); btn(box, '尻').click();
  tg.click();
  ok('B4-3 選ぶと行に名前（脚・尻）・閉じても名前は見える', !shown(box) && R(w).querySelector('.k-daypicked').textContent === '脚・尻');
  btn(R(w), '保存する').click(); await settle(); await settle();
  const tr = w.sent.filter((b) => b.action === 'k_addTraining');
  ok('B4-4 tags に載る', tr.length === 1 && JSON.stringify(tr[0].member.tags) === '["脚","尻"]', tr[0] && JSON.stringify(tr[0].member));
}
// ---- B8 関門③（オーナー決定）：お客様へのタブの中だけ常に見える1行 ----
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  const warn = () => [...R(w).querySelectorAll('.k-memocard .k-memwarn')];
  ok('B8-1 ★社内のタブを見ている間はその1行が見えない', warn().length === 1 && !shown(warn()[0]) && !R(w).querySelector('.k-internal').textContent.includes('痛み・診断・社内のことは書かない'));
  tab(w, 'mem').click();
  const ta = R(w).querySelector('textarea[aria-label="お客様へ"]');
  ok('B8-2 ★お客様へのタブを開くと「痛み・診断・社内のことは書かない」が欄の真下に見える', shown(warn()[0]) && warn()[0].textContent === '痛み・診断・社内のことは書かない' && ta.nextElementSibling === warn()[0] && R(w).querySelector('.k-member').contains(warn()[0]));
  typeIn(w, ta, '架空の文');
  ok('B8-3 書き始めても消えない（placeholder と違う）', shown(warn()[0]));
}
// ---- B5 描き直すと社内から（お客様へを覚えない） ----
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  tab(w, 'mem').click();
  w.KarteUI.open('C1', '会員', 'training'); await settle();
  await openRecord(w);
  ok('B5 ★記録の画面を開き直すとタブは社内（お客様に見える欄を開いたままにしない）', tab(w, 'int').getAttribute('aria-selected') === 'true' && !shown(R(w).querySelector('textarea[aria-label="お客様へ"]')));
}
// ---- B6 取り込み：呼び名は1つ・AI の主ボタン1つ・読み取るは文字のリンク ----
{
  const w = boot();
  await openRecord(w);
  const st = R(w).querySelector('.k-start button.k-impgo');
  ok('B6-1 ★0件の始め方：「音声・メモから取り込む」', !!st && st.textContent === '音声・メモから取り込む');
  st.click(); await settle();
  ok('B6-2 ★画面の題名も「音声・メモから取り込む」・旧い呼び名が無い', R(w).querySelector('.k-entrytitle').textContent === '音声・メモから取り込む' && !/メモ・文字起こし|録音の文字起こし|音声でセッションログ|メモ・音声から/.test(R(w).textContent));
  const main = [...R(w).querySelectorAll('.k-savebar .k-btn')];
  const rd = R(w).querySelector('button.k-impread');
  ok('B6-3 ★塗りは［AIで振り分ける］・直下に外部へ送る1行・その下に枠の［ルールで振り分ける］（2026-12-14）', main.length === 2 && main[0].textContent === 'AIで振り分ける' && main[0].nextElementSibling === R(w).querySelector('.k-aiexplain') && R(w).querySelector('.k-aiexplain').nextElementSibling === rd && main[1] === rd && rd.classList.contains('out'));
  ok('B6-4 ★押す前に AI へは何も送っていない（自動では始めない）', !w.sent.some((b) => b.action === 'k_aiDraft'));
}
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  const v = R(w).querySelectorAll('button.k-voicelog');
  ok('B6-5 1件以上のときも「音声・メモから取り込む」1つ（設計94：メモの見出しの右・🎤）', v.length === 1 && v[0].textContent === '🎤 音声・メモから取り込む' && !!v[0].closest('.k-memocard'));
}
for (const [label, set] of [['同意なし', (w) => { w.consent = 'none'; }], ['AI 無効', (w) => { w.aiOff = true; }]]) {
  const w = boot(); set(w);
  await openRecord(w);
  R(w).querySelector('.k-start button.k-impgo').click(); await settle();
  const rd = R(w).querySelector('button.k-impread');
  ok('B6-6 ★' + label + '：［ルールで振り分ける］が塗りの主ボタン・AI のボタンは無い', !!rd && rd.classList.contains('k-btn') && !rd.classList.contains('out') && rd.textContent === 'ルールで振り分ける' && !btn(R(w), 'AIで振り分ける'));
}
// ---- B7 I55：欄の中（placeholder）と ?・帯が無い ----
{
  const w = boot();
  seed(w, ITEM());
  await openRecord(w);
  const pi = R(w).querySelector('textarea[aria-label="社内メモ"]').getAttribute('placeholder');
  const pm = R(w).querySelector('textarea[aria-label="お客様へ"]').getAttribute('placeholder');
  ok('B7-1 ★社内メモ・お客様への欄の中に健康の言葉', /痛み・服薬は「注意すること」へ/.test(pi) && /痛み・診断・社内のことは書かない/.test(pm), pi + ' / ' + pm);
  R(w).querySelector('.k-memohelp .k-q').click();
  const hb = R(w).querySelector('.k-memohelp .k-qbody');
  ok('B7-2 ★メモの ? の中に健康・社内は見えない・お客様へはそのまま出る', !!hb && hb.textContent.includes('痛み・診断・服薬は書かず「注意すること」へ') && hb.textContent.includes('社内メモはお客様には見えません') && hb.textContent.includes('お客様の画面にそのまま出ます'));
  ok('B7-3 記録の画面に「ここに書かず」の帯が無い', ![...R(w).querySelectorAll('.k-note-hint')].some((x) => x.textContent.includes('ここに書かず')));
}
{
  const w = boot();
  w.KarteUI.open('C1', '会員', 'notes'); await settle();
  btn(R(w), '＋ メモを書く').click(); await settle();
  const ta = R(w).querySelector('textarea[aria-label="社内メモ"]'), nx = R(w).querySelector('.k-field textarea');
  ok('B7-4 ★指導メモを書く：社内メモと次回やることの欄の中に健康の言葉・帯と「保存すると…戻ります」が無い・? がある', /痛み・服薬は「注意すること」へ/.test(ta.getAttribute('placeholder')) && /痛み・服薬は「注意すること」へ/.test(nx.getAttribute('placeholder')) && !R(w).querySelector('.k-note-hint') && !R(w).textContent.includes('保存すると「指導の履歴」の画面に戻ります') && !!R(w).querySelector('.k-notehelp2 .k-q'));
  ok('B7-5 ［＋ メモを書く］は残す（案C はやらない）', R(w).querySelector('.k-entrytitle').textContent === '指導メモを書く');
}

// ---- B8 取り込みの2つのボタン（2026-12-14 オーナー実機）：どちらもボタンの見た目・縦に並べ間を空ける・呼び名は「ルールで振り分ける」 ----
{
  const w = boot();
  await openRecord(w);
  R(w).querySelector('.k-start button.k-impgo').click(); await settle();
  const bs = [...R(w).querySelectorAll('.k-savebar button.k-btn')];
  const ai = bs[0], rd = bs[1];
  ok('B8-1 ★ボタンは2つ（AI＝塗り・ルール＝白地に紺の枠）・同じ .k-btn（高さ44px以上・角丸10px）', bs.length === 2 && ai.textContent === 'AIで振り分ける' && !ai.classList.contains('out') && rd.textContent === 'ルールで振り分ける' && rd.classList.contains('out') && rd.classList.contains('k-impread') && !rd.classList.contains('k-link')
    && /\.k-btn\{display:block;width:100%;min-height:44px;border:none;border-radius:10px;/.test(SRC) && /\.k-btn\.out\{background:#fff;color:var\(--k-acc\);border:1\.5px solid var\(--k-acc\)/.test(SRC), bs.map((b) => b.className + ':' + b.textContent).join(' / '));
  const ex = R(w).querySelector('.k-aiexplain'), nt = R(w).querySelector('.k-impreadnote');
  ok('B8-2 ★縦の順：AI → 外部へ送る1行（?）→ ルール（上に間）→「外へ送りません」', !!ex && !!nt && ai.nextElementSibling === ex && ex.nextElementSibling === rd && rd.nextElementSibling === nt && nt.textContent === '外へ送りません' && parseInt(rd.style.marginTop, 10) >= 16 && ex.querySelector('.k-aisendline').textContent === '外部のAI（Anthropic）へ送ります');
  ok('B8-3 ★取り込みの画面に旧い呼び名「読み取る」が無い（? の中も）', (() => { R(w).querySelector('.k-aiexplain .k-q').click(); R(w).querySelector('.k-imphelp .k-q').click(); const t = R(w).textContent; return !t.includes('読み取る') && t.includes('「ルールで振り分ける」は端末の中だけで読みます') && t.includes('「ルールで振り分ける」と添付したファイルは端末の中だけで読み'); })(), R(w).textContent.slice(0, 400));
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]');
  ta.value = 'ベンチプレス\n50×10'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  rd.click(); await nav();
  ok('B8-4 ★［ルールで振り分ける］を押すと端末の中で読み記録の画面に入る（AI へは送らない）', !w.sent.some((b) => b.action === 'k_aiDraft') && !R(w).querySelector('textarea[aria-label="メモを貼る"]') && R(w).textContent.includes('ベンチプレス'), JSON.stringify(w.sent.map((b) => b.action)));
}
{
  const w = boot();
  await openRecord(w);
  R(w).querySelector('.k-start button.k-impgo').click(); await settle();
  const ta = R(w).querySelector('textarea[aria-label="メモを貼る"]');
  ta.value = 'ベンチプレス\n50×10'; ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  btn(R(w), 'AIで振り分ける').click(); await nav();
  ok('B8-5 ★［AIで振り分ける］を押すと AI へ送る', w.sent.filter((b) => b.action === 'k_aiDraft').length === 1);
}
for (const [label, set] of [['同意なし', (w) => { w.consent = 'none'; }], ['AI 無効', (w) => { w.aiOff = true; }]]) {
  const w = boot(); set(w);
  await openRecord(w);
  R(w).querySelector('.k-start button.k-impgo').click(); await settle();
  ok('B8-6 ★' + label + '：旧い呼び名「読み取る」が画面に無い', !R(w).textContent.includes('読み取る') && !!btn(R(w), 'ルールで振り分ける'));
}

console.log(`${fail ? '❌' : '✅'} 設計83 メモを1枚に（liff） 検証: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
