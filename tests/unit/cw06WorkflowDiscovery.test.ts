// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { parseOrdinaryInput } from '../../src/core/tools/ordinaryInput'
import { plannedWorkflowProduct, workflowProductValidatedOnSave } from '../../src/core/tools/WorkflowIntent'
import { libraryTool, resolveLibraryWorkflow } from '../../src/main/workbench/execution/studioExecution'
import { validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'
import { acceptsStudioInput, compileStudioPlan, isStudioInstruction, studioModelInstruction,
  type StudioKind, type StudioNode } from '../../src/shared/workbench/studioPlan'
import { composeWorkflows, libraryDraft, workflowCompositionSchema, type WorkflowComposition } from '../../src/shared/workbench/workflowComposition'
import { materialRequestSchema, type WorkflowMaterialLookup } from '../../src/shared/workbench/workflowDiscovery'
import { workflowLibraryDraftSchema, type WorkflowLibraryItem } from '../../src/shared/workbench/workflowLibrary'

function method(id: string, nodes: StudioNode[], selected?: string[]): WorkflowLibraryItem {
  const draft = libraryDraft({ name: nodes.at(-1)!.label, brief: '', nodes }, selected)
  return { ...workflowLibraryDraftSchema.parse(draft), id, revision: 2, updatedAt: 1, enabled: true }
}
function node(id: string, label: string, kind: StudioKind, needs: string[] = []): StudioNode {
  return { id, label, kind, needs, task: label }
}

// CW05 project P/r7, session A. Keep the frozen example portable across worktrees.
const schedule = { id: 's1', sourceVersion: 'v1', authorizationId: 'public-A', kind: 'fields' as const,
  fields: { 场次: 'A', 日期: '2026-05-16', 容量: 20, 已报: 17, 余位: 3 } }
const artwork = { id: 'i1', sourceVersion: 'v1', authorizationId: 'background', kind: 'image' as const,
  source: 'fixture:approved-red-png' }
const lookup: WorkflowMaterialLookup = (_, slot) => slot === '排期' ? schedule : artwork
function candidate(id: string, label: string, fields: string[], task: string) {
  return method(id, [{ ...node('n' + id, label, 'html'), task, deliver: false,
    materials: [{ kind: 'fields', slot: '排期', fields }, { kind: 'image', slot: '插图' }] }])
}
const page = candidate('signup', '报名页', ['场次', '日期', '余位'], 'index.html，显示余位，满员可候补')
const poster = candidate('poster', '内联 SVG 海报', ['场次', '日期'], 'poster.html，日期用独立 text#event-date，徽章为 g#event-badge')
const request: WorkflowComposition = {
  goals: [{ goal: '报名页', kind: 'html' }, { goal: '竖版海报', kind: 'html' }], shared: '同一场艺术节',
}
const instruction = '报名页和竖版海报'

async function discover() {
  const library = { enabled: vi.fn(async (_workspace: string) => [page, poster]), save: vi.fn(), remove: vi.fn() }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction, lookup)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  const select = (current = lookup) => resolveLibraryWorkflow(library, 'P', request, instruction, current,
    { previous, choices: [{ index: 1, use: 'poster@2' }] })
  return { previous, library, select }
}

it('keeps the matched version and only feasible differences, without a partial graph or writes', async () => {
  const { previous, library } = await discover()
  expect(previous).toMatchObject({
    matched: [{ index: 0, goal: '报名页', use: 'signup@2', capabilities: ['html'], reason: '名称与类型匹配' }],
    gaps: [{ index: 1, goal: '竖版海报', reason: expect.stringContaining('选择') }],
    candidates: [{ index: 1, name: '内联 SVG 海报', use: 'poster@2' }],
    extraEffects: expect.arrayContaining(['仅生成候选，待主创决定', '使用当前授权素材']),
  })
  expect(previous.matched[0].sources).toEqual(previous.candidates[0].sources)
  expect(previous.matched[0].sources).toHaveLength(2)
  expect(JSON.stringify(previous)).not.toMatch(/"nodes"|"plan"|"definition"|approved-red-png|2026-05-16/)
  expect(library.enabled).toHaveBeenCalledTimes(1)
  expect(library.save).not.toHaveBeenCalled()
  expect(library.remove).not.toHaveBeenCalled()
  const missing = composeWorkflows([page], request, instruction, lookup)
  expect(missing).toMatchObject({ status: 'unavailable', matched: [{ use: 'signup@2' }], gaps: [{ goal: '竖版海报' }] })
  expect(missing).not.toHaveProperty('plan')
})

it('rebuilds CW05 HTML candidates from current grants and projects only the requested fields without regenerating artwork', async () => {
  const { select, library } = await discover()
  const result = await select()
  expect(library.enabled.mock.calls).toEqual([['P'], ['P']])
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  expect(result.plan.nodes.map(n => n.kind)).toEqual(['html', 'html'])
  expect(result.plan.delivery?.nodes).toEqual([])
  expect(result.matched.map(m => m.use)).toEqual(['signup@2', 'poster@2'])
  expect(result.matched[1].reason).toBe('主创选用')
  const graph = validateWorkflowDefinition(result.definition)
  expect(graph.schemaVersion).toBe(2)
  const common = { 场次: 'A', 日期: '2026-05-16' }
  const worker = (fields: object) => ({ kind: 'worker', delegation: { sources: [artwork.source] },
    inputs: { materials: [{ id: 's1', sourceVersion: 'v1', fields }, { id: 'i1', sourceVersion: 'v1' }] } })
  expect(graph.nodes).toMatchObject([worker({ ...common, 余位: 3 }), worker(common)])
  expect(JSON.stringify(graph.nodes[1])).not.toMatch(/余位|容量|已报|public-A/)
  expect(graph.nodes[1]).toMatchObject({ task: expect.stringContaining('text#event-date') })
  expect(JSON.stringify(graph)).not.toMatch(/image.generate|file.save|\.glx|schedule.xlsx/)
  expect(() => compileStudioPlan(result.plan)).toThrow('授权')
  expect(composeWorkflows([page, poster], { ...request, shared: '排期 s1，插图 i1，场次 A' }, instruction).status)
    .toBe('unavailable')
})

