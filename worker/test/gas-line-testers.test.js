// 設計72 段B（GAS 側）：テスターを Worker の受け口へ送る・緊急停止・2026-11-28
//   実行: node worker/test/gas-line-testers.test.js
//
//   G1：gas/MealAi.js の元の関数を vm で動かし、外の世界（シート・プロパティ・UrlFetch）だけ身代わりにする。
//     ・送るのは customer_id だけ（LINE ID・氏名を含まない）。照合は D1 と同じ（verified の先の行だけ）
//     ・maClearEdgeTesters は {clear:true} だけ
//     ・テスターを変える関数（追加・削除・氏名から同期）の最後に送る。送れなくても名簿の変更は止めない
//     ・作業依頼 quotaBuild {body:'testers'|'testersClear'} から呼べる
//   ★氏名・LINE ID・会員番号は架空の値だけ
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MA = readFileSync(join(ROOT, 'gas/MealAi.js'), 'utf8');
const PE = readFileSync(join(ROOT, 'gas/PushToEdge.js'), 'utf8');
const LBK = readFileSync(join(ROOT, 'gas/LineBooking.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond, why) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${why ? '\n   ' + why : ''}`); } }
const pluck = (src, name) => { const m = src.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}')); if (!m) throw new Error('見つからない ' + name); return m[0]; };
const MAP_COL_DEF = LBK.match(/var MAP_COL = \{[\s\S]*?\n\};/)[0];

//   customer_line_map の行（A=LINE ID・B=customer_id・C=氏名・H=認証）
const row = (lid, cid, name, auth) => { const r = new Array(16).fill(''); r[0] = lid; r[1] = cid; r[2] = name; r[7] = auth; return r; };
const MAP = [
  row('U_FAKE_A01', 'CA01', 'テスト 太郎', 'verified'),
  row('U_FAKE_B02', 'CB02', 'テスト 花子', 'verified'),
  row('U_FAKE_B02', 'CB99', 'テスト 二重', 'verified'),     // 同じ LINE ID の2行目（D1 には送られない＝使わない）
  row('U_FAKE_C03', 'CC03', 'テスト 次郎', 'pending'),      // verified でない
  row('U_FAKE_D04', '', 'テスト 空欄', 'verified'),         // customer_id が空
];

function world(opt = {}) {
  const props = { EDGE_URL: 'https://edge.example/', EDGE_SECRET: 'S-FAKE', MEAL_TESTERS: 'U_FAKE_A01,U_FAKE_B02,U_FAKE_C03,U_FAKE_D04,U_FAKE_ZZ9', MEAL_TESTER_NAMES: '', ...(opt.props || {}) };
  const sent = [];
  const ctx = {
    JSON, Math, String, Number, Object, Array, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    UrlFetchApp: { fetch: (url, o) => { sent.push({ url, headers: o.headers, payload: o.payload });
      if (opt.http) return { getResponseCode: () => opt.http, getContentText: () => '{}' };
      const b = JSON.parse(o.payload); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, n: b.clear ? 0 : b.customerIds.length }) }; } },
    LINE_BOOKING: { MAP_SHEET: 'customer_line_map' },
    _lbSheet: () => ({ getLastRow: () => MAP.length + 1, getRange: (r, c, n, w) => ({ getValues: () => MAP.slice(0, n).map((x) => x.slice(0, w)) }) }),
    _lbFindMemberByName: (n) => { const r = MAP.find((x) => x[2] === n && x[7] === 'verified'); return r ? { lineUserId: r[0], customerId: r[1], name: r[2] } : null; },
    MA_PROP: { TESTERS: 'MEAL_TESTERS', TESTER_NAMES: 'MEAL_TESTER_NAMES' }, MA_TESTERS_MEMO: null,
  };
  vm.createContext(ctx);
  vm.runInContext(MAP_COL_DEF + '\n' + ['_edgeProp', '_edgeIdOrNull', '_edgeVerifiedLineByRow'].map((n) => pluck(PE, n)).join('\n') + '\n'
    + ['maTesterCustomerIds_', 'maPostEdgeTesters_', 'maPushTestersToEdge_', 'maClearEdgeTesters', 'maSyncEdgeTestersNote_', 'maEdgeTestersText_',
      'maAddTesterByName', 'maRemoveTesterByName', 'maSyncTestersFromNames'].map((n) => pluck(MA, n)).join('\n'), ctx);
  return { ctx, props, sent };
}

