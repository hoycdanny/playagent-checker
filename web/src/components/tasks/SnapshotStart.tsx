import { useEffect, useMemo, useState } from 'react';
import { apiGet } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import type { AppBuild } from '../apps/BuildsPanel.tsx';
import { fill, mb, snapshotEnvText, snapshotVersionText, type SnapshotRecord } from '../apps/SnapshotsPanel.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang } from '../report/reportText.ts';

/** 送出任務時的快照選項(表單狀態)。 */
export interface SnapshotStartValue {
  /** test:一般測試;manual:手動建立快照(AI 不操作,測試人員接管畫面);prepare:交給 AI 準備環境,完成後自動存成快照。 */
  mode: 'test' | 'manual' | 'prepare';
  /** 起點:'' = 乾淨開始;否則快照 id。 */
  snapId: string;
  /** 從快照開始且 pass 時,存回同一份。 */
  update: boolean;
  name: string;
  notes: string;
  webVersion: string;
  minutes: number;
}

export const SNAPSHOT_START_DEFAULT: SnapshotStartValue = {
  mode: 'test', snapId: '', update: false, name: '', notes: '', webVersion: '', minutes: 30,
};

/** 表單狀態 → POST /tasks 的 snapshot 欄位(見 infra/lambda/api/tasks.ts 的 JobSnapshot)。 */
export function snapshotRequestBody(v: SnapshotStartValue): Record<string, unknown> | undefined {
  if (v.mode === 'manual') {
    return {
      ...(v.snapId ? { id: v.snapId } : {}),
      manual: {
        name: v.name.trim(),
        ...(v.notes.trim() ? { notes: v.notes.trim() } : {}),
        ...(v.webVersion.trim() ? { webVersion: v.webVersion.trim() } : {}),
        minutes: v.minutes,
      },
    };
  }
  if (v.mode === 'prepare') {
    return {
      ...(v.snapId ? { id: v.snapId } : {}),
      prepare: {
        name: v.name.trim(),
        ...(v.notes.trim() ? { notes: v.notes.trim() } : {}),
        ...(v.webVersion.trim() ? { webVersion: v.webVersion.trim() } : {}),
      },
    };
  }
  if (v.snapId) return { id: v.snapId, ...(v.update ? { update: true } : {}) };
  return undefined;
}

const PT = {
  modePrepare: ['交給 AI 準備環境(完成後自動存成快照)', 'Let AI prepare the environment (saved as a snapshot when done)', '交给 AI 准备环境(完成后自动存成快照)', 'AI に環境を準備させる(完了後に自動でスナップショット保存)', 'AI에게 환경 준비 맡기기(완료 후 자동으로 스냅샷 저장)'],
  prepareHint: [
    '不需要測試案例。AI 會開啟遊戲、等下載 / 更新完成、關掉公告與彈窗、跳過開場,到達主選單、大廳或登入畫面就存成快照(含截圖與 AI 摘要)。不會登入帳號、不會購買。Windows 上即使中途結束,遊戲跑起來過也會存,下載不白費。',
    'No test case needed. The AI opens the game, waits for downloads and updates, closes notices and pop-ups, skips the intro, and saves a snapshot (with a screenshot and AI summary) at the main menu, lobby or sign-in screen. It does not sign in or buy anything. On Windows the snapshot is saved even if the run ends early, as long as the game ran, so downloads are not wasted.',
    '不需要测试用例。AI 会打开游戏、等下载 / 更新完成、关掉公告与弹窗、跳过开场,到达主菜单、大厅或登录画面就存成快照(含截图与 AI 摘要)。不会登录账号、不会购买。Windows 上即使中途结束,游戏跑起来过也会存,下载不白费。',
    'テストケースは不要です。AI がゲームを起動し、ダウンロード / 更新の完了を待ち、お知らせやポップアップを閉じ、オープニングを飛ばして、メインメニュー・ロビー・ログイン画面に着いたらスナップショット(スクリーンショットと AI 要約付き)を保存します。ログインや購入はしません。Windows では途中で終わってもゲームが起動していれば保存するので、ダウンロードが無駄になりません。',
    '테스트 케이스가 필요 없습니다. AI가 게임을 열고, 다운로드 / 업데이트 완료를 기다리고, 공지와 팝업을 닫고, 오프닝을 건너뛴 뒤 메인 메뉴·로비·로그인 화면에 도달하면 스냅샷(스크린샷과 AI 요약 포함)을 저장합니다. 로그인이나 구매는 하지 않습니다. Windows에서는 중간에 끝나도 게임이 실행된 적이 있으면 저장하므로 다운로드가 헛되지 않습니다.',
  ],
} as const;

