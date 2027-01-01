import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { HostMediaInput } from '../../../core/tools/mediaResource'
import type { ModelConnectionSnapshot } from '../../../shared/workbench/modelProvider'
import { prepareMediaResource } from '../admittedMediaResource'
import { isCollapsedSpeechTake, processWavAudio } from './wavProcessing'
import { modelFetch } from '../providers/modelFetch'
import { waitForModelOperation } from '../providers/OpenAIChatProvider'
import { MediaBatchError, MediaSubmissionError, speechEngine, type GeneratedMediaResource, type MediaJobInput,
  type MediaLocalSpeechCapability, type CodexSoundCapability, type MediaConnectionCapability, type MediaGenerateInput,
  type MediaJobAdapter, type MediaJobStart, type SpeechFormat } from './MediaCapabilityService'
import type { LocalSpeechSynthesizer } from './WindowsSpeechSynthesizer'
import { LocalSpeech, type LocalSpeechRequest } from './LocalSpeech'
import type { LocalSpeechSelection } from '../../../shared/workbench/speechSettings'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import { LocalSpeechCast } from '../execution/speechCast'
import { synthesizeCodexSoundBatch } from './CodexSound'

export interface SpeechMediaJobAdapterOptions {
  directory: string
  /** Resolve the exact frozen revision. This is never selected from a text/OAuth role. */
  resolveConnection?(capability: MediaConnectionCapability, runId: string): Promise<Readonly<ModelConnectionSnapshot>>
  credentialResolver?(connection: Readonly<ModelConnectionSnapshot>): Promise<string>
  fetch?: typeof fetch
  desktop?: LocalSpeech
  local?: LocalSpeechSynthesizer
  /** Host-selected directory of an already installed, optional Windows voice pack. */
  kokoro?: string
}

interface SpeechReceipt {
  runId: string
  route?: 'remote' | 'windows-local' | 'codex-sound'
  connectionId?: string
  connectionRevision?: number
  model: string
  format: SpeechFormat
  resource: GeneratedMediaResource
  providerRequestId?: string
  voice?: string
  instructions?: string
  speed?: number
}

const mediaTypes = { mp3: 'audio/mpeg', wav: 'audio/wav' } as const
const validResourceId = (value: string) => /^speech_[0-9a-f-]{36}$/.test(value)

function audioMatches(bytes: Uint8Array, format: SpeechFormat): boolean {
  const buffer = Buffer.from(bytes)
  return format === 'wav' ? buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE'
    : buffer.length >= 3 && (buffer.toString('ascii', 0, 3) === 'ID3' || buffer[0] === 0xff && (buffer[1]! & 0xe0) === 0xe0)
}

/**
 * All speech engines persist through one resource owner. A failed request
 * never changes the selected engine or billing channel.
 */
export class SpeechMediaJobAdapter implements MediaJobAdapter {
  readonly kind = 'speech' as const
  private readonly desktop: LocalSpeech
  private readonly casts = new Map<string, LocalSpeechCast>()
  constructor(private readonly options: SpeechMediaJobAdapterOptions) {
    this.desktop = options.desktop ?? new LocalSpeech(options.local, options.kokoro)
  }

  async discoverLocal(selection?: LocalSpeechSelection, request?: LocalSpeechRequest):
    Promise<{ capability?: MediaLocalSpeechCapability; reason?: string }> {
    try { return { capability: await this.desktop.capability(selection, request) } }
    catch (error) { return { reason: error instanceof Error ? error.message : '本机语音声库无法读取' } }
  }

  localRoute(selection: LocalSpeechSelection | undefined, permission: ExecutionPermissionMode) {
    const frozen = structuredClone(selection)
    const preparation: LocalSpeechRequest['preparation'] = {}
    return {
      loadLocalSpeech: () => this.discoverLocal(frozen),
      resolveLocalSpeech: (input: MediaGenerateInput, signal: AbortSignal, writable: boolean, allowInstall: boolean) =>
        this.discoverLocal(frozen, { input, signal, preparation, allowInstall, permission: writable ? permission : 'read-only' }),
    }
  }

