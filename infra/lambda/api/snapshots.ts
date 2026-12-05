import { S3Client, ListObjectsV2Command, DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand } from '@aws-sdk/client-s3';

/**
 * per-app 快照(清單與刪除)。
 *
 * 快照是「可測起點」,有兩種:
 *
 * - **Android 容器**:一份已安裝、而且走過登入／新手教學的 Redroid `/data`
 *   (`snap-….tar.zst`,單一物件)。它存在的理由不是省安裝時間(實測 APK 下載加安裝只佔
 *   前置的 10 秒),而是省掉 AI 每次重走「啟動器 → 更新 → 登入 → 新手教學」的幾十步 VLM
 *   呼叫,並給測試一個可重現的起點。見 docs/design/emulator-snapshot.md。
 *   主機端由 infra/lambda/engine/emulator/run.sh 建立與還原。
 * - **Windows(GameLift Streams)**:安裝程式與啟動器裝出來的檔案 + 登錄檔
 *   (`winsnap-….json` 清單 + `winsnap-…/f/` 底下逐檔的物件)。這裡省的**就是**安裝:
 *   啟動器型的 PC 遊戲每次要下載好幾 GB。主機端由 agent/windowsSnapshot.mjs 建立與還原。
 *
 * 這裡只負責讓使用者看得到、刪得掉。
 */

/** Android 快照檔名的形狀(與 run.sh 的 SNAP_KEY 必須一致)。 */
const NAME_RE = /^snap-(.+)-([0-9][0-9.]*)-([a-z0-9_]+)-(\d+)x(\d+)\.tar\.zst$/;
/** Windows 快照清單檔名的形狀(與 agent/windowsSnapshot.mjs 的 snapBase 必須一致)。 */
const WIN_NAME_RE = /^winsnap-(.+)-win(\d{4})-(\d+)x(\d+)\.json$/;

export interface SnapshotInfo {
  name: string;
  /** android:Redroid /data;windows:GameLift Streams 主機上的安裝狀態。 */
  platform: 'android' | 'windows';
  /** 這份快照是用哪個產物版本建的(job.json 的 artifactVersion)。 */
  artifactVersion: string;
  /** Android 版本;Windows 快照放 OS 版本(例 2022)。 */
  androidVersion: string;
  arch: string;
  display: string;
  sizeBytes: number;
  updatedAt: string;
  /** Windows:檔案數(清單內容);Android 沒有。 */
  files?: number;
  /** Windows:最後一次建立 / 重存這份快照的任務。 */
  jobId?: string;
  /** Windows:清單裡記的建立時間(updatedAt 是 S3 物件時間,兩者通常相同)。 */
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
 * 第一組回溯到正確的邊界。
 */
export function parseSnapshotName(name: string): SnapshotInfo | null {
  const m = NAME_RE.exec(name);
  if (m) {
    return {
      name,
      platform: 'android',
      artifactVersion: m[1]!,
      androidVersion: m[2]!,
      arch: m[3]!,
      display: `${m[4]}x${m[5]}`,
      sizeBytes: 0,
      updatedAt: '',
    };
  }
  const w = WIN_NAME_RE.exec(name);
  if (w) {
    return {
      name,
      platform: 'windows',
      artifactVersion: w[1]!,
      androidVersion: w[2]!,
      arch: 'x64',
      display: `${w[3]}x${w[4]}`,
      sizeBytes: 0,
      updatedAt: '',
    };
  }
  return null;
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

async function readWinManifestRaw(s3: S3Client, bucket: string, key: string): Promise<WinManifest | null> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await r.Body!.transformToString()) as WinManifest;
  } catch {
    return null;
  }
}

/** Windows 清單裡列表要的欄位(其餘忽略)。 */
async function readWinManifest(s3: S3Client, bucket: string, key: string): Promise<{ totalBytes?: number; files?: number; createdAt?: string; jobId?: string } | null> {
  const m = await readWinManifestRaw(s3, bucket, key);
  if (!m) return null;
  return {
    totalBytes: Number.isFinite(Number(m.totalBytes)) ? Number(m.totalBytes) : undefined,
    files: Array.isArray(m.files) ? m.files.length : undefined,
    ...(typeof m.createdAt === 'string' ? { createdAt: m.createdAt } : {}),
    ...(typeof m.jobId === 'string' && m.jobId ? { jobId: m.jobId } : {}),
  };
}

/** 一份快照的內容摘要(快照分頁展開時看的)。 */
export interface SnapshotDetail {
  /** 建立(最後一次重存)這份快照的任務。 */
  jobId?: string;
  createdAt?: string;
  /** Windows:還原後啟動什麼。 */
  launch?: { exe: string; args: string };
  /** 依位置分組:每個位置幾個檔案、多大。 */
  locations: Array<{ path: string; files: number; bytes: number }>;
  /** 登錄機碼(Windows)。 */
  registry: string[];
  /** 最大的幾個檔案(看出大小是被什麼撐起來的)。 */
  largest: Array<{ path: string; bytes: number }>;
  totalBytes: number;
  files: number;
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
    ...(m.jobId ? { jobId: m.jobId } : {}),
    ...(m.createdAt ? { createdAt: m.createdAt } : {}),
    ...(m.launch?.exe ? { launch: { exe: String(m.launch.exe), args: String(m.launch.args ?? '') } } : {}),
    locations: [...groups.entries()]
      .map(([path, g]) => ({ path, ...g }))
      .sort((a, b) => b.bytes - a.bytes),
    registry: (m.reg ?? []).map((r) => String(r.key)).filter(Boolean),
    largest,
    totalBytes: Number(m.totalBytes) || files.reduce((a, f) => a + (Number(f.s) || 0), 0),
    files: files.length,
  };
}

/**
 * 一份快照的內容摘要。名稱不合形狀回 null(與刪除同一個理由:值來自 URL)。
 * Android 快照是單一 tar.zst,沒有可讀的清單 —— 回 locations 空陣列,前端照實說明。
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
  if (info.platform !== 'windows') return { locations: [], registry: [], largest: [], totalBytes: 0, files: 0 };
  const m = await readWinManifestRaw(s3, bucket, `${appSnapshotPrefix(tenantId, appId)}${name}`);
  if (!m) return null;
  return summarizeWinManifest(m);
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
      const item: SnapshotInfo = {
        ...info,
        sizeBytes: Number(o.Size ?? 0),
        updatedAt: o.LastModified?.toISOString() ?? '',
      };
      if (info.platform === 'windows') {
        // 清單物件本身只有幾 KB;真正的大小寫在清單裡。
        const m = await readWinManifest(s3, bucket, o.Key!);
        if (m?.totalBytes !== undefined) item.sizeBytes = m.totalBytes;
        if (m?.files !== undefined) item.files = m.files;
        if (m?.jobId) item.jobId = m.jobId;
        if (m?.createdAt) item.createdAt = m.createdAt;
      }
      out.push(item);
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * 刪一份快照。
 *
 * 只接受認得出形狀的檔名:這個值來自 URL,不驗的話就能用它刪掉該 App 前綴下的任何物件
 * (例如 `../` 或 App 自己的 metadata)。
 *
 * Windows:先刪清單(之後的任務立刻就不會再用它),再刪 `winsnap-…/f/` 底下的檔案。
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
  if (info.platform === 'windows') {
    const dataPrefix = `${prefix}${name.replace(/\.json$/, '')}/`;
    let token: string | undefined;
    do {
      const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: dataPrefix, ContinuationToken: token }));
      const keys = (res.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (keys.length) await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }));
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
  }
  return true;
}
