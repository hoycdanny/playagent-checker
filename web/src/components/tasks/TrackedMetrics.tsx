import { useEffect, useMemo, useState } from 'react';
import { getReportMetrics, type ReportMetricsView, type SelectableMetric } from '../../api/reportMetrics.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang, tr } from '../report/reportText.ts';
import './TrackedMetrics.css';

/**
 * 送出任務前的「追蹤指標」勾選。
 *
 * 每款遊戲要驗的東西不同(拉霸看 RTP / 下注 / 派彩,MMORPG 不需要),所以清單跟著「App 類型 + 所選知識庫」
 * 走:換知識庫就重新向後端問一次這次會套用哪些類型專屬指標。預設全部勾選,客戶只需要取消不要的。
 * 通用指標(Crash、缺陷、AI 可信度、效能…)不在清單裡 —— 放行判定要靠它們,不能在這裡關掉。
 *
 * 狀態由外層保管(excluded = 取消勾選的 id),送出時原樣帶進 metricExclude。
 */
const T = {
  title: ['追蹤指標', 'Tracked metrics', '追踪指标', '追跡する指標', '추적 지표'],
  count: ['已選 {a} / {b} 項', '{a} of {b} selected', '已选 {a} / {b} 项', '{a} / {b} 件選択中', '{a} / {b}개 선택됨'],
  intro: [
    '依這款遊戲的類型與所選知識庫列出。取消勾選的指標不會計算、也不會出現在報告裡,AI 不必再去讀只為它們服務的畫面數值。',
    'Listed from this game\'s genre and the selected knowledge bases. Unticked metrics are not computed or shown in the report, and the AI no longer reads the on-screen values that only they need.',
    '依这款游戏的类型与所选知识库列出。取消勾选的指标不会计算、也不会出现在报告里,AI 不必再去读只为它们服务的画面数值。',
    'このゲームのジャンルと選択したナレッジベースから一覧を作成します。チェックを外した指標は計算もレポート掲載もされず、AI もそれ専用の画面値を読まなくなります。',
    '이 게임의 장르와 선택한 지식 베이스를 기준으로 나열합니다. 선택을 해제한 지표는 계산되지 않고 보고서에도 나오지 않으며, AI도 해당 지표 전용 화면 값을 읽지 않습니다.',
  ],
  fixed: [
    '另有 {n} 項通用指標(Crash、缺陷數、AI 可信度、效能、覆蓋率…)固定追蹤,放行判定要靠它們,不能關閉。',
    '{n} more general metrics (crashes, defect counts, AI reliability, performance, coverage…) are always tracked; release decisions depend on them, so they cannot be turned off.',
    '另有 {n} 项通用指标(Crash、缺陷数、AI 可信度、性能、覆盖率…)固定追踪,放行判定要靠它们,不能关闭。',
    '共通指標 {n} 件(クラッシュ、不具合数、AI 信頼性、性能、カバレッジなど)は常に追跡されます。リリース判定に必要なため無効にできません。',
    '공통 지표 {n}개(크래시, 결함 수, AI 신뢰도, 성능, 커버리지 등)는 항상 추적되며 출시 판정에 필요하므로 끌 수 없습니다.',
  ],
  empty: [
    '這個類型沒有額外的專屬指標。要看專屬指標,可以在上面加選對應類型的知識庫(例如拉霸、MMORPG)。',
    'This genre has no extra specific metrics. Add a matching knowledge base above (e.g. Slot, MMORPG) to see them.',
    '这个类型没有额外的专属指标。要看专属指标,可以在上面加选对应类型的知识库(例如老虎机、MMORPG)。',
    'このジャンルには追加の専用指標がありません。上で該当ジャンルのナレッジベース(スロット、MMORPG など)を追加すると表示されます。',
    '이 장르에는 추가 전용 지표가 없습니다. 위에서 해당 장르의 지식 베이스(슬롯, MMORPG 등)를 추가하면 표시됩니다.',
  ],
  loading: ['讀取指標清單…', 'Loading metrics…', '读取指标清单…', '指標一覧を読み込み中…', '지표 목록을 불러오는 중…'],
  failed: ['讀不到指標清單(不影響送出,會追蹤全部指標)', 'Could not load the metric list (you can still submit; all metrics are tracked)', '读不到指标清单(不影响提交,会追踪全部指标)', '指標一覧を取得できません(送信は可能。すべて追跡されます)', '지표 목록을 불러오지 못했습니다(제출 가능, 모든 지표를 추적합니다)'],
  all: ['全選', 'Select all', '全选', 'すべて選択', '모두 선택'],
  none: ['全不選', 'Select none', '全不选', 'すべて解除', '모두 해제'],
  aiEval: ['AI 判讀', 'AI-read', 'AI 判读', 'AI 判定', 'AI 판독'],
  aiEvalTip: ['數值由 AI 從畫面讀出後再由程式計算,建議人工確認', 'Values are read from the screen by the AI and then computed by code; worth a human check', '数值由 AI 从画面读出后再由程序计算,建议人工确认', '数値は AI が画面から読み取り、プログラムが計算します。人手での確認を推奨', '값은 AI가 화면에서 읽고 프로그램이 계산합니다. 사람의 확인을 권장'],
  reads: ['AI 要讀:{x}', 'AI reads: {x}', 'AI 要读:{x}', 'AI が読む値:{x}', 'AI가 읽는 값: {x}'],
  linked: ['取消勾選會一併移除 {r} 條判定規則、{c} 張圖', 'Unticking also removes {r} rule(s) and {c} chart(s)', '取消勾选会一并移除 {r} 条判定规则、{c} 张图', 'チェックを外すと判定ルール {r} 件・グラフ {c} 件も外れます', '선택을 해제하면 판정 규칙 {r}개, 차트 {c}개도 함께 제거됩니다'],
  gGenre: ['玩法專屬', 'Gameplay-specific', '玩法专属', 'ゲーム固有', '게임 전용'],
  gEconomy: ['經濟 / 帳務', 'Economy & ledger', '经济 / 账务', '経済・会計', '경제 / 정산'],
  gCoverage: ['覆蓋範圍', 'Coverage', '覆盖范围', 'カバレッジ', '커버리지'],
  gProgression: ['成長 / 進度', 'Progression', '成长 / 进度', '成長・進行', '성장 / 진행'],
  gUx: ['體驗', 'Experience', '体验', '体験', '경험'],
  gOther: ['其他', 'Other', '其他', 'その他', '기타'],
} as const;

