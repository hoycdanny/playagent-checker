import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiDelete, apiGet, apiPut } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import type { MessageKey } from '../../i18n/messages.ts';
import { reportLang } from '../report/reportText.ts';
import type { AppBuild } from './BuildsPanel.tsx';

type SnapPlatform = 'android' | 'windows' | 'web';

/** 快照記錄(GET /apps/{id}/snapshots;見 infra/lambda/api/snapshots.ts 的 SnapshotRecord)。 */
export interface SnapshotRecord {
  id: string;
  name: string;
  notes?: string;
  platform: SnapPlatform;
  /** auto:測試 pass 時自動存的;manual:手動建立或編輯過的。 */
  kind: 'auto' | 'manual';
  artifactVersion?: string;
  buildLabel?: string;
  url?: string;
  webVersion?: string;
  display: string;
  androidVersion?: string;
  arch?: string;
  sizeBytes: number;
  files?: number;
  jobId?: string;
  createdAt: string;
  updatedAt: string;
  /** ai = 交給 AI 準備環境;manual = 測試人員手動操作後存。 */
  preparedBy?: 'ai' | 'manual';
  /** 存檔那一刻的截圖(限時網址)。 */
  shotUrl?: string;
  /** AI 看截圖寫的狀態摘要。 */
  summary?: string;
}

const PT = {
  prepTitle: ['準備環境', 'Prepare an environment', '准备环境', '環境の準備', '환경 준비'],
  prepDesc: [
    '先把遊戲裝好、開到可以開始測的畫面,存成一份快照;之後的測試都從這份開始,不用每次重新安裝、下載、跑開場。上傳的安裝檔會先自動裝好。',
    'Install the game and bring it to a screen where testing can start, then save it as a snapshot. Later runs start from it, so they skip installing, downloading and the intro. The uploaded build is installed for you first.',
    '先把游戏装好、开到可以开始测的画面,存成一份快照;之后的测试都从这份开始,不用每次重新安装、下载、跑开场。上传的安装包会先自动装好。',
    'ゲームをインストールしてテストを始められる画面まで進め、スナップショットとして保存します。以後のテストはここから始まるので、毎回のインストール・ダウンロード・オープニングが不要です。アップロードしたビルドは先に自動でインストールされます。',
    '게임을 설치하고 테스트를 시작할 수 있는 화면까지 연 뒤 스냅샷으로 저장합니다. 이후 테스트는 여기서 시작하므로 매번 설치·다운로드·오프닝을 반복하지 않습니다. 업로드한 빌드는 먼저 자동으로 설치됩니다.',
  ],
  prepAi: ['交給 AI 準備', 'Let AI prepare', '交给 AI 准备', 'AI に準備させる', 'AI에게 맡기기'],
  prepAiHint: ['AI 開遊戲、等下載完、關彈窗,到主選單或大廳自動存成快照', 'AI opens the game, waits for downloads, closes pop-ups and saves at the menu or lobby', 'AI 开游戏、等下载完、关弹窗,到主菜单或大厅自动存成快照', 'AI がゲームを起動し、ダウンロード完了を待ち、ポップアップを閉じてメニューかロビーで自動保存', 'AI가 게임을 열고 다운로드를 기다리고 팝업을 닫은 뒤 메뉴나 로비에서 자동 저장'],
  prepManual: ['自己手動準備', 'Prepare it myself', '自己手动准备', '自分で準備する', '직접 준비하기'],
  prepManualHint: ['環境開好、遊戲裝好後交給你操作(例如登入),好了按「存成快照」', 'The environment opens with the game installed; you operate it (e.g. sign in) and press Save snapshot', '环境开好、游戏装好后交给你操作(例如登录),好了按「存成快照」', '環境が起動しゲームがインストールされたら操作をお任せします(例:ログイン)。完了したら「スナップショットを保存」', '환경이 열리고 게임이 설치되면 직접 조작(예: 로그인)하고 "스냅샷 저장"을 누르세요'],
  byAi: ['AI 準備', 'AI prepared', 'AI 准备', 'AI 準備', 'AI 준비'],
  byManual: ['手動準備', 'Prepared by hand', '手动准备', '手動準備', '직접 준비'],
  summary: ['AI 摘要', 'AI summary', 'AI 摘要', 'AI 要約', 'AI 요약'],
  summaryPending: ['AI 摘要產生中,重新整理後會出現', 'AI summary is being written; refresh to see it', 'AI 摘要生成中,刷新后会出现', 'AI 要約を作成中です。再読み込みすると表示されます', 'AI 요약 작성 중입니다. 새로고침하면 표시됩니다'],
  noShot: ['沒有截圖(這個功能上線前存的快照)', 'No screenshot (saved before this feature)', '没有截图(这个功能上线前存的快照)', 'スクリーンショットなし(この機能の前に保存)', '스크린샷 없음(이 기능 이전에 저장됨)'],
  shotAlt: ['存成快照時的畫面', 'Screen when the snapshot was saved', '存成快照时的画面', 'スナップショット保存時の画面', '스냅샷 저장 시 화면'],
} as const;

