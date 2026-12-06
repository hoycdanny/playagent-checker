import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, apiGet, apiPost } from '../../api/client.ts';
import { useQuery } from '../../api/useQuery.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang, type RLang } from '../report/reportText.ts';

/**
 * 費用分析頁「執行中的資源」:現在有哪些計費資源在跑、各花了多少、能不能停、停了會不會中止測試。
 * (原「裝置管理」頁的容器 / 主機 / 串流 / 真機現況併到這裡。)
 * 權限與影響以後端為準(GET /cost/resources、POST /cost/resources/stop);停止前後端會再查一次 AWS。
 */
type Kind = 'container' | 'host' | 'stream' | 'device';
type Impact = 'idle' | 'running' | 'unknown' | 'managed' | 'hidden';
interface ResourceView {
  kind: Kind;
  id: string;
  label: string;
  spec?: string;
  status: string;
  startedAt?: string;
  usdPerHour: number | null;
  costSoFarUsd: number | null;
  job?: { jobId: string; state: string | null; mine: boolean };
  impact: Impact;
  canStop: boolean;
}
interface ResourcesResponse { items: ResourceView[]; errors?: string[]; at?: string }

const T = {
  title: ['執行中的資源', 'Running resources', '运行中的资源', '実行中のリソース', '실행 중인 리소스'],
  hint: [
    '現在正在計費的執行環境。費用 = 已執行時間 × 官方單價(估算,實際以 AWS 帳單為準)。閒置的資源(所屬測試已結束)可以直接停止,不影響任何進行中的工作。',
    'Execution resources that are billing right now. Cost = time running × list price (estimate; the AWS bill is authoritative). Idle resources (their run has ended) can be stopped without affecting any work in progress.',
    '现在正在计费的执行环境。费用 = 已运行时间 × 官方单价(估算,实际以 AWS 账单为准)。闲置的资源(所属测试已结束)可以直接停止,不影响任何进行中的工作。',
    '現在課金中の実行環境です。費用 = 実行時間 × 公式単価(推定。正確な金額は AWS 請求を参照)。アイドル状態のリソース(所属テストが終了済み)は、進行中の作業に影響せず停止できます。',
    '현재 과금 중인 실행 환경입니다. 비용 = 실행 시간 × 공식 단가(추정, 실제 금액은 AWS 청구 기준). 유휴 리소스(소속 테스트 종료)는 진행 중인 작업에 영향 없이 중지할 수 있습니다.',
  ],
  none: ['目前沒有執行中的資源,不會產生執行環境費用。', 'Nothing is running; no runtime cost is accruing.', '目前没有运行中的资源,不会产生执行环境费用。', '実行中のリソースはありません。実行環境の費用は発生していません。', '실행 중인 리소스가 없어 실행 환경 비용이 발생하지 않습니다.'],
  loading: ['讀取中…', 'Loading…', '读取中…', '読み込み中…', '불러오는 중…'],
  loadError: ['無法讀取執行中的資源:{msg}', 'Could not read running resources: {msg}', '无法读取运行中的资源:{msg}', '実行中のリソースを読み取れません:{msg}', '실행 중인 리소스를 읽을 수 없습니다: {msg}'],
  partError: ['部分資料讀取失敗({msg}),清單可能不完整。', 'Some data could not be read ({msg}); the list may be incomplete.', '部分数据读取失败({msg}),清单可能不完整。', '一部のデータを読み取れませんでした({msg})。一覧が不完全な可能性があります。', '일부 데이터를 읽지 못했습니다({msg}). 목록이 불완전할 수 있습니다.'],
  refresh: ['重新整理', 'Refresh', '刷新', '更新', '새로 고침'],
  count: ['執行中', 'Running', '运行中', '実行中', '실행 중'],
  burn: ['每小時花費', 'Cost per hour', '每小时花费', '1 時間あたり', '시간당 비용'],
  soFar: ['目前累計', 'Accrued so far', '目前累计', 'これまでの累計', '현재까지 누적'],
  idleKpi: ['閒置', 'Idle', '闲置', 'アイドル', '유휴'],
  idleSub: ['每小時 {usd} 可省下', '{usd}/h can be saved', '每小时 {usd} 可省下', '1 時間あたり {usd} を節約可能', '시간당 {usd} 절약 가능'],
  colType: ['類型', 'Type', '类型', '種類', '유형'],
  colWhat: ['資源', 'Resource', '资源', 'リソース', '리소스'],
  colJob: ['所屬測試', 'Run', '所属测试', '所属テスト', '소속 테스트'],
  colTime: ['已執行', 'Running for', '已运行', '実行時間', '실행 시간'],
  colRate: ['每小時', 'Per hour', '每小时', '1 時間あたり', '시간당'],
  colCost: ['累計', 'So far', '累计', '累計', '누적'],
  colImpact: ['停止的影響', 'Impact of stopping', '停止的影响', '停止の影響', '중지 영향'],
  k_container: ['容器(Fargate)', 'Container (Fargate)', '容器(Fargate)', 'コンテナ(Fargate)', '컨테이너(Fargate)'],
  k_host: ['Android 主機(EC2)', 'Android host (EC2)', 'Android 主机(EC2)', 'Android ホスト(EC2)', 'Android 호스트(EC2)'],
  k_stream: ['Windows 串流(GameLift Streams)', 'Windows stream (GameLift Streams)', 'Windows 串流(GameLift Streams)', 'Windows ストリーム(GameLift Streams)', 'Windows 스트림(GameLift Streams)'],
  k_device: ['真機(Device Farm)', 'Real device (Device Farm)', '真机(Device Farm)', '実機(Device Farm)', '실제 기기(Device Farm)'],
  i_idle: ['閒置:所屬測試已結束,停止不影響現行工作', 'Idle: its run has ended; stopping does not affect current work', '闲置:所属测试已结束,停止不影响现行工作', 'アイドル:所属テストは終了済み。停止しても現在の作業に影響しません', '유휴: 소속 테스트 종료됨, 중지해도 현재 작업에 영향 없음'],
  i_running: ['使用中:停止會中止這個測試', 'In use: stopping will abort this run', '使用中:停止会中止这个测试', '使用中:停止するとこのテストは中断されます', '사용 중: 중지하면 이 테스트가 중단됩니다'],
  i_unknown: ['無法判斷:對不到所屬測試,可能仍有工作在用', 'Unknown: no matching run; something may still be using it', '无法判断:对不到所属测试,可能仍有工作在用', '判別不可:所属テストが見つからず、まだ使用中の可能性があります', '판단 불가: 소속 테스트를 찾지 못해 아직 사용 중일 수 있음'],
  i_managed: ['平台常駐服務:停止後會自動重新啟動', 'Platform service: it restarts automatically if stopped', '平台常驻服务:停止后会自动重新启动', 'プラットフォーム常駐サービス:停止しても自動で再起動します', '플랫폼 상주 서비스: 중지해도 자동으로 다시 시작됨'],
  i_hidden: ['其他成員的測試', 'Another member’s run', '其他成员的测试', '他のメンバーのテスト', '다른 구성원의 테스트'],
  stop: ['停止', 'Stop', '停止', '停止', '중지'],
  stopping: ['停止中…', 'Stopping…', '停止中…', '停止中…', '중지 중…'],
  stopped: ['已送出停止', 'Stop requested', '已送出停止', '停止を要求しました', '중지를 요청했습니다'],
  cancelled: ['已停止,並把測試 {job} 標為「已停止」。', 'Stopped, and run {job} was marked as stopped.', '已停止,并把测试 {job} 标为“已停止”。', '停止し、テスト {job} を「停止済み」にしました。', '중지했으며 테스트 {job}을(를) "중지됨"으로 표시했습니다.'],
  confirmIdle: ['停止 {what}?\n所屬測試已結束,停止不影響任何進行中的工作。', 'Stop {what}?\nIts run has ended; no work in progress is affected.', '停止 {what}?\n所属测试已结束,停止不影响任何进行中的工作。', '{what} を停止しますか?\n所属テストは終了済みで、進行中の作業には影響しません。', '{what}을(를) 중지할까요?\n소속 테스트가 종료되어 진행 중인 작업에 영향이 없습니다.'],
  confirmRunning: ['停止 {what}?\n⚠ 測試 {job} 仍在執行,停止會中止這個測試(結果記為「已停止」)。', 'Stop {what}?\n⚠ Run {job} is still in progress; stopping aborts it (recorded as stopped).', '停止 {what}?\n⚠ 测试 {job} 仍在运行,停止会中止这个测试(结果记为“已停止”)。', '{what} を停止しますか?\n⚠ テスト {job} はまだ実行中です。停止するとこのテストは中断されます(「停止済み」として記録)。', '{what}을(를) 중지할까요?\n⚠ 테스트 {job}이(가) 아직 실행 중이며, 중지하면 테스트가 중단됩니다("중지됨"으로 기록).'],
  confirmUnknown: ['停止 {what}?\n⚠ 無法確認是否有測試在使用它;如果有,那個測試會失敗。', 'Stop {what}?\n⚠ It is not possible to confirm whether a run is using it; if one is, that run will fail.', '停止 {what}?\n⚠ 无法确认是否有测试在使用它;如果有,那个测试会失败。', '{what} を停止しますか?\n⚠ テストが使用中かどうか確認できません。使用中の場合、そのテストは失敗します。', '{what}을(를) 중지할까요?\n⚠ 테스트가 사용 중인지 확인할 수 없으며, 사용 중이면 해당 테스트는 실패합니다.'],
  stopFailed: ['停止失敗:{msg}', 'Stop failed: {msg}', '停止失败:{msg}', '停止に失敗しました:{msg}', '중지 실패: {msg}'],
  noPrice: ['無法計價', 'No price', '无法计价', '価格不明', '가격 없음'],
  updated: ['更新於 {t}', 'Updated {t}', '更新于 {t}', '{t} に更新', '{t} 업데이트'],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);

