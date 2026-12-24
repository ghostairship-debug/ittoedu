// @vitest-environment node
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { ExecutionModelImageProjection } from '../../src/main/workbench/execution/ExecutionModelImageProjection'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'

it('shrinks only the model working view with exact derived metadata and a read address for the retained original', async () => {
  const png = await sharp({ create: { width: 3072, height: 1536, channels: 4, background: '#fcfdf8' } })
    .composite([{ input: Buffer.from('<svg width="3072" height="1536"><path d="M0 0L3072 1536M0 1536L3072 0" stroke="#19433d" stroke-width="2"/></svg>') }])
    .png({ compressionLevel: 0 }).toBuffer()
  const originalUrl = `data:image/png;base64,${png.toString('base64')}`
  const capture = { role: 'user', content: [{ type: 'text', text: 'Captured source' },
    { type: 'image_url', image_url: { url: originalUrl } }] } as ModelChatMessage
  const originals: ModelChatMessage[] = [{ role: 'user', content: 'Create an editable result' }, capture]
  const before = JSON.stringify(originals), projection = new ExecutionModelImageProjection()
  const result = await projection.project(originals, { runId: 'fixture-run', originals })
  expect(result[0]).toBe(originals[0])
  expect(result[1]).not.toBe(capture)
  expect(JSON.stringify(originals)).toBe(before)
  const parts = result[1]!.content as Array<{ type: string; text?: string; image_url?: { url: string } }>
  const note = parts.find(part => part.text?.startsWith('模型观察图的表示信息'))!.text!
  const facts = JSON.parse(note.slice(note.indexOf('{')))
  const derivedUrl = parts.find(part => part.type === 'image_url')!.image_url!.url
  const derived = Buffer.from(derivedUrl.slice(derivedUrl.indexOf(',') + 1), 'base64')
  const metadata = await sharp(derived).metadata()
  expect(facts).toMatchObject({ width: metadata.width, height: metadata.height, mimeType: 'image/png', byteLength: derived.byteLength,
    original: { mimeType: 'image/png', width: 3072, height: 1536, byteLength: png.byteLength },
    originalRead: { sourceId: 'run:fixture-run:1', imageIndexes: [0] } })
  expect(facts.resourceId).toBe(`model-image:${createHash('sha256').update(derived).digest('hex')}`)
  expect(metadata.width).toBe(2048); expect(metadata.height).toBe(1024)
  expect(derived.byteLength).toBeLessThan(png.byteLength)
  expect(await projection.project(originals, { runId: 'fixture-run', originals })).toEqual(result)
  const low = { ...capture, content: [{ type: 'image_url', image_url: { url: originalUrl, detail: 'low' } }] } as ModelChatMessage
  const [preview] = await projection.project([low], { runId: 'fixture-run', originals: [low] })
  const payload = preview!.content as Array<{ text?: string; image_url?: { url: string } }>
  const thumbnail = await sharp(Buffer.from(payload[1]!.image_url!.url.split(',')[1]!, 'base64')).metadata()
  expect(thumbnail).toMatchObject({ width: 768, height: 384 })
  expect(payload[0]!.text).toContain('run:fixture-run:0')
  // A requested original round uses the captured bytes, not the cached derivative.
  const explicit = { ...capture, content: [{ type: 'image_url', image_url: { url: originalUrl, detail: 'high' } }] } as ModelChatMessage
  expect((await projection.project([explicit], { runId: 'fixture-run', originals }))[0]).toBe(explicit)
  expect((await projection.project([capture], { runId: 'fixture-run', originals, originalMessages: new Set([capture]) }))[0]).toBe(capture)
  expect(JSON.stringify(originals)).toBe(before)
})

it('retains an animated source instead of flattening its frame semantics', async () => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
  const message = { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/gif;base64,${gif.toString('base64')}` } }] } as ModelChatMessage
  expect((await new ExecutionModelImageProjection().project([message], { runId: 'fixture', originals: [message] }))[0]).toBe(message)
})

it('keeps compact originals byte-for-byte when derived metadata would make the request larger', async () => {
  const bytes = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#347d68' } }).png().toBuffer()
  const message = { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${bytes.toString('base64')}` } }] } as ModelChatMessage
  const before = JSON.stringify(message)
  const result = await new ExecutionModelImageProjection().project([message], { runId: 'fixture', originals: [message] })
  expect(result[0]).toBe(message)
  expect(JSON.stringify(result[0])).toBe(before)
})

