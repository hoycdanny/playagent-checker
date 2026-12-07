import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { tenantPrefix } from './tenantCredentials.js';

/**
 * Windows 版本的「安裝檔資訊」:上傳的 exe / zip 裡面是什麼。
 *
 * 版本清單原本只有一個標籤(沒填就是「(未標記版本)」),看不出這一版到底是哪個檔、哪個版本號。
 * 這裡直接讀 S3 上的檔案(只用 Range 讀需要的部分,不把幾 GB 的安裝檔整個載入):
 *  - exe:PE 標頭(32/64 位元、建置時間、有沒有數位簽章)+ 版本資源(產品名稱、公司、檔案 / 產品版本)
 *         + 安裝程式類型(Inno / NSIS / InstallShield…,與主機 winHostMain.ps1 的 InstallerKind 同一套特徵字串)。
 *  - zip:中央目錄 → 檔案數、解開後大小、裡面最大的幾個 exe。
 * 讀完存成 artifacts/<id>/info.json(同一個檔案不會再變,之後直接讀快取)。
 * 測試主機實際怎麼裝、開了哪個 exe,由主機寫 artifacts/<id>/host-info.json,這裡一併帶回。
 */

export interface PeVersionStrings {
  productName?: string;
  fileDescription?: string;
  companyName?: string;
  fileVersion?: string;
  productVersion?: string;
  originalFilename?: string;
  internalName?: string;
  legalCopyright?: string;
}

export interface ArtifactInspect {
  v: 1;
  file: { name: string; bytes: number; kind: 'exe' | 'zip'; modifiedAt?: string };
  pe?: {
    machine?: 'x86' | 'x64' | 'arm64' | string;
    builtAt?: string;
    signed: boolean;
    /** VS_FIXEDFILEINFO 的數字版本(a.b.c.d)。 */
    fileVersion?: string;
    productVersion?: string;
    strings?: PeVersionStrings;
  };
  /** 安裝程式類型(inno / nsis / installshield / wixburn / squirrel / advinst / sevenzip / unknown)。 */
  installer?: string;
  zip?: { entries: number; totalBytes?: number; exes: Array<{ path: string; bytes: number }> };
  inspectedAt: string;
  error?: string;
}

export interface HostInstallInfo {
  jobId?: string;
  at?: string;
  installerKind?: string;
  method?: string;
  interactive?: boolean;
  gameExe?: string;
  gameArgs?: string;
  exeCount?: number;
  exes?: Array<{ path: string; bytes: number; version?: string; product?: string }>;
}

const INFO_FILE = 'info.json';
const HOST_INFO_FILE = 'host-info.json';
const HEAD_BYTES = 16 * 1024 * 1024;
const TAIL_BYTES = 4 * 1024 * 1024;
const RSRC_MAX = 8 * 1024 * 1024;

/** 與 agent/winHostMain.ps1 InstallerKind 相同的特徵字串(順序有意義:Inno 先於 NSIS)。 */
const INSTALLER_SIGS: Array<[string, string[]]> = [
  ['inno', ['Inno Setup Setup Data', 'Inno Setup Messages', 'InnoSetupLdrWindow']],
  ['nsis', ['Nullsoft Install System', 'NullsoftInst', 'nsis.sf.net']],
  ['installshield', ['InstallShield']],
  ['wixburn', ['.wixburn', 'WixBundle']],
  ['squirrel', ['SquirrelSetup', 'Squirrel.Windows']],
  ['advinst', ['Advanced Installer']],
  ['sevenzip', [';!@Install@!UTF-8!', '7-Zip SFX', '7zS.sfx']],
];

export function installerKindOf(buffers: Buffer[]): string {
  const text = buffers.map((b) => b.toString('latin1')).join('');
  for (const [kind, sigs] of INSTALLER_SIGS) if (sigs.some((s) => text.includes(s))) return kind;
  return 'unknown';
}

const MACHINES: Record<number, string> = { 0x14c: 'x86', 0x8664: 'x64', 0xaa64: 'arm64' };

interface Section { va: number; vsize: number; rawSize: number; rawPtr: number }

