#!/bin/bash
# QQ 桥接一体体检（只读，不改任何状态）
# 用法：bash /root/qq-dsh-bridge/doctor.sh
set -u
BR=/root/qq-dsh-bridge
SESS_ROOT=/var/lib/qqagent/sessions/--var-lib-qqagent-workspace--
PORTS="3001 3080 3081"

hr() { printf '─%.0s' $(seq 1 62); echo; }
sec() { echo; echo "【$1】"; }

sec "1. 服务与进程"
systemctl is-active qq-dsh-bridge | sed 's/^/  active: /'
systemctl status qq-dsh-bridge --no-pager 2>/dev/null | grep -E "Main PID|Memory" | sed 's/^ */  /'
ps -eo user,pid,rss,etimes,args --no-headers | grep -E "bridge\.mjs|dsh --profile sdk" | grep -v grep \
  | awk '{printf "  %-8s pid=%-7s rss=%-6.0fMB up=%-7ss %s %s %s\n", $1,$2,$3/1024,$4,$5,$6,$7}'

sec "2. 心跳与内存"
if [ -f "$BR/.heartbeat" ]; then
  age=$(( ($(date +%s%3N) - $(cat "$BR/.heartbeat")) / 1000 ))
  echo "  心跳年龄: ${age}s（>240s 会被 watchdog 判定卡死）"
else
  echo "  .heartbeat 缺失"
fi
free -m | awk 'NR<=2{printf "  %s\n",$0}'

sec "3. 上下文档位 vs 预算"
node -e '
const fs=require("fs");
const budget=JSON.parse(fs.readFileSync("/root/qq-dsh-bridge/config.json","utf8")).session?.maxContextTokens||0;
let st={};
try{ st=JSON.parse(fs.readFileSync("/root/qq-dsh-bridge/context-state.json","utf8")); }catch{}
const keys=Object.keys(st);
if(!keys.length) console.log("  (context-state.json 为空)");
for(const k of keys){
  const v=st[k], pct=budget?Math.round((v.tokens||0)/budget*100):0;
  console.log(`  ${k.padEnd(30)} gen=${String(v.gen).padEnd(2)} count=${String(v.count).padEnd(3)} tokens=${String(v.tokens||0).padEnd(7)} ${pct}% of ${budget}`);
}
'

sec "4. 会话文件规模（估算 tokens 取最近一次 usage）"
node -e '
const {execFileSync}=require("child_process");
const fs=require("fs"),path=require("path");
const root="/var/lib/qqagent/sessions/--var-lib-qqagent-workspace--";
let dirs=[]; try{ dirs=fs.readdirSync(root).filter(d=>fs.statSync(path.join(root,d)).isDirectory()); }catch{}
for(const d of dirs.sort()){
  const f=path.join(root,d,"session.v4.jsonl.zstd");
  if(!fs.existsSync(f)) continue;
  // 目录名可能被低权限用户（qqagent）构造，绝不拼进 shell 命令：execFileSync 传参 + 名称白名单
  if(!/^[A-Za-z0-9._-]+$/.test(d)){ console.log(`  ${d.padEnd(30)} (目录名非法，已跳过)`); continue; }
  const raw=execFileSync("zstd",["-dc",f],{maxBuffer:1<<26}).length;   // Buffer 长度即解压后的原始字节数
  let last="", lines=0;
  try{
    const out=execFileSync("zstd",["-dc",f],{maxBuffer:1<<27}).toString();
    const arr=out.trim().split("\n");
    lines=arr.length;
    for(const l of arr){ let o; try{o=JSON.parse(l)}catch{continue}
      const u=o.data?.message?.usage||o.data?.usage;
      if(u){ const t=(u.inputTokens||0)+(u.cacheReadTokens||0)+(u.cacheWriteTokens||0)+(u.outputTokens||0);
             if(String(t).length) last=t; }
      if(o.type==="assistant/attempt"&&Array.isArray(o.data?.stream)){
        const s=o.data.stream.find(x=>x.chunk?.type==="usage");
        if(s?.chunk?.usage){const u2=s.chunk.usage;last=(u2.inputTokens||0)+(u2.cacheReadTokens||0)+(u2.cacheWriteTokens||0)+(u2.outputTokens||0);}
      }
    }
  }catch{}
  const mt=new Date(fs.statSync(f).mtime).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}).replace("\/","-");
  console.log(`  ${d.padEnd(30)} ${(raw/1024).toFixed(0).padStart(6)}KB  lines=${String(lines).padStart(5)}  last_ctx=${String(last||"-").padStart(7)}  ${mt}`);
}
'

sec "5. 近 1 小时异常（error/warn）"
journalctl -u qq-dsh-bridge --since "-1h" --no-pager -o cat 2>/dev/null \
  | grep -E "\[error\]|\[warn\]" | grep -vE "进程退出|已退出|10 秒后重启" | tail -12 | sed 's/^/  /'
echo "  （以上为空 = 无异常）"

