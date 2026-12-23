// 設計115：開始を過ぎた予約を、オーナーだけが無料で取り消す（2026-12-22 オーナー決定）。
//   実行: node worker/test/owner-cancel-after.test.js
//
//   cancelReservationLine・_lbCxlAfter・_lbS3Cancel・listOwnerCancelAfter・_lbOca* を本物のまま、
//   台帳・カレンダー（B1・1F・トレーナー）・Script Property を身代わりにして入口から通す。
//   ① 開始後に無料取消 → 台帳 cancelled・備考・B1 とトレーナーの予定が消える・振替権なし・cancel_notes・通知・誰がいつの記録
//   ② 二重に押す／トレーナー・お客様／スイッチ off／期間（開始前・7日・先月・締めた月）／consumed
//   ③ カレンダー：部分一致の別の予定・2件・1F・消えない → 何も書かない
//   ④ 正本が D1：Worker へ afterStart・owner_free・owner（開始前のオーナーの無料には afterStart を付けない）
//   ⑤ 今の取消は変わらない（開始後の通常の取消・ownerFree は PAST）
//   ⑥ 一覧（オーナーだけ・期間・会員 ID を返さない）
//   ⑦ 配線（入口・D1 の作り直し・カレンダーの送り直し・画面）と画面の部品（_loadOwnerPast を本物のまま）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { writeLockSrc } from './_gas-lock-src.js';
import { OWNER_AFTER_DAYS } from '../src/routes/resv-confirm.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'liff/index.html'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}`); if (why) console.log(`   ${why}`); } }
function pluck(src, name) {
  const m = src.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('見つからない: ' + name);
  return m[0];
}
const OCA = (LB.match(/^var LB_OCA = \{[\s\S]*?\n\};/m) || [])[0];
if (!OCA) throw new Error('LB_OCA が見つからない');

// JST の壁時計（TZ=UTC でも JST で数える）
const jst = (y, m, d, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h - 9, mi);
function fmt(d, tz, f) {
  const j = new Date(new Date(d).getTime() + 9 * 3600000), p = (x) => String(x).padStart(2, '0');
  return String(f || 'yyyy/MM/dd HH:mm').replace('yyyy', j.getUTCFullYear()).replace('MM', p(j.getUTCMonth() + 1)).replace('dd', p(j.getUTCDate()))
    .replace('HH', p(j.getUTCHours())).replace('mm', p(j.getUTCMinutes()));
}
const OWNER = { trainerId: 'T0', role: 'owner', id: 'T0', name: 'オーナー' };
const TRAINER = { trainerId: 'T1', role: 'trainer', id: 'T1', name: '甲野 一郎', email: 'tr@example.invalid' };

function cal(evs) {
  return {
    evs,
    getEvents: (a, b) => evs.filter((e) => !e.deleted && e.start < b.getTime() && e.start + 3600000 > a.getTime()).map((e) => ({
      getTitle: () => e.title, getStartTime: () => new Date(e.start), getEndTime: () => new Date(e.start + 3600000), getId: () => e.id,
      deleteEvent: () => { if (e.failDelete === 'silent') return; if (e.failDelete) throw new Error('x'); e.deleted = true; },
    })),
  };
}

