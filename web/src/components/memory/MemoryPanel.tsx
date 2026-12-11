import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GraphEditOp, Positions } from '../ScreenGraph.tsx';
import type { MemoryRoute } from './RoutesPanel.tsx';
import { distinctAliases } from './graphView.ts';
import { useNavigate } from 'react-router-dom';
import { apiGet, apiPost } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { reportLang, type RLang } from '../report/reportText.ts';
import {
  DeletedPanel,
  HintsPanel,
  mt,
  useMemoryHints,
  type DeletedInfo,
} from './MemoryEditor.tsx';
import { ScreenStudio } from './ScreenStudio.tsx';
import MemoryTransfer from './MemoryTransfer.tsx';
import type { SceneState } from './SceneStates.tsx';
import type { MemOp, MemVariant, OpEdit, SelfOp } from './memoryScript.ts';
import { listSep, pick5 } from '../../i18n/locale5.ts';
import './ScreenStudio.css';
import './MemoryTransfer.css';

const ScreenGraph = lazy(() =>
  import('../ScreenGraph.tsx').then((m) => ({ default: m.ScreenGraph })),
);

export interface MemPage {
  id: string;
  name: string;
  visitCount: number;
  screenshotRef: string;
  knownControlLabels?: string[];
  /** AI 對同一畫面用過的各種命名(已合併成同一節點)。 */
  aliases?: Record<string, number>;
  module?: string;
  transient?: boolean;
  /** 使用者在記憶地圖改過名(autoName = AI 原始命名)。 */
  renamed?: boolean;
  autoName?: string;
  /** 第一次在測試中出現的時間(記憶地圖依此由左到右排)。 */
  firstSeenAt?: string;
  /** 畫面指紋(匯出 Appium 腳本時用來確認在對的畫面)。 */
  pHash?: string;
  pHashes?: string[];
  /** 同一畫面上的操作(例如 SPIN)。 */
  selfOps?: SelfOp[];
  /** 場景主鍵(schema 3)。 */
  scene?: string;
  /** 這個場景上出現過的狀態(彈窗 / 中獎結算 / 教學 / 載入)。 */
  states?: SceneState[];
  /** 截圖改用這個檔名。 */
  shotId?: string;
  /** 場景疊裡的每一張畫面(各自的截圖與點擊位置)。 */
  variants?: MemVariant[];
}
export interface MemEdge {
  fromPageId: string;
  toPageId: string;
  trigger?: { kind?: string; label?: string; target?: string };
  hitCount: number;
  missCount: number;
  /** 使用者在關係圖手動標註的路徑。 */
  manual?: boolean;
  /** 最近一次造成這個轉場的操作(記憶腳本,座標 0~1)。 */
  op?: MemOp;
}
export interface MemOverview {
  structure: {
    pages: Record<string, MemPage>;
    edges: MemEdge[];
    rootPageId?: string | null;
    appName?: string;
    lastUpdatedAt: string | null;
  };
  stats: { pages: number; edges: number; controls: number; totalRuns: number; states?: number };
  edits?: {
    renames?: Record<string, string>;
    deletedPages?: string[];
    deletedEdges?: string[];
    positions?: Positions;
    addedEdges?: MemEdge[];
    merges?: Record<string, string>;
    routes?: MemoryRoute[];
    /** 使用者對記憶操作的修正 / 確認 / 停用。 */
    opEdits?: Record<string, OpEdit>;
  };
  deleted?: DeletedInfo;
}

interface ScenarioStep { screen: string; action: string | null }
export interface ScenarioTemplate {
  id: string;
  title: string;
  targetScreen: string;
  steps: ScenarioStep[];
  task: string;
  yaml: string;
}

type ViewMode = 'grid' | 'graph';

