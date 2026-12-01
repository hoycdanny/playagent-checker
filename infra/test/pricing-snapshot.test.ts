import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { isPriceable, resolvePrice } from '../lambda/api/pricing.js';

/**
 * 單價表 = 官方價(逐筆)。
 *
 * fixtures/bedrock-prices-us-west-2.json 是官方價的快照:AWS Price List API
 * (AmazonBedrock / AmazonBedrockFoundationModels,us-west-2,On-demand Standard tier);
 * Price List 還沒有資料的新模型,改用官方 model card / 定價頁的數字(每筆有 source)。
 * 鍵是平台實際呼叫的 id(只有 inference profile 的模型 = us. 前綴,能 on-demand 的 = 原始 id)。
 *
 * 更新價格:重抓官方價 → 更新快照 → 改 pricing.ts 到這支測試通過。
 */
interface Official {
  in_r: number; out_r: number; cw_r?: number; cr_r?: number;
  in_g?: number; out_g?: number; cw_g?: number; cr_g?: number;
  source: string;
}
const here = dirname(fileURLToPath(import.meta.url));
const snap = JSON.parse(readFileSync(join(here, 'fixtures', 'bedrock-prices-us-west-2.json'), 'utf8')) as {
  models: Record<string, Official>;
};
const rows = Object.entries(snap.models);

describe('單價表 = 官方價快照(us-west-2 on-demand standard)', () => {
  test('快照不是空的', () => {
    expect(rows.length).toBeGreaterThan(80);
  });

  test.each(rows)('%s', (id, o) => {
    expect(isPriceable(id), `${id} 不在單價表`).toBe(true);
    const p = resolvePrice(id);
    expect(p.inputPerM, 'input').toBeCloseTo(o.in_r, 6);
    expect(p.outputPerM, 'output').toBeCloseTo(o.out_r, 6);
    if (o.cw_r !== undefined) expect(p.cacheWritePerM, 'cache write').toBeCloseTo(o.cw_r, 6);
    if (o.cr_r !== undefined) expect(p.cacheReadPerM, 'cache read').toBeCloseTo(o.cr_r, 6);
    // 官方 Global 價比區域價便宜 → 介面要能標「區域價」並帶出 Global 價。
    if (o.in_g !== undefined && o.out_g !== undefined && (o.in_g < o.in_r - 1e-9 || o.out_g < o.out_r - 1e-9)) {
      expect(p.globalPrice?.inputPerM, 'global input').toBeCloseTo(o.in_g, 6);
      expect(p.globalPrice?.outputPerM, 'global output').toBeCloseTo(o.out_g, 6);
    } else {
      expect(p.globalPrice, 'no cheaper global price').toBeUndefined();
    }
    expect(p.estimated, 'official price must not be marked estimated').toBeUndefined();
  });

  test.each(rows.filter(([, o]) => o.in_g !== undefined && o.out_g !== undefined))('%s 用 global. 前綴呼叫 = 官方 Global 價', (id, o) => {
    const g = resolvePrice(`global.${id.replace(/^us\./, '')}`);
    expect(g.inputPerM).toBeCloseTo(o.in_g!, 6);
    expect(g.outputPerM).toBeCloseTo(o.out_g!, 6);
    if (o.cr_g !== undefined) expect(g.cacheReadPerM).toBeCloseTo(o.cr_g, 6);
  });
});
