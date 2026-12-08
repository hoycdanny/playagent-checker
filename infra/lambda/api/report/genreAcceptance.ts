/**
 * 依遊戲類型的驗收項目(PA-AS 1.1)。
 *
 * 為什麼:PA-AS 1.0 對所有遊戲只有同樣 5 條通用項目(流程完成、無閃退、無嚴重缺陷、無待判讀、AI 可靠)。
 * 拉霸的帳務算錯、MMORPG 斷線回不來、RPG 主線卡死,這些「這個類型最要緊的事」只出現在風險清單,
 * 不進測試結論,也不進合規允收表(T02)。同一套 5 條拿去驗所有遊戲,報告對不同遊戲就沒有鑑別力。
 *
 * 規則(使用者 2026-12-08 確認):
 *  1. 類型的「必要」項目用確定性證據判定失敗 → 結論 FAIL(歸因遊戲)。
 *     靠 AI 讀畫面的項目若樣本 / 資料不足 → 「無法判定」,不判通過。
 *  2. 本次沒走到這個區域(例如在拉霸 App 只測了登入,沒有轉任何一局)→ 「本次未涵蓋」,
 *     列在報告裡但不擋結論 —— 否則每個只測登入的案例都會變 BLOCKED。
 *  3. 指標在送出時被取消追蹤 → 對應的驗收項目一起不列(不能「沒追蹤卻判通過」)。
 *  4. 只套用在新任務(job.acceptanceStandard = PA-AS-1.1);舊報告維持 1.0 原判定。
 *
 * 本模組是純資料 + 純函式:判定需要的數字一律由呼叫端傳入(engine 已算好的指標),不在這裡重算。
 */
import type { AcceptanceCriterion, AcAttribution, AcLevel } from './acceptance.js';
import type { CompareOp, Finding, FindingCategory, L10n, ModuleResult, ThresholdRef } from './types.js';

const L = (zh: string, en: string): L10n => ({ zh, en });

export const GENRE_ACCEPTANCE_VERSION = '1.1';
/** 提交時寫進 job.acceptanceStandard;報告引擎看到它才加入類型驗收項目(舊任務沒有 → 1.0)。 */
export const GENRE_ACCEPTANCE_TAG = `PA-AS-${GENRE_ACCEPTANCE_VERSION}`;

type Need =
  /** 這個指標要 ≥ min 才算「本次有走到這個區域」。 */
  | { metric: string; min: number }
  /** 知識庫要提供這個規格值才能判定(沒提供 = 無法判定,並說明要填什麼)。 */
  | { spec: string; label: L10n }
  /** 至少一個規格值有提供。 */
  | { anySpec: string[]; label: L10n };

interface MetricCheck {
  kind: 'metric';
  metric: string;
  op: CompareOp;
  value: ThresholdRef;
}
interface FindingCheck {
  kind: 'findings';
  /** 這些類別或模組有已確認的遊戲缺陷 = 不通過。 */
  categories: FindingCategory[];
  modules?: string[];
}
interface ModuleCheck {
  kind: 'modules_visited';
  /** 至少走到其中一個模組。 */
  modules: string[];
}

export interface GenreCriterionDef {
  id: string;
  level: AcLevel;
  title: L10n;
  requirement: L10n;
  check: MetricCheck | FindingCheck | ModuleCheck;
  /** 判定依據:objective = 程式從操作紀錄算;ai_read = 數字是 AI 從畫面讀的。 */
  basis: 'deterministic' | 'ai_evaluation';
  /** 前提:沒達成 = 本次未涵蓋(或缺規格 = 無法判定)。 */
  needs?: Need[];
  /** 不通過時的歸因(預設 game)。 */
  onFail?: AcAttribution;
  /** 案例本身就是 RTP 量測時(AC-S0x 已涵蓋)就不重複列。 */
  skipWhenRtpTask?: boolean;
  /**
   * 涵蓋度提醒(「有沒有走到 / 有沒有進展」):照常判定並列出,但不影響結論。
   * 這類項目反映的是案例範圍,不是遊戲品質 —— 只測登入的案例走不到社交,不該因此判「有風險」。
   */
  advisory?: boolean;
}

