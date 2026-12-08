import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { tenantPrefix } from './tenantCredentials.js';
import { normalizeWindowsEc2, type WindowsEc2Tier } from './windowsEc2Options.js';
import { GEN_LOCALES, type GenLocale } from './genLocale.js';
import { DeviceOptionError, parseAndroidVersion, parseFormFactor, redroidImage } from './deviceOptions.js';
import { effectiveState, isTerminal, type TaskState } from './status.js';
import { parseMetricExclude } from './report/metricSelect.js';
import { GENRE_ACCEPTANCE_TAG } from './report/genreAcceptance.js';
import type { DomItem } from './domSpec.js';

/** 網頁測試可選的瀏覽器引擎(Playwright 官方映像內建;見 agent/playwrightClient.mjs)。 */
export const WEB_BROWSERS = ['chromium', 'firefox', 'webkit'] as const;
export type WebBrowser = (typeof WEB_BROWSERS)[number];
import { computeUsageSpend, PricingError, resolvePrice, type TokenUsage } from './pricing.js';

export const BACKENDS = ['web', 'emulator', 'windows', 'devicefarm', 'attached'] as const;
export type Backend = (typeof BACKENDS)[number];

export class ValidationError extends Error {}

/** cloud = 雲端供給裝置;attached = 使用者本地裝置。由 backend 推導。 */
export type Locality = 'cloud' | 'attached';
export function localityOf(backend: Backend): Locality {
  return backend === 'attached' ? 'attached' : 'cloud';
}

export interface JobRecord {
  jobId: string;
  tenantId: string;
  backend: Backend;
  locality: Locality;
  category: 'test' | 'exploration';
  appId: string;
  caseId: string;
  /** 執行當下被測 App 的產物版本快照(供趨勢判斷「有無被測變更」,Req 12.2)。 */
  artifactVersion?: string;
  /** 使用者選的 VLM 模型(分析畫面)。 */
  vlmModel?: string;
  /** 使用者選的 Agent 模型(控制遊戲)。 */
  agentModel?: string;
  /** 使用者選的 Subagent 模型(子代理)。 */
  subagentModel?: string;
  /** 步數上限(未設=無上限)。 */
  maxSteps?: number;
  /** 預算上限(美元;未設=無上限)。 */
  budgetUsd?: number;
  /** Device Farm 執行時長:1 = 單段(140 分鐘收尾);N = 最多 N 段連線接續;0 = 不限段數。未設 = 1。 */
  maxSegments?: number;
  /** 自管主機(Android 容器 / Windows)的最長執行時間(小時,1~72);到時主機自動終止。 */
  maxHours?: number;
  /** Windows 執行主機:gamelift(預設,開機快、磁碟固定)或 ec2(GPU 主機,磁碟與 GPU 等級可選)。 */
  windowsHost?: 'gamelift' | 'ec2';
  /** Windows EC2 主機設定(windowsHost=ec2 才有)。 */
  windowsEc2?: { tier: WindowsEc2Tier; diskGb: number };
  /** 畫面解析度(Windows:GameLift Streams 虛擬螢幕;寬高偶數、總像素 ≤ 1920×1080)。 */
  display?: JobDisplay;
  /** 快照計畫:從哪一份還原、存到哪一份(API 解析好的;見 JobSnapshotPlan)。 */
  snapshot?: JobSnapshotPlan;
  /** 被測產物的完整 S3 key(emulator userdata 據此拉 APK)。 */
  artifactKey?: string;
  /** 這次測的版本標籤(顯示用;artifactVersion 是產物 id,不好讀)。 */
  artifactLabel?: string;
  /** 案例任務描述(emulator runner 給 VLM 的目標)。 */
  caseTask?: string;
  /**
   * 案例宣告的弱網條件(例 'latency=1000,loss=5')。
   * 提交時從案例 YAML 解析一次並快照在此,emulator 的 run.sh 與 web 的 engine 都讀這一份 ——
   * 兩邊各自解析會讓同一個案例在不同後端得到不同條件。
   */
  network?: string;
  /** 案例 dom: 區塊(網頁 DOM 準備 / 檢查 / 禁止;見 domSpec.ts)。runner 照做,報告照判。 */
  dom?: DomItem[];
  /** guest ABI(emulator 選主機架構;預設 arm64-v8a)。 */
  abi?: string;
  /** Android 包名(OBB 推送與自動啟動遊戲用)。 */
  package?: string;
  /** 被測平台(android/ios;Device Farm 據此選裝置與 Appium automationName)。 */
  platform?: string;
  /** 提交時使用者選的 Device Farm 實體裝置 ARN(engine 依此挑真機而非取第一台)。 */
  deviceArn?: string;
  /** 提交時選的裝置機型名稱(顯示用;實際挑機以 deviceArn 為準)。 */
  deviceModel?: string;
  /** 提交時選的 Android 版本(顯示用;deviceArn 已隱含版本)。 */
  osVersion?: string;
  /** 模擬器:要跑的 Android 版本(顯示用)。 */
  androidVersion?: string;
  /** 模擬器:解析好的容器映像名(userdata 直接用,不自己組)。 */
  androidImage?: string;
  /** Device Farm:挑機時限定手機或平板(ANY = 不限)。 */
  formFactor?: string;
  /** 提交時的 UI 語系快照;agent 依此語言輸出文字。未帶 = zh-Hant 行為。 */
  locale?: GenLocale;
  /** 提交時選的共用知識庫 id 快照(執行時據此讀取並注入 Markdown)。 */
  knowledgeBaseIds?: string[];
  /** 提交時 App 的遊戲類型快照(主類型在前);報告引擎據此合併 GenreProfile。 */
  genres?: string[];
  /** 提交時取消勾選的類型專屬指標 id(沒帶 = 全部追蹤)。報告引擎與 AI 觀測欄位都照這份清單過濾。 */
  metricExclude?: string[];
  /** 提交時採用的驗收標準(PA-AS-1.1 起加入類型驗收項目;舊任務沒有 = 1.0)。 */
  acceptanceStandard?: string;
  /** 網頁測試的瀏覽器引擎(沒有 = chromium)。 */
  browser?: WebBrowser;
  /** 提交時所用知識庫的快照(報告依執行當時的知識庫計算,之後修改/封存不影響舊報告)。 */
  kbSnapshot?: KbSnapshot[];
  /** 操作行為(控制方案)快照:案例指定或依類型建議;runner 據此限定手勢與注入操作說明。 */
  controls?: JobControls;
  /** 本次執行所用的案例版本(不可變,YYYY-MMDD-HHmm-SSss);報告/溯源依此讀取當時的案例內容。 */
  caseVersion?: string;
  /** 該版本的案例名稱快照。 */
  caseName?: string;
  /** 案例帶結構化測項(items:)—— 執行時以測項為主、作為權威停止條件。 */
  scripted?: boolean;
  /** 送出任務的使用者(email;沒有 email 時為 Cognito sub)。舊任務沒有。 */
  submittedBy?: string;
  /** 送出者的 Cognito sub(email 改了也追得到同一個人)。 */
  submittedBySub?: string;
  createdAt: string;
}

export interface JobDisplay {
  width: number;
  height: number;
}

/**
 * 送出任務時的快照選項(請求端)。詳見 infra/lambda/api/snapshots.ts 開頭的說明。
 *
 * - id:從哪一份快照開始(快照分頁的那一份;選了就會鎖定它的版本)。
 * - use:舊的寫法 —— 沒有指定 id 時,改用「符合目前版本與解析度的最新一份」。
 * - update:從快照開始且 pass 時,把結果存回同一份(預設不存,避免手動登入好的狀態被蓋掉)。
 * - save:乾淨安裝 pass 時要不要自動存一份(預設要;同一版本只保留最新一份自動快照)。
 * - manual:手動建立快照模式 —— AI 不操作,由測試人員接管畫面(例如登入 Google),
 *   按「存成快照」才存並結束任務。
 */
export interface JobSnapshot {
  id?: string;
  use?: boolean;
  update?: boolean;
  save?: boolean;
  manual?: { name: string; notes?: string; webVersion?: string; minutes?: number };
  /**
   * 交給 AI 準備環境:AI 把遊戲開到可以開始玩的畫面(等下載 / 更新、關公告、跳過開場),
   * 完成後自動存成一份新的快照(用這裡的名稱;之後可以改名)。不需要測試案例。
   */
  prepare?: { name: string; notes?: string; webVersion?: string };
}

/**
 * API 解析後寫進 job.json 的快照計畫(主機與 runner 只讀這份,不自己猜 key)。
 * dataBase = 快照資料的 S3 key 去掉副檔名(Android +.tar.zst、Windows +.json 與 /f/、Web +.json)。
 */
