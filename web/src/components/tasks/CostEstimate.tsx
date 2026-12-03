import { useEffect, useState } from 'react';
import { apiGet } from '../../api/client.ts';
import { pick5, loc5, type L5 } from '../../i18n/locale5.ts';
import { usd4 } from '../money.ts';
import './JobCostPanel.css';

/** 與 infra/lambda/api/jobCost.ts 的 CostEstimate 一致。 */
export interface CostEstimateView {
  backend: string;
  appId: string;
  pricesRetrieved: string;
  runtimeUsdPerHour: number;
  runtimeParts: Array<{ label: { zh: string; en: string }; spec: string; usdPerHour: number }>;
  deviceUsdPerMinute: number | null;
  deviceSegmentMinutes: number | null;
  natUsdPerGb: number;
  keepAliveUsdPerHour: number | null;
  history: {
    count: number;
    medianUsd: number | null;
    maxUsd: number | null;
    minUsd: number | null;
    medianHours: number | null;
    medianByCategory: { model: number; device: number; runtime: number; data: number } | null;
    measuredCount: number;
  };
}

const T = {
  title: ['預估費用', 'Estimated cost', '预估费用', '費用の見積もり', '예상 비용'],
  rate: ['執行資源費率', 'Runtime rate', '执行资源费率', '実行リソース料金', '실행 리소스 요금'],
  perHour: ['/ 小時', '/ hour', '/ 小时', '/ 時間', '/ 시간'],
  device: ['+ 真機 {m} / 分鐘(= {h} / 小時)', '+ real device {m} / minute (= {h} / hour)', '+ 真机 {m} / 分钟(= {h} / 小时)', '+ 実機 {m} / 分(= {h} / 時間)', '+ 실기기 {m} / 분(= {h} / 시간)'],
  keepAlive: ['超過 1 小時另加保活容器 {h} / 小時', 'Over 1 hour adds a keep-alive container at {h} / hour', '超过 1 小时另加保活容器 {h} / 小时', '1 時間を超えるとキープアライブ {h} / 時間 が加算', '1시간 초과 시 유지 컨테이너 {h} / 시간 추가'],
  ceiling: ['最高花費', 'Maximum', '最高花费', '最大費用', '최대 비용'],
  ceilBudget: ['{b}(預算上限:達到就停止並寫報告;最後一步可能略超)', '{b} (budget: the run stops and writes its report when reached; the last step may go slightly over)', '{b}(预算上限:达到就停止并写报告;最后一步可能略超)', '{b}(予算上限:到達するとテストを停止してレポートを作成。最後のステップでわずかに超える場合あり)', '{b}(예산 상한: 도달하면 중지하고 보고서 작성, 마지막 스텝에서 약간 초과할 수 있음)'],
  ceilRuntime: ['執行資源最多 {r}(最長 {h})+ AI 模型費用(依步數而定,未設預算時沒有上限)', 'Runtime up to {r} (max {h}) + AI model cost (depends on steps; no cap without a budget)', '执行资源最多 {r}(最长 {h})+ AI 模型费用(依步数而定,未设预算时没有上限)', '実行リソース最大 {r}(最長 {h})+ AI モデル費用(ステップ数次第、予算未設定なら上限なし)', '실행 리소스 최대 {r}(최장 {h}) + AI 모델 비용(스텝 수에 따름, 예산 미설정 시 상한 없음)'],
  ceilNone: ['沒有上限:未設預算,也沒有時間上限(跑到完成、卡住或手動停止)。建議在「進階:執行上限」設預算。', 'No cap: no budget and no time limit (runs until done, stuck or stopped). Setting a budget under “Advanced: limits” is recommended.', '没有上限:未设预算,也没有时间上限(跑到完成、卡住或手动停止)。建议在“进阶:执行上限”设预算。', '上限なし:予算も時間上限もありません(完了・停滞・手動停止まで実行)。「詳細:実行上限」で予算の設定をおすすめします。', '상한 없음: 예산도 시간 제한도 없습니다(완료·정체·수동 중지까지 실행). "고급: 실행 한도"에서 예산 설정을 권장합니다.'],
  typical: ['通常花費', 'Typical', '通常花费', '通常の費用', '일반적인 비용'],
  typicalText: ['這個 App 最近 {n} 次({env})實際:中位數 {m}(約 {h}),最低 {min}、最高 {max}', 'Last {n} runs of this app ({env}): median {m} (about {h}), min {min}, max {max}', '这个 App 最近 {n} 次({env})实际:中位数 {m}(约 {h}),最低 {min}、最高 {max}', 'このアプリの直近 {n} 回({env})の実績:中央値 {m}(約 {h})、最小 {min}、最大 {max}', '이 앱의 최근 {n}회({env}) 실적: 중앙값 {m}(약 {h}), 최소 {min}, 최대 {max}'],
  typicalSplit: ['中位數組成:{list}', 'Median split: {list}', '中位数组成:{list}', '中央値の内訳:{list}', '중앙값 구성: {list}'],
  sep: ['、', ', ', '、', '、', ', '],
  c_model: ['AI 模型', 'AI models', 'AI 模型', 'AI モデル', 'AI 모델'],
  c_device: ['真機', 'real device', '真机', '実機', '실기기'],
  c_runtime: ['執行環境', 'runtime', '执行环境', '実行環境', '실행 환경'],
  c_data: ['網路與 S3 請求', 'network and S3 requests', '网络与 S3 请求', 'ネットワークと S3 リクエスト', '네트워크·S3 요청'],
  typicalLegacy: ['其中 {n} 次是計量功能上線前的測試,執行環境為估算。', '{n} of them predate cost metering; their runtime is estimated.', '其中 {n} 次是计量功能上线前的测试,执行环境为估算。', 'うち {n} 回は費用計測の導入前のテストで、実行環境は推定値です。', '그중 {n}회는 비용 계량 도입 전 테스트로 실행 환경이 추정값입니다.'],
  typicalNone: ['這個 App 還沒有在此執行環境跑完的測試,無法提供參考值。', 'This app has no finished runs in this runtime yet, so there is no typical cost.', '这个 App 还没有在此执行环境跑完的测试,无法提供参考值。', 'このアプリはこの実行環境で完了したテストがまだないため、参考値はありません。', '이 앱은 이 실행 환경에서 완료된 테스트가 아직 없어 참고값이 없습니다.'],
  excludes: ['金額只含這次測試自己的費用(AI 模型、執行環境、真機分鐘、網路、S3 請求、知識庫查詢);不含平台共用服務與檔案保存的月費。單價:AWS 官方價目(us-west-2,{date} 取得)。', 'Covers this run’s own costs only (AI models, runtime, device minutes, network, S3 requests, knowledge-base queries); excludes shared platform services and monthly file storage. Prices: AWS official list prices (us-west-2, retrieved {date}).', '金额只含这次测试自己的费用(AI 模型、执行环境、真机分钟、网络、S3 请求、知识库查询);不含平台共用服务与文件保存的月费。单价:AWS 官方价目(us-west-2,{date} 获取)。', 'このテスト自身の費用のみ(AI モデル、実行環境、実機分、ネットワーク、S3 リクエスト、ナレッジベース検索)。プラットフォーム共通サービスとファイル保存の月額は含みません。単価:AWS 公式料金(us-west-2、{date} 取得)。', '이번 테스트 자체 비용만 포함합니다(AI 모델, 실행 환경, 실기기 분, 네트워크, S3 요청, 지식 베이스 조회). 플랫폼 공용 서비스와 파일 보관 월 비용은 제외. 단가: AWS 공식 요금(us-west-2, {date} 기준).'],
  loading: ['讀取費率中…', 'Loading rates…', '读取费率中…', '料金を読み込み中…', '요금 불러오는 중…'],
  error: ['無法讀取費率', 'Could not load rates', '无法读取费率', '料金を読み込めません', '요금을 불러올 수 없습니다'],
  env_devicefarm: ['Device Farm 真機', 'Device Farm', 'Device Farm 真机', 'Device Farm 実機', 'Device Farm 실기기'],
  env_web: ['網頁', 'web', '网页', 'Web', '웹'],
  env_emulator: ['Android 容器', 'Android container', 'Android 容器', 'Android コンテナ', 'Android 컨테이너'],
  env_windows: ['Windows', 'Windows', 'Windows', 'Windows', 'Windows'],
} as const satisfies Record<string, L5>;

