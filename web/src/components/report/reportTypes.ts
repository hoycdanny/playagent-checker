/**
 * 結構化報告型別(對齊後端 infra/lambda/api/report/types.ts 的 StructuredReport)。
 * 前端只讀取、不計算;所有數字由後端報告引擎以程式從證據計算。
 */

export interface L10n {
  zh: string;
  en: string;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type FailureClass = 'GAME_FAILURE' | 'AI_TEST_FAILURE' | 'ENVIRONMENT' | 'NEEDS_TRIAGE';
export type OverallStatus = 'PASS' | 'PASS_WITH_RISK' | 'FAIL' | 'BLOCKED';
export type ReleaseReadiness = 'READY' | 'READY_WITH_RISK' | 'NOT_READY' | 'BLOCKED' | 'INSUFFICIENT_TESTING';

export interface MetricValue {
  id: string;
  label: L10n;
  unit: string;
  group: string;
  source: 'objective' | 'ai_evaluation';
  dimension?: string;
  value: number | null;
  status: 'ok' | 'not_collected';
  profile: string;
}

export interface ChartData {
  id: string;
  type: 'line' | 'bar' | 'donut';
  title: L10n;
  series: Array<{ name: L10n; points: Array<{ x: number | string; y: number }> }>;
  threshold?: number;
  xLabel?: L10n;
  yLabel?: L10n;
  profile: string;
}

export interface Finding {
  id: string;
  title: L10n;
  description: L10n;
  severity: Severity;
  category: string;
  classification: FailureClass;
  certainty: 'deterministic' | 'ai_evaluation';
  module?: string;
  gameState?: string;
  frequency: number;
  reproducibility: string;
  firstStep?: number;
  lastStep?: number;
  expected?: string;
  actual?: string;
  stepsToReproduce: string[];
  screenshotUrl?: string;
  annotatedUrl?: string;
  box?: [number, number, number, number];
  shotSize?: [number, number];
  aiConfidence?: number;
  suspectedCause?: L10n;
  suggestion?: L10n;
  relatedTestCase?: string;
  /** 人工覆寫紀錄。舊版後端沒有此欄位。 */
  override?: AppliedOverride;
}

/**
 * 缺陷的人工覆寫(測試人員回報誤判或調整嚴重性)。
 *
 * 覆寫是**另一種主張** —— 依據是人的判斷而不是執行證據。所以原判定永久
 * 保留在 original,介面必須並列顯示,不能只顯示覆寫後的值。
 */
export interface AppliedOverride {
  original: { classification: FailureClass; severity: Severity };
  dismissed: boolean;
  reason: string;
  by: string;
  at: string;
}

export type CheckResult = 'pass' | 'fail' | 'unclear' | 'skipped';

/** 判定明細的一列(後端 buildChecks 產出)。 */
export interface CheckItem {
  id: string;
  kind: 'step' | 'milestone';
  title?: L10n;
  step: number;
  afterStep?: number;
  module?: string;
  screen: string;
  action: string;
  expected: string;
  actual?: string;
  result: CheckResult;
  reason?: string;
  confidence?: number;
  effective?: boolean;
  relatedFinding?: string;
  basis: 'deterministic' | 'ai_evaluation';
  suggestion?: L10n;
}

export type RequirementResult = 'pass' | 'fail' | 'unclear' | 'not_tested';

/** 洞察快取後綴:zh = 繁中(舊檔名)、en,其餘用語系碼。 */
export type InsightsSuffix = 'zh' | 'en' | 'zh-Hans' | 'ja' | 'ko';
export type InsightsMap = Partial<Record<InsightsSuffix, ReportInsights>>;

export interface ReportInsights {
  schemaVersion: 1;
  generatedAt: string;
  model: string;
  lang: 'zh' | 'en' | 'zh-Hant' | 'zh-Hans' | 'ja' | 'ko';
  summary: L10n;
  rootCause: L10n;
  /** 需要注意的點:逐條針對算出來的數字(舊報告沒有這個欄位)。 */
  watchouts?: L10n[];
  requirements: Array<{ id: string; text: string; result: RequirementResult; evidenceSteps: number[]; reason: L10n; suggestion?: L10n }>;
  recommendations: Array<{ priority: 'P0' | 'P1' | 'P2'; owner: 'dev' | 'qa' | 'env'; text: L10n; relatedFindings: string[] }>;
  notes: Record<string, L10n>;
}

export interface EvidenceStep {
  index: number;
  at?: string;
  screen: string;
  thinking?: string;
  action: string;
  x?: number;
  y?: number;
  expect?: string;
  actual?: string;
  assertion?: 'pass' | 'fail' | 'unclear';
  effective?: boolean;
  confidence?: number;
  module?: string;
  mechanic?: string;
  obs?: Record<string, number | string | boolean>;
  /** 長時模式的連線段。 */
  segment?: number;
  /** 判定為讀錯、不計入指標的數值(原值 + 原因)。 */
  excludedObs?: Record<string, { value: number; reason: L10n }>;
  issue?: { category: string; severity: Severity; title: string };
  override?: string;
  parseFailed?: boolean;
  modelError?: boolean;
  foregroundLost?: boolean;
  perf?: {
    cpuPct?: number; memMB?: number; gfxMemMB?: number; gpuPct?: number; fps?: number; frames?: number; fpsSpanS?: number;
    frameHist?: Record<string, number>; batteryTempC?: number; cpuTempC?: number; gpuTempC?: number; skinTempC?: number; batteryMah?: number;
  };
  durationMs?: number;
  vlmMs?: number;
  screenshotUrl?: string;
  annotatedUrl?: string;
}

export interface RuleHit {
  ruleId: string;
  outcome: string;
  reason: L10n;
  metric: string;
  actual: number | null;
  threshold: number;
  op: string;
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

export interface CoverageItem {
  id: string;
  label: L10n;
  covered: boolean;
  steps: number;
  basis?: 'ai' | 'inferred';
}

/** 門檻來源:客戶核定(知識庫)或平台預設(顧問參考值)。 */
export type ThresholdOrigin = 'knowledge_base' | 'platform_default';

export interface ThresholdSource {
  key: string;
  value: number;
  origin: ThresholdOrigin;
  sources: string[];
  note: L10n;
}

/** 本次結果的適用邊界 —— 報告「不得主張」什麼。 */
export interface ClaimScope {
  /** 統計截止點。 */
  cutoff?: string;
  envelope: Array<{ id: string; label: L10n; value: string; observed: boolean }>;
  notVaried: Array<{ id: string; label: L10n; note: L10n }>;
  statements: L10n[];
}

export interface StructuredReport {
  schemaVersion: 1;
  header: {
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
    /** 執行時的測試案例版本號(不可變)。 */
    caseVersion?: string;
  };
  overallStatus: OverallStatus;
  statusReason: L10n;
  terminal: { state: string; message?: string; classification?: FailureClass };
  release: {
    readiness: ReleaseReadiness;
    hits: RuleHit[];
    thresholds: Record<string, number>;
    /** 每個門檻的來源(客戶核定 / 平台預設)。舊版後端沒有此欄位。 */
    thresholdSources?: ThresholdSource[];
    /** 人工覆寫的件數。只在真的有覆寫時才出現。 */
    overrides?: { total: number; dismissed: number; reclassified: number };
  };
  /** 本次結果的適用邊界。舊版後端沒有此欄位。 */
  claimScope?: ClaimScope;
  summaryLines: L10n[];
  counts: {
    totalChecks: number;
    executedChecks: number;
    passed: number;
    failed: number;
    /** 舊版後端沒有此欄位。 */
    unclear?: number;
    blocked: number;
    skipped: number;
    passRate: number | null;
    executionRate: number | null;
    defects: Record<Severity, number>;
  };
  metrics: MetricValue[];
  dashboard: Array<{ dimension: string; score: number | null; executed: boolean; findingCount: number; metrics: string[] }>;
  scope: Array<{
    id: string;
    selected: boolean;
    status: 'executed' | 'not_executed' | 'not_applicable';
    /** 沒有執行證據的理由。舊版後端沒有此欄位。 */
    reason?: L10n;
    /** 平台能否為此範疇收集證據;false = 任何一次執行都不會有。舊版後端沒有此欄位。 */
    detectable?: boolean;
  }>;
  coverage: {
    feature: CoverageItem[];
    mechanic: CoverageItem[];
    gameState: CoverageItem[];
    scenario: CoverageItem[];
    device: Array<{ label: L10n; value: string }>;
  };
  modules: Array<{
    id: string; label: L10n; checks: number; pass: number; fail: number; unclear: number;
    passRate: number | null; critical: number; high: number; avgDurationMs: number | null; steps: number;
  }>;
  mechanics: Array<{ id: string; label: L10n; tested: boolean; pass: number; fail: number; steps: number }>;
  testCase: {
    id: string; name: string; version?: string; category: string; module?: string; priority?: string; severity?: string;
    precondition?: string; input?: string; testSteps?: string; expectedResult?: string; actualResult?: string;
    result: OverallStatus; startTime?: string; endTime?: string; durationMs?: number; aiGenerated: boolean;
    aiConfidence?: number; agentModel?: string; vlmModel?: string; retryCount: number; recoveryCount: number;
  };
  /** 驗收標準判定(overallStatus 的來源)。舊版後端沒有此欄位。 */
  acceptance?: Acceptance;
  /** 舊版後端沒有此欄位。 */
  checks?: CheckItem[];
  findings: Finding[];
  aiFailures: Finding[];
  risks: Risk[];
  charts: ChartData[];
  sections: string[];
  profiles: Array<{ id: string; version: string; label: L10n }>;
  spec: { values: Record<string, number>; sources: string[] };
  evidence: EvidenceStep[];
  dataQuality?: {
    excluded: Array<{ step: number; key: string; value: number; reason: L10n; prev?: { step: number; value: number }; next?: { step: number; value: number } }>;
    betChanges: Array<{ step: number; prevStep: number; key: string; from: number; to: number }>;
  };
  /** 逐局盤面影片證據(slot-board-v1)。 */
  slotCapture?: SlotCaptureManifest;
  /** 交付文件規範投影(QA-DS)。舊版後端沒有此欄位。 */
  qaDocs?: QaDocumentSet;
  notes: L10n[];
}

// ───────── 交付文件規範(後端 report/qaDocs.ts)─────────

/** 交付文件的結果欄位只有四態;'NA' 印為 N/A。 */
export type QaItemResult = 'PASS' | 'FAIL' | 'BLOCK' | 'NA';
export type QaDefectGrade = 'A' | 'B' | 'C' | 'D';
export type QaDiscoveryGrade = 'E0' | 'E1' | 'E2' | 'E3';
export type QaDocGroup = 'planning' | 'execution' | 'defects' | 'closure' | 'specialty' | 'research' | 'training';
/** not_derivable = 本文件的輸入不是執行證據,必附原因。 */
export type QaDocCoverage = 'derived' | 'derived_with_gaps' | 'not_derivable';

export interface QaStatistic {
  id: 'item_coverage' | 'execution_pass_rate' | 'defect_fix_rate';
  label: L10n;
  formula: L10n;
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  basis: L10n;
  caveat: L10n;
}

export interface QaDocField {
  key: string;
  label: L10n;
  value: string;
}

export interface QaDocTable {
  id: string;
  title: L10n;
  columns: Array<{ key: string; label: L10n }>;
  rows: Array<Record<string, string>>;
  /** 無列或被截斷的原因。 */
  emptyReason?: L10n;
}

export interface QaDocument {
  code: string;
  title: L10n;
  group: QaDocGroup;
  coverage: QaDocCoverage;
  reason?: L10n;
  header: QaDocField[];
  tables: QaDocTable[];
  links: QaDocField[];
  unfilled: L10n[];
}

export interface QaDocumentSet {
  standard: string;
  generatedAt: string;
  internalStandard: string;
  resultLegend: Array<{ result: QaItemResult; label: string; definition: L10n }>;
  gradeLegend: Array<{ grade: QaDefectGrade; label: L10n; definition: L10n }>;
  discoveryLegend: Array<{ grade: QaDiscoveryGrade; definition: L10n }>;
  statistics: QaStatistic[];
  documents: QaDocument[];
  coverageSummary: Record<QaDocCoverage, number>;
  /**
   * 平台可執行範圍的統計(19 類測項分類)。舊版後端沒有此欄位。
   *
   * 刻意用結構化數字,而不是去讀 T07 表格的 level 欄:那一欄是本地化後的文字,
   * 靠比對字串分類會在換語系或改字時**靜默**算成 0,而不是報錯。
   */
  capability?: CapabilitySummary;
  notes: L10n[];
}

/** 平台可執行範圍的統計(後端 report/qaCapability.ts)。 */
export interface CapabilitySummary {
  automated: number;
  partial: number;
  not_supported: number;
  total: number;
  /** 一句話結論,避免只看三個數字就以為涵蓋率很高。 */
  note: L10n;
}

// ───────── 驗收標準(後端 report/acceptance.ts、rtpLedger.ts)─────────

export type AcLevel = 'must' | 'should';
export type AcResult = 'pass' | 'fail' | 'not_evaluable' | 'not_applicable';
export type AcAttribution = 'game' | 'test_execution' | 'environment' | 'ai_agent' | 'data';

export interface AcceptanceCriterion {
  id: string;
  group: string;
  level: AcLevel;
  title: L10n;
  requirement: L10n;
  threshold?: L10n;
  actual?: L10n;
  result: AcResult;
  attribution?: AcAttribution;
  basis: 'deterministic' | 'ai_evaluation';
  evidenceSteps: number[];
  relatedFindings: string[];
  sources: Array<{ kind: 'case' | 'standard' | 'engine'; ref: string; quote?: string }>;
  note?: L10n;
  /** 類型驗收項目本次沒走到(或缺規格):列出供參考,不影響結論。 */
  notExercised?: boolean;
  /** 涵蓋度提醒:照常判定,但不影響結論。 */
  advisory?: boolean;
  /** 測試腳本 dom: 項目的證據(執行端依選擇器直接操作 DOM,不是玩家操作)。 */
  dom?: { when: string; selector: string; html?: string; visible?: boolean; url?: string; frameUrl?: string; via?: 'script' | 'fill' };
}

/** PA-AS 1.1:這份報告套用的類型驗收重點。 */
export interface GenreFocus {
  version: string;
  sets: Array<{ label: L10n; focus: L10n; criteria: string[] }>;
  undefinedGenres: string[];
  skipped: Array<{ id: string; title: L10n; reason: L10n }>;
}

export interface LedgerPoint { step: number; value: number }

export interface RtpWindow {
  id: string;
  segment: number;
  bet: number;
  firstStep: number;
  lastStep: number;
  counterStart: LedgerPoint;
  counterEnd: LedgerPoint;
  spins: number;
  wagered: number;
  balanceStart: LedgerPoint;
  balanceEnd: LedgerPoint;
  balanceDelta: number;
  steps: number[];
}

export interface NonSlotCredit {
  id: string;
  steps: number[];
  screen: string;
  amount: number | null;
  basis: 'obs' | 'balance_diff' | 'ai_read' | 'none_seen' | 'unresolved';
  windowId?: string;
  quote?: string;
  note: L10n;
}

export interface RtpLedger {
  method: 'autospin_balance';
  windows: RtpWindow[];
  spins: number;
  wagered: number;
  balanceDelta: number;
  credits: NonSlotCredit[];
  creditsInWindow: number;
  unresolvedInWindow: number;
  rtpGross: number;
  rtpNet: number | null;
  derivedWin: number | null;
  stats: { sigma: number; sigmaSource: 'spec' | 'assumed'; ci95Pp: number | null; spinsFor1Pp: number; expectedRtp?: number; z?: number };
  formula: L10n;
}

export interface Acceptance {
  standard: string;
  verdict: OverallStatus;
  verdictReason: L10n;
  decidedBy: string[];
  criteria: AcceptanceCriterion[];
  rtp?: RtpLedger;
  references: Array<{ id: string; title: string; url: string; use: L10n }>;
  rules: L10n[];
  genreFocus?: GenreFocus;
}

// ───────── 逐局盤面影片證據(slot-board-v1)─────────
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
