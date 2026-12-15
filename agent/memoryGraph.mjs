/**
 * 記憶導覽圖(Memory Navigation Graph)—— runner 與 API 共用的純函式(無 I/O、無相依)。
 *
 * 問題(舊做法):page id = hash(AI 自由命名的畫面名)。AI 對同一畫面每步命名不同
 * (「大廳」「大廳頁面」「大廳-機台列表空白」),於是同一畫面變成多個節點;邊又在任何
 * 相鄰兩步都建立(含 wait、動畫),關係圖雜亂,也無法拿來引導 agent。
 *
 * 新做法(更接近遊戲的正式畫面流程圖):
 *  1. 畫面身分 = 視覺指紋(pHash,保留多個樣本以容忍動畫)+ 正規化畫面名 + AI 標的模組。
 *     - 視覺很接近且名稱相容 → 同一畫面(AI 換了說法也合併)。
 *     - 正規化名稱相同且模組相同 → 同一畫面(戰鬥/轉軸等動態畫面視覺每幀不同)。
 *     - 其餘才建新節點。所有見過的命名都記為 aliases,節點顯示最常用的名字。
 *  2. 載入/過場類畫面統一收斂成「載入中」節點(transient),不會到處長出孤兒節點。
 *  3. 邊只在「畫面真的換了」時建立:觸發 = 上一步的動作 + 目標元件(如 tap PLAY);
 *     上一步是 wait 則記為 auto(自動轉場)。自環不存。
 *  4. 同一個操作在某畫面沒效果(畫面沒變)→ 該操作既有邊的 missCount+1,標示不可靠路徑。
 *  5. compactStructure() 可把舊格式的雜亂資料就地收斂(讀取時套用,舊資料也變乾淨)。
 *  6. summarizeForAgent() 把圖轉成精簡文字注入 agent(已知畫面與可靠路徑),正確引導測試引擎。
 */

/**
 * 3 = 「場景 + 狀態」兩層(2026-12)。
 *
 * 遊戲每次玩畫面都不一樣(中獎特效、活動彈窗、金額、角色位置),以畫面長相/AI 命名當節點,
 * 一款拉霸遊戲就長出 171 個節點(實測 app-mva95wxf-camd57):46 個彈窗、32 個載入、29 個 Bonus 階段。
 * 改成以遊戲的角度記:
 *  - 節點 = 場景(玩家「在哪裡」:登入、大廳、機台選擇、轉軸、Bonus、商店…),以 AI 標的模組為主鍵;
 *    沒有模組時才退回名稱 + 指紋比對(非遊戲網站、舊資料)。
 *  - 彈窗、中獎/結算動畫、教學、載入 = 場景上的「狀態」(page.states),記在當時所在的場景底下,
 *    不再各自長成節點;狀態也記「怎麼關掉」(state.ops)。
 *  - 場景之間的轉場才是邊。
 */
export const GRAPH_SCHEMA_VERSION = 3;

/** 視覺「幾乎相同」門檻(1024-bit pHash 漢明距離;同畫面通常 < 40)。 */
const STRONG_MATCH = 48;
/** 視覺「相近」門檻(需再搭配名稱相容才合併)。 */
const WEAK_MATCH = 110;
/**
 * 視覺「完全相同」門檻:像素幾乎一模一樣 → 不管 AI 這次叫它什麼名字,都是同一個畫面。
 *
 * 背景(2026-10-17 實測 app-mva95wxf-camd57):同一張畫面被 AI 前後取了兩個名字時
 * (「大廳」/「開場畫面」、「每日任務畫面」/「每日獎勵畫面」),名稱不相容 →
 * findMatch 不合併 → 長出兩個節點,指紋距離 0 bit。這會讓 identifyPage 的
 * 「要比第二近的明顯更近」條件永遠不成立(兩個節點一樣近),該畫面在實機上
 * 永遠認不出來,記憶腳本因此完全不會啟動。30 個節點裡有 6 個中這個問題。
 */
const IDENTICAL_MATCH = 8;
/**
 * 指紋資訊量下限(1024 bit 裡 1 的個數)。全黑/全白畫面的指紋會退化成幾乎全 0 或全 1,
 * 兩張不同的暗畫面也會算出 0 bit 距離 —— 這種退化指紋不可用來判定「完全相同」。
 */
const MIN_HASH_BITS = 80;
/** 每個節點保留的 pHash 樣本數(動態畫面需要多個樣本)。 */
const MAX_HASH_SAMPLES = 6;
const INTERACTIVE = new Set(['tap', 'swipe', 'move', 'type', 'back', 'launch', 'hold', 'key']);
/** 可以由記憶直接重播的動作(launch 會重開遊戲,不重播)。 */
const REPLAYABLE = new Set(['tap', 'swipe', 'hold', 'back', 'type', 'key', 'move']);
const OP_DIRS = new Set(['up', 'down', 'left', 'right', 'upleft', 'upright', 'downleft', 'downright']);
/** 同一畫面上的操作(例如 SPIN)最多記幾種。 */
const MAX_SELF_OPS = 12;

const TRANSIENT_RE = /loading|載入|载入|請稍候|请稍候|連線中|连接中|connecting|進場|进场|過場|过场|splash|logo|品牌動畫|品牌动画|config\s*ready|installing|安裝中|安装中/i;
/** 沒有描述是哪一種載入時的預設名稱。 */
export const TRANSIENT_NAME = '載入中';
/** 只有「載入中」這類泛稱、沒說是載入什麼的名稱(這種只能靠畫面長相分辨)。 */
const GENERIC_TRANSIENT_RE = /^(載入中?|载入中?|讀取中|读取中|loading|請稍候|请稍候|連線中|连接中|connecting|過場|过场|進場|进场|splash|logo|載入畫面|载入画面|loading screen)$/i;

/**
 * 載入/過場類畫面(Logo、廣告載入、機台載入…)。2026-10-11 起「每一種載入畫面各自一個節點」:
 * 以前全部併成單一「載入中」,但不同載入畫面載的是不同東西(遊戲啟動、機台、活動廣告),
 * 併在一起後流程看不出是從哪裡載入到哪裡。現在仍標 transient(可隱藏、不給 AI 當目標),但身分各自獨立。
 */
export function isTransientName(name) {
  return TRANSIENT_RE.test(String(name ?? ''));
}
function isGenericTransient(canon) {
  return !canon || GENERIC_TRANSIENT_RE.test(canon.replace(/\s+/g, ' ').trim());
}
/** 載入畫面的顯示名:保留「載入什麼」的描述,只去掉進度數字(「LOADING 100%」「(3/3)」)。 */
function transientDisplayName(name) {
  const s = String(name ?? '')
    .replace(/\s*[\d.]+\s*%/g, '')
    .replace(/\s*[((]?\s*\d+\s*\/\s*\d+\s*[))]?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // 「載入中(Newbie's Mission) LOADING」:描述之後多餘的進度字樣去掉(只剩泛稱時保留)。
  const tail = s.replace(/\s*(loading|now loading|載入中|读取中|讀取中)\s*[.…]*$/i, '').trim();
  return (tail && tail !== s && !isGenericTransient(tail.toLowerCase()) ? tail : s) || TRANSIENT_NAME;
}

/** 1024-bit hex pHash 的漢明距離;無法比較回 Infinity。 */
export function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

/**
 * 正規化畫面名:去掉 AI 加的狀態描述/裝飾,只留「這是哪個畫面」。
 * 例:「大廳-機台列表空白」→「大廳」;「轉軸畫面(第 3 次 Spin)」→「轉軸」;「Main Menu Screen」→「main menu」。
 */
/** runner 在 AI 沒給畫面名時用的佔位名(如「畫面 27」)—— 不是真的畫面,不進圖。 */
const PLACEHOLDER_RE = /^(畫面|画面|screen)\s*\d+$/i;
export function isPlaceholderName(name) {
  return !String(name ?? '').trim() || PLACEHOLDER_RE.test(String(name).trim());
}

/** 去掉 AI 加在畫面名上的狀態描述、序號、泛稱尾綴(保留原大小寫,供顯示)。 */
export function displayName(name) {
  let s = String(name ?? '').trim();
  if (!s) return '';
  if (TRANSIENT_RE.test(s)) return transientDisplayName(s);
  const orig = s;
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.split(/\s*[-–—:：|/／>→+]\s*/)[0];                                   // 去掉「-狀態描述」「1/7」
    s = s.replace(/[（(\[【「].*$/, '');                                         // 去掉括號補充
    s = s.replace(/\s*(剩|第)?\s*[\d,.]+\s*(次|步|關|关|波|k|K|m|M)?\s*$/, '');  // 去掉尾端數字(計數/金額/序號)
    s = s.trim();
    if (s === before) break;
  }
  return s || orig;
}

/** 比對用的正規化名稱(displayName + 小寫 + 去空白)。 */
export function canonicalName(name) {
  const d = displayName(name);
  if (isTransientName(d)) return d.replace(/\s+/g, ' ').trim().toLowerCase();
  // 比對時再去掉「畫面/頁面/screen」等泛稱尾綴(顯示名保留,讀起來較自然)。
  const stripped = d.replace(/\s*(畫面|画面|頁面|页面|介面|界面|視窗|视窗|screen|page|view)\s*$/i, '').trim() || d;
  return stripped.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 只是修飾、不改變「是哪個畫面」的字(差異只由這些字組成時視為同名)。 */
const FILLER_RE = /^(主|遊戲|游戏|進行|进行|中|的|game|main|the|s|\s)+$/i;

/** 兩個正規化名稱是否視為同一畫面:相同,或一方包含另一方且差異只有修飾字(「大廳」≈「遊戲大廳」,但「免費遊戲」≠「免費遊戲結算」)。 */
function namesEquivalent(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 2 || !long.includes(short)) return false;
  const rest = long.replace(short, '');
  return FILLER_RE.test(rest);
}

/** 兩個正規化名稱是否相容(可在視覺很接近時合併):相等、包含關係。 */
function namesCompatible(a, b) {
  if (!a || !b) return true;
  if (a === b) return true;
  return a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a));
}

