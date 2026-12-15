#!/usr/bin/env node
/**
 * Web 探索 runner —— 跑在 ECS Fargate task 容器內(headless Chromium via Playwright)。
 *
 * 與 explorationRunner.mjs(Device Farm 真機)同架構:screenshot → Bedrock VLM 決策 → act 迴圈,
 * 每步把截圖 / step / trace / annotated / 增量記憶地圖寫回 S3(前端即時呈現),結束寫 report + 終態。
 * 差別只在裝置驅動層:用 PlaywrightClient(瀏覽器)取代 AppiumClient(真機)。
 *
 * 座標:沿用 smart-resize(imageTools.resizeToSmartB64)—— 送模型的圖 == 模型座標基準,
 * 模型回像素後除以 smart 尺寸得比例、再乘視埠尺寸 → 視埠像素 → page.mouse.click。
 *
 * 環境變數(engine 起 Fargate task 時注入):
 *   PA_URL      起始網址(必填;engine 已從 case/app 解析)
 *   PA_JOB / PA_TENANT / PA_BUCKET / PA_PREFIX   S3 位置
 *   PA_VLM      VLM modelId
 *   PA_TASK     測試/探索目標文字
 *   PA_APP      appId(記憶地圖用)
 *   PA_MAXSTEPS 步數上限(預設 30)
 *   PA_VIEWPORT (選)WxH,預設 1280x800
 */
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command, CopyObjectCommand } from '@aws-sdk/client-s3';
import { BedrockRuntimeClient, InvokeModelCommand, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { applyEdits, createOperatorChannel, hintsPromptSection, loadAppMemory, operatorTurnNote, routesPromptSection, routeTurnNote, screenHintsFor, operatorGestureCmd, POINT_ONLY_TEXT, DRAG_ONLY_TEXT } from './operatorMemory.mjs';
import { foldSystemIntoFirstUser, isRoleAlternationError } from './converseShape.mjs';
import { accumulate, addUsage, createUsageLedger, mergeByModel, usageFromAnthropic, usageFromConverse } from './tokenUsage.mjs';
import { PlaywrightClient } from './playwrightClient.mjs';
import { parseNetworkCondition } from './networkConditions.mjs';
import { normalizeKey, KEY_IDS } from './keyNames.mjs';
import { magickAvailable, annotateTapB64, pHashHex, pHashHamming, resizeToSmartB64, visionLimitsFor, fitsVisionLimits } from './imageTools.mjs';
import { loadAppCredentials, substituteText } from './secretsResolver.mjs';
import { createLoopGuard } from './loopGuard.mjs';
import { createAgentTeam, normalizeElements, VISION_ELEMENTS_NOTE } from './agentTeam.mjs';
import { createBrowserLogs } from './browserLogs.mjs';
import { createTakeover, takeoverDeviceCmd } from './takeover.mjs';
import { createDomRunner } from './domChecks.mjs';
import { evidencePromptSection, evidenceFields } from './evidenceProtocol.mjs';
import { languageDirective, runnerText } from './localeText.mjs';
import { upsertPage, recordTransition, recordMiss, recordSelfOp, recordWrongTransition, compactStructure, resolveEditIds, resolveHintIds } from './memoryGraph.mjs';
import { opFromCmd } from './reflex.mjs';
import { createMemoryTrace } from './memoryTrace.mjs';
import { createClipRecorder } from './webClipRecorder.mjs';
import { createCostMeter, loadCostPlan } from './costMeter.mjs';
import { summarizeWebState } from './webSnapshot.mjs';
import { createSnapshotWatch } from './snapshotRequest.mjs';
import { writeSnapshotRecord } from './snapshotRecord.mjs';
/** 手動建立快照的訊號(loadSnapshotSettings 讀 job.json 後建立)。 */
let snapWatch = { active: false, minutes: 0, requested: async () => false, expired: () => false };

const START_URL = process.env.PA_URL || 'https://example.com';
const JOB = process.env.PA_JOB;
const BUCKET = process.env.PA_BUCKET;
const PREFIX = process.env.PA_PREFIX;
const APP_ID = process.env.PA_APP || '';
const DATA_REGION = process.env.PA_DATA_REGION || process.env.AWS_REGION || 'us-west-2';
// Web runner 無 UI-TARS 路徑(UI-TARS 為行動 GUI 微調,且 web task role 無 SageMaker 權限)。
// 'uitars' 為 SageMaker 定位哨兵 id,非 Bedrock 可呼叫模型;web 一律回退到真實 Bedrock 通用 VLM。
const BEDROCK_VLM_FALLBACK = 'qwen.qwen3-vl-235b-a22b';
const _vlmRaw = process.env.PA_VLM || 'us.anthropic.claude-sonnet-4-6';
const VLM = _vlmRaw === 'uitars' ? BEDROCK_VLM_FALLBACK : _vlmRaw;
// 決策 Agent(agent seat)/ 輔助 Agent(subagent seat)模型;engine 依任務設定注入,空 = 不啟用。
// 與 Device Farm runner 共用 agentTeam.mjs,語意完全一致:
//   視覺 Agent(VLM)看圖並列出可操作元件 → 決策 Agent 選動作 → 輔助 Agent 背景核對效果與完成宣告。
// 兩個都留空時,行為退回原本的「單一 VLM 同時判座標+決策」,不影響既有任務。
const AGENT_MODEL = (process.env.PA_AGENT_MODEL || '').trim();
const SUBAGENT_MODEL = (process.env.PA_SUBAGENT_MODEL || '').trim();
// 任務目標:保持原樣送 AI(含任何 ${key} 佔位符)。真值只在 type 到頁面那一刻替換,不改寫 TASK。
const TASK = process.env.PA_TASK || '探索這個網頁應用:穿透開場彈窗/公告,進入主要功能並操作,盡量走遍不同畫面。';
// 提交任務時的 UI 語系(engine 寫進 context.json);未設 = zh-Hant(prompt 與舊版逐位元相同)。
let LOCALE = '';
// 步數上限:PA_MAXSTEPS 未設或 <=0 代表「無上限」(跑到 done / 死循環 / 取消 / 連續失敗才停)。
const _maxStepsRaw = Number(process.env.PA_MAXSTEPS || 0);
const MAX_STEPS = Number.isFinite(_maxStepsRaw) && _maxStepsRaw > 0 ? _maxStepsRaw : Infinity;
const [VP_W, VP_H] = (process.env.PA_VIEWPORT || '1280x800').split('x').map((n) => Number(n) || 0);
// 弱網條件,例:'latency=1000'、'latency=1000,down=400,up=200'、'offline'。空 = 不施加。
const NETWORK_SPEC = (process.env.PA_NETWORK || '').trim();
const CONSEC_FAIL_LIMIT = 3;
// runner 版本(寫進報告表頭 Test Engine Version)。
const RUNNER_VERSION = 'web-runner/2.0 (evidence-v1)';

const s3 = new S3Client({ region: DATA_REGION });
const bedrock = new BedrockRuntimeClient({ region: DATA_REGION });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAGICK = magickAvailable();

async function s3put(key, body, contentType) {
  meter?.countPut(typeof body === 'string' ? Buffer.byteLength(body) : (body?.length ?? 0));
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body, ContentType: contentType }));
}
function pngSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  if (!w || !h) return null;
  return { w, h };
}
// 取消:測試人員按「停止」→ API 寫 cancel.json。看到之後就不再把狀態寫回 running。
let cancelSeen = false;
let cancelCheckedAt = 0;
async function cancelRequested(maxAgeMs = 0) {
  if (cancelSeen) return true;
  if (maxAgeMs && Date.now() - cancelCheckedAt < maxAgeMs) return false;
  cancelCheckedAt = Date.now();
  try { await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `${PREFIX}/cancel.json` })); cancelSeen = true; } catch { /* 沒有取消 */ }
  return cancelSeen;
}
async function writeStatus(state, message, steps) {
  if (state === 'running' && await cancelRequested(3000)) return;
  await s3put(`${PREFIX}/status.json`,
    JSON.stringify({ jobId: JOB, state, message, steps: steps ?? 0, updatedAt: new Date().toISOString() }),
    'application/json').catch(() => {});
}

