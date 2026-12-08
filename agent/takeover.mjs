/**
 * 接管模式(takeover):測試人員自己動手操作被測畫面,AI 退到旁邊看。
 *
 * 為什麼不沿用既有的 commands/ 指令通道
 * ────────────────────────────────────
 * 那條通道是給「偶發的一句指示」用的,拿來即時driving 會壞在兩個地方:
 *   1. MAX_COMMANDS_PER_JOB = 100 —— 手動操作幾十下就滿了
 *   2. writeCommand 每次寫入都先 LIST 整個前綴(O(n)),操作越多寫入越慢
 * 所以接管走自己的前綴 takeover/<id>.json,用「游標」讀(StartAfter),寫入不 LIST。
 * id 是時間可排序的,字典序 == 時間序。
 *
 * 為什麼延遲會變短
 * ────────────────
 * 原本測試人員的點擊只在「步與步之間」被取用,而那個迴圈被 VLM 綁住:
 * 等 VLM 回應(實測 2.1~3.9 秒)+ 動作後固定等待 2.5 秒,整體 5~10 秒才落地。
 * 接管開啟時 runner 不呼叫 VLM,改成這裡的快速輪詢(預設 250ms)收到就做,
 * 同時也不產生模型費用。
 *
 * 狀態與輸入分開
 * ──────────────
 * takeover.json  { enabled, by, at }   開關(前端切換;runner 每輪讀,有短快取)
 * takeover/<id>.json                   一筆操作(相對座標 0–1,與裝置解析度無關)
 * takeover-ack/<id>.json               回執(前端顯示「已在裝置上執行」)
 */

/** 允許的操作種類。與兩個 runner 的 client.act 能力對齊。 */
export const TAKEOVER_KINDS = ['tap', 'doubletap', 'hold', 'drag', 'scroll', 'key', 'type', 'back', 'swipe', 'dom'];

/** 依選擇器操作 DOM(只有網頁 runner 會執行;其他 runner 回執「失敗」)。 */
export const TAKEOVER_DOM_ACTIONS = ['click', 'type', 'check'];

/** 拖曳軌跡最多保留幾個點(前端已抽樣;這裡再擋一次,避免一筆操作塞進上千個點)。 */
export const TAKEOVER_PATH_MAX = 40;

/** 檔名 → id(只收合法 id,擋掉路徑穿越與垃圾檔名)。 */
const ID_RE = /^cmd-[a-z0-9]{6,32}$/;

function idsFromKeys(keys, prefix) {
  return keys
    .map((k) => (k.startsWith(prefix) ? k.slice(prefix.length) : ''))
    .filter((n) => n.endsWith('.json'))
    .map((n) => n.slice(0, -5))
    .filter((id) => ID_RE.test(id))
    .sort();
}

