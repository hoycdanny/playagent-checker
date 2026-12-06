import { useState, type FormEvent } from 'react';
import { apiDelete, apiGet, apiPost, apiPut } from '../../api/client.ts';
import { useQuery } from '../../api/useQuery.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang, type RLang } from '../report/reportText.ts';

/**
 * 租戶管理(平台管理員,成員管理頁上方):列出租戶、建立租戶(可同時建第一位租戶管理員)、改名、刪除空租戶。
 * 租戶 = 部門;資料在儲存層依租戶隔離。
 */
export interface TenantRow {
  id: string;
  name: string;
  registered: boolean;
  createdAt: string | null;
  members: number;
  tenantAdmins: number;
  apps: number | null;
  capUsd: number | null;
}

const T = {
  title: ['租戶', 'Tenants', '租户', 'テナント', '테넌트'],
  hint: ['一個租戶 = 一個部門。不同租戶的遊戲、測試、報告與知識在儲存層就隔開;每個租戶由自己的租戶管理員管理成員。', 'One tenant = one department. Games, tests, reports and knowledge of different tenants are separated at the storage layer; each tenant’s own tenant admins manage its members.', '一个租户 = 一个部门。不同租户的游戏、测试、报告与知识在存储层就隔开;每个租户由自己的租户管理员管理成员。', '1 テナント = 1 部署です。テナントごとのゲーム・テスト・レポート・ナレッジはストレージ層で分離され、各テナントのメンバーはそのテナント管理者が管理します。', '테넌트 1개 = 부서 1개입니다. 테넌트별 게임·테스트·보고서·지식은 저장소 계층에서 분리되며, 각 테넌트의 구성원은 해당 테넌트 관리자가 관리합니다.'],
  add: ['新增租戶', 'Add tenant', '新增租户', 'テナントを追加', '테넌트 추가'],
  id: ['租戶 ID', 'Tenant ID', '租户 ID', 'テナント ID', '테넌트 ID'],
  idHint: ['英數與 - _,2~64 字;建立後不能改(資料存放路徑會用到)', 'Letters, digits, - and _, 2–64 chars; cannot be changed later (used in the storage path)', '英数与 - _,2~64 字;建立后不能改(数据存放路径会用到)', '英数字と - _、2〜64 文字。作成後は変更できません(保存先のパスに使われます)', '영문·숫자와 - _, 2~64자. 만든 뒤에는 바꿀 수 없습니다(저장 경로에 사용)'],
  name: ['名稱', 'Name', '名称', '名前', '이름'],
  firstAdmin: ['第一位租戶管理員(選填)', 'First tenant admin (optional)', '第一位租户管理员(选填)', '最初のテナント管理者(任意)', '첫 테넌트 관리자(선택)'],
  email: ['電子郵件', 'Email', '电子邮件', 'メールアドレス', '이메일'],
  password: ['密碼', 'Password', '密码', 'パスワード', '비밀번호'],
  create: ['建立', 'Create', '建立', '作成', '만들기'],
  creating: ['建立中…', 'Creating…', '建立中…', '作成中…', '만드는 중…'],
  cancel: ['取消', 'Cancel', '取消', 'キャンセル', '취소'],
  members: ['成員', 'Members', '成员', 'メンバー', '구성원'],
  admins: ['租戶管理員', 'Tenant admins', '租户管理员', 'テナント管理者', '테넌트 관리자'],
  apps: ['專案', 'Projects', '项目', 'プロジェクト', '프로젝트'],
  cap: ['每月上限', 'Monthly cap', '每月上限', '月の上限', '월 상한'],
  noCap: ['不設', 'None', '不设', 'なし', '없음'],
  rename: ['改名', 'Rename', '改名', '名前を変更', '이름 변경'],
  register: ['登記', 'Register', '登记', '登録', '등록'],
  unregistered: ['尚未登記(只存在於成員資料)', 'Not registered (only on member records)', '尚未登记(只存在于成员资料)', '未登録(メンバー情報にのみ存在)', '미등록(구성원 정보에만 존재)'],
  remove: ['刪除', 'Delete', '删除', '削除', '삭제'],
  removeConfirm: ['刪除租戶 {id}?(只有沒有成員、沒有專案的租戶能刪)', 'Delete tenant {id}? (Only tenants with no members and no projects can be deleted.)', '删除租户 {id}?(只有没有成员、没有项目的租户能删)', 'テナント {id} を削除しますか?(メンバーもプロジェクトもないテナントのみ削除できます)', '테넌트 {id}을(를) 삭제할까요? (구성원과 프로젝트가 없는 테넌트만 삭제할 수 있습니다)'],
  renamePrompt: ['租戶 {id} 的新名稱', 'New name for tenant {id}', '租户 {id} 的新名称', 'テナント {id} の新しい名前', '테넌트 {id}의 새 이름'],
  created: ['已建立租戶 {id}', 'Tenant {id} created', '已建立租户 {id}', 'テナント {id} を作成しました', '테넌트 {id}을(를) 만들었습니다'],
  createdAdmin: ['已建立租戶 {id} 與租戶管理員 {email}', 'Tenant {id} and tenant admin {email} created', '已建立租户 {id} 与租户管理员 {email}', 'テナント {id} とテナント管理者 {email} を作成しました', '테넌트 {id}와(과) 테넌트 관리자 {email}을(를) 만들었습니다'],
  adminFailed: ['已建立租戶 {id},但租戶管理員建立失敗:{msg}。請在下方新增成員。', 'Tenant {id} created, but the tenant admin could not be created: {msg}. Add them below.', '已建立租户 {id},但租户管理员建立失败:{msg}。请在下方新增成员。', 'テナント {id} は作成しましたが、テナント管理者を作成できませんでした:{msg}。下で追加してください。', '테넌트 {id}은(는) 만들었지만 테넌트 관리자를 만들지 못했습니다: {msg}. 아래에서 추가하세요.'],
  failed: ['操作失敗:{msg}', 'Failed: {msg}', '操作失败:{msg}', '失敗しました:{msg}', '실패: {msg}'],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);

