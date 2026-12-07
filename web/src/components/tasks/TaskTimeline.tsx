import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import type { RLang } from '../report/reportText.ts';
import { SILENT_DB } from './audioLevels.ts';
import {
  adjacentStep,
  fmtClock,
  logBins,
  parseClock,
  stepAt,
  tickStep,
  wallClock,
  waveBins,
  type Timeline,
  type TlStep,
} from './timeline.ts';
import { InfoIcon } from './InfoIcon.tsx';
import { DECIDER_ICON } from './eventIcons.ts';
import { keyCap, keyInputText, type KeyInput } from './keyInput.ts';
import { pick5 } from '../../i18n/locale5.ts';
import './TaskTimeline.css';

/**
 * 任務時間軸(像影音剪輯軟體):一條共用的播放頭,拖到哪裡,錄影、步驟、AI 呼叫、聲音、裝置 log 都跳到那一刻。
 * - 點 / 拖軌道任一處 = 移動播放頭(不播放);播放鍵 = 播放錄影,播放頭跟著走。
 * - 鍵盤:← → 0.1 秒、Shift 1 秒、Alt 0.01 秒;PageUp / PageDown 上一步 / 下一步;空白鍵播放 / 暫停。
 * - 輸入「1:22.001」按 Enter 直接跳到那個時間(時間 0 = 錄影開始;沒有錄影 = 第一步開始)。
 * - Ctrl + 滾輪 / 「＋ −」縮放,縮放後可用下方捲軸或水平滾動平移。
 */

