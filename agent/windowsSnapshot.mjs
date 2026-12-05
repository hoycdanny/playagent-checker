/**
 * Windows 主機(GameLift Streams)的 per-app 快照:安裝好的遊戲檔案 + 登錄檔。
 *
 * 為什麼需要:啟動器型的 PC 遊戲(例如棕色塵埃2:4 MB 的安裝檔只裝出啟動器,遊戲本體由
 * 啟動器再下載好幾 GB)每次測試都要重新下載。GameLift Streams 的 session 每次都是一台
 * 乾淨的機器,沒有任何東西會留下來。所以裝好之後把「安裝程式與啟動器裝出來的東西」存到
 * S3,下次測試先還原,直接從「已安裝」開始。
 *
 * 跟 Android 快照(engine/emulator/run.sh,整包 /data)的差別:
 *   - Windows 沒有一個可以整包外掛的資料夾。遊戲可能裝在 Program Files、AppData、
 *     LocalLow、ProgramData 任何一處,登入狀態可能在登錄檔裡。所以用「差異」:
 *     安裝前記下這些位置已經有哪些東西(baseline),之後新出現的就是遊戲的。
 *   - 檔案可能好幾 GB,所以不打包成一個 tar(主機要多一倍磁碟,而且整包重傳),
 *     而是逐檔上傳,物件 key 帶「路徑 + 大小 + 修改時間」。遊戲更新後重存時,
 *     沒變的檔案直接沿用上次的物件,只傳有變的。
 *
 * S3 佈局(與 infra/lambda/api/snapshots.ts 的 WIN_NAME_RE 必須一致):
 *   tenants/<t>/apps/<appId>/winsnap-<artifactVersion>-win2022-<w>x<h>.json   清單(最後寫)
 *   tenants/<t>/apps/<appId>/winsnap-<artifactVersion>-win2022-<w>x<h>/f/...  逐檔物件
 * 清單最後才寫:上傳中斷的話清單還是舊的那份(或不存在),讀的人不會拿到缺檔的快照。
 *
 * CLI(由 winHostMain.ps1 呼叫;參數走環境變數,避免 PowerShell 引號問題):
 *   node windowsSnapshot.mjs baseline   安裝 / 還原之前:記下已存在的資料夾與登錄機碼
 *   node windowsSnapshot.mjs diff       回傳 baseline 之後新出現的資料夾(找遊戲程序用)
 *   node windowsSnapshot.mjs restore    還原(回傳啟動目標)
 *   node windowsSnapshot.mjs save       存
 * stdout 的最後一行是 JSON 結果;其他行是給主機 log 的訊息。
 *
 * 環境變數:PA_BUCKET PA_DATA_REGION PA_SNAP_BASE(清單 key 去掉 .json)PA_SNAP_STATE(baseline 檔)
 *   PA_SNAP_EXTRA(; 分隔,一定要納入的資料夾,例如解開安裝檔的目錄)PA_SNAP_EXCLUDE(; 分隔,
 *   一定不納入的資料夾)PA_SNAP_LAUNCH_EXE / PA_SNAP_LAUNCH_ARGS(還原後要啟動什麼)
 *   PA_SNAP_ARTIFACT(產物版本,還原時核對)PA_JOB PA_SNAP_MAX_GB
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { open, readdir, stat, utimes, mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

// ── 純函式(有單元測試的部分) ─────────────────────────────────────────────

/**
 * 新出現的頂層項目若是這些名稱就不收。
 *
 * 它們是系統或我們自己在 session 期間產生的雜訊(暫存、驅動快取、crash dump),
 * 收進去只會讓快照變大,還原時還可能蓋掉這台機器自己的東西。
 */
export const NOISE_NAMES = new Set([
  'temp', 'tmp', '$recycle.bin', 'system volume information', 'config.msi', 'd3dscache',
  'crashdumps', 'nvidia', 'nvidia corporation', 'package cache', 'playagent', 'microsoft',
  'pagefile.sys', 'swapfile.sys', 'hiberfil.sys', 'dumpstack.log', 'dumpstack.log.tmp',
  'windows', 'users', 'perflogs', 'windowsapps', 'packages', 'connecteddevicesplatform',
  'comms', 'peerdistrepub', 'amazon', 'aws', '.aws', 'npm-cache', 'node-gyp',
]);

