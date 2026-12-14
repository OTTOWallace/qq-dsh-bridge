# QQ ↔ DSH 桥接 · 会话交接文档

> 生成时间：2026-12-14
> 用途：DSH 升级前的现状归档 + 升级指引
> 升级结果：**已于 2026-12-14 升级到 `0.3.0-rc.1` 并通过全部验证**（原 `0.2.2-rc.5`）
> 第七节的升级手册保留作为记录与回滚依据。

---

## 一、一句话现状

QQ 机器人（大肥鱼）跑在一台 Ubuntu 单机上，接入 4 个群 + 私聊，具备文字对话、语音（百炼复刻音色）、生图（老张 gpt-image-2）、生视频（百炼 Wan 3.0）、B站转发与视频分析能力。代码在 GitHub 公开（MIT），配置面板是独立可选插件。

```
QQ ⇄ NapCat(OneBot 11, ws://127.0.0.1:3001)
       ⇄ bridge.mjs（systemd, 4505 行）
       ⇄ dsh --profile sdk（JSON-RPC over stdio）
       ⇄ DeepSeek
```

---

## 二、关键路径与版本

| 项 | 值 |
| --- | --- |
| 桥接主程序 | `/root/qq-dsh-bridge/bridge.mjs`（4505 行） |
| 语音模块 | `/root/qq-dsh-bridge/voice.mjs`（251 行） |
| 配置 | `/root/qq-dsh-bridge/config.json`（117 个叶子字段） |
| 面板插件 | `/root/plugins/dsh-qq-panel`（可写 97 / 只读 15 / 隐藏 7） |
| QQ 侧 profile | `/var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml` |
| Web profile | `/root/.dsh/profiles/web/cordis.patch.yml` |
| 凭据 | `/root/.dsh/.credentials.yaml` |
| 会话文件 | `/var/lib/qqagent/sessions/` |
| 邮件告警配置 | `/root/qq-dsh-bridge/alert.conf`（0600） |

**服务**：`qq-dsh-bridge`（root）、`nc_208894748`（NapCat）、`dsh-web`（:3081）、`dsh-gate`（:3080）

**版本**：Node v24.22.3 / NapCat Core 4.18.41 / QQ 3.2.34-53644 / DSH 0.2.2-rc.5 / ffmpeg 8.0.1

**仓库**：
- https://github.com/OTTOWallace/qq-dsh-bridge （公开，MIT）
- https://github.com/OTTOWallace/dsh-qq-panel （公开，MIT）
- https://github.com/OTTOWallace/qq-dsh-bridge-private （私有归档，含早期邮箱历史）

---

## 三、本会话完成的工作

### 3.1 修掉的 bug（按发现顺序）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| 1 | 一张图回三遍 | `connect()` 无防重入，进程挂 3 条 ws，NapCat 对每条连接独立广播 | 连接代际令牌 epoch + 全局唯一重连定时器 + 防重入 + CONNECTING 握手宽限 + message_id 去重 |
| 2 | 引用消息里的图读不到 | 完全不处理 `reply` 段 | `callApi`（echo 配对）+ `get_msg` + 引用图独立字段（不污染缓存） |
| 3 | 先发图再 @ 看不到图 | 对话路径只解析本条消息，上下文图只在生图路径取 | 意图判定 + 紧邻规则 + 优先级取图 |
| 4 | 大图不缩放 | 3000×4000 原图直传 | ffmpeg 管道缩放（1.2MB 阈值，只缩不放，PNG 保透明，并发闸 2） |
| 5 | 失败话术技术化 | HTTP 402/429 原样甩给用户 | 七类归类 + 10 分钟冷却 + 真因留日志 |
| 6 | callApi 待回包悬挂 | ws 断线时 Promise 永挂 | onclose 统一 reject 并清表 |
| 7 | 写锁直接重启 | 遇 `already owned` 就 shutdown，吞掉所有群在途请求 | 放回队列重试，连续 3 次才重启 |
| 8 | reset 自测长期假绿 | 未纳入回归、一跑就崩、断言写死绝对代数 | 幂等化（相对断言）+ 纳入 `selftest-all.sh` |
| 9 | 消息发送静默失败 | `_sendAction` 单向，不看 retcode。QQ 内核 `sendMsg` 超时（retcode 1200）时用户完全收不到，系统不知道 | 带 echo 等回包 + 检查 retcode + 重试一次 + 仍失败发邮件 |
| 10 | 视频分析抽帧全崩 | `statSync` 未导入 | 补导入 + 真实视频验证（4 帧 17~20KB） |
| 11 | 9:16 提示出方图 | `size` 写死 `1024x1024`，从不解析提示词 | `resolveImageSize()` 解析比例 → 映射 API 支持尺寸，文生图/图生图都接 |
| 12 | 图片缩放从未生效 | ffmpeg 缺输出目标 | 补 `pipe:1` + 记录 stderr |