export interface JobSnapshotPlan {
  restore?: { id: string; dataBase: string; name: string };
  target?: {
    id: string;
    dataBase: string;
    /** 快照記錄的 key(主機存好資料後寫它)。 */
    recordKey: string;
    /** pass:任務 pass 時存;request:測試人員按下「存成快照」才存。 */
    on: 'pass' | 'request';
    kind: 'auto' | 'manual';
    /** 記錄的範本(名稱、版本等);主機補上大小、時間、任務 id 後寫入。 */
    record: Record<string, unknown>;
    /** AI 準備環境:Windows 上遊戲本體跑起來過就存(下載幾十 GB 後中途結束也不要白費)。 */
    prepare?: boolean;
  };
  /** 手動模式的時間上限(分鐘);到了沒按存檔就結束、不存。 */
  manualMinutes?: number;
}

/**
 * 解析 snapshot 欄位。
 *
 * 有快照的後端:emulator(Redroid /data,run.sh)、windows(安裝後的遊戲檔案 + 登錄檔,
 * agent/windowsSnapshot.mjs)與 web(瀏覽器的 cookie / localStorage / IndexedDB,
 * agent/webSnapshot.mjs)。帶到別的後端時回 undefined 而不是悄悄存起來,
 * 否則使用者會以為自己勾了卻完全沒作用(與 androidVersion/formFactor 同一個原則)。
 * 兩個旗標都沒給就回 undefined,讓 job.json 保持乾淨、由主機端的預設決定。
 */
export function parseSnapshot(raw: unknown, backend: Backend): JobSnapshot | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (backend !== 'emulator' && backend !== 'windows' && backend !== 'web') return undefined;
  if (typeof raw !== 'object') throw new ValidationError('snapshot 必須是 { id, use, update, save, manual } 物件');
  const r = raw as Record<string, unknown>;
  const flag = (name: 'use' | 'save' | 'update'): boolean | undefined => {
    const v = r[name];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'boolean') throw new ValidationError(`snapshot.${name} 必須是 true/false`);
    return v;
  };
  const use = flag('use');
  const save = flag('save');
  const update = flag('update');
  let id: string | undefined;
  if (r['id'] !== undefined && r['id'] !== null && r['id'] !== '') {
    if (typeof r['id'] !== 'string' || !SNAP_ID_RE.test(r['id'])) throw new ValidationError('snapshot.id 格式不正確');
    id = r['id'];
  }
  let manual: JobSnapshot['manual'];
  if (r['manual'] !== undefined && r['manual'] !== null) {
    const m = r['manual'] as Record<string, unknown>;
    if (typeof m !== 'object') throw new ValidationError('snapshot.manual 必須是 { name, notes, minutes } 物件');
    const name = typeof m['name'] === 'string' ? m['name'].trim() : '';
    if (!name) throw new ValidationError('手動建立快照需要名稱(snapshot.manual.name)');
    if (name.length > 80) throw new ValidationError('快照名稱最多 80 字');
    const notes = typeof m['notes'] === 'string' ? m['notes'].trim().slice(0, 500) : '';
    const webVersion = typeof m['webVersion'] === 'string' ? m['webVersion'].trim().slice(0, 80) : '';
    const rawMin = Number(m['minutes'] ?? 30);
    if (!Number.isInteger(rawMin) || rawMin < 5 || rawMin > 180) throw new ValidationError('手動建立快照的時間上限必須是 5~180 分鐘');
    manual = { name, ...(notes ? { notes } : {}), ...(webVersion ? { webVersion } : {}), minutes: rawMin };
  }
  let prepare: JobSnapshot['prepare'];
  if (r['prepare'] !== undefined && r['prepare'] !== null) {
    const m = r['prepare'] as Record<string, unknown>;
    if (typeof m !== 'object') throw new ValidationError('snapshot.prepare 必須是 { name, notes } 物件');
    if (manual) throw new ValidationError('snapshot.manual 與 snapshot.prepare 只能擇一');
    const name = typeof m['name'] === 'string' ? m['name'].trim() : '';
    if (!name) throw new ValidationError('AI 準備環境需要快照名稱(snapshot.prepare.name)');
    if (name.length > 80) throw new ValidationError('快照名稱最多 80 字');
    const notes = typeof m['notes'] === 'string' ? m['notes'].trim().slice(0, 500) : '';
    const webVersion = typeof m['webVersion'] === 'string' ? m['webVersion'].trim().slice(0, 80) : '';
    prepare = { name, ...(notes ? { notes } : {}), ...(webVersion ? { webVersion } : {}) };
  }
  if (use === undefined && save === undefined && update === undefined && !id && !manual && !prepare) return undefined;
  return {
    ...(id ? { id } : {}),
    ...(use !== undefined ? { use } : {}),
    ...(save !== undefined ? { save } : {}),
    ...(update !== undefined ? { update } : {}),
    ...(manual ? { manual } : {}),
    ...(prepare ? { prepare } : {}),
  };
}

/** 快照記錄 id(snapshots.ts 的 newSnapshotId / legacy id 都符合)。 */
export const SNAP_ID_RE = /^(snap|legacy)-[a-z0-9-]{4,40}$/;

/** GameLift Streams 單一 session 總像素上限(1920×1080)。 */
export const WINDOWS_MAX_PIXELS = 2_073_600;

/**
 * 解析度校驗:寬高為 320~4096 的偶數;Windows 另限總像素 ≤ 2,073,600。
 *
 * 模擬器(Redroid)也吃這個值 —— 容器裡沒有真正的「機型」概念,畫面尺寸決定 App 走
 * 手機版面還是平板版面,所以「用模擬器測平板」就是給它平板解析度。
 * emulator-userdata.sh 本來就會讀 job.json 的 display,但先前這裡只對 windows 放行,
 * 等於那條路永遠拿不到值、固定跑 1080×1920。
 */
export function parseDisplay(raw: unknown, backend: Backend): JobDisplay | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (backend !== 'windows' && backend !== 'emulator') return undefined;
  if (typeof raw !== 'object') throw new ValidationError('display 必須是 { width, height }');
  const r = raw as Record<string, unknown>;
  const width = Number(r['width']);
  const height = Number(r['height']);
  const ok = (n: number) => Number.isInteger(n) && n >= 320 && n <= 4096 && n % 2 === 0;
  if (!ok(width) || !ok(height)) throw new ValidationError('解析度寬高必須是 320~4096 的偶數');
  // 總像素上限只是 GameLift Streams 的限制,模擬器沒有這條。
  if (backend === 'windows' && width * height > WINDOWS_MAX_PIXELS) {
    throw new ValidationError(`Windows 解析度總像素不可超過 ${WINDOWS_MAX_PIXELS}(1920×1080);${width}×${height} 太大`);
  }
  return { width, height };
}

export interface JobControls {
  ids: string[];
  source: 'case' | 'genre';
}

export interface KbSnapshot {
  id: string;
  name: string;
  genre?: string;
  version?: string;
  revision?: number;
  builtin?: boolean;
  markdown?: string;
  reportSpec?: unknown;
}

function jobsPrefix(tenantId: string): string {
  return `${tenantPrefix(tenantId)}jobs/`;
}
function jobKey(tenantId: string, jobId: string): string {
  return `${jobsPrefix(tenantId)}${jobId}/job.json`;
}
function statusKeyFor(tenantId: string, jobId: string): string {
  return `${jobsPrefix(tenantId)}${jobId}/status.json`;
}
export function cancelKey(tenantId: string, jobId: string): string {
  return `${jobsPrefix(tenantId)}${jobId}/cancel.json`;
}
/** 即時畫面幀 key(runner 持續覆寫的最新一幀;web=JPEG、真機=PNG,前端 <img> 皆可顯示)。 */
export function liveFrameKey(tenantId: string, jobId: string): string {
  return `${jobsPrefix(tenantId)}${jobId}/live`;
}
function configKey(tenantId: string, jobId: string): string {
  return `${jobsPrefix(tenantId)}${jobId}/config.json`;
}
function reportKey(tenantId: string, jobId: string): string {
  return `${jobsPrefix(tenantId)}${jobId}/report.json`;
}
/** 測試結論快取(由報告引擎依驗收標準算出;列表、任務詳情、報告共用同一個結論)。 */
export function verdictKey(tenantId: string, jobId: string): string {
  return `${jobsPrefix(tenantId)}${jobId}/verdict.json`;
}

export type Verdict = 'PASS' | 'PASS_WITH_RISK' | 'FAIL' | 'BLOCKED';

/** verdict.json 內容。standard / reportAt 不符就重算(驗收標準改版或報告重寫)。 */
export interface VerdictRecord {
  standard: string;
  verdict: Verdict;
  reason: { zh: string; en: string };
  /** 必要項目通過數 / 總數。 */
  must: { passed: number; total: number };
  /** 判定所依據的 report.json generatedAt。 */
  reportAt?: string;
  computedAt: string;
}

/**
 * 任務的「結果」:有測試結論就用結論(pass / pass_risk / fail / blocked),否則用執行狀態
 * (running / queued / error / cancelled …)。所有「通過率 / 失敗數」都用這個,和報告封面一致。
 */
export function outcomeOf(t: { state: string; verdict?: { status: Verdict } }): string {
  switch (t.verdict?.status) {
    case 'PASS': return 'pass';
    case 'PASS_WITH_RISK': return 'pass_risk';
    case 'FAIL': return 'fail';
    case 'BLOCKED': return 'blocked';
    default: return t.state;
  }
}

