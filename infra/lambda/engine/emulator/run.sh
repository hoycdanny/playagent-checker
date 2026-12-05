#!/bin/bash
# Redroid 主機的主體腳本。由 emulator-userdata.sh 從 S3(_engine/emulator/run.sh)拉下來
# 以 exec 接手執行,所以 log 重導向、PS4 時間戳與 set -x 都沿用引導設定的那一份。
#
# 為什麼不直接放在 userdata 裡:EC2 userdata 有 16 KB 硬上限,而這支腳本曾經長到只剩
# 583 bytes 可用。per-app 快照的還原/打包/失效判斷再加進去就會超過,而超過的症狀很糟 ——
# RunInstances 直接被拒,或腳本被截斷後在主機上語法錯誤。放 S3 就沒有這個限制,
# 而且改這支腳本不必重新部署 Lambda(BucketDeployment 會同步)。
#
# 由 CDK 的 BucketDeployment 部署;引導已 export 這些變數:
#   AWS_DEFAULT_REGION IID JOB_ID TENANT_ID BUCKET PREFIX PREBAKED
# 下面會補讀,所以也可以在主機上單獨執行這支腳本除錯。
#
# PS4 要在這裡重新設一次。引導雖然 export 了它,但 exec 啟動的是新的 bash,實測
# 主體的 trace 只有 `+ ` 沒有時間戳 —— 而「各段花多久」正是加時間戳的目的,
# 少了它就只能靠 log 行數反推。
export PS4='+[$(date -u +%H:%M:%S)] '
set -x
export DEBIAN_FRONTEND=noninteractive

if [ -z "$IID" ] || [ -z "$BUCKET" ] || [ -z "$JOB_ID" ]; then
  echo "(獨立執行:重讀 IMDS 與 tag)"
  TOKEN=$(curl -sS -X PUT 'http://169.254.169.254/latest/api/token' -H 'X-aws-ec2-metadata-token-ttl-seconds: 300')
  imds() { curl -sS -H "X-aws-ec2-metadata-token: $TOKEN" "http://169.254.169.254/latest/$1"; }
  export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-$(imds meta-data/placement/region)}"
  IID="${IID:-$(imds meta-data/instance-id)}"
  tag() { aws ec2 describe-tags --region "$AWS_DEFAULT_REGION" --filters "Name=resource-id,Values=$IID" "Name=key,Values=$1" --query 'Tags[0].Value' --output text 2>/dev/null; }
  JOB_ID="${JOB_ID:-$(tag 'playagent:jobId')}"
  TENANT_ID="${TENANT_ID:-$(tag 'playagent:tenantId')}"
  BUCKET="${BUCKET:-$(tag 'playagent:bucket')}"
  PREFIX="tenants/$TENANT_ID/jobs/$JOB_ID"
fi
# 其餘 per-job 設定一律由 tag 讀(引導只傳了識別用的那幾個)。
tag() { aws ec2 describe-tags --region "$AWS_DEFAULT_REGION" --filters "Name=resource-id,Values=$IID" "Name=key,Values=$1" --query 'Tags[0].Value' --output text 2>/dev/null; }
VLM_MODEL=$(tag 'playagent:vlmModel'); TENANT_ROLE=$(tag 'playagent:tenantRole'); BUDGET=$(tag 'playagent:budget')
AGENT_MODEL=$(tag 'playagent:agentModel'); SUBAGENT_MODEL=$(tag 'playagent:subagentModel')
MAX_STEPS=$(tag 'playagent:maxSteps'); TTL_MIN=$(tag 'playagent:ttlMinutes')
for v in AGENT_MODEL SUBAGENT_MODEL MAX_STEPS TTL_MIN; do [ "${!v}" = "None" ] && eval "$v=''"; done
retry() { local n="$1"; shift; for i in $(seq 1 "$n"); do "$@" && return 0; sleep 5; done; return 1; }
PREBAKED="${PREBAKED:-0}"
echo "run.sh start job=$JOB_ID prebaked=$PREBAKED"

