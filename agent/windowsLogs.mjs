/**
 * Windows 主機的逐步 log(任務詳情「完整日誌」的「主機 Log」分頁)。
 *
 * 為什麼需要:Windows 任務原本只有 host.ps1 那幾行(下載、安裝、runner 啟動 / 結束),
 * runner 開始跑之後一整場都沒有新的 log —— 遊戲有沒有當掉、有沒有無回應、記憶體有沒有一路漲,
 * 都看不到。Android 那條有 logcat,Windows 這裡補上等價的三種來源:
 *
 *   runner   runner 自己的 console(AI 每步做了什麼、記憶腳本、錄影、錯誤),與 runner.log 同一份
 *   proc     遊戲程序狀態:CPU 秒數、記憶體(工作集 / 私有)、執行緒、控制代碼、是否「沒有回應」
 *   <來源>   Windows 事件記錄(應用程式 / 系統)的錯誤與警告:Application Error / WER(當機)、
 *            顯示驅動、DirectX、.NET Runtime 等
 *
 * 輸出:`${prefix}/devlogs/host/<序號>.txt`,行格式與 logcat(-v epoch)相同,前端 LogcatView 直接重用。
 * 序號從 100000 起跳:host.ps1 用 000001 起的序號寫同一個資料夾,兩邊不會撞名;
 * 前端依每行的時間排序,所以兩份 log 會照時間交錯顯示。
 */

/** 與 host.ps1 的分段序號錯開(host.ps1 從 1 開始,一場最多幾十段)。 */
export const SEQ_BASE = 100000;
/** 每段最多保留的 runner 行數(AI 迴圈很吵,避免單段過大)。 */
const RUNNER_LINES = 400;

/** 一行 logcat 格式:`<epoch 秒.毫秒>  <pid>  <tid>  <等級>  <tag>: <訊息>`。 */
export function logLine(tMs, level, tag, msg, pid = 0) {
  const t = (tMs / 1000).toFixed(3);
  const clean = String(msg ?? '').replace(/[\r\n]+/g, ' ').slice(0, 2000);
  return `${t}  ${pid}  0  ${level}  ${tag}: ${clean}`;
}

/** Windows 事件等級(1 嚴重、2 錯誤、3 警告)→ logcat 等級。 */
export function eventLevel(level) {
  return Number(level) <= 1 ? 'F' : Number(level) === 2 ? 'E' : 'W';
}

/** runner console 的一行 → 等級(含「失敗 / 錯誤 / Error」視為 W,讓篩選看得到)。 */
export function runnerLevel(text, isErr) {
  if (isErr) return 'E';
  return /失敗|錯誤|error|exception|fail|逾時|timeout|warn/i.test(text) ? 'W' : 'I';
}

/**
 * 程序快照 → 一行。和上一輪比較,記憶體每輪成長與 CPU 使用率才有意義。
 * @param {{name:string,pid:number,cpuSec:number,wsMB:number,privMB:number,threads:number,handles:number,responding:boolean,title?:string}} p
 * @param {{cpuSec:number,at:number}|undefined} prev
 */
export function procLine(p, prev, now) {
  const dt = prev ? (now - prev.at) / 1000 : 0;
  const cpu = prev && dt > 0 ? Math.max(0, ((p.cpuSec - prev.cpuSec) / dt) * 100) : null;
  const parts = [
    `${p.name}`,
    cpu !== null ? `cpu=${cpu.toFixed(0)}%` : `cpu=${p.cpuSec}s`,
    `ws=${p.wsMB}MB`,
    `private=${p.privMB}MB`,
    `threads=${p.threads}`,
    `handles=${p.handles}`,
    p.responding === false ? 'NOT RESPONDING' : 'responding',
    ...(p.title ? [`title="${String(p.title).slice(0, 80)}"`] : []),
  ];
  return { level: p.responding === false ? 'E' : 'I', text: parts.join(' ') };
}

/**
 * @param {object} o
 * @param {{ procInfo(names?:string[]):Promise<any[]>, events(since?:string):Promise<any[]> }} o.client WindowsClient
 * @param {(key:string, body:string, type:string)=>Promise<unknown>} o.put
 * @param {string} o.prefix
 * @param {(m:string)=>void} [o.log]
 */
export function createWindowsLogs({ client, put, prefix, log = () => {}, now = Date.now }) {
  let seq = SEQ_BASE;
  let busy = false;
  let failures = 0;
  const buffered = [];
  let eventsSince = new Date(now() - 60_000).toISOString();
  const prevCpu = new Map();

  // 攔 console:runner 的每一行都同時進這份 log(原本的輸出照舊)。
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const hook = (fn, isErr) => (...args) => {
    try {
      const text = args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a))).join(' ');
      buffered.push({ t: now(), level: runnerLevel(text, isErr), text });
      if (buffered.length > RUNNER_LINES * 3) buffered.splice(0, buffered.length - RUNNER_LINES * 3);
    } catch { /* log 本身不能讓 runner 壞掉 */ }
    fn.apply(console, args);
  };
  console.log = hook(orig.log, false);
  console.warn = hook(orig.warn, false);
  console.error = hook(orig.error, true);

  async function collect(step) {
    if (busy || failures >= 5) return null;
    busy = true;
    try {
      const lines = [];
      const runner = buffered.splice(0, buffered.length).slice(-RUNNER_LINES);
      for (const r of runner) lines.push({ t: r.t, s: logLine(r.t, r.level, 'runner', r.text) });

      const at = now();
      const procs = await client.procInfo().catch(() => []);
      for (const p of procs) {
        const key = `${p.name}:${p.pid}`;
        const { level, text } = procLine(p, prevCpu.get(key), at);
        prevCpu.set(key, { cpuSec: Number(p.cpuSec) || 0, at });
        lines.push({ t: at, s: logLine(at, level, 'proc', text, Number(p.pid) || 0) });
      }

      const evs = await client.events(eventsSince).catch(() => []);
      let newest = Date.parse(eventsSince);
      for (const e of evs) {
        const t = Date.parse(e.t);
        if (!Number.isFinite(t) || t <= Date.parse(eventsSince)) continue;
        newest = Math.max(newest, t);
        lines.push({ t, s: logLine(t, eventLevel(e.level), String(e.source || e.log || 'event').replace(/[:\s]+/g, '-'), `[${e.log ? `${e.log} ` : ''}#${e.id}] ${e.msg}`) });
      }
      if (Number.isFinite(newest)) eventsSince = new Date(newest).toISOString();

      if (!lines.length) return { lines: 0 };
      lines.sort((a, b) => a.t - b.t);
      const name = String(seq++).padStart(6, '0');
      await put(`${prefix}/devlogs/host/${name}.txt`, `# step=${step} at=${at}\n${lines.map((l) => l.s).join('\n')}\n`, 'text/plain; charset=utf-8');
      failures = 0;
      return { lines: lines.length, procs: procs.length, events: evs.length };
    } catch (e) {
      failures++;
      orig.warn.call(console, `[winlogs] 收集失敗(${failures}):${String(e?.message || e).slice(0, 160)}`);
      return null;
    } finally {
      busy = false;
    }
  }

  return {
    collect,
    /** 還原 console(測試用;正式流程 runner 結束時程序就結束了)。 */
    restore() { Object.assign(console, orig); },
  };
}
