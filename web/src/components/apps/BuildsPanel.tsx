import { useMemo, useRef, useState } from 'react';
import { apiDelete, apiPost, apiPut } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { fill, pick5 } from '../../i18n/locale5.ts';
import { tStatic } from '../../i18n/tStatic.ts';
import { outcomeOf, type VerdictInfo } from '../outcome.ts';
import { reportLang, type RLang } from '../report/reportText.ts';
import { BuildInfo } from './BuildInfo.tsx';

export interface AppBuild {
  artifactId: string;
  label: string;
  kind: 'apk' | 'ipa' | 'zip' | 'exe';
  uploadedAt: string;
  notes?: string;
  uploadedBy?: string;
  /** 上傳時的原始檔名。 */
  fileName?: string;
  /** 舊資料補出來、還沒有標籤的版本。 */
  unlabeled?: boolean;
}

const BT = {
  edit: ['編輯', 'Edit', '编辑', '編集', '편집'],
  save: ['儲存', 'Save', '保存', '保存', '저장'],
  cancel: ['取消', 'Cancel', '取消', 'キャンセル', '취소'],
  info: ['安裝檔資訊', 'Installer details', '安装档信息', 'インストーラー情報', '설치 파일 정보'],
  hide: ['收起', 'Hide', '收起', '閉じる', '접기'],
  labelEmpty: ['版本標籤不可空白', 'The label cannot be empty', '版本标签不可空白', 'ラベルは空にできません', '라벨은 비워 둘 수 없습니다'],
  uploadedBy: ['上傳者 {u}', 'uploaded by {u}', '上传者 {u}', 'アップロード:{u}', '업로드: {u}'],
  unlabeled: ['這一版還沒有標籤:按「編輯」填上版本號,或展開「安裝檔資訊」看檔案裡的版本。', 'This build has no label yet: click Edit to name it, or open Installer details to see the version inside the file.', '这一版还没有标签:按“编辑”填上版本号,或展开“安装档信息”看文件里的版本。', 'このバージョンにはラベルがありません。「編集」でバージョン番号を入力するか、「インストーラー情報」でファイル内のバージョンを確認してください。', '이 버전에는 라벨이 없습니다. "편집"으로 버전 번호를 입력하거나 "설치 파일 정보"에서 파일 안의 버전을 확인하세요.'],
} as const;
const bt = (k: keyof typeof BT, lang: RLang) => pick5(BT[k], lang);

interface TaskLike {
  state: string;
  verdict?: VerdictInfo;
  artifactVersion?: string;
}

/** 平台 → 可上傳的檔案類型。Windows 接安裝檔或免安裝壓縮檔。 */
function kindFor(platform: string, filename: string): AppBuild['kind'] {
  if (platform === 'ios') return 'ipa';
  if (platform === 'windows') return filename.toLowerCase().endsWith('.zip') ? 'zip' : 'exe';
  return 'apk';
}
function acceptFor(platform: string): string {
  if (platform === 'ios') return '.ipa';
  if (platform === 'windows') return '.exe,.zip';
  return '.apk,.xapk,.apkm,.apks';
}

// 以測試結論計(與報告封面一致):通過含「通過(有風險)」;受阻不列入通過率。
const PASS = new Set(['pass', 'pass_risk']);
const DECIDED = new Set(['pass', 'pass_risk', 'fail']);

/**
 * BuildsPanel —— 同一個 App 的多個版本(APK/IPA/EXE)。
 *
 * 設計要點:
 * - 「使用中」只有一個,送出任務預設測它;要測舊版就在送出表單選版本。
 * - 每一版列出它自己的測試次數與通過率 —— 這是多版本的主要價值:看得出
 *   新版有沒有比舊版退步。資料來自任務的 artifactVersion(就是產物 id)。
 * - 刪版本只從清單移除;安裝檔只有在沒有任何 App 還留著它時才真的從 S3 刪掉。
 *   歷史報告指向舊版不受影響(報告看的是當時的執行結果,不需要重新安裝)。
 */
