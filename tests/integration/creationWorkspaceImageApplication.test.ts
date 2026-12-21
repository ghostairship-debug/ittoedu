// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries, saveAndInsertImage } from '../helpers/glxMediaResources'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import type { ToolResult } from '../../src/shared/workbench/tools'

const selection: ImageModelSelection = { imageModel: 'local-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }
function data<T>(result: ToolResult): T {
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  return result.data as T
}
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'creation-image-application-'))
  const bytes = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#347d68' } }).png().toBuffer()
  let providerCalls = 0
  const images = new ImageGenerationService({ directory: path.join(root, 'images'), provider: {
    generate: async (request, references) => {
      providerCalls++
      return { status: 'completed', images: [{ bytes, mimeType: 'image/png', filename: 'ready.png' }], provenance: imageProvenance(request, references) }
    },
  } })
  const documents = new DocumentHostService(path.join(root, 'documents'))
  const gateway = documents.tools
  gateway.configureHostServices({ artifacts: mediaDeliveries(documents), images: { selection: () => selection, run: images.run.bind(images), read: images.read.bind(images),
    stop: images.stop.bind(images), readResource: images.readResource.bind(images), readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) } })
  await gateway.beginRun({ runId: 'author', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  let sequence = 0
  const call = (name: string, input: unknown) => gateway.execute('author', String(++sequence), { name, input })
  const ready = data<{ job: string; resources: { resource: string; resourceId: string }[] }>(await call('image.generate', { prompt: 'Local fixture' }))
  const project = await documents.createGlx(createGlxModel({ title: 'Ready image' }))
  await gateway.attachRunDocument('author', project.documentId, true, 'select')
  return { root, bytes, images, documents, gateway, project, ready, call, providerCalls: () => providerCalls }
}

it('inserts the public workspace image twice in GLX without a second generation', async () => {
  const f = await fixture()
  try {
    const resource = f.ready.resources[0]!.resource
    const first = await saveAndInsertImage(f.documents, 'author', f.project.documentId, resource, 'image.png')
    const second = await saveAndInsertImage(f.documents, 'author', f.project.documentId, resource, 'copy.png')
    const { canvas } = modelToProjectData(second.model)
    expect(canvas.blocks).toHaveLength(2)
    expect(canvas.blocks[0]).toEqual(modelToProjectData(first.model).canvas.blocks[0])
    expect(canvas.blocks[0]!.id).not.toBe(canvas.blocks[1]!.id)
    for (const { path } of canvas.blocks) {
      const embedded = second.model.resources.assets[path]!
      expect(Buffer.from(embedded)).toEqual(f.bytes)
      expect(await sharp(embedded).metadata()).toMatchObject({ width: 32, height: 24 })
    }
    expect(f.providerCalls()).toBe(1)
  } finally {
    await f.gateway.stop('author')
    await closeTestDocuments(f.documents)
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

it('rejects foreign workspace and unfinished resources before either image application commits', async () => {
  const f = await fixture()
  try {
    await f.gateway.beginRun({ runId: 'outside', actor: 'agent', documents: [{ documentId: f.project.documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: path.join(f.root, 'outside') } })
    expect(await f.gateway.execute('outside', 'save', { name: 'file.save', input: {
      source: f.ready.resources[0]!.resource, destination: 'stolen.png',
    } })).toMatchObject({ kind: 'error', message: expect.stringContaining('工作空间') })
    await expect(fs.stat(path.join(f.root, 'outside', 'stolen.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    const controller = new AbortController(); controller.abort()
    const jobId = `image-tool:${'7'.repeat(64)}`
    await f.images.run({ jobId, runId: 'author', documentId: `workspace:${documentDigest({ root: f.root })}`,
      operation: 'generate', prompt: 'Already stopped', selection }, { signal: controller.signal })
    const reference = `${jobId}@${f.ready.resources[0].resourceId}`
    expect(await f.call('file.save', { source: reference, destination: 'stopped.png' }))
      .toMatchObject({ kind: 'error', message: expect.stringContaining('已完成任务') })
    await expect(fs.stat(path.join(f.root, 'stopped.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await f.documents.internalAPI.read(f.project.documentId)).toEqual(f.project)
    expect(f.providerCalls()).toBe(1)
  } finally {
    await f.gateway.stop('author'); await f.gateway.stop('outside')
    await closeTestDocuments(f.documents)
    await fs.rm(f.root, { recursive: true, force: true })
  }
})
