import { setTimeout as delay } from 'node:timers/promises'
import { CodexAppServerClient } from '../execution/executors/CodexAppServerClient'
import { isObject, type Fields } from '../execution/executors/types'
import { sliceWavSeconds, splitWavByTimedSegments } from './wavProcessing'
import { MediaSubmissionError, type CodexAudioCapability, type CodexSoundCapability, type MediaGenerateInput } from './MediaCapabilityService'

// Public VoiceCaster references, in the same female/male order as localRoleVoice.
// No personal voice creation, account credentials or reference recordings.
const voices = new Map([
  ['女1', 'voice_vc_e73ffe29789c_8093f31a0e82493a95f36691e6f4d6ef'],
  ['男1', 'voice_vc_e73ffe29789c_46f3858fca804561ba575eabfeb5da7b'],
  ['女2', 'voice_vc_e73ffe29789c_e16cd0ba165f43568e60881e9ca4e5ab'],
  ['男2', 'voice_vc_e73ffe29789c_0c6167d4f1454057b93c5264065481e3'],
])

const sound = { route: 'codex-sound', model: 'OpenAI Sound', billing: 'subscription', verified: true } as const
export const codexMusicCapability = { ...sound, kind: 'music' } satisfies CodexAudioCapability
export const codexSfxCapability = { ...sound, kind: 'sfx' } satisfies CodexAudioCapability
export const codexSoundCapability: CodexSoundCapability = {
  ...sound, kind: 'speech',
  speech: { defaultVoice: '女1', voices: [...voices.keys()], formats: ['wav'], defaultFormat: 'wav',
    instructions: true, roleHint: '默认使用 Codex Sound 在线配音。role 固定角色，instructions 写该角色整体语气与节奏。' },
}

// Natural conversational render window when the author omits durationSeconds.
function lineSeconds(text: string) {
  text = text.replace(/\[[^\]]*\]/g, ' ')
  const units = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? []
  const speech = units.reduce((sum, token) =>
    sum + (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u.test(token) ? 0.22 : 0.3), 0)
  const pauses = text.match(/(?:…|\.{2,}|[，。！？,.!?]+)/g)?.length ?? 0
  return Math.max(2.2, speech + pauses * 0.16 + 0.5)
}

function resultParts(result: Fields) {
  const content = Array.isArray(result.content) ? result.content.filter(isObject) : []
  const info = isObject(result.structuredContent) ? result.structuredContent : {}
  const text = content.filter(item => item.type === 'text').map(item => item.text).join('\n')
  const task = typeof info.task_id === 'string' ? info.task_id : /Task ID:\s*([\w-]+)/i.exec(text)?.[1]
  return { task, status: info.status, wait: Number(info.poll_after_seconds ?? info.retry_after_seconds),
    links: content.filter(item => item.type === 'resource_link') }
}

// Consume only the temporary file links returned by this call. Neither the links
// nor the private continuation data belong in the author or exported project.
async function download(link: Fields, signal: AbortSignal) {
  const url = isObject(link._meta) && link._meta['openai/downloadUrl']
  if (typeof url !== 'string' || !/^https:\/\/sdmnt[a-z0-9]+\.oaiusercontent\.com\//.test(url)
    || typeof link.size !== 'number' || link.size <= 0) throw new Error('Sound 文件信息不完整')
  const response = await fetch(url, { redirect: 'error', signal })
  if (response.status !== 200) throw new Error('Sound 文件不可用')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length !== link.size) throw new Error('Sound 文件未下载完整')
  return bytes
}

const languages: Record<string, string> = { en: 'English', zh: 'Chinese', ja: 'Japanese', es: 'Spanish', fr: 'French' }
const soloTail = 'speaks alone in the exact same voice from start to finish, with no other speaker. Consistent close studio mic, clean dry solo speech, expressive natural delivery, clear pronunciation, steady level.'
type SpeechLine = Pick<MediaGenerateInput, 'prompt' | 'instructions' | 'durationSeconds'>
type Segment = { start: number; end: number; text: string }
type SpeechBlock = { segments: Segment[]; description: string }
type Take = { bytes: Uint8Array; continuation?: Uint8Array }

