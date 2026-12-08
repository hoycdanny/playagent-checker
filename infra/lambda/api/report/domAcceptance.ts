/**
 * 網頁 DOM 準備 / 檢查 / 禁止(案例 dom:)→ 驗收項目與缺陷。
 *
 * runner 依選擇器直接執行(不經 AI),逐項寫進 report.json 的 domChecks。這裡只做判定:
 *   - 準備動作(click / type)失敗 → 測試執行問題(結論 BLOCKED):後面要測的狀態沒有建立起來。
 *   - 檢查(exists / text / …)不通過 → 遊戲問題(結論 FAIL)。例外:
 *       選擇器對到多個元件或語法錯誤 → 案例寫法問題(BLOCKED);
 *       結束時的檢查但 AI 流程沒有完成 → 狀態沒走到,不能怪遊戲(BLOCKED)。
 *   - 禁止的元件出現在 DOM → 遊戲問題(FAIL)+ 一筆缺陷(隱藏的也算:開發者工具找得到就能被操作)。
 *   - 沒有觸發到(url: 沒進到那一頁)→「本次未涵蓋」,列出但不影響結論。
 *
 * 文字都由結構化欄位(code、matched、actual…)組成,不沿用 runner 的中文說明,各語系才一致。
 * 純函式、確定性。
 */
import type { AcceptanceCriterion } from './acceptance.js';
import type { Finding, L10n } from './types.js';

const L = (zh: string, en: string): L10n => ({ zh, en });

export interface DomCheckResult {
  id: string;
  line: string;
  kind: 'setup' | 'check' | 'forbid';
  action: string;
  when: string;
  selector: string;
  status: 'pass' | 'fail' | 'error' | 'skipped' | 'not_triggered';
  code?: string;
  attr?: string;
  op?: 'equals' | 'contains';
  expected?: string;
  expectedCount?: number;
  text?: string;
  matched?: number;
  visible?: boolean;
  html?: string;
  tag?: string;
  actual?: string;
  via?: 'script' | 'fill';
  step?: number;
  url?: string;
  frameUrl?: string;
  runState?: string;
  blockedBy?: string;
  missing?: string[];
  detail?: string;
  checks?: number;
}

/** 驗收項目附帶的 DOM 證據(報告顯示 HTML 片段與可見性)。 */
export interface DomEvidence {
  when: string;
  selector: string;
  html?: string;
  visible?: boolean;
  url?: string;
  frameUrl?: string;
  via?: 'script' | 'fill';
}

