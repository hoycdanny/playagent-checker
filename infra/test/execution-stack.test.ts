import { describe, expect, test } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { FoundationStack } from '../lib/foundation-stack.js';
import {
  ExecutionStack,
  HOST_LIFECYCLE_TAG,
  HOST_LIFECYCLE_PER_JOB,
} from '../lib/execution-stack.js';

const env = { account: '111111111111', region: 'us-east-2' };

/**
 * 同一組參數只 synth 一次。每次 synth 都含 Lambda esbuild bundling(約 3 秒、吃滿 CPU),
 * 這個檔案十幾個測試各自重 synth,就是 test:infra 偶發「全部通過但 exit 1」
 * (vitest worker RPC `onTaskUpdate` 逾時)的主要負載來源之一。Template 的斷言只讀不寫,共用安全。
 */
const synthCache = new Map<string, Template>();
function synthExecution(runnerImageTag?: string, useExistingRunnerRepos = false) {
  const key = `${runnerImageTag ?? ''}|${useExistingRunnerRepos}`;
  const hit = synthCache.get(key);
  if (hit) return hit;
  const t = synthExecutionUncached(runnerImageTag, useExistingRunnerRepos);
  synthCache.set(key, t);
  return t;
}

function synthExecutionUncached(runnerImageTag?: string, useExistingRunnerRepos = false) {
  const app = new App();
  const foundation = new FoundationStack(app, 'F', { env });
  const execution = new ExecutionStack(app, 'E', {
    env,
    dataBucket: foundation.dataBucket,
    tenantRole: foundation.tenantDataRole.role,
    ...(runnerImageTag ? { runnerImageTag } : {}),
    ...(useExistingRunnerRepos ? { useExistingRunnerRepos: true } : {}),
  });
  return Template.fromStack(execution);
}

