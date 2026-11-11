// @vitest-environment node
import { expect, it } from 'vitest'
import { creationWorkflowSchema } from '../../src/core/tools/CreationWorkflowInput'
import { buildCreationWorkflow, creationTaskContract, validateCreationTaskContract } from '../../src/main/workbench/execution/creationWorkflow'
import { createWorkflow, readyWorkflowNodes, reviseWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { creationExperienceFlowFacts, creationExperienceObservations } from '../../src/main/workbench/execution/creationExperienceFlow'
import { NavigationControlBindings, observeNavigationBindings } from '../../src/player/behaviors/navigation/navigationControls'
import type { CreationWorkflowIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { TeacherControllerSnapshot } from '../../src/shared/contracts/component-platform/teacherController'

const intent = () => ({ project: 'parent-course-handle',
  design: { mode: 'designed', summary: '由实验结果进入建议；返回时保留预算。', shared: '虚构教学数据，独立原生标题。' },
  pages: [{ name: '实验', path: 'pages/experiment/page.json', task: '制作可修改预算的实验。', materials: ['data.csv'] },
    { name: '建议', path: 'pages/advice/page.json', task: '制作可输入建议的页面。' }] } satisfies CreationWorkflowIntent)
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
  expect(workers.map(node => node.task)).toEqual(input.pages!.map(page => page.task))
  expect(workers[0]!.delegation).toEqual({ delivery: 'document', role: 'producer', target: { project: input.project, path: input.pages![0]!.path }, sources: ['data.csv'] })
  expect(workers[1]!.delegation).toEqual({ delivery: 'document', role: 'producer', target: { project: input.project, path: input.pages![1]!.path } })
  expect(workers.every(node => node.shared?.includes(input.design.summary) && !node.shared.includes(input.project))).toBe(true)
  expect(readyWorkflowNodes(graph, () => undefined).ready.map(node => node.id)).toEqual(['design'])
  expect(graph.definition.nodes[0]).toMatchObject({ kind: 'tool', call: { name: 'task.note', input: {
    experienceFlow: { target: input.project, mode: input.design.mode, summary: input.design.summary } } } })
  expect(input).toEqual(before)
})