it.each([
  ['停用', { ...poster, enabled: false }],
  ['版本冲突', { ...poster, revision: 3 }],
] as const)('rejects a superseded option (%s) even with an enabled namesake', async (reason, changed) => {
  const { library, select } = await discover()
  library.enabled.mockResolvedValue([page, changed, { ...poster, id: 'other' }])
  const result = await select()
  expect(result).toMatchObject({ status: 'unavailable', matched: [{ use: 'signup@2' }],
    gaps: [{ goal: '竖版海报', reason: expect.stringContaining(reason) }] })
  expect(result).not.toHaveProperty('definition')
})

it.each([
  ['授权', { ...artwork, authorizationId: 'other' }],
  ['来源', { ...artwork, id: 'i2', source: 'fixture:other' }],
  ['版本', { ...artwork, sourceVersion: 'v2' }],
  ['授权', undefined],
] as const)('refuses mismatched or revoked same-name material (%s)', async (reason, changed) => {
  const { select } = await discover()
  const result = await select((origin, slot) => origin.id === poster.id && slot === '插图' ? changed : lookup(origin, slot))
  expect(result).toMatchObject({ status: 'unavailable', matched: [{ use: 'signup@2' }],
    gaps: [{ goal: '竖版海报', reason: expect.stringContaining(reason) }] })
  expect(result).not.toHaveProperty('plan')
})

it('checks the original pins even when both goals now see the same different grant', async () => {
  const { select } = await discover()
  const result = await select((_, slot) => slot === '排期' ? { ...schedule, authorizationId: 'other' } : artwork)
  expect(result.status).toBe('unavailable')
  expect(result.gaps.map(g => g.reason)).toEqual([expect.stringContaining('授权'), expect.stringContaining('授权')])
})

it('rejects an unlisted method injected into a gap instead of a choice', async () => {
  const { previous, library } = await discover()
  library.enabled.mockResolvedValue([page, poster, method('other', [node('no', '新海报', 'html')])])
  const input = { ...request, goals: [request.goals[0], { ...request.goals[1], use: 'other@2' }] }
  await expect(resolveLibraryWorkflow(library, 'P', input, instruction, lookup, { previous, choices: [] })).rejects.toThrow()
})

it('rejects a changed goal kind even when the original selection still fits', async () => {
  const { previous, library } = await discover()
  const input = { ...request, goals: [{ goal: '报名页' }, request.goals[1]] }
  await expect(resolveLibraryWorkflow(library, 'P', input, instruction, lookup,
    { previous, choices: [{ index: 1, use: 'poster@2' }] })).rejects.toThrow()
})

it.each(['use', 'sources', 'sourceDigest'])('rejects changing just the matched %s', async field => {
  const { previous, library, select } = await discover()
  library.enabled.mockResolvedValue([page, poster, method('other', [node('no', '其他页面', 'html')])])
  if (field === 'use') previous.matched[0] = { ...previous.matched[0], use: 'other@2' }
  else if (field === 'sources') delete previous.matched[0].sources
  else delete previous.matched[0].sourceDigest
  await expect(select()).rejects.toThrow()
})

it('rejects stripping both sets of source pins to substitute a different authorization', async () => {
  const { previous, select } = await discover()
  delete previous.matched[0].sources
  delete previous.candidates[0].sources
  await expect(select((_, slot) => slot === '排期' ? { ...schedule, authorizationId: 'other' } : artwork))
    .rejects.toThrow()
})

it('rejects a duplicated matched index standing in for a deleted gap', async () => {
  const { previous, library } = await discover()
  previous.matched.push(previous.matched[0])
  previous.gaps.length = 0
  library.enabled.mockResolvedValue([page, { ...poster, aliases: ['竖版海报'] }])
  await expect(resolveLibraryWorkflow(library, 'P', request, instruction, lookup, { previous, choices: [] })).rejects.toThrow()
})

const changedSchedule = { ...schedule, fields: { ...schedule.fields, 日期: '2026-05-17' } }
const splitSchedule: WorkflowMaterialLookup = (origin, slot) =>
  origin.id === poster.id && slot === '排期' ? changedSchedule : lookup(origin, slot)

it('rejects dropping the original shared requirement during selection', async () => {
  const { previous, library } = await discover()
  await expect(resolveLibraryWorkflow(library, 'P', { goals: request.goals }, instruction, splitSchedule,
    { previous, choices: [{ index: 1, use: 'poster@2' }] })).rejects.toThrow()
})

it('blocks conflicting dates for the same source version even without shared', () => {
  const goals = [{ ...request.goals[0], use: 'signup@2' }, { ...request.goals[1], use: 'poster@2' }]
  const result = composeWorkflows([page, poster], { goals }, instruction, splitSchedule)
  expect(result).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringMatching(/冲突|不一致/) }] })
  expect(result).not.toHaveProperty('plan')
})

it.each([
  ['排期', changedSchedule],
  ['插图', { ...artwork, source: 'fixture:changed-image' }],
] as const)('detects same-version changes to %s even when both goals see the new content', async (slot, changed) => {
  const { select } = await discover()
  const result = await select((origin, key) => key === slot ? changed : lookup(origin, key))
  expect(result.status).toBe('unavailable')
  expect(result.gaps.some(gap => /冲突|不一致|已改变/.test(gap.reason))).toBe(true)
  expect(result).not.toHaveProperty('definition')
})

it('allows an explicit new method after an unavailable result without silently replacing an already matched page', async () => {
  const library = { enabled: vi.fn(async () => [page]) }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction, lookup)
  if (previous.status !== 'unavailable') throw new Error(JSON.stringify(previous))
  library.enabled.mockResolvedValue([{ ...page, id: 'replacement' }, page, poster])
  const result = await resolveLibraryWorkflow(library, 'P', request, instruction, lookup,
    { previous, choices: [{ index: 1, use: 'poster@2' }] })
  expect(result).toMatchObject({ status: 'ready', matched: [{ use: 'signup@2' }, { use: 'poster@2' }] })
})

