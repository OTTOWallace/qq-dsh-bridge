# 关联应用与引用清单

> 换机器、重装、排障前先看这份。所有路径、端口、服务名、端点都在这里。
> 真实 QQ 号 / 群号 / 密钥一律不写进仓库，用 `<QQ>` `<群号>` 占位，查法见文末。

## 一、拓扑

```
                    ┌──────────────────────────────┐
   QQ 客户端/群  ←→  │ NapCat（QQ 协议端，开源）      │  opt/QQ + napcat 补丁
                    │  · OneBot ws :3001            │
                    │  · WebUI    :6099             │
                    └──────────────┬───────────────┘
                                   │ ws（OneBot 11）
                    ┌──────────────▼───────────────┐
                    │ qq-dsh-bridge（本仓库）        │  systemd, root
                    │  bridge.mjs                   │
                    └───┬─────────┬────────┬───────┘
                        │         │        │
        ┌───────────────▼──┐  ┌───▼────┐  ┌▼─────────────────┐
        │ dsh --profile sdk│  │ 百炼 TTS │  │ 老张 GPT 生图      │
        │ （stdio JSON-RPC）│  │ 语音复刻 │  │ 百炼 wan 视频      │
        └────────┬─────────┘  └─────────┘  └──────────────────┘
                 │
        ┌────────▼─────────┐
        │ DeepSeek API      │
        └──────────────────┘

          ┌────────────────────────────────────┐
          │ dsh-web :3081（GUI，前面 3080 网关） │
          │  └─ dsh-qq-panel 插件（独立项目）    │
          │      读写 config.json + systemctl    │
          └────────────────────────────────────┘
```

## 二、systemd 服务

| 服务 | 作用 | 运行身份 | 备注 |
| --- | --- | --- | --- |
| `qq-dsh-bridge.service` | 本仓库主程序 | root | `Restart=always`，`RestartSec=10` |
| `nc_<QQ>.service` | NapCat（QQ 协议端） | root | 由 `/root/napcat.sh` 安装器创建，服务名带机器人 QQ 号 |
| `dsh-web.service` | DSH Web GUI（:3081） | root | 配置面板宿主 |
| `dsh-gate.service` | 登录网关（:3080 → 3081） | root | `/opt/dsh-gate/gate.mjs` |
| `dsh-web-restart.service` | 每周定时重启 Web（reclaim Node 内存） | root | 已修：原来写了 `Requires=dsh-web.service`，重启 dsh-web 会把自己的 oneshot 一起 TERM 掉 → 每次记 failed。现改为 `After=` + `KillMode=none` |

Drop-in：`/etc/systemd/system/qq-dsh-bridge.service.d/memory.conf` → `DSH_SDK_MAX_OLD_SPACE_MB=1024`

## 三、端口

| 端口 | 监听 | 用途 |
| --- | --- | --- |
| 3001 | 127.0.0.1 | OneBot WebSocket（NapCat 提供，桥接消费） |
| 6099 | 0.0.0.0（**已被 iptables 限制为回环**） | NapCat WebUI（扫码登录、配置）。NapCat 4.18.41 不遵守 `webui.json` 里的 `host=127.0.0.1`，仍在 0.0.0.0 监听，故用 `iptables -I INPUT -p tcp --dport 6099 ! -i lo -j DROP` 兜底，watchdog 每分钟自愈该规则 |
| 3081 | 127.0.0.1 | DSH Web（配置面板宿主） |
| 3080 | 127.0.0.1 | DSH 登录网关，反代 3081 |
| 4001 / 4301 / 4310 | 127.0.0.1 | QQ 内部 IPC，勿动 |

## 四、关键路径

