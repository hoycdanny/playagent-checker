/**
 * 接管模式的「直接玩」輸入:把滑鼠 / 觸控 / 鍵盤 / 滾輪事件辨識成遊戲手勢。
 *
 * 手勢都在前端辨識完才送出,不是把原始事件一個一個轉送:
 * 中間隔著 API + S3 + runner 輪詢(約 0.5~1 秒),拆開送的話,雙擊會變成兩次單擊、
 * 拖曳軌跡會變成一條直線、按住方向鍵會變成按一下。所以這裡收完整個手勢,
 * 由裝置端(runner 驅動)照原本的節奏一次做完。
 *
 * 純函式放這裡(可單獨測);事件綁定在 LivePlayer。
 */

export interface Pt { x: number; y: number }

/** 一個辨識好的遊戲手勢。座標是畫面內容的相對比例(0–1)。 */
export type PlayGesture =
  | { kind: 'tap'; x: number; y: number; button?: 'right' }
  | { kind: 'doubletap'; x: number; y: number }
  | { kind: 'hold'; x: number; y: number; ms: number }
  | { kind: 'drag'; x: number; y: number; to: Pt; ms: number; path?: Pt[] }
  | { kind: 'scroll'; x: number; y: number; notches: number }
  | { kind: 'key'; key: string; holdMs?: number };

/** 按下到放開移動不到這麼多 px 就算沒移動(手會微微抖動)。 */
export const MOVE_TOL_PX = 10;
/** 沒移動、按住超過這麼久 = 長按。 */
export const HOLD_MIN_MS = 450;
/** 兩次點擊間隔在這之內、位置相近 = 雙擊(Windows 預設 500ms;取短一點,單擊才不會等太久)。 */
export const DOUBLE_MS = 280;
/** 雙擊兩下的位置最多差多少(畫面比例)。 */
export const DOUBLE_DIST = 0.03;
/** 拖曳軌跡最多送幾個點(API 上限 40)。 */
export const PATH_MAX = 40;
/** 按鍵按住超過這麼久才帶 holdMs(一般按一下交給驅動的預設按住時間)。 */
export const KEY_HOLD_MIN_MS = 180;

const r4 = (v: number) => Math.round(v * 10000) / 10000;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 放開時:沒移動的按壓是點一下 / 右鍵 / 長按;有移動是拖曳。 */
export function classifyPress(o: { start: Pt; end: Pt; movedPx: number; ms: number; button: number; path: Pt[] }): PlayGesture {
  const { start, end, movedPx, ms, button } = o;
  if (movedPx < MOVE_TOL_PX) {
    if (button === 2) return { kind: 'tap', x: start.x, y: start.y, button: 'right' };
    if (ms >= HOLD_MIN_MS) return { kind: 'hold', x: start.x, y: start.y, ms: Math.round(clamp(ms, 100, 8000)) };
    return { kind: 'tap', x: start.x, y: start.y };
  }
  const path = simplifyPath([start, ...o.path, end]);
  return {
    kind: 'drag', x: start.x, y: start.y, to: { x: end.x, y: end.y },
    ms: Math.round(clamp(ms, 100, 5000)),
    ...(path.length >= 3 ? { path } : {}),
  };
}

/** 兩次點擊能不能合成雙擊。 */
export function isDoubleTap(a: { x: number; y: number; at: number }, b: { x: number; y: number; at: number }): boolean {
  return b.at - a.at <= DOUBLE_MS && Math.hypot(b.x - a.x, b.y - a.y) <= DOUBLE_DIST;
}

/**
 * 拖曳軌跡抽樣:去掉太近的點(< 0.5% 畫面),超過上限就等距抽樣,起點與終點一定保留。
 * 幾乎是直線的軌跡會縮成 2 個點 —— 呼叫端看到 < 3 個點就不帶 path,走一般直線拖曳。
 */
