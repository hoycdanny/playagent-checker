import { useEffect, useState } from 'react';
import { InfoIcon } from './InfoIcon.tsx';
import type { RLang } from '../report/reportText.ts';
import { formatPick, LivePlayer, type LivePlayerState, type PickPoint } from './LivePlayer.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import type { PlayGesture, TakeoverInput } from './playInput.ts';
import { getTakeoverAck, sendTakeoverAction, type TakeoverAck } from '../../api/takeover.ts';
import './LiveScreen.css';

const T = {
  realtime: ['即時', 'Live', '即时', 'ライブ', '실시간'],
  frames: ['截圖', 'Snapshots', '截图', 'スナップショット', '스냅샷'],
  popout: ['在新視窗開啟(雙螢幕)', 'Open in a new window', '在新窗口打开(双屏幕)', '新しいウィンドウで開く(デュアルモニター)', '새 창에서 열기(듀얼 모니터)'],
  noAudio: ['此裝置無法錄製聲音', 'Sound recording unavailable on this device', '此设备无法录制声音', 'このデバイスでは音声を録音できません', '이 기기에서는 소리를 녹음할 수 없습니다'],
  recording: ['錄影中(含聲音)· 測試結束後可回放', 'Recording with sound · replay after the test', '录像中(含声音)· 测试结束后可回放', '録画中(音声付き)· テスト終了後にリプレイ可能', '녹화 중(소리 포함) · 테스트 종료 후 다시 볼 수 있음'],
  recordingHint: ['為了不打斷遊戲,測試中不播放聲音;整場錄影(含聲音)會在結束後出現在這裡。', 'To avoid pausing the game, sound is not played live; the full recording with sound appears here after the test.', '为了不打断游戏,测试中不播放声音;整场录像(含声音)会在结束后出现在这里。', 'ゲームの進行を妨げないため、テスト中は音声を再生しません。音声付きの録画全体は、終了後にここへ表示されます。', '게임 진행을 방해하지 않도록 테스트 중에는 소리를 재생하지 않습니다. 소리가 포함된 전체 녹화는 종료 후 여기에 표시됩니다.'],
  pickMode: ['指定點擊或拖曳', 'Pick a tap or drag', '指定点击或拖曳', 'タップまたはドラッグを指定', '탭 또는 드래그 지정'],
  pickHint: ['點一下 = 指定點擊位置;按住拖曳 = 指定拖曳路徑', 'Click to set a tap · press and drag to set a drag path', '点一下 = 指定点击位置;按住拖曳 = 指定拖曳路径', 'クリック = タップ位置を指定;ドラッグ = ドラッグ経路を指定', '클릭 = 탭 위치 지정 · 끌기 = 드래그 경로 지정'],
  pickTitle: ['指定點擊位置', 'Tap position', '指定点击位置', 'タップ位置を指定', '탭 위치 지정'],
  dragTitle: ['指定拖曳路徑', 'Drag path', '指定拖曳路径', 'ドラッグ経路を指定', '드래그 경로 지정'],
  tapHere: ['直接點這裡', 'Tap here now', '直接点这里', '今すぐここをタップ', '지금 여기를 탭'],
  dragHere: ['直接照這樣拖', 'Drag like this now', '直接照这样拖', '今すぐこのとおりにドラッグ', '지금 이대로 드래그'],
  sending: ['送出中…', 'Sending…', '送出中…', '送信中…', '전송하는 중…'],
  cancel: ['取消', 'Cancel', '取消', 'キャンセル', '취소'],
  pointSent: ['已送出,馬上在裝置上點擊', 'Sent — tapping on the device now', '已送出,马上在设备上点击', '送信しました。デバイス上で今すぐタップします', '전송했습니다. 지금 기기에서 탭합니다'],
  dragSent: ['已送出,馬上在裝置上拖曳', 'Sent — dragging on the device now', '已送出,马上在设备上拖曳', '送信しました。デバイス上で今すぐドラッグします', '전송했습니다. 지금 기기에서 드래그합니다'],
  dragTime: ['拖曳 {s} 秒', '{s}s drag', '拖曳 {s} 秒', '{s} 秒ドラッグ', '{s}초 드래그'],
  takeover: ['接管(自己操作)', 'Take over (drive it yourself)', '接管(自己操作)', '引き継ぐ(自分で操作)', '직접 조작(수동 제어)'],
  takeoverOn: ['接管中 · AI 已暫停', 'You are driving · AI paused', '接管中 · AI 已暂停', '操作中 · AI は一時停止中', '직접 조작 중 · AI 일시정지'],
  takeoverHint: ['點、雙擊、長按、右鍵、拖曳、滾輪都照做;點一下畫面後鍵盤直接送給遊戲(放開時送出,按多久就按多久)', 'Tap, double-tap, hold, right-click, drag and scroll all work; click the screen once and keys go to the game (sent on release, held as long as you held them)', '点、双击、长按、右键、拖曳、滚轮都照做;点一下画面后键盘直接送给游戏(放开时送出,按多久就按多久)', 'タップ・ダブルタップ・長押し・右クリック・ドラッグ・スクロールに対応。画面を一度クリックするとキー入力もゲームへ(離した時に送信、押した長さを再現)', '탭, 더블탭, 길게 누르기, 우클릭, 드래그, 스크롤 모두 지원. 화면을 한 번 클릭하면 키 입력도 게임으로 전달(뗄 때 전송, 누른 시간만큼 유지)'],
  takeoverBusy: ['執行中…', 'Running…', '运行中…', '実行中…', '실행 중…'],
  takeoverFail: ['送不出去,請再試一次', 'Could not send — try again', '送不出去,请再试一次', '送信できませんでした。もう一度お試しください', '전송하지 못했습니다. 다시 시도해 주세요'],
  kbLabel: ['要輸入的文字', 'Text to type', '要输入的文字', '入力するテキスト', '입력할 텍스트'],
  kbPlaceholder: ['先點畫面的輸入框再打字', 'Tap a field, then type', '先点画面的输入框再打字', '入力欄をタップして入力', '입력란을 탭한 뒤 입력'],
  kbPlaceholderSecret: ['輸入密碼(不留紀錄)', 'Password (not kept)', '输入密码(不留记录)', 'パスワード(保存しない)', '비밀번호(기록 안 함)'],
  kbSecret: ['密碼', 'Password', '密码', 'パスワード', '비밀번호'],
  kbSecretHint: ['標成密碼:文字送到裝置後立刻從儲存區抹掉,存成測試案例時寫成 ${password}', 'Marked as a password: erased from storage right after it reaches the device; saved cases use ${password}', '标成密码:文字送到设备后立刻从存储区抹掉,存成测试案例时写成 ${password}', 'パスワード扱い:デバイスに届いた直後に保存領域から消去し、テストケースでは ${password} と記録します', '비밀번호로 표시: 기기에 전달된 직후 저장소에서 지우고, 테스트 케이스에는 ${password}로 기록합니다'],
  kbEnter: ['送出後按 Enter', 'Then press Enter', '发送后按 Enter', '送信後に Enter', '전송 후 Enter'],
  kbSend: ['送出', 'Send', '发送', '送信', '보내기'],
  kbKeys: ['按鍵', 'Keys', '按键', 'キー', '키'],
  kbSent: ['已送出', 'Sent', '已发送', '送信しました', '전송함'],
  keyEnter: ['Enter(確認)', 'Enter', 'Enter(确认)', 'Enter(決定)', 'Enter(확인)'],
  keyTab: ['Tab(下一欄)', 'Tab (next field)', 'Tab(下一栏)', 'Tab(次の欄)', 'Tab(다음 칸)'],
  keyBackspace: ['退格(刪一個字)', 'Backspace', '退格(删一个字)', 'バックスペース(1 文字削除)', '백스페이스(한 글자 삭제)'],
  keyEscape: ['Esc(返回 / 關閉)', 'Esc', 'Esc(返回 / 关闭)', 'Esc(戻る / 閉じる)', 'Esc(뒤로 / 닫기)'],
  keySpace: ['空白鍵', 'Space', '空格键', 'スペース', '스페이스'],
  keyLeft: ['左', 'Left', '左', '左', '왼쪽'],
  keyUp: ['上', 'Up', '上', '上', '위'],
  keyDown: ['下', 'Down', '下', '下', '아래'],
  keyRight: ['右', 'Right', '右', '右', '오른쪽'],
  playLabel: ['遊戲畫面:可以點、雙擊、長按、右鍵、拖曳、滾輪;點一下畫面後,鍵盤也會直接送給遊戲', 'Game screen: tap, double-tap, hold, right-click, drag and scroll; click it once and your keyboard goes straight to the game', '游戏画面:可以点、双击、长按、右键、拖曳、滚轮;点一下画面后,键盘也会直接送给游戏', 'ゲーム画面:タップ・ダブルタップ・長押し・右クリック・ドラッグ・スクロールに対応。一度クリックするとキーボード入力もそのままゲームに送られます', '게임 화면: 탭, 더블탭, 길게 누르기, 우클릭, 드래그, 스크롤을 지원합니다. 한 번 클릭하면 키보드 입력도 바로 게임으로 전달됩니다'],
  gTap: ['點擊', 'Tap', '点击', 'タップ', '탭'],
  gRight: ['右鍵', 'Right-click', '右键', '右クリック', '우클릭'],
  gDouble: ['雙擊', 'Double-tap', '双击', 'ダブルタップ', '더블탭'],
  gHold: ['長按 {s} 秒', 'Hold {s}s', '长按 {s} 秒', '長押し {s} 秒', '{s}초 길게 누르기'],
  gDrag: ['拖曳 {s} 秒', 'Drag {s}s', '拖曳 {s} 秒', 'ドラッグ {s} 秒', '{s}초 드래그'],
  gScroll: ['滾輪 {n}', 'Scroll {n}', '滚轮 {n}', 'スクロール {n}', '스크롤 {n}'],
  gKey: ['按鍵 {k}', 'Key {k}', '按键 {k}', 'キー {k}', '키 {k}'],
  gKeyHold: ['按住 {k} {s} 秒', 'Hold {k} {s}s', '按住 {k} {s} 秒', '{k} を {s} 秒押し続け', '{k} {s}초 누르기'],
  domTitle: ['依選擇器操作(DOM)', 'By selector (DOM)', '依选择器操作(DOM)', 'セレクターで操作(DOM)', '선택자로 조작(DOM)'],
  domHint: ['直接操作 DOM 元件,隱藏的也可以(玩家在畫面上無法這樣操作)。選擇器要剛好對到 1 個元件,建議用 testid=…;轉成測試腳本時會寫進 dom:', 'Acts on a DOM element directly, hidden ones included (players cannot do this on screen). The selector must match exactly 1 element; testid=… is recommended. Converting to a test script writes these into dom:', '直接操作 DOM 元件,隐藏的也可以(玩家在画面上无法这样操作)。选择器要刚好对到 1 个元件,建议用 testid=…;转成测试脚本时会写进 dom:', 'DOM 要素を直接操作します(非表示の要素も可。プレイヤーは画面上でこの操作はできません)。セレクターはちょうど 1 件に一致する必要があり、testid=… を推奨します。テストスクリプトに変換すると dom: に記録されます', 'DOM 요소를 직접 조작합니다(숨겨진 요소 포함, 플레이어는 화면에서 이렇게 조작할 수 없음). 선택자는 정확히 1개 요소와 일치해야 하며 testid=… 를 권장합니다. 테스트 스크립트로 변환하면 dom: 에 기록됩니다'],
  domSelector: ['選擇器,例:testid=debug-add-coins', 'Selector, e.g. testid=debug-add-coins', '选择器,例:testid=debug-add-coins', 'セレクター 例:testid=debug-add-coins', '선택자 예: testid=debug-add-coins'],
  domClick: ['點擊', 'Click', '点击', 'クリック', '클릭'],
  domType: ['填入', 'Fill', '填入', '入力', '입력'],
  domCheck: ['讀取', 'Read', '读取', '読み取り', '읽기'],
  domText: ['要填入的文字', 'Text to fill', '要填入的文字', '入力するテキスト', '입력할 텍스트'],
  domRun: ['執行', 'Run', '执行', '実行', '실행'],
  domWaiting: ['等待執行結果…', 'Waiting for the result…', '等待执行结果…', '結果を待っています…', '결과를 기다리는 중…'],
  domOk: ['對到 1 個({v})', '1 match ({v})', '对到 1 个({v})', '1 件一致({v})', '1개 일치({v})'],
  domVisible: ['看得見', 'visible', '看得见', '表示', '보임'],
  domHidden: ['隱藏', 'hidden', '隐藏', '非表示', '숨김'],
  domRead: ['讀到「{x}」', 'read "{x}"', '读到「{x}」', '「{x}」を読み取り', '"{x}" 읽음'],
  domNone: ['沒有對到任何元件', 'No element matched', '没有对到任何元件', '一致する要素がありません', '일치하는 요소가 없습니다'],
  domMany: ['對到 {n} 個(需要剛好 1 個)', '{n} matched (exactly 1 needed)', '对到 {n} 个(需要刚好 1 个)', '{n} 件一致(ちょうど 1 件が必要)', '{n}개 일치(정확히 1개 필요)'],
  domFail: ['沒有成功', 'Did not succeed', '没有成功', '成功しませんでした', '성공하지 못했습니다'],
  domNoAck: ['沒有收到執行結果', 'No result received', '没有收到执行结果', '実行結果を受信できませんでした', '실행 결과를 받지 못했습니다'],
} as const;

