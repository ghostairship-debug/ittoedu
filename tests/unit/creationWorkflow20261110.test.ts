// @vitest-environment node
import { expect, it } from 'vitest'
import { creationWorkflowSchema } from '../../src/core/tools/CreationWorkflowInput'
import { buildCreationWorkflow } from '../../src/main/workbench/execution/creationWorkflow'
import { createWorkflow, readyWorkflowNodes, reviseWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { creationExperienceFlowFacts, creationExperienceObservations } from '../../src/main/workbench/execution/creationExperienceFlow'
import { NavigationControlBindings, observeNavigationBindings } from '../../src/player/behaviors/navigation/navigationControls'
import type { CreationWorkflowIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { TeacherControllerSnapshot } from '../../src/shared/contracts/component-platform/teacherController'

const intent = (): CreationWorkflowIntent => ({ project: 'parent-course-handle',
  design: { mode: 'designed', summary: '由实验结果进入建议；返回时保留预算。', shared: '虚构教学数据，独立原生标题。' },
  pages: [{ name: '实验', path: 'pages/experiment/page.json', task: '制作可修改预算的实验。', materials: ['data.csv'] },
    { name: '建议', path: 'pages/advice/page.json', task: '制作可输入建议的页面。' }] })
const state = (): TeacherControllerSnapshot => ({ locationId: 'experiment', interactive: true,
  scenes: [{ id: 'experiment', name: '实验' }, { id: 'advice', name: '建议' }],
  progress: { sceneIndex: 0, sceneCount: 2, sceneName: '实验', stepIndex: 0, stepCount: 1, stepName: '' },
  zoom: 1, muted: false, fullscreen: false })

it('compiles explicit design and formal independent page production through the existing graph contract', () => {
  const input = creationWorkflowSchema.parse(intent()), before = structuredClone(input)
  const graph = createWorkflow(buildCreationWorkflow(input))
  expect(graph.definition.schemaVersion).toBe(2)
  const workers = graph.definition.nodes.filter(node => node.kind === 'worker')
  expect(workers).toHaveLength(2)
  expect(workers.map(node => node.task)).toEqual(input.pages.map(page => page.task))
  expect(workers[0]!.delegation).toEqual({ delivery: 'document', target: { project: input.project, path: input.pages[0]!.path }, sources: ['data.csv'] })
  expect(workers[1]!.delegation).toEqual({ delivery: 'document', target: { project: input.project, path: input.pages[1]!.path } })
  expect(workers.every(node => node.shared?.includes(input.design.summary) && !node.shared.includes(input.project))).toBe(true)
  expect(readyWorkflowNodes(graph, () => undefined).ready.map(node => node.id)).toEqual(['design'])
  expect(graph.definition.nodes[0]).toMatchObject({ kind: 'tool', call: { name: 'task.note', input: {
    experienceFlow: { target: input.project, mode: input.design.mode, summary: input.design.summary } } } })
  expect(input).toEqual(before)
})

it('allows a finished page to be read and observed while its sibling is still producing', () => {
  const graph = createWorkflow(buildCreationWorkflow(intent()))
  const workers = graph.definition.nodes.filter(node => node.kind === 'worker')
  graph.nodes.design!.status = 'succeeded'
  expect(readyWorkflowNodes(graph, () => undefined).ready.map(node => node.id)).toEqual(workers.map(node => node.id))
  graph.nodes[workers[0]!.id]!.status = 'succeeded'; graph.nodes[workers[1]!.id]!.status = 'running'
  const read = readyWorkflowNodes(graph, () => undefined).ready
  expect(read).toHaveLength(1); expect(read[0]).toMatchObject({ kind: 'tool', call: { name: 'project.read' } })
  graph.nodes[read[0]!.id]!.status = 'succeeded'
  const observation = readyWorkflowNodes(graph, () => undefined).ready
  expect(observation).toHaveLength(1); expect(observation[0]).toMatchObject({ kind: 'tool', call: { name: 'view.observe' } })
  expect(graph.nodes[workers[1]!.id]!.status).toBe('running')
  graph.nodes[workers[1]!.id]!.status = 'succeeded'
  const siblingRead = readyWorkflowNodes(graph, () => undefined).ready.find(node => node.id.endsWith(':read'))!
  graph.nodes[siblingRead.id]!.status = 'succeeded'
  // Both reads finished, yet the single Published preview is selected only once.
  expect(readyWorkflowNodes(graph, () => undefined).ready.map(node => node.id)).toEqual([observation[0]!.id])
  graph.nodes[observation[0]!.id]!.status = 'succeeded'
  expect(readyWorkflowNodes(graph, () => undefined).ready).toHaveLength(1)
  expect(readyWorkflowNodes(graph, () => undefined).ready[0]).toMatchObject({ kind: 'tool', call: { name: 'view.observe' } })
})

it('uses stable name identities during local revision and declines duplicate page writers', () => {
  const input = intent(), original = createWorkflow(buildCreationWorkflow(input))
  const produced = original.definition.nodes.find(node => node.kind === 'worker')!
  original.nodes[produced.id]!.status = 'succeeded'
  const next = reviseWorkflow(original, buildCreationWorkflow({ ...input, pages: [...input.pages].reverse() }), 1, '仅调整未执行顺序')
  expect(next.nodes[produced.id]!.status).toBe('succeeded')
  expect(creationWorkflowSchema.safeParse({ ...input, pages: [input.pages[0], input.pages[0]] }).success).toBe(false)
  expect(creationWorkflowSchema.safeParse({ ...input, pages: [input.pages[0], { ...input.pages[1], path: './pages/experiment/page.json' }] }).success).toBe(false)
  expect(creationWorkflowSchema.safeParse({ ...input, pages: [{ ...input.pages[0], id: 'model-internal-id' }] }).success).toBe(false)
  const longName = '页面内容与交互设计'.repeat(100)
  const long = createWorkflow(buildCreationWorkflow({ ...input, pages: [{ ...input.pages[0]!, name: longName }] }))
  expect(long.definition.nodes.every(node => node.id.length < 100)).toBe(true)
  expect(long.definition.nodes.find(node => node.kind === 'worker')!.label).toBe(longName)
})

it.each(['designed', 'existing', 'open'] as const)('does not turn %s into mandatory navigation or an automatic completion/save', mode => {
  const input = intent(); input.design = { mode, summary: '采用所需的使用方式。' }
  const graph = buildCreationWorkflow(input)
  const calls = graph.nodes.flatMap(node => node.kind === 'tool' ? [node.call.name] : [])
  expect(calls).toEqual(['task.note', 'project.read', 'view.observe', 'project.read', 'view.observe'])
  expect(graph.nodes.some(node => node.kind === 'agent')).toBe(false)
  expect(graph.nodes[0]).toMatchObject({ call: { input: { experienceFlow: { mode } } } })
})

it('projects live bindings separately from fallback and never promotes coverage into a journey result', () => {
  const bindings = new NavigationControlBindings()
  const first = observeNavigationBindings(state(), bindings.read('experiment'))
  expect(first.formalBindings).toEqual([])
  expect(first.hostFallback.supplements).toContain('next')
  let present = true
  const retire = bindings.register({ actions: [{ type: 'scene.next' }], present: () => present }, () => 'experiment')
  const bound = observeNavigationBindings(state(), bindings.read('experiment'))
  expect(bound.hostFallback.supplements).toEqual([])
  expect(bound.formalBindings).toEqual([{ type: 'scene.next' }])
  expect(bound.journeyEvidence).toBe('unverified')
  present = false
  expect(observeNavigationBindings(state(), bindings.read('experiment')).formalBindings).toEqual([])
  expect(observeNavigationBindings(state(), bindings.read('experiment'), { hostNavigationHidden: true })).toMatchObject({
    formalBindings: [], hostFallback: { policy: 'intentionally-hidden', supplements: [] }, journeyEvidence: 'unverified' })
  retire(); bindings.dispose()
})

it('links decisions to original observation/action receipts without laundering stale or unrelated evidence', () => {
  const navigation = observeNavigationBindings(state(), { actions: [{ type: 'scene.next' }] })
  const record = (name: string, callId: string, documentId: string, revision: number, action = false): ExecutionToolRecord => ({
    callId, providerCallId: callId, requestId: 'r', state: 'returned', call: { name, input: {} },
    result: { kind: 'read', data: { source: 'isolated-published', identity: { documentId, epoch: 'e', revision, locationId: 'experiment' }, navigation,
      ...(action ? { actionReceipt: { dispatch: 'dispatched', application: 'applied', goal: 'unverified', observation: 'complete' } } : {}) } } })
  const receipts = [record('view.click', 'clicked', 'work', 2, true), record('view.observe', 'observed', 'work', 2),
    record('task.note', 'claimed', 'work', 3, true), record('view.observe', 'other', 'other-work', 3)]
  const observations = creationExperienceObservations(receipts, 'parent')
  expect(observations.map(item => item.sourceId)).toEqual(['run:parent:tool:clicked', 'run:parent:tool:observed', 'run:parent:tool:other'])
  const choices = [{ documentId: 'work', mode: 'designed' as const, summary: '进入建议。' }]
  const facts = creationExperienceFlowFacts([{ documentId: 'work', kind: 'course-v10', epoch: 'e', revision: 3 }], [], choices, new Map(), observations)
  expect(facts[0]).toMatchObject({ decision: { mode: 'designed' },
    observation: { sourceId: 'run:parent:tool:observed', atCurrentRevision: false, navigation: { formalBindingCount: 1, journeyEvidence: 'unverified' } },
    action: { sourceId: 'run:parent:tool:clicked', atCurrentRevision: false, receipt: { application: 'applied', goal: 'unverified' } } })
  const current = creationExperienceFlowFacts([{ documentId: 'work', kind: 'course-v10', epoch: 'e', revision: 2 }], [], choices, new Map(), observations)
  expect(current[0]!.observation?.atCurrentRevision).toBe(true)
  const reopened = creationExperienceFlowFacts([{ documentId: 'reopened', kind: 'course-v10', epoch: 'new', revision: 2 }], [], choices,
    new Map([['work', 'reopened']]), observations)
  expect(reopened[0]!.observation?.atCurrentRevision).toBe(false)
})
