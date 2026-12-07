# PlayAgent Windows 主機的主流程(在 GameLift 應用套件的 host.ps1 下載完 runner 之後,以 dot-source 執行)。
#
# 為什麼放在 runner 這包(_engine/runner/)而不是 GameLift 應用套件裡:
#   GameLift Streams 的 application 內容是建立時從 S3 快照的,改不了 —— 套件裡的東西每改一次
#   就要建一個新的 application、等它 READY、複製到每個地區、再關聯到 stream group(半小時起跳)。
#   這支腳本放在 runner 這包,跟 explorationRunner.mjs 一起由一般部署更新。
#
# 與 host.ps1 共用同一個 scope:Log / Status / Fail / FlushLog / UploadLog / RunInstaller /
# KillTree / GameExes,以及 $work $root $region $installTimeoutSec。
#
# 流程:
#   job.json → (快照還原 | baseline → 下載安裝檔 → 安裝)→ 挑啟動目標 → 跑 AI runner
#   → (符合條件就存快照)→ 收掉遊戲 → 上傳 log
# 快照設計見 agent/windowsSnapshot.mjs 開頭的說明。
# 本檔必須存成 UTF-8 with BOM:主機是 cp950,沒有 BOM 的中文腳本會解析失敗。

$node = Join-Path $root 'node\node.exe'
if (-not (Test-Path $node)) { Fail "套件缺少 node\node.exe" }
$snapJs = "$work\runner\windowsSnapshot.mjs"
$env:PA_SNAP_STATE = "$work\snap-baseline.json"

<#
  跑 windowsSnapshot.mjs 的一個子指令。stdout 最後一行是 JSON 結果,其他行進主機 log。
  參數全部走環境變數(PA_SNAP_*),不經命令列 —— 路徑裡的空白與中文不必處理引號。
#>
function Snap([string]$cmd) {
  if (-not (Test-Path $snapJs)) { return [pscustomobject]@{ ok = $false; reason = 'windowsSnapshot.mjs 不在 runner 裡' } }
  $lines = @(& $node $snapJs $cmd 2>&1 | ForEach-Object { "$_" })
  $json = $null
  for ($i = $lines.Count - 1; $i -ge 0; $i--) {
    if ($lines[$i].TrimStart().StartsWith('{')) { $json = $lines[$i]; $lines = @($lines | Select-Object -First $i); break }
  }
  foreach ($l in $lines) { if ($l.Trim()) { Log $l 'I' 'snapshot' } }
  if (-not $json) { return [pscustomobject]@{ ok = $false; reason = "沒有結果($cmd)" } }
  try { return ($json | ConvertFrom-Json) } catch { return [pscustomobject]@{ ok = $false; reason = "結果無法解析:$json" } }
}

<#
  安裝程式建在桌面 / 開始功能表的捷徑(.lnk)。
  
  捷徑比「目錄裡最大的 exe」可靠:它指的就是使用者平常點的那個東西,而且帶著啟動參數。
  實測(棕色塵埃2,BD2StarterSetup.exe):只把 Inno 安裝檔解開、直接跑 Browndust2Starter.exe,
  啟動器只會跳「실행 정보가 없습니다」(沒有執行資訊)—— 少的是安裝程式寫的設定與捷徑。
