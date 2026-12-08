/**
 * 測試報告引擎資料模型。
 *
 * 架構(對齊測試顧問規格):BaseReport + GenreProfile[] + MetricDefinition[] + ChartDefinition[]
 * + RiskRule[] + ReleaseRule[]。新增遊戲類型只要新增 GenreProfile(資料),不改引擎。
 *
 * 核心原則:
 * - 所有數字(成功率、Crash、RTP、延遲…)由程式從 Evidence 計算;LLM 只負責「觀察與描述」。
 * - Game Quality 與 AI Testing Quality 完全分開:Finding 必帶 classification,
 *   AI 點錯/解析失敗等屬 AI_TEST_FAILURE,不得算成遊戲缺陷。
 * - 沒收集到的指標回 null 並標示 not_collected,不得以 0 或猜測值充數。
 */

/** 雙語標籤(zh = 繁中;zh-Hans 前端回退 zh,ja/ko 回退 en)。 */
export interface L10n {
  zh: string;
  en: string;
}

export type QualityDimension =
  | 'functional'
  | 'gameplay'
  | 'performance'
  | 'visual'
  | 'audio'
  | 'ux'
  | 'compatibility'
  | 'localization'
  | 'network';

export type MetricUnit = '%' | 'ms' | 's' | 'count' | 'MB' | 'pp' | '/h' | '°C' | 'mAh' | 'mAh/h' | '' ;

/** objective = 確定性計算;ai_evaluation = 由 AI 觀察/標註彙總(需與確定性 Bug 區分)。 */
export type MetricSource = 'objective' | 'ai_evaluation';

export type MetricGroup =
  | 'summary'
  | 'ai_reliability'
  | 'performance'
  | 'stability'
  | 'coverage'
  | 'genre'
  | 'economy'
  | 'progression'
  | 'ux';

// ───────────────────────── Evidence ─────────────────────────

export type Assertion = 'pass' | 'fail' | 'unclear';

export type FindingCategory =
  | 'crash'
  | 'functional'
  | 'gameplay'
  | 'graphics'
  | 'animation'
  | 'audio'
  | 'ui'
  | 'ux'
  | 'performance'
  | 'network'
  | 'localization'
  | 'compatibility'
  | 'physics'
  | 'ai'
  | 'save_data'
  | 'economy';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

/** AI 在某一步回報的「畫面上看得到的遊戲缺陷」。 */
export interface ReportedIssue {
  category: FindingCategory;
  severity: Severity;
  title: string;
  /** 缺陷區域(該步截圖座標空間 [x1,y1,x2,y2]),可選。 */
  box?: [number, number, number, number];
}

/** runner 層介入動作(屬 AI 測試品質,不是遊戲品質)。 */
export type OverrideKind =
  | 'battle_move'
  | 'reject_done'
  | 'loading_wait'
  | 'stuck_wait'
  | 'stuck_escape'
  /** AI 往被障礙物擋住的方向重複推搖桿,runner 改向。 */
  | 'blocked_move';

/**
 * 一次效能取樣(runner agent/perfMonitor.mjs 以 adb shell 收集;舊版只有 cpuPct/memMB)。
 * fps/cpuPct/gpuPct 為「上次取樣到這次」的區間值;frameHist = 區間內 present-to-present 直方圖(ms → 幀數)。
 */
export interface PerfSample {
  cpuPct?: number;
  memMB?: number;
  gfxMemMB?: number;
  gpuPct?: number;
  fps?: number;
  frames?: number;
  fpsSpanS?: number;
  frameHist?: Record<string, number>;
  batteryTempC?: number;
  cpuTempC?: number;
  gpuTempC?: number;
  skinTempC?: number;
  /** 自測試開始累計的 App 估算耗電(mAh)。 */
  batteryMah?: number;
}

/** runner 寫在 report.json 的效能中繼資料。 */
export interface PerfMeta {
  source?: string;
  cores?: number;
  launch?: { at?: string; totalTimeMs?: number; state?: string };
  batteryCapacityMah?: number;
  batteryMah?: number;
}

