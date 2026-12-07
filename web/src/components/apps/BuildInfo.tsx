import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiGet } from '../../api/client.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { pick5 } from '../../i18n/locale5.ts';
import { reportLang, type RLang } from '../report/reportText.ts';

/**
 * 一個版本的「安裝檔資訊」(GET /apps/{id}/builds/{artifactId}/info)。
 *
 * - 安裝檔本身:檔名、大小、產品名稱 / 公司 / 版本(exe 的版本資源)、安裝程式類型、32/64 位元、數位簽章;
 *   zip 則列出檔案數、解開後大小與裡面的 exe。
 * - 測試主機上次實際怎麼裝:用了哪種靜默安裝、最後開的是哪個 exe(主機寫的 host-info.json)。
 * 第一次展開才讀(要讀 S3 上的安裝檔標頭,約 1~2 秒;之後有快取)。
 */

export interface PeStrings {
  productName?: string;
  fileDescription?: string;
  companyName?: string;
  fileVersion?: string;
  productVersion?: string;
  originalFilename?: string;
  internalName?: string;
  legalCopyright?: string;
}
export interface BuildInfoData {
  inspect: {
    file: { name: string; bytes: number; kind: 'exe' | 'zip'; modifiedAt?: string };
    pe?: { machine?: string; builtAt?: string; signed: boolean; fileVersion?: string; productVersion?: string; strings?: PeStrings };
    installer?: string;
    zip?: { entries: number; totalBytes?: number; exes: Array<{ path: string; bytes: number }> };
    error?: string;
  } | null;
  host: {
    jobId?: string;
    at?: string;
    installerKind?: string;
    method?: string;
    interactive?: boolean;
    gameExe?: string;
    gameArgs?: string;
    exeCount?: number;
    exes?: Array<{ path: string; bytes: number; version?: string; product?: string }>;
  } | null;
}

