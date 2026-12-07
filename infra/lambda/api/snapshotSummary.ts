import { ConverseCommand, type BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';

/**
 * 快照截圖 → 一段給人看的摘要(快照分頁顯示,管理多份快照時一眼分得出哪份是什麼狀態)。
 *
 * 用便宜的多模態模型(Nova Lite,一張圖約 US$0.0002)。只描述畫面狀態:在哪個畫面、
 * 遊戲進度(等級 / 關卡 / 章節)、看得到的版本號、下載 / 更新是否完成、有沒有未關的彈窗。
 * **不寫帳號名稱、暱稱、玩家 ID 或任何個人資料**(使用者明確不要;截圖裡常有)。
 */
// 實測同一張拉霸截圖:Nova Lite 只寫得出「轉輪畫面、已登入」,Nova Pro 會寫出餘額 14,800,000 與
// 「沒有未關的彈窗」—— 這正是管理快照時要看的。一張圖約 2,100 個輸入 token,Nova Pro 約 US$0.002。
export const SNAPSHOT_SUMMARY_MODEL = 'us.amazon.nova-pro-v1:0';

const PROMPT = `這是一個遊戲在「存成快照」那一刻的畫面。請用繁體中文、照下面三行的格式輸出,每行一句,寫畫面上真的看得到的具體內容:
畫面:目前在哪個畫面,寫出畫面上的標題或主要按鈕文字(例如「主選單,有 Start Game、Options」「拉霸機台『XXX』的轉輪畫面」「啟動器,顯示下載完成」)
進度:看得到的等級、關卡、章節、金幣 / 餘額、版本號、下載進度;沒有就寫「看不出」
狀態:是否已登入(只寫「已登入」「未登入」或「看不出」),以及有沒有還沒關掉的彈窗、公告或錯誤訊息
規則:不要寫帳號名稱、暱稱、玩家 ID、電子郵件或任何個人資料;看不出來的寫「看不出」,不要猜;不要寫「這是一張截圖」之類的開場白。`;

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
  // 保留換行(三行:畫面 / 進度 / 狀態),只壓掉行內多餘空白與空行。
  const text = (res.output?.message?.content ?? []).map((c) => c.text ?? '').join('')
    .split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  return text ? { text: text.slice(0, 600), modelId: SNAPSHOT_SUMMARY_MODEL } : null;
}
