/**
 * SessionManager 串行化 / 上下文绑定回归（离线）
 * 运行：BRIDGE_SELFTEST=serial node bridge.mjs
 *
 * 背景（2026-12-21）：MCP 工具桥（/tool/*）没有会话标识，靠全局 lastToolEvent 取 QQ 上下文。
 * 修复后：上下文在「这一轮真正开始」时绑定（不再入队即覆盖），并且全局一次只跑一轮；
 *         超时未结束(abandoned)的轮次会阻塞其它会话，但 120s 后全局清扫强制解除。
 */
const t = globalThis.__bridgeTest
let failed = 0
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) failed++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const noopOnebot = { sendGroupMsg() {}, sendPrivateMsg() {} }
const mkDsh = (label, calls) => ({
  label,
  prompt: async (sessionId) => { calls.push({ label, sessionId }) },
})
const ev = (id) => ({ id, message_type: 'private', user_id: 1 })

// 1) 全局串行 + 上下文按轮次绑定
{
  const sm = new t.SessionManager(noopOnebot)
  const calls = []
  const dshA = mkDsh('A', calls), dshB = mkDsh('B', calls)
  const evA = ev('A'), evB = ev('B')
  sm.enqueue('sessA', [{ type: 'text', text: 'a' }], null, dshA, false, null, evA)
  await sleep(10)
  ok(calls.length === 1 && calls[0].sessionId === 'sessA', 'A 立即开始')
  ok(t.getLastToolEvent() === evA, 'lastToolEvent 绑到 evA')
  sm.enqueue('sessB', [{ type: 'text', text: 'b' }], null, dshB, false, null, evB)
  await sleep(10)
  ok(calls.length === 1, 'B 在 A 结束前不开始（全局串行）')
  ok(t.getLastToolEvent() === evA, 'B 入队不覆盖正在跑的 A 的上下文（关键回归）')
  sm.handleSessionStatus('sessA', 'idle')
  await sleep(20)
  ok(calls.length === 2 && calls[1].sessionId === 'sessB', 'A 结束后自动唤醒 B（无需手动 _drain）')
  ok(t.getLastToolEvent() === evB, 'B 开始时上下文才切到 evB')
  sm.handleSessionStatus('sessB', 'idle')
  await sleep(20)
  ok(t.getLastToolEvent() === null, '全部结束后清空 lastToolEvent（fail-closed）')
}

// 2) 同会话排队：后一条消息不顶掉正在跑的上下文
{
  const sm = new t.SessionManager(noopOnebot)
  const calls = []
  const dsh = mkDsh('A', calls)
  const ev1 = ev('1'), ev2 = ev('2')
  sm.enqueue('sessC', [{ type: 'text', text: '1' }], null, dsh, false, null, ev1)
  sm.enqueue('sessC', [{ type: 'text', text: '2' }], null, dsh, false, null, ev2)
  await sleep(10)
  ok(calls.length === 1, '同会话第二条排队不并发')
  ok(t.getLastToolEvent() === ev1, '同会话排队消息不顶掉当前上下文')
  sm.handleSessionStatus('sessC', 'idle')
  await sleep(30)
  ok(calls.length === 2, '第一条结束后才处理第二条')
  ok(t.getLastToolEvent() === ev2, '轮到第二条时上下文切到 ev2')
  sm.handleSessionStatus('sessC', 'idle')
  await sleep(20)
}

