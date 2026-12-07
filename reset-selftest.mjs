// 审核拒答自动清上下文 离线自检：BRIDGE_SELFTEST=reset node bridge.mjs
// 覆盖：① 会话 id 代数逻辑（私聊 -rN / 群聊 -gN）
//       ② resetSessionContext 递增代数并清理群上下文/图片缓存
//       ③ isRefusalError 认得出 CONTENT_REFUSED、不误判其它错误
//       ④ SessionManager 端到端：空正文 + CONTENT_REFUSED → 发提示 + 下一代会话 id 变化
const T = globalThis.__bridgeTest;
const ok = [];
const bad = [];
const check = (name, cond, extra = '') => (cond ? ok.push(name) : bad.push(`${name}${extra ? ' — ' + extra : ''}`));

// ---------- ① id 代数 ----------
const priv = { message_type: 'private', user_id: 7001 };
const grp = { message_type: 'group', group_id: 8801, user_id: 7001 };

check('私聊基础 id', T.sessionBaseId(priv, false) === 'flash-private-7001', T.sessionBaseId(priv, false));
check('群聊基础 id（全群共享）', T.sessionBaseId(grp, false) === 'flash-group-8801', T.sessionBaseId(grp, false));
check('私聊第 1 代不带后缀', T.makeSessionId(priv, false) === 'flash-private-7001', T.makeSessionId(priv, false));
check('群聊第 1 代带 -g1', T.makeSessionId(grp, false) === 'flash-group-8801-g1', T.makeSessionId(grp, false));

// ---------- ② 重置 ----------
T.resetSessionContext('flash-private-7001', priv);
check('私聊重置后落到 -r2', T.makeSessionId(priv, false) === 'flash-private-7001-r2', T.makeSessionId(priv, false));
check('私聊再重置到 -r3', T.resetSessionContext('flash-private-7001', priv) === 3);
check('私聊再取 id 为 -r3', T.makeSessionId(priv, false) === 'flash-private-7001-r3', T.makeSessionId(priv, false));

T.groupRecent.set(8801, [{ who: 'x', uid: 1, text: '脏上下文', ts: Date.now() }]);
T.recentImageCache.set('g8801:7001', { at: Date.now(), items: [{ at: Date.now(), data: {} }] });
T.resetSessionContext('flash-group-8801', grp);
check('群聊重置后 -g2', T.makeSessionId(grp, false) === 'flash-group-8801-g2', T.makeSessionId(grp, false));
check('群聊重置清掉 ambient 缓冲', T.groupRecent.has(8801) === false);
check('群聊重置清掉图片缓存', T.recentImageCache.has('g8801:7001') === false);

// ---------- ③ 拒答判定 ----------
check('认得出 CONTENT_REFUSED code', T.isRefusalError({ code: 'CONTENT_REFUSED', message: 'x' }) === true);
check('认得出英文 message', T.isRefusalError({ message: 'DeepSeek refused to answer under its content safety review' }) === true);
check('不误判 EACCES', T.isRefusalError({ message: 'EACCES: permission denied, scandir /x' }) === false);
check('不误判空错误', T.isRefusalError(null) === false);

// ---------- ④ SessionManager 端到端 ----------
const sent = [];
const stub = {
  sendPrivateMsg: (id, text) => sent.push({ kind: 'private', id, text }),
  sendGroupMsg: (id, text) => sent.push({ kind: 'group', id, text }),
};
const fakeDsh = { label: 'test', prompt: async () => { throw new Error('should not prompt'); } };
const mgr = new T.SessionManager(stub);
const sid = T.makeSessionId(priv, false); // flash-private-7001-r3
const st = mgr.getState(sid, fakeDsh);
st.running = true;
st.collecting = true;
st.ctxBase = 'flash-private-7001';
st.event = priv;
st.reply = { kind: 'private', targetId: 7001, skipVoice: true };
st.texts = [];
st.lastError = { code: 'CONTENT_REFUSED', message: 'DeepSeek refused to answer under its content safety review' };
mgr._finish(sid, null);

check('拒答时给用户发了提示', sent.length === 1 && /安全审核/.test(sent[0]?.text || ''), JSON.stringify(sent).slice(0, 160));
check('拒答后私聊代数继续递增', T.makeSessionId(priv, false) === 'flash-private-7001-r4', T.makeSessionId(priv, false));

