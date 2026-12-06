import { useState } from 'react';
import { apiGet, apiPut } from '../../api/client.ts';
import { useQuery } from '../../api/useQuery.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { useAuth } from '../../auth/AuthProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang, type RLang } from '../report/reportText.ts';

/**
 * 每月預算(費用分析頁):
 *  - 平台管理員:各租戶的上限與本月花費;可切換查看 / 分配任一租戶的專案預算。
 *  - 租戶管理員:自己租戶的上限(唯讀)與各專案預算。
 * 送出測試時後端會擋掉超出預算的、並把單次預算壓到剩餘以內。
 */
interface AppRow { appId: string; name: string; exists: boolean; budgetUsd: number | null; spentUsd: number; reservedUsd: number; runs: number; running: number }
interface BudgetView { month: string; tenantId: string; capUsd: number | null; spentUsd: number; reservedUsd: number; allocatedUsd: number; runs: number; apps: AppRow[] }
interface TenantRow { tenantId: string; capUsd: number | null; spentUsd?: number; reservedUsd?: number; runs?: number; error?: string }

const T = {
  title: ['本月預算({m})', 'Budget this month ({m})', '本月预算({m})', '今月の予算({m})', '이번 달 예산({m})'],
  hint: [
    '花費 = 本月建立的測試總費用(台北時間,算法同下方測試費用)。「保留」是執行中測試還可能再花的金額。預算用完時無法送出新測試;還有剩時,每次測試的單次預算會自動壓到剩餘以內,到了就停止。',
    'Spend = total cost of tests created this month (Taipei time, same method as testing cost below). “Reserved” is what running tests may still spend. When a budget is used up new tests cannot be submitted; otherwise each test’s own budget is capped to what remains and it stops there.',
    '花费 = 本月建立的测试总费用(台北时间,算法同下方测试费用)。“保留”是运行中测试还可能再花的金额。预算用完时无法送出新测试;还有剩时,每次测试的单次预算会自动压到剩余以内,到了就停止。',
    '費用 = 今月作成したテストの合計費用(台北時間、下のテスト費用と同じ計算)。「確保」は実行中のテストがまだ使う可能性のある金額です。予算を使い切ると新しいテストは送信できません。残りがある場合、各テストの予算は残額以内に自動で抑えられ、到達すると停止します。',
    '비용 = 이번 달 생성된 테스트의 총비용(타이베이 시간, 아래 테스트 비용과 같은 방식). "예약"은 실행 중인 테스트가 더 쓸 수 있는 금액입니다. 예산을 다 쓰면 새 테스트를 제출할 수 없고, 남아 있으면 테스트별 예산이 남은 금액 이내로 자동 제한되어 도달 시 중지됩니다.',
  ],
  tenantsTitle: ['各租戶上限', 'Tenant caps', '各租户上限', 'テナント別の上限', '테넌트별 상한'],
  tenant: ['租戶', 'Tenant', '租户', 'テナント', '테넌트'],
  cap: ['每月上限', 'Monthly cap', '每月上限', '月の上限', '월 상한'],
  capOf: ['租戶上限', 'Tenant cap', '租户上限', 'テナント上限', '테넌트 상한'],
  capSetBy: ['由平台管理員設定', 'Set by the platform admin', '由平台管理员设置', 'プラットフォーム管理者が設定', '플랫폼 관리자가 설정'],
  noCap: ['不設上限', 'No cap', '不设上限', '上限なし', '상한 없음'],
  noBudget: ['不設預算', 'No budget', '不设预算', '予算なし', '예산 없음'],
  spent: ['本月已花', 'Spent', '本月已花', '今月の使用額', '이번 달 사용'],
  reserved: ['保留', 'Reserved', '保留', '確保', '예약'],
  remaining: ['剩餘', 'Remaining', '剩余', '残り', '남음'],
  allocated: ['已分給專案', 'Allocated to projects', '已分给项目', 'プロジェクトに割り当て済み', '프로젝트에 배정'],
  overAllocated: ['分給專案的總額超過租戶上限;送出時兩層都會檢查,先用完的那層會先擋。', 'Project budgets add up to more than the tenant cap; both are checked at submit and whichever runs out first blocks.', '分给项目的总额超过租户上限;送出时两层都会检查,先用完的那层会先挡。', 'プロジェクト予算の合計がテナント上限を超えています。送信時は両方が確認され、先に尽きた方で止まります。', '프로젝트 예산 합계가 테넌트 상한을 넘습니다. 제출 시 둘 다 확인하며 먼저 소진된 쪽에서 막힙니다.'],
  project: ['專案', 'Project', '项目', 'プロジェクト', '프로젝트'],
  budget: ['每月預算', 'Monthly budget', '每月预算', '月の予算', '월 예산'],
  runs: ['次數', 'Runs', '次数', '回数', '횟수'],
  usage: ['使用率', 'Used', '使用率', '使用率', '사용률'],
  save: ['儲存', 'Save', '保存', '保存', '저장'],
  edit: ['調整', 'Edit', '调整', '変更', '수정'],
  cancel: ['取消', 'Cancel', '取消', 'キャンセル', '취소'],
  view: ['查看', 'View', '查看', '表示', '보기'],
  viewing: ['正在看', 'Viewing', '正在看', '表示中', '보는 중'],
  deleted: ['(已刪除)', '(deleted)', '(已删除)', '(削除済み)', '(삭제됨)'],
  saved: ['已更新', 'Saved', '已更新', '更新しました', '저장했습니다'],
  invalid: ['請輸入大於 0 的金額,或留空表示不設', 'Enter an amount above 0, or leave blank for none', '请输入大于 0 的金额,或留空表示不设', '0 より大きい金額を入力するか、空欄で「なし」にしてください', '0보다 큰 금액을 입력하거나 비워 두면 설정 안 함'],
  loadError: ['無法讀取預算:{msg}', 'Could not read budgets: {msg}', '无法读取预算:{msg}', '予算を読み取れません:{msg}', '예산을 읽을 수 없습니다: {msg}'],
  noProjects: ['這個租戶還沒有專案。', 'This tenant has no projects yet.', '这个租户还没有项目。', 'このテナントにはまだプロジェクトがありません。', '이 테넌트에는 아직 프로젝트가 없습니다.'],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);
