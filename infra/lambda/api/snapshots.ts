import { S3Client, ListObjectsV2Command, DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { JobSnapshot, JobSnapshotPlan } from './tasks.js';

/**
 * per-app 快照:具名、可多份、可改名的「可測起點」。
 *
 * 用途有兩個,也是設計的出發點:
 *   1. **省掉安裝 / 下載**:啟動器型 PC 遊戲每次要下載好幾 GB,Android 啟動器要再下載資源。
 *   2. **省掉登入**:尤其是 Google 登入這種 AI 不該、也常常無法代勞的流程 —— 測試人員用
 *      「手動建立快照」模式自己登入一次,存起來,之後的測試就從已登入的狀態開始。
 *
 * 三個平台的資料各自不同,但都用同一種「記錄」管理:
 *   tenants/<t>/apps/<appId>/snapshots/<id>.json       記錄(名稱、備註、版本、平台、大小…)
 *   <dataBase>.*                                          資料本體(由主機 / runner 寫)
 *     - Android 容器:<dataBase>.tar.zst(Redroid /data)+ <dataBase>.meta.json(engine/emulator/run.sh)
 *     - Windows:     <dataBase>.json(清單)+ <dataBase>/f/…(逐檔)(agent/windowsSnapshot.mjs)
 *     - Web:         <dataBase>.json(cookie/localStorage/IndexedDB)+ <dataBase>.meta.json(agent/webSnapshot.mjs)
 * 新快照的 dataBase = tenants/<t>/apps/<appId>/snapshots/<id>/data。
 *
 * 舊快照(這個設計之前,固定檔名 snap-* / winsnap-* / websnap-* 直接放在 apps/<appId>/ 底下)
 * 在第一次列清單時自動補一筆記錄,dataBase 指向原本的位置 —— 資料不搬,不會遺失。
 *
 * 主機與 runner 不自己組 key:送出任務時 API 把「從哪一份還原、存到哪一份」解析好寫進
 * job.json(JobSnapshotPlan),它們照著做。這樣「選哪一份」只有一個地方決定。
 *
 * 摘要**不含任何值**(cookie / localStorage 的值就是登入 token)。
 */

/** 舊版 Android 快照檔名(與舊 run.sh 的 SNAP_KEY 一致)。 */
const NAME_RE = /^snap-(.+)-([0-9][0-9.]*)-([a-z0-9_]+)-(\d+)x(\d+)\.tar\.zst$/;
/** 舊版 Windows 快照清單檔名。 */
const WIN_NAME_RE = /^winsnap-(.+)-win(\d{4})-(\d+)x(\d+)\.json$/;
/** 舊版 Web 快照檔名。 */
const WEB_NAME_RE = /^websnap-([a-z0-9.-]+)-(\d+)x(\d+)\.json$/;

export type SnapshotPlatform = 'android' | 'windows' | 'web';

/** 快照記錄(S3 上的 snapshots/<id>.json,也是 API 回給前端的形狀)。 */
export interface SnapshotRecord {
  id: string;
  name: string;
  notes?: string;
  platform: SnapshotPlatform;
  /** auto:測試 pass 時自動存的(同一版本只留最新一份);manual:手動建立或使用者編輯過的。 */
  kind: 'auto' | 'manual';
  /** 資料本體的 key(去掉副檔名)。 */
  dataBase: string;
  /** 對應的 App 版本(產物 id)。Web 沒有。 */
  artifactVersion?: string;
  /** 版本標籤(建立時的顯示名稱;前端會再用目前的版本清單對照)。 */
  buildLabel?: string;
  /** Web:建立時的網址,與使用者填的網頁版本。 */
  url?: string;
  webVersion?: string;
  /** 解析度(Android / Windows)或視埠(Web),例 1920x1080。 */
  display: string;
  androidVersion?: string;
  arch?: string;
  sizeBytes: number;
  files?: number;
  jobId?: string;
  createdAt: string;
  updatedAt: string;
  /** 由舊檔名自動轉換而來。 */
  legacy?: boolean;
  /** 怎麼準備的:ai = 交給 AI 準備環境;manual = 測試人員手動操作後存。自動快照沒有。 */
  preparedBy?: 'ai' | 'manual';
  /** 存檔那一刻的畫面截圖(主機寫,同一個 App 底下)。 */
  shotKey?: string;
  /** 截圖的內容摘要(AI 看截圖寫的;不含帳號名稱等個人資料)。 */
  summary?: string;
  summaryModel?: string;
  summaryAt?: string;
}

export function appSnapshotPrefix(tenantId: string, appId: string): string {
  return `tenants/${tenantId}/apps/${appId}/`;
}
export function snapshotRecordKey(tenantId: string, appId: string, id: string): string {
  return `${appSnapshotPrefix(tenantId, appId)}snapshots/${id}.json`;
}
export function snapshotDataBase(tenantId: string, appId: string, id: string): string {
  return `${appSnapshotPrefix(tenantId, appId)}snapshots/${id}/data`;
}

export const SNAPSHOT_ID_RE = /^(snap|legacy)-[a-z0-9-]{4,40}$/;

/** 新快照 id(時間可排序)。 */
export function newSnapshotId(now = Date.now()): string {
  return `snap-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 後端 → 快照平台。沒有快照的後端回 null。 */
export function snapshotPlatformOf(backend: string): SnapshotPlatform | null {
  if (backend === 'emulator') return 'android';
  if (backend === 'windows') return 'windows';
  if (backend === 'web') return 'web';
  return null;
}

interface LegacyInfo {
  platform: SnapshotPlatform;
  artifactVersion: string;
  androidVersion: string;
  arch: string;
  display: string;
  host?: string;
}

/**
 * 解析舊版快照檔名。認不出來回 null。
 *
 * `artifactVersion` 本身含連字號(例如 `art-mva92xdd-s6il77`),所以不能單純 split('-'):
 * 靠後面幾段(版本、架構、解析度)的形狀錨定。`.meta.json` 刻意比對不到。
 */
export function parseSnapshotName(name: string): (LegacyInfo & { name: string }) | null {
  const m = NAME_RE.exec(name);
  if (m) return { name, platform: 'android', artifactVersion: m[1]!, androidVersion: m[2]!, arch: m[3]!, display: `${m[4]}x${m[5]}` };
  const w = WIN_NAME_RE.exec(name);
  if (w) return { name, platform: 'windows', artifactVersion: w[1]!, androidVersion: w[2]!, arch: 'x64', display: `${w[3]}x${w[4]}` };
  const b = WEB_NAME_RE.exec(name);
  if (b) return { name, platform: 'web', artifactVersion: '', androidVersion: '', arch: '', display: `${b[2]}x${b[3]}`, host: b[1]! };
  return null;
}

/** 資料本體與摘要的 key。 */
export function snapshotDataKeys(platform: SnapshotPlatform, dataBase: string): { main: string; meta: string } {
  if (platform === 'android') return { main: `${dataBase}.tar.zst`, meta: `${dataBase}.meta.json` };
  if (platform === 'windows') return { main: `${dataBase}.json`, meta: `${dataBase}.json` };
  return { main: `${dataBase}.json`, meta: `${dataBase}.meta.json` };
}

async function readJsonObject<T>(s3: S3Client, bucket: string, key: string): Promise<T | null> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await r.Body!.transformToString()) as T;
  } catch {
    return null;
  }
}
async function putJson(s3: S3Client, bucket: string, key: string, body: unknown): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(body), ContentType: 'application/json' }));
}

/** 舊檔名 → 固定的記錄 id(同一個檔案轉幾次都是同一個 id,轉換可以重複執行)。 */
function legacyId(name: string): string {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `legacy-${(h >>> 0).toString(36)}${name.length.toString(36)}`;
}

/** 把 apps/<appId>/ 底下的舊快照補成記錄(已補過的跳過)。 */
async function migrateLegacy(s3: S3Client, bucket: string, tenantId: string, appId: string, have: Set<string>): Promise<SnapshotRecord[]> {
  const prefix = appSnapshotPrefix(tenantId, appId);
  const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: '/' }));
  const out: SnapshotRecord[] = [];
  for (const o of res.Contents ?? []) {
    const name = (o.Key ?? '').slice(prefix.length);
    const info = parseSnapshotName(name);
    if (!info) continue;
    const id = legacyId(name);
    if (have.has(id)) continue;
    const dataBase = `${prefix}${name.replace(/\.tar\.zst$|\.json$/, '')}`;
    const meta = await readJsonObject<{ jobId?: string; createdAt?: string; totalBytes?: number; files?: unknown[]; url?: string }>(
      s3, bucket, snapshotDataKeys(info.platform, dataBase).meta,
    );
    const at = o.LastModified?.toISOString() ?? new Date().toISOString();
    const rec: SnapshotRecord = {
      id,
      name: `自動 · ${info.platform === 'web' ? info.host : info.artifactVersion} · ${at.slice(0, 10)}`,
      platform: info.platform,
      kind: 'auto',
      dataBase,
      ...(info.artifactVersion ? { artifactVersion: info.artifactVersion } : {}),
      ...(info.platform === 'web' ? { url: meta?.url ?? `https://${info.host}/` } : {}),
      display: info.display,
      ...(info.androidVersion ? { androidVersion: info.androidVersion } : {}),
      ...(info.arch ? { arch: info.arch } : {}),
      sizeBytes: info.platform === 'windows' && Number.isFinite(Number(meta?.totalBytes)) ? Number(meta!.totalBytes) : Number(o.Size ?? 0),
      ...(info.platform === 'windows' && Array.isArray(meta?.files) ? { files: meta!.files!.length } : {}),
      ...(meta?.jobId ? { jobId: meta.jobId } : {}),
      createdAt: meta?.createdAt ?? at,
      updatedAt: at,
      legacy: true,
    };
    await putJson(s3, bucket, snapshotRecordKey(tenantId, appId, id), rec);
    out.push(rec);
  }
  return out;
}