it('compresses a large same-size carrier only when the entire represented request becomes smaller', async () => {
  const bytes = await sharp({ create: { width: 1024, height: 768, channels: 4, background: '#347d68' } })
    .png({ compressionLevel: 0 }).toBuffer()
  const message = { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${bytes.toString('base64')}` } }] } as ModelChatMessage
  const before = JSON.stringify(message)
  const result = await new ExecutionModelImageProjection().project([message], { runId: 'fixture', originals: [message] })
  expect(result[0]).not.toBe(message)
  expect(Buffer.byteLength(JSON.stringify(result[0]))).toBeLessThan(Buffer.byteLength(before))
  const parts = result[0]!.content as Array<{ type: string; image_url?: { url: string } }>
  const url = parts.find(part => part.type === 'image_url')!.image_url!.url
  const metadata = await sharp(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')).metadata()
  expect(metadata).toMatchObject({ width: 1024, height: 768, format: 'png' })
  expect(JSON.stringify(message)).toBe(before)
})

it('retains original bytes after an optimization failure and does not swallow cancellation', async () => {
  const message = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }] } as ModelChatMessage
  const originals = [message], failure = new Error('Fixture decoder unavailable'), onFailure = vi.fn()
  const prepare = vi.fn(async () => { throw failure })
  const projection = new ExecutionModelImageProjection({ prepare, onFailure })
  expect((await projection.project(originals, { runId: 'fixture', originals }))[0]).toBe(message)
  expect((await projection.project(originals, { runId: 'fixture', originals }))[0]).toBe(message)
  expect(onFailure).toHaveBeenCalledExactlyOnceWith(failure)
  expect(prepare).toHaveBeenCalledOnce()
  const controller = new AbortController(), cancelled = new ExecutionModelImageProjection({ prepare: async () => {
    controller.abort(new Error('Fixture stop')); throw new Error('Decoder interrupted')
  }, onFailure })
  await expect(cancelled.project(originals, { runId: 'fixture', originals, signal: controller.signal })).rejects.toThrow('Fixture stop')
  expect(onFailure).toHaveBeenCalledOnce()
})

it('uses one stable overview at the captured viewport, with explicit access to the unmodified PNG', async () => {
  const png = await sharp(Buffer.from('<svg width="1280" height="720"><defs><linearGradient id="sky" x2="1" y2="1">'
    + '<stop stop-color="#103161"/><stop offset="1" stop-color="#afd0ee"/></linearGradient></defs>'
    + '<rect width="100%" height="100%" fill="url(#sky)"/><text x="50" y="90" fill="white" font-size="16">Open at 18:30</text></svg>')).png().toBuffer()
  const original = 'data:image/png;base64,' + png.toString('base64')
  const capture: ModelChatMessage = { role: 'user', content: [{ type: 'image_url', image_url: { url: original, detail: 'auto' } }] }
  const projection = new ExecutionModelImageProjection()
  projection.markOverview(capture)
  const originals = [capture]
  const [frame] = await projection.project(originals, { runId: 'preview', originals })
  const [note, image] = frame.content as Array<{ text: string; image_url: { url: string } }>
  expect(note.text).toContain('run:preview:0')
  expect(note.text).toContain('有损')
  expect(await sharp(Buffer.from(image.image_url.url.split(',')[1], 'base64')).metadata())
    .toMatchObject({ format: 'webp', width: 1280, height: 720 })
  expect(JSON.stringify(frame).length).toBeLessThan(JSON.stringify(capture).length)
  originals.push({ role: 'assistant', content: 'changed viewport' })
  expect((await projection.project(originals, { runId: 'preview', originals }))[0]).toEqual(frame)
  expect(JSON.stringify(capture)).toContain(original)
})

it('references only a matching overview still in the submitted window and keeps each original addressable', async () => {
  const png = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#184659' } })
    .png({ compressionLevel: 0 }).toBuffer()
  const url = 'data:image/png;base64,' + png.toString('base64')
  const projection = new ExecutionModelImageProjection()
  const viewport = { width: 320, height: 180 }
  const capture = (text: string, size = viewport, detail = 'auto'): ModelChatMessage => {
    const message: ModelChatMessage = { role: 'user', content: [{ type: 'text', text },
      { type: 'image_url', image_url: { url, detail } }] }
    projection.markOverview(message, size)
    return message
  }
  const originals = [capture('first'), capture('new handles'), capture('larger', { width: 480, height: 270 }),
    capture('requested original', viewport, 'high')]
  const raw = structuredClone(originals)
  const input = { runId: 'preview', originals }
  const first = await projection.project(originals.slice(0, 1), input)
  const pair = await projection.project(originals.slice(0, 2), input)
  expect(pair.slice(0, 1)).toEqual(first)
  expect(pair[1].content).toEqual([{ type: 'text', text: 'new handles' },
    { type: 'text', text: expect.stringContaining('run:preview:0') }])
  const reference = (pair[1].content as Array<{ text: string }>)[1].text
  expect(reference).toContain('run:preview:1')
  expect(reference).toContain('"imageIndexes":[0]')

  const all = await projection.project(originals, input)
  expect(all.slice(0, 2)).toEqual(pair)
  const sizeOf = async (frame: ModelChatMessage) => {
    const parts = frame.content as Array<{ image_url?: { url: string } }>
    const image = parts.find(part => part.image_url)!.image_url!
    return sharp(Buffer.from(image.url.split(',')[1], 'base64')).metadata()
  }
  expect(await sizeOf(all[0])).toMatchObject(viewport)
  expect(await sizeOf(all[2])).toMatchObject({ width: 480, height: 270 })
  expect(all[3]).toEqual(raw[3])

  // Both a sliced tail and a replaced prefix lose the frame behind the reference.
  const [restored] = await projection.project(originals.slice(1), input)
  expect(await sizeOf(restored)).toMatchObject(viewport)
  expect(JSON.stringify(restored)).toContain('run:preview:1')
  expect((await projection.project(originals, { ...input, reuseFrom: 1 }))[1]).toEqual(restored)
  expect(originals).toEqual(raw)

  // A check may return the same pixels as an earlier high-detail observation.
  // Only its automatic image is redundant. New handles and explicit reads stay.
  const checked = capture('after check')
  const followUp = [originals[3], checked, capture('inspect again', viewport, 'high')]
  const request = { runId: 'detail', originals: followUp }
  const firstDetail = await projection.project(followUp.slice(0, 1), request)
  const next = await projection.project(followUp, request)
  expect(next[0]).toBe(firstDetail[0])
  expect(next[0]).toBe(followUp[0])
  expect(next[1].content).toEqual([{ type: 'text', text: 'after check' },
    { type: 'text', text: expect.stringMatching(/run:detail:0.*run:detail:1/) }])
  expect(next[2]).toBe(followUp[2])
  expect(await sizeOf((await projection.project(followUp, { ...request, reuseFrom: 1 }))[1])).toMatchObject(viewport)
  expect(await projection.project(followUp, request)).toEqual(next)
})
