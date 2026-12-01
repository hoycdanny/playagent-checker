/**
 * 單價表(Req 7.3/7.4)—— 把 token 數換算成 Billable Spend 的唯一權威來源。
 * 口徑:Bedrock on-demand、global 端點,每百萬 token 美元價(input / output / 快取寫入 / 快取讀取)。
 * Anthropic 模型的 geo 前綴(us./eu./apac./jp./au.)為 global 的 1.10 倍;其他供應商的 geo
 * inference profile 與基礎價相同(見 resolvePrice)。
 *
 * 2026-10 依 Cost Explorer 實際帳單(us-east-2,USAGE_TYPE 金額 ÷ 用量)校正:
 *  - 非 Anthropic 的 us. profile(Kimi K3、Nova、Pixtral、Llama 4)帳單 = 基礎價,沒有 ×1.1。
 *  - Opus 4.5/4.7/4.8/5 實收 $5/$25(舊表 $15/$75 高估 3 倍);Opus 5.5 $4;Sonnet 5 $2/$10。
 *  - Kimi K3 等模型 Bedrock 會自動快取 prompt:快取寫入 = 1.25× input、快取讀取 = 0.1× input。
 *    這兩項 token 不算在 Converse 的 inputTokens 內,沒計入就會嚴重低估(實測 Kimi K3 帳單
 *    85% 是快取寫入)。
 */
export interface ModelPrice {
  /** 每百萬 input token 美元 */
  inputPerM: number;
  /** 每百萬 output token 美元 */
  outputPerM: number;
  /** 每百萬「寫入 prompt 快取」token 美元(未填 = 1.25 × input)。 */
  cacheWritePerM?: number;
  /** 每百萬「讀取 prompt 快取」token 美元(未填 = 0.1 × input)。 */
  cacheReadPerM?: number;
  /** 是否為估算價(報告標「估算」)。對過官方價目表的價格不標。 */
  estimated?: boolean;
  /**
   * 非 Anthropic 模型的官方 Global 價(本表的價格是區域 / 美國跨區價,比 Global 貴)。
   * Anthropic 的 Global 價就是本表的基礎價,不必填。用於介面標示「區域價,Global 為 …」。
   */
  globalPrice?: { inputPerM: number; outputPerM: number };
  /**
   * geo 前綴(us. 等)是否加收 10%。預設:Anthropic 加、其他不加。
   * 較舊的 Anthropic 模型(Sonnet 4、Opus 4.1、Claude 3 Haiku)官方價目表上 geo 與 Global 同價,設 false。
   */
  geoPremium?: boolean;
  /** 促銷價失效日(過期後改標準價),ISO 日期 */
  promoUntil?: string;
  /** 促銷失效後的標準價 */
  standardAfterPromo?: { inputPerM: number; outputPerM: number };
}

/**
 * 以「去前綴」的基礎 modelId 為鍵。geo 前綴在 resolvePrice 處理。
 * 2026-12-01 全表逐筆對過 AWS Price List API(us-west-2、On-demand、standard tier;Price List 還沒有
 * 資料的 Kimi K3.1 / GLM 5.3 用官方 model card / 定價頁),所以除了 UI-TARS(按 GPU 時數計費)
 * 以外都不標 estimated。實際計費仍以 AWS 帳單為準。
 * 要更新價格:重抓官方價 → 更新 infra/test/fixtures/bedrock-prices-us-west-2.json →
 * 改此表到 infra/test/pricing-snapshot.test.ts 通過。
 * 此表為 Model Catalog 的定價前提(catalog ⊆ 此表)。
 */
