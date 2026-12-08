/**
 * 送出任務前的「追蹤指標」選擇。
 *
 * 為什麼需要:每款遊戲要驗的東西不同。拉霸要看 RTP / 下注 / 派彩,MMORPG 不需要;
 * 知識庫(類型)決定「可以追蹤哪些」,客戶在送出前再勾掉不需要的。
 *
 * 可選的範圍:只有「類型專屬」的指標(Slot 的 RTP、Casino 的局數、RPG 的等級…)。
 * GLOBAL 樣板的通用指標(Crash、缺陷數、AI 可信度、效能、覆蓋率…)一律追蹤,不能關 ——
 * 放行判定(NOT_READY / INSUFFICIENT_TESTING)靠它們,讓人在送出表單上一鍵關掉,
 * 等於可以不小心把「Crash 超標」從報告裡拿掉。
 *
 * 取消勾選的效果(全部由這份清單推導,不必逐項手動設定):
 *   ① 指標不再計算、不出現在報告
 *   ② 只靠這些指標判定的風險 / 放行規則一併移除(留著會變成「找不到指標」的空規則)
 *   ③ 只為這些指標畫的圖表一併移除
 *   ④ AI 不再被要求每步讀對應的畫面數值(省 prompt、省模型時間)
 *      —— 但只在「沒有任何保留下來的指標或圖表還需要它」時才移除,共用的欄位不會被誤砍。
 */
import { applyExclude, getGenreProfile, GLOBAL_PROFILE, mergeProfiles, metricOrigin, type MergedProfile } from './profiles.js';
import type { ChartDefinition, L10n, MetricDefinition, MetricGroup, MetricSource, MetricUnit, SpecExclude } from './types.js';

/** 一次最多接受幾個取消勾選的指標(防呆;全部類型樣板加起來也遠低於這個數)。 */
export const MAX_METRIC_EXCLUDE = 300;
const SAFE_ID = /^[a-zA-Z][a-zA-Z0-9_]{0,60}$/;

/** 清洗客戶端送來的取消勾選清單:只收安全的 id、去重、限量。不是陣列 = 沒帶(undefined)。 */
export function parseMetricExclude(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string' || !SAFE_ID.test(v) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= MAX_METRIC_EXCLUDE) break;
  }
  return out.length ? out : undefined;
}

/**
 * 內建計算器(calc.kind = 'builtin')要讀哪些畫面數值。obs_* 型的指標從 calc.key 就看得出來,
 * builtin 的欄位藏在程式裡,所以這裡明列(只列有用到觀測欄位的;沒列 = 不吃觀測欄位)。
 * 漏列的後果只是「取消勾選後那個欄位還是會要求 AI 讀」,不會算錯,所以寧可少列。
 */
const BUILTIN_READS: Record<string, string[]> = {
  spin_count: ['spun'],
  autospin_spins: ['balance', 'autospin_left'],
  autospin_rtp: ['balance', 'bet', 'autospin_left'],
  win_count: ['win', 'spun'],
  loss_count: ['win', 'spun'],
  hit_frequency: ['win', 'spun'],
  hit_frequency_deviation_pp: ['win', 'spun'],
  total_bet: ['bet'],
  total_win: ['win'],
  observed_rtp: ['bet', 'win', 'balance', 'non_slot_credit', 'spun'],
  rtp_deviation_pp: ['bet', 'win', 'balance', 'non_slot_credit', 'spun'],
  rtp_significant_deviation_pp: ['bet', 'win', 'balance', 'non_slot_credit', 'spun'],
  balance_checks: ['balance', 'bet', 'win'],
  balance_accuracy: ['balance', 'bet', 'win'],
  balance_mismatch_count: ['balance', 'bet', 'win'],
  balance_mismatch_plausible_count: ['balance', 'bet', 'win'],
  bet_out_of_range_count: ['bet'],
  win_cap_violation_count: ['bet', 'win'],
};

/** 內建圖表(不是 obs_timeline)是為哪些指標畫的。obs_timeline 圖由它讀的欄位推導。 */
const CHART_METRICS: Record<string, string[]> = {
  rtp_convergence: ['observed_rtp'],
  win_loss_donut: ['win_count', 'loss_count'],
  bet_vs_payout: ['total_bet', 'total_win'],
};

const GLOBAL_IDS = new Set(GLOBAL_PROFILE.metrics.map((m) => m.id));

/** 這個指標需要 AI 讀哪些觀測欄位。 */
function readsOf(m: MetricDefinition): string[] {
  const c = m.calc;
  if (c.kind === 'spec') return [];
  const own = c.kind === 'builtin' ? [] : [c.key];
  return [...own, ...(BUILTIN_READS[m.id] ?? [])];
}

/** 這張圖是為哪些指標畫的(空 = 通用圖,不跟任何指標綁定,一律保留)。 */
function chartOwners(c: ChartDefinition, metrics: MetricDefinition[]): string[] {
  const fixed = CHART_METRICS[c.id];
  if (fixed) return fixed;
  if (c.source.kind === 'obs_timeline') {
    const key = c.source.key;
    return metrics.filter((m) => readsOf(m).includes(key)).map((m) => m.id);
  }
  return [];
}

