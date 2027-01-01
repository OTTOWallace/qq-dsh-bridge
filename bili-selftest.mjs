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
  '把这个gif转成视频',
  '把这张图片转成文件',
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

// ---- 私聊 B站 证据门控（五家评审：误触发「评价汽油价格」→ 找 B站视频）----
const pNone = { ref: null, source: null, quotedOther: false }
const pRecent = { ref: { url: 'https://b23.tv/x' }, source: 'recent', quotedOther: false }
const pQuote = { ref: { url: 'https://b23.tv/x', fromQuoted: true }, source: 'quote', quotedOther: false }
const pQuoteOther = { ref: null, source: null, quotedOther: true }
const route = (raw, url, picked, intent) => t.biliPrivateRoute(raw, url, picked, intent)

ok(route('如何评价现在汽油价格', '', pNone, 'analyze') === 'none', '汽油价格 → 普通对话（不提示、不吞）')
ok(route('如何评价现在手机价格', '', pRecent, 'analyze') === 'none', '有 pending 时问手机价格 → 普通对话')
ok(route('评价一下', '', pRecent, 'analyze') === 'recent', '卡片后「评价一下」→ 用最近候选分析')
ok(route('这个值不值', '', pRecent, 'analyze') === 'recent', '卡片后「这个值不值」→ 分析')
ok(route('怎么看', '', pQuote, 'analyze') === 'explicit', '引用 B站 卡片 +「怎么看」→ 分析')
ok(route('分析一下', '', pQuoteOther, 'analyze') === 'none', '引用普通文字 +「分析一下」→ 普通对话')
ok(route('评价这个视频', '', pNone, 'analyze') === 'hint', '无来源「评价这个视频」→ 提示没找到')
ok(route('怎么评价', 'https://b23.tv/x', pNone, 'analyze') === 'explicit', '裸链接 +「怎么评价」→ 分析')
ok(route('下载发我', '', pRecent, 'download') === 'recent', '卡片后「下载发我」→ 下载')
ok(route('发我份模板', '', pNone, 'none') === 'none', '「发我份模板」→ 普通对话')
ok(route('评价这个视频 https://example.com', '', pNone, 'analyze') === 'none', '带外站链接：「评价这个视频」不提示 B站')
ok(route('下载发我', '', pQuote, 'download') === 'explicit', '引用 B站 卡片 +「下载发我」→ 下载')
ok(route('评价一下', '', pRecent, 'none') === 'none', 'intent=none 时不用最近候选')

// classify 与门控的实际组合（intent 不手写）
const cases = [
  ['如何评价现在汽油价格', 'none', 'analyze'],
  ['评价一下', 'recent', 'analyze'],
  ['这个值不值', 'recent', 'analyze'],
  ['下载发我', 'recent', 'download'],
  ['发我份模板', 'none', 'none'],
  ['评价这个视频', 'hint', 'analyze'],
]
for (const [text, wantRoute, wantIntent] of cases) {
  const intent = t.classifyPrivateBiliIntent(text)
  const picked = wantRoute === 'none' ? pNone : (text === '评价这个视频' ? pNone : pRecent)
  const got = route(text, '', picked, intent)
  ok(got === wantRoute, `门控+分类：「${text}」 intent=${intent}（期望${wantIntent}）→ route=${got}（期望${wantRoute}）`)
}

ok(route('这个值不值得买', '', pRecent, 'analyze') === 'none', 'PURE 不放行「这个值不值得买」')
ok(route('如何评价B站视频审核', '', pRecent, 'analyze') === 'none', '泛泛「B站视频审核」不用最近候选（需真指代）')

// 正则细节
ok(t.BILI_PURE_CMD_RE.test('这个值不值'), 'PURE：这个值不值')
ok(t.BILI_PURE_CMD_RE.test('评价一下'), 'PURE：评价一下')
ok(t.BILI_PURE_CMD_RE.test('你怎么看'), 'PURE：你怎么看')
ok(!t.BILI_PURE_CMD_RE.test('如何评价现在汽油价格'), 'PURE：不误中「如何评价…」')
ok(t.BILI_PURE_DL_RE.test('下载发我'), 'PURE_DL：下载发我')
ok(!t.BILI_PURE_DL_RE.test('发我份模板'), 'PURE_DL：不误中「发我份模板」')
ok(t.BILI_STRONG_RE.test('评价这个视频'), 'STRONG：这个视频')
ok(!t.BILI_STRONG_RE.test('如何评价B站股价'), 'STRONG：不误中「B站股价」')
ok(t.BILI_STRONG_RE.test('B站视频'), 'STRONG：B站视频')

// ---- 卡片后的短确认（2027-01-02 事故：发卡后 @ 说「下」，没被识别成下载意图 → 去了 flash agent）
for (const [txt, want] of [['下', true], ['下吧', true], ['要', true], ['来', true], ['下载', true], ['下雨了', false], ['下午', false], ['下个视频', false]]) {
  ok(t.isBiliShortConfirm(txt) === want, `短确认：「${txt}」→ ${want}`)
}

console.log(failed === 0 ? '\n全部通过（B站意图窗口）' : `\n失败 ${failed} 项`)
process.exitCode = failed === 0 ? 0 : 1