it('reuses a standalone read and leaves the unsupported output to the author in the original order', async () => {
  const data = method('find', [{ ...node('nf', '排期检索', 'files'), task: '学期表' }])
  const library = { enabled: async () => [data] }
  const report = { goal: '绘制交互地图', kind: 'html' as const, targetFile: 'map.html' }
  const input: WorkflowComposition = { goals: [report, { goal: '排期检索', kind: 'files' }] }
  const result = await resolveLibraryWorkflow(library, 'P', input, '先做排期检索，再绘制交互地图', undefined, undefined, true)
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  expect(result.definition.name).toBe('排期检索')
  expect(validateWorkflowDefinition(result.definition).nodes).toMatchObject([
    { kind: 'tool', call: { name: 'file.list', input: { query: '学期表' } } },
  ])
  expect(result.remaining).toEqual([{ index: 0, ...report }])
  expect(await resolveLibraryWorkflow(library, 'P', input, '先做排期检索，再绘制交互地图')).not.toHaveProperty('definition')
})

it('accepts a partial choice without capturing skipped targets, rechecking every selected source', async () => {
  const library = { enabled: vi.fn(async () => [page, poster]) }
  const note = { goal: '试验记录', kind: 'docx' as const, targetFile: 'notes.docx' }
  const input = { ...request, goals: [...request.goals, note] }
  const previous = await resolveLibraryWorkflow(library, 'P', input, instruction, lookup, undefined, true)
  if (previous.status === 'ready') throw new Error('An ambiguous choice must not launch automatically')
  // A new exact match appeared after discovery. The author did not select it.
  library.enabled.mockResolvedValue([page, poster, method('notes', [node('nn', '试验记录', 'docx')])])
  const take = { previous, choices: [{ index: 1, use: 'poster@2' }] }
  const selected = await resolveLibraryWorkflow(library, 'P', input, instruction, lookup, take, true)
  if (selected.status !== 'ready') throw new Error(JSON.stringify(selected))
  expect(selected.matched.map(m => m.use)).toEqual(['signup@2', 'poster@2'])
  expect(selected.remaining).toEqual([{ index: 2, ...note }])
  expect(selected.definition.nodes).toHaveLength(2)
  const changed = await resolveLibraryWorkflow(library, 'P', input, instruction, splitSchedule, take, true)
  expect(changed).not.toHaveProperty('definition')
  expect(changed.gaps.some(g => g.index === 1 && /冲突|不一致/.test(g.reason))).toBe(true)
})

it('requires an explicit version even after an exact match appears for an unavailable goal', async () => {
  const library = { enabled: vi.fn(async () => [page]) }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction, lookup)
  if (previous.status !== 'unavailable') throw new Error(JSON.stringify(previous))
  library.enabled.mockResolvedValue([page, { ...poster, aliases: ['竖版海报'] }])
  const empty = await resolveLibraryWorkflow(library, 'P', request, instruction, lookup, { previous, choices: [] })
  expect(empty).toMatchObject({ status: 'unavailable', matched: [{ use: 'signup@2' }], gaps: [{ index: 1 }] })
  expect(empty).not.toHaveProperty('definition')
  await expect(resolveLibraryWorkflow(library, 'P', request, instruction, lookup,
    // @ts-expect-error A malformed choice can arrive without a method reference.
    { previous, choices: [{ index: 1 }] })).rejects.toThrow()
  await expect(resolveLibraryWorkflow(library, 'P', request, instruction, lookup,
    { previous, choices: [{ index: 1, use: 'poster' }] })).rejects.toThrow()
  const selected = await resolveLibraryWorkflow(library, 'P', request, instruction, lookup,
    { previous, choices: [{ index: 1, use: 'poster@2' }] })
  expect(selected).toMatchObject({ status: 'ready', matched: [{ use: 'signup@2' }, { use: 'poster@2' }] })
})

it('keeps all targets of one bundle while asking once about its external operation', async () => {
  const find = { ...node('nf', '查找材料', 'files'), task: '排期' }
  const kit = method('kit', [find, node('na', '报名页', 'html', ['nf']), node('nb', '竖版海报', 'html', ['nf'])])
  const library = { enabled: async () => [kit] }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous.gaps.map(g => g.goal)).toEqual(['报名页', '竖版海报'])
  expect(previous.extraEffects.filter(effect => effect.includes('查找文件'))).toHaveLength(1)
  const result = await resolveLibraryWorkflow(library, 'P', request, instruction, undefined,
    { previous, choices: [{ index: 1, use: 'kit@2' }] })
  expect(result).toMatchObject({ status: 'ready', matched: [{ use: 'kit@2' }, { use: 'kit@2' }] })
})

it('does not let a newly available bundle silently take a goal left to the author', async () => {
  const library = { enabled: vi.fn(async (): Promise<WorkflowLibraryItem[]> => []) }
  const input = { goals: request.goals.map(g => ({ ...g, use: 'kit@2' })) }
  const previous = await resolveLibraryWorkflow(library, 'P', input, instruction, undefined, undefined, true)
  if (previous.status !== 'unavailable') throw new Error(JSON.stringify(previous))
  library.enabled.mockResolvedValue([method('kit', [node('na', '报名页', 'html'), node('nb', '竖版海报', 'html')])])
  const result = await resolveLibraryWorkflow(library, 'P', input, instruction, undefined,
    { previous, choices: [{ index: 0, use: 'kit@2' }] }, true)
  expect(result).not.toHaveProperty('definition')
})

it.each([0, 1])('checks the sources of every explicitly selected bundle target (bad index %i)', index => {
  const kit = method('kit', [node('na', '报名页', 'html'), node('nb', '竖版海报', 'html')])
  const goals = request.goals.map((goal, i) => ({ ...goal, use: 'kit@2', sources: i === index ? ['wrong@2/nx'] : [] }))
  const result = composeWorkflows([kit], { ...request, goals }, instruction)
  expect(result.status).toBe('unavailable')
  expect(result.gaps.some(gap => /来源|冲突/.test(gap.reason))).toBe(true)
  expect(result).not.toHaveProperty('plan')
})