const PLATFORM_OF: Record<string, SnapshotRecord['platform'] | undefined> = {
  emulator: 'android',
  windows: 'windows',
  web: 'web',
};

/**
 * 送出任務時的「起點」與「手動建立快照」。
 *
 * - 起點:乾淨開始,或某一份快照。只列平台與解析度相符的那些(不相符的主機也用不了)。
 *   選了 Android / Windows 的快照,版本就鎖成那份快照的版本(onLockBuild)—— 快照是用那個
 *   版本裝出來的,換版本等於在測另一個東西。Web 顯示快照記下的網址與網頁版本。
 * - 手動建立快照:AI 不操作、不需要測試案例;環境就緒後測試人員在任務頁接管畫面
 *   (例如登入 Google),按「存成快照」才存。
 *
 * Windows 預設選「符合目前版本的最新一份」:PC 遊戲最貴的是每次重新下載安裝。
 * Android 與 Web 預設乾淨開始:從快照開始會跳過登入與教學,那段流程本身可能就是要測的東西。
 */
export function SnapshotStart({
  appId, backend, display, builds, buildId, activeArtifactId, value, onChange, onLockBuild,
}: {
  appId: string;
  backend: string;
  /** 這次的解析度 / 視埠,例 1920x1080。 */
  display: string;
  builds: Array<Pick<AppBuild, 'artifactId' | 'label'>>;
  /** 表單目前選的版本('' = 使用中的版本)。 */
  buildId: string;
  activeArtifactId?: string;
  value: SnapshotStartValue;
  onChange: (v: SnapshotStartValue) => void;
  /** 選了快照 → 鎖定版本(傳 '' 解除)。 */
  onLockBuild: (artifactId: string) => void;
}) {
  const { t, locale } = useI18n();
  const pt = (k: keyof typeof PT) => pick5(PT[k], reportLang(locale));
  const platform = PLATFORM_OF[backend];
  const [items, setItems] = useState<SnapshotRecord[] | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!appId || !platform) { setItems([]); return; }
    let stale = false;
    setItems(null);
    apiGet<{ items: SnapshotRecord[] }>(`/apps/${encodeURIComponent(appId)}/snapshots`)
      .then((r) => { if (!stale) setItems(r.items ?? []); })
      .catch(() => { if (!stale) setItems([]); });
    return () => { stale = true; };
  }, [appId, platform]);

  const usable = useMemo(
    () => (items ?? []).filter((s) => s.platform === platform && s.display === display),
    [items, platform, display],
  );
  const others = (items ?? []).filter((s) => s.platform === platform && s.display !== display).length;
  const chosen = usable.find((s) => s.id === value.snapId);

  // 選的快照因為換了解析度 / 環境而不再適用 → 清掉(並解除版本鎖定),不要送出一個主機會拒絕的組合。
  useEffect(() => {
    if (value.snapId && items && !usable.some((s) => s.id === value.snapId)) {
      onChange({ ...value, snapId: '', update: false });
      onLockBuild('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usable, items]);

  // Windows 預設:符合目前版本的最新一份(使用者還沒動過起點才套用)。
  useEffect(() => {
    if (touched || backend !== 'windows' || value.snapId || value.mode !== 'test' || !items) return;
    const want = buildId || activeArtifactId;
    const pick = usable.find((s) => s.artifactVersion === want);
    if (pick) onChange({ ...value, snapId: pick.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, usable, backend]);

  if (!platform) return null;

  function pickSnap(id: string) {
    setTouched(true);
    const s = usable.find((x) => x.id === id);
    onChange({ ...value, snapId: id, update: id ? value.update : false });
    onLockBuild(s && s.platform !== 'web' ? (s.artifactVersion ?? '') : '');
  }

  return (
    <div className="tform__snapstart">
      <div className="tform__snapmode" role="radiogroup" aria-label={t('snapStart.mode')}>
        <label className="tasks__check">
          <input type="radio" name="snapmode" checked={value.mode === 'test'} onChange={() => onChange({ ...value, mode: 'test' })} />
          <span>{t('snapStart.modeTest')}</span>
        </label>
        <label className="tasks__check">
          <input type="radio" name="snapmode" checked={value.mode === 'manual'} onChange={() => onChange({ ...value, mode: 'manual', update: false })} />
          <span>{t('snapStart.modeManual')}</span>
        </label>
        <label className="tasks__check">
          <input type="radio" name="snapmode" checked={value.mode === 'prepare'} onChange={() => onChange({ ...value, mode: 'prepare', update: false })} />
          <span>{pt('modePrepare')}</span>
        </label>
      </div>
      {value.mode === 'manual' && <p className="tasks__field-hint">{t('snapStart.manualHint')}</p>}
      {value.mode === 'prepare' && <p className="tasks__field-hint">{pt('prepareHint')}</p>}

      <label className="tasks__field tform__wide">
        <span className="tasks__label">{t('snapStart.start')}</span>
        <select value={value.snapId} onChange={(e) => pickSnap(e.target.value)} disabled={items === null}>
          <option value="">{t(platform === 'web' ? 'snapStart.cleanWeb' : 'snapStart.clean')}</option>
          {usable.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} — {snapshotVersionText(s, builds) || '—'} · {new Date(s.updatedAt).toLocaleDateString()}
            </option>
          ))}
        </select>
        <span className="tasks__field-hint">
          {items === null
            ? t('workspace.snapshotsLoading')
            : usable.length === 0
              ? t('snapStart.none')
              : t('snapStart.hint')}
          {others > 0 ? ` ${fill(t('snapStart.otherDisplay'), { n: others, d: display })}` : ''}
        </span>
      </label>

      {chosen && (
        <div className="tform__snapinfo">
          <span><b>{t('snap.factVersion')}</b> {snapshotVersionText(chosen, builds) || '—'}</span>
          <span><b>{t('snap.factEnv')}</b> {snapshotEnvText(chosen)}</span>
          <span><b>{t('snap.colSize')}</b> {mb(chosen.sizeBytes)}</span>
          {chosen.notes && <span className="tform__snapnotes">{chosen.notes}</span>}
          {chosen.platform !== 'web' && <span className="tasks__field-hint">{t('snapStart.lockedBuild')}</span>}
        </div>
      )}

      {value.mode === 'test' && chosen && (
        <label className="tasks__check">
          <input type="checkbox" checked={value.update} onChange={(e) => onChange({ ...value, update: e.target.checked })} />
          <span>{t('snapStart.update')}</span>
        </label>
      )}
      {value.mode === 'test' && !chosen && <p className="tasks__field-hint">{t('snapStart.autoSave')}</p>}

      {(value.mode === 'manual' || value.mode === 'prepare') && (
        <div className="tform__grid">
          <label className="tasks__field tform__wide">
            <span className="tasks__label">{t('snap.fieldName')} *</span>
            <input value={value.name} maxLength={80} placeholder={t('snapStart.namePlaceholder')} onChange={(e) => onChange({ ...value, name: e.target.value })} />
          </label>
          {platform === 'web' && (
            <label className="tasks__field">
              <span className="tasks__label">{t('snap.fieldWebVersion')}</span>
              <input value={value.webVersion} maxLength={80} placeholder={t('snap.webVersionHint')} onChange={(e) => onChange({ ...value, webVersion: e.target.value })} />
            </label>
          )}
          {value.mode === 'manual' && (
            <label className="tasks__field">
              <span className="tasks__label">{t('snapStart.minutes')}</span>
              <select value={value.minutes} onChange={(e) => onChange({ ...value, minutes: Number(e.target.value) })}>
                {[15, 30, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{fill(t('snapStart.minutesN'), { n: m })}</option>)}
              </select>
            </label>
          )}
          <label className="tasks__field tform__wide">
            <span className="tasks__label">{t('snap.fieldNotes')}</span>
            <textarea value={value.notes} maxLength={500} rows={2} onChange={(e) => onChange({ ...value, notes: e.target.value })} />
          </label>
        </div>
      )}
    </div>
  );
}
