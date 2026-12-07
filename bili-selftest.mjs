/**
 * B站「卡片 × 下载意图」窗口自测（离线，不连 QQ）
 * 运行：BRIDGE_SELFTEST=bili node bridge.mjs
 */
const t = globalThis.__bridgeTest
let failed = 0
const ok = (cond, msg) => {
  console.log(`${cond ? '✓' : '✗'} ${msg}`)
  if (!cond) failed++
}

// ---- 正样本：应该识别成"我要这个视频" ----
const positives = [
  '下载这个视频',
  '帮我下一下这个视频',
  '这个视频下下来',
  '把这个扒下来发群里',
  '下好发群里',
  '下完发我一份',
  '求这个视频的资源',
  '求原片',
  '求完整版',
  '蹲个资源',
  '搬运一下',
  '能帮我下载这个视频吗',
  '不想点链接，直接发视频吧',
  '别光发链接，把视频发群里',
  '这个视频发我一下',
  '整下来',
  '弄个本地的',
  '离线看看',
]
// ---- 负样本：不该触发 ----
const negatives = [
  '这个视频不错',
  '笑死',
  'mark',
  '插眼',
  '下载速度好慢',
  '网速卡了',
  '怎么下载啊',
  '下载不了',
  '在哪下载',
  '我已经下好了',
  '之前下过了',
  '别下载了',
  '不用发了',
  '算了太大了',
  '帮我保存一下图片',
  '这个表情包我要了',
  '把链接发我',
  '发我一份外卖',
  '我要睡觉了',
  '这视频值得收藏',
  '他刚才说下载这个',
]

for (const s of positives) ok(t.isBiliDownloadIntent(s).ok, `正样本命中：${s}`)
for (const s of negatives) ok(!t.isBiliDownloadIntent(s).ok, `负样本排除：${s}（${t.isBiliDownloadIntent(s).why || 'ok'}）`)

// ---- 正则收紧要覆盖的误伤样本（Gemini 指出）----
const mustNotTrigger = [
  '看下这个视频',
  '下个月再说',
  '这事我想下',
  '离线了',
  '说一下吧',
]
for (const s of mustNotTrigger) ok(!t.isBiliDownloadIntent(s).ok, `子串误伤排除：${s}（${t.isBiliDownloadIntent(s).why || 'ok'}）`)

// ---- "下好发群里"这类仍需命中 ----
ok(t.isBiliDownloadIntent('下好发群里').ok, '强动作上下文：下好发群里')
ok(t.isBiliDownloadIntent('下完发我一份').ok, '强动作上下文：下完发我一份')

// ---- 强度分级 ----
ok(t.isBiliDownloadIntent('下载这个视频').strength === 'strong', '强意向：下载这个视频')
ok(t.isBiliDownloadIntent('这个视频发我一下').strength === 'weak', '弱意向：这个视频发我一下')
ok(!t.isBiliDownloadIntent('发我一份').ok, '裸弱意向（无视频/指代）不触发')

// ---- 延迟区间 ----
const [dmin, dmax] = t.replyDelayRange()
ok(dmin === 600 && dmax === 2000, `拟人化延迟区间 = [${dmin}, ${dmax}]`)

console.log(failed === 0 ? '\n全部通过（B站意图窗口）' : `\n失败 ${failed} 项`)
process.exitCode = failed === 0 ? 0 : 1