const T = {
  title: ['時間軸', 'Timeline', '时间轴', 'タイムライン', '타임라인'],
  laneRec: ['錄影 / 聲音', 'Video / sound', '录像 / 声音', '録画 / 音声', '녹화 / 소리'],
  laneMarks: ['觸發', 'Triggers', '触发', 'トリガー', '트리거'],
  laneSteps: ['步驟', 'Steps', '步骤', 'ステップ', '단계'],
  laneKeys: ['鍵盤', 'Keyboard', '键盘', 'キーボード', '키보드'],
  keyHold: ['按住 {s} 秒', 'held {s} s', '按住 {s} 秒', '{s} 秒長押し', '{s}초 누름'],
  keyRepeat: ['連按 {n} 次', 'pressed {n}×', '连按 {n} 次', '{n} 回連打', '{n}회 연타'],
  legend: ['決策 Agent · 視覺 Agent · 照記憶直接做 · 測試人員 · 記憶打到 · 腳本換項', 'Decision agent · Vision agent · Replayed from memory · Tester · Memory hit · Script item', '决策 Agent · 视觉 Agent · 照记忆直接做 · 测试人员 · 记忆打到 · 脚本换项', '判断エージェント · ビジョンエージェント · メモリからそのまま実行 · テスター · メモリ一致 · スクリプト項目', '판단 에이전트 · 비전 에이전트 · 기억대로 바로 실행 · 테스터 · 기억 적중 · 스크립트 항목'],
  lgAgent: ['決策 Agent', 'Decision agent', '决策 Agent', '判断エージェント', '판단 에이전트'],
  lgVision: ['視覺', 'Vision', '视觉', 'ビジョン', '비전'],
  lgReflex: ['照記憶', 'From memory', '照记忆', 'メモリから', '메모리 기반'],
  lgOperator: ['測試人員', 'Tester', '测试人员', 'テスター', '테스터'],
  lgMem: ['記憶命中', 'Memory hit', '记忆命中', 'メモリ一致', '기억 적중'],
  lgScript: ['腳本項目', 'Script item', '脚本项目', 'スクリプト項目', '스크립트 항목'],
  memHit: ['記憶打到', 'memory hit', '记忆打到', 'メモリ一致', '기억 적중'],
  scriptAt: ['腳本第 {s} 項', 'script item {s}', '脚本第 {s} 项', 'スクリプト項目 {s}', '스크립트 항목 {s}'],
  byOperator: ['測試人員直接操作', 'Tester gesture', '测试人员直接操作', 'テスターの直接操作', '테스터 직접 조작'],
  laneAi: ['AI 呼叫', 'AI calls', 'AI 调用', 'AI 呼び出し', 'AI 호출'],
  laneLog: ['裝置 Log', 'Device log', '设备 Log', 'デバイスログ', '기기 로그'],
  noVideo: ['這次測試沒有錄影(只有每一步的截圖)', 'No recording for this run (step screenshots only)', '这次测试没有录像(只有每一步的截图)', 'このテストには録画がありません(各ステップのスクリーンショットのみ)', '이번 테스트에는 녹화가 없습니다(단계별 스크린샷만 있음)'],
  gap: ['錄影空檔', 'Recording gap', '录像空档', '録画の空白', '녹화 공백'],
  jump: ['跳到', 'Go to', '跳到', '移動', '이동'],
  jumpPh: ['1:22.001', '1:22.001', '1:22.001', '1:22.001', '1:22.001'],
  jumpBad: ['格式:分:秒.毫秒,例如 1:22.001', 'Format: m:ss.mmm, e.g. 1:22.001', '格式:分:秒.毫秒,例如 1:22.001', '形式:分:秒.ミリ秒、例 1:22.001', '형식: 분:초.밀리초, 예: 1:22.001'],
  play: ['播放', 'Play', '播放', '再生', '재생'],
  pause: ['暫停', 'Pause', '暂停', '一時停止', '일시정지'],
  prevStep: ['上一步', 'Previous step', '上一步', '前のステップ', '이전 단계'],
  nextStep: ['下一步', 'Next step', '下一步', '次のステップ', '다음 단계'],
  back: ['往回 0.1 秒', 'Back 0.1 s', '往回 0.1 秒', '0.1 秒戻る', '0.1초 뒤로'],
  fwd: ['往前 0.1 秒', 'Forward 0.1 s', '往前 0.1 秒', '0.1 秒進む', '0.1초 앞으로'],
  zoomIn: ['放大', 'Zoom in', '放大', '拡大', '확대'],
  zoomOut: ['縮小', 'Zoom out', '缩小', '縮小', '축소'],
  fit: ['整段', 'Fit', '整段', '全体表示', '전체 보기'],
  pan: ['平移時間軸', 'Pan timeline', '平移时间轴', 'タイムラインを移動', '타임라인 이동'],
  slider: ['時間軸播放頭', 'Timeline playhead', '时间轴播放头', 'タイムライン再生ヘッド', '타임라인 재생 헤드'],
  keys: ['← → 0.1 秒 · Shift 1 秒 · Alt 0.01 秒 · PgUp/PgDn 換步 · 空白鍵播放 · Ctrl+滾輪縮放', '← → 0.1 s · Shift 1 s · Alt 0.01 s · PgUp/PgDn step · Space play · Ctrl+wheel zoom', '← → 0.1 秒 · Shift 1 秒 · Alt 0.01 秒 · PgUp/PgDn 换步 · 空白键播放 · Ctrl+滚轮缩放', '← → 0.1 秒 · Shift 1 秒 · Alt 0.01 秒 · PgUp/PgDn でステップ移動 · スペースキーで再生 · Ctrl+ホイールで拡大縮小', '← → 0.1초 · Shift 1초 · Alt 0.01초 · PgUp/PgDn 단계 이동 · 스페이스바 재생 · Ctrl+휠 확대/축소'],
  wall: ['當地時間', 'Local time', '当地时间', '現地時間', '현지 시간'],
  byAgent: ['決策 Agent', 'Decision agent', '决策 Agent', '判断エージェント', '판단 에이전트'],
  byReflex: ['照記憶', 'From memory', '照记忆', 'メモリから', '메모리 기반'],
  byVision: ['視覺 Agent', 'Vision agent', '视觉 Agent', 'ビジョンエージェント', '비전 에이전트'],
  seat_vlm: ['視覺', 'Vision', '视觉', 'ビジョン', '비전'],
  seat_agent: ['決策', 'Decision', '决策', '判断', '판단'],
  seat_subagent: ['輔助', 'Helper', '辅助', '補助', '보조'],
  failed: ['失敗', 'failed', '失败', '失敗', '실패'],
  precision: ['裝置 log 已換算成同一個時鐘,誤差約 0.1~0.3 秒;錄影開始時間以影片長度校正。', 'Device log is converted to the same clock (±0.1–0.3 s); recording start is corrected by the video length.', '设备 log 已换算成同一个时钟,误差约 0.1~0.3 秒;录像开始时间以视频长度校正。', 'デバイスログは同じ時計に換算されており、誤差は約 0.1〜0.3 秒です。録画の開始時刻は動画の長さで補正されます。', '기기 로그는 같은 시계로 환산되어 오차가 약 0.1~0.3초입니다. 녹화 시작 시각은 영상 길이로 보정됩니다.'],
} as const;
const tx = (k: keyof typeof T, lang: RLang, vars: Record<string, string | number> = {}) =>
  Object.entries(vars).reduce<string>((s, [n, v]) => s.replaceAll(`{${n}}`, String(v)), pick5(T[k], lang));