const usd = (n: number | null | undefined) => (typeof n === 'number' ? `$${n.toFixed(2)}` : '—');

function Bar({ used, budget }: { used: number; budget: number | null }) {
  if (!budget) return <span className="budget__bar budget__bar--none" aria-hidden="true" />;
  const pct = Math.min(100, (used / budget) * 100);
  const cls = pct >= 100 ? ' is-over' : pct >= 80 ? ' is-warn' : '';
  return (
    <span className="budget__bar" role="img" aria-label={`${pct.toFixed(0)}%`}>
      <span className={`budget__bar-fill${cls}`} style={{ width: `${pct}%` }} />
      <span className="budget__bar-text">{pct.toFixed(0)}%</span>
    </span>
  );
}

/** 一格可編輯的金額。 */
function MoneyCell({ value, emptyLabel, editable, onSave, lang }: { value: number | null; emptyLabel: string; editable: boolean; onSave: (v: string) => Promise<void>; lang: RLang }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!editing) {
    return (
      <span className="budget__money">
        <strong>{value === null ? emptyLabel : usd(value)}</strong>
        {editable && (
          <button type="button" className="budget__link" onClick={() => { setDraft(value === null ? '' : String(value)); setErr(null); setEditing(true); }}>
            {tx('edit', lang)}
          </button>
        )}
      </span>
    );
  }
  return (
    <span className="budget__money budget__money--edit">
      <span className="budget__dollar">$</span>
      <input
        type="number"
        min="0"
        step="0.01"
        value={draft}
        autoFocus
        aria-label={tx('budget', lang)}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button
        type="button"
        className="budget__save"
        disabled={busy}
        onClick={async () => {
          const t = draft.trim();
          if (t !== '' && !(Number(t) > 0)) { setErr(tx('invalid', lang)); return; }
          setBusy(true);
          try { await onSave(t); setEditing(false); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
        }}
      >
        {tx('save', lang)}
      </button>
      <button type="button" className="budget__link" onClick={() => setEditing(false)}>{tx('cancel', lang)}</button>
      {err && <span className="budget__err" role="alert">{err}</span>}
    </span>
  );
}

