#!/usr/bin/env node
// 影子路由统计：规则判定 vs LLM 语义判定
// 用法：node shadow-stats.mjs [--n=20]
import { readFileSync, existsSync } from 'node:fs'

const f = '/root/qq-dsh-bridge/shadow-router.jsonl'
if (!existsSync(f)) { console.log('还没有影子记录'); process.exit(0) }
const n = Number((process.argv.find(a => a.startsWith('--n=')) || '--n=15').slice(4))
const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean)
const recs = []
for (const l of lines) { try { recs.push(JSON.parse(l)) } catch {} }
if (!recs.length) { console.log('影子记录为空'); process.exit(0) }

const rules = {}, llms = {}
let agree = 0, disagree = 0
for (const r of recs) {
  rules[r.rule] = (rules[r.rule] || 0) + 1
  const a = r.llm?.action || '?'
  llms[a] = (llms[a] || 0) + 1
  if (r.agree) agree++; else disagree++
}
console.log(`总数 ${recs.length} | 一致 ${agree} | 分歧 ${disagree} (${(disagree / recs.length * 100).toFixed(1)}%)`)
console.log('规则分布:', JSON.stringify(rules))
console.log('LLM 分布:', JSON.stringify(llms))

const missed = recs.filter(r => !r.agree && (r.rule === 'chat' || r.rule === 'none') && (r.llm?.action === 'image' || r.llm?.action === 'video'))
const falsePos = recs.filter(r => !r.agree && (r.rule === 'image' || r.rule === 'video') && (r.llm?.action === 'chat' || r.llm?.action === 'none'))
console.log(`\n潜在漏判（规则=chat → LLM=image/video）: ${missed.length}`)
console.log(`潜在误判（规则=image/video → LLM=chat/none）: ${falsePos.length}`)
console.log(`\n最近分歧（最多 ${n} 条）:`)
for (const r of recs.filter(x => !x.agree).slice(-n)) {
  console.log(`  [${String(r.ts || '').slice(5, 16)}] rule=${r.rule} → llm=${r.llm?.action}(${r.llm?.confidence})  "${String(r.text || '').slice(0, 50)}"`)
  console.log(`      原因: ${r.llm?.reason || ''}`)
}
