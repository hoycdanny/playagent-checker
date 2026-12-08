/**
 * 案例 YAML 的 `dom:` 區塊 —— 網頁測試直接對 DOM 元件做事(含畫面上看不到的隱藏元件)。
 *
 * 三種用途:
 *   - 準備(click / type):用客戶埋好的測試捷徑設定狀態,例如隱藏的「加金幣」按鈕。
 *   - 檢查(exists / visible / hidden / text / value / attr / count):元件在不在、內容對不對。
 *   - 禁止(forbid):不應該出現在 DOM 裡的元件(例如上線版本不該留著的除錯面板)。
 *
 * 格式(每行一項,跟 assertions: 一樣用清單):
 *
 *   dom:
 *     - start click testid=debug-add-coins
 *     - start type testid=coupon "FREE100"
 *     - url:/lobby click testid=open-shop wait=20
 *     - end text testid=balance = "1,000"
 *     - end attr testid=spin disabled
 *     - end count css=.reel = 5
 *     - forbid testid=admin-panel
 *
 * 為什麼是一行一項的固定格式、而不是讓 AI 去找:隱藏元件不是玩家能碰到的東西,
 * 測試人員寫清楚要哪一個,runner 照寫的做(確定性),結果才能重現。
 *
 * 嚴格比對:選擇器必須剛好對到 1 個元件(count / forbid 除外),對到 0 個或多個都判不通過並寫明原因,不猜。
 * 解析只在 API 做一次(存檔時檢查、送出時快照進 job.json);runner 只做形狀檢查。
 */

export type DomAction = 'click' | 'type' | 'exists' | 'visible' | 'hidden' | 'text' | 'value' | 'attr' | 'count' | 'forbid';
export type DomKind = 'setup' | 'check' | 'forbid';

export interface DomItem {
  /** DOM-01、DOM-02…(依案例中的順序)。 */
  id: string;
  /** 案例原文(報告引用)。 */
  line: string;
  kind: DomKind;
  action: DomAction;
  /** start | end | url:<網址片段> | always(forbid)。 */
  when: string;
  /** 給 Playwright 的選擇器(已正規化:css= / text= / xpath=)。 */
  selector: string;
  /** 案例上寫的選擇器(報告顯示)。 */
  selectorText: string;
  /** type 要輸入的文字(可含 ${key} 憑證佔位符,runner 送出那一刻才替換)。 */
  text?: string;
  /** attr 的屬性名。 */
  attr?: string;
  op?: 'equals' | 'contains';
  expect?: string;
  count?: number;
  waitMs: number;
}

export const DOM_LIMITS = {
  items: 30,
  forbid: 20,
  selector: 300,
  value: 300,
  urlPart: 200,
  waitDefaultS: 10,
  waitMaxS: 60,
} as const;

const SETUP = new Set<DomAction>(['click', 'type']);
const CHECK = new Set<DomAction>(['exists', 'visible', 'hidden', 'text', 'value', 'attr', 'count']);
const ACTIONS = new Set<string>([...SETUP, ...CHECK]);

export interface DomParseResult {
  /** 案例有沒有 dom: 區塊。 */
  present: boolean;
  items: DomItem[];
  /** 「第 N 行:原因」;有任何一筆就不能用。 */
  errors: string[];
}

/** 切 token:支援 "..." / '...'(雙引號內可用 \" 與 \\)。 */
export function tokenize(s: string): { tokens: string[]; quoted: boolean[] } | null {
  const tokens: string[] = [];
  const quoted: boolean[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (i >= s.length) break;
    const c = s[i]!;
    if (c === '"' || c === "'") {
      let out = '';
      i++;
      let closed = false;
      while (i < s.length) {
        const ch = s[i]!;
        if (c === '"' && ch === '\\' && i + 1 < s.length) { out += s[i + 1]!; i += 2; continue; }
        if (ch === c) { closed = true; i++; break; }
        out += ch;
        i++;
      }
      if (!closed) return null;
      tokens.push(out);
      quoted.push(true);
    } else {
      let out = '';
      while (i < s.length && !/\s/.test(s[i]!)) { out += s[i]!; i++; }
      tokens.push(out);
      quoted.push(false);
    }
  }
  return { tokens, quoted };
}