/** 接管打字列的快捷鍵(id 是 runner 認得的標準按鍵名,見 agent/keyNames.mjs)。 */
const QUICK_KEYS: Array<{ id: string; glyph: string; label: keyof typeof T }> = [
  { id: 'enter', glyph: '⏎', label: 'keyEnter' },
  { id: 'tab', glyph: '⇥', label: 'keyTab' },
  { id: 'backspace', glyph: '⌫', label: 'keyBackspace' },
  { id: 'escape', glyph: 'Esc', label: 'keyEscape' },
  { id: 'space', glyph: '␣', label: 'keySpace' },
  { id: 'left', glyph: '←', label: 'keyLeft' },
  { id: 'up', glyph: '↑', label: 'keyUp' },
  { id: 'down', glyph: '↓', label: 'keyDown' },
  { id: 'right', glyph: '→', label: 'keyRight' },
];

/** 剛送出的手勢 → 狀態列上的一句話(讓測試人員確認系統認得的是什麼操作)。 */
function describeGesture(g: PlayGesture, lang: RLang): string {
  const s = (ms: number) => (ms / 1000).toFixed(1);
  switch (g.kind) {
    case 'tap': return tx(g.button === 'right' ? 'gRight' : 'gTap', lang);
    case 'doubletap': return tx('gDouble', lang);
    case 'hold': return tx('gHold', lang).replace('{s}', s(g.ms));
    case 'drag': return tx('gDrag', lang).replace('{s}', s(g.ms));
    case 'scroll': return tx('gScroll', lang).replace('{n}', `${g.notches > 0 ? '↓' : '↑'}${Math.abs(g.notches)}`);
    case 'key': return g.holdMs
      ? tx('gKeyHold', lang).replace('{k}', g.key).replace('{s}', s(g.holdMs))
      : tx('gKey', lang).replace('{k}', g.key);
  }
}
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);

