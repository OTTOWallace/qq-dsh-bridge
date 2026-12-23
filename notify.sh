#!/bin/bash
# 带外告警：把关键事件用邮件发到管理员邮箱（QQ 掉线时机器人自己发不出消息，只能走邮件）
#
# 用法：notify.sh "主题" "正文"
# 配置：同级目录 alert.conf（0600），内容形如
#   SMTP_USER=你的发件邮箱@qq.com
#   SMTP_PASS=QQ邮箱授权码          # 不是登录密码，在 QQ 邮箱设置→账户里生成
#   ALERT_TO=2423979@qq.com
#   SMTP_HOST=smtp.qq.com
#   SMTP_PORT=465
# 未配置 SMTP_USER/SMTP_PASS 时静默降级：只写 syslog，不报错、不阻塞调用方。
set -u

SUBJECT="${1:-qq-dsh-bridge 告警}"
BODY="${2:-（无正文）}"
QR="${3:-}"          # 可选：二维码图片路径（内嵌到邮件 HTML）
QR_URL="${4:-}"      # 可选：二维码解码链接
DIR="$(cd "$(dirname "$0")" && pwd)"
CONF="$DIR/alert.conf"

if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  . "$CONF"
fi
: "${SMTP_HOST:=smtp.qq.com}"
: "${SMTP_PORT:=465}"
: "${SMTP_USER:=}"
: "${SMTP_PASS:=}"
: "${ALERT_TO:=2423979@qq.com}"

if [ -z "${SMTP_USER}" ] || [ -z "${SMTP_PASS}" ]; then
  logger -t qq-alert "未配置 SMTP 凭据（$CONF），跳过邮件：$SUBJECT"
  exit 0
fi

# 同类告警 30 分钟内只发一次，避免掉线时刷爆邮箱
KEY=$(printf '%s' "$SUBJECT" | md5sum | cut -c1-10)
STAMP="/tmp/.qq-alert-${KEY}"
now=$(date +%s)
last=$(cat "$STAMP" 2>/dev/null || echo 0)
case "$last" in ''|*[!0-9]*) last=0 ;; esac
if [ $((now - last)) -lt 1800 ]; then
  logger -t qq-alert "告警冷却中（30 分钟），跳过：$SUBJECT"
  exit 0
fi

# 用 python3 smtplib 发信：curl 的 SMTP 实现与 QQ 邮箱的 AUTH 流程不兼容
# （curl 走 AUTH PLAIN 挑战式，QQ 返回 334 两次后 Login denied；smtplib 实测 235 成功）
OUT=$(python3 - "$SMTP_HOST" "$SMTP_PORT" "$SMTP_USER" "$SMTP_PASS" "$ALERT_TO" "$SUBJECT" "$BODY" "$QR" "$QR_URL" <<'PY' 2>&1
import sys, smtplib, ssl, os, html
from email.message import EmailMessage
from email.utils import formatdate

host, port, user, pwd, to, subject, body = sys.argv[1:8]
qr, qr_url = (sys.argv[8] if len(sys.argv) > 8 else ''), (sys.argv[9] if len(sys.argv) > 9 else '')
msg = EmailMessage()
msg['From'] = user
msg['To'] = to
msg['Subject'] = subject
msg['Date'] = formatdate(localtime=True)
msg.set_content(body, subtype='plain', charset='utf-8')
if qr and os.path.isfile(qr):
    h = ['<html><body style="font-family:sans-serif;font-size:15px;line-height:1.6">',
         '<pre style="white-space:pre-wrap;font-family:inherit">' + html.escape(body) + '</pre>']
    if qr_url:
        h.append('<p><b>登录确认链接</b>（还可把链接发到手机浏览器打开）：<br><a href="%s">%s</a></p>' % (html.escape(qr_url), html.escape(qr_url)))
    h.append('<p><b>登录二维码</b>（约 2 分钟内有效；长按保存 → 手机 QQ 扫一扫 → 右上角「相册」选图）：</p>')
    h.append('<p><img src="cid:qr" style="width:260px;height:260px;image-rendering:pixelated"></p>')
    h.append('<p style="color:#c00">如果二维码已过期：解冻后 systemctl restart napcat 可重新出码，或等二维码邮件自动推送。</p>')
    h.append('</body></html>')
    msg.add_alternative('\n'.join(h), subtype='html')
    with open(qr, 'rb') as f:
        msg.get_payload()[1].add_related(f.read(), maintype='image', subtype='png', cid='<qr>')
try:
    ctx = ssl.create_default_context()
    with smtplib.SMTP_SSL(host, int(port), timeout=30, context=ctx) as s:
        s.login(user, pwd)
        s.send_message(msg, from_addr=user, to_addrs=[to])
    print('OK')
except Exception as e:
    print('FAIL ' + type(e).__name__ + ': ' + str(e)[:200])
PY
)

case "$OUT" in
  OK*)
    printf '%s' "$now" > "$STAMP"
    logger -t qq-alert "已发送告警邮件 → ${ALERT_TO}：${SUBJECT}"
    ;;
  *)
    logger -t qq-alert "告警邮件发送失败：${SUBJECT}（${OUT}）"
    ;;
esac
