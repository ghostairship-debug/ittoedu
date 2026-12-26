// @vitest-environment node
import { createServer, type Server, type ServerResponse } from 'node:http'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import type { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import { ChatGPTImageProvider } from '../../src/main/workbench/images/ChatGPTImageProvider'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'

const roots: string[] = [], servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
  for (const directory of roots.splice(0)) {
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unexpected test directory')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
async function directory() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-host-tools-')); roots.push(root); return root }
async function harness(services?: HostToolServices) {
  const h = await glxOfficeSession({ 'index.html': '<h1>图片授权</h1>' })
  const gateway = h.host.tools
  if (services) gateway.configureHostServices(services)
  return { ...h, gateway, session: h.owner }
}
const data = (result: ToolResult): any => { if (result.kind !== 'read') throw new Error(JSON.stringify(result)); return result.data }
const selection: ImageModelSelection = { imageModel: 'local-protocol-image', connection: { id: 'image-connection', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture-account', auth: { kind: 'oauth', credentialRef: 'fixture-reference' }, billing: { kind: 'subscription' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } } }
async function http(handler: (body: any, response: ServerResponse) => Promise<void> | void): Promise<typeof fetch> {
  const server = createServer((request, response) => { void (async () => {
    const parts: Buffer[] = []; for await (const part of request) parts.push(Buffer.from(part))
    await handler(JSON.parse(Buffer.concat(parts).toString()), response)
  })().catch(() => response.destroy()) })
  servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('server')
  return (url, init) => fetch(`http://127.0.0.1:${address.port}${new URL(String(url)).pathname}`, init)
}
function complete(response: ServerResponse, bytes: Uint8Array) {
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify({ created: 123, data: [{ generation_id: 'local-image', b64_json: Buffer.from(bytes).toString('base64') }], size: '32x24', output_format: 'png' }))
}
async function begin(gateway: DocumentToolGateway, documentId: string, runId = 'run') {
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  return gateway.issueTarget(runId, documentId, { kind: 'document' })
}

it('uses one catalog for real HTTP image generation/edit, decoded run-bound resources, media commit and archive/undo', async () => {
  const original = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#aabbcc' } }).png().toBuffer()
  const edited = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#ddaa00' } }).png().toBuffer()
  const bodies: any[] = [], operations: string[] = []
  const transport = await http((body, response) => { bodies.push(body); complete(response, bodies.length === 1 ? original : edited) })
  let gateway!: DocumentToolGateway
  const service = new ImageGenerationService({ directory: await directory(), provider: new ChatGPTImageProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'fixture-access', accountId: 'fixture-account' }) }), resolveReference: (run, document, reference) => gateway.readImageResource(run, document, reference) })
  const f = await harness(); gateway = f.gateway
  let settings = structuredClone(selection), frozen!: ImageModelSelection
  const services: HostToolServices = { beginRun: async grant => { expect(grant.runId).toBe('run'); frozen = structuredClone(settings) }, images: { usesGenerationPlan: () => true, selection: (_run, _doc, operation) => { operations.push(operation); return frozen }, run: service.run.bind(service), read: service.read.bind(service), stop: service.stop.bind(service), readResource: service.readResource.bind(service) } }
  gateway.configureHostServices(services)
  const { session } = f, baseline = session.read().model, target = await begin(gateway, session.documentId)
  settings = { ...selection, imageModel: 'changed-after-run-start' }
  expect(() => gateway.configureHostServices(services)).toThrow()
  expect((await gateway.describe()).map(tool => tool.name)).toEqual(expect.arrayContaining(['image.generate', 'image.edit']))
  expect((await gateway.describe()).some(tool => tool.name === 'build.create')).toBe(false)
  const call = { name: 'image.generate', input: { target, prompt: 'fixture generation', output: { size: '32x24', format: 'png' } } }
  const generated = data(await gateway.execute('run', 'generate', call))
  expect(generated).toMatchObject({ status: 'ready', resources: [{ width: 32, height: 24, resource: expect.stringMatching(/^r/) }] })
  expect(session.read().undoDepth).toBe(0)
  expect(data(await gateway.execute('run', 'generate', call))).toEqual(generated)
  const owner = await gateway.issueTarget('run', session.documentId, { kind: 'course-surface', surfaceId: 'start' })
  const reuse = (references: string[]) => gateway.isPlanGeneration('run', { name: 'image.edit', input: { target, prompt: 'edit fixture', references } })
  expect(reuse([generated.resources[0].resource])).toBe(true)
  expect(reuse([generated.resources[0].resource, 'material:original'])).toBe(false)
  const result = data(await gateway.execute('run', 'edit', { name: 'image.edit', input: { target, prompt: 'edit fixture',
    application: { mode: 'insert', target: owner }, references: [generated.resources[0].resource] } }))
  expect(bodies[0].model).toBe(selection.imageModel)
  expect(result.status).toBe('ready'); expect(operations).toEqual(['generate', 'edit']); expect(bodies).toHaveLength(2)
  expect(bodies[1].images[0].image_url).toBe(`data:image/png;base64,${original.toString('base64')}`)
  expect(Buffer.from((await gateway.readImageResource('run', session.documentId, generated.resources[0].resource)).bytes)).toEqual(original)
  expect(result.application).toMatchObject({ status: 'applied', receipt: { revision: 1 } })
  const after = session.read()
  expect(after.undoDepth).toBe(1)
  const reopened = await f.save()
  expect(reopened.canvas.blocks).toHaveLength(1)
  const resource = reopened.files[reopened.canvas.blocks[0].path]
  expect(resource).toBeInstanceOf(Uint8Array)
  const decoded = await sharp(resource as Uint8Array).raw().toBuffer()
  expect(decoded.subarray(0, 3)).toEqual(Buffer.from([221, 170, 0]))
  await session.execute({ documentId: session.documentId, epoch: after.epoch, operationId: 'undo-image', actor: 'human', baseRevision: after.revision, mutation: { type: 'undo' } })
  expect(session.read().model.resources).toEqual(baseline.resources)
  await gateway.stop('run')
})

