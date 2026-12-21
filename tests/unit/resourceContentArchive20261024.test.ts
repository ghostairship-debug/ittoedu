// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import { createResourceContentIndex, resourceContentSha256, resourceContentSha256Async } from '../../src/shared/resourceContent'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => selected.profile },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: selected.path }) },
}))

describe('GLX resource content and independent file paths', () => {
  it('uses the same content identity for independent byte views without equating mutable logical IDs', async () => {
    const index = createResourceContentIndex(), source = new TextEncoder().encode('_abc_').subarray(1, 4)
    expect(resourceContentSha256(source)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(await resourceContentSha256Async(source)).toBe(resourceContentSha256(source))
    expect(index.add(source)).toBe(index.add(Uint8Array.from(source)))
    expect([...index.values()]).toHaveLength(1)
    source[0] = 100
    // No persistent object-identity hash cache: a later snapshot sees changed content.
    expect(resourceContentSha256(source)).not.toBe([...index.values()][0].sha256)
  })

  it('replaces just one of two identical pictures through undo, redo and a cold-opened independent copy', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-shared-images-'))
    const original = path.join(root, '原件.glx')
    selected.path = path.join(root, '副本.glx')
    selected.profile = path.join(root, 'profile')
    const host = new DocumentHostService(path.join(root, 'live'))
    const cold = new DocumentHostService(path.join(root, 'cold'))
    try {
      const picture = async (width: number) => new Uint8Array(await sharp({
        create: { width, height: 3, channels: 4, background: '#197890' },
      }).png().toBuffer())
      const initial = await picture(2)
      const replacement = await picture(5)
      const left = '左图/picture.png', right = '右图/picture.png'
      const index = '{"title":"课堂观察"}'
      const html = `<img src="${left}"><img src="${right}">`
      const model = createGlxModel({ title: '并排比较', files: {
        'index.html': Buffer.from(html),
        'resource-index.json': Buffer.from(index),
        [left]: initial, [right]: initial,
      } })
      const { documentId, epoch } = await host.createGlx(model)
      await host.saveGlx(documentId, original)
      const owner = host.registry.get(documentId)
      const port = createGlxProjectSession(owner, { actor: 'human' })
      const history = async (type: 'undo' | 'redo') => {
        expect(await owner.execute({
          documentId, epoch, operationId: randomUUID(), actor: 'human',
          baseRevision: port.revision, mutation: { type },
        })).toMatchObject({ status: 'applied' })
      }
      const next = port.snapshot()
      next.files[left] = replacement
      await port.commit(next, port.revision)
      expect(port.snapshot().files).toMatchObject({ [left]: replacement, [right]: initial })
      await history('undo')
      expect(port.snapshot().files).toMatchObject({ [left]: initial, [right]: initial })
      await history('redo')
      expect(port.snapshot().files).toMatchObject({ [left]: replacement, [right]: initial })

      await saveIndependentCourseCopy({} as BrowserWindow, host, documentId, epoch)
      expect(owner.read()).toMatchObject({ dirty: true, binding: { path: original } })
      await closeTestDocuments(host)
      for (const [file, width] of [[original, 2], [selected.path, 5]] as const) {
        const { files } = modelToProjectData((await cold.open(file)).model)
        expect(files['index.html']).toBe(html)
        expect(files['resource-index.json']).toBe(index)
        expect(await sharp(files[left]).metadata()).toMatchObject({ format: 'png', width })
        expect(await sharp(files[right]).metadata()).toMatchObject({ format: 'png', width: 2 })
      }
    } finally {
      await closeTestDocuments(host)
      await closeTestDocuments(cold)
      await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }, 30_000)
})