selfterm() { aws ec2 terminate-instances --instance-ids "$IID" 2>/dev/null || true; }
writestatus() { # $1=state $2=message $3=steps
  printf '{"jobId":"%s","state":"%s","message":"%s","steps":%s,"updatedAt":"%s"}' \
    "$JOB_ID" "$1" "$2" "${3:-0}" "$(date -u +%FT%TZ)" \
    | aws s3 cp - "s3://$BUCKET/$PREFIX/status.json" --content-type application/json 2>/dev/null || true
}
trap 'writestatus error "userdata failed line $LINENO" 0; selfterm' ERR
# TTL 保險回收(長時測試可跑很久;預設 12 小時,engine 依任務時長 + 15 分鐘帶 ttlMinutes)。關機 = 終止實例。
# runner 會在 TTL 前 15 分鐘自己收尾寫報告(PA_DEADLINE_MS);這裡是最後防線:
# 時間到還沒有終態就先寫 error + 上傳 log,再關機 —— 任務絕不會永遠卡在「執行中」。
TTL_MIN=${TTL_MIN:-720}
DEADLINE_MS=$(( ( $(date +%s) + (TTL_MIN > 30 ? TTL_MIN - 15 : TTL_MIN) * 60 ) * 1000 ))
(
  sleep $(( TTL_MIN * 60 ))
  CUR=$(aws s3 cp "s3://$BUCKET/$PREFIX/status.json" - 2>/dev/null | jq -r '.state // empty' || true)
  if [ "$CUR" = "running" ] || [ -z "$CUR" ]; then
    printf '{"jobId":"%s","state":"error","message":"%s","steps":0,"updatedAt":"%s"}' \
      "$JOB_ID" "已達主機保險回收時間(${TTL_MIN} 分鐘),runner 未能正常收尾;已完成的步驟仍保留在執行軌跡中。" "$(date -u +%FT%TZ)" \
      | aws s3 cp - "s3://$BUCKET/$PREFIX/status.json" --content-type application/json 2>/dev/null || true
  fi
  aws s3 cp /var/log/runner.log "s3://$BUCKET/$PREFIX/runner.log" 2>/dev/null || true
  aws s3 cp /var/log/emulator-bootstrap.log "s3://$BUCKET/$PREFIX/bootstrap.log" 2>/dev/null || true
  shutdown -h now
) &

# 註:本主機專屬單一 job,直接用實例 profile 憑證存取 S3(該租戶前綴)與 Bedrock,
# 不另扮租戶角色(主機生命週期即一個 job,實例 profile 權限已限本資料桶)。

# --- 3. binder 核心模組(Ubuntu linux-modules-extra 提供)---
apt-get install -y "linux-modules-extra-$(uname -r)" || echo "modules-extra unavailable"
systemctl enable --now docker
modprobe binder_linux devices="binder,hwbinder,vndbinder" || true
mkdir -p /dev/binderfs
mount -t binder binder /dev/binderfs 2>/dev/null || true
if ! mountpoint -q /dev/binderfs && [ ! -e /dev/binder ]; then
  writestatus error "binder unavailable on this kernel" 0; selfterm; exit 1
fi

uplog() { aws s3 cp /var/log/emulator-bootstrap.log "s3://$BUCKET/$PREFIX/bootstrap.log" 2>/dev/null || true; }

# --- 4. Redroid(host 架構自動拉對應 image)---
# 網路:沿用 Docker 預設 bridge + Docker daemon 自己管理的 NAT(已在 game-ai-qa 真機驗證可連外網)。
# 「不」手動改 iptables MASQUERADE/FORWARD、「不」覆寫 --dns、「不」設 Redroid net_dns 參數——
# 那些客製反而會覆蓋 Docker 自己的規則、把原本能通的網路弄壞(playagent 舊版連不上網的根因)。
aws s3 cp "s3://$BUCKET/$PREFIX/job.json" /tmp/job.json || true
RW=$(jq -r '.display.width // 1080' /tmp/job.json 2>/dev/null || echo 1080); RH=$(jq -r '.display.height // 1920' /tmp/job.json 2>/dev/null || echo 1920)
# Android 版本:使用者在送出任務時選的。
# 映像名由 API 端解析好寫進 job.json(lambda/api/deviceOptions.ts 的白名單)——
# 這裡「不」自己用版本號組 tag:版本與 tag 之間沒有通用公式(8.1 的 tag 是 8.1.0-latest,
# 不是 8.1.0.0),自己組會悄悄拉到不存在的映像,主機只會回報「開機逾時」。
AV=$(jq -r '.androidVersion // "15"' /tmp/job.json 2>/dev/null || echo 15)
# ── per-app 快照 ────────────────────────────────────────────────────────────
# 目的不是省安裝時間(實測 APK 下載加安裝只佔前置的 10 秒),而是省掉 AI 每次重走
# 「啟動器 → 更新 → 登入 → 新手教學」的幾十步 VLM 呼叫,並給測試一個可重現的起點。
# 詳見 docs/design/emulator-snapshot.md。
#
# key 必須帶滿所有會讓快照失效的維度:App、產物版本、Android 版本、架構、解析度。
# /data 與 OS 版本和架構綁死,換了就不能重用;APK 換版本後舊資料可能不相容。
# 任一維度不符就當成「沒有快照」,乾淨重裝 —— 不要試著沿用。
APP_ID=$(jq -r '.appId // empty' /tmp/job.json)
ART_VER=$(jq -r '.artifactVersion // empty' /tmp/job.json)
# 快照計畫由 API 在送出任務時決定(具名快照:從哪一份還原、存到哪一份;見 api/snapshots.ts),
# 這裡不自己組 key。.snapshot.restore.dataBase / .snapshot.target.dataBase 是去掉副檔名的 key。
#   target.on = pass    任務 pass 時存
#   target.on = request 手動建立快照:測試人員按「存成快照」(snapshot-request.json)才存
RESTORE_BASE=$(jq -r '.snapshot.restore.dataBase // empty' /tmp/job.json 2>/dev/null)
TARGET_BASE=$(jq -r '.snapshot.target.dataBase // empty' /tmp/job.json 2>/dev/null)
TARGET_ON=$(jq -r '.snapshot.target.on // "pass"' /tmp/job.json 2>/dev/null || echo pass)
# 只接受這個租戶、這個 App 底下的 key(job.json 被改壞也碰不到別人的資料)。
case "$RESTORE_BASE" in "tenants/$TENANT_ID/apps/$APP_ID/"*) ;; *) RESTORE_BASE="" ;; esac
case "$TARGET_BASE" in "tenants/$TENANT_ID/apps/$APP_ID/"*) ;; *) TARGET_BASE="" ;; esac
SNAP_KEY=""; [ -n "$RESTORE_BASE" ] && SNAP_KEY="$RESTORE_BASE.tar.zst"
SNAP_USE=0; [ -n "$SNAP_KEY" ] && SNAP_USE=1
SNAP_SAVE=0; [ -n "$TARGET_BASE" ] && SNAP_SAVE=1
# Redroid 的 /data 外掛到主機:不外掛的話資料隨容器消失,也沒辦法打包。
# 順帶一個對實作很有用的性質:外掛之後主機的 root 能直接讀寫 Android 的私有資料,
# 不必繞 adb(Redroid 的 adb shell 是 uid=2000,讀不到 /data/data/<pkg>)。
RD_DATA=/mnt/redroid-data
rm -rf "$RD_DATA"; mkdir -p "$RD_DATA"
SNAP_RESTORED=0
if [ "$SNAP_USE" = "1" ] && [ -n "$SNAP_KEY" ]; then
  if aws s3 ls "s3://$BUCKET/$SNAP_KEY" >/dev/null 2>&1; then
    writestatus running "restoring app snapshot" 0; uplog
    if aws s3 cp "s3://$BUCKET/$SNAP_KEY" /tmp/snap.tar.zst \
       && zstd -d -c /tmp/snap.tar.zst | tar -C "$RD_DATA" -xf -; then
      SNAP_RESTORED=1
      echo "snapshot: 已還原 $SNAP_KEY"
    else
      # 還原失敗就當沒有快照,乾淨重來。半還原的 /data 會讓 Redroid 用一個壞掉的
      # 系統狀態開機,症狀會是「開機逾時」之類跟真正原因無關的錯誤。
      echo "snapshot: 還原失敗,改為乾淨安裝"
      rm -rf "$RD_DATA"; mkdir -p "$RD_DATA"
    fi
    rm -f /tmp/snap.tar.zst
  else
    echo "snapshot: 沒有可用的快照($SNAP_KEY)"
  fi