export interface GenreAcceptanceSet {
  /** 這套項目適用的類型 id(App 類型 / 知識庫綁定類型)。 */
  genres: string[];
  label: L10n;
  /** 這個類型的驗收重點(報告最上方與 T07 的說明)。 */
  focus: L10n;
  criteria: GenreCriterionDef[];
  /** 測項分類(M01~M19)在這個類型的適用性:required = 必測;not_applicable = 這類遊戲沒有這種功能。 */
  categories?: { required?: string[]; notApplicable?: string[] };
}

const T = (threshold: string): ThresholdRef => ({ threshold });

// ───────── 共用項目 ─────────

const LEDGER: GenreCriterionDef = {
  id: 'LEDGER', level: 'must', basis: 'ai_evaluation',
  title: L('餘額帳務一致', 'Balance ledger consistent'),
  requirement: L('每一局「前餘額 − 下注 + 派彩 = 後餘額」;量級合理的不一致次數不得超過門檻(偶發讀錯不算)', 'For every round, balance before − bet + payout = balance after; plausible mismatches must stay within the threshold (isolated misreads are tolerated)'),
  check: { kind: 'metric', metric: 'balance_mismatch_plausible_count', op: '<=', value: T('balanceMismatchMax') },
  needs: [{ metric: 'balance_checks', min: 1 }],
};
const BET_RANGE: GenreCriterionDef = {
  id: 'BET_RANGE', level: 'must', basis: 'ai_evaluation',
  title: L('下注在規格範圍內', 'Bets stay within the specified range'),
  requirement: L('實際下注額不得低於最小下注或高於最大下注(規格由知識庫提供)', 'Actual bets must not go below the minimum or above the maximum bet (the spec comes from the knowledge base)'),
  check: { kind: 'metric', metric: 'bet_out_of_range_count', op: '==', value: 0 },
  needs: [{ anySpec: ['minBet', 'maxBet'], label: L('最小 / 最大下注(minBet / maxBet)', 'Min / max bet (minBet / maxBet)') }, { metric: 'total_bet', min: 1 }],
};
const PROGRESSION: GenreCriterionDef = {
  id: 'PROGRESSION', level: 'must', basis: 'deterministic',
  title: L('沒有進度阻斷', 'No progression block'),
  requirement: L('玩家不會卡在無法推進的狀態(卡關、主線任務無法繼續)', 'The player never gets stuck in a state that cannot progress (stuck level, main quest cannot continue)'),
  check: { kind: 'metric', metric: 'progression_block', op: '==', value: 0 },
  needs: [{ metric: 'ai_action_count', min: 1 }],
};
const CORE_LOOP: GenreCriterionDef = {
  id: 'CORE_LOOP', level: 'must', basis: 'deterministic',
  title: L('核心玩法未被阻斷', 'Core gameplay not blocked'),
  requirement: L('核心模組(戰鬥 / 關卡 / 盤面)沒有發生阻斷玩家繼續遊玩的遊戲缺陷', 'The core module (combat / stage / board) has no game defect that stops the player from playing on'),
  check: { kind: 'metric', metric: 'core_gameplay_block', op: '==', value: 0 },
  needs: [{ metric: 'ai_action_count', min: 1 }],
};
const NO_NEGATIVE: GenreCriterionDef = {
  id: 'NO_NEGATIVE', level: 'must', basis: 'ai_evaluation',
  title: L('貨幣不出現負數', 'Currency never goes negative'),
  requirement: L('畫面上的主要貨幣 / 金幣不得出現負值(經濟系統可能被濫用)', 'The main on-screen currency must never be negative (the economy may be exploitable)'),
  check: { kind: 'metric', metric: 'negative_balance_count', op: '==', value: 0 },
  needs: [{ metric: 'currency_min', min: Number.NEGATIVE_INFINITY }],
};

// ───────── 各類型 ─────────