const TABLE: Record<string, ModelPrice> = {
  // --- Anthropic Claude(Global 價;us. 前綴的 geo 價 = ×1.1,見 resolvePrice)---
  // 2026-11-18 逐筆對過 AWS Price List(us-west-2 on-demand standard),見 infra/test/pricing-official.test.ts。
  'anthropic.claude-sonnet-4-5-20250929-v1:0': { inputPerM: 3, outputPerM: 15 },
  'anthropic.claude-sonnet-4-6': { inputPerM: 3, outputPerM: 15 },
  // 舊模型:官方 geo 與 Global 同價(沒有 +10%)。
  'anthropic.claude-sonnet-4-20250514-v1:0': { inputPerM: 3, outputPerM: 15, geoPremium: false },
  'anthropic.claude-sonnet-5': { inputPerM: 2, outputPerM: 10 },
  'anthropic.claude-opus-4-1-20250805-v1:0': { inputPerM: 15, outputPerM: 75, geoPremium: false },
  'anthropic.claude-opus-4-5-20251101-v1:0': { inputPerM: 5, outputPerM: 25 },
  'anthropic.claude-opus-4-6-v1': { inputPerM: 5, outputPerM: 25 },
  'anthropic.claude-opus-4-7': { inputPerM: 5, outputPerM: 25 },
  'anthropic.claude-opus-4-8': { inputPerM: 5, outputPerM: 25 },
  'anthropic.claude-opus-5': { inputPerM: 5, outputPerM: 25 },
  // 快取讀取官方 $0.20(= input 的 5%,不是預設的 10%)。
  'anthropic.claude-opus-5-5': { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2 },
  'anthropic.claude-haiku-4-5-20251001-v1:0': { inputPerM: 1, outputPerM: 5 },
  'anthropic.claude-3-haiku-20240307-v1:0': { inputPerM: 0.25, outputPerM: 1.25, geoPremium: false },
  // 舊表寫 $1/$5,官方是 $10/$50(低估 10 倍)。Fable 5.1 的快取讀取官方 $0.25。
  'anthropic.claude-fable-5': { inputPerM: 10, outputPerM: 50 },
  'anthropic.claude-fable-5-1': { inputPerM: 10, outputPerM: 50, cacheReadPerM: 0.25 },
  // 2026-12-01 新上架(Price List us-west-2;Global 價,us. = ×1.1)。
  // Sonnet 5.5 快取讀取 = input 的 5%;Fable 5.2 = 2.5%;Haiku 5.5 = 預設 10%。
  'anthropic.claude-sonnet-5-5': { inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1 },
  'anthropic.claude-haiku-5-5': { inputPerM: 0.1, outputPerM: 0.5 },
  'anthropic.claude-fable-5-2': { inputPerM: 8, outputPerM: 40, cacheReadPerM: 0.2 },
  // --- 其餘供應商(AWS Pricing API us-east-2 抓價,標估算)---
  'qwen.qwen3-235b-a22b-2507-v1:0': { inputPerM: 0.22, outputPerM: 0.88 },
  'moonshotai.kimi-k2.5': { inputPerM: 0.6, outputPerM: 3.0 },
  'openai.gpt-oss-120b-1:0': { inputPerM: 0.15, outputPerM: 0.6 },
  'qwen.qwen3-next-80b-a3b': { inputPerM: 0.14, outputPerM: 1.2 },
  // 帳單實收:input 3.3 / output 16.5 / 快取寫入 4.125 / 快取讀取 0.33(us. profile 沒有另加 ×1.1)。
  'moonshotai.kimi-k3': { inputPerM: 3.3, outputPerM: 16.5, globalPrice: { inputPerM: 3, outputPerM: 15 } },
  'deepseek.v3.2': { inputPerM: 0.62, outputPerM: 1.85 },
  'nvidia.nemotron-nano-3-30b': { inputPerM: 0.06, outputPerM: 0.24 },
  'minimax.minimax-m2': { inputPerM: 0.3, outputPerM: 1.2 },
  'zai.glm-4.7-flash': { inputPerM: 0.07, outputPerM: 0.4 },
  // Nova:快取寫入官方 $0、快取讀取 = input 的 25%(不是預設的 1.25× / 10%)。
  'amazon.nova-pro-v1:0': { inputPerM: 0.8, outputPerM: 3.2, cacheWritePerM: 0, cacheReadPerM: 0.2 },
  'minimax.minimax-m2.5': { inputPerM: 0.3, outputPerM: 1.2 },
  'google.gemma-3-12b-it': { inputPerM: 0.09, outputPerM: 0.29 },
  'moonshot.kimi-k2-thinking': { inputPerM: 0.6, outputPerM: 2.5 },
  'mistral.mistral-large-3-675b-instruct': { inputPerM: 0.5, outputPerM: 1.5 },
  'mistral.devstral-2-123b': { inputPerM: 0.4, outputPerM: 2.0 },
  'minimax.minimax-m2.1': { inputPerM: 0.3, outputPerM: 1.2 },
  'nvidia.nemotron-super-3-120b': { inputPerM: 0.15, outputPerM: 0.65 },
  'qwen.qwen3-32b-v1:0': { inputPerM: 0.15, outputPerM: 0.6 },
  'mistral.ministral-3-14b-instruct': { inputPerM: 0.2, outputPerM: 0.2 },
  'zai.glm-5': { inputPerM: 1.0, outputPerM: 3.2 },
  'openai.gpt-oss-20b-1:0': { inputPerM: 0.07, outputPerM: 0.3 },
  'google.gemma-3-4b-it': { inputPerM: 0.04, outputPerM: 0.08 },
  'openai.gpt-oss-safeguard-120b': { inputPerM: 0.15, outputPerM: 0.6 },
  'google.gemma-3-27b-it': { inputPerM: 0.23, outputPerM: 0.38 },
  'qwen.qwen3-vl-235b-a22b': { inputPerM: 0.53, outputPerM: 2.66 },
  // UI-TARS 自建 SageMaker endpoint:成本是「每小時 GPU 常駐費」(g6e.xlarge ~US$1.86/hr),
  // 非 per-token。token 價設 0 以滿足 catalog 可定價不變式;實際成本由 endpoint 開機時數計,另行掌握。
  'uitars': { inputPerM: 0, outputPerM: 0, estimated: true },
  'zai.glm-4.7': { inputPerM: 0.6, outputPerM: 2.2 },
  'writer.palmyra-vision-7b': { inputPerM: 0.15, outputPerM: 0.6 },
  'qwen.qwen3-coder-480b-a35b-v1:0': { inputPerM: 0.45, outputPerM: 1.8 },
  'deepseek.v3-v1:0': { inputPerM: 0.58, outputPerM: 1.68 },
  'mistral.ministral-3-3b-instruct': { inputPerM: 0.1, outputPerM: 0.1 },
  'qwen.qwen3-coder-30b-a3b-v1:0': { inputPerM: 0.15, outputPerM: 0.6 },
  'openai.gpt-oss-safeguard-20b': { inputPerM: 0.07, outputPerM: 0.2 },
  'amazon.nova-lite-v1:0': { inputPerM: 0.06, outputPerM: 0.24, cacheWritePerM: 0, cacheReadPerM: 0.015 },
  'amazon.nova-micro-v1:0': { inputPerM: 0.035, outputPerM: 0.14, cacheWritePerM: 0, cacheReadPerM: 0.00875 },
  // OpenAI GPT(Bedrock 上架,多模態可看圖):官方 model card 公告價(商業區域短內容 In-Region/Geo 標準層,已內含 +10%)。
  // 註:GPT-6 Luna 僅 bedrock-mantle、不支援 bedrock-runtime Converse,本平台用不到,故不定價(維持隱藏)。
  'openai.gpt-5.6-luna': { inputPerM: 0.22, outputPerM: 1.32, globalPrice: { inputPerM: 0.2, outputPerM: 1.2 } },
  'openai.gpt-5.6-terra': { inputPerM: 2.2, outputPerM: 13.2, globalPrice: { inputPerM: 2, outputPerM: 12 } },
  'openai.gpt-5.6-sol': { inputPerM: 4.4, outputPerM: 22, globalPrice: { inputPerM: 4, outputPerM: 20 } },
  'openai.gpt-6-sol': { inputPerM: 2.2, outputPerM: 11, globalPrice: { inputPerM: 2, outputPerM: 10 } },
  'openai.gpt-6-astra': { inputPerM: 11, outputPerM: 55, globalPrice: { inputPerM: 10, outputPerM: 50 } },
  // 2026-12-01 新上架(Price List us-west-2 標準層;us. profile 用 Converse 實呼通過)。
  // 先前註記「GPT-6 Luna 只有 bedrock-mantle」已過時:現在 us.openai.gpt-6-luna 可用 Converse。
  // GPT-6.1 / 6.2 的快取讀取 = input 的 5%;GPT-5.4 / 5.5 官方只列區域價。
  'openai.gpt-6-luna': { inputPerM: 0.11, outputPerM: 0.55, globalPrice: { inputPerM: 0.1, outputPerM: 0.5 } },
  'openai.gpt-6.1-sol': { inputPerM: 2.2, outputPerM: 11, cacheReadPerM: 0.11, globalPrice: { inputPerM: 2, outputPerM: 10 } },
  'openai.gpt-6.1-terra': { inputPerM: 1.1, outputPerM: 5.5, cacheReadPerM: 0.055, globalPrice: { inputPerM: 1, outputPerM: 5 } },
  'openai.gpt-6.2-sol': { inputPerM: 2.2, outputPerM: 11, cacheReadPerM: 0.11, globalPrice: { inputPerM: 2, outputPerM: 10 } },
  'openai.gpt-6.2-astra': { inputPerM: 8.8, outputPerM: 44, cacheReadPerM: 0.44, globalPrice: { inputPerM: 8, outputPerM: 40 } },
  'openai.gpt-5.4': { inputPerM: 2.75, outputPerM: 16.5 },
  'openai.gpt-5.5': { inputPerM: 5.5, outputPerM: 33 },
  // Kimi K3.1 Pro Highspeed(官方 model card,Price List 尚無資料):快取讀取 = input 的 5%。
  'moonshotai.kimi-k3.1': { inputPerM: 4.4, outputPerM: 22, cacheReadPerM: 0.22, globalPrice: { inputPerM: 4, outputPerM: 20 } },
  // GLM 5.3(官方定價頁,Price List 尚無資料):只能走 us. / global. profile。
  'zai.glm-5.3': { inputPerM: 1.848, outputPerM: 5.808, cacheReadPerM: 0.3432, globalPrice: { inputPerM: 1.68, outputPerM: 5.28 } },
  // xAI Grok(AWS Price List us-west-2 標準層;多模態可看圖)。
  // 快取讀取官方 $0.55(= input 的 25%)。
  'xai.grok-4.7': { inputPerM: 2.2, outputPerM: 6.6, cacheReadPerM: 0.55, globalPrice: { inputPerM: 2, outputPerM: 6 } },
  'xai.grok-4.6': { inputPerM: 2.2, outputPerM: 6.6, cacheReadPerM: 0.55, globalPrice: { inputPerM: 2, outputPerM: 6 } },
  // Amazon Nova 2 Lite(Price List;多模態、便宜)。快取寫入 $0、讀取 = input 的 25%。
  'amazon.nova-2-lite-v1:0': { inputPerM: 0.33, outputPerM: 2.75, cacheWritePerM: 0, cacheReadPerM: 0.0825, globalPrice: { inputPerM: 0.3, outputPerM: 2.5 } },
  // Mistral / Meta / NVIDIA(Price List us-west-2 標準層)。
  'mistral.magistral-small-2509': { inputPerM: 0.5, outputPerM: 1.5 },
  'mistral.ministral-3-8b-instruct': { inputPerM: 0.15, outputPerM: 0.15 },
  'mistral.mistral-7b-instruct-v0:2': { inputPerM: 0.15, outputPerM: 0.2 },
  'mistral.mistral-large-2402-v1:0': { inputPerM: 4, outputPerM: 12 },
  'mistral.mistral-large-2407-v1:0': { inputPerM: 2, outputPerM: 6 },
  'mistral.mixtral-8x7b-instruct-v0:1': { inputPerM: 0.45, outputPerM: 0.7 },
  'meta.llama3-70b-instruct-v1:0': { inputPerM: 2.65, outputPerM: 3.5 },
  'meta.llama3-8b-instruct-v1:0': { inputPerM: 0.3, outputPerM: 0.6 },
  'nvidia.nemotron-nano-12b-v2': { inputPerM: 0.2, outputPerM: 0.6 },
  'nvidia.nemotron-nano-9b-v2': { inputPerM: 0.06, outputPerM: 0.23 },
  'deepseek.r1-v1:0': { inputPerM: 1.35, outputPerM: 5.4 },
  'mistral.pixtral-large-2502-v1:0': { inputPerM: 2.0, outputPerM: 6.0 },
  'mistral.voxtral-mini-3b-2507': { inputPerM: 0.04, outputPerM: 0.04 },
  'mistral.voxtral-small-24b-2507': { inputPerM: 0.1, outputPerM: 0.3 },
  'writer.palmyra-x4-v1:0': { inputPerM: 2.5, outputPerM: 10 },
  'writer.palmyra-x5-v1:0': { inputPerM: 0.6, outputPerM: 6 },
  'meta.llama3-1-8b-instruct-v1:0:128k': { inputPerM: 0.22, outputPerM: 0.22 },
  'meta.llama3-1-8b-instruct-v1:0': { inputPerM: 0.22, outputPerM: 0.22 },
  'meta.llama3-1-70b-instruct-v1:0:128k': { inputPerM: 0.72, outputPerM: 0.72 },
  'meta.llama3-1-70b-instruct-v1:0': { inputPerM: 0.72, outputPerM: 0.72 },
  'meta.llama3-3-70b-instruct-v1:0': { inputPerM: 0.72, outputPerM: 0.72 },
  'meta.llama4-scout-17b-instruct-v1:0': { inputPerM: 0.17, outputPerM: 0.66 },
  'meta.llama4-maverick-17b-instruct-v1:0': { inputPerM: 0.24, outputPerM: 0.97 },
};