function stableId(seed) {
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return `page_${h.toString(16).padStart(8, '0')}`;
}

export function emptyStructure(appName) {
  return { schemaVersion: GRAPH_SCHEMA_VERSION, appName: appName ?? '', rootPageId: null, pages: {}, edges: [], lastUpdatedAt: null };
}

/** 指紋裡 1 的個數(資訊量);用來排除全黑/全白的退化指紋。 */
function hashBits(h) {
  let n = 0;
  for (const c of String(h ?? '')) { let x = parseInt(c, 16); while (x) { n += x & 1; x >>= 1; } }
  return n;
}
/** 指紋資訊量是否足夠(非全黑/全白)。 */
function richHash(h) {
  if (!h) return false;
  const n = hashBits(h);
  return n >= MIN_HASH_BITS && n <= 1024 - MIN_HASH_BITS;
}

function pageHashes(p) {
  const list = Array.isArray(p.pHashes) ? p.pHashes : [];
  return p.pHash && !list.includes(p.pHash) ? [p.pHash, ...list] : list;
}

function bumpAlias(page, rawName) {
  const n = String(rawName ?? '').trim();
  if (!n) return;
  page.aliases = page.aliases && typeof page.aliases === 'object' ? page.aliases : {};
  page.aliases[n] = (page.aliases[n] ?? 0) + 1;
  refreshName(page);
}

/** 顯示名 = 最常用命名去掉狀態描述/序號後的形式;載入畫面優先用「有說載入什麼」的命名。 */
function refreshName(page) {
  const ranked = Object.entries(page.aliases ?? {}).sort((a, b) => b[1] - a[1]);
  if (page.transient) {
    const specific = ranked.find(([n]) => !isGenericTransient(canonicalName(n)));
    page.name = transientDisplayName((specific ?? ranked[0])?.[0] ?? TRANSIENT_NAME);
    return;
  }
  const top = ranked[0];
  if (top) page.name = displayName(top[0]) || top[0];
}

// ───────────── 場景 / 狀態(schema 3) ─────────────

/** 場景的指紋樣本上限(同一場景每次長得不同,需要多一點樣本)。 */
const MAX_SCENE_HASHES = 12;
/** 每個狀態保留的指紋樣本數。 */
const MAX_STATE_HASHES = 4;
/** 每個場景最多記幾種狀態(依出現次數保留)。 */
const MAX_STATES = 40;
/** 每個狀態最多記幾種「怎麼關掉 / 怎麼處理」的操作。 */
const MAX_STATE_OPS = 6;
/** AI 標成這些模組的畫面是「疊在場景上的狀態」,不是場景。 */
const OVERLAY_MODULES = new Set(['popup', 'result', 'payout', 'tutorial', 'dialog', 'toast', 'ad', 'ads', 'notice', 'loading', 'reward']);
/** 同一個場景的不同模式(自動旋轉仍是轉軸場景)。 */
const SCENE_ALIAS = { autospin: 'reels', auto_spin: 'reels', spin: 'reels' };
const TUTORIAL_RE = /教學|教学|新手引導|新手引导|tutorial/i;
const RESULT_RE = /中獎|中奖|派彩|大獎|大奖|big\s*win|mega\s*win|super\s*win|epic\s*win|max\s*win|jackpot\s*winners?|level\s*up|升級|升级|結算|结算|獲勝|获胜|勝利|胜利|victory|defeat/i;
const POPUP_RE = /彈窗|弹窗|視窗|对话框|對話框|提示|公告|popup|pop-up|dialog|modal|toast/i;
/** 還沒有任何場景時(剛開遊戲)出現的載入 / 彈窗,記在這個場景底下。 */
export const LAUNCH_SCENE_NAME = '啟動';

/** 這一幀是不是疊在場景上的狀態;是 → 'loading' | 'tutorial' | 'result' | 'popup',否 → null。 */
export function overlayKind(name, module) {
  const n = String(name ?? '');
  const m = String(module ?? '').trim().toLowerCase();
  if (isTransientName(n) || m === 'loading') return 'loading';
  if (m === 'tutorial' || TUTORIAL_RE.test(n)) return 'tutorial';
  if (m === 'result' || m === 'payout' || RESULT_RE.test(n)) return 'result';
  if (OVERLAY_MODULES.has(m) || POPUP_RE.test(n)) return 'popup';
  return null;
}

/** 場景主鍵(AI 標的模組);沒有模組或模組是狀態類 → null(改用名稱比對)。 */
export function sceneKeyOf(module) {
  const m = String(module ?? '').trim().toLowerCase();
  if (!m || OVERLAY_MODULES.has(m) || !/^[a-z0-9_]{1,40}$/.test(m)) return null;
  return SCENE_ALIAS[m] ?? m;
}

// ───────────── 場景裡的「每一張畫面」(variants,疊放) ─────────────
//
// 同一個場景每次長得不一樣(不同機台、不同關卡、不同活動背景)。只合併成一個節點,測試人員就只看得到
// 「一坨點」—— 所有樣子的點擊位置疊在同一張截圖上。所以場景底下保留每一種明顯不同的樣子(各一張截圖),
// 每張記自己被點了哪裡;地圖上疊成一疊,點開可以一張一張看、一張一張標。
// AI 認得是哪一張時照那一張的位置操作,那一張沒有才用整個場景共用的位置(見 reflex.mjs)。

/** 每個場景最多保留幾張不同樣子的畫面。 */
const MAX_VARIANTS = 12;
/** 每張畫面最多記幾種操作。 */
const MAX_VARIANT_OPS = 8;
/** 與某張畫面的指紋距離在這以內 = 就是那一張(同畫面不同幀通常 < 40)。 */
const VARIANT_MATCH = 40;

function variantDist(v, pHash) {
  return pHash ? Math.min(Infinity, ...(v.pHashes ?? []).map((h) => hamming(pHash, h))) : Infinity;
}

/** 這一幀是場景裡的哪一張(最近且夠近);沒有回 null。 */
export function nearestVariant(page, pHash, maxDist = VARIANT_MATCH) {
  let best = null;
  for (const v of page?.variants ?? []) {
    const d = variantDist(v, pHash);
    if (d <= maxDist && (!best || d < best.d)) best = { v, d };
  }
  return best ? best.v : null;
}

/** 在場景上記一次「看到某一張」;明顯不同的新樣子(且還沒滿)就新增一張。回 { variant, isNew }。 */
function upsertVariant(page, { pHash, name, at }) {
  if (!pHash || !richHash(pHash)) return { variant: null, isNew: false };
  page.variants = Array.isArray(page.variants) ? page.variants : [];
  let v = nearestVariant(page, pHash);
  let isNew = false;
  if (!v && page.variants.length < MAX_VARIANTS) {
    v = { id: stableId(`${page.id}|variant|${pHash.slice(0, 48)}|${page.variants.length}`).replace('page_', 'var_'), pHashes: [pHash], count: 0, name: '', ops: [], firstSeenAt: at, lastSeenAt: at };
    v.shotId = v.id;
    page.variants.push(v);
    isNew = true;
  }
  // 滿了:歸到最像的那一張(不另存圖),點擊位置照樣記在它身上。
  if (!v) v = [...page.variants].sort((a, b) => variantDist(a, pHash) - variantDist(b, pHash))[0];
  if (!v) return { variant: null, isNew: false };
  v.count = (v.count ?? 0) + 1;
  v.lastSeenAt = at;
  if (!isNew) v.pHashes = addHash(v.pHashes ?? [], pHash, 4);
  const n = displayName(name) || String(name ?? '').trim();
  if (n && !v.name) v.name = n;
  return { variant: v, isNew };
}

