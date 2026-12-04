import { describe, expect, test } from 'vitest';
import { RUNTIME_PRICES, ec2UsdPerHour, fargateUsdPerHour, gameliftUsdPerHour } from '../lambda/api/runtimePricing.js';
import { buildCostPlan, kbQueryCost, runtimeFor } from '../lambda/engine/costPlan.js';
import { buildEstimate, computeJobCost } from '../lambda/api/jobCost.js';
import { classifyUsage, sharedFromUsage, windowShared } from '../lambda/api/cost.js';
// @ts-expect-error 無 .d.ts 的 .mjs 匯入
const cm = await import('../../agent/costMeter.mjs');

/**
 * 官方單價快照(AWS Price List API,us-west-2 On-demand,2026-12-02)。官方改價時一起改。
 */
describe('執行環境單價 = 官方價', () => {
  test.each([
    ['Device Farm 裝置分鐘', RUNTIME_PRICES.deviceFarmMinute.usd, 0.17],
    ['Fargate vCPU-hour', RUNTIME_PRICES.fargateVcpuHour.usd, 0.04048],
    ['Fargate GB-hour', RUNTIME_PRICES.fargateGbHour.usd, 0.004445],
    ['Fargate 暫存 GB-hour', RUNTIME_PRICES.fargateEphemeralGbHour.usd, 0.000111],
    ['EC2 m7g.xlarge', RUNTIME_PRICES.ec2Hour['m7g.xlarge']!.usd, 0.1632],
    ['EC2 m6i.xlarge', RUNTIME_PRICES.ec2Hour['m6i.xlarge']!.usd, 0.192],
    ['EBS gp3 GB-month', RUNTIME_PRICES.ebsGp3GbMonth.usd, 0.08],
    ['GameLift gen6n_medium_win2022', RUNTIME_PRICES.gameliftStreamHour['gen6n_medium_win2022']!.usd, 1.1381],
    ['NAT 每 GB', RUNTIME_PRICES.natGb.usd, 0.045],
    ['S3 PUT', RUNTIME_PRICES.s3PutRequest.usd, 0.000005],
    ['S3 GET', RUNTIME_PRICES.s3GetRequest.usd, 0.0000004],
    ['S3 儲存 GB-month', RUNTIME_PRICES.s3StorageGbMonth.usd, 0.023],
    ['S3 Vectors 查詢請求', RUNTIME_PRICES.s3VectorsQueryRequest.usd, 0.0000025],
    ['S3 Vectors 儲存', RUNTIME_PRICES.s3VectorsStorageGbMonth.usd, 0.06],
    ['Titan Embeddings V2 每千 token', RUNTIME_PRICES.titanEmbedV2Per1k.usd, 0.00002],
    ['SageMaker ml.g6e.xlarge', RUNTIME_PRICES.sagemakerHour['ml.g6e.xlarge']!.usd, 2.6054],
  ])('%s', (_n, got, want) => expect(got).toBeCloseTo(want, 9));

  test('組合費率', () => {
    // Device Farm runner:2 vCPU / 8 GB / 40 GB(超出免費 20 GB 的 20 GB)。
    expect(fargateUsdPerHour(2, 8, 40)).toBeCloseTo(2 * 0.04048 + 8 * 0.004445 + 20 * 0.000111, 9);
    expect(fargateUsdPerHour(2, 4)).toBeCloseTo(0.09874, 6);
    expect(ec2UsdPerHour('m7g.xlarge', 40)).toBeCloseTo(0.1632 + (40 * 0.08) / 730, 9);
    expect(ec2UsdPerHour('x9.unknown', 40)).toBeNull();
    expect(gameliftUsdPerHour('gen6n_medium_win2022')).toBe(1.1381);
  });
});

