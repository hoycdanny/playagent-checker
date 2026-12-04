import { isPriceable } from './pricing.js';

/** 三個 Seat(職責,非 provider)。 */
export type Seat = 'agent' | 'vlm' | 'subagent';

/** Channel(SDK+端點+認證組合),由 modelId 推導,非使用者選擇(Req 8.2)。
 *  sagemaker = 自建 SageMaker real-time endpoint(UI-TARS GUI grounding),非 Bedrock。 */
export type Channel = 'bedrock' | 'bedrock-converse' | 'openai' | 'sagemaker';

/** 座標系:千分制 vs 像素(以實測值寫入,Req 8.4)。 */
export type CoordSystem = 'norm1000' | 'pixel';

export interface CatalogEntry {
  modelId: string;
  displayName: string;
  channel: Channel;
  regions: string[];
  coordSystem: CoordSystem;
  /** 可坐哪些 Seat。 */
  seats: Seat[];
  /**
   * 有值 = 這個模型目前**叫不動**,原因寫在這裡(前端把選項反灰並顯示原因)。
   * 用途是把「選得到但執行時一定失敗」擋在送出之前 —— 這種失敗要等真機開機、裝好 App、
   * 第一次呼叫模型才會炸,代價是一次完整的執行時間與裝置費用。
   * 以 converse 實呼驗證後填寫(infra/scripts/check-model-ids.mjs --invoke)。
   */
  unavailable?: string;
}

/**
 * Model Catalog(Req 8.3)—— 下拉、客戶端建構、區域校驗共用的唯一權威。
 * 每個項目都必須在單價表查得到價(啟動斷言 assertCatalogPriceable 確保)。
 * 座標系為實測值(Req 8.4):Claude 系為像素;千分制模型須實測後標 norm1000。
 */
/**
 * Model Catalog 原始規格(modelId 去掉 us. 前綴前的清單由 list-foundation-models(us-east-2)實測而來)。
 * seats:有視覺(input 含 IMAGE)的模型才可坐 vlm(要看截圖判座標);純文字模型只坐 agent/subagent。
 * coordSystem:Anthropic Claude 系實測為像素;其餘供應商未逐一實測,暫標 norm1000(千分制)——
 *   若某模型座標系經實測為像素,改這裡即可。channel 一律由 modelId 推導(使用者不選)。
 * 每個 modelId 都必須在 pricing 表查得到價(unpriceableCatalogEntries 啟動斷言保證)。
 */
type CatalogSpec = Omit<CatalogEntry, 'channel'>;