it('captures a completed unit before its sibling finishes and saves the whole mechanical draft without forced previews', () => {
  const graph = createWorkflow(buildCreationWorkflow(intent()))
  const workers = graph.definition.nodes.filter(node => node.kind === 'worker')
  graph.nodes.design!.status = 'succeeded'
  expect(readyWorkflowNodes(graph, () => undefined).ready.map(node => node.id)).toEqual(workers.map(node => node.id))
  graph.nodes[workers[0]!.id]!.status = 'succeeded'; graph.nodes[workers[1]!.id]!.status = 'running'
  const read = readyWorkflowNodes(graph, () => undefined).ready
  expect(read).toHaveLength(1); expect(read[0]).toMatchObject({ kind: 'tool', call: { name: 'workflow.candidate' } })
  graph.nodes[read[0]!.id]!.status = 'succeeded'
  expect(readyWorkflowNodes(graph, () => undefined).ready).toHaveLength(0)
  expect(graph.nodes[workers[1]!.id]!.status).toBe('running')
  graph.nodes[workers[1]!.id]!.status = 'succeeded'
  const siblingRead = readyWorkflowNodes(graph, () => undefined).ready.find(node => node.id.endsWith(':candidate'))!
  graph.nodes[siblingRead.id]!.status = 'succeeded'
  expect(readyWorkflowNodes(graph, () => undefined).ready.map(node => node.id)).toEqual(['delivery:gate'])
  graph.nodes['delivery:gate']!.status = 'succeeded'
  expect(readyWorkflowNodes(graph, () => undefined).ready[0]).toMatchObject({ kind: 'tool', call: { name: 'file.save' } })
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

it.each(['designed', 'existing', 'open'] as const)('saves the %s draft without inventing navigation or final visual/interaction checks', mode => {
  const input: CreationWorkflowIntent = intent(); input.design = { mode, summary: '采用所需的使用方式。' }
  const request = '制作两页可继续编辑的实验与建议初稿，覆盖原始内容要求。'
  const graph = createWorkflow(buildCreationWorkflow(input, request)).definition
  const contract = creationTaskContract(input, request)
  expect(contract.requirements).toEqual({ criteria: request, checks: [] })
  expect(() => validateCreationTaskContract(graph, contract)).not.toThrow()
  const candidates = graph.nodes.filter(node => node.kind === 'tool' && node.call.name === 'workflow.candidate')
  expect(candidates.every(node => node.kind === 'tool' && !Object.hasOwn(node.call.input as object, 'review'))).toBe(true)
  const calls = graph.nodes.flatMap(node => node.kind === 'tool' ? [node.call.name] : [])
  expect(calls).toEqual(['task.note', 'workflow.candidate', 'workflow.candidate', 'workflow.review-gate', 'file.save'])
  expect(graph.nodes.some(node => node.kind === 'agent')).toBe(false)
  expect(graph.nodes[0]).toMatchObject({ call: { input: { experienceFlow: { mode } } } })
})

it('lets the planner group coupled pages and use the existing capacity without a fixed page/worker count', () => {
  const { pages: _pages, ...input } = intent()
  const graph = createWorkflow(buildCreationWorkflow({ ...input, units: [
    { name: '共同实验', paths: ['pages/a.json', 'pages/b.json'], task: '制作同一实验的两个相互衔接页面。' },
    ...Array.from({ length: 5 }, (_, index) => ({ name: `独立单元${index}`, paths: [`pages/${index}.json`], task: '制作完整单元。' })),
  ] }))
  const workers = graph.definition.nodes.filter(node => node.kind === 'worker')
  expect(workers).toHaveLength(6)
  expect(workers[0]!.delegation).toMatchObject({ target: { path: 'pages/a.json', paths: ['pages/a.json', 'pages/b.json'] } })
  graph.nodes.design!.status = 'succeeded'
  expect(readyWorkflowNodes(graph, () => undefined).ready).toHaveLength(6)
})

it('compiles explicitly needed checks into independent readonly requests and finite local repairs', () => {
  const { pages: _pages, ...input } = intent()
  const graph = createWorkflow(buildCreationWorkflow({ ...input, units: [
    { name: '实验', paths: ['pages/a.json', 'pages/b.json'], task: '制作实验。', review: { criteria: '算式与题意一致。', maxRepairs: 2 } },
  ] }))
  const requests = graph.definition.nodes.filter(node => node.kind === 'tool' && node.call.name === 'workflow.interaction-review')
  const repairs = graph.definition.nodes.filter(node => node.kind === 'worker' && node.id.includes(':repair:'))
  expect(requests).toHaveLength(3); expect(repairs).toHaveLength(2)
  expect(requests.every(node => node.when?.path?.join('.') === 'data.reviewReady')).toBe(true)
  expect(repairs.every(node => node.when?.equals === 'repair')).toBe(true)
  const candidate = graph.definition.nodes.find(node => node.kind === 'tool' && node.call.name === 'workflow.candidate')!
  expect(candidate).toMatchObject({ call: { input: {
    review: { criteria: '算式与题意一致。', maxRepairs: 2 },
    reviewContext: { task: '制作实验。', design: input.design },
  } } })
  expect(graph.definition.nodes.some(node => node.kind === 'tool' && node.call.name.startsWith('view.'))).toBe(false)
  expect(creationWorkflowSchema.safeParse({ ...input, units: [{ name: '非法', paths: ['a'], task: 'x', review: { criteria: 'x', maxRepairs: Infinity } }] }).success).toBe(false)
})

it('binds checker inputs to their own candidate and save guards to the original delivery gate', () => {
  const input: CreationWorkflowIntent = intent()
  input.pages = input.pages!.map(page => ({ ...page, review: { criteria: '内容正确。', maxRepairs: 0 } }))
  const definition = buildCreationWorkflow(input)
  const candidates = definition.nodes.filter(node => node.kind === 'tool' && node.call.name === 'workflow.candidate')
  const checker = definition.nodes.find(node => node.kind === 'tool' && node.call.name === 'workflow.interaction-review')!
  if (checker.kind !== 'tool') throw new Error('Expected checker')
  checker.call.input = { candidate: { $ref: { node: candidates[1]!.id, path: ['data', 'candidate'] } },
    review: { criteria: '内容正确。', maxRepairs: 0 } }
  checker.needs = [...checker.needs!, candidates[1]!.id]
  expect(() => createWorkflow(definition)).toThrow('同一候选')
  const wrongSave = buildCreationWorkflow(intent()), save = wrongSave.nodes.find(node => node.id === 'delivery:save')!
  if (save.kind !== 'tool') throw new Error('Expected save')
  save.call.input = { target: input.project, expected: { $ref: { node: 'design', path: ['data', 'currentDocument'] } } }
  expect(() => createWorkflow(wrongSave)).toThrow('原图的相应完整回执')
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
