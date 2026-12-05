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
    } else {
      <#
        先真的跑安裝程式,解開只當退路。
        
        原本反過來(innoextract 優先:不需安裝、不需重開機)。對「裝完就能玩」的遊戲沒差,
        但啟動器型的遊戲需要安裝程式寫的設定、登錄與捷徑,只解開檔案的話啟動器起不來
        (棕色塵埃2 實測:「沒有執行資訊」,40 步全花在按 OK)。
        /DIR 指到我們的目錄,GameExes 才找得到;安裝程式不理 /DIR 的話,下面還會看捷徑。
      #>
      $ieInfo = (& "$root\innoextract.exe" --info $file 2>&1 | Out-String)
      $isInno = $ieInfo -match 'Inspecting'
      Log "安裝檔類型:$(if ($isInno) { 'Inno Setup' } else { '非 Inno(試 NSIS 參數)' }) $(($ieInfo -split "`n" | Select-Object -First 1).Trim())" 'I' 'install'
      $timedOut = $false
      $installStart = (Get-Date).AddSeconds(-5)
      if ($isInno) {
        if (-not (RunInstaller $file @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', "/DIR=$work\game") 'Inno /VERYSILENT')) { $timedOut = $true }
      } else {
        if (-not (RunInstaller $file @('/S', "/D=$work\game") 'NSIS /S')) { $timedOut = $true }
      }
      if ((GameExes).Count -eq 0 -and @(InstallerShortcuts '' $installStart).Count -eq 0 -and $isInno) {
        # 退路:直接解開(安裝程式要互動、要提權、或直接失敗時)。
        $t0 = Get-Date
        & "$root\innoextract.exe" --silent --extract --output-dir "$work\game" $file 2>&1 | Out-String | Set-Variable ieOut
        Log "安裝沒有裝出東西,改用 innoextract 解開:耗時 $([int]((Get-Date) - $t0).TotalSeconds)s,解出 $((GameExes).Count) 個 exe $($ieOut -replace '\s+', ' ')" 'W' 'install'
      }
      if ((GameExes).Count -eq 0 -and @(InstallerShortcuts '' $installStart).Count -eq 0) {
        if ($timedOut) {
          Fail "安裝程式卡住(超過 $installTimeoutSec 秒無反應,已終止)。這個安裝檔可能需要互動或提權;改上傳免安裝的 .zip 可直接跳過安裝。詳見主機 log。"
        }
        Fail '安裝程式已結束但沒有裝出任何執行檔(靜默參數可能不被支援)。改上傳免安裝的 .zip 可直接跳過安裝。詳見主機 log。'
      }
    }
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
    if (-not $game) { $game = $all | Where-Object { $_.Name -notmatch 'unins|setup|crash|redist|vc_|dxsetup|helper|launcher' } | Sort-Object Length -Descending | Select-Object -First 1 }
    # 捷徑沒有給參數、而安裝程式啟動同一個 exe 時有帶 → 用安裝程式那組。
    if ($game -and -not $launchArgs -and $spawnArgs.ContainsKey($game.FullName.ToLower()) -and $spawnArgs[$game.FullName.ToLower()]) {
      $launchArgs = $spawnArgs[$game.FullName.ToLower()]
      Log "啟動參數取自安裝程式啟動的那一份:[$launchArgs]" 'I' 'install'
    }
  } catch { Fail "安裝遊戲失敗:$_" }
}
if (-not $game) { Fail '安裝後找不到遊戲執行檔' }
Log "game exe=$($game.FullName) args=$launchArgs restored=$restored"
UploadLog

# 4) AI runner(PA_DRIVER=windows:截圖 / 滑鼠鍵盤走 WinHelper.cs)
$env:PA_DRIVER = 'windows'
$env:PA_PLATFORM = 'windows'
$env:PA_PKG = $game.FullName
$env:PA_PKG_ARGS = $launchArgs
if ($task) { $env:PA_TASK = $task }
$gpu = (Get-CimInstance Win32_VideoController | Select-Object -First 1).Name
$env:PA_DEVICE_MODEL = "Windows Server 2022 · $gpu · $($scr.Width)x$($scr.Height)"
Log "display $($scr.Width)x$($scr.Height) gpu=$gpu"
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
  if ($finalState -eq 'running') { Status 'error' "runner 結束(exit $runnerExit)但沒有寫入結果,見主機 log 的 runner stderr 尾段"; $finalState = 'error' }
} catch { Log "status check failed: $_" }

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

# 結束遊戲 → 應用結束 → stream session 結束(停止計費)
foreach ($p in $procs) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { } }
Get-Process -Name $game.BaseName -ErrorAction SilentlyContinue | Stop-Process -Force
UploadLog
exit 0
