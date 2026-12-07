// 真机端到端验证：BRIDGE_E2E=1 node bridge.mjs
// 用真实阿里 Wan 3.0 跑一条"大肥鱼和用户图里的猫玩耍"，验证：
//   ① media 结构合法（reference_image 顺序 = 用户图、人设外观卡）
//   ② 首帧不再是三视图/白底立绘
// 产出：/tmp/e2e-first.jpg（首帧）+ /tmp/e2e-video.mp4
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';

const T = globalThis.__bridgeTest;
const CAT = '/tmp/cat.jpg';        // 用户先前发的猫图（从聊天截图里裁出来的那张）
const OUT_DIR = '/tmp/e2e';
const log = (...a) => console.log('[e2e]', ...a);

const catBuf = await fsp.readFile(CAT);
const catUri = `data:image/jpeg;base64,${catBuf.toString('base64')}`;
const pf = await T.loadPersonaRefForVideo();
if (!pf?.buf?.length) throw new Error('人设外观卡加载失败');
const personaUri = `data:${pf.mime};base64,${pf.buf.toString('base64')}`;

const userText = '生成一个你和上面这张图上的猫玩耍的视频';
const prompt = T.buildPersonaVideoPrompt(userText, { personaRef: '图2', userRefs: [catUri] });
const cfg = T.videoConfig();

const body = {
  model: cfg.model,
  input: { prompt, media: [{ type: 'reference_image', url: catUri }, { type: 'reference_image', url: personaUri }] },
  parameters: { resolution: '720P', ratio: '16:9', duration: 8, audio: true, watermark: false, prompt_extend: false },
};
log('media: 图1=用户猫图 图2=人设外观卡；prompt 长度', prompt.length);

const t0 = Date.now();
const { id, model } = await T.createVideoTask(body, { ...cfg, maxWaitMs: 15 * 60 * 1000 });
log(`任务已提交 ${id}（${model}）`);
const url = await T.waitVideoTask(id, { ...cfg, maxWaitMs: 15 * 60 * 1000 });
log(`完成，用时 ${Math.round((Date.now() - t0) / 1000)}s`);
await fsp.mkdir(OUT_DIR, { recursive: true });
const file = await T.downloadVideo(url, OUT_DIR);
log('视频落盘', file);

await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vf', 'select=eq(n\\,0)', '-frames:v', '1', '-q:v', '2', '/tmp/e2e-first.jpg'], (e) => (e ? reject(e) : resolve())));
const mid = file.replace(/\.mp4$/, '-mid.jpg');
await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', '-ss', '4', '-i', file, '-frames:v', '1', '-q:v', '2', mid], (e) => (e ? reject(e) : resolve())));
log('首帧 /tmp/e2e-first.jpg  中段', mid);
console.log('[e2e] RESULT_URL=' + url);
