import { describe, expect, test } from 'vitest';
// @ts-expect-error 無 .d.ts 的 .mjs 匯入
const at = await import('../../agent/agentTeam.mjs');
// @ts-expect-error 無 .d.ts 的 .mjs 匯入
const cs = await import('../../agent/converseShape.mjs');

/**
 * Converse 請求被拒時的退路(2026-12-01 us-west-2 逐一實呼的真實錯誤訊息)。
 * 舊版只比對 /cache/,而多數模型回的是「...did not allow prompt caching」(caching 不含 cache),
 * 決策 / 輔助 Agent 對 Qwen、DeepSeek、MiniMax、GLM、Mistral、Gemma、gpt-oss、Grok 每步都失敗。
 */
const CACHE_DENIED = Object.assign(new Error('You invoked an unsupported model or your request did not allow prompt caching. See the documentation for more information.'), { name: 'AccessDeniedException' });
const TEMP_DENIED = Object.assign(new Error("This model doesn't support the temperature field. Remove temperature and try again."), { name: 'ValidationException' });

describe('converseShape 錯誤分類', () => {
  test('prompt 快取被拒(caching / cachePoint)', () => {
    expect(cs.isPromptCacheError(CACHE_DENIED)).toBe(true);
    expect(cs.isPromptCacheError(new Error('cachePoint is not supported'))).toBe(true);
    expect(cs.isPromptCacheError(TEMP_DENIED)).toBe(false);
  });
  test('不收獨立 system:兩種說法都算', () => {
    expect(cs.isRoleAlternationError(new Error('Conversation roles must alternate user/assistant/user/assistant/...'))).toBe(true);
    expect(cs.isRoleAlternationError(new Error("This model doesn't support system messages. Try again without a system message"))).toBe(true);
    expect(cs.isRoleAlternationError(TEMP_DENIED)).toBe(false);
  });
});

class FakeConverse { constructor(public input: { modelId: string; system?: Array<{ text: string }>; messages: Array<{ content: Array<Record<string, unknown>> }>; inferenceConfig: Record<string, unknown> }) {} }

describe('決策 Agent:同一個模型連續拒收兩項也能退到可用的形狀', () => {
  test('先拒 cachePoint、再拒 temperature → 第三次成功;之後直接用可用的形狀', async () => {
    const calls: FakeConverse[] = [];
    const bedrock = {
      send: async (cmd: FakeConverse) => {
        calls.push(cmd);
        const hasCache = cmd.input.messages[0]!.content.some((c) => 'cachePoint' in c);
        if (hasCache) throw CACHE_DENIED;
        if ('temperature' in cmd.input.inferenceConfig) throw TEMP_DENIED;
        return { output: { message: { content: [{ text: '{"action":"tap","element":1,"goal":"開始","expect":"進入遊戲"}' }] } }, usage: { inputTokens: 10, outputTokens: 5 } };
      },
    };
    const team = at.createAgentTeam({
      bedrock,
      ConverseCommand: FakeConverse,
      agentModel: 'qwen.qwen3-235b-a22b-2507-v1:0',
      subagentModel: '',
      task: '1. 進入大廳\n2. 開始遊戲',
      controlsPrompt: '可用動作只有:tap',
      put: async () => {},
      prefix: 'p',
      timeoutMs: 1000,
    });
    const args = {
      observation: { screen: '大廳', seen: '有開始按鈕' },
      elements: [{ id: 1, label: 'START', x: 500, y: 900, kind: 'button' }],
      suggestion: { action: 'tap', target: 'START' },
      screenChanged: true,
      allowedActions: ['tap', 'done'],
      dims: { cw: 1000, ch: 2000 },
    };
    const r = await team.decideAction({ ...args, index: 0 });
    expect(r?.cmd).toMatchObject({ action: 'tap', x: 500, y: 900 });
    expect(calls).toHaveLength(3);
    const last = calls[2]!.input;
    expect(last.messages[0]!.content.some((c) => 'cachePoint' in c)).toBe(false);
    expect('temperature' in last.inferenceConfig).toBe(false);

    // 第二步:記住了,不再先送會被拒的形狀。
    await team.decideAction({ ...args, index: 1 });
    expect(calls).toHaveLength(4);
  });
});