describe('ExecutionStack — 裝置主機生命週期(Req 4.3/4.5/4.6)', () => {
  test('建立裝置 VPC:執行容器 / 主機走 private 子網 + 1 個 NAT(不依賴 IGW 直接出網)', () => {
    const t = synthExecution();
    t.resourceCountIs('AWS::EC2::VPC', 1);
    // 2026-11-19 帳號被開 VPC Block Public Access(block-ingress)後,經 IGW 的流量全被擋,
    // 只有 NAT 的流量能出網。只放一個 NAT 控制成本。
    t.resourceCountIs('AWS::EC2::NatGateway', 1);
    // 既有的 public / isolated 子網 CIDR 不能變(變了會被重建);private 接在後面。
    const cidrs = Object.values(t.findResources('AWS::EC2::Subnet')).map((r) => (r as { Properties: { CidrBlock: string } }).Properties.CidrBlock).sort();
    expect(cidrs).toEqual(['10.0.0.0/24', '10.0.1.0/24', '10.0.2.0/24', '10.0.3.0/24', '10.0.4.0/24', '10.0.5.0/24']);
  });

  test('engine 注入的執行子網全是 private(經 NAT),不是 public(經 IGW)', () => {
    const t = synthExecution();
    const subnets = t.findResources('AWS::EC2::Subnet');
    const typeOf = (logicalId: string) =>
      ((subnets[logicalId] as { Properties: { Tags?: Array<{ Key: string; Value: string }> } }).Properties.Tags ?? [])
        .find((x) => x.Key === 'aws-cdk:subnet-type')?.Value;
    const engine = Object.values(t.findResources('AWS::Lambda::Function')).find((f) =>
      JSON.stringify(f).includes('WEB_ECS_SUBNETS'),
    ) as { Properties: { Environment: { Variables: Record<string, unknown> } } };
    const vars = engine.Properties.Environment.Variables;
    for (const key of ['WEB_ECS_SUBNETS', 'DF_ECS_SUBNETS', 'KEEPALIVE_ECS_SUBNETS', 'DEVICE_SUBNET_IDS', 'DEVICE_SUBNET_ID']) {
      const refs = [...JSON.stringify(vars[key]).matchAll(/"Ref":"([^"]+)"/g)].map((m) => m[1]!);
      expect(refs.length, key).toBeGreaterThan(0);
      for (const r of refs) expect(typeOf(r), `${key} -> ${r}`).toBe('Private');
    }
  });

  test('runner task 停止事件接到 RunnerWatch(只看本叢集的 STOPPED)', () => {
    const t = synthExecution();
    t.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: Match.objectLike({
        source: ['aws.ecs'],
        'detail-type': ['ECS Task State Change'],
        detail: Match.objectLike({ lastStatus: ['STOPPED'] }),
      }),
    });
  });

  test('建立 emulator 與 windows 兩台每任務主機的角色 + SG,加上 Device Farm 與 Web Fargate task 的 SG', () => {
    const t = synthExecution();
    // emulator host、windows host 各一 SG + Device Farm 探索 Fargate SG + Web 探索 Fargate SG
    // + Windows 長時測試的保活 Fargate SG = 5。
    t.resourceCountIs('AWS::EC2::SecurityGroup', 5);
  });

  test('建立 Device Farm / Web 探索與 Windows 保活的 ECS 叢集 / Fargate task 定義 / ECR repo', () => {
    const t = synthExecution();
    // 三個 Fargate 載體共用一個 cluster,但各自 task def 與 ECR repo:
    // Device Farm 探索、Web 探索、Windows 長時測試的保活。
    t.resourceCountIs('AWS::ECS::Cluster', 1);
    t.resourceCountIs('AWS::ECS::TaskDefinition', 3);
    t.hasResourceProperties('AWS::ECR::Repository', {
      RepositoryName: 'playagent-exploration-runner',
    });
    t.hasResourceProperties('AWS::ECR::Repository', {
      RepositoryName: 'playagent-web-runner',
    });
    t.hasResourceProperties('AWS::ECR::Repository', {
      RepositoryName: 'playagent-keepalive-runner',
    });
  });

  test('Device Farm runner 有足夠資源在容器內合併數百 MB 的 XAPK(2 vCPU / 8 GB / 40 GiB)', () => {
    const t = synthExecution();
    t.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Cpu: '2048',
      Memory: '8192',
      EphemeralStorage: { SizeInGiB: 40 },
      ContainerDefinitions: Match.arrayWith([Match.objectLike({ Name: 'exploration-runner' })]),
    });
  });

  test('指定 Git SHA 時,三個 Fargate task definition 都鎖定不可變 tag', () => {
    const body = JSON.stringify(synthExecution('0123456789abcdef').toJSON());
    expect(body.match(/:0123456789abcdef/g)).toHaveLength(3);
  });

  test('destroy 後可匯入 Retain 的 ECR,不再建立同名 repository', () => {
    const t = synthExecution('git-sha', true);
    t.resourceCountIs('AWS::ECR::Repository', 0);
    t.resourceCountIs('AWS::ECS::TaskDefinition', 3);
    expect(JSON.stringify(t.toJSON()).match(/:git-sha/g)).toHaveLength(3);
  });

  test('引擎可終結主機,但僅限帶 per-job 生命週期標籤的實例(常駐機受保護,Req 4.5)', () => {
    const t = synthExecution();
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith(['ec2:TerminateInstances']),
            Condition: {
              StringEquals: {
                [`aws:ResourceTag/${HOST_LIFECYCLE_TAG}`]: HOST_LIFECYCLE_PER_JOB,
              },
            },
          }),
        ]),
      },
    });
  });

  test('引擎起主機須以 per-job 標籤(RequestTag 條件)', () => {
    const t = synthExecution();
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'ec2:RunInstances',
            Condition: {
              StringEquals: {
                [`aws:RequestTag/${HOST_LIFECYCLE_TAG}`]: HOST_LIFECYCLE_PER_JOB,
              },
            },
          }),
        ]),
      },
    });
  });

  test('S3 Gateway Endpoint 存在(主機經內網存取 S3,不需 NAT)', () => {
    const t = synthExecution();
    t.hasResourceProperties('AWS::EC2::VPCEndpoint', {
      VpcEndpointType: 'Gateway',
    });
  });
});
