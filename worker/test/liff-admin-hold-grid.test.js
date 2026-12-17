// 設計107 未登録客の予約枠の日時を、担当の週の空き枠の表（代行と同じ loadSlots・renderWeek）から選ぶ（2026-12-15 オーナー指示）
//   実行: node worker/test/liff-admin-hold-grid.test.js
//
//   ★部品ではなく入口から：本番の liff/index.html のスクリプトを丸ごと jsdom で走らせ、liff/trial.js も本番どおり後から読む。
//     身代わりは LINE の SDK とサーバーへの通信（api・fetchBoot）だけ。ボタン・表の ○ は click で押す。
//     1. トレーナーで開く → ［＋ 未登録客の予約枠］→ 日時は［空き枠から選ぶ］（日付・時刻の欄は隠れている）
//     2. 担当を選んで表を開く → その担当の枠を取る（代行の会員の ID は付けない）・まとめて予約は出さない・表の下に「空き枠に無い時刻で作る」
//     3. ○ を押す → 記入の画面へ戻り中身はそのまま → ［この内容で予約枠を作る］で送る値＝枠の開始・担当・名前・種別（今のサーバーの呼び出しと同じ形）
//     4. 体験：表は90分取れる枠（trialOk が真）だけ・［招待URLを作る］は名前なしで枠の開始と担当を送る
//     5. 選んだ枠を外す：担当を替えた／体験に替えて90分取れない枠だった
//     6. 15分刻みの時間帯 → 開始時刻を選ぶ → その時刻
//     7. 表の戻る → 記入の画面（中身はそのまま・担当は本人へ戻す）
//     8. 「空き枠に無い時刻で作る」→ 今の日付・時刻の入力（その値で送る＝今までの道）
//     9. 枠を作った後の代行・変更の表は今までどおり確認の画面へ進む
//    10. 一般のトレーナーの担当は自分だけ
//    12. 関門②：別の担当の表のままホーム／枠が読めない → 状態を残さない・その後の代行・振替・会員の直行・オーナーの無料変更の送る値
//    13. 関門②：送る直前に、欄の日時と担当を選んだ枠と照らす（手入力の道は照らさない）
//   名前はすべて架空。

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

process.env.TZ = 'Asia/Tokyo';
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');
const TRIAL = readFileSync(join(ROOT, 'liff/trial.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 14; i++) await tick(); }

const STYLE = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>'));
const BODY = HTML.slice(HTML.indexOf('<body'), HTML.indexOf('<script'));
const S0 = HTML.indexOf('<script>\n') + 9;
const S1 = HTML.indexOf('</script>', S0);
let SRC = HTML.slice(S0, S1);
const API_HEAD = '  function api(params){\n';
const BOOT_HEAD = '  function fetchBoot(){\n';
ok('0-1 本番のスクリプトから api と fetchBoot の入口が1つずつ見つかる', SRC.split(API_HEAD).length === 2 && SRC.split(BOOT_HEAD).length === 2);
SRC = SRC.replace(API_HEAD, '  function api(params){ return window.__api(params); }\n  function __realApi(params){\n')
         .replace(BOOT_HEAD, '  function fetchBoot(){ return window.__boot(); }\n  function __realBoot(){\n');

const pad = (n) => ('0' + n).slice(-2);
const TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);
const DATE = TODAY.getFullYear() + '/' + pad(TODAY.getMonth() + 1) + '/' + pad(TODAY.getDate());
const ISO = (h, m) => new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate(), h, m).toISOString();
const SL = (h, m, trialOk) => { const o = { date: DATE, startTime: pad(h) + ':' + pad(m), endTime: pad(h + 1) + ':' + pad(m), startISO: ISO(h, m), endISO: ISO(h + 1, m), trainerId: 'T2', trainerName: '架空次郎' }; if (trialOk !== undefined) o.trialOk = trialOk; return o; };
//   10時＝体験も可・14時＝90分取れない・16時＝印なし（分からない）・18時台＝15分刻みの2枠
const SLOTS = [SL(10, 0, true), SL(14, 0, false), SL(16, 0), SL(18, 0, true), SL(18, 15, true)];
const TRAINERS = [{ id: 'T1', name: '架空一郎' }, { id: 'T2', name: '架空次郎' }];

