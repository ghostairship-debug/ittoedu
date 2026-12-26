// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { ExecutionModelImageProjection } from '../../src/main/workbench/execution/ExecutionModelImageProjection'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'

it('batches spent high resolution preview images only, retaining fresh batches, other documents and user images', async () => {
  const projector = new ExecutionModelImageProjection()
  const originals: ModelChatMessage[] = []
  const round = () => originals.push({ role: 'assistant', content: 'next' })
  const image = (doc?: string) => {
    const message: ModelChatMessage = { role: 'user', content: [{ type: 'image_url', image_url: {
      url: 'data:image/png;base64,' + 'A'.repeat(2200 * 1024), detail: 'high' } }] }
    if (doc) projector.markOverview(message, undefined, doc)
    originals.push(message)
  }
  const next = async () => {
    const result = await projector.project(originals, { runId: 'capture', originals })
    projector.boundPreviewHistory(result, 0)
    return result
  }
  image()
  round(); image('a'); image('b')
  round(); image('a')
  expect((await next()).every((m, i) => m === originals[i])).toBe(true)
  round(); image('a'); image('a')
  const limited = await next()
  for (const i of [2, 5]) {
    expect(limited[i]).not.toBe(originals[i])
    expect(limited[i]).toHaveProperty('content.0', expect.objectContaining({ type: 'text', text: expect.stringContaining('run:capture:' + i) }))
    expect(originals[i]).toHaveProperty('content.0.image_url')
  }
  for (const i of [0, 3, 7, 8]) expect(limited[i]).toBe(originals[i])
  round()
  expect((await next()).slice(0, limited.length)).toEqual(limited)
})

async function capture(width: number, height: number, detail = 'auto') {
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#fff"/><rect width="100%" height="100%" stroke="red" stroke-width="12" fill="none"/>
    <text x="36" y="84" font-size="24" fill="#092037">08.13 / 67.42</text>
    <path d="M20 120H340" stroke="black" stroke-width="2"/></svg>`)).png({ compressionLevel: 0 }).toBuffer()
  const url = 'data:image/png;base64,' + png.toString('base64')
  const message: ModelChatMessage = { role: 'user', content: [{ type: 'image_url', image_url: { url, detail } }] }
  return message
}

function represented(message: ModelChatMessage) {
  const [note, image] = message.content as Array<{ text: string; image_url: { url: string; detail: string } }>
  const bytes = Buffer.from(image.image_url.url.split(',')[1]!, 'base64')
  return { bytes, detail: image.image_url.detail, facts: JSON.parse(note.text.slice(note.text.indexOf('{'))) }
}

it('projects a measured 2x HTML capture at the CSS viewport, retaining edges, detail, stable reuse and original access', async () => {
  const projection = new ExecutionModelImageProjection(), message = await capture(780, 1688)
  const originals = [message], input = { runId: 'html', originals }
  projection.markOverview(message, { width: 390, height: 844 })
  const [frame] = await projection.project(originals, input)
  const { bytes, facts, detail } = represented(frame)
  expect(detail).toBe('auto')
  expect(facts).toMatchObject({ width: 390, height: 844, mimeType: 'image/webp', byteLength: bytes.length,
    originalRead: { source: 'history', sourceId: 'run:html:0', imageIndexes: [0] } })
  expect(facts.notice).toContain('file.read')
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width: 390, height: 844 })
  for (const [x, y] of [[0, 422], [389, 422], [195, 0], [195, 843]]) {
    const pixel = 3 * (y * info.width + x)
    expect(data[pixel]).toBeGreaterThan(240)
    expect(data[pixel + 1]).toBeLessThan(15)
  }
  const glyphs = await sharp(bytes).extract({ left: 15, top: 25, width: 135, height: 20 }).greyscale().raw().toBuffer()
  expect(Math.min(...glyphs)).toBeLessThan(100)
  expect((await projection.project(originals, input))[0]).toEqual(frame)
  expect((await projection.project(originals, { ...input, originalMessages: new Set(originals) }))[0]).toBe(message)
})

it('retains the existing sizing for mismatched, native, low, and unmarked views and bypasses explicit high detail', async () => {
  const projection = new ExecutionModelImageProjection()
  const originals = await Promise.all(['auto', 'auto', 'low', 'auto', 'high'].map(detail => capture(1440, 900, detail)))
  projection.markOverview(originals[0], { width: 720, height: 451 })
  projection.markOverview(originals[1], { width: 1440, height: 900 })
  projection.markOverview(originals[2], { width: 720, height: 450 })
  projection.markOverview(originals[3])
  projection.markOverview(originals[4], { width: 720, height: 450 })
  const result = await projection.project(originals, { runId: 'html', originals })
  for (const index of [0, 1, 3]) expect(represented(result[index]).facts).toMatchObject({ width: 1440, height: 900 })
  expect(represented(result[2])).toMatchObject({ detail: 'low', facts: { width: 768, height: 480 } })
  expect(result[4]).toBe(originals[4])
})
