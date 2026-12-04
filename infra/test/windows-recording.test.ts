import { describe, expect, test } from 'vitest';
// @ts-expect-error 無 .d.ts 的 .mjs 匯入
const rec = await import('../../agent/windowsRecorder.mjs');
// @ts-expect-error 無 .d.ts 的 .mjs 匯入
const wl = await import('../../agent/windowsLogs.mjs');

/**
 * Windows 整場錄影(畫面 gdigrab + 聲音 WASAPI loopback)與逐步主機 log。
 * 2026-12-04(job-mx8pn39c,SuperTux):遊戲有聲音(主機音量表 34/34 步量到),但回放沒有聲音、
 * 「完整日誌」只有 host.ps1 的 6 段 —— runner 開始跑之後就沒有任何 log。
 */
describe('Windows 錄影合成', () => {
  test('錄影走 gdigrab 固定影格率(靜止畫面也照牆鐘時間取樣,才能和聲音對齊)', () => {
    const a: string[] = rec.recordArgs('v.mp4', 10);
    expect(a).toContain('gdigrab');
    expect(a.join(' ')).toContain('-framerate 10');
    expect(a[a.length - 1]).toBe('v.mp4');
  });
  test('聲音比畫面晚開始 → adelay 補同樣長度;沒延遲就不加濾鏡', () => {
    expect(rec.muxArgs('v.mp4', 'a.wav', 'o.mp4', 812).join(' ')).toContain('adelay=812:all=1');
    expect(rec.muxArgs('v.mp4', 'a.wav', 'o.mp4', 0).join(' ')).not.toContain('adelay');
    expect(rec.muxArgs('v.mp4', 'a.wav', 'o.mp4').slice(-1)[0]).toBe('o.mp4');
  });
});

describe('Windows 主機 log', () => {
  test('行格式與 logcat(-v epoch)相同,前端 LogcatView 解析得到', () => {
    const line: string = wl.logLine(1796399237258, 'E', 'proc', 'x\ny', 42);
    expect(line).toBe('1796399237.258  42  0  E  proc: x y');
    expect(/^\s*(\d{9,}\.\d+)\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s+(.*?)\s*:\s?(.*)$/.test(line)).toBe(true);
  });
  test('序號與 host.ps1 錯開(host.ps1 從 000001 起)', () => {
    expect(wl.SEQ_BASE).toBeGreaterThanOrEqual(100000);
  });
  test('程序快照:CPU 用兩輪差值算使用率;沒有回應標 E', () => {
    const p = { name: 'supertux2', pid: 1, cpuSec: 12, wsMB: 300, privMB: 280, threads: 20, handles: 400, responding: true };
    expect(wl.procLine(p, { cpuSec: 10, at: 0 }, 4000).text).toContain('cpu=50%');
    expect(wl.procLine({ ...p, responding: false }, undefined, 0).level).toBe('E');
  });
  test('事件等級與 runner 行等級', () => {
    expect(wl.eventLevel(1)).toBe('F');
    expect(wl.eventLevel(2)).toBe('E');
    expect(wl.eventLevel(3)).toBe('W');
    expect(wl.runnerLevel('[record] 合成聲音失敗', false)).toBe('W');
    expect(wl.runnerLevel('第 3 步', false)).toBe('I');
    expect(wl.runnerLevel('x', true)).toBe('E');
  });
  test('收集:runner 行 + 程序 + 新事件(舊事件不重複),寫到 devlogs/host/', async () => {
    const store: Record<string, string> = {};
    let t = Date.parse('2026-12-04T10:00:00Z');
    const logs = wl.createWindowsLogs({
      client: {
        procInfo: async () => [{ name: 'game', pid: 7, cpuSec: 1, wsMB: 10, privMB: 9, threads: 3, handles: 50, responding: true }],
        events: async () => [
          { t: '2026-12-04T09:00:00Z', level: 2, log: 'Application', source: 'Old', id: 1, msg: 'old' },
          { t: '2026-12-04T10:00:05Z', level: 2, log: 'Application', source: 'Application Error', id: 1000, msg: 'game.exe crashed' },
        ],
      },
      put: async (k: string, b: string) => { store[k] = b; },
      prefix: 'p',
      now: () => t,
    });
    try {
      console.log('hello from runner');
      t += 10_000;
      await logs.collect(3);
    } finally {
      logs.restore();
    }
    const text = store['p/devlogs/host/100000.txt']!;
    expect(text).toContain('runner: hello from runner');
    expect(text).toContain('proc: game');
    expect(text).toContain('Application-Error: [Application #1000] game.exe crashed');
    expect(text).not.toContain('old');
  });
});
