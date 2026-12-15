// 設計69 S2 T6・T7・T8・T12：取り込み（GAS の lbResvExport を vm で動かし、架空の台帳 → Worker の /resv/import の入口へ実際に通す）と照合
//   ★D1 は本物の SQLite（schema.sql＋全 migration）を別スレッドに持つ（_resv-bridge.mjs）。GAS の UrlFetchApp は同期で入口を呼ぶ
//   ★会員・トレーナーの名前・ID は架空の値だけ
import { startD1 } from './_resv-bridge.mjs';
import { makeGas, ev, B1 } from './_resv-gas.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
function ok(name, cond, extra) { cond ? pass++ : (fail++, console.log(`❌ ${name}${extra ? '\n   ' + extra : ''}`)); }

const jst = (y, m, d, h, mi = 0) => new Date(Date.UTC(y, m - 1, d, h - 9, mi));
const NAME = 'テスト 太郎', LUID = 'U' + '0'.repeat(32), TNAME = 'テスト 二郎', GUEST = 'テスト 花子';
// 15列：0 日時／1 顧客名／2 cid／3 LINE ID／4 trainer／5 トレーナー名／6 status／7 payment_flag／8 備考／9 channel／10 記録日時／11 session_id／12 B1の予定ID／13 種別／14 人数
function L(o) {
  return [o.at, o.name == null ? NAME : o.name, o.cid == null ? 'C0001' : o.cid, LUID, o.tid == null ? 'B' : o.tid, TNAME,
          o.st || 'confirmed', o.pf || '', o.note == null ? '' : o.note, o.ch || 'line', o.rec == null ? jst(2026, 11, 1, 9) : o.rec,
          o.sid == null ? '' : o.sid, o.b1 || '', o.bt || '通常', o.att == null ? '' : o.att];
}
// ★未来の行は「明日（JST）の10時」からの相対で置く（決め打ちの日付は日が経つと過去になり落ちる・2026-12-11）
//   取り込みがカレンダーを読むのは今日〜予約の受付の末日（_lbBookingHorizonEnd＝今月末・25日以降は翌月末）まで。
//   2月24日でも収まるよう、未来の行は明日から3日の中に時刻をずらして置く（同じトレーナーの枠は重ねない）
const DAY = 86400000;
const T0 = (() => { const j = new Date(Date.now() + 9 * 3600000); return Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() + 1, 10 - 9); })();
const fut = (d, h, mi = 0) => new Date(T0 + d * DAY + (h - 10) * 3600000 + mi * 60000);
const D10 = fut(0, 10), D11 = fut(1, 10), D12 = fut(2, 10);
const ledger = [
  L({ at: D10, note: 'LFUT1_B_aaaa0001', sid: 'SFUT1', b1: 'evb1fut1@google.com' }),                 // 2 未来の通常（B1・トレーナーの予定あり）
  L({ at: jst(2026, 10, 1, 10), st: 'consumed', note: 'LPAST1_B_aaaa0002', sid: 'SPAST1' }),          // 3 過去の消化
  L({ at: jst(2026, 10, 2, 10), st: 'cancelled', note: 'LCAN1_B_aaaa0003|無料取消', sid: 'SCAN1' }),   // 4 取消
  L({ at: jst(2026, 10, 3, 10), st: 'changed', note: 'LCHG1_B_aaaa0004|→LNEW1_B_aaaa0005|無料変更', sid: 'SCHG1' }),   // 5 変更
  L({ at: jst(2026, 10, 4, 10), st: 'consumed', note: 'LMEMO_B_aaaa0006|手で書いたメモ', sid: 'SMEMO' }),   // 6 手書きの備考
  L({ at: D11, note: 'LTRI1_B_aaaa0007', sid: 'STRI1', bt: '体験' }),                                 // 7 未来の体験（90分）
  L({ at: jst(2026, 10, 5, 10), st: 'consumed', note: 'LTRF1_B_aaaa0008', sid: 'STRF1', ch: 'transfer' }),   // 8 振替
  L({ at: jst(2026, 10, 6, 10), st: 'consumed', note: '', sid: 'SONLYSID' }),                          // 9 col8 が空・col11 あり
  L({ at: jst(2026, 10, 7, 10), st: 'consumed', note: '', sid: '' }),                                  // 10 ID が無い（N…）
  L({ at: fut(0, 14), note: 'LNOTR_x_aaaa0011', sid: 'SNOTR', tid: '' }),                   // 11 未来で担当なし
  L({ at: fut(1, 14), note: 'LONL1_B_aaaa0012', sid: 'SONL1', bt: 'オンライン' }),            // 12 未来のオンライン
  L({ at: jst(2026, 10, 8, 10), st: 'consumed', note: 'LONL2_B_aaaa0013', sid: 'SONL2', bt: 'オンライン' }),   // 13 過去のオンライン
  L({ at: jst(2026, 10, 9, 10), st: 'weird', note: 'LBAD1_B_aaaa0014', sid: 'SBAD1' }),                 // 14 知らない状態
  L({ at: jst(2026, 10, 10, 10), st: 'consumed', note: 'LDUP1_B_aaaa0015', sid: 'SDUP1a' }),            // 15 同じ予約IDの2行
  L({ at: jst(2026, 10, 11, 10), st: 'consumed', note: 'LDUP1_B_aaaa0015', sid: 'SDUP1b' }),            // 16
  L({ at: D12, note: 'LOV1_B_aaaa0017', sid: 'SOV1' }),                                               // 17 未来の重なり（同じトレーナー）
  L({ at: fut(2, 10, 30), note: 'LOV2_B_aaaa0018', sid: 'SOV2', cid: 'C0002' }),            // 18
  L({ at: jst(2026, 10, 12, 10), st: 'consumed', note: 'LATT3_B_aaaa0019', sid: 'SATT3', att: 3 }),    // 19 人数3
  L({ at: jst(2026, 10, 13, 10), st: 'consumed', note: 'LGST1_B_aaaa0020', sid: 'SGST1', cid: '', name: GUEST }),   // 20 未登録客（表示名を残す）
];
const tc = [
  ['C0001', jst(2026, 10, 2, 12), jst(2026, 10, 8, 23), '', 'LCAN1_B_aaaa0003', ''],
  ['C0001', jst(2026, 10, 3, 12), jst(2026, 10, 9, 23), jst(2026, 10, 5, 9), '', 'テスト用の無効化メモ'],
];
const cn = [
  ['LCAN1_B_aaaa0003', jst(2026, 10, 1, 12), jst(2026, 10, 2, 10), 'B', 'C0001', 'customer', 'free', '', 'work', '', 'テストのひとこと', '', 'slot', ''],
  ['', jst(2024, 1, 1, 12), jst(2024, 1, 2, 10), '', '', 'customer', 'free', '', '', '', '', '2025-01-01', 'none', '2026-01-01'],
];
const cals = {
  [B1]: [ev({ id: 'evb1fut1@google.com', title: '[RESERVED] 通常_テスト_x', s: D10.getTime(), e: D10.getTime() + 3600000 }),
         ev({ id: 'evb1hold@google.com', title: '[RESERVED] 通常_テスト_仮', desc: '担当：テスト 二郎\nchannel：admin_hold\n…', s: fut(2, 15).getTime(), e: fut(2, 16).getTime() })],
  tcalA: [],
  tcalB: [ev({ id: 'evtrfut1@google.com', title: '✅ ' + NAME + '様｜セッション_line', s: D10.getTime(), e: D10.getTime() + 3600000 }),
          ev({ id: 'evtrhold@google.com', title: '✅ ' + GUEST + '様｜セッション_line', desc: '担当：テスト 二郎\nchannel：admin_hold\n…', s: fut(2, 15).getTime(), e: fut(2, 16).getTime() })],
};
const world = { ledger, tc, cn, cals, seq: 7 };

