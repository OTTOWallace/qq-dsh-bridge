# MCP 工具与影子路由（Shadow Mode）

> 2026-12-17 更新。记录从「正则意图路由」向「flash agent + MCP 工具」迁移的进度、
> 影子模式 v2 的用法与口径，以及五家模型评审（DeepSeek / GPT / Gemini / Claude / Qwen）的结论与已修项。
> 本文里的群号/QQ 号一律用占位符（`GROUP_ID` / `USER_ID`）。

---

## 1. 背景：为什么从规则改成语义

桥接的 @ 消息处理原本是**规则优先**：

```
B站入口 → B站卡片×下载意图窗口 → 视频(isVideoGenerationIntent)
        → 生图(isImageGenerationIntent) → /deepdark → flash agent
```

意图判定靠正则词表（`MEDIA_I` / `MEDIA_V` / `MEDIA_VERB` / `MEDIA_NEG` / …）。反复踩坑：

| 事故 | 根因 |
|---|---|
| 「生成一张**动画人设**的图片」被判成视频 | `MEDIA_V` 含「动画」；正判 video 先于 image |
| 「按照提示词生成视频」只传了 8 个字 | 生成路径不读上文；分镜脚本没带上 |
| 「根据某某的提示词」匹配错人 | 群聊里第一个 `at` 是机器人自己，遍历漏了后续 @ |
| 超 30 秒视频被悄悄截断成 30 秒 | `Math.min(30,…)` 截断而非拒绝 |

结论（三家评审一致）：**让模型决定「做不做、做什么」，让代码决定「能不能做、对谁做、怎么做」。**

---

## 2. 当前架构

```
QQ 消息 → NapCat(OneBot ws) → bridge.mjs
   ├─ 规则路径（保留，未删）：B站 / 显式指令 / /deepdark / 权限、冷却、配额
   ├─ 结构性判断：@ 检查、群白名单、管理员、开关
   ├─ 记录 lastToolEvent（最近一条进 agent 的消息 = QQ 上下文）
   ├─ HTTP 工具服务 127.0.0.1:3082（token 鉴权）
   │        ▲
   │   MCP server（stdio，/opt/qq-bridge-mcp/qq-bridge-mcp.mjs）
   │        ▲
   └─ flash agent（DeepSeek-V4.1-Flash）→ tool call
```

- DSH 侧用 `@deepseek-ai/dsh-mcp-client`（profile 里 `- insert:` 新增条目）。
- 工具名形如 `mcp__<serverName>__<tool>`，本仓库 `serverName = qq`。
- MCP server 运行在 `qqagent`（降权）用户下，文件必须放在它可读的位置（`/opt/qq-bridge-mcp/`，`/root` 是 700 读不到）。
- token 由桥接启动时生成并写入 `/opt/qq-bridge-mcp/token`（644，qqagent 可读）；MCP server **每次调用重读**，桥接**重启复用**已有 token（避免时序导致 unauthorized）。

---

## 3. MCP 工具（7 个）

| 工具 | 参数 | 说明 |
|---|---|---|
| `mcp__qq__current_context` | — | 当前消息结构化上下文：发送者、@ 的人（排除机器人与 all）、引用消息、最近图片列表（带 `index` 编号与 `url`） |
| `mcp__qq__generate_image` | `prompt`, `aspect_ratio?`, `references?[]`, `reference?` | 文生图 / 图生图。`references` 为参考图 URL 数组（最多 6 张），`aspect_ratio` 如 `16:9`/`9:16`/`1:1` |
| `mcp__qq__generate_video` | `prompt`, `seconds?`, `aspect_ratio?`, `references?[]`, `persona?` | 视频 2~30 秒；`persona: true` 才挂人设外观卡 |
| `mcp__qq__group_album_list` | — | 列出当前群相册（album_id / 名称 / 张数） |
| `mcp__qq__group_album_media` | `album_id`, `random?`, `limit?` | 列出相册照片；`random: true` 时由桥接分页拉全相册再随机抽一张 |
| `mcp__qq__recent_messages` | `limit?` | 读当前群最近消息 |
| `mcp__qq__bili_analyze` | `url?`, `question?` | 分析 B站 视频（仅私聊 + 白名单；来源必须来自当前消息/引用/最近候选，模型不能自己造 URL） |

