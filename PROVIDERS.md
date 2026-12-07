# 换厂商 / 换模型指南

本项目默认接三家：**DeepSeek**（agent 主模型）、**老张 API**（生图，聚合平台）、**阿里云百炼**（TTS + 视频）。

但它们不是绑死的。具体能不能换、怎么换，取决于**协议**而不是厂商名字——下面按"改配置就能换"到"要改代码才能换"排。每一节都给了字段位置、代码入口和验证方法。

> 如果你想让 AI 帮你改，直接跳到文末的[提示词模板](#七让-ai-帮你改的提示词模板)。

## 一、先看结论

| 通道 | 协议 | 换厂商要动什么 | 难度 |
| --- | --- | --- | --- |
| agent 主模型 | DSH provider | 改 DSH profile 的 provider 配置 + `config.json` 里 `dsh.provider/model` | 低 |
| 生图 | **标准 OpenAI Images API** | 只改 `imageGen.baseURL` / `model` + 换 key | 低 |
| 视频 | DashScope 异步任务协议 | 同协议服务商可只改配置；换协议要改 `createVideoTask`/`waitVideoTask` | 中 |
| 语音 TTS | 百炼 `SpeechSynthesizer` 专有接口 | 换厂商基本要改 `buildDashscopeWav` | 中 |

## 二、agent 主模型（DeepSeek）

**配置位置**：`config.json` → `dsh.provider` / `dsh.model`

**真正的模型定义**不在此仓库，在 DSH profile：

```
/var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml     ← QQ 侧（降权用户）
/root/.dsh/profiles/web/cordis.patch.yml                ← Web 侧
```

里面有 `llm-deepseek`（原生 DeepSeek）和 `llm-pi-ai`（OpenAI/Anthropic 兼容供应商）两类条目。换模型有三种做法：

1. **换个 DeepSeek 型号**：只改 `config.json` 的 `dsh.model`（如 `deepseek-v4-pro`），并在 profile 的 `models` 里确认存在。
2. **换成 OpenAI 兼容服务**（含各家聚合平台、自建 one-api）：在 profile 里加 `llm-pi-ai` 的 provider，指定 `baseURL` / `apiKeyEnv` / `models`，再把 `config.json` 的 `dsh.provider` 改成新 provider 名。
3. **换成 Anthropic 协议服务**：同上，`api: anthropic-messages`。

**注意**：`contextWindow` 和 `maxTokens` 必须按目标模型的**真实窗口**填。填大了会导致自动压缩永不触发（本项目踩过：声明 1M 窗口 → 压缩阈值 727K → 会话无限增长 → 上游断流死锁）。参考 `cordis.patch.yml` 里现有的 131072 / 8192 配置。

**验证**：

```bash
grep -A3 "llm-" /var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml | head -20
systemctl restart qq-dsh-bridge
journalctl -u qq-dsh-bridge -n 20 | grep -E "初始化成功|error"
# 再在群里 @ 一次，确认有回复
```

## 三、生图

**协议**：标准 **OpenAI Images API**（`POST /v1/images/generations`、`POST /v1/images/edits`）。

**意味着**：任何 OpenAI 兼容的图像服务都能直接用，包括 OpenAI 官方、Azure OpenAI、自建 one-api / new-api、硅基流动、各类聚合平台。**不需要改代码**。

**改这些**：

```json
"imageGen": {
  "baseURL": "https://你的服务商/v1 的父路径",   // 代码里拼 /v1/images/generations
  "model": "你的模型名",
  "size": "1024x1024",
  "n": 1
}
```

**key 位置**：`/root/.dsh/.credentials.yaml` 里的 `LAOZHANG_API_KEY`（变量名是历史遗留，换成任意服务商都填这个，或改 `resolveImageApiKey()` 读别的变量）。

**代码入口**（要改协议时看这里）：

| 功能 | 位置 |
| --- | --- |
| 文生图 | `bridge.mjs` 的 `generateImageText()` |
| 图生图 | `bridge.mjs` 的 `generateImageEdit()` |
| 返回值解析 | 支持 `data[0].b64_json` 和 `data[0].url` 两种 |

**验证**：

```bash
# 私聊机器人：帮我画一只橘猫
# 日志应出现：绘图已发送(ref=none, 0 张)
journalctl -u qq-dsh-bridge -f | grep -i 绘图
```

## 四、视频

**协议**：阿里云百炼的 **DashScope 异步任务协议**（不是 OpenAI 兼容）：

```
POST {baseURL}/api/v1/services/aigc/video-generation/video-synthesis   (X-DashScope-Async: enable)
GET  {baseURL}/api/v1/tasks/{task_id}                                   (轮询直到 SUCCEEDED)
```

**同协议换法**（比如百炼的其它视频模型、同协议代理）：

```json
"videoGen": {
  "baseURL": "https://dashscope.aliyuncs.com",
  "model": "wan3.0-video",
  "fallbackModel": "wan3.0-video-prime",
  "resolution": "720P",
  "seconds": 10,
  "aspectRatio": "16:9"
}
```

**换协议**（比如换成可灵、Runway、自建视频服务）：必须改两个函数：

| 函数 | 职责 |
| --- | --- |
| `createVideoTask(body, cfg)` | 提交任务，返回 task id |
| `waitVideoTask(id, cfg)` | 轮询到完成，返回视频 URL |

改完保留这两个函数的**签名**，其余逻辑（下载、压缩、发送、审核重试、额度回退）都不用动。

**key**：`DASHSCOPE_API_KEY`（`resolveAliyunApiKey()` 读 `DASHSCOPE_API_KEY` 或 `ALIYUN_API_KEY`）。

**注意**：`isVideoQuotaDenied()` 目前匹配的是阿里 `FreeTierOnly` 的文案，换厂商后这段判定要跟着改，否则"额度不足自动回退"不会触发。

## 五、语音 TTS

**协议**：百炼的 `SpeechSynthesizer` 专有接口（`POST {apiBaseURL}`，返回 `output.audio.url`，再下载音频）。

**换厂商基本要改代码**——因为返回格式、音频编码（本项目按 24kHz / 16bit / 单声道 WAV 处理）、复刻音色的参数传递方式各家都不一样。

| 要做的事 | 位置 |
| --- | --- |
| 改接口地址 / 模型 / 音色 | `config.json` → `voice.apiBaseURL` / `voice.model` / `voice.voiceId` |
| 改请求体与返回值解析 | `voice.mjs` 的 `buildDashscopeWav()` |
| 改音频后处理（重采样、变速） | `voice.mjs` 的 `splitForSpeech()` 与 `writeVoiceFile()` |

**如果新服务是 OpenAI 兼容 TTS**（`/v1/audio/speech`，返回 mp3/opus），最小改法：在 `buildDashscopeWav` 里换请求与返回值，再把音频用 ffmpeg 转成 `24kHz 16bit mono wav`（本项目降级路径 `bibibobo.js` 是纯本地的，可参考它如何产出 WAV）。

**关掉语音**：`voice.enabled: false`。文字功能不受影响。

## 六、换厂商检查清单

改完逐项确认，任何一项不过就别上线：

- [ ] **key 放哪**：只写 `/root/.dsh/.credentials.yaml`，绝不写进 `config.json` 或代码
- [ ] **协议对不上就别只改 baseURL**：OpenAI 兼容 ≠ DashScope ≠ 百炼 TTS
- [ ] **contextWindow / maxTokens 按真实窗口填**（agent 模型），否则压缩死锁
- [ ] **`resolveAliyunApiKey` / `resolveImageApiKey` 读的变量名**是否与新 key 一致
- [ ] **额度/审核错误文案**：`isVideoQuotaDenied()` 等判定是否需要跟进
- [ ] **超时**：新厂商慢的话，`imageGen.timeoutMs` / `videoGen.maxWaitMs` / `voice.timeoutMs` 要调
- [ ] **单测**：`bash selftest-all.sh` 全过（离线部分不受厂商影响）
- [ ] **真实调用**：私聊发一条"帮我画…"、群内 @ 一次、生成一条 3 秒视频
- [ ] **失败路径**：故意填错 key，确认报错信息**可读**且不泄露 key

## 七、让 AI 帮你改的提示词模板

把下面这段连同你的目标服务商文档一起喂给 AI（Claude / GPT / Gemini / DeepSeek 都行）：

```
我在维护一个 QQ ↔ DeepSeek Harness 桥接项目（单文件 bridge.mjs + voice.mjs，Node 24）。

现在要把【生图 / 视频 / TTS / agent 主模型】从【厂商A】换成【厂商B】。

我的目标服务商信息：
- baseURL：
- 认证方式（Bearer / x-api-key / 签名）：
- 请求体格式：
- 返回值格式：
- 额度与错误码文档：

请你：
1. 先判断协议是否兼容现有实现（生图是 OpenAI Images API；视频是 DashScope 异步任务；
   TTS 是百炼 SpeechSynthesizer；agent 走 DSH provider 配置）。
2. 若只需改配置，列出 config.json 要改的字段与值。
3. 若需改代码，指出要改的函数名、当前实现的问题、以及最小改法（保持函数签名不变）。
4. 指出哪些硬编码判定会失效（例如 isVideoQuotaDenied 匹配的是阿里 FreeTierOnly 文案）。
5. 给我验证步骤：怎么确认真的通了，以及怎么验证失败路径不泄露 key。
6. 不要一次改多处，按"改一处 → 验证 → 再改下一处"的顺序给。

约束：不引入新的 npm 依赖，保持单文件结构，改动后必须能通过 bash selftest-all.sh。
```

**给 AI 的额外提醒**（可以一并附上）：

- 项目默认 `contextWindow=131072`、压缩阈值 `81920`——换模型时这两个数字必须重算，否则会重演"压缩永不触发 → 上游断流"的死锁
- 媒体链路是**按量计费**的，改完先设小上限（`maxConcurrent: 1`、`dailyLimitPerUser: 1`）验证，再放开
- 语音/视频这类高频媒体消息是 QQ 风控的主要诱因，换厂商后别第一时间全量开