/** 解析 `reg query <key>` 的輸出,回直接子機碼的完整路徑(不含 key 自己)。 */
export function parseRegQuery(text, key) {
  const self = String(key ?? '').toLowerCase();
  const out = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^HKEY_/i.test(line)) continue;
    if (line.toLowerCase() === self) continue;
    out.push(line);
  }
  return out;
}

/** 不分大小寫的差集:after 裡有、before 裡沒有的。 */
export function newEntries(before, after) {
  const had = new Set((before ?? []).map((s) => String(s).toLowerCase()));
  return (after ?? []).filter((s) => !had.has(String(s).toLowerCase()));
}

/**
 * 檔案在 S3 上的 key:路徑雜湊 + 大小 + 修改時間。
 *
 * 內容沒有變(大小與修改時間都一樣)就是同一個 key,重存時直接沿用,不必重傳。
 * 還原時會把修改時間設回清單裡的值,所以「還原 → 沒更新 → 重存」不會重傳任何東西。
 * 用路徑雜湊而不是路徑本身:路徑可能有中文、空白,也可能長到超過 S3 key 的限制。
 */
export function fileKey(base, path, size, mtimeMs) {
  const h = createHash('sha1').update(String(path).toLowerCase()).digest('hex').slice(0, 24);
  return `${base}/f/${h}-${Number(size)}-${Math.floor(Number(mtimeMs))}`;
}

/** 路徑 a 是否在 b 底下(含相同)。不分大小寫、斜線方向。 */
export function isUnder(a, b) {
  const n = (p) => resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();
  const x = n(a), y = n(b);
  return x === y || x.startsWith(`${y}\\`) || x.startsWith(`${y}/`);
}

/** 這次要納入快照的頂層路徑:新出現的 + 一定要的,扣掉一定不要的與巢狀重複。 */
export function pickRoots(newDirs, extra = [], exclude = []) {
  const all = [...(extra ?? []), ...(newDirs ?? [])].filter(Boolean);
  const kept = [];
  for (const p of all) {
    if ((exclude ?? []).some((x) => x && isUnder(p, x) && !(extra ?? []).some((e) => isUnder(p, e)))) continue;
    if (kept.some((k) => isUnder(p, k))) continue;
    // 新的比較外層:把已收的內層拿掉
    for (let i = kept.length - 1; i >= 0; i--) if (isUnder(kept[i], p)) kept.splice(i, 1);
    kept.push(p);
  }
  return kept;
}

/** 快照清單 key 的主體(不含 .json)。任何一段不合形狀就回 null —— 不要猜。 */
export function snapBase({ tenantId, appId, artifactVersion, width, height }) {
  const ok = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(s);
  if (!ok(tenantId) || !ok(appId) || !ok(artifactVersion)) return null;
  const w = Number(width), h = Number(height);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) return null;
  return `tenants/${tenantId}/apps/${appId}/winsnap-${artifactVersion}-win2022-${w}x${h}`;
}

// ── 主機端(只在 Windows 上跑) ────────────────────────────────────────────

const env = process.env;
const log = (m) => console.log(m);
const mb = (b) => `${(b / 1048576).toFixed(0)} MB`;

/** 要比對的資料夾:遊戲常見的安裝位置與資料位置。PA_SNAP_ROOTS(; 分隔)可整組取代(本機驗證用)。 */
function dirRoots() {
  if (env.PA_SNAP_ROOTS) return splitList(env.PA_SNAP_ROOTS);
  const up = env.USERPROFILE ?? 'C:\\Users\\Administrator';
  const sys = `${env.SystemDrive ?? 'C:'}\\`;
  const list = [
    sys,
    env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData,
    env.LOCALAPPDATA, env.APPDATA, join(up, 'AppData', 'LocalLow'),
    join(up, 'Documents'), join(up, 'Documents', 'My Games'), join(up, 'Saved Games'),
    // 捷徑:安裝程式建的捷徑可能帶啟動參數,還原時一併放回去。
    join(up, 'Desktop'), env.PUBLIC ? join(env.PUBLIC, 'Desktop') : null,
    env.APPDATA ? join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : null,
    env.ProgramData ? join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : null,
  ];
  return [...new Set(list.filter(Boolean))];
}

