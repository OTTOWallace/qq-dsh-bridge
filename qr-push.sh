#!/bin/bash
# QQ 需要扫码登录时，自动把最新二维码 + 解码链接推送到邮箱
#
# 背景：NapCat 的快速登录（-q）成功率 85%，失败的 15% 是腾讯判定 session 失效，
# 只能人工扫码。这个脚本负责：一旦进入"等扫码"状态，就主动推送，不用等人来问。
#
# cron 每 3 分钟跑一次；每张新二维码只推一次；每小时最多 5 封，避免刷屏。

set -u
LOG=$(ls -t /root/Napcat/log/napcat_*.log 2>/dev/null | head -1)
[ -z "$LOG" ] && exit 0
STATE="/root/qq-dsh-bridge/.qr-push-state"
QR="/root/Napcat/opt/QQ/resources/app/app_launcher/napcat/cache/qrcode.png"

# 已登录就不推：看桥接的 .onebot-down 标记（QQ 掉线时由桥接写入）与 NapCat 的扫码结果
[ -f /root/qq-dsh-bridge/.onebot-down ] || exit 0
# 若最近 3 分钟有"二维码已被扫描"，说明正在确认中，不打扰
if grep -a "二维码已被扫描" "$LOG" 2>/dev/null | tail -1 | awk '{print $1" "$2}' | xargs -I{} date -d "$(date +%Y)-{}" +%s 2>/dev/null | awk -v now="$(date +%s)" '{exit (now-$1>180)?1:0}'; then
  exit 0
fi

# 最近 3 分钟内生成过二维码 = 正在等扫码
QR_TIME=$(stat -c %Y "$QR" 2>/dev/null || echo 0)
NOW=$(date +%s)
[ $((NOW - QR_TIME)) -gt 180 ] && exit 0

# 这张码推过就跳过
prev=$(cat "$STATE" 2>/dev/null || echo "")
[ "$prev" = "$QR_TIME" ] && exit 0

# 每小时最多 5 封
HOUR_KEY=$(date +%Y%m%d%H)
CNT_FILE="/root/qq-dsh-bridge/.qr-push-count"
CNT=0
if [ -f "$CNT_FILE" ]; then
  read -r saved_key saved_cnt < "$CNT_FILE" 2>/dev/null || true
  [ "${saved_key:-}" = "$HOUR_KEY" ] && CNT=${saved_cnt:-0}
fi
[ "$CNT" -ge 5 ] && exit 0

# 取最新解码 URL（QQ 的登录确认链接，手机浏览器打开有机会直接确认）
URL=$(grep -a "二维码解码URL" "$LOG" 2>/dev/null | tail -1 | sed 's/.*二维码解码URL: //' | tr -d '\r')
[ -z "$URL" ] && URL="（日志里没找到解码链接，用图片扫码）"

python3 /root/qq-dsh-bridge/send-qr-mail.py "$QR" "$URL" >> /var/log/qq-qr-push.log 2>&1
echo "$QR_TIME" > "$STATE"
echo "$HOUR_KEY $((CNT + 1))" > "$CNT_FILE"
logger -t qq-qr-push "已推送登录二维码（第 $((CNT + 1)) 封/小时）"
