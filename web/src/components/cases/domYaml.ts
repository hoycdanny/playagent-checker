/**
 * 測試腳本 dom: 區塊的組字工具(案例編輯頁的「DOM 步驟」小幫手用)。
 * 格式與後端 infra/lambda/api/domSpec.ts 一致:每行「時機 動作 選擇器 [參數]」,存檔時後端會再檢查一次。
 */

export type DomWhen = 'start' | 'end' | 'url' | 'forbid';
export type DomBuilderAction = 'click' | 'type' | 'exists' | 'visible' | 'hidden' | 'text' | 'value' | 'attr' | 'count';

export interface DomLineInput {
  when: DomWhen;
  /** when = 'url' 時的網址片段,例如 /lobby。 */
  urlPart?: string;
  action: DomBuilderAction;
  selector: string;
  /** type 的文字、text / value / attr 的預期值、count 的數量。 */
  value?: string;
  /** text / value / attr 用「包含」而不是「等於」。 */
  contains?: boolean;
  /** attr 的屬性名。 */
  attr?: string;
}

/** 需要填值的動作(attr 的值可省略 = 只檢查有沒有這個屬性)。 */
export const DOM_NEEDS_VALUE: ReadonlySet<DomBuilderAction> = new Set(['type', 'text', 'value', 'count']);

const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const token = (s: string) => (/[\s"']/.test(s) ? quote(s) : s);

/** 組一行;欄位不夠回 null(按鈕據此停用)。 */
export function buildDomLine(i: DomLineInput): string | null {
  const sel = i.selector.trim();
  if (!sel) return null;
  if (i.when === 'forbid') return `forbid ${token(sel)}`;
  const when = i.when === 'url' ? (i.urlPart?.trim() && !/\s/.test(i.urlPart.trim()) ? `url:${i.urlPart.trim()}` : null) : i.when;
  if (!when) return null;
  const v = i.value ?? '';
  const op = i.contains ? 'contains' : '=';
  switch (i.action) {
    case 'click': case 'exists': case 'visible': case 'hidden':
      return `${when} ${i.action} ${token(sel)}`;
    case 'type':
      return v ? `${when} type ${token(sel)} ${quote(v)}` : null;
    case 'text': case 'value':
      return v ? `${when} ${i.action} ${token(sel)} ${op} ${quote(v)}` : null;
    case 'attr': {
      const name = (i.attr ?? '').trim();
      if (!/^[A-Za-z_:][\w:.-]{0,80}$/.test(name)) return null;
      return v ? `${when} attr ${token(sel)} ${name} ${op} ${quote(v)}` : `${when} attr ${token(sel)} ${name}`;
    }
    case 'count':
      return /^\d{1,4}$/.test(v.trim()) ? `${when} count ${token(sel)} = ${v.trim()}` : null;
  }
}

/** YAML 有沒有 dom: 區塊。 */
export function hasDomBlock(yaml: string): boolean {
  return /^dom:/m.test(yaml);
}

/** 把一行加到 dom: 區塊最後(沒有區塊就在檔尾建一個)。其他內容原樣保留。 */
export function appendDomLine(yaml: string, line: string): string {
  const lines = yaml.replace(/\r\n?/g, '\n').split('\n');
  const head = lines.findIndex((l) => /^dom:/.test(l));
  if (head < 0) {
    const base = yaml.replace(/\s+$/, '');
    return `${base}${base ? '\n' : ''}dom:\n  - ${line}\n`;
  }
  lines[head] = 'dom:';
  let last = head;
  for (let i = head + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === '') continue;
    if (!/^\s/.test(l)) break;
    last = i;
  }
  lines.splice(last + 1, 0, `  - ${line}`);
  return lines.join('\n');
}

/** 範本(三種用途各一行,附註解);已經有 dom: 時不插入。 */
export function appendDomTemplate(yaml: string, comments: { setup: string; check: string; forbid: string }): string {
  if (hasDomBlock(yaml)) return yaml;
  const base = yaml.replace(/\s+$/, '');
  return `${base}${base ? '\n' : ''}dom:\n  # ${comments.setup}\n  - start click testid=debug-add-coins\n  # ${comments.check}\n  - end text testid=balance = "1000"\n  # ${comments.forbid}\n  - forbid testid=admin-panel\n`;
}
