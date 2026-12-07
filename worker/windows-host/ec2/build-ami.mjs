#!/usr/bin/env node
/**
 * 建 PlayAgent 的 Windows EC2 GPU 主機映像(一次性;要更新驅動 / DCV / 工具時再跑一次)。
 *
 * 映像內容:
 *   - Windows Server 2022(AWS 官方最新版)
 *   - NVIDIA GRID 驅動(AWS 提供,EC2 上免授權費;g4dn / g5 / g6 通用)
 *   - Amazon DCV Server:提供 GPU 加速的虛擬顯示器與可調解析度的 console session
 *     (GPU 主機沒有實體螢幕;沒有它就只有 1024x768 的基本顯示卡)
 *   - 工具套件(node、ffmpeg、ImageMagick、innoextract、host.ps1):直接沿用 GameLift 版
 *     的應用套件(s3://playagent-windows-gls-<帳號>-<區域>/app/v1/),兩種執行環境跑同一份流程
 *   - 本機帳號 player(自動登入)+ 登入時執行 C:\playagent\boot.ps1 的排程工作
 *   - 關掉 UAC、鎖定畫面、螢幕保護、Server Manager、Defender 即時掃描、Windows Update
 *     (這些都是用完即丟的測試機;它們會跳視窗擋住安裝程式或讓桌面被鎖)
 *
 * 用法:
 *   node worker/windows-host/ec2/build-ami.mjs [--stack PlayAgentDev] [--region us-west-2] [--keep]
 * 結束時把 AMI id 寫進 SSM /playagent/<stack>/windows-ec2-ami(engine 讀這個參數)。
 * --keep:不終止建置用的主機(除錯用)。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  EC2Client, RunInstancesCommand, DescribeInstancesCommand, DescribeImagesCommand, StopInstancesCommand,
  CreateImageCommand, TerminateInstancesCommand, CreateTagsCommand,
} from '@aws-sdk/client-ec2';
import { SSMClient, SendCommandCommand, GetCommandInvocationCommand, DescribeInstanceInformationCommand, PutParameterCommand } from '@aws-sdk/client-ssm';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';

const HERE = dirname(fileURLToPath(import.meta.url));
const argOf = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const STACK = argOf('stack', 'PlayAgentDev');
const REGION = argOf('region', 'us-west-2');
const KEEP = process.argv.includes('--keep');
const BUILD_TYPE = argOf('type', 'g4dn.xlarge');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const ec2 = new EC2Client({ region: REGION });
const ssm = new SSMClient({ region: REGION });
const s3 = new S3Client({ region: REGION });

async function waitSsm(instanceId, maxMin = 25) {
  for (let i = 0; i < maxMin * 6; i++) {
    const r = await ssm.send(new DescribeInstanceInformationCommand({ Filters: [{ Key: 'InstanceIds', Values: [instanceId] }] })).catch(() => null);
    if (r?.InstanceInformationList?.[0]?.PingStatus === 'Online') return;
    await sleep(10_000);
  }
  throw new Error(`SSM 在 ${maxMin} 分鐘內沒有上線`);
}

/** 在主機上跑一段 PowerShell(SYSTEM),等結果。 */
async function run(instanceId, label, script, timeoutSec = 3600) {
  log(`▶ ${label}`);
  const r = await ssm.send(new SendCommandCommand({
    InstanceIds: [instanceId], DocumentName: 'AWS-RunPowerShellScript', TimeoutSeconds: timeoutSec,
    Parameters: { commands: [script], executionTimeout: [String(timeoutSec)] },
  }));
  const id = r.Command?.CommandId;
  for (;;) {
    await sleep(10_000);
    const inv = await ssm.send(new GetCommandInvocationCommand({ CommandId: id, InstanceId: instanceId })).catch(() => null);
    if (!inv || ['Pending', 'InProgress', 'Delayed'].includes(inv.Status)) continue;
    const out = (inv.StandardOutputContent ?? '').trim();
    const err = (inv.StandardErrorContent ?? '').trim();
    if (out) log(out.split('\n').slice(-40).join('\n'));
    if (inv.Status !== 'Success') throw new Error(`${label} 失敗(${inv.Status}):${err.slice(-1500)}`);
    return out;
  }
}

async function instanceState(id) {
  const r = await ec2.send(new DescribeInstancesCommand({ InstanceIds: [id] }));
  return r.Reservations?.[0]?.Instances?.[0];
}

