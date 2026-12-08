/**
 * 網頁 DOM 準備 / 檢查 / 禁止(案例 YAML 的 dom:,API 解析後快照在 job.json 的 dom)。
 *
 * 這些動作由 runner 依寫好的選擇器直接執行,不經 AI:
 *   - 隱藏元件不是玩家在畫面上能碰到的東西,讓 AI 去找既不穩定也不真實。
 *   - 同一份案例每次都做一樣的事,結果才能重現、才能拿來驗收。
 *
 * 規則(穩定優先):
 *   - 選擇器在所有 frame(含 iframe)裡合計必須剛好對到 1 個元件;0 個或多個都不通過並寫明原因,不猜。
 *     count / forbid 例外(它們本來就在數數量)。
 *   - 等待:元件還沒出現、值還沒變成預期,每 250ms 重查一次,到 wait 秒數為止。
 *   - click 一律用 element.click()(腳本點擊):隱藏元件也點得到,也不會被浮層擋住。
 *   - type:看得到且可編輯 → fill();否則用原生 value setter + input/change 事件。
 *   - 同一個觸發時機裡,前面的準備動作失敗 → 後面的項目標「略過」(它們依賴那個狀態)。
 *   - forbid 在開始、每一步之後、結束時都檢查;第一次發現就記證據,之後不再重查。
 *
 * 證據:對到幾個、可不可見、HTML 片段(密碼欄的 value 遮蔽)、讀到的值、當時網址與步驟。
 * 這些不是 AI 步驟:不進 steps、不算進任何 AI 指標;報告以「DOM 操作(玩家在畫面上無法操作)」標示。
 */

const ACTIONS = new Set(['click', 'type', 'exists', 'visible', 'hidden', 'text', 'value', 'attr', 'count', 'forbid']);
const POLL_MS = 250;
const HTML_MAX = 400;
const VALUE_MAX = 300;

/** job.json 的 dom 只做形狀檢查(解析在 API;這裡防的是被改壞的 job.json)。 */
export function sanitizeDomItems(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const it of raw.slice(0, 30)) {
    if (!it || typeof it !== 'object') continue;
    if (!ACTIONS.has(it.action) || typeof it.selector !== 'string' || !it.selector || it.selector.length > 320) continue;
    const when = typeof it.when === 'string' ? it.when : '';
    if (!(when === 'start' || when === 'end' || when === 'always' || /^url:.{1,200}$/.test(when))) continue;
    const waitMs = Number.isFinite(it.waitMs) ? Math.max(1000, Math.min(60000, it.waitMs)) : 10000;
    out.push({
      id: String(it.id ?? `DOM-${out.length + 1}`).slice(0, 20),
      line: String(it.line ?? '').slice(0, 300),
      kind: it.action === 'forbid' ? 'forbid' : it.action === 'click' || it.action === 'type' ? 'setup' : 'check',
      action: it.action,
      when: it.action === 'forbid' ? 'always' : when,
      selector: it.selector,
      selectorText: String(it.selectorText ?? it.selector).slice(0, 300),
      ...(typeof it.text === 'string' ? { text: it.text.slice(0, VALUE_MAX) } : {}),
      ...(typeof it.attr === 'string' ? { attr: it.attr.slice(0, 80) } : {}),
      ...(it.op === 'equals' || it.op === 'contains' ? { op: it.op } : {}),
      ...(typeof it.expect === 'string' ? { expect: it.expect.slice(0, VALUE_MAX) } : {}),
      ...(Number.isInteger(it.count) ? { count: it.count } : {}),
      waitMs,
    });
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n = VALUE_MAX) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };

/** 選擇器本身寫錯(Playwright 解析失敗)—— 不是暫時性錯誤,不必等。 */
function isSelectorSyntaxError(e) {
  const m = String(e?.message || e);
  return /Unexpected token|is not a valid selector|Unknown engine|Failed to parse|SyntaxError|Invalid selector/i.test(m);
}

/**
 * 在所有 frame 裡數符合的元件。
 * @returns {Promise<{total:number, hit:{frame:any, loc:any}|null, frames:number}>}
 */
