import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { app } from 'electron'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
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
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import { ChromiumProgrammaticRuntime } from '../../src/main/workbench/execution/ProgrammaticToolRuntime'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import { validateWorkflowState } from '../../src/main/workbench/execution/workflowGraph'
import { LangGraphWorkflowHost } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { compileWorkflowPlan, workflowTaskIdentity, type WorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import { artifactDeliverySource, delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { AgentFileContext } from '../../src/core/tools/AgentFileTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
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
      assert.equal(record.tools.filter(tool => tool.call.name === 'artifact.save').length, 2)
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
  assert.equal(ended.tools.filter(tool => tool.call.name === 'artifact.save').length, 2)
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
  const manuscript = ['## 观察水色', '讲者请先停顿。', '```html', '<h1>先观察水色</h1>',
    '<p data-guoling-reveal="显色判读" aria-label="实验读数">水样呈绿色</p>',
    '<button data-guoling-nav="step.next">检查记录</button>', '```',
    '## 对照记录', '```html', '<h2>再核对颜色记录</h2>', '```'].join('\n')
  const checked: ObservationResult[] = [], taskId = workflowTaskIdentity('逐页呈现')
  let target = '', documentId = '', observeCount = 0
  const images = new ObservationImageStore()
  const h = await fixture(async (request, turn) => {
    if (turn === 1 && !mismatchedDestination) return { calls: [{ name: 'workflow', input: { action: 'start', plan: { tasks: [{
      name: '逐页呈现', task: '交付已授权制作的两幕逐页呈现稿。', output: { path: pagesFrom, slides: { create: filename, save: true } },
      skills: ['orchestrate-courseware#references/presentation-script.md'] }] } } }] }
    if (turn === 1) return { calls: [{ name: 'file.create', input: { kind: 'course-v10', name: filename } }] }
    if (mismatchedDestination && turn === 2) {
      const response = JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)!.content))
      assert.equal(response.kind, 'read', JSON.stringify(response))
      assert.ok(response.data.course, JSON.stringify(response))
      const firstPage = response.data.course.surfaces[0].path
      target = response.data.target
      documentId = response.data.documentId
      return { calls: [{ name: 'workflow', input: { action: 'start', plan: { tasks: [{ name: '逐页呈现', task: '交付已授权制作的两幕逐页呈现稿。',
        output: { path: pagesFrom, slides: { project: target, firstPage, save: true } },
        skills: ['orchestrate-courseware#references/presentation-script.md'] }] } } }] }
    }
    if (mismatchedDestination && turn === 4) {
      const last = request.messages.findLast(message => message.role === 'tool')
      const result = JSON.parse(String(last?.content))
      assert.equal(result.kind, 'read', JSON.stringify(result))
      return { content: finalReply }
    }
    assert.equal(turn, mismatchedDestination ? 3 : 2, 'First parent request after playback checks')
    const current = (await h.runs.read(h.runId))!
    if (!mismatchedDestination) {
      const creation = current.tools.find(tool => tool.call.name === 'file.create')
      assert.equal(creation?.origin, 'host')
      assert.equal(creation?.result?.kind, 'read')
      const created = creation.result.data as { documentId: string; target: string }
      documentId = created.documentId
      target = created.target
    }
    const saved = current.tools.find(tool => tool.call.name === 'file.save')
    assert.equal(saved?.result?.kind, 'read', JSON.stringify(current.tools.map(tool => [tool.call.name,
      tool.result?.kind === 'error' ? tool.result.message : tool.state])))
    const workflowMessage = request.messages.findLast(message => typeof message.content === 'string' && message.content.startsWith('当前 Workflow 结果'))
    assert.ok(workflowMessage)
    const facts = JSON.parse(String(workflowMessage.content).split('\n').slice(1).join('\n'))
    const adopt = facts.results[taskId + ':slides']
    assert.ok(adopt.sourceId)
    assert.deepEqual(adopt.output, { commit: 'committed', usability: 'usable', pageCount: 2, diagnosticCount: 0, errorCount: 0,
      playbackChecks: { reveal: { available: true, mode: 'reveal' }, choice: { available: false } } })
    assert.equal(facts.results[taskId + ':save-slides'].output.data.dirty, false)
    const reveal = facts.results[taskId + ':check-reveal']
    assert.ok(reveal?.sourceId, JSON.stringify(facts))
    assert.equal(reveal.output.status, mismatchedDestination ? 'failed' : 'passed', JSON.stringify({ result: reveal.output,
      input: current.tools.find(tool => tool.call.name === 'view.check')?.call.input,
      observed: checked.map(value => ({ location: value.identity.locationId, state: value.identity.stateId,
        elements: value.elements?.map(item => [item.tag, item.role, item.label, item.text]) })) }))
    assert.deepEqual(reveal.output.steps.map((step: ViewCheckReceipt['steps'][number]) => [step.index, step.target?.label, step.expectation?.status]),
      [[0, '检查记录', 'matched'], [1, '检查记录', mismatchedDestination ? 'mismatch' : 'matched']])
    assert.equal(facts.nodes.find((node: { id: string }) => node.id === taskId + ':check-choice')?.status, 'skipped')
    const revealed = checked[0]!
    assert.equal(revealed.identity.revision, facts.results[taskId + ':save-slides'].output.data.savedRevision)
    assert.equal(revealed.identity.documentId, documentId)
    assert.equal(h.host.registry.get(documentId).read().humanEditingBlocked, true)
    const parts = request.messages.filter(message => message.role === 'user')
      .flatMap(message => Array.isArray(message.content) ? message.content : [])
    assert.ok(revealed.identity.stateId, 'The representative action frame is the new revealed state')
    assert.ok(revealed.image.width > 1 && revealed.image.height > 1)
    const decision = request.messages.filter(message => message.role === 'user' && typeof message.content === 'string')
      .map(message => message.content).join('\n')
    if (mismatchedDestination) {
      assert.equal(reveal.output.steps[1].expectation.actual, checked[1]!.identity.locationId)
      assert.match(decision, /播放检查仍有待核对步骤/)
      assert.match(decision, /已匹配的步骤.{0,15}原实测/)
      assert.match(decision, /观察水色\.json.{0,30}第 2 步.{0,12}检查记录/)
      assert.doesNotMatch(decision, /正常最终回复.{0,12}交付文件/)
    } else {
      assert.match(decision, /本轮.{0,12}内容与视觉判断/)
      assert.match(decision, /正常最终回复.{0,12}交付文件/)
    }
    for (const [index, observation] of (mismatchedDestination ? checked : [revealed]).entries()) {
      const caption = parts.findIndex(part => part && typeof part === 'object' && !Array.isArray(part)
        && part.type === 'text' && typeof part.text === 'string' && part.text.startsWith('工具 view.check 的真实画面')
        && part.text.includes(observation.image.resourceId)
        && part.text.includes(`check.steps[${index}]`))
      assert.ok(caption >= 0, `The parent can identify the screenshot from real click ${index + 1}`)
      const expected = await images.read(h.runId, observation.image.resourceId)
      const next = parts[caption + 1]
      let represented: string | undefined
      if (next && typeof next === 'object' && !Array.isArray(next) && next.type === 'text' && typeof next.text === 'string') {
        const facts = JSON.parse(next.text.slice(next.text.indexOf('{')))
        assert.equal(facts.original.digest, 'sha256:' + createHash('sha256').update(expected.bytes).digest('hex'))
        represented = facts.resourceId
      }
      const image = parts[caption + (represented ? 2 : 1)]
      assert.ok(image && typeof image === 'object' && !Array.isArray(image) && image.type === 'image_url')
      const url = (image.image_url as { url: string }).url
      assert.ok(url.startsWith('data:image/png;base64,'))
      const received = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
      if (represented) assert.equal(represented, 'model-image:' + createHash('sha256').update(received).digest('hex'))
      else assert.ok(received.equals(expected.bytes), `Step ${index + 1} must deliver its own screenshot`)
    }
    if (mismatchedDestination) {
      const applied = current.tools.find(tool => tool.call.name === 'project.apply')!.result
      assert.equal(applied?.kind, 'read')
      const second = (applied.data as { targets: { path: string }[] }).targets[1]!
      return { calls: [{ name: 'project.read', input: { project: target, path: second.path } }] }
    }
    return { content: finalReply }
  }, () => ({ content: manuscript }), host => presentationObservations(host, images, checked, () => { observeCount++ }))
  if (mismatchedDestination) {
    // Only change the fixture's expectation. Both real clicks and their identities, screenshots and receipts are untouched.
    const execute = h.host.tools.execute.bind(h.host.tools)
    h.host.tools.execute = async (...args) => {
      const result = await execute(...args)
      if (args[2].name !== 'project.apply' || result.kind !== 'read') return result
      const copy = structuredClone(result)
      const data = copy.data as { playbackChecks: { reveal: { input: { steps: { expect: { locationId: string } }[] } } } }
      data.playbackChecks.reveal.input.steps[1]!.expect.locationId = data.playbackChecks.reveal.input.steps[0]!.expect.locationId
      return copy
    }
  }
  const ended = await h.run()
  if (mismatchedDestination) {
    const playback = ended.tools.find(tool => tool.call.name === 'view.check')?.result
    assert.equal(playback?.kind, 'read')
    assert.equal((playback.data as { check: ViewCheckReceipt }).check.status, 'failed')
    assert.equal(ended.tools.filter(tool => tool.call.name === 'project.read').length, 1)
  } else {
    assert.equal(ended.status, 'completed')
    assert.equal(ended.workflow?.status, 'completed')
  }
  assert.equal(h.requests.length, 1)
  assert.equal(await h.text(pagesFrom), manuscript)
  const delivery = ended.tools.filter(tool => ['artifact.save', 'project.apply', 'file.save', 'view.check'].includes(tool.call.name))
  assert.deepEqual(delivery.map(tool => [tool.origin, tool.call.name]), [['host', 'artifact.save'], ['host', 'project.apply'], ['host', 'file.save'], ['host', 'view.check']])
  assert.equal(observeCount, 1)
  assert.equal(checked.length, 2)
  assert.equal(h.parentRequests, mismatchedDestination ? 4 : 2)
  assert.equal(executionFinalReply(ended), finalReply)
  const [, adopt, save] = delivery
  assert.equal(adopt.result?.kind, 'read')
  assert.equal(save.result?.kind, 'read')
  assert.equal((adopt.call.input as { project: string }).project, target)
  assert.equal((save.call.input as { target: string }).target, target)
  const applied = adopt.result.data as { commit: string; usability: string; targets: { title: string }[] }
  assert.equal(applied.commit, 'committed')
  assert.equal(applied.usability, 'usable')
  assert.deepEqual(applied.targets.map(page => page.title), ['观察水色', '对照记录'])
  const saved = save.result.data as { status: string; savedRevision: number; dirty: boolean }
  assert.equal(saved.status, 'saved')
  assert.equal(saved.savedRevision, 1)
  assert.equal(saved.dirty, false)
  const session = h.host.registry.get(documentId), current = session.read()
  assert.equal(current.humanEditingBlocked, false)
  assert.equal(current.model.kind, 'course-v10')
  const humanEdit = await session.execute({ documentId, epoch: current.epoch, baseRevision: current.revision, actor: 'human',
    operationId: 'handoff-rename', mutation: { type: 'command', command: captureComponentOperation(current.model.project,
      [{ type: 'surface.title.set', surfaceId: current.model.project.rootIds[0]!, title: '我接手后改的标题' }]) } })
  assert.equal(humanEdit.status, 'applied')
  const cold = await new DocumentHostService(path.join(h.directory, 'cold')).open(path.join(h.workspaceRoot, filename))
  assert.equal(cold.model.kind, 'course-v10')
  const project = cold.model.project
  assert.deepEqual(componentSurfaces(project).map(surface => surface.title), ['观察水色', '对照记录'])
  const [first, second] = componentSurfaces(project)
  assert.equal(first!.presentation!.states[0]!.title, '显色判读')
  assert.equal(checked[0]!.identity.locationId, first!.id)
  assert.equal(checked[0]!.identity.stateId, first!.presentation!.states[0]!.id)
  assert.equal(checked[1]!.identity.locationId, second!.id)
  for (const title of ['先观察水色', '再核对颜色记录'])
    assert.ok(Object.values(project.instances).some(instance => instance.definitionId === 'guoling.text' && instance.name === title))
  return { pages: applied.targets.length, commit: applied.commit, usability: applied.usability, saved: saved.status,
    revision: saved.savedRevision, dirty: saved.dirty, childRequests: h.requests.length, parentRequests: h.parentRequests, humanEdit: humanEdit.status }
}