| 路径 | 内容 | 是否入库 |
| --- | --- | --- |
| `/root/qq-dsh-bridge/` | 本仓库：bridge.mjs、voice.mjs、脚本、文档 | ✅ |
| `/root/qq-dsh-bridge/config.json` | 本地配置（群号、管理员、cookie） | ❌ gitignore |
| `/root/qq-dsh-bridge/context-state.json` | 会话档位（gen/count/tokens） | ❌ |
| `/root/qq-dsh-bridge/{voices,images,videos,downloads,persona}/` | 运行产物与人设素材 | ❌ |
| `/root/Napcat/` | NapCat + QQ 客户端（729M） | ❌ 独立安装 |
| `/root/Napcat/log/napcat_<QQ>.log` | NapCat 日志（掉线/扫码/登录错误都在这） | ❌ |
| `/var/lib/qqagent/` | 降权 agent 的 HOME（67M） | ❌ |
| `/var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml` | QQ 侧 agent 配置（模型目录、压缩阈值、人设规则） | ❌ 但**重要**，见第六节 |
| `/var/lib/qqagent/sessions/--var-lib-qqagent-workspace--/` | QQ 侧会话文件（zstd jsonl） | ❌ |
| `/root/.dsh/` | DSH 主目录（凭据、profiles、archive） | ❌ |
| `/root/plugins/dsh-qq-panel/` | 配置面板插件（独立项目，link 进 web profile） | ❌ 建议另建仓库 |
| `/opt/dsh-gate/gate.mjs` | 登录网关 | ❌ |
| `/root/napcat.sh` | NapCat 官方安装脚本 | ❌ |

## 五、凭据与密钥（只记位置，不记值）

| 文件 | 包含 |
| --- | --- |
| `/root/.dsh/.credentials.yaml` | `DEEPSEEK_API_KEY`、`LAOZHANG_API_KEY`、`LAOZHANG_ACCESS_TOKEN`、`DASHSCOPE_API_KEY`、`LAOZHANG_3ZHE_API_KEY` |
| `/var/lib/qqagent/.dsh/.credentials.yaml` | 降权 agent 自己的凭据记录 |
| `config.json` → `bilibili.cookie` | B 站 SESSDATA（可选，1080P 需要） |

注入方式：桥接启动时读凭据并通过**环境变量白名单**传给 dsh 子进程（`dsh.keepEnv` 可扩展）。降权实例拿不到老张/阿里密钥。

## 六、最容易被忘记的配置：sdk profile

`/var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml`

这份文件决定了 QQ 侧 agent 的行为，**不在本仓库里**，但改错会导致：

| 字段 | 当前值 | 忘了会怎样 |
| --- | --- | --- |
| `llm-deepseek.config.defaultContextWindow` | 131072 | 回到 1M → 自动压缩永不触发 → 会话无限增长 → CDN 断流死锁 |
| `models[].maxTokens` | flash 8192 / v4-pro 24576 | 太大 → 压缩预算为负 → 启动报错 |
| `compaction-basic.config.thresholdRatio/headroomTokens` | 0.70 / 40960 | 阈值变 727K → 同上死锁 |
| `system-prompt.personaSuffix` | 大肥鱼人设 + 语音/余额/文件投递规则 | 机器人性格和规则全变 |
| 插件禁用列表 | commands / command-compact / tool-working-directory 等 | 多出用不到的功能，请求体变大 |

修改后必须：`python3` 用支持 `!!js` 标签的 YAML 加载器校验 → `systemctl restart qq-dsh-bridge`。

## 七、外部 API 端点

| 端点 | 用途 | 凭据 |
| --- | --- | --- |
| `api.deepseek.com` | agent 主模型 | `DEEPSEEK_API_KEY` |
| `api2.laozhang.ai` | GPT 生图（gpt-image-2）、Claude/GPT/Gemini 评审、余额查询 | `LAOZHANG_API_KEY` |
| `dashscope.aliyuncs.com` | TTS（qwen-audio-3.1-tts-flash）、视频（wan3.0-video） | `DASHSCOPE_API_KEY` |
| `api.bilibili.com` / `www.bilibili.com` | 视频信息 / 播放流 | 可选 SESSDATA |
| `qzone.qq.com` | 图片下载 Referer | — |

## 八、关联插件与应用