  private async persist(input: { runId: string; capability: MediaLocalSpeechCapability | MediaConnectionCapability | CodexSoundCapability; voice: string; format: SpeechFormat;
    continuation?: Uint8Array; prompt?: string;
    bytes: Uint8Array; signal: AbortSignal; providerRequestId?: string; instructions?: string; speed?: number }): Promise<MediaJobStart> {
    input.signal.throwIfAborted()
    if (!audioMatches(input.bytes, input.format)) throw new MediaSubmissionError('unknown', '语音通道未返回所选格式的完整音频；不会把响应当作可用录音或自动重试')
    const resourceId = `speech_${randomUUID()}`, filename = `speech.${input.format}`
    const wav = input.format === 'wav' ? processWavAudio(input.bytes, { trimEdges: true, marginMs: 40 }) : undefined
    const admitted = await prepareMediaResource({ bytes: wav?.bytes ?? input.bytes, filename, mimeType: mediaTypes[input.format] }, () => resourceId)
    const resource: GeneratedMediaResource = { resourceId, source: `media:${resourceId}`, filename,
      mimeType: admitted.meta.mimeType, byteLength: admitted.bytes.byteLength,
      ...(wav?.durationSeconds !== undefined ? { durationSeconds: wav.durationSeconds,
        speechSpans: wav.speechSpans, clippedAtEnd: wav.clippedAtEnd,
        ...(input.prompt && isCollapsedSpeechTake(input.prompt, wav.speechSpans) ? { collapsedTake: true } : {}) } : {}) }
    const receipt: SpeechReceipt = { runId: input.runId, route: input.capability.route ?? 'remote', model: input.capability.model,
      ...('connectionId' in input.capability ? { connectionId: input.capability.connectionId, connectionRevision: input.capability.connectionRevision } : {}),
      voice: input.voice, format: input.format, resource, ...(input.providerRequestId ? { providerRequestId: input.providerRequestId } : {}),
      ...(input.instructions !== undefined ? { instructions: input.instructions } : {}), ...(input.speed !== undefined ? { speed: input.speed } : {}) }
    input.signal.throwIfAborted()
    await fs.mkdir(this.options.directory, { recursive: true })
    if (input.continuation) await fs.writeFile(path.join(this.options.directory, resourceId + '.dat'), input.continuation, { flag: 'wx', mode: 0o600 })
    await fs.writeFile(path.join(this.options.directory, `${resourceId}.${input.format}`), admitted.bytes, { flag: 'wx' })
    await fs.writeFile(path.join(this.options.directory, `${resourceId}.json`), JSON.stringify(receipt), { flag: 'wx' })
    return { jobId: resourceId, status: 'ready', engine: speechEngine(input.capability), configuredModel: input.capability.model,
      voice: input.voice, resources: [resource], ...(input.speed !== undefined ? { speed: input.speed } : {}),
      ...(input.providerRequestId ? { providerRequestId: input.providerRequestId } : {}) }
  }