/** 在某一張畫面上記一次操作(它被點了哪裡、去了哪裡)。toPageId = null 代表留在同一場景。 */
function addVariantOp(v, { kind, target, toPageId = null, op, hitCount = 1, missCount = 0 }) {
  if (!v || !REPLAYABLE.has(kind)) return;
  const tgt = normTarget(target);
  if (!tgt) return;
  v.ops = Array.isArray(v.ops) ? v.ops : [];
  let x = v.ops.find((y) => y.kind === kind && (y.toPageId ?? null) === (toPageId ?? null) && sameTarget(y.target, tgt));
  if (!x) { x = { kind, target: tgt, toPageId: toPageId ?? null, hitCount: 0, missCount: 0 }; v.ops.push(x); }
  x.hitCount += hitCount;
  x.missCount += missCount;
  const clean = sanitizeOp(op);
  if (clean && clean.a === kind && (!x.op || String(clean.at ?? '') >= String(x.op.at ?? ''))) x.op = clean;
  v.ops = v.ops.sort((a, b) => b.hitCount - a.hitCount).slice(0, MAX_VARIANT_OPS);
}

function variantById(struct, pageId, variantId) {
  return variantId ? (struct.pages?.[pageId]?.variants ?? []).find((v) => v.id === variantId) ?? null : null;
}

function mergeVariants(target, list) {
  target.variants = Array.isArray(target.variants) ? target.variants : [];
  for (const v of Array.isArray(list) ? list : []) {
    if (!v?.id || target.variants.some((x) => x.id === v.id)) continue;
    target.variants.push({ ...v, ops: [...(v.ops ?? [])], pHashes: [...(v.pHashes ?? [])] });
  }
  target.variants = target.variants.sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).slice(0, MAX_VARIANTS);
}

function addHash(list, h, max) {
  if (!h) return list;
  if (list.some((x) => hamming(x, h) <= 16)) return list;
  return [...list, h].slice(-max);
}

/** 場景(沒有就建):回 { id, isNew }。 */
function ensureLaunchScene(struct, now) {
  const hit = Object.values(struct.pages).find((p) => p.scene === 'launch');
  if (hit) return { id: hit.id, isNew: false };
  const id = stableId('scene|launch');
  struct.pages[id] = newScenePage(id, { name: LAUNCH_SCENE_NAME, scene: 'launch', module: 'launch', now });
  struct.pages[id].visitCount = 0;
  return { id, isNew: true };
}

function newScenePage(id, { name, scene, module, pHash, now }) {
  return {
    id,
    name: String(name ?? '').trim() || '未命名畫面',
    canonical: canonicalName(name),
    ...(scene ? { scene } : {}),
    ...(module ? { module } : {}),
    pHash: pHash ?? '',
    pHashes: pHash ? [pHash] : [],
    aliases: {},
    states: [],
    screenshotRef: `screenshots/${id}.png`,
    knownControlLabels: [],
    visitCount: 1,
    hitCount: 1,
    firstSeenAt: now,
    lastSeenAt: now,
  };
}

function stateDisplayName(state) {
  const ranked = Object.entries(state.aliases ?? {}).sort((a, b) => b[1] - a[1]);
  if (state.kind === 'loading') {
    const specific = ranked.find(([n]) => !isGenericTransient(canonicalName(n)));
    return trimSep(transientDisplayName((specific ?? ranked[0])?.[0] ?? TRANSIENT_NAME)) || TRANSIENT_NAME;
  }
  // 狀態保留完整描述(「遊戲大廳-每日登入」);displayName 會把「-每日登入」去掉,只剩場景名。
  const top = String(ranked[0]?.[0] ?? state.name ?? '').trim();
  return trimSep(top.replace(/\s*[((]?\s*\d+\s*\/\s*\d+\s*[))]?\s*$/, '')) || top;
}
const trimSep = (s) => String(s ?? '').replace(/[\s\-–—:：|/／>→+]+$/, '').trim();

function stateKeyOf(name, kind) {
  const canon = canonicalName(name);
  // 只寫「載入中」的泛稱:同一個場景底下的泛稱載入都是同一個狀態。
  if (kind === 'loading' && isGenericTransient(canon)) return 'loading';
  if (kind === 'loading') return canon;
  // 彈窗類保留描述(「大廳-每日登入」與「大廳-活動」是不同的彈窗);只去掉計數、空白與尾端符號。
  const full = trimSep(String(name ?? '').replace(/\s*[((]?\s*\d+\s*\/\s*\d+\s*[))]?\s*$/, '').replace(/\s*[\d,.]+\s*$/, ''))
    .replace(/\s+/g, '').toLowerCase();
  return full || canon;
}

/**
 * 在場景上記一次狀態(沒有就新增)。回 { state, isNew }。
 * frame: { name, kind, pHash?, at?, count?, aliases?, pHashes?, shotId?, fromIds?, ops? }(後面幾個是收斂舊資料用)
 */
function upsertState(page, frame) {
  const now = frame.at ?? new Date().toISOString();
  const key = frame.key ?? stateKeyOf(frame.name, frame.kind);
  const hashes = frame.pHashes ?? (frame.pHash ? [frame.pHash] : []);
  page.states = Array.isArray(page.states) ? page.states : [];
  // 帶 id 的(重新收斂既有狀態)只認 id,不做模糊比對 —— 否則每收斂一次就可能多併掉一個。
  let s = frame.id
    ? page.states.find((x) => x.id === frame.id)
    : page.states.find((x) => x.key === key || (x.kind === frame.kind && namesEquivalent(x.key, key)));
  if (!s && hashes.length && !frame.id) {
    s = page.states.find((x) => x.kind === frame.kind && (x.pHashes ?? []).some((h) => hashes.some((y) => hamming(h, y) <= STRONG_MATCH)));
  }
  let isNew = false;
  if (!s) {
    isNew = true;
    s = { id: frame.id ?? stableId(`${page.id}|state|${key}|${frame.kind}`).replace('page_', 'state_'), key, kind: frame.kind, name: '', count: 0, aliases: {}, pHashes: [], ops: [], firstSeenAt: frame.firstSeenAt ?? now, lastSeenAt: now };
    page.states.push(s);
  }
  s.count = (s.count ?? 0) + (frame.count ?? 1);
  if (now > (s.lastSeenAt ?? '')) s.lastSeenAt = now;
  if (now < (s.firstSeenAt ?? now)) s.firstSeenAt = now;
  const aliases = frame.aliases ?? { [String(frame.name ?? '').trim()]: frame.count ?? 1 };
  for (const [n, c] of Object.entries(aliases)) if (n && !isPlaceholderName(n)) s.aliases[n] = (s.aliases[n] ?? 0) + (Number(c) || 1);
  for (const h of hashes) s.pHashes = addHash(s.pHashes, h, MAX_STATE_HASHES);
  if (frame.shotId && !s.shotId) s.shotId = frame.shotId;
  if (frame.fromIds?.length) s.fromIds = [...new Set([...(s.fromIds ?? []), ...frame.fromIds])].slice(-20);
  for (const o of frame.ops ?? []) addStateOp(s, o);
  s.name = stateDisplayName(s);
  // 依次數保留;剛加的這個不會被擠掉(它就是現在看到的畫面)。
  if (page.states.length > MAX_STATES) {
    const keep = [...page.states].sort((a, b) => b.count - a.count).slice(0, MAX_STATES);
    if (!keep.includes(s)) keep[keep.length - 1] = s;
    page.states = keep;
  }
  return { state: s, isNew };
}

function addStateOp(s, o) {
  if (!o || !REPLAYABLE.has(o.kind)) return;
  const tgt = normTarget(o.target);
  if (!tgt) return;
  s.ops = Array.isArray(s.ops) ? s.ops : [];
  let x = s.ops.find((y) => y.kind === o.kind && sameTarget(y.target, tgt));
  if (!x) { x = { kind: o.kind, target: tgt, hitCount: 0, missCount: 0 }; s.ops.push(x); }
  x.hitCount += o.hitCount ?? 1;
  x.missCount += o.missCount ?? 0;
  const clean = sanitizeOp(o.op);
  if (clean && clean.a === o.kind && (!x.op || String(clean.at ?? '') >= String(x.op.at ?? ''))) x.op = clean;
  s.ops = s.ops.sort((a, b) => b.hitCount - a.hitCount).slice(0, MAX_STATE_OPS);
}

function mergeStates(target, list) {
  for (const s of Array.isArray(list) ? list : []) {
    if (!s || !s.kind) continue;
    upsertState(target, {
      // 保留原本的 id / key:截圖、測試人員的修正都靠它們對上(重新收斂不能換號)。
      ...(s.id ? { id: s.id } : {}), ...(s.key ? { key: s.key } : {}),
      name: Object.keys(s.aliases ?? {})[0] ?? s.name, kind: s.kind, at: s.lastSeenAt, firstSeenAt: s.firstSeenAt, count: s.count ?? 1,
      aliases: s.aliases, pHashes: s.pHashes, shotId: s.shotId, fromIds: s.fromIds, ops: s.ops,
    });
  }
}

/**
 * 狀態名稱本身就說了它在哪個場景上(「大廳-每日登入彈窗」→ 大廳;「轉軸畫面-說明彈窗」→ 轉軸畫面):
 * 名稱去掉描述後,與某個場景用過的名字相同 → 就是那個場景。找不到回 null。
 */
