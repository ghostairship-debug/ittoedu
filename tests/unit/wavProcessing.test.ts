// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { CodexAppServerClient } from '../../src/main/workbench/execution/executors/CodexAppServerClient'
import { codexMusicCapability, codexSfxCapability, codexSoundCapability, synthesizeCodexAudio } from '../../src/main/workbench/media/CodexSound'
import { LocalSoundMediaJobAdapter } from '../../src/main/workbench/media/LocalSoundMediaJobAdapter'
import { MediaCapabilityService } from '../../src/main/workbench/media/MediaCapabilityService'
import { SpeechMediaJobAdapter } from '../../src/main/workbench/media/SpeechMediaJobAdapter'
import { processWavAudio } from '../../src/main/workbench/media/wavProcessing'

// Segments are [milliseconds, full-scale amplitude]. Stereo channels have opposite phase.
function wav(segments: [number, number][], bits = 16, channels = 1, float = false) {
  const rate = 8000, stride = channels * bits / 8
  const size = segments.reduce((total, [ms]) => total + ms * 8 * stride, 0)
  const bytes = Buffer.alloc(44 + size)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(float ? 3 : 1, 20)
  bytes.writeUInt16LE(channels, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * stride, 28)
  bytes.writeUInt16LE(stride, 32)
  bytes.writeUInt16LE(bits, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(size, 40)
  let offset = 44
  for (const [ms, amplitude] of segments) {
    for (let i = 0; i < ms * 8 * channels; i++) {
      const sample = i % 2 ? -amplitude : amplitude
      if (float) bytes.writeFloatLE(sample, offset)
      else bytes.writeIntLE(Math.round(sample * 2 ** (bits - 1)), offset, bits / 8)
      offset += bits / 8
    }
  }
  return bytes
}

it('trims 1.5s and 0.6s of silence to 40ms margins and merges only pauses under 180ms', () => {
  const input = wav([[1500, 0], [200, .3], [170, 0], [100, .3], [180, 0], [200, .3], [600, 0]])
  const result = processWavAudio(input, { trimEdges: true })
  expect(result).toMatchObject({ trimmed: true, durationSeconds: .93, clippedAtEnd: false,
    speechSpans: [[.04, .51], [.69, .89]] })
  const out = Buffer.from(result.bytes)
  expect(out.readUInt32LE(4)).toBe(out.length - 8)
  expect(out.readUInt32LE(40)).toBe(930 * 16)
  expect(out.readInt16LE(44 + 40 * 16 - 2)).toBe(0)
  expect(out.readInt16LE(44 + 40 * 16)).toBeGreaterThan(0)
  expect(processWavAudio(out).speechSpans).toEqual(result.speechSpans)
})

it.each([[24, false], [32, false], [32, true]] as const)('reads stereo %i-bit (float %s) and measures the original last 50ms', (bits, float) => {
  const input = wav([[200, 0], [100, .25]], bits, 2, float)
  const result = processWavAudio(input, { trimEdges: true, marginMs: 0 })
  expect(result).toMatchObject({ durationSeconds: .1, clippedAtEnd: true, speechSpans: [[0, .1]] })
  expect(processWavAudio(result.bytes)).toMatchObject({ durationSeconds: .1, clippedAtEnd: true })
  const natural = wav([[100, .25], [50, 0]], bits, 2, float)
  expect(processWavAudio(natural, { trimEdges: true, marginMs: 0 }).clippedAtEnd).toBe(false)
})

it('keeps silence, unsupported codecs and incomplete RIFF chunks untouched', () => {
  const silence = wav([[500, 0]])
  const compressed = wav([[100, .2]])
  compressed.writeUInt16LE(6, 20)
  for (const bytes of [silence, compressed, silence.subarray(0, 7), silence.subarray(0, -1)]) {
    const result = processWavAudio(bytes, { trimEdges: true })
    expect(result.bytes).toBe(bytes)
    expect(result).toMatchObject({ trimmed: false, speechSpans: [], clippedAtEnd: false })
  }
})

it('preserves music fades and the full SFX tail, trimming only a lead over 120ms', () => {
  const input = wav([[300, 0], [100, .2], [400, .002]])
  const options = { leadingOnly: true, minLeadingTrimMs: 120, marginMs: 25 }
  const sfx = processWavAudio(input, options)
  expect(sfx.durationSeconds).toBe(.525)
  expect(Buffer.from(sfx.bytes).readInt16LE(sfx.bytes.length - 2)).not.toBe(0)
  const short = wav([[120, 0], [100, .3]])
  expect(processWavAudio(short, options).bytes).toBe(short)
  const music = processWavAudio(input)
  expect(music.bytes).toBe(input)
  expect(music).toMatchObject({ durationSeconds: .8, trimmed: false, speechSpans: [[.3, .4]] })
})

afterEach(() => vi.restoreAllMocks())

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'wav-test-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const service = new MediaCapabilityService([new LocalSoundMediaJobAdapter('music', directory),
    new LocalSoundMediaJobAdapter('sfx', directory), new SpeechMediaJobAdapter({ directory })])
  return { service, directory }
}

function mockSound() {
  vi.spyOn(CodexAppServerClient.prototype, 'initialize').mockResolvedValue({})
  return vi.spyOn(CodexAppServerClient.prototype, 'request')
    .mockResolvedValueOnce({ account: { type: 'chatgpt' } })
    .mockResolvedValueOnce({ thread: { id: 'sound' } })
    .mockRejectedValue(new Error('lost reply'))
}