function boot(opts) {
  const o = opts || {};
  const dom = new JSDOM('<!doctype html><html><head><style>' + STYLE + '</style></head>' + BODY + '</html>', { runScripts: 'outside-only', url: 'https://reservation.tokowaka-gym.com/liff/', pretendToBeVisual: true });
  const w = dom.window;
  w.sent = []; w.alerts = [];
  w.Element.prototype.getClientRects = function () { for (let n = this; n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return []; } return [{}]; };
  w.Element.prototype.scrollIntoView = function () {};
  w.confirm = () => true; w.alert = (m) => w.alerts.push(String(m));
  const st = w.setTimeout.bind(w); w.setTimeout = (f, ms) => st(f, Math.min(ms || 0, 3));
  try { w.localStorage.setItem('tkw_lang', 'ja'); } catch (e) {}
  const owner = o.owner !== false;
  const H = Object.assign({
    line_getTrainerReservations: { success: true, reservations: [], customers: [] },
    line_getTrainers: { success: true, trainers: TRAINERS },
    line_getAllTrainers: { success: true, trainers: owner ? TRAINERS : [TRAINERS[0]], isOwner: owner, reassign: 'off' },
    line_getTrainerSlots: (p) => ({ success: true, slots: SLOTS.map((s) => Object.assign({}, s, { trainerId: p.trainerId })) }),
    line_trialHome: { success: true, invite: true, result: false, inviting: 0, results: 0 },
    line_trialInviteCreate: { success: true, url: 'https://liff.line.me/x?inv=AAAA', expiresLabel: '前日 17:00', startLabel: '10:00〜' },
    line_makeAdminBooking: { success: true, start: 'x' },
    line_getBookingOptions: { success: true, pairRemaining: 0, pairPackMax: 0, hasNormalRoute: true },
  }, o.handlers || {});
  w.__api = (p) => {
    w.sent.push(JSON.parse(JSON.stringify(p)));
    const h = H[p.action];
    if (h === undefined) return Promise.resolve({ success: true });
    const v = typeof h === 'function' ? h(p) : h;
    return Promise.resolve(JSON.parse(JSON.stringify(v)));
  };
  w.__boot = () => Promise.resolve({ success: true, role: 'trainer', trainerId: 'T1', trainerName: '架空一郎', isOwner: owner });
  w.liff = { init: () => Promise.resolve(), isLoggedIn: () => true, getIDToken: () => 'tok', getAppLanguage: () => 'ja', getLanguage: () => 'ja', closeWindow() {}, isInClient: () => true, isApiAvailable: () => false };
  w.eval(SRC + '\n;window.__g = { state: state, startTrainerChange: startTrainerChange, startProxyReservation: startProxyReservation, startTransfer: startTransfer, loadTrainers: loadTrainers, goHome: goHome };');
  w.eval(TRIAL);
  return w;
}
const $ = (w, id) => w.document.getElementById(id);
const cur = (w) => [...w.document.querySelectorAll('.screen')].filter((s) => !s.hidden).map((s) => s.id).join(',');
const vis = (w, id) => { for (let n = w.document.getElementById(id); n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return false; } return true; };
const sentOf = (w, a) => w.sent.filter((p) => p.action === a);
const last = (w, a) => { const s = sentOf(w, a); return s[s.length - 1]; };
const btnT = (w, t) => [...w.document.querySelectorAll('button')].find((x) => x.textContent.indexOf(t) === 0 && vis2(x));
function vis2(el) { for (let n = el; n; n = n.parentElement) { if (n.hidden || (n.style && n.style.display === 'none')) return false; } return true; }
const cell = (w, h) => w.document.querySelector('#gridWrap td[data-key="' + DATE + '#' + h + '"]');
async function openForm(w) {
  await settle();
  btnT(w, '＋ 未登録客の予約枠').click(); await settle();
}
function setKind(w, k) { w.document.querySelector('#ahKindSeg button[data-kind="' + k + '"]').click(); }
function setTrainer(w, id) { const s = $(w, 'ahTrainer'); s.value = id; s.dispatchEvent(new w.Event('change')); }