const GROUP_ORDER = ['genre', 'economy', 'progression', 'coverage', 'ux'] as const;
const GROUP_KEY: Record<string, keyof typeof T> = {
  genre: 'gGenre', economy: 'gEconomy', coverage: 'gCoverage', progression: 'gProgression', ux: 'gUx',
};

export function TrackedMetrics({
  appId,
  kbIds,
  excluded,
  onChange,
  num,
}: {
  appId: string;
  /** 目前選的知識庫(空 = 後端用 App 預設,與送出時的解析一致)。 */
  kbIds: string[];
  excluded: string[];
  onChange: (next: string[]) => void;
  /** 表單區塊編號(與其他區塊一致的圓形數字)。 */
  num?: number;
}) {
  const { locale } = useI18n();
  const lang = reportLang(locale);
  const tx = (k: keyof typeof T) => pick5(T[k], lang);
  const [view, setView] = useState<ReportMetricsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const key = `${appId}|${kbIds.join(',')}`;

  // 換 App / 換知識庫 → 重新問後端。稍微延遲,連續點選知識庫時只送最後一次。
  useEffect(() => {
    if (!appId) { setView(null); return undefined; }
    let stale = false;
    setLoading(true);
    const timer = setTimeout(() => {
      getReportMetrics(appId, kbIds)
        .then((v) => { if (!stale) { setView(v); setFailed(false); } })
        .catch(() => { if (!stale) setFailed(true); })
        .finally(() => { if (!stale) setLoading(false); });
    }, 250);
    return () => { stale = true; clearTimeout(timer); };
    // key 已涵蓋 appId + kbIds
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const off = useMemo(() => new Set(excluded), [excluded]);
  const groups = useMemo(() => {
    const by = new Map<string, SelectableMetric[]>();
    for (const m of view?.metrics ?? []) by.set(m.group, [...(by.get(m.group) ?? []), m]);
    const order = [...GROUP_ORDER.filter((g) => by.has(g)), ...[...by.keys()].filter((g) => !(GROUP_ORDER as readonly string[]).includes(g))];
    return order.map((g) => ({ id: g, items: by.get(g)! }));
  }, [view]);

  if (!appId) return null;
  const total = view?.metrics.length ?? 0;
  const ids = (view?.metrics ?? []).map((m) => m.id);
  const on = ids.filter((id) => !off.has(id)).length;
  const setMany = (list: string[], checked: boolean) => {
    const next = new Set(excluded);
    for (const id of list) { if (checked) next.delete(id); else next.add(id); }
    onChange([...next]);
  };
  const multiOrigin = (view?.profiles.length ?? 0) > 2;

  return (
    <fieldset className="tform__sec tmetrics" aria-busy={loading}>
      <legend className="tform__legend">
        {num !== undefined && <span className="tform__num">{num}</span>}
        {tx('title')}
        {view && total > 0 && <span className="tform__count">{tx('count').replace('{a}', String(on)).replace('{b}', String(total))}</span>}
      </legend>
      <p className="tform__intro">{tx('intro')}</p>

      {!view && loading && <p className="tasks__field-hint">{tx('loading')}</p>}
      {failed && !view && <p className="tasks__field-hint" role="status">{tx('failed')}</p>}

      {view && total === 0 && <p className="tasks__field-hint">{tx('empty')}</p>}

      {view && total > 0 && (
        <>
          <div className="tmetrics__bar">
            <button type="button" className="tform__more" onClick={() => setMany(ids, true)} disabled={on === total}>{tx('all')}</button>
            <button type="button" className="tform__more" onClick={() => setMany(ids, false)} disabled={on === 0}>{tx('none')}</button>
          </div>
          {groups.map((g) => {
            const gIds = g.items.map((m) => m.id);
            const gOn = gIds.filter((id) => !off.has(id)).length;
            const label = tx(GROUP_KEY[g.id] ?? 'gOther');
            return (
              <div key={g.id} className="tmetrics__group" role="group" aria-label={label}>
                <label className="tmetrics__ghead">
                  <input
                    type="checkbox"
                    checked={gOn === gIds.length}
                    ref={(el) => { if (el) el.indeterminate = gOn > 0 && gOn < gIds.length; }}
                    onChange={(e) => setMany(gIds, e.target.checked)}
                  />
                  <span className="tmetrics__gname">{label}</span>
                  <span className="tform__count">{gOn} / {gIds.length}</span>
                </label>
                <ul className="tmetrics__list">
                  {g.items.map((m) => {
                    const checked = !off.has(m.id);
                    const reads = m.reads.map((r) => tr(r, lang));
                    const tip = m.rules + m.charts > 0 ? tx('linked').replace('{r}', String(m.rules)).replace('{c}', String(m.charts)) : undefined;
                    return (
                      <li key={m.id} className={`tmetrics__item${checked ? '' : ' is-off'}`}>
                        <label {...(tip ? { title: tip } : {})}>
                          <input type="checkbox" checked={checked} onChange={(e) => setMany([m.id], e.target.checked)} />
                          <span className="tmetrics__main">
                            <span className="tmetrics__name">
                              {tr(m.label, lang)}
                              {m.unit ? <span className="tmetrics__unit">{m.unit}</span> : null}
                              {m.source === 'ai_evaluation' && <span className="tmetrics__tag" title={tx('aiEvalTip')}>{tx('aiEval')}</span>}
                              {multiOrigin && <span className="tmetrics__tag tmetrics__tag--origin">{tr(m.origin.label, lang)}</span>}
                            </span>
                            {reads.length > 0 && <span className="tmetrics__reads">{tx('reads').replace('{x}', reads.join(' / '))}</span>}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </>
      )}

      {view && view.fixedCount > 0 && <p className="tasks__field-hint tmetrics__fixed">{tx('fixed').replace('{n}', String(view.fixedCount))}</p>}
    </fieldset>
  );
}
