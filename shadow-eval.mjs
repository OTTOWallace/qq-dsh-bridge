/**
 * 影子路由离线评测集
 * 运行：BRIDGE_SELFTEST=shadow-eval node bridge.mjs
 * 数据：shadow-eval-set.jsonl 每行 {"text","expect":"image|video|no_media","kind"}
 * 输出：shadow-eval-report.json / 终端摘要
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const t = globalThis.__bridgeTest
const setPath = path.join(here, 'shadow-eval-set.jsonl')
if (!existsSync(setPath)) { console.log('shadow-eval-set.jsonl 不在（公开仓库不含真实聊天样本）；放入后重跑。'); process.exit(0) }
const set = readFileSync(setPath, 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l))

const ruleOf = (text) => {
  if (t.isVideoGenerationIntent(text)) return 'video'
  if (t.isImageGenerationIntent(text)) return 'image'
  return 'no_media'
}
const cls = ['image', 'video', 'no_media']
const blank = () => Object.fromEntries(cls.map((a) => [a, Object.fromEntries(cls.map((b) => [b, 0]))]))

const ruleMat = blank(), llmMat = blank()
const bad = []
let ruleOk = 0, llmOk = 0, err = 0
let tp = 0, fp = 0, fn = 0, tn = 0

const t0 = Date.now()
for (const it of set) {
  const rule = ruleOf(it.text)
  let llm = 'error'
  try { llm = t.normAction((await t.shadowClassify(it.text)).action) } catch { err++ }
  ruleMat[rule][it.expect]++
  if (llm !== 'error') llmMat[llm][it.expect]++
  if (rule === it.expect) ruleOk++
  if (llm === it.expect) llmOk++
  const expMedia = it.expect !== 'no_media'
  const predMedia = llm !== 'no_media' && llm !== 'error'
  if (expMedia && predMedia) tp++
  else if (!expMedia && predMedia) fp++
  else if (expMedia && !predMedia) fn++
  else if (!expMedia && !predMedia) tn++
  if (rule !== it.expect || llm !== it.expect) {
    bad.push({ text: it.text, expect: it.expect, rule, llm, kind: it.kind })
  }
}

const precision = tp + fp ? tp / (tp + fp) : 0
const recall = tp + fn ? tp / (tp + fn) : 0
const f1 = precision + recall ? 2 * precision * recall / (precision + recall) : 0

const report = {
  ts: new Date().toISOString(), n: set.length, err,
  ruleAccuracy: +(ruleOk / set.length).toFixed(4),
  llmAccuracy: +(llmOk / set.length).toFixed(4),
  media: { tp, fp, fn, tn, precision: +precision.toFixed(4), recall: +recall.toFixed(4), f1: +f1.toFixed(4) },
  ruleMat, llmMat, mismatches: bad, elapsedMs: Date.now() - t0,
}
writeFileSync(path.join(here, 'shadow-eval-report.json'), JSON.stringify(report, null, 1))

console.log(`评测集 ${set.length} 条（${set.filter((x) => x.expect !== 'no_media').length} 媒体 / ${set.filter((x) => x.expect === 'no_media').length} 非媒体）| 调用失败 ${err}`)
console.log(`规则准确率 ${(ruleOk / set.length * 100).toFixed(1)}% | LLM 准确率 ${(llmOk / set.length * 100).toFixed(1)}%`)
console.log(`媒体（image+video 合并） precision=${precision.toFixed(3)} recall=${recall.toFixed(3)} f1=${f1.toFixed(3)}  tp=${tp} fp=${fp} fn=${fn} tn=${tn}`)
console.log('规则→期望 矩阵（行=预测,列=expect）:', JSON.stringify(ruleMat))
console.log('LLM→期望 矩阵（行=预测,列=expect）:', JSON.stringify(llmMat))
console.log(`不一致 ${bad.length} 条:`)
for (const b of bad.slice(0, 30)) console.log(`  expect=${b.expect} rule=${b.rule} llm=${b.llm} | ${b.text.slice(0, 50)}`)
process.exitCode = 0