const T = {
  loading: ['讀取安裝檔資訊中…', 'Reading installer details…', '读取安装档信息中…', 'インストーラー情報を読み込み中…', '설치 파일 정보를 읽는 중…'],
  failed: ['讀不到安裝檔資訊', 'Could not read installer details', '读不到安装档信息', 'インストーラー情報を読み込めません', '설치 파일 정보를 읽을 수 없습니다'],
  noFile: ['這個版本找不到安裝檔', 'No installer file found for this build', '这个版本找不到安装档', 'このバージョンのインストーラーが見つかりません', '이 버전의 설치 파일을 찾을 수 없습니다'],
  secFile: ['安裝檔', 'Installer file', '安装档', 'インストーラー', '설치 파일'],
  secHost: ['上次測試時主機怎麼裝', 'How the test host installed it last time', '上次测试时主机怎么装', '前回のテストでのインストール方法', '지난 테스트에서 호스트가 설치한 방법'],
  hostNone: ['還沒有在測試主機上安裝過(跑過一次測試後會顯示用了哪種安裝方式、開的是哪個 exe)。', 'Not installed on a test host yet. After one run this shows the install method and which exe was launched.', '还没有在测试主机上安装过(跑过一次测试后会显示用了哪种安装方式、开的是哪个 exe)。', 'まだテストホストにインストールされていません(1 回実行すると、インストール方法と起動した exe が表示されます)。', '아직 테스트 호스트에 설치된 적이 없습니다(한 번 실행하면 설치 방법과 실행한 exe가 표시됩니다).'],
  name: ['檔名', 'File', '文件名', 'ファイル', '파일'],
  size: ['大小', 'Size', '大小', 'サイズ', '크기'],
  product: ['產品名稱', 'Product', '产品名称', '製品名', '제품명'],
  desc: ['檔案描述', 'Description', '文件描述', '説明', '설명'],
  company: ['公司', 'Company', '公司', '会社', '회사'],
  fileVer: ['檔案版本', 'File version', '文件版本', 'ファイルバージョン', '파일 버전'],
  prodVer: ['產品版本', 'Product version', '产品版本', '製品バージョン', '제품 버전'],
  orig: ['原始檔名', 'Original name', '原始文件名', '元のファイル名', '원래 파일명'],
  copyright: ['版權', 'Copyright', '版权', '著作権', '저작권'],
  installer: ['安裝程式類型', 'Installer type', '安装程序类型', 'インストーラー種別', '설치 프로그램 유형'],
  arch: ['架構', 'Architecture', '架构', 'アーキテクチャ', '아키텍처'],
  signed: ['數位簽章', 'Digital signature', '数字签名', 'デジタル署名', '디지털 서명'],
  yes: ['有', 'Yes', '有', 'あり', '있음'],
  no: ['沒有', 'No', '没有', 'なし', '없음'],
  stamp: ['PE 時間戳', 'PE timestamp', 'PE 时间戳', 'PE タイムスタンプ', 'PE 타임스탬프'],
  stampHint: ['執行檔標頭記的建置時間;安裝程式的這個時間常是安裝程式本身的,不一定是遊戲版本的時間', 'Build time recorded in the exe header; for installers it is often the installer engine’s own time, not the game’s', '执行档标头记的构建时间;安装程序的这个时间常是安装程序本身的,不一定是游戏版本的时间', 'exe ヘッダーのビルド時刻。インストーラーの場合はインストーラー本体の時刻であることが多い', 'exe 헤더의 빌드 시각. 설치 프로그램은 설치 엔진 자체 시각인 경우가 많음'],
  zipFiles: ['壓縮檔內容', 'Archive contents', '压缩档内容', 'アーカイブの内容', '압축 파일 내용'],
  zipSummary: ['{n} 個檔案,解開後約 {s}', '{n} files, about {s} unpacked', '{n} 个文件,解开后约 {s}', '{n} ファイル、展開後約 {s}', '{n}개 파일, 압축 해제 후 약 {s}'],
  exesIn: ['裡面的 exe', 'Executables inside', '里面的 exe', '含まれる exe', '포함된 exe'],
  method: ['安裝方式', 'Install method', '安装方式', 'インストール方法', '설치 방법'],
  launched: ['啟動的執行檔', 'Launched exe', '启动的执行档', '起動した exe', '실행한 exe'],
  args: ['啟動參數', 'Launch arguments', '启动参数', '起動引数', '실행 인수'],
  installedExes: ['安裝出的 exe({n} 個,列出最大的)', 'Installed executables ({n}, largest first)', '安装出的 exe({n} 个,列出最大的)', 'インストールされた exe({n} 個、大きい順)', '설치된 exe({n}개, 큰 순)'],
  fromJob: ['來自任務', 'From task', '来自任务', 'タスク', '작업'],
  aiWizard: ['AI 操作安裝精靈(安裝檔不支援靜默安裝)', 'AI clicked through the setup wizard (no silent install)', 'AI 操作安装向导(安装档不支持静默安装)', 'AI がセットアップウィザードを操作(サイレントインストール非対応)', 'AI가 설치 마법사를 조작(무인 설치 미지원)'],
  zipMethod: ['免安裝壓縮檔,直接解開', 'Portable zip, extracted directly', '免安装压缩档,直接解开', 'ポータブル zip をそのまま展開', '포터블 zip, 바로 압축 해제'],
  useVersion: ['用「{v}」當版本標籤', 'Use “{v}” as the label', '用“{v}”当版本标签', '「{v}」をラベルにする', '"{v}"을(를) 라벨로 사용'],
  unknownKind: ['無法判斷(主機會依序試 NSIS / Inno / WiX 的靜默參數)', 'Unknown (the host tries NSIS / Inno / WiX silent flags in turn)', '无法判断(主机会依序试 NSIS / Inno / WiX 的静默参数)', '判別不可(ホストは NSIS / Inno / WiX のサイレント引数を順に試します)', '판별 불가(호스트가 NSIS / Inno / WiX 무인 옵션을 차례로 시도)'],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);

const KIND_NAME: Record<string, string> = {
  inno: 'Inno Setup', nsis: 'NSIS (Nullsoft)', installshield: 'InstallShield', wixburn: 'WiX Burn',
  squirrel: 'Squirrel', advinst: 'Advanced Installer', sevenzip: '7-Zip SFX', zip: 'ZIP',
};
const ARCH: Record<string, string> = { x86: '32-bit (x86)', x64: '64-bit (x64)', arm64: 'ARM64' };

export function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** 0.0.0.0 這種空版本不算。 */
const realVer = (v?: string) => (v && !/^0(\.0)*$/.test(v.trim()) ? v.trim() : undefined);

/** 安裝檔資訊裡最像「版本號」的字串(給「用這個當標籤」)。 */
export function suggestedLabel(d: BuildInfoData | null): string | undefined {
  const pe = d?.inspect?.pe;
  return realVer(pe?.strings?.productVersion) ?? realVer(pe?.strings?.fileVersion) ?? realVer(pe?.productVersion) ?? realVer(pe?.fileVersion);
}

