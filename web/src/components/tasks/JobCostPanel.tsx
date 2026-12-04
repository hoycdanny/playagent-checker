import { useEffect, useState } from 'react';
import { apiGet } from '../../api/client.ts';
import { pick5, loc5, type L5 } from '../../i18n/locale5.ts';
import { modelLabel } from '../modelProvider.ts';
import { usd4 } from '../money.ts';
import './JobCostPanel.css';

/** 與 infra/lambda/api/jobCost.ts 的 JobCostView 一致。 */
export interface CostLine {
  id: string;
  category: 'model' | 'device' | 'runtime' | 'kb' | 'network' | 'requests';
  label: { zh: string; en: string };
  detail?: string;
  quantity: number;
  unit: string;
  unitUsd: number | null;
  usd: number;
  basis: 'metered' | 'measured' | 'estimated';
  usageType?: string;
  sourceUrl?: string;
}
export interface JobCostView {
  jobId: string;
  backend: string;
  running: boolean;
  totalUsd: number;
  budgetUsd: number | null;
  budgetStopped: boolean;
  lines: CostLine[];
  storage: { bytes: number; objects: number; usdPerMonth: number; unitUsd: number; truncated: boolean };
  measured: boolean;
  pricesRetrieved: string;
  updatedAt: string;
  notes: string[];
}

