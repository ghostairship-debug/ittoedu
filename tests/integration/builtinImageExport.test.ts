// @vitest-environment node
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { MediaFileDraft } from '../../src/renderer/documentFiles/media/mediaFileDraft'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { mediaDeliveries } from '../helpers/glxMediaResources'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const instruction = '把这张照片的当前稿导出为白底居中裁满的 56×48 banner.jpg，再输出一张 80×80 透明居中、不放大的 copy.png。'
const input = { method: 'builtin.image-export@1', outputs: {
  'banner.jpg': { size: [56, 48], fit: 'cover', background: '#ffffff' },
  'copy.png': { size: [80, 80], fit: 'contain', noEnlarge: true },
} }
const rotate = { type: 'image.rotate', degrees: 90 } as const
const flip = { type: 'image.flip', direction: 'horizontal' } as const

async function run(mode: 'export' | 'edit' | 'ask' = 'export') {
  const editBeforeWrite = mode === 'edit'
  const root = await mkdtemp(join(tmpdir(), 'image-export-')), workspaceRoot = await mkdtemp(join(root, 'workspace-'))
  const host = new DocumentHostService(join(root, 'documents'))
  await host.files.registerRoot(workspaceRoot)
  const path = 'photo.png', file = join(workspaceRoot, path)
  // Three horizontal bands. The unsaved clockwise rotation turns blue to the left and red to the right.
  const band = (background: string) => ({ create: { width: 64, height: 12, channels: 4 as const, background } })
  await writeFile(file, await sharp({ create: { width: 64, height: 36, channels: 4, background: '#00000000' } })
    .composite([{ input: band('#ff0000'), left: 0, top: 0 }, { input: band('#0000ff'), left: 0, top: 24 }]).png().toBuffer())
  const binding = await host.artifacts.bind(file)
  const service = new MediaFilesService(host.artifacts)
  const draft = new MediaFileDraft(await service.open(binding), {
    preview: (key, ops) => service.preview(key, ops), save: (key, ops) => service.save(key, ops),
    reload: key => service.open(host.artifacts.resolveBinding(key)),
  })
  await draft.apply(rotate)
  host.setMediaCopyPreparer(async filename => filename === file ? [draft.captureCopyDraft()] : [])
  const artifacts = mediaDeliveries(host)!
  const approvals: string[] = [], approvalTargets: string[] = []
  let edit: Promise<void> | undefined
  host.tools.configureHostServices({ artifacts: { ...artifacts,
    preflight: async args => {
      const scope = await artifacts.preflight!(args)
      if (scope.approvalRequired) approvalTargets.push(scope.path)
      if (editBeforeWrite) await (edit ??= draft.apply(flip))
      return scope
    },
    // The shared helper does not forward grants for ask-mode destinations.
    save: ({ grant, operationId, source, bytes, prepareParent, approvedPaths, assertActive }) =>
      host.artifactDeliveries.deliver({ runId: grant.runId, operationId, workspaceRoot, permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source), bytes, prepareParent, assertActive,
        approvedTargetPath: approvedPaths?.find(value => resolve(value) === resolve(workspaceRoot, source.destination)) }),
  } })
  const requests: ModelRequest[] = []
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    workflowLibrary: { hasEnabled: async () => false, enabled: async () => [] },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    provider: { async *stream(request) {
      requests.push(structuredClone(request))
      const { requestId } = request
      const calls = requests.length === 1 ? [{ id: 'export', name: 'workflow', argumentsText: JSON.stringify(input) }] : []
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 1, actualModel: selection.model,
        nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: calls.length ? '' : '停止导出。', ...(calls.length && { tool_calls:
          calls.map(c => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.argumentsText } })) }) } }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    draft.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  if (mode === 'ask') engine.subscribe(event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    approvals.push(event.itemId)
    void engine.decide({ runId: event.runId, callId: event.itemId, decision: 'allow-all' })
  })
  const ref = { path, fileVersion: binding.fileVersion, bindingVersion: binding.bindingVersion }
  const { runId } = await engine.start({ conversationId: 'ordinary', taskId: 'image', instruction, workspaceRoot,
    workspaceId: 'local', permission: mode === 'ask' ? 'ask' : 'workspace', selection, selectionSource: { role: 'conversation', reason: 'fixture' },
    documents: [], fileContext: { openFiles: [{ ...ref, format: 'image', active: true }],
      references: [{ ...ref, scope: 'file', pinned: true }] },
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
  const ended = await engine.wait(runId)
  expect(JSON.stringify(requests[0].tools?.find(t => t.name === 'workflow'))).toContain(input.method)
  expect(draft.captureCopyDraft().operations).toEqual(editBeforeWrite ? [rotate, flip] : [rotate])
  expect((await host.artifacts.bind(file)).fileVersion).toBe(binding.fileVersion)
  expect(await sharp(file).metadata()).toMatchObject({ width: 64, height: 36, hasAlpha: true })
  return { workspaceRoot, requests, ended, approvals, approvalTargets }
}

it('creates two copies from the rotated draft in one model call with distinct transparency and sizing', async () => {
  const { workspaceRoot, requests, ended } = await run()
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['workflow'])
  const jpeg = sharp(join(workspaceRoot, 'banner.jpg'))
  expect(await jpeg.metadata()).toMatchObject({ format: 'jpeg', width: 56, height: 48, hasAlpha: false })
  const rgb = await jpeg.raw().toBuffer()
  const pixel = (x: number) => (24 * 56 + x) * 3
  expect(rgb[pixel(6) + 2]).toBeGreaterThan(220)
  expect(rgb[pixel(6)]).toBeLessThan(30)
  expect(rgb[pixel(49)]).toBeGreaterThan(220)
  expect(rgb[pixel(49) + 2]).toBeLessThan(30)
  expect(Math.min(...rgb.subarray(pixel(28), pixel(28) + 3))).toBeGreaterThan(235)
  const png = sharp(join(workspaceRoot, 'copy.png'))
  expect(await png.metadata()).toMatchObject({ format: 'png', width: 80, height: 80, hasAlpha: true })
  const rgba = await png.raw().toBuffer()
  const at = (x: number, y: number) => (y * 80 + x) * 4
  // The original 36 × 64 draft occupies x=22..57, y=8..71 without scaling.
  for (const [x, y] of [[21, 40], [58, 40], [24, 7], [24, 72], [40, 40]]) expect(rgba[at(x, y) + 3]).toBe(0)
  expect([...rgba.subarray(at(22, 8), at(22, 8) + 4)]).toEqual([0, 0, 255, 255])
  expect([...rgba.subarray(at(57, 71), at(57, 71) + 4)]).toEqual([255, 0, 0, 255])
}, 25_000)

it('does not export a stale image if another unsaved gesture lands during destination preflight', async () => {
  const { workspaceRoot, ended } = await run('edit')
  expect(ended.tools.some(t => t.call.name === 'file.save' && t.result?.kind === 'read')).toBe(false)
  expect(await readdir(workspaceRoot)).toEqual(['photo.png'])
}, 25_000)

it('honors allow-all after a single approval for both ask-mode image exports', async () => {
  const { workspaceRoot, ended, approvals, approvalTargets } = await run('ask')
  const targets = Object.keys(input.outputs).map(name => join(workspaceRoot, name))
  expect(new Set(approvalTargets)).toEqual(new Set(targets))
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'file.save')
  expect(saves).toHaveLength(2)
  for (const path of targets) expect(saves.map(t => t.result)).toContainEqual(expect.objectContaining({
    kind: 'read', data: expect.objectContaining({ status: 'written', path }),
  }))
  expect(ended.status).toBe('completed')
  expect(approvals).toHaveLength(1)
}, 25_000)