const GEO_PREFIXES = ['us.', 'eu.', 'apac.', 'jp.', 'au.'];
/** geo 前綴加價:帳單上只有 Anthropic 模型加收 10%;其他供應商的 geo profile = 基礎價。 */
const GEO_MULTIPLIER = 1.1;
const GEO_PREMIUM_PROVIDERS = ['anthropic.'];
const GLOBAL_PREFIX = 'global.';
/** 快取 token 預設倍率(相對 input 單價),Bedrock 各模型帳單一致。 */
const CACHE_WRITE_FACTOR = 1.25;
const CACHE_READ_FACTOR = 0.1;

export class PricingError extends Error {}

/** 一次(或累計)模型呼叫的 token 用量;快取欄位缺省為 0(舊紀錄沒有)。 */
export interface TokenUsage {
  input?: number;
  output?: number;
  /** 讀取 prompt 快取的 token(Converse usage.cacheReadInputTokens)。 */
  cacheRead?: number;
  /** 寫入 prompt 快取的 token(Converse usage.cacheWriteInputTokens)。 */
  cacheWrite?: number;
}

/** 去掉 geo/global 前綴,回傳 [基礎 id, 是否 geo]。 */
function stripPrefix(modelId: string): { base: string; isGeo: boolean } {
  for (const p of GEO_PREFIXES) {
    if (modelId.startsWith(p)) return { base: modelId.slice(p.length), isGeo: true };
  }
  if (modelId.startsWith(GLOBAL_PREFIX)) {
    return { base: modelId.slice(GLOBAL_PREFIX.length), isGeo: false };
  }
  return { base: modelId, isGeo: false };
}

