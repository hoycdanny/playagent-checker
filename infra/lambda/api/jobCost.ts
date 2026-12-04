/**
 * 單一任務的費用明細(任務詳情「費用明細」、費用分析頁的逐任務金額都用它)。
 *
 * 資料來源(每一列都標明是哪一種):
 *  - metered  :AWS 自己的計量數字(Device Farm session 的計量裝置分鐘)。
 *  - measured :runner 實際量到的用量 × 官方單價(token 數、S3 請求次數、網路位元組)。
 *  - estimated:依啟動到結束的時間 × 官方時薪,或依文件大小推算(執行環境、知識庫掃描量)。
 * 單價:cost-plan.json(engine 在任務開始時從 runtimePricing.ts / pricing.ts 抄下來的那一份);
 * 舊任務沒有 cost-plan 時用目前的單價表並整列標 estimated。
 *
 * 平台共用的固定費用(NAT Gateway 時數、UI-TARS 常駐、知識庫向量儲存…)不在這裡 —— 見費用分析頁的
 * 「共用服務」欄。任務佔用的 S3 儲存是「保留期間每月持續計費」,另外列,不算進任務總額與預算。
 */
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { computeUsageSpend, isPriceable, type TokenUsage } from './pricing.js';
import { RUNTIME_PRICES, RUNTIME_PRICE_RETRIEVED } from './runtimePricing.js';
import { runtimeFor, type CostPlan, type RuntimePart } from '../engine/costPlan.js';
import type { DeviceSessionUsage } from './cost.js';

export type CostBasis = 'metered' | 'measured' | 'estimated';
export type CostCategory = 'model' | 'device' | 'runtime' | 'kb' | 'network' | 'requests';

export interface CostLine {
  id: string;
  category: CostCategory;
  label: { zh: string; en: string };
  /** 規格 / 計算明細(例:2 vCPU / 8 GB × 0.42 小時)。 */
  detail?: string;
  quantity: number;
  unit: string;
  /** 單價(美元 / unit);模型列為 null(四種 token 各有單價,見 detail)。 */
  unitUsd: number | null;
  usd: number;
  basis: CostBasis;
  usageType?: string;
  sourceUrl?: string;
}

export interface JobCostView {
  jobId: string;
  backend: string;
  /** 仍在執行(金額會繼續增加)。 */
  running: boolean;
  currency: 'USD';
  /** 任務總額(不含儲存月費)= 預算閘口計算的範圍。 */
  totalUsd: number;
  budgetUsd: number | null;
  budgetStopped: boolean;
  lines: CostLine[];
  storage: { bytes: number; objects: number; usdPerMonth: number; unitUsd: number; truncated: boolean };
  /** 有 cost-plan / usage(新任務)= 明細以實際量測為準;false = 舊任務,執行環境與網路為估算。 */
  measured: boolean;
  pricesRetrieved: string;
  updatedAt: string;
  notes: string[];
}

interface UsageFile {
  startedAt?: string;
  endedAt?: string;
  updatedAt?: string;
  tokensByModel?: Record<string, TokenUsage>;
  s3?: { puts?: number; putBytes?: number; gets?: number; getBytes?: number };
  net?: { rxBytes: number; txBytes: number; natBytes: number } | null;
  device?: { startedAt?: string; endedAt?: string; minutes?: number };
  budgetStopped?: boolean;
}

export interface JobCostInput {
  jobId: string;
  backend: string;
  state: string;
  createdAt?: string;
  statusUpdatedAt?: string;
  /** status.boot 的時間點(舊任務沒有 cost-plan 時估執行時間用)。 */
  bootTimes?: string[];
  plan: CostPlan | null;
  usage: UsageFile | null;
  /** report.json 的 tokensByModel(usage.json 沒有時用)。 */
  reportTokensByModel?: Record<string, TokenUsage> | null;
  /** Device Farm 計量分鐘(依 session 名稱歸屬到這個任務);null = 讀不到。 */
  deviceSessions?: DeviceSessionUsage[] | null;
  storage?: { bytes: number; objects: number; truncated: boolean };
  now?: Date;
}