/**
 * 套用客戶取消勾選的指標。回新的 profile(不改原物件)。
 * GLOBAL 的通用指標忽略(固定追蹤)。
 */
export function applyMetricExclude(p: MergedProfile, ids: readonly string[] | undefined): MergedProfile {
  if (!ids || ids.length === 0) return p;
  const off = new Set(ids.filter((id) => !GLOBAL_IDS.has(id)));
  const dropped = p.metrics.filter((m) => off.has(m.id));
  if (dropped.length === 0) return p;

  const keptMetrics = p.metrics.filter((m) => !off.has(m.id));
  // 圖表:只為被關掉的指標畫的 → 一起拿掉。
  const hidden = new Set(
    p.charts
      .filter((c) => {
        const owners = chartOwners(c, p.metrics);
        return owners.length > 0 && owners.every((id) => off.has(id));
      })
      .map((c) => c.id),
  );
  const keptCharts = p.charts.filter((c) => !hidden.has(c.id));

  // 觀測欄位:被關掉的東西讀的欄位,扣掉「保留下來的指標與圖表還需要的」。
  const claimed = new Set<string>();
  for (const m of dropped) for (const k of readsOf(m)) claimed.add(k);
  for (const c of p.charts) if (hidden.has(c.id) && c.source.kind === 'obs_timeline') claimed.add(c.source.key);
  const needed = new Set<string>();
  for (const m of keptMetrics) for (const k of readsOf(m)) needed.add(k);
  for (const c of keptCharts) if (c.source.kind === 'obs_timeline') needed.add(c.source.key);

  return {
    ...p,
    metrics: keptMetrics,
    charts: keptCharts,
    riskRules: p.riskRules.filter((r) => !off.has(r.metric)),
    releaseRules: p.releaseRules.filter((r) => !off.has(r.metric)),
    observe: p.observe.filter((o) => !(claimed.has(o.key) && !needed.has(o.key))),
    // 參考區間是「寫進 AI 分析的提醒」:指標都不追蹤了,就不該再提它。
    ...(p.referenceBands ? { referenceBands: p.referenceBands.filter((b) => !off.has(b.metric)) } : {}),
  };
}

// ───────────────────────── 送出表單用的清單 ─────────────────────────

export interface SelectableMetric {
  id: string;
  label: L10n;
  unit: MetricUnit;
  group: MetricGroup;
  source: MetricSource;
  /** 這個指標出自哪個類型樣板。 */
  origin: { id: string; label: L10n };
  /** 這個指標需要 AI 從畫面讀的數值(例如「下注額」「餘額」);供表單提示「勾選 = 會要求 AI 讀這些」。 */
  reads: L10n[];
  /** 連動:取消勾選會一起移除幾條風險 / 放行規則、幾張圖。 */
  rules: number;
  charts: number;
}

export interface SelectableMetrics {
  /** 這次合併了哪些樣板(通用 + 各類型)。 */
  profiles: Array<{ id: string; label: L10n; version: string }>;
  /** 通用指標數(固定追蹤,不可關)。 */
  fixedCount: number;
  metrics: SelectableMetric[];
}

/**
 * 依「這次會套用的類型」列出可勾選的指標。
 * @param genres App 類型 ∪ 所選(含自動掛上的內建)知識庫綁定的類型
 * @param exclude 知識庫報告規格已停用的項目(那些客戶已在知識庫裡關掉,這裡不再列出)
 */
export function listSelectableMetrics(genres: string[], exclude?: SpecExclude): SelectableMetrics {
  const merged = applyExclude(mergeProfiles(genres), exclude);
  const origin = metricOrigin(genres);
  const labelOfObs = new Map(merged.observe.map((o) => [o.key, o.label]));
  const metrics: SelectableMetric[] = [];
  for (const m of merged.metrics) {
    if (GLOBAL_IDS.has(m.id)) continue;
    const oid = origin.get(m.id) ?? 'global';
    const oprof = oid === 'global' ? GLOBAL_PROFILE : getGenreProfile(oid);
    const owned = (c: ChartDefinition) => {
      const owners = chartOwners(c, merged.metrics);
      return owners.length > 0 && owners.includes(m.id);
    };
    metrics.push({
      id: m.id,
      label: m.label,
      unit: m.unit,
      group: m.group,
      source: m.source,
      origin: { id: oid, label: oprof?.label ?? { zh: oid, en: oid } },
      reads: [...new Set(readsOf(m))].map((k) => labelOfObs.get(k)).filter((l): l is L10n => !!l),
      rules: merged.riskRules.filter((r) => r.metric === m.id).length + merged.releaseRules.filter((r) => r.metric === m.id).length,
      charts: merged.charts.filter(owned).length,
    });
  }
  return {
    profiles: merged.sources.map((s) => ({ id: s.id, label: s.label, version: s.version })),
    fixedCount: merged.metrics.length - metrics.length,
    metrics,
  };
}