const T = {
  title: ['這次測試的費用', 'Cost of this run', '这次测试的费用', 'このテストの費用', '이번 테스트 비용'],
  running: ['執行中,每 30 秒更新', 'Running, updates every 30 s', '执行中,每 30 秒更新', '実行中、30 秒ごとに更新', '실행 중, 30초마다 갱신'],
  final: ['已結束', 'Finished', '已结束', '終了', '종료'],
  budget: ['預算', 'Budget', '预算', '予算', '예산'],
  noBudget: ['未設預算上限', 'No budget limit', '未设预算上限', '予算上限なし', '예산 상한 없음'],
  budgetStopped: ['已達預算上限,測試已停止', 'Budget reached; the run was stopped', '已达预算上限,测试已停止', '予算上限に達したためテストを停止しました', '예산 상한에 도달해 테스트를 중지했습니다'],
  colItem: ['項目', 'Item', '项目', '項目', '항목'],
  colQty: ['用量', 'Usage', '用量', '使用量', '사용량'],
  colUnit: ['單價', 'Unit price', '单价', '単価', '단가'],
  colUsd: ['金額', 'Amount', '金额', '金額', '금액'],
  colBasis: ['依據', 'Basis', '依据', '根拠', '근거'],
  metered: ['AWS 計量', 'AWS metered', 'AWS 计量', 'AWS 計測', 'AWS 계량'],
  measured: ['實際量測', 'Measured', '实际量测', '実測', '실측'],
  estimated: ['估算', 'Estimated', '估算', '推定', '추정'],
  meteredTip: ['AWS 自己記錄的計量數字(和帳單同一個來源)', 'AWS’s own metering (same source as the bill)', 'AWS 自己记录的计量数字(和账单同一个来源)', 'AWS 自身の計測値(請求書と同じソース)', 'AWS 자체 계량값(청구서와 같은 출처)'],
  measuredTip: ['執行器實際量到的用量 × 官方單價', 'Usage measured by the runner × official unit price', '执行器实际量到的用量 × 官方单价', 'ランナーが実測した使用量 × 公式単価', '러너가 실측한 사용량 × 공식 단가'],
  estimatedTip: ['依啟動到結束的時間(或文件大小)× 官方單價推算;Fargate / EC2 按秒計費、最低 1 分鐘', 'From start-to-end time (or document size) × official price; Fargate / EC2 bill per second, 1-minute minimum', '依启动到结束的时间(或文件大小)× 官方单价推算;Fargate / EC2 按秒计费、最低 1 分钟', '起動から終了までの時間(または文書サイズ)× 公式単価で推定。Fargate / EC2 は秒単位課金、最低 1 分', '시작~종료 시간(또는 문서 크기) × 공식 단가로 추정. Fargate / EC2는 초 단위 과금, 최소 1분'],
  cat_model: ['AI 模型', 'AI models', 'AI 模型', 'AI モデル', 'AI 모델'],
  cat_device: ['真機', 'Real device', '真机', '実機', '실기기'],
  cat_runtime: ['執行環境', 'Runtime', '执行环境', '実行環境', '실행 환경'],
  cat_kb: ['知識庫查詢', 'Knowledge base', '知识库查询', 'ナレッジベース', '지식 베이스'],
  cat_network: ['網路', 'Network', '网络', 'ネットワーク', '네트워크'],
  cat_requests: ['S3 請求', 'S3 requests', 'S3 请求', 'S3 リクエスト', 'S3 요청'],
  device: ['Device Farm 真機', 'Device Farm real device', 'Device Farm 真机', 'Device Farm 実機', 'Device Farm 실기기'],
  network: ['網路(NAT Gateway 資料處理)', 'Network (NAT Gateway data processing)', '网络(NAT Gateway 数据处理)', 'ネットワーク(NAT Gateway データ処理)', '네트워크(NAT Gateway 데이터 처리)'],
  s3put: ['S3 寫入請求(截圖、影片、日誌)', 'S3 write requests (screenshots, video, logs)', 'S3 写入请求(截图、视频、日志)', 'S3 書き込みリクエスト(スクリーンショット・動画・ログ)', 'S3 쓰기 요청(스크린샷·영상·로그)'],
  s3get: ['S3 讀取請求', 'S3 read requests', 'S3 读取请求', 'S3 読み取りリクエスト', 'S3 읽기 요청'],
  kb: ['知識庫查詢:{name}', 'Knowledge-base query: {name}', '知识库查询:{name}', 'ナレッジベース検索:{name}', '지식 베이스 조회: {name}'],
  rt_runner: ['執行容器(Fargate)', 'Runner container (Fargate)', '执行容器(Fargate)', '実行コンテナ(Fargate)', '실행 컨테이너(Fargate)'],
  rt_browser: ['瀏覽器容器(Fargate)', 'Browser container (Fargate)', '浏览器容器(Fargate)', 'ブラウザコンテナ(Fargate)', '브라우저 컨테이너(Fargate)'],
  rt_emulator: ['Android 容器主機(EC2)', 'Android container host (EC2)', 'Android 容器主机(EC2)', 'Android コンテナホスト(EC2)', 'Android 컨테이너 호스트(EC2)'],
  rt_windows: ['Windows GPU 主機(GameLift Streams)', 'Windows GPU host (GameLift Streams)', 'Windows GPU 主机(GameLift Streams)', 'Windows GPU ホスト(GameLift Streams)', 'Windows GPU 호스트(GameLift Streams)'],
  rt_keepalive: ['長時保活容器(Fargate)', 'Long-run keep-alive (Fargate)', '长时保活容器(Fargate)', '長時間キープアライブ(Fargate)', '장시간 유지 컨테이너(Fargate)'],
  total: ['合計', 'Total', '合计', '合計', '합계'],
  storage: ['儲存:{size}({n} 個檔案),每月約 {usd}', 'Storage: {size} ({n} files), about {usd} per month', '存储:{size}({n} 个文件),每月约 {usd}', 'ストレージ:{size}({n} ファイル)、月額約 {usd}', '저장: {size}({n}개 파일), 월 약 {usd}'],
  storageNote: ['截圖、影片、日誌在保留期間每月持續計費(S3 標準 US$0.023/GB-月),不計入本次合計與預算。', 'Screenshots, video and logs are billed monthly while kept (S3 Standard US$0.023/GB-month); not included in this total or the budget.', '截图、视频、日志在保留期间每月持续计费(S3 标准 US$0.023/GB-月),不计入本次合计与预算。', 'スクリーンショット・動画・ログは保存中、毎月課金されます(S3 標準 US$0.023/GB-月)。今回の合計と予算には含みません。', '스크린샷·영상·로그는 보관하는 동안 매월 과금됩니다(S3 Standard US$0.023/GB-월). 이번 합계와 예산에는 포함되지 않습니다.'],
  sharedNote: ['平台共用的固定費用(NAT Gateway 時數、UI-TARS、知識庫向量儲存、Lambda / API 等)不分攤到單次測試,見「費用分析」頁的「共用服務」欄。', 'Shared platform costs (NAT Gateway hours, UI-TARS, knowledge-base vector storage, Lambda / API, …) are not split into runs; see the Shared services column on the Cost page.', '平台共用的固定费用(NAT Gateway 时数、UI-TARS、知识库向量存储、Lambda / API 等)不分摊到单次测试,见“费用分析”页的“共用服务”栏。', 'プラットフォーム共通の固定費(NAT Gateway 時間、UI-TARS、ナレッジベースのベクトル保存、Lambda / API など)は各テストに配分しません。「費用分析」ページの「共用サービス」列を参照してください。', '플랫폼 공용 고정비(NAT Gateway 시간, UI-TARS, 지식 베이스 벡터 저장, Lambda / API 등)는 각 테스트에 배분하지 않습니다. "비용 분석" 페이지의 "공용 서비스" 열을 참고하세요.'],
  priceNote: ['單價:AWS 官方價目(us-west-2、On-demand,{date} 取得)。實際費用以 AWS 帳單為準。', 'Prices: AWS official list prices (us-west-2, on-demand, retrieved {date}). Your AWS bill is the final word.', '单价:AWS 官方价目(us-west-2、On-demand,{date} 获取)。实际费用以 AWS 账单为准。', '単価:AWS 公式料金(us-west-2、オンデマンド、{date} 取得)。実際の費用は AWS の請求書が基準です。', '단가: AWS 공식 요금(us-west-2, 온디맨드, {date} 기준). 실제 비용은 AWS 청구서가 기준입니다.'],
  legacy: ['這是計量功能上線前的測試:執行環境以狀態時間估算,沒有網路與 S3 請求的量測。', 'This run predates cost metering: runtime is estimated from status times; network and S3 requests were not measured.', '这是计量功能上线前的测试:执行环境以状态时间估算,没有网络与 S3 请求的量测。', '費用計測の導入前のテストです。実行環境はステータス時刻から推定し、ネットワークと S3 リクエストは計測していません。', '비용 계량 도입 전의 테스트입니다. 실행 환경은 상태 시각으로 추정했으며 네트워크와 S3 요청은 측정하지 않았습니다.'],
  devicePending: ['Device Farm 的計量分鐘在 session 結束後幾分鐘內才會出現,目前先以開始到結束的時間估算。', 'Device Farm metered minutes appear a few minutes after the session ends; estimated from start-to-end time for now.', 'Device Farm 的计量分钟在 session 结束后几分钟内才会出现,目前先以开始到结束的时间估算。', 'Device Farm の計測分数はセッション終了の数分後に反映されます。現在は開始〜終了の時間で推定しています。', 'Device Farm 계량 분은 세션 종료 몇 분 후에 반영됩니다. 현재는 시작~종료 시간으로 추정합니다.'],
  deviceUnavailable: ['無法讀取 Device Farm 用量,真機費用暫未列出。', 'Device Farm usage could not be read; device cost is not shown yet.', '无法读取 Device Farm 用量,真机费用暂未列出。', 'Device Farm の使用量を読み取れないため、実機費用はまだ表示されていません。', 'Device Farm 사용량을 읽을 수 없어 기기 비용이 아직 표시되지 않습니다.'],
  unpriced: ['查無單價的模型:{m}(金額以 0 計,請通知管理員)', 'Model without a price: {m} (counted as 0; please tell an admin)', '查无单价的模型:{m}(金额以 0 计,请通知管理员)', '単価が見つからないモデル:{m}(0 として計算。管理者に連絡してください)', '단가가 없는 모델: {m}(0으로 계산, 관리자에게 알려 주세요)'],
  notStarted: ['執行主機沒有開機(例如 AWS 當下沒有可用的主機),主機沒分配到就不計費,所以沒有執行環境費用。', 'The runtime host never started (for example AWS had no host available); unallocated hosts are not billed, so there is no runtime cost.', '执行主机没有开机(例如 AWS 当下没有可用的主机),主机没分配到就不计费,所以没有执行环境费用。', '実行ホストが起動しませんでした(例:AWS に空きホストがなかった)。割り当てられていないホストは課金されないため、実行環境の費用はありません。', '실행 호스트가 시작되지 않았습니다(예: AWS에 사용 가능한 호스트가 없음). 할당되지 않은 호스트는 과금되지 않으므로 실행 환경 비용이 없습니다.'],
  netUnmeasured: ['這個執行環境無法量測網路流量。', 'Network traffic cannot be measured in this runtime.', '这个执行环境无法量测网络流量。', 'この実行環境ではネットワーク通信量を計測できません。', '이 실행 환경에서는 네트워크 트래픽을 측정할 수 없습니다.'],
  loading: ['讀取費用中…', 'Loading cost…', '读取费用中…', '費用を読み込み中…', '비용 불러오는 중…'],
  error: ['無法讀取費用明細', 'Could not load the cost breakdown', '无法读取费用明细', '費用明細を読み込めません', '비용 내역을 불러올 수 없습니다'],
  source: ['官方價目', 'Official price', '官方价目', '公式料金', '공식 요금'],
} as const satisfies Record<string, L5>;