/** 解析某 modelId 的當前有效單價(處理 geo 倍率與促銷過期);一定帶快取單價。 */
export function resolvePrice(modelId: string, now = new Date()): ModelPrice & { cacheWritePerM: number; cacheReadPerM: number } {
  const { base, isGeo } = stripPrefix(modelId);
  const entry = TABLE[base];
  if (!entry) {
    // Fail Closed(Req 7.3):查不到價 → 拋錯,由呼叫端拒絕執行或按保守上限。
    throw new PricingError(`單價表查無此模型:${modelId}`);
  }
  let input = entry.inputPerM;
  let output = entry.outputPerM;
  // 促銷過期切標準價
  if (entry.promoUntil && entry.standardAfterPromo && now > new Date(entry.promoUntil)) {
    input = entry.standardAfterPromo.inputPerM;
    output = entry.standardAfterPromo.outputPerM;
  }
  let cacheWrite = entry.cacheWritePerM ?? input * CACHE_WRITE_FACTOR;
  let cacheRead = entry.cacheReadPerM ?? input * CACHE_READ_FACTOR;
  const anthropicGeo = entry.geoPremium !== false && GEO_PREMIUM_PROVIDERS.some((p) => base.startsWith(p));
  // 官方 Global 價(比區域價便宜的那一欄);有這個值,介面就標「區域價」。
  let globalPrice: { inputPerM: number; outputPerM: number } | undefined;
  if (anthropicGeo) {
    globalPrice = { inputPerM: input, outputPerM: output };
    if (isGeo) {
      input *= GEO_MULTIPLIER;
      output *= GEO_MULTIPLIER;
      cacheWrite *= GEO_MULTIPLIER;
      cacheRead *= GEO_MULTIPLIER;
    }
  } else if (entry.globalPrice) {
    globalPrice = { ...entry.globalPrice };
    // 用 global. 前綴呼叫就按 Global 價計(快取依同比例);平台目前不這樣呼叫,但算錯就是收錯錢。
    if (modelId.startsWith(GLOBAL_PREFIX)) {
      const r = entry.globalPrice.inputPerM / entry.inputPerM;
      input = entry.globalPrice.inputPerM;
      output = entry.globalPrice.outputPerM;
      cacheWrite *= r;
      cacheRead *= r;
    }
  }
  const regional = Boolean(globalPrice) && !modelId.startsWith(GLOBAL_PREFIX) && (isGeo || !anthropicGeo);
  return {
    inputPerM: input,
    outputPerM: output,
    cacheWritePerM: cacheWrite,
    cacheReadPerM: cacheRead,
    ...(entry.estimated ? { estimated: true } : {}),
    // 只有「顯示的是區域價、而官方另有較便宜的 Global 價」時才帶,介面據此加註。
    ...(regional && globalPrice ? { globalPrice } : {}),
  };
}

