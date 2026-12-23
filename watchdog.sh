#!/bin/bash
# qq-dsh-bridge 守护脚本（cron 每分钟执行）
# 1) 事件循环看门狗：bridge 每 30 秒写 .heartbeat，停滞 4 分钟即判定卡死 → 重启
# 2) 内存保护：可用内存过低时先告警，极低时重启 bridge（连带回收两个 dsh sdk 子进程约 450MB）
set -u

# 互斥：cron 每分钟一次，若上一轮还在跑（重启+等待），并发会重复 kill/restart
exec 9>/var/lock/qq-dsh-watchdog.lock
flock -n 9 || exit 0

HB=/root/qq-dsh-bridge/.heartbeat

# ---------- 属主自愈 ----------
# dsh 的 session 根是 /var/lib/qqagent/sessions，它按“工程目录”扫盘。
# 一旦有人以 root 跑过探针（DSH_SESSION_ROOT 指到这个根、cwd=/root），
# 就会留下 root:root 700 的 sessions/--root--/，qqagent 扫盘 EACCES，
# 整条 flash 会话链报 “内部错误（EACCES: permission denied ...）”。
# 这里每次巡检把非 qqagent 属主的条目改回 qqagent，避免再次全群哑火。
if [ -d /var/lib/qqagent/sessions ]; then
  stray=$(find /var/lib/qqagent/sessions /var/lib/qqagent/.dsh -not -user qqagent -print -quit 2>/dev/null)
  if [ -n "${stray:-}" ]; then
    logger -t qq-dsh-watchdog "发现非 qqagent 属主条目 ${stray}，自动修复属主"
    chown -R qqagent:qqagent /var/lib/qqagent/sessions /var/lib/qqagent/.dsh 2>/dev/null || true
  fi
fi

# ---------- 6099 回环限制自愈（IPv4 + IPv6）----------
# 规则不落盘就只在内存里，重启机器就失效；watchdog 每次顺带补 ip6tables。
if ! ip6tables -C INPUT -p tcp --dport 6099 ! -i lo -j DROP 2>/dev/null; then
  ip6tables -I INPUT 1 -p tcp --dport 6099 ! -i lo -j DROP 2>/dev/null || true
fi

# ---------- 6099 回环限制自愈 ----------
# NapCat 4.18.41 不遵守 webui.json 里的 host=127.0.0.1，实际监听 0.0.0.0。
# 用 INPUT 规则把非回环来源挡掉（不影响 NapCat 自身连腾讯服务器，那是 OUTPUT）。
if ! iptables -C INPUT -p tcp --dport 6099 ! -i lo -j DROP 2>/dev/null; then
  iptables -I INPUT 1 -p tcp --dport 6099 ! -i lo -j DROP 2>/dev/null \
    && logger -t qq-dsh-watchdog "已恢复 6099(WebUI) 回环限制规则"
fi

# ---------- 带外告警（邮件）----------
# 桥接掉线超过 10 分钟会写 .onebot-down；这里负责发邮件（桥接自己发不出 QQ 消息）。
if [ -f /root/qq-dsh-bridge/.onebot-down ]; then
  since=$(( ($(date +%s%3N) - $(cat /root/qq-dsh-bridge/.onebot-down 2>/dev/null || echo 0)) / 1000 ))
  if [ "${since:-0}" -gt 600 ]; then
    NC_LOG=$(ls -t /root/Napcat/log/napcat_*.log 2>/dev/null | head -1)
    LAST_LOGIN=$(grep -a "Login Error\|二维码已被扫描\|KickedOffline" "${NC_LOG:-/dev/null}" 2>/dev/null | tail -1 | cut -c1-120)
    NC_UNIT=$(systemctl list-units 'nc_*' --no-pager -o name 2>/dev/null | head -1)
    BRIDGE_ST=$(systemctl is-active qq-dsh-bridge 2>/dev/null || echo unknown)
    NC_ST=$(systemctl is-active "${NC_UNIT:-none}" 2>/dev/null || echo unknown)
    # 若此时有新鲜二维码（NapCat 正在等扫码）→ 附到同一封掉线告警邮件里
    QR_PATH=""
    QR_URL=""
    NC_QR="/root/Napcat/opt/QQ/resources/app/app_launcher/napcat/cache/qrcode.png"
    if [ -f "$NC_QR" ] && [ $(( $(date +%s) - $(stat -c %Y "$NC_QR" 2>/dev/null || echo 0) )) -le 300 ]; then
      QR_PATH="$NC_QR"
      QR_URL=$(grep -a "二维码解码URL" "${NC_LOG:-/dev/null}" 2>/dev/null | tail -1 | sed 's/.*二维码解码URL: //' | tr -d '\r')
    fi
    /root/qq-dsh-bridge/notify.sh "QQ 机器人掉线 $((since / 60)) 分钟" \
      "OneBot(3001) 已持续不可达约 $((since / 60)) 分钟。