fi
echo "snapshot: use=$SNAP_USE save=$SNAP_SAVE restored=$SNAP_RESTORED key=$SNAP_KEY"
IMG=$(jq -r '.androidImage // "redroid/redroid:15.0.0-latest"' /tmp/job.json 2>/dev/null || echo "redroid/redroid:15.0.0-latest")
# 防呆:只接受 redroid 官方 repo 的合法形狀,擋掉被竄改的 job.json 指向任意映像。
echo "$IMG" | grep -Eq '^redroid/redroid:[0-9]+(\.[0-9]+)*-latest$' || IMG="redroid/redroid:15.0.0-latest"
writestatus running "pulling Android $AV image" 0; uplog
# 拉不到就「失敗」,不退回其他版本:穩定度測試若實際跑了別的 OS 版本,結果就是假的。
if ! retry 5 docker pull "$IMG"; then
  echo "!!! 拉不到 $IMG"; uplog
  writestatus error "找不到 Android $AV 的容器映像($IMG)。請改選其他版本。" 0; selfterm; exit 1
fi
docker rm -f android 2>/dev/null || true
docker run -d --privileged --name android --restart unless-stopped -m 12g \
  -v "$RD_DATA":/data \
  -p 0.0.0.0:5555:5555 "$IMG" \
  androidboot.redroid_gpu_mode=guest androidboot.redroid_width="$RW" androidboot.redroid_height="$RH" \
  ro.setupwizard.mode=OPTIONAL
sleep 5
if ! docker ps --filter name=android --filter status=running | grep -q android; then
  echo "!!! redroid 容器未運行"; docker logs android 2>&1 | tail -20; uplog
  writestatus error "redroid container failed to start" 0; selfterm; exit 1
fi

