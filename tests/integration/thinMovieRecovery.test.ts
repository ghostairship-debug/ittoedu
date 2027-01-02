// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { HostDeliveryCoordinator } from '../../src/main/workbench/execution/thin/HostDeliveryCoordinator'
import type { DeliveryOperation, ThinHost } from '../../src/main/workbench/execution/thin/types'
import { workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'

const to = 'index.html', mp4 = 'film.mp4', playback = 'play.html'
const video = { duration: 2, width: 640, height: 360, audio: false, fps: 24, stageSelector: '#scene' } as const

async function fixture(failPlayer = false) {
  const root = await mkdtemp(join(tmpdir(), 'movie-resume-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const documents = new DocumentHostService(join(root, 'journal'))
  const rendered: string[] = []
  const delivery = new DocumentDeliveryService({
    documents: { read: documents.internalAPI.read, saveWithFact: documents.saveWithFact.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(lease.read)) },
    operations: new DocumentDeliveryOperationStore(join(root, 'operations')),
    workspaceRoot: () => root, authorize: async () => {}, writer: workbenchExportWriter,
    resolveSaveDestination: async ({ requested }) => requested,
    resolveExportDestination: async ({ requested }) => requested ?? null,
    async buildVideo(_, request) {
      rendered.push(request.format)
      if (failPlayer && request.format === 'playback-html') {
        failPlayer = false
        throw new Error('首次生成播放页失败')
      }
      const info = { hasAudio: request.audio, warnings: [] }
      if (request.format === 'playback-html') return { ...info, bytes: Buffer.from('player'), sourcePaths: [] }
      const path = join(root, 'take.tmp')
      await writeFile(path, 'movie')
      return { ...info, path, dispose: async () => {} }
    },
  })
  await writeFile(join(root, to), '<!doctype html><main id="scene">动画</main>')
  return { root, documents, delivery, rendered }
}

it.each(['mp4', 'playback-html'] as const)('continues from the written %s with its actual settings', async retained => {
  const { root, documents, delivery, rendered } = await fixture()
  const starts: DeliveryOperation[] = []
  const host: ThinHost = { workspaceRoot: root, documents, delivery, authorize: async () => {},
    onDeliveryStart: async operation => { starts.push(operation) } }
  const coordinator = new HostDeliveryCoordinator(host)
  const first = await coordinator.deliver('first', { to, video, ...(retained === 'mp4' ? { mp4 } : { playback }) })
  expect(first.status).toBe('completed')
  host.priorDeliveries = starts.slice()
  const conflicting = await coordinator.deliver('changed', { to, mp4, playback, video: { audio: true } })
  expect(conflicting.status).toBe('partial')
  expect(conflicting.targets.find(t => t.kind === retained)?.error).toContain('规格')
  expect(rendered).toEqual([retained])
  const resumed = await coordinator.deliver('resumed', { to, mp4, playback })
  expect(resumed.status).toBe('completed')
  expect(resumed.targets.find(t => t.kind === retained)?.reusedFrom).toBe('first')
  for (const kind of ['mp4', 'playback-html']) expect(resumed.targets.find(t => t.kind === kind)?.fact).toMatchObject({ video })
  expect(rendered).toEqual([retained, retained === 'mp4' ? 'playback-html' : 'mp4'])
})

it('recovers the paired settings from the run journal when only the failed player is requested again', async () => {
  const { root, documents, delivery, rendered } = await fixture(true)
  const engine = new ThinExecutionEngine({
    documents, delivery, gateway: documents.tools, runs: new ExecutionRunStore(join(root, 'runs')),
    events: new ExecutionEventStore({ directory: join(root, 'events') }),
    provider: { async *stream() { throw new Error('unexpected model request') } },
  })
  onTestFinished(() => engine.shutdown())
  const first = await engine.wait((await engine.start({ conversationId: crypto.randomUUID(), taskId: crypto.randomUUID(),
    instruction: '导出成片与播放页', documents: [], workspaceRoot: root, permission: 'full',
    directOutput: { action: 'deliver', to, mp4, playback, video },
    selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
      protocol: 'openai-chat', baseURL: 'https://example.invalid', accountId: 'fixture',
      auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
      capabilities: { stream: 'supported', tools: 'supported', reasoning: 'unsupported', vision: 'unsupported' } } },
  })).runId)
  expect(first.status).toBe('partial')
  expect(first.remainingGoal?.join(' ')).toContain(playback)
  const retry = async (file: string) => engine.wait((await engine.resume(first.runId, { ...first.input,
    directOutput: { action: 'deliver', to, playback: file, video: { duration: 2 } } })).runId)
  const resumed = await retry(playback)
  expect(resumed.status).toBe('completed')
  expect(resumed.tools.find(t => t.call.name === 'document.export')?.result).toMatchObject({ data: { video } })
  expect(rendered).toEqual(['mp4', 'playback-html', 'playback-html'])
  const unrelated = await retry('separate.html')
  expect(unrelated.tools.find(t => t.call.name === 'document.export')?.result)
    .toMatchObject({ data: { video: { width: 1920, height: 1080, fps: 30, audio: true } } })
})

it.each(['mp4', 'playback-html'] as const)('blocks a stale %s when resuming one or both outputs', async retained => {
  const { root, documents, delivery, rendered } = await fixture()
  const starts: DeliveryOperation[] = []
  const host: ThinHost = { workspaceRoot: root, documents, delivery, authorize: async () => {},
    onDeliveryStart: async op => { starts.push(op) } }
  const coordinator = new HostDeliveryCoordinator(host)
  const single = retained === 'mp4' ? { mp4 } : { playback }
  const other = retained === 'mp4' ? { playback } : { mp4 }
  const first = await coordinator.deliver('first', { to, ...single, video })
  expect(first.status).toBe('completed')
  host.priorDeliveries = [{ ...starts[0]!, companion: join(root, retained === 'mp4' ? playback : mp4) }]
  await writeFile(join(root, to), '<!doctype html><main>新版</main>')
  for (const goals of [other, { mp4, playback }]) {
    const result = await coordinator.deliver('retry', { to, ...goals, video, save: false })
    expect(result.status).toBe('partial')
    expect(result.targets.find(t => t.kind !== 'source' && t.kind !== retained)?.error).toContain('保留原成品')
  }
  expect(rendered).toEqual([retained])
})
