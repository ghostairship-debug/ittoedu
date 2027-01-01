// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import sharp from 'sharp'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { ThinExecutionEngine, type ThinExecutionEngineOptions } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { conversationHistoryIndex } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'

const preview = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No screenshot requested') },
} satisfies HostToolServices['htmlActions']

const scene = '<!doctype html><meta charset="utf-8"><main data-video-stage>朝霞</main><script>requestAnimationFrame(()=>document.body.dataset.frame="1")</script>'

function report(run: ExecutionRunRecord) {
  return JSON.stringify([run.status, run.failure, run.remainingGoal, run.tools.map(t =>
    [t.call.name, t.state, t.result?.kind === 'error' ? t.result.message : undefined])])
}

async function history(record: ExecutionRunRecord) {
  const { conversationId, instruction } = record.input
  const conversation = { conversationId, messages: [{ messageId: 'u', runId: record.runId, role: 'user',
    text: instruction, attachmentIds: record.input.inputContext?.attachments.map(a => a.attachmentId) ?? [], createdAt: 1 }] } as unknown as ConversationRecord
  return (await conversationHistoryIndex(conversation, async () => record)).context
}

async function studio(answer: Parameters<typeof creationWorkspace>[0], configureServices?: (services: HostToolServices) => void,
  sample?: ThinExecutionEngineOptions['samplePageFrames'], creationCoordination = true) {
  const configure = vi.spyOn(DocumentToolGateway.prototype, 'configureHostServices').mockImplementation(() => {})
  const start = vi.spyOn(ThinExecutionEngine.prototype, 'start')
  onTestFinished(() => { start.mockRestore(); configure.mockRestore() })
  const f = await creationWorkspace(answer, undefined, creationCoordination, preview, false, sample)
  const { host, workspaceRoot } = f
  const services = configure.mock.calls.at(-1)![0]
  configure.mockRestore()
  configureServices?.(services)
  host.tools.configureHostServices(services)
  return { ...f, file: (name: string) => join(workspaceRoot, name), start,
    async resume(run: ExecutionRunRecord) {
      const engine = start.mock.contexts[0] as ThinExecutionEngine
      const next = await engine.resume(run.runId, run.input)
      return engine.wait(next.runId)
    } }
}

const load = (...names: string[]) => ({ name: 'tools.load', input: { names } })
const resources = { assets: {}, components: {} }
const grant = ({ documentId, epoch, revision }: { documentId: string; epoch: string; revision: number }, pinned = true) =>
  ({ documentId, epoch, revision, pinned, writable: [{ kind: 'document' as const }] })

it('reads a GLX sibling script alongside pinned Markdown', async () => {
  const f = await studio(step => step === 1 ? { name: 'file.read', input: { source: 'project', path: 'main.js' } } : '已读取')
  const project = await f.host.createGlx(createGlxModel({ title: '展台', entry: 'entry.html',
    files: { 'entry.html': Buffer.from('<script src="main.js"></script>'), 'main.js': Buffer.from('window.shows=835') } }))
  const note = await f.host.internalAPI.create({ kind: 'markdown', source: '备注', resources }, 'note.md')
  const run = await f.send('查看工程脚本', [], [grant(project), grant(note)])
  expect(run.tools[0]?.result, report(run)).toMatchObject({ kind: 'read' })
  expect(JSON.stringify(run.tools[0].result)).toContain('shows=835')
})

it('reads a real attachment from a prior message through the material directory', async () => {
  let phase = 0
  const f = await studio((_, request) => {
    if (phase === 1) { phase++; return { name: 'file.list', input: { source: 'material' } } }
    if (phase === 2) {
      phase++
      const data = JSON.parse(String(request.messages.findLast(m => m.role === 'tool')?.content)).data
      return { name: 'file.read', input: { source: 'material', sourceId: data.sources[0].sourceId } }
    }
    return '已收到'
  })
  const text = '松树共有 172 棵'
  const a = await f.materials.receiveBytes({ name: '调查.txt', bytes: Buffer.from(text), source: { kind: 'paste' } })
  const first = await f.send('记下附件', [], [], [{ attachmentId: a.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }])
  phase = 1
  const bind = vi.spyOn(f.host.tools, 'bindMaterialSources')
  const next = await f.send('重读上条消息的调查附件', [], [], [], await history(first))
  expect(bind).toHaveBeenCalledWith(next.runId, [a.id])
  expect(next.tools.map(t => t.result?.kind), report(next)).toEqual(['read', 'read'])
  expect(JSON.stringify(next.tools[1].result)).toContain(text)
})

