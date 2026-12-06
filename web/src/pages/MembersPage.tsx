import { useMemo, useRef, useState, type FormEvent } from 'react';
import { apiGet, apiPost, apiPut, apiDelete } from '../api/client.ts';
import { useQuery } from '../api/useQuery.ts';
import { useI18n } from '../i18n/I18nProvider.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';
import type { Role } from '../auth/cognitoClient.ts';
import { pick5 } from '../i18n/locale5.ts';
import { reportLang, type RLang } from '../components/report/reportText.ts';
import TenantsPanel, { useTenants } from '../components/members/TenantsPanel.tsx';
import './ListPage.css';
import './MembersPage.css';

interface Member {
  username: string;
  email: string | null;
  tenantId: string | null;
  enabled: boolean;
  status: string | null;
  createdAt: string | null;
  admin?: boolean;
  tenantAdmin?: boolean;
  /** 後端依群組算好的角色(舊 API 沒有 → 用 admin 推)。 */
  role?: Role;
  /** 可用專案:"*" = 全部(管理員,或還沒設定名單的舊成員)。 */
  apps?: string[] | '*';
  /** 帳號資料最後修改時間(**不是**最後登入;Cognito 不提供登入時間)。 */
  updatedAt?: string | null;
}
interface MembersResponse { items: Member[]; role?: Role; tenantId?: string }
interface MemberApps { username: string; tenantId: string; all: boolean; apps: string[]; available: Array<{ id: string; name: string }> }

const EMPTY_FORM = { email: '', password: '', tenantId: '', role: 'member' as Role };
type Filter = 'all' | 'active' | 'disabled' | 'admins';