export const GENRE_ACCEPTANCE: readonly GenreAcceptanceSet[] = [
  {
    genres: ['slot'],
    label: L('拉霸 / Slot', 'Slot'),
    focus: L('帳務正確(餘額、下注、派彩)優先於玩法;RTP 只在局數足夠且知識庫提供理論值時比對,數學模型本身以 PAR 表與 RNG 認證為準。', 'Ledger correctness (balance, bet, payout) comes before gameplay; RTP is compared only with enough spins and a theoretical value from the knowledge base — the math model itself is proven by the PAR sheet and RNG certification.'),
    criteria: [
      { ...LEDGER, id: 'AC-SL01', needs: [{ metric: 'balance_checks', min: 1 }] },
      {
        id: 'AC-SL02', level: 'must', basis: 'ai_evaluation',
        title: L('派彩不超過最大倍率', 'Payouts never exceed the max multiplier'),
        requirement: L('單次派彩不得超過「下注 × 最大派彩倍率」(倍率由知識庫提供)', 'A single payout must not exceed bet × max win multiplier (the multiplier comes from the knowledge base)'),
        check: { kind: 'metric', metric: 'win_cap_violation_count', op: '==', value: 0 },
        needs: [{ spec: 'maxWinMultiplier', label: L('最大派彩倍率(maxWinMultiplier)', 'Max win multiplier (maxWinMultiplier)') }, { metric: 'spin_count', min: 1 }],
      },
      { ...BET_RANGE, id: 'AC-SL03', needs: [{ anySpec: ['minBet', 'maxBet'], label: L('最小 / 最大下注(minBet / maxBet)', 'Min / max bet (minBet / maxBet)') }, { metric: 'spin_count', min: 1 }] },
      {
        id: 'AC-SL04', level: 'should', basis: 'ai_evaluation', skipWhenRtpTask: true,
        title: L('RTP 與理論值無顯著差異', 'RTP consistent with the theoretical value'),
        requirement: L('樣本足夠時,觀測 RTP 與理論 RTP 的差距不超過容差', 'With enough spins, the observed RTP stays within tolerance of the theoretical RTP'),
        check: { kind: 'metric', metric: 'rtp_significant_deviation_pp', op: '<=', value: T('rtpTolerancePp') },
        needs: [{ spec: 'expectedRtp', label: L('理論 RTP(expectedRtp)', 'Theoretical RTP (expectedRtp)') }, { metric: 'spin_count', min: 1 }],
      },
      // 「局數夠不夠」刻意不列成驗收項目:功能案例(只轉幾局看畫面)每一份都會因此變成「有風險」。
      // 樣本量由 AC-SL04 的前提(rtp_significant_deviation_pp 只在樣本足夠時才有值)與放行規則處理。
    ],
    categories: { required: ['M03', 'M04'], notApplicable: ['M15'] },
  },
  {
    genres: ['casino', 'bingo'],
    label: L('博弈 / Casino', 'Casino'),
    focus: L('每一局的下注、派彩與餘額要對得上,下注上下限要被正確限制;多玩法大廳要看走過幾種玩法,結論只代表已測的玩法。', 'Every round\'s bet, payout and balance must reconcile and bet limits must be enforced; for multi-game hubs, conclusions only cover the game kinds actually played.'),
    criteria: [
      { ...LEDGER, id: 'AC-CA01' },
      { ...BET_RANGE, id: 'AC-CA02' },
      // 局數不足由放行規則 casino_rounds_insufficient(INSUFFICIENT_TESTING)處理,不列驗收項目(理由同拉霸)。
    ],
    categories: { required: ['M03', 'M04'], notApplicable: ['M15'] },
  },
  {
    genres: ['mmorpg'],
    label: L('MMORPG', 'MMORPG'),
    focus: L('連線穩定與斷線重連、主線不卡死、經濟不出現負數;社交與交易是 MMORPG 的核心,沒走到就不能宣稱已驗。', 'Stable connection and reconnect, no stuck main line, no negative currency; social and trade are core to an MMORPG and cannot be claimed as verified unless exercised.'),
    criteria: [
      {
        id: 'AC-MM01', level: 'must', basis: 'deterministic',
        title: L('伺服器連線與斷線重連正常', 'Server connection and reconnect work'),
        requirement: L('沒有已確認的網路 / 連線類遊戲缺陷(斷線無法重連、同步錯誤)', 'No confirmed network / connection game defect (cannot reconnect, desync)'),
        check: { kind: 'findings', categories: ['network'], modules: ['server'] },
        needs: [{ metric: 'ai_action_count', min: 1 }],
      },
      { ...PROGRESSION, id: 'AC-MM02' },
      { ...NO_NEGATIVE, id: 'AC-MM03' },
      {
        id: 'AC-MM04', level: 'should', basis: 'deterministic', advisory: true,
        title: L('社交或交易功能有走到', 'Social or trade features exercised'),
        requirement: L('至少走到公會 / 組隊 / 聊天或交易其中之一', 'At least one of guild / party / chat or trade was exercised'),
        check: { kind: 'modules_visited', modules: ['social', 'trade'] },
        // 只在有一定長度的遊玩時才要求(只測登入 / 新手引導的案例走不到社交,不該因此判有風險)。
        needs: [{ metric: 'ai_action_count', min: 30 }],
        onFail: 'test_execution',
      },
    ],
    categories: { required: ['M06', 'M09', 'M10'], notApplicable: ['M15'] },
  },
  {
    genres: ['rpg', 'adventure', 'action_adventure'],
    label: L('RPG / 冒險', 'RPG / Adventure'),
    focus: L('主線不卡死、角色能成長、經濟不出現負數;存讀檔與中斷復原是這類遊戲最常見的進度遺失來源。', 'No stuck main line, the character can progress, no negative currency; save / load and interruption recovery are the usual sources of lost progress in this genre.'),
    criteria: [
      { ...PROGRESSION, id: 'AC-RP01' },
      { ...NO_NEGATIVE, id: 'AC-RP02' },
      {
        id: 'AC-RP03', level: 'should', basis: 'ai_evaluation', advisory: true,
        title: L('角色有成長', 'The character progresses'),
        requirement: L('測試期間經驗值或等級至少增加一次', 'EXP or level increases at least once during the test'),
        check: { kind: 'metric', metric: 'exp_increase_events', op: '>=', value: 1 },
        needs: [{ metric: 'ai_action_count', min: 20 }],
        onFail: 'test_execution',
      },
    ],
    categories: { required: ['M10'], notApplicable: ['M15'] },
  },
  {
    genres: ['action', 'platformer', 'shooter', 'fighting'],
    label: L('動作 / 平台跳躍', 'Action / Platformer'),
    focus: L('關卡能推進、核心操作不被阻斷;操作手感(輸入延遲、掉幀)直接影響可玩性,效能數據要一起看。', 'Stages can be advanced and core controls are never blocked; feel (input latency, dropped frames) directly affects playability, so read it together with performance data.'),
    criteria: [
      { ...PROGRESSION, id: 'AC-AC01' },
      { ...CORE_LOOP, id: 'AC-AC02' },
    ],
    categories: { required: ['M03', 'M12'], notApplicable: ['M04', 'M15'] },
  },
  {
    genres: ['casual', 'hyper_casual', 'puzzle'],
    label: L('休閒 / 益智', 'Casual / Puzzle'),
    focus: L('核心玩法一路可玩、分數或關卡有進展;廣告與彈窗不得阻斷遊玩。', 'The core loop stays playable and score or level progresses; ads and pop-ups must not block play.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-CU01' },
      { ...PROGRESSION, id: 'AC-CU02', level: 'should' },
      {
        id: 'AC-CU03', level: 'should', basis: 'deterministic',
        title: L('廣告不阻斷遊玩', 'Ads do not block play'),
        requirement: L('廣告模組沒有已確認的遊戲缺陷(關不掉、卡住、黑畫面)', 'No confirmed game defect in the ad module (cannot close, stuck, black screen)'),
        check: { kind: 'findings', categories: [], modules: ['ads'] },
        needs: [{ metric: 'ai_action_count', min: 1 }],
      },
    ],
    categories: { required: ['M03', 'M13'], notApplicable: ['M04', 'M15'] },
  },
  {
    genres: ['card', 'board'],
    label: L('卡牌 / 棋盤', 'Card / Board'),
    focus: L('對局能正常進行到結算、規則判定一致;有貨幣的遊戲不得出現負數。', 'Matches run through to settlement with consistent rule judgement; games with a currency must never go negative.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-CB01' },
      { ...NO_NEGATIVE, id: 'AC-CB02' },
      advance('AC-CB03', 'turns_played', L('對局有進行', 'A match was played'), L('測試期間至少完成一個回合', 'At least one turn is completed during the test')),
      advance('AC-CB04', 'turns', L('對局有進行', 'A match was played'), L('測試期間至少完成一個回合', 'At least one turn is completed during the test')),
    ],
    categories: { required: ['M03'], notApplicable: ['M15'] },
  },
  {
    genres: ['racing', 'sports'],
    label: L('賽車 / 運動', 'Racing / Sports'),
    focus: L('比賽能從開始進行到結果畫面、核心操作不被阻斷;操作手感與掉幀直接影響可玩性。', 'A race or match runs from start to result and core controls are never blocked; feel and dropped frames directly affect playability.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-RS01' },
      { ...PROGRESSION, id: 'AC-RS02' },
      advance('AC-RS03', 'laps', L('至少完成一圈', 'At least one lap completed'), L('測試期間至少跑完一圈', 'At least one lap is completed during the test')),
    ],
    categories: { required: ['M03', 'M12'], notApplicable: ['M04', 'M15'] },
  },
  {
    genres: ['rhythm'],
    label: L('音樂節奏', 'Rhythm'),
    focus: L('歌曲能從選曲玩到結算、判定與音畫同步;音訊延遲會直接造成誤判,效能與音訊數據要一起看。', 'A song can be played from selection to result with consistent timing and A/V sync; audio latency directly causes misjudged notes, so read performance and audio data together.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-RH01' },
      advance('AC-RH02', 'score_max', L('有取得分數', 'A score was earned'), L('測試期間至少完成一段遊玩並取得分數', 'At least one play is completed with a score')),
    ],
    categories: { required: ['M03', 'M08', 'M12'], notApplicable: ['M04', 'M15'] },
  },
  {
    genres: ['roguelike', 'survivor', 'tower_defense'],
    label: L('Roguelike / 割草 / 塔防', 'Roguelike / Survivor / Tower defense'),
    focus: L('一輪遊玩能從開始推進到下一層 / 下一波、不卡死;難度曲線與數值成長由客戶規格判定,AI 不自行假設。', 'A run can advance to the next floor / wave without getting stuck; the difficulty curve and stat growth are judged against the customer\'s spec, never assumed by the AI.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-RG01' },
      { ...PROGRESSION, id: 'AC-RG02' },
      advance('AC-RG03', 'max_floor', L('有推進到新的一層', 'Reached a new floor'), L('測試期間至少推進一層', 'At least one floor is cleared during the test')),
      advance('AC-RG04', 'max_wave', L('有推進到新的一波', 'Reached a new wave'), L('測試期間至少撐過一波', 'At least one wave is survived during the test')),
    ],
    categories: { required: ['M03', 'M12'], notApplicable: ['M15'] },
  },
  {
    genres: ['moba', 'battle_royale'],
    label: L('MOBA / 大逃殺', 'MOBA / Battle royale'),
    focus: L('配對、進場、對戰到結算整段要能走完;連線品質與斷線重連是這類遊戲的核心,多人同步問題只能在真實對局裡看到。', 'Matchmaking, loading in, the fight and the result must all complete; connection quality and reconnect are core here, and multiplayer sync issues only show up in real matches.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-MB01' },
      {
        id: 'AC-MB02', level: 'must', basis: 'deterministic',
        title: L('連線與斷線重連正常', 'Connection and reconnect work'),
        requirement: L('沒有已確認的網路 / 連線類遊戲缺陷(配對失敗、斷線無法回到對局)', 'No confirmed network / connection game defect (matchmaking fails, cannot rejoin the match)'),
        check: { kind: 'findings', categories: ['network'], modules: ['matchmaking'] },
        needs: [{ metric: 'ai_action_count', min: 1 }],
      },
    ],
    categories: { required: ['M06', 'M09'], notApplicable: ['M15'] },
  },
  {
    genres: ['sandbox', 'survival'],
    label: L('沙盒 / 生存', 'Sandbox / Survival'),
    focus: L('世界能自由探索與建造、角色狀態不異常、資源不出現負數;存檔遺失是這類遊戲最嚴重的問題。', 'The world can be explored and built freely, character status stays sane and resources never go negative; losing a save is the worst failure in this genre.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-SB01' },
      { ...NO_NEGATIVE, id: 'AC-SB02' },
    ],
    categories: { required: ['M10'], notApplicable: ['M15'] },
  },
  {
    genres: ['idle', 'strategy', 'simulation'],
    label: L('放置 / 策略 / 模擬經營', 'Idle / Strategy / Simulation'),
    focus: L('經濟數值不得出現負數、產出能持續累積;離線收益與長時間掛機的數值正確性,需要長時模式才看得到。', 'Economy values must never go negative and output keeps accumulating; offline income and long-idle correctness only show up in long-run mode.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-ID01' },
      { ...NO_NEGATIVE, id: 'AC-ID02' },
      advance('AC-ID03', 'rate_max', L('有產出', 'Output is produced'), L('測試期間讀到大於 0 的產出速率', 'A production rate above 0 is read during the test')),
    ],
    categories: { required: ['M04', 'M10'], notApplicable: ['M15'] },
  },
  {
    genres: ['educational'],
    label: L('教育', 'Educational'),
    focus: L('課程與題目能正常作答與判分;內容正確性(答案、解說)需要教材規格,AI 不判定內容對錯。', 'Lessons and questions can be answered and scored; content correctness (answers, explanations) needs the curriculum spec — the AI does not judge it.'),
    criteria: [
      { ...CORE_LOOP, id: 'AC-ED01' },
      { ...PROGRESSION, id: 'AC-ED02' },
    ],
    categories: { required: ['M03', 'M08'], notApplicable: ['M04', 'M15'] },
  },
];