/** 列出某個 App 的快照記錄(新到舊)。第一次呼叫時順便轉換舊快照。 */
export async function listSnapshotRecords(s3: S3Client, bucket: string, tenantId: string, appId: string): Promise<SnapshotRecord[]> {
  const prefix = `${appSnapshotPrefix(tenantId, appId)}snapshots/`;
  const keys: string[] = [];
  let token: string | undefined;
  do {
    // Delimiter:snapshots/<id>/ 底下是資料本體(Windows 逐檔可能上萬個),只要第一層的記錄。
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: '/', ContinuationToken: token }));
    for (const o of res.Contents ?? []) if (o.Key?.endsWith('.json')) keys.push(o.Key);
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  const recs = (await Promise.all(keys.map((k) => readJsonObject<SnapshotRecord>(s3, bucket, k))))
    .filter((r): r is SnapshotRecord => !!r && typeof r.id === 'string');
  recs.push(...await migrateLegacy(s3, bucket, tenantId, appId, new Set(recs.map((r) => r.id))));
  return recs.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export async function getSnapshotRecord(s3: S3Client, bucket: string, tenantId: string, appId: string, id: string): Promise<SnapshotRecord | null> {
  if (!SNAPSHOT_ID_RE.test(id)) return null;
  return readJsonObject<SnapshotRecord>(s3, bucket, snapshotRecordKey(tenantId, appId, id));
}