### 3.1 桥接侧 HTTP 工具服务（127.0.0.1:3082）

| 端点 | 作用 |
|---|---|
| `POST /tool/image` | `{prompt, aspect_ratio?, references?[]}` → `handleImageRequest(event, prompt, opts)` |
| `POST /tool/video` | `{prompt, seconds?, aspect_ratio?, references?[], persona?}` → `handleVideoRequest(event, prompt, isAdmin, prompt, opts)` |
| `POST /tool/context` | 返回结构化上下文（见上） |
| `POST /tool/album_list` | `get_qun_album_list` |
| `POST /tool/album_media` | `get_group_album_media_list`（`random` 时多页合并后随机取 1 张） |
| `POST /tool/messages` | 群最近消息（`groupRecent`） |

鉴权：`x-tool-token` 必须等于 token 文件内容；无 token → 401；没有 QQ 上下文 → 409；未知工具 → 404。
**身份与群号由桥接从 `lastToolEvent` 注入，模型不能自己传。**

### 3.2 上下文指代怎么解

`current_context` 返回（示例）：

```json
{
  "chat_type": "group",
  "group_id": "GROUP_ID",
  "sender": { "user_id": "USER_ID", "name": "…" },
  "message": "把上面那张图改成水彩风格",
  "mentions": ["USER_ID"],
  "quoted": { "user_id": "USER_ID", "name": "…", "text": "…" },
  "recent_images": [
    { "index": 1, "from": "sender", "url": "https://…" },
    { "index": 2, "from": "group", "sender": "USER_ID", "url": "https://…" }
  ]
}
```

系统提示（`personaSuffix`）明确写：**凡是"第2张/上面那张/他的图/按某人提示词"这类指代，先调 `current_context` 拿真实素材，别猜**；并禁止自己写 bash 连 OneBot/NapCat API。

### 3.2.1 私聊 B站 证据门控（2026-12-22）

「如何评价现在汽油价格」曾被 `BILI_ANALYZE_RE` 的「评价」误当成 B站 视频分析。修复：

- 不缩正则；执行前加「证据门控」`biliPrivateRoute(raw,url,picked,intent)`：
  - `explicit`：本条 B站 链接 / 引用 B站 卡片 → 直接处理
  - `recent`：最近 10 分钟登记的候选 — 只有**强指代**（BV/av、「这个视频/刚才的卡片」…）或**整句纯指令**（`评价一下`、`这个值不值`、`怎么看`、`下载发我`…）才用
  - `hint`：明确要处理 B站 视频却没有来源 → 才提示「没找到最近的 B站 视频」
  - 其余 → `none`，交回普通对话（不再吞消息）
- 引用非 B站 消息 / 带其他站链接 → 不回退旧缓存；get_msg 失败保守按 `quotedOther`
- `/tool/bili_analyze` 同门控（仅私聊 + 白名单；url 须在当前消息/引用/指代候选里）

### 3.3 规则让路

`complexImageRef = /群相册|相册|随机|某人|那个人|上面那张|刚才那张|上次那张|根据…提示词/`

命中时 `wantTextGen=false` → 不进生图规则，交给 flash agent 用工具走。其余简单请求仍走规则快路径。

---

## 4. 影子模式 v2（Shadow Mode）

**目的**：在**不改变任何线上行为**的前提下，旁路调用一次 flash 做语义判定，与规则结果对比记账——为"删除意图正则、全面交给 agent"积累证据。

### 4.1 怎么跑

- 触发点：`handleMessage` 里拿到 `rawText` 之后（@ 检查已通过），`void shadowRouter(rawText, meta).catch(() => {})` —— fire-and-forget，不阻塞主链路。
- 规则判定：`isVideoGenerationIntent → video`，`isImageGenerationIntent → image`，否则 `chat`。
- LLM：`deepseek-flash`，`response_format: json_object`，`temperature 0`，`max_tokens 200`，**超时 5 秒**，**并发上限 3**（超限计数 `shadowDropped`，不静默）。
- 归一（对比用）：`image` / `video` / `no_media`（`chat` 与 `none` → `no_media`）。
- 开关：`config.shadowRouter.enabled = false` 可关（默认开）。