{
  const w = world();
  const t = w.ctx.maEdgeTestersText_(false);
  ok('G1-1 送るのは customer_id だけ（verified の先の行・空欄と pending は除く）', w.sent.length === 1 && JSON.stringify(JSON.parse(w.sent[0].payload)) === '{"customerIds":["CA01","CB02"]}', w.sent[0] && w.sent[0].payload);
  ok('G1-2 ★本文に LINE ID・氏名が無い', !/U_FAKE|テスト/.test(w.sent[0].payload));
  ok('G1-3 宛先は /line/testers・合言葉つき', w.sent[0].url === 'https://edge.example/line/testers' && w.sent[0].headers['X-Ingest-Secret'] === 'S-FAKE');
  ok('G1-4 作業依頼の文は件数だけ（照合できない数も）', t === 'Worker のテスター表を入れ替えました（2名・照合できない 3名）' && !/U_FAKE|CA01|テスト/.test(t), t);
}
{
  const w = world();
  const t = w.ctx.maClearEdgeTesters();
  ok('G1-5 緊急停止は {clear:true} だけ', w.sent.length === 1 && w.sent[0].payload === '{"clear":true}' && /空にしました/.test(t));
}
{
  const w = world({ props: { MEAL_TESTERS: '' } });
  w.ctx.maEdgeTestersText_(false);
  ok('G1-6 テスター0名 → 空の配列を送る（Worker は誰も処理しない＝安全側）', w.sent[0].payload === '{"customerIds":[]}');
}
{
  const w = world({ props: { MEAL_TESTERS: 'U_FAKE_A01' } });
  const m = w.ctx.maAddTesterByName('テスト 花子');
  ok('G1-7 追加の最後に送る（新しい名簿で）', w.props.MEAL_TESTERS === 'U_FAKE_A01,U_FAKE_B02' && w.sent.length === 1
    && w.sent[0].payload === '{"customerIds":["CA01","CB02"]}' && /Worker の受け口へ送りました（2名）/.test(m), m);
  const m2 = w.ctx.maRemoveTesterByName('テスト 太郎');
  ok('G1-8 削除の最後に送る', w.sent.length === 2 && w.sent[1].payload === '{"customerIds":["CB02"]}' && /送りました（1名）/.test(m2));
  w.props.MEAL_TESTER_NAMES = 'テスト 太郎';
  w.ctx.maSyncTestersFromNames();
  ok('G1-9 氏名からの同期の最後に送る', w.sent.length === 3 && w.sent[2].payload === '{"customerIds":["CA01"]}');
}
{
  const w = world({ http: 500, props: { MEAL_TESTERS: 'U_FAKE_A01' } });
  const m = w.ctx.maAddTesterByName('テスト 花子');
  ok('G1-10 送れなくても名簿の変更は止めない・送れなかったと言う', w.props.MEAL_TESTERS === 'U_FAKE_A01,U_FAKE_B02' && /送れませんでした（HTTP_500）/.test(m), m);
  const w2 = world({ props: { EDGE_URL: '' } });
  ok('G1-11 EDGE_URL が無い → 送らず NOT_CONFIGURED', /NOT_CONFIGURED/.test(w2.ctx.maEdgeTestersText_(false)) && w2.sent.length === 0);
}
{
  const ctx = { JSON, Math, String, Number, Object, Array, _edgeQuotaStatus: (q) => (q === '?linewh=1' ? { ok: true, build: 'b1', switch: true, keys: { secret: true, token: true, gasUrl: true, only: true },
    owner_resolved: true, tester_n: 1, last_recv_min: 3, cron_last_min: 1, perf: { n: 5, start_med: 120, code_med: 640 }, fwd_perf: { n: 9, med: 3300 },
    stat: { '2026-12-01': { recv: 14, fwd_ok: 9, handled_msg: 5 } } } : null) };
  vm.createContext(ctx); vm.runInContext(pluck(MA, 'maEdgeLineWhText_'), ctx);
  const t = ctx.maEdgeLineWhText_();
  ok('G1-13 作業依頼 linewh：数・真偽・中央値だけを並べる', /スイッチ on/.test(t) && /ONLY○/.test(t) && /コード内 640ms/.test(t) && /往復（直近9件の中央値）3300ms/.test(t) && /recv:14/.test(t), t);
  ctx._edgeQuotaStatus = () => { throw new Error('x'); };
  ok('G1-14 読めないときは読めないと言う（0 と言わない）', /読めませんでした/.test(ctx.maEdgeLineWhText_()));
}
ok('G1-12 作業依頼 quotaBuild の body から testers／testersClear／linewh を呼ぶ', /bstep === 'linewh'\) return maEdgeLineWhText_\(\)/.test(PE) &&
  /bstep === 'testers'\) return maEdgeTestersText_\(false\)/.test(PE) && /bstep === 'testersClear'\) return maEdgeTestersText_\(true\)/.test(PE));

console.log(`\n${fail === 0 ? '✅' : '❌'} 設計72 段B GAS のテスター同期 検証: ${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