it('allows a trial in ordinary chat without a preceding edit', async () => {
  const f = await studio(step => step === 1 ? load('view.check') : step === 2 ? { name: 'view.check',
    input: { path: 'index.html', detail: 'state', steps: [{ action: 'click', target: { label: '计数' }, expect: { text: '1' } }] } } : '已试用',
  services => {
    services.htmlActions = { ...preview, execute: async (runId, identity, action) => {
      const state = await preview.execute(runId, identity)
      const clicked = action.name === 'html.click'
      const text = clicked ? '1' : '计数'
      return { ...state, elements: [{ handle: 'counter', role: 'button', label: text, text }],
        ...clicked && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } } }
    } }
  })
  const html = scene + '<button onclick="this.textContent=1">计数</button>'
  await writeFile(f.file('index.html'), html)
  const page = await f.host.open(f.file('index.html'))
  const run = await f.send('只试用计数按钮，不改稿', [], [grant(page, false)])
  expect(run.tools.find(t => t.call.name === 'view.check')?.result, report(run)).toMatchObject({ kind: 'read',
    data: { check: { status: 'passed', appliedSteps: [0] } } })
  expect(run.tools.some(t => ['file.save', 'file.patch', 'file.write'].includes(t.call.name))).toBe(false)
  expect(await readFile(f.file('index.html'), 'utf8')).toBe(html)
})

it('saves an independent image resource to its requested path', async () => {
  const source = 'workspace-image:' + 'a'.repeat(64) + ':image_' + 'b'.repeat(64)
  const bytes = await sharp({ create: { width: 7, height: 5, channels: 3, background: '#ff1133' } }).png().toBuffer()
  const never = async (): Promise<never> => { throw Error('不应重新生成配图') }
  const f = await studio(step => step === 1 ? load('file.save') : step === 2
    ? { name: 'file.save', input: { source, destination: '独立配图.png' } } : '已保存', services => {
    services.images = { selection: never, run: never, read: never, stop: never, readResource: never,
      readWorkspaceResource: async (_, ref) => {
        if (ref !== source) throw Error('图片来源不一致')
        return { filename: 'original.png', bytes, mimeType: 'image/png' }
      } }
  })
  const run = await f.send('将配图保存到独立配图.png')
  expect(run.tools.at(-1)?.result, report(run)).toMatchObject({ kind: 'read', data: { status: 'written' } })
  expect(await sharp(f.file('独立配图.png')).metadata()).toMatchObject({ format: 'png', width: 7, height: 5 })
})

it('recovers original command output after the final response disconnects, without a second approval or launch', async () => {
  const launch = vi.fn(async ({ jobId }: { jobId: string }) => ({
    jobId, status: 'running', executionKind: 'local', terminal: false, stopped: false, artifacts: [],
  }))
  const completed = async ({ jobId, runId }: { jobId: string; runId: string }) => ({
    jobId, kind: 'delegation' as const, terminal: true, status: 'ready',
    snapshot: { jobId, runId, executionKind: 'local', status: 'ready', terminal: true, stopped: false, artifacts: [],
      exitCode: 0 },
  })
  let resumed = false, retrieved = false, approvals = 0
  const f = await studio((step, request) => {
    if (step === 1) return load('local.run')
    if (step === 2) return { name: 'local.run', input: { command: process.execPath, args: ['--version'] } }
    if (!resumed) throw new Error('末答断流')
    if (!retrieved) {
      const sourceId = JSON.stringify(request.messages).match(/run:[^"\\ ]+:tool:[^"\\ ]+/)?.[0]
      if (!sourceId) throw new Error('未提供原作业结果引用')
      retrieved = true
      return { name: 'file.read', input: { source: 'history', sourceId } }
    }
    return '原输出已取回'
  }, services => {
    services.delegation!.prepareLocal = async ({ intent }) => ({ executable: intent.command, args: intent.args ?? [],
      cwd: 'workspace', stdinByteLength: 0, sources: [], outputs: [] })
    services.delegation!.authorizeLocal = async () => {}
    services.delegation!.startLocal = launch
    services.jobs!.logs = async () => ({ entries: [{ cursor: 1, time: 1, stream: 'stdout', message: 'original-answer-537' }], nextCursor: 1 })
    services.jobs!.wait = completed
    services.jobs!.status = async ref => {
      if (!launch.mock.calls.some(([job]) => job.jobId === ref.jobId)) throw Object.assign(Error('未开始'), { code: 'unknown-job' })
      return completed(ref)
    }
  }, undefined, false) // Existing command-capable author. The production session cannot launch commands.
  const unsubscribe = f.events.subscribe(event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    const engine = f.start.mock.contexts[0] as ThinExecutionEngine
    approvals++
    void engine.decide({ runId: event.runId, callId: event.itemId, decision: 'allow' })
  })
  onTestFinished(unsubscribe)
  const first = await f.send('运行一次本机命令并汇报输出')
  expect(launch, report(first)).toHaveBeenCalledTimes(1)
  expect(first.status).not.toBe('completed')
  expect(JSON.stringify(first.tools), report(first)).toContain('original-answer-537')
  resumed = true
  const next = await f.resume(first)
  expect(next.status, report(next)).toBe('completed')
  expect(next.tools.map(t => t.call.name)).toEqual(['file.read'])
  expect(JSON.stringify(next.tools[0].result)).toContain('original-answer-537')
  expect(approvals).toBe(1)
  expect(launch).toHaveBeenCalledTimes(1)
})