### 4.2 记录字段（`shadow-router-YYYYMMDD.jsonl`，每条一行）

```
ts, v, msg_id, chat, is_group, is_admin, has_image, has_reply,
rule, rule_raw, llm, llm_raw, confidence, reason, agree,
latency_ms, parse_ok, model, prompt_v, text(300 字截断)
```

- 失败记录：`parse_ok:false`，带 `error_type`（`timeout` / `http_<status>` / `invalid_action` / `parse`）与 `http_status`。
- 按天分文件；保留 **14 天**（`pruneShadowFiles` 每小时节流执行）；文件权限收紧为 600；已在 `.gitignore` 里（**绝不入库**）。

### 4.3 指标口径（`shadow-stats.mjs`）

```bash
node shadow-stats.mjs            # 默认显示最近 15 条分歧
node shadow-stats.mjs --n=50
```

输出：

- 记录数（v2/v1 分开）、解析失败数与失败类型
- **有效样本** = 至少一方判媒体（`rule` 或 `llm` 不是 `no_media`）—— 主指标；`总体一致率` 会被闲聊稀释，仅作参考
- **3×3 混淆矩阵**（行=规则，列=LLM）
- 候选漏判（rule=no_media → LLM=媒体）/ 候选误判（媒体 → no_media）/ 媒体间互错（image↔video）
- 延迟 p50 / p95（失败样本按 5000ms 计入，避免生存偏差）
- 按文件条数、最近分歧列表

> ⚠️ 规则与 LLM **都不是真值**：分歧只能叫"候选"。要判定谁对，必须人工标注（全部分歧 + 抽一部分两边都判 no_media 的样本）。

### 4.4 灰度门槛（评审给的数字，供参考）

- 跑 2~4 周，人工标注 **≥200 条**媒体相关样本（或按实际流量调整）
- 媒体子集：LLM 召回 ≥ 规则；精确率不低于规则（-2pt 以内可接受）
- 误触发率（烧生成费）≤ 规则
- 解析失败 + 超时 < 1%；延迟可接受
- 达标后：先按群白名单灰度 **5% → 20% → 50%**；保留规则 fallback + 一键回滚
- `/deepdark` 等权限硬规则永不交给 LLM


### 4.5 2026-12-31 更新：shadow-v3 + 离线评测

- **shadow-v3**：用户原文用 `<<<QQ消息开始>>>` / `<<<QQ消息结束>>>` 边界包裹（防把原话当指令）；
  解析/超时失败自动重试一次；仍失败记 `parse_ok:false` + `rule` + `fallback:'rule'`（按规则原判，不否决）。
- **15 天数据（2026-12-16 ~ 12-31）**：173 条；有效样本 9（5.4%）；解析失败 7 条全部发生在 12-21 之前
  （thinking disabled 修复后为 0）；2 处分歧都是规则误判（「生成一段120万字的检讨」「转成图片发给你了」）。
- **离线评测**（`BRIDGE_SELFTEST=shadow-eval node bridge.mjs`）：
  87 条评测集（27 媒体 / 60 非媒体 = 30 真实聊天 + 6 真实有效 + 51 构造边界）；
  **规则准确率 94.3% → LLM 准确率 98.9%**；媒体 precision / recall / F1 = 1.000 / 1.000 / 1.000；
  唯一 LLM 错例：「生成一个 GIF 动图」被判 image（期望 video）。
- 评测集 `shadow-eval-set.jsonl` 只放私有仓库（含真实聊天原文）；公开仓库只有脚本。
- 五家评审结论：**不能全面替换**（样本不足），可做「LLM 否决规则」窄范围灰度（confidence ≥0.8~0.85），
  /画图、配额、30 秒上限等硬规则不动。


