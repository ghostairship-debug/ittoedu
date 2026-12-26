import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restoreLegacyBoard } from '../fixtures/legacyStudioBoards'
import type { StudioObjectAi } from '../../src/renderer/workbench/studio/StudioObjectAi'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'
import { studioDraftReferences } from '../../src/renderer/workbench/studioDraftReferences'
import { readBoard } from '../../src/renderer/workbench/studio/board'

const card = vi.hoisted(() => vi.fn((_props: ComponentProps<typeof StudioObjectAi>) => null))
vi.mock('../../src/renderer/workbench/studio/StudioObjectAi', async load => ({
  ...await load<typeof import('../../src/renderer/workbench/studio/StudioObjectAi')>(), StudioObjectAi: card,
}))
const props = { workspaceId: 'selection', route: 'test', draft: '', onInsert: vi.fn(), onRun: vi.fn(), onClose: vi.fn() }
const board = () => readBoard(JSON.parse(localStorage.getItem('guoling.studio.v1:selection')!).items[0].board)
const key = (key: string, ctrlKey = false) => fireEvent.keyDown(screen.getByLabelText('工作流画布'), { key, ctrlKey })
beforeEach(() => restoreLegacyBoard(props.workspaceId))
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks() })

it('double-clicking an empty node puts typing and Backspace in the task field', async () => {
  render(<WorkflowStudio {...props} workspaceId="empty-board"/>)
  fireEvent.click(screen.getByText('添加第一个节点'))
  fireEvent.click(screen.getByText('分析与写作'))
  const task = screen.getByPlaceholderText('说明这个节点要做什么')
  const hint = screen.getByText('双击填写任务')
  fireEvent.click(hint)
  expect(task).not.toHaveFocus()
  fireEvent.doubleClick(hint)
  await waitFor(() => expect(task).toHaveFocus())
  fireEvent.change(task, { target: { value: '整理课堂笔记' } })
  fireEvent.keyDown(task, { key: 'Backspace' })
  expect(screen.getByText('整理课堂笔记', { selector: 'em' })).toBeVisible()
  expect(props.onRun).not.toHaveBeenCalled()
})

it('references and edits the whole selection, keeping the graph and unselected tasks intact', () => {
  render(<WorkflowStudio {...props}/>)
  const before = board()
  fireEvent.click(screen.getByText('检索 1'))
  fireEvent.click(screen.getByText('核对与汇总'), { shiftKey: true })
  expect(screen.getByText('已选 2 个节点')).toBeVisible()
  fireEvent.click(screen.getByText('加入对话'))
  const [text] = props.onInsert.mock.lastCall!
  expect(studioDraftReferences(text).snapshots).toHaveLength(1)
  expect(text).toContain(before.plan.nodes[0].task)
  expect(text).toContain(before.plan.nodes[2].task)
  expect(text).not.toContain(before.plan.nodes[1].task)
  const { items, apply } = card.mock.lastCall![0]
  expect(items[1].context).toMatchObject({ upstream: [{ label: '检索 1', selected: true }, { label: '检索 2', selected: false }] })
  act(() => apply(items.map(({ id }, i) => ({ id, patch: { label: '新标题' + i } }))))
  expect(board().plan.nodes.map(n => n.label)).toEqual(['新标题0', '检索 2', '新标题1'])
  key('z', true)
  expect(board()).toEqual(before)
  expect(props.onRun).not.toHaveBeenCalled()
})

it('copies internal edges, deletes via the context menu, removes wires and reopens an empty draft', () => {
  const view = render(<WorkflowStudio {...props}/>)
  const before = board()
  fireEvent.click(screen.getByText('检索 1'))
  fireEvent.keyDown(screen.getByLabelText('节点名称'), { key: 'Backspace' })
  expect(board()).toEqual(before)
  fireEvent.click(screen.getByText('核对与汇总'), { shiftKey: true })
  fireEvent.click(screen.getByLabelText('复制节点'))
  const [, , , first, second] = board().plan.nodes
  expect(second.needs).toEqual([first.id])
  fireEvent.contextMenu(screen.getAllByText('检索 1').at(-1)!)
  fireEvent.click(screen.getByLabelText('删除节点'))
  expect(board()).toEqual(before)
  fireEvent.click(screen.getByLabelText('连线：检索 1 → 核对与汇总'))
  fireEvent.click(screen.getByText('删除连线'))
  expect(board().plan.nodes[2].needs).toEqual([before.plan.nodes[1].id])
  key('z', true)
  expect(board()).toEqual(before)
  key('a', true)
  key('Delete')
  expect(board()).toMatchObject({ positions: {}, plan: { nodes: [] } })
  key('z', true)
  expect(board()).toEqual(before)
  key('a', true)
  key('Backspace')
  view.unmount()
  render(<WorkflowStudio {...props}/>)
  expect(screen.getByText('运行流程')).toBeDisabled()
  fireEvent.click(screen.getByText('添加第一个节点'))
  fireEvent.click(screen.getByText('图片创作'))
  expect(board().plan.nodes).toHaveLength(1)
  key('Delete')
  expect(board().plan.nodes).toHaveLength(0)
  expect(props.onRun).not.toHaveBeenCalled()
})
