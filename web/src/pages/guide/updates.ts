/**
 * 使用說明的「圖示導覽」與功能更新(五個語系)。guideContent() 會把這裡併進各語系的內容:
 *   - tour:六步快速上手(一個 icon + 一行字),頁面最上方
 *   - features:主要功能卡片(icon + 一行字)
 *   - runtimeOverrides:「執行環境怎麼選」裡跟現況不符的那幾格(依索引覆寫)
 *   - sectionOverrides:整段換掉的章節(依 id)
 *   - extraSections:新功能的詳細說明(插在「測試任務」之後)
 *   - troubleshootAppend:常見問題補充
 * 內容須忠實反映實際系統;改功能時記得同步改這裡。
 */
import type { Locale } from '../../i18n/messages.ts';
import type { GuideSection, GuideStep } from '../guideContent.ts';

export type GuideIcon =
  | 'gamepad' | 'script' | 'rocket' | 'eye' | 'chart' | 'package' | 'cloud' | 'hand'
  | 'play' | 'term' | 'route' | 'book' | 'coin' | 'user' | 'cpu' | 'phone';

export interface GuideCard {
  icon: GuideIcon;
  title: string;
  body: string;
}

export interface GuideUpdate {
  tourTitle: string;
  tourLead: string;
  tour: GuideCard[];
  featuresTitle: string;
  features: GuideCard[];
  detailsToggle: string;
  runtimeOverrides: Record<number, GuideStep>;
  /** 整段換掉(依 section id),例:裝置管理併入費用分析後的「執行中的資源」。 */
  sectionOverrides: Record<string, GuideSection>;
  extraSections: GuideSection[];
  troubleshootAppend: GuideStep[];
}

const zhHant: GuideUpdate = {
  tourTitle: '六步上手',
  tourLead: '第一次使用照這個順序走。',
  tour: [
    { icon: 'gamepad', title: '建立應用', body: '上傳安裝檔或填網址' },
    { icon: 'script', title: '寫測試案例', body: '白話描述,AI 草擬' },
    { icon: 'rocket', title: '送出任務', body: '選環境、起點、模型、預算' },
    { icon: 'eye', title: '看即時畫面', body: '隨時接管、直接點、跟 AI 說話' },
    { icon: 'chart', title: '看報告', body: '判定、錄影、費用明細' },
    { icon: 'package', title: '存成快照', body: '下次免安裝、免登入' },
  ],
  featuresTitle: '主要功能',
  features: [
    { icon: 'cloud', title: '五種執行環境', body: 'Web、Android 真機、Android 容器、iOS 真機、Windows PC' },
    { icon: 'hand', title: '手動接管', body: '在即時畫面上直接點、拖、打字,AI 暫停不搶' },
    { icon: 'package', title: '快照', body: '具名、可多份;選了就鎖定版本;可手動建立(先登入再存)' },
    { icon: 'play', title: '整場錄影與聲音', body: '真機與 Windows 有含聲音的錄影,點步驟直接跳過去' },
    { icon: 'term', title: '完整日誌', body: '裝置 log、Windows 主機與程序狀態、瀏覽器 console' },
    { icon: 'route', title: '記憶地圖', body: '跨任務累積畫面與路徑,越測越快' },
    { icon: 'book', title: '知識庫', body: '類型知識自動掛上;可上傳 PDF 讓 AI 檢索' },
    { icon: 'coin', title: '費用透明', body: '每一筆費用逐項列出,達預算自動停止' },
  ],
  detailsToggle: '展開詳細說明',
  runtimeOverrides: {
    0: { title: 'Web 瀏覽器', body: '雲端無頭 Chromium(Playwright)。給網頁遊戲或網站用,啟動最快、最便宜(約每小時 US$0.05)。支援狀態快照(cookie、localStorage、IndexedDB),可以從已登入的狀態開始。' },
    4: { title: 'Android 容器(Redroid)', body: '每個任務開一台 ARM 雲端主機跑 Android 容器(約每小時 US$0.17),可以跑 1~72 小時、也適合大量平行。支援快照(整份 /data:已安裝、已登入)。限制:有反模擬器檢查的遊戲會自己關閉,這類請改用真機;不支援雙指縮放。' },
    5: { title: 'Windows PC 遊戲(兩種主機可選)', body: '雲端 NVIDIA GPU 主機,需要管理員先做一次性設定才會出現。送出任務時在「執行主機」選:GameLift Streams(開機約 5~15 分鐘、價格固定,但磁碟固定只有約 12 GB 可用),或 EC2 GPU 主機(磁碟 60~500 GB、GPU 分入門 / 標準 / 高階,每次測試開一台專用主機、跑完自動刪除,開機約 10~15 分鐘)。表單會依安裝檔大小與上次實際用量建議主機與磁碟:啟動器型遊戲(安裝後還要下載本體)建議 EC2。安裝檔會真的執行,並支援快照;有含聲音的整場錄影與主機日誌。解析度總像素最多 1920×1080。' },
  },
  sectionOverrides: {
    members: {
      id: 'members',
      title: '成員與權限(三種角色)',
      intro: '租戶 = 部門:不同租戶的資料在儲存層就隔開。租戶裡再依遊戲專案分配人員,成員只看得到被分配的專案。',
      steps: [
        { title: '平台管理員', body: '模型管理、系統管理;管理所有租戶的成員與角色。' },
        { title: '租戶管理員', body: '管理自己租戶的成員、決定每個人可以用哪些專案;看自己租戶的費用分析與執行中的資源。' },
        { title: '成員', body: '只看得到被分配的專案:在應用管理裡跑測試、看報告;可用知識管理。任務頁仍顯示該次測試的費用。' },
        { title: '分配專案', body: '在成員管理按「分配專案」,勾選可用的遊戲,或選「全部專案」。存檔後立即生效。新建的成員一開始沒有任何專案。' },
        { title: '角色生效時間', body: '改角色後,對方重新登入就生效;沒重新登入時最多約 1 小時(登入憑證換新時)。專案分配則是立即生效。' },
        { title: '每月預算', body: '平台管理員在費用分析設定各租戶的每月上限,租戶管理員在上限內分給各專案。用完時無法送出新測試;還有剩時,每次測試的單次預算會自動壓到剩餘以內,到了就停止。月份以台北時間計。' },
        { title: '每月預算', body: '平台管理員在費用分析設定各租戶的每月上限,租戶管理員在上限內分給各專案。用完時無法送出新測試;還有剩時,每次測試的單次預算會自動壓到剩餘以內,到了就停止。月份以台北時間計。' },
      ],
    },
    devices: {
      id: 'devices',
      title: '執行中的資源(在費用分析頁)',
      intro: '原本的「裝置管理」已併入「費用分析」頁最上方:看現在有哪些資源在計費、各花了多少,閒置的可以直接停掉。',
      steps: [
        { title: '看得到什麼', body: '容器(Fargate)、Android 主機(EC2)、Windows 串流(GameLift Streams)、真機(Device Farm)。每一列有所屬測試、已執行時間、每小時單價與目前累計(依官方單價估算,實際以 AWS 帳單為準)。' },
        { title: '停止的影響', body: '「閒置」= 所屬測試已結束,停止不影響任何進行中的工作。「使用中」= 測試還在跑,停止會中止那個測試(記為「已停止」),會先跳確認。「無法判斷」= 對不到所屬測試,只有管理員能停。' },
        { title: '誰能停', body: '費用分析是租戶管理員以上才看得到。租戶管理員可以停自己租戶測試的資源,其他租戶的只顯示存在與費用;平台管理員可以停全部(平台常駐服務除外)。' },
      ],
    },
  },
  extraSections: [
    {
      id: 'prepare',
      title: '建立應用後:先準備環境',
      intro: '建立 Windows、Android 或 Web 應用後,會直接帶到「快照」分頁。先把遊戲裝好、開到可以開始測的畫面,存成一份快照;之後的測試都從這份開始,不用每次重新安裝、下載、跑開場。iOS 與真機不能存快照,沒有這一步。',
      steps: [
        { title: '交給 AI 準備', body: '上傳的安裝檔會先自動裝好。AI 開遊戲、等下載 / 更新完成、關掉公告與彈窗、跳過開場,停在主選單、大廳或登入畫面,等畫面靜止(沒有動畫在播)就自動存成快照。不會登入帳號、不會購買、不會改設定。Windows 上即使中途結束,只要遊戲跑起來過也會存,下載不白費。' },
        { title: '自己手動準備', body: '環境開好、遊戲裝好後交給你操作(例如登入帳號、跑新手教學),好了在任務頁按「存成快照」。時間上限可選 15~180 分鐘。' },
        { title: '快照會附什麼', body: '存檔那一刻的截圖、版本 / 環境 / 大小等系統資訊,以及 AI 看截圖寫的三行摘要(畫面、進度、狀態)。摘要不寫帳號名稱等個人資料,每份約 US$0.002。在快照分頁可以改名、寫備註。' },
        { title: 'Android 用哪個環境', body: '準備環境會自動改用 Android 容器(真機不能存快照)。之後的測試可以從這份快照開始,也可以照舊用真機。' },
      ],
    },
    {
      id: 'snapshots',
      title: '快照(免重裝、免重登)',
      intro: '快照是一個「已經準備好的起點」:遊戲已安裝、已登入、跑過新手教學。Android 容器、Windows 與 Web 都有。在應用工作區的「快照」分頁管理。',
      steps: [
        { title: '存了什麼', body: 'Android 容器:整份 /data。Windows:安裝程式與啟動器裝出來的檔案和登錄設定。Web:瀏覽器的 cookie、localStorage、IndexedDB(只顯示名稱與數量,不顯示值)。' },
        { title: '自動快照', body: '乾淨開始的測試通過後,自動存一份「自動」快照,同一版本只保留最新一份。Windows 在遊戲本體跑起來過時也會存,省下好幾 GB 的重新下載。' },
        { title: '從快照開始', body: '送出任務時在「起點」選一份快照。Android 與 Windows 會把版本鎖成那份快照的版本;Web 會顯示快照記下的網址與網頁版本。只列出平台與解析度相符的快照。' },
        { title: 'pass 後更新', body: '從快照開始的任務預設不會覆寫快照,避免你手動登入好的狀態被蓋掉。要更新就勾「測試通過後,把結果存回這份快照」。' },
        { title: '手動建立(例如 Google 登入)', body: '任務模式選「建立快照(手動操作)」,填名稱,不需要選案例。環境就緒後到任務頁自己操作畫面登入,按「存成快照並結束」。時間上限預設 30 分鐘,到了沒按就不存。' },
        { title: '改名與管理', body: '快照分頁可以改名、寫備註(Web 另有網頁版本)、看內容(檔案位置、登錄機碼、cookie 名稱、App 包名等)、刪除。編輯過的自動快照會轉成手動,不會再被自動存檔覆寫。' },
        { title: '注意', body: '快照含有登入憑證,只存在你的租戶底下;建議用測試專用帳號。Google 可能擋下自動化瀏覽器的登入,Android 容器可能沒有 Google Play 服務,這兩種情況請改用 Windows 或真機。' },
      ],
    },
    {
      id: 'takeover',
      title: '手動接管',
      intro: '任務執行中隨時可以自己操作畫面,AI 會暫停、不呼叫模型(也不花模型費用)。',
      steps: [
        { title: '開啟', body: '在任務頁的即時畫面上打開「接管」,之後點擊、拖曳、按鍵、輸入文字都直接送到裝置。' },
        { title: '交回 AI', body: '關掉接管,AI 從目前畫面繼續。報告會把 AI 做的步驟與人工接管的步驟分開計算。' },
        { title: '存成測試案例', body: '接管期間的操作會被錄下來,任務頁可以把它存成一份可重跑的測試案例。' },
      ],
    },
  ],
  troubleshootAppend: [
    { title: 'PC / 網頁遊戲 AI 不知道按哪個鍵', body: '在測試案例的「按鍵用途」寫出遊戲的鍵與用途(例如 right = 往右走,按住 1~3 秒;space = 跳躍)。可以按「帶入常用」選一組再改;用 AI 草擬案例時,AI 會依遊戲的操作說明先填一份。任務頁的時間軸有「鍵盤」軌道,回放時畫面右下角會顯示當下按的鍵。' },
    { title: 'Google 登入失敗', body: 'Web 上 Google 可能擋下自動化瀏覽器;Android 容器可能沒有 Google Play 服務。改用 Windows 或真機,用「建立快照(手動操作)」登入一次並存成快照。' },
    { title: '選了快照卻還是重新安裝', body: '快照綁定版本與解析度;不符時會在送出時擋下或改走乾淨安裝。到「快照」分頁對照版本與環境欄位。' },
  ],
};

