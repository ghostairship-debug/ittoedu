import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkflowLibraryAPI, WorkflowLibraryItem } from '../../src/shared/workbench/workflowLibrary'
import { compileStudioPlan, freezeStudioPlan, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { plannedWorkflowProduct } from '../../src/core/tools/WorkflowIntent'
import { blankBoard, connect, copyNodes, readBoard, removeSelection, researchPlan } from '../../src/renderer/workbench/studio/board'
import { legacyBoard, restoreLegacyBoard } from '../fixtures/legacyStudioBoards'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'
import { createWorkflow, resolveWorkflowInput, validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'

const original = window.desktopAPI
afterEach(() => { cleanup(); localStorage.clear(); window.desktopAPI = original })

it('keeps old Studio submissions replayable and binds publication only to this reviewed run', () => {
  const plan: StudioPlan = { name: 'Demo', brief: '', nodes: [
    { id: 'n1', kind: 'html', label: '示例', task: '制作示例', needs: [] },
  ] }
  const original = '/workflow Demo\n\n1. 示例（交互网页）\n制作示例\n\n按此工作流执行，汇总实际结果，列出来源和可用成果。'
  expect(freezeStudioPlan(plan, original).nodes).toEqual([
    { id: 'n1', label: '示例', needs: [], kind: 'worker', task: '制作示例\n请生成并验证候选文件 n1.html',
      capabilityProfile: 'general', delegation: { outputs: ['n1.html'] } },
  ])
  const reviewed = { ...plan, delivery: studioDeliverySelection(plan)! }
  expect(() => freezeStudioPlan(reviewed, original)).toThrow('不一致')
  expect(() => readBoard({ ...blankBoard(), plan: reviewed })).toThrow()
  expect(() => compileStudioPlan({ ...reviewed, delivery: { ...reviewed.delivery, nodes: ['n2'] } })).toThrow('交付选择')
  for (const [kind, count] of [['story', 3], ['report', 2], ['data', 1], ['app', 1]] as const) {
    const board = legacyBoard(kind).plan, run = { ...board, delivery: studioDeliverySelection(board) }
    const graph = validateWorkflowDefinition(freezeStudioPlan(run, studioInstruction(run)))
    expect(graph.nodes.filter(node => plannedWorkflowProduct(graph, node))).toHaveLength(count)
  }
})

it('keeps the app deliverable ahead of its review and respects an explicit candidate-only run', () => {
  const onRun = vi.fn<(plan: StudioPlan) => void>()
  restoreLegacyBoard('app-review', 'app')
  render(<WorkflowStudio workspaceId="app-review" draft="" route="test" onClose={vi.fn()} onRun={onRun}/>)
  fireEvent.click(screen.getByText('运行流程'))
  const html = screen.getByRole('checkbox', { name: /\.html$/ })
  expect(html).toBeChecked()
  fireEvent.click(html)
  fireEvent.click(screen.getByText('确认运行'))
  const [plan] = onRun.mock.calls[0]!
  const graph = compileStudioPlan(plan)
  expect(graph.nodes).toHaveLength(3)
  expect(graph.nodes[1]).toMatchObject({ singlePass: true, delegation: { delivery: 'text' }, product: { format: 'text' } })
  expect(graph.nodes[2]).not.toHaveProperty('singlePass')
  expect(graph.nodes[2].needs).toContain(graph.nodes[1].id)
  expect(graph.nodes.some(n => n.kind === 'tool' && n.call.name === 'file.save')).toBe(false)
})

it('saves and reconnects a selected fragment without sending its example or library to the model', async () => {
  const entries: WorkflowLibraryItem[] = []
  const api: WorkflowLibraryAPI = {
    list: vi.fn(async () => [...entries]),
    save: async (workspace, draft, previous) => {
      expect(workspace).toBe('fragments')
      const result = { ...draft, id: previous?.id ?? 'reusable', revision: (previous?.revision ?? 0) + 1, updatedAt: 1 }
      entries[0] = result
      return result
    }, remove: vi.fn(),
  }
  window.desktopAPI = { ...original, workflowLibrary: api }
  const onRun = vi.fn<(plan: StudioPlan) => void>()
  restoreLegacyBoard('fragments', 'app')
  render(<WorkflowStudio workspaceId="fragments" draft="" route="test" onClose={vi.fn()} onRun={onRun}/>)
  expect(api.list).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('开发应用', { selector: '.studio-node-body strong' }), { shiftKey: true })
  fireEvent.click(screen.getByText('存为片段 · 1'))
  fireEvent.change(screen.getByLabelText('别名或用途'), { target: { value: '私有别名' } })
  fireEvent.click(screen.getByLabelText('允许内置 AI 在此工作空间使用'))
  await waitFor(() => expect(screen.getByText('存入流程库')).toBeEnabled())
  fireEvent.click(screen.getByText('存入流程库'))
  await screen.findByText('开发应用 · 第 1 版')
  expect(entries[0]).toMatchObject({ enabled: true, aliases: ['私有别名'], inputs: [{ label: '交互设计' }] })
  fireEvent.click(screen.getByLabelText('关闭流程库'))
  fireEvent.click(screen.getByRole('button', { name: '新建工作流' }))
  fireEvent.click(screen.getByText('添加第一个节点'))
  fireEvent.click(screen.getByRole('button', { name: '分析与写作' }))
  fireEvent.change(screen.getByLabelText('任务内容'), { target: { value: '确定用途' } })
  fireEvent.click(screen.getByRole('button', { name: '流程库' }))
  fireEvent.change(screen.getByLabelText('查找流程'), { target: { value: '私有别名' } })
  fireEvent.click(await screen.findByText('开发应用'))
  const upstream = screen.getByLabelText(/接收上游 · 交互设计/) as HTMLSelectElement
  expect(screen.getByText('插入画布')).toBeDisabled()
  fireEvent.change(upstream, { target: { value: upstream.options[1].value } })
  fireEvent.change(screen.getByLabelText('本次要求'), { target: { value: '课堂投票' } })
  fireEvent.click(screen.getByText('插入画布'))
  expect(onRun).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('运行流程'))
  fireEvent.click(screen.getByText('确认运行'))
  const [plan] = onRun.mock.calls[0]!
  const [input, output] = compileStudioPlan(plan).nodes
  expect(output).toMatchObject({ needs: [input.id], shared: '课堂投票', singlePass: true })
  expect(input).not.toHaveProperty('shared')
  expect(studioInstruction(plan)).not.toMatch(/专注计时器|私有别名/)
  expect(plan.nodes[1].origin).toMatchObject({ id: entries[0].id, revision: 1 })
  fireEvent.change(screen.getByLabelText('任务内容'), { target: { value: '调整原来的投票方式' } })
  expect(screen.queryByText(/引用自流程库/)).toBeNull()
  expect(entries[0].plan.nodes[0].task).toContain('响应式')
})

