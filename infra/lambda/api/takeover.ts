/**
 * 接管模式(takeover):測試人員自己動手操作被測畫面,AI 退到旁邊。
 *
 *   jobs/<id>/takeover.json          { enabled, by, at }  開關
 *   jobs/<id>/takeover/<id>.json     一筆手動操作(相對座標 0–1)
 *   jobs/<id>/takeover-ack/<id>.json runner 的回執(前端顯示「已在裝置上執行」)
 *   jobs/<id>/takeover-script.json   runner 寫的操作序列(可轉成測試腳本)
 *
 * 為什麼不沿用 operatorCommands 那條通道(見 agent/takeover.mjs 的說明):
 * 那條有 100 則上限、而且每次寫入都要 LIST 整個前綴(O(n)),不適合即時操作。
 * 這裡寫入不 LIST;runner 用 StartAfter 游標讀,所以筆數不設硬上限。
 */
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { tenantPrefix } from './tenantCredentials.js';
import { newCommandId } from './operatorCommands.js';
import { normalizeSelector } from './domSpec.js';

export class TakeoverValidationError extends Error {}

/** runner(agent/takeover.mjs)支援的操作種類。 */
export const TAKEOVER_KINDS = ['tap', 'doubletap', 'hold', 'drag', 'scroll', 'key', 'type', 'back', 'dom'] as const;
export type TakeoverKind = (typeof TAKEOVER_KINDS)[number];

/** 依選擇器操作 DOM(只有網頁測試):點擊 / 填入 / 讀取。 */
export const TAKEOVER_DOM_ACTIONS = ['click', 'type', 'check'] as const;
export type TakeoverDomAction = (typeof TAKEOVER_DOM_ACTIONS)[number];

/** 拖曳軌跡最多幾個點(與 agent/takeover.mjs 的 TAKEOVER_PATH_MAX 一致)。 */
export const TAKEOVER_PATH_MAX = 40;

/** 單次測試的手動操作筆數上限:純粹防爆(誤觸自動化腳本),正常手動遠達不到。 */
export const MAX_TAKEOVER_ACTIONS = 5000;

export interface TakeoverState {
  enabled: boolean;
  by?: string;
  at?: string;
}

export interface TakeoverAction {
  id: string;
  kind: TakeoverKind;
  point?: { x: number; y: number };
  to?: { x: number; y: number };
  dragMs?: number;
  /** 拖曳實際走過的軌跡(含起點與終點)。 */
  path?: Array<{ x: number; y: number }>;
  /** 右鍵(滑鼠平台;觸控裝置上執行成長按)。 */
  button?: 'right';
  /** 滾輪格數,正 = 往下捲。 */
  notches?: number;
  key?: string;
  repeat?: number;
  holdMs?: number;
  text?: string;
  /** 機密文字(密碼):runner 用完就抹掉內容。 */
  secret?: boolean;
  /** kind 'dom':要做什麼、測試人員寫的選擇器、正規化後給 Playwright 的選擇器。 */
  domAction?: TakeoverDomAction;
  selector?: string;
  domSelector?: string;
  createdAt: string;
  createdBy?: string;
}

function jobPrefix(tenantId: string, jobId: string): string {
  return `${tenantPrefix(tenantId)}jobs/${jobId}`;
}

async function readJson<T>(s3: S3Client, bucket: string, key: string): Promise<T | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const t = await res.Body?.transformToString();
    return t ? (JSON.parse(t) as T) : null;
  } catch {
    return null;
  }
}

/** 讀接管開關。沒有檔案 = 沒開(預設 AI 自己跑)。 */
export async function readTakeoverState(
  s3: S3Client, bucket: string, tenantId: string, jobId: string,
): Promise<TakeoverState> {
  const doc = await readJson<TakeoverState>(s3, bucket, `${jobPrefix(tenantId, jobId)}/takeover.json`);
  return { enabled: doc?.enabled === true, ...(doc?.by ? { by: doc.by } : {}), ...(doc?.at ? { at: doc.at } : {}) };
}

/** 切換接管開關。 */
export async function writeTakeoverState(
  s3: S3Client, bucket: string, tenantId: string, jobId: string, enabled: boolean, by?: string,
): Promise<TakeoverState> {
  const state: TakeoverState = { enabled, ...(by ? { by } : {}), at: new Date().toISOString() };
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: `${jobPrefix(tenantId, jobId)}/takeover.json`,
    Body: JSON.stringify(state),
    ContentType: 'application/json',
  }));
  return state;
}

