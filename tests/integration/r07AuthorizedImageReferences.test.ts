// @vitest-environment node
import { createServer, type Server } from 'node:http'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries, saveAndInsertImage } from '../helpers/glxMediaResources'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ChatGPTImageProvider } from '../../src/main/workbench/images/ChatGPTImageProvider'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import type { ToolResult } from '../../src/shared/workbench/tools'

const roots: string[] = [], servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections(); server.close(() => resolve())
  })))
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root)
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)
      || !path.basename(resolved).startsWith('r07-image-references-')) throw new Error('Unexpected test root')
    await fs.rm(resolved, { recursive: true, force: true })
  }
})
const selection: ImageModelSelection = { imageModel: 'local-reference-model', connection: {
  id: 'reference-connection', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'reference-account',
  auth: { kind: 'oauth', credentialRef: 'local-reference' }, billing: { kind: 'subscription' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }
const read = (result: ToolResult): any => {
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  return result.data
}

it('sends an authorized course image and material as independent references, then saves the new scene without changing its source', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r07-image-references-')); roots.push(root)
  const raster = (background: string) => sharp({ create: { width: 32, height: 24, channels: 4, background } }).png().toBuffer()
  const character = await raster('#2458a0'), setting = await raster('#a0b824'), nextScene = await raster('#bd3e50')
  const bodies: Array<{ images: Array<{ image_url: string }>; model: string }> = []
  const server = createServer((request, response) => { void (async () => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    expect(request.url).toBe('/backend-api/codex/images/edits')
    bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ created: 123, data: [{ b64_json: nextScene.toString('base64') }],
      size: '32x24', output_format: 'png' }))
  })().catch(() => response.destroy()) })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('server')
  const transport: typeof fetch = (url, init) => fetch('http://127.0.0.1:' + address.port + new URL(String(url)).pathname, init)

  const host = new DocumentHostService(path.join(root, 'documents'))
  const frame = { x: 70, y: 60, w: 120, h: 90, z: 1 }
  const block = { id: 'character', pageId: 'start', path: 'character.png', frame, shared: true }
  const initial = await host.createGlx(createGlxModel({ title: 'Character and scene references', files: {
    'character.png': character, '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
  } }))
  let materialReads = 0
  const images = new ImageGenerationService({ directory: path.join(root, 'images'),
    provider: new ChatGPTImageProvider({ fetch: transport,
      credentialResolver: async () => ({ accessToken: 'local-test-token', accountId: selection.connection.accountId }) }),
    resolveReference: async () => { throw new Error('Admitted references must not be resolved a second time') } })
  host.tools.configureHostServices({
    artifacts: mediaDeliveries(host), jobs: new HostJobService({ images }),
    images: { selection: () => selection, run: images.start.bind(images), read: images.read.bind(images), stop: images.stop.bind(images),
      readResource: images.readResource.bind(images), readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) },
    materials: { admit: async () => undefined, read: async () => { throw new Error('Text extraction not used') },
      readResource: async ({ runId, resourceId }) => {
        if (runId !== 'story' || resourceId !== 'material:scene') throw new Error('Material not authorized')
        materialReads++; return { bytes: setting, mimeType: 'image/png' }
      } },
  })
  await host.tools.beginRun({ runId: 'story', actor: 'agent',
    documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const reference = await host.tools.issueTarget('story', initial.documentId,
    { kind: 'course-instance', surfaceId: block.pageId, instanceId: 'character' })
  await host.tools.beginRun({ runId: 'outside', actor: 'agent', documents: [],
    fileAccess: { permission: 'workspace', workspaceRoot: path.join(root, 'other') } })
  expect(await host.tools.execute('outside', 'unauthorized-reference', {
    name: 'image.edit', input: { prompt: 'Must not send', references: [reference] },
  })).toMatchObject({ kind: 'error' })
  expect(bodies).toHaveLength(0)

  const pending = read(await host.tools.execute('story', 'next-scene', {
    name: 'image.edit', input: { prompt: 'Use the stable character and scene references for a new action',
      references: [reference, 'material:scene'] },
  }))
  const stored = await images.wait('story', pending.job, 5000)
  expect(stored.provenance?.references).toMatchObject([{ referenceId: reference }, { referenceId: 'material:scene' }])
  const result = read(await host.tools.execute('story', 'read-next-scene', { name: 'file.read', input: { source: 'jobs', job: pending.job } }))
  expect(result).toMatchObject({ status: 'ready', terminal: true, snapshot: { documentId: expect.stringMatching(/^workspace:/) } })
  const ready = result.snapshot
  expect(bodies).toEqual([{ model: selection.imageModel, prompt: 'Use the stable character and scene references for a new action',
    images: [{ image_url: 'data:image/png;base64,' + character.toString('base64') },
      { image_url: 'data:image/png;base64,' + setting.toString('base64') }] }])
  expect(materialReads).toBe(1)
  expect((await host.internalAPI.read(initial.documentId)).model).toEqual(initial.model)

  const applied = await saveAndInsertImage(host, 'story', initial.documentId, ready.resources[0].resource, 'next-scene.png')
  const { canvas } = modelToProjectData(applied.model)
  expect(canvas.blocks).toHaveLength(2)
  expect(canvas.blocks.find(item => item.id === block.id)).toEqual(block)
  expect(Buffer.from(applied.model.resources.assets[block.path]!)).toEqual(character)
  const inserted = canvas.blocks.find(item => item.id !== block.id)!
  expect(Buffer.from(applied.model.resources.assets[inserted.path]!)).toEqual(nextScene)
  const filename = path.join(root, 'saved.glx')
  await host.internalAPI.save(initial.documentId, filename)
  await fs.unlink(path.join(root, 'next-scene.png'))
  const cold = new DocumentHostService(path.join(root, 'cold'))
  try { expect((await cold.open(filename)).model).toEqual(applied.model) }
  finally { await closeTestDocuments(cold) }
  expect(bodies).toHaveLength(1)
  await host.tools.stop('outside'); await host.tools.stop('story')
  await closeTestDocuments(host)
})
