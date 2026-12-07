/**
 * 步驟的鍵盤輸入(回放 / 時間軸 / 執行軌跡顯示「按了什麼鍵」)。
 *
 * runner 在 key 步記 key / repeat / holdMs。舊的任務只記了 action=key 與 target
 * (例如 "enter"、"escape to skip"),從 target 的第一個字盡量認出鍵名。
 */

const NAMES: Record<string, string> = {
  up: '↑', down: '↓', left: '←', right: '→',
  enter: 'Enter', space: 'Space', escape: 'Esc', tab: 'Tab', shift: 'Shift', ctrl: 'Ctrl', alt: 'Alt',
  backspace: 'Backspace', delete: 'Delete', home: 'Home', end: 'End', pageup: 'PgUp', pagedown: 'PgDn',
};
const ALIAS: Record<string, string> = {
  esc: 'escape', return: 'enter', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
  control: 'ctrl', spacebar: 'space', pgup: 'pageup', pgdn: 'pagedown', del: 'delete',
};

/** 任意寫法 → 標準鍵名;認不出回 null。 */
export function normKey(raw: unknown): string | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  const k = ALIAS[s] ?? s;
  if (NAMES[k] || /^[a-z0-9]$/.test(k)) return k;
  return null;
}

/** 鍵帽上的字(Enter / Esc / ← / Z)。 */
export function keyCap(key: string): string {
  return NAMES[key] ?? key.toUpperCase();
}

export interface KeyInput {
  key: string;
  repeat?: number;
  holdMs?: number;
}

/** 這一步按了什麼鍵;不是鍵盤步回 null。 */
export function keyInputOf(s: Record<string, unknown>): KeyInput | null {
  if (s.action !== 'key') return null;
  const direct = normKey(s.key);
  // 舊資料:target 可能是 "enter" 或 "escape to skip" → 取第一個字。
  const legacy = direct ? null : normKey(String(s.target ?? '').split(/[\s,/]+/)[0]);
  const key = direct ?? legacy;
  if (!key) return null;
  const repeat = Number(s.repeat);
  const holdMs = Number(s.holdMs);
  return {
    key,
    ...(Number.isFinite(repeat) && repeat > 1 ? { repeat: Math.round(repeat) } : {}),
    ...(Number.isFinite(holdMs) && holdMs >= 200 ? { holdMs: Math.round(holdMs) } : {}),
  };
}

/** 「Enter ×3」「→ 1.5s」這類短字串(提示框與軌跡用)。 */
export function keyInputText(k: KeyInput): string {
  return `${keyCap(k.key)}${k.repeat ? ` ×${k.repeat}` : ''}${k.holdMs ? ` ${(k.holdMs / 1000).toFixed(1)}s` : ''}`;
}