可能原因：
- QQ 账号被冻结（需手机端解冻后重新扫码）
- NapCat 需要重新登录（看 /root/Napcat/log 最新日志）
- QQ 客户端崩溃

当前状态：bridge=${BRIDGE_ST} / ${NC_UNIT:-无}=${NC_ST}

NapCat 最近一条登录相关日志：
${LAST_LOGIN:-（无）}

处理：手机 QQ 确认账号状态 → 若被冻结先解冻 → systemctl restart \${NC_UNIT:-<nc服务>} 拿新二维码扫码。
登录后桥接会在数秒内自动重连，.onebot-down 会被自动清除。${QR_PATH:+（已附最新登录二维码，见邮件 HTML / 图片）}" "$QR_PATH" "$QR_URL" || true
  fi
fi

# ---------- 内存检查 ----------
avail=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
if [ -n "${avail:-}" ]; then
  if [ "$avail" -lt 120 ]; then
    logger -t qq-dsh-watchdog "可用内存仅 ${avail}MB，重启 qq-dsh-bridge 回收内存"
    date +%s%3N > "$HB" 2>/dev/null || true
    systemctl restart qq-dsh-bridge
    exit 0
  elif [ "$avail" -lt 300 ]; then
    logger -t qq-dsh-watchdog "内存告警：可用仅 ${avail}MB，请关注"
  fi
fi

# ---------- 重启熔断 ----------
# 五家评审里四家点名的头号隐患：写锁连续失败 → shutdown → watchdog 见心跳停 → 重启 →
# 再撞锁 → 循环。每次重启吞掉所有在途请求，还会刷屏告警。
# 熔断：10 分钟内自动拉起 3 次就停手，保持停机 + 发告警，等人来解。
RESTART_LOG="/root/qq-dsh-bridge/.restart-history"
HALT_FLAG="/root/qq-dsh-bridge/.restart-halted"

if [ -f "$HALT_FLAG" ]; then
  logger -t qq-dsh-watchdog "熔断中，跳过自动操作（删 $HALT_FLAG 可恢复）"
  exit 0
fi

restart_budget_ok() {
  now=$(date +%s)
  if [ -f "$RESTART_LOG" ]; then
    awk -v now="$now" '$1 > now-600' "$RESTART_LOG" > "$RESTART_LOG.tmp" 2>/dev/null && mv "$RESTART_LOG.tmp" "$RESTART_LOG"
  fi
  n=$(wc -l < "$RESTART_LOG" 2>/dev/null || echo 0)
  case "$n" in ''|*[!0-9]*) n=0 ;; esac
  if [ "$n" -ge 3 ]; then
    echo "$now" > "$HALT_FLAG"
    hb_age=$(( ( $(date +%s%3N) - $(cat /root/qq-dsh-bridge/.heartbeat 2>/dev/null || echo 0) ) / 1000 ))
    /root/qq-dsh-bridge/notify.sh "QQ 桥接连续重启被熔断" \
      "10 分钟内已自动拉起 ${n} 次，已停止自动重启，避免反复吞掉在途请求。

当前：$(systemctl is-active qq-dsh-bridge) / 心跳年龄 ${hb_age}s

处理：journalctl -u qq-dsh-bridge -n 100 找根因，修好后执行
  rm -f $HALT_FLAG $RESTART_LOG && systemctl start qq-dsh-bridge
解除熔断。" || true
    logger -t qq-dsh-watchdog "重启熔断触发（10 分钟内 ${n} 次），已停止自动拉起"
    return 1
  fi
  return 0
}

# ---------- QQ 未登录时自动补拉 ----------
# 快速登录成功率 85%，失败时 NapCat 会停在等扫码界面。这里只做"进程没起来就拉起来"，
# 不做扫码（扫码只能人做）。配合 qr-push.sh，人不在也能尽快知道。
NC_UNIT=$(systemctl list-units 'nc_*' --no-pager -o name 2>/dev/null | head -1 | cut -d. -f1)
if [ -n "${NC_UNIT:-}" ] && ! systemctl is-active --quiet "$NC_UNIT"; then
  logger -t qq-dsh-watchdog "$NC_UNIT 未运行，尝试启动（快速登录）"
  systemctl start "$NC_UNIT" 2>/dev/null || true
fi

# ---------- 事件循环心跳 ----------
[ -f "$HB" ] || exit 0
last=$(cat "$HB" 2>/dev/null || echo 0)
case "$last" in ''|*[!0-9]*) exit 0 ;; esac
now_ms=$(date +%s%3N)
stale=$(( (now_ms - last) / 1000 ))
if [ "$stale" -gt 240 ]; then
  if ! restart_budget_ok; then
    exit 1
  fi
  logger -t qq-dsh-watchdog "bridge 心跳停滞 ${stale}s（内存/事件循环卡死），重启服务自愈"
  date +%s > "$RESTART_LOG"
  date +%s%3N > "$HB"
  systemctl restart qq-dsh-bridge
fi