it('pins each image to its input when aliases swap but the upstream set and versions stay the same', async () => {
  const a = { ...method('a', [node('na', '红图', 'image')]), aliases: ['背景'] }
  const b = { ...method('b', [node('nb', '蓝图', 'image')]), aliases: ['徽章'] }
  const form = method('form', [node('nbg', '背景', 'image'), node('nbadge', '徽章', 'image'),
    node('nf', '报名页', 'html', ['nbg', 'nbadge'])], ['nf'])
  const library = { enabled: vi.fn(async () => [a, b, form]) }
  const input = { goals: [request.goals[0]] }
  const previous = await resolveLibraryWorkflow(library, 'P', input, '报名页')
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  const choose = () => resolveLibraryWorkflow(library, 'P', input, '报名页', undefined,
    { previous, choices: [{ index: 0, use: 'form@2' }] })
  const original = await choose()
  if (original.status !== 'ready') throw new Error(JSON.stringify(original))
  const nodes = original.plan.nodes
  const needs = nodes.find(n => n.origin?.id === 'form')!.needs
  expect(needs.map(id => nodes.find(n => n.id === id)?.origin?.id)).toEqual(['a', 'b'])
  library.enabled.mockResolvedValue([{ ...a, aliases: b.aliases }, { ...b, aliases: a.aliases }, form])
  const swapped = await choose()
  expect(swapped).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringMatching(/来源|冲突/) }] })
  expect(swapped).not.toHaveProperty('definition')
})

it('keeps distinct material scopes selectable and omits infeasible sources from the cards', () => {
  const twin = { ...poster, id: 'other' }
  const invalid = method('invalid', [node('nw', '无效网址', 'webpage'), node('np', '网页海报', 'html', ['nw'])])
  const result = composeWorkflows([poster, twin, invalid], { goals: [request.goals[1]] }, '',
    (origin, slot) => slot === '排期' ? schedule : { ...artwork, authorizationId: origin.id })
  expect(result.status).toBe('choice')
  expect(result.candidates.map(c => c.use)).toEqual(['poster@2', 'other@2'])
  expect(result.candidates[0].sources).not.toEqual(result.candidates[1].sources)
})

function sharedConsumers(posterLabel: string) {
  const data = node('ns', '排期', 'worker'), image = node('ni', '插图', 'image')
  const upstream = method('assets', [data, image])
  const consumer = (id: string, label: string) => method(id, [data, image,
    { ...node('n' + id, label, 'html', ['ns', 'ni']), deliver: false }], ['n' + id])
  return { upstream, first: consumer('form', '报名页'), second: consumer('art', posterLabel) }
}

const fixed = (item: WorkflowLibraryItem, id: string) => ({ ...item, inputs: item.inputs.map(port =>
  ({ ...port, source: { id, revision: 2, node: port.id } })) })

it('shares two versioned upstream ports once, and never rebinds a previously implicit port by label', async () => {
  const { upstream, first, second } = sharedConsumers('内联 SVG 海报')
  const library = { enabled: vi.fn(async () => [upstream, first, second]) }
  const input = { ...request, goals: [{ ...request.goals[0], use: 'form@2' }, request.goals[1]] }
  const previous = await resolveLibraryWorkflow(library, 'P', input, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous.matched[0].sources).toEqual(['assets@2/ni', 'assets@2/ns'])
  const choose = () => resolveLibraryWorkflow(library, 'P', input, instruction, undefined,
    { previous, choices: [{ index: 1, use: 'art@2' }] })
  const result = await choose()
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  const [s, i, a, b] = result.plan.nodes
  expect(result.plan.nodes).toHaveLength(4)
  expect([a.needs, b.needs]).toEqual([[s.id, i.id], [s.id, i.id]])
  expect(result.definition.nodes).toHaveLength(4)
  library.enabled.mockResolvedValue([{ ...upstream, id: 'replacement' }, first, second])
  expect(await choose()).toMatchObject({ status: 'unavailable', matched: [] })
  const other = { ...upstream, id: 'other' }
  const conflict = composeWorkflows([upstream, other, fixed(first, 'assets'), fixed(second, 'other')],
    { ...input, goals: [input.goals[0], { ...input.goals[1], use: 'art@2' }] }, '')
  expect(conflict).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringContaining('共享来源') }] })
})

it('keeps shared generation pending for both consumers and generates once when selected', async () => {
  const { upstream, first, second } = sharedConsumers('竖版海报')
  const library = { enabled: vi.fn(async () => [upstream, first, second]) }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous.matched).toEqual([])
  expect(previous.gaps).toMatchObject([
    { index: 0, choices: [{ use: 'form@2', effects: [expect.stringContaining('图片创作')] }] },
    { index: 1, choices: [{ use: 'art@2', effects: [expect.stringContaining('图片创作')] }] },
  ])
  const partial = await resolveLibraryWorkflow(library, 'P', request, instruction, undefined,
    { previous, choices: [{ index: 1, use: 'art@2' }] })
  expect(partial.status).toBe('choice')
  expect(partial).not.toHaveProperty('definition')
  const chosen = await resolveLibraryWorkflow(library, 'P', request, instruction, undefined,
    { previous, choices: [{ index: 0, use: 'form@2' }, { index: 1, use: 'art@2' }] })
  if (chosen.status !== 'ready') throw new Error(JSON.stringify(chosen))
  expect(chosen.matched.map(m => m.use)).toEqual(['form@2', 'art@2'])
  expect(chosen.definition.nodes.filter(n => n.kind === 'tool' && n.call.name === 'image.generate')).toHaveLength(1)
})

it('keeps both consumers pending even when one prompt covers their common read', async () => {
  const query = node('nq', '查询排期', 'search')
  const consumer = (id: string, label: string) => method(id, [query, node('n' + id, label, 'html', ['nq'])], ['n' + id])
  const library = { enabled: async () => [method('data', [query]), consumer('form', '报名页'), consumer('art', '竖版海报')] }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous).toMatchObject({ matched: [], gaps: [{ index: 0 }, { index: 1 }] })
  expect(previous.extraEffects.filter(effect => effect.includes('检索'))).toHaveLength(1)
  const result = await resolveLibraryWorkflow(library, 'P', request, instruction, undefined,
    { previous, choices: [{ index: 0, use: 'form@2' }, { index: 1, use: 'art@2' }] })
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  expect(result.definition.nodes.filter(n => n.kind === 'tool' && n.call.name === 'web.search')).toHaveLength(1)
})