/** 正規化後的一步 AI 執行證據(Observe → Reason → Action → Result → Assertion)。 */
export interface EvidenceStep {
  /**
   * 這一步是誰做的。'operator' = 測試人員接管時手動操作;未給 = AI。
   * 指標計算會把 operator 的步驟排除在「AI 表現」之外(見 metrics.ts 的 MetricContext)。
   */
  by?: 'ai' | 'operator';
  index: number;
  at?: string;
  /** Observed State(AI 標的畫面名)。 */
  screen: string;
  /** AI 回報的畫面種類 id(GAME_STATES 之一);與畫面名稱的語言無關。 */
  phase?: string;
  /** Reason。 */
  thinking?: string;
  action: string;
  x?: number;
  y?: number;
  /** 截圖座標空間(標註/框選用)。 */
  shotSize?: [number, number];
  /** Expected(AI 預期此動作造成的結果)。 */
  expect?: string;
  /** Actual(下一步觀察到的畫面)。 */
  actual?: string;
  /** Assertion(由下一步 AI 依新畫面判定 expect 是否達成)。 */
  assertion?: Assertion;
  /**
   * 動作後畫面是否有可見變化(確定性)。訊號為「落點附近 / 細粒度格子 / pHash」的聯集,
   * 見 report/engine.ts 的 effectiveSignal;畫面被系統遮黑的步驟為 undefined(無法判斷)。
   */
  effective?: boolean;
  /** AI 對本步判斷/座標的信心 0~1。 */
  confidence?: number;
  module?: string;
  mechanic?: string;
  /** 畫面上明確讀到的觀測值(依 GenreProfile.observe)。 */
  obs?: Record<string, number | string | boolean>;
  issue?: ReportedIssue;
  override?: OverrideKind;
  parseFailed?: boolean;
  modelError?: boolean;
  /** 本步開始前發現 App 不在前景(被拉回)。 */
  foregroundLost?: boolean;
  /** Appium queryAppState(1=未執行 → 疑似閃退;2/3=背景 → 跳到其他 App)。 */
  appState?: number;
  /** 上一步動作是否為 back(判斷前景遺失是 AI 誤操作還是疑似閃退)。 */
  prevAction?: string;
  perf?: PerfSample;
  /** 長時模式的連線段(換新 Device Farm 連線後 +1;遊戲重新安裝,段與段之間的數值不互相比較)。 */
  segment?: number;
  /** 被判定為讀錯、已從 obs 移除的數值(原值 + 判斷依據,可回溯)。 */
  excludedObs?: Record<string, { value: number; reason: L10n }>;
  /**
   * SPIN 迴圈:這一局的數字是不是在「盤面與數字列都確認靜止」之後讀的。
   * false = 等到逾時仍沒靜止下來,數字可能讀在派彩動畫途中,不納入餘額對帳。
   * undefined = 舊任務或不走 SPIN 迴圈的步驟(照舊納入)。
   */
  settled?: boolean;
  durationMs?: number;
  vlmMs?: number;
  screenshotKey?: string;
  annotatedKey?: string;
}

// ───────────────────────── Finding ─────────────────────────

export type FailureClass = 'GAME_FAILURE' | 'AI_TEST_FAILURE' | 'ENVIRONMENT' | 'NEEDS_TRIAGE';

/** deterministic = 程式規則判定;ai_evaluation = AI 觀察回報(需人工確認)。 */
export type Certainty = 'deterministic' | 'ai_evaluation';

export type Reproducibility = 'always' | 'frequent' | 'intermittent' | 'rare' | 'single' | 'unable';

export interface Finding {
  id: string;
  title: L10n;
  description: L10n;
  severity: Severity;
  category: FindingCategory;
  classification: FailureClass;
  certainty: Certainty;
  module?: string;
  gameState?: string;
  /** 本次執行中出現次數。 */
  frequency: number;
  reproducibility: Reproducibility;
  firstStep?: number;
  lastStep?: number;
  expected?: string;
  actual?: string;
  stepsToReproduce: string[];
  screenshotKey?: string;
  annotatedKey?: string;
  box?: [number, number, number, number];
  shotSize?: [number, number];
  aiConfidence?: number;
  suspectedCause?: L10n;
  /** 修正建議(程式規則依歸因/類別產生;AI 洞察可再補充更具體的建議)。 */
  suggestion?: L10n;
  relatedTestCase?: string;
  status: 'open';
  /** 人工覆寫紀錄;有值代表這一筆的分類或嚴重性被測試人員調整過。 */
  override?: AppliedOverride;
}