/** 0–1 的相對座標。格式不對就拒絕,不要悄悄忽略(座標錯了會點到別的地方)。 */
function parsePoint(v: unknown, name: string): { x: number; y: number } | undefined {
  if (v === undefined || v === null) return undefined;
  const p = v as Record<string, unknown>;
  const x = Number(p['x']);
  const y = Number(p['y']);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    throw new TakeoverValidationError(`${name} 需為 {x,y},介於 0 到 1`);
  }
  return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
}

function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

/** 驗證一筆手動操作。回可直接落檔的形狀(不含 id / 時間)。 */
export function validateTakeoverAction(body: unknown): Omit<TakeoverAction, 'id' | 'createdAt' | 'createdBy'> {
  const b = (body ?? {}) as Record<string, unknown>;
  const kind = String(b['kind'] ?? '').toLowerCase() as TakeoverKind;
  if (!(TAKEOVER_KINDS as readonly string[]).includes(kind)) {
    throw new TakeoverValidationError(`kind 必須是 ${TAKEOVER_KINDS.join('/')} 之一`);
  }
  if (kind === 'tap') {
    const point = parsePoint(b['point'], 'point');
    if (!point) throw new TakeoverValidationError('tap 需要 point');
    return { kind, point, ...(b['button'] === 'right' ? { button: 'right' as const } : {}) };
  }
  if (kind === 'doubletap') {
    const point = parsePoint(b['point'], 'point');
    if (!point) throw new TakeoverValidationError('doubletap 需要 point');
    return { kind, point };
  }
  if (kind === 'hold') {
    const point = parsePoint(b['point'], 'point');
    if (!point) throw new TakeoverValidationError('hold 需要 point');
    return { kind, point, holdMs: clampInt(b['holdMs'], 100, 8000, 800) };
  }
  if (kind === 'scroll') {
    const point = parsePoint(b['point'], 'point');
    if (!point) throw new TakeoverValidationError('scroll 需要 point');
    const notches = clampInt(b['notches'], -20, 20, 0);
    if (!notches) throw new TakeoverValidationError('scroll 需要 notches(非 0 的整數,正 = 往下捲)');
    return { kind, point, notches };
  }
  if (kind === 'drag') {
    const point = parsePoint(b['point'], 'point');
    const to = parsePoint(b['to'], 'to');
    if (!point || !to) throw new TakeoverValidationError('drag 需要 point 與 to');
    // path:實際拖過的軌跡(前端抽樣,含起點與終點)。有一個點不合法就整筆拒絕,不要送半條路徑。
    let path: Array<{ x: number; y: number }> | undefined;
    if (Array.isArray(b['path'])) {
      const raw = b['path'] as unknown[];
      if (raw.length > TAKEOVER_PATH_MAX) throw new TakeoverValidationError(`path 最多 ${TAKEOVER_PATH_MAX} 個點`);
      const pts = raw.map((p, i) => parsePoint(p, `path[${i}]`)).filter((p): p is { x: number; y: number } => !!p);
      if (pts.length >= 3) path = pts;
    }
    // 起終點相同只有在「有軌跡」時才合理(畫一圈回到原點);沒軌跡就是沒拖。
    if (point.x === to.x && point.y === to.y && !path) throw new TakeoverValidationError('拖曳的起點與終點不能相同');
    return { kind, point, to, dragMs: clampInt(b['dragMs'], 50, 5000, 600), ...(path ? { path } : {}) };
  }
  if (kind === 'key') {
    const key = String(b['key'] ?? '').trim().slice(0, 20);
    if (!key) throw new TakeoverValidationError('key 不可為空');
    return {
      kind, key,
      repeat: clampInt(b['repeat'], 1, 20, 1),
      ...(b['holdMs'] === undefined || b['holdMs'] === null ? {} : { holdMs: clampInt(b['holdMs'], 10, 8000, 250) }),
    };
  }
  if (kind === 'type') {
    const raw = b['text'];
    if (typeof raw !== 'string' || raw === '') throw new TakeoverValidationError('type 需要 text');
    // secret:密碼欄輸入的。runner 讀到就把這一筆的內容抹掉,錄成測試案例時也不寫內容。
    return { kind, text: raw.slice(0, 500), ...(b['secret'] === true ? { secret: true } : {}) };
  }
  if (kind === 'dom') {
    const domAction = String(b['domAction'] ?? '') as TakeoverDomAction;
    if (!(TAKEOVER_DOM_ACTIONS as readonly string[]).includes(domAction)) {
      throw new TakeoverValidationError(`domAction 必須是 ${TAKEOVER_DOM_ACTIONS.join('/')} 之一`);
    }
    const selector = typeof b['selector'] === 'string' ? b['selector'].trim() : '';
    const n = normalizeSelector(selector);
    if ('error' in n) throw new TakeoverValidationError(`選擇器:${n.error}`);
    if (domAction === 'type') {
      const raw = b['text'];
      if (typeof raw !== 'string' || raw === '') throw new TakeoverValidationError('填入需要 text');
      return { kind, domAction, selector, domSelector: n.selector, text: raw.slice(0, 300), ...(b['secret'] === true ? { secret: true } : {}) };
    }
    return { kind, domAction, selector, domSelector: n.selector };
  }
  return { kind }; // back
}