async function locateAll(page, selector) {
  let total = 0;
  let hit = null;
  const frames = page.frames();
  for (const f of frames) {
    let n = 0;
    try {
      n = await f.locator(selector).count();
    } catch (e) {
      if (isSelectorSyntaxError(e)) throw e;
      continue; // frame 正在導航 / 已分離:這一輪略過
    }
    if (n > 0) {
      total += n;
      if (!hit) hit = { frame: f, loc: f.locator(selector) };
    }
  }
  return { total, hit, frames: frames.length };
}

/** 讀元件資訊(evaluate 的函式要自包含:原始碼會送進頁面執行)。 */
async function describe(loc) {
  const info = await loc.first().evaluate((el, max) => {
    const clone = el.cloneNode(true);
    const scrub = (n) => {
      if (n && n.nodeType === 1) {
        if (n.tagName === 'INPUT' && String(n.getAttribute('type') || '').toLowerCase() === 'password' && n.hasAttribute('value')) n.setAttribute('value', '***');
        for (const c of Array.from(n.children || [])) scrub(c);
      }
    };
    scrub(clone);
    const html = clone.outerHTML || '';
    const isPw = el.tagName === 'INPUT' && String(el.getAttribute('type') || '').toLowerCase() === 'password';
    const value = 'value' in el && typeof el.value === 'string' ? (isPw ? `(${el.value.length} chars)` : el.value) : null;
    return {
      tag: el.tagName.toLowerCase(),
      html: html.length > max ? `${html.slice(0, max)}…` : html,
      text: el.textContent || '',
      value,
      editable: !!(el.isContentEditable || ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && !el.disabled && !el.readOnly)),
    };
  }, HTML_MAX);
  let visible = false;
  try { visible = await loc.first().isVisible(); } catch { /* 讀不到當作不可見 */ }
  return { ...info, visible };
}

function compare(actual, op, expect) {
  const a = norm(actual);
  const e = norm(expect);
  return op === 'contains' ? a.includes(e) : a === e;
}

/**
 * @param {{
 *   items: any[],
 *   page: () => any,
 *   url: () => string,
 *   substitute?: (text: string) => Promise<{ text: string, missing: string[] }>,
 *   log?: (m: string) => void,
 * }} opts
 */