const UNIT: Record<string, L5> = {
  tokens: ['tokens', 'tokens', 'tokens', 'tokens', 'tokens'],
  hour: ['小時', 'h', '小时', '時間', '시간'],
  'device-minute': ['裝置分鐘', 'device-min', '设备分钟', 'デバイス分', '기기 분'],
  query: ['次查詢', 'queries', '次查询', '回', '회'],
  GB: ['GB', 'GB', 'GB', 'GB', 'GB'],
  request: ['次', 'requests', '次', '回', '회'],
};

function lineLabel(l: CostLine, lc: ReturnType<typeof loc5>): string {
  const tx = (k: keyof typeof T) => pick5(T[k], lc);
  if (l.category === 'model') return modelLabel(l.id.slice('model:'.length));
  if (l.category === 'device') return tx('device');
  if (l.category === 'network') return tx('network');
  if (l.id === 's3-put') return tx('s3put');
  if (l.id === 's3-get') return tx('s3get');
  if (l.category === 'kb') return tx('kb').replace('{name}', l.label.en.replace(/^Knowledge-base query: /, ''));
  if (l.category === 'runtime') {
    const en = l.label.en;
    if (/keep-alive/i.test(en)) return tx('rt_keepalive');
    if (/Browser/i.test(en)) return tx('rt_browser');
    if (/Android container/i.test(en)) return tx('rt_emulator');
    if (/Windows/i.test(en)) return tx('rt_windows');
    return tx('rt_runner');
  }
  return lc === 'zh-Hant' ? l.label.zh : l.label.en;
}

