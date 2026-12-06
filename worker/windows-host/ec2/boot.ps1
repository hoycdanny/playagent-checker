# PlayAgent Windows EC2 主機的開機腳本(建在映像裡,使用者 player 自動登入時由排程工作啟動)。
#
# 為什麼在「登入後」跑而不是 userdata(SYSTEM、session 0):截圖、滑鼠鍵盤、遊戲視窗都要在
# 互動式桌面上。自動登入 + 登入時的排程工作 = 一個有桌面的 session。
#
# 任務設定:engine 把環境變數放在 userdata 的 PowerShell 註解裡(PA_ENV:<base64 JSON>),
# 這裡從 IMDS 讀 userdata 取出來。不靠 EC2Launch 執行 userdata 的時間點(它跟自動登入是並行的)。
#
# 流程:讀任務設定 → 設解析度 → 跑工具套件裡的 host.ps1(與 GameLift 版同一份)→ 關機(= 終止,EBS 一起刪)。
# 沒有任務設定 = 建映像時的自我檢查:寫一份診斷到 C:\playagent\diag.json 後結束,不關機。
# 本檔必須存成 UTF-8 with BOM。
$ErrorActionPreference = 'Continue'
$base = 'C:\playagent'
$pkg = Join-Path $base 'pkg'
$bootLog = Join-Path $base 'boot.log'
function BLog($m) { "$((Get-Date).ToUniversalTime().ToString('o')) $m" | Add-Content -Path $bootLog -Encoding UTF8 }

function Imds([string]$path) {
  try {
    $tok = Invoke-RestMethod -Method Put -Uri 'http://169.254.169.254/latest/api/token' -Headers @{ 'X-aws-ec2-metadata-token-ttl-seconds' = '600' } -TimeoutSec 5
    return Invoke-RestMethod -Uri "http://169.254.169.254/latest/$path" -Headers @{ 'X-aws-ec2-metadata-token' = $tok } -TimeoutSec 5
  } catch { return $null }
}

<# 虛擬顯示器的解析度(Amazon DCV 的 console session)。DCV 剛開機時 session 可能還沒好,重試幾次。 #>
function SetDisplay([int]$w, [int]$h) {
  $dcv = 'C:\Program Files\NICE\DCV\Server\bin\dcv.exe'
  if (-not (Test-Path $dcv)) { BLog "沒有 DCV,不設解析度"; return }
  for ($i = 0; $i -lt 12; $i++) {
    $out = & $dcv set-display-layout --session console "${w}x${h}+0+0" 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0) { BLog "解析度 ${w}x${h}"; Start-Sleep 2; return }
    Start-Sleep 5
  }
  BLog "設定解析度失敗:$out"
}

BLog "boot start user=$env:USERNAME session=$([Diagnostics.Process]::GetCurrentProcess().SessionId)"
$ud = Imds 'user-data'
$envJson = $null
if ($ud -and ([string]$ud) -match 'PA_ENV:([A-Za-z0-9+/=]+)') {
  try { $envJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) | ConvertFrom-Json } catch { BLog "PA_ENV 解析失敗:$_" }
}

if (-not $envJson) {
  # 建映像時的自我檢查:讓 build-ami.mjs 確認自動登入、桌面、GPU、DCV 都正常。
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  SetDisplay 1920 1080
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
  }
  $diag | ConvertTo-Json -Depth 4 | Set-Content "$base\diag.json" -Encoding UTF8
  BLog "diag 已寫入(沒有任務設定,不關機)"
  exit 0
}

# 任務:環境變數照 GameLift 版的 AdditionalEnvironmentVariables 帶入,host.ps1 不必知道自己跑在哪裡。
foreach ($p in $envJson.PSObject.Properties) { [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value, 'Process') }
BLog "job=$env:PA_JOB"
$w = if ($env:PA_DISPLAY_W) { [int]$env:PA_DISPLAY_W } else { 1920 }
$h = if ($env:PA_DISPLAY_H) { [int]$env:PA_DISPLAY_H } else { 1080 }
SetDisplay $w $h
try {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg 'host.ps1')
  BLog "host.ps1 結束 exit=$LASTEXITCODE"
} catch { BLog "host.ps1 失敗:$_" }
# 收尾:關機 = 終止(RunInstances 帶 InstanceInitiatedShutdownBehavior=terminate),EBS 一起刪,停止計費。
BLog '關機'
# userdata 開機時排了保險關機;已有排程時再下 /s 會失敗(1190),所以先取消再立刻關。
& shutdown.exe /a 2>&1 | Out-String | Set-Variable abortOut
& shutdown.exe /s /t 5 /f /d p:0:0 /c 'playagent job done'
