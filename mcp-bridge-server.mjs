#!/usr/bin/env node
// QQ 桥接 MCP 工具：把 QQ 能力暴露给 DSH 的 flash agent
// DSH agent（qqagent）→ 本进程（stdio MCP）→ HTTP 127.0.0.1:3082 → bridge.mjs
import { McpServer } from '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@modelcontextprotocol/server/dist/index.mjs'
import { StdioServerTransport } from '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@modelcontextprotocol/server/dist/stdio.mjs'
import { z } from '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/zod/index.js'
import { readFileSync } from 'node:fs'

// 每次调用时重新读 token（桥接可能重启换了 token，而本进程还活着时的旧值会 unauthorized）
function token() { return readFileSync('/opt/qq-bridge-mcp/token', 'utf8').trim() }
const BASE = 'http://127.0.0.1:3082'

async function callTool(path, body) {
  try {
    const r = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tool-token': token() },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(15000),
    })
    return await r.json().catch(() => ({ ok: false, error: 'bad response' }))
  } catch (err) {
    return { ok: false, error: '桥接工具服务不可达: ' + err.message }
  }
}

const server = new McpServer({ name: 'qq-bridge', version: '0.1.0' })

server.registerTool('generate_image', {
  title: '生成图片发到 QQ',
  description: '按画面描述生成一张图片，发到当前 QQ 对话。仅当用户明确要求画图/生图时调用。',
  inputSchema: {
    prompt: z.string().describe('画面描述（完整、具体，含风格/构图等）'),
    aspect_ratio: z.string().optional().describe('可选：画幅比例，如 "16:9" / "9:16" / "1:1"（不写则由描述里的比例/默认决定）'),
    references: z.array(z.string()).optional().describe('可选：参考图 URL 数组（来自 group_album_media / current_context.recent_images），带上则走图生图'),
    reference: z.string().optional().describe('可选：单张参考图 URL（等价于 references 只有一张）'),
  },
}, async ({ prompt, aspect_ratio, references, reference }) => {
  const body = { prompt }
  if (aspect_ratio) body.aspect_ratio = aspect_ratio
  if (Array.isArray(references) && references.length) body.references = references
  else if (reference) body.reference = reference
  const r = await callTool('/tool/image', body)
  return { content: [{ type: 'text', text: r.ok ? (r.note || '已提交') : ('失败：' + (r.error || '未知错误')) }] }
})

server.registerTool('generate_video', {
  title: '生成视频发到 QQ',
  description: '按描述生成一段视频（2~30 秒，默认 10 秒），发到当前 QQ 对话。仅当用户明确要求生成视频时调用。',
  inputSchema: {
    prompt: z.string().describe('视频描述'),
    seconds: z.number().int().min(2).max(30).optional().describe('时长（秒），2~30；不写用默认 10 秒'),
    aspect_ratio: z.string().optional().describe('可选：画幅比例，如 "16:9" / "9:16"'),
    references: z.array(z.string()).optional().describe('可选：参考图 URL 数组') ,
    persona: z.boolean().optional().describe('可选：是否挂"大肥鱼"人设外观卡'),
  },
}, async ({ prompt, seconds, aspect_ratio, references, persona }) => {
  const body = { prompt }
  if (seconds !== undefined) body.seconds = seconds
  if (aspect_ratio) body.aspect_ratio = aspect_ratio
  if (Array.isArray(references) && references.length) body.references = references
  if (typeof persona === 'boolean') body.persona = persona
  const r = await callTool('/tool/video', body)
  return { content: [{ type: 'text', text: r.ok ? (r.note || '已提交') : ('失败：' + (r.error || '未知错误')) }] }
})

server.registerTool('current_context', {
  title: '当前 QQ 消息上下文',
  description: '返回当前这条 QQ 消息的上下文：发送者、@ 的人、被引用的消息、最近图片列表（带编号与 URL）。用来解析"第2张/上面那张/他的图/按提示词"等指代——先拿它，别猜。',
  inputSchema: {},
}, async () => {
  const r = await callTool('/tool/context', {})
  if (!r.ok) return { content: [{ type: 'text', text: '失败：' + (r.error || '未知错误') }] }
  return { content: [{ type: 'text', text: JSON.stringify(r.context, null, 1) }] }
})

