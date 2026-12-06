/**
 * 執行中的計費資源(費用分析頁「執行中的資源」區):列出、估算已花費用、判斷能不能停、停了會不會影響測試。
 *
 * 資源都是平台層(整個帳號共用):Fargate task、每任務 EC2 主機、GameLift Streams session、
 * Device Farm 遠端 session。每個資源盡量對回它所屬的任務(jobId + tenantId),
 * 再讀該任務的 status.json 判斷:
 *  - 任務還在跑     → 停掉資源 = 中止那個測試(要使用者明確確認)。
 *  - 任務已結束/失聯 → 資源是閒置的(漏收),停掉不影響任何測試。
 *  - 對不回任務     → 無法判斷,只有管理員能停。
 *
 * 這個檔只放型別與純函式;AWS 呼叫在 handler.ts,路由與權限在 core.ts。
 */
import { RUNTIME_PRICES, RUNTIME_SPECS, ec2UsdPerHour, fargateUsdPerHour, gameliftUsdPerHour } from './runtimePricing.js';
import { WINDOWS_EC2_HOURLY } from './windowsEc2Options.js';

export type ResourceKind = 'container' | 'host' | 'stream' | 'device';

/** 從 AWS 讀到的一個執行中資源(尚未對任務狀態)。 */
export interface RunningResource {
  kind: ResourceKind;
  /** 停止時用的識別:task ARN / instance ID / stream session ARN / Device Farm session ARN。 */
  id: string;
  /** 顯示用名稱(容器名 / 機型 / stream class / 手機型號)。 */
  label: string;
  /** 顯示用規格(例 "2 vCPU / 4 GB")。 */
  spec?: string;
  status: string;
  startedAt?: string;
  /** 每小時官方單價;查無 → null(前端顯示「無法計價」)。 */
  usdPerHour: number | null;
  jobId?: string;
  tenantId?: string;
  /** ECS service 管理的 task:停掉會被自動補回,不提供停止。 */
  managed?: boolean;
  /** 停止時需要的上層識別:容器的 cluster、stream session 的 stream group(後端重新查詢取得,不信任前端)。 */
  scope?: string;
}

/**
 * 停止會造成的影響:
 *  - idle:所屬任務已結束(或失聯),停掉不影響任何測試。
 *  - running:所屬任務仍在執行,停掉會中止該測試。
 *  - unknown:對不回任務(或讀不到任務狀態),無法判斷。
 *  - managed:由 ECS service 管理,停了會自動補回,不提供停止。
 *  - hidden:屬於其他租戶(非管理員看不到任務細節,也不能停)。
 */
export type StopImpact = 'idle' | 'running' | 'unknown' | 'managed' | 'hidden';

export interface ResourceView {
  kind: ResourceKind;
  id: string;
  label: string;
  spec?: string;
  status: string;
  startedAt?: string;
  usdPerHour: number | null;
  /** 從啟動到現在的估算費用(依官方單價、最低 1 分鐘)。 */
  costSoFarUsd: number | null;
  /** 所屬任務(hidden 時不帶)。mine = 呼叫者自己租戶的任務(前端可連到任務頁)。 */
  job?: { jobId: string; state: string | null; mine: boolean };
  impact: StopImpact;
  canStop: boolean;
}

export const DEVICE_FARM_USD_PER_HOUR = RUNTIME_PRICES.deviceFarmMinute.usd * 60;

const TERMINAL = new Set(['pass', 'fail', 'error', 'cancelled', 'budget_exceeded', 'dead']);

/** ECS task 的每小時費用(cpu 單位 1024 = 1 vCPU、memory MiB、暫存 GiB)。 */
export function containerUsdPerHour(cpu?: string, memory?: string, ephemeralGiB?: number): number | null {
  const vcpu = Number(cpu) / 1024;
  const memGb = Number(memory) / 1024;
  if (!Number.isFinite(vcpu) || !Number.isFinite(memGb) || vcpu <= 0 || memGb <= 0) return null;
  return fargateUsdPerHour(vcpu, memGb, ephemeralGiB ?? 20);
}

