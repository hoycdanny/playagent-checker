import { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth/AuthProvider.tsx';
import { useI18n } from './i18n/I18nProvider.tsx';
import { TopBar } from './components/TopBar.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import './App.css';

// 路由級 lazy load:各功能頁各自成獨立 chunk,首包只載當前頁(Req 15.2)。
const AppsPage = lazy(() => import('./pages/AppsPage.tsx'));
const AppWorkspacePage = lazy(() => import('./pages/AppWorkspacePage.tsx'));
const CasesPage = lazy(() => import('./pages/CasesPage.tsx'));
const TasksPage = lazy(() => import('./pages/TasksPage.tsx'));
const TaskDetailPage = lazy(() => import('./pages/TaskDetailPage.tsx'));
const LiveViewerPage = lazy(() => import('./pages/LiveViewerPage.tsx'));
const ReportsPage = lazy(() => import('./pages/ReportsPage.tsx'));
const ReportViewPage = lazy(() => import('./pages/ReportViewPage.tsx'));
const MemoryPage = lazy(() => import('./pages/MemoryPage.tsx'));
const KnowledgePage = lazy(() => import('./pages/KnowledgePage.tsx'));
const CostPage = lazy(() => import('./pages/CostPage.tsx'));
const MembersPage = lazy(() => import('./pages/MembersPage.tsx'));
const SystemUpdatePage = lazy(() => import('./pages/SystemUpdatePage.tsx'));
const ModelAdminPage = lazy(() => import('./pages/ModelAdminPage.tsx'));
const GuidePage = lazy(() => import('./pages/GuidePage.tsx'));

/**
 * App —— 路由守衛:未登入顯示登入頁,登入後顯示 shell + 各功能頁路由。
 */
export function App() {
  const { isAuthenticated } = useAuth();

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  return (
    <HashRouter>
      <Shell />
    </HashRouter>
  );
}

/** 一般頁面有導覽列;彈出式即時畫面(#/live/:jobId)只顯示畫面本身。 */
function Shell() {
  const location = useLocation();
  const { t } = useI18n();
  if (location.pathname.startsWith('/live/')) {
    return (
      <Suspense fallback={null}>
        <ErrorBoundary label={t('boundary.live')}>
          <Routes>
            <Route path="/live/:jobId" element={<LiveViewerPage />} />
          </Routes>
        </ErrorBoundary>
      </Suspense>
    );
  }
  return (
    <div className="app-shell">
      <TopBar />
      <main className="app-shell__content" role="main">
        <Suspense fallback={<div className="app-shell__loading" aria-hidden="true" />}>
          <AppRoutes />
        </Suspense>
      </main>
    </div>
  );
}

/**
 * 路由集合,外層包 Error Boundary 防止任一頁面渲染期例外讓整個 App 空白(main.tsx 的
 * 渲染樹原本完全沒有防護)。用 location.pathname 當 key 讓邊界在路由切換時重新 mount,
 * 這樣從壞掉的頁面導到別處時,錯誤狀態不會卡住下一個頁面。
 */
function AppRoutes() {
  const location = useLocation();
  const { t } = useI18n();
  const { isTenantAdmin } = useAuth();
  return (
    <ErrorBoundary key={location.pathname} label={t('boundary.page')}>
      <Routes>
        <Route path="/guide" element={<GuidePage />} />
        <Route path="/apps" element={<AppsPage />} />
        <Route path="/apps/:appId" element={<AppWorkspacePage />} />
        <Route path="/cases" element={<CasesPage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/tasks/:jobId" element={<TaskDetailPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/reports/:jobId" element={<ReportViewPage />} />
        {/* 裝置管理已併入費用分析(執行中的資源);舊連結導過去。 */}
        <Route path="/devices" element={<Navigate to="/cost" replace />} />
        <Route path="/memory" element={<MemoryPage />} />
        <Route path="/knowledge" element={<KnowledgePage />} />
        {/* 費用與成員:租戶管理員以上(後端同樣擋)。一般成員走到這裡就回應用管理。 */}
        <Route path="/cost" element={isTenantAdmin ? <CostPage /> : <Navigate to="/apps" replace />} />
        <Route path="/members" element={isTenantAdmin ? <MembersPage /> : <Navigate to="/apps" replace />} />
        <Route path="/system" element={<SystemUpdatePage />} />
        <Route path="/model-admin" element={<ModelAdminPage />} />
        <Route path="*" element={<Navigate to="/guide" replace />} />
      </Routes>
    </ErrorBoundary>
  );
}
