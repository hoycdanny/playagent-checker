import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiGet, apiPost, apiPut, apiDelete, type ListResponse } from '../api/client.ts';
import { useQuery } from '../api/useQuery.ts';
import { useI18n } from '../i18n/I18nProvider.tsx';
import { type AppRef } from '../components/AppRef.tsx';
import { ControlSchemePicker } from '../components/controls/ControlSchemePicker.tsx';
import { applyControls, readControls } from '../components/controls/controlsYaml.ts';
import { applyKeys, readKeys, type CaseKey } from '../components/controls/keysYaml.ts';
import { CaseVersions } from '../components/cases/CaseVersions.tsx';
import { CaseOverviewTable, type CaseOverviewItem } from '../components/cases/CaseOverviewTable.tsx';
import { ExcelImport } from '../components/cases/ExcelImport.tsx';
import { AcceptanceEditor } from '../components/cases/AcceptanceEditor.tsx';
import { DomStepsHelper } from '../components/cases/DomStepsHelper.tsx';
import { type DraftSpec, emptyDraftSpec, acceptanceToPayload } from '../components/cases/acceptanceSpec.ts';
import { readNl, writeNl } from '../components/cases/nlYaml.ts';
import { loc5 } from '../i18n/locale5.ts';
import { reportLang } from '../components/report/reportText.ts';
import './ListPage.css';
import './CasesPage.css';
import './TasksPage.css';

type AppRecord = AppRef;
interface CaseSummary {
  id: string;
  app: string;
  name: string;
  /** 目前使用中的版本號。 */
  version?: string;
}

type Mode = 'nl' | 'yaml' | 'excel';

/**
 * 測試案例頁。
 *
 * 傳入 appId 時進入「嵌入模式」:同一份版面嵌在應用工作區的案例分頁裡,
 * 只是鎖定單一應用 —— 省掉頁標題與應用下拉,其餘排版與這頁完全一致
 * (刻意共用同一個元件,而不是在工作區再寫一份清單)。
 */