const STATUSES = new Set(['pass', 'fail', 'error', 'skipped', 'not_triggered']);
const str = (v: unknown, n = 400): string | undefined => (typeof v === 'string' ? v.slice(0, n) : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** report.json 的 domChecks → 結果清單(舊報告沒有 → undefined)。 */
export function domChecksOf(raw: Record<string, unknown>): DomCheckResult[] | undefined {
  const dc = raw['domChecks'];
  if (!dc || typeof dc !== 'object') return undefined;
  const items = (dc as { items?: unknown }).items;
  if (!Array.isArray(items)) return undefined;
  const out: DomCheckResult[] = [];
  for (const x of items.slice(0, 40)) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const id = str(o['id'], 20);
    const status = str(o['status'], 20);
    const kind = str(o['kind'], 10);
    if (!id || !status || !STATUSES.has(status) || (kind !== 'setup' && kind !== 'check' && kind !== 'forbid')) continue;
    out.push({
      id,
      line: str(o['line'], 300) ?? '',
      kind,
      action: str(o['action'], 20) ?? '',
      when: str(o['when'], 210) ?? '',
      selector: str(o['selector'], 300) ?? '',
      status: status as DomCheckResult['status'],
      ...(str(o['code'], 40) ? { code: str(o['code'], 40)! } : {}),
      ...(str(o['attr'], 80) ? { attr: str(o['attr'], 80)! } : {}),
      ...(o['op'] === 'equals' || o['op'] === 'contains' ? { op: o['op'] } : {}),
      ...(str(o['expected'], 300) !== undefined ? { expected: str(o['expected'], 300)! } : {}),
      ...(num(o['expectedCount']) !== undefined ? { expectedCount: num(o['expectedCount'])! } : {}),
      ...(num(o['matched']) !== undefined ? { matched: num(o['matched'])! } : {}),
      ...(typeof o['visible'] === 'boolean' ? { visible: o['visible'] } : {}),
      ...(str(o['html'], 420) ? { html: str(o['html'], 420)! } : {}),
      ...(str(o['actual'], 310) !== undefined ? { actual: str(o['actual'], 310)! } : {}),
      ...(o['via'] === 'script' || o['via'] === 'fill' ? { via: o['via'] } : {}),
      ...(num(o['step']) !== undefined ? { step: num(o['step'])! } : {}),
      ...(str(o['url'], 300) ? { url: str(o['url'], 300)! } : {}),
      ...(str(o['frameUrl'], 200) ? { frameUrl: str(o['frameUrl'], 200)! } : {}),
      ...(str(o['runState'], 30) ? { runState: str(o['runState'], 30)! } : {}),
      ...(str(o['blockedBy'], 20) ? { blockedBy: str(o['blockedBy'], 20)! } : {}),
      ...(Array.isArray(o['missing']) ? { missing: (o['missing'] as unknown[]).map((m) => String(m).slice(0, 80)).slice(0, 10) } : {}),
      ...(str(o['detail'], 240) ? { detail: str(o['detail'], 240)! } : {}),
      ...(num(o['checks']) !== undefined ? { checks: num(o['checks'])! } : {}),
    });
  }
  return out;
}

const SINGLE = new Set(['click', 'type', 'exists', 'visible', 'hidden', 'text', 'value', 'attr']);

function requirementOf(action: string): L10n {
  switch (action) {
    case 'click': return L('以腳本點擊這個元件(不是玩家操作,元件可以是隱藏的)', 'Click this element by script (not a player action; the element may be hidden)');
    case 'type': return L('把文字填進這個欄位(看得見的欄位照輸入方式填,隱藏欄位用腳本設定值)', 'Fill this field with the text (visible fields are filled like typing; hidden fields are set by script)');
    case 'exists': return L('元件存在於 DOM(可以是隱藏的)', 'The element exists in the DOM (it may be hidden)');
    case 'visible': return L('元件存在且在畫面上看得見', 'The element exists and is visible on screen');
    case 'hidden': return L('元件存在但在畫面上看不見', 'The element exists but is not visible on screen');
    case 'text': return L('元件的文字內容符合預期', 'The element text matches the expectation');
    case 'value': return L('欄位的值符合預期', 'The field value matches the expectation');
    case 'attr': return L('元件有這個屬性,且值符合預期(有寫預期值時)', 'The element has this attribute, with the expected value when one is given');
    case 'count': return L('符合選擇器的元件數量符合預期', 'The number of elements matching the selector is as expected');
    default: return L('整個執行過程中(開始、每一步之後、結束)DOM 裡都不能出現這個元件,隱藏的也算', 'This element must never be in the DOM during the run (at start, after every step, at the end), hidden ones included');
  }
}

function thresholdOf(r: DomCheckResult): L10n | undefined {
  if (r.kind === 'forbid') return L('0 個', '0');
  if (r.action === 'count' && r.expectedCount !== undefined) return L(`${r.expectedCount} 個`, `${r.expectedCount}`);
  if (r.action === 'attr' && r.op === undefined) return L(`有屬性 ${r.attr ?? ''}`, `has attribute ${r.attr ?? ''}`);
  if (r.expected !== undefined) {
    return r.op === 'contains' ? L(`包含「${r.expected}」`, `contains "${r.expected}"`) : L(`等於「${r.expected}」`, `equals "${r.expected}"`);
  }
  if (SINGLE.has(r.action)) return L('剛好對到 1 個元件', 'exactly 1 matching element');
  return undefined;
}

