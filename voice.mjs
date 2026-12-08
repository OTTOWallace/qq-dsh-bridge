// 哔哔啵啵语音：把机器人回复变成「一个字一声」的小人说话声，随文字回复一起发到 QQ。
// 合成核心来自 B 站 @哈基科技《路墨小剧场》的 bibibobo（MIT，见 bibibobo.js）。
// 本文件只负责：清洗回复文本 → 按 QQ 语音时长上限截断 → 生成 WAV 临时文件。
import fsp from 'node:fs/promises';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
import { synth, toWav, syllables } from './bibibobo.js';

/** 只保留能"说"的部分：去掉代码块、链接、Markdown 装饰、CQ 码；deepdark 只读【回复】段。 */
export function sanitizeForSpeech(text) {
  let t = String(text ?? '');
  const replyMark = t.lastIndexOf('【回复】');
  if (replyMark >= 0) t = t.slice(replyMark + '【回复】'.length);
  return t
    .replace(/```[\s\S]*?```/g, '。')          // 代码块整段跳过
    .replace(/`[^`\n]*`/g, '')                 // 行内代码
    .replace(/\[CQ:[^\]]*\]/g, '')             // CQ 码
    // Markdown 链接先还原成文字，否则 [文字]() 的方括号会被念出来
    .replace(/\[([^\]\n]{1,40})\]\((?:[^)\n]*)\)/g, '$1')
    // 带协议的地址（http/https/file/ftp/ws…）——念出来是"冒号斜杠斜杠"，纯噪音
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)）】>\u4e00-\u9fff]+/gi, '')
    // 邮箱要在域名规则之前：否则 "a@qq.com" 会被删成 "a@"，留个孤零零的 @ 被念出来
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '')
    // 不带协议的域名：b23.tv/xxx、www.example.com、example.cn/path
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|tv|me|cc|xyz|top|vip|app|dev|ai|co|info|site|online|link|club|shop|cloud|live)\b(?:\/[^\s)）】>\u4e00-\u9fff]*)?/gi, '')
    // IPv4（含端口）
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, '')
    // 长十六进制串（文件名 / 哈希），会被逐字母念成乱码
    .replace(/\b[0-9a-f]{16,}\b/gi, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')        // 标题
    .replace(/^\s*[-*+]\s+/gm, '')             // 列表符号
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '') // emoji：念出来会很怪，直接去掉
    .replace(/[「」『』“”"']/g, '')            // 引号：TTS 会念成"引号"，去掉更自然
    .replace(/[*_~#>|]/g, ' ')                 // 剩余 Markdown 符号
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** 按"音节"（一个汉字 / 一串英文数字算一声）截断，返回截断后的文本。 */
export function truncateForSpeech(text, maxSyllables) {
  if (!(maxSyllables > 0)) return { text, truncated: false };
  const total = syllables(text).length;
  if (total <= maxSyllables) return { text, truncated: false };
  const re = /[A-Za-z_/.0-9]+|[\u4e00-\u9fff]/g;
  let m, count = 0, cutAt = text.length;
  while ((m = re.exec(text))) {
    count++;
    if (count === maxSyllables) { cutAt = m.index + m[0].length; break; }
  }
  // 截断点后面紧跟的标点保留，再补一个省略号，让尾音自然收住
  const tail = /^[，。、；：！？…,.!?;:\s]*/.exec(text.slice(cutAt))[0];
  return { text: (text.slice(0, cutAt) + tail).trim() + '…', truncated: true };
}

/**
 * 生成语音。
 * @param {string} text 机器人回复原文
 * @param {{voice?:string, step?:number, sampleRate?:number, maxSeconds?:number}} opts
 * @returns {{wav: Buffer|null, seconds:number, spokenChars:number, truncated:boolean}}
 */
export function buildVoiceWav(text, opts = {}) {
  const step = Number(opts.step) > 0 ? Number(opts.step) : 0.13;
  const sampleRate = Number(opts.sampleRate) > 0 ? Number(opts.sampleRate) : 24000;
  const maxSeconds = Number(opts.maxSeconds) > 0 ? Number(opts.maxSeconds) : 55;

  const clean = sanitizeForSpeech(text);
  // 留 1 秒余量给句间停顿和尾部 padding
  const maxSyllables = Math.max(1, Math.floor((maxSeconds - 1) / step));
  const { text: spoken, truncated } = truncateForSpeech(clean, maxSyllables);
  const spokenChars = syllables(spoken).length;
  if (!spokenChars) return { wav: null, seconds: 0, spokenChars: 0, truncated };

  let samples = synth(spoken, { voice: opts.voice || 'fish', step, sampleRate });
  if (samples.length > maxSeconds * sampleRate) {
    samples = samples.slice(0, Math.floor(maxSeconds * sampleRate)); // 极端情况硬截断
  }
  const seconds = samples.length / sampleRate;
  return { wav: Buffer.from(toWav(samples, sampleRate)), seconds, spokenChars, truncated };
}

/** 写入临时 WAV 文件，返回绝对路径。 */
export async function writeVoiceFile(dir, wav) {
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
  await fsp.writeFile(file, wav);
  return file;
}

/** 清理目录里过期的语音临时文件。 */
export async function sweepVoiceDir(dir, maxAgeMs = 10 * 60 * 1000) {
  try {
    const names = await fsp.readdir(dir);
    const now = Date.now();
    await Promise.all(names.map(async (name) => {
      const file = path.join(dir, name);
      try {
        const st = await fsp.stat(file);
        if (now - st.mtimeMs > maxAgeMs) await fsp.rm(file, { force: true });
      } catch {}
    }));
  } catch {}
}

// ---------------------------------------------------------------------
// 阿里云百炼 DashScope TTS（qwen-audio-3.1-tts-flash）：支持复刻音色
// 接口：POST {apiBaseURL}  例 https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer
// 返回 output.audio.url（24h 有效），再下载 wav。
// 复刻音色需要 voice = 音色 ID；若该音色在独立业务空间，需要 workspaceId（X-DashScope-WorkSpace）。
// ---------------------------------------------------------------------
export async function buildDashscopeWav(text, cfg) {
  const clean = sanitizeForSpeech(text);
  if (!clean) return { wav: null, seconds: 0, spokenChars: 0, truncated: false };

  // TTS 按正常语速念，字数上限按每秒字数估算（默认 4.2 字/秒）
  const cps = Number(cfg.charsPerSecond) > 0 ? Number(cfg.charsPerSecond) : 4.2;
  const maxChars = Math.max(1, Math.floor((Number(cfg.maxSeconds) > 0 ? cfg.maxSeconds : 55) * cps));
  let spoken = clean;
  let truncated = false;
  if (spoken.length > maxChars) {
    spoken = spoken.slice(0, maxChars).replace(/[，。、；：\s]+$/, '') + '…';
    truncated = true;
  }

  const input = {
    text: spoken,
    voice: cfg.voiceId,
    format: 'wav',
    sample_rate: Number(cfg.sampleRate) > 0 ? Number(cfg.sampleRate) : 24000,
  };

  // 逐字/逐词改调（toneMode: all1 / all4 / alt14 / alt41 / chunk1 ...）
  if (cfg.toneMode && cfg.toneMode !== 'keep') {
    try {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const { stdout } = await execFileAsync('python3', [path.join(here, 'pinyin_rules.py'), cfg.toneMode, spoken], { timeout: 15000 });
      const rules = JSON.parse(stdout.trim() || '[]');
      if (Array.isArray(rules) && rules.length) input.hot_fix = { pronunciation: rules };
    } catch (err) {
      console.warn('[voice] 生成注音规则失败，按原声调合成:', err.message);
    }
  }
  // 允许外部直接传 hot_fix（自检/实验用）
  if (cfg.hotFix && Array.isArray(cfg.hotFix.pronunciation) && cfg.hotFix.pronunciation.length) {
    input.hot_fix = cfg.hotFix;
  }
  // 接口 rate 上限 2.0；超过 2.0 的部分合成后用 ffmpeg atempo 自适应补齐到目标语速
  const reqRate = Number(cfg.rate) > 0 ? Math.min(Number(cfg.rate), 2.0) : 1.0;
  const naturalCps = Number(cfg.naturalCharsPerSecond) > 0 ? Number(cfg.naturalCharsPerSecond) : 4.47;
  const targetCps = Number(cfg.rate) > 0 ? naturalCps * Number(cfg.rate) : naturalCps;
  if (reqRate !== 1.0) input.rate = reqRate;
  if (Number(cfg.pitch) > 0) input.pitch = Number(cfg.pitch);
  if (cfg.instruction) input.instruction = cfg.instruction;

  const headers = {
    Authorization: `Bearer ${cfg.apiKey}`,
    'Content-Type': 'application/json',
  };
  if (cfg.workspaceId) headers['X-DashScope-WorkSpace'] = cfg.workspaceId;

  const url = cfg.apiBaseURL || 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 60000);
  let json;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: cfg.model || 'qwen-audio-3.1-tts-flash', input }),
      signal: ctrl.signal,
    });
    json = await res.json().catch(() => ({}));
  } finally {
    clearTimeout(timer);
  }
  const audioUrl = json?.output?.audio?.url;
  if (!audioUrl) {
    const code = json?.code || json?.output?.code || 'TTS_FAILED';
    const msg = json?.message || JSON.stringify(json).slice(0, 200);
    throw new Error(`${code}: ${msg}`);
  }
  const audioRes = await fetch(audioUrl, { signal: AbortSignal.timeout(60000) });   // 没有超时会永久占住语音槽
  if (!audioRes.ok) throw new Error(`下载合成音频失败 HTTP ${audioRes.status}`);
  let wav = Buffer.from(await audioRes.arrayBuffer());
  // wav: 44 字节头，16bit 单声道
  let seconds = Math.max(0, (wav.length - 44) / 2 / input.sample_rate);

  // 自适应补速：按实际字/秒与目标字/秒的比值决定 atempo（越界夹在 1.0~2.0）
  let postTempo = 1;
  const actualCps = seconds > 0 ? spoken.length / seconds : 0;
  if (actualCps > 0 && targetCps > 0) {
    postTempo = Math.min(2.0, Math.max(1.0, targetCps / actualCps));
    if (postTempo < 1.02) postTempo = 1;
  }
  if (postTempo > 1.001) {
    const tmpIn = path.join(os.tmpdir(), `tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`);
    const tmpOut = tmpIn.replace(/\.wav$/, '-tempo.wav');
    try {
      await fsp.writeFile(tmpIn, wav);
      await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-i', tmpIn, '-filter:a', `atempo=${postTempo.toFixed(4)}`, '-ar', String(input.sample_rate), '-ac', '1', tmpOut], { timeout: 30000 });
      wav = await fsp.readFile(tmpOut);
      seconds = Math.max(0, (wav.length - 44) / 2 / input.sample_rate);
    } finally {
      fsp.rm(tmpIn, { force: true }).catch(() => {});
      fsp.rm(tmpOut, { force: true }).catch(() => {});
    }
  }
  return { wav, seconds, spokenChars: spoken.length, truncated };
}

/**
 * 把回复切成若干段适合单条语音的文本块。
 * 优先在句末标点切，其次逗号/空格，最后硬切；保证每段不超过 maxChars。
 * @returns {string[]} 分段后的文本（未做 maxChunks 截断）
 */
export function splitForSpeech(text, { maxSeconds = 55, charsPerSecond = 4.4, maxChars = 0 } = {}) {
  const clean = sanitizeForSpeech(text);
  if (!clean) return [];
  const limit = maxChars > 0 ? maxChars : Math.max(20, Math.floor(maxSeconds * charsPerSecond));
  if (clean.length <= limit) return [clean];

  const chunks = [];
  let rest = clean;
  const SENT = /[。！？!?；;\n]/;
  while (rest.length > limit) {
    const windowText = rest.slice(0, limit);
    // 1) 句末标点
    let cut = -1;
    for (let i = windowText.length - 1; i >= Math.floor(limit * 0.4); i--) {
      if (SENT.test(windowText[i])) { cut = i + 1; break; }
    }
    // 2) 逗号/顿号/空格
    if (cut < 0) {
      for (let i = windowText.length - 1; i >= Math.floor(limit * 0.4); i--) {
        if (/[，,、\s]/.test(windowText[i])) { cut = i + 1; break; }
      }
    }
    // 3) 硬切
    if (cut < 0) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}
