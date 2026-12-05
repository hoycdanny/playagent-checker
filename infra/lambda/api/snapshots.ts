import { S3Client, ListObjectsV2Command, DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand } from '@aws-sdk/client-s3';

/**
 * per-app 快照(清單、內容摘要、刪除)。
 *
 * 快照是「可測起點」,有三種:
 *
 * - **Android 容器**:一份已安裝、而且走過登入／新手教學的 Redroid `/data`
 *   (`snap-….tar.zst` 單一物件 + `snap-….meta.json` 摘要)。省的是 AI 每次重走
 *   「啟動器 → 更新 → 登入 → 新手教學」的幾十步 VLM 呼叫。見 docs/design/emulator-snapshot.md。
 *   主機端由 infra/lambda/engine/emulator/run.sh 建立與還原。
 * - **Windows(GameLift Streams)**:安裝程式與啟動器裝出來的檔案 + 登錄檔
 *   (`winsnap-….json` 清單 + `winsnap-…/f/` 底下逐檔的物件)。省的**就是**安裝:
 *   啟動器型的 PC 遊戲每次要下載好幾 GB。主機端由 agent/windowsSnapshot.mjs 建立與還原。
 * - **Web**:瀏覽器的 cookie、localStorage、IndexedDB(`websnap-….json` 完整狀態 +
 *   `websnap-….meta.json` 摘要)。省的是登入與教學。由 agent/webSnapshot.mjs 建立與還原。
 *
 * 這裡只負責讓使用者看得到、刪得掉。摘要**不含任何值**(cookie / localStorage 的值就是登入 token)。
 */

/** Android 快照檔名的形狀(與 run.sh 的 SNAP_KEY 必須一致)。 */
const NAME_RE = /^snap-(.+)-([0-9][0-9.]*)-([a-z0-9_]+)-(\d+)x(\d+)\.tar\.zst$/;
/** Windows 快照清單檔名的形狀(與 agent/windowsSnapshot.mjs 的 snapBase 必須一致)。 */
const WIN_NAME_RE = /^winsnap-(.+)-win(\d{4})-(\d+)x(\d+)\.json$/;
/** Web 快照檔名的形狀(與 agent/webSnapshot.mjs 的 webSnapBase 必須一致)。主機名只會是 [a-z0-9.-]。 */
const WEB_NAME_RE = /^websnap-([a-z0-9.-]+)-(\d+)x(\d+)\.json$/;

export type SnapshotPlatform = 'android' | 'windows' | 'web';

export interface SnapshotInfo {
  name: string;
  platform: SnapshotPlatform;
  /** 這份快照是用哪個產物版本建的(job.json 的 artifactVersion)。Web 沒有產物,放空字串。 */
  artifactVersion: string;
  /** Android 版本;Windows 快照放 OS 版本(例 2022);Web 放空字串。 */
  androidVersion: string;
  arch: string;
  /** 解析度(Android / Windows)或視埠(Web)。 */
  display: string;
  /** Web:快照屬於哪個網站(主機名)。 */
  host?: string;
  sizeBytes: number;
  updatedAt: string;
  /** Windows:檔案數。 */
  files?: number;
  /** 最後一次建立 / 重存這份快照的任務(舊的 Android 快照沒有摘要,就沒有這個欄位)。 */
  jobId?: string;
  /** 摘要裡記的建立時間(updatedAt 是 S3 物件時間,兩者通常相同)。 */
  createdAt?: string;
}

export function appSnapshotPrefix(tenantId: string, appId: string): string {
  return `tenants/${tenantId}/apps/${appId}/`;
}

/**
 * 解析快照檔名。認不出來回 null。
 *
 * 為什麼要小心:`artifactVersion` 本身含連字號(例如 `art-mva92xdd-s6il77`),所以不能
 * 單純用 `split('-')`。靠後面幾段(版本、架構、解析度)的形狀錨定,讓貪婪的
 * 第一組回溯到正確的邊界。`.meta.json` 摘要刻意比對不到(解析度後面緊接 `.json`)。
 */
