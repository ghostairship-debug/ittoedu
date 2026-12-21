// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { formalCreationScopeVersion } from '../../src/core/tools/creationReviewScope'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { VisualAnalysisService } from '../../src/main/workbench/execution/VisualAnalysisService'
import { executionAuditWarnings, executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import * as creationWorkflow from '../../src/main/workbench/execution/creationWorkflow'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ObservationResult, ObservationServicePort } from '../../src/shared/workbench/toolPorts'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const selection: ModelSelection = { model: 'creation-no-network', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'unsupported' } } }
function completed(request: ModelRequest, calls: ModelToolCall[] = [], content = '本项候选已提交。'): ModelEvent {
  const toolCalls = calls.map((call, index) => ({ id: request.requestId + '-call-' + index, name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls,
    usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20, raw: { fixture: true } },
    assistant: { role: 'assistant', content,
      ...(calls.length ? { tool_calls: toolCalls.map(value => ({ id: value.id, type: 'function' as const,
        function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
}
function refs(request: ModelRequest): Array<{ target: string; writable: Array<{ target: string }> }> {
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.startsWith('本次固定文档与权限'))!
  return JSON.parse(String(message.content).split('：')[1]!)
}
function brief(request: ModelRequest): { goal: string; replyToParentJob: string; sources: Array<{ path: string }> } | undefined {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const message = request.messages.find(value => typeof value.content === 'string' && value.content.includes(marker))
  return message ? JSON.parse(String(message.content).slice(String(message.content).indexOf(marker) + marker.length)) : undefined
}
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); return { promise, release } }

async function fixture(review = false, loseSnapshotAcknowledgement = false, mutateAfterGate = false,
  interaction?: 'pass' | 'budget' | 'vision-budget' | 'unknown' | 'forbidden' | 'cancel' | 'runtime-repair', loseReviewAcknowledgement = false,
  necessary?: 'repair' | 'unrepaired', continueWritingAfterCreationStop = false, nativePageProjectionTargets = false,
  rejectProgramPathFirst = false, continueFromReceipts = false, consumeFirst: boolean | 'edit-source' | 'edit-result' = false) {
  const manualEdit = typeof consumeFirst === 'string'
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-engine-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  if (loseSnapshotAcknowledgement && !consumeFirst) {
    // Historical graphs lacked the additive formal-storage marker. Reproduce
    // that accepted graph here without changing the current product compiler.
    const compile = creationWorkflow.buildCreationWorkflow
    const legacy = vi.spyOn(creationWorkflow, 'buildCreationWorkflow').mockImplementation((...args) => {
      const definition = compile(...args)
      for (const node of definition.nodes) if (node.kind === 'tool' && node.call.name === 'workflow.candidate')
        delete (node.call.input as Record<string, unknown>).storage
      return definition
    })
    cleanups.push(async () => { legacy.mockRestore() })
  }
  const workspaceRoot = path.join(directory, 'workspace'); await mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const project = createBlankCourseProjectV10('三页可编辑初版')
  const first = testContainerInstance(project, 0); first.name = '第一部分'
  appendRootContainers(project, { id: 'second', kind: 'slide', title: '第二部分', childIds: [] },
    { id: 'third', kind: 'slide', title: '第三部分', childIds: [] })
  const opened = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'draft.glx')
  const filename = path.join(workspaceRoot, 'draft.glx')
  await host.internalAPI.save(opened.documentId, filename)
  const session = host.registry.get(opened.documentId), snapshot = () => session.read()
  const initialFiles = componentProjectFiles(project, { assets: {}, components: {} }).filter(file => file.kind === (nativePageProjectionTargets ? 'page' : 'structure')
    && file.target?.kind === 'container' && file.target.container.kind === 'surface')
  const paths = initialFiles.map(file => file.path)
  const originalTargets = initialFiles.map(file => ({ path: file.path,
    surfaceId: file.target!.kind === 'container' && file.target!.container.kind === 'surface' ? file.target!.container.surfaceId : '' }))
  expect(paths).toHaveLength(3)
  const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const observed: string[] = [], errors: unknown[] = [], turns = new Map<string, number>(), requests: ModelRequest[] = []
  const slow = gate(); cleanups.push(async () => slow.release())
  let engine!: ExecutionEngine, parentTurns = 0, checks = 0, humanAttempts = 0, parentRunId = '', resuming = false, seals = 0
  const preview = new Map<string, ObservationResult>(), previewCalls: Array<{ runId: string; revision: number; liveRevision: number }> = []
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ0sAAAAASUVORK5CYII=', 'base64')
  const visionSelection = { ...selection, model: 'creation-no-network-vision' }
  const parentSelection: ModelSelection = interaction === 'vision-budget' ? { ...selection,
    connection: { ...selection.connection, capabilities: { ...selection.connection.capabilities, vision: 'unsupported' } } } : selection
  const observations: ObservationServicePort = {
    observe: async () => { throw new Error('Checker must use the frozen runtime port') },
    observeFrozen: async input => {
      if (!input.frozenCandidate) throw new Error('Expected explicit frozen checker identity')
      expect(input.runId).not.toBe(parentRunId)
      // This carrier is a deterministic fixture, not an actual browser runtime.
      // Its known failure follows the actual frozen object input, so a repair
      // must commit a new first-page version before a fresh checker can pass.
      const objectId = input.snapshot.model.project.instances[input.locationId]?.childIds?.[0]
      const object = objectId ? input.snapshot.model.project.instances[objectId] : undefined
      const failed = interaction === 'runtime-repair' && input.locationId === first.id && object?.frame?.width !== 720
      const result: ObservationResult = { source: 'isolated-published', frozenCandidate: input.frozenCandidate,
        identity: { documentId: input.snapshot.documentId, epoch: input.snapshot.epoch, revision: input.snapshot.revision,
          locationId: input.locationId, stateId: input.stateId, viewGeneration: input.runId + ':preview' },
        coverage: { width: 1280, height: 720 }, structure: ['可运行的冻结候选'], diagnostics: [],
        ...(interaction === 'runtime-repair' ? { runtimeDiagnostics: failed ? [{ runScopeId: input.runId,
          instanceId: objectId!, inputId: 2, appliedInputId: 1, generation: 1, status: 'failed' as const,
          issues: [{ phase: 'update' as const, impact: 'instance' as const, inputId: 2,
            message: 'Fixture component input requires width 720; current frozen width is ' + object?.frame?.width }] }] : [] } : {}),
        image: { resourceId: input.runId + ':image:' + previewCalls.length, mimeType: 'image/png', byteLength: png.length, width: 1, height: 1 },
        elements: [{ handle: input.runId + ':button', tag: 'button', role: 'button', label: '验证动作', text: '验证动作', editable: false,
          rect: { x: 20, y: 20, width: 100, height: 40 } }] }
      preview.set(input.runId, result)
      previewCalls.push({ runId: input.runId, revision: input.snapshot.revision, liveRevision: snapshot().revision })
      return structuredClone(result)
    },
    actionIdentity: runId => { const value = preview.get(runId); return value ? { ...value.identity, frozenCandidate: value.frozenCandidate } : null },
    click: async input => {
      const before = preview.get(input.runId)!
      expect(input.handle).toBe(input.runId + ':button')
      if (interaction === 'unknown') throw Object.assign(new Error('Dispatched input acknowledgement is unknown'), {
        code: 'html-action-outcome-unknown', frozenCandidate: before.frozenCandidate,
        actionReceipt: { operationId: input.operationId, dispatch: 'dispatched', application: 'unknown', goal: 'unverified', observation: 'failed' } })
      const after = structuredClone(before)
      after.elements = [...(after.elements ?? []), { handle: input.runId + ':response', tag: 'output', role: 'status',
        label: '动作已完成', text: '动作已完成', editable: false, rect: { x: 20, y: 65, width: 100, height: 40 } }]
      return { ...after, actionReceipt: { operationId: input.operationId,
        dispatch: 'dispatched', application: 'applied', goal: 'achieved', observation: 'complete' } }
    },
    input: async () => { throw new Error('No text field in this fixture') },
    readResource: async () => ({ mimeType: 'image/png', bytes: png }),
    stopRun: async runId => { preview.delete(runId) },
  }
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    try {
      if (request.selection.model === visionSelection.model) {
        yield completed(request, [], '冻结候选画面清晰。'); return
      }
      const frozenFact = request.messages.find(message => typeof message.content === 'string'
        && message.content.startsWith('本次候选身份与硬性检查预算'))
      if (frozenFact) {
        checks++; observed.push(interaction ? 'interaction-checker' : 'checker'); slow.release()
        expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
        const fact = JSON.parse(String(frozenFact.content).slice(String(frozenFact.content).indexOf('：') + 1))
        if (!interaction) {
          yield completed(request, [], JSON.stringify({ candidateId: fact.candidateId,
            assessments: [{ check: 'content', verdict: 'pass', issues: [] }] }))
          return
        }
        expect(request.tools!.map(tool => tool.name).sort()).toEqual(['context.read', 'view.check', 'view.observe'])
        const turn = (turns.get(fact.candidateId) ?? 0) + 1; turns.set(fact.candidateId, turn)
        if (interaction === 'cancel') { void engine.stop(parentRunId); yield completed(request, [], '取消后不提交判断。'); return }
        if (interaction === 'vision-budget') {
          yield completed(request, Array.from({ length: 10 }, () => ({ name: 'view.observe', input: { path: fact.scopes[0].path } }))); return
        }
        const batch = interaction === 'pass' || interaction === 'runtime-repair'
        if (batch && turn === 1) {
          yield completed(request, [{ name: 'view.check', input: { path: fact.scopes[0].path, steps: [
            { action: 'click', target: { label: '验证动作', role: 'button' }, expect: { label: '动作已完成', role: 'status' } },
          ] } }]); return
        }
        if (batch && turn === 2 && fact.scopes.length > 1) {
          yield completed(request, [{ name: 'view.observe', input: { path: fact.scopes[1].path } }]); return
        }
        if (interaction === 'budget' || turn === 1) {
          yield completed(request, [{ name: 'view.observe', input: { path: fact.scopes[0].path } }]); return
        }
        if (!batch && turn === 2) {
          if (interaction === 'forbidden') { yield completed(request, [{ name: 'file.write', input: { path: filename, content: 'FORBIDDEN' } }]); return }
          const raw = request.messages.filter(message => message.role === 'tool').at(-1)!
          const data = JSON.parse(String(raw.content)).data
          yield completed(request, [{ name: 'view.check', input: { steps: [{ action: 'click', target: { handle: data.elements[0].handle } }] } }]); return
        }
        const failedRender = interaction === 'runtime-repair' ? request.messages.filter(message => message.role === 'tool')
          .map(message => JSON.parse(String(message.content)).data)
          .find(data => data?.runtimeDiagnostics?.some((value: any) => value.status === 'failed')) : undefined
        yield completed(request, [], JSON.stringify({ candidateId: fact.candidateId,
          assessments: [{ check: 'interaction', verdict: failedRender ? 'blocking' : 'pass', issues: failedRender ? [{
            severity: 'blocking', scope: fact.scopes[0].path, description: '已知组件输入运行失败；只修复第一部分的实际输入。',
            defect: { kind: 'render', target: failedRender.runtimeDiagnostics[0].instanceId, expected: '组件正常呈现',
              evidence: failedRender.image.resourceId },
          }] : [] }] })); return
      }
      if (request.tools?.length === 0) {
        checks++; observed.push('checker'); slow.release()
        expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
        const raw = request.messages[1]!.content
        const source = JSON.parse(typeof raw === 'string' ? raw : String((raw as any[])[0].text))
        const candidate = JSON.parse(source.goal.split('\n')[1])
        expect(source.sources.some((file: any) => file.name.endsWith('__creation_candidate.json'))).toBe(false)
        yield completed(request, [], JSON.stringify({ candidateId: candidate.candidateId,
          assessments: [{ check: 'content', verdict: 'pass', issues: [] }] }))
        return
      }
      const child = brief(request)
      if (!child) {
        const turn = ++parentTurns
        if (rejectProgramPathFirst && turn === 1) {
          yield completed(request, [{ name: 'project.apply', input: { project: refs(request)[0]!.target, path: 'entry.html',
            intent: 'program.set', content: '<main>历史遗留入口程序</main>' } }]); return
        }
        if (rejectProgramPathFirst && turn === 2) {
          yield completed(request, [{ name: 'workflow', input: { action: 'start', preset: 'creation', project: refs(request)[0]!.target,
            design: { mode: 'open', summary: '继续原作品。' }, units: [{ name: '错误目标', task: '不得派发', paths: ['entry.html'] }] } }]); return
        }
        if (rejectProgramPathFirst && turn === 3) {
          const current = await engine.read(parentRunId)
          expect(current?.workflow).toBeUndefined()
          expect(current?.tools.find(tool => tool.call.name === 'workflow')?.result).toMatchObject({ kind: 'error', code: 'workflow-invalid',
            message: expect.stringMatching(/entry\.html.*project\.list.*surface\.add/u) })
          expect(current?.tools.some(tool => tool.origin === 'host')).toBe(false)
        }
        if (turn === (rejectProgramPathFirst ? 3 : 1)) {
          if (resuming) { yield completed(request, [{ name: 'workflow', input: { action: 'resume' } }]); return }
          if (nativePageProjectionTargets) {
            const listed = await host.tools.execute(parentRunId, 'fixture-observe-initial-page-identities', {
              name: 'file.list', input: { source: 'project', project: refs(request)[0]!.target },
            })
            expect(listed.kind).toBe('read')
          }
          yield completed(request, [{ name: 'workflow', input: { action: 'start', preset: 'creation',
            project: refs(request)[0]!.target, design: { mode: 'open', summary: '三个可独立阅读的部分，使用自然阅读顺序。' },
            ...(!manualEdit ? { requirements: { criteria: '各页都有本测试明确要求的可编辑原生完整正文。', checks: [],
              conditions: [{ id: 'body', kind: 'native-text', text: '完整正文', description: '每页原生完整正文' }] } } : {}),
            units: [{ name: '两页成组', task: 'FAST_GROUP', paths: paths.slice(0, 2),
              ...(review ? { review: { criteria: interaction ? '实际操作关键按钮并确认结果，其他部分只需可阅读。' : '正文完整且能独立阅读。',
                checks: [interaction ? 'interaction' : 'content'], maxRepairs: 1 } } : {}) },
              { name: consumeFirst ? '引用首稿' : '独立第三页', task: 'SLOW_PAGE', paths: paths.slice(2),
                ...(consumeFirst ? { after: ['两页成组'] } : {}) }] } }])
        } else {
          if (continueWritingAfterCreationStop) {
            // Reproduce the small-run parent behavior without relying on a
            // cooperative final reply: if called after the bounded stop, the
            // provider attempts one actual P2 write under the parent's grant.
            const current = await engine.read(parentRunId)
            const stop = current?.tools.find(tool => tool.call.name === 'workflow.review-gate'
              && tool.result?.kind === 'read' && (tool.result.data as any)?.next === 'stop')
            expect(stop?.result).toMatchObject({ kind: 'read', data: { verdict: 'blocking', next: 'stop' } })
            if (parentTurns === 2) {
              observed.push('parent:continued-after-creation-stop')
              const target = await host.tools.issueTarget(parentRunId, opened.documentId, { kind: 'course-surface', surfaceId: 'second' })
              yield completed(request, [{ name: 'object.insert', input: { target, kind: 'text',
                text: 'STOP_BOUNDARY_P2_CONTINUATION', width: 700, height: 100, x: 60, y: 400 } }], '继续补做第二页。')
            } else yield completed(request, [], '已保留原失败和刚才的父任务续写。')
            return
          }
          expect(parentTurns).toBe(rejectProgramPathFirst ? 4 : 2)
          if (loseSnapshotAcknowledgement && !resuming) { yield completed(request, [], '封存回执尚未确认，保留原候选等待恢复。'); return }
          if (loseReviewAcknowledgement && !resuming) { yield completed(request, [], '原检查已结束，回执待恢复。'); return }
          if (mutateAfterGate) { yield completed(request, [], '正式内容在检查后改变，未将新版本当成已验交付。'); return }
          if (necessary === 'unrepaired') { yield completed(request, [], '原生正文必要条件仍失败，保留草稿供人工接手。'); return }
          if (interaction && interaction !== 'pass' && interaction !== 'runtime-repair') { yield completed(request, [], '独立检查未通过，保留原候选，不宣称交付合格。'); return }
          if (interaction === 'pass' || interaction === 'runtime-repair') { observed.push('parent:final'); yield completed(request, [], '独立检查与交付状态以原宿主回执为准。'); return }
          const currentRun = await engine.read(parentRunId)
          expect(snapshot().dirty, JSON.stringify({ workflow: currentRun?.workflow, failures: currentRun?.tools.filter(tool => tool.result?.kind === 'error') })).toBe(false)
          // All delegated writers settled. The ordinary parent reply holds no editing lock.
          expect(snapshot().humanEditingBlocked).toBe(false)
          observed.push('parent:final'); yield completed(request, [], '三页已正式保存，可结束生成。')
        }
        return
      }
      expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
      const turn = (turns.get(child.replyToParentJob) ?? 0) + 1; turns.set(child.replyToParentJob, turn)
      if (consumeFirst && child.goal === 'SLOW_PAGE') {
        if (turn === 1) {
          const files = child.sources.map(source => source.path).filter(path => path.startsWith('jobs/'))
          const firstPage = '/' + paths[0]!.replace(/\.json$/, '/')
          const source = files.find(path => path.includes(firstPage) && path.endsWith('.data.json'))
          expect(source).toBeTruthy()
          expect(files.some(path => path.endsWith(paths[2]!) || path.endsWith('.glx'))).toBe(false)
          expect(refs(request)[0]!.writable).toHaveLength(1)
          observed.push('produce:SLOW_PAGE')
          yield completed(request, [{ name: 'file.read', input: { path: source! } }])
        } else if (turn === 2) {
          const data = JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)!.content)).data
          const quote = JSON.parse(data.text).content.inlines[0].text
          yield completed(request, [{ name: 'object.insert', input: { target: refs(request)[0]!.writable[0]!.target,
            kind: 'text', text: '完整正文，引用首稿「' + quote + '」', width: 700, height: 100, x: 60, y: 80 } }])
        } else { expect(turn).toBe(3); yield completed(request) }
        return
      }
      if (continueWritingAfterCreationStop && child.goal === 'SLOW_PAGE') {
        // A separate producer has a known partial outcome, as in the retained
        // sample. Its real failed receipt holds delivery pending; do not fake
        // workflow state or treat a ready Job as a completed child goal.
        if (turn === 1) yield completed(request, [{ name: 'object.insert', input: {
          target: refs(request)[0]!.writable[0]!.target, kind: 'text', text: '不应提交的非法输入', fixtureUnknownInput: true,
        } }])
        else { expect(turn).toBe(2); yield completed(request, [], '本页原输入失败，保留未完成事实。') }
        return
      }
      if (necessary && child.goal !== 'FAST_GROUP' && child.goal !== 'SLOW_PAGE') {
        expect(refs(request)[0]!.writable).toHaveLength(1)
        if (turn === 1) {
          observed.push('necessary-repair:first-page')
          yield completed(request, [{ name: 'object.insert', input: { target: refs(request)[0]!.writable[0]!.target,
            kind: 'text', text: necessary === 'repair' ? '经局部修复的完整正文' : '仍未提供所需内容', width: 700, height: 100, x: 60, y: 240 } }])
        } else { expect(turn).toBe(2); yield completed(request) }
        return
      }
      if (interaction === 'runtime-repair' && child.goal !== 'FAST_GROUP' && child.goal !== 'SLOW_PAGE') {
        expect(refs(request)[0]!.writable).toHaveLength(1)
        const objectPath = paths[0]!.replace(/\.json$/, '') + '/01-文字.data.json'
        if (turn === 1) {
          observed.push('repair:first-page')
          yield completed(request, [{ name: 'file.read', input: { source: 'project', path: objectPath, full: true } }])
        } else if (turn === 2) yield completed(request, [{ name: 'object.update', input: { path: objectPath, properties: { frame: { width: 720 } } } }])
        else {
          expect(turn).toBe(3)
          for (const message of request.messages.filter(message => message.role === 'tool'))
            expect(JSON.parse(String(message.content)).kind, String(message.content)).not.toBe('error')
          yield completed(request)
        }
        return
      }
      if (turn === 1) {
        expect(snapshot().humanEditingBlocked).toBe(true)
        const current = snapshot()
        expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
          operationId: 'human-' + (++humanAttempts), actor: 'human', mutation: { type: 'undo' } }))
          .toMatchObject({ status: 'denied', code: 'generation-in-progress' })
        if (review && child.goal === 'SLOW_PAGE') await slow.promise
        observed.push('produce:' + child.goal)
        const writable = refs(request)[0]!.writable
        yield completed(request, [...writable.flatMap((value, index): ModelToolCall[] => [
          { name: 'object.insert', input: { target: value.target, kind: 'text', text: necessary && child.goal === 'FAST_GROUP' && index === 0
            ? '缺少任务指定的正文内容' : child.goal + ' 完整正文 ' + (index + 1), width: 700, height: 100, x: 60, y: 80 } },
          ...(nativePageProjectionTargets ? [{ name: 'object.insert', input: { target: value.target,
            kind: 'shape', shapeType: 'rectangle', width: 500, height: 80, x: 60, y: 240 } }] : []),
        ]), ...(continueFromReceipts ? [{ name: 'presentation.update', input: {
          target: writable[0]!.target, action: 'add', title: '看见后果',
        } }] : [])])
      } else {
        expect(turn).toBeLessThanOrEqual(continueFromReceipts ? 3 : 2)
        const receipts = request.messages.filter(message => message.role === 'tool').map(message => JSON.parse(String(message.content)))
        for (const receipt of receipts) expect(receipt.kind, JSON.stringify(receipt)).not.toBe('error')
        if (continueFromReceipts && turn === 2) {
          const state = receipts.find(receipt => receipt.states?.length)?.states[0]
          const object = receipts.find(receipt => receipt.products?.length)?.products[0]
          expect(state).toMatchObject({ title: '看见后果', target: expect.any(String) })
          expect(object).toMatchObject({ instanceId: expect.any(String), target: expect.any(String) })
          yield completed(request, [
            { name: 'object.insert', input: { target: state.target, kind: 'text', text: '新的状态对象' } },
            { name: 'object.update', input: { target: object.target, properties: { label: '由插入回执继续编辑' } } },
          ])
          return
        }
        yield completed(request)
      }
    } catch (error) { errors.push(error); slow.release(); throw error }
  } }
  const delegation = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }),
    readonlyRunner: new ReadonlyTaskRunner({ provider, parentSelection: async runId => (await engine.read(runId))?.input.selection ?? null }) })
  const jobs = new HostJobService({ delegation, images: {} as ImageGenerationService })
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => { throw new Error('No export') },
    build: { build: async () => { throw new Error('No export') } },
    writer: { writeNew: async () => { throw new Error('No export') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ deliveries, jobs, ...(interaction ? { observations } : {}),
    delegation: { availability: () => ({ ready: false, reason: 'No external agent' }),
      nativeAvailable: () => true, startManaged: input => delegation.startManaged(input),
      startNative: input => delegation.startNative(input), startReadonly: input => delegation.startReadonly(input),
      startSnapshot: input => delegation.startSnapshot(input), readArtifact: (...args) => delegation.readArtifact(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: runId => delegation.cancelRun(runId) } })
  const visualAnalysis = new VisualAnalysisService({ frozenSelection: async () => visionSelection, provider,
    observation: { readResource: input => host.tools.readObservationResource(input.runId, input.resourceId) } })
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs, events, visualAnalysis })
  const firstEngine = engine
  cleanups.push(async () => { slow.release(); await firstEngine.shutdown() })
  {
    const boundary = engine as unknown as { executeCreationHost(...args: any[]): Promise<any> }
    const execute = boundary.executeCreationHost.bind(boundary)
    vi.spyOn(boundary, 'executeCreationHost').mockImplementation(async (...args) => {
      // The slow producer only demonstrates overlap. A real capture failure
      // must settle normally instead of waiting forever for a checker that
      // cannot start; preserve the original error for the outcome assertions.
      let result
      if (manualEdit && args[1].call.name === 'workflow.review-gate' && args[1].call.input.mode === 'delivery') {
        const current = snapshot(), surface = consumeFirst === 'edit-source' ? first.id : 'third'
        if (current.model.kind !== 'course-v10') throw new Error('Expected editable native project')
        const instanceId = current.model.project.instances[surface]!.childIds![0]!
        expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
          actor: 'human', operationId: 'manual-before-delivery', mutation: { type: 'command', command:
            captureComponentOperation(current.model.project, [{ type: 'data.set', instanceId,
              path: ['content', 'inlines'], value: [{ type: 'text', text: '作者当前定稿' }] }]) } })).toMatchObject({ status: 'applied' })
      }
      try { result = await execute(...args) }
      catch (error) { if (args[1].call.name === 'workflow.candidate') slow.release(); throw error }
      if (args[1].call.name === 'workflow.candidate' && result.kind === 'error') slow.release()
      if (mutateAfterGate && args[1].call.name === 'workflow.review-gate' && args[1].call.input.mode === 'delivery' && result.kind === 'read') {
        const target = await host.tools.issueTarget(parentRunId, opened.documentId, { kind: 'course-surface', surfaceId: first.id })
        const outcome = await host.tools.execute(parentRunId, 'writer-after-delivery-gate', { name: 'object.insert',
          input: { target, kind: 'text', text: '检查之后的另一条真实写入', width: 400, height: 80, x: 80, y: 280 } })
        expect(outcome.kind, JSON.stringify(outcome)).not.toBe('error')
      }
      return result
    })
  }
  let missing: { runId: string; callId: string } | undefined
  let missingReview: { runId: string; callId: string } | undefined
  const seal = host.tools.sealWorkflowSources.bind(host.tools), lookup = host.tools.lookup.bind(host.tools)
  vi.spyOn(host.tools, 'sealWorkflowSources').mockImplementation(async (...args) => {
    seals++
    const reply = await seal(...args)
    if (loseSnapshotAcknowledgement && !missing) {
      missing = { runId: args[0], callId: args[1] }
      const data = reply.kind === 'read' ? reply.data as { job?: string } : undefined
      if (!data?.job) throw new Error('Fixture expected an original snapshot Job')
      expect(await delegation.wait(args[0], data.job, 5000)).toMatchObject({ status: 'ready', candidateComplete: true })
      throw Object.assign(new Error('Original snapshot sealed, acknowledgement temporarily unavailable'), { code: 'tool-outcome-unknown' })
    }
    return reply
  })
  const startReview = host.tools.runFrozenReview.bind(host.tools)
  vi.spyOn(host.tools, 'runFrozenReview').mockImplementation(async (...args) => {
    const reply = await startReview(...args)
    if (loseReviewAcknowledgement && !missingReview) {
      missingReview = { runId: args[0], callId: args[1] }
      const data = reply.kind === 'read' ? reply.data as { job?: string } : undefined
      if (!data?.job) throw new Error('Expected original independent checker Job')
      expect(await delegation.wait(args[0], data.job, 30_000)).toMatchObject({ status: 'ready', candidateComplete: true })
      throw Object.assign(new Error('Original checker finished; acknowledgement temporarily unavailable'), { code: 'tool-outcome-unknown' })
    }
    return reply
  })
  vi.spyOn(host.tools, 'lookup').mockImplementation(async (...args) =>
    !resuming && [missing, missingReview].some(value => value?.runId === args[0] && value.callId === args[1]) ? null : lookup(...args))
  return { directory, filename, snapshot, session, originalTargets, get engine() { return engine }, delegation, runs, events, requests, observed, preview, previewCalls,
    get seals() { return seals },
    get checks() { return checks }, get parentTurns() { return parentTurns },
    async run() {
      const record = await engine.start({ conversationId: 'parent', taskId: 'parent-task', instruction: '完成三页普通初版。',
        selection: parentSelection, ...(interaction === 'vision-budget' ? { visionSelection } : {}),
        workspaceRoot, permission: 'full', nativeConcurrencyLimit: 2, capabilityProfile: 'glx', orchestration: 'workflow',
        documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }],
        inputContext: { id: 'parent-input', capturedAt: Date.now(), instruction: '完成三页普通初版。',
          context: [{ message: { role: 'user', content: 'PARENT_PRIVATE_HISTORY' }, provenance: { kind: 'runtime', id: 'private-parent' } }],
          attachments: [], writeScope: [{ documentId: opened.documentId, targets: [{ kind: 'document' }] }] } }, undefined,
        async record => { parentRunId = record.runId })
      const ended = await engine.wait(record.runId)
      if (interaction) {
        const reportDirectory = process.env.AI_SCRATCH ?? 'output/workflow-efficiency-20261110/interaction-engine-runs'
        await mkdir(reportDirectory, { recursive: true })
        await writeFile(path.join(reportDirectory, interaction + '-' + record.runId + '.json'),
          JSON.stringify({ ended, children: (await runs.list()).filter(record => record.frozenReview) }, null, 2))
      }
      if (errors.length) throw errors[0]
      return ended
    },
    async resume(previous: ExecutionRunRecord) {
      await engine.shutdown()
      resuming = true; parentTurns = 0
      engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
        runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }), visualAnalysis })
      const cold = engine; cleanups.push(() => cold.shutdown())
      const started = await cold.resume(previous.runId, { ...previous.input, taskId: 'resume-original-candidate' },
        async record => { parentRunId = record.runId })
      const ended = await cold.wait(started.runId)
      if (interaction) await writeFile(path.join(process.env.AI_SCRATCH ?? 'output/workflow-efficiency-20261110/interaction-engine-runs',
        interaction + '-resumed-' + started.runId + '.json'), JSON.stringify({ ended,
          children: (await runs.list()).filter(record => record.frozenReview) }, null, 2))
      if (errors.length) throw errors[0]
      return ended
    } }
}

