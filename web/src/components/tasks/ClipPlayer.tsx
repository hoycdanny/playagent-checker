import { useEffect, useRef, useState } from 'react';
import { apiGet } from '../../api/client.ts';
import type { RLang } from '../report/reportText.ts';
import { pick5 } from '../../i18n/locale5.ts';
import { InfoIcon } from './InfoIcon.tsx';
import type { PlayControl, SeekRequest } from './RecordingPlayer.tsx';
import { clipCursorBefore, locateClip, mergeClips, type ClipSeg } from './clipTimeline.ts';
import './RecordingPlayer.css';
import './ClipPlayer.css';

const T = {
  playHint: ['點畫面播放 / 暫停(即時畫面片段,沒有聲音)', 'Click to play / pause (live screen clips, no sound)', '点画面播放 / 暂停(实时画面片段,没有声音)', '画面をクリックで再生 / 一時停止(ライブ画面の断片、音声なし)', '화면을 클릭하여 재생 / 일시정지 (실시간 화면 조각, 소리 없음)'],
  full: ['全螢幕', 'Full screen', '全屏幕', '全画面', '전체 화면'],
  exitFull: ['離開全螢幕', 'Exit full screen', '离开全屏幕', '全画面を終了', '전체 화면 종료'],
  loading: ['載入畫面中…', 'Loading screen…', '载入画面中…', '画面を読み込み中…', '화면 불러오는 중…'],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);

/** 一次向後端要幾段(後端上限 20)。少於這個數 = 已經列到最後一段。 */
const PAGE = 20;
/** 剩不到這麼多段沒播就先抓下一批。 */
const PREFETCH_LOW = 5;
/** 預先簽名網址 15 分鐘失效;清單超過這麼久就重抓。 */
const LIST_TTL_MS = 10 * 60_000;

/**
 * 沒有整場錄影時的回放:把測試過程錄下的 2 秒即時分段(live/*.mp4)依時間接起來播。
 * 介面與 RecordingPlayer(bare)相同 —— 時間軸跳轉(seek)、播放鍵(control)、播放頭回報(onTime)。
 * 兩個 <video> 輪流:一個播、另一個先載好下一段,換段時不會閃黑。分段沒有聲音。
 */