function hostByName(struct, name) {
  const canon = canonicalName(name);
  if (!canon || canon.length < 2 || overlayKind(displayName(name), '')) return null;
  let best = null;
  for (const p of Object.values(struct.pages)) {
    if (p.transient) continue;
    const names = [p.name, ...Object.keys(p.aliases ?? {})];
    const hit = names.reduce((n, a) => n + (canonicalName(a) === canon ? (p.aliases?.[a] ?? 1) : 0), 0);
    if (hit && (!best || hit > best.hit)) best = { id: p.id, hit };
  }
  return best?.id ?? null;
}

/** 場景比對:先看模組主鍵,再退回名稱 / 指紋(只比場景)。回 { id, dist }。 */
function findScene(struct, { key, canon, pHash, module }) {
  if (key) {
    const hit = Object.values(struct.pages).find((p) => p.scene === key);
    if (hit) return { id: hit.id, dist: pHash ? Math.min(Infinity, ...pageHashes(hit).map((h) => hamming(pHash, h))) : Infinity, byKey: true };
  }
  // 沒有模組主鍵(或這個主鍵還沒有場景):用名稱 / 指紋找,只找還沒有主鍵的場景(有主鍵的已由上面處理)。
  const pool = { pages: Object.fromEntries(Object.entries(struct.pages).filter(([, p]) => !p.transient && (!key || !p.scene))) };
  const { id, dist } = findMatch(pool, { canon, pHash, module, transient: false });
  return { id, dist, byKey: false };
}

/**
 * 找最佳匹配頁;回 { id, dist } —— id 為 null 代表沒有匹配。
 * dist = 與該頁現有樣本的最小視覺距離(Infinity = 純粹靠名稱匹配到的,視覺上完全不像)。
 * 呼叫端需要 dist:靠名稱匹配到的畫面【不可以】把這一幀的指紋收為樣本(見 upsertPage)。
 */
function findMatch(struct, { canon, pHash, module, transient = false }) {
  let best = null;
  let bestScore = Infinity;
  let bestDist = Infinity;
  const take = (p, score, dist) => { if (score < bestScore) { bestScore = score; best = p.id; bestDist = dist; } };
  for (const p of Object.values(struct.pages)) {
    const pc = p.canonical ?? canonicalName(p.name);
    const sameModule = !module || !p.module || p.module === module;
    const dist = pHash ? Math.min(Infinity, ...pageHashes(p).map((h) => hamming(pHash, h))) : Infinity;
    // 【完全相同】像素幾乎一模一樣 → 同一個畫面,不看名字(AI 常對同一畫面給不同名字)。
    // 條件:指紋資訊量足夠(排除全黑/全白的退化指紋)、且「載入類」屬性一致
    // (載入畫面不與正式畫面合併,否則記憶腳本會在載入畫面上動作)。
    if (dist <= IDENTICAL_MATCH && richHash(pHash) && transient === Boolean(p.transient)) {
      take(p, dist, dist);
      continue;
    }
    if (transient || p.transient) {
      // 載入畫面只跟載入畫面比:長得幾乎一樣 = 同一個;或描述了「載入什麼」且描述相同。
      // 只寫「載入中」的泛稱不靠名字合併(否則不同的載入畫面又全疊在一起)。
      if (!(transient && p.transient)) continue;
      let score = Infinity;
      if (dist <= STRONG_MATCH) score = dist;
      else if (canon === pc && !isGenericTransient(canon) && sameModule) score = STRONG_MATCH + 1;
      take(p, score, dist);
      continue;
    }
    let score = Infinity;
    // 視覺幾乎相同:還需名稱相容,或兩邊都有標模組且相同(避免把「純色背景上的不同彈窗」硬併)。
    const bothSameModule = Boolean(module && p.module && module === p.module);
    if (dist <= STRONG_MATCH && (namesCompatible(canon, pc) || bothSameModule)) score = dist;
    else if (canon && canon === pc && sameModule) score = STRONG_MATCH + 1;                         // 同名同模組(動態畫面)
    else if (namesEquivalent(canon, pc) && sameModule) score = STRONG_MATCH + 2;                    // 只差修飾字(「大廳」≈「遊戲大廳」)
    else if (dist <= WEAK_MATCH && namesCompatible(canon, pc) && sameModule) score = STRONG_MATCH + 3 + dist; // 相近 + 名稱相容
    take(p, score, dist);
  }
  return { id: best, dist: best ? bestDist : Infinity };
}

/**
 * 加入/命中一個畫面。回 { pageId, isNew }。
 * frame: { name, pHash?, module?, at? }
 */
export function upsertPage(struct, frame) {
  // AI 沒給畫面名(解析失敗等)時不進圖:回 null,呼叫端維持上一個畫面當起點。
  if (isPlaceholderName(frame.name)) return { pageId: null, isNew: false };
  const now = frame.at ?? new Date().toISOString();
  const canon = canonicalName(frame.name);

  // 【狀態】彈窗 / 中獎結算 / 教學 / 載入:記在玩家當下所在的場景底下,不長新節點。
  const kind = overlayKind(frame.name, frame.module);
  if (kind) {
    const named = hostByName(struct, frame.name);
    const host = named
      ? { id: named, isNew: false }
      : frame.hostPageId && struct.pages[frame.hostPageId] && !struct.pages[frame.hostPageId].transient
        ? { id: frame.hostPageId, isNew: false }
        : ensureLaunchScene(struct, now);
    const page = struct.pages[host.id];
    page.lastSeenAt = now;
    const { state, isNew } = upsertState(page, { name: frame.name, kind, pHash: frame.pHash, at: now });
    if (isNew && !state.shotId) state.shotId = state.id;
    if (!struct.rootPageId) struct.rootPageId = host.id;
    return { pageId: host.id, isNew: host.isNew, stateId: state.id, stateIsNew: isNew, stateKind: kind };
  }

  // 【場景】
  const key = sceneKeyOf(frame.module);
  const { id, dist, byKey } = findScene(struct, { key, canon, pHash: frame.pHash, module: frame.module });
  if (id) {
    const p = struct.pages[id];
    if (key && !p.scene) p.scene = key;
    p.visitCount = (p.visitCount ?? 0) + 1;
    p.lastSeenAt = now;
    if (frame.module && !p.module) p.module = frame.module;
    // 指紋樣本是 identifyPage(不靠 AI 命名、直接認畫面)唯一的依據。
    //  - 模組主鍵比對到的:AI 說這是同一個場景,畫面長得不同也收(同一場景每次本來就不一樣);
    //    認錯時由 forgetHash 修正。
    //  - 名稱比對到的:只收「視覺上真的像」的樣本。2026-11-06 客戶回報「把主畫面認成戰鬥畫面」:
    //    AI 一次把戰鬥畫面叫成「主畫面」,那一幀的指紋就被永久收進主畫面。
    if (frame.pHash && (byKey || dist <= WEAK_MATCH)) p.pHashes = addHash(pageHashes(p), frame.pHash, MAX_SCENE_HASHES);
    bumpAlias(p, frame.name);
    // 名稱比對到、但視覺上不像的幀不收成這個場景的一張(同上:避免一次命名漂移污染辨識)。
    const vr = frame.pHash && (byKey || dist <= WEAK_MATCH) ? upsertVariant(p, { pHash: frame.pHash, name: frame.name, at: now }) : { variant: null, isNew: false };
    return { pageId: id, isNew: false, ...(vr.variant ? { variantId: vr.variant.id, variantIsNew: vr.isNew } : {}) };
  }
  const newId = key
    ? stableId(`scene|${key}|${Object.keys(struct.pages).length}`)
    : stableId(`${canon}|${frame.module ?? ''}|${frame.pHash?.slice(0, 32) ?? ''}|${Object.keys(struct.pages).length}`);
  struct.pages[newId] = newScenePage(newId, { name: frame.name, scene: key, module: frame.module, pHash: frame.pHash, now });
  bumpAlias(struct.pages[newId], frame.name);
  if (!struct.rootPageId) struct.rootPageId = newId;
  // 新場景的第一張畫面:截圖就是場景截圖本身(呼叫端存 screenshots/<pageId>.png),不重複存。
  const vr = upsertVariant(struct.pages[newId], { pHash: frame.pHash, name: frame.name, at: now });
  if (vr.variant) vr.variant.shotId = newId;
  return { pageId: newId, isNew: true, ...(vr.variant ? { variantId: vr.variant.id, variantIsNew: false } : {}) };
}

