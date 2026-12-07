# Windows 主機 helper 程序:載入 WinHelper.cs,從 stdin 一行一個 JSON 指令,stdout 一行一個 JSON 回應。
# 由 windowsClient.mjs 啟動(必須在互動式桌面的 session 裡執行,才有畫面與輸入)。
# 指令:{ "id":1, "cmd":"shot|click|drag|type|key|size|launch|kill|running|foreground|fgname|focus|rect|audio", ... }
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -Path (Join-Path $PSScriptRoot 'WinHelper.cs') -ReferencedAssemblies System.Drawing
[WinHelper]::Init()
$stdout = [Console]::Out
$stdout.WriteLine((@{ id = 0; ok = $true; result = @{ ready = $true; width = [WinHelper]::Width; height = [WinHelper]::Height } } | ConvertTo-Json -Compress))
$stdout.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    $a = $req
    $result = switch ($req.cmd) {
      'shot' { [WinHelper]::Shot() }
      'size' { @{ width = [WinHelper]::Width; height = [WinHelper]::Height } }
      'click' { if ([string]$a.button -eq 'right') { [WinHelper]::RightClick([int]$a.x, [int]$a.y) } else { [WinHelper]::Click([int]$a.x, [int]$a.y) }; $true }
      'dclick' { [WinHelper]::DoubleClick([int]$a.x, [int]$a.y); $true }
      'wheel' { [WinHelper]::Wheel([int]$a.x, [int]$a.y, [int]$a.notches); $true }
      'path' { [WinHelper]::PathDrag([int[]]@($a.xs), [int[]]@($a.ys), [int]$a.ms); $true }
      'drag' { [WinHelper]::Drag([int]$a.x, [int]$a.y, [int]$a.x2, [int]$a.y2, [int]$a.ms); $true }
      'type' { [WinHelper]::TypeText([string]$a.text); $true }
      'key' { $hold = if ($a.ms) { [int]$a.ms } else { 80 }; [WinHelper]::Key([int]$a.vk, $hold); $true }
      'launch' {
        # args:安裝程式建的捷徑可能帶啟動參數(啟動器少了它會說「沒有執行資訊」)。
        $sp = @{ FilePath = [string]$a.exe; WorkingDirectory = (Split-Path ([string]$a.exe)); PassThru = $true }
        if ($a.args) { $sp.ArgumentList = [string]$a.args }
        $p = Start-Process @sp
        $p.Id
      }
      # AI 操作安裝精靈時:找出 since 之後安裝程式裝出來的遊戲。
      #   1) 桌面 / 開始功能表新建的捷徑(帶啟動參數,最可靠)
      #   2) 沒有捷徑:Program Files / LocalAppData\Programs 下新建的資料夾裡最大的 exe
      'installed' {
        $since = [datetime]::Parse([string]$a.since).ToLocalTime()
        $skip = '^(unins|uninstall|setup|install|update|crash|vc_?redist|dxsetup)'
        $found = @()
        $sh = New-Object -ComObject WScript.Shell
        $dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms')) | Where-Object { $_ -and (Test-Path $_) }
        foreach ($d in $dirs) {
          foreach ($f in @(Get-ChildItem $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue)) {
            if ($f.LastWriteTime -lt $since -and $f.CreationTime -lt $since) { continue }
            try {
              $l = $sh.CreateShortcut($f.FullName)
              $t = [string]$l.TargetPath
              if ($t -match '\.exe$' -and (Test-Path $t) -and (Split-Path $t -Leaf) -notmatch $skip) {
                $found += @{ exe = $t; args = [string]$l.Arguments; via = $f.FullName }
              }
            } catch { }
          }
        }
        if ($found.Count -eq 0) {
          $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, (Join-Path $env:LOCALAPPDATA 'Programs')) | Where-Object { $_ -and (Test-Path $_) }
          foreach ($r in $roots) {
            foreach ($d in @(Get-ChildItem $r -Directory -ErrorAction SilentlyContinue | Where-Object { $_.CreationTime -ge $since })) {
              $exe = @(Get-ChildItem $d.FullName -Recurse -Filter *.exe -ErrorAction SilentlyContinue | Where-Object { $_.Name -notmatch $skip } | Sort-Object Length -Descending) | Select-Object -First 1
              if ($exe) { $found += @{ exe = $exe.FullName; args = ''; via = $d.FullName } }
            }
          }
        }
        ,$found
      }
      # 所有實體網卡的累計接收位元組(判斷「啟動器還在下載」,見 agent/downloadProbe.mjs)。
      'netrx' { [long](@(Get-NetAdapterStatistics -ErrorAction SilentlyContinue) | Measure-Object -Property ReceivedBytes -Sum).Sum }
      'kill' { Get-Process -Name ([string]$a.name) -ErrorAction SilentlyContinue | Stop-Process -Force; $true }
      'running' { [bool](Get-Process -Name ([string]$a.name) -ErrorAction SilentlyContinue) }
      'foreground' { [WinHelper]::IsForeground([string]$a.name) }
      'fgname' { [WinHelper]::ForegroundName() }
      'focus' { [WinHelper]::Focus([string]$a.name) }
      'rect' { [WinHelper]::WindowRect([string]$a.name) }
      # 音量取樣:回一個 JSON 字串(由 C# 自己組),這裡原樣帶回不要再包一層。
      'audio' { [WinHelper]::AudioSample([int]$a.ms) }
      # 音訊鏈自我檢查:自己播一段正弦波,看音量表會不會動(只在遊戲啟動前跑)。
      'audiotest' { [WinHelper]::AudioSelfTest() }
      # 音訊診斷:列出所有輸出端點與程序層級 session,播測試音前後各量一輪(自我檢查失敗時才跑)。
      'audiodiag' { [WinHelper]::AudioDiagnose() }
      # 整場錄影的聲音軌:WASAPI loopback 錄到 WAV(windowsRecorder.mjs 再與畫面合成 mp4)。
      'recstart' { [LoopbackRecorder]::Start([string]$a.path) }
      'recstop' { [LoopbackRecorder]::Stop() }
      # 程序狀態快照(每步一次,進「完整日誌」):CPU、記憶體、執行緒、控制代碼、是否無回應。
      'procinfo' {
        $names = @($a.names)
        $out = @()
        foreach ($n in $names) {
          foreach ($p in @(Get-Process -Name ([string]$n) -ErrorAction SilentlyContinue)) {
            $out += @{ name = $p.ProcessName; pid = $p.Id; cpuSec = [math]::Round($p.TotalProcessorTime.TotalSeconds, 2); wsMB = [math]::Round($p.WorkingSet64 / 1MB, 1); privMB = [math]::Round($p.PrivateMemorySize64 / 1MB, 1); threads = $p.Threads.Count; handles = $p.HandleCount; responding = $p.Responding; title = $p.MainWindowTitle }
          }
        }
        ,$out
      }
      # Windows 事件記錄(應用程式 / 系統)中的錯誤與警告:遊戲當掉(Application Error / WER)、
      # 驅動與 DirectX 問題都在這裡。since = 上一輪的時間(ISO),只取新的。
      'events' {
        $since = if ($a.since) { [datetime]::Parse([string]$a.since).ToLocalTime() } else { (Get-Date).AddMinutes(-10) }
        $ev = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application', 'System'; Level = 1, 2, 3; StartTime = $since } -MaxEvents 200 -ErrorAction SilentlyContinue)
        ,@($ev | ForEach-Object { @{ t = $_.TimeCreated.ToUniversalTime().ToString('o'); level = $_.Level; log = $_.LogName; source = $_.ProviderName; id = $_.Id; msg = ("$($_.Message)" -replace '\s+', ' ').Substring(0, [math]::Min(600, ("$($_.Message)" -replace '\s+', ' ').Length)) } })
      }
      'quit' { exit 0 }
      default { throw "unknown cmd $($req.cmd)" }
    }
    $stdout.WriteLine((@{ id = $req.id; ok = $true; result = $result } | ConvertTo-Json -Compress -Depth 4))
  } catch {
    $id = if ($req) { $req.id } else { -1 }
    $stdout.WriteLine((@{ id = $id; ok = $false; error = "$($_.Exception.Message)" } | ConvertTo-Json -Compress))
  }
  $stdout.Flush()
}
