import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restoreLegacyBoard } from '../fixtures/legacyStudioBoards'
import type { StudioObjectAi } from '../../src/renderer/workbench/studio/StudioObjectAi'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'
import { studioDraftReferences } from '../../src/renderer/workbench/studioDraftReferences'
import { readBoard } from '../../src/renderer/workbench/studio/board'

const card = vi.hoisted(() => vi.fn((_props: ComponentProps<typeof StudioObjectAi>): React.ReactNode => null))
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

it('matches copied and unnamed inputs to their canvas numbers even when the receiving node is between them', () => {
  localStorage.removeItem('guoling.studio.v1:selection')
  render(<WorkflowStudio {...props}/>)
  fireEvent.click(screen.getByText('添加第一个节点'))
  fireEvent.click(screen.getByText('分析与写作'))
  fireEvent.click(screen.getByText('添加节点'))
  fireEvent.click(screen.getByText('交互网页', { selector: 'button' }))
  const choose = (label: string) => fireEvent.click(screen.getByText(label, { selector: 'strong' }))
  choose('分析与写作')
  fireEvent.click(screen.getByLabelText('复制节点'))
  const [first, page, copy] = board().plan.nodes
  choose('交互网页')
  const inputs = () => screen.getByRole('group', { name: '接收上游结果' })
  expect(inputs().querySelectorAll('label')).toHaveLength(2)
  expect([...inputs().querySelectorAll('label')].map(el => el.textContent)).toEqual(['01 · 分析与写作', '03 · 分析与写作'])
  fireEvent.click(screen.getByLabelText('03 · 分析与写作'))
  expect(board().plan.nodes[1]).toEqual({ ...page, needs: [copy.id] })
  expect(screen.getByLabelText('01 · 分析与写作')).not.toBeChecked()
  fireEvent.click(screen.getByLabelText('01 · 分析与写作'))
  expect(board().plan.nodes[1].needs).toEqual([copy.id, first.id])
  fireEvent.click(screen.getAllByText('分析与写作', { selector: 'strong' })[1])
  fireEvent.change(screen.getByLabelText('节点名称'), { target: { value: '' } })
  choose('交互网页')
  expect(screen.getByLabelText('03 · 未命名节点')).toBeChecked()
  expect(screen.getByLabelText('连线：03 · 未命名节点 → 02 · 交互网页')).toBeVisible()
  fireEvent.click(screen.getByLabelText('03 · 未命名节点'))
  expect(board().plan.nodes[1]).toEqual({ ...page, needs: [first.id] })
  expect(board().plan.nodes[2]).toEqual({ ...copy, label: '' })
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
  fireEvent.click(screen.getByLabelText('连线：01 · 检索 1 → 03 · 核对与汇总'))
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

it('previews a whole graph, rejects stale changes even after undo and commits once', () => {
  render(<WorkflowStudio {...props}/>)
  const current = () => card.mock.calls.filter(([p]) => p.buttonLabel === 'AI 共编流程').at(-1)![0] as unknown as {
    scope: string; request(instruction: string): string
    preview(reply: string, sent: { scope: string }): { apply(): void; changes: string[] }
  }
  const before = board(), sent = current()
  const [first, second, third] = before.plan.nodes
  const reply = JSON.stringify({ name: '新流程', brief: '新要求', remove: [second.id],
    upsert: [{ id: third.id, needs: [first.id], inputNeeds: [] },
      { id: 'n4', kind: 'html', label: '页面', task: '制作', observation: 'single', needs: [third.id], deliver: true }] })
  expect(sent.request('调整')).toContain('boardRevision')
  expect(() => sent.preview(JSON.stringify({ upsert: [{ id: third.id, author: { observation: 'none', mp4: 'other.mp4' } }] }), sent)).toThrow()
  expect(sent.preview(reply, sent).changes.join('')).toContain('single')
  expect(() => sent.preview(JSON.stringify({ upsert: [{ id: third.id, needs: [third.id] }] }), sent)).toThrow()
  expect(() => sent.preview(JSON.stringify({ upsert: [{ id: first.id, needs: [third.id] }] }), sent)).toThrow()
  expect(board()).toEqual(before)
  fireEvent.change(screen.getByLabelText('流程名称'), { target: { value: '人工修改' } })
  key('z', true)
  expect(() => current().preview(reply, sent)).toThrow('过期')
  act(() => current().preview(reply, current()).apply())
  expect(board().plan).toMatchObject({ name: '新流程', nodes: [{ id: first.id }, { id: third.id }, { id: 'n4' }] })
  key('z', true)
  expect(board()).toEqual(before)
  expect(props.onRun).not.toHaveBeenCalled()
})

it('keeps the board editable under the real AI card and drops a late reply', async () => {
  const { StudioObjectAi: Card } = await vi.importActual<typeof import('../../src/renderer/workbench/studio/StudioObjectAi')>(
    '../../src/renderer/workbench/studio/StudioObjectAi')
  const open = vi.spyOn(elementCards, 'openStudio')
  const view = elementCards.view.bind(elementCards)
  const project = vi.spyOn(elementCards, 'view')
  try {
    card.mockImplementation(p => <Card {...p}/>)
    const ui = render(<WorkflowStudio {...props}/>)
    fireEvent.click(screen.getByLabelText('AI 共编流程'))
    expect(screen.getByRole('dialog', { name: '整张流程 AI 修改' })).toBeVisible()
    const request = open.mock.calls.at(-1)![1]
    expect(request('late', '改名')).toContain('boardRevision')
    fireEvent.change(screen.getByLabelText('流程名称'), { target: { value: '手动输入' } })
    project.mockImplementation(key => {
      const current = view(key)
      return current && { ...current, entries: [{ submissionId: 'late', text: '改名', state: 'completed', reply: '{"name":"旧建议"}' }] }
    })
    ui.rerender(<WorkflowStudio {...props}/>)
    expect(screen.getByText(/建议已过期/)).toBeVisible()
    expect(screen.queryByText('应用修改')).toBeNull()
    expect(board().plan.name).toBe('手动输入')
    expect(props.onRun).not.toHaveBeenCalled()
  } finally {
    project.mockRestore(); open.mockRestore(); card.mockReset()
  }
})

it('A4: clears incompatible targetFile on kind change and repairs a corrupted board without losing sibling boards', () => {
  const key = 'guoling.studio.v1:a4-storage'
  localStorage.setItem(key, JSON.stringify({
    active: 'bad',
    items: [
      {
        id: 'bad',
        board: {
          version: 1,
          plan: {
            name: '已损坏类型',
            brief: '',
            nodes: [{ id: 'n1', label: '文案', kind: 'docx', task: '生成摘要', targetFile: 'index.html', needs: [] }],
          },
          positions: { n1: { x: 40, y: 40 } },
        },
      },
      {
        id: 'good',
        board: {
          version: 1,
          plan: {
            name: '正常画布',
            brief: '',
            nodes: [{ id: 'n1', label: '主页面', kind: 'html', task: '做网页', needs: [] }],
          },
          positions: { n1: { x: 40, y: 40 } },
        },
      },
    ],
  }))
  const ui = render(<WorkflowStudio {...props} workspaceId="a4-storage"/>)
  const saved = JSON.parse(localStorage.getItem(key) || '{}') as { items?: Array<{ id: string; board: { plan: { name: string; nodes: Array<{ kind: string; targetFile?: string }> } } }> }
  expect(saved.items?.find(item => item.id === 'good')?.board.plan.name).toBe('正常画布')
  expect(saved.items?.find(item => item.id === 'bad')?.board.plan.nodes[0]?.targetFile).toBeUndefined()
  ui.unmount()

  // Live kind switch from html with targetFile index.html -> docx clears incompatible .html targetFile
  const liveKey = 'guoling.studio.v1:a4-live'
  localStorage.setItem(liveKey, JSON.stringify({
    active: 'live',
    items: [{
      id: 'live',
      board: {
        version: 1,
        plan: {
          name: '切换测试',
          brief: '',
          nodes: [{ id: 'n1', label: '页面', kind: 'html', task: '制作页面', targetFile: 'index.html', needs: [] }],
        },
        positions: { n1: { x: 40, y: 40 } },
      },
    }],
  }))
  render(<WorkflowStudio {...props} workspaceId="a4-live"/>)
  fireEvent.click(screen.getByText('页面', { selector: 'strong' }))
  fireEvent.change(screen.getByLabelText('节点类型'), { target: { value: 'docx' } })
  const liveSaved = JSON.parse(localStorage.getItem(liveKey) || '{}') as { items?: Array<{ board: { plan: { nodes: Array<{ kind: string; targetFile?: string }> } } }> }
  expect(liveSaved.items?.[0]?.board.plan.nodes[0]?.kind).toBe('docx')
  expect(liveSaved.items?.[0]?.board.plan.nodes[0]?.targetFile).toBeUndefined()
})