sec "6. 改动是否已生效（改了没重启是常见坑）"
SVC_TS=$(date -d "$(systemctl show -p ActiveEnterTimestamp --value qq-dsh-bridge 2>/dev/null | sed 's/ CST$/+0800/')" +%s 2>/dev/null || echo 0)
if [ "${SVC_TS:-0}" -gt 0 ]; then
  stale=0
  for f in bridge.mjs voice.mjs; do
    m=$(stat -c %Y "/root/qq-dsh-bridge/$f" 2>/dev/null || echo 0)
    if [ "$m" -gt "$SVC_TS" ]; then
      echo "  ⚠ $f 改于服务启动之后 → 代码改动未生效，需 systemctl restart qq-dsh-bridge"
      stale=1
    fi
  done
  # config.json 用内容指纹判断（面板自测/还原会改 mtime 但内容不变，用 mtime 会误报）
  cur=$(sha256sum /root/qq-dsh-bridge/config.json 2>/dev/null | cut -c1-16)
  applied=$(cat /root/qq-dsh-bridge/.config-applied-hash 2>/dev/null || echo "")
  if [ -n "$applied" ] && [ "$cur" != "$applied" ]; then
    echo "  ⚠ config.json 内容与运行中版本不一致（cur=$cur applied=$applied）→ 需重启桥接"
    stale=1
  fi
  [ "$stale" -eq 0 ] && echo "  ✓ 代码与配置均已生效（服务启动于 $(date -d "@$SVC_TS" '+%m-%d %H:%M:%S')）"
else
  echo "  （无法读取服务启动时间）"
fi

sec "7. 上次 DSH 初始化错误（有内容说明出现过启动失败）"
if [ -f /root/qq-dsh-bridge/.last-init-error ]; then
  head -4 /root/qq-dsh-bridge/.last-init-error | sed 's/^/  /'
else
  echo "  （无记录）"
fi

sec "8. 准入与限流现状（对端项目默认 fail-closed，我们是 fail-open）"
node -e '
const c=JSON.parse(require("fs").readFileSync("/root/qq-dsh-bridge/config.json","utf8"));
const wl=c.whitelist?.groupIds||[];
const pa=c.privateAllow||{};
const ob=c.session?.outbound||{};
if(!wl.length) console.log("  ⚠ 群白名单为空：所有群消息都会被丢弃（只响应私聊）");
else console.log("  ✓ 群白名单:", wl.length, "个群");
if((pa.sensitiveRequireOwner)===true) console.log("  ✓ 生图/生视频仅限主人（sensitiveRequireOwner=true）");
else console.log("  ⚠ 生图/生视频对任何私聊用户开放（sensitiveRequireOwner=false，可开）");
if((pa.mode||"all")==="all") console.log("  ⚠ 私聊准入=all：任何 QQ 都能私聊触发模型（烧 token 风险），需要时切 allowlist");
else console.log("  ✓ 私聊准入=allowlist，名单", (pa.userIds||[]).length, "人");
console.log("  出站限流:", ob.enforce===true?"已启用拦截":"仅观测（不拦截）", "| 分钟", ob.perMinute||0, "条 / 小时", ob.perHour||0, "条");
'
if [ -f /root/qq-dsh-bridge/.onebot-down ]; then
  echo "  ⚠ .onebot-down 存在：OneBot 处于不可达状态（watchdog 已发或即将发邮件）"
fi

sec "9. QQ 登录态（NapCat / OneBot）"
if ss -lnt 2>/dev/null | grep -q ':3001'; then
  echo "  OneBot ws 3001: 监听中（QQ 在线）"
else
  echo "  OneBot ws 3001: 未监听 —— QQ 掉线或正在等扫码，机器人收不到任何消息"
fi
NC_LOG=$(ls -t /root/Napcat/log/napcat_*.log 2>/dev/null | head -1)
grep -a "二维码已被扫描\|Login Error\|KickedOffline\|退出登录" "${NC_LOG:-/dev/null}" 2>/dev/null \
  | tail -2 | cut -c1-110 | sed 's/^/  /'

sec "10. 通道与开关"
ss -lntp 2>/dev/null | grep -E ":(${PORTS// /|})\b" | awk '{printf "  %-22s %s\n",$4,$6}'
node -e '
const c=JSON.parse(require("fs").readFileSync("/root/qq-dsh-bridge/config.json","utf8"));
const on=v=>v?"开":"关";
console.log("  白名单群:", JSON.stringify(c.whitelist?.groupIds||[]));
console.log("  /deepdark 群放行:", JSON.stringify(c.deepdark?.groupIds||[]), "群员可用=" + on(c.deepdark?.groupAllowAll));
console.log("  语音:", on(c.voice?.enabled), c.voice?.provider, c.voice?.model||"", "语速"+(c.voice?.rate||"") , "上限"+(c.voice?.maxSeconds||"")+"s", "分块"+(c.voice?.maxChunks||""));
console.log("  生图:", on(c.imageGen?.enabled), c.imageGen?.model||"");
console.log("  视频:", on(c.videoGen?.enabled), c.videoGen?.model||"");
console.log("  B站转发:", on(c.bilibili?.enabled), "群", JSON.stringify(c.bilibili?.groupIds||[]), "画质qn"+(c.bilibili?.quality||""));
console.log("  上下文预算:", c.session?.maxContextTokens, "tokens / 私聊上限", c.session?.privateMaxContextMessages, "条 / 群上限", c.session?.maxContextMessages, "条");
'
hr
