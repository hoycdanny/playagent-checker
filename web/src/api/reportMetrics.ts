import { apiGet } from './client.ts';

/** 後端的雙語標籤(zh = 繁中;其他語系前端用 tr() 取用)。 */
export interface L10nText { zh: string; en: string }

/** 送出表單可勾選的一個類型專屬指標(對齊後端 report/metricSelect.ts 的 SelectableMetric)。 */
export interface SelectableMetric {
  id: string;
  label: L10nText;
  unit: string;
  group: string;
  source: 'objective' | 'ai_evaluation';
  /** 出自哪個類型樣板(Slot、MMORPG…)。 */
  origin: { id: string; label: L10nText };
  /** 這個指標需要 AI 從畫面讀的數值。 */
  reads: L10nText[];
  /** 取消勾選時會一起移除的風險 / 放行規則數與圖表數。 */
  rules: number;
  charts: number;
}

export interface ReportMetricsView {
  /** 這次實際套用的類型(App 類型 + 知識庫綁定的類型)。 */
  genres: string[];
  profiles: Array<{ id: string; label: L10nText; version: string }>;
  /** 通用指標數(Crash、缺陷、AI 可信度、效能…;固定追蹤,不能關)。 */
  fixedCount: number;
  metrics: SelectableMetric[];
}

/**
 * 這次送出會套用哪些類型專屬指標。
 * kbIds 為空 = 不帶 kbs 參數 = 後端用 App 的預設知識庫(與送出任務時的解析規則一致)。
 */
export function getReportMetrics(appId: string, kbIds: string[]): Promise<ReportMetricsView> {
  const q = new URLSearchParams();
  if (appId) q.set('app', appId);
  if (kbIds.length > 0) q.set('kbs', kbIds.join(','));
  return apiGet<ReportMetricsView>(`/report-metrics?${q.toString()}`);
}