/** 要比對的登錄位置。Classes 與 Uninstall 是因為它們在已存在的機碼底下,不另外列就比對不到。 */
const REG_ROOTS = [
  'HKCU\\Software',
  'HKCU\\Software\\Classes',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE',
  'HKLM\\SOFTWARE\\WOW6432Node',
  'HKLM\\SOFTWARE\\Classes',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];
const REG_FULL = { HKCU: 'HKEY_CURRENT_USER', HKLM: 'HKEY_LOCAL_MACHINE' };
const regFull = (k) => k.replace(/^(HKCU|HKLM)\\/i, (_, h) => `${REG_FULL[h.toUpperCase()]}\\`);
/** 登錄機碼的雜訊:Windows 與我們自己的工具在 session 期間會建的。 */
const REG_NOISE = /\\(Microsoft|Policies|Classes|WOW6432Node|Wow6432Node|NVIDIA Corporation|Amazon|Clients|RegisteredApplications)$/i;

async function listNames(dir) {
  try {
    return (await readdir(dir)).map((n) => join(dir, n));
  } catch {
    return [];
  }
}

function regChildren(key) {
  try {
    return parseRegQuery(execFileSync('reg', ['query', key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }), regFull(key));
  } catch {
    return [];
  }
}

async function takeBaseline() {
  const dirs = {};
  for (const r of dirRoots()) dirs[r] = await listNames(r);
  const reg = {};
  for (const k of regRoots()) reg[k] = regChildren(k);
  return { at: new Date().toISOString(), dirs, reg };
}

/** PA_SNAP_REG_ROOTS(; 分隔)可整組取代 REG_ROOTS(本機驗證用)。 */
function regRoots() {
  return env.PA_SNAP_REG_ROOTS ? splitList(env.PA_SNAP_REG_ROOTS) : REG_ROOTS;
}

async function computeDiff(base) {
  const dirs = [];
  for (const r of dirRoots()) {
    const now = await listNames(r);
    for (const p of newEntries(base?.dirs?.[r] ?? [], now)) {
      const name = p.split(/[\\/]/).pop().toLowerCase();
      if (NOISE_NAMES.has(name)) continue;
      dirs.push(p);
    }
  }
  const reg = [];
  for (const k of regRoots()) {
    for (const key of newEntries(base?.reg?.[k] ?? [], regChildren(k))) {
      if (REG_NOISE.test(key)) continue;
      reg.push(key);
    }
  }
  return { dirs, reg };
}

/** 走訪檔案;略過 symlink / junction(會繞回系統資料夾,或在還原時指向不存在的地方)。 */
async function walk(root, files, dirs) {
  let st;
  try { st = await stat(root); } catch { return; }
  if (st.isFile()) { files.push({ p: root, s: st.size, m: st.mtimeMs }); return; }
  if (!st.isDirectory()) return;
  let ents;
  try { ents = await readdir(root, { withFileTypes: true }); } catch (e) { log(`略過讀不到的資料夾 ${root}:${e.code ?? e.message}`); return; }
  if (ents.length === 0) dirs.push(root);
  for (const d of ents) {
    if (d.isSymbolicLink()) continue;
    const p = join(root, d.name);
    if (d.isDirectory()) await walk(p, files, dirs);
    else if (d.isFile()) {
      try { const s = await stat(p); files.push({ p, s: s.size, m: s.mtimeMs }); } catch { /* 寫到一半被刪了 */ }
    }
  }
}

async function pool(items, n, fn) {
  let i = 0;
  const errs = [];
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const it = items[i++];
      try { await fn(it); } catch (e) { errs.push({ it, e }); }
    }
  }));
  return errs;
}

