/**
 * 任務的計價計畫(cost-plan.json)—— engine 啟動執行環境前寫好,runner 讀它計量並執行預算閘口,
 * API 讀它算費用明細。三邊用同一份單價,畫面上的數字與實際擋預算的數字一定一致。
 */
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { resolvePrice } from '../api/pricing.js';
import { RUNNER_FALLBACK_MODELS } from '../api/tasks.js';
import {
  RUNTIME_PRICES,
  RUNTIME_SPECS,
  ec2UsdPerHour,
  fargateUsdPerHour,
  gameliftUsdPerHour,
  HOURS_PER_MONTH,
} from '../api/runtimePricing.js';
import { WINDOWS_EC2_HOURLY, WINDOWS_EC2_TIERS } from '../api/windowsEc2Options.js';

export type RuntimeKind = 'fargate' | 'ec2' | 'gamelift';

export interface RuntimePart {
  kind: RuntimeKind;
  /** 顯示名稱(中英;前端再依語系挑)。 */
  label: { zh: string; en: string };
  usdPerHour: number;
  /** 規格摘要,例:2 vCPU / 8 GB、m7g.xlarge + 40 GB gp3、gen6n_medium_win2022。 */
  spec: string;
  usageTypes: string[];
}

export interface ModelUnitPrice { inputPerM: number; outputPerM: number; cacheWritePerM: number; cacheReadPerM: number }

export interface KbQueryCost {
  kbId: string;
  name: string;
  queryChars: number;
  /** 以字元數估 embedding token(中日韓文字約 1 字 1 token,當作上限)。 */
  embedTokens: number;
  /** 這座知識庫的文件總大小(估向量索引大小用)。 */
  docsBytes: number;
  /** 估算的掃描量(GB)。 */
  processedGb: number;
  usd: number;
}

