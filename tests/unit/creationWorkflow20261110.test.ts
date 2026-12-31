// @vitest-environment node
import { expect, it } from 'vitest'
import { creationWorkflowSchema } from '../../src/core/tools/CreationWorkflowInput'
import { viewCheckInputSchema } from '../../src/core/tools/ViewActionTools'
import { buildCreationWorkflow, creationTaskContract, validateCreationTaskContract } from '../../src/main/workbench/execution/creationWorkflow'
import { createWorkflow, reviseWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { settleWorkflowTool } from '../../src/main/workbench/execution/workflowExecution'
import { creationExperienceFlowFacts, creationExperienceObservations } from '../../src/main/workbench/execution/creationExperienceFlow'
import { evaluateNecessaryConditions } from '../../src/main/workbench/execution/creationRequirements'
import type { CreationWorkflowIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { FormalNavigationObservation } from '../../src/shared/navigationObservation'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'

const intent = () => ({ project: 'parent-course-handle',
  design: { mode: 'designed', summary: '由实验结果进入建议；返回时保留预算。', shared: '虚构教学数据，独立原生标题。' },
  pages: [{ name: '实验', path: 'pages/experiment/page.html', task: '制作可修改预算的实验。', materials: ['data.csv'] },
    { name: '建议', path: 'pages/advice/page.html', task: '制作可输入建议的页面。' }] } satisfies CreationWorkflowIntent)
const liveNavigation = (next: boolean): FormalNavigationObservation => ({
  source: 'live-formal-bindings', locationId: 'experiment', journeyEvidence: 'unverified',
  formalBindings: next ? [{ type: 'scene.next', targetPageId: 'advice' }] : [],
  hostFallback: { policy: 'auto', supplements: next ? [] : ['next'] },
})

// Inspect the compiler's dependency edges. Execution order is exercised by the native host tests.
const unblocked = (graph: ReturnType<typeof createWorkflow>) => graph.definition.nodes.filter(node =>
  graph.nodes[node.id]!.status === 'pending' && node.needs?.every(id => graph.nodes[id]!.status === 'succeeded') !== false)

it('compiles explicit design and formal independent page production through the existing graph contract', () => {
  const input = creationWorkflowSchema.parse(intent()), before = structuredClone(input)
  const graph = createWorkflow(buildCreationWorkflow(input))
  expect(graph.definition.schemaVersion).toBe(2)
  const workers = graph.definition.nodes.filter(node => node.kind === 'worker')
  expect(workers).toHaveLength(2)
  expect(workers.map(node => node.task)).toEqual(input.pages!.map(page => page.task))
  expect(workers.every(node => node.capabilityProfile === 'glx' && !node.skills?.length)).toBe(true)
  expect(workers[0]!.delegation).toEqual({ delivery: 'document', role: 'producer', target: { project: input.project, path: input.pages![0]!.path }, sources: ['data.csv'] })
  expect(workers[1]!.delegation).toEqual({ delivery: 'document', role: 'producer', target: { project: input.project, path: input.pages![1]!.path } })
  expect(workers.every(node => node.shared?.includes(input.design.summary) && !node.shared.includes(input.project))).toBe(true)
  expect(unblocked(graph).map(node => node.id)).toEqual(['design'])
  expect(graph.definition.nodes[0]).toMatchObject({ kind: 'tool', call: { name: 'task.note', input: {
    experienceFlow: { target: input.project, mode: input.design.mode, summary: input.design.summary } } } })
  expect(input).toEqual(before)
})

it('captures a completed unit before its sibling finishes and saves the whole mechanical draft without forced previews', () => {
  const graph = createWorkflow(buildCreationWorkflow(intent()))
  const workers = graph.definition.nodes.filter(node => node.kind === 'worker')
  graph.nodes.design!.status = 'succeeded'
  expect(unblocked(graph).map(node => node.id)).toEqual(workers.map(node => node.id))
  graph.nodes[workers[0]!.id]!.status = 'succeeded'; graph.nodes[workers[1]!.id]!.status = 'running'
  const read = unblocked(graph)
  expect(read).toHaveLength(1); expect(read[0]).toMatchObject({ kind: 'tool', call: { name: 'workflow.candidate' } })
  graph.nodes[read[0]!.id]!.status = 'succeeded'
  expect(unblocked(graph)).toHaveLength(0)
  expect(graph.nodes[workers[1]!.id]!.status).toBe('running')
  graph.nodes[workers[1]!.id]!.status = 'succeeded'
  const siblingRead = unblocked(graph).find(node => node.id.endsWith(':candidate'))!
  graph.nodes[siblingRead.id]!.status = 'succeeded'
  expect(unblocked(graph).map(node => node.id)).toEqual(['delivery:gate'])
  graph.nodes['delivery:gate']!.status = 'succeeded'
  expect(unblocked(graph)[0]).toMatchObject({ kind: 'tool', call: { name: 'file.save' } })
})

it('saves the wired draft before checking and distinguishes missing evidence from a pass', () => {
  const input = intent(), [from, to] = input.pages.map(page => page.path)
  const graph = createWorkflow(buildCreationWorkflow({ ...input,
    links: [{ from: { path: from!, control: '操作入口' }, to: { path: to!, state: '结果' } }],
    entryCheck: { path: from!, steps: [{ action: 'click', target: { label: '继续' }, expect: { path: to!, state: '结果' } }] },
  }))
  const check = graph.definition.nodes.find(node => node.id === 'delivery:play')!
  expect(check).toMatchObject({ needs: ['delivery:save'], kind: 'tool', call: { name: 'view.check', input: { purpose: 'required' } } })
  expect(graph.definition.nodes.find(node => node.id === 'delivery:save')).toMatchObject({ needs: ['delivery:connect'] })
  if (check.kind !== 'tool') throw new Error('Expected playback check')
  const receipt = (status: 'passed' | 'unverified'): ExecutionToolRecord => ({
    callId: 'fixture-check', providerCallId: 'fixture-check', requestId: 'fixture', call: check.call,
    origin: 'host', state: 'returned', result: { kind: 'read', data: { check: { status, steps: [] } } },
  })
  settleWorkflowTool(graph.nodes[check.id]!, receipt('unverified'), 1)
  expect(graph.nodes[check.id]).toMatchObject({ status: 'failed', error: expect.stringContaining('证据不足') })
  settleWorkflowTool(graph.nodes[check.id]!, receipt('passed'), 2)
  expect(graph.nodes[check.id]).toMatchObject({ status: 'succeeded' })
})

it('hands shot and material choices to their own unit and leaves both endings to one saved playback check', () => {
  const start = 'pages/01-入口.html', ending = 'pages/02-回声.html'
  const step = (label: string, path: string, state?: string) => ({
    action: 'click' as const, target: { label }, expect: { path, ...(state ? { state } : {}) },
  })
  const steps = [step('看地图', start, '地图'), step('读标记', start, '标记'), step('准备出发', start, '选择'),
    step('走左岸', ending, '左岸来人'), step('折返', start, '选择'), step('走右岸', ending, '右岸留灯'),
    step('核对灯光', ending, '灯光'), step('收起地图', ending, '收起'), step('回到入口', start, '入口'),
    step('再看地图', start, '地图')]
  const units = [
    { name: '入口', paths: [start], task: '入口用远景交代两岸，地图状态使用局部俯视。', materials: ['渡口远景.png'] },
    { name: '回声', paths: [ending], task: '用近景表现选择后果：左岸照见来人，右岸只留灯。', materials: ['左岸来人.png', '右岸留灯.png'] },
  ]
  const input = creationWorkflowSchema.parse({ project: 'course', design: { mode: 'designed', summary: '从渡口作选择并回走。',
    shared: '两幕共用雾蓝色彩和字体，橙色作为操作提示。' }, units,
  links: [{ from: { path: ending, control: '回到入口' }, to: { path: start, state: '入口' } }],
  entryCheck: { path: start, steps } })
  const nodes = buildCreationWorkflow(input).nodes
  const [first, last] = nodes.filter(node => node.kind === 'worker')
  expect(first).toMatchObject({ task: units[0]!.task, delegation: { sources: units[0]!.materials },
    shared: expect.stringContaining('01-入口.html「看地图」') })
  expect(first!.shared).not.toContain('右岸留灯.png')
  expect(last).toMatchObject({ task: units[1]!.task, delegation: { sources: units[1]!.materials },
    shared: expect.stringContaining('跳转和实点留到宿主接线后') })
  expect(nodes.filter(node => node.kind === 'tool' && node.call.name === 'view.check')).toMatchObject([
    { id: 'delivery:play', needs: ['delivery:save'] },
  ])
  expect(nodes.some(node => node.kind === 'tool' && node.call.name === 'workflow.interaction-review')).toBe(false)
  expect(nodes.find(node => node.id === 'delivery:gate')).toMatchObject({ call: { input: { entryCheck: { steps } } } })
  expect(viewCheckInputSchema.safeParse({ target: 'course', steps: steps.map(item => ({ ...item,
    expect: { locationId: item.expect.path, stateId: item.expect.state } })) }).success).toBe(true)
})

it('uses stable name identities during local revision and declines duplicate page writers', () => {
  const input = intent(), original = createWorkflow(buildCreationWorkflow(input))
  const produced = original.definition.nodes.find(node => node.kind === 'worker')!
  original.nodes[produced.id]!.status = 'succeeded'
  const next = reviseWorkflow(original, buildCreationWorkflow({ ...input, pages: [...input.pages].reverse() }), 1, '仅调整未执行顺序')
  expect(next.nodes[produced.id]!.status).toBe('succeeded')
  expect(creationWorkflowSchema.safeParse({ ...input, pages: [input.pages[0], input.pages[0]] }).success).toBe(false)
  expect(creationWorkflowSchema.safeParse({ ...input, pages: [input.pages[0], { ...input.pages[1], path: './pages/experiment/page.html' }] }).success).toBe(false)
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
  expect(graph.nodes.every(node => node.kind === 'worker' || node.kind === 'tool')).toBe(true)
  expect(graph.nodes[0]).toMatchObject({ call: { input: { experienceFlow: { mode } } } })
})

it('lets the planner group coupled pages and use the existing capacity without a fixed page/worker count', () => {
  const { pages: _pages, ...input } = intent()
  const graph = createWorkflow(buildCreationWorkflow({ ...input, units: [
    { name: '共同实验', paths: ['pages/a.html', 'pages/b.html'], task: '制作同一实验的两个相互衔接页面。' },
    ...Array.from({ length: 5 }, (_, index) => ({ name: `独立单元${index}`, paths: [`pages/${index}.html`], task: '制作完整单元。' })),
  ] }))
  const workers = graph.definition.nodes.filter(node => node.kind === 'worker')
  expect(workers).toHaveLength(6)
  expect(workers[0]!.delegation).toMatchObject({ target: { path: 'pages/a.html', paths: ['pages/a.html', 'pages/b.html'] } })
  graph.nodes.design!.status = 'succeeded'
  expect(unblocked(graph)).toHaveLength(6)
})

it('compiles explicitly needed checks into independent readonly requests and finite local repairs', () => {
  const { pages: _pages, ...input } = intent()
  const graph = createWorkflow(buildCreationWorkflow({ ...input, units: [
    { name: '实验', paths: ['pages/a.html', 'pages/b.html'], task: '制作实验。', review: { criteria: '算式与题意一致。', maxRepairs: 2 } },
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
  const scope = { path: 'pages/experiment/page.html', documentId: 'work', epoch: 'e', revision: 2,
    version: 'scope', files: [], target: { kind: 'container', container: { kind: 'page', pageId: 'experiment' } } }
  const check = (navigation: FormalNavigationObservation, revision = 2) => evaluateNecessaryConditions({
    criteria: '有作者提供的下一页入口', conditions: [{ id: 'exit', description: '继续', kind: 'author-navigation', actions: ['next'] }],
  }, [scope], new Map(), new Map([[scope.path, { source: 'isolated-published',
    identity: { documentId: 'work', epoch: 'e', revision, locationId: 'experiment' }, navigation } as ObservationResult]]))
  expect(check(liveNavigation(false)).verdict).toBe('unverified')
  const bound = liveNavigation(true)
  expect(check(bound).verdict).toBe('pass')
  expect(bound.journeyEvidence).toBe('unverified')
  expect(check(bound, 1).verdict).toBe('unverified')
  expect(check({ ...liveNavigation(false), hostFallback: { policy: 'intentionally-hidden', supplements: [] } }).verdict).toBe('unverified')
})

it('links decisions to original observation/action receipts without laundering stale or unrelated evidence', () => {
  const navigation = liveNavigation(true)
  const record = (name: string, callId: string, documentId: string, revision: number, action = false): ExecutionToolRecord => ({
    callId, providerCallId: callId, requestId: 'r', state: 'returned', call: { name, input: {} },
    result: { kind: 'read', data: { source: 'isolated-published', identity: { documentId, epoch: 'e', revision, locationId: 'experiment' }, navigation,
      ...(action ? { actionReceipt: { dispatch: 'dispatched', application: 'applied', goal: 'unverified', observation: 'complete' } } : {}) } } })
  const receipts = [record('view.check', 'checked', 'work', 2, true), record('view.observe', 'observed', 'work', 2),
    record('task.note', 'claimed', 'work', 3, true), record('view.observe', 'other', 'other-work', 3)]
  const observations = creationExperienceObservations(receipts, 'parent')
  expect(observations.map(item => item.sourceId)).toEqual(['run:parent:tool:checked', 'run:parent:tool:observed', 'run:parent:tool:other'])
  const choices = [{ documentId: 'work', mode: 'designed' as const, summary: '进入建议。' }]
  const facts = creationExperienceFlowFacts([{ documentId: 'work', kind: 'text', glx: true, epoch: 'e', revision: 3 }], [], choices, new Map(), observations)
  expect(facts[0]).toMatchObject({ decision: { mode: 'designed' },
    observation: { sourceId: 'run:parent:tool:observed', atCurrentRevision: false, navigation: { formalBindingCount: 1, journeyEvidence: 'unverified' } },
    action: { sourceId: 'run:parent:tool:checked', atCurrentRevision: false, receipt: { application: 'applied', goal: 'unverified' } } })
  const current = creationExperienceFlowFacts([{ documentId: 'work', kind: 'text', glx: true, epoch: 'e', revision: 2 }], [], choices, new Map(), observations)
  expect(current[0]!.observation?.atCurrentRevision).toBe(true)
  const reopened = creationExperienceFlowFacts([{ documentId: 'reopened', kind: 'text', glx: true, epoch: 'new', revision: 2 }], [], choices,
    new Map([['work', 'reopened']]), observations)
  expect(reopened[0]!.observation?.atCurrentRevision).toBe(false)
})