it('never runs a pending shared operation on empty selection after disabling the first consumer', async () => {
  const { upstream, first, second } = sharedConsumers('竖版海报')
  const library = { enabled: vi.fn(async () => [upstream, first, second]) }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  library.enabled.mockResolvedValue([upstream, second, method('new', [node('nn', '报名页', 'html')])])
  const empty = await resolveLibraryWorkflow(library, 'P', request, instruction, undefined, { previous, choices: [] })
  expect(empty).toMatchObject({ status: 'choice', matched: [], gaps: [{ index: 0 }, { index: 1 }] })
  expect(empty).not.toHaveProperty('definition')
})

it.each([false, true])('keeps the explicit source when an unconfirmed method needs another one (reversed %s)', reversed => {
  const { upstream, first, second } = sharedConsumers('竖版海报')
  const items = [upstream, { ...upstream, id: 'other' }, fixed(first, 'assets'), fixed(second, 'other')]
  const goals = [request.goals[0], { ...request.goals[1], use: 'art@2' }]
  const result = composeWorkflows(items, { ...request, goals: reversed ? goals.reverse() : goals }, instruction)
  expect(result).toMatchObject({ status: 'unavailable',
    matched: [{ goal: '竖版海报', use: 'art@2', sources: ['other@2/ni', 'other@2/ns'] }],
    gaps: [{ goal: '报名页', reason: expect.stringContaining('共享来源') }],
  })
})

it('discards an incomplete expansion before resolving another goal and blocks image to Office even across cut edges', () => {
  const art = node('ni', '插图', 'image'), missing = node('nm', '无上游', 'worker')
  const bad = method('bad', [art, missing, node('nb', '坏方法', 'html', ['ni', 'nm'])], ['nb'])
  const good = method('good', [art, node('na', '海报', 'html', ['ni'])], ['na'])
  const assets = method('art', [art])
  const result = composeWorkflows([assets, bad, good], { shared: '插图', goals: [
    { goal: '坏方法', use: 'bad@2' }, { goal: '海报', kind: 'html' },
  ] }, '')
  expect(result).toMatchObject({ status: 'unavailable', matched: [], gaps: [
    { goal: '坏方法', reason: expect.stringContaining('无上游') },
    { goal: '海报', choices: [{ effects: [expect.stringContaining('图片创作')] }] },
  ] })
  expect(result).not.toHaveProperty('plan')
  expect(acceptsStudioInput('html', 'image')).toBe(true)
  for (const kind of ['docx', 'pptx', 'xlsx'] as const) {
    expect(acceptsStudioInput(kind, 'image')).toBe(false)
    const office = method('office', [art, node('no', '报表', kind, ['ni'])], ['no'])
    expect(composeWorkflows([assets, office], { goals: [{ goal: '报表', kind }] }, ''))
      .toMatchObject({ status: 'unavailable', candidates: [] })
  }
})

it('retains the promised portable save and check beside a candidate, without asserting GLX assembly', () => {
  const publish = method('publish', [node('na', '报名页', 'html')])
  const pending = method('pending', [{ ...node('nb', '竖版海报', 'html'), deliver: false }])
  const result = composeWorkflows([publish, pending], request, instruction)
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  const graph = validateWorkflowDefinition(compileStudioPlan(result.plan))
  const [a, b, save] = graph.nodes
  expect(graph.nodes).toHaveLength(3)
  expect(save).toMatchObject({ kind: 'tool', needs: [a.id], call: { name: 'file.save' } })
  expect(plannedWorkflowProduct(graph, save)).toMatchObject({ portableHtml: true })
  expect(workflowProductValidatedOnSave(graph, a)).toBe(true)
  expect(workflowProductValidatedOnSave(graph, b)).toBe(false)
  expect(JSON.stringify(graph)).not.toMatch(/glx|project\.edit/i)
})

it.each([undefined, 'duo@2'])('delivers just the requested page beside an auxiliary HTML (use %s)', use => {
  const duo = method('duo', [
    { ...node('naux', '辅助页', 'html'), deliver: false },
    { ...node('npage', '报名页', 'html'), deliver: true },
  ])
  const goal = use ? { ...request.goals[0], use } : request.goals[0]
  const result = composeWorkflows([duo], { goals: [goal] }, '报名页')
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  const graph = compileStudioPlan(result.plan)
  const target = result.plan.nodes.find(n => n.label === '报名页')!
  const saves = graph.nodes.filter(n => n.kind === 'tool' && n.call.name === 'file.save')
  expect(saves).toMatchObject([{ needs: [target.id] }])
})

it('keeps chat and original-file edits outside composition, and single-file direct delivery independent of disabled methods', () => {
  const chat = '聊聊活动怎么办'
  expect(isStudioInstruction(chat)).toBe(false)
  expect(studioModelInstruction({ instruction: chat })).toBe(chat)
  const patch = { target: 'open-manuscript', expectedVersion: 'r7', oldText: '周一', newText: '周二' }
  expect(parseOrdinaryInput('file.patch', patch)).toEqual(patch)
  for (const value of [chat, patch, { goals: request.goals, authorization: 'grant' }])
    expect(workflowCompositionSchema.safeParse(value).success).toBe(false)
  const direct = method('direct', [node('na', '报名页', 'html')])
  const input = { goals: [request.goals[0]] }
  const disabled = { ...page, enabled: false }
  expect(composeWorkflows([disabled], input, instruction)).toMatchObject({ status: 'unavailable', candidates: [] })
  const result = composeWorkflows([direct, disabled], input, instruction)
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  expect(compileStudioPlan(result.plan).nodes).toMatchObject([{ kind: 'worker' }, { call: { name: 'file.save' } }])
})

it('keeps source pins out of the model contract and refuses even copied pins on a fresh call', async () => {
  const { previous } = await discover()
  expect(JSON.stringify(libraryTool)).not.toMatch(/sources|sourceDigest/)
  expect(libraryTool.inputSchema).toMatchObject({ properties: { choices: { items: { required: ['index', 'use'] } } } })
  const goals = request.goals.map((g, index) => {
    const { use, sources, sourceDigest } = index ? previous.candidates[0] : previous.matched[0]
    return { ...g, use, sources, sourceDigest }
  })
  expect(workflowCompositionSchema.safeParse({ ...request, goals }).success).toBe(false)
  expect(composeWorkflows([page, poster], { ...request, goals }, instruction, lookup)).toMatchObject({
    status: 'unavailable', candidates: [], matched: [], gaps: expect.arrayContaining([expect.objectContaining({
      reason: expect.stringContaining('宿主'),
    })]),
  })
})