/**
 * 缺陷的人工覆寫 —— 測試人員回報誤判或調整嚴重性。
 *
 * 為什麼要有這個機制:AI 誤判一定會發生,不讓人修正會逼大家不信任整份報告。
 * 但覆寫是**另一種主張**,不是機器判定 —— 它的依據是人的判斷而不是執行證據。
 * 所以設計上有三條不可退讓的規則:
 *
 *   1. 原判定永久保留(original),覆寫只是疊上去,不是改寫。
 *   2. 必填理由與覆寫者,否則報告無法交代這個數字為什麼變了。
 *   3. 報告要明文標示「含人工覆寫」—— 讀者有權知道統計裡有人為調整。
 *
 * 覆寫會讓驗收判定自然重算(findings 餵給 acceptance / dashboard / 放行規則),
 * 這是刻意的:標為誤判的缺陷不應該繼續擋放行。但重算的結果仍會標明含覆寫。
 */
export interface FindingOverride {
  findingId: string;
  /** 標為誤判(不是實際缺陷)。與 classification / severity 互斥使用。 */
  dismissed?: boolean;
  /** 改判分類(例:NEEDS_TRIAGE → GAME_FAILURE 確認是缺陷)。 */
  classification?: FailureClass;
  /** 改判嚴重性。 */
  severity?: Severity;
  /** 必填:為什麼。報告會原文顯示,也是回寫應用記憶的依據。 */
  reason: string;
  /** 覆寫者(登入身分)。 */
  by: string;
  at: string;
}

/** 套用後掛在 Finding 上的覆寫資訊(原判定永久保留)。 */
export interface AppliedOverride {
  /** 覆寫前的機器判定 —— 永遠不會被刪掉。 */
  original: { classification: FailureClass; severity: Severity };
  dismissed: boolean;
  reason: string;
  by: string;
  at: string;
}

/**
 * 逐步檢查判定:AI 在第 step 步宣告了 expected,下一步看到新畫面後判定是否達成。
 * 報告「判定明細」表的每一列(通過/失敗/不確定)都可回溯到這裡。
 */
/** skipped = 有預期但沒有下一步可判定(例如最後一步)。 */
export type CheckResult = Assertion | 'skipped';

export interface CheckItem {
  id: string;
  /** step = AI 逐步預期判定;milestone = 程式依整體證據判定的里程碑(啟動/進入遊戲/目標完成…)。 */
  kind: 'step' | 'milestone';
  /** 里程碑名稱(kind=milestone)。 */
  title?: L10n;
  /** 執行動作的步驟(動作前截圖 = 此步;動作後截圖 = afterStep)。 */
  step: number;
  afterStep?: number;
  module?: string;
  screen: string;
  action: string;
  expected: string;
  /** 動作後觀察到的畫面。 */
  actual?: string;
  result: CheckResult;
  /** 判定依據:下一步 AI 看到新畫面時的推理。 */
  reason?: string;
  confidence?: number;
  /** 動作後畫面是否有可見變化(pHash,確定性)。 */
  effective?: boolean;
  relatedFinding?: string;
  /** 判定依據的確定性:deterministic = 程式規則;ai_evaluation = AI 看下一張截圖判定。 */
  basis: Certainty;
  suggestion?: L10n;
}

// ───────────────────────── Definitions(Profile 資料)─────────────────────────

export interface ModuleDef {
  id: string;
  label: L10n;
  /** 用來從畫面名推斷模組(舊報告無 module 標註時)。小寫比對。 */
  keywords: string[];
  /** 核心模組:此模組發生 GAME_FAILURE 阻斷 = Core Gameplay Block。 */
  core?: boolean;
}

export interface MechanicDef {
  id: string;
  label: L10n;
  keywords?: string[];
}

/** 要求 AI 每步從畫面讀取的觀測欄位(只填看得到的,不准猜)。 */
export interface ObserveDef {
  key: string;
  label: L10n;
  /** 給 AI 的簡短說明。 */
  hint: string;
  type: 'number' | 'string' | 'boolean';
}