# --- 5. 等 boot_completed(首次 boot 可能較久,上限 600s)---
writestatus running "waiting android boot" 0; uplog
adb start-server
deadline=$(( $(date +%s) + 600 ))
until adb connect 127.0.0.1:5555 >/dev/null 2>&1 && \
      [ "$(adb -s 127.0.0.1:5555 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do
  [ $(date +%s) -gt $deadline ] && { docker logs android 2>&1 | tail -20; uplog; writestatus error "redroid boot timeout" 0; selfterm; exit 1; }
  sleep 8
done
ADB="adb -s 127.0.0.1:5555"

# --- 5b. 連網自檢(僅記錄,不改設定、不阻斷)---
# 沿用 Docker 預設網路;此處只做 ping/DNS 自測並寫 log,方便判斷「遊戲連不上」是 guest 網路
# 問題還是遊戲後端封鎖。不再手動改 guest resolver(那會破壞 Docker 預設 NAT/DNS)。
NET_PING=$($ADB shell ping -c1 -W2 8.8.8.8 2>&1 | tr -d '\r' | tail -3)
NET_CURL=$($ADB shell 'ping -c1 -W2 google.com 2>&1' | tr -d '\r' | tail -2)
echo "guest-net-check: ping8888=[$NET_PING] | dnsresolve=[$NET_CURL]"

writestatus running "android booted, installing APK" 0; uplog

# --- 6. 讀 job.json 取 APK key + 裝 APK(split 包用 install-multiple)+ 推 OBB + 自動啟動 ---
APK_KEY=$(jq -r '.artifactKey // empty' /tmp/job.json)
PKG=$(jq -r '.package // .identifier // empty' /tmp/job.json)
# 從快照還原時 App 已經裝好(而且帶著它的私有資料),跳過下載與安裝。
#
# 包名:job.json 的 package 若真的裝在機器上就用它,否則從裝置上問。多數 App 的
# job.json 沒有 package(App 設定裡的「識別碼」是選填,留空就靠安裝後推斷),所以
# 實際上幾乎都走探測這條。
#
# 候選清單一定要印出來。快照路徑不會下載 APK,所以「機器上這個 App 是不是真的就是
# 這次要測的產物」在這裡是沒有辦法從 APK 驗的 —— 唯一的線索就是這行 log。
# 下面的 PKG_MARK 檢查是為了讓這件事不只是線索(見那段註解)。
if [ "$SNAP_RESTORED" = 1 ]; then
  INSTALLED=$($ADB shell pm list packages -3 2>/dev/null | sed 's/package://' | tr -d '\r' \
    | grep -viE 'inputmethod|webview|gboard')
  echo "snapshot: 快照內的第三方 App:$(echo "$INSTALLED" | tr '\n' ' ')"
  SNAP_PKG=""
  if [ -n "$PKG" ] && echo "$INSTALLED" | grep -qxF "$PKG"; then
    SNAP_PKG="$PKG"
  else
    SNAP_PKG=$(echo "$INSTALLED" | head -1)
    [ -n "$SNAP_PKG" ] && [ -n "$PKG" ] \
      && echo "snapshot: job.json 的 $PKG 不在快照裡,退而使用 $SNAP_PKG"
  fi
  # 快照裡的包名標記 vs 實際裝的:不符就是「這份快照不是這個產物建的」。
  #
  # 為什麼需要這道檢查:快照 key 帶 artifactVersion,但那只是檔名 —— 沒有任何東西把
  # 快照的「內容」綁到那個產物。實測踩到過:一份手動放進去的實驗快照裝的是
  # com.example.gameA,而該 key 的產物 art-mva92xdd-s6il77 其實裝的是
  # com.example.gameB。主機照樣還原、跳過安裝、啟動了那個完全不同的 App,
  # 而報告上寫的是 art-mva92xdd-s6il77 —— 整份報告在測一個不是被測對象的東西,
  # 從結果完全看不出來。這比「快照壞掉」嚴重:壞掉會失敗,這個會給出看似正常的假資料。
  #
  # 標記寫在歸檔裡(不是另一個 S3 物件),所以不會有「快照在、標記不見」的錯配。
  # 舊快照沒有標記 → 放行但明講,不要為了這個把既有資產全部作廢。
  PKG_MARK=""
  [ -f "$RD_DATA/.playagent-package" ] && PKG_MARK=$(tr -d ' \r\n' < "$RD_DATA/.playagent-package")
  if [ -z "$PKG_MARK" ]; then
    echo "snapshot: 這份快照沒有包名標記(建立於此檢查之前),無法確認它屬於本次產物"
  elif [ "$PKG_MARK" != "$SNAP_PKG" ]; then
    echo "snapshot: 包名不符(標記=$PKG_MARK 實際=$SNAP_PKG)→ 這份快照不是本產物建的,刪掉並改為乾淨安裝"
    aws s3 rm "s3://$BUCKET/$SNAP_KEY" || true
    SNAP_RESTORED=0
    SNAP_PKG=""
    PKG=""
    rm -rf "$RD_DATA"; mkdir -p "$RD_DATA"
  fi
fi
if [ "$SNAP_RESTORED" = 1 ]; then
  if [ -n "$SNAP_PKG" ]; then
    PKG="$SNAP_PKG"
    echo "snapshot: 沿用已安裝的 $PKG,跳過 APK 安裝"
    APK_KEY=""
  else
    # 快照還原了但 App 不在:那份快照是壞的(或是用不同 APK 建的)。
    # 退回乾淨安裝,並把壞快照刪掉,免得下次再踩。
    echo "snapshot: 還原後找不到第三方 App,視為壞快照 → 刪掉並改為乾淨安裝"
    aws s3 rm "s3://$BUCKET/$SNAP_KEY" || true
    SNAP_RESTORED=0
    rm -rf "$RD_DATA"; mkdir -p "$RD_DATA"
  fi
fi
if [ -n "$APK_KEY" ]; then
  aws s3 cp "s3://$BUCKET/$APK_KEY" /tmp/app.apk
  # 上傳時副檔名被正規化為 app.apk,無法靠副檔名判斷 split 包。改用內容探測:
  # XAPK/APKS/APKM 是 ZIP 容器,裡面含多個 *.apk;單一 APK 也是 ZIP 但頂層無巢狀 .apk。
  # 注意:單一遊戲 APK 內部也可能夾帶 1 個巢狀 .apk(例如 stub/預載),所以不能只看「有沒有 .apk」。
  # 判定 split 的條件:巢狀 .apk 數量 >= 2,或存在 manifest.json(APKS/XAPK 的清單檔)。
  IS_SPLIT=no
  NESTED_APK_COUNT=$(unzip -l /tmp/app.apk 2>/dev/null | grep -cE '\.apk( |$)' || true)
  HAS_MANIFEST=$(unzip -l /tmp/app.apk 2>/dev/null | grep -cE '(^| )manifest\.json( |$)' || true)
  if [ "${NESTED_APK_COUNT:-0}" -ge 2 ] || [ "${HAS_MANIFEST:-0}" -ge 1 ]; then IS_SPLIT=yes; fi
  echo "split-detect: nested_apk=$NESTED_APK_COUNT has_manifest=$HAS_MANIFEST -> IS_SPLIT=$IS_SPLIT"
  if [ "$IS_SPLIT" = "yes" ]; then
    # split 包:解開,裝所有分片 APK,OBB 推到 /sdcard/Android/obb/<pkg>/。
    rm -rf /tmp/xa; mkdir /tmp/xa; unzip -qo /tmp/app.apk -d /tmp/xa
    XPKG=$(jq -r '.package_name // empty' /tmp/xa/manifest.json 2>/dev/null || true)
    if [ -n "$XPKG" ] && [ "$XPKG" != "null" ]; then PKG="$XPKG"; fi
    APKS=$(find /tmp/xa -name '*.apk')
    echo "installing split apks: $APKS ; pkg=$PKG"
    $ADB install-multiple -r $APKS 2>&1 | tail -3 || $ADB install -r $(echo "$APKS" | head -1) 2>&1 | tail -3 || true
    OBBDIR=$(find /tmp/xa -type d -name 'obb' | head -1)
    if [ -n "$OBBDIR" ] && [ -n "$PKG" ]; then
      $ADB shell mkdir -p /sdcard/Android/obb/$PKG
      find "$OBBDIR" -name '*.obb' | while read f; do echo "push obb $f"; $ADB push "$f" /sdcard/Android/obb/$PKG/; done
    fi
    writestatus running "split APK + OBB installed (pkg=$PKG)" 0; uplog
  else
    echo "installing single apk"
    $ADB install -r /tmp/app.apk 2>&1 | tail -3 || true
  fi
  # 包名仍未知時,從第三方(非系統)已裝包清單推斷剛裝的遊戲包。
  if [ -z "$PKG" ] || [ "$PKG" = "null" ]; then
    PKG=$($ADB shell pm list packages -3 2>/dev/null | sed 's/package://' | tr -d '\r' | grep -viE 'inputmethod|webview|gboard' | head -1)
    echo "derived pkg from pm list: $PKG"
  fi
fi

# 下面兩件事不管是乾淨安裝還是從快照還原都要做。
# (原本整段在 APK_KEY 區塊內,而快照路徑會把 APK_KEY 清空 —— 那樣遊戲不會被啟動,
#  AI 會從 Android 桌面開始測,而且症狀看起來像「遊戲啟動失敗」。)
# 關掉 Android「Viewing full screen / Got it」沉浸模式確認彈窗:設 immersive_mode_confirmations=confirmed
# 讓遊戲進全螢幕時不再彈那張系統卡片(否則會一直疊在遊戲畫面上干擾 AI 判斷)。
$ADB shell settings put secure immersive_mode_confirmations confirmed 2>/dev/null || true
# 自動啟動遊戲到前景(resolve-activity → monkey 兜底),讓 AI 從遊戲畫面開始測。
if [ -n "$PKG" ]; then
  ACT=$($ADB shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER -a android.intent.action.MAIN "$PKG" 2>/dev/null | tail -1 | tr -d '\r')
  if echo "$ACT" | grep -q '/'; then
    echo "am start -n $ACT"; $ADB shell am start -n "$ACT" 2>&1 | tail -2 || true
  else
    echo "monkey launch $PKG"; $ADB shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 2>&1 | tail -2 || true
  fi
  # 等遊戲開場/載入(首次啟動可能下載資源),輪詢前景 activity 是否為該包。
  for k in $(seq 1 8); do
    FG=$($ADB shell dumpsys activity activities 2>/dev/null | grep -i 'mResumedActivity\|topResumedActivity' | head -1)
    echo "fg check $k: $FG"
    if echo "$FG" | grep -q "$PKG"; then break; fi
    sleep 5
  done
  writestatus running "game launched (pkg=$PKG)" 0; uplog
fi

# --- 7. AI runner(與 Device Farm 同一套 explorationRunner,改用 adb 驅動;runner 在本機直接呼叫 Bedrock)---
writestatus running "installing AI runner" 0; uplog
[ "$PREBAKED" = 1 ] || retry 10 apt-get install -y imagemagick ffmpeg || true
case "$(uname -m)" in aarch64) NARCH=arm64 ;; *) NARCH=x64 ;; esac
NODE_V=v22.12.0
# 版本檢查要用三元回 1/0:`process.exit(major < 20)` 傳的是 boolean,而 Node 22+ 的
# exit() 嚴格檢查型別會丟 TypeError,於是這個檢查**永遠**以非 0 結束、永遠重新下載 node。
# 以前看不出來:沒有預裝 node 時 `command -v node` 先失敗就短路了,是預裝 AMI 才讓它現形。
if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(+process.versions.node.split(".")[0] < 20 ? 1 : 0)'; then
  retry 5 curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/$NODE_V/node-$NODE_V-linux-$NARCH.tar.xz"
  tar -xJf /tmp/node.tar.xz -C /opt
  ln -sf "/opt/node-$NODE_V-linux-$NARCH/bin/node" /usr/local/bin/node
  ln -sf "/opt/node-$NODE_V-linux-$NARCH/bin/npm" /usr/local/bin/npm
