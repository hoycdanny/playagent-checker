import { ConverseCommand, type BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';

/**
 * 快照截圖 → 一段給人看的摘要(快照分頁顯示,管理多份快照時一眼分得出哪份是什麼狀態)。
 *
 * 用便宜的多模態模型(Nova Lite,一張圖約 US$0.0002)。只描述畫面狀態:在哪個畫面、
 * 遊戲進度(等級 / 關卡 / 章節)、看得到的版本號、下載 / 更新是否完成、有沒有未關的彈窗。
 * **不寫帳號名稱、暱稱、玩家 ID 或任何個人資料**(使用者明確不要;截圖裡常有)。
 */
export const SNAPSHOT_SUMMARY_MODEL = 'us.amazon.nova-lite-v1:0';

const PROMPT = `這是一個遊戲測試環境「存成快照」那一刻的畫面截圖。用繁體中文寫 2~3 句摘要,讓測試人員日後一眼知道這份快照是什麼狀態:
- 目前在哪個畫面(例如:主選單、大廳、世界地圖、關卡中、登入畫面、啟動器、下載中)
- 看得到的遊戲進度(等級、關卡、章節)、版本號、下載或更新是否完成、是否還有沒關掉的彈窗或公告
- 是否看起來已經登入(只說「已登入」或「未登入」)
規則:不要寫帳號名稱、暱稱、玩家 ID、電子郵件或任何個人資料;看不出來的就不要猜;只輸出摘要本身,不要前言。`;

/** 從檔頭判斷圖片格式(live 幀沒有副檔名:Web 是 JPEG、其他是 PNG)。 */
export function imageFormatOf(b: Uint8Array): 'png' | 'jpeg' | 'webp' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'webp';
  return null;
}

export async function describeSnapshotShot(
  bedrock: Pick<BedrockRuntimeClient, 'send'>,
  bytes: Uint8Array,
): Promise<{ text: string; modelId: string } | null> {
  const format = imageFormatOf(bytes);
  // Bedrock 單張圖上限 3.75 MB;超過就不做(截圖通常幾百 KB)。
  if (!format || bytes.length > 3_700_000) return null;
  const res = (await bedrock.send(new ConverseCommand({
    modelId: SNAPSHOT_SUMMARY_MODEL,
    messages: [{ role: 'user', content: [{ image: { format, source: { bytes } } }, { text: PROMPT }] }],
    inferenceConfig: { maxTokens: 300, temperature: 0.2 },
  }))) as { output?: { message?: { content?: Array<{ text?: string }> } } };
  const text = (res.output?.message?.content ?? []).map((c) => c.text ?? '').join('').replace(/\s+/g, ' ').trim();
  return text ? { text: text.slice(0, 600), modelId: SNAPSHOT_SUMMARY_MODEL } : null;
}
