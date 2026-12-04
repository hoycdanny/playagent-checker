/**
 * Windows 主機的整場錄影(含聲音),測試結束後在任務頁回放 —— 與 Android 的 mediaAudio.mjs 同一個介面
 * 與同一份產出(`audio/rec-<n>.mp4` + `audio/levels.json`),所以 API、回放播放器、每步音效判斷、
 * 報告的音訊證據一行都不用改。
 *
 * 為什麼即時影片(windowsCapture.mjs)沒有聲音:ffmpeg 在 Windows 收音只能走 dshow,沒有 loopback。
 * 這裡的聲音改由 WinHelper 的 LoopbackRecorder(WASAPI loopback,不需要驅動)錄成 WAV。
 *
 * 為什麼畫面不重用即時影片的 2 秒分段:那條是 ddagrab,畫面靜止時不交付影格,分段的媒體時間比
 * 牆鐘時間短(見 windowsCapture.mjs 的 segmentName 註解)—— 接起來會比聲音短,影音一路錯位。
 * 這裡另開一條 gdigrab:固定影格率、照牆鐘時間取樣,和逐樣本補了靜音的 WAV 時間軸一致。
 * 解析度降到 1280 寬、每秒 10 格,只是回放用,不佔太多 CPU。
 *
 * 每段最長 maxSec(預設 20 分鐘)就收段再開下一段:Windows 上換段不會打斷遊戲(不像 Android 會跳權限畫面)。
 */
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeLevels, recordingName } from './mediaAudio.mjs';

/** 回放錄影的 ffmpeg 參數(gdigrab 固定影格率;stdin 收 q 正常結束,mp4 才寫得完整)。 */
export function recordArgs(out, fps = 10) {
  return [
    '-hide_banner', '-loglevel', 'warning', '-y',
    '-f', 'gdigrab', '-framerate', String(fps), '-draw_mouse', '1', '-i', 'desktop',
    '-vf', 'scale=1280:-2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-maxrate', '1500k', '-bufsize', '3000k',
    '-pix_fmt', 'yuv420p', '-g', String(fps * 2),
    out,
  ];
}

/**
 * 畫面 + WAV 合成可回放的 mp4(畫面不重編碼,聲音轉 AAC)。
 * delayMs = 聲音比畫面晚開始多少毫秒:用 adelay 在聲音前面補同樣長度的靜音,兩條時間軸才對得上。
 */
export function muxArgs(video, wav, out, delayMs = 0) {
  const d = Math.max(0, Math.round(delayMs));
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-i', wav,
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
    ...(d > 0 ? ['-af', `adelay=${d}:all=1`] : []),
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out];
}

const run = (bin, args, timeoutMs) => new Promise((resolve) => {
  execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, _o, stderr) => resolve(err ? String(stderr || err.message).slice(-400) : ''));
});

/**
 * @param {object} o
 * @param {string} o.ffmpeg
 * @param {{ recStart(path:string):Promise<any>, recStop():Promise<any> }} o.client WindowsClient
 * @param {(key:string, body:Buffer|string, type:string)=>Promise<unknown>} o.put
 * @param {string} o.prefix
 */
