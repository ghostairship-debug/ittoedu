/**
 * Optional media generation uses the existing connection and job owners.  This
 * service only freezes the task's capability/authority and routes a verified
 * provider; it never invents a job or promotes a temporary URL to an asset.
 */
import type { HostMediaInput } from '../../../core/tools/mediaResource'
import { localSoundNotation } from '../../../shared/workbench/localSoundCues'
import { kokoroSpeed } from '../../../shared/workbench/speechSettings'

const localSoundKinds = ['music', 'sfx'] as const
export type LocalSoundKind = typeof localSoundKinds[number]
export type GeneratedMediaKind = 'speech' | 'video' | LocalSoundKind
export type SpeechFormat = 'mp3' | 'wav'
export type SpeechEngine = 'local' | 'remote' | 'codex'
type CapabilityKey = GeneratedMediaKind | `speech:${SpeechEngine}` | `${LocalSoundKind}:codex`

export interface MediaConnectionCapability {
  route?: 'remote'
  kind: GeneratedMediaKind
  connectionId: string
  connectionRevision: number
  model: string
  /** Dispatchable configuration/capability declarations for this model; not proof of successful provider synthesis. */
  verified: boolean
  billing: 'metered' | 'token-plan' | 'subscription' | 'prepaid' | 'unknown'
  /** Explicit provider/model facts; text and OAuth capability never imply speech. */
  speech?: SpeechCapability
}

export interface SpeechCapability {
  voices: readonly string[]
  defaultVoice: string
  defaultRole?: string
  formats: readonly SpeechFormat[]
  defaultFormat: SpeechFormat
  voiceCultures?: Readonly<Record<string, string>>
  roleHint?: string
  instructions?: boolean
  speed?: { min: number; max: number; default: number }
  maxInputCharacters?: number
}
/** A real desktop capability, not a fabricated Provider connection or account. */
export interface MediaLocalSpeechCapability {
  kind: 'speech'
  route: 'windows-local'
  model: 'Windows.SystemSpeech' | 'Kokoro-82M v1.0'
  verified: true
  billing: 'local'
  speech: SpeechCapability
}
interface CodexCapability {
  route: 'codex-sound'
  model: 'OpenAI Sound'
  verified: true
  billing: 'subscription'
}
export interface CodexAudioCapability extends CodexCapability {
  kind: LocalSoundKind
  speech?: never
}
export interface CodexSoundCapability extends CodexCapability {
  kind: 'speech'
  speech: SpeechCapability
}
export interface MediaLocalSoundCapability {
  kind: LocalSoundKind
  route: 'local-synthesis'
  model: string
  verified: true
  billing: 'local'
  cues: readonly string[]
  speech?: never
}
export type MediaCapability = MediaConnectionCapability | MediaLocalSpeechCapability | CodexSoundCapability | CodexAudioCapability | MediaLocalSoundCapability

export interface MediaGenerateInput {
  kind: GeneratedMediaKind
  prompt: string
  /** A deliberately small, provider-neutral input surface. */
  durationSeconds?: number
  language?: string
  referenceResources?: readonly string[]
  voice?: string
  role?: string
  format?: SpeechFormat
  engine?: SpeechEngine
  instructions?: string
  speed?: number
}

export interface GeneratedMediaResource {
  resourceId: string
  source: string
  mimeType: string
  filename: string
  byteLength: number
  durationSeconds?: number
  speechSpans?: readonly (readonly [number, number])[]
  clippedAtEnd?: boolean
  collapsedTake?: boolean
}

export interface MediaJobStart {
  jobId: string
  status: 'submitted' | 'running' | 'ready' | 'unknown'
  providerRequestId?: string
  resources?: readonly GeneratedMediaResource[]
  engine?: SpeechEngine
  configuredModel?: string
  cue?: string
  voice?: string
  speed?: number
}

export type MediaJobInput = MediaGenerateInput & { runId: string; capability: MediaCapability; signal: AbortSignal }

/** Implemented by an actually connected provider through the common job owner. */
export interface MediaJobAdapter {
  readonly kind: GeneratedMediaKind
  /** Built-in PCM synthesis is available without looking up accounts or installed voices. */
  readonly localSound?: MediaLocalSoundCapability
  submit(input: MediaJobInput): Promise<MediaJobStart>
  submitBatch?(items: readonly MediaJobInput[]): Promise<MediaJobStart[]>
  cancelRun(runId: string): Promise<void>
  readResource?(runId: string, resourceId: string): Promise<HostMediaInput>
}

