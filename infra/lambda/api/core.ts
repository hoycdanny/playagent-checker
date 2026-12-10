import type { S3Client } from '@aws-sdk/client-s3';
import {
  tenantFromClaims,
  isAdmin,
  UnauthorizedError,
  ForbiddenError,
  type TenantContext,
} from './tenant.js';
import type { UserAdmin, CreateMemberInput, MemberRecord } from './users.js';
import { tenantPrefix } from './tenantCredentials.js';
import {
  ARTIFACT_KINDS,
  createUploadUrl,
  createDownloadUrl,
  type ArtifactKind,
} from './artifacts.js';
import {
  activateAppBuild,
  addAppBuild,
  createApp,
  deleteApp,
  getApp,
  listApps,
  removeAppBuild,
  updateApp,
  validateAddBuild,
  validateCreateApp,
  validateUpdateApp,
  withBuilds,
  updateAppBuild,
  validateUpdateBuild,
  NotFoundError as AppNotFoundError,
  ValidationError,
  type AppBuild,
  type AppRecord,
} from './apps.js';
import { artifactKey, deleteArtifactPrefix } from './artifacts.js';
import { APP_ID_RE, AppRunningError, purgeApp } from './appPurge.js';
import {
  activateCaseVersion,
  CASE_VERSION_RE,
  createCase,
  deleteCase,
  ensureCaseVersion,
  getCase,
  getCaseVersion,
  listCases,
  listCasesDetailed,
  listCaseVersions,
  updateCase,
  validateCaseInput,
  ValidationError as CaseValidationError,
  NotFoundError as CaseNotFoundError,
} from './cases.js';
import {
  createJob,
  deleteJob,
  listJobs,
  readJobDetail,
  readReport,
  readTraces,
  validateSubmit,
  writeCancelFlag,
  isValidJobId,
  liveFrameKey,
  localityOf,
  ValidationError as TaskValidationError,
  writeVerdict,
  type Backend,
  type VerdictRecord,
  type JobSnapshotPlan,
  type JobRecord,
} from './tasks.js';
import { writeStatus, readStatus, isTerminal, effectiveState, type TaskState } from './status.js';
import { classify, isStopKind, type ResourceView, type RunningResource } from './runningResources.js';
import { readTenantRegistry, removeTenant, upsertTenant, validateTenantName } from './tenants.js';
import {
  WINDOWS_EC2_DISK,
  WINDOWS_EC2_HOURLY,
  WINDOWS_EC2_PRICE_RETRIEVED,
  WINDOWS_EC2_SYSTEM_GB,
  WINDOWS_EC2_TIERS,
  recommendDiskGb,
  windowsEc2UsdPerHour,
  type WindowsEc2Tier,
} from './windowsEc2Options.js';
import { RUNTIME_PRICES, RUNTIME_SPECS } from './runtimePricing.js';
import {
  commitByApp,
  decide,
  parseMonthlyUsd,
  readAppBudgets,
  readTenantCaps,
  setAppBudget,
  setTenantCap,
  taipeiMonth,
  type SpendRow,
} from './budgets.js';
import {
  accessFor,
  appIdsInRequest,
  canSeeApp,
  isRole,
  jobIdInPath,
  memberAccessKey,
  memberKey,
  readAccessFile,
  roleFromClaims,
  setMemberApps,
  usernameFromClaims,
  type Access,
  type Role,
} from './access.js';
import { ACCEPTANCE_STANDARD_TAG } from './report/acceptance.js';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { listMediaSegments, readAudioLevels, withRecordingUrls } from './liveMedia.js';
import { DEVICE_LOG_KINDS, readDeviceLogs, type DeviceLogKind } from './deviceLogs.js';
import {
  readTakeoverScript,
  readTakeoverState,
  takeoverScriptToYaml,
  TakeoverValidationError,
  validateTakeoverAction,
  writeTakeoverAction,
  writeTakeoverState,
} from './takeover.js';
import { generateInsights } from './report/insights.js';
import { GEN_LOCALES, cacheSuffix, parseGenLocale, type GenLocale } from './genLocale.js';
import { CATALOG, findEntry, modelsForSeat, type Seat, type Channel, type CoordSystem } from './modelCatalog.js';
import { isPriceable, resolvePrice } from './pricing.js';
import { buildEstimate, loadJobCost } from './jobCost.js';

/** 只讀 job.json 的 backend(費用路由判斷要不要查 Device Farm);找不到任務回 null。 */
async function readJobJsonBackend(s3: import('@aws-sdk/client-s3').S3Client, bucket: string, tenantId: string, jobId: string): Promise<string | null> {
  try {
    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `tenants/${tenantId}/jobs/${jobId}/job.json` }));
    const j = JSON.parse((await r.Body?.transformToString()) ?? '{}') as { backend?: string };
    return j.backend ?? 'unknown';
  } catch {
    return null;
  }
}
import type { ScannedModel } from './modelScan.js';
import { MODEL_SEATS, validSeatsFor, type ModelSeat, type ModelAdminConfig, type ModelAdminEntry } from './modelAdminStore.js';
import type { DraftAcceptanceItem, DraftOptions } from './draft.js';
import {
  readKnowledge,
  writeKnowledge,
  clearMemory,
  type Locality as MemLocality,
} from './knowledge.js';
import {
  listSecretRefs,
  putSecretRef,
  deleteSecretRef,
  SecretRefError,
} from './secretRefStore.js';
import { tenantSecretPrefix } from './secretRefs.js';
import type { SecretWriter } from './secretValueStore.js';
import {
  buildVersionReport,
  looksLikeToken,
  startUpdate,
  UpdateError,
  type SystemUpdatePorts,
} from './systemUpdate.js';
import {
  getLogQuery,
  listLogSources,
  LogQueryError,
  startLogQuery,
  type SystemLogsPorts,
} from './systemLogs.js';
import {
  getUitarsStatus,
  setUitars,
  uitarsAvailable,
  UitarsSwitchError,
  type UitarsPorts,
} from './uitarsSwitch.js';
import {
  listAppCredentials,
  putAppCredential,
  deleteAppCredential,
  isValidCredentialKey,
} from './appCredentialsStore.js';
import {
  listSnapshotRecords,
  getSnapshotRecord,
  getSnapshotDetail,
  updateSnapshotRecord,
  deleteSnapshotRecord,
  planSnapshot,
  snapshotPlatformOf,
  SnapshotPlanError,
  SNAPSHOT_ID_RE,
  saveSnapshotSummary,
  type SnapshotRecord,
} from './snapshots.js';
import {
  registerDevice,
  listDevices,
  deleteDevice,
  DeviceError,
  type Hasher,
} from './devices.js';
import { readCaseTrend } from './trends.js';
import { aggregateEstimatedCost, buildDailyCost, DEVICE_FARM_USD_PER_MIN, windowShared, type DeviceSessionUsage, type RealCost } from './cost.js';
import { parseCase, runStats, type CaseOverviewItem } from './caseOverview.js';
import type { TaskListItem } from './tasks.js';
import {
  addHint,
  applyEdit,
  deleteHint,
  HintNotFoundError,
  HintValidationError,
  isTransientScreenName,
  listHints,
  parseEditOp,
  updateHint,
} from './memoryHints.js';
import {
  CommandValidationError,
  listCommands,
  newCommandId,
  validateCommandBody,
  writeCommand,
  type OperatorCommand,
} from './operatorCommands.js';
import { readMemoryOverview, memScreenshotKey, isMemShotId } from './memoryStructure.js';
import {
  MemoryImportConflictError,
  buildMemoryExport,
  importScreenshotKey,
  parseImportBundle,
  parseMdLang,
  planMemoryImport,
  readImportTarget,
  writeImport,
} from './memoryTransfer.js';
import { generateScenarioTemplates } from './scenarioTemplates.js';
import {
  listKnowledgeBases,
  getKnowledgeBase,
  createKnowledgeBase,
  updateKnowledgeBase,
  deleteKnowledgeBase,
  cloneKnowledgeBase,
  setBedrockCoords,
  validateCreateKb,
  validateUpdateKb,
  ValidationError as KbValidationError,
  NotFoundError as KbNotFoundError,
  kbVisibleTo,
  kbEditableBy,
  setKbScope,
  type KnowledgeBaseRecord,
} from './knowledgeBases.js';
import { genreBuiltinKbId, explorationGoalForGenre, isBuiltinKbId } from './builtinKnowledgeBases.js';
import { buildStructuredReport, type EngineJob, type EngineKb } from './report/engine.js';
import { listSelectableMetrics } from './report/metricSelect.js';
import { mergeSpecs, specFromKb } from './report/reportSpec.js';
import { addKbRefs, getKbUsage, removeKbRefs, syncAppKbRefs, tenantUsageMap } from './kbRefs.js';
import { defaultControlsFor, describeControlCatalog, parseCaseControls, parseCaseKeys, reconcileControlsWithText, sanitizeControls } from './controlSchemes.js';
import { isScriptedCase, withAssertionItems } from './scriptedCase.js';
import { domSpecErrors, parseDomSpec, stripDomBlock } from './domSpec.js';
import { ASK_MODELS, AskValidationError, askTask, cleanQuestion, clearAskHistory, readAskHistory } from './taskAsk.js';
import { OverrideValidationError, appendOverride, clearOverrides, composeHintText, parseRememberContext, readOverrides, validateOverrideInput } from './reportOverrides.js';
import { describeProfile } from './report/profiles.js';
import type { ReportInsights, StructuredReport } from './report/types.js';
import {
  provisionBedrockKb,
  teardownBedrockKb,
  presignDocUpload,
  listDocs,
  deleteDoc,
  startIngestion,
  getIngestionStatus,
  isKbConfigured,
  KbProvisionError,
} from './bedrockKb.js';