export function hostUsdPerHour(instanceType: string): number | null {
  // Windows GPU 主機(g4dn / g5 / g6):Windows 時薪(磁碟大小這裡不知道,另計在任務費用裡)。
  if (WINDOWS_EC2_HOURLY[instanceType] !== undefined) return WINDOWS_EC2_HOURLY[instanceType]!;
  return ec2UsdPerHour(instanceType, RUNTIME_SPECS.emulator.ebsGb);
}

export function streamUsdPerHour(streamClass?: string): number | null {
  return gameliftUsdPerHour(streamClass ?? RUNTIME_SPECS.windows.streamClass);
}

/** 從啟動到 now 的估算費用;按秒計、最低 1 分鐘(Fargate / EC2 規則)。 */
export function costSoFar(usdPerHour: number | null, startedAt: string | undefined, now: number): number | null {
  if (usdPerHour === null || !startedAt) return null;
  const t = Date.parse(startedAt);
  if (!Number.isFinite(t)) return null;
  const sec = Math.max(60, (now - t) / 1000);
  return (usdPerHour * sec) / 3600;
}

/** 從 runner 的環境變數取任務歸屬:PA_JOB + PA_TENANT,或保活 task 的 PA_PREFIX(tenants/<t>/jobs/<j>)。 */
export function jobFromEnv(env: Array<{ name?: string; value?: string }>): { jobId?: string; tenantId?: string } {
  const get = (k: string) => env.find((e) => e.name === k)?.value || undefined;
  const jobId = get('PA_JOB');
  const tenantId = get('PA_TENANT');
  if (jobId && tenantId) return { jobId, tenantId };
  const m = /^tenants\/([^/]+)\/jobs\/([^/]+)/.exec(get('PA_PREFIX') ?? '');
  if (m) return { tenantId: m[1]!, jobId: m[2]! };
  return { ...(jobId ? { jobId } : {}), ...(tenantId ? { tenantId } : {}) };
}

/**
 * 補齊 tenantId:同一個任務的其他資源知道租戶時(例:Device Farm session 名稱只有 jobId,
 * 但同一任務的控制器容器帶 PA_TENANT),用它補上。純函式。
 */
export function fillTenants(items: RunningResource[]): RunningResource[] {
  const byJob = new Map<string, string>();
  for (const r of items) if (r.jobId && r.tenantId) byJob.set(r.jobId, r.tenantId);
  return items.map((r) => (r.jobId && !r.tenantId && byJob.has(r.jobId) ? { ...r, tenantId: byJob.get(r.jobId)! } : r));
}

/**
 * 判斷停止的影響與能不能停。純函式。
 * @param jobState 所屬任務的有效狀態(已套用失聯判定);null/undefined = 讀不到或沒有 status。
 */
export function classify(
  r: RunningResource,
  caller: { tenantId: string; admin: boolean },
  jobState: string | null | undefined,
  now: number,
): ResourceView {
  const base = {
    kind: r.kind,
    id: r.id,
    label: r.label,
    ...(r.spec ? { spec: r.spec } : {}),
    status: r.status,
    ...(r.startedAt ? { startedAt: r.startedAt } : {}),
    usdPerHour: r.usdPerHour,
    costSoFarUsd: costSoFar(r.usdPerHour, r.startedAt, now),
  };
  const mine = !!r.tenantId && r.tenantId === caller.tenantId;
  // 非管理員:別人的(或不知道是誰的)資源只顯示存在與費用,不給任務細節、不能停。
  if (!caller.admin && !mine) return { ...base, impact: 'hidden', canStop: false };
  const job = r.jobId ? { jobId: r.jobId, state: jobState ?? null, mine } : undefined;
  if (r.managed) return { ...base, ...(job ? { job } : {}), impact: 'managed', canStop: false };
  let impact: StopImpact;
  if (!r.jobId || !r.tenantId || jobState === undefined || jobState === null) impact = 'unknown';
  else if (TERMINAL.has(jobState)) impact = 'idle';
  else impact = 'running';
  // 對不回任務的資源只有管理員能停(一般成員無從確認它是不是自己的)。
  const canStop = caller.admin || (mine && impact !== 'unknown');
  return { ...base, ...(job ? { job } : {}), impact, canStop };
}

export function isStopKind(v: unknown): v is ResourceKind {
  return v === 'container' || v === 'host' || v === 'stream' || v === 'device';
}