const en: GuideUpdate = {
  tourTitle: 'Six steps to start',
  tourLead: 'Follow this order the first time.',
  tour: [
    { icon: 'gamepad', title: 'Create an app', body: 'Upload the install file or enter a URL' },
    { icon: 'script', title: 'Write a test case', body: 'Describe it in plain words; AI drafts it' },
    { icon: 'rocket', title: 'Submit a run', body: 'Pick runtime, starting point, models, budget' },
    { icon: 'eye', title: 'Watch it live', body: 'Take over, tap directly, talk to the AI' },
    { icon: 'chart', title: 'Read the report', body: 'Verdicts, recording, cost breakdown' },
    { icon: 'package', title: 'Save a snapshot', body: 'Skip install and sign-in next time' },
  ],
  featuresTitle: 'Main features',
  features: [
    { icon: 'cloud', title: 'Five runtimes', body: 'Web, Android device, Android container, iOS device, Windows PC' },
    { icon: 'hand', title: 'Takeover', body: 'Tap, drag and type on the live screen; the AI pauses' },
    { icon: 'package', title: 'Snapshots', body: 'Named, many per app; picking one locks its build; can be made by hand (sign in, then save)' },
    { icon: 'play', title: 'Full recording with audio', body: 'Real devices and Windows record the whole run with sound; click a step to jump to it' },
    { icon: 'term', title: 'Full logs', body: 'Device logs, Windows host and process status, browser console' },
    { icon: 'route', title: 'Memory map', body: 'Screens and paths build up across runs, so later runs are faster' },
    { icon: 'book', title: 'Knowledge bases', body: 'Genre knowledge is attached automatically; upload PDFs for retrieval' },
    { icon: 'coin', title: 'Transparent cost', body: 'Every charge itemised; runs stop at the budget' },
  ],
  detailsToggle: 'Show detailed guide',
  runtimeOverrides: {
    0: { title: 'Web browser', body: 'Headless Chromium (Playwright) in the cloud. For web games and sites; fastest to start and cheapest (about US$0.05/hour). Supports state snapshots (cookies, localStorage, IndexedDB), so a run can start signed in.' },
    4: { title: 'Android container (Redroid)', body: 'One ARM cloud host per task running Android in a container (about US$0.17/hour). Runs for 1–72 hours and suits large parallel runs. Supports snapshots (the whole /data: installed and signed in). Limits: games with anti-emulator checks close themselves (use a real device for those); no pinch.' },
    5: { title: 'Windows PC game (two host types)', body: 'A cloud NVIDIA GPU host; appears only after an admin does a one-time setup. Pick the host when you submit: GameLift Streams (starts in about 5–15 minutes at a fixed price, but the disk is fixed at about 12 GB free) or an EC2 GPU host (60–500 GB disk and an Entry / Standard / High GPU tier; a dedicated machine per test, deleted afterwards; starts in about 10–15 minutes). The form recommends a host and disk size from the installer size and the last run’s actual usage; launcher-type games (they download the game after installing) are recommended EC2. Installers really run and snapshots are supported; full recording with audio and host logs. At most 1920×1080 total pixels.' },
  },
  sectionOverrides: {
    members: {
      id: 'members',
      title: 'Members and access (three roles)',
      intro: 'A tenant is a department: data of different tenants is separated at the storage layer. Inside a tenant, people are assigned to game projects and members see only their assigned projects.',
      steps: [
        { title: 'Platform admin', body: 'Model admin and system admin; manages members and roles of every tenant.' },
        { title: 'Tenant admin', body: 'Manages members of their own tenant and which projects each person can use; sees their tenant’s cost analysis and running resources.' },
        { title: 'Member', body: 'Sees only assigned projects: runs tests and reads reports in Apps; can use Knowledge. The task page still shows the cost of that run.' },
        { title: 'Assign projects', body: 'In Members press “Assign projects” and tick the games, or choose “All projects”. It takes effect as soon as it is saved. A new member starts with no projects.' },
        { title: 'When a role change applies', body: 'A changed role applies when the person signs in again, or within about an hour otherwise (when the sign-in token refreshes). Project assignment applies immediately.' },
        { title: 'Monthly budgets', body: 'On the Cost page the platform admin sets each tenant’s monthly cap and tenant admins split it across projects. When a budget is used up new tests cannot be submitted; otherwise each test’s own budget is capped to what remains and it stops there. Months follow Taipei time.' },
        { title: 'Monthly budgets', body: 'On the Cost page the platform admin sets each tenant’s monthly cap and tenant admins split it across projects. When a budget is used up new tests cannot be submitted; otherwise each test’s own budget is capped to what remains and it stops there. Months follow Taipei time.' },
      ],
    },
    devices: {
      id: 'devices',
      title: 'Running resources (on the Cost page)',
      intro: 'The former Devices page is now at the top of the Cost page: see what is billing right now, what each item has cost, and stop idle ones.',
      steps: [
        { title: 'What is listed', body: 'Containers (Fargate), Android hosts (EC2), Windows streams (GameLift Streams) and real devices (Device Farm). Each row shows its run, time running, hourly price and cost so far (estimated from list prices; the AWS bill is authoritative).' },
        { title: 'Impact of stopping', body: '“Idle” means its run has ended, so stopping affects no work in progress. “In use” means the run is still going; stopping aborts it (recorded as stopped) after a confirmation. “Unknown” means no matching run was found; only admins can stop those.' },
        { title: 'Who can stop', body: 'The Cost page is for tenant admins and above. Tenant admins can stop resources of their own tenant’s runs; other tenants’ resources show only that they exist and what they cost. Platform admins can stop everything except platform services.' },
      ],
    },
  },
  extraSections: [
    {
      id: 'prepare',
      title: 'After creating an app: prepare the environment',
      intro: 'After you create a Windows, Android or Web app you land on its Snapshots tab. Install the game, bring it to a screen where testing can start and save it as a snapshot; later runs start from it, so they skip installing, downloading and the intro. iOS and real devices cannot save snapshots, so they skip this step.',
      steps: [
        { title: 'Let AI prepare', body: 'The uploaded build is installed first. The AI opens the game, waits for downloads and updates, closes notices and pop-ups, skips the intro, stops at the main menu, lobby or sign-in screen, and saves a snapshot once the screen is still (no animation playing). It does not sign in, buy anything or change settings. On Windows the snapshot is saved even if the run ends early, as long as the game ran, so downloads are not wasted.' },
        { title: 'Prepare it myself', body: 'The environment opens with the game installed and you operate it (for example sign in or play the tutorial), then press Save snapshot on the task page. The time limit is 15–180 minutes.' },
        { title: 'What a snapshot includes', body: 'A screenshot from the moment it was saved, system facts (build, environment, size), and a three-line AI summary of the screenshot (screen, progress, state). The summary leaves out account names and other personal data and costs about US$0.002. Rename it or add notes on the Snapshots tab.' },
        { title: 'Which Android runtime', body: 'Preparing switches to the Android container automatically (real devices cannot save snapshots). Later runs can start from the snapshot or still use a real device.' },
      ],
    },
    {
      id: 'snapshots',
      title: 'Snapshots (skip install and sign-in)',
      intro: 'A snapshot is a prepared starting point: the game installed, signed in, past the tutorial. Available for the Android container, Windows and Web, and managed in the app workspace’s Snapshots tab.',
      steps: [
        { title: 'What is saved', body: 'Android container: the whole /data. Windows: files and registry settings created by the installer and launcher. Web: browser cookies, localStorage and IndexedDB (names and counts are shown, never values).' },
        { title: 'Auto snapshots', body: 'When a clean run passes, an “Auto” snapshot is saved; only the newest one per build is kept. Windows also saves when the game itself has run, which avoids downloading several GB again.' },
        { title: 'Start from a snapshot', body: 'Pick one under “Starting point” when submitting. Android and Windows lock the build to the snapshot’s build; Web shows the snapshot’s URL and web version. Only snapshots with a matching platform and resolution are listed.' },
        { title: 'Update after a pass', body: 'Runs that start from a snapshot do not overwrite it by default, so a hand-prepared sign-in is safe. Tick “save the result back to this snapshot” to update it.' },
        { title: 'Create by hand (e.g. Google sign-in)', body: 'Choose “Create snapshot (manual)” as the run mode and give it a name; no test case is needed. When the environment is ready, sign in yourself on the task page and press “Save as snapshot and finish”. The default time limit is 30 minutes; if you do not press it, nothing is saved.' },
        { title: 'Rename and manage', body: 'In the Snapshots tab you can rename, add notes (Web also has a web version), view contents (file locations, registry keys, cookie names, app package…) and delete. An auto snapshot you edit becomes manual and is no longer overwritten.' },
        { title: 'Notes', body: 'Snapshots contain sign-in credentials and stay under your tenant; use test-only accounts. Google may block sign-in from automated browsers, and the Android container may lack Google Play services; use Windows or a real device in those cases.' },
      ],
    },
    {
      id: 'takeover',
      title: 'Takeover',
      intro: 'You can operate the screen yourself at any time during a run. The AI pauses and makes no model calls (so no model cost).',
      steps: [
        { title: 'Turn on', body: 'Switch on Takeover on the live screen; taps, drags, keys and typed text then go straight to the device.' },
        { title: 'Hand back', body: 'Switch it off and the AI continues from the current screen. Reports count AI steps and human steps separately.' },
        { title: 'Save as a test case', body: 'Your actions during takeover are recorded, and the task page can save them as a re-runnable test case.' },
      ],
    },
  ],
  troubleshootAppend: [
    { title: 'The AI does not know which keys a PC / web game uses', body: 'List the game’s keys and what they do under Key bindings in the test case (for example right = walk right, hold 1–3 s; space = jump). Quick fill gives you a set to edit, and AI drafting fills one in from the game’s controls. On the task page the timeline has a Keyboard lane, and the replay shows the key being pressed in the lower-right corner.' },
    { title: 'Google sign-in fails', body: 'Google may block automated browsers on Web, and the Android container may lack Google Play services. Use Windows or a real device and sign in once with “Create snapshot (manual)”.' },
    { title: 'Picked a snapshot but it reinstalled', body: 'Snapshots are tied to the build and resolution; a mismatch is rejected at submit time or falls back to a clean install. Compare the version and environment fields in the Snapshots tab.' },
  ],
};