/** 與承載層(Lambda/本地)解耦的請求形狀。 */
export interface ApiRequest {
  method: string;
  path: string;
  /** 已由 authorizer 驗證的 JWT claims(不可信任請求主體自述值)。 */
  claims: unknown;
  /** 已解析的 JSON 請求主體(POST/PUT);GET 為 null。 */
  body?: unknown;
  /** query string 參數。 */
  query?: Record<string, string | undefined>;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

/** 依賴注入:讓核心可用 fake 測試,不綁死 AWS SDK。 */
export interface ApiDeps {
  getTenantS3: (tenantId: string) => Promise<S3Client>;
  /** 共用命名空間(shared/*)的 S3 client,跨租戶共用資源用(如知識庫),不經租戶隔離角色。 */
  sharedS3: S3Client;
  bucket: string;
  /** 快照截圖 → AI 摘要(快照分頁顯示;沒設定就不產生摘要)。 */
  summarizeShot?: (bytes: Uint8Array) => Promise<{ text: string; modelId: string } | null>;
  /** AI 草擬/編修案例 YAML(baseYaml 有值時為「範本感知編修」;opts 可指定模型與結構化驗收標準)。 */
  draftCase: (
    description: string,
    appId: string,
    baseYaml?: string,
    opts?: DraftOptions,
  ) => Promise<string>;
  /** 把任務送入分派佇列(注入以利測試)。 */
  enqueueJob: (msg: {
    tenantId: string;
    jobId: string;
    backend: Backend;
    vlmModel?: string;
    /** 各角色模型選擇(agent=控制遊戲、vlm=分析畫面、subagent=子代理);引擎據此解析單價並 Fail Closed。 */
    seats?: { agent?: string; vlm?: string; subagent?: string };
    /** 步數上限(未設=無上限)。 */
    maxSteps?: number;
    /** 預算上限(美元;未設=無上限)。 */
    budgetUsd?: number;
  }) => Promise<void>;
  /** 裝置 token 雜湊/產生(注入以利測試)。 */
  hasher: Hasher;
  /** 列出 Device Farm 真機池(可用手機;唯讀)。選填,未注入時 GET /devices/cloud 回空清單。 */
  listCloudDevices?: () => Promise<CloudDevice[]>;
  /** 列出執行基礎設施現況(容器 / EC2 主機 / GameLift Streams)。選填;未注入時 GET /devices/infra 回空資料。 */
  listRuntimeInfra?: () => Promise<RuntimeInfra>;
  /**
   * 列出執行中的計費資源(費用分析頁「執行中的資源」)。fresh = 不用快取(停止前重新確認)。
   * 選填;未注入時 GET /cost/resources 回空清單、停止回 501。
   */
  listRunningResources?: (opts?: { fresh?: boolean }) => Promise<{ items: RunningResource[]; errors?: string[] }>;
  /** Windows EC2 GPU 主機的映像建好了嗎(SSM 參數存在)。選填;未注入 = 不可用。 */
  windowsEc2Available?: () => Promise<boolean>;
  /** 停止一個執行中的資源(StopTask / TerminateInstances / TerminateStreamSession / StopRemoteAccessSession)。 */
  stopRunningResource?: (r: RunningResource) => Promise<void>;
  /** 用 LLM 判讀測試項目表的結構(欄位對應);未注入時 POST /cases/parse-sheet 回 501。 */
  parseSheet?: (grid: string[][]) => Promise<unknown>;
  /** 取 AWS 真實成本(Cost Explorer)。選填;未注入或失敗時費用頁只顯示估算成本。 */
  getRealCost?: (opts: { start?: string; end?: string }) => Promise<RealCost>;
  /** 列出 Device Farm remote access session 的實際計量分鐘(費用頁依任務歸屬)。選填。 */
  listDeviceSessions?: () => Promise<DeviceSessionUsage[]>;
  /** 成員管理(admin 專用)。選填;未注入時 /users 路由回 501。 */
  userAdmin?: UserAdmin;
  /** 測試憑證值寫入(Secrets Manager)。選填;未注入時 /secret-refs 僅登記名稱不存值。 */
  secretWriter?: SecretWriter;
  /** 系統更新(admin 專用)。選填;未注入時 /system/* 回 501。 */
  systemUpdate?: { ports: SystemUpdatePorts; repo: string };
  /**
   * UI-TARS 開關(admin 專用,系統管理頁)。選填;未注入時 /system/uitars 回 501,
   * 且 UI-TARS 一律視為關閉(模型清單不列、提交被拒)。
   */
  uitars?: { ports: UitarsPorts; endpointName: string; instanceType: string };
  /** 集中式日誌(admin 專用,系統管理頁)。選填;未注入時 /system/logs/* 回 501。 */
  systemLogs?: { ports: SystemLogsPorts };
  /** 任務 AI 問答用的 Bedrock client(測試注入;未注入時 taskAsk 自建)。 */
  askBedrock?: Pick<import('@aws-sdk/client-bedrock-runtime').BedrockRuntimeClient, 'send'>;
  /**
   * 模型管理(admin 專用,模型管理頁):掃描 Bedrock 可用模型 + 讀寫「哪些模型出現在哪個下拉」設定。
   * 選填;未注入時 /model-admin 回 501,且 GET /models 退回靜態目錄行為。
   */
  modelAdmin?: {
    scan: () => Promise<ScannedModel[]>;
    readConfig: () => Promise<ModelAdminConfig | null>;
    writeConfig: (cfg: ModelAdminConfig) => Promise<void>;
  };
}

/** Device Farm 真機池的精簡呈現(供裝置管理頁顯示 + 提交任務時挑機)。 */
export interface CloudDevice {
  /** 裝置 ARN(提交任務時當 deviceArn 明確指定要跑哪台)。 */
  arn?: string;
  name: string;
  /** 裝置平台(任務頁依 App 平台篩選)。 */
  platform?: 'android' | 'ios';
  os: string;
  arch: string;
  manufacturer: string;
  formFactor: string;
  availability?: string;
  /** 螢幕解析度(如 "1080x2340")。 */
  resolution?: string;
  /** 記憶體(位元組)。 */
  memoryBytes?: number;
  /** CPU 描述(如 "Qualcomm Snapdragon ... 2.84 GHz")。 */
  cpu?: string;
}

/**
 * 執行基礎設施現況(裝置管理頁的「容器 / 主機 / 串流」三區)。
 *
 * 這是**平台層**資料,不是租戶資料:ECS task、EC2 instance、GameLift stream group
 * 都是整個帳號共用的執行資源(和 /devices/cloud 一樣不經租戶隔離角色)。
 * 任何一段讀取失敗就把該段標進 errors,前端顯示「無法讀取」而不是假裝 0。
 */
export interface RuntimeInfra {
  /** Fargate 容器(Device Farm 控制器 / Web runner / Redroid 容器)。 */
  containers: {
    taskArn: string;
    cluster: string;
    status: string;
    cpu?: string;
    memory?: string;
    startedAt?: string;
  }[];
  /** 每任務 EC2 主機(Graviton + Redroid)。 */
  hosts: {
    instanceId: string;
    instanceType: string;
    state: string;
    az?: string;
    launchedAt?: string;
    jobId?: string;
  }[];
  /** GameLift Streams(Windows GPU 串流)容量與進行中的 session。 */
  streams: {
    groupId: string;
    status?: string;
    locations: {
      location: string;
      alwaysOn?: number;
      onDemand?: number;
      allocated?: number;
      idle?: number;
      status?: string;
    }[];
    activeSessions?: number;
  } | null;
  errors?: string[];
}

function json(status: number, body: unknown): ApiResponse {
  return { status, body };
}

/** 前端下拉用的模型項目(對齊 CatalogEntry + pricing)。 */
interface ModelListItem {
  modelId: string;
  displayName: string;
  channel: Channel;
  regions: string[];
  coordSystem: CoordSystem;
  seats: Seat[];
  unavailable?: string;
  /** 管理員在模型管理頁對「這個下拉」標了推薦(金勾勾)。 */
  recommended?: boolean;
}

/** 把管理頁設定的 entry 轉成下拉項目形狀(座位含 draft,這裡回傳 catalog 的三座位子集供前端)。 */
function entryToListItem(e: ModelAdminEntry, seat?: ModelSeat): ModelListItem {
  const seats = e.seats.filter((s): s is Seat => s === 'agent' || s === 'vlm' || s === 'subagent');
  // 靜態目錄是實測值的權威(座標系、叫不叫得動);管理頁設定存的是當時掃描的推斷值,可能已過時。
  const cat = findEntry(e.modelId);
  return {
    modelId: e.modelId,
    displayName: e.displayName,
    channel: e.channel,
    regions: ['us-west-2'],
    coordSystem: cat?.coordSystem ?? e.coordSystem,
    seats,
    ...(cat?.unavailable ? { unavailable: cat.unavailable } : {}),
    ...(seat && e.recommended?.includes(seat) ? { recommended: true } : {}),
  };
}

/**
 * 某座位「實際可選」的模型清單:有管理頁設定就用設定(且必須查得到單價),
 * 沒設定則退回靜態目錄(draft 併用 agent 的靜態清單)。供下拉、提交校驗、草擬校驗共用。
 */
async function effectiveSeatModels(deps: ApiDeps, seat: ModelSeat): Promise<ModelListItem[]> {
  const cfg = deps.modelAdmin ? await deps.modelAdmin.readConfig() : null;
  if (cfg && cfg.entries.length) {
    const picked = cfg.entries
      .filter((e) => e.seats.includes(seat) && isPriceable(e.modelId))
      .map((e) => entryToListItem(e, seat));
    // AI 問答是後來加的座位:舊設定裡沒人勾過時,先沿用預設模型,不讓問答整個不能用。
    if (picked.length || seat !== 'ask') return picked;
  }
  return staticSeatModels(seat);
}

/** 沒有模型管理設定時的預設清單(靜態目錄)。draft 用 agent 的清單;ask 用問答預設模型。 */
function staticSeatModels(seat: ModelSeat): ModelListItem[] {
  if (seat === 'ask') return CATALOG.filter((m) => ASK_MODELS.includes(m.modelId)).map(catalogToListItem);
  const base: Seat = seat === 'draft' ? 'agent' : seat;
  return modelsForSeat(base).map(catalogToListItem);
}

function catalogToListItem(m: (typeof CATALOG)[number]): ModelListItem {
  return {
    modelId: m.modelId,
    displayName: m.displayName,
    channel: m.channel,
    regions: m.regions,
    coordSystem: m.coordSystem,
    seats: m.seats,
    ...(m.unavailable ? { unavailable: m.unavailable } : {}),
  };
}

/** UI-TARS 合成一筆(非 Bedrock,掃描不會回),讓管理頁能一併開關;座標像素、僅 vlm。 */
function uitarsScanned(): ScannedModel {
  return {
    modelId: 'uitars',
    baseId: 'uitars',
    displayName: 'UI-TARS 1.5 7B(SageMaker · 定位專用)',
    provider: 'ByteDance',
    channel: 'sagemaker',
    coordSystem: 'pixel',
    image: true,
    text: false, // 僅定位(vlm),不坐 agent/subagent/draft
    onDemand: true,
  };
}

/**
 * API 核心:純 Request→Response,claims 已由 authorizer 驗證。
 * 租戶身分只從 claims 推導(Req 1.2/1.3),身分推不出即 401(Req 1.4)。
 */
export async function handleRequest(
  req: ApiRequest,
  deps: ApiDeps,
): Promise<ApiResponse> {
  let tenant: TenantContext;
  try {
    tenant = tenantFromClaims(req.claims);
  } catch (err) {
    if (err instanceof UnauthorizedError) return json(401, { error: err.message });
    throw err;
  }

  const route = `${req.method} ${req.path}`;
  const role = roleFromClaims(req.claims);

  try {
    // 專案(遊戲)存取:只有被限定專案的成員才需要檢查;管理員與舊成員不讀名單。
    let access: Access | null = null;
    const getAccess = async (): Promise<Access> => {
      if (access) return access;
      const username = usernameFromClaims(req.claims);
      const file = role === 'member' ? await readAccessFile(await deps.getTenantS3(tenant.tenantId), deps.bucket, tenant.tenantId) : null;
      access = accessFor(role, username, file);
      return access;
    };
    if (role === 'member') {
      const denied = await guardProjectAccess(req, deps, tenant.tenantId, getAccess);
      if (denied) return denied;
    }
    const res = await routeRequest();
    if (role === 'member' && res.status === 200 && LIST_ROUTES.has(route)) {
      const a = await getAccess();
      if (!a.allApps) return { ...res, body: filterListBody(route, res.body, a) };
    }
    if (role === 'member' && res.status === 200 && req.method === 'GET' && /^\/knowledge-bases\/[^/]+\/usage$/.test(req.path)) {
      // 知識庫的「誰在用」:不列出自己看不到的專案與任務。
      const a = await getAccess();
      const u = res.body as { apps?: Array<{ appId: string }>; jobs?: Array<{ appId?: string }> } | null;
      if (!a.allApps && u) {
        return { ...res, body: { ...u, apps: (u.apps ?? []).filter((x) => canSeeApp(a, x.appId)), jobs: (u.jobs ?? []).filter((x) => canSeeApp(a, x.appId)) } };
      }
    }
    if (role === 'member' && res.status === 201 && route === 'POST /apps') {
      // 成員自己建的專案自動加進他的名單(否則建完就看不到)。
      const a = await getAccess();
      const id = (res.body as { id?: unknown } | null)?.id;
      if (!a.allApps && typeof id === 'string') {
        await setMemberApps(await deps.getTenantS3(tenant.tenantId), deps.bucket, tenant.tenantId, a.username, [...a.apps, id], a.username);
      }
    }
    return res;
  } catch (err) {
    return mapError(err);
  }

  async function routeRequest(): Promise<ApiResponse> {
  try {
    switch (route) {
      case 'GET /me': {
        const a = role === 'member' ? await (async () => {
          const file = await readAccessFile(await deps.getTenantS3(tenant.tenantId), deps.bucket, tenant.tenantId).catch(() => null);
          return accessFor(role, usernameFromClaims(req.claims), file);
        })() : accessFor(role, usernameFromClaims(req.claims), null);
        return json(200, {
          tenantId: tenant.tenantId,
          email: tenant.email,
          role,
          apps: a.allApps ? '*' : [...a.apps],
          isAdmin: isAdmin(req.claims),
        });
      }

      // ── 系統更新(admin 專用)────────────────────────────────────────
      // 這些路由最終會觸發 CodeBuild 以 CDK 重新部署整個平台,blast radius 是整個帳號,
      // 所以一律 requireAdmin,並且每次觸發都寫審計紀錄(誰、何時、哪個版本)。
      case 'GET /system/version': {
        requireAdmin(req.claims);
        if (!deps.systemUpdate) return json(501, { error: '系統更新未設定' });
        const report = await buildVersionReport(deps.systemUpdate.ports, deps.systemUpdate.repo);
        return json(200, report);
      }

      case 'GET /system/history': {
        requireAdmin(req.claims);
        if (!deps.systemUpdate) return json(501, { error: '系統更新未設定' });
        const items = await deps.systemUpdate.ports.readHistory();
        return json(200, { items });
      }

      case 'POST /system/update': {
        requireAdmin(req.claims);
        if (!deps.systemUpdate) return json(501, { error: '系統更新未設定' });
        const body = (req.body ?? {}) as Record<string, unknown>;
        const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
        if (!ref) throw new BadRequestError('ref 為必填(要部署的 tag / 分支 / commit sha)');
        try {
          const started = await startUpdate(deps.systemUpdate.ports, deps.systemUpdate.repo, {
            ref,
            by: tenant.email ?? tenant.tenantId,
            ...(body.runTests === false ? { runTests: false } : {}),
            ...(body.force === true ? { force: true } : {}),
          });
          return json(202, started);
        } catch (err) {
          if (err instanceof UpdateError) return json(409, { error: err.message });
          throw err;
        }
      }

      case 'PUT /system/github-token': {
        requireAdmin(req.claims);
        if (!deps.systemUpdate) return json(501, { error: '系統更新未設定' });
        const body = (req.body ?? {}) as Record<string, unknown>;
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        // 只回「已設定」,永不回傳或記錄 token 本身。
        if (!looksLikeToken(token)) throw new BadRequestError('token 格式不正確(至少 20 個字元,只含英數與 - _)');
        await deps.systemUpdate.ports.writeToken(token);
        return json(200, { tokenConfigured: true });
      }

      // UI-TARS 開關:開啟會建 SageMaker GPU endpoint(按小時計費),所以只有 admin 能動。
      case 'GET /system/uitars': {
        requireAdmin(req.claims);
        if (!deps.uitars) return json(501, { error: 'UI-TARS 開關未設定' });
        return json(200, await getUitarsStatus(deps.uitars.ports, deps.uitars));
      }

      case 'PUT /system/uitars': {
        requireAdmin(req.claims);
        if (!deps.uitars) return json(501, { error: 'UI-TARS 開關未設定' });
        const body = (req.body ?? {}) as Record<string, unknown>;
        if (typeof body.enabled !== 'boolean') throw new BadRequestError('enabled 必須是 true 或 false');
        try {
          const status = await setUitars(deps.uitars.ports, deps.uitars, body.enabled, tenant.email ?? tenant.tenantId);
          return json(200, status);
        } catch (err) {
          if (err instanceof UitarsSwitchError) return json(409, { error: err.message });
          throw err;
        }
      }

      // 集中式日誌(admin 專用):跨服務查 CloudWatch Logs,方便除錯整條鏈路。唯讀。
      case 'GET /system/logs/sources': {
        requireAdmin(req.claims);
        if (!deps.systemLogs) return json(501, { error: '集中式日誌未設定' });
        const items = await listLogSources(deps.systemLogs.ports);
        return json(200, { items });
      }

      case 'POST /system/logs/query': {
        requireAdmin(req.claims);
        if (!deps.systemLogs) return json(501, { error: '集中式日誌未設定' });
        const body = (req.body ?? {}) as Record<string, unknown>;
        try {
          const started = await startLogQuery(deps.systemLogs.ports, {
            ...(Array.isArray(body.sources) ? { sources: body.sources.filter((x): x is string => typeof x === 'string') } : {}),
            ...(typeof body.minutes === 'number' ? { minutes: body.minutes } : {}),
            ...(typeof body.start === 'number' ? { start: body.start } : {}),
            ...(typeof body.end === 'number' ? { end: body.end } : {}),
            ...(typeof body.pattern === 'string' ? { pattern: body.pattern } : {}),
            ...(typeof body.limit === 'number' ? { limit: body.limit } : {}),
          });
          return json(200, started);
        } catch (err) {
          if (err instanceof LogQueryError) throw new BadRequestError(err.message);
          throw err;
        }
      }

      case 'GET /tenants': {
        // 租戶清單(平台管理員):登記簿 ∪ 成員身上的租戶 ∪ 設過上限的租戶,附成員數、專案數、上限。
        requireAdmin(req.claims);
        const [reg, caps, members] = await Promise.all([
          readTenantRegistry(deps.sharedS3, deps.bucket),
          readTenantCaps(deps.sharedS3, deps.bucket),
          deps.userAdmin ? deps.userAdmin.listMembers() : Promise.resolve([] as MemberRecord[]),
        ]);
        const ids = [...new Set([...Object.keys(reg.tenants), ...members.map((m) => m.tenantId ?? ''), ...Object.keys(caps.tenants)])]
          .filter((x) => TENANT_ID_RE.test(x))
          .sort();
        const items = await Promise.all(ids.map(async (id) => {
          const ms = members.filter((m) => m.tenantId === id);
          const apps = await listApps(await deps.getTenantS3(id), deps.bucket, id).then((a) => a.length).catch(() => null);
          return {
            id,
            name: reg.tenants[id]?.name ?? id,
            registered: !!reg.tenants[id],
            createdAt: reg.tenants[id]?.createdAt ?? null,
            members: ms.length,
            tenantAdmins: ms.filter((m) => m.tenantAdmin && !m.admin).length,
            apps,
            capUsd: caps.tenants[id]?.monthlyUsd ?? null,
          };
        }));
        return json(200, { items });
      }

      case 'POST /tenants': {
        // 建立租戶(平台管理員):id + 名稱,可同時建立第一位租戶管理員。
        requireAdmin(req.claims);
        const b = (req.body ?? {}) as { id?: unknown; name?: unknown; admin?: { email?: unknown; password?: unknown } };
        const id = typeof b.id === 'string' ? b.id.trim() : '';
        if (!TENANT_ID_RE.test(id)) return json(400, { error: '租戶 id 僅允許英數與 - _,長度 2~64' });
        const name = validateTenantName(b.name ?? id);
        if (!name) return json(400, { error: '租戶名稱 1~80 字' });
        const reg = await readTenantRegistry(deps.sharedS3, deps.bucket);
        if (reg.tenants[id]) return json(409, { error: `租戶 ${id} 已存在` });
        let adminInput: CreateMemberInput | null = null;
        if (b.admin && (b.admin.email || b.admin.password)) {
          if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
          adminInput = { ...validateCreateMember({ email: b.admin.email, password: b.admin.password }), tenantId: id, admin: false, tenantAdmin: true };
        }
        const entry = await upsertTenant(deps.sharedS3, deps.bucket, id, name, usernameFromClaims(req.claims));
        let admin: MemberRecord | null = null;
        if (adminInput && deps.userAdmin) {
          try {
            admin = await deps.userAdmin.createMember(adminInput);
          } catch (err) {
            // 租戶已建好;管理員建立失敗(例:email 已存在)時明講,讓使用者到成員管理再加。
            return json(201, { id, ...entry, adminError: err instanceof Error ? err.message : String(err) });
          }
        }
        return json(201, { id, ...entry, ...(admin ? { admin: { email: admin.email, role: 'tenant-admin' } } : {}) });
      }

      case 'GET /users': {
        // 成員管理:平台管理員看全部;租戶管理員只看自己租戶。每列附角色與可用專案。
        requireTenantAdmin(req.claims);
        if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
        const all = await deps.userAdmin.listMembers();
        const mine = role === 'platform-admin' ? all : all.filter((m) => m.tenantId === tenant.tenantId);
        const items = await withMemberAccess(deps, mine);
        return json(200, { items, role, tenantId: tenant.tenantId });
      }

      case 'POST /users': {
        // 新增成員。租戶管理員:租戶固定為自己的、只能給「成員 / 租戶管理員」。
        requireTenantAdmin(req.claims);
        if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
        const input = validateCreateMember(req.body);
        const b = (req.body ?? {}) as { role?: unknown; apps?: unknown };
        const newRole: Role = isRole(b.role) ? b.role : input.admin ? 'platform-admin' : 'member';
        if (role === 'tenant-admin') {
          if (newRole === 'platform-admin') throw new ForbiddenError('租戶管理員不能建立平台管理員');
          input.tenantId = tenant.tenantId;
        }
        if (!TENANT_ID_RE.test(input.tenantId)) return json(400, { error: 'tenantId 僅允許英數與 - _,長度 2~64' });
        const apps = parseAppsInput(b.apps);
        if (apps === 'invalid') return json(400, { error: 'apps 必須是專案 id 陣列,或 "*"(全部專案)' });
        const member = await deps.userAdmin.createMember({
          ...input,
          admin: newRole === 'platform-admin',
          tenantAdmin: newRole === 'tenant-admin',
        });
        // 一般成員一定寫名單(沒給 = 空,建好後由租戶管理員分配);管理員不需要名單。
        if (newRole === 'member') {
          await setMemberApps(await deps.getTenantS3(input.tenantId), deps.bucket, input.tenantId, memberAccessKey(member), apps === '*' ? null : (apps ?? []), usernameFromClaims(req.claims));
        }
        return json(201, { ...member, role: newRole, apps: newRole === 'member' && apps !== '*' ? (apps ?? []) : '*' });
      }

      case 'GET /apps': {
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const records = await listApps(s3, deps.bucket, tenant.tenantId);
        // 為有圖示的 App 附上限時 presigned GET URL(小截圖直顯,位元組不經 Lambda)。
        // withBuilds:只有舊 artifactId 沒有 builds[] 的 App,讀取時補成「一個版本」,
        // 前端就能一致地處理版本清單(不改寫 S3)。
        const items = await Promise.all(
          records.map((r) => enrichAppIcon(s3, deps.bucket, tenant.tenantId, withBuilds(r))),
        );
        return json(200, { items });
      }

      case 'POST /apps': {
        const input = validateCreateApp(req.body);
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const record = await createApp(s3, deps.bucket, tenant.tenantId, input);
        // 知識庫引用索引(刪除防呆);失敗不擋建立。
        await addKbRefs(deps.sharedS3, deps.bucket, record.defaultKnowledgeBaseIds, { type: 'app', tenantId: tenant.tenantId, appId: record.id }).catch(() => {});
        const enriched = await enrichAppIcon(s3, deps.bucket, tenant.tenantId, record);
        return json(201, enriched);
      }

      case 'POST /uploads': {
        const parsed = parseUploadBody(req.body);
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const { url, key } = await createUploadUrl(
          s3,
          deps.bucket,
          tenant.tenantId,
          parsed.artifactId,
          parsed.kind,
        );
        return json(200, { url, key, artifactId: parsed.artifactId });
      }

      case 'GET /knowledge-bases': {
        // 平台共用 + 自己租戶的(平台管理員看全部,並標出是哪個租戶的)。
        const kbAdmin = isAdmin(req.claims);
        const items = (await listKnowledgeBases(deps.sharedS3, deps.bucket))
          .filter((k) => kbVisibleTo(k, tenant.tenantId, kbAdmin))
          .map((k) => ({ ...k, editable: kbEditableBy(k, tenant.tenantId, kbAdmin) }));
        // 附上「目前租戶」的使用數(App 預設 + 任務),供列表顯示「使用中」與刪除前提示。
        // 掃描失敗不擋列表(只是看不到使用數)。
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const usage = await tenantUsageMap(s3, deps.bucket, tenant.tenantId).catch(() => null);
        const withUsage = usage
          ? items.map((k) => ({ ...k, usage: usage.get(k.id) ?? { apps: 0, jobs: 0 } }))
          : items;
        // globalTemplate:所有類型都會套用的通用規則/門檻(知識庫頁規格編輯器可逐項停用/覆寫)。
        return json(200, { items: withUsage, globalTemplate: describeProfile('global') });
      }

      case 'POST /knowledge-bases': {
        const input = validateCreateKb(req.body);
        // 歸屬:平台管理員可選「平台共用」(預設)或「租戶自有」;其他人建的一律是自己租戶的。
        const kbOwner = kbOwnerFromBody(req.body, tenant.tenantId, isAdmin(req.claims));
        const record = await createKnowledgeBase(deps.sharedS3, deps.bucket, { ...input, ...kbOwner });
        // 若請求要求接文件檢索(PDF/文件),runtime 建整座 Bedrock KB(有雲資源與成本)。
        const wantRetrieval = (req.body as { enableRetrieval?: boolean })?.enableRetrieval === true;
        if (wantRetrieval && isKbConfigured()) {
          try {
            const coords = await provisionBedrockKb(deps.bucket, record.id);
            const withCoords = await setBedrockCoords(deps.sharedS3, deps.bucket, record.id, {
              bedrockKbId: coords.bedrockKbId,
              bedrockKbArn: coords.bedrockKbArn,
              dataSourceId: coords.dataSourceId,
              vectorBucketName: coords.vectorBucketName,
              indexName: coords.indexName,
              docsPrefix: coords.docsPrefix,
            });
            return json(201, withCoords);
          } catch (err) {
            // 建 Bedrock KB 失敗:保留已建的 Markdown 記錄,回帶警告(前端可提示重試接文件)。
            return json(201, {
              ...record,
              provisionError: err instanceof Error ? err.message : String(err),
            });
          }
        }
        return json(201, record);
      }

      case 'GET /control-schemes': {
        // 遊戲操作行為目錄(建立測試腳本時的圖像化勾選;依類型預選建議)。
        return json(200, describeControlCatalog());
      }

      case 'GET /cases/overview': {
        // 案例總覽:解析後的案例設定 + 執行統計(次數/通過率/最近結果/費用,含真機分鐘)。
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const [cases, { items: jobs }, sessions] = await Promise.all([
          listCasesDetailed(s3, deps.bucket, tenant.tenantId),
          listJobs(s3, deps.bucket, tenant.tenantId, verdictOpts(deps, s3, tenant.tenantId)),
          deps.listDeviceSessions ? deps.listDeviceSessions().catch(() => null) : Promise.resolve(null),
        ]);
        const minutes = new Map<string, number>();
        for (const s of sessions ?? []) if (s.jobId) minutes.set(s.jobId, (minutes.get(s.jobId) ?? 0) + s.meteredMinutes);
        const costOf = (t: TaskListItem) =>
          (typeof t.billableSpendUsd === 'number' ? t.billableSpendUsd : 0) + (minutes.get(t.jobId) ?? 0) * DEVICE_FARM_USD_PER_MIN;
        const byCase = new Map<string, TaskListItem[]>();
        for (const j of jobs) {
          const k = `${j.appId}/${j.caseId}`;
          byCase.set(k, [...(byCase.get(k) ?? []), j]);
        }
        const items: CaseOverviewItem[] = cases.map((c) => ({
          id: c.id,
          app: c.app,
          name: c.name,
          ...(c.version ? { version: c.version } : {}),
          ...(c.updatedAt ? { updatedAt: c.updatedAt } : {}),
          ...(c.updatedBy ? { updatedBy: c.updatedBy } : {}),
          versionCount: c.versionCount,
          parsed: parseCase(c.yaml),
          stats: runStats(byCase.get(`${c.app}/${c.id}`) ?? [], c.version, costOf),
        }));
        items.sort((a, b) => (b.stats.last?.createdAt ?? b.updatedAt ?? '').localeCompare(a.stats.last?.createdAt ?? a.updatedAt ?? ''));
        return json(200, { items, deviceDataAvailable: sessions !== null });
      }

      case 'GET /cases': {
        // ?app= 只回該 App 的案例(工作區用;不帶則回全租戶)。
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const all = await listCases(s3, deps.bucket, tenant.tenantId);
        const app = req.query?.['app'];
        return json(200, { items: app ? all.filter((c) => c.app === app) : all });
      }

      case 'GET /reports': {
        // 報告清單 = 任務清單(前端只顯示已終局者)。?app= 只回該 App。
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const { items } = await listJobs(s3, deps.bucket, tenant.tenantId, verdictOpts(deps, s3, tenant.tenantId));
        const app = req.query?.['app'];
        return json(200, { items: app ? items.filter((x) => x.appId === app) : items });
      }

      // ── 模型管理(admin 專用,模型管理頁)──────────────────────────────
      // 掃描 Bedrock 當前可用模型 + 當前勾選設定。只「呈現」查得到單價的(Fail Closed);
      // 查無單價的放 unpriced,前端另區提示(偵測到但尚未定價,已隱藏)。
      case 'GET /model-admin': {
        requireAdmin(req.claims);
        if (!deps.modelAdmin) return json(501, { error: '模型管理未設定' });
        const [scanned, cfg] = await Promise.all([
          deps.modelAdmin.scan(),
          deps.modelAdmin.readConfig(),
        ]);
        const all = [...scanned, uitarsScanned()];
        const enabledBy = new Map<string, ModelSeat[]>();
        const recommendedBy = new Map<string, ModelSeat[]>();
        for (const e of cfg?.entries ?? []) {
          enabledBy.set(e.modelId, e.seats);
          if (e.recommended?.length) recommendedBy.set(e.modelId, e.recommended);
        }
        const uitarsOn = deps.uitars ? await uitarsAvailable(deps.uitars.ports) : false;
        const models: unknown[] = [];
        const unpriced: unknown[] = [];
        for (const m of all) {
          if (m.modelId === 'uitars' && !uitarsOn) continue; // UI-TARS 關閉時不列(開了才可選)
          let pricing: { inputPerM: number; outputPerM: number; estimated?: boolean; globalPrice?: { inputPerM: number; outputPerM: number } } | null = null;
          try {
            const p = resolvePrice(m.modelId);
            pricing = {
              inputPerM: p.inputPerM,
              outputPerM: p.outputPerM,
              ...(p.estimated ? { estimated: true } : {}),
              ...(p.globalPrice ? { globalPrice: p.globalPrice } : {}),
            };
          } catch { pricing = null; }
          const row = {
            modelId: m.modelId,
            displayName: m.displayName,
            provider: m.provider,
            channel: m.channel,
            coordSystem: m.coordSystem,
            image: m.image,
            text: m.text,
            onDemand: m.onDemand,
            ...(m.unavailable ? { unavailable: m.unavailable } : {}),
          };
          if (pricing) {
            models.push({
              ...row,
              pricing,
              seats: enabledBy.get(m.modelId) ?? [],
              recommended: recommendedBy.get(m.modelId) ?? [],
            });
          } else {
            unpriced.push(row);
          }
        }
        return json(200, {
          models,
          unpriced,
          ...(cfg ? { config: { updatedAt: cfg.updatedAt, updatedBy: cfg.updatedBy } } : { config: null }),
        });
      }

      case 'PUT /model-admin': {
        requireAdmin(req.claims);
        if (!deps.modelAdmin) return json(501, { error: '模型管理未設定' });
        const body = (req.body ?? {}) as { selections?: Record<string, unknown>; recommended?: Record<string, unknown> };
        const selections = body.selections;
        const recMap = body.recommended && typeof body.recommended === 'object' ? body.recommended : {};
        if (!selections || typeof selections !== 'object') {
          throw new BadRequestError('selections 必須是物件 { modelId: ["vlm","agent",...] }');
        }
        const scanned = [...(await deps.modelAdmin.scan()), uitarsScanned()];
        const byId = new Map(scanned.map((m) => [m.modelId, m]));
        const entries: ModelAdminEntry[] = [];
        for (const [modelId, rawSeats] of Object.entries(selections)) {
          const m = byId.get(modelId);
          if (!m) continue; // 未知/已下架的忽略
          const seats = validSeatsFor(m.image, m.text, rawSeats);
          if (seats.length === 0) continue; // 沒勾任何座位 = 不納入設定
          if (!isPriceable(m.modelId)) {
            return json(400, { error: `模型查無單價,無法啟用(Fail Closed): ${m.modelId}` });
          }
          // 實呼驗證過叫不動的(配額 0、需要帳號層設定…):勾了也會在任務第一次呼叫模型時失敗。
          if (m.unavailable) continue;
          // 推薦必須是已勾選座位的子集(沒開放的下拉不能推薦)。
          const rec = validSeatsFor(m.image, m.text, recMap[modelId]).filter((s) => seats.includes(s));
          entries.push({
            modelId: m.modelId,
            displayName: m.displayName,
            provider: m.provider,
            channel: m.channel,
            coordSystem: m.coordSystem,
            image: m.image,
            text: m.text,
            seats,
            ...(rec.length ? { recommended: rec } : {}),
          });
        }
        const config: ModelAdminConfig = {
          updatedAt: new Date().toISOString(),
          updatedBy: tenant.email ?? tenant.tenantId,
          entries,
        };
        await deps.modelAdmin.writeConfig(config);
        return json(200, { ok: true, count: entries.length });
      }

      case 'GET /models': {
        // 模型目錄(Req 8):可依 seat 過濾(agent/vlm/subagent/draft)。不需租戶 S3。
        // 有「模型管理」設定就以設定為準(管理員勾選的清單),否則退回靜態目錄。
        // 附上每模型的當前有效單價(input/output 每百萬 token),供前端下拉呈現費用。
        const seatRaw = req.query?.['seat'];
        const seat = (MODEL_SEATS as string[]).includes(seatRaw ?? '') ? (seatRaw as ModelSeat) : undefined;
        // 下拉一律依模型管理頁的勾選(管理員與一般成員都一樣),讓「勾什麼就出現什麼」;
        // 有標推薦(金勾勾)的帶 recommended:true,前端置頂並加 ★。沒設定則退回靜態目錄。
        let all: ModelListItem[];
        if (seat) {
          all = await effectiveSeatModels(deps, seat);
        } else {
          const cfg = deps.modelAdmin ? await deps.modelAdmin.readConfig() : null;
          all = cfg && cfg.entries.length
            ? cfg.entries.filter((e) => isPriceable(e.modelId)).map((e) => entryToListItem(e))
            : CATALOG.map(catalogToListItem);
        }
        // UI-TARS 只有在系統管理頁開啟(endpoint InService)時才列出;關閉時選了也不能用。
        const hasUitars = all.some((m) => m.modelId === 'uitars');
        const uitarsOn = hasUitars && deps.uitars ? await uitarsAvailable(deps.uitars.ports) : false;
        const base = uitarsOn ? all : all.filter((m) => m.modelId !== 'uitars');
        const items = base.map((m) => {
          try {
            const p = resolvePrice(m.modelId);
            return {
              ...m,
              pricing: {
                inputPerM: p.inputPerM,
                outputPerM: p.outputPerM,
                ...(p.estimated ? { estimated: true } : {}),
                // 顯示的是區域價、官方另有較便宜的 Global 價時才帶(介面標「區域價」)。
                ...(p.globalPrice ? { globalPrice: p.globalPrice } : {}),
              },
            };
          } catch {
            return m; // 查無價(理論上不會,啟動斷言保證)——原樣回,前端不顯示價
          }
        });
        return json(200, { items });
      }

      case 'GET /knowledge': {
        const app = req.query?.['app'];
        if (!app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const content = await readKnowledge(s3, deps.bucket, tenant.tenantId, app);
        return json(200, { app, content });
      }

      case 'PUT /knowledge': {
        const b = (req.body ?? {}) as { app?: string; content?: string };
        if (!b.app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        await writeKnowledge(s3, deps.bucket, tenant.tenantId, b.app, b.content ?? '');
        return json(200, { app: b.app });
      }

      case 'POST /memory/clear': {
        const b = (req.body ?? {}) as { app?: string; locality?: string };
        if (!b.app) return json(400, { error: 'app 為必填' });
        const locality: MemLocality = b.locality === 'attached' ? 'attached' : 'cloud';
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const removed = await clearMemory(s3, deps.bucket, tenant.tenantId, b.app, locality);
        return json(200, { app: b.app, locality, removed });
      }

      case 'GET /secret-refs': {
        // 只回引用名稱/標籤,永不回機密值(Req 14.4)。
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const items = await listSecretRefs(s3, deps.bucket, tenant.tenantId);
        return json(200, { items });
      }

      case 'PUT /secret-refs': {
        // 前端傳短鍵(如 TEST_USERNAME)+ 值 + 標籤;後端組出完整機密名(含租戶前綴),
        // 值寫進 Secrets Manager(不落 S3、不回傳),名稱登記進 secret-refs.json。
        // 相容既有用法:也接受已含前綴的完整 name。
        const b = (req.body ?? {}) as { name?: string; key?: string; value?: string; label?: string };
        const prefix = tenantSecretPrefix(tenant.tenantId);
        const rawKey = (b.key ?? b.name ?? '').trim();
        if (!rawKey) return json(400, { error: 'key(或 name)為必填' });
        // 短鍵只允許安全字元(避免注入到機密名);已含前綴則原樣沿用。
        const fullName = rawKey.startsWith(prefix) ? rawKey : `${prefix}${rawKey}`;
        const shortKey = fullName.slice(prefix.length);
        if (!/^[A-Za-z0-9_.-]+$/.test(shortKey)) {
          return json(400, { error: 'key 僅允許英數與 _ . -' });
        }
        // 有帶 value 才寫值(需 secretWriter);沒帶 value 則只更新登記(相容舊行為)。
        if (b.value !== undefined && b.value !== '') {
          if (!deps.secretWriter) return json(501, { error: '未啟用機密值寫入' });
          await deps.secretWriter.putSecretValue(fullName, b.value);
        }
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const entry = await putSecretRef(s3, deps.bucket, tenant.tenantId, {
          name: fullName,
          ...(b.label ? { label: b.label } : {}),
        });
        // 只回名稱/標籤,永不回值(Req 14.4)。
        return json(200, entry);
      }

      case 'DELETE /secret-refs': {
        // 支援短鍵或完整 name;同時刪 Secrets Manager 值與登記。
        const prefix = tenantSecretPrefix(tenant.tenantId);
        const raw = req.query?.['name'] ?? req.query?.['key'];
        if (!raw) return json(400, { error: 'name(或 key)為必填' });
        const fullName = raw.startsWith(prefix) ? raw : `${prefix}${raw}`;
        if (deps.secretWriter) {
          await deps.secretWriter.deleteSecret(fullName).catch(() => {
            /* 刪值失敗不擋登記移除;runner 端缺值會保留佔位並警告 */
          });
        }
        const s3 = await deps.getTenantS3(tenant.tenantId);
        await deleteSecretRef(s3, deps.bucket, tenant.tenantId, fullName);
        return json(200, { name: fullName });
      }

      case 'GET /devices': {
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const items = await listDevices(s3, deps.bucket, tenant.tenantId);
        return json(200, { items });
      }

      case 'GET /devices/cloud': {
        // Device Farm 真機池(唯讀;跨租戶共用的雲端資源,不經租戶 S3)。未注入 lister 則回空清單。
        const items = deps.listCloudDevices ? await deps.listCloudDevices() : [];
        return json(200, { items });
      }

      case 'GET /devices/infra': {
        // 容器(ECS)/ 主機(EC2)/ 串流(GameLift Streams)現況。與 /devices/cloud 同性質:
        // 平台共用資源的唯讀快照,不經租戶 S3。未注入 lister 則回空資料。
        const infra: RuntimeInfra = deps.listRuntimeInfra
          ? await deps.listRuntimeInfra()
          : { containers: [], hosts: [], streams: null, errors: ['未啟用'] };
        return json(200, infra);
      }

      case 'GET /cost/resources': {
        requireTenantAdmin(req.claims);
        // 執行中的計費資源 + 估算已花費用 + 停止影響(所屬任務是否仍在跑)。
        if (!deps.listRunningResources) return json(200, { items: [], errors: ['未啟用'] });
        const caller = { tenantId: tenant.tenantId, admin: isAdmin(req.claims) };
        const listed = await deps.listRunningResources();
        const items = await viewResources(deps, caller, listed.items);
        return json(200, { items, ...(listed.errors?.length ? { errors: listed.errors } : {}), at: new Date().toISOString() });
      }

      case 'POST /cost/resources/stop': {
        requireTenantAdmin(req.claims);
        // 停止一個資源。只信任 kind + id:其餘(cluster、所屬任務、租戶)一律重新向 AWS 查一次,
        // 權限與影響也在這裡重新判斷,不採用前端畫面上的舊資料。
        if (!deps.listRunningResources || !deps.stopRunningResource) return json(501, { error: '停止資源未設定' });
        const b = (req.body ?? {}) as { kind?: unknown; id?: unknown; confirmRunning?: unknown };
        if (!isStopKind(b.kind) || typeof b.id !== 'string' || !b.id) return json(400, { error: 'kind 與 id 為必填' });
        const caller = { tenantId: tenant.tenantId, admin: isAdmin(req.claims) };
        const listed = await deps.listRunningResources({ fresh: true });
        const target = listed.items.find((r) => r.kind === b.kind && r.id === b.id);
        if (!target) return json(404, { error: '找不到這個資源(可能已經停止)' });
        const [view] = await viewResources(deps, caller, [target]);
        if (!view || !view.canStop) throw new ForbiddenError('沒有權限停止這個資源');
        if (view.impact === 'running' && b.confirmRunning !== true) {
          return json(409, { error: '這個資源所屬的測試仍在執行,停止會中止該測試', impact: view.impact, jobId: view.job?.jobId });
        }
        // 所屬測試還在跑:先走一般的停止測試流程(寫取消旗標 + 狀態落 cancelled),
        // 報告與任務列表才會顯示「已停止」而不是之後變成失聯。
        let cancelledJob: string | undefined;
        if (view.impact === 'running' && target.jobId && target.tenantId) {
          const r = await handleCancelTask(deps, target.tenantId, target.jobId);
          if (r.status === 200) cancelledJob = target.jobId;
        }
        await deps.stopRunningResource(target);
        return json(200, { stopped: { kind: target.kind, id: target.id }, impact: view.impact, ...(cancelledJob ? { cancelledJob } : {}) });
      }

      case 'GET /memory': {
        // Memory 導覽關係圖 + 統計(跨測試累積的 App 全景地圖)。app 必填。
        const app = req.query?.['app'];
        if (!app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const overview = await readMemoryOverview(s3, deps.bucket, tenant.tenantId, app);
        return json(200, overview);
      }

      case 'GET /memory/hints': {
        // 應用記憶(使用者教 AI 的經驗)。
        const app = req.query?.['app'];
        if (!app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        return json(200, { items: await listHints(s3, deps.bucket, tenant.tenantId, app) });
      }

      case 'POST /memory/hints': {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const app = typeof b['app'] === 'string' ? b['app'] : '';
        if (!app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const hint = await addHint(s3, deps.bucket, tenant.tenantId, app, {
          text: b['text'],
          ...(b['screen'] !== undefined ? { screen: b['screen'] } : {}),
          ...(b['pageId'] !== undefined ? { pageId: b['pageId'] } : {}),
          source: 'manual',
          ...(tenant.email ? { createdBy: tenant.email } : {}),
        });
        return json(201, hint);
      }

      case 'POST /memory/edit': {
        // 記憶地圖手動編修:改名 / 刪畫面 / 刪路徑(與還原)。存成覆寫層,不會被下一次執行洗掉。
        const b = (req.body ?? {}) as Record<string, unknown>;
        const app = typeof b['app'] === 'string' ? b['app'] : '';
        if (!app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const edits = await applyEdit(s3, deps.bucket, tenant.tenantId, app, parseEditOp(b));
        return json(200, edits);
      }

      case 'GET /memory/export': {
        // 記憶匯出:資料 + memory.md + 每張截圖的限時下載網址。zip 由瀏覽器組(截圖可能數百 MB)。
        const app = req.query?.['app'];
        if (!app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const appRec = await getApp(s3, deps.bucket, tenant.tenantId, app).catch(() => null);
        const out = await buildMemoryExport(s3, deps.bucket, tenant.tenantId, app, {
          ...(appRec?.name ? { appName: appRec.name } : {}),
          lang: parseMdLang(req.query?.['lang']),
          ...(tenant.email ? { exportedBy: tenant.email } : {}),
          // 截圖下載要花時間(數百張),網址給一小時。
          presignGet: (key) => createDownloadUrl(s3, deps.bucket, key, 3600),
        });
        return json(200, out);
      }

      case 'POST /memory/import/preview':
      case 'POST /memory/import/apply': {
        // 記憶匯入:瀏覽器拆 zip 後送 data/*.json + 截圖清單。預覽與套用走同一個合併函式,
        // 套用時重新讀目標、重新計算,不信任預覽的結果。
        const b = (req.body ?? {}) as Record<string, unknown>;
        const app = typeof b['app'] === 'string' ? b['app'] : '';
        if (!app) return json(400, { error: 'app 為必填' });
        const apply = req.path.endsWith('/apply');
        const s3 = await deps.getTenantS3(tenant.tenantId);
        // runner 每一步都整份重寫 structure.json:測試進行中匯入,結果會被下一步蓋掉。
        const { items: recent } = await listJobs(s3, deps.bucket, tenant.tenantId, { limit: 100 });
        const running = recent.filter((x) => x.appId === app && !isTerminal(x.state as TaskState)).map((x) => x.jobId);
        if (running.length) {
          return json(409, { error: '這個應用有測試正在進行,等測試結束再匯入記憶', code: 'APP_HAS_RUNNING_JOBS', running });
        }
        const bundle = parseImportBundle(b);
        const shotsRaw = Array.isArray(b['screenshots']) ? (b['screenshots'] as unknown[]) : [];
        const screenshotsInBundle = new Set(shotsRaw.filter((x): x is string => typeof x === 'string' && isMemShotId(x)).slice(0, 2000));
        const target = await readImportTarget(s3, deps.bucket, tenant.tenantId, app);
        // 同一份匯出檔再匯一次會讓造訪 / 成功次數重複相加(那些是觀察紀錄,不能虛增)。
        const log = await s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: `${tenantPrefix(tenant.tenantId)}memory/${app}/imports.json` }))
          .then(async (r) => JSON.parse((await r.Body?.transformToString()) ?? '{}') as { items?: Array<{ fromApp?: string; exportedAt?: string }> })
          .catch(() => ({ items: [] as Array<{ fromApp?: string; exportedAt?: string }> }));
        const already = Boolean(bundle.manifest.exportedAt) && (log.items ?? []).some(
          (x) => x.fromApp === bundle.manifest.app.id && x.exportedAt === bundle.manifest.exportedAt,
        );
        if (already) {
          return json(409, { error: '這份匯出檔已經匯入過這個應用;再匯一次會讓造訪與成功次數重複計算', code: 'ALREADY_IMPORTED' });
        }
        const importedAt = new Date().toISOString();
        const plan = planMemoryImport(target, bundle, { importedAt, screenshotsInBundle });
        if (!apply) return json(200, { summary: plan.summary });
        await writeImport(s3, deps.bucket, tenant.tenantId, app, plan, target.etags, {
          at: importedAt,
          ...(tenant.email ? { by: tenant.email } : {}),
        });
        // 截圖在寫入成功後才發上傳網址:寫入失敗時不會留下孤兒截圖。
        const uploads = await Promise.all(plan.uploads.map(async (u) => ({
          from: u.from,
          to: u.to,
          url: await getSignedUrl(s3, new PutObjectCommand({ Bucket: deps.bucket, Key: importScreenshotKey(tenant.tenantId, app, u.to), ContentType: 'image/png' }), { expiresIn: 3600 }),
        })));
        return json(200, { summary: plan.summary, uploads });
      }

      case 'GET /memory/screenshot': {
        // 某 Page 截圖的 presigned GET URL(前端關係圖/樣片本用)。
        const app = req.query?.['app'];
        const page = req.query?.['page'];
        if (!app || !page) return json(400, { error: 'app 與 page 為必填' });
        if (!isMemShotId(page)) return json(400, { error: 'page 格式不正確' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const url = await createDownloadUrl(s3, deps.bucket, memScreenshotKey(tenant.tenantId, app, page));
        return json(200, { url });
      }

      case 'GET /memory/templates': {
        // 由記憶地圖可達路徑生成「測試場景範本」(步驟 4)。app 必填。
        // 無地圖/未探索則回空陣列(前端顯示「先跑一次探索」)。
        const app = req.query?.['app'];
        if (!app) return json(400, { error: 'app 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const { structure } = await readMemoryOverview(s3, deps.bucket, tenant.tenantId, app);
        const templates = generateScenarioTemplates(structure);
        return json(200, { app, items: templates });
      }

      case 'GET /trends': {
        // 案例趨勢與 flaky 分診(Req 12)。app + case 必填。
        const app = req.query?.['app'];
        const caseId = req.query?.['case'];
        if (!app || !caseId) return json(400, { error: 'app 與 case 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const trend = await readCaseTrend(s3, deps.bucket, tenant.tenantId, app, caseId);
        return json(200, trend);
      }

      case 'GET /report-metrics': {
        // 送出表單的「追蹤指標」:這次(App 類型 + 所選知識庫)會套用哪些類型專屬指標,供送出前勾選。
        // 解析方式必須和提交任務時一致(見 submitTask:App 類型 → 自動掛內建類型知識庫 → 被 clone 取代的不重複掛),
        // 否則「表單上看到的」和「報告實際計算的」會對不上。
        const appId = req.query?.['app'] ?? '';
        if (appId && !APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const app = appId ? await getApp(s3, deps.bucket, tenant.tenantId, appId).catch(() => null) : null;
        const kbParam = req.query?.['kbs'];
        const selectedIds = (kbParam !== undefined
          ? kbParam.split(',')
          : (app?.defaultKnowledgeBaseIds ?? []))
          .map((x) => x.trim())
          .filter((x) => /^[a-zA-Z0-9_-]+$/.test(x))
          .slice(0, 50);
        const kbAdmin = isAdmin(req.claims);
        const picked = (await Promise.all(selectedIds.map((id) => getKnowledgeBase(deps.sharedS3, deps.bucket, id).catch(() => null))))
          .filter((k): k is NonNullable<typeof k> => k !== null && kbVisibleTo(k, tenant.tenantId, kbAdmin));
        const appGenres: string[] = [...new Set([app?.genre, ...(app?.secondaryGenres ?? [])].filter((g): g is NonNullable<typeof g> => !!g))];
        const replaced = new Set(picked.map((k) => k.clonedFrom?.id).filter((id): id is string => Boolean(id && isBuiltinKbId(id))));
        const autoIds = appGenres
          .map((g) => genreBuiltinKbId(g))
          .filter((id): id is string => id !== null && !selectedIds.includes(id) && !replaced.has(id));
        const auto = (await Promise.all(autoIds.map((id) => getKnowledgeBase(deps.sharedS3, deps.bucket, id).catch(() => null))))
          .filter((k): k is NonNullable<typeof k> => k !== null);
        const kbs = [...auto, ...picked];
        const genres = [...new Set([...appGenres, ...kbs.map((k) => k.genre).filter((g): g is string => Boolean(g))])];
        const spec = mergeSpecs(kbs.map((k) => specFromKb(k)));
        return json(200, { genres, ...listSelectableMetrics(genres, spec.exclude) });
      }

      case 'GET /cost/estimate': {
        // 提交表單的費用預估:執行環境官方費率 + 這個 App 最近 20 次同執行環境任務的實際總額。
        const backend = req.query?.['backend'] ?? '';
        const appId = req.query?.['app'] ?? '';
        if (!['devicefarm', 'web', 'emulator', 'windows'].includes(backend)) return json(400, { error: 'backend 不正確' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const { items: tasks } = await listJobs(s3, deps.bucket, tenant.tenantId, verdictOpts(deps, s3, tenant.tenantId));
        const TERMINAL_STATES = new Set(['pass', 'fail', 'error', 'cancelled', 'budget_exceeded', 'dead']);
        const recent = tasks
          .filter((t) => t.backend === backend && (!appId || t.appId === appId) && TERMINAL_STATES.has(t.state))
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
          .slice(0, 20);
        const deviceSessions = backend === 'devicefarm' && recent.length && deps.listDeviceSessions
          ? await deps.listDeviceSessions().catch(() => null)
          : null;
        const views = (await Promise.all(recent.map((t) =>
          loadJobCost(s3, deps.bucket, tenant.tenantId, t.jobId, { withStorage: false, deviceSessions }).catch(() => null),
        ))).filter((v): v is NonNullable<typeof v> => v !== null);
        return json(200, buildEstimate(backend, appId, views));
      }

      case 'GET /windows-ec2/options': {
        // 送出 Windows 測試時的「執行主機」說明:兩種主機的差異、EC2 的 GPU 等級 / 磁碟範圍 / 單價,
        // 以及這個 App 的磁碟建議(安裝檔大小 + 上一次實際用量)。
        const appId = req.query?.['app'] ?? '';
        const available = deps.windowsEc2Available ? await deps.windowsEc2Available().catch(() => false) : false;
        let installerBytes: number | null = null;
        let installerName: string | null = null;
        let last: { usedGb?: number; full?: boolean; hostKind?: string; jobId?: string; at?: string } | null = null;
        if (appId && APP_ID_RE.test(appId)) {
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const app = await getApp(s3, deps.bucket, tenant.tenantId, appId).catch(() => null);
          const artId = app?.artifactId;
          if (artId) {
            const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
            const r = await s3.send(new ListObjectsV2Command({ Bucket: deps.bucket, Prefix: `${tenantPrefix(tenant.tenantId)}artifacts/${artId}/` })).catch(() => null);
            const f = (r?.Contents ?? []).filter((o) => /\.(exe|zip)$/i.test(o.Key ?? '')).sort((a, b) => (b.Size ?? 0) - (a.Size ?? 0))[0];
            if (f) { installerBytes = f.Size ?? null; installerName = (f.Key ?? '').split('/').pop() ?? null; }
          }
          last = await readJsonObject<{ usedGb?: number; full?: boolean; hostKind?: string; jobId?: string; at?: string }>(
            s3, deps.bucket, `${tenantPrefix(tenant.tenantId)}apps/${appId}/windows-disk.json`,
          ).catch(() => null);
        }
        // 上一次在 GameLift 主機上把磁碟塞滿:實際需求未知但一定比用掉的大 → 當啟動器型處理(至少 150)。
        const lastUsed = last && typeof last.usedGb === 'number' && !last.full ? last.usedGb : null;
        const rec = last?.full ? { diskGb: Math.max(150, recommendDiskGb(installerBytes, null).diskGb), reason: 'full' as const } : recommendDiskGb(installerBytes, lastUsed);
        const tiers = (Object.keys(WINDOWS_EC2_TIERS) as WindowsEc2Tier[]).map((k) => ({
          id: k,
          ...WINDOWS_EC2_TIERS[k],
          usdPerHourAtRecommended: Math.round(windowsEc2UsdPerHour(k, rec.diskGb) * 10000) / 10000,
          hostUsdPerHour: WINDOWS_EC2_HOURLY[WINDOWS_EC2_TIERS[k].instanceTypes[0]!],
        }));
        return json(200, {
          available,
          tiers,
          disk: { ...WINDOWS_EC2_DISK, systemGb: WINDOWS_EC2_SYSTEM_GB, usdPerGbMonth: RUNTIME_PRICES.ebsGp3GbMonth.usd },
          recommend: { tier: 'standard', ...rec, ...(rec.reason === 'full' || last?.full ? { host: 'ec2' } : {}) },
          installer: installerBytes !== null ? { bytes: installerBytes, name: installerName } : null,
          last,
          gamelift: { usableGb: 12, usdPerHour: RUNTIME_PRICES.gameliftStreamHour[RUNTIME_SPECS.windows.streamClass]?.usd ?? null },
          priceRetrieved: WINDOWS_EC2_PRICE_RETRIEVED,
        });
      }

      case 'GET /budgets': {
        // 本月預算:租戶上限 + 各專案預算與花費。平台管理員可用 ?tenant= 看別的租戶。
        requireTenantAdmin(req.claims);
        const t = role === 'platform-admin' && req.query?.['tenant'] ? req.query['tenant'] : tenant.tenantId;
        if (!TENANT_ID_RE.test(t)) return json(400, { error: 'tenant 格式不正確' });
        return json(200, { role, ...(await tenantBudgetView(deps, t)) });
      }

      case 'GET /budgets/tenants': {
        // 全平台:每個租戶的上限與本月花費(平台管理員)。租戶清單 = 有成員的租戶 ∪ 設過上限的租戶。
        requireAdmin(req.claims);
        const caps = await readTenantCaps(deps.sharedS3, deps.bucket);
        const reg = await readTenantRegistry(deps.sharedS3, deps.bucket).catch(() => ({ tenants: {} as Record<string, unknown> }));
        const fromMembers = deps.userAdmin ? (await deps.userAdmin.listMembers()).map((m) => m.tenantId) : [tenant.tenantId];
        const ids = [...new Set([...fromMembers, ...Object.keys(caps.tenants), ...Object.keys(reg.tenants), tenant.tenantId])]
          .filter((x): x is string => !!x && TENANT_ID_RE.test(x))
          .sort();
        const items = await Promise.all(ids.map(async (id) => {
          try {
            const rows = await monthSpendRows(deps, id);
            const { total } = commitByApp(rows);
            return {
              tenantId: id,
              capUsd: caps.tenants[id]?.monthlyUsd ?? null,
              spentUsd: Math.round(total.spentUsd * 100) / 100,
              reservedUsd: Math.round(total.reservedUsd * 100) / 100,
              runs: total.runs,
            };
          } catch (err) {
            return { tenantId: id, capUsd: caps.tenants[id]?.monthlyUsd ?? null, error: err instanceof Error ? err.message : String(err) };
          }
        }));
        return json(200, { month: taipeiMonth().month, items });
      }

      case 'PUT /budgets/tenant': {
        // 租戶上限:只有平台管理員能設(租戶管理員只能在上限內分配)。
        requireAdmin(req.claims);
        const b = (req.body ?? {}) as { tenantId?: unknown; monthlyUsd?: unknown };
        const t = typeof b.tenantId === 'string' ? b.tenantId.trim() : '';
        if (!TENANT_ID_RE.test(t)) return json(400, { error: 'tenantId 僅允許英數與 - _,長度 2~64' });
        const v = parseMonthlyUsd(b.monthlyUsd);
        if (v === 'invalid') return json(400, { error: '每月上限須為大於 0 的金額(美元),或留空表示不設上限' });
        await setTenantCap(deps.sharedS3, deps.bucket, t, v, usernameFromClaims(req.claims));
        spendCache.delete(`${t}/${taipeiMonth().month}`);
        return json(200, { tenantId: t, capUsd: v });
      }

      case 'GET /cost': {
        // 費用分析:租戶管理員以上(一般成員在任務頁看自己那次的費用即可)。
        requireTenantAdmin(req.claims);
        // 費用分析(方案 C):AWS 真實成本(Cost Explorer)+ 系統內任務估算成本對照。
        // 估算成本:由本租戶任務清單彙整(依應用/模型/月)。
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const [{ items: tasks }, sessions] = await Promise.all([
          listJobs(s3, deps.bucket, tenant.tenantId, verdictOpts(deps, s3, tenant.tenantId)),
          // Device Farm 實際計量分鐘(依 session 名稱 pa-<jobId>- 歸屬到任務);取不到則裝置費用不計並標示。
          deps.listDeviceSessions
            ? deps.listDeviceSessions().catch((err) => { console.warn('[cost] device sessions', err); return null; })
            : Promise.resolve(null),
        ]);
        const estimated = aggregateEstimatedCost(tasks);
        const rawDays = Number(req.query?.['days']);
        const nDays = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(366, rawDays) : 30;
        // 區間內每個任務的執行環境 + 資料費用(cost-plan / usage;舊任務以時間估算)。模型與真機分鐘
        // 沿用既有算法(billableSpendUsd、Device Farm 計量分鐘),這裡只補「其餘」避免重複計算。
        const sinceMs = Date.now() - (nDays + 1) * 86_400_000;
        const extra = await jobExtraCosts(deps, s3, tenant.tenantId, tasks.filter((t) => Date.parse(t.createdAt) >= sinceMs));
        const daily = buildDailyCost(tasks, sessions, {
          days: nDays,
          includeUnattributed: isAdmin(req.claims),
          extra,
        });

        // 真實成本:呼叫 Cost Explorer(可能未啟用/無權限/未注入)——失敗時回 available:false,
        // 附說明,前端只呈現估算成本並提示如何啟用。
        const from = req.query?.['from'];
        const to = req.query?.['to'];
        let real: RealCost;
        if (deps.getRealCost) {
          try {
            real = await deps.getRealCost({
              ...(from ? { start: from } : {}),
              ...(to ? { end: to } : {}),
            });
          } catch (err) {
            real = {
              available: false,
              start: from ?? '',
              end: to ?? '',
              currency: 'USD',
              totalUsd: 0,
              byService: [],
              byComponent: [],
              byMonth: [],
              note: err instanceof Error ? err.message : String(err),
            };
          }
        } else {
          real = {
            available: false,
            start: from ?? '',
            end: to ?? '',
            currency: 'USD',
            totalUsd: 0,
            byService: [],
            byComponent: [],
            byMonth: [],
            note: 'Cost Explorer 未設定',
          };
        }

        // 共用服務欄:Cost Explorer 實際帳單中「不屬於任何任務」的部分(NAT 時數、UI-TARS、知識庫向量、
        // 儲存、Lambda/API/CloudFront 等),逐日放進同一張表。讀不到帳單時為 null(前端顯示「無法讀取」)。
        // 只取頁面區間內的日子(Cost Explorer 查的區間可能比較長),KPI / 逐日欄 / 類別明細才會一致;
        // 逐日明細只用來重算,不回給前端。
        const shared = real.available && real.shared
          ? (() => {
              const w = windowShared(real.shared, daily.from, daily.to);
              return { ...w, byCategory: w.byCategory.map((c) => ({ ...c, usageTypes: c.usageTypes.map(({ byDay: _d, ...u }) => u) })) };
            })()
          : null;
        if (real.shared) delete real.shared;
        for (const d of daily.days) d.sharedUsd = shared ? (shared.byDay[d.date] ?? 0) : null;
        daily.totals.sharedUsd = shared ? Math.round(daily.days.reduce((s, d) => s + (d.sharedUsd ?? 0), 0) * 100) / 100 : null;
        daily.shared = shared;

        return json(200, { real, estimated, daily });
      }

      case 'POST /devices/register': {
        const b = (req.body ?? {}) as { label?: string };
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const { device, token } = await registerDevice(
          s3,
          deps.bucket,
          tenant.tenantId,
          { ...(b.label ? { label: b.label } : {}) },
          deps.hasher,
        );
        // token 明文只在此回傳一次(之後任何 API 都不回傳)。
        return json(201, { device, token });
      }

      case 'DELETE /devices': {
        const deviceId = req.query?.['deviceId'];
        if (!deviceId) return json(400, { error: 'deviceId 為必填' });
        const s3 = await deps.getTenantS3(tenant.tenantId);
        await deleteDevice(s3, deps.bucket, tenant.tenantId, deviceId);
        return json(200, { deviceId });
      }

      case 'POST /cases': {
        const input = validateCaseInput(req.body);
        const s3 = await deps.getTenantS3(tenant.tenantId);
        const record = await createCase(s3, deps.bucket, tenant.tenantId, input, tenant.email ?? undefined);
        return json(201, record);
      }

      case 'POST /cases/parse-sheet': {
        // 讀懂格式不固定的測試項目表:只判結構(表頭列 / 資料起始列 / 欄位對應),
        // 不讓模型重寫內容 —— 展開與逐格修正都在前端做。
        if (!deps.parseSheet) return json(501, { error: '未啟用表格判讀' });
        const b = (req.body ?? {}) as { grid?: unknown };
        const grid = Array.isArray(b.grid)
          ? b.grid.map((r) => (Array.isArray(r) ? r.map((c) => (c === null || c === undefined ? '' : String(c))) : []))
          : null;
        if (!grid || grid.length === 0) return json(400, { error: 'grid 為必填(二維字串陣列)' });
        try {
          return json(200, await deps.parseSheet(grid));
        } catch (err) {
          return json(502, { error: err instanceof Error ? err.message : String(err) });
        }
      }

      case 'POST /cases/draft': {
        const parsed = parseDraftBody(req.body);
        // 指定草擬模型時驗證:必須在 agent seat 可選清單內且查得到單價(Fail Closed)。
        if (parsed.model) {
          if (!isPriceable(parsed.model)) {
            return json(400, { error: `草擬模型查無單價(Fail Closed): ${parsed.model}` });
          }
          // 管理員可用任意有單價模型;一般成員限管理員在「測試腳本」開放的清單。
          if (!isAdmin(req.claims)) {
            const allowed = await effectiveSeatModels(deps, 'draft');
            if (!allowed.find((m) => m.modelId === parsed.model)) {
              return json(400, { error: `草擬模型未開放給一般成員,請洽管理員: ${parsed.model}` });
            }
          }
        }
        // 讓草擬模型知道是哪款遊戲、什麼平台:PC / 網頁遊戲要依官方操作說明寫出 keys:(按鍵對應)。
        const draftApp = parsed.appId
          ? await getApp(await deps.getTenantS3(tenant.tenantId), deps.bucket, tenant.tenantId, parsed.appId).catch(() => null)
          : null;
        const yaml = await deps.draftCase(parsed.description, parsed.appId, parsed.baseYaml, {
          ...(draftApp ? { app: { name: draftApp.name, platform: draftApp.platform, ...(draftApp.genre ? { genre: draftApp.genre } : {}), ...(draftApp.version ? { version: draftApp.version } : {}) } } : {}),
          ...(parsed.model ? { model: parsed.model } : {}),
          ...(parsed.acceptance ? { acceptance: parsed.acceptance } : {}),
          ...(parsed.note ? { note: parsed.note } : {}),
        });
        return json(200, { yaml });
      }

      case 'GET /tasks': {
        const s3 = await deps.getTenantS3(tenant.tenantId);
        // 分頁:預設只回最新 30 筆(前端漸進載更多),避免對全部任務各讀 4 個 S3 檔的 N+1 展開。
        // ?limit=<n> 覆寫(上限 200);limit 非正數/非法 → 回全部(相容既有全量需求)。
        const limitRaw = req.query?.['limit'];
        const parsed = limitRaw === undefined ? 30 : Number(limitRaw);
        const limit =
          Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 200) : undefined;
        // ?app= 只回該 App 的任務(工作區用)。篩選必須在截斷「之前」做,
        // 否則先取最新 30 筆再篩,冷門 App 會看起來沒有任務。
        const app = req.query?.['app'];
        if (app) {
          const { items: all } = await listJobs(s3, deps.bucket, tenant.tenantId, verdictOpts(deps, s3, tenant.tenantId));
          const mine = all.filter((x) => x.appId === app);
          return json(200, { items: limit ? mine.slice(0, limit) : mine, total: mine.length });
        }
        const { items, total } = await listJobs(s3, deps.bucket, tenant.tenantId, {
          ...verdictOpts(deps, s3, tenant.tenantId),
          ...(limit ? { limit } : {}),
        });
        return json(200, { items, total });
      }

      case 'POST /tasks': {
        return await handleSubmitTask(req, deps, tenant.tenantId, { by: tenant.email ?? tenant.sub, sub: tenant.sub });
      }

      default: {
        // 動態路由:GET /apps/{id}(單一 App 詳情,含圖示 URL)
        // 動態路由:App 憑證表(key-value 存 Secrets Manager;值永不回傳,只回 key 名)。
        //   GET    /apps/{id}/credentials        → { keys: [...] }
        //   PUT    /apps/{id}/credentials        body { key, value } 設/更新一個 key
        //   DELETE /apps/{id}/credentials?key=…  刪一個 key
        const credMatch = /^\/apps\/([^/]+)\/credentials$/.exec(req.path);
        if (credMatch) {
          const appId = credMatch[1]!;
          if (!deps.secretWriter) return json(501, { error: '未啟用機密值寫入' });
          if (req.method === 'GET') {
            const items = await listAppCredentials(deps.secretWriter, tenant.tenantId, appId);
            // 只回 {key, visible},永不回值。
            return json(200, { items });
          }
          if (req.method === 'PUT') {
            const b = (req.body ?? {}) as { key?: string; value?: string; visible?: boolean };
            const key = (b.key ?? '').trim();
            if (!key || !isValidCredentialKey(key)) {
              return json(400, { error: 'key 必填,且不可含空白 / 大括號 / $(可用中文)' });
            }
            if (typeof b.value !== 'string' || b.value === '') {
              return json(400, { error: 'value 為必填' });
            }
            const items = await putAppCredential(
              deps.secretWriter, tenant.tenantId, appId, key, b.value, b.visible === true,
            );
            return json(200, { items });
          }
          if (req.method === 'DELETE') {
            const key = (req.query?.['key'] ?? '').trim();
            if (!key) return json(400, { error: 'key 為必填' });
            const items = await deleteAppCredential(deps.secretWriter, tenant.tenantId, appId, key);
            return json(200, { items });
          }
          return json(405, { error: 'method not allowed' });
        }

        // 動態路由:App 的快照(具名、可多份的「可測起點」;見 snapshots.ts)。
        //   GET    /apps/{id}/snapshots               → { items: SnapshotRecord[] }
        //   GET    /apps/{id}/snapshots/{snapId}      → { item, detail }(內容摘要:位置、登錄、cookie 名稱…)
        //   PUT    /apps/{id}/snapshots/{snapId}      body { name?, notes?, webVersion? } → { item }(只改有給的欄位)
        //   DELETE /apps/{id}/snapshots/{snapId}      → { items }
        // 建立與還原在主機端 / runner;這裡讓使用者看得到、改得了名、刪得掉。
        const snapMatch = /^\/apps\/([^/]+)\/snapshots(?:\/([^/]+))?$/.exec(req.path);
        if (snapMatch) {
          const appId = snapMatch[1]!;
          const snapId = snapMatch[2];
          // appId / snapId 直接拼進 S3 key,先驗形狀(擋掉 `..` 之類)。
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          if (snapId !== undefined && !SNAPSHOT_ID_RE.test(snapId)) return json(400, { error: '快照 id 格式不正確' });
          // 扮租戶角色:快照含測試帳號的登入 token,與 App 憑證同級。
          const snapS3 = await deps.getTenantS3(tenant.tenantId);
          if (!snapId) {
            if (req.method !== 'GET') return json(405, { error: 'method not allowed' });
            const items = await listSnapshotRecords(snapS3, deps.bucket, tenant.tenantId, appId);
            return json(200, { items: await withSnapshotShots(deps, snapS3, tenant.tenantId, appId, items) });
          }
          if (req.method === 'GET') {
            const item = await getSnapshotRecord(snapS3, deps.bucket, tenant.tenantId, appId, snapId);
            if (!item) return json(404, { error: '找不到這份快照' });
            const detail = await getSnapshotDetail(snapS3, deps.bucket, tenant.tenantId, appId, snapId);
            const [withShot] = await withSnapshotShots(deps, snapS3, tenant.tenantId, appId, [item]);
            return json(200, { item: withShot ?? item, detail });
          }
          if (req.method === 'PUT' || req.method === 'PATCH') {
            const body = (req.body ?? {}) as { name?: unknown; notes?: unknown; webVersion?: unknown };
            const r = await updateSnapshotRecord(snapS3, deps.bucket, tenant.tenantId, appId, snapId, body);
            if (r === 'invalid') return json(400, { error: '名稱 1~80 字;備註最多 500 字;網頁版本最多 80 字' });
            if (!r) return json(404, { error: '找不到這份快照' });
            return json(200, { item: r });
          }
          if (req.method === 'DELETE') {
            const ok = await deleteSnapshotRecord(snapS3, deps.bucket, tenant.tenantId, appId, snapId);
            if (!ok) return json(404, { error: '找不到這份快照' });
            return json(200, { items: await listSnapshotRecords(snapS3, deps.bucket, tenant.tenantId, appId) });
          }
          return json(405, { error: 'method not allowed' });
        }

        // 動態路由:App 版本管理(同一個 App 可保留多個 APK/IPA/EXE 版本)。
        //   POST   /apps/{id}/builds                        新增一版並設為使用中
        //   POST   /apps/{id}/builds/{artifactId}/activate   切換使用中版本
        //   DELETE /apps/{id}/builds/{artifactId}            從清單移除(安裝檔另判是否可刪)
        // 歷史任務的 job.json.artifactVersion 就是這裡的 artifactId,所以舊報告仍指得到
        // 它當時測的那一版;刪版本只影響「之後還能不能再測這一版」。
        const buildsMatch = req.method === 'POST' && /^\/apps\/([^/]+)\/builds$/.exec(req.path);
        if (buildsMatch) {
          const appId = buildsMatch[1]!;
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          const input = validateAddBuild(req.body);
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const record = await addAppBuild(s3, deps.bucket, tenant.tenantId, appId, {
            ...input,
            ...(tenant.email ? { uploadedBy: tenant.email } : {}),
          });
          const enriched = await enrichAppIcon(s3, deps.bucket, tenant.tenantId, withBuilds(record));
          return json(201, enriched);
        }
        const buildActivate = req.method === 'POST' && /^\/apps\/([^/]+)\/builds\/([^/]+)\/activate$/.exec(req.path);
        if (buildActivate) {
          const appId = buildActivate[1]!;
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const record = await activateAppBuild(s3, deps.bucket, tenant.tenantId, appId, decodeURIComponent(buildActivate[2]!));
          const enriched = await enrichAppIcon(s3, deps.bucket, tenant.tenantId, withBuilds(record));
          return json(200, enriched);
        }
        //   PUT    /apps/{id}/builds/{artifactId}            改版本標籤 / 備註(API Gateway 只開了 GET/POST/PUT/DELETE)
        //   GET    /apps/{id}/builds/{artifactId}/info       安裝檔資訊(檔名、大小、PE 版本資源、安裝程式類型、主機安裝紀錄)
        const buildPatch = req.method === 'PUT' && /^\/apps\/([^/]+)\/builds\/([^/]+)$/.exec(req.path);
        if (buildPatch) {
          const appId = buildPatch[1]!;
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          const patch = validateUpdateBuild(req.body);
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const record = await updateAppBuild(s3, deps.bucket, tenant.tenantId, appId, decodeURIComponent(buildPatch[2]!), patch);
          const enriched = await enrichAppIcon(s3, deps.bucket, tenant.tenantId, withBuilds(record));
          return json(200, enriched);
        }
        const buildInfo = req.method === 'GET' && /^\/apps\/([^/]+)\/builds\/([^/]+)\/info$/.exec(req.path);
        if (buildInfo) {
          const appId = buildInfo[1]!;
          const artId = decodeURIComponent(buildInfo[2]!);
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const record = await getApp(s3, deps.bucket, tenant.tenantId, appId);
          if (!record) return json(404, { error: '找不到 App' });
          // 只回這個 App 自己的版本(擋掉拿別的 App 的 artifactId 來查)。
          if (!(withBuilds(record).builds ?? []).some((b) => b.artifactId === artId)) return json(404, { error: '找不到這個版本' });
          const { getArtifactInfo } = await import('./artifactInfo.js');
          return json(200, await getArtifactInfo(s3, deps.bucket, tenant.tenantId, artId));
        }
        const buildDelete = req.method === 'DELETE' && /^\/apps\/([^/]+)\/builds\/([^/]+)$/.exec(req.path);
        if (buildDelete) {
          const appId = buildDelete[1]!;
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          const artId = decodeURIComponent(buildDelete[2]!);
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const record = await removeAppBuild(s3, deps.bucket, tenant.tenantId, appId, artId);
          // 安裝檔實體:只有「沒有任何 App 的版本清單還留著它」才刪,否則留在 S3。
          // 歷史任務指向它不影響刪除 —— 報告看的是當時的執行結果,不需要重新安裝。
          const apps = await listApps(s3, deps.bucket, tenant.tenantId);
          const stillUsed = apps.some(
            (a) => a.artifactId === artId || (a.builds ?? []).some((b) => b.artifactId === artId),
          );
          if (!stillUsed) {
            await deleteArtifactPrefix(s3, deps.bucket, tenant.tenantId, artId).catch(() => {});
          }
          const enriched = await enrichAppIcon(s3, deps.bucket, tenant.tenantId, withBuilds(record));
          return json(200, { ...enriched, artifactDeleted: !stillUsed });
        }

        const appGetMatch = req.method === 'GET' && /^\/apps\/([^/]+)$/.exec(req.path);
        if (appGetMatch) {
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const record = await getApp(s3, deps.bucket, tenant.tenantId, appGetMatch[1]!);
          if (!record) return json(404, { error: '找不到 App' });
          const enriched = await enrichAppIcon(s3, deps.bucket, tenant.tenantId, withBuilds(record));
          return json(200, enriched);
        }
        // 動態路由:PUT /apps/{id}(局部更新;修改名稱/平台/識別碼/產物/圖示/備註)
        const appPutMatch = req.method === 'PUT' && /^\/apps\/([^/]+)$/.exec(req.path);
        if (appPutMatch) {
          const patch = validateUpdateApp(req.body);
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const before = await getApp(s3, deps.bucket, tenant.tenantId, appPutMatch[1]!);
          const record = await updateApp(
            s3,
            deps.bucket,
            tenant.tenantId,
            appPutMatch[1]!,
            patch,
          );
          await syncAppKbRefs(deps.sharedS3, deps.bucket, tenant.tenantId, record.id, before?.defaultKnowledgeBaseIds, record.defaultKnowledgeBaseIds).catch(() => {});
          const enriched = await enrichAppIcon(s3, deps.bucket, tenant.tenantId, withBuilds(record));
          return json(200, enriched);
        }
        // 動態路由:DELETE /apps/{id}(刪除被測應用)
        const appDelMatch = req.method === 'DELETE' && /^\/apps\/([^/]+)$/.exec(req.path);
        if (appDelMatch) {
          // 刪工作區 = 連帶刪除底下所有資料(任務/報告、測試情境與版本、記憶、知識、安裝檔、帳密)。
          // 資料多時一次做不完 → 回 202 + done:false,前端再呼叫一次接著刪(App 紀錄最後才刪)。
          const appId = appDelMatch[1]!;
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const apps = await listApps(s3, deps.bucket, tenant.tenantId);
          const app = apps.find((a) => a.id === appId) ?? null;
          try {
            const result = await purgeApp(
              {
                s3,
                sharedS3: deps.sharedS3,
                bucket: deps.bucket,
                tenantId: tenant.tenantId,
                ...(deps.secretWriter ? { secretWriter: deps.secretWriter } : {}),
                otherApps: apps.filter((a) => a.id !== appId),
                deleteAppRecord: () => deleteApp(s3, deps.bucket, tenant.tenantId, appId),
              },
              appId,
              app,
            );
            return json(result.done ? 200 : 202, { id: appId, ...result });
          } catch (err) {
            if (err instanceof AppRunningError) {
              return json(409, { error: err.message, code: 'APP_HAS_RUNNING_JOBS', running: err.running });
            }
            throw err;
          }
        }
        // 動態路由:GET /knowledge-bases/{id}(讀單一知識庫)
        const kbGetMatch = req.method === 'GET' && /^\/knowledge-bases\/([^/]+)$/.exec(req.path);
        // 知識庫的每一條動態路由都先過 kbGuard:看不到 → 404;要改但沒權限 → 403。
        const kbAnyMatch = /^\/knowledge-bases\/([^/]+)(\/.*)?$/.exec(req.path);
        if (kbAnyMatch) {
          const sub = kbAnyMatch[2] ?? '';
          const readOnly = (req.method === 'GET') || (req.method === 'POST' && sub === '/clone');
          const g = await kbGuard(deps, kbAnyMatch[1]!, tenant.tenantId, isAdmin(req.claims), readOnly ? 'view' : 'edit');
          if ('res' in g) return g.res;
        }
        if (kbGetMatch) {
          const record = await getKnowledgeBase(deps.sharedS3, deps.bucket, kbGetMatch[1]!);
          if (!record) return json(404, { error: '找不到知識庫' });
          return json(200, { ...record, editable: kbEditableBy(record, tenant.tenantId, isAdmin(req.claims)) });
        }
        // 動態路由:PUT /knowledge-bases/{id}(編輯名稱/描述/類別/Markdown)
        const kbPutMatch = req.method === 'PUT' && /^\/knowledge-bases\/([^/]+)$/.exec(req.path);
        if (kbPutMatch) {
          const patch = validateUpdateKb(req.body);
          // 改歸屬(平台共用 ↔ 某租戶):只有平台管理員。
          const b = (req.body ?? {}) as { scope?: unknown };
          if (b.scope !== undefined) {
            if (!isAdmin(req.claims)) return json(403, { error: '只有平台管理員能改知識庫的歸屬' });
            if (b.scope !== 'platform' && b.scope !== 'tenant') return json(400, { error: 'scope 只能是 platform 或 tenant' });
            const owner = kbOwnerFromBody(req.body, tenant.tenantId, true);
            await setKbScope(deps.sharedS3, deps.bucket, kbPutMatch[1]!, owner.scope, owner.tenantId);
          }
          const hasContent = Object.keys(patch).length > 0;
          const record = hasContent
            ? await updateKnowledgeBase(deps.sharedS3, deps.bucket, kbPutMatch[1]!, patch)
            : await getKnowledgeBase(deps.sharedS3, deps.bucket, kbPutMatch[1]!);
          return json(200, record);
        }
        // 動態路由:GET /knowledge-bases/{id}/usage(誰在用這座知識庫:App 預設 / 測試任務)
        const kbUsageMatch = req.method === 'GET' && /^\/knowledge-bases\/([^/]+)\/usage$/.exec(req.path);
        if (kbUsageMatch) {
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const usage = await getKbUsage(deps.sharedS3, s3, deps.bucket, tenant.tenantId, kbUsageMatch[1]!);
          return json(200, usage);
        }
        // 動態路由:POST /knowledge-bases/{id}/clone(以樣板或既有 KB 為基礎建立自己的知識庫)
        const kbCloneMatch = req.method === 'POST' && /^\/knowledge-bases\/([^/]+)\/clone$/.exec(req.path);
        if (kbCloneMatch) {
          const name = (req.body as { name?: unknown } | null)?.name;
          // 複製出來的歸屬:一般使用者 → 自己的租戶;平台管理員依 body.scope(預設平台共用)。
          const owner = kbOwnerFromBody(req.body, tenant.tenantId, isAdmin(req.claims));
          const record = await cloneKnowledgeBase(deps.sharedS3, deps.bucket, kbCloneMatch[1]!, {
            ...(typeof name === 'string' ? { name } : {}),
            ...owner,
          });
          return json(201, record);
        }
        // 動態路由:DELETE /knowledge-bases/{id}(連帶拆 Bedrock KB + 向量資源 + 文件)
        const kbDelMatch = req.method === 'DELETE' && /^\/knowledge-bases\/([^/]+)$/.exec(req.path);
        if (kbDelMatch) {
          const kbId = kbDelMatch[1]!;
          if (isBuiltinKbId(kbId)) return json(400, { error: '內建知識庫為唯讀,不可刪除' });
          // 刪除防呆:仍被 App(預設知識庫)或測試任務引用 → 禁止刪除,回傳引用清單,建議改用封存。
          // 已刪掉的知識庫會讓既有任務重跑與報告規格失去來源,故一律擋下(不提供強制刪除)。
          const tenantS3 = await deps.getTenantS3(tenant.tenantId);
          const usage = await getKbUsage(deps.sharedS3, tenantS3, deps.bucket, tenant.tenantId, kbId);
          if (usage.total > 0) {
            return json(409, {
              error: `知識庫仍被使用中(App ${usage.apps.length + usage.otherTenants.apps} 個、測試任務 ${usage.jobs.length + usage.otherTenants.jobs} 筆),不可刪除;可改為封存。`,
              code: 'KB_IN_USE',
              usage,
            });
          }
          const rec = await getKnowledgeBase(deps.sharedS3, deps.bucket, kbId);
          // 若已接 Bedrock KB,先拆雲資源(容忍部分已刪);失敗不擋刪 registry。
          if (rec?.bedrockKbId && isKbConfigured()) {
            try {
              await teardownBedrockKb(deps.sharedS3, deps.bucket, kbId, {
                ...(rec.bedrockKbId ? { bedrockKbId: rec.bedrockKbId } : {}),
                ...(rec.dataSourceId ? { dataSourceId: rec.dataSourceId } : {}),
                ...(rec.vectorBucketName ? { vectorBucketName: rec.vectorBucketName } : {}),
                ...(rec.indexName ? { indexName: rec.indexName } : {}),
              });
            } catch {
              /* 容忍拆除失敗,仍移除 registry(殘骸由人工/重跑清理) */
            }
          }
          await deleteKnowledgeBase(deps.sharedS3, deps.bucket, kbId);
          return json(200, { id: kbId });
        }
        // 動態路由:POST /knowledge-bases/{id}/provision(把既有 Markdown KB 升級為接文件檢索)
        const kbProvisionMatch =
          req.method === 'POST' && /^\/knowledge-bases\/([^/]+)\/provision$/.exec(req.path);
        if (kbProvisionMatch) {
          const kbId = kbProvisionMatch[1]!;
          if (isBuiltinKbId(kbId)) return json(400, { error: '內建知識庫不可修改' });
          const rec = await getKnowledgeBase(deps.sharedS3, deps.bucket, kbId);
          if (!rec) return json(404, { error: '找不到知識庫' });
          if (rec.bedrockKbId) return json(200, rec); // 已接檢索,冪等回傳
          if (!isKbConfigured()) {
            return json(400, { error: '文件檢索功能未配置(KB 服務角色未設定)' });
          }
          try {
            const coords = await provisionBedrockKb(deps.bucket, kbId);
            const withCoords = await setBedrockCoords(deps.sharedS3, deps.bucket, kbId, {
              bedrockKbId: coords.bedrockKbId,
              bedrockKbArn: coords.bedrockKbArn,
              dataSourceId: coords.dataSourceId,
              vectorBucketName: coords.vectorBucketName,
              indexName: coords.indexName,
              docsPrefix: coords.docsPrefix,
            });
            return json(200, withCoords);
          } catch (err) {
            return json(500, {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        // 動態路由:GET /knowledge-bases/{id}/docs(列文件)
        const kbDocsListMatch =
          req.method === 'GET' && /^\/knowledge-bases\/([^/]+)\/docs$/.exec(req.path);
        if (kbDocsListMatch) {
          const items = await listDocs(deps.sharedS3, deps.bucket, kbDocsListMatch[1]!);
          return json(200, { items });
        }
        // 動態路由:POST /knowledge-bases/{id}/docs/presign(發直傳 URL)
        const kbPresignMatch =
          req.method === 'POST' && /^\/knowledge-bases\/([^/]+)\/docs\/presign$/.exec(req.path);
        if (kbPresignMatch) {
          const b = (req.body ?? {}) as { filename?: string };
          if (!b.filename) return json(400, { error: 'filename 為必填' });
          const { url, key } = await presignDocUpload(
            deps.sharedS3,
            deps.bucket,
            kbPresignMatch[1]!,
            b.filename,
          );
          return json(200, { url, key });
        }
        // 動態路由:DELETE /knowledge-bases/{id}/docs?key=...(刪單一文件)
        const kbDocDelMatch =
          req.method === 'DELETE' && /^\/knowledge-bases\/([^/]+)\/docs$/.exec(req.path);
        if (kbDocDelMatch) {
          const key = req.query?.['key'];
          if (!key) return json(400, { error: 'key 為必填' });
          await deleteDoc(deps.sharedS3, deps.bucket, kbDocDelMatch[1]!, key);
          return json(200, { key });
        }
        // 動態路由:POST /knowledge-bases/{id}/sync(觸發 ingestion)
        const kbSyncMatch =
          req.method === 'POST' && /^\/knowledge-bases\/([^/]+)\/sync$/.exec(req.path);
        if (kbSyncMatch) {
          const rec = await getKnowledgeBase(deps.sharedS3, deps.bucket, kbSyncMatch[1]!);
          if (!rec) return json(404, { error: '找不到知識庫' });
          if (!rec.bedrockKbId || !rec.dataSourceId) {
            return json(400, { error: '此知識庫尚未接文件檢索(無 Bedrock KB)' });
          }
          const ingestionJobId = await startIngestion(rec.bedrockKbId, rec.dataSourceId);
          return json(200, { ingestionJobId });
        }
        // 動態路由:GET /knowledge-bases/{id}/ingestion(查同步狀態)
        const kbIngestMatch =
          req.method === 'GET' && /^\/knowledge-bases\/([^/]+)\/ingestion$/.exec(req.path);
        if (kbIngestMatch) {
          const rec = await getKnowledgeBase(deps.sharedS3, deps.bucket, kbIngestMatch[1]!);
          if (!rec) return json(404, { error: '找不到知識庫' });
          if (!rec.bedrockKbId || !rec.dataSourceId) return json(200, { status: null });
          const status = await getIngestionStatus(rec.bedrockKbId, rec.dataSourceId);
          return json(200, status ?? { status: null });
        }
        // 動態路由:GET /cases/{app}/{id}(讀單一案例 YAML 供編輯)
        const caseGetMatch = req.method === 'GET' && /^\/cases\/([^/]+)\/([^/]+)$/.exec(req.path);
        if (caseGetMatch) {
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const detail = await getCase(
            s3,
            deps.bucket,
            tenant.tenantId,
            caseGetMatch[1]!,
            caseGetMatch[2]!,
          );
          if (!detail) return json(404, { error: '找不到測試案例' });
          return json(200, detail);
        }
        // 動態路由:PUT /cases/{app}/{id}(編輯案例名稱 / YAML)
        const casePutMatch = req.method === 'PUT' && /^\/cases\/([^/]+)\/([^/]+)$/.exec(req.path);
        if (casePutMatch) {
          const b = (req.body ?? {}) as { name?: string; yaml?: string };
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const detail = await updateCase(
            s3,
            deps.bucket,
            tenant.tenantId,
            casePutMatch[1]!,
            casePutMatch[2]!,
            {
              ...(typeof b.name === 'string' ? { name: b.name } : {}),
              ...(typeof b.yaml === 'string' ? { yaml: b.yaml } : {}),
            },
            tenant.email ?? undefined,
          );
          return json(200, detail);
        }
        // 動態路由:GET /cases/{app}/{id}/versions(版本清單,新到舊;舊案例自動補建基準版本)
        const caseVersionsMatch = req.method === 'GET' && /^\/cases\/([^/]+)\/([^/]+)\/versions$/.exec(req.path);
        if (caseVersionsMatch) {
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const res = await listCaseVersions(s3, deps.bucket, tenant.tenantId, caseVersionsMatch[1]!, caseVersionsMatch[2]!);
          return json(200, res);
        }
        // 動態路由:GET /cases/{app}/{id}/versions/{version}(讀單一不可變版本,含 YAML)
        const caseVersionGet = req.method === 'GET' && /^\/cases\/([^/]+)\/([^/]+)\/versions\/([^/]+)$/.exec(req.path);
        if (caseVersionGet) {
          if (!CASE_VERSION_RE.test(caseVersionGet[3]!)) return json(400, { error: '版本號格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const v = await getCaseVersion(s3, deps.bucket, tenant.tenantId, caseVersionGet[1]!, caseVersionGet[2]!, caseVersionGet[3]!);
          if (!v) return json(404, { error: '找不到案例版本' });
          return json(200, v);
        }
        // 動態路由:POST /cases/{app}/{id}/versions/{version}/activate(切換使用中的版本)
        const caseVersionActivate = req.method === 'POST' && /^\/cases\/([^/]+)\/([^/]+)\/versions\/([^/]+)\/activate$/.exec(req.path);
        if (caseVersionActivate) {
          if (!CASE_VERSION_RE.test(caseVersionActivate[3]!)) return json(400, { error: '版本號格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const detail = await activateCaseVersion(s3, deps.bucket, tenant.tenantId, caseVersionActivate[1]!, caseVersionActivate[2]!, caseVersionActivate[3]!, tenant.email ?? tenant.sub);
          return json(200, detail);
        }
        // 動態路由:DELETE /cases/{app}/{id}(刪除案例)
        const caseDelMatch = req.method === 'DELETE' && /^\/cases\/([^/]+)\/([^/]+)$/.exec(req.path);
        if (caseDelMatch) {
          const s3 = await deps.getTenantS3(tenant.tenantId);
          await deleteCase(
            s3,
            deps.bucket,
            tenant.tenantId,
            caseDelMatch[1]!,
            caseDelMatch[2]!,
          );
          return json(200, { app: caseDelMatch[1]!, id: caseDelMatch[2]! });
        }
        // 動態路由:DELETE /tasks/{jobId}(刪除整個任務資料夾,含報告 —— 刪報告=刪任務)
        const taskDelMatch = req.method === 'DELETE' && /^\/tasks\/([^/]+)$/.exec(req.path);
        if (taskDelMatch) {
          const jobId = taskDelMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          // 刪前先記下引用的知識庫,刪後解除引用(任務不在了就不再擋知識庫刪除)。
          const jobRec = await readJsonObject<{ knowledgeBaseIds?: string[] }>(
            s3, deps.bucket, `${tenantPrefix(tenant.tenantId)}jobs/${jobId}/job.json`,
          ).catch(() => null);
          await deleteJob(s3, deps.bucket, tenant.tenantId, jobId);
          await removeKbRefs(deps.sharedS3, deps.bucket, jobRec?.knowledgeBaseIds, { type: 'job', tenantId: tenant.tenantId, jobId }).catch(() => {});
          return json(200, { jobId });
        }
        // 動態路由:GET|POST /tasks/{id}/commands(測試人員即時指令;runner 下一步注入 AI)
        const commandsMatch = /^\/tasks\/([^/]+)\/commands$/.exec(req.path);
        if (commandsMatch && (req.method === 'GET' || req.method === 'POST')) {
          const jobId = commandsMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          if (req.method === 'GET') {
            return json(200, { items: await listCommands(s3, deps.bucket, tenant.tenantId, jobId) });
          }
          const input = validateCommandBody(req.body);
          const status = (await readStatus(s3, deps.bucket, tenant.tenantId, jobId))?.status;
          if (!status) return json(404, { error: '找不到任務' });
          if (['pass', 'fail', 'error', 'cancelled', 'budget_exceeded', 'dead'].includes(status.state)) {
            return json(409, { error: '測試已結束,無法再下指令' });
          }
          const jobRec = await readJsonObject<{ appId?: string }>(s3, deps.bucket, `${tenantPrefix(tenant.tenantId)}jobs/${jobId}/job.json`);
          const id = newCommandId();
          // 勾「記住」:同時寫進這個應用的記憶,下次測試 AI 一開始就知道。
          let hintId: string | undefined;
          // 只點了畫面沒打字 → 一次性的點擊,不寫進記憶(沒有可教的內容)。
          if (input.remember && jobRec?.appId && !input.pointOnly) {
            // 載入/過場畫面不當記憶範圍(指令通常是針對「接下來那個畫面」),改存成全應用通用。
            const memScreen = input.screen && !isTransientScreenName(input.screen) ? input.screen : undefined;
            // 有點畫面位置:把大約位置一起記下,下次 AI 知道那個按鈕在哪。
            const pct = (v: number) => Math.round(v * 100);
            const pos = input.point && input.to
              ? `(做法:從畫面左起 ${pct(input.point.x)}%、上起 ${pct(input.point.y)}% 按住,拖到左起 ${pct(input.to.x)}%、上起 ${pct(input.to.y)}% 放開)`
              : input.point ? `(位置約在畫面左起 ${pct(input.point.x)}%、上起 ${pct(input.point.y)}%)` : '';
            const hint = await addHint(s3, deps.bucket, tenant.tenantId, jobRec.appId, {
              text: `${input.text}${pos}`,
              ...(memScreen ? { screen: memScreen } : {}),
              source: 'operator',
              jobId,
              ...(typeof status.steps === 'number' ? { step: status.steps } : {}),
              ...(tenant.email ? { createdBy: tenant.email } : {}),
            });
            hintId = hint.id;
          }
          const cmd: OperatorCommand = {
            id,
            text: input.text,
            createdAt: new Date().toISOString(),
            ...(tenant.email ? { createdBy: tenant.email } : {}),
            ...(input.screen ? { screen: input.screen } : {}),
            ...(hintId ? { hintId } : {}),
            ...(input.point ? { point: input.point } : {}),
            ...(input.to ? { to: input.to, ...(input.dragMs ? { dragMs: input.dragMs } : {}) } : {}),
          };
          await writeCommand(s3, deps.bucket, tenant.tenantId, jobId, cmd);
          return json(201, cmd);
        }
        // 動態路由:PUT|DELETE /memory/hints/{id}(編修/刪除應用記憶;?app= 或 body.app)
        const hintMatch = /^\/memory\/hints\/([^/]+)$/.exec(req.path);
        if (hintMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
          const body = (req.body ?? {}) as Record<string, unknown>;
          const app = (typeof body['app'] === 'string' ? body['app'] : undefined) ?? req.query?.['app'];
          if (!app) return json(400, { error: 'app 為必填' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          if (req.method === 'DELETE') {
            await deleteHint(s3, deps.bucket, tenant.tenantId, app, hintMatch[1]!);
            return json(200, { id: hintMatch[1] });
          }
          const hint = await updateHint(s3, deps.bucket, tenant.tenantId, app, hintMatch[1]!, {
            ...(body['text'] !== undefined ? { text: body['text'] } : {}),
            ...(body['enabled'] !== undefined ? { enabled: body['enabled'] } : {}),
            ...(body['screen'] !== undefined ? { screen: body['screen'] } : {}),
            ...(body['pageId'] !== undefined ? { pageId: body['pageId'] } : {}),
          });
          return json(200, hint);
        }
        // 動態路由:POST /tasks/{id}/cancel
        const cancelMatch = req.method === 'POST' && /^\/tasks\/([^/]+)\/cancel$/.exec(req.path);
        if (cancelMatch) {
          return await handleCancelTask(deps, tenant.tenantId, cancelMatch[1]!);
        }
        // 動態路由:POST /users/{username}/(disable|enable)(admin 專用:停用/啟用成員)。
        const memberToggle =
          req.method === 'POST' && /^\/users\/([^/]+)\/(disable|enable)$/.exec(req.path);
        if (memberToggle) {
          requireTenantAdmin(req.claims);
          if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
          const username = decodeURIComponent(memberToggle[1]!);
          await guardMemberTarget(deps, role, tenant.tenantId, username);
          const enable = memberToggle[2] === 'enable';
          // 自己停用自己 = 立刻把自己鎖在門外,而且沒有別人能幫你開(可能只有一個管理員)。
          if (!enable && isSelf(req.claims, username)) {
            return json(400, { error: '不能停用自己的帳號' });
          }
          await deps.userAdmin.setEnabled(username, enable);
          return json(200, { username, enabled: enable });
        }
        // 動態路由:成員的其他管理動作(全部 admin 專用)。
        //   POST   /users/{u}/password  { password }   重設密碼
        //   POST   /users/{u}/admin     { admin }      設/取消管理員
        //   PUT    /users/{u}           { tenantId }   改租戶
        //   DELETE /users/{u}                          永久刪除
        const memberPassword = req.method === 'POST' && /^\/users\/([^/]+)\/password$/.exec(req.path);
        if (memberPassword) {
          requireTenantAdmin(req.claims);
          if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
          await guardMemberTarget(deps, role, tenant.tenantId, decodeURIComponent(memberPassword[1]!));
          const b = (req.body ?? {}) as { password?: unknown };
          const password = typeof b.password === 'string' ? b.password : '';
          if (password.length < 8) return json(400, { error: '密碼至少 8 碼' });
          await deps.userAdmin.resetPassword(decodeURIComponent(memberPassword[1]!), password);
          return json(200, { username: decodeURIComponent(memberPassword[1]!) });
        }
        const memberAdmin = req.method === 'POST' && /^\/users\/([^/]+)\/admin$/.exec(req.path);
        if (memberAdmin) {
          requireAdmin(req.claims);
          if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
          const username = decodeURIComponent(memberAdmin[1]!);
          const b = (req.body ?? {}) as { admin?: unknown };
          const admin = b.admin === true;
          // 自己取消自己的管理員 = 之後連這頁都進不來。
          if (!admin && isSelf(req.claims, username)) {
            return json(400, { error: '不能取消自己的管理員權限' });
          }
          await deps.userAdmin.setAdmin(username, admin);
          return json(200, { username, admin });
        }
        const memberUpdate = req.method === 'PUT' && /^\/users\/([^/]+)$/.exec(req.path);
        if (memberUpdate) {
          requireAdmin(req.claims);
          if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
          const b = (req.body ?? {}) as { tenantId?: unknown };
          const tenantId = typeof b.tenantId === 'string' ? b.tenantId.trim() : '';
          if (!TENANT_ID_RE.test(tenantId)) {
            return json(400, { error: 'tenantId 僅允許英數與 - _,長度 2~64' });
          }
          const movedName = decodeURIComponent(memberUpdate[1]!);
          const before = deps.userAdmin.getMember ? await deps.userAdmin.getMember(movedName) : null;
          await deps.userAdmin.setTenant(movedName, tenantId);
          // 一般成員換到新租戶:先給空名單,由新租戶的管理員分配專案(不會一搬過去就看到全部遊戲)。
          if (before && !before.admin && !before.tenantAdmin) {
            await setMemberApps(await deps.getTenantS3(tenantId), deps.bucket, tenantId, before.email ?? movedName, [], usernameFromClaims(req.claims));
            if (before.tenantId && before.tenantId !== tenantId && TENANT_ID_RE.test(before.tenantId)) {
              await setMemberApps(await deps.getTenantS3(before.tenantId), deps.bucket, before.tenantId, before.email ?? movedName, null).catch(() => {});
            }
          }
          return json(200, { username: decodeURIComponent(memberUpdate[1]!), tenantId });
        }
        const memberDelete = req.method === 'DELETE' && /^\/users\/([^/]+)$/.exec(req.path);
        if (memberDelete) {
          requireTenantAdmin(req.claims);
          if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
          const username = decodeURIComponent(memberDelete[1]!);
          if (isSelf(req.claims, username)) return json(400, { error: '不能刪除自己的帳號' });
          const target = await guardMemberTarget(deps, role, tenant.tenantId, username);
          await deps.userAdmin.deleteMember(username);
          // 一併清掉他的專案名單(同一個 email 之後重建時不會繼承舊分配)。
          if (target?.tenantId) {
            await setMemberApps(await deps.getTenantS3(target.tenantId), deps.bucket, target.tenantId, target.email ?? username, null).catch(() => {});
          }
          return json(200, { username, deleted: true });
        }
        // 動態路由:PUT /tenants/{id} { name }(改名;也能把「只存在於成員身上」的租戶正式登記)
        //          DELETE /tenants/{id}(只限沒有成員、沒有專案的租戶;不刪任何資料)
        const tenantMatch = /^\/tenants\/([^/]+)$/.exec(req.path);
        if (tenantMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
          requireAdmin(req.claims);
          const id = decodeURIComponent(tenantMatch[1]!);
          if (!TENANT_ID_RE.test(id)) return json(400, { error: '租戶 id 格式不正確' });
          if (req.method === 'PUT') {
            const name = validateTenantName((req.body as { name?: unknown } | null)?.name);
            if (!name) return json(400, { error: '租戶名稱 1~80 字' });
            const entry = await upsertTenant(deps.sharedS3, deps.bucket, id, name, usernameFromClaims(req.claims));
            return json(200, { id, ...entry });
          }
          if (id === tenant.tenantId) return json(400, { error: '不能刪除自己所在的租戶' });
          const members = deps.userAdmin ? (await deps.userAdmin.listMembers()).filter((m) => m.tenantId === id) : [];
          const apps = await listApps(await deps.getTenantS3(id), deps.bucket, id);
          if (members.length > 0 || apps.length > 0) {
            return json(409, { error: `租戶還有 ${members.length} 位成員、${apps.length} 個專案,請先移走或刪除`, members: members.length, apps: apps.length });
          }
          await removeTenant(deps.sharedS3, deps.bucket, id);
          await setTenantCap(deps.sharedS3, deps.bucket, id, null).catch(() => {});
          return json(200, { id, deleted: true });
        }
        // 動態路由:PUT /budgets/apps/{appId} { monthlyUsd | null }(?tenant= 平台管理員指定租戶)
        const appBudgetMatch = req.method === 'PUT' && /^\/budgets\/apps\/([^/]+)$/.exec(req.path);
        if (appBudgetMatch) {
          requireTenantAdmin(req.claims);
          const appId = decodeURIComponent(appBudgetMatch[1]!);
          if (!APP_ID_RE.test(appId)) return json(400, { error: 'appId 格式不正確' });
          const t = role === 'platform-admin' && req.query?.['tenant'] ? req.query['tenant'] : tenant.tenantId;
          if (!TENANT_ID_RE.test(t)) return json(400, { error: 'tenant 格式不正確' });
          const v = parseMonthlyUsd((req.body as { monthlyUsd?: unknown } | null)?.monthlyUsd);
          if (v === 'invalid') return json(400, { error: '每月預算須為大於 0 的金額(美元),或留空表示不設預算' });
          const s3 = await deps.getTenantS3(t);
          if (v !== null && !(await getApp(s3, deps.bucket, t, appId))) return json(404, { error: '找不到這個專案' });
          await setAppBudget(s3, deps.bucket, t, appId, v, usernameFromClaims(req.claims));
          return json(200, { tenantId: t, appId, budgetUsd: v });
        }
        // 動態路由:POST /users/{u}/role { role }(platform-admin / tenant-admin / member)。
        const memberRole = req.method === 'POST' && /^\/users\/([^/]+)\/role$/.exec(req.path);
        if (memberRole) {
          requireTenantAdmin(req.claims);
          if (!deps.userAdmin?.setRole) return json(501, { error: '成員管理未設定' });
          const username = decodeURIComponent(memberRole[1]!);
          const next = (req.body as { role?: unknown } | null)?.role;
          if (!isRole(next)) return json(400, { error: 'role 必須是 platform-admin / tenant-admin / member' });
          if (role === 'tenant-admin' && next === 'platform-admin') throw new ForbiddenError('租戶管理員不能指派平台管理員');
          // 改自己的角色只可能是降級,降完就管不到這頁了。
          if (isSelf(req.claims, username)) return json(400, { error: '不能改自己的角色' });
          const target = await guardMemberTarget(deps, role, tenant.tenantId, username);
          await deps.userAdmin.setRole(username, next);
          // 降成一般成員:先給空名單,再由租戶管理員分配(不要一降級就看到全部專案)。
          if (next === 'member' && target?.tenantId && (target.admin || target.tenantAdmin)) {
            await setMemberApps(await deps.getTenantS3(target.tenantId), deps.bucket, target.tenantId, target.email ?? username, [], usernameFromClaims(req.claims));
          }
          return json(200, { username, role: next, note: '角色在對方下次換新登入憑證時生效(最多約 1 小時,重新登入立即生效)' });
        }
        // 動態路由:GET|PUT /users/{u}/apps —— 成員可用的專案(遊戲)。
        //   GET → { all, apps, available: [{ id, name }] }(available = 對方租戶的全部專案)
        //   PUT { apps: string[] | "*" }
        const memberApps = /^\/users\/([^/]+)\/apps$/.exec(req.path);
        if (memberApps && (req.method === 'GET' || req.method === 'PUT')) {
          requireTenantAdmin(req.claims);
          if (!deps.userAdmin) return json(501, { error: '成員管理未設定' });
          const username = decodeURIComponent(memberApps[1]!);
          const target = await guardMemberTarget(deps, role, tenant.tenantId, username);
          const targetTenant = target?.tenantId ?? tenant.tenantId;
          if (!TENANT_ID_RE.test(targetTenant)) return json(400, { error: '對方的租戶設定不正確' });
          const s3 = await deps.getTenantS3(targetTenant);
          const apps = await listApps(s3, deps.bucket, targetTenant);
          if (req.method === 'PUT') {
            const parsed = parseAppsInput((req.body as { apps?: unknown } | null)?.apps);
            if (parsed === 'invalid' || parsed === undefined) return json(400, { error: 'apps 必須是專案 id 陣列,或 "*"(全部專案)' });
            const known = new Set(apps.map((x) => x.id));
            if (parsed !== '*' && parsed.some((id) => !known.has(id))) return json(400, { error: '有專案不在對方的租戶裡' });
            await setMemberApps(s3, deps.bucket, targetTenant, target?.email ?? username, parsed === '*' ? null : parsed, usernameFromClaims(req.claims));
          }
          const file = await readAccessFile(s3, deps.bucket, targetTenant);
          const entry = file.members[memberKey(target?.email ?? username)];
          return json(200, {
            username,
            tenantId: targetTenant,
            all: !entry,
            apps: entry?.apps ?? [],
            available: apps.map((x) => ({ id: x.id, name: x.name })),
          });
        }
        // 動態路由:GET /system/update/{buildId}(進度)與 .../log(建置輸出)。
        const buildLog = req.method === 'GET' && /^\/system\/update\/([^/]+)\/log$/.exec(req.path);
        if (buildLog) {
          requireAdmin(req.claims);
          if (!deps.systemUpdate) return json(501, { error: '系統更新未設定' });
          const build = await deps.systemUpdate.ports.getBuild(decodeURIComponent(buildLog[1]!));
          if (!build) return json(404, { error: '找不到這次更新' });
          if (!build.logGroup || !build.logStream) return json(200, { lines: [], status: build.status });
          const next = req.query?.['next'];
          const page = await deps.systemUpdate.ports.readLog(build.logGroup, build.logStream, next);
          return json(200, { ...page, status: build.status });
        }
        // 集中式日誌:輪詢某次 Insights 查詢的結果。
        const logQuery = req.method === 'GET' && /^\/system\/logs\/query\/([^/]+)$/.exec(req.path);
        if (logQuery) {
          requireAdmin(req.claims);
          if (!deps.systemLogs) return json(501, { error: '集中式日誌未設定' });
          const result = await getLogQuery(deps.systemLogs.ports, decodeURIComponent(logQuery[1]!));
          return json(200, result);
        }
        const buildStatus = req.method === 'GET' && /^\/system\/update\/([^/]+)$/.exec(req.path);
        if (buildStatus) {
          requireAdmin(req.claims);
          if (!deps.systemUpdate) return json(501, { error: '系統更新未設定' });
          const build = await deps.systemUpdate.ports.getBuild(decodeURIComponent(buildStatus[1]!));
          if (!build) return json(404, { error: '找不到這次更新' });
          return json(200, build);
        }
        // 動態路由:GET /tasks/{id}/live-frame(即時畫面最新幀的短效 presigned URL)。
        // runner 持續覆寫同一個 live key;前端在任務執行中以 ~3-5fps 輪詢此路由換 <img>。
        // 幀不存在(任務剛起/非即時後端)時簽出的 URL 會 404,前端自行回退顯示。
        const liveMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/live-frame$/.exec(req.path);
        if (liveMatch) {
          const jobId = liveMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const url = await createDownloadUrl(s3, deps.bucket, liveFrameKey(tenant.tenantId, jobId));
          return json(200, { url });
        }
        // 動態路由:GET /tasks/{id}/audio-levels(遊戲音效音量時間軸,供執行軌跡標出每步有無音效)
        const levelsMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/audio-levels$/.exec(req.path);
        if (levelsMatch) {
          const jobId = levelsMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const levels = await readAudioLevels(s3, deps.bucket, tenant.tenantId, jobId);
          // 附上每段含聲音錄影的下載 URL(任務頁回放用)。
          return json(200, await withRecordingUrls(s3, deps.bucket, tenant.tenantId, jobId, levels));
        }
        // 動態路由:GET /tasks/{id}/device-logs?kind=logcat|audio&after=<檔名>(真機 log,任務詳情頁展開時讀)
        // 動態路由:/tasks/{id}/ask —— 任務 AI 問答(依這次任務的步驟 / 裝置 log / 知識庫 / 報告回答)。
        //   GET 讀對話、POST { question, lang } 發問、DELETE 清空對話。
        // 動態路由:/tasks/{id}/report-overrides —— 缺陷的人工覆寫(回報誤判 / 調整嚴重性)。
        //   GET    讀紀錄
        //   POST   追加一筆 { findingId, dismissed | classification | severity, reason }
        //   DELETE 清空(會抹掉稽核軌跡,限管理員)
        //
        // 覆寫者與時間一律由伺服器填(登入身分 + 當下),不接受請求主體自報 ——
        // 讓前端自報覆寫者等於讓任何人都能冒名覆寫。
        const ovMatch = /^\/tasks\/([^/]+)\/report-overrides$/.exec(req.path);
        if (ovMatch && (req.method === 'GET' || req.method === 'POST' || req.method === 'DELETE')) {
          const jobId = ovMatch[1]!;
          const s3 = await deps.getTenantS3(tenant.tenantId);
          // 任務必須存在且屬於本租戶(tenantPrefix 已隔離,這裡再擋掉不存在的 id)
          const jobRec = await readJsonObject<{ jobId?: string; appId?: string }>(
            s3, deps.bucket, `${tenantPrefix(tenant.tenantId)}jobs/${jobId}/job.json`,
          ).catch(() => null);
          if (!jobRec) return json(404, { error: '找不到任務' });

          if (req.method === 'GET') {
            return json(200, { items: await readOverrides(s3, deps.bucket, tenant.tenantId, jobId) });
          }
          if (req.method === 'DELETE') {
            requireAdmin(req.claims);
            await clearOverrides(s3, deps.bucket, tenant.tenantId, jobId);
            return json(200, { items: [] });
          }
          try {
            const input = validateOverrideInput(req.body);
            const by = tenant.email ?? tenant.tenantId;
            const items = await appendOverride(s3, deps.bucket, tenant.tenantId, jobId, input, by);

            // 勾「記住」才回寫應用記憶。這是**跨任務**的副作用 —— 一筆覆核理由會
            // 影響之後所有測試,所以必須是明確選的,而且來源標成 verdict_review
            // 讓記憶地圖看得出出處。回寫失敗不讓覆核失敗:覆核本身已經存好了。
            const remember = parseRememberContext(req.body);
            let hintId: string | undefined;
            if (remember.remember && jobRec.appId) {
              const text = composeHintText({
                dismissed: input.dismissed === true,
                reason: input.reason,
                ...(remember.findingTitle ? { findingTitle: remember.findingTitle } : {}),
                ...(remember.screen ? { screen: remember.screen } : {}),
              });
              // 載入/過場畫面不適合當記憶範圍(與操作員指令同一條規則)
              const scope = remember.screen && !isTransientScreenName(remember.screen) ? remember.screen : undefined;
              try {
                const hint = await addHint(s3, deps.bucket, tenant.tenantId, jobRec.appId, {
                  text,
                  source: 'verdict_review',
                  createdBy: by,
                  jobId,
                  ...(scope ? { screen: scope } : {}),
                });
                hintId = hint.id;
              } catch (err) {
                console.warn('[report-overrides] hint writeback failed', err);
              }
            }
            return json(201, { items, ...(hintId ? { hintId } : {}) });
          } catch (err) {
            if (err instanceof OverrideValidationError) return json(400, { error: err.message });
            throw err;
          }
        }
        const askMatch = /^\/tasks\/([^/]+)\/ask$/.exec(req.path);
        if (askMatch && (req.method === 'GET' || req.method === 'POST' || req.method === 'DELETE')) {
          const jobId = askMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          if (req.method === 'GET') return json(200, { items: await readAskHistory(s3, deps.bucket, tenant.tenantId, jobId) });
          if (req.method === 'DELETE') {
            await clearAskHistory(s3, deps.bucket, tenant.tenantId, jobId);
            return json(200, { items: [] });
          }
          const body = (req.body ?? {}) as { question?: unknown; lang?: unknown; modelId?: unknown };
          const question = cleanQuestion(body.question);
          // 指定問答模型:管理員可用任何查得到單價、能輸出文字的模型;一般成員限管理員在「AI 問答」開放的清單。
          const askModel = typeof body.modelId === 'string' && body.modelId.trim() ? body.modelId.trim() : undefined;
          if (askModel) {
            if (!isPriceable(askModel)) return json(400, { error: `問答模型查無單價(Fail Closed): ${askModel}` });
            if (isAdmin(req.claims)) {
              const inCatalog = CATALOG.some((m) => m.modelId === askModel && m.seats.includes('agent'));
              const scanned = !inCatalog && deps.modelAdmin ? (await deps.modelAdmin.scan()).find((m) => m.modelId === askModel) : undefined;
              if (!inCatalog && !scanned?.text) return json(400, { error: `問答模型不在可選清單: ${askModel}` });
            } else {
              const allowed = await effectiveSeatModels(deps, 'ask');
              if (!allowed.some((m) => m.modelId === askModel)) {
                return json(400, { error: `問答模型未開放給一般成員,請洽管理員: ${askModel}` });
              }
            }
          }
          // 結構化報告交給問答:判定依據與「不得主張」的邊界都是引擎在讀取時算的,
          // raw report.json 裡沒有。少了它,問答會對著邊界已經排除的問題照樣給答案。
          // 組不出來(任務還在跑、舊資料、App 已刪)不該讓問答失敗 —— 退回只看 raw 報告。
          let structuredForAsk: StructuredReport | null = null;
          try {
            const rawForAsk = await readJsonObject<Record<string, unknown>>(
              s3, deps.bucket, `${tenantPrefix(tenant.tenantId)}jobs/${jobId}/report.json`,
            ).catch(() => null);
            if (rawForAsk) {
              structuredForAsk = await buildReportForJob(deps, s3, tenant.tenantId, jobId, rawForAsk, { sign: false });
            }
          } catch (err) {
            console.warn('[ask] structured report unavailable, falling back to raw', err);
          }
          try {
            return json(200, await askTask(s3, deps.bucket, tenant.tenantId, jobId, question, parseGenLocale(body.lang, 'zh-Hant'), {
              ...(deps.askBedrock ? { bedrock: deps.askBedrock } : {}),
              ...(askModel ? { modelId: askModel } : {}),
              structuredReport: structuredForAsk,
            }));
          } catch (err) {
            if (err instanceof AskValidationError) throw err;
            console.warn('[ask] failed', err);
            return json(502, { error: `AI 問答失敗:${err instanceof Error ? err.message : String(err)}` });
          }
        }
        // ── 接管模式(測試人員自己操作畫面;runner 接管期間不呼叫 VLM)──
        //   GET  /tasks/{id}/takeover            → { enabled }
        //   PUT  /tasks/{id}/takeover            body { enabled }
        //   POST /tasks/{id}/takeover/input      body { kind, point?, to?, dragMs?, key?, text? }
        //   GET  /tasks/{id}/takeover/script     → 手動操作序列 + 可直接存成案例的 YAML
        const takeoverMatch = /^\/tasks\/([^/]+)\/takeover$/.exec(req.path);
        if (takeoverMatch && (req.method === 'GET' || req.method === 'PUT')) {
          const jobId = takeoverMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          if (req.method === 'GET') return json(200, await readTakeoverState(s3, deps.bucket, tenant.tenantId, jobId));
          const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
          if (typeof enabled !== 'boolean') return json(400, { error: 'enabled 必須是 true 或 false' });
          return json(200, await writeTakeoverState(s3, deps.bucket, tenant.tenantId, jobId, enabled, tenant.email ?? undefined));
        }
        // ── 手動建立快照:測試人員操作完(例如登入 Google)按「存成快照」──
        //   POST /tasks/{id}/snapshot   body { name?, notes?, webVersion? }
        // 寫 snapshot-request.json;runner 看到就結束迴圈,主機 / runner 依 job.json 的計畫存檔。
        const snapReqMatch = req.method === 'POST' && /^\/tasks\/([^/]+)\/snapshot$/.exec(req.path);
        if (snapReqMatch) {
          const jobId = snapReqMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const job = await readJsonObject<JobRecord>(s3, deps.bucket, `${tenantPrefix(tenant.tenantId)}jobs/${jobId}/job.json`);
          if (!job) return json(404, { error: '找不到任務' });
          if (job.snapshot?.target?.on !== 'request') return json(400, { error: '這個任務不是「手動建立快照」模式' });
          const st = await readStatus(s3, deps.bucket, tenant.tenantId, jobId);
          if (st && isTerminal(st.status.state as TaskState)) return json(409, { error: '任務已結束,無法再存成快照' });
          const b = (req.body ?? {}) as { name?: unknown; notes?: unknown; webVersion?: unknown };
          const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
          const name = str(b.name, 80);
          const body = {
            ...(name ? { name } : {}),
            ...(str(b.notes, 500) ? { notes: str(b.notes, 500) } : {}),
            ...(str(b.webVersion, 80) ? { webVersion: str(b.webVersion, 80) } : {}),
            by: tenant.email ?? '',
            at: new Date().toISOString(),
          };
          await s3.send(new PutObjectCommand({
            Bucket: deps.bucket,
            Key: `${tenantPrefix(tenant.tenantId)}jobs/${jobId}/snapshot-request.json`,
            Body: JSON.stringify(body),
            ContentType: 'application/json',
          }));
          return json(202, { ok: true });
        }
        const takeoverInputMatch = req.method === 'POST' && /^\/tasks\/([^/]+)\/takeover\/input$/.exec(req.path);
        if (takeoverInputMatch) {
          const jobId = takeoverInputMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          try {
            const action = validateTakeoverAction(req.body);
            const doc = await writeTakeoverAction(s3, deps.bucket, tenant.tenantId, jobId, action, tenant.email ?? undefined);
            // 密碼不回傳(回應可能被瀏覽器擴充套件 / 代理記錄);只回 id 與種類。
            if (doc.secret) { const { text: _t, ...rest } = doc; return json(202, rest); }
            return json(202, doc);
          } catch (err) {
            if (err instanceof TakeoverValidationError) return json(400, { error: err.message });
            throw err;
          }
        }
        // 一筆手動操作的回執(runner 執行後寫):依選擇器操作 DOM 時,前端據此顯示「對到幾個 / 讀到什麼」。
        const takeoverAckMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/takeover\/ack\/(cmd-[a-z0-9]{6,32})$/.exec(req.path);
        if (takeoverAckMatch) {
          const jobId = takeoverAckMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          try {
            const res = await s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: `${tenantPrefix(tenant.tenantId)}jobs/${jobId}/takeover-ack/${takeoverAckMatch[2]}.json` }));
            return json(200, JSON.parse((await res.Body?.transformToString()) ?? '{}') as Record<string, unknown>);
          } catch {
            return json(404, { error: '還沒有回執' });
          }
        }
        const takeoverScriptMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/takeover\/script$/.exec(req.path);
        if (takeoverScriptMatch) {
          const jobId = takeoverScriptMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const script = await readTakeoverScript(s3, deps.bucket, tenant.tenantId, jobId);
          if (!script) return json(404, { error: '這次測試沒有接管操作紀錄' });
          const name = `接管錄製 ${jobId}`;
          return json(200, { ...script, yaml: takeoverScriptToYaml(script, name), suggestedName: name });
        }
        const devLogMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/device-logs$/.exec(req.path);
        if (devLogMatch) {
          const jobId = devLogMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const kind = req.query?.['kind'] ?? 'logcat';
          if (!(DEVICE_LOG_KINDS as readonly string[]).includes(kind)) return json(400, { error: `kind 必須是 ${DEVICE_LOG_KINDS.join('/')} 之一` });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const after = req.query?.['after'];
          const limit = Number(req.query?.['limit']);
          return json(200, await readDeviceLogs(s3, deps.bucket, tenant.tenantId, jobId, kind as DeviceLogKind, {
            ...(after ? { after } : {}),
            ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
          }));
        }
        // 動態路由:GET /tasks/{id}/live-video|live-audio?after=<檔名>(即時影片 / 含音效段落,依序播放)
        const mediaMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/live-(video|audio)$/.exec(req.path);
        if (mediaMatch) {
          const jobId = mediaMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const after = req.query?.['after'];
          // ?limit=N:回放整場時一次多拿幾段(listMediaSegments 會夾在 1–20)。
          const mediaLimit = Number(req.query?.['limit']);
          const res = await listMediaSegments(s3, deps.bucket, tenant.tenantId, jobId, mediaMatch[2] === 'audio' ? 'audio' : 'live', {
            ...(after ? { after } : {}),
            ...(Number.isInteger(mediaLimit) && mediaLimit > 0 ? { limit: mediaLimit } : {}),
            latest: mediaMatch[2] === 'audio' ? 1 : 2,
          });
          return json(200, res);
        }
        // 動態路由:GET /tasks/{id}/cost(費用明細:模型 / 執行環境 / 真機 / 知識庫 / 網路 / S3 請求 / 儲存)
        const costMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/cost$/.exec(req.path);
        if (costMatch) {
          const jobId = costMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          // 真機分鐘只對 Device Farm 任務需要;列 session 是帳號層 API(慢),其他執行環境不叫。
          const job = await readJobJsonBackend(s3, deps.bucket, tenant.tenantId, jobId);
          if (!job) return json(404, { error: '找不到任務' });
          const deviceSessions = job === 'devicefarm' && deps.listDeviceSessions
            ? await deps.listDeviceSessions().catch(() => null)
            : undefined;
          const view = await loadJobCost(s3, deps.bucket, tenant.tenantId, jobId, { ...(deviceSessions !== undefined ? { deviceSessions } : {}) });
          if (!view) return json(404, { error: '找不到任務' });
          return json(200, view);
        }
        // 動態路由:GET /tasks/{id}/logs(每步完整互動 log:模型/請求摘要/原始回應/錯誤,供除錯)
        const logsMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/logs$/.exec(req.path);
        if (logsMatch) {
          const jobId = logsMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          // ?seat=vlm|agent|subagent 只讀一個 Agent;?limit=N 最新 N 筆;?summary=1 只回 token/成敗(用量分頁)。
          const seatQ = req.query?.['seat'];
          const limitQ = Number(req.query?.['limit']);
          const traces = await readTraces(s3, deps.bucket, tenant.tenantId, jobId, {
            ...(seatQ === 'vlm' || seatQ === 'agent' || seatQ === 'subagent' ? { seat: seatQ } : {}),
            ...(Number.isFinite(limitQ) && limitQ > 0 ? { limit: Math.min(limitQ, 500) } : {}),
            ...(req.query?.['summary'] === '1' ? { summary: true } : {}),
          });
          return json(200, { items: traces });
        }
        // 動態路由:GET /tasks/{id}/live-metrics(即時指標:用目前已有的步驟跑一次報告引擎,只回指標)
        // 執行中也能算(與報告同一套指標定義與計算);結束後若有 report.json 則用它(含效能等完整資料)。
        const liveMetricsMatch = req.method === 'GET' && /^\/tasks\/([^/]+)\/live-metrics$/.exec(req.path);
        if (liveMetricsMatch) {
          const jobId = liveMetricsMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const finished = await readReport(s3, deps.bucket, tenant.tenantId, jobId).catch(() => null);
          let raw: Record<string, unknown>;
          if (finished && typeof finished === 'object') {
            raw = finished as Record<string, unknown>;
          } else {
            const detail = await readJobDetail(s3, deps.bucket, tenant.tenantId, jobId);
            if (!detail) return json(404, { error: '找不到任務' });
            raw = {
              jobId,
              state: detail.state,
              steps: detail.steps,
              ...(detail.job?.caseTask ? { task: detail.job.caseTask } : {}),
              ...(detail.updatedAt ? { generatedAt: detail.updatedAt } : {}),
            };
          }
          const structured = await buildReportForJob(deps, s3, tenant.tenantId, jobId, raw, { sign: false });
          const stepCount = Array.isArray(raw['steps']) ? (raw['steps'] as unknown[]).length : 0;
          return json(200, {
            metrics: structured.metrics,
            counts: structured.counts,
            stepCount,
            final: Boolean(finished),
            at: new Date().toISOString(),
          });
        }
        // 動態路由:GET /tasks/{id}(詳情 + steps,供重連補讀 Req 5.4)
        const detailMatch = req.method === 'GET' && /^\/tasks\/([^/]+)$/.exec(req.path);
        if (detailMatch) {
          const jobId = detailMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const detail = await readJobDetail(s3, deps.bucket, tenant.tenantId, jobId, verdictOpts(deps, s3, tenant.tenantId));
          if (!detail) return json(404, { error: '找不到任務' });
          // 為每步截圖(devicefarm/emulator runner 落的 screenshotKey/annotatedKey)附上限時
          // presigned GET URL,讓任務詳情頁能即時圖文並茂顯示(位元組不經 Lambda)。
          await enrichStepScreenshots(s3, deps.bucket, detail.steps as Record<string, unknown>[]);
          return json(200, detail);
        }
        // 動態路由:GET /reports/{id}(報告產出物,Req 6)
        const reportMatch = req.method === 'GET' && /^\/reports\/([^/]+)$/.exec(req.path);
        if (reportMatch) {
          const jobId = reportMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const report = await readReport(s3, deps.bucket, tenant.tenantId, jobId);
          if (!report) return json(404, { error: '找不到報告' });
          // emulator 報告含 steps/navGraph 與截圖 S3 key —— 為每個截圖附上限時 presigned
          // GET URL,讓前端能直接顯示遊戲畫面/標註圖(位元組不經 Lambda)。
          const enriched = await enrichReportScreenshots(s3, deps.bucket, report);
          // 結構化報告(GenreProfile + Metric + Evidence + Finding + 規則引擎)—— 讀取時計算,
          // 舊報告也適用新版 profile。失敗不擋原始報告(前端回退舊版呈現)。
          if (typeof enriched === 'object' && enriched !== null) {
            try {
              const [structured, ...insAll] = await Promise.all([
                buildReportForJob(deps, s3, tenant.tenantId, jobId, enriched as Record<string, unknown>),
                ...GEN_LOCALES.map((l) => readJsonObject<ReportInsights>(s3, deps.bucket, insightsKey(tenant.tenantId, jobId, l)).catch(() => null)),
              ]);
              (enriched as Record<string, unknown>)['structured'] = structured;
              // 結論寫回 verdict.json:任務列表 / 報告列表顯示的通過與否,和這份報告封面是同一個值。
              const rawState = (report as Record<string, unknown>)['state'];
              if (typeof rawState === 'string' && isTerminal(rawState as TaskState)) {
                await writeVerdict(s3, deps.bucket, tenant.tenantId, jobId, verdictRecordOf(structured, report as Record<string, unknown>))
                  .catch((err) => console.warn('[verdict] write failed', jobId, err));
              }
              const insights: Record<string, ReportInsights> = {};
              GEN_LOCALES.forEach((l, i) => { const v = insAll[i]; if (v) insights[cacheSuffix(l)] = v; });
              if (Object.keys(insights).length) (enriched as Record<string, unknown>)['insights'] = insights;
            } catch (err) {
              console.warn('[report] structured build failed', err);
            }
          }
          return json(200, enriched);
        }
        // 動態路由:POST /reports/{id}/insights(AI 洞察:需求矩陣 + 根因 + 修正建議;快取到 S3)
        const insightsMatch = req.method === 'POST' && /^\/reports\/([^/]+)\/insights$/.exec(req.path);
        if (insightsMatch) {
          const jobId = insightsMatch[1]!;
          if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
          const s3 = await deps.getTenantS3(tenant.tenantId);
          const body = (req.body ?? {}) as { force?: unknown; lang?: unknown };
          const force = body.force === true;
          const lang = parseGenLocale(body.lang, 'zh-Hant');
          const key = insightsKey(tenant.tenantId, jobId, lang);
          if (!force) {
            const cached = await readJsonObject<ReportInsights>(s3, deps.bucket, key).catch(() => null);
            if (cached) return json(200, cached);
          }
          const report = await readReport(s3, deps.bucket, tenant.tenantId, jobId);
          if (!report || typeof report !== 'object') return json(404, { error: '找不到報告' });
          const structured = await buildReportForJob(deps, s3, tenant.tenantId, jobId, report as Record<string, unknown>, { sign: false });
          let insights: ReportInsights;
          try {
            insights = await generateInsights(structured, lang);
          } catch (err) {
            console.warn('[report] insights failed', err);
            return json(502, { error: `AI 洞察產生失敗:${err instanceof Error ? err.message : String(err)}` });
          }
          await s3.send(new PutObjectCommand({ Bucket: deps.bucket, Key: key, Body: JSON.stringify(insights), ContentType: 'application/json' }));
          return json(200, insights);
        }
        return json(404, { error: `未知路由: ${route}` });
      }
    }
  } catch (err) {
    return mapError(err);
  }
  }
}

/** 已知錯誤 → HTTP 回應;未知錯誤往上拋(handler 回 500)。 */
function mapError(err: unknown): ApiResponse {
  {
    if (err instanceof ForbiddenError) return json(403, { error: err.message });
    if (err instanceof MemberNotFoundError) return json(404, { error: err.message });
    if (err instanceof AppNotFoundError) return json(404, { error: err.message });
    if (err instanceof CaseNotFoundError) return json(404, { error: err.message });
    if (err instanceof KbNotFoundError) return json(404, { error: err.message });
    if (err instanceof KbValidationError) return json(400, { error: err.message });
    if (err instanceof HintValidationError) return json(400, { error: err.message });
    if (err instanceof MemoryImportConflictError) return json(409, { error: err.message, code: 'MEMORY_CHANGED' });
    if (err instanceof HintNotFoundError) return json(404, { error: err.message });
    if (err instanceof CommandValidationError) return json(400, { error: err.message });
    if (err instanceof KbProvisionError) return json(400, { error: err.message });
    if (err instanceof ValidationError) return json(400, { error: err.message });
    if (err instanceof CaseValidationError) return json(400, { error: err.message });
    if (err instanceof TaskValidationError) return json(400, { error: err.message });
    if (err instanceof BadRequestError) return json(400, { error: err.message });
    if (err instanceof SecretRefError) return json(400, { error: err.message });
    if (err instanceof DeviceError) return json(400, { error: err.message });
    if (err instanceof AskValidationError) return json(err.message === '找不到任務' ? 404 : 400, { error: err.message });
    throw err;
  }
}

class BadRequestError extends Error {}

/**
 * 從案例 YAML 取出 task 內容,支援兩種寫法:
 *  1) 行內:`task: 走到大廳並點開始`
 *  2) YAML 區塊純量:`task: |`(或 `>`) 後接縮排多行 —— 取到縮排結束為止,還原多行文字。
 *
 * 舊版用 /task:\s*(.+)/ 只抓第一行,對 `task: |` 只會抓到 "|",導致多行任務(含登入帳密/步驟)
 * 整段遺失。此函式正確處理區塊純量。回傳去除共同縮排後的多行字串;無 task 則回 undefined。
 */
/**
 * 從案例 YAML 取出弱網條件(`network: latency=1000,loss=5`)。
 *
 * 為什麼在提交時就解析進 job.json:兩個後端拿這個值的路徑不同 ——
 * emulator 的 run.sh 直接讀 job.json,web 的 engine 走 readCaseTarget。
 * 如果各自去解析案例 YAML,同一個案例可能在兩個後端得到不同條件,
 * 而報告會以為自己驗的是案例寫的那一個。所以這裡解析一次,兩邊都讀同一份。
 *
 * 只取行內寫法:弱網條件是一行鍵值,不需要區塊純量。
 * 形狀把關(長度與字元)由 engine 的 sanitizeNetworkSpec 負責,這裡只負責取出來。
 */
/**
 * Web 任務的起始網址(與 engine/webRunner.ts 的 readCaseTarget 同一套規則:
 * 案例 YAML 的 url: > App 的測試網址)。快照計畫用它決定「同一個網站」。
 */
export function webTargetUrl(yaml: string, identifier?: string): string | undefined {
  const m = /url:\s*(\S+)/i.exec(stripDomBlock(yaml));
  const caseUrl = m ? m[1]!.replace(/^["']|["']$/g, '') : '';
  const raw = (identifier ?? '').trim();
  const appUrl = raw && !/^https?:\/\//i.test(raw) ? `https://${raw}` : raw;
  return caseUrl || appUrl || undefined;
}

export function extractCaseNetwork(yaml: string): string | undefined {
  const m = /^network:\s*(\S+)\s*$/im.exec(yaml);
  if (!m) return undefined;
  const value = m[1]!.replace(/^["']|["']$/g, '').trim();
  return value || undefined;
}

export function extractCaseTask(yaml: string): string | undefined {
  const lines = yaml.split(/\r?\n/);
  const headIdx = lines.findIndex((l) => /^task:\s*/.test(l));
  if (headIdx < 0) return undefined;
  const head = lines[headIdx]!;
  const afterColon = head.replace(/^task:\s*/, '');
  const trimmed = afterColon.trim();

  // 行內寫法(非區塊指示符):直接用該行內容。
  if (trimmed && trimmed !== '|' && trimmed !== '>' && !/^[|>][+-]?\d*$/.test(trimmed)) {
    return trimmed;
  }

  // 區塊純量:收集後續「比 task: 更深縮排」的行,直到縮排回到同層或更淺(遇到下一個 key)。
  const body: string[] = [];
  for (let i = headIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') { body.push(''); continue; } // 保留空行
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break; // 回到頂層 key,區塊結束
    body.push(line);
  }
  // 去尾端空行
  while (body.length && body[body.length - 1] === '') body.pop();
  if (body.length === 0) return undefined;
  // 去共同縮排(以第一行非空的縮排為基準)。
  const first = body.find((l) => l.trim() !== '') ?? '';
  const baseIndent = first.length - first.trimStart().length;
  const dedented = body.map((l) => (l.length >= baseIndent ? l.slice(baseIndent) : l.trimStart()));
  const text = dedented.join('\n').trim();
  return text || undefined;
}

/**
 * 案例是否帶「結構化測項」(頂層 `items:` 區塊)—— 由結構化草擬或 Excel 匯入產生。
 * 有的話代表使用者有明確、可逐項判定的驗收標準,執行時「以測項為主」:
 * 走完所有測項即為完成,知識庫僅供輔助,不得逼代理延伸測試或推翻完成判定。
 */
export function caseHasItems(yaml: string): boolean {
  return /^items:\s*$/m.test(yaml);
}

/** 要求呼叫者為 admin(JWT cognito:groups 含 admins);否則丟 ForbiddenError → 403。 */
function requireTenantAdmin(claims: unknown): void {
  if (roleFromClaims(claims) === 'member') throw new ForbiddenError('需要租戶管理員以上的權限');
}

function requireAdmin(claims: unknown): void {
  if (!isAdmin(claims)) throw new ForbiddenError('需要管理員權限');
}

/** 租戶 id 允許的格式(用在改租戶;S3 前綴的一段,不能有斜線或空白)。 */
const TENANT_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;

/**
 * 這個動作的對象是不是「操作者自己」。
 * 成員 username 就是 email(建立時以 email 當 username),所以比對 email;
 * 另外也比對 cognito:username,避免 pool 設定改成非 email username 時誤判。
 */
function isSelf(claims: unknown, username: string): boolean {
  const c = (claims ?? {}) as Record<string, unknown>;
  const target = username.trim().toLowerCase();
  const email = String(c['email'] ?? '').trim().toLowerCase();
  const name = String(c['cognito:username'] ?? '').trim().toLowerCase();
  return target !== '' && (target === email || target === name);
}

/**
 * 租戶管理員只能動自己租戶裡、不是平台管理員的人。平台管理員不受限。
 * 對象不在自己租戶時回「找不到」(404 語意),不透露別的租戶有誰。
 * 回傳對象(平台管理員且查不到 getMember 時為 null)。
 */
async function guardMemberTarget(
  deps: ApiDeps,
  role: Role,
  tenantId: string,
  username: string,
): Promise<MemberRecord | null> {
  const ua = deps.userAdmin;
  if (!ua) return null;
  const target = ua.getMember
    ? await ua.getMember(username)
    : (await ua.listMembers()).find((m) => memberKey(m.username) === memberKey(username) || memberKey(m.email ?? '') === memberKey(username)) ?? null;
  if (role === 'platform-admin') return target;
  if (!target || target.tenantId !== tenantId) throw new MemberNotFoundError('找不到這個成員');
  if (target.admin) throw new ForbiddenError('租戶管理員不能管理平台管理員');
  return target;
}

class MemberNotFoundError extends Error {}

/** 成員清單附上角色與可用專案(依各自租戶的名單)。 */
async function withMemberAccess(
  deps: ApiDeps,
  members: MemberRecord[],
): Promise<Array<MemberRecord & { role: Role; apps: string[] | '*' }>> {
  const tenants = [...new Set(members.map((m) => m.tenantId).filter((t): t is string => !!t && TENANT_ID_RE.test(t)))];
  const files = new Map<string, Awaited<ReturnType<typeof readAccessFile>> | null>();
  await Promise.all(tenants.map(async (t) => {
    files.set(t, await readAccessFile(await deps.getTenantS3(t), deps.bucket, t).catch(() => null));
  }));
  return members.map((m) => {
    const r: Role = m.admin ? 'platform-admin' : m.tenantAdmin ? 'tenant-admin' : 'member';
    const entry = m.tenantId ? files.get(m.tenantId)?.members[memberAccessKey(m)] : undefined;
    return { ...m, role: r, apps: r !== 'member' || !entry ? '*' : entry.apps };
  });
}

/** apps 輸入:"*" = 全部;字串陣列 = 指定;未給 = undefined;其他 = invalid。 */
function parseAppsInput(v: unknown): string[] | '*' | undefined | 'invalid' {
  if (v === undefined || v === null) return undefined;
  if (v === '*') return '*';
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !APP_ID_RE.test(x)) || v.length > 500) return 'invalid';
  return v as string[];
}

/** 驗證新增成員輸入。email/password/tenantId 必填;密碼長度 >= 8(對齊 pool 政策)。 */
function validateCreateMember(body: unknown): CreateMemberInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const email = typeof b['email'] === 'string' ? b['email'].trim() : '';
  const password = typeof b['password'] === 'string' ? b['password'] : '';
  const tenantId = typeof b['tenantId'] === 'string' ? b['tenantId'].trim() : '';
  if (!email || !/.+@.+\..+/.test(email)) throw new BadRequestError('email 格式不正確');
  if (password.length < 8) throw new BadRequestError('密碼至少 8 碼');
  // tenantId:平台管理員必填(路由檢查格式);租戶管理員一律用自己的租戶,可不給。
  return { email, password, tenantId, admin: b['admin'] === true };
}

/**
 * 為有圖示的 App 附上限時 presigned GET URL(前端小截圖直顯,位元組不經 Lambda)。
 * 無 iconArtifactId 則原樣回傳;簽名失敗(如物件尚未上傳完成)不阻斷,略過 iconUrl。
 */
async function enrichAppIcon(
  s3: S3Client,
  bucket: string,
  tenantId: string,
  record: AppRecord,
): Promise<AppRecord & { iconUrl?: string }> {
  if (!record.iconArtifactId) return record;
  try {
    const key = artifactKey(tenantId, record.iconArtifactId, 'png');
    const url = await createDownloadUrl(s3, bucket, key);
    return { ...record, iconUrl: url };
  } catch {
    return record;
  }
}

/**
 * 為 emulator 報告的每個截圖 S3 key 附上 presigned GET URL,讓前端能直接顯示。
 * 非 emulator 報告(無 steps/navGraph)原樣回傳。截圖 key 欄位:steps[].screenshotKey /
 * steps[].annotatedKey / navGraph.nodes[].screenshotKey。
 */
/**
 * 為一組 step 物件的截圖 S3 key 附上 presigned GET URL(就地改寫)。
 * 供任務詳情(即時軌跡)與報告共用。key 欄位:screenshotKey / annotatedKey。
 */
async function enrichStepScreenshots(
  s3: S3Client,
  bucket: string,
  steps: Record<string, unknown>[],
): Promise<void> {
  const sign = async (key: unknown): Promise<string | undefined> =>
    typeof key === 'string' && key ? createDownloadUrl(s3, bucket, key) : undefined;
  // 平行簽名(原本序列 for...of,長任務數百步時會逐步拖慢回應;Promise.all 讓簽名時間
  // 只跟最慢的一次簽名有關,不會隨步數線性增長)。單一簽名失敗不應讓整批都掛掉,
  // 用 allSettled 容錯,失敗的那張圖就是沒有 URL(前端已處理缺圖的情況)。
  await Promise.all(
    steps.map(async (step) => {
      const [shotResult, annResult] = await Promise.allSettled([
        sign(step['screenshotKey']),
        sign(step['annotatedKey']),
      ]);
      if (shotResult.status === 'fulfilled' && shotResult.value) step['screenshotUrl'] = shotResult.value;
      if (annResult.status === 'fulfilled' && annResult.value) step['annotatedUrl'] = annResult.value;
    }),
  );
}

async function enrichReportScreenshots(
  s3: S3Client,
  bucket: string,
  report: unknown,
): Promise<unknown> {
  if (typeof report !== 'object' || report === null) return report;
  const r = report as Record<string, unknown>;
  const steps = Array.isArray(r['steps']) ? (r['steps'] as Record<string, unknown>[]) : null;
  if (!steps) return report; // 非 emulator 結構化報告,原樣回

  await enrichStepScreenshots(s3, bucket, steps);
  const sign = async (key: unknown): Promise<string | undefined> =>
    typeof key === 'string' && key ? createDownloadUrl(s3, bucket, key) : undefined;
  const nav = r['navGraph'] as { nodes?: Record<string, unknown>[] } | undefined;
  if (nav?.nodes) {
    for (const node of nav.nodes) {
      const shot = await sign(node['screenshotKey']);
      if (shot) node['screenshotUrl'] = shot;
    }
  }
  return report;
}

/**
 * 組結構化報告:job 快照(類型/模型/裝置)+ App + 案例 + 本次掛的知識庫(報告規格)。
 * 任何一份缺失都退化(舊任務可能沒有 genres 快照,就退回讀 App 目前的類型)。
 * 證據截圖與缺陷截圖附 presigned URL。
 */
async function buildReportForJob(
  deps: ApiDeps,
  s3: S3Client,
  tenantId: string,
  jobId: string,
  raw: Record<string, unknown>,
  opts: { sign?: boolean } = {},
): Promise<StructuredReport> {
  const job = await readJsonObject<EngineJob & { appId?: string; knowledgeBaseIds?: string[]; kbSnapshot?: EngineKb[]; caseVersion?: string; caseName?: string }>(
    s3,
    deps.bucket,
    `${tenantPrefix(tenantId)}jobs/${jobId}/job.json`,
  );
  const [app, testCase, kbs] = await Promise.all([
    job?.appId ? getApp(s3, deps.bucket, tenantId, job.appId).catch(() => null) : Promise.resolve(null),
    // 有版本號就讀「執行當時」的不可變版本(案例之後改過也不影響舊報告);舊任務退回讀目前的案例。
    job?.appId && job.caseId && job.caseId !== 'exploration'
      ? (job.caseVersion
          ? getCaseVersion(s3, deps.bucket, tenantId, job.appId, job.caseId, job.caseVersion)
              .then((v) => (v ? { id: v.caseId, name: v.name, yaml: v.yaml, version: v.version } : null))
              .catch(() => null)
          : getCase(s3, deps.bucket, tenantId, job.appId, job.caseId).catch(() => null))
      : Promise.resolve(null),
    // 優先用提交時的知識庫快照(自建 KB 之後被修改/封存也不影響舊報告);
    // 內建樣板以程式碼為真相源(快照只記 id/版本);舊任務無快照則讀目前的知識庫。
    Promise.all(
      job?.kbSnapshot?.length
        ? job.kbSnapshot.map((s) =>
            s.builtin ? getKnowledgeBase(deps.sharedS3, deps.bucket, s.id).catch(() => null) : Promise.resolve(s),
          )
        : (job?.knowledgeBaseIds ?? []).map((id) => getKnowledgeBase(deps.sharedS3, deps.bucket, id).catch(() => null)),
    ),
  ]);
  // Load the runner's slot-board-v1 capture manifest (best-effort; must not break report.json).
  const slotCaptureManifest = await readJsonObject<Record<string, unknown>>(
    s3, deps.bucket, `${tenantPrefix(tenantId)}jobs/${jobId}/spins/manifest.json`,
  ).catch(() => null);
  // 缺陷的人工覆寫:讀不到就當沒有(readOverrides 自己吞錯),報告退回純機器判定。
  const overrides = await readOverrides(s3, deps.bucket, tenantId, jobId);
  const structured = buildStructuredReport({
    raw: slotCaptureManifest ? { ...raw, slotCaptureManifest } : raw,
    job: job ?? null,
    app: app ?? null,
    testCase: testCase ?? null,
    kbs: kbs.filter((k): k is NonNullable<typeof k> => k !== null),
    ...(overrides.length ? { overrides } : {}),
  });
  const sign = async (key: string | undefined): Promise<string | undefined> => {
    if (!key) return undefined;
    try { return await createDownloadUrl(s3, deps.bucket, key); } catch { return undefined; }
  };
  const withUrls = async <T extends { screenshotKey?: string; annotatedKey?: string }>(o: T) => {
    const [shot, ann] = await Promise.all([sign(o.screenshotKey), sign(o.annotatedKey)]);
    const out = o as T & { screenshotUrl?: string; annotatedUrl?: string };
    if (shot) out.screenshotUrl = shot;
    if (ann) out.annotatedUrl = ann;
  };
  if (opts.sign !== false) {
    await Promise.all([...structured.evidence, ...structured.findings, ...structured.aiFailures].map(withUrls));
    if (structured.slotCapture) {
      // Presign up to 30 spin board/context URLs (manifest already persisted to S3; cap stays within Lambda limits).
      structured.slotCapture.spins = structured.slotCapture.spins.slice(0, 30);
      await Promise.all(structured.slotCapture.spins.map(async (spin) => {
        const [board, context] = await Promise.all([sign(spin.boardKey), sign(spin.contextKey)]);
        if (board) spin.boardUrl = board;
        if (context) spin.contextUrl = context;
      }));
    }
  }
  return structured;
}

/** 由結構化報告取出要快取的測試結論。 */
function verdictRecordOf(st: StructuredReport, raw: Record<string, unknown>): VerdictRecord {
  const must = st.acceptance.criteria.filter((c) => c.level === 'must' && c.result !== 'not_applicable');
  return {
    standard: st.acceptance.standard,
    verdict: st.overallStatus,
    reason: st.statusReason,
    must: { passed: must.filter((c) => c.result === 'pass').length, total: must.length },
    ...(typeof raw['generatedAt'] === 'string' ? { reportAt: raw['generatedAt'] } : {}),
    computedAt: new Date().toISOString(),
  };
}

/** 任務列表用:缺結論的終局任務,現算(報告引擎)並寫回 verdict.json。 */
function verdictOpts(deps: ApiDeps, s3: S3Client, tenantId: string) {
  return {
    verdictStandard: ACCEPTANCE_STANDARD_TAG,
    resolveVerdict: async (jobId: string, raw: Record<string, unknown>): Promise<VerdictRecord | null> => {
      const st = await buildReportForJob(deps, s3, tenantId, jobId, raw, { sign: false });
      const rec = verdictRecordOf(st, raw);
      await writeVerdict(s3, deps.bucket, tenantId, jobId, rec).catch((err) => console.warn('[verdict] write failed', jobId, err));
      return rec;
    },
  };
}

/** AI 洞察快取位置(與 report.json 同一 job 前綴)。 */
function insightsKey(tenantId: string, jobId: string, lang: GenLocale): string {
  return `${tenantPrefix(tenantId)}jobs/${jobId}/insights-${cacheSuffix(lang)}.json`;
}

/** 讀 S3 JSON 物件(不存在回 null)。 */
async function readJsonObject<T>(
  s3: S3Client,
  bucket: string,
  key: string,
): Promise<T | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const text = await res.Body?.transformToString();
    return text ? (JSON.parse(text) as T) : null;
  } catch (err) {
    if (err instanceof Error && (err.name === 'NoSuchKey' || err.name === 'NotFound')) {
      return null;
    }
    throw err;
  }
}

/** S3 物件是否存在。 */
async function objectExists(
  s3: S3Client,
  bucket: string,
  key: string,
): Promise<boolean> {
  try {
    await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (err) {
    if (err instanceof Error && (err.name === 'NoSuchKey' || err.name === 'NotFound')) {
      return false;
    }
    throw err;
  }
}

/**
 * 提交任務(Req 2.2 / 3):提交前校驗(App、案例存在)於任何執行花費前;
 * 建 job.json + 初始 running 狀態;送入分派佇列。
 */
async function handleSubmitTask(
  req: ApiRequest,
  deps: ApiDeps,
  tenantId: string,
  /** 送出者(記進 job.json,任務列表 / 詳情顯示「誰送出的」)。 */
  submitter?: { by: string; sub: string },
): Promise<ApiResponse> {
  const input = validateSubmit(req.body);
  // Windows EC2 主機:映像還沒建好就先擋(不然要等 engine 起機失敗才知道)。
  if (input.windowsHost === 'ec2' && !(deps.windowsEc2Available ? await deps.windowsEc2Available().catch(() => false) : false)) {
    return json(409, { error: 'Windows EC2 GPU 主機尚未啟用(管理員還沒建立主機映像),請先改用 GameLift Streams 主機', code: 'WINDOWS_EC2_UNAVAILABLE' });
  }
  const s3 = await deps.getTenantS3(tenantId);

  const adminCfg = deps.modelAdmin ? await deps.modelAdmin.readConfig() : null;
  // 模型可用性:在花任何錢之前擋下「選得到但叫不動」的模型。
  // 不擋的話會走完開機 → 裝 App → 第一次呼叫模型才失敗(job-mv4ogljf-t6izg9 就是這樣,
  // 花了真機時間與 2 分半,只換到一句 The provided model identifier is invalid)。
  for (const [seat, modelId] of [
    ['vlm', input.vlmModel],
    ['agent', input.agentModel],
    ['subagent', input.subagentModel],
  ] as const) {
    if (!modelId) continue;
    const entry = CATALOG.find((e) => e.modelId === modelId);
    // 管理員在「模型管理」明確把這個模型開放在這個座位 → 以管理員設定為準
    // (例:靜態目錄只讓 Nova Micro 坐子代理,但管理員開放它當控制遊戲)。
    const adminEnabled = adminCfg?.entries.some((e) => e.modelId === modelId && e.seats.includes(seat)) ?? false;
    if (entry) {
      if (!entry.seats.includes(seat) && !adminEnabled) {
        return json(400, { error: `${entry.displayName} 不能坐 ${seat} 座位` });
      }
      if (entry.unavailable) {
        return json(400, { error: `${entry.displayName} 目前無法使用:${entry.unavailable}` });
      }
      continue;
    }
    // 不在靜態目錄:可能是「模型管理」從 Bedrock 掃描啟用的新模型(如 Nova 2 Lite、GPT、Grok)。
    // 以掃描結果確認帳號真的叫得到,並檢查能力(vlm 要能看圖,agent/subagent 要能輸出文字)。
    const scanned = deps.modelAdmin ? (await deps.modelAdmin.scan()).find((m) => m.modelId === modelId) : undefined;
    if (!scanned) return json(400, { error: `${seat} 模型不在目錄中:${modelId}` });
    if (seat === 'vlm' ? !scanned.image : !scanned.text) {
      return json(400, { error: `${scanned.displayName} 不能坐 ${seat} 座位` });
    }
  }

  // 提交前存在性校驗(花費前失敗)
  const appOk = await objectExists(
    s3,
    deps.bucket,
    `${tenantPrefix(tenantId)}apps/${input.appId}.json`,
  );
  if (!appOk) return json(400, { error: `找不到 App: ${input.appId}` });

  // 案例版本:明指版本就用該版本;否則用「目前使用中」的版本(舊案例自動補建基準版本)。
  // 任務以該版本的不可變內容執行,job 記下版本號,之後案例再怎麼改都能溯源。
  // 手動建立快照:AI 不操作、不跑案例 —— 沒選案例就用一份內建的說明當任務目標。
  const manualSnap = !!input.snapshot?.manual;
  const prepareSnap = !!input.snapshot?.prepare;
  if (input.snapshot && !snapshotPlatformOf(input.backend)) {
    return json(400, { error: '這個執行環境沒有快照(只有 Android 容器、Windows 與 Web 有)' });
  }
  let caseVersion: string | null = null;
  let caseRecord: { version: string; name: string; yaml: string } | null = null;
  if (prepareSnap) {
    // AI 準備環境:內建流程,不用測試案例(有選也不用 —— 準備環境不是測試)。
    caseRecord = { version: '', name: 'AI 準備環境', yaml: PREPARE_CASE_YAML };
  } else if (manualSnap && !input.caseId) {
    caseRecord = {
      version: '',
      name: '手動建立快照',
      yaml: 'name: 手動建立快照\ntask: |\n  測試人員手動操作畫面(例如登入帳號、完成新手教學),完成後存成快照。AI 不要操作。\n',
    };
  } else {
    if (input.caseVersion) {
      caseVersion = input.caseVersion;
    } else {
      const head = await getCase(s3, deps.bucket, tenantId, input.appId, input.caseId);
      if (!head) return json(400, { error: `找不到測試案例: ${input.caseId}` });
      caseVersion = await ensureCaseVersion(s3, deps.bucket, tenantId, input.appId, input.caseId, head);
    }
    caseRecord = caseVersion
      ? await getCaseVersion(s3, deps.bucket, tenantId, input.appId, input.caseId, caseVersion)
      : null;
  }
  if (!caseRecord) {
    return json(400, { error: input.caseVersion ? `找不到案例版本: ${input.caseVersion}` : `找不到測試案例: ${input.caseId}` });
  }

  // 三角色模型校驗(Req 8/7):若使用者指定,各模型必須在對應 seat 的 Catalog 且可定價
  // (Fail Closed),否則在任何執行花費前拒絕。未指定則引擎用預設。
  const seatChecks: Array<[Seat, string | undefined, string]> = [
    ['vlm', input.vlmModel, 'VLM(分析畫面)'],
    ['agent', input.agentModel, 'Agent(控制遊戲)'],
    ['subagent', input.subagentModel, 'Subagent(子代理)'],
  ];
  // 提交任務的三個座位模型校驗(與下拉一致,並實際把關使用範圍):
  //  - 管理員:可選「所有查得到單價」的模型(與 all=1 下拉一致)。
  //  - 一般成員:只能選管理員在「模型管理」開放的清單(避免誤用昂貴模型);沒設定則退回靜態目錄。
  const submitAdmin = isAdmin(req.claims);
  const submitScan = submitAdmin && deps.modelAdmin ? await deps.modelAdmin.scan() : [];
  for (const [seat, modelId, label] of seatChecks) {
    if (!modelId) continue;
    if (!isPriceable(modelId)) {
      return json(400, { error: `${label} 模型查無單價(Fail Closed): ${modelId}` });
    }
    if (submitAdmin) {
      const known =
        modelId === 'uitars' ||
        CATALOG.some((m) => m.modelId === modelId) ||
        submitScan.some((m) => m.modelId === modelId);
      if (!known) {
        return json(400, { error: `${label} 模型不在可選清單: ${modelId}` });
      }
    } else {
      const allowed = await effectiveSeatModels(deps, seat);
      if (!allowed.find((m) => m.modelId === modelId)) {
        return json(400, { error: `${label} 模型未開放給一般成員,請洽管理員: ${modelId}` });
      }
    }
  }
  // UI-TARS 關閉時拒絕(否則 runner 會打一個不存在的 endpoint,每一步都只能等待)。
  if (input.vlmModel === 'uitars' && !(deps.uitars && (await uitarsAvailable(deps.uitars.ports)))) {
    return json(400, { error: 'UI-TARS 目前是關閉的(管理員可在「系統管理」開啟),請改選其他 VLM 模型' });
  }

  // 快照被測 App 的產物版本(供趨勢/flaky 判斷「有無被測變更」,Req 12.2)。
  const appRecord = await readJsonObject<{
    artifactId?: string;
    builds?: AppBuild[];
    version?: string;
    identifier?: string;
    genre?: string;
    secondaryGenres?: string[];
    platform?: string;
    defaultKnowledgeBaseIds?: string[];
  }>(
    s3,
    deps.bucket,
    `${tenantPrefix(tenantId)}apps/${input.appId}.json`,
  );

  // 類型快照(主類型 + 次要類型):報告引擎據此合併 GenreProfile;後續改 App 類型不影響舊報告。
  const genres = [appRecord?.genre, ...(appRecord?.secondaryGenres ?? [])].filter(
    (g, i, arr): g is string => typeof g === 'string' && g !== '' && arr.indexOf(g) === i,
  );

  // 解析知識庫:提交明選 ?? App 預設。寫進 job 快照供執行時讀取注入。
  const selectedKbIds =
    input.knowledgeBaseIds ?? appRecord?.defaultKnowledgeBaseIds ?? [];
  // 依 App 類型(主+次要)自動掛上對應的「內建類型知識庫」,讓 agent 更懂這款遊戲,
  // 也讓報告引擎套用對應的類型報告規格。內建 id 放最前(類型知識優先),與使用者明選項去重。
  // 讀所選知識庫:若某座是「由內建樣板 clone 出來的自建版本」,代表使用者要用自己的版本取代該樣板,
  // 就不再自動掛原樣板(避免同一份類型知識重複注入、或樣板規則蓋過客製)。
  const selectedRecords = (
    await Promise.all(selectedKbIds.map((id) => getKnowledgeBase(deps.sharedS3, deps.bucket, id).catch(() => null)))
  ).filter((k): k is NonNullable<typeof k> => k !== null);
  // 別的租戶自己的知識庫不能拿來用(id 被猜到也一樣)。平台管理員不受限。
  const submitAdminKb = isAdmin(req.claims);
  const foreignKb = selectedRecords.find((k) => !kbVisibleTo(k, tenantId, submitAdminKb));
  if (foreignKb) return json(400, { error: `找不到知識庫: ${foreignKb.id}` });
  const replacedBuiltins = new Set(
    selectedRecords.map((k) => k.clonedFrom?.id).filter((id): id is string => Boolean(id && isBuiltinKbId(id))),
  );
  const genreKbIds = genres
    .map((g) => genreBuiltinKbId(g))
    .filter((id): id is string => id !== null && !selectedKbIds.includes(id) && !replacedBuiltins.has(id));
  const resolvedKbIds = [...genreKbIds, ...selectedKbIds];
  // 知識庫快照(名稱/版本/修訂/Markdown/報告規格):報告依「執行當時」的知識庫計算,
  // 之後修改或封存知識庫不會改寫舊報告的判定。
  const kbSnapshot = (
    await Promise.all(resolvedKbIds.map((id) => getKnowledgeBase(deps.sharedS3, deps.bucket, id).catch(() => null)))
  )
    .filter((k): k is NonNullable<typeof k> => k !== null)
    .map((k) => ({
      id: k.id,
      name: k.name,
      ...(k.genre ? { genre: k.genre } : {}),
      ...(k.version ? { version: k.version } : {}),
      ...(typeof k.revision === 'number' ? { revision: k.revision } : {}),
      ...(k.builtin ? { builtin: true } : {}),
      // 內建樣板內容以程式碼為準(可由 id+version 重建),不必存 Markdown;自建則完整快照。
      ...(!k.builtin ? { markdown: k.markdown ?? '', ...(k.reportSpec ? { reportSpec: k.reportSpec } : {}) } : {}),
    }));
  // 選版本:提交時明選 buildId > App 目前使用中的版本。版本清單見 apps.ts 的 builds[]。
  // 舊 App 沒有 builds[](只有 artifactId),視為「一個版本」。
  const builds: AppBuild[] = appRecord?.builds?.length
    ? appRecord.builds
    : appRecord?.artifactId
      ? [{
        artifactId: appRecord.artifactId,
        label: appRecord.version ?? '',
        kind: appRecord.platform === 'ios' ? 'ipa' : appRecord.platform === 'windows' ? 'exe' : 'apk',
        uploadedAt: '',
      }]
      : [];
  let chosenBuild =
    (input.buildId ? builds.find((b) => b.artifactId === input.buildId) : undefined)
    ?? builds.find((b) => b.artifactId === appRecord?.artifactId);

  // 快照計畫:從哪一份還原、存到哪一份(見 snapshots.ts 的 planSnapshot)。
  // 選了快照就鎖定它的版本 —— 快照是用那個版本裝出來的,換版本等於在測另一個東西。
  let snapshotPlan: JobSnapshotPlan | undefined;
  const snapPlatform = snapshotPlatformOf(input.backend);
  if (snapPlatform) {
    const disp = input.display
      ?? (input.backend === 'emulator' ? { width: 1080, height: 1920 } : input.backend === 'windows' ? { width: 1920, height: 1080 } : { width: 1280, height: 800 });
    const webUrl = input.backend === 'web' ? webTargetUrl(caseRecord.yaml, appRecord?.identifier) : undefined;
    try {
      const records = input.snapshot?.id || input.snapshot?.use || input.snapshot?.save !== false
        ? await listSnapshotRecords(s3, deps.bucket, tenantId, input.appId)
        : [];
      const { plan, lockArtifact } = planSnapshot({
        tenantId,
        appId: input.appId,
        platform: snapPlatform,
        display: `${disp.width}x${disp.height}`,
        ...(chosenBuild?.artifactId ? { artifactVersion: chosenBuild.artifactId } : {}),
        ...(chosenBuild?.label ? { buildLabel: chosenBuild.label } : {}),
        ...(webUrl ? { url: webUrl } : {}),
        ...(input.androidVersion ? { androidVersion: input.androidVersion } : input.backend === 'emulator' ? { androidVersion: '15' } : {}),
        ...(input.snapshot ? { request: input.snapshot } : {}),
        records,
      });
      if (lockArtifact && lockArtifact !== chosenBuild?.artifactId) {
        const locked = builds.find((b) => b.artifactId === lockArtifact);
        if (!locked) return json(400, { error: '這份快照對應的版本已從版本清單移除,無法使用' });
        if (input.buildId && input.buildId !== lockArtifact) {
          return json(400, { error: `這份快照是用版本「${locked.label || lockArtifact}」建的,不能搭配其他版本` });
        }
        chosenBuild = locked;
        // 計畫裡的版本標籤要跟著換成鎖定後的那一版。
        if (plan.target?.record) plan.target.record['buildLabel'] = locked.label;
      }
      snapshotPlan = plan;
    } catch (err) {
      if (err instanceof SnapshotPlanError) return json(400, { error: err.message });
      throw err;
    }
  }
  const chosenArtifactId = chosenBuild?.artifactId ?? appRecord?.artifactId;
  // artifactVersion 就是產物 id:趨勢分析(trends.ts)以它分組做版本間回歸比較。
  const artifactVersion = chosenArtifactId ?? input.appId;
  // emulator/裝置後端需要被測產物的完整 S3 key + 案例任務描述(給 VLM 的目標)。
  // package(Android 包名)來自 App identifier,供 OBB 推送與自動啟動遊戲。
  // 檔名依版本的 kind 決定(先前一律硬編 app.apk,iOS 的 app.ipa 永遠選不到)。
  // Windows 遊戲可能是 game.exe 或 game.zip:給資料夾,由主機挑檔(host.ps1)。
  const jobArtifactKey = chosenArtifactId
    ? appRecord?.platform === 'windows'
      ? `${tenantPrefix(tenantId)}artifacts/${chosenArtifactId}/`
      : artifactKey(
        tenantId,
        chosenArtifactId,
        chosenBuild?.kind ?? (appRecord?.platform === 'ios' ? 'ipa' : 'apk'),
      )
    : undefined;
  const pkg = appRecord?.identifier;
  // 任務目標取自「本次使用的版本」內容(不是 head,避免提交瞬間被改)。
  const caseYamlText = caseRecord.yaml;
  let caseTask: string | undefined = extractCaseTask(caseYamlText);
  const caseNetwork: string | undefined = extractCaseNetwork(caseYamlText);
  // DOM 準備 / 檢查 / 禁止(dom:):解析一次快照進 job.json,runner 照做、報告照判。只支援網頁測試。
  const caseDom = parseDomSpec(caseYamlText ?? '');
  if (caseDom.errors.length) return json(400, { error: domSpecErrors(caseYamlText ?? '') });
  if (caseDom.items.length && input.backend !== 'web') {
    return json(400, { error: '測試腳本的 dom: 只支援網頁測試(要直接操作 DOM 元件);請移除 dom: 或改用網頁 App' });
  }
  // 「以測項為主」:結構化測項(items:)、分步驟的 task 或有驗收條件(assertions:)→ 標記 scripted,
  // 交給引擎 → runner 逐項判定、全部達成就結束,知識庫只用來看懂畫面(見 scriptedCase.ts)。
  const scripted = isScriptedCase(caseYamlText, caseTask);
  // 驗收條件逐條判定:task 只有一段文字時,把 assertions 接成後續的編號測項(runner 逐項確認)。
  // 以前只把 task 當成 1 個測項,驗收條件完全沒被檢查(job-mvn5ayh7:遊戲沒開、畫面全黑仍判 pass)。
  if (caseTask && caseYamlText && !/^items:\s*$/m.test(caseYamlText)) {
    caseTask = withAssertionItems(caseTask, parseCase(caseYamlText).assertions);
  }
  // exploration 任務且案例未指定 task 時,依 App 類型組出「自主探索目標」,
  // 讓探索有語意(走遍該類型關鍵畫面)而非泛用亂逛。
  if (!caseTask && input.category === 'exploration') {
    const goal = explorationGoalForGenre(appRecord?.genre);
    if (goal) caseTask = goal;
  }

  // 操作行為(控制方案):案例 YAML `controls:` 優先;沒寫則用 App 類型的建議(寫了空清單 = 不限定)。
  const caseControls = caseYamlText ? parseCaseControls(caseYamlText) : undefined;
  // 按鍵對應(keys:):網頁 / PC 遊戲每個鍵的用途,注入 AI 並限定只送這些鍵。
  const caseKeys = caseYamlText ? parseCaseKeys(caseYamlText) ?? [] : [];
  // 案例內文要求長按、controls 卻沒勾 → 補上 hold(以內文為準,避免 AI 被規定擋住做不到腳本要求的事)。
  // 沒寫 controls:網頁 / PC → 鍵盤 + 滑鼠;手機 → 依類型建議。
  let controlIds = reconcileControlsWithText(caseYamlText ?? '', caseControls ?? defaultControlsFor(appRecord?.genre, appRecord?.platform)).ids;
  // 寫了按鍵用途卻沒勾任何操作方式 → 視為鍵盤 + 滑鼠(否則按鍵對應不會傳給 AI)。
  if (controlIds.length === 0 && caseKeys.length > 0) controlIds = sanitizeControls(['keyboard', 'mouse']);
  const controls = controlIds.length > 0
    ? { ids: controlIds, source: caseControls ? ('case' as const) : ('genre' as const), ...(caseKeys.length ? { keys: caseKeys } : {}) }
    : undefined;

  // 每月預算(專案預算 / 租戶上限):用完了就擋;還有剩就把這次的單次預算壓到剩餘以內,
  // 執行端到單次預算時自動停止(budget_exceeded)。兩層都沒設 → 不讀花費、照常送出。
  let budgetNote: { capUsd: number; scope: 'app' | 'tenant'; requestedUsd: number | null } | undefined;
  {
    const [caps, appBudgets] = await Promise.all([
      readTenantCaps(deps.sharedS3, deps.bucket),
      readAppBudgets(s3, deps.bucket, tenantId),
    ]);
    const appBudget = appBudgets.apps[input.appId]?.monthlyUsd;
    const tenantCap = caps.tenants[tenantId]?.monthlyUsd;
    if (appBudget !== undefined || tenantCap !== undefined) {
      const { byApp, total } = commitByApp(await monthSpendRows(deps, tenantId, { fresh: true }));
      const d = decide(appBudget, tenantCap, byApp.get(input.appId) ?? { spentUsd: 0, reservedUsd: 0, runs: 0, running: 0 }, total);
      if (d.blocked) {
        const what = d.blocked.scope === 'app' ? '這個專案的本月預算' : '這個租戶的本月上限';
        return json(409, {
          error: `${what}已用完(US$${d.blocked.committedUsd.toFixed(2)} / US$${d.blocked.budgetUsd.toFixed(2)},含執行中測試保留的金額)。請租戶管理員調高預算,或等下個月。`,
          code: 'BUDGET_EXHAUSTED',
          scope: d.blocked.scope,
          budgetUsd: d.blocked.budgetUsd,
          committedUsd: d.blocked.committedUsd,
        });
      }
      if (d.capUsd !== undefined && (input.budgetUsd === undefined || input.budgetUsd > d.capUsd)) {
        budgetNote = { capUsd: d.capUsd, scope: d.capScope!, requestedUsd: input.budgetUsd ?? null };
        input.budgetUsd = d.capUsd;
      }
    }
  }
  const job = await createJob(
    s3,
    deps.bucket,
    tenantId,
    // 以解析後的知識庫 id(提交明選 ?? App 預設)覆蓋 input,快照進 job.json。
    { ...input, ...(resolvedKbIds.length > 0 ? { knowledgeBaseIds: resolvedKbIds } : {}) },
    artifactVersion,
    {
      ...(snapshotPlan ? { snapshotPlan } : {}),
      ...(jobArtifactKey ? { artifactKey: jobArtifactKey } : {}),
      ...(chosenBuild?.label ? { artifactLabel: chosenBuild.label } : {}),
      ...(caseTask ? { caseTask } : {}),
      // 弱網條件:案例宣告什麼就快照進 job.json,兩個後端讀同一份。
      ...(caseNetwork ? { network: caseNetwork } : {}),
      ...(caseDom.items.length ? { dom: caseDom.items } : {}),
      ...(pkg ? { package: pkg } : {}),
      ...(appRecord?.platform ? { platform: appRecord.platform } : {}),
      ...(genres.length > 0 ? { genres } : {}),
      ...(kbSnapshot.length > 0 ? { kbSnapshot } : {}),
      ...(controls ? { controls } : {}),
      ...(scripted ? { scripted: true } : {}),
      caseVersion: caseRecord.version,
      caseName: caseRecord.name,
      ...(submitter ? { submittedBy: submitter.by, submittedBySub: submitter.sub } : {}),
    },
  );
  // 知識庫引用索引(刪除防呆);失敗不擋提交。
  await addKbRefs(deps.sharedS3, deps.bucket, job.knowledgeBaseIds, { type: 'job', tenantId, jobId: job.jobId }).catch(() => {});
  // 手動建立快照:一開始就是接管模式,AI 不操作,等測試人員自己來。
  if (manualSnap) {
    await writeTakeoverState(s3, deps.bucket, tenantId, job.jobId, true, submitter?.by);
  }
  await writeStatus(s3, deps.bucket, tenantId, {
    jobId: job.jobId,
    state: 'running',
    updatedAt: new Date().toISOString(),
  });
  // seats:把使用者選的各角色模型傳給引擎(引擎會覆寫預設並解析單價 Fail Closed)。
  const seats: { agent?: string; vlm?: string; subagent?: string } = {
    ...(input.vlmModel ? { vlm: input.vlmModel } : {}),
    ...(input.agentModel ? { agent: input.agentModel } : {}),
    ...(input.subagentModel ? { subagent: input.subagentModel } : {}),
  };
  await deps.enqueueJob({
    tenantId,
    jobId: job.jobId,
    backend: input.backend,
    ...(input.vlmModel ? { vlmModel: input.vlmModel } : {}),
    ...(Object.keys(seats).length > 0 ? { seats } : {}),
    ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
    ...(input.budgetUsd !== undefined ? { budgetUsd: input.budgetUsd } : {}),
  });

  spendCache.delete(`${tenantId}/${taipeiMonth().month}`);
  return json(201, { jobId: job.jobId, locality: localityOf(input.backend), ...(budgetNote ? { budgetCapped: budgetNote } : {}) });
}

/** 每個任務的執行環境 + 資料費用(cost-plan / usage;舊任務以時間估算)。費用分析與預算共用。 */
async function jobExtraCosts(
  deps: ApiDeps,
  s3: S3Client,
  tenantId: string,
  tasks: Array<{ jobId: string }>,
): Promise<Map<string, { runtimeUsd: number; dataUsd: number }>> {
  const extra = new Map<string, { runtimeUsd: number; dataUsd: number }>();
  for (let i = 0; i < tasks.length; i += 16) {
    await Promise.all(tasks.slice(i, i + 16).map(async (t) => {
      const v = await loadJobCost(s3, deps.bucket, tenantId, t.jobId, { withStorage: false, deviceSessions: null }).catch(() => null);
      if (!v) return;
      const sum = (cats: string[]) => v.lines.filter((l) => cats.includes(l.category)).reduce((s, l) => s + l.usd, 0);
      extra.set(t.jobId, { runtimeUsd: sum(['runtime']), dataUsd: sum(['kb', 'network', 'requests']) });
    }));
  }
  return extra;
}

/**
 * 本月(台北時間)這個租戶的任務花費,逐筆(算法同費用分析)。
 * 執行中的任務另讀 job.json 的單次預算,用來保留「還可能再花的」。
 * 同一 Lambda 實例快取 60 秒:送出測試與預算頁都會用到,不必每次重算。
 */
const spendCache = new Map<string, { at: number; rows: SpendRow[] }>();
async function monthSpendRows(deps: ApiDeps, tenantId: string, opts: { fresh?: boolean } = {}): Promise<SpendRow[]> {
  const { startMs, dayOfMonth, month } = taipeiMonth();
  const key = `${tenantId}/${month}`;
  const hit = spendCache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < 60_000) return hit.rows;
  const s3 = await deps.getTenantS3(tenantId);
  const { items } = await listJobs(s3, deps.bucket, tenantId, verdictOpts(deps, s3, tenantId));
  const tasks = items.filter((t) => Date.parse(t.createdAt) >= startMs);
  const [sessions, extra] = await Promise.all([
    deps.listDeviceSessions ? deps.listDeviceSessions().catch(() => null) : Promise.resolve(null),
    jobExtraCosts(deps, s3, tenantId, tasks),
  ]);
  const daily = buildDailyCost(tasks, sessions, { days: dayOfMonth, extra });
  const running = new Set(tasks.filter((t) => t.state === 'running' || t.state === 'queued').map((t) => t.jobId));
  const runBudget = new Map<string, number>();
  await Promise.all([...running].map(async (jobId) => {
    const j = await readJsonObject<{ budgetUsd?: number }>(s3, deps.bucket, `${tenantPrefix(tenantId)}jobs/${jobId}/job.json`).catch(() => null);
    if (typeof j?.budgetUsd === 'number') runBudget.set(jobId, j.budgetUsd);
  }));
  const rows: SpendRow[] = (daily.tasks ?? [])
    .filter((r) => Date.parse(r.createdAt) >= startMs)
    .map((r) => ({
      appId: r.appId,
      totalUsd: r.totalUsd,
      running: running.has(r.jobId),
      ...(runBudget.has(r.jobId) ? { runBudgetUsd: runBudget.get(r.jobId)! } : {}),
    }));
  spendCache.set(key, { at: Date.now(), rows });
  return rows;
}

/** 預算頁的一個租戶:上限、本月已花 / 保留、各專案預算與花費。 */
async function tenantBudgetView(deps: ApiDeps, tenantId: string) {
  const s3 = await deps.getTenantS3(tenantId);
  const [caps, appBudgets, apps, rows] = await Promise.all([
    readTenantCaps(deps.sharedS3, deps.bucket),
    readAppBudgets(s3, deps.bucket, tenantId),
    listApps(s3, deps.bucket, tenantId),
    monthSpendRows(deps, tenantId),
  ]);
  const { byApp, total } = commitByApp(rows);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const empty = { spentUsd: 0, reservedUsd: 0, runs: 0, running: 0 };
  const ids = new Set([...apps.map((a) => a.id), ...Object.keys(appBudgets.apps), ...byApp.keys()]);
  const nameOf = new Map(apps.map((a) => [a.id, a.name]));
  const appRows = [...ids].map((id) => {
    const c = byApp.get(id) ?? empty;
    return {
      appId: id,
      name: nameOf.get(id) ?? id,
      exists: nameOf.has(id),
      budgetUsd: appBudgets.apps[id]?.monthlyUsd ?? null,
      spentUsd: r2(c.spentUsd),
      reservedUsd: r2(c.reservedUsd),
      runs: c.runs,
      running: c.running,
    };
  }).sort((a, b) => b.spentUsd - a.spentUsd || a.name.localeCompare(b.name));
  const allocated = appRows.reduce((s, a) => s + (a.budgetUsd ?? 0), 0);
  return {
    month: taipeiMonth().month,
    tenantId,
    capUsd: caps.tenants[tenantId]?.monthlyUsd ?? null,
    spentUsd: r2(total.spentUsd),
    reservedUsd: r2(total.reservedUsd),
    allocatedUsd: r2(allocated),
    runs: total.runs,
    apps: appRows,
  };
}

/**
 * 新建 / 複製知識庫的歸屬。平台管理員:body.scope = 'tenant' 時歸 body.tenantId(沒給 = 自己的租戶),
 * 其他(含沒給)= 平台共用。其他人:一律歸自己的租戶 —— 不能替全平台建知識庫。
 */
function kbOwnerFromBody(body: unknown, tenantId: string, admin: boolean): { scope: 'platform' | 'tenant'; tenantId?: string } {
  if (!admin) return { scope: 'tenant', tenantId };
  const b = (body ?? {}) as { scope?: unknown; tenantId?: unknown };
  if (b.scope === 'tenant') {
    const t = typeof b.tenantId === 'string' && TENANT_ID_RE.test(b.tenantId) ? b.tenantId : tenantId;
    return { scope: 'tenant', tenantId: t };
  }
  return { scope: 'platform' };
}

/**
 * 知識庫存取把關(平台共用 / 租戶自有)。
 * view:看得到(平台共用、內建、自己租戶的;平台管理員看全部)。看不到一律 404,不洩漏別的租戶有哪些知識庫。
 * edit:改得了(平台共用只有平台管理員;租戶的由那個租戶自己)。看得到但改不了 → 403。
 */
async function kbGuard(
  deps: ApiDeps,
  id: string,
  tenantId: string,
  admin: boolean,
  need: 'view' | 'edit',
): Promise<{ rec: KnowledgeBaseRecord } | { res: ApiResponse }> {
  const rec = await getKnowledgeBase(deps.sharedS3, deps.bucket, id);
  if (!rec || !kbVisibleTo(rec, tenantId, admin)) return { res: json(404, { error: '找不到知識庫' }) };
  if (need === 'edit' && !kbEditableBy(rec, tenantId, admin)) {
    // 內建維持原本的 400(前端與既有呼叫端依此判斷);平台共用但不是管理員 → 403。
    if (rec.builtin) return { res: json(400, { error: '內建知識庫為唯讀,不可修改;請先「複製為我的知識庫」再修改', code: 'KB_READ_ONLY' }) };
    return {
      res: json(403, {
        error: '這是平台共用的知識庫,只有平台管理員能修改;可以「複製為我的知識庫」後改自己的那份',
        code: 'KB_READ_ONLY',
      }),
    };
  }
  return { rec };
}

/**
 * 「交給 AI 準備環境」的內建流程。目標是「可以開始測的起點」,不是測試:
 * 遇到要帳號密碼的登入就停(AI 沒有帳號,也不該替使用者註冊);不買東西、不改設定。
 * 下載 / 更新要等完 —— 這正是準備環境最值錢的部分(PC 啟動器常要下載幾十 GB)。
 */
const PREPARE_CASE_YAML = `name: AI 準備環境
task: |
  目標:把遊戲準備到「可以開始測試」的狀態,完成後系統會自動存成快照。這不是測試,不需要判斷遊戲好不好。
  1. 開啟遊戲(或啟動器),等它啟動完成
  2. 若需要下載或更新遊戲資源,等下載 / 更新完成;下載中只用 wait,不要點「暫停 / 停止 / 取消」
  3. 關閉公告、活動彈窗、評分邀請;需要同意的使用條款或隱私權政策按同意;系統權限詢問按允許
  4. 開場動畫可以等它播完或按跳過;新手教學只做到能自由操作為止
  5. 到達主選單、大廳、世界地圖或可以開始遊戲的畫面就算完成。若出現要輸入帳號密碼的登入畫面,停在那裡也算完成(不要註冊、不要用第三方帳號登入)
  6. 宣告完成前,畫面必須是「靜止」的:沒有動畫在播(歡迎獎勵、金幣飛舞、煙火、轉場)、沒有彈窗或公告蓋在上面。還在播就先 wait 等它結束,或按畫面上的關閉 / 領取 / 繼續;連續兩張畫面都一樣、沒有東西在動,才算完成 —— 系統會用最後那張畫面當快照的截圖
  規則:不要購買、不要儲值、不要改遊戲設定、不要刪除任何東西。
assertions:
  - 遊戲已啟動,下載 / 更新已完成
  - 停在主選單、大廳或登入畫面,沒有未關閉的彈窗
  - 最後的畫面是靜止的,沒有動畫或特效正在播放
`;

/**
 * 快照清單附上截圖(限時 presigned URL),並替還沒有摘要的快照補上 AI 摘要。
 * 一次最多補 3 份、每份最多等 12 秒(API Gateway 29 秒上限);沒補到的下次打開再補。
 * 摘要失敗不影響清單(只是少一段文字)。
 */
async function withSnapshotShots(
  deps: ApiDeps,
  s3: S3Client,
  tenantId: string,
  appId: string,
  items: SnapshotRecord[],
): Promise<Array<SnapshotRecord & { shotUrl?: string }>> {
  const prefix = `${tenantPrefix(tenantId)}apps/${appId}/`;
  const okKey = (k?: string): k is string => typeof k === 'string' && k.startsWith(prefix) && !k.includes('..');
  const todo = deps.summarizeShot ? items.filter((s) => okKey(s.shotKey) && !s.summary).slice(0, 3) : [];
  const summarized = new Map<string, SnapshotRecord>();
  await Promise.all(todo.map(async (s) => {
    try {
      const r = await s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: s.shotKey! }));
      const bytes = await (r.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
      const sum = await Promise.race([
        deps.summarizeShot!(bytes),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000)),
      ]);
      if (!sum) return;
      const next = await saveSnapshotSummary(s3, deps.bucket, tenantId, appId, s.id, sum);
      if (next) summarized.set(s.id, next);
    } catch { /* 少一段摘要,不影響清單 */ }
  }));
  return Promise.all(items.map(async (s) => {
    const rec = summarized.get(s.id) ?? s;
    if (!okKey(rec.shotKey)) return rec;
    const shotUrl = await createDownloadUrl(s3, deps.bucket, rec.shotKey, 3600).catch(() => undefined);
    return shotUrl ? { ...rec, shotUrl } : rec;
  }));
}

/** 回傳清單、要依專案名單過濾的路由(只對被限定專案的成員)。 */
const LIST_ROUTES = new Set(['GET /apps', 'GET /tasks', 'GET /reports', 'GET /cases', 'GET /cases/overview']);

function itemAppId(route: string, x: unknown): string | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  const v = route === 'GET /apps' ? o['id'] : (o['appId'] ?? o['app']);
  return typeof v === 'string' ? v : undefined;
}

function filterListBody(route: string, body: unknown, a: Access): unknown {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { items?: unknown }).items)) return body;
  const b = body as { items: unknown[] };
  return { ...b, items: b.items.filter((x) => canSeeApp(a, itemAppId(route, x))) };
}

/**
 * 被限定專案的成員:請求碰到的專案(路徑 / query / body,或任務所屬的專案)不在名單 → 擋下。
 * 回 404 而不是 403:不讓人用猜 id 的方式確認別的部門有哪些遊戲。
 */
async function guardProjectAccess(
  req: ApiRequest,
  deps: ApiDeps,
  tenantId: string,
  getAccess: () => Promise<Access>,
): Promise<ApiResponse | null> {
  const ids = appIdsInRequest(req);
  const jobId = jobIdInPath(req.path);
  // 沒碰到任何專案或任務的請求(/me、/users、/models…)不用讀名單。
  if (ids.length === 0 && !(jobId && isValidJobId(jobId))) return null;
  const a = await getAccess();
  if (a.allApps) return null;
  const notFound = json(404, { error: '找不到這個專案,或你沒有這個專案的權限' });
  for (const id of ids) if (!canSeeApp(a, id)) return notFound;
  if (jobId && isValidJobId(jobId)) {
    const s3 = await deps.getTenantS3(tenantId);
    const appId = await readJsonObject<{ appId?: string }>(s3, deps.bucket, `${tenantPrefix(tenantId)}jobs/${jobId}/job.json`)
      .then((j) => j?.appId)
      .catch(() => undefined);
    if (!canSeeApp(a, appId)) return notFound;
  }
  return null;
}

/**
 * 執行中資源 → 畫面資料:對每個所屬任務讀一次 status.json(套用失聯判定),再交給 classify。
 * 只讀呼叫者看得到的任務(自己租戶;管理員則全部)。讀不到狀態 → null(影響顯示「無法判斷」)。
 */
async function viewResources(
  deps: ApiDeps,
  caller: { tenantId: string; admin: boolean },
  items: RunningResource[],
): Promise<ResourceView[]> {
  const now = Date.now();
  const states = new Map<string, string | null>();
  const keyOf = (r: RunningResource) => `${r.tenantId}/${r.jobId}`;
  const wanted = new Map<string, RunningResource>();
  for (const r of items) {
    if (!r.jobId || !r.tenantId || !isValidJobId(r.jobId)) continue;
    if (!caller.admin && r.tenantId !== caller.tenantId) continue;
    wanted.set(keyOf(r), r);
  }
  await Promise.all(
    [...wanted.entries()].map(async ([k, r]) => {
      try {
        const s3 = await deps.getTenantS3(r.tenantId!);
        const st = await readStatus(s3, deps.bucket, r.tenantId!, r.jobId!);
        states.set(k, st ? effectiveState(st.status, now).state : null);
      } catch {
        states.set(k, null);
      }
    }),
  );
  return items.map((r) => classify(r, caller, states.get(keyOf(r)), now));
}

/**
 * 取消任務(Req 3.3):協作式取消 —— 寫 cancel.json 旗標,並把 status 落 cancelled
 * (若尚未終態)。真正的停止由執行端輪詢旗標優雅完成。
 */
async function handleCancelTask(
  deps: ApiDeps,
  tenantId: string,
  jobId: string,
): Promise<ApiResponse> {
  if (!isValidJobId(jobId)) return json(400, { error: 'jobId 格式不正確' });
  const s3 = await deps.getTenantS3(tenantId);
  const existing = await readStatus(s3, deps.bucket, tenantId, jobId);
  if (!existing) return json(404, { error: '找不到任務' });

  await writeCancelFlag(s3, deps.bucket, tenantId, jobId);
  // 只有在仍 running 時落 cancelled;若已有真實終態,終態吸收會保留它(Req 3.4)。
  // 保留 runner 寫的其他欄位(步數、開機進度、腳本打勾進度),停止後畫面上的進度不會消失。
  const finalState = await writeStatus(s3, deps.bucket, tenantId, {
    ...existing.status,
    jobId,
    state: 'cancelled',
    message: '使用者已停止測試',
    updatedAt: new Date().toISOString(),
  });
  return json(200, { jobId, state: finalState });
}

/** 清洗前端送來的結構化驗收標準(容錯:型別不符的欄位略過,只留有內容的項目)。 */
function parseAcceptance(raw: unknown): DraftAcceptanceItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: DraftAcceptanceItem[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    const category = typeof o['category'] === 'string' ? o['category'].trim() : '';
    const module = typeof o['module'] === 'string' ? o['module'].trim() : '';
    const purpose = typeof o['purpose'] === 'string' ? o['purpose'].trim() : '';
    const expected = typeof o['expected'] === 'string' ? o['expected'].trim() : '';
    const expectedImage = typeof o['expectedImage'] === 'string' ? o['expectedImage'].trim() : '';
    let steps: string[] = [];
    if (Array.isArray(o['steps'])) {
      steps = (o['steps'] as unknown[]).filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean);
    } else if (typeof o['steps'] === 'string') {
      steps = (o['steps'] as string).split('\n').map((s) => s.trim()).filter(Boolean);
    }
    if (!purpose && !expected && steps.length === 0 && !module && !category) continue;
    items.push({
      ...(category ? { category } : {}),
      ...(module ? { module } : {}),
      purpose,
      steps,
      expected,
      ...(expectedImage ? { expectedImage } : {}),
    });
  }
  return items.length > 0 ? items : undefined;
}

function parseDraftBody(
  body: unknown,
): { description: string; appId: string; baseYaml?: string; model?: string; acceptance?: DraftAcceptanceItem[]; note?: string } {
  if (typeof body !== 'object' || body === null) {
    throw new BadRequestError('請求主體必須是物件');
  }
  const b = body as Record<string, unknown>;
  const description = b['description'];
  const appId = b['appId'];
  const baseYaml = b['baseYaml'];
  const model = b['model'];
  const note = b['note'];
  const acceptance = parseAcceptance(b['acceptance']);
  const hasBase = typeof baseYaml === 'string' && baseYaml.trim() !== '';
  // 編修模式(有 baseYaml)或有結構化驗收標準時可不帶 description;純文字產生模式 description 必填。
  if (!hasBase && !acceptance && (typeof description !== 'string' || description.trim() === '')) {
    throw new BadRequestError('description 為必填');
  }
  return {
    description: typeof description === 'string' ? description.trim() : '',
    appId: typeof appId === 'string' ? appId : '',
    ...(hasBase ? { baseYaml: (baseYaml as string).trim() } : {}),
    ...(typeof model === 'string' && model.trim() !== '' ? { model: model.trim() } : {}),
    ...(acceptance ? { acceptance } : {}),
    ...(typeof note === 'string' && note.trim() !== '' ? { note: note } : {}),
  };
}

function parseUploadBody(body: unknown): { artifactId: string; kind: ArtifactKind } {
  if (typeof body !== 'object' || body === null) {
    throw new BadRequestError('請求主體必須是物件');
  }
  const b = body as Record<string, unknown>;
  const kind = b['kind'];
  if (typeof kind !== 'string' || !ARTIFACT_KINDS.includes(kind as ArtifactKind)) {
    throw new BadRequestError(`kind 必須是 ${ARTIFACT_KINDS.join('/')} 之一`);
  }
  // artifactId 由客戶端提供或伺服器生成;此處生成以避免碰撞。
  const artifactId =
    typeof b['artifactId'] === 'string' && b['artifactId'].length > 0
      ? b['artifactId']
      : `art-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return { artifactId, kind: kind as ArtifactKind };
}
