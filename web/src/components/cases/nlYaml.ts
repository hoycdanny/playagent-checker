import { pick5, type L5, type Loc5 } from '../../i18n/locale5.ts';
import type { AcceptanceItemDraft } from './acceptanceSpec.ts';

/**
 * 「自然語言」分頁 ⇄ 案例 YAML 的直接轉換(不經 AI)。
 *
 * issue #8:使用者在自然語言分頁改了測試項目,只想直接存,不想先按「用 AI 草擬」。
 * 原本自然語言分頁的內容只存在表單裡,要經過 AI 才會變成 YAML,所以改了存不進去。
 *
 * 對應方式(都是逐字,不改寫):
 *  - 描述 → `task:`(runner 依它的編號步驟逐項執行)。
 *  - 測試項目表 → `items:`(報告逐項判定),並在 `task:` 後面每一列接一行編號步驟,
 *    runner 才會照表裡的步驟做(runner 只讀 task)。讀回來時會把這些自動產生的行從描述拿掉,
 *    來回存不會重複。
 *  - 備註 → `note:`。
 *  - 其他段落(name / app / controls / keys / dom / assertions …)原樣保留。
 */

export interface NlFields {
  description: string;
  items: AcceptanceItemDraft[];
  note: string;
}

const EXPECTED_LABEL: L5 = ['預期', 'Expected', '预期', '期待', '기대'];
const LOCALES: Loc5[] = ['zh-Hant', 'en', 'zh-Hans', 'ja', 'ko'];

/** 多行文字 → 一行一個(去掉「1.」「-」這類開頭編號)。 */
function lines(text: string): string[] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^(?:\d+\s*[.、)\]]|[-•*])\s*/, '').trim())
    .filter(Boolean);
}

/** 測試項目在 task 裡的那一行的內容(不含編號)。 */
export function itemTaskBody(it: AcceptanceItemDraft, index: number, lang: Loc5): string {
  const head = it.purpose.trim() || it.module.trim() || it.category.trim() || `#${index + 1}`;
  const steps = lines(it.steps);
  const expected = lines(it.expected);
  let s = head;
  if (steps.length) s += `: ${steps.join(' → ')}`;
  if (expected.length) s += ` → ${pick5(EXPECTED_LABEL, lang)}: ${expected.join('; ')}`;
  return s.replace(/\s+/g, ' ').trim();
}

const NUMBERED = /^\d+\s*[.、)\]]\s*/;

/** 測試項目是不是空的(沒有任何欄位有內容)。 */
function isEmptyItem(it: AcceptanceItemDraft): boolean {
  return !it.category.trim() && !it.module.trim() && !it.purpose.trim() && !it.steps.trim() && !it.expected.trim() && !it.expectedImage;
}

// ───────────────────────── YAML(只處理案例用到的簡單形式)─────────────────────────

interface Segment { key: string | null; lines: string[] }