export class MediaSubmissionError extends Error {
  constructor(readonly outcome: 'not-sent' | 'rejected' | 'unknown', message: string) { super(message) }
}

// A failed role must not hide completed jobs or unknown submissions for other roles.
export class MediaBatchError extends Error {
  constructor(readonly results: (MediaJobStart | MediaSubmissionError)[]) { super('部分录音未完成') }
}

export type MediaStartResult =
  | { status: 'not-configured'; kind: GeneratedMediaKind; reason: string }
  | { status: 'rejected'; kind: GeneratedMediaKind; reason: string }
  | { status: 'started'; kind: GeneratedMediaKind; job: MediaJobStart }
  | { status: 'unknown'; kind: GeneratedMediaKind; reason: string }

interface RunState {
  stopped: boolean
  writable: boolean
  capabilities: ReadonlyMap<CapabilityKey, MediaCapability>
  prepareLocalSpeech?: (signal?: AbortSignal) => Promise<boolean>
  resolveLocalSpeech?: (input: MediaGenerateInput, signal: AbortSignal, writable: boolean, allowInstall: boolean) =>
    Promise<{ capability?: MediaLocalSpeechCapability; reason?: string }>
  unavailableReasons?: Partial<Record<CapabilityKey, string>>
  controllers: Set<AbortController>
}

const kinds = ['speech', 'video', ...localSoundKinds] as const
const speechEngines = ['local', 'remote', 'codex'] as const
function capabilityKey(kind: GeneratedMediaKind, engine?: SpeechEngine): CapabilityKey {
  if (kind === 'speech') return `speech:${engine ?? 'local'}`
  if (kind !== 'video' && engine === 'codex') return `${kind}:codex`
  return kind
}
export const speechEngine = (capability: MediaCapability): SpeechEngine =>
  capability.route === 'codex-sound' ? 'codex' :
    capability.route === 'windows-local' || capability.route === 'local-synthesis' ? 'local' : 'remote'

function capabilityDiagnostic(capability: MediaCapability | undefined): string | undefined {
  if (!capability?.verified) return '当前连接没有已验证可用的媒体生成通道'
  if (capability.kind === 'speech') {
    const speech = capability.speech
    if (!speech?.defaultVoice?.trim() || !speech.voices.includes(speech.defaultVoice)
      || !speech.formats.includes(speech.defaultFormat) || speech.formats.some(format => !['mp3', 'wav'].includes(format)))
      return '语音连接缺少已验证的声音角色或格式配置'
  }
}

function validInput(input: MediaGenerateInput): string | null {
  if (!kinds.includes(input.kind)) return '不支持的媒体类型'
  const sound = input.kind === 'music' || input.kind === 'sfx'
  if (typeof input.prompt !== 'string' || !input.prompt.trim()
    || (!sound || input.engine === 'codex') && input.prompt.length > 20_000) return '媒体生成说明为空或过长'
  if (input.durationSeconds !== undefined && (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0 || input.durationSeconds > 600))
    return '媒体时长不在支持范围内'
  if (input.language !== undefined && !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(input.language)) return '语言标识无效'
  if (input.referenceResources !== undefined && (input.referenceResources.length > 5
    || input.referenceResources.some(value => typeof value !== 'string' || !value || value.length > 512))) return '参考素材句柄无效'
  if (input.voice !== undefined && (typeof input.voice !== 'string' || !input.voice.trim() || input.voice.length > 200)) return '语音角色无效'
  if (input.role !== undefined && (typeof input.role !== 'string' || !input.role.trim())) return '配音角色名无效'
  if (input.format !== undefined && !['mp3', 'wav'].includes(input.format)) return '语音格式无效'
  if (input.engine !== undefined && !speechEngines.includes(input.engine)) return '语音引擎无效'
  if (input.instructions !== undefined && (typeof input.instructions !== 'string' || !input.instructions.trim() || input.instructions.length > 4096)) return '语音表演说明为空或超过 4096 字符'
  if (input.speed !== undefined && (!Number.isFinite(input.speed) || input.speed < 0.25 || input.speed > 4)) return '语音速度须在 0.25–4.0 之间'
  // Reject impossible local takes before a job can request a model download.
  if (input.kind === 'speech' && (!input.engine || input.engine === 'local')) {
    if (input.format === 'mp3') return '本机配音只支持 WAV 格式'
    if (input.instructions !== undefined) return '本机配音不支持表演 instructions，请明确选择支持表演指令的语音 API'
    if (input.durationSeconds !== undefined || input.referenceResources?.length) return '本机配音不支持指定时长或参考音频'
    if (input.speed !== undefined && (input.speed < kokoroSpeed.min || input.speed > kokoroSpeed.max))
      return `本机配音 speed 语速范围为 ${kokoroSpeed.min}–${kokoroSpeed.max}`
  }
  if (sound) {
    if (input.engine === 'remote' || input.format === 'mp3' || input.referenceResources?.length)
      return '配乐和音效仅支持 codex 或 local 引擎生成 WAV，不支持参考素材'
    if (input.voice || input.role || input.language || input.instructions || input.speed !== undefined)
      return '配乐和音效不使用语音参数'
  } else if (input.kind !== 'speech' && (input.voice !== undefined || input.format !== undefined || input.engine !== undefined || input.instructions !== undefined || input.speed !== undefined)) return '声音角色、引擎与语音参数仅适用于语音生成'
  return null
}