### 4.6 否决式复核（Veto Review，2026-12-31）

落地第一步（五家评审：只做「否决」方向、先只开生图）：

- 自然语言生图规则命中后（`/画图` 显式指令在更前面，不受影响）→ 调 `deepseek-flash` 复核：
  边界包裹、**超时 4s、不重试**
- LLM 判 `no_media` 且 confidence **≥ 0.85** → 否决规则、交回普通对话（不生成）
- 其余 → 照旧走生图；**失败 / 超时 / 非法返回 → 按规则原判（不否决）**
- **带图（hasImage）或引用（hasReply）的消息跳过复核**（防图生图/引用场景被误杀）
- video 规则暂不否决；/画图、配额、30s 上限、权限不动
- 记录 `shadow-veto-YYYYMMDD.jsonl`（600、gitignore）；
  开关 `VETO_ENABLED=0`、阈值 `VETO_THRESHOLD`（默认 0.85）
- 自测：`BRIDGE_SELFTEST=veto node bridge.mjs`（4 例：检讨/猫图/AI 低质图/回执；另有 video 跳过）

---

## 5. 五家评审（本次 git 版本）与已修项

评审模型：DeepSeek / GPT / Gemini / Claude / Qwen4-Max。

| 问题 | 结论/处置 |
|---|---|
| 四家称 `if (!agree)` 引用未定义变量 | **误报**：评审材料里漏贴了 `const agree = llm === rule;`；实际代码有（该行在 `shadowRouter` 内） |
| 未检查 `res.ok`，HTTP 错误混成"非 JSON" | ✅ 已修：抛带 `httpStatus` 的错误，失败记录写 `error_type`/`http_status` |
| action 未校验，非法值被归 no_media → 假一致 | ✅ 已修：只接受 `image/video/chat/none`，否则记 `parse_ok:false, error_type:invalid_action` |
| 并发满时静默丢样 | ✅ 已修：`shadowDropped` 计数 + 每 10 条打一次日志 |
| 每条消息同步扫盘 prune | ✅ 已修：每小时一次 |
| 600 权限只在新建时生效 | ✅ 已修：prune 时显式 `chmodSync(600)` |
| `void shadowRouter()` 无 catch → unhandledRejection 风险 | ✅ 已修：调用点 `.catch(() => {})` |
| LLM 没拿到 has_image/has_reply 上下文 | ✅ 已修：给 LLM 加 `[本条带图片×N]` / `[本条是回复引用某条消息]` 前缀 |
| 统计需过滤 v1/parse_ok 并按 msg_id 去重 | ✅ 已修：stats 只取 v2（或回退 v1）、失败单列、msg_id 去重、失败按 5000ms 计延迟 |
| 隐私：原文落盘并外发第三方 | ⚠️ 保留（影子需要原文才能分析）；已加 `.gitignore`、按天轮转、14 天、600 权限；**当前默认开启**，如需 opt-in 可在 config 关 |
| 影子跑的是分类器、不是真 agent 工具选择 | 📌 下一阶段（Claude 建议）：影子跑真实 agent 的 dry-run 工具选择 |
| confidence 未校准 | 📌 不直接当执行阈值 |
| 私有仓库历史里残留一条 v1 影子记录 | 📌 已停止跟踪、未重写历史（私有仓库）；需要彻底清可 `git filter-repo` |

---

## 6. 已知限制 / 下一步

- 影子数据量还很少；真实样本要先积累。
- `ruleRouteOf` 是重新推导的规则结果，不是主流程「真实分支」（例如带图/引用/管理员等条件未纳入）；后续可改为透传实际路由结果。
- 影子只看文本 + 少量标记，没有完整的引用/图片内容；多轮指代会失真。
- 灰度前还需：人工标注流程、按群开关、规则 fallback、一键回滚。
- 更彻底的验证：让真实 agent 在影子模式（dry-run，不执行工具）跑，对比其工具选择与现路由。

---

*最后更新：2026-12-17。相关脚本：`bridge.mjs`、`shadow-stats.mjs`、`mcp-bridge-server.mjs`。*