// ================= 1〜3. 通常：担当を選ぶ → 表 → ○ → 作る =================
{
  const w = boot(); await openForm(w);
  ok('1-1 記入の画面が出る', cur(w) === 's-tadmin' && !!$(w, 'ahPick'), cur(w));
  ok('1-2 ★日時は［空き枠から選ぶ］・日付と時刻の欄は隠れている', vis(w, 'ahPick') && $(w, 'ahPick').textContent === '空き枠から選ぶ' && !vis(w, 'ahDate') && !vis(w, 'ahTime'));
  ok('1-3 押す場所は .btn（44px 以上の作り）', $(w, 'ahPick').classList.contains('btn'));
  setKind(w, '通常');
  $(w, 'ahName').value = 'テスト 太郎';
  setTrainer(w, 'T2');
  $(w, 'ahPick').click(); await settle();
  const rq = last(w, 'line_getTrainerSlots');
  ok('2-1 ★表を開く：選んだ担当の枠を取る（代行の会員の ID・除外は付けない）', cur(w) === 's-week' && rq && rq.trainerId === 'T2' && !('forCustomerId' in rq) && rq.excludeStartISO === '', JSON.stringify(rq) + ' ' + cur(w));
  ok('2-2 まとめて予約は出さない（1枠ずつ）', !vis(w, 'batchToggle'));
  ok('2-3 ★表の下に「空き枠に無い時刻で作る」', vis(w, 'weekHoldManual') && $(w, 'weekHoldManual').textContent === '空き枠に無い時刻で作る' && $(w, 'gridWrap').nextElementSibling === $(w, 'weekHoldManual'));
  ok('2-4 通常は印の無い枠・90分取れない枠も出す（今の表と同じ）', !!cell(w, 10) && cell(w, 10).className === 'cell-open' && cell(w, 14).className === 'cell-open' && cell(w, 16).className === 'cell-open');
  ok('2-5 会員向けの公式LINEの案内は出さない', !vis(w, 'weekLineBox'));
  cell(w, 14).click(); await settle();
  ok('3-1 ★○ を押すと記入の画面へ戻る（確認の画面・予約の確定へは進まない）', cur(w) === 's-tadmin' && sentOf(w, 'line_getBookingOptions').length === 0 && sentOf(w, 'line_makeReservationProxy').length === 0, cur(w));
  ok('3-2 記入の中身はそのまま（種別・名前・担当）', $(w, 'ahKind').value === '通常' && $(w, 'ahName').value === 'テスト 太郎' && $(w, 'ahTrainer').value === 'T2' && w.document.querySelector('#ahKindSeg button.on').getAttribute('data-kind') === '通常');
  ok('3-3 選んだ日時を読み上げる（午後2:00［14:00］）', /午後2:00　［14:00］/.test($(w, 'ahWhen').textContent), $(w, 'ahWhen').textContent);
  ok('3-4 担当は管理画面の本人に戻す（見出し・既定の担当）', w.__g.state.trainerId === 'T1' && w.__g.state._weekFrom === '' && w.__g.state._fromTrainerAdmin === false);
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  const mk = last(w, 'line_makeAdminBooking');
  ok('3-5 ★送る値＝今のサーバーの呼び出しと同じ形（担当・枠の開始・名前・種別）', !!mk && JSON.stringify(Object.keys(mk).sort()) === JSON.stringify(['action', 'customerName', 'kind', 'opId', 'startISO', 'trainerId']) && mk.trainerId === 'T2' && mk.startISO === ISO(14, 0) && mk.customerName === 'テスト 太郎' && mk.kind === '通常', JSON.stringify(mk));
  ok('3-6 作った後は顧客一覧', w.alerts.some((a) => a.indexOf('予約枠を作成しました') === 0) && cur(w) === 's-tadmin' && !$(w, 'ahPick'));
}