const qtyFmt = (l: CostLine) => {
  if (l.unit === 'hour') return l.quantity < 1 ? (l.quantity * 60).toFixed(1) : l.quantity.toFixed(2);
  if (l.unit === 'GB') return (l.quantity * 1024).toFixed(1);
  return Math.round(l.quantity).toLocaleString();
};
const unitFmt = (l: CostLine, lc: ReturnType<typeof loc5>) => {
  if (l.unit === 'hour' && l.quantity < 1) return pick5(['分鐘', 'min', '分钟', '分', '분'], lc);
  if (l.unit === 'GB') return 'MB';
  return pick5(UNIT[l.unit] ?? [l.unit, l.unit, l.unit, l.unit, l.unit], lc);
};
const priceFmt = (l: CostLine) => {
  if (l.unitUsd === null) return '—';
  const per = l.unit === 'hour' ? '/h' : l.unit === 'device-minute' ? '/min' : l.unit === 'GB' ? '/GB' : l.unit === 'request' ? '/1K' : '';
  const v = l.unit === 'request' ? l.unitUsd * 1000 : l.unitUsd;
  return `US$${v < 0.01 ? v.toPrecision(3) : v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}${per}`;
};
const sizeFmt = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 ** 2).toFixed(1)} MB`);

/** 讀任務費用明細;執行中每 30 秒更新。 */
export function useJobCost(jobId: string | undefined, isLive: boolean): { view: JobCostView | null; error: boolean } {
  const [view, setView] = useState<JobCostView | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const v = await apiGet<JobCostView>(`/tasks/${jobId}/cost`);
        if (!stop) { setView(v); setError(false); }
      } catch {
        if (!stop) setError(true);
      }
      if (!stop && isLive) timer = setTimeout(() => void load(), 30_000);
    };
    void load();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [jobId, isLive]);
  return { view, error };
}

const CATS: CostLine['category'][] = ['model', 'device', 'runtime', 'kb', 'network', 'requests'];

export function JobCostPanel({ view, error, locale }: { view: JobCostView | null; error: boolean; locale: string }) {
  const lc = loc5(locale);
  const tx = (k: keyof typeof T) => pick5(T[k], lc);
  if (!view) return <p className="jcost__muted">{error ? tx('error') : tx('loading')}</p>;
  const pct = view.budgetUsd ? Math.min(100, (view.totalUsd / view.budgetUsd) * 100) : 0;
  const basisTip = { metered: tx('meteredTip'), measured: tx('measuredTip'), estimated: tx('estimatedTip') };
  const unpriced = view.notes.filter((n) => n.startsWith('model-unpriced:')).map((n) => n.slice('model-unpriced:'.length));
  return (
    <section className="jcost" aria-labelledby="jcost-title">
      <header className="jcost__head">
        <h3 id="jcost-title">{tx('title')}</h3>
        <strong className="jcost__total">{usd4(view.totalUsd)}</strong>
        <span className={`jcost__state${view.running ? ' is-live' : ''}`}>{view.running ? tx('running') : tx('final')}</span>
      </header>
      <div className="jcost__budget">
        {view.budgetUsd ? (
          <>
            <span>{tx('budget')} {usd4(view.budgetUsd)} · {pct.toFixed(0)}%</span>
            <span className="jcost__bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={tx('budget')}>
              <span style={{ width: `${pct}%` }} className={pct >= 90 ? 'is-high' : ''} />
            </span>
          </>
        ) : <span className="jcost__muted">{tx('noBudget')}</span>}
        {view.budgetStopped && <span className="jcost__stopped" role="status">{tx('budgetStopped')}</span>}
      </div>
      <div className="jcost__table-wrap">
        <table className="jcost__table">
          <thead>
            <tr>
              <th scope="col">{tx('colItem')}</th>
              <th scope="col" className="is-num">{tx('colQty')}</th>
              <th scope="col" className="is-num">{tx('colUnit')}</th>
              <th scope="col" className="is-num">{tx('colUsd')}</th>
              <th scope="col">{tx('colBasis')}</th>
            </tr>
          </thead>
          {CATS.map((cat) => {
            const rows = view.lines.filter((l) => l.category === cat);
            if (!rows.length) return null;
            const sub = rows.reduce((s, l) => s + l.usd, 0);
            return (
              <tbody key={cat}>
                <tr className="jcost__cat">
                  <th scope="rowgroup" colSpan={3}>{tx(`cat_${cat}` as keyof typeof T)}</th>
                  <td className="is-num">{usd4(sub)}</td>
                  <td />
                </tr>
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <span className="jcost__label">{lineLabel(l, lc)}</span>
                      {l.detail && <span className="jcost__detail">{l.detail}</span>}
                    </td>
                    <td className="is-num">{qtyFmt(l)} <span className="jcost__unit">{unitFmt(l, lc)}</span></td>
                    <td className="is-num">
                      {priceFmt(l)}
                      {l.sourceUrl && <a className="jcost__src" href={l.sourceUrl} target="_blank" rel="noreferrer" title={`${tx('source')}${l.usageType ? ` · ${l.usageType}` : ''}`} aria-label={tx('source')}>↗</a>}
                    </td>
                    <td className="is-num">{usd4(l.usd)}</td>
                    <td><span className={`jcost__basis is-${l.basis}`} title={basisTip[l.basis]}>{tx(l.basis)}</span></td>
                  </tr>
                ))}
              </tbody>
            );
          })}
          <tfoot>
            <tr>
              <th scope="row" colSpan={3}>{tx('total')}</th>
              <td className="is-num"><strong>{usd4(view.totalUsd)}</strong></td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="jcost__storage">
        {tx('storage').replace('{size}', sizeFmt(view.storage.bytes)).replace('{n}', `${view.storage.objects}${view.storage.truncated ? '+' : ''}`).replace('{usd}', usd4(view.storage.usdPerMonth))}
        <span className="jcost__muted"> {tx('storageNote')}</span>
      </p>
      <ul className="jcost__notes">
        {view.notes.includes('legacy-runtime-estimate') && <li>{tx('legacy')}</li>}
        {(view.notes.includes('device-minutes-pending') || view.notes.includes('device-minutes-live')) && <li>{tx('devicePending')}</li>}
        {view.notes.includes('device-minutes-unavailable') && <li>{tx('deviceUnavailable')}</li>}
        {view.notes.includes('network-unmeasured') && <li>{tx('netUnmeasured')}</li>}
        {view.notes.includes('runtime-not-started') && <li>{tx('notStarted')}</li>}
        {unpriced.length > 0 && <li>{tx('unpriced').replace('{m}', unpriced.join(', '))}</li>}
        <li>{tx('sharedNote')}</li>
        <li>{tx('priceNote').replace('{date}', view.pricesRetrieved)}</li>
      </ul>
    </section>
  );
}
