import { describe, expect, test } from 'vitest';
import { describeSession, sweep, type SessionInfo } from '../lambda/engine/windowsWatch.js';

const NOW = Date.parse('2026-12-04T01:50:00Z');

/** 只夠這組測試用的假 S3(status.json 的讀與條件寫)。 */
function fakeS3(initial?: unknown) {
  const store = new Map<string, string>();
  const key = 'tenants/default/jobs/job-mx8b7euz-2ioxow/status.json';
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
  return { store, key, deps: { bucket: 'b', s3For: async () => client as never, now: NOW } };
}

/** 2026-12-04 實際的 session(新楓之谷):10 分鐘後 ERROR / placementTimeout。 */
const PLACEMENT: SessionInfo = {
  Description: 'job-mx8b7euz-2ioxow', UserId: 'default', Status: 'ERROR', StatusReason: 'placementTimeout',
  LastUpdatedAt: new Date('2026-12-04T01:43:02Z'),
};

describe('describeSession', () => {
  test('placementTimeout:說出是 AWS 沒有可用主機、不是遊戲問題,並保留原文', () => {
    const m = describeSession(PLACEMENT);
    expect(m).toContain('沒有可用的 Windows GPU 主機');
    expect(m).toContain('不是遊戲的問題');
    expect(m).toContain('placementTimeout');
  });
  test('TERMINATED / applicationExit:回報前就結束', () => {
    expect(describeSession({ Status: 'TERMINATED', StatusReason: 'applicationExit' })).toContain('回報結果之前就結束');
  });
});

describe('sweep', () => {
  test('任務還在 running → 落成 error 並寫出原因', async () => {
    const f = fakeS3({ jobId: 'job-mx8b7euz-2ioxow', state: 'running', message: 'Windows GPU 主機(GameLift Streams)啟動中', updatedAt: '2026-12-04T01:33:02Z' });
    expect(await sweep([PLACEMENT], f.deps)).toEqual(['job-mx8b7euz-2ioxow:marked:error']);
    const st = JSON.parse(f.store.get(f.key)!);
    expect(st.state).toBe('error');
    expect(st.message).toContain('placementTimeout');
  });
  test('runner 已寫出結果(終態)→ 不動', async () => {
    const f = fakeS3({ jobId: 'job-mx8b7euz-2ioxow', state: 'fail', updatedAt: '2026-12-04T01:40:00Z' });
    expect(await sweep([{ ...PLACEMENT, Status: 'TERMINATED', StatusReason: 'applicationExit' }], f.deps)).toEqual(['job-mx8b7euz-2ioxow:skip']);
    expect(JSON.parse(f.store.get(f.key)!).state).toBe('fail');
  });
  test('剛結束(< 2 分鐘,runner 可能正在寫終態)、太舊、ACTIVE、格式不對的都略過', async () => {
    const f = fakeS3({ jobId: 'job-mx8b7euz-2ioxow', state: 'running', updatedAt: '2026-12-04T01:33:02Z' });
    const r = await sweep([
      { ...PLACEMENT, LastUpdatedAt: new Date(NOW - 30_000) },
      { ...PLACEMENT, LastUpdatedAt: new Date(NOW - 3 * 3_600_000) },
      { ...PLACEMENT, Status: 'ACTIVE' },
      { ...PLACEMENT, Description: '../x' },
    ], f.deps);
    expect(r).toEqual([]);
    expect(JSON.parse(f.store.get(f.key)!).state).toBe('running');
  });
});

describe('orderLocations(多地區備援)', () => {
  test('主要地區優先,其餘照原順序,去重去空值', async () => {
    const { orderLocations } = await import('../lambda/engine/windowsHost.js');
    expect(orderLocations(['us-east-2', 'us-west-2', '', 'us-east-2'], 'us-west-2')).toEqual(['us-west-2', 'us-east-2']);
    expect(orderLocations(['us-east-2'], 'us-west-2')).toEqual(['us-east-2']);
    expect(orderLocations([], 'us-west-2')).toEqual([]);
    // 有偏好順序(主要地區缺貨時)照偏好;偏好裡不是 ACTIVE 的地區略過
    expect(orderLocations(['us-west-2', 'us-east-2'], 'us-west-2', ['us-east-2', 'us-west-2'])).toEqual(['us-east-2', 'us-west-2']);
    expect(orderLocations(['us-west-2'], 'us-west-2', ['us-east-2'])).toEqual(['us-west-2']);
  });
});
