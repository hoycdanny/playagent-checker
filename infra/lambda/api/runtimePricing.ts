/**
 * 執行環境與資料服務的官方單價(us-west-2、On-demand、不含稅)—— 任務費用明細與預算閘口的唯一來源。
 *
 * 來源:AWS Price List API(2026-12-02 取得);每一項附 usage type,可在 AWS 帳單 / Cost Explorer
 * 對到同一個名稱。官方改價時改這裡,並同步 infra/test/runtime-pricing.test.ts 的快照。
 *
 * 計價規則(AWS 官方):
 *  - Device Farm 遠端存取:每裝置分鐘 $0.17(metered),依 session 的實際裝置分鐘計。
 *  - Fargate:vCPU-小時 + GB-小時,按秒計費、最低 1 分鐘;暫存空間前 20 GB 免費。
 *  - EC2:按秒計費、最低 60 秒;EBS gp3 依 GB-月按秒攤。
 *  - GameLift Streams:依 stream class 的串流時數。
 *  - NAT Gateway:每 GB 資料處理 $0.045(時數費是平台固定成本,不算進任務)。
 *  - S3:PUT/COPY/POST/LIST 每千次 $0.005、GET 每萬次 $0.004、儲存每 GB-月 $0.023。
 *  - Bedrock 知識庫:Retrieve 本身不另收費;費用 = 查詢文字的 embedding + S3 Vectors 查詢。
 */
export const RUNTIME_PRICE_REGION = 'us-west-2';
export const RUNTIME_PRICE_RETRIEVED = '2026-12-02';

export interface UnitPrice {
  usd: number;
  /** 計價單位(顯示用)。 */
  unit: string;
  /** AWS 帳單上的 usage type(可在 Cost Explorer 對帳)。 */
  usageType: string;
  /** 官方價目頁。 */
  url: string;
}

const P = (usd: number, unit: string, usageType: string, url: string): UnitPrice => ({ usd, unit, usageType, url });

const DF = 'https://aws.amazon.com/device-farm/pricing/';
const FG = 'https://aws.amazon.com/fargate/pricing/';
const EC2 = 'https://aws.amazon.com/ec2/pricing/on-demand/';
const EBS = 'https://aws.amazon.com/ebs/pricing/';
const GLS = 'https://aws.amazon.com/gamelift/streams/pricing/';
const VPC = 'https://aws.amazon.com/vpc/pricing/';
const S3 = 'https://aws.amazon.com/s3/pricing/';
const BR = 'https://aws.amazon.com/bedrock/pricing/';
const SM = 'https://aws.amazon.com/sagemaker/pricing/';

