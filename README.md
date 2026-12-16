# QQ ↔ DeepSeek Harness 桥接

> **这是五个 AI 模型共同完成的项目。**
> 设计、评审与问题定位由 **DeepSeek**、**Claude**、**GPT**、**Gemini**、**Qwen**（阿里 qwen4-max）五家交叉完成
> （互相评审、互相挑错，多轮会诊）；代码实现、回归测试与线上运维由主控 agent 执行；
> 人类作者负责搭建环境、提出需求与最终验收。
> 详细分工与"AI 协作开发"的如实说明见 [AUTHORS.md](AUTHORS.md)。
>
> **已在 DSH `0.2.2-rc.5` 与 `0.3.0-rc.1` 上实机验证**（对话 / 语音 / 生图 / 生视频 / B站 / 面板 / 回归全通过）。

把 QQ 群和私聊接到 [DeepSeek Harness](https://github.com/deepseek-ai/dsh) agent 上，并附带语音、生图、生视频、B站搬运等能力。

单文件主程序（`bridge.mjs`，约 3200 行），Node ≥ 22，Linux 单机部署，无构建步骤、无前端框架依赖。

> English: A single-file bridge connecting QQ (via NapCat / OneBot 11) to DeepSeek Harness agents, with TTS, image generation, video generation, and Bilibili card forwarding. Linux, Node ≥ 22.

---

## 一、这是什么 / 适合谁

**它做的事**：QQ 消息 → NapCat → 本桥接 → DSH agent → 回复（可选语音）→ 回到 QQ。

**适合你，如果**：
- 你有一台常开的 Linux 机器和一个可以挂机器人的 QQ 号
- 你已经在用或愿意部署 DeepSeek Harness
- 你想要一个能改、能读懂、不需要一整套框架的桥接
- 你接受给生图/视频/语音自备付费 API key

**不适合你，如果**：
- 你想要零成本、零运维的托管服务
- 你不能接受 QQ 账号存在风控风险（**这是真实的，见第三节**）
- 你需要多账号、多机房、Windows 图形界面

## 二、能力一览

| 能力 | 说明 | 需要额外 API |
| --- | --- | --- |
| 群聊 / 私聊接入 | 白名单群 + 私聊准入（`all` / `allowlist`），群聊默认须 @ | — |
| 文字对话 | 走 DSH agent，带工具调用 | DeepSeek |
| 语音回复 | 阿里百炼 TTS 复刻音色，长文自动分块；可设只在指定群/私聊发声 | 百炼 |
| 生图 | 老张 `gpt-image-2`，支持图生图、多参考图、人设外观卡 | 老张 |
| 生视频 | 百炼 `wan3.0-video`，支持参考图、审核自动重试、额度不足回退按量付费 | 百炼 |
| B站卡片转发 | 识别群里的 B站分享卡片 → 解析短链 → 下载 → 转封装/压缩 → 发回群 | — |
| 上下文护栏 | 131072 窗口 / 81920 压缩阈值 / 90K 预算换代 + 溢出自动重跑 | — |
| Web 配置面板 | 独立插件 `dsh-qq-panel`，72 个可编辑字段 | — |
| 运维 | watchdog、doctor 体检、一键回归、邮件带外告警 | 可选 SMTP |

## 三、先看风险（看完再决定要不要装）

1. **QQ 账号风控是真实存在的**。高频媒体消息（尤其语音）+ 秒回是典型诱因，轻则限制、重则冻结需手动解冻。本项目为此内置了 `session.replyDelayMs`（发送侧随机延迟）、`voice.groupIds`（限定语音生效范围）、`bilibili.sendCooldownMs`（发送冷却）、`session.outbound`（出站限流观测）等旋钮，但**不能保证你的账号不出问题**。
2. **媒体链路按量计费**。生图、生视频、TTS 都走商业 API，用量与费用自己控制（`maxConcurrent`、`cooldownMs`、`dailyLimitPerUser`）。
3. **需要自备全部 key**：DeepSeek、老张（生图）、阿里百炼（TTS/视频）。缺哪个，对应功能就不可用，其余功能不受影响。
4. **使用非官方协议**。基于 NapCat 的 QQ 协议端，账号风险、协议失效风险自负，仅供个人学习与自用。

## 四、架构与依赖

```
QQ 客户端 ↔ NapCat（OneBot 11, ws://127.0.0.1:3001）
             ↓
        bridge.mjs（systemd 常驻）
             ├→ dsh --profile sdk（stdio JSON-RPC）→ DeepSeek
             ├→ 阿里百炼（TTS / 视频）
             ├→ 老张 API（生图）
             └→ Bilibili API（卡片解析 / 视频流）
```

| 组件 | 作用 | 来源 |
| --- | --- | --- |
| NapCat | QQ 协议端，提供 OneBot WebSocket | 第三方开源，自行安装 |
| DeepSeek Harness | agent 运行时（`dsh` CLI） | `npm i -g @deepseek-ai/dsh`；**0.2.2-rc.5 / 0.3.0-rc.1 两版均实测可用** |
| OneBot 11 | 桥接 ↔ NapCat 的协议 | 规范 |
| ffmpeg | B站视频转封装/压缩 | 系统包 |

## 五、十分钟跑通（只要文字对话）

```bash
# 1) 依赖
node -v            # 需要 ≥ 22
which ffmpeg zstd  # B站功能才需要
npm i -g @deepseek-ai/dsh

# 2) 代码
git clone <this-repo> /root/qq-dsh-bridge
cd /root/qq-dsh-bridge
cp config.example.json config.json

# 3) 最小配置（只填这几项）
#    privateAdmin.userIds  → 你的 QQ 号
#    whitelist.groupIds    → 允许机器人说话的群号
#    其余保持默认

# 4) 凭据（不要写进 config.json）
cat /root/.dsh/.credentials.yaml
#   DEEPSEEK_API_KEY: sk-...

# 5) 起服务
systemctl enable --now qq-dsh-bridge

# 6) 验证
bash doctor.sh          # 服务/心跳/端口/登录态
bash selftest-all.sh    # 语法 + 四套离线自测 + 线上健康
```

前置条件：NapCat 已装好并开放 `ws://127.0.0.1:3001`，QQ 已登录。

## 六、配置

配置全部在 `config.json`（`config.example.json` 是脱敏模板）。

**必填**：`privateAdmin.userIds`、`whitelist.groupIds`
**媒体功能才需要**：`voice.voiceId` / `voice.workspaceId`（TTS 音色）、`bilibili.cookie`（1080P 需要）
**安全相关**：`privateAllow.mode`、`session.outbound`、`deepdark.groupIds`
**凭据**：`/root/.dsh/.credentials.yaml`，**永远不要提交到仓库**

完整字段说明见 [REFERENCES.md](REFERENCES.md)。

**想换厂商/换模型？** 看 [PROVIDERS.md](PROVIDERS.md)：生图走标准 OpenAI Images API（改配置即可换任意兼容服务）、视频走 DashScope 异步任务、TTS 是百炼专有接口、agent 模型在 DSH profile 里配。里面附了「让 AI 帮你改」的提示词模板。

Web 配置面板是独立插件 [dsh-qq-panel](https://github.com/OTTOWallace/dsh-qq-panel)：运行在 dsh-web 进程里，通过 HTTP 读写 `config.json` 并重启本服务。**只绑本机或内网，不要暴露公网**。

## 七、几个关键设计（如果你想改代码，先读这段）

**上下文三道护栏**：DSH 侧声明 `contextWindow=131072`、压缩阈值 81920；桥接侧再加 90K token 预算换代；溢出/断流错误自动重置会话并重跑。三者配合才能避免"会话无限增长 → 压缩请求本身超限 → 死锁"。

**B站卡片 × 下载意图 60 秒窗口**：见卡片不再直接下载，必须前后 60 秒内有人说"下载这个/求原片/搬运一下"这类话。按 BV 号去重 + 会话冷却 + 下载成功才记账。

**媒体意图统一分类器**：`classifyMediaIntent(text)` 单一路径分流 `image`/`video`/`none`，先排除（问功能、问方法、看图、消费动作、过去时、转述、否定）再正判。"你看下这张图"不会触发画图。

**心跳与连接解耦**：`.heartbeat` 由常驻定时器写，与 OneBot ws 状态无关。否则 QQ 掉线时心跳停更，外部 watchdog 会判定"进程卡死"并周期性误杀。

## 七之五、MCP 工具与影子路由（2026-12 新增）

- flash agent 现在可以直接调 6 个 `mcp__qq__*` 工具：`current_context`（当前消息/引用/最近图片）、
  `generate_image`（含比例与参考图数组）、`generate_video`（秒数/比例/参考图/人设）、
  `group_album_list` / `group_album_media`（群相册，`random:true` 由桥接随机抽图）、`recent_messages`。
- 复杂来源的请求（群相册/相册/随机/某人/上面那张/按提示词…）不再走生图正则，交给 agent 用工具完成。
- **影子模式（shadow-v2）**：规则照常生效，旁路调一次 flash 判断意图并记账，只记录不执行。
  指标与口径见 [SHADOW-ROUTE.md](SHADOW-ROUTE.md)；统计命令 `node shadow-stats.mjs`。
- 影子日志 `shadow-router-*.jsonl` 含聊天原文与 QQ 号，**已 .gitignore，绝不入库**。

## 八、测试

```bash
BRIDGE_SELFTEST=guard  node bridge.mjs   # 上下文护栏 / 会话档位 / usage 解析（34 项）
BRIDGE_SELFTEST=bili   node bridge.mjs   # B站卡片 × 下载意图（50 项）
BRIDGE_SELFTEST=media  node bridge.mjs   # 生图/生视频意图（30 项）
BRIDGE_SELFTEST=corpus node bridge.mjs   # 意图分类器压力语料（108 条）
bash selftest-all.sh                     # 以上全部 + 语法 + 线上健康
```

**不覆盖**：真实 QQ 连接、付费 API 调用、媒体实际生成。这些需要真机和真 key，自行验证。

## 九、已知限制

- 单机、单账号、单实例；没有多租户隔离
- `bridge.mjs` 单文件约 3200 行，还没拆模块（拆了收益低、改动面大）
- DSH SDK 没有 cancel/abort，超时后无法真正中断一轮 turn，靠 `abandoned` 标记 + 120s 兜底 + 自愈重启处理
- 群聊必须 @ 才回复（这是有意的，避免打扰）；没有"叫名字就回"的别名唤醒
- 没有消息合并：用户连发三条会触发三轮
- 会话文件不自动清理，需要自己定阈值
- QQ 与 NapCat 版本强绑定，升级必须成套进行

## 十、修改与贡献

MIT 许可，**随便改、随便用、可以商用**，保留版权声明即可。

欢迎 Issue / PR。但请注意：
- **不要在 Issue 里贴真实 QQ 号、群号、token 或日志原文**（日志里可能含这些）
- 涉及协议行为的问题，先说明 NapCat / QQ / DSH 版本
- 改代码后请跑 `selftest-all.sh`

## 十一、作者与致谢

见 [AUTHORS.md](AUTHORS.md)。

上游与参考：
- [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge)：同源项目的上游，OneBot 消息段与 DSH 协议的坑是那一代趟出来的
- [adj18311/qq-bridge-plus](https://github.com/adj18311/qq-bridge-plus)：本项目的对照基线之一，出站限流与准入自检的思路来自它

## 十二、许可证

[MIT](LICENSE)。依赖的第三方组件有各自许可，使用前自行阅读。