const hoursFmt = (h: number, lc: ReturnType<typeof loc5>) =>
  h < 1
    ? `${Math.round(h * 60)} ${pick5(['分鐘', 'min', '分钟', '分', '분'], lc)}`
    : `${Number.isInteger(h) ? h : h.toFixed(1)} ${pick5(['小時', 'h', '小时', '時間', '시간'], lc)}`;

/** 最長執行時數:Android 容器 / Windows 用表單的時數;Device Farm 依段數(每段最長 150 分);網頁沒有時間上限。 */
export function maxRunHours(est: CostEstimateView, opts: { maxHours?: number; maxSegments?: number }): number | null {
  if (est.backend === 'emulator' || est.backend === 'windows') return opts.maxHours && opts.maxHours > 0 ? opts.maxHours : null;
  if (est.backend === 'devicefarm') {
    const seg = opts.maxSegments ?? 1;
    return seg > 0 && est.deviceSegmentMinutes ? (seg * est.deviceSegmentMinutes) / 60 : null;
  }
  return null;
}

/** 執行資源(含真機、Windows 長時保活)在最長時數下的最高費用。 */
export function runtimeCeilingUsd(est: CostEstimateView, hours: number): number {
  const device = est.deviceUsdPerMinute !== null ? est.deviceUsdPerMinute * 60 : 0;
  const keep = est.keepAliveUsdPerHour !== null && hours > 1 ? est.keepAliveUsdPerHour : 0;
  return (est.runtimeUsdPerHour + device + keep) * hours;
}

