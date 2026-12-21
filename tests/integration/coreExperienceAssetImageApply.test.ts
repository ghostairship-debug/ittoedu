// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selection: ImageModelSelection = { imageModel: 'local-image-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }

it('edits a shared GLX image, updates only the chosen web reference and rejects foreign resources and stale pixels', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'core-asset-image-'))
  const host = new DocumentHostService(path.join(root, 'recovery'))
  const cold = new DocumentHostService(path.join(root, 'cold'))
  try {
    const png = async (color: string, width: number) => new Uint8Array(await sharp({ create: {
      width, height: 8, channels: 4, background: color,
    } }).png().toBuffer())
    const original = await png('#003366', 12), replacement = await png('#ee9900', 20), human = await png('#338844', 20)
    const asset = 'assets/photo.png'
    const web = (src: string) => `<img src="${src}" alt="预测照片"><img src="${asset}" alt="原图"><button>原互动</button>`
    const block = { id: 'photo', pageId: 'start', shared: true, path: asset, frame: { x: 30, y: 40, w: 400, h: 240, z: 1 } }
    const initial = await host.createGlx(createGlxModel({ title: '网页共享原图', files: {
      'index.html': Buffer.from(web(asset)), [asset]: original,
      '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
    } }))
    const { documentId, epoch } = initial
    const inputs: Uint8Array[][] = []
    const images = new ImageGenerationService({ directory: path.join(root, 'images'), provider: {
      async generate(request, refs) {
        inputs.push(refs.map(ref => ref.bytes))
        return { status: 'completed', images: [{ bytes: replacement, mimeType: 'image/png', filename: 'edited.png' }],
          provenance: imageProvenance(request, refs) }
      },
    } })
    host.tools.configureHostServices({ images: { selection: () => selection, run: images.run.bind(images),
      read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images),
      readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) } })
    for (const runId of ['author', 'foreign']) await host.tools.beginRun({ runId, actor: 'agent',
      documents: [{ documentId, writable: [{ kind: 'document' }] }], fileAccess: { permission: 'workspace', workspaceRoot: root } })
    let id = 0
    const call = (name: string, input: unknown) => host.tools.execute('author', `call-${++id}`, { name, input })
    const current = () => host.internalAPI.read(documentId)
    const observe = () => host.tools.issueTarget('author', documentId, { kind: 'course-instance', surfaceId: block.pageId, instanceId: block.id })
    const edit = (target: string, reference: string) => call('image.edit', { prompt: '调整图片配色', references: [reference],
      application: { mode: 'replace', target } })
    const history = async (type: 'undo' | 'redo') => {
      const { revision } = await current()
      expect(await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
        operationId: `asset-${type}-${++id}`, actor: 'human', mutation: { type } })).toMatchObject({ status: 'applied' })
    }
    expect(await call('file.read', { source: 'project', path: asset })).toMatchObject({ kind: 'read', data: { type: 'binary', path: asset } })
    const entry = { source: 'project', path: 'index.html' }
    const page = await call('file.read', entry)
    expect(page).toMatchObject({ kind: 'read', data: { content: web(asset), version: expect.any(String) } })
    if (page.kind !== 'read') throw new Error('Missing GLX page')
    const target = await observe()
    const foreign = await host.tools.provideImage('foreign', documentId, { bytes: human, mimeType: 'image/png', filename: 'other.png' })
    expect(await edit(target, foreign)).toMatchObject({ kind: 'error' })
    expect(inputs).toHaveLength(0)
    expect((await current()).undoDepth).toBe(0)

    // The block and both HTML nodes share a single original. Only the block is
    // authorized here. The HTML owner changes its reference in a separate edit.
    const source = await host.tools.issueTarget('author', documentId, { kind: 'course-asset', assetId: asset })
    const result = await edit(target, source)
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { status: 'ready', application: { status: 'applied' } } })
    expect(inputs).toEqual([[original]])
    const applied = await current(), project = modelToProjectData(applied.model)
    expect(applied.undoDepth).toBe(1)
    const changed = project.canvas.blocks[0]!.path
    expect(changed).not.toBe(asset)
    expect(project.canvas.blocks).toEqual([{ ...block, path: changed }])
    expect(project.files['index.html']).toBe(web(asset))
    expect((await sharp(applied.model.resources.assets[asset]).metadata()).width).toBe(12)
    const decoded = await sharp(applied.model.resources.assets[changed]).raw().toBuffer({ resolveWithObject: true })
    expect(decoded.info.width).toBe(20)
    expect(Array.from(decoded.data.subarray(0, 3))).toEqual([238, 153, 0])
    const patch = await call('file.patch', { ...entry, expectedVersion: (page.data as { version: string }).version,
      oldText: `src="${asset}" alt="预测照片"`, newText: `src="${changed}" alt="预测照片"` })
    expect(patch, JSON.stringify(patch)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    expect(modelToProjectData((await current()).model).files['index.html']).toBe(web(changed))
    await history('undo')
    expect((await current()).model).toEqual(applied.model)
    await history('undo')
    expect((await current()).model).toEqual(initial.model)
    await history('redo')
    await history('redo')
    const filename = path.join(root, 'saved.glx')
    await host.internalAPI.save(documentId, filename)
    const reopened = await cold.internalAPI.open(filename)
    expect(modelToProjectData(reopened.model).files['index.html']).toBe(web(changed))
    expect((await sharp(reopened.model.resources.assets[changed]).stats()).channels.slice(0, 3).map(channel => channel.mean)).toEqual([238, 153, 0])

    // Human work updates the bytes at the same path, keeping the block, URL and dimensions.
    const stale = await observe()
    const session = createGlxProjectSession(host.registry.get(documentId), { actor: 'human' })
    const draft = session.snapshot()
    draft.files[changed] = human
    const revision = await session.commit(draft, session.revision)
    expect(await edit(stale, source)).toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(inputs).toHaveLength(1)
    const preserved = await current()
    expect(preserved.revision).toBe(revision)
    expect((await sharp(preserved.model.resources.assets[changed]).stats()).channels.slice(0, 3).map(channel => channel.mean)).toEqual([51, 136, 68])
  } finally {
    await host.tools.stop('author'); await host.tools.stop('foreign')
    await closeTestDocuments(cold); await closeTestDocuments(host)
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unexpected fixture directory')
    await fs.rm(root, { recursive: true, force: true })
  }
})
