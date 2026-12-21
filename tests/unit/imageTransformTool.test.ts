// @vitest-environment node
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { compileDelivery } from '../../src/core/delivery'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { encodeImageTransformPng, transformImageAsset } from '../../src/renderer/project/imageTransform'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const original = 'files/photo.png', mimeType = 'image/png'
const source = encodeImageTransformPng({ width: 2, height: 1, data: Uint8Array.from([255, 0, 0, 128, 0, 0, 0, 255]) })
const operation = { kind: 'replace-color', sourceColor: '#ff0000' }
const input = { sourceAssetId: original, operations: [operation] }
const pixels = async (bytes: Uint8Array) => [...await sharp(bytes).raw().toBuffer()]

async function setup(bytes = source) {
  const blocks = ['selected', 'shared'].map((id, index) => ({
    id, pageId: 'start', path: original, shared: true, groupId: 'pair',
    frame: { x: 100 * index, y: 30, w: 90, h: 60, z: index }, image: { rotation: 90, opacity: .8 },
  }))
  const scope = await glxOfficeSession({
    [original]: bytes, '.guoling/canvas.json': JSON.stringify({ blocks, states: [], cameras: [] }),
    'index.html': '<h1>手改标题</h1><img src="' + original + '">',
  })
  const { host, documentId, epoch, session } = scope
  const baseRevision = session.revision
  const replace = (bytes: Uint8Array, blockId = 'selected') => operateGlx(host, {} as Electron.BrowserWindow, {
    type: 'image', documentId, epoch, baseRevision, pageId: 'start', blockId,
    change: { kind: 'replace', bytes, filename: '局部改色.png', mimeType },
  })
  return { ...scope, replace, blocks }
}

it('rejects the retained corrupt IDAT before it can alter either shared image', async () => {
  const damaged = Uint8Array.from(await readFile(new URL('../fixtures/image-validation/architecture-baseline-corrupt-idat.png', import.meta.url)))
  const scope = await setup(damaged)
  await expect(transformImageAsset(scope.bytes(original), mimeType, input)).rejects.toMatchObject({
    code: 'image-source-decode-failed', message: expect.stringContaining('IDAT'),
  })
  expect(scope.owner.read().model).toEqual(scope.initial.model)
  expect(scope.owner.read()).toMatchObject({ revision: scope.initial.revision, undoDepth: 0 })
})

it('recolors only the selected block, with one undo, redo, cold open and original pixels in the reader', async () => {
  const scope = await setup()
  const result = await transformImageAsset(scope.bytes(original), mimeType, input)
  expect(result.changed).toBe(true)
  await scope.replace(result.bytes)
  const current = scope.snapshot(), path = current.canvas.blocks[0].path
  expect(path).not.toBe(original)
  expect(current.canvas.blocks).toEqual([{ ...scope.blocks[0], path }, scope.blocks[1]])
  expect(current.files[original]).toEqual(source)
  expect(scope.owner.read().undoDepth).toBe(1)
  await scope.history('undo')
  expect(scope.owner.read().model).toEqual(scope.initial.model)
  await scope.history('redo')
  const reopened = await scope.save()
  expect(reopened.canvas).toEqual(current.canvas)
  expect(reopened.files['index.html']).toBe(current.files['index.html'])
  const expected = [34, 197, 94, 128, 0, 0, 0, 255]
  expect(await pixels(reopened.files[path] as Uint8Array)).toEqual(expected)
  const page = new JSDOM((await compileDelivery(reopened)).html)
  try {
    const embedded = (id: string) => page.window.document.querySelector<HTMLImageElement>('[data-block="' + id + '"] img')!.src
    expect(await pixels(Buffer.from(embedded('selected').split(',')[1], 'base64'))).toEqual(expected)
    expect(await pixels(Buffer.from(embedded('shared').split(',')[1], 'base64'))).toEqual(await pixels(source))
  } finally { page.window.close() }
})

it.each(['bad-source', 'wrong-target', 'empty-mask', 'asset-admission', 'stale', 'stop'] as const)(
  'leaves the current GLX model and history unchanged on %s', async reason => {
    const scope = await setup()
    const controller = new AbortController()
    const run = async () => {
      const bytes = reason === 'bad-source' ? new Uint8Array(source.length) : scope.bytes(original)
      const request = reason === 'empty-mask'
        ? { ...input, operations: [{ ...operation, mask: { width: 2, height: 1, bits: '00' } }] } : input
      const pending = transformImageAsset(bytes, mimeType, request, controller.signal)
      if (reason === 'stop') controller.abort()
      const result = await pending
      await scope.replace(reason === 'asset-admission' ? result.bytes.slice(0, 16) : result.bytes,
        reason === 'wrong-target' ? 'missing' : 'selected')
    }
    if (reason === 'stale') {
      const draft = scope.snapshot()
      draft.files['index.html'] = '<p>修改后的内容</p>'
      await scope.session.commit(draft, scope.session.revision)
    }
    const before = scope.owner.read()
    await expect(run()).rejects.toThrow({
      'bad-source': /有效 PNG/, 'wrong-target': /目标页/, 'empty-mask': /没有选中像素/,
      'asset-admission': /corrupt|header|premature|read|png|unsupported/i, stale: /工程已更新/, stop: /已停止/,
    }[reason])
    expect(scope.owner.read().model).toEqual(before.model)
    expect(scope.owner.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth })
  })