#>
function InstallerShortcuts([string]$under, [datetime]$since = [datetime]::MinValue) {
  $dirs = @(
    [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'),
    [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms')
  ) | Where-Object { $_ -and (Test-Path $_) }
  $sh = New-Object -ComObject WScript.Shell
  $out = @()
  foreach ($d in $dirs) {
    foreach ($f in @(Get-ChildItem $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue)) {
      # 只看安裝開始之後建的:系統本來就有幾十個捷徑(Edge、PowerShell、記事本…),
      # 不限時間的話「找不到遊戲的捷徑」會退成「挑到 Edge」。實測踩過。
      if ($f.LastWriteTime -lt $since -and $f.CreationTime -lt $since) { continue }
      try {
        $l = $sh.CreateShortcut($f.FullName)
        $t = [string]$l.TargetPath
        if (-not $t -or $t -notmatch '\.exe$' -or -not (Test-Path $t)) { continue }
        if ($under -and -not $t.StartsWith($under, [StringComparison]::OrdinalIgnoreCase)) { continue }
        if ((Split-Path $t -Leaf) -match '^(unins|uninstall)') { continue }
        $out += [pscustomobject]@{ lnk = $f.FullName; exe = $t; args = [string]$l.Arguments }
      } catch { }
    }
  }
  return $out
}

# 2) 任務設定:caseTask 等欄位在 job.json(可能很長,不走環境變數)
$task = ''
$job = $null
try {
  $null = Read-S3Object -BucketName $env:PA_BUCKET -Key "$($env:PA_PREFIX)/job.json" -File "$work\job.json" -Region $region
  $job = Get-Content "$work\job.json" -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($job.caseTask) { $task = [string]$job.caseTask }
  if (-not $env:PA_PKG -and $job.package) { $env:PA_PKG = [string]$job.package }
} catch { Log "job.json 讀取失敗(用預設任務):$_" }

Add-Type -AssemblyName System.Windows.Forms
$scr = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds

# ── 快照計畫 ─────────────────────────────────────────────────────────────
# API 在送出任務時決定「從哪一份還原、存到哪一份」(具名快照;見 infra/lambda/api/snapshots.ts),
# 寫在 job.json 的 snapshot.restore / snapshot.target。這裡不自己組 key。
#   target.on = pass    任務 pass(或自動快照時遊戲本體跑起來過)時存
#   target.on = request 手動建立快照:測試人員按「存成快照」才存
$artVer = if ($job) { [string]$job.artifactVersion } else { '' }
$appId = if ($job -and $job.appId) { [string]$job.appId } else { [string]$env:PA_APP }
$appPrefix = "tenants/$($env:PA_TENANT)/apps/$appId/"
# 只接受這個租戶、這個 App 底下的 key(job.json 被改壞也碰不到別人的資料)。
$inApp = { param($k) $k -and ([string]$k).StartsWith($appPrefix) -and ([string]$k) -notmatch '\.\.' }
$restoreBase = if ($job -and $job.snapshot -and $job.snapshot.restore -and (& $inApp $job.snapshot.restore.dataBase)) { [string]$job.snapshot.restore.dataBase } else { '' }
$target = if ($job -and $job.snapshot -and $job.snapshot.target -and (& $inApp $job.snapshot.target.dataBase)) { $job.snapshot.target } else { $null }
$snapUse = [bool]$restoreBase
$snapSave = [bool]$target
$targetOn = if ($target) { [string]$target.on } else { '' }
$snapBase = $restoreBase
$env:PA_SNAP_BASE = $restoreBase
$env:PA_SNAP_ARTIFACT = $artVer
Log "snapshot: restore=$restoreBase target=$(if ($target) { "$($target.dataBase) on=$targetOn kind=$($target.kind)" } else { '(不存)' })" 'I' 'snapshot'

# 3) 遊戲:快照還原,或從 artifactKey(artifacts/<id>/,裡面是 game.exe 安裝檔或 game.zip 免安裝)安裝
$game = $null
$launchArgs = ''
$restored = $false
if ($snapUse -and $snapBase) {
  Status 'running' '還原遊戲快照中(已安裝的遊戲檔案)'
  FlushLog
  $r = Snap 'restore'
  if ($r.ok -and $r.launch.exe -and (Test-Path ([string]$r.launch.exe))) {
    $restored = $true
    $game = Get-Item ([string]$r.launch.exe)
    $launchArgs = [string]$r.launch.args
    Log "snapshot: 已還原 $($r.files) 個檔案、$([math]::Round($r.totalBytes / 1MB)) MB、登錄 $($r.reg) 項,耗時 $($r.seconds)s(建於 $($r.createdAt),$($r.jobId))" 'I' 'snapshot'
  } else {
    Log "snapshot: 不使用快照($($r.reason)),改為完整安裝" 'I' 'snapshot'
  }
  FlushLog
}

<#
  關掉 IE 增強式安全性設定(IE ESC)。
  
  Windows Server 預設開著它,會擋掉所有網頁內容 —— 包括遊戲啟動器內嵌的 IE 網頁介面
  (MFC CDHtmlDialog / WebBrowser 控制項)。實測(棕色塵埃2 啟動器):一開就跳「IE 安全警告」,
  接著「Failed to run Brown Dust 2 Starter (WEB UI load failed)」,之後每次啟動都只剩
  「No execution information available」—— 啟動器根本沒有機會顯示安裝按鈕。
  一般玩家的 Windows 10/11 沒有這個設定,所以這是測試環境造成的差異,不是遊戲的問題。
  這台 session 是用完即丟的測試機,關掉它沒有長期風險。
#>
function DisableIeEsc {
  try {
    $ac = 'HKLM:\SOFTWARE\Microsoft\Active Setup\Installed Components'
    foreach ($id in '{A509B1A7-37EF-4b3f-8CFC-4F3A74704073}', '{A509B1A8-37EF-4b3f-8CFC-4F3A74704073}') {
      if (Test-Path "$ac\$id") { Set-ItemProperty -Path "$ac\$id" -Name IsInstalled -Value 0 -Type DWord -ErrorAction SilentlyContinue }
    }
    foreach ($fn in 'IEHardenLMSettings', 'IEHardenUser', 'IEHardenAdmin') {
      Start-Process -FilePath rundll32.exe -ArgumentList "iesetup.dll,$fn" -Wait -WindowStyle Hidden -ErrorAction SilentlyContinue
    }
    $zm = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings\ZoneMap'
    Remove-ItemProperty -Path $zm -Name IEHarden -ErrorAction SilentlyContinue
    $pol = 'HKLM:\SOFTWARE\Policies\Microsoft\Internet Explorer\Main'
    $null = New-Item -Path $pol -Force -ErrorAction SilentlyContinue
    Set-ItemProperty -Path $pol -Name DisableFirstRunCustomize -Value 1 -Type DWord -ErrorAction SilentlyContinue
    $left = (Get-ItemProperty -Path $zm -Name IEHarden -ErrorAction SilentlyContinue).IEHarden
    $adm = (Get-ItemProperty -Path "$ac\{A509B1A7-37EF-4b3f-8CFC-4F3A74704073}" -Name IsInstalled -ErrorAction SilentlyContinue).IsInstalled
    Log "IE 增強式安全性設定已關閉(Admin IsInstalled=$adm,ZoneMap IEHarden=$(if ($null -eq $left) { '無' } else { $left }))" 'I' 'install'
  } catch { Log "關閉 IE 增強式安全性設定失敗:$_" 'W' 'install' }
}
DisableIeEsc

<#
  安裝檔是哪一種(決定靜默參數)。看檔案本身的特徵字串,不靠某個工具「認不認得這個版本」:
  原本用 innoextract --info 判斷 Inno,但它不認得較新的 Inno(例:新楓之谷安裝檔是 6.3.0),
  於是被當成 NSIS 送 /S —— Inno 不認 /S,直接開出安裝精靈等人按,卡滿 10 分鐘。
  只讀前 16 MB 與最後 4 MB:特徵都在 PE 本體或附加資料的開頭,不必把幾 GB 的安裝檔讀進記憶體。
#>
function InstallerKind([string]$path) {
  $sigs = [ordered]@{
    inno          = @('Inno Setup Setup Data', 'Inno Setup Messages', 'InnoSetupLdrWindow')
    nsis          = @('Nullsoft Install System', 'NullsoftInst', 'nsis.sf.net')
    installshield = @('InstallShield')
    wixburn       = @('.wixburn', 'WixBundle')
    squirrel      = @('SquirrelSetup', 'Squirrel.Windows')
    advinst       = @('Advanced Installer')
    sevenzip      = @(';!@Install@!UTF-8!', '7-Zip SFX', '7zS.sfx')
  }
  try {
    $fs = [IO.File]::OpenRead($path)
    try {
      $head = New-Object byte[] ([Math]::Min($fs.Length, 16MB))
      $null = $fs.Read($head, 0, $head.Length)
      $tailLen = [int][Math]::Min([Math]::Max(0, $fs.Length - $head.Length), 4MB)
      $tail = New-Object byte[] $tailLen
      if ($tailLen -gt 0) { $null = $fs.Seek(-$tailLen, 'End'); $null = $fs.Read($tail, 0, $tailLen) }
    } finally { $fs.Dispose() }
    # Latin1 一對一對應位元組,ASCII 特徵字串可以直接用 IndexOf 找。
    $enc = [Text.Encoding]::GetEncoding(28591)
    $text = $enc.GetString($head) + $enc.GetString($tail)
    foreach ($k in $sigs.Keys) {
      foreach ($s in $sigs[$k]) { if ($text.IndexOf($s, [StringComparison]::Ordinal) -ge 0) { return $k } }
    }
  } catch { Log "判斷安裝檔類型失敗:$_" 'W' 'install' }
  return 'unknown'
}

<# 各類安裝程式的靜默參數(依序嘗試;不認識的類型把常見的都試一輪)。 #>
function SilentAttempts([string]$kind, [string]$file) {
  $dir = "$work\game"
  $inno = @{ label = 'Inno /VERYSILENT'; args = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', "/DIR=$dir") }
  $nsis = @{ label = 'NSIS /S'; args = @('/S', "/D=$dir") }  # /D= 一定要放最後
  $burn = @{ label = 'WiX Burn /quiet'; args = @('/quiet', '/norestart') }
  switch ($kind) {
    'inno' { return @($inno) }
    'nsis' { return @($nsis) }
    'installshield' { return @(@{ label = 'InstallShield /s /v/qn'; args = @('/s', '/v"/qn"') }) }
    'wixburn' { return @($burn) }
    'squirrel' { return @(@{ label = 'Squirrel --silent'; args = @('--silent') }) }
    'advinst' { return @(@{ label = 'Advanced Installer /exenoui /qn'; args = @('/exenoui', '/qn') }) }
    'sevenzip' { return @(@{ label = '7-Zip SFX -y'; args = @('-y', "-o$dir") }) }
    default { return @($nsis, $inno, $burn) }
  }
}

<# 裝好了嗎:我們的目錄出現 exe,或安裝程式在桌面 / 開始功能表建了新捷徑(裝到 Program Files 的那種)。 #>
function Installed([datetime]$since) {
  return ((GameExes).Count -gt 0) -or (@(InstallerShortcuts '' $since).Count -gt 0)
}

<#
  跑一次靜默安裝,等「結果」而不是等「程序」:
    - 安裝程式自己結束 → 回傳是否裝出東西
    - 已經裝出東西且連續兩輪不再變 → 收掉安裝程式(有些裝完不會退出,停在「完成」畫面)
    - 安裝程式有視窗、CPU 30 秒沒動、也還沒裝出東西 → 它在等人按(靜默參數沒被接受),
      不用等滿逾時,直接換下一種方式
#>
function RunInstallerUntilInstalled($att, [datetime]$since) {
  Log "嘗試靜默安裝($($att.label)):$($att.args -join ' ')" 'I' 'install'
  FlushLog
  $t0 = Get-Date
  $p = Start-Process -FilePath $file -ArgumentList $att.args -PassThru
  $null = $p.Handle
  $deadline = $t0.AddSeconds($installTimeoutSec)
  $stable = 0; $lastSig = ''; $idleSince = $null; $lastCpu = -1
  while ((Get-Date) -lt $deadline) {
    if ($p.WaitForExit(3000)) {
      $ok = Installed $since
      Log "安裝程式自行結束($($att.label))exit=$(try { $p.ExitCode } catch { '?' }) 耗時 $([int]((Get-Date) - $t0).TotalSeconds)s,$(if ($ok) { '已裝出東西' } else { '沒有裝出東西' })" 'I' 'install'
      FlushLog
      return $ok
    }
    $sig = "$((GameExes).Count)/$(@(InstallerShortcuts '' $since).Count)"
    if ($sig -ne '0/0' -and $sig -eq $lastSig) { $stable++ } else { $stable = 0 }
    $lastSig = $sig
    if ($stable -ge 2) {
      Log "安裝程式仍在執行但已裝出東西且穩定(exe/捷徑=$sig,耗時 $([int]((Get-Date) - $t0).TotalSeconds)s),視為完成並收掉它" 'I' 'install'
      KillTree $p; FlushLog
      return $true
    }
    # 等人按的偵測:整棵程序樹的 CPU 時間不動,而且有可見視窗。
    $tree = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -eq $p.Id -or $_.ParentProcessId -eq $p.Id })
    $cpu = 0.0
    $hasWin = $false
    foreach ($t in $tree) {
      $gp = Get-Process -Id $t.ProcessId -ErrorAction SilentlyContinue
      if ($gp) { $cpu += $gp.TotalProcessorTime.TotalSeconds; if ($gp.MainWindowHandle -ne 0) { $hasWin = $true } }
    }
    if ($hasWin -and $sig -eq '0/0' -and [math]::Abs($cpu - $lastCpu) -lt 0.2) {
      if (-not $idleSince) { $idleSince = Get-Date }
      elseif (((Get-Date) - $idleSince).TotalSeconds -ge 30) {
        Log "安裝程式開著視窗在等人操作($($att.label) 的靜默參數沒有被接受,耗時 $([int]((Get-Date) - $t0).TotalSeconds)s),換下一種方式" 'W' 'install'
        KillTree $p; Start-Sleep 2; FlushLog
        return $false
      }
    } else { $idleSince = $null }
    $lastCpu = $cpu
  }
  Log "安裝程式超過 $installTimeoutSec 秒沒有完成($($att.label)),終止" 'E' 'install'
  KillTree $p; FlushLog
  return $false
}

<#
  連子程序一起收(覆寫 host.ps1 的版本)。host.ps1 用的 Kill($true) 是 .NET 5+ 才有,
  主機的 PowerShell 5.1 會退回只殺父程序 —— Inno 的 setup.exe 一死,真正在跑的 *.tmp
  (以及它的「已成功安裝」對話框)還留在畫面上,AI 一開場就對著它。taskkill /T 會連整棵樹收掉。
#>
function KillTree($p) {
  # 但不殺遊戲目錄裡的程序:安裝程式「完成後啟動遊戲」開的那一份帶著正確的啟動參數
  # (棕色塵埃2 就是靠它),下面還要讀它的命令列。
  $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  $ids = New-Object System.Collections.Generic.HashSet[int]
  $null = $ids.Add([int]$p.Id)
  do {
    $added = 0
    foreach ($x in $all) { if ($ids.Contains([int]$x.ParentProcessId) -and $ids.Add([int]$x.ProcessId)) { $added++ } }
  } while ($added -gt 0)
  foreach ($x in $all) {
    if (-not $ids.Contains([int]$x.ProcessId)) { continue }
    $path = [string]$x.ExecutablePath
    if ($path -and $path.StartsWith("$work\game", [StringComparison]::OrdinalIgnoreCase)) { continue }
    try { Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue } catch { }
  }
}

<# C: 剩餘空間(GB)。啟動器型遊戲會在背景下載本體,磁碟滿了之後啟動器與 runner 都會壞。 #>
function FreeGB { try { [math]::Round((Get-PSDrive C).Free / 1GB, 1) } catch { -1 } }
$freeAtStart = FreeGB
Log "磁碟:C: 剩餘 $freeAtStart GB(主機類型:$(if ($env:PA_HOST_KIND) { $env:PA_HOST_KIND } else { 'gamelift' }))" 'I' 'host'

<#
  記下這個遊戲實際吃掉多少磁碟,下次送出時拿來建議磁碟大小(EC2 主機可調)。
  寫在 App 底下(tenants/<t>/apps/<appId>/windows-disk.json),只記數字。
  full = 磁碟在這次測試中被塞滿了(實際需求比 usedGb 還大)。
#>
function SaveDiskUsage {
  try {
    $free = FreeGB
    if ($freeAtStart -lt 0 -or $free -lt 0) { return }
    $used = [math]::Round([math]::Max(0, $freeAtStart - $free), 1)
    $rec = @{ usedGb = $used; full = ($free -lt 2); freeAtStartGb = $freeAtStart; hostKind = $(if ($env:PA_HOST_KIND) { $env:PA_HOST_KIND } else { 'gamelift' }); jobId = $env:PA_JOB; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress
    $appForDisk = if ($env:PA_APP) { $env:PA_APP } elseif ($job -and $job.appId) { [string]$job.appId } else { '' }
    if ($appForDisk -match '^[A-Za-z0-9_-]+$') {
      Write-S3Object -BucketName $env:PA_BUCKET -Key "tenants/$($env:PA_TENANT)/apps/$appForDisk/windows-disk.json" -Content $rec -ContentType 'application/json' -Region $region
      Log "磁碟用量:這次用掉約 $used GB(開始時剩 $freeAtStart GB,結束時剩 $free GB$(if ($free -lt 2) { ',磁碟已滿' }))" 'I' 'host'
    }
  } catch { Log "記錄磁碟用量失敗:$_" 'W' 'host' }
}

$interactive = $false
if (-not $restored) {
  # baseline:安裝之前記下已經存在的東西,之後新出現的就是這個遊戲的(快照的範圍)。
  $b = Snap 'baseline'
  if ($b.ok) { Log "snapshot: baseline 完成(資料夾 $($b.dirs) 項、登錄 $($b.reg) 項)" 'I' 'snapshot' }
  else { Log "snapshot: baseline 失敗($($b.reason)),這次不會建立快照" 'W' 'snapshot'; $snapSave = $false }
  try {
    $objs = @(Get-S3Object -BucketName $env:PA_BUCKET -KeyPrefix $env:PA_ARTIFACT_KEY -Region $region | Where-Object { $_.Key -match '\.(exe|zip)$' } | Sort-Object Size -Descending)
    if (-not $objs) { Fail "找不到遊戲檔(.exe / .zip):$env:PA_ARTIFACT_KEY" }
    $o = $objs[0]; $file = Join-Path "$work\dl" (Split-Path $o.Key -Leaf)
    $null = Read-S3Object -BucketName $env:PA_BUCKET -Key $o.Key -File $file -Region $region
    Log "downloaded $($o.Key) $([math]::Round($o.Size / 1MB)) MB"
    Status 'running' '遊戲下載完成,安裝中'
    FlushLog
    if ($file -match '\.zip$') {
      Expand-Archive -Path $file -DestinationPath "$work\game" -Force
      Log "zip 解開完成,找到 $((GameExes).Count) 個 exe" 'I' 'install'
      $kind = 'zip'; $installMethod = 'zip'
    } else {
      <#
        先真的跑安裝程式,解開只當退路。
        
        原本反過來(innoextract 優先:不需安裝、不需重開機)。對「裝完就能玩」的遊戲沒差,
        但啟動器型的遊戲需要安裝程式寫的設定、登錄與捷徑,只解開檔案的話啟動器起不來
        (棕色塵埃2 實測:「沒有執行資訊」,40 步全花在按 OK)。
        /DIR 指到我們的目錄,GameExes 才找得到;安裝程式不理 /DIR 的話,下面還會看捷徑。
      #>
      $kind = InstallerKind $file
      Log "安裝檔類型:$kind(依檔案內容特徵判斷)" 'I' 'install'
      $installStart = (Get-Date).AddSeconds(-5)
      $installed = $false
      foreach ($att in @(SilentAttempts $kind $file)) {
        if (RunInstallerUntilInstalled $att $installStart) { $installed = $true; $installMethod = $att.label; break }
        if (Installed $installStart) { $installed = $true; $installMethod = $att.label; break }
      }
      if (-not $installed -and $kind -eq 'inno') {
        # 退路:直接解開(innoextract 認得的舊版 Inno 才有用;新版會直接失敗,不影響後面的 AI 安裝)。
        $t0 = Get-Date
        & "$root\innoextract.exe" --silent --extract --output-dir "$work\game" $file 2>&1 | Out-String | Set-Variable ieOut
        Log "靜默安裝沒有裝出東西,試 innoextract 解開:耗時 $([int]((Get-Date) - $t0).TotalSeconds)s,解出 $((GameExes).Count) 個 exe $($ieOut -replace '\s+', ' ')" 'W' 'install'
        $installed = (GameExes).Count -gt 0
        if ($installed) { $installMethod = 'innoextract' }
      }
      if (-not $installed) {
        <#
          最後的通用退路:讓 AI 自己操作安裝精靈,跟真人一樣按「下一步 / 同意 / 安裝 / 完成」。
          靜默參數只是「常見」而不是保證(各家安裝程式、自製安裝器、要先登入的平台安裝器都有),
          沒有這條路,任何不支援靜默安裝的 exe 都測不了 —— 這正是「只能跑特定遊戲」的原因。
          裝好之後 runner(windowsClient)會從安裝程式新建的捷徑開遊戲。
        #>
        $interactive = $true
        $installMethod = 'ai-wizard'
        $game = Get-Item $file
        $launchArgs = ''
        $env:PA_INSTALLER = $file
        $env:PA_INSTALL_SINCE = $installStart.ToUniversalTime().ToString('o')
        Log '靜默安裝都沒有成功:改由 AI 操作安裝精靈(安裝完成後從新建的捷徑啟動遊戲)' 'W' 'install'
        Status 'running' '這個安裝檔不支援靜默安裝,改由 AI 操作安裝精靈'
        FlushLog
      }
    }
    # AI 操作安裝精靈:啟動目標就是安裝檔本身,遊戲 exe 等裝好後由 runner 從新捷徑找。
    if ($interactive) { throw [System.OperationCanceledException]::new('interactive') }
    # 遊戲執行檔:App 識別碼(相對路徑或檔名)> 安裝程式建的捷徑 > 最大的 exe(排除解除安裝 / 安裝 / crash 工具)
    $all = GameExes
    $since = if ($installStart) { $installStart } else { [datetime]::MinValue }
    $links = @(InstallerShortcuts "$work\game" $since)
    if ($links.Count -eq 0 -and $installStart) { $links = @(InstallerShortcuts '' $installStart) }
    foreach ($l in $links) { Log "捷徑:$($l.lnk) → $($l.exe) $($l.args)" 'I' 'install' }
    <#
      安裝程式自己啟動的程序(Inno 的 [Run] postinstall):它帶的參數就是正確的啟動方式。
      
      實測(棕色塵埃2):安裝程式裝完會自己開啟動器,而那一份才拿得到「執行資訊」;我們再用
      不帶參數的方式開一次,只會得到「already running」接著「No execution information」。
      所以把它的命令列記下來、收掉,讓 runner 用同一組參數重新開(之後的重開也一致)。
    #>
    $spawned = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
      $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$work\game", [StringComparison]::OrdinalIgnoreCase)
    })
    $spawnArgs = @{}
    foreach ($sp in $spawned) {
      $cl = [string]$sp.CommandLine
      $exeQ = [regex]::Escape($sp.ExecutablePath)
      $rest = ($cl -replace "^\s*`"?$exeQ`"?\s*", '').Trim()
      Log "安裝程式啟動了 $($sp.Name) pid=$($sp.ProcessId) 參數=[$rest]" 'I' 'install'
      $spawnArgs[$sp.ExecutablePath.ToLower()] = $rest
      try { Stop-Process -Id $sp.ProcessId -Force -ErrorAction SilentlyContinue } catch { }
    }
    if ($spawned.Count) { Start-Sleep 2 }
    if ($env:PA_PKG) {
      $lk = $links | Where-Object { (Split-Path $_.exe -Leaf) -ieq (Split-Path $env:PA_PKG -Leaf) } | Select-Object -First 1
      if ($lk) { $game = Get-Item $lk.exe; $launchArgs = $lk.args }
      if (-not $game) { $game = $all | Where-Object { $_.FullName -like "*\$($env:PA_PKG)" -or $_.Name -eq $env:PA_PKG } | Select-Object -First 1 }
    }
    if (-not $game -and $links.Count -gt 0) { $game = Get-Item $links[0].exe; $launchArgs = $links[0].args }
    Log "安裝出的 exe($($all.Count) 個):$(@($all | Sort-Object Length -Descending | Select-Object -First 12 | ForEach-Object { "$($_.Name)($([math]::Round($_.Length / 1MB, 1))MB)" }) -join ', ')" 'I' 'install'
    if (-not $game) {
      <#
        沒有捷徑、也沒有指定識別碼:不要只挑「最大的 exe」。
        實測(新楓之谷 = Gamania Games Manager):最大的是 GGMWebStart.exe,它只在網頁呼叫時才有用,
        單獨啟動不開任何視窗 → AI 對著全黑畫面 12 步後停止。
        改成「試開候選、留第一個真的開出視窗的」:名稱像輔助程式的排後面,其餘依大小;最多試 5 個。
      #>
      $aux = 'unins|setup|crash|redist|vc_|dxsetup|helper|webstart|service|agent|update|patch|report|elevat|broker|cefsub|renderer|install'
      $cands = @($all | Sort-Object @{ Expression = { if ($_.Name -match $aux) { 1 } else { 0 } } }, @{ Expression = 'Length'; Descending = $true } | Select-Object -First 5)
      foreach ($c in $cands) {
        $before = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object Id)
        try { $pp = Start-Process -FilePath $c.FullName -WorkingDirectory $c.DirectoryName -PassThru -ErrorAction Stop } catch { Log "試開 $($c.Name) 失敗:$_" 'W' 'install'; continue }
        $win = $null
        for ($k = 0; $k -lt 10 -and -not $win; $k++) {
          Start-Sleep 2
          # 視窗可能是它開的另一個程序(啟動器交棒):看這次新出現、且有可見主視窗的程序。
          $win = Get-Process -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id -and $_.MainWindowHandle -ne 0 -and $_.ProcessName -notmatch '^(explorer|conhost|WerFault)$' } | Select-Object -First 1
        }
        Log "試開 $($c.Name):$(if ($win) { "開出視窗「$($win.MainWindowTitle)」($($win.ProcessName))" } else { '20 秒內沒有任何視窗' })" 'I' 'install'
        Get-Process -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id -and $_.Path -and $_.Path -notmatch '\\Windows\\' } | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep 2
        if ($win) { $game = $c; break }
      }
      if (-not $game) {
        $game = $cands | Select-Object -First 1
        if ($game) { Log "候選都沒有開出視窗,先用 $($game.Name)(可能要從網頁或其他程式帶參數啟動)" 'W' 'install' }
      }
    }
    # 捷徑沒有給參數、而安裝程式啟動同一個 exe 時有帶 → 用安裝程式那組。
    if ($game -and -not $launchArgs -and $spawnArgs.ContainsKey($game.FullName.ToLower()) -and $spawnArgs[$game.FullName.ToLower()]) {
      $launchArgs = $spawnArgs[$game.FullName.ToLower()]
      Log "啟動參數取自安裝程式啟動的那一份:[$launchArgs]" 'I' 'install'
    }
  } catch [System.OperationCanceledException] {
    # 上面刻意跳出:進 AI 安裝模式,$game 已設成安裝檔。
  } catch { Fail "安裝遊戲失敗:$_" }
}
if (-not $game) { Fail '安裝後找不到遊戲執行檔' }
Log "game exe=$($game.FullName) args=$launchArgs restored=$restored interactive=$interactive"
<#
  記下「這個安裝檔在主機上實際怎麼裝、開的是哪個 exe」,寫在版本自己的資料夾(artifacts/<id>/host-info.json)。
  版本頁的「安裝檔資訊」讀它:使用者才看得到安裝檔類型、用了哪種靜默參數、最後啟動的是哪個執行檔。
  快照還原的那次沒有安裝,不覆寫。寫不進去不影響測試。
#>
if (-not $restored -and $env:PA_ARTIFACT_KEY -match '^tenants/[A-Za-z0-9_-]+/artifacts/[A-Za-z0-9_-]+/$') {
  try {
    $exeList = @(GameExes)
    $gameRel = if ($game.FullName.StartsWith("$work\game\", [StringComparison]::OrdinalIgnoreCase)) { $game.FullName.Substring("$work\game\".Length) } else { $game.FullName }
    $hi = [ordered]@{
      jobId = $env:PA_JOB; at = (Get-Date).ToUniversalTime().ToString('o')
      installerKind = $(if ($kind) { [string]$kind } else { 'unknown' })
      method = $(if ($installMethod) { [string]$installMethod } else { '' })
      interactive = [bool]$interactive
      gameExe = $(if ($interactive) { '' } else { $gameRel })
      gameArgs = $(if ($interactive) { '' } else { [string]$launchArgs })
      exeCount = $exeList.Count
      exes = @($exeList | Sort-Object Length -Descending | Select-Object -First 12 | ForEach-Object {
        $rel = if ($_.FullName.StartsWith("$work\game\", [StringComparison]::OrdinalIgnoreCase)) { $_.FullName.Substring("$work\game\".Length) } else { $_.FullName }
        [ordered]@{ path = $rel; bytes = $_.Length; version = [string]$_.VersionInfo.FileVersion; product = [string]$_.VersionInfo.ProductName }
      })
    } | ConvertTo-Json -Depth 4 -Compress
    Write-S3Object -BucketName $env:PA_BUCKET -Key "$($env:PA_ARTIFACT_KEY)host-info.json" -Content $hi -ContentType 'application/json' -Region $region
  } catch { Log "寫安裝資訊失敗(不影響測試):$_" 'W' 'install' }
}
$installedOut = "$work\installed-game.json"
if (-not $interactive -and -not $restored -and $task) {
  # 安裝已經由主機自動完成:案例若寫「找到並執行安裝檔」,AI 會去桌面找一個已經不存在的安裝檔。
  $task = "【說明】這個遊戲的安裝檔已經由系統自動執行並安裝完成,畫面上是安裝後開啟的 $($game.Name)。案例中「找到 / 執行安裝檔、完成安裝」的部分已完成,直接從目前畫面繼續驗證其餘項目,不要去桌面或檔案總管找安裝檔。`n$task"
}
if ($interactive) {
  $env:PA_INSTALLED_OUT = $installedOut
  # 不管案例寫什麼,先把安裝做完:安裝精靈畫面上 AI 才知道「下一步」是該按的。
  $prefix = '【前置】畫面上是這個遊戲的安裝程式(它不支援自動安裝)。請像一般使用者一樣完成安裝:同意授權條款、使用預設安裝位置、按「下一步 / 安裝 / 完成」。如果有「安裝完成後啟動遊戲」的選項就保持勾選。安裝完成、遊戲或啟動器開起來之後,再進行下面的測試內容。'
  $task = if ($task) { "$prefix`n$task" } else { $prefix }
}
UploadLog

# 4) AI runner(PA_DRIVER=windows:截圖 / 滑鼠鍵盤走 WinHelper.cs)
$env:PA_DRIVER = 'windows'
$env:PA_PLATFORM = 'windows'
$env:PA_PKG = $game.FullName
$env:PA_PKG_ARGS = $launchArgs
if ($task) { $env:PA_TASK = $task }
<#
  顯示卡名稱:EC2 GPU 主機有兩張(Microsoft Basic Display Adapter + NVIDIA),取第一張會標成
  「Basic Display Adapter」,報告上的裝置型號就錯了。優先取 NVIDIA / AMD / Intel 的那張。
#>
$vcs = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue)
$gpuVc = $vcs | Where-Object { $_.Name -match 'NVIDIA|AMD|Radeon|Intel' } | Select-Object -First 1
$gpu = if ($gpuVc) { [string]$gpuVc.Name } else { '' }
if (-not $gpu) {
  # 驅動沒載入時 NVIDIA 卡不會出現在 Win32_VideoController(只剩 Basic Display / AWS Indirect Display)。
  # 實測 g5.xlarge:A10G 的 PnP 狀態 Error、問題碼 18。照實標出來,不要標成虛擬顯示卡的名字。
  $nv = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like 'PCI\VEN_10DE*' } | Select-Object -First 1
  if ($nv) {
    $code = (Get-PnpDeviceProperty -InstanceId $nv.InstanceId -KeyName DEVPKEY_Device_ProblemCode -ErrorAction SilentlyContinue).Data
    $gpu = "NVIDIA GPU(驅動未載入,問題碼 $code)"
    Log "NVIDIA 顯示卡沒有載入驅動($($nv.FriendlyName),$($nv.InstanceId),問題碼 $code):這次沒有 GPU 加速,即時影片改用 CPU 擷取" 'W' 'host'
  } else {
    $gpuVc = $vcs | Where-Object { $_.Name -notmatch 'Basic Display|Basic Render|Remote Display|Indirect Display|DCV|Virtual' } | Select-Object -First 1
    if (-not $gpuVc) { $gpuVc = $vcs | Select-Object -First 1 }
    $gpu = [string]$gpuVc.Name
  }
}
$env:PA_DEVICE_MODEL = "Windows Server 2022 · $gpu · $($scr.Width)x$($scr.Height)"
Log "display $($scr.Width)x$($scr.Height) gpu=$gpu (顯示卡:$(@($vcs | ForEach-Object { $_.Name }) -join ' / '))"
if (Test-Path "$root\im\magick.exe") { $env:PA_MAGICK = "$root\im\magick.exe" } else { Log 'ImageMagick 不在套件內:座標校正 / pHash 會停用' }
# ffmpeg:即時影片(ddagrab + NVENC 擷取桌面,2 秒一段)。缺少就只有 2fps 截圖串流。
if (Test-Path "$root\ff\ffmpeg.exe") { $env:PA_FFMPEG = "$root\ff\ffmpeg.exe" } else { Log 'ffmpeg 不在套件內:即時影片會停用,只有截圖串流' }
$startMsg = if ($restored) { "已從快照還原遊戲($($game.Name)),AI 測試啟動中" } else { "遊戲已安裝($($game.Name)),AI 測試啟動中" }
Status 'running' $startMsg
$rp = Start-Process -FilePath $node -ArgumentList "`"$work\runner\explorationRunner.mjs`"" -WorkingDirectory "$work\runner" -NoNewWindow -PassThru -RedirectStandardOutput "$work\runner.out.log" -RedirectStandardError "$work\runner.err.log"
# 先碰一次 .Handle 把句柄留住,否則程序結束後讀 ExitCode 會是空值(見 host.ps1 的同一段)。
$null = $rp.Handle
Log "runner 已啟動 pid=$($rp.Id)" 'I' 'runner'
while (-not $rp.WaitForExit(30000)) { FlushLog }
$runnerExit = try { "$($rp.ExitCode)" } catch { '?' }
Log "runner 結束 exit=$runnerExit" 'I' 'runner'
try {
  # -Encoding UTF8 不能省:runner 的訊息是中文,用預設編碼讀會變成亂碼。
  $errTail = @(Get-Content "$work\runner.err.log" -Tail 120 -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -and $_.Trim() })
  if ($errTail.Count -gt 0) {
    Log "runner stderr 尾段($($errTail.Count) 行):" 'E' 'runner'
    foreach ($line in $errTail) { Log $line 'E' 'runner' }
  }
} catch { Log "讀取 runner.err.log 失敗:$_" 'W' 'runner' }
FlushLog
foreach ($pair in @(@('runner.out.log', 'runner.log'), @('runner.err.log', 'runner.err.log'))) {
  try {
    Copy-Item "$work\$($pair[0])" (Join-Path $glsLogDir $pair[1]) -Force
    Write-S3Object -BucketName $env:PA_BUCKET -Key "$($env:PA_PREFIX)/$($pair[1])" -File "$work\$($pair[0])" -Region $region
  } catch { Log "upload $($pair[0]) failed: $_" }
}
# runner 沒寫終態才補 error(已有終態不覆蓋)
$finalState = ''
try {
  $null = Read-S3Object -BucketName $env:PA_BUCKET -Key "$($env:PA_PREFIX)/status.json" -File "$work\st.json" -Region $region
  $finalState = [string](Get-Content "$work\st.json" -Raw | ConvertFrom-Json).state
  if ($finalState -eq 'running') {
    $free = FreeGB
    # 最常見的原因是磁碟滿了(啟動器在背景下載遊戲本體):直接講出來,不要只說「沒有寫入結果」。
    $why = if ($free -ge 0 -and $free -lt 2) { "測試主機磁碟已滿(C: 只剩 $free GB),通常是遊戲啟動器在背景下載本體;這台主機放不下完整遊戲。" } else { "見主機 log 的 runner stderr 尾段。(C: 剩餘 $free GB)" }
    Status 'error' "runner 結束(exit $runnerExit)但沒有寫入結果:$why"
    $finalState = 'error'
  }
} catch { Log "status check failed: $_" }

# AI 安裝模式:runner 找到的遊戲才是快照的啟動目標;沒找到(沒裝完)就不存快照 ——
# 存一份「只有安裝程式」的快照沒有意義,還原後一樣要重裝。
if ($interactive) {
  $ig = $null
  try { if (Test-Path $installedOut) { $ig = Get-Content $installedOut -Raw -Encoding UTF8 | ConvertFrom-Json } } catch { }
  if ($ig -and $ig.exe -and (Test-Path ([string]$ig.exe))) {
    $game = Get-Item ([string]$ig.exe)
    $launchArgs = [string]$ig.args
    Log "AI 安裝完成:遊戲 = $($game.FullName) $launchArgs" 'I' 'install'
  } else {
    Log 'AI 安裝模式結束時還沒偵測到裝好的遊戲,這次不建立快照' 'W' 'install'
    $snapSave = $false
  }
}

# 5) 快照
<#
  什麼時候存:
    - 任務 pass(與 Android 相同:那一刻的狀態至少是能用的);或
    - 遊戲本體真的跑起來過:啟動器以外、從遊戲目錄啟動的程序還在。
  第二條是 Windows 才有的。啟動器型的遊戲最貴的就是第一次下載,而 case 卡在登入畫面
  (沒有測試帳號)時不會 pass —— 只看 pass 的話,每一次都要重新下載好幾 GB。
  但只跑了啟動器、遊戲還沒裝好的狀態不存:那份快照還原後照樣要重新下載,卻看起來跟完整的一樣。
  
  注意:這一段不可以寫 status。測試結果在 runner 結束時就定案了,快照只是副產物;
  寫 running 會讓任務永遠停在「執行中」(Android 那邊踩過,見 emulator-snapshot.md)。
#>
$gameRoots = @("$work\game")
if ($restored) { $gameRoots += @($r.roots) }
elseif ($snapSave) {
  $d = Snap 'diff'
  if ($d.ok) { $gameRoots += @($d.dirs) }
}
$gameRoots = @($gameRoots | Where-Object { $_ })
$launcherName = $game.BaseName
$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $p = $_.Path
  $p -and ($gameRoots | Where-Object { $_ -and $p.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) })
})
$gameRan = @($procs | Where-Object { $_.ProcessName -ine $launcherName -and $_.ProcessName -notmatch 'unins|setup|crash|report|helper|update|patch' })
Log "遊戲目錄裡的程序:$(@($procs | ForEach-Object { "$($_.ProcessName)($($_.Path))" }) -join ', ')" 'I' 'snapshot'
# 手動建立快照:只有測試人員真的按了「存成快照」才存(時間到自動結束的不存)。
$snapReq = $false
if ($targetOn -eq 'request') {
  try { $snapReq = @(Get-S3Object -BucketName $env:PA_BUCKET -KeyPrefix "$($env:PA_PREFIX)/snapshot-request.json" -Region $region).Count -gt 0 } catch { }
}
$shouldSave = $false
if ($snapSave) {
  if ($targetOn -eq 'request') { $shouldSave = $snapReq -and $finalState -eq 'pass' }
  # AI 準備環境:AI 宣告準備好了(pass)就存;沒走到那一步但遊戲本體跑起來過也存 ——
  # 啟動器下載了幾十 GB 之後中途結束(時間到、卡在登入),那份下載不能白費。
  elseif ($target.prepare) { $shouldSave = ($finalState -eq 'pass') -or ($gameRan.Count -gt 0) }
  elseif ($restored) { $shouldSave = $finalState -eq 'pass' }  # 從快照開始且勾了「pass 後更新這份快照」
  else { $shouldSave = ($finalState -eq 'pass') -or ([string]$target.kind -eq 'auto' -and $gameRan.Count -gt 0) }
}
if ($shouldSave -and $restored) {
  # 從快照起跑:還原的東西都在 baseline 裡了 → diff 只會找到這次新增的;範圍改用還原時的根目錄。
  # 遊戲在這次自己更新過(啟動器的增量更新)也沒關係:重存只傳有變的檔案。
  $null = Snap 'baseline'
}
if (-not $shouldSave) {
  Log "snapshot: 不建立(target=$(if ($target) { $target.dataBase } else { '無' }) on=$targetOn 已按存檔=$snapReq state=$finalState restored=$restored 遊戲本體執行過=$($gameRan.Count -gt 0))" 'I' 'snapshot'
} else {
  Log "snapshot: 開始建立(state=$finalState,遊戲本體程序:$(@($gameRan | ForEach-Object ProcessName) -join ', '))" 'I' 'snapshot'
  FlushLog
  # 先等網路靜止:啟動器可能還在背景下載。下載到一半的快照還原後照樣要重新下載,
  # 但跟完整的長得一模一樣(大小、檔名都看不出來)。連續兩次 < 150 KB/s 才算完,上限 10 分鐘。
  $quiet = 0; $waited = 0; $prevRx = $null
  while ($waited -lt 600) {
    $rx = [long](@(Get-NetAdapterStatistics -ErrorAction SilentlyContinue) | Measure-Object -Property ReceivedBytes -Sum).Sum
    if ($null -ne $prevRx) {
      $bps = ($rx - $prevRx) / 5
      if ($bps -lt 150000) { $quiet++ } else { $quiet = 0 }
      if ($quiet -ge 2) { break }
      if ($waited % 60 -eq 0) { Log "snapshot: 等下載結束($([math]::Round($bps / 1MB, 2)) MB/s,已等 $waited 秒)" 'I' 'snapshot'; FlushLog }
    }
    $prevRx = $rx
    Start-Sleep 5; $waited += 5
  }
  Log "snapshot: 網路已靜止,開始打包(等了 $waited 秒)" 'I' 'snapshot'
  # 程序要先收掉:開著的檔案可能被鎖住,或還在寫(存檔、設定)。
  foreach ($p in $procs) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { } }
  Start-Sleep 3
  # 一定要納入的位置:解開 / 安裝的目錄;重存時再加上還原的那些位置(都在 baseline 裡,diff 找不到)。
  $env:PA_SNAP_EXTRA = ($gameRoots -join ';')
  $env:PA_SNAP_EXTRA_REG = if ($restored) { (@($r.regKeys) -join ';') } else { '' }
  # 我們自己的東西(runner、下載的安裝檔、log)不要進快照。
  $env:PA_SNAP_EXCLUDE = (@("$work\runner", "$work\dl", $root) -join ';')
  $env:PA_SNAP_LAUNCH_EXE = $game.FullName
  $env:PA_SNAP_LAUNCH_ARGS = $launchArgs
  # 存到計畫指定的那一份(可能跟還原的不同:例如從 A 開始、手動存成新的 B)。
  $env:PA_SNAP_BASE = [string]$target.dataBase
  $s = Snap 'save'
  if ($s.ok) {
    Log "snapshot: 已建立 $($target.dataBase).json —— $($s.files) 個檔案、$([math]::Round($s.totalBytes / 1MB)) MB(上傳 $([math]::Round($s.uploadedBytes / 1MB)) MB、沿用 $($s.reused) 個、清掉舊檔 $($s.removed) 個)、登錄 $($s.reg) 項,耗時 $($s.seconds)s" 'I' 'snapshot'
    # 快照記錄(快照分頁列的、送出任務時選的那一筆):資料存好之後才寫。
    $env:PA_SNAP_SIZE = [string]$s.totalBytes
    $env:PA_SNAP_FILES = [string]$s.files
    $rec = @(& $node "$work\runner\snapshotRecord.mjs" 2>&1 | ForEach-Object { "$_" }) | Select-Object -Last 1
    Log "snapshot: 記錄 $rec" 'I' 'snapshot'
  } else {
    Log "snapshot: 建立失敗($($s.reason))" 'W' 'snapshot'
  }
}

SaveDiskUsage
# 結束遊戲 → 應用結束 → stream session 結束(停止計費)
foreach ($p in $procs) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { } }
Get-Process -Name $game.BaseName -ErrorAction SilentlyContinue | Stop-Process -Force
UploadLog
exit 0