/** 涵蓋度提醒:這個指標 ≥ 1 = 有走到 / 有進展(advisory,不影響結論)。 */
function advance(id: string, metric: string, title: L10n, requirement: L10n): GenreCriterionDef {
  return {
    id, level: 'should', basis: 'ai_evaluation', advisory: true, title, requirement,
    check: { kind: 'metric', metric, op: '>=', value: 1 },
    needs: [{ metric: 'ai_action_count', min: 10 }],
    onFail: 'test_execution',
  };
}

/** 這次的類型對到哪些驗收組(依類型順序;同一組只出現一次)。 */
export function genreAcceptanceSets(genres: string[]): GenreAcceptanceSet[] {
  const out: GenreAcceptanceSet[] = [];
  for (const g of genres) {
    const s = GENRE_ACCEPTANCE.find((x) => x.genres.includes(g));
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** 測項分類在這次類型組合下的適用性(T07 用)。required 優先於 notApplicable。 */
export function categoryApplicability(genres: string[]): Map<string, 'required' | 'not_applicable'> {
  const m = new Map<string, 'required' | 'not_applicable'>();
  const sets = genreAcceptanceSets(genres);
  for (const s of sets) for (const c of s.categories?.notApplicable ?? []) m.set(c, 'not_applicable');
  // 任何一個類型認為必測,就不能因為另一個類型說不適用而略過(例:動作 + 博弈混合)。
  for (const s of sets) for (const c of s.categories?.required ?? []) m.set(c, 'required');
  return m;
}

export interface GenreEvalContext {
  genres: string[];
  /** 這次有追蹤(沒被取消、也存在於類型樣板)的指標 id。 */
  tracked: Set<string>;
  /** 類型樣板定義了的指標 id(取消追蹤之前)。不在這裡 = 這個類型沒有這項,靜默不列。 */
  defined?: Set<string>;
  mval: (id: string) => number | null;
  thresholds: Record<string, number>;
  values: Record<string, number>;
  findings: Finding[];
  modules: ModuleResult[];
  rtpTask: boolean;
}

export interface GenreFocus {
  version: string;
  /** 套用到的類型驗收組;空 = 這個類型尚未定義專屬驗收。 */
  sets: Array<{ label: L10n; focus: L10n; criteria: string[] }>;
  /** 沒有專屬驗收定義的類型(報告上要寫明,不能讓人以為驗過了)。 */
  undefinedGenres: string[];
  /** 因指標取消追蹤而不列的項目。 */
  skipped: Array<{ id: string; title: L10n; reason: L10n }>;
}

function cmp(a: number, op: CompareOp, b: number): boolean {
  switch (op) {
    case '>': return a > b;
    case '>=': return a >= b;
    case '<': return a < b;
    case '<=': return a <= b;
    case '==': return a === b;
    case '!=': return a !== b;
  }
}
const OP_TEXT: Record<CompareOp, string> = { '>': '>', '>=': '≥', '<': '<', '<=': '≤', '==': '=', '!=': '≠' };

/** 依類型產生驗收項目(已判定)。 */
export function buildGenreCriteria(ctx: GenreEvalContext): { criteria: AcceptanceCriterion[]; focus: GenreFocus } {
  const sets = genreAcceptanceSets(ctx.genres);
  const covered = new Set(sets.flatMap((s) => s.genres));
  const criteria: AcceptanceCriterion[] = [];
  const skipped: GenreFocus['skipped'] = [];
  const focusSets: GenreFocus['sets'] = [];
  const seenIds = new Set<string>();

  for (const set of sets) {
    const ids: string[] = [];
    for (const d of set.criteria) {
      if (seenIds.has(d.id)) continue;
      if (d.skipWhenRtpTask && ctx.rtpTask) continue;
      const metricsUsed = [
        ...(d.check.kind === 'metric' ? [d.check.metric] : []),
        ...(d.needs ?? []).flatMap((n) => ('metric' in n ? [n.metric] : [])),
      ];
      // 這個類型根本沒有這項指標(同一組裡不同類型的指標不同,例如卡牌用 turns_played、棋盤用 turns):直接不列。
      if (ctx.defined && metricsUsed.some((m) => !ctx.defined!.has(m))) continue;
      const untracked = metricsUsed.filter((m) => !ctx.tracked.has(m));
      if (untracked.length) {
        skipped.push({ id: d.id, title: d.title, reason: L(`依賴的指標未追蹤(${untracked.join('、')})`, `Depends on untracked metrics (${untracked.join(', ')})`) });
        continue;
      }
      seenIds.add(d.id);
      ids.push(d.id);
      criteria.push(evaluate(d, ctx));
    }
    focusSets.push({ label: set.label, focus: set.focus, criteria: ids });
  }
  return {
    criteria,
    focus: {
      version: GENRE_ACCEPTANCE_VERSION,
      sets: focusSets,
      undefinedGenres: ctx.genres.filter((g) => !covered.has(g) && g !== 'other'),
      skipped,
    },
  };
}

function evaluate(d: GenreCriterionDef, ctx: GenreEvalContext): AcceptanceCriterion {
  const base = {
    id: d.id,
    group: 'genre' as const,
    level: d.level,
    title: d.title,
    requirement: d.requirement,
    basis: d.basis,
    evidenceSteps: [] as number[],
    relatedFindings: [] as string[],
    sources: [{ kind: 'engine' as const, ref: `genre:${ctx.genres.join('+')}` }],
    ...(d.advisory ? { advisory: true } : {}),
  };

  // 1) 規格值與「有沒有走到」的前提。
  for (const n of d.needs ?? []) {
    if ('spec' in n || 'anySpec' in n) {
      const keys = 'spec' in n ? [n.spec] : n.anySpec;
      if (!keys.some((k) => typeof ctx.values[k] === 'number')) {
        return {
          ...base,
          result: 'not_evaluable',
          attribution: 'data',
          notExercised: true,
          actual: L('知識庫沒有提供規格值', 'The knowledge base provides no spec value'),
          note: L(`需在知識庫報告規格填寫「${n.label.zh}」才能判定;沒填時不判通過也不判失敗。`, `Fill in "${n.label.en}" in the knowledge-base report spec to evaluate this; until then it is neither passed nor failed.`),
        };
      }
    } else {
      const v = ctx.mval(n.metric);
      if (v === null || v < n.min) {
        return {
          ...base,
          result: 'not_evaluable',
          notExercised: true,
          actual: L('本次未涵蓋', 'Not covered in this run'),
          note: L('本次執行沒有走到這個區域(例如沒有轉任何一局 / 沒有讀到相關數值),列出供參考,不影響結論。', 'This run did not reach this area (e.g. no spins played / no relevant values read); listed for reference, it does not affect the verdict.'),
        };
      }
    }
  }

  // 2) 判定。
  const c = d.check;
  if (c.kind === 'metric') {
    const actual = ctx.mval(c.metric);
    const th = typeof c.value === 'number' ? c.value : ctx.thresholds[c.value.threshold];
    const thText = th === undefined ? '—' : `${OP_TEXT[c.op]} ${th}`;
    if (actual === null || th === undefined) {
      return {
        ...base,
        threshold: L(thText, thText),
        result: 'not_evaluable',
        attribution: 'data',
        actual: L('數值無法計算', 'Value could not be computed'),
        note: L('相關數值沒有讀到或無法計算,不判通過。', 'The related values were not read or cannot be computed, so this is not passed.'),
      };
    }
    const ok = cmp(actual, c.op, th);
    const related = ok ? [] : ctx.findings.filter((f) => f.classification === 'GAME_FAILURE' && f.category === 'economy');
    return {
      ...base,
      threshold: L(thText, thText),
      actual: L(String(actual), String(actual)),
      result: ok ? 'pass' : 'fail',
      ...(ok ? {} : { attribution: d.onFail ?? 'game' }),
      relatedFindings: related.map((f) => f.id),
      evidenceSteps: related.flatMap((f) => [f.firstStep, f.lastStep]).filter((x): x is number => typeof x === 'number'),
    };
  }
  if (c.kind === 'findings') {
    const hits = ctx.findings.filter(
      (f) => f.classification === 'GAME_FAILURE' && (c.categories.includes(f.category) || (!!f.module && (c.modules ?? []).includes(f.module))),
    );
    return {
      ...base,
      threshold: L('0 個', '0'),
      actual: L(hits.length ? `${hits.length} 個:${hits.map((f) => f.title.zh).join('、')}` : '0 個', hits.length ? `${hits.length}: ${hits.map((f) => f.title.en).join(', ')}` : '0'),
      result: hits.length ? 'fail' : 'pass',
      ...(hits.length ? { attribution: d.onFail ?? 'game' } : {}),
      relatedFindings: hits.map((f) => f.id),
      evidenceSteps: hits.flatMap((f) => [f.firstStep, f.lastStep]).filter((x): x is number => typeof x === 'number'),
    };
  }
  const visited = ctx.modules.filter((m) => c.modules.includes(m.id) && m.steps > 0);
  return {
    ...base,
    threshold: L(`至少走到 ${c.modules.join(' / ')} 其中之一`, `At least one of ${c.modules.join(' / ')}`),
    actual: L(visited.length ? `走到:${visited.map((m) => m.label.zh).join('、')}` : '都沒有走到', visited.length ? `Exercised: ${visited.map((m) => m.label.en).join(', ')}` : 'None exercised'),
    result: visited.length ? 'pass' : 'fail',
    ...(visited.length ? {} : { attribution: d.onFail ?? 'test_execution' }),
  };
}
