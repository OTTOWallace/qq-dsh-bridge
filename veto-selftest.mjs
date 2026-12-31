/**
 * 否决式复核自测（需要网络/API）
 * 运行：BRIDGE_SELFTEST=veto node bridge.mjs
 */
const t = globalThis.__bridgeTest
let failed = 0
const ok = (c, m) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) failed++ }

ok(t.VETO_REVIEW && t.VETO_REVIEW.enabled === true, 'VETO_REVIEW 开启')
ok(Array.isArray(t.VETO_REVIEW.kinds) && t.VETO_REVIEW.kinds.includes('image') && !t.VETO_REVIEW.kinds.includes('video'), '先只对生图开（video 暂不否决）')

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
// video 不在 kinds 里，直接返回 false（不调用 LLM）
const v = await t.vetoReview('生成一段15秒的视频', 'video', { chat: 'selftest', selftest: true })
ok(v === false, 'video 类型不参与否决（返回 false）')

console.log(failed === 0 ? '\n全部通过（否决式复核）' : `\n失败 ${failed} 项`)
process.exitCode = failed === 0 ? 0 : 1