/**
 * 改名 / 改備註 / 改網頁版本。
 * 編輯過的自動快照轉成 manual:使用者既然花心思命名,就不該被下一次自動存檔覆寫。
 */
export async function updateSnapshotRecord(
  s3: S3Client, bucket: string, tenantId: string, appId: string, id: string,
  patch: { name?: unknown; notes?: unknown; webVersion?: unknown },
): Promise<SnapshotRecord | null | 'invalid'> {
  const rec = await getSnapshotRecord(s3, bucket, tenantId, appId, id);
  if (!rec) return null;
  const next: SnapshotRecord = { ...rec };
  if (patch.name !== undefined) {
    const name = typeof patch.name === 'string' ? patch.name.trim() : '';
    if (!name || name.length > 80) return 'invalid';
    next.name = name;
  }
  if (patch.notes !== undefined) {
    if (typeof patch.notes !== 'string' || patch.notes.length > 500) return 'invalid';
    const v = patch.notes.trim();
    if (v) next.notes = v; else delete next.notes;
  }
  if (patch.webVersion !== undefined) {
    if (typeof patch.webVersion !== 'string' || patch.webVersion.length > 80) return 'invalid';
    const v = patch.webVersion.trim();
    if (v) next.webVersion = v; else delete next.webVersion;
  }
  next.kind = 'manual';
  await putJson(s3, bucket, snapshotRecordKey(tenantId, appId, id), next);
  return next;
}

