// 許可表 — このファイルだけが「誰が何を叩けるか」を決める。
//
// 設計（2026-09-28 オーナー承認）：
//   画面ごと・関数ごとに権限チェックを書く方式はやめる。書き忘れた場所が穴になるため。
//   入口(index.js)で役割を確定し、この表に載っていない組み合わせは処理に到達させない。
//   ★契約の金額を扱う操作は customer の表に載せない。載っていない＝通らない。
//
// 役割：
//   guest    … LINEログイン済みだが会員登録が済んでいない
//   customer … 会員本人
//   trainer  … トレーナー
//   owner    … オーナー（trainerの全権に加え、粗利の閲覧と承認ができる）

export const ROLES = ['guest', 'customer', 'trainer', 'owner'];

// 操作名 → 許可する役割
//   trainer に載っているものは owner も通る（isAllowed で継承する）。
const TABLE = {
  // ---- 誰でも（ログイン済みなら）----
  'whoami':            ['guest', 'customer', 'trainer', 'owner'],
  'setLang':           ['guest', 'customer', 'trainer', 'owner'],
  'selfRegister':      ['guest'],

  // ---- 会員本人 ----
  'boot':              ['customer', 'trainer', 'owner'],   // 起動時の一括取得。役割で中身が変わる
  'myHome':            ['customer'],                       // 自分の残数・契約の「回数と期限」のみ
  'mySlots':           ['customer', 'trainer', 'owner'],
  'bookingOptions':    ['customer', 'trainer', 'owner'],   // 予約する日時の残数と消化先

  // ---- GAS互換（画面の描画コードを変えずに通信先だけ差し替えるための窓口）----
  //   中身はD1から、形はGASのまま返す。役割の判定はこの表に従う。
  'c_memberStatus':        ['guest', 'customer', 'trainer', 'owner'],
  'c_trainers':            ['customer', 'trainer', 'owner'],
  'c_trainerSlots':        ['customer', 'trainer', 'owner'],
  'c_bookingOptions':      ['customer', 'trainer', 'owner'],
  'c_myReservations':      ['customer'],   // 会員本人のマイ予約
  'c_trainerReservations': ['trainer'],
  'c_customerHome':        ['trainer'],
  'c_recurringList':       ['trainer'],
  'c_visitHistory':        ['trainer'],   // 設計117：来店の履歴（オーナーは継承・会員の端末から届かない）
  // まとめ取得。中身は上の窓口と同じものを束ねるだけなので、役割も同じにそろえる。
  //   c_boot は未登録の人も通す（起動して「会員登録へ」を出すため。c_memberStatus と同じ）。
  'c_boot':                ['guest', 'customer', 'trainer', 'owner'],
  'c_customerCard':        ['trainer'],
  //   会員が自分のカルテを読む（設計35）。customer だけ。本人は who.customerId だけで決め、body を読まない
  'c_myKarte':             ['customer'],
  //   会員画面の同意（設計44）。customer だけ。本人は who.customerId だけで決め、body から顧客を指す値を読まない。
  //   m_＝Worker だけの窓口（GAS へ落とさない・EDGE_READS に掛からない・役割が古ければ 503）。m_saveConsent は Origin・iat の守り
  'm_myConsent':           ['customer'],
  'm_saveConsent':         ['customer'],
  'myReservations':    ['customer'],
  'book':              ['customer', 'trainer', 'owner'],
  'cancelReservation': ['customer', 'trainer', 'owner'],
  'changeReservation': ['customer', 'trainer', 'owner'],
  'myBodyRecords':     ['customer'],

  // ---- トレーナー ----
  'trainerBoard':        ['trainer'],   // 担当顧客の一覧
  'customerDetail':      ['trainer'],   // 顧客の残数・InBody・固定枠
  'customerBodyRecords': ['trainer'],
  'bookProxy':           ['trainer'],   // 代行予約
  'makeBlock':           ['trainer'],
  'listAdminSlots':      ['trainer'],
  'deleteAdminSlot':     ['trainer'],
  'listUnlinked':        ['trainer'],
  'linkUnlinked':        ['trainer'],
  'recurringList':       ['trainer'],
  'recurringAdd':        ['trainer'],
  'recurringDelete':     ['trainer'],

  // ---- 契約（金額を扱う）----
  //   ★ customer は一切載せない。顧客の端末からは到達できない。
  'contractList':     ['trainer'],   // 顧客の契約履歴（金額を含む）
  'contractDraft':    ['trainer'],   // 次の契約の下書きを作る
  'contractSubmit':   ['trainer'],   // 保存 or 承認依頼（採算次第で分岐）
  'contractApprove':  ['owner'],     // 承認はオーナーのみ
  'contractReject':   ['owner'],
  'contractEnd':      ['trainer'],

  // ---- 粗利（オーナーのみ）----
  //   ★ トレーナーにも載せない。2026-09-27 オーナー指示。
  'marginView':       ['owner'],     // 粗利率・粗利額
  'pendingApprovals': ['owner'],

  // ---- 顧客カルテ（設計28）----
  //   ★k_ はトレーナーだけ（オーナーは継承）。customer・guest には何も載せない＝顧客の端末から届かない。
  //   ★入口（index.js）で k_ には役割の鮮度検査（古ければ403）と停止スイッチ KARTE が掛かる。
  'k_summary':          ['trainer'],
  'k_notes':            ['trainer'],
  'k_training':         ['trainer'],
  'k_trainingAll':      ['trainer'],   // 設計62：全期間の集計（k_training と同じ範囲）
  'k_safety':           ['trainer'],
  'k_body':             ['trainer'],
  'k_contract':         ['trainer'],
  'k_board':            ['trainer'],
  'k_saveProfile':      ['trainer'],
  'k_saveConsent':      ['trainer'],
  'k_saveSafety':       ['trainer'],
  'k_addNote':          ['trainer'],
  'k_editNote':         ['trainer'],
  'k_deleteNote':       ['trainer'],
  'k_saveHistory':      ['trainer'],   // 設計62 段2：過去のまとめ（期間のブロック）
  'k_importDay':        ['trainer'],   // 設計62 段3：過去分の取り込み（1日ずつ）
  'k_deleteHealthNote': ['trainer'],   // 設計62 改訂8：取り込んだ体の注意を消す
  'k_addTraining':      ['trainer'],
  'k_deleteTraining':   ['trainer'],
  //   保存した記録を直す（設計58）。isKarteWrite に当たる名前（edit）＝Origin・トークン1時間の守り。切替 KARTE_TRAINING_EDIT
  'k_editTraining':     ['trainer'],
  'k_addMeasurement':   ['trainer'],
  'k_deleteMeasurement':['trainer'],
  'k_saveGoalLine':     ['trainer'],
  'k_recordMembership': ['trainer'],
  //   会員画面 C2（設計35）。お客様の見え方（読み取り）と、会員に見せる文の保存・削除
  'k_memberPreview':    ['trainer'],
  'k_saveMemberNote':   ['trainer'],
  'k_deleteMemberNote': ['trainer'],
  //   種目の一覧（全トレーナー・全顧客で共有・部位つき・2026-11-06）。k_saveExercise は isKarteWrite に当たる＝Origin・トークン10分の守り
  'k_exercises':        ['trainer'],
  'k_saveExercise':     ['trainer'],
  //   録音の文字起こしを AI で下書きに（設計39）。isKarteWrite に当たる＝Origin・トークン1時間の守り。何も保存しない
  'k_aiDraft':          ['trainer'],

  // ---- 支払いの記録・毎月のやること（設計75 段A）----
  //   ★customer・guest には何も載せない（I-PAY6）。役割で分けたいものは操作名を分ける（関数の中に役割の if を書かない）
  //   ★オーナーは trainer を継承する＝p_popup・p_flags・p_markStore・p_undoOwn・p_taskDone も呼べる
  'p_ownerList':        ['owner'],     // 月の全員の行・状態・理由・額・見出しの数
  'p_markOwner':        ['owner'],     // 済（5つの方法）・免除・一括（月ごとの paid の束）
  'p_undo':             ['owner'],     // どの記録でも取り消し・束の取り消し
  'p_resolve':          ['owner'],     // 効かなくなった記録の付け替え・解決済み
  'p_taskSave':         ['owner'],     // 共通のタスク（改訂16）：今は宛先 trainer・毎月だけ受ける
  'p_taskDelete':       ['owner'],
  'p_popup':            ['trainer'],   // 1人の会員の未払い（額つき）とやること
  'p_flags':            ['trainer'],   // 見られる会員ごとの数だけ
  'p_markStore':        ['trainer'],   // 店頭（現金・PayPay）で受けたものだけ
  'p_undoOwn':          ['trainer'],   // 自分が付けた記録を10分以内だけ
  'p_taskDone':         ['trainer'],   // 今の回の済・取り消し（宛先 trainer の task だけ）

  // ---- タスク連携（設計113 段階1）----
  //   ★customer・guest には何も載せない（I-HUB1）。入口で hubMode・範囲・鮮度・Origin・トークンの新しさ（I-HUB12）
  //   ★オーナーは trainer を継承する＝t_* を全部呼べる。誰が何を出来るかは回の遷移の表（lib/task-hub.js checkOp）
  't_home':             ['trainer'],   // ホームを開いた瞬間のシート（期限切れ・今日・新しい依頼・差し戻し・確認待ち）
  't_flags':            ['trainer'],   // 見られる会員ごとの数だけ（本文なし）
  't_member':           ['trainer'],   // 1人の会員のタスク欄と履歴
  't_list':             ['trainer'],   // 自分宛て・依頼した（オーナーは全員）
  't_get':              ['trainer'],   // 1件と履歴と出来る操作
  't_save':             ['trainer'],   // 依頼を作る・定義を直す・終える
  't_act':              ['trainer'],   // 回への操作（対応中・済・後回し・確認済み・差し戻し・取り下げ・担当替え・コメント・期日）
  't_reach':            ['owner'],     // LINE が届かない人の名前

  // ---- トレーナーの数値（設計84 段1）----
  //   ★customer・guest には何も載せない。他の担当の金額は n_all（オーナー）だけ。入口で NUMBERS・NUMBERS_TRAINER・役割の鮮度
  'n_mine':             ['trainer'],   // 自分のセッション数・見込み・確定・担当会員（SQL で trainer_id = 本人）
  'n_store':            ['trainer'],   // 店舗の合計（件数と会員数だけ・金額なし）
  'n_all':              ['owner'],     // 全員分・答え合わせの差・件数の差
  'n_recon':            ['owner'],     // 答え合わせの差の行ごとの明細（時刻・種別・金額・どちらにあるか・氏名なし・2026-12-18）
  'n_trial':            ['trainer'],   // 体験の数（設計90）：担当か紹介者の行だけ（SQL で trainer_id = 本人 OR referrer_id = 本人）・オーナーは全部

  // ---- 顧客マスタ ----
  'customerCreate':   ['trainer'],
  'customerUpdate':   ['trainer'],
};