function usd(n: number | null): string {
  if (n === null) return '—';
  if (n === 0) return '$0';
  if (Math.abs(n) < 1) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function elapsed(iso: string | undefined): string {
  if (!iso) return '—';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function shortId(r: ResourceView): string {
  // ARN 只留最後一段,好讀;完整 id 放 title。
  return r.id.split('/').pop() ?? r.id;
}

export default function RunningResources() {
  const { locale } = useI18n();
  const lang = reportLang(locale);
  const q = useQuery<ResourcesResponse>('cost-resources', () => apiGet<ResourcesResponse>('/cost/resources'));
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const items = q.data?.items ?? [];
  const burn = items.reduce((s, r) => s + (r.usdPerHour ?? 0), 0);
  const soFar = items.reduce((s, r) => s + (r.costSoFarUsd ?? 0), 0);
  const idle = items.filter((r) => r.impact === 'idle');
  const idleBurn = idle.reduce((s, r) => s + (r.usdPerHour ?? 0), 0);

  async function onStop(r: ResourceView) {
    const what = `${tx(`k_${r.kind}`, lang)} ${shortId(r)}`;
    const job = r.job?.jobId ?? '';
    const msg = (r.impact === 'idle' ? tx('confirmIdle', lang) : r.impact === 'running' ? tx('confirmRunning', lang) : tx('confirmUnknown', lang))
      .replace('{what}', what)
      .replace('{job}', job);
    if (!window.confirm(msg)) return;
    setBusy(r.id);
    setNotice(null);
    try {
      const res = await apiPost<{ cancelledJob?: string }>('/cost/resources/stop', {
        kind: r.kind,
        id: r.id,
        ...(r.impact === 'running' ? { confirmRunning: true } : {}),
      });
      setNotice({ kind: 'ok', text: res.cancelledJob ? tx('cancelled', lang).replace('{job}', res.cancelledJob) : tx('stopped', lang) });
      q.refetch();
    } catch (err) {
      const m = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      setNotice({ kind: 'err', text: tx('stopFailed', lang).replace('{msg}', m) });
      q.refetch();
    } finally {
      setBusy(null);
    }
  }

  const impactText = (r: ResourceView) => tx(`i_${r.impact}`, lang);

  return (
    <div className="cost__card cost-res" aria-labelledby="cost-res-title">
      <div className="cost__card-head">
        <h2 id="cost-res-title" className="cost__section-title">{tx('title', lang)}</h2>
        <div className="cost-res__head-actions">
          {q.data?.at && (
            <span className="cost__muted">{tx('updated', lang).replace('{t}', new Date(q.data.at).toLocaleTimeString())}</span>
          )}
          <button type="button" className="cost__retry" onClick={q.refetch} disabled={q.loading}>{tx('refresh', lang)}</button>
        </div>
      </div>
      <p className="cost__muted">{tx('hint', lang)}</p>

      {notice && (
        <p className={`cost__note${notice.kind === 'err' ? ' cost__note--warn' : ''}`} role="status">{notice.text}</p>
      )}

      {q.loading && !q.data ? (
        <p className="cost__muted">{tx('loading', lang)}</p>
      ) : q.error && !q.data ? (
        <p className="cost__note cost__note--warn" role="alert">{tx('loadError', lang).replace('{msg}', q.error)}</p>
      ) : (
        <>
          {(q.data?.errors?.length ?? 0) > 0 && (
            <p className="cost__note cost__note--warn" role="status">{tx('partError', lang).replace('{msg}', (q.data?.errors ?? []).join('; '))}</p>
          )}
          {items.length === 0 ? (
            <p className="cost__muted">{tx('none', lang)}</p>
          ) : (
            <>
              <div className="cost__kpis">
                <div className="cost__kpi"><span>{tx('count', lang)}</span><strong>{items.length}</strong></div>
                <div className="cost__kpi"><span>{tx('burn', lang)}</span><strong>{usd(burn)}</strong></div>
                <div className="cost__kpi"><span>{tx('soFar', lang)}</span><strong>{usd(soFar)}</strong></div>
                <div className={`cost__kpi${idle.length > 0 ? ' cost-res__kpi--idle' : ''}`}>
                  <span>{tx('idleKpi', lang)}</span>
                  <strong>{idle.length}</strong>
                  {idle.length > 0 && <small>{tx('idleSub', lang).replace('{usd}', usd(idleBurn))}</small>}
                </div>
              </div>
              <div className="cost__table-wrap">
                <table className="cost__table">
                  <thead>
                    <tr>
                      <th scope="col">{tx('colType', lang)}</th>
                      <th scope="col">{tx('colWhat', lang)}</th>
                      <th scope="col">{tx('colJob', lang)}</th>
                      <th scope="col" className="num">{tx('colTime', lang)}</th>
                      <th scope="col" className="num">{tx('colRate', lang)}</th>
                      <th scope="col" className="num">{tx('colCost', lang)}</th>
                      <th scope="col">{tx('colImpact', lang)}</th>
                      <th scope="col"><span className="visually-hidden">{tx('stop', lang)}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((r) => (
                      <tr key={`${r.kind}:${r.id}`} className={r.impact === 'idle' ? 'cost-res__row--idle' : undefined}>
                        <td>{tx(`k_${r.kind}`, lang)}</td>
                        <th scope="row" title={r.id}>
                          <span className="cost-res__name">{r.label}</span>
                          <span className="cost-res__meta">{[shortId(r), r.spec, r.status].filter(Boolean).join(' · ')}</span>
                        </th>
                        <td>
                          {r.job ? (
                            r.job.mine ? <Link to={`/tasks/${r.job.jobId}`}>{r.job.jobId}</Link> : <code>{r.job.jobId}</code>
                          ) : '—'}
                          {r.job?.state && <span className="cost-res__meta">{r.job.state}</span>}
                        </td>
                        <td className="num">{elapsed(r.startedAt)}</td>
                        <td className="num">{r.usdPerHour === null ? tx('noPrice', lang) : usd(r.usdPerHour)}</td>
                        <td className="num"><strong>{usd(r.costSoFarUsd)}</strong></td>
                        <td>
                          <span className={`cost-res__impact cost-res__impact--${r.impact}`}>{impactText(r)}</span>
                        </td>
                        <td>
                          {r.canStop && (
                            <button
                              type="button"
                              className={`cost-res__stop${r.impact === 'idle' ? '' : ' cost-res__stop--danger'}`}
                              disabled={busy !== null}
                              onClick={() => void onStop(r)}
                            >
                              {busy === r.id ? tx('stopping', lang) : tx('stop', lang)}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