### 3.2 新增能力

- **B站 卡片 × 下载意图 60s 双向窗口**（群聊）
- **私聊 B站 按需下载 + 视频分析**（五家评审定稿，见第五节）
- **出站限流**（`session.outbound`，默认仅观测不拦截）
- **私聊高成本能力可收紧到 owner**（`privateAllow.sensitiveRequireOwner`）
- **watchdog 重启熔断**（10 分钟 3 次 → 停止自动拉起 + 邮件 + 等人工解锁）
- **二维码自动推送**（掉线等扫码时自动发邮件，含解码链接）
- **`sessions-cleanup.sh`**（默认 dry-run，`--apply` 归档）
- **`qr-push.sh`** + cron（每 3 分钟检查）

### 3.3 运维加固

| 项 | 做法 |
| --- | --- |
| 6099 暴露 | iptables IPv4+IPv6 限回环 + `firewall-restore.service` 开机恢复 + watchdog 自愈 |
| 内存上限 | bridge 1500M / NapCat 1200M（cgroup） |
| 日志治理 | journald 180M/14 天；NapCat logrotate 20M×7 |
| 掉线告警 | `.onebot-down` → 10 分钟 → `notify.sh` 邮件 |
| 发送失败告警 | retcode 非 0 重试后仍失败 → 邮件 |
| 改了没重启 | 桥接启动写 `.config-applied-hash`，`doctor.sh`【6】比对 |

### 3.4 文档与开源

- `README.md`（公众向，12 节）、`AUTHORS.md`（人机协作说明）、`REFERENCES.md`（关联清单）、`PROVIDERS.md`（换厂商指南）、`RUNBOOK.md`（排障）
- 两个仓库打 v1.0.0 tag + Release
- 作者说明如实写五家模型分工 + 「同一模型也会给自己的结论打折」等诚信条目

---

## 四、测试与自测体系

```bash
bash selftest-all.sh     # 一键回归
```

| 自测 | 项数 | 覆盖 |
| --- | --- | --- |
| guard | 23 | 上下文护栏 / 会话档位 / usage 解析 |
| bili | 50 | B站卡片 × 下载意图 |
| media | 38 | 生图/生视频意图 + 语音清洗 |
| corpus | 108 | 意图分类器压力语料 |
| reset | 31 | 审核拒答 / 上下文重置（幂等） |
| panel | 39 | 面板服务端 + 字段全覆盖 |

**字段全覆盖校验**：`panel-selftest` 第 0 项递归比对 `config.json` 全部叶子与面板三张策略表（editable/readonly/hidden），未登记即失败。这条已两次拦住「加了配置忘上版面」。

---

## 五、五方评审记录（关键结论）

参与：DeepSeek / Claude / GPT / Gemini / Qwen（四家经子智能体调度）。

### 5.1 整体状态判定

**五家一致：亚健康**——运行面健康，工程面偏脆。12 小时连修 8 个 bug 说明"上线后第一次被真实流量压到路径密集区"。

### 5.2 私聊 B站 功能（两轮定稿）

| 分歧 | 最终裁决 |
| --- | --- |
| 要不要接 ASR | **5:0 否决**，首版字幕优先 + 抽帧兜底 |
| 帧数 | **5:0 选按档 4/6/8**（<2min / 2~15min / >15min） |
| 分辨率 | **5:0 选 768**，小字场景升 1024 |
| "这个视频怎么样" | **4:1 选直接分析**，不追问 |
| 长视频远程抽帧 | 可行但不做首版 |

**行为**：裸链接只登记不下载；说「下载」发文件；说「分析/怎么看」抽帧看内容。

### 5.3 明确不做（五家一致）

入站防抖合并（时序风险）、别名唤醒（转述误唤醒）、引用合并转发取图（低频+新增失败路径）、自动删会话文件、拆 bridge.mjs。

---