function visibilityOf(v: boolean | undefined): L10n {
  return v ? L('看得見', 'visible') : L('隱藏', 'hidden');
}

function joinL(parts: L10n[]): L10n {
  return L(parts.map((p) => p.zh).join(';'), parts.map((p) => p.en).join('; '));
}

function actualOf(r: DomCheckResult): L10n {
  switch (r.status) {
    case 'pass': {
      if (r.kind === 'forbid') return L(`沒有出現(檢查 ${r.checks ?? 1} 次)`, `Not present (checked ${r.checks ?? 1} time(s))`);
      if (r.action === 'count') return L(`對到 ${r.matched ?? 0} 個`, `${r.matched ?? 0} matched`);
      const vis = visibilityOf(r.visible);
      const parts: L10n[] = [L(`對到 1 個(${vis.zh})`, `1 match (${vis.en})`)];
      if (r.action === 'click') parts.push(L('已用腳本點擊', 'clicked by script'));
      if (r.action === 'type') parts.push(r.via === 'fill' ? L('已照輸入方式填入', 'filled like typing') : L('已用腳本設定值', 'value set by script'));
      if (r.actual !== undefined && (r.action === 'text' || r.action === 'value' || (r.action === 'attr' && r.op !== undefined))) parts.push(L(`讀到「${r.actual}」`, `read "${r.actual}"`));
      return joinL(parts);
    }
    case 'skipped': return L(`沒有執行:同一時機的準備動作 ${r.blockedBy ?? ''} 沒有成功`, `Not run: setup ${r.blockedBy ?? ''} at the same trigger did not succeed`);
    case 'not_triggered':
      if (r.code === 'url_not_reached') return L(`本次沒有進入網址含「${r.when.slice(4)}」的頁面`, `No page whose URL contains "${r.when.slice(4)}" was reached`);
      if (r.code === 'cancelled') return L('使用者取消,沒有執行結束時的檢查', 'Cancelled by the user; end checks were not run');
      return L('本次沒有執行到', 'Not reached in this run');
    default: break;
  }
  switch (r.code) {
    case 'not_found': return L('等到時限,選擇器都沒有對到任何元件', 'No element matched the selector before the wait ran out');
    case 'ambiguous': return L(`選擇器對到 ${r.matched ?? 0} 個元件(需要剛好 1 個;請改用更精確的選擇器,建議 data-testid)`, `The selector matched ${r.matched ?? 0} elements (exactly 1 is required; use a more specific selector, ideally data-testid)`);
    case 'mismatch': return L(`讀到「${r.actual ?? ''}」`, `Read "${r.actual ?? ''}"`);
    case 'no_value': return r.action === 'attr' ? L(`元件沒有屬性 ${r.attr ?? ''}`, `The element has no attribute ${r.attr ?? ''}`) : L('元件沒有可讀的值', 'The element has no readable value');
    case 'not_visible': return L('元件存在,但在時限內一直看不見', 'The element exists but stayed invisible until the wait ran out');
    case 'is_visible': return L('元件存在,但在時限內一直看得見', 'The element exists but stayed visible until the wait ran out');
    case 'count': return L(`對到 ${r.matched ?? 0} 個`, `${r.matched ?? 0} matched`);
    case 'present': {
      const vis = visibilityOf(r.visible);
      return L(`第 ${r.step ?? 0} 步時發現 ${r.matched ?? 1} 個(${vis.zh})`, `Found ${r.matched ?? 1} at step ${r.step ?? 0} (${vis.en})`);
    }
    case 'selector_syntax': return L(`選擇器語法錯誤:${r.detail ?? ''}`, `Selector syntax error: ${r.detail ?? ''}`);
    case 'missing_credential': return L(`引用的憑證尚未設定:${(r.missing ?? []).join(', ')}`, `Referenced credentials are not set: ${(r.missing ?? []).join(', ')}`);
    default: return L(`執行失敗:${r.detail ?? ''}`, `Execution failed: ${r.detail ?? ''}`);
  }
}

