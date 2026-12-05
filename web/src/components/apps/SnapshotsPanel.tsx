import { Fragment, useCallback, useEffect, useState } from 'react';
import { apiDelete, apiGet } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import type { AppBuild } from './BuildsPanel.tsx';

export interface SnapshotInfo {
  name: string;
  /** 舊 API 沒有這個欄位 → 視為 android。 */
  platform?: 'android' | 'windows';
  artifactVersion: string;
  /** Android 版本;Windows 快照放 OS 版本(例 2022)。 */
  androidVersion: string;
  arch: string;
  display: string;
  sizeBytes: number;
  updatedAt: string;
  /** Windows:檔案數。 */
  files?: number;
  /** Windows:最後一次建立 / 重存這份快照的任務。 */
  jobId?: string;
  createdAt?: string;
}

/** GET /apps/{id}/snapshots?name=… 的內容摘要(見 infra/lambda/api/snapshots.ts)。 */
interface SnapshotDetail {
  jobId?: string;
  createdAt?: string;
  launch?: { exe: string; args: string };
  locations: Array<{ path: string; files: number; bytes: number }>;
  registry: string[];
  largest: Array<{ path: string; bytes: number }>;
  totalBytes: number;
  files: number;
}

/**
 * SnapshotsPanel —— App 的「快照」分頁:per-app 的可測起點。
 *
 * - Android 容器:一份已安裝、而且走過登入／新手教學的 `/data`(engine/emulator/run.sh)。
 * - Windows 主機:安裝程式與啟動器裝出來的檔案 + 登錄檔(agent/windowsSnapshot.mjs)。
 *
 * 這裡讓使用者看得到每一份快照的內容(放在哪裡、多大、還原後啟動什麼、哪一次任務建的)、
 * 知道下一次測試會不會用到它,並且刪得掉。
 *
 * 為什麼要能刪:快照會把「當時的狀態」固定下來。遊戲改版讓舊存檔不相容、帳號被停用、
 * 或者就是想從乾淨狀態重測時,刪掉是唯一的辦法 —— 下一次任務就會走完整安裝流程,
 * 並在符合條件後重新建一份。
 *
 * 綁定的維度(產物版本、OS 版本、架構、解析度)都列出來,因為任一個不符主機就會忽略
 * 這份快照改走完整安裝。使用者看到「有快照卻還是重裝了」時,對照這幾欄才找得出原因。
 */