// ================= 4. 体験：90分取れる枠だけ・招待は名前なし =================
{
  const w = boot(); await openForm(w);
  setTrainer(w, 'T2');
  ok('4-0 体験が既定・［招待URLを作る］が出る', $(w, 'ahKind').value === '体験' && !!w.document.querySelector('[data-tri="invite-make"]') && vis2(w.document.querySelector('[data-tri="invite-make"]')));
  $(w, 'ahPick').click(); await settle();
  //   ○ でない時間帯は data-key を持たない（cell-none）＝ cell() が null
  const oc = (h) => !!cell(w, h) && cell(w, h).className === 'cell-open';
  ok('4-1 ★体験の表は90分取れる枠（trialOk が真）だけ ○（14時＝偽・16時＝印なしは出さない）', oc(10) && !oc(14) && !oc(16) && oc(18),
    [10, 14, 16, 18].map((h) => oc(h)).join(','));
  cell(w, 10).click(); await settle();
  w.document.querySelector('[data-tri="invite-make"]').click(); await settle();
  const iv = last(w, 'line_trialInviteCreate');
  ok('4-2 ★招待：名前なしで担当と枠の開始を送る（今の呼び出しと同じ形）', !!iv && JSON.stringify(Object.keys(iv).sort()) === JSON.stringify(['action', 'opId', 'startISO', 'trainerId']) && iv.trainerId === 'T2' && iv.startISO === ISO(10, 0), JSON.stringify(iv));
  ok('4-3 名前を入れなくても招待は作れる（今の作りどおり）', $(w, 'ahName').value === '' && !w.alerts.length, JSON.stringify(w.alerts));
}

// ================= 5. 選んだ枠を外す =================
{
  const w = boot(); await openForm(w);
  setKind(w, '通常'); setTrainer(w, 'T2');
  $(w, 'ahPick').click(); await settle();
  cell(w, 14).click(); await settle();
  ok('5-0 通常で14時（90分取れない枠）を選んだ', $(w, 'ahDate').value !== '' && $(w, 'ahTime').value === '14:00');
  setKind(w, 'モニター');
  ok('5-1 体験以外へ替えても外さない', $(w, 'ahTime').value === '14:00');
  setKind(w, '体験');
  ok('5-2 ★体験に替えて90分取れない枠だった → 外す', $(w, 'ahDate').value === '' && $(w, 'ahTime').value === '' && $(w, 'ahWhen').textContent === '');
  w.document.querySelector('[data-tri="invite-make"]').click(); await settle();
  ok('5-3 外した後は招待を送らない', sentOf(w, 'line_trialInviteCreate').length === 0);
  setKind(w, '通常'); $(w, 'ahName').value = 'テスト 花子';
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  ok('5-4 日時が無ければ作らず「空き枠から日時を選んでください。」', sentOf(w, 'line_makeAdminBooking').length === 0 && w.alerts[w.alerts.length - 1] === '空き枠から日時を選んでください。', JSON.stringify(w.alerts));
  $(w, 'ahPick').click(); await settle();
  cell(w, 10).click(); await settle();
  setKind(w, '体験');
  ok('5-5 90分取れる枠なら体験に替えても外さない', $(w, 'ahTime').value === '10:00');
  setTrainer(w, 'T1');
  ok('5-6 ★担当を替えたら外す（別の担当の空きではない）', $(w, 'ahDate').value === '' && $(w, 'ahTime').value === '');
}