it('rechecks a reusable receipt after success and never promotes a failed recheck to a fresh discovery', async () => {
  const { library, select } = await discover()
  expect((await select()).status).toBe('ready')
  const failed = await select(splitSchedule)
  if (failed.status !== 'unavailable') throw new Error(JSON.stringify(failed))
  await expect(resolveLibraryWorkflow(library, 'P', request, instruction, lookup,
    { previous: failed, choices: [{ index: 1, use: 'poster@2' }] })).rejects.toThrow('重新发现')
  expect((await select()).status).toBe('ready')
})

it('offers a competing kit on both gaps, accepts either index or both, and never overrides a partial or mixed choice', async () => {
  const form = method('form', [node('nf', '查找材料', 'files'), node('na', '报名页', 'html', ['nf'])])
  const kit = method('kit', [node('na', '活动报名页', 'html'), node('nb', '竖版海报', 'html')])
  const library = { enabled: async () => [form, kit] }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous.candidates.filter(c => c.use === 'kit@2').map(c => c.index)).toEqual([0, 1])
  for (const gap of previous.gaps) expect(gap.choices?.map(c => c.use)).toContain('kit@2')
  const select = (choices: { index: number; use: string }[]) =>
    resolveLibraryWorkflow(library, 'P', request, instruction, undefined, { previous, choices })
  const both = [0, 1].map(index => ({ index, use: 'kit@2' }))
  for (const choices of [[both[0]], [both[1]], both]) {
    const result = await select(choices)
    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    expect(result.matched.map(m => m.use)).toEqual(['kit@2', 'kit@2'])
    expect(result.definition.nodes.filter(n => n.kind === 'tool').map(n => n.call.name)).toEqual(['file.save', 'file.save'])
  }
  await expect(select([{ index: 0, use: 'form@2' }, both[1]])).rejects.toThrow('整包')
  for (const { index, use } of both) {
    const goals = request.goals.map((g, i) => i === index ? { ...g, use } : g)
    const partial = composeWorkflows([form, kit], { ...request, goals }, instruction)
    expect(partial.status).not.toBe('ready')
    expect(partial).not.toHaveProperty('plan')
  }
})

it('omits an ambiguous, unauthorized or conflicting bundle from every list', () => {
  const first = node('na', '活动报名页', 'html')
  const second = node('nb', '竖版海报', 'html')
  const ambiguous = method('kit', [first, { ...second, label: '另一份报名页' }])
  const denied = method('kit', [{ ...first, materials: [{ slot: '插图', kind: 'image' }] }, second])
  const kit = method('kit', [first, second])
  const form = method('form', [node('nf', '报名页', 'html')])
  const open = composeWorkflows([form, kit], request, instruction)
  expect(open).toMatchObject({ status: 'choice', matched: [] })
  expect(open.candidates.filter(c => c.use === 'kit@2').map(c => c.index)).toEqual([0, 1])
  const locked = { ...request, goals: [{ ...request.goals[0], use: 'form@2' }, request.goals[1]] }
  for (const result of [
    composeWorkflows([ambiguous], request, instruction),
    composeWorkflows([denied], request, instruction),
    composeWorkflows([form, kit], locked, instruction),
  ]) {
    expect(result.status).not.toBe('ready')
    expect(result.candidates.some(c => c.use === 'kit@2')).toBe(false)
    expect(result.gaps.some(g => g.choices?.some(c => c.use === 'kit@2'))).toBe(false)
  }
  const goals = request.goals.map(g => ({ ...g, use: 'kit@2' }))
  expect(composeWorkflows([ambiguous], { goals }, instruction).status).toBe('unavailable')
})

it('keeps a directly half-selected shared image pending in either order', () => {
  const { upstream, first, second } = sharedConsumers('竖版海报')
  for (const index of [0, 1]) {
    const goals = request.goals.map((g, i) => i === index ? { ...g, use: index ? 'art@2' : 'form@2' } : g)
    const result = composeWorkflows([upstream, first, second], { ...request, goals }, instruction)
    expect(result).toMatchObject({ status: 'choice', matched: [{ index }], gaps: [{ index: 1 - index }] })
    expect(result).not.toHaveProperty('plan')
    expect(result.extraEffects.filter(e => e.includes('图片创作'))).toEqual(['图片创作 × 1 · 插图'])
  }
})

it.each([
  ['worker', '活动摘要', false], ['image', '活动插图', false], ['search', '活动检索', false],
  ['worker', '活动摘要', true],
] as const)('selects just the %s beside auxiliary HTML for %s (cut port %s)', (kind, goal, cut) => {
  const aux = { ...node('naux', '辅助页', 'html'), deliver: false }
  const main = node('nmain', goal, kind, cut ? ['naux'] : [])
  const duo = cut ? method('duo', [node('nout', '画布外部使用者', 'worker', ['naux']), aux, main], ['naux', 'nmain'])
    : method('duo', [aux, main])
  expect(duo.outputs).toEqual(['naux', 'nmain'])
  for (const use of [undefined, 'duo@2']) {
    const result = composeWorkflows([duo], { goals: [{ goal, kind, use }] }, goal)
    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    expect(result.matched).toMatchObject([{ goal, use: 'duo@2' }])
    expect(result.plan.delivery?.nodes).toEqual([])
    const graph = validateWorkflowDefinition(compileStudioPlan(result.plan))
    expect(graph.nodes.filter(n => n.kind === 'tool').map(n => n.call.name))
      .toEqual(kind === 'worker' ? [] : [kind === 'image' ? 'image.generate' : 'web.search'])
  }
})

it('counts identical image operations on independent nodes in discovery and in the final graph', async () => {
  const items = request.goals.map(({ goal }, index) => method('m' + index,
    [node('ni', '插图', 'image'), node('nout', goal, 'html', ['ni'])]))
  const library = { enabled: async () => items }
  const previous = await resolveLibraryWorkflow(library, 'P', request, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous.extraEffects).toContain('图片创作 × 2 · 插图')
  const choices = items.map((item, index) => ({ index, use: item.id + '@2' }))
  const result = await resolveLibraryWorkflow(library, 'P', request, instruction, undefined, { previous, choices })
  if (result.status !== 'ready') throw new Error(JSON.stringify(result))
  expect(result.extraEffects).toContain('图片创作 × 2 · 插图')
  expect(result.definition.nodes.filter(n => n.kind === 'tool' && n.call.name === 'image.generate')).toHaveLength(2)
})