export function useTenants(enabled: boolean) {
  return useQuery<{ items: TenantRow[] }>(enabled ? 'tenants' : 'tenants-off', () =>
    enabled ? apiGet<{ items: TenantRow[] }>('/tenants') : Promise.resolve({ items: [] }),
  );
}

export default function TenantsPanel({ tenants, onChanged, myTenant, newPassword }: {
  tenants: ReturnType<typeof useTenants>;
  onChanged: () => void;
  myTenant: string | null;
  newPassword: () => string;
}) {
  const { locale } = useI18n();
  const lang = reportLang(locale);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ id: '', name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiPost<{ id: string; admin?: { email: string }; adminError?: string }>('/tenants', {
        id: form.id.trim(),
        name: form.name.trim() || form.id.trim(),
        ...(form.email.trim() ? { admin: { email: form.email.trim(), password: form.password } } : {}),
      });
      setMsg(r.adminError
        ? { ok: false, text: tx('adminFailed', lang).replace('{id}', r.id).replace('{msg}', r.adminError) }
        : { ok: true, text: (r.admin ? tx('createdAdmin', lang).replace('{email}', r.admin.email) : tx('created', lang)).replace('{id}', r.id) });
      setOpen(false);
      setForm({ id: '', name: '', email: '', password: '' });
      tenants.refetch();
      onChanged();
    } catch (err) {
      setMsg({ ok: false, text: tx('failed', lang).replace('{msg}', err instanceof Error ? err.message : String(err)) });
    } finally {
      setBusy(false);
    }
  }

  async function act(fn: () => Promise<unknown>) {
    setMsg(null);
    try { await fn(); tenants.refetch(); onChanged(); } catch (err) { setMsg({ ok: false, text: tx('failed', lang).replace('{msg}', err instanceof Error ? err.message : String(err)) }); }
  }

  const items = tenants.data?.items ?? [];
  return (
    <div className="members__form tenants">
      <div className="tenants__head">
        <h2 className="members__form-title">{tx('title', lang)}</h2>
        {!open && (
          <button type="button" className="members__add-btn" onClick={() => { setForm({ id: '', name: '', email: '', password: newPassword() }); setOpen(true); }}>
            {tx('add', lang)}
          </button>
        )}
      </div>
      <p className="members__hint">{tx('hint', lang)}</p>
      {msg && <p className={msg.ok ? 'members__notice' : 'listpage__error'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}

      {open && (
        <form className="tenants__form" onSubmit={onCreate}>
          <div className="members__form-row">
            <label className="members__field">
              <span className="members__label">{tx('id', lang)}</span>
              <input value={form.id} onChange={(e) => setForm((f) => ({ ...f, id: e.target.value }))} placeholder="qa-team-2" pattern="[A-Za-z0-9_\-]{2,64}" required />
              <span className="members__hint">{tx('idHint', lang)}</span>
            </label>
            <label className="members__field">
              <span className="members__label">{tx('name', lang)}</span>
              <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="QA Team 2" maxLength={80} />
            </label>
          </div>
          <p className="members__label tenants__sub">{tx('firstAdmin', lang)}</p>
          <div className="members__form-row">
            <label className="members__field">
              <span className="members__label">{tx('email', lang)}</span>
              <input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} placeholder="lead@example.com" />
            </label>
            <label className="members__field members__field--pw">
              <span className="members__label">{tx('password', lang)}</span>
              <input type="text" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} minLength={8} />
            </label>
          </div>
          <div className="members__form-foot">
            <span className="members__spacer" />
            <button type="button" className="members__cancel" onClick={() => setOpen(false)}>{tx('cancel', lang)}</button>
            <button type="submit" className="members__add-btn" disabled={busy}>{busy ? tx('creating', lang) : tx('create', lang)}</button>
          </div>
        </form>
      )}

      {items.length > 0 && (
        <div className="members__table-wrap">
          <table className="members__table">
            <thead>
              <tr>
                <th scope="col">{tx('name', lang)}</th>
                <th scope="col">{tx('id', lang)}</th>
                <th scope="col">{tx('members', lang)}</th>
                <th scope="col">{tx('admins', lang)}</th>
                <th scope="col">{tx('apps', lang)}</th>
                <th scope="col">{tx('cap', lang)}</th>
                <th scope="col"><span className="visually-hidden">{tx('rename', lang)}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((x) => (
                <tr key={x.id}>
                  <th scope="row">
                    {x.name}
                    {!x.registered && <span className="members__hint tenants__unreg">{tx('unregistered', lang)}</span>}
                  </th>
                  <td><code className="members__tenant">{x.id}</code></td>
                  <td>{x.members}</td>
                  <td>{x.tenantAdmins}</td>
                  <td>{x.apps ?? '—'}</td>
                  <td>{x.capUsd === null ? tx('noCap', lang) : `$${x.capUsd.toFixed(2)}`}</td>
                  <td>
                    <div className="members__actions">
                      <button
                        type="button"
                        className="members__act"
                        onClick={() => {
                          const n = window.prompt(tx('renamePrompt', lang).replace('{id}', x.id), x.name);
                          if (n && n.trim()) void act(() => apiPut(`/tenants/${encodeURIComponent(x.id)}`, { name: n.trim() }));
                        }}
                      >
                        {x.registered ? tx('rename', lang) : tx('register', lang)}
                      </button>
                      <button
                        type="button"
                        className="members__act members__act--danger"
                        disabled={x.id === myTenant || x.members > 0 || (x.apps ?? 0) > 0}
                        onClick={() => { if (window.confirm(tx('removeConfirm', lang).replace('{id}', x.id))) void act(() => apiDelete(`/tenants/${encodeURIComponent(x.id)}`)); }}
                      >
                        {tx('remove', lang)}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
