import { useEffect, useState } from 'react';
import { apiPost } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang } from '../report/reportText.ts';
import type { JobSnapshotPlanView } from '../../api/useJobStream.ts';
import { InfoIcon } from './InfoIcon.tsx';
import './ManualSnapshotPanel.css';

/**
 * 手動建立快照(任務頁):測試人員在即時畫面上自己操作(例如登入帳號、跑完新手教學),
 * 完成後按「存成快照」。
 *
 * 版面是標題列下方的一條橫列(名稱 / 備註 / 剩餘時間 / 存檔),不佔掉即時畫面的高度 ——
 * 整個任務頁要一頁看完,不用上下捲動。說明文字收在 ⓘ 的提示裡。
 *
 * 按下去之後:API 寫 snapshot-request.json → runner 收尾 → 主機 / web runner 依 job.json 的
 * 快照計畫存檔並寫記錄。Android 要先停容器、Windows 要先關遊戲才能存出一致的狀態,
 * 所以「存成快照」同時也結束這個任務。
 */
const T = {
  badge: ['手動建立快照', 'Manual snapshot', '手动建立快照', '手動スナップショット', '수동 스냅샷'],
  mode: ['接管中 · AI 不操作', 'You are driving · AI idle', '接管中 · AI 不操作', '操作中 · AI は待機', '직접 조작 중 · AI 대기'],
  booting: ['環境啟動中,畫面出來後就可以操作', 'Starting up; you can operate once the screen appears', '环境启动中,画面出来后就可以操作', '起動中です。画面が表示されたら操作できます', '시작 중입니다. 화면이 나오면 조작할 수 있습니다'],
  left: ['剩 {t}', '{t} left', '剩 {t}', '残り {t}', '{t} 남음'],
  namePh: ['快照名稱', 'Snapshot name', '快照名称', 'スナップショット名', '스냅샷 이름'],
  notesPh: ['備註(選填)', 'Notes (optional)', '备注(选填)', 'メモ(任意)', '메모(선택)'],
  from: ['從「{v}」開始', 'Started from “{v}”', '从“{v}”开始', '「{v}」から開始', '"{v}"에서 시작'],
} as const;

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function ManualSnapshotPanel({
  jobId, plan, live, backend, startedAt, screenUp,
}: {
  jobId: string;
  plan: JobSnapshotPlanView;
  live: boolean;
  backend?: string;
  /** 環境就緒、開始可以操作的時間(倒數從這裡算;還沒就緒 = 不顯示倒數)。 */
  startedAt?: string;
  /** 即時畫面已經出來了(web 後端沒有開機時間,靠這個判斷可以操作)。 */
  screenUp?: boolean;
}) {
  const { t, locale } = useI18n();
  const tx = (k: keyof typeof T) => pick5(T[k], reportLang(locale));
  const rec = plan.target?.record ?? {};
  const [name, setName] = useState(rec.name ?? '');
  const [notes, setNotes] = useState(rec.notes ?? '');
  const [webVersion, setWebVersion] = useState(rec.webVersion ?? '');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live]);

  // 沒有開機時間的後端(web 沒有 boot 紀錄):以「頁面第一次看到即時畫面」的時間當起點。
  const [screenAt, setScreenAt] = useState<number>(NaN);
  useEffect(() => { if (screenUp && !Number.isFinite(screenAt)) setScreenAt(Date.now()); }, [screenUp, screenAt]);
  const bootStart = startedAt ? Date.parse(startedAt) : NaN;
  const start = Number.isFinite(bootStart) ? bootStart : screenAt;
  const deadline = Number.isFinite(start) && plan.manualMinutes ? start + plan.manualMinutes * 60_000 : NaN;
  const remain = Number.isFinite(deadline) ? deadline - now : NaN;
  const ready = Number.isFinite(start) || !!screenUp;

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

  // 說明收進提示:說明 + 從哪一份快照開始 + 時間上限。
  const help = [
    t('taskSnap.desc'),
    plan.restore ? t('taskSnap.fromSnapshot').replace('{v}', plan.restore.name) : '',
    plan.manualMinutes ? t('taskSnap.deadline').replace('{n}', String(plan.manualMinutes)) : '',
  ].filter(Boolean).join('\n');

  return (
    <section className="manualsnap" aria-label={tx('badge')}>
      <div className="manualsnap__head">
        <span className="manualsnap__icon" aria-hidden="true"><InfoIcon name="package" size={16} /></span>
        <span className="manualsnap__title">{tx('badge')}</span>
        <span className="manualsnap__help" tabIndex={0} title={help} aria-label={help}>ⓘ</span>
      </div>

      {!live ? (
        <p className="manualsnap__status">{t('taskSnap.ended')}</p>
      ) : sent ? (
        <p className="manualsnap__status is-ok" role="status">{t('taskSnap.sent')}</p>
      ) : (
        <>
          <span className={`manualsnap__chip${ready ? ' is-on' : ''}`}>{ready ? tx('mode') : tx('booting')}</span>
          {plan.restore && <span className="manualsnap__chip" title={plan.restore.name}>{tx('from').replace('{v}', plan.restore.name)}</span>}
          {Number.isFinite(remain) && (
            <span className={`manualsnap__chip manualsnap__timer${remain < 5 * 60_000 ? ' is-warn' : ''}`} title={help}>
              <InfoIcon name="clock" size={13} /> {tx('left').replace('{t}', clock(remain))}
            </span>
          )}
          <div className="manualsnap__form">
            <input
              className="manualsnap__name"
              value={name}
              maxLength={80}
              placeholder={tx('namePh')}
              aria-label={t('snap.fieldName')}
              onChange={(e) => setName(e.target.value)}
            />
            {backend === 'web' && (
              <input
                value={webVersion}
                maxLength={80}
                placeholder={t('snap.webVersionHint')}
                aria-label={t('snap.fieldWebVersion')}
                onChange={(e) => setWebVersion(e.target.value)}
              />
            )}
            <input
              className="manualsnap__notes"
              value={notes}
              maxLength={500}
              placeholder={tx('notesPh')}
              aria-label={t('snap.fieldNotes')}
              onChange={(e) => setNotes(e.target.value)}
            />
            <button type="button" className="manualsnap__save" disabled={busy || !ready} onClick={() => void save()}>
              <InfoIcon name="package" size={14} /> {t(busy ? 'taskSnap.saving' : 'taskSnap.save')}
            </button>
          </div>
          {error && <p className="manualsnap__status is-bad" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