/** 摘要寫回記錄(只改摘要欄位,不動 kind —— 這不是使用者的編輯)。 */
export async function saveSnapshotSummary(
  s3: S3Client, bucket: string, tenantId: string, appId: string, id: string,
  summary: { text: string; modelId: string },
): Promise<SnapshotRecord | null> {
  const rec = await getSnapshotRecord(s3, bucket, tenantId, appId, id);
  if (!rec) return null;
  const next: SnapshotRecord = { ...rec, summary: summary.text.slice(0, 600), summaryModel: summary.modelId, summaryAt: new Date().toISOString() };
  await putJson(s3, bucket, snapshotRecordKey(tenantId, appId, id), next);
  return next;
}

/**
 * 刪一份快照:先刪記錄(之後的任務立刻就選不到它),再刪資料本體。
 * 順序反過來的話,刪到一半時開始的任務會拿到一份缺檔的快照。
 */
export async function deleteSnapshotRecord(s3: S3Client, bucket: string, tenantId: string, appId: string, id: string): Promise<boolean> {
  const rec = await getSnapshotRecord(s3, bucket, tenantId, appId, id);
  if (!rec) return false;
  // dataBase 來自我們自己寫的記錄,但還是確認它在這個 App 底下 —— 被改壞的記錄不能拿來刪別人的東西。
  if (!rec.dataBase.startsWith(appSnapshotPrefix(tenantId, appId))) return false;
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: snapshotRecordKey(tenantId, appId, id) }));
  const keys = snapshotDataKeys(rec.platform, rec.dataBase);
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: keys.main })).catch(() => {});
  if (keys.meta !== keys.main) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: keys.meta })).catch(() => {});
  if (rec.shotKey && rec.shotKey.startsWith(appSnapshotPrefix(tenantId, appId))) {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: rec.shotKey })).catch(() => {});
  }
  // Windows 的逐檔物件(新快照的 snapshots/<id>/ 底下也可能有它們)。
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `${rec.dataBase}/`, ContinuationToken: token }));
    const objs = (res.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (objs.length) await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objs, Quiet: true } }));
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return true;
}

// ── 內容摘要 ────────────────────────────────────────────────────────────────

interface WinManifest {
  createdAt?: string;
  jobId?: string;
  launch?: { exe?: string; args?: string };
  totalBytes?: number;
  roots?: string[];
  files?: Array<{ p: string; s: number; m?: number }>;
  reg?: Array<{ key: string }>;
}
interface AndroidMeta {
  jobId?: string;
  createdAt?: string;
  package?: string;
  image?: string;
  rawBytes?: number;
  archiveBytes?: number;
  locations?: Array<{ path: string; bytes: number }>;
}
interface WebMeta {
  jobId?: string;
  createdAt?: string;
  url?: string;
  bytes?: number;
  cookies?: Array<{ domain: string; name: string; expires: string; httpOnly?: boolean; secure?: boolean }>;
  localStorage?: Array<{ origin: string; keys: number; bytes: number; names?: string[] }>;
  indexedDB?: Array<{ origin: string; name: string; version: number; stores: Array<{ name: string; records: number }> }>;
}