/**
 * 指標計算方式(資料化,不寫死函式)。
 * builtin:引擎內建計算器 id;obs_*:對觀測欄位的通用聚合。
 */
export type MetricCalc =
  | { kind: 'builtin'; fn: string }
  | { kind: 'obs_max' | 'obs_min' | 'obs_last' | 'obs_delta' | 'obs_count' | 'obs_increase_count' | 'obs_sum'; key: string }
  | { kind: 'obs_true_count'; key: string }
  /** 不同值的個數(例如玩過幾種玩法:distinct game_kind)。字串與數字都算。 */
  | { kind: 'obs_distinct_count'; key: string }
  | { kind: 'spec'; key: string };

export interface MetricDefinition {
  id: string;
  label: L10n;
  unit: MetricUnit;
  group: MetricGroup;
  source: MetricSource;
  calc: MetricCalc;
  dimension?: QualityDimension;
  higherIsBetter?: boolean;
  description?: L10n;
}

export type ChartType = 'line' | 'bar' | 'donut';

export type ChartSource =
  | { kind: 'obs_timeline'; key: string }
  | { kind: 'builtin'; fn: string };

export interface ChartDefinition {
  id: string;
  type: ChartType;
  title: L10n;
  source: ChartSource;
  /** 參考線(如 Expected RTP)。可為固定值或 spec key。 */
  threshold?: number | { spec: string };
  priority: number;
  /** 出現條件:預設 has_data(資料不足不出圖)。 */
  condition?: 'has_data' | 'perf_available' | 'expected_rtp';
  xLabel?: L10n;
  yLabel?: L10n;
}

export type CompareOp = '>' | '>=' | '<' | '<=' | '==' | '!=';

/** 門檻值:固定數字或指向可由客戶覆寫的 threshold key。 */
export type ThresholdRef = number | { threshold: string };

export interface RiskRule {
  id: string;
  metric: string;
  op: CompareOp;
  value: ThresholdRef;
  level: Severity;
  title: L10n;
  impact: L10n;
  affected?: L10n;
}

export type ReleaseOutcome = 'NOT_READY' | 'INSUFFICIENT_TESTING' | 'READY_WITH_RISK';

export interface ReleaseRule {
  id: string;
  metric: string;
  op: CompareOp;
  value: ThresholdRef;
  outcome: ReleaseOutcome;
  reason: L10n;
}

/**
 * 類型參考區間 —— 「這個類型常見的範圍」,**不參與 pass / fail 判定**。
 *
 * 報告裡的數字有三種性質:
 *  ① 技術硬指標(crash / 餘額對帳 / 下注超限紅)—— 業界有共識,用 thresholds + riskRules /
 *     releaseRules 判定。
 *  ② 遊戲設計規格(標稱 RTP / 難度曲線)—— 只有客戶知道,放 specValues;沒填就「未提供規格,
 *     無法判定」,絕不可自行假設業界值判不合格。
 *  ③ 類型常見值(各玩法返還率 / 玩法覆蓋數)—— 有參考範圍但各遊戲差異很大。
 *
 * ReferenceBand 是③。它刻意**不進入報告引擎**:只在產生 AI 分析時被讀出來,附給模型寫進
 * 「需要注意的點」。這樣「判定」只會用客戶給的規格與技術硬指標,而參考區間是顧問意見 ——
 * 由結構(引擎根本看不到它)保證它不可能影響 pass / fail。
 */
export interface ReferenceBand {
  /** 對哪個指標。 */
  metric: string;
  /** 常見範圍(可只給一邊)。 */
  min?: number;
  max?: number;
  /** 樣本不足時連「參考」都不要提,避免用 20 局去談返還率。 */
  minSamples?: { metric: string; value: number };
  /** 這個區間的來源性質,會原文交給模型(必須說清楚「不是標準」)。 */
  note: L10n;
}

export type ReportSection = 'progression' | 'economy';

export type TestScopeId =
  | 'functional' | 'gameplay' | 'mechanics' | 'ui' | 'ux' | 'graphics' | 'animation' | 'audio'
  | 'performance' | 'compatibility' | 'network' | 'multiplayer' | 'localization' | 'save_load'
  | 'account' | 'economy' | 'payment' | 'ai_behavior' | 'physics' | 'controller' | 'level';