const zhHans: GuideUpdate = {
  tourTitle: '六步上手',
  tourLead: '第一次使用照这个顺序走。',
  tour: [
    { icon: 'gamepad', title: '建立应用', body: '上传安装包或填网址' },
    { icon: 'script', title: '写测试用例', body: '白话描述,AI 草拟' },
    { icon: 'rocket', title: '送出任务', body: '选环境、起点、模型、预算' },
    { icon: 'eye', title: '看实时画面', body: '随时接管、直接点、跟 AI 说话' },
    { icon: 'chart', title: '看报告', body: '判定、录像、费用明细' },
    { icon: 'package', title: '存成快照', body: '下次免安装、免登录' },
  ],
  featuresTitle: '主要功能',
  features: [
    { icon: 'cloud', title: '五种执行环境', body: 'Web、Android 真机、Android 容器、iOS 真机、Windows PC' },
    { icon: 'hand', title: '手动接管', body: '在实时画面上直接点、拖、打字,AI 暂停不抢' },
    { icon: 'package', title: '快照', body: '具名、可多份;选了就锁定版本;可手动建立(先登录再存)' },
    { icon: 'play', title: '整场录像与声音', body: '真机与 Windows 有含声音的录像,点步骤直接跳过去' },
    { icon: 'term', title: '完整日志', body: '设备 log、Windows 主机与进程状态、浏览器 console' },
    { icon: 'route', title: '记忆地图', body: '跨任务累积画面与路径,越测越快' },
    { icon: 'book', title: '知识库', body: '类型知识自动挂上;可上传 PDF 让 AI 检索' },
    { icon: 'coin', title: '费用透明', body: '每一笔费用逐项列出,达预算自动停止' },
  ],
  detailsToggle: '展开详细说明',
  runtimeOverrides: {
    0: { title: 'Web 浏览器', body: '云端无头 Chromium(Playwright)。给网页游戏或网站用,启动最快、最便宜(约每小时 US$0.05)。支持状态快照(cookie、localStorage、IndexedDB),可以从已登录的状态开始。' },
    4: { title: 'Android 容器(Redroid)', body: '每个任务启动一台 ARM 云主机跑 Android 容器(约每小时 US$0.17),可以跑 1~72 小时,也适合大量并行。支持快照(整份 /data:已安装、已登录)。限制:有反模拟器检查的游戏会自己关闭,这类请改用真机;不支持双指缩放。' },
    5: { title: 'Windows PC 游戏(两种主机可选)', body: '云端 NVIDIA GPU 主机,需要管理员先做一次性设置才会出现。送出任务时在「运行主机」选:GameLift Streams(开机约 5~15 分钟、价格固定,但磁盘固定只有约 12 GB 可用),或 EC2 GPU 主机(磁盘 60~500 GB、GPU 分入门 / 标准 / 高阶,每次测试开一台专用主机、跑完自动删除,开机约 10~15 分钟)。表单会依安装包大小与上次实际用量建议主机与磁盘:启动器型游戏(安装后还要下载本体)建议 EC2。安装包会真的执行,并支持快照;有含声音的整场录像与主机日志。分辨率总像素最多 1920×1080。' },
  },
  sectionOverrides: {
    members: {
      id: 'members',
      title: '成员与权限(三种角色)',
      intro: '租户 = 部门:不同租户的数据在存储层就隔开。租户里再按游戏项目分配人员,成员只看得到被分配的项目。',
      steps: [
        { title: '平台管理员', body: '模型管理、系统管理;管理所有租户的成员与角色。' },
        { title: '租户管理员', body: '管理自己租户的成员、决定每个人可以用哪些项目;看自己租户的费用分析与运行中的资源。' },
        { title: '成员', body: '只看得到被分配的项目:在应用管理里跑测试、看报告;可用知识管理。任务页仍显示该次测试的费用。' },
        { title: '分配项目', body: '在成员管理按“分配项目”,勾选可用的游戏,或选“全部项目”。保存后立即生效。新建的成员一开始没有任何项目。' },
        { title: '角色生效时间', body: '改角色后,对方重新登录就生效;没重新登录时最多约 1 小时(登录凭证换新时)。项目分配则是立即生效。' },
        { title: '每月预算', body: '平台管理员在费用分析设置各租户的每月上限,租户管理员在上限内分给各项目。用完时无法送出新测试;还有剩时,每次测试的单次预算会自动压到剩余以内,到了就停止。月份以台北时间计。' },
        { title: '每月预算', body: '平台管理员在费用分析设置各租户的每月上限,租户管理员在上限内分给各项目。用完时无法送出新测试;还有剩时,每次测试的单次预算会自动压到剩余以内,到了就停止。月份以台北时间计。' },
      ],
    },
    devices: {
      id: 'devices',
      title: '运行中的资源(在费用分析页)',
      intro: '原本的「设备管理」已并入「费用分析」页最上方:看现在有哪些资源在计费、各花了多少,闲置的可以直接停掉。',
      steps: [
        { title: '看得到什么', body: '容器(Fargate)、Android 主机(EC2)、Windows 串流(GameLift Streams)、真机(Device Farm)。每一行有所属测试、已运行时间、每小时单价与目前累计(依官方单价估算,实际以 AWS 账单为准)。' },
        { title: '停止的影响', body: '「闲置」= 所属测试已结束,停止不影响任何进行中的工作。「使用中」= 测试还在跑,停止会中止那个测试(记为「已停止」),会先弹出确认。「无法判断」= 对不到所属测试,只有管理员能停。' },
        { title: '谁能停', body: '费用分析是租户管理员以上才看得到。租户管理员可以停自己租户测试的资源,其他租户的只显示存在与费用;平台管理员可以停全部(平台常驻服务除外)。' },
      ],
    },
  },
  extraSections: [
    {
      id: 'prepare',
      title: '建立应用后:先准备环境',
      intro: '建立 Windows、Android 或 Web 应用后,会直接带到「快照」分页。先把游戏装好、开到可以开始测的画面,存成一份快照;之后的测试都从这份开始,不用每次重新安装、下载、跑开场。iOS 与真机不能存快照,没有这一步。',
      steps: [
        { title: '交给 AI 准备', body: '上传的安装包会先自动装好。AI 打开游戏、等下载 / 更新完成、关掉公告与弹窗、跳过开场,停在主菜单、大厅或登录画面,等画面静止(没有动画在播)就自动存成快照。不会登录账号、不会购买、不会改设置。Windows 上即使中途结束,只要游戏跑起来过也会存,下载不白费。' },
        { title: '自己手动准备', body: '环境开好、游戏装好后交给你操作(例如登录账号、跑新手教学),好了在任务页按「存成快照」。时间上限可选 15~180 分钟。' },
        { title: '快照会附什么', body: '存档那一刻的截图、版本 / 环境 / 大小等系统信息,以及 AI 看截图写的三行摘要(画面、进度、状态)。摘要不写账号名称等个人资料,每份约 US$0.002。在快照分页可以改名、写备注。' },
        { title: 'Android 用哪个环境', body: '准备环境会自动改用 Android 容器(真机不能存快照)。之后的测试可以从这份快照开始,也可以照旧用真机。' },
      ],
    },
    {
      id: 'snapshots',
      title: '快照(免重装、免重登)',
      intro: '快照是一个「已经准备好的起点」:游戏已安装、已登录、跑过新手教学。Android 容器、Windows 与 Web 都有。在应用工作区的「快照」分页管理。',
      steps: [
        { title: '存了什么', body: 'Android 容器:整份 /data。Windows:安装程序与启动器装出来的文件和注册表设置。Web:浏览器的 cookie、localStorage、IndexedDB(只显示名称与数量,不显示值)。' },
        { title: '自动快照', body: '干净开始的测试通过后,自动存一份「自动」快照,同一版本只保留最新一份。Windows 在游戏本体运行过时也会存,省下好几 GB 的重新下载。' },
        { title: '从快照开始', body: '送出任务时在「起点」选一份快照。Android 与 Windows 会把版本锁成那份快照的版本;Web 会显示快照记下的网址与网页版本。只列出平台与分辨率相符的快照。' },
        { title: 'pass 后更新', body: '从快照开始的任务默认不会覆写快照,避免你手动登录好的状态被覆盖。要更新就勾「测试通过后,把结果存回这份快照」。' },
        { title: '手动建立(例如 Google 登录)', body: '任务模式选「建立快照(手动操作)」,填名称,不需要选用例。环境就绪后到任务页自己操作画面登录,按「存成快照并结束」。时间上限默认 30 分钟,到了没按就不存。' },
        { title: '改名与管理', body: '快照分页可以改名、写备注(Web 另有网页版本)、看内容(文件位置、注册表项、cookie 名称、App 包名等)、删除。编辑过的自动快照会转成手动,不会再被自动存档覆写。' },
        { title: '注意', body: '快照含有登录凭证,只存在你的租户底下;建议用测试专用账号。Google 可能拦下自动化浏览器的登录,Android 容器可能没有 Google Play 服务,这两种情况请改用 Windows 或真机。' },
      ],
    },
    {
      id: 'takeover',
      title: '手动接管',
      intro: '任务执行中随时可以自己操作画面,AI 会暂停、不调用模型(也不花模型费用)。',
      steps: [
        { title: '开启', body: '在任务页的实时画面上打开「接管」,之后点击、拖曳、按键、输入文字都直接送到设备。' },
        { title: '交回 AI', body: '关掉接管,AI 从当前画面继续。报告会把 AI 做的步骤与人工接管的步骤分开计算。' },
        { title: '存成测试用例', body: '接管期间的操作会被录下来,任务页可以把它存成一份可重跑的测试用例。' },
      ],
    },
  ],
  troubleshootAppend: [
    { title: 'PC / 网页游戏 AI 不知道按哪个键', body: '在测试用例的「按键用途」写出游戏的键与用途(例如 right = 往右走,按住 1~3 秒;space = 跳跃)。可以按「带入常用」选一组再改;用 AI 草拟用例时,AI 会依游戏的操作说明先填一份。任务页的时间轴有「键盘」轨道,回放时画面右下角会显示当下按的键。' },
    { title: 'Google 登录失败', body: 'Web 上 Google 可能拦下自动化浏览器;Android 容器可能没有 Google Play 服务。改用 Windows 或真机,用「建立快照(手动操作)」登录一次并存成快照。' },
    { title: '选了快照却还是重新安装', body: '快照绑定版本与分辨率;不符时会在送出时拦下或改走干净安装。到「快照」分页对照版本与环境栏位。' },
  ],
};