function presentationObservations(host: DocumentHostService, images: ObservationImageStore,
  checked: ObservationResult[], onObserve: () => void): ObservationServicePort {
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html',
    snapshot: host.internalAPI.read, compilation: host.compilation })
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
      assert.ok(result.image, 'The default slide review must capture each click')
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
if (process.argv.includes('--presentation-delivery')) {
  registerPrivilegedSchemes()
  // The installed editor protocol resolves the renderer bundle relative to its application root.
  const carrierApp = app as typeof app & { setAppPath(root: string): void }
  carrierApp.setAppPath(process.cwd())
}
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
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const grants = new Map<string, ToolRunGrant>(), signals = new Map<string, AbortController>()
  const requests: Array<{ request: ModelRequest; brief: Brief }> = [], providerErrors: unknown[] = [], turns = new Map<string, number>()
  let engine!: ExecutionEngine, parentRequests = 0, runId = ''
  const provider: ModelProvider = { async *stream(request) {
    try {
      const brief = briefFor(request)
      if (!brief) { if (++parentRequests > 5) throw new Error('Parent did not terminate'); yield completed(request, await parentStep(request, parentRequests)); return }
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
  const deliveries = new DocumentDeliveryService({ documents: { read: id => host.registry.get(id).drain(),
    saveWithFact: (...args) => host.saveWithFact(...args), lookupSave: (...args) => host.lookupSave(...args),
    withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory,'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => null, build: { build: async () => { throw Error('Unexpected export') } },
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
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files, provider, runs, events,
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
        documents: [], permission: 'workspace', workspaceRoot, capabilityProfile: 'general', nativeConcurrencyLimit: 2, workflow: definition }, undefined, async prepared => { runId = prepared.runId })
      const ended = await engine.wait(record.runId)
      if (providerErrors.length) throw providerErrors[0]
      return ended
    },
  }
}