/** 一份快照的內容摘要(快照分頁展開時看的)。各平台只填自己有的欄位。 */
export interface SnapshotDetail {
  platform: SnapshotPlatform;
  jobId?: string;
  createdAt?: string;
  launch?: { exe: string; args: string };
  locations: Array<{ path: string; files?: number; bytes: number }>;
  registry: string[];
  largest: Array<{ path: string; bytes: number }>;
  totalBytes: number;
  files: number;
  package?: string;
  image?: string;
  rawBytes?: number;
  archiveBytes?: number;
  url?: string;
  cookies?: WebMeta['cookies'];
  localStorage?: WebMeta['localStorage'];
  indexedDB?: WebMeta['indexedDB'];
  noMeta?: boolean;
}

/** 純函式:Windows 清單 → 摘要(清單可能有上萬個檔案,不整包回傳)。 */
export function summarizeWinManifest(m: WinManifest, largestN = 15): SnapshotDetail {
  const roots = (m.roots ?? []).filter((r) => typeof r === 'string' && r);
  const lower = roots.map((r) => r.toLowerCase());
  const groups = new Map<string, { files: number; bytes: number }>();
  for (const r of roots) groups.set(r, { files: 0, bytes: 0 });
  const files = Array.isArray(m.files) ? m.files : [];
  for (const f of files) {
    const p = String(f.p ?? '');
    const pl = p.toLowerCase();
    let best = -1;
    for (let i = 0; i < lower.length; i++) {
      const r = lower[i]!;
      if ((pl === r || pl.startsWith(`${r}\\`) || pl.startsWith(`${r}/`)) && (best < 0 || r.length > lower[best]!.length)) best = i;
    }
    const key = best >= 0 ? roots[best]! : p.replace(/[\\/][^\\/]*$/, '');
    const g = groups.get(key) ?? { files: 0, bytes: 0 };
    g.files += 1;
    g.bytes += Number(f.s) || 0;
    groups.set(key, g);
  }
  const largest = [...files]
    .sort((a, b) => (Number(b.s) || 0) - (Number(a.s) || 0))
    .slice(0, largestN)
    .map((f) => ({ path: String(f.p), bytes: Number(f.s) || 0 }));
  return {
    platform: 'windows',
    ...(m.jobId ? { jobId: m.jobId } : {}),
    ...(m.createdAt ? { createdAt: m.createdAt } : {}),
    ...(m.launch?.exe ? { launch: { exe: String(m.launch.exe), args: String(m.launch.args ?? '') } } : {}),
    // 0 個檔案的位置(安裝過程建了又清空的資料夾)不列:不佔空間,只會讓表格看起來有東西。
    locations: [...groups.entries()].map(([path, g]) => ({ path, ...g })).filter((l) => l.files > 0).sort((a, b) => b.bytes - a.bytes),
    registry: (m.reg ?? []).map((r) => String(r.key)).filter(Boolean),
    largest,
    totalBytes: Number(m.totalBytes) || files.reduce((a, f) => a + (Number(f.s) || 0), 0),
    files: files.length,
  };
}

function summarizeAndroid(meta: AndroidMeta | null): SnapshotDetail {
  if (!meta) return { platform: 'android', locations: [], registry: [], largest: [], totalBytes: 0, files: 0, noMeta: true };
  return {
    platform: 'android',
    ...(meta.jobId ? { jobId: meta.jobId } : {}),
    ...(meta.createdAt ? { createdAt: meta.createdAt } : {}),
    ...(meta.package ? { package: meta.package } : {}),
    ...(meta.image ? { image: meta.image } : {}),
    ...(Number.isFinite(meta.rawBytes) ? { rawBytes: Number(meta.rawBytes) } : {}),
    ...(Number.isFinite(meta.archiveBytes) ? { archiveBytes: Number(meta.archiveBytes) } : {}),
    locations: (meta.locations ?? []).filter((l) => l && typeof l.path === 'string').map((l) => ({ path: l.path, bytes: Number(l.bytes) || 0 })).sort((a, b) => b.bytes - a.bytes),
    registry: [],
    largest: [],
    totalBytes: Number(meta.rawBytes) || 0,
    files: 0,
  };
}