// ================= 6. 15分刻みの時間帯 =================
{
  const w = boot(); await openForm(w);
  setKind(w, 'レンタル'); $(w, 'ahName').value = 'テスト 次郎'; setTrainer(w, 'T2');
  $(w, 'ahPick').click(); await settle();
  cell(w, 18).click(); await settle();
  const pk = $(w, 'startPicker');
  ok('6-1 同じ時間帯に2枠 → 開始時刻を選ぶ', cur(w) === 's-week' && !!pk && pk.querySelectorAll('button').length === 2);
  pk.querySelectorAll('button')[1].click(); await settle();
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  const mk = last(w, 'line_makeAdminBooking');
  ok('6-2 ★選んだ 18:15 で送る', cur(w) === 's-tadmin' && !!mk && mk.startISO === ISO(18, 15) && mk.kind === 'レンタル' && mk.trainerId === 'T2', JSON.stringify(mk));
}

// ================= 7. 表の戻る =================
{
  const w = boot(); await openForm(w);
  setKind(w, 'モニター'); $(w, 'ahName').value = 'テスト 三郎'; setTrainer(w, 'T2');
  $(w, 'ahPick').click(); await settle();
  ok('7-0 表を見ている間は選んだ担当', w.__g.state.trainerId === 'T2');
  $(w, 'backToTrainer').click(); await settle();
  ok('7-1 ★戻る → 記入の画面（中身はそのまま・日時は空）', cur(w) === 's-tadmin' && $(w, 'ahKind').value === 'モニター' && $(w, 'ahName').value === 'テスト 三郎' && $(w, 'ahTrainer').value === 'T2' && $(w, 'ahDate').value === '');
  ok('7-2 担当は本人へ戻す・表の目印も外す', w.__g.state.trainerId === 'T1' && w.__g.state._weekFrom === '' && sentOf(w, 'line_getTrainerReservations').length === 1);
}

// ================= 8. 空き枠に無い時刻で作る（今の入力の道） =================
{
  const w = boot(); await openForm(w);
  setKind(w, '通常'); $(w, 'ahName').value = 'テスト 四郎'; setTrainer(w, 'T2');
  $(w, 'ahPick').click(); await settle();
  $(w, 'weekHoldManual').click(); await settle();
  ok('8-1 ★「空き枠に無い時刻で作る」→ 今の日付・時刻の入力が出る', cur(w) === 's-tadmin' && vis(w, 'ahDate') && vis(w, 'ahTime') && $(w, 'ahName').value === 'テスト 四郎' && $(w, 'ahTrainer').value === 'T2');
  $(w, 'ahDate').value = '2027-01-20'; $(w, 'ahTime').value = '22:45';
  $(w, 'ahTime').dispatchEvent(new w.Event('input'));
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  const mk = last(w, 'line_makeAdminBooking');
  ok('8-2 ★入れた日時（シフト外・翌月分も）で送る＝今までの道', !!mk && mk.startISO === new Date(2027, 0, 20, 22, 45).toISOString() && mk.trainerId === 'T2' && mk.kind === '通常', JSON.stringify(mk));
  //   入れ始めた後に担当を替えても手で入れた日時は消さない
  const w2 = boot(); await openForm(w2);
  setTrainer(w2, 'T2'); $(w2, 'ahPick').click(); await settle(); $(w2, 'weekHoldManual').click(); await settle();
  $(w2, 'ahDate').value = '2027-01-20'; $(w2, 'ahTime').value = '09:00'; $(w2, 'ahTime').dispatchEvent(new w2.Event('input'));
  setTrainer(w2, 'T1');
  ok('8-3 手で入れた日時は担当を替えても消さない', $(w2, 'ahTime').value === '09:00');
  ok('8-4 手の入力の後も［空き枠から選ぶ］で表へ戻れる', vis(w2, 'ahPick'));
}