/** 目標名稱的比對鍵(小寫、去空白與標點)。 */
function targetKey(t) {
  return String(t ?? '').toLowerCase().replace(/[\s「」『』"'（）()[\]【】：:,，。.、_-]+/g, '');
}

/**
 * 兩個目標名稱是不是同一個元件。
 *
 * 背景(2026-10-17 實測):同一顆按鈕 AI 會給不同寫法(「X」/「X 關閉」、「PLAY」/「Play」),
 * 原本只用 normTarget(僅去空白)比對 → 同一條路被拆成多條邊,成功次數各自累積,
 * 永遠達不到「成功 ≥ 2 次」的自動重播門檻。這裡用「去標點小寫後相等,或較長的以較短的開頭」
 * 判定為同一個(「x關閉」以「x」開頭 → 同一個;「go」與「fortunerabbit」不同 → 不合併)。
 */
export function sameTarget(a, b) {
  const x = targetKey(a);
  const y = targetKey(b);
  if (!x || !y) return x === y;
  if (x === y) return true;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return l.startsWith(s);
}

export function normTarget(t) {
  return String(t ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
}

/** 動作 → 導覽圖邊的觸發種類(互動動作照原樣,其餘如 wait 視為自動轉場 auto)。 */
export function edgeKind(action) {
  return INTERACTIVE.has(action) ? action : 'auto';
}

/**
 * 操作細節(可重播):座標用 0~1 相對比例(不綁解析度),ms = 滑動 / 按住毫秒。
 * { a:動作, x, y, x2?, y2?, ms?, dir?, key?, n?(連按), text?, ar?(錄製時寬高比), v?(App 版本), at? }
 * 格式不對回 null(API 驗證使用者編修也用這個)。
 */
export function sanitizeOp(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const a = String(raw.a ?? '').trim().toLowerCase();
  if (!REPLAYABLE.has(a)) return null;
  const unit = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1 ? Math.round(n * 10000) / 10000 : undefined;
  };
  const op = { a };
  const x = unit(raw.x);
  const y = unit(raw.y);
  const needsXY = a === 'tap' || a === 'swipe' || a === 'hold';
  if (needsXY && (x === undefined || y === undefined)) return null;
  if (x !== undefined && y !== undefined) { op.x = x; op.y = y; }
  if (a === 'swipe') {
    const x2 = unit(raw.x2);
    const y2 = unit(raw.y2);
    if (x2 === undefined || y2 === undefined) return null;
    op.x2 = x2; op.y2 = y2;
  }
  const ms = Number(raw.ms);
  if ((a === 'swipe' || a === 'hold' || a === 'move' || a === 'key') && Number.isFinite(ms) && ms > 0) op.ms = Math.min(10_000, Math.round(ms));
  if (a === 'move') {
    const dir = String(raw.dir ?? '').toLowerCase();
    if (!OP_DIRS.has(dir)) return null;
    op.dir = dir;
  }
  if (a === 'key') {
    const key = String(raw.key ?? '').trim().toLowerCase();
    if (!/^[a-z0-9_]{1,16}$/.test(key)) return null;
    op.key = key;
    const n = Number(raw.n);
    if (Number.isInteger(n) && n > 1 && n <= 20) op.n = n;
  }
  if (a === 'type') {
    const text = typeof raw.text === 'string' ? raw.text.slice(0, 200) : '';
    if (!text) return null;
    op.text = text;
  }
  const ar = Number(raw.ar);
  if (Number.isFinite(ar) && ar > 0.1 && ar < 10) op.ar = Math.round(ar * 1000) / 1000;
  if (typeof raw.v === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(raw.v)) op.v = raw.v;
  if (typeof raw.at === 'string' && raw.at.length <= 40) op.at = raw.at;
  return op;
}

/**
 * 記錄一次轉場。action = 上一步動作(tap/swipe/back/move/type/launch/wait…),target = 上一步目標元件文字。
 * 只有 from !== to 才建邊;上一步非互動動作 → kind='auto'(自動轉場,如載入完成)。
 * op = 上一步實際執行的操作細節(sanitizeOp 格式);有的話記在邊上(最新一次),供記憶腳本重播。
 */
export function recordTransition(struct, fromId, toId, { action, target, op, variantId } = {}) {
  // 在哪一張畫面上點的:記在那一張身上(這張圖被點了哪裡、去了哪裡)。
  if (fromId && toId && fromId !== toId && INTERACTIVE.has(action)) {
    addVariantOp(variantById(struct, fromId, variantId), { kind: action, target, toPageId: toId, op });
  }
  if (!fromId || !toId || fromId === toId) return;
  if (!struct.pages[fromId] || !struct.pages[toId]) return;
  const kind = INTERACTIVE.has(action) ? action : 'auto';
  const tgt = kind === 'auto' ? '' : normTarget(target);
  const label = kind === 'auto' ? 'auto' : tgt ? `${kind} ${tgt}` : kind;
  // 目標名稱用 sameTarget 比對(「X」與「X 關閉」視為同一顆按鈕),次數才會累積到同一條邊上。
  // 刻意不改寫既有邊的 target:它是 opEdits 的識別鍵一部分,改了會讓測試人員的手動修正失聯。
  let edge = struct.edges.find((e) => e.fromPageId === fromId && e.toPageId === toId && (e.trigger?.kind ?? '') === kind
    && (kind === 'auto' ? normTarget(e.trigger?.target) === tgt : sameTarget(e.trigger?.target, tgt)));
  if (!edge) {
    edge = { fromPageId: fromId, toPageId: toId, trigger: { kind, label, ...(tgt ? { target: tgt } : {}) }, hitCount: 0, missCount: 0 };
    struct.edges.push(edge);
  }
  edge.hitCount += 1;
  const clean = kind !== 'auto' ? sanitizeOp(op) : null;
  if (clean && clean.a === kind) edge.op = clean;
  if (tgt && !struct.pages[fromId].knownControlLabels.includes(tgt)) {
    struct.pages[fromId].knownControlLabels = [...struct.pages[fromId].knownControlLabels, tgt].slice(-30);
  }
}

/** 互動動作後畫面沒變:對同畫面、同動作+目標的既有出邊記一次 miss(路徑可靠度)。 */
export function recordMiss(struct, pageId, { action, target, stateId, variantId } = {}) {
  if (!INTERACTIVE.has(action) || !struct.pages[pageId]) return;
  const tgt = normTarget(target);
  if (!stateId) for (const s of variantById(struct, pageId, variantId)?.ops ?? []) if (s.kind === action && sameTarget(s.target, tgt)) s.missCount = (s.missCount ?? 0) + 1;
  // 在某個狀態(彈窗等)上做的操作沒效果:記在那個狀態的操作上。
  const st = stateId ? (struct.pages[pageId].states ?? []).find((s) => s.id === stateId) : null;
  if (st) {
    for (const s of st.ops ?? []) if (s.kind === action && sameTarget(s.target, tgt)) s.missCount = (s.missCount ?? 0) + 1;
    return;
  }
  for (const e of struct.edges) {
    if (e.fromPageId === pageId && e.trigger?.kind === action && sameTarget(e.trigger?.target, tgt)) e.missCount += 1;
  }
  for (const s of struct.pages[pageId].selfOps ?? []) {
    if (s.kind === action && sameTarget(s.target, tgt)) s.missCount = (s.missCount ?? 0) + 1;
  }
}

/**
 * 走錯路:上一步的轉場已經記成一次成功,事後確認它「到了不是要去的畫面」(輔助 Agent 判 unexpected,
 * 或照記憶重播後一直繞回原處)。把那一次成功收回、記一次失敗,並標 wrongCount。
 * 有失敗紀錄的路徑不會再被記憶腳本自動重播(opTrust 要求 0 失敗),給 AI 的摘要也改列成「曾走錯」。
 * 客戶回報:點到相鄰的「帳號登入」卻記成「立即遊玩」的已驗證路徑,累計 67 次後每次都照錯誤座標重播。
 * 回 true = 有找到並修正那條路徑。
 */
export function recordWrongTransition(struct, fromId, toId, { action, target, variantId } = {}) {
  if (!fromId || !toId || fromId === toId || !INTERACTIVE.has(action)) return false;
  const tgt = normTarget(target);
  let hit = false;
  for (const o of variantById(struct, fromId, variantId)?.ops ?? []) {
    if (o.kind === action && (o.toPageId ?? null) === toId && sameTarget(o.target, tgt)) {
      o.hitCount = Math.max(0, (o.hitCount ?? 0) - 1);
      o.missCount = (o.missCount ?? 0) + 1;
      hit = true;
    }
  }
  const edge = (struct.edges ?? []).find((e) => e.fromPageId === fromId && e.toPageId === toId
    && e.trigger?.kind === action && sameTarget(e.trigger?.target, tgt));
  if (edge) {
    edge.hitCount = Math.max(0, (edge.hitCount ?? 0) - 1);
    edge.missCount = (edge.missCount ?? 0) + 1;
    edge.wrongCount = (edge.wrongCount ?? 0) + 1;
    hit = true;
  }
  return hit;
}

/**
 * 同一畫面上「畫面有變、但還是同一個畫面」的操作(例如拉霸機按 SPIN 轉輪、切換分頁)。
 * 記在 page.selfOps(以動作 + 目標去重,最多 12 種),SPIN 迴圈靠它知道要點哪裡。
 */
export function recordSelfOp(struct, pageId, { action, target, op, stateId, variantId } = {}) {
  const page = struct.pages?.[pageId];
  if (!page || !REPLAYABLE.has(action)) return;
  const tgt = normTarget(target);
  if (!tgt) return; // 沒有目標名稱的點擊無法辨識是哪個按鈕
  // 在狀態(彈窗 / 中獎 / 教學)上的操作 = 「怎麼處理這個狀態」,記在狀態上,不混進場景的操作(SPIN 等)。
  const st = stateId ? (page.states ?? []).find((s) => s.id === stateId) : null;
  if (st) { addStateOp(st, { kind: action, target: tgt, op }); return; }
  addVariantOp(variantById(struct, pageId, variantId), { kind: action, target: tgt, toPageId: null, op });
  const clean = sanitizeOp(op);
  const list = Array.isArray(page.selfOps) ? page.selfOps : [];
  let s = list.find((x) => x.kind === action && sameTarget(x.target, tgt));
  if (!s) {
    s = { kind: action, target: tgt, hitCount: 0, missCount: 0 };
    list.push(s);
  }
  s.hitCount += 1;
  if (clean && clean.a === action) s.op = clean;
  page.selfOps = list.sort((a, b) => b.hitCount - a.hitCount).slice(0, MAX_SELF_OPS);
}

/**
 * 只用畫面指紋判斷「目前是記憶裡的哪個畫面」(不用 AI 命名)。
 * 最近的頁要夠近(≤ maxDist),且比第二近的「別的頁」明顯更近(差距 ≥ margin),否則回 null(寧可交給 AI)。
 * 回 { pageId, dist, transient }。
 */
export function identifyPage(struct, pHash, { maxDist = 40, margin = 12 } = {}) {
  if (!pHash || !struct?.pages) return null;
  // 候選 = 每個場景本身 + 場景上的每個狀態(彈窗、載入…)。比對到狀態時回傳所在場景 + overlay,
  // 呼叫端不會在彈窗上照場景的記憶操作(例如在中獎動畫上按 SPIN 位置)。
  const cands = [];
  for (const p of Object.values(struct.pages)) {
    cands.push({ pageId: p.id, hashes: pageHashes(p), transient: Boolean(p.transient), key: p.id });
    for (const s of p.states ?? []) cands.push({ pageId: p.id, hashes: s.pHashes ?? [], transient: s.kind === 'loading', overlay: true, stateId: s.id, key: `${p.id}|${s.id}` });
  }
  let best = null;
  let second = Infinity;
  for (const c of cands) {
    const d = Math.min(Infinity, ...c.hashes.map((h) => hamming(pHash, h)));
    if (!best || d < best.dist) {
      // 同一個場景的另一個候選(場景 vs 它自己的狀態)不算「第二近的別的畫面」。
      if (best && best.pageId !== c.pageId) second = Math.min(second, best.dist);
      best = { ...c, dist: d };
    } else if (d < second && c.pageId !== best.pageId) second = d;
  }
  if (!best || best.dist > maxDist) return null;
  if (second - best.dist < margin) return null;
  // 認到場景時,也說是場景裡的哪一張(呼叫端照那一張標的位置操作)。
  const v = best.overlay ? null : nearestVariant(struct.pages[best.pageId], pHash, maxDist);
  return {
    pageId: best.pageId, dist: best.dist, transient: best.transient,
    ...(best.overlay ? { overlay: true, stateId: best.stateId } : {}),
    ...(v ? { variantId: v.id } : {}),
  };
}

/**
 * 辨識錯了之後把兇手樣本拿掉:pageId 這一頁裡與 pHash 相近(≤ tol)的指紋樣本全部移除。
 *
 * 為什麼需要:identifyPage 只靠指紋認畫面,一個錯誤樣本會讓它每次經過那個畫面都認錯,
 * 而且樣本是存在 structure.json 裡的 —— 不主動拿掉,下一次任務會繼續錯。
 * 呼叫端在「指紋說是 A,但 AI 看了畫面說這是 B」時呼叫(見 explorationRunner)。
 *
 * 回移除了幾個樣本。頁面本身不刪(造訪次數、導覽邊、人工教學都還有效)。
 */
export function forgetHash(struct, pageId, pHash, { tol = 24 } = {}) {
  const p = struct?.pages?.[pageId];
  if (!p || !pHash) return 0;
  let dropped = 0;
  // 狀態(彈窗等)與各張畫面的樣本也可能是兇手。
  for (const s of [...(p.states ?? []), ...(p.variants ?? [])]) {
    const k = (s.pHashes ?? []).filter((h) => hamming(h, pHash) > tol);
    dropped += (s.pHashes ?? []).length - k.length;
    s.pHashes = k;
  }
  const before = pageHashes(p);
  const keep = before.filter((h) => hamming(h, pHash) > tol);
  if (keep.length === before.length) return dropped;
  p.pHashes = keep.slice(-MAX_SCENE_HASHES);
  // pHash(主樣本)也可能就是兇手:換成還留著的第一個,沒有就清空(之後靠名稱匹配重新長)。
  if (hamming(p.pHash ?? '', pHash) <= tol) p.pHash = keep[0] ?? '';
  return dropped + before.length - keep.length;
}

/**
 * 把舊格式/雜亂的結構就地收斂:依新規則重新歸併頁面、重導邊、合併重複邊、去自環與懸空邊。
 * 回新的結構物件(不修改輸入)。可重複套用(冪等)。
 */
export function compactStructure(input, edits) {
  return compactStructureWithMap(input, edits).structure;
}

/**
 * 同 compactStructure,另外回傳「原 pageId → 收斂後 pageId」的對照。
 * 被丟掉的佔位畫面不在對照裡。匯入記憶時用它把路線、應用記憶與操作修正重新指到合併後的畫面。
 *
 * 收斂成「場景 + 狀態」(schema 3):
 *  1. 場景(非彈窗 / 結算 / 教學 / 載入)依造訪次數由多到少歸併:同模組 = 同一個場景;沒有模組的用名稱 / 指紋比對。
 *     被併掉的 id 記在代表場景的 mergedIds(測試人員的路線、操作修正等還指著舊 id,讀取時靠它找到新場景)。
 *  2. 舊資料裡獨立成節點的彈窗 / 載入 / 結算 / 教學 → 變成「最常從哪個場景進來」的那個場景的狀態;
 *     從彈窗回到該場景的那條邊 = 「怎麼關掉這個彈窗」,記成狀態的操作;從彈窗去別的場景的邊改由場景出發。
 *  3. 邊重導到場景、合併重複邊、去自環。
 * edits(選填):測試人員刪掉的畫面先拿掉再歸併 —— 否則被刪的重複畫面併進主場景後,刪除會刪到主場景。
 */
export function compactStructureWithMap(input, edits) {
  const src = input && typeof input === 'object' ? input : emptyStructure();
  const out = emptyStructure(src.appName);
  out.lastUpdatedAt = src.lastUpdatedAt ?? null;
  const remap = new Map();
  const deleted = new Set(Array.isArray(edits?.deletedPages) ? edits.deletedPages : []);
  // 佔位名(「畫面 27」= AI 當步沒給畫面名)不是真畫面:整個丟掉,連到它的邊也不留。
  const all = Object.values(src.pages ?? {})
    .filter((p) => p && p.id && !deleted.has(p.id))
    .filter((p) => !isPlaceholderName(p.name) || Object.keys(p.aliases ?? {}).some((n) => !isPlaceholderName(n)))
    .sort((a, b) => (b.visitCount ?? 0) - (a.visitCount ?? 0));
  const topAliasOf = (p) => Object.entries(p.aliases ?? {}).filter(([n]) => !isPlaceholderName(n)).sort((a, b) => b[1] - a[1])[0]?.[0];
  const aliasesOf = (p) => Object.fromEntries(
    Object.entries(p.aliases && Object.keys(p.aliases).length ? p.aliases : { [p.name]: p.visitCount ?? 1 }).filter(([n]) => !isPlaceholderName(n)),
  );
  // 已經是場景(schema 3,有 scene 或 states)的不重新判成狀態。
  const kindOf = (p) => (p.scene || Array.isArray(p.states) ? null : (p.transient ? 'loading' : overlayKind(topAliasOf(p) ?? p.name, p.module)));
  const scenes = all.filter((p) => !kindOf(p));
  const overlays = all.filter((p) => kindOf(p));
  // 每個舊畫面節點 = 場景疊裡的一張(截圖、指紋、在它上面錄到的操作都跟著它)。
  const legacyVar = new Map(); // 舊畫面 id → 它變成的那一張的 id
  const variantsOf = (p) => {
    if (Array.isArray(p.variants)) return p.variants;
    const v = {
      id: stableId(`legacy-variant|${p.id}`).replace('page_', 'var_'), shotId: p.id, pHashes: pageHashes(p).slice(0, 4),
      count: p.visitCount ?? 1, name: displayName(topAliasOf(p) ?? p.name) || p.name, ops: [],
      ...(p.firstSeenAt ? { firstSeenAt: p.firstSeenAt } : {}), ...(p.lastSeenAt ? { lastSeenAt: p.lastSeenAt } : {}),
    };
    for (const s of p.selfOps ?? []) addVariantOp(v, { kind: s.kind, target: s.target, toPageId: null, op: s.op, hitCount: s.hitCount ?? 1, missCount: s.missCount ?? 0 });
    legacyVar.set(p.id, v.id);
    return [v];
  };

  // ── 1. 場景 ──
  for (const p of scenes) {
    const top = topAliasOf(p);
    const canon = canonicalName(top ?? p.name);
    const hashes = pageHashes(p);
    const key = p.scene ?? sceneKeyOf(p.module);
    const { id: match, dist, byKey } = findScene(out, { key, canon, pHash: hashes[0], module: p.module });
    if (match) {
      const t = out.pages[match];
      if (key && !t.scene) t.scene = key;
      t.visitCount += p.visitCount ?? 1;
      t.hitCount = (t.hitCount ?? 0) + (p.hitCount ?? 0);
      t.firstSeenAt = [t.firstSeenAt, p.firstSeenAt].filter(Boolean).sort()[0];
      t.lastSeenAt = [t.lastSeenAt, p.lastSeenAt].filter(Boolean).sort().slice(-1)[0];
      // 同 upsertPage:同模組(同場景)的樣本照收;靠名稱併進來的頁(視覺上不像)不把指紋帶過去。
      if (byKey || dist <= WEAK_MATCH) for (const h of hashes) t.pHashes = addHash(t.pHashes, h, MAX_SCENE_HASHES);
      for (const [n, c] of Object.entries(aliasesOf(p))) t.aliases[n] = (t.aliases[n] ?? 0) + c;
      refreshName(t);
      t.knownControlLabels = [...new Set([...(t.knownControlLabels ?? []), ...(p.knownControlLabels ?? [])])].slice(-30);
      if (Array.isArray(p.selfOps) && p.selfOps.length) t.selfOps = mergeSelfOps(t.selfOps, p.selfOps);
      if (Array.isArray(p.states) && p.states.length) mergeStates(t, p.states);
      mergeVariants(t, variantsOf(p));
      t.mergedIds = [...new Set([...(t.mergedIds ?? []), p.id, ...(p.mergedIds ?? [])])].slice(-200);
      remap.set(p.id, match);
      for (const m of p.mergedIds ?? []) remap.set(m, match);
      continue;
    }
    const { transient: _old, ...rest } = p;
    out.pages[p.id] = {
      ...rest,
      ...(key ? { scene: key } : {}),
      canonical: canon,
      pHash: hashes[0] ?? '',
      pHashes: hashes.slice(0, MAX_SCENE_HASHES),
      aliases: aliasesOf(p),
      states: [],
      knownControlLabels: [...(p.knownControlLabels ?? [])],
      visitCount: p.visitCount ?? 1,
    };
    if (Array.isArray(p.states) && p.states.length) mergeStates(out.pages[p.id], p.states);
    out.pages[p.id].variants = [];
    mergeVariants(out.pages[p.id], variantsOf(p));
    refreshName(out.pages[p.id]);
    remap.set(p.id, p.id);
    for (const m of p.mergedIds ?? []) remap.set(m, p.id);
  }

  // 主樣本 = 樣本清單的第一個(合併時清單從前面擠掉舊的,主樣本要跟著換,重新收斂才會得到一樣的結果)。
  for (const t of Object.values(out.pages)) t.pHash = t.pHashes?.[0] ?? '';

  // ── 2. 舊資料的彈窗 / 載入 / 結算 / 教學節點 → 場景的狀態 ──
  const srcEdges = Array.isArray(src.edges) ? src.edges : [];
  const hostOf = new Map(); // 舊 overlay id → 場景 id
  const sceneOf = (id) => remap.get(id) ?? hostOf.get(id);
  const pending = new Set(overlays.map((p) => p.id));
  // 依「進來的邊」決定在哪個場景出現(次數最多的);沒有進來的才看出去的。彈窗接彈窗(載入 → 公告)一層層往回找。
  for (const p of overlays) {
    const named = hostByName(out, topAliasOf(p) ?? p.name);
    if (named) { hostOf.set(p.id, named); pending.delete(p.id); }
  }
  for (let pass = 0; pass < 6 && pending.size; pass++) {
    for (const id of [...pending]) {
      const score = new Map();
      for (const e of srcEdges) {
        if (e.toPageId === id && sceneOf(e.fromPageId)) score.set(sceneOf(e.fromPageId), (score.get(sceneOf(e.fromPageId)) ?? 0) + (e.hitCount ?? 1) * 2);
        if (e.fromPageId === id && sceneOf(e.toPageId)) score.set(sceneOf(e.toPageId), (score.get(sceneOf(e.toPageId)) ?? 0) + (e.hitCount ?? 1));
      }
      if (!score.size) continue;
      hostOf.set(id, [...score].sort((a, b) => b[1] - a[1])[0][0]);
      pending.delete(id);
    }
  }
  const now = out.lastUpdatedAt ?? new Date().toISOString();
  for (const p of overlays) {
    let host = hostOf.get(p.id);
    if (!host) { host = ensureLaunchScene(out, p.firstSeenAt ?? now).id; hostOf.set(p.id, host); }
    const page = out.pages[host];
    const kind = kindOf(p);
    // 從這個彈窗回到同一個場景的邊 = 怎麼關掉它;加上舊節點上的同畫面操作。
    const ops = [
      ...srcEdges.filter((e) => e.fromPageId === p.id && sceneOf(e.toPageId) === host && INTERACTIVE.has(e.trigger?.kind))
        .map((e) => ({ kind: e.trigger.kind, target: e.trigger.target, hitCount: e.hitCount ?? 1, missCount: e.missCount ?? 0, op: e.op })),
      ...(p.selfOps ?? []),
    ];
    upsertState(page, {
      name: topAliasOf(p) ?? p.name, kind, at: p.lastSeenAt, count: p.visitCount ?? 1,
      aliases: aliasesOf(p), pHashes: pageHashes(p), shotId: p.id, fromIds: [p.id], ops,
    });
    if (p.firstSeenAt && (!page.firstSeenAt || p.firstSeenAt < page.firstSeenAt) && page.scene === 'launch') page.firstSeenAt = p.firstSeenAt;
    if (page.scene === 'launch' && !page.shotId) page.shotId = p.id;
    remap.set(p.id, host);
  }

  const root = src.rootPageId ? remap.get(src.rootPageId) : null;
  out.rootPageId = root && out.pages[root] ? root : (Object.values(out.pages).find((p) => p.scene === 'launch')?.id ?? Object.values(out.pages)[0]?.id ?? null);

  // ── 3. 邊 ──
  for (const e of srcEdges) {
    const from = remap.get(e.fromPageId);
    const to = remap.get(e.toPageId);
    // 舊畫面節點上錄到的操作 → 記在它變成的那一張畫面上(這張圖被點了哪裡)。
    const vid = legacyVar.get(e.fromPageId);
    if (vid && from && to && INTERACTIVE.has(e.trigger?.kind)) {
      const v = out.pages[from]?.variants?.find((x) => x.id === vid);
      addVariantOp(v, { kind: e.trigger.kind, target: e.trigger.target, toPageId: from === to ? null : to, op: e.op, hitCount: e.hitCount ?? 1, missCount: e.missCount ?? 0 });
    }
    if (!from || !to || from === to) continue;
    // 舊資料的 label 只有動作名(tap/wait…);wait 視為 auto。
    // 舊格式:kind 固定 'tap'、label = 上一步動作名;新格式:kind = 動作、label = 「動作 目標」。
    const k = e.trigger?.kind;
    const first = String(e.trigger?.label ?? '').split(' ')[0];
    const rawKind = k && k !== 'tap' ? k : (first || k || 'auto');
    const kind = INTERACTIVE.has(rawKind) ? rawKind : 'auto';
    const tgt = kind === 'auto' ? '' : normTarget(e.trigger?.target);
    let edge = out.edges.find((x) => x.fromPageId === from && x.toPageId === to && x.trigger.kind === kind
      && (kind === 'auto' ? normTarget(x.trigger.target) === tgt : sameTarget(x.trigger.target, tgt)));
    if (!edge) {
      edge = { fromPageId: from, toPageId: to, trigger: { kind, label: kind === 'auto' ? 'auto' : tgt ? `${kind} ${tgt}` : kind, ...(tgt ? { target: tgt } : {}) }, hitCount: 0, missCount: 0 };
      out.edges.push(edge);
    }
    edge.hitCount += e.hitCount ?? 1;
    edge.missCount += e.missCount ?? 0;
    if (e.wrongCount) edge.wrongCount = (edge.wrongCount ?? 0) + e.wrongCount;
    // 操作細節:保留最新的一次(合併重複邊時以錄製時間較新者為準)。
    const op = sanitizeOp(e.op);
    if (op && op.a === kind && (!edge.op || String(op.at ?? '') >= String(edge.op.at ?? ''))) edge.op = op;
    // 人工標註(只出現在套過 edits 的讀取結果;runner 寫回的 structure.json 不含)。
    if (e.manual) edge.manual = true;
  }
  return { structure: out, remap };
}

/**
 * 舊畫面 id → 現在的場景 id。
 *  - full:場景本身與併進來的場景(mergedIds)—— 改名、位置、刪除都跟著走。
 *  - soft:變成狀態的舊彈窗節點(state.fromIds)—— 只有路線、手動路徑、操作修正、教學要跟到所在場景;
 *    改名 / 刪除 / 位置是針對那張彈窗,不能套到整個場景上。
 */
export function pageIdResolver(struct) {
  const full = new Map();
  const soft = new Map();
  for (const p of Object.values(struct?.pages ?? {})) {
    full.set(p.id, p.id);
    for (const m of p.mergedIds ?? []) if (!full.has(m)) full.set(m, p.id);
    for (const s of p.states ?? []) for (const f of s.fromIds ?? []) if (!soft.has(f)) soft.set(f, p.id);
  }
  return {
    any: (id) => full.get(id) ?? soft.get(id) ?? id,
    full: (id) => full.get(id),
    isCurrent: (id) => full.get(id) === id,
  };
}

/** edits.json 裡的舊畫面 id 改指到收斂後的場景(不修改輸入)。見 pageIdResolver。 */
export function resolveEditIds(edits, struct) {
  if (!edits || typeof edits !== 'object') return edits;
  const r = pageIdResolver(struct);
  const keyMap = (key) => {
    const [from = '', to = '', ...rest] = String(key).split('>');
    return [r.any(from), r.any(to), ...rest].join('>');
  };
  const out = { ...edits };
  if (edits.renames) {
    const m = {};
    // 代表場景自己的改名優先;併進來的場景的改名只在代表沒有改名時採用。
    for (const [id, n] of Object.entries(edits.renames)) if (r.isCurrent(id)) m[id] = n;
    for (const [id, n] of Object.entries(edits.renames)) { const to = r.full(id); if (to && !(to in m)) m[to] = n; }
    out.renames = m;
  }
  if (Array.isArray(edits.deletedPages)) out.deletedPages = edits.deletedPages.filter((id) => r.isCurrent(id) || !r.full(id) && id === r.any(id));
  if (Array.isArray(edits.deletedEdges)) out.deletedEdges = [...new Set(edits.deletedEdges.map(keyMap))];
  // 舊版(畫面一張一個節點)拖出來的位置對場景圖沒有意義,照用會讓 9 個場景散在原本 171 個節點的版面上。
  if (edits.positions && edits.layout !== 3) out.positions = {};
  else if (edits.positions) {
    const m = {};
    for (const [id, v] of Object.entries(edits.positions)) if (r.isCurrent(id)) m[id] = v;
    for (const [id, v] of Object.entries(edits.positions)) { const to = r.full(id); if (to && !(to in m)) m[to] = v; }
    out.positions = m;
  }
  if (Array.isArray(edits.addedEdges)) {
    out.addedEdges = edits.addedEdges
      .map((e) => ({ ...e, fromPageId: r.any(e.fromPageId), toPageId: r.any(e.toPageId) }))
      .filter((e) => e.fromPageId !== e.toPageId);
  }
  if (edits.merges) {
    const m = {};
    for (const [a, b] of Object.entries(edits.merges)) { const x = r.any(a); const y = r.any(b); if (x !== y) m[x] = y; }
    out.merges = m;
  }
  if (Array.isArray(edits.routes)) {
    out.routes = edits.routes.map((rt) => ({
      ...rt,
      steps: (rt.steps ?? []).map((s) => ({ ...s, pageId: r.any(s.pageId) })),
      branches: (rt.branches ?? []).map((b) => ({ ...b, pageId: r.any(b.pageId) })),
    }));
  }
  if (edits.opEdits) {
    const m = {};
    // 已經指著現在場景的修正優先(測試人員在場景圖上改過的),舊 id 的只在沒有時補上。
    for (const [k, v] of Object.entries(edits.opEdits)) if (keyMap(k) === k) m[k] = v;
    for (const [k, v] of Object.entries(edits.opEdits)) { const nk = keyMap(k); if (!(nk in m)) m[nk] = v; }
    out.opEdits = m;
  }
  return out;
}

/** 教學(hints)的 pageId 改指到收斂後的場景(不修改輸入)。 */
export function resolveHintIds(hints, struct) {
  if (!Array.isArray(hints)) return hints;
  const r = pageIdResolver(struct);
  return hints.map((h) => (h && h.pageId ? { ...h, pageId: r.any(h.pageId) } : h));
}

/** 合併兩份同畫面操作清單(次數相加、操作細節取較新)。 */
function mergeSelfOps(a, b) {
  const out = (Array.isArray(a) ? a : []).map((s) => ({ ...s }));
  for (const s of Array.isArray(b) ? b : []) {
    if (!s || !REPLAYABLE.has(s.kind)) continue;
    const t = out.find((x) => x.kind === s.kind && sameTarget(x.target, s.target));
    if (!t) { out.push({ ...s }); continue; }
    t.hitCount = (t.hitCount ?? 0) + (s.hitCount ?? 0);
    t.missCount = (t.missCount ?? 0) + (s.missCount ?? 0);
    if (s.op && (!t.op || String(s.op.at ?? '') >= String(t.op.at ?? ''))) t.op = s.op;
  }
  return out.sort((x, y) => (y.hitCount ?? 0) - (x.hitCount ?? 0)).slice(0, MAX_SELF_OPS);
}

/**
 * 把導覽圖轉成給 agent 的精簡文字(低優先參考,畫面以截圖為準)。
 * 只列可靠路徑(hit > miss),依使用次數排序,控制長度。
 */
export function summarizeForAgent(struct, maxChars = 1800) {
  const s = compactStructure(struct);
  const pages = Object.values(s.pages).filter((p) => !p.transient);
  if (pages.length === 0) return '';
  const nameOf = (id) => s.pages[id]?.name ?? id;
  const lines = [];
  lines.push(`已知畫面(${pages.length}):` + pages
    .sort((a, b) => b.visitCount - a.visitCount)
    .slice(0, 20)
    .map((p) => {
      const alts = Object.keys(p.aliases ?? {}).filter((n) => n !== p.name).slice(0, 2);
      return alts.length ? `${p.name}(又稱 ${alts.join('、')})` : p.name;
    })
    .join('、'));
  // 人工標註的路徑(測試人員在記憶關係圖親手畫的)一律視為可靠並排最前面。
  const edges = s.edges
    .filter((e) => (e.manual || (e.hitCount > e.missCount && !e.wrongCount)) && (e.manual || !s.pages[e.fromPageId]?.transient))
    .sort((a, b) => (b.manual ? 1 : 0) - (a.manual ? 1 : 0) || b.hitCount - a.hitCount);
  if (edges.length) {
    lines.push('已驗證的操作路徑(成功次數/失敗次數;標「人工標註」= 測試人員親自確認的正確路徑,優先參考):');
    for (const e of edges.slice(0, 40)) {
      const how = e.trigger.kind === 'auto' ? '自動轉場' : e.trigger.label;
      lines.push(`- 「${nameOf(e.fromPageId)}」 --${how}--> 「${nameOf(e.toPageId)}」${e.manual ? '(人工標註)' : `(${e.hitCount}/${e.missCount})`}`);
    }
  }
  const unreliable = s.edges.filter((e) => !e.manual && e.missCount >= e.hitCount && e.missCount > 0).slice(0, 10);
  if (unreliable.length) {
    lines.push('常失敗的操作(避免重複嘗試):');
    for (const e of unreliable) lines.push(`- 在「${nameOf(e.fromPageId)}」${e.trigger.label}(成功 ${e.hitCount} / 失敗 ${e.missCount})`);
  }
  // 曾走錯:點下去到的不是那顆按鈕該去的畫面(多半是點到相鄰的按鈕)。不要照記錄的座標點,重新看畫面找按鈕。
  const wrong = s.edges.filter((e) => !e.manual && e.wrongCount > 0 && !unreliable.includes(e)).slice(0, 10);
  if (wrong.length) {
    lines.push('曾走錯的操作(到了不是預期的畫面,可能點到相鄰的按鈕;不要照舊座標,重新在畫面上找正確的按鈕):');
    for (const e of wrong) lines.push(`- 在「${nameOf(e.fromPageId)}」${e.trigger.label} 曾到了「${nameOf(e.toPageId)}」(走錯 ${e.wrongCount} 次)`);
  }
  // 各場景常出現的狀態(彈窗 / 中獎 / 教學)與處理方式:遊戲每次畫面不同,但會出現哪些彈窗、怎麼關,是可以學的。
  const stateLines = [];
  for (const p of pages.slice().sort((a, b) => b.visitCount - a.visitCount)) {
    const st = (p.states ?? []).filter((x) => x.kind !== 'loading').sort((a, b) => b.count - a.count).slice(0, 4);
    if (!st.length) continue;
    stateLines.push(`- 「${p.name}」:` + st.map((x) => {
      const how = (x.ops ?? []).find((o) => o.hitCount > (o.missCount ?? 0));
      return how ? `${x.name}(${how.kind} ${how.target} 可處理)` : x.name;
    }).join('、'));
    if (stateLines.length >= 12) break;
  }
  if (stateLines.length) {
    lines.push('各場景常出現的彈窗 / 中獎 / 教學(出現時先處理掉,再回到原本要做的事):');
    lines.push(...stateLines);
  }
  let text = lines.join('\n');
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n…';
  return text;
}