function summarizeWeb(meta: WebMeta | null): SnapshotDetail {
  if (!meta) return { platform: 'web', locations: [], registry: [], largest: [], totalBytes: 0, files: 0, noMeta: true };
  return {
    platform: 'web',
    ...(meta.jobId ? { jobId: meta.jobId } : {}),
    ...(meta.createdAt ? { createdAt: meta.createdAt } : {}),
    ...(meta.url ? { url: meta.url } : {}),
    cookies: (meta.cookies ?? []).map((c) => ({ domain: c.domain, name: c.name, expires: c.expires, httpOnly: !!c.httpOnly, secure: !!c.secure })),
    localStorage: (meta.localStorage ?? []).map((o) => ({ origin: o.origin, keys: o.keys, bytes: o.bytes, names: (o.names ?? []).slice(0, 50) })),
    indexedDB: meta.indexedDB ?? [],
    locations: [],
    registry: [],
    largest: [],
    totalBytes: Number(meta.bytes) || 0,
    files: 0,
  };
}

export async function getSnapshotDetail(s3: S3Client, bucket: string, tenantId: string, appId: string, id: string): Promise<SnapshotDetail | null> {
  const rec = await getSnapshotRecord(s3, bucket, tenantId, appId, id);
  if (!rec) return null;
  const { meta } = snapshotDataKeys(rec.platform, rec.dataBase);
  if (rec.platform === 'windows') {
    const m = await readJsonObject<WinManifest>(s3, bucket, meta);
    return m ? summarizeWinManifest(m) : { platform: 'windows', locations: [], registry: [], largest: [], totalBytes: 0, files: 0, noMeta: true };
  }
  if (rec.platform === 'android') return summarizeAndroid(await readJsonObject<AndroidMeta>(s3, bucket, meta));
  return summarizeWeb(await readJsonObject<WebMeta>(s3, bucket, meta));
}

// ── 送出任務時的快照計畫 ──────────────────────────────────────────────────────

export class SnapshotPlanError extends Error {}

/**
 * 決定這次任務「從哪一份還原、存到哪一份」。
 *
 * 規則(與使用者確認過的):
 *   - 指定了 id → 從那份開始。版本與解析度必須相符(版本由呼叫端依回傳的 artifactVersion 鎖定)。
 *     pass 後只在 update=true 時存回同一份 —— 預設不存,避免手動登入好的狀態被蓋掉。
 *   - 沒指定、use=true(舊寫法)→ 用符合版本與解析度的最新一份。
 *   - 乾淨開始且 save 不是 false → pass 時自動存;同一版本(與解析度)只保留最新一份自動快照,
 *     所以沿用既有那份自動快照的位置覆寫,沒有才建新的。
 *   - manual → 建一份新的手動快照,測試人員按「存成快照」才存(可與 id 併用:從某份開始再存成新的)。
 */