  private validate(input: MediaJobInput, index = 0) {
    const capability = input.capability, speech = capability.speech
    if (input.kind !== 'speech' || capability.kind !== 'speech' || !capability.verified || !speech)
      throw new MediaSubmissionError('not-sent', '当前连接没有已验证的语音模型、声音角色与格式')
    const voice = input.voice ?? speech.defaultVoice
    if (!speech.voices.includes(voice))
      throw new MediaSubmissionError('not-sent', `${capability.model} 不支持该 voice。可用声线有 ${speech.voices.join('、')}。`
        + (capability.route === 'remote' ? '' : '也可省略 voice，用 role 自动分配。'))
    if (input.instructions !== undefined && (capability.route === 'windows-local' || speech.instructions !== true))
      throw new MediaSubmissionError('not-sent', '当前语音引擎不支持表演 instructions；如需情绪、语调或风格，请明确选择已声明支持该能力的语音通道')
    if (input.speed !== undefined && !speech.speed)
      throw new MediaSubmissionError('not-sent', `${capability.model} 不支持 speed 语速参数。请省略 speed 或选择支持语速的引擎。`)
    if (speech.maxInputCharacters !== undefined && input.prompt.length > speech.maxInputCharacters)
      throw new MediaSubmissionError('not-sent', `当前语音模型台词最多 ${speech.maxInputCharacters} 字符，请分段生成录音`)
    if (input.speed !== undefined && speech.speed && (input.speed < speech.speed.min || input.speed > speech.speed.max))
      throw new MediaSubmissionError('not-sent', `当前语音模型 speed 语速范围为 ${speech.speed.min}–${speech.speed.max}`)
    const format = input.format ?? speech.defaultFormat
    if (!speech.formats.includes(format) || !['mp3', 'wav'].includes(format))
      throw new MediaSubmissionError('not-sent', `${capability.model} 支持的音频格式为 ${speech.formats.join('、')}。`)
    if (input.durationSeconds !== undefined && capability.route !== 'codex-sound' || input.referenceResources?.length)
      throw new MediaSubmissionError('not-sent', '当前语音通道按台词生成录音，不支持指定时长或参考音频；请调整台词或选用已配置支持该能力的通道')
    return { input, index, capability, voice, format }
  }

  private cast(runId: string) {
    const cast = this.casts.get(runId) ?? new LocalSpeechCast()
    this.casts.set(runId, cast)
    return cast
  }

  async submitBatch(items: readonly MediaJobInput[]): Promise<MediaJobStart[]> {
    const validated = items.map((input, index) => this.validate(input, index))
    if (!validated.every(line => line.capability.route === 'codex-sound'))
      return Promise.all(items.map(item => this.submit(item)))
    return this.submitCodex(validated)
  }

  private async submitCodex(lines: ReturnType<SpeechMediaJobAdapter['validate']>[]) {
    const groups = new Map<string, typeof lines>()
    try {
      for (const line of lines) {
        const { input, capability } = line
        if (input.role) line.voice = this.cast(input.runId).assign('codex-sound', capability.speech!.voices, input.role, input.voice)
        const key = JSON.stringify([line.voice, input.language])
        const group = groups.get(key) ?? []
        group.push(line)
        groups.set(key, group)
      }
      await fs.mkdir(this.options.directory, { recursive: true })
    } catch (error) {
      throw new MediaSubmissionError('not-sent', error instanceof Error ? error.message : '录音准备失败')
    }

    const results: (MediaJobStart | MediaSubmissionError)[] = new Array(lines.length)
    const queue = [...groups.values()]
    let cursor = 0
    // Cap concurrent Sound renders to avoid provider-side concurrency rejections on large casts.
    await Promise.all(Array.from({ length: Math.min(2, queue.length) }, async () => {
      while (cursor < queue.length) {
        const group = queue[cursor++]!
        const { voice, input: { language, signal } } = group[0]!
        try {
          signal.throwIfAborted()
          const takes = await synthesizeCodexSoundBatch(group.map(line => line.input), voice, language, signal, this.options.directory)
          await Promise.all(group.map(async ({ input, capability, format, index }, i) => {
            results[index] = await this.persist({ ...takes[i]!, runId: input.runId, capability, voice, format, signal: input.signal,
              prompt: input.prompt, instructions: input.instructions }).catch(error => error instanceof MediaSubmissionError
                ? error : new MediaSubmissionError('unknown', '语音已合成，保存结果待核对。'))
          }))
        } catch (error) {
          const failure = error instanceof MediaSubmissionError ? error : new MediaSubmissionError('unknown', '语音请求结果待核对。')
          for (const { index } of group) results[index] = failure
        }
      }
    }))
    if (results.every((result): result is MediaJobStart => !(result instanceof MediaSubmissionError))) return results
    if (lines.length === 1) throw results[0]
    throw new MediaBatchError(results)
  }