function progress(label, total) {
  let done = 0;
  const t0 = Date.now();
  let last = 0;
  return {
    add(n) {
      done += n;
      const now = Date.now();
      if (now - last > 15_000) {
        last = now;
        const s = (now - t0) / 1000;
        log(`${label} ${mb(done)} / ${mb(total)}(${(done / 1048576 / Math.max(1, s)).toFixed(1)} MB/s)`);
      }
    },
    get done() { return done; },
    get seconds() { return Math.round((Date.now() - t0) / 1000); },
  };
}

let s3mod = null;
async function s3() {
  if (!s3mod) {
    const m = await import('@aws-sdk/client-s3');
    s3mod = { m, c: new m.S3Client({ region: env.PA_DATA_REGION || 'us-west-2' }) };
  }
  return s3mod;
}
const BUCKET = () => env.PA_BUCKET;
const PART = 64 << 20;

async function putFile(key, path, size, prog) {
  const { m, c } = await s3();
  if (size <= PART) {
    const body = size === 0 ? Buffer.alloc(0) : readFileSync(path);
    await c.send(new m.PutObjectCommand({ Bucket: BUCKET(), Key: key, Body: body }));
    prog.add(size);
    return;
  }
  const { UploadId } = await c.send(new m.CreateMultipartUploadCommand({ Bucket: BUCKET(), Key: key }));
  const fh = await open(path, 'r');
  try {
    const parts = [];
    for (let n = 1, off = 0; off < size; n++, off += PART) {
      const len = Math.min(PART, size - off);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, off);
      const r = await c.send(new m.UploadPartCommand({ Bucket: BUCKET(), Key: key, UploadId, PartNumber: n, Body: buf }));
      parts.push({ ETag: r.ETag, PartNumber: n });
      prog.add(len);
    }
    await c.send(new m.CompleteMultipartUploadCommand({ Bucket: BUCKET(), Key: key, UploadId, MultipartUpload: { Parts: parts } }));
  } catch (e) {
    await c.send(new m.AbortMultipartUploadCommand({ Bucket: BUCKET(), Key: key, UploadId })).catch(() => {});
    throw e;
  } finally {
    await fh.close();
  }
}

async function getFile(key, path, prog) {
  const { m, c } = await s3();
  const r = await c.send(new m.GetObjectCommand({ Bucket: BUCKET(), Key: key }));
  await mkdir(dirname(path), { recursive: true });
  r.Body.on('data', (d) => prog.add(d.length));
  await pipeline(r.Body, createWriteStream(path));
}