/** PE 標頭。buf 至少要含整個標頭與節區表(檔案開頭 64 KB 通常足夠)。 */
export function parsePeHeaders(buf: Buffer): {
  machine: string; builtAt?: string; signed: boolean; rsrc?: { rva: number; size: number; fileOffset: number };
} | null {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) return null; // MZ
  const pe = buf.readUInt32LE(0x3c);
  if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x00004550) return null; // PE\0\0
  const machineId = buf.readUInt16LE(pe + 4);
  const nSections = buf.readUInt16LE(pe + 6);
  const stamp = buf.readUInt32LE(pe + 8);
  const optSize = buf.readUInt16LE(pe + 20);
  const opt = pe + 24;
  if (opt + optSize > buf.length) return null;
  const magic = buf.readUInt16LE(opt);
  const dd = opt + (magic === 0x20b ? 112 : 96);
  const dir = (i: number) => (dd + i * 8 + 8 <= opt + optSize ? { rva: buf.readUInt32LE(dd + i * 8), size: buf.readUInt32LE(dd + i * 8 + 4) } : { rva: 0, size: 0 });
  const res = dir(2);
  const sec = dir(4); // 安全性目錄(Authenticode):有值 = 帶數位簽章
  const sections: Section[] = [];
  const st = opt + optSize;
  for (let i = 0; i < nSections && st + i * 40 + 40 <= buf.length; i++) {
    const o = st + i * 40;
    sections.push({ vsize: buf.readUInt32LE(o + 8), va: buf.readUInt32LE(o + 12), rawSize: buf.readUInt32LE(o + 16), rawPtr: buf.readUInt32LE(o + 20) });
  }
  let rsrc: { rva: number; size: number; fileOffset: number } | undefined;
  if (res.rva && res.size) {
    const s = sections.find((x) => res.rva >= x.va && res.rva < x.va + Math.max(x.vsize, x.rawSize));
    if (s) rsrc = { rva: res.rva, size: res.size, fileOffset: s.rawPtr + (res.rva - s.va) };
  }
  // 建置時間:0 或明顯不合理(重現性建置會填雜湊)就不顯示。
  const builtAt = stamp > 946684800 && stamp < 4102444800 ? new Date(stamp * 1000).toISOString() : undefined;
  return { machine: MACHINES[machineId] ?? `0x${machineId.toString(16)}`, ...(builtAt ? { builtAt } : {}), signed: sec.size > 0, ...(rsrc ? { rsrc } : {}) };
}

/** 在資源區段裡找 RT_VERSION(16)的第一筆資料,回傳它在 rsrcBuf 裡的位置。 */
function findVersionResource(rsrcBuf: Buffer, rsrcRva: number): { off: number; size: number } | null {
  const entries = (dirOff: number) => {
    if (dirOff + 16 > rsrcBuf.length) return [];
    const n = rsrcBuf.readUInt16LE(dirOff + 12) + rsrcBuf.readUInt16LE(dirOff + 14);
    const out: Array<{ id: number; named: boolean; target: number; isDir: boolean }> = [];
    for (let i = 0; i < n && dirOff + 16 + i * 8 + 8 <= rsrcBuf.length; i++) {
      const e = dirOff + 16 + i * 8;
      const name = rsrcBuf.readUInt32LE(e);
      const data = rsrcBuf.readUInt32LE(e + 4);
      out.push({ id: name & 0xffff, named: (name & 0x80000000) !== 0, target: data & 0x7fffffff, isDir: (data & 0x80000000) !== 0 });
    }
    return out;
  };
  const type = entries(0).find((e) => !e.named && e.id === 16 && e.isDir);
  if (!type) return null;
  const name = entries(type.target)[0];
  if (!name) return null;
  let leaf = name;
  if (name.isDir) {
    const lang = entries(name.target)[0];
    if (!lang) return null;
    leaf = lang;
  }
  if (leaf.isDir || leaf.target + 16 > rsrcBuf.length) return null;
  const dataRva = rsrcBuf.readUInt32LE(leaf.target);
  const size = rsrcBuf.readUInt32LE(leaf.target + 4);
  const off = dataRva - rsrcRva;
  if (off < 0 || off + size > rsrcBuf.length) return null;
  return { off, size };
}

interface VerBlock { key: string; value: Buffer; wType: number; children: VerBlock[] }

/** VS_VERSIONINFO 樹(長度、值長度、型別、UTF-16 鍵名,4 位元組對齊)。 */
function parseVerBlock(buf: Buffer, off: number, end: number, depth = 0): VerBlock | null {
  if (off + 6 > end || depth > 6) return null;
  const len = buf.readUInt16LE(off);
  const valLen = buf.readUInt16LE(off + 2);
  const wType = buf.readUInt16LE(off + 4);
  const blockEnd = Math.min(end, off + len);
  if (len < 6 || blockEnd <= off) return null;
  let p = off + 6;
  let key = '';
  while (p + 1 < blockEnd) {
    const c = buf.readUInt16LE(p);
    p += 2;
    if (c === 0) break;
    key += String.fromCharCode(c);
  }
  p = (p + 3) & ~3;
  const vBytes = wType === 1 ? valLen * 2 : valLen;
  const value = buf.subarray(p, Math.min(blockEnd, p + vBytes));
  p = (p + vBytes + 3) & ~3;
  const children: VerBlock[] = [];
  while (p + 6 <= blockEnd) {
    const child = parseVerBlock(buf, p, blockEnd, depth + 1);
    if (!child) break;
    children.push(child);
    const clen = buf.readUInt16LE(p);
    if (clen === 0) break;
    p = (p + clen + 3) & ~3;
  }
  return { key, value, wType, children };
}

