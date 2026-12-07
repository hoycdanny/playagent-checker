import { useEffect, useRef } from 'react';
import { apiGet } from '../../api/client.ts';
import { useQuery } from '../../api/useQuery.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang, type RLang } from '../report/reportText.ts';
import './WindowsHostPicker.css';

/**
 * Windows 測試的「執行主機」選擇(送出任務表單)。
 *
 * 兩種主機:
 *  - GameLift Streams:開機快、價格固定,但主機磁碟固定(可用約 12 GB),啟動器型遊戲放不下。
 *  - EC2 GPU 主機:磁碟(60~500 GB)與 GPU 等級可選,適合裝好後還要再下載本體的遊戲。
 * 選項、單價與建議值都來自 GET /windows-ec2/options(後端依安裝檔大小與上次實際用量算)。
 */
export type WindowsHost = 'gamelift' | 'ec2';
export type Ec2Tier = 'entry' | 'standard' | 'high';
export interface WindowsHostValue { host: WindowsHost; tier: Ec2Tier; diskGb: number }
export const WINDOWS_HOST_DEFAULT: WindowsHostValue = { host: 'gamelift', tier: 'standard', diskGb: 100 };

interface Options {
  available: boolean;
  tiers: Array<{ id: Ec2Tier; gpu: string; vcpu: number; ramGb: number; instanceTypes: string[]; hostUsdPerHour: number }>;
  disk: { min: number; max: number; default: number; systemGb: number; usdPerGbMonth: number };
  recommend: { tier: Ec2Tier; diskGb: number; reason: 'last' | 'launcher' | 'size' | 'default' | 'full'; host?: WindowsHost };
  installer: { bytes: number; name: string | null } | null;
  last: { usedGb?: number; full?: boolean; hostKind?: string } | null;
  gamelift: { usableGb: number; usdPerHour: number | null };
}

