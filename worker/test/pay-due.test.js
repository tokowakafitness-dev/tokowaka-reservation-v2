// 設計75 段A：払われるはずの行と状態の決め方（純粋な関数）の検査
//   T1・T1b（規則と値の読み方）・T2（判定できないは unpaid にならない・決め方の表・締めの日の境目）・T4 の還元の規則
//   実行: node worker/test/pay-due.test.js
//   ★会員・金額は架空の値だけ
import {
  parseAmount, methodClass, payLinesFor, payGate, decideStates, reduceMarks, overdueFromMs, monthStartMs, addMonths,
  PAY_METHOD_AUTO, PAY_METHOD_MANUAL, _setPayAllowForTest,
} from '../src/lib/pay-due.js';
import { HEADERS, COLS, row } from './_pay-fixture.mjs';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

const META = { cols: COLS, headers: HEADERS };
const JST = 9 * 3600000;
const day = (mk, d) => monthStartMs(mk) + (d - 1) * 86400000;   // その月の d 日 0:00（JST）
const MK = '2026-11';
const rowsOf = (list) => list.map((o, i) => ({ row_key: 'C1#' + i, row: row(o), start_ms: o.start ?? day(MK, 1), end_ms: o.end ?? day('2027-04', 30) }));
const ALLOW = { auto: ['カード継続', '口座振替'], manual: ['振込', '現金'] };

// ---------------- T1b 値の読み方 ----------------
ok('T1b 数', parseAmount(16500) === 16500);
ok('T1b 「16,500円」', parseAmount(' 16,500円 ') === 16500 && parseAmount('¥3,300') === 3300);
for (const bad of ['2026-11-01T00:00:00.000Z', '1929/07/23', 1.5, -1, '1e5', NaN, Infinity, '', null, true, '16500.0', '-300', 2 ** 60])
  ok('T1b 受けない ' + JSON.stringify(bad), parseAmount(bad) === null);

// ---------------- 支払い方 ----------------
// ---- 本番の許可の一覧（P1 の実際の値・オーナーの決定 2026-12-01）。引数を渡さない＝定数で判定 ----
ok('一覧は定数そのもの（17日の組）', JSON.stringify(PAY_METHOD_AUTO) === JSON.stringify(['クレジット継続', '口座振替']));
ok('一覧は定数そのもの（25日の組）', JSON.stringify(PAY_METHOD_MANUAL) === JSON.stringify(['クレジット単発', 'クレジット単発（次回）', 'ペイペイ', '現金', '振込']));
for (const v of ['クレジット継続', '口座振替']) ok('17日 ' + v, methodClass(v) === 'auto');
for (const v of ['クレジット単発', 'クレジット単発（次回）', 'ペイペイ', '現金', '振込']) ok('25日 ' + v, methodClass(v) === 'manual');
//   確認が要る：シートにあるが一覧に入れないと決めた値・空欄・似た語（部分一致・言い換えをしない）
for (const v of ['支払い済み', '初回支払い済', '', '   ', null, undefined, 'クレジット', 'カード継続', 'クレジット継続（旧）', 'クレジット単発（前回）',
  'PayPay', 'paypay', '振り込み', '口座引落', 'チケット'])
  ok('確認が要る ' + JSON.stringify(v), methodClass(v) === null);
//   表記ゆれ（設計75 §4-3b「前後の空白を落とし全角・半角をそろえて完全一致」）
ok('前後の空白（半角・全角・改行）は落とす', methodClass(' クレジット継続 ') === 'auto' && methodClass('\u3000現金\u3000') === 'manual' && methodClass('振込\n') === 'manual');
ok('全角・半角の括弧はそろえる', methodClass('クレジット単発(次回)') === 'manual');
ok('半角カナはそろえる', methodClass('ﾍﾟｲﾍﾟｲ') === 'manual');
ok('★途中の空白は落とさない（別の値＝確認が要る）', methodClass('クレジット 継続') === null && methodClass('クレジット単発 （次回）') === null && methodClass('ペイ\u3000ペイ') === null);
//   配線：定数の一覧で行の締めの日が決まる（payLinesFor に allow を渡さない）
{
  const mk = (pay) => payLinesFor([{ row_key: 'C9#1', row: row({ freq: 4, price: 16500, pay }), start_ms: day(MK, 1), end_ms: day('2027-04', 30) }], META, MK);
  const a = (await mk('クレジット継続')).lines[0], m = (await mk('ペイペイ')).lines[0], x = (await mk('支払い済み')).lines[0], e = (await mk('')).lines[0];
  ok('配線 クレジット継続＝auto・due', a.method === 'auto' && a.base === 'due', JSON.stringify(a));
  ok('配線 ペイペイ＝manual・due', m.method === 'manual' && m.base === 'due', JSON.stringify(m));
  ok('配線 支払い済み＝check（method_unknown）', x.method === null && x.base === 'check' && x.reasons.includes('method_unknown'), JSON.stringify(x));
  ok('配線 空欄＝check（method_unknown）', e.method === null && e.base === 'check' && e.reasons.includes('method_unknown'), JSON.stringify(e));
}
ok('空の一覧では全部判定できない', methodClass('カード継続', { auto: [], manual: [] }) === null && methodClass('振込', { auto: [], manual: [] }) === null);
ok('完全一致だけ（全角半角・空白は畳む）', methodClass(' カード継続 ', ALLOW) === 'auto' && methodClass('振込', ALLOW) === 'manual');
ok('部分一致しない', methodClass('カード継続（旧）', ALLOW) === null && methodClass('振', ALLOW) === null && methodClass('', ALLOW) === null);
ok('両方にある値は判定できない', methodClass('x', { auto: ['x'], manual: ['x'] }) === null);