const TERMINAL = new Set(['pass', 'fail', 'error', 'cancelled', 'budget_exceeded', 'dead']);
const GB = 1024 ** 3;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const t = (iso?: string) => { const v = Date.parse(iso ?? ''); return Number.isFinite(v) ? v : NaN; };
const fmtH = (h: number) => (h < 1 ? `${(h * 60).toFixed(1)} min` : `${h.toFixed(2)} h`);

export function computeJobCost(inp: JobCostInput): JobCostView {
  const now = (inp.now ?? new Date()).getTime();
  const running = !TERMINAL.has(inp.state);
  const lines: CostLine[] = [];
  const notes: string[] = [];
  const plan = inp.plan;
  const usage = inp.usage;

  // ── 模型(依實際呼叫的模型;含快取 token)──
  const tokens = usage?.tokensByModel && Object.keys(usage.tokensByModel).length ? usage.tokensByModel : (inp.reportTokensByModel ?? {});
  for (const [modelId, tk] of Object.entries(tokens)) {
    const p = plan?.modelPrices?.[modelId];
    let usd: number | null = null;
    if (p) {
      usd = ((tk.input ?? 0) * p.inputPerM + (tk.output ?? 0) * p.outputPerM + (tk.cacheWrite ?? 0) * p.cacheWritePerM + (tk.cacheRead ?? 0) * p.cacheReadPerM) / 1e6;
    } else if (isPriceable(modelId)) {
      usd = computeUsageSpend(modelId, tk);
    }
    const total = (tk.input ?? 0) + (tk.output ?? 0) + (tk.cacheWrite ?? 0) + (tk.cacheRead ?? 0);
    if (total === 0) continue;
    if (usd === null) notes.push(`model-unpriced:${modelId}`);
    lines.push({
      id: `model:${modelId}`,
      category: 'model',
      label: { zh: modelId, en: modelId },
      detail: `in ${tk.input ?? 0} · out ${tk.output ?? 0} · cache write ${tk.cacheWrite ?? 0} · cache read ${tk.cacheRead ?? 0}`,
      quantity: total,
      unit: 'tokens',
      unitUsd: null,
      usd: r6(usd ?? 0),
      basis: 'measured',
      sourceUrl: 'https://aws.amazon.com/bedrock/pricing/',
    });
  }

  // ── 執行環境時間 ──
  const end = (() => {
    const u = t(usage?.endedAt);
    if (Number.isFinite(u)) return u;
    if (!running) { const s = t(inp.statusUpdatedAt); if (Number.isFinite(s)) return s; }
    return now;
  })();
  let parts: Array<RuntimePart> = [];
  let start = NaN;
  let rtBasisNote = '';
  // 任務已結束、執行主機卻從沒開機(沒有 usage.json、也沒有任何開機時間點):例如 AWS 沒有可用的
  // GPU 主機(placementTimeout)、容器拉不到映像。主機沒分配到就不計費,執行環境不列金額。
  const neverStarted = Boolean(plan) && !usage && !running && !(inp.bootTimes ?? []).some((x) => Number.isFinite(t(x)));
  if (neverStarted) {
    notes.push('runtime-not-started');
  } else if (plan) {
    parts = plan.runtime.parts?.length ? plan.runtime.parts : [plan.runtime];
    start = t(plan.runtime.startedAt);
  } else {
    try { parts = runtimeFor(inp.backend).parts; } catch { parts = []; }
    const boots = (inp.bootTimes ?? []).map(t).filter(Number.isFinite);
    start = boots.length ? Math.min(...boots) : t(inp.createdAt);
    rtBasisNote = 'legacy';
    notes.push('legacy-runtime-estimate');
  }
  if (Number.isFinite(start) && end > start) {
    // Fargate / EC2 最低 1 分鐘。
    const hours = Math.max(end - start, 60_000) / 3_600_000;
    for (const [i, p] of parts.entries()) {
      lines.push({
        id: `runtime:${i}`,
        category: 'runtime',
        label: p.label,
        detail: `${p.spec} × ${fmtH(hours)}${rtBasisNote ? ' (legacy)' : ''}`,
        quantity: r6(hours),
        unit: 'hour',
        unitUsd: p.usdPerHour,
        usd: r6(hours * p.usdPerHour),
        basis: 'estimated',
        usageType: p.usageTypes.join(' + '),
        sourceUrl: p.kind === 'fargate' ? RUNTIME_PRICES.fargateVcpuHour.url : p.kind === 'ec2' ? 'https://aws.amazon.com/ec2/pricing/on-demand/' : RUNTIME_PRICES.gameliftStreamHour.gen6n_medium_win2022!.url,
      });
    }
  }

  // ── Device Farm 真機(AWS 計量分鐘優先)──
  if (inp.backend === 'devicefarm') {
    const sessions = (inp.deviceSessions ?? []).filter((s) => s.jobId === inp.jobId);
    const unit = plan?.device?.usdPerMinute ?? RUNTIME_PRICES.deviceFarmMinute.usd;
    const metered = sessions.reduce((s, x) => s + (x.meteredMinutes || 0), 0);
    let minutes: number | null = null;
    let basis: CostBasis = 'metered';
    if (metered > 0) {
      minutes = metered;
    } else if (usage?.device?.startedAt) {
      const ds = t(usage.device.startedAt);
      const de = Number.isFinite(t(usage.device.endedAt)) ? t(usage.device.endedAt) : end;
      minutes = usage.device.minutes ?? Math.ceil(Math.max(0, de - ds) / 60_000);
      basis = 'estimated';
      notes.push(running ? 'device-minutes-live' : 'device-minutes-pending');
    } else if (inp.deviceSessions === null) {
      notes.push('device-minutes-unavailable');
    }
    if (minutes !== null) {
      lines.push({
        id: 'device',
        category: 'device',
        label: { zh: 'Device Farm 真機', en: 'Device Farm real device' },
        detail: `${sessions.length || 1} session · ${minutes} min`,
        quantity: minutes,
        unit: 'device-minute',
        unitUsd: unit,
        usd: r6(minutes * unit),
        basis,
        usageType: RUNTIME_PRICES.deviceFarmMinute.usageType,
        sourceUrl: RUNTIME_PRICES.deviceFarmMinute.url,
      });
    }
  }

  // ── 知識庫查詢(任務開始時)──
  for (const q of plan?.kbQueries ?? []) {
    lines.push({
      id: `kb:${q.kbId}`,
      category: 'kb',
      label: { zh: `知識庫查詢:${q.name}`, en: `Knowledge-base query: ${q.name}` },
      detail: `Titan Embeddings V2 ≈${q.embedTokens} tokens + S3 Vectors 1 query (≈${(q.processedGb * 1024).toFixed(2)} MB scanned)`,
      quantity: 1,
      unit: 'query',
      unitUsd: r6(q.usd),
      usd: r6(q.usd),
      basis: 'estimated',
      usageType: `${RUNTIME_PRICES.titanEmbedV2Per1k.usageType} + ${RUNTIME_PRICES.s3VectorsQueryRequest.usageType}`,
      sourceUrl: RUNTIME_PRICES.s3VectorsQueryRequest.url,
    });
  }

  // ── 網路(經 NAT Gateway 的資料處理)──
  if (plan?.natThroughRunner !== false && inp.backend !== 'windows') {
    if (usage?.net) {
      const gb = usage.net.natBytes / GB;
      const unit = plan?.natUsdPerGb ?? RUNTIME_PRICES.natGb.usd;
      lines.push({
        id: 'network',
        category: 'network',
        label: { zh: '網路(NAT Gateway 資料處理)', en: 'Network (NAT Gateway data processing)' },
        detail: `${(gb * 1024).toFixed(1)} MB (excludes S3 via VPC endpoint)`,
        quantity: r6(gb),
        unit: 'GB',
        unitUsd: unit,
        usd: r6(gb * unit),
        basis: 'measured',
        usageType: RUNTIME_PRICES.natGb.usageType,
        sourceUrl: RUNTIME_PRICES.natGb.url,
      });
    } else if (usage) {
      notes.push('network-unmeasured');
    }
  }

  // ── S3 請求 ──
  if (usage?.s3) {
    const puts = usage.s3.puts ?? 0;
    const gets = usage.s3.gets ?? 0;
    const pu = plan?.s3PutUsd ?? RUNTIME_PRICES.s3PutRequest.usd;
    const gu = plan?.s3GetUsd ?? RUNTIME_PRICES.s3GetRequest.usd;
    if (puts > 0) {
      lines.push({
        id: 's3-put', category: 'requests',
        label: { zh: 'S3 寫入請求(截圖、影片、日誌)', en: 'S3 write requests (screenshots, video, logs)' },
        quantity: puts, unit: 'request', unitUsd: pu, usd: r6(puts * pu), basis: 'measured',
        usageType: RUNTIME_PRICES.s3PutRequest.usageType, sourceUrl: RUNTIME_PRICES.s3PutRequest.url,
      });
    }
    if (gets > 0) {
      lines.push({
        id: 's3-get', category: 'requests',
        label: { zh: 'S3 讀取請求', en: 'S3 read requests' },
        quantity: gets, unit: 'request', unitUsd: gu, usd: r6(gets * gu), basis: 'measured',
        usageType: RUNTIME_PRICES.s3GetRequest.usageType, sourceUrl: RUNTIME_PRICES.s3GetRequest.url,
      });
    }
  }

  const st = inp.storage ?? { bytes: 0, objects: 0, truncated: false };
  const storageUnit = RUNTIME_PRICES.s3StorageGbMonth.usd;
  const totalUsd = r6(lines.reduce((s, l) => s + l.usd, 0));
  return {
    jobId: inp.jobId,
    backend: inp.backend,
    running,
    currency: 'USD',
    totalUsd,
    budgetUsd: plan?.budgetUsd ?? null,
    budgetStopped: inp.state === 'budget_exceeded' || usage?.budgetStopped === true,
    lines,
    storage: { bytes: st.bytes, objects: st.objects, usdPerMonth: r6((st.bytes / GB) * storageUnit), unitUsd: storageUnit, truncated: st.truncated },
    measured: Boolean(plan && usage),
    pricesRetrieved: RUNTIME_PRICE_RETRIEVED,
    updatedAt: new Date(now).toISOString(),
    notes,
  };
}

