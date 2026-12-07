# QQ 桥接排障手册（本会话专用）

> **会话定位**：Web 侧 root 会话，专门用于 QQ 桥接（`qq-dsh-bridge`）排障。
> 群里的大肥鱼（QQ 侧）是 sdk profile 的低权 agent，**看不到 /root**，改不了桥接；真正的修在这儿做。
> 首次接触先跑：`bash /root/qq-dsh-bridge/doctor.sh`

## 一、架构一图流

```
QQ 消息 → NapCat(OneBot ws://127.0.0.1:3001)
        → bridge.mjs（root，systemd: qq-dsh-bridge）
        → dsh --profile sdk（flash 常驻 / deep-root 预启动）
        → DeepSeek 官方 API
        → 回复 + 哔哔啵啵语音（百炼 TTS）
```

| 路径 | 作用 |
| --- | --- |
| `/root/qq-dsh-bridge/bridge.mjs` | 桥接主程序（单文件，140KB+） |
| `/root/qq-dsh-bridge/config.json` | 业务开关（白名单、生图、视频、语音、会话预算） |
| `/root/qq-dsh-bridge/context-state.json` | 上下文档位（gen / count / tokens），桥接自己维护 |
| `/root/qq-dsh-bridge/voice.mjs` | TTS 合成与分块 |
| `/var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml` | QQ 侧 agent 的模型 / 压缩 / 人设配置 |
| `/var/lib/qqagent/sessions/--var-lib-qqagent-workspace--/` | QQ 侧会话文件（zstd jsonl） |
| `/opt/dsh-gate/gate.mjs` | Web 登录网关 3080 → 3081 |
| `/etc/systemd/system/qq-dsh-bridge.service` | 服务单元（Restart=always，User=root） |

## 二、症状 → 排查 → 处理

### 1. 某人发消息没反应 / 回「（内部错误：…）」
```bash
journalctl -u qq-dsh-bridge --since "-10min" | grep -E "prompt 失败|内部错误|写锁"
```
| 日志关键字 | 判断 | 处理 |
| --- | --- | --- |
| `already owned by an active write handle` | DSH 会话写锁泄漏 | 桥接会自杀重启（10s 后 systemd 拉起），等即可 |
| `EACCES: permission denied` | sessions 目录被 root 属主污染 | `chown -R qqagent:qqagent /var/lib/qqagent/sessions /var/lib/qqagent/.dsh`（watchdog 也会自动修） |
| `实测上下文 … ≥ 预算` | 正常换代，不是故障 | 无事 |
| `上下文异常 … 已换到 … 自动重试` | 溢出/断流自愈已生效 | 看该轮是否成功；连续出现要查上游 |
| `（处理超时，请稍后重试）` | 单轮超 300s（`session.replyTimeoutMs`） | 看是否大图/长思考；必要时拆任务 |
| 群里完全没反应，日志里**连群消息都没有** | `whitelist.groupIds` 被清空，消息在第一道门禁被静默丢弃 | 填回群号后重启；启动日志 `群白名单(群号)` 与 `群 xxx 不在白名单` 告警可直接定位 |

> **2026-12-06 事故**：配置面板保存时把 `whitelist.groupIds` 写成 `[]`（`numbers` 字段被前端 `Number()` 吃掉变 NaN），
> 而桥接重启后才生效 → 群聊整体哑火且无任何日志。现已：① 桥接启动/拒绝时告警；② 面板 `numbers` 解析修复（需重启 `dsh-web` 生效）。

### 2. `DeepSeek Messages transport failed`（历史死锁）
先确认预算配置还在：
```bash
grep -A6 "id: llm-deepseek" /var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml
grep -A9 "id: compaction-basic" /var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml
cat /root/qq-dsh-bridge/context-state.json
```
- 期望：`contextWindow: 131072`、压缩阈值 81920、`session.maxContextTokens: 90000`
- 若 `contextState` 里某 base 的 `tokens` 长期贴着 90000 但不换代 → 看 `makeSessionId` 是否被改坏
- 细节见 `CONTEXT-GUARD.md`

### 3. 语音不发 / 说一半 / 音色不对
```bash
journalctl -u qq-dsh-bridge --since "-30min" | grep -E "语音|TTS|哔哔啵啵"
```
| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `语音 1/1 … （单条到时长上限，已截断）` | 单条超 `voice.maxSeconds=55` | 正常截断；要更长就改分段策略 |
| 只念了前半段 | `voice.maxChunks=3` 用完 | 提高 maxChunks 或缩短回复（`session.maxReplyLength`） |
| `回落哔哔啵啵` | 百炼接口失败 | 查 DASHSCOPE_API_KEY / 余额 / 限流 |
| 完全没语音 | `voice.enabled=false` 或 `/deepdark` 回复（`skipDeepdark=true`） | 按需改 config |

