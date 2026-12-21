// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OpenImageService } from '../../src/main/workbench/assetSources/OpenImageService'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { GlxImageChange } from '../../src/shared/workbench/glxImageDisplay'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selection: ImageModelSelection = { imageModel: 'offline-edit', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
  accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }

it('edits a shared GLX image and its private copy from fetched and generated references without losing the group, crop or program files', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-q2-image-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  const cold = new DocumentHostService(path.join(directory, 'cold'))
  try {
    const original = { id: 'first', pageId: 'start', path: 'files/original.svg', shared: true, groupId: 'pair',
      frame: { w: 310, h: 210, x: 17, y: 129, z: 1 } }
    const neighbor = { ...original, id: 'neighbor', frame: { ...original.frame, x: 360, z: 2 }, image: { opacity: .95 } }
    const files = {
      'index.html': Buffer.from('<button id="reveal">显示原图</button><script src="main.js"></script>'),
      'main.js': Buffer.from('document.querySelector("#reveal").onclick = () => { const i = new Image(); i.src = "files/original.svg"; document.body.append(i) }'),
      'opaque.bin': Uint8Array.of(255, 0, 128),
      [original.path]: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="blue"/></svg>'),
    }
    const initial = await host.createGlx(createGlxModel({ title: '共享图片与独立副本', files: { ...files,
      '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [original, neighbor], cameras: [], states: [] })),
    } }))
    const { documentId, epoch } = initial
    const scope = () => ({ documentId, epoch, baseRevision: host.registry.get(documentId).readIdentity().revision })
    const changeImage = (change: GlxImageChange) => operateGlx(host, undefined!, {
      ...scope(), type: 'image', pageId: original.pageId, blockId: original.id, change,
    })
    const patch = { fit: 'cover' as const, rotation: 90, flipX: true, cornerRadius: 12, opacity: .7, filters: { contrast: 1.3 } }
    const crop = { left: .1, top: .2, right: .1, bottom: 0 }
    await changeImage({ kind: 'display', patch })
    await changeImage({ kind: 'crop', crop })
    // Rotate around the original center, then crop the edges in the displayed orientation.
    const first = { ...original, frame: { w: 168, h: 248, x: 88, y: 141, z: 1 },
      image: { ...patch, crop, flipY: false, filters: { brightness: 1, contrast: 1.3, saturation: 1 } } }
    const copy = { ...first, id: 'copy', path: 'files/private.svg', shared: false, frame: { ...first.frame, x: 720, z: 3 } }
    await operateGlx(host, undefined!, { ...scope(), type: 'project', operations: [
      { op: 'block.duplicate', blockId: first.id, newBlockId: copy.id, copyPath: copy.path },
      { op: 'block.move', blockId: copy.id, x: copy.frame.x, y: copy.frame.y, z: copy.frame.z },
    ] })
    const before = await host.internalAPI.read(documentId)
    expect(modelToProjectData(before.model).canvas.blocks).toEqual([first, neighbor, copy])

    // Only the external download and provider reply are local fixtures.
    const png = (color: string) => sharp({ create: { width: 160, height: 90, channels: 4, background: color } }).png().toBuffer()
    const downloaded = await png('#f0ab20'), red = await png('#ff0000'), green = await png('#00ff00')
    const url = 'https://example.com/photo.png'
    const openImages = new OpenImageService({ http: { getJson: async () => { throw new Error('Unexpected network request') },
      getBytes: async () => ({ url, contentType: 'image/png', bytes: downloaded }) },
      libraries: [['openverse', async () => ({ library: 'openverse', excluded: 0, hasMore: false, candidates: [{
        library: 'openverse', providerId: 'photo', title: '本地图样', license: { code: 'cc0', id: 'CC0 1.0', attributionRequired: false },
        sourceName: '测试图库', pageUrl: 'https://example.com/photo', fileUrl: url,
      }] })]] })
    const references: Buffer[][] = []
    const images = new ImageGenerationService({ directory: path.join(directory, 'images'), provider: {
      async generate(request, refs) {
        references.push(refs.map(ref => Buffer.from(ref.bytes)))
        return { status: 'completed', images: [{ filename: 'result.png', mimeType: 'image/png', bytes: references.length === 1 ? red : green }],
          provenance: imageProvenance(request, refs) }
      },
    } })
    host.tools.configureHostServices({ openImages, beginRun: async grant => { openImages.beginRun(grant.runId) },
      stopRun: id => { openImages.stopRun(id) }, images: { selection: () => selection, run: images.run.bind(images),
        read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images),
        registerWorkspaceResource: images.registerWorkspaceResource.bind(images), readWorkspaceResource: images.readWorkspaceResource.bind(images) } })
    const runId = 'images'
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { workspaceRoot: directory, permission: 'workspace' } })
    let serial = 0
    const call = async <T>(name: string, input: unknown) => {
      const result = await host.tools.execute(runId, `image-call-${++serial}`, { name, input })
      if (result.kind !== 'read') throw new Error(JSON.stringify(result))
      return result.data as T
    }
    const search = await call<{ candidates: { image: string }[] }>('image.search', { query: '本地图样', limit: 1 })
    const fetched = await call<{ resource: string }>('image.fetch', { image: search.candidates[0]!.image })
    expect(fetched).toMatchObject({ status: 'ready', resource: expect.stringMatching(/^workspace-image:/),
      source: { kind: 'open-library', title: '本地图样', license: { id: 'CC0 1.0' }, url: 'https://example.com/photo' } })
    expect((await host.internalAPI.read(documentId)).revision).toBe(before.revision)
    const replace = async (instanceId: string, reference: string, prompt: string) => {
      const target = await host.tools.issueTarget(runId, documentId, { kind: 'course-instance', surfaceId: first.pageId, instanceId })
      const edited = await call<{ resources: { resource: string }[] }>('image.edit', {
        prompt, references: [reference], application: { mode: 'replace', target },
      })
      expect(edited).toMatchObject({ status: 'ready', application: { status: 'applied' } })
      return edited.resources[0]!.resource
    }
    const generated = await replace(first.id, fetched.resource, '改成红色')
    const intermediate = modelToProjectData((await host.internalAPI.read(documentId)).model)
    const firstPath = intermediate.canvas.blocks[0]!.path
    expect(firstPath).not.toBe(first.path)
    expect(intermediate.canvas.blocks).toEqual([{ ...first, path: firstPath }, neighbor, copy])
    await replace(copy.id, generated, '副本改成绿色')
    expect(references).toEqual([[downloaded], [red]])
    const current = await host.internalAPI.read(documentId)
    expect(current.undoDepth).toBe(before.undoDepth + 2)
    const filename = path.join(directory, 'shared-image.glx')
    await host.internalAPI.save(documentId, filename)
    const reopened = await cold.internalAPI.open(filename)
    const { canvas } = modelToProjectData(reopened.model)
    const copyPath = canvas.blocks[2]!.path
    expect(copyPath).not.toBe(copy.path)
    expect(canvas.blocks).toEqual([{ ...first, path: firstPath }, neighbor, { ...copy, path: copyPath }])
    const { assets } = reopened.model.resources
    expect(Buffer.from(assets[firstPath]!)).toEqual(red)
    expect(Buffer.from(assets[copyPath]!)).toEqual(green)
    for (const [name, bytes] of Object.entries(files)) expect(assets[name]).toEqual(new Uint8Array(bytes))
    expect(assets[copy.path]).toEqual(assets[original.path])
  } finally {
    await host.tools.stop('images')
    await closeTestDocuments(cold); await closeTestDocuments(host)
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unexpected fixture directory')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