export interface CostPlan {
  version: 1;
  createdAt: string;
  backend: string;
  /** 預算上限(美元);null = 不設。 */
  budgetUsd: number | null;
  runtime: RuntimePart & { startedAt: string; parts: RuntimePart[] };
  /** Device Farm 真機(依裝置分鐘);其他執行環境為 null。 */
  device: { usdPerMinute: number; usageType: string } | null;
  modelPrices: Record<string, ModelUnitPrice>;
  natUsdPerGb: number;
  /** runner 的對外流量是否經過本平台的 NAT Gateway(Windows 在 GameLift 主機上,不經過)。 */
  natThroughRunner: boolean;
  s3PutUsd: number;
  s3GetUsd: number;
  /** 任務開始前就已發生的費用(知識庫查詢)。 */
  preRunUsd: number;
  kbQueries: KbQueryCost[];
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** 依執行環境組出執行資源的每小時費率與規格。查無單價(例:EC2 退回到沒定價的機型)→ 拋錯讓呼叫端記下。 */
export function runtimeFor(backend: string, opts: { instanceType?: string; keepAlive?: boolean; windowsHost?: 'gamelift' | 'ec2'; diskGb?: number } = {}): RuntimePart & { parts: RuntimePart[] } {
  const fargate = (spec: { vcpu: number; memoryGb: number; ephemeralGb: number }, zh: string, en: string): RuntimePart => ({
    kind: 'fargate',
    label: { zh, en },
    usdPerHour: fargateUsdPerHour(spec.vcpu, spec.memoryGb, spec.ephemeralGb),
    spec: `${spec.vcpu} vCPU / ${spec.memoryGb} GB${spec.ephemeralGb > 20 ? ` / ${spec.ephemeralGb} GB` : ''}`,
    usageTypes: [RUNTIME_PRICES.fargateVcpuHour.usageType, RUNTIME_PRICES.fargateGbHour.usageType],
  });
  const combine = (parts: RuntimePart[]) => ({
    ...parts[0]!,
    usdPerHour: r6(parts.reduce((s, p) => s + p.usdPerHour, 0)),
    parts,
  });
  if (backend === 'devicefarm') {
    return combine([fargate(RUNTIME_SPECS.devicefarmRunner, '執行容器(Fargate)', 'Runner container (Fargate)')]);
  }
  if (backend === 'web') {
    return combine([fargate(RUNTIME_SPECS.webRunner, '瀏覽器容器(Fargate)', 'Browser container (Fargate)')]);
  }
  if (backend === 'emulator') {
    const it = opts.instanceType ?? RUNTIME_SPECS.emulator.instanceType;
    const rate = ec2UsdPerHour(it, RUNTIME_SPECS.emulator.ebsGb);
    if (rate === null) throw new Error(`EC2 機型查無單價:${it}`);
    return combine([{
      kind: 'ec2',
      label: { zh: 'Android 容器主機(EC2)', en: 'Android container host (EC2)' },
      usdPerHour: r6(rate),
      spec: `${it} + ${RUNTIME_SPECS.emulator.ebsGb} GB gp3`,
      usageTypes: [RUNTIME_PRICES.ec2Hour[it]!.usageType, RUNTIME_PRICES.ebsGp3GbMonth.usageType],
    }]);
  }
  if (backend === 'windows' && opts.windowsHost === 'ec2') {
    // Windows EC2 GPU 主機:機型時薪(含 Windows 授權)+ gp3 磁碟依 GB-月攤成小時。
    const it = opts.instanceType ?? WINDOWS_EC2_TIERS.standard.instanceTypes[0]!;
    const host = WINDOWS_EC2_HOURLY[it];
    if (host === undefined) throw new Error(`Windows EC2 機型查無單價:${it}`);
    const disk = Math.round(opts.diskGb ?? 100);
    return combine([{
      kind: 'ec2',
      label: { zh: 'Windows GPU 主機(EC2)', en: 'Windows GPU host (EC2)' },
      usdPerHour: r6(host + (disk * RUNTIME_PRICES.ebsGp3GbMonth.usd) / HOURS_PER_MONTH),
      spec: `${it} + ${disk} GB gp3`,
      usageTypes: [`USW2-BoxUsage:${it}`, RUNTIME_PRICES.ebsGp3GbMonth.usageType],
    }]);
  }
  if (backend === 'windows') {
    const sc = RUNTIME_SPECS.windows.streamClass;
    const rate = gameliftUsdPerHour(sc);
    if (rate === null) throw new Error(`GameLift stream class 查無單價:${sc}`);
    const parts: RuntimePart[] = [{
      kind: 'gamelift',
      label: { zh: 'Windows GPU 主機(GameLift Streams)', en: 'Windows GPU host (GameLift Streams)' },
      usdPerHour: rate,
      spec: sc,
      usageTypes: [RUNTIME_PRICES.gameliftStreamHour[sc]!.usageType],
    }];
    if (opts.keepAlive) parts.push(fargate(RUNTIME_SPECS.keepAlive, '長時保活容器(Fargate)', 'Long-run keep-alive (Fargate)'));
    return combine(parts);
  }
  throw new Error(`未知的執行環境:${backend}`);
}

/** 模型單價表(座位模型 + runner 的備援模型);查不到的不放(runner 會記成「無法計價」)。 */
export function modelPricesFor(models: Array<string | undefined>): Record<string, ModelUnitPrice> {
  const out: Record<string, ModelUnitPrice> = {};
  for (const id of new Set([...models, ...RUNNER_FALLBACK_MODELS].filter((m): m is string => Boolean(m)))) {
    try {
      const p = resolvePrice(id);
      out[id] = { inputPerM: p.inputPerM, outputPerM: p.outputPerM, cacheWritePerM: p.cacheWritePerM, cacheReadPerM: p.cacheReadPerM };
    } catch { /* 查無單價:不放 */ }
  }
  return out;
}

/** 每個向量約 6 KB(1024 維 float32 = 4 KB + Bedrock 存的原文片段);每 1.5 KB 文件約一個片段。 */
const VECTOR_BYTES = 6 * 1024;
const DOC_BYTES_PER_VECTOR = 1500;

/** 一次知識庫查詢的費用:查詢文字 embedding + S3 Vectors 查詢請求 + 掃描量。 */
export function kbQueryCost(kbId: string, name: string, query: string, docsBytes: number): KbQueryCost {
  const queryChars = [...query.slice(0, 1000)].length;
  const embedTokens = queryChars;
  const vectors = Math.max(1, Math.ceil(docsBytes / DOC_BYTES_PER_VECTOR));
  const processedGb = (vectors * VECTOR_BYTES) / 1024 ** 3;
  const usd = (embedTokens / 1000) * RUNTIME_PRICES.titanEmbedV2Per1k.usd
    + RUNTIME_PRICES.s3VectorsQueryRequest.usd
    + processedGb * RUNTIME_PRICES.s3VectorsQueryGb.usd;
  return { kbId, name, queryChars, embedTokens, docsBytes, processedGb, usd };
}

export function buildCostPlan(o: {
  backend: string;
  budgetUsd: number | null;
  models: Array<string | undefined>;
  startedAt: Date;
  instanceType?: string;
  keepAlive?: boolean;
  windowsHost?: 'gamelift' | 'ec2';
  diskGb?: number;
  kbQueries?: KbQueryCost[];
  now?: Date;
}): CostPlan {
  const rt = runtimeFor(o.backend, {
    ...(o.instanceType ? { instanceType: o.instanceType } : {}),
    ...(o.keepAlive ? { keepAlive: true } : {}),
    ...(o.windowsHost ? { windowsHost: o.windowsHost } : {}),
    ...(o.diskGb ? { diskGb: o.diskGb } : {}),
  });
  const kb = o.kbQueries ?? [];
  return {
    version: 1,
    createdAt: (o.now ?? new Date()).toISOString(),
    backend: o.backend,
    budgetUsd: typeof o.budgetUsd === 'number' && o.budgetUsd > 0 ? o.budgetUsd : null,
    runtime: { ...rt, startedAt: o.startedAt.toISOString() },
    device: o.backend === 'devicefarm' ? { usdPerMinute: RUNTIME_PRICES.deviceFarmMinute.usd, usageType: RUNTIME_PRICES.deviceFarmMinute.usageType } : null,
    modelPrices: modelPricesFor(o.models),
    natUsdPerGb: RUNTIME_PRICES.natGb.usd,
    natThroughRunner: o.backend !== 'windows',
    s3PutUsd: RUNTIME_PRICES.s3PutRequest.usd,
    s3GetUsd: RUNTIME_PRICES.s3GetRequest.usd,
    preRunUsd: r6(kb.reduce((s, q) => s + q.usd, 0)),
    kbQueries: kb,
  };
}

export async function writeCostPlan(s3: S3Client, bucket: string, tenantId: string, jobId: string, plan: CostPlan): Promise<void> {
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: `tenants/${tenantId}/jobs/${jobId}/cost-plan.json`,
    Body: JSON.stringify(plan),
    ContentType: 'application/json',
  }));
}