const STRING_KEYS: Record<string, keyof PeVersionStrings> = {
  ProductName: 'productName', FileDescription: 'fileDescription', CompanyName: 'companyName',
  FileVersion: 'fileVersion', ProductVersion: 'productVersion', OriginalFilename: 'originalFilename',
  InternalName: 'internalName', LegalCopyright: 'legalCopyright',
};

/** 版本資源 → 數字版本 + 字串表(取第一個字串表;英文 / 中文都一樣讀)。 */
export function parseVersionInfo(data: Buffer): { fileVersion?: string; productVersion?: string; strings: PeVersionStrings } | null {
  const root = parseVerBlock(data, 0, data.length);
  if (!root || root.key !== 'VS_VERSION_INFO') return null;
  const out: { fileVersion?: string; productVersion?: string; strings: PeVersionStrings } = { strings: {} };
  const f = root.value;
  if (f.length >= 24 && f.readUInt32LE(0) === 0xfeef04bd) {
    const v = (ms: number, ls: number) => `${ms >>> 16}.${ms & 0xffff}.${ls >>> 16}.${ls & 0xffff}`;
    out.fileVersion = v(f.readUInt32LE(8), f.readUInt32LE(12));
    out.productVersion = v(f.readUInt32LE(16), f.readUInt32LE(20));
  }
  const sfi = root.children.find((c) => c.key === 'StringFileInfo');
  const table = sfi?.children[0];
  for (const s of table?.children ?? []) {
    const k = STRING_KEYS[s.key];
    if (!k) continue;
    const text = s.value.toString('utf16le').replace(/\0+$/g, '').replace(/\s+/g, ' ').trim();
    if (text) out.strings[k] = text.slice(0, 200);
  }
  return out;
}

/** zip 尾端 → 中央目錄位置;解析中央目錄 → 檔案清單。 */
export function parseZipDirectory(tail: Buffer, tailStart: number): { cdOffset: number; cdSize: number; entries: number } | null {
  for (let i = tail.length - 22; i >= 0 && i >= tail.length - 65_557; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      return { entries: tail.readUInt16LE(i + 10), cdSize: tail.readUInt32LE(i + 12), cdOffset: tail.readUInt32LE(i + 16) };
    }
  }
  void tailStart;
  return null;
}
export function parseZipEntries(cd: Buffer): Array<{ path: string; bytes: number }> {
  const out: Array<{ path: string; bytes: number }> = [];
  let p = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
    const flags = cd.readUInt16LE(p + 8);
    const size = cd.readUInt32LE(p + 24);
    const nLen = cd.readUInt16LE(p + 28);
    const xLen = cd.readUInt16LE(p + 30);
    const cLen = cd.readUInt16LE(p + 32);
    const raw = cd.subarray(p + 46, p + 46 + nLen);
    // bit 11 = 檔名是 UTF-8;否則多半是本地字碼頁,用 latin1 至少不會壞掉。
    const path = (flags & 0x800) !== 0 ? raw.toString('utf8') : raw.toString('latin1');
    out.push({ path, bytes: size });
    p += 46 + nLen + xLen + cLen;
  }
  return out;
}