## 六、已知坑（按踩过的顺序）

1. **改了没重启**：`config.json` 只在启动时读。`doctor.sh`【6】会用「代码 mtime + 配置内容指纹」判断。
2. **心跳与 ws 耦合**（已修）：早期心跳挂在 `ws.onopen`，QQ 掉线时心跳停更 → watchdog 每 5 分钟误杀。
3. **配置面板清空白名单**（已修）：前端 `Number()` 变 NaN → 服务端解析成 `[]` → 群聊静默全哑。
4. **QQ 账号冻结**：高频媒体消息（尤其语音）+ 秒回是诱因。旋钮：`session.replyDelayMs`、`voice.groupIds`、`bilibili.sendCooldownMs`。
5. **降权失效**：`qqagent` 用户不存在时会静默以 root 跑。已加硬断言。
6. **sessions 属主**：出现 root 属主条目会导致 agent 扫盘 EACCES，全群哑火。watchdog 自愈。
7. **会话文件不自动清理**：有 `sessions-cleanup.sh`（只报告）+ 周报 cron，删不删由人定。
8. **NapCat WebUI 不遵守 host 配置**：`webui.json` 写 127.0.0.1 但监听 0.0.0.0，用 iptables 兜底。
9. **一条消息回三遍**：见第三节 bug #1。
10. **发送静默失败**：见 bug #9。QQ 内核 `sendMsg` 超时会返回 retcode 1200。
11. **快速登录成功率 85%**：20 次尝试失败 3 次，失败原因唯一（腾讯判定 session 失效）。密码登录要过滑块，无界面环境做不到。
12. **NapCat 每 120 秒换二维码**：扫码窗口很短，邮件里的码大概率过期，**解码链接才是关键**。
13. **预览图日志截断 ≠ 实际截断**：`prompt.slice(0,60)` 只是日志显示，实际传的是全文。

---

## 七、DSH 升级手册（重点）

### 7.1 目标版本差异

`0.2.2-rc.5` → `0.3.0-rc.1`（2026-12-12 发布，`next` 通道）

**底层框架升级**：
```
@deepseek-ai/cordis    4.1.0 → 4.2.0    ← 插件框架，我们的面板依赖它
schemastery            3.19  → 3.20
cordis-plugin-timer    1.2   → 1.3
cordis-plugin-loader   1.1   → 1.2
```

**90+ 个子包整体跃迁到 0.3.0-rc.1**

**新增能力**：
```
dsh-session-persistence-sqlite   会话持久化到 SQLite（可能影响 sessions 目录）
dsh-session-auto-resume          会话自动恢复
dsh-timeline
dsh-read-aloud-bundle
dsh-cua-mcp
```

**移除**：`dsh-deepseek-chat-import`、`dsh-personalized-recommendations`

### 7.2 风险点（按严重程度）

**P0 — SDK 协议可能变化**
桥接通过 `dsh --profile sdk` 的子进程 JSON-RPC 通信，用的方法：`initialize` / `session/prompt` / `session/query` / `session/resume` / `session/wait` / `session/working-directory/*` / `shutdown`。**任何一个变签名，QQ 机器人直接哑火**。

**P0 — 插件 API（cordis 4.1 → 4.2）**
`dsh-qq-panel` 依赖：
```
ctx.webServer.register()
ctx.effect()
ctx.connection.requestRejection()
ctx.slots.inject('sidebar.panellist.actions' / 'settings.section')
```
cordis 大版本变动可能改这些。面板挂了不影响 QQ，但会失去配置界面。

**P1 — profile 配置格式**
`cordis.patch.yml` 的 `insert` / `remove` 语义、`!!js` 标签解析是否兼容。

**P1 — 会话持久化**
新增 `dsh-session-persistence-sqlite`，可能改变 `/var/lib/qqagent/sessions/` 的存储格式 → **旧的会话记忆可能读不出来**。

**P2 — compaction 行为**
`dsh-compaction-basic` 升版，压缩阈值参数名/语义可能变。我们的配置是 `thresholdRatio: 0.70` / `headroomTokens: 40960`。

### 7.3 升级前必做