export class MediaCapabilityService {
  private readonly runs = new Map<string, RunState>()
  private readonly adapters: ReadonlyMap<GeneratedMediaKind, MediaJobAdapter>

  constructor(adapters: readonly MediaJobAdapter[] = []) {
    this.adapters = new Map(adapters.map(adapter => [adapter.kind, adapter]))
  }

  /** The caller has already resolved the real Connection and frozen run scope. */
  beginRun(runId: string, input: { writable: boolean; capabilities?: readonly MediaCapability[]; unavailableReasons?: Partial<Record<CapabilityKey, string>>
    resolveLocalSpeech?: RunState['resolveLocalSpeech']
    loadLocalSpeech?: (signal?: AbortSignal) => Promise<{ capability?: MediaLocalSpeechCapability; reason?: string
      approval?: 'denied' | 'interrupted' }> }): void {
    if (this.runs.has(runId)) throw new Error('媒体任务已开始')
    const capabilities = new Map<CapabilityKey, MediaCapability>()
    const sounds = [...this.adapters.values()].flatMap(adapter => adapter.localSound ?? [])
    for (const capability of [...sounds, ...(input.capabilities ?? [])]) {
      const key = capabilityKey(capability.kind, speechEngine(capability))
      if (!kinds.includes(capability.kind) || capabilities.has(key)) throw new Error('媒体连接能力重复或无效')
      capabilities.set(key, structuredClone(capability))
    }
    const run: RunState = { stopped: false, writable: input.writable, capabilities, resolveLocalSpeech: input.resolveLocalSpeech,
      unavailableReasons: structuredClone(input.unavailableReasons), controllers: new Set() }
    const load = input.loadLocalSpeech
    if (load && !capabilities.has('speech:local')) {
      // Enumerating installed voices starts a Windows helper. Only a media request needs those facts.
      // A superseded confirmation belongs to the old request. Share a live
      // prompt, but never let a late refusal from it poison the next request.
      let pending: { signal?: AbortSignal; ready: Promise<boolean> } | undefined
      run.prepareLocalSpeech = signal => {
        if (pending && !pending.signal?.aborted) return pending.ready
        const ready = load(signal).then(({ capability, reason, approval }) => {
          if (signal?.aborted || approval === 'interrupted') return false
          if (capability) capabilities.set('speech:local', structuredClone(capability))
          else {
            capabilities.delete('speech:local')
            if (reason) (run.unavailableReasons ??= {})['speech:local'] = reason
          }
          // A managed pack may be installed while this run is still active.
          if (!run.resolveLocalSpeech || approval === 'denied') run.prepareLocalSpeech = undefined
          return true
        }, error => {
          if (signal?.aborted) return false
          throw error
        }).finally(() => {
          if (pending?.ready === ready) pending = undefined
        })
        pending = { signal, ready }
        return ready
      }
    }
    this.runs.set(runId, run)
  }

  supportsLocalSpeech(runId: string) {
    const run = this.runs.get(runId)
    return !!run?.writable && !run.stopped && !!this.adapters.get('speech')?.readResource
      && (!!run.resolveLocalSpeech || !!run.prepareLocalSpeech || run.capabilities.has('speech:local'))
  }

  usesCodexSound(runId: string) {
    return this.runs.get(runId)?.capabilities.has('speech:codex') === true
  }

  /** A separate metered API is available only by explicit engine selection. */
  authorSpeechEngine(runId: string): SpeechEngine {
    return this.usesCodexSound(runId) ? 'codex' : 'local'
  }