// ---------------- T1 規則 ----------------
async function lines(list, mk = MK, allow = ALLOW, meta = META) { return payLinesFor(rowsOf(list), meta, mk, allow); }
{
  const r = await lines([{ freq: 4, price: 16500 }]);
  ok('R6 月額は毎月の単価・due', r.lines.length === 1 && r.lines[0].kind === 'monthly' && r.lines[0].amount === 16500 && r.lines[0].base === 'due', JSON.stringify(r));
  const r0 = await lines([{ freq: 4, price: 16500 }], MK, { auto: [], manual: [] });
  ok('支払い方を判定できない月額は check（method_unknown）', r0.lines[0].base === 'check' && r0.lines[0].reasons.includes('method_unknown'));
  const rk = await lines([{ freq: 0, price: 3300 }]);
  ok('休会（頻度0・3,300円）はそのまま出る', rk.lines[0].amount === 3300 && rk.lines[0].base === 'due');
  const re = await lines([{ freq: 4, price: 16500, method: '' }]);
  ok('残数方式が空でも月額（残数の計算と同じ）', re.lines[0].kind === 'monthly' && re.lines[0].base === 'due');
  const rm = await lines([{ freq: 4, price: 16500, start: day(MK, 10) }]);
  ok('R5 月途中に始まる月額は check（R6 より先）', rm.lines[0].base === 'check' && rm.lines[0].reasons.includes('monthly_mid_start'));
  const rt = await lines([{ method: 'チケット', ticket: 4, price: 5500, start: day(MK, 3), end: day(MK, 30) }]);
  ok('R4 チケットは開始日の月に単価×枚数', rt.lines[0].kind === 'ticket' && rt.lines[0].amount === 22000 && rt.lines[0].base === 'due');
  const rt2 = await lines([{ method: 'チケット', ticket: 4, price: 5500, start: day('2026-10', 3), end: day(MK, 30) }]);
  ok('R4 開始日の月でなければ行が無い', rt2.lines.length === 0);
  const rt0 = await lines([{ method: 'チケット', ticket: 4, price: 0, start: day(MK, 3) }]);
  ok('R4 0円のつなぎ行は none', rt0.lines[0].base === 'none');
  const rh = await lines([{ type: 'HPB体験', freq: '', price: '' }]);
  ok('R1 HPB は none（頻度・単価が空でも amount_unreadable にならない）', rh.lines[0].base === 'none' && !rh.lines[0].reasons.length, JSON.stringify(rh.lines));
  const rr = await lines([{ type: 'レンタル', freq: 4, price: 0 }]);
  ok('R2 レンタルは check（kind_unknown）', rr.lines[0].base === 'check' && rr.lines[0].reasons.includes('kind_unknown'));
  const rp = await lines([{ course: 'ペア', freq: 4, price: 9000 }]);
  ok('R3 ペアは check（pair_unknown）', rp.lines[0].base === 'check' && rp.lines[0].reasons.includes('pair_unknown'));
  const rd = await lines([{ freq: 4, price: '2026-11-01T00:00:00.000Z' }]);
  ok('単価が日付の文字列は check（amount_unreadable）', rd.lines[0].base === 'check' && rd.lines[0].reasons.includes('amount_unreadable'));
  const rov = await lines([{ freq: 4, price: 16500 }, { freq: 6, price: 22000 }]);
  ok('同じ月に月額が2つ → 両方 check（overlap）', rov.lines.length === 2 && rov.lines.every((l) => l.base === 'check' && l.reasons.includes('overlap')));
  const rdu = await lines([{ method: 'チケット', ticket: 2, price: 5500, start: day(MK, 3) }, { method: 'チケット', ticket: 2, price: 5500, start: day(MK, 3) }]);
  ok('同じ指紋の行が2つ → 両方 check（duplicate_row）', rdu.lines.length === 2 && rdu.lines.every((l) => l.reasons.includes('duplicate_row')));
  const rj = await lines([{ method: 'チケット', ticket: 1, price: 5500, join: 11000, start: day(MK, 3) }]);
  ok('入会金は開始日の月に1行', rj.lines.some((l) => l.kind === 'join' && l.amount === 11000 && l.base === 'due'));
  const rj2 = await lines([{ freq: 4, price: 16500, join: 'あり' }]);
  ok('入会金が読めなければ check', rj2.lines.some((l) => l.kind === 'join' && l.base === 'check'));
  const meta2 = { cols: COLS, headers: HEADERS.map((h, i) => (i === 14 ? '入会金（旧）' : h)) };
  const rs = await lines([{ freq: 4, price: 16500 }], MK, ALLOW, meta2);
  ok('入会金の列が2つ → 月全体に schema', rs.monthReasons.includes('schema'));
  const rnp = await payLinesFor([{ row_key: 'C1#0', row: row({ freq: 4, price: 16500 }), start_ms: null, end_ms: null }], META, MK, ALLOW);
  ok('期間が無い行は check（no_period）', rnp.lines[0].base === 'check' && rnp.lines[0].reasons.includes('no_period'));
  // ---- 終わりの無い行（終了日が空＝続いている契約・改訂19・2026-12-01 本番で「期間が無い」が大半だった不具合） ----
  const R = (o, s, e, k = 'C1#0') => ({ row_key: k, row: row(o), start_ms: s, end_ms: e });
  const pl = (rs, mk = MK) => payLinesFor(rs, META, mk, ALLOW);
  //   状態まで通す（締めをとうに過ぎた時刻＝何も付いていなければ unpaid になるはずの時刻）
  const stAll = (res, mk, marks = []) => decideStates({ mk, nowMs: monthStartMs(addMonths(mk, 2)), perCustomer: { C1: { lines: res.lines } }, monthReasons: [], marks, holds: [], merged: new Set() }).rows.C1;
  const oe = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null)]);
  ok('終了日が空の月額は月額・due（no_period にならない）', oe.lines.length === 1 && oe.lines[0].kind === 'monthly' && oe.lines[0].amount === 16500 && oe.lines[0].base === 'due' && oe.lines[0].anchor === '2026-10', JSON.stringify(oe.lines));
  const oeSt = decideStates({ mk: MK, nowMs: day('2026-10', 10), perCustomer: { C1: { lines: oe.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).rows.C1[0].state;
  ok('終了日が空の月額は状態まで通る（締めの前は open）', oeSt === 'open', oeSt);
  ok('開始日が空・終了日ありは no_period', (await pl([R({ freq: 4, price: 16500 }, null, day('2027-04', 30))])).lines[0].reasons.includes('no_period'));
  ok('終了日が読めない値は no_period', (await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), 'abc')])).lines[0].reasons.includes('no_period'));
  ok('境目：開始が翌月1日 0:00 → この月に行が無い', (await pl([R({ freq: 4, price: 16500 }, monthStartMs('2026-12'), null)])).lines.length === 0);
  const edge = await pl([R({ freq: 4, price: 16500 }, monthStartMs('2026-12') - 1, null)]);
  ok('境目：開始が月末 23:59 → この月にかかる（月途中＝check）', edge.lines.length === 1 && edge.lines[0].reasons.includes('monthly_mid_start'), JSON.stringify(edge.lines));
  //   更新前の行の終了日が空のまま残り、翌月1日から新しい行（同じ会員に2行）
  const upd = [R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-11', 1), null, 'C1#1')];
  const u11 = await pl(upd, '2026-11'), u10 = await pl(upd, '2026-10');
  ok('更新：新しい月は新しい行だけ（重なりにしない＝残数の計算と同じ）', u11.lines.length === 1 && u11.lines[0].amount === 22000 && u11.lines[0].base === 'due', JSON.stringify(u11.lines));
  ok('更新：前の月は古い行だけ', u10.lines.length === 1 && u10.lines[0].amount === 16500 && u10.lines[0].base === 'due', JSON.stringify(u10.lines));
  const updE = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-11', 1), day('2027-04', 30), 'C1#1')], '2026-11');
  ok('更新（新しい行に終了日あり）も新しい行だけ', updE.lines.length === 1 && updE.lines[0].amount === 22000, JSON.stringify(updE.lines));
  const updRows = [R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-11', 1), day('2026-12', 31), 'C1#1')];
  const back = await pl(updRows, '2027-01');
  ok('★新しい行が終わって古い行（終了日が空）へ戻る月は「確認が要る」（reverted・未払いと言わない）', back.lines.length === 1 && back.lines[0].amount === 16500 && stAll(back, '2027-01')[0].state === 'check' && stAll(back, '2027-01')[0].reasons.includes('reverted'), JSON.stringify(back.lines));
  ok('新しい行が覆っている月は reverted を付けない', (await pl(updRows, '2026-12')).lines.every((l) => l.amount === 22000 && !l.reasons.includes('reverted')));
  ok('新しい行が始まる前の月は reverted を付けない', (await pl(updRows, '2026-10')).lines.every((l) => l.amount === 16500 && l.base === 'due'));
  const rent = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ type: 'レンタル', freq: 4, price: 0 }, day('2026-10', 1), day('2026-10', 31), 'C1#1')], MK);
  ok('期間限定のレンタルが終わった月は月額が出る（戻った月＝reverted で check）', rent.lines.length === 1 && rent.lines[0].kind === 'monthly' && rent.lines[0].amount === 16500 && stAll(rent, MK)[0].state === 'check' && stAll(rent, MK)[0].reasons.includes('reverted'), JSON.stringify(rent.lines));
  const inv = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-11', 1), day('2026-10', 31), 'C1#1')], MK);
  ok('★終了日が開始日より前の行がある会員は月額を check（古い行を due にしない・関門② 2周目）', inv.lines.length === 2 && inv.lines.every((l) => l.base === 'check' && l.reasons.includes('no_period')), JSON.stringify(inv.lines));
  const nos = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, null, null, 'C1#1')], MK);
  ok('開始日が無い行がある会員も月額を check', nos.lines.length === 2 && nos.lines.every((l) => l.base === 'check'), JSON.stringify(nos.lines));
  const tkBad = await pl([R({ method: 'チケット', ticket: 2, price: 5500 }, day(MK, 3), day(MK, 30), 'C1#0'), R({ method: 'チケット', ticket: 2, price: 5500, join: 11000 }, null, null, 'C1#1'), R({ freq: 4, price: 16500, join: 11000 }, day(MK, 1), null, 'C1#2')], MK);
  ok('★期間が読めない行（チケットでも）がある会員は払う行が全部 check（チケット・入会金も・関門② 3周目）', tkBad.lines.length >= 3 && tkBad.lines.every((l) => l.base === 'check'), JSON.stringify(tkBad.lines));
  const hpbL = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ type: 'HPB体験', freq: '', price: '' }, day('2026-10', 1), null, 'C1#1')], MK);
  ok('★後の行が HPB なら古い月額を隠さず check（関門② 3周目）', hpbL.lines.some((l) => l.kind === 'monthly' && l.amount === 16500 && l.base === 'check' && l.reasons.includes('overlap') && !l.soft.includes('reverted')), JSON.stringify(hpbL.lines));
  const sameH = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ type: 'HPB体験', freq: '', price: '' }, day('2026-05', 1), null, 'C1#1')], MK);
  ok('★開始が同じ HPB 行があれば古い月額は check（関門② 4周目）', sameH.lines.some((l) => l.amount === 16500 && l.base === 'check' && l.reasons.includes('overlap')), JSON.stringify(sameH.lines));
  const sameZ = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 4, price: 0 }, day('2026-05', 1), null, 'C1#1')], MK);
  ok('開始が同じ0円の月額があれば有料の月額は check', sameZ.lines.some((l) => l.amount === 16500 && l.base === 'check'), JSON.stringify(sameZ.lines));
  const zero = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 4, price: 0 }, day('2026-10', 1), null, 'C1#1')], MK);
  ok('後の行が0円の月額なら古い月額を隠さず check', zero.lines.some((l) => l.amount === 16500 && l.base === 'check'), JSON.stringify(zero.lines));
  const three = [R({ freq: 4, price: 16500 }, day('2026-03', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-06', 1), null, 'C1#1'), R({ freq: 8, price: 30000 }, day('2026-09', 1), null, 'C1#2')];
  ok('終わりの無い行が3つ：それぞれの月で最も新しい行だけ', (await pl(three, '2026-04')).lines.map((l) => l.amount).join() === '16500' && (await pl(three, '2026-07')).lines.map((l) => l.amount).join() === '22000' && (await pl(three, MK)).lines.map((l) => l.amount).join() === '30000');
  const same = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-05', 1), null, 'C1#1')]);
  ok('開始が同じ終わりの無い行2つ → 両方 check（overlap）', same.lines.length === 2 && same.lines.every((l) => l.base === 'check' && l.reasons.includes('overlap')), JSON.stringify(same.lines));
  const mid = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ freq: 6, price: 22000 }, day(MK, 10), null, 'C1#1')]);
  ok('新しい行が月途中から → その月は両方 check（推測しない）', mid.lines.length === 2 && mid.lines.every((l) => l.base === 'check'), JSON.stringify(mid.lines));
  const exp = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), day('2027-04', 30), 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-05', 1), null, 'C1#1')]);
  ok('終了日ありの行と終わりの無い行が重なる → 両方 overlap', exp.lines.length === 2 && exp.lines.every((l) => l.reasons.includes('overlap')));
  const tk = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ method: 'チケット', ticket: 2, price: 5500 }, day('2026-10', 3), day(MK, 30), 'C1#1')]);
  ok('前の月に始まったチケット行では月額を打ち切らない', tk.lines.length === 1 && tk.lines[0].kind === 'monthly' && tk.lines[0].amount === 16500, JSON.stringify(tk.lines));
  const tkn = await pl([R({ method: 'チケット', ticket: 2, price: 5500 }, day(MK, 3), null)]);
  ok('★終了日が空のチケットは開始日の月に「確認が要る」（残数の計算は TICKET_NO_EXPIRY で載せない）', tkn.lines.length === 1 && tkn.lines[0].kind === 'ticket' && tkn.lines[0].base === 'check' && tkn.lines[0].reasons.includes('no_period'), JSON.stringify(tkn.lines));
  ok('終了日が空のチケットは開始日の月の外では出ない', (await pl([R({ method: 'チケット', ticket: 2, price: 5500 }, day(MK, 3), null)], '2026-12')).lines.length === 0);
  const wd = await payLinesFor([R({ freq: 4, price: 16500 }, day('2026-05', 1), null, 'C1#0'), R({ method: 'チケット', ticket: 2, price: 5500 }, day(MK, 3), day(MK, 30), 'C1#1')], META, MK, ALLOW, { withdrawn: true });
  const wdS = stAll(wd, MK);
  ok('★退会の会員：終了日が空の行は withdrawn で check・終了日のある行は付けない', wdS.find((l) => l.kind === 'monthly').state === 'check' && wdS.find((l) => l.kind === 'monthly').reasons.includes('withdrawn') && wdS.find((l) => l.kind === 'ticket').state === 'unpaid' && !wdS.find((l) => l.kind === 'ticket').reasons.includes('withdrawn'), JSON.stringify(wdS));
  ok('退会でない会員には withdrawn を付けない（unpaid のまま＝ふつうの判定）', stAll(await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), null)]), MK)[0].state === 'unpaid');
  //   戻った月・退会は「付けた記録があれば済」が勝つ（オーナーが確かめて済にできる・順4）
  const wl = wdS.find((l) => l.kind === 'monthly');
  const paidMark = { id: 'm1', customer_id: 'C1', month_key: MK, line_key: wl.lineKey, action: 'paid', method: 'card', amount: 16500, at: 1, by_role: 'owner' };
  ok('退会の行も済を付ければ paid', stAll(wd, MK, [paidMark]).find((l) => l.kind === 'monthly').state === 'paid');
  const bl = stAll(back, '2027-01')[0];
  ok('戻った月も済を付ければ paid', stAll(back, '2027-01', [{ ...paidMark, month_key: '2027-01', line_key: bl.lineKey }])[0].state === 'paid');
  const old = await pl([R({ freq: 4, price: 16500 }, day('2026-05', 1), day('2026-08', 31), 'C1#0'), R({ freq: 6, price: 22000 }, day('2026-09', 1), null, 'C1#1')]);
  ok('終わった行は出ず、続いている行だけ1行', old.lines.length === 1 && old.lines[0].amount === 22000);
  //   指紋（記録の鍵）は終了日が空のまま＝今までの鍵と同じ材料（終了日を補って変えない）
  ok('指紋は打ち切りで変わらない（同じ行・単独と更新ありで同じ鍵）', u10.lines[0].fp === (await pl([upd[0]], '2026-10')).lines[0].fp);
  const a = await lines([{ freq: 4, price: 16500 }]);
  const b = await payLinesFor([{ row_key: 'C1#99', row: row({ freq: 4, price: 16500 }), start_ms: day(MK, 1), end_ms: day('2027-04', 30) }], META, MK, ALLOW);
  ok('指紋は行の位置（row_key）で変わらない', a.lines[0].lineKey === b.lines[0].lineKey);
  const c = await payLinesFor([{ row_key: 'C1#0', row: Object.assign(row({ freq: 4, price: 16500 }), { 3: '別の担当' }), start_ms: day(MK, 1), end_ms: day('2027-04', 30) }], META, MK, ALLOW);
  ok('指紋は担当で変わらない', a.lines[0].lineKey === c.lines[0].lineKey);
}