function sanitizeDelivery(instructions: string) {
  // Discard profile clauses, leaving the author's delivery directions verbatim.
  const profile = /性别|年龄|岁|男|女|童声|少年|青年|中年|老年|口音|腔调|音色|声线|外貌|长相|头发|眼睛|肤色|\b(?:male|female|man|woman|boy|girl|young|elderly|aged?|years?[- ]old|accent|gender|voice|timbre|appearance|hair|eyes?|skin)\b/i
  const directions = instructions.replace(/[\[\]]/g, '').split(/[,，;；。.!！?？\n]+/)
    .map(part => part.trim()).filter(part => part && !profile.test(part)).join(', ')
  return Array.from(directions).slice(0, 80).join('').trim()
}

function blockDescription(voice: string, lines: readonly SpeechLine[]) {
  const lead = voice.startsWith('男') ? 'One man' : 'One woman'
  const base = `${lead} ${soloTail}`
  const cues = [...new Set(lines.map(line => line.instructions ? sanitizeDelivery(line.instructions) : '').filter(Boolean))]
  // Apply a shared delivery note to the whole batch; leave varying per-line shifts to wording and punctuation so speaker timbre stays locked.
  return cues.length === 1 && (lines.length === 1 || lines.every(line => line.instructions))
    ? `${base} Delivery: ${cues[0]}.`
    : base
}

function speechBlocks(voice: string, lines: readonly SpeechLine[]): SpeechBlock[] {
  // Schedule in tenths so repeated copies and the 15 s boundary stay exact.
  const blocks: SpeechBlock[] = []
  let segments: Segment[] = [], group: SpeechLine[] = [], start = 3
  for (const line of lines) {
    const slot = Math.max(18, Math.ceil((line.durationSeconds ?? lineSeconds(line.prompt)) * 10))
    if (!Number.isFinite(slot) || slot + 9 > 1700)
      throw new MediaSubmissionError('not-sent', '单句连同停顿超过 Sound 的 170 秒录音块，请分段。')
    if (start + slot + 6 > 1700) {
      blocks.push({ segments, description: blockDescription(voice, group) })
      segments = []
      group = []
      start = 3
    }
    const text = /^\[\s*Speaker\s+\d+\s*\]/i.test(line.prompt) ? line.prompt : '[Speaker 1] ' + line.prompt
    segments.push({ start: start / 10, end: (start + slot) / 10, text })
    group.push(line)
    start += slot + 6
  }
  if (segments.length) blocks.push({ segments, description: blockDescription(voice, group) })
  return blocks
}

export async function synthesizeCodexSoundBatch(lines: readonly SpeechLine[], voice: string, language: string | undefined,
  signal: AbortSignal, cwd: string): Promise<Take[]> {
  const voiceId = voices.get(voice)
  if (!voiceId) throw new MediaSubmissionError('not-sent', '请使用可用的 Sound 声音。')
  const lang = language ? { language: languages[language.split('-')[0].toLowerCase()] ?? language } : {}
  const takes: Take[] = []
  for (const { segments, description } of speechBlocks(voice, lines)) {
    signal.throwIfAborted()
    const caption = { description, ...lang }
    const blockDuration = Math.round((segments.at(-1)!.end + .6) * 10) / 10
    const copies = blockDuration < 15 ? Math.max(2, Math.floor(30 / blockDuration)) : 1
    const seconds = copies > 1 ? 30 : Math.min(180, blockDuration)
    const transcript = [...segments]
    for (let i = 1; i < copies; i++) {
      const shift = (time: number) => Math.round((time + i * blockDuration) * 10) / 10
      for (const { start, end, text } of segments) transcript.push({ start: shift(start), end: shift(end), text })
    }
    const { bytes, continuation } = await requestSound('extend_audio', {
      voice_id: voiceId, seconds, caption, transcript,
    }, signal, cwd).catch(error => {
      if (takes.length) throw new MediaSubmissionError('unknown', '前面的录音块已提交，后续录音未完成，请核对 Sound 历史。')
      throw error
    })
    const first = copies > 1 ? sliceWavSeconds(bytes, 0, blockDuration, .4) : bytes
    const parts = splitWavByTimedSegments(first, segments)
    if (parts.length !== segments.length) throw new MediaSubmissionError('unknown', 'Sound 返回的录音无法按句切分。')
    // The private continuation belongs to the entire render, only store it once.
    parts.forEach((bytes, i) => takes.push(i === 0 ? { bytes, continuation } : { bytes }))
  }
  return takes
}