export function simplifyPath(pts: Pt[], max = PATH_MAX): Pt[] {
  if (pts.length <= 2) return pts.map((p) => ({ x: r4(p.x), y: r4(p.y) }));
  const kept: Pt[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const q = kept[kept.length - 1]!;
    if (Math.hypot(p.x - q.x, p.y - q.y) >= 0.005) kept.push(p);
  }
  kept.push(pts[pts.length - 1]!);
  let out = kept;
  if (out.length > max) {
    const step = (out.length - 1) / (max - 1);
    out = Array.from({ length: max }, (_, k) => kept[Math.round(k * step)]!);
  }
  // 中間的點都在起終點連線附近(< 1.5%)= 直線拖曳,不必帶軌跡。
  const a = out[0]!;
  const b = out[out.length - 1]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const off = Math.max(0, ...out.slice(1, -1).map((p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len));
  if (off < 0.015) out = [a, b];
  return out.map((p) => ({ x: r4(p.x), y: r4(p.y) }));
}

/** 滾輪 deltaY → 格數(正 = 往下捲)。deltaMode:0 = 像素(約 100px 一格)、1 = 行(3 行一格)、2 = 頁。 */
export function wheelNotches(deltaY: number, deltaMode: number): number {
  const per = deltaMode === 1 ? 3 : deltaMode === 2 ? 1 : 100;
  const n = deltaY / per;
  if (!Number.isFinite(n) || n === 0) return 0;
  // 觸控板一次給很小的量:累積到半格以上才算一格,方向照原本的。
  const k = Math.abs(n) < 0.5 ? 0 : Math.max(1, Math.round(Math.abs(n)));
  return Math.sign(n) * Math.min(20, k);
}

/**
 * 瀏覽器按鍵 → runner 認得的標準按鍵名(agent/keyNames.mjs)。認不得回 null(不送)。
 * 用 code(實體鍵位置)判斷字母與數字:中文輸入法 / Shift 下 key 會變成別的字,位置不會。
 * 刻意不收 F1~F12 與組合鍵(F5 重整、Ctrl+W 關分頁會破壞測試環境)。
 */
export function keyIdFromEvent(e: { key: string; code: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): string | null {
  if (e.metaKey) return null;
  const code = e.code || '';
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return e.ctrlKey || e.altKey ? null : m[1]!.toLowerCase();
  m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (m) return e.ctrlKey || e.altKey ? null : m[1]!;
  const map: Record<string, string> = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Enter: 'enter', NumpadEnter: 'enter', Space: 'space', Escape: 'escape', Tab: 'tab',
    ShiftLeft: 'shift', ShiftRight: 'shift', ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt',
    Backspace: 'backspace', Delete: 'delete', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  };
  return map[code] ?? null;
}

/** 接管中可以送出的所有輸入:手勢 + 打字列的文字 + 返回。 */
export type TakeoverInput =
  | PlayGesture
  | { kind: 'type'; text: string; secret?: boolean }
  | { kind: 'back' }
  /** 依選擇器操作 DOM(只有網頁測試;可操作隱藏元件)。 */
  | { kind: 'dom'; domAction: 'click' | 'type' | 'check'; selector: string; text?: string; secret?: boolean };

/** 任一接管輸入 → API body。 */
export function takeoverInputBody(a: TakeoverInput): Record<string, unknown> {
  if (a.kind === 'type' || a.kind === 'back' || a.kind === 'dom') return { ...a };
  return playGestureBody(a);
}

/** 手勢 → POST /tasks/{id}/takeover/input 的 body。 */
export function playGestureBody(g: PlayGesture): Record<string, unknown> {
  const point = 'x' in g ? { x: r4(g.x), y: r4(g.y) } : undefined;
  switch (g.kind) {
    case 'tap': return { kind: 'tap', point, ...(g.button ? { button: g.button } : {}) };
    case 'doubletap': return { kind: 'doubletap', point };
    case 'hold': return { kind: 'hold', point, holdMs: g.ms };
    case 'drag': return { kind: 'drag', point, to: { x: r4(g.to.x), y: r4(g.to.y) }, dragMs: g.ms, ...(g.path ? { path: g.path } : {}) };
    case 'scroll': return { kind: 'scroll', point, notches: g.notches };
    case 'key': return { kind: 'key', key: g.key, ...(g.holdMs ? { holdMs: g.holdMs } : {}) };
  }
}
