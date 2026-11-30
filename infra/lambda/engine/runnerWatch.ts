import { STSClient } from '@aws-sdk/client-sts';
import type { S3Client } from '@aws-sdk/client-s3';
import { readStatus, writeStatus } from '../api/status.js';
import { assumeTenantS3 } from '../api/tenantCredentials.js';

/**
 * RunnerWatch —— ECS「task 停止」事件到時,把仍在 running 的任務落成 error,並寫出真正的原因。
 *
 * 為何需要:engine 只負責 RunTask,之後由 task 內的 runner 回報進度與終態。task 若根本沒起來
 * (拉不到映像、連不到 ECR、子網沒 IP…)或中途當掉,runner 一行都寫不出來,任務就一直停在
 * 「執行中」,45 分鐘後才被判為失聯,而且訊息只能猜「主機可能被終止」。
 * 2026-11-20 的實例:帳號被開了 VPC Block Public Access,web runner 拉不到映像,
 * 客戶看到的是一個永遠不動、Console 記錄一片空白的任務。
 *
 * 規則:
 *  - 只處理帶 PA_JOB / PA_TENANT 的 runner task(web、Device Farm);保活等其他 task 略過。
 *  - 任務已是終態(runner 正常寫完結果)就不動 —— writeStatus 的終態吸收也會擋。
 *  - 只寫 status.json,不寫報告;報告維持「沒有產生」,詳情頁顯示錯誤訊息。
 */

export interface EcsStateChange {
  detail?: {
    lastStatus?: string;
    stopCode?: string;
    stoppedReason?: string;
    taskArn?: string;
    group?: string;
    containers?: Array<{ name?: string; exitCode?: number; reason?: string; lastStatus?: string }>;
    overrides?: { containerOverrides?: Array<{ name?: string; environment?: Array<{ name?: string; value?: string }> }> };
  };
}

/** 從 RunTask 時注入的環境變數取得任務身分。不是我們的 runner task 回 null。 */
export function jobOf(ev: EcsStateChange): { tenantId: string; jobId: string } | null {
  for (const o of ev.detail?.overrides?.containerOverrides ?? []) {
    const env = new Map((o.environment ?? []).map((e) => [e.name ?? '', e.value ?? '']));
    const jobId = env.get('PA_JOB') ?? '';
    const tenantId = env.get('PA_TENANT') ?? '';
    if (/^job-[a-z0-9-]{4,80}$/.test(jobId) && /^[A-Za-z0-9_-]{1,64}$/.test(tenantId)) return { tenantId, jobId };
  }
  return null;
}

/**
 * 把 ECS 的停止原因翻成看得懂的一句話,後面附原文(排查時要看原文)。
 * 原因分類只挑實際遇過或常見的;其餘只給原文,不猜。
 */
export function describeStop(ev: EcsStateChange): string {
  const d = ev.detail ?? {};
  const reason = String(d.stoppedReason ?? '').trim();
  const container = (d.containers ?? []).find((c) => c.exitCode !== undefined || c.reason) ?? d.containers?.[0];
  const raw = [d.stopCode, reason, container?.reason, container?.exitCode !== undefined ? `exit ${container.exitCode}` : '']
    .filter(Boolean)
    .join(' | ')
    .slice(0, 900);
  let head: string;
  if (/ResourceInitializationError/i.test(reason) && /ECR|registry auth|i\/o timeout|connection/i.test(reason)) {
    head = '執行容器沒有啟動:連不到 Amazon ECR,無法下載執行映像。通常是網路被擋(例如 VPC Block Public Access、路由或 NAT 設定)。';
  } else if (/CannotPullContainerError/i.test(reason) || /CannotPullContainerError/i.test(String(container?.reason))) {
    head = '執行容器沒有啟動:無法下載執行映像(映像不存在或沒有權限)。';
  } else if (/ResourceInitializationError/i.test(reason)) {
    head = '執行容器沒有啟動:初始化資源失敗(密鑰、記錄或網路設定)。';
  } else if (d.stopCode === 'TaskFailedToStart') {
    head = '執行容器沒有啟動。';
  } else if (/OutOfMemory/i.test(String(container?.reason))) {
    head = '執行容器記憶體不足而結束,測試沒有跑完。';
  } else if (d.stopCode === 'SpotInterruption' || d.stopCode === 'ServiceSchedulerInitiated' || d.stopCode === 'UserInitiated') {
    head = '執行容器被系統停止,測試沒有跑完。';
  } else {
    head = '執行容器在回報結果之前就結束了,測試沒有跑完。';
  }
  return raw ? `${head}(原始原因:${raw})` : head;
}

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const BUCKET = process.env.DATA_BUCKET ?? '';
const TENANT_ROLE_ARN = process.env.TENANT_ROLE_ARN ?? '';
const sts = new STSClient({ region: REGION });

export type TenantS3 = (tenantId: string) => Promise<S3Client>;
const defaultS3: TenantS3 = (tenantId) => assumeTenantS3({ sts, roleArn: TENANT_ROLE_ARN, region: REGION }, tenantId);

/** 處理一筆事件;回傳做了什麼(測試與日誌用)。 */
export async function handleStop(ev: EcsStateChange, deps: { bucket: string; s3For: TenantS3 }): Promise<string> {
  if (ev.detail?.lastStatus !== 'STOPPED') return 'skip:not-stopped';
  const who = jobOf(ev);
  if (!who) return 'skip:not-a-job-runner';
  const s3 = await deps.s3For(who.tenantId);
  const cur = await readStatus(s3, deps.bucket, who.tenantId, who.jobId);
  if (!cur) return 'skip:no-status';
  if (cur.status.state !== 'running') return `skip:already-${cur.status.state}`;
  const message = describeStop(ev);
  const final = await writeStatus(s3, deps.bucket, who.tenantId, {
    jobId: who.jobId,
    state: 'error',
    message,
    updatedAt: new Date().toISOString(),
    ...(typeof cur.status.steps === 'number' ? { steps: cur.status.steps } : {}),
  });
  return `marked:${final}`;
}

export async function handler(ev: EcsStateChange): Promise<void> {
  const r = await handleStop(ev, { bucket: BUCKET, s3For: defaultS3 });
  // 每筆都記一行:之後查「為什麼這個任務變成錯誤」時,這裡有 task 與原因。
  console.log(JSON.stringify({ result: r, task: ev.detail?.taskArn, stopCode: ev.detail?.stopCode, reason: ev.detail?.stoppedReason, job: jobOf(ev) }));
}