export function parseSnapshotName(name: string): SnapshotInfo | null {
  const base = { name, sizeBytes: 0, updatedAt: '' };
  const m = NAME_RE.exec(name);
  if (m) {
    return { ...base, platform: 'android', artifactVersion: m[1]!, androidVersion: m[2]!, arch: m[3]!, display: `${m[4]}x${m[5]}` };
  }
  const w = WIN_NAME_RE.exec(name);
  if (w) {
    return { ...base, platform: 'windows', artifactVersion: w[1]!, androidVersion: w[2]!, arch: 'x64', display: `${w[3]}x${w[4]}` };
  }
  const b = WEB_NAME_RE.exec(name);
  if (b) {
    return { ...base, platform: 'web', artifactVersion: '', androidVersion: '', arch: '', display: `${b[2]}x${b[3]}`, host: b[1]! };
  }
  return null;
}

/** 摘要物件的 key:Android 與 Web 是另一個小檔;Windows 的清單本身就是摘要的來源。 */
export function snapshotMetaKey(prefix: string, info: SnapshotInfo): string {
  if (info.platform === 'android') return `${prefix}${info.name.replace(/\.tar\.zst$/, '')}.meta.json`;
  if (info.platform === 'web') return `${prefix}${info.name.replace(/\.json$/, '')}.meta.json`;
  return `${prefix}${info.name}`;
}

async function readJsonObject<T>(s3: S3Client, bucket: string, key: string): Promise<T | null> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await r.Body!.transformToString()) as T;
  } catch {
    return null;
  }
}

/** agent/windowsSnapshot.mjs 寫的清單(只列這裡會用到的欄位)。 */
interface WinManifest {
  createdAt?: string;
  jobId?: string;
  artifactVersion?: string;
  launch?: { exe?: string; args?: string };
  totalBytes?: number;
  roots?: string[];
  files?: Array<{ p: string; s: number; m?: number }>;
  reg?: Array<{ key: string }>;
}

/** run.sh 寫的 Android 摘要。 */
interface AndroidMeta {
  jobId?: string;
  createdAt?: string;
  package?: string;
  image?: string;
  rawBytes?: number;
  archiveBytes?: number;
  locations?: Array<{ path: string; bytes: number }>;
}

/** agent/webSnapshot.mjs 寫的 Web 摘要(summarizeWebState + 外層欄位)。 */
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
  /** 建立(最後一次重存)這份快照的任務。 */
  jobId?: string;
  createdAt?: string;
  /** Windows:還原後啟動什麼。 */
  launch?: { exe: string; args: string };
  /** 依位置分組:每個位置幾個檔案、多大(Android 只有大小)。 */
  locations: Array<{ path: string; files?: number; bytes: number }>;
  /** 登錄機碼(Windows)。 */
  registry: string[];
  /** 最大的幾個檔案(看出大小是被什麼撐起來的)。 */
  largest: Array<{ path: string; bytes: number }>;
  totalBytes: number;
  files: number;
  /** Android:快照裡的 App 包名、Redroid 映像、壓縮前 / 後大小。 */
  package?: string;
  image?: string;
  rawBytes?: number;
  archiveBytes?: number;
  /** Web:起始網址與瀏覽器儲存的內容(只有名稱與數量)。 */
  url?: string;
  cookies?: WebMeta['cookies'];
  localStorage?: WebMeta['localStorage'];
  indexedDB?: WebMeta['indexedDB'];
  /** 舊快照沒有摘要(建於摘要功能之前)。 */
  noMeta?: boolean;
}

/**
 * 純函式:把 Windows 清單整理成摘要。清單可能有上萬個檔案,不整包回傳給前端。
 * 檔案歸到「最長符合的根目錄」;找不到根目錄的(舊清單)歸到它自己的上一層。
 */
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
    // 0 個檔案的位置(安裝過程建了又清空的資料夾)不列:它們不佔空間,只會讓表格看起來有東西。
    locations: [...groups.entries()]
      .map(([path, g]) => ({ path, ...g }))
      .filter((l) => l.files > 0)
      .sort((a, b) => b.bytes - a.bytes),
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
    locations: (meta.locations ?? [])
      .filter((l) => l && typeof l.path === 'string')
      .map((l) => ({ path: l.path, bytes: Number(l.bytes) || 0 }))
      .sort((a, b) => b.bytes - a.bytes),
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

