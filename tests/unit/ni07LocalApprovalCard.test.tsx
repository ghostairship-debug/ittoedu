import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceGrid } from '../../src/renderer/lessonWorkspace/view/WorkspaceGrid'
import { DEFAULT_PREFS, resolveWorkbenchWidths, useWorkbenchLayoutPrefs } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import { ExecutionApprovalCard } from '../../src/renderer/workbench/ExecutionApprovalCard'

afterEach(cleanup)
it('shows the real command and stdin, approves only that call, and retains the ordinary document approval controls', async () => {
  const decide = vi.fn<NonNullable<React.ComponentProps<typeof ExecutionApprovalCard>['onDecide']>>(async () => {})
  const command = { executable: 'C:\\Program Files\\nodejs\\node.exe', args: ['script.js', 'input.txt'], cwd: 'C:\\candidate\\copy',
    stdin: '原样输入正文', sources: [{ source: 'input.txt', version: 'document:original:epoch:7', byteLength: 12 }], outputs: ['result.json'] }
  const view = render(<ExecutionApprovalCard pending={{ runId: 'parent', callId: 'command', approval: { kind: 'local-command', reason: 'ask', summary: '运行本地工具',
    documents: [command.cwd], preview: JSON.stringify(command) } }} onDecide={decide} />)
  expect(screen.getByRole('region', { name: '工具执行请求' })).toHaveTextContent('果铃内置 AI 请求运行本地工具')
  const content = screen.getByLabelText('执行内容')
  for (const part of [command.executable, ...command.args, command.stdin, ...command.outputs]) expect(content).toHaveTextContent(part)
  expect(content).not.toHaveTextContent(command.cwd)
  const raw = screen.getByLabelText('原始执行信息')
  expect(raw).not.toBeVisible()
  fireEvent.click(screen.getByText('工作目录和完整执行信息'))
  expect(raw).toBeVisible()
  expect(JSON.parse(raw.textContent!)).toEqual(command)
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

it('recovers clipped arguments from the prepared tool event without guessing files from names', async () => {
  const prepared = { executable: 'node.exe', args: ['-e', 'x'.repeat(4100), 'last'], cwd: 'long-folder',
    sources: [{ source: 'task-target:r', name: 'hidden.json' }, { source: '__task_target_context.json', name: 'real.json' }], outputs: [] }
  const readBlob = vi.fn(async () => JSON.stringify({ prepared, stdin: '标准输入正文' }))
  render(<ExecutionApprovalCard pending={{ runId: 'r', callId: 'c', localDetail: {
    id: 'a'.repeat(64), bytes: 5000, mime: 'text/plain;charset=utf-8',
  }, approval: { kind: 'local-command', reason: 'ask', summary: '运行本地命令 node.exe', documents: [], preview: '{"executable":"node.exe"…' } }}
    readBlob={readBlob} onDecide={vi.fn()} />)
  await screen.findByText('last')
  expect(readBlob).toHaveBeenCalledTimes(1)
  const details = screen.getByLabelText('执行内容')
  expect(details).toHaveTextContent('__task_target_context.json → real.json')
  expect(details).not.toHaveTextContent('hidden.json')
  expect(details).toHaveTextContent('标准输入正文')
  expect(details).toHaveTextContent(prepared.args[1]!)
})

it('keeps the same approval and its decision state across folded, hidden and docked chat', async () => {
  const decide = vi.fn(async () => {}).mockRejectedValueOnce(new Error('决定未送达'))
  function Harness({ mode }: { mode: 'folded' | 'hidden' | 'right' }) {
    const layout = useWorkbenchLayoutPrefs()
    const prefs = { ...DEFAULT_PREFS, chatClosed: mode === 'hidden', assistantDock: mode === 'right' ? 'right' as const : 'bottom' as const }
    return <WorkspaceGrid layout={{ ...layout, prefs, sizes: resolveWorkbenchWidths(prefs, 1440) }} mobilePane="workbench" selectPane={() => {}} content={null} resources={null}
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
  fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
  expect(screen.queryByText('决定未送达')).toBeNull()
  expect(decide).toHaveBeenCalledTimes(1)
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

it('shows frozen Python, its project and dependencies without offering a continuing grant', async () => {
  const python = { code: '#'.repeat(4200) + '\nprint(42)', project: '当前节目', script: 'tools/值.py',
    dependencies: ['numpy'], projectSources: ['data/人数.csv'], outputNames: ['清单.txt'] }
  const decide = vi.fn(async () => {})
  render(<ExecutionApprovalCard pending={{ runId: 'r', callId: 'c', localDetail: JSON.stringify(python), approval: {
    kind: 'local-command', singleUse: true, reason: 'ask', summary: '运行本机 Python（当前用户权限）',
    documents: [], preview: JSON.stringify(python).slice(0, 3900) } }} onDecide={decide} />)
  const details = screen.getByLabelText('执行内容')
  for (const part of ['系统权限', '联网', '当前节目', 'tools/值.py', 'numpy', 'data/人数.csv', '清单.txt'])
    expect(details).toHaveTextContent(part)
  expect(details.querySelector('code')?.textContent).toBe(python.code)
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['允许', '拒绝'])
  fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
  await waitFor(() => expect(decide).toHaveBeenCalledExactlyOnceWith('deny'))
})
