#!/usr/bin/env python3
"""把二维码图片 + 解码链接发到管理员邮箱（供 qr-push.sh 调用）"""
import os, sys, smtplib, ssl
from email.message import EmailMessage
from email.utils import formatdate

qr_path = sys.argv[1] if len(sys.argv) > 1 else ''
url = sys.argv[2] if len(sys.argv) > 2 else ''

conf = {}
for line in open('/root/qq-dsh-bridge/alert.conf', encoding='utf-8'):
    line = line.strip()
    if not line or line.startswith('#') or '=' not in line:
        continue
    k, v = line.split('=', 1)
    conf[k.strip()] = v.strip()

user, pwd = conf['SMTP_USER'], conf['SMTP_PASS']
to = os.environ.get('QR_MAIL_TO', '').strip() or conf.get('ALERT_TO', '').strip()
if not to:
    raise SystemExit('qr-mail: 请设置 QR_MAIL_TO 环境变量或 alert.conf 的 ALERT_TO')
qr = open(qr_path, 'rb').read()

msg = EmailMessage()
msg['From'] = user
msg['To'] = to
msg['Subject'] = 'QQ 机器人掉线，需要扫码登录（这是最新码）'
msg['Date'] = formatdate(localtime=True)
msg.set_content('请查看 HTML 版本')
msg.add_alternative(f'''<html><body style="font-family:sans-serif;font-size:16px;line-height:1.6">
<p><b>机器人掉线了，快速登录没成功，需要你扫一次码。</b></p>
<p>两种方式，任选：</p>
<p><b>方式一（推荐）</b>：手机浏览器打开下面的链接，按提示确认登录<br>
<a href="{url}">{url}</a></p>
<p><b>方式二</b>：长按下面的二维码保存到相册 → 手机 QQ → 扫一扫 → 右上角「相册」→ 选中图片</p>
<p><img src="cid:qr" style="width:260px;height:260px;image-rendering:pixelated"></p>
<p style="color:#c00;font-size:14px">注意：这封邮件发出后二维码大约 2 分钟内有效，过期了会再发一封新的。</p>
<p style="color:#888;font-size:13px">想彻底避免这种情况，登录后可以在手机 QQ 的「登录设备管理」里把这台设备标记为可信设备。</p>
</body></html>''', subtype='html')
msg.get_payload()[1].add_related(qr, maintype='image', subtype='png', cid='<qr>')

try:
    with smtplib.SMTP_SSL(conf.get('SMTP_HOST','smtp.qq.com'), int(conf.get('SMTP_PORT',465)), timeout=30, context=ssl.create_default_context()) as s:
        s.login(user, pwd)
        s.send_message(msg, from_addr=user, to_addrs=[to])
    print('OK', to)
except Exception as e:
    print('FAIL', type(e).__name__, str(e)[:120])
