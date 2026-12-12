import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { compileStudioPlan, freezeStudioPlan, studioInstruction } from '../../src/shared/workbench/studioPlan'
import { connect, readBoard, removeNode, researchPlan, template } from '../../src/renderer/workbench/studio/board'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'
import { createWorkflow, readyWorkflowNodes, resolveWorkflowInput, validateWorkflowDefinition } from '../../src/main/workbench/execution/workflowGraph'

afterEach(() => { cleanup(); localStorage.clear() })

it('validates actual host graphs, compiles independent searches and a result-consuming join', () => {
  for (const name of ['research','visual','data','story','app','report'] as const) {
    const plan = template(name).plan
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
  const front = () => readyWorkflowNodes(state, () => undefined).ready.map(node => node.id)
  expect(front()).toEqual(plan.nodes.slice(0, 3).map(n => n.id))
  plan.nodes.slice(0, 3).forEach(n => { state.nodes[n.id].status = 'succeeded' })
  expect(front()).toEqual([plan.nodes[3].id])
  expect(() => freezeStudioPlan(plan, '/workflow other')).toThrow('不一致')
  expect(() => freezeStudioPlan(plan, studioInstruction(plan), 'adjust')).toThrow()
  expect(() => compileStudioPlan({ ...plan, nodes: [{ ...plan.nodes[0], call: 'file.write' } as any] })).toThrow()
})

it('only uses a resolved result from a preceding image and never accepts arbitrary handles', () => {
  const board = template('visual'), graph = compileStudioPlan(board.plan)
  const second = graph.nodes[1]
  if (second.kind !== 'tool') throw new Error('expected image tool')
  expect(second.call.name).toBe('image.edit')
  expect(resolveWorkflowInput(second.call.input, () => ({ kind: 'read', data: { snapshot: { resources: [{ source: 'owned-image' }] } } })))
    .toMatchObject({ references: ['owned-image'] })
  expect(() => resolveWorkflowInput(second.call.input, () => undefined)).toThrow()
  expect(() => connect(board, graph.nodes[1].id, graph.nodes[0].id)).toThrow('循环')
  expect(() => readBoard({ ...board, plan: { ...board.plan, nodes: board.plan.nodes.map((n, i) =>
    i === 1 ? { ...n, kind: 'html' } : n) } })).toThrow('图片结果')
  expect(removeNode(board, graph.nodes[0].id).plan.nodes.every(n => !n.needs.length)).toBe(true)
  expect(() => readBoard({ ...board, permission: 'full' })).toThrow()
})

it('keeps drafts isolated by workspace, persists edits and requires explicit review before sending', () => {
  const props = { workspaceId: 'alpha', draft: '自己的草稿', route: 'test', onClose: vi.fn(), onRun: vi.fn() }
  const view = render(<WorkflowStudio {...props}/>)
  fireEvent.change(screen.getByLabelText('流程名称'), { target: { value: '甲的研究' } })
  fireEvent.click(screen.getByTitle('撤销'))
  expect(screen.getByLabelText('流程名称')).toHaveValue('并行调研')
  fireEvent.click(screen.getByTitle('重做'))
  view.unmount()
  const next = render(<WorkflowStudio {...props} workspaceId="beta"/>)
  expect(screen.getByLabelText('流程名称')).toHaveValue('并行调研')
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

it('keeps the initial graph stable after reopening and does not overwrite another window', () => {
  const props = { workspaceId: 'alpha', draft: '', route: 'test', onClose: vi.fn(), onRun: vi.fn(), readOnly: true }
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
  fireEvent.click(screen.getByText('运行流程'))
  expect(screen.getByText('确认运行')).toBeDisabled()
  expect(screen.getByText(/只读权限只支持/)).toBeInTheDocument()
})