/** GET /apps/{id}/snapshots/{snapId} 的內容摘要。各平台只有自己的欄位。 */
interface SnapshotDetail {
  platform?: SnapPlatform;
  launch?: { exe: string; args: string };
  locations: Array<{ path: string; files?: number; bytes: number }>;
  registry: string[];
  largest: Array<{ path: string; bytes: number }>;
  totalBytes: number;
  files: number;
  package?: string;
  image?: string;
  rawBytes?: number;
  archiveBytes?: number;
  url?: string;
  cookies?: Array<{ domain: string; name: string; expires: string; httpOnly?: boolean; secure?: boolean }>;
  localStorage?: Array<{ origin: string; keys: number; bytes: number; names?: string[] }>;
  indexedDB?: Array<{ origin: string; name: string; version: number; stores: Array<{ name: string; records: number }> }>;
  noMeta?: boolean;
}

const DESC: Record<SnapPlatform, MessageKey> = {
  android: 'workspace.snapshotsDesc',
  windows: 'workspace.snapshotsDescWin',
  web: 'workspace.snapshotsDescWeb',
};

/** 快照的版本說明:App 版本(用目前的版本清單對照標籤)或 Web 的網址 + 網頁版本。 */
export function snapshotVersionText(s: SnapshotRecord, builds: Array<Pick<AppBuild, 'artifactId' | 'label'>>): string {
  if (s.platform === 'web') return [s.webVersion, s.url].filter(Boolean).join(' · ');
  const label = builds.find((b) => b.artifactId === s.artifactVersion)?.label || s.buildLabel || s.artifactVersion || '';
  return label;
}

/** 環境說明:OS / 解析度。 */
export function snapshotEnvText(s: SnapshotRecord): string {
  if (s.platform === 'windows') return `Windows Server ${s.androidVersion || '2022'} · ${s.display}`;
  if (s.platform === 'web') return `Web · ${s.display}`;
  return `Android ${s.androidVersion ?? ''}${s.arch ? ` · ${s.arch}` : ''} · ${s.display}`;
}

