import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, test, vi } from 'vitest';
// @ts-expect-error 無 .d.ts 的 .mjs 匯入
const wc = await import('../../agent/webClipRecorder.mjs');
const lv = await import('../../agent/liveVideo.mjs');

/** 假 ffmpeg:記下寫進 stdin 的幀數,stdin.end() 後以 code 結束。 */
function fakeSpawn(code = 0) {
  const procs: Array<{ frames: number; out: string; ended: boolean }> = [];
  const spawn = (_bin: string, args: string[]) => {
    const rec = { frames: 0, out: args[args.length - 1]!, ended: false };
    procs.push(rec);
    const p = new EventEmitter() as EventEmitter & { stdin: EventEmitter & { write: (b: Buffer) => void; end: () => void }; stderr: EventEmitter; kill: () => void };
    const stdin = new EventEmitter() as EventEmitter & { write: (b: Buffer) => void; end: () => void };
    stdin.write = () => { rec.frames++; };
    stdin.end = () => { rec.ended = true; setTimeout(() => p.emit('close', code), 0); };
    p.stdin = stdin;
    p.stderr = new EventEmitter();
    p.kill = () => p.emit('close', 255);
    return p;
  };
  return { spawn, procs };
}

afterEach(() => { vi.useRealTimers(); });

describe('Web 錄影分段', () => {
  test('檔名與 Android / Windows 同格式(API 與播放器認得)', () => {
    const name = wc.segmentName(1796026947230);
    expect(name).toBe('s1796026947230.mp4');
    expect(lv.segTime(name)).toBe(1796026947230);
  });

  test('固定 FPS:靜止畫面也照時間寫幀,2 秒一段,上傳到 live/;stop 會補上最後不滿一段的', async () => {
    vi.useFakeTimers();
    let t = 1_796_000_000_000;
    const { spawn, procs } = fakeSpawn();
    const puts: Array<{ key: string; type: string; bytes: number }> = [];
    const rec = wc.createClipRecorder({
      put: async (key: string, body: Buffer, type: string) => { puts.push({ key, type, bytes: body.length }); },
      prefix: 'tenants/t/jobs/j', spawn, now: () => t,
      readFile: async () => Buffer.from('mp4'), unlink: async () => {}, dir: '/tmp',
    });
    rec.start();
    rec.feed(Buffer.from('jpeg-1').toString('base64')); // 之後不再有新幀(靜止頁面)
    for (let i = 0; i < 25; i++) { t += 100; await vi.advanceTimersByTimeAsync(100); }
    expect(procs[0]!.frames).toBe(20); // 2 秒 × 10 fps
    expect(procs[0]!.ended).toBe(true);
    expect(procs[1]!.frames).toBeGreaterThan(0);
    const stopping = rec.stop();
    await vi.runAllTimersAsync();
    await stopping;
    expect(puts.map((p) => p.key)).toEqual([
      `tenants/t/jobs/j/live/${wc.segmentName(1_796_000_000_100)}`,
      expect.stringMatching(/^tenants\/t\/jobs\/j\/live\/s\d{13}\.mp4$/),
    ]);
    expect(puts.every((p) => p.type === 'video/mp4')).toBe(true);
    expect(rec.uploaded).toBe(2);
  });

  test('還沒有任何幀時不開 ffmpeg', async () => {
    vi.useFakeTimers();
    const { spawn, procs } = fakeSpawn();
    const rec = wc.createClipRecorder({ put: async () => {}, prefix: 'p', spawn, readFile: async () => Buffer.from('x'), unlink: async () => {} });
    rec.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(procs).toHaveLength(0);
    await rec.stop();
  });

  test('ffmpeg 連續失敗 → 停用錄影,不再嘗試(測試照常跑)', async () => {
    vi.useFakeTimers();
    const { spawn, procs } = fakeSpawn(1);
    const logs: string[] = [];
    const rec = wc.createClipRecorder({ put: async () => {}, prefix: 'p', spawn, segmentMs: 200, maxFailures: 3, log: (m: string) => logs.push(m), readFile: async () => Buffer.from('x'), unlink: async () => {} });
    rec.start();
    rec.feed(Buffer.from('f').toString('base64'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(rec.dead).toBe(true);
    const opened = procs.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(procs.length).toBe(opened);
    expect(logs.some((l) => l.includes('停用 Web 錄影'))).toBe(true);
    await rec.stop();
  });

  test('ffmpeg 參數:mjpeg 管線輸入、偶數尺寸、H.264 + faststart', () => {
    const a = wc.ffmpegArgs('/tmp/x.mp4', 10).join(' ');
    expect(a).toContain('-f image2pipe -framerate 10 -c:v mjpeg -i -');
    expect(a).toContain('scale=trunc(iw/2)*2:trunc(ih/2)*2');
    expect(a).toContain('-c:v libx264');
    expect(a).toContain('+faststart');
    expect(a.endsWith('/tmp/x.mp4')).toBe(true);
  });
});
