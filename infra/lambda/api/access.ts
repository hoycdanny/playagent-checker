/**
 * 角色與專案(遊戲)存取。
 *
 * 三層:平台 → 租戶(部門,儲存層以 IAM 隔離)→ 專案(= 應用,後端依名單檢查)。
 * 三個角色:
 *  - platform-admin(Cognito 群組 admins):全平台;模型管理、系統管理、所有租戶的成員。
 *  - tenant-admin(群組 tenant-admins):自己租戶的成員與專案分配、費用分析、全部專案。
 *  - member(無群組):只看得到被分配的專案;應用管理 + 知識管理。
 *
 * 專案分配存在 tenants/<t>/access/members.json(租戶角色讀寫,跟著租戶隔離)。
 * 名單**不放進 JWT**:改分配要立刻生效,不能等 token 換新。
 * 沒有名單的成員 = 舊帳號(角色上線前就存在),看得到全部專案 —— 上線時不會有人突然什麼都看不到;
 * 租戶管理員之後再收回。從成員管理新建的成員一定會寫名單(預設為空)。
 */
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { groupsFromClaims, ADMIN_GROUP } from './tenant.js';
import { tenantPrefix } from './tenantCredentials.js';

export const TENANT_ADMIN_GROUP = 'tenant-admins';

export type Role = 'platform-admin' | 'tenant-admin' | 'member';
export const ROLES: readonly Role[] = ['platform-admin', 'tenant-admin', 'member'];

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

export function roleFromGroups(groups: readonly string[]): Role {
  if (groups.includes(ADMIN_GROUP)) return 'platform-admin';
  if (groups.includes(TENANT_ADMIN_GROUP)) return 'tenant-admin';
  return 'member';
}

export function roleFromClaims(claims: unknown): Role {
  return roleFromGroups(groupsFromClaims(claims));
}

/** 成員在 access 檔裡的 key:Cognito username(本平台 = email,小寫)。 */
export function memberKey(username: string): string {
  return username.trim().toLowerCase();
}

/**
 * 名單用 email 當 key:本 pool 以 email 登入,Cognito 的 username 是內部 UUID
 * (token 的 cognito:username 也是 UUID),email 才是成員管理頁與名單共用的識別。
 */
export function usernameFromClaims(claims: unknown): string {
  const c = (claims ?? {}) as Record<string, unknown>;
  const u = c['email'] ?? c['cognito:username'] ?? c['sub'] ?? '';
  return memberKey(String(u));
}

/** 成員紀錄 → 名單 key(優先 email)。 */
export function memberAccessKey(m: { email?: string | null; username: string }): string {
  return memberKey(m.email ?? m.username);
}

export interface MemberAccessEntry {
  apps: string[];
  updatedAt: string;
  updatedBy?: string;
}

export interface AccessFile {
  version: 1;
  members: Record<string, MemberAccessEntry>;
}

export function accessKey(tenantId: string): string {
  return `${tenantPrefix(tenantId)}access/members.json`;
}

export async function readAccessFile(s3: S3Client, bucket: string, tenantId: string): Promise<AccessFile> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: accessKey(tenantId) }));
    const j = JSON.parse((await r.Body?.transformToString()) ?? '{}') as Partial<AccessFile>;
    return { version: 1, members: j.members && typeof j.members === 'object' ? j.members : {} };
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'NoSuchKey' || name === 'NotFound') return { version: 1, members: {} };
    throw err;
  }
}

/**
 * 設定一個成員可用的專案。apps = null → 移除名單(回到「全部專案」)。
 * 讀-改-寫;同一租戶同時改兩個人的機率很低,後寫的不會蓋掉別人的條目(只動自己那一格)。
 */
export async function setMemberApps(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  username: string,
  apps: string[] | null,
  by?: string,
): Promise<AccessFile> {
  const file = await readAccessFile(s3, bucket, tenantId);
  const key = memberKey(username);
  if (apps === null) delete file.members[key];
  else file.members[key] = { apps: [...new Set(apps)].sort(), updatedAt: new Date().toISOString(), ...(by ? { updatedBy: by } : {}) };
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: accessKey(tenantId),
    Body: JSON.stringify(file, null, 2),
    ContentType: 'application/json',
  }));
  return file;
}

/** 一次請求的存取範圍。allApps = 不限專案(管理員,或沒有名單的舊成員)。 */
export interface Access {
  role: Role;
  username: string;
  allApps: boolean;
  apps: ReadonlySet<string>;
}

export function canSeeApp(a: Access, appId: string | undefined | null): boolean {
  if (a.allApps) return true;
  return !!appId && a.apps.has(appId);
}

export function isTenantAdminOrAbove(a: Access): boolean {
  return a.role === 'platform-admin' || a.role === 'tenant-admin';
}

/** 純函式:由角色 + access 檔算出這個人的範圍。 */
export function accessFor(role: Role, username: string, file: AccessFile | null): Access {
  if (role !== 'member') return { role, username, allApps: true, apps: new Set() };
  const entry = file?.members[memberKey(username)];
  if (!entry) return { role, username, allApps: true, apps: new Set() };
  return { role, username, allApps: false, apps: new Set(entry.apps) };
}

/**
 * 從請求本身(路徑 / query / body)找出它要動的專案 id。
 * /tasks/{id}、/reports/{id} 的專案要查任務才知道,由呼叫端另外處理。
 */
export function appIdsInRequest(req: { path: string; query?: Record<string, string | undefined>; body?: unknown }): string[] {
  const out = new Set<string>();
  const m = /^\/(?:apps|cases)\/([^/]+)/.exec(req.path);
  if (m && m[1] !== 'overview' && m[1] !== 'parse-sheet' && m[1] !== 'draft') out.add(decodeURIComponent(m[1]!));
  for (const k of ['app', 'appId']) {
    const v = req.query?.[k];
    if (typeof v === 'string' && v) out.add(v);
  }
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    const b = req.body as Record<string, unknown>;
    for (const k of ['app', 'appId']) if (typeof b[k] === 'string' && b[k]) out.add(b[k] as string);
  }
  return [...out];
}

/** /tasks/{jobId}... 與 /reports/{jobId}... 的 jobId。 */
export function jobIdInPath(path: string): string | null {
  const m = /^\/(?:tasks|reports)\/([^/]+)/.exec(path);
  return m ? decodeURIComponent(m[1]!) : null;
}