/** 提交前的費用預估:執行環境費率 + 這個 App 過去同執行環境任務的實際總額。 */
export interface CostEstimate {
  backend: string;
  appId: string;
  pricesRetrieved: string;
  /** 執行資源(不含真機)每小時。 */
  runtimeUsdPerHour: number;
  runtimeParts: Array<{ label: { zh: string; en: string }; spec: string; usdPerHour: number }>;
  /** Device Farm 真機每分鐘;其他執行環境 null。 */
  deviceUsdPerMinute: number | null;
  /** Device Farm 一段 session 的最長分鐘(AWS 固定 150 分,第 140 分收尾)。 */
  deviceSegmentMinutes: number | null;
  natUsdPerGb: number;
  /** Windows 超過 1 小時會多開一個保活容器(Fargate);其他執行環境 null。 */
  keepAliveUsdPerHour: number | null;
  history: CostHistory;
}

export interface CostHistory {
  /** 納入統計的已結束任務數(最多 20 筆最近的)。 */
  count: number;
  medianUsd: number | null;
  maxUsd: number | null;
  minUsd: number | null;
  medianHours: number | null;
  /** 各類別的中位數(模型 / 真機 / 執行環境 / 資料)。 */
  medianByCategory: { model: number; device: number; runtime: number; data: number } | null;
  /** 有實際量測(cost-plan + usage)的筆數;其餘為舊任務估算。 */
  measuredCount: number;
}