// ── VLM 決策(對齊 explorationRunner,但 prompt 改成「網頁」語意)──
// 網頁 runner(PlaywrightClient)實際支援的動作;controls 開放的觸控手勢(move/combo/pinch)在網頁上無效。
const WEB_ACTIONS = ['tap', 'hold', 'swipe', 'type', 'key', 'back', 'wait', 'done'];
function buildSystemPrompt(knowledge, evidence, controls = null) {
  // 測試腳本指定了操作方式(鍵盤 / 滑鼠 / 按鍵對應)→ 用權威段落取代通用的鍵盤說明,JSON 也只列可用的動作與鍵。
  const actions = controls ? WEB_ACTIONS.filter((a) => controls.allowedActions.includes(a)) : WEB_ACTIONS.filter((a) => a !== 'hold');
  const mappedKeys = controls && Array.isArray(controls.keys) ? controls.keys.map((k) => k.key).filter((k) => KEY_IDS.includes(k)) : [];
  const keyEnum = mappedKeys.length ? mappedKeys.join('|') : 'up|down|left|right|enter|space|escape|tab|shift|z|x|w|a|s|d|…';
  const keyboardSection = controls
    ? `\n${controls.prompt}\n` +
      (actions.includes('hold') ? `hold = 滑鼠左鍵在 x,y 按住 holdMs 毫秒再放開。` : '') +
      (actions.includes('key') ? `key 可加 holdMs(按住毫秒,衝刺 / 蓄力才需要;不給 = 一般按一下)。` : '')
    : `【鍵盤操作】網頁遊戲若點擊/滑動都沒反應,很可能只吃鍵盤:用 key 送按鍵。` +
      `可用按鍵:up/down/left/right、enter、space、escape、tab、shift、ctrl、alt、backspace、a~z、0~9,可加 repeat(1~20)連按、holdMs(按住毫秒)。`;
  const base =
    `你是專業網頁應用測試工程師,正在用瀏覽器測試一個網站/網頁遊戲。每一步你會看到一張最新的網頁截圖。` +
    `【座標規則|最重要】座標一律用「你看到的這張截圖的絕對像素」:左上角是 (0,0),往右 x 變大、往下 y 變大,` +
    `右下角就是該張圖的寬與高(該回合訊息會告知尺寸)。請把座標精準對到「按鈕/連結/輸入框本身的正中心」。不要用比例、不要 0~1000。` +
    `這是連續對話,你會記得前幾步做了什麼。每步之後我會給你執行後的最新畫面,據此判斷上一步是否生效:` +
    `若畫面推進→繼續;若沒變→不要重複同座標,改點別的、換座標、或 back/swipe(捲動)。` +
    `策略:網頁常有 Cookie 同意/訂閱彈窗/廣告,積極關閉或接受以進入主要內容。` +
    `【登入處理|重要】若「目標」文字有提供帳號與密碼,遇到登入畫面/彈窗時「必須用該帳密登入」,` +
    `不可關閉登入彈窗、也不要略過登入:先點需要帳密輸入的方式(如「會員」「手機」「帳號登入」等,` +
    `不是 LINE/Facebook/Apple 第三方),再 tap 帳號欄輸入帳號、tap 密碼欄輸入密碼,然後點登入/送出。` +
    `唯有「目標」沒有提供帳密時,才關閉登入彈窗改走訪客/其他路徑。` +
    `需要輸入時,先 tap 輸入框再用 type 輸入(type 會自動送出 Enter)。需要往下看更多內容時用 swipe(垂直)捲動。` +
    // 很多網頁遊戲(2048、射擊、平台跳躍)只監聽鍵盤,滑鼠點擊與拖曳完全沒反應,必須讓模型知道有 key 可用。
    keyboardSection +
    `目標:${TASK}` +
    `先簡短思考(thinking),再給動作。只輸出 JSON:` +
    `{"thinking":"...","action":"${actions.join('|')}","x":<像素>,"y":<像素>,"x2":<像素>,"y2":<像素>,"text":"..."` +
    (actions.includes('key') ? `,"key":"${keyEnum}","repeat":<連按次數>` : '') +
    (actions.includes('key') || actions.includes('hold') ? `,"holdMs":<按住毫秒>` : '') +
    `,"button":"left|right","screen":"畫面名稱"}。` +
    `x/y 是「這張圖的像素座標」。tap 需 x,y(button 預設 left,滑鼠右鍵才給 "right");swipe(捲動/拖曳)需 x,y,x2,y2;type 需 text;` +
    (actions.includes('key') ? `key 需 key(可選 repeat、holdMs);` : '') +
    (actions.includes('hold') ? `hold 需 x,y,holdMs;` : '') +
    `done 只在真正完成目標或完全無法進行時用。` +
    `screen 用精確畫面名描述當前畫面(如「首頁」「登入」「遊戲主畫面」「結算」),不同畫面用不同名稱。`;
  const k = typeof knowledge === 'string' ? knowledge.trim() : '';
  const withEvidence = base + evidencePromptSection(evidence, { subject: '網頁/遊戲', locale: LOCALE });
  return (k ? withEvidence + `\n\n這款應用「類型」的背景知識(參考,畫面以截圖為準):\n${k.slice(0, 4000)}` : withEvidence) + languageDirective(LOCALE);
}
function makeUserTurn(images, text, fmt = 'png') {
  const mediaType = fmt === 'jpeg' ? 'image/jpeg' : 'image/png';
  const content = [];
  for (const b64 of images) if (b64) content.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data: b64 } });
  content.push({ type: 'text', text });
  return { role: 'user', content };
}
function makeAssistantTurn(rawText) { return { role: 'assistant', content: [{ type: 'text', text: rawText }] }; }
function pruneImages(messages, keepLatest = 2) {
  const userIdx = [];
  for (let i = 0; i < messages.length; i++) if (messages[i].role === 'user') userIdx.push(i);
  const keepFrom = userIdx.length - keepLatest;
  let seen = 0;
  for (const i of userIdx) {
    if (seen++ >= keepFrom) continue;
    const textParts = (messages[i].content || []).filter((c) => c.type === 'text');
    messages[i].content = textParts.length > 0 ? textParts : [{ type: 'text', text: '(先前畫面)' }];
  }
  return messages;
}
function channelFor(modelId) {
  const base = String(modelId).replace(/^(us|eu|apac|jp|au|global)\./, '');
  return base.startsWith('anthropic.') ? 'bedrock' : 'converse';
}
function parseCmd(out) {
  const m = /\{[\s\S]*\}/.exec(out || '');
  // 解析失敗 ≠ 模型宣告完成:回 wait 重試(對齊真機 runner;舊版回 done 會被誤判為 pass)。
  try { return m ? JSON.parse(m[0]) : { action: 'wait', duration: 3, thinking: runnerText(LOCALE, 'parseFail'), parseFailed: true }; }
  catch { return { action: 'wait', duration: 3, thinking: runnerText(LOCALE, 'parseFailJson'), parseFailed: true }; }
}
function toConverseMessages(messages) {
  return messages.map((m) => ({
    role: m.role,
    content: (m.content || []).map((c) => {
      if (c.type === 'image' && c.source?.data) {
        const format = c.source.media_type === 'image/jpeg' ? 'jpeg' : 'png';
        return { image: { format, source: { bytes: Buffer.from(c.source.data, 'base64') } } };
      }
      return { text: c.type === 'text' ? c.text : '(先前畫面)' };
    }),
  }));
}
/** 拒收獨立 system 回合的模型(與 explorationRunner 同一套處理,見 converseShape.mjs)。 */
const systemUnsupportedModels = new Set();
function summarizeRequest(system, messages) {
  let imageCount = 0, imageBytes = 0, lastText = '';
  for (const m of messages) for (const c of m.content || []) {
    if (c.type === 'image' && c.source?.data) { imageCount++; imageBytes += Math.floor((c.source.data.length * 3) / 4); }
    else if (c.type === 'text' && m.role === 'user') lastText = c.text;
  }
  return { systemChars: (system || '').length, turnText: lastText, imageCount, imageApproxKB: Math.round(imageBytes / 1024), messageTurns: messages.length };
}
function totalImageBytes(messages) {
  let bytes = 0;
  for (const m of messages) for (const c of m.content || []) if (c.type === 'image' && c.source?.data) bytes += Math.floor((c.source.data.length * 3) / 4);
  return bytes;
}
// Web runner 解析失敗備援:先用同模型精簡歷史重問,再改用穩定模型。
const VLM_RETRY_FALLBACK = process.env.PA_VLM_FALLBACK
  || (VLM.includes('anthropic') ? 'us.amazon.nova-pro-v1:0' : 'us.anthropic.claude-sonnet-4-6');
// 每次呼叫依「實際模型」記帳(含重問、備援模型、快取 token)→ report.tokensByModel。
const vlmLedger = createUsageLedger();

// ── 任務花費計量(見 costMeter.mjs;與 explorationRunner 同一套)。
let meter = null;
let teamForCost = null;
let usageTimer = null;
const tokensForCost = () => mergeByModel(vlmLedger.byModel(), teamForCost?.tokensByModel?.() ?? {});
async function writeUsage() {
  if (!meter) return;
  const body = JSON.stringify(meter.usage());
  meter.countPut(Buffer.byteLength(body));
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: `${PREFIX}/usage.json`, Body: body, ContentType: 'application/json' })).catch(() => {});
}
async function startCostMeter() {
  const plan = await loadCostPlan(async () => {
    const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `${PREFIX}/cost-plan.json` }));
    return r.Body.transformToString();
  });
  meter = createCostMeter({ plan, tokensByModel: tokensForCost });
  console.log(`[cost] ${plan ? `計價計畫已載入(預算 ${meter.budgetUsd === null ? '不設' : `US$${meter.budgetUsd}`})` : '沒有計價計畫(舊版 engine),只記用量、不擋預算'}`);
  usageTimer = setInterval(() => { void writeUsage(); }, 30_000);
  if (usageTimer.unref) usageTimer.unref();
  await writeUsage();
}

async function decide(system, messages, modelId = VLM) {
  pruneImages(messages, 2);
  if (totalImageBytes(messages) > 1_500_000) pruneImages(messages, 1);
  const channel = channelFor(modelId);
  const request = summarizeRequest(system, messages);
  const baseTrace = { modelId, channel, request };
  try {
    if (channel === 'bedrock') {
      const body = { anthropic_version: 'bedrock-2023-05-31', max_tokens: 1000, system, messages };
      const res = await bedrock.send(new InvokeModelCommand({ modelId, contentType: 'application/json', accept: 'application/json', body: JSON.stringify(body) }));
      const parsed = JSON.parse(new TextDecoder().decode(res.body));
      const out = parsed.content?.find((c) => c.type === 'text')?.text ?? '{}';
      const usage = usageFromAnthropic(parsed.usage);
      vlmLedger.add(modelId, usage);
      return { cmd: parseCmd(out), usage, rawText: out, trace: { ...baseTrace, ok: true, rawResponse: out, tokens: usage } };
    }
    // 有些模型不吃 Converse 的獨立 system 欄位(服務端併成 user 回合 → user→user →
    // 「roles must alternate」被拒)。被拒一次就記住,改把 system 併進第一個 user 回合。
    const send = (withSystem) => bedrock.send(new ConverseCommand({
      modelId,
      ...(withSystem ? { system: [{ text: system }] } : {}),
      messages: toConverseMessages(withSystem ? messages : foldSystemIntoFirstUser(system, messages)),
      inferenceConfig: { maxTokens: 1000 },
    }));
    let res;
    try {
      res = await send(!systemUnsupportedModels.has(modelId));
    } catch (e) {
      if (!isRoleAlternationError(e) || systemUnsupportedModels.has(modelId)) throw e;
      systemUnsupportedModels.add(modelId);
      res = await send(false);
    }
    const out = res.output?.message?.content?.map((c) => c.text).filter(Boolean).join('\n') ?? '{}';
    // 含快取 token(見 tokenUsage.mjs)。
    const usage = usageFromConverse(res.usage);
    vlmLedger.add(modelId, usage);
    return { cmd: parseCmd(out), usage, rawText: out, trace: { ...baseTrace, ok: true, rawResponse: out, tokens: usage } };
  } catch (err) {
    const name = err?.name ? String(err.name) : 'Error';
    const message = err?.message ? String(err.message) : String(err);
    return { cmd: { action: 'done', thinking: runnerText(LOCALE, 'modelFail', { message }) }, usage: null, rawText: '', trace: { ...baseTrace, ok: false, error: { name, message } } };
  }
}

// ── 增量記憶地圖 ──
const MEM_PREFIX = `tenants/${process.env.PA_TENANT}/memory/${APP_ID}`;
async function loadStructure() {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `${MEM_PREFIX}/structure.json` }));
    return JSON.parse(await res.Body.transformToString());
  } catch {
    return { schemaVersion: 1, appName: APP_ID, rootPageId: null, pages: {}, edges: [], lastUpdatedAt: null };
  }
}
function pageIdFromName(name, idx) {
  let h = 0; const s = String(name || `screen_${idx}`);
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return `page_${h.toString(16).padStart(8, '0')}`;
}

