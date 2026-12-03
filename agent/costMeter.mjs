/**
 * 任務花費計量(所有 runner 共用):模型 token、執行環境時數、真機分鐘、網路、S3 請求。
 *
 * 單價不寫在這裡 —— engine 啟動執行環境前把 `${prefix}/cost-plan.json` 寫好(單價來自
 * infra/lambda/api/runtimePricing.ts 與 pricing.ts),runner 只讀、只乘。這樣「畫面上顯示的單價」
 * 與「預算閘口用的單價」是同一份,不會兩邊各寫各的。
 *
 * 寫出 `${prefix}/usage.json`(執行中每 30 秒、結束時一次):前端的費用明細與 API 的計算都讀它。
 *
 * 預算只算這個任務自己的費用(模型 + 執行環境 + 真機 + 網路 + S3 請求 + 任務開始前的知識庫查詢);
 * 平台共用的固定費用(NAT 時數、UI-TARS、儲存)不算進來。
 */
import { readFileSync } from 'node:fs';

/** Linux 網路卡累計位元組(/proc/net/dev,排除 lo);讀不到(Windows / macOS)回 null。 */
export function readNetBytes(read = () => readFileSync('/proc/net/dev', 'utf8')) {
  let text;
  try { text = read(); } catch { return null; }
  let rx = 0, tx = 0, seen = false;
  for (const line of String(text).split('\n').slice(2)) {
    const m = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
    if (!m || m[1] === 'lo') continue;
    const f = m[2].trim().split(/\s+/).map(Number);
    if (f.length < 9 || !Number.isFinite(f[0]) || !Number.isFinite(f[8])) continue;
    rx += f[0]; tx += f[8]; seen = true;
  }
  return seen ? { rxBytes: rx, txBytes: tx } : null;
}

const GB = 1024 ** 3;
const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** tokens × 單價(含快取 token);查無單價的模型回 null(呼叫端記為「無法計價」,不當成 0)。 */
export function modelUsd(price, t) {
  if (!price) return null;
  return (n(t?.input) * price.inputPerM + n(t?.output) * price.outputPerM + n(t?.cacheWrite) * price.cacheWritePerM + n(t?.cacheRead) * price.cacheReadPerM) / 1e6;
}

/**
 * @param {object} o
 * @param {any} o.plan                     cost-plan.json 內容(可為 null:舊 engine / 讀不到 → 只記用量、不擋預算)
 * @param {() => Record<string, any>} o.tokensByModel  目前累計的 token(依實際模型)
 * @param {() => number} [o.now]
 * @param {() => ({rxBytes:number, txBytes:number} | null)} [o.readNet]
 */
export function createCostMeter({ plan, tokensByModel, now = Date.now, readNet = readNetBytes }) {
  const startedAt = now();
  const net0 = readNet();
  const s3 = { puts: 0, putBytes: 0, gets: 0, getBytes: 0 };
  let device = null; // { startedAt, endedAt?, minutes? }
  let endedAt = null;
  let budgetStopped = false;

  const runtimeStart = () => {
    const t = Date.parse(plan?.runtime?.startedAt ?? '');
    return Number.isFinite(t) ? Math.min(t, startedAt) : startedAt;
  };

  function netDelta() {
    if (!net0) return null;
    const cur = readNet();
    if (!cur) return null;
    return { rxBytes: Math.max(0, cur.rxBytes - net0.rxBytes), txBytes: Math.max(0, cur.txBytes - net0.txBytes) };
  }

  /** 目前花費(美元),分項。 */
  function spend() {
    const t = endedAt ?? now();
    const prices = plan?.modelPrices ?? {};
    let models = 0;
    for (const [id, tok] of Object.entries(tokensByModel() ?? {})) models += modelUsd(prices[id], tok) ?? 0;
    const hours = Math.max(0, t - runtimeStart()) / 3_600_000;
    // Fargate / EC2 最低計費 1 分鐘。
    const billedHours = Math.max(hours, 1 / 60);
    const runtime = n(plan?.runtime?.usdPerHour) * billedHours;
    let deviceUsd = 0;
    if (device && plan?.device) {
      const end = device.endedAt ?? t;
      const minutes = device.minutes ?? Math.ceil(Math.max(0, end - device.startedAt) / 60_000);
      deviceUsd = minutes * n(plan.device.usdPerMinute);
    }
    const d = netDelta();
    // 經 S3 Gateway Endpoint 的流量不經 NAT,扣掉;其餘(Bedrock、Device Farm、遊戲伺服器)走 NAT。
    const natBytes = d ? Math.max(0, d.rxBytes + d.txBytes - s3.putBytes - s3.getBytes) : 0;
    const network = plan?.natThroughRunner === false ? 0 : (natBytes / GB) * n(plan?.natUsdPerGb);
    const requests = s3.puts * n(plan?.s3PutUsd) + s3.gets * n(plan?.s3GetUsd);
    const preRun = n(plan?.preRunUsd);
    const total = models + runtime + deviceUsd + network + requests + preRun;
    return { models, runtime, device: deviceUsd, network, requests, preRun, total, natBytes };
  }

  return {
    countPut(bytes) { s3.puts++; s3.putBytes += n(bytes); },
    countGet(bytes) { s3.gets++; s3.getBytes += n(bytes); },
    /** 真機 session 開始 / 結束(Device Farm 依裝置分鐘計費)。 */
    deviceStarted(ms = now()) { device = { startedAt: ms }; },
    deviceEnded(ms = now(), minutes) { if (device) { device.endedAt = ms; if (Number.isFinite(minutes)) device.minutes = minutes; } },
    spend,
    get budgetUsd() { return typeof plan?.budgetUsd === 'number' && plan.budgetUsd > 0 ? plan.budgetUsd : null; },
    /** 已達預算(有設預算才會是 true)。 */
    overBudget() {
      const b = this.budgetUsd;
      if (b === null) return false;
      const hit = spend().total >= b;
      if (hit) budgetStopped = true;
      return hit;
    },
    end(ms = now()) { if (endedAt === null) endedAt = ms; },
    /** usage.json 的內容。 */
    usage() {
      const s = spend();
      const d = netDelta();
      return {
        version: 1,
        startedAt: new Date(startedAt).toISOString(),
        updatedAt: new Date(now()).toISOString(),
        ...(endedAt !== null ? { endedAt: new Date(endedAt).toISOString() } : {}),
        tokensByModel: tokensByModel() ?? {},
        s3: { ...s3 },
        net: d ? { ...d, natBytes: s.natBytes } : null,
        ...(device ? { device: { startedAt: new Date(device.startedAt).toISOString(), ...(device.endedAt ? { endedAt: new Date(device.endedAt).toISOString() } : {}), ...(device.minutes !== undefined ? { minutes: device.minutes } : {}) } } : {}),
        spentUsd: Math.round(s.total * 1e6) / 1e6,
        spentByCategory: Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'total' && k !== 'natBytes').map(([k, v]) => [k, Math.round(v * 1e6) / 1e6])),
        budgetUsd: this.budgetUsd,
        ...(budgetStopped ? { budgetStopped: true } : {}),
        hasPlan: Boolean(plan),
      };
    },
  };
}

/** 讀 cost-plan.json(engine 寫的);讀不到回 null(舊任務或 engine 尚未部署新版)。 */
export async function loadCostPlan(getText) {
  try {
    const t = await getText();
    const p = JSON.parse(t);
    return p && typeof p === 'object' ? p : null;
  } catch {
    return null;
  }
}
