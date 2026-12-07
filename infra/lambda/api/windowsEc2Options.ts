/**
 * Windows(EC2 GPU 主機)的可選設定:GPU 等級、磁碟大小、建議值與單價。
 * API(驗證送出、費用預估)、engine(起機)與前端說明共用同一份。
 *
 * 單價:AWS Price List API,us-west-2、Windows、On-Demand、Shared tenancy(2026-12-06 取得)。
 * 含 Windows 授權費(EC2 的 Windows 價格本來就含授權)。改價時改這裡。
 */
import { RUNTIME_PRICES, HOURS_PER_MONTH } from './runtimePricing.js';

export type WindowsEc2Tier = 'entry' | 'standard' | 'high';
export const WINDOWS_EC2_PRICE_RETRIEVED = '2026-12-06';

/** 機型的 Windows 每小時單價(美元)。 */
export const WINDOWS_EC2_HOURLY: Record<string, number> = {
  'g4dn.xlarge': 0.71,
  'g4dn.2xlarge': 1.12,
  'g5.xlarge': 1.19,
  'g5.2xlarge': 1.58,
  'g6.xlarge': 0.9888,
  'g6.2xlarge': 1.3456,
};

/** 機型實際的 GPU(容量不足回落到別的機型時,畫面上要寫實際那一台)。 */
export const WINDOWS_EC2_GPU: Record<string, string> = {
  'g4dn.xlarge': 'NVIDIA T4 · 16 GB',
  'g4dn.2xlarge': 'NVIDIA T4 · 16 GB',
  'g5.xlarge': 'NVIDIA A10G · 24 GB',
  'g5.2xlarge': 'NVIDIA A10G · 24 GB',
  'g6.xlarge': 'NVIDIA L4 · 24 GB',
  'g6.2xlarge': 'NVIDIA L4 · 24 GB',
};

export interface TierInfo {
  /** 首選機型 + 容量不足時的回落(同等級或略高)。計價以實際起成功的那一台為準。 */
  instanceTypes: string[];
  gpu: string;
  vcpu: number;
  ramGb: number;
}

export const WINDOWS_EC2_TIERS: Record<WindowsEc2Tier, TierInfo> = {
  entry: { instanceTypes: ['g4dn.xlarge', 'g6.xlarge'], gpu: 'NVIDIA T4 · 16 GB', vcpu: 4, ramGb: 16 },
  standard: { instanceTypes: ['g6.xlarge', 'g5.xlarge', 'g4dn.2xlarge'], gpu: 'NVIDIA L4 · 24 GB', vcpu: 4, ramGb: 16 },
  high: { instanceTypes: ['g6.2xlarge', 'g5.2xlarge'], gpu: 'NVIDIA L4 · 24 GB', vcpu: 8, ramGb: 32 },
};

export const WINDOWS_EC2_DISK = { min: 60, max: 500, default: 100 } as const;
/** Windows 系統 + 我們的工具大約佔用的空間(GB);可用空間 ≈ 磁碟 − 這個值。 */
export const WINDOWS_EC2_SYSTEM_GB = 35;

export function isWindowsEc2Tier(v: unknown): v is WindowsEc2Tier {
  return v === 'entry' || v === 'standard' || v === 'high';
}

/** 清洗送出的設定(未給 → 預設;超出範圍 → 夾到範圍內)。 */
export function normalizeWindowsEc2(v: { tier?: unknown; diskGb?: unknown }): { tier: WindowsEc2Tier; diskGb: number } {
  const tier = isWindowsEc2Tier(v.tier) ? v.tier : 'standard';
  const n = Number(v.diskGb);
  const diskGb = Number.isFinite(n) ? Math.max(WINDOWS_EC2_DISK.min, Math.min(WINDOWS_EC2_DISK.max, Math.round(n))) : WINDOWS_EC2_DISK.default;
  return { tier, diskGb };
}

/** 每小時費用:主機(首選機型)+ 磁碟(gp3 依 GB-月按小時攤)。 */
export function windowsEc2UsdPerHour(tier: WindowsEc2Tier, diskGb: number, instanceType?: string): number {
  const it = instanceType ?? WINDOWS_EC2_TIERS[tier].instanceTypes[0]!;
  const host = WINDOWS_EC2_HOURLY[it] ?? WINDOWS_EC2_HOURLY[WINDOWS_EC2_TIERS[tier].instanceTypes[0]!]!;
  return host + (diskGb * RUNTIME_PRICES.ebsGp3GbMonth.usd) / HOURS_PER_MONTH;
}

/**
 * 磁碟建議值(GB)。
 *  - 安裝檔很小(< 100 MB)多半是啟動器 / 線上安裝器,真正的遊戲之後才下載 → 150 GB。
 *  - 其他:安裝檔 × 3(解壓 + 安裝後的大小)+ 系統,至少 80。
 *  - 有上次實際用量就以它為準(+ 30% 餘裕)。
 */
export function recommendDiskGb(installerBytes: number | null | undefined, lastUsedGb?: number | null): { diskGb: number; reason: 'last' | 'launcher' | 'size' | 'default' } {
  const clamp = (n: number) => Math.max(WINDOWS_EC2_DISK.min, Math.min(WINDOWS_EC2_DISK.max, Math.ceil(n / 10) * 10));
  if (typeof lastUsedGb === 'number' && lastUsedGb > 0) return { diskGb: clamp(lastUsedGb * 1.3 + WINDOWS_EC2_SYSTEM_GB), reason: 'last' };
  if (typeof installerBytes !== 'number' || installerBytes <= 0) return { diskGb: WINDOWS_EC2_DISK.default, reason: 'default' };
  const gb = installerBytes / 1024 ** 3;
  if (installerBytes < 100 * 1024 ** 2) return { diskGb: 150, reason: 'launcher' };
  return { diskGb: clamp(Math.max(80, gb * 3 + WINDOWS_EC2_SYSTEM_GB)), reason: 'size' };
}
