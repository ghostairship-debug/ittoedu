// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries } from '../helpers/glxMediaResources'
import { launchTestChromium } from '../helpers/launchTestChromium'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const rows = [{ name: '首条样本', count: 0 }, { name: '次条样本', count: 1 },
  { name: '末条原文</script><i id="escaped">不是标记</i>', count: 2 }]
const changed = JSON.stringify([...rows.slice(0, 2), { name: '只修改未抽样的记录', count: 2 }])
const instruction = '把引用的记录做成 index.html，点击按钮后查看最后一条的名称。'
const call = { method: 'builtin.data-page@1', targetFile: 'index.html' }
const fragment = `<button id="last">查看末条</button><output id="value"></output>
<script>document.querySelector('#last').onclick=()=>{document.querySelector('#value').textContent=window.DATA.at(-1).name}</script>`

async function run(editDuringAuthoring = false) {
  const root = await mkdtemp(join(tmpdir(), 'data-page-')), workspaceRoot = await mkdtemp(join(root, 'workspace-'))
  const host = new DocumentHostService(join(root, 'documents')), file = join(workspaceRoot, 'items.json')
  await writeFile(file, JSON.stringify(rows))
  const opened = editDuringAuthoring ? await host.internalAPI.open(file) : undefined
  const requests: ModelRequest[] = []
  let engine!: ExecutionEngine
  const jobs = new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  host.tools.configureHostServices({
    jobs: new HostJobService({ delegation: jobs, images: {} as ImageGenerationService }),
    artifacts: { ...mediaDeliveries(host)!, portableHtml: group => preparePortableHtml(group) },
    delegation: { availability: () => ({ ready: false, reason: 'offline' }), nativeAvailable: () => jobs.nativeAvailable(),
      startManaged: input => jobs.startManaged(input), startNative: input => jobs.startNative(input),
      readArtifact: (...args) => jobs.readArtifact(...args), cancel: (...args) => jobs.cancel(...args),
      cancelPending: (...args) => jobs.cancelPending(...args), cancelRun: id => jobs.cancelRun(id) },
  })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    workflowLibrary: { enabled: async () => [], hasEnabled: async () => false },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    provider: { async *stream(request) {
      requests.push(structuredClone(request))
      const { requestId } = request
      const tools = requests.length === 1 ? [{ id: 'choose', name: 'workflow', argumentsText: JSON.stringify(call) }] : []
      if (requests.length === 2 && opened) await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch,
        baseRevision: opened.revision, operationId: 'edit', actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 1,
        actualModel: selection.model, nativeResponse: {}, finishReason: tools.length ? 'tool_calls' : 'stop', toolCalls: tools,
        assistant: { role: 'assistant', content: requests.length === 2 ? fragment : '', ...(tools.length && { tool_calls:
          tools.map(t => ({ id: t.id, type: 'function' as const, function: { name: t.name, arguments: t.argumentsText } })) }) } }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  const { runId } = await engine.start({ conversationId: 'ordinary', taskId: 'page', instruction, workspaceRoot,
    workspaceId: 'local', permission: 'workspace', selection, selectionSource: { role: 'conversation', reason: 'fixture' },
    boundReadPaths: opened ? [file] : [],
    documents: opened ? [{ documentId: opened.documentId, epoch: opened.epoch, revision: opened.revision, pinned: true,
      selection: [], writable: [{ kind: 'document' }] }] : [],
    fileContext: { openFiles: [], references: opened ? [] : [{ path: 'items.json', scope: 'file', pinned: true }] },
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
  const ended = await engine.wait(runId)
  expect(JSON.stringify(requests[0].tools?.find(t => t.name === 'workflow'))).toContain(call.method)
  expect(requests[1]?.tools ?? []).toHaveLength(0)
  const task = JSON.stringify(requests[1]?.messages)
  for (const row of rows.slice(0, 2)) expect(task).toContain(row.name)
  expect(task).not.toContain('末条原文')
  expect(await readFile(file, 'utf8')).toBe(JSON.stringify(rows))
  return { ended, requests, workspaceRoot, draft: opened && await host.internalAPI.read(opened.documentId) }
}

it('embeds all records safely after one tool-free author sees only two samples', async () => {
  const { ended, requests, workspaceRoot } = await run()
  expect(requests).toHaveLength(2)
  expect(ended.workflow?.definition.nodes.find(n => n.kind === 'worker')).toMatchObject({ singlePass: true })
  const target = join(workspaceRoot, call.targetFile)
  const save = ended.tools.find(t => t.origin === 'host' && t.call.name === 'file.save')
  expect(save?.result).toMatchObject({ kind: 'read', data: { status: 'written', path: target } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(target).href)
    expect(await page.locator('#escaped').count()).toBe(0)
    expect(await page.evaluate('window.DATA')).toEqual(rows)
    await page.getByRole('button', { name: '查看末条' }).click({ timeout: 2500 })
    expect(await page.locator('#value').textContent()).toBe(rows[2].name)
  } finally { await browser.close() }
}, 25_000)

it('keeps a newer unsaved edit and does not publish a page based on the previous draft', async () => {
  const { draft, ended, workspaceRoot } = await run(true)
  expect(draft).toMatchObject({ dirty: true, model: { source: changed } })
  const save = ended.tools.find(t => t.call.name === 'file.save')
  expect(save?.result).toMatchObject({ kind: 'error', code: 'workflow-source-unavailable', message: expect.stringContaining('原始数据已变更') })
  expect(await readdir(workspaceRoot)).not.toContain(call.targetFile)
}, 25_000)