it('rejects a real entry program before admitting the creation graph, allowing the same run to submit valid page paths and save', async () => {
  const h = await fixture(false, false, false, undefined, false, undefined, false, false, true), ended = await h.run()
  expect(ended.status).toBe('completed')
  expect(h.parentTurns).toBe(4)
  expect(ended.workflow?.status).toBe('completed')
  expect((await h.runs.list()).filter(run => run.delegatedBy?.runId === ended.runId)).toHaveLength(2)
  expect(await new CourseV10Driver().load(await readFile(h.filename))).toEqual(h.snapshot().model)
}, 30_000)

it('continues both real native producers from scoped write receipts and saves once without readback or duplicate checks', async () => {
  const h = await fixture(false, false, false, undefined, false, undefined, false, true, false, true)
  const ended = await h.run()
  expect(ended.status).toBe('completed')
  const producers = (await h.runs.list()).filter(run => run.delegatedBy?.runId === ended.runId)
  expect(producers).toHaveLength(2)
  for (const producer of producers) {
    expect(producer.requests).toHaveLength(3)
    expect(producer.tools.map(tool => tool.call.name)).toEqual(expect.arrayContaining(['presentation.update', 'object.insert', 'object.update']))
    expect(producer.tools.some(tool => /^(read|inspect|listChildren|file\.read|project\.(read|list)|view\.)/u.test(tool.call.name))).toBe(false)
  }
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  const saved = await new CourseV10Driver().load(await readFile(h.filename))
  if (saved.kind !== 'course-v10') throw new Error('Expected an editable native GLX file')
  expect(Object.values(saved.project.instances).filter(instance => instance.name === '由插入回执继续编辑')).toHaveLength(2)
  expect(Object.values(saved.project.instances).filter(instance => instance.container?.presentation?.states.some(state => state.title === '看见后果'))).toHaveLength(2)
}, 30_000)