async function readRange(s3: S3Client, bucket: string, key: string, start: number, endIncl: number): Promise<Buffer> {
  const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=${start}-${endIncl}` }));
  const body = r.Body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
  return Buffer.from(body?.transformToByteArray ? await body.transformToByteArray() : new Uint8Array());
}

async function readJson<T>(s3: S3Client, bucket: string, key: string): Promise<T | null> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const text = await (r.Body as { transformToString: () => Promise<string> }).transformToString();
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** 讀檔並分析(不讀快取)。 */
export async function inspectArtifactObject(
  s3: S3Client,
  bucket: string,
  key: string,
  bytes: number,
  modifiedAt?: string,
): Promise<ArtifactInspect> {
  const name = key.split('/').pop() ?? key;
  const kind: 'exe' | 'zip' = /\.zip$/i.test(name) ? 'zip' : 'exe';
  const base: ArtifactInspect = { v: 1, file: { name, bytes, kind, ...(modifiedAt ? { modifiedAt } : {}) }, inspectedAt: new Date().toISOString() };
  if (bytes <= 0) return { ...base, error: 'empty' };
  try {
    if (kind === 'zip') {
      const tailLen = Math.min(bytes, 70_000);
      const tail = await readRange(s3, bucket, key, bytes - tailLen, bytes - 1);
      const eocd = parseZipDirectory(tail, bytes - tailLen);
      if (!eocd) return { ...base, error: 'zip 目錄讀不到' };
      // ZIP64(超過 4 GB / 65535 個檔)欄位是 0xFFFFFFFF:只回檔案數,不讀清單。
      if (eocd.cdOffset === 0xffffffff || eocd.cdSize > RSRC_MAX) return { ...base, zip: { entries: eocd.entries, exes: [] } };
      const cd = await readRange(s3, bucket, key, eocd.cdOffset, eocd.cdOffset + eocd.cdSize - 1);
      const list = parseZipEntries(cd);
      const exes = list.filter((e) => /\.exe$/i.test(e.path)).sort((a, b) => b.bytes - a.bytes).slice(0, 12);
      return { ...base, zip: { entries: list.length || eocd.entries, totalBytes: list.reduce((s, e) => s + e.bytes, 0), exes } };
    }
    const head = await readRange(s3, bucket, key, 0, Math.min(bytes, HEAD_BYTES) - 1);
    const tail = bytes > HEAD_BYTES ? await readRange(s3, bucket, key, Math.max(HEAD_BYTES, bytes - TAIL_BYTES), bytes - 1) : Buffer.alloc(0);
    const installer = installerKindOf([head, tail]);
    const h = parsePeHeaders(head);
    if (!h) return { ...base, installer, error: '不是 Windows 執行檔(PE)' };
    let version: ReturnType<typeof parseVersionInfo> = null;
    if (h.rsrc && h.rsrc.size > 0) {
      const size = Math.min(h.rsrc.size, RSRC_MAX);
      const rs = h.rsrc.fileOffset + size <= head.length
        ? head.subarray(h.rsrc.fileOffset, h.rsrc.fileOffset + size)
        : await readRange(s3, bucket, key, h.rsrc.fileOffset, Math.min(bytes, h.rsrc.fileOffset + size) - 1);
      const loc = findVersionResource(rs, h.rsrc.rva);
      if (loc) version = parseVersionInfo(rs.subarray(loc.off, loc.off + loc.size));
    }
    return {
      ...base,
      installer,
      pe: {
        machine: h.machine,
        ...(h.builtAt ? { builtAt: h.builtAt } : {}),
        signed: h.signed,
        ...(version?.fileVersion ? { fileVersion: version.fileVersion } : {}),
        ...(version?.productVersion ? { productVersion: version.productVersion } : {}),
        ...(version && Object.keys(version.strings).length ? { strings: version.strings } : {}),
      },
    };
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * 一個版本(artifacts/<artifactId>/)的安裝檔資訊 + 主機安裝紀錄。
 * 有快取且檔案沒換(大小相同)就直接回快取。
 */
export async function getArtifactInfo(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  artifactId: string,
): Promise<{ inspect: ArtifactInspect | null; host: HostInstallInfo | null }> {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(artifactId)) throw new Error('artifactId 格式不正確');
  const prefix = `${tenantPrefix(tenantId)}artifacts/${artifactId}/`;
  const list = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
  const objs = list.Contents ?? [];
  const file = objs
    .filter((o) => /\.(exe|zip)$/i.test(o.Key ?? ''))
    .sort((a, b) => (b.Size ?? 0) - (a.Size ?? 0))[0];
  const host = objs.some((o) => o.Key === `${prefix}${HOST_INFO_FILE}`) ? await readJson<HostInstallInfo>(s3, bucket, `${prefix}${HOST_INFO_FILE}`) : null;
  if (!file?.Key) return { inspect: null, host };
  const cached = objs.some((o) => o.Key === `${prefix}${INFO_FILE}`) ? await readJson<ArtifactInspect>(s3, bucket, `${prefix}${INFO_FILE}`) : null;
  if (cached && cached.v === 1 && cached.file?.bytes === (file.Size ?? 0) && cached.file?.name === file.Key.split('/').pop() && !cached.error) {
    return { inspect: cached, host };
  }
  const inspect = await inspectArtifactObject(s3, bucket, file.Key, file.Size ?? 0, file.LastModified?.toISOString());
  if (!inspect.error) {
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}${INFO_FILE}`, Body: JSON.stringify(inspect), ContentType: 'application/json' })).catch(() => {});
  }
  return { inspect, host };
}
