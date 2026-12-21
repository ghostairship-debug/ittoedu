import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceGrid } from '../../src/renderer/lessonWorkspace/view/WorkspaceGrid'
import { DEFAULT_PREFS, useWorkbenchLayoutPrefs } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import { ExecutionApprovalCard } from '../../src/renderer/workbench/ExecutionApprovalCard'

afterEach(cleanup)
it('shows the real command and stdin, approves only that call, and retains the ordinary document approval controls', async () => {
  const decide = vi.fn<NonNullable<React.ComponentProps<typeof ExecutionApprovalCard>['onDecide']>>(async () => {})
  const command = { executable: 'C:\\Program Files\\nodejs\\node.exe', args: ['script.js', 'input.txt'], cwd: 'C:\\candidate\\copy',
    stdin: '原样输入正文', sources: [{ source: 'input.txt', version: 'document:original:epoch:7', byteLength: 12 }], outputs: ['result.json'] }
  const view = render(<ExecutionApprovalCard pending={{ runId: 'parent', callId: 'command', approval: { kind: 'local-command', reason: 'ask', summary: '运行本地工具',
    documents: [command.cwd], preview: JSON.stringify(command) } }} onDecide={decide} />)
  expect(screen.getByRole('region', { name: '工具执行请求' })).toHaveTextContent('果铃内置 AI 想运行本地工具')
  expect(JSON.parse(screen.getByLabelText('执行内容').textContent!)).toEqual(command)
  expect(screen.queryByRole('button', { name: '本任务都允许' })).toBeNull()
  expect(screen.queryByText('AI 想修改文档')).toBeNull()
  expect(screen.getByRole('region', { name: '工具执行请求' })).not.toHaveTextContent('可在文档中撤销')
  fireEvent.click(screen.getByRole('button', { name: '允许' }))
  await waitFor(() => expect(decide).toHaveBeenCalledExactlyOnceWith('allow'))
  view.unmount()
  render(<ExecutionApprovalCard pending={{ runId: 'parent', callId: 'edit', approval: { reason: 'ask', summary: '修改正文', documents: ['当前课件'], preview: '改为新内容' } }} onDecide={decide} />)
  expect(screen.getByRole('region', { name: '修改请求' })).toHaveTextContent('AI 想修改文档')
  expect(screen.getByRole('button', { name: '本任务都允许' })).toBeEnabled()
  expect(screen.getByRole('region', { name: '修改请求' })).toHaveTextContent('可在文档中撤销')
})

it('keeps the same approval and its decision state across folded, hidden and docked chat', async () => {
  const decide = vi.fn(async () => {}).mockRejectedValueOnce(new Error('决定未送达'))
  function Harness({ mode }: { mode: 'folded' | 'hidden' | 'right' }) {
    const layout = useWorkbenchLayoutPrefs()
    const prefs = { ...DEFAULT_PREFS, chatClosed: mode === 'hidden', assistantDock: mode === 'right' ? 'right' as const : 'bottom' as const }
    return <WorkspaceGrid layout={{ ...layout, prefs }} mobilePane="workbench" selectPane={() => {}} content={null} resources={null}
      assistant={<><div>对话历史</div><ExecutionApprovalCard pending={{ runId: 'r', callId: 'a', approval: {
        kind: 'local-command', summary: '运行本地命令 node.exe', documents: [], preview: 'node --version', reason: 'ask',
      } }} onDecide={decide} /></>} />
  }
  const view = render(<Harness mode="folded" />)
  const card = () => screen.getByRole('region', { name: '工具执行请求' })
  expect(screen.getByRole('button', { name: '展开对话' })).toBeInTheDocument()
  expect(card().closest('.workspace-region--assistant')).toBeNull()
  expect(card()).toHaveTextContent('运行本地命令 node.exe')
  expect(decide).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
  await screen.findByText('决定未送达')
  view.rerender(<Harness mode="hidden" />)
  expect(screen.getByText('对话历史')).not.toBeVisible()
  expect(card()).toBeVisible()
  expect(card()).toHaveTextContent('决定未送达')
  fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
  await screen.findByText('已提交决定，任务继续中…')
  view.rerender(<Harness mode="right" />)
  expect(card().closest('.workspace-region--assistant')).toBeTruthy()
  expect(screen.getByRole('button', { name: '允许' })).toBeDisabled()
  expect(decide.mock.calls).toEqual([['deny'], ['deny']])
})

it('offers only a single decision for other one-shot tools', () => {
  render(<ExecutionApprovalCard pending={{ runId: 'r', callId: 'a', approval: {
    singleUse: true, summary: '执行操作', documents: [], preview: '当前页面操作', reason: 'ask',
  } }} onDecide={vi.fn()} />)
  expect(screen.getByLabelText('执行内容')).toHaveTextContent('当前页面操作')
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['允许', '拒绝'])
})