  authorSoundEngine(runId: string): 'codex' | 'local' {
    const run = this.runs.get(runId)
    return localSoundKinds.some(kind => run?.capabilities.has(`${kind}:codex`)) ? 'codex' : 'local'
  }

  supportsLocalSound(runId: string) {
    const run = this.runs.get(runId)
    return !!run?.writable && !run.stopped && localSoundKinds.every(kind =>
      run.capabilities.get(kind)?.route === 'local-synthesis' && !!this.adapters.get(kind)?.readResource)
  }

  async discover(runId: string, options?: { signal?: AbortSignal }): Promise<readonly { kind: GeneratedMediaKind; status: 'available' | 'not-configured'; reason?: string;
    engine?: SpeechEngine; model?: string; route?: MediaCapability['route']; billing?: MediaCapability['billing']; speech?: SpeechCapability; cues?: readonly string[]; notation?: string;
    availabilityBasis?: 'installed-voices' | 'configuration' }[]> {
    const run = this.requireRun(runId)
    options?.signal?.throwIfAborted()
    if (!run.stopped && !this.usesCodexSound(runId) && run.prepareLocalSpeech && !await run.prepareLocalSpeech(options?.signal))
      throw new Error('语音准备已中止')
    if (run.stopped || this.runs.get(runId) !== run) throw new Error('任务已停止')
    const entries: { kind: GeneratedMediaKind; engine?: SpeechEngine }[] = []
    if (this.usesCodexSound(runId)) entries.push({ kind: 'speech', engine: 'codex' })
    entries.push({ kind: 'speech', engine: 'local' }, { kind: 'speech', engine: 'remote' }, { kind: 'video' })
    for (const kind of localSoundKinds) {
      const codex = run.capabilities.has(`${kind}:codex`)
      const local = run.capabilities.get(kind)
      if (codex) entries.push({ kind, engine: 'codex' })
      if (local || kind === 'music' && !codex) entries.push({ kind, engine: local?.route === 'local-synthesis' ? 'local' : undefined })
    }
    return entries.map(({ kind, engine }) => {
      const key = capabilityKey(kind, engine), capability = run.capabilities.get(key)
      const reason = (!capability ? run.unavailableReasons?.[key] ?? (engine !== 'remote' ? run.unavailableReasons?.[kind] : undefined) : undefined) ?? capabilityDiagnostic(capability)
        ?? (!this.adapters.has(kind) ? '当前连接没有已验证可用的媒体生成通道' : undefined)
      return !reason && capability
        ? { kind, ...(engine ? { engine } : {}), status: 'available' as const, model: capability.model, route: capability.route ?? 'remote', billing: capability.billing,
          ...(kind === 'speech' ? { availabilityBasis: engine === 'local' ? 'installed-voices' as const : 'configuration' as const } : {}),
          ...(capability.route === 'local-synthesis' ? { cues: [...capability.cues],
            notation: localSoundNotation[capability.kind] } : {}),
          ...(capability.speech ? { speech: structuredClone(capability.speech) } : {}) }
        : { kind, ...(engine ? { engine } : {}), status: 'not-configured' as const, reason }
    })
  }

  async start(runId: string, input: MediaGenerateInput, options?: { signal?: AbortSignal }): Promise<MediaStartResult> {
    return (await this.startGroup(runId, [input], false, options))[0]!
  }

  async startSpeechBatch(runId: string, inputs: readonly MediaGenerateInput[], options?: { signal?: AbortSignal }): Promise<MediaStartResult[]> {
    if (this.adapters.get('speech')?.submitBatch && this.usesCodexSound(runId)
      && inputs.every(input => input.kind === 'speech' && (input.engine ?? 'codex') === 'codex'))
      return this.startGroup(runId, inputs, true, options)
    const results = []
    for (const input of inputs) results.push(await this.start(runId, input, options))
    return results
  }

