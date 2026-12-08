import { ECSClient, RunTaskCommand } from '@aws-sdk/client-ecs';
import { costTagsAsEcs } from './costTags.js';

/**
 * WebHost —— engine Lambda 用它啟動「網頁探索」Fargate task(headless Chromium)。
 *
 * 為何走 Fargate(不在 engine Lambda 內跑瀏覽器):headless Chromium 需數百 MB 記憶體、
 * 且一輪 screenshot→VLM→click 迴圈可能跑數分鐘,engine Lambda 512MB/5 分撐不住。
 * 故與 Device Farm 真機同架構:engine 只 RunTask 起 task,把 S3 位置/起始網址/VLM/目標以
 * 環境變數注入,立即返回(不 block);終態由 task 內的 webExplorationRunner 寫回 S3。
 */
const DATA_REGION = process.env.AWS_REGION ?? 'us-west-2';

// CDK 注入:Fargate 執行所需(與 Device Farm 共用 cluster,但各自的 task def / container)。
const ECS_CLUSTER = process.env.WEB_ECS_CLUSTER ?? '';
const ECS_TASK_DEF = process.env.WEB_ECS_TASK_DEF ?? '';
const ECS_SUBNETS = (process.env.WEB_ECS_SUBNETS ?? '').split(',').filter(Boolean);
const ECS_SECURITY_GROUP = process.env.WEB_ECS_SG ?? '';
const ECS_CONTAINER_NAME = process.env.WEB_ECS_CONTAINER ?? 'web-runner';
// UI-TARS SageMaker endpoint(CDK 注入);使用者選 vlmModel='uitars' 時傳給 runner 做定位。
const UITARS_ENDPOINT = process.env.UITARS_ENDPOINT ?? '';

const ecs = new ECSClient({ region: DATA_REGION });

export interface WebRunParams {
  tenantId: string;
  jobId: string;
  appId: string;
  bucket: string;
  prefix: string; // tenants/<t>/jobs/<jobId>
  url: string; // 起始網址(engine 已從 case/app 解析)
  vlmModel?: string;
  /** 決策 Agent 模型(agent seat);runner 每步規劃目標。空 = 不啟用,退回單一 VLM 席位。 */
  agentModel?: string;
  /** 輔助 Agent 模型(subagent seat);runner 每步核對效果、核對完成宣告。空 = 不啟用。 */
  subagentModel?: string;
  caseTask?: string;
  /** 步數上限;未給代表無上限。 */
  maxSteps?: number;
  /**
   * 弱網條件(案例宣告,例 'latency=1000,down=400')。
   * engine 不解析語意,原字串交給 runner 的 parseNetworkCondition;未給 = 不施加。
   */
  network?: string;
  /** 瀏覽器引擎(firefox / webkit);沒給 = chromium。 */
  browser?: 'firefox' | 'webkit';
}

export interface WebRunResult {
  ecsTaskArn: string;
}

/** 啟動網頁探索 Fargate task(不 block)。終態由 runner 寫回 S3。 */
export async function startWebRun(params: WebRunParams): Promise<WebRunResult> {
  if (!ECS_CLUSTER || !ECS_TASK_DEF || ECS_SUBNETS.length === 0) {
    throw new Error(
      'Web 執行環境未配置(需 WEB_ECS_CLUSTER / WEB_ECS_TASK_DEF / WEB_ECS_SUBNETS)',
    );
  }

  const env: Array<{ name: string; value: string }> = [
    { name: 'PA_URL', value: params.url },
    { name: 'PA_JOB', value: params.jobId },
    { name: 'PA_TENANT', value: params.tenantId },
    { name: 'PA_APP', value: params.appId },
    { name: 'PA_BUCKET', value: params.bucket },
    { name: 'PA_PREFIX', value: params.prefix },
    { name: 'PA_DATA_REGION', value: DATA_REGION },
    { name: 'PA_VLM', value: params.vlmModel ?? '' },
    // 三個 Agent 協作(與 Device Farm runner 同一套 agentTeam):決策與輔助席位的模型。
    // 留空 = runner 不啟用該席位,退回「單一 VLM 同時判座標+決策」的舊行為。
    { name: 'PA_AGENT_MODEL', value: params.agentModel ?? '' },
    { name: 'PA_SUBAGENT_MODEL', value: params.subagentModel ?? '' },
    { name: 'PA_TASK', value: params.caseTask ?? '' },
    // 使用者選 UI-TARS 定位:把 endpoint 名傳給 runner(需 endpoint 已 InService)。
    ...(params.vlmModel === 'uitars' && UITARS_ENDPOINT
      ? [{ name: 'PA_UITARS_ENDPOINT', value: UITARS_ENDPOINT }]
      : []),
    // 步數上限:僅在使用者設了有限值時注入;不設 = runner 端無上限。
    ...(params.maxSteps && params.maxSteps > 0
      ? [{ name: 'PA_MAXSTEPS', value: String(params.maxSteps) }]
      : []),
    // 弱網條件:只在案例真的宣告時注入。空字串與未注入對 runner 同義(不施加),
    // 但不注入可以讓「沒要求」與「要求了但被擋掉」在 task 定義上看得出差別。
    ...(params.network ? [{ name: 'PA_NETWORK', value: params.network }] : []),
    // 瀏覽器引擎:沒給 = runner 預設 chromium。
    ...(params.browser ? [{ name: 'PA_BROWSER', value: params.browser }] : []),
  ];

  const runResp = await ecs.send(
    new RunTaskCommand({
      cluster: ECS_CLUSTER,
      taskDefinition: ECS_TASK_DEF,
      launchType: 'FARGATE',
      count: 1,
      networkConfiguration: {
        awsvpcConfiguration: {
          subnets: ECS_SUBNETS,
          // private 子網經 NAT 出網(連目標網站 + Bedrock/S3/ECR);不要公網 IP,
          // 走 IGW 的流量會被 VPC Block Public Access 擋掉(見 execution-stack.ts 的 VPC 註解)。
          assignPublicIp: 'DISABLED',
          ...(ECS_SECURITY_GROUP ? { securityGroups: [ECS_SECURITY_GROUP] } : {}),
        },
      },
      overrides: {
        containerOverrides: [{ name: ECS_CONTAINER_NAME, environment: env }],
      },
      // 成本分攤標籤:讓執行期 Fargate task 也能在 Cost Explorer 依同一組標籤歸屬。
      ...(costTagsAsEcs().length > 0 ? { tags: costTagsAsEcs() } : {}),
    }),
  );
  const ecsTaskArn = runResp.tasks?.[0]?.taskArn;
  if (!ecsTaskArn) {
    const reason = runResp.failures?.[0]?.reason ?? '未知';
    throw new Error(`啟動網頁探索 task 失敗: ${reason}`);
  }
  return { ecsTaskArn };
}