const cssString = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** 案例選擇器 → Playwright 選擇器。沒寫前綴 = CSS。 */
export function normalizeSelector(raw: string): { selector: string } | { error: string } {
  const s = raw.trim();
  if (!s) return { error: '缺少選擇器' };
  if (s.length > DOM_LIMITS.selector) return { error: `選擇器超過 ${DOM_LIMITS.selector} 字` };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) return { error: '選擇器含控制字元' };
  const m = /^(testid|id|css|text|xpath)=(.*)$/s.exec(s);
  if (!m) return { selector: `css=${s}` };
  const kind = m[1]!;
  const v = m[2]!.trim();
  if (!v) return { error: `${kind}= 後面沒有值` };
  switch (kind) {
    case 'testid': return { selector: `css=[data-testid=${cssString(v)}]` };
    case 'id': return { selector: `css=[id=${cssString(v)}]` };
    case 'css': return { selector: `css=${v}` };
    case 'text': return { selector: `text=${v}` };
    default: return { selector: `xpath=${v}` };
  }
}

/** 取 dom: 底下的清單項目(附原始行號)。 */
function blockLines(yaml: string): { present: boolean; lines: Array<{ no: number; text: string }>; errors: string[] } {
  const all = yaml.replace(/\r\n?/g, '\n').split('\n');
  const head = all.findIndex((l) => /^dom:/.test(l));
  if (head < 0) return { present: false, lines: [], errors: [] };
  const rest = all[head]!.replace(/^dom:/, '').replace(/\s+#.*$/, '').trim();
  const errors: string[] = [];
  if (rest && rest !== '[]') errors.push(`第 ${head + 1} 行:dom: 後面要換行,每一項用「- 」開頭寫在下面`);
  const lines: Array<{ no: number; text: string }> = [];
  for (let i = head + 1; i < all.length; i++) {
    const l = all[i]!;
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (!/^\s/.test(l)) break;
    const m = /^\s+-\s+(.*)$/.exec(l);
    if (!m) { errors.push(`第 ${i + 1} 行:每一項要用「- 」開頭`); continue; }
    lines.push({ no: i + 1, text: m[1]!.trim() });
  }
  return { present: true, lines, errors };
}

function parseWhen(t: string): string | null {
  if (t === 'start' || t === 'end') return t;
  const m = /^url:(.+)$/.exec(t);
  if (m && m[1]!.length <= DOM_LIMITS.urlPart) return `url:${m[1]}`;
  return null;
}

/** 解析一行。成功回 DomItem(id 由呼叫端補)。 */
export function parseDomLine(line: string): Omit<DomItem, 'id'> | { error: string } {
  const tk = tokenize(line);
  if (!tk) return { error: '引號沒有成對' };
  const { tokens: all, quoted: allQ } = tk;
  // wait=N(秒)可放在任何位置(引號內的不算)。
  let waitS: number = DOM_LIMITS.waitDefaultS;
  const tokens: string[] = [];
  const quoted: boolean[] = [];
  for (let i = 0; i < all.length; i++) {
    const w = !allQ[i] ? /^wait=(\d+)s?$/.exec(all[i]!) : null;
    if (w) {
      waitS = Number(w[1]);
      if (waitS < 1 || waitS > DOM_LIMITS.waitMaxS) return { error: `wait 要在 1~${DOM_LIMITS.waitMaxS} 秒之間` };
      continue;
    }
    tokens.push(all[i]!);
    quoted.push(allQ[i]!);
  }
  const base = { line: line.slice(0, 300), waitMs: waitS * 1000 };
  if (tokens[0] === 'forbid') {
    if (tokens.length !== 2) return { error: '格式:forbid <選擇器>(選擇器含空白請加引號)' };
    const sel = normalizeSelector(tokens[1]!);
    if ('error' in sel) return sel;
    return { ...base, kind: 'forbid', action: 'forbid', when: 'always', selector: sel.selector, selectorText: tokens[1]! };
  }
  const when = parseWhen(tokens[0] ?? '');
  if (!when) return { error: '第一個字要是 start、end、url:<網址片段> 或 forbid' };
  const action = tokens[1] ?? '';
  if (!ACTIONS.has(action)) return { error: `不認得的動作「${action}」(可用:click、type、exists、visible、hidden、text、value、attr、count)` };
  if (tokens.length < 3) return { error: '缺少選擇器' };
  const sel = normalizeSelector(tokens[2]!);
  if ('error' in sel) return sel;
  const args = tokens.slice(3);
  const argsQ = quoted.slice(3);
  const item = { ...base, kind: SETUP.has(action as DomAction) ? 'setup' as const : 'check' as const, action: action as DomAction, when, selector: sel.selector, selectorText: tokens[2]! };
  const value = (v: string | undefined): string | { error: string } => {
    if (v === undefined) return { error: '缺少預期值' };
    if (v.length > DOM_LIMITS.value) return { error: `預期值超過 ${DOM_LIMITS.value} 字` };
    return v;
  };
  const compare = (a: string[], q: boolean[]): { op: 'equals' | 'contains'; expect: string } | { error: string } => {
    if (a.length !== 2 || q[0] || (a[0] !== '=' && a[0] !== 'contains')) return { error: '格式:= "預期值" 或 contains "預期值"' };
    const v = value(a[1]);
    if (typeof v !== 'string') return v;
    return { op: a[0] === '=' ? 'equals' : 'contains', expect: v };
  };
  switch (action) {
    case 'click': case 'exists': case 'visible': case 'hidden':
      if (args.length) return { error: `${action} 後面只接選擇器(選擇器含空白請加引號)` };
      return item;
    case 'type': {
      if (args.length !== 1) return { error: '格式:type <選擇器> "要輸入的文字"' };
      const v = value(args[0]);
      if (typeof v !== 'string') return v;
      return { ...item, text: v };
    }
    case 'text': case 'value': {
      const c = compare(args, argsQ);
      if ('error' in c) return c;
      return { ...item, ...c };
    }
    case 'attr': {
      const name = args[0];
      if (!name || argsQ[0] || !/^[A-Za-z_:][\w:.-]{0,80}$/.test(name)) return { error: '格式:attr <選擇器> <屬性名> [= "值" | contains "值"]' };
      if (args.length === 1) return { ...item, attr: name };
      const c = compare(args.slice(1), argsQ.slice(1));
      if ('error' in c) return c;
      return { ...item, attr: name, ...c };
    }
    default: {
      // count
      if (args.length !== 2 || args[0] !== '=' || !/^\d{1,4}$/.test(args[1]!)) return { error: '格式:count <選擇器> = 數量' };
      return { ...item, count: Number(args[1]) };
    }
  }
}

export function parseDomSpec(yaml: string): DomParseResult {
  const block = blockLines(yaml ?? '');
  if (!block.present) return { present: false, items: [], errors: [] };
  const errors = [...block.errors];
  const items: DomItem[] = [];
  for (const { no, text } of block.lines) {
    const r = parseDomLine(text);
    if ('error' in r) { errors.push(`第 ${no} 行:${r.error}`); continue; }
    items.push({ id: `DOM-${String(items.length + 1).padStart(2, '0')}`, ...r });
  }
  if (items.length > DOM_LIMITS.items) errors.push(`dom: 最多 ${DOM_LIMITS.items} 項(目前 ${items.length} 項)`);
  const forbids = items.filter((x) => x.kind === 'forbid').length;
  if (forbids > DOM_LIMITS.forbid) errors.push(`forbid 最多 ${DOM_LIMITS.forbid} 項(目前 ${forbids} 項)`);
  return { present: true, items, errors };
}

/**
 * 拿掉 dom: 區塊(其餘原樣)。給「在整份 YAML 找 url:」這類舊解析用 ——
 * dom: 的 `- url:/lobby click …` 不能被當成起始網址。
 */
export function stripDomBlock(yaml: string): string {
  const lines = (yaml ?? '').replace(/\r\n?/g, '\n').split('\n');
  const head = lines.findIndex((l) => /^dom:/.test(l));
  if (head < 0) return yaml ?? '';
  let end = head + 1;
  while (end < lines.length && (lines[end]!.trim() === '' || /^\s/.test(lines[end]!))) end++;
  return [...lines.slice(0, head), ...lines.slice(end)].join('\n');
}

/** 存檔時用:dom: 寫錯就擋下,並列出前幾個錯誤。 */
export function domSpecErrors(yaml: string): string | null {
  const r = parseDomSpec(yaml);
  if (!r.errors.length) return null;
  const head = r.errors.slice(0, 5).join(';');
  return `dom: 區塊有 ${r.errors.length} 個錯誤:${head}${r.errors.length > 5 ? '…' : ''}`;
}
