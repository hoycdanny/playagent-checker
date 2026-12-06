/**
 * 每月預算(兩層):
 *  - 租戶上限:平台管理員設定,存在 shared/budgets/tenants.json(Lambda 自身角色,跨租戶)。
 *  - 專案預算:租戶管理員在上限內分給各專案,存在 tenants/<t>/budgets.json(租戶角色)。
 *
 * 月份以台北時間計(與費用分析的日期一致)。花費 = 本月建立的任務總費用
 * (模型 + 真機 + 執行環境 + 資料;同費用分析的算法)。
 * 送出測試時:已花 + 執行中任務尚未用完的單次預算 = 已承諾;剩餘 = 預算 − 已承諾。
 * 剩餘 ≤ 0 → 擋下;否則把這次測試的單次預算壓到剩餘以內,由執行端到預算時自動停止。
 */
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { tenantPrefix } from './tenantCredentials.js';

export interface BudgetEntry {
  monthlyUsd: number;
  updatedAt: string;
  updatedBy?: string;
}

export interface TenantCapsFile {
  version: 1;
  tenants: Record<string, BudgetEntry>;
}

export interface AppBudgetsFile {
  version: 1;
  apps: Record<string, BudgetEntry>;
}

export const TENANT_CAPS_KEY = 'shared/budgets/tenants.json';
export function appBudgetsKey(tenantId: string): string {
  return `${tenantPrefix(tenantId)}budgets.json`;
}

async function readJson<T>(s3: S3Client, bucket: string, key: string): Promise<T | null> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse((await r.Body?.transformToString()) ?? 'null') as T;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'NoSuchKey' || name === 'NotFound') return null;
    throw err;
  }
}

async function writeJson(s3: S3Client, bucket: string, key: string, body: unknown): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(body, null, 2), ContentType: 'application/json' }));
}

export async function readTenantCaps(sharedS3: S3Client, bucket: string): Promise<TenantCapsFile> {
  const j = await readJson<Partial<TenantCapsFile>>(sharedS3, bucket, TENANT_CAPS_KEY);
  return { version: 1, tenants: j?.tenants && typeof j.tenants === 'object' ? j.tenants : {} };
}

export async function readAppBudgets(s3: S3Client, bucket: string, tenantId: string): Promise<AppBudgetsFile> {
  const j = await readJson<Partial<AppBudgetsFile>>(s3, bucket, appBudgetsKey(tenantId));
  return { version: 1, apps: j?.apps && typeof j.apps === 'object' ? j.apps : {} };
}

/** 設定 / 清除(null)租戶上限。 */
export async function setTenantCap(sharedS3: S3Client, bucket: string, tenantId: string, monthlyUsd: number | null, by?: string): Promise<TenantCapsFile> {
  const f = await readTenantCaps(sharedS3, bucket);
  if (monthlyUsd === null) delete f.tenants[tenantId];
  else f.tenants[tenantId] = { monthlyUsd, updatedAt: new Date().toISOString(), ...(by ? { updatedBy: by } : {}) };
  await writeJson(sharedS3, bucket, TENANT_CAPS_KEY, f);
  return f;
}

/** 設定 / 清除(null)專案預算。 */
export async function setAppBudget(s3: S3Client, bucket: string, tenantId: string, appId: string, monthlyUsd: number | null, by?: string): Promise<AppBudgetsFile> {
  const f = await readAppBudgets(s3, bucket, tenantId);
  if (monthlyUsd === null) delete f.apps[appId];
  else f.apps[appId] = { monthlyUsd, updatedAt: new Date().toISOString(), ...(by ? { updatedBy: by } : {}) };
  await writeJson(s3, bucket, appBudgetsKey(tenantId), f);
  return f;
}

/** 金額輸入:null / "" = 清除;否則 0 < x ≤ 1,000,000,四捨五入到分。其他 → 'invalid'。 */
export function parseMonthlyUsd(v: unknown): number | null | 'invalid' {
  if (v === null || v === '' || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return 'invalid';
  return Math.round(n * 100) / 100;
}

const TAIPEI_OFFSET_MS = 8 * 3600_000;

/** 本月(台北時間)起點的 UTC 毫秒、月份字串、已過天數(含今天)。 */
export function taipeiMonth(now: Date = new Date()): { month: string; startMs: number; dayOfMonth: number } {
  const local = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  const startMs = Date.UTC(y, m, 1) - TAIPEI_OFFSET_MS;
  return { month: `${y}-${String(m + 1).padStart(2, '0')}`, startMs, dayOfMonth: local.getUTCDate() };
}

/** 一筆任務在預算計算裡的樣子。 */
export interface SpendRow {
  appId: string;
  totalUsd: number;
  running: boolean;
  /** 執行中任務的單次預算(美元);沒有 = 沒設上限。 */
  runBudgetUsd?: number;
}

export interface Committed {
  spentUsd: number;
  /** 執行中任務還可能再花的(單次預算 − 已花,下限 0)。 */
  reservedUsd: number;
  runs: number;
  running: number;
}

/** 純函式:依專案彙總已花與保留。 */
export function commitByApp(rows: SpendRow[]): { byApp: Map<string, Committed>; total: Committed } {
  const byApp = new Map<string, Committed>();
  const total: Committed = { spentUsd: 0, reservedUsd: 0, runs: 0, running: 0 };
  for (const r of rows) {
    const c = byApp.get(r.appId) ?? { spentUsd: 0, reservedUsd: 0, runs: 0, running: 0 };
    const reserved = r.running && typeof r.runBudgetUsd === 'number' ? Math.max(0, r.runBudgetUsd - r.totalUsd) : 0;
    for (const x of [c, total]) {
      x.spentUsd += r.totalUsd;
      x.reservedUsd += reserved;
      x.runs += 1;
      if (r.running) x.running += 1;
    }
    byApp.set(r.appId, c);
  }
  return { byApp, total };
}

export interface BudgetDecision {
  /** 不能送出:哪一層用完了。 */
  blocked?: { scope: 'app' | 'tenant'; budgetUsd: number; committedUsd: number };
  /** 可以送出,單次預算要壓到這個值(美元,無條件捨去到分)。undefined = 沒有任何預算限制。 */
  capUsd?: number;
  capScope?: 'app' | 'tenant';
}

/** 純函式:由專案預算 / 租戶上限 與已承諾金額,決定這次能不能送、單次預算上限多少。 */
export function decide(
  appBudget: number | undefined,
  tenantCap: number | undefined,
  app: Committed,
  tenant: Committed,
): BudgetDecision {
  const limits: Array<{ scope: 'app' | 'tenant'; budget: number; committed: number }> = [];
  if (typeof appBudget === 'number') limits.push({ scope: 'app', budget: appBudget, committed: app.spentUsd + app.reservedUsd });
  if (typeof tenantCap === 'number') limits.push({ scope: 'tenant', budget: tenantCap, committed: tenant.spentUsd + tenant.reservedUsd });
  if (limits.length === 0) return {};
  let best: { scope: 'app' | 'tenant'; remaining: number } | null = null;
  for (const l of limits) {
    const remaining = l.budget - l.committed;
    if (remaining < 0.01) return { blocked: { scope: l.scope, budgetUsd: l.budget, committedUsd: Math.round(l.committed * 100) / 100 } };
    if (!best || remaining < best.remaining) best = { scope: l.scope, remaining };
  }
  return { capUsd: Math.floor(best!.remaining * 100) / 100, capScope: best!.scope };
}