export default function SnapshotsPanel({
  appId,
  builds,
  platform,
  activeArtifactId,
}: {
  appId: string;
  builds: AppBuild[];
  platform: string;
  /** 使用中的版本(下一次測試會測的那一版)。 */
  activeArtifactId?: string;
}) {
  const { t } = useI18n();
  const supported = platform === 'android' || platform === 'windows';
  const [items, setItems] = useState<SnapshotInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, SnapshotDetail | 'loading' | { error: string }>>({});

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ items: SnapshotInfo[] }>(`/apps/${encodeURIComponent(appId)}/snapshots`);
      setItems(res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setItems([]);
    }
  }, [appId]);

  useEffect(() => {
    if (supported) void load();
  }, [load, supported]);

  async function toggle(s: SnapshotInfo) {
    if (open === s.name) { setOpen(null); return; }
    setOpen(s.name);
    if (details[s.name] && details[s.name] !== 'loading' && !('error' in (details[s.name] as object))) return;
    setDetails((d) => ({ ...d, [s.name]: 'loading' }));
    try {
      const res = await apiGet<{ detail: SnapshotDetail }>(
        `/apps/${encodeURIComponent(appId)}/snapshots?name=${encodeURIComponent(s.name)}`,
      );
      setDetails((d) => ({ ...d, [s.name]: res.detail }));
    } catch (err) {
      setDetails((d) => ({ ...d, [s.name]: { error: err instanceof Error ? err.message : String(err) } }));
    }
  }

  async function onRemove(s: SnapshotInfo) {
    if (!window.confirm(t('workspace.snapDeleteConfirm'))) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiDelete<{ items: SnapshotInfo[] }>(
        `/apps/${encodeURIComponent(appId)}/snapshots?name=${encodeURIComponent(s.name)}`,
      );
      setItems(res.items ?? []);
      if (open === s.name) setOpen(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // 產物 id(art-…)不好讀,有對應的版本就顯示使用者自己取的標籤。
  const labelOf = (artifactVersion: string): string =>
    builds.find((b) => b.artifactId === artifactVersion)?.label ?? artifactVersion;

  if (!supported) {
    return (
      <section className="ws__snaps ws__snaps--tab">
        <p className="ws__muted">{fill(t('snap.unsupported'), { p: platform || '—' })}</p>
      </section>
    );
  }

  const total = (items ?? []).reduce((a, s) => a + (s.sizeBytes || 0), 0);
  const activeHas = !!activeArtifactId && (items ?? []).some((s) => s.artifactVersion === activeArtifactId);

  return (
    <section className="ws__snaps ws__snaps--tab">
      <p className="ws__muted">{t(platform === 'windows' ? 'workspace.snapshotsDescWin' : 'workspace.snapshotsDesc')}</p>

      {error && <p className="listpage__error" role="alert">{error}</p>}

      {items === null ? (
        <p className="ws__muted" role="status">{t('workspace.snapshotsLoading')}</p>
      ) : (
        <>
          <div className="ws__snap-summary">
            <span>{fill(t('snap.summary'), { n: items.length, size: mb(total) })}</span>
            {activeArtifactId && (
              <span className={activeHas ? 'ws__snap-ok' : 'ws__muted'}>
                {fill(t(activeHas ? 'snap.activeHas' : 'snap.activeNone'), { v: labelOf(activeArtifactId) })}
              </span>
            )}
          </div>
          {items.length === 0 ? (
            <div className="listpage__empty"><p>{t('workspace.snapshotsEmpty')}</p></div>
          ) : (
            <ul className="ws__snap-list">
              {items.map((s) => {
                const d = details[s.name];
                return (
                  <li key={s.name} className="ws__snap ws__snap--col">
                    <div className="ws__snap-row">
                      <div className="ws__snap-main">
                        <span className="ws__snap-build">{labelOf(s.artifactVersion)}</span>
                        {s.artifactVersion === activeArtifactId && <span className="ws__snap-badge">{t('snap.activeBadge')}</span>}
                        <span className="ws__muted">
                          {s.platform === 'windows'
                            ? `Windows Server ${s.androidVersion} · ${s.display}`
                            : `Android ${s.androidVersion} · ${s.arch} · ${s.display}`}
                        </span>
                      </div>
                      <div className="ws__snap-meta">
                        <span className="ws__muted">{mb(s.sizeBytes)}</span>
                        {s.files ? <span className="ws__muted">{fill(t('snap.files'), { n: s.files.toLocaleString() })}</span> : null}
                        {s.updatedAt && (
                          <time className="ws__muted" dateTime={s.updatedAt}>
                            {new Date(s.updatedAt).toLocaleString()}
                          </time>
                        )}
                        {s.jobId && (
                          <a className="ws__snap-job" href={`#/tasks/${encodeURIComponent(s.jobId)}`}>
                            {t('snap.createdBy')} {s.jobId}
                          </a>
                        )}
                      </div>
                      <div className="ws__snap-actions">
                        <button type="button" className="ws__snap-toggle" onClick={() => void toggle(s)} aria-expanded={open === s.name}>
                          {t(open === s.name ? 'snap.hide' : 'snap.details')}
                        </button>
                        <button type="button" className="ws__remove" disabled={busy} onClick={() => void onRemove(s)}>
                          {t('workspace.snapDelete')}
                        </button>
                      </div>
                    </div>
                    {open === s.name && (
                      <div className="ws__snap-detail">
                        {d === undefined || d === 'loading' ? (
                          <p className="ws__muted" role="status">{t('snap.loadingDetail')}</p>
                        ) : 'error' in d ? (
                          <p className="listpage__error" role="alert">{d.error}</p>
                        ) : s.platform !== 'windows' ? (
                          <p className="ws__muted">{t('snap.androidNoManifest')}</p>
                        ) : (
                          <SnapDetailView d={d} />
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function SnapDetailView({ d }: { d: SnapshotDetail }) {
  const { t } = useI18n();
  return (
    <>
      {d.launch && (
        <div className="ws__snap-block">
          <h4>{t('snap.launch')}</h4>
          <code className="ws__snap-code">{d.launch.exe}{d.launch.args ? ` ${d.launch.args}` : ''}</code>
        </div>
      )}
      <div className="ws__snap-block">
        <h4>{t('snap.locations')}</h4>
        <table className="ws__snap-table">
          <thead>
            <tr><th>{t('snap.colPath')}</th><th>{t('snap.colFiles')}</th><th>{t('snap.colSize')}</th></tr>
          </thead>
          <tbody>
            {d.locations.map((l) => (
              <tr key={l.path}><td><code>{l.path}</code></td><td>{l.files.toLocaleString()}</td><td>{mb(l.bytes)}</td></tr>
            ))}
            <tr className="ws__snap-total"><td>{t('snap.total')}</td><td>{d.files.toLocaleString()}</td><td>{mb(d.totalBytes)}</td></tr>
          </tbody>
        </table>
      </div>
      {d.registry.length > 0 && (
        <div className="ws__snap-block">
          <h4>{t('snap.registry')}</h4>
          <ul className="ws__snap-plain">
            {d.registry.map((k) => <li key={k}><code>{k}</code></li>)}
          </ul>
        </div>
      )}
      {d.largest.length > 0 && (
        <div className="ws__snap-block">
          <h4>{t('snap.largest')}</h4>
          <table className="ws__snap-table">
            <tbody>
              {d.largest.map((f) => (
                <Fragment key={f.path}>
                  <tr><td><code>{f.path}</code></td><td>{mb(f.bytes)}</td></tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** 把 {name} 換成值(i18n 的 t() 只吃 key)。 */
function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** 快照從幾 KB 到幾 GB 都有:KB / MB / GB 換單位。 */
function mb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const m = bytes / 1024 / 1024;
  return m >= 1024 ? `${(m / 1024).toFixed(1)} GB` : `${Math.round(m)} MB`;
}
