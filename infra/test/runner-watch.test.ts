import { describe, expect, test } from 'vitest';
import { describeStop, handleStop, jobOf, type EcsStateChange } from '../lambda/engine/runnerWatch.js';

/** 2026-11-20 實際拿到的停止事件(VPC Block Public Access 擋掉 IGW 後,web runner 連不到 ECR)。 */
const ECR_TIMEOUT =
  'ResourceInitializationError: unable to pull secrets or registry auth: The task cannot pull registry auth from Amazon ECR: There is a connection issue between the task and Amazon ECR. Check your task network configuration. operation error ECR: GetAuthorizationToken, exceeded maximum number of attempts, 3, https response error StatusCode: 0, RequestID: , request send failed, Post "https://api.ecr.us-west-2.amazonaws.com/": dial tcp 34.223.26.183:443: i/o timeout';

function stopped(extra: Partial<NonNullable<EcsStateChange['detail']>> = {}, env: Record<string, string> = { PA_JOB: 'job-abc123', PA_TENANT: 't-1' }): EcsStateChange {
  return {
    detail: {
      lastStatus: 'STOPPED',
      taskArn: 'arn:aws:ecs:us-west-2:1:task/c/abc',
      overrides: { containerOverrides: [{ name: 'web-runner', environment: Object.entries(env).map(([name, value]) => ({ name, value })) }] },
      ...extra,
    },
  };
}

/** 只夠這組測試用的假 S3(status.json 的讀與條件寫)。 */
function fakeS3(initial?: unknown) {
  const store = new Map<string, string>();
  const key = 'tenants/t-1/jobs/job-abc123/status.json';
  if (initial) store.set(key, JSON.stringify(initial));
  const client = {
    send: async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const k = cmd.input['Key'] as string;
      if (cmd.constructor.name === 'GetObjectCommand') {
        if (!store.has(k)) { const e = new Error('nf'); e.name = 'NoSuchKey'; throw e; }
        return { Body: { transformToString: async () => store.get(k) }, ETag: '"e1"' };
      }
      if (cmd.constructor.name === 'PutObjectCommand') { store.set(k, String(cmd.input['Body'])); return {}; }
      return {};
    },
  };
  return { store, key, deps: { bucket: 'b', s3For: async () => client as never } };
}

describe('jobOf', () => {
  test('從 RunTask 注入的環境變數取得任務', () => {
    expect(jobOf(stopped())).toEqual({ tenantId: 't-1', jobId: 'job-abc123' });
  });
  test('沒有 PA_JOB 的 task(保活等)不處理', () => {
    expect(jobOf(stopped({}, { PA_SG: 'sg', PA_BUCKET: 'b' }))).toBeNull();
  });
  test('格式不對的值不採用(不會拿來組 S3 路徑)', () => {
    expect(jobOf(stopped({}, { PA_JOB: '../../x', PA_TENANT: 't-1' }))).toBeNull();
    expect(jobOf(stopped({}, { PA_JOB: 'job-abc123', PA_TENANT: 'a/b' }))).toBeNull();
  });
});

describe('describeStop', () => {
  test('連不到 ECR:說出是網路問題,並保留原文', () => {
    const m = describeStop(stopped({ stopCode: 'TaskFailedToStart', stoppedReason: ECR_TIMEOUT }));
    expect(m).toContain('連不到 Amazon ECR');
    expect(m).toContain('VPC Block Public Access');
    expect(m).toContain('i/o timeout');
  });
  test('拉不到映像', () => {
    expect(describeStop(stopped({ stopCode: 'TaskFailedToStart', stoppedReason: 'CannotPullContainerError: pull image manifest has been retried 1 time(s)' }))).toContain('無法下載執行映像');
  });
  test('記憶體不足', () => {
    expect(describeStop(stopped({ stopCode: 'EssentialContainerExited', containers: [{ name: 'web-runner', exitCode: 137, reason: 'OutOfMemoryError: Container killed due to memory usage' }] }))).toContain('記憶體不足');
  });
  test('其他:runner 沒寫結果就結束', () => {
    const m = describeStop(stopped({ stopCode: 'EssentialContainerExited', stoppedReason: 'Essential container in task exited', containers: [{ name: 'web-runner', exitCode: 1 }] }));
    expect(m).toContain('回報結果之前就結束');
    expect(m).toContain('exit 1');
  });
});

describe('handleStop', () => {
  test('仍在 running → 落 error,寫出原因', async () => {
    const f = fakeS3({ jobId: 'job-abc123', state: 'running', updatedAt: '2026-11-20T02:46:14Z', message: '網頁探索 task 已啟動' });
    const r = await handleStop(stopped({ stopCode: 'TaskFailedToStart', stoppedReason: ECR_TIMEOUT }), f.deps);
    expect(r).toBe('marked:error');
    const st = JSON.parse(f.store.get(f.key)!);
    expect(st.state).toBe('error');
    expect(st.message).toContain('連不到 Amazon ECR');
  });

  test('runner 已寫出結果(pass / fail / cancelled)→ 不動', async () => {
    for (const state of ['pass', 'fail', 'cancelled', 'error']) {
      const f = fakeS3({ jobId: 'job-abc123', state, updatedAt: '2026-11-20T02:46:14Z', message: 'done' });
      expect(await handleStop(stopped({ stopCode: 'EssentialContainerExited' }), f.deps)).toBe(`skip:already-${state}`);
      expect(JSON.parse(f.store.get(f.key)!).state).toBe(state);
    }
  });

  test('不是 STOPPED、不是我們的 task、沒有狀態檔 → 不動', async () => {
    const f = fakeS3();
    expect(await handleStop({ detail: { ...stopped().detail!, lastStatus: 'RUNNING' } }, f.deps)).toBe('skip:not-stopped');
    expect(await handleStop(stopped({}, { PA_SG: 'x' }), f.deps)).toBe('skip:not-a-job-runner');
    expect(await handleStop(stopped(), f.deps)).toBe('skip:no-status');
    expect(f.store.size).toBe(0);
  });
});