// トレーナーに許されるものは、オーナーにも許される（オーナーは上位互換）
export function isAllowed(action, role) {
  const allowed = TABLE[action];
  if (!allowed) return false;                       // 表にない操作は存在しない扱い
  if (allowed.includes(role)) return true;
  if (role === 'owner' && allowed.includes('trainer')) return true;
  return false;
}

// 応答から落とすもの。表を通った後でも、役割によって見せない項目がある。
//   粗利は「載せない」だけでなく「計算結果を応答に入れない」ことで二重に防ぐ。
const REDACT = {
  customer: [
    'unitPrice', 'monthlyPrice', 'joinFee', 'rewardRate',
    'grossMargin', 'grossAmount', 'trainerPay',
    'phone', 'email', 'note',          // 他人の連絡先は会員には返らない
    'payAmount', 'payTotal', 'todoBody', 'methodRaw',   // 支払い（設計75）：許可表で届かないが二重に落とす
    'taskBody', 'taskNote',                               // タスク連携（設計113）：許可表で届かないが二重に落とす（I-HUB1）
  ],
  trainer: [
    'grossMargin', 'grossAmount',      // ★粗利はトレーナーに出さない
  ],
  owner: [],
  guest: ['unitPrice', 'monthlyPrice', 'joinFee', 'rewardRate', 'grossMargin', 'grossAmount', 'trainerPay',
          'payAmount', 'payTotal', 'todoBody', 'methodRaw', 'taskBody', 'taskNote'],
};

