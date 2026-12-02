/**
 * Web 測試的即時影片分段(讓任務詳情的時間軸播放鍵在 Web 測試也能回放)。
 *
 * 來源:playwrightClient.startScreencast 已經在送 CDP screencast 的 JPEG 幀(即時畫面用)。
 * 這裡把「最新一幀」以固定 FPS 寫進 ffmpeg,每 SEGMENT_MS 切一段 H.264 mp4,上傳到
 * `${prefix}/live/s<13 位毫秒>.mp4` —— 與 Android(liveVideo.mjs)、Windows(windowsCapture.mjs)
 * 同一種命名,所以 API 的 listMediaSegments、即時畫面與回放播放器都不用改。
 *
 * 為什麼固定 FPS、重複最新幀:screencast 只在頁面重繪時才送幀,靜止畫面可能好幾秒一幀都沒有。
 * 照實際收到的幀編碼,影片長度就不等於經過的時間,回放時播放頭會和時間軸對不上。
 * 固定每 1/FPS 秒寫一幀(沒有新幀就重複上一幀),一段的長度 = 幀數 / FPS = 實際經過時間。
 *
 * 失敗不擋測試:ffmpeg 不在、連續編碼失敗 → 停用錄影並記 log,測試照常跑(只是不能回放)。
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { readFile as fsReadFile, unlink as fsUnlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 每段長度。與 Android / Windows 一致(回放播放器照這個節奏接段)。 */
export const SEGMENT_MS = 2000;
/** 錄影幀率。Web 頁面多半是 UI,10 fps 夠看清楚,也省 CPU(與 Chromium 共用同一台 Fargate)。 */
export const CLIP_FPS = 10;

/** 分段檔名:s + 13 位毫秒 + .mp4(與 liveVideo.segTime 解得出的格式相同)。 */
export function segmentName(ms) {
  return `s${String(Math.max(0, Math.floor(ms))).padStart(13, '0')}.mp4`;
}

/** 把 JPEG 幀流編成一段 mp4 的 ffmpeg 參數。 */
export function ffmpegArgs(out, fps = CLIP_FPS) {
  return [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
    // H.264 要求寬高為偶數;screencast 幀尺寸不保證。
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '30',
    '-pix_fmt', 'yuv420p', '-r', String(fps),
    // moov 放前面:瀏覽器下載一段就能開始播。
    '-movflags', '+faststart',
    '-y', out,
  ];
}

/**
 * @param {object} o
 * @param {(key:string, body:Buffer, type:string)=>Promise<unknown>} o.put
 * @param {string} o.prefix          jobs/<id> 前綴
 * @param {string} [o.ffmpeg]        ffmpeg 執行檔
 * @param {number} [o.fps]
 * @param {number} [o.segmentMs]
 * @param {number} [o.maxFailures]   連續幾段失敗就停用
 * @param {(m:string)=>void} [o.log]
 * @param {typeof nodeSpawn} [o.spawn]   測試注入
 * @param {(p:string)=>Promise<Buffer>} [o.readFile]
 * @param {(p:string)=>Promise<void>} [o.unlink]
 * @param {()=>number} [o.now]
 * @param {string} [o.dir]
 */