const CATALOG_SPECS: CatalogSpec[] = [
  // --- Anthropic Claude(座標系實測=像素,list 價權威)---
  // 注意:modelId 一律寫「基礎 id(無 us. 前綴)」;正確前綴由 applyRegionPrefix 依供應商集中套用。
  // 2026-12-01 us-west-2 逐一實呼:Sonnet 4.5、Llama 3.1 / 3.3 / 4、DeepSeek R1 已轉 Legacy,
  // 本帳號回 ResourceNotFoundException(30 天內沒用過就收回存取),一併標 unavailable。
  { modelId: 'anthropic.claude-sonnet-4-5-20250929-v1:0', displayName: 'Claude Sonnet 4.5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'anthropic.claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  // 實呼回 ResourceNotFoundException:provider 標為 Legacy 且本帳號 30 天內沒用過 → 已拿不到存取。
  { modelId: 'anthropic.claude-sonnet-4-20250514-v1:0', displayName: 'Claude Sonnet 4', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'anthropic.claude-sonnet-5', displayName: 'Claude Sonnet 5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-opus-4-1-20250805-v1:0', displayName: 'Claude Opus 4.1', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'anthropic.claude-opus-4-5-20251101-v1:0', displayName: 'Claude Opus 4.5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-opus-4-6-v1', displayName: 'Claude Opus 4.6', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-opus-4-7', displayName: 'Claude Opus 4.7', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-opus-4-8', displayName: 'Claude Opus 4.8', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-opus-5', displayName: 'Claude Opus 5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-opus-5-5', displayName: 'Claude Opus 5.5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-haiku-4-5-20251001-v1:0', displayName: 'Claude Haiku 4.5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-3-haiku-20240307-v1:0', displayName: 'Claude 3 Haiku', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['subagent'], unavailable: 'End of life: this model version has been retired by AWS' },
  // 實呼回 ValidationException:這兩個模型不接受預設的 data retention 模式,
  // 需要帳號層開啟不保留資料(opt-out)才能呼叫;目前本帳號呼叫會直接失敗。
  { modelId: 'anthropic.claude-fable-5', displayName: 'Claude Fable 5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Requires a non-default data retention mode on the account' },
  { modelId: 'anthropic.claude-fable-5-1', displayName: 'Claude Fable 5.1', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Requires a non-default data retention mode on the account' },
  // --- 視覺模型(可坐 vlm/agent/subagent;座標系未實測,標 norm1000)---
  { modelId: 'amazon.nova-pro-v1:0', displayName: 'Nova Pro', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'amazon.nova-lite-v1:0', displayName: 'Nova Lite', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'meta.llama4-scout-17b-instruct-v1:0', displayName: 'Llama 4 Scout 17B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'meta.llama4-maverick-17b-instruct-v1:0', displayName: 'Llama 4 Maverick 17B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'qwen.qwen3-vl-235b-a22b', displayName: 'Qwen3 VL 235B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  // UI-TARS-1.5-7B:專為 GUI grounding 微調,部署在 SageMaker(非 Bedrock)。座標=smart-resize 幀絕對像素。
  // 只坐 vlm(定位);channel=sagemaker,engine 依 vlmModel==='uitars' 把 endpoint 名傳給 runner。
  { modelId: 'uitars', displayName: 'ByteDance-Seed/UI-TARS-1.5-7B(SageMaker · 定位專用)', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['vlm'] },
  { modelId: 'mistral.pixtral-large-2502-v1:0', displayName: 'Pixtral Large 25.02', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'google.gemma-3-27b-it', displayName: 'Gemma 3 27B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'google.gemma-3-12b-it', displayName: 'Gemma 3 12B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'google.gemma-3-4b-it', displayName: 'Gemma 3 4B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['vlm', 'subagent'] },
  { modelId: 'moonshotai.kimi-k2.5', displayName: 'Kimi K2.5', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  // Kimi K3:實測在 smart-resize 幀回「絕對像素」座標、點位命中 10/10,屬 pixel(非供應商預設的 norm1000)。
  { modelId: 'moonshotai.kimi-k3', displayName: 'Kimi K3', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'mistral.mistral-large-3-675b-instruct', displayName: 'Mistral Large 3', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'mistral.ministral-3-14b-instruct', displayName: 'Ministral 14B 3.0', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'mistral.ministral-3-3b-instruct', displayName: 'Ministral 3B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['vlm', 'subagent'] },
  { modelId: 'writer.palmyra-vision-7b', displayName: 'Palmyra Vision 7B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['vlm', 'subagent'] },
  // --- 純文字模型(只坐 agent/subagent,不看畫面)---
  { modelId: 'qwen.qwen3-235b-a22b-2507-v1:0', displayName: 'Qwen3 235B A22B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'qwen.qwen3-next-80b-a3b', displayName: 'Qwen3 Next 80B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'qwen.qwen3-32b-v1:0', displayName: 'Qwen3 32B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'qwen.qwen3-coder-480b-a35b-v1:0', displayName: 'Qwen3 Coder 480B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'qwen.qwen3-coder-30b-a3b-v1:0', displayName: 'Qwen3 Coder 30B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'] },
  { modelId: 'deepseek.v3.2', displayName: 'DeepSeek V3.2', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'deepseek.v3-v1:0', displayName: 'DeepSeek V3.1', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'deepseek.r1-v1:0', displayName: 'DeepSeek R1', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'minimax.minimax-m2', displayName: 'MiniMax M2', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'minimax.minimax-m2.1', displayName: 'MiniMax M2.1', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'minimax.minimax-m2.5', displayName: 'MiniMax M2.5', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'moonshot.kimi-k2-thinking', displayName: 'Kimi K2 Thinking', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'zai.glm-5', displayName: 'GLM 5', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'zai.glm-4.7', displayName: 'GLM 4.7', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'zai.glm-4.7-flash', displayName: 'GLM 4.7 Flash', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'] },
  { modelId: 'openai.gpt-oss-120b-1:0', displayName: 'gpt-oss-120b', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'openai.gpt-oss-20b-1:0', displayName: 'gpt-oss-20b', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'] },
  { modelId: 'openai.gpt-oss-safeguard-120b', displayName: 'gpt-oss Safeguard 120B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'openai.gpt-oss-safeguard-20b', displayName: 'gpt-oss Safeguard 20B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'] },
  { modelId: 'nvidia.nemotron-super-3-120b', displayName: 'Nemotron 3 Super 120B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'nvidia.nemotron-nano-3-30b', displayName: 'Nemotron Nano 3 30B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'] },
  { modelId: 'mistral.devstral-2-123b', displayName: 'Devstral 2 123B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'] },
  { modelId: 'amazon.nova-micro-v1:0', displayName: 'Nova Micro', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'] },
  { modelId: 'meta.llama3-3-70b-instruct-v1:0', displayName: 'Llama 3.3 70B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'meta.llama3-1-70b-instruct-v1:0', displayName: 'Llama 3.1 70B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },
  { modelId: 'meta.llama3-1-8b-instruct-v1:0', displayName: 'Llama 3.1 8B', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'], unavailable: 'Legacy model: access revoked for accounts with no usage in the last 30 days' },

  // --- 2026-12 新上架(2026-12-04 us-west-2 逐一實呼:視覺決策、決策 Agent(含 cachePoint 退路)、座標測試)---
  // 座標系依實測:在 1600x900 截圖上要紅方塊中心,回絕對像素且誤差 < 10 px 的標 pixel;
  // 其餘標 norm1000(用 0~1000 提示詞再測一次)。Grok / Nova 2 Lite / Magistral / Ministral 8B /
  // Nemotron Nano 12B 兩種座標都不準(誤差 50~400),仍可坐 vlm,但不建議當「分析畫面」。
  { modelId: 'anthropic.claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-haiku-5-5', displayName: 'Claude Haiku 5.5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'anthropic.claude-fable-5-2', displayName: 'Claude Fable 5.2', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Requires a non-default data retention mode on the account' },
  { modelId: 'openai.gpt-5.4', displayName: 'GPT-5.4', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-5.5', displayName: 'GPT-5.5', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-5.6-luna', displayName: 'GPT-5.6 Luna', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-5.6-terra', displayName: 'GPT-5.6 Terra', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-5.6-sol', displayName: 'GPT-5.6 Sol', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-6-luna', displayName: 'GPT-6 Luna', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-6-sol', displayName: 'GPT-6 Sol', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-6-astra', displayName: 'GPT-6 Astra', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-6.1-terra', displayName: 'GPT-6.1 Terra', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-6.1-sol', displayName: 'GPT-6.1 Sol', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-6.2-sol', displayName: 'GPT-6.2 Sol', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'openai.gpt-6.2-astra', displayName: 'GPT-6.2 Astra', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'xai.grok-4.6', displayName: 'Grok 4.6', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'xai.grok-4.7', displayName: 'Grok 4.7', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'amazon.nova-2-lite-v1:0', displayName: 'Nova 2 Lite', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  // 這兩個本帳號的跨區推論 tokens/分鐘配額是 0(Service Quotas),一呼叫就 ThrottlingException;
  // 要用得先申請提高配額(與 Kimi K3 同一種情況)。
  { modelId: 'moonshotai.kimi-k3.1', displayName: 'Kimi K3.1', regions: ['us-west-2'], coordSystem: 'pixel', seats: ['agent', 'vlm', 'subagent'], unavailable: 'Account quota is 0 tokens per minute for this model (request a Service Quotas increase)' },
  { modelId: 'zai.glm-5.3', displayName: 'GLM 5.3', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'subagent'], unavailable: 'Account quota is 0 tokens per minute for this model (request a Service Quotas increase)' },
  { modelId: 'mistral.magistral-small-2509', displayName: 'Magistral Small 1.2', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['agent', 'vlm', 'subagent'] },
  { modelId: 'mistral.ministral-3-8b-instruct', displayName: 'Ministral 8B 3.0', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['vlm', 'subagent'] },
  { modelId: 'nvidia.nemotron-nano-12b-v2', displayName: 'Nemotron Nano 12B v2 VL', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['vlm', 'subagent'] },
  { modelId: 'nvidia.nemotron-nano-9b-v2', displayName: 'Nemotron Nano 9B v2', regions: ['us-west-2'], coordSystem: 'norm1000', seats: ['subagent'] },
];

/**
 * 要不要加 `us.` 前綴,取決於**這個模型**在 Bedrock 上怎麼賣,不是看供應商:
 *  - `inferenceTypesSupported` 含 ON_DEMAND → 用原始 foundation-model id 直呼,加前綴會被拒。
 *  - 只有 INFERENCE_PROFILE → 必須用 `us.<id>` 跨區推論設定檔。
 * 兩種都猜錯都是同一個錯誤訊息:ValidationException: The provided model identifier is invalid.
 *
 * 以前這裡用「整個供應商」判斷,把 mistral / writer 全部加前綴。新一代 Mistral 3 / Ministral /
 * Palmyra Vision 是 ON_DEMAND 上架的,於是整組選了就一定失敗(job-mv4ogljf-t6izg9 就是這樣死的);
 * 反向的 deepseek.r1 是 profile-only 卻沒加前綴,一樣失敗。
 *
 * 下面的分類以 us-east-2 實際 API 回應為準(ListFoundationModels + ListInferenceProfiles,
 * 再以 converse 逐一實呼驗證,2026-10-12)。新增模型時請跑:
 *   node infra/scripts/check-model-ids.mjs
 * 它會比對目錄與 Bedrock 現況,把「加錯前綴/不存在/模態不符」列出來。
 */
const PREFIXED_PROVIDERS = new Set(['anthropic', 'amazon', 'meta']);
/**
 * 個別需要 `us.` 前綴的模型(同一 provider 內只有特定 model 走 inference profile)。
 *  - moonshotai.kimi-k3:profile-only,但同 provider 的 kimi-k2.5 是 on-demand。
 *  - mistral.pixtral-large / deepseek.r1:provider 內唯一 profile-only 的成員。
 */
const PREFIXED_MODELS = new Set([
  'moonshotai.kimi-k3',
  'moonshotai.kimi-k3.1',
  'mistral.pixtral-large-2502-v1:0',
  'deepseek.r1-v1:0',
  // 2026-12 新上架:全部只有 inference profile(us. / global.),gpt-oss 系列仍是 ON_DEMAND。
  'openai.gpt-5.4',
  'openai.gpt-5.5',
  'openai.gpt-5.6-luna',
  'openai.gpt-5.6-terra',
  'openai.gpt-5.6-sol',
  'openai.gpt-6-luna',
  'openai.gpt-6-sol',
  'openai.gpt-6-astra',
  'openai.gpt-6.1-terra',
  'openai.gpt-6.1-sol',
  'openai.gpt-6.2-sol',
  'openai.gpt-6.2-astra',
  'xai.grok-4.6',
  'xai.grok-4.7',
  'zai.glm-5.3',
]);
const REGION_PREFIX = 'us.';

/** 去掉任何 geo/global 前綴,回傳基礎 id(供推供應商/單價鍵)。 */
function stripRegionPrefix(modelId: string): string {
  return modelId.replace(/^(us|eu|apac|jp|au|global)\./, '');
}

/** 依供應商/模型套用正確前綴(實測規則):該加的加 us.,不該加的維持原始 id。 */
function applyRegionPrefix(baseId: string): string {
  const provider = baseId.split('.')[0] ?? '';
  if (PREFIXED_PROVIDERS.has(provider) || PREFIXED_MODELS.has(baseId)) {
    return `${REGION_PREFIX}${baseId}`;
  }
  return baseId;
}

// CATALOG_SPECS 的 modelId 一律以「基礎 id(無前綴)」撰寫;此處集中套用正確前綴,
// 成為對外唯一權威的可呼叫 id。避免逐條手寫前綴出錯。
export const CATALOG: CatalogEntry[] = CATALOG_SPECS.map((s) => {
  const modelId = applyRegionPrefix(s.modelId);
  return { ...s, modelId, channel: channelFromModelId(modelId) };
});

/** 由 modelId 推導 Channel(Req 8.2)—— 使用者不選 Channel。 */
export function channelFromModelId(modelId: string): Channel {
  const base = stripRegionPrefix(modelId);
  if (base === 'uitars') return 'sagemaker'; // 自建 SageMaker endpoint,非 Bedrock
  if (base.startsWith('anthropic.')) return 'bedrock';
  if (base.startsWith('openai.')) return 'openai';
  // Nova / Qwen / Llama / DeepSeek 等走 Converse
  return 'bedrock-converse';
}

/**
 * 預設座標系推斷(供「掃描到但不在靜態目錄」的模型與 engine fallback 共用):
 * Anthropic Claude 與 Kimi K3、UI-TARS 實測為像素;其餘(Nova / Qwen / Gemma / GPT / Grok…)
 * 母語為千分制(0~1000)。靜態目錄若有該模型,一律以目錄的實測值為準(此函式只在查無目錄時用)。
 */
export function defaultCoordSystem(modelId: string): CoordSystem {
  const base = stripRegionPrefix(modelId);
  if (base === 'uitars') return 'pixel';
  if (base.startsWith('anthropic.')) return 'pixel';
  if (base === 'moonshotai.kimi-k3') return 'pixel';
  return 'norm1000';
}

/** 某 Seat 可選的模型(下拉清單來源)。 */
export function modelsForSeat(seat: Seat): CatalogEntry[] {
  return CATALOG.filter((e) => e.seats.includes(seat));
}

export function findEntry(modelId: string): CatalogEntry | undefined {
  return CATALOG.find((e) => e.modelId === modelId);
}

/**
 * 啟動斷言(Req 8.3 邊界不變式):下拉可選的每個模型都必須在單價表查得到價,
 * 否則「下拉選得到、執行時 Fail Closed 跑不起來」。回傳不可定價的 modelId 清單。
 */
export function unpriceableCatalogEntries(): string[] {
  return CATALOG.filter((e) => !isPriceable(e.modelId)).map((e) => e.modelId);
}