export interface GenreProfile {
  id: string;
  version: string;
  label: L10n;
  modules: ModuleDef[];
  mechanics: MechanicDef[];
  observe: ObserveDef[];
  metrics: MetricDefinition[];
  charts: ChartDefinition[];
  riskRules: RiskRule[];
  releaseRules: ReleaseRule[];
  sections: ReportSection[];
  /** 此類型「應納入」的測試範疇(其餘視為 Not Applicable,不得算 Fail)。 */
  scopes: TestScopeId[];
  /** 預設門檻(可被 KB report-spec 覆寫)。 */
  thresholds?: Record<string, number>;
  /** 類型參考區間:只給 AI 分析寫「需要注意的點」,不參與判定(見 ReferenceBand)。 */
  referenceBands?: ReferenceBand[];
  /** 此類型客戶應填寫的規格值(如 Slot 的 Expected RTP)。 */
  specValues?: SpecValueDef[];
}

/** 停用繼承自類型樣板的項目(以 id / key 指定)。 */
export interface SpecExclude {
  metrics?: string[];
  charts?: string[];
  riskRules?: string[];
  releaseRules?: string[];
  observe?: string[];
  modules?: string[];
  mechanics?: string[];
}

/** 知識庫宣告的報告規格(客戶可設定;結構化欄位或 ```playagent-report 區塊)。 */
export interface ReportSpec {
  /** 例:expectedRtp(%)。AI 不得自行假設,必須由此提供。 */
  values: Record<string, number>;
  thresholds: Record<string, number>;
  modules: ModuleDef[];
  observe: ObserveDef[];
  scopes: TestScopeId[];
  /** 停用的樣板項目。 */
  exclude: SpecExclude;
  /** 提供規格的知識庫 id(可追溯)。 */
  sources: string[];
}

/** 類型樣板宣告的「規格值」欄位(客戶填,例如 Expected RTP、最小/最大下注)。 */
export interface SpecValueDef {
  key: string;
  label: L10n;
  unit: string;
  hint: L10n;
}

/** 門檻說明(知識庫頁顯示預設值與意義)。 */
export interface ThresholdDef {
  key: string;
  label: L10n;
  unit: string;
}

// ───────────────────────── Output ─────────────────────────

export interface MetricValue {
  id: string;
  label: L10n;
  unit: MetricUnit;
  group: MetricGroup;
  source: MetricSource;
  dimension?: QualityDimension;
  value: number | null;
  status: 'ok' | 'not_collected';
  /** 來自哪個 profile(global/slot/...)。 */
  profile: string;
}

export interface ChartSeries {
  name: L10n;
  points: Array<{ x: number | string; y: number }>;
}

export interface ChartData {
  id: string;
  type: ChartType;
  title: L10n;
  series: ChartSeries[];
  threshold?: number;
  xLabel?: L10n;
  yLabel?: L10n;
  profile: string;
}

export type OverallStatus = 'PASS' | 'PASS_WITH_RISK' | 'FAIL' | 'BLOCKED';
export type ReleaseReadiness = 'READY' | 'READY_WITH_RISK' | 'NOT_READY' | 'BLOCKED' | 'INSUFFICIENT_TESTING';

export interface RuleHit {
  ruleId: string;
  outcome: ReleaseReadiness | Severity;
  reason: L10n;
  metric: string;
  actual: number | null;
  threshold: number;
  op: CompareOp;
}

export interface Risk {
  id: string;
  level: Severity;
  title: L10n;
  evidence: L10n;
  affected?: L10n;
  frequency?: number;
  impact: L10n;
  relatedSteps: number[];
  relatedFindings: string[];
}

export interface DimensionScore {
  dimension: QualityDimension;
  /** null = 本次未執行/未收集,不給分。 */
  score: number | null;
  executed: boolean;
  findingCount: number;
  metrics: string[];
}

export interface ScopeStatus {
  id: TestScopeId;
  selected: boolean;
  status: 'executed' | 'not_executed' | 'not_applicable';
  /** 沒有執行證據的理由(status !== 'executed' 時必填)。 */
  reason?: L10n;
  /**
   * 平台能否為此範疇收集證據。
   * false = 目前沒有對應偵測器,**任何一次執行都不會**有證據(工具限制,不是這次沒走到)。
   * 兩者都寫成「未測」會讓讀者高估覆蓋範圍,以為重測一次就能補上。
   */
  detectable: boolean;
}