/** 依用量(含快取 token)計算花費(美元)。 */
export function computeUsageSpend(modelId: string, usage: TokenUsage, now = new Date()): number {
  const p = resolvePrice(modelId, now);
  const n = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return (
    (n(usage.input) * p.inputPerM +
      n(usage.output) * p.outputPerM +
      n(usage.cacheWrite) * p.cacheWritePerM +
      n(usage.cacheRead) * p.cacheReadPerM) /
    1_000_000
  );
}

/** 計算一次模型呼叫的 Billable Spend(美元)。快取 token 請用 computeUsageSpend。 */
export function computeSpend(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  now = new Date(),
): number {
  return computeUsageSpend(modelId, { input: inputTokens, output: outputTokens }, now);
}

/** modelId 是否可定價(供下拉/啟動斷言:下拉可選必在單價表)。 */
export function isPriceable(modelId: string): boolean {
  try {
    resolvePrice(modelId);
    return true;
  } catch {
    return false;
  }
}

export interface BudgetGate {
  budgetUsd: number;
  spentUsd: number;
}

/** Budget 閘口(Req 7.1/7.2):達到閾值即停(在迭代頂部判定,接受略微超出)。 */
export function budgetExceeded(gate: BudgetGate): boolean {
  return gate.spentUsd >= gate.budgetUsd;
}