const L = {
  mapTitle: ['畫面關係圖', 'Screen map', '画面关系图', '画面関係図', '화면 관계도'],
  pickHint: ['👆 點上面任一個畫面,這裡會打開它的腳本、操作位置與說明。', '👆 Click any screen above to open its script, action positions and details here.', '👆 点上面任一个画面,这里会打开它的脚本、操作位置与说明。', '👆 上のいずれかの画面をクリックすると、ここにそのスクリプト、操作位置、説明が開きます。', '👆 위의 화면을 아무거나 클릭하면 여기에 해당 스크립트, 동작 위치, 설명이 열립니다.'],
  more: ['其他記憶設定(應用記憶、場景範本、已刪除)', 'More memory settings (app memory, scenario templates, deleted)', '其他记忆设置(应用记忆、场景范本、已删除)', 'その他のメモリ設定(アプリメモリ、シナリオテンプレート、削除済み)', '기타 기억 설정(앱 메모리, 시나리오 템플릿, 삭제됨)'],
  statStates: ['種彈窗/狀態', 'popups/states', '种弹窗/状态', '種のポップアップ/状態', '종 팝업/상태'],
  sceneHint: ['圖上每張卡片是一個遊戲場景(玩家所在的地方);彈窗、中獎動畫、教學、載入記在場景底下,點卡片後在「彈窗 / 狀態」分頁查看。', 'Each card is a game scene (where the player is); popups, win animations, tutorials and loading are kept under the scene — open a card and see the "Popups / states" tab.', '图上每张卡片是一个游戏场景(玩家所在的地方);弹窗、中奖动画、教学、加载记在场景底下,点卡片后在「弹窗 / 状态」分页查看。', '各カードはゲームのシーン(プレイヤーのいる場所)です。ポップアップ・当選演出・チュートリアル・読み込みはシーンの下に記録され、カードを開いて「ポップアップ / 状態」タブで確認できます。', '각 카드는 게임 장면(플레이어가 있는 곳)입니다. 팝업, 당첨 연출, 튜토리얼, 로딩은 장면 아래에 기록되며 카드를 열어 "팝업 / 상태" 탭에서 볼 수 있습니다.'],
} as const;
const lt = (k: keyof typeof L, lang: RLang) => pick5(L[k], lang);

/**
 * MemoryPanel —— 記憶地圖本體。
 *
 * 版面(由上到下):
 *   1. 畫面關係圖(或畫面清單)+ 統計
 *   2. 點了某個畫面 → 下方展開「畫面工作區」(ScreenStudio):大張截圖 + 腳本 / 操作編修 / Appium 程式碼 / 說明
 *   3. 其他記憶設定(應用記憶、場景範本、已刪除)收在最下面
 *
 * 「記憶地圖」頁與「應用工作區」的記憶分頁共用同一份實作,appId 由外層傳入。
 */