export function planSnapshot(opts: {
  tenantId: string;
  appId: string;
  platform: SnapshotPlatform;
  display: string;
  artifactVersion?: string;
  buildLabel?: string;
  url?: string;
  androidVersion?: string;
  request?: JobSnapshot;
  records: SnapshotRecord[];
  now?: Date;
}): { plan: JobSnapshotPlan; lockArtifact?: string } {
  const { tenantId, appId, platform, display, request: req = {}, records } = opts;
  const now = opts.now ?? new Date();
  const plan: JobSnapshotPlan = {};
  const same = (r: SnapshotRecord) => r.platform === platform && r.display === display;
  let restore: SnapshotRecord | undefined;
  if (req.id) {
    restore = records.find((r) => r.id === req.id);
    if (!restore) throw new SnapshotPlanError('找不到選擇的快照(可能已被刪除)');
    if (restore.platform !== platform) throw new SnapshotPlanError(`這份快照是 ${restore.platform} 的,不能用在這個執行環境`);
    if (restore.display !== display) throw new SnapshotPlanError(`這份快照的解析度是 ${restore.display},與這次的 ${display} 不同`);
  } else if (req.use) {
    restore = records.find((r) => same(r) && (platform === 'web' || r.artifactVersion === opts.artifactVersion));
  }
  const lockArtifact = restore && platform !== 'web' ? restore.artifactVersion : undefined;
  const artifactVersion = lockArtifact ?? opts.artifactVersion;
  if (restore) plan.restore = { id: restore.id, dataBase: restore.dataBase, name: restore.name };

  const template = (id: string, kind: 'auto' | 'manual', name: string, extra: Partial<SnapshotRecord> = {}): Record<string, unknown> => ({
    id, name, kind, platform, display,
    ...(artifactVersion && platform !== 'web' ? { artifactVersion } : {}),
    ...(opts.buildLabel && platform !== 'web' ? { buildLabel: opts.buildLabel } : {}),
    ...(platform === 'web' && opts.url ? { url: opts.url } : {}),
    ...(opts.androidVersion && platform === 'android' ? { androidVersion: opts.androidVersion } : {}),
    ...extra,
  });
  const dayLabel = now.toISOString().slice(0, 10);
  const what = platform === 'web' ? (safeHost(opts.url) || 'web') : (opts.buildLabel || artifactVersion || '');

  if (req.manual) {
    const id = newSnapshotId(now.getTime());
    plan.target = {
      id, dataBase: snapshotDataBase(tenantId, appId, id), recordKey: snapshotRecordKey(tenantId, appId, id),
      on: 'request', kind: 'manual',
      record: template(id, 'manual', req.manual.name, {
        preparedBy: 'manual',
        ...(req.manual.notes ? { notes: req.manual.notes } : {}),
        ...(req.manual.webVersion && platform === 'web' ? { webVersion: req.manual.webVersion } : {}),
      }),
    };
    plan.manualMinutes = req.manual.minutes ?? 30;
  } else if (req.prepare) {
    // AI 準備環境:每次都存成一份新的(使用者命名);AI 宣告「可以開始玩了」(pass)時存。
    const id = newSnapshotId(now.getTime());
    plan.target = {
      id, dataBase: snapshotDataBase(tenantId, appId, id), recordKey: snapshotRecordKey(tenantId, appId, id),
      on: 'pass', kind: 'manual', prepare: true,
      record: template(id, 'manual', req.prepare.name, {
        preparedBy: 'ai',
        ...(req.prepare.notes ? { notes: req.prepare.notes } : {}),
        ...(req.prepare.webVersion && platform === 'web' ? { webVersion: req.prepare.webVersion } : {}),
      }),
    };
  } else if (restore) {
    if (req.update) {
      plan.target = {
        id: restore.id, dataBase: restore.dataBase, recordKey: snapshotRecordKey(tenantId, appId, restore.id),
        on: 'pass', kind: restore.kind,
        // 沿用原記錄(名稱、備註、網頁版本、legacy 旗標都保留),只更新版本等環境欄位。
        record: { ...restore, ...template(restore.id, restore.kind, restore.name) },
      };
    }
  } else if (req.save !== false) {
    const existing = records.find((r) => r.kind === 'auto' && same(r)
      && (platform === 'web' ? safeHost(r.url) === safeHost(opts.url) : r.artifactVersion === artifactVersion));
    const id = existing?.id ?? newSnapshotId(now.getTime());
    plan.target = {
      id,
      dataBase: existing?.dataBase ?? snapshotDataBase(tenantId, appId, id),
      recordKey: snapshotRecordKey(tenantId, appId, id),
      on: 'pass', kind: 'auto',
      record: template(id, 'auto', `自動 · ${what} · ${dayLabel}`, existing?.legacy ? { legacy: true } : {}),
    };
  }
  return { plan, ...(lockArtifact ? { lockArtifact } : {}) };
}

function safeHost(url?: string): string {
  try { return url ? new URL(url).hostname.toLowerCase() : ''; } catch { return ''; }
}
