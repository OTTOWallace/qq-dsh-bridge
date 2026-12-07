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

console.log(failed === 0 ? '\n全部通过（生图/视频意图）' : `\n失败 ${failed} 项`)
process.exitCode = failed === 0 ? 0 : 1
