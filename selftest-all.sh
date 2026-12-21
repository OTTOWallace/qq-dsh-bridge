#!/bin/bash
# 一键回归：语法 → 上下文护栏 → 面板 → 体检 → 线上健康
# 用法：bash /root/qq-dsh-bridge/selftest-all.sh
# 说明：面板自测会短暂改写 config.json（结束自动还原），建议避开正在改配置的时刻。
set -u
BR=/root/qq-dsh-bridge
fail=0
line() { printf '─%.0s' $(seq 1 54); echo; }

line
echo "【1/5】语法检查"
node --check "$BR/bridge.mjs" && echo "  ✓ bridge.mjs"
node --check "$BR/voice.mjs" && echo "  ✓ voice.mjs"
node --check /root/plugins/dsh-qq-panel/lib/index.js && echo "  ✓ panel index.js"
node --check /root/plugins/dsh-qq-panel/lib/client.js && echo "  ✓ panel client.js"
bash -n "$BR/doctor.sh" && bash -n "$BR/watchdog.sh" && echo "  ✓ shell 脚本"
[ $? -ne 0 ] && fail=1

line
echo "【2/5】上下文护栏自测"
cd "$BR" && BRIDGE_SELFTEST=guard timeout 120 node bridge.mjs 2>&1 | grep -E "^✗|全部通过|失败" || fail=1

line
echo "【2.5/5】B站意图窗口自测"
cd "$BR" && BRIDGE_SELFTEST=bili timeout 90 node bridge.mjs 2>&1 | grep -E "^✗|全部通过|失败" || fail=1

line
echo "【2.8/5】生图/视频意图自测"
cd "$BR" && BRIDGE_SELFTEST=media timeout 90 node bridge.mjs 2>&1 | grep -E "^✗|全部通过|失败" || fail=1
cd "$BR" && BRIDGE_SELFTEST=corpus timeout 90 node bridge.mjs 2>&1 | grep -E "^应|^不应|全部通过|失败" | head -3
# reset 自测：审核拒答 / 上下文重置语义。曾经长期未纳入回归且一跑就崩，现在是幂等的相对断言。
cd "$BR" && BRIDGE_SELFTEST=reset timeout 120 node bridge.mjs 2>&1 | grep -E "✗|通过 [0-9]+ 项|全部通过|失败" | tail -2 || fail=1

line
echo "【2.9/5】串行化 / 上下文绑定自测（2026-12-21 并发修复）"
cd "$BR" && BRIDGE_SELFTEST=serial timeout 60 node bridge.mjs 2>&1 | grep -E "^✗|全部通过|失败" || fail=1

line
echo "【3/5】面板服务端自测"
timeout 180 node /root/plugins/dsh-qq-panel/panel-selftest.mjs 2>&1 | grep -E "^✗|全部通过|失败" || fail=1

line
echo "【4/5】线上健康"
systemctl is-active qq-dsh-bridge | sed 's/^/  service: /'
HB=$BR/.heartbeat
if [ -f "$HB" ]; then
  age=$(( ($(date +%s%3N) - $(cat "$HB")) / 1000 ))
  echo "  heartbeat: ${age}s"
  [ "$age" -gt 120 ] && { echo "  ✗ 心跳过旧（>120s），watchdog 会在 240s 重启"; fail=1; }
fi
ss -lnt 2>/dev/null | grep -q ':3001' && echo "  OneBot 3001: 监听中" || { echo "  ✗ OneBot 3001 未监听（QQ 掉线）"; fail=1; }
curl -s -o /dev/null -w "  panel route: HTTP %{http_code}\n" http://127.0.0.1:3081/api/qq-panel/state

line
echo "【5/5】体检摘要"
bash "$BR/doctor.sh" 2>&1 | sed -n '/【3/,/【4/p' | head -8

line
[ "$fail" -eq 0 ] && echo "全部通过 ✅" || echo "有失败项 ❌（详见上面输出）"
exit "$fail"
