import path from 'node:path'
import type { ExecutionPermissionMode } from '../../../shared/workbench/executionPermission'
import { kokoroSpeed, localSpeechLanguages, type KokoroInstallation, type KokoroInstallationAction, type LocalSpeechInventory,
  type LocalSpeechPreview, type LocalSpeechSelection } from '../../../shared/workbench/speechSettings'
import { KokoroInstaller } from './KokoroInstaller'
import { isKokoroVoice, KokoroSpeechSynthesizer, localRoleVoice } from './KokoroSpeechSynthesizer'
import type { LocalSpeechCast } from '../execution/speechCast'
import { WindowsSpeechSynthesizer, type LocalSpeechSynthesizer } from './WindowsSpeechSynthesizer'
import type { MediaGenerateInput, MediaLocalSpeechCapability } from './MediaCapabilityService'

const alternatives = '请在本机配音设置中安装 Kokoro，或明确选择 Windows 系统语音或已配置的远程语音 API。'
export interface LocalSpeechRequest {
  input: MediaGenerateInput
  permission: ExecutionPermissionMode
  allowInstall?: boolean
  signal: AbortSignal
  preparation: { failure?: string }
}

/** Settings previews and accepted tasks share the same engines and voice resolution. */
export class LocalSpeech {
  private readonly kokoro?: KokoroSpeechSynthesizer
  constructor(private readonly windows?: LocalSpeechSynthesizer, directory?: string,
    private readonly defaultEngine: LocalSpeechSelection['engine'] = directory ? 'kokoro' : 'windows',
    private readonly installer?: KokoroInstaller) {
    if (directory) this.kokoro = new KokoroSpeechSynthesizer(directory)
  }

  async kokoroInstallation(action: KokoroInstallationAction = 'status'): Promise<KokoroInstallation> {
    if (this.installer) return this.installer.control(action)
    const ready = await this.kokoro?.voices().then(() => true, () => false)
    return ready ? { status: 'ready', receivedBytes: 0, totalBytes: 0 }
      : { status: 'unsupported', receivedBytes: 0, totalBytes: 0,
        reason: this.kokoro ? '当前使用外部声库目录，请检查原安装或从常规入口启动。' : '安装本机语音包需要 Windows x64 和本机应用数据目录。' }
  }

  private async voices(engine: LocalSpeechSelection['engine']) {
    const synth = engine === 'kokoro' ? this.kokoro : this.windows
    if (!synth) throw new Error(engine === 'kokoro' ? '未找到本机 Kokoro 语音包。' : '本机语音合成尚未接入')
    const voices = await synth.voices()
    if (!voices.length) throw new Error('Windows 本机没有可用的已启用语音声库')
    return voices
  }

  async inventory(): Promise<LocalSpeechInventory> {
    const windows = await this.voices('windows').then(voices => ({ voices }),
      error => ({ voices: [], reason: error instanceof Error ? error.message : 'Windows 声库读取失败。' }))
    const kokoro = await this.voices('kokoro').then(() => ({}),
      error => ({ reason: error instanceof Error ? error.message : 'Kokoro 声库读取失败。' }))
    return { defaultEngine: 'reason' in kokoro ? this.defaultEngine : 'kokoro', windows, kokoro }
  }

