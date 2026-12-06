import {
  EC2Client,
  RunInstancesCommand,
  DescribeInstancesCommand,
  type _InstanceType,
} from '@aws-sdk/client-ec2';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { costTagsAsEc2 } from './costTags.js';
import { HOST_LIFECYCLE_PER_JOB, HOST_LIFECYCLE_TAG } from './emulatorHost.js';
import { buildEnv, normalizeDisplay, type WindowsRunSpec } from './windowsHost.js';
import { WINDOWS_EC2_TIERS, normalizeWindowsEc2, type WindowsEc2Tier } from '../api/windowsEc2Options.js';

/**
 * Windows(EC2 GPU 主機)—— 與 GameLift Streams 並存的第二種 Windows 執行環境。
 *
 * 為什麼需要:GameLift Streams 的主機磁碟大小固定(實測 C: 只剩約 12 GB),啟動器型的遊戲
 * (例:新楓之谷裝的是 16 MB 的遊戲管理器,之後再下載 76 GB)根本放不下,而且沒有任何可調的設定。
 * 這裡每個任務起一台 EC2 GPU 主機,磁碟與 GPU 等級由使用者在送出時選。
 *
 * 主機上的流程與 GameLift 版完全相同:映像(worker/windows-host/ec2/build-ami.mjs)裡有同一份
 * 工具套件與 host.ps1,player 帳號自動登入後由 boot.ps1 帶入環境變數執行。
 * 任務設定放在 userdata 的 PowerShell 註解(PA_ENV:<base64 JSON>),boot.ps1 從 IMDS 讀。
 * 結束 = 主機自己關機,RunInstances 帶 InstanceInitiatedShutdownBehavior=terminate → 實例與 EBS 一起刪。
 * 保險:userdata 開機就排一個「最長時數 + 15 分鐘」的關機,boot.ps1 沒跑起來也不會一直計費。
 */
const REGION = process.env.AWS_REGION ?? 'us-west-2';
const PROFILE_ARN = process.env.WINDOWS_EC2_PROFILE_ARN ?? '';
const SG_ID = process.env.WINDOWS_EC2_SG_ID ?? '';
const AMI_PARAM = process.env.WINDOWS_EC2_AMI_PARAM ?? '';
const SUBNET_IDS = [...new Set([process.env.DEVICE_SUBNET_ID ?? '', ...(process.env.DEVICE_SUBNET_IDS ?? '').split(',')].map((s) => s.trim()).filter(Boolean))];

const ec2 = new EC2Client({ region: REGION });