async function main() {
  await startCostMeter().catch((e) => console.warn('[cost] 計量啟動失敗(不影響測試):', e?.message || e));
  // 測試憑證:啟動時載入本 App 憑證表到記憶體(值不寫回任何地方);實際替換在 type 那一刻。
  let appCredentials = {};
  try { appCredentials = await loadAppCredentials(); } catch (e) { console.warn('[secrets] 載入憑證例外(略過):', e?.message || e); }

  await writeStatus('running', '瀏覽器啟動中', 0);
  // 狀態快照(webSnapshot.mjs):use 預設關、save 預設開,與 Android / Windows 相同。
  const snap = await loadSnapshotSettings();
  let restoredSnap = null;
  if (snap.restore) {
    restoredSnap = await readJson(`${snap.restore}.json`);
    if (restoredSnap?.state) {
      await writeStatus('running', '還原瀏覽器狀態快照中(cookie、localStorage、IndexedDB)', 0);
      console.log(`[snapshot] 還原 ${snap.restore}.json(建於 ${restoredSnap.createdAt},${restoredSnap.jobId}):cookie ${restoredSnap.state.cookies?.length ?? 0}、localStorage origin ${restoredSnap.state.origins?.length ?? 0}、IndexedDB origin ${restoredSnap.idb?.length ?? 0}`);
    } else {
      console.log(`[snapshot] 選擇的快照讀不到(${snap.restore}.json),從乾淨的瀏覽器開始`);
      restoredSnap = null;
    }
  }
  console.log(`[snapshot] restore=${snap.restore || '(無)'} target=${snap.target ? `${snap.target} on=${snap.on}` : '(不存)'}`);
  if (snapWatch.active) console.log(`[snapshot] 手動建立快照模式:AI 不操作,等測試人員按「存成快照」(上限 ${snapWatch.minutes} 分鐘)`);
  const client = await PlaywrightClient.create({
    width: VP_W || 1280, height: VP_H || 800, url: START_URL,
    // 瀏覽器引擎(送出時選):chromium(預設)/ firefox / webkit。
    engine: process.env.PA_BROWSER || 'chromium',
    ...(restoredSnap ? { storageState: restoredSnap.state, idb: restoredSnap.idb ?? [] } : {}),
  });

  // 弱網條件:案例要求的網路劣化。在第一次截圖之前套用,整個探索迴圈都在該條件下跑。
  // 紀錄寫進 report.networkConditions —— 報告要主張「這個條件下驗過」就得有這份證據,
  // 而做不到的項目(例如瀏覽器無法丟包)也在這裡列出來,不會被當成已套用。
  let networkConditions = null;
  if (NETWORK_SPEC) {
    const cond = parseNetworkCondition(NETWORK_SPEC);
    if (cond) {
      networkConditions = await client.applyNetworkConditions(cond);
      const desc = networkConditions.summary ?? JSON.stringify(cond);
      if (networkConditions.ok) {
        console.log(`[弱網] 已套用:${desc}`);
        if (networkConditions.unsupported.length) {
          for (const u of networkConditions.unsupported) console.log(`[弱網] 做不到:${u.key} —— ${u.reason}`);
        }
      } else {
        console.log(`[弱網] 套用失敗(${networkConditions.error ?? '未知原因'});報告不會主張此條件已套用`);
      }
    } else {
      console.log(`[弱網] PA_NETWORK 無法解析:${NETWORK_SPEC};不施加任何條件`);
    }
  }

  // 瀏覽器 console log(任務詳情頁的「Console」分頁;相當於 Chrome DevTools 的 Console)。
  // 立刻訂閱:設定之前發生的事件沒人收。輸出成 logcat 格式,沿用真機那條 devlogs 管線。
  const browserLogs = createBrowserLogs({ put: s3put, prefix: PREFIX, log: (m) => console.log(m) });
  if (process.env.PA_CONSOLE_LOGS !== '0') client.onBrowserLog((e) => browserLogs.push(e));

  // 接管模式:測試人員自己操作畫面時,不呼叫 VLM(省掉 5~10 秒延遲,也不產生模型費用)。
  const takeover = createTakeover({
    s3, bucket: BUCKET, jobPrefix: PREFIX,
    cmds: { ListObjectsV2Command, GetObjectCommand, PutObjectCommand },
    log: (m) => console.log(m),
  });

  // 讀注入知識(engine 已組 context.json)。
  let knowledge = '';
  let evidence = null; // 證據協議(由類型知識庫決定)
  let controls = null; // 操作方式協議(engine 依測試腳本 controls: / keys: 組成)
  // 「以測項為主」:案例帶結構化測項時為 true(engine 寫進 context.json)。
  // 影響決策/輔助 Agent 的提示語氣:只做腳本列出的測項,不照知識庫延伸。
  let scripted = false;
  try {
    const ctx = JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `${PREFIX}/context.json` }))).Body.transformToString());
    if (ctx && typeof ctx.context === 'string') knowledge = ctx.context;
    if (ctx && ctx.evidence && typeof ctx.evidence === 'object') evidence = ctx.evidence;
    if (ctx && ctx.controls && Array.isArray(ctx.controls.allowedActions)) controls = ctx.controls;
    if (ctx && ctx.scripted === true) scripted = true;
    if (ctx && typeof ctx.locale === 'string') LOCALE = ctx.locale;
  } catch { /* 無則略過 */ }
  // 舊案例只勾了手機觸控方案(搖桿、技能鍵…,多半是依類型自動預選)→ 在網頁上沒有意義,
  // 維持舊行為(不限定動作、不注入手機操作說明),避免把原本能用的鍵盤擋掉。
  // 有勾「鍵盤」或「滑鼠」(網頁版的操作方式選擇器)或有按鍵對應,才依測試腳本把關。
  if (controls && !(controls.ids || []).some((id) => id === 'keyboard' || id === 'mouse') && !(Array.isArray(controls.keys) && controls.keys.length)) {
    console.log('操作方式只有手機觸控方案,網頁測試不套用:', (controls.ids || []).join(','));
    controls = null;
  }
  // 操作方式(測試腳本勾的鍵盤 / 滑鼠 / 觸控方案)與按鍵對應;null = 未指定,不限定。
  const allowedActions = controls ? new Set(controls.allowedActions) : null;
  const allowedKeys = controls && Array.isArray(controls.keys) && controls.keys.some((k) => KEY_IDS.includes(k.key))
    ? new Set(controls.keys.map((k) => k.key).filter((k) => KEY_IDS.includes(k)))
    : null;
  if (controls) console.log('操作方式', (controls.ids || []).join(','), '可用動作', controls.allowedActions.join('/'), allowedKeys ? `按鍵 ${[...allowedKeys].join(',')}` : '');
  let controlNote = ''; // 上一步被操作方式擋下時,下一回合提醒 AI

  // 應用記憶(使用者教過 AI 的經驗 + 記憶地圖編修)與測試人員即時指令通道(見 operatorMemory.mjs)。
  const S3CMDS = { ListObjectsV2Command, GetObjectCommand, PutObjectCommand };
  const appMemory = await loadAppMemory({ s3, bucket: BUCKET, memPrefix: MEM_PREFIX, cmds: S3CMDS });
  const operator = createOperatorChannel({ s3, bucket: BUCKET, jobPrefix: PREFIX, cmds: S3CMDS });
  const messages = [];
  const steps = [];
  // 載入時先收斂舊格式的雜亂資料,之後以新規則增量更新(見 memoryGraph.mjs);套用使用者刪除的畫面/路徑。
  const struct = applyEdits(compactStructure(await loadStructure(), appMemory.edits), appMemory.edits, { renames: false, addedEdges: false });
  // 記憶地圖收斂成「場景 + 狀態」後,路線 / 操作修正 / 教學裡的舊畫面 id 改指到現在的場景。
  appMemory.edits = resolveEditIds(appMemory.edits, struct);
  appMemory.hints = resolveHintIds(appMemory.hints, struct);
  // 路線裡的畫面名:優先用測試人員改的名字(路線是他們畫的);畫面已不存在回空字串。
  const routePageName = (id) => appMemory.edits?.renames?.[id] ?? struct.pages?.[id]?.name ?? '';
  // 三個 Agent 協作(與 Device Farm runner 同一套 agentTeam.mjs):
  //   視覺 Agent(VLM)看圖、列出可操作元件 → 決策 Agent 選動作 → 輔助 Agent 背景核對。
  // 沒給模型或 PA_AGENT_TEAM=0 → 只用視覺 Agent(舊行為)。任何呼叫失敗也自動退回只用視覺 Agent。
  const team = process.env.PA_AGENT_TEAM !== '0' && (AGENT_MODEL || SUBAGENT_MODEL)
    ? createAgentTeam({
      bedrock, ConverseCommand, agentModel: AGENT_MODEL, subagentModel: SUBAGENT_MODEL, task: TASK,
      controlsPrompt: controls?.prompt ?? '', knowledge, scripted, put: s3put, prefix: PREFIX,
      log: (m) => console.log(m),
      locale: LOCALE,
    })
    : null;
  teamForCost = team;
  if (team) console.log(`[team] 決策 Agent=${AGENT_MODEL || '(未啟用)'} 輔助 Agent=${SUBAGENT_MODEL || '(未啟用)'}`);
  const stepPlans = new Map(); // 步驟 index → 決策 Agent 這一步的決定
  // 測項全部完成的宣告:核對者看最後截圖駁回 1 次 → 退回那一項再做;第 2 次 → 判受阻(不判通過)。
  const ITEM_VERIFY_CAP = 2;
  let itemVerifyRejects = 0;
  const stepTransitions = new Map(); // 步驟 index → 這一步記下的轉場(輔助 Agent 判 unexpected 時收回,見 recordWrongTransition)
  let teamPending = null;      // 輔助 Agent 對上一步的背景核對(不擋主迴圈)

  // 決策 Agent 要能從「可操作元件清單」裡挑,視覺 Agent 就得每步回報 elements。
  const system = buildSystemPrompt(knowledge, evidence, controls) + hintsPromptSection(appMemory.hints, (id) => struct.pages?.[id]?.name ?? id) + routesPromptSection(appMemory.edits?.routes, routePageName)
    + (team?.enabled.agent ? VISION_ELEMENTS_NOTE : '');
  // 記憶命中追蹤(以本次開始前的記憶為基準;見 memoryTrace.mjs)。
  const memTrace = createMemoryTrace({ struct, hints: appMemory.hints, edits: appMemory.edits, knowledge, knowledgeLimit: 4000 });
  console.log(memTrace.startupLog());
  let prevPageId = null, prevAction = null, navAction = null, prevTarget = '';
  let navOp = null; // 上一步實際執行的操作細節(0~1 座標),記進記憶地圖供記憶腳本重播 / 匯出
  let prevStateId = null; // 上一步畫面若是場景上的狀態(彈窗 / 中獎 / 教學),它的 id:那一步的操作記成「怎麼處理這個狀態」
  let prevVariantId = null; // 上一步是場景裡的哪一張畫面:那一步的點擊記在那一張上
  let prevScreen = '';
  let pendingCmds = []; // 尚未得到有效回應的測試人員指令
  let consecFail = 0;
  let finalState = 'fail';
  let finalMsg = Number.isFinite(MAX_STEPS) ? '達步數上限仍未完成' : '探索結束';
  const tok = { input: 0, output: 0 };
  let lastPhash = null, stuckCount = 0;
  let lastPageSig = null; // 上一步的 DOM 互動狀態指紋(只在記憶體,不落 S3)
  const loopGuard = createLoopGuard({ limit: 8 });
  let teamDoneRejects = 0; // 輔助 Agent 否決「完成」的次數(有上限,避免弱模型反覆否決)
  // 【AI 學習 B】測試人員接管期間的操作順序,結束後寫出,供「轉成可重跑測試腳本」使用。
  const takeoverScript = [];
  let consecParseFail = 0;

  // DOM 準備 / 檢查 / 禁止(案例 dom:;API 已解析並快照進 job.json)。照選擇器直接做,不經 AI。
  // 手動建立快照模式不做(那種任務 AI 與腳本都不操作)。
  const jobForDom = snapWatch.active ? null : await readJson(`${PREFIX}/job.json`);
  const dom = createDomRunner({
    items: jobForDom?.dom ?? [],
    page: () => client.activePage(),
    url: () => client.currentUrl(),
    substitute: (text) => substituteText(text, appCredentials),
    log: (m) => console.log(m),
  });
  if (dom.active) {
    console.log(`[dom] ${dom.items.length} 項:${dom.items.map((x) => `${x.id} ${x.when} ${x.action}`).join(';')}`);
  }

  await writeStatus('running', 'AI 網頁探索執行中', 0);

  // ── 即時畫面串流:CDP screencast 連續 JPEG 幀 → 覆寫 live.jpg(節流 2fps)。
  // 只保留最新幀、以 in-flight 旗標避免上傳堆積;與逐步截圖/決策互不干擾。
  // 每張都是一次 S3 PUT(US$0.005/千次):8fps ≈ US$0.144/小時,比容器本身還貴;2fps ≈ US$0.036/小時。
  // 回放用的 mp4 分段(下方 clips)照樣錄完整的 screencast,不受這個節流影響。
  const LIVE_KEY = `${PREFIX}/live`;
  const LIVE_MIN_INTERVAL_MS = 500; // 2fps 上限
  let liveLatest = null; // 最新一幀 base64(尚未上傳)
  let liveUploading = false;
  let liveLastAt = 0;
  const pumpLive = async () => {
    if (liveUploading || !liveLatest) return;
    const now = Date.now();
    if (now - liveLastAt < LIVE_MIN_INTERVAL_MS) return;
    const b64 = liveLatest; liveLatest = null; liveUploading = true; liveLastAt = now;
    try { await s3put(LIVE_KEY, Buffer.from(b64, 'base64'), 'image/jpeg'); } catch { /* 幀丟失不影響 */ }
    finally { liveUploading = false; }
  };
  const liveTimer = setInterval(() => { void pumpLive(); }, LIVE_MIN_INTERVAL_MS);
  if (liveTimer.unref) liveTimer.unref();
  // 同一條 screencast 也錄成 2 秒的 mp4 分段(live/s<ms>.mp4),測試結束後時間軸的播放鍵才能回放。
  // 錄影失敗不擋測試(見 webClipRecorder.mjs)。PA_WEB_CLIPS=0 可關掉。
  const clips = process.env.PA_WEB_CLIPS === '0' ? null : createClipRecorder({ put: s3put, prefix: PREFIX, log: (m) => console.log(m) });
  clips?.start();
  const stopScreencast = await client.startScreencast((b64) => { liveLatest = b64; clips?.feed(b64); }, { quality: 55, maxWidth: 1280, maxHeight: 800 }).catch(() => async () => {});

  /** 接管中的輪詢間隔(毫秒)。這就是手動操作的延遲上限 —— 不經 VLM。 */
  const TAKEOVER_POLL_MS = 150;
  /**
   * 接管模式:執行一筆手動操作並記成一步。
   * 刻意記成完整的 step(含截圖),因為報告、記憶地圖、產生腳本都要它;
   * 但標 by='operator',報告才分得出「這步是人做的,不是 AI 做的」。
   */
  // 接管的手感:不在每個操作前同步截圖。用上一個操作後背景截的圖(2.5 秒內)當「動作前畫面」;
  // 同一批連續送來的操作(連點、連按),第 2 個以後不截圖(quick),照節奏直接執行。
  let tkFrame = null;  // { b64, at }
  let tkGrabSeq = 0;
  let tkDim = null;    // 最近一次截圖的像素尺寸
  let tkStatusAt = 0;
  // 接管模式的「依選擇器操作」:直接對 DOM 做(含隱藏元件),記成一步人工操作,並留進操作序列(可轉成 dom: 腳本)。
  const applyTakeoverDom = async (act, idx) => {
    const t0 = Date.now();
    const r = await dom.adhoc(act, { step: idx }).catch((e) => ({ status: 'error', code: 'exec', reason: String(e?.message || e).slice(0, 200) }));
    const ok = r.status === 'pass';
    let shot = null;
    try { shot = await client.takeScreenshot(); } catch { /* 截不到就不附圖 */ }
    if (shot) void s3put(`${PREFIX}/screenshots/${idx}.png`, Buffer.from(shot, 'base64'), 'image/png').catch(() => {});
    const screenName = prevScreen || `手動操作 ${idx}`;
    const step = {
      index: idx,
      action: 'dom',
      screen: screenName,
      thinking: `測試人員依選擇器操作 DOM(玩家在畫面上無法操作):${act.domAction} ${act.selector}${ok ? '' : `,未成功:${r.reason ?? ''}`}`,
      by: 'operator',
      takeover: true,
      gesture: 'dom',
      dom: {
        action: act.domAction, selector: act.selector, status: r.status,
        ...(r.code ? { code: r.code } : {}), ...(r.matched !== undefined ? { matched: r.matched } : {}),
        ...(r.visible !== undefined ? { visible: r.visible } : {}), ...(r.html ? { html: r.html } : {}),
        ...(r.actual !== undefined && !act.secret ? { actual: r.actual } : {}), ...(r.via ? { via: r.via } : {}),
      },
      url: client.currentUrl(),
      ...(shot ? { screenshotKey: `${PREFIX}/screenshots/${idx}.png` } : {}),
      durationMs: Date.now() - t0,
      at: new Date(t0).toISOString(),
      ...(ok ? {} : { actionFailed: true }),
    };
    steps.push(step);
    void s3put(`${PREFIX}/steps/${idx}.json`, JSON.stringify(step), 'application/json').catch(() => {});
    takeoverScript.push({
      seq: takeoverScript.length,
      kind: 'dom',
      screen: screenName,
      url: client.currentUrl(),
      domAction: act.domAction,
      selector: act.selector,
      ...(act.domAction === 'type' ? (act.secret ? { secret: true } : { text: act.text }) : {}),
      ...(act.domAction === 'check' && r.actual !== undefined ? { read: r.actual, readFrom: r.readFrom } : {}),
      at: new Date(t0).toISOString(),
      ok,
    });
    void takeover.ack(act, {
      status: ok ? 'applied' : 'failed', step: idx, direct: true, ms: Date.now() - t0,
      dom: {
        status: r.status, ...(r.reason ? { reason: r.reason } : {}), ...(r.matched !== undefined ? { matched: r.matched } : {}),
        ...(r.visible !== undefined ? { visible: r.visible } : {}), ...(r.actual !== undefined && !act.secret ? { actual: r.actual } : {}),
      },
    });
    tkStatusAt = Date.now();
    void Promise.resolve(writeStatus('running', `第 ${idx + 1} 步:測試人員依選擇器操作 DOM(${act.domAction})`, steps.length)).catch(() => {});
  };
  const applyTakeoverAction = async (act, idx, { quick = false } = {}) => {
    if (act.kind === 'dom') return applyTakeoverDom(act, idx);
    const t0 = Date.now();
    tkGrabSeq += 1;
    let shot = tkFrame && Date.now() - tkFrame.at < 2500 ? tkFrame.b64 : null;
    tkFrame = null;
    if (!shot && !quick) { try { shot = await client.takeScreenshot(); } catch { /* 截不到就不附圖,動作照做 */ } }
    const dim = shot ? pngSize(Buffer.from(shot, 'base64')) : null;
    if (dim) tkDim = { w: dim.w, h: dim.h };
    const w = tkDim?.w ?? (VP_W || 1280);
    const h = tkDim?.h ?? (VP_H || 800);
    if (shot) void s3put(`${PREFIX}/screenshots/${idx}.png`, Buffer.from(shot, 'base64'), 'image/png').catch(() => {});
    // 相對座標 → 當前畫面像素(見 takeover.mjs 的 takeoverDeviceCmd;滑鼠平台:右鍵 / 滾輪照原樣送)。
    const deviceCmd = takeoverDeviceCmd(act, w, h, { touch: false });
    let ok = false;
    if (deviceCmd) {
      // 憑證替換:手動輸入也可以用 ${帳號} 這類佔位符,真值只在送到頁面那一刻替換。
      if (deviceCmd.action === 'type' && deviceCmd.text) {
        const sub = await substituteText(deviceCmd.text, appCredentials).catch(() => null);
        if (sub) deviceCmd.text = sub.text;
      }
      try { await client.act(deviceCmd); ok = true; } catch (e) { console.warn('[takeover] 動作失敗:', e?.message || e); }
    }
    const screenName = prevScreen || `手動操作 ${idx}`;
    const step = {
      index: idx,
      action: deviceCmd?.action ?? 'wait',
      screen: screenName,
      thinking: runnerText(LOCALE, 'takeover', { kind: act.kind }),
      // 報告引擎據此把這步排除在 AI 指標之外(成功率、步數都不該算在 AI 身上)。
      by: 'operator',
      takeover: true,
      ...(deviceCmd?.x != null ? { x: deviceCmd.x, y: deviceCmd.y, deviceX: deviceCmd.x, deviceY: deviceCmd.y } : {}),
      ...(deviceCmd?.x2 != null ? { x2: deviceCmd.x2, y2: deviceCmd.y2, deviceX2: deviceCmd.x2, deviceY2: deviceCmd.y2 } : {}),
      ...(act.kind === 'key' ? { key: act.key, ...(act.repeat > 1 ? { repeat: act.repeat } : {}), ...(act.holdMs ? { holdMs: act.holdMs } : {}) } : {}),
      ...(act.kind === 'hold' ? { holdMs: act.holdMs } : {}),
      ...(act.kind === 'scroll' ? { notches: act.notches } : {}),
      ...(act.button === 'right' ? { button: 'right' } : {}),
      gesture: act.kind,
      url: client.currentUrl(),
      ...(shot ? { screenshotKey: `${PREFIX}/screenshots/${idx}.png` } : {}),
      durationMs: Date.now() - t0,
      at: new Date(t0).toISOString(),
      ...(ok ? {} : { actionFailed: true }),
    };
    steps.push(step);
    void s3put(`${PREFIX}/steps/${idx}.json`, JSON.stringify(step), 'application/json').catch(() => {});

    // 【AI 學習 A】把這個手動操作記進記憶地圖:同一個畫面下次卡住時,AI 會重用這一招。
    // 沒有 VLM 就沒有畫面名,所以用「上一個已知畫面名 + pHash」認頁面(findMatch 會用 pHash 合併)。
    // 打字:記憶只存原字串(${帳號} 佔位符原樣保留),密碼(secret)完全不記 —— deviceCmd.text 已換成真值。
    // 右鍵:記憶的操作格式沒有「哪一顆鍵」,記下去會被重播成左鍵,所以不記。
    const memCmd = deviceCmd?.button === 'right' ? null
      : deviceCmd?.action === 'type' ? (act.secret ? null : { ...deviceCmd, text: act.text }) : deviceCmd;
    if (ok && shot && MAGICK && memCmd) {
      const ph = pHashHex(shot);
      const { pageId } = upsertPage(struct, { name: screenName, pHash: ph ?? '', hostPageId: prevPageId });
      if (pageId) {
        const op = opFromCmd(memCmd, w, h);
        recordSelfOp(struct, pageId, { action: memCmd.action, target: `測試人員示範(${act.kind})`, op });
        struct.lastUpdatedAt = new Date().toISOString();
        void s3put(`${MEM_PREFIX}/structure.json`, JSON.stringify(struct), 'application/json').catch(() => {});
      }
    }
    // 【AI 學習 B】照順序留一份手動操作紀錄,之後可轉成可重跑的測試腳本。
    takeoverScript.push({
      seq: takeoverScript.length,
      kind: act.kind,
      screen: screenName,
      url: client.currentUrl(),
      ...(act.point ? { point: act.point } : {}),
      ...(act.to ? { to: act.to, dragMs: act.dragMs } : {}),
      ...(act.path ? { path: act.path } : {}),
      ...(act.key ? { key: act.key, repeat: act.repeat, ...(act.holdMs ? { holdMs: act.holdMs } : {}) } : {}),
      ...(act.kind === 'hold' ? { holdMs: act.holdMs } : {}),
      ...(act.kind === 'scroll' ? { notches: act.notches } : {}),
      ...(act.button === 'right' ? { button: 'right' } : {}),
      // 打字內容可能含憑證佔位符:存原字串(佔位符),絕不存替換後的真值;
      // 標成機密(密碼欄)的只記「輸入了機密文字」,不記內容。
      ...(act.text ? (act.secret ? { secret: true } : { text: act.text }) : {}),
      at: new Date(t0).toISOString(),
      ok,
    });
    // 回執與狀態背景寫,不擋下一個操作;狀態列最多每 2 秒更新一次。
    void takeover.ack(act, { status: ok ? 'applied' : 'failed', step: idx, direct: true, ms: Date.now() - t0, ...(deviceCmd?.x != null ? { device: { x: deviceCmd.x, y: deviceCmd.y, ...(deviceCmd.x2 != null ? { x2: deviceCmd.x2, y2: deviceCmd.y2 } : {}) } } : {}) });
    // 動作後背景截一張,當下一個操作的「動作前畫面」。
    const mySeq = ++tkGrabSeq;
    void (async () => {
      await sleep(300);
      if (mySeq !== tkGrabSeq) return;
      try { const b = await client.takeScreenshot(); if (mySeq === tkGrabSeq) tkFrame = { b64: b, at: Date.now() }; } catch { /* 下次再截 */ }
    })();
    if (Date.now() - tkStatusAt < 2000) return;
    tkStatusAt = Date.now();
    void Promise.resolve(writeStatus('running', `第 ${idx + 1} 步:測試人員接管(${act.kind})`, steps.length)).catch(() => {});
  };

  // DOM 準備動作(start):在即時畫面開始串流之後、AI 第一步之前執行。
  if (dom.active) {
    await writeStatus('running', '執行測試腳本的 DOM 準備動作', 0);
    await dom.start().catch((e) => console.warn('[dom] start 失敗(不影響測試):', e?.message || e));
    await writeStatus('running', 'AI 網頁探索執行中', 0);
  }

  for (let i = 0; i < MAX_STEPS; i++) {
    // 1 秒快取:接管時這圈每 150ms 跑一次,不必每次都讀 S3(AI 送動作前還會再確認一次)。
    if (await cancelRequested(1000)) { finalState = 'cancelled'; finalMsg = '使用者取消'; break; }
    // 手動建立快照:按了「存成快照」→ pass 收尾並存檔;時間到 → 收尾、不存。
    if (snapWatch.active) {
      if (await snapWatch.requested()) { finalState = 'pass'; finalMsg = '測試人員已按「存成快照」:正在儲存目前的瀏覽器狀態'; break; }
      if (snapWatch.expired()) { finalState = 'cancelled'; finalMsg = `手動建立快照已達 ${snapWatch.minutes} 分鐘上限,沒有按「存成快照」,這次不存`; break; }
    }
    // 預算閘口:這個任務自己的花費(模型 + 執行環境 + 網路 + S3 請求 + 知識庫查詢)達上限就收尾。
    if (meter?.overBudget()) {
      finalState = 'budget_exceeded';
      finalMsg = `已達預算上限 US$${meter.budgetUsd}(目前約 US$${meter.spend().total.toFixed(4)}),已停止測試並寫出報告。`;
      console.log(`[cost] ${finalMsg}`);
      break;
    }

    // ── 接管模式:測試人員自己操作,AI 完全不介入(不呼叫 VLM → 沒有 5~10 秒延遲、不計費)。
    // 沒有待辦操作時原地等 250ms 再看一次,並把 i 退回去 —— 空等不該消耗步數上限。
    if (await takeover.enabled(1000)) {
      const acts = await takeover.poll();
      if (acts.length === 0) { await sleep(TAKEOVER_POLL_MS); i -= 1; continue; }
      let n = 0;
      // 同一批的第 2 個以後不再截圖(連點 / 連按照節奏一個接一個做)。
      for (const a of acts) { await applyTakeoverAction(a, i + n, { quick: n > 0 }); n += 1; }
      await dom.tick({ step: i + n - 1 });
      i += n - 1; // for 的 i++ 會再加 1,合計剛好推進 n 步
      continue;
    }

    const t0 = Date.now();
    let shot;
    try { shot = await client.takeScreenshot(); } catch (e) { consecFail++; if (consecFail >= CONSEC_FAIL_LIMIT) { finalState = 'error'; finalMsg = '連續截圖失敗'; break; } continue; }
    await s3put(`${PREFIX}/screenshots/${i}.png`, Buffer.from(shot, 'base64'), 'image/png').catch(() => {});

    const prevPhash = lastPhash;
    const curPhash = MAGICK ? pHashHex(shot) : null;
    const screenChanged = prevPhash && curPhash ? pHashHamming(prevPhash, curPhash) > 40 : true;
    lastPhash = curPhash;
    // 給護欄用的 pHash 訊號:要分清「沒變」與「根本沒有訊號」。screenChanged 在第一步或
    // 缺 ImageMagick 時會是 true(對 prompt 提示合理),但那不代表「量到了變化」。
    const phashSignal = prevPhash && curPhash ? screenChanged : null;

    // 頁面互動狀態指紋(DOM):pHash 偵測不到「在輸入框打一個字」,DOM 一定抓得到。
    // 兩者互補 —— 表單靠 DOM、canvas 遊戲靠 pHash,見 loopGuard.mjs 的判準演進說明。
    // 指紋只在記憶體比對,不寫 S3、不進 step/trace/報告(密碼欄本身也只取長度)。
    const prevPageSig = lastPageSig;
    const curPageSig = await client.pageStateSignature().catch(() => null);
    const pageChanged = prevPageSig && curPageSig ? curPageSig !== prevPageSig : null;
    lastPageSig = curPageSig;

    // 聯集:任一訊號看到反應就算有反應;至少有一個訊號但都沒看到反應 → false;
    // 兩個訊號都拿不到 → null,護欄走「同畫面名計數」退路。
    const anyChanged = pageChanged === null && phashSignal === null
      ? null
      : pageChanged === true || phashSignal === true;

    // 凍結計數:接同一個聯集訊號。只看 pHash 的話,純填表單(pHash 對「多一個字」不敏感)
    // 會被誤算成連續凍結,撐到 STUCK_ABORT_STEPS 就誤判「畫面連續 24 步無變化」。
    if (anyChanged === false) stuckCount++; else stuckCount = 0;
    // 下游(記憶地圖的「操作無效」記錄)統一用聯集訊號;拿不到訊號時當作「有變」,
    // 不要把「不知道」記成「這個操作沒用」—— 那會汙染記憶地圖,讓以後的任務不敢再試。
    const effectiveChanged = anyChanged === null ? true : anyChanged;

    const dimNow = pngSize(Buffer.from(shot, 'base64'));
    const origW = dimNow ? dimNow.w : (VP_W || 1280);
    const origH = dimNow ? dimNow.h : (VP_H || 800);
    // smart-resize:送模型的圖 == 模型座標基準 cw×ch。Claude 另有看圖上限(見 imageTools.visionLimitsFor)。
    const ds = MAGICK ? resizeToSmartB64(shot, origW, origH, 82, visionLimitsFor(VLM)) : { b64: shot, w: origW, h: origH, bytes: Math.floor((shot.length * 3) / 4), format: 'png' };
    const cw = ds.w, ch = ds.h, visionFmt = ds.format;
    const ssDim = { w: cw, h: ch };
    // 分頁切換(點連結開了新視窗 / 彈出視窗關掉):畫面會整個換掉。一定要告訴模型原因,
    // 否則它看到的是毫無關聯的新畫面,會以為自己上一步做錯而亂改做法。
    const pageSwitchNote = client.consumePageSwitchNote();
    const dimHint =
      `這張截圖尺寸為 ${cw}x${ch} 像素(寬x高)。座標請用「這張圖的絕對像素」:左上 (0,0),右下 (${cw},${ch})。把座標對到元件本身的正中心。` +
      (pageSwitchNote ? `【分頁已切換】${pageSwitchNote}` : '') +
      // 用聯集訊號:別在模型剛成功輸入一個字時告訴它「畫面沒變」,那會逼它放棄正確做法。
      (stuckCount >= 2 ? `【注意】畫面已連續 ${stuckCount + 1} 步沒變化——換一個明顯不同的位置或改用 swipe 捲動。` : (i > 0 && anyChanged === false ? '上一步後畫面沒變,換個位置或做法。' : ''));
    const freshCmds = await operator.poll();
    for (const c of freshCmds) await operator.ack(c, { status: 'received', step: i, screen: prevScreen || undefined });
    // 上一步回應無法解析的指令延續到這一步,仍以「剛下的指令」注入。
    const newCmds = [...pendingCmds, ...freshCmds];
    pendingCmds = [];
    const scoped = screenHintsFor(appMemory.hints, { screen: prevScreen, pageId: prevPageId });
    const memoryNote = scoped.length
      ? `\n【記憶提醒】你之前在「${prevScreen}」被測試人員教過(由新到舊,矛盾時照第一則):${scoped.slice(0, 3).map((h) => `「${h.text}」`).join(';')}。照做,不要重複撞牆。`
      : '';
    const turnText = (i === 0 ? `第一張畫面(網址 ${client.currentUrl()})。目標:${TASK}` : `上一步(${prevAction})執行後的最新畫面。`) + dimHint
      + controlNote
      + memoryNote + routeTurnNote(appMemory.edits?.routes, prevPageId, routePageName) + operatorTurnNote(newCmds, operator.active);
    controlNote = '';
    messages.push(makeUserTurn([ds.b64], turnText, visionFmt));

    const tVlm = Date.now();
    // 測試人員在即時畫面上點了位置 / 拖了一段 → 這一步直接照做(不靠 AI 猜座標)。
    const pointCmd = [...newCmds].reverse().find((c) => c.point);
    let decided = pointCmd
      ? (() => {
          const g = operatorGestureCmd(pointCmd, cw, ch);
          const label = pointCmd.text && pointCmd.text !== POINT_ONLY_TEXT && pointCmd.text !== DRAG_ONLY_TEXT ? pointCmd.text : '';
          const how = g.operatorDrag
            ? `依測試人員在即時畫面上拖曳的路徑,從 (${g.x}, ${g.y}) 按住拖到 (${g.x2}, ${g.y2}),耗時 ${g.durationMs} ms`
            : `依測試人員在即時畫面上點選的位置直接點擊 (${g.x}, ${g.y})`;
          // drag:true → PlaywrightClient 一定用滑鼠按住拖曳(不會把垂直拖曳改成捲動)。
          const op = { ...g, ...(g.operatorDrag ? { drag: true } : {}), ...(prevScreen ? { screen: prevScreen } : {}), thinking: `${how}${label ? `(${label})` : ''}。` };
          return { cmd: op, usage: null, rawText: JSON.stringify(op), trace: { modelId: 'operator', ok: true } };
        })()
      : await decide(system, messages);
    // 模型回空白/亂碼:同模型只帶當前畫面重問;仍失敗則換穩定備援模型。
    if (!pointCmd && decided.cmd.parseFailed && decided.trace?.ok !== false) {
      for (const model of [VLM, VLM_RETRY_FALLBACK]) {
        // 圖照主模型尺寸縮;備援若會在模型端再縮(Claude 超過上限),座標框對不上 → 不用它。
        if (!fitsVisionLimits(cw, ch, visionLimitsFor(model))) { console.warn(`[decide] 略過備援 ${model}:圖 ${cw}x${ch} 超過它的看圖上限`); continue; }
        const retry = await decide(system, [messages[messages.length - 1]], model);
        if (retry.trace?.ok === false) continue;
        if (retry.usage && decided.usage) retry.usage = addUsage(retry.usage, decided.usage);
        decided = { ...retry, trace: { ...retry.trace, retries: (decided.trace?.retries ?? 0) + 1, ...(model !== VLM ? { fallbackModel: model } : {}) } };
        if (!retry.cmd.parseFailed) break;
      }
    }
    const { cmd, usage, rawText, trace } = decided;
    const vlmMs = Date.now() - tVlm;

    // ── 決策 Agent 接管動作選擇(agent seat)
    // 視覺 Agent 負責「看到什麼、有哪些可操作元件」,決策 Agent 負責「這一步該做什麼」。
    // 測試人員親手點/拖的那一步不交給決策 Agent(他的意圖最優先)。
    let decisionMs = 0;
    if (team?.enabled.agent && !pointCmd && !cmd.parseFailed) {
      // 等輔助 Agent 對上一步的核對(多半已在這一步的 VLM 等待時間內做完)。
      if (teamPending) {
        const settled = await Promise.race([teamPending.then(() => true), sleep(5000).then(() => false)]);
        if (settled) teamPending = null;
      }
      const tDec = Date.now();
      const elements = normalizeElements(cmd.elements, cw, ch);
      const visionAction = cmd.action;
      const res = await team.decideAction({
        index: i,
        observation: { screen: cmd.screen, seen: typeof cmd.seen === 'string' ? cmd.seen : '', thinking: String(cmd.thinking || ''), ...(cmd.obs ? { obs: cmd.obs } : {}) },
        elements,
        suggestion: { action: cmd.action, target: typeof cmd.target === 'string' ? cmd.target : '', dir: typeof cmd.dir === 'string' ? cmd.dir : '' },
        screenChanged: anyChanged,
        allowedActions: allowedActions ? [...allowedActions] : WEB_ACTIONS,
        dims: { cw, ch },
        operator: operator.active.slice(-3).map((c2) => c2.text),
        runnerNote: stuckCount > 0 ? `畫面已連續 ${stuckCount} 步沒有變化` : '',
      }).catch(() => null);
      decisionMs = Date.now() - tDec;
      if (res) {
        stepPlans.set(i, res.decision);
        if (res.cmd) {
          // 用決策的動作取代視覺的建議(保留視覺的畫面名 / 描述 / 證據欄位)。
          for (const k of ['x', 'y', 'x2', 'y2', 'dir', 'holdMs', 'durationMs', 'duration', 'text', 'taps', 'key', 'repeat', 'target', 'points', 'loops', 'laps', 'radius']) delete cmd[k];
          Object.assign(cmd, res.cmd);
          if (res.decision.expect) cmd.expect = res.decision.expect;
          cmd.decidedBy = 'agent';
          if (visionAction !== cmd.action) cmd.visionSuggested = visionAction;
        } else {
          cmd.decidedBy = 'vision';
        }
      }
    }

    messages.push(makeAssistantTurn(rawText));
    if (usage) accumulate(tok, usage);

    const traceRecord = {
      index: i, seat: 'vlm', modelId: trace?.modelId ?? VLM, channel: trace?.channel, ok: trace?.ok !== false,
      request: { ...(trace?.request || {}), url: client.currentUrl(), image: { origSize: `${origW}x${origH}`, sentSize: `${cw}x${ch}`, format: visionFmt, approxKB: Math.round((ds.bytes || 0) / 1024) } },
      rawResponse: trace?.rawResponse ?? rawText ?? '',
      ...(trace?.tokens ? { tokens: trace.tokens } : {}),
      ...(trace?.error ? { error: trace.error } : {}),
      at: new Date().toISOString(),
    };
    await s3put(`${PREFIX}/traces/${i}.json`, JSON.stringify(traceRecord), 'application/json').catch(() => {});

    // 座標數值化 + 夾範圍(模型回的是 smart-resize 圖 cw×ch 的像素)。
    for (const k of ['x', 'y', 'x2', 'y2']) if (cmd[k] != null && typeof cmd[k] !== 'number') { const n = Number(cmd[k]); if (Number.isFinite(n)) cmd[k] = n; }
    const clampTo = (v, span) => Math.max(0, Math.min(span, Math.round(v)));
    if (cmd.x != null && Number.isFinite(cmd.x)) cmd.x = clampTo(cmd.x, cw);
    if (cmd.y != null && Number.isFinite(cmd.y)) cmd.y = clampTo(cmd.y, ch);
    if (cmd.x2 != null && Number.isFinite(cmd.x2)) cmd.x2 = clampTo(cmd.x2, cw);
    if (cmd.y2 != null && Number.isFinite(cmd.y2)) cmd.y2 = clampTo(cmd.y2, ch);
    // path 的座標點:逐點夾進畫面、去掉無效點、限制點數(與真機 runner 同一套規則)。
    if (Array.isArray(cmd.points)) {
      cmd.points = cmd.points
        .map((p) => ({ x: Number(p?.x), y: Number(p?.y) }))
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ x: clampTo(p.x, cw), y: clampTo(p.y, ch) }))
        .slice(0, 12);
    }
    // smart-resize 空間 → 視埠像素。
    const toDevX = (x) => Math.max(0, Math.min(origW, Math.round(x * (cw > 0 ? origW / cw : 1))));
    const toDevY = (y) => Math.max(0, Math.min(origH, Math.round(y * (ch > 0 ? origH / ch : 1))));

    const screenName = cmd.screen || `畫面 ${i}`;

    // 【操作方式把關】測試腳本指定了操作方式 / 按鍵對應時:不在允許清單的動作、或沒定義用途的按鍵,
    // 不送到頁面,改成短暫等待並在下一回合告訴 AI 能用什麼(測試人員親手點/拖的不受限)。
    if (typeof cmd.action === 'string') cmd.action = cmd.action.trim().toLowerCase();
    let controlViolation = '';
    if (allowedActions && !cmd.operatorTap && cmd.action && !allowedActions.has(cmd.action)) {
      controlViolation = `上一步你用了「${cmd.action}」,但本遊戲的操作方式只允許:${controls.allowedActions.join(' / ')}。`;
    } else if (cmd.action === 'key' && allowedKeys) {
      const k = normalizeKey(cmd.key);
      if (!k || !allowedKeys.has(k)) {
        controlViolation = `上一步你按了「${cmd.key ?? ''}」,但測試腳本只定義了這些按鍵:${controls.keys.filter((x) => allowedKeys.has(x.key)).map((x) => `${x.key}=${x.purpose || '?'}`).join('、')}。請改用用途相符的鍵。`;
      } else {
        cmd.key = k;
      }
    }
    if (controlViolation) {
      const bad = cmd.action === 'key' ? `key ${cmd.key ?? ''}` : cmd.action;
      cmd.thinking = `[操作方式限制] 「${bad}」不在本遊戲的操作方式內,未執行。` + String(cmd.thinking || '');
      cmd.action = 'wait'; cmd.duration = 1;
      for (const k of ['x', 'y', 'x2', 'y2', 'key']) cmd[k] = undefined;
      cmd.override = 'control_violation';
      controlNote = `\n【操作方式提醒】${controlViolation}`;
    }

    // 落點標記圖(畫在 smart-resize 圖上,座標同空間)。
    let annotatedKey;
    if (MAGICK && (cmd.action === 'tap' || cmd.action === 'swipe') && cmd.x != null && cmd.y != null) {
      const swipeTo = cmd.action === 'swipe' && Number.isFinite(cmd.x2) && Number.isFinite(cmd.y2) ? { x: Math.round(cmd.x2), y: Math.round(cmd.y2) } : undefined;
      const annB64 = annotateTapB64(ds.b64, Math.round(cmd.x), Math.round(cmd.y), cmd.operatorDrag ? 'drag' : cmd.action, ssDim, swipeTo);
      if (annB64) { annotatedKey = `${PREFIX}/annotated/${i}.png`; await s3put(annotatedKey, Buffer.from(annB64, 'base64'), 'image/png').catch(() => { annotatedKey = undefined; }); }
    }

    const step = {
      index: i, action: cmd.action, screen: screenName, thinking: cmd.thinking,
      ...(cmd.x != null ? { x: cmd.x, y: cmd.y, deviceX: toDevX(cmd.x), deviceY: toDevY(cmd.y) } : {}),
      ...(cmd.action === 'swipe' && Number.isFinite(cmd.x2) && Number.isFinite(cmd.y2)
        ? { x2: cmd.x2, y2: cmd.y2, deviceX2: toDevX(cmd.x2), deviceY2: toDevY(cmd.y2), ...(Number.isFinite(cmd.durationMs) ? { swipeMs: cmd.durationMs } : {}) } : {}),
      ...(cmd.operatorTap ? { operatorGesture: cmd.operatorDrag ? 'drag' : 'tap' } : {}),
      ...(cmd.x != null ? { space: { shot: [cw, ch], device: [origW, origH] } } : {}),
      ...(cmd.action === 'key' && cmd.key ? { key: cmd.key, ...(cmd.repeat ? { repeat: cmd.repeat } : {}), ...(cmd.holdMs ? { holdMs: cmd.holdMs } : {}) } : {}),
      ...(cmd.action === 'hold' && cmd.holdMs ? { holdMs: cmd.holdMs } : {}),
      ...(cmd.action === 'tap' && (cmd.button === 'right' || cmd.button === 'middle') ? { button: cmd.button } : {}),
      ...(cmd.override ? { override: cmd.override } : {}),
      url: client.currentUrl(),
      screenshotKey: `${PREFIX}/screenshots/${i}.png`,
      ...(annotatedKey ? { annotatedKey } : {}),
      durationMs: Date.now() - t0, ...(usage ? { tokens: usage } : {}),
      // ── 證據(報告引擎以程式計算指標)──
      at: new Date(t0).toISOString(),
      vlmMs,
      ...(i > 0 && curPhash ? { screenChanged } : {}),
      // 護欄實際採用的聯集訊號(DOM 或 pHash)。單獨記下來,事後才查得出
      // 「畫面沒變但 DOM 有變」這類只看 screenChanged 會誤判的情形。
      ...(anyChanged === null ? {} : { stateChanged: anyChanged }),
      // 這一步換了分頁(開新視窗 / 彈出視窗關閉)。報告與除錯都需要:否則「畫面突然變成
      // 另一個網站」看起來像 AI 亂跳,實際上是連結開了新分頁。
      ...(pageSwitchNote ? { pageSwitched: true, pageCount: client.pageCount } : {}),
      ...evidenceFields(cmd, cmd.action),
      // 三個 Agent 協作:這一步的動作是誰決定的、視覺 Agent 原本想做什麼、決策花了多久。
      ...(cmd.decidedBy ? { decidedBy: cmd.decidedBy } : {}),
      ...(cmd.visionSuggested ? { visionSuggested: cmd.visionSuggested } : {}),
      // 決策 Agent 講的目標對不上它選的元件編號(見 agentTeam.reconcileTarget)。
      ...(cmd.targetSwitched ? { targetSwitched: cmd.targetSwitched } : {}),
      ...(cmd.targetMismatch ? { targetMismatch: true } : {}),
      ...(decisionMs > 0 ? { decisionMs } : {}),
      ...(cmd.parseFailed ? { parseFailed: true } : {}),
      ...(trace && trace.ok === false ? { modelError: true } : {}),
      ...(newCmds.length && !cmd.parseFailed ? { operatorCommands: newCmds.map((c) => ({ id: c.id, text: c.text })) } : {}),
    };
    steps.push(step);
    await s3put(`${PREFIX}/steps/${i}.json`, JSON.stringify(step), 'application/json').catch(() => {});
    if (cmd.parseFailed && newCmds.length) pendingCmds = newCmds;
    for (const c of cmd.parseFailed ? [] : newCmds) {
      await operator.ack(c, { status: 'applied', step: i, action: cmd.action, screen: screenName, reply: String(cmd.thinking || '').slice(0, 400) });
    }

    // 記憶地圖:建/更新畫面節點 + 轉移邊。
    // 彈窗 / 中獎 / 教學 / 載入記在目前所在的場景(prevPageId)底下,不長新節點(見 memoryGraph.mjs)。
    const { pageId: pid, isNew, stateId, stateIsNew, variantId, variantIsNew } = upsertPage(struct, { name: screenName, pHash: curPhash, module: cmd.module, hostPageId: prevPageId });
    if (isNew) await s3put(`${MEM_PREFIX}/screenshots/${pid}.png`, Buffer.from(shot, 'base64'), 'image/png').catch(() => {});
    if (stateIsNew) await s3put(`${MEM_PREFIX}/screenshots/${stateId}.png`, Buffer.from(shot, 'base64'), 'image/png').catch(() => {});
    // 場景裡明顯不同的新樣子:存一張,記憶地圖上疊在場景底下,點開可逐張看 / 標點擊位置。
    if (variantIsNew) await s3put(`${MEM_PREFIX}/screenshots/${variantId}.png`, Buffer.from(shot, 'base64'), 'image/png').catch(() => {});
    // 記憶命中(在 recordTransition 之前判斷,才分得出是不是舊記憶)。
    const memHit = memTrace.onStep({
      pageId: pid, screenName, prevPageId, navAction, prevTarget, screenChanged: effectiveChanged,
      injectedHints: scoped, action: cmd.action, target: typeof cmd.target === 'string' ? cmd.target : '',
    });
    step.memory = memHit;
    console.log(memTrace.formatLog(i, memHit));
    await s3put(`${PREFIX}/steps/${i}.json`, JSON.stringify(step), 'application/json').catch(() => {});
    if (prevPageId && pid) {
      if (prevPageId !== pid) {
        recordTransition(struct, prevPageId, pid, { action: navAction, target: prevTarget, op: navOp, variantId: prevVariantId });
        stepTransitions.set(i, { from: prevPageId, to: pid, action: navAction, target: prevTarget, variantId: prevVariantId });
      } else if (!effectiveChanged) recordMiss(struct, pid, { action: navAction, target: prevTarget, stateId: prevStateId, variantId: prevVariantId });
      else if (navOp) recordSelfOp(struct, pid, { action: navAction, target: prevTarget, op: navOp, stateId: prevStateId, variantId: prevVariantId });
    }
    struct.lastUpdatedAt = new Date().toISOString();
    await s3put(`${MEM_PREFIX}/structure.json`, JSON.stringify(struct), 'application/json').catch(() => {});

    // ── 輔助 Agent 背景核對(subagent seat)
    // 這一步看到的畫面 = 上一步動作的結果 → 判斷上一步有沒有生效,寫回上一步的紀錄。
    // 刻意不 await:掛在 teamPending,讓它跟下一步的 VLM 呼叫並行,不拖慢主迴圈。
    if (team?.enabled.subagent) {
      const idx = i;
      const observation = {
        screen: screenName,
        seen: typeof cmd.seen === 'string' ? cmd.seen : '',
        thinking: String(cmd.thinking || ''),
        ...(cmd.obs ? { obs: cmd.obs } : {}),
      };
      const actionText = `${cmd.action}${cmd.key ? ` key=${cmd.key}` : ''}`;
      const prevStep = steps.find((s) => s.index === idx - 1);
      const prevPlan = stepPlans.get(idx - 1) ?? null;
      const changed = anyChanged;
      const work = async () => {
        const rv = idx > 0
          ? await team.review({
            index: idx,
            prevAction: prevStep ? `${prevStep.action}${prevStep.key ? ` key=${prevStep.key}` : ''}` : '',
            prevPlan,
            observation,
            screenChanged: changed,
          }).catch(() => null)
          : null;
        if (rv && prevStep) {
          prevStep.review = { effect: rv.effect, ...(rv.note ? { note: rv.note } : {}), ...(rv.issues.length ? { issues: rv.issues } : {}) };
          await s3put(`${PREFIX}/steps/${prevStep.index}.json`, JSON.stringify(prevStep), 'application/json').catch(() => {});
        }
        // 上一步換了畫面,但輔助 Agent 判斷「到了不是預期的畫面」:那次轉場不算成功(下一步寫回記憶時一起上傳)。
        const tr = stepTransitions.get(idx);
        if (rv?.effect === 'unexpected' && tr && recordWrongTransition(struct, tr.from, tr.to, tr)) {
          console.log(`[記憶地圖] 第 ${idx} 步:輔助 Agent 判斷上一步到了預期外的畫面(${rv.note || '—'}),「${tr.action} ${tr.target}」這次不算成功、記成走錯`);
        }
        stepTransitions.delete(idx);
        const cur = steps.find((s) => s.index === idx);
        if (rv && cur && Object.keys(rv.facts).length) {
          cur.facts = rv.facts;
          await s3put(`${PREFIX}/steps/${idx}.json`, JSON.stringify(cur), 'application/json').catch(() => {});
        }
        team.record({ index: idx, screen: observation.screen, action: actionText, effect: rv?.effect });
        await team.maybeSummarize(idx).catch(() => {});
      };
      teamPending = (teamPending ?? Promise.resolve()).then(work, work);
    } else if (team) {
      // 只啟用決策 Agent 時也要記步驟歷史,決策 Agent 才看得到「最近做過什麼」。
      team.record({ index: i, screen: screenName, action: cmd.action });
    }

    // 瀏覽器 console:把這一步累積的訊息寫成一個片段(沒有訊息就不寫,不產生空檔案)。
    await browserLogs.collect(i, client.currentUrl()).catch(() => {});

    await writeStatus('running', `第 ${i + 1} 步:${cmd.action} @ ${screenName}`, steps.length);

    // 凍結畫面中止:DOM 與畫面連續多步都沒變 → 可能載入卡死/被外部驗證阻擋/需人工。
    // 前 STUCK_WAIT_STEPS 步只耐心等待(可能仍在載入),超過硬上限仍全無變化 → 判定 error 結束,
    // 避免步數無上限的任務在雲端無止盡空轉計費。(對齊真機 runner 的耐心+中止策略。)
    if (stuckCount >= 3) {
      const STUCK_WAIT_STEPS = 12;   // 前 12 步只耐心等待,不判死
      const STUCK_ABORT_STEPS = 24;  // 連續 24 步畫面全無變化 → 判定卡死中止
      const loadingHint = /loading|載入|载入|請稍候|请稍候|connecting|連線中|连接中|加载|驗證|验证|captcha|recaptcha/i;
      const looksLoading = loadingHint.test(String(cmd.thinking || '')) || loadingHint.test(String(screenName || ''));
      if (stuckCount >= STUCK_ABORT_STEPS) {
        finalState = 'error';
        finalMsg = looksLoading
          ? `畫面連續 ${stuckCount} 步無變化且停在載入/驗證畫面 —— 可能頁面載入失敗/逾時或被外部驗證(如 reCAPTCHA)阻擋。已中止,避免空轉。`
          : `畫面連續 ${stuckCount} 步無變化,無法前進 —— 可能當機/卡死或需人工介入。已中止,避免空轉。`;
        await writeStatus('error', finalMsg, steps.length);
        break;
      }
    }

    // 死循環偵測:只有「做了動作、DOM 與畫面都沒反應」才算卡死(判準演進見 loopGuard.mjs)。
    // 2026-10-20 兩次實機誤殺都是同一個坑的不同層:
    //   job-mvg3h10o —— 照「畫面名」計數,登入表單本來就要在一個畫面走十幾步 → 誤殺
    //   job-mvgdtt5i —— 改看 pHash,但 pHash 偵測不到「輸入框多一個字」,表單每步都算沒變 → 又誤殺
    // 現在餵「DOM 指紋 或 pHash」的聯集,兩個訊號都看不到反應才計數。
    const loop = loopGuard.observe({
      screen: screenName,
      step: i,
      action: cmd.action,
      prevAction,
      changed: anyChanged,
    });
    if (loop.abort) {
      finalState = 'fail';
      finalMsg = loopGuard.message(screenName, loop.seen, loop.reason);
      break;
    }

    // 連續解析失敗 = 模型輸出異常(AI 測試失敗),中止並明確回報。
    consecParseFail = cmd.parseFailed ? consecParseFail + 1 : 0;
    if (consecParseFail >= 10) { finalState = 'error'; finalMsg = `VLM 連續 ${consecParseFail} 次回應無法解析為有效動作 —— 模型輸出格式異常,已中止(避免誤判為完成)。`; break; }
    // 模型呼叫失敗時 decide() 回 done:這是 AI 測試代理失敗,不可判 pass。
    if (cmd.action === 'done' && trace && trace.ok === false) { finalState = 'error'; finalMsg = String(cmd.thinking || '模型呼叫失敗'); break; }
    if (cmd.action === 'done') {
      // ── 輔助 Agent 核對「完成」宣告(subagent seat)
      // 【以測項為主】案例帶結構化測項且已走到最後一項並宣告完成 → 權威完成,不讓輔助 Agent
      // (靠知識庫/弱模型)用知識庫延伸出來的理由逼測試繼續。這是「只叫它進畫面就結束」卻被
      // 硬測下去、最後誤判失敗的根因修正,與 Device Farm runner 同一套判準。
      const reachedAllItems = team && team.scriptTotal >= 1 && team.scriptStep >= team.scriptTotal;
      const authoritativeDone = scripted && reachedAllItems;
      // 測試人員這一步下了指令 → 以他的意思為準,不核對。
      const operatorDirected = Boolean(pointCmd) || newCmds.length > 0;
      // scripted 時最多核對 1 次就放行,避免弱模型反覆否決;一般探索維持 3 次。
      const vetoCap = scripted ? 1 : 3;
      const vd = team?.enabled.subagent && !operatorDirected && !authoritativeDone && teamDoneRejects < vetoCap
        ? await team.verifyDone({ index: i, observation: { screen: screenName, thinking: cmd.thinking, ...(cmd.obs ? { obs: cmd.obs } : {}) } }).catch(() => null)
        : null;
      // 【測項完成要有畫面證據】權威完成時另請核對者看最後一張截圖、只核對腳本列的測項(見 Device Farm runner)。
      // 沒證據 → 退回那一項再給一次機會;第二次還是沒證據 → 判受阻(Blocked),不判通過。
      const iv = team && !operatorDirected && authoritativeDone && itemVerifyRejects < ITEM_VERIFY_CAP
        ? await team.verifyItems({
          index: i,
          observation: { screen: screenName, thinking: cmd.thinking, evidence: typeof cmd.scriptEvidence === 'string' ? cmd.scriptEvidence : '' },
          image: { b64: ds.b64, format: visionFmt },
        }).catch(() => null)
        : null;
      if (iv) {
        step.itemCheck = iv;
        await s3put(`${PREFIX}/steps/${i}.json`, JSON.stringify(step), 'application/json').catch(() => {});
      }
      if (iv && iv.ok === false) {
        itemVerifyRejects++;
        const list = team.scriptItems ?? [];
        const n = iv.firstUnmet || list.length || 1;
        const itemText = String(list[n - 1] ?? '').slice(0, 120);
        console.log(`[測項核對] 第 ${i} 步:宣告全部完成,但第 ${n} 項沒有畫面證據(第 ${itemVerifyRejects} 次):${iv.missing || '—'}`);
        if (itemVerifyRejects >= ITEM_VERIFY_CAP) {
          finalState = 'fail';
          finalMsg = `測項完成未經證實(Blocked):第 ${n}/${list.length || n} 項「${itemText}」沒有畫面證據(${iv.missing || '核對者在最後畫面看不到'})。` +
            `AI 宣告全部完成 ${itemVerifyRejects} 次都沒通過核對,不判通過。最後畫面「${screenName}」。`;
          console.log(`[測項核對] ${finalMsg}`);
          await s3put(`${PREFIX}/steps/${i}.json`, JSON.stringify(step), 'application/json').catch(() => {});
          break;
        }
        team.setScriptStep(n);
        step.action = 'wait'; step.override = 'reject_done'; delete step.expect;
        await s3put(`${PREFIX}/steps/${i}.json`, JSON.stringify(step), 'application/json').catch(() => {});
        controlNote = `\n【測項核對|測項為主】你宣告全部完成,但核對者看這張畫面,第 ${n} 項「${itemText}」還沒有證據:${iv.missing || '畫面與測項不符'}。` +
          '請重新確認目前實際在哪個頁面(不要沿用之前的判斷),把這一項真的做到;做不到就說明被什麼擋住。';
        continue;
      }
      if (vd && vd.ok === false) {
        teamDoneRejects++;
        // 這一步改記成等待:它沒有對頁面做任何事,報告不該把它當成一次有效操作。
        step.action = 'wait'; step.override = 'reject_done'; step.doneCheck = vd; delete step.expect;
        await s3put(`${PREFIX}/steps/${i}.json`, JSON.stringify(step), 'application/json').catch(() => {});
        controlNote = scripted
          ? `\n【提醒|測項為主】還差:${vd.missing || '腳本項目未完成'}。只需完成測試腳本列出的測項;知識庫僅供理解網站,不要延伸腳本以外的操作。所有測項完成後即可 done。`
          : `\n【輔助 Agent 核對】你宣告測試完成,但還缺:${vd.missing || '腳本還沒全部完成'}。請繼續完成測試腳本,不要再提早 done。`;
        continue;
      }
      finalState = 'pass'; finalMsg = cmd.thinking || '流程完成'; break;
    }
    // AI 思考期間按了停止:不要再把動作送到頁面。
    if (await cancelRequested()) { finalState = 'cancelled'; finalMsg = '使用者取消'; break; }
    // 實際操作用視埠像素座標。
    const deviceCmd = { ...cmd };
    if (cmd.x != null && Number.isFinite(cmd.x)) deviceCmd.x = toDevX(cmd.x);
    if (cmd.y != null && Number.isFinite(cmd.y)) deviceCmd.y = toDevY(cmd.y);
    if (cmd.x2 != null && Number.isFinite(cmd.x2)) deviceCmd.x2 = toDevX(cmd.x2);
    if (cmd.y2 != null && Number.isFinite(cmd.y2)) deviceCmd.y2 = toDevY(cmd.y2);
    // path 的每個點、circle 的半徑同樣要換算到視埠像素(漏掉手勢會整個縮在左上角)。
    if (Array.isArray(cmd.points) && cmd.points.length) {
      deviceCmd.points = cmd.points.map((p) => ({ x: toDevX(p.x), y: toDevY(p.y) }));
    }
    if (cmd.radius != null && Number.isFinite(cmd.radius)) {
      deviceCmd.radius = Math.round(cmd.radius * (cw > 0 ? origW / cw : 1));
    }
    // 憑證替換:僅在「輸入到頁面」時換成真值。缺值時重載一次後 fail closed,不輸入 literal `${...}`。
    if (deviceCmd.action === 'type' && typeof deviceCmd.text === 'string' && deviceCmd.text.length > 0) {
      try {
        let sub = await substituteText(deviceCmd.text, appCredentials);
        if (sub.missing.length > 0) {
          appCredentials = await loadAppCredentials();
          sub = await substituteText(deviceCmd.text, appCredentials);
        }
        if (sub.missing.length > 0) {
          const missingKeys = sub.missing.map((x) => x.replace(/^\$\{|\}$/g, ''));
          finalState = 'error';
          finalMsg = `測試案例引用的憑證尚未設定:${missingKeys.join('、')}。請在應用管理設定同名 key。`;
          await writeStatus('error', finalMsg, steps.length);
          break;
        }
        deviceCmd.text = sub.text;
      } catch (e) {
        finalState = 'error'; finalMsg = `測試憑證解析失敗:${String(e?.message || e).slice(0, 200)}`;
        await writeStatus('error', finalMsg, steps.length);
        break;
      }
    }
    let actOk = false;
    try {
      await client.act(deviceCmd);
      actOk = true;
      consecFail = 0;
    } catch (e) {
      const why = String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300);
      // 「這個平台不支援這個動作 / 動作欄位不齊」不是瀏覽器故障:不計入連續失敗
      // (否則三次就把任務判成 error),改成告訴 AI 換做法。
      if (/不支援的動作|至少需要 2 個座標點|算不出有效的路徑/.test(why)) {
        console.warn(`[act] 第 ${i} 步 ${cmd.action}:${why} —— 不計入連續失敗,改要求 AI 換做法`);
        controlNote += `【系統】這一步的「${cmd.action}」沒有送到頁面:${why}。請改用其他可用動作完成同一件事,並確認動作需要的欄位都給齊了。`;
      } else {
        console.warn(`[act] 第 ${i} 步 ${cmd.action} 失敗(連續 ${consecFail + 1} 次):${why}`);
        consecFail++;
        if (consecFail >= CONSEC_FAIL_LIMIT) { finalState = 'error'; finalMsg = `連續動作失敗(${consecFail} 次):${why}`; break; }
      }
    }
    // 導覽圖:AI 沒給畫面名時沿用上一個已知畫面;該步只是 wait 則不覆蓋真正造成轉場的動作。
    prevAction = cmd.action; // 給 prompt 用
    if (cmd.screen) prevScreen = screenName;
    if (pid) {
      prevPageId = pid; prevStateId = stateId ?? null; prevVariantId = variantId ?? null; navAction = cmd.action; prevTarget = typeof cmd.target === 'string' ? cmd.target : '';
      navOp = actOk && !cmd.override ? opFromCmd(cmd, cw, ch) : null;
    }
    else if (cmd.action !== 'wait') { navAction = cmd.action; prevTarget = ''; navOp = null; }
    await sleep(2500);
    // DOM:網址觸發(url:)與禁止元件(forbid)在每一步動作生效之後檢查。
    await dom.tick({ step: i });
  }

  // DOM 結束時的檢查(end)+ 最後一次禁止元件檢查。取消的任務不做 end(使用者要它停)。
  if (dom.active) {
    await writeStatus('running', '執行測試腳本的 DOM 檢查', steps.length);
    await dom.finish({
      step: steps.length ? steps[steps.length - 1].index : 0,
      runState: finalState,
      ...(finalState === 'cancelled' ? { skipEnd: '使用者取消,未執行結束時的檢查' } : {}),
    }).catch((e) => console.warn('[dom] finish 失敗(不影響測試):', e?.message || e));
  }

  // 停止即時串流(先停,避免 quit 後仍嘗試上傳)。
  clearInterval(liveTimer);
  await stopScreencast().catch(() => {});
  // 最後一段(不滿 2 秒也要)編完上傳,回放才看得到結尾。
  if (clips) {
    await clips.stop().catch(() => {});
    console.log(`[web-clip] 共上傳 ${clips.uploaded} 段${clips.dead ? '(中途停用)' : ''}`);
  }

  // 等輔助 Agent 對最後一步的核對落地,否則最後一筆 review 會來不及寫進報告。
  if (teamPending) await Promise.race([teamPending, sleep(15000)]).catch(() => {});

  // 最後一批 console 訊息(最後一步之後、以及結束途中發生的)也要寫出去。
  await browserLogs.collect(steps.length, client.currentUrl()).catch(() => {});

  // 【AI 學習 B】接管期間的操作序列:寫出供「轉成可重跑的測試腳本」使用。
  if (takeoverScript.length > 0) {
    await s3put(`${PREFIX}/takeover-script.json`, JSON.stringify({
      jobId: JOB, startUrl: START_URL, platform: 'web',
      actions: takeoverScript, generatedAt: new Date().toISOString(),
    }), 'application/json').catch(() => {});
    console.log(`[takeover] 已記錄 ${takeoverScript.length} 個手動操作,可轉成測試腳本`);
  }
  console.log(`[console] 共 ${browserLogs.stats.all} 則(錯誤 ${browserLogs.stats.error}、警告 ${browserLogs.stats.warn})`);

  console.log(memTrace.summaryLog());
  await s3put(`${PREFIX}/memory-usage.json`, JSON.stringify(memTrace.summary()), 'application/json').catch(() => {});
  const nodes = Object.values(struct.pages).map((p) => ({ id: p.id, name: p.name, screenshotKey: `${MEM_PREFIX}/screenshots/${p.id}.png` }));
  // 結束前才按停止:以使用者的「停止」為準;真的完成(pass)則保留。
  if (finalState !== 'pass' && finalState !== 'cancelled' && await cancelRequested()) { finalState = 'cancelled'; finalMsg = '使用者取消'; }
  const report = {
    jobId: JOB, state: finalState, message: finalMsg, task: TASK,
    device: { w: VP_W || 1280, h: VP_H || 800 },
    // 實際跑的瀏覽器引擎與版本(報告表頭與適用邊界用;不同引擎的結果不能互相代表)。
    browser: { engine: client.engine, version: client.browserVersion },
    vlmModel: VLM, runnerVersion: RUNNER_VERSION,
    // 弱網條件的施加紀錄(要求什麼、實際套了什麼、哪一項做不到)。
    // 報告的適用邊界要據此判斷能不能主張「這個網路條件下驗過」。
    ...(networkConditions ? { networkConditions } : {}),
    // DOM 準備 / 檢查 / 禁止的逐項結果(不是 AI 步驟,不算進 AI 指標;報告另列並據以驗收)。
    ...(dom.active ? { domChecks: { version: 1, items: dom.results() } } : {}),
    ...(evidence?.profiles ? { evidenceProfiles: evidence.profiles } : {}),
    // 三個 Agent 協作:tokens 是三席合計,tokensBySeat 分開記(費用頁依各席位的模型單價分別計算)。
    ...(team ? {
      tokensBySeat: { vlm: { ...tok }, agent: { ...team.tokens.agent }, subagent: { ...team.tokens.subagent } },
      seatModels: { vlm: VLM, ...(AGENT_MODEL ? { agent: AGENT_MODEL } : {}), ...(SUBAGENT_MODEL ? { subagent: SUBAGENT_MODEL } : {}) },
    } : {}),
    // 瀏覽器 console 統計:報告引擎可據此提「網站有 N 個 JS 錯誤」這類發現。
    consoleStats: browserLogs.stats,
    // 接管統計:報告要分開講「AI 做了幾步 / 人工接管幾步」,不能把人做的算在 AI 身上。
    ...(takeover.stats.actions > 0 ? { takeoverStats: takeover.stats } : {}),
    stepCount: steps.length, steps, navGraph: { nodes, edges: struct.edges },
    tokens: team ? addUsage(addUsage(tok, team.tokens.agent), team.tokens.subagent) : { ...tok },
    // 依「實際呼叫的模型」記的 token(含重問、備援模型、快取)—— 費用以它為準。
    tokensByModel: mergeByModel(vlmLedger.byModel(), team?.tokensByModel?.() ?? {}),
    generatedAt: new Date().toISOString(),
  };
  await s3put(`${PREFIX}/report.json`, JSON.stringify(report), 'application/json').catch(() => {});
  // 費用定案(執行環境算到這一刻;task 停止前還有幾秒收尾,金額以 AWS 帳單為準)。
  if (meter) {
    meter.end();
    if (usageTimer) clearInterval(usageTimer);
    await writeUsage();
  }
  await writeStatus(finalState, finalMsg, steps.length);
  // 狀態快照:只在 pass 時建立(那一刻的狀態至少是能用的)。終態已經寫好,這裡不再寫 status ——
  // 快照只是副產物,失敗或很慢都不該讓任務停在「執行中」。
  // 手動建立快照:只有測試人員真的按了「存成快照」才存(時間到自動結束的不存)。
  const snapOk = snap.target && finalState === 'pass' && (snap.on !== 'request' || await snapWatch.requested(0));
  if (snapOk) {
    try {
      const t0 = Date.now();
      const cap = await client.captureState({ log: (m) => console.log(m) });
      const body = {
        version: 1, kind: 'web', jobId: JOB, createdAt: new Date().toISOString(),
        url: START_URL, viewport: { width: VP_W || 1280, height: VP_H || 800 },
        state: cap.state, idb: cap.idb,
      };
      const text = JSON.stringify(body);
      const summary = summarizeWebState(body);
      await s3put(`${snap.target}.json`, text, 'application/json');
      await s3put(`${snap.target}.meta.json`, JSON.stringify({
        version: 1, kind: 'web', jobId: JOB, createdAt: body.createdAt, url: START_URL,
        viewport: body.viewport, bytes: Buffer.byteLength(text), ...summary,
      }), 'application/json');
      console.log(`[snapshot] 已建立 ${snap.target}.json:cookie ${summary.cookies.length}、localStorage origin ${summary.localStorage.length}、IndexedDB 資料庫 ${summary.indexedDB.length}、${Math.round(Buffer.byteLength(text) / 1024)} KB,耗時 ${Date.now() - t0}ms`);
      // 快照記錄(快照分頁列的、送出任務時選的那一筆):資料存好之後才寫。
      const rec = await writeSnapshotRecord({
        s3, m: { GetObjectCommand, PutObjectCommand, CopyObjectCommand }, bucket: BUCKET, prefix: PREFIX,
        sizeBytes: Buffer.byteLength(text), jobId: JOB,
      });
      console.log(`[snapshot] 記錄 ${JSON.stringify(rec)}`);
    } catch (e) {
      console.warn(`[snapshot] 建立失敗(不影響測試結果):${e?.message || e}`);
    }
  } else if (snap.target) {
    console.log(`[snapshot] 不建立(on=${snap.on} state=${finalState})`);
  }
  await client.quit().catch(() => {});
}

/**
 * job.json 的快照計畫(API 送出任務時決定;見 infra/lambda/api/snapshots.ts)。
 * 只接受這個租戶、這個 App 底下的 key(job.json 被改壞也碰不到別人的資料)。
 * 讀不到 job.json 就當作沒有快照。
 */
async function loadSnapshotSettings() {
  const job = await readJson(`${PREFIX}/job.json`);
  snapWatch = createSnapshotWatch({ s3, bucket: BUCKET, prefix: PREFIX, GetObjectCommand, job });
  const appPrefix = `tenants/${process.env.PA_TENANT}/apps/${APP_ID || job?.appId}/`;
  const ok = (k) => typeof k === 'string' && k.startsWith(appPrefix) && !k.includes('..');
  const restore = ok(job?.snapshot?.restore?.dataBase) ? job.snapshot.restore.dataBase : null;
  const target = ok(job?.snapshot?.target?.dataBase) ? job.snapshot.target.dataBase : null;
  return { restore, target, on: job?.snapshot?.target?.on ?? 'pass' };
}

async function readJson(key) {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    return JSON.parse(await r.Body.transformToString());
  } catch {
    return null;
  }
}

main().catch(async (e) => { await writeStatus('error', String(e), 0); process.exitCode = 1; });