const account = (await new STSClient({ region: REGION }).send(new GetCallerIdentityCommand({}))).Account;
const glsBucket = `playagent-windows-gls-${account}-${REGION.replace(/[^a-z0-9]/g, '')}`;
const engineEnv = await (async () => {
  const { LambdaClient, ListFunctionsCommand } = await import('@aws-sdk/client-lambda').catch(() => ({}));
  if (!LambdaClient) return {};
  const l = new LambdaClient({ region: REGION });
  let marker;
  do {
    const r = await l.send(new ListFunctionsCommand({ Marker: marker }));
    const f = (r.Functions ?? []).find((x) => x.FunctionName?.startsWith(`${STACK}-Execution-EngineFn`));
    if (f) return f.Environment?.Variables ?? {};
    marker = r.NextMarker;
  } while (marker);
  return {};
})();
// 主機角色 / 安全群組 / SSM 參數名由 CDK 注入 engine 的環境變數(Execution stack 部署後才有)。
const profileArn = engineEnv.WINDOWS_EC2_PROFILE_ARN;
const sgId = engineEnv.WINDOWS_EC2_SG_ID;
const paramName = engineEnv.WINDOWS_EC2_AMI_PARAM ?? `/playagent/${STACK}/windows-ec2-ami`;
if (!profileArn || !sgId) throw new Error('engine 沒有 WINDOWS_EC2_PROFILE_ARN / WINDOWS_EC2_SG_ID(先部署 Execution stack)');
const subnetId = (engineEnv.DEVICE_SUBNET_IDS ?? engineEnv.DEVICE_SUBNET_ID ?? '').split(',')[0];
const dataBucket = engineEnv.DATA_BUCKET;
if (!subnetId || !dataBucket) throw new Error('讀不到 engine 的 DEVICE_SUBNET_ID / DATA_BUCKET');

// boot.ps1 → S3(UTF-8 BOM:主機是 cp950,沒有 BOM 的中文腳本會解析失敗)
const bootKey = '_engine/windows-ec2/boot.ps1';
const bootSrc = readFileSync(join(HERE, 'boot.ps1'), 'utf8').replace(/^\uFEFF/, '');
await s3.send(new PutObjectCommand({ Bucket: dataBucket, Key: bootKey, Body: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(bootSrc, 'utf8')]) }));
log(`boot.ps1 → s3://${dataBucket}/${bootKey}`);

// --refresh:從目前使用中的映像起機,只更新 boot.ps1 與工具套件(不重裝驅動 / DCV,約 15 分鐘)。
const REFRESH = process.argv.includes('--refresh');
const currentAmi = REFRESH
  ? await ssm.send(new (await import('@aws-sdk/client-ssm')).GetParameterCommand({ Name: paramName })).then((r) => r.Parameter?.Value).catch(() => null)
  : null;
if (REFRESH && !currentAmi) throw new Error(`--refresh 需要已存在的映像(SSM ${paramName})`);
const base = REFRESH
  ? { ImageId: currentAmi, Name: `(refresh) ${currentAmi}` }
  : (await ec2.send(new DescribeImagesCommand({
    Owners: ['amazon'], Filters: [{ Name: 'name', Values: ['Windows_Server-2022-English-Full-Base-*'] }, { Name: 'state', Values: ['available'] }],
  }))).Images.sort((a, b) => b.CreationDate.localeCompare(a.CreationDate))[0];
log(`基底映像 ${base.ImageId} ${base.Name}`);