/** 門檻來源:客戶核定(知識庫)或平台預設(顧問參考值)。 */
export type ThresholdOrigin = 'knowledge_base' | 'platform_default';

/**
 * 判定用到的門檻及其來源。
 *
 * 來源必須外顯:同一個數字,來自客戶核定規格還是平台預設,意義完全不同。
 * 平台預設是顧問參考值,不能當成客戶已核定的標準,也不能跨專案套用 ——
 * 歷史門檻往往來自不同專案、不同裝置分級與取樣條件。
 */
export interface ThresholdSource {
  key: string;
  value: number;
  origin: ThresholdOrigin;
  /** origin = knowledge_base 時,提供此門檻的知識庫 id。 */
  sources: string[];
  note: L10n;
}

/**
 * 本次結果的適用邊界 —— 報告「不得主張」什麼。
 *
 * 一次執行只覆蓋一個組合(一個版本、一台裝置、一組條件)。把結論讀成普遍成立
 * 是測試報告最常見的誤用,所以受測組合與未變動的維度都要明文列出,
 * 而不是留給讀者自己推斷。
 */
/**
 * 弱網條件的施加紀錄(runner 寫在 report.json)。
 *
 * 分三塊是刻意的:案例要求什麼、實際套了什麼、哪一項這個後端做不到。
 * 只有 ok 且該項目在 applied 裡,報告才可以主張「這個條件下驗過」。
 */
export interface NetworkConditionRecord {
  requested: Record<string, number | boolean> | null;
  applied: Record<string, number | boolean> | null;
  unsupported: Array<{ key: string; reason: string }>;
  ok: boolean;
  /**
   * 是否有獨立量測佐證,且量值確認條件真的生效。
   * 接受參數(CDP)或 tc 回傳 0 都不算 —— 要求 1000ms 卻量到 3ms 必須是 false。
   */
  verified: boolean;
  measuredRttMs?: number;
  /** 施加前的基準 RTT(ms),供讀者核對量測是否合理。 */
  baselineRttMs?: number;
  error?: string;
  summary: string | null;
}

/**
 * 音訊量測的彙整(runner 寫在 report.json)。
 *
 * 平台本來就收音訊(裝置錄影含聲音 → 每 0.1 秒 RMS;Windows 主機 → 每步音量峰值),
 * 但先前沒有送進報告,於是音訊範疇一直被標成「未擷取音訊軌」。那是低報。
 *
 * `verdict` 的三態是這份資料存在的理由:**量不到聲音不等於遊戲沒聲音**。
 * 擷取鏈未經驗證的整段無聲分不出是缺陷還是工具問題,必須是 unknown 而不是 silent ——
 * 把它當成「無音效」會憑空生出一個缺陷報告。
 */
export interface AudioEvidence {
  source: 'recording' | 'host_meter';
  /** 是否擷取到音訊軌(錄影路徑才有軌;主機音量表只有讀數)。 */
  trackCaptured: boolean;
  /** 擷取鏈是否確定可用;決定「整段無聲」能不能當結論。 */
  chainVerified: boolean;
  /** 量到聲音的時間(或步數)佔比。 */
  audibleRatio: number;
  verdict: 'audible' | 'silent' | 'unknown';
  /** verdict 為 unknown 時,說明為什麼不下結論。 */
  unknownReason?: string;
  thresholdDb?: number;
  durationSec?: number;
  audibleSec?: number;
  longestSilenceSec?: number;
  peakRmsDb?: number | null;
  segments?: number;
  stepsSampled?: number;
  stepsHeard?: number;
  peakLinear?: number;
}

export interface ClaimScope {
  /** 統計截止點:所有數字都是到這一刻為止的證據算出來的。 */
  cutoff?: string;
  /** 本次實際施加的網路條件(沒施加則為 null)。 */
  network?: NetworkConditionRecord | null;
  /** 實際受測組合;未觀測到的維度標 observed=false,不以空白帶過。 */
  envelope: Array<{ id: string; label: L10n; value: string; observed: boolean }>;
  /** 本次未變動的維度 → 不得就該維度做出主張。 */
  notVaried: Array<{ id: string; label: L10n; note: L10n }>;
  /** 適用範圍的明文陳述。 */
  statements: L10n[];
}