function titleOf(r: DomCheckResult): L10n {
  const what = `${r.action} ${r.selector}`;
  if (r.kind === 'forbid') return L(`不應存在的元件:${r.selector}`, `Must not exist: ${r.selector}`);
  if (r.kind === 'setup') return L(`DOM 準備:${what}`, `DOM setup: ${what}`);
  return L(`DOM 檢查:${what}`, `DOM check: ${what}`);
}

function whenOf(when: string): L10n {
  if (when === 'start') return L('開始時', 'at start');
  if (when === 'end') return L('結束時', 'at the end');
  if (when === 'always') return L('全程', 'throughout');
  return L(`進入網址含「${when.slice(4)}」的頁面時`, `on reaching a URL containing "${when.slice(4)}"`);
}

/**
 * @param expected job.json 裡的 dom 項目數;有寫 dom: 卻沒有任何結果(runner 沒回報)時要讓人看到。
 */
export function buildDomCriteria(results: DomCheckResult[] | undefined, opts: { expected: number }): AcceptanceCriterion[] {
  if (!results || results.length === 0) {
    if (!opts.expected) return [];
    return [{
      id: 'AC-DOM', group: 'dom', level: 'must', basis: 'deterministic',
      title: L('DOM 準備 / 檢查', 'DOM setup / checks'),
      requirement: L(`測試腳本的 dom: 有 ${opts.expected} 項,每一項都要有執行結果`, `The test script's dom: block has ${opts.expected} item(s); each needs a result`),
      actual: L('沒有任何 DOM 結果(執行端沒有回報)', 'No DOM results (the runner reported none)'),
      result: 'not_evaluable', attribution: 'test_execution',
      evidenceSteps: [], relatedFindings: [], sources: [{ kind: 'case', ref: 'dom' }],
    }];
  }
  return results.map((r) => {
    const base = {
      id: `AC-${r.id}`,
      group: 'dom' as const,
      level: 'must' as const,
      basis: 'deterministic' as const,
      title: titleOf(r),
      requirement: L(`${whenOf(r.when).zh}:${requirementOf(r.kind === 'forbid' ? 'forbid' : r.action).zh}`, `${whenOf(r.when).en}: ${requirementOf(r.kind === 'forbid' ? 'forbid' : r.action).en}`),
      ...(thresholdOf(r) ? { threshold: thresholdOf(r)! } : {}),
      actual: actualOf(r),
      evidenceSteps: r.step !== undefined ? [r.step] : [],
      relatedFindings: r.kind === 'forbid' && r.code === 'present' ? [`DEF-${r.id}`] : [],
      sources: [{ kind: 'case' as const, ref: 'dom', quote: r.line }],
      dom: {
        when: r.when,
        selector: r.selector,
        ...(r.html ? { html: r.html } : {}),
        ...(r.visible !== undefined ? { visible: r.visible } : {}),
        ...(r.url ? { url: r.url } : {}),
        ...(r.frameUrl ? { frameUrl: r.frameUrl } : {}),
        ...(r.via ? { via: r.via } : {}),
      },
    };
    if (r.status === 'pass') return { ...base, result: 'pass' as const };
    if (r.status === 'not_triggered') return { ...base, result: 'not_evaluable' as const, notExercised: true };
    if (r.status === 'skipped') return { ...base, result: 'not_evaluable' as const, attribution: 'test_execution' as const };
    if (r.status === 'error') return { ...base, result: 'not_evaluable' as const, attribution: 'test_execution' as const, note: L('案例寫法或執行環境的問題,不是遊戲問題;修正後重測。', 'A problem with the case or the run environment, not the game; fix it and re-run.') };
    // fail
    if (r.kind === 'setup') {
      return { ...base, result: 'fail' as const, attribution: 'test_execution' as const, note: L('準備動作沒有成功,後面要測的狀態沒有建立起來,這次結果不能拿來驗收。', 'The setup did not succeed, so the state to be tested was never created; this run cannot be used for acceptance.') };
    }
    if (r.code === 'ambiguous') {
      return { ...base, result: 'fail' as const, attribution: 'test_execution' as const, note: L('選擇器對到多個元件,是案例寫法問題,不是遊戲問題。', 'The selector matched several elements; this is a problem with the case, not the game.') };
    }
    if (r.kind === 'check' && r.when === 'end' && r.runState && r.runState !== 'pass') {
      return { ...base, result: 'fail' as const, attribution: 'test_execution' as const, note: L('AI 流程沒有完成就做了結束時的檢查,預期的狀態可能根本沒走到,不歸因於遊戲。', 'The end check ran although the AI flow did not complete; the expected state may never have been reached, so this is not attributed to the game.') };
    }
    return { ...base, result: 'fail' as const, attribution: 'game' as const };
  });
}