function world({ actor = OWNER, now, start, status = 'confirmed', on = true, maySee = true, b1 = null, f1 = [], tr = null, closed = [], mode = 'ledger', channel = 'line', evId = 'EV1', note = 'R1' }) {
  const row = [new Date(start), '山田', 'C1', 'Ucust', 'T1', '甲野 一郎', status, '', note, channel, '', 'S1', evId, '通常', 1, 60];
  const log = { writes: {}, credit: 0, push: [], outcome: [], cn: [], confirm: [], s3cal: 0 };
  const B1 = cal(b1 || [{ title: '[RESERVED] 通常_甲野_山田様_line', start, id: 'EV1' }]);
  const F1 = cal(f1);
  const TR = cal(tr || [{ title: '✅ 山田様｜セッション_line', start, id: 'TEV1' }]);
  class FakeDate extends Date { constructor(...a) { if (a.length === 0) super(now); else super(...a); } static now() { return now; } }
  const props = on ? { LB_OWNER_CANCEL_AFTER: '1' } : {};
  const sheet = {
    getLastRow: () => 2, getLastColumn: () => 16,
    getRange: (r, c, nr, nc) => (nr === undefined
      ? { setValue: (v) => { log.writes[c] = v; row[c - 1] = v; }, getValue: () => row[c - 1] }
      : { getValues: () => [row.slice(0, nc)] }),
  };
  const ctx = {
    _lbWpMark: () => {},
    Date: FakeDate, Math, String, Number, isNaN, JSON, Array, Object, RegExp, Logger: { log: () => {} },
    SETTINGS: { TIMEZONE: 'Asia/Tokyo', SESSION_MINUTES: 60 }, LINE_BOOKING: { RESV_SHEET: 'r' }, MAP_COL: { AUTH_STATE: 8 },
    CALENDAR_IDS: { CAPACITY_B1: 'b1', CAPACITY_1F: '1f' },
    CalendarApp: { getCalendarById: (id) => (id === 'b1' ? B1 : id === '1f' ? F1 : id === TRAINER.email ? TR : null) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    Utilities: { formatDate: fmt },
    getCustomerByLine: () => null,
    getTrainerByLine: () => actor,
    _lbSheet: () => sheet,
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {}, tryLock: () => true, hasLock: () => true }) },
    _lbParseResvDate: (v) => (v instanceof Date ? v : null),
    _lbTrainerById: () => TRAINER,
    _lbDeleteReservationEvents: () => { throw new Error('開始後の経路で今の削除を呼んだ'); },
    _lbConsumeReservationEvents: () => { throw new Error('開始後の経路で消化を呼んだ'); },
    _lbGrantTransferCredit: () => { log.credit++; },
    _lbFmtResvLabel: () => 'L', _lbMemberLang: () => 'ja', _lbSt: (lang, key) => '[' + key + ']',
    _lbPush: (to, text, kind) => { log.push.push({ to, text, kind }); },
    _lbNotifyHolding: () => false, _lbNotifyDeferFlushRes: () => {},
    getTrainerLineId: () => 'Utr', _lbTrainerNameLang: () => '担当',
    _lbTrainerMaySeeCustomer: () => maySee, _lbCustOwnerOf: () => 'T1',
    _lbResvGate: () => ({ mode }),
    _lbCnReady: () => ({ ok: true, sheet: { appendRow: (x) => log.cn.push(x) } }), _lbCnRow: (o) => o,
    _lbCustTrainerId: () => '', _lbNqDefer: () => true,
    _lbLogOutcome: (o, ch, d) => { log.outcome.push({ o, ch, d }); }, _lbCnMaintain: () => ({}), _lbCnMark: () => 0,
    _lbCustOwnerMap: () => ({ C1: 'T1' }), _lbCustOwnerFromMap: (m, c) => (m && c in m ? m[c] : null),
    _lbAllocSheet: () => ({}), _lbFindClosedManifest: (sh, mk) => (closed.indexOf(mk) >= 0 ? { row: 2 } : null),
    _lbResvLenCounted: () => 60,
    //   d1（設計105 S3）の身代わり
    _lbResvConfirm: (p) => { log.confirm.push(p); return { ok: true, body: { outcome: p.outcome, noteSuffix: '|無料取消（オーナー権限 2026/12/20 12:00）', jobs: [{ jobId: 'j1', kind: 'cal_b1' }, { jobId: 'j2', kind: 'cal_trainer' }, { jobId: 'j3', kind: 'ledger' }], leaseToken: 'L', at: now } }; },
    LB_RESV_RULES_VER: 'v-test', _lbS3OpId: () => 'G1', _lbS3CancelEvents: () => { log.s3cal++; return true; }, _lbS3Commit: (op, a) => { log.commit = a; return true; }, _lbResvCount: (k) => { log.count = (log.count || []).concat([k]); },
  };
  vm.createContext(ctx);
  vm.runInContext(writeLockSrc(LB) + [(LB.match(/^var LB_CXL_[A-Z_]+ = [^\n]+$/gm) || []).join('\n'), OCA,
    pluck(LB, '_lbIsOwnerRole'), pluck(LB, '_lbIsFreeCancelWindow'), pluck(LB, 'cancelReservationLine'), pluck(LB, '_lbS3Cancel'),
    pluck(LB, '_lbCxlExpect'), pluck(LB, '_lbCxlNormText'), pluck(LB, '_lbCxlNormalize'), pluck(LB, '_lbCxlLogErr'), pluck(LB, '_lbCxlAfter'),
    pluck(LB, '_lbNormName'), pluck(LB, '_lbStripSama'),
    pluck(LB, '_lbOcaOn'), pluck(LB, '_lbOcaSet'), pluck(LB, 'lbOwnerCancelAfterSetOn'), pluck(LB, 'lbOwnerCancelAfterSetOff'),
    pluck(LB, '_lbOcaVerdict'), pluck(LB, '_lbOcaTitleName'), pluck(LB, '_lbOcaEvsAt'), pluck(LB, '_lbOcaCalCheck'), pluck(LB, '_lbOcaDeleteEvents'),
    pluck(LB, 'listOwnerCancelAfter')].join('\n'), ctx);
  return { ctx, log, row, B1, F1, TR, props };
}
const NOW = jst(2026, 12, 20, 12);           // 12/20 12:00
const AGO18 = jst(2026, 12, 19, 18);         // 前の日の 18:00（18時間前）
const nothing = (w) => Object.keys(w.log.writes).length === 0 && !w.B1.evs.some((e) => e.deleted) && !w.TR.evs.some((e) => e.deleted) && w.log.cn.length === 0;

