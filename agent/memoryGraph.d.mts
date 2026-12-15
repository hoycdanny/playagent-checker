/** 型別宣告:agent/memoryGraph.mjs(infra Lambda 也會引用)。 */
export interface GraphPage {
  id: string;
  name: string;
  canonical?: string;
  module?: string;
  transient?: boolean;
  pHash: string;
  pHashes?: string[];
  aliases?: Record<string, number>;
  screenshotRef: string;
  knownControlLabels: string[];
  visitCount: number;
  hitCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  selfOps?: GraphSelfOp[];
  /** schema 3:場景主鍵(AI 標的模組)。 */
  scene?: string;
  /** 這個場景上出現過的狀態(彈窗 / 中獎結算 / 教學 / 載入)。 */
  states?: GraphState[];
  /** 收斂時併進來的舊畫面 id(edits 還指著它們)。 */
  mergedIds?: string[];
  /** 截圖改用這個檔名(screenshots/<shotId>.png)。 */
  shotId?: string;
  /** 場景裡每一種明顯不同的樣子(疊放;各自一張截圖與點擊位置)。 */
  variants?: GraphVariant[];
}
/** 場景裡的一張畫面:它的截圖、指紋,以及在它上面被點了哪裡。 */
export interface GraphVariant {
  id: string;
  shotId: string;
  pHashes: string[];
  count: number;
  name: string;
  ops: Array<GraphSelfOp & { toPageId: string | null }>;
  firstSeenAt?: string;
  lastSeenAt?: string;
}
/** 場景上的一個狀態。 */
export interface GraphState {
  id: string;
  key: string;
  kind: 'loading' | 'popup' | 'result' | 'tutorial' | string;
  name: string;
  count: number;
  aliases: Record<string, number>;
  pHashes: string[];
  /** 怎麼處理這個狀態(關掉彈窗等)。 */
  ops: GraphSelfOp[];
  shotId?: string;
  /** 舊資料裡獨立成節點時的 id。 */
  fromIds?: string[];
  firstSeenAt?: string;
  lastSeenAt?: string;
}
export interface GraphEdge {
  fromPageId: string;
  toPageId: string;
  trigger: { kind: string; label?: string; target?: string };
  hitCount: number;
  missCount: number;
  /** 走錯次數:點下去到的不是預期的畫面(見 recordWrongTransition)。 */
  wrongCount?: number;
  /** 最近一次造成這個轉場的操作細節(可重播)。 */
  op?: GraphOp;
}
/** 可重播的操作:座標為 0~1 相對比例;ms = 滑動 / 按住毫秒。 */
export interface GraphOp {
  a: 'tap' | 'swipe' | 'hold' | 'back' | 'type' | 'key' | 'move';
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  ms?: number;
  dir?: string;
  key?: string;
  n?: number;
  text?: string;
  ar?: number;
  v?: string;
  at?: string;
}
/** 同一畫面上的操作(例如 SPIN)。 */
export interface GraphSelfOp {
  kind: string;
  target: string;
  hitCount: number;
  missCount: number;
  op?: GraphOp;
}
export interface GraphStructure {
  schemaVersion: number;
  appName: string;
  rootPageId: string | null;
  pages: Record<string, GraphPage>;
  edges: GraphEdge[];
  lastUpdatedAt: string | null;
}
export declare const GRAPH_SCHEMA_VERSION: number;
export declare const TRANSIENT_NAME: string;
export declare function hamming(a: string, b: string): number;
export declare function canonicalName(name: string | undefined | null): string;
export declare function isPlaceholderName(name: string | undefined | null): boolean;
export declare function emptyStructure(appName?: string): GraphStructure;
export declare function upsertPage(
  struct: GraphStructure,
  frame: { name?: string; pHash?: string | null; module?: string; at?: string; hostPageId?: string | null },
): { pageId: string; isNew: boolean; stateId?: string; stateIsNew?: boolean; stateKind?: string; variantId?: string; variantIsNew?: boolean };
export declare function nearestVariant(page: GraphPage | null | undefined, pHash: string | null | undefined, maxDist?: number): GraphVariant | null;
export declare function recordTransition(
  struct: GraphStructure,
  fromId: string | null,
  toId: string | null,
  opts?: { action?: string; target?: string; op?: unknown; variantId?: string | null },
): void;
export declare function recordMiss(struct: GraphStructure, pageId: string, opts?: { action?: string; target?: string; stateId?: string | null; variantId?: string | null }): void;
export declare function recordWrongTransition(struct: GraphStructure, fromId: string, toId: string, opts?: { action?: string; target?: string; variantId?: string | null }): boolean;
export declare function recordSelfOp(struct: GraphStructure, pageId: string, opts?: { action?: string; target?: string; op?: unknown; stateId?: string | null; variantId?: string | null }): void;
export declare function sanitizeOp(raw: unknown): GraphOp | null;
export declare function identifyPage(
  struct: GraphStructure,
  pHash: string | null | undefined,
  opts?: { maxDist?: number; margin?: number },
): { pageId: string; dist: number; transient: boolean; overlay?: boolean; stateId?: string; variantId?: string } | null;
export declare function overlayKind(name: string | undefined | null, module?: string | null): 'loading' | 'popup' | 'result' | 'tutorial' | null;
export declare function sceneKeyOf(module: string | undefined | null): string | null;
export declare function pageIdResolver(struct: unknown): { any: (id: string) => string; full: (id: string) => string | undefined; isCurrent: (id: string) => boolean };
export declare function resolveEditIds<T>(edits: T, struct: unknown): T;
export declare function resolveHintIds<T>(hints: T, struct: unknown): T;
export declare const LAUNCH_SCENE_NAME: string;
export declare function normTarget(t: unknown): string;
export declare function compactStructure(input: unknown, edits?: unknown): GraphStructure;
export declare function compactStructureWithMap(input: unknown, edits?: unknown): { structure: GraphStructure; remap: Map<string, string> };
export declare function summarizeForAgent(struct: unknown, maxChars?: number): string;