export interface CoverageItem {
  id: string;
  label: L10n;
  covered: boolean;
  steps: number;
  /** AI 標註(ai)或由畫面名關鍵字推斷(inferred)。 */
  basis?: 'ai' | 'inferred';
}

export interface ModuleResult {
  id: string;
  label: L10n;
  checks: number;
  pass: number;
  fail: number;
  unclear: number;
  passRate: number | null;
  critical: number;
  high: number;
  avgDurationMs: number | null;
  steps: number;
}

export interface MechanicResult {
  id: string;
  label: L10n;
  tested: boolean;
  pass: number;
  fail: number;
  steps: number;
}

export interface TestCaseDetail {
  id: string;
  name: string;
  /** 執行時的案例版本號。 */
  version?: string;
  category: string;
  module?: string;
  priority?: string;
  severity?: string;
  precondition?: string;
  input?: string;
  testSteps?: string;
  expectedResult?: string;
  actualResult?: string;
  result: OverallStatus;
  startTime?: string;
  endTime?: string;
  durationMs?: number;
  aiGenerated: boolean;
  aiConfidence?: number;
  agentModel?: string;
  vlmModel?: string;
  retryCount: number;
  recoveryCount: number;
}

export interface ReportHeader {
  reportId: string;
  gameName?: string;
  gameVersion?: string;
  buildNumber?: string;
  genre?: string;
  secondaryGenres: string[];
  platform?: string;
  operatingSystem?: string;
  device?: string;
  resolution?: string;
  testEnvironment?: string;
  serverRegion?: string;
  testStartTime?: string;
  testEndTime?: string;
  testDurationMs?: number;
  aiModelVersion?: string;
  agentModel?: string;
  testEngineVersion?: string;
  knowledgeBaseVersions: string[];
  testPlanVersion?: string;
  /** 執行時的測試案例版本號(不可變,YYYY-MMDD-HHmm-SSss)。 */
  caseVersion?: string;
}

export interface SlotCaptureSpin {
  sequence: number;
  session: number;
  kind: 'paid' | 'free' | 'unknown';
  modeReason?: string;
  startedAt: number;
  capturedAt: number;
  sourceSegment: string;
  sourceOffsetMs: number;
  busyMs: number;
  stableMs: number;
  confidence: number;
  boardKey: string;
  contextKey: string;
  status: 'captured' | 'capture_failed';
  error?: string;
  boardUrl?: string;
  contextUrl?: string;
}