export default function CasesPage({ appId: lockedApp }: { appId?: string } = {}) {
  const { t, locale } = useI18n();
  const lang = reportLang(locale);
  const embedded = Boolean(lockedApp);
  const casesQuery = useQuery<ListResponse<CaseSummary>>('cases', () =>
    apiGet<ListResponse<CaseSummary>>('/cases'),
  );
  // 專業總覽:解析後的案例設定 + 執行統計(GET /cases/overview)。
  const overviewQuery = useQuery<{ items: CaseOverviewItem[] }>('casesOverview', () =>
    apiGet<{ items: CaseOverviewItem[] }>('/cases/overview'),
  );
  const overview = (overviewQuery.data?.items ?? []).filter(
    (c) => !lockedApp || c.app === lockedApp,
  );
  const refetchAll = () => {
    casesQuery.refetch();
    overviewQuery.refetch();
  };
  const appsQuery = useQuery<ListResponse<AppRecord>>('apps', () =>
    apiGet<ListResponse<AppRecord>>('/apps'),
  );

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('nl');
  const [appId, setAppId] = useState(lockedApp ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  // 結構化驗收標準 + 草擬模型 + 可收合備註(「精準草擬」)。
  const [draftSpec, setDraftSpec] = useState<DraftSpec>(emptyDraftSpec());
  // 自然語言分頁有改動、但還沒套用到 YAML(還沒按「AI 草擬 / 編修」)。
  // 儲存時要先套用,否則改了也存不進去(issue #8:改了測試項目,儲存變更沒有作用)。
  const [nlDirty, setNlDirty] = useState(false);
  const [yaml, setYaml] = useState('');
  // 操作行為(undefined = 未指定,執行時用 App 類型建議);與 YAML 的 controls: 欄位雙向同步。
  const [controls, setControls] = useState<string[] | undefined>(undefined);
  // 按鍵對應(鍵盤 / 滑鼠每個鍵的用途);與 YAML 的 keys: 區塊雙向同步。
  const [keys, setKeys] = useState<CaseKey[]>([]);
  /** 從 YAML 同步操作行為與按鍵對應。 */
  const syncFromYaml = (y: string) => {
    setControls(readControls(y));
    setKeys(readKeys(y) ?? []);
  };
  /** 把操作行為與按鍵對應寫回 YAML。 */
  const withControls = (y: string) => applyKeys(applyControls(y, controls), keys);
  const [drafting, setDrafting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);

  const editing = editingId != null;
  // 從記憶地圖範本帶入的基礎 YAML(供「範本感知 AI 編修」);null 表示非範本流程。
  const [baseYaml, setBaseYaml] = useState<string | null>(null);
  // 停在自然語言分頁、而且有改動還沒寫進 YAML。
  //  - 一般情況(nlDirect):描述 / 測試項目表直接寫進 YAML 再存,不經 AI(issue #8)。
  //  - 記憶地圖範本的微調(baseYaml):描述是給 AI 的微調指令,要先請 AI 套用再存。
  const nlChanged = mode === 'nl' && nlDirty;
  const nlDirect = nlChanged && !baseYaml;
  const nlPending = nlChanged && (nlDirect || description.trim() !== '');
  /** YAML → 自然語言分頁的描述 / 測試項目表 / 備註(不經 AI)。 */
  const loadNl = (y: string) => {
    const nl = readNl(y);
    setDescription(nl.description);
    setDraftSpec((d) => ({ ...d, acceptance: nl.items, note: nl.note }));
    setNlDirty(false);
  };
  /** 自然語言分頁的內容直接寫回 YAML(不經 AI);回寫好的 YAML。 */
  const nlToYaml = (y: string) =>
    writeNl(y, { description, items: draftSpec.acceptance, note: draftSpec.note }, loc5(locale), { name, app: appId });
  const [searchParams, setSearchParams] = useSearchParams();

  function resetForm() {
    setEditingId(null);
    setMode('nl');
    setAppId(lockedApp ?? '');
    setName('');
    setDescription('');
    setDraftSpec(emptyDraftSpec());
    setNlDirty(false);
    setYaml('');
    setControls(undefined);
    setKeys([]);
    setBaseYaml(null);
    setError(null);
  }

  // 記憶地圖「使用範本」會帶 ?tpl=<base64>&app=&name= 進來:開表單並預填範本為基礎。
  useEffect(() => {
    const tpl = searchParams.get('tpl');
    if (!tpl) return;
    try {
      const decoded = decodeURIComponent(atob(tpl));
      const app = searchParams.get('app') ?? '';
      const nm = searchParams.get('name') ?? t('cases.templateDefaultName');
      resetForm();
      setAppId(app);
      setName(nm);
      setYaml(decoded);
      syncFromYaml(decoded);
      setBaseYaml(decoded);
      setMode('nl'); // 停在自然語言分頁,讓使用者輸入微調指令做範本感知編修
      setShowForm(true);
    } catch {
      /* 範本解析失敗則忽略 */
    }
    // 清掉 query,避免重整或返回時重複帶入。
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // 表單 inline 展開於頁面上方;開啟時捲動到表單,避免從下方按「編輯」看不到而誤操作。
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (showForm) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [showForm]);

  function openCreate() {
    resetForm();
    setShowForm(true);
  }

  async function openEdit(c: CaseSummary) {
    resetForm();
    setEditingId(c.id);
    setAppId(c.app);
    setName(c.name);
    setMode('yaml');
    setShowForm(true);
    // 讀既有 YAML 供編輯
    try {
      const detail = await apiGet<{ yaml: string }>(
        `/cases/${encodeURIComponent(c.app)}/${encodeURIComponent(c.id)}`,
      );
      setYaml(detail.yaml);
      syncFromYaml(detail.yaml);
      // 自然語言分頁帶出目前案例的描述與測試項目,使用者改完可以直接存(issue #8)。
      loadNl(detail.yaml);
    } catch {
      setError(t('page.loadError'));
    }
  }

  async function onDelete(c: CaseSummary) {
    if (!window.confirm(t('cases.deleteConfirm'))) return;
    setBusyId(c.id);
    try {
      await apiDelete(
        `/cases/${encodeURIComponent(c.app)}/${encodeURIComponent(c.id)}`,
      );
      refetchAll();
    } finally {
      setBusyId(null);
    }
  }

  // 案例用複合鍵(app/id)識別。
  const caseKey = (c: CaseSummary) => `${c.app}/${c.id}`;

  // 批次刪除:對勾選的案例逐一呼單筆刪除。
  async function onBatchDelete() {
    if (selectedKeys.size === 0) return;
    if (!window.confirm(t('cases.batchDeleteConfirm').replace('{n}', String(selectedKeys.size)))) return;
    setBatchDeleting(true);
    try {
      await Promise.all(
        cases
          .filter((c) => selectedKeys.has(caseKey(c)))
          .map((c) =>
            apiDelete(`/cases/${encodeURIComponent(c.app)}/${encodeURIComponent(c.id)}`).catch(() => {}),
          ),
      );
      setSelectedKeys(new Set());
      refetchAll();
    } finally {
      setBatchDeleting(false);
    }
  }

  const apps = appsQuery.data?.items ?? [];
  // 嵌入模式只看這個應用的案例(/cases/overview 沒有 app 參數,在前端篩)。
  const cases = (casesQuery.data?.items ?? []).filter((c) => !lockedApp || c.app === lockedApp);
  const appById = useMemo(() => {
    const m = new Map<string, AppRecord>();
    for (const a of apps) m.set(a.id, a);
    return m;
  }, [apps]);

  async function onDraft() {
    await runDraft();
  }

  /** 把自然語言分頁的內容套用成 YAML。成功回套用後的 YAML(已含操作行為 / 按鍵),失敗回 null。 */
  async function runDraft(): Promise<string | null> {
    if (!appId) {
      setError(t('cases.needApp'));
      return null;
    }
    setError(null);
    setDrafting(true);
    try {
      const acceptance = acceptanceToPayload(draftSpec.acceptance);
      // 編輯既有案例:以目前的 YAML 為基礎修改,不要從頭重寫(否則原本的設定會不見)。
      const base = baseYaml ?? (editingId && yaml.trim() ? yaml : null);
      const res = await apiPost<{ yaml: string }>('/cases/draft', {
        description,
        appId,
        // 有範本基礎時走「範本感知編修」(後端據此以既有範本為基礎修改)。
        ...(base ? { baseYaml: base } : {}),
        // 使用者選的草擬模型 + 結構化驗收標準 + 備註(「精準草擬」)。
        ...(draftSpec.model ? { model: draftSpec.model } : {}),
        ...(acceptance.length > 0 ? { acceptance } : {}),
        ...(draftSpec.note.trim() ? { note: draftSpec.note } : {}),
      });
      // 使用者還沒自己勾操作方式 / 填按鍵:採用 AI 依遊戲操作說明寫的 controls / keys(之後仍可在下方修改)。
      const nextControls = controls ?? readControls(res.yaml);
      const nextKeys = keys.length ? keys : (readKeys(res.yaml) ?? []);
      setControls(nextControls);
      setKeys(nextKeys);
      let drafted = applyKeys(applyControls(res.yaml, nextControls), nextKeys);
      // AI 草擬不會寫 dom:;使用者已經加好的 DOM 步驟要保留下來。
      const domBlock = /^dom:[^\n]*\n(?:(?:[ \t]+[^\n]*|[ \t]*)\n?)*/m.exec(yaml)?.[0];
      if (domBlock && !/^dom:/m.test(drafted)) drafted = `${drafted.replace(/\s+$/, '')}\n${domBlock.replace(/\s+$/, '')}\n`;
      setYaml(drafted);
      setBaseYaml(drafted); // 編修後的結果成為下一輪微調的新基礎
      setNlDirty(false);
      setMode('yaml'); // 草擬完成後切到 YAML 供審閱/修改
      return drafted;
    } catch {
      setError(t('cases.draftError'));
      return null;
    } finally {
      setDrafting(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!appId) {
      setError(t('cases.needApp'));
      return;
    }
    let toSave = withControls(yaml);
    if (nlDirect) {
      // 自然語言分頁的內容直接寫進 YAML 再存(不經 AI)。
      toSave = withControls(nlToYaml(yaml));
    } else if (nlPending) {
      // 範本微調指令:先請 AI 套用(套用結果已含操作行為 / 按鍵)。
      const drafted = await runDraft();
      if (!drafted) return;
      toSave = drafted;
    }
    setSaving(true);
    setError(null);
    try {
      if (editingId) {
        await apiPut(
          `/cases/${encodeURIComponent(appId)}/${encodeURIComponent(editingId)}`,
          { name, yaml: toSave },
        );
      } else {
        await apiPost('/cases', { app: appId, name, yaml: toSave });
      }
      setShowForm(false);
      resetForm();
      refetchAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`listpage listpage--wide${embedded ? ' listpage--embed' : ''}`}>
      <header className="listpage__header cases__header">
        {!embedded && <h1 className="listpage__title">{t('page.cases.title')}</h1>}
        <span className="cases__header-actions">
          {selectedKeys.size > 0 && (
            <button
              type="button"
              className="tasks__batch-delete"
              onClick={onBatchDelete}
              disabled={batchDeleting}
            >
              {batchDeleting
                ? t('tasks.batchDeleting')
                : t('tasks.batchDelete').replace('{n}', String(selectedKeys.size))}
            </button>
          )}
          {!showForm && (
            <button
              type="button"
              className="cases__create-btn"
              onClick={openCreate}
            >
              {t('cases.create')}
            </button>
          )}
        </span>
      </header>

      {showForm && (
        <form ref={formRef} className="cases__form" onSubmit={onSubmit}>
          {editing && <h2 className="cases__form-title">{t('cases.editTitle')}</h2>}
          <div className="cases__row">
            {/* 嵌入工作區時應用已鎖定,不顯示這個下拉 */}
            {!embedded && (
              <label className="cases__field">
                <span className="cases__label">{t('cases.app')}</span>
                {/* 編輯時 App 固定(案例 key 綁定 app),不可改 */}
                <select
                  value={appId}
                  onChange={(e) => setAppId(e.target.value)}
                  disabled={editing}
                >
                  <option value="">—</option>
                  {apps.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {/* Excel 匯入:名稱取自每一列,不用這個欄位 */}
            {mode !== 'excel' && (
              <label className="cases__field cases__field--grow">
                <span className="cases__label">{t('cases.name')}</span>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
          </div>

          <div className="cases__tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'nl'}
              className={`cases__tab ${mode === 'nl' ? 'cases__tab--active' : ''}`}
              onClick={() => {
                // 從 YAML 分頁切回來:自然語言分頁跟著目前的 YAML(沒改過才同步,不蓋掉還沒存的輸入)。
                if (mode !== 'nl' && !nlDirty && !baseYaml && yaml.trim()) loadNl(yaml);
                setMode('nl');
              }}
            >
              {t('cases.tabNL')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'yaml'}
              className={`cases__tab ${mode === 'yaml' ? 'cases__tab--active' : ''}`}
              onClick={() => {
                // 自然語言分頁改過:切到 YAML 分頁時直接寫進 YAML,兩個分頁看到的內容一致。
                if (nlDirect) {
                  const y = nlToYaml(yaml);
                  setYaml(y);
                  syncFromYaml(y);
                  setNlDirty(false);
                }
                setMode('yaml');
              }}
            >
              {t('cases.tabYaml')}
            </button>
            {/* 從 Excel 匯入只用於新建(一次建立多個案例) */}
            {!editing && (
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'excel'}
                className={`cases__tab ${mode === 'excel' ? 'cases__tab--active' : ''}`}
                onClick={() => setMode('excel')}
              >
                {t('cases.tabExcel')}
              </button>
            )}
          </div>

          {mode === 'excel' ? (
            <ExcelImport
              appId={appId}
              controls={controls}
              keys={keys}
              lang={lang}
              onCreated={(allOk) => {
                refetchAll();
                if (allOk) {
                  setShowForm(false);
                  resetForm();
                }
              }}
            />
          ) : mode === 'nl' ? (
            <div className="cases__field">
              {baseYaml && (
                <p className="cases__tpl-note">{t('cases.fromTemplate')}</p>
              )}
              <span className="cases__label">
                {baseYaml ? t('cases.refineInstruction') : t('cases.describe')}
              </span>
              <textarea
                className="cases__textarea"
                rows={4}
                value={description}
                onChange={(e) => { setDescription(e.target.value); setNlDirty(true); }}
                placeholder={baseYaml ? t('cases.refineHint') : t('cases.describeHint')}
              />
              {/* 範本感知編修流程不顯示結構化驗收編輯器(以既有範本為主);一般草擬才顯示 */}
              {!baseYaml && (
                <AcceptanceEditor lang={lang} value={draftSpec} onChange={(v) => { setDraftSpec(v); setNlDirty(true); }} />
              )}
              <div className="cases__draft-row">
                <button
                  type="button"
                  className="cases__draft-btn"
                  onClick={onDraft}
                  disabled={
                    drafting ||
                    (!baseYaml && !description.trim() && draftSpec.acceptance.length === 0)
                  }
                >
                  {drafting
                    ? t('cases.drafting')
                    : baseYaml
                      ? t('cases.refine')
                      : t('cases.draft')}
                </button>
              </div>
            </div>
          ) : (
            <label className="cases__field">
              <span className="cases__label">{t('cases.yamlLabel')}</span>
              {/* 使用者內容,逐字呈現、不翻譯(Req 10.10) */}
              <textarea
                className="cases__textarea cases__textarea--mono"
                rows={12}
                value={yaml}
                onChange={(e) => {
                  setYaml(e.target.value);
                  syncFromYaml(e.target.value);
                }}
                spellCheck={false}
              />
            </label>
          )}

          <ControlSchemePicker
            value={controls}
            genre={appById.get(appId)?.genre}
            platform={appById.get(appId)?.platform}
            onChange={(ids) => {
              setControls(ids);
              setYaml((y) => applyControls(y, ids));
            }}
            keys={keys}
            onKeysChange={(next) => {
              setKeys(next);
              setYaml((y) => applyKeys(y, next));
            }}
          />

          {(appById.get(appId)?.platform === 'web' || /^dom:/m.test(yaml)) && (
            <DomStepsHelper
              yaml={yaml}
              onYaml={(y) => { setYaml(y); syncFromYaml(y); setMode('yaml'); }}
              lang={lang}
              isWeb={appById.get(appId)?.platform === 'web'}
            />
          )}

          {error && (
            <p className="cases__error" role="alert">
              {error}
            </p>
          )}

          {editingId && (
            <CaseVersions
              app={appId}
              caseId={editingId}
              onActivated={(v) => {
                setName(v.name);
                setYaml(v.yaml);
                syncFromYaml(v.yaml);
                setMode('yaml');
                refetchAll();
              }}
            />
          )}

          <div className="cases__actions">
            <button
              type="button"
              className="cases__cancel"
              onClick={() => {
                setShowForm(false);
                resetForm();
              }}
            >
              {t('cases.cancel')}
            </button>
            {mode !== 'excel' && (
            <button
              type="submit"
              className="cases__submit"
              disabled={saving || drafting || (!yaml.trim() && !nlPending) || !name.trim()}
            >
              {saving
                ? t('cases.saving')
                : drafting
                  ? t('cases.drafting')
                  : nlPending && !nlDirect
                    ? t('cases.applyAndSave')
                    : editing
                      ? t('cases.saveEdit')
                      : t('cases.save')}
            </button>
            )}
          </div>
          {/* 不能存時說明原因(原本只是按鈕變灰,使用者不知道為什麼)。 */}
          {mode !== 'excel' && !saving && !drafting && (!name.trim() || (!yaml.trim() && !nlPending)) && (
            <p className="cases__save-hint" role="status">
              {!name.trim() ? t('cases.needName') : t('cases.emptyYamlHint')}
            </p>
          )}
          {nlPending && !nlDirect && !saving && !drafting && (
            <p className="cases__save-hint" role="status">{t('cases.applyAndSaveHint')}</p>
          )}
        </form>
      )}

      {overviewQuery.loading && !overviewQuery.data ? (
        <div className="listpage__skeleton" aria-hidden="true">
          <div className="listpage__skeleton-row" />
          <div className="listpage__skeleton-row" />
        </div>
      ) : overviewQuery.error && !overviewQuery.data ? (
        <p className="listpage__error" role="alert">
          {t('page.loadError')}
        </p>
      ) : overview.length === 0 ? (
        <div className="listpage__empty">
          <p>{t('page.cases.empty')}</p>
        </div>
      ) : (
        <CaseOverviewTable
          items={overview}
          appLookup={(id) => appById.get(id)}
          selected={selectedKeys}
          onToggleSelect={(k, checked) =>
            setSelectedKeys((prev) => {
              const next = new Set(prev);
              if (checked) next.add(k);
              else next.delete(k);
              return next;
            })
          }
          onEdit={(c) => void openEdit(c)}
          onDelete={(c) => void onDelete(c)}
          busyId={busyId}
        />
      )}
    </section>
  );
}
