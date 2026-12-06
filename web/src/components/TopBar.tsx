import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider.tsx';
import { InfoIcon, type InfoIconName } from './tasks/InfoIcon.tsx';
import { BrandMark, ThemeGlyph } from './BrandMark.tsx';
import { useI18n } from '../i18n/I18nProvider.tsx';
import { useTheme } from '../theme/ThemeProvider.tsx';
import { LanguageSelect } from './LanguageSelect.tsx';
import './TopBar.css';

/** 導覽項的 icon:一眼認得出是哪一區(文字仍在,icon 只是輔助)。 */
const NAV_ICON: Record<string, InfoIconName> = {
  '/guide': 'book',
  '/apps': 'gamepad',
  '/knowledge': 'db',
  '/cost': 'coin',
  '/members': 'user',
  '/model-admin': 'cpu',
  '/system': 'tool',
};

const BASE_NAV_KEYS = [
  { key: 'nav.guide' as const, path: '/guide' },
  { key: 'nav.apps' as const, path: '/apps' },
  // 測試案例 / 測試任務 / 測試報告 / 記憶地圖 不放在導覽列 —— 它們都綁在某個應用上,
  // 入口是「應用管理 → 進入工作區」的分頁。路由仍然有效(#/cases 等),
  // 只是不佔用上方版面。裝置管理已併入費用分析(執行中的資源)。
  { key: 'nav.knowledge' as const, path: '/knowledge' },
];

/** 租戶管理員以上:自己租戶的費用與成員。 */
const TENANT_ADMIN_NAV_KEYS = [
  { key: 'nav.cost' as const, path: '/cost' },
  { key: 'nav.members' as const, path: '/members' },
];

/** 平台管理員:模型與系統。 */
const PLATFORM_ADMIN_NAV_KEYS = [
  { key: 'nav.modelAdmin' as const, path: '/model-admin' },
  { key: 'nav.system' as const, path: '/system' },
];

export function TopBar() {
  const { t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { email, tenantId, isAdmin, isTenantAdmin, logout } = useAuth();
  // 選單依角色顯示(真正授權在後端 requireTenantAdmin / requireAdmin)。
  const navKeys = [
    ...BASE_NAV_KEYS,
    ...(isTenantAdmin ? TENANT_ADMIN_NAV_KEYS : []),
    ...(isAdmin ? PLATFORM_ADMIN_NAV_KEYS : []),
  ];
  const [menuOpen, setMenuOpen] = useState(false);
  // 目前所在的區域(/apps/xxx、/tasks/xxx 也算「應用管理」:任務與報告都掛在應用底下)。
  const { pathname } = useLocation();
  const section = /^\/(apps|tasks|reports|cases|memory)(\/|$)/.test(pathname) ? '/apps' : `/${pathname.split('/')[1] ?? ''}`;

  // 視窗放大回桌面寬度時自動關閉行動選單,避免狀態殘留。
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 721px)');
    const onChange = () => {
      if (mq.matches) setMenuOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return (
    <header className="topbar" role="banner">
      <div className="topbar__row">
        <a className="topbar__brand" href="#/guide">
          <BrandMark className="topbar__logo" />
          <span className="topbar__name">{t('app.name')}</span>
        </a>

        {/* 桌面導覽 */}
        <nav className="topbar__nav" aria-label={t('app.name')}>
          {navKeys.map((item) => (
            <a
              key={item.path}
              className={`topbar__nav-link${section === item.path ? ' topbar__nav-link--active' : ''}`}
              href={`#${item.path}`}
              {...(section === item.path ? { 'aria-current': 'page' as const } : {})}
            >
              {NAV_ICON[item.path] && <InfoIcon name={NAV_ICON[item.path]!} size={15} />}
              <span>{t(item.key)}</span>
            </a>
          ))}
        </nav>

        <div className="topbar__actions">
          <LanguageSelect className="topbar__lang" />

          <button
            type="button"
            className="topbar__theme"
            onClick={toggleTheme}
            aria-label={t('theme.toggle')}
            title={theme === 'dark' ? t('theme.light') : t('theme.dark')}
          >
            <ThemeGlyph theme={theme} />
          </button>

          <div className="topbar__user">
            {(email || tenantId) && (
              <span className="topbar__user-info" title={email ?? undefined}>
                {email && <span className="topbar__email">{email}</span>}
                {tenantId && (
                  <span className="topbar__tenant">
                    {t('auth.tenant')}: {tenantId}
                  </span>
                )}
              </span>
            )}
            <button
              type="button"
              className="topbar__logout"
              onClick={logout}
            >
              {t('auth.logout')}
            </button>
          </div>

          {/* 行動漢堡鈕:僅窄螢幕顯示(CSS 控制) */}
          <button
            type="button"
            className="topbar__menu-btn"
            aria-label={t('nav.menu')}
            aria-expanded={menuOpen}
            aria-controls="mobile-nav"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span aria-hidden="true">{menuOpen ? '✕' : '☰'}</span>
          </button>
        </div>
      </div>

      {/* 行動展開導覽:僅窄螢幕 + 開啟時顯示 */}
      {menuOpen && (
        <nav
          id="mobile-nav"
          className="topbar__mobile-nav"
          aria-label={t('nav.menu')}
        >
          {navKeys.map((item) => (
            <a
              key={item.path}
              className={`topbar__mobile-link${section === item.path ? ' topbar__mobile-link--active' : ''}`}
              href={`#${item.path}`}
              onClick={() => setMenuOpen(false)}
            >
              {NAV_ICON[item.path] && <InfoIcon name={NAV_ICON[item.path]!} size={16} />}
              <span>{t(item.key)}</span>
            </a>
          ))}
        </nav>
      )}
    </header>
  );
}