/** 這一頁新增的文字(角色與專案分配);其餘沿用 messages.ts 的 members.* 鍵。 */
const L = {
  introPlatform: [
    '管理所有租戶的成員。角色:平台管理員(模型、系統、全部租戶)、租戶管理員(自己租戶的成員、專案分配與費用)、成員(只看得到被分配的專案)。',
    'Manage members of every tenant. Roles: platform admin (models, system, all tenants), tenant admin (their tenant’s members, project access and cost), member (sees only assigned projects).',
    '管理所有租户的成员。角色:平台管理员(模型、系统、全部租户)、租户管理员(自己租户的成员、项目分配与费用)、成员(只看得到被分配的项目)。',
    'すべてのテナントのメンバーを管理します。ロール:プラットフォーム管理者(モデル・システム・全テナント)、テナント管理者(自テナントのメンバー・プロジェクト割り当て・費用)、メンバー(割り当てられたプロジェクトのみ表示)。',
    '모든 테넌트의 구성원을 관리합니다. 역할: 플랫폼 관리자(모델·시스템·전체 테넌트), 테넌트 관리자(자기 테넌트의 구성원·프로젝트 배정·비용), 구성원(배정된 프로젝트만 표시).',
  ],
  introTenant: [
    '管理租戶 {t} 的成員,並決定每個人看得到哪些遊戲專案。',
    'Manage members of tenant {t} and choose which game projects each person can see.',
    '管理租户 {t} 的成员,并决定每个人看得到哪些游戏项目。',
    'テナント {t} のメンバーを管理し、各メンバーが見られるゲームプロジェクトを決めます。',
    '테넌트 {t}의 구성원을 관리하고 각자 볼 수 있는 게임 프로젝트를 정합니다.',
  ],
  role: ['角色', 'Role', '角色', 'ロール', '역할'],
  r_platform: ['平台管理員', 'Platform admin', '平台管理员', 'プラットフォーム管理者', '플랫폼 관리자'],
  r_tenant: ['租戶管理員', 'Tenant admin', '租户管理员', 'テナント管理者', '테넌트 관리자'],
  r_member: ['成員', 'Member', '成员', 'メンバー', '구성원'],
  projects: ['可用專案', 'Projects', '可用项目', '利用できるプロジェクト', '사용 가능 프로젝트'],
  allProjects: ['全部專案', 'All projects', '全部项目', 'すべてのプロジェクト', '모든 프로젝트'],
  nProjects: ['{n} 個專案', '{n} project(s)', '{n} 个项目', '{n} 件のプロジェクト', '프로젝트 {n}개'],
  noProjects: ['尚未分配', 'None assigned', '尚未分配', '未割り当て', '배정 없음'],
  assign: ['分配專案', 'Assign projects', '分配项目', 'プロジェクトを割り当て', '프로젝트 배정'],
  assignTitle: ['{email} 可以使用的專案', 'Projects {email} can use', '{email} 可以使用的项目', '{email} が利用できるプロジェクト', '{email}이(가) 사용할 수 있는 프로젝트'],
  assignAll: ['全部專案(包含之後新增的)', 'All projects (including ones added later)', '全部项目(包含之后新增的)', 'すべてのプロジェクト(今後追加されるものを含む)', '모든 프로젝트(이후 추가되는 것 포함)'],
  assignPick: ['只限勾選的專案', 'Only the selected projects', '只限勾选的项目', '選択したプロジェクトのみ', '선택한 프로젝트만'],
  assignEmpty: ['這個租戶還沒有任何專案。', 'This tenant has no projects yet.', '这个租户还没有任何项目。', 'このテナントにはまだプロジェクトがありません。', '이 테넌트에는 아직 프로젝트가 없습니다.'],
  assignNoteAdmin: ['管理員看得到租戶內全部專案,不需要分配。', 'Admins see every project in the tenant; no assignment needed.', '管理员看得到租户内全部项目,不需要分配。', '管理者はテナント内のすべてのプロジェクトを見られるため、割り当ては不要です。', '관리자는 테넌트의 모든 프로젝트를 볼 수 있어 배정이 필요 없습니다.'],
  save: ['儲存', 'Save', '保存', '保存', '저장'],
  close: ['關閉', 'Close', '关闭', '閉じる', '닫기'],
  saved: ['已更新 {email} 的專案,立即生效。', 'Projects for {email} updated; effective immediately.', '已更新 {email} 的项目,立即生效。', '{email} のプロジェクトを更新しました。すぐに反映されます。', '{email}의 프로젝트를 업데이트했습니다. 즉시 적용됩니다.'],
  createdAssign: ['已建立 {email}。請勾選他可以使用的專案(還沒分配前他看不到任何專案)。', 'Created {email}. Select the projects they can use (they see none until assigned).', '已建立 {email}。请勾选他可以使用的项目(还没分配前他看不到任何项目)。', '{email} を作成しました。利用できるプロジェクトを選択してください(割り当てるまでプロジェクトは表示されません)。', '{email}을(를) 만들었습니다. 사용할 프로젝트를 선택하세요(배정 전에는 프로젝트가 보이지 않습니다).'],
  roleConfirm: ['把 {email} 的角色改成「{role}」?\n角色在對方重新登入後生效(最多約 1 小時)。', 'Change {email} to “{role}”?\nIt takes effect when they sign in again (at most about an hour).', '把 {email} 的角色改成“{role}”?\n角色在对方重新登录后生效(最多约 1 小时)。', '{email} のロールを「{role}」に変更しますか?\n再ログイン後に反映されます(最大約 1 時間)。', '{email}의 역할을 "{role}"(으)로 바꿀까요?\n다시 로그인하면 적용됩니다(최대 약 1시간).'],
  roleHint: ['一般成員只看得到被分配的專案,可用應用管理與知識管理。', 'Members see only assigned projects and can use Apps and Knowledge.', '一般成员只看得到被分配的项目,可用应用管理与知识管理。', 'メンバーは割り当てられたプロジェクトのみ表示され、アプリ管理とナレッジ管理を使えます。', '구성원은 배정된 프로젝트만 보며 앱 관리와 지식 관리를 사용할 수 있습니다.'],
  legacyHint: ['舊帳號尚未設定名單,目前看得到全部專案', 'Legacy account without a list; currently sees all projects', '旧账号尚未设置名单,目前看得到全部项目', '旧アカウントはリスト未設定のため、現在すべてのプロジェクトが見えます', '기존 계정은 목록이 없어 현재 모든 프로젝트가 보입니다'],
} as const;
const lx = (k: keyof typeof L, lang: RLang) => pick5(L[k], lang);