export function ClipPlayer({
  jobId,
  lang,
  seek,
  control,
  onTime,
  onPlayingChange,
}: {
  jobId: string;
  lang: RLang;
  seek?: SeekRequest | null;
  control?: PlayControl | null;
  /** 播放到的時間點(epoch ms,約每 0.1 秒一次)。 */
  onTime?: (t: number) => void;
  onPlayingChange?: (playing: boolean) => void;
}) {
  const aRef = useRef<HTMLVideoElement>(null);
  const bRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const vid = (slot: number) => (slot === 0 ? aRef : bRef).current;
  const st = useRef({
    list: [] as ClipSeg[],
    done: false,
    fetchedAt: 0,
    idx: -1,
    slot: 0,
    want: false,
    gen: 0,
    lastT: 0,
    loadingMore: false,
    retried: false,
  });
  const [slot, setSlot] = useState(0);
  const [paused, setPaused] = useState(true);
  const [loading, setLoading] = useState(false);
  const [isFull, setIsFull] = useState(false);

  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;
  const playingRef = useRef(onPlayingChange);
  playingRef.current = onPlayingChange;

  const setWant = (w: boolean) => {
    const s = st.current;
    if (s.want === w) return;
    s.want = w;
    setPaused(!w);
    playingRef.current?.(w);
  };

  const fetchAfter = async (cursor: string): Promise<ClipSeg[]> => {
    const r = await apiGet<{ items?: ClipSeg[] }>(`/tasks/${jobId}/live-video?after=${encodeURIComponent(cursor)}&limit=${PAGE}`);
    return (r.items ?? []).filter((x) => x && typeof x.url === 'string' && typeof x.t === 'number' && typeof x.name === 'string');
  };

  const loadInto = (v: HTMLVideoElement, seg: ClipSeg) => {
    if (v.getAttribute('src') !== seg.url) {
      v.setAttribute('src', seg.url);
      v.load();
    }
  };

  const fetchMore = async () => {
    const s = st.current;
    const last = s.list[s.list.length - 1];
    if (s.done || s.loadingMore || !last) return;
    s.loadingMore = true;
    try {
      const items = await fetchAfter(last.name);
      s.list = mergeClips(s.list, items);
      if (items.length < PAGE) s.done = true;
    } catch {
      // 下一批抓不到:播完手上的就停,下次跳轉會重抓。
    } finally {
      s.loadingMore = false;
    }
    preloadNext();
  };

  function preloadNext() {
    const s = st.current;
    const next = s.list[s.idx + 1];
    const other = vid(1 - s.slot);
    if (next && other) loadInto(other, next);
    if (s.list.length - 1 - s.idx < PREFETCH_LOW) void fetchMore();
  }

  function startAt(idx: number, offsetSec: number, play: boolean, gen: number) {
    const s = st.current;
    const seg = s.list[idx];
    const v = vid(s.slot);
    if (!seg || !v) return;
    s.idx = idx;
    s.lastT = seg.t + offsetSec * 1000;
    vid(1 - s.slot)?.pause();
    loadInto(v, seg);
    const apply = () => {
      if (gen !== s.gen) return;
      const d = v.duration;
      const known = Number.isFinite(d) && d > 0;
      // 落在兩段之間的空檔 → 下一段開頭。
      if (known && offsetSec >= d - 0.05 && idx + 1 < s.list.length) {
        startAt(idx + 1, 0, play, gen);
        return;
      }
      v.currentTime = known ? Math.min(offsetSec, Math.max(0, d - 0.05)) : offsetSec;
      onTimeRef.current?.(seg.t + v.currentTime * 1000);
      if (play) {
        setWant(true);
        void v.play().catch(() => {});
      } else {
        v.pause();
        setWant(false);
      }
      preloadNext();
    };
    if (v.readyState >= 1) apply();
    else v.addEventListener('loadedmetadata', apply, { once: true });
  }

  async function seekInternal(t: number, play: boolean, force = false) {
    const s = st.current;
    const gen = ++s.gen;
    const first = s.list[0];
    const last = s.list[s.list.length - 1];
    const covered = !!first && !!last && first.t <= t && (s.done || last.t > t) && Date.now() - s.fetchedAt < LIST_TTL_MS;
    if (force || !covered) {
      setLoading(true);
      try {
        const items = await fetchAfter(clipCursorBefore(t));
        if (gen !== s.gen) return;
        s.list = items;
        s.done = items.length < PAGE;
        s.fetchedAt = Date.now();
      } catch {
        if (gen === s.gen) setWant(false);
        return;
      } finally {
        if (gen === s.gen) setLoading(false);
      }
    }
    const loc = locateClip(s.list, t);
    if (!loc) { setWant(false); return; }
    startAt(loc.idx, loc.offsetSec, play, gen);
  }

  function advance() {
    const s = st.current;
    if (!s.want) return;
    const n = s.idx + 1;
    if (n >= s.list.length) {
      if (s.done) { setWant(false); return; }
      void fetchMore().then(() => {
        if (st.current.list.length > n) advance();
        else setWant(false);
      });
      return;
    }
    const prev = vid(s.slot);
    s.slot = 1 - s.slot;
    setSlot(s.slot);
    s.idx = n;
    const v = vid(s.slot);
    const seg = s.list[n]!;
    if (!v) return;
    if (v.error) { void seekInternal(seg.t, true, true); return; }
    loadInto(v, seg);
    v.currentTime = 0;
    void v.play().catch(() => {});
    prev?.pause();
    preloadNext();
  }

  function togglePlay() {
    const s = st.current;
    const v = vid(s.slot);
    if (s.want) {
      setWant(false);
      v?.pause();
      return;
    }
    if (!v || s.idx < 0) {
      void seekInternal(s.lastT, true);
      return;
    }
    // 播完最後一段再按播放:從頭開始。
    if (v.ended && s.idx === s.list.length - 1 && s.done) {
      void seekInternal(0, true, true);
      return;
    }
    setWant(true);
    void v.play().catch(() => {});
  }

  // 播放中每格回報播放頭(最多每 0.1 秒一次)。
  useEffect(() => {
    let raf = 0;
    let lastReport = 0;
    const loop = () => {
      const s = st.current;
      const v = vid(s.slot);
      const seg = s.list[s.idx];
      if (s.want && v && seg && !v.paused) {
        const t = seg.t + v.currentTime * 1000;
        s.lastT = t;
        const now = performance.now();
        if (now - lastReport >= 100) {
          lastReport = now;
          onTimeRef.current?.(t);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 外層跳轉:播放中拖時間軸 → 從新位置繼續播。
  useEffect(() => {
    if (!seek) return;
    void seekInternal(seek.t, seek.play !== false || st.current.want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seek?.n]);

  // 外層播放 / 暫停鍵。
  useEffect(() => {
    if (!control) return;
    const want = st.current.want;
    if (control.action === 'toggle' || (control.action === 'play') !== want) togglePlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [control?.n]);

  // 卸載:停掉影片並告訴外層已暫停。
  useEffect(() => {
    const a = aRef.current;
    const b = bRef.current;
    return () => {
      st.current.gen++;
      a?.pause();
      b?.pause();
      if (st.current.want) {
        st.current.want = false;
        playingRef.current?.(false);
      }
    };
  }, []);

  useEffect(() => {
    const on = () => setIsFull(document.fullscreenElement === stageRef.current && !!stageRef.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const toggleFull = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
  };

  const videoProps = (n: number) => ({
    className: `recplayer__video clipplayer__video${slot === n ? '' : ' is-hidden'}`,
    muted: true,
    playsInline: true,
    preload: 'auto' as const,
    onClick: togglePlay,
    title: tx('playHint', lang),
    onEnded: (e: { currentTarget: HTMLVideoElement }) => { if (e.currentTarget === vid(st.current.slot)) advance(); },
    onPlaying: (e: { currentTarget: HTMLVideoElement }) => { if (e.currentTarget === vid(st.current.slot)) st.current.retried = false; },
    onError: (e: { currentTarget: HTMLVideoElement }) => {
      const s = st.current;
      // 網址過期(預先簽名 15 分鐘)→ 重抓清單、從同一刻接著播;只重試一次。
      if (e.currentTarget !== vid(s.slot) || s.retried) return;
      s.retried = true;
      void seekInternal(s.lastT, s.want, true);
    },
  });

  return (
    <div className="recplayer recplayer--bare clipplayer">
      <div ref={stageRef} className="recplayer__stage">
        <div className="recplayer__frame">
          <video ref={aRef} {...videoProps(0)} />
          <video ref={bRef} {...videoProps(1)} />
        </div>
        {loading && <span className="clipplayer__loading" role="status">{tx('loading', lang)}</span>}
        {paused && !loading && (
          <button type="button" className="recplayer__bigplay" onClick={togglePlay} aria-label={tx('playHint', lang)}>
            <InfoIcon name="playFill" size={26} />
          </button>
        )}
        <div className="recplayer__tools">
          <button type="button" onClick={toggleFull} title={isFull ? tx('exitFull', lang) : tx('full', lang)} aria-label={isFull ? tx('exitFull', lang) : tx('full', lang)}>
            <InfoIcon name={isFull ? 'min' : 'max'} size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
