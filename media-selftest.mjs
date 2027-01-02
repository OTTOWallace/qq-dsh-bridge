/**
 * 生图 / 视频意图判定自测（离线）
 * 运行：BRIDGE_SELFTEST=media node bridge.mjs
 *
 * 目标语境（用户原话）：
 *   「生成一张…（描述）的图片」「生成一张图片，…（描述）」都算生图；
 *   「生成一个…的视频」「生成一个视频，…（描述）」都算生视频；
 *   但"你看下这张图""这个视频不错""视频怎么生成的"这类**不许**触发生成。
 */
const t = globalThis.__bridgeTest
let failed = 0
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) failed++ }

const imgPos = [
  '生成一张猫在飞的图片',
  '生成一张图片，一只猫在飞',
  '生成一张图片',
  '生成一个赛博朋克风格的头像',
  '帮我画一只橘猫',
  '画一张星空下的城堡',
  '来一张海边日落',
  '给我做一张海报',
  '把这张图改成水彩风格',
  '/画图 一只戴帽子的鲸鱼',
]
const imgNeg = [
  '你看下这张图',
  '帮我看看这张图',
  '看下这张图片里有什么',
  '这张图怎么生成的',
  '怎么生成这张图',
  '这图不错',
  '图片发我',
  '这张图和刚才那张比哪个好',
  '你能画图吗',
  '画图功能怎么用',
  '给我生成一段120万字的检讨',
  '帮我写一篇800字的小作文',
]

const vidPos = [
  '生成一个猫跳舞的视频',
  '生成一个视频，猫在跳舞',
  '生成一个视频',
  '帮我做一个10秒的视频',
  '做一段海边日落的视频',
  '让这张图动起来',
]
const vidNeg = [
  '看看这个视频',
  '这个视频不错',
  '视频怎么生成的',
  '帮我下载这个视频',
  '分析一下这个视频',
  '这个视频你生成的吗',
  '视频发我看看',
]

console.log('== 生图：应该触发 ==')
for (const s of imgPos) ok(t.isImageGenerationIntent(s), s)
console.log('== 生图：不该触发 ==')
for (const s of imgNeg) ok(!t.isImageGenerationIntent(s), s)
console.log('== 视频：应该触发 ==')
for (const s of vidPos) ok(t.isVideoGenerationIntent(s), s)
console.log('== 视频：不该触发 ==')
for (const s of vidNeg) ok(!t.isVideoGenerationIntent(s), s)

// ---- 语音朗读前清洗：网址/邮箱/IP/哈希 不能被念出来 ----
const speechCases = [
  ['看这个 https://b23.tv/abc123', 'https 链接'],
  ['链接在 b23.tv/abc123 自己看', '无协议短链'],
  ['访问 www.example.com 就行', 'www 域名'],
  ['文件 file:///root/x/abc.mp4 发你了', 'file 协议'],
  ['地址 192.168.1.1:8080', 'IP 带端口'],
  ['发到 someone@qq.com', '邮箱'],
  ['写的是 98e2b6c731f08a6f7c81cae19461a267857f78561f55b823ff6ea021bb574f27', '长哈希'],
  ['点 [这里](https://example.com/x) 看', 'Markdown 链接'],
]
const dirty = /https?:|b23\.tv|www\.|file:|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|@qq\.com|[0-9a-f]{16,}|\]\(/i
for (const [raw, label] of speechCases) {
  const spoken = t.sanitizeForSpeech(raw)
  ok(!dirty.test(spoken), `语音不念${label}：「${raw.slice(0, 24)}」→ 「${spoken}」`)
}
const clean = '这句话没有链接，应该完整保留'
ok(t.sanitizeForSpeech(clean) === clean, '正常文本完整保留')

// ---- 「动画」歧义：动画人设的图片 ≠ 视频（2026-12-15 用户实测事故）----
// 五家评审定稿：动画+名词是风格修饰语（不算视频信号）；图/视频双命中时按「显式产物」判。
const animCases = [
  ['生成一张deepseek大肥鱼动画人设的图片', 'image'],
  ['生成一段动画视频', 'video'],
  ['把这张图做成动画', 'video'],
  ['给这个视频做个封面', 'image'],
  ['画一个动画风格的角色', 'image'],
  ['帮我生成一段动画', 'video'],
  ['把照片做成GIF', 'video'],
  ['用这张图生成一段短片', 'video'],
  ['不要生成动画视频', 'none'],
  ['怎么把图片做成动画', 'none'],
  ['这种动画人设的图片怎么生成', 'none'],
  ['刚才生成了一张动画人设的图片', 'none'],
  ['帮我做张二次元动画画风的壁纸', 'image'],
  ['帮我生成一个5秒的小动画', 'video'],
]
for (const [text, want] of animCases) {
  const got = t.classifyMediaIntent(text)
  ok(got.kind === want, `动画歧义：「${text}」→ ${got.kind}（want ${want}, why=${got.why}）`)
}

// ---- gif/动图 指代（2026-12-31 事故：「把这个gif图转成视频」→ 之前没被当指代 → 来源=none → 生成无关视频）
const refCases = [
  ['把这个gif图转成视频', true],
  ['把动图转成视频', true],
  ['把这张图转成视频', true],
  ['这个gif怎么不动了', true],
  ['生成一个gif', false],
  ['画一个gif风格的图', false],
]
for (const [txt, want] of refCases) ok(t.mentionsReferencedImage(txt) === want, `gif指代：「${txt}」→ ${want}`)

// ---- 完成式陈述排除（复盘：不能只看句尾「了」，真请求要保住）
const pc = [
  ['转成图片发给你了', false],
  ['做成视频发我了', false],
  ['已经转成图片了', false],
  ['帮我转成图片就行了', true],
  ['做成图就行了', true],
  ['导出图片就可以了', true],
]
for (const [txt, want] of pc) ok(t.isImageGenerationIntent(txt) === want, `完成式：「${txt}」→ ${want}`)

console.log(failed === 0 ? '\n全部通过（生图/视频意图）' : `\n失败 ${failed} 项`)
process.exitCode = failed === 0 ? 0 : 1