export function createClipRecorder({
  put, prefix, ffmpeg = 'ffmpeg', fps = CLIP_FPS, segmentMs = SEGMENT_MS, maxFailures = 3, log = () => {},
  spawn = nodeSpawn, readFile = fsReadFile, unlink = fsUnlink, now = Date.now, dir = tmpdir(),
}) {
  const framesPerSeg = Math.max(1, Math.round((segmentMs / 1000) * fps));
  let latest = null; // 最新一幀(Buffer)
  let cur = null; // { proc, name, file, frames, done: Promise }
  let timer = null;
  let active = false;
  let dead = false;
  let failures = 0;
  let uploaded = 0;
  const pending = new Set();

  function openSegment() {
    const name = segmentName(now());
    const file = join(dir, `pa-webclip-${name}`);
    let proc;
    try {
      proc = spawn(ffmpeg, ffmpegArgs(file, fps), { stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (e) {
      fail(`ffmpeg 啟動失敗:${String(e?.message || e)}`);
      return null;
    }
    let err = '';
    proc.stderr?.on('data', (d) => { if (err.length < 600) err += String(d); });
    // stdin 寫入錯誤(ffmpeg 先掛了)不能變成未處理例外。
    proc.stdin?.on('error', () => {});
    const done = new Promise((resolve) => {
      proc.on('error', (e) => resolve({ code: -1, err: String(e?.message || e) }));
      proc.on('close', (code) => resolve({ code, err }));
    });
    return { proc, name, file, frames: 0, startedAt: now(), done };
  }

  async function finish(seg) {
    try { seg.proc.stdin?.end(); } catch { /* ignore */ }
    const r = await seg.done;
    try {
      if (r.code !== 0) throw new Error(`ffmpeg 結束碼 ${r.code}:${String(r.err).trim().slice(0, 300)}`);
      const buf = await readFile(seg.file);
      if (!buf.length) throw new Error('分段是空的');
      await put(`${prefix}/live/${seg.name}`, buf, 'video/mp4');
      uploaded++;
      failures = 0;
    } catch (e) {
      fail(`${seg.name}:${String(e?.message || e)}`);
    } finally {
      await unlink(seg.file).catch(() => {});
    }
  }

  function fail(msg) {
    failures++;
    log(`[web-clip] 分段失敗(${failures}/${maxFailures}):${msg}`);
    if (failures >= maxFailures && !dead) {
      dead = true;
      active = false;
      if (timer) { clearInterval(timer); timer = null; }
      log('[web-clip] 連續失敗,停用 Web 錄影(測試照常進行,只是無法回放)');
    }
  }

  function tick() {
    if (!active || !latest) return;
    if (!cur) {
      cur = openSegment();
      if (!cur) return;
      cur.startedAt = now();
    }
    // 幀數跟著「實際經過時間」走:計時器常慢個一兩成(Node 的 setInterval、CPU 忙時更慢),
    // 每跳只寫一幀的話,20 幀會橫跨 2.2–2.5 秒,回放時影片比時間軸快。落後就補寫(最多補 5 幀)。
    const due = Math.min(framesPerSeg, Math.floor(((now() - cur.startedAt) / 1000) * fps) + 1);
    for (let k = 0; cur.frames < due && k < 5; k++) {
      try { cur.proc.stdin?.write(latest); } catch { /* close 時會記失敗 */ }
      cur.frames++;
    }
    if (cur.frames >= framesPerSeg) {
      const seg = cur;
      cur = null;
      const p = finish(seg).finally(() => pending.delete(p));
      pending.add(p);
    }
  }

  return {
    get uploaded() { return uploaded; },
    get dead() { return dead; },
    /** 餵 screencast 幀(base64 JPEG)。只留最新一幀,不排隊。 */
    feed(b64) {
      if (!active || !b64) return;
      latest = Buffer.from(b64, 'base64');
    },
    start() {
      if (active || dead) return;
      active = true;
      timer = setInterval(tick, Math.round(1000 / fps));
      if (timer.unref) timer.unref();
      log(`[web-clip] 已啟動(${fps} fps,每段 ${segmentMs / 1000}s)`);
    },
    /** 停止並把最後一段(即使不滿 2 秒)編完上傳;最多等 timeoutMs。 */
    async stop(timeoutMs = 15_000) {
      active = false;
      if (timer) { clearInterval(timer); timer = null; }
      if (cur && cur.frames > 0) {
        const seg = cur;
        cur = null;
        const p = finish(seg).finally(() => pending.delete(p));
        pending.add(p);
      } else if (cur) {
        try { cur.proc.kill(); } catch { /* ignore */ }
        cur = null;
      }
      await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, timeoutMs))]);
    },
  };
}