  async submit(input: MediaJobInput): Promise<MediaJobStart> {
    let attempted = false
    let response: Response | undefined
    try {
      const line = this.validate(input)
      const { capability, voice, format } = line
      if (capability.route === 'codex-sound') return (await this.submitCodex([line]))[0]!
      if (capability.route === 'windows-local') {
        const cast = this.cast(input.runId)
        const result = await this.desktop.synthesize(capability, input, input.signal, cast).catch(error => {
          throw new MediaSubmissionError('rejected', error instanceof Error ? error.message : '本机语音合成失败')
        })
        return this.persist({ runId: input.runId, capability, format, ...result, signal: input.signal, prompt: input.prompt })
      }
      if (!this.options.resolveConnection || !this.options.credentialResolver)
        throw new MediaSubmissionError('not-sent', '远程语音 API 连接尚未配置')
      const connection = await waitForModelOperation(() => this.options.resolveConnection!(capability, input.runId), input.signal)
      if (connection.id !== capability.connectionId || connection.revision !== capability.connectionRevision || connection.auth.kind !== 'api-key'
        || connection.protocol === 'chatgpt-responses')
        throw new MediaSubmissionError('not-sent', '语音连接与本次冻结配置不一致，或所选登录不支持独立语音 API')
      const endpoint = new URL(`${connection.baseURL.replace(/\/+$/, '')}/audio/speech`)
      if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)
        throw new MediaSubmissionError('not-sent', '语音接口地址无效')
      const credential = await waitForModelOperation(() => this.options.credentialResolver!(connection), input.signal)
      if (!credential || /[\r\n]/.test(credential)) throw new MediaSubmissionError('not-sent', '语音连接凭据不可用')
      input.signal.throwIfAborted()
      attempted = true
      response = await modelFetch(this.options.fetch)(endpoint.href, {
        method: 'POST', redirect: 'error', signal: input.signal,
        headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json', Accept: mediaTypes[format] },
        body: JSON.stringify({ model: capability.model, input: input.prompt, voice, response_format: format,
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}), ...(input.speed !== undefined ? { speed: input.speed } : {}) }),
      })
      if (!response.ok) throw new MediaSubmissionError(response.status >= 400 && response.status < 500 && response.status !== 408 ? 'rejected' : 'unknown',
        `语音请求返回 HTTP ${response.status}；未自动重试或切换收费路径。`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      input.signal.throwIfAborted()
      const rawRequestId = response.headers.get('x-request-id')
      const providerRequestId = rawRequestId && !rawRequestId.includes(credential) && /^[A-Za-z0-9_.:-]{1,200}$/.test(rawRequestId) ? rawRequestId : undefined
      return this.persist({ runId: input.runId, capability, voice, format, bytes, signal: input.signal, providerRequestId,
        prompt: input.prompt, instructions: input.instructions, speed: input.speed })
    } catch (error) {
      if (error instanceof MediaSubmissionError) throw error
      throw new MediaSubmissionError(attempted ? 'unknown' : 'not-sent', attempted
        ? '语音请求未取得可用的完整结果，状态未知；未自动重试。'
        : '语音请求未发送，请检查冻结连接、参数与凭据。')
    } finally {
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined)
    }
  }

  /** The owning service aborts every active submit signal before calling this hook. */
  async cancelRun(runId: string): Promise<void> { this.casts.delete(runId) }

  async readResource(runId: string, resourceId: string): Promise<HostMediaInput> {
    if (!validResourceId(resourceId)) throw new Error('语音资源句柄无效')
    const receipt = JSON.parse(await fs.readFile(path.join(this.options.directory, `${resourceId}.json`), 'utf8')) as SpeechReceipt
    if (receipt.runId !== runId || receipt.resource.resourceId !== resourceId || !['mp3', 'wav'].includes(receipt.format))
      throw new Error('语音资源不属于当前任务')
    const bytes = new Uint8Array(await fs.readFile(path.join(this.options.directory, `${resourceId}.${receipt.format}`)))
    return { bytes, filename: receipt.resource.filename, mimeType: mediaTypes[receipt.format] }
  }
}
