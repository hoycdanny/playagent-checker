import { STSClient } from '@aws-sdk/client-sts';
import type { S3Client } from '@aws-sdk/client-s3';
import { GameLiftStreamsClient, GetStreamSessionCommand, ListStreamSessionsCommand } from '@aws-sdk/client-gameliftstreams';
import { readStatus, writeStatus } from '../api/status.js';
import { assumeTenantS3 } from '../api/tenantCredentials.js';
import { readIds } from './windowsHost.js';

/**
 * WindowsWatch —— 每 5 分鐘看一次 GameLift Streams 的 session,把「主機已經失敗或結束、
 * 任務卻還停在執行中」的 Windows 任務落成 error,並寫出真正的原因。
 *
 * 為何需要:engine 只負責 StartStreamSession,之後由主機上的 host.ps1 / runner 回報。
 * 主機根本沒分配到(placementTimeout)或在回報前就被收掉時,沒有人會寫 status,
 * 任務會停在「Windows GPU 主機啟動中」45 分鐘後才變成失聯,訊息也只能猜。
 * 2026-12-04 的實例(job-mx8b7euz,新楓之谷):session 10 分鐘後 ERROR / placementTimeout
 * (AWS 當下沒有可用的 GPU 主機),任務畫面卻一直顯示啟動中。
 *
 * 規則:
 *  - session 的 Description = jobId、UserId = tenantId(engine 開 session 時填的)。
 *  - 只看 ERROR / TERMINATED,且狀態變化在 2 ~ 90 分鐘前(太新:runner 可能正在寫終態)。
 *  - 任務已是終態就不動(writeStatus 的終態吸收也會擋)。
 */

export interface SessionInfo {
  Description?: string;
  UserId?: string;
  Status?: string;
  StatusReason?: string;
  LastUpdatedAt?: Date;
}

const JOB_RE = /^job-[a-z0-9-]{4,80}$/;
const TENANT_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** session 的失敗原因 → 看得懂的一句話(後面附原文)。 */
export function describeSession(s: SessionInfo): string {
  const reason = String(s.StatusReason ?? '').trim();
  const raw = `${s.Status ?? ''}${reason ? ` / ${reason}` : ''}`;
  let head: string;
  if (/placementTimeout/i.test(reason)) {
    head = 'AWS 目前沒有可用的 Windows GPU 主機:GameLift Streams 在 10 分鐘內沒有分配到主機,測試沒有開始。這不是遊戲的問題,請稍後重試。';
  } else if (/internalError/i.test(reason)) {
    head = 'Windows GPU 主機啟動時 AWS 端發生內部錯誤,測試沒有開始。請稍後重試。';
  } else if (/invalidS3SourceLocation|appIssue|applicationExit/i.test(reason) && s.Status === 'TERMINATED') {
    head = 'Windows 主機上的程式在回報結果之前就結束了,測試沒有跑完。';
  } else if (/idleTimeout|connectionTimeout|maxSessionLengthTimeout/i.test(reason)) {
    head = 'Windows 主機到了 GameLift Streams 的時間上限被收掉,runner 來不及寫出結果。';
  } else if (s.Status === 'ERROR') {
    head = 'Windows GPU 主機啟動失敗,測試沒有開始。';
  } else {
    head = 'Windows 主機在回報結果之前就結束了,測試沒有跑完。';
  }
  return `${head}(GameLift Streams:${raw})`;
}

export type TenantS3 = (tenantId: string) => Promise<S3Client>;

/** 掃一輪;回傳每個處理過的 session 結果(測試與日誌用)。 */
export async function sweep(sessions: SessionInfo[], deps: { bucket: string; s3For: TenantS3; now?: number }): Promise<string[]> {
  const now = deps.now ?? Date.now();
  const out: string[] = [];
  for (const s of sessions) {
    if (s.Status !== 'ERROR' && s.Status !== 'TERMINATED') continue;
    const jobId = s.Description ?? '';
    const tenantId = s.UserId ?? '';
    if (!JOB_RE.test(jobId) || !TENANT_RE.test(tenantId)) continue;
    const age = now - (s.LastUpdatedAt?.getTime() ?? 0);
    if (age < 2 * 60_000 || age > 90 * 60_000) continue;
    const s3 = await deps.s3For(tenantId);
    const cur = await readStatus(s3, deps.bucket, tenantId, jobId);
    if (!cur || cur.status.state !== 'running') { out.push(`${jobId}:skip`); continue; }
    const final = await writeStatus(s3, deps.bucket, tenantId, {
      jobId,
      state: 'error',
      message: describeSession(s),
      updatedAt: new Date(now).toISOString(),
      ...(typeof cur.status.steps === 'number' ? { steps: cur.status.steps } : {}),
    });
    out.push(`${jobId}:marked:${final}`);
  }
  return out;
}

const REGION = process.env.AWS_REGION ?? 'us-west-2';
const BUCKET = process.env.DATA_BUCKET ?? '';
const TENANT_ROLE_ARN = process.env.TENANT_ROLE_ARN ?? '';
const sts = new STSClient({ region: REGION });

export async function handler(): Promise<void> {
  let streamGroupId: string;
  try {
    ({ streamGroupId } = await readIds());
  } catch (err) {
    // 這個部署沒有 Windows 執行環境:沒事可做。
    console.log(JSON.stringify({ skip: 'no-windows-runtime', err: err instanceof Error ? err.message : String(err) }));
    return;
  }
  const gl = new GameLiftStreamsClient({ region: REGION });
  // ListStreamSessions 的摘要沒有 Description(= jobId)與 StatusReason,
  // 所以先用摘要的時間篩出候選,再逐一 GetStreamSession 取完整資料。
  const now = Date.now();
  const candidates: string[] = [];
  for (const status of ['ERROR', 'TERMINATED'] as const) {
    let token: string | undefined;
    let pages = 0;
    do {
      const r = await gl.send(new ListStreamSessionsCommand({ Identifier: streamGroupId, Status: status, ...(token ? { NextToken: token } : {}) }));
      for (const it of r.Items ?? []) {
        const age = now - (it.LastUpdatedAt?.getTime() ?? 0);
        if (it.Arn && age >= 2 * 60_000 && age <= 90 * 60_000) candidates.push(it.Arn);
      }
      token = r.NextToken;
      pages++;
    } while (token && pages < 5);
  }
  const sessions: SessionInfo[] = [];
  for (const arn of candidates.slice(0, 40)) {
    try {
      sessions.push(await gl.send(new GetStreamSessionCommand({ Identifier: streamGroupId, StreamSessionIdentifier: arn })));
    } catch (err) {
      console.log(JSON.stringify({ getSessionFailed: arn, err: err instanceof Error ? err.message : String(err) }));
    }
  }
  const r = await sweep(sessions, { bucket: BUCKET, s3For: (t) => assumeTenantS3({ sts, roleArn: TENANT_ROLE_ARN, region: REGION }, t) });
  console.log(JSON.stringify({ checked: sessions.length, result: r }));
}