it('keeps explicit offline music and unregistered SFX local when Codex music is available', async () => {
  const { service } = await fixture()
  const init = vi.spyOn(CodexAppServerClient.prototype, 'initialize').mockRejectedValue(new Error('unexpected Sound'))
  service.beginRun('offline', { writable: true })
  service.beginRun('online', { writable: true, capabilities: [codexMusicCapability] })
  expect(service.authorSoundEngine('offline')).toBe('local')
  expect(service.authorSoundEngine('online')).toBe('codex')
  expect(service.supportsLocalSound('online')).toBe(true)
  expect((await service.discover('online')).filter(row => row.kind === 'music')).toMatchObject([
    { engine: 'codex', route: 'codex-sound' }, { engine: 'local', route: 'local-synthesis' },
  ])
  const music = { kind: 'music' as const, prompt: 'calm', durationSeconds: .25 }
  expect(await service.start('offline', { ...music, engine: 'codex' })).toMatchObject({ status: 'not-configured' })
  expect(await service.start('online', { ...music, engine: 'local' })).toMatchObject({
    status: 'started', job: { engine: 'local', cue: 'calm', resources: [{ durationSeconds: .25 }] },
  })
  expect(await service.start('online', { kind: 'sfx', prompt: 'click' })).toMatchObject({ job: { engine: 'local' } })
  for (const extra of [{ voice: 'v' }, { role: 'r' }, { language: 'en' }, { speed: 1 }, { instructions: 'soft' },
    { format: 'mp3' as const }, { engine: 'remote' as const }])
    expect(await service.start('online', { ...music, ...extra })).toMatchObject({ status: 'rejected' })
  expect(init).not.toHaveBeenCalled()
})

it.each(['music', 'sfx', 'speech'] as const)('persists %s with timing from the downloaded WAV after polling', async kind => {
  const { service, directory } = await fixture()
  service.beginRun('run', { writable: true, capabilities: [codexMusicCapability, codexSfxCapability, codexSoundCapability] })
  const input = wav([[300, 0], [100, .2], [400, 0]])
  const link = (mimeType: string, size: number) => ({ type: 'resource_link', mimeType, size,
    _meta: { 'openai/downloadUrl': 'https://sdmnt1.oaiusercontent.com/' + mimeType } })
  const rpc = mockSound().mockResolvedValueOnce({ structuredContent: { task_id: 't', status: 'pending', poll_after_seconds: .001 } })
    .mockResolvedValueOnce({ content: [link('audio/wav', input.length), ...(kind === 'music' ? [] : [link('application/octet-stream', 1)])] })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url =>
    new Response(String(url).endsWith('wav') ? new Uint8Array(input) : new Uint8Array([7])))
  const result = await service.start('run', { kind, prompt: 'sample', engine: kind === 'sfx' ? 'codex' : undefined })
  if (result.status !== 'started') throw new Error(result.reason)
  if (kind !== 'speech') expect(rpc.mock.calls[2]![1]).toMatchObject({ server: 'codex_apps', tool: 'sound.generate_audio',
    arguments: { seconds: kind === 'music' ? 15 : 3, caption: { description: 'sample' } } })
  expect(rpc.mock.calls[3]![1]).toMatchObject({ tool: 'sound.get_audio_result', arguments: { task_id: 't' } })
  const durationSeconds = kind === 'music' ? .8 : kind === 'sfx' ? .525 : .18
  expect(result.job).toMatchObject({ engine: 'codex', resources: [{ durationSeconds }] })
  const id = result.job.jobId
  const stored = await service.readResource('run', id)
  expect(processWavAudio(stored.bytes).durationSeconds).toBe(durationSeconds)
  const receipt = JSON.parse(await readFile(join(directory, id + '.json'), 'utf8'))
  expect(receipt.resource).toEqual(result.job.resources![0])
  if (kind === 'speech') expect(receipt.resource).toMatchObject({ speechSpans: [[.04, .14]], clippedAtEnd: false })
  if (kind !== 'music') expect(await readFile(join(directory, id + '.dat'))).toEqual(Buffer.from([7]))
})

it('distinguishes invalid duration, rejection and a lost reply without resubmitting', async () => {
  const input = { kind: 'sfx' as const, prompt: 'click' }
  const send = (durationSeconds: number) => synthesizeCodexAudio({ ...input, durationSeconds }, new AbortController().signal, '.')
  const rpc = mockSound().mockResolvedValueOnce({ isError: true })
  await expect(send(181)).rejects.toMatchObject({ outcome: 'not-sent' })
  expect(rpc).not.toHaveBeenCalled()
  await expect(send(.46)).rejects.toMatchObject({ outcome: 'rejected' })
  expect(rpc.mock.calls[2]![1].arguments).toEqual({ seconds: .5, caption: { description: 'click' } })
  rpc.mockResolvedValueOnce({ account: { type: 'chatgpt' } }).mockResolvedValueOnce({ thread: { id: 'sound' } })
  await expect(send(3)).rejects.toMatchObject({ outcome: 'unknown' })
  expect(rpc.mock.calls.filter(([method]) => method === 'mcpServer/tool/call')).toHaveLength(2)
})