const ja: GuideUpdate = {
  tourTitle: '6 ステップで開始',
  tourLead: '初めての方はこの順番で進めてください。',
  tour: [
    { icon: 'gamepad', title: 'アプリを作成', body: 'インストーラーをアップロード、または URL を入力' },
    { icon: 'script', title: 'テストケースを書く', body: '普段の言葉で書けば AI が下書き' },
    { icon: 'rocket', title: 'タスクを送信', body: '環境・開始点・モデル・予算を選択' },
    { icon: 'eye', title: 'ライブ画面を見る', body: 'いつでも乗っ取り・直接タップ・AI に指示' },
    { icon: 'chart', title: 'レポートを見る', body: '判定・録画・費用明細' },
    { icon: 'package', title: 'スナップショット保存', body: '次回はインストール・ログイン不要' },
  ],
  featuresTitle: '主な機能',
  features: [
    { icon: 'cloud', title: '5 つの実行環境', body: 'Web、Android 実機、Android コンテナ、iOS 実機、Windows PC' },
    { icon: 'hand', title: '乗っ取り', body: 'ライブ画面で直接タップ・ドラッグ・入力。AI は一時停止' },
    { icon: 'package', title: 'スナップショット', body: '名前付きで複数保存。選ぶとビルドを固定。手動作成も可(ログインしてから保存)' },
    { icon: 'play', title: '音声付き全編録画', body: '実機と Windows は音声付きで録画。ステップをクリックするとその場面へ' },
    { icon: 'term', title: '詳細ログ', body: 'デバイスログ、Windows ホストとプロセス状態、ブラウザ console' },
    { icon: 'route', title: '記憶マップ', body: '画面と経路がタスクをまたいで蓄積され、回を重ねるほど速く' },
    { icon: 'book', title: 'ナレッジベース', body: 'ジャンル知識を自動適用。PDF をアップロードして検索も可' },
    { icon: 'coin', title: '費用の透明化', body: '費用を項目ごとに表示、予算に達すると自動停止' },
  ],
  detailsToggle: '詳細ガイドを開く',
  runtimeOverrides: {
    0: { title: 'Web ブラウザ', body: 'クラウドのヘッドレス Chromium(Playwright)。Web ゲームやサイト向けで、起動が最も速く最も安価(1 時間約 US$0.05)。状態スナップショット(Cookie・localStorage・IndexedDB)に対応し、ログイン済みの状態から始められます。' },
    4: { title: 'Android コンテナ(Redroid)', body: 'タスクごとに ARM クラウドホストを起動し、コンテナで Android を実行(1 時間約 US$0.17)。1〜72 時間実行でき、大量並列にも向きます。スナップショット(/data 全体:インストール・ログイン済み)に対応。制限:エミュレーター検知のあるゲームは自分で終了するため実機を使ってください。ピンチ非対応。' },
    5: { title: 'Windows PC ゲーム(2 種類のホスト)', body: 'クラウドの NVIDIA GPU ホスト。管理者が一度設定すると表示されます。送信時に「実行ホスト」を選びます:GameLift Streams(起動約 5〜15 分・料金固定、ただしディスクは固定で空き約 12 GB)、または EC2 GPU ホスト(ディスク 60〜500 GB、GPU はエントリー / 標準 / ハイエンド。テストごとに専用マシンを起動し終了後に自動削除。起動約 10〜15 分)。フォームはインストーラーのサイズと前回の実使用量からホストとディスク容量を推奨します。ランチャー型(インストール後に本体をダウンロード)は EC2 を推奨。インストーラーを実際に実行し、スナップショットにも対応。音声付き全編録画とホストログあり。総画素数は最大 1920×1080。' },
  },
  sectionOverrides: {
    members: {
      id: 'members',
      title: 'メンバーと権限(3 つのロール)',
      intro: 'テナント = 部署です。テナントごとのデータはストレージ層で分離されます。テナント内ではゲームプロジェクトごとに人を割り当て、メンバーは割り当てられたプロジェクトだけを見られます。',
      steps: [
        { title: 'プラットフォーム管理者', body: 'モデル管理・システム管理。すべてのテナントのメンバーとロールを管理します。' },
        { title: 'テナント管理者', body: '自テナントのメンバーと、各メンバーが使えるプロジェクトを管理します。自テナントの費用分析と実行中のリソースを確認できます。' },
        { title: 'メンバー', body: '割り当てられたプロジェクトのみ表示:アプリ管理でテスト実行・レポート閲覧、ナレッジ管理を利用できます。タスク画面にはその回の費用が表示されます。' },
        { title: 'プロジェクトの割り当て', body: 'メンバー管理で「プロジェクトを割り当て」を押し、ゲームを選ぶか「すべてのプロジェクト」を選びます。保存するとすぐに反映されます。新しいメンバーは最初プロジェクトなしです。' },
        { title: 'ロール変更の反映', body: 'ロールの変更は再ログイン時、または最大約 1 時間後(ログイン情報の更新時)に反映されます。プロジェクトの割り当てはすぐに反映されます。' },
        { title: '月の予算', body: '費用分析でプラットフォーム管理者が各テナントの月の上限を設定し、テナント管理者が上限内で各プロジェクトに割り当てます。予算を使い切ると新しいテストは送信できません。残りがある場合、各テストの予算は残額以内に自動で抑えられ、到達すると停止します。月は台北時間で区切ります。' },
        { title: '月の予算', body: '費用分析でプラットフォーム管理者が各テナントの月の上限を設定し、テナント管理者が上限内で各プロジェクトに割り当てます。予算を使い切ると新しいテストは送信できません。残りがある場合、各テストの予算は残額以内に自動で抑えられ、到達すると停止します。月は台北時間で区切ります。' },
      ],
    },
    devices: {
      id: 'devices',
      title: '実行中のリソース(費用分析ページ)',
      intro: '以前の「デバイス管理」は「費用分析」ページの最上部に統合されました。現在課金中のリソースとそれぞれの費用を確認し、アイドル状態のものはそのまま停止できます。',
      steps: [
        { title: '表示される内容', body: 'コンテナ(Fargate)、Android ホスト(EC2)、Windows ストリーム(GameLift Streams)、実機(Device Farm)。各行に所属テスト、実行時間、1 時間あたりの単価、これまでの累計(公式単価からの推定。正確な金額は AWS 請求を参照)を表示します。' },
        { title: '停止の影響', body: '「アイドル」= 所属テストは終了済みで、停止しても進行中の作業に影響しません。「使用中」= テストがまだ実行中で、停止するとそのテストは中断されます(「停止済み」として記録、事前に確認あり)。「判別不可」= 所属テストが見つからないもので、管理者のみ停止できます。' },
        { title: '停止できる人', body: '費用分析はテナント管理者以上のみ表示されます。テナント管理者は自テナントのテストのリソースを停止でき、他テナントのものは存在と費用のみ表示されます。プラットフォーム管理者は常駐サービスを除くすべてを停止できます。' },
      ],
    },
  },
  extraSections: [
    {
      id: 'prepare',
      title: 'アプリ作成後:まず環境を準備',
      intro: 'Windows・Android・Web のアプリを作成すると、そのまま「スナップショット」タブに移動します。ゲームをインストールしてテストを始められる画面まで進め、スナップショットとして保存します。以後のテストはここから始まるので、毎回のインストール・ダウンロード・オープニングが不要です。iOS と実機はスナップショットを保存できないため、この手順はありません。',
      steps: [
        { title: 'AI に準備させる', body: 'アップロードしたビルドを先に自動でインストールします。AI がゲームを起動し、ダウンロード / 更新の完了を待ち、お知らせやポップアップを閉じ、オープニングを飛ばして、メインメニュー・ロビー・ログイン画面で画面が静止したら(アニメーションが再生中でなければ)自動で保存します。ログイン・購入・設定変更はしません。Windows では途中で終わってもゲームが起動していれば保存するので、ダウンロードが無駄になりません。' },
        { title: '自分で準備する', body: '環境が起動しゲームがインストールされたら操作をお任せします(例:ログイン、チュートリアル)。完了したらタスクページで「スナップショットを保存」を押します。制限時間は 15〜180 分から選べます。' },
        { title: 'スナップショットに付くもの', body: '保存時のスクリーンショット、ビルド・環境・サイズなどのシステム情報、スクリーンショットを見て AI が書く 3 行の要約(画面・進捗・状態)。要約にはアカウント名などの個人情報を書きません。1 件約 US$0.002 です。スナップショットタブで名前の変更やメモの追加ができます。' },
        { title: 'Android の実行環境', body: '準備時は自動で Android コンテナに切り替わります(実機はスナップショットを保存できません)。以後のテストはこのスナップショットから始めることも、これまで通り実機を使うこともできます。' },
      ],
    },
    {
      id: 'snapshots',
      title: 'スナップショット(再インストール・再ログイン不要)',
      intro: 'スナップショットは「準備済みの開始点」です:ゲームはインストール済み・ログイン済み・チュートリアル済み。Android コンテナ、Windows、Web で使え、アプリのワークスペースの「スナップショット」タブで管理します。',
      steps: [
        { title: '保存される内容', body: 'Android コンテナ:/data 全体。Windows:インストーラーとランチャーが作成したファイルとレジストリ設定。Web:ブラウザの Cookie・localStorage・IndexedDB(名前と件数のみ表示し、値は表示しません)。' },
        { title: '自動スナップショット', body: 'クリーンな状態から始めたテストが合格すると「自動」スナップショットを保存し、同じビルドは最新の 1 件のみ保持します。Windows はゲーム本体が起動した時点でも保存し、数 GB の再ダウンロードを省きます。' },
        { title: 'スナップショットから開始', body: '送信時に「開始点」でスナップショットを選びます。Android と Windows はそのスナップショットのビルドに固定され、Web は記録された URL と Web バージョンを表示します。プラットフォームと解像度が合うものだけが表示されます。' },
        { title: '合格後に更新', body: 'スナップショットから始めたタスクは既定では上書きしません(手動で用意したログイン状態を守るため)。更新したいときは「テスト合格時に結果をこのスナップショットへ保存し直す」にチェックします。' },
        { title: '手動作成(Google ログインなど)', body: '実行モードで「スナップショットを作成(手動操作)」を選び名前を入力します。テストケースは不要です。環境の準備ができたらタスク画面で自分でログインし、「スナップショットとして保存して終了」を押します。時間上限は既定 30 分で、押さないまま時間になると保存しません。' },
        { title: '名前変更と管理', body: 'スナップショットタブで名前の変更、メモ(Web は Web バージョンも)、内容の表示(ファイルの場所、レジストリキー、Cookie 名、アプリのパッケージなど)、削除ができます。編集した自動スナップショットは手動になり、自動保存で上書きされません。' },
        { title: '注意', body: 'スナップショットにはログイン認証情報が含まれ、テナント内にのみ保存されます。テスト専用アカウントをお使いください。Google は自動化ブラウザのログインをブロックすることがあり、Android コンテナには Google Play 開発者サービスがない場合があります。その場合は Windows または実機を使ってください。' },
      ],
    },
    {
      id: 'takeover',
      title: '乗っ取り',
      intro: 'タスク実行中はいつでも自分で画面を操作できます。AI は一時停止し、モデルを呼び出しません(モデル費用もかかりません)。',
      steps: [
        { title: 'オンにする', body: 'タスク画面のライブ画面で「乗っ取り」をオンにすると、タップ・ドラッグ・キー・文字入力がそのままデバイスに送られます。' },
        { title: 'AI に戻す', body: 'オフにすると AI が現在の画面から続けます。レポートでは AI の操作と人による操作を分けて集計します。' },
        { title: 'テストケースとして保存', body: '乗っ取り中の操作は記録され、タスク画面から再実行できるテストケースとして保存できます。' },
      ],
    },
  ],
  troubleshootAppend: [
    { title: 'PC / Web ゲームで AI がどのキーを押すか分からない', body: 'テストケースの「キーの用途」にゲームのキーと用途を書きます(例:right = 右へ歩く、1〜3 秒長押し、space = ジャンプ)。「よく使う設定」で一式を入れてから編集でき、AI 下書きではゲームの操作説明から AI が先に埋めます。タスクページのタイムラインには「キーボード」レーンがあり、再生時は画面右下に押したキーが表示されます。' },
    { title: 'Google ログインに失敗する', body: 'Web では Google が自動化ブラウザをブロックすることがあり、Android コンテナには Google Play 開発者サービスがない場合があります。Windows または実機で「スナップショットを作成(手動操作)」を使い、一度ログインして保存してください。' },
    { title: 'スナップショットを選んだのに再インストールされた', body: 'スナップショットはビルドと解像度に紐づきます。一致しない場合は送信時に拒否されるか、クリーンインストールになります。スナップショットタブでバージョンと環境の欄を確認してください。' },
  ],
};