it.each([false, true])('delivers grouped editable GLX via real Engine/Job/Session and returns to an editable saved draft (review=%s)', async review => {
  const h = await fixture(review, false, false, undefined, false, undefined, false, true), ended = await h.run()
  expect(ended.status, JSON.stringify({ issues: executionCompletionIssues(ended), failure: ended.failure, tools: ended.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(ended.workflow?.status, JSON.stringify(ended.tools)).toBe('completed')
  expect(h.parentTurns).toBe(2)
  expect(h.checks).toBe(review ? 1 : 0)
  const state = h.snapshot()
  expect(state).toMatchObject({ humanEditingBlocked: false, dirty: false })
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  expect(disk).toEqual(state.model)
  if (disk.kind !== 'course-v10') throw new Error('Expected editable native project')
  expect(Object.values(disk.project.instances).filter(instance => instance.data && JSON.stringify(instance.data).includes('完整正文'))).toHaveLength(3)
  expect(componentProjectFiles(disk.project, disk.resources).filter(file => file.kind === 'page')).toHaveLength(0)
  const candidates = ended.tools.filter(tool => tool.call.name === 'workflow.candidate')
  expect(candidates).toHaveLength(2)
  for (const tool of candidates) {
    expect(tool.call.input).toMatchObject({ storage: 'document', paths: expect.arrayContaining([expect.stringMatching(/\.html$/)]) })
    expect(tool.result).toMatchObject({ kind: 'read', data: { candidate: { storage: 'document',
      mechanical: { status: 'passed' }, necessary: { verdict: 'pass' }, files: [], evidence: [] } } })
    const candidate = (tool.result as any).data.candidate
    expect(candidate.sourceJob).toBe(ended.workflow!.nodes[candidate.producer]!.jobId)
    expect(candidate.scopes.every((scope: any) => scope.storage === 'document' && scope.files.length === 0)).toBe(true)
    expect(candidate.runtimes).toHaveLength(candidate.scopes.length)
    expect(candidate.runtimes.every((runtime: any) => runtime.file === ''
      && candidate.scopes.some((scope: any) => scope.path === runtime.scope && scope.version === runtime.scopeVersion))).toBe(true)
  }
  const targets = candidates.flatMap(tool => (tool.result as any).data.candidate.scopes)
    .map((scope: any) => ({ path: scope.path, surfaceId: scope.target.container.surfaceId }))
  expect(targets.sort((a, b) => a.path.localeCompare(b.path)))
    .toEqual([...h.originalTargets].sort((a, b) => a.path.localeCompare(b.path)))
  expect(ended.tools.filter(tool => tool.call.name === 'workflow.snapshot')).toHaveLength(0)
  expect(h.seals).toBe(0)
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  expect(h.previewCalls).toHaveLength(0)
  if (review) {
    expect(h.observed.indexOf('checker')).toBeLessThan(h.observed.indexOf('produce:SLOW_PAGE'))
    const child = (await h.runs.list()).find(record => record.frozenReview)!
    expect(child).toMatchObject({ status: 'completed', input: { permission: 'read-only', documents: [] }, tools: [] })
    for (const tamper of ['model-origin', 'different-job']) {
      const altered = structuredClone(ended)
      const gate = altered.tools.find(tool => tool.call.name === 'workflow.review-gate' && (tool.call.input as any).mode === 'review'
        && (tool.call.input as any).review.checks.includes('content'))!
      const node = altered.workflow!.nodes[(gate.call.input as any).replyNode]!
      const receipt = altered.tools.find(tool => tool.callId === node.callId && tool.call.name === 'workflow.interaction-review')!
      expect(receipt).toBeDefined()
      if (tamper === 'model-origin') delete receipt.origin
      else (receipt.result as any).data.job = 'unrelated-job'
      expect(executionCompletionIssues(altered)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'workflow.interaction-review' })]))
    }
  }
  expect(await h.session.execute({ documentId: state.documentId, epoch: state.epoch, baseRevision: state.revision,
    operationId: 'human-after-delivery', actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
}, 30_000)


it.each([false, true])('reads the first formal candidate through after and blocks stale delivery (repaired=%s)', async repaired => {
  const h = await fixture(false, !repaired, false, undefined, false, repaired ? 'repair' : undefined, false, false, false, false, true)
  let ended = await h.run()
  if (!repaired) {
    expect(ended.tools.some(tool => tool.result?.kind === 'error' && tool.result.code === 'creation-snapshot-outcome-unknown')).toBe(true)
    expect(h.observed).not.toContain('produce:SLOW_PAGE')
    ended = await h.resume(ended)
  }
  expect(h.seals).toBe(1)
  expect(h.observed.filter(value => value.startsWith('produce:'))).toEqual(['produce:FAST_GROUP', 'produce:SLOW_PAGE'])
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  const saves = ended.tools.filter(tool => tool.call.name === 'file.save')
  if (repaired) {
    expect(ended.status).toBe('partial')
    expect(ended.tools.some(tool => tool.result?.kind === 'error' && tool.result.code === 'creation-dependency-stale')).toBe(true)
    expect(saves).toHaveLength(0)
    expect(h.snapshot().dirty).toBe(true)
    expect(JSON.stringify(h.snapshot().model)).toContain('引用首稿「缺少任务指定的正文内容」')
    expect(JSON.stringify(h.snapshot().model)).toContain('经局部修复的完整正文')
    expect(JSON.stringify(disk)).not.toContain('引用首稿')
  } else {
    expect(ended.status).toBe('completed')
    expect(saves).toHaveLength(1)
    expect(disk).toEqual(h.snapshot().model)
    expect(JSON.stringify(disk)).toContain('引用首稿「FAST_GROUP 完整正文 1」')
  }
})

it.each(['edit-source', 'edit-result'] as const)('checks consumed pages against the current unchecked draft (%s)', async edit => {
  const h = await fixture(false, false, false, undefined, false, undefined, false, false, false, false, edit)
  const ended = await h.run(), disk = await new CourseV10Driver().load(await readFile(h.filename))
  expect(h.observed.filter(value => value.startsWith('produce:'))).toEqual(['produce:FAST_GROUP', 'produce:SLOW_PAGE'])
  expect(JSON.stringify(h.snapshot().model)).toContain('作者当前定稿')
  const gate = ended.tools.find(tool => tool.call.name === 'workflow.review-gate')!.result
  if (edit === 'edit-source') {
    expect(gate).toMatchObject({ kind: 'error', code: 'creation-dependency-stale', message: expect.stringContaining('第一部分') })
    expect(ended.tools.some(tool => tool.call.name === 'file.save')).toBe(false)
    expect(h.snapshot().dirty).toBe(true)
    expect(JSON.stringify(h.snapshot().model)).toContain('引用首稿「FAST_GROUP 完整正文 1」')
    expect(JSON.stringify(disk)).not.toContain('作者当前定稿')
  } else {
    expect(ended.status).toBe('completed')
    expect(disk).toEqual(h.snapshot().model)
    if (disk.kind !== 'course-v10') throw new Error('Expected editable native project')
    expect(gate).toMatchObject({ kind: 'read', data: { scopes: expect.arrayContaining([
      expect.objectContaining({ path: h.originalTargets[2]!.path, version: formalCreationScopeVersion(disk, 'third') }),
    ]) } })
  }
})

it('recovers a legacy sealed candidate after HTML projection loss through a cold Engine without replaying production or sealing', async () => {
  const h = await fixture(false, true, false, undefined, false, undefined, false, true), first = await h.run()
  expect(first.status).toBe('partial')
  expect(first.tools.some(tool => tool.call.name === 'workflow.candidate' && tool.result?.kind === 'error'
    && tool.result.code === 'creation-snapshot-outcome-unknown')).toBe(true)
  expect(first.tools.filter(tool => tool.call.name === 'workflow.candidate')
    .every(tool => !Object.hasOwn(tool.call.input as object, 'storage'))).toBe(true)
  const produced = h.requests.filter(request => brief(request)).length
  const resumed = await h.resume(first)
  expect(resumed.status, JSON.stringify({ issues: executionCompletionIssues(resumed), workflow: resumed.workflow,
    failures: resumed.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(resumed.workflow?.status).toBe('completed')
  const recovered = resumed.tools.find(tool => tool.call.name === 'workflow.candidate-recover' && tool.result?.kind === 'read')!
  expect(recovered).toBeDefined()
  const candidate = (recovered.result as any).data.candidate
  expect(candidate.storage).toBeUndefined()
  expect(candidate.files.length).toBeGreaterThan(0)
  for (const scope of candidate.scopes) {
    expect(scope.path).toMatch(/\.html$/)
    expect(h.originalTargets).toContainEqual({ path: scope.path, surfaceId: scope.target.container.surfaceId })
  }
  expect(h.requests.filter(request => brief(request))).toHaveLength(produced)
  expect(h.seals).toBe(2)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  expect(disk).toEqual(h.snapshot().model)
  if (disk.kind !== 'course-v10') throw new Error('Expected editable native project')
  expect(componentProjectFiles(disk.project, disk.resources).filter(file => file.kind === 'page')).toHaveLength(0)
  expect(Object.values(disk.project.instances).filter(instance => instance.data && JSON.stringify(instance.data).includes('完整正文'))).toHaveLength(3)
}, 40_000)

it('keeps original page aliases through a bounded native repair after the HTML projection disappears', async () => {
  const h = await fixture(false, false, false, undefined, false, 'repair', false, true), ended = await h.run()
  expect(ended.status, JSON.stringify(ended.tools.filter(tool => tool.result?.kind === 'error'))).toBe('completed')
  expect(h.observed.filter(value => value === 'necessary-repair:first-page')).toHaveLength(1)
  const repair = ended.tools.find(tool => tool.call.name === 'delegate.agent' && (tool.call.input as any).role === 'repair')!
  expect((repair.call.input as any).target.path).toMatch(/\.html$/)
  expect(repair.hostTaskTargets).toHaveLength(1)
  expect(repair.hostTaskTargets![0]).toMatchObject({ path: (repair.call.input as any).target.path,
    documentId: h.snapshot().documentId, epoch: h.snapshot().epoch, target: { kind: 'container', container: { kind: 'surface' } } })
  const candidates = ended.tools.filter(tool => tool.call.name === 'workflow.candidate')
  expect(candidates).toHaveLength(3)
  for (const tool of candidates) {
    expect(tool.result?.kind, JSON.stringify(tool.result)).toBe('read')
    expect((tool.result as any).data.candidate.scopes.every((scope: any) => scope.path.endsWith('.html'))).toBe(true)
  }
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
  expect(await new CourseV10Driver().load(await readFile(h.filename))).toEqual(h.snapshot().model)
}, 40_000)


it('does not save an unreviewed newer version written after the delivery gate', async () => {
  const h = await fixture(false, false, true), ended = await h.run()
  expect(ended.status).toBe('partial')
  expect(ended.workflow?.nodes['delivery:gate'].status).toBe('succeeded')
  expect(ended.workflow?.nodes['delivery:save'].status).not.toBe('succeeded')
  const save = ended.tools.find(tool => tool.call.name === 'file.save')!
  expect(save.hostExpectedDocument).toBeDefined()
  expect((save.call.input as any).expected).toBeUndefined()
  expect(save.result?.kind, JSON.stringify(save.result)).toBe('error')
  expect(h.snapshot()).toMatchObject({ dirty: true, humanEditingBlocked: false })
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  if (disk.kind !== 'course-v10') throw new Error('Expected editable native project')
  expect(JSON.stringify(disk.project)).not.toContain('检查之后的另一条真实写入')
}, 30_000)

it('runs one bounded independent interaction checker through the original Engine, Job and frozen Gateway without formal write authority', async () => {
  const h = await fixture(true, false, false, 'pass'), ended = await h.run()
  expect(ended.status, JSON.stringify({ issues: executionCompletionIssues(ended), tools: ended.tools })).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  const child = (await h.runs.list()).find(record => record.frozenReview)!
  expect(child.status).toBe('completed')
  expect(child.input.permission).toBe('read-only')
  expect(child.input.documents).toEqual([])
  expect(child.frozenReview?.budgetExhausted).not.toBe(true)
  expect(child.tools.map(tool => tool.call.name)).toEqual(['view.check', 'view.observe'])
  expect(h.checks).toBe(3)
  expect(h.observed.indexOf('interaction-checker')).toBeLessThan(h.observed.indexOf('produce:SLOW_PAGE'))
  const review = ended.tools.find(tool => tool.call.name === 'workflow.review-gate' && (tool.call.input as any).mode === 'review')!
  expect(review.result).toMatchObject({ kind: 'read', data: { verdict: 'pass', next: 'accept',
    hostReview: { childRunId: child.runId, candidateId: child.frozenReview!.candidateId } } })
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
  expect(h.preview.size).toBe(0)
  expect(h.previewCalls).toHaveLength(2)
  expect(h.previewCalls.some(call => call.liveRevision > call.revision)).toBe(true)
  await expect(h.engine.resume(child.runId, child.input)).rejects.toThrow('不能冷恢复或重放')
}, 40_000)

it('consumes a known frozen runtime defect through one scoped repair and a new independent check before saving', async () => {
  const h = await fixture(true, false, false, 'runtime-repair'), ended = await h.run()
  expect(ended.status, JSON.stringify({ issues: executionCompletionIssues(ended), workflow: ended.workflow,
    failures: ended.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(ended.workflow?.status).toBe('completed')
  const children = await h.runs.list(), checkers = children.filter(record => record.frozenReview)
  expect(checkers).toHaveLength(2)
  const first = checkers.find(record => record.frozenReview!.scopes.length === 2)!
  const repaired = checkers.find(record => record.frozenReview!.scopes.length === 1)!
  expect(first.status).toBe('completed'); expect(repaired.status).toBe('completed')
  expect(first.requests).toHaveLength(3); expect(repaired.requests).toHaveLength(2)
  expect(first.frozenReview!.candidateId).not.toBe(repaired.frozenReview!.candidateId)
  expect(repaired.frozenReview!.scopes[0]!.path).toBe(first.frozenReview!.scopes[0]!.path)
  expect(repaired.frozenReview!.scopes[0]!.version).not.toBe(first.frozenReview!.scopes[0]!.version)
  expect(executionCompletionIssues(first)).toEqual([])
  expect(executionAuditWarnings(first)).toEqual(expect.arrayContaining([expect.objectContaining({ name: '组件运行' })]))
  expect(executionCompletionIssues({ ...first, frozenReview: undefined })).toEqual(expect.arrayContaining([expect.objectContaining({ name: '组件运行' })]))
  const allGates = ended.tools.filter(tool => tool.call.name === 'workflow.review-gate' && (tool.call.input as any).mode === 'review')
  expect(allGates).toHaveLength(3)
  const reviewGates = allGates.filter(tool => (tool.result as any)?.data.hostReview)
  expect(allGates.find(tool => !(tool.result as any)?.data.hostReview)?.result)
    .toMatchObject({ kind: 'read', data: { verdict: 'pass', next: 'accept', checked: [] } })
  expect(reviewGates).toHaveLength(2)
  expect(reviewGates[0]!.result).toMatchObject({ kind: 'read', data: { verdict: 'blocking', next: 'repair',
    repairTarget: { paths: [first.frozenReview!.scopes[0]!.path] }, hostReview: { childRunId: first.runId } } })
  expect(reviewGates[1]!.result).toMatchObject({ kind: 'read', data: { verdict: 'pass', next: 'accept', hostReview: { childRunId: repaired.runId } } })
  const repairs = children.filter(record => record.delegatedBy && !record.frozenReview && record.tools.some(tool => tool.call.name === 'object.update'))
  expect(repairs).toHaveLength(1)
  expect(repairs[0]!.input.documents[0]!.writable).toHaveLength(1)
  expect(repairs[0]!.tools.map(tool => tool.call.name)).toEqual(['file.read', 'object.update'])
  expect(repairs[0]!.tools[1]!.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(h.observed.filter(value => value === 'repair:first-page')).toHaveLength(1)
  expect(h.previewCalls).toHaveLength(3) // First two scopes, then only the repaired scope.
  expect(h.checks).toBe(5); expect(h.seals).toBe(0)
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(1)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
  const disk = await new CourseV10Driver().load(await readFile(h.filename))
  if (disk.kind !== 'course-v10') throw new Error('Expected editable project')
  expect(disk.project.rootIds.map(id => disk.project.instances[disk.project.instances[id]!.childIds![0]!]!.frame!.width)).toEqual([720, 700, 700])
  expect(h.preview.size).toBe(0)
}, 40_000)

it.each(['budget', 'vision-budget', 'unknown', 'forbidden'] as const)('keeps an incomplete frozen interaction check unqualified (%s)', async mode => {
  const h = await fixture(true, false, false, mode), ended = await h.run()
  expect(ended.status).toBe('partial')
  expect(ended.workflow?.status).toBe('paused')
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(0)
  const child = (await h.runs.list()).find(record => record.frozenReview)!
  expect(child.status).not.toBe('completed')
  expect(child.input.documents).toEqual([])
  expect(h.snapshot()).toMatchObject({ dirty: true, humanEditingBlocked: false })
  expect(h.preview.size).toBe(0)
  if (mode === 'budget' || mode === 'vision-budget') {
    expect(child.requests).toHaveLength(child.frozenReview!.limits.requests)
    expect(child.frozenReview!.budgetExhausted).toBe(true)
    if (mode === 'vision-budget') {
      expect(child.requests.filter(request => request.kind === 'visual-analysis')).toHaveLength(7)
      expect(h.requests.filter(request => request.selection.model === 'creation-no-network-vision')).toHaveLength(7)
      expect(h.checks).toBe(1)
    }
  } else if (mode === 'unknown') {
    const checks = child.tools.filter(tool => tool.call.name === 'view.check')
    expect(checks).toHaveLength(1)
    expect(checks[0]!.result).toMatchObject({ kind: 'read', data: { actionReceipt: { application: 'unknown' },
      check: { steps: [{ index: 0, result: { kind: 'error', code: 'html-action-outcome-unknown',
        data: { frozenCandidate: { candidateId: child.frozenReview!.candidateId }, actionReceipt: { application: 'unknown' } } } }] } } })
  } else {
    expect(child.tools.find(tool => tool.call.name === 'file.write')?.result).toMatchObject({ kind: 'error', code: 'frozen-review-tool-not-authorized' })
    expect((await new CourseV10Driver().load(await readFile(h.filename))).kind).toBe('course-v10')
    expect(child.tools.some(tool => tool.result?.kind === 'document-operation')).toBe(false)
  }
}, 40_000)

it('recovers the original completed interaction Job after a lost acknowledgement without replaying the checker or preview actions', async () => {
  const h = await fixture(true, false, false, 'pass', true), first = await h.run()
  expect(first.status).toBe('partial')
  expect(first.tools.some(tool => tool.call.name === 'workflow.interaction-review' && tool.result?.kind === 'error'
    && tool.result.code === 'creation-review-outcome-unknown')).toBe(true)
  const beforeChildren = (await h.runs.list()).filter(record => record.frozenReview)
  expect(beforeChildren).toHaveLength(1)
  expect(beforeChildren[0]!.status).toBe('completed')
  const requestCount = h.checks, previewCount = h.previewCalls.length, produced = h.requests.filter(request => brief(request)).length
  const resumed = await h.resume(first)
  expect(resumed.status, JSON.stringify({ issues: executionCompletionIssues(resumed), failure: resumed.failure,
    workflowStatus: resumed.workflow?.status, nodes: resumed.workflow?.nodes,
    errors: resumed.tools.filter(tool => tool.result?.kind === 'error') })).toBe('completed')
  expect(resumed.workflow?.status).toBe('completed')
  expect((await h.runs.list()).filter(record => record.frozenReview).map(record => record.runId)).toEqual(beforeChildren.map(record => record.runId))
  expect(h.checks).toBe(requestCount)
  expect(h.previewCalls).toHaveLength(previewCount)
  expect(h.requests.filter(request => brief(request))).toHaveLength(produced)
  expect(h.seals).toBe(0)
  expect(h.snapshot()).toMatchObject({ dirty: false, humanEditingBlocked: false })
}, 40_000)

it('cancels the same independent checker Job and closes its preview before human editing unlocks', async () => {
  const h = await fixture(true, false, false, 'cancel'), ended = await h.run()
  expect(ended.status).toBe('stopped')
  expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(0)
  expect(h.snapshot().humanEditingBlocked).toBe(false)
  expect(h.preview.size).toBe(0)
  const child = (await h.runs.list()).find(record => record.frozenReview)!
  expect(child.status).toBe('stopped')
}, 40_000)

it.each(['repair', 'unrepaired'] as const)('consumes task-level required native content despite omitted producer declarations (%s)', async necessary => {
  const h = await fixture(false, false, false, undefined, false, necessary), ended = await h.run()
  expect(h.observed.filter(value => value === 'necessary-repair:first-page')).toHaveLength(1)
  expect(h.checks).toBe(0)
  const candidates = ended.tools.filter(tool => tool.call.name === 'workflow.candidate' && tool.result?.kind === 'read')
    .map(tool => (tool.result as any).data.candidate)
  const failed = candidates.find(candidate => candidate.necessary.verdict === 'blocking')
  expect(failed).toBeTruthy()
  expect(failed.necessary.assessments.some((item: any) => item.verdict === 'blocking')).toBe(true)
  const repaired = candidates.find(candidate => candidate.producer.includes(':repair:1'))
  expect(repaired.scopes).toHaveLength(1)
  expect(repaired.scopes[0].version).not.toBe(failed.scopes.find((scope: any) => scope.path === repaired.scopes[0].path).version)
  expect(h.snapshot().humanEditingBlocked).toBe(false)
  if (necessary === 'repair') {
    expect(ended.status, JSON.stringify(executionCompletionIssues(ended))).toBe('completed')
    expect(h.snapshot().dirty).toBe(false)
    expect(repaired.necessary.verdict).toBe('pass')
    expect(ended.tools.find(tool => tool.call.name === 'workflow.review-gate' && (tool.call.input as any).mode === 'delivery')?.result)
      .toMatchObject({ kind: 'read', data: { quality: 'necessary-conditions-passed' } })
  } else {
    expect(ended.status).toBe('partial')
    expect(ended.tools.filter(tool => tool.call.name === 'file.save')).toHaveLength(0)
    expect(executionCompletionIssues(ended).some(issue => issue.code === 'creation-quality-unverified')).toBe(true)
    const current = h.snapshot()
    expect(await h.session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: 'human-takeover-after-quality-failure', actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect(failed.necessary.verdict).toBe('blocking')
  }
}, 40_000)

it('settles bounded creation stop before a parent provider can continue writing P2', async () => {
  const h = await fixture(false, false, false, undefined, false, 'unrepaired', true)
  const ended = await h.run(), children = (await h.runs.list()).filter(run => run.delegatedBy)
  const stops = ended.tools.filter(tool => tool.call.name === 'workflow.review-gate'
    && tool.result?.kind === 'read' && (tool.result.data as any)?.next === 'stop')
  const continuationWrites = ended.tools.filter(tool => tool.call.name === 'object.insert'
    && JSON.stringify(tool.call.input).includes('STOP_BOUNDARY_P2_CONTINUATION'))
  const beforeUndo = h.snapshot(), beforeProject = JSON.stringify(beforeUndo.model)
  const timing = await h.events.readTiming(ended.input.conversationId, ended.input.taskId)
  const writer = timing.filter(mark => mark.runId === ended.runId && mark.stage.startsWith('writer.settlement.'))
  const undo = await h.session.execute({ documentId: beforeUndo.documentId, epoch: beforeUndo.epoch,
    baseRevision: beforeUndo.revision, operationId: 'human-takeover-after-bounded-creation-stop', actor: 'human', mutation: { type: 'undo' } })
  const directory = process.env.AI_SCRATCH ?? 'output/creation-remediation-20261111/creation-stop-lifecycle'
  await mkdir(directory, { recursive: true })
  const evidence = path.join(directory, 'engine-' + Date.now() + '-' + ended.runId + '.json')
  await writeFile(evidence, JSON.stringify({ ended, children, parentTurns: h.parentTurns,
    parentAfterStopAttempted: h.observed.includes('parent:continued-after-creation-stop'), continuationWrites,
    stopReceipts: stops, timing, beforeUndo: { revision: beforeUndo.revision, dirty: beforeUndo.dirty,
      humanEditingBlocked: beforeUndo.humanEditingBlocked, hasP2Continuation: beforeProject.includes('STOP_BOUNDARY_P2_CONTINUATION') },
    undo, afterUndo: { revision: h.snapshot().revision, humanEditingBlocked: h.snapshot().humanEditingBlocked },
    qualityT1: null, deterministicProvider: true, externalModelRequests: 0 }, null, 2) + '\n', { flag: 'wx' })
  console.info('CREATION_STOP_EVIDENCE ' + evidence)
  expect(stops).toHaveLength(1)
  expect(stops[0]!.result).toMatchObject({ kind: 'read', data: { verdict: 'blocking', next: 'stop' } })
  expect(h.observed.filter(value => value === 'necessary-repair:first-page')).toHaveLength(1)
  expect(children.some(child => child.status === 'partial')).toBe(true)
  expect.soft(h.parentTurns, 'The accepted creation stop must settle before requesting the parent provider again').toBe(1)
  expect.soft(continuationWrites, 'No raw P2 write may start after bounded creation has stopped').toHaveLength(0)
  expect.soft(beforeProject).not.toContain('STOP_BOUNDARY_P2_CONTINUATION')
  expect(ended.status).toBe('partial')
  expect(ended.workflow?.status).toBe('paused')
  expect(ended.workflow?.nodes['delivery:gate'].status).toBe('pending')
  expect(ended.workflow?.nodes['delivery:save'].status).toBe('pending')
  expect(ended.tools.some(tool => tool.call.name === 'file.save')).toBe(false)
  expect(executionCompletionIssues(ended).some(issue => issue.code === 'creation-quality-unverified')).toBe(true)
  expect(beforeUndo).toMatchObject({ dirty: true, humanEditingBlocked: false })
  expect(writer.map(mark => mark.stage)).toEqual(['writer.settlement.started', 'writer.settlement.finished'])
  expect(writer[1]!.clockInstanceId).toBe(writer[0]!.clockInstanceId)
  expect(writer[1]!.monotonicMs).toBeGreaterThanOrEqual(writer[0]!.monotonicMs)
  expect(undo).toMatchObject({ status: 'applied' })
  expect(h.snapshot().humanEditingBlocked).toBe(false)
}, 40_000)
