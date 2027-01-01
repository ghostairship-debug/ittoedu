// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HostNodeTools, mediaKey } from '../../src/main/workbench/execution/thin/HostNodeTools'
import { CodexAppServerClient } from '../../src/main/workbench/execution/executors/CodexAppServerClient'
import { codexMusicCapability, codexSfxCapability, codexSoundCapability, synthesizeCodexAudio, synthesizeCodexSoundBatch } from '../../src/main/workbench/media/CodexSound'
import { LocalSoundMediaJobAdapter } from '../../src/main/workbench/media/LocalSoundMediaJobAdapter'
import { MediaCapabilityService } from '../../src/main/workbench/media/MediaCapabilityService'
import { SpeechMediaJobAdapter } from '../../src/main/workbench/media/SpeechMediaJobAdapter'
import { isCollapsedSpeechTake, processWavAudio, sliceWavSeconds, splitWavByTimedSegments } from '../../src/main/workbench/media/wavProcessing'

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

it('preserves quiet expressive tails relative to clip peak without keeping pure silence', () => {
  const soft = wav([[300, 0], [400, .04], [250, .005], [400, 0]])
  const trimmed = processWavAudio(soft, { trimEdges: true })
  expect(trimmed).toMatchObject({ trimmed: true, durationSeconds: .73, speechSpans: [[.04, .69]] })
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

it('slices PCM and float WAVs at exact sample boundaries and leaves invalid bytes alone', () => {
  for (const float of [false, true]) {
    const input = wav([[250, 0], [500, .2], [250, 0]], float ? 32 : 24, 2, float)
    const part = sliceWavSeconds(input, .125, .8125)
    expect(processWavAudio(part)).toMatchObject({ durationSeconds: .6875, speechSpans: [[.12, .63]] })
    expect(processWavAudio(sliceWavSeconds(input, .75, Infinity)).durationSeconds).toBe(.25)
  }
  const invalid = Buffer.from('not a recording')
  expect(sliceWavSeconds(invalid, 0, 1)).toBe(invalid)
})

it('moves both planned cuts out of speech into the 900 ms gaps without losing or mixing tones', () => {
  const input = wav([[12000, 0]])
  const frequencies = [200, 400, 600]
  for (const [i, hz] of frequencies.entries()) {
    for (let frame = 0; frame < 3.1 * 8000; frame++)
      input.writeInt16LE(Math.round(16000 * Math.sin(2 * Math.PI * hz * frame / 8000)), 44 + 2 * (2400 + i * 32000 + frame))
  }
  // Planned midpoints 3.3 and 8.4 are both 100 ms inside a tone.
  const parts = splitWavByTimedSegments(input, [{ start: .3, end: 2.85 }, { start: 3.75, end: 7.95 }, { start: 8.85, end: 11.4 }])
  expect(parts).toHaveLength(3)
  for (const [i, part] of parts.entries()) {
    const measured = processWavAudio(part, { trimEdges: true, marginMs: 0 })
    expect(measured).toMatchObject({ speechSpans: [[0, 3.1]], durationSeconds: 3.1, clippedAtEnd: false })
    const pcm = Buffer.from(measured.bytes)
    let cycles = 0
    for (let pos = 46; pos < pcm.length; pos += 2)
      if (pcm.readInt16LE(pos - 2) <= 0 && pcm.readInt16LE(pos) > 0) cycles++
    expect(cycles).toBe(frequencies[i]! * 3.1)
  }
})

const sentence = 'We walked along the river until the last light of day faded behind the hills.'
it('flags collapsed speech by voiced time only, excluding bracketed cues and very short utterances', () => {
  expect(isCollapsedSpeechTake(sentence, [[.1, .4], [3, 3.3]])).toBe(true)
  expect(isCollapsedSpeechTake(sentence, [[0, 3.5]])).toBe(false)
  expect(isCollapsedSpeechTake('[slow down and pause] Yes!', [])).toBe(false)
  expect(isCollapsedSpeechTake('大家好啊', [[0, .35]])).toBe(true)
  expect(isCollapsedSpeechTake('[轻声]大家好啊', [[0, .36]])).toBe(false)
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

type SoundRequest = {
  voice_id: string; seconds: number; caption: { description: string; language: string }
  transcript: { start: number; end: number; text: string }[]
}

function mockSpeech(render: (args: SoundRequest) => Buffer) {
  const calls: SoundRequest[] = [], files = new Map<string, Uint8Array>()
  let active = 0, peak = 0
  vi.spyOn(CodexAppServerClient.prototype, 'initialize').mockResolvedValue({})
  vi.spyOn(CodexAppServerClient.prototype, 'request').mockImplementation(async (method, params) => {
    if (method === 'account/read') return { account: { type: 'chatgpt' } }
    if (method === 'thread/start') return { thread: { id: 'test' } }
    expect(params.tool).toBe('sound.extend_audio')
    const args = params.arguments as SoundRequest
    const id = calls.push(args)
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    const link = (mimeType: string, file: Uint8Array) => {
      const url = 'https://sdmnt1.oaiusercontent.com/' + id + '/' + mimeType
      files.set(url, file)
      return { type: 'resource_link', mimeType, size: file.length, _meta: { 'openai/downloadUrl': url } }
    }
    return { content: [link('audio/wav', render(args)), link('application/octet-stream', new Uint8Array([7]))] }
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => new Response(new Uint8Array(files.get(String(url))!)))
  return { calls, peak: () => peak }
}

it('repeats a short script in one 30 s render and keeps the first complete take despite a late ending', async () => {
  const { calls } = mockSpeech(() => wav([[300, 0], [2700, .2], [100, 0], [2600, .3], [24300, 0]]))
  const [take] = await synthesizeCodexSoundBatch([{ prompt: 'Hello!', durationSeconds: 2, instructions: '青年女声，轻声' }],
    '女1', 'en-US', new AbortController().signal, '.')
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ seconds: 30, voice_id: 'voice_vc_e73ffe29789c_8093f31a0e82493a95f36691e6f4d6ef',
    caption: { language: 'English' } })
  expect(calls[0]!.caption.description).toContain('Delivery: 轻声.')
  expect(calls[0]!.caption.description).not.toMatch(/青年|女声/)
  expect(calls[0]!.transcript).toEqual(Array.from({ length: 10 }, (_, i) => ({
    start: (3 + i * 29) / 10, end: (23 + i * 29) / 10, text: '[Speaker 1] Hello!',
  })))
  const first = processWavAudio(take!.bytes)
  expect(first.speechSpans).toEqual([[.3, 3]])
  expect(first.durationSeconds).toBeGreaterThan(3)
  expect(first.durationSeconds).toBeLessThan(3.15)
})

// Four 3.5 s slots starting at .3, 4.4, 8.5 and 12.6 seconds (blockDuration = 16.5 s).
function fourLines({ transcript, seconds }: SoundRequest) {
  const pieces: [number, number][] = []
  let time = 0
  for (const [i, { start }] of transcript.entries()) {
    const onset = Math.round(start * 1000), duration = 600 + i * 200
    pieces.push([onset - time, 0], [duration, .25])
    time = onset + duration
  }
  return wav([...pieces, [Math.round(seconds * 1000) - time, 0]])
}

it('renders four timed lines once with shared delivery in caption and clean spoken transcript', async () => {
  const { calls } = mockSpeech(fourLines)
  const lines = ['你好', '[笑] 好啊', '真的', '再见'].map(prompt => ({
    prompt, instructions: 'young male voice, British accent, 低沉男声，轻快，稍停', durationSeconds: 3.5,
  }))
  const takes = await synthesizeCodexSoundBatch(lines, '男1', 'zh-CN', new AbortController().signal, '.')
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ seconds: 16.7, caption: { language: 'Chinese' }, transcript: [
    { start: .3, end: 3.8, text: '[Speaker 1] 你好' }, { start: 4.4, end: 7.9, text: '[Speaker 1] [笑] 好啊' },
    { start: 8.5, end: 12, text: '[Speaker 1] 真的' }, { start: 12.6, end: 16.1, text: '[Speaker 1] 再见' },
  ] })
  expect(calls[0]!.caption.description).toContain('Delivery: 轻快, 稍停.')
  expect(calls[0]!.caption.description).not.toMatch(/young|male|accent|British|低沉|男声/i)
  expect(takes.map(take => processWavAudio(take.bytes, { trimEdges: true }).durationSeconds)).toEqual([.68, .88, 1.08, 1.28])
})

it('records two roles concurrently, persists eight independent clips and restores interleaved input order', async () => {
  const { service, directory } = await fixture()
  const mock = mockSpeech(fourLines)
  service.beginRun('cast', { writable: true, capabilities: [codexSoundCapability] })
  const inputs = Array.from({ length: 8 }, (_, i) => ({ kind: 'speech' as const, language: 'en', durationSeconds: 3.5,
    role: i % 2 ? '男1' : '女1', prompt: i === 0 ? sentence : 'Line ' + i }))
  const results = await service.startSpeechBatch('cast', inputs)
  expect(mock.peak()).toBe(2)
  expect(mock.calls.map(call => call.transcript.map(row => row.text))).toEqual([
    ['[Speaker 1] ' + sentence, '[Speaker 1] Line 2', '[Speaker 1] Line 4', '[Speaker 1] Line 6'],
    ['[Speaker 1] Line 1', '[Speaker 1] Line 3', '[Speaker 1] Line 5', '[Speaker 1] Line 7'],
  ])
  expect(results).toHaveLength(8)
  const ids = new Set<string>()
  for (const [i, result] of results.entries()) {
    if (result.status !== 'started') throw new Error(result.reason)
    const { job } = result, resource = job.resources![0]!
    ids.add(job.jobId)
    expect(job).toMatchObject({ status: 'ready', voice: inputs[i]!.role, engine: 'codex' })
    const durationSeconds = [.68, .88, 1.08, 1.28][Math.floor(i / 2)]
    expect(resource).toMatchObject({ durationSeconds, clippedAtEnd: false })
    expect(resource.collapsedTake).toBe(i === 0 ? true : undefined)
    expect(JSON.parse(await readFile(join(directory, job.jobId + '.json'), 'utf8')).resource).toEqual(resource)
    const stored = processWavAudio((await service.readResource('cast', job.jobId)).bytes)
    expect(stored).toMatchObject({ durationSeconds, speechSpans: resource.speechSpans })
  }
  expect(ids.size).toBe(8)
})

it('starts a new block before 170 seconds and does not repeat a block of exactly 15 seconds', async () => {
  const { calls } = mockSpeech(({ seconds }) => wav([[seconds * 1000, 0]]))
  const lines = [84, 84, 14.1].map((durationSeconds, i) => ({ prompt: 'Line ' + i, durationSeconds }))
  const takes = await synthesizeCodexSoundBatch(lines, '女2', 'ja', new AbortController().signal, '.')
  expect(calls.map(call => [call.seconds, call.transcript.length, call.transcript[0]!.start])).toEqual([
    [169.5, 2, .3], [15, 1, .3],
  ])
  expect(takes).toHaveLength(3)
})

it('reserves all speak targets first and publishes the known take while blocking each uncertain path', async () => {
  const { service, directory } = await fixture()
  service.beginRun('host', { writable: true, capabilities: [codexSoundCapability] })
  const { calls } = mockSpeech(({ transcript }) => {
    if (transcript[0]!.text !== '[Speaker 1] ' + sentence) throw new Error('lost reply')
    return wav([[300, 0], [600, .3], [29100, 0]])
  })
  const priorUnknownMedia = new Set<string>()
  const tools = new HostNodeTools({ workspaceRoot: directory, documents: new DocumentHostService(join(directory, 'journals')),
    authorize: async () => {}, delivery: { save: vi.fn(), export: vi.fn() }, media: service, priorUnknownMedia,
  }, 'host', 'author', 'index.html')
  const invoke = (lines: { to: string; text: string; role: string }[]) => tools.brain.execute({
    callId: 'take', name: 'speak', input: { lines },
  }, new AbortController().signal)
  const good = { to: 'good.wav', text: sentence, role: '女1' }
  expect((await invoke([good, good])).isError).toBe(true)
  expect(calls).toHaveLength(0)
  const lost = ['a.wav', 'b.wav'].map(to => ({ to, text: 'Hello!', role: '男1' }))
  const reply = await invoke([lost[0]!, good, lost[1]!])
  expect(calls).toHaveLength(2)
  expect(JSON.parse(reply.text)).toMatchObject({ code: 'tool-outcome-unknown',
    clips: [{ path: 'good.wav', collapsedTake: true, speechSpans: [[.04, .64]], clippedAtEnd: false }] })
  expect(processWavAudio(await readFile(join(directory, good.to))).durationSeconds).toBe(.68)
  expect(tools.hasUnknownEffect).toBe(true)
  expect(priorUnknownMedia).toEqual(new Set(lost.map(({ to }) => mediaKey(directory, 'speak', to))))
  expect((await invoke(lost)).isError).toBe(true)
  expect(calls).toHaveLength(2)
})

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
