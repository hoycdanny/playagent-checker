/**
 * Playwright 瀏覽器 client(Web 後端用)—— 介面對齊 appiumClient.mjs 的 AppiumClient,
 * 讓 web runner 能沿用與 Device Farm runner 相同的「screenshot → VLM decide → act」迴圈。
 *
 * 對應關係:
 *   takeScreenshot()  → page.screenshot({ type:'png' })(視埠截圖,像素 == CSS 視埠像素)
 *   act(tap)          → page.mouse.click(x, y)
 *   act(swipe)        → mouse.move → down → move → up(拖曳/捲動)
 *   act(type)         → keyboard.type(帶 Enter 送出)
 *   act(key)          → keyboard.down → 按住 KEY_HOLD_MS → up(方向鍵 / WASD / Enter…;只開放遊戲常用鍵,可 repeat 連按)
 *   act(back)         → page.goBack()
 *   act(launch/goto)  → page.goto(url)
 *   getScreenSize()   → 視埠寬高
 *
 * 座標空間:web 的截圖像素 == 視埠 CSS 像素 == mouse.click 座標,三者一致,
 * 故 setCoordinateSpace/#toWindow 為恆等(保留同介面以相容 runner 呼叫)。
 */
import { chromium, firefox, webkit } from 'playwright';

/**
 * 瀏覽器引擎。三個都是 Playwright 官方映像內建的版本(Dockerfile.web 的 mcr.microsoft.com/playwright)。
 *   chromium = Chrome / Edge 的引擎(Blink)
 *   firefox  = Firefox 的引擎(Gecko)
 *   webkit   = Safari 的引擎(WebKit)—— 是 Playwright 在 Linux 上編的 WebKit,不是 macOS / iOS 上的 Safari 本體
 * 只有 Chromium 有 CDP,所以弱網模擬與 CDP screencast 只在 Chromium 上;其他引擎的即時畫面改用定時截圖。
 */
export const BROWSER_ENGINES = { chromium, firefox, webkit };
export function normalizeEngine(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'firefox' || s === 'webkit' ? s : 'chromium';
}
import { circleSequence, pathSequence } from './gestures.mjs';
import { normalizeKey } from './keyNames.mjs';
import { buildPageSignature } from './pageSignature.mjs';
import { createPageTracker, safePageUrl } from './pageTracker.mjs';
import { conditionRecord, toCdpPayload } from './networkConditions.mjs';
import { captureWebState, restoreIdb } from './webSnapshot.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));



/**
 * 按鍵按住時間(毫秒)與連按間隔。要大於雲端容器裡遊戲的一幀(低 fps 時 100–200 ms),
 * 否則以「每幀讀一次按鍵狀態」的引擎(RPG Maker、許多 canvas 遊戲)會漏掉按鍵。
 * 可用 PA_KEY_HOLD_MS 調整;模型也可在單步給 holdMs(長按衝刺等)。
 */
const KEY_HOLD_MS = Math.max(50, Math.min(1000, Number(process.env.PA_KEY_HOLD_MS) || 250));
const KEY_GAP_MS = 150;

/**
 * 標準按鍵名(見 keyNames.mjs)→ Playwright 的鍵名。
 * 只開放遊戲常用的鍵,避免模型亂送組合鍵(如 F5 重整、Ctrl+W 關頁)把測試環境弄壞。
 * 模型或測試腳本寫 ArrowUp / ↑ / PgDn / KeyZ / Shift 都會先正規化成標準名。
 */
const KEYS = {
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  enter: 'Enter', escape: 'Escape', space: 'Space', tab: 'Tab',
  shift: 'Shift', ctrl: 'Control', alt: 'Alt',
  backspace: 'Backspace', delete: 'Delete', home: 'Home', end: 'End',
  pageup: 'PageUp', pagedown: 'PageDown',
  ...Object.fromEntries('abcdefghijklmnopqrstuvwxyz'.split('').map((c) => [c, `Key${c.toUpperCase()}`])),
  ...Object.fromEntries('0123456789'.split('').map((d) => [d, `Digit${d}`])),
};

