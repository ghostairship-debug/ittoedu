import { setTimeout as delay } from 'node:timers/promises'
import { CodexAppServerClient } from '../execution/executors/CodexAppServerClient'
import { isObject, type Fields } from '../execution/executors/types'
import { MediaSubmissionError, type CodexAudioCapability, type CodexSoundCapability, type MediaGenerateInput } from './MediaCapabilityService'

// Public VoiceCaster references, in the same female/male order as localRoleVoice.
// No personal voice creation, account credentials or reference recordings.
const voices = new Map([
  ['女1', 'voice_vc_e73ffe29789c_5754fcb667d24ef883ee41e10a227d30'],
  ['男1', 'voice_vc_e73ffe29789c_46f3858fca804561ba575eabfeb5da7b'],
  ['女2', 'voice_vc_e73ffe29789c_951bcbe227104d1a81bc81b4cb43409c'],
  ['男2', 'voice_vc_e73ffe29789c_e5849733bcef487988be9889887f3aa5'],
])

const sound = { route: 'codex-sound', model: 'OpenAI Sound', billing: 'subscription', verified: true } as const
export const codexMusicCapability = { ...sound, kind: 'music' } satisfies CodexAudioCapability
export const codexSfxCapability = { ...sound, kind: 'sfx' } satisfies CodexAudioCapability
export const codexSoundCapability: CodexSoundCapability = {
  ...sound, kind: 'speech',
  speech: { defaultVoice: '女1', voices: [...voices.keys()], formats: ['wav'], defaultFormat: 'wav',
    instructions: true, roleHint: '默认使用 Codex Sound 在线配音。role 固定角色，instructions 写语气、节奏和重音。' },
}

// Sound needs a render window even when the author asks for natural timing.
function lineSeconds(text: string) {
  const units = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}']+/gu) ?? []
  const speech = units.reduce((sum, token) => sum + (token.length === 1 ? 0.28 : 0.42), 0)
  return Math.max(2, speech + (text.match(/[，。！？,!?…]/g)?.length ?? 0) * 0.23 + 0.65)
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

export async function synthesizeCodexSound(input: MediaGenerateInput, voice: string, signal: AbortSignal, cwd: string) {
  const seconds = Math.round((input.durationSeconds ?? lineSeconds(input.prompt)) * 10) / 10
  const voiceId = voices.get(voice)
  if (!voiceId || seconds < 0.1 || seconds > 180)
    throw new MediaSubmissionError('not-sent', '请使用可用的 Sound 声音并将长台词分段，每段须在 0.1 到 180 秒之间。')
  return requestSound('extend_audio', {
    voice_id: voiceId, seconds,
    caption: { description: 'Clean isolated spoken dialogue. Speak the transcript exactly, including the first word. '
      + (input.instructions ?? 'Natural, expressive conversational delivery, reacting to the meaning of each sentence.'),
      ...(input.language ? { language: input.language } : {}) },
    transcript: [{ start: 0, end: seconds, text: input.prompt }],
  }, signal, cwd)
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
