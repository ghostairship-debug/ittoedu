// @vitest-environment node
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { wavFixture } from '../helpers/glxMediaResources'
import { wavDuration } from '../../src/main/workbench/admittedMediaResource'
import { KokoroInstaller } from '../../src/main/workbench/media/KokoroInstaller'
import { KokoroSpeechSynthesizer } from '../../src/main/workbench/media/KokoroSpeechSynthesizer'
import { desktopSpeech, LocalSpeech } from '../../src/main/workbench/media/LocalSpeech'
import { MediaCapabilityService, type MediaGenerateInput } from '../../src/main/workbench/media/MediaCapabilityService'
import { SpeechMediaJobAdapter } from '../../src/main/workbench/media/SpeechMediaJobAdapter'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { ExecutionSettingsDesktopService } from '../../src/main/workbench/providers/executionSettingsService'
import { freezeSpeechSelection, speechConnectionCapability } from '../../src/main/workbench/speechSelection'
import type { ExecutionPermissionMode } from '../../src/shared/workbench/executionPermission'
import type { LocalSpeechSelection } from '../../src/shared/workbench/speechSettings'
import type { ModelConnectionSnapshot } from '../../src/shared/workbench/modelProvider'

afterEach(() => { vi.restoreAllMocks() })

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'kokoro-speech-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

// Small local archive substitute. The real installer still streams, verifies,
// stages and publishes the pack. Only assembly and synthesis are simulated.
async function pack(directory: string) {
  const model = join(directory, 'kokoro-multi-lang-v1_0')
  await mkdir(join(model, 'espeak-ng-data'), { recursive: true })
  await mkdir(join(directory, 'runtime'), { recursive: true })
  await writeFile(join(directory, 'runtime', 'python.exe'), 'fixture')
  for (const file of ['model.onnx', 'tokens.txt', 'voices.bin', 'lexicon-zh.txt']) await writeFile(join(model, file), file)
}
const zira = 'Microsoft Zira Desktop'
const neural = 'Kokoro-82M v1.0'
const english = { kind: 'speech', language: 'en-US', prompt: 'Look at the stars!' } as const
const connection: ModelConnectionSnapshot = { id: 'speech', revision: 7, provider: 'fixture', accountId: 'test',
  protocol: 'openai-chat', baseURL: 'https://speech.invalid/v1', auth: { kind: 'api-key', credentialRef: 'opaque' },
  billing: { kind: 'metered' }, capabilities: { tools: 'unknown', stream: 'unknown', vision: 'unknown', reasoning: 'unknown' } }
const remote = speechConnectionCapability({ connection,
  selection: { connectionId: connection.id, model: 'api-tts', voice: 'narrator', format: 'wav' } })!

async function fixture(permission: ExecutionPermissionMode, selection?: LocalSpeechSelection, installed = false) {
  const root = await workspace()
  const dir = join(root, 'pack')
  if (installed) await pack(dir)
  const download = vi.fn(async () => new Response('pack'))
  const assemble = vi.fn(async (_downloads: string, destination: string) => pack(destination))
  const installer = new KokoroInstaller(dir, { download, assemble, packages: [
    { name: 'fixture', kind: 'model', url: 'https://fixture.invalid/pack', bytes: 4,
      sha256: createHash('sha256').update('pack').digest('hex') },
  ] })
  const windows = { voices: vi.fn(async () => [{ name: zira, culture: 'en-US' }]), synthesize: vi.fn(async () => wavFixture()) }
  const desktop = new LocalSpeech(windows, dir, 'windows', installer)
  const synthesize = vi.spyOn(KokoroSpeechSynthesizer.prototype, 'synthesize').mockResolvedValue(Buffer.from(wavFixture()))
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(Buffer.from(wavFixture())))
  const adapter = new SpeechMediaJobAdapter({ directory: join(root, 'media'), desktop, fetch,
    resolveConnection: async () => connection, credentialResolver: async () => 'fixture' })
  const media = new MediaCapabilityService([adapter])
  media.beginRun('job', { writable: permission !== 'read-only', capabilities: [remote], ...adapter.localRoute(selection, permission) })
  const start = (input: Partial<MediaGenerateInput>) => media.start('job', { ...english, ...input })
  return { media, start, adapter, desktop, windows, synthesize, download, assemble, fetch, dir }
}

