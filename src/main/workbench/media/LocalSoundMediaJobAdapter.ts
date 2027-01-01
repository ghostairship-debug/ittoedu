import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HostMediaInput } from '../../../core/tools/mediaResource'
import { localSoundCues, parseLocalSoundCue } from '../../../shared/workbench/localSoundCues'
import { prepareMediaResource, wavDuration } from '../admittedMediaResource'
import { MediaSubmissionError, type LocalSoundKind, type MediaJobAdapter, type MediaJobStart,
  type MediaLocalSoundCapability } from './MediaCapabilityService'
import { renderLocalSound } from './LocalSoundRenderer'
import { synthesizeCodexAudio } from './CodexSound'
import { processWavAudio } from './wavProcessing'

export class LocalSoundMediaJobAdapter implements MediaJobAdapter {
  readonly localSound: MediaLocalSoundCapability

  constructor(readonly kind: LocalSoundKind, private readonly directory: string) {
    this.localSound = { kind, route: 'local-synthesis', billing: 'local', verified: true,
      model: '果铃本机合成', cues: localSoundCues[kind] }
  }

  async submit(input: Parameters<MediaJobAdapter['submit']>[0]): Promise<MediaJobStart> {
    const { runId, capability, signal, prompt, durationSeconds } = input
    const codex = capability.route === 'codex-sound'
    if ((!codex && capability.route !== 'local-synthesis') || capability.kind !== this.kind || input.kind !== this.kind)
      throw new MediaSubmissionError('not-sent', '本次任务未提供该类声音合成')
    let generated = false
    try {
      await mkdir(this.directory, { recursive: true })
      let bytes: Uint8Array, continuation: Uint8Array | undefined, duration: number | undefined
      if (codex) {
        const audio = await synthesizeCodexAudio(input, signal, this.directory)
        generated = true
        continuation = audio.continuation
        const wav = processWavAudio(audio.bytes, this.kind === 'sfx'
          ? { leadingOnly: true, minLeadingTrimMs: 120, marginMs: 25 } : {})
        bytes = wav.bytes
        duration = wav.durationSeconds
      } else {
        bytes = await renderLocalSound({ kind: this.kind, prompt, durationSeconds, signal })
        duration = wavDuration(bytes)
      }
      signal.throwIfAborted()
      const resourceId = this.kind + '_' + randomUUID(), filename = this.kind + '.wav'
      const admitted = await prepareMediaResource({ bytes, filename, mimeType: 'audio/wav' }, () => resourceId)
      const resource = { resourceId, source: 'media:' + resourceId, filename, mimeType: admitted.meta.mimeType,
        byteLength: admitted.bytes.byteLength, durationSeconds: duration }
      const cue = !codex && parseLocalSoundCue(prompt) ? prompt : undefined
      const model = capability.model
      const receipt = { runId, route: capability.route, model, ...(cue ? { cue } : { prompt }), resource }
      if (continuation) await writeFile(join(this.directory, resourceId + '.dat'), continuation, { flag: 'wx', mode: 0o600, signal })
      await writeFile(join(this.directory, resourceId + '.wav'), admitted.bytes, { flag: 'wx', signal })
      await writeFile(join(this.directory, resourceId + '.json'), JSON.stringify(receipt), { flag: 'wx', signal })
      return { jobId: resourceId, status: 'ready', engine: codex ? 'codex' : 'local', configuredModel: model, cue, resources: [resource] }
    } catch (error) {
      if (error instanceof MediaSubmissionError) throw error
      if (codex) throw new MediaSubmissionError(generated ? 'unknown' : 'not-sent', generated
        ? 'Sound 已生成音频但未完成保存，请核对 Sound 历史，未自动重发。' : '无法准备 Sound 音频目录，未发送请求。')
      throw new MediaSubmissionError('rejected', signal.aborted ? '本机声音合成已停止'
        : error instanceof Error ? error.message : '本机声音合成失败')
    }
  }

  // MediaCapabilityService aborts the rendering signal before it calls this hook.
  async cancelRun(_runId: string): Promise<void> {}

  async readResource(runId: string, resourceId: string): Promise<HostMediaInput> {
    if (!resourceId.startsWith(this.kind + '_') || !/^(music|sfx)_[0-9a-f-]{36}$/.test(resourceId))
      throw new Error('声音资源句柄无效')
    const receipt = JSON.parse(await readFile(join(this.directory, resourceId + '.json'), 'utf8'))
    if (receipt.runId !== runId || receipt.resource.resourceId !== resourceId) throw new Error('声音资源不属于当前任务')
    const bytes = await readFile(join(this.directory, resourceId + '.wav'))
    return { bytes, filename: this.kind + '.wav', mimeType: 'audio/wav' }
  }
}