export default function BudgetPanel() {
  const { locale } = useI18n();
  const lang = reportLang(locale);
  const { isAdmin, tenantId: myTenant } = useAuth();
  const [viewTenant, setViewTenant] = useState<string>(myTenant ?? '');
  const qs = isAdmin && viewTenant && viewTenant !== myTenant ? `?tenant=${encodeURIComponent(viewTenant)}` : '';
  const view = useQuery<BudgetView>(`budgets:${viewTenant}`, () => apiGet<BudgetView>(`/budgets${qs}`));
  const tenants = useQuery<{ month: string; items: TenantRow[] }>(isAdmin ? 'budgets-tenants' : 'budgets-tenants-off', () =>
    isAdmin ? apiGet('/budgets/tenants') : Promise.resolve({ month: '', items: [] }),
  );
  const [notice, setNotice] = useState<string | null>(null);

  const v = view.data;
  const committed = v ? v.spentUsd + v.reservedUsd : 0;

  async function saveCap(tenantId: string, raw: string) {
    await apiPut('/budgets/tenant', { tenantId, monthlyUsd: raw === '' ? null : Number(raw) });
    setNotice(tx('saved', lang));
    tenants.refetch();
    view.refetch();
  }
  async function saveApp(appId: string, raw: string) {
    await apiPut(`/budgets/apps/${encodeURIComponent(appId)}${qs}`, { monthlyUsd: raw === '' ? null : Number(raw) });
    setNotice(tx('saved', lang));
    view.refetch();
  }

  return (
    <div className="cost__card budget" aria-labelledby="budget-title">
      <div className="cost__card-head">
        <h2 id="budget-title" className="cost__section-title">{tx('title', lang).replace('{m}', v?.month ?? '')}</h2>
      </div>
      <p className="cost__muted">{tx('hint', lang)}</p>
      {notice && <p className="cost__note" role="status">{notice}</p>}

      {/* 平台管理員:各租戶上限 */}
      {isAdmin && (
        <div className="cost__table-wrap">
          <h3 className="budget__sub">{tx('tenantsTitle', lang)}</h3>
          <table className="cost__table">
            <thead>
              <tr>
                <th scope="col">{tx('tenant', lang)}</th>
                <th scope="col">{tx('cap', lang)}</th>
                <th scope="col" className="num">{tx('spent', lang)}</th>
                <th scope="col" className="num">{tx('reserved', lang)}</th>
                <th scope="col" className="num">{tx('runs', lang)}</th>
                <th scope="col">{tx('usage', lang)}</th>
                <th scope="col"><span className="visually-hidden">{tx('view', lang)}</span></th>
              </tr>
            </thead>
            <tbody>
              {(tenants.data?.items ?? []).map((r) => (
                <tr key={r.tenantId} className={r.tenantId === viewTenant ? 'budget__row--on' : undefined}>
                  <th scope="row"><code>{r.tenantId}</code></th>
                  <td><MoneyCell value={r.capUsd} emptyLabel={tx('noCap', lang)} editable onSave={(raw) => saveCap(r.tenantId, raw)} lang={lang} /></td>
                  <td className="num">{r.error ? '—' : usd(r.spentUsd)}</td>
                  <td className="num">{r.error ? '—' : usd(r.reservedUsd)}</td>
                  <td className="num">{r.runs ?? '—'}</td>
                  <td><Bar used={(r.spentUsd ?? 0) + (r.reservedUsd ?? 0)} budget={r.capUsd} /></td>
                  <td>
                    {r.tenantId === viewTenant
                      ? <span className="cost__muted">{tx('viewing', lang)}</span>
                      : <button type="button" className="budget__link" onClick={() => setViewTenant(r.tenantId)}>{tx('view', lang)}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {view.loading && !v ? (
        <div className="listpage__skeleton-row" aria-hidden="true" />
      ) : view.error && !v ? (
        <p className="cost__note cost__note--warn" role="alert">{tx('loadError', lang).replace('{msg}', view.error)}</p>
      ) : v ? (
        <>
          <div className="cost__kpis">
            <div className="cost__kpi cost__kpi--main">
              <span>{tx('capOf', lang)}{isAdmin ? ` · ${v.tenantId}` : ''}</span>
              <strong>{v.capUsd === null ? tx('noCap', lang) : usd(v.capUsd)}</strong>
              {!isAdmin && <small>{tx('capSetBy', lang)}</small>}
            </div>
            <div className="cost__kpi"><span>{tx('spent', lang)}</span><strong>{usd(v.spentUsd)}</strong><small>{tx('runs', lang)} {v.runs}</small></div>
            <div className="cost__kpi"><span>{tx('reserved', lang)}</span><strong>{usd(v.reservedUsd)}</strong></div>
            <div className="cost__kpi">
              <span>{tx('remaining', lang)}</span>
              <strong>{v.capUsd === null ? '—' : usd(Math.max(0, v.capUsd - committed))}</strong>
              <Bar used={committed} budget={v.capUsd} />
            </div>
            <div className="cost__kpi"><span>{tx('allocated', lang)}</span><strong>{usd(v.allocatedUsd)}</strong></div>
          </div>
          {v.capUsd !== null && v.allocatedUsd > v.capUsd && (
            <p className="cost__note cost__note--warn" role="status">{tx('overAllocated', lang)}</p>
          )}
          {v.apps.length === 0 ? (
            <p className="cost__muted">{tx('noProjects', lang)}</p>
          ) : (
            <div className="cost__table-wrap">
              <table className="cost__table">
                <thead>
                  <tr>
                    <th scope="col">{tx('project', lang)}</th>
                    <th scope="col">{tx('budget', lang)}</th>
                    <th scope="col" className="num">{tx('spent', lang)}</th>
                    <th scope="col" className="num">{tx('reserved', lang)}</th>
                    <th scope="col" className="num">{tx('remaining', lang)}</th>
                    <th scope="col" className="num">{tx('runs', lang)}</th>
                    <th scope="col">{tx('usage', lang)}</th>
                  </tr>
                </thead>
                <tbody>
                  {v.apps.map((a) => {
                    const c = a.spentUsd + a.reservedUsd;
                    return (
                      <tr key={a.appId}>
                        <th scope="row">{a.name}{!a.exists && <span className="cost__muted"> {tx('deleted', lang)}</span>}</th>
                        <td><MoneyCell value={a.budgetUsd} emptyLabel={tx('noBudget', lang)} editable={a.exists} onSave={(raw) => saveApp(a.appId, raw)} lang={lang} /></td>
                        <td className="num">{usd(a.spentUsd)}</td>
                        <td className="num">{usd(a.reservedUsd)}</td>
                        <td className="num">{a.budgetUsd === null ? '—' : usd(Math.max(0, a.budgetUsd - c))}</td>
                        <td className="num">{a.runs}</td>
                        <td><Bar used={c} budget={a.budgetUsd} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