/** 這個環境能不能用(映像建好了嗎)。API 送出時與 engine 都會問。 */
export async function windowsEc2Ami(): Promise<string | null> {
  if (!AMI_PARAM) return null;
  try {
    const r = await new SSMClient({ region: REGION }).send(new GetParameterCommand({ Name: AMI_PARAM }));
    const v = r.Parameter?.Value?.trim() ?? '';
    return /^ami-[0-9a-f]{8,}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export interface WindowsEc2RunSpec extends WindowsRunSpec {
  tier?: WindowsEc2Tier;
  diskGb?: number;
}

const CAPACITY_ERRORS = ['InsufficientInstanceCapacity', 'InsufficientHostCapacity', 'Unsupported', 'VcpuLimitExceeded'];

/** userdata:任務設定(註解)+ 保險關機。boot.ps1 從 IMDS 讀這段文字取出 PA_ENV。 */
export function buildUserData(env: Record<string, string>, ttlSeconds: number): string {
  const b64 = Buffer.from(JSON.stringify(env), 'utf8').toString('base64');
  return [
    '<powershell>',
    `# PA_ENV:${b64}`,
    // 保險關機(shutdown /t 上限約 10 年;這裡最多 72 小時 + 15 分鐘)。boot.ps1 收尾時會先 /a 取消再關。
    `shutdown.exe /s /t ${Math.max(600, Math.round(ttlSeconds))} /f /d p:0:0 /c "playagent ttl"`,
    '</powershell>',
  ].join('\r\n');
}

export async function startWindowsEc2Run(spec: WindowsEc2RunSpec, dataRegion: string): Promise<{
  instanceId: string;
  instanceType: string;
  diskGb: number;
  minutes: number;
  display: { width: number; height: number };
}> {
  if (!PROFILE_ARN || !SG_ID || SUBNET_IDS.length === 0) {
    throw new Error('Windows EC2 主機環境未配置(需 WINDOWS_EC2_PROFILE_ARN / WINDOWS_EC2_SG_ID / DEVICE_SUBNET_IDS)');
  }
  const ami = await windowsEc2Ami();
  if (!ami) throw new Error('Windows EC2 主機的映像還沒建立;請管理員先執行 worker/windows-host/ec2/build-ami.mjs');
  const { tier, diskGb } = normalizeWindowsEc2({ tier: spec.tier, diskGb: spec.diskGb });
  const display = normalizeDisplay(spec.display);
  const minutes = Math.max(10, Math.min(72 * 60, Math.round(spec.maxMinutes ?? 60)));
  const ttlSeconds = (minutes + 15) * 60;

  // 防重複起機(durable 重試):同一個任務已經有主機在開機或執行中就沿用。
  const existing = await ec2.send(new DescribeInstancesCommand({
    Filters: [{ Name: 'tag:playagent:jobId', Values: [spec.jobId] }, { Name: 'instance-state-name', Values: ['pending', 'running'] }],
  }));
  const ex = existing.Reservations?.flatMap((r) => r.Instances ?? [])[0];
  if (ex?.InstanceId) return { instanceId: ex.InstanceId, instanceType: ex.InstanceType ?? '', diskGb, minutes, display };

  const env = {
    ...buildEnv(spec, dataRegion),
    PA_DISPLAY_W: String(display.width),
    PA_DISPLAY_H: String(display.height),
    // runner 在主機被保險關機前 5 分鐘自己收尾寫報告。
    PA_DEADLINE_MS: String(Date.now() + (minutes * 60 - 300) * 1000),
    PA_HOST_KIND: 'ec2',
  };
  const userData = Buffer.from(buildUserData(env, ttlSeconds), 'utf8').toString('base64');
  const tags = [
    { Key: 'Name', Value: `playagent-win-${spec.jobId}` },
    { Key: HOST_LIFECYCLE_TAG, Value: HOST_LIFECYCLE_PER_JOB },
    { Key: 'playagent:jobId', Value: spec.jobId },
    { Key: 'playagent:tenantId', Value: spec.tenantId },
    { Key: 'playagent:kind', Value: 'windows-ec2' },
    ...costTagsAsEc2(),
  ];
  const candidates = WINDOWS_EC2_TIERS[tier].instanceTypes;
  const errors: string[] = [];
  // 機型 × 子網(= AZ)都回落:GPU 機型常常某個 AZ 沒貨而另一個有(同 emulatorHost 的實測)。
  for (let si = 0; si < SUBNET_IDS.length; si++) {
    for (const instanceType of candidates) {
      try {
        const res = await ec2.send(new RunInstancesCommand({
          ImageId: ami,
          InstanceType: instanceType as _InstanceType,
          MinCount: 1,
          MaxCount: 1,
          SubnetId: SUBNET_IDS[si],
          SecurityGroupIds: [SG_ID],
          IamInstanceProfile: { Arn: PROFILE_ARN },
          UserData: userData,
          InstanceInitiatedShutdownBehavior: 'terminate',
          MetadataOptions: { HttpTokens: 'required', HttpEndpoint: 'enabled' },
          ClientToken: `${spec.jobId}-${instanceType}-s${si}-${Math.floor(Date.now() / 3_600_000)}`.slice(0, 64),
          BlockDeviceMappings: [{
            DeviceName: '/dev/sda1',
            // 大磁碟多半是要裝大遊戲:吞吐量拉到 250 MB/s(gp3 預設 125),安裝與快照打包快一倍。
            Ebs: { VolumeSize: diskGb, VolumeType: 'gp3', DeleteOnTermination: true, ...(diskGb >= 150 ? { Throughput: 250, Iops: 4000 } : {}) },
          }],
          TagSpecifications: [
            { ResourceType: 'instance', Tags: tags },
            { ResourceType: 'volume', Tags: tags.filter((t) => t.Key !== 'playagent:tenantId') },
          ],
        }));
        const instanceId = res.Instances?.[0]?.InstanceId;
        if (!instanceId) throw new Error('RunInstances 未回傳 instanceId');
        return { instanceId, instanceType, diskGb, minutes, display };
      } catch (err) {
        const name = (err as { name?: string } | null)?.name ?? '';
        if (!CAPACITY_ERRORS.includes(name)) throw err;
        errors.push(`${instanceType}@${SUBNET_IDS[si]}:${name}`);
      }
    }
  }
  throw new Error(`Windows EC2 主機:${candidates.length} 個機型 × ${SUBNET_IDS.length} 個可用區都沒有容量(${errors.join('; ')}),請稍後再試或改選其他等級`);
}