/** 依頂層 key 切段(縮排行、空行歸到前一段)。 */
function segments(yaml: string): Segment[] {
  const out: Segment[] = [];
  for (const line of String(yaml ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^([A-Za-z_][\w-]*):/.exec(line);
    if (m) out.push({ key: m[1]!, lines: [line] });
    else if (out.length) out[out.length - 1]!.lines.push(line);
    else out.push({ key: null, lines: [line] });
  }
  return out;
}

function unquote(v: string): string {
  const s = v.trim();
  if (s.startsWith('"')) {
    try { return String(JSON.parse(s)); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

/** 單行純量:安全就直接寫,否則用 JSON 雙引號字串(合法 YAML)。與後端 draft.ts 的 yscalar 相同規則。 */
function yscalar(v: string): string {
  const s = v.replace(/\s*\n\s*/g, ' ').trim();
  const plainSafe =
    s !== '' &&
    !/^[\s\-?:,[\]{}#&*!|>'"%@`~]/.test(s) &&
    !/:\s|\s#|:$/.test(s) &&
    !/^(true|false|null|yes|no|on|off|~|[-+]?\d[\d_.eE+-]*)$/i.test(s);
  return plainSafe ? s : JSON.stringify(s);
}

/** 讀 `key: |` 區塊或 `key: 單行` 的文字。 */
function readBlockText(seg: Segment): string {
  const first = seg.lines[0]!.replace(/^[^:]+:\s*/, '');
  if (!/^[|>][-+]?\s*$/.test(first)) return unquote(first);
  const body = seg.lines.slice(1);
  while (body.length && !body[body.length - 1]!.trim()) body.pop();
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length), Infinity);
  const cut = Number.isFinite(indent) ? indent : 0;
  return body.map((l) => l.slice(cut)).join('\n');
}

function writeBlockText(key: string, text: string): string[] {
  const body = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  if (!body) return [];
  return [`${key}: |`, ...body.split('\n').map((l) => (l.trim() ? `  ${l}` : ''))];
}

/** 讀 `items:` 區塊。 */
function readItems(seg: Segment): AcceptanceItemDraft[] {
  const items: Array<Record<string, string | string[]>> = [];
  let cur: Record<string, string | string[]> | null = null;
  let listKey: string | null = null;
  for (const raw of seg.lines.slice(1)) {
    if (!raw.trim()) continue;
    const start = /^\s{0,4}-\s+([A-Za-z_]\w*):\s*(.*)$/.exec(raw);
    if (start) {
      cur = {};
      items.push(cur);
      listKey = null;
      if (start[2]) cur[start[1]!] = unquote(start[2]);
      else listKey = start[1]!;
      continue;
    }
    if (!cur) continue;
    const kv = /^\s+([A-Za-z_]\w*):\s*(.*)$/.exec(raw);
    if (kv) {
      listKey = null;
      if (kv[2] && !/^[|>]/.test(kv[2])) cur[kv[1]!] = unquote(kv[2]);
      else { listKey = kv[1]!; cur[listKey] = []; }
      continue;
    }
    const li = /^\s+-\s*(.*)$/.exec(raw);
    if (li && listKey) {
      const arr = Array.isArray(cur[listKey]) ? (cur[listKey] as string[]) : [];
      arr.push(unquote(li[1]!));
      cur[listKey] = arr;
      continue;
    }
    // `steps: |` 這種區塊:續行併進去
    if (listKey) {
      const prev = cur[listKey];
      cur[listKey] = Array.isArray(prev) ? [...prev, raw.trim()] : [String(prev ?? ''), raw.trim()].filter(Boolean);
    }
  }
  const text = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join('\n') : String(v ?? ''));
  return items.map((o) => ({
    category: text(o['category']),
    module: text(o['module']) || (text(o['title']) !== text(o['purpose']) ? text(o['title']) : ''),
    purpose: text(o['purpose']),
    steps: text(o['steps']),
    expected: text(o['expected']),
    ...(o['expectedImage'] ? { expectedImage: text(o['expectedImage']) } : {}),
  }));
}

function writeItems(items: AcceptanceItemDraft[]): string[] {
  if (!items.length) return [];
  const out = ['items:'];
  items.forEach((it, i) => {
    const title = it.module.trim() || it.purpose.trim() || `#${i + 1}`;
    out.push(`  - ref: ${yscalar(String(i + 1))}`);
    out.push(`    title: ${yscalar(title)}`);
    if (it.purpose.trim()) out.push(`    purpose: ${yscalar(it.purpose)}`);
    if (it.category.trim()) out.push(`    category: ${yscalar(it.category)}`);
    if (it.module.trim()) out.push(`    module: ${yscalar(it.module)}`);
    const steps = lines(it.steps);
    if (steps.length) {
      out.push('    steps:');
      for (const s of steps) out.push(`      - ${yscalar(s)}`);
    }
    const expected = lines(it.expected).join('; ');
    if (expected) out.push(`    expected: ${yscalar(expected)}`);
    if (it.expectedImage) out.push(`    expectedImage: ${yscalar(it.expectedImage)}`);
  });
  return out;
}

/** 案例 YAML → 自然語言分頁的欄位。 */
export function readNl(yaml: string): NlFields {
  const segs = segments(yaml);
  const items = (() => { const s = segs.find((x) => x.key === 'items'); return s ? readItems(s) : []; })();
  const taskSeg = segs.find((x) => x.key === 'task');
  const noteSeg = segs.find((x) => x.key === 'note');
  // 把「由測試項目自動產生的那幾行」從描述拿掉(任何語系產生的都算),來回存才不會重複。
  const generated = new Set<string>();
  items.forEach((it, i) => { for (const l of LOCALES) generated.add(itemTaskBody(it, i, l)); });
  const isGenerated = (l: string) => NUMBERED.test(l.trim()) && generated.has(l.trim().replace(NUMBERED, ''));
  const taskLines = (taskSeg ? readBlockText(taskSeg) : '').split('\n').filter((l) => !isGenerated(l));
  while (taskLines.length && !taskLines[taskLines.length - 1]!.trim()) taskLines.pop();
  return { description: taskLines.join('\n'), items, note: noteSeg ? readBlockText(noteSeg) : '' };
}

/**
 * 自然語言分頁的欄位 → 寫回案例 YAML(只換 task / items / note,其他段落照原樣與原順序)。
 * yaml 是空的(新案例)時補上 name / app。
 */
export function writeNl(yaml: string, fields: NlFields, lang: Loc5, header?: { name?: string; app?: string }): string {
  const items = fields.items.filter((it) => !isEmptyItem(it));
  const desc = fields.description.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  // 測試項目接在描述的編號步驟後面繼續編號(描述有 1、2 → 測試項目從 3 開始)。
  const offset = desc.split('\n').filter((l) => NUMBERED.test(l.trim())).length;
  const task = [desc, ...items.map((it, i) => `${offset + i + 1}. ${itemTaskBody(it, i, lang)}`)].filter(Boolean).join('\n');
  const blocks: Record<string, string[]> = {
    task: writeBlockText('task', task),
    items: writeItems(items),
    note: writeBlockText('note', fields.note),
  };
  const segs = segments(yaml).filter((s) => !(s.key === null && s.lines.every((l) => !l.trim())));
  const out: string[] = [];
  const written = new Set<string>();
  for (const s of segs) {
    if (s.key && s.key in blocks) {
      if (!written.has(s.key)) { out.push(...blocks[s.key]!); written.add(s.key); }
      continue;
    }
    out.push(...s.lines);
  }
  if (!segs.some((s) => s.key === 'name') && header?.name) out.unshift(`name: ${yscalar(header.name)}`, ...(header.app && !segs.some((s) => s.key === 'app') ? [`app: ${yscalar(header.app)}`] : []));
  else if (!segs.some((s) => s.key === 'app') && header?.app) out.unshift(`app: ${yscalar(header.app)}`);
  // 原本沒有的段落:task 接在 name / app 之後,items / note 放最後。
  if (!written.has('task') && blocks.task!.length) {
    let at = 0;
    for (let i = 0; i < out.length; i++) if (/^(name|app):/.test(out[i]!)) at = i + 1;
    out.splice(at, 0, ...blocks.task!);
  }
  for (const k of ['items', 'note']) if (!written.has(k) && blocks[k]!.length) out.push(...blocks[k]!);
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return `${out.join('\n')}\n`;
}