  /** Discovery and preview never initiate downloads. Only an actual line can
   * carry the immutable permission granted by the host for this task. */
  async capability(selection?: LocalSpeechSelection, request?: LocalSpeechRequest): Promise<MediaLocalSpeechCapability> {
    const input = request?.input
    const language = input?.language?.toLowerCase()
    const supported = !language || localSpeechLanguages.some(l => l.toLowerCase() === language || l.startsWith(language + '-'))
    const specificVoice = input?.voice ? (isKokoroVoice(input.voice) ? 'kokoro' : 'windows') : undefined
    const needsKokoro = supported && (input?.speed !== undefined || input?.role || language === 'en' || language?.startsWith('en-'))
    const required = selection?.engine ?? specificVoice ?? (this.defaultEngine === 'kokoro' || needsKokoro ? 'kokoro' : undefined)
    if (required === 'kokoro' && !supported && !input?.voice)
      throw new Error(`Kokoro 没有支持 ${input?.language} 的声音。可选普通话、美式英语或英式英语。`)
    if (selection && specificVoice && selection.engine !== specificVoice)
      throw new Error('指定声音与本机配音设置不符。请省略 voice，用 role 自动分配。')
    let engine = required ?? (supported && this.kokoro ? 'kokoro' : 'windows')
    if (request?.permission === 'read-only' && required !== 'kokoro')
      throw new Error('只读任务可查询声库，不能生成录音。')
    let voices
    try { voices = await this.voices(engine) }
    catch (error) {
      if (engine !== 'kokoro') throw error
      if (!required) {
        engine = 'windows'
        voices = await this.voices(engine)
      } else {
        if (request?.permission !== 'full' || request.allowInstall === false || !this.installer)
          throw new Error(`缺少 Kokoro 模型或运行库。${request?.allowInstall === false ? '已启用 OpenAI Sound，不自动安装。' : request && request.permission !== 'full' ? '当前权限不自动安装。' : ''}${alternatives}`)
        // Stop a batch from restarting a cancelled/failed download on every
        // line. A manual install still takes effect on the next voices() call.
        if (request.preparation.failure) throw new Error(request.preparation.failure)
        const state = await this.installer.prepare(request.signal)
        if (state.status !== 'ready') {
          request.preparation.failure = `Kokoro 准备未完成。${state.reason ?? (state.status === 'cancelled' ? '安装已取消。' : '')}${alternatives}`
          throw new Error(request.preparation.failure)
        }
        voices = await this.voices('kokoro')
      }
    }
    const preferred = voices.find(v => /^en-US$/i.test(v.culture)) ?? voices.find(v => /^en(?:-|$)/i.test(v.culture)) ?? voices[0]!
    const defaultRole = selection?.engine === 'kokoro' ? selection.role : undefined
    const defaultVoice = selection?.engine === 'windows' && selection.voice ? selection.voice
      : localRoleVoice(voices.filter(v => v.culture === preferred.culture).map(v => v.name), defaultRole)!
    if (!voices.some(v => v.name === defaultVoice)) throw new Error('所选 Windows 声音已不可用，请在本机配音设置中重选。')
    return { kind: 'speech', route: 'windows-local', model: engine === 'kokoro' ? 'Kokoro-82M v1.0' : 'Windows.SystemSpeech',
      verified: true, billing: 'local', speech: { defaultVoice, voices: voices.map(v => v.name),
        formats: ['wav'], defaultFormat: 'wav', instructions: false,
        ...(!request && !selection && engine === 'windows' && this.kokoro
          ? { roleHint: '缺少 Kokoro 模型或运行库。英语或多角色请传 language 和 role。完全访问可按需自动安装，其他权限' + alternatives } : {}),
        voiceCultures: Object.fromEntries(voices.map(v => [v.name, v.culture])),
        ...(engine === 'kokoro' ? { defaultRole, speed: { ...kokoroSpeed, default: selection?.engine === 'kokoro' ? selection.speed : 1 } } : {}) } }
  }

  async synthesize(capability: MediaLocalSpeechCapability, input: Pick<MediaGenerateInput, 'prompt' | 'voice' | 'language' | 'role' | 'speed'>,
    signal: AbortSignal, cast?: LocalSpeechCast) {
    const { speech } = capability
    let voice = input.voice ?? speech.defaultVoice
    if (input.role || !input.voice && input.language) {
      const cultures = speech.voiceCultures ?? {}
      const language = (input.voice ? cultures[input.voice] : input.language ?? cultures[speech.defaultVoice])?.toLowerCase()
      const candidates = speech.voices.filter(name => {
        const culture = cultures[name]?.toLowerCase()
        return culture === language || culture?.startsWith(`${language}-`)
      })
      if (!candidates.length) throw new Error(`所选本机声库没有支持 ${input.language} 的声音。请在本机配音设置中切换声库。`)
      const preferred = input.voice ?? (candidates.includes(speech.defaultVoice) ? speech.defaultVoice : candidates[0]!)
      const culture = cultures[preferred]
      const names = candidates.filter(name => cultures[name] === culture)
      const role = input.role ?? speech.defaultRole
      voice = input.role && cast ? cast.assign(culture, names, input.role, input.voice)
        : role ? localRoleVoice(names, role)! : preferred
    }
    if (!speech.voices.includes(voice)) throw new Error('当前语音模型不支持所选声音角色')
    const neural = capability.model === 'Kokoro-82M v1.0'
    const engine = neural ? this.kokoro : this.windows
    if (!engine) throw new Error('本机语音合成尚未接入')
    const speed = neural ? input.speed ?? speech.speed?.default : undefined
    const bytes = await engine.synthesize({ text: input.prompt, voice, ...(speed !== undefined ? { speed } : {}) }, signal)
    return { bytes, voice, speed }
  }

  async preview({ selection, language }: LocalSpeechPreview) {
    const capability = await this.capability(selection)
    const culture = selection.engine === 'windows' ? capability.speech.voiceCultures?.[capability.speech.defaultVoice] : language
    const prompt = culture?.startsWith('zh') ? '你看，窗外的小红点，居然在动！' : 'Look, those little red lights are moving!'
    const result = await this.synthesize(capability, { prompt, language: culture }, AbortSignal.timeout(30_000))
    return { voice: result.voice, wavBase64: Buffer.from(result.bytes).toString('base64') }
  }
}

// Only the launcher and the managed per-user location may select a runtime.
const launcherPack = process.env.GUOLING_KOKORO_DIR
const installedPack = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Guoling', 'voices', 'kokoro')
const installer = !launcherPack && installedPack && path.isAbsolute(installedPack) && process.platform === 'win32' && process.arch === 'x64'
  ? new KokoroInstaller(installedPack) : undefined
export const desktopSpeech = new LocalSpeech(new WindowsSpeechSynthesizer(), launcherPack || installedPack, launcherPack ? 'kokoro' : 'windows', installer)