/**
 * 產生一組符合 pool 政策(大小寫 + 數字 + 符號)的隨機密碼。
 * 用 crypto.getRandomValues,不用 Math.random —— 這是會真的被拿去登入的密碼。
 */
function generatePassword(len = 16): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*-_=+'];
  const all = sets.join('');
  const bytes = new Uint32Array(len);
  crypto.getRandomValues(bytes);
  // 先各取一個確保四類都有,再補滿剩下的長度,最後打散。
  const chars = sets.map((s, i) => s[bytes[i]! % s.length]!);
  for (let i = sets.length; i < len; i++) chars.push(all[bytes[i]! % all.length]!);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = bytes[i]! % (i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString() : '—');
const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '—';

const roleOf = (m: Member): Role => m.role ?? (m.admin ? 'platform-admin' : m.tenantAdmin ? 'tenant-admin' : 'member');

export default function MembersPage() {
  const { t, locale } = useI18n();
  const lang = reportLang(locale);
  const { isAdmin, isTenantAdmin, tenantId: myTenant, email: myEmail } = useAuth();
  const { data, loading, error, refetch } = useQuery<MembersResponse>('members', () => apiGet<MembersResponse>('/users'));
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyUser, setBusyUser] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const formRef = useRef<HTMLFormElement>(null);
  // 專案分配面板
  const [assignFor, setAssignFor] = useState<Member | null>(null);
  const [assign, setAssign] = useState<MemberApps | null>(null);
  const [assignAll, setAssignAll] = useState(false);
  const [assignSel, setAssignSel] = useState<Set<string>>(new Set());
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const assignRef = useRef<HTMLDivElement>(null);
  const tenants = useTenants(isAdmin);

  const members = data?.items ?? [];
  const isMe = (m: Member) => (m.email ?? m.username).toLowerCase() === (myEmail ?? '').toLowerCase();
  const roleLabel = (r: Role) => lx(r === 'platform-admin' ? 'r_platform' : r === 'tenant-admin' ? 'r_tenant' : 'r_member', lang);
  // 租戶管理員能指派的角色不含平台管理員。
  const assignableRoles: Role[] = isAdmin ? ['member', 'tenant-admin', 'platform-admin'] : ['member', 'tenant-admin'];

  const stats = useMemo(() => {
    const tenants = new Set(members.map((m) => m.tenantId ?? '—'));
    return {
      total: members.length,
      active: members.filter((m) => m.enabled).length,
      disabled: members.filter((m) => !m.enabled).length,
      admins: members.filter((m) => roleOf(m) !== 'member').length,
      tenants: tenants.size,
    };
  }, [members]);

  // 新增成員時可選的租戶:租戶清單(含名稱)∪ 成員身上已有的租戶。
  const tenantOptions = useMemo(() => {
    const named = new Map((tenants.data?.items ?? []).map((x) => [x.id, x.name]));
    for (const m of members) if (m.tenantId && !named.has(m.tenantId)) named.set(m.tenantId, m.tenantId);
    return [...named.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([id, name]) => ({ id, name }));
  }, [members, tenants.data]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return members.filter((m) => {
      if (filter === 'active' && !m.enabled) return false;
      if (filter === 'disabled' && m.enabled) return false;
      if (filter === 'admins' && roleOf(m) === 'member') return false;
      if (!q) return true;
      return `${m.email ?? ''} ${m.username} ${m.tenantId ?? ''}`.toLowerCase().includes(q);
    });
  }, [members, search, filter]);

  // 一般成員不應到這頁(導覽已隱藏、路由也導走;這裡再擋一次)。
  if (!isTenantAdmin) {
    return (
      <section className="listpage listpage--wide">
        <header className="listpage__header">
          <h1 className="listpage__title">{t('page.members.title')}</h1>
        </header>
        <div className="listpage__empty">
          <p>{t('members.adminOnly')}</p>
        </div>
      </section>
    );
  }

  function openForm() {
    setForm({ ...EMPTY_FORM, password: generatePassword(), tenantId: isAdmin ? (tenantOptions[0]?.id ?? '') : (myTenant ?? '') });
    setFormError(null);
    setShowForm(true);
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  }

  async function openAssign(m: Member, note?: string) {
    setAssignFor(m);
    setAssign(null);
    setAssignError(null);
    if (note) setNotice(note);
    setTimeout(() => assignRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
    try {
      const r = await apiGet<MemberApps>(`/users/${encodeURIComponent(m.username)}/apps`);
      setAssign(r);
      setAssignAll(r.all);
      setAssignSel(new Set(r.apps));
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveAssign() {
    if (!assignFor) return;
    setAssignBusy(true);
    setAssignError(null);
    try {
      await apiPut(`/users/${encodeURIComponent(assignFor.username)}/apps`, { apps: assignAll ? '*' : [...assignSel] });
      setNotice(lx('saved', lang).replace('{email}', assignFor.email ?? assignFor.username));
      setAssignFor(null);
      refetch();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : String(err));
    } finally {
      setAssignBusy(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const created = await apiPost<Member>('/users', {
        email: form.email.trim(),
        password: form.password,
        ...(isAdmin ? { tenantId: form.tenantId.trim() } : {}),
        role: form.role,
      });
      const email = form.email.trim();
      setForm(EMPTY_FORM);
      setShowForm(false);
      refetch();
      // 新的一般成員還沒有任何專案:直接打開分配面板。
      if (form.role === 'member') {
        void openAssign({ ...created, username: created.username ?? email, email: created.email ?? email }, lx('createdAssign', lang).replace('{email}', email));
      } else {
        setNotice(t('members.resetDone').replace('{email}', email));
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  /** 包一層:統一的忙碌狀態、錯誤顯示與重新整理。 */
  async function run(m: Member, fn: () => Promise<void>, done?: string) {
    setActionError(null);
    setNotice(null);
    setBusyUser(m.username);
    try {
      await fn();
      if (done) setNotice(done);
      refetch();
    } catch (err) {
      setActionError(t('members.actionFailed').replace('{msg}', err instanceof Error ? err.message : String(err)));
    } finally {
      setBusyUser(null);
    }
  }

  function onToggle(m: Member) {
    const label = m.email ?? m.username;
    if (m.enabled && !window.confirm(t('members.disableConfirm').replace('{email}', label))) return;
    void run(m, async () => {
      await apiPost(`/users/${encodeURIComponent(m.username)}/${m.enabled ? 'disable' : 'enable'}`, {});
    });
  }

  function onSetRole(m: Member, role: Role) {
    if (role === roleOf(m)) return;
    const label = m.email ?? m.username;
    if (!window.confirm(lx('roleConfirm', lang).replace('{email}', label).replace('{role}', roleLabel(role)))) return;
    void run(m, async () => {
      await apiPost(`/users/${encodeURIComponent(m.username)}/role`, { role });
    });
  }

  function onResetPassword(m: Member) {
    const label = m.email ?? m.username;
    const suggested = generatePassword();
    const next = window.prompt(t('members.resetPasswordPrompt').replace('{email}', label), suggested);
    if (next === null) return;
    if (next.trim().length < 8) {
      setActionError(t('members.passwordHint'));
      return;
    }
    void run(
      m,
      async () => {
        await apiPost(`/users/${encodeURIComponent(m.username)}/password`, { password: next.trim() });
      },
      t('members.resetDone').replace('{email}', label),
    );
  }

  function onChangeTenant(m: Member) {
    const label = m.email ?? m.username;
    const next = window.prompt(t('members.changeTenantPrompt').replace('{email}', label), m.tenantId ?? '');
    if (next === null) return;
    const tenantId = next.trim();
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(tenantId)) {
      setActionError(t('members.changeTenantPrompt').replace('{email}', label));
      return;
    }
    void run(m, async () => {
      await apiPut(`/users/${encodeURIComponent(m.username)}`, { tenantId });
    });
  }

  function onDelete(m: Member) {
    const label = m.email ?? m.username;
    const typed = window.prompt(t('members.deleteConfirm').replace('{email}', label));
    if (typed === null) return;
    if (typed.trim().toLowerCase() !== label.toLowerCase()) {
      setActionError(t('members.deleteMismatch'));
      return;
    }
    void run(m, async () => {
      await apiDelete(`/users/${encodeURIComponent(m.username)}`);
    });
  }

  function copyPassword() {
    void navigator.clipboard?.writeText(form.password);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const projectsText = (m: Member) => {
    if (roleOf(m) !== 'member' || m.apps === '*' || m.apps === undefined) return lx('allProjects', lang);
    return m.apps.length === 0 ? lx('noProjects', lang) : lx('nProjects', lang).replace('{n}', String(m.apps.length));
  };

  return (
    <section className="listpage listpage--wide members">
      <header className="listpage__header members__header">
        <div>
          <h1 className="listpage__title">{t('page.members.title')}</h1>
          <p className="members__intro">
            {isAdmin ? lx('introPlatform', lang) : lx('introTenant', lang).replace('{t}', myTenant ?? '')}
          </p>
        </div>
        {!showForm && (
          <button type="button" className="members__add-btn" onClick={openForm}>
            {t('members.add')}
          </button>
        )}
      </header>

      <div className="members__stats">
        <div className="members__stat"><b>{stats.total}</b><span>{t('members.statTotal')}</span></div>
        <div className="members__stat"><b>{stats.active}</b><span>{t('members.statActive')}</span></div>
        <div className={`members__stat${stats.disabled > 0 ? ' is-warn' : ''}`}><b>{stats.disabled}</b><span>{t('members.statDisabled')}</span></div>
        <div className="members__stat"><b>{stats.admins}</b><span>{t('members.statAdmins')}</span></div>
        {isAdmin && <div className="members__stat"><b>{stats.tenants}</b><span>{t('members.statTenants')}</span></div>}
      </div>

      {isAdmin && <TenantsPanel tenants={tenants} onChanged={refetch} myTenant={myTenant} newPassword={generatePassword} />}

      {notice && <p className="members__notice" role="status">{notice}</p>}
      {actionError && <p className="listpage__error" role="alert">{actionError}</p>}

      {showForm && (
        <form ref={formRef} className="members__form" onSubmit={onSubmit}>
          <h2 className="members__form-title">{t('members.addTitle')}</h2>
          <div className="members__form-row">
            <label className="members__field">
              <span className="members__label">{t('members.email')}</span>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                placeholder="user@example.com"
                required
              />
            </label>
            {/* 租戶:平台管理員可選;租戶管理員固定是自己的租戶 */}
            {isAdmin ? (
              <label className="members__field">
                <span className="members__label">{t('members.tenant')}</span>
                {/* 從租戶清單選(避免打錯 id 變成另一個空租戶);要新的租戶先在上方「新增租戶」 */}
                <select
                  value={form.tenantId}
                  onChange={(e) => setForm((f) => ({ ...f, tenantId: e.target.value }))}
                  required
                >
                  {tenantOptions.map((x) => (
                    <option key={x.id} value={x.id}>{x.name === x.id ? x.id : `${x.name}(${x.id})`}</option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="members__field">
                <span className="members__label">{t('members.tenant')}</span>
                <input type="text" value={myTenant ?? ''} disabled />
              </label>
            )}
            <label className="members__field members__field--pw">
              <span className="members__label">{t('members.password')}</span>
              <input
                type="text"
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                placeholder={t('members.passwordHint')}
                required
              />
              <span className="members__pw-actions">
                <button type="button" className="members__link" onClick={() => setForm((f) => ({ ...f, password: generatePassword() }))}>
                  {t('members.generate')}
                </button>
                <button type="button" className="members__link" onClick={copyPassword}>
                  {copied ? t('members.copied') : t('members.copy')}
                </button>
              </span>
            </label>
            <label className="members__field">
              <span className="members__label">{lx('role', lang)}</span>
              <select value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as Role }))}>
                {assignableRoles.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
              </select>
              {form.role === 'member' && <span className="members__hint">{lx('roleHint', lang)}</span>}
            </label>
          </div>
          <div className="members__form-foot">
            <span className="members__spacer" />
            <button type="button" className="members__cancel" onClick={() => setShowForm(false)}>
              {t('members.cancel')}
            </button>
            <button type="submit" className="members__add-btn" disabled={submitting}>
              {submitting ? t('members.adding') : t('members.add')}
            </button>
          </div>
          {formError && <p className="listpage__error" role="alert">{formError}</p>}
        </form>
      )}

      {/* 專案分配 */}
      {assignFor && (
        <div ref={assignRef} className="members__form members__assign">
          <h2 className="members__form-title">{lx('assignTitle', lang).replace('{email}', assignFor.email ?? assignFor.username)}</h2>
          {roleOf(assignFor) !== 'member' ? (
            <p className="members__hint">{lx('assignNoteAdmin', lang)}</p>
          ) : !assign ? (
            assignError ? <p className="listpage__error" role="alert">{assignError}</p> : <div className="listpage__skeleton-row" aria-hidden="true" />
          ) : (
            <>
              <div className="members__assign-mode" role="radiogroup">
                <label><input type="radio" checked={assignAll} onChange={() => setAssignAll(true)} /> {lx('assignAll', lang)}</label>
                <label><input type="radio" checked={!assignAll} onChange={() => setAssignAll(false)} /> {lx('assignPick', lang)}</label>
              </div>
              {!assignAll && (
                assign.available.length === 0 ? (
                  <p className="members__hint">{lx('assignEmpty', lang)}</p>
                ) : (
                  <ul className="members__assign-list">
                    {assign.available.map((a) => (
                      <li key={a.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={assignSel.has(a.id)}
                            onChange={(e) => setAssignSel((s) => {
                              const n = new Set(s);
                              if (e.target.checked) n.add(a.id); else n.delete(a.id);
                              return n;
                            })}
                          />
                          <span>{a.name}</span>
                          <code className="members__tenant">{a.id}</code>
                        </label>
                      </li>
                    ))}
                  </ul>
                )
              )}
              {assignError && <p className="listpage__error" role="alert">{assignError}</p>}
            </>
          )}
          <div className="members__form-foot">
            <span className="members__spacer" />
            <button type="button" className="members__cancel" onClick={() => setAssignFor(null)}>{lx('close', lang)}</button>
            {roleOf(assignFor) === 'member' && assign && (
              <button type="button" className="members__add-btn" disabled={assignBusy} onClick={() => void saveAssign()}>{lx('save', lang)}</button>
            )}
          </div>
        </div>
      )}

      {members.length > 0 && (
        <div className="members__toolbar">
          <input
            className="members__search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('members.searchPlaceholder')}
            aria-label={t('members.searchPlaceholder')}
          />
          <div className="members__chips" role="group">
            {(['all', 'active', 'disabled', 'admins'] as Filter[]).map((f) => (
              <button
                key={f}
                type="button"
                className={`members__chip${filter === f ? ' is-active' : ''}`}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
              >
                {t(`members.filter${f === 'all' ? 'All' : f === 'active' ? 'Active' : f === 'disabled' ? 'Disabled' : 'Admins'}` as const)}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading && !data ? (
        <div className="listpage__skeleton" aria-hidden="true">
          <div className="listpage__skeleton-row" />
          <div className="listpage__skeleton-row" />
        </div>
      ) : error ? (
        <p className="listpage__error" role="alert">{t('page.loadError')}</p>
      ) : members.length === 0 ? (
        <div className="listpage__empty">
          <p>{t('members.empty')}</p>
        </div>
      ) : shown.length === 0 ? (
        <div className="listpage__empty">
          <p>{t('members.noMatch')}</p>
        </div>
      ) : (
        <div className="members__table-wrap">
          <table className="members__table">
            <thead>
              <tr>
                <th scope="col">{t('members.email')}</th>
                <th scope="col">{lx('role', lang)}</th>
                <th scope="col">{lx('projects', lang)}</th>
                {isAdmin && <th scope="col">{t('members.tenant')}</th>}
                <th scope="col">{t('members.status')}</th>
                <th scope="col">{t('members.createdAt')}</th>
                <th scope="col">{t('members.updatedAt')}</th>
                <th scope="col">{t('members.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => {
                const label = m.email ?? m.username;
                const me = isMe(m);
                const busy = busyUser === m.username;
                const r = roleOf(m);
                // 租戶管理員不能動平台管理員(後端同樣擋)。
                const locked = !isAdmin && r === 'platform-admin';
                return (
                  <tr key={m.username} className={m.enabled ? '' : 'members__row--disabled'}>
                    <th scope="row">
                      <span className="members__who">
                        <span className="members__avatar" aria-hidden="true">{label.slice(0, 1).toUpperCase()}</span>
                        <span className="members__who-main">
                          <span className="members__mail">{label}</span>
                          {me && <span className="members__you">{t('members.you')}</span>}
                        </span>
                      </span>
                    </th>
                    <td>
                      {me || locked ? (
                        <span className={`members__badge ${r === 'member' ? 'members__badge--member' : 'members__badge--admin'}`}>{roleLabel(r)}</span>
                      ) : (
                        <select
                          className="members__role-select"
                          value={r}
                          disabled={busy}
                          aria-label={lx('role', lang)}
                          onChange={(e) => onSetRole(m, e.target.value as Role)}
                        >
                          {(assignableRoles.includes(r) ? assignableRoles : [r, ...assignableRoles]).map((x) => (
                            <option key={x} value={x}>{roleLabel(x)}</option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td>
                      <span
                        className={`members__projects${r === 'member' && Array.isArray(m.apps) && m.apps.length === 0 ? ' is-empty' : ''}`}
                        title={r === 'member' && m.apps === '*' ? lx('legacyHint', lang) : undefined}
                      >
                        {projectsText(m)}
                      </span>
                      {r === 'member' && (
                        <button type="button" className="members__link" disabled={busy} onClick={() => void openAssign(m)}>
                          {lx('assign', lang)}
                        </button>
                      )}
                    </td>
                    {isAdmin && <td><code className="members__tenant">{m.tenantId ?? '—'}</code></td>}
                    <td>
                      <span className={`members__badge ${m.enabled ? 'members__badge--on' : 'members__badge--off'}`}>
                        {m.enabled ? t('members.enabled') : t('members.disabled')}
                      </span>
                      {m.status === 'FORCE_CHANGE_PASSWORD' && (
                        <span className="members__badge members__badge--pending">{t('members.pending')}</span>
                      )}
                    </td>
                    <td className="members__muted">{fmtDate(m.createdAt)}</td>
                    <td className="members__muted">{fmtDateTime(m.updatedAt)}</td>
                    <td>
                      <div className="members__actions">
                        <button type="button" className="members__act" disabled={busy || locked} onClick={() => onResetPassword(m)}>
                          {t('members.resetPassword')}
                        </button>
                        {isAdmin && (
                          <button type="button" className="members__act" disabled={busy} onClick={() => onChangeTenant(m)}>
                            {t('members.changeTenant')}
                          </button>
                        )}
                        <button type="button" className="members__act" disabled={busy || me || locked} onClick={() => onToggle(m)}>
                          {m.enabled ? t('members.disable') : t('members.enable')}
                        </button>
                        <button type="button" className="members__act members__act--danger" disabled={busy || me || locked} onClick={() => onDelete(m)}>
                          {t('members.delete')}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="members__note">{t('members.updatedHint')}</p>
    </section>
  );
}