// ================= 9. 代行・変更の表は今までどおり確認の画面へ =================
{
  const w = boot(); await openForm(w);
  setTrainer(w, 'T2'); $(w, 'ahPick').click(); await settle(); $(w, 'backToTrainer').click(); await settle();
  w.__g.startTrainerChange({ reservationId: 'R1', trainerId: 'T1', startISO: ISO(9, 0), customerName: 'テスト 五郎', customerId: 'C1' }); await settle();
  ok('9-1 変更の表では「空き枠に無い時刻で作る」を出さない・まとめて予約も出さない（今どおり）', cur(w) === 's-week' && !vis(w, 'weekHoldManual'));
  cell(w, 10).click(); await settle();
  ok('9-2 ★変更の表で ○ → 確認の画面（記入の画面へ戻らない）', cur(w) === 's-confirm', cur(w));
}

// ================= 10. 一般のトレーナー =================
{
  const w = boot({ owner: false }); await openForm(w);
  const opts = [...$(w, 'ahTrainer').options].map((x) => x.value);
  ok('10-1 担当は自分だけ', JSON.stringify(opts) === '["T1"]', JSON.stringify(opts));
  setKind(w, '通常'); $(w, 'ahName').value = 'テスト 六郎';
  $(w, 'ahPick').click(); await settle();
  ok('10-2 自分の枠の表', last(w, 'line_getTrainerSlots').trainerId === 'T1' && cur(w) === 's-week');
  cell(w, 16).click(); await settle();
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  const mk = last(w, 'line_makeAdminBooking');
  ok('10-3 自分の担当・枠の開始で送る', !!mk && mk.trainerId === 'T1' && mk.startISO === ISO(16, 0), JSON.stringify(mk));
}