it('offers leaf files at review, shows the saved receipt and chooses a fresh name on another run', () => {
  const onRun = vi.fn<(plan: StudioPlan) => void>()
  const props = { workspaceId: 'delivery', draft: '', route: 'test', onClose: vi.fn(), onRun }
  restoreLegacyBoard(props.workspaceId, 'story')
  const view = render(<WorkflowStudio {...props}/>)
  fireEvent.click(screen.getByText('运行流程'))
  const word = screen.getByRole('checkbox', { name: /\.docx$/ })
  expect(word).toBeChecked()
  fireEvent.click(word)
  fireEvent.click(screen.getByText('确认运行'))
  const [first] = onRun.mock.calls[0]!
  const workflow = createWorkflow(freezeStudioPlan(first, studioInstruction(first)))
  const html = first.nodes.find(n => n.kind === 'html')!, docx = first.nodes.find(n => n.kind === 'docx')!
  expect(workflow.nodes[docx.id + ':save']).toBeUndefined()
  workflow.nodes[html.id]!.status = workflow.nodes[html.id + ':save']!.status = 'succeeded'
  view.rerender(<WorkflowStudio {...props} runningPlan={first} workflow={workflow}/>)
  fireEvent.click(screen.getByRole('button', { name: /^交互网页/ }))
  expect(screen.getByText(/^已保存 · 02-交互网页-.*\.html$/)).toBeVisible()
  fireEvent.click(screen.getByText('运行流程'))
  fireEvent.click(screen.getByText('确认运行'))
  const [next] = onRun.mock.calls[1]!
  expect(next.delivery!.key).not.toBe(first.delivery!.key)
  expect(next.delivery!.nodes).toContain(docx.id)
})

