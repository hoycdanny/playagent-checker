/**
 * 測試結束後,用 2 秒的即時分段(live/s<epoch ms>.mp4)拼回整場畫面時的時間換算。
 * 沒有整場錄影(模擬器、Web 等不錄聲音的後端)時,時間軸的播放鍵改播這些分段。
 */

export interface ClipSeg {
  name: string;
  /** 段落開始時間(epoch ms,取自檔名)。 */
  t: number;
  url: string;
}

/** 要跳到 t 時,往前多抓這麼久開始列(一段約 2–3 秒,留足夠餘裕找到「包含 t 的那段」)。 */
export const CLIP_LOOKBACK_MS = 10_000;

/** 列出「t 之前一點」之後分段用的游標(後端要 s + 13 位數字 + .mp4)。 */
export function clipCursorBefore(t: number, lookbackMs = CLIP_LOOKBACK_MS): string {
  const ms = Math.max(0, Math.floor(t - lookbackMs));
  return `s${String(Math.min(ms, 9_999_999_999_999)).padStart(13, '0')}.mp4`;
}

/**
 * 時間點 → 第幾段 + 段內秒數。取「開始時間 ≤ t」的最後一段;
 * t 比第一段還早 → 第一段開頭。list 必須依時間排序;空 → null。
 */
export function locateClip(list: readonly ClipSeg[], t: number): { idx: number; offsetSec: number } | null {
  if (list.length === 0) return null;
  let idx = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.t <= t) idx = i;
    else break;
  }
  if (idx < 0) return { idx: 0, offsetSec: 0 };
  return { idx, offsetSec: Math.max(0, (t - list[idx]!.t) / 1000) };
}

/** 合併新抓到的分段(去重、依時間排序)。 */
export function mergeClips(a: readonly ClipSeg[], b: readonly ClipSeg[]): ClipSeg[] {
  const m = new Map<string, ClipSeg>();
  for (const s of a) m.set(s.name, s);
  for (const s of b) m.set(s.name, s);
  return [...m.values()].sort((x, y) => x.t - y.t);
}
