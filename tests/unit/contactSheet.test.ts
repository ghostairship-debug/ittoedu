// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { getImageDecoder } from '../../src/main/workbench/imageDecoder'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { contactSheetFrameBudget, stitchContactSheets } from '../../src/main/workbench/execution/contactSheet'
import { HostNodeTools, type ThinHost } from '../../src/main/workbench/execution/thin'
import { wavFixture } from '../helpers/glxMediaResources'

const sharp = getImageDecoder()
const png = () => sharp({ create: { width: 480, height: 270, channels: 3, background: '#509f84' } }).png().toBuffer()

it('budgets time samples by duration and uses six for web pages', () => {
  expect([10, 30, 60, 120, 3600, undefined, 0].map(contactSheetFrameBudget)).toEqual([4, 4, 8, 11, 60, 6, 6])
})

it.each([4, 8])('balances %i frames into compact labelled JPEG sheets', async count => {
  const bytes = await png()
  const frames = Array.from({ length: count }, (_, i) => ({ label: i ? 't=' + i + 's' : '#quiz > .a&b', bytes }))
  const sheets = await stitchContactSheets(frames)
  expect(sheets).toHaveLength(count / 4)
  expect(sheets.flatMap(s => s.labels)).toEqual(frames.map(f => f.label))
  for (const sheet of sheets) {
    expect(sheet).toMatchObject({ mimeType: 'image/jpeg', width: 960, height: 596 })
    expect(sheet.bytes.byteLength).toBeLessThan(100_000)
    expect(await sharp(sheet.bytes).metadata()).toMatchObject({ format: 'jpeg', width: 960, height: 596 })
    const bar = await sharp(sheet.bytes).extract({ left: 0, top: 0, width: 480, height: 28 }).greyscale().raw().toBuffer()
    expect(bar.some(v => v > 200)).toBe(true)
    expect(bar[0]).toBeLessThan(60)
  }
})

async function fixture() {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'contact-'))
  onTestFinished(() => rm(workspaceRoot, { recursive: true, force: true, maxRetries: 4 }))
  const host: ThinHost = { workspaceRoot, documents: new DocumentHostService(join(workspaceRoot, 'journal')),
    delivery: { save: vi.fn(), export: vi.fn() }, authorize: async () => {} }
  return host
}

it('writes HTML without observing it and rejects legacy inline checks', async () => {
  const host = await fixture()
  const sample = host.samplePageFrames = vi.fn(async () => { throw new Error('unexpected observation') })
  const to = 'index.html', text = '<main>Draft</main>'
  const tools = new HostNodeTools(host, 'run', 'author', to)
  const write = tools.tools.find(t => t.name === 'write')!
  const input = { to, text, done: true }
  await expect(write.execute('old', { ...input, check: { times: [1] } })).rejects.toThrow()
  const first = await write.execute('one', input)
  expect(first.details).toMatchObject({ done: true })
  expect(first.content).toHaveLength(1)
  expect(sample).not.toHaveBeenCalled()
  expect(await readFile(join(host.workspaceRoot, to), 'utf8')).toBe(text)
})

it('selects a bounded spread of frames when the renderer knows the film length', async () => {
  const host = await fixture(), to = 'film.htm'
  const url = 'data:image/png;base64,' + (await png()).toString('base64')
  const sample = host.samplePageFrames = vi.fn<NonNullable<ThinHost['samplePageFrames']>>(async (_, times, _signal, _timing, options) => ({
    warnings: [], frames: (options?.selectTimes?.(120) ?? times).map(seconds => ({ seconds, width: 480, height: 270, url, pixelHash: 'solid' })),
  }))
  const author = new HostNodeTools(host, 'run', 'author', to)
  await author.tools.find(t => t.name === 'write')!.execute('one', { to, text: '<body>Film</body>', done: true })
  const review = new HostNodeTools(host, 'run', 'author', to, undefined, { step: { kind: 'repair' } })
  const { images: sheets } = await review.contactSheets({ action: 'create', to, mode: 'animation' }, {},
    [...author.commits.values()][0], new AbortController().signal)
  expect(sample).toHaveBeenCalledTimes(1)
  expect(sample.mock.calls[0]![4]!.fallbackViews).toBeUndefined()
  const select = sample.mock.calls[0]![4]!.selectTimes!
  expect(select(8)).toEqual([1, 3, 5, 7])
  expect(select(120)).toHaveLength(11)
  expect(select(120).at(-1)).toBeGreaterThan(110)
  expect(sheets).toHaveLength(2)
})


it('keeps speech clips ordered with timing and a batch total, and advertises the active Sound route', async () => {
  const host = await fixture(), bytes = wavFixture()
  host.media = {
    authorSoundEngine: () => 'codex', authorSpeechEngine: () => 'codex',
    start: async (_, input) => ({ status: 'started', kind: 'speech', job: { jobId: input.prompt, status: 'ready',
      resources: [{ resourceId: input.prompt, source: 'fixture', filename: 'line.wav', mimeType: 'audio/wav',
        byteLength: bytes.length, durationSeconds: 1, speechSpans: [[0.2, 0.8]], clippedAtEnd: false }] } }),
    readResource: async () => ({ bytes, mimeType: 'audio/wav', filename: 'line.wav' }),
  }
  const author = new HostNodeTools(host, 'media', 'author')
  expect(author.tools.find(t => t.name === 'sound')?.description).toContain('generate_audio')
  const reply = await author.brain.execute({ name: 'speak', callId: 'lines',
    input: { lines: ['a', 'b'].map(text => ({ text, to: text + '.wav' })) } }, new AbortController().signal)
  expect(JSON.parse(reply.text)).toMatchObject([{ path: 'a.wav', totalSpeechSeconds: 2, speechSpans: [[0.2, 0.8]] },
    { path: 'b.wav', clippedAtEnd: false }])
})