// 深い構造も辿って落とす（配列・入れ子オブジェクト）
export function redact(value, role) {
  const keys = REDACT[role] || REDACT.guest;
  if (!keys.length) return value;
  const drop = new Set(keys);
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v)) {
        if (drop.has(k)) continue;
        out[k] = walk(v[k]);
      }
      return out;
    }
    return v;
  };
  return walk(value);
}

// 自分以外の顧客に触れるか。trainer/owner だけが customerId を指定できる。
export function canActOnOther(role) {
  return role === 'trainer' || role === 'owner';
}

// 「どの顧客を見てよいか」（2026-09-29 オーナー決定）
//   トレーナー … 自分が担当の顧客＋担当が決まっていない顧客
//   オーナー   … 全員
//   担当が決まっていない顧客は指名ではないので、どのトレーナーが見てもよい。
//   逆に、他のトレーナーの担当顧客は見せない。トレーナーごとに報酬割合が異なり、
//   契約行からそれが読めてしまうため。
export function customerScopeSql(who, alias) {
  const a = alias ? alias + '.' : '';
  if (who.role === 'owner') return { where: '', args: [] };
  return {
    where: `(${a}default_trainer_id = ? OR ${a}default_trainer_id IS NULL OR ${a}default_trainer_id = '')`,
    args: [String(who.trainerId || '')],
  };
}

