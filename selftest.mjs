// 视频参考图逻辑离线自检：BRIDGE_SELFTEST=1 node bridge.mjs
// 覆盖：① 人设三视图 → 正面立绘裁切
//       ② 上下文读图（上一条消息发的图能不能被"上面这张图"取到）
//       ③ 视频提示词的素材分工/编号/反首帧约束
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

const T = globalThis.__bridgeTest;
const ok = [];
const bad = [];
const check = (name, cond, extra = '') => (cond ? ok.push(name) : bad.push(`${name}${extra ? ' — ' + extra : ''}`));
const probe = (f) => new Promise((resolve) => execFile('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f], (e, out) => resolve(e ? '' : String(out).trim())));

const FIXTURE = '/tmp/selftest-cat.jpg';         // 假装是用户先前发的猫图（内容必须与人设图不同，否则会被去重）
const PERSONA_OUT = '/tmp/selftest-persona.jpg'; // 裁出来的正面立绘

// ---------- ① 人设参考图：三视图 → 正面立绘 ----------
const front = await T.loadPersonaRefForVideo();
check('人设参考图加载成功', !!(front && front.buf && front.buf.length > 1000), front ? `${Math.round(front.buf.length / 1024)}KB ${front.name}` : 'null');
let personaDim = '';
if (front) {
  await fsp.writeFile(PERSONA_OUT, front.buf);
  personaDim = await probe(PERSONA_OUT);
  const [w, h] = personaDim.split(',').map(Number);
  check('裁切结果是竖版单人立绘（不再三人并排）', w > 200 && h > 200 && w / h < 0.95, `dim=${personaDim}`);
}

// 用一张真实 JPG 当"用户图"夹具，避免触网（优先用真猫图，保证两张夹具内容不同）
await fsp.copyFile(existsSync('/tmp/cat.jpg') ? '/tmp/cat.jpg' : PERSONA_OUT, FIXTURE);
const fakeData = { file: FIXTURE };

// ---------- ② 上下文读图 ----------
const key = 'p10001:10001';
T.recentImageCache.set(key, { at: Date.now(), items: [{ at: Date.now(), data: fakeData }] });

const event = { message_type: 'private', user_id: 10001, group_id: null, message: '生成一个你和上面这张图上的猫玩耍的视频' };
const sel = await T.selectReferenceImages(event, event.message, { limit: 4 });
check('本条无图 + "上面这张图" → 命中上一条消息的图', sel.source === 'context' && sel.uris.length === 1, `source=${sel.source} uris=${sel.uris.length}`);
check('取到的是真图像 data URI', /^data:image\//.test(sel.uris[0] || ''));

const event2 = { message_type: 'private', user_id: 10001, group_id: null, message: [{ type: 'image', data: fakeData }] };
const sel2 = await T.selectReferenceImages(event2, '拍个视频', 4);
check('本条带图 → inline', sel2.source === 'inline' && sel2.uris.length === 1, `source=${sel2.source}`);

const plain = '生成一个你在海边散步的视频';
const sel3 = await T.selectReferenceImages({ ...event, message: plain }, plain, { limit: 4 });
check('纯文本视频不误取上下文图', sel3.source === 'none' && sel3.uris.length === 0, `source=${sel3.source}`);

T.recentImageCache.delete(key);
const sel4 = await T.selectReferenceImages(event, event.message, { limit: 4 });
check('指代但缓存无图 → missing（提示补图）', sel4.problem === 'missing', `problem=${sel4.problem}`);

// ---------- ③ 视频提示词 ----------
const catUri = sel2.uris[0] || 'data:image/jpeg;base64,AAAA';
const p1 = T.buildPersonaVideoPrompt('生成一个你和上面这张图上的猫玩耍的视频', { personaRef: '图2', userRefs: [catUri] });
check('用户图占图1、人设卡排图2', /图2 是角色「大肥鱼」/.test(p1) && /图1 是用户提供的参考图/.test(p1), p1.slice(0, 60));
check('声明人设图只作外观参考、不是画面内容', /只是外观参考，不是视频画面内容/.test(p1));
check('禁止复刻三视图排版/白底/原构图当首帧', /不要复刻它的并排三视图排版/.test(p1) && /不要用任何参考图的原构图、白底或排版当首帧/.test(p1));
check('保留用户原话', /【用户要求】\n生成一个你和上面这张图上的猫玩耍的视频/.test(p1));

const p2 = T.buildPersonaVideoPrompt('拍一段你自己的日常', { personaRef: '图1', userRefs: [] });
check('无人设外的用户图时仍带反首帧约束', /不要用角色外观卡的白底/.test(p2));
check('无人设外的用户图时不出现素材分工段', !/【素材分工】/.test(p2));

// ---------- ④ 人设触发词 / 图号归一 ----------
check('人设已取消：「你和…玩耍」不再命中人设', T.mentionsPersona('生成一个你和上面这张图上的猫玩耍的视频') === false);
check('"你帮我生成视频" 不误判人设', T.mentionsPersona('你帮我生成一个视频') === false);
check('图一 → 图1', T.normalizeImageRefs('照着图一改') === '照着图1改');

// ---------- ⑤ Wan 输出侧审核的错误分类 ----------
const pfMsg = '生成失败（FAILED）：The output content is suspected to include the likeness of a public figure.';
check('认出"公众人物肖像"审核', T.videoPolicyErrorKind(pfMsg) === 'public_figure', T.videoPolicyErrorKind(pfMsg));
check('认出敏感内容审核', T.videoPolicyErrorKind('DataInspectionFailed: input content may be sensitive') === 'sensitive');
check('普通失败不误判成审核', T.videoPolicyErrorKind('生成失败（FAILED）：未知原因') === '');
check('审核提示文案含公众人物说明', /公众人物/.test(T.VIDEO_POLICY_TIP.public_figure));

// ---------- ⑥ 事故回归（04:47：中文"图一/图二" + 16 分钟前发的素材）----------
const OLD = Date.now() - 16 * 60 * 1000;
T.recentImageCache.set(key, { at: OLD, items: [{ at: OLD - 5000, data: { file: FIXTURE } }, { at: OLD, data: { file: PERSONA_OUT } }] });
const fightText = '生成一个图一人物和图二人物一起决斗的视频';
const fightEvent = { message_type: 'private', user_id: 10001, group_id: null, message: fightText };
const wide = { limit: 4, ttlMs: 30 * 60000, batchMs: 30 * 60000 };
const selFight = await T.selectReferenceImages(fightEvent, fightText, wide);
check('中文"图一/图二"能被点名（不再当成没指代）', selFight.source === 'context' && selFight.uris.length === 2, `source=${selFight.source} uris=${selFight.uris.length}`);
const singleEvent = { ...fightEvent, message: [{ type: 'image', data: { file: FIXTURE } }] };
const selSingle = await T.selectReferenceImages(singleEvent, fightText, wide);
check('只有 1 张却点名图2 → 提示越界', selSingle.problem === 'range:2:1', `problem=${selSingle.problem}`);
const selGenDefault = await T.selectReferenceImages(fightEvent, fightText, { limit: 4 });
check('生图默认窗口不会串用 16 分钟前的老图', selGenDefault.problem === 'missing' || selGenDefault.uris.length < 2, `problem=${selGenDefault.problem} uris=${selGenDefault.uris.length}`);

check('指令里说"二次元化"→ 先转画风', T.wantsAnimeRefs('生成一个图一和图二决斗的视频，二次元化') === true);
check('普通视频指令不误触动画化', T.wantsAnimeRefs('生成一个你和猫玩耍的视频') === false);
const plain2 = T.buildPlainVideoPrompt('生成一个图一人物和图二人物一起决斗的视频', ['a', 'b']);
check('多图提示词写死"不要凭空新造角色"', /不要凭空新造角色/.test(plain2));
const plain1 = T.buildPlainVideoPrompt('让图1动起来', ['a']);
check('单图提示词要求主体与图1 一致', /唯一的参考图/.test(plain1) && /不要凭空新造人物/.test(plain1));

console.log('\n=== 视频参考图自检 ===');
for (const s of ok) console.log('  ✅', s);
for (const s of bad) console.log('  ❌', s);
console.log(`\n通过 ${ok.length} / ${ok.length + bad.length}`);
process.exitCode = bad.length ? 1 : 0;