/** 0–1 的相對座標;格式不對回 null(不自行猜值)。 */
function validPoint(p) {
  if (!p || typeof p !== 'object') return null;
  const x = Number(p.x);
  const y = Number(p.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

/**
 * @param {object} o
 * @param {object} o.s3
 * @param {string} o.bucket
 * @param {string} o.jobPrefix  tenants/<t>/jobs/<jobId>
 * @param {{ListObjectsV2Command:Function, GetObjectCommand:Function, PutObjectCommand:Function}} o.cmds
 * @param {(m:string)=>unknown} [o.log]
 * @param {()=>number} [o.now]
 */
export function createTakeover({ s3, bucket, jobPrefix, cmds, log = () => {}, now = () => Date.now() }) {
  const statePrefix = `${jobPrefix}/takeover.json`;
  const inputPrefix = `${jobPrefix}/takeover/`;
  let cursor = null;        // 已讀到的最後一個 id(StartAfter 用)
  let on = false;           // 最近一次讀到的開關狀態
  let checkedAt = 0;
  let announced = false;    // 已經記過一次「進入接管」的 log
  const stats = { actions: 0, enteredAt: null, totalMs: 0 };

  return {
    get stats() {
      return { ...stats, enabled: on };
    },

    /**
     * 接管是否開啟。maxAgeMs 內用快取(避免每 250ms 都打一次 S3)。
     * 讀不到檔案 = 沒開(預設不接管,AI 照跑)。
     */
    async enabled(maxAgeMs = 1000) {
      if (maxAgeMs && now() - checkedAt < maxAgeMs) return on;
      checkedAt = now();
      let next = false;
      try {
        const r = await s3.send(new cmds.GetObjectCommand({ Bucket: bucket, Key: statePrefix }));
        const doc = JSON.parse(await r.Body.transformToString());
        next = doc?.enabled === true;
      } catch { next = false; } // 沒有檔案就是沒開
      if (next !== on) {
        on = next;
        if (on) {
          stats.enteredAt = now();
          if (!announced) { log('[takeover] 測試人員接管中:暫停 AI 決策,改執行手動操作'); announced = true; }
          else log('[takeover] 測試人員再次接管');
        } else {
          if (stats.enteredAt) stats.totalMs += now() - stats.enteredAt;
          stats.enteredAt = null;
          log('[takeover] 接管結束:交回 AI');
        }
      }
      return on;
    },

    /**
     * 讀出尚未處理的手動操作(依時間序)。用游標讀,不重複讀舊的。
     * 回 [{ id, kind, point?, to?, dragMs?, key?, text?, repeat?, holdMs? }]
     */
    async poll() {
      let keys = [];
      try {
        const res = await s3.send(new cmds.ListObjectsV2Command({
          Bucket: bucket,
          Prefix: inputPrefix,
          MaxKeys: 50,
          ...(cursor ? { StartAfter: `${inputPrefix}${cursor}.json` } : {}),
        }));
        keys = (res.Contents ?? []).map((o) => o.Key ?? '');
      } catch { return []; }
      const ids = idsFromKeys(keys, inputPrefix);
      const out = [];
      for (const id of ids) {
        cursor = id;
        try {
          const r = await s3.send(new cmds.GetObjectCommand({ Bucket: bucket, Key: `${inputPrefix}${id}.json` }));
          const c = JSON.parse(await r.Body.transformToString());
          const act = normalizeAction(c, id);
          if (act) { out.push(act); stats.actions += 1; }
          // 機密文字(密碼):讀進記憶體後立刻把 S3 上那一筆的內容抹掉,任務資料夾裡不留密碼。
          if (act?.secret) {
            const { text: _drop, ...rest } = c;
            await s3.send(new cmds.PutObjectCommand({
              Bucket: bucket,
              Key: `${inputPrefix}${id}.json`,
              Body: JSON.stringify({ ...rest, redacted: true }),
              ContentType: 'application/json',
            })).catch(() => {});
          }
        } catch { /* 讀不到就跳過,不重試(不卡住迴圈) */ }
      }
      return out;
    },

    /** 回執:前端據此顯示「已在裝置上執行」與實際落點。 */
    async ack(action, info) {
      await s3.send(new cmds.PutObjectCommand({
        Bucket: bucket,
        Key: `${jobPrefix}/takeover-ack/${action.id}.json`,
        Body: JSON.stringify({ id: action.id, ...info, at: new Date(now()).toISOString() }),
        ContentType: 'application/json',
      })).catch(() => {});
    },
  };
}

/**
 * 原始 JSON → runner 能用的操作。無法辨識回 null(寧可丟掉,也不要送一個亂猜的動作到裝置)。
 * 座標保持 0–1 相對值,由呼叫端換算成當前畫面像素 —— 接管期間裝置解析度可能和前端預覽不同。
 */
export function normalizeAction(c, id) {
  if (!c || typeof c !== 'object') return null;
  const kind = String(c.kind || '').toLowerCase();
  if (!TAKEOVER_KINDS.includes(kind)) return null;
  const base = { id: id ?? String(c.id ?? ''), kind };
  if (kind === 'tap') {
    const point = validPoint(c.point);
    if (!point) return null;
    return { ...base, point, ...(c.button === 'right' ? { button: 'right' } : {}) };
  }
  if (kind === 'doubletap') {
    const point = validPoint(c.point);
    return point ? { ...base, point } : null;
  }
  if (kind === 'hold') {
    const point = validPoint(c.point);
    return point ? { ...base, point, holdMs: clampInt(c.holdMs, 100, 8000, 800) } : null;
  }
  if (kind === 'scroll') {
    const point = validPoint(c.point);
    const notches = clampInt(c.notches, -20, 20, 0);
    return point && notches ? { ...base, point, notches } : null;
  }
  if (kind === 'drag' || kind === 'swipe') {
    const point = validPoint(c.point);
    const to = validPoint(c.to);
    if (!point || !to) return null;
    // path:實際拖過的軌跡(含起點與終點)。點不合法就整條丟掉,退回直線拖曳。
    const raw = Array.isArray(c.path) ? c.path.slice(0, TAKEOVER_PATH_MAX) : [];
    const path = raw.map(validPoint);
    const okPath = path.length >= 3 && path.every(Boolean) ? path : null;
    return { ...base, kind: 'drag', point, to, dragMs: clampInt(c.dragMs, 50, 5000, 600), ...(okPath ? { path: okPath } : {}) };
  }
  if (kind === 'key') {
    const key = String(c.key || '').trim().slice(0, 20);
    if (!key) return null;
    const repeat = clampInt(c.repeat, 1, 20, 1);
    const holdMs = c.holdMs === undefined || c.holdMs === null ? undefined : clampInt(c.holdMs, 10, 8000, 0);
    return { ...base, key, repeat, ...(holdMs ? { holdMs } : {}) };
  }
  if (kind === 'type') {
    const text = typeof c.text === 'string' ? c.text.slice(0, 500) : '';
    return text ? { ...base, text, ...(c.secret === true ? { secret: true } : {}) } : null;
  }
  if (kind === 'dom') {
    const domAction = String(c.domAction || '');
    const domSelector = typeof c.domSelector === 'string' ? c.domSelector : '';
    if (!TAKEOVER_DOM_ACTIONS.includes(domAction) || !/^(css|text|xpath)=/.test(domSelector) || domSelector.length > 320) return null;
    const selector = typeof c.selector === 'string' ? c.selector.slice(0, 300) : domSelector;
    if (domAction === 'type') {
      const text = typeof c.text === 'string' ? c.text.slice(0, 300) : '';
      if (!text) return null;
      return { ...base, domAction, selector, domSelector, text, ...(c.secret === true ? { secret: true } : {}) };
    }
    return { ...base, domAction, selector, domSelector };
  }
  return base; // back
}

/**
 * 手動操作 → 裝置指令(client.act 的格式)。兩個 runner 共用,同一個手勢在 Android / Windows / Web 語意一致。
 * w,h = 目前畫面像素(相對座標乘上去);platform 決定「右鍵 / 滾輪」在觸控裝置上要怎麼表現。
 *
 *   tap(右鍵)   滑鼠平台 → 右鍵點一下;觸控 → 長按 600ms(Android 上等同「右鍵選單」的手勢)
 *   doubletap     兩下之間的間隔由驅動端控制(網路延遲不能夾在兩下中間,否則遊戲只會看到兩次單擊)
 *   drag + path   照實際拖過的軌跡走(path 動作);沒有軌跡才走直線
 *   scroll        滑鼠平台 → 滾輪;觸控 → 往反方向滑(手指往上 = 內容往下捲)
 *
 * @param {object} act normalizeAction 的結果
 * @param {number} w
 * @param {number} h
 * @param {{ touch?: boolean }} [opt] touch = 觸控裝置(Android)
 * @returns {object|null}
 */
export function takeoverDeviceCmd(act, w, h, { touch = false } = {}) {
  const px = (p) => ({ x: Math.round(p.x * w), y: Math.round(p.y * h) });
  switch (act?.kind) {
    case 'tap':
      if (act.button === 'right') return touch ? { action: 'hold', ...px(act.point), holdMs: 600 } : { action: 'tap', ...px(act.point), button: 'right' };
      return { action: 'tap', ...px(act.point) };
    case 'doubletap':
      return { action: 'doubletap', ...px(act.point) };
    case 'hold':
      return { action: 'hold', ...px(act.point), holdMs: act.holdMs };
    case 'drag': {
      const a = px(act.point);
      const b = px(act.to);
      if (Array.isArray(act.path) && act.path.length >= 3) {
        return { action: 'path', points: act.path.map(px), durationMs: act.dragMs, x: a.x, y: a.y, x2: b.x, y2: b.y, pressMs: 0, drag: true };
      }
      return { action: 'swipe', x: a.x, y: a.y, x2: b.x, y2: b.y, durationMs: act.dragMs, drag: true };
    }
    case 'scroll': {
      const a = px(act.point);
      if (!touch) return { action: 'scroll', ...a, notches: act.notches };
      // 觸控:每格約畫面高的 12%,最多滑 70%;往下捲 = 手指往上滑。
      const dist = Math.round(Math.min(0.7, 0.12 * Math.abs(act.notches)) * h);
      const dir = act.notches > 0 ? -1 : 1;
      const y2 = Math.max(0, Math.min(h - 1, a.y + dir * dist));
      return { action: 'swipe', x: a.x, y: a.y, x2: a.x, y2, durationMs: 300, drag: true };
    }
    case 'key':
      return { action: 'key', key: act.key, repeat: act.repeat, ...(act.holdMs ? { holdMs: act.holdMs } : {}) };
    case 'type':
      // enter:false = 不要自動補 Enter(網頁驅動預設會補;接管時由測試人員自己決定要不要按)。
      return { action: 'type', text: act.text, enter: false };
    case 'back':
      return { action: 'back' };
    default:
      return null;
  }
}

/** 夾到 [lo, hi];不是數字回 fallback。 */
function clampInt(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}