fi
mkdir -p /opt/runner
retry 3 aws s3 cp "s3://$BUCKET/_engine/runner/" /opt/runner/ --recursive --only-show-errors
cp /opt/runner/exploration-runner.package.json /opt/runner/package.json
(cd /opt/runner && retry 3 npm install --omit=dev --no-audit --no-fund)
TASK=$(jq -r '.caseTask // empty' /tmp/job.json)

# --- 弱網條件 ---
# 案例宣告的網路劣化條件(engine 已把案例 YAML 的 network: 寫進 job.json)。
# 這裡只做形狀把關 —— 語意解析由 runner 的 parseNetworkCondition 負責,一處實作。
# 不合形狀就當作沒宣告:半個條件比沒有條件更危險。
NETWORK=$(jq -r '.network // empty' /tmp/job.json 2>/dev/null || echo "")
if [ -n "$NETWORK" ] && ! echo "$NETWORK" | grep -Eq '^[A-Za-z0-9=,.%_-]+$'; then
  echo "!!! job.json 的 network 形狀不合(忽略):$NETWORK"
  NETWORK=""
fi
if [ -n "$NETWORK" ]; then
  echo "弱網條件:$NETWORK"
  # tc / nsenter 來自 iproute2 與 util-linux;ping 用來在施加後獨立量測 RTT。
  retry 5 apt-get install -y --no-install-recommends iproute2 iputils-ping || true
  # netem 需要 sch_netem。AWS 的 Ubuntu 核心常把它放在 linux-modules-extra,
  # 預設沒裝 —— 裝不到也不在這裡中止:runner 會把「施加失敗」寫進報告,
  # 而報告據此不主張弱網已驗。靜默跳過才是真正的問題。
  if ! modprobe sch_netem 2>/dev/null; then
    retry 3 apt-get install -y --no-install-recommends "linux-modules-extra-$(uname -r)" || true
    modprobe sch_netem 2>/dev/null || echo "!!! sch_netem 不可用,弱網條件會施加失敗(報告將標明未施加)"
  fi