export async function writeVerdict(s3: S3Client, bucket: string, tenantId: string, jobId: string, rec: VerdictRecord): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: verdictKey(tenantId, jobId), Body: JSON.stringify(rec), ContentType: 'application/json' }));
}

interface SubmitInput {
  backend: Backend;
  appId: string;
  /** 要測哪一個版本(App builds[] 的 artifactId);未指定 = App 目前使用中的版本。 */
  buildId?: string;
  caseId: string;
  category: 'test' | 'exploration';
  /** 使用者選的 VLM 模型(分析畫面/判座標);未指定則引擎用預設。 */
  vlmModel?: string;
  /** 使用者選的 Agent 模型(控制遊戲/決策);未指定則引擎用預設。 */
  agentModel?: string;
  /** 使用者選的 Subagent 模型(輔助子任務);未指定則引擎用預設。 */
  subagentModel?: string;
  /** 選用的共用知識庫 id(可多選,Slot + RTP 疊加)。 */
  knowledgeBaseIds?: string[];
  /** 取消勾選(不追蹤)的類型專屬指標 id;通用指標不能關(見 report/metricSelect.ts)。 */
  metricExclude?: string[];
  /** 網頁測試的瀏覽器引擎(沒帶 = chromium)。 */
  browser?: WebBrowser;
  /** 指定執行的案例版本;未指定則用案例目前使用中的版本。 */
  caseVersion?: string;
  /** 步數上限;未指定或 <=0 代表「無上限」。 */
  maxSteps?: number;
  /** 預算上限(美元);未指定或 <=0 代表「無上限」。 */
  budgetUsd?: number;
  /** Device Farm 執行時長(段數;見 JobRecord.maxSegments)。 */
  maxSegments?: number;
  /** 自管主機最長執行時間(小時)。 */
  maxHours?: number;
  windowsHost?: 'gamelift' | 'ec2';
  windowsEc2?: { tier: WindowsEc2Tier; diskGb: number };
  /** Windows 畫面解析度。 */
  display?: JobDisplay;
  /** 模擬器:per-app /data 快照旗標。 */
  snapshot?: JobSnapshot;
  /** Device Farm:使用者明選的實體裝置 ARN(engine 依此挑真機而非取第一台)。 */
  deviceArn?: string;
  /** Device Farm:所選機型名稱(顯示用)。 */
  deviceModel?: string;
  /** Device Farm:所選 Android 版本(顯示用;deviceArn 已隱含版本)。 */
  osVersion?: string;
  /** 模擬器:要跑的 Android 版本(決定 Redroid image tag)。 */
  androidVersion?: string;
  /** Device Farm:要挑手機還是平板(ANY = 不限)。 */
  formFactor?: string;
  /** 提交時的 UI 語系(五選一);其他值丟棄。 */
  locale?: GenLocale;
}