const REUSE = argOf('instance', '');
const run1 = REUSE ? { Instances: [{ InstanceId: REUSE }] } : await ec2.send(new RunInstancesCommand({
  ImageId: base.ImageId, InstanceType: BUILD_TYPE, MinCount: 1, MaxCount: 1,
  SubnetId: subnetId, SecurityGroupIds: [sgId], IamInstanceProfile: { Arn: profileArn },
  BlockDeviceMappings: [{ DeviceName: '/dev/sda1', Ebs: { VolumeSize: 60, VolumeType: 'gp3', DeleteOnTermination: true } }],
  MetadataOptions: { HttpTokens: 'required', HttpEndpoint: 'enabled' },
  TagSpecifications: [{ ResourceType: 'instance', Tags: [{ Key: 'Name', Value: 'playagent-windows-ami-build' }, { Key: 'project', Value: 'playagent-checker' }, { Key: 'component', Value: 'windows-ec2-ami-build' }] }],
}));
const iid = run1.Instances[0].InstanceId;
log(`建置主機 ${iid}(${BUILD_TYPE})`);
try {
  await waitSsm(iid);
  log('SSM 已上線');
  const pw = `Pa!${randomBytes(18).toString('base64url')}`;
  const setup = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$null = New-Item -ItemType Directory -Force -Path C:\playagent, C:\playagent\pkg, C:\playagent\dl
# AWS 官方 Windows 映像內建的是 AWSPowerShell(單一大模組),沒有 AWS.Tools.*;cmdlet 名稱相同。
Import-Module AWSPowerShell -ErrorAction SilentlyContinue
Write-Output "[1/7] NVIDIA GRID 驅動"
$k = (Get-S3Object -BucketName ec2-windows-nvidia-drivers -KeyPrefix latest/ -Region us-east-1 | Where-Object { $_.Key -match '\.exe$' } | Select-Object -First 1).Key
Write-Output "  $k"
$null = Read-S3Object -BucketName ec2-windows-nvidia-drivers -Key $k -File C:\playagent\dl\nvidia.exe -Region us-east-1
$p = Start-Process C:\playagent\dl\nvidia.exe -ArgumentList '-s', '-noreboot', '-clean' -Wait -PassThru
Write-Output "  exit=$($p.ExitCode)"
# GRID 授權:AWS 版驅動在 EC2 上自動授權;關掉授權頁避免跳出提示。
$gl = 'HKLM:\SOFTWARE\NVIDIA Corporation\Global\GridLicensing'
$null = New-Item -Path $gl -Force
Set-ItemProperty -Path $gl -Name NvCplDisableManageLicensePage -Value 1 -Type DWord
Write-Output "[2/7] Amazon DCV Server"
Invoke-WebRequest -UseBasicParsing https://d1uj6qtbmh3dt5.cloudfront.net/nice-dcv-server-x64-Release.msi -OutFile C:\playagent\dl\dcv.msi
$p = Start-Process msiexec.exe -ArgumentList '/i', 'C:\playagent\dl\dcv.msi', 'ADDLOCAL=ALL', 'AUTOMATIC_SESSION_OWNER=player', '/quiet', '/norestart', '/l*v', 'C:\playagent\dcv-install.log' -Wait -PassThru
Write-Output "  exit=$($p.ExitCode)"
Write-Output "[3/7] 工具套件(GameLift 版應用套件)"
$null = Read-S3Object -BucketName ${glsBucket} -KeyPrefix app/v1/ -Folder C:\playagent\pkg -Region ${REGION}
$null = Read-S3Object -BucketName ${dataBucket} -Key ${bootKey} -File C:\playagent\boot.ps1 -Region ${REGION}
Write-Output "  pkg 檔案數 $((Get-ChildItem C:\playagent\pkg -Recurse -File).Count)"
Write-Output "[4/7] 帳號 player + 自動登入"
$sec = ConvertTo-SecureString '${pw}' -AsPlainText -Force
if (-not (Get-LocalUser -Name player -ErrorAction SilentlyContinue)) { $null = New-LocalUser -Name player -Password $sec -PasswordNeverExpires -AccountNeverExpires }
else { Set-LocalUser -Name player -Password $sec -PasswordNeverExpires $true }
Add-LocalGroupMember -Group Administrators -Member player -ErrorAction SilentlyContinue
$wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Set-ItemProperty $wl AutoAdminLogon '1'
Set-ItemProperty $wl DefaultUserName 'player'
Set-ItemProperty $wl DefaultPassword '${pw}'
Set-ItemProperty $wl DefaultDomainName $env:COMPUTERNAME
Remove-ItemProperty $wl AutoLogonCount -ErrorAction SilentlyContinue
Write-Output "[5/7] 關掉會擋住測試的東西"
# UAC:安裝程式提權時不跳同意視窗(player 是本機管理員,關掉後直接以管理員權限執行)
Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' EnableLUA 0 -Type DWord
Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' ConsentPromptBehaviorAdmin 0 -Type DWord
Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' InactivityTimeoutSecs 0 -Type DWord
$pol = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization'; $null = New-Item $pol -Force; Set-ItemProperty $pol NoLockScreen 1 -Type DWord
$cpd = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Control Panel\Desktop'; $null = New-Item $cpd -Force
Set-ItemProperty $cpd ScreenSaveActive '0'; Set-ItemProperty $cpd ScreenSaverIsSecure '0'
powercfg /setactive 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c
powercfg /change monitor-timeout-ac 0; powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0
$null = New-Item 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Server\ServerManager' -Force
Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Server\ServerManager' DoNotOpenAtLogon 1 -Type DWord
Get-ScheduledTask -TaskName ServerManager -ErrorAction SilentlyContinue | Disable-ScheduledTask | Out-Null
try { Set-MpPreference -DisableRealtimeMonitoring $true -DisableScanningNetworkFiles $true -DisableArchiveScanning $true } catch { Write-Output "  Defender:$_" }
$wu = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'; $null = New-Item $wu -Force; Set-ItemProperty $wu NoAutoUpdate 1 -Type DWord
Set-Service Audiosrv -StartupType Automatic; Set-Service AudioEndpointBuilder -StartupType Automatic
Write-Output "[6/7] 登入時執行 boot.ps1"
$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File C:\playagent\boot.ps1'
$t = New-ScheduledTaskTrigger -AtLogOn -User player
$pr = New-ScheduledTaskPrincipal -UserId player -LogonType Interactive -RunLevel Highest
$st = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
$null = Register-ScheduledTask -TaskName PlayAgentBoot -Action $a -Trigger $t -Principal $pr -Settings $st -Force
Write-Output "[7/7] 完成(稍後重開機)"
`;
  const refresh = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Import-Module AWSPowerShell -ErrorAction SilentlyContinue
Write-Output "更新工具套件與 boot.ps1"
$null = Read-S3Object -BucketName ${glsBucket} -KeyPrefix app/v1/ -Folder C:\playagent\pkg -Region ${REGION}
$null = Read-S3Object -BucketName ${dataBucket} -Key ${bootKey} -File C:\playagent\boot.ps1 -Region ${REGION}
Remove-Item C:\playagent\diag.json, C:\playagent\diag.png, C:\playagent\boot.log -ErrorAction SilentlyContinue
Write-Output "  pkg 檔案數 $((Get-ChildItem C:\playagent\pkg -Recurse -File).Count)"
`;
  if (REFRESH) await run(iid, '更新 boot.ps1 與工具套件', refresh, 1800);
  else await run(iid, '安裝驅動、DCV、工具與設定', setup, 3600);
  log('重開機(驅動與 UAC 設定要重開才生效)');
  await run(iid, '重開機', 'Start-Sleep 5; Restart-Computer -Force', 120).catch(() => {});
  await sleep(90_000);
  await waitSsm(iid);
  const diag = await run(iid, '自我檢查(等自動登入後 boot.ps1 寫出診斷)', String.raw`
for ($i = 0; $i -lt 60 -and -not (Test-Path C:\playagent\diag.json); $i++) { Start-Sleep 5 }
if (Test-Path C:\playagent\boot.log) { Get-Content C:\playagent\boot.log -Encoding UTF8 }
if (Test-Path C:\playagent\diag.json) { Get-Content C:\playagent\diag.json -Raw -Encoding UTF8 } else { Write-Output 'NO DIAG'; query user }
`, 900);
  const m = /\{[\s\S]*\}/.exec(diag);
  const d = m ? JSON.parse(m[0]) : null;
  if (!d) throw new Error('自我檢查沒有產出 diag.json(自動登入或排程工作沒有執行)');
  const ok = d.shot && String(d.screen) === '1920x1080' && (d.gpus ?? []).some((g) => /NVIDIA/i.test(g)) && d.user === 'player';
  log(`自我檢查:${ok ? '通過' : '未通過'} ${JSON.stringify(d)}`);
  if (!ok) throw new Error('自我檢查未通過(見上面的 diag),不建立映像');
  await run(iid, '清掉自我檢查的檔案', 'Remove-Item C:\\playagent\\diag.json, C:\\playagent\\diag.png, C:\\playagent\\boot.log -ErrorAction SilentlyContinue; Remove-Item C:\\playagent\\dl -Recurse -Force -ErrorAction SilentlyContinue', 120);
  log('停機後建映像');
  await ec2.send(new StopInstancesCommand({ InstanceIds: [iid] }));
  for (let i = 0; i < 60; i++) { if ((await instanceState(iid))?.State?.Name === 'stopped') break; await sleep(10_000); }
  const name = `playagent-windows-gpu-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
  const img = await ec2.send(new CreateImageCommand({
    InstanceId: iid, Name: name, Description: 'PlayAgent Windows GPU host: NVIDIA GRID + Amazon DCV + runner tools, auto-logon player',
    TagSpecifications: [{ ResourceType: 'image', Tags: [{ Key: 'project', Value: 'playagent-checker' }, { Key: 'component', Value: 'windows-ec2-host' }] }],
  }));
  log(`映像 ${img.ImageId} 建立中…`);
  for (let i = 0; i < 180; i++) {
    const r = await ec2.send(new DescribeImagesCommand({ ImageIds: [img.ImageId] }));
    const st = r.Images?.[0]?.State;
    if (st === 'available') break;
    if (st === 'failed') throw new Error('CreateImage 失敗');
    await sleep(20_000);
  }
  await ssm.send(new PutParameterCommand({ Name: paramName, Value: img.ImageId, Type: 'String', Overwrite: true }));
  log(`完成:${img.ImageId} → SSM ${paramName}`);
} finally {
  if (KEEP) log(`--keep:保留 ${iid}`);
  else { await ec2.send(new TerminateInstancesCommand({ InstanceIds: [iid] })).catch(() => {}); log(`已終止 ${iid}`); }
}
