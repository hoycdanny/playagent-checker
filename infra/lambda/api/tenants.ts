/**
 * 租戶登記簿(平台管理員):建立、改名、刪除租戶。
 *
 * 租戶本身不需要另建 AWS 資源:儲存隔離是「租戶角色 + session tag 限定 tenants/<id>/ 前綴」,
 * 任何 id 第一次用到就生效。登記簿的用途是讓租戶「存在」得清楚:有名稱、看得到清單、
 * 新增成員時用選的而不是手打 id(打錯一個字就等於另一個空租戶)。
 * 存在 shared/tenants/registry.json(Lambda 自身角色)。
 */
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';

export const TENANT_REGISTRY_KEY = 'shared/tenants/registry.json';
export const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]{2,64}$/;

export interface TenantEntry {
  name: string;
  createdAt: string;
  createdBy?: string;
}

export interface TenantRegistry {
  version: 1;
  tenants: Record<string, TenantEntry>;
}

export async function readTenantRegistry(s3: S3Client, bucket: string): Promise<TenantRegistry> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: TENANT_REGISTRY_KEY }));
    const j = JSON.parse((await r.Body?.transformToString()) ?? '{}') as Partial<TenantRegistry>;
    return { version: 1, tenants: j.tenants && typeof j.tenants === 'object' ? j.tenants : {} };
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'NoSuchKey' || name === 'NotFound') return { version: 1, tenants: {} };
    throw err;
  }
}

async function writeRegistry(s3: S3Client, bucket: string, reg: TenantRegistry): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: TENANT_REGISTRY_KEY, Body: JSON.stringify(reg, null, 2), ContentType: 'application/json' }));
}

export function validateTenantName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length >= 1 && s.length <= 80 ? s : null;
}

export async function upsertTenant(s3: S3Client, bucket: string, id: string, name: string, by?: string): Promise<TenantEntry> {
  const reg = await readTenantRegistry(s3, bucket);
  const prev = reg.tenants[id];
  const entry: TenantEntry = { name, createdAt: prev?.createdAt ?? new Date().toISOString(), ...(prev?.createdBy ?? by ? { createdBy: prev?.createdBy ?? by } : {}) };
  reg.tenants[id] = entry;
  await writeRegistry(s3, bucket, reg);
  return entry;
}

export async function removeTenant(s3: S3Client, bucket: string, id: string): Promise<void> {
  const reg = await readTenantRegistry(s3, bucket);
  delete reg.tenants[id];
  await writeRegistry(s3, bucket, reg);
}