/** 寫一筆手動操作。id 是時間可排序的,runner 用 StartAfter 依序讀。 */
export async function writeTakeoverAction(
  s3: S3Client, bucket: string, tenantId: string, jobId: string,
  action: Omit<TakeoverAction, 'id' | 'createdAt' | 'createdBy'>, by?: string,
): Promise<TakeoverAction> {
  const doc: TakeoverAction = {
    id: newCommandId(),
    ...action,
    createdAt: new Date().toISOString(),
    ...(by ? { createdBy: by } : {}),
  };
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: `${jobPrefix(tenantId, jobId)}/takeover/${doc.id}.json`,
    Body: JSON.stringify(doc),
    ContentType: 'application/json',
    IfNoneMatch: '*',
  }));
  return doc;
}

export interface TakeoverScriptAction {
  seq: number;
  kind: string;
  screen?: string;
  url?: string;
  point?: { x: number; y: number };
  to?: { x: number; y: number };
  dragMs?: number;
  path?: Array<{ x: number; y: number }>;
  button?: 'right';
  notches?: number;
  key?: string;
  repeat?: number;
  holdMs?: number;
  text?: string;
  /** 輸入了機密文字(內容沒有記錄)。 */
  secret?: boolean;
  /** kind 'dom':動作、選擇器、讀取到的值(check)。 */
  domAction?: string;
  selector?: string;
  read?: string;
  /** 讀到的是欄位值(value)還是文字(text)。 */
  readFrom?: 'value' | 'text';
  at?: string;
  ok?: boolean;
}

export interface TakeoverScript {
  jobId: string;
  startUrl?: string;
  platform?: string;
  actions: TakeoverScriptAction[];
  generatedAt?: string;
}

/** 讀 runner 寫的手動操作序列(供「轉成測試腳本」)。沒有回 null。 */
export async function readTakeoverScript(
  s3: S3Client, bucket: string, tenantId: string, jobId: string,
): Promise<TakeoverScript | null> {
  return readJson<TakeoverScript>(s3, bucket, `${jobPrefix(tenantId, jobId)}/takeover-script.json`);
}

/**
 * 操作序列 → 測試案例 YAML(【AI 學習 B】)。
 *
 * 刻意產生「人看得懂、可編輯」的 YAML,而不是一串座標:座標會因版面改動而失效,
 * 所以同時寫出畫面名與操作語意,讓測試人員能把它改成以元件描述為主的腳本。
 * 打字內容若是 ${key} 佔位符會原樣保留 —— 絕不把憑證真值寫進案例。
 */