// ================= 12. 関門②：状態を残さない =================
const HOLD_CLEAN = (w) => { const s = w.__g.state; return s._weekFrom !== 'hold' && s._holdDraft === null && s._holdPick === null && s.trainerId === 'T1' && s.trainerName === '架空一郎'; };
const HOLD_DUMP = (w) => { const s = w.__g.state; return JSON.stringify({ wf: s._weekFrom, d: s._holdDraft, p: s._holdPick, t: s.trainerId, n: s.trainerName }); };
async function pickT2(w) { setKind(w, '通常'); $(w, 'ahName').value = 'テスト 七郎'; setTrainer(w, 'T2'); $(w, 'ahPick').click(); await settle(); }
{
  //   ① 別の担当（T2）の表を開いたまま「← ホームに戻る」
  const w = boot(); await openForm(w); await pickT2(w);
  ok('12-0 表の間は T2・hold', w.__g.state.trainerId === 'T2' && w.__g.state._weekFrom === 'hold');
  $(w, 'weekHome').click(); await settle();
  ok('12-1 ★表からホーム（goHome）→ hold の状態を消し、担当は本人へ', HOLD_CLEAN(w) && cur(w) === 's-tadmin', HOLD_DUMP(w));
  //   T2 の枠を選んだ後にホームへ（選んだ枠も消える）
  const w1 = boot(); await openForm(w1); await pickT2(w1); cell(w1, 10).click(); await settle(); await pickT2(w1);
  w1.__g.goHome(); await settle();
  ok('12-1b 選んだ枠がある状態から goHome → 全部消える', HOLD_CLEAN(w1), HOLD_DUMP(w1));
  //   ③ そのあと代行：T2 を選ぶ → ○ → 確認の画面 → 代行の値
  w.__g.startProxyReservation('C9', 'テスト 八郎', 'T2'); await settle();
  [...w.document.querySelectorAll('#trainerList .trainer')].find((x) => x.textContent.includes('架空次郎')).click(); await settle();
  cell(w, 10).click(); await settle();
  ok('12-2 ★その後の代行：○ → 確認の画面（記入の画面へ戻らない）', cur(w) === 's-confirm', cur(w));
  $(w, 'confirmBtn').click(); await settle();
  const px = last(w, 'line_makeReservationLineProxy');
  ok('12-3 代行の送る値（会員・担当 T2・枠の開始）', !!px && px.customerId === 'C9' && px.trainerId === 'T2' && px.startISO === ISO(10, 0) && !sentOf(w, 'line_makeAdminBooking').length, JSON.stringify(px));
}
{
  //   ② 枠が読めない（line_getTrainerSlots の失敗）
  const w = boot({ handlers: { line_getTrainerSlots: { success: false, code: 'X' } } }); await openForm(w); await pickT2(w);
  ok('12-4 ★枠が読めない → エラーの画面・hold の状態を消し、担当は本人へ', cur(w) === 's-error' && HOLD_CLEAN(w), HOLD_DUMP(w) + ' ' + cur(w));
  let thrown = 0;
  const w2 = boot({ handlers: { line_getTrainerSlots: () => { thrown++; return Promise.reject(new Error('net')); } } });
  w2.__api = ((orig) => (p) => (p.action === 'line_getTrainerSlots' ? (w2.sent.push(p), Promise.reject(new Error('net'))) : orig(p)))(w2.__api);
  await openForm(w2); await pickT2(w2);
  ok('12-5 ★通信の失敗でも同じ', cur(w2) === 's-error' && HOLD_CLEAN(w2), HOLD_DUMP(w2) + ' ' + cur(w2));
}
{
  //   ③ 失敗の後の振替・オーナーの無料変更・会員の直行（同じ画面の中で続けて）
  let fail1 = true;
  const w = boot({ handlers: { line_getTrainerSlots: (p) => (fail1 ? { success: false, code: 'X' } : { success: true, slots: SLOTS.map((x) => Object.assign({}, x, { trainerId: p.trainerId })) }) } });
  await openForm(w); await pickT2(w);
  fail1 = false;
  w.__g.startTransfer({ reservationId: 'R2', trainerId: 'T1', trainerName: '架空一郎', startISO: ISO(9, 0) }); await settle();
  ok('12-6 その後の振替：担当 T1 の表・「空き枠に無い時刻で作る」は出さない', cur(w) === 's-week' && last(w, 'line_getTrainerSlots').trainerId === 'T1' && !vis(w, 'weekHoldManual'));
  cell(w, 14).click(); await settle();
  ok('12-7 ★振替：○ → 確認の画面', cur(w) === 's-confirm', cur(w));
  $(w, 'confirmBtn').click(); await settle();
  const tr = last(w, 'line_makeTransferReservation');
  ok('12-8 振替の送る値（担当 T1・枠の開始）', !!tr && tr.trainerId === 'T1' && tr.startISO === ISO(14, 0), JSON.stringify(tr));
  w.__g.goHome(); await settle();
  w.__g.startTrainerChange({ reservationId: 'R3', trainerId: 'T1', startISO: ISO(9, 0), customerName: 'テスト 九郎', customerId: 'C3' }, true); await settle();
  cell(w, 16).click(); await settle();
  $(w, 'confirmBtn').click(); await settle();
  const of = last(w, 'line_ownerFreeChange');
  ok('12-9 ★オーナーの無料変更：確認の画面へ進み、その予約の値で送る', !!of && of.reservationId === 'R3' && of.newStartISO === ISO(16, 0) && sentOf(w, 'line_makeAdminBooking').length === 0, JSON.stringify(of));
  //   会員の直行（loadTrainers：担当がいる・代行でない）
  w.__g.goHome(); await settle();
  const s = w.__g.state; s.defaultTrainerId = 'T2'; s.proxyMode = false; s._fromTrainerAdmin = false;
  w.__g.loadTrainers(); await settle();
  ok('12-10 ★会員の直行：担当の表（目印は lock・hold の分かれ道に入らない）', cur(w) === 's-week' && s._weekFrom === 'lock' && !vis(w, 'weekHoldManual'), cur(w) + ' ' + s._weekFrom);
  cell(w, 10).click(); await settle();
  ok('12-11 会員の直行：○ → 確認の画面', cur(w) === 's-confirm', cur(w));
}

