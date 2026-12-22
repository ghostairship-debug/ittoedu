import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { app } from 'electron'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { HtmlActionDesktopPort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { executionFinalReply } from '../../src/main/workbench/execution/executionOutcome'
import { registerPrivilegedSchemes } from '../../src/main/protocols'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import { ChromiumProgrammaticRuntime } from '../../src/main/workbench/execution/ProgrammaticToolRuntime'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import { validateWorkflowState } from '../../src/main/workbench/execution/workflowGraph'
import { LangGraphWorkflowHost } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { compileWorkflowPlan, workflowTaskIdentity, type WorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import type { AgentFileContext } from '../../src/core/tools/AgentFileTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall, ToolRunGrant } from '../../src/shared/workbench/tools'
import type { ObservationResult, ObservationServicePort } from '../../src/shared/workbench/toolPorts'
import type { ViewCheckReceipt } from '../../src/core/tools/ViewActionTools'

const cleanups: Array<() => Promise<unknown>> = []
const selection: ModelSelection = { model: 'workflow-intent-fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
interface FrozenSource { source: string; path: string; version?: string }
interface Brief { goal: string; replyToParentJob: string; sources: FrozenSource[]; outputs?: string[] }
interface Reply { calls?: ModelToolCall[]; content?: string }
function completed(request: ModelRequest, reply: Reply = {}): ModelEvent {
  const calls = reply.calls ?? [], toolCalls = calls.map((call, index) => ({ id: `${request.requestId}-call-${index}`,
    name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: calls.length ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls,
    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, raw: { fixture: true } },
    assistant: { role: 'assistant', content: reply.content ?? '已完成本项候选；以宿主回执为准。',
      ...(calls.length ? { tool_calls: toolCalls.map(call => ({ id: call.id, type: 'function' as const,
        function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}

function publishesArtifact({ call }: ExecutionRunRecord['tools'][number]) {
  return call.name === 'file.save' && typeof (call.input as { source?: unknown })?.source === 'string'
}

async function verify(mode: 'safe' | 'write' | 'unknown' | 'stale' | 'stop' | 'permission') {
  const task = '制作雨水情境', id = workflowTaskIdentity(task), oldCheck = `${id}:check`
  const expected = 'real-child:context.txt'
  const goodCode = mode === 'permission'
    ? "return await tools.call('file.read',{path:'../outside.txt'});"
    : `const row = await tools.call('file.read',{path:'context.txt'}); if(row.data.text!==${JSON.stringify(expected)})throw new Error('Wrong final saved bytes'); return {checked:true};`
  const badCode = ['write', 'unknown'].includes(mode)
    ? "await tools.call('file.write',{path:'side-effect.txt',mode:'create',content:'kept-original'}); require('fs');"
    : "const fs = require('fs'); return fs.readFileSync('context.txt','utf8');"
  let before!: ExecutionRunRecord, stop: Promise<unknown> | undefined, sideEffects = 0
  const h = await fixture(async (_request, turn) => {
    const record = (await h.runs.read(h.runId))!
    if (turn === 1) {
      before = structuredClone(record)
      assert.equal(before.workflow!.nodes[oldCheck].status, 'failed')
      assert.equal(before.workflow!.nodes[id].status, 'succeeded')
      assert.equal(before.workflow!.nodes[`${id}:save`].status, 'succeeded')
      const original = before.tools.find(tool => tool.callId === before.workflow!.nodes[oldCheck].callId)!
      assert.equal(original.result?.kind, 'error')
      if (mode !== 'unknown') assert.match((original.result as { message: string }).message, /require is not defined/)
      return { calls: [{ name: 'workflow', input: { action: 'revise', revision: mode === 'stale' ? 0 : 1,
        reason: 'Use tools.call and retain successful native work', repairs: [{ task, check: { name: 'programmatic.execute', input: { code: goodCode } } }] } }] }
    }
    if (mode === 'stale' && turn === 2) {
      assert.equal(record.workflow!.revision, 1); assert.equal(record.workflow!.replacements, undefined)
      assert.equal(record.tools.filter(publishesArtifact).length, 2)
      return { calls: [{ name: 'workflow', input: { action: 'revise', revision: 1, reason: 'Use the current accepted revision',
        repairs: [{ task, check: { name: 'programmatic.execute', input: { code: goodCode } } }] } }] }
    }
    return { content: 'The successful saved work and original failure remain; the requested check outcome is reported from its receipt.' }
  })
  if (['write', 'unknown'].includes(mode)) {
    const execute = h.files.execute.bind(h.files)
    h.files.execute = async (...args) => {
      const result = await execute(...args)
      if (args[1] === 'file.write' && (args[2] as { path?: string }).path === 'side-effect.txt') {
        sideEffects++
        if (mode === 'unknown') throw new AgentFileOutcomeUnknown('Lost original receipt after the write')
      }
      return result
    }
  }
  if (mode === 'stop') {
    const boundary = h.engine as unknown as { validateWorkflowCapabilities(...args: any[]): Promise<void> }
    const validate = boundary.validateWorkflowCapabilities.bind(boundary)
    boundary.validateWorkflowCapabilities = async (...args) => {
      await validate(...args)
      if (args[1].nodes.some((node: { id: string }) => node.id.startsWith('repair:'))) {
        stop = h.engine.stop(h.runId); await Promise.resolve()
      }
    }
  }
  if (mode === 'permission') await fs.writeFile(path.join(h.directory, 'outside.txt'), 'UNAUTHORIZED_SOURCE_BODY_45f9')
  const ended = await h.run({ tasks: [
    { name: task, task: 'Write the context page', output: { path: 'context.txt', format: 'text' },
      check: { name: 'programmatic.execute', input: { code: badCode } } },
    { name: '制作方案比较', task: 'Write the comparison page', output: { path: 'comparison.txt', format: 'text' } },
  ] })
  await stop
  assert.deepEqual(ended.workflow!.nodes[oldCheck], before.workflow!.nodes[oldCheck])
  assert.deepEqual(ended.workflow!.nodes[id], before.workflow!.nodes[id])
  assert.deepEqual(ended.workflow!.nodes[`${id}:save`], before.workflow!.nodes[`${id}:save`])
  assert.equal(ended.tools.filter(tool => tool.call.name === 'delegate.agent').length, 2)
  assert.equal(ended.tools.filter(publishesArtifact).length, 2)
  assert.equal(await h.text('context.txt'), expected)
  for (const node of Object.values(ended.workflow!.nodes).filter(node => node.childRunId)) {
    const child = (await h.runs.read(node.childRunId!))!
    assert.equal(child.tools.filter(tool => tool.call.name === 'file.write').length, 1)
  }
  const originalCall = before.workflow!.nodes[oldCheck].callId
  assert.deepEqual(ended.tools.find(tool => tool.callId === originalCall), before.tools.find(tool => tool.callId === originalCall))
  const replacement = ended.workflow!.replacements?.[oldCheck]
  if (mode === 'safe' || mode === 'stale') {
    assert.ok(replacement); assert.equal(ended.status, 'completed'); assert.equal(ended.workflow!.status, 'completed')
    const successor = ended.workflow!.nodes[replacement]
    assert.equal(successor.status, 'succeeded'); assert.notEqual(successor.callId, originalCall)
    const actualRead = ended.tools.find(tool => tool.callId === `${successor.callId}:ptc:1`)!
    assert.equal(actualRead.call.name, 'file.read'); assert.equal(actualRead.result?.kind, 'read')
    const cold = await new ExecutionRunStore(path.join(h.directory, 'runs')).read(ended.runId)
    assert.deepEqual(validateWorkflowState(cold!.workflow), ended.workflow)
    const again = await new LangGraphWorkflowHost(new ExecutionRunStore(path.join(h.directory, 'runs'))).run({ workflow: cold!.workflow!,
      checkpointOwnerRunId: cold!.workflow!.runtime!.ownerRunId, threadId: cold!.workflow!.runtime!.threadId,
      signal: new AbortController().signal, resolveOutput: () => undefined,
      executeNode: async () => { throw new Error('Cold completion must not replay any tool or child') },
      skipNode: async () => { throw new Error('Cold completion must not relabel historical failure') },
    })
    assert.equal(again.status, 'completed')
  } else if (mode === 'permission') {
    assert.ok(replacement); assert.equal(ended.workflow!.nodes[replacement].status, 'failed')
    assert.notEqual(ended.status, 'completed')
    const actualRead = ended.tools.find(tool => tool.callId === `${ended.workflow!.nodes[replacement].callId}:ptc:1`)!
    assert.equal(actualRead.result?.kind, 'error'); assert.doesNotMatch(JSON.stringify(actualRead.result), /UNAUTHORIZED_SOURCE_BODY_45f9/)
  } else {
    assert.equal(replacement, undefined); assert.equal(ended.workflow!.revision, 1); assert.notEqual(ended.status, 'completed')
    if (mode === 'write' || mode === 'unknown') { assert.equal(sideEffects, 1); assert.equal(await h.text('side-effect.txt'), 'kept-original') }
  }
  await h.engine.shutdown()
  return { mode, status: ended.status, revision: ended.workflow!.revision, originalFailure: ended.workflow!.nodes[oldCheck].status,
    childRuns: 2, saves: 2, replacement: !!replacement }
}

async function verifyPresentationDelivery(mismatchedDestination = false) {
  const pagesFrom = '02-呈现脚本.md', filename = '同一份稿件.glx'
  const finalReply = mismatchedDestination ? '工程已保存，揭示成功。第二步的实际落点与预期不符。' : '交付已保存。'
  const manuscript = ['## 观察水色', '讲者请先停顿。', '```html', '<!doctype html><html><body><h1>先观察水色</h1>',
    '<button onclick="this.hidden=true;document.getElementById(\'hint\').hidden=false">查看提示</button>',
    '<div id="hint" hidden><p aria-label="实验读数">水样呈绿色</p><button data-jump="page-2">检查记录</button></div>',
    '</body></html>', '```', '## 对照记录', '```html', '<!doctype html><html><body><h2>再核对颜色记录</h2></body></html>', '```'].join('\n')
  const checked: ObservationResult[] = [], taskId = workflowTaskIdentity('逐页呈现')
  let target = '', documentId = '', observeCount = 0
  const images = new ObservationImageStore()
  const firstCheck = mismatchedDestination ? 3 : 2
  // Standard HTML owns the reveal. The parent explicitly asks for each click,
  // so both real post-action images must reach it before the follow-up decision.
  const h = await fixture(async (request, turn) => {
    const latest = () => {
      const response = JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)?.content))
      assert.equal(response.kind, 'read', JSON.stringify(response))
      return response.data
    }
    if (turn === 1 && mismatchedDestination)
      return { calls: [{ name: 'file.write', input: { mode: 'create', kind: 'glx-v2', name: filename, content: '' } }] }
    if (turn === firstCheck - 1) {
      if (mismatchedDestination) {
        target = latest().target
        assert.ok(target)
      }
      const slides = target ? { project: target, firstPage: 'index.html', save: true } : { create: filename, save: true }
      return { calls: [{ name: 'workflow', input: { action: 'start', plan: { tasks: [{
        name: '逐页呈现', task: '交付已授权制作的两幕逐页呈现稿。', output: { path: pagesFrom, slides },
      }] } } }] }
    }
    const current = (await h.runs.read(h.runId))!
    const delivery = (suffix: string) => {
      const node = current.workflow?.nodes[taskId + suffix]
      const tool = current.tools.find(item => item.callId === node?.callId)
      assert.equal(tool?.origin, 'host', JSON.stringify(current.tools.map(t => [t.call.name, t.result?.kind === 'error' ? t.result.message : t.state])))
      assert.equal(tool?.result?.kind, 'read', JSON.stringify(tool?.result))
      return tool.result.data as Record<string, unknown>
    }
    const saved = delivery(':save-slides')
    assert.equal(saved.dirty, false)
    assert.equal(saved.status, 'saved')
    if (turn === firstCheck) {
      assert.equal(current.workflow?.status, 'completed')
      if (!target) target = String(delivery(':create-slides').target)
      documentId = String(saved.documentId)
      const adopted = delivery(':slides')
      assert.equal(adopted.status, 'applied')
      assert.equal(adopted.pageCount, 2)
      assert.equal(adopted.revision, saved.savedRevision)
      assert.equal(adopted.documentId, documentId)
      assert.equal(h.host.registry.get(documentId).read().humanEditingBlocked, true)
      return { calls: [{ name: 'view.check', input: { project: target, path: 'index.html', purpose: 'required',
        steps: [{ action: 'click', target: { label: '查看提示' }, expect: { text: '水样呈绿色' } }] } }] }
    }
    if (mismatchedDestination && turn === firstCheck + 3) {
      assert.match(JSON.stringify(latest()), /再核对颜色记录/)
      return { content: finalReply }
    }
    const index = turn - firstCheck - 1
    assert.equal(checked.length, index + 1, JSON.stringify(latest()))
    const observation = checked[index]!
    assert.equal(observation.identity.revision, saved.savedRevision)
    assert.equal(observation.identity.documentId, documentId)
    assert.equal(observation.identity.locationId, index === 0 ? 'start' : 'page-2')
    assert.equal(observation.actionReceipt?.trustedInputDispatched, true)
    assert.ok(observation.image.width > 1 && observation.image.height > 1)
    const result = current.tools.filter(tool => tool.call.name === 'view.check').at(-1)?.result
    assert.equal(result?.kind, 'read', JSON.stringify(result))
    const check = (result.data as { check: ViewCheckReceipt }).check
    const mismatch = index === 1 && mismatchedDestination
    assert.equal(check.status, mismatch ? 'failed' : 'passed', JSON.stringify(check.steps.map(s => [s.target, s.expectation])))
    assert.equal(check.steps[0]?.expectation?.status, mismatch ? 'mismatch' : 'matched')
    assert.equal(check.steps[0]?.target?.label, index === 0 ? '查看提示' : '检查记录')
    const parts = request.messages.filter(message => message.role === 'user')
      .flatMap(message => Array.isArray(message.content) ? message.content : [])
    const caption = parts.findIndex(part => part && typeof part === 'object' && !Array.isArray(part)
      && part.type === 'text' && typeof part.text === 'string' && part.text.startsWith('工具 view.check 的真实画面')
      && part.text.includes(observation.image.resourceId)
      && part.text.includes(`locationId=${observation.identity.locationId}`))
    assert.ok(caption >= 0, `The parent can identify the screenshot from real click ${index + 1}`)
    const expected = await images.read(h.runId, observation.image.resourceId)
    const next = parts[caption + 1]
    let represented: { resourceId: string; mimeType: string; byteLength: number } | undefined
    if (next && typeof next === 'object' && !Array.isArray(next) && next.type === 'text' && typeof next.text === 'string') {
      const facts = JSON.parse(next.text.slice(next.text.indexOf('{')))
      assert.equal(facts.original.digest, 'sha256:' + createHash('sha256').update(expected.bytes).digest('hex'))
      assert.equal(facts.original.mimeType, 'image/png')
      assert.ok(['image/png', 'image/webp'].includes(facts.mimeType))
      represented = facts
    }
    const image = parts[caption + (represented ? 2 : 1)]
    assert.ok(image && typeof image === 'object' && !Array.isArray(image) && image.type === 'image_url')
    const url = (image.image_url as { url: string }).url
    assert.ok(url.startsWith('data:' + (represented?.mimeType ?? 'image/png') + ';base64,'))
    const received = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
    if (represented) {
      assert.equal(represented.byteLength, received.byteLength)
      assert.equal(represented.resourceId, 'model-image:' + createHash('sha256').update(received).digest('hex'))
    } else assert.ok(received.equals(expected.bytes), `Step ${index + 1} must deliver its own screenshot`)
    if (index === 0) {
      assert.ok(observation.elements?.some(element => element.text === '水样呈绿色'))
      return { calls: [{ name: 'view.check', input: { project: target, path: 'index.html', purpose: 'required',
        steps: [{ action: 'click', target: { label: '检查记录' }, expect: { locationId: mismatchedDestination ? 'start' : 'page-2' } }] } }] }
    }
    assert.equal(check.steps[0]?.expectation?.actual, observation.identity.locationId)
    if (mismatch) {
      const report = JSON.stringify(latest())
      assert.match(report, /mismatch|failed/)
      assert.match(report, /page-2/)
      return { calls: [{ name: 'file.read', input: { source: 'project', project: target, path: 'page-2.html' } }] }
    }
    return { content: finalReply }
  }, () => ({ content: manuscript }), host => presentationObservations(host, images, checked, () => { observeCount++ }))
  const ended = await h.run()
  assert.equal(ended.workflow?.status, 'completed')
  if (!mismatchedDestination) assert.equal(ended.status, 'completed')
  const targeted = ended.tools.filter(tool => tool.call.name === 'file.read' && (tool.call.input as { path?: string }).path === 'page-2.html')
  assert.equal(targeted.length, mismatchedDestination ? 1 : 0)
  assert.equal(h.requests.length, 1)
  assert.equal(await h.text(pagesFrom), manuscript)
  const delivery = ended.tools.filter(tool => ['project.edit', 'file.save', 'view.check'].includes(tool.call.name))
  assert.deepEqual(delivery.map(tool => tool.call.name), ['file.save', 'project.edit', 'file.save', 'view.check', 'view.check'])
  assert.ok(publishesArtifact(delivery[0]!))
  assert.equal(observeCount, 2)
  assert.equal(checked.length, 2)
  assert.equal(h.parentRequests, mismatchedDestination ? 6 : 4)
  assert.equal(executionFinalReply(ended), finalReply)
  const [, adopt, save] = delivery
  assert.equal(adopt.result?.kind, 'read')
  assert.equal(save.result?.kind, 'read')
  const applied = adopt.result.data as { status: string; pageCount: number; documentId: string; epoch: string; revision: number }
  // Saving an existing manuscript reissues its handle after the edit. Check
  // the actual bound document, epoch and revision across both creation paths.
  const creation = ended.tools.find(tool => tool.call.name === 'file.write' && (tool.call.input as { kind?: string }).kind === 'glx-v2')
  assert.equal(creation?.result?.kind, 'read')
  const original = creation.result.data as { target: string; documentId: string; epoch: string }
  assert.equal(original.target, target)
  assert.equal(applied.documentId, original.documentId)
  assert.equal(applied.epoch, original.epoch)
  assert.deepEqual(save.hostExpectedDocument, { documentId, epoch: original.epoch, revision: applied.revision })
  const saved = save.result.data as { status: string; savedRevision: number; dirty: boolean }
  assert.equal(saved.savedRevision, 1)
  const session = h.host.registry.get(documentId), current = session.read()
  assert.equal(current.humanEditingBlocked, false)
  const humanEdit = await applyProjectEditToSession(session, { operationId: 'handoff-rename',
    expectedRevision: current.revision, operations: [{ op: 'page.update', pageId: 'start', patch: { title: '我接手后改的标题' } }] },
  { actor: 'human' })
  assert.equal(humanEdit.status, 'applied')
  assert.equal(modelToProjectData(session.read().model).deck.pages[0]!.title, '我接手后改的标题')
  const coldHost = new DocumentHostService(path.join(h.directory, 'cold'))
  cleanups.push(() => closeTestDocuments(coldHost))
  const cold = await coldHost.open(path.join(h.workspaceRoot, filename))
  const project = modelToProjectData(cold.model)
  assert.deepEqual(project.deck.pages.map(page => page.title), ['观察水色', '对照记录'])
  const [first, second] = project.deck.pages
  assert.equal(checked[0]!.identity.locationId, first!.id)
  assert.equal(checked[1]!.identity.locationId, second!.id)
  assert.match(String(project.files[first!.path]), /先观察水色/)
  assert.match(String(project.files[first!.path]), /水样呈绿色/)
  assert.match(String(project.files[second!.path]), /再核对颜色记录/)
  return { pages: applied.pageCount, commit: applied.status, saved: saved.status, revision: saved.savedRevision,
    dirty: saved.dirty, childRequests: h.requests.length, parentRequests: h.parentRequests, humanEdit: humanEdit.status }
}

function presentationObservations(host: DocumentHostService, images: ObservationImageStore,
  checked: ObservationResult[], onObserve: () => void): ObservationServicePort {
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html',
    snapshot: host.internalAPI.read })
  const noHtmlDocument = async (): Promise<never> => { throw new Error('Expected an isolated Published course') }
  const actions = new HtmlActionService({ preview: { automationContext: noHtmlDocument, automationContextForDocument: noHtmlDocument },
    frames: new HtmlActionDesktopPort(), images, published: desktop })
  const views = new ViewObservationService({ snapshot: host.internalAPI.read, images, captureIsolated: desktop.captureIsolated,
    observeInteractive: input => actions.observePublished(input.runId, { ...input, identity: { ...input.identity, projectId: input.projectId } }) })
  return {
    observe: input => { onObserve(); return views.observe(input) },
    actionIdentity: runId => { try { return actions.publishedIdentity(runId) } catch { return null } },
    async click(input) {
      const result = await actions.clickPublished(input.runId, input)
      assert.ok(result.image, 'Each explicit click must capture the rendered page')
      checked.push({ ...result, image: result.image })
      return result
    },
    input: input => actions.inputPublished(input.runId, input),
    readResource: input => views.readResource(input),
    stopRun: async runId => { actions.stopRun(runId); await views.stopRun(runId) },
  }
}

async function main() {
  await app.whenReady()
  const results = []
  try {
    if (process.argv.includes('--presentation-delivery')) {
      await fs.writeFile(process.argv[3], JSON.stringify(await verifyPresentationDelivery(process.argv.includes('--mismatched-destination'))))
      return
    }
    for (const mode of ['safe', 'write', 'unknown', 'stale', 'stop', 'permission'] as const) results.push(await verify(mode))
    await fs.writeFile(process.argv[3], JSON.stringify({ status: 'WORKFLOW_CHECK_REPAIR_OK', results }))
  } finally {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  }
}
if (process.argv.includes('--presentation-delivery')) registerPrivilegedSchemes()
app.on('window-all-closed', () => undefined)
main().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
function briefFor(request: ModelRequest): Brief | undefined {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
  return message ? JSON.parse(String(message.content).slice(String(message.content).indexOf(marker) + marker.length)) as Brief : undefined
}
/** Real Engine, Gateway, file/source owners, native child, job sealing and durable artifact writer. Only the provider is deterministic. */
async function fixture(parentStep: (request: ModelRequest, turn: number) => Reply | Promise<Reply>,
  childStep = (_request: ModelRequest, brief: Brief, turn: number): Reply => turn === 1
    ? { calls: [{ name: 'file.write', input: { path: brief.outputs![0], mode: 'create', content: `real-child:${brief.outputs![0]}` } }] }
    : { content: 'Native child produced its declared file.' }, observations?: (host: DocumentHostService) => ObservationServicePort) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workflow-intent-native-'))
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspaceRoot = path.join(directory, 'workspace'); await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
  cleanups.push(() => closeTestDocuments(host))
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const grants = new Map<string, ToolRunGrant>(), signals = new Map<string, AbortController>()
  const requests: Array<{ request: ModelRequest; brief: Brief }> = [], providerErrors: unknown[] = [], turns = new Map<string, number>()
  let engine!: ExecutionEngine, parentRequests = 0, runId = ''
  const provider: ModelProvider = { async *stream(request) {
    try {
      const brief = briefFor(request)
      if (!brief) { if (++parentRequests > 6) throw new Error('Parent did not terminate'); yield completed(request, await parentStep(request, parentRequests)); return }
      requests.push({ request: structuredClone(request), brief: structuredClone(brief) })
      const turn = (turns.get(brief.replyToParentJob) ?? 0) + 1; turns.set(brief.replyToParentJob, turn)
      if (turn > 4) throw new Error('Fixture child exceeded its declared tool sequence')
      yield completed(request, await childStep(request, brief, turn))
    } catch (error) { providerErrors.push(error); throw error }
  } }
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const fileContext = (runId: string): AgentFileContext => {
    const grant = grants.get(runId)?.fileAccess
    if (!grant?.workspaceRoot) throw new Error('No active authorized workspace')
    return { runId, workspaceRoot: grant.workspaceRoot, permission: grant.permission,
      assemblyRoot: grant.assemblyRoot, readOnlyRoots: grant.assemblyReadRoots,
      boundPaths: Object.values(grant.boundPaths ?? {}), assertActive: () => {
        signals.get(runId)?.signal.throwIfAborted()
        if (!grants.has(runId)) throw new Error('Source run stopped')
      } }
  }
  const deliveries = new DocumentDeliveryService({ documents: { glxSession: id => host.registry.get(id), read: id => host.registry.get(id).drain(),
    readRevision: (id, revision) => host.registry.get(id).readRevision(revision),
    saveWithFact: (...args) => host.saveWithFact(...args), lookupSave: (...args) => host.lookupSave(...args),
    withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory,'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => null,
    writer: { writeNew: async () => { throw Error('Unexpected export') }, inspect: async () => null } })
  host.tools.configureHostServices({ jobs, deliveries, ...(observations ? { observations: observations(host) } : {}),
    beginRun: async grant => { grants.set(grant.runId, structuredClone(grant)); signals.set(grant.runId, new AbortController()) },
    stopRun: runId => { signals.get(runId)?.abort(); grants.delete(runId); files.releaseRun(runId) },
    taskInputs: { freeze: (runId, sources, options = {}) => freezeTaskInputs(sources, {
      assertActive: () => fileContext(runId).assertActive?.(), isMaterial: () => false,
      material: async () => { throw new Error('Fixture does not admit attachments') },
      authorize: source => files.authorizeTaskInput(fileContext(runId), source),
      directory: (source, signal) => files.taskInputDirectory(fileContext(runId), source, signal),
      opened: filename => host.readOpenedTaskInput(filename), disk: source => files.readAuthorizedFile(fileContext(runId), source),
    }, options) },
    artifacts: {
      lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
      preflight: ({ grant, destination }) => host.artifactDeliveries.preflight({ workspaceRoot: grant.fileAccess!.workspaceRoot!,
        assemblyRoot: grant.fileAccess!.assemblyRoot, readOnlyRoots: grant.fileAccess!.assemblyReadRoots,
        permission: grant.fileAccess!.permission, destination }),
      save: ({ grant, operationId, source, bytes, approvedPaths, assertActive }) => host.artifactDeliveries.deliver({
        runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, assemblyRoot: grant.fileAccess!.assemblyRoot,
        readOnlyRoots: grant.fileAccess!.assemblyReadRoots, permission: grant.fileAccess!.permission,
        destination: source.destination, ...artifactDeliverySource(source), bytes,
        approvedTargetPath: approvedPaths?.find(value => path.resolve(value) === path.resolve(grant.fileAccess!.workspaceRoot!, source.destination)), assertActive }),
    },
    delegation: { availability: () => ({ ready: false, reason: 'No external model or Codex runner is used' }),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), resumeNative: input => delegation.resumeNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), message: (...args) => delegation.message(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) },
  })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs, events, artifacts: host.artifactDeliveries,
    collaborationPeers: runId => delegation.collaborationPeers(runId), programmatic: new ProgrammaticToolRunner(new ChromiumProgrammaticRuntime({ preloadPath: process.argv[2] })) })
  cleanups.push(() => engine.shutdown())
  return { directory, workspaceRoot, host, runs, engine, files, delegation, requests, get runId() { return runId }, get parentRequests() { return parentRequests },
    seed: (name: string, content: string) => fs.writeFile(path.join(workspaceRoot, name), content),
    text: (name: string) => fs.readFile(path.join(workspaceRoot, name), 'utf8'),
    exists: (name: string) => fs.stat(path.join(workspaceRoot, name)).then(() => true, () => false),
    async run(plan?: WorkflowPlan) {
      const definition = plan && compileWorkflowPlan(plan)
      const record = await engine.start({ conversationId: 'parent', taskId: 'parent-task', instruction: 'Complete the declared tasks with the explicit materials.',
        selection: observations ? { ...selection, connection: { ...selection.connection,
          capabilities: { ...selection.connection.capabilities, vision: 'supported' } } } : selection,
        documents: [], permission: 'workspace', workspaceRoot, capabilityProfile: 'general', nativeConcurrencyLimit: 2,
        ...(definition ? { workflow: definition } : { orchestration: 'workflow' }) }, undefined, async prepared => { runId = prepared.runId })
      const ended = await engine.wait(record.runId)
      if (providerErrors.length) throw providerErrors[0]
      return ended
    },
  }
}