const BINS = 360;
const MIN_SPAN = 200;
const clampN = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const byText = (by: string | undefined, lang: RLang) =>
  by === 'reflex' ? tx('byReflex', lang) : by === 'vision' ? tx('byVision', lang) : by === 'operator' ? tx('byOperator', lang) : tx('byAgent', lang);
/** 標記之間至少隔多少(% 寬),太密就略過(滑過步驟仍看得到)。 */
const MARK_GAP = 1.6;
const seatText = (seat: string, lang: RLang) =>
  seat === 'agent' ? tx('seat_agent', lang) : seat === 'subagent' ? tx('seat_subagent', lang) : tx('seat_vlm', lang);

export function TaskTimeline({
  tl,
  cursor,
  onSeek,
  lang,
  hasVideo,
  playing,
  onTogglePlay,
  follow,
  onLive,
  liveLabel,
}: {
  tl: Timeline;
  /** 播放頭(epoch ms);null = 還沒選。 */
  cursor: number | null;
  /** 使用者移動播放頭(play = 從那裡開始播)。 */
  onSeek: (t: number, play?: boolean) => void;
  lang: RLang;
  hasVideo: boolean;
  playing: boolean;
  onTogglePlay: () => void;
  /** 執行中:可見範圍跟著最新時間。 */
  follow?: boolean;
  /** 執行中選了時間後:「回到即時」。 */
  onLive?: () => void;
  liveLabel?: string;
}) {
  const total = Math.max(1000, tl.end - tl.origin);
  const [view, setView] = useState<{ from: number; to: number } | null>(null);
  const v = view ?? { from: tl.origin, to: tl.end };
  const span = Math.max(MIN_SPAN, v.to - v.from);
  const at = cursor ?? tl.origin;
  const lanesRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [jump, setJump] = useState('');
  const [jumpErr, setJumpErr] = useState(false);

  // 整段模式下,資料變長(執行中)就跟著變;縮放中只在播放頭跑出畫面時平移。
  useEffect(() => {
    if (!view) return;
    if (follow && cursor === null) return;
    if (at < view.from || at > view.to) {
      const w = view.to - view.from;
      const from = clampN(at - w * 0.1, tl.origin, Math.max(tl.origin, tl.end - w));
      setView({ from, to: from + w });
    }
  }, [at, view, tl.origin, tl.end, follow, cursor]);

  const x = (t: number) => ((t - v.from) / span) * 100;
  const tAtClient = (clientX: number) => {
    const r = lanesRef.current!.getBoundingClientRect();
    return clampN(v.from + ((clientX - r.left) / r.width) * span, tl.origin, tl.end);
  };

  const zoomAround = (center: number, factor: number) => {
    const w = clampN(span * factor, MIN_SPAN, total);
    if (w >= total - 1) { setView(null); return; }
    const ratio = (center - v.from) / span;
    const from = clampN(center - w * ratio, tl.origin, tl.end - w);
    setView({ from, to: from + w });
  };

  // Ctrl / ⌘ + 滾輪縮放(需要 non-passive 才能擋掉瀏覽器縮放);水平滾動 = 平移。
  useEffect(() => {
    const el = lanesRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAround(tAtClient(e.clientX), e.deltaY > 0 ? 1.25 : 0.8);
      } else if (view && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        const w = view.to - view.from;
        const from = clampN(view.from + (e.deltaX / el.clientWidth) * w, tl.origin, tl.end - w);
        setView({ from, to: from + w });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    onSeek(tAtClient(e.clientX), false);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (dragging.current) onSeek(tAtClient(e.clientX), false);
  }
  function up() { dragging.current = false; }

  function key(e: KeyboardEvent<HTMLDivElement>) {
    const stepMs = e.altKey ? 10 : e.shiftKey ? 1000 : 100;
    const go = (t: number) => { e.preventDefault(); onSeek(clampN(t, tl.origin, tl.end), false); };
    if (e.key === 'ArrowRight') go(at + stepMs);
    else if (e.key === 'ArrowLeft') go(at - stepMs);
    else if (e.key === 'Home') go(tl.origin);
    else if (e.key === 'End') go(tl.end);
    else if (e.key === 'PageDown') { const s = adjacentStep(tl, at, 1); if (s) go(s.t); }
    else if (e.key === 'PageUp') { const s = adjacentStep(tl, at, -1); if (s) go(s.t); }
    else if (e.key === ' ' && hasVideo) { e.preventDefault(); onTogglePlay(); }
  }

  function submitJump(e: FormEvent) {
    e.preventDefault();
    const ms = parseClock(jump);
    if (ms === null) { setJumpErr(true); return; }
    setJumpErr(false);
    onSeek(clampN(tl.origin + ms, tl.origin, tl.end), false);
  }

  // 可見範圍內的資料(只畫看得到的,長測試也不卡)。
  const visSteps = useMemo(() => tl.steps.filter((s) => s.end >= v.from && s.t <= v.to), [tl.steps, v.from, v.to]);
  const visTraces = useMemo(() => tl.traces.filter((s) => s.end >= v.from && s.start <= v.to), [tl.traces, v.from, v.to]);
  const wave = useMemo(() => waveBins(tl, v.from, v.to, BINS), [tl, v.from, v.to]);
  const logs = useMemo(() => logBins(tl.logs, v.from, v.to, BINS), [tl.logs, v.from, v.to]);
  const maxLog = Math.max(1, ...logs.map((b) => b.count));
  const gaps = useMemo(() => {
    const out: Array<{ from: number; to: number }> = [];
    for (let i = 0; i + 1 < tl.chunks.length; i++) {
      const a = tl.chunks[i]!;
      const b = tl.chunks[i + 1]!;
      if (b.t - a.end > 200) out.push({ from: a.end, to: b.t });
    }
    return out;
  }, [tl.chunks]);
  const ticks = useMemo(() => {
    const st = tickStep(span);
    const first = Math.ceil((v.from - tl.origin) / st) * st;
    const out: number[] = [];
    for (let rel = first; tl.origin + rel <= v.to && out.length < 40; rel += st) out.push(rel);
    return { st, list: out };
  }, [span, v.from, v.to, tl.origin]);
  const tickLabel = (rel: number) => {
    const s = fmtClock(rel);
    // 秒以上的刻度不顯示毫秒;「.000」去掉讓刻度清爽。
    return ticks.st >= 1000 ? s.replace(/\.\d{3}$/, '') : s;
  };

  const step = stepAt(tl, at);
  // 有鍵盤步才顯示「鍵盤」軌道(手機遊戲沒有)。
  const hasKeys = useMemo(() => tl.steps.some((s) => s.keyIn), [tl.steps]);
  const keyTip = (k: KeyInput) =>
    `⌨ ${keyCap(k.key)}${k.repeat ? ` · ${tx('keyRepeat', lang, { n: k.repeat })}` : ''}${k.holdMs ? ` · ${tx('keyHold', lang, { s: (k.holdMs / 1000).toFixed(1) })}` : ''}`;
  const stepTip = (s: TlStep) =>
    `#${s.index} ${s.screen ?? ''} · ${s.keyIn ? keyTip(s.keyIn) : `${s.action ?? ''}${s.target ? ` ${s.target}` : ''}`} · ${fmtClock(s.t - tl.origin)} · ${byText(s.decidedBy, lang)}`
    + `${s.memHit ? ` · ${tx('memHit', lang)}` : ''}${s.script ? ` · ${tx('scriptAt', lang, { s: s.script })}` : ''}`;
  // 觸發標記:誰觸發、記憶有沒有打到、腳本換項;太密的略過(腳本換項 / 記憶打到優先保留)。
  const marks = useMemo(() => {
    const out: Array<{ index: number; t: number; by: string; memHit: boolean; script?: string; tip: string }> = [];
    let lastX = -Infinity;
    let lastScript = '';
    for (const s of visSteps) {
      const sx = ((s.t - v.from) / span) * 100;
      const scriptChanged = Boolean(s.script && s.script !== lastScript);
      if (s.script) lastScript = s.script;
      if (sx < -1 || sx > 101) continue;
      if (sx - lastX < MARK_GAP && !scriptChanged) continue;
      lastX = sx;
      out.push({ index: s.index, t: s.t, by: s.decidedBy ?? 'agent', memHit: Boolean(s.memHit), ...(scriptChanged ? { script: s.script! } : {}), tip: stepTip(s) });
    }
    return out;
  }, [visSteps, v.from, span, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="ttl" aria-labelledby="ttl-title">
      <div className="ttl__bar">
        <h2 id="ttl-title" className="ttl__title" title={tx('legend', lang)}>{tx('title', lang)}</h2>
        <div className="ttl__transport" role="group" aria-label={tx('title', lang)}>
          <button type="button" className="ttl__btn" title={tx('prevStep', lang)} aria-label={tx('prevStep', lang)} onClick={() => { const s = adjacentStep(tl, at, -1); if (s) onSeek(s.t, false); }}><InfoIcon name="first" size={14} /></button>
          <button type="button" className="ttl__btn" title={tx('back', lang)} aria-label={tx('back', lang)} onClick={() => onSeek(clampN(at - 100, tl.origin, tl.end), false)}><InfoIcon name="prev" size={14} /></button>
          <button type="button" className="ttl__btn ttl__btn--play" disabled={!hasVideo} title={playing ? tx('pause', lang) : tx('play', lang)} aria-label={playing ? tx('pause', lang) : tx('play', lang)} onClick={onTogglePlay}>
            <InfoIcon name={playing ? 'pauseFill' : 'playFill'} size={16} />
          </button>
          <button type="button" className="ttl__btn" title={tx('fwd', lang)} aria-label={tx('fwd', lang)} onClick={() => onSeek(clampN(at + 100, tl.origin, tl.end), false)}><InfoIcon name="next" size={14} /></button>
          <button type="button" className="ttl__btn" title={tx('nextStep', lang)} aria-label={tx('nextStep', lang)} onClick={() => { const s = adjacentStep(tl, at, 1); if (s) onSeek(s.t, false); }}><InfoIcon name="last" size={14} /></button>
        </div>
        <output className="ttl__clock" aria-live="off">
          {fmtClock(at - tl.origin)}
          <small> / {fmtClock(total).replace(/\.\d{3}$/, '')}</small>
        </output>
        <span className="ttl__wall" title={tx('wall', lang)}>{wallClock(at)}</span>
        <form className="ttl__jump" onSubmit={submitJump}>
          <label>
            <span>{tx('jump', lang)}</span>
            <input
              value={jump}
              onChange={(e) => { setJump(e.target.value); setJumpErr(false); }}
              placeholder={tx('jumpPh', lang)}
              inputMode="decimal"
              aria-invalid={jumpErr}
              aria-describedby={jumpErr ? 'ttl-jump-err' : undefined}
              size={10}
            />
          </label>
          {jumpErr && <span id="ttl-jump-err" className="ttl__err" role="alert">{tx('jumpBad', lang)}</span>}
        </form>
        <ul className="ttl__legend" aria-label={tx('legend', lang)}>
          <li className="hue-agent"><InfoIcon name="compass" size={13} />{tx('lgAgent', lang)}</li>
          <li className="hue-vision"><InfoIcon name="eye" size={13} />{tx('lgVision', lang)}</li>
          <li className="hue-reflex"><InfoIcon name="bolt" size={13} />{tx('lgReflex', lang)}</li>
          <li className="hue-operator"><InfoIcon name="hand" size={13} />{tx('lgOperator', lang)}</li>
          <li className="hue-mem"><span className="ttl__dot" />{tx('lgMem', lang)}</li>
          <li className="hue-script"><InfoIcon name="script" size={13} />{tx('lgScript', lang)}</li>
        </ul>
        <span className="ttl__spacer" />
        {onLive && <button type="button" className="ttl__live" onClick={onLive}><InfoIcon name="live" size={13} /> {liveLabel}</button>}
        <div className="ttl__zoom" role="group" aria-label={tx('zoomIn', lang)}>
          <button type="button" className="ttl__btn" title={tx('zoomOut', lang)} aria-label={tx('zoomOut', lang)} onClick={() => zoomAround(at, 2)} disabled={!view}>−</button>
          <button type="button" className="ttl__btn" title={tx('zoomIn', lang)} aria-label={tx('zoomIn', lang)} onClick={() => zoomAround(at, 0.5)} disabled={span <= MIN_SPAN}>+</button>
          <button type="button" className="ttl__btn ttl__btn--text" onClick={() => setView(null)} disabled={!view}>{tx('fit', lang)}</button>
        </div>
      </div>

      <div className="ttl__body">
        <div className="ttl__labels" aria-hidden="true">
          <span className="ttl__label ttl__label--ruler" />
          <span className="ttl__label">{tx('laneRec', lang)}</span>
          <span className="ttl__label ttl__label--marks">{tx('laneMarks', lang)}</span>
          <span className="ttl__label ttl__label--steps">{tx('laneSteps', lang)}</span>
          {hasKeys && <span className="ttl__label ttl__label--keys">{tx('laneKeys', lang)}</span>}
          <span className="ttl__label ttl__label--ai">{tx('laneAi', lang)}</span>
          <span className="ttl__label ttl__label--log">{tx('laneLog', lang)}</span>
        </div>
        <div
          ref={lanesRef}
          className="ttl__lanes"
          role="slider"
          tabIndex={0}
          aria-label={tx('slider', lang)}
          aria-valuemin={0}
          aria-valuemax={Math.round(total)}
          aria-valuenow={Math.round(at - tl.origin)}
          aria-valuetext={`${fmtClock(at - tl.origin)}${step ? ` · #${step.index} ${step.screen ?? ''}` : ''}`}
          title={`${tx('keys', lang)}\n${tx('precision', lang)}`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={key}
        >
          <div className="ttl__ruler">
            {ticks.list.map((rel) => (
              <span key={rel} className="ttl__tick" style={{ left: `${x(tl.origin + rel)}%` }}>{tickLabel(rel)}</span>
            ))}
          </div>

          {/* 錄影 + 聲音同一條:底色 = 有錄影的時段,上面畫聲音波形,斜線 = 錄影空檔 */}
          <div className="ttl__lane ttl__lane--rec">
            {tl.chunks.length === 0 && <span className="ttl__empty">{tx('noVideo', lang)}</span>}
            {tl.chunks.map((c) => (
              <span key={c.name} className="ttl__clip" style={{ left: `${x(c.t)}%`, width: `${Math.max(0.2, ((c.end - c.t) / span) * 100)}%` }} title={c.name} />
            ))}
            {gaps.map((g) => (
              <span key={g.from} className="ttl__gap" style={{ left: `${x(g.from)}%`, width: `${((g.to - g.from) / span) * 100}%` }} title={tx('gap', lang)} />
            ))}
            <svg viewBox={`0 0 ${BINS} 20`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
              {wave.map((d, i) => {
                if (d === null) return null;
                const h = Math.max(0.6, clampN((d - SILENT_DB) / -SILENT_DB, 0, 1) * 19);
                return <rect key={i} x={i + 0.1} y={10 - h / 2} width={0.8} height={h} />;
              })}
            </svg>
          </div>

          {/* 標記:每一步是誰觸發(決策 / 視覺 / 照記憶 / 測試人員)、記憶有沒有打到、腳本換到第幾項 */}
          <div className="ttl__lane ttl__lane--marks">
            {marks.map((m) => (
              <span
                key={m.index}
                className={`ttl__mark${m.memHit ? ' is-mem' : ''}`}
                style={{ left: `${x(m.t)}%` }}
                title={m.tip}
              >
                <span className="ttl__mark-ico"><InfoIcon name={DECIDER_ICON[m.by] ?? 'compass'} size={13} /></span>
                {m.memHit && <span className="ttl__mark-mem" />}
                {m.script && <span className="ttl__mark-script"><InfoIcon name="script" size={11} />{m.script}</span>}
              </span>
            ))}
          </div>

          <div className="ttl__lane ttl__lane--steps">
            {visSteps.map((s) => {
              const left = Math.max(0, x(s.t));
              const right = Math.min(100, x(s.end));
              const on = step?.index === s.index;
              return (
                <span
                  key={s.index}
                  className={`ttl__step ttl__step--${s.decidedBy ?? 'agent'}${on ? ' is-on' : ''}`}
                  style={{ left: `${left}%`, width: `${Math.max(0.15, right - left)}%` }}
                  title={stepTip(s)}
                >
                  <span className="ttl__step-text">#{s.index} {s.screen ?? ''}</span>
                </span>
              );
            })}
          </div>

          {/* 鍵盤:每個按鍵步畫一個鍵帽,寬度 = 按住多久(一般按一下畫最小寬度) */}
          {hasKeys && (
            <div className="ttl__lane ttl__lane--keys">
              {visSteps.filter((s) => s.keyIn).map((s) => {
                const k = s.keyIn!;
                const left = Math.max(0, x(s.t));
                const w = k.holdMs ? (k.holdMs / span) * 100 : 0;
                return (
                  <span
                    key={s.index}
                    className={`ttl__key${step?.index === s.index ? ' is-on' : ''}`}
                    style={{ left: `${left}%`, minWidth: `${Math.max(0, w)}%` }}
                    title={`#${s.index} ${keyTip(k)}`}
                  >
                    {keyInputText(k)}
                  </span>
                );
              })}
            </div>
          )}

          <div className="ttl__lane ttl__lane--ai">
            {visTraces.map((tr) => (
              <span
                key={`${tr.seat}-${tr.index}-${tr.start}`}
                className={`ttl__call ttl__call--${tr.seat}${tr.ok ? '' : ' is-fail'}`}
                style={{ left: `${Math.max(0, x(tr.start))}%`, width: `${Math.max(0.25, ((tr.end - tr.start) / span) * 100)}%` }}
                title={`${seatText(tr.seat, lang)} · #${tr.index}${tr.modelId ? ` · ${tr.modelId}` : ''} · ${((tr.end - tr.start) / 1000).toFixed(1)}s${tr.ok ? '' : ` · ${tx('failed', lang)}`}`}
              />
            ))}
          </div>

          <div className="ttl__lane ttl__lane--log">
            <svg viewBox={`0 0 ${BINS} 20`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
              {logs.map((b, i) => (b.count ? (
                <rect key={i} className={`is-${b.level}`} x={i + 0.1} y={20 - Math.max(3, (b.count / maxLog) * 19)} width={0.8} height={Math.max(3, (b.count / maxLog) * 19)} />
              ) : null))}
            </svg>
          </div>

          {cursor !== null && at >= v.from && at <= v.to && (
            <div className="ttl__head" style={{ left: `${x(at)}%` }} aria-hidden="true">
              <span className="ttl__head-knob" />
            </div>
          )}
        </div>
      </div>

      {view && (
        <input
          type="range"
          className="ttl__pan"
          aria-label={tx('pan', lang)}
          min={tl.origin}
          max={Math.max(tl.origin, tl.end - (view.to - view.from))}
          step={Math.max(1, Math.round((view.to - view.from) / 100))}
          value={view.from}
          onChange={(e) => {
            const w = view.to - view.from;
            const from = Number(e.target.value);
            setView({ from, to: from + w });
          }}
        />
      )}
    </section>
  );
}
