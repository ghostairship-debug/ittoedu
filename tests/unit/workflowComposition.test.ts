import { expect, it } from 'vitest'
import { z } from 'zod'
import { composeWorkflows, insertLibraryItem, libraryDraft, workflowCompositionSchema, workflowHints } from '../../src/shared/workbench/workflowComposition'
import { compileStudioPlan, type StudioKind, type StudioNode, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { workflowLibraryDraftSchema, type WorkflowLibraryItem } from '../../src/shared/workbench/workflowLibrary'
import { validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'

const node = (id: string, label: string, kind: StudioKind, needs: string[] = [], task = label): StudioNode =>
  ({ id, label, kind, needs, task })
function entry(id: string, nodes: StudioNode[], selected?: string[]): WorkflowLibraryItem {
  const draft = libraryDraft({ name: nodes.at(-1)!.label, brief: '示例主题不能自动带入', nodes }, selected)
  return { ...workflowLibraryDraftSchema.parse(draft), enabled: true, id, revision: 2, updatedAt: 1 }
}
const facts = node('nf', '资料核查', 'worker', [], '核对 {{需求}} 并保留出处')
const source = entry('s', [facts])
const doc = node('nd', '引文简报', 'docx', ['nf'])
const ppt = node('np', '校长演示', 'pptx', ['nf'])
const brief = entry('b', [facts, doc], ['nd'])
const slides = entry('p', [facts, ppt], ['np'])
const goals = [{ goal: '带出处的引文简报', kind: 'docx' }, { goal: '校长演示', kind: 'pptx' }] as const
const shared = '食堂周转餐具的同一批资料'
const batch = { goals: [...goals], shared }

it('uses operations only for short suggestions, not for automatic selection or disclosure', () => {
  const note = entry('version', [node('npage', '版本记录', 'html', [], '支持对比修改前后差异，离线浏览。内部样例 PRIVATE')])
  const catalog = [note, ...Array.from({ length: 12 }, (_, i) =>
    entry('other' + i, [node('n1', '画册' + i, 'html', [], '展示封面，离线浏览。')]))]
  const goal = '需要一个能对比修改的页面'
  expect(workflowHints(catalog, goal)).toEqual([{ name: '版本记录', kinds: ['html'] }])
  expect(composeWorkflows(catalog, { goals: [{ goal, kind: 'html' }] }, goal).status).not.toBe('ready')
  expect(workflowHints(catalog, '离线浏览')).toEqual([])
  const names = catalog.slice(1).map(i => i.plan.name)
  expect(workflowHints(catalog, names.join(' '))).toHaveLength(10)
  const selected = composeWorkflows(catalog, { goals: [{ goal, kind: 'html', recipe: '版本记录' }] }, goal)
  expect(selected.status).toBe('ready')
  if (selected.status === 'ready') expect(selected.plan.name).toBe(goal)
  expect(workflowHints([{ ...note, enabled: false }], goal)).toEqual([])
})

it('resolves a batch locally through one explicitly shared source and only publishes the two products', () => {
  const catalog = [source, brief, slides]
  const result = composeWorkflows(catalog, batch, '核对资料，给校长的简报和演示都保留出处')
  expect(result.status).toBe('ready')
  if (result.status !== 'ready') throw Error(JSON.stringify(result))
  const graph = validateWorkflowDefinition(compileStudioPlan(result.plan))
  expect(graph.nodes).toHaveLength(5)
  const workers = graph.nodes.filter(n => n.kind === 'worker')
  expect(workers[0]).toMatchObject({ task: '核对 ' + shared + ' 并保留出处', shared })
  expect(workers.slice(1).map(n => n.needs)).toEqual([[workers[0].id], [workers[0].id]])
  expect(graph.nodes.filter(n => n.kind === 'tool').map(n => n.call.name)).toEqual(['file.save', 'file.save'])
  expect(JSON.stringify(result)).not.toContain('示例主题')
  const independent = composeWorkflows(catalog, { goals: [...goals] }, '')
  expect(independent.status === 'ready' && independent.plan.nodes.filter(n => n.kind === 'worker')).toHaveLength(2)
  const whole = composeWorkflows([entry('kit', [facts, doc, ppt])], batch, '')
  expect(whole.status === 'ready' && whole.plan.nodes).toHaveLength(3)
})

it('distinguishes a new flow from inserting beside the only unfinished node', () => {
  const draft = node('nDraft', '手改标题', 'worker', [], '')
  const existing = { name: '我的流程', brief: '', nodes: [draft] }
  expect(insertLibraryItem(existing, source, {}, shared)).toMatchObject({
    name: existing.name, nodes: [draft, { label: '资料核查', context: shared }],
  })
  expect(insertLibraryItem(null, source, {}, shared)).toMatchObject({
    name: source.plan.name, brief: shared, nodes: [{ label: '资料核查' }],
  })
})

it('preserves ordered cut edges and local context without publishing intermediates on insertion', () => {
  const left = node('na', '左', 'image'), middle = node('nb', '中', 'image'), right = node('nc', '右', 'image')
  const page = node('nh', '网页', 'html', ['nc', 'nb', 'na'], '制作{{需求}}')
  const fragment = entry('piece', [left, middle, right, page, node('nr', '复核', 'worker', ['nh'])], ['nb', 'nh'])
  const board: StudioPlan = { name: '已有', brief: '全局', nodes: [left, right] }
  const inserted = insertLibraryItem(board, fragment, { na: 'na', nc: 'nc' }, '新网页')
  expect(inserted.brief).toBe('全局')
  expect(inserted.nodes.slice(0, 2)).toEqual(board.nodes)
  expect(inserted.nodes.at(-1)).toMatchObject({ needs: ['nc', inserted.nodes[2].id, 'na'], task: '制作新网页',
    context: '新网页', deliver: false, origin: { id: fragment.id, revision: 2, node: 'nh' } })
  expect(() => insertLibraryItem(board, fragment, { na: 'na' }, '新网页')).toThrow('上游')
  expect(() => insertLibraryItem(board, fragment, { na: 'na', nc: 'nc' })).toThrow('需求')
})

it('freezes the intended prerequisite, prunes unrelated effects and never rebinds retired sources by label', () => {
  const producer = entry('s', [facts, node('ni', '不相关的生图', 'image')])
  const fromVersion = entry('b', [{ ...facts, origin: { id: producer.id, revision: 2, node: 'nf' } }, doc], ['nd'])
  const other = { ...source, id: 'other' }
  const run = (item: WorkflowLibraryItem) => composeWorkflows([fromVersion, other, item], { goals: [goals[0]] }, '')
  const result = run(producer)
  expect(result.status === 'ready' && result.plan.nodes.map(n => n.kind)).toEqual(['worker', 'docx'])
  expect(run({ ...producer, enabled: false }).status).toBe('unavailable')
  expect(run({ ...producer, revision: 3 }).status).toBe('unavailable')
  expect(composeWorkflows([other, source, brief], { goals: [goals[0]] }, '').status).toBe('unavailable')
})

it('shares a common ancestor once across different ports and shows nested external actions before execution', () => {
  const query = node('nq', '查证', 'search', [], '{{需求}}')
  const a = node('na', '原文摘录', 'worker', ['nq']), b = node('nb', '统计摘要', 'worker', ['nq'])
  const catalog = [entry('q', [query, a, b]),
    entry('d', [a, { ...doc, needs: ['na'] }], ['nd']),
    entry('p', [b, { ...ppt, needs: ['nb'] }], ['np'])]
  const suggested = composeWorkflows(catalog, batch, '')
  expect(suggested).toMatchObject({ status: 'choice', gaps: [{ choices: [{ effects: [expect.stringContaining(shared)] }] }] })
  const chosen = composeWorkflows(catalog, { shared, goals: [{ ...goals[0], use: 'd@2' }, goals[1]] }, '')
  if (chosen.status !== 'ready') throw Error(JSON.stringify(chosen))
  const graph = validateWorkflowDefinition(compileStudioPlan(chosen.plan))
  const searches = graph.nodes.filter(n => n.kind === 'tool' && n.call.name === 'web.search')
  expect(searches).toHaveLength(1)
  expect(graph.nodes.filter(n => n.needs?.includes(searches[0].id)).map(n => n.label)).toEqual([a.label, b.label])
})

it('does not infer an action from a similarly named item or silently introduce a remote dependency', () => {
  const web = entry('w', [node('nw', '查询', 'search', [], '{{需求}}'), node('nd', '引文简报', 'docx', ['nw'])])
  const proposed = composeWorkflows([web], { goals: [goals[0]] }, '')
  expect(proposed).toMatchObject({ status: 'choice', gaps: [{ choices: [{ use: 'w@2', effects: [expect.stringContaining('检索')] }] }] })
  const chosen = { goals: [{ ...goals[0], use: 'w@2' }] }
  expect(composeWorkflows([web], chosen, '').status).toBe('ready')
  expect(composeWorkflows([{ ...web, revision: 3 }], chosen, '').status).toBe('unavailable')
  const other = entry('o', [node('no', '内部简报', 'docx')])
  expect(composeWorkflows([other], { goals: [goals[0]] }, '').status).toBe('choice')
  expect(composeWorkflows([other], { goals: [{ goal: '内部简报', kind: 'html' }] }, '').status).toBe('unavailable')
  expect(composeWorkflows([other], { goals: [{ goal: '长笛转谱' }] }, '').status).toBe('unavailable')
})

it('suggests default labels without running an unrelated recipe or a singleton bundle', () => {
  const wedding = entry('inv', [node('ni', '交互网页', 'html', [], '婚礼邀请')])
  wedding.plan.name = '婚礼邀请'
  const page = { goal: '地理交互网页', kind: 'html' } as const
  expect(composeWorkflows([wedding], { goals: [page] }, '')).toMatchObject({ status: 'choice' })
  const pair = entry('pair', [...wedding.plan.nodes, node('np', '演示文稿', 'pptx')])
  pair.plan.name = '婚礼套装'
  const goals = [page, { goal: '地理演示文稿', kind: 'pptx' } as const]
  expect(composeWorkflows([pair], { goals }, '').status).toBe('choice')
  const twins = entry('twins', [node('n1', '地理', 'html'), node('n2', '婚礼', 'html')])
  expect(composeWorkflows([twins], { goals: [page, page] }, '').status).toBe('choice')
})

it('keeps same-format output labels across an extra action choice without rewriting the tasks', () => {
  const kit = entry('kit', [node('ns', '公共资料', 'search', [], '{{需求}}'),
    node('na', '预约表单', 'html', ['ns']), node('nb', '图文海报', 'html', ['ns'])])
  kit.plan.name = '展会整包'
  const goals = [
    { goal: '制作招贴页', kind: 'html' as const, recipe: '图文海报', targetFile: 'poster.html' },
    { goal: '制作访客登记页', kind: 'html' as const, recipe: '预约表单', targetFile: 'form.html' },
  ]
  expect(workflowHints([kit], '使用展会整包')[0].labels).toEqual(['预约表单', '图文海报'])
  expect(composeWorkflows([kit], { goals }, '').status).toBe('choice')
  const pinned = { goals: goals.map(g => ({ ...g, use: 'kit@2' })) }
  const chosen = composeWorkflows([kit], pinned, '')
  if (chosen.status !== 'ready') throw Error(JSON.stringify(chosen))
  expect(chosen.plan.name).toBe('制作招贴页、制作访客登记页')
  expect(chosen.plan.nodes.map(n => n.targetFile)).toEqual([undefined, 'form.html', 'poster.html'])
  expect(composeWorkflows([{ ...kit, revision: 3 }], pinned, '').status).toBe('unavailable')
})

it('reuses one upstream instance within a single goal even without shared', () => {
  const a = node('na', '原文摘录', 'worker', ['nf']), b = node('nb', '统计摘要', 'worker', ['nf'])
  const producer = entry('q', [facts, a, b])
  const report = entry('report', [a, b, { ...doc, needs: ['na', 'nb'] }], ['nd'])
  const result = composeWorkflows([producer, report], { goals: [goals[0]] }, '')
  if (result.status !== 'ready') throw Error(JSON.stringify(result))
  expect(result.plan.nodes.map(n => n.label)).toEqual([facts.label, a.label, b.label, doc.label])
  expect(result.plan.nodes.slice(1, 3).map(n => n.needs)).toEqual([[result.plan.nodes[0].id], [result.plan.nodes[0].id]])
})

it('publishes a requested upstream file once if its input is identical, regardless of request order', () => {
  const table = node('nt', '销量明细', 'xlsx'), tableGoal = { goal: table.label, kind: table.kind }
  const catalog = [entry('data', [table]), entry('report', [table, { ...doc, needs: ['nt'] }], ['nd'])]
  for (const pair of [[tableGoal, goals[0]], [goals[0], tableGoal]]) {
    const result = composeWorkflows(catalog, { goals: pair, shared: table.label }, '')
    if (result.status !== 'ready') throw Error(JSON.stringify(result))
    const graph = validateWorkflowDefinition(compileStudioPlan(result.plan))
    expect(graph.nodes.filter(n => n.kind === 'worker')).toHaveLength(2)
    expect(graph.nodes.filter(n => n.kind === 'tool')).toHaveLength(2)
  }
  const distinct = composeWorkflows(catalog, { goals: [tableGoal, goals[0]], shared: '不同日期' }, '')
  expect(distinct.status === 'ready' && distinct.plan.nodes).toHaveLength(3)
})

it('keeps a fixed model schema and bounded differences even among hundreds of variants', () => {
  const schema = JSON.stringify(z.toJSONSchema(workflowCompositionSchema))
  const variants = Array.from({ length: 498 }, (_, i) => entry('v' + i,
    [node('n' + i, '校长演示', 'pptx', [], '第' + i + '版工作空间内容' + '甲'.repeat(1000))]))
  const result = composeWorkflows([source, brief, ...variants], batch, '食堂校长演示')
  expect(result.status).toBe('choice')
  if (result.status === 'ready') throw Error()
  expect(result.gaps).toHaveLength(1)
  expect(result.gaps[0].choices).toHaveLength(3)
  expect(JSON.stringify(result).length).toBeLessThan(1000)
  expect(schema).not.toContain('校长演示')
  const copies = variants.map(v => ({ ...slides, id: v.id }))
  expect(composeWorkflows([source, brief, ...copies], batch, '').status).toBe('ready')
})

it('keeps wait-only and selected edges distinct across library cuts and new node IDs', () => {
  const left = node('na', '左', 'worker'), middle = node('nb', '中', 'worker'), right = node('nc', '右', 'worker')
  const joined = { ...node('nj', '汇总', 'worker', ['na', 'nb', 'nc']), inputNeeds: ['nb', 'nc'] }
  const fragment = entry('piece', [left, middle, right, joined], ['nb', 'nj'])
  const board: StudioPlan = { name: '已有', brief: '', nodes: [left, right] }
  const inserted = insertLibraryItem(board, fragment, { na: 'na', nc: 'nc' })
  const graph = validateWorkflowDefinition(compileStudioPlan(inserted))
  expect(graph.nodes.at(-1)).toMatchObject({ needs: ['na', inserted.nodes[2].id, 'nc'], inputNeeds: [inserted.nodes[2].id, 'nc'] })
})

it.each(['single', 'multi', 'image'] as const)('requires a version choice for %s even on exact and bundle matches', mode => {
  const page = node('nh', '班级看板', 'html')
  const nodes: StudioNode[] = mode === 'image' ? [node('ni', '背景', 'image'), { ...page, needs: ['ni'] }]
    : [{ ...page, author: { action: 'create', mode: 'html', memory: 'work', observation: mode } }]
  const single = entry('page', nodes)
  const target = { kind: page.kind, goal: page.label, targetFile: 'a.html' }
  const discovered = composeWorkflows([single], { goals: [target] }, page.label)
  expect(discovered).toMatchObject({ status: 'choice', matched: [], candidates: [{ use: 'page@2' }] })
  expect(discovered.extraEffects.join('')).toMatch(/观察|图片创作/)
  expect(composeWorkflows([single], { goals: [{ ...target, use: 'page@2' }] }, '').status).toBe('ready')
  const bundle = entry('kit', [...nodes, { ...doc, needs: [] }])
  expect(composeWorkflows([bundle], { goals: [target, goals[0]] }, '').status).toBe('choice')
})