export async function synthesizeCodexSound(input: MediaGenerateInput, voice: string, signal: AbortSignal, cwd: string) {
  return (await synthesizeCodexSoundBatch([input], voice, input.language, signal, cwd))[0]!
}

export async function synthesizeCodexAudio(input: MediaGenerateInput, signal: AbortSignal, cwd: string):
  Promise<{ bytes: Uint8Array; continuation?: Uint8Array }> {
  const seconds = Math.round((input.durationSeconds ?? (input.kind === 'music' ? 15 : 3)) * 10) / 10
  if (!Number.isFinite(seconds) || seconds < 0.1 || seconds > 180)
    throw new MediaSubmissionError('not-sent', 'Sound 配乐和音效时长须在 0.1 到 180 秒之间。')
  return requestSound('generate_audio', { seconds, caption: { description: input.prompt } }, signal, cwd)
}

async function requestSound(tool: 'extend_audio' | 'generate_audio', args: Fields, signal: AbortSignal, cwd: string) {
  const client = new CodexAppServerClient({ cwd })
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(16 * 60_000)])
  let sent = false
  try {
    await client.initialize()
    const { account } = await client.request('account/read', { refreshToken: false }, deadline)
    if (!isObject(account) || account.type !== 'chatgpt')
      throw new MediaSubmissionError('not-sent', '请先用 ChatGPT 登录本机 Codex，再使用 Sound。')
    const { thread } = await client.request('thread/start',
      { cwd, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' }, deadline)
    if (!isObject(thread) || typeof thread.id !== 'string') throw new Error('无法建立 Sound 连接')
    const call = (tool: string, args: Fields) => client.request('mcpServer/tool/call',
      { threadId: thread.id, server: 'codex_apps', tool: 'sound.' + tool, arguments: args }, deadline)
    deadline.throwIfAborted()
    sent = true
    let result = await call(tool, args)
    let checked = false
    for (;;) {
      const { task, status, wait, links } = resultParts(result)
      if (result.isError || status === 'failed' || status === 'blocked')
        throw new MediaSubmissionError('rejected', 'Codex Sound 未生成录音，请检查当前账号的 Sound 可用性和额度。未自动换用其他通道。')
      const wav = links.find(link => link.mimeType === 'audio/wav')
      const data = links.find(link => link.mimeType === 'application/octet-stream')
      if (wav && data) {
        const [bytes, continuation] = await Promise.all([download(wav, deadline), download(data, deadline)])
        return { bytes, continuation }
      }
      if (wav && tool === 'generate_audio') return { bytes: await download(wav, deadline) }
      if (!task || status !== 'pending' && checked) throw new Error('录音尚未确认')
      if (status === 'pending') await delay((wait > 0 ? wait : 5) * 1000, undefined, { signal: deadline })
      checked = true
      result = await call('get_audio_result', { task_id: task })
    }
  } catch (error) {
    if (error instanceof MediaSubmissionError) throw error
    throw new MediaSubmissionError(sent ? 'unknown' : 'not-sent', sent
      ? 'Codex Sound 未取得完整录音。请先核对 Sound 历史，未自动重发或切换引擎。'
      : '无法连接本机 Codex，请检查安装和 ChatGPT 登录，或在设置中关闭 Sound 默认配音。')
  } finally { client.dispose() }
}