it('validates actual host graphs, compiles independent searches and a result-consuming join', () => {
  for (const name of ['research','visual','data','story','app','report'] as const) {
    const plan = legacyBoard(name).plan
    expect(validateWorkflowDefinition(compileStudioPlan(plan))).toMatchObject({ schemaVersion: 2 })
  }
  const mixed = researchPlan(['https://example.com/news', 'exhibition'])
  expect(validateWorkflowDefinition(compileStudioPlan(mixed.plan)).nodes[0]).toMatchObject({
    kind: 'tool', call: { name: 'web.open', input: { url: 'https://example.com/news' } } })
  for (const task of ['file:///local', 'https://user:password@example.org/', 'javascript:alert(1)']) {
    mixed.plan.nodes[0].task = task
    expect(() => compileStudioPlan(mixed.plan)).toThrow()
  }
  const { plan } = researchPlan(['A','B',' A ','', 'C'])
  const state = createWorkflow(compileStudioPlan(plan))
  const front = () => state.definition.nodes.filter(node => state.nodes[node.id].status === 'pending'
    && node.needs?.every(id => state.nodes[id].status === 'succeeded') !== false).map(node => node.id)
  expect(front()).toEqual(plan.nodes.slice(0, 3).map(n => n.id))
  plan.nodes.slice(0, 3).forEach(n => { state.nodes[n.id].status = 'succeeded' })
  expect(front()).toEqual([plan.nodes[3].id])
  expect(() => freezeStudioPlan(plan, '/workflow other')).toThrow('不一致')
  expect(() => freezeStudioPlan(plan, studioInstruction(plan), 'adjust')).toThrow()
  expect(() => compileStudioPlan({ ...plan, nodes: [{ ...plan.nodes[0], call: 'file.write' } as any] })).toThrow()
})

it('only uses a resolved result from a preceding image and never accepts arbitrary handles', () => {
  const board = legacyBoard('visual'), graph = compileStudioPlan(board.plan)
  const second = graph.nodes[1]
  if (second.kind !== 'tool') throw new Error('expected image tool')
  expect(second.call.name).toBe('image.edit')
  expect(resolveWorkflowInput(second.call.input, () => ({ kind: 'read', data: { snapshot: { resources: [{ source: 'owned-image' }] } } })))
    .toMatchObject({ references: ['owned-image'] })
  expect(() => resolveWorkflowInput(second.call.input, () => undefined)).toThrow()
  expect(() => connect(board, graph.nodes[1].id, graph.nodes[0].id)).toThrow('循环')
  expect(() => readBoard({ ...board, plan: { ...board.plan, nodes: board.plan.nodes.map((n, i) =>
    i === 1 ? { ...n, kind: 'worker' } : n) } })).toThrow('图片结果')
  expect(removeSelection(board, [graph.nodes[0].id]).plan.nodes.every(n => !n.needs.length)).toBe(true)
  expect(() => readBoard({ ...board, permission: 'full' })).toThrow()
})

it('gives HTML only the first result of each directly connected image in connection order', () => {
  const onRun = vi.fn<(plan: StudioPlan) => void>()
  restoreLegacyBoard('html-images', 'visual')
  render(<WorkflowStudio workspaceId="html-images" draft="" route="test" onClose={vi.fn()} onRun={onRun}/>)
  fireEvent.click(screen.getByText('添加节点'))
  fireEvent.click(screen.getByRole('button', { name: '交互网页' }))
  fireEvent.change(screen.getByLabelText('任务内容'), { target: { value: '用两张配图制作网页' } })
  for (const name of ['03 · 黄昏 · 竖版', '02 · 清晨 · 横版']) fireEvent.click(screen.getByRole('checkbox', { name }))
  fireEvent.click(screen.getByText('运行流程'))
  fireEvent.click(screen.getByText('确认运行'))
  const [plan] = onRun.mock.calls[0]!
  const graph = validateWorkflowDefinition(freezeStudioPlan(plan, studioInstruction(plan)))
  const [original, morning, evening, page] = graph.nodes
  if (page?.kind !== 'worker') throw new Error('expected HTML worker')
  expect(page.needs).toEqual([evening!.id, morning!.id])
  const resolve = (id: string) => ({ kind: 'read', data: { snapshot: { resources: [{ source: id }, { source: 'other' }] } } })
  expect(resolveWorkflowInput(page.delegation, resolve)).toEqual({
    outputs: [page.product!.file], sources: [evening!.id, morning!.id],
  })
  expect(plannedWorkflowProduct(graph, graph.nodes[4]!)).toEqual({ file: page.product!.file, portableHtml: true })
  expect(() => resolveWorkflowInput(page.delegation, id => id === original!.id ? resolve(id) : undefined)).toThrow()
})