console.log('=== ① 開始後に無料取消 ===');
{
  const w = world({ now: NOW, start: AGO18 });
  const r = w.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true });
  ok('①-1 ★成功・afterStart・ownerFree・penalty なし・会員 ID を返す（D1 の作り直し）', r.success && r.afterStart === true && r.ownerFree === true && r.penalty === false && r.customerId === 'C1', JSON.stringify(r));
  ok('①-2 ★台帳は cancelled（回数が戻る）', w.row[6] === 'cancelled', w.row[6]);
  ok('①-3 ★備考はオーナーの無料取消と1文字も同じ形（取り込みの NOTE_SUFFIX_RE に合う）', /^R1\|無料取消（オーナー権限 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}）$/.test(w.row[8]), w.row[8]);
  ok('①-4 ★B1 の予定が消える（請求に乗らない）・トレーナーの予定も消える', w.B1.evs[0].deleted === true && w.TR.evs[0].deleted === true);
  ok('①-5 振替権を付けない', w.log.credit === 0);
  ok('①-6 ★cancel_notes：owner・owner_free・開始の時刻（開始後の取消は cancelled_at > start_at で読める）', w.log.cn.length === 1 && w.log.cn[0].actor === 'owner' && w.log.cn[0].outcome === 'owner_free' && w.log.cn[0].startAt === AGO18 && w.log.cn[0].cancelledAt > AGO18, JSON.stringify(w.log.cn));
  ok('①-7 ★お客様へは今のオーナーの無料取消と同じ文・トレーナーへも同じ', w.log.push.some((p) => p.to === 'Ucust' && /push_cancel_owner_free/.test(p.text)) && w.log.push.some((p) => p.to === 'Utr' && /無料取消・オーナー権限/.test(p.text)), JSON.stringify(w.log.push));
  ok('①-8 ★誰がいつ：CXL_OWNER_AFTER に操作したオーナーと開始から何分後（氏名・会員 ID・予約 ID は書かない）', w.log.outcome.some((o) => o.o === 'CXL_OWNER_AFTER' && o.d === 'by=T0 after_min=1080') && !w.log.outcome.some((o) => /C1|R1|山田/.test(o.d)), JSON.stringify(w.log.outcome));
  const again = w.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true });
  //   ★備考が 'R1|無料取消…' になるので2回目は行が見つからない（今の取消と同じ）＝画面は「すでに取り消されています」（_alreadyGone）
  ok('②-1 ★二重に押す → NOT_FOUND（画面は既に取り消し済みと出す）・2回目は何も書かない', (again.code === 'ALREADY' || again.code === 'NOT_FOUND') && w.log.cn.length === 1 && w.log.push.filter((p) => p.to === 'Ucust').length === 1, JSON.stringify(again));
}