export interface SlotCaptureManifest {
  schemaVersion: number;
  machineId: string;
  appVersion: string;
  state: string;
  capture: { fps: number; roi: { x: number; y: number; w: number; h: number }; grid: [number, number]; source: string };
  summary: { detectedSpins: number; paidSpins: number; freeSpins: number; unknownSpins: number; capturedBoards: number; captureFailures: number; segmentCount: number; gapCount: number; gapMs: number; analysisFailures: number };
  spins: SlotCaptureSpin[];
  gaps: Array<{ after: string; before: string; from: number; to: number; ms: number }>;
  segments: Array<{ name: string; session: number; startedAt: number; durationMs: number; frameCount: number; bytes: number }>;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface StructuredReport {
  schemaVersion: 1;
  header: ReportHeader;
  overallStatus: OverallStatus;
  statusReason: L10n;
  /** 驗收標準判定(overallStatus 的唯一來源;每個項目含要求來源、門檻、實際值與證據步驟)。 */
  acceptance: import('./acceptance.js').Acceptance;
  terminal: { state: string; message?: string; classification?: FailureClass };
  release: {
    readiness: ReleaseReadiness;
    hits: RuleHit[];
    thresholds: Record<string, number>;
    /** 每個門檻的來源(客戶核定 / 平台預設);判定可被覆核。 */
    thresholdSources: ThresholdSource[];
    /**
     * 人工覆寫的件數。只在真的有覆寫時才出現。
     *
     * 存在的理由是交代:覆寫會讓驗收判定重算(標為誤判的缺陷不再擋放行),
     * 所以讀者必須知道這份統計含人為調整,否則會把它當成純機器判定的結果。
     */
    overrides?: { total: number; dismissed: number; reclassified: number };
  };
  /** 本次結果的適用邊界(受測組合、未變動的維度、不得延伸的主張)。 */
  claimScope: ClaimScope;
  summaryLines: L10n[];
  counts: {
    totalChecks: number;
    executedChecks: number;
    passed: number;
    failed: number;
    unclear: number;
    blocked: number;
    skipped: number;
    passRate: number | null;
    executionRate: number | null;
    defects: Record<Severity, number>;
  };
  metrics: MetricValue[];
  dashboard: DimensionScore[];
  scope: ScopeStatus[];
  coverage: {
    feature: CoverageItem[];
    mechanic: CoverageItem[];
    gameState: CoverageItem[];
    scenario: CoverageItem[];
    device: Array<{ label: L10n; value: string }>;
  };
  modules: ModuleResult[];
  mechanics: MechanicResult[];
  testCase: TestCaseDetail;
  /** 逐步檢查判定(判定明細表)。 */
  checks: CheckItem[];
  findings: Finding[];
  /** AI 測試本身的失敗(不是遊戲缺陷)。 */
  aiFailures: Finding[];
  risks: Risk[];
  charts: ChartData[];
  sections: ReportSection[];
  profiles: Array<{ id: string; version: string; label: L10n }>;
  spec: { values: Record<string, number>; sources: string[] };
  /** 提交時取消勾選而沒有計算的類型專屬指標。沒有這個欄位 = 全部都有追蹤。 */
  untrackedMetrics?: Array<{ id: string; label: L10n }>;
  evidence: EvidenceStep[];
  /** 數據品質:排除的讀錯數值、投注額變更(每筆含步驟與前後值)。 */
  dataQuality?: import('./dataQuality.js').DataQuality;
  /** 逐局影片盤面擷取(有啟用 slot-board-v1 才有)。 */
  slotCapture?: SlotCaptureManifest;
  /**
   * 交付文件規範投影(QA-DS):把本報告重新表述成客戶要求的 19 類交付文件。
   * 不是第二次判定 —— 結論仍以 acceptance 為準;見 docs/design/qa-report-standard.md。
   */
  qaDocs?: import('./qaDocs.js').QaDocumentSet;
  notes: L10n[];
}

// ───────────────────────── AI 洞察(可選,LLM 產生)─────────────────────────

/** 需求驗證結果(案例步驟/預期逐條對應)。 */
export type RequirementResult = 'pass' | 'fail' | 'unclear' | 'not_tested';

export interface RequirementVerdict {
  id: string;
  /** 案例中的需求原文(一條步驟或一條預期)。 */
  text: string;
  result: RequirementResult;
  evidenceSteps: number[];
  reason: L10n;
  suggestion?: L10n;
}

export interface Recommendation {
  priority: 'P0' | 'P1' | 'P2';
  /** dev = 遊戲開發修正;qa = 測試案例/知識庫調整;env = 測試環境。 */
  owner: 'dev' | 'qa' | 'env';
  text: L10n;
  relatedFindings: string[];
}

/**
 * AI 洞察:LLM 根據「已由程式計算好的」結構化報告做歸納,不改任何數字。
 * 存 tenants/<t>/jobs/<id>/insights.json;使用者按鈕觸發產生。
 */
export interface ReportInsights {
  schemaVersion: 1;
  generatedAt: string;
  model: string;
  /** 產生時使用的語言(文字欄位 zh/en 內容相同,為單一語言)。 */
  lang: 'zh' | 'en' | 'zh-Hant' | 'zh-Hans' | 'ja' | 'ko';
  summary: L10n;
  rootCause: L10n;
  /**
   * 需要注意的點:針對「程式算出來的數字」逐條點出值得注意之處(每條須引用指標或門檻)。
   * 與 recommendations 的差別是這裡不談該怎麼修,只講「這個數字不尋常 / 樣本不足 / 與規格不符」。
   */
  watchouts: L10n[];
  requirements: RequirementVerdict[];
  recommendations: Recommendation[];
  /** 對個別缺陷/判定的更具體修正建議(key = Finding.id 或 CheckItem.id)。 */
  notes: Record<string, L10n>;
}
