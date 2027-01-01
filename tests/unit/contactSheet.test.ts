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
  expect([10, 30, 60, 120, undefined, 0].map(contactSheetFrameBudget)).toEqual([4, 4, 8, 12, 6, 6])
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

it('checks the committed HTML once, deduplicates and budgets times, then accepts a final patch', async () => {
  const host = await fixture()
  const url = 'data:image/png;base64,' + (await png()).toString('base64')
  const sample = host.samplePageFrames = vi.fn<NonNullable<ThinHost['samplePageFrames']>>(async (_, times) => ({
    warnings: [], frames: times.map(seconds => ({ seconds, width: 480, height: 270, url, pixelHash: 'solid' })),
  }))
  const to = 'index.html', text = '<main>Draft</main>'
  const tools = new HostNodeTools(host, 'run', 'author', to)
  const write = tools.tools.find(t => t.name === 'write')!
  const input = { to, text, done: true, check: { times: [6, 1, 1, 5, 2, 3], duration: 30 } }
  const first = await write.execute('one', input)
  expect(sample).toHaveBeenCalledWith(expect.objectContaining({ model: expect.objectContaining({ source: text }) }),
    [1, 2, 3, 5], expect.anything(), undefined, expect.objectContaining({ width: 640, height: 360 }))
  expect(first.details).toMatchObject({ done: false })
  expect(first.content[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' })
  expect((await write.execute('two', input)).details).toMatchObject({ done: true })
  expect(sample).toHaveBeenCalledTimes(1)
  const patched = await tools.tools.find(t => t.name === 'patch')!.execute('fix',
    { to, changes: [{ old: 'Draft', text: 'Final' }], done: true })
  expect(patched.details).toMatchObject({ done: true, modified: true })
})

it('requests views at zero without a duration and keeps the write when capture fails', async () => {
  const host = await fixture()
  const sample = host.samplePageFrames = vi.fn(async () => { throw new Error('renderer unavailable') })
  const to = 'web.htm', text = '<main>Saved</main>'
  const write = new HostNodeTools(host, 'web', 'author', to).tools.find(t => t.name === 'write')!
  const reply = await write.execute('web', { to, text, check: { views: ['top', 'top', '50%', '#quiz'] }, done: true })
  expect(sample).toHaveBeenCalledWith(expect.anything(), [0], expect.anything(), undefined,
    expect.objectContaining({ views: ['top', '50%', '#quiz'], width: 1280, height: 720 }))
  expect(reply.details).toMatchObject({ done: true })
  expect(reply.content[0]).toMatchObject({ text: expect.stringContaining('"visualCheckError":"renderer unavailable"') })
  expect(await readFile(join(host.workspaceRoot, to), 'utf8')).toBe(text)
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