export function createDomRunner(opts) {
  const items = sanitizeDomItems(opts.items);
  const log = opts.log ?? (() => {});
  /** id → 結果 */
  const results = new Map();
  const fired = new Set(); // 已觸發的 when
  let lastTick = 0;
  let busy = false;

  const record = (it, r, ctx) => {
    const base = {
      id: it.id, line: it.line, kind: it.kind, action: it.action, when: it.when, selector: it.selectorText,
      ...(it.attr ? { attr: it.attr } : {}),
      ...(it.op ? { op: it.op } : {}),
      ...(it.expect !== undefined ? { expected: it.expect } : {}),
      ...(it.count !== undefined ? { expectedCount: it.count } : {}),
      ...(it.text !== undefined ? { text: it.text } : {}),
    };
    const out = {
      ...base, ...r,
      ...(ctx?.step !== undefined ? { step: ctx.step } : {}),
      url: opts.url(),
      ...(ctx?.runState ? { runState: ctx.runState } : {}),
      at: new Date().toISOString(),
    };
    results.set(it.id, out);
    log(`[dom] ${it.id} ${it.when} ${it.action} ${it.selectorText} → ${out.status}${out.reason ? `(${out.reason})` : ''}`);
    return out;
  };

  /** 等到「剛好 1 個」或逾時。回 { ok, total, hit, reason }。 */
  const waitSingle = async (it, pred) => {
    const deadline = Date.now() + it.waitMs;
    let last = { total: 0, hit: null };
    for (;;) {
      const page = opts.page();
      last = await locateAll(page, it.selector);
      if (last.total === 1) {
        if (!pred) return { ok: true, ...last };
        const info = await describe(last.hit.loc).catch(() => null);
        if (info && pred(info)) return { ok: true, ...last, info };
        last.info = info;
      }
      if (Date.now() >= deadline) break;
      await sleep(POLL_MS);
    }
    if (last.total === 0) return { ok: false, ...last, code: 'not_found', reason: `等待 ${it.waitMs / 1000} 秒,選擇器沒有對到任何元件` };
    if (last.total > 1) return { ok: false, ...last, code: 'ambiguous', reason: `選擇器對到 ${last.total} 個元件(需要剛好 1 個;請改用更精確的選擇器,建議 data-testid)` };
    return { ok: false, ...last, code: null, reason: null };
  };

  const evidence = (info, total) => ({
    matched: total,
    ...(info ? { visible: info.visible, html: info.html, tag: info.tag } : {}),
  });

  const runOne = async (it, ctx) => {
    const t0 = Date.now();
    try {
      switch (it.action) {
        case 'click': {
          const w = await waitSingle(it);
          if (!w.ok) return record(it, { status: 'fail', code: w.code, reason: w.reason, matched: w.total, ms: Date.now() - t0 }, ctx);
          const info = await describe(w.hit.loc).catch(() => null);
          await w.hit.loc.first().evaluate((el) => { el.click(); });
          await sleep(300);
          return record(it, { status: 'pass', via: 'script', ...evidence(info, w.total), ms: Date.now() - t0 }, ctx);
        }
        case 'type': {
          const w = await waitSingle(it);
          if (!w.ok) return record(it, { status: 'fail', code: w.code, reason: w.reason, matched: w.total, ms: Date.now() - t0 }, ctx);
          let text = it.text ?? '';
          if (opts.substitute && /\$\{[^}]+\}/.test(text)) {
            const sub = await opts.substitute(text);
            if (sub.missing.length) return record(it, { status: 'error', code: 'missing_credential', missing: sub.missing, reason: `引用的憑證尚未設定:${sub.missing.join('、')}`, ms: Date.now() - t0 }, ctx);
            text = sub.text;
          }
          const info = await describe(w.hit.loc).catch(() => null);
          let via = 'script';
          if (info?.visible && info.editable) {
            try { await w.hit.loc.first().fill(text, { timeout: 3000 }); via = 'fill'; } catch { via = 'script'; }
          }
          if (via === 'script') {
            await w.hit.loc.first().evaluate((el, v) => {
              if (el.isContentEditable) { el.textContent = v; }
              else {
                const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
                  : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
                const d = Object.getOwnPropertyDescriptor(proto, 'value');
                if (d && d.set) d.set.call(el, v); else el.value = v;
              }
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }, text);
          }
          await sleep(200);
          return record(it, { status: 'pass', via, ...evidence(info, w.total), ms: Date.now() - t0 }, ctx);
        }
        case 'exists': {
          const w = await waitSingle(it);
          const info = w.ok ? await describe(w.hit.loc).catch(() => null) : null;
          return record(it, { status: w.ok ? 'pass' : 'fail', ...(w.ok ? {} : { code: w.code, reason: w.reason }), ...evidence(info, w.total), ms: Date.now() - t0 }, ctx);
        }
        case 'visible': case 'hidden': {
          const want = it.action === 'visible';
          const w = await waitSingle(it, (info) => info.visible === want);
          const info = w.info ?? (w.hit ? await describe(w.hit.loc).catch(() => null) : null);
          const reason = w.ok ? undefined : w.reason ?? (want ? `元件存在但不可見(等待 ${it.waitMs / 1000} 秒)` : `元件存在但看得見(等待 ${it.waitMs / 1000} 秒)`);
          const code = w.ok ? undefined : w.code ?? (want ? 'not_visible' : 'is_visible');
          return record(it, { status: w.ok ? 'pass' : 'fail', ...(code ? { code } : {}), ...(reason ? { reason } : {}), ...evidence(info, w.total), ms: Date.now() - t0 }, ctx);
        }
        case 'text': case 'value': case 'attr': {
          let actual = null;
          const read = async (info, loc) => {
            if (it.action === 'text') return info.text;
            if (it.action === 'value') return info.value;
            return loc.first().getAttribute(it.attr);
          };
          const deadline = Date.now() + it.waitMs;
          let w;
          let info = null;
          for (;;) {
            w = await waitSingle({ ...it, waitMs: Math.max(0, deadline - Date.now()) });
            if (w.ok) {
              info = await describe(w.hit.loc).catch(() => null);
              actual = info ? await read(info, w.hit.loc).catch(() => null) : null;
              const ok = it.action === 'attr' && it.op === undefined
                ? actual !== null
                : actual !== null && compare(actual, it.op, it.expect);
              if (ok) return record(it, { status: 'pass', actual: clip(norm(actual)), ...evidence(info, w.total), ms: Date.now() - t0 }, ctx);
            }
            if (!w.ok || Date.now() >= deadline) break;
            await sleep(POLL_MS);
          }
          const what = it.action === 'attr' ? `屬性 ${it.attr}` : it.action === 'text' ? '文字' : 'value';
          const reason = !w.ok ? w.reason
            : actual === null ? `元件沒有${what}`
              : `${what}是「${clip(norm(actual), 120)}」,預期${it.op === 'contains' ? '包含' : '等於'}「${clip(it.expect, 120)}」`;
          return record(it, { status: 'fail', code: !w.ok ? w.code : actual === null ? 'no_value' : 'mismatch', reason, ...(actual !== null ? { actual: clip(norm(actual)) } : {}), ...evidence(info, w.total), ms: Date.now() - t0 }, ctx);
        }
        case 'read': {
          // 接管模式的「讀取」:對到 1 個就回它的值(欄位)或文字,供測試人員看、也錄成腳本的預期值。
          const w = await waitSingle(it);
          if (!w.ok) return record(it, { status: 'fail', code: w.code, reason: w.reason, matched: w.total, ms: Date.now() - t0 }, ctx);
          const info = await describe(w.hit.loc).catch(() => null);
          const actual = info ? (info.value ?? info.text) : null;
          return record(it, { status: 'pass', ...(actual !== null ? { actual: clip(norm(actual)), readFrom: info.value !== null ? 'value' : 'text' } : {}), ...evidence(info, w.total), ms: Date.now() - t0 }, ctx);
        }
        case 'count': {
          const deadline = Date.now() + it.waitMs;
          let n = 0;
          for (;;) {
            n = (await locateAll(opts.page(), it.selector)).total;
            if (n === it.count || Date.now() >= deadline) break;
            await sleep(POLL_MS);
          }
          return record(it, { status: n === it.count ? 'pass' : 'fail', matched: n, ...(n === it.count ? {} : { code: 'count', reason: `對到 ${n} 個,預期 ${it.count} 個` }), ms: Date.now() - t0 }, ctx);
        }
        default:
          return record(it, { status: 'error', code: 'exec', reason: `不支援的動作 ${it.action}` }, ctx);
      }
    } catch (e) {
      const msg = String(e?.message || e).replace(/\s+/g, ' ').slice(0, 240);
      return record(it, { status: 'error', code: isSelectorSyntaxError(e) ? 'selector_syntax' : 'exec', detail: msg, reason: isSelectorSyntaxError(e) ? `選擇器語法錯誤:${msg}` : `執行失敗:${msg}`, ms: Date.now() - t0 }, ctx);
    }
  };

  /** 依序執行同一個觸發時機的項目;準備動作失敗 → 後面的項目略過。 */
  const runGroup = async (when, ctx) => {
    if (fired.has(when)) return;
    fired.add(when);
    let blockedBy = null;
    for (const it of items.filter((x) => x.when === when && x.kind !== 'forbid')) {
      if (blockedBy) {
        record(it, { status: 'skipped', code: 'skipped', blockedBy, reason: `同一時機的準備動作 ${blockedBy} 沒有成功,這一項依賴的狀態不成立` }, ctx);
        continue;
      }
      const r = await runOne(it, ctx);
      if (it.kind === 'setup' && r.status !== 'pass') blockedBy = it.id;
    }
  };

  /** forbid:還沒發現的逐一數一次(不等待)。 */
  const checkForbidden = async (ctx) => {
    for (const it of items.filter((x) => x.kind === 'forbid')) {
      const prev = results.get(it.id);
      if (prev && prev.status !== 'pass') continue; // 已發現(或選擇器錯誤):不重查
      try {
        const page = opts.page();
        const { total, hit } = await locateAll(page, it.selector);
        if (total > 0) {
          const info = hit ? await describe(hit.loc).catch(() => null) : null;
          record(it, { status: 'fail', code: 'present', reason: `頁面上存在不應出現的元件(${total} 個)`, ...evidence(info, total), ...(hit && hit.frame !== page.mainFrame() ? { frameUrl: clip(hit.frame.url(), 200) } : {}) }, ctx);
        } else if (!prev) {
          record(it, { status: 'pass', matched: 0, checks: 1 }, ctx);
        } else {
          prev.checks = (prev.checks ?? 1) + 1;
          prev.lastCheckedAt = new Date().toISOString();
          if (ctx?.step !== undefined) prev.lastStep = ctx.step;
        }
      } catch (e) {
        if (isSelectorSyntaxError(e)) record(it, { status: 'error', code: 'selector_syntax', detail: String(e?.message || e).replace(/\s+/g, ' ').slice(0, 200), reason: `選擇器語法錯誤:${String(e?.message || e).replace(/\s+/g, ' ').slice(0, 200)}` }, ctx);
      }
    }
  };

  const urlGroups = [...new Set(items.filter((x) => x.when.startsWith('url:')).map((x) => x.when))];

  return {
    get active() { return items.length > 0; },
    items,
    /** 頁面開好之後:start 群組 + 第一次 forbid。 */
    async start(ctx = {}) {
      if (!items.length) return;
      await runGroup('start', { step: 0, ...ctx });
      await this.tick({ step: 0, ...ctx }, true);
    },
    /** 每一步之後:網址觸發 + forbid(最快每秒一次)。 */
    async tick(ctx = {}, force = false) {
      if (!items.length || busy) return;
      if (!force && Date.now() - lastTick < 1000) return;
      busy = true;
      try {
        lastTick = Date.now();
        const url = opts.url();
        for (const w of urlGroups) if (!fired.has(w) && url.includes(w.slice(4))) await runGroup(w, ctx);
        await checkForbidden(ctx);
      } catch (e) {
        log(`[dom] tick 失敗(不影響測試):${e?.message || e}`);
      } finally { busy = false; }
    },
    /** 結束時:end 群組 + 最後一次 forbid;沒觸發到的標 not_triggered。 */
    async finish(ctx = {}) {
      if (!items.length) return;
      busy = false;
      if (ctx.skipEnd) {
        for (const it of items.filter((x) => x.when === 'end')) record(it, { status: 'not_triggered', code: 'cancelled', reason: ctx.skipEnd }, ctx);
        fired.add('end');
      } else {
        await runGroup('end', ctx);
      }
      await this.tick(ctx, true);
      for (const it of items) {
        if (!results.has(it.id)) {
          record(it, { status: 'not_triggered', code: it.when.startsWith('url:') ? 'url_not_reached' : 'not_run', reason: it.when.startsWith('url:') ? `本次沒有進入網址含「${it.when.slice(4)}」的頁面` : '本次沒有執行到' }, ctx);
        }
      }
    },
    /**
     * 接管模式:測試人員在即時畫面旁指定選擇器,立刻做一次(click / type / read)。
     * 不進案例結果(results 只列案例的 dom: 項目);回傳這一次的結果給 runner 記成手動步驟。
     */
    async adhoc(act, ctx = {}) {
      const action = act.domAction === 'check' ? 'read' : act.domAction;
      if (!['click', 'type', 'read'].includes(action) || typeof act.domSelector !== 'string' || !act.domSelector) {
        return { status: 'error', code: 'exec', reason: '不支援的 DOM 操作' };
      }
      const it = {
        id: `TK-${ctx.step ?? 0}`, line: '', kind: action === 'read' ? 'check' : 'setup', action, when: 'manual',
        selector: act.domSelector, selectorText: String(act.selector ?? act.domSelector).slice(0, 300),
        ...(action === 'type' ? { text: String(act.text ?? '').slice(0, VALUE_MAX) } : {}),
        waitMs: 3000,
      };
      const r = await runOne(it, ctx);
      results.delete(it.id);
      return r;
    },
    /** 寫進 report.json 的結果(依案例順序)。 */
    results() {
      return items.map((it) => results.get(it.id)).filter(Boolean);
    },
  };
}