console.log('=== ② 断る（何も書かない） ===');
{
  const cases = [
    ['②-2 ★担当トレーナー → FORBIDDEN', { actor: TRAINER }, 'FORBIDDEN'],
    ['②-3 ★お客様本人 → FORBIDDEN', { actor: null }, 'FORBIDDEN'],
    ['②-4 ★スイッチ off → NOT_ENABLED', { on: false }, 'NOT_ENABLED'],
    ['②-5 名簿に無い顧客 → FORBIDDEN', { maySee: false }, 'FORBIDDEN'],
    ['②-6 ★開始前 → NOT_STARTED', { start: jst(2026, 12, 20, 18) }, 'NOT_STARTED'],
    ['②-7 開始ちょうど → NOT_STARTED（開始前の扱い）', { start: NOW }, 'NOT_STARTED'],
    ['②-8 ★7日を1分超えた → TOO_OLD', { start: NOW - 7 * 86400000 - 60000 }, 'TOO_OLD'],
    ['②-9 ★先月（7日以内でも）→ PAST_MONTH', { now: jst(2026, 12, 2, 12), start: jst(2026, 11, 30, 18) }, 'PAST_MONTH'],
    ['②-10 ★締めた月 → CLOSED_MONTH', { closed: ['2026-12'] }, 'CLOSED_MONTH'],
    ['②-11 ★当日消化（consumed・備考 R1|当日消化取消）→ NOT_FOUND（今の取消と同じ）', { status: 'consumed', note: 'R1|当日消化取消' }, 'NOT_FOUND'],
    ['②-12 備考が予約 ID だけの consumed（古い形）→ ALREADY', { status: 'consumed' }, 'ALREADY'],
    ['②-12b 取消済み → NOT_FOUND', { status: 'cancelled', note: 'R1|無料取消' }, 'NOT_FOUND'],
  ];
  for (const [name, o, code] of cases) {
    const w = world(Object.assign({ now: NOW, start: AGO18 }, o));
    const r = w.ctx.cancelReservationLine(o.actor === null ? 'Ucust' : 'Uowner', 'R1', { ownerFreeAfter: true });
    ok(name, r.code === code && nothing(w) && w.log.push.length === 0, JSON.stringify({ r, w: w.log.writes }));
  }
  const w7 = world({ now: NOW, start: NOW - 7 * 86400000 });
  ok('②-13 ちょうど7日は通す（同じ月）', w7.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).success === true && w7.row[6] === 'cancelled');
  ok('②-14 7日は Worker の OWNER_AFTER_DAYS と同じ', /DAYS: 7,/.test(OCA) && OWNER_AFTER_DAYS === 7);
  //   TZ：UTC では前の月になる JST の月初（12/1 08:00 JST＝11/30 23:00 UTC）も JST で数える
  const wz = world({ now: jst(2026, 12, 3, 12), start: jst(2026, 12, 1, 8) });
  ok('②-15 ★月は JST で数える（12/1 08:00 JST は今月）', wz.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).success === true);
}

