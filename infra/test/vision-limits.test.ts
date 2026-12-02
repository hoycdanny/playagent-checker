import { describe, expect, test } from 'vitest';
// @ts-expect-error 無 .d.ts 的 .mjs 匯入
const it = await import('../../agent/imageTools.mjs');

/**
 * 送 Claude 的圖不能超過它的看圖上限(長邊 1568 px / ~1.15 MP),否則模型端會再縮,
 * 回的像素座標落在縮小後那張圖上。2026-12-01 job-mx5cse88-bq6kd1(3088×1440 平板):
 * 送 2128×980 → Sonnet 4.6 點擊座標整組 ×0.737,OK 鈕連點 20 次都點在左上方。
 */
describe('看圖尺寸上限', () => {
  test('沒有上限的模型(Qwen / Kimi / UI-TARS):維持 smart-resize 2.1 MP', () => {
    expect(it.smartResizeDims(1440, 3088)).toEqual([980, 2128]);
    expect(it.visionLimitsFor('us.moonshotai.kimi-k3')).toBeNull();
    expect(it.visionLimitsFor('qwen.qwen3-vl-235b-a22b')).toBeNull();
    expect(it.visionLimitsFor('uitars')).toBeNull();
  });

  test('Claude:縮到長邊 1568 / 1.15 MP 以內,等比', () => {
    const lim = it.visionLimitsFor('us.anthropic.claude-sonnet-4-6');
    expect(lim).toEqual({ maxEdge: 1568, maxPixels: 1_150_000 });
    expect(it.visionLimitsFor('global.anthropic.claude-opus-4-7')).toEqual(lim);
    const [h, w] = it.smartResizeDims(1440, 3088, lim);
    expect([w, h]).toEqual([1568, 731]);
    expect(it.fitsVisionLimits(w, h, lim)).toBe(true);
    expect(Math.abs(w / h - 3088 / 1440)).toBeLessThan(0.01);
    // 直向手機
    const [ph, pw] = it.smartResizeDims(2400, 1080, lim);
    expect(Math.max(pw, ph)).toBeLessThanOrEqual(1568);
    expect(pw * ph).toBeLessThanOrEqual(1_150_000);
  });

  test('本來就在上限內的圖不動(Web 1280×800)', () => {
    const lim = it.visionLimitsFor('us.anthropic.claude-sonnet-4-6');
    expect(it.smartResizeDims(800, 1280, lim)).toEqual(it.smartResizeDims(800, 1280));
  });

  test('備援判斷:照 2.1 MP 縮的圖不適合給 Claude', () => {
    const lim = it.visionLimitsFor('us.anthropic.claude-sonnet-4-6');
    expect(it.fitsVisionLimits(2128, 980, lim)).toBe(false);
    expect(it.fitsVisionLimits(2128, 980, null)).toBe(true);
  });
});