it.each(['$ref', '$artifact'])('rejects the graph reference key %s before projecting public fields', field => {
  const material = { kind: 'fields' as const, slot: '排期', fields: [field] }
  expect(() => materialRequestSchema.parse(material)).toThrow('图引用保留键')
  const item = structuredClone(page)
  item.plan.nodes[0].materials = [material]
  const result = composeWorkflows([item], { goals: [request.goals[0]] }, '报名页',
    () => ({ ...schedule, fields: { [field]: '公开' } }))
  expect(result).toMatchObject({ status: 'unavailable', gaps: [{ reason: expect.stringContaining('图引用保留键') }] })
})

it('prefers exact output labels when one bundle label contains another', () => {
  const kit = method('kit', [node('na', '海报', 'html'), node('nb', '竖版海报', 'html')])
  for (const use of [undefined, 'kit@2']) {
    const goals = ['竖版海报', '海报'].map(goal => ({ goal, kind: 'html' as const, use }))
    const result = composeWorkflows([kit], { goals }, '竖版海报和海报')
    expect(result).toMatchObject({ status: 'ready', matched: [{ use: 'kit@2' }, { use: 'kit@2' }] })
  }
})

it('shows one operation per alternative instead of summing mutually exclusive options', () => {
  const items = ['横版', '竖版'].map((label, index) => ({
    ...method('m' + index, [{ ...node('ni', label, 'image'), task: '绘制会场' }]), aliases: ['活动海报'],
  }))
  const result = composeWorkflows(items, { goals: [{ goal: '活动海报', kind: 'image' }] }, '活动海报')
  expect(result.status).toBe('choice')
  expect(result.extraEffects).toEqual(['活动海报（m0@2）· 图片创作 × 1 · 绘制会场', '活动海报（m1@2）· 图片创作 × 1 · 绘制会场'])
})

it('reuses an explicitly requested search as the shared input in either goal order', () => {
  const search = node('ns', '查询排期', 'search')
  const form = method('form', [search, node('nf', '报名页', 'html', ['ns'])], ['nf'])
  const query = { goal: search.label, kind: search.kind }
  for (const goals of [[query, request.goals[0]], [request.goals[0], query]]) {
    const result = composeWorkflows([method('data', [search]), form], { goals, shared: query.goal }, '')
    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    expect(result.plan.nodes.filter(n => n.kind === 'search')).toHaveLength(1)
    expect(result.extraEffects).toContain('网页检索 × 1 · 查询排期')
  }
})

it('reuses a requested search beside a non-exact kit in either goal order but still asks before generating an image', async () => {
  const search = node('ns', '查询排期', 'search')
  const summary = node('nf', '活动摘要', 'worker', ['ns'])
  const data = method('data', [search])
  const form = method('form', [search, summary], ['nf'])
  const illustrated = method('form', [search, node('ni', '插图', 'image'),
    { ...node('nh', '图文素材', 'html', ['ni']), deliver: false },
    { ...summary, needs: ['ns', 'nh'] }], ['ni', 'nh', 'nf'])
  const kit = method('alt1', [node('na', '活动查询排期', 'search'), node('nb', '活动摘要', 'worker')])
  const query = { goal: search.label, kind: search.kind }
  const report = { goal: summary.label, kind: summary.kind }
  for (const goals of [[query, report], [report, query]]) {
    const resolve = (consumer: WorkflowLibraryItem) => resolveLibraryWorkflow(
      { enabled: async () => [data, consumer, kit] }, 'P', { goals, shared: query.goal }, '查询排期和活动摘要')
    const result = await resolve(form)
    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    expect(result.matched.map(m => m.use)).toEqual(goals[0] === query ? ['data@2', 'form@2'] : ['form@2', 'data@2'])
    expect(result.plan.nodes).toMatchObject([{ kind: 'search' }, { kind: 'worker', needs: [result.plan.nodes[0].id] }])
    expect(result.definition.nodes.filter(n => n.kind === 'tool').map(n => n.call.name)).toEqual(['web.search'])

    const pending = await resolve(illustrated)
    expect(pending).toMatchObject({ status: 'choice', matched: [] })
    expect(pending.candidates.find(c => c.use === 'form@2')?.effects).toContain('图片创作 × 1 · 插图')
    expect(pending.candidates.some(c => c.use === 'alt1@2')).toBe(true)
    expect(pending).not.toHaveProperty('definition')
  }
})

it('keeps the only complete kit on both goals when three single-page methods compete', async () => {
  const forms = ['A', 'B', 'C'].map(id => method(id, [{ ...node('nf', '报名页', 'html'), task: '风格' + id }]))
  const kit = method('kit', [node('na', '活动报名页', 'html'), node('nb', '竖版海报', 'pptx')])
  const input: WorkflowComposition = { goals: [request.goals[0], { goal: '竖版海报', kind: 'pptx' }] }
  const library = { enabled: async () => [...forms, kit] }
  const previous = await resolveLibraryWorkflow(library, 'P', input, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous.gaps.map(g => g.index)).toEqual([0, 1])
  for (const gap of previous.gaps) {
    const uses = gap.choices!.map(c => c.use)
    expect(uses).toContain('kit@2')
    expect(uses.length).toBeLessThanOrEqual(3)
    expect(previous.candidates.filter(c => c.index === gap.index).map(c => c.use)).toEqual(uses)
  }
  const result = await resolveLibraryWorkflow(library, 'P', input, instruction, undefined,
    { previous, choices: [{ index: 1, use: 'kit@2' }] })
  expect(result).toMatchObject({ status: 'ready', matched: [{ use: 'kit@2' }, { use: 'kit@2' }] })
})