export default function MemoryPanel({
  appId,
  onCleared,
  onImported: onImportedOuter,
}: {
  appId: string;
  /** 清空記憶後通知外層(例如工作區要更新統計)。 */
  onCleared?: () => void;
  /** 匯入記憶後通知外層(統計要重新讀,不是歸零)。 */
  onImported?: () => void;
}) {
  const { t, locale } = useI18n();
  const lang = reportLang(locale);
  const navigate = useNavigate();
  const hintsApi = useMemoryHints(appId);

  const [overview, setOverview] = useState<MemOverview | null>(null);
  const [shots, setShots] = useState<Record<string, string>>({});
  const [view, setView] = useState<ViewMode>('graph');
  const [loading, setLoading] = useState(false);
  const [templates, setTemplates] = useState<ScenarioTemplate[]>([]);
  const [openPageId, setOpenPageId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const mapRef = useRef<HTMLElement>(null);
  const studioRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpenPageId(null);
  }, [appId]);

  useEffect(() => {
    if (!appId) return;
    // 由記憶地圖可達路徑生成的場景範本;無地圖則回空。
    apiGet<{ items: ScenarioTemplate[] }>(`/memory/templates?app=${encodeURIComponent(appId)}`)
      .then((r) => setTemplates(r.items ?? []))
      .catch(() => setTemplates([]));
  }, [appId]);

  // quiet = 編修後重抓:不顯示骨架、不重抓已有的截圖(避免畫面閃爍)。
  const loadOverview = useCallback((quiet = false) => {
    if (!appId) return;
    if (!quiet) {
      setLoading(true);
      setShots({});
    }
    apiGet<MemOverview>(`/memory?app=${encodeURIComponent(appId)}`)
      .then(async (o) => {
        setOverview(o);
        if (quiet) return;
        const pages = Object.values(o.structure.pages);
        const entries = await Promise.all(
          pages.map(async (p) => {
            try {
              const { url } = await apiGet<{ url: string }>(
                `/memory/screenshot?app=${encodeURIComponent(appId)}&page=${encodeURIComponent(p.shotId ?? p.id)}`,
              );
              return [p.id, url] as const;
            } catch {
              return [p.id, ''] as const;
            }
          }),
        );
        setShots(Object.fromEntries(entries.filter(([, u]) => u)));
      })
      .catch(() => { if (!quiet) setOverview(null); })
      .finally(() => { if (!quiet) setLoading(false); });
  }, [appId]);
  const refreshQuiet = useCallback(() => loadOverview(true), [loadOverview]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  function useTemplate(tpl: ScenarioTemplate) {
    if (!appId) return;
    // 帶著範本 YAML 與 app 跳到測試案例頁,開啟「範本感知 AI 編修」流程。
    // 用 base64 編碼避免 hash router 對特殊字元/換行的處理問題。
    const enc = btoa(encodeURIComponent(tpl.yaml));
    navigate(`/cases?tpl=${enc}&app=${encodeURIComponent(appId)}&name=${encodeURIComponent(tpl.title)}`);
  }

  // 清空記憶:把此 App(雲端)累積的記憶地圖清掉,讓 agent 重新學習(避免被舊/錯的記憶「弄笨」)。
  async function onClearMemory() {
    if (!appId) return;
    if (!window.confirm(t('memory.clearConfirm'))) return;
    setClearing(true);
    try {
      await apiPost('/memory/clear', { app: appId, locality: 'cloud' });
      setOpenPageId(null);
      loadOverview();
      setTemplates([]);
      onCleared?.();
    } catch {
      /* 忽略;失敗時保留現況 */
    } finally {
      setClearing(false);
    }
  }

  // 匯入記憶後重新載入地圖與範本,並讓外層重新讀統計。
  const onImported = useCallback(() => {
    loadOverview();
    apiGet<{ items: ScenarioTemplate[] }>(`/memory/templates?app=${encodeURIComponent(appId)}`)
      .then((r) => setTemplates(r.items ?? []))
      .catch(() => setTemplates([]));
    onImportedOuter?.();
  }, [appId, loadOverview, onImportedOuter]);

  const pages = useMemo(() => (overview ? Object.values(overview.structure.pages) : []), [overview]);
  // 穩定參考:關係圖以這些陣列重算排版,父層其他狀態變動時不該把拖曳中的圖重置。
  const pagesWithShots = useMemo(
    () => pages.map((p) => ({ ...p, screenshotUrl: shots[p.id] })).sort((a, b) => b.visitCount - a.visitCount),
    [pages, shots],
  );
  const edges = useMemo(() => overview?.structure.edges ?? [], [overview]);
  const pageMap = useMemo(() => overview?.structure.pages ?? {}, [overview]);
  const opEdits = useMemo(() => overview?.edits?.opEdits ?? {}, [overview]);
  const onGraphEdit = useCallback(async (op: GraphEditOp) => {
    await apiPost('/memory/edit', { app: appId, ...op });
    loadOverview(true);
  }, [appId, loadOverview]);
  const maxVisits = Math.max(1, ...pages.map((p) => p.visitCount));
  const stats = overview?.stats;
  const pageOptions = [...pages]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, name: p.name }));
  const hintCount = (p: MemPage) => {
    const names = new Set([p.name, p.autoName, ...Object.keys(p.aliases ?? {})].filter(Boolean));
    return hintsApi.hints.filter(
      (h) => h.enabled && (h.pageId === p.id || (!h.pageId && h.screen && names.has(h.screen))),
    ).length;
  };

  // 點畫面 → 打開下方工作區並捲過去;被刪掉的畫面自動關閉。
  const openPage = useCallback((id: string) => {
    setOpenPageId(id);
    requestAnimationFrame(() => studioRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, []);
  const openExists = openPageId ? Boolean(pageMap[openPageId]) : false;
  useEffect(() => {
    if (openPageId && overview && !openExists) setOpenPageId(null);
  }, [openPageId, overview, openExists]);

  return (
    <div className="memory memory--v2">
      {/* 匯出 / 匯入固定在最上面:不隨載入 / 空狀態切換而卸載,匯入完成的訊息才不會在地圖重新載入時消失。 */}
      {appId && <MemoryTransfer appId={appId} lang={lang} onImported={onImported} />}
      {loading ? (
        <div className="listpage__skeleton" aria-hidden="true"><div className="listpage__skeleton-row" /></div>
      ) : pages.length === 0 ? (
        <div className="listpage__empty"><p>{t('page.memory.empty')}</p></div>
      ) : (
        <>
          {/* 1. 關係圖(最上面) */}
          <section ref={mapRef} className="memmap" aria-labelledby="memmap-title">
            <div className="memmap__head">
              <h2 id="memmap-title" className="memmap__title">{lt('mapTitle', lang)}</h2>
              {stats && (
                <span className="memmap__stats">
                  <span><b>{stats.pages}</b> {t('memory.statPages')}</span>
                  <span><b>{stats.edges}</b> {t('memory.statEdges')}</span>
                  <span><b>{stats.controls}</b> {t('memory.statControls')}</span>
                  <span><b>{stats.totalRuns}</b> {t('memory.statRuns')}</span>
                  {typeof stats.states === 'number' && <span><b>{stats.states}</b> {lt('statStates', lang)}</span>}
                </span>
              )}
              <span className="memmap__spacer" />
              <div className="memory__tabs" role="tablist">
                <button type="button" role="tab" aria-selected={view === 'graph'}
                  className={`memory__tab ${view === 'graph' ? 'memory__tab--active' : ''}`}
                  onClick={() => setView('graph')}>{t('memory.tabGraph')}</button>
                <button type="button" role="tab" aria-selected={view === 'grid'}
                  className={`memory__tab ${view === 'grid' ? 'memory__tab--active' : ''}`}
                  onClick={() => setView('grid')}>{t('memory.tabGrid')}</button>
              </div>
              <button
                type="button"
                className="memory__clear-btn"
                onClick={onClearMemory}
                disabled={clearing}
                title={t('memory.clearHint')}
              >
                {clearing ? t('memory.clearing') : t('memory.clear')}
              </button>
            </div>

            {pages.some((p) => p.scene || p.states) && <p className="memmap__pick">{lt('sceneHint', lang)}</p>}
            {view === 'graph' ? (
              <Suspense fallback={<div className="listpage__skeleton" aria-hidden="true"><div className="listpage__skeleton-row" /></div>}>
                <ScreenGraph
                  pages={pagesWithShots}
                  edges={edges}
                  rootPageId={overview?.structure.rootPageId ?? null}
                  {...(overview?.edits?.positions ? { positions: overview.edits.positions } : {})}
                  {...(appId ? { onEdit: onGraphEdit, onOpenPage: openPage } : {})}
                  {...(overview?.edits?.routes ? { routes: overview.edits.routes } : {})}
                  {...(openPageId ? { focusedPageId: openPageId } : {})}
                />
              </Suspense>
            ) : (
              <div className="memory__grid">
                {pagesWithShots.map((p) => {
                  const nHints = hintCount(p);
                  const aliasNames = distinctAliases(p);
                  return (
                    <figure key={p.id} className={`memory__card${openPageId === p.id ? ' is-selected' : ''}`}>
                      <button
                        type="button"
                        className="memory__card-btn"
                        onClick={() => openPage(p.id)}
                        aria-pressed={openPageId === p.id}
                        aria-label={`${mt('edit', lang)}: ${p.name}`}
                      >
                        <div
                          className="memory__card-heat"
                          style={{ width: `${Math.max(8, (p.visitCount / maxVisits) * 100)}%` }}
                        />
                        <div className="memory__card-thumb">
                          {p.screenshotUrl
                            ? <img src={p.screenshotUrl} alt="" loading="lazy" />
                            : <div className="memory__card-noimg" />}
                        </div>
                        <figcaption>
                          <span className="memory__card-name">{p.name}</span>
                          <span className="memory__card-meta">{p.visitCount} {t('memory.visits')}</span>
                          {aliasNames.length > 0 && (
                            <span className="memory__card-meta" title={Object.keys(p.aliases ?? {}).join(listSep(lang))}>
                              {t('memory.graphAliases')}: {aliasNames.slice(0, 3).join(listSep(lang))}
                            </span>
                          )}
                          {nHints > 0 && <span className="memory__card-tag">💡 {nHints} · {mt('pageNotes', lang)}</span>}
                          {(p.states ?? []).length > 0 && <span className="memory__card-meta">◧ {(p.states ?? []).length} {lt('statStates', lang)}</span>}
                        </figcaption>
                      </button>
                    </figure>
                  );
                })}
              </div>
            )}
          </section>

          {/* 2. 選到的畫面:腳本 / 操作 / Appium 程式碼 / 說明 */}
          <div ref={studioRef} className="memmap__studio-anchor">
            {appId && openPageId && openExists ? (
              <ScreenStudio
                key={openPageId}
                lang={lang}
                appId={appId}
                {...(overview?.structure.appName ? { appName: overview.structure.appName } : {})}
                pageId={openPageId}
                pages={pageMap}
                edges={edges}
                rootPageId={overview?.structure.rootPageId ?? null}
                opEdits={opEdits}
                shots={shots}
                hintsApi={hintsApi}
                onEdited={refreshQuiet}
                onOpenPage={openPage}
                onClose={() => setOpenPageId(null)}
                onBackToMap={() => mapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              />
            ) : (
              <p className="memmap__pick">{lt('pickHint', lang)}</p>
            )}
          </div>
        </>
      )}

      {/* 3. 其他記憶設定 */}
      {appId && (
        <details className="memmap__more" open={pages.length === 0}>
          <summary>{lt('more', lang)}</summary>
          <HintsPanel lang={lang} api={hintsApi} pages={pageOptions} />
          {templates.length > 0 && (
            <section className="memory__templates">
              <div className="memory__templates-head">
                <h2 className="memory__templates-title">{t('memory.templatesTitle')}</h2>
                <span className="memory__templates-hint">{t('memory.templatesHint')}</span>
              </div>
              <ul className="memory__tpl-list">
                {templates.map((tpl) => (
                  <li key={tpl.id} className="memory__tpl-card">
                    <div className="memory__tpl-body">
                      <span className="memory__tpl-title">{tpl.title}</span>
                      <span className="memory__tpl-path">
                        {tpl.steps.map((s) => s.screen).join(' → ')}
                      </span>
                    </div>
                    <button type="button" className="memory__tpl-btn" onClick={() => useTemplate(tpl)}>
                      {t('memory.tplUse')}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {overview?.deleted && (
            <DeletedPanel lang={lang} appId={appId} deleted={overview.deleted} onEdited={refreshQuiet} />
          )}
        </details>
      )}
    </div>
  );
}