/** 列出某個 App 的快照(新到舊)。 */
export async function listAppSnapshots(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  appId: string,
): Promise<SnapshotInfo[]> {
  const prefix = appSnapshotPrefix(tenantId, appId);
  const out: SnapshotInfo[] = [];
  let token: string | undefined;
  do {
    // Delimiter:Windows 快照的逐檔物件在 winsnap-…/f/ 底下,可能有上萬個,不要整批列出來。
    const res = await s3.send(new ListObjectsV2Command({
      Bucket: bucket, Prefix: prefix, Delimiter: '/', ContinuationToken: token,
    }));
    for (const o of res.Contents ?? []) {
      const name = (o.Key ?? '').slice(prefix.length);
      // 跳過子路徑與上傳中的 .part(舊版 run.sh 寫暫存 key 再搬正,中斷會留下它)。
      if (!name || name.includes('/')) continue;
      const info = parseSnapshotName(name);
      if (!info) continue;
      out.push({ ...info, sizeBytes: Number(o.Size ?? 0), updatedAt: o.LastModified?.toISOString() ?? '' });
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  // 摘要裡才有「哪個任務建的」;Windows 的大小與檔案數也只在清單裡(清單物件本身只有幾 KB)。
  await Promise.all(out.map(async (item) => {
    const meta = await readJsonObject<{ jobId?: string; createdAt?: string; totalBytes?: number; files?: unknown[] }>(
      s3, bucket, snapshotMetaKey(prefix, item),
    );
    if (!meta) return;
    if (typeof meta.jobId === 'string' && meta.jobId) item.jobId = meta.jobId;
    if (typeof meta.createdAt === 'string') item.createdAt = meta.createdAt;
    if (item.platform === 'windows') {
      if (Number.isFinite(Number(meta.totalBytes))) item.sizeBytes = Number(meta.totalBytes);
      if (Array.isArray(meta.files)) item.files = meta.files.length;
    }
  }));
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * 一份快照的內容摘要。名稱不合形狀、或快照不存在回 null(與刪除同一個理由:值來自 URL)。
 */
export async function getAppSnapshotDetail(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  appId: string,
  name: string,
): Promise<SnapshotDetail | null> {
  const info = parseSnapshotName(name);
  if (!info) return null;
  const prefix = appSnapshotPrefix(tenantId, appId);
  if (info.platform === 'windows') {
    const m = await readJsonObject<WinManifest>(s3, bucket, `${prefix}${name}`);
    return m ? summarizeWinManifest(m) : null;
  }
  if (info.platform === 'android') return summarizeAndroid(await readJsonObject<AndroidMeta>(s3, bucket, snapshotMetaKey(prefix, info)));
  return summarizeWeb(await readJsonObject<WebMeta>(s3, bucket, snapshotMetaKey(prefix, info)));
}

/**
 * 刪一份快照。
 *
 * 只接受認得出形狀的檔名:這個值來自 URL,不驗的話就能用它刪掉該 App 前綴下的任何物件
 * (例如 `../` 或 App 自己的 metadata)。
 *
 * 先刪本體(之後的任務立刻就不會再用它),再刪摘要與 Windows 的 `winsnap-…/f/` 檔案。
 * 順序反過來的話,刪到一半時開始的任務會拿到一份缺檔的快照。
 */
export async function deleteAppSnapshot(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  appId: string,
  name: string,
): Promise<boolean> {
  const info = parseSnapshotName(name);
  if (!info) return false;
  const prefix = appSnapshotPrefix(tenantId, appId);
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}${name}` }));
  if (info.platform !== 'windows') {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: snapshotMetaKey(prefix, info) })).catch(() => {});
    return true;
  }
  const dataPrefix = `${prefix}${name.replace(/\.json$/, '')}/`;
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: dataPrefix, ContinuationToken: token }));
    const keys = (res.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (keys.length) await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }));
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return true;
}