// 1人の顧客に触れてよいかを確かめる。触れてよくなければ false。
export async function canSeeCustomer(env, who, customerId) {
  if (!customerId) return false;
  if (who.role === 'owner') return true;
  if (who.role === 'customer') return String(customerId) === String(who.customerId);
  if (who.role !== 'trainer') return false;
  const row = await env.DB.prepare(
    'SELECT default_trainer_id FROM customers WHERE customer_id = ?'
  ).bind(String(customerId)).first();
  if (!row) return false;
  const t = String(row.default_trainer_id || '');
  return t === '' || t === String(who.trainerId || '');
}

// 契約行の報酬に関する項目を、見てよい人にだけ残す（2026-09-29 オーナー決定）。
//
//   隠すのは「**別のトレーナーの名前が入っている契約**」だけ。
//   トレーナーごとに割合が異なるため、他人の割合が読めてはいけない。
//
//   担当が入っていない契約は隠さない。担当なしの顧客の報酬割合は固定なので、
//   誰か個人の割合を表さず、読めても他人の条件は分からない。
//   逆に隠すと、その顧客を受け持つトレーナーが自分の報酬を確認できなくなる。
export function redactContractForViewer(contract, who) {
  if (who.role === 'owner') return contract;
  const owner = String(contract.trainerId || '');
  if (owner === '' || owner === String(who.trainerId || '')) return contract;
  const c = { ...contract };
  delete c.rewardRate;
  delete c.trainerPay;
  return c;
}

export const _TABLE_FOR_TEST = TABLE;
export const _REDACT_FOR_TEST = REDACT;