// 3) abandoned：阻塞其它会话；120s 后全局清扫强制解除；迟到的 idle 不扰动新轮次
{
  const sm = new t.SessionManager(noopOnebot)
  const calls = []
  const dshA = mkDsh('A', calls), dshB = mkDsh('B', calls)
  sm.enqueue('sessA', [{ type: 'text', text: 'a' }], null, dshA, false, null, ev('a'))
  await sleep(10)
  const stA = sm.sessions.get('sessA')
  ok(calls.length === 1 && stA && stA.running, 'sessA 轮次已开始')
  stA.abandoned = true
  stA.abandonedAt = Date.now()
  sm._finish('sessA', ['（超时）'])
  sm.enqueue('sessB', [{ type: 'text', text: 'b' }], null, dshB, false, null, ev('b'))
  sm._drain('sessB')
  await sleep(20)
  ok(calls.length === 1, 'abandoned 未清时其它会话不开始（不串上下文）')
  stA.abandonedAt = Date.now() - 121000
  sm._drain('sessB')
  await sleep(20)
  ok(stA.abandoned === false, 'abandoned 超 120s 被全局清扫清除')
  ok(calls.length === 2 && calls[1].sessionId === 'sessB', '清扫后其它会话恢复（无跨会话死锁）')
  sm.handleSessionStatus('sessA', 'idle')   // 迟到回调
  await sleep(10)
  ok(calls.length === 2 && sm.activeTurns === 1, '迟到的旧会话 idle 不扰动正在跑的 B')
  sm.handleSessionStatus('sessB', 'idle')
  await sleep(20)
  ok(t.getLastToolEvent() === null, 'B 结束后上下文清空')
}

// 4) prompt 异常释放：不把全局串行锁卡死
{
  const sm = new t.SessionManager(noopOnebot)
  const bad = { label: 'bad', prompt: async () => { throw new Error('boom') } }
  sm.enqueue('sessD', [{ type: 'text', text: 'd' }], null, bad, false, null, ev('d'))
  await sleep(20)
  ok(sm.activeTurns === 0, 'prompt 抛错后 activeTurns 归零（异常释放）')
  ok(t.getLastToolEvent() === null, '异常结束后清空上下文')
  const calls = []
  sm.enqueue('sessE', [{ type: 'text', text: 'e' }], null, mkDsh('E', calls), false, null, ev('e'))
  await sleep(20)
  ok(calls.length === 1 && calls[0].sessionId === 'sessE', '异常后其它会话可继续')
  sm.handleSessionStatus('sessE', 'idle')
  await sleep(20)
}

// 5) 队列满 8 条：多余消息丢弃（同时验证串行下排队上限生效）
{
  const sm = new t.SessionManager(noopOnebot)
  const calls = []
  const dsh = mkDsh('F', calls)
  sm.enqueue('sessF', [{ type: 'text', text: '0' }], null, dsh, false, null, ev('0'))
  await sleep(10)
  for (let i = 1; i <= 10; i++) sm.enqueue('sessF', [{ type: 'text', text: String(i) }], null, dsh, false, null, ev(String(i)))
  const st = sm.sessions.get('sessF')
  ok(st && st.queue.length === 8, '队列满 8 条后多余消息被丢弃')
  sm.handleSessionStatus('sessF', 'idle')
  await sleep(20)
}

// 6) 上下文超限换代重试：item 带着 event 搬到新会话，轮到它时 lastToolEvent 仍正确
{
  const sm = new t.SessionManager(noopOnebot)
  const calls = []
  let first = true
  const dsh = { label: 'G', prompt: async (sessionId) => {
    calls.push(sessionId)
    if (first) { first = false; throw new Error('maximum context length exceeded') }
  } }
  const evG = ev('G')
  sm.enqueue('flash-private-1', [{ type: 'text', text: 'x' }], null, dsh, false, 'flash-private-1', evG)
  await sleep(30)
  ok(calls.length === 2, '超限后自动换代并重试一次')
  ok(sm.activeTurns === 1, '重试轮次在跑')
  ok(t.getLastToolEvent() === evG, '换代重试后 lastToolEvent 仍是 evG')
  sm.handleSessionStatus(calls[1], 'idle')
  await sleep(20)
  ok(sm.activeTurns === 0 && t.getLastToolEvent() === null, '重试轮次结束后状态归零')
}

console.log(failed === 0 ? '全部通过' : `失败 ${failed} 项`)
process.exitCode = failed === 0 ? 0 : 1