export default function BuildsPanel({
  appId,
  platform,
  builds,
  activeArtifactId,
  tasks,
  onChanged,
}: {
  appId: string;
  platform: string;
  builds: AppBuild[];
  activeArtifactId?: string;
  tasks: TaskLike[];
  onChanged: (nextApp: unknown) => void;
}) {
  const { t, locale } = useI18n();
  const lang = reportLang(locale);
  const fileRef = useRef<HTMLInputElement>(null);
  // 正在編輯的版本(標籤 / 備註)與展開「安裝檔資訊」的版本。
  const [editing, setEditing] = useState<{ id: string; label: string; notes: string } | null>(null);
  const [infoOpen, setInfoOpen] = useState<Set<string>>(new Set());
  const showInfo = platform === 'windows';
  const [label, setLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [pct, setPct] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每一版的執行統計:次數與通過率(只算 pass/fail,error/取消不列入通過率)。
  const statsByBuild = useMemo(() => {
    const m = new Map<string, { runs: number; decided: number; passed: number }>();
    for (const x of tasks) {
      const key = x.artifactVersion;
      if (!key) continue;
      const cur = m.get(key) ?? { runs: 0, decided: 0, passed: 0 };
      cur.runs += 1;
      const o = outcomeOf(x);
      if (DECIDED.has(o)) {
        cur.decided += 1;
        if (PASS.has(o)) cur.passed += 1;
      }
      m.set(key, cur);
    }
    return m;
  }, [tasks]);

  async function onUpload(file: File) {
    setError(null);
    setBusy(true);
    setPct(0);
    try {
      const kind = kindFor(platform, file.name);
      // 先要一個 presigned PUT(位元組直傳 S3,不經 Lambda),再把版本登記到 App。
      const target = await apiPost<{ url: string; artifactId: string }>('/uploads', { kind });
      await uploadToS3(target.url, file, setPct);
      const next = await apiPost(`/apps/${encodeURIComponent(appId)}/builds`, {
        artifactId: target.artifactId,
        label: label.trim() || file.name,
        kind,
        fileName: file.name,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setLabel('');
      setNotes('');
      setPct(null);
      if (fileRef.current) fileRef.current.value = '';
      onChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPct(null);
    } finally {
      setBusy(false);
    }
  }

  async function onActivate(artifactId: string) {
    setError(null);
    setBusy(true);
    try {
      const next = await apiPost(`/apps/${encodeURIComponent(appId)}/builds/${encodeURIComponent(artifactId)}/activate`, {});
      onChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onSaveEdit(id: string, patch: { label: string; notes?: string }) {
    if (!patch.label.trim()) { setError(bt('labelEmpty', lang)); return; }
    setError(null);
    setBusy(true);
    try {
      const next = await apiPut(`/apps/${encodeURIComponent(appId)}/builds/${encodeURIComponent(id)}`, {
        label: patch.label.trim(),
        ...(patch.notes !== undefined ? { notes: patch.notes.trim() } : {}),
      });
      setEditing(null);
      onChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onRemove(b: AppBuild) {
    if (!window.confirm(t('workspace.buildDeleteConfirm').replace('{v}', b.label))) return;
    setError(null);
    setBusy(true);
    try {
      const next = await apiDelete(`/apps/${encodeURIComponent(appId)}/builds/${encodeURIComponent(b.artifactId)}`);
      onChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ws__builds">
      <p className="ws__muted">{t('workspace.buildsDesc')}</p>

      <div className="ws__build-upload">
        <label className="ws__field">
          <span className="ws__label">{t('workspace.buildLabel')}</span>
          <input
            value={label}
            placeholder={t('workspace.buildLabelHint')}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <label className="ws__field">
          <span className="ws__label">{t('workspace.buildNotes')}</span>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <label className="ws__upload">
          <input
            ref={fileRef}
            type="file"
            className="visually-hidden"
            accept={acceptFor(platform)}
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onUpload(f);
            }}
          />
          <span className="ws__primary ws__link-btn">{t('workspace.buildUpload')}</span>
        </label>
        {pct !== null && <span className="ws__muted" role="status">{t('apps.uploading')} {pct}%</span>}
      </div>

      {error && <p className="listpage__error" role="alert">{error}</p>}

      {builds.length === 0 ? (
        <div className="listpage__empty"><p>{t('workspace.buildsEmpty')}</p></div>
      ) : (
        <ul className="ws__build-list">
          {builds.map((b) => {
            const s = statsByBuild.get(b.artifactId);
            const rate = s && s.decided > 0 ? Math.round((s.passed / s.decided) * 100) : null;
            const active = b.artifactId === activeArtifactId;
            const ed = editing?.id === b.artifactId ? editing : null;
            const open = infoOpen.has(b.artifactId);
            const toggleInfo = () => setInfoOpen((cur) => {
              const n = new Set(cur);
              if (n.has(b.artifactId)) n.delete(b.artifactId); else n.add(b.artifactId);
              return n;
            });
            return (
              <li key={b.artifactId} className={`ws__build${active ? ' ws__build--active' : ''}`}>
                {ed ? (
                  <form
                    className="ws__build-edit"
                    onSubmit={(e) => { e.preventDefault(); void onSaveEdit(b.artifactId, { label: ed.label, notes: ed.notes }); }}
                  >
                    <label className="ws__field">
                      <span className="ws__label">{t('workspace.buildLabel')}</span>
                      <input
                        value={ed.label}
                        maxLength={64}
                        placeholder={t('workspace.buildLabelHint')}
                        autoFocus
                        onChange={(e) => setEditing({ ...ed, label: e.target.value })}
                      />
                    </label>
                    <label className="ws__field">
                      <span className="ws__label">{t('workspace.buildNotes')}</span>
                      <input value={ed.notes} maxLength={500} onChange={(e) => setEditing({ ...ed, notes: e.target.value })} />
                    </label>
                    <button type="submit" className="ws__primary" disabled={busy}>{bt('save', lang)}</button>
                    <button type="button" className="ws__secondary" disabled={busy} onClick={() => setEditing(null)}>{bt('cancel', lang)}</button>
                  </form>
                ) : (
                <div className="ws__build-main">
                  <span className="ws__build-label">{b.label}</span>
                  {active && <span className="ws__build-badge">{t('workspace.buildActive')}</span>}
                  <span className="ws__build-kind">{b.kind.toUpperCase()}</span>
                  {b.notes && <span className="ws__muted">{b.notes}</span>}
                  {(b.fileName || b.uploadedBy) && (
                    <span className="ws__build-meta">
                      {b.fileName && <code>{b.fileName}</code>}
                      {b.uploadedBy && <span className="ws__muted">{bt('uploadedBy', lang).replace('{u}', b.uploadedBy)}</span>}
                    </span>
                  )}
                  {b.unlabeled && <span className="ws__build-hint">{bt('unlabeled', lang)}</span>}
                </div>
                )}
                <div className="ws__build-stats">
                  <span className="ws__muted">
                    {t('workspace.buildRuns').replace('{n}', String(s?.runs ?? 0))}
                  </span>
                  {rate !== null && (
                    <span className={`ws__build-rate ${rate >= 80 ? 'is-good' : rate >= 50 ? 'is-mid' : 'is-bad'}`}>
                      {rate}% {t('reports.stat.passRate')}
                    </span>
                  )}
                  {b.uploadedAt && (
                    <time className="ws__muted" dateTime={b.uploadedAt}>
                      {new Date(b.uploadedAt).toLocaleDateString()}
                    </time>
                  )}
                </div>
                <div className="ws__build-actions">
                  {showInfo && (
                    <button type="button" className="ws__secondary" aria-expanded={open} onClick={toggleInfo}>
                      {open ? bt('hide', lang) : bt('info', lang)}
                    </button>
                  )}
                  {!ed && (
                    <button
                      type="button"
                      className="ws__secondary"
                      disabled={busy}
                      onClick={() => setEditing({ id: b.artifactId, label: b.unlabeled ? '' : b.label, notes: b.notes ?? '' })}
                    >
                      {bt('edit', lang)}
                    </button>
                  )}
                  {!active && (
                    <button type="button" className="ws__secondary" disabled={busy} onClick={() => void onActivate(b.artifactId)}>
                      {t('workspace.buildActivate')}
                    </button>
                  )}
                  <button type="button" className="ws__remove" disabled={busy} onClick={() => void onRemove(b)}>
                    {t('workspace.buildDelete')}
                  </button>
                </div>
                {showInfo && open && (
                  <BuildInfo
                    appId={appId}
                    artifactId={b.artifactId}
                    label={b.label}
                    onUseLabel={(v) => void onSaveEdit(b.artifactId, { label: v })}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** 直傳 S3(XHR 才拿得到上傳進度;fetch 沒有 upload progress)。 */
function uploadToS3(url: string, file: File, onPct: (n: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(fill(tStatic('error.uploadHttp'), { status: xhr.status }))));
    xhr.onerror = () => reject(new Error(tStatic('apps.uploadFailed')));
    xhr.send(file);
  });
}