async function listKeys(prefix) {
  const { m, c } = await s3();
  const out = new Set();
  let token;
  do {
    const r = await c.send(new m.ListObjectsV2Command({ Bucket: BUCKET(), Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) out.add(o.Key);
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
}

async function readManifest(base) {
  const { m, c } = await s3();
  try {
    const r = await c.send(new m.GetObjectCommand({ Bucket: BUCKET(), Key: `${base}.json` }));
    return JSON.parse(await r.Body.transformToString());
  } catch (e) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

const splitList = (s) => String(s ?? '').split(';').map((x) => x.trim()).filter(Boolean);

async function cmdBaseline() {
  const b = await takeBaseline();
  writeFileSync(env.PA_SNAP_STATE, JSON.stringify(b));
  const nDirs = Object.values(b.dirs).reduce((a, v) => a + v.length, 0);
  const nReg = Object.values(b.reg).reduce((a, v) => a + v.length, 0);
  return { ok: true, dirs: nDirs, reg: nReg };
}

function loadBaseline() {
  try { return JSON.parse(readFileSync(env.PA_SNAP_STATE, 'utf8')); } catch { return null; }
}

async function cmdDiff() {
  const base = loadBaseline();
  if (!base) return { ok: false, reason: 'no-baseline' };
  const d = await computeDiff(base);
  return { ok: true, ...d };
}

async function cmdSave() {
  const base = env.PA_SNAP_BASE;
  if (!base) return { ok: false, reason: 'no-key' };
  const bl = loadBaseline();
  if (!bl) return { ok: false, reason: 'no-baseline' };
  const t0 = Date.now();
  const diff = await computeDiff(bl);
  // 重存(從快照起跑):還原的登錄機碼已在新的 baseline 裡,diff 找不到,由主機明確帶進來。
  diff.reg = [...diff.reg, ...newEntries(diff.reg, splitList(env.PA_SNAP_EXTRA_REG))];
  const roots = pickRoots(diff.dirs, splitList(env.PA_SNAP_EXTRA), splitList(env.PA_SNAP_EXCLUDE));
  log(`快照範圍:${roots.length} 個位置 —— ${roots.join(' | ')}`);
  log(`快照登錄機碼:${diff.reg.length} 個 —— ${diff.reg.join(' | ')}`);
  const files = [];
  const dirs = [];
  for (const r of roots) await walk(r, files, dirs);
  const total = files.reduce((a, f) => a + f.s, 0);
  const maxBytes = Number(env.PA_SNAP_MAX_GB || 80) * 1024 ** 3;
  if (total > maxBytes) return { ok: false, reason: `too-large ${mb(total)} > ${mb(maxBytes)}` };
  log(`快照內容:${files.length} 個檔案、${mb(total)}`);

  const have = await listKeys(`${base}/f/`);
  const entries = files.map((f) => ({ ...f, k: fileKey(base, f.p, f.s, f.m) }));
  const todo = entries.filter((e) => !have.has(e.k));
  const todoBytes = todo.reduce((a, f) => a + f.s, 0);
  log(`需要上傳 ${todo.length} 個檔案(${mb(todoBytes)});沿用上次的 ${entries.length - todo.length} 個`);
  const prog = progress('快照上傳', todoBytes);
  // 大檔先傳:最後才開始傳的大檔會讓整體時間拉長最多。
  todo.sort((a, b) => b.s - a.s);
  const errs = await pool(todo, 8, (e) => putFile(e.k, e.p, e.s, prog));
  if (errs.length) {
    for (const { it, e } of errs.slice(0, 5)) log(`上傳失敗 ${it.p}:${e.message ?? e}`);
    // 缺檔的快照比沒有快照更糟:還原後遊戲會壞,而且看起來像遊戲的問題。所以不寫清單。
    return { ok: false, reason: `upload-failed ${errs.length} files` };
  }

  // 登錄檔:匯出成 .reg,內容雜湊當 key。
  const reg = [];
  const tmp = join(tmpdir(), `pa-snapreg-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  for (const [i, key] of diff.reg.entries()) {
    const f = join(tmp, `${i}.reg`);
    try {
      execFileSync('reg', ['export', key, f, '/y'], { stdio: 'ignore' });
      const buf = readFileSync(f);
      const k = `${base}/f/reg-${createHash('sha1').update(buf).digest('hex')}`;
      if (!have.has(k)) await putFile(k, f, buf.length, progress('', 0));
      reg.push({ key, k });
    } catch (e) {
      log(`登錄機碼匯出失敗 ${key}:${e.message ?? e}`);
    }
  }
  await rm(tmp, { recursive: true, force: true }).catch(() => {});

  const manifest = {
    version: 1,
    kind: 'windows',
    createdAt: new Date().toISOString(),
    jobId: env.PA_JOB ?? '',
    artifactVersion: env.PA_SNAP_ARTIFACT ?? '',
    launch: { exe: env.PA_SNAP_LAUNCH_EXE ?? '', args: env.PA_SNAP_LAUNCH_ARGS ?? '' },
    totalBytes: total,
    roots,
    dirs,
    files: entries.map((e) => ({ p: e.p, s: e.s, m: Math.floor(e.m), k: e.k })),
    reg,
  };
  const { m, c } = await s3();
  await c.send(new m.PutObjectCommand({ Bucket: BUCKET(), Key: `${base}.json`, Body: JSON.stringify(manifest), ContentType: 'application/json' }));

  // 清掉不再被清單引用的舊檔(遊戲更新後的舊版本)。失敗不影響這份快照。
  const used = new Set([...manifest.files.map((f) => f.k), ...reg.map((r) => r.k)]);
  const stale = [...have].filter((k) => !used.has(k));
  let removed = 0;
  for (let i = 0; i < stale.length; i += 1000) {
    const batch = stale.slice(i, i + 1000);
    try {
      await c.send(new m.DeleteObjectsCommand({ Bucket: BUCKET(), Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }));
      removed += batch.length;
    } catch (e) {
      log(`清理舊檔失敗(不影響快照):${e.message ?? e}`);
      break;
    }
  }
  return {
    ok: true, files: entries.length, totalBytes: total, uploadedBytes: todoBytes,
    reused: entries.length - todo.length, removed, reg: reg.length, seconds: Math.round((Date.now() - t0) / 1000),
  };
}

async function cmdRestore() {
  const base = env.PA_SNAP_BASE;
  if (!base) return { ok: false, reason: 'no-key' };
  const man = await readManifest(base);
  if (!man) return { ok: false, reason: 'none' };
  // 坑六(docs/design/emulator-snapshot.md):key 上的產物版本只是名字,沒有東西綁住內容。
  // 清單裡另外記一份,對不上就不用 —— 用錯的快照會測到一個不是被測對象的東西,而且看不出來。
  if (env.PA_SNAP_ARTIFACT && man.artifactVersion && man.artifactVersion !== env.PA_SNAP_ARTIFACT) {
    return { ok: false, reason: `artifact-mismatch ${man.artifactVersion}` };
  }
  const t0 = Date.now();
  for (const d of man.dirs ?? []) await mkdir(d, { recursive: true }).catch(() => {});
  const prog = progress('快照下載', man.totalBytes ?? 0);
  const files = [...(man.files ?? [])].sort((a, b) => b.s - a.s);
  const errs = await pool(files, 8, async (f) => {
    await getFile(f.k, f.p, prog);
    // 修改時間設回清單裡的值:之後重存時同一個檔案會算出同一個 key,不必重傳。
    const t = new Date(f.m);
    await utimes(f.p, t, t).catch(() => {});
  });
  if (errs.length) {
    for (const { it, e } of errs.slice(0, 5)) log(`下載失敗 ${it.p}:${e.message ?? e}`);
    return { ok: false, reason: `download-failed ${errs.length} files` };
  }
  let regOk = 0;
  const tmp = join(tmpdir(), `pa-snapreg-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  for (const [i, r] of (man.reg ?? []).entries()) {
    const f = join(tmp, `${i}.reg`);
    try {
      await getFile(r.k, f, progress('', 0));
      execFileSync('reg', ['import', f], { stdio: 'ignore' });
      regOk++;
    } catch (e) {
      log(`登錄機碼還原失敗 ${r.key}:${e.message ?? e}`);
    }
  }
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
  const exe = man.launch?.exe ?? '';
  // 還原完卻找不到要啟動的程式 = 壞快照。不要硬跑:AI 會從桌面開始測,結果看起來像遊戲壞了。
  if (!exe || !existsSync(exe)) return { ok: false, reason: `launch-missing ${exe}` };
  return {
    ok: true, files: files.length, totalBytes: man.totalBytes ?? 0, reg: regOk,
    seconds: Math.round((Date.now() - t0) / 1000), createdAt: man.createdAt, jobId: man.jobId,
    launch: man.launch,
    // 主機要用:找遊戲程序(收掉才能重存)、重存時的範圍(這些位置在新的 baseline 裡,diff 找不到)。
    roots: man.roots ?? [],
    regKeys: (man.reg ?? []).map((r) => r.key),
  };
}

async function main(cmd) {
  const fn = { baseline: cmdBaseline, diff: cmdDiff, save: cmdSave, restore: cmdRestore }[cmd];
  if (!fn) return { ok: false, reason: `unknown command ${cmd}` };
  return fn();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv[2])
    .then((r) => { console.log(JSON.stringify(r)); })
    .catch((e) => { console.log(JSON.stringify({ ok: false, reason: `error ${e?.message ?? e}` })); });
}