/** DOM 操作的回執 → 一句結果(對到幾個、可不可見、讀到什麼)。 */
function describeDomAck(ack: TakeoverAck, lang: RLang): { ok: boolean; text: string } {
  const d = ack.dom;
  if (!d) return { ok: ack.status === 'applied', text: tx(ack.status === 'applied' ? 'kbSent' : 'domFail', lang) };
  if (d.status === 'pass') {
    const vis = tx(d.visible ? 'domVisible' : 'domHidden', lang);
    const read = d.actual !== undefined ? ` · ${tx('domRead', lang).replace('{x}', d.actual)}` : '';
    return { ok: true, text: `${tx('domOk', lang).replace('{v}', vis)}${read}` };
  }
  if (d.matched === 0) return { ok: false, text: tx('domNone', lang) };
  if (d.matched !== undefined && d.matched > 1) return { ok: false, text: tx('domMany', lang).replace('{n}', String(d.matched)) };
  return { ok: false, text: lang.startsWith('zh-Hant') && d.reason ? d.reason : tx('domFail', lang) };
}

/** 接管模式的圖示:一隻手(= 我自己來)。 */
function HandIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12" />
      <path d="M11 11.5V4.5a1.5 1.5 0 0 1 3 0V12" />
      <path d="M14 11.5v-1a1.5 1.5 0 0 1 3 0V16a5 5 0 0 1-5 5h-1a6 6 0 0 1-6-6v-2.5a1.5 1.5 0 0 1 3 0" />
    </svg>
  );
}

function KeyboardIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7.5 14h9" />
    </svg>
  );
}

function LockIcon({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d={open ? 'M8 11V8a4 4 0 0 1 7.5-2' : 'M8 11V8a4 4 0 0 1 8 0v3'} />
    </svg>
  );
}

function CrosshairIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="6" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

function PopoutIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

/** 開啟彈出播放視窗(可拖到第二個螢幕)。 */
export function openLivePopout(jobId: string, aspect = 9 / 20) {
  // 依目前畫面方向開對應形狀的視窗(橫向遊戲開橫的視窗);之後使用者可自行縮放。
  let w: number;
  let h: number;
  if (aspect > 1) {
    w = Math.min(1280, window.screen.availWidth - 40);
    h = Math.min(window.screen.availHeight - 40, Math.round(w / aspect) + 90);
  } else {
    h = Math.min(980, window.screen.availHeight - 40);
    w = Math.round((h - 90) * aspect) + 20;
  }
  window.open(`${window.location.pathname}#/live/${encodeURIComponent(jobId)}`, `pa-live-${jobId}`, `popup=yes,width=${w},height=${h}`);
}

/**
 * 即時畫面 + 精簡控制列(錄影狀態 / 新視窗)。
 * 即時畫面播 screenrecord 段落(無聲、延遲約 3–5 秒)。聲音不即時播放:分段錄音每次重開都會
 * 讓遊戲失去焦點而暫停,改成整場連續錄影(含聲音),測試結束後在任務頁回放。
 */
