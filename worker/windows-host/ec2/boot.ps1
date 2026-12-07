# PlayAgent Windows EC2 主機的開機腳本(建在映像裡,使用者 player 自動登入時由排程工作啟動)。
#
# 為什麼在「登入後」跑而不是 userdata(SYSTEM、session 0):截圖、滑鼠鍵盤、遊戲視窗都要在
# 互動式桌面上。自動登入 + 登入時的排程工作 = 一個有桌面的 session。
#
# 這支只做「不太會變」的事:讀任務設定 → 下載並執行 runner 這包的 winEc2Boot.ps1 → 關機。
# 真正的開機流程(擴磁碟、解析度、跑 host.ps1)在 winEc2Boot.ps1,隨一般部署更新,
# 不必每次都重建映像。下載失敗才用下面內建的最小流程。
#
# 任務設定:engine 把環境變數放在 userdata 的 PowerShell 註解裡(PA_ENV:<base64 JSON>)。
# 注意:用 Invoke-WebRequest 讀原文;Invoke-RestMethod 會把 <powershell>…</powershell> 當成 XML 解析。
# 沒有任務設定 = 建映像時的自我檢查:寫一份診斷到 C:\playagent\diag.json 後結束,不關機。
# 本檔必須存成 UTF-8 with BOM。
$ErrorActionPreference = 'Continue'
$base = 'C:\playagent'
$pkg = Join-Path $base 'pkg'
$bootLog = Join-Path $base 'boot.log'
function BLog($m) { "$((Get-Date).ToUniversalTime().ToString('o')) $m" | Add-Content -Path $bootLog -Encoding UTF8 }

function UserData {
  try {
    $tok = (Invoke-WebRequest -UseBasicParsing -Method Put -Uri 'http://169.254.169.254/latest/api/token' -Headers @{ 'X-aws-ec2-metadata-token-ttl-seconds' = '600' } -TimeoutSec 5).Content
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://169.254.169.254/latest/user-data' -Headers @{ 'X-aws-ec2-metadata-token' = $tok } -TimeoutSec 5
    if ($r.Content -is [byte[]]) { return [Text.Encoding]::UTF8.GetString($r.Content) }
    return [string]$r.Content
  } catch { return '' }
}

BLog "boot start user=$env:USERNAME session=$([Diagnostics.Process]::GetCurrentProcess().SessionId)"
$ud = UserData
$envJson = $null
if ($ud -match 'PA_ENV:([A-Za-z0-9+/=]+)') {
  try { $envJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) | ConvertFrom-Json } catch { BLog "PA_ENV 解析失敗:$_" }
}

if (-not $envJson) {
  # 建映像時的自我檢查:讓 build-ami.mjs 確認自動登入、桌面、GPU、DCV 都正常。
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $dcv = 'C:\Program Files\NICE\DCV\Server\bin\dcv.exe'
  if (Test-Path $dcv) { for ($i = 0; $i -lt 12; $i++) { $null = & $dcv set-display-layout --session console '1920x1080+0+0' 2>&1; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep 5 }; Start-Sleep 2 }
  $scr = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $shotOk = $false
  try {
    $bmp = New-Object System.Drawing.Bitmap $scr.Width, $scr.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size)
    $bmp.Save("$base\diag.png", [System.Drawing.Imaging.ImageFormat]::Png)
    $shotOk = $true
  } catch { BLog "截圖失敗:$_" }
  $diag = [ordered]@{
    at = (Get-Date).ToUniversalTime().ToString('o')
    user = $env:USERNAME
    session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    screen = "$($scr.Width)x$($scr.Height)"
    gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name) [$($_.Status)]" })
    audio = @(Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
    dcv = [string](Get-Service dcvserver -ErrorAction SilentlyContinue).Status
    shot = $shotOk
    freeGB = [math]::Round((Get-PSDrive C).Free / 1GB, 1)
    userDataLen = $ud.Length
  }
  $diag | ConvertTo-Json -Depth 4 | Set-Content "$base\diag.json" -Encoding UTF8
  BLog "diag 已寫入(沒有任務設定,不關機)"
  exit 0
}

foreach ($p in $envJson.PSObject.Properties) { [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value, 'Process') }
BLog "job=$env:PA_JOB"
$region = if ($env:PA_DATA_REGION) { $env:PA_DATA_REGION } else { 'us-west-2' }
$main = Join-Path $base 'winEc2Boot.ps1'
try {
  Import-Module AWSPowerShell -ErrorAction SilentlyContinue
  $null = Read-S3Object -BucketName $env:PA_BUCKET -Key '_engine/runner/winEc2Boot.ps1' -File $main -Region $region
} catch { BLog "下載 winEc2Boot.ps1 失敗:$_" }
if (Test-Path $main) {
  BLog '執行 runner 版 winEc2Boot.ps1'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $main -BootLog $bootLog
} else {
  # 最小退路:不擴磁碟、不設解析度,直接跑 host.ps1。
  BLog '沒有 winEc2Boot.ps1,直接執行 host.ps1'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg 'host.ps1')
}
BLog '關機'
# userdata 開機時排了保險關機;已有排程時再下 /s 會失敗(1190),所以先取消再立刻關。
$null = & shutdown.exe /a 2>&1
& shutdown.exe /s /t 5 /f /d p:0:0 /c 'playagent job done'
