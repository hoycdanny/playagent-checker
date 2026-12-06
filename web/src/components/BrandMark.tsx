import type { Theme } from '../theme/ThemeProvider.tsx';

/**
 * 品牌標誌:漸層圓角方塊 + 播放三角形(登入頁與頂欄共用,維持登入前後的一致感)。
 * 純裝飾,aria-hidden;旁邊一定有文字品牌名。
 */
export function BrandMark({ className = '', size = 18 }: { className?: string; size?: number }) {
  return (
    <span className={`brandmark ${className}`.trim()} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={size} height={size}><path d="M8 5.5v13l10-6.5z" fill="currentColor" /></svg>
    </span>
  );
}

/** 亮 / 暗切換鈕的圖示:現在是暗 → 顯示太陽(按了變亮);現在是亮 → 顯示月亮。 */
export function ThemeGlyph({ theme, size = 18 }: { theme: Theme; size?: number }) {
  return theme === 'dark' ? (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5z" />
    </svg>
  );
}
