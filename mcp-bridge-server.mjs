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
    prompt: z.string().describe('画面描述（完整、具体，含风格/比例等）'),
    reference: z.string().optional().describe('可选：参考图 URL（通常来自 group_album_media 返回的 url），带上则走图生图'),
  },
}, async ({ prompt, reference }) => {
  const r = await callTool('/tool/image', reference ? { prompt, reference } : { prompt })
  return { content: [{ type: 'text', text: r.ok ? (r.note || '已提交') : ('失败：' + (r.error || '未知错误')) }] }
})

server.registerTool('generate_video', {
  title: '生成视频发到 QQ',
  description: '按描述生成一段视频（2~30 秒，默认 10 秒），发到当前 QQ 对话。仅当用户明确要求生成视频时调用。',
  inputSchema: {
    prompt: z.string().describe('视频描述'),
    seconds: z.number().int().min(2).max(30).optional().describe('时长（秒），2~30'),
  },
}, async ({ prompt, seconds }) => {
  const r = await callTool('/tool/video', { prompt, seconds })
  return { content: [{ type: 'text', text: r.ok ? (r.note || '已提交') : ('失败：' + (r.error || '未知错误')) }] }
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