### 4. B 站链接不下载 / 漏抓
```bash
journalctl -u qq-dsh-bridge --since "-1h" | grep -iE "b站|bili|视频已发送"
```
- 只在 `bilibili.groupIds` 里的群生效（当前 config 里配置的群）
- 未配 SESSDATA 实际最高 720P；`maxSizeMb=300` 超限会跳过
- 下载慢是常态（68MB ≈ 10 分钟），日志停在「清晰度」不等于卡死

### 5. 生图 / 视频失败
```bash
journalctl -u qq-dsh-bridge --since "-30min" | grep -E "生图|画图|video|wan|老张"
```
- 生图走老张 `gpt-image-2`，视频走百炼 `wan3.0-video`
- 视频有额度回退：`wan3.0-video` 被阿里 `FreeTierOnly` 拦截时自动改投 `wan3.0-video-prime`（按量付费），
  日志会打 `被阿里额度策略拦截（FreeTierOnly），自动改用 …`；判定同时看响应 `code` 与 `message`（`isVideoQuotaDenied`）
- 命中政策审核会重试（`retryOnPolicy`/`maxPolicyRetry`），两次仍失败才回落提示
- `maxConcurrent` 满了会排队，表现为“很久才有图”

### 6. 整个机器人哑火
```bash
bash /root/qq-dsh-bridge/doctor.sh          # 先看全貌
systemctl status qq-dsh-bridge --no-pager   # 是否 active
cat /root/qq-dsh-bridge/.heartbeat          # 心跳年龄 > 240s 会被 watchdog 重启
```
排查顺序：服务 → OneBot 端口 3001 → dsh 子进程 → 心跳 → 内存。

### 7. 内存暴涨
```bash
ps -eo pid,rss,args --sort=-rss | head -6
```
- 正常：bridge ~80MB + 每个 dsh 实例 200-350MB
- 单实例 >800MB 或 swap 持续增长：重启服务（会连带回收两个 dsh 子进程）
- `DSH_SDK_MAX_OLD_SPACE_MB=1024` 在 `/etc/systemd/system/qq-dsh-bridge.service.d/memory.conf`

## 三、常用操作

```bash
# 改配置后（bridge.mjs / config.json）
node --check /root/qq-dsh-bridge/bridge.mjs && systemctl restart qq-dsh-bridge

# 改 QQ 侧 agent 配置后（cordis.patch.yml，YAML 里有 !!js 标签，需用支持自定义 tag 的加载器校验）
python3 -c "
import yaml
class L(yaml.SafeLoader): pass
L.add_multi_constructor('tag:yaml.org,2002:js', lambda l,s,n: None)
print('YAML OK', len(yaml.load(open('/var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml'), Loader=L)))"
systemctl restart qq-dsh-bridge

# 上下文护栏自测（离线，不连 QQ）
cd /root/qq-dsh-bridge && BRIDGE_SELFTEST=guard node bridge.mjs

# 强制某人/某群换新会话（编辑档位即可，桥接启动时读）
# 私有：{"flash-private-<QQ>":{"gen":<下一代号>,"count":0,"tokens":90001}} → 下一条必换代
```

## 四、改代码时的铁律

1. **别在跑着真实桥接时直接 `node bridge.mjs`**：会连上 OneBot 造成重复回复。自测必须带 `BRIDGE_SELFTEST=*`。
2. 改 `bridge.mjs` / `config.json` 前先 `cp -a` 备份带时间戳。
3. `cordis.patch.yml` 属主必须保持 `qqagent`（`open(p,'w')` 重写不会改属主，但 `>` 重定向会变 root）。
4. 桥接是 QQ 侧 agent 的宿主，不要从 QQ 侧让它 `systemctl restart qq-dsh-bridge`（自杀）。
5. 会话文件可删可归档，但删之前确认对应 base 已换代（否则下次会重建空会话丢记忆）。