export function LiveScreen({
  jobId,
  isLive,
  fallbackUrl,
  alt,
  lang,
  audioState,
  popout = true,
  className,
  onAspect,
  point,
  onPoint,
  onSendPoint,
  takeover,
  onTakeover,
  onTakeoverGesture,
  onTakeoverAction,
  liveVideo = true,
  domTools = false,
}: {
  /** 接管時顯示「依選擇器操作(DOM)」(只有網頁測試)。 */
  domTools?: boolean;
  jobId: string;
  isLive: boolean;
  /** 執行中是否改播影片分段(見 LivePlayer.liveVideo;Web 傳 false,維持低延遲的即時幀)。 */
  liveVideo?: boolean;
  fallbackUrl?: string | null;
  alt: string;
  lang: RLang;
  /** audio-levels 的 state:'recording' | 'on' | 'unavailable' | 'none' … */
  audioState?: string;
  popout?: boolean;
  className?: string;
  /** 畫面比例(寬/高)變化(彈出視窗據此決定形狀)。 */
  onAspect?: (aspect: number) => void;
  /** 目前選取的畫面位置(由外層保管,聊天室可附加說明一起送)。 */
  point?: PickPoint | null;
  onPoint?: (p: PickPoint | null) => void;
  /** 「直接點這裡」:只送位置,runner 直接在裝置上執行(不經 AI)。 */
  onSendPoint?: (p: PickPoint) => Promise<void>;
  /** 接管模式開著嗎(AI 暫停,由測試人員自己操作)。 */
  takeover?: boolean;
  /** 切換接管模式。 */
  onTakeover?: (enabled: boolean) => Promise<void>;
  /** 接管中的手勢:點了就直接送出執行(不用再按送出)。 */
  onTakeoverGesture?: (p: PickPoint) => Promise<void>;
  /** 接管中的鍵盤操作(打字 / 按鍵);有給才顯示打字列。 */
  onTakeoverAction?: (a: TakeoverInput) => Promise<void>;
}) {
  const [ps, setPs] = useState<LivePlayerState>({ playing: false });
  const [aspect, setAspect] = useState(9 / 20);
  const [sending, setSending] = useState(false);
  const [sentAt, setSentAt] = useState(0);
  const [sentDrag, setSentDrag] = useState(false);
  const [pickMode, setPickMode] = useState(false);
  const handleAspect = (a: number) => { setAspect(a); onAspect?.(a); };
  const open = () => openLivePopout(jobId, aspect);
  const delay = ps.delaySec !== undefined ? Math.max(1, Math.round(ps.delaySec)) : undefined;
  // 接管中:整個畫面一直可操作,點了就直接執行(不需要先開「指定點擊」、也不用按送出)。
  // 非接管:「指定點擊」要使用者主動開啟;平常觀看不顯示藍框,點畫面仍是開新視窗。
  const takeoverOn = !!takeover;
  const pickable = isLive && (takeoverOn ? !!onTakeoverGesture : (!!onPoint && pickMode));
  const [tkBusy, setTkBusy] = useState(0);   // 飛行中的手勢數(連續點擊不互相阻擋)
  const [tkErr, setTkErr] = useState(false);
  const [tkToggling, setTkToggling] = useState(false);

  // 接管中的手勢:立刻送出。刻意不因為「上一個還沒回」就擋住下一個 ——
  // 手動操作常是連續快點,擋住會讓人以為沒反應;每筆各自有 id,runner 依序執行。
  async function runTakeoverGesture(p: PickPoint) {
    if (!onTakeoverGesture) return;
    setTkErr(false);
    setTkBusy((n) => n + 1);
    try { await onTakeoverGesture(p); } catch { setTkErr(true); } finally { setTkBusy((n) => Math.max(0, n - 1)); }
  }

  // 打字列:在框裡打好一段字再送(不是逐鍵轉送 —— 每個鍵都走一趟 S3 + 輪詢,逐鍵會又慢又亂序)。
  const [kbText, setKbText] = useState('');
  const [kbSecret, setKbSecret] = useState(false);
  const [kbEnter, setKbEnter] = useState(false);
  const [kbSentAt, setKbSentAt] = useState(0);
  const showKeyboard = isLive && takeoverOn && !!onTakeoverAction;

  async function runTakeoverAction(a: TakeoverInput) {
    if (!onTakeoverAction) return false;
    setTkErr(false);
    setTkBusy((n) => n + 1);
    try { await onTakeoverAction(a); return true; } catch { setTkErr(true); return false; } finally { setTkBusy((n) => Math.max(0, n - 1)); }
  }
  // 直接玩:畫面上辨識好的手勢(雙擊、長按、右鍵、拖曳軌跡、滾輪、鍵盤)。狀態列顯示「剛送了什麼」。
  const [lastGesture, setLastGesture] = useState<{ text: string; at: number } | null>(null);
  const playOn = isLive && takeoverOn && !!onTakeoverAction;
  function runPlay(g: PlayGesture) {
    setLastGesture({ text: describeGesture(g, lang), at: Date.now() });
    void runTakeoverAction(g);
  }
  useEffect(() => {
    if (!lastGesture) return;
    const t = setTimeout(() => setLastGesture(null), 2500);
    return () => clearTimeout(t);
  }, [lastGesture]);
  async function sendText() {
    const text = kbText;
    if (!text) return;
    // 先清掉輸入框(密碼不留在畫面上);送失敗才放回去讓使用者重送。
    setKbText('');
    const ok = await runTakeoverAction({ kind: 'type', text, ...(kbSecret ? { secret: true } : {}) });
    if (!ok) { setKbText(text); return; }
    // 依序送:runner 依 id 順序執行,所以等打字那筆送出後才送 Enter。
    if (kbEnter) await runTakeoverAction({ kind: 'key', key: 'enter' });
    setKbSentAt(Date.now());
  }
  async function sendKey(key: string) {
    if (await runTakeoverAction({ kind: 'key', key })) setKbSentAt(Date.now());
  }
  useEffect(() => {
    if (!kbSentAt) return;
    const t = setTimeout(() => setKbSentAt(0), 1800);
    return () => clearTimeout(t);
  }, [kbSentAt]);
  // 離開接管就清掉還沒送的字(尤其是密碼)。
  useEffect(() => { if (!showKeyboard) setKbText(''); }, [showKeyboard]);

  // 依選擇器操作 DOM(網頁):送出後輪詢回執,顯示「對到幾個 / 讀到什麼」。
  const showDom = showKeyboard && domTools;
  const [domSel, setDomSel] = useState('');
  const [domAct, setDomAct] = useState<'click' | 'type' | 'check'>('click');
  const [domText, setDomText] = useState('');
  const [domBusy, setDomBusy] = useState(false);
  const [domResult, setDomResult] = useState<{ ok: boolean; text: string } | null>(null);
  async function sendDom() {
    const selector = domSel.trim();
    if (!selector || domBusy || (domAct === 'type' && !domText)) return;
    setDomBusy(true);
    setDomResult(null);
    setTkErr(false);
    try {
      const sent = await sendTakeoverAction(jobId, {
        kind: 'dom', domAction: domAct, selector,
        ...(domAct === 'type' ? { text: domText, ...(kbSecret ? { secret: true } : {}) } : {}),
      });
      if (domAct === 'type' && kbSecret) setDomText('');
      let ack: TakeoverAck | null = null;
      for (let i = 0; i < 24 && !ack; i++) {
        await new Promise((r) => setTimeout(r, 500));
        ack = await getTakeoverAck(jobId, sent.id).catch(() => null);
      }
      setDomResult(ack ? describeDomAck(ack, lang) : { ok: false, text: tx('domNoAck', lang) });
    } catch (e) {
      setDomResult({ ok: false, text: e instanceof Error && e.message ? e.message : tx('takeoverFail', lang) });
    } finally {
      setDomBusy(false);
    }
  }

  async function toggleTakeover() {
    if (!onTakeover || tkToggling) return;
    setTkToggling(true);
    try {
      await onTakeover(!takeoverOn);
      if (!takeoverOn) { setPickMode(false); onPoint?.(null); } // 進接管就關掉「指定點擊」,避免兩套操作混在一起
    } catch { setTkErr(true); } finally { setTkToggling(false); }
  }

  async function sendPoint() {
    if (!point || !onSendPoint || sending) return;
    setSending(true);
    try {
      await onSendPoint(point);
      setSentDrag(!!point.to);
      onPoint?.(null);
      setPickMode(false);
      setSentAt(Date.now());
    } finally {
      setSending(false);
    }
  }
  useEffect(() => {
    if (!sentAt) return;
    const t = setTimeout(() => setSentAt(0), 2500);
    return () => clearTimeout(t);
  }, [sentAt]);
  useEffect(() => {
    if (isLive) return;
    setPickMode(false);
    onPoint?.(null);
  }, [isLive, onPoint]);
  // Esc 取消選取。
  useEffect(() => {
    if (!point || !onPoint) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onPoint(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [point, onPoint]);

  const player = (
    <LivePlayer
      jobId={jobId}
      isLive={isLive}
      source="live"
      muted
      liveVideo={liveVideo}
      fallbackUrl={fallbackUrl ?? null}
      alt={alt}
      onState={setPs}
      onAspect={handleAspect}
      {...(playOn
        ? { onPlay: runPlay, playLabel: tx('playLabel', lang), marker: null }
        : pickable
        ? {
            // 接管中直接執行;非接管維持「先選位置、再按送出」(那時可以附一句文字說明給 AI)。
            onPick: (p: PickPoint) => { if (takeoverOn) void runTakeoverGesture(p); else onPoint!(p); },
            marker: takeoverOn ? null : (point ?? null),
          }
        : {})}
    />
  );

  return (
    <div className={`livescreen ${className ?? ''}`}>
      <div className="livescreen__stage">
        {pickable || playOn || !popout ? player : (
          <button type="button" className="livescreen__click" onClick={open} title={tx('popout', lang)} aria-label={tx('popout', lang)}>
            {player}
          </button>
        )}
        {takeoverOn && <span className="livescreen__hint">{tx('takeoverHint', lang)}</span>}
        {!takeoverOn && pickable && !point && !sentAt && <span className="livescreen__hint">{tx('pickHint', lang)}</span>}
        {sentAt > 0 && <span className="livescreen__note is-ok" role="status">{tx(sentDrag ? 'dragSent' : 'pointSent', lang)}</span>}
        {!takeoverOn && pickable && point && (
          <div className="livescreen__pick" role="group" aria-label={tx(point.to ? 'dragTitle' : 'pickTitle', lang)}>
            <span className="livescreen__pick-pos">
              {point.to ? '↗' : <InfoIcon name="pin" size={13} />} {formatPick(point)}
              {point.to && point.ms ? ` · ${tx('dragTime', lang).replace('{s}', (point.ms / 1000).toFixed(1))}` : ''}
            </span>
            {onSendPoint && (
              <button type="button" className="livescreen__pick-go" onClick={() => void sendPoint()} disabled={sending}>
                {sending ? tx('sending', lang) : tx(point.to ? 'dragHere' : 'tapHere', lang)}
              </button>
            )}
            <button type="button" className="livescreen__pick-x" onClick={() => onPoint?.(null)} aria-label={tx('cancel', lang)}>✕</button>
          </div>
        )}
      </div>

      {showKeyboard && (
        <div className="livescreen__kb">
          <form
            className="livescreen__kb-row"
            onSubmit={(e) => { e.preventDefault(); void sendText(); }}
          >
            <span className="livescreen__kb-ico"><KeyboardIcon /></span>
            <input
              className="livescreen__kb-input"
              type={kbSecret ? 'password' : 'text'}
              value={kbText}
              onChange={(e) => setKbText(e.target.value)}
              placeholder={tx(kbSecret ? 'kbPlaceholderSecret' : 'kbPlaceholder', lang)}
              aria-label={tx('kbLabel', lang)}
              maxLength={500}
              autoComplete={kbSecret ? 'new-password' : 'off'}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <button
              type="button"
              className={`livescreen__kb-toggle ${kbSecret ? 'is-on' : ''}`}
              onClick={() => setKbSecret((v) => !v)}
              aria-pressed={kbSecret}
              title={tx('kbSecretHint', lang)}
            >
              <LockIcon open={!kbSecret} /> {tx('kbSecret', lang)}
            </button>
            <label className="livescreen__kb-check">
              <input type="checkbox" checked={kbEnter} onChange={(e) => setKbEnter(e.target.checked)} />
              {tx('kbEnter', lang)}
            </label>
            <button type="submit" className="livescreen__kb-send" disabled={!kbText}>
              {tx('kbSend', lang)}
            </button>
          </form>
          <div className="livescreen__kb-keys" role="group" aria-label={tx('kbKeys', lang)}>
            {QUICK_KEYS.map((k) => (
              <button
                key={k.id}
                type="button"
                className="livescreen__kb-key"
                onClick={() => void sendKey(k.id)}
                title={tx(k.label, lang)}
                aria-label={tx(k.label, lang)}
              >
                {k.glyph}
              </button>
            ))}
            {kbSentAt > 0 && <span className="livescreen__kb-sent" role="status">✓ {tx('kbSent', lang)}</span>}
          </div>
          {showDom && (
            <form
              className="livescreen__kb-row"
              onSubmit={(e) => { e.preventDefault(); void sendDom(); }}
              title={tx('domHint', lang)}
              aria-label={tx('domTitle', lang)}
            >
              <span className="livescreen__kb-ico" aria-hidden="true">{'</>'}</span>
              <select className="livescreen__kb-toggle" value={domAct} onChange={(e) => setDomAct(e.target.value as 'click' | 'type' | 'check')} aria-label={tx('domTitle', lang)}>
                <option value="click">{tx('domClick', lang)}</option>
                <option value="type">{tx('domType', lang)}</option>
                <option value="check">{tx('domCheck', lang)}</option>
              </select>
              <input
                className="livescreen__kb-input"
                value={domSel}
                onChange={(e) => setDomSel(e.target.value)}
                placeholder={tx('domSelector', lang)}
                aria-label={tx('domSelector', lang)}
                maxLength={300}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
              {domAct === 'type' && (
                <input
                  className="livescreen__kb-input"
                  type={kbSecret ? 'password' : 'text'}
                  value={domText}
                  onChange={(e) => setDomText(e.target.value)}
                  placeholder={tx(kbSecret ? 'kbPlaceholderSecret' : 'domText', lang)}
                  aria-label={tx('domText', lang)}
                  maxLength={300}
                  autoComplete={kbSecret ? 'new-password' : 'off'}
                  spellCheck={false}
                />
              )}
              <button type="submit" className="livescreen__kb-send" disabled={domBusy || !domSel.trim() || (domAct === 'type' && !domText)}>
                {domBusy ? tx('domWaiting', lang) : tx('domRun', lang)}
              </button>
              {domResult && (
                <span className={`livescreen__note ${domResult.ok ? 'is-ok' : 'is-bad'}`} role="status" style={{ position: 'static' }}>
                  {domResult.ok ? '✓' : '✗'} {domResult.text}
                </span>
              )}
            </form>
          )}
        </div>
      )}

      {isLive && (
        <div className="livescreen__bar">
          <span className={`livescreen__mode ${ps.playing ? 'is-live' : ''}`}>
            {ps.playing ? `${tx('realtime', lang)}${delay ? ` · ~${delay}s` : ''}` : tx('frames', lang)}
          </span>
          {takeoverOn && (
            <span className="livescreen__takeover" role="status">
              {tx('takeoverOn', lang)}{tkBusy > 0 ? ` · ${tx('takeoverBusy', lang)}` : ''}
            </span>
          )}
          {takeoverOn && lastGesture && (
            <span className="livescreen__gesture" role="status" aria-live="polite">{lastGesture.text}</span>
          )}
          {tkErr && <span className="livescreen__note is-bad" role="alert">{tx('takeoverFail', lang)}</span>}
          <span className="livescreen__spacer" />
          {onTakeover && (
            <button
              type="button"
              className={`livescreen__btn ${takeoverOn ? 'is-on' : ''}`}
              onClick={() => void toggleTakeover()}
              disabled={tkToggling}
              aria-pressed={takeoverOn}
              title={tx('takeover', lang)}
              aria-label={tx('takeover', lang)}
            >
              <HandIcon />
            </button>
          )}
          {/* 接管中不顯示「指定點擊」:兩套操作邏輯混在一起會讓人不知道點了會發生什麼事。 */}
          {onPoint && !takeoverOn && (
            <button
              type="button"
              className={`livescreen__btn ${pickMode ? 'is-on' : ''}`}
              onClick={() => {
                const next = !pickMode;
                setPickMode(next);
                if (!next) onPoint(null);
              }}
              aria-pressed={pickMode}
              title={tx('pickMode', lang)}
              aria-label={tx('pickMode', lang)}
            >
              <CrosshairIcon />
            </button>
          )}
          {audioState === 'recording' && (
            <span className="livescreen__rec" title={tx('recordingHint', lang)}>{tx('recording', lang)}</span>
          )}
          {audioState === 'unavailable' && <span className="livescreen__rec is-off">{tx('noAudio', lang)}</span>}
          {popout && (
            <button type="button" className="livescreen__btn" onClick={open} title={tx('popout', lang)} aria-label={tx('popout', lang)}>
              <PopoutIcon />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