it('prepares one image after acknowledged page changes while preserving owner authority', async () => {
  const bytes = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#2857aa' } }).png().toBuffer()
  let requests = 0
  const transport = await http((_body, response) => { requests++; complete(response, bytes) })
  let gateway!: DocumentToolGateway
  const images = new ImageGenerationService({ directory: await directory(),
    provider: new ChatGPTImageProvider({ fetch: transport, credentialResolver: async () => ({
      accessToken: 'fixture-access', accountId: 'fixture-account',
    }) }), resolveReference: (run, document, reference) => gateway.readImageResource(run, document, reference) })
  const f = await harness({ images: { selection: () => selection, run: images.run.bind(images),
    read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images) } })
  gateway = f.gateway
  const { session } = f
  await begin(gateway, session.documentId)
  const ownerTarget = { kind: 'course-surface' as const, surfaceId: 'start' }
  const owner = await gateway.issueTarget('run', session.documentId, ownerTarget)
  for (const [index, title] of ['先写文字', '同一任务继续修改'].entries()) {
    const call = { name: 'project.edit', input: { operationId: 'title-' + index, expectedRevision: index,
      operations: [{ op: 'page.update', pageId: 'start', patch: { title } }] } }
    expect(await gateway.execute('run', 'title-' + index, call)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  }
  const generated = data(await gateway.execute('run', 'image-after-text', { name: 'image.generate',
    input: { target: owner, prompt: 'existing owner, fresh image', output: { size: '32x24', format: 'png' } } }))
  expect(generated).toMatchObject({ status: 'ready', resources: [{ width: 32, height: 24 }] })
  expect(requests).toBe(1)
  expect(session.read().undoDepth).toBe(2)
  const readonly = await gateway.issueTarget('run', session.documentId, ownerTarget, { readOnly: true })
  expect(await gateway.execute('run', 'image-readonly', { name: 'image.generate',
    input: { target: readonly, prompt: 'must not send' } })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(requests).toBe(1)
  await gateway.stop('run')
})

it('suppresses a stopped late HTTP image result without resending or writing author content', async () => {
  let entered!: () => void, release!: () => void, requests = 0
  const started = new Promise<void>(resolve => { entered = resolve })
  const png = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#ffffff' } }).png().toBuffer()
  const transport = await http(async (_body, response) => { requests++; entered(); await new Promise<void>(resolve => { release = resolve }); complete(response, png) })
  const images = new ImageGenerationService({ directory: await directory(), provider: new ChatGPTImageProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'fixture-access', accountId: 'fixture-account' }) }) })
  const f = await harness({ images: { selection: () => selection, run: images.run.bind(images), read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images) } })
  const imageSession = f.session, baseline = imageSession.read().model, imageTarget = await begin(f.gateway, imageSession.documentId)
  const call = { name: 'image.generate', input: { target: imageTarget, prompt: 'delayed' } }, running = f.gateway.execute('run', 'generate', call)
  await started; await f.gateway.stop('run'); release()
  expect(await running).toMatchObject({ kind: 'error', code: 'run-stopped' })
  expect(await f.gateway.execute('run', 'generate', call)).toMatchObject({ kind: 'error', code: 'run-stopped' })
  expect(requests).toBe(1); expect(imageSession.read().model).toEqual(baseline)
  expect((await images.read(`image-${f.gateway.operationIdentity('run', 'generate')}`)).stopped).toBe(true)
})



it('blocks pending and new writable grants across nested lifecycle barriers while allowing readonly grants and finally releasing', async () => {
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const hold = new Promise<void>(resolve => { release = resolve })
  const { session, gateway } = await harness({ async beginRun(grant) { if (grant.runId === 'pending') { entered(); await hold } } })
  const grant = (runId: string, writable = true) => ({ runId, actor: 'agent' as const, documents: [{ documentId: session.documentId, writable: writable ? [{ kind: 'document' as const }] : [] }] })
  const pending = gateway.beginRun(grant('pending'))
  await started
  await expect(gateway.withWriteTaskBarrier([session.documentId], async () => {
    await expect(gateway.beginRun(grant('new'))).rejects.toMatchObject({ code: 'document-write-tasks-blocked' })
    await gateway.beginRun(grant('readonly', false))
    await gateway.withWriteTaskBarrier([session.documentId], async () => {
      await expect(gateway.beginRun(grant('nested'))).rejects.toMatchObject({ code: 'document-write-tasks-blocked' })
    })
    await expect(gateway.beginRun(grant('after-inner'))).rejects.toMatchObject({ code: 'document-write-tasks-blocked' })
    throw new Error('file work failed')
  })).rejects.toThrow('file work failed')
  // A grant that crossed the barrier remains invalid even if its async initializer finishes later.
  const rejected = expect(pending).rejects.toMatchObject({ code: 'document-write-tasks-blocked' })
  release(); await rejected
  await expect(gateway.issueTarget('pending', session.documentId, { kind: 'document' })).rejects.toThrow()
  await expect(gateway.issueTarget('readonly', session.documentId, { kind: 'document' })).resolves.toMatch(/^t/)
  await gateway.beginRun(grant('after-release'))
  await expect(gateway.issueTarget('after-release', session.documentId, { kind: 'document' })).resolves.toMatch(/^t/)
  expect(session.read().undoDepth).toBe(0)
  await gateway.stop('readonly')
  await gateway.stop('after-release')
})
