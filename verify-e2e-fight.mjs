// 真人肖像审核 → 自动动画风重试 的端到端验证：BRIDGE_E2E=fight node bridge.mjs
// 用两张真人图（老黄梗图 + 打鞭子的日剧演员剧照）复现 04:31 那次失败，再验证降级链路能出片。
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';

const T = globalThis.__bridgeTest;
const IMGS = ['/tmp/fight-1.jpg', '/tmp/fight-2.jpg'];
const OUT = '/tmp/e2e-fight';
const log = (...a) => console.log('[fight]', ...a);
const frame = (mp4, t, dst) => new Promise((res, rej) => execFile('ffmpeg', ['-y', '-v', 'error', '-ss', String(t), '-i', mp4, '-frames:v', '1', '-q:v', '3', dst], (e) => (e ? rej(e) : res())));

const uris = [];
for (const f of IMGS) {
  const buf = await fsp.readFile(f);
  uris.push(`data:image/jpeg;base64,${buf.toString('base64')}`);
}

const cfg = { ...T.videoConfig(), maxWaitMs: 15 * 60 * 1000 };
const userText = '生成一个图一人物和图二人物一起决斗的视频';
const buildBody = (imgs) => ({
  model: cfg.model,
  input: {
    // 复用产品代码里的提示词拼装（含"不要凭空新造角色"约束）
    prompt: T.buildPlainVideoPrompt(userText, imgs),
    media: imgs.map((url) => ({ type: 'reference_image', url })),
  },
  parameters: { resolution: '720P', ratio: '16:9', duration: 8, audio: true, watermark: false, prompt_extend: false },
});

async function runOnce(imgs) {
  const { id, model } = await T.createVideoTask(buildBody(imgs), cfg);
  log(`提交 ${id}（${model}）`);
  const url = await T.waitVideoTask(id, cfg);
  return { id, url };
}

await fsp.mkdir(OUT, { recursive: true });
let url;
let firstErr = '';
if (process.env.FORCE_ANIME === '1') {
  // 直接验证兜底链路：真人参考图 → 动画化 → 提交
  const converted = await T.animeifyReferenceImages(uris);
  for (let i = 0; i < converted.length; i++) {
    await fsp.writeFile(`${OUT}/anime-ref-${i + 1}.jpg`, Buffer.from(converted[i].uri.split(',')[1], 'base64'));
  }
  log(`参考图已转动画风 ${converted.length} 张 → ${OUT}/anime-ref-*.jpg`);
  ({ url } = await runOnce(converted.map((c) => c.uri)));
  log('动画风提交成功');
} else
try {
  ({ url } = await runOnce(uris));
  log('第一次就过了（本次审核没触发）');
} catch (err) {
  firstErr = err.message;
  const kind = T.videoPolicyErrorKind(err.message);
  log(`第一次失败 kind=${kind || 'other'} → ${err.message.slice(0, 120)}`);
  console.log('[fight] EXPECT_OK=' + (kind === 'public_figure' ? 'yes' : 'no'));
  if (!kind) throw err;

  const converted = await T.animeifyReferenceImages(uris);
  for (let i = 0; i < converted.length; i++) {
    await fsp.writeFile(`${OUT}/anime-ref-${i + 1}.jpg`, Buffer.from(converted[i].uri.split(',')[1], 'base64'));
  }
  log(`参考图已转动画风 ${converted.length} 张 → ${OUT}/anime-ref-*.jpg`);

  ({ url } = await runOnce(converted.map((c) => c.uri)));
  log('动画风重试成功');
}

const file = await T.downloadVideo(url, OUT);
log('视频落盘', file);
await frame(file, 0, '/tmp/e2e-fight-first.jpg');
await frame(file, 4, `${OUT}/mid.jpg`);
log('首帧 /tmp/e2e-fight-first.jpg');
console.log('[fight] FIRST_FAILED=' + (firstErr ? 'yes' : 'no'));
