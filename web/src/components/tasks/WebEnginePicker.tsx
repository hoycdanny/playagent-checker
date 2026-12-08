import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang } from '../report/reportText.ts';

/** 網頁測試可選的瀏覽器引擎(對齊後端 tasks.ts 的 WEB_BROWSERS)。 */
export const WEB_ENGINES = ['chromium', 'firefox', 'webkit'] as const;
export type WebEngine = (typeof WEB_ENGINES)[number];

const T = {
  title: ['瀏覽器引擎', 'Browser engines', '浏览器引擎', 'ブラウザエンジン', '브라우저 엔진'],
  count: ['已選 {n} 個', '{n} selected', '已选 {n} 个', '{n} 件選択中', '{n}개 선택됨'],
  intro: [
    '每個勾選的引擎各跑一個任務、各出一份報告,才看得出是哪個引擎出問題。費用與執行時間按引擎數倍增。',
    'Each ticked engine runs as its own task with its own report, so you can tell which engine has the problem. Cost and run time scale with the number of engines.',
    '每个勾选的引擎各跑一个任务、各出一份报告,才看得出是哪个引擎出问题。费用与执行时间按引擎数倍增。',
    'チェックしたエンジンごとに個別のタスクとレポートを作成するので、どのエンジンで問題が起きたか分かります。費用と実行時間はエンジン数に比例します。',
    '선택한 엔진마다 작업과 보고서가 따로 만들어져 어느 엔진에서 문제가 생겼는지 알 수 있습니다. 비용과 실행 시간은 엔진 수에 비례합니다.',
  ],
  chromium: ['Chromium(Chrome / Edge)', 'Chromium (Chrome / Edge)', 'Chromium(Chrome / Edge)', 'Chromium(Chrome / Edge)', 'Chromium(Chrome / Edge)'],
  firefox: ['Firefox', 'Firefox', 'Firefox', 'Firefox', 'Firefox'],
  webkit: ['WebKit(Safari 引擎)', 'WebKit (Safari engine)', 'WebKit(Safari 引擎)', 'WebKit(Safari エンジン)', 'WebKit(Safari 엔진)'],
  noteFirefox: ['不支援弱網模擬;即時畫面約每秒 4 張', 'No weak-network simulation; live view about 4 frames/s', '不支持弱网模拟;实时画面约每秒 4 张', '低速回線の模擬は不可。ライブ画面は毎秒約 4 枚', '저속망 시뮬레이션 미지원, 실시간 화면 초당 약 4장'],
  noteWebkit: ['Linux 上的 WebKit,不等於 macOS / iOS 的 Safari;不支援弱網模擬', 'WebKit on Linux, not Safari on macOS / iOS; no weak-network simulation', 'Linux 上的 WebKit,不等于 macOS / iOS 的 Safari;不支持弱网模拟', 'Linux 上の WebKit で、macOS / iOS の Safari とは異なります。低速回線の模擬は不可', 'Linux의 WebKit이며 macOS / iOS Safari와 다릅니다. 저속망 시뮬레이션 미지원'],
  single: ['準備環境 / 手動建立快照只用第一個勾選的引擎', 'Environment prep / manual snapshots use only the first ticked engine', '准备环境 / 手动建立快照只用第一个勾选的引擎', '環境準備 / 手動スナップショットは最初にチェックしたエンジンのみ使用', '환경 준비 / 수동 스냅샷은 처음 선택한 엔진만 사용'],
} as const;

export function WebEnginePicker({
  value,
  onChange,
  singleOnly,
  num,
}: {
  value: WebEngine[];
  onChange: (next: WebEngine[]) => void;
  /** 只會用第一個(準備環境 / 手動快照)。 */
  singleOnly?: boolean;
  num?: number;
}) {
  const { locale } = useI18n();
  const lang = reportLang(locale);
  const tx = (k: keyof typeof T) => pick5(T[k], lang);
  const toggle = (e: WebEngine, on: boolean) => {
    const next = on ? [...value, e] : value.filter((x) => x !== e);
    // 至少留一個(全部取消 = 沒有引擎可跑)。
    onChange(next.length ? WEB_ENGINES.filter((x) => next.includes(x)) : value);
  };
  return (
    <fieldset className="tform__sec">
      <legend className="tform__legend">
        {num !== undefined && <span className="tform__num">{num}</span>}
        {tx('title')}
        <span className="tform__count">{tx('count').replace('{n}', String(value.length))}</span>
      </legend>
      <p className="tform__intro">{tx('intro')}</p>
      <div className="tform__chips" role="group" aria-label={tx('title')}>
        {WEB_ENGINES.map((e) => {
          const on = value.includes(e);
          const note = e === 'firefox' ? tx('noteFirefox') : e === 'webkit' ? tx('noteWebkit') : undefined;
          return (
            <button
              key={e}
              type="button"
              className={`tform__chip${on ? ' is-on' : ''}`}
              aria-pressed={on}
              {...(note ? { title: note } : {})}
              onClick={() => toggle(e, !on)}
            >
              <span aria-hidden="true">{on ? '✓' : '+'}</span><span>{tx(e)}</span>
            </button>
          );
        })}
      </div>
      {value.some((e) => e !== 'chromium') && (
        <p className="tasks__field-hint">
          {value.filter((e) => e !== 'chromium').map((e) => `${tx(e)}:${tx(e === 'firefox' ? 'noteFirefox' : 'noteWebkit')}`).join(' · ')}
        </p>
      )}
      {singleOnly && value.length > 1 && <p className="tasks__field-hint">{tx('single')}</p>}
    </fieldset>
  );
}
