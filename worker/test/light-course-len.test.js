// 設計92 ライトコース：新しく取る予約の長さ（I-LIGHT2）
//   ① 答えの表（fixtures/light-len.json の T1〜T14＋境目の行）を GAS（BookingRules.js）と Worker（light-len.js）の両方に当てる
//   ② GAS の入口 _lbSessionMinutesFor：スイッチ off は契約を読まず今と同じ／判定できなければ60（体験の契約は90）に倒して why ごとに数える
//   ③ Worker の lightLenByDay：写しが古い・見出しが無い・判定できない日がある＝答えない（why）／読めた日は 30・60
//   ④ 台帳の16列目の読み方 _lbResvLenOf の答えの表（GAS・Worker 共通）
//   ★会員・顧客は架空の値だけ
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import * as W from '../src/light-len.js';
import { lightLenByDay, lightRowsFromCalc } from '../src/lib/light-slots.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const require_ = createRequire(import.meta.url);
const G = require_(join(ROOT, 'gas/BookingRules.js'));
const FX = JSON.parse(readFileSync(join(HERE, 'fixtures/light-len.json'), 'utf8'));
const LB = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
const BR = readFileSync(join(ROOT, 'gas/BookingRules.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }
const J = (x) => JSON.stringify(x);

// ================= ① 答えの表 =================
console.log('=== ① 答えの表（GAS と Worker 共通）===');
const ids = new Set(), whys = new Set();
for (const c of FX.cases) {
  const g = G._lbLightLenDecide(c.rows, c.day), w = W._lbLightLenDecide(c.rows, c.day);
  ok(`①-${c.id} GAS の答え`, J(g) === J(c.expect), `got ${J(g)} want ${J(c.expect)}`);
  ok(`①-${c.id} Worker の答えが GAS と同じ`, J(w) === J(g), `worker ${J(w)}`);
  ids.add(c.id); whys.add(c.expect.why);
  //   呼び手の振る舞いの列（gas・worker）が答えと矛盾しない
  const gasWant = c.expect.min === null ? 'gas60' : String(c.expect.min);
  ok(`①-${c.id} 表の gas 列が答えと合う`, c.gas === gasWant, c.gas);
  const wWant = c.expect.min === null ? 'fallback' : (c.expect.min === 30 ? 'set30' : 'set60');
  ok(`①-${c.id} 表の worker 列が答えと合う`, c.worker === wWant, c.worker);
}
for (const id of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T12', 'T14']) ok('①-数 ★表に ' + id + ' がある（足し忘れの防止）', ids.has(id));
for (const id of ['T11', 'T13']) ok('①-数 ★呼び手の段の行に ' + id + ' がある', FX.callerCases.some((x) => x.id === id));
ok('①-数 why の集合（ok・no_row・course_mixed・course_split・light_ticket_bridge・light_mid_month）', J([...whys].sort()) === J(['course_mixed', 'course_split', 'light_mid_month', 'light_ticket_bridge', 'no_row', 'ok']), J([...whys]));
ok('①-数 ★60分の会員を30分にする行が無い（ライトと読めた行だけ30）', FX.cases.every((c) => c.expect.min !== 30 || c.rows.some((r) => String(r.course).indexOf('ライト') >= 0)));

// ================= ④ 台帳の16列目 =================
console.log('=== ④ 台帳の16列目の読み方 ===');
for (const [i, c] of FX.resvLen.entries()) {
  const row = new Array(16).fill(''); row[13] = c.bt;
  if (c.short15) row.length = 15; else row[15] = c.row15;
  const g = G._lbResvLenOf(row), w = W._lbResvLenOf(row);
  ok(`④-${i + 1} ${J(c)} → ${c.want}`, g === c.want && w === c.want, `gas ${g} worker ${w}`);
}

// ================= ② GAS の入口 =================
console.log('=== ② GAS の入口 _lbSessionMinutesFor ===');
const region = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b); if (i < 0 || j < i) throw new Error('区切りが無い: ' + a); return src.slice(i, j); };
const pluck = (src, name) => { const m = src.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('無い: ' + name); return m[0]; };
const GAS_LIGHT = region(BR, '// ==== 設計92 ライトの長さ 始まり ====', '// ==== 設計92 ライトの長さ 終わり ====')
  + region(LB, '// ==== 設計92 ライトコース（GAS の入口） 始まり ====', '// ==== 設計92 ライトコース（GAS の入口） 終わり ====')
  + pluck(LB, '_lbUtf8Bytes');
const COLS = { name: 0, type: 1, course: 2, start: 3, end: 4, method: 5, phone: -1, custId: -1 };
const jd = (ymd) => new Date(ymd + 'T00:00:00+09:00');
function crow(type, course, start, end, method) { return { row: ['会員', type, course, start || '', end || '', method || ''], cols: COLS, start: start ? jd(start) : null, end: end ? jd(end) : null }; }
function gasWorld(o) {
  const props = Object.assign({}, o.props || {});
  const log = { contractReads: 0 };
  const ctx = {
    SETTINGS: { SESSION_MINUTES: 60, TRIAL_SESSION_MINUTES: 90 },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    _lbContractRowsAll: () => { log.contractReads++; if (o.throwRead) throw new Error('x'); return o.rows; },
    Logger: { log: () => {} }, JSON, Date, Math, Object, String, Number, Array, RegExp, isFinite,
  };
  vm.createContext(ctx);
  vm.runInContext(GAS_LIGHT, ctx);
  return { ctx, props, log };
}
const ci = (extra) => Object.assign({ customerId: 'C1', customerName: '会員', contractType: '通常' }, extra || {});
const at = (ymd, h) => new Date(ymd + 'T' + String(h).padStart(2, '0') + ':00:00+09:00').getTime();
const lightRows = [crow('通常', '', '2026-09-01', '2026-11-30'), crow('通常', 'ライト', '2026-12-01', '')];
{
  const w = gasWorld({ rows: lightRows });
  const r = w.ctx._lbSessionMinutesFor(ci(), at('2026-12-10', 10));
  ok('②-1 ★T13 スイッチ off（無い）は契約を読まず60', r.min === 60 && r.kind === 'standard' && r.src === 'off' && w.log.contractReads === 0, J(r));
  const t = w.ctx._lbSessionMinutesFor(ci({ contractType: '体験' }), at('2026-12-10', 10));
  ok('②-2 off の体験の契約は90・kind trial（今と同じ）', t.min === 90 && t.kind === 'trial', J(t));
  w.ctx._lbLightStatFlush(at('2026-12-10', 10));
  ok('②-3 off は何も数えない', !w.props.LB_LIGHT_STAT, w.props.LB_LIGHT_STAT);
}
{
  const w = gasWorld({ rows: lightRows, props: { LB_LIGHT_COURSE: 'list:C9,C1' } });
  const a = w.ctx._lbSessionMinutesFor(ci(), at('2026-12-10', 10));
  ok('②-4 ★T1 名簿の会員・ライトの月額の日は30・kind light', a.min === 30 && a.kind === 'light' && !a.fell, J(a));
  const b = w.ctx._lbSessionMinutesFor(ci(), at('2026-11-30', 10));
  ok('②-5 切替の月の末日（11/30）は60', b.min === 60 && b.kind === 'standard', J(b));
  const o = w.ctx._lbSessionMinutesFor(ci({ customerId: 'C2' }), at('2026-12-10', 10));
  ok('②-6 名簿に無い会員は off と同じ（契約を読まない）', o.min === 60 && o.src === 'off', J(o));
  w.ctx._lbLightStatFlush(at('2026-12-10', 12));
  const st = JSON.parse(w.props.LB_LIGHT_STAT)['2026-12-10'];
  ok('②-7 母数 new:asked＝2・new:light＝1', st['new:asked'] === 2 && st['new:light'] === 1, J(st));
}
for (const [id, rows, why] of [
  ['T9', [crow('通常', '', '2026-09-01', '2026-12-14'), crow('通常', 'ライト', '2026-12-15', '')], 'light_mid_month'],
  ['T8', [crow('チケット', 'ライト', '2026-12-01', '2027-01-31')], 'light_ticket_bridge'],
  ['T3', [crow('通常', 'ライト', '2026-12-01', ''), crow('チケット', '', '2026-12-01', '2027-01-31')], 'course_mixed'],
  ['T6', [crow('通常', 'ライト', '2026-12-01', ''), crow('通常', '', '2026-12-01', '')], 'course_split'],
]) {
  const w = gasWorld({ rows, props: { LB_LIGHT_COURSE: 'on' } });
  const r = w.ctx._lbSessionMinutesFor(ci(), at('2026-12-20', 10));
  ok(`②-${id} 判定できない（${why}）は60に倒す・fell`, r.min === 60 && r.fell === true && r.why === why, J(r));
  const t = w.ctx._lbSessionMinutesFor(ci({ contractType: '体験' }), at('2026-12-20', 10));
  ok(`②-${id} 体験の契約の会員は倒しても90（今と同じ）`, t.min === 90 && t.kind === 'trial', J(t));
  w.ctx._lbLightStatFlush(at('2026-12-20', 11));
  const st = JSON.parse(w.props.LB_LIGHT_STAT)['2026-12-20'];
  ok(`②-${id} new:${why} を数える（母数 asked と同じ回数）`, st['new:' + why] === 2 && st['new:asked'] === 2, J(st));
}
{
  const w = gasWorld({ rows: lightRows, props: { LB_LIGHT_COURSE: 'on' }, throwRead: true });
  const r = w.ctx._lbSessionMinutesFor(ci(), at('2026-12-10', 10));
  ok('②-T11 契約を読めない（例外）＝60・contract_unread', r.min === 60 && r.why === 'contract_unread' && r.fell, J(r));
  const noCourse = [{ row: ['会員', '通常'], cols: Object.assign({}, COLS, { course: -1 }), start: jd('2026-12-01'), end: null }];
  const w2 = gasWorld({ rows: noCourse, props: { LB_LIGHT_COURSE: 'on' } });
  const r2 = w2.ctx._lbSessionMinutesFor(ci(), at('2026-12-10', 10));
  ok('②-T11b 見出しのコース列が決められない＝contract_unread', r2.min === 60 && r2.why === 'contract_unread', J(r2));
  const gap = []; gap.migrationGap = true;
  const w3 = gasWorld({ rows: gap, props: { LB_LIGHT_COURSE: 'on' } });
  ok('②-T11c 移行のすき間（同名の未採番行）＝contract_unread', w3.ctx._lbSessionMinutesFor(ci(), at('2026-12-10', 10)).why === 'contract_unread');
  const w4 = gasWorld({ rows: [], props: { LB_LIGHT_COURSE: 'on' } });
  const r4 = w4.ctx._lbSessionMinutesFor(ci(), at('2026-12-10', 10));
  ok('②-T10 掛かる行が無い＝60・倒れた数に入れない（no_row）', r4.min === 60 && r4.why === 'no_row' && !r4.fell, J(r4));
}
{
  const w = gasWorld({ rows: lightRows });
  ok('②-8 スイッチの値の読み：on・list・他', w.ctx._lbLightSwitchFor('on', 'X') === true && w.ctx._lbLightSwitchFor('list: A , B', 'B') === true
     && w.ctx._lbLightSwitchFor('list:A', 'B') === false && w.ctx._lbLightSwitchFor('ON', 'A') === false && w.ctx._lbLightSwitchFor('', 'A') === false);
  ok('②-9 エディタの関数：SetList は名簿・Off は値を消す', /名簿 2人/.test(w.ctx.lbLightCourseSetList('C1, C2')) && w.props.LB_LIGHT_COURSE === 'list:C1,C2'
     && (w.ctx.lbLightCourseSetOff(), !('LB_LIGHT_COURSE' in w.props)));
  ok('②-10 SetList に空を渡しても何も変えない', /何も変えていません/.test(w.ctx.lbLightCourseSetList('')) && !('LB_LIGHT_COURSE' in w.props));
}
//   配線：確定の芯はこの1つの関数から長さと体験を取る（画面の値を使わない）
{
  const core = pluck(LB, '_lbReserveCoreImpl');
  ok('②-11 ★配線：_lbReserveCoreImpl は _lbSessionMinutesFor(custInfo, start) の答えで押さえる・body の長さを読まない',
     /_lbSessionMinutesFor\(custInfo, start\.getTime\(\)\)/.test(core) && /var _sessMins = _len\.min;/.test(core) && !/body\.(sessionMin|lengthMin|minutes)/.test(core));
  ok('②-12 返り値に sessionMin・isTrial', /sessionMin: _sessMins, isTrial: _isTrial/.test(core));
  ok('②-13 台帳の16列目へ押さえた長さを渡す', /sessionMin: _sessMins  \/\/ 設計92/.test(core));
}

// ================= ③ Worker の lightLenByDay =================
console.log('=== ③ Worker の lightLenByDay ===');
function fakeEnv(o) {
  const NOW = o.now;
  return {
    DB: {
      prepare(sql) {
        const st = {
          args: [],
          bind(...a) { this.args = a; return this; },
          async first() { if (/calc_meta/.test(sql)) return o.meta === undefined ? { payload: JSON.stringify({ cols: { name: 0, type: 1, course: 2, start: 3, end: 4, method: 5 } }) } : o.meta; return null; },
          async all() {
            if (/sync_state/.test(sql)) return { results: (o.sync || ['calcContracts', 'calcMeta', 'calcReservations', 'opening']).map((k) => ({ key: k, synced_at: o.syncAt == null ? NOW - 60000 : o.syncAt })) };
            if (/calc_contract_rows/.test(sql)) return { results: o.rows };
            return { results: [] };
          },
        };
        return st;
      },
    },
  };
}
const ms = (ymd) => jd(ymd).getTime();
const cr = (idx, type, course, start, end, method) => ({ idx, row_json: JSON.stringify(['会員', type, course, start || '', end || '', method || '']), start_ms: start ? ms(start) : null, end_ms: end ? ms(end) : null });
const NOW = ms('2026-12-05') + 10 * 3600000;
const okRows = [cr(0, '通常', '', '2026-09-01', '2026-11-30'), cr(1, '通常', 'ライト', '2026-12-01', '')];
{
  const r = await lightLenByDay(fakeEnv({ now: NOW, rows: okRows }), 'C1', ['2026-11-30', '2026-12-10'], NOW);
  ok('③-1 読めた日：11/30＝60・12/10＝30・any30', r.ok && r.lenByDay['2026-11-30'] === 60 && r.lenByDay['2026-12-10'] === 30 && r.any30, J(r));
  const s = await lightLenByDay(fakeEnv({ now: NOW, rows: okRows, syncAt: NOW - 46 * 60000 }), 'C1', ['2026-12-10'], NOW);
  ok('③-2 ★T11 写しが45分以上古い＝答えない（contract_stale）', !s.ok && s.why === 'contract_stale', J(s));
  const sp = await lightLenByDay(fakeEnv({ now: NOW, rows: okRows, sync: ['calcContracts', 'calcMeta', 'opening'] }), 'C1', ['2026-12-10'], NOW);
  ok('③-3 材料が欠けている＝contract_stale', !sp.ok && sp.why === 'contract_stale', J(sp));
  const nm = await lightLenByDay(fakeEnv({ now: NOW, rows: okRows, meta: null }), 'C1', ['2026-12-10'], NOW);
  ok('③-4 見出しが無い＝contract_stale', !nm.ok && nm.why === 'contract_stale');
  const nc = await lightLenByDay(fakeEnv({ now: NOW, rows: okRows, meta: { payload: JSON.stringify({ cols: { name: 0, type: 1, start: 3, end: 4 } }) } }), 'C1', ['2026-12-10'], NOW);
  ok('③-5 見出しにコース列が無い＝contract_stale', !nc.ok && nc.why === 'contract_stale');
  const mid = await lightLenByDay(fakeEnv({ now: NOW, rows: [cr(0, '通常', '', '2026-09-01', '2026-12-14'), cr(1, '通常', 'ライト', '2026-12-15', '')] }), 'C1', ['2026-12-10', '2026-12-20'], NOW);
  ok('③-6 ★判定できない日が1日でもあれば答えない（light_mid_month）', !mid.ok && mid.why === 'light_mid_month', J(mid));
  const none = await lightLenByDay(fakeEnv({ now: NOW, rows: [] }), 'C1', ['2026-12-10'], NOW);
  ok('③-7 T10 行が無い＝60・noRow（答える）', none.ok && none.lenByDay['2026-12-10'] === 60 && none.noRow, J(none));
  const trial = await lightLenByDay(fakeEnv({ now: NOW, rows: [cr(0, '体験', '', '2026-12-01', '2026-12-31')] }), 'C1', ['2026-12-10'], NOW);
  ok('③-8 T12 体験は枠の上では60の組', trial.ok && trial.lenByDay['2026-12-10'] === 60, J(trial));
  const bad = await lightLenByDay(fakeEnv({ now: NOW, rows: [{ idx: 0, row_json: '{', start_ms: null, end_ms: null }] }), 'C1', ['2026-12-10'], NOW);
  ok('③-9 写しの行が壊れている＝contract_stale', !bad.ok && bad.why === 'contract_stale');
}
{
  const lr = lightRowsFromCalc({ type: 1, course: 2, start: 3, end: 4, method: 5 }, [{ idx: 0, row_json: JSON.stringify(['x', '通常', 'ライト', 'あいう', '', '']), start_ms: null, end_ms: null }]);
  ok('③-10 開始日のセルに値があるのに読めない＝startBad（→ light_mid_month）', lr[0].startBad === true && W._lbLightLenDecide(lr, '2026-12-10').why === 'light_mid_month', J(lr));
}

console.log(`${fail ? '❌' : '✅'} 設計92 新しく取る予約の長さ（I-LIGHT2）: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