const d1 = await startD1();
try {
  const g = makeGas(world, d1);
  // ---------- T6 取り込み ----------
  const out1 = g.ctx.lbResvExport({});
  ok('T6-0 取り込みが final まで通る', /完了/.test(out1), out1);
  const B = (rid) => d1.q('SELECT * FROM bookings WHERE reservation_id = ?', rid)[0];
  const code = (rid) => (d1.q("SELECT code FROM booking_import_rows WHERE reservation_id = ? AND kind = 'ledger'", rid)[0] || {}).code;
  const f1 = B('LFUT1_B_aaaa0001');
  ok('T6-1 語彙：confirmed → booked', f1 && f1.status === 'booked');
  ok('T6-1b consumed／cancelled／changed', B('LPAST1_B_aaaa0002').status === 'consumed' && B('LCAN1_B_aaaa0003').status === 'cancelled' && B('LCHG1_B_aaaa0004').status === 'changed');
  ok('T6-2 通常の終わりは60分', f1.end_at - f1.start_at === 3600000);
  ok('T6-2b 体験の終わりは90分・kind=trial', B('LTRI1_B_aaaa0007').end_at - B('LTRI1_B_aaaa0007').start_at === 5400000 && B('LTRI1_B_aaaa0007').kind === 'trial');
  ok('T6-3 振替は consumes_quota=0・kind=transfer', B('LTRF1_B_aaaa0008').consumes_quota === 0 && B('LTRF1_B_aaaa0008').kind === 'transfer');
  ok('T6-3b 通常の消化は consumes_quota=1', B('LPAST1_B_aaaa0002').consumes_quota === 1);
  ok('T6-4 col8 が空なら col11 を予約IDに', !!B('SONLYSID'));
  const nRow = d1.q("SELECT * FROM bookings WHERE reservation_id LIKE 'N%' AND origin = 'ledger'");
  ok('T6-5 ID の無い行は移行用の ID（N+26字）', nRow.length === 1 && /^N[0-9A-V]{26}$/.test(nRow[0].reservation_id), JSON.stringify(nRow.map((x) => x.reservation_id)));
  ok('T6-6 同じ予約IDの2行は dup_id（どちらも書かない）', !B('LDUP1_B_aaaa0015') && code('LDUP1_B_aaaa0015') === 'dup_id');
  ok('T6-7 未来で担当なしは no_trainer_future', !B('LNOTR_x_aaaa0011') && code('LNOTR_x_aaaa0011') === 'no_trainer_future');
  ok('T6-8 未来のオンラインは unknown_occupancy', !B('LONL1_B_aaaa0012') && code('LONL1_B_aaaa0012') === 'unknown_occupancy');
  const on2 = B('LONL2_B_aaaa0013');
  ok('T6-8b 過去のオンラインは 施設0・トレーナー1', on2 && on2.occupies_facility === 0 && on2.occupies_trainer === 1);
  ok('T6-9 知らない状態は bad_status', !B('LBAD1_B_aaaa0014') && code('LBAD1_B_aaaa0014') === 'bad_status');
  ok('T6-10 未来の重なりは両方書かない（overlap_future）', !B('LOV1_B_aaaa0017') && !B('LOV2_B_aaaa0018') && code('LOV1_B_aaaa0017') === 'overlap_future' && code('LOV2_B_aaaa0018') === 'overlap_future');
  ok('T6-10b 重なりの形を数える', /trainer:partial:other/.test(out1), out1);
  ok('T6-11 人数3は bad_attendee', code('LATT3_B_aaaa0019') === 'bad_attendee');
  ok('T6-12 手書きの備考は ?other（写さない）', B('LMEMO_B_aaaa0006').note_suffix === '?other');
  ok('T6-12b 機械の文はそのまま・変更先を取り出す', B('LCHG1_B_aaaa0004').note_suffix === '|→LNEW1_B_aaaa0005|無料変更' && B('LCHG1_B_aaaa0004').changed_to === 'LNEW1_B_aaaa0005');
  ok('T6-13 未登録客の表示名だけ guest_name に', B('LGST1_B_aaaa0020').guest_name === GUEST && f1.guest_name === null);
  ok('T6-14 トレーナーの予定ID を拾う（今日以降の生きた行）', f1.trainer_event_id === 'evtrfut1@google.com' && f1.b1_event_id === 'evb1fut1@google.com');
  ok('T6-15 payment_status は unknown・legacy_derived=1', f1.payment_status === 'unknown' && f1.legacy_derived === 1);
  const hold = d1.q("SELECT * FROM bookings WHERE origin = 'calendar'");
  ok('T6-16 カレンダーにだけある仮押さえを1件（B1＋トレーナーをまとめる）', hold.length === 1 && hold[0].kind === 'admin_hold' && hold[0].trainer_id === 'B'
     && hold[0].b1_event_id === 'evb1hold@google.com' && hold[0].trainer_event_id === 'evtrhold@google.com' && hold[0].guest_name === null, JSON.stringify(hold));
  ok('T6-16b 台帳の行と同じ予定は取り込まない（二重にしない）', hold.every((h) => h.b1_event_id !== 'evb1fut1@google.com'));
  ok('T6-17 振替権（source あり→TC+source・無し→TC_ROW+行番号）', d1.q("SELECT credit_id FROM booking_transfer_credits ORDER BY credit_id").map((x) => x.credit_id).join(',') === 'TCLCAN1_B_aaaa0003,TC_ROW3');
  ok('T6-18 キャンセルの記録（識別子を消した行は書かない）', d1.q('SELECT COUNT(*) AS n FROM booking_cancel_notes')[0].n === 1);
  //   ★col1・col3・col5 を送らない（未登録客の行の col1 だけ）
  const bodies = d1.sent.filter((s) => s.path === '/resv/import').map((s) => s.body).join('\n');
  ok('T6-19 ★会員の氏名・LINE ID・トレーナー名を送らない', bodies.indexOf(NAME) < 0 && bodies.indexOf(LUID) < 0 && bodies.indexOf(TNAME) < 0);
  ok('T6-19b 未登録客の表示名だけ送る', bodies.indexOf(GUEST) >= 0);
  const dump = JSON.stringify(d1.q('SELECT * FROM bookings'));
  ok('T6-20 ★D1 に会員の氏名・LINE ID が入らない', dump.indexOf(NAME) < 0 && dump.indexOf(LUID) < 0 && dump.indexOf('手で書いたメモ') < 0);
  // ---------- T12-6 途中で止まった回を続きから流すための status（2026-12-15）----------
  {
    const stt = d1.post('/resv/status', {});
    const lt = stt.latest || {};
    ok('T12-6 status が最新の回の ID を返す', /^R\d{14}_[0-9a-f]{8}$/.test(String(lt.runId)), JSON.stringify(lt));
    ok('T12-6b status が種類ごとに受けた行の数を返す（台帳・振替権・キャンセルの記録）', lt.received && lt.received.ledger === ledger.length
       && lt.received.tcredit === tc.length && lt.received.cnote === cn.length, JSON.stringify(lt.received));
    ok('T12-6c 印が無ければ activeRun は null', stt.activeRun === null && stt.busy === false, JSON.stringify(stt));
    const odd = 'R20261215000000_--------';
    d1.post('/resv/import', { runId: odd, start: true });
    const st2 = d1.post('/resv/status', {});
    ok('T12-6e ★形の違う runId は中身を出さない（印の持ち主・最新の回）', st2.activeRun === '(form)' && st2.latest && st2.latest.runId === '(form)' && JSON.stringify(st2).indexOf(odd) < 0, JSON.stringify(st2));
    d1.post('/resv/import', { runId: odd, release: true });
    ok('T12-6d ★status に予約ID・顧客IDを出さない', !/LFUT1|C0001|SFUT1/.test(JSON.stringify(stt)));
  }
  // ---------- T12 応答・ログ ----------
  ok('T12-1 ★作業依頼の結果に予約ID・顧客ID・氏名が出ない', !/LFUT1|C0001|テスト 太郎|SFUT1/.test(out1), out1);
  ok('T12-2 ★/resv/* は CORS を返さない', d1.fetch('/resv/status', {}).hasCors === false);
  const bad = d1.post('/resv/import', { runId: 'abcdefgh', part: 0, kind: 'ledger', rows: [{ rowNo: 'x' }], ctx: { sessionMin: 60, trialMin: 90 } });
  ok('T12-3 400 は固定のコードだけ', bad._status === 400 && bad.code === 'BAD_ROWS' && Object.keys(bad).every((k) => ['success', 'code', '_status', '_cors'].includes(k)), JSON.stringify(bad));
  ok('T12-4 合言葉が違えば 403', d1.post('/resv/status', {}, { 'X-Ingest-Secret': 'nope' })._status === 403);
  ok('T12-5 ★ログに行の中身を出さない', d1.logs().every((l) => !/LFUT1|C0001|テスト/.test(l)));

  // ---------- T7 冪等・origin・truth ----------
  const core = () => JSON.stringify(d1.q(`SELECT reservation_id, session_id, alloc_key, customer_id, guest_name, trainer_id, start_at, end_at, kind, book_type, attendee_count,
    status, occupies_facility, occupies_trainer, consumes_quota, payment_status, channel, payment_flag, note_suffix, changed_to, recorded_at_raw, b1_event_id, trainer_event_id, origin
    FROM bookings ORDER BY reservation_id`));
  const before = core();
  const out2 = g.ctx.lbResvExport({});
  ok('T7-1 同じ取り込みを2回流しても行が変わらない', /完了/.test(out2) && core() === before, out2);
  ok('T7-1b 2回目は stale_d1_only 0', /stale_d1_only）: 0/.test(out2), out2);
  //   origin='worker' の行は上書きしない（同じ ID は part を丸ごと書かない）
  d1.run(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, origin, created_at, updated_at, write_token)
    VALUES ('LPAST1_B_aaaa0002', NULL, 'LPAST1_B_aaaa0002', 'C0001', 'B', 1, 2, 'normal', '', 1, 'booked', 1, 1, 0, 'paid', 0, 'line', '', '', '', 'worker', 1, 1, 'op1')
    ON CONFLICT(reservation_id) DO UPDATE SET origin = 'worker', session_id = NULL, alloc_key = 'LPAST1_B_aaaa0002', status = 'booked', payment_status = 'paid', legacy_derived = 0, write_token = 'op1'`);
  const out3 = g.ctx.lbResvExport({});
  const w = B('LPAST1_B_aaaa0002');
  ok('T7-2 ★origin=worker の行は上書きされない', w.origin === 'worker' && w.status === 'booked' && w.payment_status === 'paid');
  ok('T7-2b その part は ORIGIN_COLLISION で丸ごと書かない（行番号だけ出す）', /ORIGIN_COLLISION 行3/.test(out3), out3);
  ok('T7-2c ★丸ごと書かなかった part があればそこで止める（final にしない・続きはその part から・印を放す）',
     /途中（丸ごと書かなかった part/.test(out3) && /"fromPart":0/.test(out3) && !/完了/.test(out3) && d1.q('SELECT active_run FROM booking_meta')[0].active_run === null, out3);
  d1.run("DELETE FROM bookings WHERE origin = 'worker'");
  //   truth=d1 なら全部断る
  d1.run("UPDATE booking_meta SET truth = 'd1' WHERE id = 1");
  const out4 = g.ctx.lbResvExport({});
  ok('T7-3 ★truth=d1 なら取り込みは何も書かない（TRUTH_IS_D1）', /TRUTH_IS_D1/.test(out4), out4);
  const p = d1.post('/resv/import', { runId: 'abcdefgh1', part: 0, kind: 'ledger', rows: [], ctx: { sessionMin: 60, trialMin: 90 } });
  ok('T7-3b part も LEDGER の見張りで戻る', p.code === 'TRUTH_IS_D1', JSON.stringify(p));
  d1.run("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
  g.ctx.lbResvExport({});

  // ---------- T8 照合 ----------
  const r1 = g.ctx.lbResvReconcile({});
  ok('T8-1 逆変換で台帳の生のセルと一致（field 0・missing 0・d1_only 0）', !/field:|missing_in_d1=[1-9]|d1_only=[1-9]/.test(r1), r1);
  ok('T8-1b 書かなかった行は skipped:<理由> に分かれる', /skipped:dup_id=1/.test(r1) && /skipped:overlap_future=2/.test(r1) && /skipped:no_trainer_future=1/.test(r1), r1);
  ok('T8-1c 手書きの備考は note_other として数える（field にしない）', /note_other=1/.test(r1), r1);
  ok('T8-1d 振替権・キャンセルの記録・カレンダーの件数が一致', /tc_match=2/.test(r1) && /cn_match=1/.test(r1) && /cal_match=1/.test(r1), r1);
  ok('T8-1e skipped があるので ok=0（合格にしない）', /ok=0/.test(r1), r1);
  ok('T8-1f ★結果に予約ID・顧客ID・氏名が出ない', !/LFUT1|C0001|テスト 太郎/.test(r1), r1);
  d1.run("UPDATE bookings SET channel = 'proxy' WHERE reservation_id = 'LPAST1_B_aaaa0002'");
  d1.run(`INSERT INTO bookings (reservation_id, session_id, alloc_key, customer_id, trainer_id, start_at, end_at, kind, book_type, attendee_count, status,
    occupies_facility, occupies_trainer, consumes_quota, payment_status, legacy_derived, channel, payment_flag, note_suffix, recorded_at_raw, origin, created_at, updated_at, write_token)
    VALUES ('LGHOST_B_zzzz0001', NULL, 'LGHOST_B_zzzz0001', 'C0009', 'B', 1, 2, 'normal', '', 1, 'consumed', 1, 1, 1, 'unknown', 1, 'line', '', '', '', 'ledger', 1, 1, 'x')`);
  const r2 = g.ctx.lbResvReconcile({});
  ok('T8-2 1列ずらした行が field:<列> に出る（行番号つき）', /field:9=1/.test(r2) && /"field:9":\[3\]/.test(r2), r2);
  ok('T8-3 D1 だけの行が d1_only に出る', /d1_only=1/.test(r2), r2);
  const chk = d1.q("SELECT ok, kind, src_seq_start, src_seq_end FROM booking_checks WHERE kind = 'reconcile'");
  ok('T8-4 照合の結果を booking_checks に残す（通し番号つき）', chk.length === 1 && chk[0].ok === 0 && chk[0].src_seq_start === 7, JSON.stringify(chk));

  // ---------- 時間の予算（関門② 中）----------
  {
    const g2 = makeGas(world, d1);
    g2.ctx.LB_RESV.PREP_BUDGET_MS = -1;
    const o = g2.ctx.lbResvExport({});
    const last = JSON.parse(g2.props.LB_RESV_LAST_RUN || '{}');
    ok('T6-22 送る前の段で予算を超えたら何も送らず、続きの依頼（同じ runId）を返し、回を残す', /途中（台帳を読んだ時点で時間切れ/.test(o) && last.runId && o.indexOf(last.runId) >= 0, o);
    ok('T6-23 ★途中で止めたら印を放す（他の回を15分待たせない）', d1.q('SELECT active_run FROM booking_meta')[0].active_run === null);
    ok('T6-24 回を残せなければ始めない', (() => { const g4 = makeGas(world, d1); g4.ctx.PropertiesService = { getScriptProperties: () => ({ setProperty() { throw new Error('quota 090-0000-0000'); } }) }; const o4 = g4.ctx.lbResvExport({}); return /回を残せないので始めません（Error）/.test(o4) && o4.indexOf('090') < 0; })());
    ok('T6-25 fromPart の形を見る（負・小数・part の数より大きい）', /fromPart の形が違います/.test(makeGas(world, d1).ctx.lbResvExport({ fromPart: -1 })) && /fromPart の形が違います/.test(makeGas(world, d1).ctx.lbResvExport({ fromPart: 1.5 }))
       && /part の数.*より大きい.*印を放した/.test(makeGas(world, d1).ctx.lbResvExport({ fromPart: 999 })));
    ok('T6-25b 大きすぎる fromPart でも印を放す', d1.q('SELECT active_run FROM booking_meta')[0].active_run === null);
    const g5 = makeGas(world, d1);
    const o5 = g5.ctx.lbResvExport({});
    ok('T6-26 進みを part ごとに残す（最後は part の数）', /完了/.test(o5) && JSON.parse(g5.props.LB_RESV_LAST_RUN).fromPart >= 3, g5.props.LB_RESV_LAST_RUN);
    const g6 = makeGas(world, d1);
    g6.ctx.UrlFetchApp = { fetch() { throw new Error('boom テスト 太郎'); } };
    const o6 = g6.ctx.lbResvExport({});
    ok('T6-27 例外は種類だけを返す（例外の文を出さない）', /例外で止まりました（Error）/.test(o6) && o6.indexOf('テスト') < 0, o6);
    const g8 = makeGas(world, d1);
    let n8 = 0; const real8 = g8.ctx.UrlFetchApp;
    g8.ctx.UrlFetchApp = { fetch(u, o) { n8++; if (n8 === 3) throw new Error('boom'); return real8.fetch(u, o); } };
    const o8 = g8.ctx.lbResvExport({});
    ok('T6-28 ★start の後の例外でも印を放す', /例外で止まりました（Error）・印を放した/.test(o8) && d1.q('SELECT active_run FROM booking_meta')[0].active_run === null, o8);
    const g9 = makeGas(Object.assign({}, world, { ledger: null }), d1);
    const o9 = g9.ctx.lbResvExport({});
    ok('T6-29 台帳が読めなければ何も送らず印を放す', /台帳が読めない/.test(o9) && d1.q('SELECT active_run FROM booking_meta')[0].active_run === null, o9);
    const g10 = makeGas(world, d1); let k10 = 0;
    g10.ctx.PropertiesService = { getScriptProperties: () => ({ setProperty() { k10++; if (k10 >= 2) throw new Error('quota'); } }) };
    const o10 = g10.ctx.lbResvExport({});
    ok('T6-30 進みを残せなければ止めて印を放す', /進みを残せない（Error）/.test(o10) && d1.q('SELECT active_run FROM booking_meta')[0].active_run === null, o10);
    //   start の後に truth が d1 に変わった（part が TRUTH_IS_D1）
    const g11 = makeGas(world, d1); const r11 = g11.ctx.UrlFetchApp; let n11 = 0;
    g11.ctx.UrlFetchApp = { fetch(u, o) { n11++; if (n11 === 2) d1.run("UPDATE booking_meta SET truth = 'd1' WHERE id = 1"); return r11.fetch(u, o); } };
    const o11 = g11.ctx.lbResvExport({});
    ok('T6-31 ★start の後に part が TRUTH_IS_D1 でも印を放す', /止めました TRUTH_IS_D1/.test(o11) && /印を放した/.test(o11) && d1.q('SELECT active_run FROM booking_meta')[0].active_run === null, o11);
    d1.run("UPDATE booking_meta SET truth = 'ledger' WHERE id = 1");
    //   final が失敗したら放す・放せなければそう書く
    const fake = (body) => ({ getResponseCode: () => 409, getContentText: () => JSON.stringify(body) });
    const g12 = makeGas(world, d1); const r12 = g12.ctx.UrlFetchApp;
    g12.ctx.UrlFetchApp = { fetch(u, o) { if (/"final":true/.test(o.payload)) return fake({ success: false, code: 'X' }); return r12.fetch(u, o); } };
    const o12 = g12.ctx.lbResvExport({});
    ok('T6-32 final が失敗したら印を放す', /final 失敗（X・印を放した）/.test(o12) && d1.q('SELECT active_run FROM booking_meta')[0].active_run === null, o12);
    const g13 = makeGas(world, d1); const r13 = g13.ctx.UrlFetchApp;
    g13.ctx.UrlFetchApp = { fetch(u, o) { if (/"final":true|"release":true/.test(o.payload)) return fake({ success: false, code: 'X' }); return r13.fetch(u, o); } };
    const o13 = g13.ctx.lbResvExport({});
    ok('T6-33 放せなければ「15分で切れる」と書く（黙らない）', /印を放せない（15分で切れる）/.test(o13), o13);
    d1.run('UPDATE booking_meta SET active_run = NULL, active_until = NULL WHERE id = 1');
    const g7 = makeGas(world, d1);
    let calls = 0;
    const real = g7.ctx.UrlFetchApp;
    g7.ctx.LB_RESV.TIME_BUDGET_MS = 1500;   // 3回目の取得の前に予算を使い切らせる（同期で待つ）
    g7.ctx.UrlFetchApp = { fetch(u, o) { calls++; if (calls === 3) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1700); return real.fetch(u, o); } };
    const r7 = g7.ctx.lbResvReconcile({});
    ok('T8-6 照合の途中（ページを読んだ後）で予算を超えても保存しない', /時間切れ（保存していない/.test(r7), r7);
    const g3 = makeGas(world, d1);
    g3.ctx.LB_RESV.TIME_BUDGET_MS = -1;
    const nBefore = d1.q('SELECT COUNT(*) AS n FROM booking_checks')[0].n;
    const r = g3.ctx.lbResvReconcile({});
    ok('T8-5 照合が予算を超えたら保存しない（ok を残さない）', /時間切れ（保存していない/.test(r) && d1.q('SELECT COUNT(*) AS n FROM booking_checks')[0].n === nBefore, r);
  }

  // ---------- 送り直し（応答が届かず GAS が同じ part を送った）は重複にしない ----------
  const run = 'Rresend0001';
  d1.post('/resv/import', { runId: run, start: true });
  const one = { rowNo: 2, cells: g.ctx._lbResvLedgerCells(ledger[0]) };
  d1.post('/resv/import', { runId: run, part: 0, kind: 'ledger', rows: [one], ctx: { sessionMin: 60, trialMin: 90 } });
  const again = d1.post('/resv/import', { runId: run, part: 0, kind: 'ledger', rows: [one], ctx: { sessionMin: 60, trialMin: 90 } });
  ok('T7-4 同じ行番号の送り直しは dup_id にしない', again.success && again.written === 1 && !(again.skipped || {}).dup_id, JSON.stringify(again));
  const other = d1.post('/resv/import', { runId: run, part: 1, kind: 'ledger', rows: [{ rowNo: 99, cells: g.ctx._lbResvLedgerCells(ledger[0]) }], ctx: { sessionMin: 60, trialMin: 90 } });
  ok('T7-5 別の part に同じ予約IDが出たら両方消す（dup_id）', other.skipped && other.skipped.dup_id === 1 && !B('LFUT1_B_aaaa0001'), JSON.stringify(other));
} finally {
  await d1.close();
}

// ---------- 源の形（壊して落ちることを確かめる対象の印）----------
{
  const SRC = readFileSync(join(HERE, '../src/lib/booking-import.js'), 'utf8');
  ok('T6-21 語彙表は1か所（booking-import.js の STATUS_TO_D1）', /confirmed: 'booked', consumed: 'consumed', cancelled: 'cancelled', changed: 'changed'/.test(SRC));
}

console.log('');
console.log(`${fail ? '❌' : '✅'} 設計69 取り込み・照合 検証: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