/** 提交前校驗請求形狀(存在性校驗於 core 內另做,需 S3)。 */
export function validateSubmit(body: unknown): SubmitInput {
  if (typeof body !== 'object' || body === null) {
    throw new ValidationError('請求主體必須是物件');
  }
  const b = body as Record<string, unknown>;
  const backend = b['backend'];
  if (typeof backend !== 'string' || !(BACKENDS as readonly string[]).includes(backend)) {
    throw new ValidationError(`backend 必須是 ${BACKENDS.join('/')} 之一`);
  }
  const appId = b['appId'];
  const caseId = b['caseId'];
  if (typeof appId !== 'string' || appId === '') throw new ValidationError('appId 為必填');
  // 手動建立快照不跑測試案例(AI 不操作),所以不需要 caseId。
  // AI 準備環境也一樣:用內建的準備流程當任務目標。
  const manualSnap = !!(b['snapshot'] && typeof b['snapshot'] === 'object'
    && ((b['snapshot'] as Record<string, unknown>)['manual'] || (b['snapshot'] as Record<string, unknown>)['prepare']));
  if (!manualSnap && (typeof caseId !== 'string' || caseId === '')) throw new ValidationError('caseId 為必填');
  if (manualSnap && caseId !== undefined && caseId !== null && caseId !== '' && typeof caseId !== 'string') throw new ValidationError('caseId 格式不正確');
  const category = b['category'] === 'exploration' ? 'exploration' : 'test';
  const vlmModel = typeof b['vlmModel'] === 'string' ? b['vlmModel'] : undefined;
  const agentModel = typeof b['agentModel'] === 'string' ? b['agentModel'] : undefined;
  const subagentModel = typeof b['subagentModel'] === 'string' ? b['subagentModel'] : undefined;
  // 知識庫 id 陣列(可多選);只收安全字串 id。
  const rawKbIds = b['knowledgeBaseIds'];
  const knowledgeBaseIds = Array.isArray(rawKbIds)
    ? rawKbIds.filter((x): x is string => typeof x === 'string' && /^[a-zA-Z0-9_-]+$/.test(x))
    : undefined;
  // 取消勾選的指標:只收安全 id、去重、限量;不認得的 id 之後會被引擎忽略(不報錯,換類型後舊勾選不該擋送出)。
  const metricExclude = parseMetricExclude(b['metricExclude']);
  // 網頁測試的瀏覽器引擎;只有 web 執行環境用得到。沒帶 = chromium(舊行為)。
  const rawBrowser = b['browser'];
  if (rawBrowser !== undefined && rawBrowser !== null && !(WEB_BROWSERS as readonly unknown[]).includes(rawBrowser)) {
    throw new ValidationError(`browser 必須是 ${WEB_BROWSERS.join(' / ')} 之一`);
  }
  const browser = typeof rawBrowser === 'string' && rawBrowser !== 'chromium' ? (rawBrowser as WebBrowser) : undefined;
  // 步數/預算上限:僅收「有限正數」;空/0/負/非數 一律視為無上限(不帶入)。
  const rawMaxSteps = Number(b['maxSteps']);
  const maxSteps = Number.isFinite(rawMaxSteps) && rawMaxSteps > 0 ? Math.floor(rawMaxSteps) : undefined;
  const rawBudget = Number(b['budgetUsd']);
  const budgetUsd = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : undefined;
  // 執行時長(只有 Device Farm 有 150 分鐘連線上限):0..20 的整數;其他值拒絕。
  const rawSegments = b['maxSegments'];
  let maxSegments: number | undefined;
  if (rawSegments !== undefined && rawSegments !== null && rawSegments !== '') {
    const n = Number(rawSegments);
    if (!Number.isInteger(n) || n < 0 || n > 20) throw new ValidationError('maxSegments 必須是 0~20 的整數(0 = 不限段數)');
    if (backend === 'devicefarm' && n !== 1) maxSegments = n;
  }
  const rawHours = b['maxHours'];
  let maxHours: number | undefined;
  if (rawHours !== undefined && rawHours !== null && rawHours !== '') {
    const n = Number(rawHours);
    if (!Number.isInteger(n) || n < 1 || n > 72) throw new ValidationError('maxHours 必須是 1~72 的整數');
    if (backend === 'emulator' || backend === 'windows') maxHours = n;
  }
  // 要測的版本(App 的 builds[] 之一);格式與產物 id 相同。存在性由 core 解析時確認。
  const rawBuild = b['buildId'];
  const buildId =
    typeof rawBuild === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(rawBuild) ? rawBuild : undefined;
  const display = parseDisplay(b['display'], backend as Backend);
  // Windows 執行主機:只有 windows 後端有意義;其他值一律當 GameLift(預設)。
  const windowsHost = backend === 'windows' && b['windowsHost'] === 'ec2' ? ('ec2' as const) : undefined;
  const snapshot = parseSnapshot(b['snapshot'], backend as Backend);
  // Device Farm 裝置選擇(僅 devicefarm 後端有意義;其他後端即使帶了也不落 job)。
  // deviceArn 需符合 Device Farm ARN 形狀,避免注入任意值。
  const rawDeviceArn = b['deviceArn'];
  // Device Farm 公有裝置 ARN 的 account 欄位為空(如 arn:aws:devicefarm:us-west-2::device:XXXX),
  // 故 account 段允許空或數字。
  const deviceArn =
    backend === 'devicefarm' &&
    typeof rawDeviceArn === 'string' &&
    /^arn:aws:devicefarm:[a-z0-9-]+:\d*:device:[A-Za-z0-9-]+$/.test(rawDeviceArn)
      ? rawDeviceArn
      : undefined;
  const deviceModel =
    backend === 'devicefarm' && typeof b['deviceModel'] === 'string' && b['deviceModel'] !== ''
      ? (b['deviceModel'] as string)
      : undefined;
  const osVersion =
    backend === 'devicefarm' && typeof b['osVersion'] === 'string' && b['osVersion'] !== ''
      ? (b['osVersion'] as string)
      : undefined;
  // 大量測系統穩定度:讓送出任務時能指定 OS 版本與機型。
  //   - 模擬器:androidVersion 決定 Redroid image tag(白名單,見 deviceOptions.ts)
  //   - Device Farm:formFactor 決定挑手機還是平板(真機池兩種都有,先前被硬編碼成只挑手機)
  // 兩個欄位都只在對應後端有意義;帶到別的後端會回 undefined 而不是悄悄存起來,
  // 否則使用者會以為自己選了卻完全沒作用。
  let androidVersion: string | undefined;
  let formFactor: string | undefined;
  try {
    androidVersion = parseAndroidVersion(b['androidVersion'], backend);
    formFactor = parseFormFactor(b['formFactor'], backend);
  } catch (err) {
    if (err instanceof DeviceOptionError) throw new ValidationError(err.message);
    throw err;
  }
  // 指定案例版本(可選;不帶則用案例目前使用中的版本)。
  const rawCaseVersion = b['caseVersion'];
  if (rawCaseVersion !== undefined && rawCaseVersion !== null && rawCaseVersion !== '') {
    if (typeof rawCaseVersion !== 'string' || !/^\d{4}-\d{4}-\d{4}-\d{4}$/.test(rawCaseVersion)) {
      throw new ValidationError('caseVersion 格式不正確(YYYY-MMDD-HHmm-SSss)');
    }
  }
  const caseVersion = typeof rawCaseVersion === 'string' && rawCaseVersion !== '' ? rawCaseVersion : undefined;
  const locale =
    typeof b['locale'] === 'string' && (GEN_LOCALES as readonly string[]).includes(b['locale'])
      ? (b['locale'] as GenLocale)
      : undefined;
  return {
    ...(caseVersion ? { caseVersion } : {}),
    backend: backend as Backend,
    appId,
    ...(buildId ? { buildId } : {}),
    caseId: typeof caseId === 'string' ? caseId : '',
    category,
    ...(vlmModel ? { vlmModel } : {}),
    ...(agentModel ? { agentModel } : {}),
    ...(subagentModel ? { subagentModel } : {}),
    ...(knowledgeBaseIds && knowledgeBaseIds.length > 0 ? { knowledgeBaseIds } : {}),
    ...(metricExclude ? { metricExclude } : {}),
    ...(browser ? { browser } : {}),
    ...(maxSteps !== undefined ? { maxSteps } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(maxSegments !== undefined ? { maxSegments } : {}),
    ...(maxHours !== undefined ? { maxHours } : {}),
    ...(windowsHost === 'ec2' ? { windowsHost, windowsEc2: normalizeWindowsEc2((b['windowsEc2'] ?? {}) as { tier?: unknown; diskGb?: unknown }) } : {}),
    ...(display ? { display } : {}),
    ...(snapshot ? { snapshot } : {}),
    ...(deviceArn ? { deviceArn } : {}),
    ...(deviceModel ? { deviceModel } : {}),
    ...(osVersion ? { osVersion } : {}),
    ...(androidVersion ? { androidVersion } : {}),
    ...(formFactor ? { formFactor } : {}),
    ...(locale ? { locale } : {}),
  };
}

const JOB_ID_RE = /^job-[a-z0-9-]+$/;

/** 生成 jobId(時間戳 + 亂數,可排序)。 */
export function newJobId(): string {
  return `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function isValidJobId(id: string): boolean {
  return JOB_ID_RE.test(id);
}

export async function createJob(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  input: SubmitInput,
  artifactVersion?: string,
  extra?: { snapshotPlan?: JobSnapshotPlan; artifactKey?: string; artifactLabel?: string; caseTask?: string; network?: string; dom?: DomItem[]; abi?: string; package?: string; platform?: string; genres?: string[]; kbSnapshot?: KbSnapshot[]; controls?: JobControls; caseVersion?: string; caseName?: string; scripted?: boolean; submittedBy?: string; submittedBySub?: string },
): Promise<JobRecord> {
  const jobId = newJobId();
  const record: JobRecord = {
    jobId,
    tenantId,
    backend: input.backend,
    locality: localityOf(input.backend),
    category: input.category,
    appId: input.appId,
    caseId: input.caseId,
    ...(artifactVersion ? { artifactVersion } : {}),
    ...(input.vlmModel ? { vlmModel: input.vlmModel } : {}),
    ...(input.agentModel ? { agentModel: input.agentModel } : {}),
    ...(input.subagentModel ? { subagentModel: input.subagentModel } : {}),
    ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
    ...(input.budgetUsd !== undefined ? { budgetUsd: input.budgetUsd } : {}),
    ...(input.maxSegments !== undefined ? { maxSegments: input.maxSegments } : {}),
    ...(input.maxHours !== undefined ? { maxHours: input.maxHours } : {}),
    ...(input.windowsHost === 'ec2' && input.windowsEc2 ? { windowsHost: 'ec2' as const, windowsEc2: input.windowsEc2 } : {}),
    ...(input.display ? { display: input.display } : {}),
    ...(extra?.snapshotPlan && (extra.snapshotPlan.restore || extra.snapshotPlan.target) ? { snapshot: extra.snapshotPlan } : {}),
    ...(input.deviceArn ? { deviceArn: input.deviceArn } : {}),
    ...(input.deviceModel ? { deviceModel: input.deviceModel } : {}),
    ...(input.androidVersion ? { androidVersion: input.androidVersion } : {}),
    // 完整映像名在這裡解析好再落 job.json:userdata 不自己組字串,
    // 否則 8.1 這種「版本與 tag 沒有通用公式」的情況會悄悄拉錯映像。
    ...(input.androidVersion && redroidImage(input.androidVersion)
      ? { androidImage: redroidImage(input.androidVersion)! }
      : {}),
    ...(input.formFactor ? { formFactor: input.formFactor } : {}),
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.osVersion ? { osVersion: input.osVersion } : {}),
    ...(extra?.artifactKey ? { artifactKey: extra.artifactKey } : {}),
    ...(extra?.artifactLabel ? { artifactLabel: extra.artifactLabel } : {}),
    ...(extra?.caseTask ? { caseTask: extra.caseTask } : {}),
    ...(extra?.network ? { network: extra.network } : {}),
    ...(extra?.dom && extra.dom.length > 0 ? { dom: extra.dom } : {}),
    ...(extra?.abi ? { abi: extra.abi } : {}),
    ...(extra?.package ? { package: extra.package } : {}),
    ...(extra?.platform ? { platform: extra.platform } : {}),
    ...(extra?.genres && extra.genres.length > 0 ? { genres: extra.genres } : {}),
    ...(extra?.kbSnapshot && extra.kbSnapshot.length > 0 ? { kbSnapshot: extra.kbSnapshot } : {}),
    ...(extra?.controls && extra.controls.ids.length > 0 ? { controls: extra.controls } : {}),
    ...(extra?.caseVersion ? { caseVersion: extra.caseVersion } : {}),
    ...(extra?.caseName ? { caseName: extra.caseName } : {}),
    ...(extra?.scripted ? { scripted: true } : {}),
    ...(extra?.submittedBy ? { submittedBy: extra.submittedBy } : {}),
    ...(extra?.submittedBySub ? { submittedBySub: extra.submittedBySub } : {}),
    ...(input.knowledgeBaseIds && input.knowledgeBaseIds.length > 0
      ? { knowledgeBaseIds: input.knowledgeBaseIds }
      : {}),
    ...(input.metricExclude && input.metricExclude.length > 0 ? { metricExclude: input.metricExclude } : {}),
    ...(input.browser && input.backend === 'web' ? { browser: input.browser } : {}),
    // 新任務一律採用含類型驗收項目的標準;舊任務沒有這個欄位,報告維持 1.0 原判定。
    acceptanceStandard: GENRE_ACCEPTANCE_TAG,
    createdAt: new Date().toISOString(),
  };
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: jobKey(tenantId, jobId),
      Body: JSON.stringify(record),
      ContentType: 'application/json',
    }),
  );
  return record;
}

export interface TaskListItem {
  jobId: string;
  backend: Backend;
  locality: Locality;
  category: string;
  appId: string;
  caseId: string;
  state: TaskState | 'queued';
  createdAt: string;
  updatedAt?: string;
  /** 使用者選的 VLM 模型 id(供列表顯示模型圖示)。 */
  vlmModel?: string;
  /** 各角色(seat)實際生效的模型 id:agent=控制遊戲、vlm=分析畫面、subagent=子代理。 */
  seatModels?: { agent?: string; vlm?: string; subagent?: string };
  /** 實際花費(美元);報告未直接記錄時由 token × 單價估算。無報告則 undefined。 */
  billableSpendUsd?: number;
  /** billableSpendUsd 是否為估算(而非引擎直接記錄)。 */
  spendEstimated?: boolean;
  /** 已執行步數(終局取 report.stepCount;執行中取 status.steps)。無則 undefined。 */
  stepCount?: number;
  /** 終局訊息(如「達步數上限」「偵測到 App 死循環」),供報告列表一眼看出結果原因。 */
  message?: string;
  /** 任務目標摘要(report.task 或 job.caseTask,截斷 200 字)。 */
  task?: string;
  /** 測的是哪一版(產物 id;與 App 版本清單的 artifactId 相同)。 */
  artifactVersion?: string;
  /** 實際執行的裝置機型。 */
  deviceModel?: string;
  /** 結束時間(報告產生時間;無報告則取最後狀態更新)。 */
  finishedAt?: string;
  /**
   * AI 開始操作遊戲的時間(= 詳情頁啟動時間軸上「測試中」那一段的起點)。
   * 用 finishedAt − runStartedAt 可得「扣掉排隊、開機、連線」的純操作時間。
   */
  runStartedAt?: string;
  /** 執行時的案例版本號(功能上線前的舊任務無此欄位)。 */
  caseVersion?: string;
  /** 執行時的案例名稱快照。 */
  caseName?: string;
  /** 送出任務的使用者(email 或 sub;舊任務沒有)。 */
  submittedBy?: string;
  /** Device Farm 段數(未帶 = 單段;0 = 不限段數;>1 = 長時)。 */
  maxSegments?: number;
  /** token 用量(三個 seat 合計);費用分析頁的明細用。舊報告可能缺欄位。 */
  tokens?: TokenUsage;
  /** 各 seat 的 token 用量(agent=控制遊戲、vlm=分析畫面、subagent=子代理)。 */
  tokensBySeat?: Partial<Record<'agent' | 'vlm' | 'subagent', TokenUsage>>;
  /**
   * 測試結論(驗收標準判定,與報告封面同一個值)。只有終局且有報告的任務才有;
   * state 是「執行結果」(AI 有沒有走完),verdict 才是「通過 / 失敗 / 受阻」。
   */
  verdict?: { status: Verdict; reason: { zh: string; en: string }; standard: string };
}

/**
 * 讀某物件 JSON(不存在、或內容壞掉都回 null)。
 *
 * 壞掉的物件視同不存在,而不是往外丟錯:listJobs 用 Promise.all 併發讀每個任務的
 * status / report / config,任何一筆 JSON.parse 失敗都會讓整個 /tasks 請求 reject,
 * 前端就變成一片空白 —— 一個壞檔案害使用者看不到其他所有任務。
 * 2026-10-18 實測:某個任務的 status.json 被寫進了 UTF-8 BOM,應用管理頁的任務清單全空。
 * readSteps 早就為同樣的理由改用 allSettled(見下方註解),這裡把防線收到單一進出點。
 * 真正的 S3 / 權限錯誤仍然往外丟 —— 那是系統性問題,不該被當成「沒有資料」默默吞掉。
 */
async function readJson<T>(
  s3: S3Client,
  bucket: string,
  key: string,
): Promise<T | null> {
  let text: string | undefined;
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    text = await res.Body?.transformToString();
  } catch (err) {
    if (err instanceof Error && (err.name === 'NoSuchKey' || err.name === 'NotFound')) {
      return null;
    }
    throw err;
  }
  if (!text) return null;
  try {
    // 去掉 UTF-8 BOM:JSON.parse 不接受,但不少工具(PowerShell 的 Out-File 等)會寫進去。
    return JSON.parse(text.replace(/^\uFEFF/, '')) as T;
  } catch {
    console.warn(`[readJson] ${key} 內容不是合法 JSON,視同不存在`);
    return null;
  }
}

/** listJobs 選項:分頁上限。省略 limit 代表回全部(維持既有行為)。 */
export interface ListJobsOptions {
  /** 只回最新的 N 筆(依 jobId 時間序);省略=全部。 */
  limit?: number;
  /**
   * 終局任務缺 verdict.json(或標準改版)時呼叫報告引擎算結論並寫回。
   * 每次列表最多算 maxVerdictComputes 筆(預設 6),其餘下次列表再補,列表不會因此變慢太多。
   */
  resolveVerdict?: (jobId: string, report: Record<string, unknown>) => Promise<VerdictRecord | null>;
  /** 目前的驗收標準版本(verdict.json 不同版本就重算)。 */
  verdictStandard?: string;
  maxVerdictComputes?: number;
}

/** listJobs 結果:任務清單 + 該租戶任務總數(供前端顯示「N 之中的前 M」)。 */
export interface ListJobsResult {
  items: TaskListItem[];
  total: number;
}

/** 列出某租戶任務(合併 job/status/report/config)。可選 limit 只取最新 N 筆。 */
export async function listJobs(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  opts: ListJobsOptions = {},
): Promise<ListJobsResult> {
  // 只列「任務資料夾」而非資料夾內所有物件:用 Delimiter:'/' 讓 S3 回 CommonPrefixes
  // (每個 job 一個前綴),而不是把 steps/screenshots/annotated 數千個物件全撈回來再過濾。
  // 舊做法會分頁掃遍每個 job 的數十個 step 物件 → 任務一多,ListObjectsV2 往返暴增,
  // 是 /tasks 端點慢到十幾秒的主因。改用 delimiter 後,列表成本只與「任務數」成正比。
  const jobFolders: string[] = [];
  let continuationToken: string | undefined;
  do {
    const list = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: jobsPrefix(tenantId),
        Delimiter: '/',
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      }),
    );
    for (const p of list.CommonPrefixes ?? []) {
      // p.Prefix 形如 "tenants/<tid>/jobs/<jobId>/"。
      if (typeof p.Prefix === 'string') jobFolders.push(p.Prefix);
    }
    continuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (continuationToken);

  const total = jobFolders.length;

  // jobId 為 `job-<Date.now() base36>-<rand>`,base36 時間戳在同世代下字典序即時間序,
  // 因此可先「僅憑資料夾名」排序取最新 N 筆,再只讀那 N 筆的物件 —— 避免對全部任務
  // 各讀 4 個 S3 檔(N+1 展開)。這是 /tasks 從 ~8s 進一步降到 <2s 的關鍵。
  const ordered = jobFolders.sort((a, b) => b.localeCompare(a));
  const selected =
    typeof opts.limit === 'number' && opts.limit > 0
      ? ordered.slice(0, opts.limit)
      : ordered;
  const jobKeys = selected.map((prefix) => `${prefix}job.json`);
  let verdictBudget = opts.maxVerdictComputes ?? 6;

  const items = await Promise.all(
    jobKeys.map(async (key) => {
      const job = await readJson<JobRecord>(s3, bucket, key);
      if (!job) return null;
      // status(狀態)、report(花費/模型)、config(各角色模型)併發讀取,避免序列往返拖慢列表。
      const [status, report, config, savedVerdict] = await Promise.all([
        readJson<{ state: TaskState; updatedAt: string; steps?: number; message?: string; boot?: BootProgress }>(
          s3,
          bucket,
          statusKeyFor(tenantId, job.jobId),
        ),
        readJson<ReportShape>(s3, bucket, reportKey(tenantId, job.jobId)),
        readJson<ConfigSnapshot>(s3, bucket, configKey(tenantId, job.jobId)),
        readJson<VerdictRecord>(s3, bucket, verdictKey(tenantId, job.jobId)).catch(() => null),
      ]);
      // 各角色(seat)模型:agent=控制遊戲、vlm=分析畫面、subagent=子代理(來自 config 快照)。
      const seatModels = config?.seats
        ? config.seats.reduce<Record<string, string>>((acc, s) => {
            if (s.seat && s.modelId) acc[s.seat] = s.modelId;
            return acc;
          }, {})
        : undefined;
      // 花費估算與「模型」代表值:優先取 vlm seat(逐步分析畫面,主要花費),
      // 否則 report.vlmModel,再退回 job.vlmModel。
      const vlmModel = seatModels?.vlm ?? report?.vlmModel ?? job.vlmModel;
      // 花費:report 直接記錄優先;否則以 token × 該模型單價估算(Fail Closed:查無單價則留空)。
      let billableSpendUsd: number | undefined;
      let spendEstimated = false;
      let bySeat: number | undefined;
      try {
        bySeat = spendBySeat(report, (seat) => seatModels?.[seat]);
      } catch (err) {
        if (!(err instanceof PricingError)) throw err;
      }
      if (typeof report?.billableSpendUsd === 'number') {
        billableSpendUsd = report.billableSpendUsd;
      } else if (report?.tokensByModel || report?.tokensBySeat) {
        if (bySeat !== undefined) { billableSpendUsd = bySeat; spendEstimated = true; }
      } else if (
        vlmModel &&
        typeof report?.tokens?.input === 'number' &&
        typeof report.tokens.output === 'number'
      ) {
        try {
          billableSpendUsd = computeUsageSpend(vlmModel, report.tokens);
          spendEstimated = true;
        } catch (err) {
          if (!(err instanceof PricingError)) throw err;
        }
      }
      // 執行中但很久沒回報 → 失聯(dead);見 status.ts effectiveState。
      const eff = effectiveState(status);
      // 測試結論:終局 + 有報告才有。快取過期(標準改版 / 報告重寫)或沒有快取時,在預算內現算。
      let verdictRec: VerdictRecord | null = null;
      if (report && isTerminal(eff.state as TaskState)) {
        const fresh = savedVerdict
          && (!opts.verdictStandard || savedVerdict.standard === opts.verdictStandard)
          && (!report.generatedAt || savedVerdict.reportAt === report.generatedAt);
        if (fresh) verdictRec = savedVerdict;
        else if (opts.resolveVerdict && verdictBudget > 0) {
          verdictBudget--;
          verdictRec = await opts.resolveVerdict(job.jobId, report as Record<string, unknown>).catch((err) => {
            console.warn('[verdict] compute failed', job.jobId, err);
            return null;
          });
        } else if (savedVerdict) verdictRec = savedVerdict; // 舊版結論先顯示,下次列表再更新
      }
      // 步數:終局優先取 report.stepCount(最終記錄),否則取 status.steps(執行中即時計數)。
      const stepCount =
        typeof report?.stepCount === 'number'
          ? report.stepCount
          : typeof status?.steps === 'number'
            ? status.steps
            : undefined;
      // 「AI 開始操作遊戲」的時間點 —— 任務詳情頁時間軸上「測試中」那一段的起點。
      // 主來源是 runner 寫的 boot.at.run(explorationRunner 的 bootPhase('run'));
      // web runner 不寫 boot,退回報告裡第一步的時間(= AI 的第一個動作),結果一樣。
      // 注意:長時任務換段時 bootPhase 不會覆寫既有的 at.run,所以這個起點是第一段的,
      // 與詳情頁同一個值(換段的重新配機時間也算在操作時間內)。
      const runStartedAt = status?.boot?.at?.run ?? report?.steps?.[0]?.at;
      const item: TaskListItem = {
        jobId: job.jobId,
        backend: job.backend,
        locality: job.locality,
        category: job.category,
        appId: job.appId,
        caseId: job.caseId,
        state: eff.state as TaskState | 'queued',
        createdAt: job.createdAt,
        ...(status?.updatedAt ? { updatedAt: status.updatedAt } : {}),
        ...(vlmModel ? { vlmModel } : {}),
        ...(seatModels && Object.keys(seatModels).length > 0 ? { seatModels } : {}),
        ...(billableSpendUsd !== undefined ? { billableSpendUsd } : {}),
        ...(spendEstimated ? { spendEstimated: true } : {}),
        ...(stepCount !== undefined ? { stepCount } : {}),
        ...((report?.message ?? eff.message) ? { message: String(report?.message ?? eff.message).slice(0, 300) } : {}),
        ...((report?.task ?? job.caseTask) ? { task: String(report?.task ?? job.caseTask).slice(0, 200) } : {}),
        ...((report?.deviceModel ?? job.deviceModel) ? { deviceModel: report?.deviceModel ?? job.deviceModel } : {}),
        ...((report?.generatedAt ?? status?.updatedAt) ? { finishedAt: report?.generatedAt ?? status?.updatedAt } : {}),
        ...(runStartedAt ? { runStartedAt } : {}),
        ...(job.caseVersion ? { caseVersion: job.caseVersion } : {}),
        ...(job.caseName ? { caseName: job.caseName } : {}),
        ...(job.submittedBy ? { submittedBy: job.submittedBy } : {}),
        // 測的是哪一版(產物 id):版本分頁靠它算「每一版測了幾次、通過率」。
        // 之前列表沒帶這個欄位,版本分頁一律顯示「測試 0 次」。
        ...(job.artifactVersion ? { artifactVersion: job.artifactVersion } : {}),
        // Device Farm 長時(多段接續):列表用不同圖示標出。
        ...(typeof job.maxSegments === 'number' ? { maxSegments: job.maxSegments } : {}),
        // token 用量照原樣帶出(不另外讀 S3,report 已經在手上),費用頁的逐筆明細要用。
        ...(report?.tokens ? { tokens: report.tokens } : {}),
        ...(report?.tokensBySeat ? { tokensBySeat: report.tokensBySeat } : {}),
        ...(verdictRec ? { verdict: { status: verdictRec.verdict, reason: verdictRec.reason, standard: verdictRec.standard } } : {}),
      };
      return item;
    }),
  );
  const resolved = items
    .filter((i): i is TaskListItem => i !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { items: resolved, total };
}

export interface StepRecord {
  index: number;
  [key: string]: unknown;
}

/** 讀某任務的全部 steps(供前端重連補讀,Req 5.4),依 index 排序。 */
export async function readSteps(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
): Promise<StepRecord[]> {
  const list = await s3.send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: `${jobsPrefix(tenantId)}${jobId}/steps/`,
    }),
  );
  const keys = (list.Contents ?? [])
    .map((o) => o.Key)
    .filter((k): k is string => typeof k === 'string' && k.endsWith('.json'));

  // 用 allSettled 而非 all:單一 step JSON 損毀(寫入中斷/截斷,長任務步數多時機率更高)
  // 不該讓整批 steps 都讀不到 —— 之前用 Promise.all,任一筆 readJson 的 JSON.parse 失敗
  // 就會讓整個請求 reject,前端只能顯示空白/「尚無步驟」,使用者完全看不到其餘數百個
  // 正常步驟。改成略過損毀的那一筆,其餘照常回傳。
  const results = await Promise.allSettled(
    keys.map((key) => readJson<StepRecord>(s3, bucket, key)),
  );
  const steps: StepRecord[] = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    if (r.status === 'fulfilled' && r.value !== null) {
      steps.push(r.value);
    } else if (r.status === 'rejected') {
      // eslint-disable-next-line no-console
      console.error(`[readSteps] 讀取損毀,略過: ${keys[i]}`, r.reason);
    }
  }
  return steps.sort((a, b) => a.index - b.index);
}

/** 單步互動 log(traces/<i>.json):模型/channel/請求摘要/原始回應/token/錯誤。 */
export interface TraceRecord {
  index: number;
  [key: string]: unknown;
}

/** 讀某任務的全部互動 log(traces/*.json),依 index 排序。供「Log」呈現除錯用。 */
export type TraceSeat = 'vlm' | 'agent' | 'subagent';

/** trace 檔名 → seat:<i>.json = 視覺;<i>-agent.json = 決策;<i>-subagent*.json / <i>-summary.json = 輔助。 */
export function traceSeatOf(fileName: string): TraceSeat | null {
  const m = /^(\d+)(?:-([a-z-]+))?\.json$/.exec(fileName);
  if (!m) return null;
  const tag = m[2];
  if (!tag) return 'vlm';
  if (tag === 'agent') return 'agent';
  if (tag.startsWith('subagent') || tag === 'summary') return 'subagent';
  return null;
}

/**
 * 讀某任務的互動 log(traces/*.json),依 index 排序。
 * - seat:只讀某個 Agent(依檔名過濾,不必讀其他 Agent 的檔)。
 * - limit:只回最新 N 筆(長測試三個 Agent 合計可能上千筆,整包會超過 Lambda 回應上限)。
 * - summary:只回 token / 成敗 / 耗時(「用量」分頁用,體積小)。
 */
export async function readTraces(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
  opts: { seat?: TraceSeat; limit?: number; summary?: boolean } = {},
): Promise<TraceRecord[]> {
  const prefix = `${jobsPrefix(tenantId)}${jobId}/traces/`;
  const entries: Array<{ key: string; index: number }> = [];
  let token: string | undefined;
  do {
    const list = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }));
    for (const o of list.Contents ?? []) {
      const key = o.Key;
      if (typeof key !== 'string') continue;
      const name = key.slice(prefix.length);
      const seat = traceSeatOf(name);
      if (!seat || (opts.seat && seat !== opts.seat)) continue;
      entries.push({ key, index: Number(name.split(/[-.]/)[0]) });
    }
    token = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (token);
  entries.sort((a, b) => a.index - b.index);
  const pick = opts.limit && opts.limit > 0 ? entries.slice(-opts.limit) : entries;
  const out: TraceRecord[] = [];
  for (let i = 0; i < pick.length; i += 50) {
    const batch = await Promise.all(pick.slice(i, i + 50).map((e) => readJson<TraceRecord>(s3, bucket, e.key).catch(() => null)));
    for (const t of batch) {
      if (!t) continue;
      if (opts.summary) {
        const r = t as Record<string, unknown>;
        out.push({
          index: t.index,
          ...(typeof r['seat'] === 'string' ? { seat: r['seat'] } : {}),
          ...(typeof r['modelId'] === 'string' ? { modelId: r['modelId'] } : {}),
          ...(typeof r['ok'] === 'boolean' ? { ok: r['ok'] } : {}),
          ...(r['tokens'] && typeof r['tokens'] === 'object' ? { tokens: r['tokens'] } : {}),
          ...(typeof r['ms'] === 'number' ? { ms: r['ms'] } : {}),
          ...(typeof r['at'] === 'string' ? { at: r['at'] } : {}),
        } as TraceRecord);
      } else out.push(t);
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** 執行配置快照(config.json,由引擎於執行前落地)—— 每個 seat 的模型與解析單價。 */
interface ConfigSnapshotSeat {
  seat: string;
  modelId: string;
  channel?: string;
  inputPerM: number;
  outputPerM: number;
  estimated?: boolean;
}
interface ConfigSnapshot {
  budgetUsd?: number;
  seats?: ConfigSnapshotSeat[];
  resolvedAt?: string;
}
/**
 * 依各 Agent 的 token × 各自模型單價估算花費(report.tokensBySeat)。
 * 回 undefined = 沒有分 seat 的資料(呼叫端退回舊算法);任一 seat 查不到價 → 拋 PricingError(Fail Closed)。
 */
export function spendBySeat(
  report: Pick<ReportShape, 'tokensBySeat' | 'seatModels' | 'tokensByModel'> | null | undefined,
  modelFor: (seat: 'vlm' | 'agent' | 'subagent') => string | undefined,
): number | undefined {
  // runner cost-v2 起:依「實際呼叫的模型」記 token(含解析失敗改用的備援模型、快取 token),最準。
  const byModel = report?.tokensByModel;
  if (byModel && Object.keys(byModel).length > 0) {
    let total = 0;
    for (const [modelId, u] of Object.entries(byModel)) {
      if (!hasTokens(u)) continue;
      total += computeUsageSpend(modelId, u);
    }
    return total;
  }
  const by = report?.tokensBySeat;
  if (!by) return undefined;
  let total = 0;
  for (const seat of ['vlm', 'agent', 'subagent'] as const) {
    const t = by[seat];
    if (!hasTokens(t)) continue;
    const modelId = report?.seatModels?.[seat] ?? modelFor(seat);
    if (!modelId) throw new PricingError(`無法判斷 ${seat} 的模型`);
    total += computeUsageSpend(modelId, t!);
  }
  return total;
}

function hasTokens(u: TokenUsage | undefined): boolean {
  return !!u && ((u.input ?? 0) > 0 || (u.output ?? 0) > 0 || (u.cacheRead ?? 0) > 0 || (u.cacheWrite ?? 0) > 0);
}

/** 報告產出物(report.json)—— 只取本頁需要的欄位(task 描述、token 用量)。 */
interface ReportShape {
  task?: string;
  /** web runner 實際跑的瀏覽器引擎與版本。 */
  browser?: { engine?: string; version?: string };
  stepCount?: number;
  tokens?: TokenUsage;
  /** 三個 Agent 各自的 token(runner agent-team-v1 起);有則花費依各自模型單價分開計。 */
  tokensBySeat?: Partial<Record<'vlm' | 'agent' | 'subagent', TokenUsage>>;
  /** 依實際呼叫的模型記的 token(runner cost-v2 起,含快取與備援模型);有就優先用它計價。 */
  tokensByModel?: Record<string, TokenUsage>;
  /** runner 實際使用的各 Agent 模型。 */
  seatModels?: Partial<Record<'vlm' | 'agent' | 'subagent', string>>;
  billableSpendUsd?: number;
  budgetUsd?: number | null;
  /** runner 寫入的 VLM 模型 id(report.json 有帶;供詳情頁在無 seat 快照時回退顯示)。 */
  vlmModel?: string;
  /** runner 寫入的實際執行真機機型(Device Farm;供詳情頁顯示「執行裝置」)。 */
  deviceModel?: string;
  /** 終局訊息。 */
  message?: string;
  /** 報告產生時間(= 任務結束時間)。 */
  generatedAt?: string;
  /** 每一步的紀錄;列表只用第一步的 at 回推「AI 開始操作」的時間。 */
  steps?: Array<{ at?: string }>;
}

/** runner 寫在 status.json 的啟動進度(Device Farm 開機時間軸)。 */
export interface BootProgress {
  runnerAt?: string;
  phase?: 'download' | 'upload' | 'device' | 'connect' | 'run';
  at?: Partial<Record<'download' | 'upload' | 'device' | 'connect' | 'run', string>>;
  deviceStatus?: string;
  deviceModel?: string;
  sizeMB?: number;
  session?: { segment: number; maxSegments: number; startedAt: string; wrapAt: string; wrapMin: number };
}

/** 任務詳情頁需要的彙整 metadata:套用情境、使用模型、花費。 */
export interface TaskMeta {
  /** 本次執行的任務描述(情境語意;取自 report.task,無則 undefined)。 */
  task?: string;
  /** 提交時選用的共用知識庫 id(名稱由前端對照 /knowledge-bases 呈現)。 */
  knowledgeBaseIds: string[];
  /** 使用者明選的 VLM 模型 id。 */
  vlmModel?: string;
  /** 實際執行的真機機型(Device Farm)。優先取 report.deviceModel,無則回退 job.deviceModel。 */
  deviceModel?: string;
  /** 執行實際生效的各 seat 模型 + 單價(來自 config.json)。 */
  seats: ConfigSnapshotSeat[];
  /** token 用量(來自 report.tokens)。 */
  tokens?: { input: number; output: number };
  /** 預算閾值(美元;來自 config.budgetUsd 或 report.budgetUsd)。 */
  budgetUsd?: number;
  /**
   * 實際花費(美元)。優先用 report.billableSpendUsd;若報告未直接記錄,
   * 則以 report.tokens × config.seats 的 vlm(或首個)單價估算,並標記為估算。
   */
  billableSpendUsd?: number;
  /** billableSpendUsd 是否為前端/後端由 token 估出(而非引擎直接記錄)。 */
  spendEstimated?: boolean;
  /** 本次執行的完整測試腳本(案例 task 原文;執行中即可顯示,不必等報告)。 */
  script?: string;
  /** 案例名稱 / 版本快照。 */
  caseName?: string;
  caseVersion?: string;
  /** 送出任務的使用者(email 或 sub)。 */
  submittedBy?: string;
  /** 步數上限(未設 = 無上限)。 */
  maxSteps?: number;
  /**
   * 目前單價表對這次可能用到的模型(各 seat + 已記錄的實際模型 + runner 的解析失敗備援模型)。
   * 用量分頁依每筆紀錄的實際模型計價(含快取 token),不再一律套 seat 模型、也不用提交當下的舊價。
   */
  prices?: Record<string, { inputPerM: number; outputPerM: number; cacheWritePerM: number; cacheReadPerM: number }>;
}

/** runner 的 VLM 解析失敗備援模型(agent/explorationRunner.mjs、webExplorationRunner.mjs 的 VLM_FALLBACK)。 */
export const RUNNER_FALLBACK_MODELS = ['us.amazon.nova-pro-v1:0', 'us.anthropic.claude-sonnet-4-6', 'qwen.qwen3-vl-235b-a22b'];

/** 這些模型的目前單價(查不到價的略過)。 */
export function priceMap(modelIds: Iterable<string>): NonNullable<TaskMeta['prices']> {
  const out: NonNullable<TaskMeta['prices']> = {};
  for (const id of modelIds) {
    if (!id || out[id]) continue;
    try {
      const p = resolvePrice(id);
      out[id] = { inputPerM: p.inputPerM, outputPerM: p.outputPerM, cacheWritePerM: p.cacheWritePerM, cacheReadPerM: p.cacheReadPerM };
    } catch (err) {
      if (!(err instanceof PricingError)) throw err;
    }
  }
  return out;
}

/**
 * 彙整任務詳情頁所需 metadata(情境 / 模型 / 花費)。
 * 資料散落三處:job.json(模型/知識庫)、config.json(生效 seats + 單價 + 預算)、
 * report.json(任務描述 + token 用量 + 可能已算好的花費)。任一缺失都以最佳可得資料退化,
 * 不因缺報告或缺 config 而失敗(任務可能還在跑、或舊資料)。
 */
async function buildTaskMeta(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
  job: JobRecord,
): Promise<TaskMeta> {
  const [config, report] = await Promise.all([
    readJson<ConfigSnapshot>(s3, bucket, configKey(tenantId, jobId)),
    readJson<ReportShape>(s3, bucket, reportKey(tenantId, jobId)),
  ]);

  const seats = config?.seats ?? [];
  const tokens =
    typeof report?.tokens?.input === 'number' && typeof report.tokens.output === 'number'
      ? { input: report.tokens.input, output: report.tokens.output }
      : undefined;
  const budgetUsd =
    typeof config?.budgetUsd === 'number'
      ? config.budgetUsd
      : typeof report?.budgetUsd === 'number'
        ? report.budgetUsd
        : undefined;

  // 花費:優先採用報告直接記錄的 billableSpendUsd;否則以 token × 生效單價估算。
  let billableSpendUsd: number | undefined;
  let spendEstimated = false;
  if (typeof report?.billableSpendUsd === 'number') {
    billableSpendUsd = report.billableSpendUsd;
  } else if (report?.tokensByModel || report?.tokensBySeat) {
    // 依實際呼叫的模型(或三個 Agent 各自模型)分開計價。
    try {
      const v = spendBySeat(report, (seat) => seats.find((s) => s.seat === seat)?.modelId);
      if (v !== undefined) { billableSpendUsd = v; spendEstimated = true; }
    } catch (err) {
      if (!(err instanceof PricingError)) throw err;
    }
  } else if (tokens) {
    // 以 vlm seat 單價估(VLM 是逐步呼叫的主要花費);無 vlm 則取第一個 seat。
    const priceSeat = seats.find((s) => s.seat === 'vlm') ?? seats[0];
    if (priceSeat) {
      try {
        billableSpendUsd = computeUsageSpend(priceSeat.modelId, report?.tokens ?? tokens);
        spendEstimated = true;
      } catch (err) {
        // 查無單價(Fail Closed):不給錯誤數字,留空由前端顯示「無法計算」。
        if (!(err instanceof PricingError)) throw err;
      }
    }
  }

  // 執行裝置:優先採 runner 實際寫入的機型(report.deviceModel),無則回退提交時所選(job.deviceModel)。
  // 網頁測試沒有機型:顯示瀏覽器引擎(執行中 report 還沒寫出來時,先用提交時選的引擎)。
  const engineName: Record<string, string> = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' };
  const browserDevice = report?.browser?.engine
    ? `${engineName[report.browser.engine] ?? report.browser.engine}${report.browser.version ? ` ${report.browser.version}` : ''}`
    : job.backend === 'web' ? engineName[job.browser ?? 'chromium'] : undefined;
  const deviceModel = report?.deviceModel ?? job.deviceModel ?? browserDevice;

  return {
    ...(report?.task ? { task: report.task } : {}),
    knowledgeBaseIds: job.knowledgeBaseIds ?? [],
    ...(job.vlmModel ? { vlmModel: job.vlmModel } : {}),
    ...(deviceModel ? { deviceModel } : {}),
    seats,
    ...(tokens ? { tokens } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(billableSpendUsd !== undefined ? { billableSpendUsd } : {}),
    ...(spendEstimated ? { spendEstimated: true } : {}),
    ...((job.caseTask ?? report?.task) ? { script: String(job.caseTask ?? report?.task).slice(0, 8000) } : {}),
    ...(job.caseName ? { caseName: job.caseName } : {}),
    ...(job.caseVersion ? { caseVersion: job.caseVersion } : {}),
    ...(job.submittedBy ? { submittedBy: job.submittedBy } : {}),
    ...(typeof job.maxSteps === 'number' && job.maxSteps > 0 ? { maxSteps: job.maxSteps } : {}),
    prices: priceMap([
      ...seats.map((s) => s.modelId),
      ...Object.values(report?.seatModels ?? {}),
      ...Object.keys(report?.tokensByModel ?? {}),
      ...(job.vlmModel ? [job.vlmModel] : []),
      ...RUNNER_FALLBACK_MODELS,
    ].filter((x): x is string => typeof x === 'string')),
  };
}

/** 讀某任務的 job 記錄 + 狀態 + 步驟 + 詳情 metadata(任務詳情)。 */
export async function readJobDetail(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
  opts: Pick<ListJobsOptions, 'resolveVerdict' | 'verdictStandard'> = {},
): Promise<{
  job: JobRecord | null;
  state: string;
  message?: string;
  boot?: BootProgress;
  updatedAt?: string;
  script?: ScriptProgress;
  steps: StepRecord[];
  meta: TaskMeta;
  verdict?: TaskListItem['verdict'];
} | null> {
  const job = await readJson<JobRecord>(
    s3,
    bucket,
    jobKey(tenantId, jobId),
  );
  if (!job) return null;
  const [status, steps, meta, saved] = await Promise.all([
    readJson<{ state: string; message?: string; boot?: BootProgress; updatedAt?: string; script?: unknown }>(s3, bucket, statusKeyFor(tenantId, jobId)),
    readSteps(s3, bucket, tenantId, jobId),
    buildTaskMeta(s3, bucket, tenantId, jobId, job),
    readJson<VerdictRecord>(s3, bucket, verdictKey(tenantId, jobId)).catch(() => null),
  ]);
  const eff = effectiveState(status);
  // 測試結論(與報告封面同一個值):快取不在 / 過期就現算一次。
  let verdict: VerdictRecord | null = saved && (!opts.verdictStandard || saved.standard === opts.verdictStandard) ? saved : null;
  if (!verdict && isTerminal(eff.state as TaskState) && opts.resolveVerdict) {
    const report = await readJson<Record<string, unknown>>(s3, bucket, reportKey(tenantId, jobId)).catch(() => null);
    if (report) verdict = await opts.resolveVerdict(jobId, report).catch(() => saved ?? null);
  }
  return {
    job,
    state: eff.state,
    ...(verdict ? { verdict: { status: verdict.verdict, reason: verdict.reason, standard: verdict.standard } } : {}),
    ...(eff.message ? { message: eff.message } : {}),
    ...(status?.boot && typeof status.boot === 'object' ? { boot: status.boot } : {}),
    ...(status?.updatedAt ? { updatedAt: status.updatedAt } : {}),
    ...(parseScriptProgress(status?.script) ? { script: parseScriptProgress(status?.script)! } : {}),
    steps,
    meta,
  };
}

/** runner 寫在 status.json 的測試腳本進度(決策 Agent 追蹤;前端即時打勾)。 */
export interface ScriptProgress {
  /** 腳本步驟原文(與 runner/決策 Agent 的編號一致)。 */
  items: string[];
  /** 目前在第幾步(1 起)。 */
  current: number;
  /** 已完成幾步(前 done 項打勾;只增不減)。 */
  done: number;
}

/** 驗證/正規化 status.script;格式不對回 undefined。 */
export function parseScriptProgress(v: unknown): ScriptProgress | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const items = Array.isArray(o['items']) ? o['items'].filter((x): x is string => typeof x === 'string').slice(0, 40) : [];
  if (items.length < 2) return undefined;
  const clamp = (n: unknown, lo: number) => Math.max(lo, Math.min(items.length, Math.round(Number(n) || 0)));
  return { items: items.map((t) => t.slice(0, 300)), current: clamp(o['current'], 1), done: clamp(o['done'], 0) };
}

/** 讀某任務的報告產出物(report.json)。不存在回 null。 */
export async function readReport(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
): Promise<unknown | null> {
  return readJson<unknown>(
    s3,
    bucket,
    `${jobsPrefix(tenantId)}${jobId}/report.json`,
  );
}

/** 寫取消旗標(協作式取消,Req 3.3)。 */
export async function writeCancelFlag(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: cancelKey(tenantId, jobId),
      Body: JSON.stringify({ cancelledAt: new Date().toISOString() }),
      ContentType: 'application/json',
    }),
  );
}

/**
 * 刪除整個任務(job)資料夾:job.json / status.json / report.json / cancel.json /
 * steps/*.json / 截圖等全部一起清掉。刪報告 = 刪任務(同一個 job)。
 * 列出前綴下所有物件後批次刪除;S3 每批上限 1000。幂等(無物件即無動作)。
 */
export async function deleteJob(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  jobId: string,
): Promise<void> {
  const prefix = `${jobsPrefix(tenantId)}${jobId}/`;
  // 1) 先刪「索引檔」:列表靠 job.json 判斷任務存在,先刪掉它,任務立刻從所有清單消失,
  //    即使後面大量檔案(長測試可達數千個截圖/log)刪到一半被中斷,也不會「刪了還在」。
  await deleteKeysStrict(s3, bucket, ['job.json', 'status.json', 'report.json'].map((f) => `${prefix}${f}`));
  // 2) 再刪其餘全部。
  let continuationToken: string | undefined;
  do {
    const list = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      }),
    );
    const keys = (list.Contents ?? [])
      .map((o) => o.Key)
      .filter((k): k is string => typeof k === 'string');
    await deleteKeysStrict(s3, bucket, keys);
    continuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (continuationToken);
}

/**
 * 批次刪除並確認每個 key 都刪掉了。DeleteObjects 即使部分失敗(例如同時大量刪除時 S3 回 SlowDown)
 * 也回 HTTP 200,失敗的 key 只列在 Errors 裡 —— 舊版忽略它,導致任務檔案隨機殘留、任務「刪了還在」。
 * 這裡對失敗的 key 退避重試,仍失敗就丟錯(前端才知道沒刪乾淨)。
 */
async function deleteKeysStrict(s3: S3Client, bucket: string, keys: string[], attempts = 6): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) {
    let pending = keys.slice(i, i + 1000);
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt >= attempts) {
        throw new Error(`刪除任務檔案失敗(${pending.length} 個檔案,例:${pending[0]}),請稍後再試`);
      }
      if (attempt > 0) await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
      try {
        const res = await s3.send(
          new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: pending.map((Key) => ({ Key })), Quiet: true } }),
        );
        const failed = new Set((res.Errors ?? []).map((e) => e.Key).filter((k): k is string => typeof k === 'string'));
        pending = pending.filter((k) => failed.has(k));
      } catch (err) {
        // 整批被節流(503 SlowDown)→ 重試;其他錯誤直接丟出。
        const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (!(e?.name === 'SlowDown' || e?.$metadata?.httpStatusCode === 503)) throw err;
      }
    }
  }
}