describe('cost-plan', () => {
  test('各執行環境的費率與規格', () => {
    expect(runtimeFor('web').usdPerHour).toBeCloseTo(0.09874, 6);
    expect(runtimeFor('devicefarm').spec).toBe('2 vCPU / 8 GB / 40 GB');
    expect(runtimeFor('emulator', { instanceType: 'm6i.xlarge' }).spec).toBe('m6i.xlarge + 40 GB gp3');
    const win = runtimeFor('windows', { keepAlive: true });
    expect(win.parts).toHaveLength(2);
    expect(win.usdPerHour).toBeCloseTo(1.1381 + fargateUsdPerHour(1, 2), 6);
  });

  test('預算、真機單價、模型單價(含備援模型)、知識庫查詢', () => {
    const kb = kbQueryCost('kb-1', '說明書', '進入大廳後按 SPIN', 3_000_000);
    const plan = buildCostPlan({ backend: 'devicefarm', budgetUsd: 5, models: ['us.anthropic.claude-sonnet-4-6', 'us.amazon.nova-lite-v1:0'], startedAt: new Date('2026-12-02T00:00:00Z'), kbQueries: [kb] });
    expect(plan.budgetUsd).toBe(5);
    expect(plan.device?.usdPerMinute).toBe(0.17);
    expect(plan.modelPrices['us.anthropic.claude-sonnet-4-6']?.inputPerM).toBeCloseTo(3.3, 6);
    expect(plan.modelPrices['us.amazon.nova-pro-v1:0']).toBeDefined(); // runner 備援模型
    expect(plan.preRunUsd).toBeCloseTo(kb.usd, 6);
    expect(kb.usd).toBeGreaterThan(0.0000025);
    expect(buildCostPlan({ backend: 'web', budgetUsd: 0, models: [], startedAt: new Date() }).budgetUsd).toBeNull();
    expect(buildCostPlan({ backend: 'windows', budgetUsd: null, models: [], startedAt: new Date() }).natThroughRunner).toBe(false);
  });
});

describe('runner 計量(costMeter)', () => {
  const plan = buildCostPlan({ backend: 'devicefarm', budgetUsd: 1, models: ['us.amazon.nova-lite-v1:0'], startedAt: new Date(0) });
  test('模型 + 執行環境 + 真機 + 網路 + S3 請求;達預算就 overBudget', () => {
    let now = 0;
    let net = { rxBytes: 0, txBytes: 0 };
    const tokens: Record<string, { input: number; output: number }> = {};
    const m = cm.createCostMeter({ plan, tokensByModel: () => tokens, now: () => now, readNet: () => net });
    m.deviceStarted(0);
    now = 30 * 60_000; // 30 分鐘
    tokens['us.amazon.nova-lite-v1:0'] = { input: 1_000_000, output: 100_000 };
    net = { rxBytes: 2 * 1024 ** 3, txBytes: 0 };
    m.countGet(1024 ** 3); // 其中 1 GB 是 S3(走 Gateway Endpoint,不算 NAT)
    m.countPut(1000);
    const s = m.spend();
    expect(s.models).toBeCloseTo(0.06 + 0.024, 6);
    expect(s.runtime).toBeCloseTo(plan.runtime.usdPerHour * 0.5, 6);
    expect(s.device).toBeCloseTo(30 * 0.17, 6);
    expect(s.network).toBeCloseTo(0.045, 6);
    expect(m.overBudget()).toBe(true); // 5.1 美元真機就超過 1 美元預算
    const u = m.usage();
    expect(u.budgetStopped).toBe(true);
    expect(u.net.natBytes).toBe(1024 ** 3 - 1000); // S3 的 GET 1 GB 與 PUT 1000 bytes 都不經 NAT
    expect(u.device.startedAt).toBe(new Date(0).toISOString());
  });
  test('沒有 cost-plan(舊 engine):只記用量,不擋預算', () => {
    const m = cm.createCostMeter({ plan: null, tokensByModel: () => ({}), readNet: () => null });
    expect(m.overBudget()).toBe(false);
    expect(m.usage().hasPlan).toBe(false);
  });
  test('/proc/net/dev 解析(排除 lo)', () => {
    const text = 'Inter-|   Receive\n face |bytes packets\n    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n  eth0: 5000 10 0 0 0 0 0 0 700 5 0 0 0 0 0 0\n';
    expect(cm.readNetBytes(() => text)).toEqual({ rxBytes: 5000, txBytes: 700 });
    expect(cm.readNetBytes(() => { throw new Error('no'); })).toBeNull();
  });
});