const T = {
  title: ['執行主機', 'Host', '运行主机', '実行ホスト', '실행 호스트'],
  glsName: ['GameLift Streams(快速)', 'GameLift Streams (quick)', 'GameLift Streams(快速)', 'GameLift Streams(高速)', 'GameLift Streams(빠름)'],
  glsDesc: [
    '開機約 5~15 分鐘。主機磁碟固定,可用約 {gb} GB。適合安裝後不需要再下載大量資料的遊戲。',
    'Starts in about 5–15 minutes. Fixed disk with about {gb} GB free. Best for games that do not download much after installing.',
    '开机约 5~15 分钟。主机磁盘固定,可用约 {gb} GB。适合安装后不需要再下载大量数据的游戏。',
    '起動まで約 5〜15 分。ディスクは固定で空きは約 {gb} GB。インストール後に大量のダウンロードがないゲーム向け。',
    '시작까지 약 5~15분. 디스크는 고정이며 여유 공간은 약 {gb}GB. 설치 후 대량 다운로드가 없는 게임에 적합.',
  ],
  ec2Name: ['EC2 GPU 主機(可調磁碟與 GPU)', 'EC2 GPU host (adjustable disk & GPU)', 'EC2 GPU 主机(可调磁盘与 GPU)', 'EC2 GPU ホスト(ディスクと GPU を調整可)', 'EC2 GPU 호스트(디스크·GPU 조정 가능)'],
  ec2Desc: [
    '每次測試開一台專用的 Windows GPU 主機,磁碟 {min}~{max} GB、GPU 等級可選,跑完自動刪除。適合啟動器型(裝好後還要下載本體)或大型遊戲。開機約 5~10 分鐘。',
    'A dedicated Windows GPU machine per test with {min}–{max} GB disk and a choice of GPU, deleted afterwards. Best for launcher-type games (they download the game after installing) or large games. Starts in about 5–10 minutes.',
    '每次测试开一台专用的 Windows GPU 主机,磁盘 {min}~{max} GB、GPU 等级可选,跑完自动删除。适合启动器型(装好后还要下载本体)或大型游戏。开机约 5~10 分钟。',
    'テストごとに専用の Windows GPU マシンを起動(ディスク {min}〜{max} GB、GPU を選択可、終了後に自動削除)。ランチャー型(インストール後に本体をダウンロード)や大型ゲーム向け。起動まで約 5〜10 分。',
    '테스트마다 전용 Windows GPU 머신을 띄웁니다(디스크 {min}~{max}GB, GPU 선택 가능, 끝나면 자동 삭제). 런처형(설치 후 본체 다운로드)이나 대형 게임에 적합. 시작까지 약 5~10분.',
  ],
  unavailable: ['尚未啟用:需要管理員先建立主機映像(worker/windows-host/ec2/build-ami.mjs)。', 'Not enabled yet: an admin must build the host image first (worker/windows-host/ec2/build-ami.mjs).', '尚未启用:需要管理员先建立主机镜像(worker/windows-host/ec2/build-ami.mjs)。', '未有効:管理者がホストイメージを作成する必要があります(worker/windows-host/ec2/build-ami.mjs)。', '아직 사용할 수 없음: 관리자가 먼저 호스트 이미지를 만들어야 합니다(worker/windows-host/ec2/build-ami.mjs).'],
  perHour: ['每小時約 US${n}', 'About US${n}/hour', '每小时约 US${n}', '1 時間あたり約 US${n}', '시간당 약 US${n}'],
  maxCost: ['最長 {h} 小時,最多約 US${n}', 'Up to {h} h, at most about US${n}', '最长 {h} 小时,最多约 US${n}', '最長 {h} 時間で最大約 US${n}', '최대 {h}시간, 최대 약 US${n}'],
  tier: ['GPU 等級', 'GPU tier', 'GPU 等级', 'GPU ランク', 'GPU 등급'],
  specs: ['顯示卡 {gpu}(顯示記憶體)· {cpu} vCPU · 系統記憶體 {ram} GB', 'GPU {gpu} (video memory) · {cpu} vCPU · {ram} GB RAM', '显卡 {gpu}(显存)· {cpu} vCPU · 系统内存 {ram} GB', 'GPU {gpu}(VRAM)· {cpu} vCPU · メモリ {ram} GB', 'GPU {gpu}(VRAM) · {cpu} vCPU · 메모리 {ram}GB'],
  t_entry: ['入門', 'Entry', '入门', 'エントリー', '입문'],
  t_standard: ['標準(建議)', 'Standard (recommended)', '标准(建议)', '標準(推奨)', '표준(권장)'],
  t_high: ['高階', 'High', '高阶', 'ハイエンド', '고급'],
  t_entry_hint: ['2D、休閒、網頁型遊戲', '2D, casual and browser-style games', '2D、休闲、网页型游戏', '2D・カジュアル・ブラウザ系', '2D·캐주얼·웹형 게임'],
  t_standard_hint: ['一般 3D 遊戲', 'Typical 3D games', '一般 3D 游戏', '一般的な 3D ゲーム', '일반 3D 게임'],
  t_high_hint: ['大型 3D、需要較多 CPU / 記憶體', 'Large 3D games needing more CPU / memory', '大型 3D、需要较多 CPU / 内存', '大型 3D・CPU / メモリを多く使う', '대형 3D·CPU / 메모리를 많이 사용'],
  disk: ['磁碟大小', 'Disk size', '磁盘大小', 'ディスク容量', '디스크 크기'],
  diskHint: ['可用空間約 {free} GB(系統與工具約佔 {sys} GB)。建議 {rec} GB。', 'About {free} GB free (system and tools use about {sys} GB). Recommended: {rec} GB.', '可用空间约 {free} GB(系统与工具约占 {sys} GB)。建议 {rec} GB。', '空き容量は約 {free} GB(システムとツールで約 {sys} GB)。推奨 {rec} GB。', '여유 공간 약 {free}GB(시스템·도구가 약 {sys}GB 사용). 권장 {rec}GB.'],
  useRec: ['套用建議', 'Use recommendation', '套用建议', '推奨を適用', '권장값 적용'],
  r_launcher: ['安裝檔只有 {size},多半是啟動器或線上安裝器,裝好後還會下載遊戲本體(常見數十 GB),GameLift 主機放不下。建議 EC2 主機、磁碟 {rec} GB。', 'The installer is only {size}; it is probably a launcher that downloads the game afterwards (often tens of GB), which will not fit on a GameLift host. Recommended: EC2 host with {rec} GB.', '安装档只有 {size},多半是启动器或在线安装器,装好后还会下载游戏本体(常见数十 GB),GameLift 主机放不下。建议 EC2 主机、磁盘 {rec} GB。', 'インストーラーは {size} しかなく、ランチャー型で後から本体(数十 GB が一般的)をダウンロードする可能性が高く、GameLift ホストには収まりません。EC2 ホスト・ディスク {rec} GB を推奨。', '설치 파일이 {size}뿐이라 런처형일 가능성이 높고, 설치 후 본체(보통 수십 GB)를 내려받아 GameLift 호스트에는 들어가지 않습니다. EC2 호스트·디스크 {rec}GB 권장.'],
  r_full: ['上一次測試時主機磁碟被塞滿了,實際需要的空間比可用的大。建議 EC2 主機、磁碟 {rec} GB 以上。', 'Last time the host disk filled up, so this game needs more space than was available. Recommended: EC2 host with at least {rec} GB.', '上一次测试时主机磁盘被塞满了,实际需要的空间比可用的大。建议 EC2 主机、磁盘 {rec} GB 以上。', '前回のテストでディスクが満杯になりました。必要な容量は空きより大きいです。EC2 ホスト・ディスク {rec} GB 以上を推奨。', '지난 테스트에서 디스크가 가득 찼습니다. 필요한 공간이 여유 공간보다 큽니다. EC2 호스트·디스크 {rec}GB 이상 권장.'],
  r_last: ['上一次實際用了約 {used} GB,建議磁碟 {rec} GB(含 30% 餘裕)。', 'Last run used about {used} GB; recommended disk {rec} GB (30% headroom).', '上一次实际用了约 {used} GB,建议磁盘 {rec} GB(含 30% 余裕)。', '前回の実使用量は約 {used} GB。推奨ディスク {rec} GB(30% の余裕込み)。', '지난 실행에서 약 {used}GB 사용, 권장 디스크 {rec}GB(30% 여유 포함).'],
  r_size: ['安裝檔 {size},安裝後約需 3 倍空間,建議磁碟 {rec} GB。', 'The installer is {size}; installing takes about 3× that, so {rec} GB is recommended.', '安装档 {size},安装后约需 3 倍空间,建议磁盘 {rec} GB。', 'インストーラー {size}、インストール後は約 3 倍必要なので {rec} GB を推奨。', '설치 파일 {size}, 설치 후 약 3배 공간이 필요해 {rec}GB 권장.'],
  r_default: ['還沒有這個遊戲的用量資料,先用 {rec} GB;跑完一次後系統會依實際用量建議。', 'No usage data for this game yet; {rec} GB to start. After one run the system recommends from actual usage.', '还没有这个游戏的用量数据,先用 {rec} GB;跑完一次后系统会依实际用量建议。', 'このゲームの使用量データはまだありません。まず {rec} GB で。1 回実行すると実使用量から推奨します。', '이 게임의 사용량 데이터가 아직 없어 {rec}GB로 시작합니다. 한 번 실행하면 실제 사용량을 기준으로 권장합니다.'],
  glsWarn: ['⚠ 依建議,這個遊戲在 GameLift 主機上很可能磁碟不足。', '⚠ Based on the recommendation, this game will probably run out of disk on a GameLift host.', '⚠ 依建议,这个游戏在 GameLift 主机上很可能磁盘不足。', '⚠ 推奨に基づくと、このゲームは GameLift ホストでディスク不足になる可能性が高いです。', '⚠ 권장 내용상 이 게임은 GameLift 호스트에서 디스크가 부족할 가능성이 높습니다.'],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);

function fmtSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

export default function WindowsHostPicker({ appId, value, onChange, maxHours }: {
  appId: string;
  value: WindowsHostValue;
  onChange: (v: WindowsHostValue) => void;
  maxHours: number;
}) {
  const { locale } = useI18n();
  const lang = reportLang(locale);
  const q = useQuery<Options>(`win-ec2-options:${appId}`, () => apiGet<Options>(`/windows-ec2/options?app=${encodeURIComponent(appId)}`));
  const o = q.data;
  // 第一次拿到建議時套用一次(之後尊重使用者的選擇)。
  const applied = useRef<string>('');
  // 舊版 API 沒有這個端點(或回了別的形狀):不顯示選擇器,照預設走 GameLift,不要整個表單壞掉。
  const valid = !!o && !!o.recommend && Array.isArray(o.tiers) && o.tiers.length > 0 && !!o.disk && !!o.gamelift;
  useEffect(() => {
    if (!o || !valid || applied.current === appId) return;
    applied.current = appId;
    const wantEc2 = o.available && (o.recommend.host === 'ec2' || o.recommend.reason === 'launcher' || o.recommend.reason === 'full');
    onChange({ host: wantEc2 ? 'ec2' : value.host === 'ec2' && !o.available ? 'gamelift' : value.host, tier: o.recommend.tier, diskGb: o.recommend.diskGb });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o, valid, appId]);

  if (!o || !valid) return null;
  const rec = o.recommend;
  const size = o.installer ? fmtSize(o.installer.bytes) : '';
  const recText = (() => {
    const base = rec.reason === 'launcher' ? tx('r_launcher', lang) : rec.reason === 'full' ? tx('r_full', lang) : rec.reason === 'last' ? tx('r_last', lang) : rec.reason === 'size' ? tx('r_size', lang) : tx('r_default', lang);
    return base.replace('{size}', size).replace('{rec}', String(rec.diskGb)).replace('{used}', String(o.last?.usedGb ?? ''));
  })();
  const glsRisky = rec.reason === 'launcher' || rec.reason === 'full' || rec.diskGb - o.disk.systemGb > o.gamelift.usableGb;
  const tier = o.tiers.find((t) => t.id === value.tier) ?? o.tiers[1]!;
  const perHour = tier.hostUsdPerHour + (value.diskGb * o.disk.usdPerGbMonth) / 730;
  const money = (n: number) => n.toFixed(n < 10 ? 2 : 0);

  return (
    <div className="whp" role="radiogroup" aria-label={tx('title', lang)}>
      <span className="tasks__label">{tx('title', lang)}</span>
      <p className="whp__rec" role="note">{recText}</p>
      <div className="whp__cards">
        <label className={`whp__card${value.host === 'gamelift' ? ' is-on' : ''}`}>
          <input type="radio" name="whp-host" checked={value.host === 'gamelift'} onChange={() => onChange({ ...value, host: 'gamelift' })} />
          <span className="whp__name">{tx('glsName', lang)}</span>
          <span className="whp__desc">{tx('glsDesc', lang).replace('{gb}', String(o.gamelift.usableGb))}</span>
          {o.gamelift.usdPerHour !== null && <span className="whp__price">{tx('perHour', lang).replace('{n}', money(o.gamelift.usdPerHour))}</span>}
          {glsRisky && value.host === 'gamelift' && <span className="whp__warn">{tx('glsWarn', lang)}</span>}
        </label>
        <label className={`whp__card${value.host === 'ec2' ? ' is-on' : ''}${o.available ? '' : ' is-off'}`}>
          <input type="radio" name="whp-host" disabled={!o.available} checked={value.host === 'ec2'} onChange={() => onChange({ ...value, host: 'ec2' })} />
          <span className="whp__name">{tx('ec2Name', lang)}</span>
          <span className="whp__desc">{tx('ec2Desc', lang).replace('{min}', String(o.disk.min)).replace('{max}', String(o.disk.max))}</span>
          {!o.available && <span className="whp__warn">{tx('unavailable', lang)}</span>}
        </label>
      </div>

      {value.host === 'ec2' && o.available && (
        <div className="whp__ec2">
          <span className="tasks__label">{tx('tier', lang)}</span>
          <div className="whp__tiers">
            {o.tiers.map((t) => (
              <label key={t.id} className={`whp__tier${value.tier === t.id ? ' is-on' : ''}`}>
                <input type="radio" name="whp-tier" checked={value.tier === t.id} onChange={() => onChange({ ...value, tier: t.id })} />
                <span className="whp__name">{tx(`t_${t.id}`, lang)}</span>
                <span className="whp__desc">{tx('specs', lang).replace('{gpu}', t.gpu.replace(' · ', ' ')).replace('{cpu}', String(t.vcpu)).replace('{ram}', String(t.ramGb))}</span>
                <span className="whp__desc">{tx(`t_${t.id}_hint`, lang)}</span>
                <span className="whp__price">{tx('perHour', lang).replace('{n}', money(t.hostUsdPerHour))}</span>
              </label>
            ))}
          </div>
          <label className="whp__disk">
            <span className="tasks__label">{tx('disk', lang)}</span>
            <span className="whp__disk-row">
              <input
                type="range"
                min={o.disk.min}
                max={o.disk.max}
                step={10}
                value={value.diskGb}
                onChange={(e) => onChange({ ...value, diskGb: Number(e.target.value) })}
                aria-label={tx('disk', lang)}
              />
              <input
                type="number"
                min={o.disk.min}
                max={o.disk.max}
                step={10}
                value={value.diskGb}
                onChange={(e) => onChange({ ...value, diskGb: Math.max(o.disk.min, Math.min(o.disk.max, Number(e.target.value) || o.disk.min)) })}
              />
              <span>GB</span>
              {value.diskGb !== rec.diskGb && (
                <button type="button" className="whp__link" onClick={() => onChange({ ...value, diskGb: rec.diskGb })}>{tx('useRec', lang)}</button>
              )}
            </span>
            <span className="tasks__field-hint">
              {tx('diskHint', lang).replace('{free}', String(Math.max(0, value.diskGb - o.disk.systemGb))).replace('{sys}', String(o.disk.systemGb)).replace('{rec}', String(rec.diskGb))}
            </span>
          </label>
          <p className="whp__total">
            <strong>{tx('perHour', lang).replace('{n}', money(perHour))}</strong>
            {' · '}
            {tx('maxCost', lang).replace('{h}', String(maxHours)).replace('{n}', money(perHour * maxHours))}
          </p>
        </div>
      )}
    </div>
  );
}