export function createWindowsRecorder({
  ffmpeg, client, put, prefix, maxSec = 1200, fps = 10, log = () => {}, now = Date.now, dir,
}) {
  const work = dir ?? join(tmpdir(), `pa_rec_${process.pid}`);
  const doc = { schemaVersion: 2, dt: 0.1, chunks: [] };
  let state = 'none';
  let idx = 0;
  let seg = null; // { name, startedAt, proc, video, wav }
  let timer = null;
  let stopped = false;
  let busy = Promise.resolve();
  const serial = (fn) => { busy = busy.then(fn, fn); return busy; };

  const writeDoc = () =>
    put(`${prefix}/audio/levels.json`, JSON.stringify({ ...doc, state, updatedAt: new Date().toISOString() }), 'application/json').catch(() => {});

  async function startSegment() {
    mkdirSync(work, { recursive: true });
    const name = recordingName(idx++);
    const video = join(work, `v${idx}.mp4`);
    const wav = join(work, `a${idx}.wav`);
    // 先開畫面、等到第一格真的錄下來,再開聲音:兩邊的起點差多少就記下來,合成時把聲音往後挪同樣的量。
    // 不對齊的話,ffmpeg 啟動的那 0.5~1 秒會讓聲音一路比畫面早(本機實測 0.8 秒)。
    const proc = spawn(ffmpeg, [...recordArgs(video, fps).slice(0, -1), '-progress', 'pipe:1', video], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let tail = '';
    proc.stderr?.on('data', (d) => { tail = (tail + String(d)).slice(-800); });
    const videoStartedAt = await new Promise((resolve) => {
      let buf = '';
      const done = (v) => { clearTimeout(t); proc.stdout?.removeAllListeners('data'); proc.stdout?.resume(); resolve(v); };
      const t = setTimeout(() => done(null), 15_000);
      proc.once('exit', () => done(null));
      proc.stdout?.on('data', (d) => {
        buf += String(d);
        const frames = [...buf.matchAll(/^frame=(\d+)/gm)].map((m) => Number(m[1]));
        const f = frames.length ? frames[frames.length - 1] : 0;
        if (f > 0) done(now() - Math.round((f / fps) * 1000));
        buf = buf.slice(-200);
      });
    });
    if (videoStartedAt === null || proc.exitCode !== null) {
      try { proc.kill(); } catch { /* 已結束 */ }
      throw new Error(`錄影 ffmpeg 啟動失敗:${tail.slice(-300)}`);
    }
    const a = await client.recStart(wav);
    const audioStartedAt = now();
    if (!a?.ok) {
      try { proc.kill(); } catch { /* 已結束 */ }
      throw new Error(`錄音啟動失敗:${a?.why ?? 'unknown'}`);
    }
    const startedAt = videoStartedAt;
    seg = { name, startedAt, proc, video, wav, audioDelayMs: Math.max(0, audioStartedAt - videoStartedAt), tail: () => tail };
    state = 'recording';
    await writeDoc();
    log(`[record] 開始錄影 ${name}(含聲音,WASAPI ${a.rate} Hz ${a.channels} 聲道;每段最長 ${maxSec} 秒)`);
  }

  async function finishSegment() {
    if (!seg) return;
    const s = seg;
    seg = null;
    // 正常結束 ffmpeg(送 q),mp4 的索引才會寫完整;逾時才強制結束。
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { s.proc.kill(); } catch { /* 已結束 */ } resolve(); }, 20_000);
      s.proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { s.proc.stdin.write('q'); s.proc.stdin.end(); } catch { /* 已結束 */ }
    });
    const audio = await client.recStop().catch((e) => ({ ok: false, why: String(e?.message || e) }));
    const stopAt = now();
    if (!existsSync(s.video) || statSync(s.video).size === 0) {
      log(`[record] ${s.name} 沒有錄到畫面:${s.tail().slice(-300)}`);
      return;
    }
    const out = join(work, s.name);
    let file = s.video;
    if (audio?.ok && existsSync(s.wav) && statSync(s.wav).size > 44) {
      const err = await run(ffmpeg, muxArgs(s.video, s.wav, out, s.audioDelayMs), 600_000);
      if (!err && existsSync(out)) file = out;
      else log(`[record] 合成聲音失敗,只上傳畫面:${err}`);
    } else {
      log(`[record] ${s.name} 沒有錄到聲音(${audio?.why ?? 'unknown'}),只上傳畫面`);
    }
    const buf = readFileSync(file);
    await put(`${prefix}/audio/${s.name}`, buf, 'video/mp4');
    const rms = file === out ? ((await analyzeLevels(out, 300_000, ffmpeg)) ?? []) : [];
    const dur = rms.length ? rms.length * doc.dt : (stopAt - s.startedAt) / 1000;
    doc.chunks.push({ name: s.name, t: s.startedAt, dur: Math.round(dur * 10) / 10, rms, bytes: buf.length });
    await writeDoc();
    log(`[record] ${s.name} 已上傳(${Math.round(buf.length / 1024 / 1024)} MB,${Math.round(dur)} 秒${audio?.ok ? `,聲音 ${audio.seconds}s,其中補靜音 ${audio.padded}s` : ',無聲音'})`);
    for (const f of [s.video, s.wav, out]) { try { rmSync(f, { force: true }); } catch { /* 清不掉不影響 */ } }
  }

  async function check() {
    if (stopped || !seg) return;
    if (now() - seg.startedAt < maxSec * 1000) return;
    log(`[record] 錄影已達 ${maxSec} 秒,收下這段並開始下一段`);
    await finishSegment();
    if (!stopped) await startSegment().catch((e) => log(`[record] 重開失敗:${String(e?.message || e).slice(0, 200)}`));
  }

  return {
    get state() { return state; },
    get chunks() { return doc.chunks; },
    get nextIndex() { return idx; },
    async start() {
      if (!ffmpeg || !existsSync(ffmpeg)) { log('[record] 套件內沒有 ffmpeg.exe,不錄整場影片'); return false; }
      try {
        await startSegment();
        timer = setInterval(() => { void serial(check); }, 10_000);
        if (timer.unref) timer.unref();
        return true;
      } catch (e) {
        state = 'unavailable';
        await writeDoc();
        log(`[record] 無法錄整場影片(含聲音):${String(e?.message || e).slice(0, 200)}`);
        return false;
      }
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      await serial(finishSegment);
      if (state === 'recording') {
        state = doc.chunks.length ? 'on' : 'unavailable';
        await writeDoc();
      }
      try { rmSync(work, { recursive: true, force: true }); } catch { /* 清不掉不影響 */ }
    },
  };
}