| 应用 | 与本仓库关系 | 位置 |
| --- | --- | --- |
| `dsh-qq-panel` | **单向依赖**本仓库：读 `config.json`、`systemctl restart`、`journalctl` | [`OTTOWallace/dsh-qq-panel`](https://github.com/OTTOWallace/dsh-qq-panel) → `/root/plugins/dsh-qq-panel` |
| `dsh-yubagu` | QQ 侧人设插件（撞词表） | `/root/plugins/dsh-yubagu`（link 进 sdk profile） |
| `dsh-memewiki` | 梗百科，QQ 侧使用 | sdk profile 依赖（github:thawline/dsh-memewiki） |
| `dsh-usage-board` | Web 侧用量看板 | `/root/plugins/dsh-usage-board` |
| `dsh-whale-widget` / `dsh-authless` / `dsh-purge-community` | Web 侧 UI 与运维插件 | npm / 本地 tgz |

删掉 `dsh-qq-panel` 不影响桥接运行；删掉本仓库则面板全部操作报错。

## 八之二、跨仓库引用

| 仓库 | 地址 | 关系 |
| --- | --- | --- |
| 本仓库 | https://github.com/OTTOWallace/qq-dsh-bridge | 桥接主程序 |
| `dsh-qq-panel` | https://github.com/OTTOWallace/dsh-qq-panel | 配置面板（消费本仓库的 config.json 与 systemd 服务） |

两边 README 互相引用；面板侧另有一张「字段 ↔ 桥接实现对照表」，改字段前应对一眼。

**唯一没有仓库的东西**（换机器必须手动带走）：

```
/var/lib/qqagent/.dsh/profiles/sdk/cordis.patch.yml   ← QQ 侧 agent 配置（第六节）
/root/.dsh/profiles/web/cordis.patch.yml              ← Web 侧 profile 补丁
/root/.dsh/.credentials.yaml                          ← 凭据
/root/Napcat/  + /root/napcat.sh                      ← NapCat 与安装脚本
/opt/dsh-gate/gate.mjs                                ← 登录网关
/etc/systemd/system/qq-dsh-bridge.service(.d/memory.conf)
```

这几项建议单独打一个 `deploy-snapshot.tar.gz` 存在私有位置（不要进 git）。

## 八之三、资源治理（防无限增长）

| 项 | 策略 | 位置 |
| --- | --- | --- |
| 带外告警 | 掉线 >10 分钟 → 邮件到管理员邮箱（同类告警 30 分钟冷却） | `notify.sh` + `alert.conf`（凭据，gitignore） |
| --- | --- | --- |
| journald | `SystemMaxUse=180M`、保留 14 天 | `/etc/systemd/journald.conf.d/99-size.conf` |
| NapCat 日志 | logrotate：20M 或每日，留 7 份压缩 | `/etc/logrotate.d/napcat` |
| 桥接 cgroup | `MemoryHigh=1200M` / `MemoryMax=1500M`（正常约 600MB） | `qq-dsh-bridge.service.d/memory.conf` |
| 媒体产物 | 发送后 10 分钟删本地文件；启动时 sweep 残留 | bridge.mjs |
| B站下载目录 | 启动 sweep + 发送后 10 分钟清理 | bridge.mjs |
| `.bak` 备份 | 已 git 化，历史备份移出到 `/root/backup-before-cleanup-<date>/` | — |
| 会话文件 | `sessions-cleanup.sh`：**默认 dry-run 只报告**，`--apply` 归档到 `/root/archive-sessions/<时间戳>/`，`--purge` 才真删；cron 每周一 09:00 出一份占用报告 | `/root/qq-dsh-bridge/sessions-cleanup.sh` + `/etc/cron.d/qq-sessions-report` |

## 八之三之二、QQ 掉线的自动恢复（能做到哪一步）

**能自动的部分**：NapCat 的快速登录（`-q <QQ>`）本身就是自动登录。实测 20 次尝试、3 次失败（**85% 成功率**），
失败原因只有一类：`你的用户身份已失效，为保证账号安全，请你重新登录。` —— 腾讯判定 session 失效，
技术上无法绕过（密码登录要过滑块验证，无界面环境做不了）。

**自动化的补救**：

| 环节 | 机制 |
| --- | --- |
| 进程挂了 | `watchdog.sh` 每 60s 检查 `nc_*` 服务，未运行就 `systemctl start`（触发快速登录） |
| 掉线检测 | 桥接连续 10 分钟不可达 → 写 `.onebot-down` |
| 邮件告警 | `.onebot-down` + 10 分钟 → `notify.sh` 发邮件 |
| **二维码推送** | `qr-push.sh`（cron 每 3 分钟）：处于等扫码状态时，把**最新二维码 + 解码链接**发邮件；每张码只推一次，每小时上限 5 封 |

**关键限制**：NapCat 每 **120 秒**自动换码。所以邮件里的码大概率在你打开时已过期——
真正好用的是邮件里的**解码链接**（`https://txz.qq.com/p?k=...`），手机浏览器打开有机会直接确认登录。

**减少失效概率**：登录后到手机 QQ 的「登录设备管理」把服务器这台标记为可信设备；
不要在别处用同一账号登录；不要改密码。

## 八之四、带外告警

QQ 掉线/冻结时机器人**自己发不出消息**，只能靠外部渠道通知。

| 环节 | 实现 |
| --- | --- |
| 检测 | 桥接心跳连续 20 次（≈10 分钟）发现 OneBot 不可达 → 写 `.onebot-down`（时间戳）；重连成功自动删除 |
| 发送 | `watchdog.sh` 每分钟检查该文件，超过 10 分钟调 `notify.sh` 发邮件 |
| 渠道 | QQ 邮箱 SMTP over TLS（`smtp.qq.com:465`），发件人=机器人邮箱，收件人=管理员邮箱 |
| 发送实现 | **python3 smtplib**（curl 的 AUTH PLAIN 挑战式与 QQ 不兼容，实测 535/67 失败；smtplib 235 成功） |
| 冷却 | 同主题 30 分钟内只发一次（防掉线时刷爆邮箱） |
| 降级 | 未配置 SMTP 凭据时只写 syslog，不报错、不阻塞 |
| 邮件内容 | 掉线时长、可能原因（冻结/需重登/客户端崩溃）、服务状态、NapCat 最近一条登录日志、处理步骤 |

**启用方式**（必须做，否则只记日志不发邮件）：

```bash
cd /root/qq-dsh-bridge
cp alert.conf.example alert.conf
vim alert.conf            # 填 SMTP_USER（发件 QQ 邮箱）和 SMTP_PASS（16 位授权码）
chmod 600 alert.conf
./notify.sh "测试" "配置完成"   # 收件箱应收到
```

授权码不是登录密码：QQ邮箱 → 设置 → 账户 → POP3/IMAP/SMTP 服务 → 生成授权码。

**自动备份不做**：管理员手动打服务器快照。`REFERENCES.md` 第八之三节列出哪些目录必须包含在快照里。

## 八之五、面板字段覆盖策略（防止"加了配置忘上版面"）

面板把 config 的每个叶子字段显式登记为三种之一：

| 类别 | 数量 | 含义 |
| --- | --- | --- |
| `editable` | 88 | 可通过面板修改（白名单 + 类型校验 + 版本锁） |
| `readonly` | 15 | 只读展示：路径、上游地址、提权入口、凭据状态、危险开关 |
| `hidden` | 7 | 完全不露：实现细节（重连退避、轮询节奏、本地合成参数、HTTP 超时） |

**强制校验**：`panel-selftest.mjs` 第 0 项递归提取 config 全部 108 个叶子，与三张表做差集，未登记字段直接测试失败。

**为什么有这条**：本项目真实踩过——`session.outbound` 三项代码加了却忘了上面板，靠人工核对才补上。现在新增配置字段必须走：写进三张表之一 → 跑 `panel-selftest`。

## 八之六、DSH 版本兼容记录

| DSH 版本 | 验证时间 | 结果 |
| --- | --- | --- |
| `0.2.2-rc.5`（latest） | 2026-12-07 ~ 12-13 | 长期运行 |
| `0.3.0-rc.1`（next） | **2026-12-14** | **全部通过** |

0.3.0 升级时重点验证的四个风险点及实测结果：

| 风险 | 结果 |
| --- | --- |
| **SDK 协议**（`initialize`/`session/prompt` 等）是否变签名 | ✅ 未变，`flash DSH SDK 初始化成功` |
| **cordis 4.1 → 4.2** 插件 API 是否破坏 | ✅ 未破坏，面板 97 字段正常，`/api/qq-panel/state` 200 |
| **profile 配置格式**（`cordis.patch.yml` / `!!js`） | ✅ QQ 侧 profile 未被改写，`contextWindow: 131072` 等原样保留 |
| **compaction 参数语义** | ✅ 压缩阈值配置仍生效，档位统计正常 |

升级后实测通过的链路：文字对话、TTS 语音、`/deepdark`（v4-pro 思考链）、生图 API、
面板读写、`selftest-all.sh` 五段。

**注意**：0.3.0 目前是 `next` 通道的 RC，官方 `latest` 仍是 `0.2.2-rc.5`。
本机已切到 0.3.0-rc.1 并在跑，如需回滚：

```bash
systemctl stop qq-dsh-bridge
npm i -g @deepseek-ai/dsh@0.2.2-rc.5
systemctl restart dsh-web && systemctl restart qq-dsh-bridge
```

## 九、定时任务

```
* * * * * /root/qq-dsh-bridge/watchdog.sh        # 每分钟
25 3,9,15,21 * * * "/root/.acme.sh"/acme.sh ...  # 证书续期，与本项目无关
```

`watchdog.sh` 做三件事：sessions 属主自愈（非 qqagent → chown）、内存过低重启、心跳停滞 >240s 重启。
带 `flock` 互斥，避免 cron 重叠执行。

## 十、版本对应（2026-12-07 实测）

| 组件 | 版本 | 说明 |
| --- | --- | --- |
| Node | v24.22.3 | 用内置 WebSocket / fetch，无第三方运行时依赖 |
| **DSH** | **0.3.0-rc.1**（原 0.2.2-rc.5） | 两版均实机验证通过；升级时 SDK 协议与 cordis 插件 API 均未破坏 |
| NapCat Core | 4.18.41 | 比公开 latest（4.18.37）新 |
| QQ（Linux NT） | 3.2.34-53644 | 与 NapCat 4.18.41 配套 |
| DSH | 0.2.2-rc.5 | = npm latest |
| ffmpeg | 8.0.1 | B站转封装/压缩 |
| Python | 3.14 | 只有 `pinyin_rules.py` 用 |

**QQ 与 NapCat 强绑定**：单独升任一方都可能失效。升级顺序：查 NapCat release 支持哪个 QQ → 升 NapCat → 升 QQ → 扫码。

## 十一、迁移到新机器的检查清单

```bash
# 1) 系统依赖
node >= 22 / ffmpeg / python3 / zstd / flock

# 2) NapCat + QQ（独立安装，非本仓库）
#    装完确认 OneBot ws 在 127.0.0.1:3001

# 3) 本仓库
git clone <this-repo> /root/qq-dsh-bridge
cp config.example.json config.json     # 再手填群号/管理员/音色

# 4) DSH
npm i -g @deepseek-ai/dsh

# 5) 凭据（不要进 git）
/root/.dsh/.credentials.yaml           # DEEPSEEK / LAOZHANG / DASHSCOPE

# 6) 降权用户
useradd -r -m -d /var/lib/qqagent qqagent
#    并把 sdk profile（第六节那份 cordis.patch.yml）放回
#    /var/lib/qqagent/.dsh/profiles/sdk/

# 7) systemd
systemctl daemon-reload && systemctl enable --now qq-dsh-bridge
cp watchdog.sh 到 cron

# 8) 自检（必做）
bash doctor.sh
bash selftest-all.sh
#    再在群里 @ 一次，确认「收到消息 → 回复」链路
```

## 十二、已知坑（按踩过的顺序）

1. **改了没重启**：`config.json` 只在进程启动时读一次。`doctor.sh`【6】节用「代码 mtime + 配置内容指纹」判断，会提示。
2. **重启打断长任务**：重启会杀掉正在跑的 DSH turn，B站下载也会中断（临时目录由 `sweepDownloadDir` 在下次启动清扫）。
3. **心跳与 ws 耦合**（已修）：早期心跳挂在 `ws.onopen` 里，QQ 掉线时心跳停更 → watchdog 每 5 分钟误杀。现在心跳常驻。
4. **配置面板清空白名单**（已修）：旧版 `numbers` 字段被前端 `Number()` 变成 NaN → 服务端解析成 `[]` → 群聊静默全哑。现在坏值整体拒绝 + 清空需二次确认。
5. **QQ 账号被冻结**：高频媒体消息（尤其语音）+ 秒回是典型诱因。相关旋钮：`session.replyDelayMs`、`voice.groupIds`、`bilibili.sendCooldownMs`。冻结时 NapCat 日志是 `Login Error ErrType:1 ErrCode:3`，需要手机端手动解冻后重新扫码。
6. **降权失效**：`qqagent` 用户不存在时会静默以 root 跑。已加硬断言（`dsh.allowRootFallback` 可显式放行）。
7. **sessions 属主**：`/var/lib/qqagent/sessions` 里出现 root 属主条目会导致 agent 扫盘 EACCES，全群哑火。watchdog 会自愈。
8. **会话文件不自动清理**：`/var/lib/qqagent/sessions/` 每换代就多一个目录。现有 `sessions-cleanup.sh`（默认只报告）与周报 cron，但**没有自动删**——删错了记忆就回不来，所以这一步留给人决定。
9. **掉线日志风暴**（已修）：早期断线固定 3 秒重连且每次都打日志，QQ 冻结那晚一小时刷 1100+ 条。现在指数退避（3→60s）+ 每 10 次一条。
10. **NapCat WebUI 不遵守 host 配置**：`webui.json` 写 127.0.0.1 但实际监听 0.0.0.0，已用 iptables 兜底。
11. **没有带外告警**：QQ 掉线/冻结时机器人自己发不出消息，只能靠人发现。doctor.sh 能看状态，但没有主动推送渠道。（已补：见八之四）
12. **一条消息被回三遍**（2026-12-09）：用户只发一张图，桥接回了三次。根因是 `connect()` 没有防重入——`onclose` 里排的 `setTimeout(connect)` 与心跳里的 `_forceReconnect()` 撞在一起，同一个进程里挂出 3 条 WebSocket 到 3001，而 NapCat 对**每条连接都独立广播全量事件**，于是一条消息被处理三次。修复：连接代际令牌（epoch）+ 全局唯一重连定时器 + `connect()` 防重入 + `CONNECTING` 不再被心跳强制拆掉（给 20 秒握手宽限）+ message_id 级去重（键含 self_id/会话维度，5 分钟 TTL，上限 800 条）。

## 十三、查真实值的方法

```bash
# 机器人 QQ 号
systemctl list-units 'nc_*' --no-pager | awk '{print $1}'      # 服务名里的数字
# 或
node -e 'console.log(require("/root/qq-dsh-bridge/config.json").privateAdmin.userIds)'

# 群白名单 / B站群
node -e 'const c=require("/root/qq-dsh-bridge/config.json");console.log(c.whitelist.groupIds, c.bilibili.groupIds)'

# 凭据是否存在（不打印值）
grep -o '^[A-Z_]*' /root/.dsh/.credentials.yaml | sort -u
```

## 八之七、MCP 工具与影子路由（2026-12-17）

- MCP server：`/opt/qq-bridge-mcp/qq-bridge-mcp.mjs`（qqagent 可读；`/root` 是 700 读不到），
  副本 `mcp-bridge-server.mjs`；profile `- insert:` 条目 `mcp-qq-tools`，`serverName: qq`。
- 桥接侧 HTTP 工具服务：`127.0.0.1:3082`，token `/opt/qq-bridge-mcp/token`（644）；
  端点 `/tool/image|video|context|album_list|album_media|messages`。
- 影子路由：`shadow-router-YYYYMMDD.jsonl`（600，14 天轮转，已 gitignore）；
  统计 `node shadow-stats.mjs`；开关 `config.shadowRouter.enabled=false`。
- 详细说明：[SHADOW-ROUTE.md](SHADOW-ROUTE.md)。