it('falls back to single methods only when the unauthorized exact kit was automatic', async () => {
  const a = node('na', '报名页', 'html'), b = node('nb', '竖版海报', 'html')
  const kit = method('kit', [{ ...a, materials: [{ slot: '插图', kind: 'image' }] }, b])
  const library = { enabled: async () => [method('aa', [a]), method('bb', [b]), kit] }
  const result = await resolveLibraryWorkflow(library, 'P', request, instruction)
  expect(result).toMatchObject({ status: 'ready', matched: [{ use: 'aa@2' }, { use: 'bb@2' }] })
  const goals = request.goals.map(g => ({ ...g, use: 'kit@2' }))
  const denied = await resolveLibraryWorkflow(library, 'P', { ...request, goals }, instruction)
  expect(denied).toMatchObject({ status: 'unavailable', matched: [], candidates: [] })
  expect(denied.gaps[0].reason).toMatch(/插图.*授权/)
})

it('diagnoses expanded task and context limits before offering a kit', async () => {
  const form = method('form', [node('nf', '查找材料', 'files'), node('na', '报名页', 'html', ['nf'])])
  for (const field of ['task', 'context'] as const) {
    const value = field === 'task' ? 'X'.repeat(15994) + '{{需求}}' : 'X'.repeat(16000)
    const kit = method('kit', [{ ...node('na', '活动报名页', 'html'), [field]: value }, node('nb', '竖版海报', 'html')])
    const result = await resolveLibraryWorkflow({ enabled: async () => [form, kit] }, 'P', request, instruction)
    expect(result.candidates.map(c => c.use)).not.toContain('kit@2')
    expect(result.gaps.flatMap(g => g.choices?.map(c => c.use) ?? [])).not.toContain('kit@2')
    expect(result.candidates.map(c => c.use)).toContain('form@2')
    expect(result.gaps.some(g => g.reason.includes(field) && g.reason.includes('16000'))).toBe(true)
  }
})

const kitRequest: WorkflowComposition = { goals: [request.goals[0], { goal: '竖版海报', kind: 'pptx' }] }
const formNode = node('na', '报名页', 'html'), posterNode = node('nb', '竖版海报', 'pptx')
const singleForm = method('aa', [formNode])
const exactKits = ['kit1', 'kit2'].map(id => method(id, [formNode, { ...posterNode, task: '海报风格 ' + id }]))

it.each<[string, StudioNode]>([
  ['missing grant', { ...formNode, materials: [{ slot: '插图', kind: 'image' }] }],
  ['expanded task', { ...formNode, task: 'X'.repeat(15994) + '{{需求}}' }],
])('selects the only feasible exact kit before a partial match in either order (%s)', async (_, blockedForm) => {
  const kit = method('kit', [formNode, posterNode])
  const blocked = method('blocked', [blockedForm, posterNode])
  for (const items of [[singleForm, kit, blocked], [blocked, kit, singleForm]]) {
    const result = await resolveLibraryWorkflow({ enabled: async () => items }, 'P', kitRequest, instruction)
    expect(result).toMatchObject({ status: 'ready', matched: [{ use: 'kit@2' }, { use: 'kit@2' }], gaps: [] })
  }
})

it('keeps both exact kits selectable on both goals when only the page has a single method', async () => {
  const library = { enabled: async () => [singleForm, ...exactKits] }
  const previous = await resolveLibraryWorkflow(library, 'P', kitRequest, instruction)
  if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
  expect(previous.matched).toEqual([])
  expect(previous.gaps.map(g => g.index)).toEqual([0, 1])
  for (const gap of previous.gaps) {
    const choices = gap.choices!
    expect(choices.length).toBeLessThanOrEqual(3)
    expect(choices.filter(c => c.outputs.length > 1).map(c => c.use).sort()).toEqual(['kit1@2', 'kit2@2'])
    expect(previous.candidates.filter(c => c.index === gap.index).map(c => c.use)).toEqual(choices.map(c => c.use))
  }
  for (const [index, use] of ['kit1@2', 'kit2@2'].entries()) {
    const result = await resolveLibraryWorkflow(library, 'P', kitRequest, instruction, undefined,
      { previous, choices: [{ index, use }] })
    expect(result).toMatchObject({ status: 'ready', matched: [{ use }, { use }] })
  }
})

it('commits single matches ahead of competing exact kits only if they assemble together', () => {
  const singlePoster = method('bb', [
    { ...node('nh', '海报底稿', 'html'), deliver: false, materials: [{ slot: '插图', kind: 'image' }] },
    { ...posterNode, needs: ['nh'] },
  ])
  const items = [singleForm, singlePoster, ...exactKits]
  const denied = composeWorkflows(items, kitRequest, instruction)
  expect(denied).toMatchObject({ status: 'choice', matched: [], gaps: [{ index: 0 }, { index: 1 }] })
  for (const gap of denied.gaps) {
    expect(gap.choices?.map(c => c.use)).toEqual(expect.arrayContaining(['kit1@2', 'kit2@2']))
  }
  expect(composeWorkflows(items, kitRequest, instruction, lookup))
    .toMatchObject({ status: 'ready', matched: [{ use: 'aa@2' }, { use: 'bb@2' }] })
})

it.each([1, 2])('keeps %i non-exact kit(s) selectable on both goals beside a single page in either order', async count => {
  const kits = ['alt1', 'alt2'].slice(0, count).map(id => method(id, [
    formNode, { ...posterNode, label: '活动竖版海报', task: '海报风格 ' + id },
  ]))
  const uses = kits.map(kit => kit.id + '@2')
  const items = [singleForm, ...kits]
  for (const order of [items, [...items].reverse()]) {
    const library = { enabled: async () => order }
    const previous = await resolveLibraryWorkflow(library, 'P', kitRequest, instruction)
    if (previous.status !== 'choice') throw new Error(JSON.stringify(previous))
    expect(previous.matched).toEqual([])
    expect(previous.gaps.map(g => g.index)).toEqual([0, 1])
    for (const { index, choices } of previous.gaps) {
      expect(choices?.map(c => c.use)).toEqual(expect.arrayContaining(uses))
      expect(previous.candidates.filter(c => c.index === index).map(c => c.use)).toEqual(choices?.map(c => c.use))
      for (const use of uses) {
        const result = await resolveLibraryWorkflow(library, 'P', kitRequest, instruction, undefined,
          { previous, choices: [{ index, use }] })
        if (result.status !== 'ready') throw new Error(JSON.stringify(result))
        expect(result.matched.map(m => m.use)).toEqual([use, use])
        expect(result.definition.nodes.filter(n => n.kind === 'tool').map(n => n.call.name)).toEqual(['file.save', 'file.save'])
      }
    }
  }
})