console.log('=== ③ カレンダー（請求が読む予定を1件に決められなければ何も書かない） ===');
{
  const other = { title: '[RESERVED] 通常_乙川_山田太郎様_line', start: AGO18, id: 'EV9' };
  const w1 = world({ now: NOW, start: AGO18, b1: [{ title: '[RESERVED] 通常_甲野_山田様_line', start: AGO18, id: 'EV1' }, other] });
  ok('③-1 ★同じ開始に名前が部分一致する別の会員の予定 → CAL_UNCLEAR・何も消さない', w1.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).code === 'CAL_UNCLEAR' && nothing(w1) && !other.deleted);
  const w2 = world({ now: NOW, start: AGO18, b1: [{ title: '[RESERVED] 通常_甲野_山田様_line', start: AGO18, id: 'EV1' }, { title: '通常_甲野_山田', start: AGO18, id: 'EV2' }] });
  ok('③-2 ★同じ会員の予定が2件 → CAL_UNCLEAR', w2.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).code === 'CAL_UNCLEAR' && nothing(w2));
  const w3 = world({ now: NOW, start: AGO18, f1: [{ title: '通常_甲野_山田', start: AGO18, id: 'F1' }] });
  ok('③-3 ★1F に請求が読む形の予定 → CAL_1F・何も書かない', w3.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).code === 'CAL_1F' && nothing(w3));
  const w3b = world({ now: NOW, start: AGO18, f1: [{ title: '[RESERVED] 通常_甲野_山田様_line', start: AGO18, id: 'F2' }] });
  ok('③-4 1F の _line の複製（請求が除く）は止めない', w3b.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).success === true);
  const w4 = world({ now: NOW, start: AGO18, b1: [{ title: '[RESERVED] 通常_甲野_山田様_line', start: AGO18, id: 'EV1', failDelete: true }] });
  const r4 = w4.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true });
  ok('③-5 ★B1 を消せない → CAL_FAILED・台帳は confirmed のまま', r4.code === 'CAL_FAILED' && w4.row[6] === 'confirmed' && Object.keys(w4.log.writes).length === 0 && w4.log.cn.length === 0, JSON.stringify(r4));
  const w4s = world({ now: NOW, start: AGO18, b1: [{ title: '[RESERVED] 通常_甲野_山田様_line', start: AGO18, id: 'EV1', failDelete: 'silent' }] });
  const r4s = w4s.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true });
  ok('③-5b ★消したはずの B1 が読み直すと残っている → CAL_FAILED・台帳は書かない（I-OCA2）', r4s.code === 'CAL_FAILED' && w4s.row[6] === 'confirmed' && Object.keys(w4s.log.writes).length === 0, JSON.stringify(r4s));
  const w5 = world({ now: NOW, start: AGO18, b1: [{ title: '[消化] 通常_甲野_山田様_line', start: AGO18, id: 'EV1' }] });
  ok('③-6 B1 が [消化] なのに台帳が confirmed（食い違い）→ CAL_UNCLEAR', w5.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).code === 'CAL_UNCLEAR' && nothing(w5));
  const w6 = world({ now: NOW, start: AGO18, b1: [] });
  const r6 = w6.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true });
  ok('③-7 B1 に予定が既に無い（前回の途中で消えた）→ 押し直しで台帳が揃う', r6.success === true && w6.row[6] === 'cancelled', JSON.stringify(r6));
  const w7 = world({ now: NOW, start: AGO18, evId: 'EVX' });
  ok('③-8 台帳の13列目の ID と違う予定 → CAL_UNCLEAR', w7.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).code === 'CAL_UNCLEAR' && nothing(w7));
  const w9 = world({ now: NOW, start: AGO18, tr: [{ title: '✅ 山田様｜セッション_line', start: AGO18, id: 'T1' }, { title: '✅ 山田様｜セッション_line', start: AGO18, id: 'T2' }, { title: '【消化】 山田様', start: AGO18, id: 'T3' }] });
  const r9 = w9.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true });
  ok('③-10 ★トレーナーの予定が2件あれば消さない（別の予約を巻き込まない）・消化の印は触らない・取消は成立（請求・同期は読まない）', r9.success === true && !w9.TR.evs.some((e) => e.deleted) && w9.B1.evs[0].deleted === true, JSON.stringify(r9));
  const w10 = world({ now: NOW, start: AGO18, b1: [{ title: '[TEST] [RESERVED] 通常_甲野_山田 様 _line', start: AGO18, id: 'EV1' }] });
  ok('③-11 題の [TEST]・様の前後の空白・_line の前の空白でも同じ会員と読む', w10.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).success === true && w10.B1.evs[0].deleted === true);
  const w8 = world({ now: NOW, start: AGO18, evId: '', b1: [{ title: '通常_甲野_山田', start: AGO18, id: 'EVS' }] });
  ok('③-9 取り込みの行（13列目が空・題が同期の形）も取り消せる', w8.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).success === true && w8.B1.evs[0].deleted === true);
}