export function takeoverScriptToYaml(script: TakeoverScript, name: string): string {
  const esc = (s: string) => String(s).replace(/"/g, '\\"');
  const lines: string[] = [];
  lines.push(`name: "${esc(name)}"`);
  if (script.startUrl) lines.push(`url: "${esc(script.startUrl)}"`);
  lines.push('task: |');
  lines.push('  依下列步驟操作(由測試人員實機示範錄製):');
  let n = 1;
  for (const a of script.actions) {
    const where = a.screen ? `在「${a.screen}」` : '';
    const at = (p: { x: number; y: number }) => `(${pct(p.x)}, ${pct(p.y)})`;
    const sec = (ms: number) => `${Math.round(ms / 100) / 10} 秒`;
    if (a.kind === 'tap' && a.point) {
      lines.push(`  ${n++}. ${where}${a.button === 'right' ? '右鍵點擊' : '點擊'}畫面位置 ${at(a.point)}`);
    } else if (a.kind === 'doubletap' && a.point) {
      lines.push(`  ${n++}. ${where}雙擊畫面位置 ${at(a.point)}`);
    } else if (a.kind === 'hold' && a.point) {
      lines.push(`  ${n++}. ${where}長按畫面位置 ${at(a.point)} ${sec(a.holdMs ?? 800)}`);
    } else if (a.kind === 'scroll' && a.point && a.notches) {
      lines.push(`  ${n++}. ${where}在 ${at(a.point)} 用滾輪往${a.notches > 0 ? '下' : '上'}捲 ${Math.abs(a.notches)} 格`);
    } else if (a.kind === 'drag' && a.point && a.to) {
      // 軌跡只寫幾個代表點(最多 4 個),一整串座標人看不懂也改不動。
      const mid = a.path && a.path.length > 2 ? a.path.slice(1, -1) : [];
      const pick = mid.length <= 4 ? mid : [1, 2, 3, 4].map((k) => mid[Math.floor((k * mid.length) / 5)]!);
      const via = pick.length ? `,沿途經過 ${pick.map(at).join(' → ')}` : '';
      lines.push(`  ${n++}. ${where}從 ${at(a.point)} 拖曳到 ${at(a.to)}${via}${pick.length ? `(${sec(a.dragMs ?? 600)})` : ''}`);
    } else if (a.kind === 'key' && a.key) {
      lines.push(`  ${n++}. ${where}${a.holdMs && a.holdMs >= 300 ? `按住按鍵 ${a.key} ${sec(a.holdMs)}` : `按下按鍵 ${a.key}`}${a.repeat && a.repeat > 1 ? ` ${a.repeat} 次` : ''}`);
    } else if (a.kind === 'type' && a.secret) {
      // 密碼沒有被記錄:提示改用 App 憑證的佔位符(真值只在送到裝置那一刻替換)。
      lines.push(`  ${n++}. ${where}輸入密碼 \${password}(錄製時沒有記錄內容;請在 App 憑證設定 password)`);
    } else if (a.kind === 'type' && a.text) {
      lines.push(`  ${n++}. ${where}輸入「${esc(a.text)}」`);
    } else if (a.kind === 'back') {
      lines.push(`  ${n++}. ${where}返回上一頁`);
    }
  }
  if (n === 1 && !script.actions.some((a) => a.kind === 'dom')) lines.push('  (沒有錄到任何操作)');
  else if (n === 1) lines.push('  依 dom: 的準備動作完成後,檢查畫面是否正常');
  // 依選擇器操作的步驟 → dom:(runner 照選擇器直接做,不經 AI)。觸發時機取當時網址的路徑。
  const domEsc = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const domLines = script.actions.filter((a) => a.kind === 'dom' && a.selector && a.ok !== false).map((a) => {
    const sel = /\s/.test(a.selector!) ? `"${domEsc(a.selector!)}"` : a.selector!;
    // 只有 http(s) 網址的路徑有意義(data: / about: 的「路徑」是整段內容);太長的路徑也不用,否則案例存不進去。
    let path = '';
    try {
      const u = a.url ? new URL(a.url) : null;
      path = u && /^https?:$/.test(u.protocol) ? u.pathname : '';
    } catch { path = ''; }
    const when = path && path !== '/' && path.length <= 200 && !/\s/.test(path) ? `url:${path}` : 'start';
    if (a.domAction === 'click') return `  - ${when} click ${sel}`;
    if (a.domAction === 'type') return a.secret ? `  - ${when} type ${sel} "\${password}"` : `  - ${when} type ${sel} "${domEsc(a.text ?? '')}"`;
    return a.read !== undefined && a.read !== '' && a.read.length <= 120 ? `  - ${when} ${a.readFrom === 'value' ? 'value' : 'text'} ${sel} = "${domEsc(a.read)}"` : `  - ${when} exists ${sel}`;
  });
  if (domLines.length) {
    lines.push('# 依選擇器操作的步驟:觸發時機(start / url:路徑)由錄製當下的網址推得,請確認是否符合你要的時機。');
    lines.push('dom:');
    lines.push(...domLines);
  }
  lines.push('');
  lines.push('# 這份腳本是從「接管模式」的實機操作錄下來的。座標是畫面百分比,版面改動後可能失效;');
  lines.push('# 建議把步驟改寫成以元件描述為主(例如「點擊『登入』按鈕」),會更耐改版。');
  return `${lines.join('\n')}\n`;
}

function pct(v: number): string {
  return `${Math.round(v * 1000) / 10}%`;
}