export class PlaywrightClient {
  #browser;
  #context;
  /**
   * 「作用中分頁」。截圖、DOM 指紋、點擊、按鍵全部走這個物件,所以只要把它換掉,
   * 整個 runner 就自然跟著看新分頁 —— 不需要改任何呼叫點。
   */
  #page;
  /** 分頁追蹤(開新視窗 / 彈出視窗關閉時決定作用中分頁);規則見 pageTracker.mjs。 */
  #tracker;
  #w;
  #h;
  /** 目前的 CDP screencast 設定與卸除函式;切換分頁時要重綁,否則即時畫面會停在舊分頁。 */
  #cast = null;
  /** 施加網路條件用的 CDP session(解除條件時要用同一個)。 */
  #netCdp = null;
  /** 瀏覽器 console / 錯誤 / 失敗請求的接收端(runner 設定;等同 DevTools 的 Console)。 */
  #logSink = null;

  constructor(browser, context, page, viewport) {
    this.#browser = browser;
    this.#context = context;
    this.#page = page;
    this.#w = viewport.width;
    this.#h = viewport.height;
    this.#tracker = createPageTracker({
      context,
      page,
      log: (m) => console.log(m),
      // 每個分頁(含之後開的新分頁)都要掛 console 監聽,否則新分頁的錯誤會漏掉。
      onPageAdded: (p, idx) => this.#attachLogs(p, idx),
      // 切到新分頁時:帶到前景(headless 不帶會不重繪)+ 把即時串流接到新分頁。
      onActiveChange: (p) => {
        this.#page = p;
        void (async () => {
          try { await p.bringToFront(); } catch { /* 分頁可能已關閉 */ }
          await this.#rebindCast();
        })();
      },
    });
  }

  /**
   * 目前該操作的分頁。彈出視窗可能自己關掉,對已關閉的 Page 操作會拋錯並中斷整個 runner,
   * 所以每次碰頁面之前都先問 tracker 一次。
   */
  #ensureAlive() {
    this.#page = this.#tracker.active();
    return this.#page;
  }

  /** 取走「分頁切換了」的說明(取走即清空)。runner 把它加進該回合給 AI 的訊息。 */
  consumePageSwitchNote() {
    return this.#tracker.consumeNote();
  }

  /**
   * 訂閱瀏覽器 console / 未捕捉錯誤 / 失敗請求 / 對話框 —— 等同 DevTools 的 Console 分頁。
   * 要在 create() 之後「立刻」呼叫:設定之前發生的事件沒有人收,會漏掉。
   * 已經開著的分頁會補掛,之後開的新分頁由 pageTracker 的 onPageAdded 自動掛。
   * @param {(e:{type?:string,level?:string,tag?:string,msg:string,at?:number,pageIndex?:number})=>unknown} cb
   */
  onBrowserLog(cb) {
    this.#logSink = cb;
    for (const p of this.#context.pages()) this.#attachLogs(p, this.#tracker.indexOf(p) || 1);
  }

  /**
   * 把一個分頁的瀏覽器事件接到 #logSink。同一個分頁重複呼叫會重複掛,所以用旗標擋住
   * (onBrowserLog 的補掛與 onPageAdded 可能都碰到同一個分頁)。
   */
  #attachLogs(page, pageIndex) {
    if (!this.#logSink || page.__paLogsAttached) return;
    page.__paLogsAttached = true;
    const emit = (e) => {
      try { this.#logSink?.({ at: Date.now(), pageIndex, ...e }); } catch { /* 收集端錯誤不影響測試 */ }
    };
    // console.log / warn / error / info / debug…
    page.on('console', (m) => {
      let where = '';
      try {
        const l = m.location();
        if (l?.url) where = ` @ ${String(l.url).split('/').pop()}:${l.lineNumber ?? 0}`;
      } catch { /* 位置拿不到就不寫 */ }
      emit({ type: m.type(), tag: 'console', msg: `${m.text()}${where}` });
    });
    // 未捕捉的例外 / Promise rejection:DevTools 會紅字顯示的那種。
    page.on('pageerror', (err) => {
      emit({ level: 'E', tag: 'page-error', msg: `${err?.name || 'Error'}: ${err?.message || String(err)} ${err?.stack || ''}` });
    });
    // 請求失敗(連不上、被阻擋、CORS、逾時)。
    page.on('requestfailed', (req) => {
      let why = '';
      try { why = req.failure()?.errorText || ''; } catch { /* ignore */ }
      emit({ level: 'W', tag: 'network', msg: `${req.method()} ${req.url()} 失敗 ${why}` });
    });
    // HTTP 4xx / 5xx:畫面可能看不出來,但常是「按了沒反應」的真正原因。
    page.on('response', (res) => {
      try {
        const s = res.status();
        if (s >= 400) emit({ level: s >= 500 ? 'E' : 'W', tag: 'network', msg: `HTTP ${s} ${res.url()}` });
      } catch { /* ignore */ }
    });
    // alert / confirm / prompt:Playwright 預設會自動關掉,但它會卡住頁面,一定要記下來。
    page.on('dialog', (d) => {
      let msg = '';
      try { msg = `${d.type()} ${d.message()}`; } catch { /* ignore */ }
      emit({ level: 'W', tag: 'dialog', msg: `出現對話框:${msg}` });
    });
    // 分頁崩潰(Aw, Snap!)。
    page.on('crash', () => emit({ level: 'F', tag: 'page-error', msg: '分頁崩潰(crash)' }));
  }

  /** 目前開著的分頁數(供 runner 記錄/除錯)。 */
  get pageCount() {
    return this.#tracker.count;
  }

  /**
   * 啟動 headless Chromium 並開頁。
   * @param options { width, height, url, userAgent, mobile }
   */
  static async create(options = {}) {
    const width = options.width ?? 1280;
    const height = options.height ?? 800;
    const engine = normalizeEngine(options.engine);
    // Chromium 專用的啟動參數(其他引擎不認得,傳了會啟動失敗)。
    const browser = engine !== 'chromium'
      ? await BROWSER_ENGINES[engine].launch({ headless: true })
      : await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage', // 容器 /dev/shm 常太小,避免 Chromium 崩潰
        '--disable-gpu',
        // 即時串流:headless 分頁常被視為「背景」而停止 compositor 重繪,導致 CDP screencast
        // 只送第一幀就停。關閉背景節流,讓畫面持續產幀(遊戲動畫才會串流出來)。
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
      ],
    });
    const context = await browser.newContext({
      viewport: { width, height },
      ...(options.userAgent ? { userAgent: options.userAgent } : {}),
      // Firefox 不支援 isMobile(Playwright 會直接拋錯),只開觸控。
      ...(options.mobile ? (engine === 'firefox' ? { hasTouch: true } : { isMobile: true, hasTouch: true }) : {}),
      ignoreHTTPSErrors: true,
      locale: 'zh-TW',
      // 狀態快照(webSnapshot.mjs):cookie + localStorage 由 Playwright 在建 context 時放回去。
      ...(options.storageState ? { storageState: options.storageState } : {}),
    });
    const page = await context.newPage();
    // IndexedDB 要在開真網址「之前」寫好:遊戲一載入就會讀它。
    if (options.idb?.length) await restoreIdb(page, options.idb, { log: (m) => console.log(m) });
    if (options.url) {
      // domcontentloaded 即返回(遊戲/SPA 常長時間 networkidle 不會觸發);再給緩衝載入。
      await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
      await sleep(2500);
    }
    const client = new PlaywrightClient(browser, context, page, { width, height });
    client.engine = engine;
    client.browserVersion = (() => { try { return browser.version(); } catch { return ''; } })();
    return client;
  }
  /** 瀏覽器引擎(chromium / firefox / webkit)。 */
  engine = 'chromium';
  /** 引擎版本(報告表頭顯示「Firefox 131.0」)。 */
  browserVersion = '';

  /** 擷取目前的瀏覽器狀態(cookie、localStorage、IndexedDB),給狀態快照用。 */
  async captureState(opts = {}) {
    return captureWebState(this.#context, this.#ensureAlive(), opts);
  }

  /** 目前作用中的分頁(DOM 準備 / 檢查用;見 domChecks.mjs)。 */
  activePage() {
    return this.#ensureAlive();
  }

  /** 目前頁面 URL(供 trace/報告呈現)。 */
  currentUrl() {
    try { return this.#ensureAlive().url(); } catch { return ''; }
  }

  /** 截圖 → base64 PNG(視埠)。 */
  async takeScreenshot() {
    const p = this.#ensureAlive();
    // 剛開的分頁可能還停在 about:blank(還沒導航完)。直接截圖會得到一張全白圖,
    // 模型看到空白畫面會亂猜。給一小段寬限期等它開始載入;等不到就照截(不拖住主迴圈)。
    if (safePageUrl(p) === 'about:blank') {
      await p.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
    }
    const buf = await p.screenshot({ type: 'png' });
    return Buffer.from(buf).toString('base64');
  }

  /** 視埠尺寸 [w,h]。 */
  async getScreenSize() {
    return [this.#w, this.#h];
  }

  /**
   * 頁面「互動狀態」指紋:用來判斷頁面對我們的操作有沒有反應。
   *
   * 為什麼不能只靠截圖 pHash
   * ────────────────────────
   * pHash 是 32x32 灰階感知雜湊(1024 bit),門檻必須留餘裕給裝飾性動畫(輪播、特效、
   * 廣告)當雜訊,於是「在輸入框打一個字」這種真實進展根本偵測不到 —— 驗證碼欄只佔
   * 32x32 網格裡約 8 格,改一個數字大概翻 1~2 格,離門檻差得遠。實測 job-mvgdtt5i:
   * 驗證碼欄 8 → 80 → 080 每一步都有效,pHash 全部回報「畫面沒變」。
   * DOM 剛好相反:輪播換圖不影響表單狀態,而打一個字一定改到 input.value。
   *
   * 刻意只取「互動狀態」,不取整頁文字
   * ────────────────────────
   * 若把 body.innerText 放進指紋,輪播文字一換就等於「頁面有反應」,護欄會在這類頁面
   * 永不觸發。改成:網址 + 表單欄位狀態 + 焦點 + 節點總數。節點總數負責抓「新增/移除
   * 元素」(錯誤訊息、彈窗),但對「既有節點換文字/換圖」不敏感 —— 正是我們要的取捨。
   *
   * 機密邊界:密碼欄只取長度,不取值、也不取雜湊(短密碼的雜湊可離線暴力還原)。
   * 其餘欄位取長度 + 非密碼學雜湊。本指紋只在記憶體比對,不寫 S3、不進 step/trace/報告。
   *
   * @returns {Promise<string|null>} 指紋字串;取不到(頁面正在導航等)回 null
   */
  async pageStateSignature() {
    try {
      // buildPageSignature 必須自包含:evaluate 是把函式原始碼送進頁面執行,閉包不會過去。
      return await this.#ensureAlive().evaluate(buildPageSignature);
    } catch {
      return null;
    }
  }

  /** web 截圖像素 == 點擊座標,不需換算;保留同介面。 */
  async setCoordinateSpace(shotW, shotH) {
    return { shot: [shotW, shotH], win: [this.#w, this.#h] };
  }

  /**
   * 執行 VLM 決策動作。cmd 形態與 Device Farm runner 一致:
   * { action:'tap|swipe|type|back|wait|launch|done', x,y,x2,y2,text,url }
   * 座標為「裝置/視埠像素」(runner 已從 smart-resize 空間換算回視埠像素)。
   */
  async act(cmd) {
    // 彈出視窗可能自己關掉;先確認作用中分頁還活著,否則對已關閉的 Page 操作會整個拋錯。
    this.#ensureAlive();
    switch (cmd.action) {
      case 'tap': {
        // 預設左鍵;測試腳本把滑鼠右鍵/中鍵定義了用途時,模型可給 "button":"right"|"middle"。
        const button = cmd.button === 'right' || cmd.button === 'middle' ? cmd.button : 'left';
        await this.#page.mouse.click(Math.round(cmd.x), Math.round(cmd.y), { button });
        break;
      }
      // doubletap:真的雙擊(兩下 mousedown/up 間隔約 50ms + dblclick 事件)。
      // 不能拆成兩次 tap 送:中間隔著網路與輪詢,頁面只會看到兩次獨立的單擊。
      case 'doubletap': {
        await this.#page.mouse.dblclick(Math.round(cmd.x), Math.round(cmd.y), { delay: 40 });
        break;
      }
      // scroll:滑鼠滾輪(notches 正 = 往下捲),每格 100px,與瀏覽器預設的一格接近。
      case 'scroll': {
        const n = Math.max(-20, Math.min(20, Math.round(Number(cmd.notches) || 0)));
        await this.#page.mouse.move(Math.round(cmd.x), Math.round(cmd.y));
        if (n) await this.#page.mouse.wheel(0, n * 100);
        break;
      }
      // path / circle:按住不放、依序經過多個位置、再放開(連線拖曳、畫手勢、轉盤)。
      // 幾何與 Appium / adb 驅動共用(gestures.mjs),同一個測項在三個平台上語意一致。
      case 'path':
      case 'circle': {
        let start;
        let seq;
        if (cmd.action === 'circle') {
          const cx = Number.isFinite(cmd.x) ? Math.round(cmd.x) : Math.round((this.#w || 1280) / 2);
          const cy = Number.isFinite(cmd.y) ? Math.round(cmd.y) : Math.round((this.#h || 720) / 2);
          const rad = Number.isFinite(cmd.radius)
            ? Math.round(cmd.radius)
            : Math.round(Math.min(this.#w || 1280, this.#h || 720) * 0.18);
          start = { x: cx, y: cy };
          seq = circleSequence(cx, cy, rad, Number(cmd.laps) || 1, {
            clockwise: !(String(cmd.dir ?? '').toLowerCase() === 'ccw' || cmd.clockwise === false),
          });
        } else {
          const pts = (Array.isArray(cmd.points) ? cmd.points : [])
            .filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))
            .map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
          if (pts.length < 2) throw new Error('path 至少需要 2 個座標點');
          start = pts[0];
          seq = pathSequence(pts, cmd.loops);
        }
        if (!seq.length) throw new Error(`${cmd.action} 算不出有效的路徑`);
        const total = Math.max(200, Math.min(8000, Number(cmd.durationMs ?? cmd.holdMs) || 1200));
        const perSeg = Math.max(16, Math.round(total / seq.length));
        await this.#page.mouse.move(start.x, start.y);
        await this.#page.mouse.down();
        try {
          for (const p of seq) {
            // 每段再切小步:一次大跳躍的 move 會讓網頁的拖曳邏輯收不到中間事件。
            await this.#page.mouse.move(p.x, p.y, { steps: Math.max(2, Math.round(perSeg / 16)) });
            await sleep(2);
          }
        } finally {
          // 不論中途是否出錯都要放開滑鼠,否則後續操作全部帶著按住狀態。
          await this.#page.mouse.up();
        }
        break;
      }
      case 'hold': {
        // 滑鼠左鍵在 x,y 按住一段時間再放(蓄力、長按按鈕;測試腳本勾「長按」時開放)。
        const holdMs = Math.max(100, Math.min(5000, Math.round(Number(cmd.holdMs) || 1000)));
        await this.#page.mouse.move(Math.round(cmd.x), Math.round(cmd.y));
        await this.#page.mouse.down();
        await sleep(holdMs);
        await this.#page.mouse.up();
        break;
      }
      case 'swipe': {
        // 拖曳/捲動:按住起點移到終點放開。網頁捲動用滑鼠拖曳未必生效,
        // 故對「近似垂直的長距滑動」改用 wheel 捲動(更符合網頁語意)。
        const x1 = Math.round(cmd.x), y1 = Math.round(cmd.y);
        const x2 = Math.round(cmd.x2 ?? cmd.x), y2 = Math.round(cmd.y2 ?? cmd.y);
        const dx = x2 - x1, dy = y2 - y1;
        if (cmd.drag) {
          // 測試人員指定的拖曳:一定是真的按住拖(不改成 wheel),並照實際拖的時間移動。
          const dur = Math.max(100, Math.min(5000, Number(cmd.durationMs) || 600));
          const steps = Math.max(10, Math.min(120, Math.round(dur / 16)));
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          await this.#page.mouse.move(x1, y1);
          await this.#page.mouse.down();
          if (cmd.pressMs > 0) await wait(Math.min(2000, cmd.pressMs));
          // 依時鐘排程每一小步(固定 sleep 會累積計時誤差,實測 700ms 的拖曳變成 1.1 秒)。
          const tMove = Date.now();
          for (let k = 1; k <= steps; k++) {
            await this.#page.mouse.move(x1 + (dx * k) / steps, y1 + (dy * k) / steps);
            const lag = tMove + (dur * k) / steps - Date.now();
            if (lag > 0) await wait(lag);
          }
          if (cmd.endHoldMs > 0) await wait(Math.min(2000, cmd.endHoldMs));
          await this.#page.mouse.up();
        } else if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 40) {
          // 手指往上滑 = 內容往上 = 頁面往下捲(wheel deltaY 正值)。方向與手指相反。
          await this.#page.mouse.move(x1, y1);
          await this.#page.mouse.wheel(0, -dy);
        } else {
          await this.#page.mouse.move(x1, y1);
          await this.#page.mouse.down();
          await this.#page.mouse.move(x2, y2, { steps: 10 });
          await this.#page.mouse.up();
        }
        break;
      }
      case 'type': {
        // 先確保有 focus(多數情況上一步 tap 已 focus 輸入框);輸入文字,結尾送 Enter。
        await this.#page.keyboard.type(String(cmd.text ?? ''), { delay: 20 });
        // enter:false(接管模式):只打字不送出 —— 測試人員打完帳號要按 Tab 去密碼欄,自動補 Enter 會提前送出表單。
        if (cmd.enter !== false) await this.#page.keyboard.press('Enter').catch(() => {});
        break;
      }
      case 'key': {
        // 鍵盤按鍵:很多網頁遊戲(2048、射擊、平台跳躍)只監聽 keydown,滑鼠與拖曳完全沒反應。
        // 可按 n 次(repeat),用於連續移動。
        //
        // 必須「按住一小段時間」再放開,不能用 keyboard.press():press 會在同一瞬間送出
        // keydown + keyup。RPG Maker 等引擎是「每一幀讀一次按鍵狀態」,雲端容器沒有 GPU、
        // 遊戲只跑 ~5–10 fps(一幀 100–200 ms),按下與放開都落在兩幀之間 → 遊戲完全沒看到。
        // 實測(job-mv97uocw-hdzi6d 的 Silver Thread,遊戲迴圈壓到 ~7 fps):
        //   press() 連按 5 次標題畫面都沒反應;按住 250 ms 再放,第 1 次就進入遊戲。
        // 人用實體鍵盤時自然會按住約 100 ms,所以人按 Enter 可以玩、AI 按卻「沒反應」。
        const name = KEYS[normalizeKey(cmd.key) ?? ''];
        if (!name) throw new Error(`不支援的按鍵:${cmd.key}`);
        const times = Math.max(1, Math.min(20, Number(cmd.repeat) || 1));
        const holdMs = Number.isFinite(Number(cmd.holdMs)) && Number(cmd.holdMs) > 0
          ? Math.max(50, Math.min(8000, Math.round(Number(cmd.holdMs))))
          : KEY_HOLD_MS;
        for (let i = 0; i < times; i++) {
          await this.#page.keyboard.down(name);
          await sleep(holdMs);
          await this.#page.keyboard.up(name);
          if (i < times - 1) await sleep(KEY_GAP_MS);
        }
        break;
      }
      case 'back': {
        // 在「新開的分頁」上按返回:這個分頁沒有上一頁可回(goBack 回 null),
        // 正確語意是關掉它回到原本的分頁 —— 否則 AI 會卡在彈出視窗裡出不來。
        const cur = this.#ensureAlive();
        const canClose = this.#tracker.canClosePopup();
        const nav = await cur.goBack({ waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => null);
        if (!nav && canClose) {
          // close 事件會把作用中分頁切回上一個並留下說明給 AI。
          await cur.close().catch(() => {});
        }
        break;
      }
      case 'launch': {
        if (cmd.url || cmd.app) {
          await this.#page.goto(cmd.url ?? cmd.app, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
        }
        break;
      }
      case 'wait': {
        await sleep(((cmd.duration ?? 3)) * 1000);
        break;
      }
      case 'done':
        break;
      default:
        throw new Error(`不支援的動作: ${cmd.action}`);
    }
  }

  /**
   * 啟動 CDP screencast:瀏覽器每渲染一幀就回呼一張 JPEG(base64)。用於「即時畫面」串流。
   * 每幀都要 ack(screencastFrameAck)否則 Chromium 會停止送幀。
   * @param onFrame (b64Jpeg:string) => void  每幀回呼(呼叫端負責節流/上傳,勿阻塞)
   * @param options { everyNthFrame, quality, maxWidth, maxHeight }
   * @returns stop() 停止 screencast
   */
  async startScreencast(onFrame, options = {}) {
    // 記住設定:切換分頁時要用同一組參數在新分頁上重新開 screencast,
    // 否則即時畫面會永遠停在舊分頁(使用者會以為任務卡住了)。
    this.#cast = { onFrame, options, detach: null };
    await this.#rebindCast();
    return async () => {
      const c = this.#cast;
      this.#cast = null;
      if (c?.detach) await c.detach().catch(() => {});
    };
  }

  /**
   * 施加網路劣化條件(延遲 / 頻寬 / 離線)。
   *
   * 回傳「實際套用了什麼、哪一項做不到」的紀錄,由 runner 寫進報告 ——
   * 報告要主張「這個條件下驗過」,就必須有這份紀錄,不能只因為案例寫了就當成套用了。
   *
   * 作用範圍是 browser context,所以之後開的新分頁也套得到(弱網測項常會開彈出視窗)。
   * @param cond parseNetworkCondition() 的輸出
   */
  async applyNetworkConditions(cond) {
    if (!cond) return conditionRecord({ requested: null, ok: false });
    const { payload, applied, unsupported } = toCdpPayload(cond);
    // 弱網模擬靠 CDP,只有 Chromium 有。其他引擎如實回報「沒套用」,報告就不會主張弱網下驗過。
    if (this.engine !== 'chromium') {
      return conditionRecord({ requested: cond, unsupported, ok: false, error: `${this.engine} 沒有 CDP,無法模擬弱網(只有 Chromium 支援)` });
    }
    let cdp;
    try {
      cdp = await this.#context.newCDPSession(this.#ensureAlive());
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', payload);
    } catch (err) {
      // 套用失敗必須回報:否則報告會主張一個沒生效的條件。
      return conditionRecord({ requested: cond, unsupported, ok: false, error: err?.message ?? err });
    }
    this.#netCdp = cdp;
    return conditionRecord({ requested: cond, applied, unsupported, ok: true });
  }

  /** 解除網路劣化條件(回到不限制)。 */
  async clearNetworkConditions() {
    if (!this.#netCdp) return;
    try {
      await this.#netCdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
      });
    } catch { /* ignore */ }
    this.#netCdp = null;
  }

  /** 把 screencast 接到目前的作用中分頁(先卸掉舊的)。沒設定過就什麼都不做。 */
  async #rebindCast() {
    if (!this.#cast) return;
    const prev = this.#cast.detach;
    this.#cast.detach = null;
    if (prev) await prev().catch(() => {});
    if (!this.#cast) return; // 重綁途中被 stop 了
    this.#cast.detach = await this.#attachCast(this.#cast.onFrame, this.#cast.options);
  }

  /** 在目前分頁開 CDP screencast;回傳卸除函式。 */
  async #attachCast(onFrame, options = {}) {
    const quality = options.quality ?? 55;
    const everyNth = Math.max(1, options.everyNthFrame ?? 1);
    // Firefox / WebKit 沒有 CDP screencast:改成定時截一張 JPEG(約每秒 4 張)。
    // 即時畫面與回放分段都吃同一個回呼,呼叫端不需要知道是哪一種來源。
    if (this.engine !== 'chromium') return this.#attachPollCast(onFrame, quality);
    let cdp;
    try {
      cdp = await this.#context.newCDPSession(this.#ensureAlive());
    } catch (err) {
      // CDP 不可用(理論上 Chromium 一定有);回傳 no-op 停止函式,不影響主流程。
      return async () => {};
    }
    // 強制分頁為「active」生命週期,避免 headless 被當背景而停止重繪(screencast 只送一幀就停)。
    try { await cdp.send('Page.enable'); } catch { /* ignore */ }
    try { await cdp.send('Page.setWebLifecycleState', { state: 'active' }); } catch { /* ignore */ }
    let frameNo = 0;
    cdp.on('Page.screencastFrame', async (evt) => {
      // 先 ack 讓下一幀能來(即使我們這幀略過)。
      try { await cdp.send('Page.screencastFrameAck', { sessionId: evt.sessionId }); } catch { /* ignore */ }
      frameNo++;
      if (frameNo % everyNth !== 0) return; // 抽幀降頻
      try { onFrame(evt.data); } catch { /* 呼叫端錯誤不影響串流 */ }
    });
    try {
      await cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality,
        ...(options.maxWidth ? { maxWidth: options.maxWidth } : {}),
        ...(options.maxHeight ? { maxHeight: options.maxHeight } : {}),
        everyNthFrame: 1,
      });
    } catch {
      try { await cdp.detach(); } catch { /* ignore */ }
      return async () => {};
    }
    return async () => {
      try { await cdp.send('Page.stopScreencast'); } catch { /* ignore */ }
      try { await cdp.detach(); } catch { /* ignore */ }
    };
  }

  /** 非 Chromium 的即時畫面:定時截圖。上一張還沒截完就跳過這一輪(不讓截圖堆積拖慢操作)。 */
  async #attachPollCast(onFrame, quality) {
    let stopped = false;
    let busy = false;
    const tick = async () => {
      if (stopped || busy) return;
      busy = true;
      try {
        const p = this.#ensureAlive();
        const buf = await p.screenshot({ type: 'jpeg', quality, timeout: 3000 });
        if (!stopped) onFrame(Buffer.from(buf).toString('base64'));
      } catch { /* 分頁切換 / 導航中:這一幀略過 */ }
      finally { busy = false; }
    };
    const timer = setInterval(() => { void tick(); }, 250);
    if (timer.unref) timer.unref();
    return async () => { stopped = true; clearInterval(timer); };
  }

  async quit() {
    try { await this.#context?.close(); } catch { /* ignore */ }
    try { await this.#browser?.close(); } catch { /* ignore */ }
  }
}