export const DEVICE_SEGMENT_MINUTES = 150;

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** 把過去任務的費用明細彙整成「通常花多少」。只收已結束的任務。 */
export function summarizeHistory(views: JobCostView[]): CostHistory {
  const done = views.filter((v) => !v.running);
  const totals = done.map((v) => v.totalUsd);
  const hours = done.map((v) => v.lines.filter((l) => l.category === 'runtime').reduce((m, l) => Math.max(m, l.quantity), 0)).filter((h) => h > 0);
  const cat = (v: JobCostView, cs: CostCategory[]) => v.lines.filter((l) => cs.includes(l.category)).reduce((s, l) => s + l.usd, 0);
  const r = (x: number | null) => (x === null ? null : r6(x));
  return {
    count: done.length,
    medianUsd: r(median(totals)),
    maxUsd: totals.length ? r6(Math.max(...totals)) : null,
    minUsd: totals.length ? r6(Math.min(...totals)) : null,
    medianHours: r(median(hours)),
    medianByCategory: done.length
      ? {
          model: r6(median(done.map((v) => cat(v, ['model'])))!),
          device: r6(median(done.map((v) => cat(v, ['device'])))!),
          runtime: r6(median(done.map((v) => cat(v, ['runtime'])))!),
          data: r6(median(done.map((v) => cat(v, ['kb', 'network', 'requests'])))!),
        }
      : null,
    measuredCount: done.filter((v) => v.measured).length,
  };
}

