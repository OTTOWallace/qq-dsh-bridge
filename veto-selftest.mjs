/**
 * 否决式复核自测（需要网络/API）
 * 运行：BRIDGE_SELFTEST=veto node bridge.mjs
 */
const t = globalThis.__bridgeTest
let failed = 0
const ok = (c, m) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) failed++ }

ok(t.VETO_REVIEW && t.VETO_REVIEW.enabled === true, 'VETO_REVIEW 开启')
ok(Array.isArray(t.VETO_REVIEW.kinds) && t.VETO_REVIEW.kinds.includes('image') && t.VETO_REVIEW.kinds.includes('video'), '生图 + 视频都参与否决')

const cases = [
  ['给我生成一段120万字的检讨', true, '文字写作请求 → 应被否决'],
  ['画一张猫在飞的图片', false, '明确生图 → 不否决'],
  ['生成一张只有ai能生成的低质量图片', false, '明确生图 → 不否决'],
  ['转成图片发给你了', true, '陈述回执 → 应被否决'],
]
for (const [text, want, label] of cases) {
  const got = await t.vetoReview(text, 'image', { chat: 'selftest', selftest: true })
  ok(got === want, `${label}：「${text}」→ ${got}`)
}
// video：规则命中的普通生成 → 不否决；误把非生成句判成视频 → 否决
const v1 = await t.vetoReview('生成一段15秒的视频', 'video', { chat: 'selftest', selftest: true })
ok(v1 === false, '明确生视频 → 不否决')
const v2 = await t.vetoReview('这个动画片叫什么名字', 'video', { chat: 'selftest', selftest: true })
ok(v2 === true, '「这个动画片叫什么名字」（规则误判 video）→ 否决')
// 带图 / 引用 → 只记影子、不否决
const hi = await t.vetoReview('换个背景，白色变绿色', 'image', { chat: 'selftest', selftest: true, hasImage: true })
ok(hi === false, '带图 → 跳过否决（返回 false）')

console.log(failed === 0 ? '\n全部通过（否决式复核）' : `\n失败 ${failed} 项`)
process.exitCode = failed === 0 ? 0 : 1