server.registerTool('bili_analyze', {
  title: '分析 B站 视频',
  description: '分析一个 B站 视频（抽帧+基本信息），把结论发到当前 QQ 私聊。仅当用户明确要你看某个 B站 视频时用；没给 URL 时用当前私聊最近的一个 B站 候选（可用 current_context 的 bili_recent 确认）。不要拿它去分析普通文字或价格问题。',
  inputSchema: {
    url: z.string().optional().describe('可选：B站链接或 BV 号（不给就用最近登记的候选）'),
    question: z.string().optional().describe('可选：想问的问题，默认「这个视频讲了什么？」'),
  },
}, async ({ url, question }) => {
  const body = {}
  if (url) body.url = url
  if (question) body.question = question
  const r = await callTool('/tool/bili_analyze', body)
  return { content: [{ type: 'text', text: r.ok ? (r.note || '已开始分析') : ('失败：' + (r.error || '未知错误')) }] }
})

server.registerTool('group_album_list', {
  title: '列出群相册',
  description: '列出当前 QQ 群的相册（album_id、名称、图片数）。用户提到"群相册/相册里的照片"时先调用它。',
  inputSchema: {},
}, async () => {
  const r = await callTool('/tool/album_list', {})
  if (!r.ok) return { content: [{ type: 'text', text: '失败：' + (r.error || '未知错误') }] }
  const list = r.albums || []
  const text = list.length
    ? list.map((a) => `${a.name}（${a.count} 张） album_id=${a.album_id}`).join('\n')
    : '（这个群没有相册，或账号读不到相册权限）'
  return { content: [{ type: 'text', text }] }
})

server.registerTool('group_album_media', {
  title: '列出/随机抽取相册里的照片',
  description: '列出指定群相册里的照片，返回每张的 url 和描述。传 random=true 时由桥接从整个相册随机抽一张（推荐用于"随机一张/随机一个人"）。拿到 url 后可传给 generate_image 的 reference 参数做图生图。',
  inputSchema: {
    album_id: z.string().describe('相册 id（来自 group_album_list）'),
    random: z.boolean().optional().describe('true=由桥接从整个相册随机抽一张（推荐）；省略则返回列表'),
    limit: z.number().int().min(1).max(30).optional().describe('列表模式返回张数，默认 30'),
  },
}, async ({ album_id, random, limit }) => {
  const r = await callTool('/tool/album_media', random ? { album_id, random: true } : { album_id })
  if (!r.ok) return { content: [{ type: 'text', text: '失败：' + (r.error || '未知错误') }] }
  if (r.random) {
    if (!r.item) return { content: [{ type: 'text', text: '（相册是空的，抽不到照片）' }] }
    const x = r.item
    return { content: [{ type: 'text', text: `随机抽到 1 张（相册共 ${r.total} 张）：\n描述：${x.desc || '（无描述）'}\n上传者：${x.uploader || '未知'}\nurl=${x.url}` }] }
  }
  const items = (r.items || []).slice(0, limit || 30)
  if (!items.length) return { content: [{ type: 'text', text: '（这个相册里没有照片）' }] }
  const text = `共 ${r.total} 张，本次取到 ${items.length} 张：\n` +
    items.map((x, i) => `[${i + 1}] ${x.desc || '（无描述）'}\n    url=${x.url}`).join('\n')
  return { content: [{ type: 'text', text }] }
})

server.registerTool('recent_messages', {
  title: '读取最近群消息',
  description: '读取当前群最近的消息（发言人+内容+时间），用于评价某人的发言或回顾对话上下文。',
  inputSchema: { limit: z.number().int().min(1).max(30).optional().describe('条数，默认 10') },
}, async ({ limit }) => {
  const r = await callTool('/tool/messages', { limit })
  if (!r.ok) return { content: [{ type: 'text', text: '失败：' + (r.error || '未知错误') }] }
  const msgs = r.messages || []
  const text = msgs.length
    ? msgs.map((m) => `[${new Date(m.at).toLocaleTimeString('zh-CN', { hour12: false })}] ${m.who}(QQ ${m.uid}): ${m.text}`).join('\n')
    : '（没有最近消息）'
  return { content: [{ type: 'text', text }] }
})

await server.connect(new StdioServerTransport())