fi

writestatus running "AI agent starting" 0; uplog
PA_DRIVER=adb PA_ADB_SERIAL=127.0.0.1:5555 PA_PLATFORM=android \
PA_JOB="$JOB_ID" PA_TENANT="$TENANT_ID" PA_APP="$APP_ID" PA_BUCKET="$BUCKET" PA_PREFIX="$PREFIX" \
PA_DATA_REGION="$AWS_DEFAULT_REGION" PA_VLM="$VLM_MODEL" PA_AGENT_MODEL="$AGENT_MODEL" PA_SUBAGENT_MODEL="$SUBAGENT_MODEL" \
PA_PKG="$PKG" PA_TASK="$TASK" PA_MAXSTEPS="$MAX_STEPS" PA_DEVICE_MODEL="Redroid Android $AV ($(uname -m)) ${RW}x${RH}" \
PA_DEADLINE_MS="$DEADLINE_MS" \
PA_NETWORK="$NETWORK" PA_NETWORK_CONTAINER=android \
node /opt/runner/explorationRunner.mjs > /var/log/runner.log 2>&1 || true
aws s3 cp /var/log/runner.log "s3://$BUCKET/$PREFIX/runner.log" 2>/dev/null || true
# runner 沒寫終態(例如啟動就崩潰)才補 error;已有終態不覆蓋。
ST=$(aws s3 cp "s3://$BUCKET/$PREFIX/status.json" - 2>/dev/null | jq -r '.state // empty')
if [ "$ST" = "running" ] || [ -z "$ST" ]; then writestatus error "runner exited without a result (see runner.log)" 0; fi

