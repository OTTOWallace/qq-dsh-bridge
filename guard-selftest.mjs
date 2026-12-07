/**
 * 上下文预算护栏自测（离线，不连 QQ、不调模型）
 *
 * 覆盖 2026-12-06 故障复盘新增的三层保护：
 *   1) 私聊消息数换代（privateMaxContextMessages）
 *   2) 实测 token 超预算换代（maxContextTokens + resetSessionContext）
 *   3) 上下文超限 / 传输断流错误识别（isContextOverflowError）
 *   4) 代数状态持久化（context-state.json）重启不归零
 *
 * 运行：BRIDGE_SELFTEST=guard node bridge.mjs
 */
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';

const t = globalThis.__bridgeTest;
const STATE = t.CONTEXT_STATE_PATH;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '✓' : '✗'} ${msg}`);
  if (!cond) failed++;
};

// 0) 备份真实状态，测完还原
const backup = existsSync(STATE) ? readFileSync(STATE, 'utf8') : null;
const cfg = t.config.session;
const savedCfg = { ...cfg };

try {
  // 1) 私聊消息数换代
  cfg.privateMaxContextMessages = 3;
  cfg.maxContextMessages = 0;
  const ev = { message_type: 'private', user_id: 990001 };
  const base = t.sessionBaseId(ev, false);
  t.contextGen.set(base, { gen: 1, count: 0, tokens: 0 });
  const ids = [1, 2, 3, 4, 5].map(() => t.makeSessionId(ev, false));
  ok(ids[0] === base, `私聊第1条沿用基础 id: ${ids[0]}`);
  ok(ids[2] === base, `私聊第3条仍在基础 id: ${ids[2]}`);
  ok(ids[3] === `${base}-r2`, `私聊第4条触发换代: ${ids[3]}`);
  ok(ids[4] === `${base}-r2`, `私聊第5条保持第2代: ${ids[4]}`);

  // 2) 实测 token 超预算 → 下一条落新会话
  t.contextGen.set(base, { gen: 1, count: 0, tokens: 120000 });
  const overBudget = t.contextGen.get(base).tokens >= Number(cfg.maxContextTokens || 0);
  ok(overBudget, `预算判定：120000 ≥ ${cfg.maxContextTokens} tokens 应判超限`);
  t.resetSessionContext(base, ev);
  const nextId = t.makeSessionId(ev, false);
  ok(nextId === `${base}-r2`, `超预算重置后下一条落新会话: ${nextId}`);
  ok(t.contextGen.get(base).tokens === 0, '重置后代数内 token 计数归零');

  // 3) 群聊换代不受私聊参数影响
  cfg.maxContextMessages = 2;
  const gev = { message_type: 'group', group_id: 990002, user_id: 990003 };
  const gbase = t.sessionBaseId(gev, false);
  t.contextGen.set(gbase, { gen: 1, count: 0, tokens: 0 });
  const g = [1, 2, 3, 4].map(() => t.makeSessionId(gev, false));
  ok(g[0] === `${gbase}-g1`, `群聊第1条: ${g[0]}`);
  ok(g[2] === `${gbase}-g2`, `群聊第3条触发换代: ${g[2]}`);
  ok(g[3] === `${gbase}-g2`, `群聊第4条保持第2代: ${g[3]}`);

  // 4) 溢出/断流错误识别
  const positives = [
    'DeepSeek Messages transport failed after 5 retries',
    'fetch failed',
    'read ECONNRESET',
    'invalid_request_error: prompt is too long: 130000 tokens',
    'CONTEXT_WINDOW_EXCEEDED',
    'socket hang up',
    'Request failed with status 413',
  ];
  const negatives = [
    'already owned by an active write handle',
    'DeepSeek refused to answer (content safety review)',
    'ENOENT: no such file or directory',
    'timeout waiting for tts',
  ];
  for (const m of positives) ok(t.isContextOverflowError({ message: m }), `识别溢出类错误: ${m}`);
  for (const m of negatives) ok(!t.isContextOverflowError({ message: m }), `不误判正常错误: ${m}`);

  // 5) usage 提取（三种事件形态都要能拿到实测 token）
  ok(t.pickUsage({ message: { usage: { inputTokens: 1 } } })?.inputTokens === 1, 'pickUsage: message.usage');
  ok(t.pickUsage({ usage: { inputTokens: 2 } })?.inputTokens === 2, 'pickUsage: data.usage');
  ok(t.pickUsage({ stream: [{ chunk: { type: 'usage', usage: { inputTokens: 3 } } }] })?.inputTokens === 3, 'pickUsage: stream usage 块');
  ok(t.pickUsage({}) === null, 'pickUsage: 无 usage 返回 null');
  const stProbe = { lastContextTokens: 0 };
  t.recordContextUsage(stProbe, { inputTokens: 154, cacheReadTokens: 121600, cacheWriteTokens: 0, outputTokens: 50 });
  ok(stProbe.lastContextTokens === 121804, `recordContextUsage 累加 = ${stProbe.lastContextTokens}（应为 121804）`);

  // 6) 真实档位推演：确认现有臃肿私聊会话已退役（只读推演，测完还原内存）
  const snap = new Map(t.contextGen);
  const adminId = (t.config.privateAdmin?.userIds || [])[0] || 10000;   // 不写死真实 QQ
  const realEv = { message_type: 'private', user_id: adminId };
  const realBase = t.sessionBaseId(realEv, false);
  const realState = t.contextGen.get(realBase);
  if (realState) {
    const before = Number(realState.gen) || 1;
    const limitMsgs = Number(cfg.privateMaxContextMessages || 0)
    const overTokens = (Number(realState.tokens) || 0) >= Number(cfg.maxContextTokens || 0)
    const overMsgs = limitMsgs > 0 && (Number(realState.count) || 0) >= limitMsgs
    const willRoll = overTokens || overMsgs;
    const expected = willRoll ? `${realBase}-r${before + 1}` : (before > 1 ? `${realBase}-r${before}` : realBase);
    const next = t.makeSessionId(realEv, false);
    ok(next === expected,
      `真实私聊档位 gen=${before} tokens=${realState.tokens}（${overTokens ? '超 token 预算→换代' : overMsgs ? '达消息数上限→换代' : '在预算内→沿用'}）→ ${next}`);
  } else {
    console.log('  （context-state.json 无真实私聊档位，跳过推演）');
  }
  t.contextGen.clear();
  for (const [k, v] of snap) t.contextGen.set(k, v);

  // 8) 视频免费额度回退判定（FreeTierOnly 常在 message 里，不能只测 code）
  ok(t.isVideoQuotaDenied({ status: 403, code: 'AccessDenied', message: 'model is FreeTierOnly, free quota exhausted' }),
    '识别：403 + message 含 FreeTierOnly');
  ok(t.isVideoQuotaDenied({ status: 400, code: 'InvalidParameter', message: '免费额度已用完' }),
    '识别：400 + 中文额度提示');
  ok(!t.isVideoQuotaDenied({ status: 401, code: 'InvalidApiKey', message: 'invalid key' }),
    '不误判：鉴权失败');
  ok(!t.isVideoQuotaDenied({ status: 429, code: 'Throttling', message: 'rate limit' }),
    '不误判：限流（不带额度字样）');

  // 7) 持久化 + 重启恢复
  t.saveContextState();
  await sleep(800);
  const disk = JSON.parse(readFileSync(STATE, 'utf8'));
  ok(Number(disk[base]?.gen) >= 2, `context-state.json 已落盘 ${base}.gen=${disk[base]?.gen}`);
  t.contextGen.clear();
  t.loadContextState();
  ok(Number(t.contextGen.get(base)?.gen) >= 2, '内存清空后可从磁盘恢复代数');
  ok(Number(t.contextGen.get(gbase)?.gen) >= 2, '群聊代数同样恢复');
} catch (err) {
  console.log('✗ 自测异常:', err.message);
  failed++;
} finally {
  // 还原配置与真实状态文件
  Object.assign(cfg, savedCfg);
  if (backup !== null) writeFileSync(STATE, backup);
  else if (existsSync(STATE)) unlinkSync(STATE);
}

console.log(failed === 0 ? '\n全部通过（上下文预算护栏）' : `\n失败 ${failed} 项`);
process.exitCode = failed === 0 ? 0 : 1;