export const RUNTIME_PRICES = {
  deviceFarmMinute: P(0.17, 'device-minute', 'USW2-Android-RA-Minute / USW2-iOS-RA-Minute', DF),
  fargateVcpuHour: P(0.04048, 'vCPU-hour', 'USW2-Fargate-vCPU-Hours:perCPU', FG),
  fargateGbHour: P(0.004445, 'GB-hour', 'USW2-Fargate-GB-Hours', FG),
  /** 超過免費 20 GB 的部分。 */
  fargateEphemeralGbHour: P(0.000111, 'GB-hour', 'USW2-Fargate-EphemeralStorage-GB-Hours', FG),
  ec2Hour: {
    'm7g.xlarge': P(0.1632, 'instance-hour', 'USW2-BoxUsage:m7g.xlarge', EC2),
    'm6g.xlarge': P(0.154, 'instance-hour', 'USW2-BoxUsage:m6g.xlarge', EC2),
    'm7gd.xlarge': P(0.2136, 'instance-hour', 'USW2-BoxUsage:m7gd.xlarge', EC2),
    'm6i.xlarge': P(0.192, 'instance-hour', 'USW2-BoxUsage:m6i.xlarge', EC2),
    'm6a.xlarge': P(0.1728, 'instance-hour', 'USW2-BoxUsage:m6a.xlarge', EC2),
    'm5.xlarge': P(0.192, 'instance-hour', 'USW2-BoxUsage:m5.xlarge', EC2),
  } as Record<string, UnitPrice>,
  ebsGp3GbMonth: P(0.08, 'GB-month', 'USW2-EBS:VolumeUsage.gp3', EBS),
  gameliftStreamHour: {
    gen6n_small_win2022: P(0.3822, 'stream-hour', 'USW2-GameLiftStreamsUsage:gen6n_small_win2022', GLS),
    gen6n_medium_win2022: P(1.1381, 'stream-hour', 'USW2-GameLiftStreamsUsage:gen6n_medium_win2022', GLS),
    gen6n_pro_win2022: P(2.7799, 'stream-hour', 'USW2-GameLiftStreamsUsage:gen6n_pro_win2022', GLS),
    gen6n_ultra_win2022: P(1.8166, 'stream-hour', 'USW2-GameLiftStreamsUsage:gen6n_ultra_win2022', GLS),
  } as Record<string, UnitPrice>,
  natGb: P(0.045, 'GB', 'USW2-NatGateway-Bytes', VPC),
  natHour: P(0.045, 'hour', 'USW2-NatGateway-Hours', VPC),
  s3PutRequest: P(0.000005, 'request', 'USW2-Requests-Tier1', S3),
  s3GetRequest: P(0.0000004, 'request', 'USW2-Requests-Tier2', S3),
  s3StorageGbMonth: P(0.023, 'GB-month', 'USW2-TimedStorage-ByteHrs', S3),
  s3VectorsQueryRequest: P(0.0000025, 'request', 'USW2-Vectors-Request-Tier3', S3),
  /** 查詢掃過的向量資料量(前 100K 向量的級距)。 */
  s3VectorsQueryGb: P(0.000003906, 'GB', 'USW2-Vectors-Query-ProcessedBytes-Tier1', S3),
  s3VectorsPutGb: P(0.2, 'GB', 'USW2-Vectors-Put-Bytes', S3),
  s3VectorsStorageGbMonth: P(0.06, 'GB-month', 'USW2-Vectors-TimedStorage-ByteHrs', S3),
  titanEmbedV2Per1k: P(0.00002, '1K tokens', 'USW2-TitanEmbeddingV2-Text-input-tokens', BR),
  sagemakerHour: {
    'ml.g6e.xlarge': P(2.6054, 'instance-hour', 'USW2-Host:ml.g6e.xlarge', SM),
  } as Record<string, UnitPrice>,
} as const;

/** 一個月的小時數(AWS 以 730 小時換算月費)。 */
export const HOURS_PER_MONTH = 730;
/** Fargate 免費的暫存空間(GB)。 */
export const FARGATE_FREE_EPHEMERAL_GB = 20;

/** Fargate task 每小時費用(x86)。 */
export function fargateUsdPerHour(vcpu: number, memoryGb: number, ephemeralGb = FARGATE_FREE_EPHEMERAL_GB): number {
  const extra = Math.max(0, ephemeralGb - FARGATE_FREE_EPHEMERAL_GB);
  return vcpu * RUNTIME_PRICES.fargateVcpuHour.usd + memoryGb * RUNTIME_PRICES.fargateGbHour.usd + extra * RUNTIME_PRICES.fargateEphemeralGbHour.usd;
}

/** EC2 主機每小時費用(含 EBS gp3 依小時攤);查無機型 → null(呼叫端要標「無法計價」)。 */
export function ec2UsdPerHour(instanceType: string, ebsGb: number): number | null {
  const p = RUNTIME_PRICES.ec2Hour[instanceType];
  if (!p) return null;
  return p.usd + (ebsGb * RUNTIME_PRICES.ebsGp3GbMonth.usd) / HOURS_PER_MONTH;
}

export function gameliftUsdPerHour(streamClass: string): number | null {
  return RUNTIME_PRICES.gameliftStreamHour[streamClass]?.usd ?? null;
}

/** 平台實際使用的各執行環境規格(與 infra/lib/execution-stack.ts、engine/*Host.ts 一致)。 */
export const RUNTIME_SPECS = {
  /** Device Farm runner(Fargate):2 vCPU / 8 GB / 40 GB 暫存。 */
  devicefarmRunner: { vcpu: 2, memoryGb: 8, ephemeralGb: 40 },
  /** Web runner(Fargate):2 vCPU / 4 GB。 */
  webRunner: { vcpu: 2, memoryGb: 4, ephemeralGb: 20 },
  /** 長時 Windows 測試的保活 task(Fargate):1 vCPU / 2 GB。 */
  keepAlive: { vcpu: 1, memoryGb: 2, ephemeralGb: 20 },
  /** Android 容器主機:首選機型 + 40 GB gp3。 */
  emulator: { instanceType: 'm7g.xlarge', ebsGb: 40 },
  /** Windows:GameLift Streams stream class(worker/windows-host/gamelift/setup.mjs)。 */
  windows: { streamClass: 'gen6n_medium_win2022' },
} as const;