  private async startGroup(runId: string, requests: readonly MediaGenerateInput[], batch: boolean,
    options?: { signal?: AbortSignal }): Promise<MediaStartResult[]> {
    if (!requests.length) return []
    const run = this.requireRun(runId)
    const inputs = requests.map((item): MediaGenerateInput =>
      item.engine === undefined && item.kind !== 'video' && run.capabilities.has(capabilityKey(item.kind, 'codex'))
        ? { ...item, engine: 'codex' } : item)
    const input = inputs[0]!, kind = input.kind
    const fail = (reason: string, status: 'rejected' | 'not-configured' | 'unknown' = 'rejected') =>
      inputs.map(() => ({ status, kind, reason }))
    for (const item of inputs) {
      const bad = validInput(item)
      if (bad) return fail(bad)
    }
    if (run.stopped || options?.signal?.aborted) return fail('任务已停止')
    const key = capabilityKey(input.kind, input.engine)
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    options?.signal?.addEventListener('abort', onAbort, { once: true })
    run.controllers.add(controller)
    try {
      // A discovery snapshot may predate an installation, or describe a
      // different language. Resolve the actual line without changing siblings.
      let resolved
      if (key === 'speech:local' && run.resolveLocalSpeech)
        resolved = await run.resolveLocalSpeech(input, controller.signal, run.writable, !this.usesCodexSound(runId))
      if (!run.writable) return fail('当前任务没有媒体生成授权' + (resolved?.reason ? '。' + resolved.reason : ''))
      const preparing = key === 'speech:local' && !resolved && run.prepareLocalSpeech
      const prepared = !preparing || await preparing(controller.signal)
      if (run.stopped || this.runs.get(runId) !== run || controller.signal.aborted)
        return fail('任务已停止')
      if (!prepared) return fail('语音准备已中止')
      const capability = resolved ? resolved.capability : run.capabilities.get(key)
      const adapter = this.adapters.get(input.kind)
      const diagnostic = (!capability ? resolved?.reason ?? run.unavailableReasons?.[key]
        ?? (input.engine !== 'remote' ? run.unavailableReasons?.[input.kind] : undefined) : undefined) ?? capabilityDiagnostic(capability)
      if (diagnostic || !capability || !adapter) return fail(diagnostic ?? '当前连接没有已验证可用的媒体生成通道', 'not-configured')
      const items = inputs.map(item => ({ ...structuredClone(item), runId, capability: structuredClone(capability), signal: controller.signal }))
      const jobs = batch ? await adapter.submitBatch!(items).catch(error => {
        if (error instanceof MediaBatchError) return error.results
        throw error
      }) : [await adapter.submit(items[0]!)]
      // A provider may finish after Stop. Preserve its job fact, but do not
      // make it an actionable result for the stopped task.
      if (run.stopped || controller.signal.aborted) return fail('任务停止后媒体请求结果待核对，不会自动应用', 'unknown')
      return inputs.map((_, i): MediaStartResult => {
        const job = jobs[i]
        if (job instanceof MediaSubmissionError)
          return { status: job.outcome === 'unknown' ? 'unknown' : 'rejected', kind, reason: job.message }
        if (!job?.jobId || !['submitted', 'running', 'ready', 'unknown'].includes(job.status))
          return { status: 'unknown', kind, reason: '媒体提供方回执无效，结果待核对' }
        return { status: 'started', kind, job }
      })
    } catch (error) {
      if (error instanceof MediaSubmissionError)
        return fail(error.message, error.outcome === 'unknown' ? 'unknown' : 'rejected')
      return fail('媒体请求可能已发送，需按原请求身份核对；不会自动重试', 'unknown')
    } finally {
      run.controllers.delete(controller)
      options?.signal?.removeEventListener('abort', onAbort)
    }
  }

  async stopRun(runId: string): Promise<void> {
    const run = this.runs.get(runId)
    if (!run || run.stopped) return
    run.stopped = true
    for (const controller of run.controllers) controller.abort()
    await Promise.allSettled([...this.adapters.values()].map(adapter => adapter.cancelRun(runId)))
  }

  endRun(runId: string): void { this.runs.delete(runId) }

  /** The active run owns cancellation. A resumed publication uses the original journal's owner. */
  async readResource(runId: string, resourceId: string, ownerRunId = runId): Promise<HostMediaInput> {
    const run = this.requireRun(runId)
    if (run.stopped) throw new Error('任务已停止')
    const kind = kinds.find(kind => resourceId.startsWith(kind + '_'))
    const adapter = kind ? this.adapters.get(kind) : undefined
    if (!adapter?.readResource) throw new Error('媒体资源不存在或类型不受支持')
    const resource = await adapter.readResource(ownerRunId, resourceId)
    if (run.stopped) throw new Error('任务已停止')
    return resource
  }

  private requireRun(runId: string): RunState {
    const run = this.runs.get(runId)
    if (!run) throw new Error('媒体任务尚未获得授权')
    return run
  }
}