console.log('=== ④ 正本が D1 ===');
{
  const w = world({ now: NOW, start: AGO18, mode: 'd1' });
  const r = w.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true, opId: 'G1' });
  const p = w.log.confirm[0] || {};
  ok('④-1 ★Worker へ op cancel・owner・owner_free・afterStart:true・開始の時刻', r.success && p.op === 'cancel' && p.actor === 'owner' && p.outcome === 'owner_free' && p.afterStart === true && p.expectStart === AGO18, JSON.stringify(p));
  ok('④-2 d1：台帳は Worker の備考・cancelled・★予定は ledger と同じ消し方（B1 とトレーナーの予定が消え、名前の照合の後始末は呼ばない・設計105 改訂5 V-4 ④）',
     w.row[6] === 'cancelled' && /オーナー権限/.test(w.row[8]) && w.log.s3cal === 0 && w.B1.evs[0].deleted === true && w.TR.evs[0].deleted === true
     && w.log.commit && w.log.commit.done.length === 3 && w.log.commit.release.length === 0 && !r.calLeft, JSON.stringify([w.log.commit, r]));
  const wl = world({ now: NOW, start: AGO18, mode: 'd1', b1: [{ title: '[RESERVED] 通常_甲野_山田様_line', start: AGO18, id: 'EV1', failDelete: 'silent' }] });
  const rl = wl.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true, opId: 'G1' });
  ok('④-5 ★d1 で B1 が消えない → 取消は成功（D1 は取り消し済み）・cal の job は拾い役へ（release）・ledger は done・calLeft・oca_b1_left を数える',
     rl.success === true && rl.calLeft === true && wl.row[6] === 'cancelled' && wl.log.commit.release.length === 2 && wl.log.commit.done.length === 1
     && (wl.log.count || []).indexOf('oca_b1_left') >= 0, JSON.stringify([rl, wl.log.commit, wl.log.count]));
  const wf = world({ now: NOW, start: AGO18, mode: 'd1', f1: [{ title: '通常_甲野_山田', start: AGO18, id: 'F1' }] });
  ok('④-3 ★d1 でも 1F の予定は Worker に送る前に断る', wf.ctx.cancelReservationLine('Uowner', 'R1', { ownerFreeAfter: true }).code === 'CAL_1F' && wf.log.confirm.length === 0);
  const wb = world({ now: NOW, start: jst(2026, 12, 20, 19), mode: 'd1' });
  wb.ctx.cancelReservationLine('Uowner', 'R1', { ownerFree: true });
  const pb = wb.log.confirm[0] || {};
  ok('④-4 ★開始前のオーナーの無料には afterStart を付けない（送る JSON に鍵が無い＝Worker の指紋が今のまま）', pb.outcome === 'owner_free' && !('afterStart' in JSON.parse(JSON.stringify(pb))), JSON.stringify(pb));
}

console.log('=== ⑤ 今の取消は変わらない ===');
{
  const w = world({ now: NOW, start: AGO18 });
  ok('⑤-1 ★開始後の通常の取消は PAST（何も書かない）', w.ctx.cancelReservationLine('Uowner', 'R1').code === 'PAST' && nothing(w));
  ok('⑤-2 ★開始後の ownerFree（今の入口）は PAST', w.ctx.cancelReservationLine('Uowner', 'R1', { ownerFree: true }).code === 'PAST' && nothing(w));
}

