import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'

// Speaker IDs from the sherpa-onnx kokoro-multi-lang-v1_0 release.
// The order within each locale keeps numbered parts stable across edits.
const voices = [
  ['en-US', 3, 'af_heart'], ['en-US', 16, 'am_michael'], ['en-US', 2, 'af_bella'], ['en-US', 18, 'am_puck'],
  ['en-US', 9, 'af_sarah'], ['en-US', 14, 'am_fenrir'], ['en-US', 5, 'af_kore'], ['en-US', 13, 'am_eric'],
  ['en-GB', 21, 'bf_emma'], ['en-GB', 26, 'bm_george'], ['en-GB', 22, 'bf_isabella'], ['en-GB', 24, 'bm_daniel'],
  ['en-GB', 20, 'bf_alice'], ['en-GB', 25, 'bm_fable'], ['en-GB', 23, 'bf_lily'], ['en-GB', 27, 'bm_lewis'],
  ['zh-CN', 47, 'zf_xiaoxiao'], ['zh-CN', 50, 'zm_yunxi'], ['zh-CN', 45, 'zf_xiaobei'], ['zh-CN', 49, 'zm_yunjian'],
  ['zh-CN', 46, 'zf_xiaoni'], ['zh-CN', 51, 'zm_yunxia'], ['zh-CN', 48, 'zf_xiaoyi'], ['zh-CN', 52, 'zm_yunyang'],
] as const

export const isKokoroVoice = (name: string) => voices.some(([, , voice]) => voice === name)

// Stable first choice. The run's cast resolves collisions between named parts.
export function localRoleVoice(names: readonly string[], role?: string) {
  if (!role || names.length < 2) return names[0]
  const part = role.trim().normalize('NFKC').toLowerCase()
  const numbered = /^([男女])([1-4])$/.exec(part)
  const index = numbered ? (Number(numbered[2]) - 1) * 2 + Number(numbered[1] === '男')
    : createHash('sha256').update(part).digest().readUInt32LE(0)
  return names[index % names.length]
}

// Fixed helper, isolated Python environment, local model files only. In
// sherpa-onnx 1.12.39 the language override uses eSpeak-ng for full English
// utterances (including words outside the dictionary) and the lexicon for Han.
const program = `
import base64, io, json, sys, wave
import numpy as np
import sherpa_onnx as so
kokoro = so.OfflineTtsKokoroModelConfig(model="model.onnx", voices="voices.bin",
    tokens="tokens.txt", lexicon="lexicon-zh.txt", data_dir="espeak-ng-data", lang="en-us")
tts = so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(kokoro=kokoro, num_threads=4)))
for line in sys.stdin:
    item = json.loads(line)
    config = so.GenerationConfig()
    config.sid = item["sid"]
    config.speed = item["speed"]
    config.extra = {"lang": item["lang"]}
    audio = tts.generate(item["text"], config)
    pcm = np.asarray(audio.samples)
    if not pcm.size or not audio.sample_rate:
        raise ValueError("No speech samples")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setparams((1, 2, audio.sample_rate, 0, "NONE", ""))
        out.writeframes((np.clip(pcm, -1, 1) * 32767).astype("<i2").tobytes())
    print(base64.b64encode(buf.getvalue()).decode("ascii"), flush=True)
`

function startWorker(python: string, cwd: string) {
  const child = spawn(python, ['-I', '-B', '-X', 'utf8', '-c', program], { cwd, windowsHide: true })
  const output = createInterface({ input: child.stdout })
  // Never feed arbitrary helper logs (which may contain the line) to a model.
  child.stderr.resume()
  child.stdin.on('error', () => child.kill())
  child.once('error', () => output.close())
  return { child, lines: output[Symbol.asyncIterator]() }
}

export class KokoroSpeechSynthesizer {
  private readonly runtime: string
  private readonly model: string
  private idle?: ReturnType<typeof startWorker>
  private expiry?: NodeJS.Timeout

  constructor(directory: string) {
    this.runtime = path.join(directory, 'runtime')
    this.model = path.join(directory, 'kokoro-multi-lang-v1_0')
  }

  // Resolve after installation, including when the settings page was opened
  // before the pack existed. The existing trial uses a Python virtualenv.
  private async executable() {
    if (!path.isAbsolute(this.runtime)) throw new Error('GUOLING_KOKORO_DIR 需要指向本地语音包的绝对路径')
    const embedded = path.join(this.runtime, 'python.exe')
    try { await access(embedded); return embedded }
    catch { return path.join(this.runtime, 'Scripts', 'python.exe') }
  }

  async voices() {
    const python = await this.executable()
    try {
      await Promise.all([python, ...['model.onnx', 'tokens.txt', 'voices.bin', 'lexicon-zh.txt', 'espeak-ng-data']
        .map(file => path.join(this.model, file))].map(file => access(file)))
    } catch { throw new Error('未找到完整的 Kokoro 1.0 语音包，请检查本机安装。') }
    return voices.map(([culture, , name]) => ({ name, culture }))
  }

  async synthesize(input: { text: string; voice: string; speed?: number }, signal: AbortSignal) {
    signal.throwIfAborted()
    const speaker = voices.find(([, , voice]) => voice === input.voice)
    if (!speaker) throw new Error('Kokoro 声音不存在')
    // An in-flight worker belongs to exactly one call. Reuse the loaded model
    // between consecutive lines, never across an interrupted or failed request.
    const python = await this.executable()
    signal.throwIfAborted()
    const worker = this.idle?.child.stdin.writable ? this.idle : startWorker(python, this.model)
    this.idle = undefined
    clearTimeout(this.expiry)
    const { child, lines } = worker
    const onAbort = () => { child.kill() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      child.stdin.write(JSON.stringify({ text: input.text, speed: input.speed ?? 1, sid: speaker[1],
        lang: speaker[0] === 'en-GB' ? 'en' : 'en-us' }) + '\n')
      const line = await lines.next()
      signal.throwIfAborted()
      if (line.done) throw new Error('本机 Kokoro 未返回录音，请检查配套的 sherpa-onnx 1.12.39 运行库和声库。')
      if (this.idle) child.stdin.end()
      else {
        this.idle = worker
        this.expiry = setTimeout(() => { this.idle = undefined; child.stdin.end() }, 15_000)
      }
      return Buffer.from(line.value, 'base64')
    } finally { signal.removeEventListener('abort', onAbort) }
  }
}