export function buildEstimate(backend: string, appId: string, views: JobCostView[]): CostEstimate {
  const rt = runtimeFor(backend);
  return {
    backend,
    appId,
    pricesRetrieved: RUNTIME_PRICE_RETRIEVED,
    runtimeUsdPerHour: rt.usdPerHour,
    runtimeParts: rt.parts.map((p) => ({ label: p.label, spec: p.spec, usdPerHour: p.usdPerHour })),
    deviceUsdPerMinute: backend === 'devicefarm' ? RUNTIME_PRICES.deviceFarmMinute.usd : null,
    deviceSegmentMinutes: backend === 'devicefarm' ? DEVICE_SEGMENT_MINUTES : null,
    natUsdPerGb: RUNTIME_PRICES.natGb.usd,
    keepAliveUsdPerHour: backend === 'windows' ? runtimeFor('windows', { keepAlive: true }).parts[1]!.usdPerHour : null,
    history: summarizeHistory(views),
  };
}

async function readJson<T>(s3: S3Client, bucket: string, key: string): Promise<T | null> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse((await r.Body?.transformToString()) ?? 'null') as T;
  } catch {
    return null;
  }
}

/** 任務資料夾的 S3 用量(最多掃 5,000 個物件;超過標 truncated)。 */
async function prefixSize(s3: S3Client, bucket: string, prefix: string): Promise<{ bytes: number; objects: number; truncated: boolean }> {
  let bytes = 0, objects = 0, token: string | undefined, pages = 0;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }));
    for (const o of r.Contents ?? []) { bytes += o.Size ?? 0; objects++; }
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
    pages++;
  } while (token && pages < 5);
  return { bytes, objects, truncated: Boolean(token) };
}

/** 讀任務的所有費用資料並計算明細。 */
export async function loadJobCost(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
  opts: { deviceSessions?: DeviceSessionUsage[] | null; withStorage?: boolean; now?: Date } = {},
): Promise<JobCostView | null> {
  const base = `tenants/${tenantId}/jobs/${jobId}/`;
  const [job, status, plan, usage, report, storage] = await Promise.all([
    readJson<{ backend?: string; createdAt?: string }>(s3, bucket, `${base}job.json`),
    readJson<{ state?: string; updatedAt?: string; boot?: { runnerAt?: string; at?: Record<string, string> } }>(s3, bucket, `${base}status.json`),
    readJson<CostPlan>(s3, bucket, `${base}cost-plan.json`),
    readJson<UsageFile>(s3, bucket, `${base}usage.json`),
    readJson<{ tokensByModel?: Record<string, TokenUsage> }>(s3, bucket, `${base}report.json`),
    opts.withStorage === false ? Promise.resolve(undefined) : prefixSize(s3, bucket, base).catch(() => undefined),
  ]);
  if (!job) return null;
  const bootTimes = [status?.boot?.runnerAt, ...Object.values(status?.boot?.at ?? {})].filter((x): x is string => typeof x === 'string');
  return computeJobCost({
    jobId,
    backend: job.backend ?? 'unknown',
    state: status?.state ?? 'queued',
    ...(job.createdAt ? { createdAt: job.createdAt } : {}),
    ...(status?.updatedAt ? { statusUpdatedAt: status.updatedAt } : {}),
    bootTimes,
    plan,
    usage,
    reportTokensByModel: report?.tokensByModel ?? null,
    ...(opts.deviceSessions !== undefined ? { deviceSessions: opts.deviceSessions } : {}),
    ...(storage ? { storage } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
}