it('discovers all three locales and separates even colliding names while retaining the cast on retakes', async () => {
  const f = await fixture('workspace', undefined, true)
  const [local] = await f.media.discover('job')
  expect(local).toMatchObject({ model: neural, status: 'available', engine: 'local', billing: 'local',
    speech: { defaultVoice: 'af_heart', speed: { min: 0.5, max: 2, default: 1 } } })
  expect(new Set(local.speech?.voices).size).toBe(24)
  expect(new Set(Object.values(local.speech!.voiceCultures!))).toEqual(new Set(['zh-CN', 'en-US', 'en-GB']))
  // Both names have the same preferred speaker in the original reference.
  const first = await f.start({ role: 'Robin' })
  const second = await f.start({ role: 'Lisa', engine: 'local' })
  expect(first).toMatchObject({ status: 'started', job: { configuredModel: neural, voice: 'af_heart' } })
  expect(second).toMatchObject({ status: 'started', job: { configuredModel: neural, voice: 'am_michael' } })
  expect(await f.start({ role: 'LISA' })).toMatchObject({ job: { voice: 'am_michael' } })
  expect(await f.start({ role: '男1', language: 'en-GB' })).toMatchObject({ job: { voice: 'bm_george' } })
  expect(await f.start({ role: '女1', language: 'zh-CN' })).toMatchObject({ job: { voice: 'zf_xiaoxiao' } })
  expect(f.windows.synthesize).not.toHaveBeenCalled()
  expect(f.download).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('prepares once for concurrent full-access takes after a Windows discovery and continues both jobs', async () => {
  const f = await fixture('full')
  expect((await f.media.discover('job'))[0]).toMatchObject({ model: 'Windows.SystemSpeech',
    speech: { roleHint: expect.stringContaining('缺少 Kokoro') } })
  expect(await f.start({ format: 'mp3' })).toMatchObject({ status: 'rejected' })
  expect(await f.start({ instructions: 'Shout!' })).toMatchObject({ status: 'rejected' })
  expect(f.download).not.toHaveBeenCalled()
  const [a, b] = await Promise.all([f.start({ role: '女1' }), f.start({ role: '男1', speed: 1.25 })])
  expect(a).toMatchObject({ status: 'started', job: { configuredModel: neural, voice: 'af_heart' } })
  expect(b).toMatchObject({ status: 'started', job: { voice: 'am_michael', speed: 1.25, resources: [{ durationSeconds: 1 }] } })
  expect(f.download).toHaveBeenCalledOnce()
  expect(f.assemble).toHaveBeenCalledOnce()
  expect(f.synthesize).toHaveBeenCalledTimes(2)
  expect(f.windows.synthesize).not.toHaveBeenCalled()
  expect((await f.media.discover('job'))[0].model).toBe(neural)
})

it.each(['workspace', 'ask', 'read-only'] as const)('explains a missing pack under %s without using Zira or billing', async permission => {
  const f = await fixture(permission)
  for (const line of [{}, { role: '小鹿', language: 'zh-CN' }]) {
    const result = await f.start(line)
    if (result.status === 'started') throw Error('Unexpected speech')
    expect(result.status).toBe(permission === 'read-only' ? 'rejected' : 'not-configured')
    expect(result.reason).toMatch(/缺少 Kokoro.+Windows.+语音 API/)
  }
  expect(f.download).not.toHaveBeenCalled()
  expect(f.synthesize).not.toHaveBeenCalled()
  expect(f.windows.synthesize).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('keeps an explicit Windows selection and reports insufficient voices for a second role', async () => {
  const f = await fixture('full', { engine: 'windows', voice: zira }, true)
  expect(await f.start({ role: 'Robin' })).toMatchObject({ job: { configuredModel: 'Windows.SystemSpeech', voice: zira } })
  expect(await f.start({ role: 'Lisa' })).toMatchObject({ status: 'rejected', reason: expect.stringContaining('独立声音') })
  expect(f.windows.synthesize).toHaveBeenCalledOnce()
  expect(f.synthesize).not.toHaveBeenCalled()
  expect(f.download).not.toHaveBeenCalled()
})

it('uses the explicitly requested remote API and never installs or falls back on failure', async () => {
  const f = await fixture('full', { engine: 'kokoro', role: '男1', speed: 1 })
  expect(await f.start({ engine: 'remote' })).toMatchObject({ job: { engine: 'remote', configuredModel: 'api-tts', voice: 'narrator' } })
  expect(f.fetch.mock.calls[0][0]).toBe('https://speech.invalid/v1/audio/speech')
  f.fetch.mockResolvedValueOnce(new Response('', { status: 400 }))
  expect(await f.start({ engine: 'remote' })).toMatchObject({ status: 'rejected' })
  expect(f.windows.voices).not.toHaveBeenCalled()
  expect(f.download).not.toHaveBeenCalled()
  expect(f.synthesize).not.toHaveBeenCalled()
})

it('reports a failed package check and leaves the destination untouched', async () => {
  const f = await fixture('full')
  f.download.mockResolvedValueOnce(new Response('bad!'))
  expect(await f.start({ role: 'Robin' })).toMatchObject({ status: 'not-configured', reason: expect.stringMatching(/Kokoro.+校验/) })
  expect(existsSync(f.dir)).toBe(false)
  expect(f.assemble).not.toHaveBeenCalled()
  expect(f.windows.synthesize).not.toHaveBeenCalled()
})

it('honors installation cancellation across the remaining lines and notices a subsequent manual install', async () => {
  const f = await fixture('full')
  f.download.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('pa')) },
  })))
  const first = f.start({ role: 'Robin' })
  await vi.waitFor(async () => expect(await f.desktop.kokoroInstallation()).toMatchObject({ status: 'downloading', receivedBytes: 2 }))
  expect((await f.desktop.kokoroInstallation('cancel')).status).toBe('cancelled')
  for (const result of [await first, await f.start({ role: 'Lisa' })])
    expect(result).toMatchObject({ status: 'not-configured', reason: expect.stringContaining('安装已取消') })
  expect(f.download).toHaveBeenCalledOnce()
  expect(f.windows.synthesize).not.toHaveBeenCalled()
  expect(existsSync(f.dir)).toBe(false)
  await f.desktop.kokoroInstallation('start')
  await vi.waitFor(async () => expect((await f.desktop.kokoroInstallation()).status).toBe('ready'))
  expect(await f.start({ role: 'Lisa' })).toMatchObject({ status: 'started', job: { configuredModel: neural } })
  expect(f.download).toHaveBeenCalledTimes(2)
})

