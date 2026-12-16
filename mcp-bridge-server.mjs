#!/usr/bin/env node
// QQ 桥接 MCP 工具：把 QQ 能力暴露给 DSH 的 flash agent
// DSH agent（qqagent）→ 本进程（stdio MCP）→ HTTP 127.0.0.1:3082 → bridge.mjs
import { McpServer } from '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@modelcontextprotocol/server/dist/index.mjs'
import { StdioServerTransport } from '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@modelcontextprotocol/server/dist/stdio.mjs'
import { z } from '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/zod/index.js'
import { readFileSync } from 'node:fs'

const TOKEN = readFileSync('/opt/qq-bridge-mcp/token', 'utf8').trim()
const BASE = 'http://127.0.0.1:3082'

async function callTool(path, body) {
  try {
    const r = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tool-token': TOKEN },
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
  inputSchema: { prompt: z.string().describe('画面描述（完整、具体，含风格/比例等）') },
}, async ({ prompt }) => {
  const r = await callTool('/tool/image', { prompt })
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