it('keeps drafts isolated by workspace, persists edits and requires explicit review before sending', () => {
  const props = { workspaceId: 'alpha', draft: '自己的草稿', route: 'test', onClose: vi.fn(), onRun: vi.fn() }
  restoreLegacyBoard(props.workspaceId)
  const view = render(<WorkflowStudio {...props}/>)
  fireEvent.change(screen.getByLabelText('流程名称'), { target: { value: '甲的研究' } })
  fireEvent.click(screen.getByTitle('撤销'))
  expect(screen.getByLabelText('流程名称')).toHaveValue('并行调研')
  fireEvent.click(screen.getByTitle('重做'))
  view.unmount()
  const next = render(<WorkflowStudio {...props} workspaceId="beta"/>)
  expect(screen.getByLabelText('流程名称')).toHaveValue('新工作流')
  expect(screen.getByText('添加第一个节点')).toBeVisible()
  expect(screen.getByText('运行流程')).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '从示例新建' }))
  fireEvent.click(screen.getByText('调研、报告与演示', { selector: 'button' }))
  expect(screen.getByLabelText('流程名称')).toHaveValue('调研、报告与演示')
  expect(screen.getByText('研究简报', { selector: '.studio-node-body strong' })).toBeVisible()
  expect(props.onRun).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('选择工作流'), { target: { value: 'local' } })
  expect(screen.getByText('添加第一个节点')).toBeVisible()
  next.unmount()
  render(<WorkflowStudio {...props}/>)
  expect(screen.getByLabelText('流程名称')).toHaveValue('甲的研究')
  fireEvent.click(screen.getByText('运行流程'))
  expect(screen.getByText('确认运行')).toBeDisabled()
  expect(props.onRun).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('将当前草稿加入共同要求一并发送'))
  fireEvent.click(screen.getByText('确认运行'))
  expect(props.onRun).toHaveBeenCalledWith(expect.objectContaining({ name: '甲的研究', brief: '自己的草稿' }))
})

it('keeps studio edits across conversations without carrying over a pending submission', () => {
  const props = { workspaceId: 'alpha', draft: '甲', route: 'test', onClose: vi.fn(), onRun: vi.fn() }
  restoreLegacyBoard(props.workspaceId)
  const view = render(<WorkflowStudio {...props} conversationId="first"/>)
  fireEvent.click(screen.getByText('检索 1'))
  fireEvent.change(screen.getByLabelText('节点名称'), { target: { value: '已编辑节点' } })
  fireEvent.click(screen.getByText('运行流程'))
  fireEvent.click(screen.getByLabelText('将当前草稿加入共同要求一并发送'))
  expect(screen.getByText('确认运行')).toBeEnabled()
  view.rerender(<WorkflowStudio {...props} conversationId="first" draft="乙"/>)
  expect(screen.getByText('确认运行')).toBeDisabled()
  view.rerender(<WorkflowStudio {...props} conversationId="second" draft="乙"/>)
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByText('批量调研'))
  const prompt = '例如，比较多个市场或研究问题'
  fireEvent.change(screen.getByPlaceholderText(prompt), { target: { value: '尚未完成的检索词' } })
  view.rerender(<WorkflowStudio {...props} conversationId="first"/>)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByLabelText('节点名称')).toHaveValue('已编辑节点')
  fireEvent.click(screen.getByText('批量调研'))
  expect(screen.getByPlaceholderText(prompt)).toHaveValue('尚未完成的检索词')
  expect(props.onRun).not.toHaveBeenCalled()
})

it('keeps a legacy graph stable after reopening and does not overwrite another window', () => {
  const props = { workspaceId: 'alpha', draft: '', route: 'test', onClose: vi.fn(), onRun: vi.fn(), readOnly: true }
  restoreLegacyBoard(props.workspaceId)
  const initial = render(<WorkflowStudio {...props}/>)
  const key = 'guoling.studio.v1:alpha'
  const first = localStorage.getItem(key)
  expect(first).toContain('并行调研')
  initial.unmount()
  render(<WorkflowStudio {...props}/>)
  expect(localStorage.getItem(key)).toEqual(first)
  localStorage.setItem(key, 'other window')
  fireEvent.change(screen.getByLabelText('流程名称'), { target: { value: '保留外部更新' } })
  expect(localStorage.getItem(key)).toEqual('other window')
  expect(screen.getByText(/其他窗口已更新/)).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText('关闭提示'))
  fireEvent.change(screen.getByLabelText('流程名称'), { target: { value: '仍在编辑' } })
  expect(screen.queryByText(/其他窗口已更新/)).toBeNull()
  expect(screen.getByText('未保存')).toBeVisible()
  expect(localStorage.getItem(key)).toEqual('other window')
  fireEvent.click(screen.getByText('运行流程'))
  expect(screen.getByText('确认运行')).toBeDisabled()
  expect(screen.getByText(/只读权限只支持/)).toBeInTheDocument()
})

it('preserves selected inputs when copying a board and drops them on disconnection', () => {
  const board = researchPlan(['left', 'right'])
  const [left, , join] = board.plan.nodes
  join.inputNeeds = [left.id]
  const { board: copied, ids } = copyNodes(board, board.plan.nodes)
  expect(readBoard(copied).plan.nodes.at(-1)?.inputNeeds).toEqual([ids[0]])
  expect(readBoard(connect(board, left.id, join.id)).plan.nodes.at(-1)?.inputNeeds).toEqual([])
  expect(readBoard(removeSelection(board, [left.id])).plan.nodes.at(-1)?.inputNeeds).toEqual([])
})