/** 禁止的元件出現在 DOM → 一筆缺陷(確定性證據)。id 固定 DEF-<項目 id>,人工覆寫才對得上。 */
export function buildDomFindings(results: DomCheckResult[] | undefined, testCaseId?: string): Finding[] {
  if (!results) return [];
  return results.filter((r) => r.kind === 'forbid' && r.status === 'fail' && r.code === 'present').map((r) => {
    const vis = visibilityOf(r.visible);
    return {
      id: `DEF-${r.id}`,
      title: L(`頁面暴露了不應存在的元件:${r.selector}`, `The page exposes an element that must not exist: ${r.selector}`),
      description: L(
        `測試腳本禁止的元件 ${r.selector} 出現在 DOM 裡(${vis.zh}),網址 ${r.url ?? ''}。即使畫面上看不到,使用者仍可用瀏覽器開發者工具找到並操作它。`,
        `The element ${r.selector}, forbidden by the test script, is in the DOM (${vis.en}) at ${r.url ?? ''}. Even when it is not visible, users can find and operate it with the browser developer tools.`,
      ),
      severity: 'high',
      category: 'functional',
      classification: 'GAME_FAILURE',
      certainty: 'deterministic',
      frequency: 1,
      reproducibility: 'single',
      ...(r.step !== undefined ? { firstStep: r.step, lastStep: r.step } : {}),
      expected: 'not present',
      ...(r.html ? { actual: r.html } : {}),
      stepsToReproduce: [],
      suggestion: L('從正式版移除這個元件,或只在伺服器端依權限輸出;只用 CSS 隱藏不夠。', 'Remove the element from production builds, or render it server-side only for authorized users; hiding it with CSS is not enough.'),
      ...(testCaseId ? { relatedTestCase: testCaseId } : {}),
      status: 'open',
    };
  });
}

/** 報告附錄的判定規則(有 DOM 項目才加)。 */
export const DOM_RULE: L10n = L(
  'DOM 項目(測試腳本的 dom:):由執行端依選擇器直接操作 DOM,不是玩家在畫面上的操作,也不算進 AI 指標。選擇器必須剛好對到 1 個元件。準備動作失敗 → 受阻;檢查不通過 → FAIL(選擇器對到多個、或流程沒完成就做結束時的檢查 → 受阻);禁止的元件出現 → FAIL 並列為缺陷;沒有觸發到 → 「本次未涵蓋」。',
  'DOM items (the test script\'s dom:): the runner operates on the DOM by selector; these are not player actions on screen and are not counted in AI metrics. A selector must match exactly 1 element. A failed setup → BLOCKED; a failed check → FAIL (a selector matching several elements, or an end check after an incomplete flow → BLOCKED); a forbidden element present → FAIL and a defect; not triggered → "not covered".',
);

