# Windows EC2 GPU 主機:任務開機流程(隨 runner 這包部署;映像裡的 boot.ps1 只負責讀任務設定、下載並執行本檔)。
#
# 放在 runner 這包而不是映像裡:映像每改一次就要重建(裝驅動約 40 分鐘),這段常要調整。
# 呼叫前 boot.ps1 已經把任務的環境變數(PA_JOB / PA_BUCKET / PA_PREFIX ...)設好。
#
# 流程:把磁碟分割區擴到整顆 EBS → 設解析度 → 跑工具套件的 host.ps1(與 GameLift 版同一份)→ 回到 boot.ps1 關機。
# 本檔必須存成 UTF-8 with BOM(主機是 cp950)。
param([string]$BootLog = 'C:\playagent\boot.log')
function BLog($m) { "$((Get-Date).ToUniversalTime().ToString('o')) $m" | Add-Content -Path $BootLog -Encoding UTF8 }
$pkg = 'C:\playagent\pkg'

<#
  EBS 比映像大時,Windows 不會自己把 C: 擴大(映像是 60 GB,使用者選 200 GB → 只看得到 60 GB)。
  EC2Launch 只在「第一次開機」擴,而映像不是 sysprep 過的,所以這裡自己擴。
#>
try {
  $max = (Get-PartitionSupportedSize -DriveLetter C).SizeMax
  $cur = (Get-Partition -DriveLetter C).Size
  if ($max - $cur -gt 1GB) {
    Resize-Partition -DriveLetter C -Size $max
    BLog "C: 擴大 $([math]::Round($cur / 1GB)) → $([math]::Round($max / 1GB)) GB"
  }
} catch { BLog "擴大 C: 失敗:$_" }
BLog "C: 剩餘 $([math]::Round((Get-PSDrive C).Free / 1GB, 1)) GB"

<#
  NVIDIA 驅動綁定:映像是在某一種 GPU 上建的,換到別的機型(例:g5 的 A10G)時,Windows 不會自動把
  映像裡已有的 GRID 驅動裝到新顯示卡上(事件記錄:「requires further installation」,問題碼 18),
  結果整場沒有 GPU。實測 pnputil /add-driver ... /install 約 90 秒就裝好,不用重開機。
  已經有驅動的(建映像那種機型)直接跳過。
#>
try {
  $nv = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like 'PCI\VEN_10DE*' } | Select-Object -First 1
  if ($nv) {
    $inf = (Get-PnpDeviceProperty -InstanceId $nv.InstanceId -KeyName DEVPKEY_Device_DriverInfPath -ErrorAction SilentlyContinue).Data
    if (-not $inf -or $nv.Status -ne 'OK') {
      $pkgInf = Get-ChildItem 'C:\Windows\System32\DriverStore\FileRepository' -Filter 'nvgridsw*.inf' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($pkgInf) {
        $t0 = Get-Date
        $null = pnputil /add-driver "$($pkgInf.FullName)" /install
        $nv = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like 'PCI\VEN_10DE*' } | Select-Object -First 1
        BLog "NVIDIA 驅動綁定:$($nv.FriendlyName) $($nv.Status),耗時 $([int]((Get-Date) - $t0).TotalSeconds)s"
      } else { BLog 'NVIDIA 顯示卡沒有驅動,映像裡也找不到 GRID 驅動套件' }
    } else { BLog "NVIDIA 驅動已載入:$($nv.FriendlyName)" }
  }
} catch { BLog "NVIDIA 驅動綁定失敗:$_" }

<# 虛擬顯示器解析度(Amazon DCV 的 console session);剛開機時 session 可能還沒好,重試。 #>
$w = if ($env:PA_DISPLAY_W) { [int]$env:PA_DISPLAY_W } else { 1920 }
$h = if ($env:PA_DISPLAY_H) { [int]$env:PA_DISPLAY_H } else { 1080 }
$dcv = 'C:\Program Files\NICE\DCV\Server\bin\dcv.exe'
if (Test-Path $dcv) {
  $ok = $false
  for ($i = 0; $i -lt 12 -and -not $ok; $i++) {
    $out = & $dcv set-display-layout --session console "${w}x${h}+0+0" 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0) { $ok = $true } else { Start-Sleep 5 }
  }
  BLog "解析度 ${w}x${h}:$(if ($ok) { 'OK' } else { "失敗 $out" })"
}

# 工具套件的 host.ps1 讀 $env:LOCALAPPDATA 當工作目錄;player 的設定檔在 C:,就是那顆大磁碟。
try {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg 'host.ps1')
  BLog "host.ps1 結束 exit=$LASTEXITCODE"
} catch { BLog "host.ps1 失敗:$_" }