{
  const r = await payLinesFor(rowsOf([{ freq: 4, price: 16500 }]), null, MK, ALLOW);
  ok('列の地図が無ければ月全体に no_meta', r.monthReasons.includes('no_meta') && r.lines.length === 0);
}
// ---------------- 締めの日の境目（JST） ----------------
ok('自動は18日 0:00 から', overdueFromMs(MK, 17) === day(MK, 18));
ok('振込は26日 0:00 から', overdueFromMs(MK, 25) === day(MK, 26));
{
  const base = await lines([{ freq: 4, price: 16500 }]);              // auto
  const man = await lines([{ freq: 4, price: 16500, pay: '振込' }]);   // manual
  const st = (ls, now) => decideStates({ mk: MK, nowMs: now, perCustomer: { C1: { lines: ls.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).rows.C1[0].state;
  //   ★先払い（決定0226）：M月分の月額の締めは前の月（M-1）。自動＝(M-1)/17 引き落とし・18〜27日は再引き落とし待ち・28日 0:00 から未払い／その他＝(M-1)/26 0:00 から未払い
  const PM = '2026-10';
  ok('月額の締めの月は前の月', base.lines[0].anchor === PM && man.lines[0].anchor === PM, JSON.stringify(base.lines[0]));
  ok('自動：前の月の17日 23:59 は open', st(base, day(PM, 18) - 1) === 'open');
  ok('自動：前の月の18日 0:00 は再引き落とし待ち', st(base, day(PM, 18)) === 'retry_wait');
  ok('自動：前の月の27日 23:59 は再引き落とし待ち', st(base, day(PM, 28) - 1) === 'retry_wait');
  ok('自動：前の月の28日 0:00 は unpaid', st(base, day(PM, 28)) === 'unpaid');
  ok('自動：その月の中も unpaid のまま', st(base, day(MK, 20)) === 'unpaid');
  ok('振込：前の月の25日 23:59 は open', st(man, day(PM, 26) - 1) === 'open');
  //   ★都度（決定0228）：前の月の26日 0:00〜末日 23:59 は確認待ち（owner_check・オーナーだけ）・その月の1日 0:00 から unpaid
  ok('振込：前の月の26日 0:00 は確認待ち', st(man, day(PM, 26)) === 'owner_check');
  ok('振込：前の月の末日 23:59 は確認待ち', st(man, monthStartMs(MK) - 1) === 'owner_check');
  ok('振込：その月の1日 0:00 は unpaid', st(man, monthStartMs(MK)) === 'unpaid');
  ok('振込は再引き落とし待ちにならない', st(man, day(PM, 27)) === 'owner_check');
  ok('自動は確認待ちにならない（28日〜末日は unpaid）', st(base, monthStartMs(MK) - 1) === 'unpaid');
  ok('UTC の日付で作らない（26日 0:00 JST の1分前＝UTC では25日 15:59）', st(man, Date.UTC(2026, 9, 25, 14, 59)) === 'open' && st(man, Date.UTC(2026, 9, 25, 15, 0)) === 'owner_check');
  ok('UTC の日付で作らない（1日 0:00 JST＝UTC では前の日 15:00）', st(man, Date.UTC(2026, 9, 31, 14, 59)) === 'owner_check' && st(man, Date.UTC(2026, 9, 31, 15, 0)) === 'unpaid');
  //   2月の末日：3月分の都度は2月26日〜28日が確認待ち・3月1日から unpaid（2027年は平年・2028年はうるう年）
  for (const [y, last] of [['2027', 28], ['2028', 29]]) {
    const mm = await lines([{ freq: 4, price: 16500, pay: '振込', end: day('2028-12', 31) }], y + '-03');
    const sm = (now) => decideStates({ mk: y + '-03', nowMs: now, perCustomer: { C1: { lines: mm.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).rows.C1[0].state;
    ok(y + ' 2月：25日 open・26日 確認待ち・' + last + '日 23:59 確認待ち・3/1 unpaid',
      sm(day(y + '-02', 26) - 1) === 'open' && sm(day(y + '-02', 26)) === 'owner_check' && sm(day(y + '-02', last + 1) - 1) === 'owner_check' && sm(monthStartMs(y + '-03')) === 'unpaid');
  }
  //   年またぎ：2027年1月分の締めは2026年12月
  {
    const JM = '2027-01';
    const ja = await lines([{ freq: 4, price: 16500 }], JM), jm = await lines([{ freq: 4, price: 16500, pay: '振込' }], JM);
    const sj = (ls, now) => decideStates({ mk: JM, nowMs: now, perCustomer: { C1: { lines: ls.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).rows.C1[0].state;
    ok('年またぎ：1月分の締めの月は前の年の12月', ja.lines[0].anchor === '2026-12' && jm.lines[0].anchor === '2026-12');
    ok('年またぎ 自動 12/17 23:59 open・12/18 待ち・12/27 23:59 待ち・12/28 unpaid',
      sj(ja, day('2026-12', 18) - 1) === 'open' && sj(ja, day('2026-12', 18)) === 'retry_wait' && sj(ja, day('2026-12', 28) - 1) === 'retry_wait' && sj(ja, day('2026-12', 28)) === 'unpaid');
    ok('年またぎ 振込 12/25 23:59 open・12/26 確認待ち・12/31 23:59 確認待ち・1/1 unpaid', sj(jm, day('2026-12', 26) - 1) === 'open' && sj(jm, day('2026-12', 26)) === 'owner_check' && sj(jm, monthStartMs(JM) - 1) === 'owner_check' && sj(jm, monthStartMs(JM)) === 'unpaid');
  }
  {
    const c = decideStates({ mk: MK, nowMs: day(PM, 20), perCustomer: { C1: { lines: base.lines }, C2: { lines: man.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).counts;
    ok('数：再引き落とし待ちを別に数える', c.retry_wait === 1 && c.open === 1 && c.unpaid === 0, JSON.stringify(c));
    const c2 = decideStates({ mk: MK, nowMs: day(PM, 29), perCustomer: { C1: { lines: base.lines }, C2: { lines: man.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).counts;
    ok('数：確認待ちを別に数える', c2.owner_check === 1 && c2.unpaid === 1 && c2.retry_wait === 0, JSON.stringify(c2));
    const paid = { id: 'r1', customer_id: 'C1', month_key: MK, line_key: base.lines[0].lineKey, action: 'paid', method: 'card', amount: 16500, by_role: 'owner', by_id: 'OWN', at: 1 };
    ok('再引き落とし待ちの間に済を付ければ済', decideStates({ mk: MK, nowMs: day(PM, 20), perCustomer: { C1: { lines: base.lines } }, monthReasons: [], marks: [paid], holds: [], merged: new Set() }).rows.C1[0].state === 'paid');
  }
  for (const d0 of [17, 18, 25, 26]) {
    const t = await lines([{ method: 'チケット', ticket: 1, price: 5500, pay: '振込', start: day(MK, d0), end: day('2026-12', 31) }]);
    const exp = d0 > 25 ? '2026-12' : MK;
    ok(`チケットの開始日 ${d0}日（振込）の締めの月は ${exp}`, t.lines[0].anchor === exp);
    const ta = await lines([{ method: 'チケット', ticket: 1, price: 5500, start: day(MK, d0), end: day('2026-12', 31) }]);
    ok(`チケットの開始日 ${d0}日（自動）の締めの月は ${d0 > 17 ? '2026-12' : MK}`, ta.lines[0].anchor === (d0 > 17 ? '2026-12' : MK));
  }
  {
    const ta5 = await lines([{ method: 'チケット', ticket: 1, price: 5500, start: day(MK, 5), end: day('2026-12', 31) }]);   // 自動のチケット
    const s5 = (now) => decideStates({ mk: MK, nowMs: now, perCustomer: { C1: { lines: ta5.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).rows.C1[0].state;
    ok('チケットは開始日の月の締めのまま（自動：17日 open・18〜27日 待ち・28日 unpaid）',
      ta5.lines[0].anchor === MK && s5(day(MK, 18) - 1) === 'open' && s5(day(MK, 18)) === 'retry_wait' && s5(day(MK, 28) - 1) === 'retry_wait' && s5(day(MK, 28)) === 'unpaid');
  }
  const t26 = await lines([{ method: 'チケット', ticket: 1, price: 5500, pay: '振込', start: day(MK, 26), end: day('2026-12', 31) }]);
  const stt = (now) => decideStates({ mk: MK, nowMs: now, perCustomer: { C1: { lines: t26.lines } }, monthReasons: [], marks: [], holds: [], merged: new Set() }).rows.C1[0].state;
  ok('26日に始まるチケット（振込）は翌月25日まで open・26日から確認待ち・翌々月1日から unpaid', stt(day('2026-12', 26) - 1) === 'open' && stt(day('2026-12', 26)) === 'owner_check' && stt(monthStartMs('2027-01') - 1) === 'owner_check' && stt(monthStartMs('2027-01')) === 'unpaid');
}

// ---------------- T2 決め方の表（unpaid は順7だけ） ----------------
{
  const L = (await lines([{ freq: 4, price: 16500 }])).lines;
  const late = day(MK, 28);
  const paid = { id: 'm1', customer_id: 'C1', month_key: MK, line_key: L[0].lineKey, action: 'paid', method: 'cash', amount: 16500, by_role: 'owner', by_id: 'OWN', at: 1 };
  const run = (o) => decideStates({ mk: MK, nowMs: late, perCustomer: { C1: { lines: L, rowReasons: o.rowReasons || [] } }, monthReasons: o.monthReasons || [],
    marks: o.marks || [], holds: o.holds || [], merged: o.merged || new Set() }).rows.C1[0];
  for (const r of ['stale', 'split', 'no_meta', 'coverage_unknown', 'schema']) {
    ok('順1 ' + r + '：済の記録があっても check', run({ monthReasons: [r], marks: [paid] }).state === 'check');
    ok('順1 ' + r + '：記録なしでも unpaid にならない', run({ monthReasons: [r] }).state === 'check');
  }
  ok('順2 snapshot_mismatch：済の記録があっても check', run({ rowReasons: ['snapshot_mismatch'], marks: [paid] }).state === 'check');
  ok('順3 効いている済', run({ marks: [paid] }).state === 'paid');
  ok('順3 免除', run({ marks: [{ ...paid, action: 'waive', method: null }] }).state === 'waived');
  ok('順3 額が違う記録は効かない（→ changed_after_mark）', (() => { const x = run({ marks: [{ ...paid, amount: 1 }] }); return x.state === 'check' && x.reasons.includes('changed_after_mark'); })());
  ok('順4 merge_pending 単独で unpaid にならない', run({ holds: [{ from_id: 'C1', to_id: 'C9', state: 'pending' }] }).state === 'check');
  ok('順4 merge_pending でも済の行は済', run({ holds: [{ from_id: 'C1', to_id: 'C9', state: 'pending' }], marks: [paid] }).state === 'paid');
  ok('順4 done の保留は効かない', run({ holds: [{ from_id: 'C1', to_id: 'C9', state: 'done' }] }).state === 'unpaid');
  // merged_unknown：統合済みの会員 C8 の解けていない記録と同じ鍵
  const m8 = { ...paid, id: 'm8', customer_id: 'C8' };
  ok('順4 merged_unknown 単独で unpaid にならない', (() => { const x = run({ marks: [m8], merged: new Set(['C8']) }); return x.state === 'check' && x.reasons.includes('merged_unknown'); })());
  ok('順4 C8 が統合済みでなければ安全網は効かない', run({ marks: [m8] }).state === 'unpaid');
  ok('順4 安全網は dismiss で外れる', run({ marks: [m8, { id: 'd1', customer_id: 'C8', month_key: MK, action: 'dismiss', target_mark_id: 'm8', at: 2 }], merged: new Set(['C8']) }).state === 'unpaid');
  ok('順7 何も無ければ unpaid', run({}).state === 'unpaid');
}

// ---------------- T4 還元の規則 ----------------
{
  const L = (await lines([{ freq: 4, price: 16500 }])).lines;
  const L2 = (await lines([{ freq: 6, price: 16500 }])).lines;   // 契約を直した後（同じ額・別の指紋）
  const late = day(MK, 28);
  const P = { id: 'p1', customer_id: 'C1', month_key: MK, line_key: L[0].lineKey, action: 'paid', method: 'cash', amount: 16500, by_role: 'owner', by_id: 'OWN', at: 1 };
  const st = (lines0, marks, cid = 'C1', extra = {}) => decideStates({ mk: MK, nowMs: late, perCustomer: { [cid]: { lines: lines0 }, ...(extra.more || {}) }, monthReasons: [], marks, holds: [], merged: extra.merged || new Set() });
  const s1 = st(L2, [P]);
  ok('指紋が変わったら孤児が出て、新しい行は check', s1.orphans.length === 1 && s1.rows.C1[0].state === 'check');
  const RES = { id: 'r1', customer_id: 'C1', month_key: MK, line_key: L2[0].lineKey, action: 'resolve', amount: 16500, target_mark_id: 'p1', target_line_key: L2[0].lineKey, at: 2 };
  const s2 = st(L2, [P, RES]);
  ok('resolve で新しい行は済・孤児は消える', s2.rows.C1[0].state === 'paid' && s2.orphans.length === 0);
  const U = (id, t, at) => ({ id, customer_id: 'C1', month_key: MK, action: 'undo', target_mark_id: t, at });
  const s3 = st(L2, [P, RES, U('u1', 'p1', 3)]);
  ok('★元（paid）を取り消すと resolve も効かない（unpaid・孤児にもならない）', s3.rows.C1[0].state === 'unpaid' && s3.orphans.length === 0, JSON.stringify(s3.rows.C1[0]));
  const s4 = st(L2, [P, RES, U('u2', 'r1', 3)]);
  ok('resolve を取り消すと孤児が戻る', s4.orphans.length === 1 && s4.rows.C1[0].state === 'check');
  const R = reduceMarks([P, U('u1', 'p1', 2), U('u3', 'u1', 3)]);
  ok('undo の undo は数えない（p1 は有効でない）', !R.valid(P));
  // carry：C1 → C4
  const L4 = L.map((l) => ({ ...l }));
  const CAR = { id: 'c1', customer_id: 'C1', month_key: MK, line_key: L[0].lineKey, action: 'carry', amount: 16500, target_mark_id: 'p1', target_customer_id: 'C4', at: 2 };
  const s5 = st(L4, [P, CAR], 'C4');
  ok('carry で統合先が済', s5.rows.C4[0].state === 'paid' && s5.orphans.length === 0);
  const s6 = st(L2, [P, CAR], 'C4');
  ok('効かない carry（統合先に同じ鍵が無い）→ 統合先の側に孤児・unpaid にならない', s6.orphans.length === 1 && s6.orphans[0].cid === 'C4' && s6.rows.C4[0].state === 'check');
  // paid → resolve → carry → paid を undo
  const RES1 = { ...RES, line_key: L2[0].lineKey };
  const CAR2 = { id: 'c2', customer_id: 'C1', month_key: MK, line_key: L2[0].lineKey, action: 'carry', amount: 16500, target_mark_id: 'r1', target_customer_id: 'C4', at: 3 };
  const L4b = L2.map((l) => ({ ...l }));
  ok('paid→resolve→carry で統合先が済', st(L4b, [P, RES1, CAR2], 'C4').rows.C4[0].state === 'paid');
  ok('★paid→resolve→carry→paid を undo で統合先も済でなくなる', st(L4b, [P, RES1, CAR2, U('u4', 'p1', 4)], 'C4').rows.C4[0].state === 'unpaid');
  // 循環
  const X1 = { id: 'x1', customer_id: 'C1', month_key: MK, action: 'resolve', amount: 16500, target_mark_id: 'x2', target_line_key: L[0].lineKey, at: 5 };
  const X2 = { id: 'x2', customer_id: 'C1', month_key: MK, action: 'resolve', amount: 16500, target_mark_id: 'x1', target_line_key: L[0].lineKey, at: 5 };
  ok('循環する resolve は有効でない', st(L, [X1, X2]).rows.C1[0].state === 'unpaid');
  const FUT = { id: 'f1', customer_id: 'C1', month_key: MK, action: 'resolve', amount: 16500, target_mark_id: 'p9', target_line_key: L[0].lineKey, at: 1 };
  ok('未来の記録を指す resolve は有効でない', st(L, [{ ...P, id: 'p9', at: 9, line_key: MK + '|monthly|zz' }, FUT]).orphans.length === 1);
  const W0 = { ...P, id: 'w0', action: 'waive', method: null, at: 0 };
  const s8 = st(L, [W0, P]);
  ok('同じ今の行で負けた古い記録は孤児にしない', s8.orphans.length === 0 && s8.rows.C1[0].state === 'paid' && s8.effective.length === 1);
  const s9 = st(L2, [W0, P]);
  ok('行が消えても同じ鍵の孤児は最新の1つ', s9.orphans.length === 1 && s9.orphans[0].mark.id === 'p1');
  // dismiss は指した記録だけ
  const P2 = { ...P, id: 'p2', line_key: 'other|monthly|x', at: 1 };
  const s7 = st(L2, [P, P2, { id: 'd1', customer_id: 'C1', month_key: MK, action: 'dismiss', target_mark_id: 'p1', at: 3 }]);
  ok('dismiss は指した記録だけを解く（もう1つの孤児は残る）', s7.orphans.length === 1 && s7.orphans[0].mark.id === 'p2');
}

// ---------------- 門 ----------------
{
  const now = 1_800_000_000_000;
  ok('門：3つが同じ回で新しい', payGate({ calcContracts: now - 1000, calcMeta: now - 1000, paySnapshot: now - 1000 }, now).ok);
  ok('門：回が違えば split', payGate({ calcContracts: now - 1000, calcMeta: now - 1000, paySnapshot: now - 2000 }, now).reason === 'split');
  ok('門：45分以上古い', payGate({ calcContracts: now - 45 * 60000, calcMeta: now - 45 * 60000, paySnapshot: now - 45 * 60000 }, now).reason === 'stale');
  ok('門：未来', payGate({ calcContracts: now + 6 * 60000, calcMeta: now + 6 * 60000, paySnapshot: now + 6 * 60000 }, now).reason === 'stale');
  ok('門：無い', payGate({ calcContracts: now, calcMeta: now }, now).reason === 'stale');
}
ok('addMonths', addMonths('2026-12', 1) === '2027-01' && addMonths('2027-01', -1) === '2026-12');
_setPayAllowForTest(null);

console.log(`${fail ? '❌' : '✅'} 支払いの行と状態（設計75） 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