console.log('=== ⑥ 一覧 ===');
{
  const w = world({ now: NOW, start: AGO18 });
  const l = w.ctx.listOwnerCancelAfter('Uowner', 'C1');
  ok('⑥-1 ★オーナー：開始後7日以内・今月の confirmed を返す（会員 ID・会員の LINE は返さない）', l.success && l.enabled && l.items.length === 1 && l.items[0].reservationId === 'R1' && !/C1|Ucust/.test(JSON.stringify(l)), JSON.stringify(l));
  ok('⑥-2 ★トレーナー → FORBIDDEN', world({ now: NOW, start: AGO18, actor: TRAINER }).ctx.listOwnerCancelAfter('Utr', 'C1').code === 'FORBIDDEN');
  const off = world({ now: NOW, start: AGO18, on: false }).ctx.listOwnerCancelAfter('Uowner', 'C1');
  ok('⑥-3 ★スイッチ off → enabled:false・空', off.success && off.enabled === false && off.items.length === 0);
  ok('⑥-4 開始前・8日前・別の会員・consumed は出さない', world({ now: NOW, start: jst(2026, 12, 21, 10) }).ctx.listOwnerCancelAfter('Uowner', 'C1').items.length === 0
    && world({ now: NOW, start: NOW - 8 * 86400000 }).ctx.listOwnerCancelAfter('Uowner', 'C1').items.length === 0
    && world({ now: NOW, start: AGO18 }).ctx.listOwnerCancelAfter('Uowner', 'C2').items.length === 0
    && world({ now: NOW, start: AGO18, status: 'consumed' }).ctx.listOwnerCancelAfter('Uowner', 'C1').items.length === 0);
  ok('⑥-5 名簿に無い会員 → FORBIDDEN', world({ now: NOW, start: AGO18, maySee: false }).ctx.listOwnerCancelAfter('Uowner', 'C1').code === 'FORBIDDEN');
  const s = world({ now: NOW, start: AGO18, on: false });
  s.ctx.lbOwnerCancelAfterSetOn();
  const on1 = s.props.LB_OWNER_CANCEL_AFTER;
  s.ctx.lbOwnerCancelAfterSetOff();
  ok('⑥-6 スイッチ：SetOn で "1"・SetOff で値を消す', on1 === '1' && !('LB_OWNER_CANCEL_AFTER' in s.props));
}