# --- 8. per-app 快照:只在任務 pass 時建 ---
# 為什麼限定 pass:快照會成為之後每次測試的起點,而把一個壞掉的狀態(卡在錯誤畫面、
# 被登出、更新失敗)存成起點,會讓後續每一次測試都從那裡開始,而且很難看出原因。
# pass 至少代表那一刻的狀態是能用的。
#
# 停容器再打包:Android 沒有乾淨關機就打包,寫到一半的 shared_prefs / SQLite 可能壞掉,
# 而那正是登入狀態所在。先 sync 再 stop。
# 手動建立快照:只有測試人員真的按了「存成快照」才存(時間到自動結束的不存)。
SNAP_REQ=0
[ "$TARGET_ON" = "request" ] && aws s3 ls "s3://$BUCKET/$PREFIX/snapshot-request.json" >/dev/null 2>&1 && SNAP_REQ=1
SNAP_OK=0
if [ "$SNAP_SAVE" = "1" ] && [ "$ST" = "pass" ]; then
  if [ "$TARGET_ON" != "request" ] || [ "$SNAP_REQ" = "1" ]; then SNAP_OK=1; fi
fi
if [ "$SNAP_OK" = "1" ]; then
  SNAP_KEY="$TARGET_BASE.tar.zst"
  echo "snapshot: 任務 pass(on=$TARGET_ON),開始建立快照 $SNAP_KEY"
  # 先等資源下載結束,再打包。
  #
  # 為什麼需要:save 是在任務 pass 時觸發的,而「App 能啟動」「進得去大廳」這類 case
  # 可能在遊戲的資源還沒下載完就通過了。那樣打出來的快照還原後照樣要重新下載,
  # 但它跟一份完整的快照長得一模一樣 —— 大小、檔名、清單全都看不出差別。
  # 結果是之後每一次任務都用一份沒有價值的快照,而且沒人知道為什麼還是那麼慢。
  #
  # 訊號跟 runner 用的是同一個:/proc/net/dev 的累計接收量。**一定要排除 lo** ——
  # adb 自己的流量就走迴圈介面,算進去的話永遠不會「靜止」,這裡就會每次都等滿上限。
  # 詳見 agent/downloadProbe.mjs。
  #
  # 刻意「不」在這裡寫 status:runner 已經寫了終態(pass),而這支腳本的 writestatus
  # 是直接覆寫 S3,沒有終態吸收 —— 寫 running 會把 pass 蓋掉,任務看起來永遠在跑。
  # 測試結果在 runner 結束時就定案了,快照只是副產物,等多久都不該影響它。
  SNAP_WAIT_MAX=${SNAP_WAIT_MAX:-600}
  SNAP_QUIET_BPS=${SNAP_QUIET_BPS:-150000}
  # 這段 awk 跟 agent/downloadProbe.mjs 的 parseRxBytes() 是同一套規則(排除 lo、
  # 只收純數字、讀不到回空而不是 0)。那邊有 17 項單元測試;改這裡的話兩邊要一起改。
  #
  # 只收「冒號後第一欄是純數字」的行。不檢查的話錯誤訊息本身會被讀成數字:
  # `cat: /proc/net/dev: No such file` 有冒號、第一欄是 /proc/net/dev,awk 把非數字
  # 當 0,於是「讀不到」會變成「讀到 0 bytes」—— 接著速率算出垃圾,而且不會走
  # 「讀不到就直接打包」那條路。用 n 當旗標而不是看 s,全新介面真的是 0 也算讀到了。
  # 驗過的輸入:真實三介面格式 / 數字緊貼冒號 / 只有 lo / cat 的兩種錯誤訊息 /
  # 空輸入 / 全新介面 0 bytes。
  rx_bytes() {
    $ADB shell cat /proc/net/dev 2>/dev/null | tr -d '\r' \
      | awk -F: 'NF>1 { gsub(/ /,"",$1); if ($1=="lo") next; split($2,a," "); if (a[1] ~ /^[0-9]+$/) { s+=a[1]; n++ } } END { if (n) printf "%d", s }'
  }
  snap_wait_quiet() {
    local prev cur rate elapsed=0 quiet=0
    prev=$(rx_bytes)
    if [ -z "$prev" ]; then echo "snapshot: 讀不到 /proc/net/dev,不等下載,直接打包"; return 0; fi
    while [ "$elapsed" -lt "$SNAP_WAIT_MAX" ]; do
      sleep 5; elapsed=$((elapsed + 5))
      cur=$(rx_bytes)
      if [ -z "$cur" ]; then echo "snapshot: 讀數中斷,直接打包"; return 0; fi
      # 計數器變小 = 介面被重建,沒有東西可等。
      if [ "$cur" -lt "$prev" ]; then rate=0; else rate=$(( (cur - prev) / 5 )); fi
      prev=$cur
      if [ "$rate" -lt "$SNAP_QUIET_BPS" ]; then
        quiet=$((quiet + 1))
        # 要連續兩次安靜才算完:下載常有短暫的空檔(換檔案、解壓),一次就收手會
        # 在半路把快照打下去。
        if [ "$quiet" -ge 2 ]; then
          echo "snapshot: 網路已靜止($((rate / 1024)) KB/s),開始打包(等了 ${elapsed}s)"
          return 0
        fi
      else
        quiet=0
        echo "snapshot: 還在下載($((rate / 1024)) KB/s),等資源下載完再打包(已等 ${elapsed}s)"
      fi
    done
    echo "snapshot: 等了 ${SNAP_WAIT_MAX}s 網路仍未靜止,照樣打包 —— 這份快照可能不完整"
  }
  snap_wait_quiet
  $ADB shell sync 2>/dev/null || true
  docker stop android 2>/dev/null || true
  # 把包名寫進歸檔:還原時用它確認「這份快照屬於這個產物」。
  # key 裡的 artifactVersion 只是檔名,綁不住內容 —— 不check 的話,一份不相干的快照
  # 會讓整次測試在測別的 App,而報告看起來完全正常(見還原那段的註解)。
  # 寫在 docker stop 之後:容器還在跑的話 Android 可能把它蓋掉。
  printf '%s' "$PKG" > "$RD_DATA/.playagent-package"
  # 內容摘要(快照分頁用):歸檔是單一 tar.zst,不下載解開就看不到裡面有什麼。
  # 打包前量好未壓縮大小與幾個關鍵位置,上傳成功後另存一個小的 .meta.json。
  snap_du() { du -sb "$RD_DATA/$1" 2>/dev/null | cut -f1; }
  SNAP_LOCS=$(for d in app "data/$PKG" "media/0/Android/data/$PKG" "media/0/Android/obb/$PKG" system; do
    b=$(snap_du "$d"); [ -n "$b" ] && printf '{"path":"/data/%s","bytes":%s}\n' "$d" "$b"; done | jq -s -c '.' 2>/dev/null || echo '[]')
  SNAP_RAW=$(du -sb "$RD_DATA" 2>/dev/null | cut -f1)
  if tar -C "$RD_DATA" -cf - . | zstd -3 -T0 -o /tmp/newsnap.tar.zst; then
    SNAP_MB=$(( $(stat -c%s /tmp/newsnap.tar.zst) / 1048576 ))
    # 直接寫最終 key,不走「暫存 .part 再搬正」。
    #
    # 原本那一招是為了「上傳中斷不要留下半份檔案」,但前提是錯的:S3 不會讓讀取者看到
    # 寫到一半的物件。大檔走 multipart,只有 CompleteMultipartUpload 成功時物件才出現;
    # 中斷的話舊快照原封不動留著。所以搬正那一步只是多一次伺服器端複製。
    #
    # 而且它實際上是壞的(2026-11-01 實測):`aws s3 mv` 為了保留標籤會呼叫
    # GetObjectTagging,主機角色沒有那個權限 → AccessDenied → 搬正失敗;接著清理用的
    # `aws s3 rm` 同樣沒有 DeleteObject 權限也失敗,於是一份 857 MB 的 .part 永久留在桶裡。
    # 症狀是「任務 pass 了但快照沒更新」,而失敗訊息跟快照毫無關係。
    if aws s3 cp /tmp/newsnap.tar.zst "s3://$BUCKET/$SNAP_KEY"; then
      echo "snapshot: 已建立(${SNAP_MB} MB)"
      # 摘要失敗不影響快照本身(列表照樣看得到,只是展開時沒有內容)。
      jq -n -c --arg job "$JOB_ID" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg pkg "$PKG" \
        --arg art "$ART_VER" --arg av "$AV" --arg img "$IMG" --argjson raw "${SNAP_RAW:-0}" \
        --argjson zst "$(stat -c%s /tmp/newsnap.tar.zst)" --argjson locs "${SNAP_LOCS:-[]}" \
        '{version:1,kind:"android",jobId:$job,createdAt:$at,package:$pkg,artifactVersion:$art,androidVersion:$av,image:$img,rawBytes:$raw,archiveBytes:$zst,locations:$locs}' \
        > /tmp/snapmeta.json \
        && aws s3 cp /tmp/snapmeta.json "s3://$BUCKET/${SNAP_KEY%.tar.zst}.meta.json" --content-type application/json \
        || echo "snapshot: 摘要寫入失敗(不影響快照)"
      # 快照記錄(快照分頁列的、送出任務時選的那一筆):資料存好之後才寫。
      echo "snapshot: 記錄 $(PA_BUCKET="$BUCKET" PA_PREFIX="$PREFIX" PA_JOB="$JOB_ID" PA_DATA_REGION="$AWS_DEFAULT_REGION" \
        PA_SNAP_SIZE="$(stat -c%s /tmp/newsnap.tar.zst)" node /opt/runner/snapshotRecord.mjs 2>&1 | tail -1)"
    else
      echo "snapshot: 上傳失敗,保留原本的快照"
    fi
    rm -f /tmp/newsnap.tar.zst
  else
    echo "snapshot: 打包失敗,跳過"
  fi
else
  echo "snapshot: 不建立(save=$SNAP_SAVE on=$TARGET_ON request=$SNAP_REQ state=$ST target=${TARGET_BASE:-none})"
fi
uplog

selfterm