describe('任務費用明細', () => {
  test('Device Farm:AWS 計量分鐘優先;執行容器依時間;儲存不算進總額', () => {
    const plan = buildCostPlan({ backend: 'devicefarm', budgetUsd: 10, models: ['us.amazon.nova-lite-v1:0'], startedAt: new Date('2026-12-02T00:00:00Z') });
    const v = computeJobCost({
      jobId: 'job-a-b', backend: 'devicefarm', state: 'pass', plan,
      usage: { endedAt: '2026-12-02T00:30:00Z', tokensByModel: { 'us.amazon.nova-lite-v1:0': { input: 1_000_000, output: 0 } }, s3: { puts: 2000, gets: 10 }, net: { rxBytes: 0, txBytes: 0, natBytes: 1024 ** 3 } },
      deviceSessions: [{ name: 'pa-job-a-b-1', jobId: 'job-a-b', meteredMinutes: 27, totalMinutes: 27 }],
      storage: { bytes: 2 * 1024 ** 3, objects: 300, truncated: false },
    });
    const by = Object.fromEntries(v.lines.map((l) => [l.id, l]));
    expect(by['device']!.usd).toBeCloseTo(27 * 0.17, 6);
    expect(by['device']!.basis).toBe('metered');
    expect(by['runtime:0']!.quantity).toBeCloseTo(0.5, 6);
    expect(by['model:us.amazon.nova-lite-v1:0']!.usd).toBeCloseTo(0.06, 6);
    expect(by['network']!.usd).toBeCloseTo(0.045, 6);
    expect(by['s3-put']!.usd).toBeCloseTo(0.01, 6);
    expect(v.storage.usdPerMonth).toBeCloseTo(0.046, 6);
    expect(v.totalUsd).toBeCloseTo(v.lines.reduce((s, l) => s + l.usd, 0), 6);
    expect(v.budgetUsd).toBe(10);
    expect(v.measured).toBe(true);
  });
  test('舊任務(沒有 cost-plan):執行環境以 status 時間估算並註明', () => {
    const v = computeJobCost({ jobId: 'j', backend: 'web', state: 'pass', createdAt: '2026-12-01T00:00:00Z', statusUpdatedAt: '2026-12-01T00:06:00Z', plan: null, usage: null, reportTokensByModel: {} });
    expect(v.lines.find((l) => l.category === 'runtime')!.quantity).toBeCloseTo(0.1, 6);
    expect(v.notes).toContain('legacy-runtime-estimate');
    expect(v.measured).toBe(false);
  });
  test('主機從沒開機就結束(placementTimeout):執行環境不列金額並註明', () => {
    const plan = buildCostPlan({ backend: 'windows', budgetUsd: 2, models: [], startedAt: new Date('2026-12-04T02:14:53Z') });
    const v = computeJobCost({ jobId: 'j', backend: 'windows', state: 'error', statusUpdatedAt: '2026-12-04T02:28:22Z', plan, usage: null, bootTimes: [] });
    expect(v.lines).toHaveLength(0);
    expect(v.totalUsd).toBe(0);
    expect(v.notes).toContain('runtime-not-started');
  });
  test('Windows 不經 NAT,不列網路', () => {
    const plan = buildCostPlan({ backend: 'windows', budgetUsd: null, models: [], startedAt: new Date('2026-12-02T00:00:00Z') });
    const v = computeJobCost({ jobId: 'j', backend: 'windows', state: 'running', plan, usage: { net: null, s3: { puts: 1 } }, now: new Date('2026-12-02T01:00:00Z') });
    expect(v.lines.some((l) => l.category === 'network')).toBe(false);
    expect(v.running).toBe(true);
    expect(v.lines.find((l) => l.category === 'runtime')!.usd).toBeCloseTo(1.1381, 4);
  });
});

describe('提交前預估', () => {
  const job = (id: string, minutes: number, modelTokens: number, state = 'pass') => computeJobCost({
    jobId: id, backend: 'web', state,
    plan: buildCostPlan({ backend: 'web', budgetUsd: null, models: ['us.amazon.nova-lite-v1:0'], startedAt: new Date('2026-12-02T00:00:00Z') }),
    usage: { endedAt: new Date(Date.parse('2026-12-02T00:00:00Z') + minutes * 60_000).toISOString(), tokensByModel: { 'us.amazon.nova-lite-v1:0': { input: modelTokens, output: 0 } } },
    now: new Date('2026-12-02T05:00:00Z'),
  });
  test('費率 + 歷史中位數;執行中的任務不納入', () => {
    const e = buildEstimate('web', 'app1', [job('a', 6, 1_000_000), job('b', 12, 2_000_000), job('c', 60, 3_000_000), job('d', 30, 0, 'running')]);
    expect(e.runtimeUsdPerHour).toBeCloseTo(0.09874, 6);
    expect(e.deviceUsdPerMinute).toBeNull();
    expect(e.history.count).toBe(3);
    expect(e.history.medianHours).toBeCloseTo(0.2, 6);
    expect(e.history.medianByCategory!.model).toBeCloseTo(0.12, 6);
    expect(e.history.medianUsd).toBeCloseTo(0.12 + 0.2 * 0.09874, 5);
    expect(e.history.maxUsd).toBeCloseTo(0.18 + 0.09874, 5);
    expect(e.history.measuredCount).toBe(3);
  });
  test('Device Farm 帶真機每分鐘與單段上限;沒有歷史時為 null', () => {
    const e = buildEstimate('devicefarm', 'app1', []);
    expect(e.deviceUsdPerMinute).toBe(0.17);
    expect(e.deviceSegmentMinutes).toBe(150);
    expect(e.history.count).toBe(0);
    expect(e.history.medianUsd).toBeNull();
    expect(e.history.medianByCategory).toBeNull();
  });
});