console.log('=== ⑦ 配線と画面 ===');
{
  ok('⑦-1 ★専用の入口は ownerFreeAfter を付けて呼ぶ', /case 'line_ownerFreeCancelAfter': return cancelReservationLine\(lineUserId, params\.reservationId, \{ ownerFreeAfter: true, opId: _lbScreenOpId\(params\.opId\) \}\);/.test(LB));
  ok('⑦-2 一覧の入口', /case 'line_listOwnerCancelAfter': return listOwnerCancelAfter\(lineUserId, params\.customerId\);/.test(LB));
  ok('⑦-3 ★ほかの入口は ownerFreeAfter を付けない', (LB.match(/ownerFreeAfter: true/g) || []).length === 1);
  const ew = (PE.match(/var EDGE_AFTER_WRITE = \{([\s\S]*?)\};/) || [])[1] || '';
  const ec = (PE.match(/var EDGE_CALSYNC_AFTER = \{([\s\S]*?)\};/) || [])[1] || '';
  ok('⑦-4 ★D1 の作り直し（EDGE_AFTER_WRITE）とカレンダーの送り直し（EDGE_CALSYNC_AFTER）', /line_ownerFreeCancelAfter: 1/.test(ew) && /line_ownerFreeCancelAfter: 1/.test(ec));
  ok('⑦-5 画面：書き込みの印（写しを信用しない）', /EDGE_WRITE_ACTIONS = \/\^\([^)]*ownerFreeCancel/.test(HTML) && /^ownerFreeCancelAfter$/.test('ownerFreeCancelAfter') && new RegExp((HTML.match(/EDGE_WRITE_ACTIONS = \/(\^\([^)]*\))\//) || [])[1]).test('ownerFreeCancelAfter'));
  ok('⑦-6 ★画面：再試行しない', /'ownerFreeChange', 'ownerFreeCancelAfter',/.test(HTML));
  ok('⑦-7 ★画面：過ぎたご予約はオーナーのときだけ読みに行く', /if \(state\._isOwner\) \{\s*var pastBox = document\.createElement\('div'\); box\.appendChild\(pastBox\);\s*_loadOwnerPast\(customerId, pastBox, state\._detailGen\);/.test(HTML));

  //   画面の部品を本物のまま（_loadOwnerPast・ownerFreeCancelAfter）
  const src = (HTML.match(/  function _loadOwnerPast\(customerId, holder, gen\)\{[\s\S]*?\n  \}\n  function ownerFreeCancelAfter\(r, customerId\)\{[\s\S]*?\n  \}\n/) || [])[0];
  ok('⑦-8 取り出し', !!src);
  function el(tag) { return { tag, children: [], style: {}, className: '', textContent: '', appendChild(c) { this.children.push(c); return c; } }; }
  function all(n, out = []) { out.push(n); (n.children || []).forEach((c) => all(c, out)); return out; }
  async function screen(res, gen = 1, conf = true) {
    const sent = [], errors = [], reloads = [];
    const ctx = {
      String, Promise, state: { _detailGen: 1 }, document: { createElement: el }, window: { confirm: () => conf, alert: () => {} },
      api: (q) => { sent.push(q); return Promise.resolve(q.action === 'line_listOwnerCancelAfter' ? res : { success: true }); },
      _opNew: () => 'op-1', _alreadyGone: () => false, _resvCodeText: () => null, _edgeMarkStale: () => {}, t: (k) => k,
      showError: (m) => errors.push(m), renderCustomerDetail: (id) => reloads.push(id),
    };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    const holder = el('div');
    ctx._loadOwnerPast('C1', holder, gen);
    await new Promise((r) => setTimeout(r, 0));
    return { ctx, holder, sent, errors, reloads };
  }
  const a = await screen({ success: true, enabled: true, items: [{ reservationId: 'R1', dateLabel: 'L', customerName: '山田', transfer: false }] });
  const btn = all(a.holder).find((n) => n.tag === 'button');
  ok('⑦-9 ★一覧があれば見出しと［無料で取り消す（オーナー）］を出す・説明文の段落を足さない', !!btn && btn.textContent === '無料で取り消す（オーナー）' && !all(a.holder).some((n) => n.tag === 'p'), JSON.stringify(all(a.holder).map((n) => n.tag + ':' + n.textContent)));
  btn.onclick();
  await new Promise((r) => setTimeout(r, 0));
  const w = a.sent.find((q) => q.action === 'line_ownerFreeCancelAfter');
  ok('⑦-10 ★押すと専用の入口へ予約 ID と opId を送り、詳細を読み直す', w && w.reservationId === 'R1' && w.opId === 'op-1' && a.reloads[0] === 'C1', JSON.stringify(a.sent));
  const off = await screen({ success: true, enabled: false, items: [] });
  const old = await screen({ success: false, code: 'UNKNOWN_ACTION' });
  ok('⑦-11 ★スイッチ off・古い GAS（知らない操作）は何も出さない・エラーも出さない', off.holder.children.length === 0 && old.holder.children.length === 0 && old.errors.length === 0);
  const stale = await screen({ success: true, enabled: true, items: [{ reservationId: 'R1', dateLabel: 'L', customerName: '山田' }] }, 0);
  ok('⑦-12 開き直した後の古い応答は捨てる', stale.holder.children.length === 0);
  const no = await screen({ success: true, enabled: true, items: [{ reservationId: 'R1', dateLabel: 'L', customerName: '山田' }] }, 1, false);
  all(no.holder).find((n) => n.tag === 'button').onclick();
  await new Promise((r) => setTimeout(r, 0));
  ok('⑦-13 確認で［キャンセル］なら送らない', !no.sent.some((q) => q.action === 'line_ownerFreeCancelAfter'));
}

console.log((fail === 0 ? '✅ ' : '⚠️ ') + `設計115 開始後のオーナーの無料取消 検証: ${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