```bash
# 1) 全量备份
tar czf /root/backup-before-dsh-030-$(date +%Y%m%d-%H%M).tar.gz \
  /root/qq-dsh-bridge/config.json \
  /root/qq-dsh-bridge/context-state.json \
  /var/lib/qqagent/.dsh/profiles \
  /root/.dsh/profiles/web \
  /root/plugins \
  /root/.dsh/.credentials.yaml

# 2) 记录当前版本与可用状态
dsh --version > /tmp/dsh-version-before.txt
bash /root/qq-dsh-bridge/selftest-all.sh > /tmp/selftest-before.txt 2>&1
systemctl is-active qq-dsh-bridge > /tmp/svc-before.txt

# 3) 备份当前安装（回滚用）
npm ls -g @deepseek-ai/dsh --depth=0
```

### 7.4 升级步骤

```bash
# 停桥接（先停，避免升级期间半死不活）
systemctl stop qq-dsh-bridge

# 升级 DSH
npm i -g @deepseek-ai/dsh@0.3.0-rc.1

# 验证 CLI 能起
dsh --version

# 重启 Web（面板随之加载）
systemctl restart dsh-web
sleep 8
curl -s -o /dev/null -w "web=%{http_code}\n" http://127.0.0.1:3081/

# 重启桥接
systemctl restart qq-dsh-bridge
sleep 15
```

### 7.5 升级后验证清单

```bash
# ① DSH 初始化（最关键——SDK 协议是否兼容）
journalctl -u qq-dsh-bridge -n 60 --no-pager | grep -E "DSH SDK 初始化成功|error"

# ② OneBot 连接
journalctl -u qq-dsh-bridge -n 30 --no-pager | grep -E "OneBot 已就绪"

# ③ 连接数必须为 1
PID=$(systemctl show -p MainPID --value qq-dsh-bridge)
ss -tnp | grep "pid=$PID" | grep -c 3001

# ④ 面板字段
curl -s http://127.0.0.1:3081/api/qq-panel/state | head -c 200

# ⑤ 全量回归
bash /root/qq-dsh-bridge/selftest-all.sh

# ⑥ 真实收发（群里 @ 一次 / 私聊发一句）
journalctl -u qq-dsh-bridge -f | grep -E "收到消息|回复"

# ⑦ 语音、生图各试一次
```

### 7.6 回滚方案

```bash
systemctl stop qq-dsh-bridge
npm i -g @deepseek-ai/dsh@0.2.2-rc.5
systemctl restart dsh-web
systemctl restart qq-dsh-bridge

# 若 profile 被改坏，从备份恢复
tar xzf /root/backup-before-dsh-030-*.tar.gz -C /
```

### 7.7 我的判断

**不建议直接上生产**。两个 P0 风险（SDK 协议 + 插件 API）都是"挂了就很难当场定位"的类型。

更稳的路径：先在临时目录装一份 0.3.0-rc.1，用独立 profile 跑我们的 `selftest` 和面板自测，确认没 break 再动生产。需要的话我可以搭这个隔离环境。

---

## 八、日常运维速查

```bash
# 体检
bash /root/qq-dsh-bridge/doctor.sh

# 回归
bash /root/qq-dsh-bridge/selftest-all.sh

# 看实时日志
journalctl -u qq-dsh-bridge -f | grep -vE "心跳正常|model listing"

# 改配置（不用面板时）
vim /root/qq-dsh-bridge/config.json
systemctl restart qq-dsh-bridge
bash /root/qq-dsh-bridge/doctor.sh     # 【6】确认已生效

# 会话占用
bash /root/qq-dsh-bridge/sessions-cleanup.sh          # 只报告
bash /root/qq-dsh-bridge/sessions-cleanup.sh --apply  # 归档

# 熔断解锁（万一触发）
rm -f /root/qq-dsh-bridge/.restart-halted /root/qq-dsh-bridge/.restart-history
systemctl start qq-dsh-bridge
```

**紧急联系/告警**：邮件自动发到管理员邮箱；掉线 10 分钟、发送失败、重启熔断都会触发。

---

## 九、待办（没做但记着的）

| 项 | 说明 |
| --- | --- |
| 多主体检测 | 生图描述里出现两个"一位 XX"时先问一句 |
| 引用合并转发取图 | `get_forward_msg` 展开节点 |
| 配置面收敛 | 97 个可写字段偏多，按"近 30 天未使用"分批折叠 |
| 出站幂等 | 去重只挡入站；重启补推可能重复回复（Qwen 提出） |
| 时间源 | TTL/冷却依赖 `Date.now()`，NTP 跳变会失效（Qwen 提出） |