// 普通空回复（无审核错误）不应重置
const sid2 = T.makeSessionId(priv, false); // r4
const st2 = mgr.getState(sid2, fakeDsh);
st2.running = true; st2.collecting = true; st2.ctxBase = 'flash-private-7001'; st2.event = priv;
st2.reply = { kind: 'private', targetId: 7001, skipVoice: true };
st2.texts = []; st2.lastError = null;
mgr._finish(sid2, null);
check('非审核的空回复不重置代数', T.makeSessionId(priv, false) === 'flash-private-7001-r4', T.makeSessionId(priv, false));
check('非审核空回复仍是"无回复内容"', /无回复内容/.test(sent[1]?.text || ''), JSON.stringify(sent[1]).slice(0, 120));

// ---------- ⑤ /deepdark 放行 ----------
const ddCfg = T.config.deepdark;
const allowedGroup = (ddCfg.groupIds || [])[0];
const p242 = { message_type: 'private', user_id: 10000 };
const p555 = { message_type: 'private', user_id: 7001 };
check('私聊管理员 → 放行', T.deepdarkGate(p242, true).ok === true);
check('私聊非管理员 → 拦截 not-admin', T.deepdarkGate(p555, false).reason === 'not-admin');

if (allowedGroup !== undefined) {
  const gOk = { message_type: 'group', group_id: allowedGroup, user_id: 7001 };
  const gNo = { message_type: 'group', group_id: 999999, user_id: 7001 };
  check(`${allowedGroup} 群 + 管理员 → 放行`, T.deepdarkGate(gOk, true).ok === true);
  check(`${allowedGroup} 群 + 普通群员 → 拦截 not-admin`, T.deepdarkGate(gOk, false).reason === 'not-admin');
  check('其它群 + 管理员 → 拦截 group-disabled', T.deepdarkGate(gNo, true).reason === 'group-disabled');
  ddCfg.groupAllowAll = true;
  check('groupAllowAll=true → 白名单群员放行', T.deepdarkGate(gOk, false).ok === true);
  check('groupAllowAll=true 不解锁其它群', T.deepdarkGate(gNo, false).reason === 'group-disabled');
  ddCfg.groupAllowAll = false;
} else {
  // 群放行名单为空：任何群、任何人（含管理员）都不许用
  const g = { message_type: 'group', group_id: 900000001, user_id: 7001 };
  check('群名单为空 → 管理员在群也被拦 group-disabled', T.deepdarkGate(g, true).reason === 'group-disabled');
  ddCfg.groupAllowAll = true;
  check('群名单为空 + groupAllowAll=true 仍然全拦', T.deepdarkGate(g, false).reason === 'group-disabled');
  ddCfg.groupAllowAll = false;
}

// ---------- ⑥ B站短链识别（bili2233.cn 漏识别回归） ----------
const cardJson = JSON.stringify({ app: 'com.tencent.miniapp_01', meta: { detail_1: { qqdocurl: 'https://bili2233.cn/ezuROS4' } } });
const got = T.extractBilibiliUrl([{ type: 'json', data: { data: cardJson } }]);
check('bili2233.cn 卡片能提取链接', got === 'https://bili2233.cn/ezuROS4', String(got));
check('b23.tv 仍可识别', T.BILI_URL_RE.test('https://b23.tv/2w6vsZ3') === true);
check('bili2233.cn 可识别', T.BILI_URL_RE.test('https://bili2233.cn/l1pAx6X') === true);
check('bilibili.com/video 仍可识别', T.BILI_URL_RE.test('https://www.bilibili.com/video/BV1b2k6zHEqq') === true);
check('普通链接不误判', T.BILI_URL_RE.test('https://example.com/a') === false);
try {
  const resolved = await T.resolveBiliUrl('https://bili2233.cn/ezuROS4');
  check('bili2233 短链可解析出 BV 号', /BV[0-9A-Za-z]{10}/.test(resolved), String(resolved).slice(0, 90));
} catch (e) {
  check('bili2233 短链可解析出 BV 号', false, e.message);
}

// ---------- 结果 ----------
if (bad.length) {
  console.log('FAIL');
  for (const b of bad) console.log('  ✗', b);
  console.log(`通过 ${ok.length} 项，失败 ${bad.length} 项`);
  process.exit(1);
}
console.log(`reset-selftest 全部通过（${ok.length} 项）`);
for (const o of ok) console.log('  ✓', o);