/**
 * SnapshotsPanel —— App 的「快照」分頁:具名、可多份的可測起點。
 *
 * - Android 容器:一份已安裝、而且走過登入／新手教學的 `/data`(engine/emulator/run.sh)。
 * - Windows 主機:安裝程式與啟動器裝出來的檔案 + 登錄檔(agent/windowsSnapshot.mjs)。
 * - Web:瀏覽器的 cookie、localStorage、IndexedDB(agent/webSnapshot.mjs)。
 *
 * 每一份都能改名、寫備註(Web 另有「網頁版本」),看得到內容,也刪得掉。
 * 送出任務時在「起點」選一份,就從那份開始(並鎖定它對應的版本)。
 * Web 只顯示名稱與數量,**不顯示任何值** —— cookie 與 localStorage 的值就是登入 token。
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
  /** 使用中的版本(下一次測試預設測的那一版)。 */
  activeArtifactId?: string;
}) {
  const { t, locale } = useI18n();
  const pt = (k: keyof typeof PT) => pick5(PT[k], reportLang(locale));
  const navigate = useNavigate();
  const supported = platform === 'android' || platform === 'windows' || platform === 'web';
  /** 準備環境:到「測試任務」分頁,送出表單直接打開並選好模式。 */
  const prepare = (mode: 'ai' | 'manual') => navigate(`/apps/${encodeURIComponent(appId)}?tab=tasks&prepare=${mode}`);
  const [items, setItems] = useState<SnapshotRecord[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: '', notes: '', webVersion: '' });
  const [details, setDetails] = useState<Record<string, SnapshotDetail | 'loading' | { error: string }>>({});
  const base = `/apps/${encodeURIComponent(appId)}/snapshots`;

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ items: SnapshotRecord[] }>(base);
      setItems(res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setItems([]);
    }
  }, [base]);

  useEffect(() => {
    if (supported) void load();
  }, [load, supported]);

  async function toggle(s: SnapshotRecord) {
    if (open === s.id) { setOpen(null); return; }
    setOpen(s.id);
    const have = details[s.id];
    if (have && have !== 'loading' && !('error' in have)) return;
    setDetails((d) => ({ ...d, [s.id]: 'loading' }));
    try {
      const res = await apiGet<{ detail: SnapshotDetail }>(`${base}/${encodeURIComponent(s.id)}`);
      setDetails((d) => ({ ...d, [s.id]: res.detail }));
    } catch (err) {
      setDetails((d) => ({ ...d, [s.id]: { error: err instanceof Error ? err.message : String(err) } }));
    }
  }

  function startEdit(s: SnapshotRecord) {
    setEditing(s.id);
    setDraft({ name: s.name, notes: s.notes ?? '', webVersion: s.webVersion ?? '' });
  }

  async function saveEdit(s: SnapshotRecord) {
    if (!draft.name.trim()) { setError(t('snap.nameRequired')); return; }
    setBusy(true);
    setError(null);
    try {
      const res = await apiPut<{ item: SnapshotRecord }>(`${base}/${encodeURIComponent(s.id)}`, {
        name: draft.name,
        notes: draft.notes,
        ...(s.platform === 'web' ? { webVersion: draft.webVersion } : {}),
      });
      setItems((xs) => (xs ?? []).map((x) => (x.id === s.id ? res.item : x)));
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onRemove(s: SnapshotRecord) {
    if (!window.confirm(t('workspace.snapDeleteConfirm'))) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiDelete<{ items: SnapshotRecord[] }>(`${base}/${encodeURIComponent(s.id)}`);
      setItems(res.items ?? []);
      if (open === s.id) setOpen(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!supported) {
    return (
      <section className="ws__snaps ws__snaps--tab">
        <p className="ws__muted">{fill(t('snap.unsupported'), { p: platform || '—' })}</p>
      </section>
    );
  }

  const total = (items ?? []).reduce((a, s) => a + (s.sizeBytes || 0), 0);
  const showActive = platform !== 'web' && !!activeArtifactId;
  const activeLabel = builds.find((b) => b.artifactId === activeArtifactId)?.label || activeArtifactId || '';
  const activeHas = showActive && (items ?? []).some((s) => s.artifactVersion === activeArtifactId);

  return (
    <section className="ws__snaps ws__snaps--tab">
      <div className={`ws__prep${items && items.length === 0 ? ' is-first' : ''}`}>
        <h3 className="ws__prep-title">{pt('prepTitle')}</h3>
        <p className="ws__muted">{pt('prepDesc')}</p>
        <div className="ws__prep-actions">
          <button type="button" className="ws__prep-btn" onClick={() => prepare('ai')}>
            <strong>{pt('prepAi')}</strong>
            <span>{pt('prepAiHint')}</span>
          </button>
          <button type="button" className="ws__prep-btn" onClick={() => prepare('manual')}>
            <strong>{pt('prepManual')}</strong>
            <span>{pt('prepManualHint')}</span>
          </button>
        </div>
      </div>

      <p className="ws__muted">{t(DESC[platform as SnapPlatform])}</p>

      {error && <p className="listpage__error" role="alert">{error}</p>}

      {items === null ? (
        <p className="ws__muted" role="status">{t('workspace.snapshotsLoading')}</p>
      ) : (
        <>
          <div className="ws__snap-summary">
            <span>{fill(t('snap.summary'), { n: items.length, size: mb(total) })}</span>
            {showActive && (
              <span className={activeHas ? 'ws__snap-ok' : 'ws__muted'}>
                {fill(t(activeHas ? 'snap.activeHas' : 'snap.activeNone'), { v: activeLabel })}
              </span>
            )}
          </div>
          {items.length === 0 ? (
            <div className="listpage__empty"><p>{t('workspace.snapshotsEmpty')}</p></div>
          ) : (
            <ul className="ws__snap-list">
              {items.map((s) => {
                const d = details[s.id];
                const isEditing = editing === s.id;
                return (
                  <li key={s.id} className="ws__snap ws__snap--col ws__snap--shot">
                    {s.shotUrl ? (
                      <a className="ws__snap-thumb" href={s.shotUrl} target="_blank" rel="noreferrer">
                        <img src={s.shotUrl} alt={pt('shotAlt')} loading="lazy" />
                      </a>
                    ) : (
                      <div className="ws__snap-thumb ws__snap-thumb--none">{pt('noShot')}</div>
                    )}
                    <div className="ws__snap-body">
                    <div className="ws__snap-row">
                      <div className="ws__snap-main">
                        <span className="ws__snap-build">{s.name}</span>
                        <span className={`ws__snap-kind ws__snap-kind--${s.kind}`}>{t(s.kind === 'manual' ? 'snap.kindManual' : 'snap.kindAuto')}</span>
                        {s.preparedBy && <span className="ws__snap-kind">{pt(s.preparedBy === 'ai' ? 'byAi' : 'byManual')}</span>}
                        {s.platform !== 'web' && s.artifactVersion === activeArtifactId && <span className="ws__snap-badge">{t('snap.activeBadge')}</span>}
                      </div>
                      <div className="ws__snap-actions">
                        <button type="button" className="ws__snap-toggle" onClick={() => void toggle(s)} aria-expanded={open === s.id}>
                          {t(open === s.id ? 'snap.hide' : 'snap.details')}
                        </button>
                        <button type="button" className="ws__snap-toggle" disabled={busy} onClick={() => (isEditing ? setEditing(null) : startEdit(s))}>
                          {t(isEditing ? 'snap.cancelEdit' : 'snap.edit')}
                        </button>
                        <button type="button" className="ws__remove" disabled={busy} onClick={() => void onRemove(s)}>
                          {t('workspace.snapDelete')}
                        </button>
                      </div>
                    </div>
                    <div className="ws__snap-facts">
                      <span><b>{t('snap.factVersion')}</b> {snapshotVersionText(s, builds) || '—'}</span>
                      <span><b>{t('snap.factEnv')}</b> {snapshotEnvText(s)}</span>
                      <span><b>{t('snap.colSize')}</b> {mb(s.sizeBytes)}{s.files ? ` · ${fill(t('snap.files'), { n: s.files.toLocaleString() })}` : ''}</span>
                      <span><b>{t('snap.factUpdated')}</b> <time dateTime={s.updatedAt}>{new Date(s.updatedAt).toLocaleString()}</time></span>
                      {s.jobId && (
                        <span><b>{t('snap.createdBy')}</b> <a className="ws__snap-job" href={`#/tasks/${encodeURIComponent(s.jobId)}`}>{s.jobId}</a></span>
                      )}
                    </div>
                    {s.summary ? (
                      <p className="ws__snap-summary-ai"><b>{pt('summary')}</b> {s.summary}</p>
                    ) : s.shotUrl ? (
                      <p className="ws__muted ws__snap-summary-ai">{pt('summaryPending')}</p>
                    ) : null}
                    {s.notes && !isEditing && <p className="ws__snap-notes">{s.notes}</p>}
                    {isEditing && (
                      <div className="ws__snap-edit">
                        <label>
                          <span>{t('snap.fieldName')}</span>
                          <input value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                        </label>
                        {s.platform === 'web' && (
                          <label>
                            <span>{t('snap.fieldWebVersion')}</span>
                            <input value={draft.webVersion} maxLength={80} placeholder={t('snap.webVersionHint')} onChange={(e) => setDraft({ ...draft, webVersion: e.target.value })} />
                          </label>
                        )}
                        <label>
                          <span>{t('snap.fieldNotes')}</span>
                          <textarea value={draft.notes} maxLength={500} rows={3} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
                        </label>
                        <p className="ws__muted">{t('snap.editKeepsManual')}</p>
                        <div className="ws__snap-actions">
                          <button type="button" className="ws__snap-toggle" disabled={busy} onClick={() => void saveEdit(s)}>{t('snap.saveEdit')}</button>
                        </div>
                      </div>
                    )}
                    {open === s.id && (
                      <div className="ws__snap-detail">
                        {d === undefined || d === 'loading' ? (
                          <p className="ws__muted" role="status">{t('snap.loadingDetail')}</p>
                        ) : 'error' in d ? (
                          <p className="listpage__error" role="alert">{d.error}</p>
                        ) : d.noMeta ? (
                          <p className="ws__muted">{t('snap.noMeta')}</p>
                        ) : s.platform === 'windows' ? (
                          <WinDetail d={d} />
                        ) : s.platform === 'web' ? (
                          <WebDetail d={d} />
                        ) : (
                          <AndroidDetail d={d} />
                        )}
                      </div>
                    )}
                    </div>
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

function WinDetail({ d }: { d: SnapshotDetail }) {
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
              <tr key={l.path}><td><code>{l.path}</code></td><td>{(l.files ?? 0).toLocaleString()}</td><td>{mb(l.bytes)}</td></tr>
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
                <tr key={f.path}><td><code>{f.path}</code></td><td>{mb(f.bytes)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function AndroidDetail({ d }: { d: SnapshotDetail }) {
  const { t } = useI18n();
  return (
    <>
      <div className="ws__snap-block">
        <h4>{t('snap.androidInfo')}</h4>
        <table className="ws__snap-table">
          <tbody>
            {d.package && <tr><td>{t('snap.package')}</td><td><code>{d.package}</code></td></tr>}
            {d.image && <tr><td>{t('snap.image')}</td><td><code>{d.image}</code></td></tr>}
            {d.rawBytes ? <tr><td>{t('snap.rawBytes')}</td><td>{mb(d.rawBytes)}</td></tr> : null}
            {d.archiveBytes ? <tr><td>{t('snap.archiveBytes')}</td><td>{mb(d.archiveBytes)}</td></tr> : null}
          </tbody>
        </table>
      </div>
      {d.locations.length > 0 && (
        <div className="ws__snap-block">
          <h4>{t('snap.locations')}</h4>
          <table className="ws__snap-table">
            <thead><tr><th>{t('snap.colPath')}</th><th>{t('snap.colSize')}</th></tr></thead>
            <tbody>
              {d.locations.map((l) => (
                <tr key={l.path}><td><code>{l.path}</code></td><td>{mb(l.bytes)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function WebDetail({ d }: { d: SnapshotDetail }) {
  const { t } = useI18n();
  const cookies = d.cookies ?? [];
  const local = d.localStorage ?? [];
  const idb = d.indexedDB ?? [];
  return (
    <>
      {d.url && (
        <div className="ws__snap-block">
          <h4>{t('snap.url')}</h4>
          <code className="ws__snap-code">{d.url}</code>
        </div>
      )}
      <p className="ws__muted">{t('snap.valuesHidden')}</p>
      <div className="ws__snap-block">
        <h4>{fill(t('snap.cookies'), { n: cookies.length })}</h4>
        {cookies.length > 0 && (
          <table className="ws__snap-table">
            <thead><tr><th>{t('snap.colDomain')}</th><th>{t('snap.colName')}</th><th>{t('snap.colExpires')}</th></tr></thead>
            <tbody>
              {cookies.map((c) => (
                <tr key={`${c.domain}|${c.name}`}>
                  <td><code>{c.domain}</code></td>
                  <td><code>{c.name}</code>{c.httpOnly ? ' · HttpOnly' : ''}{c.secure ? ' · Secure' : ''}</td>
                  <td>{c.expires === 'session' ? t('snap.session') : new Date(c.expires).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="ws__snap-block">
        <h4>localStorage</h4>
        {local.length === 0 ? <p className="ws__muted">—</p> : (
          <table className="ws__snap-table">
            <thead><tr><th>{t('snap.colOrigin')}</th><th>{t('snap.colKeys')}</th><th>{t('snap.colSize')}</th></tr></thead>
            <tbody>
              {local.map((o) => (
                <tr key={o.origin}>
                  <td><code>{o.origin}</code>{o.names?.length ? <div className="ws__muted ws__snap-names">{o.names.join(', ')}</div> : null}</td>
                  <td>{o.keys}</td>
                  <td>{mb(o.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="ws__snap-block">
        <h4>IndexedDB</h4>
        {idb.length === 0 ? <p className="ws__muted">—</p> : (
          <table className="ws__snap-table">
            <thead><tr><th>{t('snap.colOrigin')}</th><th>{t('snap.colDb')}</th><th>{t('snap.colStores')}</th></tr></thead>
            <tbody>
              {idb.map((x) => (
                <tr key={`${x.origin}|${x.name}`}>
                  <td><code>{x.origin}</code></td>
                  <td><code>{x.name}</code> v{x.version}</td>
                  <td>{x.stores.map((s) => `${s.name} (${s.records})`).join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

/** 把 {name} 換成值(i18n 的 t() 只吃 key)。 */
export function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** 快照從幾 KB 到幾 GB 都有:KB / MB / GB 換單位。 */
export function mb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const m = bytes / 1024 / 1024;
  return m >= 1024 ? `${(m / 1024).toFixed(1)} GB` : `${Math.round(m)} MB`;
}