// ================= 13. 関門②：送る直前の照らし合わせ =================
{
  const w = boot(); await openForm(w);
  setKind(w, '通常'); $(w, 'ahName').value = 'テスト 十郎'; setTrainer(w, 'T2');
  $(w, 'ahPick').click(); await settle(); cell(w, 10).click(); await settle();
  $(w, 'ahTime').value = '11:00';   // 欄だけが選んだ枠とずれた（表から選んだ道）
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  ok('13-1 ★欄の日時が選んだ枠と違う → 作らない', sentOf(w, 'line_makeAdminBooking').length === 0 && w.alerts[w.alerts.length - 1] === '空き枠から日時を選んでください。', JSON.stringify(w.alerts));
  $(w, 'ahTime').value = '10:00';
  w.__g.state._holdPick.trainerId = 'T1';   // 担当がずれた
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  ok('13-2 ★担当が選んだ枠と違う → 作らない', sentOf(w, 'line_makeAdminBooking').length === 0);
  w.__g.state._holdPick.trainerId = 'T2';
  btnT(w, 'この内容で予約枠を作る').click(); await settle();
  ok('13-3 合っていれば作る', sentOf(w, 'line_makeAdminBooking').length === 1 && last(w, 'line_makeAdminBooking').startISO === ISO(10, 0));
  ok('13-3b 作った後は hold の状態を消す', HOLD_CLEAN(w), HOLD_DUMP(w));
  //   招待（trial.js のボタン）も照らす
  const w2 = boot(); await openForm(w2); setTrainer(w2, 'T2');
  $(w2, 'ahPick').click(); await settle(); cell(w2, 10).click(); await settle();
  $(w2, 'ahTime').value = '18:00';
  w2.document.querySelector('[data-tri="invite-make"]').click(); await settle();
  ok('13-4 ★招待も欄が選んだ枠と違えば送らない', sentOf(w2, 'line_trialInviteCreate').length === 0 && w2.alerts[w2.alerts.length - 1] === '空き枠から日時を選んでください。', JSON.stringify(w2.alerts));
  $(w2, 'ahTime').value = '10:00';
  w2.document.querySelector('[data-tri="invite-make"]').click(); await settle();
  ok('13-5 合っていれば招待を送る', sentOf(w2, 'line_trialInviteCreate').length === 1 && last(w2, 'line_trialInviteCreate').startISO === ISO(10, 0));
  //   手入力の道は照らさない（表で選んだ後に手入力へ替えて時刻を変えても送れる）
  const w3 = boot(); await openForm(w3);
  setKind(w3, '通常'); $(w3, 'ahName').value = 'テスト 十一郎'; setTrainer(w3, 'T2');
  $(w3, 'ahPick').click(); await settle(); $(w3, 'weekHoldManual').click(); await settle();
  $(w3, 'ahDate').value = '2027-01-21'; $(w3, 'ahTime').value = '23:00';
  btnT(w3, 'この内容で予約枠を作る').click(); await settle();
  ok('13-6 ★手入力の道は照らさずに送る', sentOf(w3, 'line_makeAdminBooking').length === 1 && last(w3, 'line_makeAdminBooking').startISO === new Date(2027, 0, 21, 23, 0).toISOString());
}

// ================= 11. 版の印 =================
ok('11-1 版の印を上げた（設計107）', /var LIFF_BUILD = '2026-12-(15[b-z]|1[6-9][a-z]|[23]\d[a-z]) /.test(HTML));

console.log(`\n${fail === 0 ? '✅' : '❌'} 設計107 未登録客の枠を空き枠の表から: ${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