describe('共用服務分類', () => {
  test.each([
    ['AWS Device Farm', 'USW2-Android-RA-Minute', 'job'],
    ['Amazon Elastic Container Service', 'USW2-Fargate-vCPU-Hours:perCPU', 'job'],
    ['EC2 - Other', 'USW2-NatGateway-Bytes', 'job'],
    ['EC2 - Other', 'USW2-NatGateway-Hours', 'nat'],
    ['Amazon SageMaker', 'USW2-Host:ml.g6e.xlarge', 'uitars'],
    ['Amazon Simple Storage Service', 'USW2-Vectors-TimedStorage-ByteHrs', 'kbVectors'],
    ['Amazon Simple Storage Service', 'USW2-TimedStorage-ByteHrs', 'storage'],
    ['Amazon Simple Storage Service', 'USW2-Requests-Tier1', 'job'],
    ['Amazon Elastic Compute Cloud - Compute', 'USW2-BoxUsage:m7g.xlarge', 'job'],
    ['AWS Lambda', 'USW2-Lambda-GB-Second', 'platform'],
    ['Amazon CloudFront', 'US-DataTransfer-Out-Bytes', 'platform'],
  ])('%s / %s → %s', (svc, ut, want) => expect(classifyUsage(svc, ut)).toBe(want));

  test('逐日合計,排除任務自己的費用', () => {
    const s = sharedFromUsage([
      { TimePeriod: { Start: '2026-12-01' }, Groups: [
        { Keys: ['EC2 - Other', 'USW2-NatGateway-Hours'], Metrics: { UnblendedCost: { Amount: '1.08' }, UsageQuantity: { Amount: '24', Unit: 'Hrs' } } },
        { Keys: ['AWS Device Farm', 'USW2-Android-RA-Minute'], Metrics: { UnblendedCost: { Amount: '5.1' }, UsageQuantity: { Amount: '30' } } },
        { Keys: ['AWS Lambda', 'USW2-Lambda-GB-Second'], Metrics: { UnblendedCost: { Amount: '0.02' }, UsageQuantity: { Amount: '100' } } },
      ] },
    ]);
    expect(s.byDay['2026-12-01']).toBeCloseTo(1.1, 6);
    expect(s.byCategory.map((c) => c.key)).toEqual(['nat', 'platform']);
  });

  test('依頁面區間重算:KPI、逐日與類別明細一致', () => {
    const g = (d: string, nat: string, lambda: string) => ({ TimePeriod: { Start: d }, Groups: [
      { Keys: ['EC2 - Other', 'USW2-NatGateway-Hours'], Metrics: { UnblendedCost: { Amount: nat }, UsageQuantity: { Amount: '24', Unit: 'Hrs' } } },
      { Keys: ['AWS Lambda', 'USW2-Lambda-GB-Second'], Metrics: { UnblendedCost: { Amount: lambda }, UsageQuantity: { Amount: '100' } } },
    ] });
    const all = sharedFromUsage([g('2026-11-20', '1.08', '0.5'), g('2026-12-01', '1.08', '0.02'), g('2026-12-02', '1.08', '0')]);
    expect(all.totalUsd).toBeCloseTo(3.76, 6);
    const w = windowShared(all, '2026-11-26', '2026-12-02');
    expect(w.totalUsd).toBeCloseTo(2.18, 6);
    expect(Object.keys(w.byDay)).toEqual(['2026-12-01', '2026-12-02']);
    expect(w.byCategory.reduce((s, c) => s + c.usd, 0)).toBeCloseTo(w.totalUsd, 6);
    expect(w.byCategory.find((c) => c.key === 'nat')!.usageTypes[0]!.quantity).toBe(48);
  });
});