const ko: GuideUpdate = {
  tourTitle: '6단계로 시작하기',
  tourLead: '처음에는 이 순서대로 진행하세요.',
  tour: [
    { icon: 'gamepad', title: '앱 만들기', body: '설치 파일 업로드 또는 URL 입력' },
    { icon: 'script', title: '테스트 케이스 작성', body: '평소 말로 쓰면 AI가 초안 작성' },
    { icon: 'rocket', title: '작업 제출', body: '환경·시작점·모델·예산 선택' },
    { icon: 'eye', title: '실시간 화면 보기', body: '언제든 인계·직접 탭·AI에게 지시' },
    { icon: 'chart', title: '보고서 보기', body: '판정·녹화·비용 내역' },
    { icon: 'package', title: '스냅샷 저장', body: '다음에는 설치·로그인 생략' },
  ],
  featuresTitle: '주요 기능',
  features: [
    { icon: 'cloud', title: '5가지 실행 환경', body: 'Web, Android 실기기, Android 컨테이너, iOS 실기기, Windows PC' },
    { icon: 'hand', title: '인계(수동 조작)', body: '실시간 화면에서 직접 탭·드래그·입력, AI는 일시 정지' },
    { icon: 'package', title: '스냅샷', body: '이름을 붙여 여러 개 저장, 선택하면 빌드 고정, 수동 생성 가능(로그인 후 저장)' },
    { icon: 'play', title: '소리 포함 전체 녹화', body: '실기기와 Windows는 소리까지 녹화, 단계를 누르면 해당 장면으로 이동' },
    { icon: 'term', title: '전체 로그', body: '기기 로그, Windows 호스트와 프로세스 상태, 브라우저 console' },
    { icon: 'route', title: '메모리 맵', body: '화면과 경로가 작업마다 누적되어 갈수록 빨라짐' },
    { icon: 'book', title: '지식 베이스', body: '장르 지식 자동 적용, PDF를 올려 AI가 검색' },
    { icon: 'coin', title: '투명한 비용', body: '모든 비용을 항목별로 표시, 예산 도달 시 자동 중지' },
  ],
  detailsToggle: '자세한 안내 펼치기',
  runtimeOverrides: {
    0: { title: 'Web 브라우저', body: '클라우드 헤드리스 Chromium(Playwright). 웹 게임과 사이트용으로 시작이 가장 빠르고 가장 저렴합니다(시간당 약 US$0.05). 상태 스냅샷(쿠키, localStorage, IndexedDB)을 지원해 로그인된 상태에서 시작할 수 있습니다.' },
    4: { title: 'Android 컨테이너(Redroid)', body: '작업마다 ARM 클라우드 호스트를 띄워 컨테이너로 Android를 실행합니다(시간당 약 US$0.17). 1~72시간 실행할 수 있고 대량 병렬에도 적합합니다. 스냅샷(/data 전체: 설치·로그인 완료)을 지원합니다. 제한: 에뮬레이터 감지가 있는 게임은 스스로 종료되므로 실기기를 사용하세요. 핀치는 지원하지 않습니다.' },
    5: { title: 'Windows PC 게임(호스트 2종류)', body: '클라우드 NVIDIA GPU 호스트로, 관리자가 한 번 설정해야 나타납니다. 제출할 때 "실행 호스트"를 고릅니다: GameLift Streams(시작 약 5~15분, 고정 가격, 단 디스크는 고정이며 여유 약 12GB) 또는 EC2 GPU 호스트(디스크 60~500GB, GPU 입문 / 표준 / 고급, 테스트마다 전용 머신을 띄우고 끝나면 자동 삭제, 시작 약 10~15분). 양식이 설치 파일 크기와 지난 실행의 실제 사용량으로 호스트와 디스크 크기를 권장합니다. 런처형(설치 후 본체 다운로드)은 EC2를 권장합니다. 설치 프로그램을 실제로 실행하며 스냅샷도 지원합니다. 소리 포함 전체 녹화와 호스트 로그가 있습니다. 총 픽셀은 최대 1920×1080.' },
  },
  sectionOverrides: {
    members: {
      id: 'members',
      title: '구성원과 권한(3가지 역할)',
      intro: '테넌트 = 부서입니다. 테넌트별 데이터는 저장소 계층에서 분리됩니다. 테넌트 안에서는 게임 프로젝트별로 사람을 배정하며, 구성원은 배정된 프로젝트만 볼 수 있습니다.',
      steps: [
        { title: '플랫폼 관리자', body: '모델 관리·시스템 관리. 모든 테넌트의 구성원과 역할을 관리합니다.' },
        { title: '테넌트 관리자', body: '자기 테넌트의 구성원과 각자 사용할 프로젝트를 관리하고, 자기 테넌트의 비용 분석과 실행 중인 리소스를 봅니다.' },
        { title: '구성원', body: '배정된 프로젝트만 표시: 앱 관리에서 테스트 실행·보고서 확인, 지식 관리 사용. 작업 화면에는 해당 실행의 비용이 표시됩니다.' },
        { title: '프로젝트 배정', body: '구성원 관리에서 "프로젝트 배정"을 누르고 게임을 선택하거나 "모든 프로젝트"를 고릅니다. 저장하면 즉시 적용됩니다. 새 구성원은 처음에 프로젝트가 없습니다.' },
        { title: '역할 변경 적용 시점', body: '역할 변경은 다시 로그인할 때, 또는 최대 약 1시간 후(로그인 토큰 갱신 시) 적용됩니다. 프로젝트 배정은 즉시 적용됩니다.' },
        { title: '월 예산', body: '비용 분석에서 플랫폼 관리자가 테넌트별 월 상한을 설정하고, 테넌트 관리자가 상한 안에서 프로젝트별로 나눕니다. 예산을 다 쓰면 새 테스트를 제출할 수 없고, 남아 있으면 테스트별 예산이 남은 금액 이내로 자동 제한되어 도달 시 중지됩니다. 월은 타이베이 시간 기준입니다.' },
        { title: '월 예산', body: '비용 분석에서 플랫폼 관리자가 테넌트별 월 상한을 설정하고, 테넌트 관리자가 상한 안에서 프로젝트별로 나눕니다. 예산을 다 쓰면 새 테스트를 제출할 수 없고, 남아 있으면 테스트별 예산이 남은 금액 이내로 자동 제한되어 도달 시 중지됩니다. 월은 타이베이 시간 기준입니다.' },
      ],
    },
    devices: {
      id: 'devices',
      title: '실행 중인 리소스(비용 분석 페이지)',
      intro: '기존 "장치 관리"는 "비용 분석" 페이지 맨 위로 통합되었습니다. 지금 과금 중인 리소스와 각 비용을 확인하고, 유휴 리소스는 바로 중지할 수 있습니다.',
      steps: [
        { title: '표시 내용', body: '컨테이너(Fargate), Android 호스트(EC2), Windows 스트림(GameLift Streams), 실제 기기(Device Farm). 각 행에 소속 테스트, 실행 시간, 시간당 단가, 현재까지 누적(공식 단가 기준 추정, 실제 금액은 AWS 청구 기준)을 표시합니다.' },
        { title: '중지 영향', body: '"유휴" = 소속 테스트가 종료되어 중지해도 진행 중인 작업에 영향이 없습니다. "사용 중" = 테스트가 아직 실행 중이며, 확인 후 중지하면 해당 테스트가 중단됩니다("중지됨"으로 기록). "판단 불가" = 소속 테스트를 찾지 못한 리소스로, 관리자만 중지할 수 있습니다.' },
        { title: '중지 권한', body: '비용 분석은 테넌트 관리자 이상만 볼 수 있습니다. 테넌트 관리자는 자기 테넌트 테스트의 리소스를 중지할 수 있고, 다른 테넌트의 리소스는 존재와 비용만 표시됩니다. 플랫폼 관리자는 상주 서비스를 제외한 모든 리소스를 중지할 수 있습니다.' },
      ],
    },
  },
  extraSections: [
    {
      id: 'prepare',
      title: '앱을 만든 뒤: 먼저 환경 준비',
      intro: 'Windows·Android·Web 앱을 만들면 바로 "스냅샷" 탭으로 이동합니다. 게임을 설치하고 테스트를 시작할 수 있는 화면까지 연 뒤 스냅샷으로 저장합니다. 이후 테스트는 여기서 시작하므로 매번 설치·다운로드·오프닝을 반복하지 않습니다. iOS와 실기기는 스냅샷을 저장할 수 없어 이 단계가 없습니다.',
      steps: [
        { title: 'AI에게 맡기기', body: '업로드한 빌드를 먼저 자동으로 설치합니다. AI가 게임을 열고, 다운로드 / 업데이트 완료를 기다리고, 공지와 팝업을 닫고, 오프닝을 건너뛴 뒤 메인 메뉴·로비·로그인 화면에서 화면이 멈추면(애니메이션이 재생 중이 아니면) 자동으로 저장합니다. 로그인·구매·설정 변경은 하지 않습니다. Windows에서는 중간에 끝나도 게임이 실행된 적이 있으면 저장하므로 다운로드가 헛되지 않습니다.' },
        { title: '직접 준비하기', body: '환경이 열리고 게임이 설치되면 직접 조작합니다(예: 로그인, 튜토리얼). 끝나면 작업 페이지에서 "스냅샷 저장"을 누르세요. 시간 제한은 15~180분 중에서 고릅니다.' },
        { title: '스냅샷에 포함되는 것', body: '저장 시점의 스크린샷, 빌드·환경·크기 같은 시스템 정보, 그리고 AI가 스크린샷을 보고 쓴 3줄 요약(화면·진행·상태). 요약에는 계정 이름 등 개인 정보를 쓰지 않으며 건당 약 US$0.002입니다. 스냅샷 탭에서 이름을 바꾸거나 메모를 남길 수 있습니다.' },
        { title: 'Android 실행 환경', body: '준비할 때는 자동으로 Android 컨테이너로 바뀝니다(실기기는 스냅샷을 저장할 수 없음). 이후 테스트는 이 스냅샷에서 시작할 수도, 지금처럼 실기기를 쓸 수도 있습니다.' },
      ],
    },
    {
      id: 'snapshots',
      title: '스냅샷(재설치·재로그인 생략)',
      intro: '스냅샷은 "준비된 시작점"입니다: 게임 설치 완료, 로그인 완료, 튜토리얼 완료. Android 컨테이너, Windows, Web에서 쓸 수 있으며 앱 워크스페이스의 "스냅샷" 탭에서 관리합니다.',
      steps: [
        { title: '저장되는 내용', body: 'Android 컨테이너: /data 전체. Windows: 설치 프로그램과 런처가 만든 파일과 레지스트리 설정. Web: 브라우저의 쿠키, localStorage, IndexedDB(이름과 개수만 표시하고 값은 표시하지 않음).' },
        { title: '자동 스냅샷', body: '깨끗한 상태로 시작한 테스트가 통과하면 "자동" 스냅샷을 저장하며, 같은 빌드는 최신 1개만 유지합니다. Windows는 게임 본체가 실행된 경우에도 저장해 수 GB의 재다운로드를 줄입니다.' },
        { title: '스냅샷에서 시작', body: '제출할 때 "시작점"에서 스냅샷을 고릅니다. Android와 Windows는 그 스냅샷의 빌드로 고정되고, Web은 기록된 URL과 웹 버전을 보여 줍니다. 플랫폼과 해상도가 맞는 스냅샷만 표시됩니다.' },
        { title: '통과 후 업데이트', body: '스냅샷에서 시작한 작업은 기본적으로 스냅샷을 덮어쓰지 않습니다(직접 준비한 로그인 상태 보호). 업데이트하려면 "테스트 통과 시 결과를 이 스냅샷에 다시 저장"을 선택하세요.' },
        { title: '수동 생성(예: Google 로그인)', body: '실행 모드에서 "스냅샷 만들기(수동 조작)"를 고르고 이름을 입력합니다. 테스트 케이스는 필요 없습니다. 환경이 준비되면 작업 화면에서 직접 로그인하고 "스냅샷으로 저장하고 종료"를 누르세요. 시간 제한은 기본 30분이며 누르지 않으면 저장하지 않습니다.' },
        { title: '이름 변경과 관리', body: '스냅샷 탭에서 이름 변경, 메모(Web은 웹 버전도), 내용 보기(파일 위치, 레지스트리 키, 쿠키 이름, 앱 패키지 등), 삭제를 할 수 있습니다. 편집한 자동 스냅샷은 수동으로 바뀌어 자동 저장으로 덮어쓰지 않습니다.' },
        { title: '주의', body: '스냅샷에는 로그인 자격 증명이 들어 있으며 테넌트 안에만 저장됩니다. 테스트 전용 계정을 사용하세요. Google은 자동화 브라우저의 로그인을 막을 수 있고, Android 컨테이너에는 Google Play 서비스가 없을 수 있습니다. 이 경우 Windows나 실기기를 사용하세요.' },
      ],
    },
    {
      id: 'takeover',
      title: '인계(수동 조작)',
      intro: '작업 중 언제든 직접 화면을 조작할 수 있습니다. AI는 일시 정지하고 모델을 호출하지 않습니다(모델 비용도 들지 않음).',
      steps: [
        { title: '켜기', body: '작업 화면의 실시간 화면에서 "인계"를 켜면 탭, 드래그, 키, 텍스트 입력이 그대로 기기로 전달됩니다.' },
        { title: 'AI에게 돌려주기', body: '끄면 AI가 현재 화면에서 이어서 진행합니다. 보고서는 AI 단계와 사람이 조작한 단계를 따로 집계합니다.' },
        { title: '테스트 케이스로 저장', body: '인계 중 조작은 기록되며, 작업 화면에서 다시 실행할 수 있는 테스트 케이스로 저장할 수 있습니다.' },
      ],
    },
  ],
  troubleshootAppend: [
    { title: 'PC / 웹 게임에서 AI가 어떤 키를 눌러야 할지 모름', body: '테스트 케이스의 "키 용도"에 게임의 키와 용도를 적습니다(예: right = 오른쪽으로 걷기, 1~3초 누르기, space = 점프). "자주 쓰는 설정"으로 한 세트를 넣고 고칠 수 있고, AI 초안 작성 시 AI가 게임의 조작 설명을 바탕으로 먼저 채웁니다. 작업 페이지 타임라인에 "키보드" 트랙이 있고, 재생할 때 화면 오른쪽 아래에 누른 키가 표시됩니다.' },
    { title: 'Google 로그인 실패', body: 'Web에서는 Google이 자동화 브라우저를 막을 수 있고, Android 컨테이너에는 Google Play 서비스가 없을 수 있습니다. Windows나 실기기에서 "스냅샷 만들기(수동 조작)"로 한 번 로그인해 저장하세요.' },
    { title: '스냅샷을 골랐는데 다시 설치됨', body: '스냅샷은 빌드와 해상도에 묶여 있어, 맞지 않으면 제출 시 거부되거나 클린 설치로 진행됩니다. 스냅샷 탭에서 버전과 환경 항목을 확인하세요.' },
  ],
};

const UPDATES: Record<Locale, GuideUpdate> = { 'zh-Hant': zhHant, en, 'zh-Hans': zhHans, ja, ko };

export function guideUpdate(locale: Locale): GuideUpdate {
  return UPDATES[locale] ?? en;
}