## 五、变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-06 | 上下文死锁修复：窗口 1M→128K、压缩阈值 727K→81.9K、桥接 90K 预算换代 + 溢出自动重跑；私聊旧会话退役到 `-r3` |
| 2026-12-06 | 新增 `doctor.sh` 体检脚本、`CONTEXT-GUARD.md` 复盘、`guard-selftest.mjs` 护栏自测 |
| 2026-12-06 | 视频开启 prime 回退（`fallbackModel: wan3.0-video-prime`）；修正 `FreeTierOnly` 判定——原来只测 `code`（阿里实际放在 `message`），回退永不触发 |
| 2026-12-06 | 群聊哑火事故：面板把 `whitelist.groupIds` 写成 `[]`，重启后群消息被静默丢弃。恢复群号；桥接加白名单告警 |
| 2026-12-06 | B 站转发群改为 `[群A, 群B]` |
| 2026-12-07 | 四家模型（DeepSeek / Claude / GPT / Gemini）全量评审后落地批次1：心跳彻底解耦（onclose 不再停心跳）、私聊准入开关、CQ 码转义、B站流式下载+超时、TTS 下载超时、doctor 注入、降权子进程环境白名单、重连清回调、voiceConfig 补 maxChunks/并发、watchdog flock |
| 2026-12-07 | 批次2（三家交叉审查后落地）：超时串台 abandoned 隔离（120s 兜底 + 子进程退出清理 + 重试定时器去重）、队列上限 maxQueue + 拒单节流、context-state fsync 原子写、降权断言限定 root 场景、B站压缩后超限先清目录 |
| 2026-12-07 | 批次2b+3（三家审查后落地）：生图/视频并发 TOCTOU（占位前移）、用户冷却同步打戳、DSH RPC 180s/prompt 30min 超时、恢复重试沿用 30min（Gemini 抓的真 bug）、prompt 超时标 fatal 自愈重启、doctor 加 QQ 登录态、新增 `selftest-all.sh` 一键回归 |
| 2026-12-07 | 防"改了没重启"：桥接启动时记录 config 指纹到 `.config-applied-hash`，doctor 新增【6】节用「代码 mtime + 配置内容指纹」判断生效状态（mtime 会被面板自测还原误报，故配置改用 hash） |
| 2026-12-07 | 生图/生视频意图改为**统一分类器** `classifyMediaIntent()`（四家两轮交叉评审收敛）：共用排除（问功能/问方法/看图/消费/过去时/转述/否定/疑问）→ 关键词（文生图/图生视频）→ 让图动起来 → 图生图改风格 → 海报封面判图 → 视频正判 → 图片正判 → 省略产物（动词+量词+描述）。修掉 7 处漏判/误判，三家合并 108 条语料全绿 |
| 2026-12-07 | 面板接入 14 个新参数（四家设计）：私聊准入(mode/userIds/限流)、拟人化延迟(range 双数字框)、排队上限、上下文预算、私聊消息上限、B站配对窗口/发送冷却/弱意向限本人/下载超时、TTS 并发与排队；`allowRootFallback` 只读展示不可写；新增 `range` 字段类型（自动纠正顺序） |
| 2026-12-07 | B站卡片改为「卡片 × 下载意图」双向 60s 窗口：卡片暂存/意图暂存，命中才下载；意图分级（强动作直接算，弱动作须带视频语义或指代），排除否定/方法疑问/故障/过去时/评价/非视频客体；同 URL 按 BV 号 30 分钟去重、会话级 60s 发送冷却、下载成功才记账；拟人化延迟（发送侧 600~2000ms + 同会话 FIFO） |
| 2026-12-07 | 批次3收尾（三家审查后）：`BRIDGE_LOG_JSON=1` 结构化日志（含堆栈）、初始化失败脱敏落 `.last-init-error` + 指数退避（10→300s）+ 成功自动清理、doctor 新增【6】初始化错误节 |
| 2026-12-07 | 批次4（拆模块）评估为暂缓：零功能收益、改动面覆盖全部调用点，改为独立窗口执行 |
| 2026-12-07 | 上线基准 sha256：`bridge.mjs=85a86a2a` / `voice.mjs=91ea59f7` / `watchdog.sh=2228ec47` / `doctor.sh=ac82004d` / `config.json=d2f51dff`（前 8 位） |
| 2026-12-06 | 面板二轮（Claude 复审）：bilibili 留空/填0 → `null`（继承白名单，关闭搬运改用 `bilibili.enabled`）；鉴权 fail-closed（无 `ctx.connection` 时写操作强制 `x-qq-panel:1` 自定义头）；`expectedVersion` 必填（428）；重启后等 4s 并比对 `ActiveEnterTimestamp`；日志脱敏加 token/cookie/SESSDATA/QQ 号；整数字段改用 `int` 规则（拒绝小数/0x/布尔）；备份名加 pid+随机后缀；前端只绑一次监听、`needsConfirm` 自动二次确认重发 |
| 2026-12-06 | `dsh-qq-panel` 按 Claude/GPT/Gemini 三方评审重构：接入 `ctx.connection.requestRejection` 鉴权、请求体 32KiB 上限 + 强制 JSON（防 CSRF）、`/state` 只投影 EDITABLE（不再下发 `bilibili.cookie`）、群号严格解析（坏值整体拒绝）、白名单清空二次确认、SHA-256 版本乐观锁（409）、fsync + rename 原子写、备份轮转 20 份、`/save` 串行锁、重启校验真实结果、`ctx.effect` 绑定路由、前端只提交改动字段 + 脏表单保护 + toast 定时器清理 + 去掉 innerHTML。自测 `node /root/plugins/dsh-qq-panel/panel-selftest.mjs`（21 项） |
