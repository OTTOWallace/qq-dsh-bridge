#!/usr/bin/env node
// 影子路由统计（v2）：规则 vs LLM 语义判定
// 用法：node shadow-stats.mjs [--n=15]
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'

const dir = '/root/qq-dsh-bridge'
const files = readdirSync(dir).filter((f) => /^shadow-router(-\d{8})?\.jsonl$/.test(f)).sort()
if (!files.length) { console.log('还没有影子记录'); process.exit(0) }

const recs = []
for (const f of files) {
  for (const l of readFileSync(path.join(dir, f), 'utf8').split('\n')) {
    if (!l.trim()) continue
    try { recs.push(JSON.parse(l)) } catch {}
  }
}
if (!recs.length) { console.log('影子记录为空'); process.exit(0) }

const norm = (x) => {
  const s = String(x || '').toLowerCase()
  if (s === 'image' || s === 'video') return s
  return 'no_media'
}
const KINDS = ['no_media', 'image', 'video']
const n = Number((process.argv.find((a) => a.startsWith('--n=')) || '--n=15').slice(4))

// v2 之后才有 v / parse_ok 字段；v1 记录只在没有 v2 时参与（兼容旧文件）
const v2 = recs.filter((r) => r.v === 2)
const pool = v2.length ? v2 : recs
const okRaw = pool.filter((r) => r.parse_ok !== false)
// 按 msg_id 去重（保留最后一条；没有 msg_id 的 v1 记录不动）
const seen = new Map(); const okRecs = []
for (const r of okRaw) {
  if (r.msg_id) seen.set(String(r.msg_id), r); else okRecs.push(r)
}
for (const r of seen.values()) okRecs.push(r)
const failedRecs = pool.filter((r) => r.parse_ok === false)
const failed = failedRecs.length
const errTypes = {}
for (const r of failedRecs) { const k = r.error_type || 'unknown'; errTypes[k] = (errTypes[k] || 0) + 1 }
const ruleOf = (r) => (r.rule === 'image' || r.rule === 'video' ? r.rule : 'no_media')
const llmOf = (r) => norm(r.llm ?? r.llm_action ?? r.llm_raw ?? '')
const agree = (r) => ruleOf(r) === llmOf(r)

const valid = okRecs.filter((r) => ruleOf(r) !== 'no_media' || llmOf(r) !== 'no_media')
const agreeAll = okRecs.filter(agree).length
const agreeValid = valid.filter(agree).length

// 混淆矩阵：行=规则，列=LLM
const mat = {}; for (const a of KINDS) { mat[a] = {}; for (const b of KINDS) mat[a][b] = 0 }
for (const r of okRecs) mat[ruleOf(r)][llmOf(r)]++

const missed = valid.filter((r) => ruleOf(r) === 'no_media' && llmOf(r) !== 'no_media')
const falsePos = valid.filter((r) => ruleOf(r) !== 'no_media' && llmOf(r) === 'no_media')
const cross = valid.filter((r) => ruleOf(r) !== 'no_media' && llmOf(r) !== 'no_media' && ruleOf(r) !== llmOf(r))

console.log(`记录 ${pool.length} 条（${files.length} 个文件；v2 ${v2.length} / v1 ${recs.length - v2.length}）| 解析失败 ${failed}`)
if (failed) console.log('失败类型:', JSON.stringify(errTypes))
if (okRecs.length !== okRaw.length) console.log(`msg_id 去重: ${okRaw.length} → ${okRecs.length}`)
console.log(`有效样本（至少一方判媒体）: ${valid.length} / ${okRecs.length}（${okRecs.length ? (valid.length / okRecs.length * 100).toFixed(1) : 0}%）`)
console.log(`  双方一致: ${agreeValid}（${valid.length ? (agreeValid / valid.length * 100).toFixed(1) : 0}%）`)
console.log(`总体一致（参考，会被闲聊稀释）: ${agreeAll} / ${okRecs.length}（${okRecs.length ? (agreeAll / okRecs.length * 100).toFixed(1) : 0}%）`)
console.log('\n混淆矩阵（行=规则，列=LLM）:')
console.log('  rule \\ llm   ' + KINDS.map((k) => k.padStart(9)).join(''))
for (const a of KINDS) console.log('  ' + a.padEnd(12) + KINDS.map((b) => String(mat[a][b]).padStart(9)).join(''))
console.log(`\n候选漏判（规则=no_media → LLM=媒体）: ${missed.length}`)
console.log(`候选误判（规则=媒体 → LLM=no_media）: ${falsePos.length}`)
console.log(`媒体间互错（image↔video）: ${cross.length}`)

// 延迟：成功样本 + 失败样本都算（失败按 5000ms 计，避免 p95 被截断）
const lats = pool.map((r) => (typeof r.latency_ms === 'number' ? r.latency_ms : (r.parse_ok === false ? 5000 : null))).filter((x) => x !== null).sort((a, b) => a - b)
if (lats.length) console.log(`延迟: p50=${lats[Math.floor(lats.length * 0.5)]}ms  p95=${lats[Math.floor(lats.length * 0.95)]}ms`)

const byDate = {}
for (const f of files) byDate[f] = readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).length
console.log('按文件:', JSON.stringify(byDate))

const disp = okRecs.filter((r) => !agree(r))
console.log(`\n最近分歧（最多 ${n} 条，共 ${disp.length} 条）:`)
for (const r of disp.slice(-n)) {
  const t = r.ts ? r.ts.slice(5, 16) : ''
  console.log(`  [${t}] rule=${ruleOf(r)} → llm=${llmOf(r)} (${r.confidence ?? r.llm?.confidence ?? '?'})  "${String(r.text || '').slice(0, 55)}"`)
  console.log(`      原因: ${r.reason ?? r.llm?.reason ?? ''}`)
}