export function CostEstimate({ appId, backend, maxHours, maxSegments, budgetUsd, locale }: {
  appId: string;
  backend: string;
  maxHours?: number;
  maxSegments?: number;
  budgetUsd: number | null;
  locale: string;
}) {
  const lc = loc5(locale);
  const tx = (k: keyof typeof T) => pick5(T[k], lc);
  const [est, setEst] = useState<CostEstimateView | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!['devicefarm', 'web', 'emulator', 'windows'].includes(backend)) { setEst(null); return; }
    let stale = false;
    setEst(null);
    setError(false);
    apiGet<CostEstimateView>(`/cost/estimate?backend=${encodeURIComponent(backend)}${appId ? `&app=${encodeURIComponent(appId)}` : ''}`)
      .then((r) => {
        if (stale) return;
        // 回應格式不對(舊版 API、代理錯誤頁)→ 當成讀不到,不要用半套資料畫出錯的金額。
        const ok = r && typeof r.runtimeUsdPerHour === 'number' && Array.isArray(r.runtimeParts) && r.history && r.backend === backend;
        if (ok) setEst(r); else setError(true);
      })
      .catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [appId, backend]);

  if (!['devicefarm', 'web', 'emulator', 'windows'].includes(backend)) return null;
  if (!est) return <p className="jcost__muted tform__estimate">{error ? tx('error') : tx('loading')}</p>;

  const hours = maxRunHours(est, { ...(maxHours !== undefined ? { maxHours } : {}), ...(maxSegments !== undefined ? { maxSegments } : {}) });
  const h = est.history;
  const env = tx(`env_${est.backend}` as keyof typeof T);
  return (
    <section className="jcost tform__estimate" aria-labelledby="cost-estimate-title">
      <header className="jcost__head">
        <h3 id="cost-estimate-title">{tx('title')}</h3>
      </header>
      <dl className="jcost__est">
        <dt>{tx('rate')}</dt>
        <dd>
          <strong>{usd4(est.runtimeUsdPerHour)}</strong> {tx('perHour')}
          <span className="jcost__detail">{est.runtimeParts.map((p) => p.spec).join(' + ')}</span>
          {est.deviceUsdPerMinute !== null && (
            <span className="jcost__detail">
              {tx('device').replace('{m}', usd4(est.deviceUsdPerMinute)).replace('{h}', usd4(est.deviceUsdPerMinute * 60))}
            </span>
          )}
          {est.keepAliveUsdPerHour !== null && (
            <span className="jcost__detail">{tx('keepAlive').replace('{h}', usd4(est.keepAliveUsdPerHour))}</span>
          )}
        </dd>
        <dt>{tx('ceiling')}</dt>
        <dd>
          {budgetUsd
            ? tx('ceilBudget').replace('{b}', usd4(budgetUsd))
            : hours !== null
              ? tx('ceilRuntime').replace('{r}', usd4(runtimeCeilingUsd(est, hours))).replace('{h}', hoursFmt(hours, lc))
              : tx('ceilNone')}
        </dd>
        <dt>{tx('typical')}</dt>
        <dd>
          {h.count > 0 && h.medianUsd !== null ? (
            <>
              {tx('typicalText')
                .replace('{n}', String(h.count))
                .replace('{env}', env)
                .replace('{m}', usd4(h.medianUsd))
                .replace('{h}', h.medianHours !== null ? hoursFmt(h.medianHours, lc) : '—')
                .replace('{min}', usd4(h.minUsd ?? 0))
                .replace('{max}', usd4(h.maxUsd ?? 0))}
              {h.medianByCategory && (
                <span className="jcost__detail">
                  {tx('typicalSplit').replace('{list}', (['model', 'device', 'runtime', 'data'] as const)
                    .filter((c) => c !== 'device' || est.backend === 'devicefarm')
                    .map((c) => `${tx(`c_${c}`)} ${usd4(h.medianByCategory![c])}`)
                    .join(tx('sep')))}
                </span>
              )}
              {h.measuredCount < h.count && (
                <span className="jcost__detail">{tx('typicalLegacy').replace('{n}', String(h.count - h.measuredCount))}</span>
              )}
            </>
          ) : tx('typicalNone')}
        </dd>
      </dl>
      <p className="jcost__notes jcost__notes--plain">{tx('excludes').replace('{date}', est.pricesRetrieved)}</p>
    </section>
  );
}
