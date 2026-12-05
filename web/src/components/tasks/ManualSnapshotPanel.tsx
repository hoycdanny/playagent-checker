import { useState } from 'react';
import { apiPost } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import type { JobSnapshotPlanView } from '../../api/useJobStream.ts';
import './ManualSnapshotPanel.css';

/**
 * 手動建立快照(任務頁):測試人員在即時畫面上自己操作(例如登入 Google、跑完新手教學),
 * 完成後按「存成快照」。
 *
 * 按下去之後:API 寫 snapshot-request.json → runner 收尾 → 主機 / web runner 依 job.json 的
 * 快照計畫存檔並寫記錄。Android 要先停容器、Windows 要先關遊戲才能存出一致的狀態,
 * 所以「存成快照」同時也結束這個任務。
 */
export function ManualSnapshotPanel({
  jobId, plan, live, backend,
}: {
  jobId: string;
  plan: JobSnapshotPlanView;
  live: boolean;
  backend?: string;
}) {
  const { t } = useI18n();
  const rec = plan.target?.record ?? {};
  const [name, setName] = useState(rec.name ?? '');
  const [notes, setNotes] = useState(rec.notes ?? '');
  const [webVersion, setWebVersion] = useState(rec.webVersion ?? '');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!name.trim()) { setError(t('snap.nameRequired')); return; }
    if (!window.confirm(t('taskSnap.confirm'))) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/tasks/${encodeURIComponent(jobId)}/snapshot`, {
        name, notes, ...(backend === 'web' ? { webVersion } : {}),
      });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="detail__card manualsnap">
      <h3 className="manualsnap__title">{t('taskSnap.title')}</h3>
      {!live ? (
        <p className="manualsnap__muted">{t('taskSnap.ended')}</p>
      ) : sent ? (
        <p className="manualsnap__ok" role="status">{t('taskSnap.sent')}</p>
      ) : (
        <>
          <p className="manualsnap__muted">{t('taskSnap.desc')}</p>
          {plan.restore && <p className="manualsnap__muted">{t('taskSnap.fromSnapshot').replace('{v}', plan.restore.name)}</p>}
          {plan.manualMinutes ? <p className="manualsnap__muted">{t('taskSnap.deadline').replace('{n}', String(plan.manualMinutes))}</p> : null}
          <div className="manualsnap__form">
            <label>
              <span>{t('snap.fieldName')}</span>
              <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </label>
            {backend === 'web' && (
              <label>
                <span>{t('snap.fieldWebVersion')}</span>
                <input value={webVersion} maxLength={80} placeholder={t('snap.webVersionHint')} onChange={(e) => setWebVersion(e.target.value)} />
              </label>
            )}
            <label>
              <span>{t('snap.fieldNotes')}</span>
              <textarea value={notes} maxLength={500} rows={2} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>
          {error && <p className="listpage__error" role="alert">{error}</p>}
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
            {t(busy ? 'taskSnap.saving' : 'taskSnap.save')}
          </button>
        </>
      )}
    </section>
  );
}