it('saves, reopens and freezes the local selection independently of other settings and validates installer IPC', async () => {
  const directory = await workspace()
  const store = () => new ExecutionSettingsStore({ directory,
    encryption: { isEncryptionAvailable: vi.fn(), encryptString: vi.fn(), decryptString: vi.fn() } })
  const service = new ExecutionSettingsDesktopService(store())
  const { roles, revision } = (await store().read()).profile
  const localSpeech = { engine: 'kokoro', role: '男2', speed: 1.15 }
  await service.operate({ type: 'save-profile', input: { expectedRevision: revision, roles, localSpeech } })
  await service.operate({ type: 'save-profile', input: { roles, nativeConcurrencyLimit: 3 } })
  const frozen = freezeSpeechSelection(await store().read())
  await service.operate({ type: 'save-profile', input: { roles, localSpeech: null } })
  expect(freezeSpeechSelection(await store().read()).local).toBeUndefined()
  expect(frozen.local).toEqual(localSpeech)
  const install = vi.spyOn(desktopSpeech, 'kokoroInstallation').mockResolvedValue({ status: 'available', receivedBytes: 0, totalBytes: 1 })
  await expect(service.operate({ type: 'kokoro-installation', action: 'start', directory })).rejects.toMatchObject({ code: 'invalid-settings-request' })
  await service.operate({ type: 'kokoro-installation', action: 'status' })
  expect(install).toHaveBeenCalledExactlyOnceWith('status')
  const f = await fixture('full', frozen.local)
  expect(await f.start({ language: 'zh-CN' })).toMatchObject({ job: { voice: 'zm_yunjian', speed: 1.15 } })
  expect(f.synthesize).toHaveBeenCalledWith({ voice: 'zm_yunjian', text: english.prompt, speed: 1.15 }, expect.any(AbortSignal))
})

// Explicit launcher or the managed pack only. Never install anything for this test.
const managed = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Guoling', 'voices', 'kokoro')
const realPack = process.env.GUOLING_KOKORO_DIR || (managed && existsSync(join(managed, 'kokoro-multi-lang-v1_0', 'model.onnx')) && managed)
it.runIf(realPack)('synthesizes two real Kokoro roles and reads their non-silent PCM and durable receipts', async () => {
  if (!realPack) throw Error('Missing pack')
  const directory = await workspace()
  const adapter = new SpeechMediaJobAdapter({ directory, kokoro: realPack })
  const media = new MediaCapabilityService([adapter])
  media.beginRun('real', { writable: true, ...adapter.localRoute(undefined, 'workspace') })
  for (const [role, voice] of [['女1', 'af_heart'], ['男1', 'am_michael']]) {
    const result = await media.start('real', { ...english, role, engine: 'local', format: 'wav' })
    if (result.status !== 'started') throw Error(result.reason)
    const resource = result.job.resources![0]
    const wav = Buffer.from((await media.readResource('real', resource.resourceId)).bytes)
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ')
    expect(wav.readUInt32LE(24)).toBe(24000)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44)
    expect(wav.subarray(44).some(sample => sample !== 0)).toBe(true)
    expect(wavDuration(wav)).toBeGreaterThan(0.3)
    expect(resource.durationSeconds).toBe(wavDuration(wav))
    expect(JSON.parse(await readFile(join(directory, resource.resourceId + '.json'), 'utf8'))).toMatchObject({ model: neural, voice })
    console.log(role, voice, wav.length, 'bytes', resource.durationSeconds, 'seconds')
  }
}, 60000)