export function BuildInfo({ appId, artifactId, label, onUseLabel }: {
  appId: string;
  artifactId: string;
  label: string;
  onUseLabel?: (v: string) => void;
}) {
  const { locale } = useI18n();
  const lang = reportLang(locale);
  const [data, setData] = useState<BuildInfoData | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr(false);
    apiGet<BuildInfoData>(`/apps/${encodeURIComponent(appId)}/builds/${encodeURIComponent(artifactId)}/info`)
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, [appId, artifactId]);

  if (err) return <p className="ws__muted" role="alert">{tx('failed', lang)}</p>;
  if (!data) return <p className="ws__muted" role="status">{tx('loading', lang)}</p>;
  const f = data.inspect;
  const pe = f?.pe;
  const s = pe?.strings ?? {};
  const h = data.host;
  const sug = suggestedLabel(data);
  const kindText = (k?: string) => (k && KIND_NAME[k]) || (k === 'unknown' || !k ? tx('unknownKind', lang) : k);
  const methodText = (m?: string) => (m === 'ai-wizard' ? tx('aiWizard', lang) : m === 'zip' ? tx('zipMethod', lang) : m || '—');
  const row = (k: keyof typeof T, v: string | undefined, mono = false) =>
    v ? (
      <div className="ws__binfo-row">
        <dt>{tx(k, lang)}</dt>
        <dd className={mono ? 'is-mono' : undefined}>{v}</dd>
      </div>
    ) : null;

  return (
    <div className="ws__binfo">
      {sug && onUseLabel && sug !== label && (
        <button type="button" className="ws__secondary ws__binfo-use" onClick={() => onUseLabel(sug)}>
          {tx('useVersion', lang).replace('{v}', sug)}
        </button>
      )}
      <section>
        <h4 className="ws__binfo-title">{tx('secFile', lang)}</h4>
        {!f ? (
          <p className="ws__muted">{tx('noFile', lang)}</p>
        ) : (
          <dl className="ws__binfo-grid">
            {row('size', fmtBytes(f.file.bytes))}
            {row('product', s.productName)}
            {row('desc', s.fileDescription && s.fileDescription !== s.productName ? s.fileDescription : undefined)}
            {row('company', s.companyName)}
            {row('prodVer', realVer(s.productVersion) ?? realVer(pe?.productVersion), true)}
            {row('fileVer', realVer(s.fileVersion) ?? realVer(pe?.fileVersion), true)}
            {row('orig', s.originalFilename, true)}
            {f.file.kind === 'exe' && row('installer', kindText(f.installer))}
            {row('arch', pe?.machine ? ARCH[pe.machine] ?? pe.machine : undefined)}
            {pe && row('signed', pe.signed ? tx('yes', lang) : tx('no', lang))}
            {pe?.builtAt && (
              <div className="ws__binfo-row" title={tx('stampHint', lang)}>
                <dt>{tx('stamp', lang)}</dt>
                <dd>{new Date(pe.builtAt).toLocaleString()}</dd>
              </div>
            )}
            {row('copyright', s.legalCopyright)}
            {f.zip && row('zipFiles', tx('zipSummary', lang).replace('{n}', String(f.zip.entries)).replace('{s}', fmtBytes(f.zip.totalBytes ?? 0)))}
            {f.zip && f.zip.exes.length > 0 && (
              <div className="ws__binfo-row ws__binfo-row--wide">
                <dt>{tx('exesIn', lang)}</dt>
                <dd><ul className="ws__binfo-list">{f.zip.exes.map((e) => <li key={e.path}><code>{e.path}</code> {fmtBytes(e.bytes)}</li>)}</ul></dd>
              </div>
            )}
            {f.error && row('failed', f.error)}
          </dl>
        )}
      </section>
      <section>
        <h4 className="ws__binfo-title">{tx('secHost', lang)}</h4>
        {!h ? (
          <p className="ws__muted">{tx('hostNone', lang)}</p>
        ) : (
          <dl className="ws__binfo-grid">
            {row('installer', h.installerKind === 'zip' ? 'ZIP' : kindText(h.installerKind))}
            {row('method', methodText(h.method))}
            {row('launched', h.gameExe, true)}
            {row('args', h.gameArgs, true)}
            {h.exes && h.exes.length > 0 && (
              <div className="ws__binfo-row ws__binfo-row--wide">
                <dt>{tx('installedExes', lang).replace('{n}', String(h.exeCount ?? h.exes.length))}</dt>
                <dd>
                  <ul className="ws__binfo-list">
                    {h.exes.map((e) => (
                      <li key={e.path}>
                        <code>{e.path}</code> {fmtBytes(e.bytes)}
                        {(e.product || realVer(e.version)) && <span className="ws__muted"> · {[e.product, realVer(e.version)].filter(Boolean).join(' ')}</span>}
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
            {h.jobId && (
              <div className="ws__binfo-row">
                <dt>{tx('fromJob', lang)}</dt>
                <dd><Link to={`/tasks/${encodeURIComponent(h.jobId)}`}>{h.jobId}</Link>{h.at ? ` · ${new Date(h.at).toLocaleString()}` : ''}</dd>
              </div>
            )}
          </dl>
        )}
      </section>
    </div>
  );
}
